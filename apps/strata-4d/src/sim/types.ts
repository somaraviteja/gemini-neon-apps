export type PresetId =
  | 'himalayan-collision'
  | 'pacific-subduction'
  | 'east-african-rift'
  | 'supercontinent-breakup'
  | 'custom-sketch';

export type ViewMode =
  | 'biomes'
  | 'hypsometric'
  | 'tectonics'
  | 'climate'
  | 'xray';

export type SliceMode = 'x' | 'z' | 'azimuth' | 'corner' | 'fence' | 'none';

export type EpochId =
  | 'precambrian-rift'
  | 'supercontinent-collision'
  | 'orogenic-uplift'
  | 'erosion-basin-fill'
  | 'modern-relief';

export interface GeologicalEpoch {
  id: EpochId;
  name: string;
  shortName: string;
  startMa: number;
  endMa: number;
  color: string;
  summary: string;
}

export const GEOLOGICAL_EPOCHS: readonly GeologicalEpoch[] = [
  {
    id: 'precambrian-rift',
    name: 'Precambrian Rift & Passive Margin',
    shortName: 'Precambrian Rift',
    startMa: 500,
    endMa: 400,
    color: '#a855f7',
    summary: 'Early crustal rifting, nascent ocean basins, and thermal subsidence.',
  },
  {
    id: 'supercontinent-collision',
    name: 'Plate Convergence & Suturing',
    shortName: 'Plate Convergence',
    startMa: 400,
    endMa: 300,
    color: '#ef4444',
    summary: 'Oceanic slabs subduct into the mantle as continental cratons close in.',
  },
  {
    id: 'orogenic-uplift',
    name: 'Orogenic Uplift & Crustal Folding',
    shortName: 'Orogenic Uplift',
    startMa: 300,
    endMa: 180,
    color: '#f59e0b',
    summary: 'Intense compression buckles marine limestone and granite into alpine ranges.',
  },
  {
    id: 'erosion-basin-fill',
    name: 'Fluvial Incision & Basin Filling',
    shortName: 'Erosion & Basins',
    startMa: 180,
    endMa: 80,
    color: '#10b981',
    summary: 'Orographic monsoons carve dendritic river valleys and fill foreland troughs.',
  },
  {
    id: 'modern-relief',
    name: 'Modern Relief & Rain Shadows',
    shortName: 'Modern Relief',
    startMa: 80,
    endMa: 0,
    color: '#38bdf8',
    summary: 'Mature tectonic topography, alpine glaciers, active arcs, and stark rain shadows.',
  },
] as const;

/**
 * 7 contiguous stacked rock layers from BASE_DEPTH (-14 km) up to surface elevation,
 * plus intrusive magma plumes & descending subducting basalt slabs rendered in cross-section.
 */
export const STACKED_LAYER_COUNT = 7;

export const BASE_DEPTH_KM = -14.0;
export const MAX_ELEVATION_KM = 9.5;
export const MIN_ELEVATION_KM = -7.5;
export const SEA_LEVEL_KM = 0.0;

export type StratumKey =
  | 'mantle'
  | 'basalt'
  | 'granite'
  | 'sandstone'
  | 'limestone'
  | 'shale'
  | 'alluvium';

export interface StratumMeta {
  index: number;
  key: StratumKey;
  name: string;
  color: string;
  description: string;
}

