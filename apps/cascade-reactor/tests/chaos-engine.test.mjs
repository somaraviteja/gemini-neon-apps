import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHAOS_CATEGORIES,
  CHAOS_ITEMS,
  CHAOS_ITEM_MAP,
  clearAllChaosFaults,
  evaluateActiveChaosEffects,
  injectChaosFault,
  isChaosActive,
  searchChaosCatalog,
  stopChaosFault,
  toggleChaosFault,
} from '../src/chaos-engine.js';
import { createArchitectureFromSpec, decodeArchitectureHash, encodeArchitectureHash } from '../src/diagram-state.js';
import { stepGcpPhysics } from '../src/hydro-solver.js';
import { evaluateDataVolumeAndLag } from '../src/data-volume-engine.js';
import { evaluateGenAiTokenEconomics } from '../src/genai-token-engine.js';
import { evaluateSecurityPosture } from '../src/security-posture.js';
import { autoFixGcpBottlenecks } from '../src/finops-roi.js';
import { getGcpTemplateById } from '../src/presets.js';

function settlePhysics(arch, steps = 45, dt = 0.06) {
  for (let i = 0; i < steps; i++) {
    stepGcpPhysics(arch, dt);
  }
  return arch.telemetry;
}

test('Chaos catalog defines 24 Google Cloud-aware items across 6 categories', () => {
  assert.equal(CHAOS_CATEGORIES.length, 6);
  assert.equal(CHAOS_ITEMS.length, 24);
  for (const cat of CHAOS_CATEGORIES) {
    const items = CHAOS_ITEMS.filter((i) => i.category === cat.id);
    assert.equal(items.length, 4, `Expected 4 items in ${cat.id}`);
    for (const item of items) {
      assert.ok(CHAOS_ITEM_MAP[item.id]);
      assert.ok(item.gcpMitigation.length > 15);
    }
  }
  const sqlMatches = searchChaosCatalog('pgbouncer', 'all');
  assert.ok(sqlMatches.some((m) => m.id === 'connection-pool-exhaustion'));
});

test('Database Crash takes down Zonal Cloud SQL (0% goodput) but Regional HA promotes standby and survives', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-serverless-web'));
  const sqlNode = arch.nodes.find((n) => n.serviceId === 'cloud-sql');
  assert.ok(sqlNode);
  sqlNode.config.haMode = 'ZONAL';

  const baseTel = settlePhysics(arch, 35);
  assert.ok(baseTel.goodputPct > 95);

  // Inject DB crash on Zonal Cloud SQL -> complete database outage
  injectChaosFault(arch, 'database-crash', { targetType: 'node', targetId: sqlNode.id });
  assert.equal(isChaosActive(arch, 'database-crash'), true);
  const crashedTel = settlePhysics(arch, 35);
  assert.equal(crashedTel.goodputPct, 0);

  // Upgrade Cloud SQL to Regional HA (or run autoFixGcpBottlenecks) while chaos stays active!
  const actions = autoFixGcpBottlenecks(arch);
  assert.ok(actions.some((a) => a.includes('Regional HA')));
  assert.equal(sqlNode.config.haMode, 'REGIONAL');

  const recoveredTel = settlePhysics(arch, 60);
  assert.ok(recoveredTel.goodputPct > 90, `Expected HA failover recovery >90%, got ${recoveredTel.goodputPct}`);
});

test('Multi-Region Cloud Spanner Paxos quorum survives Database Crash with >94% SLO', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-multiregion-spanner'));
  const spanner = arch.nodes.find((n) => n.serviceId === 'cloud-spanner');
  assert.ok(spanner);

  settlePhysics(arch, 30);
  injectChaosFault(arch, 'database-crash', { targetType: 'node', targetId: spanner.id });
  const tel = settlePhysics(arch, 40);
  assert.ok(tel.goodputPct >= 94, `Expected Multi-Region Spanner >=94% SLO, got ${tel.goodputPct}`);
  assert.ok(spanner.chaosBadges.some((b) => b.includes('Paxos Quorum')));
});

