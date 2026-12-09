/**
 * Cascade Reactor — 5 Iconic Production Meltdown & AI Infrastructure Topologies
 */

export const REACTOR_PRESETS = [
  {
    id: 'flash-sale-stampede',
    name: 'Flash-Sale Cache Stampede',
    shortName: 'Cache Stampede',
    description:
      'API Gateway → Redis Cache → Checkout API → Postgres Primary. Click ⚡ Flush Cache or push Traffic > 2.2x to witness a Water-Hammer shockwave & retry meltdown!',
    baseIngressRps: 3200,
    initialLoadMultiplier: 1.15,
    maxClientRetries: 3,
    clientTimeoutMs: 420,
    nodes: [
      { id: 'gw', name: 'envoy-gateway', kind: 'GATEWAY', tier: 0, lane: 0, replicas: 4, critical: true, valves: [] },
      { id: 'checkout', name: 'checkout-api', kind: 'SERVICE', tier: 1, lane: 0, replicas: 5, critical: true, valves: [] },
      { id: 'redis', name: 'redis-catalog', kind: 'CACHE', tier: 2, lane: -0.6, replicas: 2, hitRate: 0.88, critical: true, valves: [] },
      { id: 'pg', name: 'postgres-ledger', kind: 'DATABASE', tier: 3, lane: 0, replicas: 2, critical: true, valves: [] },
    ],
    edges: [
      { from: 'gw', to: 'checkout', weight: 1.0 },
      { from: 'checkout', to: 'redis', weight: 1.0 },
      { from: 'redis', to: 'pg', weight: 1.0 },
    ],
  },
  {
    id: 'metastable-retry-trap',
    name: 'Trapped Metastable Retry Storm',
    shortName: 'Metastable Trap ⚡',
    description:
      'Traffic already returned to normal 1.0x after a brief spike — yet the cluster is LOCKED at <28% goodput by its own retry storm! Break the hysteresis loop.',
    baseIngressRps: 1800,
    initialLoadMultiplier: 1.0,
    preTrapMeltdown: true, // boots directly inside the lower bistable hysteresis attractor!
    maxClientRetries: 4,
    clientTimeoutMs: 360,
    nodes: [
      { id: 'alb', name: 'aws-alb-ingress', kind: 'GATEWAY', tier: 0, lane: 0, replicas: 3, critical: true, valves: [] },
      { id: 'auth', name: 'auth-session-svc', kind: 'SERVICE', tier: 1, lane: -0.7, replicas: 3, critical: true, valves: [] },
      { id: 'orders', name: 'order-engine', kind: 'SERVICE', tier: 1, lane: 0.7, replicas: 3, critical: true, valves: [] },
      { id: 'rds', name: 'aurora-primary', kind: 'DATABASE', tier: 2, lane: 0, replicas: 2, critical: true, valves: [] },
    ],
    edges: [
      { from: 'alb', to: 'auth', weight: 0.55 },
      { from: 'alb', to: 'orders', weight: 0.85 },
      { from: 'auth', to: 'rds', weight: 0.5 },
      { from: 'orders', to: 'rds', weight: 0.9 },
    ],
  },
  {
    id: 'llm-agent-swarm',
    name: 'LLM Agent KV-Cache Meltdown',
    shortName: 'vLLM Agent Loop',
    description:
      'Autonomous RAG agents retrying tool calls saturate H100 vLLM KV-cache VRAM, pushing P99 TTFT past client timeouts.',
    baseIngressRps: 205,
    initialLoadMultiplier: 1.35,
    maxClientRetries: 3,
    clientTimeoutMs: 620,
    nodes: [
      { id: 'edge', name: 'ai-edge-router', kind: 'GATEWAY', tier: 0, lane: 0, replicas: 2, critical: true, valves: [] },
      { id: 'agent', name: 'agent-orchestrator', kind: 'SERVICE', tier: 1, lane: 0, replicas: 3, baseLatencyMs: 28, critical: true, valves: [] },
      { id: 'qdrant', name: 'vector-cache', kind: 'CACHE', tier: 2, lane: -0.8, replicas: 1, hitRate: 0.55, critical: true, valves: [] },
      { id: 'vllm', name: 'vllm-h100-pool', kind: 'GPU_BATCHER', tier: 2, lane: 0.65, replicas: 2, critical: true, valves: [] },
      { id: 'tool', name: 'serp-tool-webhook', kind: 'WEBHOOK', tier: 3, lane: 0.65, replicas: 1, critical: false, valves: [] },
    ],
    edges: [
      { from: 'edge', to: 'agent', weight: 1.0 },
      { from: 'agent', to: 'qdrant', weight: 0.9 },
      { from: 'agent', to: 'vllm', weight: 1.0 },
      { from: 'vllm', to: 'tool', weight: 0.45, critical: false },
    ],
  },
  {
    id: 'sync-fanout-bomb',
    name: '5-Service Sync Fan-Out Bomb',
    shortName: 'Fan-Out Tail P99',
    description:
      'A GraphQL BFF calls Core DB + a slow non-critical Recommendation Webhook synchronously without a Circuit Breaker.',
    baseIngressRps: 2600,
    initialLoadMultiplier: 1.1,
    maxClientRetries: 3,
    clientTimeoutMs: 380,
    nodes: [
      { id: 'cdn', name: 'graphql-gateway', kind: 'GATEWAY', tier: 0, lane: 0, replicas: 4, critical: true, valves: [] },
      { id: 'bff', name: 'storefront-bff', kind: 'SERVICE', tier: 1, lane: 0, replicas: 4, critical: true, valves: [] },
      { id: 'core-db', name: 'catalog-postgres', kind: 'DATABASE', tier: 2, lane: -0.75, replicas: 2, critical: true, valves: [] },
      { id: 'recs-api', name: 'ml-promo-webhook', kind: 'WEBHOOK', tier: 2, lane: 0.85, replicas: 1, critical: false, faultSlowdown: 4.8, valves: [] },
    ],
    edges: [
      { from: 'cdn', to: 'bff', weight: 1.0 },
      { from: 'bff', to: 'core-db', weight: 0.75 },
      { from: 'bff', to: 'recs-api', weight: 0.95, critical: false },
    ],
  },
  {
    id: 'kafka-shock-absorber',
    name: 'Over-Scaled FinOps Cloud Drain',
    shortName: 'FinOps Over-Scale',
    description:
      'Team panic-scaled to 8 H100 GPUs and 8 Postgres nodes ($39k/mo!) instead of adding Singleflight + CoDel + Jitter valves.',
    baseIngressRps: 520,
    initialLoadMultiplier: 1.25,
    maxClientRetries: 3,
    clientTimeoutMs: 550,
    nodes: [
      { id: 'ing', name: 'api-ingress', kind: 'GATEWAY', tier: 0, lane: 0, replicas: 6, critical: true, valves: [] },
      { id: 'cache', name: 'prompt-redis', kind: 'CACHE', tier: 1, lane: -0.6, replicas: 4, hitRate: 0.72, critical: true, valves: [] },
      { id: 'kafka', name: 'kafka-ingest', kind: 'QUEUE', tier: 1, lane: 0.65, replicas: 4, critical: true, valves: [] },
      { id: 'gpu', name: 'h100-inference', kind: 'GPU_BATCHER', tier: 2, lane: 0.4, replicas: 8, critical: true, valves: [] },
      { id: 'db', name: 'billing-postgres', kind: 'DATABASE', tier: 2, lane: -0.65, replicas: 6, critical: true, valves: [] },
    ],
    edges: [
      { from: 'ing', to: 'cache', weight: 0.85 },
      { from: 'ing', to: 'kafka', weight: 0.65 },
      { from: 'cache', to: 'db', weight: 1.0 },
      { from: 'kafka', to: 'gpu', weight: 1.0 },
    ],
  },
];

export function getReactorPresetById(id) {
  return REACTOR_PRESETS.find((p) => p.id === id) || REACTOR_PRESETS[0];
}
