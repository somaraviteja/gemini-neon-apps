/**
 * Cascade Reactor (GCP Edition) — Real-Time Google Cloud Traffic Pumping,
 * Transient Autoscaling (Cloud Run Cold-Starts, GKE HPA Lag, Compute MIG Boot),
 * Cross-Region Fiber RTT, Cloud Armor DDoS Scrubbing & Retry Hysteresis Solver
 */

import { computeGcpLinkMetrics, TRAFFIC_WAVE_MODES } from './constants.js';
import { GCP_SERVICE_MAP, resolveNodeSkuSpecs } from './gcp-catalog.js';
import { createArchitectureFromSpec, serializeArchitectureSpec } from './diagram-state.js';
import { evaluateActiveChaosEffects } from './chaos-engine.js';

/**
 * Advances live Google Cloud architecture physics by `dtSec`.
 */
export function stepGcpPhysics(arch, dtSec = 1 / 60) {
  const substeps = Math.max(1, Math.ceil(dtSec / 0.025));
  const h = dtSec / substeps;

  for (let s = 0; s < substeps; s++) {
    arch.simTimeSec += h;
    _substepGcp(arch, h);
  }

  for (let i = arch.shockwaves.length - 1; i >= 0; i--) {
    arch.shockwaves[i].age += dtSec;
    if (arch.shockwaves[i].age > arch.shockwaves[i].maxAge) {
      arch.shockwaves.splice(i, 1);
    }
  }

  return arch.telemetry;
}

function _computeTopologicalOrder(arch) {
  const nodeMap = Object.fromEntries(arch.nodes.map((n) => [n.id, n]));
  const inDegree = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));
  for (const e of arch.edges) {
    if (inDegree[e.to] !== undefined) inDegree[e.to]++;
  }

  // Sources always go first even if someone drew a feedback wire
  const queue = arch.nodes
    .filter((n) => {
      const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
      return inDegree[n.id] === 0 || b === 'SOURCE_CLEAN' || b === 'SOURCE_DDOS';
    })
    .map((n) => n.id);

  const visited = new Set(queue);
  const ordered = [];

  while (queue.length > 0) {
    const id = queue.shift();
    ordered.push(nodeMap[id]);
    for (const e of arch.edges) {
      if (e.from === id && !visited.has(e.to) && nodeMap[e.to]) {
        inDegree[e.to]--;
        if (inDegree[e.to] <= 0) {
          visited.add(e.to);
          queue.push(e.to);
        }
      }
    }
  }

  // Append any remaining nodes inside cycles deterministically by x coordinate
  const remaining = arch.nodes
    .filter((n) => !visited.has(n.id))
    .sort((a, b) => a.x - b.x);
  return { ordered: [...ordered, ...remaining], nodeMap };
}

