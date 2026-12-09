/**
 * LightCone Cloud — Curated Real-World Global Architecture & Subsea Chaos Presets
 */

export const PRESETS = [
  {
    id: 'spanner-global-5',
    name: 'Global TrueTime Ledger',
    shortName: 'TrueTime 5-Node',
    badge: 'Paxos + 2ε',
    description:
      '5-region Google Spanner / CockroachDB topology spanning Virginia, London, Frankfurt, Mumbai & Tokyo with GPS+Atomic TrueTime (ε = 2.5 ms).',
    activeRegionIds: ['us-east-1', 'eu-west-2', 'eu-central-1', 'ap-south-1', 'ap-northeast-1'],
    leaderRegionId: 'eu-west-2',
    consensusModeId: 'SPANNER_TRUETIME',
    mediumId: 'SMF28_SILICA',
    transportId: 'QUIC_0RTT',
    clockUncertaintyEpsilonMs: 2.5,
    severedCableIds: [],
    leoFallbackEnabled: false,
    cameraLon: 18,
    cameraLat: 22,
  },
  {
    id: 'red-sea-cable-cut',
    name: '2024 Red Sea Triple Cable Cut',
    shortName: 'Red Sea Cut ⚡',
    badge: 'BGP Failover',
    description:
      'Simulates the Bab-el-Mandeb Strait severing of SEA-ME-WE-6 & PEACE cables: watch Europe↔Asia traffic dynamically reroute around Cape of Good Hope via 2Africa!',
    activeRegionIds: ['eu-central-1', 'eu-south-1', 'ap-south-1', 'ap-southeast-1', 'us-east-1'],
    leaderRegionId: 'eu-south-1',
    consensusModeId: 'RAFT_QUORUM',
    mediumId: 'SMF28_SILICA',
    transportId: 'TLS13_1RTT',
    clockUncertaintyEpsilonMs: 8.0,
    severedCableIds: ['seamewe6-redsea', 'peace-redsea'],
    leoFallbackEnabled: false,
    cameraLon: 36,
    cameraLat: 10,
  },
  {
    id: 'hft-hollow-core',
    name: 'HFT Hollow-Core Arbitrage',
    shortName: 'Hollow-Core HFT',
    badge: '0.997c Fiber',
    description:
      'Ultra-low-latency New York/Virginia ↔ London ↔ Stockholm ↔ Tokyo trading ring running air-guided Hollow-Core Photonic Crystal Fiber (31% faster than silica glass).',
    activeRegionIds: ['us-east-1', 'eu-west-2', 'eu-north-1', 'ap-northeast-1'],
    leaderRegionId: 'eu-north-1',
    consensusModeId: 'RAFT_QUORUM',
    mediumId: 'HOLLOW_CORE_PCF',
    transportId: 'QUIC_0RTT',
    clockUncertaintyEpsilonMs: 0.8,
    severedCableIds: [],
    leoFallbackEnabled: false,
    cameraLon: 12,
    cameraLat: 48,
  },
  {
    id: 'llm-kv-global',
    name: 'Global LLM Edge KV-Mesh',
    shortName: 'LLM Edge Mesh',
    badge: 'TTFT Router',
    description:
      '7-region speculative LLM inference mesh routing user prompts over QUIC 0-RTT to regional H100 clusters for sub-85 ms global Time-To-First-Token.',
    activeRegionIds: [
      'us-east-1',
      'us-west-2',
      'sa-east-1',
      'eu-central-1',
      'ap-south-1',
      'ap-southeast-1',
      'ap-northeast-1',
    ],
    leaderRegionId: 'us-east-1',
    consensusModeId: 'LLM_KV_ROUTER',
    mediumId: 'SMF28_SILICA',
    transportId: 'QUIC_0RTT',
    clockUncertaintyEpsilonMs: 4.0,
    severedCableIds: [],
    leoFallbackEnabled: true,
    cameraLon: -32,
    cameraLat: 18,
  },
  {
    id: 'us-east-monolith',
    name: 'US-East Monolith Bottleneck',
    shortName: 'us-east-1 Only',
    badge: '$2.4M/yr Bleed',
    description:
      'The classic startup trap: a single us-east-1 database + TCP/TLS 1.2 serving global users — exposing $200k+/mo in speed-of-light checkout conversion loss.',
    activeRegionIds: ['us-east-1'],
    leaderRegionId: 'us-east-1',
    consensusModeId: 'RAFT_QUORUM',
    mediumId: 'SMF28_SILICA',
    transportId: 'MTLS_LEGACY',
    clockUncertaintyEpsilonMs: 12.0,
    severedCableIds: [],
    leoFallbackEnabled: false,
    cameraLon: -55,
    cameraLat: 26,
  },
];

export function getPresetById(id) {
  return PRESETS.find((p) => p.id === id) || PRESETS[0];
}
