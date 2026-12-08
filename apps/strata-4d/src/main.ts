import './styles.css';
import { evaluateFieldChallenges } from './sim/challenges';
import {
  BIOME_ANALYTICS_META,
  computePaleoclimateSeries,
  computePaleoclimateSnapshot,
} from './sim/climateAnalytics';
import { sampleHeatFlowAt } from './sim/convection';
import {
  computeSeaLevelMetrics,
  DEFAULT_GRID_SIZE,
  DEFAULT_STEP_MA,
  probeState,
  sampleSegmentCrossSection,
  sampleTimeline,
  simulateTimeline,
  TIMELINE_START_MA,
} from './sim/geology';
import { computeCrossSectionIsostasy, sampleIsostasyAt } from './sim/isostasy';
import { PRESET_LIST, PRESETS } from './sim/presets';
import { computeFocalMechanism, formatSeismicMoment } from './sim/seismology';
import {
  clearSketch,
  compileSketchTimeline,
  createStarterSketch,
  paintSketchBrush,
  randomizeSketch,
  renderSketchMapCanvas,
  SKETCH_BRUSHES,
  summarizeSketch,
  type SketchBrushType,
  type TectonicSketch,
} from './sim/sketchEditor';
import { analyzeStructureAt } from './sim/structure';
import { getTourForPreset, sampleTourFrame, type PresetTour } from './sim/tours';
import {
  GEOLOGICAL_EPOCHS,
  MAGMA_LEGEND_META,
  STACKED_LAYER_COUNT,
  STRATA_META,
  type BoreholeCore,
  type CameraPresetId,
  type ChallengeId,
  type CrossSectionCompareOverlay,
  type CrossSectionProfile,
  type ErosionTelemetry,
  type FossilSite,
  type FossilTaxon,
  type GeologicalState,
  type GeologicalTimeline,
  type PaleoclimateSeries,
  type PresetId,
  type ProbeReading,
  type SeismicHypocenter,
  type SliceConfig,
  type SliceMode,
  type StructuralReading,
  type ViewMode,
  type WatershedAnalysis,
  type WatershedBasin,
  type WorldSharePayload,
  type WorldSketchBase,
  type WorldSketchStroke,
} from './sim/types';
import {
  decodeWorldHash,
  downloadWorldJson,
  encodeWorldHash,
  parseWorldJson,
  reconstructSketchFromPayload,
  serializeWorldJson,
  WORLD_SHARE_VERSION,
} from './sim/worldShare';
import { renderBeachballSvg } from './viz/BeachballSvg';
import {
  ageMaFromClimateCanvasX,
  renderClimateAnalyticsCanvas,
} from './viz/ClimateAnalyticsCanvas';
import { renderBoreholeCoreCanvas } from './viz/CoreLogCanvas';
import {
  computeCrossSectionCompare,
  foldClassAccentColor,
  renderCrossSectionCanvas,
  renderDipStrikeCompassSvg,
  type CrossSectionHoverOverlay,
} from './viz/CrossSectionCanvas';
import {
  downloadCanvasPng,
  downloadSvgPlate,
  generateCrossSectionSvgPlate,
  stampSnapshotWatermark,
} from './viz/exportPlate';
import { CAMERA_PRESETS, StrataScene, type SceneDisplayOptions } from './viz/StrataScene';
import {
  formatTriangleCount,
  PerformanceTelemetryTracker,
  renderPerfSparklineCanvas,
} from './viz/telemetry';

interface AppState {
  presetId: PresetId;
  seed: number;
  ageMa: number;
  playing: boolean;
  speedIndex: number;
  slice: SliceConfig;
  display: SceneDisplayOptions;
}

const SPEEDS = [0.5, 1.0, 2.0];

const VIEW_MODES: { id: ViewMode; label: string; dot: string }[] = [
  { id: 'biomes', label: 'Natural Biomes', dot: '#22c55e' },
  { id: 'hypsometric', label: 'Hypsometric & Contours', dot: '#f59e0b' },
  { id: 'tectonics', label: 'Tectonic Stress & Plates', dot: '#f43f5e' },
  { id: 'climate', label: 'Rain Shadow & Winds', dot: '#38bdf8' },
  { id: 'xray', label: 'Subsurface Magma X-Ray', dot: '#ff6a1a' },
];

const SLICE_MODES: { id: SliceMode; label: string }[] = [
  { id: 'x', label: 'X-Cut' },
  { id: 'z', label: 'Z-Cut' },
  { id: 'azimuth', label: 'Azimuth' },
  { id: 'corner', label: 'Wedge' },
  { id: 'fence', label: 'Fence' },
  { id: 'none', label: 'Full' },
];