function _substepGcp(arch, h) {
  if (arch.cacheFlushTimerSec > 0) {
    arch.cacheFlushTimerSec = Math.max(0, arch.cacheFlushTimerSec - h);
  }

  if (arch.nodes.length === 0) {
    arch.telemetry = {
      cleanDemandRps: 0,
      ddosDemandRps: 0,
      blockedDdosRps: 0,
      effectiveTotalInflowRps: 0,
      goodputRps: 0,
      goodputPct: 100,
      endToEndP99Ms: 0,
      crossRegionHopCount: 0,
      retryAmplification: 1.0,
      trappedInMetastable: false,
      coldStartNodesCount: 0,
      activePoliciesCount: 0,
    };
    return;
  }

  const chaos = evaluateActiveChaosEffects(arch);
  arch._chaosEffects = chaos;

  const wave = TRAFFIC_WAVE_MODES[arch.waveMode] || TRAFFIC_WAVE_MODES.STEADY;
  const waveFactor = wave.evalFactor(arch.simTimeSec);

  const { ordered, nodeMap } = _computeTopologicalOrder(arch);
  const inClean = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));
  const inDdos = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));
  const inRetry = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));
  const upstreamPathLatencyMs = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));

  for (const e of arch.edges) {
    e.flowRps = 0;
    e.ddosFlowRps = 0;
    e.retryFlowRps = 0;
    const em = chaos.byEdgeId[e.id];
    e.chaosSevered = Boolean(em?.severed);
    e.chaosBadges = em?.badges || [];
    const src = nodeMap[e.from];
    const dst = nodeMap[e.to];
    if (src && dst) {
      const link = computeGcpLinkMetrics(src.region, dst.region);
      e.oneWayMs = link.oneWayMs + (em ? em.addedOneWayMs : 0);
      e.isCrossRegion = link.isCrossRegion;
      e._egressRate = link.egressPerGbUsd;
    }
  }

  const globalHasJitter = arch.nodes.some((n) => n.policies.has('JITTER_BUDGET'));

  let totalCleanDemand = 0;
  let totalDdosDemand = 0;
  let totalBlockedDdos = 0;
  let maxSourcePayloadKb = 0;

  const specsByNode = {};
  for (const n of arch.nodes) {
    specsByNode[n.id] = resolveNodeSkuSpecs(n);
  }

  for (const node of ordered) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const specs = specsByNode[node.id];
    const nm = chaos.byNodeId[node.id];
    node.chaosBadges = nm?.badges || [];
    const outEdges = arch.edges.filter((e) => e.from === node.id && nodeMap[e.to]);

    // 1. Traffic Generator Source Nodes pump live traffic!
    if (svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS') {
      const isAttack = svc.behavior === 'SOURCE_DDOS';
      const srcChaosMult = isAttack ? 1.0 : chaos.sourceRpsMult;
      const pumped = Math.max(0, node.pumpRps * arch.loadMultiplier * waveFactor * srcChaosMult);
      const effPayloadKb = specs.payloadKb * chaos.payloadKbMult;
      if (isAttack) totalDdosDemand += pumped;
      else {
        totalCleanDemand += pumped;
        if (pumped > 0) maxSourcePayloadKb = Math.max(maxSourcePayloadKb, effPayloadKb);
      }

      node.cleanInflowRps = isAttack ? 0 : pumped;
      node.ddosInflowRps = isAttack ? pumped : 0;
      node.goodputRps = isAttack ? 0 : pumped;
      node.localLatencyMs = 0;
      node.utilization = outEdges.length > 0 ? Math.min(1, pumped / 5000) : 0;

      _distributeFlowToEdges(
        node,
        outEdges,
        nodeMap,
        specsByNode,
        isAttack ? 0 : pumped,
        isAttack ? pumped : 0,
        0,
        0,
        inClean,
        inDdos,
        inRetry,
        upstreamPathLatencyMs,
        chaos,
        effPayloadKb
      );
      continue;
    }

    // 2. If node is inside a Failed GCP Region Outage box OR hit by a fatal Zonal/DB Chaos crash, its capacity drops to 0!
    if ((node.regionFailed && !specs.isGlobalEffective) || nm?.forceOffline) {
      node.cleanInflowRps = inClean[node.id];
      node.ddosInflowRps = inDdos[node.id];
      node.retryInflowRps = inRetry[node.id];
      node.goodputRps = 0;
      node.timeoutRps = node.cleanInflowRps;
      node.utilization = nm?.forceOffline ? 1.0 : 0;
      node.localLatencyMs = arch.clientTimeoutMs;
      node.breakerOpenFraction = 1.0;
      continue;
    }

    // 3. Cloud Armor / WAF Shield scrubs volumetric DDoS before hitting downstream compute/DB!
    let cleanArriving = inClean[node.id];
    let ddosArriving = inDdos[node.id];
    node.blockedRps = 0;

    if (svc.behavior === 'WAF_SHIELD') {
      const scrubbed = ddosArriving * specs.ddosScrubRate;
      node.blockedRps = scrubbed;
      totalBlockedDdos += scrubbed;
      ddosArriving -= scrubbed;
    }

    // 4. Cache Hit-Rate Dynamics (Cloud CDN & Memorystore Redis + Active Cache Stampede Chaos)
    if (svc.behavior === 'EDGE_CACHE' || svc.behavior === 'MEM_CACHE') {
      if (nm && nm.forceCacheHitRate !== null) {
        node.hitRate = nm.forceCacheHitRate;
      } else if (arch.cacheFlushTimerSec > 0 && svc.behavior === 'MEM_CACHE') {
        const sfFloor = node.policies.has('SINGLEFLIGHT') ? 0.80 : 0.04;
        const warmFrac = 1 - Math.min(1, arch.cacheFlushTimerSec / 4.5);
        node.hitRate = sfFloor + (node.baseHitRate - sfFloor) * warmFrac;
      } else {
        node.hitRate = node.baseHitRate;
      }
    }

    const capMult = nm ? nm.capacityMult : 1.0;
    const slowMult = nm ? nm.slowdownMult : 1.0;
    const addedLatMs = nm ? nm.addedLatencyMs : 0;
    const connHoldMult = nm ? nm.connectionHoldMult : 1.0;
    const maxConnMult = nm ? nm.maxConnMult : 1.0;
    const survivalCap = nm ? nm.goodputSurvivalCap : 1.0;

    // 5. Internal Retry Storm Backlog + Singleflight Coalescing
    const hasJitter = node.policies.has('JITTER_BUDGET') || globalHasJitter;
    const baseCapNow = Math.max(20, node.currentUnits * specs.capacityPerUnitRps * capMult);
    const retryCap = hasJitter ? Math.max(20, cleanArriving * 0.15) : baseCapNow * 3.6;
    const localRetries = Math.min(retryCap, node.retryBacklogRps);
    let retryArriving = inRetry[node.id] + localRetries;

    if (node.policies.has('SINGLEFLIGHT')) {
      const excessBurst = Math.max(0, cleanArriving - baseCapNow * 0.78);
      cleanArriving -= excessBurst * 0.72;
      retryArriving *= 0.16;
    }

    const totalAttemptedRps = cleanArriving + ddosArriving + retryArriving;

    // 6. Transient GCP Autoscaling Spin-Up & Cloud Run Cold-Start Physics!
    const targetUtil = 0.70;
    const rawDesired =
      totalAttemptedRps <= 1
        ? node.minUnits
        : Math.ceil(totalAttemptedRps / Math.max(10, specs.capacityPerUnitRps * targetUtil));
    node.desiredUnits = Math.max(node.minUnits, Math.min(node.maxUnits, rawDesired));

    const spinTau =
      node.desiredUnits > node.currentUnits
        ? Math.max(0.4, svc.autoscaleSpinupSec)
        : Math.max(4.0, svc.autoscaleSpinupSec * 1.6);
    node.currentUnits += ((node.desiredUnits - node.currentUnits) / spinTau) * h * 2.4;
    node.currentUnits = Math.max(node.minUnits, Math.min(node.maxUnits, node.currentUnits));

    // Serverless Cold-Start spike when scaling up from minUnits === 0!
    if (specs.coldStartPenaltyMs > 0 && node.minUnits === 0 && node.desiredUnits > node.currentUnits + 0.35) {
      const deficitFrac = Math.min(1, (node.desiredUnits - node.currentUnits) / Math.max(1, node.desiredUnits));
      const targetColdMs = specs.coldStartPenaltyMs * deficitFrac;
      node.coldStartActiveMs += (targetColdMs - node.coldStartActiveMs) * Math.min(1, h * 6);
    } else {
      node.coldStartActiveMs *= Math.max(0, 1 - h * 3.5);
      if (node.coldStartActiveMs < 1) node.coldStartActiveMs = 0;
    }

    const activeUnitsForCap = Math.max(0.35, node.currentUnits);
    const nominalCapRps = activeUnitsForCap * specs.capacityPerUnitRps * capMult;
    const maxQueueDepth =
      svc.behavior === 'ASYNC_QUEUE'
        ? Math.max(25000, nominalCapRps * 12)
        : Math.max(100, nominalCapRps * 1.35);

    const qRatio = Math.min(1.5, node.queueDepth / Math.max(1, maxQueueDepth));

    // 7. Cloud SQL Max-Connections Wall & Lock Contention vs Cloud Spanner Linear Scale
    let connectionWallPenalty = 1.0;
    const estConnections =
      totalAttemptedRps *
      (((specs.baseLatencyMs * node.faultSlowdown * slowMult) + addedLatMs) / 1000) *
      14 *
      connHoldMult;
    node.activeConnections = Math.round(estConnections);
    if (specs.maxConnectionsPerUnit > 0) {
      const maxConn = Math.max(8, activeUnitsForCap * specs.maxConnectionsPerUnit * maxConnMult);
      if (estConnections > maxConn * 0.85) {
        const connOver = (estConnections - maxConn * 0.85) / Math.max(10, maxConn);
        connectionWallPenalty = 1 + 4.5 * Math.pow(connOver, 1.8);
      }
    }

    const overloadDepth = Math.max(0, qRatio - 0.46);
    const contentionPenalty =
      (1 + 4.4 * Math.pow(overloadDepth, svc.contentionExponent * 0.65)) * connectionWallPenalty;
    const effectiveCapRps = Math.max(
      4,
      nominalCapRps / (contentionPenalty * Math.max(1, node.faultSlowdown * slowMult))
    );

    // 8. CoDel + LIFO Load Shedding Policy
    let shedRps = 0;
    let admittedRps = totalAttemptedRps;
    if (node.policies.has('CODEL_SHED')) {
      const ceiling = effectiveCapRps * (qRatio > 0.16 ? 0.93 : 0.98);
      if (admittedRps > ceiling) {
        shedRps = admittedRps - ceiling;
        admittedRps = ceiling;
      }
      if (qRatio > 0.18) {
        node.queueDepth = Math.max(0, node.queueDepth - node.queueDepth * 4.2 * h);
      }
    }

    const drainRps = Math.min(effectiveCapRps, admittedRps + node.queueDepth / Math.max(h, 0.02));
    const queueWaitMs =
      svc.behavior === 'ASYNC_QUEUE'
        ? specs.baseLatencyMs + addedLatMs
        : (node.queueDepth / Math.max(15, effectiveCapRps)) * 1000 +
          specs.baseLatencyMs * node.faultSlowdown * slowMult * (1 + overloadDepth * 3.0) +
          addedLatMs +
          node.coldStartActiveMs;

    let timeoutFrac = 0;
    if (svc.behavior !== 'ASYNC_QUEUE' && queueWaitMs > arch.clientTimeoutMs * 0.65) {
      timeoutFrac = Math.min(
        0.93,
        ((queueWaitMs - arch.clientTimeoutMs * 0.65) / Math.max(80, arch.clientTimeoutMs)) * 0.95
      );
    }
    if (svc.behavior !== 'ASYNC_QUEUE' && qRatio >= 0.98 && !node.policies.has('CODEL_SHED')) {
      timeoutFrac = Math.max(timeoutFrac, 0.78);
    }

    const timeoutRps =
      svc.behavior === 'ASYNC_QUEUE'
        ? 0
        : timeoutFrac *
          (admittedRps * 0.65 + (node.queueDepth / Math.max(0.25, arch.clientTimeoutMs / 1000)) * 0.35);

    const dQ = admittedRps - drainRps - timeoutRps * 0.55;
    node.queueDepth = Math.max(0, Math.min(maxQueueDepth * 1.25, node.queueDepth + dQ * h));

    const cleanShare = totalAttemptedRps > 0 ? cleanArriving / totalAttemptedRps : 1;
    const timelyFrac = Math.max(0.04, 1 - timeoutFrac * 0.92);
    const nodeCleanGoodput = drainRps * cleanShare * timelyFrac * survivalCap;

    // 9. Metastable Retry Storm Feedback Integration
    const breakerDamp = node.policies.has('CIRCUIT_BREAKER') ? 0.08 : 1.0;
    const jitterDecay = hasJitter ? 5.2 : chaos.disableJitterDecay ? 0.55 : 1.32;
    const retrySpawn =
      timeoutRps *
      cleanShare *
      Math.max(0, arch.maxClientRetries) *
      0.86 *
      breakerDamp *
      chaos.retrySpawnMult;
    node.retryBacklogRps = Math.max(
      0,
      Math.min(
        specs.capacityPerUnitRps * node.maxUnits * 4.2,
        node.retryBacklogRps + (retrySpawn - node.retryBacklogRps * jitterDecay) * h
      )
    );

    if (node.policies.has('CIRCUIT_BREAKER')) {
      const tripTarget =
        timeoutFrac > 0.22 || node.faultSlowdown * slowMult > 2.2 || addedLatMs > 500 ? 0.88 : 0;
      node.breakerOpenFraction += (tripTarget - node.breakerOpenFraction) * Math.min(1, h * 5);
    } else {
      node.breakerOpenFraction = 0;
    }

    node.cleanInflowRps = cleanArriving;
    node.ddosInflowRps = ddosArriving;
    node.retryInflowRps = retryArriving;
    node.goodputRps = nodeCleanGoodput;
    node.shedRps = shedRps;
    node.timeoutRps = timeoutRps + drainRps * cleanShare * timelyFrac * (1 - survivalCap);
    node.utilization = Math.min(1.5, totalAttemptedRps / Math.max(1, effectiveCapRps));
    node.localLatencyMs = Math.min(9999, queueWaitMs * (1 + 0.28 * Math.min(1.3, node.utilization)));

    if (svc.behavior === 'AI_ACCELERATOR') {
      const ctxBoost = node.config?.contextWindow === '128k' ? 28 : node.config?.contextWindow === '32k' ? 14 : 0;
      const chaosKvBoost = chaos.aiTokenBloatMult > 1 ? 26 : 0;
      node.kvCachePct = Math.min(
        100,
        Math.round(16 + ctxBoost + chaosKvBoost + qRatio * 55 + Math.min(1.2, node.utilization) * 20)
      );
    }

    // 10. Forward remaining (cache-miss / post-queue) traffic along outgoing wires!
    if (outEdges.length > 0) {
      const passThrough =
        svc.behavior === 'EDGE_CACHE' || svc.behavior === 'MEM_CACHE'
          ? Math.max(0.02, 1 - node.hitRate)
          : 1.0;
      const fwdClean =
        (svc.behavior === 'ASYNC_QUEUE'
          ? drainRps * cleanShare
          : Math.min(cleanArriving, effectiveCapRps * 1.45)) * passThrough;
      const fwdDdos =
        (svc.behavior === 'ASYNC_QUEUE' ? 0 : Math.min(ddosArriving, effectiveCapRps)) * passThrough;
      const fwdRetry =
        (svc.behavior === 'ASYNC_QUEUE' ? 0 : retryArriving * 0.72) * passThrough;

      const cumulativeLat = upstreamPathLatencyMs[node.id] + node.localLatencyMs * passThrough;
      _distributeFlowToEdges(
        node,
        outEdges,
        nodeMap,
        specsByNode,
        fwdClean,
        fwdDdos,
        fwdRetry,
        cumulativeLat,
        inClean,
        inDdos,
        inRetry,
        upstreamPathLatencyMs,
        chaos,
        maxSourcePayloadKb > 0 ? maxSourcePayloadKb : 18 * chaos.payloadKbMult
      );
    }
  }

  // Global End-to-End Architecture Rollup & Plain-English Bottleneck Diagnosis
  let bottleneckSurvival = 1.0;
  let maxLeafLatencyMs = 0;
  let totalInflowAll = 0;
  let totalRetryAll = 0;
  let coldStartNodes = 0;
  let policiesCount = 0;
  let worstNode = null;
  let worstUtil = 0;

  const hasConnectedBackend = arch.edges.length > 0;

  for (const n of arch.nodes) {
    const svc = GCP_SERVICE_MAP[n.serviceId];
    policiesCount += n.policies.size;
    if (n.coldStartActiveMs > 25) coldStartNodes++;
    if (svc?.behavior === 'SOURCE_CLEAN' || svc?.behavior === 'SOURCE_DDOS') continue;

    const nodeTotalIn = n.cleanInflowRps + n.ddosInflowRps + n.retryInflowRps;
    totalInflowAll += nodeTotalIn;
    totalRetryAll += n.retryInflowRps;

    if (n.utilization > worstUtil && nodeTotalIn > 4) {
      worstUtil = n.utilization;
      worstNode = n;
    }

    if (n.cleanInflowRps > 4) {
      if (n.critical) {
        const survival = Math.min(1, n.goodputRps / Math.max(1, n.cleanInflowRps));
        bottleneckSurvival = Math.min(bottleneckSurvival, survival);
        const totalPathP99 = upstreamPathLatencyMs[n.id] + n.localLatencyMs;
        if (totalPathP99 > maxLeafLatencyMs) maxLeafLatencyMs = totalPathP99;
      } else if (!n.policies.has('CIRCUIT_BREAKER') && n.timeoutRps > 25) {
        const drag = Math.max(0.22, 1 - (n.timeoutRps / Math.max(50, nodeTotalIn)) * 0.85);
        bottleneckSurvival = Math.min(bottleneckSurvival, drag);
        maxLeafLatencyMs = Math.max(maxLeafLatencyMs, upstreamPathLatencyMs[n.id] + n.localLatencyMs);
      }
    } else if (n.critical) {
      // Check if this critical tier was completely partitioned off from an active upstream caller with no healthy failover sibling
      const severedFromActiveCaller = arch.edges.some((e) => {
        if (e.to !== n.id || !e.chaosSevered) return false;
        const caller = nodeMap[e.from];
        return caller && (caller.cleanInflowRps > 4 || caller.goodputRps > 4);
      });
      if (severedFromActiveCaller) {
        const cat = svc?.category || 'compute';
        const hasHealthySibling = arch.nodes.some(
          (sib) =>
            sib.id !== n.id &&
            (GCP_SERVICE_MAP[sib.serviceId]?.category || 'compute') === cat &&
            sib.goodputRps > 4
        );
        if (!hasHealthySibling) {
          bottleneckSurvival = 0;
          maxLeafLatencyMs = Math.max(maxLeafLatencyMs, arch.clientTimeoutMs);
        }
      }
    }
  }

  const activeBackendReceivers = arch.nodes.filter((n) => {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    return b !== 'SOURCE_CLEAN' && b !== 'SOURCE_DDOS' && n.goodputRps > 1;
  });
  if (totalCleanDemand > 10 && hasConnectedBackend && activeBackendReceivers.length === 0) {
    bottleneckSurvival = 0;
    maxLeafLatencyMs = arch.clientTimeoutMs * 2;
  }

  const effectivePayloadKb = maxSourcePayloadKb > 0 ? maxSourcePayloadKb : 18 * chaos.payloadKbMult;
  let crossRegionHops = 0;
  for (const e of arch.edges) {
    if (e.isCrossRegion && e.flowRps > 5) crossRegionHops++;
    const srcSpecs = specsByNode[e.from];
    const avgKb =
      srcSpecs?.payloadKb && srcSpecs.payloadKb !== 18
        ? srcSpecs.payloadKb * chaos.payloadKbMult
        : effectivePayloadKb;
    const gbPerMonth = (e.flowRps * avgKb * 2_592_000 * 0.30) / (1024 * 1024);
    e.egressUsdPerMonth = e.isCrossRegion ? gbPerMonth * (e._egressRate || 0.02) : 0;
  }

  const goodputPct =
    totalCleanDemand <= 0 || !hasConnectedBackend
      ? 100
      : Math.max(0, Math.min(100, bottleneckSurvival * 100));
  const goodputRps = (totalCleanDemand * goodputPct) / 100;
  const retryAmp =
    totalInflowAll > 10
      ? 1 + totalRetryAll / Math.max(50, totalInflowAll - totalRetryAll)
      : 1.0;

  const trapped =
    arch.loadMultiplier <= 1.28 &&
    totalCleanDemand > 50 &&
    goodputPct < 68 &&
    totalRetryAll > totalCleanDemand * 0.22;

  let bottleneckSummary = 'Drop End Users and connect GCP services to simulate live traffic.';
  let bottleneckSeverity = 'info';
  if (arch.nodes.length > 0 && totalCleanDemand > 0) {
    const leadChaos = chaos.activeSummaries[0];
    if (leadChaos && (goodputPct < 92 || maxLeafLatencyMs > 260)) {
      bottleneckSeverity = goodputPct < 70 ? 'critical' : 'warning';
      bottleneckSummary = `⚡ Chaos (${leadChaos.name} on ${leadChaos.targetLabel}): ${leadChaos.statusNote} — Click ✦ Optimize to mitigate.`;
    } else if (totalDdosDemand > 500 && totalBlockedDdos < totalDdosDemand * 0.8) {
      bottleneckSeverity = 'critical';
      bottleneckSummary = `Unshielded DDoS (${Math.round(totalDdosDemand).toLocaleString()} RPS) — Drag Cloud Armor onto the ingress wire.`;
    } else if (trapped && worstNode) {
      bottleneckSeverity = 'critical';
      bottleneckSummary = `Retry-Storm Lockup on ${worstNode.label} — Select it to upgrade instance tier or click Auto-Fix.`;
    } else if (worstNode && worstUtil > 0.96) {
      bottleneckSeverity = 'warning';
      const wSpec = specsByNode[worstNode.id];
      bottleneckSummary = `Bottleneck: ${worstNode.label} (${wSpec.shortSpec}) at ${Math.round(worstUtil * 100)}% load — Upgrade SKU or scale max units.`;
    } else if (coldStartNodes > 0) {
      bottleneckSeverity = 'warning';
      bottleneckSummary = `Serverless cold-start spike detected — Select Cloud Run/Functions and set Min Instances ≥ 2.`;
    } else if (leadChaos) {
      bottleneckSeverity = 'healthy';
      bottleneckSummary = `Resilient under Chaos (${chaos.activeCount} active) · ${Math.round(goodputRps).toLocaleString()} RPS served at ${Math.min(9999, Math.round(maxLeafLatencyMs))} ms P99.`;
    } else {
      bottleneckSeverity = 'healthy';
      bottleneckSummary = `Architecture healthy · ${Math.round(goodputRps).toLocaleString()} RPS served at ${Math.min(9999, Math.round(maxLeafLatencyMs))} ms P99.`;
    }
  }

  arch.telemetry = {
    cleanDemandRps: Math.round(totalCleanDemand),
    ddosDemandRps: Math.round(totalDdosDemand),
    blockedDdosRps: Math.round(totalBlockedDdos),
    effectiveTotalInflowRps: Math.round(totalInflowAll),
    goodputRps: Math.round(goodputRps),
    goodputPct,
    endToEndP99Ms: Math.min(9999, Math.round(maxLeafLatencyMs)),
    crossRegionHopCount: crossRegionHops,
    retryAmplification: Number(retryAmp.toFixed(2)),
    trappedInMetastable: trapped,
    coldStartNodesCount: coldStartNodes,
    activePoliciesCount: policiesCount,
    activeChaosCount: chaos.activeCount,
    bottleneckNodeId: worstNode && worstUtil > 0.85 ? worstNode.id : null,
    bottleneckSeverity,
    bottleneckSummary,
  };
}

