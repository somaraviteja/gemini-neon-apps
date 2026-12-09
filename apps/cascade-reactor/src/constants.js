/**
 * Cascade Reactor — Node Archetypes, Resilience Valves & Hydrodynamic Constants
 */

export const NODE_KINDS = {
  GATEWAY: {
    id: 'GATEWAY',
    label: 'Edge / API Gateway',
    shortLabel: 'GATEWAY',
    baseLatencyMs: 4.5,
    defaultReplicas: 4,
    concurrencyPerReplica: 320,
    monthlyCostPerReplicaUsd: 240,
    contentionExponent: 1.4,
    vesselColor: '#38bdf8',
  },
  CACHE: {
    id: 'CACHE',
    label: 'In-Memory Cache (Redis)',
    shortLabel: 'CACHE',
    baseLatencyMs: 1.2,
    defaultReplicas: 2,
    concurrencyPerReplica: 1400,
    monthlyCostPerReplicaUsd: 380,
    contentionExponent: 1.2,
    defaultHitRate: 0.86,
    vesselColor: '#10b981',
  },
  SERVICE: {
    id: 'SERVICE',
    label: 'App Microservice Pool',
    shortLabel: 'SERVICE',
    baseLatencyMs: 18.0,
    defaultReplicas: 4,
    concurrencyPerReplica: 120,
    monthlyCostPerReplicaUsd: 310,
    contentionExponent: 1.8,
    vesselColor: '#60a5fa',
  },
  DATABASE: {
    id: 'DATABASE',
    label: 'Transactional DB (Postgres)',
    shortLabel: 'POSTGRES',
    baseLatencyMs: 14.0,
    defaultReplicas: 2,
    concurrencyPerReplica: 95,
    monthlyCostPerReplicaUsd: 1450,
    contentionExponent: 3.2, // Lock & MVCC contention degrades steeply near pool saturation!
    vesselColor: '#f59e0b',
  },
  QUEUE: {
    id: 'QUEUE',
    label: 'Async Event Broker (Kafka)',
    shortLabel: 'KAFKA',
    baseLatencyMs: 3.5,
    defaultReplicas: 3,
    concurrencyPerReplica: 900,
    monthlyCostPerReplicaUsd: 520,
    contentionExponent: 1.25,
    isAsyncBuffer: true,
    vesselColor: '#2dd4bf',
  },
  GPU_BATCHER: {
    id: 'GPU_BATCHER',
    label: 'vLLM H100 GPU Batcher',
    shortLabel: 'vLLM GPU',
    baseLatencyMs: 65.0,
    defaultReplicas: 2,
    concurrencyPerReplica: 48,
    monthlyCostPerReplicaUsd: 3200, // H100 GPU cloud instance $/mo
    contentionExponent: 2.9, // KV-cache VRAM paging wall!
    vesselColor: '#fb923c',
  },
  WEBHOOK: {
    id: 'WEBHOOK',
    label: '3rd-Party Partner API',
    shortLabel: 'WEBHOOK',
    baseLatencyMs: 95.0,
    defaultReplicas: 2,
    concurrencyPerReplica: 70,
    monthlyCostPerReplicaUsd: 120,
    contentionExponent: 2.4,
    vesselColor: '#94a3b8',
  },
};

export const RESILIENCE_VALVES = {
  SINGLEFLIGHT: {
    id: 'SINGLEFLIGHT',
    label: 'Singleflight Coalescer',
    shortLabel: 'Singleflight',
    icon: '⇶',
    color: '#10b981',
    description: 'Deduplicates concurrent identical cache-miss / hot-key requests into 1 upstream flight (defeats Cache Stampedes).',
  },
  JITTER_BUDGET: {
    id: 'JITTER_BUDGET',
    label: 'Retry Budget + Jitter',
    shortLabel: 'Jitter Cap',
    icon: '∿',
    color: '#38bdf8',
    description: 'Caps retries at ≤ 15% of traffic with AWS Decorrelated Jitter Backoff (breaks Metastable Retry Hysteresis).',
  },
  CODEL_SHED: {
    id: 'CODEL_SHED',
    label: 'CoDel + LIFO Load Shed',
    shortLabel: 'CoDel LIFO',
    icon: '⇟',
    color: '#f59e0b',
    description: 'Controlled-Delay LIFO admission valve drops stale queued requests early with fast 429s so workers stay productive.',
  },
  CIRCUIT_BREAKER: {
    id: 'CIRCUIT_BREAKER',
    label: 'Adaptive Circuit Breaker',
    shortLabel: 'Breaker',
    icon: '⊘',
    color: '#fb923c',
    description: 'Trips half-open when downstream error/timeout rate crosses 25%, shielding upstream thread pools from cascading collapse.',
  },
};

export const VALVE_BRUSHES = {
  INSPECT: 'INSPECT',
  SINGLEFLIGHT: 'SINGLEFLIGHT',
  JITTER_BUDGET: 'JITTER_BUDGET',
  CODEL_SHED: 'CODEL_SHED',
  CIRCUIT_BREAKER: 'CIRCUIT_BREAKER',
  SCALE_UP: 'SCALE_UP',
};
