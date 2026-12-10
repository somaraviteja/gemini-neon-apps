/**
 * Cascade Reactor (GCP & Lucidchart Edition) — SKU-Accurate Google Cloud Pricing Calculator,
 * Itemized Bill of Materials, Cross-Region Egress FinOps & Smart Bottleneck Auto-Architect
 */

import { GCP_REGIONS } from './constants.js';
import { GCP_SERVICE_MAP, resolveNodeSkuSpecs } from './gcp-catalog.js';
import { spliceServiceOntoEdge } from './diagram-state.js';
import { autoMitigateActiveChaosInGcp } from './chaos-engine.js';

export function evaluateGcpFinOps(arch, fullOutageSlaPerHourUsd = 60_000) {
  let computeMonthlyUsd = 0;
  let databaseMonthlyUsd = 0;
  let edgeSecurityMonthlyUsd = 0;
  let aiAnalyticsMonthlyUsd = 0;
  let bruteForce3xUsd = 0;
  const lineItems = [];

  for (const node of arch.nodes) {
    const svc = GCP_SERVICE_MAP[node.serviceId];
    if (!svc || svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS') {
      node.monthlyCostUsd = 0;
      continue;
    }

    const specs = resolveNodeSkuSpecs(node);
    const regMult = GCP_REGIONS[node.region]?.priceMult ?? 1.0;
    const billedUnits = Math.max(node.minUnits, node.currentUnits);
    const monthlyMillionReqs = (node.cleanInflowRps + node.retryInflowRps) * 2.592 * 0.25;
    const nodeCost =
      (specs.monthlyBaseUsd + billedUnits * specs.monthlyPerUnitUsd) * regMult +
      monthlyMillionReqs * specs.perMillionReqUsd;

    node.monthlyCostUsd = Math.round(nodeCost);

    if (svc.category === 'compute') computeMonthlyUsd += nodeCost;
    else if (svc.category === 'databases' || svc.category === 'messaging') databaseMonthlyUsd += nodeCost;
    else if (svc.category === 'ai' || svc.category === 'analytics') aiAnalyticsMonthlyUsd += nodeCost;
    else edgeSecurityMonthlyUsd += nodeCost;

    bruteForce3xUsd +=
      (specs.monthlyBaseUsd + Math.max(2, Math.ceil(billedUnits * 3.1)) * specs.monthlyPerUnitUsd) *
      regMult;

    lineItems.push({
      id: node.id,
      label: node.label,
      serviceName: svc.shortName,
      skuSummary: specs.shortSpec,
      region: node.region,
      unitsText: `${billedUnits.toFixed(1)}×`,
      monthlyUsd: Math.round(nodeCost),
    });
  }

  let crossRegionEgressUsd = 0;
  const nodeMap = Object.fromEntries(arch.nodes.map((n) => [n.id, n]));
  for (const e of arch.edges) {
    const cost = e.egressUsdPerMonth || 0;
    crossRegionEgressUsd += cost;
    if (cost >= 1) {
      const src = nodeMap[e.from];
      const dst = nodeMap[e.to];
      lineItems.push({
        id: e.id,
        label: `${src?.label || e.from} → ${dst?.label || e.to}`,
        serviceName: 'Inter-Region Egress',
        skuSummary: `${src?.region || ''} → ${dst?.region || ''}`,
        region: 'backbone',
        unitsText: `${Math.round(e.flowRps)} RPS`,
        monthlyUsd: Math.round(cost),
      });
    }
  }

  lineItems.sort((a, b) => b.monthlyUsd - a.monthlyUsd);

  const totalMonthlyGcpUsd = Math.round(
    computeMonthlyUsd +
      databaseMonthlyUsd +
      edgeSecurityMonthlyUsd +
      aiAnalyticsMonthlyUsd +
      crossRegionEgressUsd
  );

  const dropFrac =
    arch.telemetry.cleanDemandRps > 10
      ? Math.max(0, (100 - arch.telemetry.goodputPct) / 100)
      : 0;
  const hourlySlaBurnUsd =
    dropFrac < 0.015 ? 0 : Math.round(fullOutageSlaPerHourUsd * Math.pow(dropFrac, 0.82));

  const incidentHoursPerMo = arch.telemetry.trappedInMetastable
    ? 4.5
    : dropFrac > 0.08
      ? 2.0
      : 0.05;
  const expectedIncidentDragUsd = Math.round(hourlySlaBurnUsd * incidentHoursPerMo);
  const netAnnualSavingsUsd = Math.round(
    (Math.max(totalMonthlyGcpUsd, bruteForce3xUsd) - totalMonthlyGcpUsd - expectedIncidentDragUsd) * 12
  );

  return {
    computeMonthlyUsd: Math.round(computeMonthlyUsd),
    databaseMonthlyUsd: Math.round(databaseMonthlyUsd),
    edgeSecurityMonthlyUsd: Math.round(edgeSecurityMonthlyUsd),
    aiAnalyticsMonthlyUsd: Math.round(aiAnalyticsMonthlyUsd),
    crossRegionEgressUsd: Math.round(crossRegionEgressUsd),
    totalMonthlyGcpUsd,
    bruteForce3xUsd: Math.round(bruteForce3xUsd),
    hourlySlaBurnUsd,
    netAnnualSavingsUsd,
    lineItems,
  };
}

