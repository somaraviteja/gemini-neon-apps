import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONSENSUS_MODES,
  OPTICAL_MEDIA,
  SPEED_OF_LIGHT_VACUUM_KM_S,
} from '../src/constants.js';
import {
  CABLE_MAP,
  CLOUD_REGIONS,
  LANDMASS_POLYGONS,
  REGION_MAP,
  SUBSEA_CABLES,
} from '../src/world-network.js';
import {
  buildOpticalRoutingMatrix,
  computeCableGeometricKm,
  computeCableOneWayMs,
  computeLeoLaserOneWayMs,
  computeVacuumGeodesicRttMs,
  haversineKm,
  solveGlobalSpacetime,
} from '../src/relativity-solver.js';
import {
  evaluateTopologyFinOps,
  formatUsdCompact,
  optimizeGlobalTopology,
} from '../src/finops.js';
import { getPresetById, PRESETS } from '../src/presets.js';
import { MISSIONS } from '../src/challenges.js';
import {
  exportTopologyJson,
  generateArchitectureSvgPoster,
  generateSpannerCockroachSql,
  generateTerraformHcl,
  parseTopologyJson,
} from '../src/export-io.js';
import { latLonToVec3, projectPoint3D } from '../src/renderer.js';

test('P01: Global demand weights across all 18 Cloud Regions are positive and sum to 1.000', () => {
  assert.equal(CLOUD_REGIONS.length, 18);
  const sum = CLOUD_REGIONS.reduce((s, r) => s + r.demandWeight, 0);
  assert.ok(Math.abs(sum - 1.0) < 1e-6, `Expected weights to sum to 1.0, got ${sum}`);
  for (const r of CLOUD_REGIONS) {
    assert.ok(r.lat >= -90 && r.lat <= 90);
    assert.ok(r.lon >= -180 && r.lon <= 180);
    assert.ok(r.monthlyReplicaUsd > 500);
  }
});

test('P02: All 30 subsea & dark-fiber cables reference valid region endpoints and have positive geodesic distances', () => {
  assert.equal(SUBSEA_CABLES.length, 30);
  for (const c of SUBSEA_CABLES) {
    assert.ok(REGION_MAP[c.from], `Unknown from region ${c.from}`);
    assert.ok(REGION_MAP[c.to], `Unknown to region ${c.to}`);
    const km = computeCableGeometricKm(c);
    assert.ok(km > 100 && km < 25000, `Cable ${c.id} invalid km: ${km}`);
  }
});

test('P03: Einstein causal invariance — no optical fiber or LEO route ever violates vacuum speed-of-light lower bound', () => {
  for (const mediumId of Object.keys(OPTICAL_MEDIA)) {
    const matrix = buildOpticalRoutingMatrix({ mediumId });
    for (const rA of CLOUD_REGIONS) {
      for (const rB of CLOUD_REGIONS) {
        if (rA.id === rB.id) continue;
        const route = matrix[rA.id][rB.id];
        assert.ok(route.reachable, `${rA.id} -> ${rB.id} should be reachable`);
        const vacBound = computeVacuumGeodesicRttMs(rA.id, rB.id);
        assert.ok(
          route.rttMs >= vacBound - 1e-6,
          `Causality violation (${mediumId}) ${rA.id}->${rB.id}: rtt=${route.rttMs} < vacuum=${vacBound}`
        );
      }
    }
  }
});

test('P04: Hollow-Core Photonic Crystal Fiber (n=1.003) propagates ~31% faster than SMF-28 Subsea Silica (n=1.4682)', () => {
  const marea = CABLE_MAP['marea'];
  const silica = computeCableOneWayMs(marea, 'SMF28_SILICA');
  const hollow = computeCableOneWayMs(marea, 'HOLLOW_CORE_PCF');
  const speedupPct = ((silica.oneWayMs - hollow.oneWayMs) / silica.oneWayMs) * 100;
  assert.ok(speedupPct > 29 && speedupPct < 36, `Expected ~32% speedup, got ${speedupPct}%`);
});

test('P05: Severing Red Sea cables (SEA-ME-WE-6 & PEACE) triggers Dijkstra BGP failover around Cape of Good Hope (2Africa) with realistic latency jump', () => {
  const intact = buildOpticalRoutingMatrix({ mediumId: 'SMF28_SILICA' });
  const severed = buildOpticalRoutingMatrix({
    mediumId: 'SMF28_SILICA',
    severedCableIds: new Set(['seamewe6-redsea', 'peace-redsea']),
  });

  const milanMumbaiIntact = intact['eu-south-1']['ap-south-1'];
  const milanMumbaiCut = severed['eu-south-1']['ap-south-1'];

  assert.ok(milanMumbaiIntact.reachable);
  assert.ok(milanMumbaiCut.reachable, 'Should failover around Africa via 2Africa');
  assert.ok(
    milanMumbaiCut.rttMs > milanMumbaiIntact.rttMs + 70,
    `Expected +70ms+ Cape of Good Hope detour, got ${milanMumbaiIntact.rttMs} -> ${milanMumbaiCut.rttMs}`
  );
  assert.ok(
    milanMumbaiCut.hops.includes('af-south-1'),
    `Expected Cape Town (af-south-1) in failover hops: ${milanMumbaiCut.hops.join('->')}`
  );
});

