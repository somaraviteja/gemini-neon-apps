/**
 * LightCone Cloud — Relativistic Fiber Propagation, Optical BGP Failover,
 * Quorum Commit Horizons & Minkowski Spacetime Light-Cone Solver
 */

import {
  CONSENSUS_MODES,
  EARTH_RADIUS_KM,
  OPTICAL_MEDIA,
  SPEED_OF_LIGHT_VACUUM_KM_S,
  TRANSPORT_PROFILES,
} from './constants.js';
import { CABLE_MAP, CLOUD_REGIONS, REGION_MAP, SUBSEA_CABLES } from './world-network.js';

const DEG2RAD = Math.PI / 180;

/**
 * Great-circle Haversine distance in kilometers between two [lat, lon] points.
 */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dLat * 0.5) ** 2 +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon * 0.5) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(Math.min(1, a)), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

/**
 * Computes exact multi-waypoint polyline length of a subsea/terrestrial cable in km.
 */
export function computeCablePolylinePoints(cable) {
  const fromRegion = REGION_MAP[cable.from];
  const toRegion = REGION_MAP[cable.to];
  if (!fromRegion || !toRegion) return [];
  return [
    [fromRegion.lat, fromRegion.lon],
    ...(cable.waypoints || []),
    [toRegion.lat, toRegion.lon],
  ];
}

