/**
 * Cascade Reactor (GCP Edition) — Real-Time Data Volume, Storage Accumulation,
 * GCS / BigQuery Lifecycle Tiering, Slot Utilization & Streaming Consumer Lag (RPO) Engine
 */

import { GCP_SERVICE_MAP, resolveNodeSkuSpecs } from './gcp-catalog.js';
import { evaluateActiveChaosEffects } from './chaos-engine.js';

export const STORAGE_LIFECYCLE_POLICIES = {
  'hot-standard': {
    id: 'hot-standard',
    label: 'GCS Standard / Active Logical ($20/TB/mo)',
    shortLabel: 'Standard ($20/TB)',
    usdPerTbMonth: 20.0,
    usdPerGbMonth: 0.02,
    minRetentionDays: 0,
    retrievalPerGbUsd: 0.0,
    tfStorageClass: 'STANDARD',
    description: 'Hot active storage with zero retrieval fees and millisecond access for live queries.',
  },
  'warm-nearline': {
    id: 'warm-nearline',
    label: 'Nearline 30-Day Warm ($10/TB/mo)',
    shortLabel: 'Nearline 30d ($10/TB)',
    usdPerTbMonth: 10.0,
    usdPerGbMonth: 0.01,
    minRetentionDays: 30,
    retrievalPerGbUsd: 0.01,
    tfStorageClass: 'NEARLINE',
    description: '30-day minimum retention tier cutting monthly storage spend by 50% vs Standard.',
  },
  'coldline-90d': {
    id: 'coldline-90d',
    label: 'Coldline 90-Day Cold ($4/TB/mo)',
    shortLabel: 'Coldline 90d ($4/TB)',
    usdPerTbMonth: 4.0,
    usdPerGbMonth: 0.004,
    minRetentionDays: 90,
    retrievalPerGbUsd: 0.02,
    tfStorageClass: 'COLDLINE',
    description: '90-day minimum retention tier for quarterly disaster recovery & telemetry archives (-80%).',
  },
  'archive-365d': {
    id: 'archive-365d',
    label: 'Archive 365-Day Compliance ($1.20/TB/mo)',
    shortLabel: 'Archive 365d ($1.20/TB)',
    usdPerTbMonth: 1.2,
    usdPerGbMonth: 0.0012,
    minRetentionDays: 365,
    retrievalPerGbUsd: 0.05,
    tfStorageClass: 'ARCHIVE',
    description: '365-day cold regulatory vault at $1.20/TB/mo (-94% vs Standard).',
  },
  'autoclass-tiered': {
    id: 'autoclass-tiered',
    label: 'Autoclass Blended Lifecycle ($7.50/TB/mo)',
    shortLabel: 'Autoclass ($7.50/TB)',
    usdPerTbMonth: 7.5,
    usdPerGbMonth: 0.0075,
    minRetentionDays: 0,
    retrievalPerGbUsd: 0.0,
    tfStorageClass: 'AUTOCLASS',
    description: 'Automated GCS Autoclass / BigQuery active-to-long-term lifecycle tiering.',
  },
};

const DV_SECONDS_PER_MONTH = 2_592_000;
const DV_DIURNAL_DUTY_FACTOR = 0.30;
const DV_BACKLOG_WINDOW_SEC = 120;
const DV_LAG_THRESHOLD_SEC = 5.0;

const DV_STATEFUL_STORAGE_PROFILES = {
  'cloud-storage': { compressionRatio: 0.35, defaultLifecycleTier: 'hot-standard', defaultUsdPerTb: 20.0, formatLabel: 'Parquet / Object' },
  bigquery: { compressionRatio: 0.28, defaultLifecycleTier: 'hot-standard', defaultUsdPerTb: 20.0, formatLabel: 'Capacitor Columnar' },
  bigtable: { compressionRatio: 0.55, defaultLifecycleTier: null, defaultUsdPerTb: 170.0, formatLabel: 'SSTable Wide-Column' },
  firestore: { compressionRatio: 1.05, defaultLifecycleTier: null, defaultUsdPerTb: 180.0, formatLabel: 'Document + Composite Index' },
  'cloud-sql': { compressionRatio: 1.15, defaultLifecycleTier: null, defaultUsdPerTb: 170.0, formatLabel: 'OLTP Row + B-Tree Index' },
  alloydb: { compressionRatio: 1.15, defaultLifecycleTier: null, defaultUsdPerTb: 300.0, formatLabel: 'OLTP + Columnar Log' },
  'cloud-spanner': { compressionRatio: 1.15, defaultLifecycleTier: null, defaultUsdPerTb: 300.0, formatLabel: 'Paxos Split Row + Index' },
};

const DV_STREAMING_SERVICES = new Set([
  'pubsub',
  'cloud-tasks',
  'eventarc',
  'dataflow',
  'dataproc',
]);

const DV_WORKER_SKU_MBPS = {
  'e2-micro': 8,
  'e2-medium': 18,
  'e2-standard-4': 48,
  'n2-standard-8': 95,
  'c3-standard-8': 135,
  'c3-highcpu-16': 240,
  'c3-standard-44': 580,
  'pubsub-standard': 400,
  'pubsub-lite-zonal': 550,
};