export const STRATA_META: readonly StratumMeta[] = [
  {
    index: 0,
    key: 'mantle',
    name: 'Asthenosphere / Mantle',
    color: '#4a1c24',
    description: 'Hot ductile peridotite mantle driving plate convection and plumes.',
  },
  {
    index: 1,
    key: 'basalt',
    name: 'Basalt Oceanic Crust',
    color: '#2c3d55',
    description: 'Dense mafic oceanic lithosphere & descending cold subducting slabs.',
  },
  {
    index: 2,
    key: 'granite',
    name: 'Granite Continental Basement',
    color: '#9b7672',
    description: 'Buoyant crystalline felsic craton thickened during continental collision.',
  },
  {
    index: 3,
    key: 'sandstone',
    name: 'Folded Sandstone Beds',
    color: '#cc7b40',
    description: 'Cross-bedded ancient clastic strata buckled into anticlines & synclines.',
  },
  {
    index: 4,
    key: 'limestone',
    name: 'Marine Fossil Limestone',
    color: '#dfd5b8',
    description: 'Carbonate reef & shallow-sea fossil horizons uplifted into mountain peaks.',
  },
  {
    index: 5,
    key: 'shale',
    name: 'Upper Shale & Mudstone',
    color: '#5c6b63',
    description: 'Fine-grained basin cover sheared by thrust faults and stripped on ridges.',
  },
  {
    index: 6,
    key: 'alluvium',
    name: 'Alluvial Topsoil & Fill',
    color: '#968255',
    description: 'Young fluvial gravel, river deltas, and fertile valley sediment.',
  },
] as const;

export const MAGMA_LEGEND_META = {
  name: 'Magma Plumes & Intrusions',
  color: '#ff6a1a',
  description: 'Incandescent partial-melt diapirs & volcanic conduits piercing the crust.',
};

export type BiomeKey =
  | 'abyssal-ocean'
  | 'continental-shelf'
  | 'coastal-forest'
  | 'temperate-highland'
  | 'alpine-tundra'
  | 'snow-peaks'
  | 'rain-shadow-desert'
  | 'volcanic-highlands';

export interface BiomeMeta {
  index: number;
  key: BiomeKey;
  name: string;
  color: string;
}

export const BIOME_META: readonly BiomeMeta[] = [
  { index: 0, key: 'abyssal-ocean', name: 'Abyssal Ocean', color: '#0c2340' },
  { index: 1, key: 'continental-shelf', name: 'Continental Shelf', color: '#1b6b7a' },
  { index: 2, key: 'coastal-forest', name: 'Windward Emerald Forest', color: '#246b45' },
  { index: 3, key: 'temperate-highland', name: 'Temperate Foothills', color: '#4d7c4a' },
  { index: 4, key: 'alpine-tundra', name: 'Alpine Tundra & Scree', color: '#7a776d' },
  { index: 5, key: 'snow-peaks', name: 'Glaciated Snow Peaks', color: '#edf3f8' },
  { index: 6, key: 'rain-shadow-desert', name: 'Rain-Shadow Desert', color: '#c89b62' },
  { index: 7, key: 'volcanic-highlands', name: 'Volcanic Basalt Highlands', color: '#3b3337' },
] as const;

export interface PresetConfig {
  id: PresetId;
  name: string;
  shortName: string;
  subtitle: string;
  description: string;
  defaultSeed: number;
  windX: number;
  windZ: number;
  baseMoisture: number;
  baseLatitudeTemp: number;
  defaultSlice: SliceConfig;
  defaultAgeMa: number;
}

export interface SliceConfig {
  mode: SliceMode;
  /** Normalized slice offset along normal in [-0.95, 0.95] */
  position: number;
  /** Azimuth angle in degrees [0, 360) for arbitrary cut direction */
  azimuthDeg: number;
  /** Secondary cut position for 'corner' quadrant wedge mode [-0.85, 0.85] */
  cornerX: number;
  cornerZ: number;
}

