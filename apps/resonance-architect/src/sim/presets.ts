import { RoomConfig, SOURCE_PALETTE, SoundSourceNode, clampPointInsideRoom } from './geometry';

export interface ArchitecturalPreset {
  id: string;
  name: string;
  shortName: string;
  subtitle: string;
  character: string;
  accentHex: string;
  recommendedSource: 'clap' | 'arpeggio' | 'cello' | 'rimshot';
  config: RoomConfig;
}

export const ARCHITECTURAL_PRESETS: ArchitecturalPreset[] = [
  {
    id: 'gothic-cathedral',
    name: 'Gothic Stone Cathedral',
    shortName: 'Gothic Cathedral',
    subtitle: 'Vaulted Marble Nave · 4.3s Lush Decay',
    character: 'Soaring vaulted stone arches and oak nave pews produce ethereal harmonic bloom.',
    accentHex: '#d4af62',
    recommendedSource: 'cello',
    config: {
      width: 14,
      height: 11,
      length: 28,
      ceilingStyle: 'vaulted',
      ceilingRise: 6.5,
      materials: {
        floor: 'oak',
        ceiling: 'marble',
        front: 'marble',
        back: 'velvet',
        left: 'marble',
        right: 'marble',
      },
      baffle: {
        enabled: false,
        xNorm: 0.0,
        zNorm: 0.05,
        widthFrac: 0.35,
        heightFrac: 0.55,
        angleDeg: 0,
        material: 'oak',
      },
      source: { x: 0.0, y: 2.2, z: -9.5 },
      listener: { x: 1.2, y: 1.7, z: 5.5 },
      listenerYawDeg: 0,
      noiseCriterion: 'nc25',
    },
  },
  {
    id: 'cedar-concert-hall',
    name: 'Japanese Cedar Concert Hall',
    shortName: 'Cedar Hall',
    subtitle: 'Warm Oak Shoebox · Balanced 2.2s Clarity',
    character: 'Timber wall diffusers and velvet seating yield golden orchestral warmth and crisp C80.',
    accentHex: '#e29855',
    recommendedSource: 'arpeggio',
    config: {
      width: 13,
      height: 8.5,
      length: 20,
      ceilingStyle: 'sloped',
      ceilingRise: 2.4,
      materials: {
        floor: 'oak',
        ceiling: 'oak',
        front: 'oak',
        back: 'velvet',
        left: 'oak',
        right: 'oak',
      },
      baffle: {
        enabled: true,
        xNorm: -0.22,
        zNorm: -0.18,
        widthFrac: 0.28,
        heightFrac: 0.62,
        angleDeg: 28,
        material: 'oak',
      },
      source: { x: -0.6, y: 1.9, z: -6.4 },
      listener: { x: 0.9, y: 1.65, z: 3.4 },
      listenerYawDeg: 0,
      noiseCriterion: 'nc25',
    },
  },
  {
    id: 'brutalist-gallery',
    name: 'Brutalist Concrete Gallery',
    shortName: 'Brutalist Gallery',
    subtitle: 'Monolithic Poured Slab · Vivid Flutter & Modes',
    character: 'Raw concrete planes with a central partition create sculptural early reflections.',
    accentHex: '#9aa8ba',
    recommendedSource: 'clap',
    config: {
      width: 11,
      height: 6.5,
      length: 16,
      ceilingStyle: 'flat',
      ceilingRise: 0,
      materials: {
        floor: 'concrete',
        ceiling: 'concrete',
        front: 'concrete',
        back: 'concrete',
        left: 'concrete',
        right: 'glass',
      },
      baffle: {
        enabled: true,
        xNorm: 0.14,
        zNorm: 0.02,
        widthFrac: 0.36,
        heightFrac: 0.72,
        angleDeg: -22,
        material: 'concrete',
      },
      source: { x: -2.4, y: 1.8, z: -4.8 },
      listener: { x: 2.1, y: 1.65, z: 4.0 },
      listenerYawDeg: 346,
      noiseCriterion: 'nc35',
    },
  },
  {
    id: 'mastering-studio',
    name: 'Treated Mastering Studio',
    shortName: 'Mastering Studio',
    subtitle: 'Bass Traps · Cloud · QRD · Tight 0.16s Control',
    character: 'Modular corner bass traps, ceiling cloud, and QRD diffuser deliver reference studio imaging.',
    accentHex: '#4fd1c5',
    recommendedSource: 'rimshot',
    config: {
      width: 6.4,
      height: 3.4,
      length: 8.2,
      ceilingStyle: 'sloped',
      ceilingRise: 0.9,
      materials: {
        floor: 'oak',
        ceiling: 'foam',
        front: 'oak',
        back: 'velvet',
        left: 'velvet',
        right: 'foam',
      },
      baffle: {
        enabled: true,
        xNorm: 0.0,
        zNorm: 0.28,
        widthFrac: 0.42,
        heightFrac: 0.68,
        angleDeg: 0,
        material: 'velvet',
      },
      treatments: {
        cornerBassTraps: true,
        ceilingCloud: true,
        qrdDiffuser: true,
      },
      source: { x: 0.0, y: 1.35, z: -2.5 },
      listener: { x: 0.0, y: 1.25, z: 0.9 },
      listenerYawDeg: 0,
      noiseCriterion: 'nc15',
    },
  },
  {
    id: 'glass-atrium',
    name: 'Glass Atrium',
    shortName: 'Glass Atrium',
    subtitle: 'Curtain-Wall Pavilion · Shimmering Treble Tail',
    character: 'Glass panels bleed low bass while reflecting crystalline, sparkling high-frequency cascades.',
    accentHex: '#5ce1f6',
    recommendedSource: 'arpeggio',
    config: {
      width: 12,
      height: 9.0,
      length: 15,
      ceilingStyle: 'vaulted',
      ceilingRise: 3.6,
      materials: {
        floor: 'marble',
        ceiling: 'glass',
        front: 'glass',
        back: 'glass',
        left: 'glass',
        right: 'glass',
      },
      baffle: {
        enabled: false,
        xNorm: 0.0,
        zNorm: 0.0,
        widthFrac: 0.3,
        heightFrac: 0.6,
        angleDeg: 15,
        material: 'velvet',
      },
      source: { x: -1.8, y: 2.0, z: -4.2 },
      listener: { x: 1.6, y: 1.7, z: 3.6 },
      listenerYawDeg: 350,
      noiseCriterion: 'nc45',
    },
  },
  {
    id: 'whispering-dome',
    name: 'Whispering Gallery Dome',
    shortName: 'Whisper Dome',
    subtitle: 'Parabolic Rotunda · Acoustic Focusing Caustic',
    character: 'Concave marble paraboloid dome focuses specular reflections onto a conjugate acoustic caustic spot.',
    accentHex: '#f472b6',
    recommendedSource: 'clap',
    config: {
      width: 14,
      height: 6.2,
      length: 14,
      ceilingStyle: 'dome',
      ceilingRise: 3.2,
      materials: {
        floor: 'marble',
        ceiling: 'marble',
        front: 'marble',
        back: 'marble',
        left: 'oak',
        right: 'oak',
      },
      baffle: {
        enabled: false,
        xNorm: 0.0,
        zNorm: 0.0,
        widthFrac: 0.28,
        heightFrac: 0.55,
        angleDeg: 0,
        material: 'velvet',
      },
      treatments: {
        cornerBassTraps: false,
        ceilingCloud: false,
        qrdDiffuser: false,
      },
      source: { x: -2.4, y: 1.74, z: -2.6 },
      listener: { x: 2.4, y: 1.74, z: 2.6 },
      listenerYawDeg: 315,
      noiseCriterion: 'nc25',
    },
  },
];