test('Connection Pool Exhaustion degrades unpooled Cloud SQL and is mitigated by Managed PgBouncer', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-serverless-web'));
  arch.loadMultiplier = 1.65;
  const sqlNode = arch.nodes.find((n) => n.serviceId === 'cloud-sql');
  sqlNode.skuId = 'db-custom-2-7680';
  sqlNode.config.connectionPooler = false;

  settlePhysics(arch, 35);
  injectChaosFault(arch, 'connection-pool-exhaustion', { targetType: 'node', targetId: sqlNode.id });
  const exhaustedTel = settlePhysics(arch, 45);
  const exhaustedP99 = exhaustedTel.endToEndP99Ms;

  // Enable Managed PgBouncer pooling while fault remains active
  sqlNode.config.connectionPooler = true;
  sqlNode.queueDepth = 0;
  sqlNode.retryBacklogRps = 0;
  const pooledTel = settlePhysics(arch, 45);
  assert.ok(
    pooledTel.endToEndP99Ms < exhaustedP99 * 0.65 || pooledTel.goodputPct > exhaustedTel.goodputPct + 15,
    `Expected PgBouncer to sharply improve P99 (${exhaustedP99} -> ${pooledTel.endToEndP99Ms}) or goodput (${exhaustedTel.goodputPct} -> ${pooledTel.goodputPct})`
  );
});

test('Network Partition severs single-region wire (0 RPS), while Global XLB fails over across multi-region wires', () => {
  // 1. Single-path partition -> 0 RPS downstream
  const singleArch = createArchitectureFromSpec(getGcpTemplateById('gcp-serverless-web'));
  settlePhysics(singleArch, 25);
  const sqlNode = singleArch.nodes.find((n) => n.serviceId === 'cloud-sql');
  const dbWire = singleArch.edges.find((e) => e.to === sqlNode.id);
  injectChaosFault(singleArch, 'network-partition', { targetType: 'edge', targetId: dbWire.id });
  const singleTel = settlePhysics(singleArch, 30);
  assert.equal(dbWire.flowRps, 0);
  assert.equal(singleTel.goodputPct, 0);

  // 2. Multi-region Global XLB -> severing one region wire reroutes traffic to sibling region
  const multiArch = createArchitectureFromSpec(getGcpTemplateById('gcp-multiregion-spanner'));
  settlePhysics(multiArch, 25);
  const xlb = multiArch.nodes.find((n) => n.serviceId === 'cloud-load-balancing');
  const xlbWires = multiArch.edges.filter((e) => e.from === xlb.id);
  assert.ok(xlbWires.length >= 2);

  injectChaosFault(multiArch, 'network-partition', { targetType: 'edge', targetId: xlbWires[0].id });
  const multiTel = settlePhysics(multiArch, 45);
  assert.equal(xlbWires[0].flowRps, 0);
  assert.ok(xlbWires[1].flowRps > 500, 'Expected Global XLB to shift traffic to healthy region wire');
  assert.ok(multiTel.goodputPct > 85, `Expected multi-region survival >85%, got ${multiTel.goodputPct}`);
});

test('Cache Stampede collapses Memorystore hit rate to 3% until Singleflight Coalescing is enabled', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const redis = arch.nodes.find((n) => n.serviceId === 'memorystore-redis');
  assert.ok(redis);
  redis.policies.delete('SINGLEFLIGHT');

  settlePhysics(arch, 20);
  injectChaosFault(arch, 'cache-stampede');
  settlePhysics(arch, 25);
  assert.ok(redis.hitRate <= 0.05, `Expected stampede hit rate <= 5%, got ${redis.hitRate}`);

  redis.policies.add('SINGLEFLIGHT');
  settlePhysics(arch, 25);
  assert.ok(redis.hitRate >= 0.75, `Expected Singleflight shield >= 75%, got ${redis.hitRate}`);
});