export function computeCableGeometricKm(cable) {
  const pts = computeCablePolylinePoints(cable);
  let sumKm = 0;
  for (let i = 1; i < pts.length; i++) {
    sumKm += haversineKm(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
  }
  return sumKm;
}

/**
 * One-way optical propagation latency in ms across a single cable segment under a given optical medium.
 */
export function computeCableOneWayMs(cable, mediumId = 'SMF28_SILICA') {
  const medium = OPTICAL_MEDIA[mediumId] || OPTICAL_MEDIA.SMF28_SILICA;
  const geoKm = computeCableGeometricKm(cable);
  const physicalFiberKm = geoKm * medium.routingTortuosity;
  const lightFlightMs = physicalFiberKm / medium.velocityKmPerMs;
  const repeaterMs = (physicalFiberKm / 1000) * medium.repeaterDelayMsPer1000Km;
  return {
    geoKm,
    physicalFiberKm,
    oneWayMs: lightFlightMs + repeaterMs,
    lightFlightMs,
    repeaterMs,
  };
}

/**
 * Computes LEO Laser Inter-Satellite Link (ISL) one-way latency between two regions
 * orbiting at 550 km altitude (independent of severed submarine cables!).
 */
export function computeLeoLaserOneWayMs(regionIdA, regionIdB) {
  if (regionIdA === regionIdB) return { distanceKm: 0, oneWayMs: 0 };
  const a = REGION_MAP[regionIdA];
  const b = REGION_MAP[regionIdB];
  const medium = OPTICAL_MEDIA.LEO_LASER_ISL;
  const surfaceKm = haversineKm(a.lat, a.lon, b.lat, b.lon);
  const orbitalScale = (EARTH_RADIUS_KM + medium.altitudeKm) / EARTH_RADIUS_KM;
  const orbitalArcKm = surfaceKm * orbitalScale * medium.routingTortuosity;
  const vacuumFlightMs = orbitalArcKm / medium.velocityKmPerMs;
  const switchingMs = (orbitalArcKm / 1000) * medium.repeaterDelayMsPer1000Km;
  const oneWayMs = vacuumFlightMs + switchingMs + medium.uplinkDownlinkPenaltyMs;
  return {
    distanceKm: orbitalArcKm + 2 * medium.altitudeKm,
    oneWayMs,
  };
}

/**
 * Dijkstra Optical BGP Shortest-Path Solver over intact (un-severed) fiber corridors.
 * When `mediumId === 'LEO_LASER_ISL'` or `leoFallbackEnabled === true` (for disconnected partitions),
 * routes across 550 km vacuum LEO laser links.
 */
export function buildOpticalRoutingMatrix({
  mediumId = 'SMF28_SILICA',
  severedCableIds = new Set(),
  leoFallbackEnabled = false,
} = {}) {
  const severed = severedCableIds instanceof Set ? severedCableIds : new Set(severedCableIds);
  const regionIds = CLOUD_REGIONS.map((r) => r.id);
  const adj = Object.fromEntries(regionIds.map((id) => [id, []]));

  if (mediumId !== 'LEO_LASER_ISL') {
    for (const cable of SUBSEA_CABLES) {
      if (severed.has(cable.id)) continue;
      const metrics = computeCableOneWayMs(cable, mediumId);
      adj[cable.from].push({
        to: cable.to,
        cableId: cable.id,
        oneWayMs: metrics.oneWayMs,
        distanceKm: metrics.physicalFiberKm,
        viaLeo: false,
      });
      adj[cable.to].push({
        to: cable.from,
        cableId: cable.id,
        oneWayMs: metrics.oneWayMs,
        distanceKm: metrics.physicalFiberKm,
        viaLeo: false,
      });
    }
  }

  // Add LEO Laser mesh edges if primary medium is LEO_LASER_ISL or LEO fallback is active
  if (mediumId === 'LEO_LASER_ISL' || leoFallbackEnabled) {
    for (let i = 0; i < regionIds.length; i++) {
      for (let j = i + 1; j < regionIds.length; j++) {
        const idA = regionIds[i];
        const idB = regionIds[j];
        const leo = computeLeoLaserOneWayMs(idA, idB);
        // If used strictly as fallback, add slight BGP backup penalty unless primary fiber is cut/slower
        const weightMs = mediumId === 'LEO_LASER_ISL' ? leo.oneWayMs : leo.oneWayMs + 6.0;
        adj[idA].push({
          to: idB,
          cableId: `leo:${idA}:${idB}`,
          oneWayMs: leo.oneWayMs,
          weightMs,
          distanceKm: leo.distanceKm,
          viaLeo: true,
        });
        adj[idB].push({
          to: idA,
          cableId: `leo:${idB}:${idA}`,
          oneWayMs: leo.oneWayMs,
          weightMs,
          distanceKm: leo.distanceKm,
          viaLeo: true,
        });
      }
    }
  }

  const routes = {};
  for (const src of regionIds) {
    const distWeight = Object.fromEntries(regionIds.map((id) => [id, Infinity]));
    const actualMs = Object.fromEntries(regionIds.map((id) => [id, Infinity]));
    const actualKm = Object.fromEntries(regionIds.map((id) => [id, Infinity]));
    const prev = Object.fromEntries(regionIds.map((id) => [id, null]));
    const visited = new Set();

    distWeight[src] = 0;
    actualMs[src] = 0;
    actualKm[src] = 0;

    while (visited.size < regionIds.length) {
      let u = null;
      let best = Infinity;
      for (const id of regionIds) {
        if (!visited.has(id) && distWeight[id] < best) {
          best = distWeight[id];
          u = id;
        }
      }
      if (u === null || best === Infinity) break;
      visited.add(u);

      for (const edge of adj[u]) {
        const w = edge.weightMs ?? edge.oneWayMs;
        if (distWeight[u] + w < distWeight[edge.to]) {
          distWeight[edge.to] = distWeight[u] + w;
          actualMs[edge.to] = actualMs[u] + edge.oneWayMs;
          actualKm[edge.to] = actualKm[u] + edge.distanceKm;
          prev[edge.to] = { from: u, cableId: edge.cableId, viaLeo: edge.viaLeo, hopMs: edge.oneWayMs };
        }
      }
    }

    routes[src] = {};
    for (const dst of regionIds) {
      if (src === dst) {
        routes[src][dst] = {
          reachable: true,
          oneWayMs: 0.25,
          rttMs: 0.5,
          distanceKm: 0,
          vacuumLowerBoundRttMs: 0,
          refractiveRatio: 1,
          cableIds: [],
          hops: [src],
          usesLeo: false,
        };
        continue;
      }
      if (!Number.isFinite(actualMs[dst])) {
        routes[src][dst] = {
          reachable: false,
          oneWayMs: Infinity,
          rttMs: Infinity,
          distanceKm: Infinity,
          vacuumLowerBoundRttMs: computeVacuumGeodesicRttMs(src, dst),
          refractiveRatio: Infinity,
          cableIds: [],
          hops: [],
          usesLeo: false,
        };
        continue;
      }

      const cableIds = [];
      const hops = [dst];
      let usesLeo = false;
      let cur = dst;
      while (cur !== src && prev[cur]) {
        cableIds.push(prev[cur].cableId);
        if (prev[cur].viaLeo) usesLeo = true;
        cur = prev[cur].from;
        hops.push(cur);
      }
      cableIds.reverse();
      hops.reverse();

      const vacRtt = computeVacuumGeodesicRttMs(src, dst);
      const rttMs = actualMs[dst] * 2;
      routes[src][dst] = {
        reachable: true,
        oneWayMs: actualMs[dst],
        rttMs,
        distanceKm: actualKm[dst],
        vacuumLowerBoundRttMs: vacRtt,
        refractiveRatio: vacRtt > 0 ? rttMs / vacRtt : 1,
        cableIds,
        hops,
        usesLeo,
      };
    }
  }

  return routes;
}

/**
 * Einstein's strict physical lower bound: surface geodesic at vacuum c (round-trip ms).
 */
export function computeVacuumGeodesicRttMs(regionIdA, regionIdB) {
  const a = REGION_MAP[regionIdA];
  const b = REGION_MAP[regionIdB];
  if (!a || !b || regionIdA === regionIdB) return 0;
  const geoKm = haversineKm(a.lat, a.lon, b.lat, b.lon);
  return (2 * geoKm) / (SPEED_OF_LIGHT_VACUUM_KM_S / 1000);
}

/**
 * Evaluates full Global Consensus, Quorum Commit Horizon, Client Read/Write P50/P95/P99,
 * TrueTime 2ε Commit-Wait, and Minkowski Causal Split-Brain Risk.
 */
export function solveGlobalSpacetime({
  activeRegionIds = ['us-east-1', 'eu-west-1', 'eu-central-1'],
  leaderRegionId = 'us-east-1',
  consensusModeId = 'RAFT_QUORUM',
  mediumId = 'SMF28_SILICA',
  transportId = 'QUIC_0RTT',
  clockUncertaintyEpsilonMs = 3.0,
  severedCableIds = new Set(),
  leoFallbackEnabled = false,
} = {}) {
  const active = Array.from(new Set(activeRegionIds)).filter((id) => Boolean(REGION_MAP[id]));
  if (active.length === 0) active.push('us-east-1');
  const leader = active.includes(leaderRegionId) ? leaderRegionId : active[0];
  const mode = CONSENSUS_MODES[consensusModeId] || CONSENSUS_MODES.RAFT_QUORUM;
  const transport = TRANSPORT_PROFILES[transportId] || TRANSPORT_PROFILES.QUIC_0RTT;

  const routing = buildOpticalRoutingMatrix({
    mediumId,
    severedCableIds,
    leoFallbackEnabled,
  });

  const majoritySize = Math.floor(active.length / 2) + 1;
  const requiredAcks = mode.needsAllAckWrite
    ? active.length
    : mode.needsMajorityWrite
      ? majoritySize
      : 1;

  // Compute leader -> replica replication wavefronts
  const replicaWavefronts = active.map((repId) => {
    const route = routing[leader][repId];
    const arriveMs = route.reachable ? (repId === leader ? 0 : route.oneWayMs) : Infinity;
    const ackReturnMs = route.reachable
      ? repId === leader
        ? mode.walFsyncMs
        : route.rttMs + mode.walFsyncMs
      : Infinity;
    return {
      regionId: repId,
      city: REGION_MAP[repId].city,
      isLeader: repId === leader,
      reachable: route.reachable,
      distanceKm: route.distanceKm,
      arriveMs,
      ackReturnMs,
      cableIds: route.cableIds,
      usesLeo: route.usesLeo,
    };
  });

  const sortedWavefronts = [...replicaWavefronts].sort((a, b) => a.ackReturnMs - b.ackReturnMs);
  const reachableReplicas = sortedWavefronts.filter((w) => w.reachable);

  const hasQuorum = reachableReplicas.length >= requiredAcks;
  const rawQuorumReplicationMs = hasQuorum
    ? sortedWavefronts[requiredAcks - 1].ackReturnMs
    : Infinity;

  // Spanner TrueTime overlaps replication with 2 * epsilon uncertainty wait;
  // commit cannot complete before max(paxosMajorityRtt, 2 * epsilon).
  const trueTimeWaitMs = mode.trueTimeCommitWait ? 2 * Math.max(0, clockUncertaintyEpsilonMs) : 0;
  const coordinatorCommitMs = hasQuorum
    ? Math.max(rawQuorumReplicationMs, trueTimeWaitMs)
    : Infinity;

  const activeCableTraffic = new Set();
  for (let i = 0; i < Math.min(requiredAcks, sortedWavefronts.length); i++) {
    for (const cid of sortedWavefronts[i].cableIds) activeCableTraffic.add(cid);
  }

  // Evaluate user-cohort latency across all 18 global demand centers
  const cohortMetrics = [];
  for (const demandRegion of CLOUD_REGIONS) {
    // Find nearest reachable active replica for reads / edge writes
    let nearestReplica = null;
    let nearestRttMs = Infinity;
    for (const repId of active) {
      const r = routing[demandRegion.id][repId];
      if (r.reachable && r.rttMs < nearestRttMs) {
        nearestRttMs = r.rttMs;
        nearestReplica = repId;
      }
    }

    const toLeader = routing[demandRegion.id][leader];
    if (nearestReplica) {
      for (const cid of routing[demandRegion.id][nearestReplica].cableIds) {
        activeCableTraffic.add(cid);
      }
    }

    const handshakeReadMs = nearestReplica
      ? transport.handshakeRtts * nearestRttMs + transport.framingOverheadMs
      : Infinity;

    const readLatencyMs = mode.localReadAllowed
      ? nearestReplica
        ? nearestRttMs + handshakeReadMs + (mode.id === 'LLM_KV_ROUTER' ? mode.walFsyncMs : 0.6)
        : Infinity
      : toLeader.reachable && hasQuorum
        ? toLeader.rttMs +
          transport.handshakeRtts * toLeader.rttMs +
          transport.framingOverheadMs +
          0.8
        : Infinity;

    let writeLatencyMs = Infinity;
    if (mode.id === 'EDGE_CRDT_ASYNC' || mode.id === 'LLM_KV_ROUTER') {
      if (nearestReplica) {
        writeLatencyMs = nearestRttMs + handshakeReadMs + mode.walFsyncMs;
      }
    } else if (hasQuorum && toLeader.reachable) {
      const handshakeWriteMs =
        transport.handshakeRtts * toLeader.rttMs + transport.framingOverheadMs;
      writeLatencyMs = toLeader.rttMs + handshakeWriteMs + coordinatorCommitMs;
    }

    cohortMetrics.push({
      regionId: demandRegion.id,
      city: demandRegion.city,
      macro: demandRegion.macro,
      weight: demandRegion.demandWeight,
      nearestReplica,
      readLatencyMs,
      writeLatencyMs,
      leaderRttMs: toLeader.rttMs,
      vacuumBoundMs: Math.max(0.5, toLeader.vacuumLowerBoundRttMs),
    });
  }

  const readDistribution = computeWeightedPercentiles(cohortMetrics, 'readLatencyMs');
  const writeDistribution = computeWeightedPercentiles(cohortMetrics, 'writeLatencyMs');

  // Compute Minkowski Causal Split-Brain / Stale-Order Vulnerability Window
  // In async/CRDT or non-TrueTime clock-skewed writes, concurrent writes across distant active nodes
  // have an unorderable relativistic light-cone overlap proportional to max inter-replica one-way flight + 2ε.
  let maxInterReplicaOneWayMs = 0;
  let farthestPair = [leader, leader];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const r = routing[active[i]][active[j]];
      if (r.reachable && r.oneWayMs > maxInterReplicaOneWayMs) {
        maxInterReplicaOneWayMs = r.oneWayMs;
        farthestPair = [active[i], active[j]];
      }
    }
  }

  let causalAnomalyWindowMs = 0;
  if (mode.id === 'EDGE_CRDT_ASYNC') {
    causalAnomalyWindowMs = maxInterReplicaOneWayMs + 2 * clockUncertaintyEpsilonMs;
  } else if (mode.id === 'RAFT_QUORUM') {
    // Raft serializes through leader, so causal skew across external timestamp observers = max(0, 2ε - leaseMargin)
    causalAnomalyWindowMs = Math.max(0, 2 * clockUncertaintyEpsilonMs - 4.0);
  } else if (mode.id === 'SPANNER_TRUETIME') {
    // TrueTime waits 2ε specifically so causal light-cone uncertainty drops to strictly 0!
    causalAnomalyWindowMs = 0;
  } else if (mode.id === 'LLM_KV_ROUTER') {
    causalAnomalyWindowMs = maxInterReplicaOneWayMs * 0.5;
  }

  const minkowskiEvents = buildMinkowskiDiagram({
    leader,
    sortedWavefronts,
    requiredAcks,
    coordinatorCommitMs,
    trueTimeWaitMs,
    clockUncertaintyEpsilonMs,
    mode,
  });

  return {
    activeRegionIds: active,
    leaderRegionId: leader,
    consensusMode: mode,
    medium: OPTICAL_MEDIA[mediumId] || OPTICAL_MEDIA.SMF28_SILICA,
    transport,
    clockUncertaintyEpsilonMs,
    requiredAcks,
    totalReplicas: active.length,
    reachableReplicaCount: reachableReplicas.length,
    hasQuorum,
    rawQuorumReplicationMs,
    trueTimeWaitMs,
    coordinatorCommitMs,
    replicaWavefronts: sortedWavefronts,
    cohortMetrics,
    readStats: readDistribution,
    writeStats: writeDistribution,
    maxInterReplicaOneWayMs,
    farthestPair,
    causalAnomalyWindowMs,
    activeCableIds: Array.from(activeCableTraffic),
    routing,
    minkowskiEvents,
  };
}

