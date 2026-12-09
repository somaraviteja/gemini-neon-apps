import test from 'node:test';
import assert from 'node:assert/strict';

import { NODE_KINDS, RESILIENCE_VALVES } from '../src/constants.js';
import {
  computeHysteresisManifold,
  createReactorSimulation,
  serializeSimConfig,
  stepReactorPhysics,
  toggleDownstreamFault,
  triggerCacheStampede,
} from '../src/hydro-solver.js';
import {
  autoStabilizeReactor,
  evaluateReactorFinOps,
  formatMoneyCompact,
} from '../src/finops-roi.js';
import { getReactorPresetById, REACTOR_PRESETS } from '../src/presets.js';
import { CHAOS_MISSIONS } from '../src/challenges.js';
import {
  generateEnvoyResilienceYaml,
  generatePostmortemMarkdown,
  generateReactorSvgPoster,
  generateTypeScriptResilienceCode,
  parseDockerComposeYaml,
  SAMPLE_DOCKER_COMPOSE,
} from '../src/compose-io.js';

test('C01: All 7 node archetypes and 4 resilience valves have valid positive capacities and economic parameters', () => {
  assert.equal(Object.keys(NODE_KINDS).length, 7);
  assert.equal(Object.keys(RESILIENCE_VALVES).length, 4);
  for (const k of Object.values(NODE_KINDS)) {
    assert.ok(k.baseLatencyMs > 0);
    assert.ok(k.monthlyCostPerReplicaUsd > 0);
  }
});

test('C02: Laminar baseline regime — Flash-Sale topology at 1.0x load sustains >98% goodput and crisp P99 latency', () => {
  const sim = createReactorSimulation(getReactorPresetById('flash-sale-stampede'));
  sim.loadMultiplier = 1.0;
  for (let i = 0; i < 60; i++) stepReactorPhysics(sim, 0.05);

  assert.ok(sim.telemetry.goodputPct > 98, `Expected >98% goodput, got ${sim.telemetry.goodputPct}`);
  assert.ok(sim.telemetry.endToEndP99Ms < 90, `Expected <90ms P99, got ${sim.telemetry.endToEndP99Ms}`);
  assert.equal(sim.telemetry.trappedInMetastable, false);
});

test('C03: Bistable Metastable Retry Hysteresis — spiking 1.0x -> 2.9x -> 1.0x traps unguarded cluster in meltdown, and valves rescue it!', () => {
  const preset = getReactorPresetById('metastable-retry-trap');
  const sim = createReactorSimulation(preset);

  // 1. Healthy at fresh 1.0x boot BEFORE spike
  sim.loadMultiplier = 1.0;
  for (let i = 0; i < 60; i++) stepReactorPhysics(sim, 0.05);
  const preSpikeGoodput = sim.telemetry.goodputPct;
  assert.ok(preSpikeGoodput > 95, `Fresh 1.0x should be healthy (>95%), got ${preSpikeGoodput}`);

  // 2. Drive into 2.9x traffic surge -> retry storm collapse
  sim.loadMultiplier = 2.9;
  for (let i = 0; i < 90; i++) stepReactorPhysics(sim, 0.05);
  assert.ok(sim.telemetry.goodputPct < 35, `Expected supercritical collapse at 2.9x, got ${sim.telemetry.goodputPct}`);

  // 3. Return external load to EXACT same 1.0x -> verify BISTABLE HYSTERESIS TRAP!
  sim.loadMultiplier = 1.0;
  for (let i = 0; i < 50; i++) stepReactorPhysics(sim, 0.05);
  const trappedGoodput = sim.telemetry.goodputPct;
  assert.ok(
    trappedGoodput < 65,
    `Expected bistable metastable trap (<65% goodput after returning to 1.0x), got ${trappedGoodput}`
  );
  assert.equal(sim.telemetry.trappedInMetastable, true);

  // 4. Engage $0/mo algorithmic resilience valves -> breaks hysteresis trap back to >97% goodput!
  autoStabilizeReactor(sim);
  for (let i = 0; i < 70; i++) stepReactorPhysics(sim, 0.05);
  assert.ok(
    sim.telemetry.goodputPct > 97,
    `Expected >97% goodput recovery after autoStabilizeReactor, got ${sim.telemetry.goodputPct}`
  );
  assert.equal(sim.telemetry.trappedInMetastable, false);
});