/**
 * Create a musically arranged 4-source Spatial Ensemble (Quartet) scaled cleanly inside any room.
 */
export function buildEnsembleSources(config: RoomConfig, activeCount = 4): SoundSourceNode[] {
  const W = config.width;
  const L = config.length;
  const stageY = Math.min(2.1, Math.max(1.2, config.source.y));
  const stageZ = Math.min(-L * 0.28, config.source.z);

  const rawPositions = [
    { x: config.source.x, y: stageY, z: config.source.z },
    { x: -W * 0.27, y: stageY - 0.15, z: stageZ + L * 0.08 },
    { x: W * 0.27, y: stageY - 0.1, z: stageZ + L * 0.1 },
    { x: W * 0.16, y: Math.min(config.height * 0.58, stageY + 1.1), z: L * 0.28 },
  ];

  const labels = ['Lead · Stage C', 'Violin I · Left', 'Cello · Right', 'Balcony · Rear'];

  return rawPositions.map((pos, idx) => ({
    id: `src-${idx}`,
    name: labels[idx] ?? SOURCE_PALETTE[idx].name,
    position: clampPointInsideRoom(config, pos, 0.55),
    colorHex: SOURCE_PALETTE[idx].colorHex,
    enabled: idx < activeCount,
    gain: idx === 0 ? 1.0 : idx < 3 ? 0.85 : 0.72,
  }));
}

export function cloneRoomConfig(config: RoomConfig): RoomConfig {
  const cloned: RoomConfig = {
    ...config,
    wallSplayDeg: config.wallSplayDeg ?? 0,
    coupledChamber: Boolean(config.coupledChamber),
    materials: { ...config.materials },
    baffle: { ...config.baffle },
    treatments: {
      cornerBassTraps: config.treatments?.cornerBassTraps ?? false,
      ceilingCloud: config.treatments?.ceilingCloud ?? false,
      qrdDiffuser: config.treatments?.qrdDiffuser ?? false,
    },
    noiseCriterion: config.noiseCriterion ?? 'nc25',
    source: { ...config.source },
    listener: { ...config.listener },
  };
  if (config.sources && config.sources.length > 0) {
    cloned.sources = config.sources.map((s) => ({
      ...s,
      position: { ...s.position },
    }));
  } else {
    cloned.sources = buildEnsembleSources(cloned, 1);
  }
  return cloned;
}
