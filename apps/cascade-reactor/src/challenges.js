/**
 * Cascade Reactor (GCP Edition) — 5 Scored Google Cloud Architecture & Live Chaos Challenges
 */

import { GCP_SERVICE_MAP } from './gcp-catalog.js';

export const GCP_CHALLENGES = [
  {
    id: 'gcp-c1-ddos-armor',
    number: 1,
    title: 'Scrub a 5,500 RPS L7 DDoS Attack at Google Edge',
    templateId: 'gcp-ddos-edge',
    goalSummary: 'Deploy Cloud Armor so ≥ 95% of DDoS is scrubbed and Legit Shopper Goodput ≥ 96% with P99 < 120 ms.',
    hint: 'Drag Cloud Armor from Security & Identity directly onto the Botnet → Global LB wire (or click ✦ Auto-Fix)!',
    evaluate(arch) {
      const hasArmor = arch.nodes.some((n) => GCP_SERVICE_MAP[n.serviceId]?.behavior === 'WAF_SHIELD');
      const scrubbedOk =
        arch.telemetry.ddosDemandRps > 1000 &&
        arch.telemetry.blockedDdosRps >= arch.telemetry.ddosDemandRps * 0.95;
      const goodputOk = arch.telemetry.goodputPct >= 96;
      const p99Ok = arch.telemetry.endToEndP99Ms < 120;
      const score =
        (hasArmor ? 25 : 0) + (scrubbedOk ? 30 : 0) + (goodputOk ? 25 : 5) + (p99Ok ? 20 : 5);
      return {
        passed: hasArmor && scrubbedOk && goodputOk && p99Ok,
        score,
        checks: [
          { label: 'Cloud Armor Deployed', ok: hasArmor, actual: hasArmor ? 'Active' : 'Missing' },
          { label: 'DDoS Scrubbed ≥ 95%', ok: scrubbedOk, actual: `${arch.telemetry.blockedDdosRps.toLocaleString()} rps` },
          { label: 'Clean Goodput ≥ 96%', ok: goodputOk, actual: `${arch.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'End-to-End P99 < 120 ms', ok: p99Ok, actual: `${arch.telemetry.endToEndP99Ms} ms` },
        ],
      };
    },
  },
  {
    id: 'gcp-c2-sql-to-spanner',
    number: 2,
    title: 'Break the Metastable Cloud SQL Retry Storm',
    templateId: 'gcp-sql-retry-trap',
    goalSummary: 'Recover Goodput ≥ 97% at ≥ 1.0× load by hot-swapping Cloud SQL → Cloud Spanner/AlloyDB or splicing Memorystore + Jitter.',
    hint: 'Drag Cloud Spanner onto Bottlenecked Cloud SQL to morph it in place, or splice Memorystore inline + enable Jitter/CoDel!',
    evaluate(arch) {
      const loadOk = arch.loadMultiplier >= 1.0 && arch.telemetry.cleanDemandRps >= 1500;
      const goodputOk = arch.telemetry.goodputPct >= 97;
      const notTrapped = !arch.telemetry.trappedInMetastable;
      const p99Ok = arch.telemetry.endToEndP99Ms < 130;
      const score =
        (loadOk ? 20 : 0) + (goodputOk ? 35 : 5) + (notTrapped ? 25 : 0) + (p99Ok ? 20 : 5);
      return {
        passed: loadOk && goodputOk && notTrapped && p99Ok,
        score,
        checks: [
          { label: 'Demand ≥ 1,500 RPS (≥1.0×)', ok: loadOk, actual: `${arch.telemetry.cleanDemandRps} rps` },
          { label: 'Goodput ≥ 97%', ok: goodputOk, actual: `${arch.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'Retry Hysteresis Broken', ok: notTrapped, actual: notTrapped ? 'Laminar' : 'TRAPPED' },
          { label: 'End-to-End P99 < 130 ms', ok: p99Ok, actual: `${arch.telemetry.endToEndP99Ms} ms` },
        ],
      };
    },
  },
  {
    id: 'gcp-c3-region-failover',
    number: 3,
    title: 'Survive a Complete us-central1 Regional Outage',
    templateId: 'gcp-multiregion-spanner',
    goalSummary: 'With us-central1 marked FAILED (🔥 Outage), sustain ≥ 95% Global Goodput via europe-west1 failover!',
    hint: 'Click the 🔥 Fail button on the us-central1 Region header and ensure europe-west1 GKE max pods can absorb 100% of traffic.',
    evaluate(arch) {
      const usc1Failed = arch.regions.some((r) => r.regionCode === 'us-central1' && r.failed);
      const goodputOk = arch.telemetry.goodputPct >= 95 && arch.telemetry.cleanDemandRps >= 2000;
      const hasMultiReg = arch.regions.length >= 2;
      const score = (usc1Failed ? 35 : 0) + (goodputOk ? 45 : 10) + (hasMultiReg ? 20 : 0);
      return {
        passed: usc1Failed && goodputOk && hasMultiReg,
        score,
        checks: [
          { label: 'us-central1 Outage Active', ok: usc1Failed, actual: usc1Failed ? 'FAILED 🔥' : 'Healthy (Click Fail)' },
          { label: 'Failover Goodput ≥ 95%', ok: goodputOk, actual: `${arch.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'Multi-Region Active', ok: hasMultiReg, actual: `${arch.regions.length} regions` },
        ],
      };
    },
  },
  {
    id: 'gcp-c4-serverless-burst',
    number: 4,
    title: 'Eliminate Cloud Run Cold-Starts Under 2.2× Flash Sale',
    templateId: 'gcp-global-web',
    goalSummary: 'Push Traffic ≥ 2.2× with Zero Cold-Starts, Goodput ≥ 95%, and Monthly GCP Spend ≤ $3.5k/mo.',
    hint: 'Select Checkout Cloud Run → set Min Units ≥ 2, add Cloud CDN or Singleflight on Memorystore, and push Load ≥ 2.2×!',
    evaluate(arch, finops) {
      const burstOk = arch.loadMultiplier >= 2.2;
      const zeroCold = arch.telemetry.coldStartNodesCount === 0 && arch.nodes.every((n) => (GCP_SERVICE_MAP[n.serviceId]?.behavior === 'SERVERLESS' ? n.minUnits >= 2 : true));
      const goodputOk = arch.telemetry.goodputPct >= 95;
      const budgetOk = finops.totalMonthlyGcpUsd <= 3500;
      const score =
        (burstOk ? 25 : 5) + (zeroCold ? 25 : 0) + (goodputOk ? 30 : 5) + (budgetOk ? 20 : 5);
      return {
        passed: burstOk && zeroCold && goodputOk && budgetOk,
        score,
        checks: [
          { label: 'Traffic Surge ≥ 2.2×', ok: burstOk, actual: `${arch.loadMultiplier.toFixed(2)}×` },
          { label: 'Cloud Run min_instances ≥ 2', ok: zeroCold, actual: zeroCold ? 'Warm' : 'Cold-Starting' },
          { label: 'Goodput ≥ 95%', ok: goodputOk, actual: `${arch.telemetry.goodputPct.toFixed(1)}%` },
          { label: 'GCP Bill ≤ $3.5k/mo', ok: budgetOk, actual: `$${(finops.totalMonthlyGcpUsd / 1000).toFixed(2)}k/mo` },
        ],
      };
    },
  },
  {
    id: 'gcp-c5-build-from-scratch',
    number: 5,
    title: 'Freeform Architect: Build a ≥ 5-Node Live GCP Stack',
    templateId: 'blank-canvas',
    goalSummary: 'From Blank Canvas, wire End Users → Edge/LB → Compute → Cache/Queue → DB pumping ≥ 1,800 RPS at ≥ 96% Goodput.',
    hint: 'Drag End Users, Global LB, Cloud Run or GKE, Memorystore or Pub/Sub, and Cloud Spanner/SQL onto the canvas and connect their ports!',
    evaluate(arch) {
      const countOk = arch.nodes.length >= 5 && arch.edges.length >= 4;
      const demandOk = arch.telemetry.cleanDemandRps >= 1800;
      const goodputOk = arch.telemetry.goodputPct >= 96 && arch.telemetry.goodputRps >= 1700;
      const score = (countOk ? 35 : arch.nodes.length * 6) + (demandOk ? 25 : 0) + (goodputOk ? 40 : 0);
      return {
        passed: countOk && demandOk && goodputOk,
        score: Math.min(100, score),
        checks: [
          { label: '≥ 5 GCP Nodes & ≥ 4 Wires', ok: countOk, actual: `${arch.nodes.length} nodes / ${arch.edges.length} wires` },
          { label: 'Pumping ≥ 1,800 RPS', ok: demandOk, actual: `${arch.telemetry.cleanDemandRps} rps` },
          { label: 'Live Goodput ≥ 96%', ok: goodputOk, actual: `${arch.telemetry.goodputPct.toFixed(1)}%` },
        ],
      };
    },
  },
];