function _distributeFlowToEdges(
  srcNode,
  outEdges,
  nodeMap,
  specsByNode,
  cleanRps,
  ddosRps,
  retryRps,
  basePathLatMs,
  inClean,
  inDdos,
  inRetry,
  upstreamPathLatencyMs,
  chaos = null,
  payloadKb = 18
) {
  if (outEdges.length === 0) return;
  const srcSvc = GCP_SERVICE_MAP[srcNode.serviceId];
  const isLoadBalancer =
    srcSvc?.behavior === 'EDGE_LB' ||
    srcSvc?.behavior === 'SOURCE_CLEAN' ||
    srcSvc?.behavior === 'SOURCE_DDOS' ||
    srcSvc?.behavior === 'EDGE_CACHE' ||
    srcSvc?.behavior === 'WAF_SHIELD';

  const byCategory = {};
  for (const e of outEdges) {
    const dst = nodeMap[e.to];
    const cat = GCP_SERVICE_MAP[dst.serviceId]?.category || 'compute';
    if (!byCategory[cat]) byCategory[cat] = [];
    byCategory[cat].push(e);
  }

  for (const groupEdges of Object.values(byCategory)) {
    const healthyEdges = groupEdges.filter((e) => {
      if (chaos?.byEdgeId?.[e.id]?.severed) return false;
      const dst = nodeMap[e.to];
      const dstGlobal = specsByNode[dst.id]?.isGlobalEffective;
      if (dst.regionFailed && !dstGlobal) return false;
      if (chaos?.byNodeId?.[dst.id]?.forceOffline) return false;
      return true;
    });

    const activeGroup = isLoadBalancer && healthyEdges.length > 0 ? healthyEdges : groupEdges;
    const weightSum =
      groupEdges.length > 1
        ? activeGroup.reduce((s, e) => s + Math.max(0.05, e.weight), 0)
        : 1;

    for (const e of activeGroup) {
      const em = chaos?.byEdgeId?.[e.id];
      if (em?.severed) {
        e.flowRps = 0;
        e.ddosFlowRps = 0;
        e.retryFlowRps = 0;
        continue;
      }

      const dst = nodeMap[e.to];
      const breakerPass = dst.policies.has('CIRCUIT_BREAKER')
        ? 1 - dst.breakerOpenFraction * 0.88
        : 1.0;
      const share =
        groupEdges.length > 1 ? Math.max(0.05, e.weight) / Math.max(0.05, weightSum) : e.weight;

      let cFlow = cleanRps * share * breakerPass;
      let dFlow = ddosRps * share * breakerPass;
      let rFlow = retryRps * share * breakerPass;

      // Bandwidth Throttle Chaos (caps wire MB/s)
      if (em && em.bandwidthCapMbPerSec !== null && payloadKb > 0) {
        const totalWireRps = cFlow + dFlow + rFlow;
        const wireMbPerSec = (totalWireRps * payloadKb) / 1024;
        if (wireMbPerSec > em.bandwidthCapMbPerSec) {
          const throttleRatio = em.bandwidthCapMbPerSec / wireMbPerSec;
          cFlow *= throttleRatio;
          dFlow *= throttleRatio;
          rFlow *= throttleRatio;
        }
      }

      // Packet Loss Chaos (drops clean packets & spawns TCP/client retry traffic)
      if (em && em.packetLossFrac > 0) {
        const lostClean = cFlow * em.packetLossFrac;
        cFlow -= lostClean;
        rFlow += lostClean * 0.85;
      }

      e.flowRps = cFlow + dFlow + rFlow;
      e.ddosFlowRps = dFlow;
      e.retryFlowRps = rFlow;

      inClean[dst.id] += cFlow;
      inDdos[dst.id] += dFlow;
      inRetry[dst.id] += rFlow;

      // Add round-trip wire latency contribution (2 × oneWayMs for sync request/response)
      const hopRtt = GCP_SERVICE_MAP[dst.serviceId]?.behavior === 'ASYNC_QUEUE' ? e.oneWayMs : e.oneWayMs * 2;
      upstreamPathLatencyMs[dst.id] = Math.max(
        upstreamPathLatencyMs[dst.id],
        basePathLatMs + hopRtt
      );
    }
  }
}

