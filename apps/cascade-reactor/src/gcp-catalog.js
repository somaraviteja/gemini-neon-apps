/**
 * Cascade Reactor (GCP & Lucidchart Edition) — Extensible Google Cloud Service Registry,
 * Official Lucidchart GCP Color System, Machine Types / Instance SKUs & Per-Service Config Schemas
 */

export const GCP_CATEGORIES = [
  { id: 'sources', label: 'Users & External Traffic', color: '#5f6368' },
  { id: 'networking', label: 'Networking & Delivery', color: '#4285f4' },
  { id: 'security', label: 'Security & Identity', color: '#ea4335' },
  { id: 'compute', label: 'Compute & Serverless', color: '#4285f4' },
  { id: 'messaging', label: 'Caching & Messaging', color: '#1a73e8' },
  { id: 'databases', label: 'Databases & Storage', color: '#4285f4' },
  { id: 'analytics', label: 'Data & Analytics', color: '#34a853' },
  { id: 'ai', label: 'Vertex AI, TPUs & Ops', color: '#f9ab00' },
];

export const GCP_CATEGORY_MAP = Object.fromEntries(GCP_CATEGORIES.map((c) => [c.id, c]));

// ============================================================================
// SERVICE-SPECIFIC MACHINE TYPES, TIERS & GOOGLE CLOUD CONSOLE CONFIG SCHEMAS
// ============================================================================
export const GCP_SKU_FAMILIES = {
  compute_vm: {
    skuLabel: 'Machine Type (Compute Engine)',
    unitNoun: 'VM Instances (MIG)',
    skus: [
      { id: 'e2-micro', label: 'e2-micro (2 shared vCPU, 1 GB)', shortSpec: 'e2-micro · 1 GB', tfValue: 'e2-micro', capacityRps: 115, latencyMs: 15.0, perUnitUsd: 7 },
      { id: 'e2-medium', label: 'e2-medium (2 shared vCPU, 4 GB)', shortSpec: 'e2-medium · 4 GB', tfValue: 'e2-medium', capacityRps: 280, latencyMs: 12.5, perUnitUsd: 25 },
      { id: 'e2-standard-4', label: 'e2-standard-4 (4 vCPU, 16 GB)', shortSpec: 'e2-standard-4 · 4 vCPU', tfValue: 'e2-standard-4', capacityRps: 820, latencyMs: 10.0, perUnitUsd: 98, isDefault: true },
      { id: 'n2-standard-8', label: 'n2-standard-8 (8 vCPU, 32 GB)', shortSpec: 'n2-standard-8 · 8 vCPU', tfValue: 'n2-standard-8', capacityRps: 1750, latencyMs: 7.8, perUnitUsd: 226 },
      { id: 'c3-standard-8', label: 'c3-standard-8 (8 vCPU Gen4 Xeon, 32 GB)', shortSpec: 'c3-standard-8 · 8 vCPU', tfValue: 'c3-standard-8', capacityRps: 2350, latencyMs: 5.8, perUnitUsd: 288 },
      { id: 'c3-highcpu-16', label: 'c3-highcpu-16 (16 vCPU High-Clock, 32 GB)', shortSpec: 'c3-highcpu-16 · 16 vCPU', tfValue: 'c3-highcpu-16', capacityRps: 4600, latencyMs: 4.5, perUnitUsd: 495 },
      { id: 'c3-standard-44', label: 'c3-standard-44 (44 vCPU, 176 GB)', shortSpec: 'c3-standard-44 · 44 vCPU', tfValue: 'c3-standard-44', capacityRps: 11800, latencyMs: 3.9, perUnitUsd: 1540 },
    ],
    fields: [
      {
        key: 'provisioning',
        label: 'Provisioning & Commitment',
        type: 'select',
        defaultValue: 'on-demand',
        options: [
          { value: 'on-demand', label: 'On-Demand (Standard Pay-as-you-go)' },
          { value: 'cud-1yr', label: '1-Year Committed Use (-37% cost)' },
          { value: 'cud-3yr', label: '3-Year Committed Use (-55% cost)' },
          { value: 'spot', label: 'Spot Preemptible VM (-70% cost, +20% jitter)' },
        ],
      },
      {
        key: 'diskType',
        label: 'Boot & Scratch Disk',
        type: 'select',
        defaultValue: 'pd-balanced',
        options: [
          { value: 'pd-balanced', label: 'Balanced Persistent Disk (pd-balanced)' },
          { value: 'hyperdisk', label: 'Hyperdisk Balanced (+15% I/O throughput, +$18/VM)' },
        ],
      },
    ],
  },

  gke_cluster: {
    skuLabel: 'Node / Pod Compute Class',
    unitNoun: 'Active Pods (HPA)',
    skus: [
      { id: 'gke-pod-1c', label: 'Balanced Pod (1 vCPU, 2 GiB)', shortSpec: '1 vCPU · 2 GiB Pod', tfValue: 'e2-standard-2', capacityRps: 310, latencyMs: 13.0, perUnitUsd: 36 },
      { id: 'gke-pod-2c', label: 'General N2 Pod (2 vCPU, 8 GiB)', shortSpec: '2 vCPU · 8 GiB Pod', tfValue: 'n2-standard-4', capacityRps: 680, latencyMs: 11.2, perUnitUsd: 135, isDefault: true },
      { id: 'gke-pod-4c', label: 'Compute-Optimized C3 (4 vCPU, 16 GiB)', shortSpec: 'C3 4 vCPU · 16 GiB', tfValue: 'c3-standard-4', capacityRps: 1480, latencyMs: 8.2, perUnitUsd: 198 },
      { id: 'gke-pod-8c', label: 'High-Throughput C3 (8 vCPU, 32 GiB)', shortSpec: 'C3 8 vCPU · 32 GiB', tfValue: 'c3-standard-8', capacityRps: 2950, latencyMs: 6.4, perUnitUsd: 365 },
    ],
    fields: [
      {
        key: 'clusterMode',
        label: 'GKE Operation Mode',
        type: 'select',
        defaultValue: 'autopilot',
        options: [
          { value: 'autopilot', label: 'GKE Autopilot (Regional HA, Pay-per-Pod)' },
          { value: 'standard-regional', label: 'GKE Standard (Regional 3-Zone Node Pool)' },
          { value: 'standard-zonal', label: 'GKE Standard (Single-Zone, no $73 HA fee)' },
        ],
      },
      {
        key: 'spotNodes',
        label: 'Spot Node Pool Discount (-65%)',
        type: 'toggle',
        defaultValue: false,
      },
    ],
  },

  serverless_run: {
    skuLabel: 'Container vCPU & Memory',
    unitNoun: 'Container Instances',
    skus: [
      { id: 'cr-05c-512m', label: '0.5 vCPU · 512 MiB RAM', shortSpec: '0.5 vCPU · 512 MiB', tfValue: '500m', memTf: '512Mi', capacityRps: 155, latencyMs: 21.0, coldMs: 520, perUnitUsd: 20 },
      { id: 'cr-1c-2g', label: '1 vCPU · 2 GiB RAM', shortSpec: '1 vCPU · 2 GiB', tfValue: '1000m', memTf: '2Gi', capacityRps: 420, latencyMs: 14.0, coldMs: 420, perUnitUsd: 52, isDefault: true },
      { id: 'cr-2c-4g', label: '2 vCPU · 4 GiB RAM', shortSpec: '2 vCPU · 4 GiB', tfValue: '2000m', memTf: '4Gi', capacityRps: 880, latencyMs: 9.8, coldMs: 280, perUnitUsd: 98 },
      { id: 'cr-4c-8g', label: '4 vCPU · 8 GiB RAM', shortSpec: '4 vCPU · 8 GiB', tfValue: '4000m', memTf: '8Gi', capacityRps: 1780, latencyMs: 7.4, coldMs: 190, perUnitUsd: 188 },
      { id: 'cr-8c-32g', label: '8 vCPU · 32 GiB RAM', shortSpec: '8 vCPU · 32 GiB', tfValue: '8000m', memTf: '32Gi', capacityRps: 3450, latencyMs: 5.9, coldMs: 150, perUnitUsd: 360 },
    ],
    fields: [
      {
        key: 'concurrency',
        label: 'Max Concurrency per Instance',
        type: 'select',
        defaultValue: '80',
        options: [
          { value: '1', label: '1 req/instance (CPU-bound / Strict Isolation)' },
          { value: '40', label: '40 req/instance (Moderate API)' },
          { value: '80', label: '80 req/instance (Cloud Run Default)' },
          { value: '250', label: '250 req/instance (High Async I/O)' },
        ],
      },
      {
        key: 'cpuAllocation',
        label: 'CPU Allocation Mode',
        type: 'select',
        defaultValue: 'request-only',
        options: [
          { value: 'request-only', label: 'CPU only during requests (Scale-to-zero idle)' },
          { value: 'always-on', label: 'CPU always allocated (Faster P99, +30% cost)' },
        ],
      },
    ],
  },

  cloud_sql: {
    skuLabel: 'Cloud SQL Machine Tier',
    unitNoun: 'Primary + Pool Slices',
    skus: [
      { id: 'db-f1-micro', label: 'db-f1-micro (Shared vCPU, 0.6 GB · 100 conns)', shortSpec: 'db-f1-micro · 0.6 GB', tfValue: 'db-f1-micro', capacityRps: 140, latencyMs: 19.5, maxConns: 100, perUnitUsd: 11 },
      { id: 'db-custom-2-7680', label: 'db-custom-2-7680 (2 vCPU, 7.5 GB · 250 conns)', shortSpec: '2 vCPU · 7.5 GB', tfValue: 'db-custom-2-7680', capacityRps: 490, latencyMs: 12.2, maxConns: 250, perUnitUsd: 145 },
      { id: 'db-custom-4-16384', label: 'db-custom-4-16384 (4 vCPU, 16 GB · 450 conns)', shortSpec: '4 vCPU · 16 GB', tfValue: 'db-custom-4-16384', capacityRps: 950, latencyMs: 9.5, maxConns: 450, perUnitUsd: 340, isDefault: true },
      { id: 'db-custom-8-32768', label: 'db-custom-8-32768 (8 vCPU, 32 GB · 1,000 conns)', shortSpec: '8 vCPU · 32 GB', tfValue: 'db-custom-8-32768', capacityRps: 2050, latencyMs: 6.8, maxConns: 1000, perUnitUsd: 660 },
      { id: 'db-perf-optimized-N-16', label: 'Enterprise Plus N-16 (16 vCPU, 128 GB + Cache)', shortSpec: 'Ent+ 16 vCPU · 128 GB', tfValue: 'db-perf-optimized-N-16', capacityRps: 4800, latencyMs: 3.8, maxConns: 4000, perUnitUsd: 1480 },
    ],
    fields: [
      {
        key: 'dbEngine',
        label: 'Database Engine',
        type: 'select',
        defaultValue: 'POSTGRES_16',
        options: [
          { value: 'POSTGRES_16', label: 'PostgreSQL 16' },
          { value: 'MYSQL_8_0', label: 'MySQL 8.0' },
          { value: 'SQLSERVER_2022', label: 'SQL Server 2022 (+35% license)' },
        ],
      },
      {
        key: 'haMode',
        label: 'Availability Configuration',
        type: 'select',
        defaultValue: 'ZONAL',
        options: [
          { value: 'ZONAL', label: 'Zonal (Single Zone · 99.95% SLA)' },
          { value: 'REGIONAL', label: 'Regional HA (Sync Standby · 99.99% SLA, 2× cost)' },
        ],
      },
      {
        key: 'readReplicas',
        label: 'Read Replicas (Offloads Read Queries)',
        type: 'select',
        defaultValue: '0',
        options: [
          { value: '0', label: '0 Read Replicas (Primary Only)' },
          { value: '1', label: '1 Read Replica (+70% Read RPS)' },
          { value: '2', label: '2 Read Replicas (+140% Read RPS)' },
          { value: '4', label: '4 Read Replicas (+280% Read RPS)' },
        ],
      },
      {
        key: 'connectionPooler',
        label: 'Managed PgBouncer Connection Pooling (3× max_connections)',
        type: 'toggle',
        defaultValue: false,
      },
      {
        key: 'cmekEnabled',
        label: 'Cloud KMS Customer-Managed Key (CMEK)',
        type: 'toggle',
        defaultValue: false,
      },
      {
        key: 'vpcScPerimeter',
        label: 'VPC Service Controls (VPC-SC) Perimeter',
        type: 'toggle',
        defaultValue: false,
      },
    ],
  },

  alloy_db: {
    skuLabel: 'AlloyDB Primary Instance Size',
    unitNoun: 'Cluster Nodes',
    skus: [
      { id: 'alloy-2c-16g', label: '2 vCPU · 16 GB RAM', shortSpec: 'AlloyDB 2 vCPU', tfValue: '2', capacityRps: 1350, latencyMs: 5.8, maxConns: 1000, perUnitUsd: 290 },
      { id: 'alloy-4c-32g', label: '4 vCPU · 32 GB RAM', shortSpec: 'AlloyDB 4 vCPU', tfValue: '4', capacityRps: 2600, latencyMs: 4.8, maxConns: 1600, perUnitUsd: 560, isDefault: true },
      { id: 'alloy-8c-64g', label: '8 vCPU · 64 GB RAM', shortSpec: 'AlloyDB 8 vCPU', tfValue: '8', capacityRps: 5200, latencyMs: 3.6, maxConns: 3200, perUnitUsd: 1120 },
      { id: 'alloy-16c-128g', label: '16 vCPU · 128 GB + Ultra Columnar Cache', shortSpec: 'AlloyDB 16 vCPU', tfValue: '16', capacityRps: 10400, latencyMs: 2.5, maxConns: 5000, perUnitUsd: 2180 },
    ],
    fields: [
      {
        key: 'readPoolNodes',
        label: 'AlloyDB Read Pool Nodes',
        type: 'select',
        defaultValue: '0',
        options: [
          { value: '0', label: 'No Read Pool (Primary HA Pair Only)' },
          { value: '2', label: '2 Read Pool Nodes (+150% Read RPS)' },
          { value: '4', label: '4 Read Pool Nodes (+300% Read RPS)' },
        ],
      },
      {
        key: 'columnarEngine',
        label: 'Enable Columnar Engine Cache (-30% analytical query latency)',
        type: 'toggle',
        defaultValue: true,
      },
      {
        key: 'cmekEnabled',
        label: 'Cloud KMS Customer-Managed Key (CMEK)',
        type: 'toggle',
        defaultValue: false,
      },
      {
        key: 'vpcScPerimeter',
        label: 'VPC Service Controls (VPC-SC) Perimeter',
        type: 'toggle',
        defaultValue: false,
      },
    ],
  },

  spanner_db: {
    skuLabel: 'Spanner Compute Capacity',
    unitNoun: 'Scale Multiplier',
    skus: [
      { id: 'spanner-100pu', label: '100 Processing Units (0.1 Node · Starter)', shortSpec: '100 PU (0.1 Node)', tfValue: '100', capacityRps: 450, latencyMs: 7.4, perUnitUsd: 65 },
      { id: 'spanner-500pu', label: '500 Processing Units (0.5 Node)', shortSpec: '500 PU (0.5 Node)', tfValue: '500', capacityRps: 2150, latencyMs: 6.3, perUnitUsd: 325 },
      { id: 'spanner-1000pu', label: '1 Node (1,000 Processing Units)', shortSpec: '1,000 PU (1 Node)', tfValue: '1000', capacityRps: 4200, latencyMs: 5.8, perUnitUsd: 650, isDefault: true },
      { id: 'spanner-3000pu', label: '3 Nodes (3,000 Processing Units)', shortSpec: '3,000 PU (3 Nodes)', tfValue: '3000', capacityRps: 12600, latencyMs: 5.0, perUnitUsd: 1950 },
      { id: 'spanner-6000pu', label: '6 Nodes (6,000 Processing Units)', shortSpec: '6,000 PU (6 Nodes)', tfValue: '6000', capacityRps: 25200, latencyMs: 4.5, perUnitUsd: 3900 },
    ],
    fields: [
      {
        key: 'spannerTopology',
        label: 'Replication & Quorum Topology',
        type: 'select',
        defaultValue: 'multi-region',
        options: [
          { value: 'multi-region', label: 'Multi-Region (nam-eur-asia1 · 99.999% SLA, survives region outage)' },
          { value: 'dual-region', label: 'Dual-Region (nam14 · 99.999% SLA, faster NA quorum)' },
          { value: 'regional', label: 'Single-Region (99.99% SLA, lowest write latency & cost)' },
        ],
      },
      {
        key: 'cmekEnabled',
        label: 'Cloud KMS Customer-Managed Key (CMEK)',
        type: 'toggle',
        defaultValue: false,
      },
      {
        key: 'vpcScPerimeter',
        label: 'VPC Service Controls (VPC-SC) Perimeter',
        type: 'toggle',
        defaultValue: false,
      },
    ],
  },

  nosql_global: {
    skuLabel: 'Provisioned Throughput Tier',
    unitNoun: 'Cluster Nodes / Shards',
    skus: [
      { id: 'nosql-starter', label: 'Starter / Serverless On-Demand', shortSpec: 'Serverless Tier', tfValue: '1', capacityRps: 4500, latencyMs: 6.5, perUnitUsd: 90 },
      { id: 'nosql-prod', label: 'Production SSD Cluster (SSD Nodes)', shortSpec: 'SSD Cluster', tfValue: '3', capacityRps: 10000, latencyMs: 3.4, perUnitUsd: 470, isDefault: true },
      { id: 'nosql-extreme', label: 'Multi-Cluster Replicated SSD', shortSpec: 'Multi-Cluster SSD', tfValue: '6', capacityRps: 24000, latencyMs: 2.6, perUnitUsd: 940 },
    ],
    fields: [
      {
        key: 'appProfileRouting',
        label: 'Routing Policy',
        type: 'select',
        defaultValue: 'multi-cluster',
        options: [
          { value: 'multi-cluster', label: 'Multi-Cluster Any-Region Failover' },
          { value: 'single-cluster', label: 'Single-Cluster Strong Consistency' },
        ],
      },
      {
        key: 'cmekEnabled',
        label: 'Cloud KMS Customer-Managed Key (CMEK)',
        type: 'toggle',
        defaultValue: false,
      },
      {
        key: 'vpcScPerimeter',
        label: 'VPC Service Controls (VPC-SC) Perimeter',
        type: 'toggle',
        defaultValue: false,
      },
    ],
  },

  memorystore_cache: {
    skuLabel: 'Memorystore Tier & Capacity',
    unitNoun: 'Shards / Replicas',
    skus: [
      { id: 'redis-m1-1gb', label: 'Basic M1 · 1 GB (Single Zone, No Failover)', shortSpec: 'Basic 1 GB', tfValue: 'BASIC', memGb: 1, capacityRps: 8500, latencyMs: 1.2, perUnitUsd: 36 },
      { id: 'redis-ha-5gb', label: 'Standard HA M2 · 5 GB (Cross-Zone Replica)', shortSpec: 'Standard HA 5 GB', tfValue: 'STANDARD_HA', memGb: 5, capacityRps: 18000, latencyMs: 0.85, perUnitUsd: 165, isDefault: true },
      { id: 'valkey-16gb', label: 'Memorystore for Valkey · 16 GB Cluster', shortSpec: 'Valkey 16 GB', tfValue: 'STANDARD_HA', memGb: 16, capacityRps: 75000, latencyMs: 0.50, perUnitUsd: 420 },
      { id: 'valkey-64gb', label: 'Memorystore Cluster · 64 GB Extreme', shortSpec: 'Cluster 64 GB', tfValue: 'STANDARD_HA', memGb: 64, capacityRps: 190000, latencyMs: 0.35, perUnitUsd: 1180 },
    ],
    fields: [
      {
        key: 'evictionPolicy',
        label: 'Eviction Policy',
        type: 'select',
        defaultValue: 'allkeys-lru',
        options: [
          { value: 'allkeys-lru', label: 'allkeys-lru (Recommended Cache)' },
          { value: 'volatile-ttl', label: 'volatile-ttl (Strict TTL Expiry)' },
          { value: 'noeviction', label: 'noeviction (Session Store)' },
        ],
      },
    ],
  },

  edge_cdn: {
    skuLabel: 'Cloud CDN Cache Mode',
    unitNoun: 'Edge PoP Shield',
    skus: [
      { id: 'cdn-static', label: 'CACHE_ALL_STATIC (Assets & Media)', shortSpec: 'Static Edge Cache', tfValue: 'CACHE_ALL_STATIC', capacityRps: 60000, latencyMs: 1.8, perUnitUsd: 20, isDefault: true },
      { id: 'cdn-force', label: 'FORCE_CACHE_ALL (Aggressive API + Edge Microcache)', shortSpec: 'Aggressive Edge', tfValue: 'FORCE_CACHE_ALL', capacityRps: 90000, latencyMs: 1.3, perUnitUsd: 35 },
    ],
    fields: [
      {
        key: 'negativeCaching',
        label: 'Negative Caching (Cache 404/429 at Google Edge)',
        type: 'toggle',
        defaultValue: true,
      },
    ],
  },

  load_balancer: {
    skuLabel: 'Load Balancer & Network Tier',
    unitNoun: 'Forwarding Rules',
    skus: [
      { id: 'lb-premium-global', label: 'Premium Network Tier (Global Anycast GFE)', shortSpec: 'Premium Anycast', tfValue: 'PREMIUM', capacityRps: 50000, latencyMs: 2.2, perUnitUsd: 25, isDefault: true },
      { id: 'lb-standard-reg', label: 'Standard Network Tier (Regional ISP Transit, -35% cost)', shortSpec: 'Standard Tier', tfValue: 'STANDARD', capacityRps: 30000, latencyMs: 14.5, perUnitUsd: 16 },
    ],
    fields: [
      {
        key: 'protocol',
        label: 'Client & Backend Protocol',
        type: 'select',
        defaultValue: 'HTTP2',
        options: [
          { value: 'HTTP2', label: 'HTTPS / HTTP/2 Multiplexed' },
          { value: 'HTTP3_QUIC', label: 'HTTP/3 QUIC (-20% handshake latency)' },
          { value: 'GRPC', label: 'gRPC Mutual-TLS Streaming' },
        ],
      },
    ],
  },

  cloud_armor: {
    skuLabel: 'Cloud Armor Protection Tier',
    unitNoun: 'Security Policies',
    skus: [
      { id: 'armor-standard', label: 'Cloud Armor Standard ($25/mo · L3/L4 + Basic Rules, 90% L7 scrub)', shortSpec: 'Standard WAF', tfValue: 'STANDARD', capacityRps: 80000, latencyMs: 1.5, scrubRate: 0.90, perUnitUsd: 25 },
      { id: 'armor-enterprise', label: 'Cloud Armor Enterprise ($290/mo · Adaptive ML L7 Scrub 99.6%)', shortSpec: 'Enterprise ML WAF', tfValue: 'MANAGED_PROTECTION_PLUS', capacityRps: 120000, latencyMs: 1.3, scrubRate: 0.996, perUnitUsd: 290, isDefault: true },
    ],
    fields: [
      {
        key: 'rateLimitMode',
        label: 'Per-IP Rate Limiting & Bot reCAPTCHA',
        type: 'select',
        defaultValue: 'adaptive',
        options: [
          { value: 'adaptive', label: 'Adaptive Protection Auto-Deploy Rules' },
          { value: 'strict-throttle', label: 'Strict 500 req/min IP Throttle' },
        ],
      },
    ],
  },

  vertex_llm: {
    skuLabel: 'Model / Accelerator Instance Type',
    unitNoun: 'Provisioned Units / Nodes',
    skus: [
      { id: 'gemini-flash-lite', label: 'Gemini 2.5 Flash-Lite (Ultra-Fast Low-Cost API)', shortSpec: 'Gemini 2.5 Flash-Lite', tfValue: 'gemini-2.5-flash-lite', capacityRps: 680, latencyMs: 24.0, perUnitUsd: 140 },
      { id: 'gemini-flash', label: 'Gemini 2.5 Flash (Provisioned Throughput GSU)', shortSpec: 'Gemini 2.5 Flash', tfValue: 'gemini-2.5-flash', capacityRps: 290, latencyMs: 46.0, perUnitUsd: 850, isDefault: true },
      { id: 'gemini-pro', label: 'Gemini 2.5 Pro (Deep Reasoning GSU)', shortSpec: 'Gemini 2.5 Pro', tfValue: 'gemini-2.5-pro', capacityRps: 120, latencyMs: 96.0, perUnitUsd: 1950 },
      { id: 'g2-l4-gpu', label: 'g2-standard-8 (1× NVIDIA L4 24GB GPU)', shortSpec: '1× NVIDIA L4 GPU', tfValue: 'g2-standard-8', capacityRps: 145, latencyMs: 52.0, perUnitUsd: 560 },
      { id: 'tpu-v5e-8', label: 'Cloud TPU v5e-8 Pod Slice (128 GB HBM)', shortSpec: 'TPU v5e-8 Slice', tfValue: 'ct5lp-hightpu-8t', capacityRps: 460, latencyMs: 31.0, perUnitUsd: 2250 },
      { id: 'a3-h100-8g', label: 'a3-highgpu-8g (8× NVIDIA H100 80GB GPUs)', shortSpec: '8× H100 80GB', tfValue: 'a3-highgpu-8g', capacityRps: 1150, latencyMs: 19.0, perUnitUsd: 6800 },
    ],
    fields: [
      {
        key: 'agentProfile',
        label: 'Agent & Prompt Workflow Profile',
        type: 'select',
        defaultValue: 'rag-grounded',
        options: [
          { value: 'single-turn', label: 'Single-Turn Chat / Tool Call (1.0 step · 420 out tok)' },
          { value: 'rag-grounded', label: 'RAG Grounded Search (1.8 steps · 650 out tok)' },
          { value: 'agentic-loop', label: 'Multi-Turn Agentic Loop (5.5 steps · 1,900 out tok)' },
          { value: 'deep-research', label: 'Deep Research Synthesis (12.0 steps · 4,800 out tok)' },
        ],
      },
      {
        key: 'contextWindow',
        label: 'Prompt Context Window',
        type: 'select',
        defaultValue: '4k',
        options: [
          { value: '4k', label: '4K Tokens (Standard Chat / Tool Call)' },
          { value: '32k', label: '32K Tokens (RAG Document Grounding · 1.6× KV load)' },
          { value: '128k', label: '128K Tokens (Long Context · 2.8× KV load)' },
        ],
      },
      {
        key: 'continuousBatching',
        label: 'Dynamic Continuous Batching & Prefix Caching (+40% RPS)',
        type: 'toggle',
        defaultValue: true,
      },
      {
        key: 'cmekEnabled',
        label: 'Cloud KMS Customer-Managed Key (CMEK)',
        type: 'toggle',
        defaultValue: false,
      },
      {
        key: 'vpcScPerimeter',
        label: 'VPC Service Controls (VPC-SC) Perimeter',
        type: 'toggle',
        defaultValue: false,
      },
    ],
  },

  messaging_queue: {
    skuLabel: 'Throughput & Delivery Profile',
    unitNoun: 'Topic Partitions',
    skus: [
      { id: 'pubsub-standard', label: 'Standard Global Pub/Sub Topic', shortSpec: 'Global Topic', tfValue: 'STANDARD', capacityRps: 45000, latencyMs: 3.5, perUnitUsd: 35, isDefault: true },
      { id: 'pubsub-lite-zonal', label: 'High-Volume Zonal Reservation (-50% cost)', shortSpec: 'Zonal Reservation', tfValue: 'ZONAL', capacityRps: 65000, latencyMs: 2.8, perUnitUsd: 18 },
    ],
    fields: [
      {
        key: 'deliveryType',
        label: 'Subscription Delivery Mode',
        type: 'select',
        defaultValue: 'PULL',
        options: [
          { value: 'PULL', label: 'StreamingPull Workers (Highest Throughput)' },
          { value: 'PUSH', label: 'HTTPS Push to Cloud Run' },
          { value: 'BIGQUERY', label: 'Direct BigQuery Zero-ETL Write' },
        ],
      },
      {
        key: 'deadLetterQueue',
        label: 'Dead-Letter Queue (DLQ) Poison-Message Isolation',
        type: 'toggle',
        defaultValue: true,
      },
    ],
  },

  analytics_warehouse: {
    skuLabel: 'Capacity & Edition',
    unitNoun: 'Slot / Worker Units',
    skus: [
      { id: 'bq-ondemand', label: 'Serverless On-Demand / Streaming API', shortSpec: 'On-Demand Slots', tfValue: 'STANDARD', capacityRps: 30000, latencyMs: 20.0, perUnitUsd: 120, isDefault: true },
      { id: 'bq-enterprise-200', label: 'Enterprise Edition (200 Autoscaling Slots)', shortSpec: '200 Slots Ent.', tfValue: 'ENTERPRISE', capacityRps: 60000, latencyMs: 14.0, perUnitUsd: 540 },
    ],
    fields: [
      {
        key: 'lifecycleTier',
        label: 'Storage Lifecycle & Retention Tier',
        type: 'select',
        defaultValue: '',
        options: [
          { value: 'hot-standard', label: 'Standard / Active Logical ($20/TB/mo)' },
          { value: 'warm-nearline', label: 'Nearline 30-Day Warm ($10/TB/mo)' },
          { value: 'autoclass-tiered', label: 'Autoclass Blended Lifecycle ($7.50/TB/mo)' },
          { value: 'coldline-90d', label: 'Coldline 90-Day Cold ($4/TB/mo)' },
          { value: 'archive-365d', label: 'Archive 365-Day Compliance ($1.20/TB/mo)' },
        ],
      },
      {
        key: 'cmekEnabled',
        label: 'Cloud KMS Customer-Managed Key (CMEK)',
        type: 'toggle',
        defaultValue: false,
      },
      {
        key: 'vpcScPerimeter',
        label: 'VPC Service Controls (VPC-SC) Perimeter',
        type: 'toggle',
        defaultValue: false,
      },
    ],
  },

  traffic_source: {
    skuLabel: 'Client Traffic Profile',
    unitNoun: 'Traffic Generators',
    skus: [
      { id: 'payload-4kb', label: '4 KB Lightweight JSON / Mobile RPC', shortSpec: '4 KB JSON', payloadKb: 4, capacityRps: 100000, latencyMs: 0, perUnitUsd: 0 },
      { id: 'payload-18kb', label: '18 KB Web / REST API Payload', shortSpec: '18 KB Web API', payloadKb: 18, capacityRps: 100000, latencyMs: 0, perUnitUsd: 0, isDefault: true },
      { id: 'payload-96kb', label: '96 KB Rich Media / RAG Document Payload (High Egress!)', shortSpec: '96 KB Rich Payload', payloadKb: 96, capacityRps: 100000, latencyMs: 0, perUnitUsd: 0 },
    ],
    fields: [
      {
        key: 'protocol',
        label: 'Client Connection Type',
        type: 'select',
        defaultValue: 'https',
        options: [
          { value: 'https', label: 'HTTPS Browser / Mobile Clients' },
          { value: 'grpc', label: 'Persistent gRPC / WebSocket Streams' },
        ],
      },
    ],
  },

  external_api: {
    skuLabel: 'Partner Rate-Limit Tier',
    unitNoun: 'Webhook Endpoints',
    skus: [
      { id: 'ext-strict-150', label: 'Strict Partner Quota (150 RPS · 140 ms SLA)', shortSpec: '150 RPS Quota', capacityRps: 150, latencyMs: 140.0, perUnitUsd: 0 },
      { id: 'ext-std-450', label: 'Standard SaaS Webhook (450 RPS · 85 ms SLA)', shortSpec: '450 RPS Quota', capacityRps: 450, latencyMs: 85.0, perUnitUsd: 50, isDefault: true },
      { id: 'ext-ent-2500', label: 'Enterprise Dedicated SLA (2,500 RPS · 40 ms)', shortSpec: '2,500 RPS Ent.', capacityRps: 2500, latencyMs: 40.0, perUnitUsd: 450 },
    ],
    fields: [],
  },
};