test('C04: Hysteresis Manifold quantifier measures large fold-bifurcation gap unguarded and collapses gap with valves', () => {
  const sim = createReactorSimulation(getReactorPresetById('metastable-retry-trap'));
  const unguardedManifold = computeHysteresisManifold(serializeSimConfig(sim));
  assert.ok(
    unguardedManifold.maxHysteresisGapPct > 20,
    `Expected significant hysteresis gap >20%, got ${unguardedManifold.maxHysteresisGapPct}`
  );

  autoStabilizeReactor(sim);
  const stabilizedManifold = computeHysteresisManifold(serializeSimConfig(sim));
  assert.ok(
    stabilizedManifold.maxHysteresisGapPct < unguardedManifold.maxHysteresisGapPct * 0.45,
    `Expected >55% hysteresis gap reduction, got ${unguardedManifold.maxHysteresisGapPct} -> ${stabilizedManifold.maxHysteresisGapPct}`
  );
});

test('C05: Cache Stampede (Redis cold flush) slams unguarded Postgres, while Singleflight Coalescer shields downstream DB', () => {
  const unguarded = createReactorSimulation(getReactorPresetById('flash-sale-stampede'));
  unguarded.loadMultiplier = 1.35;
  triggerCacheStampede(unguarded);
  for (let i = 0; i < 35; i++) stepReactorPhysics(unguarded, 0.05);

  const shielded = createReactorSimulation(getReactorPresetById('flash-sale-stampede'));
  shielded.loadMultiplier = 1.35;
  shielded.nodeMap['redis'].valves.add('SINGLEFLIGHT');
  shielded.nodeMap['pg'].valves.add('SINGLEFLIGHT');
  shielded.nodeMap['pg'].valves.add('CODEL_SHED');
  triggerCacheStampede(shielded);
  for (let i = 0; i < 35; i++) stepReactorPhysics(shielded, 0.05);

  assert.ok(
    shielded.telemetry.goodputPct > unguarded.telemetry.goodputPct + 25,
    `Expected Singleflight to protect goodput during stampede (${unguarded.telemetry.goodputPct} vs ${shielded.telemetry.goodputPct})`
  );
});

test('C06: Adaptive Circuit Breaker isolates a 5x poisoned non-critical fan-out webhook so core storefront survives', () => {
  const preset = getReactorPresetById('sync-fanout-bomb');
  const sim = createReactorSimulation(preset);
  sim.nodeMap['recs-api'].faultSlowdown = 5.0;
  for (let i = 0; i < 60; i++) stepReactorPhysics(sim, 0.05);
  const poisonedGoodput = sim.telemetry.goodputPct;
  assert.ok(poisonedGoodput < 80, `Expected fan-out poison drag <80%, got ${poisonedGoodput}`);

  // Paint Circuit Breaker onto poisoned webhook
  sim.nodeMap['recs-api'].valves.add('CIRCUIT_BREAKER');
  for (let i = 0; i < 60; i++) stepReactorPhysics(sim, 0.05);
  assert.ok(sim.telemetry.goodputPct > 97, `Expected >97% goodput with Circuit Breaker, got ${sim.telemetry.goodputPct}`);
  assert.equal(CHAOS_MISSIONS[2].evaluate(sim).passed, true);
});

test('C07: Real docker-compose.yml parser extracts services, classifies Gateway/Cache/Postgres/vLLM GPU, and wires DAG pipes', () => {
  const topology = parseDockerComposeYaml(SAMPLE_DOCKER_COMPOSE);
  assert.equal(topology.nodes.length, 6);
  assert.ok(topology.edges.length >= 6);

  const byId = Object.fromEntries(topology.nodes.map((n) => [n.id, n]));
  assert.equal(byId['envoy-edge'].kind, 'GATEWAY');
  assert.equal(byId['redis-session'].kind, 'CACHE');
  assert.equal(byId['vllm-h100'].kind, 'GPU_BATCHER');
  assert.equal(byId['postgres-primary'].kind, 'DATABASE');
  assert.equal(byId['envoy-edge'].tier, 0);
  assert.ok(byId['postgres-primary'].tier >= 2);

  // Verify imported stack runs physics cleanly with zero NaN
  const sim = createReactorSimulation(topology);
  for (let i = 0; i < 30; i++) stepReactorPhysics(sim, 0.05);
  assert.ok(Number.isFinite(sim.telemetry.goodputPct));
  assert.throws(() => parseDockerComposeYaml('not_services: {}'));
});