export function triggerGcpCacheStampede(arch) {
  arch.cacheFlushTimerSec = 4.5;
  for (const n of arch.nodes) {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    if (b === 'MEM_CACHE' || b === 'EDGE_CACHE') {
      n.hitRate = 0.04;
      arch.shockwaves.push({ x: n.x, y: n.y, age: 0, maxAge: 1.6, color: '#f59e0b' });
    }
  }
}

/**
 * Computes the Cusp-Catastrophe Bifurcation & Retry Hysteresis Manifold
 * across traffic multiplier 0.4x -> 3.0x -> 0.4x on an isolated clone of the current GCP diagram!
 */
export function computeGcpHysteresisManifold(arch) {
  if (arch.nodes.length === 0 || arch.edges.length === 0) {
    const flat = [0.4, 1.0, 1.6, 2.2, 3.0].map((load) => ({ load, goodputPct: 100 }));
    return { upCurve: flat, downCurve: flat, maxHysteresisGapPct: 0 };
  }

  const spec = serializeArchitectureSpec(arch);
  spec.waveMode = 'STEADY';
  const sandbox = createArchitectureFromSpec(spec);

  const loads = [];
  for (let m = 0.4; m <= 3.01; m += 0.2) loads.push(Number(m.toFixed(2)));

  const upCurve = [];
  for (const m of loads) {
    sandbox.loadMultiplier = m;
    for (let k = 0; k < 36; k++) _substepGcp(sandbox, 0.06);
    upCurve.push({ load: m, goodputPct: sandbox.telemetry.goodputPct });
  }

  const downCurve = [];
  for (let i = loads.length - 1; i >= 0; i--) {
    const m = loads[i];
    sandbox.loadMultiplier = m;
    for (let k = 0; k < 36; k++) _substepGcp(sandbox, 0.06);
    downCurve.push({ load: m, goodputPct: sandbox.telemetry.goodputPct });
  }
  downCurve.reverse();

  let maxGap = 0;
  for (let i = 0; i < loads.length; i++) {
    maxGap = Math.max(maxGap, upCurve[i].goodputPct - downCurve[i].goodputPct);
  }

  return {
    upCurve,
    downCurve,
    maxHysteresisGapPct: maxGap,
  };
}