test('P06: LEO Orbital Laser fallback heals disconnected regional partitions and beats multi-detour silica on antipodal routes', () => {
  // Sever all 3 North Atlantic cables + EllaLink + 2Africa-West
  const cutAllAtlantic = new Set(['marea', 'dunant', 'grace-hopper', 'ellalink', '2africa-west']);
  const fiberOnly = buildOpticalRoutingMatrix({
    mediumId: 'SMF28_SILICA',
    severedCableIds: cutAllAtlantic,
    leoFallbackEnabled: false,
  });
  const withLeo = buildOpticalRoutingMatrix({
    mediumId: 'SMF28_SILICA',
    severedCableIds: cutAllAtlantic,
    leoFallbackEnabled: true,
  });

  const londonVaFiber = fiberOnly['eu-west-2']['us-east-1'];
  const londonVaLeo = withLeo['eu-west-2']['us-east-1'];
  assert.ok(londonVaLeo.rttMs < londonVaFiber.rttMs);
  assert.ok(londonVaLeo.usesLeo);

  const leoDirect = computeLeoLaserOneWayMs('eu-west-2', 'us-east-1');
  assert.ok(leoDirect.oneWayMs > 18 && leoDirect.oneWayMs < 35);
});

test('P07: Raft 5-node Quorum commits at the 3rd-fastest replica (median wavefront), unaffected by 2 slow or partitioned tail replicas', () => {
  const st = solveGlobalSpacetime({
    activeRegionIds: ['us-east-1', 'ca-central-1', 'eu-west-1', 'ap-northeast-1', 'ap-southeast-2'],
    leaderRegionId: 'us-east-1',
    consensusModeId: 'RAFT_QUORUM',
  });

  assert.equal(st.requiredAcks, 3);
  assert.equal(st.hasQuorum, true);
  // 1st ack: us-east-1 (local), 2nd ack: ca-central-1, 3rd ack: eu-west-1 (~65-85ms), much faster than Sydney (>200ms)
  assert.ok(st.coordinatorCommitMs < 95, `Expected transatlantic 3rd-ack < 95ms, got ${st.coordinatorCommitMs}`);

  // All-Region Sync Zero-RPO must wait for farthest node (Sydney)
  const syncAll = solveGlobalSpacetime({
    activeRegionIds: ['us-east-1', 'ca-central-1', 'eu-west-1', 'ap-northeast-1', 'ap-southeast-2'],
    leaderRegionId: 'us-east-1',
    consensusModeId: 'SYNC_ZERO_RPO',
  });
  assert.ok(syncAll.coordinatorCommitMs > 180);
});

test('P08: Spanner TrueTime enforces max(PaxosMajorityRTT, 2ε) commit-wait and guarantees strictly 0.0 ms causal split-brain window', () => {
  // Regional compact cluster (Virginia, Montreal, Iowa) where fiber RTT < 28ms, tested with huge clock skew ε = 18ms (2ε = 36ms)
  const highEps = solveGlobalSpacetime({
    activeRegionIds: ['us-east-1', 'ca-central-1', 'us-central-1'],
    leaderRegionId: 'us-east-1',
    consensusModeId: 'SPANNER_TRUETIME',
    clockUncertaintyEpsilonMs: 18.0,
  });
  assert.equal(highEps.causalAnomalyWindowMs, 0);
  assert.ok(Math.abs(highEps.coordinatorCommitMs - 36.0) < 0.01);

  // Compare with Edge CRDT Async under same ε = 18ms -> large split-brain causal anomaly window
  const crdt = solveGlobalSpacetime({
    activeRegionIds: ['us-east-1', 'eu-central-1', 'ap-northeast-1'],
    leaderRegionId: 'us-east-1',
    consensusModeId: 'EDGE_CRDT_ASYNC',
    clockUncertaintyEpsilonMs: 18.0,
  });
  assert.ok(crdt.causalAnomalyWindowMs > 70);
});

test('P09: Complete mesh cable severing causes quorum loss when reachable replicas drop below majority', () => {
  // Isolate Dublin completely by cutting MAREA, Grace Hopper, and CeltixConnect Irish Sea
  const st = solveGlobalSpacetime({
    activeRegionIds: ['eu-west-1', 'us-east-1', 'ap-northeast-1'],
    leaderRegionId: 'eu-west-1',
    consensusModeId: 'RAFT_QUORUM',
    severedCableIds: new Set(['marea', 'grace-hopper', 'eu-irish-sea']),
  });
  assert.equal(st.reachableReplicaCount, 1);
  assert.equal(st.hasQuorum, false);
  assert.equal(st.coordinatorCommitMs, Infinity);
});