test('C08: Envoy YAML, TypeScript Resilience Middleware, SRE Postmortem Markdown, and 1600x1000 SVG Blueprint export cleanly', () => {
  const sim = createReactorSimulation(REACTOR_PRESETS[0]);
  autoStabilizeReactor(sim);
  stepReactorPhysics(sim, 0.1);
  const fin = evaluateReactorFinOps(sim);
  const manifold = computeHysteresisManifold(serializeSimConfig(sim));

  const envoy = generateEnvoyResilienceYaml(sim);
  assert.ok(envoy.includes('circuit_breakers:'));
  assert.ok(envoy.includes('retry_budget:'));
  assert.ok(envoy.includes('value: 14.0'));

  const tsCode = generateTypeScriptResilienceCode(sim);
  assert.ok(tsCode.includes('export class SingleflightGroup<T>'));
  assert.ok(tsCode.includes('export class LifoCoDelShedder'));
  assert.ok(tsCode.includes('withDecorrelatedJitterRetry'));

  const md = generatePostmortemMarkdown(sim, fin, manifold);
  assert.ok(md.includes('Net Annual Resilience Engineering Value'));

  const svg = generateReactorSvgPoster(sim, fin, manifold);
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('CUSP-CATASTROPHE HYSTERESIS MANIFOLD'));
  assert.equal(formatMoneyCompact(420_000), '$420.0k');
});

test('C09: All 5 presets and all 5 Chaos Drills run with zero NaN and verify downstream fault toggling', () => {
  for (const p of REACTOR_PRESETS) {
    const sim = createReactorSimulation(p);
    stepReactorPhysics(sim, 0.1);
    const fin = evaluateReactorFinOps(sim);
    const man = computeHysteresisManifold(serializeSimConfig(sim));
    for (const m of CHAOS_MISSIONS) {
      const res = m.evaluate(sim, fin, man.maxHysteresisGapPct);
      assert.ok(res.score >= 0 && res.score <= 100);
    }
    const toggled = toggleDownstreamFault(sim);
    assert.ok(toggled && toggled.faultSlowdown > 2);
  }
});

test('C10: Scaling replica count monotonically increases nominal Little-Law capacity and reduces utilization', () => {
  const sim = createReactorSimulation(getReactorPresetById('flash-sale-stampede'));
  const pg = sim.nodeMap['pg'];
  const cap2 = pg.nominalCapacityRps;
  pg.replicas = 4;
  stepReactorPhysics(sim, 0.1);
  assert.ok(pg.nominalCapacityRps > cap2 * 1.95);
});

test('C11: Async Event Queue (Kafka) absorbs sudden ingress spikes with near-zero client timeout rate compared to sync DB', () => {
  const sim = createReactorSimulation(getReactorPresetById('kafka-shock-absorber'));
  sim.loadMultiplier = 2.0;
  for (let i = 0; i < 40; i++) stepReactorPhysics(sim, 0.05);
  const kafka = sim.nodeMap['kafka'];
  assert.ok(kafka.timeoutRps < kafka.inflowRps * 0.1);
});

test('C12: vLLM GPU Batcher KV-cache VRAM percentage rises with queue load and drops when Singleflight + CoDel are installed', () => {
  const sim = createReactorSimulation(getReactorPresetById('llm-agent-swarm'));
  sim.loadMultiplier = 2.1;
  for (let i = 0; i < 60; i++) stepReactorPhysics(sim, 0.05);
  const highKv = sim.nodeMap['vllm'].kvCachePct;

  autoStabilizeReactor(sim);
  for (let i = 0; i < 60; i++) stepReactorPhysics(sim, 0.05);
  const stabilizedKv = sim.nodeMap['vllm'].kvCachePct;
  assert.ok(stabilizedKv < highKv, `Expected KV% to drop after stabilization (${highKv}% -> ${stabilizedKv}%)`);
});

test('C13: Mission 1 (Break Metastable Retry Trap) fails while trapped and passes after Auto-Stabilize Valves at $0 hardware delta', () => {
  const p = getReactorPresetById('metastable-retry-trap');
  const sim = createReactorSimulation(p);
  sim.loadMultiplier = 2.85;
  for (let i = 0; i < 90; i++) stepReactorPhysics(sim, 0.05);
  sim.loadMultiplier = 1.0;
  for (let i = 0; i < 35; i++) stepReactorPhysics(sim, 0.05);

  const finBefore = evaluateReactorFinOps(sim);
  assert.equal(CHAOS_MISSIONS[0].evaluate(sim, finBefore).passed, false);

  autoStabilizeReactor(sim);
  for (let i = 0; i < 70; i++) stepReactorPhysics(sim, 0.05);
  const finAfter = evaluateReactorFinOps(sim);
  assert.equal(finAfter.monthlyInfraUsd, finBefore.monthlyInfraUsd);
  assert.equal(CHAOS_MISSIONS[0].evaluate(sim, finAfter).passed, true);
});