export interface GeologicalState {
  presetId: PresetId;
  seed: number;
  gridSize: number;
  ageMa: number;
  epoch: GeologicalEpoch;
  windX: number;
  windZ: number;
  /** Surface elevation in km relative to sea level (0.0) */
  elevation: Float32Array;
  /** 0 = oceanic basalt, 1 = continental granite */
  crustType: Float32Array;
  /** Discrete tectonic plate ID (0, 1, 2) */
  plateId: Uint8Array;
  /** Plate velocity X, Z in cm/yr */
  velX: Float32Array;
  velZ: Float32Array;
  /** Tectonic strain rate: >0 convergent compression, <0 divergent rifting */
  strain: Float32Array;
  /** Cumulative fault throw (km) for visible thrust/normal fault offsets */
  faultSlip: Float32Array;
  /** Sedimentary fold amplitude & phase */
  foldAmp: Float32Array;
  foldPhase: Float32Array;
  /** Top elevation of magma intrusion/plume (km), <= BASE_DEPTH_KM if absent */
  magmaHeight: Float32Array;
  /** Magma incandescence [0..1] */
  magmaTemp: Float32Array;
  /** Top elevation of cold descending subducting basalt slab (km), <= BASE_DEPTH_KM if absent */
  slabTop: Float32Array;
  /** Slab thickness in km (0 if absent) */
  slabThickness: Float32Array;
  /** Active surface volcanic / rift vent intensity [0..1] */
  volcanism: Float32Array;
  /** Normalized fluvial drainage flow accumulation [0..1] */
  riverFlow: Float32Array;
  /** Annual precipitation in mm/yr [20..4200] */
  precipitation: Float32Array;
  /** Mean annual surface temperature in °C */
  temperature: Float32Array;
  /** Classified biome index (0..7) */
  biome: Uint8Array;
  /**
   * 7 stacked physical layer thicknesses (km) in strict bottom-to-top order:
   * [mantle, basalt, granite, sandstone, limestone, shale, alluvium].
   * Every thickness >= 0 and sum(layerThickness[0..6]) === elevation - BASE_DEPTH_KM.
   */
  layerThickness: Float32Array[];
  /** Summary metrics for telemetry & diagnostics */
  stats: GeologicalStats;
}

export interface GeologicalStats {
  minElevationKm: number;
  maxElevationKm: number;
  meanLandElevationKm: number;
  landFraction: number;
  maxPrecipitationMm: number;
  meanPrecipitationMm: number;
  activeVolcanicCells: number;
  maxCrustThicknessKm: number;
}

export interface GeologicalTimeline {
  preset: PresetConfig;
  seed: number;
  gridSize: number;
  /** Snapshots ordered from 500 Ma (index 0) down to 0 Ma (last index) */
  snapshots: GeologicalState[];
  stepMa: number;
}

export interface CrossSectionSample {
  /** Parameter t along the slice [0, 1] */
  t: number;
  /** Normalized world coordinates in [-1, 1] */
  x: number;
  z: number;
  elevation: number;
  /** Cumulative top elevation (km) of each of the 7 stacked layers */
  layerTops: [number, number, number, number, number, number, number];
  /** Individual layer thicknesses (km) */
  layerThicknesses: [number, number, number, number, number, number, number];
  magmaHeight: number;
  magmaTemp: number;
  slabTop: number;
  slabThickness: number;
  faultSlip: number;
  strain: number;
  foldPhase: number;
  precipitation: number;
  temperature: number;
  riverFlow: number;
  volcanism: number;
  biomeIndex: number;
}

export interface CrossSectionProfile {
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  normalX: number;
  normalZ: number;
  lengthNorm: number;
  samples: CrossSectionSample[];
}

export interface ProbeReading {
  x: number;
  z: number;
  elevationKm: number;
  biome: BiomeMeta;
  precipitationMm: number;
  temperatureC: number;
  strain: number;
  riverFlow: number;
  volcanism: number;
  magmaDepthKm: number | null;
  layerThicknesses: number[];
  /** M21 — Surface geothermal heat-flow density in mW/m² */
  heatFlowMwM2?: number;
  /** M23 — Active Strahler stream order (0 if non-channel, 1..5 for stream channel) */
  strahlerOrder?: number;
  /** M23 — Major watershed basin ID (1..6) or 0 if ocean/minor */
  watershedId?: number;
  /** M24 — Airy isostatic crustal root thickness beneath elevated terrain (km) */
  airyRootKm?: number;
  /** M24 — Total Airy Moho depth below sea level (km) */
  mohoDepthKm?: number;
  /** M24 — Glacial-load depression (<0) or post-glacial / forebulge rebound (>0) in meters */
  glacialReboundM?: number;
}