const DV_LIFECYCLE_ALIASES = {
  'hot-standard': 'hot-standard',
  standard: 'hot-standard',
  STANDARD: 'hot-standard',
  active: 'hot-standard',
  ACTIVE: 'hot-standard',
  'warm-nearline': 'warm-nearline',
  nearline: 'warm-nearline',
  NEARLINE: 'warm-nearline',
  longterm: 'warm-nearline',
  LONGTERM: 'warm-nearline',
  'coldline-90d': 'coldline-90d',
  coldline: 'coldline-90d',
  COLDLINE: 'coldline-90d',
  'archive-365d': 'archive-365d',
  archive: 'archive-365d',
  ARCHIVE: 'archive-365d',
  'autoclass-tiered': 'autoclass-tiered',
  autoclass: 'autoclass-tiered',
  AUTOCLASS: 'autoclass-tiered',
};

function _dvComputeTopologicalOrder(arch) {
  const nodeMap = Object.fromEntries(arch.nodes.map((n) => [n.id, n]));
  const inDegree = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));
  for (const e of arch.edges) {
    if (inDegree[e.to] !== undefined) inDegree[e.to] += 1;
  }

  const queue = arch.nodes
    .filter((n) => {
      const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
      return inDegree[n.id] === 0 || b === 'SOURCE_CLEAN' || b === 'SOURCE_DDOS';
    })
    .map((n) => n.id);

  const visited = new Set(queue);
  const ordered = [];

  while (queue.length > 0) {
    const id = queue.shift();
    ordered.push(nodeMap[id]);
    for (const e of arch.edges) {
      if (e.from === id && !visited.has(e.to) && nodeMap[e.to]) {
        inDegree[e.to] -= 1;
        if (inDegree[e.to] <= 0) {
          visited.add(e.to);
          queue.push(e.to);
        }
      }
    }
  }

  const remaining = arch.nodes
    .filter((n) => !visited.has(n.id))
    .sort((a, b) => (a.x || 0) - (b.x || 0));

  return { ordered: [...ordered, ...remaining], nodeMap };
}

function _dvDistributeFallbackFlow(srcNode, outEdges, nodeMap, specsByNode, flowRps, inFlowByNode) {
  if (outEdges.length === 0 || flowRps <= 0) return;
  const srcSvc = GCP_SERVICE_MAP[srcNode.serviceId];
  const isLoadBalancer =
    srcSvc?.behavior === 'EDGE_LB' ||
    srcSvc?.behavior === 'SOURCE_CLEAN' ||
    srcSvc?.behavior === 'SOURCE_DDOS' ||
    srcSvc?.behavior === 'EDGE_CACHE' ||
    srcSvc?.behavior === 'WAF_SHIELD';

  const byCategory = {};
  for (const e of outEdges) {
    const dst = nodeMap[e.to];
    if (!dst) continue;
    const cat = GCP_SERVICE_MAP[dst.serviceId]?.category || 'compute';
    if (!byCategory[cat]) byCategory[cat] = [];
    byCategory[cat].push(e);
  }

  for (const groupEdges of Object.values(byCategory)) {
    const healthyEdges = groupEdges.filter((e) => {
      const dst = nodeMap[e.to];
      const dstGlobal = specsByNode[dst.id]?.isGlobalEffective;
      return !(dst.regionFailed && !dstGlobal);
    });

    const activeGroup = isLoadBalancer && healthyEdges.length > 0 ? healthyEdges : groupEdges;
    const weightSum =
      groupEdges.length > 1
        ? activeGroup.reduce((s, e) => s + Math.max(0.05, Number(e.weight ?? 1)), 0)
        : 1;

    for (const e of activeGroup) {
      const dst = nodeMap[e.to];
      const w = Number(e.weight ?? 1);
      const share = groupEdges.length > 1 ? Math.max(0.05, w) / Math.max(0.05, weightSum) : w;
      const edgeFlow = flowRps * share;
      e.flowRps = edgeFlow;
      inFlowByNode[dst.id] += edgeFlow;
    }
  }
}