test('Payload Bloat (10x) & Replication Lag propagate into Data Volume MB/s, TB/mo & Streaming Lag', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-iot-lakehouse'));
  settlePhysics(arch, 25);
  const baseData = evaluateDataVolumeAndLag(arch);

  injectChaosFault(arch, 'payload-bloat');
  injectChaosFault(arch, 'replication-lag');
  settlePhysics(arch, 25);
  const bloatedData = evaluateDataVolumeAndLag(arch);

  assert.ok(
    bloatedData.totalIngestMbPerSec > baseData.totalIngestMbPerSec * 7,
    `Expected ~10x ingest MB/s (${baseData.totalIngestMbPerSec} -> ${bloatedData.totalIngestMbPerSec})`
  );
  assert.ok(
    bloatedData.totalStorageTbPerMonth > baseData.totalStorageTbPerMonth * 7,
    'Expected ~10x retained TB/mo growth'
  );
  assert.ok(
    bloatedData.maxConsumerLagSec > baseData.maxConsumerLagSec,
    'Expected streaming consumer lag RPO to increase under bloat + replication lag'
  );
});

test('Vertex AI 429 & Token Bomb spikes GenAI token throughput & Pay-Per-Token cost; KMS Revocation drops Security score', () => {
  const aiArch = createArchitectureFromSpec(getGcpTemplateById('gcp-vertex-rag'));
  settlePhysics(aiArch, 25);
  const baseAi = evaluateGenAiTokenEconomics(aiArch);

  injectChaosFault(aiArch, 'vertex-quota-429');
  settlePhysics(aiArch, 25);
  const bombAi = evaluateGenAiTokenEconomics(aiArch);
  assert.ok(bombAi.totalTokensPerSec > baseAi.totalTokensPerSec * 1.8);
  assert.ok(bombAi.totalPayPerTokenUsd > baseAi.totalPayPerTokenUsd * 1.8);

  const secBase = evaluateSecurityPosture(aiArch, 'GENERAL');
  injectChaosFault(aiArch, 'kms-key-revocation');
  const secRevoked = evaluateSecurityPosture(aiArch, 'GENERAL');
  assert.ok(secRevoked.securityScore <= secBase.securityScore - 15 || secRevoked.criticalCount > secBase.criticalCount);
  assert.ok(secRevoked.findings.some((f) => f.id === 'chaos-kms-revoked'));
});

test('Spot VM Preemption hits Spot instances hard while On-Demand / CUD remains immune', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-global-web'));
  const vmOrCompute =
    arch.nodes.find((n) => n.serviceId === 'compute-engine' || n.serviceId === 'gke' || n.serviceId === 'cloud-run');
  assert.ok(vmOrCompute);

  vmOrCompute.config.provisioning = 'spot';
  injectChaosFault(arch, 'spot-preemption', { targetType: 'node', targetId: vmOrCompute.id });
  let eff = evaluateActiveChaosEffects(arch);
  assert.ok(eff.byNodeId[vmOrCompute.id].capacityMult <= 0.30);

  // Switch to 1-Yr CUD -> immune!
  vmOrCompute.config.provisioning = 'cud-1yr';
  eff = evaluateActiveChaosEffects(arch);
  assert.ok(eff.byNodeId[vmOrCompute.id].capacityMult >= 0.95);
});

test('Toggle, Stop, ClearAll & URL hash serialization preserve and clean up activeChaos cleanly', () => {
  const arch = createArchitectureFromSpec(getGcpTemplateById('gcp-serverless-web'));
  const t1 = toggleChaosFault(arch, 'thundering-herd');
  assert.equal(t1.active, true);
  injectChaosFault(arch, 'cpu-spike');
  assert.equal(arch.activeChaos.length, 2);

  const hash = encodeArchitectureHash(arch);
  const decoded = decodeArchitectureHash(hash);
  assert.equal(decoded.activeChaos.length, 2);

  stopChaosFault(arch, 'thundering-herd');
  assert.equal(arch.activeChaos.length, 1);

  const cleared = clearAllChaosFaults(arch);
  assert.equal(cleared, 1);
  assert.equal(arch.activeChaos.length, 0);
});