export const EUSTATIC_MIN_M = -140;
export const EUSTATIC_MAX_M = 80;

export interface SeaLevelMetrics {
  seaLevelMeters: number;
  seaLevelKm: number;
  globalTempDeltaC: number;
  oceanFraction: number;
  landFraction: number;
  /** Integrated relative ocean water column volume (normalized grid cell units * km) */
  oceanVolumeUnits: number;
  /** Fraction of cells under alpine/glacial snow & ice cover */
  glacialFraction: number;
}

export interface BoreholeInterval {
  layerIndex: number;
  key: StratumKey;
  name: string;
  color: string;
  topKm: number;
  bottomKm: number;
  thicknessKm: number;
  /** Depth measured downward from drill collar (km, >= 0) */
  depthTopKm: number;
  depthBottomKm: number;
  /** Radiometric age (Ma) increasing monotonically with stratigraphic depth */
  radiometricAgeMa: number;
  fossilMarker: string | null;
  lithologyNote: string;
}

export interface BoreholeCore {
  x: number;
  z: number;
  surfaceElevationKm: number;
  seaLevelKm: number;
  isSubmarine: boolean;
  waterDepthKm: number;
  biome: BiomeMeta;
  ageMa: number;
  totalCoreDepthKm: number;
  intervals: BoreholeInterval[];
  magmaInterceptDepthKm: number | null;
  slabInterceptRangeKm: [number, number] | null;
}

export type SeismicZoneType = 'subduction' | 'thrust' | 'rift' | 'volcanic';

export interface SeismicHypocenter {
  id: number;
  /** Normalized horizontal coords in [-1, 1] */
  x: number;
  z: number;
  /** Elevation in km (negative = below sea level, down to BASE_DEPTH_KM) */
  elevationKm: number;
  /** Depth below local terrain surface in km (>= 0) */
  depthBelowSurfaceKm: number;
  /** Moment magnitude Mw [3.8 .. 8.9] */
  magnitude: number;
  zoneType: SeismicZoneType;
  /** Deterministic animation phase [0 .. 1) */
  phase: number;
}

/** M11 — Dual-slice intersecting fence diagram cross-section bundle */
export interface DualFenceProfiles {
  fenceX: number;
  fenceZ: number;
  /** Full E–W profile along z = fenceZ */
  profileZ: CrossSectionProfile;
  /** Full N–S profile along x = fenceX */
  profileX: CrossSectionProfile;
  /** Exact intersection sample from each wall at (fenceX, fenceZ) */
  intersectionZ: CrossSectionSample;
  intersectionX: CrossSectionSample;
}

/** M09 — Live Hydraulic Erosion & Sediment Transport State */
export interface ErosionTelemetry {
  totalDroplets: number;
  /** Total volume eroded from terrain (km^3) */
  erodedVolumeKm3: number;
  /** Total sediment deposited onto alluvial fans/plains (km^3) */
  depositedVolumeKm3: number;
  /** Suspended sediment flushed past coastal/map boundaries into deep sea (km^3) */
  outflowVolumeKm3: number;
  /** Deepest incised river canyon depth relative to initial relief (km) */
  maxCanyonDepthKm: number;
  /** Number of lowland/coastal cells accumulating alluvial fan deltas */
  deltaCells: number;
}

export interface HydraulicDropletTrace {
  x: number;
  z: number;
  elevationKm: number;
  sediment: number;
  speed: number;
  isDelta: boolean;
}

export interface HydraulicErosionState {
  gridSize: number;
  /** Immutable snapshot of base relief before erosion */
  baseElevation: Float32Array;
  /** Cumulative elevation change per cell: < 0 = canyon incision, > 0 = alluvial fan deposition */
  erosionDelta: Float32Array;
  /** Ephemeral glowing sediment transport pulse intensity [0..1] along active valleys */
  sedimentFlux: Float32Array;
  /** Cumulative alluvial delta deposition thickness per cell (km) */
  deltaDeposit: Float32Array;
  /** Deterministic PRNG state */
  rngState: number;
  telemetry: ErosionTelemetry;
}

