/**
 * Cascade Reactor (GCP Edition) — Interactive Chaos Engineering & Fault Injection Engine
 *
 * Inspired by visual chaos simulators and Google Cloud Fault Injection Testing (FIT),
 * with deep GCP SKU physics awareness:
 *  - Cloud SQL Zonal crash vs. Regional HA standby promotion vs. Multi-Region Spanner Paxos quorum
 *  - Connection Pool Exhaustion vs. Managed PgBouncer / Cloud SQL Auth Proxy multiplexing
 *  - Spot VM Preemption Wave vs. On-Demand / Committed Use Discount (CUD) immunity
 *  - Payload Bloat cascading into wire MB/s, GCS/BigQuery TB/mo growth, and Dataflow consumer lag
 *  - Vertex AI PayGo 429 & Token Context Bomb vs. Provisioned Throughput (GSUs) & Semantic Cache
 */

import { GCP_SERVICE_MAP, resolveNodeSkuSpecs } from './gcp-catalog.js';

export const CHAOS_CATEGORIES = [
  { id: 'network', label: 'Network & Links', color: '#1a73e8' },
  { id: 'infra', label: 'Infrastructure & Compute', color: '#e37400' },
  { id: 'traffic', label: 'Traffic & Ingress', color: '#f29900' },
  { id: 'data', label: 'Data Layer & Cache', color: '#1e8e3e' },
  { id: 'app', label: 'Application Runtime', color: '#1967d2' },
  { id: 'dependency', label: 'GCP, AI & Dependencies', color: '#d93025' },
];