/**
 * Smart Google Cloud Auto-Architect:
 *   1. Splices Cloud Armor at ingress if DDoS traffic is unshielded.
 *   2. Right-sizes overloaded micro SKUs (e2-micro / db-f1-micro) & enables Cloud SQL PgBouncer pooling.
 *   3. Sets serverless min_instances >= 2 to eliminate cold-start P99 spikes.
 *   4. Installs Singleflight, Retry Budget + Jitter, CoDel Load Shedding & Circuit Breakers.
 */
export function autoFixGcpBottlenecks(arch) {
  const actions = [...autoMitigateActiveChaosInGcp(arch)];

  const hasArmor = arch.nodes.some((n) => GCP_SERVICE_MAP[n.serviceId]?.behavior === 'WAF_SHIELD');
  const ddosSources = arch.nodes.filter(
    (n) => GCP_SERVICE_MAP[n.serviceId]?.behavior === 'SOURCE_DDOS'
  );
  if (ddosSources.length > 0 && !hasArmor) {
    for (const src of ddosSources) {
      const edge = arch.edges.find((e) => e.from === src.id);
      const dst = edge && arch.nodes.find((n) => n.id === edge.to);
      if (edge && dst) {
        const armorNode = spliceServiceOntoEdge(
          arch,
          edge.id,
          'cloud-armor',
          (src.x + dst.x) * 0.5,
          (src.y + dst.y) * 0.5
        );
        if (armorNode) {
          for (const otherEdge of arch.edges) {
            const oSrc = arch.nodes.find((n) => n.id === otherEdge.from);
            if (
              oSrc &&
              GCP_SERVICE_MAP[oSrc.serviceId]?.behavior === 'SOURCE_CLEAN' &&
              otherEdge.to === dst.id
            ) {
              otherEdge.to = armorNode.id;
            }
          }
          actions.push('Spliced Cloud Armor WAF/DDoS Shield at ingress');
        }
      }
    }
  }

  for (const node of arch.nodes) {
    const svc = GCP_SERVICE_MAP[node.serviceId];
    if (!svc || svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS') continue;

    if (svc.behavior === 'SERVERLESS' && node.minUnits < 2) {
      node.minUnits = 2;
      node.currentUnits = Math.max(2, node.currentUnits);
      node.coldStartActiveMs = 0;
      actions.push(`Set ${node.label} min_instances=2 (warm containers)`);
    }

    if (node.serviceId === 'compute-engine' && (node.skuId === 'e2-micro' || node.skuId === 'e2-medium') && node.utilization > 0.9) {
      node.skuId = 'e2-standard-4';
      actions.push(`Upgraded ${node.label} to e2-standard-4`);
    }

    if (node.serviceId === 'cloud-sql' && node.utilization > 0.9) {
      if (node.skuId === 'db-f1-micro' || node.skuId === 'db-custom-2-7680') {
        node.skuId = 'db-custom-4-16384';
        actions.push(`Upgraded ${node.label} to db-custom-4-16384`);
      }
      if (!node.config?.connectionPooler) {
        node.config = { ...(node.config || {}), connectionPooler: true };
        actions.push(`Enabled Managed PgBouncer pooling on ${node.label}`);
      }
    }

    if (node.utilization > 0.92 && node.maxUnits < svc.maxUnits) {
      node.maxUnits = svc.maxUnits;
    }

    if (svc.behavior === 'EDGE_LB') {
      node.policies.add('JITTER_BUDGET');
      node.policies.add('CODEL_SHED');
    } else if (svc.behavior === 'MEM_CACHE' || svc.behavior === 'EDGE_CACHE') {
      node.policies.add('SINGLEFLIGHT');
    } else if (svc.behavior === 'RELATIONAL_DB' || svc.behavior === 'GLOBAL_DB' || svc.behavior === 'AI_ACCELERATOR') {
      node.policies.add('CODEL_SHED');
      node.policies.add('SINGLEFLIGHT');
    } else {
      node.policies.add('JITTER_BUDGET');
    }

    if (!node.critical || node.faultSlowdown > 1.8) {
      node.policies.add('CIRCUIT_BREAKER');
    }

    node.retryBacklogRps *= 0.1;
  }

  if (actions.length === 0) {
    actions.push('Applied Singleflight, CoDel Load Shedding & Retry Budgets');
  }
  return actions;
}

export function formatMoneyCompact(n) {
  if (!Number.isFinite(n)) return '∞';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  return `${sign}$${Math.round(abs)}`;
}