export interface HydraulicStepResult {
  telemetry: ErosionTelemetry;
  traces: HydraulicDropletTrace[];
}

/** M13 — Paleontological Fossil Horizon Site */
export type FossilTaxon = 'ammonite' | 'crinoid' | 'trilobite' | 'brachiopod' | 'coral';

export interface FossilSite {
  id: string;
  x: number;
  z: number;
  /** Current terrain surface elevation in km */
  surfaceElevationKm: number;
  /** Mid-horizon elevation of the marine fossil limestone seam in km */
  horizonElevationKm: number;
  /** Depth of marine limestone horizon below current surface (km) */
  burialDepthKm: number;
  /** Original shallow marine depositional depth in meters (negative) */
  depositionalDepthM: number;
  /** Net tectonic uplift in meters from seafloor deposition to current altitude */
  upliftMeters: number;
  /** Radiometric age of the fossil horizon (Ma) */
  ageMa: number;
  periodName: string;
  speciesName: string;
  commonName: string;
  taxon: FossilTaxon;
  formation: string;
  significance: string;
}

/** M15 — Spherical Planetary Wedge Curvature */
export const SPHERICAL_MIN_RADIUS = 14.5;

export interface Vec3Coords {
  x: number;
  y: number;
  z: number;
}

/** M16 — 3D Atmospheric Jetstream & Orographic Adiabatic Ribbon Trails */
export type AtmosphericRegime = 'oceanic-vapor' | 'orographic-cloud' | 'foehn-descent';

export interface AtmosphericRibbonPoint {
  /** Normalized progress along streamline [0..1] */
  t: number;
  /** Normalized horizontal coordinates in [-1..1] */
  x: number;
  z: number;
  /** Underlying terrain surface elevation (km) */
  terrainElevationKm: number;
  /** Streamline altitude above sea level (km), smoothly arcing above mountain ridges */
  altitudeKm: number;
  /** Air parcel temperature (°C) under dry/moist adiabatic lapse rates */
  temperatureC: number;
  /** Relative humidity [0..1]: saturated oceanic vapor -> 1.0 in clouds -> dry Foehn descent */
  relativeHumidity: number;
  /** Orographic cloud condensation intensity [0..1] */
  condensation: number;
  /** Classified thermodynamic regime along the parcel trajectory */
  regime: AtmosphericRegime;
}

export interface AtmosphericRibbon {
  id: number;
  laneOffset: number;
  altitudeBandKm: number;
  phase: number;
  points: AtmosphericRibbonPoint[];
}

/** M19 — Structural Geology Dip/Strike Compass & Fold Wavelength Analyzer */
export type FoldStructureType =
  | 'Anticline Crest'
  | 'Syncline Trough'
  | 'Monocline Limb'
  | 'Horizontal Strata';

export type FaultSenseType = 'thrust' | 'normal' | 'strike-slip' | 'none';

export interface FaultThrowVector {
  sense: FaultSenseType;
  /** Total fault displacement magnitude (km) */
  magnitudeKm: number;
  /** Vertical throw component (km, positive = hanging-wall uplift/thrust, negative = normal drop) */
  verticalKm: number;
  /** Horizontal heave component (km) */
  horizontalKm: number;
  /** Slip azimuth in compass degrees [0..360) */
  azimuthDeg: number;
}

export interface StructuralReading {
  x: number;
  z: number;
  /** Reference folded sedimentary bedding horizon elevation (km) */
  horizonElevationKm: number;
  /** Bedding dip angle from horizontal in degrees [0..90] */
  dipAngleDeg: number;
  /** Down-dip compass azimuth in degrees [0..360), 0=N, 90=E */
  dipDirectionDeg: number;
  /** Right-hand-rule strike azimuth in degrees [0..360) */
  strikeAzimuthDeg: number;
  /** Dominant principal bedding curvature (km^-1): < 0 anticline arch, > 0 syncline trough */
  curvature: number;
  /** Structural fold classification */
  foldClass: FoldStructureType;
  /** Dominant fold wavelength in km along the local fold profile (null if strata are flat) */
  foldWavelengthKm: number | null;
  /** Local fault throw & slip sense vector */
  faultThrow: FaultThrowVector;
  /** Compass-formatted Brunton strike/dip string (e.g. "042° / 36° SE") */
  notation: string;
}

