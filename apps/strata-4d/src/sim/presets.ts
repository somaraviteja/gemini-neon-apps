import type { PresetConfig, PresetId } from './types';

export const PRESETS: Record<PresetId, PresetConfig> = {
  'himalayan-collision': {
    id: 'himalayan-collision',
    name: 'Himalayan Continental Collision',
    shortName: 'Himalayan Collision',
    subtitle: 'Tethys Closure · Crustal Doubling · Monsoon Rain Shadow',
    description:
      'Two buoyant continental cratons slam together after closing an ancient sea, thrusting marine fossil limestone 8 km skyward and casting a stark high-plateau rain shadow.',
    defaultSeed: 4201,
    // Monsoon wind blowing from south-southwest (+Z -> -Z, slight +X) directly into the east-west range
    windX: 0.25,
    windZ: -0.97,
    baseMoisture: 1.15,
    baseLatitudeTemp: 24,
    defaultAgeMa: 0,
    defaultSlice: {
      mode: 'x',
      position: 0.08,
      azimuthDeg: 0,
      cornerX: 0.12,
      cornerZ: 0.08,
    },
  },
  'pacific-subduction': {
    id: 'pacific-subduction',
    name: 'Pacific Subduction Trench & Volcanic Arc',
    shortName: 'Pacific Subduction',
    subtitle: 'Abyssal Trench · Plunging Cold Slab · Magma Arc Cordillera',
    description:
      'Dense oceanic basalt dives beneath continental granite along a 6 km abyssal trench, dewatering to fuel incandescent magma chambers and an active coastal volcanic arc.',
    defaultSeed: 7319,
    // Prevailing westerlies blowing from ocean (-X) onto the volcanic arc (+X)
    windX: 0.98,
    windZ: 0.18,
    baseMoisture: 1.25,
    baseLatitudeTemp: 19,
    defaultAgeMa: 0,
    defaultSlice: {
      mode: 'z',
      position: 0.05,
      azimuthDeg: 90,
      cornerX: 0.05,
      cornerZ: 0.05,
    },
  },
  'east-african-rift': {
    id: 'east-african-rift',
    name: 'East African Rift Valley',
    shortName: 'East African Rift',
    subtitle: 'Mantle Superplume · Stepped Graben Faults · Axial Volcanism',
    description:
      'A buoyant mantle superplume domes and splits an ancient granite craton apart along stepped normal faults, exposing upwelling magma beneath axial rift lakes.',
    defaultSeed: 9107,
    // Trade winds blowing from east (+X) across uplifted rift shoulders
    windX: -0.94,
    windZ: -0.34,
    baseMoisture: 0.92,
    baseLatitudeTemp: 27,
    defaultAgeMa: 0,
    defaultSlice: {
      mode: 'z',
      position: -0.06,
      azimuthDeg: 90,
      cornerX: 0.0,
      cornerZ: -0.06,
    },
  },
  'supercontinent-breakup': {
    id: 'supercontinent-breakup',
    name: 'Ancient Supercontinent Breakup',
    shortName: 'Supercontinent Breakup',
    subtitle: 'Tri-Radial Plume · Mid-Ocean Ridge · Drifting Passive Margins',
    description:
      'A Pangaea-scale landmass fractures along a Y-shaped rift triple junction, birthing a basaltic mid-ocean spreading ridge and fossil-rich passive continental shelves.',
    defaultSeed: 5583,
    // Prevailing diagonal trade winds across opening ocean
    windX: 0.78,
    windZ: -0.62,
    baseMoisture: 1.05,
    baseLatitudeTemp: 22,
    defaultAgeMa: 0,
    defaultSlice: {
      mode: 'corner',
      position: 0.0,
      azimuthDeg: 35,
      cornerX: 0.1,
      cornerZ: 0.05,
    },
  },
  'custom-sketch': {
    id: 'custom-sketch',
    name: 'Custom Tectonic Sketch World',
    shortName: 'Custom Sketch',
    subtitle: 'User-Painted Cratons · Custom Trenches · Mantle Hotspots',
    description:
      'A bespoke planet compiled from your painted continental cratons, subduction trenches, rift valleys, mantle hotspots, and prevailing wind vectors—evolved 500 Ma forward.',
    defaultSeed: 6401,
    windX: 0.85,
    windZ: -0.52,
    baseMoisture: 1.12,
    baseLatitudeTemp: 22,
    defaultAgeMa: 0,
    defaultSlice: {
      mode: 'x',
      position: 0.04,
      azimuthDeg: 0,
      cornerX: 0.08,
      cornerZ: 0.08,
    },
  },
};

export const PRESET_LIST: readonly PresetConfig[] = [
  PRESETS['himalayan-collision'],
  PRESETS['pacific-subduction'],
  PRESETS['east-african-rift'],
  PRESETS['supercontinent-breakup'],
];
