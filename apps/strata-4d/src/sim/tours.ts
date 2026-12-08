import { clamp, lerp } from './noise';
import type { PresetId, SliceConfig, SliceMode, ViewMode } from './types';

export interface TourCameraPose {
  /** Horizontal orbit azimuth around the diorama in radians */
  azimuthRad: number;
  /** Vertical polar angle from +Y axis in radians (clamped within orbit limits) */
  polarRad: number;
  /** Camera distance from target in world units */
  distance: number;
  /** Vertical look target in world units */
  targetY: number;
}

export interface TourChapter {
  id: string;
  title: string;
  eraLabel: string;
  narration: string;
  durationSec: number;
  startAgeMa: number;
  endAgeMa: number;
  sliceMode: SliceMode;
  startSlicePos: number;
  endSlicePos: number;
  azimuthDeg?: number;
  startCornerX?: number;
  endCornerX?: number;
  startCornerZ?: number;
  endCornerZ?: number;
  viewMode: ViewMode;
  showWindStreams?: boolean;
  showFossils?: boolean;
  showSeismic?: boolean;
  showPlateVectors?: boolean;
  startCurvature?: number;
  endCurvature?: number;
  startSeaLevelM?: number;
  endSeaLevelM?: number;
  startCamera: TourCameraPose;
  endCamera: TourCameraPose;
}

export interface PresetTour {
  presetId: PresetId;
  title: string;
  chapters: readonly TourChapter[];
}

export interface TourFrameState {
  chapterIndex: number;
  totalChapters: number;
  chapter: TourChapter;
  progress: number;
  ageMa: number;
  slice: SliceConfig;
  viewMode: ViewMode;
  showWindStreams: boolean;
  showFossils: boolean;
  showSeismic: boolean;
  showPlateVectors: boolean;
  planetaryCurvature: number;
  seaLevelMeters: number;
  camera: TourCameraPose;
}

export const TOUR_MIN_POLAR_RAD = 0.24;
export const TOUR_MAX_POLAR_RAD = Math.PI * 0.55;
export const TOUR_MIN_DISTANCE = 6.2;
export const TOUR_MAX_DISTANCE = 28.0;

export function easeInOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

/**
 * Shortest-arc angular interpolation in radians so camera orbits smoothly without spinning 360° backward.
 */