/** M21 — Live Mantle Convection & Subsurface Heat-Flow Vector Field */
export type ConvectionRegime = 'upwelling' | 'lateral' | 'downwelling';

export interface ConvectionStreamPoint {
  /** Normalized progress along streamline [0..1] */
  t: number;
  /** Normalized horizontal coords in [-1..1] */
  x: number;
  z: number;
  /** Subsurface elevation in km within asthenosphere/lithosphere */
  elevationKm: number;
  /** Normalized thermal buoyancy [0..1]: 1 = hot crimson upwelling, 0.5 = orange lateral, 0 = cyan cold slab pull */
  temperatureNorm: number;
  /** Local flow speed magnitude (cm/yr equivalent) */
  speed: number;
  /** Classified convection branch */
  regime: ConvectionRegime;
}

export interface ConvectionStreamline {
  id: number;
  phase: number;
  dominantRegime: ConvectionRegime;
  points: ConvectionStreamPoint[];
}

export interface MantleConvectionField {
  gridSize: number;
  /** Surface geothermal heat-flow density (mW/m²) per grid cell */
  heatFlowMwM2: Float32Array;
  minHeatFlowMwM2: number;
  maxHeatFlowMwM2: number;
  meanHeatFlowMwM2: number;
  /** 3D subsurface asthenospheric thermal convection streamlines */
  streamlines: ConvectionStreamline[];
}

/** M22 — Interactive Paleoclimate & Biome Distribution Analytics */
export type BiomeAnalyticsKey =
  | 'ocean'
  | 'rainforest'
  | 'temperate'
  | 'tundra'
  | 'glacial'
  | 'desert';

export interface BiomeBreakdownItem {
  key: BiomeAnalyticsKey;
  label: string;
  color: string;
  /** Exact surface fraction in [0..1]; sum across all 6 categories === 1.0 */
  fraction: number;
  /** Percentage in [0..100]; sum === 100.0 */
  percent: number;
}

export interface PaleoclimateSnapshotMetrics {
  ageMa: number;
  /** Mean land elevation in km above sea level (0 if ocean world) */
  meanElevationKm: number;
  /** Surface glaciation percentage [0..100] */
  glaciationPct: number;
  /** Rain-shadow desert / aridity percentage [0..100] */
  aridityPct: number;
  /** Ocean coverage percentage [0..100] */
  oceanPct: number;
  /** Mean annual land precipitation (mm/yr) */
  meanLandPrecipMm: number;
  /** 6-category surface biome distribution summing to 100% */
  biomes: BiomeBreakdownItem[];
}

export interface PaleoclimateSeries {
  seaLevelMeters: number;
  /** Ordered from 500 Ma (index 0) down to 0 Ma (last index) */
  points: PaleoclimateSnapshotMetrics[];
  maxElevationKm: number;
}

/** M23 — Dynamic River Watershed & Strahler Stream-Order Basin Explorer */
export interface WatershedStreamPoint {
  x: number;
  z: number;
  elevationKm: number;
  strahlerOrder: number;
  dischargeM3s: number;
}

export interface WatershedSegment {
  x0: number;
  z0: number;
  elev0Km: number;
  x1: number;
  z1: number;
  elev1Km: number;
  strahlerOrder: number;
  basinId: number;
}