export const CHAOS_ITEMS = [
  // 1. NETWORK (4)
  {
    id: 'latency-injection',
    name: 'Latency Injection',
    shortTag: '+380ms FIT Delay',
    category: 'network',
    targetKind: 'edge',
    glyph: 'clock',
    summary: 'Injects +380 ms L7/wire RTT delay (GCP Fault Injection Testing HTTP delay).',
    gcpMitigation: 'Increase client timeout budget or enable Circuit Breaker + multi-region Global XLB.',
  },
  {
    id: 'network-partition',
    name: 'Network Partition',
    shortTag: 'Link Severed',
    category: 'network',
    targetKind: 'edge',
    glyph: 'cut',
    summary: 'Completely severs target VPC connector wire or Interconnect path (0 RPS across link).',
    gcpMitigation: 'Add a secondary GCP region backend behind Global Anycast XLB for instant rerouting.',
  },
  {
    id: 'packet-loss',
    name: 'Packet Loss (18%)',
    shortTag: '18% Pkt Loss',
    category: 'network',
    targetKind: 'edge',
    glyph: 'drop',
    summary: 'Randomly drops 18% of packets on wire, triggering TCP retransmits and retry storms.',
    gcpMitigation: 'Enable Decorrelated Jitter Retry Budget and route over Google Cloud Premium Tier.',
  },
  {
    id: 'bandwidth-throttle',
    name: 'Bandwidth Throttle',
    shortTag: '5 MB/s Cap',
    category: 'network',
    targetKind: 'edge',
    glyph: 'gauge',
    summary: 'Caps wire throughput to 5 MB/s, choking large responses and saturating egress.',
    gcpMitigation: 'Offload static payloads to Cloud CDN or scale Cloud Interconnect / Cloud NAT.',
  },

  // 2. INFRASTRUCTURE (4)
  {
    id: 'node-failure',
    name: 'Node / Zone Failure',
    shortTag: 'Zone Crash',
    category: 'infra',
    targetKind: 'node',
    glyph: 'flame',
    summary: 'Crashes a single zone/instance — takes down single-VM services, degrades multi-zone MIGs.',
    gcpMitigation: 'Deploy across multiple zones with Regional MIG / Regional GKE and min_instances >= 2.',
  },
  {
    id: 'disk-full',
    name: 'Disk Full (ENOSPC)',
    shortTag: 'Disk 100% Full',
    category: 'infra',
    targetKind: 'node',
    glyph: 'disk',
    summary: 'Persistent Disk / Hyperdisk hits 100% capacity; WAL flushes and local writes fail.',
    gcpMitigation: 'Enable Cloud SQL Automatic Storage Increase and stream object writes to Cloud Storage.',
  },
  {
    id: 'cpu-spike',
    name: 'CPU Spike',
    shortTag: 'CPU 100% Throttle',
    category: 'infra',
    targetKind: 'node',
    glyph: 'cpu',
    summary: 'Pins vCPUs at 100%; shared-core e2 VMs throttle severely under noisy-neighbor contention.',
    gcpMitigation: 'Upgrade shared-core e2 instances to dedicated c3-standard / n2-standard VMs.',
  },
  {
    id: 'memory-pressure',
    name: 'Memory Pressure',
    shortTag: 'OOM Thrash',
    category: 'infra',
    targetKind: 'node',
    glyph: 'mem',
    summary: 'High container RSS triggers Linux OOMKills, GC pauses, and cold-restart thrashing.',
    gcpMitigation: 'Select a higher-memory SKU (4 GiB+ Cloud Run / n2-standard-8) and enable CoDel Shedding.',
  },

  // 3. TRAFFIC (4)
  {
    id: 'request-spike',
    name: 'Request Spike (2.8×)',
    shortTag: '2.8× Surge',
    category: 'traffic',
    targetKind: 'source',
    glyph: 'spike',
    summary: 'Sudden 2.8× viral traffic surge slamming cold serverless containers and DB pools.',
    gcpMitigation: 'Pre-warm Cloud Run (min_instances >= 2), add Cloud CDN, and enable CoDel Load Shedding.',
  },
  {
    id: 'payload-bloat',
    name: 'Payload Bloat (10×)',
    shortTag: '10× Payload',
    category: 'traffic',
    targetKind: 'source',
    glyph: 'bloat',
    summary: 'Request/response bodies swell 10×, spiking wire MB/s, egress cost, and TB/mo storage.',
    gcpMitigation: 'Enable Cloud CDN compression, upload direct to GCS signed URLs, and use GCS Autoclass.',
  },
  {
    id: 'slow-clients',
    name: 'Slow Clients',
    shortTag: 'Slowloris Hold',
    category: 'traffic',
    targetKind: 'node',
    glyph: 'hourglass',
    summary: 'Clients hold sockets open 6× longer, exhausting concurrency slots on unbuffered backends.',
    gcpMitigation: 'Terminate traffic at Global External Application LB (GFE proxy buffers slow clients).',
  },
  {
    id: 'thundering-herd',
    name: 'Thundering Herd',
    shortTag: 'Sync Retries',
    category: 'traffic',
    targetKind: 'global',
    glyph: 'herd',
    summary: 'All clients retry failed requests simultaneously without jitter, locking up recovery.',
    gcpMitigation: 'Enable Decorrelated Jitter Retry Budget and Singleflight Request Coalescing.',
  },

  // 4. DATA LAYER (4)
  {
    id: 'database-crash',
    name: 'Database Crash',
    shortTag: 'DB Primary Down',
    category: 'data',
    targetKind: 'db',
    glyph: 'dbcrash',
    summary: 'Primary DB crashes — total outage on Zonal SQL, automatic standby failover on Regional HA.',
    gcpMitigation: 'Configure Cloud SQL / AlloyDB as Regional HA (Multi-Zone) or use Multi-Region Spanner.',
  },
  {
    id: 'replication-lag',
    name: 'Replication Lag',
    shortTag: 'Replica Lagging',
    category: 'data',
    targetKind: 'data',
    glyph: 'lag',
    summary: 'Read replicas and Pub/Sub → Dataflow streaming consumers fall behind write WAL.',
    gcpMitigation: 'Scale Dataflow workers / c3-standard SKU and provision dedicated Cloud SQL Read Replicas.',
  },
  {
    id: 'cache-stampede',
    name: 'Cache Stampede',
    shortTag: 'Cache Cold 3%',
    category: 'data',
    targetKind: 'cache',
    glyph: 'stampede',
    summary: 'Memorystore / Cloud CDN keys expire together; 97% of traffic slams downstream databases.',
    gcpMitigation: 'Enable Singleflight Request Coalescing on Memorystore Redis and Cloud CDN.',
  },
  {
    id: 'connection-pool-exhaustion',
    name: 'Connection Pool Exhaustion',
    shortTag: 'Max Conns Locked',
    category: 'data',
    targetKind: 'db',
    glyph: 'pool',
    summary: 'Serverless burst saturates PostgreSQL/MySQL max_connections unless PgBouncer is active.',
    gcpMitigation: 'Enable Managed PgBouncer / Cloud SQL Auth Proxy pooling in the DB inspector.',
  },

  // 5. APPLICATION (4)
  {
    id: 'memory-leak',
    name: 'Memory Leak',
    shortTag: 'Heap Leak Loop',
    category: 'app',
    targetKind: 'compute',
    glyph: 'leak',
    summary: 'Gradual heap growth degrades latency over time until periodic OOM crash-loop restarts.',
    gcpMitigation: 'Enable CoDel Load Shedding and scale stateless replicas with health-check draining.',
  },
  {
    id: 'thread-pool-exhaustion',
    name: 'Thread Pool Exhaustion',
    shortTag: 'Workers Pinned',
    category: 'app',
    targetKind: 'compute',
    glyph: 'threads',
    summary: 'Blocking downstream I/O pins 70% of worker threads and Cloud Run concurrency slots.',
    gcpMitigation: 'Decouple synchronous writes with Cloud Pub/Sub and raise Cloud Run max instances.',
  },
  {
    id: 'deadlock',
    name: 'Deadlock / Hot Lock',
    shortTag: 'Mutex Deadlock',
    category: 'app',
    targetKind: 'db',
    glyph: 'lock',
    summary: 'Distributed row-lock contention freezes 78% of concurrent write transactions.',
    gcpMitigation: 'Coalesce hot keys via Singleflight + Memorystore or shard writes in Cloud Spanner.',
  },
  {
    id: 'cascading-failure',
    name: 'Cascading Failure',
    shortTag: 'Cascade Storm',
    category: 'app',
    targetKind: 'compute',
    glyph: 'cascade',
    summary: 'Downstream latency triggers upstream timeouts and multi-hop retry amplification.',
    gcpMitigation: 'Enable Circuit Breakers and Decorrelated Jitter Retry Budgets across service hops.',
  },

  // 6. GCP, AI & DEPENDENCY (4)
  {
    id: 'third-party-timeout',
    name: 'Third-Party Timeout',
    shortTag: '3rd-Party 2.5s',
    category: 'dependency',
    targetKind: 'dependency',
    glyph: 'ext',
    summary: 'External payment/webhook API stalls for 2.5s, blocking synchronous callers.',
    gcpMitigation: 'Wrap 3rd-Party API nodes in a Circuit Breaker or decouple via Cloud Tasks / Pub/Sub.',
  },
  {
    id: 'spot-preemption',
    name: 'Spot VM Preemption Wave',
    shortTag: 'Spot Reclaimed',
    category: 'dependency',
    targetKind: 'compute',
    glyph: 'spot',
    summary: 'GCP reclaims 72% of Spot VMs/GKE Spot nodes during regional capacity crunch.',
    gcpMitigation: 'Switch latency-critical tiers from Spot VMs to On-Demand or 1-Yr / 3-Yr CUD.',
  },
  {
    id: 'vertex-quota-429',
    name: 'Vertex AI 429 & Token Bomb',
    shortTag: 'AI 429 + 4× Tok',
    category: 'dependency',
    targetKind: 'ai',
    glyph: 'ai429',
    summary: 'Runaway agent prompts bloat context 4× and hit Vertex PayGo 429 RPM throttling.',
    gcpMitigation: 'Reserve Provisioned Throughput (GSUs) and front Vertex AI with Memorystore Semantic Cache.',
  },
  {
    id: 'kms-key-revocation',
    name: 'Cloud KMS Key Revoked',
    shortTag: 'KMS 403 Deny',
    category: 'dependency',
    targetKind: 'security',
    glyph: 'kms',
    summary: 'Disabled CMEK key or broken IAM Workload Identity blocks 75% of encrypted DB reads.',
    gcpMitigation: 'Configure Cloud KMS 90-day auto-rotation and harden VPC-SC + CMEK bindings.',
  },
];

export const CHAOS_ITEM_MAP = Object.fromEntries(CHAOS_ITEMS.map((c) => [c.id, c]));

const CH_DB_SERVICES = new Set([
  'cloud-sql',
  'alloydb',
  'cloud-spanner',
  'firestore',
  'bigtable',
  'bigquery',
]);

const CH_STORAGE_SERVICES = new Set([
  'cloud-storage',
  'bigquery',
  'cloud-sql',
  'alloydb',
  'bigtable',
  'firestore',
]);