function _dvEnsureEdgeFlowsPopulated(arch, ordered, nodeMap, specsByNode) {
  const hasAnyLiveEdgeFlow = arch.edges.some((e) => Number(e.flowRps) > 0);
  if (hasAnyLiveEdgeFlow || Number(arch.simTimeSec) > 0 || arch.edges.length === 0) {
    return;
  }
  const hasActivePump = arch.nodes.some((n) => {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    return (b === 'SOURCE_CLEAN' || b === 'SOURCE_DDOS') && Number(n.pumpRps) > 0;
  });
  if (!hasActivePump) return;

  const loadMult = Math.max(0, Number(arch.loadMultiplier ?? 1));
  const inFlow = Object.fromEntries(arch.nodes.map((n) => [n.id, 0]));

  for (const node of ordered) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const specs = specsByNode[node.id];
    const outEdges = arch.edges.filter((e) => e.from === node.id && nodeMap[e.to]);

    if (svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS') {
      const pumped = Math.max(0, Number(node.pumpRps || 0) * loadMult);
      _dvDistributeFallbackFlow(node, outEdges, nodeMap, specsByNode, pumped, inFlow);
      continue;
    }

    if (node.regionFailed && !specs.isGlobalEffective) continue;

    let arriving = inFlow[node.id];
    if (arriving <= 0 || outEdges.length === 0) continue;

    const hitRate =
      svc.behavior === 'EDGE_CACHE' || svc.behavior === 'MEM_CACHE'
        ? Math.max(0, Math.min(0.98, Number(node.hitRate ?? node.baseHitRate ?? svc.defaultHitRate ?? 0)))
        : 0;
    const passThrough =
      svc.behavior === 'EDGE_CACHE' || svc.behavior === 'MEM_CACHE'
        ? Math.max(0.02, 1 - hitRate)
        : 1.0;

    _dvDistributeFallbackFlow(node, outEdges, nodeMap, specsByNode, arriving * passThrough, inFlow);
  }
}

function _dvResolveSourcePayloadKb(node, specs) {
  const cfgKb = Number(node.config?.payloadKb);
  if (Number.isFinite(cfgKb) && cfgKb > 0) return cfgKb;
  const specKb = Number(specs?.payloadKb);
  if (Number.isFinite(specKb) && specKb > 0) return specKb;
  return 18;
}

function _dvResolveLifecyclePricing(node) {
  const profile = DV_STATEFUL_STORAGE_PROFILES[node.serviceId];
  if (!profile) {
    return {
      isStorageSink: false,
      compressionRatio: 1.0,
      lifecycleTier: null,
      policy: null,
      usdPerTbMonth: 0,
      formatLabel: 'Transient',
    };
  }

  const cfg = node.config || {};
  const explicitTierRaw = cfg.lifecycleTier || null;
  const storageClassRaw = cfg.storageClass || null;

  let resolvedPolicyId = null;
  if (explicitTierRaw && DV_LIFECYCLE_ALIASES[explicitTierRaw]) {
    resolvedPolicyId = DV_LIFECYCLE_ALIASES[explicitTierRaw];
  } else if (
    storageClassRaw &&
    DV_LIFECYCLE_ALIASES[storageClassRaw] &&
    (profile.defaultLifecycleTier !== null || storageClassRaw !== 'active')
  ) {
    resolvedPolicyId = DV_LIFECYCLE_ALIASES[storageClassRaw];
  } else if (profile.defaultLifecycleTier) {
    resolvedPolicyId = profile.defaultLifecycleTier;
  }

  if (resolvedPolicyId && STORAGE_LIFECYCLE_POLICIES[resolvedPolicyId]) {
    const pol = STORAGE_LIFECYCLE_POLICIES[resolvedPolicyId];
    return {
      isStorageSink: true,
      compressionRatio: Number(cfg.compressionRatio ?? profile.compressionRatio),
      lifecycleTier: pol.id,
      policy: pol,
      usdPerTbMonth: pol.usdPerTbMonth,
      formatLabel: profile.formatLabel,
    };
  }

  let ssdUsdPerTb = profile.defaultUsdPerTb;
  if (node.serviceId === 'cloud-sql' && cfg.haMode === 'REGIONAL') {
    ssdUsdPerTb *= 2.0;
  } else if (node.serviceId === 'cloud-spanner' && (cfg.spannerTopology || 'multi-region') !== 'regional') {
    ssdUsdPerTb = 500.0;
  }

  return {
    isStorageSink: true,
    compressionRatio: Number(cfg.compressionRatio ?? profile.compressionRatio),
    lifecycleTier: 'managed-ssd',
    policy: null,
    usdPerTbMonth: ssdUsdPerTb,
    formatLabel: profile.formatLabel,
  };
}

function _dvComputeBigQueryMetrics(node, ingestMbPerSec, inflowRps, gbPerHour) {
  const units = Math.max(1, Number(node.currentUnits ?? node.minUnits ?? 1));
  const isEnterprise = node.skuId === 'bq-enterprise-200';
  const slotsPerUnit = isEnterprise ? 200 : 100;
  const bqSlotsProvisioned = Math.max(100, Math.round(slotsPerUnit * units));

  if (ingestMbPerSec <= 0 && inflowRps <= 0) {
    return {
      bqSlotsRequired: 0,
      bqSlotsProvisioned,
      bqSlotUtilizationPct: 0,
      bqSlotSaturated: false,
      bytesScannedGbPerHour: 0,
      slotCapMbPerSec: bqSlotsProvisioned / 11.2,
    };
  }

  const queryScanMult = Math.max(0, Number(node.config?.queryScanMultiplier ?? 3.2));
  const bytesScannedGbPerHour = gbPerHour * (0.28 + queryScanMult);
  const rawSlots =
    ingestMbPerSec * 3.2 +
    inflowRps / 90 +
    bytesScannedGbPerHour * 0.42;
  const bqSlotsRequired = Math.max(1, Math.ceil(rawSlots));
  const bqSlotUtilizationPct = Number(((bqSlotsRequired / bqSlotsProvisioned) * 100).toFixed(1));

  const payloadKb = inflowRps > 0 ? (ingestMbPerSec * 1024) / inflowRps : 18;
  const slotsPerMbSec =
    3.2 +
    1024 / Math.max(0.5, payloadKb) / 90 +
    (3600 / 1024) * (0.28 + queryScanMult) * 0.42;
  const slotCapMbPerSec = bqSlotsProvisioned / Math.max(0.5, slotsPerMbSec);

  return {
    bqSlotsRequired,
    bqSlotsProvisioned,
    bqSlotUtilizationPct,
    bqSlotSaturated: bqSlotUtilizationPct > 100,
    bytesScannedGbPerHour: Number(bytesScannedGbPerHour.toFixed(2)),
    slotCapMbPerSec,
  };
}

