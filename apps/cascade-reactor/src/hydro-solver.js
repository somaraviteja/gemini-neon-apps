/**
 * Cascade Reactor — Nonlinear Queuing Hydrodynamics, Cache-Stampede Water-Hammer
 * & Metastable Cusp-Catastrophe Retry Hysteresis Solver
 *
 * Models each service i as a pressurized fluid reservoir obeying:
 *   - Conservation of request flow: dQ_i/dt = λ_admitted - μ_completed - λ_timeout - λ_shed
 *   - Contention-degraded service rate (lock contention / GPU KV-cache paging):
 *       μ_eff(u, q) = μ_max / (1 + α_contention * max(0, qRatio - 0.55)^γ * faultSlowdown)
 *   - Retry Storm Feedback Loop:
 *       Timed-out & queuing-stalled requests spawn R_eff retries back into the pipeline!
 *       Because μ_eff drops when Q_i is flooded AND retries increase λ_eff when Q_i is high,
 *       unguarded systems exhibit true bistable hysteresis (metastable supercritical collapse):
 *       pushing external load 1.0x -> 2.6x -> 1.0x leaves the cluster TRAPPED in meltdown!
 */

import { NODE_KINDS } from './constants.js';

export function createReactorSimulation(topology) {
  const nodes = topology.nodes.map((n) => {
    const kind = NODE_KINDS[n.kind] || NODE_KINDS.SERVICE;
    const replicas = n.replicas ?? kind.defaultReplicas;
    const baseLatencyMs = n.baseLatencyMs ?? kind.baseLatencyMs;
    const maxConcurrency = replicas * (n.concurrencyPerReplica ?? kind.concurrencyPerReplica);
    // Little's Law peak throughput RPS = concurrency / (baseLatencySec)
    const nominalCapacityRps = (maxConcurrency / Math.max(0.5, baseLatencyMs)) * 1000 * 0.16;
    const maxQueueDepth = Math.max(120, Math.round(nominalCapacityRps * 1.35));

    return {
      id: n.id,
      name: n.name,
      kind: kind.id,
      kindMeta: kind,
      tier: n.tier ?? 0,
      lane: n.lane ?? 0,
      replicas,
      baseReplicas: replicas,
      baseLatencyMs,
      nominalCapacityRps,
      maxQueueDepth,
      hitRate: n.kind === 'CACHE' ? (n.hitRate ?? kind.defaultHitRate ?? 0.86) : 0,
      baseHitRate: n.kind === 'CACHE' ? (n.hitRate ?? kind.defaultHitRate ?? 0.86) : 0,
      critical: n.critical !== false,
      valves: new Set(n.valves || []),
      // Live dynamic state variables
      queueDepth: 0,
      retryBacklogRps: 0,
      inflowRps: 0,
      primaryInflowRps: 0,
      retryInflowRps: 0,
      goodputRps: 0,
      shedRps: 0,
      timeoutRps: 0,
      utilization: 0,
      latencyP99Ms: baseLatencyMs,
      pressureBar: 0.1,
      breakerOpenFraction: 0,
      kvCachePct: n.kind === 'GPU_BATCHER' ? 28 : 0,
      faultSlowdown: 1.0,
    };
  });

  const nodeMap = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const edges = topology.edges
    .filter((e) => nodeMap[e.from] && nodeMap[e.to])
    .map((e) => ({
      from: e.from,
      to: e.to,
      weight: e.weight ?? 1.0,
      critical: e.critical !== false,
      flowRps: 0,
      retryFlowRps: 0,
    }));

  return {
    id: topology.id || 'custom',
    name: topology.name || 'Custom Topology',
    baseIngressRps: topology.baseIngressRps || 2400,
    loadMultiplier: topology.initialLoadMultiplier ?? 1.0,
    maxClientRetries: topology.maxClientRetries ?? 3,
    clientTimeoutMs: topology.clientTimeoutMs ?? 450,
    cacheFlushTimerSec: 0,
    shockwaves: [],
    nodes,
    nodeMap,
    edges,
    // Global telemetry summary
    telemetry: {
      externalDemandRps: 2400,
      effectiveTotalInflowRps: 2400,
      goodputRps: 2400,
      goodputPct: 100,
      endToEndP99Ms: 42,
      retryAmplification: 1.0,
      trappedInMetastable: false,
      activeValvesCount: 0,
    },
  };
}

