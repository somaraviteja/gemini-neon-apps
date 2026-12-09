/**
 * LightCone Cloud — Global Cloud FinOps, Revenue Elasticity & Multi-Region Placement Optimizer
 *
 * Quantifies the exact business justification of speed-of-light topology choices:
 *   1. Conversion / Engagement Revenue Elasticity (~1.2% revenue loss per +100ms tail latency)
 *   2. Multi-Region Compute + Cross-Region Replication Egress Spend ($/mo)
 *   3. Quorum Partition / Subsea Cable-Cut SLA Breach Exposure ($/mo annualized)
 *   4. Carbon Footprint (kgCO2e/mo across selected datacenter grids)
 */

import { CLOUD_REGIONS, REGION_MAP } from './world-network.js';
import { solveGlobalSpacetime } from './relativity-solver.js';

export const DEFAULT_BUSINESS_PROFILE = {
  monthlyGmvUsd: 12_000_000, // $12M/mo digital checkout / SaaS revenue volume
  writeThroughputMbps: 180, // continuous replication stream Mbps
  targetReadSlaMs: 125,
  targetWriteSlaMs: 265,
  conversionLossPer100Ms: 0.012, // 1.2% conversion drop per +100ms above 45ms interactive threshold
  slaDowntimeCostPerHourUsd: 45_000,
};

/**
 * Evaluates monthly and annual Cloud FinOps & Revenue impact of a spacetime solution.
 */
export function evaluateTopologyFinOps(spacetime, business = DEFAULT_BUSINESS_PROFILE) {
  const biz = { ...DEFAULT_BUSINESS_PROFILE, ...business };
  const activeIds = spacetime.activeRegionIds;
  const mediumMult = spacetime.medium.costMultiplier || 1.0;

  // 1. Monthly Compute & Storage Replica Cost
  let replicaComputeUsd = 0;
  let avgCarbonGPerKwh = 0;
  for (const id of activeIds) {
    const r = REGION_MAP[id];
    if (!r) continue;
    replicaComputeUsd += r.monthlyReplicaUsd;
    avgCarbonGPerKwh += r.carbonGPerKwh;
  }
  avgCarbonGPerKwh = activeIds.length > 0 ? avgCarbonGPerKwh / activeIds.length : 0;

  // 2. Cross-Region Replication Egress Cost
  // Mbps -> GB/month: 1 Mbps continuous ~= 324 GB/month
  const monthlyReplicationGbPerFanout = biz.writeThroughputMbps * 324;
  const leaderReg = REGION_MAP[spacetime.leaderRegionId] || CLOUD_REGIONS[0];
  const fanoutCount = Math.max(0, activeIds.length - 1);
  const egressUsd =
    monthlyReplicationGbPerFanout *
    fanoutCount *
    leaderReg.egressPerGbUsd *
    (spacetime.consensusMode.id === 'SYNC_ZERO_RPO' ? 1.25 : 1.0);

  // Dedicated optical backbone / LEO transit surcharge
  const opticalTransitUsd = activeIds.length * 420 * (mediumMult - 1.0);
  const trueTimeHardwareUsd =
    spacetime.consensusMode.id === 'SPANNER_TRUETIME' ? activeIds.length * 380 : 0;

  const totalMonthlyCloudUsd = Math.round(
    replicaComputeUsd + egressUsd + Math.max(0, opticalTransitUsd) + trueTimeHardwareUsd
  );

  // 3. Latency-Driven Conversion & UX Revenue Bleed
  // Blend interactive read latency (70% user interactions) + write/checkout commit latency (30%)
  const blendedP95Ms =
    Number.isFinite(spacetime.readStats.p95Ms) && Number.isFinite(spacetime.writeStats.p95Ms)
      ? 0.7 * spacetime.readStats.p95Ms + 0.3 * spacetime.writeStats.p95Ms
      : Infinity;

  let monthlyLatencyBleedUsd = 0;
  if (!spacetime.hasQuorum || !Number.isFinite(blendedP95Ms)) {
    // Quorum lost / partition outage! Assume 8 hours/mo severe SLA incident exposure
    monthlyLatencyBleedUsd = biz.slaDowntimeCostPerHourUsd * 8 + biz.monthlyGmvUsd * 0.08;
  } else {
    const excessMs = Math.max(0, blendedP95Ms - 40);
    const lossFraction = Math.min(0.22, (excessMs / 100) * biz.conversionLossPer100Ms);
    monthlyLatencyBleedUsd = Math.round(biz.monthlyGmvUsd * lossFraction);
  }

  // 4. Split-Brain / Causal Anomaly Risk Cost (financial reconciliation / double-spend risk)
  const anomalyRiskMonthlyUsd = Math.round(
    spacetime.causalAnomalyWindowMs * 115 * (biz.monthlyGmvUsd / 10_000_000)
  );

  // Compare against a naive single-region us-east-1 baseline ($1,650/mo infra, high global latency bleed)
  const singleRegionBaselineTotalDragUsd = Math.round(biz.monthlyGmvUsd * 0.0235 + 1650);
  const currentTotalMonthlyDragUsd =
    totalMonthlyCloudUsd + monthlyLatencyBleedUsd + anomalyRiskMonthlyUsd;
  const netMonthlyGainVsSingleRegionUsd =
    singleRegionBaselineTotalDragUsd - currentTotalMonthlyDragUsd;

  const readSlaMet =
    spacetime.hasQuorum && spacetime.readStats.p95Ms <= biz.targetReadSlaMs;
  const writeSlaMet =
    spacetime.hasQuorum && spacetime.writeStats.p95Ms <= biz.targetWriteSlaMs;

  return {
    replicaComputeUsd: Math.round(replicaComputeUsd),
    egressUsd: Math.round(egressUsd),
    opticalTransitUsd: Math.round(Math.max(0, opticalTransitUsd) + trueTimeHardwareUsd),
    totalMonthlyCloudUsd,
    blendedP95Ms,
    monthlyLatencyBleedUsd,
    anomalyRiskMonthlyUsd,
    currentTotalMonthlyDragUsd,
    netMonthlyGainVsSingleRegionUsd,
    netAnnualRoiUsd: netMonthlyGainVsSingleRegionUsd * 12,
    avgCarbonGPerKwh: Math.round(avgCarbonGPerKwh),
    readSlaMet,
    writeSlaMet,
  };
}