function _dvComputeOwnNodeCapMbPerSec(node, specs, payloadKb, bqSlotCapMbPerSec = null) {
  if (node.regionFailed && !specs.isGlobalEffective) return 0;
  if (node.serviceId === 'bigquery' && Number.isFinite(bqSlotCapMbPerSec)) {
    return bqSlotCapMbPerSec;
  }

  const activeUnits = Math.max(0.35, Number(node.currentUnits ?? 1));
  const faultDiv = Math.max(1, Number(node.faultSlowdown ?? 1));
  const rpsCap = (activeUnits * specs.capacityPerUnitRps) / faultDiv;
  const rpsCapMbPerSec = (rpsCap * Math.max(0.25, payloadKb)) / 1024;

  if (!DV_STREAMING_SERVICES.has(node.serviceId)) {
    return rpsCapMbPerSec;
  }

  const skuId = specs.sku?.id || node.skuId;
  let perUnitByteCap = DV_WORKER_SKU_MBPS[skuId];
  if (!perUnitByteCap) {
    perUnitByteCap =
      node.serviceId === 'pubsub'
        ? 400
        : node.serviceId === 'cloud-tasks' || node.serviceId === 'eventarc'
          ? 180
          : 85;
  }
  if (node.serviceId === 'dataproc') {
    perUnitByteCap *= 0.88;
  }

  const byteCapMbPerSec = (activeUnits * perUnitByteCap) / faultDiv;
  return Math.min(rpsCapMbPerSec, byteCapMbPerSec);
}

function _dvBuildBottleneckHint(totals, laggingNodes, saturatedBqNodes, storageNodes) {
  if (totals.totalIngestMbPerSec <= 0 && storageNodes.length === 0) {
    return 'Connect traffic sources and storage sinks to analyze live bandwidth, 30-day retention, and streaming lag.';
  }

  if (laggingNodes.length > 0) {
    const worst = [...laggingNodes].sort(
      (a, b) => b.dataMetrics.consumerLagSec - a.dataMetrics.consumerLagSec
    )[0];
    const m = worst.dataMetrics;
    return `Streaming lag on ${worst.label}: ${m.consumerLagSec.toFixed(1)}s RPO (${formatStorageTbCompact(m.backlogMb / (1024 * 1024)).replace('/mo', '')} backlog) — Scale workers or upgrade SKU to drain ${formatBandwidthCompact(m.ingestMbPerSec)}.`;
  }

  if (saturatedBqNodes.length > 0) {
    const worstBq = [...saturatedBqNodes].sort(
      (a, b) => b.dataMetrics.bqSlotUtilizationPct - a.dataMetrics.bqSlotUtilizationPct
    )[0];
    const m = worstBq.dataMetrics;
    return `BigQuery slot saturation on ${worstBq.label}: ${m.bqSlotsRequired} / ${m.bqSlotsProvisioned} slots (${Math.round(m.bqSlotUtilizationPct)}%) — Upgrade to Enterprise 200-slot units or reduce query fan-out.`;
  }

  const hotObjectSinks = storageNodes.filter(
    (n) =>
      (n.serviceId === 'cloud-storage' || n.serviceId === 'bigquery') &&
      n.dataMetrics.lifecycleTier === 'hot-standard' &&
      n.dataMetrics.tbPerMonth >= 8
  );
  if (hotObjectSinks.length > 0) {
    return `Data pipelines healthy (${formatBandwidthCompact(totals.totalIngestMbPerSec)}) · ${formatStorageTbCompact(totals.totalStorageTbPerMonth)} retained on Hot Standard — Switch GCS/BQ to Autoclass or Coldline to cut storage cost up to 80%.`;
  }

  return `Data pipelines healthy · ${formatBandwidthCompact(totals.totalIngestMbPerSec)} ingest, ${formatStorageTbCompact(totals.totalStorageTbPerMonth)} retained, max lag ${totals.maxConsumerLagSec.toFixed(1)}s RPO.`;
}

/**
 * Evaluates real-time wire bandwidth (MB/s & GB/hr), 30-day compressed storage growth (TB/mo),
 * GCS/BigQuery lifecycle tier costs, BigQuery slot saturation, and streaming consumer lag (RPO).
 */
