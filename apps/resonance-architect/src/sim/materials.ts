export const OCTAVE_BANDS = [125, 250, 500, 1000, 2000, 4000] as const;
export type OctaveBand = (typeof OCTAVE_BANDS)[number];
export type SixBandArray = [number, number, number, number, number, number];

export type MaterialId =
  | 'marble'
  | 'concrete'
  | 'oak'
  | 'velvet'
  | 'foam'
  | 'glass';

export type SurfaceId =
  | 'floor'
  | 'ceiling'
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'baffle';

export interface AcousticMaterial {
  id: MaterialId;
  name: string;
  shortName: string;
  description: string;
  /** Absorption coefficients α across [125, 250, 500, 1000, 2000, 4000] Hz */
  absorption: SixBandArray;
  /** Diffuse scattering coefficient (0 = specular mirror, 1 = fully diffuse) */
  scattering: number;
  /** Visual styling for 3D cutaway architectural rendering */
  colorHex: string;
  edgeHex: string;
  opacity: number;
  roughness: number;
  metalness: number;
  pattern: 'veined' | 'poured' | 'timber' | 'pleated' | 'wedges' | 'glass';
}

/**
 * ISO 9613-1 approximate atmospheric energy attenuation coefficient m (m^-1)
 * at 20°C and 50% relative humidity across 125 Hz – 4 kHz.
 */
export const AIR_ABSORPTION_M: SixBandArray = [
  0.0001,
  0.0003,
  0.0006,
  0.0011,
  0.0023,
  0.0068,
];

export const SPEED_OF_SOUND = 343.0; // m/s at 20°C

export const MATERIALS: Record<MaterialId, AcousticMaterial> = {
  marble: {
    id: 'marble',
    name: 'Polished Marble',
    shortName: 'Marble',
    description: 'Dense metamorphic stone — virtually mirror-reflective across all bands.',
    absorption: [0.01, 0.01, 0.015, 0.02, 0.02, 0.025],
    scattering: 0.08,
    colorHex: '#d8d4cc',
    edgeHex: '#f4efe6',
    opacity: 0.30,
    roughness: 0.16,
    metalness: 0.12,
    pattern: 'veined',
  },
  concrete: {
    id: 'concrete',
    name: 'Raw Concrete',
    shortName: 'Concrete',
    description: 'Board-formed brutalist slab — crisp, long decay with subtle high-band texture.',
    absorption: [0.02, 0.025, 0.03, 0.04, 0.05, 0.06],
    scattering: 0.15,
    colorHex: '#7d8691',
    edgeHex: '#a8b3bf',
    opacity: 0.34,
    roughness: 0.72,
    metalness: 0.05,
    pattern: 'poured',
  },
  oak: {
    id: 'oak',
    name: 'Oak Timber',
    shortName: 'Oak',
    description: 'Resonant hardwood paneling — gentle bass damping and warm mid-band glow.',
    absorption: [0.15, 0.11, 0.10, 0.07, 0.06, 0.07],
    scattering: 0.30,
    colorHex: '#b47842',
    edgeHex: '#e6ae73',
    opacity: 0.34,
    roughness: 0.52,
    metalness: 0.06,
    pattern: 'timber',
  },
  velvet: {
    id: 'velvet',
    name: 'Velvet Curtains',
    shortName: 'Velvet',
    description: 'Heavy pleated theater drapery — strong mid/high damping, retains bass body.',
    absorption: [0.14, 0.35, 0.55, 0.72, 0.70, 0.65],
    scattering: 0.48,
    colorHex: '#8f263c',
    edgeHex: '#db5c74',
    opacity: 0.42,
    roughness: 0.90,
    metalness: 0.02,
    pattern: 'pleated',
  },
  foam: {
    id: 'foam',
    name: 'Acoustic Foam',
    shortName: 'Foam',
    description: 'Open-cell studio wedge absorber — broadband near-anechoic attenuation.',
    absorption: [0.22, 0.54, 0.82, 0.94, 0.96, 0.95],
    scattering: 0.65,
    colorHex: '#373e4a',
    edgeHex: '#69758a',
    opacity: 0.44,
    roughness: 0.95,
    metalness: 0.02,
    pattern: 'wedges',
  },
  glass: {
    id: 'glass',
    name: 'Tempered Glass',
    shortName: 'Glass',
    description: 'Architectural curtain wall — bass panel compliance with bright treble reflections.',
    absorption: [0.28, 0.18, 0.10, 0.06, 0.04, 0.03],
    scattering: 0.05,
    colorHex: '#5ac8d8',
    edgeHex: '#94edf8',
    opacity: 0.22,
    roughness: 0.08,
    metalness: 0.25,
    pattern: 'glass',
  },
};