export function getServiceSkuFamily(serviceId) {
  const svc = GCP_SERVICE_MAP[serviceId];
  if (!svc) return GCP_SKU_FAMILIES.serverless_run;
  return GCP_SKU_FAMILIES[svc.skuFamily] || GCP_SKU_FAMILIES.serverless_run;
}

/**
 * Resolves exact real-time capacity, latency, connection ceiling, cold-start penalty,
 * and monthly GCP price for a node from its selected instance SKU + service-specific config!
 */
export function resolveNodeSkuSpecs(node) {
  const svc = GCP_SERVICE_MAP[node.serviceId] || GCP_SERVICE_MAP['cloud-run'];
  const family = GCP_SKU_FAMILIES[svc.skuFamily];
  const cfg = node.config || {};

  let activeSku = null;
  let refSku = null;
  if (family && family.skus.length > 0) {
    refSku =
      family.skus.find((s) => s.id === svc.defaultSkuId) ||
      family.skus.find((s) => s.isDefault) ||
      family.skus[0];
    activeSku =
      family.skus.find((s) => s.id === node.skuId) ||
      refSku;
  }

  const capRatio = activeSku && refSku && refSku.capacityRps > 0 ? activeSku.capacityRps / refSku.capacityRps : 1;
  const latRatio = activeSku && refSku && refSku.latencyMs > 0 ? activeSku.latencyMs / refSku.latencyMs : 1;
  const costRatio = activeSku && refSku && refSku.perUnitUsd > 0 ? activeSku.perUnitUsd / refSku.perUnitUsd : 1;

  let capacityPerUnitRps = svc.capacityPerUnitRps * capRatio;
  let baseLatencyMs = refSku?.latencyMs === 0 ? svc.baseLatencyMs : svc.baseLatencyMs * latRatio;
  let coldStartPenaltyMs = activeSku?.coldMs ?? svc.coldStartPenaltyMs;
  let maxConnectionsPerUnit = activeSku?.maxConns ?? svc.maxConnectionsPerUnit;
  let monthlyBaseUsd = svc.monthlyBaseUsd;
  let monthlyPerUnitUsd =
    refSku && refSku.perUnitUsd === 0
      ? (activeSku?.perUnitUsd ?? svc.monthlyPerUnitUsd)
      : svc.monthlyPerUnitUsd * costRatio;
  let perMillionReqUsd = svc.perMillionReqUsd;
  let ddosScrubRate = activeSku?.scrubRate ?? 0.994;
  let payloadKb = activeSku?.payloadKb ?? svc.payloadKb;
  let isGlobalEffective = svc.isGlobalService;
  let shortSpec = activeSku?.shortSpec || svc.shortName;

  // 1. Compute Engine modifiers
  if (svc.skuFamily === 'compute_vm') {
    if (cfg.provisioning === 'cud-1yr') monthlyPerUnitUsd *= 0.63;
    else if (cfg.provisioning === 'cud-3yr') monthlyPerUnitUsd *= 0.45;
    else if (cfg.provisioning === 'spot') {
      monthlyPerUnitUsd *= 0.30;
      baseLatencyMs *= 1.18;
    }
    if (cfg.diskType === 'hyperdisk') {
      capacityPerUnitRps *= 1.15;
      baseLatencyMs *= 0.88;
      monthlyPerUnitUsd += 18;
    }
  }

  // 2. GKE modifiers
  if (svc.skuFamily === 'gke_cluster') {
    if (cfg.clusterMode === 'standard-zonal') monthlyBaseUsd = 0;
    if (cfg.spotNodes) {
      monthlyPerUnitUsd *= 0.35;
      baseLatencyMs *= 1.12;
    }
  }

  // 3. Cloud Run / Serverless modifiers
  if (svc.skuFamily === 'serverless_run') {
    const conc = Number(cfg.concurrency || 80);
    if (conc === 1) capacityPerUnitRps *= 0.28;
    else if (conc === 40) capacityPerUnitRps *= 0.78;
    else if (conc === 250) capacityPerUnitRps *= 1.35;

    if (cfg.cpuAllocation === 'always-on') {
      baseLatencyMs *= 0.82;
      coldStartPenaltyMs *= 0.45;
      monthlyPerUnitUsd *= 1.30;
    }
  }

  // 4. Cloud SQL modifiers
  if (svc.skuFamily === 'cloud_sql') {
    if (cfg.dbEngine === 'SQLSERVER_2022') monthlyPerUnitUsd *= 1.35;
    const haMult = cfg.haMode === 'REGIONAL' ? 2.0 : 1.0;
    const replicas = Number(cfg.readReplicas || 0);
    capacityPerUnitRps *= 1 + replicas * 0.72;
    monthlyPerUnitUsd = monthlyPerUnitUsd * haMult + monthlyPerUnitUsd * replicas * 0.85;
    if (cfg.connectionPooler) {
      maxConnectionsPerUnit *= 3.0;
      baseLatencyMs *= 0.92;
    }
    if (cfg.haMode === 'REGIONAL') shortSpec = `${shortSpec} · HA`;
    if (replicas > 0) shortSpec = `${shortSpec} +${replicas}R`;
  }

  // 5. AlloyDB modifiers
  if (svc.skuFamily === 'alloy_db') {
    const rp = Number(cfg.readPoolNodes || 0);
    capacityPerUnitRps *= 1 + rp * 0.75;
    monthlyPerUnitUsd *= 1 + rp * 0.45;
    if (cfg.columnarEngine) baseLatencyMs *= 0.80;
  }

  // 6. Cloud Spanner modifiers
  if (svc.skuFamily === 'spanner_db') {
    const topo = cfg.spannerTopology || 'multi-region';
    if (topo === 'regional') {
      isGlobalEffective = false;
      baseLatencyMs *= 0.76;
      monthlyPerUnitUsd *= 0.72;
      shortSpec = `${shortSpec} · Regional`;
    } else if (topo === 'dual-region') {
      isGlobalEffective = true;
      monthlyPerUnitUsd *= 0.90;
      shortSpec = `${shortSpec} · Dual-Reg`;
    } else {
      isGlobalEffective = true;
      shortSpec = `${shortSpec} · Multi-Reg`;
    }
  }

  // 7. Load Balancer modifiers
  if (svc.skuFamily === 'load_balancer') {
    if (cfg.protocol === 'HTTP3_QUIC') baseLatencyMs *= 0.82;
    if (cfg.protocol === 'GRPC') capacityPerUnitRps *= 1.15;
  }

  // 8. Vertex AI / TPU / GPU LLM modifiers
  if (svc.skuFamily === 'vertex_llm') {
    if (cfg.contextWindow === '32k') {
      capacityPerUnitRps *= 0.64;
      baseLatencyMs *= 1.55;
    } else if (cfg.contextWindow === '128k') {
      capacityPerUnitRps *= 0.36;
      baseLatencyMs *= 2.65;
    }
    if (cfg.continuousBatching !== false) {
      capacityPerUnitRps *= 1.35;
    }
  }

  return {
    sku: activeSku,
    family,
    shortSpec,
    capacityPerUnitRps: Math.max(10, Math.round(capacityPerUnitRps)),
    baseLatencyMs: Number(baseLatencyMs.toFixed(2)),
    coldStartPenaltyMs: Math.round(coldStartPenaltyMs),
    maxConnectionsPerUnit: Math.round(maxConnectionsPerUnit),
    monthlyBaseUsd: Math.round(monthlyBaseUsd),
    monthlyPerUnitUsd: Math.round(monthlyPerUnitUsd),
    perMillionReqUsd,
    ddosScrubRate,
    payloadKb,
    isGlobalEffective,
  };
}