export function evaluateDataVolumeAndLag(arch) {
  if (!arch || !Array.isArray(arch.nodes)) {
    const empty = {
      totalIngestMbPerSec: 0,
      totalGbPerHour: 0,
      totalStorageTbPerMonth: 0,
      totalStorageMonthlyUsd: 0,
      maxConsumerLagSec: 0,
      laggingPipelinesCount: 0,
      totalBqSlotsUsed: 0,
      nodeSummaries: [],
      bottleneckPipelineHint:
        'Connect traffic sources and storage sinks to analyze live bandwidth, 30-day retention, and streaming lag.',
    };
    if (arch && typeof arch === 'object') arch.dataTelemetry = empty;
    return empty;
  }

  const { ordered, nodeMap } = _dvComputeTopologicalOrder(arch);
  const specsByNode = {};
  for (const n of arch.nodes) {
    specsByNode[n.id] = resolveNodeSkuSpecs(n);
  }

  _dvEnsureEdgeFlowsPopulated(arch, ordered, nodeMap, specsByNode);

  const chaosData = evaluateActiveChaosEffects(arch);
  const payloadChaosMult = chaosData.payloadKbMult || 1.0;
  const drainChaosMult = chaosData.replicationDrainMult || 1.0;

  // Determine default graph source payloadKb in case an isolated subgraph has no explicit source
  let defaultGraphPayloadKb = 18 * payloadChaosMult;
  for (const n of ordered) {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    if (b === 'SOURCE_CLEAN' || b === 'SOURCE_DDOS') {
      defaultGraphPayloadKb = _dvResolveSourcePayloadKb(n, specsByNode[n.id]) * payloadChaosMult;
      break;
    }
  }

  const incomingEdgesByNode = Object.fromEntries(arch.nodes.map((n) => [n.id, []]));
  const outgoingEdgesByNode = Object.fromEntries(arch.nodes.map((n) => [n.id, []]));
  for (const e of arch.edges) {
    if (incomingEdgesByNode[e.to]) incomingEdgesByNode[e.to].push(e);
    if (outgoingEdgesByNode[e.from]) outgoingEdgesByNode[e.from].push(e);
  }

  // Pass 1 (Topological Forward): Propagate payloadKb and compute edge.mbPerSec & edge.gbPerHour
  const resolvedPayloadByNode = {};
  for (const node of ordered) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const specs = specsByNode[node.id];
    const inEdges = incomingEdgesByNode[node.id] || [];
    const outEdges = outgoingEdgesByNode[node.id] || [];

    let inPayloadKb = defaultGraphPayloadKb;
    if (svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS') {
      inPayloadKb = _dvResolveSourcePayloadKb(node, specs) * payloadChaosMult;
    } else if (inEdges.length > 0) {
      let weightedKbSum = 0;
      let flowSum = 0;
      let simpleKbSum = 0;
      let resolvedEdgeCount = 0;
      for (const e of inEdges) {
        const edgeKb = Number.isFinite(e.payloadKb)
          ? e.payloadKb
          : (resolvedPayloadByNode[e.from] ?? defaultGraphPayloadKb);
        const f = Math.max(0, Number(e.flowRps || 0));
        weightedKbSum += f * edgeKb;
        flowSum += f;
        simpleKbSum += edgeKb;
        resolvedEdgeCount += 1;
      }
      if (flowSum > 0) {
        inPayloadKb = weightedKbSum / flowSum;
      } else if (resolvedEdgeCount > 0) {
        inPayloadKb = simpleKbSum / resolvedEdgeCount;
      }
    } else if (Number(node.config?.payloadKb) > 0) {
      inPayloadKb = Number(node.config.payloadKb) * payloadChaosMult;
    }

    let outPayloadKb = inPayloadKb;
    if (Number(node.config?.outputPayloadKb) > 0) {
      outPayloadKb = Number(node.config.outputPayloadKb) * payloadChaosMult;
    } else if (Number(node.config?.payloadTransformRatio) > 0) {
      outPayloadKb = inPayloadKb * Number(node.config.payloadTransformRatio);
    }

    resolvedPayloadByNode[node.id] = inPayloadKb;

    for (const e of outEdges) {
      const flowRps = Math.max(0, Number(e.flowRps || 0));
      e.payloadKb = outPayloadKb;
      e.mbPerSec = (flowRps * outPayloadKb) / 1024;
      e.gbPerHour = (e.mbPerSec * 3600) / 1024;
    }
  }

  // Handle any back-edges whose target appeared earlier in topological sort
  for (const e of arch.edges) {
    if (!Number.isFinite(e.payloadKb)) {
      const srcKb = resolvedPayloadByNode[e.from] ?? defaultGraphPayloadKb;
      const flowRps = Math.max(0, Number(e.flowRps || 0));
      e.payloadKb = srcKb;
      e.mbPerSec = (flowRps * srcKb) / 1024;
      e.gbPerHour = (e.mbPerSec * 3600) / 1024;
    }
  }

  // Intermediate per-node ingest/egress & BigQuery metrics before reverse-topological drain pass
  const nodeIngestMb = {};
  const nodeEgressMb = {};
  const nodeInflowRps = {};
  const bqMetricsByNode = {};

  for (const node of ordered) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const inEdges = incomingEdgesByNode[node.id] || [];
    const outEdges = outgoingEdgesByNode[node.id] || [];

    const edgeInMb = inEdges.reduce((s, e) => s + Math.max(0, Number(e.mbPerSec || 0)), 0);
    const edgeOutMb = outEdges.reduce((s, e) => s + Math.max(0, Number(e.mbPerSec || 0)), 0);
    const edgeInRps = inEdges.reduce((s, e) => s + Math.max(0, Number(e.flowRps || 0)), 0);

    const fallbackNodeRps =
      edgeInRps > 0
        ? edgeInRps
        : svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS'
          ? 0
          : Math.max(0, Number(node.cleanInflowRps || 0) + Number(node.ddosInflowRps || 0) + Number(node.retryInflowRps || 0));

    const payloadKb = resolvedPayloadByNode[node.id] ?? defaultGraphPayloadKb;
    const ingestMbPerSec =
      edgeInMb > 0 ? edgeInMb : (fallbackNodeRps * payloadKb) / 1024;

    nodeIngestMb[node.id] = ingestMbPerSec;
    nodeEgressMb[node.id] = edgeOutMb;
    nodeInflowRps[node.id] = fallbackNodeRps;

    if (node.serviceId === 'bigquery') {
      const gbPerHour = (ingestMbPerSec * 3600) / 1024;
      bqMetricsByNode[node.id] = _dvComputeBigQueryMetrics(
        node,
        ingestMbPerSec,
        fallbackNodeRps,
        gbPerHour
      );
    }
  }

  // Pass 2 (Reverse Topological): Compute effective drainCapacityMbPerSec propagating sink backpressure upstream
  const effectiveDrainCapByNode = {};
  for (let i = ordered.length - 1; i >= 0; i--) {
    const node = ordered[i];
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const specs = specsByNode[node.id];
    const payloadKb = resolvedPayloadByNode[node.id] ?? defaultGraphPayloadKb;
    const bqCap = bqMetricsByNode[node.id]?.slotCapMbPerSec ?? null;
    const rawOwnCapMb = _dvComputeOwnNodeCapMbPerSec(node, specs, payloadKb, bqCap);
    const ownCapMb = DV_STREAMING_SERVICES.has(node.serviceId)
      ? rawOwnCapMb * drainChaosMult
      : rawOwnCapMb;

    const outEdges = outgoingEdgesByNode[node.id] || [];
    if (outEdges.length === 0 || svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS') {
      effectiveDrainCapByNode[node.id] = ownCapMb;
      continue;
    }

    const isCache = svc.behavior === 'EDGE_CACHE' || svc.behavior === 'MEM_CACHE';
    const hitRate = isCache
      ? Math.max(0, Math.min(0.98, Number(node.hitRate ?? node.baseHitRate ?? svc.defaultHitRate ?? 0)))
      : 0;
    const passThrough = isCache ? Math.max(0.02, 1 - hitRate) : 1.0;

    let downstreamCeilingMb = Infinity;

    // Group downstream edges by category to mirror load-balanced parallel consumers vs fan-out sinks
    const byCategory = {};
    for (const e of outEdges) {
      const dst = nodeMap[e.to];
      if (!dst) continue;
      const cat = GCP_SERVICE_MAP[dst.serviceId]?.category || 'compute';
      if (!byCategory[cat]) byCategory[cat] = [];
      byCategory[cat].push(e);
    }

    for (const groupEdges of Object.values(byCategory)) {
      if (groupEdges.length === 1) {
        const e = groupEdges[0];
        const dstCap = effectiveDrainCapByNode[e.to] ?? Infinity;
        const structuralShare = passThrough * Math.max(0.05, Number(e.weight ?? 1));
        downstreamCeilingMb = Math.min(downstreamCeilingMb, dstCap / structuralShare);
      } else {
        const weightSum = groupEdges.reduce(
          (s, e) => s + Math.max(0.05, Number(e.weight ?? 1)),
          0
        );
        let groupCapSupported = 0;
        for (const e of groupEdges) {
          const dstCap = effectiveDrainCapByNode[e.to] ?? 0;
          groupCapSupported += dstCap;
        }
        // Combined capacity of load-balanced group divided by total fraction routed into this category
        const categoryShare = passThrough * Math.min(1.0, weightSum);
        downstreamCeilingMb = Math.min(
          downstreamCeilingMb,
          groupCapSupported / Math.max(0.05, categoryShare)
        );
      }
    }

    effectiveDrainCapByNode[node.id] = Math.min(ownCapMb, downstreamCeilingMb);
  }

  // Pass 3: Attach node.dataMetrics & assemble global rollup
  let sourceEgressMbSum = 0;
  let hasSourceNodes = false;
  let totalStorageTbPerMonth = 0;
  let totalStorageMonthlyUsd = 0;
  let maxConsumerLagSec = 0;
  let laggingPipelinesCount = 0;
  let totalBqSlotsUsed = 0;

  const laggingNodes = [];
  const saturatedBqNodes = [];
  const storageNodes = [];
  const nodeSummaries = [];

  for (const node of arch.nodes) {
    const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
    const isSource = svc.behavior === 'SOURCE_CLEAN' || svc.behavior === 'SOURCE_DDOS';
    const isCache = svc.behavior === 'MEM_CACHE' || svc.behavior === 'EDGE_CACHE';
    const isStreamingStage = DV_STREAMING_SERVICES.has(node.serviceId);

    const payloadKb = resolvedPayloadByNode[node.id] ?? defaultGraphPayloadKb;
    const ingestMbPerSec = isSource ? 0 : (nodeIngestMb[node.id] || 0);
    const egressMbPerSec = nodeEgressMb[node.id] || 0;
    const throughputRefMb = isSource ? egressMbPerSec : ingestMbPerSec;
    const gbPerHour = (throughputRefMb * 3600) / 1024;

    if (isSource) {
      hasSourceNodes = true;
      sourceEgressMbSum += egressMbPerSec;
    }

    const hitRate = isCache
      ? Math.max(0, Math.min(0.98, Number(node.hitRate ?? node.baseHitRate ?? svc.defaultHitRate ?? 0)))
      : 0;
    const cacheOffloadMbPerSec = isCache ? ingestMbPerSec * hitRate : 0;

    // Storage accumulation & lifecycle tiering
    const storageSpec = _dvResolveLifecyclePricing(node);
    let tbPerMonth = 0;
    let gbPerMonth = 0;
    let storageMonthlyUsd = 0;

    if (storageSpec.isStorageSink) {
      const writeFraction = Math.max(0, Number(node.config?.writeFraction ?? 1.0));
      const rawTbPerMonth =
        (ingestMbPerSec * DV_SECONDS_PER_MONTH * DV_DIURNAL_DUTY_FACTOR * writeFraction) /
        (1024 * 1024);
      tbPerMonth = rawTbPerMonth * storageSpec.compressionRatio;
      gbPerMonth = tbPerMonth * 1024;
      storageMonthlyUsd = tbPerMonth * storageSpec.usdPerTbMonth;

      totalStorageTbPerMonth += tbPerMonth;
      totalStorageMonthlyUsd += storageMonthlyUsd;
      storageNodes.push(node);
    }

    // BigQuery slot utilization
    const bq = bqMetricsByNode[node.id] || {
      bqSlotsRequired: 0,
      bqSlotsProvisioned: 0,
      bqSlotUtilizationPct: 0,
      bqSlotSaturated: false,
      bytesScannedGbPerHour: 0,
    };
    if (node.serviceId === 'bigquery') {
      totalBqSlotsUsed += bq.bqSlotsRequired;
      if (bq.bqSlotSaturated) saturatedBqNodes.push(node);
    }

    // Streaming / Async Broker & ETL Consumer Backlog & RPO Lag
    let drainCapacityMbPerSec = effectiveDrainCapByNode[node.id] ?? 0;
    let backlogMb = 0;
    let consumerLagSec = 0;
    let isLagging = false;

    if (isStreamingStage) {
      const baseBufferSec =
        node.serviceId === 'dataproc'
          ? 1.2
          : node.serviceId === 'dataflow'
            ? 0.45
            : 0.15;
      const liveQueueMb = (Math.max(0, Number(node.queueDepth || 0)) * payloadKb) / 1024;

      if (ingestMbPerSec <= 0.0001) {
        backlogMb = liveQueueMb;
        consumerLagSec = liveQueueMb > 0 ? liveQueueMb / Math.max(0.25, drainCapacityMbPerSec) : 0;
      } else if (ingestMbPerSec > drainCapacityMbPerSec) {
        const deficitMbPerSec = ingestMbPerSec - drainCapacityMbPerSec;
        backlogMb =
          liveQueueMb +
          deficitMbPerSec * DV_BACKLOG_WINDOW_SEC +
          ingestMbPerSec * baseBufferSec;
        consumerLagSec = backlogMb / Math.max(0.15, drainCapacityMbPerSec);
      } else {
        const util = ingestMbPerSec / Math.max(0.01, drainCapacityMbPerSec);
        const queueingFactor =
          util > 0.82
            ? baseBufferSec + ((util - 0.82) / 0.18) * 3.2
            : baseBufferSec * (1 + 0.85 * util * util);
        consumerLagSec = queueingFactor + liveQueueMb / Math.max(0.25, drainCapacityMbPerSec);
        backlogMb = ingestMbPerSec * consumerLagSec;
      }

      isLagging = consumerLagSec > DV_LAG_THRESHOLD_SEC;
      if (consumerLagSec > maxConsumerLagSec) {
        maxConsumerLagSec = consumerLagSec;
      }
      if (isLagging) {
        laggingPipelinesCount += 1;
        laggingNodes.push(node);
      }
    }

    const metrics = {
      payloadKb: Number(payloadKb.toFixed(2)),
      ingestMbPerSec: Number(ingestMbPerSec.toFixed(4)),
      egressMbPerSec: Number(egressMbPerSec.toFixed(4)),
      gbPerHour: Number(gbPerHour.toFixed(3)),
      cacheOffloadMbPerSec: Number(cacheOffloadMbPerSec.toFixed(4)),
      isStorageSink: storageSpec.isStorageSink,
      compressionRatio: storageSpec.compressionRatio,
      diurnalDutyFactor: DV_DIURNAL_DUTY_FACTOR,
      lifecycleTier: storageSpec.lifecycleTier,
      usdPerTbMonth: storageSpec.usdPerTbMonth,
      tbPerMonth: Number(tbPerMonth.toFixed(4)),
      gbPerMonth: Number(gbPerMonth.toFixed(2)),
      storageMonthlyUsd: Number(storageMonthlyUsd.toFixed(2)),
      bqSlotsRequired: bq.bqSlotsRequired,
      bqSlotsProvisioned: bq.bqSlotsProvisioned,
      bqSlotUtilizationPct: bq.bqSlotUtilizationPct,
      bqSlotSaturated: bq.bqSlotSaturated,
      bytesScannedGbPerHour: bq.bytesScannedGbPerHour,
      isStreamingStage,
      drainCapacityMbPerSec: Number(drainCapacityMbPerSec.toFixed(4)),
      backlogMb: Number(backlogMb.toFixed(2)),
      consumerLagSec: Number(consumerLagSec.toFixed(2)),
      isLagging,
    };

    node.dataMetrics = metrics;

    nodeSummaries.push({
      id: node.id,
      label: node.label,
      serviceId: node.serviceId,
      role: isSource
        ? 'source'
        : storageSpec.isStorageSink
          ? 'storage'
          : isStreamingStage
            ? 'streaming'
            : isCache
              ? 'cache'
              : 'compute',
      ...metrics,
    });
  }

  let totalIngestMbPerSec = sourceEgressMbSum;
  if (!hasSourceNodes && arch.nodes.length > 0) {
    totalIngestMbPerSec = arch.nodes
      .filter((n) => (incomingEdgesByNode[n.id] || []).length === 0)
      .reduce((s, n) => s + (n.dataMetrics.egressMbPerSec || n.dataMetrics.ingestMbPerSec || 0), 0);
    if (totalIngestMbPerSec === 0) {
      totalIngestMbPerSec = Math.max(0, ...arch.nodes.map((n) => n.dataMetrics.ingestMbPerSec));
    }
  }

  const totalGbPerHour = (totalIngestMbPerSec * 3600) / 1024;

  const totals = {
    totalIngestMbPerSec: Number(totalIngestMbPerSec.toFixed(3)),
    totalGbPerHour: Number(totalGbPerHour.toFixed(2)),
    totalStorageTbPerMonth: Number(totalStorageTbPerMonth.toFixed(4)),
    totalStorageMonthlyUsd: Number(totalStorageMonthlyUsd.toFixed(2)),
    maxConsumerLagSec: Number(maxConsumerLagSec.toFixed(2)),
    laggingPipelinesCount,
    totalBqSlotsUsed,
  };

  const result = {
    ...totals,
    nodeSummaries,
    bottleneckPipelineHint: _dvBuildBottleneckHint(
      totals,
      laggingNodes,
      saturatedBqNodes,
      storageNodes
    ),
  };

  arch.dataTelemetry = result;
  return result;
}