function computeWeightedPercentiles(items, key) {
  const finite = items.filter((it) => Number.isFinite(it[key]));
  const unreachableWeight = items
    .filter((it) => !Number.isFinite(it[key]))
    .reduce((acc, it) => acc + it.weight, 0);

  if (finite.length === 0 || unreachableWeight > 0.49) {
    return {
      meanMs: Infinity,
      p50Ms: Infinity,
      p95Ms: Infinity,
      p99Ms: Infinity,
      availabilityPct: Math.max(0, (1 - unreachableWeight) * 100),
    };
  }

  const sorted = [...finite].sort((a, b) => a[key] - b[key]);
  const totalW = sorted.reduce((s, x) => s + x.weight, 0) || 1;
  let mean = 0;
  for (const x of sorted) mean += (x[key] * x.weight) / totalW;

  const pickPct = (p) => {
    let cum = 0;
    const target = p * totalW;
    for (const x of sorted) {
      cum += x.weight;
      if (cum >= target) return x[key];
    }
    return sorted[sorted.length - 1][key];
  };

  return {
    meanMs: mean,
    p50Ms: pickPct(0.5),
    p95Ms: pickPct(0.95),
    p99Ms: pickPct(0.99),
    availabilityPct: Math.max(0, (1 - unreachableWeight) * 100),
  };
}