export const GCP_SERVICES = [];
export const GCP_SERVICE_MAP = {};

export function registerGcpService(spec) {
  const cat = GCP_CATEGORY_MAP[spec.category] || GCP_CATEGORIES[3];
  const familyKey = spec.skuFamily || _inferDefaultSkuFamily(spec.behavior, spec.id);
  const family = GCP_SKU_FAMILIES[familyKey];
  const defaultSku = family?.skus.find((s) => s.isDefault) || family?.skus[0] || null;
  const defaultConfig = {};
  if (family?.fields) {
    for (const f of family.fields) {
      defaultConfig[f.key] = f.defaultValue;
    }
  }

  const normalized = {
    id: spec.id,
    name: spec.name,
    shortName: spec.shortName || spec.name,
    category: spec.category,
    color: spec.color || cat.color,
    glyph: spec.glyph || 'hex',
    behavior: spec.behavior || 'CONTAINER_K8S',
    skuFamily: familyKey,
    defaultSkuId: spec.defaultSkuId || defaultSku?.id || 'default',
    defaultConfig: { ...defaultConfig, ...(spec.defaultConfig || {}) },
    defaultRegion: spec.defaultRegion || 'us-central1',
    isGlobalService: Boolean(spec.isGlobalService),
    defaultPumpRps: spec.defaultPumpRps ?? 0,
    baseLatencyMs: spec.baseLatencyMs ?? defaultSku?.latencyMs ?? 8.0,
    capacityPerUnitRps: spec.capacityPerUnitRps ?? defaultSku?.capacityRps ?? 750,
    defaultUnits: spec.defaultUnits ?? 2,
    minUnits: spec.minUnits ?? 1,
    maxUnits: spec.maxUnits ?? 16,
    autoscaleSpinupSec: spec.autoscaleSpinupSec ?? 10.0,
    coldStartPenaltyMs: spec.coldStartPenaltyMs ?? defaultSku?.coldMs ?? 0,
    contentionExponent: spec.contentionExponent ?? 1.8,
    maxConnectionsPerUnit: spec.maxConnectionsPerUnit ?? defaultSku?.maxConns ?? 0,
    defaultHitRate: spec.defaultHitRate ?? 0,
    payloadKb: spec.payloadKb ?? 18,
    monthlyBaseUsd: spec.monthlyBaseUsd ?? 0,
    monthlyPerUnitUsd: spec.monthlyPerUnitUsd ?? defaultSku?.perUnitUsd ?? 120,
    perMillionReqUsd: spec.perMillionReqUsd ?? 0.2,
    terraformResource: spec.terraformResource || 'google_cloud_run_v2_service',
    description: spec.description || '',
  };
  GCP_SERVICES.push(normalized);
  GCP_SERVICE_MAP[normalized.id] = normalized;
  return normalized;
}

