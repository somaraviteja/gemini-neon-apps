/**
 * LightCone Cloud — Physical, Optical, Relativistic & Protocol Constants
 * Speed-of-light distributed systems & subsea fiber spacetime simulator.
 */

export const SPEED_OF_LIGHT_VACUUM_KM_S = 299792.458; // exact SI c in km/s
export const EARTH_RADIUS_KM = 6371.0088;

export const OPTICAL_MEDIA = {
  SMF28_SILICA: {
    id: 'SMF28_SILICA',
    label: 'SMF-28 Subsea Silica',
    shortLabel: 'Silica n=1.468',
    refractiveIndex: 1.4682,
    velocityKmPerMs: SPEED_OF_LIGHT_VACUUM_KM_S / (1.4682 * 1000), // ~204.19 km/ms
    repeaterDelayMsPer1000Km: 0.34, // EDFA + DWDM submarine amplification/dispersion overhead
    routingTortuosity: 1.06, // seabed bathymetry & slack-laying slack factor
    costMultiplier: 1.0,
    color: '#10b981',
    description: 'Standard ITU-T G.652/G.654 subsea silica glass (v = 0.681c, 4.90 µs/km).',
  },
  HOLLOW_CORE_PCF: {
    id: 'HOLLOW_CORE_PCF',
    label: 'Hollow-Core Photonic Fiber',
    shortLabel: 'Hollow-Core n=1.003',
    refractiveIndex: 1.003,
    velocityKmPerMs: SPEED_OF_LIGHT_VACUUM_KM_S / (1.003 * 1000), // ~298.89 km/ms
    repeaterDelayMsPer1000Km: 0.22,
    routingTortuosity: 1.04,
    costMultiplier: 2.35,
    color: '#38bdf8',
    description: 'Air-guided NANF hollow-core photonic crystal fiber (v = 0.997c, 3.35 µs/km — 31% faster than glass).',
  },
  LEO_LASER_ISL: {
    id: 'LEO_LASER_ISL',
    label: 'LEO Orbital Laser Mesh',
    shortLabel: 'LEO Laser c (550km)',
    refractiveIndex: 1.0002,
    velocityKmPerMs: SPEED_OF_LIGHT_VACUUM_KM_S / (1.0002 * 1000), // ~299.73 km/ms
    repeaterDelayMsPer1000Km: 0.55, // OISL optical-electronic switching hops across LEO shells
    routingTortuosity: 1.02,
    altitudeKm: 550,
    uplinkDownlinkPenaltyMs: 4.4, // 2 × 550km slant range + phased-array modem framing
    costMultiplier: 1.85,
    color: '#f59e0b',
    description: '550 km Low-Earth-Orbit vacuum optical inter-satellite laser mesh (bypasses severed subsea cables).',
  },
};

export const CONSENSUS_MODES = {
  RAFT_QUORUM: {
    id: 'RAFT_QUORUM',
    label: 'Raft / Multi-Paxos Quorum',
    shortLabel: 'Raft Quorum',
    needsMajorityWrite: true,
    needsAllAckWrite: false,
    trueTimeCommitWait: false,
    localReadAllowed: false, // strongly consistent lease read from leader or quorum
    walFsyncMs: 0.9,
    description: 'Strongly consistent leader-driven consensus: commits when ⌊N/2⌋ + 1 replicas acknowledge.',
  },
  SPANNER_TRUETIME: {
    id: 'SPANNER_TRUETIME',
    label: 'Spanner TrueTime (2ε Wait)',
    shortLabel: 'TrueTime 2ε',
    needsMajorityWrite: true,
    needsAllAckWrite: false,
    trueTimeCommitWait: true,
    localReadAllowed: true, // bounded-staleness / lock-free snapshot reads!
    walFsyncMs: 1.1,
    description: 'External consistency via GPS + Atomic clocks: overlaps Paxos RTT with 2ε causal uncertainty wait.',
  },
  SYNC_ZERO_RPO: {
    id: 'SYNC_ZERO_RPO',
    label: 'All-Region Sync (Zero-RPO)',
    shortLabel: 'Sync All-Ack',
    needsMajorityWrite: false,
    needsAllAckWrite: true,
    trueTimeCommitWait: false,
    localReadAllowed: true,
    walFsyncMs: 1.2,
    description: 'Waits for EVERY active replica on Earth to fsync — zero data loss, extreme tail latency.',
  },
  EDGE_CRDT_ASYNC: {
    id: 'EDGE_CRDT_ASYNC',
    label: 'Edge CRDT / Async Gossip',
    shortLabel: 'Edge CRDT',
    needsMajorityWrite: false,
    needsAllAckWrite: false,
    trueTimeCommitWait: false,
    localReadAllowed: true,
    walFsyncMs: 0.35,
    description: 'Commits locally at nearest region in 1 RTT; replicates asynchronously with split-brain window.',
  },
  LLM_KV_ROUTER: {
    id: 'LLM_KV_ROUTER',
    label: 'Global LLM Speculative Edge',
    shortLabel: 'LLM Edge TTFT',
    needsMajorityWrite: false,
    needsAllAckWrite: false,
    trueTimeCommitWait: false,
    localReadAllowed: true,
    walFsyncMs: 18.0, // GPU prefill TTFT compute kernel baseline ms
    description: 'Edge KV-cache prefix router dispatching inference streams to lowest-TTFT active GPU region.',
  },
};

export const TRANSPORT_PROFILES = {
  QUIC_0RTT: {
    id: 'QUIC_0RTT',
    label: 'HTTP/3 QUIC 0-RTT',
    handshakeRtts: 0,
    framingOverheadMs: 0.6,
  },
  TLS13_1RTT: {
    id: 'TLS13_1RTT',
    label: 'TCP + TLS 1.3 (1-RTT)',
    handshakeRtts: 1,
    framingOverheadMs: 1.4,
  },
  MTLS_LEGACY: {
    id: 'MTLS_LEGACY',
    label: 'TCP + TLS 1.2 (2-RTT)',
    handshakeRtts: 2,
    framingOverheadMs: 2.2,
  },
};

export const INTERACTION_TOOLS = {
  ORBIT_PROBE: 'ORBIT_PROBE',
  TOGGLE_REGION: 'TOGGLE_REGION',
  SET_LEADER: 'SET_LEADER',
  SEVER_CABLE: 'SEVER_CABLE',
  FIRE_PULSE: 'FIRE_PULSE',
};