export function recalcNodeCapacity(node) {
  const kind = NODE_KINDS[node.kind] || NODE_KINDS.SERVICE;
  const maxConcurrency = node.replicas * kind.concurrencyPerReplica;
  node.nominalCapacityRps = (maxConcurrency / Math.max(0.5, node.baseLatencyMs)) * 1000 * 0.16;
  node.maxQueueDepth = Math.max(120, Math.round(node.nominalCapacityRps * 1.35));
}

/**
 * Advances the coupled hydrodynamic ODE system by `dtSec` (sub-stepped for unconditional stability).
 */
export function stepReactorPhysics(sim, dtSec = 1 / 60) {
  const substeps = Math.max(1, Math.ceil(dtSec / 0.02));
  const h = dtSec / substeps;

  for (let step = 0; step < substeps; step++) {
    _substep(sim, h);
  }

  // Decay visual shockwaves
  for (let i = sim.shockwaves.length - 1; i >= 0; i--) {
    sim.shockwaves[i].age += dtSec;
    if (sim.shockwaves[i].age > sim.shockwaves[i].maxAge) {
      sim.shockwaves.splice(i, 1);
    }
  }

  return sim.telemetry;
}

function _substep(sim, h) {
  // Handle cache stampede recovery ramp if cache was flushed
  if (sim.cacheFlushTimerSec > 0) {
    sim.cacheFlushTimerSec = Math.max(0, sim.cacheFlushTimerSec - h);
  }

  const externalRps = sim.baseIngressRps * sim.loadMultiplier;

  // Reset per-substep accumulators
  const incomingPrimary = Object.fromEntries(sim.nodes.map((n) => [n.id, 0]));
  const incomingRetry = Object.fromEntries(sim.nodes.map((n) => [n.id, 0]));

  // Seed tier-0 ingress nodes with external demand
  const tier0 = sim.nodes.filter((n) => n.tier === 0);
  const ingressNodes = tier0.length > 0 ? tier0 : [sim.nodes[0]];
  const share = 1 / Math.max(1, ingressNodes.length);

  const globalHasJitter = sim.nodes.some((n) => n.valves.has('JITTER_BUDGET'));

  for (const ing of ingressNodes) {
    incomingPrimary[ing.id] += externalRps * share;
  }

  // Topological sort by tier so flow propagates cleanly upstream -> downstream
  const orderedNodes = [...sim.nodes].sort((a, b) => a.tier - b.tier);

  for (const edge of sim.edges) {
    edge.flowRps = 0;
    edge.retryFlowRps = 0;
  }

  for (const node of orderedNodes) {
    recalcNodeCapacity(node);

    // Cache hit-rate physics (drops to 4% during cold cache stampede!)
    if (node.kind === 'CACHE') {
      if (sim.cacheFlushTimerSec > 0) {
        const singleflightShield = node.valves.has('SINGLEFLIGHT') ? 0.78 : 0.05;
        const warmProgress = 1 - Math.min(1, sim.cacheFlushTimerSec / 4.5);
        node.hitRate = singleflightShield + (node.baseHitRate - singleflightShield) * warmProgress;
      } else {
        node.hitRate = node.baseHitRate;
      }
    }

    // Add internal retry storm recirculation loop into this node!
    const hasLocalJitter = node.valves.has('JITTER_BUDGET') || globalHasJitter;
    const retryCapRps = hasLocalJitter
      ? Math.max(25, incomingPrimary[node.id] * 0.14) // Strict 14% retry budget!
      : node.nominalCapacityRps * 3.8; // Unguarded exponential retry storm!

    const activeRetryRps = Math.min(retryCapRps, node.retryBacklogRps);
    const rawPrimary = incomingPrimary[node.id];
    const rawRetry = incomingRetry[node.id] + activeRetryRps;

    // Singleflight coalescing compresses duplicate burst spikes!
    let coalescedPrimary = rawPrimary;
    let coalescedRetry = rawRetry;
    if (node.valves.has('SINGLEFLIGHT')) {
      const burstExcess = Math.max(0, rawPrimary - node.nominalCapacityRps * 0.75);
      coalescedPrimary = rawPrimary - burstExcess * 0.72;
      coalescedRetry = rawRetry * 0.18;
    }

    const totalAttempted = coalescedPrimary + coalescedRetry;
    const qRatio = Math.min(1.5, node.queueDepth / Math.max(1, node.maxQueueDepth));

    // Contention-degraded throughput (Database lock thrashing / GPU KV-cache VRAM paging!)
    // When reservoir fills past 52%, worker efficiency collapses nonlinearly unless load-shed!
    const overloadDepth = Math.max(0, qRatio - 0.48);
    const contentionPenalty =
      1 + 4.8 * Math.pow(overloadDepth, node.kindMeta.contentionExponent * 0.65);
    const effectiveCapacityRps =
      node.nominalCapacityRps / (contentionPenalty * Math.max(1, node.faultSlowdown));

    // CoDel + LIFO Load Shedding valve vents excess traffic cleanly BEFORE queue collapse!
    let shedRps = 0;
    let admittedRps = totalAttempted;
    if (node.valves.has('CODEL_SHED')) {
      const safeCeiling = effectiveCapacityRps * (qRatio > 0.16 ? 0.93 : 0.98);
      if (admittedRps > safeCeiling) {
        shedRps = admittedRps - safeCeiling;
        admittedRps = safeCeiling;
      }
      // Actively drain standing bloated queue via CoDel early drop
      if (qRatio > 0.18) {
        const drainBoost = node.queueDepth * 4.2;
        node.queueDepth = Math.max(0, node.queueDepth - drainBoost * h);
      }
    }

    // Async Event Queue (Kafka) acts as an elastic shock absorber with high reservoir ceiling
    const serviceDrainRps = Math.min(
      effectiveCapacityRps,
      admittedRps + node.queueDepth / Math.max(h, 0.02)
    );

    // Timeout flow when queue waiting time exceeds client timeout
    const queueWaitMs =
      (node.queueDepth / Math.max(20, effectiveCapacityRps)) * 1000 +
      node.baseLatencyMs * node.faultSlowdown * (1 + overloadDepth * 3.5);

    let timeoutFraction = 0;
    if (queueWaitMs > sim.clientTimeoutMs * 0.65) {
      timeoutFraction = Math.min(
        0.92,
        ((queueWaitMs - sim.clientTimeoutMs * 0.65) / Math.max(80, sim.clientTimeoutMs)) * 0.95
      );
    }
    if (qRatio >= 0.98 && !node.valves.has('CODEL_SHED')) {
      timeoutFraction = Math.max(timeoutFraction, 0.78);
    }

    const timeoutRps =
      (node.kind === 'QUEUE' ? 0.05 : 1.0) *
      timeoutFraction *
      (admittedRps * 0.65 + (node.queueDepth / Math.max(0.25, sim.clientTimeoutMs / 1000)) * 0.35);

    // Integrate queue reservoir depth dQ/dt
    const dQ = admittedRps - serviceDrainRps - timeoutRps * 0.55;
    node.queueDepth = Math.max(0, Math.min(node.maxQueueDepth * 1.25, node.queueDepth + dQ * h));

    // Goodput = completed work that didn't already expire client timeout!
    const timelyCompletionRatio = Math.max(0.04, 1 - timeoutFraction * 0.92);
    const goodputRps = serviceDrainRps * timelyCompletionRatio;

    // Update Metastable Retry Storm Backlog!
    // Each timed-out request triggers client retries unless damped by Circuit Breaker or Jitter Budget!
    const breakerDamping = node.valves.has('CIRCUIT_BREAKER') ? 0.08 : 1.0;
    const jitterDecay = hasLocalJitter ? 5.2 : 1.35;
    const retrySpawn =
      timeoutRps * Math.max(0, sim.maxClientRetries) * 0.85 * breakerDamping;
    const dRetry = retrySpawn - node.retryBacklogRps * jitterDecay;
    node.retryBacklogRps = Math.max(
      0,
      Math.min(node.nominalCapacityRps * 4.5, node.retryBacklogRps + dRetry * h)
    );

    if (node.valves.has('CIRCUIT_BREAKER')) {
      const targetOpen = timeoutFraction > 0.22 || node.faultSlowdown > 2.2 ? 0.85 : 0;
      node.breakerOpenFraction += (targetOpen - node.breakerOpenFraction) * Math.min(1, h * 5);
    } else {
      node.breakerOpenFraction = 0;
    }

    node.inflowRps = totalAttempted;
    node.primaryInflowRps = coalescedPrimary;
    node.retryInflowRps = coalescedRetry;
    node.goodputRps = goodputRps;
    node.shedRps = shedRps;
    node.timeoutRps = timeoutRps;
    node.utilization = Math.min(1.4, totalAttempted / Math.max(1, effectiveCapacityRps));
    node.latencyP99Ms = Math.min(9999, queueWaitMs * (1 + 0.35 * node.utilization));
    node.pressureBar = Math.min(
      10.0,
      0.4 + (node.queueDepth / Math.max(1, node.maxQueueDepth)) * 6.5 + node.utilization * 1.8
    );

    if (node.kind === 'GPU_BATCHER') {
      node.kvCachePct = Math.min(
        100,
        Math.round(18 + (node.queueDepth / Math.max(1, node.maxQueueDepth)) * 72 + node.utilization * 18)
      );
    }

    // Propagate flow downstream along outgoing edges
    const outEdges = sim.edges.filter((e) => e.from === node.id);
    if (outEdges.length > 0) {
      // Cache absorbs hitRate fraction; only cache misses (1 - hitRate) slam downstream DB!
      const passThroughRatio = node.kind === 'CACHE' ? Math.max(0.02, 1 - node.hitRate) : 1.0;
      const forwardedPrimary =
        (node.kind === 'QUEUE' ? serviceDrainRps : Math.min(admittedRps, effectiveCapacityRps * 1.45)) *
        passThroughRatio;
      const forwardedRetry =
        (node.kind === 'QUEUE' ? 0 : coalescedRetry * 0.72) * passThroughRatio;

      for (const edge of outEdges) {
        const dst = sim.nodeMap[edge.to];
        const dstBreakerBlock =
          dst && dst.valves.has('CIRCUIT_BREAKER') ? 1 - dst.breakerOpenFraction * 0.88 : 1.0;
        const pFlow = forwardedPrimary * edge.weight * dstBreakerBlock;
        const rFlow = forwardedRetry * edge.weight * dstBreakerBlock;
        edge.flowRps = pFlow + rFlow;
        edge.retryFlowRps = rFlow;
        incomingPrimary[edge.to] += pFlow;
        incomingRetry[edge.to] += rFlow;
      }
    }
  }

  // Compute End-to-End Cluster Goodput, P99 Latency, Retry Amplification & Metastable Trap Status
  const criticalNodes = sim.nodes.filter((n) => n.critical);
  let bottleneckSurvival = 1.0;
  let criticalP99Sum = 0;
  let totalInflowAll = 0;
  let totalRetryAll = 0;
  let valvesTotal = 0;

  for (const n of sim.nodes) {
    totalInflowAll += n.inflowRps;
    totalRetryAll += n.retryInflowRps;
    valvesTotal += n.valves.size;

    if (n.critical && n.inflowRps > 5) {
      const nodeSuccess = Math.min(1, n.goodputRps / Math.max(1, n.primaryInflowRps));
      bottleneckSurvival = Math.min(bottleneckSurvival, nodeSuccess);
      // Cache reduces downstream probability weight
      const pathWeight = n.tier >= 2 && sim.nodes.some((c) => c.kind === 'CACHE') ? 0.35 : 0.85;
      criticalP99Sum += n.latencyP99Ms * pathWeight;
    } else if (!n.critical && !n.valves.has('CIRCUIT_BREAKER') && n.timeoutRps > 40) {
      // Unisolated non-critical fan-out dependency drags parent thread pool!
      const drag = Math.max(0.25, 1 - (n.timeoutRps / Math.max(100, n.inflowRps)) * 0.85);
      bottleneckSurvival = Math.min(bottleneckSurvival, drag);
      criticalP99Sum += n.latencyP99Ms * 0.75;
    }
  }

  const goodputPct = Math.max(0, Math.min(100, bottleneckSurvival * 100));
  const goodputRps = (externalRps * goodputPct) / 100;
  const retryAmp =
    externalRps > 1 ? 1 + totalRetryAll / Math.max(100, totalInflowAll - totalRetryAll) : 1.0;

  // Metastable trap detection: external load <= 1.25x nominal capacity, yet retry backlog keeps goodput < 68%!
  const trapped = sim.loadMultiplier <= 1.28 && goodputPct < 68 && totalRetryAll > externalRps * 0.25;

  sim.telemetry = {
    externalDemandRps: Math.round(externalRps),
    effectiveTotalInflowRps: Math.round(totalInflowAll),
    goodputRps: Math.round(goodputRps),
    goodputPct,
    endToEndP99Ms: Math.min(9999, Math.round(criticalP99Sum)),
    retryAmplification: Number(retryAmp.toFixed(2)),
    trappedInMetastable: trapped,
    activeValvesCount: valvesTotal,
  };
}