const CH_STREAM_SERVICES = new Set(['pubsub', 'dataflow', 'dataproc', 'cloud-tasks', 'eventarc']);

export function ensureChaosState(arch) {
  if (!arch) return [];
  if (!Array.isArray(arch.activeChaos)) {
    arch.activeChaos = [];
  }
  return arch.activeChaos;
}

export function searchChaosCatalog(query = '', categoryFilter = 'all') {
  const q = String(query || '').trim().toLowerCase();
  return CHAOS_ITEMS.filter((item) => {
    if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.shortTag.toLowerCase().includes(q) ||
      item.summary.toLowerCase().includes(q) ||
      item.gcpMitigation.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q)
    );
  });
}

/**
 * Picks the most appropriate target node or wire on `arch` when a user clicks 1-click "Inject"
 * (or validates an explicit drag-and-drop node/edge target).
 */
export function resolveChaosTarget(arch, chaosId, explicitTarget = null) {
  const meta = CHAOS_ITEM_MAP[chaosId];
  if (!meta || !arch) return { targetType: 'global', targetId: null, targetLabel: 'Global Topology' };

  const nodes = arch.nodes || [];
  const edges = arch.edges || [];

  // 1. Explicit drag-and-drop onto a specific node or edge
  if (explicitTarget && explicitTarget.targetId) {
    if (explicitTarget.targetType === 'edge') {
      const e = edges.find((x) => x.id === explicitTarget.targetId);
      if (e) {
        const src = nodes.find((n) => n.id === e.from);
        const dst = nodes.find((n) => n.id === e.to);
        return {
          targetType: 'edge',
          targetId: e.id,
          targetLabel: src && dst ? `${src.label} → ${dst.label}` : e.id,
        };
      }
    } else if (explicitTarget.targetType === 'node') {
      const n = nodes.find((x) => x.id === explicitTarget.targetId);
      if (n) {
        if (meta.targetKind === 'edge') {
          const inEdge = edges.find((e) => e.to === n.id) || edges.find((e) => e.from === n.id);
          if (inEdge) {
            const src = nodes.find((x) => x.id === inEdge.from);
            const dst = nodes.find((x) => x.id === inEdge.to);
            return {
              targetType: 'edge',
              targetId: inEdge.id,
              targetLabel: src && dst ? `${src.label} → ${dst.label}` : inEdge.id,
            };
          }
        }
        return { targetType: 'node', targetId: n.id, targetLabel: n.label };
      }
    }
  }

  // 2. Smart automatic target resolution by fault domain
  if (meta.targetKind === 'global') {
    return { targetType: 'global', targetId: null, targetLabel: 'All Client Paths' };
  }

  if (meta.targetKind === 'edge') {
    if (edges.length === 0) {
      return { targetType: 'global', targetId: null, targetLabel: 'All Network Links' };
    }
    // Prefer an internal service-to-service or backend wire with visible span
    const ranked = [...edges].sort((a, b) => {
      const srcA = nodes.find((n) => n.id === a.from);
      const srcB = nodes.find((n) => n.id === b.from);
      const dstA = nodes.find((n) => n.id === a.to);
      const dstB = nodes.find((n) => n.id === b.to);
      const internalA = GCP_SERVICE_MAP[srcA?.serviceId]?.category !== 'sources' ? 3.5 : 1.0;
      const internalB = GCP_SERVICE_MAP[srcB?.serviceId]?.category !== 'sources' ? 3.5 : 1.0;
      const scoreA =
        (a.flowRps || 1) * internalA * (CH_DB_SERVICES.has(dstA?.serviceId) ? 1.8 : 1.0);
      const scoreB =
        (b.flowRps || 1) * internalB * (CH_DB_SERVICES.has(dstB?.serviceId) ? 1.8 : 1.0);
      return scoreB - scoreA;
    });
    const chosen = ranked[0];
    const src = nodes.find((n) => n.id === chosen.from);
    const dst = nodes.find((n) => n.id === chosen.to);
    return {
      targetType: 'edge',
      targetId: chosen.id,
      targetLabel: src && dst ? `${src.label} → ${dst.label}` : chosen.id,
    };
  }

  const nonSources = nodes.filter((n) => {
    const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
    return b !== 'SOURCE_CLEAN' && b !== 'SOURCE_DDOS';
  });

  let candidate = null;
  if (meta.targetKind === 'source') {
    candidate =
      nodes.find((n) => GCP_SERVICE_MAP[n.serviceId]?.behavior === 'SOURCE_CLEAN') || nodes[0];
  } else if (meta.targetKind === 'db') {
    candidate =
      nonSources.find((n) => n.serviceId === 'cloud-sql' || n.serviceId === 'alloydb') ||
      nonSources.find((n) => CH_DB_SERVICES.has(n.serviceId)) ||
      nonSources[nonSources.length - 1];
  } else if (meta.targetKind === 'cache') {
    candidate =
      nonSources.find((n) => {
        const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
        return b === 'MEM_CACHE' || b === 'EDGE_CACHE';
      }) || nonSources[0];
  } else if (meta.targetKind === 'data') {
    candidate =
      nonSources.find((n) => CH_STREAM_SERVICES.has(n.serviceId)) ||
      nonSources.find((n) => CH_DB_SERVICES.has(n.serviceId)) ||
      nonSources[nonSources.length - 1];
  } else if (meta.targetKind === 'ai') {
    candidate =
      nonSources.find((n) => GCP_SERVICE_MAP[n.serviceId]?.behavior === 'AI_ACCELERATOR') ||
      nonSources[nonSources.length - 1];
  } else if (meta.targetKind === 'dependency') {
    candidate =
      nonSources.find((n) => n.serviceId === 'external-api') ||
      nonSources[nonSources.length - 1];
  } else if (meta.targetKind === 'security') {
    candidate =
      nonSources.find((n) => CH_STORAGE_SERVICES.has(n.serviceId)) ||
      nonSources[nonSources.length - 1];
  } else if (chaosId === 'spot-preemption') {
    candidate =
      nonSources.find((n) => n.config?.provisioningModel === 'spot') ||
      nonSources.find((n) => {
        const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
        return b === 'SERVERLESS' || b === 'VM_POOL' || b === 'K8S_CLUSTER';
      }) ||
      nonSources[0];
  } else if (chaosId === 'disk-full') {
    candidate =
      nonSources.find((n) => CH_STORAGE_SERVICES.has(n.serviceId)) ||
      nonSources[nonSources.length - 1];
  } else if (chaosId === 'slow-clients') {
    candidate =
      nonSources.find((n) => {
        const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
        return b === 'EDGE_LB' || b === 'API_GATEWAY';
      }) || nonSources[0];
  } else {
    // 'compute' or general 'node'
    candidate =
      nonSources.find((n) => {
        const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
        return b === 'SERVERLESS' || b === 'K8S_CLUSTER' || b === 'VM_POOL';
      }) || nonSources[0];
  }

  if (candidate) {
    return { targetType: 'node', targetId: candidate.id, targetLabel: candidate.label };
  }
  return { targetType: 'global', targetId: null, targetLabel: 'Global Topology' };
}