function fossilTaxonSvg(taxon: FossilTaxon): string {
  switch (taxon) {
    case 'ammonite':
      return `<svg viewBox="0 0 40 40" width="32" height="32" fill="none">
        <path d="M21 20c0-2 2-3 3.5-2 2 1.3 2 4.7-.2 6.5-3 2.5-7.8 1.5-9.8-1.8-2.6-4.2-1-10 3.4-12.5 5.4-3 12.2-.8 15 4.7 3 6 .8 13.5-5.3 16.5-6.6 3.2-14.8.6-18.1-6" stroke="#fbbf24" stroke-width="2.1" stroke-linecap="round"/>
        <path d="M20 8v4M29 12l-3 2.5M32 21h-4M27 30l-2.5-3M17 31l1-4M10 24l3.5-1.5" stroke="#fde68a" stroke-width="1.2" stroke-linecap="round" opacity="0.7"/>
      </svg>`;
    case 'crinoid':
      return `<svg viewBox="0 0 40 40" width="32" height="32" fill="none">
        <path d="M20 35V20M20 20c-4-2-7-6-8-13M20 20c-2-4-3-8-2-14M20 20c2-4 3-8 2-14M20 20c4-2 7-6 8-13" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>
        <path d="M17 24h6M18 28h4M18 32h4" stroke="#fde68a" stroke-width="1.6" stroke-linecap="round"/>
      </svg>`;
    case 'trilobite':
      return `<svg viewBox="0 0 40 40" width="32" height="32" fill="none">
        <ellipse cx="20" cy="20" rx="10" ry="14" stroke="#fbbf24" stroke-width="2"/>
        <path d="M16 9v22M24 9v22M11 16h18M10 21h20M12 26h16" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round"/>
      </svg>`;
    case 'brachiopod':
      return `<svg viewBox="0 0 40 40" width="32" height="32" fill="none">
        <path d="M20 31C11 31 7 23 8 15c3-4 8-5 12-5s9 1 12 5c1 8-3 16-12 16Z" stroke="#fbbf24" stroke-width="2"/>
        <path d="M20 31V11M20 31L13 13M20 31l7-18M20 31l-11-11M20 31l11-11" stroke="#fde68a" stroke-width="1.2" stroke-linecap="round" opacity="0.8"/>
      </svg>`;
    case 'coral':
      return `<svg viewBox="0 0 40 40" width="32" height="32" fill="none">
        <path d="M20 34V18M20 24l-7-7v-6M20 21l8-8V8M13 17l-5-4M28 13l5-3M20 18l-2-9" stroke="#fbbf24" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="13" cy="10" r="1.5" fill="#fde68a"/><circle cx="28" cy="8" r="1.5" fill="#fde68a"/><circle cx="18" cy="8" r="1.5" fill="#fde68a"/>
      </svg>`;
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing DOM element #${id}`);
  return el as T;
}

function initApp(): void {
  const initialPreset = PRESETS['himalayan-collision'];
  const appState: AppState = {
    presetId: initialPreset.id,
    seed: initialPreset.defaultSeed,
    ageMa: initialPreset.defaultAgeMa,
    playing: false,
    speedIndex: 1,
    slice: { ...initialPreset.defaultSlice },
    display: {
      viewMode: 'biomes',
      verticalExaggeration: 1.35,
      seaLevelMeters: 0,
      planetaryCurvature: 0,
      showOcean: true,
      showRivers: true,
      showPlateVectors: false,
      showWindStreams: false,
      showFaults: true,
      showSeismic: false,
      showFossils: false,
      showMantleFlow: false,
      showWatersheds: false,
      showIsostasy: false,
      rainstormErosion: false,
      drillMode: false,
      autoOrbit: false,
    },
  };

  let timeline: GeologicalTimeline = simulateTimeline(
    appState.presetId,
    appState.seed,
    DEFAULT_GRID_SIZE,
    DEFAULT_STEP_MA
  );
  // Pre-allocated sample target reused during continuous deep-time playback (zero GC churn)
  let playbackSampleBuffer: GeologicalState | null = null;
  let lastPlaybackSimMs = 0;
  let lastAppliedSimAgeMa = appState.ageMa;
  // Wave 6 — Software-WebGL responsiveness tracking (adaptive playback throttle + UI click yield)
  let lastMeasuredFrameMs = 16.67;
  let lastUserInteractionMs = 0;

  let currentGeoState: GeologicalState = sampleTimeline(timeline, appState.ageMa);
  let latestProfile: CrossSectionProfile | null = null;
  let latestSeismic: SeismicHypocenter[] = [];
  let activeSeismicEvent: SeismicHypocenter | null = null;
  let latestFossils: FossilSite[] = [];
  let activeFossilSite: FossilSite | null = null;
  let latestErosion: ErosionTelemetry = {
    totalDroplets: 0,
    erodedVolumeKm3: 0,
    depositedVolumeKm3: 0,
    outflowVolumeKm3: 0,
    maxCanyonDepthKm: 0,
    deltaCells: 0,
  };
  let curvatureTarget: number | null = null;

  // M26 — Multi-Epoch Deep-Time Split Cross-Section Comparator State
  let compareEnabled = false;
  let compareBaselineAgeMa = TIMELINE_START_MA;
  let cachedCompareState: GeologicalState | null = null;
  let cachedCompareTimelineRef: GeologicalTimeline | null = null;
  let cachedCompareAgeMa = Number.NaN;

  // M22 — Paleoclimate & Biome Analytics Dock State
  let climateDockVisible = false;
  let cachedClimateSeries: PaleoclimateSeries | null = null;
  let cachedClimateTimelineRef: GeologicalTimeline | null = null;
  let cachedClimateSeaLevelM = Number.NaN;
  let climateScrubbing = false;

  // M23 — Dynamic River Watershed & Strahler Stream-Order State
  let latestWatersheds: WatershedAnalysis | null = null;
  let activeWatershedBasin: WatershedBasin | null = null;

  // M14 / M27 — Custom Plate Tectonic Sketch Editor & Stroke Recording State
  let activeSketch: TectonicSketch = createStarterSketch();
  let sketchBase: WorldSketchBase = 'starter';
  let sketchStrokes: WorldSketchStroke[] = [];
  let activeBrush: SketchBrushType = 'craton';
  let brushRadiusNorm = 0.2;
  let sketchPainting = false;
  let sketchWindOrigin: { x: number; z: number } | null = null;
  let sketchLastPt: { x: number; z: number } | null = null;
  let sketchHoverPt: { x: number; z: number } | null = null;

  // M27 — Toast Banner Timer
  let toastTimerId: number | null = null;

  // M28 — Cinematic Exhibition Camera Presets & Auto-Flyover State
  let activeCameraPreset: CameraPresetId | null = null;
  let autoFlyoverActive = false;

  // M29 — Interactive Geology Field-Work Challenges & Scored Labs State
  let labsDrawerVisible = false;
  const completedChallenges = new Set<ChallengeId>();
  let peakInspectedFossilAltKm = Number.NEGATIVE_INFINITY;
  let latestDrilledCore: BoreholeCore | null = null;
  let hasDrilledMagmaIntercept = false;
  let latestMeasuredStructure: StructuralReading | null = null;
  let maxMeasuredFoldDipDeg = 0;

  // M18 — Guided Deep-Time Narrative Museum Tour State
  let activeTour: PresetTour | null = null;
  let tourChapterIdx = 0;
  let tourElapsedSec = 0;
  let tourPlaying = false;
  let lastTourAppliedAgeMa = -1;
  let lastTourAppliedChapter = -1;

  // M20 — Real-Time Performance Telemetry State
  const perfTracker = new PerformanceTelemetryTracker(60);
  let perfHudVisible = false;
  let lastPerfDomUpdateMs = 0;

  // DOM References
  const viewportEl = byId<HTMLDivElement>('viewport');
  const presetBar = byId<HTMLElement>('preset-bar');
  const viewRail = byId<HTMLDivElement>('view-rail');
  const seedLabel = byId<HTMLSpanElement>('seed-label');
  const btnSketch = byId<HTMLButtonElement>('btn-sketch');
  const btnTour = byId<HTMLButtonElement>('btn-tour');
  const btnRainstorm = byId<HTMLButtonElement>('btn-rainstorm');
  const btnDrill = byId<HTMLButtonElement>('btn-drill');
  const btnClimate = byId<HTMLButtonElement>('btn-climate');
  const btnLabs = byId<HTMLButtonElement>('btn-labs');
  const labsBtnScore = byId<HTMLSpanElement>('labs-btn-score');
  const btnPerf = byId<HTMLButtonElement>('btn-perf');
  const btnSeed = byId<HTMLButtonElement>('btn-seed');
  const btnResetCam = byId<HTMLButtonElement>('btn-reset-cam');
  const btnTogglePanel = byId<HTMLButtonElement>('btn-toggle-panel');
  const inspectorPanel = byId<HTMLElement>('inspector-panel');

  // M27 Share / JSON Export-Import & Toast DOM
  const btnShareWorld = byId<HTMLButtonElement>('btn-share-world');
  const btnExportJson = byId<HTMLButtonElement>('btn-export-json');
  const btnImportJson = byId<HTMLButtonElement>('btn-import-json');
  const inputImportJson = byId<HTMLInputElement>('input-import-json');
  const toastBanner = byId<HTMLDivElement>('toast-banner');

  // M28 Camera Views Strip DOM
  const cameraStrip = byId<HTMLElement>('camera-strip');
  const cameraPresetBtns = byId<HTMLDivElement>('camera-preset-btns');
  const btnCameraFlyover = byId<HTMLButtonElement>('btn-camera-flyover');

  // M29 Field-Work Labs Drawer DOM
  const labsDrawer = byId<HTMLElement>('labs-drawer');
  const labsScoreBadge = byId<HTMLSpanElement>('labs-score-badge');
  const btnLabsReset = byId<HTMLButtonElement>('btn-labs-reset');
  const btnCloseLabs = byId<HTMLButtonElement>('btn-close-labs');
  const labsListEl = byId<HTMLDivElement>('labs-list');

  // M22 Paleoclimate & Biome Analytics DOM
  const climateDock = byId<HTMLElement>('climate-dock');
  const climateMetaEl = byId<HTMLSpanElement>('climate-meta');
  const btnCloseClimate = byId<HTMLButtonElement>('btn-close-climate');
  const climateBiomeBar = byId<HTMLDivElement>('climate-biome-bar');
  const climateBiomeLegend = byId<HTMLDivElement>('climate-biome-legend');
  const climateChartCanvas = byId<HTMLCanvasElement>('climate-chart-canvas');

  // M23 Watershed Telemetry Badge DOM
  const watershedBadge = byId<HTMLElement>('watershed-badge');
  const wsDotEl = byId<HTMLSpanElement>('ws-dot');
  const wsNameEl = byId<HTMLHeadingElement>('ws-name');
  const btnCloseWs = byId<HTMLButtonElement>('btn-close-ws');
  const wsOrderEl = byId<HTMLSpanElement>('ws-order');
  const wsAreaEl = byId<HTMLSpanElement>('ws-area');
  const wsDischargeEl = byId<HTMLSpanElement>('ws-discharge');
  const wsReliefEl = byId<HTMLSpanElement>('ws-relief');
  const btnWsAll = byId<HTMLButtonElement>('btn-ws-all');
  const btnWsPrev = byId<HTMLButtonElement>('btn-ws-prev');
  const btnWsNext = byId<HTMLButtonElement>('btn-ws-next');
  const wsCounterEl = byId<HTMLSpanElement>('ws-counter');

  // M20 Perf HUD DOM
  const perfHud = byId<HTMLElement>('perf-hud');
  const perfFpsEl = byId<HTMLSpanElement>('perf-fps');
  const perfMsEl = byId<HTMLSpanElement>('perf-ms');
  const perfSparklineCanvas = byId<HTMLCanvasElement>('perf-sparkline');
  const perfCallsEl = byId<HTMLSpanElement>('perf-calls');
  const perfTrisEl = byId<HTMLSpanElement>('perf-tris');
  const perfGridEl = byId<HTMLSpanElement>('perf-grid');

  // M18 Museum Tour DOM
  const tourCard = byId<HTMLElement>('tour-card');
  const tourStepEl = byId<HTMLSpanElement>('tour-step');
  const tourEraEl = byId<HTMLSpanElement>('tour-era');
  const tourProgressFill = byId<HTMLDivElement>('tour-progress-fill');
  const tourTitleEl = byId<HTMLHeadingElement>('tour-title');
  const tourNarrationEl = byId<HTMLParagraphElement>('tour-narration');
  const btnTourPrev = byId<HTMLButtonElement>('btn-tour-prev');
  const btnTourPlay = byId<HTMLButtonElement>('btn-tour-play');
  const btnTourNext = byId<HTMLButtonElement>('btn-tour-next');
  const btnTourExit = byId<HTMLButtonElement>('btn-tour-exit');

  // M14 Sketch Studio DOM
  const sketchModal = byId<HTMLDivElement>('sketch-modal');
  const btnCloseSketch = byId<HTMLButtonElement>('btn-close-sketch');
  const sketchBrushList = byId<HTMLDivElement>('sketch-brush-list');
  const inputSketchRadius = byId<HTMLInputElement>('input-sketch-radius');
  const valSketchRadius = byId<HTMLSpanElement>('val-sketch-radius');
  const sketchBrushHint = byId<HTMLParagraphElement>('sketch-brush-hint');
  const sketchStatsEl = byId<HTMLDivElement>('sketch-stats');
  const btnSketchClear = byId<HTMLButtonElement>('btn-sketch-clear');
  const btnSketchRandom = byId<HTMLButtonElement>('btn-sketch-random');
  const btnSketchEvolve = byId<HTMLButtonElement>('btn-sketch-evolve');
  const sketchCanvas = byId<HTMLCanvasElement>('sketch-map-canvas');

  const placardTitle = byId<HTMLDivElement>('placard-title');
  const placardSub = byId<HTMLDivElement>('placard-sub');
  const placardDesc = byId<HTMLParagraphElement>('placard-desc');
  const statStrip = byId<HTMLDivElement>('stat-strip');
  const seismicStrip = byId<HTMLButtonElement>('seismic-strip');
  const erosionStrip = byId<HTMLDivElement>('erosion-strip');
  const valErodedVol = byId<HTMLElement>('val-eroded-vol');
  const valErosionMeta = byId<HTMLDivElement>('val-erosion-meta');
  const btnResetRelief = byId<HTMLButtonElement>('btn-reset-relief');

  const probeCard = byId<HTMLDivElement>('probe-card');
  const probeDot = byId<HTMLSpanElement>('probe-dot');
  const probeBiome = byId<HTMLSpanElement>('probe-biome');
  const probeElev = byId<HTMLSpanElement>('probe-elev');
  const probeRain = byId<HTMLSpanElement>('probe-rain');
  const probeTemp = byId<HTMLSpanElement>('probe-temp');
  const probeStrain = byId<HTMLSpanElement>('probe-strain');
  const probeMagma = byId<HTMLSpanElement>('probe-magma');
  const probeHeat = byId<HTMLSpanElement>('probe-heat');
  const probeStream = byId<HTMLSpanElement>('probe-stream');
  const probeRoot = byId<HTMLSpanElement>('probe-root');
  const probeRebound = byId<HTMLSpanElement>('probe-rebound');
  const probeRosette = byId<HTMLDivElement>('probe-rosette');
  const probeDipStrike = byId<HTMLSpanElement>('probe-dip-strike');
  const probeFoldClass = byId<HTMLDivElement>('probe-fold-class');
  const probeFoldMeta = byId<HTMLDivElement>('probe-fold-meta');
  const probeBar = byId<HTMLDivElement>('probe-bar');

  const coreDrawer = byId<HTMLElement>('core-drawer');
  const coreMeta = byId<HTMLSpanElement>('core-meta');
  const btnCloseCore = byId<HTMLButtonElement>('btn-close-core');
  const coreCanvas = byId<HTMLCanvasElement>('core-log-canvas');
  const coreAlerts = byId<HTMLDivElement>('core-alerts');
  const coreFossils = byId<HTMLDivElement>('core-fossils');

  const fossilCard = byId<HTMLElement>('fossil-card');
  const btnCloseFossil = byId<HTMLButtonElement>('btn-close-fossil');
  const fossilPeriod = byId<HTMLSpanElement>('fossil-period');
  const fossilSpecies = byId<HTMLHeadingElement>('fossil-species');
  const fossilCommon = byId<HTMLDivElement>('fossil-common');
  const fossilSvg = byId<HTMLDivElement>('fossil-svg');
  const fossilUplift = byId<HTMLSpanElement>('fossil-uplift');
  const fossilFormation = byId<HTMLSpanElement>('fossil-formation');
  const fossilAlt = byId<HTMLSpanElement>('fossil-alt');
  const fossilDepth = byId<HTMLSpanElement>('fossil-depth');
  const fossilAge = byId<HTMLSpanElement>('fossil-age');
  const fossilBurial = byId<HTMLSpanElement>('fossil-burial');
  const fossilNote = byId<HTMLParagraphElement>('fossil-note');
  const btnFossilPrev = byId<HTMLButtonElement>('btn-fossil-prev');
  const btnFossilNext = byId<HTMLButtonElement>('btn-fossil-next');
  const fossilCounter = byId<HTMLSpanElement>('fossil-counter');

  // M25 Focal Mechanism ("Beachball") Inspector DOM
  const focalCard = byId<HTMLElement>('focal-card');
  const btnCloseFocal = byId<HTMLButtonElement>('btn-close-focal');
  const focalRegimeEl = byId<HTMLSpanElement>('focal-regime');
  const focalTitleEl = byId<HTMLHeadingElement>('focal-title');
  const focalBeachballEl = byId<HTMLDivElement>('focal-beachball');
  const focalMomentEl = byId<HTMLSpanElement>('focal-moment');
  const focalPAxisEl = byId<HTMLSpanElement>('focal-p-axis');
  const focalTAxisEl = byId<HTMLSpanElement>('focal-t-axis');
  const focalNp1El = byId<HTMLSpanElement>('focal-np1');
  const focalNp2El = byId<HTMLSpanElement>('focal-np2');
  const focalSummaryEl = byId<HTMLParagraphElement>('focal-summary');
  const btnFocalPrev = byId<HTMLButtonElement>('btn-focal-prev');
  const btnFocalNext = byId<HTMLButtonElement>('btn-focal-next');
  const focalCounterEl = byId<HTMLSpanElement>('focal-counter');

  const sliceModeBar = byId<HTMLDivElement>('slice-mode-bar');
  const slicePosGroup = byId<HTMLDivElement>('slice-pos-group');
  const sliceAzGroup = byId<HTMLDivElement>('slice-az-group');
  const sliceCornerGroup = byId<HTMLDivElement>('slice-corner-group');
  const lblCornerX = byId<HTMLSpanElement>('lbl-corner-x');
  const lblCornerZ = byId<HTMLSpanElement>('lbl-corner-z');
  const inputSlicePos = byId<HTMLInputElement>('input-slice-pos');
  const valSlicePos = byId<HTMLSpanElement>('val-slice-pos');
  const inputSliceAz = byId<HTMLInputElement>('input-slice-az');
  const valSliceAz = byId<HTMLSpanElement>('val-slice-az');
  const inputCornerX = byId<HTMLInputElement>('input-corner-x');
  const valCornerX = byId<HTMLSpanElement>('val-corner-x');
  const inputCornerZ = byId<HTMLInputElement>('input-corner-z');
  const valCornerZ = byId<HTMLSpanElement>('val-corner-z');
  const inputExag = byId<HTMLInputElement>('input-exag');
  const valExag = byId<HTMLSpanElement>('val-exag');
  const btnCurvatureToggle = byId<HTMLButtonElement>('btn-curvature-toggle');
  const inputCurvature = byId<HTMLInputElement>('input-curvature');
  const inputSeaLevel = byId<HTMLInputElement>('input-sealevel');
  const valSeaLevel = byId<HTMLSpanElement>('val-sealevel');
  const crossSectionHeading = byId<HTMLHeadingElement>('cross-section-heading');
  const btnCompareEpoch = byId<HTMLButtonElement>('btn-compare-epoch');
  const compareStrip = byId<HTMLDivElement>('compare-strip');
  const compareDeltaLabel = byId<HTMLSpanElement>('compare-delta-label');
  const btnComparePin = byId<HTMLButtonElement>('btn-compare-pin');
  const btnExportSvg = byId<HTMLButtonElement>('btn-export-svg');
  const btnExportPng = byId<HTMLButtonElement>('btn-export-png');

  const crossCanvas = byId<HTMLCanvasElement>('cross-section-canvas');
  const overlayTogglesEl = byId<HTMLDivElement>('overlay-toggles');
  const strataLegendEl = byId<HTMLDivElement>('strata-legend');

  const btnPlay = byId<HTMLButtonElement>('btn-play');
  const playIcon = byId<HTMLSpanElement>('play-icon');
  const btnRewind = byId<HTMLButtonElement>('btn-rewind');
  const btnSpeed = byId<HTMLButtonElement>('btn-speed');
  const inputAge = byId<HTMLInputElement>('input-age');
  const ageValue = byId<HTMLSpanElement>('age-value');
  const epochBadge = byId<HTMLSpanElement>('epoch-badge');
  const epochSummary = byId<HTMLSpanElement>('epoch-summary');
  const epochTicksEl = byId<HTMLDivElement>('epoch-ticks');

  let crossHoverOverlay: CrossSectionHoverOverlay | null = null;

  function ensureCompareBaselineState(): GeologicalState {
    if (
      cachedCompareState &&
      cachedCompareTimelineRef === timeline &&
      Math.abs(cachedCompareAgeMa - compareBaselineAgeMa) < 0.01
    ) {
      return cachedCompareState;
    }
    cachedCompareState = sampleTimeline(timeline, compareBaselineAgeMa);
    cachedCompareTimelineRef = timeline;
    cachedCompareAgeMa = compareBaselineAgeMa;
    return cachedCompareState;
  }

  function getActiveCompareOverlay(): CrossSectionCompareOverlay | null {
    if (!compareEnabled || !latestProfile) return null;
    const baseState = ensureCompareBaselineState();
    const baseProfile = sampleSegmentCrossSection(
      baseState,
      latestProfile.startX,
      latestProfile.startZ,
      latestProfile.endX,
      latestProfile.endZ,
      latestProfile.normalX,
      latestProfile.normalZ,
      latestProfile.samples.length
    );
    return computeCrossSectionCompare(
      latestProfile,
      baseProfile,
      appState.ageMa,
      compareBaselineAgeMa
    );
  }

  function redrawCrossSection(): void {
    if (!latestProfile) return;
    const activeState = scene.getCurrentState() ?? currentGeoState;
    const fenceT = appState.slice.mode === 'fence' ? (appState.slice.cornerX + 1) * 0.5 : null;
    const isostasyOverlay = appState.display.showIsostasy
      ? computeCrossSectionIsostasy(activeState, latestProfile, appState.display.seaLevelMeters)
      : null;
    const compareOverlay = getActiveCompareOverlay();

    renderCrossSectionCanvas(
      crossCanvas,
      latestProfile,
      appState.display.showOcean,
      appState.display.seaLevelMeters / 1000,
      fenceT,
      crossHoverOverlay,
      isostasyOverlay,
      compareOverlay
    );

    btnCompareEpoch.classList.toggle('active', compareEnabled);
    compareStrip.classList.toggle('hidden', !compareEnabled || !compareOverlay);
    if (compareEnabled && compareOverlay) {
      const sign = compareOverlay.deltaPeakKm >= 0 ? '+' : '';
      const baseMa = Math.round(compareOverlay.baselineAgeMa);
      compareDeltaLabel.textContent = `ΔPeak ${sign}${compareOverlay.deltaPeakKm.toFixed(1)} km since ${baseMa} Ma`;
      btnComparePin.textContent = baseMa === TIMELINE_START_MA ? 'Pin' : '500 Ma';
    }
  }

  function projectToProfileHover(structure: StructuralReading | null): CrossSectionHoverOverlay | null {
    if (!structure || !latestProfile) return null;
    const dx = latestProfile.endX - latestProfile.startX;
    const dz = latestProfile.endZ - latestProfile.startZ;
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 1e-6) return null;
    const t = ((structure.x - latestProfile.startX) * dx + (structure.z - latestProfile.startZ) * dz) / lenSq;
    if (t < 0 || t > 1) return null;
    const px = latestProfile.startX + dx * t;
    const pz = latestProfile.startZ + dz * t;
    const perpDist = Math.hypot(structure.x - px, structure.z - pz);
    if (perpDist > 0.16) return null;
    return { t, reading: structure };
  }

  // Initialize 3D Scene
  const scene = new StrataScene(viewportEl, {
    onProbe: (reading, structure) => {
      updateProbeHUD(reading, structure);
      recordStructuralReadingForLabs(structure);
      const nextHover = projectToProfileHover(structure);
      if (nextHover !== null || crossHoverOverlay !== null) {
        crossHoverOverlay = nextHover;
        redrawCrossSection();
      }
    },
    onSliceDrag: (nextSlice) => {
      appState.slice = { ...nextSlice };
      syncSliceControlsUI();
    },
    onProfileUpdated: (profile) => {
      latestProfile = profile;
      redrawCrossSection();
    },
    onCoreDrilled: (core) => updateCoreDrawer(core),
    onSeismicUpdated: (events) => {
      latestSeismic = events;
      syncSeismicTelemetryUI();
      if (activeSeismicEvent) {
        const match = events.find((ev) => ev.id === activeSeismicEvent!.id) ?? events[0] ?? null;
        if (match) {
          scene.selectSeismicEvent(match.id);
        }
        updateFocalCard(match);
      }
    },
    onSeismicSelected: (event) => {
      updateFocalCard(event);
    },
    onFossilsUpdated: (sites) => {
      latestFossils = sites;
      if (activeFossilSite) {
        const match = sites.find((s) => s.id === activeFossilSite!.id) ?? null;
        updateFossilCard(match);
      }
    },
    onFossilSelected: (site) => {
      updateFossilCard(site);
    },
    onWatershedsUpdated: (analysis) => {
      latestWatersheds = analysis;
      syncWatershedBadgeUI();
    },
    onWatershedSelected: (basin) => {
      activeWatershedBasin = basin;
      syncWatershedBadgeUI();
    },
    onErosionTelemetry: (telemetry) => {
      latestErosion = telemetry;
      syncErosionTelemetryUI();
    },
    onFrameRendered: (frameTimeMs, renderStats) => {
      lastMeasuredFrameMs = frameTimeMs;
      const metrics = perfTracker.recordFrame(frameTimeMs, {
        ...renderStats,
        gridSize: currentGeoState.gridSize,
        horizonCount: STACKED_LAYER_COUNT,
      });
      if (!perfHudVisible) return;
      const now = performance.now();
      if (now - lastPerfDomUpdateMs >= 120) {
        lastPerfDomUpdateMs = now;
        updatePerfHudDOM(metrics);
      }
    },
    onCameraPresetChanged: (presetId, flyover) => {
      activeCameraPreset = presetId;
      autoFlyoverActive = flyover;
      syncCameraViewsUI();
    },
  });

  // M27 — Transient Obsidian Toast Notification Helper
  function showToast(message: string, isError = false): void {
    toastBanner.textContent = message;
    toastBanner.classList.toggle('error', isError);
    toastBanner.classList.remove('hidden');
    if (toastTimerId !== null) {
      window.clearTimeout(toastTimerId);
    }
    toastTimerId = window.setTimeout(() => {
      toastBanner.classList.add('hidden');
      toastTimerId = null;
    }, 2800);
  }

  // M28 — Build Exhibition Camera Views Strip
  function syncCameraViewsUI(): void {
    cameraPresetBtns.querySelectorAll<HTMLButtonElement>('.cam-preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cam === activeCameraPreset);
    });
    btnCameraFlyover.classList.toggle('active', autoFlyoverActive);
    btnCameraFlyover.textContent = autoFlyoverActive ? '❚❚ Flyover' : 'Flyover';
    cameraStrip.classList.toggle('hidden', activeTour !== null);
  }

  function buildCameraViewsStrip(): void {
    cameraPresetBtns.innerHTML = '';
    for (const preset of CAMERA_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'cam-preset-btn';
      btn.dataset.cam = preset.id;
      btn.textContent = preset.shortLabel;
      btn.title = preset.description;
      btn.addEventListener('click', () => {
        exitTour();
        appState.display.autoOrbit = false;
        scene.setDisplayOptions({ autoOrbit: false });
        syncOverlayTogglesUI();
        scene.flyToCameraPreset(preset.id);
      });
      cameraPresetBtns.appendChild(btn);
    }
    syncCameraViewsUI();
  }

  // Build static UI controls
  function buildPresetBar(): void {
    presetBar.innerHTML = '';
    for (const preset of PRESET_LIST) {
      const btn = document.createElement('button');
      btn.className = 'preset-pill';
      btn.dataset.preset = preset.id;
      btn.textContent = preset.shortName;
      btn.addEventListener('click', () => selectPreset(preset.id));
      presetBar.appendChild(btn);
    }
  }

  function buildViewRail(): void {
    viewRail.innerHTML = '';
    for (const vm of VIEW_MODES) {
      const btn = document.createElement('button');
      btn.className = 'view-btn';
      btn.dataset.mode = vm.id;
      btn.innerHTML = `<span>${vm.label}</span><span class="view-dot" style="background:${vm.dot}"></span>`;
      btn.addEventListener('click', () => {
        appState.display.viewMode = vm.id;
        scene.setDisplayOptions({ viewMode: vm.id });
        syncViewRailUI();
        syncSeismicTelemetryUI();
      });
      viewRail.appendChild(btn);
    }
  }

  function buildSliceModeBar(): void {
    sliceModeBar.innerHTML = '';
    for (const sm of SLICE_MODES) {
      const btn = document.createElement('button');
      btn.className = 'seg-btn';
      btn.dataset.slice = sm.id;
      btn.textContent = sm.label;
      btn.addEventListener('click', () => {
        appState.slice.mode = sm.id;
        scene.setSliceConfig(appState.slice);
        syncSliceControlsUI();
      });
      sliceModeBar.appendChild(btn);
    }
  }

  function buildOverlayToggles(): void {
    const items: { key: keyof SceneDisplayOptions; label: string }[] = [
      { key: 'showOcean', label: 'Ocean Water' },
      { key: 'showRivers', label: 'River Basins' },
      { key: 'showWatersheds', label: 'Watersheds' },
      { key: 'showMantleFlow', label: 'Mantle Flow' },
      { key: 'showIsostasy', label: 'Isostasy' },
      { key: 'showFaults', label: 'Fault Traces' },
      { key: 'showSeismic', label: 'Seismic Quakes' },
      { key: 'showFossils', label: 'Fossil Sites' },
      { key: 'showPlateVectors', label: 'Plate Vectors' },
      { key: 'showWindStreams', label: 'Wind Streams' },
      { key: 'autoOrbit', label: 'Auto-Orbit' },
    ];
    overlayTogglesEl.innerHTML = '';
    for (const item of items) {
      const btn = document.createElement('button');
      btn.className = 'toggle-pill';
      btn.dataset.key = item.key;
      btn.innerHTML = `<span class="dot"></span><span>${item.label}</span>`;
      btn.addEventListener('click', () => {
        const nextVal = !(appState.display[item.key] as boolean);
        (appState.display[item.key] as boolean) = nextVal;
        scene.setDisplayOptions({ [item.key]: nextVal });
        if (item.key === 'showOcean' || item.key === 'showIsostasy') {
          redrawCrossSection();
        }
        if (item.key === 'showFossils') {
          if (!nextVal) {
            scene.selectFossilSite(null);
            updateFossilCard(null);
          }
          syncFieldLabsUI();
        }
        if (item.key === 'autoOrbit' && nextVal) {
          scene.cancelCameraTransition(true);
        }
        if (item.key === 'showSeismic' && !nextVal) {
          const stillShown =
            appState.display.viewMode === 'tectonics' || appState.display.viewMode === 'xray';
          if (!stillShown) {
            scene.selectSeismicEvent(null);
            updateFocalCard(null);
          }
        }
        if (item.key === 'showWatersheds') {
          if (nextVal) {
            coreDrawer.classList.add('hidden');
            fossilCard.classList.add('hidden');
            focalCard.classList.add('hidden');
            activeSeismicEvent = null;
            scene.selectSeismicEvent(null);
          } else {
            scene.selectWatershed(0);
          }
          syncWatershedBadgeUI();
        }
        syncOverlayTogglesUI();
        syncSeismicTelemetryUI();
      });
      overlayTogglesEl.appendChild(btn);
    }
  }

  function buildStrataLegend(): void {
    strataLegendEl.innerHTML = '';
    for (let k = STRATA_META.length - 1; k >= 0; k--) {
      const s = STRATA_META[k];
      const row = document.createElement('div');
      row.className = 'strata-row';
      row.title = s.description;
      row.innerHTML = `<span class="strata-swatch" style="background:${s.color}"></span><span class="strata-name">${s.name}</span>`;
      strataLegendEl.appendChild(row);
    }
    const magmaRow = document.createElement('div');
    magmaRow.className = 'strata-row';
    magmaRow.title = MAGMA_LEGEND_META.description;
    magmaRow.innerHTML = `<span class="strata-swatch" style="background:linear-gradient(90deg,#dc2626,#ff6a1a,#fde047)"></span><span class="strata-name">${MAGMA_LEGEND_META.name}</span>`;
    strataLegendEl.appendChild(magmaRow);
  }

  function buildEpochTicks(): void {
    epochTicksEl.innerHTML = '';
    for (const ep of GEOLOGICAL_EPOCHS) {
      const btn = document.createElement('button');
      btn.className = 'epoch-tick';
      btn.dataset.epoch = ep.id;
      btn.textContent = `${ep.startMa} Ma · ${ep.shortName}`;
      btn.addEventListener('click', () => {
        const midAge = ep.id === 'modern-relief' ? 0 : Math.round((ep.startMa + ep.endMa) * 0.5);
        setAgeMa(midAge);
      });
      epochTicksEl.appendChild(btn);
    }
  }

  // UI Sync Helpers
  function syncPresetUI(): void {
    const preset = timeline.preset ?? PRESETS[appState.presetId];
    presetBar.querySelectorAll<HTMLButtonElement>('.preset-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === appState.presetId);
    });
    btnSketch.classList.toggle(
      'active',
      appState.presetId === 'custom-sketch' || !sketchModal.classList.contains('hidden')
    );
    seedLabel.textContent = `#${appState.seed}`;
    placardTitle.textContent = preset.name;
    placardSub.textContent = preset.subtitle;
    placardDesc.textContent = preset.description;
  }

  function syncStatsUI(state: GeologicalState): void {
    const seaMetrics = computeSeaLevelMetrics(state, appState.display.seaLevelMeters);
    const peakKm = state.stats.maxElevationKm - seaMetrics.seaLevelKm;
    const minKm = state.stats.minElevationKm - seaMetrics.seaLevelKm;
    const maxRain = Math.round(state.stats.maxPrecipitationMm);
    statStrip.innerHTML = `
      <div class="stat-chip"><span class="k">Peak</span><span class="v">${peakKm >= 0 ? '+' : ''}${peakKm.toFixed(1)} km</span></div>
      <div class="stat-chip"><span class="k">Ocean</span><span class="v">${Math.round(seaMetrics.oceanFraction * 100)}%</span></div>
      <div class="stat-chip"><span class="k">Peak Rain</span><span class="v">${maxRain} mm</span></div>
    `;
    statStrip.title = `Relief range: ${minKm.toFixed(1)} km to +${peakKm.toFixed(1)} km | Ice Cover: ${Math.round(seaMetrics.glacialFraction * 100)}%`;
  }

  function syncSeismicTelemetryUI(): void {
    const visible =
      appState.display.showSeismic ||
      appState.display.viewMode === 'tectonics' ||
      appState.display.viewMode === 'xray';
    if (!visible || latestSeismic.length === 0) {
      seismicStrip.classList.add('hidden');
      return;
    }
    seismicStrip.classList.remove('hidden');
    const maxMag = latestSeismic[0]?.magnitude ?? 0;
    let deepest = 0;
    for (const ev of latestSeismic) {
      if (ev.depthBelowSurfaceKm > deepest) deepest = ev.depthBelowSurfaceKm;
    }
    seismicStrip.innerHTML = `
      <span>Seismic: <strong>${latestSeismic.length}</strong> events</span>
      <span class="mono">Max M${maxMag.toFixed(1)} · ${deepest.toFixed(1)}km</span>
    `;
  }

  function syncErosionTelemetryUI(): void {
    const show = appState.display.rainstormErosion || latestErosion.erodedVolumeKm3 > 0.01;
    erosionStrip.classList.toggle('hidden', !show);
    if (!show) return;
    valErodedVol.textContent = `${Math.round(latestErosion.erodedVolumeKm3).toLocaleString()} km³`;
    valErosionMeta.textContent = `Canyon -${latestErosion.maxCanyonDepthKm.toFixed(2)} km · Deltas ${latestErosion.deltaCells}`;
  }

  function syncViewRailUI(): void {
    viewRail.querySelectorAll<HTMLButtonElement>('.view-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === appState.display.viewMode);
    });
  }

  function syncSliceControlsUI(): void {
    const mode = appState.slice.mode;
    sliceModeBar.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.slice === mode);
    });

    const isDualAxis = mode === 'corner' || mode === 'fence';
    slicePosGroup.classList.toggle('hidden', mode === 'none' || isDualAxis);
    sliceAzGroup.classList.toggle('hidden', mode !== 'azimuth');
    sliceCornerGroup.classList.toggle('hidden', !isDualAxis);

    lblCornerX.textContent = mode === 'fence' ? 'Fence Plane X' : 'Wedge Corner X';
    lblCornerZ.textContent = mode === 'fence' ? 'Fence Plane Z' : 'Wedge Corner Z';
    crossSectionHeading.textContent = mode === 'fence' ? 'Fence E–W' : 'Cross-Section';

    inputSlicePos.value = appState.slice.position.toFixed(2);
    const pct = Math.round(appState.slice.position * 100);
    valSlicePos.textContent = `${pct >= 0 ? '+' : ''}${pct}%`;

    inputSliceAz.value = String(Math.round(appState.slice.azimuthDeg));
    valSliceAz.textContent = `${Math.round(appState.slice.azimuthDeg)}°`;

    inputCornerX.value = appState.slice.cornerX.toFixed(2);
    valCornerX.textContent = `${appState.slice.cornerX >= 0 ? '+' : ''}${Math.round(appState.slice.cornerX * 100)}%`;

    inputCornerZ.value = appState.slice.cornerZ.toFixed(2);
    valCornerZ.textContent = `${appState.slice.cornerZ >= 0 ? '+' : ''}${Math.round(appState.slice.cornerZ * 100)}%`;

    inputExag.value = appState.display.verticalExaggeration.toFixed(2);
    valExag.textContent = `${appState.display.verticalExaggeration.toFixed(2)}×`;

    const curvPct = Math.round(appState.display.planetaryCurvature * 100);
    inputCurvature.value = String(curvPct);
    btnCurvatureToggle.classList.toggle('active', curvPct >= 50);
    btnCurvatureToggle.textContent =
      curvPct === 0 ? 'Flat Diorama' : curvPct === 100 ? 'Curved Wedge' : `Curved ${curvPct}%`;

    const sl = Math.round(appState.display.seaLevelMeters);
    inputSeaLevel.value = String(sl);
    const regime =
      sl <= -60 ? 'Ice Age' : sl < -10 ? 'Glacial' : sl >= 40 ? 'Greenhouse' : sl > 10 ? 'Warm' : 'Modern';
    valSeaLevel.textContent = `${sl > 0 ? '+' : ''}${sl} m · ${regime}`;
  }

  function syncOverlayTogglesUI(): void {
    overlayTogglesEl.querySelectorAll<HTMLButtonElement>('.toggle-pill').forEach((btn) => {
      const k = btn.dataset.key as keyof SceneDisplayOptions;
      btn.classList.toggle('active', Boolean(appState.display[k]));
    });
    btnDrill.classList.toggle('active', appState.display.drillMode);
    btnRainstorm.classList.toggle('active', appState.display.rainstormErosion);
  }

  function syncTimeUI(state: GeologicalState): void {
    const ageRounded = Math.round(state.ageMa);
    ageValue.textContent = ageRounded === 0 ? '0' : String(ageRounded);
    inputAge.value = String(Math.round(TIMELINE_START_MA - state.ageMa));

    epochBadge.textContent = state.epoch.shortName;
    epochBadge.style.borderColor = `${state.epoch.color}88`;
    epochBadge.style.color = '#f8fafc';
    epochSummary.textContent = state.epoch.summary;

    epochTicksEl.querySelectorAll<HTMLButtonElement>('.epoch-tick').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.epoch === state.epoch.id);
    });
  }

  function updateProbeHUD(
    reading: ProbeReading | null,
    structure: StructuralReading | null = null
  ): void {
    if (!reading) {
      probeCard.classList.add('hidden');
      return;
    }
    probeCard.classList.remove('hidden');
    probeDot.style.background = reading.biome.color;
    probeBiome.textContent = reading.biome.name;
    const m = Math.round((reading.elevationKm - appState.display.seaLevelMeters / 1000) * 1000);
    probeElev.textContent = `${m >= 0 ? '+' : ''}${m.toLocaleString()} m`;
    probeRain.textContent = `${Math.round(reading.precipitationMm)} mm/yr`;
    probeTemp.textContent = `${reading.temperatureC.toFixed(1)} °C`;
    probeStrain.textContent =
      reading.strain > 0.12
        ? `+${reading.strain.toFixed(2)} Comp`
        : reading.strain < -0.12
          ? `${reading.strain.toFixed(2)} Rift`
          : 'Stable';
    probeMagma.textContent =
      reading.magmaDepthKm !== null ? `${reading.magmaDepthKm.toFixed(1)} km deep` : 'Deep';

    // M21 — Surface Geothermal Heat-Flow Density (mW/m²)
    const activeState = scene.getCurrentState() ?? currentGeoState;
    const heatMw =
      reading.heatFlowMwM2 ??
      scene.sampleHeatFlow(reading.x, reading.z) ??
      sampleHeatFlowAt(activeState, reading.x, reading.z);
    probeHeat.textContent = `${Math.round(heatMw)} mW/m²`;

    // M23 — Strahler Stream Order / Watershed Basin Readout
    if (reading.strahlerOrder && reading.strahlerOrder > 0) {
      probeStream.textContent = `Order ${reading.strahlerOrder}${reading.watershedId ? ` · B${reading.watershedId}` : ''}`;
    } else if (reading.watershedId && reading.watershedId > 0) {
      probeStream.textContent = `Basin #${reading.watershedId}`;
    } else if (reading.riverFlow > 0.15) {
      probeStream.textContent = `Flow ${(reading.riverFlow * 100).toFixed(0)}%`;
    } else {
      probeStream.textContent = m <= 0 ? 'Marine' : 'Hillslope';
    }

    // M24 — Airy Isostatic Crustal Root Depth (km) & Glacial Rebound / Depression (m)
    const iso =
      reading.airyRootKm !== undefined && reading.glacialReboundM !== undefined
        ? {
            airyRootKm: reading.airyRootKm,
            mohoDepthKm: reading.mohoDepthKm ?? 35 + reading.airyRootKm,
            reboundMeters: reading.glacialReboundM,
          }
        : sampleIsostasyAt(activeState, reading.x, reading.z, appState.display.seaLevelMeters);
    probeRoot.textContent = `${iso.airyRootKm.toFixed(1)} km`;
    probeRoot.title = `Airy crustal root: ${iso.airyRootKm.toFixed(1)} km · Total Moho depth: ${iso.mohoDepthKm.toFixed(1)} km`;
    const rebRound = Math.round(iso.reboundMeters);
    probeRebound.textContent = `${rebRound > 0 ? '+' : ''}${rebRound} m`;
    probeRebound.style.color =
      rebRound < -50 ? '#f0abfc' : rebRound > 25 ? '#67e8f9' : '';

    if (structure) {
      probeRosette.innerHTML = renderDipStrikeCompassSvg(structure, 40);
      probeDipStrike.textContent = structure.notation;
      probeFoldClass.textContent = structure.foldClass;
      probeFoldClass.style.color = foldClassAccentColor(structure.foldClass);
      const lambdaStr =
        structure.foldWavelengthKm !== null ? `λ ${structure.foldWavelengthKm.toFixed(1)} km` : 'λ Flat';
      const faultStr =
        structure.faultThrow.sense === 'none'
          ? 'Intact'
          : `${structure.faultThrow.sense === 'thrust' ? 'Thrust' : structure.faultThrow.sense === 'normal' ? 'Normal' : 'Slip'} ${structure.faultThrow.magnitudeKm.toFixed(2)} km`;
      probeFoldMeta.textContent = `${lambdaStr} · ${faultStr}`;
    }

    const total = reading.layerThicknesses.reduce((acc, v) => acc + v, 0) || 1;
    probeBar.innerHTML = reading.layerThicknesses
      .map((th, idx) => {
        const w = (th / total) * 100;
        return `<div style="width:${w.toFixed(1)}%;background:${STRATA_META[idx].color}" title="${STRATA_META[idx].name}: ${th.toFixed(2)} km"></div>`;
      })
      .join('');
  }

  function updateCoreDrawer(core: BoreholeCore | null): void {
    if (!core) {
      coreDrawer.classList.add('hidden');
      syncWatershedBadgeUI();
      return;
    }
    latestDrilledCore = core;
    if (core.magmaInterceptDepthKm !== null) {
      hasDrilledMagmaIntercept = true;
    }
    // Keep floating center-left slot non-overlapping
    if (activeFossilSite) {
      activeFossilSite = null;
      scene.selectFossilSite(null);
      fossilCard.classList.add('hidden');
    }
    if (activeSeismicEvent) {
      activeSeismicEvent = null;
      scene.selectSeismicEvent(null);
      focalCard.classList.add('hidden');
    }
    watershedBadge.classList.add('hidden');
    coreDrawer.classList.remove('hidden');
    const colLabel = core.isSubmarine
      ? `Submarine · Water ${core.waterDepthKm.toFixed(1)} km · Core ${core.totalCoreDepthKm.toFixed(1)} km`
      : `Collar +${core.surfaceElevationKm.toFixed(2)} km · Core ${core.totalCoreDepthKm.toFixed(1)} km`;
    coreMeta.textContent = colLabel;

    renderBoreholeCoreCanvas(coreCanvas, core);

    const alerts: string[] = [];
    if (core.magmaInterceptDepthKm !== null) {
      alerts.push(
        `<span class="core-alert magma">Magma Intercept @ ${core.magmaInterceptDepthKm.toFixed(1)} km</span>`
      );
    }
    if (core.slabInterceptRangeKm) {
      alerts.push(
        `<span class="core-alert slab">Cold Slab ${core.slabInterceptRangeKm[0].toFixed(1)}–${core.slabInterceptRangeKm[1].toFixed(1)} km</span>`
      );
    }
    coreAlerts.innerHTML = alerts.join('');

    const fossils = core.intervals
      .filter((iv) => iv.fossilMarker !== null)
      .slice(0, 3)
      .map((iv) => `<strong>${iv.depthTopKm.toFixed(1)} km</strong>: ${iv.fossilMarker}`);
    coreFossils.innerHTML =
      fossils.length > 0
        ? `Fossil Horizons — ${fossils.join(' · ')}`
        : 'Crystalline basement & mafic crust — no macro-fossil horizons.';
    syncFieldLabsUI();
  }

  function updateFossilCard(site: FossilSite | null): void {
    activeFossilSite = site;
    if (!site) {
      fossilCard.classList.add('hidden');
      syncWatershedBadgeUI();
      return;
    }
    if (site.horizonElevationKm > peakInspectedFossilAltKm) {
      peakInspectedFossilAltKm = site.horizonElevationKm;
    }
    // Keep floating center-left slot clean on 1280x712
    coreDrawer.classList.add('hidden');
    watershedBadge.classList.add('hidden');
    if (activeSeismicEvent) {
      activeSeismicEvent = null;
      scene.selectSeismicEvent(null);
      focalCard.classList.add('hidden');
    }
    fossilCard.classList.remove('hidden');

    fossilPeriod.textContent = `${site.periodName} · ${site.ageMa} Ma`;
    fossilSpecies.textContent = site.speciesName;
    fossilCommon.textContent = site.commonName;
    fossilSvg.innerHTML = fossilTaxonSvg(site.taxon);

    const upliftSign = site.upliftMeters >= 0 ? '+' : '';
    fossilUplift.textContent = `${upliftSign}${site.upliftMeters.toLocaleString()} m`;
    fossilFormation.textContent = site.formation;

    const altM = Math.round(site.horizonElevationKm * 1000);
    fossilAlt.textContent = `${altM >= 0 ? '+' : ''}${altM.toLocaleString()} m`;
    fossilDepth.textContent = `${site.depositionalDepthM} m`;
    fossilAge.textContent = `${site.ageMa} Ma`;
    fossilBurial.textContent = `${site.burialDepthKm.toFixed(2)} km`;
    fossilNote.textContent = site.significance;

    const idx = Math.max(0, latestFossils.findIndex((s) => s.id === site.id));
    fossilCounter.textContent = `${idx + 1} / ${Math.max(1, latestFossils.length)}`;
    syncFieldLabsUI();
  }

  // M25 — Interactive Earthquake Moment-Tensor Focal Mechanism ("Beachball") Inspector Controller
  function formatNodalPlane(strikeDeg: number, dipDeg: number, rakeDeg: number): string {
    const s = String(((Math.round(strikeDeg) % 360) + 360) % 360).padStart(3, '0');
    const d = Math.round(dipDeg);
    const r = Math.round(rakeDeg);
    return `${s}° / ${d}° / ${r > 0 ? '+' : ''}${r}°`;
  }

  function updateFocalCard(event: SeismicHypocenter | null): void {
    activeSeismicEvent = event;
    if (!event) {
      focalCard.classList.add('hidden');
      syncWatershedBadgeUI();
      return;
    }
    // Keep floating center-left slot non-overlapping on 1280x712
    coreDrawer.classList.add('hidden');
    watershedBadge.classList.add('hidden');
    if (activeFossilSite) {
      activeFossilSite = null;
      scene.selectFossilSite(null);
      fossilCard.classList.add('hidden');
    }
    focalCard.classList.remove('hidden');

    const activeState = scene.getCurrentState() ?? currentGeoState;
    const mech = computeFocalMechanism(activeState, event);

    focalRegimeEl.textContent = mech.regime;
    focalRegimeEl.style.borderColor = `${mech.accentColor}99`;
    focalRegimeEl.style.background = `${mech.accentColor}2e`;
    focalRegimeEl.style.color = '#f8fafc';
    focalCard.style.borderColor = `${mech.accentColor}88`;

    focalTitleEl.textContent = `Mw ${mech.magnitude.toFixed(1)} · Depth ${mech.depthKm.toFixed(1)} km`;
    focalBeachballEl.innerHTML = renderBeachballSvg(mech, 92);
    focalMomentEl.textContent = formatSeismicMoment(mech.seismicMomentNm);
    focalPAxisEl.textContent = `${String(Math.round(mech.pAxis.trendDeg)).padStart(3, '0')}° / ${Math.round(mech.pAxis.plungeDeg)}°`;
    focalTAxisEl.textContent = `${String(Math.round(mech.tAxis.trendDeg)).padStart(3, '0')}° / ${Math.round(mech.tAxis.plungeDeg)}°`;
    focalNp1El.textContent = formatNodalPlane(mech.plane1.strikeDeg, mech.plane1.dipDeg, mech.plane1.rakeDeg);
    focalNp2El.textContent = formatNodalPlane(mech.plane2.strikeDeg, mech.plane2.dipDeg, mech.plane2.rakeDeg);
    focalSummaryEl.textContent = mech.summary;

    const idx = Math.max(0, latestSeismic.findIndex((ev) => ev.id === event.id));
    focalCounterEl.textContent = `${idx + 1} / ${Math.max(1, latestSeismic.length)}`;
  }

  // M22 — Paleoclimate & Biome Distribution Analytics Controller
  function ensureClimateSeries(): PaleoclimateSeries {
    const seaM = Math.round(appState.display.seaLevelMeters);
    if (
      cachedClimateSeries &&
      cachedClimateTimelineRef === timeline &&
      cachedClimateSeaLevelM === seaM
    ) {
      return cachedClimateSeries;
    }
    cachedClimateSeries = computePaleoclimateSeries(timeline, seaM);
    cachedClimateTimelineRef = timeline;
    cachedClimateSeaLevelM = seaM;
    return cachedClimateSeries;
  }

  function syncClimateAnalyticsUI(): void {
    if (!climateDockVisible) return;
    const seaM = Math.round(appState.display.seaLevelMeters);
    const snap = computePaleoclimateSnapshot(currentGeoState, seaM);
    climateMetaEl.textContent = `${Math.round(appState.ageMa)} Ma · Sea ${seaM > 0 ? '+' : ''}${seaM} m · Mean +${snap.meanElevationKm.toFixed(2)} km`;

    climateBiomeBar.innerHTML = snap.biomes
      .map(
        (b) =>
          `<div class="biome-bar-seg" style="width:${b.percent.toFixed(2)}%;background:${b.color}" title="${b.label}: ${b.percent.toFixed(1)}%"></div>`
      )
      .join('');

    climateBiomeLegend.innerHTML = snap.biomes
      .map((b, idx) => {
        const shortLbl = BIOME_ANALYTICS_META[idx]?.shortLabel ?? b.label;
        return `<div class="biome-leg-item" title="${b.label}: ${b.percent.toFixed(1)}%"><span class="biome-leg-dot" style="background:${b.color}"></span><span class="biome-leg-name">${shortLbl}</span><span class="biome-leg-pct mono">${Math.round(b.percent)}%</span></div>`;
      })
      .join('');

    const series = ensureClimateSeries();
    renderClimateAnalyticsCanvas(climateChartCanvas, series, appState.ageMa);
  }

  function setClimateDockVisible(visible: boolean): void {
    climateDockVisible = visible;
    climateDock.classList.toggle('hidden', !visible);
    btnClimate.classList.toggle('active', visible);
    if (visible) {
      if (labsDrawerVisible) setLabsDrawerVisible(false);
      syncClimateAnalyticsUI();
      requestAnimationFrame(() => syncClimateAnalyticsUI());
    }
  }

  // M29 — Interactive Geology Field-Work Challenges & Scored Identification Labs Controller
  function recordStructuralReadingForLabs(structure: StructuralReading | null): void {
    latestMeasuredStructure = structure;
    if (
      structure &&
      structure.foldClass !== 'Horizontal Strata' &&
      Number.isFinite(structure.dipAngleDeg) &&
      structure.dipAngleDeg > maxMeasuredFoldDipDeg
    ) {
      maxMeasuredFoldDipDeg = structure.dipAngleDeg;
      syncFieldLabsUI();
    } else if (labsDrawerVisible) {
      syncFieldLabsUI(false);
    }
  }

  function syncFieldLabsUI(allowCelebrateToast = true): void {
    const activeState = scene.getCurrentState() ?? currentGeoState;
    const summary = evaluateFieldChallenges(
      {
        state: activeState,
        seaLevelMeters: appState.display.seaLevelMeters,
        showFossils: appState.display.showFossils,
        inspectedFossil: activeFossilSite,
        peakInspectedFossilAltKm,
        drilledCore: latestDrilledCore,
        hasDrilledMagmaIntercept,
        measuredStructure: latestMeasuredStructure,
        maxMeasuredFoldDipDeg,
      },
      completedChallenges
    );

    const newlyCompleted: string[] = [];
    for (const item of summary.items) {
      if (item.completed && !completedChallenges.has(item.def.id)) {
        completedChallenges.add(item.def.id);
        newlyCompleted.push(`Lab #${item.def.number} Complete: ${item.def.title}!`);
      }
    }

    if (allowCelebrateToast && newlyCompleted.length > 0) {
      showToast(newlyCompleted[0]);
    }

    labsBtnScore.textContent = `${summary.completedCount}/${summary.totalCount}`;
    btnLabs.classList.toggle('complete', summary.allComplete);
    labsScoreBadge.textContent = `${summary.completedCount} / ${summary.totalCount} · ${summary.scorePct}%`;
    labsScoreBadge.classList.toggle('complete', summary.allComplete);

    if (!labsDrawerVisible) return;

    labsListEl.innerHTML = summary.items
      .map((item) => {
        const pct = Math.round(item.progress * 100);
        const badgeText = item.completed ? '✓ Verified' : `${pct}%`;
        return `
          <div class="lab-item${item.completed ? ' done' : ''}" data-challenge="${item.def.id}">
            <div class="lab-item-head">
              <div class="lab-item-title">
                <span class="lab-num">${item.completed ? '✓' : item.def.number}</span>
                <span>${item.def.title}</span>
              </div>
              <span class="lab-badge mono">${badgeText}</span>
            </div>
            <div class="lab-progress-track">
              <div class="lab-progress-fill" style="width:${pct}%"></div>
            </div>
            <div class="lab-meta-row mono">
              <span class="lab-reading">${item.readingText}</span>
              <span>Target ${item.def.targetLabel}</span>
            </div>
            <p class="lab-hint">${item.def.hint}</p>
          </div>
        `;
      })
      .join('');
  }

  function setLabsDrawerVisible(visible: boolean): void {
    labsDrawerVisible = visible;
    labsDrawer.classList.toggle('hidden', !visible);
    btnLabs.classList.toggle('active', visible);
    if (visible) {
      if (perfHudVisible) setPerfHudVisible(false);
      if (climateDockVisible) setClimateDockVisible(false);
      syncFieldLabsUI(false);
    }
  }

  function resetFieldLabs(): void {
    completedChallenges.clear();
    peakInspectedFossilAltKm = Number.NEGATIVE_INFINITY;
    latestDrilledCore = null;
    hasDrilledMagmaIntercept = false;
    latestMeasuredStructure = null;
    maxMeasuredFoldDipDeg = 0;
    syncFieldLabsUI(false);
    showToast('Field-work lab badges reset');
  }

  // M27 — Shareable Seeded Planet URLs (#world=...) & JSON Export/Import Controller
  function buildWorldSharePayload(): WorldSharePayload {
    const payload: WorldSharePayload = {
      version: WORLD_SHARE_VERSION,
      presetId: appState.presetId,
      seed: appState.seed,
      ageMa: Math.round(appState.ageMa * 10) / 10,
      slice: { ...appState.slice },
      viewMode: appState.display.viewMode,
      verticalExaggeration: appState.display.verticalExaggeration,
      planetaryCurvature: appState.display.planetaryCurvature,
      seaLevelMeters: Math.round(appState.display.seaLevelMeters),
    };
    if (appState.presetId === 'custom-sketch') {
      payload.sketchBase = sketchBase;
      payload.sketchSeed = activeSketch.seed;
      payload.sketchWind = [
        Math.round(activeSketch.windX * 1000) / 1000,
        Math.round(activeSketch.windZ * 1000) / 1000,
      ];
      payload.sketchStrokes = sketchStrokes.slice();
    }
    return payload;
  }

  function applyWorldPayload(payload: WorldSharePayload, notify = true): void {
    exitTour();
    closeSketchModal();
    appState.playing = false;
    playIcon.textContent = '▶';
    curvatureTarget = null;

    appState.presetId = payload.presetId;
    appState.seed = payload.seed;
    appState.ageMa = payload.ageMa;
    appState.slice = { ...payload.slice };
    appState.display.viewMode = payload.viewMode;
    appState.display.verticalExaggeration = payload.verticalExaggeration;
    appState.display.planetaryCurvature = payload.planetaryCurvature;
    appState.display.seaLevelMeters = payload.seaLevelMeters;

    if (payload.presetId === 'custom-sketch') {
      sketchBase = payload.sketchBase ?? 'starter';
      sketchStrokes = payload.sketchStrokes ? payload.sketchStrokes.slice() : [];
      activeSketch = reconstructSketchFromPayload(payload);
    }

    if (activeSeismicEvent) {
      activeSeismicEvent = null;
      scene.selectSeismicEvent(null);
      focalCard.classList.add('hidden');
    }

    applyTimelineAndRender();
    if (notify) {
      const presetName = PRESETS[payload.presetId].shortName;
      showToast(`Restored ${presetName} #${payload.seed} @ ${Math.round(payload.ageMa)} Ma`);
    }
  }

  // M23 — Watershed & Strahler Stream-Order Telemetry Badge Controller
  function syncWatershedBadgeUI(): void {
    const shouldShow =
      appState.display.showWatersheds &&
      coreDrawer.classList.contains('hidden') &&
      fossilCard.classList.contains('hidden') &&
      focalCard.classList.contains('hidden');
    watershedBadge.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) return;

    const basins = latestWatersheds?.basins ?? [];
    if (basins.length === 0) {
      wsDotEl.style.background = '#38bdf8';
      wsNameEl.textContent = 'Submarine / No Land Basins';
      wsOrderEl.textContent = 'Order 0';
      wsAreaEl.textContent = '0 km²';
      wsDischargeEl.textContent = '0 m³/s';
      wsReliefEl.textContent = '—';
      wsCounterEl.textContent = '0 / 0';
      btnWsAll.classList.add('active');
      return;
    }

    if (activeWatershedBasin) {
      const b = activeWatershedBasin;
      wsDotEl.style.background = b.colorHex;
      wsDotEl.style.boxShadow = `0 0 8px ${b.colorHex}99`;
      wsNameEl.textContent = b.name;
      wsOrderEl.textContent = `Strahler ${b.maxStrahlerOrder}`;
      wsAreaEl.textContent = `${b.areaKm2.toLocaleString()} km²`;
      wsDischargeEl.textContent = `${b.dischargeM3s.toLocaleString()} m³/s`;
      wsReliefEl.textContent = `+${b.headwaterElevKm.toFixed(1)}→${b.mouthElevKm.toFixed(1)} km`;
      const idx = basins.findIndex((item) => item.id === b.id);
      wsCounterEl.textContent = `${idx + 1} / ${basins.length}`;
      btnWsAll.classList.remove('active');
    } else {
      const totalArea = basins.reduce((s, b) => s + b.areaKm2, 0);
      const totalQ = basins.reduce((s, b) => s + b.dischargeM3s, 0);
      const maxOrd = basins.reduce((m, b) => Math.max(m, b.maxStrahlerOrder), 1);
      const peakHead = basins.reduce((m, b) => Math.max(m, b.headwaterElevKm), 0);
      wsDotEl.style.background = '#38bdf8';
      wsDotEl.style.boxShadow = '0 0 8px rgba(56, 189, 248, 0.6)';
      wsNameEl.textContent = `Top ${basins.length} River Catchments`;
      wsOrderEl.textContent = `Max Order ${maxOrd}`;
      wsAreaEl.textContent = `${totalArea.toLocaleString()} km²`;
      wsDischargeEl.textContent = `${totalQ.toLocaleString()} m³/s`;
      wsReliefEl.textContent = `Peak +${peakHead.toFixed(1)} km`;
      wsCounterEl.textContent = `All · ${basins.length}`;
      btnWsAll.classList.add('active');
    }
  }

  // M20 — Performance Telemetry HUD Renderer
  function updatePerfHudDOM(metrics = perfTracker.getMetrics()): void {
    perfFpsEl.textContent = `${Math.round(metrics.fps)} FPS`;
    perfFpsEl.classList.remove('optimal', 'steady', 'heavy');
    perfFpsEl.classList.add(metrics.budgetStatus);
    perfMsEl.textContent = `${metrics.frameTimeMs.toFixed(1)} ms · p95 ${metrics.p95FrameTimeMs.toFixed(1)}`;
    perfCallsEl.textContent = String(metrics.render.drawCalls);
    perfTrisEl.textContent = formatTriangleCount(metrics.render.triangles);
    perfGridEl.textContent = `${metrics.render.gridSize}²·${metrics.render.horizonCount}L`;
    renderPerfSparklineCanvas(perfSparklineCanvas, metrics.historyMs);
  }

  function setPerfHudVisible(visible: boolean): void {
    perfHudVisible = visible;
    perfHud.classList.toggle('hidden', !visible);
    btnPerf.classList.toggle('active', visible);
    if (visible) {
      if (labsDrawerVisible) setLabsDrawerVisible(false);
      updatePerfHudDOM();
    }
  }

  // M18 — Guided Deep-Time Narrative Museum Tour Controller
  function applyTourFrame(chapterIndex: number, progress: number): void {
    if (!activeTour) return;
    const frame = sampleTourFrame(activeTour, chapterIndex, progress);

    const chapterChanged = chapterIndex !== lastTourAppliedChapter;
    lastTourAppliedChapter = chapterIndex;

    // Smoothly scrub deep time (throttle mesh rebuilds to >= 1.8 Ma steps with zero-GC lightweight mode)
    if (chapterChanged || Math.abs(frame.ageMa - lastTourAppliedAgeMa) >= 1.8) {
      lastTourAppliedAgeMa = frame.ageMa;
      setAgeMa(frame.ageMa, !chapterChanged);
    }

    // Choreograph Cake-Slicer, view modes, overlays, curvature, and sea level
    appState.slice = { ...frame.slice };
    scene.setSliceConfig(appState.slice);

    appState.display.viewMode = frame.viewMode;
    appState.display.showWindStreams = frame.showWindStreams;
    appState.display.showFossils = frame.showFossils;
    appState.display.showSeismic = frame.showSeismic;
    appState.display.showPlateVectors = frame.showPlateVectors;
    appState.display.planetaryCurvature = frame.planetaryCurvature;
    appState.display.seaLevelMeters = frame.seaLevelMeters;
    appState.display.autoOrbit = false;

    scene.setDisplayOptions({
      viewMode: frame.viewMode,
      showWindStreams: frame.showWindStreams,
      showFossils: frame.showFossils,
      showSeismic: frame.showSeismic,
      showPlateVectors: frame.showPlateVectors,
      planetaryCurvature: frame.planetaryCurvature,
      seaLevelMeters: frame.seaLevelMeters,
      autoOrbit: false,
    });

    scene.setCameraOrbitPose(
      frame.camera.azimuthRad,
      frame.camera.polarRad,
      frame.camera.distance,
      frame.camera.targetY
    );

    // Update unobtrusive Museum Caption Card
    tourStepEl.textContent = `Chapter ${frame.chapterIndex + 1} / ${frame.totalChapters}`;
    tourEraEl.textContent = frame.chapter.eraLabel;
    tourTitleEl.textContent = frame.chapter.title;
    tourNarrationEl.textContent = frame.chapter.narration;
    tourProgressFill.style.width = `${(frame.progress * 100).toFixed(1)}%`;
    btnTourPlay.textContent = tourPlaying ? '❚❚ Pause' : '▶ Play';

    syncSliceControlsUI();
    syncViewRailUI();
    syncOverlayTogglesUI();
    syncSeismicTelemetryUI();
  }

  function startTour(): void {
    closeSketchModal();
    scene.cancelCameraTransition(true);
    appState.playing = false;
    playIcon.textContent = '▶';
    curvatureTarget = null;
    activeTour = getTourForPreset(appState.presetId);
    tourChapterIdx = 0;
    tourElapsedSec = 0;
    tourPlaying = true;
    lastTourAppliedAgeMa = -1;
    lastTourAppliedChapter = -1;
    tourCard.classList.remove('hidden');
    btnTour.classList.add('active');
    syncCameraViewsUI();
    applyTourFrame(0, 0);
  }

  function exitTour(): void {
    if (!activeTour) return;
    activeTour = null;
    tourPlaying = false;
    lastTourAppliedAgeMa = -1;
    lastTourAppliedChapter = -1;
    tourCard.classList.add('hidden');
    btnTour.classList.remove('active');
    syncCameraViewsUI();
  }

  function jumpTourChapter(nextIndex: number): void {
    if (!activeTour) return;
    const count = activeTour.chapters.length;
    tourChapterIdx = ((nextIndex % count) + count) % count;
    tourElapsedSec = 0;
    lastTourAppliedChapter = -1;
    applyTourFrame(tourChapterIdx, 0);
  }

  // M14 — Plate Tectonic Sketch Studio Controller
  function buildSketchBrushList(): void {
    sketchBrushList.innerHTML = '';
    for (const brush of SKETCH_BRUSHES) {
      const btn = document.createElement('button');
      btn.className = 'sketch-brush-btn';
      btn.dataset.brush = brush.id;
      btn.innerHTML = `<span class="sketch-brush-dot" style="background:${brush.color}"></span><span>${brush.label}</span>`;
      btn.addEventListener('click', () => {
        activeBrush = brush.id;
        syncSketchStudioUI();
      });
      sketchBrushList.appendChild(btn);
    }
  }

  function syncSketchStudioUI(): void {
    sketchBrushList.querySelectorAll<HTMLButtonElement>('.sketch-brush-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.brush === activeBrush);
    });
    const meta = SKETCH_BRUSHES.find((b) => b.id === activeBrush) ?? SKETCH_BRUSHES[0];
    sketchBrushHint.textContent = meta.hint;
    valSketchRadius.textContent = `${Math.round(brushRadiusNorm * 100)}%`;
    inputSketchRadius.value = String(Math.round(brushRadiusNorm * 100));

    const summary = summarizeSketch(activeSketch);
    sketchStatsEl.textContent = `Craton ${summary.cratonPct}% · Trenches ${summary.trenchCells} · Hotspots ${summary.hotspotCells} · Rifts ${summary.riftCells} · Wind ${summary.windAzimuthDeg}°`;

    renderSketchMapCanvas(
      sketchCanvas,
      activeSketch,
      sketchHoverPt ? { ...sketchHoverPt, radiusNorm: brushRadiusNorm, brush: activeBrush } : null
    );
  }

  function openSketchModal(): void {
    exitTour();
    appState.playing = false;
    playIcon.textContent = '▶';
    sketchModal.classList.remove('hidden');
    syncPresetUI();
    syncSketchStudioUI();
    requestAnimationFrame(() => syncSketchStudioUI());
  }

  function closeSketchModal(): void {
    if (sketchModal.classList.contains('hidden')) return;
    sketchModal.classList.add('hidden');
    sketchPainting = false;
    sketchHoverPt = null;
    syncPresetUI();
  }

  function evolveCustomSketch(): void {
    const summary = summarizeSketch(activeSketch);
    if (!summary.hasFeatures) {
      activeSketch = randomizeSketch(activeSketch.seed);
      sketchBase = 'random';
      sketchStrokes = [];
    }
    exitTour();
    closeSketchModal();
    appState.presetId = 'custom-sketch';
    appState.seed = activeSketch.seed;
    appState.ageMa = TIMELINE_START_MA;
    appState.slice = { ...PRESETS['custom-sketch'].defaultSlice };
    timeline = compileSketchTimeline(activeSketch, DEFAULT_GRID_SIZE, DEFAULT_STEP_MA);
    cachedClimateSeries = null;
    cachedCompareState = null;
    compareBaselineAgeMa = TIMELINE_START_MA;
    currentGeoState = sampleTimeline(timeline, appState.ageMa);
    lastAppliedSimAgeMa = appState.ageMa;
    scene.setSliceConfig(appState.slice);
    scene.setDisplayOptions(appState.display);
    scene.setGeologicalState(currentGeoState);
    syncPresetUI();
    syncStatsUI(currentGeoState);
    syncSeismicTelemetryUI();
    syncErosionTelemetryUI();
    syncTimeUI(currentGeoState);
    syncSliceControlsUI();
    syncViewRailUI();
    syncOverlayTogglesUI();
    syncClimateAnalyticsUI();
    syncWatershedBadgeUI();
    syncFieldLabsUI(false);

    // Automatically play the custom sketched planet forward from 500 Ma -> 0 Ma!
    lastPlaybackSimMs = performance.now();
    appState.playing = true;
    playIcon.textContent = '❚❚';
  }

  function getSketchCanvasCoords(e: PointerEvent): { x: number; z: number } {
    const rect = sketchCanvas.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x: u * 2 - 1, z: v * 2 - 1 };
  }

  function pushRecordedSketchStroke(stroke: WorldSketchStroke): void {
    const last = sketchStrokes[sketchStrokes.length - 1];
    if (
      last &&
      last.b === stroke.b &&
      stroke.b !== 'wind' &&
      Math.hypot(last.x - stroke.x, last.z - stroke.z) < 0.035 &&
      Math.abs(last.r - stroke.r) < 0.02
    ) {
      return;
    }
    if (sketchStrokes.length >= 2000) {
      sketchStrokes.shift();
    }
    sketchStrokes.push(stroke);
  }

  function applySketchStroke(pt: { x: number; z: number }): void {
    const r = Math.round(brushRadiusNorm * 1000) / 1000;
    if (activeBrush === 'wind') {
      if (sketchWindOrigin) {
        const dx = pt.x - sketchWindOrigin.x;
        const dz = pt.z - sketchWindOrigin.z;
        if (Math.hypot(dx, dz) > 0.05) {
          paintSketchBrush(activeSketch, 'wind', pt.x, pt.z, brushRadiusNorm, 1.0, dx, dz);
        }
      }
    } else if (sketchLastPt) {
      const dx = pt.x - sketchLastPt.x;
      const dz = pt.z - sketchLastPt.z;
      const dist = Math.hypot(dx, dz);
      const steps = Math.max(1, Math.ceil(dist / 0.04));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const sx = sketchLastPt.x + dx * t;
        const sz = sketchLastPt.z + dz * t;
        paintSketchBrush(activeSketch, activeBrush, sx, sz, brushRadiusNorm, 0.75, dx, dz);
        pushRecordedSketchStroke({
          b: activeBrush,
          x: Math.round(sx * 1000) / 1000,
          z: Math.round(sz * 1000) / 1000,
          r,
          s: 0.75,
          dx: Math.round(dx * 1000) / 1000,
          dz: Math.round(dz * 1000) / 1000,
        });
      }
    } else {
      paintSketchBrush(activeSketch, activeBrush, pt.x, pt.z, brushRadiusNorm, 0.85);
      pushRecordedSketchStroke({
        b: activeBrush,
        x: Math.round(pt.x * 1000) / 1000,
        z: Math.round(pt.z * 1000) / 1000,
        r,
        s: 0.85,
      });
    }
    sketchLastPt = pt;
    syncSketchStudioUI();
  }

  // Core State Actions
  function applyTimelineAndRender(): void {
    timeline =
      appState.presetId === 'custom-sketch'
        ? compileSketchTimeline(activeSketch, DEFAULT_GRID_SIZE, DEFAULT_STEP_MA)
        : simulateTimeline(appState.presetId, appState.seed, DEFAULT_GRID_SIZE, DEFAULT_STEP_MA);
    cachedClimateSeries = null;
    cachedCompareState = null;
    compareBaselineAgeMa = TIMELINE_START_MA;
    currentGeoState = sampleTimeline(timeline, appState.ageMa);
    lastAppliedSimAgeMa = appState.ageMa;
    scene.setSliceConfig(appState.slice);
    scene.setDisplayOptions(appState.display);
    scene.setGeologicalState(currentGeoState);
    syncPresetUI();
    syncStatsUI(currentGeoState);
    syncSeismicTelemetryUI();
    syncErosionTelemetryUI();
    syncTimeUI(currentGeoState);
    syncSliceControlsUI();
    syncViewRailUI();
    syncOverlayTogglesUI();
    syncClimateAnalyticsUI();
    syncWatershedBadgeUI();
    syncFieldLabsUI(false);
  }

  function selectPreset(presetId: PresetId): void {
    exitTour();
    const preset = PRESETS[presetId];
    appState.presetId = presetId;
    appState.seed = preset.defaultSeed;
    appState.ageMa = preset.defaultAgeMa;
    appState.slice = { ...preset.defaultSlice };
    appState.playing = false;
    playIcon.textContent = '▶';
    if (activeSeismicEvent) {
      activeSeismicEvent = null;
      scene.selectSeismicEvent(null);
      focalCard.classList.add('hidden');
    }
    applyTimelineAndRender();
  }

  function setAgeMa(newAgeMa: number, lightweight = false): void {
    appState.ageMa = Math.max(0, Math.min(TIMELINE_START_MA, newAgeMa));
    // Reuse pre-allocated Float32Array buffers during playback to avoid per-frame GC churn
    if (lightweight) {
      playbackSampleBuffer = sampleTimeline(timeline, appState.ageMa, playbackSampleBuffer);
      currentGeoState = playbackSampleBuffer;
    } else {
      currentGeoState = sampleTimeline(timeline, appState.ageMa);
    }
    lastAppliedSimAgeMa = appState.ageMa;
    scene.setGeologicalState(currentGeoState, { lightweight });
    syncStatsUI(currentGeoState);
    syncSeismicTelemetryUI();
    syncErosionTelemetryUI();
    syncTimeUI(currentGeoState);
    syncClimateAnalyticsUI();
    if (!lightweight) {
      syncFieldLabsUI(false);
    }
  }

  // Wave 6 — Track HUD interactions so slow software WebGL yields playback mesh rebuilds to keep UI clicks instant
  document.addEventListener(
    'pointerdown',
    (e) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.closest(
          '.hud-top, .hud-left, .hud-right, .hud-bottom, .climate-dock, .watershed-badge, .focal-card, .fossil-card, .core-drawer, .labs-drawer, .camera-strip'
        )
      ) {
        lastUserInteractionMs = performance.now();
      }
    },
    { capture: true, passive: true }
  );

  // Event Bindings
  btnSketch.addEventListener('click', () => {
    if (sketchModal.classList.contains('hidden')) {
      openSketchModal();
    } else {
      closeSketchModal();
    }
  });

  btnCloseSketch.addEventListener('click', closeSketchModal);

  sketchModal.addEventListener('pointerdown', (e) => {
    if (e.target === sketchModal) {
      closeSketchModal();
    }
  });

  inputSketchRadius.addEventListener('input', () => {
    brushRadiusNorm = parseFloat(inputSketchRadius.value) / 100;
    syncSketchStudioUI();
  });

  btnSketchClear.addEventListener('click', () => {
    clearSketch(activeSketch);
    sketchBase = 'empty';
    sketchStrokes = [];
    syncSketchStudioUI();
  });

  btnSketchRandom.addEventListener('click', () => {
    const nextSeed = ((activeSketch.seed * 1664525 + 1013904223) % 8999) + 1000;
    activeSketch = randomizeSketch(nextSeed);
    sketchBase = 'random';
    sketchStrokes = [];
    syncSketchStudioUI();
  });

  btnSketchEvolve.addEventListener('click', evolveCustomSketch);

  sketchCanvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    sketchCanvas.setPointerCapture(e.pointerId);
    const pt = getSketchCanvasCoords(e);
    sketchPainting = true;
    sketchHoverPt = pt;
    sketchLastPt = null;
    sketchWindOrigin = pt;
    applySketchStroke(pt);
  });

  sketchCanvas.addEventListener('pointermove', (e) => {
    const pt = getSketchCanvasCoords(e);
    sketchHoverPt = pt;
    if (sketchPainting) {
      applySketchStroke(pt);
    } else {
      renderSketchMapCanvas(sketchCanvas, activeSketch, {
        ...pt,
        radiusNorm: brushRadiusNorm,
        brush: activeBrush,
      });
    }
  });

  const endSketchStroke = (e: PointerEvent): void => {
    if (sketchPainting) {
      sketchPainting = false;
      sketchLastPt = null;
      sketchWindOrigin = null;
      if (sketchCanvas.hasPointerCapture(e.pointerId)) {
        sketchCanvas.releasePointerCapture(e.pointerId);
      }
    }
  };
  sketchCanvas.addEventListener('pointerup', endSketchStroke);
  sketchCanvas.addEventListener('pointercancel', endSketchStroke);
  sketchCanvas.addEventListener('pointerleave', () => {
    if (!sketchPainting) {
      sketchHoverPt = null;
      renderSketchMapCanvas(sketchCanvas, activeSketch, null);
    }
  });

  btnTour.addEventListener('click', () => {
    if (activeTour) {
      exitTour();
    } else {
      setClimateDockVisible(false);
      startTour();
    }
  });

  btnTourPrev.addEventListener('click', () => jumpTourChapter(tourChapterIdx - 1));
  btnTourNext.addEventListener('click', () => jumpTourChapter(tourChapterIdx + 1));
  btnTourPlay.addEventListener('click', () => {
    if (!activeTour) return;
    const isAtEnd =
      tourChapterIdx === activeTour.chapters.length - 1 &&
      tourElapsedSec >= activeTour.chapters[tourChapterIdx].durationSec;
    if (!tourPlaying && isAtEnd) {
      tourChapterIdx = 0;
      tourElapsedSec = 0;
      lastTourAppliedChapter = -1;
      tourPlaying = true;
      applyTourFrame(0, 0);
      return;
    }
    tourPlaying = !tourPlaying;
    btnTourPlay.textContent = tourPlaying ? '❚❚ Pause' : '▶ Play';
  });
  btnTourExit.addEventListener('click', exitTour);

  btnClimate.addEventListener('click', () => setClimateDockVisible(!climateDockVisible));
  btnCloseClimate.addEventListener('click', () => setClimateDockVisible(false));

  // M22 — Direct click/drag scrubbing on the 500 Ma -> 0 Ma Paleoclimate Analytics Chart
  const scrubClimateChart = (e: PointerEvent): void => {
    exitTour();
    appState.playing = false;
    playIcon.textContent = '▶';
    const nextAge = ageMaFromClimateCanvasX(climateChartCanvas, e.clientX);
    setAgeMa(nextAge);
  };
  climateChartCanvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    climateScrubbing = true;
    climateChartCanvas.setPointerCapture(e.pointerId);
    scrubClimateChart(e);
  });
  climateChartCanvas.addEventListener('pointermove', (e) => {
    if (climateScrubbing) scrubClimateChart(e);
  });
  const endClimateScrub = (e: PointerEvent): void => {
    if (climateScrubbing) {
      climateScrubbing = false;
      if (climateChartCanvas.hasPointerCapture(e.pointerId)) {
        climateChartCanvas.releasePointerCapture(e.pointerId);
      }
    }
  };
  climateChartCanvas.addEventListener('pointerup', endClimateScrub);
  climateChartCanvas.addEventListener('pointercancel', endClimateScrub);

  // M23 — Watershed Basin Cycling & Close Controls
  const cycleWatershed = (delta: number): void => {
    const basins = latestWatersheds?.basins ?? [];
    if (basins.length === 0) return;
    if (!activeWatershedBasin) {
      scene.selectWatershed(delta >= 0 ? basins[0].id : basins[basins.length - 1].id);
      return;
    }
    const curIdx = basins.findIndex((b) => b.id === activeWatershedBasin!.id);
    const nextIdx = (curIdx + delta + basins.length) % basins.length;
    scene.selectWatershed(basins[nextIdx].id);
  };
  btnWsAll.addEventListener('click', () => scene.selectWatershed(0));
  btnWsPrev.addEventListener('click', () => cycleWatershed(-1));
  btnWsNext.addEventListener('click', () => cycleWatershed(1));
  btnCloseWs.addEventListener('click', () => {
    appState.display.showWatersheds = false;
    scene.selectWatershed(0);
    scene.setDisplayOptions({ showWatersheds: false });
    syncOverlayTogglesUI();
    syncWatershedBadgeUI();
  });

  btnPerf.addEventListener('click', () => setPerfHudVisible(!perfHudVisible));

  btnRainstorm.addEventListener('click', () => {
    appState.display.rainstormErosion = !appState.display.rainstormErosion;
    scene.setDisplayOptions({ rainstormErosion: appState.display.rainstormErosion });
    syncOverlayTogglesUI();
    syncErosionTelemetryUI();
  });

  btnResetRelief.addEventListener('click', () => {
    currentGeoState = sampleTimeline(timeline, appState.ageMa);
    scene.resetErosion(currentGeoState);
    syncStatsUI(currentGeoState);
    syncErosionTelemetryUI();
  });

  btnDrill.addEventListener('click', () => {
    appState.display.drillMode = !appState.display.drillMode;
    scene.setDisplayOptions({ drillMode: appState.display.drillMode });
    syncOverlayTogglesUI();
    if (appState.display.drillMode && coreDrawer.classList.contains('hidden')) {
      const targetX = appState.presetId === 'pacific-subduction' ? 0.14 : -0.05;
      const targetZ = appState.presetId === 'himalayan-collision' ? -0.1 : 0.0;
      scene.drillAt(targetX, targetZ);
    }
  });

  btnCloseCore.addEventListener('click', () => {
    scene.clearBorehole();
    appState.display.drillMode = false;
    scene.setDisplayOptions({ drillMode: false });
    syncOverlayTogglesUI();
  });

  btnCloseFossil.addEventListener('click', () => {
    scene.selectFossilSite(null);
    updateFossilCard(null);
  });

  const cycleFossil = (delta: number): void => {
    if (latestFossils.length === 0) return;
    const curIdx = activeFossilSite ? latestFossils.findIndex((s) => s.id === activeFossilSite!.id) : 0;
    const nextIdx = (curIdx + delta + latestFossils.length) % latestFossils.length;
    const nextSite = latestFossils[nextIdx];
    scene.selectFossilSite(nextSite.id);
    updateFossilCard(nextSite);
  };
  btnFossilPrev.addEventListener('click', () => cycleFossil(-1));
  btnFossilNext.addEventListener('click', () => cycleFossil(1));

  // M25 — Click Seismic Telemetry Badge to open & cycle Focal Mechanism Beachball Inspector
  const cycleSeismicEvent = (delta: number): void => {
    if (latestSeismic.length === 0) return;
    if (!activeSeismicEvent) {
      const first = latestSeismic[0];
      scene.selectSeismicEvent(first.id);
      updateFocalCard(first);
      return;
    }
    const curIdx = latestSeismic.findIndex((ev) => ev.id === activeSeismicEvent!.id);
    const nextIdx = ((curIdx < 0 ? 0 : curIdx) + delta + latestSeismic.length) % latestSeismic.length;
    const nextEv = latestSeismic[nextIdx];
    scene.selectSeismicEvent(nextEv.id);
    updateFocalCard(nextEv);
  };

  seismicStrip.addEventListener('click', () => cycleSeismicEvent(1));
  btnFocalPrev.addEventListener('click', () => cycleSeismicEvent(-1));
  btnFocalNext.addEventListener('click', () => cycleSeismicEvent(1));
  btnCloseFocal.addEventListener('click', () => {
    scene.selectSeismicEvent(null);
    updateFocalCard(null);
  });

  // M26 — Multi-Epoch Deep-Time Split Cross-Section Comparator Toggle & Baseline Pin
  btnCompareEpoch.addEventListener('click', (e) => {
    if (e.shiftKey) {
      compareEnabled = true;
      compareBaselineAgeMa = Math.round(appState.ageMa);
      cachedCompareState = null;
    } else {
      compareEnabled = !compareEnabled;
    }
    redrawCrossSection();
  });

  btnComparePin.addEventListener('click', () => {
    if (Math.round(compareBaselineAgeMa) === TIMELINE_START_MA && appState.ageMa < TIMELINE_START_MA - 5) {
      compareBaselineAgeMa = Math.round(appState.ageMa);
    } else {
      compareBaselineAgeMa = TIMELINE_START_MA;
    }
    cachedCompareState = null;
    redrawCrossSection();
  });

  btnSeed.addEventListener('click', () => {
    appState.seed = (appState.seed * 1664525 + 1013904223) % 9999;
    if (appState.seed < 1000) appState.seed += 1000;
    if (appState.presetId === 'custom-sketch') {
      activeSketch.seed = appState.seed;
    }
    applyTimelineAndRender();
  });

  btnResetCam.addEventListener('click', () => {
    exitTour();
    scene.resetCamera();
  });

  btnTogglePanel.addEventListener('click', () => {
    inspectorPanel.classList.toggle('collapsed');
  });

  inputSlicePos.addEventListener('input', () => {
    appState.slice.position = parseFloat(inputSlicePos.value);
    scene.setSliceConfig(appState.slice);
    syncSliceControlsUI();
  });

  inputSliceAz.addEventListener('input', () => {
    appState.slice.azimuthDeg = parseFloat(inputSliceAz.value);
    scene.setSliceConfig(appState.slice);
    syncSliceControlsUI();
  });

  inputCornerX.addEventListener('input', () => {
    appState.slice.cornerX = parseFloat(inputCornerX.value);
    scene.setSliceConfig(appState.slice);
    syncSliceControlsUI();
    redrawCrossSection();
  });

  inputCornerZ.addEventListener('input', () => {
    appState.slice.cornerZ = parseFloat(inputCornerZ.value);
    scene.setSliceConfig(appState.slice);
    syncSliceControlsUI();
  });

  inputExag.addEventListener('input', () => {
    appState.display.verticalExaggeration = parseFloat(inputExag.value);
    scene.setDisplayOptions({ verticalExaggeration: appState.display.verticalExaggeration });
    syncSliceControlsUI();
  });

  // M15 Spherical Planetary Wedge Curvature toggle & slider
  btnCurvatureToggle.addEventListener('click', () => {
    curvatureTarget = appState.display.planetaryCurvature < 0.5 ? 1.0 : 0.0;
  });

  inputCurvature.addEventListener('input', () => {
    curvatureTarget = null;
    appState.display.planetaryCurvature = parseFloat(inputCurvature.value) / 100;
    scene.setDisplayOptions({ planetaryCurvature: appState.display.planetaryCurvature });
    syncSliceControlsUI();
  });

  inputSeaLevel.addEventListener('input', () => {
    appState.display.seaLevelMeters = parseFloat(inputSeaLevel.value);
    scene.setDisplayOptions({ seaLevelMeters: appState.display.seaLevelMeters });
    syncSliceControlsUI();
    syncStatsUI(currentGeoState);
    redrawCrossSection();
    syncClimateAnalyticsUI();
    syncFieldLabsUI();
  });

  // M27 — Shareable Seeded Planet URL (#world=...) & JSON Export/Import Bindings
  btnShareWorld.addEventListener('click', () => {
    const payload = buildWorldSharePayload();
    const hash = encodeWorldHash(payload);
    try {
      window.history.replaceState(null, '', hash);
    } catch {
      window.location.hash = hash;
    }
    const shareUrl = window.location.href;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(shareUrl).then(
        () => {
          flashExportSaved(btnShareWorld, 'Share');
          showToast('Shareable #world=… URL copied to clipboard!');
        },
        () => {
          flashExportSaved(btnShareWorld, 'Share');
          showToast('URL updated with shareable #world=… seed!');
        }
      );
    } else {
      flashExportSaved(btnShareWorld, 'Share');
      showToast('URL updated with shareable #world=… seed!');
    }
  });

  btnExportJson.addEventListener('click', () => {
    const payload = buildWorldSharePayload();
    const jsonText = serializeWorldJson(payload);
    const age = Math.round(appState.ageMa);
    downloadWorldJson(jsonText, `strata-4d-${appState.presetId}-${appState.seed}-${age}Ma.json`);
    flashExportSaved(btnExportJson, 'JSON ↓');
    showToast(`Exported world JSON (${PRESETS[appState.presetId].shortName} #${appState.seed})`);
  });

  btnImportJson.addEventListener('click', () => {
    inputImportJson.value = '';
    inputImportJson.click();
  });

  inputImportJson.addEventListener('change', () => {
    const file = inputImportJson.files?.[0];
    if (!file) return;
    file.text().then(
      (text) => {
        const parsed = parseWorldJson(text);
        if (!parsed) {
          showToast('Invalid Strata 4D world JSON file', true);
          return;
        }
        applyWorldPayload(parsed, true);
      },
      () => {
        showToast('Could not read imported JSON file', true);
      }
    );
  });

  window.addEventListener('hashchange', () => {
    const decoded = decodeWorldHash(window.location.hash);
    if (decoded) {
      applyWorldPayload(decoded, true);
    }
  });

  // M28 — Auto-Flyover Toggle Button
  btnCameraFlyover.addEventListener('click', () => {
    exitTour();
    const next = !scene.isAutoFlyoverActive();
    if (next) {
      appState.display.autoOrbit = false;
      scene.setDisplayOptions({ autoOrbit: false });
      syncOverlayTogglesUI();
    }
    scene.setAutoFlyover(next);
  });

  // M29 — Field-Work Challenges & Labs Drawer Bindings
  btnLabs.addEventListener('click', () => setLabsDrawerVisible(!labsDrawerVisible));
  btnCloseLabs.addEventListener('click', () => setLabsDrawerVisible(false));
  btnLabsReset.addEventListener('click', resetFieldLabs);

  // M17 — Museum-Grade Annotated SVG Cross-Section Plate & 2× HiDPI PNG Diorama Snapshot Export
  const flashExportSaved = (btn: HTMLButtonElement, origLabel: string): void => {
    btn.classList.add('saved');
    btn.textContent = 'Saved ✓';
    window.setTimeout(() => {
      btn.classList.remove('saved');
      btn.textContent = origLabel;
    }, 1300);
  };

  btnExportSvg.addEventListener('click', () => {
    if (!latestProfile) return;
    const preset = timeline.preset ?? PRESETS[appState.presetId];
    const age = Math.round(appState.ageMa);
    const svgXml = generateCrossSectionSvgPlate({
      preset,
      epoch: currentGeoState.epoch,
      ageMa: appState.ageMa,
      seed: appState.seed,
      profile: latestProfile,
      slice: appState.slice,
      showOcean: appState.display.showOcean,
      seaLevelMeters: appState.display.seaLevelMeters,
      verticalExaggeration: appState.display.verticalExaggeration,
      fossilSites: latestFossils,
    });
    downloadSvgPlate(svgXml, `strata-4d-${appState.presetId}-${age}Ma-plate.svg`);
    flashExportSaved(btnExportSvg, 'SVG Plate');
  });

  btnExportPng.addEventListener('click', () => {
    const preset = timeline.preset ?? PRESETS[appState.presetId];
    const age = Math.round(appState.ageMa);
    btnExportPng.textContent = '…';
    requestAnimationFrame(() => {
      const snapCanvas = scene.captureSnapshotCanvas(2);
      stampSnapshotWatermark(snapCanvas, {
        presetName: preset.name,
        presetSubtitle: preset.subtitle,
        epochName: currentGeoState.epoch.shortName,
        ageMa: appState.ageMa,
        seed: appState.seed,
        seaLevelMeters: appState.display.seaLevelMeters,
      });
      downloadCanvasPng(snapCanvas, `strata-4d-${appState.presetId}-${age}Ma-2x.png`);
      flashExportSaved(btnExportPng, 'PNG');
    });
  });

  // M19 / M24 / M29 — Direct hover along 2D Cross-Section Canvas also drives the live Dip/Strike Compass, Airy Root Probe & Labs
  crossCanvas.addEventListener('pointermove', (e) => {
    if (!latestProfile) return;
    const activeState = scene.getCurrentState() ?? currentGeoState;
    const rect = crossCanvas.getBoundingClientRect();
    const padL = 28;
    const padR = 8;
    const plotW = Math.max(1, rect.width - padL - padR);
    const t = Math.max(0, Math.min(1, (e.clientX - rect.left - padL) / plotW));
    const xNorm = latestProfile.startX + (latestProfile.endX - latestProfile.startX) * t;
    const zNorm = latestProfile.startZ + (latestProfile.endZ - latestProfile.startZ) * t;
    const reading = probeState(activeState, xNorm, zNorm);
    reading.heatFlowMwM2 = scene.sampleHeatFlow(xNorm, zNorm) ?? sampleHeatFlowAt(activeState, xNorm, zNorm);
    const iso = sampleIsostasyAt(activeState, xNorm, zNorm, appState.display.seaLevelMeters);
    reading.airyRootKm = iso.airyRootKm;
    reading.mohoDepthKm = iso.mohoDepthKm;
    reading.glacialReboundM = iso.reboundMeters;
    const structure = analyzeStructureAt(activeState, xNorm, zNorm);
    crossHoverOverlay = { t, reading: structure };
    updateProbeHUD(reading, structure);
    recordStructuralReadingForLabs(structure);
    redrawCrossSection();
  });

  crossCanvas.addEventListener('pointerleave', () => {
    crossHoverOverlay = null;
    updateProbeHUD(null, null);
    redrawCrossSection();
  });

  inputAge.addEventListener('input', () => {
    exitTour();
    const progress = parseFloat(inputAge.value);
    setAgeMa(TIMELINE_START_MA - progress);
  });

  btnPlay.addEventListener('click', () => {
    exitTour();
    appState.playing = !appState.playing;
    if (appState.playing) {
      if (appState.ageMa <= 1) {
        setAgeMa(TIMELINE_START_MA, true);
      }
      lastPlaybackSimMs = performance.now();
    } else {
      // Settle full-resolution state cleanly when playback pauses
      setAgeMa(appState.ageMa, false);
    }
    playIcon.textContent = appState.playing ? '❚❚' : '▶';
  });

  btnRewind.addEventListener('click', () => {
    exitTour();
    setAgeMa(TIMELINE_START_MA);
  });

  btnSpeed.addEventListener('click', () => {
    appState.speedIndex = (appState.speedIndex + 1) % SPEEDS.length;
    btnSpeed.textContent = `${SPEEDS[appState.speedIndex]}×`;
  });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.code === 'Escape') {
      if (!sketchModal.classList.contains('hidden')) {
        closeSketchModal();
      } else if (activeTour) {
        exitTour();
      } else if (activeSeismicEvent) {
        scene.selectSeismicEvent(null);
        updateFocalCard(null);
      } else if (labsDrawerVisible) {
        setLabsDrawerVisible(false);
      } else if (climateDockVisible) {
        setClimateDockVisible(false);
      }
      return;
    }
    if (!sketchModal.classList.contains('hidden')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (activeTour) {
        btnTourPlay.click();
      } else {
        btnPlay.click();
      }
    } else if (
      e.code === 'ArrowLeft' &&
      appState.slice.mode !== 'none' &&
      appState.slice.mode !== 'corner' &&
      appState.slice.mode !== 'fence'
    ) {
      appState.slice.position = Math.max(-0.92, appState.slice.position - 0.04);
      scene.setSliceConfig(appState.slice);
      syncSliceControlsUI();
    } else if (
      e.code === 'ArrowRight' &&
      appState.slice.mode !== 'none' &&
      appState.slice.mode !== 'corner' &&
      appState.slice.mode !== 'fence'
    ) {
      appState.slice.position = Math.min(0.92, appState.slice.position + 0.04);
      scene.setSliceConfig(appState.slice);
      syncSliceControlsUI();
    }
  });

  // Deep-Time Playback (Wave 4 ~14 Hz + Wave 6 Adaptive Software-WebGL Throttle), Curvature Morph & M18 Guided Tour Loop
  const PLAYBACK_SIM_INTERVAL_MS = 72; // ~13.9 Hz on hardware GPU
  const PLAYBACK_SLOW_FRAME_THRESHOLD_MS = 90; // Software WebGL (SwiftShader) adaptive cadence threshold
  const PLAYBACK_SLOW_INTERVAL_MS = 220; // Adaptive floor when prev frame > 90 ms so UI clicks never starve
  const PLAYBACK_UI_YIELD_MS = 180; // Brief yield window right after a HUD pointer interaction
  const PLAYBACK_MIN_DELTA_MA = 2.0;
  let lastTick = performance.now();
  let playbackIdleFrames = 0;
  function tickPlayback(): void {
    const now = performance.now();
    const dt = Math.max(0, Math.min(0.1, (now - lastTick) / 1000));
    lastTick = now;

    // Detect slow software WebGL frames (> 90 ms or SwiftShader renderer) to adaptively throttle mesh rebuilds
    const prevFrameMs = Math.max(
      scene.getLastRenderTimeMs(),
      Math.min(400, lastMeasuredFrameMs)
    );
    const isSlowSoftwareGl =
      scene.isSlowSoftwareGl() || prevFrameMs > PLAYBACK_SLOW_FRAME_THRESHOLD_MS;
    const recentHudInteraction = now - lastUserInteractionMs < PLAYBACK_UI_YIELD_MS;
    const sinceLastRenderDoneMs =
      scene.getLastRenderedAtMs() > 0 ? now - scene.getLastRenderedAtMs() : 1000;

    if (activeTour && tourPlaying) {
      const chapter = activeTour.chapters[tourChapterIdx];
      tourElapsedSec += dt;
      if (tourElapsedSec >= chapter.durationSec) {
        if (tourChapterIdx + 1 < activeTour.chapters.length) {
          tourChapterIdx += 1;
          tourElapsedSec = 0;
          lastTourAppliedChapter = -1;
          applyTourFrame(tourChapterIdx, 0);
        } else {
          tourElapsedSec = chapter.durationSec;
          applyTourFrame(tourChapterIdx, 1);
          tourPlaying = false;
          btnTourPlay.textContent = '▶ Replay';
        }
      } else if (
        !isSlowSoftwareGl ||
        (now - lastPlaybackSimMs >= PLAYBACK_SLOW_INTERVAL_MS && sinceLastRenderDoneMs >= 180)
      ) {
        lastPlaybackSimMs = now;
        applyTourFrame(tourChapterIdx, tourElapsedSec / chapter.durationSec);
      }
    } else {
      if (curvatureTarget !== null) {
        const diff = curvatureTarget - appState.display.planetaryCurvature;
        if (Math.abs(diff) < 0.008) {
          appState.display.planetaryCurvature = curvatureTarget;
          curvatureTarget = null;
        } else {
          appState.display.planetaryCurvature += diff * Math.min(1, dt * 8.5);
        }
        scene.setDisplayOptions({ planetaryCurvature: appState.display.planetaryCurvature });
        syncSliceControlsUI();
      }

      if (appState.playing) {
        const maPerSec = 42 * SPEEDS[appState.speedIndex];
        const nextAge = appState.ageMa - maPerSec * dt;
        if (nextAge <= 0) {
          setAgeMa(0, false);
          appState.playing = false;
          playIcon.textContent = '▶';
        } else {
          appState.ageMa = nextAge;
          // Keep scrubber slider & playhead responsive every frame
          const ageRounded = Math.round(nextAge);
          ageValue.textContent = ageRounded === 0 ? '0' : String(ageRounded);
          inputAge.value = String(Math.round(TIMELINE_START_MA - nextAge));
          if (climateDockVisible && cachedClimateSeries && !isSlowSoftwareGl) {
            renderClimateAnalyticsCanvas(climateChartCanvas, cachedClimateSeries, nextAge);
          }

          // Adaptively throttle mesh & stratigraphic DataTexture rebuilds on slow software WebGL (>90 ms)
          // while ensuring clean idle frames & instant preemption for user clicks on HUD controls.
          const targetIntervalMs = isSlowSoftwareGl
            ? Math.max(PLAYBACK_SLOW_INTERVAL_MS, Math.min(360, Math.round(prevFrameMs * 2.1)))
            : PLAYBACK_SIM_INTERVAL_MS;
          const minDeltaMa = isSlowSoftwareGl ? 4.0 : PLAYBACK_MIN_DELTA_MA;
          const elapsedSimMs = now - lastPlaybackSimMs;
          const deltaMa = Math.abs(lastAppliedSimAgeMa - nextAge);
          const readyByIdle = !isSlowSoftwareGl || (playbackIdleFrames >= 2 && sinceLastRenderDoneMs >= 180);

          if (
            !recentHudInteraction &&
            readyByIdle &&
            elapsedSimMs >= targetIntervalMs &&
            deltaMa >= minDeltaMa
          ) {
            lastPlaybackSimMs = now;
            playbackIdleFrames = 0;
            setAgeMa(nextAge, true);
          } else {
            playbackIdleFrames++;
          }
        }
      }
    }
    requestAnimationFrame(tickPlayback);
  }

  buildPresetBar();
  buildViewRail();
  buildSliceModeBar();
  buildOverlayToggles();
  buildStrataLegend();
  buildEpochTicks();
  buildSketchBrushList();
  buildCameraViewsStrip();

  // M27 — Auto-restore shared `#world=...` URL hash on page load if present and valid
  const initialSharedWorld = decodeWorldHash(window.location.hash);
  if (initialSharedWorld) {
    applyWorldPayload(initialSharedWorld, true);
  } else {
    applyTimelineAndRender();
  }
  requestAnimationFrame(tickPlayback);
}

initApp();