/**
 * Combinatorial Multi-Region Topology Optimizer (`✦ Auto-Optimize Topology`).
 * Selects the optimal subset of active regions (3 or 5 quorum nodes, or up to budget cap)
 * and optimal leader region to minimize total business drag (Cloud Spend + Latency Revenue Bleed + Split-Brain Risk)
 * under the current severed-cable state and monthly cloud budget cap!
 */
export function optimizeGlobalTopology({
  consensusModeId = 'SPANNER_TRUETIME',
  mediumId = 'SMF28_SILICA',
  transportId = 'QUIC_0RTT',
  clockUncertaintyEpsilonMs = 3.0,
  severedCableIds = new Set(),
  leoFallbackEnabled = false,
  monthlyBudgetCapUsd = 18_000,
  business = DEFAULT_BUSINESS_PROFILE,
} = {}) {
  const candidateCounts =
    consensusModeId === 'RAFT_QUORUM' || consensusModeId === 'SPANNER_TRUETIME'
      ? [3, 5]
      : [3, 4, 5, 6];

  // High-leverage anchor hubs covering NA, EU, APAC, LATAM, MEA
  const hubPool = [
    'us-east-1',
    'us-west-2',
    'eu-west-2',
    'eu-central-1',
    'eu-north-1',
    'ap-south-1',
    'ap-southeast-1',
    'ap-northeast-1',
    'sa-east-1',
    'me-central-1',
    'af-south-1',
  ];

  let bestSolution = null;
  let bestScore = Infinity; // lower total monthly drag is better

  for (const targetCount of candidateCounts) {
    // Greedy seed + 1-swap local search
    let chosen = ['us-east-1', 'eu-central-1', 'ap-southeast-1'].slice(0, targetCount);
    while (chosen.length < targetCount) {
      let bestAdd = null;
      let bestAddDrag = Infinity;
      for (const cand of hubPool) {
        if (chosen.includes(cand)) continue;
        const trial = [...chosen, cand];
        for (const leader of trial) {
          const st = solveGlobalSpacetime({
            activeRegionIds: trial,
            leaderRegionId: leader,
            consensusModeId,
            mediumId,
            transportId,
            clockUncertaintyEpsilonMs,
            severedCableIds,
            leoFallbackEnabled,
          });
          const fin = evaluateTopologyFinOps(st, business);
          if (fin.totalMonthlyCloudUsd <= monthlyBudgetCapUsd * 1.05 && fin.currentTotalMonthlyDragUsd < bestAddDrag) {
            bestAddDrag = fin.currentTotalMonthlyDragUsd;
            bestAdd = cand;
          }
        }
      }
      if (!bestAdd) break;
      chosen.push(bestAdd);
    }

    // Local 1-swap refinement across hubPool
    let improved = true;
    let iter = 0;
    while (improved && iter < 6) {
      improved = false;
      iter++;
      for (let idx = 0; idx < chosen.length; idx++) {
        for (const cand of hubPool) {
          if (chosen.includes(cand)) continue;
          const swapped = [...chosen];
          swapped[idx] = cand;
          for (const leader of swapped) {
            const st = solveGlobalSpacetime({
              activeRegionIds: swapped,
              leaderRegionId: leader,
              consensusModeId,
              mediumId,
              transportId,
              clockUncertaintyEpsilonMs,
              severedCableIds,
              leoFallbackEnabled,
            });
            const fin = evaluateTopologyFinOps(st, business);
            if (fin.totalMonthlyCloudUsd <= monthlyBudgetCapUsd && fin.currentTotalMonthlyDragUsd < bestScore) {
              bestScore = fin.currentTotalMonthlyDragUsd;
              chosen = swapped;
              bestSolution = {
                activeRegionIds: [...swapped],
                leaderRegionId: leader,
                spacetime: st,
                finops: fin,
              };
              improved = true;
            }
          }
        }
      }
    }

    // Also evaluate current chosen across all leaders
    for (const leader of chosen) {
      const st = solveGlobalSpacetime({
        activeRegionIds: chosen,
        leaderRegionId: leader,
        consensusModeId,
        mediumId,
        transportId,
        clockUncertaintyEpsilonMs,
        severedCableIds,
        leoFallbackEnabled,
      });
      const fin = evaluateTopologyFinOps(st, business);
      if (fin.totalMonthlyCloudUsd <= monthlyBudgetCapUsd && fin.currentTotalMonthlyDragUsd < bestScore) {
        bestScore = fin.currentTotalMonthlyDragUsd;
        bestSolution = {
          activeRegionIds: [...chosen],
          leaderRegionId: leader,
          spacetime: st,
          finops: fin,
        };
      }
    }
  }

  if (!bestSolution) {
    const fallbackIds = ['us-east-1', 'eu-west-1', 'eu-central-1'];
    const st = solveGlobalSpacetime({
      activeRegionIds: fallbackIds,
      leaderRegionId: 'eu-west-1',
      consensusModeId,
      mediumId,
      transportId,
      clockUncertaintyEpsilonMs,
      severedCableIds,
      leoFallbackEnabled,
    });
    bestSolution = {
      activeRegionIds: fallbackIds,
      leaderRegionId: 'eu-west-1',
      spacetime: st,
      finops: evaluateTopologyFinOps(st, business),
    };
  }

  return bestSolution;
}

export function formatUsdCompact(n) {
  if (!Number.isFinite(n)) return '∞';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  return `${sign}$${Math.round(abs)}`;
}