export function isChaosActive(arch, chaosId) {
  const list = ensureChaosState(arch);
  return list.some((c) => c.chaosId === chaosId);
}

export function injectChaosFault(arch, chaosId, explicitTarget = null) {
  const meta = CHAOS_ITEM_MAP[chaosId];
  if (!meta || !arch) return null;
  const list = ensureChaosState(arch);

  const resolved = resolveChaosTarget(arch, chaosId, explicitTarget);
  const existingIdx = list.findIndex((c) => c.chaosId === chaosId);
  const entry = {
    chaosId,
    targetType: resolved.targetType,
    targetId: resolved.targetId,
    targetLabel: resolved.targetLabel,
    startedAtSec: Number(arch.simTimeSec || 0),
  };

  if (existingIdx >= 0) {
    list[existingIdx] = entry;
  } else {
    list.push(entry);
  }

  // Emit tactile shockwave on targeted node or wire midpoint
  if (Array.isArray(arch.shockwaves)) {
    if (entry.targetType === 'node' && entry.targetId) {
      const n = arch.nodes.find((x) => x.id === entry.targetId);
      if (n) arch.shockwaves.push({ x: n.x, y: n.y, age: 0, maxAge: 1.25, color: '#d93025' });
    } else if (entry.targetType === 'edge' && entry.targetId) {
      const e = arch.edges.find((x) => x.id === entry.targetId);
      const src = e && arch.nodes.find((x) => x.id === e.from);
      const dst = e && arch.nodes.find((x) => x.id === e.to);
      if (src && dst) {
        arch.shockwaves.push({
          x: (src.x + dst.x) * 0.5,
          y: (src.y + dst.y) * 0.5,
          age: 0,
          maxAge: 1.25,
          color: '#d93025',
        });
      }
    }
  }

  return entry;
}

export function stopChaosFault(arch, chaosId) {
  const list = ensureChaosState(arch);
  const before = list.length;
  arch.activeChaos = list.filter((c) => c.chaosId !== chaosId);
  return arch.activeChaos.length < before;
}

export function toggleChaosFault(arch, chaosId, explicitTarget = null) {
  if (isChaosActive(arch, chaosId) && !explicitTarget) {
    stopChaosFault(arch, chaosId);
    return { active: false, entry: null };
  }
  const entry = injectChaosFault(arch, chaosId, explicitTarget);
  return { active: true, entry };
}

export function clearAllChaosFaults(arch) {
  if (!arch) return 0;
  const count = Array.isArray(arch.activeChaos) ? arch.activeChaos.length : 0;
  arch.activeChaos = [];
  return count;
}

/**
 * Rebinds or prunes targets if a user deletes a targeted node/edge while chaos is active,
 * and computes per-node, per-edge, and global physics modifiers for the current simulation step!
 */