/**
 * Triggers a live Cache Stampede (Water-Hammer shockwave across the reactor!).
 */
export function triggerCacheStampede(sim) {
  sim.cacheFlushTimerSec = 4.5;
  for (const n of sim.nodes) {
    if (n.kind === 'CACHE') {
      n.hitRate = 0.04;
      sim.shockwaves.push({ nodeId: n.id, age: 0, maxAge: 1.8, color: '#f59e0b' });
    }
  }
}

/**
 * Injects or clears a downstream latency/lock fault (e.g., 6× DB lock or slow 3rd-party webhook).
 */
export function toggleDownstreamFault(sim, targetNodeId = null) {
  const target =
    (targetNodeId && sim.nodeMap[targetNodeId]) ||
    sim.nodes.find((n) => !n.critical) ||
    sim.nodes.find((n) => n.kind === 'DATABASE' || n.kind === 'GPU_BATCHER') ||
    sim.nodes[sim.nodes.length - 1];
  if (!target) return null;

  target.faultSlowdown = target.faultSlowdown > 1.5 ? 1.0 : 5.5;
  sim.shockwaves.push({
    nodeId: target.id,
    age: 0,
    maxAge: 1.9,
    color: target.faultSlowdown > 1.5 ? '#f43f5e' : '#10b981',
  });
  return target;
}