export interface WatershedBasin {
  /** 1-based rank ID (1 = largest major watershed) */
  id: number;
  name: string;
  colorHex: string;
  colorRgb: [number, number, number];
  cellCount: number;
  /** Catchment area in km² */
  areaKm2: number;
  /** Highest Strahler stream order reached in this basin (1..5) */
  maxStrahlerOrder: number;
  /** Estimated river mouth runoff discharge in m³/s */
  dischargeM3s: number;
  /** Mean annual precipitation across catchment (mm/yr) */
  meanPrecipitationMm: number;
  /** Alpine headwater coordinates & elevation */
  headwaterX: number;
  headwaterZ: number;
  headwaterElevKm: number;
  /** Coastal delta / outlet mouth coordinates & elevation */
  mouthX: number;
  mouthZ: number;
  mouthElevKm: number;
  /** Continuous primary trunk river path from headwater to coastal delta */
  mainStem: WatershedStreamPoint[];
  /** Tributary & trunk segments (Strahler order >= 2 or significant channels) for 3D rendering */
  segments: WatershedSegment[];
}

export interface WatershedAnalysis {
  gridSize: number;
  seaLevelKm: number;
  /** D8 steepest-descent downstream cell index (-1 for ocean or outlet) */
  flowDir: Int32Array;
  /** Upstream contributing cell count (1 for land headwaters, 0 for ocean) */
  flowAccum: Float32Array;
  /** Exact Strahler stream order per grid cell (0 for ocean/hillslope, 1..5 for stream channels) */
  strahlerOrder: Uint8Array;
  /** Top major watershed ID per cell (1..K for top basins, 0 for ocean or minor catchments) */
  basinId: Uint8Array;
  /** Drainage divide boundary indicator (0..1) where adjacent cells drain to different basins */
  divideMask: Float32Array;
  /** Top major watersheds ranked by discharge / catchment area */
  basins: WatershedBasin[];
}

/** M24 — Airy Isostatic Rebound & Crustal Root Flexure Visualizer */
export interface IsostaticSample {
  /** Normalized horizontal coords in [-1, 1] */
  x: number;
  z: number;
  /** Terrain surface elevation (km relative to 0 km datum) */
  elevationKm: number;
  /** Exact Airy crustal root thickness r_root = max(0, h) * rho_c / (rho_m - rho_c) in km */
  airyRootKm: number;
  /** Total physical Moho depth below sea level in km */
  mohoDepthKm: number;
  /** Local glacial ice-sheet load thickness in km (>= 0) */
  glacialLoadKm: number;
  /** Signed lithospheric flexural displacement in meters (< 0 depression, > 0 forebulge / rebound) */
  reboundMeters: number;
  /** Scaled Moho elevation in 2D Cross-Section vertical coordinates [BASE_DEPTH_KM..0] (km) */
  mohoPlotKm: number;
  /** Unloaded baseline Moho elevation in 2D Cross-Section coordinates (km) for visual flexure shading */
  baselineMohoPlotKm: number;
}

export interface IsostaticProfile {
  seaLevelMeters: number;
  samples: IsostaticSample[];
  maxAiryRootKm: number;
  maxMohoDepthKm: number;
  /** Most negative glacial depression along profile (m, <= 0) */
  minReboundMeters: number;
  /** Most positive forebulge / post-glacial rebound along profile (m, >= 0) */
  maxReboundMeters: number;
}

/** M25 — Earthquake Moment-Tensor Focal Mechanism ("Beachball") Inspector */
export type FocalRegime =
  | 'Megathrust Subduction'
  | 'Normal Rift'
  | 'Continental Thrust'
  | 'Intraslab Down-Dip'
  | 'Volcanic Strike-Slip';

export interface NodalPlane {
  /** Right-hand-rule strike azimuth in degrees [0, 360) */
  strikeDeg: number;
  /** Fault dip angle from horizontal in degrees [0, 90] */
  dipDeg: number;
  /** Rake (slip vector angle on fault plane) in degrees [-180, 180] */
  rakeDeg: number;
}

/** Symmetric Aki-Richards normalized double-couple moment tensor in (North, East, Down) coordinates */
export interface MomentTensorNED {
  mnn: number;
  mee: number;
  mdd: number;
  mne: number;
  mnd: number;
  med: number;
}

export interface PrincipalAxis {
  /** Compass trend azimuth in degrees [0, 360) */
  trendDeg: number;
  /** Plunge angle below horizontal in degrees [0, 90] */
  plungeDeg: number;
}