test('P10: FinOps optimizer dramatically improves Net Annual ROI over single-region us-east-1 monolith while obeying budget cap', () => {
  const monolithPreset = getPresetById('us-east-monolith');
  const monoSt = solveGlobalSpacetime(monolithPreset);
  const monoFin = evaluateTopologyFinOps(monoSt);

  const optimized = optimizeGlobalTopology({
    consensusModeId: 'SPANNER_TRUETIME',
    mediumId: 'SMF28_SILICA',
    transportId: 'QUIC_0RTT',
    clockUncertaintyEpsilonMs: 2.5,
    monthlyBudgetCapUsd: 13_500,
  });

  assert.ok(optimized.finops.totalMonthlyCloudUsd <= 13_500);
  assert.ok(
    optimized.finops.netAnnualRoiUsd > monoFin.netAnnualRoiUsd + 1_200_000,
    `Expected >+$1.2M/yr improvement, got ${monoFin.netAnnualRoiUsd} -> ${optimized.finops.netAnnualRoiUsd}`
  );
  assert.equal(formatUsdCompact(1_850_000), '$1.85M');
});

test('P11: All 5 presets and all 5 scored missions evaluate cleanly with finite scores and achievable pass states', () => {
  assert.equal(PRESETS.length, 5);
  assert.equal(MISSIONS.length, 5);

  for (const p of PRESETS) {
    const st = solveGlobalSpacetime({
      ...p,
      severedCableIds: new Set(p.severedCableIds),
    });
    const fin = evaluateTopologyFinOps(st);
    assert.ok(Number.isFinite(fin.totalMonthlyCloudUsd));
    for (const m of MISSIONS) {
      const res = m.evaluate(st, fin, new Set(p.severedCableIds));
      assert.ok(res.score >= 0 && res.score <= 100);
      assert.ok(Array.isArray(res.checks) && res.checks.length >= 3);
    }
  }

  // Verify Mission 4 (London <-> Tokyo < 120ms) passes with Hollow-Core via Stockholm Polar Express
  const polarSt = solveGlobalSpacetime({
    activeRegionIds: ['eu-west-2', 'eu-north-1', 'ap-northeast-1'],
    leaderRegionId: 'eu-north-1',
    consensusModeId: 'SPANNER_TRUETIME',
    mediumId: 'HOLLOW_CORE_PCF',
  });
  const m4 = MISSIONS[3].evaluate(polarSt, evaluateTopologyFinOps(polarSt), new Set());
  assert.equal(m4.passed, true);
});

test('P12: Terraform HCL, CockroachDB/Spanner SQL, JSON roundtrip, and 1600x1000 Vector SVG Poster exports are valid and complete', () => {
  const st = solveGlobalSpacetime(PRESETS[0]);
  const fin = evaluateTopologyFinOps(st);
  const severed = new Set(['seamewe6-redsea']);

  const hcl = generateTerraformHcl(st, fin, severed);
  assert.ok(hcl.includes('terraform {'));
  assert.ok(hcl.includes('aws_globalaccelerator_accelerator'));
  assert.ok(hcl.includes('region = "eu-west-2"'));

  const sql = generateSpannerCockroachSql(st);
  assert.ok(sql.includes('ALTER DATABASE production_ledger PRIMARY REGION "eu-west-2";'));
  assert.ok(sql.includes('SURVIVE REGION FAILURE'));

  const json = exportTopologyJson({ severedCableIds: severed, leoFallbackEnabled: true }, st, fin);
  const roundtrip = parseTopologyJson(json);
  assert.deepEqual(roundtrip.activeRegionIds, st.activeRegionIds);
  assert.equal(roundtrip.leaderRegionId, 'eu-west-2');
  assert.deepEqual(roundtrip.severedCableIds, ['seamewe6-redsea']);
  assert.equal(roundtrip.leoFallbackEnabled, true);

  assert.throws(() => parseTopologyJson('{"bad":true}'));

  const svg = generateArchitectureSvgPoster(st, fin, severed);
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('QUORUM COMMIT HORIZON'));
  assert.ok(LANDMASS_POLYGONS.length >= 10);
});