export function interpolateAngleShortest(a: number, b: number, t: number): number {
  const twoPi = Math.PI * 2;
  let diff = ((b - a + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
  if (diff < -Math.PI) diff += twoPi;
  return a + diff * clamp(t, 0, 1);
}

export const PRESET_TOURS: Record<PresetId, PresetTour> = {
  'himalayan-collision': {
    presetId: 'himalayan-collision',
    title: 'Himalayan Orogeny Exhibit',
    chapters: [
      {
        id: 'him-tethys',
        title: 'Closing the Ancient Tethys Sea',
        eraLabel: '500 → 330 Ma · Plate Convergence',
        narration:
          'At 500 Ma, the buoyant Indian craton races northward across the narrowing Tethys Ocean, sweeping thick marine limestone reefs toward Eurasia.',
        durationSec: 6.5,
        startAgeMa: 500,
        endAgeMa: 330,
        sliceMode: 'x',
        startSlicePos: -0.25,
        endSlicePos: 0.12,
        viewMode: 'biomes',
        showPlateVectors: true,
        showSeismic: false,
        showWindStreams: false,
        showFossils: false,
        startCamera: { azimuthRad: 0.62, polarRad: 1.02, distance: 17.8, targetY: -0.6 },
        endCamera: { azimuthRad: 0.96, polarRad: 0.94, distance: 16.4, targetY: -0.55 },
      },
      {
        id: 'him-uplift',
        title: 'Crustal Doubling & Alpine Folding',
        eraLabel: '330 → 160 Ma · Orogenic Uplift',
        narration:
          'Continental collision locks the suture: granite basement doubles in thickness while sandstone and limestone strata buckle into towering anticlines.',
        durationSec: 7.0,
        startAgeMa: 330,
        endAgeMa: 160,
        sliceMode: 'x',
        startSlicePos: 0.12,
        endSlicePos: -0.1,
        viewMode: 'tectonics',
        showPlateVectors: true,
        showSeismic: true,
        showWindStreams: false,
        showFossils: false,
        startCamera: { azimuthRad: 0.96, polarRad: 0.94, distance: 16.4, targetY: -0.55 },
        endCamera: { azimuthRad: 1.38, polarRad: 1.04, distance: 15.2, targetY: -0.45 },
      },
      {
        id: 'him-xray',
        title: 'Plunging Tethys Slab & Crustal Melt',
        eraLabel: '160 → 40 Ma · Subsurface X-Ray',
        narration:
          'X-Ray mode unveils the cold subducted oceanic slab diving beneath the Tibetan plateau alongside deep anatectic magma pockets and thrust quakes.',
        durationSec: 7.0,
        startAgeMa: 160,
        endAgeMa: 40,
        sliceMode: 'x',
        startSlicePos: -0.1,
        endSlicePos: 0.16,
        viewMode: 'xray',
        showSeismic: true,
        showPlateVectors: false,
        showWindStreams: false,
        showFossils: false,
        startCamera: { azimuthRad: 1.38, polarRad: 1.08, distance: 15.6, targetY: -0.95 },
        endCamera: { azimuthRad: 2.05, polarRad: 1.02, distance: 15.0, targetY: -0.85 },
      },
      {
        id: 'him-monsoon',
        title: 'Monsoon Wall & Tibetan Rain Shadow',
        eraLabel: '40 → 0 Ma · Orographic Climate',
        narration:
          'Moist southern monsoon winds condense into luminous cyan cloud bands on windward flanks before descending north as dry ochre Foehn winds.',
        durationSec: 7.0,
        startAgeMa: 40,
        endAgeMa: 0,
        sliceMode: 'x',
        startSlicePos: 0.16,
        endSlicePos: 0.08,
        viewMode: 'climate',
        showWindStreams: true,
        showSeismic: false,
        showPlateVectors: false,
        showFossils: false,
        startCamera: { azimuthRad: 2.05, polarRad: 0.86, distance: 16.8, targetY: -0.3 },
        endCamera: { azimuthRad: 0.72, polarRad: 0.78, distance: 16.2, targetY: -0.2 },
      },
      {
        id: 'him-fossils',
        title: 'Seafloor Ammonites at 8,000 Meters',
        eraLabel: 'Present Day · Fossil Horizons',
        narration:
          'Marine ammonites and crinoids deposited beneath the ancient Tethys Sea now crown glaciated Himalayan summits—proof of deep-time uplift.',
        durationSec: 7.0,
        startAgeMa: 0,
        endAgeMa: 0,
        sliceMode: 'corner',
        startSlicePos: 0.08,
        endSlicePos: 0.08,
        startCornerX: 0.24,
        endCornerX: 0.06,
        startCornerZ: 0.22,
        endCornerZ: 0.02,
        viewMode: 'biomes',
        showFossils: true,
        showWindStreams: false,
        showSeismic: false,
        startCurvature: 0.0,
        endCurvature: 0.55,
        startCamera: { azimuthRad: 0.72, polarRad: 0.78, distance: 16.2, targetY: -0.2 },
        endCamera: { azimuthRad: 0.42, polarRad: 0.92, distance: 14.8, targetY: -0.45 },
      },
    ],
  },

  'pacific-subduction': {
    presetId: 'pacific-subduction',
    title: 'Pacific Subduction & Ring of Fire',
    chapters: [
      {
        id: 'pac-trench',
        title: 'The 6 km Abyssal Subduction Trench',
        eraLabel: '500 → 300 Ma · Oceanic Convergence',
        narration:
          'Dense Pacific basalt dives eastward beneath buoyant continental granite, carving a deep abyssal trench and scraping an accretionary wedge.',
        durationSec: 6.5,
        startAgeMa: 500,
        endAgeMa: 300,
        sliceMode: 'z',
        startSlicePos: -0.22,
        endSlicePos: 0.06,
        viewMode: 'biomes',
        showPlateVectors: true,
        showSeismic: false,
        startCamera: { azimuthRad: 0.42, polarRad: 1.0, distance: 17.5, targetY: -0.7 },
        endCamera: { azimuthRad: 0.14, polarRad: 0.96, distance: 15.8, targetY: -0.7 },
      },
      {
        id: 'pac-benioff',
        title: 'Plunging Cold Slab & Wadati-Benioff Quakes',
        eraLabel: '300 → 140 Ma · Subsurface X-Ray',
        narration:
          'Beneath the overriding margin, the plunging cold slab generates a sloping curtain of deep megathrust earthquakes and flux-melted magma diapirs.',
        durationSec: 7.5,
        startAgeMa: 300,
        endAgeMa: 140,
        sliceMode: 'z',
        startSlicePos: 0.06,
        endSlicePos: -0.04,
        viewMode: 'xray',
        showSeismic: true,
        showPlateVectors: false,
        startCamera: { azimuthRad: 0.14, polarRad: 1.08, distance: 15.8, targetY: -1.0 },
        endCamera: { azimuthRad: -0.48, polarRad: 1.06, distance: 14.8, targetY: -0.95 },
      },
      {
        id: 'pac-arc',
        title: 'Rise of the Volcanic Cordillera',
        eraLabel: '140 → 20 Ma · Stratovolcano Arc',
        narration:
          'Water expelled from the sinking basalt lowers mantle melting points, feeding glowing magma chambers and a chain of towering arc stratovolcanoes.',
        durationSec: 6.5,
        startAgeMa: 140,
        endAgeMa: 20,
        sliceMode: 'z',
        startSlicePos: -0.04,
        endSlicePos: 0.2,
        viewMode: 'hypsometric',
        showSeismic: true,
        startCamera: { azimuthRad: -0.48, polarRad: 0.9, distance: 15.6, targetY: -0.45 },
        endCamera: { azimuthRad: 0.36, polarRad: 0.85, distance: 15.4, targetY: -0.4 },
      },
      {
        id: 'pac-climate',
        title: 'Westerlies & Coastal Rain-Shadow',
        eraLabel: '20 → 0 Ma · Atmospheric Ribbons',
        narration:
          'Oceanic westerlies climb the volcanic cordillera, unleashing lush coastal rainforests on the windward slope while parching the interior basin.',
        durationSec: 6.5,
        startAgeMa: 20,
        endAgeMa: 0,
        sliceMode: 'z',
        startSlicePos: 0.2,
        endSlicePos: 0.05,
        viewMode: 'climate',
        showWindStreams: true,
        showSeismic: false,
        startCamera: { azimuthRad: 0.36, polarRad: 0.82, distance: 16.4, targetY: -0.35 },
        endCamera: { azimuthRad: 0.82, polarRad: 0.78, distance: 16.0, targetY: -0.3 },
      },
      {
        id: 'pac-fence',
        title: 'Dual-Slice Structural Fence Diagram',
        eraLabel: 'Present Day · Fence & Fossils',
        narration:
          'Perpendicular stratigraphic fence walls reveal both the dipping subduction profile and along-arc magma chambers inside a translucent crust.',
        durationSec: 7.0,
        startAgeMa: 0,
        endAgeMa: 0,
        sliceMode: 'fence',
        startSlicePos: 0.05,
        endSlicePos: 0.05,
        startCornerX: -0.12,
        endCornerX: 0.14,
        startCornerZ: -0.08,
        endCornerZ: 0.08,
        viewMode: 'biomes',
        showFossils: true,
        showWindStreams: false,
        startCamera: { azimuthRad: 0.82, polarRad: 0.84, distance: 16.0, targetY: -0.55 },
        endCamera: { azimuthRad: 0.54, polarRad: 0.94, distance: 15.2, targetY: -0.6 },
      },
    ],
  },

  'east-african-rift': {
    presetId: 'east-african-rift',
    title: 'East African Continental Rifting',
    chapters: [
      {
        id: 'rift-plume',
        title: 'Buoyant Mantle Superplume Ignition',
        eraLabel: '500 → 320 Ma · Thermal Domation',
        narration:
          'A vast superplume rises from the deep asthenosphere, thermally doming an intact continental granite craton by more than two kilometers.',
        durationSec: 6.5,
        startAgeMa: 500,
        endAgeMa: 320,
        sliceMode: 'z',
        startSlicePos: -0.18,
        endSlicePos: 0.0,
        viewMode: 'xray',
        showSeismic: true,
        startCamera: { azimuthRad: 0.38, polarRad: 1.06, distance: 16.8, targetY: -0.85 },
        endCamera: { azimuthRad: -0.22, polarRad: 1.02, distance: 15.6, targetY: -0.85 },
      },
      {
        id: 'rift-graben',
        title: 'Stepped Normal Faults & Crustal Thinning',
        eraLabel: '320 → 140 Ma · Extensional Strain',
        narration:
          'As diverging plates pull east and west, stepped normal faults drop the axial graben floor while granite basement thins dramatically overhead.',
        durationSec: 7.0,
        startAgeMa: 320,
        endAgeMa: 140,
        sliceMode: 'z',
        startSlicePos: 0.0,
        endSlicePos: 0.16,
        viewMode: 'tectonics',
        showPlateVectors: true,
        showSeismic: true,
        startCamera: { azimuthRad: -0.22, polarRad: 0.96, distance: 15.6, targetY: -0.65 },
        endCamera: { azimuthRad: 0.45, polarRad: 0.92, distance: 15.2, targetY: -0.55 },
      },
      {
        id: 'rift-valley',
        title: 'Axial Volcanism & Rift Lake Basins',
        eraLabel: '140 → 30 Ma · Valley Fill',
        narration:
          'Incandescent axial fissures erupt fresh basalt along the rift floor while alluvial sediments accumulate between towering uplifted shoulders.',
        durationSec: 6.5,
        startAgeMa: 140,
        endAgeMa: 30,
        sliceMode: 'z',
        startSlicePos: 0.16,
        endSlicePos: -0.06,
        viewMode: 'biomes',
        showPlateVectors: false,
        showSeismic: false,
        startCamera: { azimuthRad: 0.45, polarRad: 0.9, distance: 15.2, targetY: -0.5 },
        endCamera: { azimuthRad: 0.92, polarRad: 0.84, distance: 15.4, targetY: -0.45 },
      },
      {
        id: 'rift-climate',
        title: 'Trade Winds Across Rift Shoulders',
        eraLabel: '30 → 0 Ma · Orographic Rain Shadow',
        narration:
          'Easterly trade winds rise over the eastern rift rim, shedding moisture on the highland escarpment before warming down into the valley floor.',
        durationSec: 6.5,
        startAgeMa: 30,
        endAgeMa: 0,
        sliceMode: 'z',
        startSlicePos: -0.06,
        endSlicePos: -0.06,
        viewMode: 'climate',
        showWindStreams: true,
        startCamera: { azimuthRad: 0.92, polarRad: 0.82, distance: 16.0, targetY: -0.35 },
        endCamera: { azimuthRad: 0.25, polarRad: 0.8, distance: 15.8, targetY: -0.35 },
      },
      {
        id: 'rift-sphere',
        title: 'Curved Planetary Lithosphere Sector',
        eraLabel: 'Present Day · Spherical Wedge',
        narration:
          'Morphing the diorama onto true planetary curvature shows how continental rifting splits Earth’s spherical lithosphere along a future ocean.',
        durationSec: 7.0,
        startAgeMa: 0,
        endAgeMa: 0,
        sliceMode: 'z',
        startSlicePos: -0.06,
        endSlicePos: -0.06,
        viewMode: 'biomes',
        showWindStreams: false,
        showFossils: true,
        startCurvature: 0.0,
        endCurvature: 0.9,
        startCamera: { azimuthRad: 0.25, polarRad: 0.8, distance: 15.8, targetY: -0.35 },
        endCamera: { azimuthRad: -0.36, polarRad: 0.94, distance: 16.6, targetY: -0.55 },
      },
    ],
  },

  'supercontinent-breakup': {
    presetId: 'supercontinent-breakup',
    title: 'Supercontinent Breakup & Ocean Birth',
    chapters: [
      {
        id: 'sup-pangaea',
        title: 'Intact Supercontinent Assembly',
        eraLabel: '500 → 360 Ma · Pangaea Craton',
        narration:
          'Half a billion years ago, a continuous Pangaea-scale landmass spans the globe, scarred by an ancient eroded continental mountain belt.',
        durationSec: 6.5,
        startAgeMa: 500,
        endAgeMa: 360,
        sliceMode: 'corner',
        startSlicePos: 0,
        endSlicePos: 0,
        startCornerX: 0.35,
        endCornerX: 0.14,
        startCornerZ: 0.32,
        endCornerZ: 0.1,
        viewMode: 'biomes',
        showPlateVectors: false,
        startCamera: { azimuthRad: 0.78, polarRad: 0.92, distance: 17.6, targetY: -0.55 },
        endCamera: { azimuthRad: 0.52, polarRad: 0.88, distance: 16.4, targetY: -0.55 },
      },
      {
        id: 'sup-plume',
        title: 'Tri-Radial Rift Triple Junction',
        eraLabel: '360 → 220 Ma · Mantle Plume X-Ray',
        narration:
          'A central mantle superplume fractures the supercontinent along a Y-shaped triple junction, injecting incandescent basaltic magma upward.',
        durationSec: 7.0,
        startAgeMa: 360,
        endAgeMa: 220,
        sliceMode: 'corner',
        startSlicePos: 0,
        endSlicePos: 0,
        startCornerX: 0.14,
        endCornerX: -0.02,
        startCornerZ: 0.1,
        endCornerZ: -0.02,
        viewMode: 'xray',
        showSeismic: true,
        startCamera: { azimuthRad: 0.52, polarRad: 1.0, distance: 16.4, targetY: -0.85 },
        endCamera: { azimuthRad: 1.15, polarRad: 0.98, distance: 15.6, targetY: -0.85 },
      },
      {
        id: 'sup-spread',
        title: 'Birth of the Mid-Ocean Spreading Ridge',
        eraLabel: '220 → 80 Ma · Diverging Plates',
        narration:
          'Three continental plates drift rapidly apart while fresh oceanic basalt wells up along an elevated axial mid-ocean spreading ridge.',
        durationSec: 7.0,
        startAgeMa: 220,
        endAgeMa: 80,
        sliceMode: 'corner',
        startSlicePos: 0,
        endSlicePos: 0,
        startCornerX: -0.02,
        endCornerX: 0.1,
        startCornerZ: -0.02,
        endCornerZ: 0.05,
        viewMode: 'tectonics',
        showPlateVectors: true,
        showSeismic: true,
        startCamera: { azimuthRad: 1.15, polarRad: 0.92, distance: 15.6, targetY: -0.55 },
        endCamera: { azimuthRad: 0.65, polarRad: 0.84, distance: 16.2, targetY: -0.5 },
      },
      {
        id: 'sup-margins',
        title: 'Fossil-Rich Passive Continental Shelves',
        eraLabel: '80 → 0 Ma · Marine Limestone',
        narration:
          'Thermal subsidence floods the drifting continental edges, building thick shallow-sea carbonate reefs preserved as fossiliferous limestone.',
        durationSec: 6.5,
        startAgeMa: 80,
        endAgeMa: 0,
        sliceMode: 'corner',
        startSlicePos: 0,
        endSlicePos: 0,
        startCornerX: 0.1,
        endCornerX: 0.1,
        startCornerZ: 0.05,
        endCornerZ: 0.05,
        viewMode: 'biomes',
        showFossils: true,
        showPlateVectors: false,
        showSeismic: false,
        startCamera: { azimuthRad: 0.65, polarRad: 0.84, distance: 16.2, targetY: -0.5 },
        endCamera: { azimuthRad: 0.95, polarRad: 0.86, distance: 15.8, targetY: -0.5 },
      },
      {
        id: 'sup-globe',
        title: 'Opening Ocean Winds on a Curved Planet',
        eraLabel: 'Present Day · Planetary Curvature',
        narration:
          'Diagonal trade winds now recharge moisture over the newly born ocean basin, transforming coastal margins across the curved lithosphere.',
        durationSec: 7.0,
        startAgeMa: 0,
        endAgeMa: 0,
        sliceMode: 'corner',
        startSlicePos: 0,
        endSlicePos: 0,
        startCornerX: 0.1,
        endCornerX: 0.1,
        startCornerZ: 0.05,
        endCornerZ: 0.05,
        viewMode: 'climate',
        showWindStreams: true,
        showFossils: false,
        startCurvature: 0.0,
        endCurvature: 0.85,
        startCamera: { azimuthRad: 0.95, polarRad: 0.86, distance: 15.8, targetY: -0.5 },
        endCamera: { azimuthRad: 0.35, polarRad: 0.92, distance: 16.8, targetY: -0.55 },
      },
    ],
  },

  'custom-sketch': {
    presetId: 'custom-sketch',
    title: 'Custom Sketched Planet Exhibit',
    chapters: [
      {
        id: 'sk-early',
        title: 'Primordial Painted Lithosphere',
        eraLabel: '500 → 320 Ma · Initial Plates',
        narration:
          'Your painted continental cratons, oceanic trenches, rifts, and hotspots initialize deep-time plate motion across a young planetary crust.',
        durationSec: 6.5,
        startAgeMa: 500,
        endAgeMa: 320,
        sliceMode: 'x',
        startSlicePos: -0.2,
        endSlicePos: 0.08,
        viewMode: 'biomes',
        showPlateVectors: true,
        startCamera: { azimuthRad: 0.65, polarRad: 0.96, distance: 17.2, targetY: -0.6 },
        endCamera: { azimuthRad: 1.05, polarRad: 0.92, distance: 16.0, targetY: -0.55 },
      },
      {
        id: 'sk-orogeny',
        title: 'Orogenic Folding & Rift Extension',
        eraLabel: '320 → 120 Ma · Tectonic Evolution',
        narration:
          'Convergent trenches uplift folded cordilleras while extensional rifts thin granite basement and trigger seismic hypocenters.',
        durationSec: 7.0,
        startAgeMa: 320,
        endAgeMa: 120,
        sliceMode: 'z',
        startSlicePos: -0.15,
        endSlicePos: 0.15,
        viewMode: 'tectonics',
        showSeismic: true,
        showPlateVectors: true,
        startCamera: { azimuthRad: 1.05, polarRad: 0.92, distance: 16.0, targetY: -0.55 },
        endCamera: { azimuthRad: 0.32, polarRad: 0.96, distance: 15.4, targetY: -0.55 },
      },
      {
        id: 'sk-xray',
        title: 'Subsurface Hotspots & Plunging Slabs',
        eraLabel: '120 → 20 Ma · Magma X-Ray',
        narration:
          'X-Ray mode exposes incandescent mantle hotspots, arc magma chambers, and plunging cold oceanic basalt slabs beneath your custom world.',
        durationSec: 7.0,
        startAgeMa: 120,
        endAgeMa: 20,
        sliceMode: 'z',
        startSlicePos: 0.15,
        endSlicePos: 0.0,
        viewMode: 'xray',
        showSeismic: true,
        startCamera: { azimuthRad: 0.32, polarRad: 1.04, distance: 15.6, targetY: -0.85 },
        endCamera: { azimuthRad: -0.45, polarRad: 1.0, distance: 15.2, targetY: -0.8 },
      },
      {
        id: 'sk-climate',
        title: 'Custom Winds, Rain Shadows & Fossils',
        eraLabel: '20 → 0 Ma · Mature Biosphere',
        narration:
          'Your prevailing wind vector sculpts windward emerald forests, alpine rain shadows, dendritic rivers, and uplifted marine fossil horizons.',
        durationSec: 7.0,
        startAgeMa: 20,
        endAgeMa: 0,
        sliceMode: 'corner',
        startSlicePos: 0.0,
        endSlicePos: 0.0,
        startCornerX: 0.2,
        endCornerX: 0.08,
        startCornerZ: 0.2,
        endCornerZ: 0.08,
        viewMode: 'climate',
        showWindStreams: true,
        showFossils: true,
        startCurvature: 0.0,
        endCurvature: 0.45,
        startCamera: { azimuthRad: -0.45, polarRad: 0.86, distance: 16.0, targetY: -0.4 },
        endCamera: { azimuthRad: 0.58, polarRad: 0.82, distance: 15.8, targetY: -0.4 },
      },
    ],
  },
};

export function getTourForPreset(presetId: PresetId): PresetTour {
  return PRESET_TOURS[presetId] ?? PRESET_TOURS['himalayan-collision'];
}

/**
 * Evaluates a smooth interpolated frame along a guided museum tour chapter.
 * Guarantees all deep-time, Cake-Slicer, curvature, and camera orbit coordinates stay strictly bounded.
 */
export function sampleTourFrame(
  tour: PresetTour,
  chapterIndex: number,
  chapterProgress: number
): TourFrameState {
  const totalChapters = tour.chapters.length;
  const clampedIdx = Math.max(0, Math.min(totalChapters - 1, Math.floor(chapterIndex)));
  const chapter = tour.chapters[clampedIdx];
  const rawT = clamp(chapterProgress, 0, 1);
  const easedT = easeInOutCubic(rawT);

  const ageMa = clamp(lerp(chapter.startAgeMa, chapter.endAgeMa, easedT), 0, 500);
  const position = clamp(lerp(chapter.startSlicePos, chapter.endSlicePos, easedT), -0.92, 0.92);
  const cornerX = clamp(
    lerp(chapter.startCornerX ?? 0.08, chapter.endCornerX ?? 0.08, easedT),
    -0.8,
    0.8
  );
  const cornerZ = clamp(
    lerp(chapter.startCornerZ ?? 0.06, chapter.endCornerZ ?? 0.06, easedT),
    -0.8,
    0.8
  );
  const azimuthDeg = (((chapter.azimuthDeg ?? (chapter.sliceMode === 'z' ? 90 : 0)) % 360) + 360) % 360;

  const camera: TourCameraPose = {
    azimuthRad: interpolateAngleShortest(chapter.startCamera.azimuthRad, chapter.endCamera.azimuthRad, easedT),
    polarRad: clamp(
      lerp(chapter.startCamera.polarRad, chapter.endCamera.polarRad, easedT),
      TOUR_MIN_POLAR_RAD,
      TOUR_MAX_POLAR_RAD
    ),
    distance: clamp(
      lerp(chapter.startCamera.distance, chapter.endCamera.distance, easedT),
      TOUR_MIN_DISTANCE,
      TOUR_MAX_DISTANCE
    ),
    targetY: clamp(lerp(chapter.startCamera.targetY, chapter.endCamera.targetY, easedT), -2.5, 2.0),
  };

  return {
    chapterIndex: clampedIdx,
    totalChapters,
    chapter,
    progress: rawT,
    ageMa,
    slice: {
      mode: chapter.sliceMode,
      position,
      azimuthDeg,
      cornerX,
      cornerZ,
    },
    viewMode: chapter.viewMode,
    showWindStreams: Boolean(chapter.showWindStreams),
    showFossils: Boolean(chapter.showFossils),
    showSeismic: Boolean(chapter.showSeismic),
    showPlateVectors: Boolean(chapter.showPlateVectors),
    planetaryCurvature: clamp(lerp(chapter.startCurvature ?? 0, chapter.endCurvature ?? 0, easedT), 0, 1),
    seaLevelMeters: clamp(lerp(chapter.startSeaLevelM ?? 0, chapter.endSeaLevelM ?? 0, easedT), -140, 80),
    camera,
  };
}
