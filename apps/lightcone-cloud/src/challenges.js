/**
 * LightCone Cloud — 5 Scored Distributed Systems & Subsea Chaos Engineering Missions
 */

export const MISSIONS = [
  {
    id: 'm1-monolith-escape',
    number: 1,
    title: 'Escape the US-East Speed-of-Light Trap',
    presetId: 'us-east-monolith',
    goalSummary: 'Bring Global P95 Read < 125 ms & Write < 260 ms under $14k/mo Cloud Spend.',
    hint: 'Upgrade transport to QUIC 0-RTT, switch to TrueTime or Edge-local reads, and add EU + APAC replicas.',
    evaluate(spacetime, finops) {
      const readOk = spacetime.readStats.p95Ms < 125;
      const writeOk = spacetime.writeStats.p95Ms < 260;
      const budgetOk = finops.totalMonthlyCloudUsd <= 14_000;
      const quorumOk = spacetime.hasQuorum && spacetime.activeRegionIds.length >= 3;
      const score = Math.round(
        (readOk ? 30 : Math.max(0, 30 - (spacetime.readStats.p95Ms - 125) * 0.15)) +
          (writeOk ? 30 : Math.max(0, 30 - (spacetime.writeStats.p95Ms - 260) * 0.1)) +
          (budgetOk ? 20 : 5) +
          (quorumOk ? 20 : 0)
      );
      return {
        passed: readOk && writeOk && budgetOk && quorumOk,
        score: Math.max(0, Math.min(100, score)),
        checks: [
          { label: 'Global Read P95 < 125 ms', ok: readOk, actual: `${spacetime.readStats.p95Ms.toFixed(1)} ms` },
          { label: 'Global Write P95 < 260 ms', ok: writeOk, actual: `${spacetime.writeStats.p95Ms.toFixed(1)} ms` },
          { label: '3+ Region Quorum Active', ok: quorumOk, actual: `${spacetime.activeRegionIds.length} nodes` },
          { label: 'Cloud Spend ≤ $14.0k/mo', ok: budgetOk, actual: `$${(finops.totalMonthlyCloudUsd / 1000).toFixed(1)}k/mo` },
        ],
      };
    },
  },
  {
    id: 'm2-red-sea-survival',
    number: 2,
    title: 'Survive the Red Sea Bab-el-Mandeb Cable Cut',
    presetId: 'red-sea-cable-cut',
    goalSummary: 'With BOTH Red Sea cables severed, achieve Read P95 < 115 ms & Write Commit < 145 ms.',
    hint: 'Keep SEA-ME-WE-6 & PEACE severed! Enable TrueTime local reads, QUIC 0-RTT, or LEO Laser fallback / strategic leader shift.',
    evaluate(spacetime, finops, severedCableIds) {
      const cablesStillCut =
        severedCableIds.has('seamewe6-redsea') && severedCableIds.has('peace-redsea');
      const readOk = spacetime.readStats.p95Ms < 115;
      const commitOk = spacetime.coordinatorCommitMs < 145;
      const availOk = spacetime.readStats.availabilityPct >= 99.9 && spacetime.hasQuorum;
      const score = Math.round(
        (cablesStillCut ? 25 : 0) +
          (readOk ? 25 : Math.max(0, 25 - (spacetime.readStats.p95Ms - 115) * 0.2)) +
          (commitOk ? 25 : Math.max(0, 25 - (spacetime.coordinatorCommitMs - 145) * 0.25)) +
          (availOk ? 25 : 0)
      );
      return {
        passed: cablesStillCut && readOk && commitOk && availOk,
        score: Math.max(0, Math.min(100, score)),
        checks: [
          { label: 'Red Sea Cables Remain Severed', ok: cablesStillCut, actual: cablesStillCut ? '2 Cut' : 'Healed (Invalid)' },
          { label: 'Global Read P95 < 115 ms', ok: readOk, actual: `${spacetime.readStats.p95Ms.toFixed(1)} ms` },
          { label: 'Quorum Commit < 145 ms', ok: commitOk, actual: `${spacetime.coordinatorCommitMs.toFixed(1)} ms` },
          { label: '100% Global Reachability', ok: availOk, actual: `${spacetime.readStats.availabilityPct.toFixed(1)}%` },
        ],
      };
    },
  },
  {
    id: 'm3-truetime-causality',
    number: 3,
    title: 'Zero Split-Brain Under 15 ms Clock Drift',
    presetId: 'llm-kv-global',
    goalSummary: 'Eliminate causal split-brain (0.0 ms anomaly window) across ≥ 5 regions even at ε ≥ 10 ms.',
    hint: 'Async CRDTs and unguarded clocks allow split-brain inside the light cone. Engage Spanner TrueTime (2ε wait) across 5+ regions!',
    evaluate(spacetime) {
      const epsOk = spacetime.clockUncertaintyEpsilonMs >= 10;
      const zeroAnomaly = spacetime.causalAnomalyWindowMs === 0;
      const fiveNodes = spacetime.activeRegionIds.length >= 5 && spacetime.hasQuorum;
      const readFast = spacetime.readStats.p95Ms < 120;
      const score =
        (epsOk ? 25 : 0) + (zeroAnomaly ? 35 : 0) + (fiveNodes ? 20 : 0) + (readFast ? 20 : 0);
      return {
        passed: epsOk && zeroAnomaly && fiveNodes && readFast,
        score,
        checks: [
          { label: 'Clock Skew Stress ε ≥ 10 ms', ok: epsOk, actual: `±${spacetime.clockUncertaintyEpsilonMs.toFixed(1)} ms` },
          { label: 'Causal Split-Brain Window = 0 ms', ok: zeroAnomaly, actual: `${spacetime.causalAnomalyWindowMs.toFixed(1)} ms` },
          { label: '≥ 5 Active Quorum Regions', ok: fiveNodes, actual: `${spacetime.activeRegionIds.length} regions` },
          { label: 'Snapshot Read P95 < 120 ms', ok: readFast, actual: `${spacetime.readStats.p95Ms.toFixed(1)} ms` },
        ],
      };
    },
  },
  {
    id: 'm4-polar-arbitrage',
    number: 4,
    title: 'London ↔ Tokyo Relativistic Arbitrage',
    presetId: 'spanner-global-5',
    goalSummary: 'Cut London (eu-west-2) ↔ Tokyo (ap-northeast-1) RTT below 120 ms.',
    hint: 'Standard silica routing via Suez is >220 ms. Route via Stockholm Polar Express with Hollow-Core Photonic Fiber or LEO Laser Mesh!',
    evaluate(spacetime) {
      const route = spacetime.routing['eu-west-2']?.['ap-northeast-1'];
      const rtt = route?.rttMs ?? Infinity;
      const speedOk = rtt < 120;
      const bothActive =
        spacetime.activeRegionIds.includes('eu-west-2') &&
        spacetime.activeRegionIds.includes('ap-northeast-1');
      const quorumOk = spacetime.hasQuorum;
      const score = Math.round(
        (speedOk ? 60 : Math.max(0, 60 - (rtt - 120) * 0.5)) +
          (bothActive ? 20 : 0) +
          (quorumOk ? 20 : 0)
      );
      return {
        passed: speedOk && bothActive && quorumOk,
        score: Math.max(0, Math.min(100, score)),
        checks: [
          { label: 'London ↔ Tokyo RTT < 120 ms', ok: speedOk, actual: Number.isFinite(rtt) ? `${rtt.toFixed(1)} ms` : '∞' },
          { label: 'London & Tokyo Both Active', ok: bothActive, actual: bothActive ? 'Active' : 'Missing' },
          { label: 'Cluster Quorum Healthy', ok: quorumOk, actual: quorumOk ? 'Locked' : 'Broken' },
        ],
      };
    },
  },
  {
    id: 'm5-finops-grandmaster',
    number: 5,
    title: 'FinOps Grandmaster: +$1.8M/yr Net Value',
    presetId: 'us-east-monolith',
    goalSummary: 'Achieve ≥ +$1.80M/yr Net Annual ROI vs single-region baseline while keeping Cloud Spend ≤ $13.5k/mo.',
    hint: 'Use ✦ Auto-Optimize Topology or place 5 strategic TrueTime / Edge nodes across NA, EU, and APAC on SMF-28 + QUIC 0-RTT.',
    evaluate(spacetime, finops) {
      const roiOk = finops.netAnnualRoiUsd >= 1_800_000;
      const capOk = finops.totalMonthlyCloudUsd <= 13_500;
      const slaOk = finops.readSlaMet && finops.writeSlaMet;
      const score = Math.round(
        (roiOk ? 45 : Math.max(0, (finops.netAnnualRoiUsd / 1_800_000) * 45)) +
          (capOk ? 30 : 5) +
          (slaOk ? 25 : 0)
      );
      return {
        passed: roiOk && capOk && slaOk,
        score: Math.max(0, Math.min(100, score)),
        checks: [
          { label: 'Net Annual ROI ≥ +$1.80M/yr', ok: roiOk, actual: `$${(finops.netAnnualRoiUsd / 1e6).toFixed(2)}M/yr` },
          { label: 'Monthly Cloud ≤ $13.5k/mo', ok: capOk, actual: `$${(finops.totalMonthlyCloudUsd / 1000).toFixed(1)}k/mo` },
          { label: 'Read & Write SLAs Both Green', ok: slaOk, actual: slaOk ? 'PASS' : 'BREACH' },
        ],
      };
    },
  },
];