export function evaluateActiveChaosEffects(arch) {
  const list = ensureChaosState(arch);
  const result = {
    activeCount: list.length,
    sourceRpsMult: 1.0,
    payloadKbMult: 1.0,
    retrySpawnMult: 1.0,
    disableJitterDecay: false,
    forceCacheCold: false,
    replicationDrainMult: 1.0,
    aiTokenBloatMult: 1.0,
    aiQuotaCapMult: 1.0,
    securityScorePenalty: 0,
    securityFindings: [],
    byNodeId: {},
    byEdgeId: {},
    activeSummaries: [],
  };

  if (list.length === 0) return result;

  const nodeMap = Object.fromEntries((arch.nodes || []).map((n) => [n.id, n]));
  const edgeMap = Object.fromEntries((arch.edges || []).map((e) => [e.id, e]));

  const ensureNodeMod = (nodeId) => {
    if (!result.byNodeId[nodeId]) {
      result.byNodeId[nodeId] = {
        capacityMult: 1.0,
        slowdownMult: 1.0,
        addedLatencyMs: 0,
        goodputSurvivalCap: 1.0,
        connectionHoldMult: 1.0,
        maxConnMult: 1.0,
        forceCacheHitRate: null,
        forceOffline: false,
        badges: [],
        chaosIds: [],
      };
    }
    return result.byNodeId[nodeId];
  };

  const ensureEdgeMod = (edgeId) => {
    if (!result.byEdgeId[edgeId]) {
      result.byEdgeId[edgeId] = {
        severed: false,
        addedOneWayMs: 0,
        packetLossFrac: 0,
        bandwidthCapMbPerSec: null,
        badges: [],
        chaosIds: [],
      };
    }
    return result.byEdgeId[edgeId];
  };

  for (const entry of list) {
    const meta = CHAOS_ITEM_MAP[entry.chaosId];
    if (!meta) continue;

    // Re-resolve if target node or wire was deleted
    if (
      (entry.targetType === 'node' && entry.targetId && !nodeMap[entry.targetId]) ||
      (entry.targetType === 'edge' && entry.targetId && !edgeMap[entry.targetId])
    ) {
      const rebound = resolveChaosTarget(arch, entry.chaosId);
      entry.targetType = rebound.targetType;
      entry.targetId = rebound.targetId;
      entry.targetLabel = rebound.targetLabel;
    } else if (entry.targetType === 'node' && nodeMap[entry.targetId]) {
      entry.targetLabel = nodeMap[entry.targetId].label;
    } else if (entry.targetType === 'edge' && edgeMap[entry.targetId]) {
      const e = edgeMap[entry.targetId];
      const s = nodeMap[e.from];
      const d = nodeMap[e.to];
      if (s && d) entry.targetLabel = `${s.label} → ${d.label}`;
    }

    let statusNote = meta.shortTag;

    switch (entry.chaosId) {
      case 'latency-injection': {
        if (entry.targetId && edgeMap[entry.targetId]) {
          const em = ensureEdgeMod(entry.targetId);
          em.addedOneWayMs += 190; // +380 ms RTT
          em.badges.push('⚡ +380ms FIT Delay');
          em.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'network-partition': {
        if (entry.targetId && edgeMap[entry.targetId]) {
          const em = ensureEdgeMod(entry.targetId);
          em.severed = true;
          em.badges.push('⚡ Partitioned · 0 RPS');
          em.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'packet-loss': {
        if (entry.targetId && edgeMap[entry.targetId]) {
          const em = ensureEdgeMod(entry.targetId);
          em.packetLossFrac = Math.max(em.packetLossFrac, 0.18);
          em.addedOneWayMs += 48; // TCP retransmit RTT penalty
          em.badges.push('⚡ 18% Pkt Loss');
          em.chaosIds.push(entry.chaosId);
        }
        result.retrySpawnMult *= 1.45;
        break;
      }

      case 'bandwidth-throttle': {
        if (entry.targetId && edgeMap[entry.targetId]) {
          const em = ensureEdgeMod(entry.targetId);
          em.bandwidthCapMbPerSec =
            em.bandwidthCapMbPerSec === null ? 5.0 : Math.min(em.bandwidthCapMbPerSec, 5.0);
          em.badges.push('⚡ 5 MB/s Cap');
          em.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'node-failure': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const specs = resolveNodeSkuSpecs(node);
          const isGkeRegional =
            node.serviceId === 'gke' && node.config?.clusterMode !== 'standard-zonal';
          const isMultiZoneOrHa =
            specs.isGlobalEffective ||
            node.config?.haMode === 'REGIONAL' ||
            node.config?.availabilityType === 'REGIONAL' ||
            isGkeRegional ||
            node.minUnits >= 2 ||
            node.currentUnits >= 1.8;
          if (isMultiZoneOrHa) {
            nm.capacityMult *= 0.58;
            nm.addedLatencyMs += 24;
            nm.badges.push('⚡ 1 Zone Down (HA Surviving)');
            statusNote = '1 Zone Down · Multi-Zone Surviving';
          } else {
            nm.forceOffline = true;
            nm.capacityMult *= 0.02;
            nm.goodputSurvivalCap = 0;
            nm.badges.push('⚡ Zonal Crash · OFFLINE');
            statusNote = 'Single-Zone Instance Offline';
          }
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'disk-full': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const autoResize =
            Boolean(node.config?.storageAutoResize) ||
            node.config?.diskType === 'hyperdisk' ||
            node.serviceId === 'cloud-storage' ||
            node.serviceId === 'bigquery';
          if (autoResize) {
            nm.slowdownMult *= 1.15;
            nm.badges.push('⚡ Elastic Storage Expanded ✓');
            statusNote = 'Mitigated by Elastic / Hyperdisk Storage';
          } else {
            nm.capacityMult *= 0.24;
            nm.slowdownMult *= 3.2;
            nm.goodputSurvivalCap = Math.min(nm.goodputSurvivalCap, 0.22);
            nm.badges.push('⚡ Disk Full · ENOSPC');
          }
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'cpu-spike': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const isSharedE2 =
            String(node.skuId || '').startsWith('e2-micro') ||
            String(node.skuId || '').startsWith('e2-medium') ||
            String(node.skuId || '').startsWith('db-f1-micro') ||
            String(node.skuId || '') === 'cr-05c-512m';
          nm.capacityMult *= isSharedE2 ? 0.32 : 0.56;
          nm.slowdownMult *= isSharedE2 ? 3.1 : 1.85;
          nm.badges.push(isSharedE2 ? '⚡ Shared CPU Throttled!' : '⚡ CPU Spike 100%');
          statusNote = isSharedE2 ? 'Shared-Core Throttling (3.1×)' : 'Dedicated vCPU Contention';
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'memory-pressure': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const skuStr = String(node.skuId || '');
          const hasHighMem =
            skuStr.includes('standard-8') ||
            skuStr.includes('standard-44') ||
            skuStr.includes('cr-4c-8g') ||
            skuStr.includes('cr-8c-32g') ||
            skuStr.includes('gke-pod-4c') ||
            skuStr.includes('gke-pod-8c') ||
            skuStr.includes('16384') ||
            skuStr.includes('32768');
          nm.capacityMult *= hasHighMem ? 0.78 : 0.45;
          nm.addedLatencyMs += hasHighMem ? 35 : 190;
          nm.badges.push(hasHighMem ? '⚡ GC Pressure (Absorbed)' : '⚡ OOMKill Loop!');
          statusNote = hasHighMem ? 'Absorbed by High-Memory SKU' : 'Container OOMKill Thrashing';
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'request-spike': {
        result.sourceRpsMult *= 2.8;
        if (entry.targetId && nodeMap[entry.targetId]) {
          const nm = ensureNodeMod(entry.targetId);
          nm.badges.push('⚡ 2.8× Viral Surge');
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'payload-bloat': {
        result.payloadKbMult *= 10.0;
        if (entry.targetId && nodeMap[entry.targetId]) {
          const nm = ensureNodeMod(entry.targetId);
          nm.badges.push('⚡ 10× Payload Bloat');
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'slow-clients': {
        const hasGfeFront = (arch.nodes || []).some(
          (n) => n.serviceId === 'cloud-load-balancing' || n.serviceId === 'cloud-armor'
        );
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          if (hasGfeFront && node.serviceId === 'cloud-load-balancing') {
            nm.addedLatencyMs += 18;
            nm.badges.push('⚡ GFE Buffering Slow Clients ✓');
            statusNote = 'Buffered by Global Anycast GFE';
          } else {
            nm.connectionHoldMult *= hasGfeFront ? 1.8 : 6.0;
            nm.capacityMult *= hasGfeFront ? 0.82 : 0.38;
            nm.addedLatencyMs += hasGfeFront ? 35 : 220;
            nm.badges.push('⚡ Slowloris Socket Hold');
          }
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'thundering-herd': {
        result.retrySpawnMult *= 2.6;
        result.disableJitterDecay = true;
        break;
      }

      case 'database-crash': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const specs = resolveNodeSkuSpecs(node);
          const isSpannerMulti =
            node.serviceId === 'cloud-spanner' && specs.isGlobalEffective;
          const isAlloyHa =
            node.serviceId === 'alloydb' &&
            (Number(node.config?.readPoolNodes || 0) >= 2 || node.config?.haMode === 'REGIONAL');
          const isRegionalHa =
            specs.isGlobalEffective ||
            node.config?.haMode === 'REGIONAL' ||
            node.config?.availabilityType === 'REGIONAL' ||
            isAlloyHa;

          if (isSpannerMulti) {
            nm.addedLatencyMs += 12;
            nm.capacityMult *= 0.94;
            nm.badges.push('⚡ Paxos Quorum Intact ✓');
            statusNote = 'Spanner Multi-Region Quorum Survived';
          } else if (isRegionalHa) {
            const elapsed = Math.max(0, Number(arch.simTimeSec || 0) - Number(entry.startedAtSec || 0));
            const promoted = elapsed > 2.5;
            nm.capacityMult *= promoted ? 0.88 : 0.55;
            nm.addedLatencyMs += promoted ? 22 : 135;
            nm.badges.push(promoted ? '⚡ HA Standby Promoted ✓' : '⚡ Promoting HA Standby...');
            statusNote = promoted ? 'Regional HA Standby Active' : 'Failing over to HA Standby...';
          } else {
            nm.forceOffline = true;
            nm.capacityMult *= 0.01;
            nm.goodputSurvivalCap = 0;
            nm.badges.push('⚡ Zonal DB Crash · OFFLINE');
            statusNote = 'Zonal DB Down — Enable Regional HA!';
          }
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'replication-lag': {
        result.replicationDrainMult *= 0.28;
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const replicas = Number(node.config?.readReplicas || node.config?.readPoolNodes || 0);
          nm.slowdownMult *= replicas >= 2 ? 1.2 : 1.75;
          nm.addedLatencyMs += replicas >= 2 ? 25 : 95;
          nm.badges.push('⚡ Replica / Consumer Lag');
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'cache-stampede': {
        result.forceCacheCold = true;
        const caches = (arch.nodes || []).filter((n) => {
          const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
          return b === 'MEM_CACHE' || b === 'EDGE_CACHE';
        });
        for (const cNode of caches) {
          const nm = ensureNodeMod(cNode.id);
          const hasSf = cNode.policies.has('SINGLEFLIGHT');
          nm.forceCacheHitRate = hasSf ? 0.78 : 0.03;
          nm.badges.push(hasSf ? '⚡ Singleflight Shielded ✓' : '⚡ Cache Stampede (3% Hit)');
          if (hasSf) statusNote = 'Coalesced by Singleflight (78% Shield)';
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'connection-pool-exhaustion': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const hasPooler = Boolean(node.config?.connectionPooler);
          if (hasPooler) {
            nm.maxConnMult *= 0.85;
            nm.addedLatencyMs += 14;
            nm.badges.push('⚡ PgBouncer Multiplexing ✓');
            statusNote = 'Mitigated by Managed PgBouncer';
          } else {
            nm.maxConnMult *= 0.16;
            nm.connectionHoldMult *= 2.8;
            nm.slowdownMult *= 2.4;
            nm.badges.push('⚡ Max Connections Exhausted!');
            statusNote = 'Pool Saturated — Enable PgBouncer!';
          }
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'memory-leak': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const elapsed = Math.max(0, Number(arch.simTimeSec || 0) - Number(entry.startedAtSec || 0));
          const phase = (elapsed % 9.0) / 9.0;
          const hasShed = node.policies.has('CODEL_SHED');
          const leakSeverity = hasShed ? 1 + phase * 0.65 : 1.35 + phase * 2.35;
          nm.slowdownMult *= leakSeverity;
          nm.capacityMult *= hasShed ? 0.82 : Math.max(0.28, 0.88 - phase * 0.58);
          nm.badges.push(`⚡ Heap Leak ${Math.round(45 + phase * 54)}%`);
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'thread-pool-exhaustion': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const hasAsyncQueueDownstream = (arch.edges || []).some(
            (e) => e.from === node.id && GCP_SERVICE_MAP[nodeMap[e.to]?.serviceId]?.behavior === 'ASYNC_QUEUE'
          );
          nm.capacityMult *= hasAsyncQueueDownstream ? 0.78 : 0.34;
          nm.slowdownMult *= hasAsyncQueueDownstream ? 1.25 : 2.35;
          nm.badges.push(hasAsyncQueueDownstream ? '⚡ Async Buffered ✓' : '⚡ Thread Pool Pinned!');
          statusNote = hasAsyncQueueDownstream ? 'Mitigated by Async Queue' : '70% Workers Blocked on Sync I/O';
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'deadlock': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const isSpanner = node.serviceId === 'cloud-spanner';
          const hasSf = node.policies.has('SINGLEFLIGHT');
          if (isSpanner || hasSf) {
            nm.slowdownMult *= 1.28;
            nm.addedLatencyMs += 26;
            nm.badges.push('⚡ Lock Contention Coalesced ✓');
            statusNote = 'Mitigated by Singleflight / TrueTime';
          } else {
            nm.capacityMult *= 0.22;
            nm.addedLatencyMs += 460;
            nm.goodputSurvivalCap = Math.min(nm.goodputSurvivalCap, 0.25);
            nm.badges.push('⚡ Row Mutex Deadlock!');
          }
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'cascading-failure': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        const anyBreaker = (arch.nodes || []).some((n) => n.policies.has('CIRCUIT_BREAKER'));
        const anyJitter = (arch.nodes || []).some((n) => n.policies.has('JITTER_BUDGET'));
        if (node) {
          const nm = ensureNodeMod(node.id);
          nm.slowdownMult *= anyBreaker ? 1.35 : 2.65;
          nm.capacityMult *= anyBreaker ? 0.80 : 0.42;
          nm.badges.push(anyBreaker && anyJitter ? '⚡ Cascade Contained ✓' : '⚡ Cascading Avalanche!');
          nm.chaosIds.push(entry.chaosId);
        }
        if (!anyBreaker || !anyJitter) {
          result.retrySpawnMult *= 2.4;
          statusNote = 'Uncontained Multi-Hop Retry Cascade';
        } else {
          statusNote = 'Contained by Circuit Breaker + Jitter';
        }
        break;
      }

      case 'third-party-timeout': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const hasBreaker = node.policies.has('CIRCUIT_BREAKER');
          nm.addedLatencyMs += hasBreaker ? 45 : 1450;
          if (!hasBreaker) {
            nm.capacityMult *= 0.25;
            if (node.serviceId !== 'external-api') {
              nm.goodputSurvivalCap = Math.min(nm.goodputSurvivalCap, 0.32);
            }
          }
          nm.badges.push(hasBreaker ? '⚡ 3rd-Party Breaker Open ✓' : '⚡ 3rd-Party 2.5s Hang!');
          statusNote = hasBreaker ? 'Isolated by Circuit Breaker' : 'Blocking Callers (2.5s Timeout)';
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'spot-preemption': {
        const spotNodes = (arch.nodes || []).filter(
          (n) =>
            n.config?.provisioning === 'spot' ||
            n.config?.provisioningModel === 'spot' ||
            Boolean(n.config?.spotNodes)
        );
        if (spotNodes.length > 0) {
          for (const sn of spotNodes) {
            const nm = ensureNodeMod(sn.id);
            nm.capacityMult *= 0.28;
            nm.addedLatencyMs += 110;
            nm.badges.push('⚡ 72% Spot VMs Reclaimed!');
            nm.chaosIds.push(entry.chaosId);
          }
          statusNote = `${spotNodes.length} Spot Pool(s) Preempted (-72% Cap)`;
        } else if (entry.targetId && nodeMap[entry.targetId]) {
          const node = nodeMap[entry.targetId];
          const nm = ensureNodeMod(node.id);
          const model = node.config?.provisioning || 'on-demand';
          nm.capacityMult *= 0.96;
          nm.badges.push(`⚡ Immune (${model.toUpperCase()}) ✓`);
          statusNote = `${node.label} Immune (${model.toUpperCase()})`;
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'vertex-quota-429': {
        result.aiTokenBloatMult *= 4.0;
        result.aiQuotaCapMult *= 0.38;
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        if (node) {
          const nm = ensureNodeMod(node.id);
          const skuStr = String(node.skuId || '');
          const isReservedGsuOrTpu =
            Boolean(node.config?.provisionedGsu) ||
            node.serviceId === 'gke-tpu-vllm' ||
            skuStr.includes('tpu') ||
            skuStr.includes('h100') ||
            skuStr.includes('l4-gpu');
          if (isReservedGsuOrTpu) {
            nm.slowdownMult *= 1.22;
            nm.badges.push('⚡ GSU / TPU Reserved ✓');
            statusNote = 'Absorbed by Reserved GSU / TPU Capacity';
          } else {
            nm.capacityMult *= 0.38;
            nm.addedLatencyMs += 310;
            nm.badges.push('⚡ Vertex 429 Quota + 4× Tokens!');
            statusNote = 'PayGo 429 Throttled + 4× Context Bill';
          }
          nm.chaosIds.push(entry.chaosId);
        }
        break;
      }

      case 'kms-key-revocation': {
        const node = entry.targetId ? nodeMap[entry.targetId] : null;
        const hasDedicatedKms = (arch.nodes || []).some((n) => n.serviceId === 'cloud-kms');
        if (hasDedicatedKms && node?.config?.cmekEnabled && node?.config?.vpcScPerimeter) {
          if (node) {
            const nm = ensureNodeMod(node.id);
            nm.addedLatencyMs += 15;
            nm.badges.push('⚡ KMS Key Auto-Rotated ✓');
            nm.chaosIds.push(entry.chaosId);
          }
          statusNote = 'Recovered via Cloud KMS Auto-Rotation + VPC-SC';
        } else {
          result.securityScorePenalty += 28;
          result.securityFindings.push({
            id: 'chaos-kms-revoked',
            severity: 'CRITICAL',
            category: 'KMS_CHAOS',
            title: `Cloud KMS Key Revoked / IAM 403 on ${entry.targetLabel}`,
            detail: `Simulated key revocation or broken Workload Identity IAM binding is rejecting encrypted data access on ${entry.targetLabel}.`,
            nodeId: node?.id || null,
            edgeId: null,
            remediation: 'Add Cloud KMS auto-rotation node and enable CMEK + VPC-SC perimeter.',
          });
          if (node) {
            const nm = ensureNodeMod(node.id);
            nm.capacityMult *= 0.25;
            nm.goodputSurvivalCap = Math.min(nm.goodputSurvivalCap, 0.25);
            nm.addedLatencyMs += 260;
            nm.badges.push('⚡ KMS 403 Permission Denied!');
            nm.chaosIds.push(entry.chaosId);
          }
        }
        break;
      }

      default:
        break;
    }

    result.activeSummaries.push({
      chaosId: entry.chaosId,
      name: meta.name,
      category: meta.category,
      targetType: entry.targetType,
      targetId: entry.targetId,
      targetLabel: entry.targetLabel,
      statusNote,
      gcpMitigation: meta.gcpMitigation,
    });
  }

  return result;
}

/**
 * Applies GCP architectural mitigations specifically tailored to withstand currently active
 * chaos items (called alongside `autoFixGcpBottlenecks` when user clicks `✦ Optimize`!).
 */
export function autoMitigateActiveChaosInGcp(arch) {
  const list = ensureChaosState(arch);
  if (list.length === 0) return [];
  const actions = [];
  const nodeMap = Object.fromEntries((arch.nodes || []).map((n) => [n.id, n]));

  for (const entry of list) {
    const targetNode = entry.targetType === 'node' ? nodeMap[entry.targetId] : null;

    switch (entry.chaosId) {
      case 'database-crash':
      case 'node-failure': {
        if (targetNode) {
          if (targetNode.serviceId === 'cloud-sql') {
            if (targetNode.config?.haMode !== 'REGIONAL') {
              targetNode.config = { ...(targetNode.config || {}), haMode: 'REGIONAL' };
              actions.push(`Upgraded ${targetNode.label} to Regional HA (Multi-Zone Standby)`);
            }
          } else if (targetNode.serviceId === 'alloydb') {
            if (Number(targetNode.config?.readPoolNodes || 0) < 2) {
              targetNode.config = { ...(targetNode.config || {}), readPoolNodes: '2', haMode: 'REGIONAL' };
              actions.push(`Enabled Regional HA Read Pool on ${targetNode.label}`);
            }
          } else if (targetNode.serviceId === 'gke' && targetNode.config?.clusterMode === 'standard-zonal') {
            targetNode.config = { ...(targetNode.config || {}), clusterMode: 'autopilot' };
            actions.push(`Migrated ${targetNode.label} from Single-Zone to Regional GKE Autopilot`);
          } else if (targetNode.minUnits < 2 && targetNode.maxUnits >= 2) {
            targetNode.minUnits = 2;
            targetNode.currentUnits = Math.max(2, targetNode.currentUnits);
            actions.push(`Scaled ${targetNode.label} to Multi-Zone HA (min_instances=2)`);
          }
        }
        break;
      }

      case 'connection-pool-exhaustion': {
        if (targetNode && !targetNode.config?.connectionPooler) {
          targetNode.config = { ...(targetNode.config || {}), connectionPooler: true };
          actions.push(`Enabled Managed PgBouncer pooling on ${targetNode.label}`);
        }
        break;
      }

      case 'disk-full': {
        if (targetNode) {
          const patch = { storageAutoResize: true };
          if (targetNode.serviceId === 'compute-engine') patch.diskType = 'hyperdisk';
          targetNode.config = { ...(targetNode.config || {}), ...patch };
          actions.push(`Enabled Elastic / Hyperdisk Storage Auto-Increase on ${targetNode.label}`);
        }
        break;
      }

      case 'cpu-spike':
      case 'memory-pressure': {
        if (targetNode) {
          if (targetNode.serviceId === 'compute-engine' && String(targetNode.skuId).startsWith('e2-')) {
            targetNode.skuId = 'n2-standard-8';
            actions.push(`Upgraded ${targetNode.label} from shared-core e2 to dedicated n2-standard-8`);
          } else if (targetNode.serviceId === 'gke' && targetNode.skuId === 'gke-pod-1c') {
            targetNode.skuId = 'gke-pod-4c';
            actions.push(`Upgraded ${targetNode.label} to C3 4 vCPU / 16 GiB Pod`);
          } else if (targetNode.serviceId === 'cloud-run' && targetNode.skuId !== 'cr-4c-8g' && targetNode.skuId !== 'cr-8c-32g') {
            targetNode.skuId = 'cr-4c-8g';
            actions.push(`Upgraded ${targetNode.label} to 4 vCPU / 8 GiB Cloud Run container`);
          }
          targetNode.policies.add('CODEL_SHED');
        }
        break;
      }

      case 'spot-preemption': {
        for (const n of arch.nodes) {
          if (n.config?.provisioning === 'spot' || n.config?.provisioningModel === 'spot') {
            n.config = { ...n.config, provisioning: 'cud-1yr', provisioningModel: 'cud-1yr' };
            actions.push(`Shifted ${n.label} from Spot VMs to 1-Yr Committed Use (CUD)`);
          }
          if (n.config?.spotNodes) {
            n.config = { ...n.config, spotNodes: false };
            actions.push(`Disabled Spot Node Pool preemption risk on ${n.label}`);
          }
        }
        break;
      }

      case 'cache-stampede':
      case 'deadlock': {
        for (const n of arch.nodes) {
          const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
          if (b === 'MEM_CACHE' || b === 'EDGE_CACHE' || CH_DB_SERVICES.has(n.serviceId)) {
            n.policies.add('SINGLEFLIGHT');
          }
        }
        actions.push('Enabled Singleflight Request Coalescing across Cache & DB tiers');
        break;
      }

      case 'thundering-herd':
      case 'packet-loss':
      case 'cascading-failure':
      case 'third-party-timeout':
      case 'latency-injection': {
        for (const n of arch.nodes) {
          const b = GCP_SERVICE_MAP[n.serviceId]?.behavior;
          if (b === 'SOURCE_CLEAN' || b === 'SOURCE_DDOS') continue;
          n.policies.add('JITTER_BUDGET');
          n.policies.add('CIRCUIT_BREAKER');
        }
        if (entry.chaosId === 'latency-injection' && arch.clientTimeoutMs < 1200) {
          arch.clientTimeoutMs = 1200;
          actions.push('Raised client timeout budget to 1,200 ms + enabled Circuit Breakers');
        } else {
          actions.push('Enabled Circuit Breakers + Decorrelated Jitter Retry Budgets');
        }
        break;
      }

      case 'replication-lag': {
        if (targetNode) {
          if (targetNode.serviceId === 'cloud-sql') {
            targetNode.config = { ...(targetNode.config || {}), readReplicas: '2' };
            actions.push(`Provisioned 2 Read Replicas on ${targetNode.label}`);
          } else if (targetNode.serviceId === 'alloydb') {
            targetNode.config = { ...(targetNode.config || {}), readPoolNodes: '2' };
            actions.push(`Provisioned 2 AlloyDB Read Pool Nodes on ${targetNode.label}`);
          } else {
            targetNode.minUnits = Math.min(targetNode.maxUnits, Math.max(4, targetNode.minUnits * 2));
            targetNode.currentUnits = Math.max(targetNode.minUnits, targetNode.currentUnits);
            actions.push(`Scaled ${targetNode.label} streaming workers to drain consumer lag`);
          }
        }
        break;
      }

      case 'vertex-quota-429': {
        if (targetNode) {
          targetNode.config = { ...(targetNode.config || {}), provisionedGsu: true };
          actions.push(`Enabled Reserved Provisioned Throughput (GSUs) on ${targetNode.label}`);
        }
        break;
      }

      case 'kms-key-revocation': {
        const hasKms = arch.nodes.some((n) => n.serviceId === 'cloud-kms');
        if (!hasKms && arch.nodes.length > 0) {
          arch.nodes.push({
            ...arch.nodes[0],
            id: `n_kms_${Date.now() % 10000}`,
            serviceId: 'cloud-kms',
            skuId: 'kms-hsm',
            config: { rotationDays: '90' },
            label: 'Cloud KMS Auto-Rotate',
            x: (targetNode?.x || 620) - 40,
            y: (targetNode?.y || 340) + 125,
            region: 'global',
            minUnits: 1,
            maxUnits: 1,
            currentUnits: 1,
            desiredUnits: 1,
            pumpRps: 0,
            hitRate: 0,
            baseHitRate: 0,
            policies: new Set(),
            critical: false,
            faultSlowdown: 1.0,
            regionFailed: false,
            queueDepth: 0,
            retryBacklogRps: 0,
            cleanInflowRps: 0,
            ddosInflowRps: 0,
            blockedRps: 0,
            retryInflowRps: 0,
            goodputRps: 0,
            shedRps: 0,
            timeoutRps: 0,
            utilization: 0.08,
            localLatencyMs: 1.2,
            coldStartActiveMs: 0,
            activeConnections: 0,
            kvCachePct: 0,
            breakerOpenFraction: 0,
          });
        }
        if (targetNode) {
          targetNode.config = {
            ...(targetNode.config || {}),
            cmekEnabled: true,
            vpcScPerimeter: true,
          };
        }
        actions.push('Provisioned Cloud KMS 90-day key rotation + enabled CMEK & VPC-SC');
        break;
      }

      default:
        break;
    }
  }

  return actions;
}