export const MATERIAL_LIST: AcousticMaterial[] = Object.values(MATERIALS);

export function getAverageAbsorption(materialId: MaterialId): number {
  const arr = MATERIALS[materialId].absorption;
  return (arr[0] + arr[1] + arr[2] + arr[3] + arr[4] + arr[5]) / 6;
}

/**
 * M13 Modular Architectural Acoustic Treatment physical coefficients
 * across [125, 250, 500, 1000, 2000, 4000] Hz.
 */
/** 4x Tri-corner porous superchunk bass traps (strong 125–250 Hz pressure-antinode absorption) */
export const BASS_TRAP_ABSORPTION: SixBandArray = [0.88, 0.84, 0.70, 0.60, 0.54, 0.50];

/** Corner-mode acoustic coupling factor (tri-corners sit at pressure maxima of all axial/tangential/oblique modes) */
export const BASS_TRAP_CORNER_COUPLING: SixBandArray = [1.45, 1.32, 1.12, 1.0, 1.0, 1.0];

/** Suspended broadband mineral-wool acoustic ceiling cloud (double-sided absorption) */
export const CEILING_CLOUD_ABSORPTION: SixBandArray = [0.42, 0.72, 0.90, 0.94, 0.92, 0.88];

/** Schroeder Quadratic-Residue Diffuser (QRD N=7): s_n = n^2 mod 7 */
export const QRD_N7_SEQUENCE = [0, 1, 4, 2, 2, 4, 1] as const;

/** Mild wooden well-cavity absorption of QRD N=7 diffuser */
export const QRD_DIFFUSER_ABSORPTION: SixBandArray = [0.08, 0.12, 0.16, 0.18, 0.16, 0.14];

/** Frequency-dependent acoustic scattering coefficient of QRD N=7 (strong mid/high diffusion 500 Hz – 4 kHz) */
export const QRD_DIFFUSER_SCATTERING: SixBandArray = [0.18, 0.36, 0.78, 0.88, 0.90, 0.84];

/**
 * M15: Ambient HVAC / Mechanical Background Noise Floor (ANSI S12.2 / ASHRAE Noise Criterion curves)
 * Octave-band background SPL (dB re 20 µPa) across [125, 250, 500, 1000, 2000, 4000] Hz.
 */
export type NoiseCriterionId = 'nc15' | 'nc25' | 'nc35' | 'nc45';

export interface NoiseCriterionSpec {
  id: NoiseCriterionId;
  label: string;
  shortLabel: string;
  venue: string;
  /** Ambient noise SPL (dB) per octave band [125, 250, 500, 1000, 2000, 4000] Hz */
  bandSplDb: SixBandArray;
  /** Approximate A-weighted broadband ambient sound pressure level (dBA) */
  approxDba: number;
}

export const NOISE_CRITERIA: Record<NoiseCriterionId, NoiseCriterionSpec> = {
  nc15: {
    id: 'nc15',
    label: 'NC-15 · Studio',
    shortLabel: 'NC-15',
    venue: 'Studio',
    bandSplDb: [36, 29, 22, 17, 14, 12],
    approxDba: 20,
  },
  nc25: {
    id: 'nc25',
    label: 'NC-25 · Concert Hall',
    shortLabel: 'NC-25',
    venue: 'Hall',
    bandSplDb: [44, 37, 31, 27, 24, 22],
    approxDba: 30,
  },
  nc35: {
    id: 'nc35',
    label: 'NC-35 · Lecture Room',
    shortLabel: 'NC-35',
    venue: 'Lecture',
    bandSplDb: [52, 45, 40, 36, 34, 33],
    approxDba: 40,
  },
  nc45: {
    id: 'nc45',
    label: 'NC-45 · Atrium',
    shortLabel: 'NC-45',
    venue: 'Atrium',
    bandSplDb: [60, 54, 49, 46, 44, 43],
    approxDba: 50,
  },
};

export const NOISE_CRITERION_LIST: NoiseCriterionSpec[] = Object.values(NOISE_CRITERIA);


