/**
 * Cascade Reactor — SRE Error-Budget, SLA Burn & FinOps Resilience ROI Engine
 *
 * Quantifies WHY algorithmic resilience valves ($0/mo software) beat brute-force
 * cloud/GPU over-provisioning:
 *   1. Monthly Cloud & GPU Replica Spend ($/mo)
 *   2. Live SLA Outage & Failed-Request Revenue Burn ($/hr)
 *   3. Brute-Force Over-Provisioning Equivalent ($/mo to survive 3.2x burst via raw hardware)
 *   4. Net Annual Engineering Value ($/yr saved vs panic scaling + avoided downtime)
 */

export function evaluateReactorFinOps(sim, slaDollarPerHourFullOutage = 60_000) {
  let monthlyInfraUsd = 0;
  let bruteForce3xMonthlyUsd = 0;

  for (const node of sim.nodes) {
    const unitCost = node.kindMeta.monthlyCostPerReplicaUsd;
    monthlyInfraUsd += node.replicas * unitCost;
    // Without singleflight / CoDel / retry budgets, teams typically over-provision 3.4x replicas
    bruteForce3xMonthlyUsd += Math.ceil(node.baseReplicas * 3.4) * unitCost;
  }

  const dropFraction = Math.max(0, (100 - sim.telemetry.goodputPct) / 100);
  // SLA burn scales superlinearly once goodput drops below 98% (99% SLO breach penalty + lost checkouts)
  const hourlySlaBurnUsd =
    dropFraction < 0.015
      ? 0
      : Math.round(slaDollarPerHourFullOutage * Math.pow(dropFraction, 0.82));

  // Assume 2 flash-crowd / deploy-flush events per month (avg 2.5 hrs if trapped in metastable loop!)
  const expectedMonthlyOutageHours = sim.telemetry.trappedInMetastable
    ? 5.0
    : dropFraction > 0.1
      ? 2.2
      : 0.1;
  const expectedMonthlyIncidentLossUsd = Math.round(hourlySlaBurnUsd * expectedMonthlyOutageHours);

  const monthlySavingsVsBruteForceUsd =
    bruteForce3xMonthlyUsd - monthlyInfraUsd - expectedMonthlyIncidentLossUsd;

  return {
    monthlyInfraUsd: Math.round(monthlyInfraUsd),
    bruteForce3xMonthlyUsd: Math.round(bruteForce3xMonthlyUsd),
    hourlySlaBurnUsd,
    expectedMonthlyIncidentLossUsd,
    netAnnualResilienceValueUsd: Math.round(monthlySavingsVsBruteForceUsd * 12),
  };
}

/**
 * Installs optimal $0/mo algorithmic resilience valves across the reactor
 * (`✦ Auto-Stabilize`) to break metastable retry hysteresis and survive cache stampedes!
 */
export function autoStabilizeReactor(sim) {
  for (const node of sim.nodes) {
    if (node.kind === 'GATEWAY') {
      node.valves.add('JITTER_BUDGET');
      node.valves.add('CODEL_SHED');
    } else if (node.kind === 'CACHE') {
      node.valves.add('SINGLEFLIGHT');
    } else if (node.kind === 'DATABASE' || node.kind === 'GPU_BATCHER') {
      node.valves.add('CODEL_SHED');
      node.valves.add('SINGLEFLIGHT');
    } else if (node.kind === 'SERVICE') {
      node.valves.add('JITTER_BUDGET');
      if (!node.critical) {
        node.valves.add('CIRCUIT_BREAKER');
      }
    } else if (node.kind === 'WEBHOOK') {
      node.valves.add('CIRCUIT_BREAKER');
      node.valves.add('JITTER_BUDGET');
    }
    // Rapidly vent trapped metastable retry storm backlog upon valve installation
    node.retryBacklogRps *= 0.12;
  }
}

export function formatMoneyCompact(n) {
  if (!Number.isFinite(n)) return '∞';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  return `${sign}$${Math.round(abs)}`;
}