/**
 * Formats bandwidth (`mbPerSec`) into compact human-readable rate (`14.2 MB/s`, `1.4 GB/s`).
 */
export function formatBandwidthCompact(mbPerSec) {
  if (!Number.isFinite(mbPerSec) || mbPerSec <= 0) return '0 MB/s';
  if (mbPerSec >= 1024) {
    const gbPerSec = mbPerSec / 1024;
    return `${gbPerSec < 100 ? gbPerSec.toFixed(1) : Math.round(gbPerSec)} GB/s`;
  }
  if (mbPerSec < 0.1) {
    const kbPerSec = mbPerSec * 1024;
    if (kbPerSec < 0.1) return '0 MB/s';
    return `${kbPerSec < 100 ? kbPerSec.toFixed(1) : Math.round(kbPerSec)} KB/s`;
  }
  return `${mbPerSec < 100 ? mbPerSec.toFixed(1) : Math.round(mbPerSec)} MB/s`;
}

/**
 * Formats 30-day retained storage (`tb`) into compact human-readable monthly growth (`420 GB/mo`, `18.4 TB/mo`).
 */
export function formatStorageTbCompact(tb) {
  if (!Number.isFinite(tb) || tb <= 0) return '0 GB/mo';
  if (tb >= 1024) {
    const pb = tb / 1024;
    return `${pb < 100 ? pb.toFixed(1) : Math.round(pb)} PB/mo`;
  }
  if (tb >= 1) {
    return `${tb < 100 ? tb.toFixed(1) : Math.round(tb)} TB/mo`;
  }
  const gb = tb * 1024;
  if (gb >= 1) {
    return `${gb < 100 ? gb.toFixed(1) : Math.round(gb)} GB/mo`;
  }
  const mb = gb * 1024;
  if (mb < 0.1) return '0 GB/mo';
  return `${mb < 100 ? mb.toFixed(1) : Math.round(mb)} MB/mo`;
}