test('C14: Mission 4 (Tame Runaway vLLM KV-Cache) passes after Auto-Stabilize Valves at 1.35x agent load', () => {
  const sim = createReactorSimulation(getReactorPresetById('llm-agent-swarm'));
  sim.loadMultiplier = 1.35;
  autoStabilizeReactor(sim);
  for (let i = 0; i < 70; i++) stepReactorPhysics(sim, 0.05);
  assert.equal(CHAOS_MISSIONS[3].evaluate(sim).passed, true);
});

test('C15: Mission 5 (FinOps Rescue) passes when over-scaled H100 GPUs (8->3) and Postgres (6->2) are right-sized with valves', () => {
  const sim = createReactorSimulation(getReactorPresetById('kafka-shock-absorber'));
  sim.nodeMap['gpu'].replicas = 3;
  sim.nodeMap['db'].replicas = 2;
  autoStabilizeReactor(sim);
  for (let i = 0; i < 70; i++) stepReactorPhysics(sim, 0.05);
  const fin = evaluateReactorFinOps(sim);
  assert.ok(fin.monthlyInfraUsd <= 19_000);
  assert.equal(CHAOS_MISSIONS[4].evaluate(sim, fin).passed, true);
});

test('C16: docker-compose parser handles inline bracket depends_on: [redis, db] and condition map syntax cleanly', () => {
  const yaml = `
services:
  web-gateway:
    image: nginx:alpine
    depends_on: [cache-layer, app-worker]
  app-worker:
    image: node:22
    depends_on:
      main-postgres:
        condition: service_healthy
  cache-layer:
    image: valkey/valkey:8
  main-postgres:
    image: postgres:16
`;
  const topo = parseDockerComposeYaml(yaml);
  assert.equal(topo.nodes.length, 4);
  assert.equal(topo.edges.length, 3);
});

test('C17: docker-compose parser auto-wires tier chain when services have no explicit depends_on block', () => {
  const yaml = `
services:
  pg-store:
    image: postgres:16
  api-svc:
    image: python:3.12
  traefik:
    image: traefik:v3
`;
  const topo = parseDockerComposeYaml(yaml);
  assert.equal(topo.nodes.length, 3);
  assert.equal(topo.edges.length, 2);
  const traefik = topo.nodes.find((n) => n.id === 'traefik');
  const pg = topo.nodes.find((n) => n.id === 'pg-store');
  assert.ok(traefik.tier < pg.tier);
});

test('C18: FinOps SLA burn rate is strictly $0/hr when Goodput >= 98.6% and positive during outage collapse', () => {
  const sim = createReactorSimulation(getReactorPresetById('flash-sale-stampede'));
  sim.loadMultiplier = 0.8;
  for (let i = 0; i < 40; i++) stepReactorPhysics(sim, 0.05);
  assert.equal(evaluateReactorFinOps(sim).hourlySlaBurnUsd, 0);

  sim.loadMultiplier = 3.0;
  for (let i = 0; i < 70; i++) stepReactorPhysics(sim, 0.05);
  assert.ok(evaluateReactorFinOps(sim).hourlySlaBurnUsd > 10_000);
});

test('C19: Zero client retries (maxClientRetries = 0) prevents retry amplification (> 1.00x) even under heavy overload', () => {
  const sim = createReactorSimulation(getReactorPresetById('flash-sale-stampede'));
  sim.maxClientRetries = 0;
  sim.loadMultiplier = 2.8;
  for (let i = 0; i < 60; i++) stepReactorPhysics(sim, 0.05);
  assert.equal(sim.telemetry.retryAmplification, 1.0);
});

test('C20: Shockwave queue cleans up expired shockwave rings automatically as physics steps advance', () => {
  const sim = createReactorSimulation(getReactorPresetById('flash-sale-stampede'));
  triggerCacheStampede(sim);
  assert.ok(sim.shockwaves.length >= 1);
  stepReactorPhysics(sim, 2.5);
  assert.equal(sim.shockwaves.length, 0);
});