/**
 * Builds 1+1D Minkowski Spacetime Light-Cone coordinates (space x in km from leader vs time t in ms)
 * for visual rendering in the Spacetime Slice Drawer.
 */
function buildMinkowskiDiagram({
  leader,
  sortedWavefronts,
  requiredAcks,
  coordinatorCommitMs,
  trueTimeWaitMs,
  clockUncertaintyEpsilonMs,
  mode,
}) {
  const leaderReg = REGION_MAP[leader];
  const worldlines = sortedWavefronts.map((wf, idx) => {
    const reg = REGION_MAP[wf.regionId];
    const sign = reg.lon >= leaderReg.lon ? 1 : -1;
    const signedXKm = wf.isLeader ? 0 : sign * Math.max(400, wf.distanceKm);
    return {
      regionId: wf.regionId,
      city: wf.city,
      isLeader: wf.isLeader,
      inQuorum: idx < requiredAcks && wf.reachable,
      reachable: wf.reachable,
      xKm: signedXKm,
      tArriveMs: wf.arriveMs,
      tAckLeaderMs: wf.ackReturnMs,
    };
  });

  const maxAbsXKm = Math.max(
    5000,
    ...worldlines.filter((w) => Number.isFinite(w.xKm)).map((w) => Math.abs(w.xKm))
  );
  const maxTimeMs = Number.isFinite(coordinatorCommitMs)
    ? Math.max(60, coordinatorCommitMs * 1.35, clockUncertaintyEpsilonMs * 3)
    : 220;

  return {
    leaderRegionId: leader,
    worldlines,
    commitTimeMs: coordinatorCommitMs,
    trueTimeWaitMs,
    epsilonMs: clockUncertaintyEpsilonMs,
    hasTrueTimeShield: mode.trueTimeCommitWait,
    maxAbsXKm,
    maxTimeMs,
  };
}

export { CABLE_MAP };
