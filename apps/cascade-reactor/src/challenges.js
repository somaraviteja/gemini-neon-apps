/**
 * Cascade Reactor — 5 Scored SRE Chaos Engineering & Resilience Missions
 */

export const CHAOS_MISSIONS = [
  {
    id: 'c1-break-metastable-trap',
    number: 1,
    title: 'Break the Metastable Retry Hysteresis Trap',
    presetId: 'metastable-retry-trap',
    goalSummary: 'Recover Goodput ≥ 96% and P99 < 140 ms at ≥ 1.0× Traffic WITHOUT scaling hardware cost above $5.8k/mo.',
    hint: 'Do NOT drop external traffic! Paint Retry Budget + Jitter on ALB/Services and CoDel LIFO Shed on Aurora Primary.',
    evaluate(sim, finops) {
      const loadOk = sim.loadMultiplier >= 1.0;
      const goodputOk = sim.telemetry.goodputPct >= 96;
      const p99Ok = sim.telemetry.endToEndP99Ms < 140;
      const costOk = finops.monthlyInfraUsd <= 5800;
      const score = Math.round(
        (loadOk ? 20 : 0) +
          (goodputOk ? 35 : (sim.telemetry.goodputPct / 96) * 35) +
          (p99Ok ? 25 : Math.max(0, 25 - (sim.telemetry.endToEndP99Ms - 140) * 0.05)) +
          (costOk ? 20 : 0)
      );
      return {
        passed: loadOk && goodputOk && p99Ok && costOk,
        score: Math.max(0, Math.min(100, score)),
        checks: [
          { label: 'Traffic Load ≥ 1.0×', ok: loadOk, actual: `${sim.loadMultiplier.toFixed(2)}×` },
          { label: 'Goodput ≥ 96%', ok: goodputOk, actual: `${sim.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'End-to-End P99 < 140 ms', ok: p99Ok, actual: `${sim.telemetry.endToEndP99Ms} ms` },
          { label: 'Infra Spend ≤ $5.8k/mo', ok: costOk, actual: `$${(finops.monthlyInfraUsd / 1000).toFixed(1)}k/mo` },
        ],
      };
    },
  },
  {
    id: 'c2-stampede-shield',
    number: 2,
    title: 'Survive a 2.0× Flash-Sale Cache Stampede',
    presetId: 'flash-sale-stampede',
    goalSummary: 'Sustain Goodput ≥ 92% at ≥ 2.0× Traffic with Singleflight + CoDel active and Hysteresis Gap < 12%.',
    hint: 'Install Singleflight Coalescer on Redis + Postgres, Retry Budget + Jitter on Gateway, and push Traffic to ≥ 2.0×.',
    evaluate(sim, _finops, hysteresisGapPct) {
      const burstOk = sim.loadMultiplier >= 2.0;
      const goodputOk = sim.telemetry.goodputPct >= 92;
      const hasSingleflight = sim.nodes.some((n) => n.valves.has('SINGLEFLIGHT'));
      const hystOk = hysteresisGapPct < 12;
      const score = Math.round(
        (burstOk ? 25 : (sim.loadMultiplier / 2.0) * 20) +
          (goodputOk ? 35 : (sim.telemetry.goodputPct / 92) * 30) +
          (hasSingleflight ? 20 : 0) +
          (hystOk ? 20 : 5)
      );
      return {
        passed: burstOk && goodputOk && hasSingleflight && hystOk,
        score: Math.max(0, Math.min(100, score)),
        checks: [
          { label: 'Flash-Sale Traffic ≥ 2.0×', ok: burstOk, actual: `${sim.loadMultiplier.toFixed(2)}×` },
          { label: 'Cluster Goodput ≥ 92%', ok: goodputOk, actual: `${sim.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'Singleflight Coalescer Active', ok: hasSingleflight, actual: hasSingleflight ? 'ON' : 'OFF' },
          { label: 'Hysteresis Gap < 12%', ok: hystOk, actual: `${hysteresisGapPct.toFixed(1)}%` },
        ],
      };
    },
  },
  {
    id: 'c3-fanout-breaker',
    number: 3,
    title: 'Isolate the Poisoned Fan-Out Webhook',
    presetId: 'sync-fanout-bomb',
    goalSummary: 'Keep Storefront Goodput ≥ 97% and P99 < 110 ms while ml-promo-webhook remains stalled (≥ 4× fault).',
    hint: 'Paint an Adaptive Circuit Breaker onto ml-promo-webhook so its 5× stall stops starving storefront-bff threads!',
    evaluate(sim) {
      const webhook = sim.nodeMap['recs-api'];
      const faultKept = Boolean(webhook && webhook.faultSlowdown >= 3.5);
      const goodputOk = sim.telemetry.goodputPct >= 97;
      const p99Ok = sim.telemetry.endToEndP99Ms < 110;
      const score = (faultKept ? 30 : 0) + (goodputOk ? 40 : 10) + (p99Ok ? 30 : 5);
      return {
        passed: faultKept && goodputOk && p99Ok,
        score,
        checks: [
          { label: 'Webhook Fault Still Active', ok: faultKept, actual: webhook ? `${webhook.faultSlowdown.toFixed(1)}× slow` : 'N/A' },
          { label: 'Storefront Goodput ≥ 97%', ok: goodputOk, actual: `${sim.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'End-to-End P99 < 110 ms', ok: p99Ok, actual: `${sim.telemetry.endToEndP99Ms} ms` },
        ],
      };
    },
  },
  {
    id: 'c4-vllm-kv-tamer',
    number: 4,
    title: 'Tame Runaway vLLM H100 KV-Cache Thrashing',
    presetId: 'llm-agent-swarm',
    goalSummary: 'Keep vLLM KV-Cache ≤ 78%, Retry Amp ≤ 1.18×, and Goodput ≥ 93% under ≥ 1.35× AI Agent traffic.',
    hint: 'Apply Singleflight + CoDel LIFO Shed on vllm-h100-pool, Circuit Breaker on serp-tool-webhook, and Jitter Cap on Orchestrator.',
    evaluate(sim) {
      const gpu = sim.nodeMap['vllm'];
      const kvOk = Boolean(gpu && gpu.kvCachePct <= 78);
      const ampOk = sim.telemetry.retryAmplification <= 1.18;
      const goodputOk = sim.telemetry.goodputPct >= 93 && sim.loadMultiplier >= 1.35;
      const score = (kvOk ? 35 : 10) + (ampOk ? 30 : 5) + (goodputOk ? 35 : 10);
      return {
        passed: kvOk && ampOk && goodputOk,
        score,
        checks: [
          { label: 'H100 KV-Cache VRAM ≤ 78%', ok: kvOk, actual: gpu ? `${gpu.kvCachePct}%` : 'N/A' },
          { label: 'Retry Amplification ≤ 1.18×', ok: ampOk, actual: `${sim.telemetry.retryAmplification}×` },
          { label: 'Goodput ≥ 93% @ ≥ 1.35× Load', ok: goodputOk, actual: `${sim.telemetry.goodputPct.toFixed(1)}%` },
        ],
      };
    },
  },
  {
    id: 'c5-finops-downscale',
    number: 5,
    title: 'FinOps Rescue: Cut H100/DB Spend Below $19k/mo',
    presetId: 'kafka-shock-absorber',
    goalSummary: 'Trim over-scaled replicas to cut Cloud Spend ≤ $19.0k/mo while keeping Goodput ≥ 96% at ≥ 1.25× load.',
    hint: 'Select nodes and scale down excess H100 GPUs (8 → 3) and Postgres (6 → 2), then engage ✦ Auto-Stabilize Valves!',
    evaluate(sim, finops) {
      const spendOk = finops.monthlyInfraUsd <= 19_000;
      const goodputOk = sim.telemetry.goodputPct >= 96 && sim.loadMultiplier >= 1.25;
      const slaZero = finops.hourlySlaBurnUsd === 0;
      const score = (spendOk ? 45 : 10) + (goodputOk ? 35 : 10) + (slaZero ? 20 : 0);
      return {
        passed: spendOk && goodputOk && slaZero,
        score,
        checks: [
          { label: 'Cloud Spend ≤ $19.0k/mo', ok: spendOk, actual: `$${(finops.monthlyInfraUsd / 1000).toFixed(1)}k/mo` },
          { label: 'Goodput ≥ 96% @ ≥ 1.25×', ok: goodputOk, actual: `${sim.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'SLA Burn = $0/hr', ok: slaZero, actual: `$${finops.hourlySlaBurnUsd}/hr` },
        ],
      };
    },
  },
];