export interface FocalMechanism {
  eventId: number;
  magnitude: number;
  depthKm: number;
  regime: FocalRegime;
  accentColor: string;
  plane1: NodalPlane;
  plane2: NodalPlane;
  tensor: MomentTensorNED;
  pAxis: PrincipalAxis;
  tAxis: PrincipalAxis;
  bAxis: PrincipalAxis;
  /** Scalar seismic moment M0 in N·m (10^(1.5 * Mw + 9.1)) */
  seismicMomentNm: number;
  summary: string;
}

/** M26 — Multi-Epoch Deep-Time Split Cross-Section Comparator */
export interface CrossSectionCompareOverlay {
  /** Baseline earlier epoch age in Ma (default 500 Ma primordial state) */
  baselineAgeMa: number;
  /** Current active epoch age in Ma */
  currentAgeMa: number;
  /** Cross-section profile sampled along the exact same slice plane at baselineAgeMa */
  baselineProfile: CrossSectionProfile;
  /** Cumulative peak topography delta: max(current.elev) - max(baseline.elev) in km */
  deltaPeakKm: number;
  /** Maximum pointwise uplift along the slice: max_i(current[i].elev - baseline[i].elev) in km */
  maxLocalUpliftKm: number;
  /** Mean elevation change along the slice in km */
  meanDeltaKm: number;
}

/** M27 — Shareable Seeded Planet URLs & JSON World Export/Import */
export type WorldSketchBase = 'empty' | 'starter' | 'random';

export interface WorldSketchStroke {
  b: 'craton' | 'trench' | 'hotspot' | 'rift' | 'wind';
  x: number;
  z: number;
  r: number;
  s?: number;
  dx?: number;
  dz?: number;
}

export interface WorldSharePayload {
  version: number;
  presetId: PresetId;
  seed: number;
  ageMa: number;
  slice: SliceConfig;
  viewMode: ViewMode;
  verticalExaggeration: number;
  planetaryCurvature: number;
  seaLevelMeters: number;
  sketchBase?: WorldSketchBase;
  sketchSeed?: number;
  sketchWind?: [number, number];
  sketchStrokes?: WorldSketchStroke[];
}

/** M28 — Cinematic Exhibition Camera Presets & Auto-Flyover Mode */
export type CameraPresetId =
  | 'alpine-peak'
  | 'abyssal-trench'
  | 'magma-cutaway'
  | 'orbital-wedge';

export interface CameraPose {
  azimuthRad: number;
  polarRad: number;
  distance: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

export interface CameraPresetConfig {
  id: CameraPresetId;
  label: string;
  shortLabel: string;
  description: string;
  pose: CameraPose;
  arcLift: number;
}

/** M29 — Interactive Geology Field-Work Challenges & Scored Identification Labs */
export type ChallengeId =
  | 'uplifted-marine-fossil'
  | 'drill-magma-chamber'
  | 'steep-fold-limb'
  | 'ice-age-shelf-exposure';

export interface FieldChallengeDef {
  id: ChallengeId;
  number: number;
  title: string;
  objective: string;
  hint: string;
  targetLabel: string;
}

export interface ChallengeEvaluationContext {
  state: GeologicalState;
  seaLevelMeters: number;
  showFossils: boolean;
  inspectedFossil: FossilSite | null;
  peakInspectedFossilAltKm: number;
  drilledCore: BoreholeCore | null;
  hasDrilledMagmaIntercept: boolean;
  measuredStructure: StructuralReading | null;
  maxMeasuredFoldDipDeg: number;
}

export interface ChallengeStatus {
  def: FieldChallengeDef;
  completed: boolean;
  /** Progress fraction in [0..1] */
  progress: number;
  /** Human-readable live telemetry readout */
  readingText: string;
}

export interface ChallengeLabSummary {
  completedCount: number;
  totalCount: number;
  scorePct: number;
  allComplete: boolean;
  exposedShelfFraction: number;
  items: ChallengeStatus[];
}