/**
 * Computes the Upward Sweep vs Downward Sweep Bifurcation Hysteresis Manifold
 * (loadMultiplier 0.4x -> 3.2x -> 0.4x) on a cloned sandbox copy of the topology
 * so the Phase-Space Scope displays the exact Cusp-Catastrophe Hysteresis Loop!
 */
export function computeHysteresisManifold(simSnapshotConfig) {
  const cloneSim = createReactorSimulation(simSnapshotConfig);
  for (const srcNode of simSnapshotConfig.nodes) {
    const dst = cloneSim.nodeMap[srcNode.id];
    if (dst) {
      dst.replicas = srcNode.replicas;
      dst.valves = new Set(srcNode.valves || []);
      dst.faultSlowdown = srcNode.faultSlowdown || 1.0;
    }
  }

  const loads = [];
  for (let m = 0.4; m <= 3.201; m += 0.2) loads.push(Number(m.toFixed(2)));

  const upCurve = [];
  for (const m of loads) {
    cloneSim.loadMultiplier = m;
    for (let k = 0; k < 42; k++) _substep(cloneSim, 0.05);
    upCurve.push({ load: m, goodputPct: cloneSim.telemetry.goodputPct });
  }

  const downCurve = [];
  for (let i = loads.length - 1; i >= 0; i--) {
    const m = loads[i];
    cloneSim.loadMultiplier = m;
    for (let k = 0; k < 42; k++) _substep(cloneSim, 0.05);
    downCurve.push({ load: m, goodputPct: cloneSim.telemetry.goodputPct });
  }
  downCurve.reverse();

  // Compute maximum hysteresis gap (difference between upward healthy branch & downward trapped branch)
  let maxHysteresisGapPct = 0;
  for (let i = 0; i < loads.length; i++) {
    maxHysteresisGapPct = Math.max(
      maxHysteresisGapPct,
      upCurve[i].goodputPct - downCurve[i].goodputPct
    );
  }

  return {
    upCurve,
    downCurve,
    maxHysteresisGapPct,
  };
}

export function serializeSimConfig(sim) {
  return {
    id: sim.id,
    name: sim.name,
    baseIngressRps: sim.baseIngressRps,
    initialLoadMultiplier: sim.loadMultiplier,
    maxClientRetries: sim.maxClientRetries,
    clientTimeoutMs: sim.clientTimeoutMs,
    nodes: sim.nodes.map((n) => ({
      id: n.id,
      name: n.name,
      kind: n.kind,
      tier: n.tier,
      lane: n.lane,
      replicas: n.replicas,
      baseLatencyMs: n.baseLatencyMs,
      hitRate: n.baseHitRate,
      critical: n.critical,
      faultSlowdown: n.faultSlowdown,
      valves: Array.from(n.valves),
    })),
    edges: sim.edges.map((e) => ({
      from: e.from,
      to: e.to,
      weight: e.weight,
      critical: e.critical,
    })),
  };
}