function _inferDefaultSkuFamily(behavior, id) {
  if (behavior === 'SOURCE_CLEAN' || behavior === 'SOURCE_DDOS') return 'traffic_source';
  if (id === 'compute-engine' || behavior === 'VM_MIG') return 'compute_vm';
  if (id === 'gke-autopilot' || behavior === 'CONTAINER_K8S') return 'gke_cluster';
  if (behavior === 'SERVERLESS') return 'serverless_run';
  if (id === 'alloydb') return 'alloy_db';
  if (behavior === 'RELATIONAL_DB') return 'cloud_sql';
  if (id === 'cloud-spanner') return 'spanner_db';
  if (behavior === 'GLOBAL_DB') return 'nosql_global';
  if (behavior === 'MEM_CACHE') return 'memorystore_cache';
  if (behavior === 'EDGE_CACHE') return 'edge_cdn';
  if (behavior === 'EDGE_LB') return 'load_balancer';
  if (behavior === 'WAF_SHIELD') return 'cloud_armor';
  if (behavior === 'AI_ACCELERATOR') return 'vertex_llm';
  if (behavior === 'ASYNC_QUEUE') return 'messaging_queue';
  return 'analytics_warehouse';
}

// ============================================================================
// 1. END USERS & TRAFFIC GENERATORS (Google Slate & Semantic Accents)
// ============================================================================
[
  {
    id: 'end-users-web',
    name: 'Web & Mobile End Users',
    shortName: 'End Users',
    category: 'sources',
    color: '#5f6368',
    glyph: 'users',
    behavior: 'SOURCE_CLEAN',
    skuFamily: 'traffic_source',
    defaultRegion: 'global',
    isGlobalService: true,
    defaultPumpRps: 2400,
    baseLatencyMs: 0,
    capacityPerUnitRps: 100000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 1,
    monthlyPerUnitUsd: 0,
    perMillionReqUsd: 0,
    terraformResource: 'external_traffic_source',
    description: 'Pumps live user HTTP/gRPC traffic into connected Google Cloud edge & load balancer endpoints.',
  },
  {
    id: 'viral-flash-crowd',
    name: 'Flash-Sale / Viral Surge',
    shortName: 'Flash Crowd',
    category: 'sources',
    color: '#1a73e8',
    glyph: 'bolt',
    behavior: 'SOURCE_CLEAN',
    skuFamily: 'traffic_source',
    defaultRegion: 'global',
    isGlobalService: true,
    defaultPumpRps: 6200,
    baseLatencyMs: 0,
    capacityPerUnitRps: 100000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 1,
    monthlyPerUnitUsd: 0,
    perMillionReqUsd: 0,
    terraformResource: 'external_traffic_source',
    description: 'High-concurrency burst source testing Cloud Run cold-starts, GKE HPA lag, and DB connection limits.',
  },
  {
    id: 'iot-telemetry',
    name: 'IoT / Mobile Event Stream',
    shortName: 'IoT Fleet',
    category: 'sources',
    color: '#34a853',
    glyph: 'iot',
    behavior: 'SOURCE_CLEAN',
    skuFamily: 'traffic_source',
    defaultSkuId: 'payload-4kb',
    defaultRegion: 'global',
    isGlobalService: true,
    defaultPumpRps: 4200,
    baseLatencyMs: 0,
    capacityPerUnitRps: 100000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 1,
    payloadKb: 4,
    monthlyPerUnitUsd: 0,
    perMillionReqUsd: 0,
    terraformResource: 'external_iot_fleet',
    description: 'Continuous lightweight MQTT/HTTPS device telemetry stream ideal for Pub/Sub → Dataflow → BigQuery.',
  },
  {
    id: 'ddos-botnet',
    name: 'DDoS / Credential Botnet',
    shortName: 'DDoS Botnet',
    category: 'sources',
    color: '#ea4335',
    glyph: 'skull',
    behavior: 'SOURCE_DDOS',
    skuFamily: 'traffic_source',
    defaultRegion: 'global',
    isGlobalService: true,
    defaultPumpRps: 5500,
    baseLatencyMs: 0,
    capacityPerUnitRps: 100000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 1,
    monthlyPerUnitUsd: 0,
    perMillionReqUsd: 0,
    terraformResource: 'simulated_attack_source',
    description: 'Volumetric L7 flood that overwhelms unguarded GKE/SQL backends unless scrubbed by Cloud Armor.',
  },

  // ============================================================================
  // 2. NETWORKING & GLOBAL EDGE (Google Cloud Blue #4285f4)
  // ============================================================================
  {
    id: 'cloud-load-balancing',
    name: 'Cloud Load Balancing (Global XLB)',
    shortName: 'Global LB',
    category: 'networking',
    color: '#4285f4',
    glyph: 'lb',
    behavior: 'EDGE_LB',
    skuFamily: 'load_balancer',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 2.2,
    capacityPerUnitRps: 50000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 4,
    autoscaleSpinupSec: 0.5,
    monthlyBaseUsd: 18,
    monthlyPerUnitUsd: 25,
    perMillionReqUsd: 0.14,
    terraformResource: 'google_compute_global_forwarding_rule',
    description: 'Anycast Global External Application Load Balancer at 180+ Google Edge PoPs with instant multi-region failover.',
  },
  {
    id: 'regional-nlb',
    name: 'Regional Network Load Balancer',
    shortName: 'Regional NLB',
    category: 'networking',
    color: '#4285f4',
    glyph: 'lb',
    behavior: 'EDGE_LB',
    skuFamily: 'load_balancer',
    baseLatencyMs: 0.9,
    capacityPerUnitRps: 35000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 4,
    autoscaleSpinupSec: 0.5,
    monthlyBaseUsd: 18,
    monthlyPerUnitUsd: 18,
    perMillionReqUsd: 0.08,
    terraformResource: 'google_compute_forwarding_rule',
    description: 'Maglev-powered regional L4 passthrough load balancer for low-latency TCP/UDP.',
  },
  {
    id: 'cloud-cdn',
    name: 'Cloud CDN',
    shortName: 'Cloud CDN',
    category: 'networking',
    color: '#4285f4',
    glyph: 'cdn',
    behavior: 'EDGE_CACHE',
    skuFamily: 'edge_cdn',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 1.8,
    capacityPerUnitRps: 60000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    defaultHitRate: 0.76,
    monthlyBaseUsd: 15,
    monthlyPerUnitUsd: 20,
    perMillionReqUsd: 0.08,
    terraformResource: 'google_compute_backend_service',
    description: 'Caches static & cacheable API responses at Google Edge PoPs, offloading 76% of origin traffic.',
  },
  {
    id: 'apigee-gateway',
    name: 'Apigee API Management',
    shortName: 'Apigee API',
    category: 'networking',
    color: '#4285f4',
    glyph: 'gateway',
    behavior: 'EDGE_LB',
    skuFamily: 'load_balancer',
    baseLatencyMs: 4.5,
    capacityPerUnitRps: 6000,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 12,
    autoscaleSpinupSec: 6.0,
    monthlyBaseUsd: 180,
    monthlyPerUnitUsd: 140,
    perMillionReqUsd: 1.2,
    terraformResource: 'google_apigee_instance',
    description: 'Enterprise API Gateway with OAuth2/JWT verification, quota enforcement, and monetization.',
  },
  {
    id: 'cloud-dns',
    name: 'Cloud DNS',
    shortName: 'Cloud DNS',
    category: 'networking',
    color: '#4285f4',
    glyph: 'globe',
    behavior: 'EDGE_LB',
    skuFamily: 'load_balancer',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 0.8,
    capacityPerUnitRps: 100000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    monthlyBaseUsd: 8,
    monthlyPerUnitUsd: 12,
    perMillionReqUsd: 0.4,
    terraformResource: 'google_dns_managed_zone',
    description: '100% SLA Anycast authoritative DNS with geo-routing and health-checked failover policies.',
  },
  {
    id: 'cloud-interconnect',
    name: 'Dedicated Interconnect',
    shortName: 'Interconnect',
    category: 'networking',
    color: '#4285f4',
    glyph: 'link',
    behavior: 'EDGE_LB',
    skuFamily: 'load_balancer',
    defaultRegion: 'on-prem',
    baseLatencyMs: 3.4,
    capacityPerUnitRps: 22000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 4,
    monthlyBaseUsd: 320,
    monthlyPerUnitUsd: 180,
    perMillionReqUsd: 0.05,
    terraformResource: 'google_compute_interconnect_attachment',
    description: '10/100 Gbps private VLAN attachment bridging on-premises data centers to Google VPC.',
  },
  {
    id: 'cloud-nat',
    name: 'Cloud NAT & Cloud Router',
    shortName: 'Cloud NAT',
    category: 'networking',
    color: '#4285f4',
    glyph: 'link',
    behavior: 'EDGE_LB',
    skuFamily: 'load_balancer',
    baseLatencyMs: 1.1,
    capacityPerUnitRps: 30000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 4,
    monthlyBaseUsd: 32,
    monthlyPerUnitUsd: 24,
    perMillionReqUsd: 0.06,
    terraformResource: 'google_compute_router_nat',
    description: 'Software-defined Andromeda egress NAT without single-VM proxy bottlenecks.',
  },

  // ============================================================================
  // 3. SECURITY & IDENTITY (Google Red #ea4335)
  // ============================================================================
  {
    id: 'cloud-armor',
    name: 'Google Cloud Armor',
    shortName: 'Cloud Armor',
    category: 'security',
    color: '#ea4335',
    glyph: 'shield',
    behavior: 'WAF_SHIELD',
    skuFamily: 'cloud_armor',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 1.4,
    capacityPerUnitRps: 90000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    autoscaleSpinupSec: 0.2,
    monthlyBaseUsd: 25,
    monthlyPerUnitUsd: 290,
    perMillionReqUsd: 0.75,
    terraformResource: 'google_compute_security_policy',
    description: 'Edge DDoS & OWASP WAF shield scrubbing volumetric L7 attacks before they touch GKE or Cloud Run.',
  },
  {
    id: 'cloud-iap',
    name: 'Identity-Aware Proxy (IAP)',
    shortName: 'Cloud IAP',
    category: 'security',
    color: '#ea4335',
    glyph: 'lock',
    behavior: 'WAF_SHIELD',
    skuFamily: 'cloud_armor',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 3.2,
    capacityPerUnitRps: 35000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    monthlyBaseUsd: 10,
    monthlyPerUnitUsd: 25,
    perMillionReqUsd: 0.1,
    terraformResource: 'google_iap_web_iam_binding',
    description: 'BeyondCorp Zero-Trust identity verification gating access to internal apps.',
  },
  {
    id: 'secret-manager',
    name: 'Secret Manager',
    shortName: 'Secrets',
    category: 'security',
    color: '#ea4335',
    glyph: 'lock',
    behavior: 'GLOBAL_DB',
    skuFamily: 'nosql_global',
    defaultSkuId: 'nosql-starter',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 2.8,
    capacityPerUnitRps: 15000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    monthlyBaseUsd: 6,
    monthlyPerUnitUsd: 6,
    terraformResource: 'google_secret_manager_secret',
    description: 'Encrypted credential, API key, and TLS certificate vault.',
  },
  {
    id: 'cloud-kms',
    name: 'Cloud KMS (HSM)',
    shortName: 'Cloud KMS',
    category: 'security',
    color: '#ea4335',
    glyph: 'lock',
    behavior: 'GLOBAL_DB',
    skuFamily: 'nosql_global',
    defaultSkuId: 'nosql-starter',
    baseLatencyMs: 2.5,
    capacityPerUnitRps: 20000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    monthlyBaseUsd: 10,
    monthlyPerUnitUsd: 8,
    terraformResource: 'google_kms_crypto_key',
    description: 'FIPS 140-2 Level 3 Hardware Security Module envelope encryption.',
  },

  // ============================================================================
  // 4. COMPUTE, CONTAINERS & SERVERLESS (Google Cloud Blue #4285f4)
  // ============================================================================
  {
    id: 'cloud-run',
    name: 'Cloud Run',
    shortName: 'Cloud Run',
    category: 'compute',
    color: '#4285f4',
    glyph: 'run',
    behavior: 'SERVERLESS',
    skuFamily: 'serverless_run',
    baseLatencyMs: 14.0,
    capacityPerUnitRps: 420,
    defaultUnits: 2,
    minUnits: 0,
    maxUnits: 40,
    autoscaleSpinupSec: 1.8,
    coldStartPenaltyMs: 420,
    monthlyBaseUsd: 0,
    monthlyPerUnitUsd: 52,
    perMillionReqUsd: 0.4,
    terraformResource: 'google_cloud_run_v2_service',
    description: 'Serverless containers with request-concurrency autoscaling. Choose vCPU/RAM & set min_instances ≥ 1 to prevent cold-starts.',
  },
  {
    id: 'gke-autopilot',
    name: 'Google Kubernetes Engine (GKE)',
    shortName: 'GKE Cluster',
    category: 'compute',
    color: '#4285f4',
    glyph: 'k8s',
    behavior: 'CONTAINER_K8S',
    skuFamily: 'gke_cluster',
    baseLatencyMs: 11.2,
    capacityPerUnitRps: 680,
    defaultUnits: 3,
    minUnits: 2,
    maxUnits: 32,
    autoscaleSpinupSec: 12.0,
    monthlyBaseUsd: 73,
    monthlyPerUnitUsd: 135,
    perMillionReqUsd: 0.05,
    terraformResource: 'google_container_cluster',
    description: 'Managed Kubernetes with Horizontal Pod Autoscaler (~12s pod spin-up) and selectable Pod/Node classes.',
  },
  {
    id: 'compute-engine',
    name: 'Compute Engine (VM / MIG)',
    shortName: 'Compute Engine',
    category: 'compute',
    color: '#4285f4',
    glyph: 'vm',
    behavior: 'VM_MIG',
    skuFamily: 'compute_vm',
    baseLatencyMs: 10.0,
    capacityPerUnitRps: 820,
    defaultUnits: 2,
    minUnits: 2,
    maxUnits: 24,
    autoscaleSpinupSec: 28.0,
    monthlyBaseUsd: 0,
    monthlyPerUnitUsd: 98,
    perMillionReqUsd: 0.0,
    terraformResource: 'google_compute_region_instance_group_manager',
    description: 'Managed VM Instance Group with selectable E2, N2, and C3 machine types, CUD/Spot discounts, and Hyperdisk.',
  },
  {
    id: 'cloud-functions',
    name: 'Cloud Run Functions',
    shortName: 'Functions',
    category: 'compute',
    color: '#4285f4',
    glyph: 'bolt',
    behavior: 'SERVERLESS',
    skuFamily: 'serverless_run',
    defaultSkuId: 'cr-05c-512m',
    baseLatencyMs: 18.0,
    capacityPerUnitRps: 260,
    defaultUnits: 1,
    minUnits: 0,
    maxUnits: 50,
    autoscaleSpinupSec: 1.5,
    coldStartPenaltyMs: 310,
    monthlyBaseUsd: 0,
    monthlyPerUnitUsd: 20,
    perMillionReqUsd: 0.4,
    terraformResource: 'google_cloudfunctions2_function',
    description: 'Event-driven FaaS functions for webhooks, Pub/Sub triggers, and lightweight APIs.',
  },
  {
    id: 'app-engine',
    name: 'App Engine',
    shortName: 'App Engine',
    category: 'compute',
    color: '#4285f4',
    glyph: 'run',
    behavior: 'SERVERLESS',
    skuFamily: 'serverless_run',
    baseLatencyMs: 15.0,
    capacityPerUnitRps: 450,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 24,
    autoscaleSpinupSec: 6.0,
    coldStartPenaltyMs: 250,
    monthlyBaseUsd: 0,
    monthlyPerUnitUsd: 52,
    terraformResource: 'google_app_engine_application',
    description: 'Managed PaaS web application runtime with built-in traffic splitting.',
  },

  // ============================================================================
  // 5. CACHING, MESSAGING & EVENTING
  // ============================================================================
  {
    id: 'memorystore-redis',
    name: 'Memorystore (Redis / Valkey)',
    shortName: 'Memorystore',
    category: 'messaging',
    color: '#1a73e8',
    glyph: 'cache',
    behavior: 'MEM_CACHE',
    skuFamily: 'memorystore_cache',
    baseLatencyMs: 0.85,
    capacityPerUnitRps: 18000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 6,
    autoscaleSpinupSec: 8.0,
    defaultHitRate: 0.86,
    monthlyBaseUsd: 45,
    monthlyPerUnitUsd: 165,
    perMillionReqUsd: 0.0,
    terraformResource: 'google_redis_instance',
    description: 'Sub-millisecond in-memory Redis/Valkey cache offloading 86%+ of DB reads.',
  },
  {
    id: 'pubsub',
    name: 'Cloud Pub/Sub',
    shortName: 'Pub/Sub',
    category: 'messaging',
    color: '#1a73e8',
    glyph: 'queue',
    behavior: 'ASYNC_QUEUE',
    skuFamily: 'messaging_queue',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 3.5,
    capacityPerUnitRps: 45000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 4,
    autoscaleSpinupSec: 0.5,
    monthlyBaseUsd: 10,
    monthlyPerUnitUsd: 35,
    perMillionReqUsd: 0.45,
    terraformResource: 'google_pubsub_topic',
    description: 'Global asynchronous messaging shock-absorber decoupling ingress spikes from databases & GPUs.',
  },
  {
    id: 'cloud-tasks',
    name: 'Cloud Tasks',
    shortName: 'Cloud Tasks',
    category: 'messaging',
    color: '#1a73e8',
    glyph: 'queue',
    behavior: 'ASYNC_QUEUE',
    skuFamily: 'messaging_queue',
    baseLatencyMs: 4.0,
    capacityPerUnitRps: 15000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 4,
    monthlyBaseUsd: 5,
    monthlyPerUnitUsd: 20,
    perMillionReqUsd: 0.4,
    terraformResource: 'google_cloud_tasks_queue',
    description: 'Rate-limited task dispatch queue with built-in retry backoff governance.',
  },
  {
    id: 'eventarc',
    name: 'Eventarc',
    shortName: 'Eventarc',
    category: 'messaging',
    color: '#1a73e8',
    glyph: 'bolt',
    behavior: 'ASYNC_QUEUE',
    skuFamily: 'messaging_queue',
    baseLatencyMs: 4.5,
    capacityPerUnitRps: 20000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    monthlyBaseUsd: 5,
    monthlyPerUnitUsd: 15,
    perMillionReqUsd: 0.4,
    terraformResource: 'google_eventarc_trigger',
    description: 'CloudEvents bus routing audit logs and storage events to Cloud Run & Workflows.',
  },
  {
    id: 'workflows',
    name: 'Cloud Workflows',
    shortName: 'Workflows',
    category: 'messaging',
    color: '#1a73e8',
    glyph: 'gateway',
    behavior: 'SERVERLESS',
    skuFamily: 'serverless_run',
    defaultSkuId: 'cr-1c-2g',
    baseLatencyMs: 12.0,
    capacityPerUnitRps: 3000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 8,
    monthlyBaseUsd: 10,
    monthlyPerUnitUsd: 25,
    perMillionReqUsd: 0.8,
    terraformResource: 'google_workflows_workflow',
    description: 'Serverless durable state-machine orchestration for microservice sagas.',
  },

  // ============================================================================
  // 6. DATABASES & STORAGE (Google Cloud Blue #4285f4)
  // ============================================================================
  {
    id: 'cloud-sql',
    name: 'Cloud SQL (PostgreSQL / MySQL)',
    shortName: 'Cloud SQL',
    category: 'databases',
    color: '#4285f4',
    glyph: 'db',
    behavior: 'RELATIONAL_DB',
    skuFamily: 'cloud_sql',
    baseLatencyMs: 9.5,
    capacityPerUnitRps: 950,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 6,
    autoscaleSpinupSec: 35.0,
    contentionExponent: 3.1,
    maxConnectionsPerUnit: 450,
    monthlyBaseUsd: 90,
    monthlyPerUnitUsd: 340,
    perMillionReqUsd: 0.0,
    terraformResource: 'google_sql_database_instance',
    description: 'Managed PostgreSQL/MySQL/SQL Server with selectable machine tiers, Regional HA, Read Replicas, and PgBouncer.',
  },
  {
    id: 'alloydb',
    name: 'AlloyDB for PostgreSQL',
    shortName: 'AlloyDB',
    category: 'databases',
    color: '#4285f4',
    glyph: 'db',
    behavior: 'RELATIONAL_DB',
    skuFamily: 'alloy_db',
    baseLatencyMs: 4.8,
    capacityPerUnitRps: 2600,
    defaultUnits: 2,
    minUnits: 2,
    maxUnits: 12,
    autoscaleSpinupSec: 16.0,
    contentionExponent: 2.1,
    maxConnectionsPerUnit: 1600,
    monthlyBaseUsd: 180,
    monthlyPerUnitUsd: 560,
    perMillionReqUsd: 0.0,
    terraformResource: 'google_alloydb_cluster',
    description: 'Google-engineered PostgreSQL with disaggregate storage, 4× OLTP throughput & Columnar Engine.',
  },
  {
    id: 'cloud-spanner',
    name: 'Cloud Spanner',
    shortName: 'Cloud Spanner',
    category: 'databases',
    color: '#4285f4',
    glyph: 'spanner',
    behavior: 'GLOBAL_DB',
    skuFamily: 'spanner_db',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 5.8,
    capacityPerUnitRps: 4200,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 32,
    autoscaleSpinupSec: 3.5,
    contentionExponent: 1.25,
    monthlyBaseUsd: 220,
    monthlyPerUnitUsd: 650,
    perMillionReqUsd: 0.0,
    terraformResource: 'google_spanner_instance',
    description: 'TrueTime horizontal SQL with selectable Processing Units (100 PU to 6+ Nodes) and Regional/Multi-Region quorum.',
  },
  {
    id: 'firestore',
    name: 'Firestore',
    shortName: 'Firestore',
    category: 'databases',
    color: '#4285f4',
    glyph: 'db',
    behavior: 'GLOBAL_DB',
    skuFamily: 'nosql_global',
    defaultSkuId: 'nosql-starter',
    baseLatencyMs: 7.5,
    capacityPerUnitRps: 8500,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 8,
    autoscaleSpinupSec: 1.0,
    monthlyBaseUsd: 15,
    monthlyPerUnitUsd: 90,
    perMillionReqUsd: 0.6,
    terraformResource: 'google_firestore_database',
    description: 'Serverless real-time document database with automatic horizontal sharding.',
  },
  {
    id: 'bigtable',
    name: 'Cloud Bigtable',
    shortName: 'Bigtable',
    category: 'databases',
    color: '#4285f4',
    glyph: 'spanner',
    behavior: 'GLOBAL_DB',
    skuFamily: 'nosql_global',
    baseLatencyMs: 3.2,
    capacityPerUnitRps: 10000,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 32,
    autoscaleSpinupSec: 4.0,
    monthlyBaseUsd: 120,
    monthlyPerUnitUsd: 470,
    terraformResource: 'google_bigtable_instance',
    description: 'Single-digit-ms petabyte wide-column NoSQL powering high-RPS telemetry & personalization.',
  },
  {
    id: 'cloud-storage',
    name: 'Cloud Storage (GCS)',
    shortName: 'Cloud Storage',
    category: 'databases',
    color: '#4285f4',
    glyph: 'bucket',
    behavior: 'ANALYTICS_SINK',
    skuFamily: 'analytics_warehouse',
    baseLatencyMs: 11.0,
    capacityPerUnitRps: 50000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 4,
    monthlyBaseUsd: 24,
    monthlyPerUnitUsd: 20,
    perMillionReqUsd: 0.4,
    terraformResource: 'google_storage_bucket',
    description: '11-nines durability object storage for media, artifacts, lakehouse blobs & CDN origins.',
  },

  // ============================================================================
  // 7. DATA & ANALYTICS (Google Green #34a853)
  // ============================================================================
  {
    id: 'bigquery',
    name: 'BigQuery',
    shortName: 'BigQuery',
    category: 'analytics',
    color: '#34a853',
    glyph: 'analytics',
    behavior: 'ANALYTICS_SINK',
    skuFamily: 'analytics_warehouse',
    baseLatencyMs: 20.0,
    capacityPerUnitRps: 30000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 8,
    monthlyBaseUsd: 85,
    monthlyPerUnitUsd: 120,
    perMillionReqUsd: 0.5,
    terraformResource: 'google_bigquery_dataset',
    description: 'Serverless data warehouse with Storage Write API & selectable On-Demand vs Enterprise Slot Editions.',
  },
  {
    id: 'dataflow',
    name: 'Cloud Dataflow',
    shortName: 'Dataflow',
    category: 'analytics',
    color: '#34a853',
    glyph: 'stream',
    behavior: 'CONTAINER_K8S',
    skuFamily: 'compute_vm',
    defaultSkuId: 'n2-standard-8',
    baseLatencyMs: 15.0,
    capacityPerUnitRps: 4500,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 24,
    autoscaleSpinupSec: 14.0,
    monthlyBaseUsd: 40,
    monthlyPerUnitUsd: 160,
    terraformResource: 'google_dataflow_flex_template_job',
    description: 'Exactly-once Apache Beam streaming ETL between Pub/Sub, BigQuery, and Vertex AI.',
  },
  {
    id: 'dataproc',
    name: 'Cloud Dataproc (Spark / Flink)',
    shortName: 'Dataproc',
    category: 'analytics',
    color: '#34a853',
    glyph: 'stream',
    behavior: 'VM_MIG',
    skuFamily: 'compute_vm',
    defaultSkuId: 'n2-standard-8',
    baseLatencyMs: 22.0,
    capacityPerUnitRps: 3200,
    defaultUnits: 2,
    minUnits: 2,
    maxUnits: 16,
    autoscaleSpinupSec: 25.0,
    monthlyBaseUsd: 60,
    monthlyPerUnitUsd: 185,
    terraformResource: 'google_dataproc_cluster',
    description: 'Managed Apache Spark & Flink clusters with selectable worker VM instance types.',
  },

  // ============================================================================
  // 8. VERTEX AI, TPUs & OBSERVABILITY (Google Amber #f9ab00 / Green #34a853)
  // ============================================================================
  {
    id: 'vertex-ai',
    name: 'Vertex AI (Gemini / Model Garden)',
    shortName: 'Vertex AI',
    category: 'ai',
    color: '#f9ab00',
    glyph: 'ai',
    behavior: 'AI_ACCELERATOR',
    skuFamily: 'vertex_llm',
    defaultSkuId: 'gemini-flash',
    baseLatencyMs: 46.0,
    capacityPerUnitRps: 290,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 16,
    autoscaleSpinupSec: 18.0,
    contentionExponent: 2.6,
    monthlyBaseUsd: 120,
    monthlyPerUnitUsd: 850,
    perMillionReqUsd: 1.5,
    terraformResource: 'google_vertex_ai_endpoint',
    description: 'Managed Gemini 2.5 Flash-Lite / Flash / Pro & custom endpoints with selectable context window & batching.',
  },
  {
    id: 'gke-tpu-vllm',
    name: 'Cloud TPU / GPU vLLM Pool',
    shortName: 'TPU / GPU Pool',
    category: 'ai',
    color: '#f9ab00',
    glyph: 'ai',
    behavior: 'AI_ACCELERATOR',
    skuFamily: 'vertex_llm',
    defaultSkuId: 'tpu-v5e-8',
    baseLatencyMs: 31.0,
    capacityPerUnitRps: 460,
    defaultUnits: 2,
    minUnits: 1,
    maxUnits: 16,
    autoscaleSpinupSec: 22.0,
    contentionExponent: 2.8,
    monthlyBaseUsd: 90,
    monthlyPerUnitUsd: 2250,
    perMillionReqUsd: 0.0,
    terraformResource: 'google_tpu_v2_vm',
    description: 'Self-hosted LLM serving on NVIDIA L4, Cloud TPU v5e, or A3 H100 nodes with live KV-cache VRAM telemetry.',
  },
  {
    id: 'cloud-monitoring',
    name: 'Cloud Monitoring & Logging',
    shortName: 'Cloud Ops',
    category: 'ai',
    color: '#34a853',
    glyph: 'analytics',
    behavior: 'ANALYTICS_SINK',
    skuFamily: 'analytics_warehouse',
    defaultRegion: 'global',
    isGlobalService: true,
    baseLatencyMs: 2.0,
    capacityPerUnitRps: 80000,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    monthlyBaseUsd: 35,
    monthlyPerUnitUsd: 30,
    perMillionReqUsd: 0.15,
    terraformResource: 'google_monitoring_alert_policy',
    description: 'OpenTelemetry traces, Managed Service for Prometheus, and Cloud Audit Logs sink.',
  },
  {
    id: 'external-webhook',
    name: '3rd-Party SaaS / Payment API',
    shortName: '3rd-Party API',
    category: 'networking',
    color: '#5f6368',
    glyph: 'globe',
    behavior: 'RELATIONAL_DB',
    skuFamily: 'external_api',
    defaultRegion: 'us-east4',
    baseLatencyMs: 85.0,
    capacityPerUnitRps: 450,
    defaultUnits: 1,
    minUnits: 1,
    maxUnits: 2,
    autoscaleSpinupSec: 60.0,
    contentionExponent: 2.4,
    monthlyBaseUsd: 0,
    monthlyPerUnitUsd: 50,
    terraformResource: 'external_partner_endpoint',
    description: 'External Stripe / Twilio / partner webhook with fixed rate limits — isolate with Circuit Breaker or Pub/Sub.',
  },
].forEach(registerGcpService);

export function searchGcpCatalog(query = '', categoryFilter = 'all') {
  const q = query.trim().toLowerCase();
  return GCP_SERVICES.filter((svc) => {
    if (categoryFilter !== 'all' && svc.category !== categoryFilter) return false;
    if (!q) return true;
    return (
      svc.name.toLowerCase().includes(q) ||
      svc.shortName.toLowerCase().includes(q) ||
      svc.id.toLowerCase().includes(q) ||
      svc.description.toLowerCase().includes(q)
    );
  });
}