test('P13: 3D spherical projection preserves unit radius and front/back hemisphere depth ordering', () => {
  const front = latLonToVec3(0, 0, 1);
  const back = latLonToVec3(0, 180, 1);
  assert.ok(Math.abs(Math.hypot(front.x, front.y, front.z) - 1) < 1e-9);

  const pFront = projectPoint3D(front, 0, 0, 500, 400, 250);
  const pBack = projectPoint3D(back, 0, 0, 500, 400, 250);
  assert.ok(pFront.depth > 0.9 && pFront.visible);
  assert.ok(pBack.depth < -0.9 && !pBack.visible);
  assert.ok(SPEED_OF_LIGHT_VACUUM_KM_S > 299792 && CONSENSUS_MODES.SPANNER_TRUETIME.trueTimeCommitWait);
});

test('P14: Haversine symmetry and antipodal convergence (~20,015 km half-circumference)', () => {
  const d1 = haversineKm(38.95, -77.45, 35.68, 139.65);
  const d2 = haversineKm(35.68, 139.65, 38.95, -77.45);
  assert.ok(Math.abs(d1 - d2) < 1e-9);
  const antipodal = haversineKm(0, 0, 0, 180);
  assert.ok(antipodal > 20010 && antipodal < 20020);
});

test('P15: QUIC 0-RTT strictly reduces client read and write latency vs TLS 1.3 (1-RTT) and Legacy mTLS (2-RTT)', () => {
  const quic = solveGlobalSpacetime({ transportId: 'QUIC_0RTT' });
  const tls13 = solveGlobalSpacetime({ transportId: 'TLS13_1RTT' });
  const legacy = solveGlobalSpacetime({ transportId: 'MTLS_LEGACY' });
  assert.ok(quic.readStats.p95Ms < tls13.readStats.p95Ms);
  assert.ok(tls13.readStats.p95Ms < legacy.readStats.p95Ms);
  assert.ok(quic.writeStats.p95Ms < legacy.writeStats.p95Ms);
});

test('P16: LLM Speculative KV-Edge mode across 7 global regions achieves sub-80ms nearest-GPU prefill P95 without quorum stall', () => {
  const llm = solveGlobalSpacetime(getPresetById('llm-kv-global'));
  assert.equal(llm.requiredAcks, 1);
  assert.ok(llm.readStats.p95Ms < 80, `Expected 7-region LLM edge P95 < 80ms, got ${llm.readStats.p95Ms}`);
});

test('P17: Minkowski diagram worldlines include leader at x=0 km and mark quorum vs non-quorum replicas accurately', () => {
  const st = solveGlobalSpacetime(PRESETS[0]);
  const leaderWl = st.minkowskiEvents.worldlines.find((w) => w.isLeader);
  assert.ok(leaderWl && leaderWl.xKm === 0);
  const inQuorumCount = st.minkowskiEvents.worldlines.filter((w) => w.inQuorum).length;
  assert.equal(inQuorumCount, st.requiredAcks);
});

test('P18: Mission 1 (Escape US-East Monolith) fails on baseline monolith and passes after Auto-Optimize Topology', () => {
  const baseSt = solveGlobalSpacetime(getPresetById('us-east-monolith'));
  const baseFin = evaluateTopologyFinOps(baseSt);
  assert.equal(MISSIONS[0].evaluate(baseSt, baseFin, new Set()).passed, false);

  const opt = optimizeGlobalTopology({
    consensusModeId: 'SPANNER_TRUETIME',
    mediumId: 'SMF28_SILICA',
    transportId: 'QUIC_0RTT',
    monthlyBudgetCapUsd: 13_500,
  });
  assert.equal(MISSIONS[0].evaluate(opt.spacetime, opt.finops, new Set()).passed, true);
});

test('P19: Mission 2 (Survive Red Sea Cable Cut) passes when TrueTime + QUIC + optimal leader are engaged while Red Sea stays cut', () => {
  const cut = new Set(['seamewe6-redsea', 'peace-redsea']);
  const opt = optimizeGlobalTopology({
    consensusModeId: 'SPANNER_TRUETIME',
    mediumId: 'SMF28_SILICA',
    transportId: 'QUIC_0RTT',
    severedCableIds: cut,
    leoFallbackEnabled: true,
    monthlyBudgetCapUsd: 15_000,
  });
  const m2 = MISSIONS[1].evaluate(opt.spacetime, opt.finops, cut);
  assert.equal(m2.passed, true);
});

test('P20: Mission 3 (Zero Split-Brain under 12ms clock drift) passes under Spanner TrueTime across 5 regions', () => {
  const st = solveGlobalSpacetime({
    activeRegionIds: ['us-east-1', 'eu-west-2', 'eu-central-1', 'ap-south-1', 'ap-northeast-1'],
    leaderRegionId: 'eu-west-2',
    consensusModeId: 'SPANNER_TRUETIME',
    transportId: 'QUIC_0RTT',
    clockUncertaintyEpsilonMs: 12.0,
  });
  const m3 = MISSIONS[2].evaluate(st, evaluateTopologyFinOps(st), new Set());
  assert.equal(m3.passed, true);
});
