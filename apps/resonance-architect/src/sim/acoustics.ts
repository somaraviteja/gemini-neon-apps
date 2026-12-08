import {
  AIR_ABSORPTION_M,
  BASS_TRAP_ABSORPTION,
  BASS_TRAP_CORNER_COUPLING,
  CEILING_CLOUD_ABSORPTION,
  MATERIALS,
  NOISE_CRITERIA,
  NoiseCriterionId,
  OCTAVE_BANDS,
  QRD_DIFFUSER_ABSORPTION,
  QRD_DIFFUSER_SCATTERING,
  QRD_N7_SEQUENCE,
  SPEED_OF_SOUND,
  SixBandArray,
  SurfaceId,
} from './materials';
import {
  AcousticPlane,
  AcousticTreatmentsConfig,
  RoomConfig,
  RoomGeometry,
  SOURCE_PALETTE,
  SoundSourceNode,
  TreatmentGeometrySpec,
  Vec3,
  add,
  buildRoomGeometry,
  clampPointInsideRoom,
  distance,
  dot,
  getActiveSources,
  getDomeSurfacePointAndNormal,
  getHalfWidthAtZ,
  getNoiseCriterion,
  getTreatmentGeometrySpec,
  getTreatments,
  getWallSplayDeg,
  intersectRayPlane,
  isCoupledChamberEnabled,
  isSegmentOccluded,
  length,
  mirrorPointAcrossPlane,
  normalize,
  reflectDir,
  scale,
  sub,
} from './geometry';

export type ModeType = 'axial' | 'tangential' | 'oblique';

export interface EigenMode {
  nx: number;
  ny: number;
  nz: number;
  frequency: number;
  type: ModeType;
  label: string;
  /** Modal coupling amplitude |ψ(source) * ψ(listener)| in [0, 1] */
  coupling: number;
  sourcePressure: number;
  listenerPressure: number;
}

export interface ReflectionPath {
  order: number;
  /** Originating spatial sound source metadata (M07 multi-source ensemble) */
  sourceId: string;
  sourceIndex: number;
  sourceColor: string;
  /** Path vertices from source -> bounce1 -> ... -> listener */
  points: Vec3[];
  surfaces: SurfaceId[];
  totalDistance: number;
  arrivalTimeMs: number;
  /** Linear pressure amplitude gain per octave band */
  bandGains: SixBandArray;
  /** Broadband RMS amplitude gain */
  broadbandGain: number;
  /** Arrival azimuth angle in radians relative to listener forward direction (+right, -left) */
  azimuthRad: number;
  /** Arrival elevation angle in radians */
  elevationRad: number;
  /** True when enhanced by concave parabolic dome acoustic focusing (M12) */
  isFocused?: boolean;
}

export interface StochasticBounce {
  point: Vec3;
  normal: Vec3;
  timeMs: number;
  energy: number;
  order: number;
  surfaceId: SurfaceId;
  sourceId: string;
  sourceColor: string;
}

export interface EdcPoint {
  timeMs: number;
  broadbandDb: number;
  lowDb: number;
  midDb: number;
  highDb: number;
}

export interface FrequencyResponsePoint {
  freqHz: number;
  magnitudeLinear: number;
  /** dB relative to free-field direct sound amplitude */
  magnitudeDb: number;
  phaseRad: number;
}

export interface TransferFunctionResult {
  points: FrequencyResponsePoint[];
  minDb: number;
  maxDb: number;
  rippleDb: number;
  deepestNotchHz: number;
  deepestNotchDb: number;
  peakFreqHz: number;
  peakDb: number;
}

/** M08: Spherical-head Woodworth ITD, Brown-Duda head-shadow ILD, and elevation pinna-notch HRTF cues */
export interface BinauralHRTFCues {
  azimuthRad: number;
  elevationRad: number;
  /** Woodworth spherical-head ITD in seconds (+ = sound on right, left ear delayed) */
  itdSec: number;
  /** Left ear broadband / low-mid gain */
  leftGain: number;
  /** Right ear broadband / low-mid gain */
  rightGain: number;
  /** Brown-Duda head-shadow high-frequency shelving gain for left ear (<=1 shadowed, >1 ipsi boost) */
  leftHeadShadowAlpha: number;
  /** Brown-Duda head-shadow high-frequency shelving gain for right ear */
  rightHeadShadowAlpha: number;
  /** Elevation-dependent pinna concha spectral notch center frequency (Hz, ~6-10 kHz) */
  pinnaNotchHz: number;
  /** Pinna notch attenuation depth in dB (negative) */
  pinnaNotchDepthDb: number;
  /** Front-back pinna flange treble cue factor (1.0 front, ~0.72 rear) */
  rearHighFactor: number;
}

/** M12: Specular ray reflecting off parabolic dome ceiling onto focal caustic */
export interface DomeCausticRay {
  start: Vec3;
  bounce: Vec3;
  end: Vec3;
}

/** M12: Parabolic Whispering-Gallery Dome acoustic focusing analysis */
export interface DomeCausticResult {
  active: boolean;
  focalPoint: Vec3;
  /** RMS radial convergence spread (m) of specular dome rays at the focal point */
  causticSpreadM: number;
  /** Distance from listener to acoustic caustic focal point (m) */
  listenerFocalDistM: number;
  /** Realistic acoustic focusing gain at listener (linear >= 1.0) */
  focusingGainLinear: number;
  /** Acoustic focusing gain at listener in dB (>= 0 dB) */
  focusingGainDb: number;
  /** Analytical specular rays converging from primary source via parabolic dome to focal caustic */
  rays: DomeCausticRay[];
}

export type FloorHeatmapMetric = 'c80' | 'strengthG' | 'modalBass' | 'sti';

export type StiRating = 'Bad' | 'Poor' | 'Fair' | 'Good' | 'Excellent';

/** M15: Schroeder / Houtgast Modulation Transfer Function & Speech Intelligibility (STI / RASTI) */
export interface SpeechIntelligibilityResult {
  /** Overall Speech Transmission Index in [0.00, 1.00] */
  sti: number;
  /** Rapid Speech Transmission Index (500 Hz & 2 kHz bands) in [0.00, 1.00] */
  rasti: number;
  /** IEC 60268-16 intelligibility band rating */
  rating: StiRating;
  /** Modulation Transfer Index (MTI) per octave band [125..4000 Hz] in [0, 1] */
  bandMti: SixBandArray;
  /** Speech Signal-to-Noise Ratio per octave band (dB) */
  bandSnrDb: SixBandArray;
  /** Average mid-band speech SNR (500 Hz – 2 kHz, dB) */
  meanSnrDb: number;
  /** Active HVAC Noise Criterion curve */
  noiseCriterion: NoiseCriterionId;
  /** Ambient HVAC background noise level (dBA) */
  ambientNoiseDba: number;
}

/** M16: 2D Audience Floor-Plane Acoustic Heatmap Grid */
export interface FloorHeatmapGrid {
  metric: FloorHeatmapMetric;
  nx: number;
  nz: number;
  width: number;
  length: number;
  listenerY: number;
  /** Row-major [iz * nx + ix] physical metric values */
  values: Float32Array;
  minVal: number;
  maxVal: number;
  unit: string;
  label: string;
}

/** M26: Full ISO 3382-1 Research-Grade Concert Hall Acoustic Metrics Suite */
export interface Iso3382Metrics {
  /** Early Decay Time (0 to -10 dB extrapolated to -60 dB, seconds) */
  edt: number;
  /** Late Decay Time T30 (-5 to -35 dB extrapolated to -60 dB, seconds); T30 > EDT in coupled volumes */
  t30: number;
  /** Double-slope ratio T30 / EDT (> 1.15 indicates coupled-volume double-slope tail) */
  t30ToEdtRatio: number;
  /** Bass Ratio: BR = (RT_125 + RT_250) / (RT_500 + RT_1000) */
  bassRatio: number;
  /** Treble Brilliance Ratio: (RT_2000 + RT_4000) / (RT_500 + RT_1000) */
  brilliance: number;
  /** Stage Support ST1 (dB): 10*log10(E_20..100ms / E_0..10ms) at 1 m from stage source */
  stageSupportST1: number;
  /** Early Lateral Energy Fraction LF80 in [0, 1] */
  lateralEnergyFractionLF80: number;
  /** Early Interaural Cross-Correlation IACC_E (0..80 ms, |tau| <= 1 ms) in [0, 1] */
  iaccEarly: number;
  /** Apparent Source Width ASW proxy (1 - IACC_E) in [0, 1] */
  apparentSourceWidth: number;
  /** Acoustic Strength G at listener (dB re free-field at 10 m) */
  strengthG: number;
}

export interface AcousticMetrics {
  volume: number;
  totalSurfaceArea: number;
  meanFreePath: number;
  /** Average absorption coefficient ᾱ per octave band */
  meanAbsorption: SixBandArray;
  /** Area-weighted mean scattering coefficient per octave band (reflects QRD N=7 boost) */
  meanScattering: SixBandArray;
  /** Mid/High average scattering coefficient (500 Hz – 4 kHz) */
  midHighScattering: number;
  /** Equivalent absorption area A (m^2 Sabins) per octave band */
  equivalentAbsorption: SixBandArray;
  /** Sabine RT60 (seconds) per octave band */
  sabineRT60: SixBandArray;
  /** Eyring RT60 (seconds) per octave band */
  eyringRT60: SixBandArray;
  /** Mid-band (500Hz & 1kHz average) Sabine RT60 */
  sabineMid: number;
  /** Mid-band (500Hz & 1kHz average) Eyring RT60 */
  eyringMid: number;
  /** Clarity index C80 in dB (early 0-80ms vs late >80ms) */
  clarityC80: number;
  /** Speech Definition D50 in % (0-100) */
  definitionD50: number;
  /** Early Decay Time (seconds) from 0 to -10dB extrapolated to -60dB */
  edt: number;
  /** M24/M26: Late Decay Time T30 (seconds) from -5 to -35 dB extrapolated to -60 dB */
  t30: number;
  /** M24/M26: Double-slope index T30 / EDT */
  t30ToEdtRatio: number;
  /** Schroeder crossover frequency (Hz) */
  schroederFreq: number;
  /** Direct-to-reverberant ratio (dB) */
  directToReverbDb: number;
  /** Direct sound distance (m) & arrival time (ms) */
  directDistance: number;
  directArrivalMs: number;
  directOccluded: boolean;
  /** Number of active spatial sound sources in ensemble (1..4) */
  activeSourceCount: number;
  /** M08: Live binaural HRTF cues for primary direct sound arrival */
  directBinauralCues: BinauralHRTFCues;
  /** M12: Acoustic focusing gain (dB) at listener from parabolic dome caustic */
  domeFocusingGainDb: number;
  /** M13: Active modular treatments snapshot */
  treatments: AcousticTreatmentsConfig;
  /** M15: Speech Transmission Index (STI) in [0, 1] */
  sti: number;
  /** M15: Rapid STI (500 Hz & 2 kHz) in [0, 1] */
  rasti: number;
  /** M15: IEC 60268-16 rating badge */
  stiRating: StiRating;
  /** M15: Per-octave-band Modulation Transfer Index [125..4000 Hz] */
  bandMti: SixBandArray;
  /** M15: Average mid-band speech-to-HVAC SNR (dB) */
  speechSnrDb: number;
  /** M15: Active HVAC Noise Criterion preset */
  noiseCriterion: NoiseCriterionId;
  /** M15: Ambient HVAC noise floor (dBA) */
  ambientNoiseDba: number;
  /** M24: Active Fan-Shaped Hall side-wall splay angle (deg) */
  wallSplayDeg: number;
  /** M24: Whether the Coupled Reverberation Chamber is active */
  coupledChamber: boolean;
  /** M24: Coupled stone chamber secondary decay RT60 (seconds, 0 when disabled) */
  coupledTailRT60: number;
  /** M26: Full ISO 3382-1 research-grade concert hall metrics suite */
  iso3382: Iso3382Metrics;
}

/** M22: 3D Cumulative Spectral Decay (CSD) Waterfall Matrix (30 Hz – 4 kHz over 0 – 600 ms) */
export interface CsdWaterfallResult {
  /** Log-spaced frequency bins from 30 Hz to 4000 Hz */
  freqsHz: number[];
  /** Time slices from 0 ms to 600 ms (strictly ascending) */
  timesMs: number[];
  /** Relative spectral energy in dB [-60, 0] indexed as slicesDb[timeIdx][freqIdx] */
  slicesDb: number[][];
  /** Mean low-frequency (30–250 Hz) energy in late tail (t >= 350 ms) in dB */
  lowFreqTailMeanDb: number;
  /** Mean mid/high-frequency (500–4000 Hz) energy in late tail (t >= 350 ms) in dB */
  midHighTailMeanDb: number;
  /** Peak lingering modal ridge height (dB) above diffuse floor at t = 300 ms */
  modalRidgeProminenceDb: number;
  /** Whether 4x Corner Bass Traps are actively damping low-frequency modal ridges */
  bassTrapsActive: boolean;
}

export interface AcousticSimulationResult {
  geometry: RoomGeometry;
  metrics: AcousticMetrics;
  activeSources: SoundSourceNode[];
  reflections: ReflectionPath[];
  stochasticBounces: StochasticBounce[];
  eigenmodes: EigenMode[];
  edc: EdcPoint[];
  transferFunction: TransferFunctionResult;
  domeCaustic: DomeCausticResult;
  csd: CsdWaterfallResult;
}

export interface SyntheticRIR {
  sampleRate: number;
  durationSec: number;
  left: Float32Array;
  right: Float32Array;
  peakAmplitude: number;
}

/**
 * Deterministic Mulberry32 PRNG for reproducible stochastic ray tracing and RIR synthesis.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Pure analytical Sabine RT60 formula: RT60 = 0.161 * V / (A + 4 * m * V)
 */
export function computeSabineRT60(
  volume: number,
  equivalentAbsorption: number,
  airAttenuationM = 0
): number {
  const v = Math.max(0.01, safeFinite(volume, 0.01));
  const a = Math.max(0, safeFinite(equivalentAbsorption, 0));
  const m = Math.max(0, safeFinite(airAttenuationM, 0));
  const denom = Math.max(1e-4, a + 4 * m * v);
  return (0.161 * v) / denom;
}

/**
 * Pure analytical Eyring RT60 formula: RT60 = 0.161 * V / (-S * ln(1 - ᾱ) + 4 * m * V)
 */
export function computeEyringRT60(
  volume: number,
  totalSurfaceArea: number,
  meanAbsorption: number,
  airAttenuationM = 0
): number {
  const v = Math.max(0.01, safeFinite(volume, 0.01));
  const s = Math.max(0.01, safeFinite(totalSurfaceArea, 0.01));
  const rawAlpha = safeFinite(meanAbsorption, 0.1);
  const clampedAlpha = Math.max(1e-4, Math.min(0.995, rawAlpha));
  const m = Math.max(0, safeFinite(airAttenuationM, 0));
  const eyringDenom = -s * Math.log(1 - clampedAlpha);
  const denom = Math.max(1e-4, eyringDenom + 4 * m * v);
  return (0.161 * v) / denom;
}

/**
 * Compute listener-relative azimuth & elevation angles for an incoming ray direction
 * (vector pointing FROM listener TOWARD apparent sound arrival direction).
 */
function computeArrivalAngles(
  arrivalFromDir: Vec3,
  listenerYawDeg: number
): { azimuthRad: number; elevationRad: number } {
  const yawDeg = safeFinite(listenerYawDeg, 0);
  const dx = safeFinite(arrivalFromDir.x, 0);
  const dy = safeFinite(arrivalFromDir.y, 0);
  const dz = safeFinite(arrivalFromDir.z, -1);
  const yawRad = (yawDeg * Math.PI) / 180;
  // Default listener forward (yaw=0) is -Z, right is +X.
  const fwdX = Math.sin(yawRad);
  const fwdZ = -Math.cos(yawRad);
  const rightX = Math.cos(yawRad);
  const rightZ = Math.sin(yawRad);

  const forwardComp = dx * fwdX + dz * fwdZ;
  const rightComp = dx * rightX + dz * rightZ;
  const azimuthRad = Math.atan2(rightComp, forwardComp); // +pi/2 = right ear, -pi/2 = left ear
  const horiz = Math.hypot(forwardComp, rightComp);
  const elevationRad = Math.atan2(dy, horiz);
  return {
    azimuthRad: safeFinite(azimuthRad, 0),
    elevationRad: safeFinite(elevationRad, 0),
  };
}

/**
 * M08: Exact Woodworth spherical-head Interaural Time Difference (ITD) formula:
 *   sin(α) = sin(azimuth) * cos(elevation)
 *   ITD = (a / c) * (α + sin(α))
 * Positive ITD means sound is to the listener's right (left ear delayed by +ITD).
 * Exact odd antisymmetry: ITD(-azimuth, el) === -ITD(azimuth, el).
 */
export function computeWoodworthITD(
  azimuthRad: number,
  elevationRad = 0,
  headRadiusM = 0.0875
): number {
  const az = safeFinite(azimuthRad, 0);
  const el = safeFinite(elevationRad, 0);
  const r = Math.max(0.04, Math.min(0.2, safeFinite(headRadiusM, 0.0875)));
  const sinAlpha = Math.max(-1, Math.min(1, Math.sin(az) * Math.cos(el)));
  const alpha = Math.asin(sinAlpha);
  return (r / SPEED_OF_SOUND) * (alpha + sinAlpha);
}

/**
 * M08: Compute spherical-head Woodworth ITD, Brown-Duda frequency-dependent head-shadow ILD,
 * elevation-dependent pinna concha notch (~6–10 kHz), and front-back pinna flange cue.
 */
export function computeBinauralHRTFCues(
  azimuthRad: number,
  elevationRad: number
): BinauralHRTFCues {
  const az = safeFinite(azimuthRad, 0);
  const el = safeFinite(elevationRad, 0);
  const itdSec = computeWoodworthITD(az, el);
  const sinAlpha = Math.max(-1, Math.min(1, Math.sin(az) * Math.cos(el)));
  const alpha = Math.asin(sinAlpha); // in [-pi/2, +pi/2]; +pi/2 = right ear, -pi/2 = left ear

  // Ear incidence angles from each ear's ipsilateral axis (0 = directly facing ear, pi = opposite side of head)
  const thetaRight = Math.PI * 0.5 - alpha; // 0 when alpha=+pi/2, pi when alpha=-pi/2
  const thetaLeft = Math.PI * 0.5 + alpha; // 0 when alpha=-pi/2, pi when alpha=+pi/2

  // Brown & Duda (1998) structural head-shadow high-frequency gain α_hs(θ):
  // Smooth cosine mapping from ipsilateral ~1.18 (+1.4 dB diffraction boost) down to contralateral ~0.18 (-15 dB shadow)
  const alphaMin = 0.18;
  const alphaMax = 1.18;
  const hsAlpha = (thetaEar: number): number => {
    const t = Math.max(0, Math.min(1, thetaEar / Math.PI));
    const smooth = 0.5 * (1 + Math.cos(t * Math.PI)); // 1 at ipsilateral, 0 at contralateral
    return alphaMin + (alphaMax - alphaMin) * smooth;
  };

  const leftHeadShadowAlpha = hsAlpha(thetaLeft);
  const rightHeadShadowAlpha = hsAlpha(thetaRight);

  // Subtle broadband/low-mid ILD (low frequencies diffract around head with modest ~3 dB swing)
  const leftGain = Math.sqrt(0.5 * (1 - 0.34 * sinAlpha));
  const rightGain = Math.sqrt(0.5 * (1 + 0.34 * sinAlpha));

  // Elevation-dependent KEMAR-approximated pinna concha notch (~6.0 kHz low -> ~7.6 kHz horizon -> ~10.0 kHz overhead)
  const sinEl = Math.sin(el);
  const pinnaNotchHz = Math.max(5800, Math.min(10200, 7600 + 2500 * sinEl));
  // Strongest notch around horizon / mid elevation, softer directly at zenith
  const pinnaNotchDepthDb = -11.0 * (1 - 0.32 * Math.max(0, sinEl - 0.55));

  // Front-back pinna flange cue: sounds behind the listener (cos(az) < 0) experience gentle high-frequency rolloff
  const frontness = Math.cos(az) * Math.cos(el); // +1 front, -1 rear
  const rearHighFactor = frontness >= 0 ? 1.0 : 1.0 + 0.28 * frontness; // 1.0 front -> 0.72 direct rear

  return {
    azimuthRad: az,
    elevationRad: el,
    itdSec,
    leftGain,
    rightGain,
    leftHeadShadowAlpha,
    rightHeadShadowAlpha,
    pinnaNotchHz,
    pinnaNotchDepthDb,
    rearHighFactor,
  };
}

/**
 * Solve a 3x3 linear system A * x = b via Gaussian elimination with partial pivoting.
 */
function solveLinear3x3(A: number[][], b: number[]): Vec3 | null {
  const M = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];

  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-8) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j < 4; j++) M[col][j] /= diag;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j < 4; j++) M[row][j] -= factor * M[col][j];
    }
  }
  return { x: M[0][3], y: M[1][3], z: M[2][3] };
}

/**
 * M12: Compute analytical specular reflections off the Parabolic Whispering-Gallery Dome ceiling,
 * locate the exact 3D acoustic focal caustic point where reflected rays converge, and evaluate
 * realistic focusing gain at the listener position.
 */
export function computeDomeCaustic(config: RoomConfig): DomeCausticResult {
  const src = clampPointInsideRoom(config, config.source, 0.25);
  const lst = clampPointInsideRoom(config, config.listener, 0.25);

  if (config.ceilingStyle !== 'dome' || config.ceilingRise < 0.2) {
    return {
      active: false,
      focalPoint: { x: 0, y: lst.y, z: 0 },
      causticSpreadM: 99,
      listenerFocalDistM: 99,
      focusingGainLinear: 1.0,
      focusingGainDb: 0,
      rays: [],
    };
  }

  const hw = Math.max(0.5, config.width * 0.5);
  const hl = Math.max(0.5, config.length * 0.5);

  // Sample 18 points across two concentric rings on the concave elliptic paraboloid dome
  const ringRadii = [0.28, 0.56];
  const samplesPerRing = 9;

  interface ReflectedRay {
    bounce: Vec3;
    dir: Vec3;
  }
  const reflectedRays: ReflectedRay[] = [];

  for (let ri = 0; ri < ringRadii.length; ri++) {
    const rFrac = ringRadii[ri];
    const phaseOffset = ri * (Math.PI / samplesPerRing);
    for (let k = 0; k < samplesPerRing; k++) {
      const theta = (k * 2 * Math.PI) / samplesPerRing + phaseOffset;
      const bx = hw * rFrac * Math.cos(theta);
      const bz = hl * rFrac * Math.sin(theta);
      const surf = getDomeSurfacePointAndNormal(config, bx, bz);
      if (!surf.insideDome) continue;

      const incDir = normalize(sub(surf.point, src));
      const outDir = normalize(reflectDir(incDir, surf.normal));
      // Only consider downward-reflecting rays
      if (outDir.y < -0.05) {
        reflectedRays.push({ bounce: surf.point, dir: outDir });
      }
    }
  }

  if (reflectedRays.length < 3) {
    return {
      active: false,
      focalPoint: { x: 0, y: lst.y, z: 0 },
      causticSpreadM: 99,
      listenerFocalDistM: 99,
      focusingGainLinear: 1.0,
      focusingGainDb: 0,
      rays: [],
    };
  }

  // Least-squares 3D intersection of all reflected rays: minimizes sum_i ||(I - u_i u_i^T)(x - p_i)||^2
  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const rhs = [0, 0, 0];

  for (const ray of reflectedRays) {
    const u = ray.dir;
    const p = ray.bounce;
    const m00 = 1 - u.x * u.x;
    const m01 = -u.x * u.y;
    const m02 = -u.x * u.z;
    const m11 = 1 - u.y * u.y;
    const m12 = -u.y * u.z;
    const m22 = 1 - u.z * u.z;

    A[0][0] += m00;
    A[0][1] += m01;
    A[0][2] += m02;
    A[1][0] += m01;
    A[1][1] += m11;
    A[1][2] += m12;
    A[2][0] += m02;
    A[2][1] += m12;
    A[2][2] += m22;

    rhs[0] += m00 * p.x + m01 * p.y + m02 * p.z;
    rhs[1] += m01 * p.x + m11 * p.y + m12 * p.z;
    rhs[2] += m02 * p.x + m12 * p.y + m22 * p.z;
  }

  const rawFocus = solveLinear3x3(A, rhs) ?? { x: -src.x, y: lst.y, z: -src.z };
  const focalPoint = clampPointInsideRoom(
    config,
    {
      x: rawFocus.x,
      y: Math.max(0.25, Math.min(config.height - 0.4, rawFocus.y)),
      z: rawFocus.z,
    },
    0.35
  );

  // Compute RMS perpendicular spread of reflected rays around the focal caustic point
  let sumDistSq = 0;
  const causticRays: DomeCausticRay[] = [];
  const targetPlaneY = Math.max(0.08, Math.min(focalPoint.y, lst.y));

  for (const ray of reflectedRays) {
    const toFocus = sub(focalPoint, ray.bounce);
    const proj = Math.max(0.2, dot(toFocus, ray.dir));
    const closestOnRay = add(ray.bounce, scale(ray.dir, proj));
    const err = distance(closestOnRay, focalPoint);
    sumDistSq += err * err;

    // Extend ray past the focal spot down to floor/ear plane or room boundary
    let tEnd = (targetPlaneY - ray.bounce.y) / Math.min(-0.05, ray.dir.y);
    tEnd = Math.max(proj, Math.min(tEnd, proj + 2.2));
    // Clamp ray endpoint cleanly inside room X/Z walls and above floor
    const rawEnd = add(ray.bounce, scale(ray.dir, tEnd));
    let scaleClamp = 1.0;
    if (Math.abs(rawEnd.x) > hw - 0.08) {
      const lim = Math.sign(rawEnd.x) * (hw - 0.08);
      scaleClamp = Math.min(scaleClamp, (lim - ray.bounce.x) / (rawEnd.x - ray.bounce.x));
    }
    if (Math.abs(rawEnd.z) > hl - 0.08) {
      const lim = Math.sign(rawEnd.z) * (hl - 0.08);
      scaleClamp = Math.min(scaleClamp, (lim - ray.bounce.z) / (rawEnd.z - ray.bounce.z));
    }
    if (rawEnd.y < 0.06) {
      scaleClamp = Math.min(scaleClamp, (0.06 - ray.bounce.y) / (rawEnd.y - ray.bounce.y));
    }
    const endPt = add(ray.bounce, scale(ray.dir, tEnd * Math.max(0.05, scaleClamp)));

    causticRays.push({
      start: src,
      bounce: ray.bounce,
      end: endPt,
    });
  }

  const causticSpreadM = Math.sqrt(sumDistSq / reflectedRays.length);
  const listenerFocalDistM = distance(lst, focalPoint);

  // Curvature concentration factor (tight caustic -> strong acoustic focusing)
  const roomSpan = Math.min(config.width, config.length);
  const concentration = Math.max(0.12, Math.min(1.0, 1.35 / Math.max(0.42, causticSpreadM)));
  const sigma = Math.max(1.2, roomSpan * 0.22);
  const proximity = Math.exp(-0.5 * (listenerFocalDistM / sigma) ** 2);
  const ceilAlphaMid =
    0.5 * (MATERIALS[config.materials.ceiling].absorption[2] + MATERIALS[config.materials.ceiling].absorption[3]);
  const ceilRefl = Math.sqrt(Math.max(0.02, 1 - ceilAlphaMid));

  // Up to ~3.2x linear pressure (+10.1 dB) right inside a hard marble whispering-gallery focal caustic
  const focusingGainLinear = 1.0 + 2.25 * concentration * proximity * ceilRefl;
  const focusingGainDb = 20 * Math.log10(focusingGainLinear);

  return {
    active: true,
    focalPoint,
    causticSpreadM,
    listenerFocalDistM,
    focusingGainLinear,
    focusingGainDb,
    rays: causticRays,
  };
}

/**
 * Compute 6-band amplitude gains for a specular reflection sequence with total path distance,
 * incorporating M13 modular treatment surface interactions (ceiling cloud, QRD diffuser, corner bass traps).
 */
function computePathBandGains(
  planesHit: AcousticPlane[],
  totalDist: number,
  includeAirAbsorption = true,
  bouncePoints?: Vec3[],
  treatmentSpec?: TreatmentGeometrySpec
): { bandGains: SixBandArray; broadbandGain: number } {
  const distAtten = 1 / Math.max(0.35, totalDist);
  const gains: SixBandArray = [0, 0, 0, 0, 0, 0];
  let sumSq = 0;

  for (let b = 0; b < 6; b++) {
    let reflAmp = 1.0;
    for (let idx = 0; idx < planesHit.length; idx++) {
      const p = planesHit[idx];
      const alpha = MATERIALS[p.material].absorption[b];
      reflAmp *= Math.sqrt(Math.max(0.001, 1 - alpha));

      if (treatmentSpec && bouncePoints && bouncePoints[idx]) {
        const bp = bouncePoints[idx];
        // M13: Suspended Ceiling Cloud intercepts specular ceiling reflections over the mid-room footprint
        if (treatmentSpec.ceilingCloud.enabled && p.surfaceId === 'ceiling') {
          const cc = treatmentSpec.ceilingCloud;
          if (
            Math.abs(bp.x - cc.centerX) <= cc.width * 0.56 &&
            Math.abs(bp.z - cc.centerZ) <= cc.length * 0.56
          ) {
            reflAmp *= Math.sqrt(Math.max(0.04, 1 - CEILING_CLOUD_ABSORPTION[b]));
          }
        }
        // M13: QRD N=7 Rear-Wall Diffuser disperses coherent mid/high specular energy (tames flutter & comb ripple)
        if (treatmentSpec.qrdDiffuser.enabled && p.surfaceId === 'back') {
          const qrd = treatmentSpec.qrdDiffuser;
          if (
            Math.abs(bp.x - qrd.centerX) <= qrd.width * 0.58 &&
            Math.abs(bp.y - qrd.centerY) <= qrd.height * 0.6
          ) {
            const coherentRemaining = Math.max(0.12, 1 - 0.72 * QRD_DIFFUSER_SCATTERING[b]);
            reflAmp *= Math.sqrt(coherentRemaining);
          }
        }
      }
    }

    // M13: Corner Bass Traps damp low-frequency (125-250 Hz) multi-bounce room reflections
    if (treatmentSpec?.bassTraps.enabled && planesHit.length >= 2 && b <= 1) {
      reflAmp *= b === 0 ? 0.84 : 0.89;
    }

    const airFactor = includeAirAbsorption
      ? Math.exp(-0.5 * AIR_ABSORPTION_M[b] * totalDist)
      : 1.0;
    const g = distAtten * reflAmp * airFactor;
    gains[b] = g;
    sumSq += g * g;
  }

  return {
    bandGains: gains,
    broadbandGain: Math.sqrt(sumSq / 6),
  };
}

export interface SourceTraceMeta {
  id: string;
  index: number;
  position: Vec3;
  colorHex: string;
  gain: number;
}

/**
 * Exact 3D Image-Source reflection solver up to `maxOrder` (default 3).
 * Verifies valid reflection polygon hits and occlusion against interior baffles & walls.
 */
export function traceImageSourceReflections(
  config: RoomConfig,
  geometry: RoomGeometry,
  maxOrder = 3,
  sourceMeta?: SourceTraceMeta,
  domeCaustic?: DomeCausticResult
): { reflections: ReflectionPath[]; directOccluded: boolean } {
  const srcRaw = sourceMeta ? sourceMeta.position : config.source;
  const srcId = sourceMeta ? sourceMeta.id : 'src-0';
  const srcIndex = sourceMeta ? sourceMeta.index : 0;
  const srcColor = sourceMeta ? sourceMeta.colorHex : SOURCE_PALETTE[0].colorHex;
  const srcGain = sourceMeta ? sourceMeta.gain : 1.0;

  const src = clampPointInsideRoom(config, srcRaw, 0.25);
  const lst = clampPointInsideRoom(config, config.listener, 0.25);
  const planes = geometry.planes;
  const treatmentSpec = getTreatmentGeometrySpec(config);
  const reflections: ReflectionPath[] = [];

  // Order 0: Direct sound
  const directDist = Math.max(0.2, distance(src, lst));
  const directOccluded = isSegmentOccluded(src, lst, planes);
  const directDir = normalize(sub(src, lst));
  const directAngles = computeArrivalAngles(directDir, config.listenerYawDeg);
  const { bandGains: rawDirectBands, broadbandGain: rawDirectBroad } = computePathBandGains(
    [],
    directDist
  );

  // If occluded by baffle, simulate diffraction shadow attenuation (~-10 dB mid/high, -3 dB low)
  const diffractionScale: SixBandArray = directOccluded
    ? [0.72, 0.56, 0.42, 0.30, 0.22, 0.16]
    : [1, 1, 1, 1, 1, 1];
  const directBandGains: SixBandArray = [
    rawDirectBands[0] * diffractionScale[0] * srcGain,
    rawDirectBands[1] * diffractionScale[1] * srcGain,
    rawDirectBands[2] * diffractionScale[2] * srcGain,
    rawDirectBands[3] * diffractionScale[3] * srcGain,
    rawDirectBands[4] * diffractionScale[4] * srcGain,
    rawDirectBands[5] * diffractionScale[5] * srcGain,
  ];
  const directBroad =
    (directOccluded
      ? Math.sqrt(directBandGains.reduce((s, g) => s + g * g, 0) / 6)
      : rawDirectBroad * srcGain);

  reflections.push({
    order: 0,
    sourceId: srcId,
    sourceIndex: srcIndex,
    sourceColor: srcColor,
    points: [src, lst],
    surfaces: [],
    totalDistance: directDist,
    arrivalTimeMs: (directDist / SPEED_OF_SOUND) * 1000,
    bandGains: directBandGains,
    broadbandGain: directBroad,
    azimuthRad: directAngles.azimuthRad,
    elevationRad: directAngles.elevationRad,
  });

  // Deduplicate identical bounce sequences
  const seenKeys = new Set<string>();
  let recordedFocusedDomePath = false;

  function validateAndRecordImage(
    imageChain: Vec3[],
    planeChain: AcousticPlane[]
  ): void {
    const order = planeChain.length;
    // Backtrack from listener through each mirrored plane to source
    const bouncePoints: Vec3[] = new Array(order);
    let target = lst;

    for (let k = order - 1; k >= 0; k--) {
      const plane = planeChain[k];
      const img = imageChain[k];
      const segVec = sub(img, target);
      const segLen = length(segVec);
      if (segLen < 1e-4) return;
      const dir = scale(segVec, 1 / segLen);

      // Intersect ray (target -> img) with plane[k]
      const hit = intersectRayPlane(target, dir, plane, 1e-4);
      if (!hit || hit.t >= segLen - 1e-4) return;

      // Check segment occlusion between `target` and `hit.point`
      const ignore = new Set<string>([plane.id]);
      if (k < order - 1) ignore.add(planeChain[k + 1].id);
      if (isSegmentOccluded(target, hit.point, planes, ignore)) return;

      bouncePoints[k] = hit.point;
      target = hit.point;
    }

    // Check final segment from source to first bounce point
    const ignoreFirst = new Set<string>([planeChain[0].id]);
    if (isSegmentOccluded(src, bouncePoints[0], planes, ignoreFirst)) return;

    // Verify no degenerate near-zero segments
    const fullPoints: Vec3[] = [src, ...bouncePoints, lst];
    let totalDist = 0;
    for (let i = 0; i < fullPoints.length - 1; i++) {
      const d = distance(fullPoints[i], fullPoints[i + 1]);
      if (d < 0.08) return;
      totalDist += d;
    }

    const key = planeChain.map((p) => p.id).join('>');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    const lastBounce = bouncePoints[order - 1];
    const arrivalDir = normalize(sub(lastBounce, lst));
    const angles = computeArrivalAngles(arrivalDir, config.listenerYawDeg);
    const { bandGains, broadbandGain } = computePathBandGains(
      planeChain,
      totalDist,
      true,
      bouncePoints,
      treatmentSpec
    );

    // M12: Apply parabolic dome acoustic focusing gain on 1st-order curved dome reflections
    let focusBoost = 1.0;
    let isFocused = false;
    if (
      domeCaustic?.active &&
      order === 1 &&
      planeChain[0].id.startsWith('ceiling_dome_') &&
      domeCaustic.focusingGainLinear > 1.05
    ) {
      focusBoost = domeCaustic.focusingGainLinear;
      isFocused = true;
      recordedFocusedDomePath = true;
    }

    const combinedScale = srcGain * focusBoost;
    const scaledBands: SixBandArray = [
      bandGains[0] * combinedScale,
      bandGains[1] * combinedScale,
      bandGains[2] * combinedScale,
      bandGains[3] * combinedScale,
      bandGains[4] * combinedScale,
      bandGains[5] * combinedScale,
    ];

    reflections.push({
      order,
      sourceId: srcId,
      sourceIndex: srcIndex,
      sourceColor: srcColor,
      points: fullPoints,
      surfaces: planeChain.map((p) => p.surfaceId),
      totalDistance: totalDist,
      arrivalTimeMs: (totalDist / SPEED_OF_SOUND) * 1000,
      bandGains: scaledBands,
      broadbandGain: broadbandGain * combinedScale,
      azimuthRad: angles.azimuthRad,
      elevationRad: angles.elevationRad,
      isFocused,
    });
  }

  // Recursive image tree traversal (bounded for real-time responsiveness)
  const primaryPlanes = planes.length <= 8 ? planes : planes.slice(0, 8);

  function recurse(
    currentImage: Vec3,
    imageChain: Vec3[],
    planeChain: AcousticPlane[],
    depth: number
  ): void {
    const candidates = depth >= 3 ? primaryPlanes : planes;
    const lastPlane = planeChain.length > 0 ? planeChain[planeChain.length - 1] : null;

    for (const plane of candidates) {
      if (lastPlane && lastPlane.id === plane.id) continue;

      // Ensure current image is on the reflecting side of a single-sided plane
      const signedDist = dot(sub(currentImage, plane.center), plane.normal);
      if (!plane.doubleSided && signedDist <= 1e-3) continue;
      if (Math.abs(signedDist) <= 1e-3) continue;

      const mirrored = mirrorPointAcrossPlane(currentImage, plane.center, plane.normal);
      const nextImages = [...imageChain, mirrored];
      const nextPlanes = [...planeChain, plane];

      validateAndRecordImage(nextImages, nextPlanes);

      if (depth < maxOrder) {
        recurse(mirrored, nextImages, nextPlanes, depth + 1);
      }
    }
  }

  if (maxOrder >= 1) {
    recurse(src, [], [], 1);
  }

  // M12: Guarantee an analytical specular dome-caustic path for primary source when listener is in a smooth paraboloid focus
  if (
    srcIndex === 0 &&
    domeCaustic?.active &&
    domeCaustic.focusingGainLinear > 1.08 &&
    !recordedFocusedDomePath
  ) {
    const midX = 0.5 * (src.x + lst.x);
    const midZ = 0.5 * (src.z + lst.z);
    const apexBounce = getDomeSurfacePointAndNormal(config, midX, midZ).point;
    const d1 = distance(src, apexBounce);
    const d2 = distance(apexBounce, lst);
    const totalDist = d1 + d2;
    const arrivalDir = normalize(sub(apexBounce, lst));
    const angles = computeArrivalAngles(arrivalDir, config.listenerYawDeg);
    const ceilPlane = planes.find((p) => p.surfaceId === 'ceiling');
    if (ceilPlane) {
      const { bandGains, broadbandGain } = computePathBandGains(
        [ceilPlane],
        totalDist,
        true,
        [apexBounce],
        treatmentSpec
      );
      const boost = srcGain * domeCaustic.focusingGainLinear;
      reflections.push({
        order: 1,
        sourceId: srcId,
        sourceIndex: srcIndex,
        sourceColor: srcColor,
        points: [src, apexBounce, lst],
        surfaces: ['ceiling'],
        totalDistance: totalDist,
        arrivalTimeMs: (totalDist / SPEED_OF_SOUND) * 1000,
        bandGains: [
          bandGains[0] * boost,
          bandGains[1] * boost,
          bandGains[2] * boost,
          bandGains[3] * boost,
          bandGains[4] * boost,
          bandGains[5] * boost,
        ],
        broadbandGain: broadbandGain * boost,
        azimuthRad: angles.azimuthRad,
        elevationRad: angles.elevationRad,
        isFocused: true,
      });
    }
  }

  // Sort by arrival time ascending
  reflections.sort((a, b) => a.arrivalTimeMs - b.arrivalTimeMs);
  return { reflections, directOccluded };
}

/**
 * Stochastic multi-bounce acoustic ray tracer using Fibonacci hemisphere/sphere emission
 * and mixed specular + Lambertian diffuse reflections (incorporating QRD N=7 rear-wall diffusion).
 */
export function traceStochasticRays(
  config: RoomConfig,
  geometry: RoomGeometry,
  numRays = 96,
  maxBounces = 8,
  seed = 1337,
  sourceMeta?: Pick<SourceTraceMeta, 'id' | 'position' | 'colorHex'>
): StochasticBounce[] {
  const srcRaw = sourceMeta ? sourceMeta.position : config.source;
  const srcId = sourceMeta ? sourceMeta.id : 'src-0';
  const srcColor = sourceMeta ? sourceMeta.colorHex : SOURCE_PALETTE[0].colorHex;
  const src = clampPointInsideRoom(config, srcRaw, 0.25);
  const planes = geometry.planes;
  const treatmentSpec = getTreatmentGeometrySpec(config);
  const rng = createSeededRng(seed);
  const bounces: StochasticBounce[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < numRays; i++) {
    // Fibonacci sphere uniform direction
    const y = 1 - (2 * (i + 0.5)) / numRays;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    let dir: Vec3 = normalize({
      x: Math.cos(theta) * radiusAtY,
      y,
      z: Math.sin(theta) * radiusAtY,
    });

    let origin = src;
    let totalDist = 0;
    let energy = 1.0;

    for (let bounce = 1; bounce <= maxBounces; bounce++) {
      let closestT = Infinity;
      let hitPlane: AcousticPlane | null = null;
      let hitPoint: Vec3 | null = null;
      let hitNormal: Vec3 | null = null;

      for (const plane of planes) {
        const hit = intersectRayPlane(origin, dir, plane, 1e-3);
        if (hit && hit.t < closestT) {
          closestT = hit.t;
          hitPlane = plane;
          hitPoint = hit.point;
          hitNormal = hit.effectiveNormal;
        }
      }

      if (!hitPlane || !hitPoint || !hitNormal) break;

      totalDist += closestT;
      const mat = MATERIALS[hitPlane.material];
      const avgAlpha =
        (mat.absorption[0] +
          mat.absorption[1] +
          mat.absorption[2] +
          mat.absorption[3] +
          mat.absorption[4] +
          mat.absorption[5]) /
        6;
      const airMid = Math.exp(-AIR_ABSORPTION_M[2] * closestT);
      energy *= Math.max(0.01, 1 - avgAlpha) * airMid;

      bounces.push({
        point: hitPoint,
        normal: hitNormal,
        timeMs: (totalDist / SPEED_OF_SOUND) * 1000,
        energy,
        order: bounce,
        surfaceId: hitPlane.surfaceId,
        sourceId: srcId,
        sourceColor: srcColor,
      });

      if (energy < 0.015) break;

      // Specular direction + surface scattering blend toward cosine-weighted hemisphere
      const specDir = reflectDir(dir, hitNormal);
      let scatter = mat.scattering;
      if (treatmentSpec.qrdDiffuser.enabled && hitPlane.surfaceId === 'back') {
        const qrd = treatmentSpec.qrdDiffuser;
        if (
          Math.abs(hitPoint.x - qrd.centerX) <= qrd.width * 0.55 &&
          Math.abs(hitPoint.y - qrd.centerY) <= qrd.height * 0.55
        ) {
          scatter = Math.max(scatter, 0.86);
        }
      }

      if (scatter > 0.02) {
        // Cosine-weighted random vector in hemisphere around hitNormal
        const r1 = rng();
        const r2 = rng();
        const phi = 2 * Math.PI * r1;
        const cosTheta = Math.sqrt(1 - r2);
        const sinTheta = Math.sqrt(r2);

        const refAxis = Math.abs(hitNormal.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
        const tU = normalize({
          x: refAxis.y * hitNormal.z - refAxis.z * hitNormal.y,
          y: refAxis.z * hitNormal.x - refAxis.x * hitNormal.z,
          z: refAxis.x * hitNormal.y - refAxis.y * hitNormal.x,
        });
        const tV = normalize({
          x: hitNormal.y * tU.z - hitNormal.z * tU.y,
          y: hitNormal.z * tU.x - hitNormal.x * tU.z,
          z: hitNormal.x * tU.y - hitNormal.y * tU.x,
        });

        const diffDir = normalize({
          x:
            hitNormal.x * cosTheta +
            tU.x * Math.cos(phi) * sinTheta +
            tV.x * Math.sin(phi) * sinTheta,
          y:
            hitNormal.y * cosTheta +
            tU.y * Math.cos(phi) * sinTheta +
            tV.y * Math.sin(phi) * sinTheta,
          z:
            hitNormal.z * cosTheta +
            tU.z * Math.cos(phi) * sinTheta +
            tV.z * Math.sin(phi) * sinTheta,
        });

        dir = normalize(add(scale(specDir, 1 - scatter), scale(diffDir, scatter)));
      } else {
        dir = normalize(specDir);
      }

      origin = add(hitPoint, scale(hitNormal, 1e-3));
    }
  }

  return bounces;
}

/**
 * Evaluate standing-wave spatial pressure ψ(x, y, z) in [-1, +1] for a given eigenmode.
 * Coordinates: x in [-W/2, W/2], y in [0, H_eff], z in [-L/2, L/2].
 */
export function evaluateEigenmodePressure(
  mode: Pick<EigenMode, 'nx' | 'ny' | 'nz'>,
  width: number,
  effectiveHeight: number,
  lengthDim: number,
  x: number,
  y: number,
  z: number
): number {
  const u = Math.max(0, Math.min(1, (x + width * 0.5) / Math.max(0.1, width)));
  const v = Math.max(0, Math.min(1, y / Math.max(0.1, effectiveHeight)));
  const w = Math.max(0, Math.min(1, (z + lengthDim * 0.5) / Math.max(0.1, lengthDim)));
  return (
    Math.cos(mode.nx * Math.PI * u) *
    Math.cos(mode.ny * Math.PI * v) *
    Math.cos(mode.nz * Math.PI * w)
  );
}

/**
 * Compute 3D room standing-wave eigenmodes (axial, tangential, oblique) sorted by frequency.
 */
export function computeEigenmodes(
  config: RoomConfig,
  effectiveHeight: number,
  maxOrder = 4,
  limit = 28
): EigenMode[] {
  const W = Math.max(1, config.width);
  const H = Math.max(1, effectiveHeight);
  const L = Math.max(1, config.length);
  const modes: EigenMode[] = [];

  for (let nx = 0; nx <= maxOrder; nx++) {
    for (let ny = 0; ny <= maxOrder; ny++) {
      for (let nz = 0; nz <= maxOrder; nz++) {
        if (nx === 0 && ny === 0 && nz === 0) continue;

        const frequency =
          (SPEED_OF_SOUND / 2) *
          Math.sqrt((nx / W) ** 2 + (ny / H) ** 2 + (nz / L) ** 2);

        const nonZero = (nx > 0 ? 1 : 0) + (ny > 0 ? 1 : 0) + (nz > 0 ? 1 : 0);
        const type: ModeType =
          nonZero === 1 ? 'axial' : nonZero === 2 ? 'tangential' : 'oblique';

        const sourcePressure = evaluateEigenmodePressure(
          { nx, ny, nz },
          W,
          H,
          L,
          config.source.x,
          config.source.y,
          config.source.z
        );
        const listenerPressure = evaluateEigenmodePressure(
          { nx, ny, nz },
          W,
          H,
          L,
          config.listener.x,
          config.listener.y,
          config.listener.z
        );

        modes.push({
          nx,
          ny,
          nz,
          frequency,
          type,
          label: `(${nx},${ny},${nz})`,
          coupling: Math.abs(sourcePressure * listenerPressure),
          sourcePressure,
          listenerPressure,
        });
      }
    }
  }

  modes.sort((a, b) => a.frequency - b.frequency);
  return modes.slice(0, limit);
}

/**
 * Compute Energy Decay Curve (EDC), C80, D50, EDT, T30, and Direct-to-Reverb ratio
 * combining traced specular early reflections with diffuse Eyring late tail energy,
 * plus optional M24 Coupled Reverberation Chamber non-exponential double-slope decay.
 */
function computeEnergyProfile(
  reflections: ReflectionPath[],
  eyringRT60: SixBandArray,
  volume: number,
  meanFreePath: number,
  totalSurfaceArea: number,
  meanAbsorption: SixBandArray,
  coupledChamber = false
): {
  edc: EdcPoint[];
  clarityC80: number;
  definitionD50: number;
  edt: number;
  t30: number;
  t30ToEdtRatio: number;
  coupledTailRT60: number;
  directToReverbDb: number;
} {
  const lowRT = Math.max(0.06, 0.5 * (eyringRT60[0] + eyringRT60[1]));
  const midRT = Math.max(0.06, 0.5 * (eyringRT60[2] + eyringRT60[3]));
  const highRT = Math.max(0.06, 0.5 * (eyringRT60[4] + eyringRT60[5]));

  // M24: Coupled stone reverberation chamber secondary decay time (significantly longer than main hall)
  const coupledLowRT = coupledChamber ? Math.min(10.0, Math.max(2.6, lowRT * 3.1)) : 0;
  const coupledMidRT = coupledChamber ? Math.min(9.0, Math.max(2.4, midRT * 3.0)) : 0;
  const coupledHighRT = coupledChamber ? Math.min(7.0, Math.max(1.8, highRT * 2.5)) : 0;

  const maxTimeMs = coupledChamber
    ? Math.max(1400, Math.min(9600, coupledMidRT * 1150))
    : Math.max(400, Math.min(8000, midRT * 1150));
  const numBins = 220;
  const dtMs = maxTimeMs / numBins;
  const dtSec = dtMs / 1000;

  // Energy histogram per band group: low (125/250), mid (500/1000), high (2000/4000)
  const eLow = new Float64Array(numBins);
  const eMid = new Float64Array(numBins);
  const eHigh = new Float64Array(numBins);

  // 1. Add direct + specular early reflections
  let directEnergy = 0;
  let earlySpecMid = 0;
  for (const r of reflections) {
    const bin = Math.min(numBins - 1, Math.max(0, Math.floor(r.arrivalTimeMs / dtMs)));
    const low = 0.5 * (r.bandGains[0] ** 2 + r.bandGains[1] ** 2);
    const mid = 0.5 * (r.bandGains[2] ** 2 + r.bandGains[3] ** 2);
    const high = 0.5 * (r.bandGains[4] ** 2 + r.bandGains[5] ** 2);
    eLow[bin] += low;
    eMid[bin] += mid;
    eHigh[bin] += high;
    earlySpecMid += mid;
    if (r.order === 0) {
      directEnergy += mid;
    }
  }

  // 2. Add diffuse statistical late energy starting after mixing time (~2.4 * meanFreePath / c)
  const mixingTimeMs = Math.max(18, (2.4 * meanFreePath / SPEED_OF_SOUND) * 1000);

  // Statistical diffuse steady-state scaling: 4 / R where R = S * ᾱ / (1 - ᾱ)
  const bandTotalDiffuse = (alphaAvg: number): number => {
    const a = Math.max(0.01, Math.min(0.98, alphaAvg));
    const roomConstant = (totalSurfaceArea * a) / (1 - a);
    return 4 / Math.max(0.5, roomConstant);
  };

  const lowAlpha = 0.5 * (meanAbsorption[0] + meanAbsorption[1]);
  const midAlpha = 0.5 * (meanAbsorption[2] + meanAbsorption[3]);
  const highAlpha = 0.5 * (meanAbsorption[4] + meanAbsorption[5]);

  const LN_1E6 = 13.815510557964274;
  const volNorm = Math.pow(100 / Math.max(20, volume), 0.12);

  const lowTotDiff = volNorm * bandTotalDiffuse(lowAlpha);
  const midTotDiff = volNorm * bandTotalDiffuse(midAlpha);
  const highTotDiff = volNorm * bandTotalDiffuse(highAlpha);

  const lowScale = lowTotDiff * (LN_1E6 / lowRT) * dtSec;
  const midScale = midTotDiff * (LN_1E6 / midRT) * dtSec;
  const highScale = highTotDiff * (LN_1E6 / highRT) * dtSec;

  // M24: Coupled chamber energy exchange through rear aperture (~9.5% of primary total energy -> classic double-slope knee around -12..-18 dB)
  const coupledRefMid = Math.max(midTotDiff, 0.35 * earlySpecMid);
  const coupledRefLow = Math.max(lowTotDiff, 0.35 * earlySpecMid);
  const coupledRefHigh = Math.max(highTotDiff, 0.3 * earlySpecMid);
  const apertureExchangeSec = 0.042;
  const coupledLowScale = coupledChamber
    ? coupledRefLow * 0.105 * (LN_1E6 / coupledLowRT) * dtSec
    : 0;
  const coupledMidScale = coupledChamber
    ? coupledRefMid * 0.095 * (LN_1E6 / coupledMidRT) * dtSec
    : 0;
  const coupledHighScale = coupledChamber
    ? coupledRefHigh * 0.075 * (LN_1E6 / coupledHighRT) * dtSec
    : 0;

  for (let i = 0; i < numBins; i++) {
    const tMs = (i + 0.5) * dtMs;
    const tSec = tMs / 1000;
    const ramp = tMs < mixingTimeMs ? (tMs / mixingTimeMs) ** 2 : 1.0;

    eLow[i] += ramp * lowScale * Math.exp((-LN_1E6 * tSec) / lowRT);
    eMid[i] += ramp * midScale * Math.exp((-LN_1E6 * tSec) / midRT);
    eHigh[i] += ramp * highScale * Math.exp((-LN_1E6 * tSec) / highRT);

    if (coupledChamber) {
      // Coupled-volume energy buildup & slow stone-chamber feedback through coupling aperture
      const couplingBuildup = 1 - Math.exp(-tSec / apertureExchangeSec);
      eLow[i] += couplingBuildup * coupledLowScale * Math.exp((-LN_1E6 * tSec) / coupledLowRT);
      eMid[i] += couplingBuildup * coupledMidScale * Math.exp((-LN_1E6 * tSec) / coupledMidRT);
      eHigh[i] += couplingBuildup * coupledHighScale * Math.exp((-LN_1E6 * tSec) / coupledHighRT);
    }
  }

  // Compute C80, D50, Direct-to-Reverb from mid-band energy relative to direct arrival time
  const directMs = reflections.length > 0 ? reflections[0].arrivalTimeMs : 0;
  let early50 = 0;
  let early80 = 0;
  let late80 = 0;
  let totalEnergy = 0;

  for (let i = 0; i < numBins; i++) {
    const relMs = i * dtMs - directMs;
    const e = eMid[i];
    totalEnergy += e;
    if (relMs <= 50) early50 += e;
    if (relMs <= 80) early80 += e;
    else late80 += e;
  }

  const clarityC80 = 10 * Math.log10(Math.max(1e-9, early80) / Math.max(1e-9, late80));
  const definitionD50 = (early50 / Math.max(1e-9, totalEnergy)) * 100;
  const reverbEnergy = Math.max(1e-9, totalEnergy - directEnergy);
  const directToReverbDb = 10 * Math.log10(Math.max(1e-9, directEnergy) / reverbEnergy);

  // Schroeder backward integration (include analytical tail residual beyond maxTimeMs to avoid end-truncation distortion)
  const tailT = maxTimeMs / 1000;
  const resLow =
    lowTotDiff * Math.exp((-LN_1E6 * tailT) / lowRT) +
    (coupledChamber ? coupledRefLow * 0.105 * Math.exp((-LN_1E6 * tailT) / coupledLowRT) : 0);
  const resMid =
    midTotDiff * Math.exp((-LN_1E6 * tailT) / midRT) +
    (coupledChamber ? coupledRefMid * 0.095 * Math.exp((-LN_1E6 * tailT) / coupledMidRT) : 0);
  const resHigh =
    highTotDiff * Math.exp((-LN_1E6 * tailT) / highRT) +
    (coupledChamber ? coupledRefHigh * 0.075 * Math.exp((-LN_1E6 * tailT) / coupledHighRT) : 0);

  const cumLow = new Float64Array(numBins);
  const cumMid = new Float64Array(numBins);
  const cumHigh = new Float64Array(numBins);
  const cumBroad = new Float64Array(numBins);

  let sL = resLow;
  let sM = resMid;
  let sH = resHigh;
  for (let i = numBins - 1; i >= 0; i--) {
    sL += eLow[i];
    sM += eMid[i];
    sH += eHigh[i];
    cumLow[i] = sL;
    cumMid[i] = sM;
    cumHigh[i] = sH;
    cumBroad[i] = (sL + sM + sH) / 3;
  }

  const refL = Math.max(1e-12, cumLow[0]);
  const refM = Math.max(1e-12, cumMid[0]);
  const refH = Math.max(1e-12, cumHigh[0]);
  const refB = Math.max(1e-12, cumBroad[0]);

  const edc: EdcPoint[] = [];
  for (let i = 0; i < numBins; i++) {
    const timeMs = i * dtMs;
    const lowDb = Math.max(-65, 10 * Math.log10(Math.max(1e-12, cumLow[i]) / refL));
    const midDb = Math.max(-65, 10 * Math.log10(Math.max(1e-12, cumMid[i]) / refM));
    const highDb = Math.max(-65, 10 * Math.log10(Math.max(1e-12, cumHigh[i]) / refH));
    const broadbandDb = Math.max(-65, 10 * Math.log10(Math.max(1e-12, cumBroad[i]) / refB));
    edc.push({ timeMs, broadbandDb, lowDb, midDb, highDb });
  }

  // Sub-bin linear interpolation for precise ISO 3382-1 decay crossings (-5, -10, -35 dB)
  const findCrossingMs = (targetDb: number): number => {
    for (let i = 1; i < edc.length; i++) {
      if (edc[i].midDb <= targetDb) {
        const d0 = edc[i - 1].midDb;
        const d1 = edc[i].midDb;
        const frac = Math.abs(d1 - d0) > 1e-6 ? (targetDb - d0) / (d1 - d0) : 0;
        return edc[i - 1].timeMs + Math.max(0, Math.min(1, frac)) * (edc[i].timeMs - edc[i - 1].timeMs);
      }
    }
    return -1;
  };

  const t0Ms = edc[0]?.timeMs ?? 0;
  const tMinus5Ms = findCrossingMs(-5);
  const tMinus10Ms = findCrossingMs(-10);
  const tMinus35Ms = findCrossingMs(-35);

  const edt = tMinus10Ms > t0Ms ? ((tMinus10Ms - t0Ms) / 1000) * 6 : midRT;
  let t30: number;
  if (tMinus5Ms >= 0 && tMinus35Ms > tMinus5Ms) {
    // ISO 3382-1 T30: slope between -5 dB and -35 dB extrapolated to -60 dB (factor of 2)
    t30 = ((tMinus35Ms - tMinus5Ms) / 1000) * 2;
  } else if (tMinus5Ms >= 0 && edc[edc.length - 1].midDb < -12) {
    const last = edc[edc.length - 1];
    const dropDb = Math.max(5, -5 - last.midDb);
    t30 = (((last.timeMs - tMinus5Ms) / 1000) * 60) / dropDb;
  } else {
    t30 = coupledChamber ? coupledMidRT : midRT;
  }
  const t30ToEdtRatio = t30 / Math.max(0.05, edt);

  return {
    edc,
    clarityC80,
    definitionD50,
    edt,
    t30,
    t30ToEdtRatio,
    coupledTailRT60: coupledMidRT,
    directToReverbDb,
  };
}

/**
 * M26: Compute the complete ISO 3382-1 research-grade Concert Hall Acoustic Metrics Suite:
 *  - Early Decay Time (EDT), Late Decay Time (T30) & Double-Slope Index (T30/EDT)
 *  - Bass Ratio BR = (RT_125 + RT_250) / (RT_500 + RT_1000)
 *  - Treble Brilliance = (RT_2000 + RT_4000) / (RT_500 + RT_1000)
 *  - Stage Support ST1 (dB) at 1 m from primary stage source (20..100 ms vs 0..10 ms)
 *  - Early Lateral Energy Fraction LF80 in [0, 1] (5..80 ms sin^2(azimuth) / 0..80 ms total)
 *  - Early Interaural Cross-Correlation IACC_E (0..80 ms, |tau| <= 1 ms) in [0, 1] & ASW = 1 - IACC_E
 *  - Acoustic Strength G (dB re free-field at 10 m)
 */
export function computeIso3382Metrics(params: {
  config: RoomConfig;
  geometry: RoomGeometry;
  reflections: ReflectionPath[];
  eyringRT60: SixBandArray;
  meanAbsorption: SixBandArray;
  totalSurfaceArea: number;
  volume: number;
  meanFreePath: number;
  edt: number;
  t30: number;
  t30ToEdtRatio: number;
}): Iso3382Metrics {
  const {
    config,
    geometry,
    reflections,
    eyringRT60,
    meanAbsorption,
    totalSurfaceArea,
    volume,
    meanFreePath,
    edt,
    t30,
    t30ToEdtRatio,
  } = params;

  // 1. Bass Ratio (BR) & Treble Brilliance
  const midSum = Math.max(1e-4, eyringRT60[2] + eyringRT60[3]);
  const bassRatio = (eyringRT60[0] + eyringRT60[1]) / midSum;
  const brilliance = (eyringRT60[4] + eyringRT60[5]) / midSum;

  // Diffuse room energy parameters (mid-band 500 Hz – 1 kHz)
  const midRT = Math.max(0.06, 0.5 * midSum);
  const midAlpha = Math.max(0.01, Math.min(0.98, 0.5 * (meanAbsorption[2] + meanAbsorption[3])));
  const roomConstant = Math.max(0.5, (totalSurfaceArea * midAlpha) / (1 - midAlpha));
  const volNorm = Math.pow(100 / Math.max(20, volume), 0.12);
  const totalDiffuseEnergy = (4 / roomConstant) * volNorm;
  const LN_1E6 = 13.815510557964274;

  // 2. Stage Support ST1 (ISO 3382-1 Annex C): 10 * log10(E_20..100ms / E_0..10ms) at 1.0 m from stage source
  const src = clampPointInsideRoom(config, config.source, 0.35);
  const stageMic = clampPointInsideRoom(
    config,
    { x: src.x + 0.72, y: src.y, z: src.z + 0.69 },
    0.35
  );
  const stageDirectDist = Math.max(0.6, distance(src, stageMic));
  const stageDirectE = 1 / (stageDirectDist * stageDirectDist); // 0..10 ms reference (~1.0 at 1 m)

  let stageRefl20to100 = 0;
  for (const plane of geometry.planes) {
    if (plane.id.startsWith('ceiling_spandrel_')) continue;
    const img = mirrorPointAcrossPlane(src, plane.center, plane.normal);
    const dImg = distance(img, stageMic);
    const relMs = ((dImg - stageDirectDist) / SPEED_OF_SOUND) * 1000;
    if (relMs >= 20 && relMs <= 100) {
      const mat = MATERIALS[plane.material];
      const reflE = Math.max(0.01, 1 - 0.5 * (mat.absorption[2] + mat.absorption[3]));
      stageRefl20to100 += reflE / Math.max(1.0, dImg * dImg);
    }
  }
  const fracDiff20to100 =
    Math.exp((-LN_1E6 * 0.02) / midRT) - Math.exp((-LN_1E6 * 0.1) / midRT);
  const stageDiffuse20to100 = totalDiffuseEnergy * Math.max(0, fracDiff20to100) * 0.72;
  const stageSupportST1 = Math.max(
    -30,
    Math.min(0, 10 * Math.log10(Math.max(1e-6, stageRefl20to100 + stageDiffuse20to100) / stageDirectE))
  );

  // 3. Early Lateral Energy Fraction LF80 (5..80 ms) & Strength G
  const directMs = reflections.length > 0 ? reflections[0].arrivalTimeMs : 0;
  let earlyTotal80 = 0;
  let earlyLateral5to80 = 0;
  let directPlusEarly = 0;

  for (const r of reflections) {
    const relMs = r.arrivalTimeMs - directMs;
    const eMid = 0.5 * (r.bandGains[2] ** 2 + r.bandGains[3] ** 2);
    if (relMs <= 80) {
      earlyTotal80 += eMid;
      directPlusEarly += eMid;
      if (r.order >= 1 && relMs >= 5) {
        // Horizontal figure-of-eight lateral projection: sin(azimuth) * cos(elevation)
        const latProj = Math.sin(r.azimuthRad) * Math.cos(r.elevationRad);
        earlyLateral5to80 += eMid * latProj * latProj;
      }
    }
  }

  const mixingSec = Math.max(0.016, (2.2 * meanFreePath) / SPEED_OF_SOUND);
  const diffEarlyStart = Math.min(0.075, mixingSec);
  const fracDiffEarly80 = Math.max(
    0,
    Math.exp((-LN_1E6 * diffEarlyStart) / midRT) - Math.exp((-LN_1E6 * 0.08) / midRT)
  );
  const diffEarly80 = totalDiffuseEnergy * fracDiffEarly80 * 0.45;
  // Isotropic 3D diffuse soundfield has <sin^2(az) * cos^2(el)> = 1/3
  earlyTotal80 += diffEarly80;
  earlyLateral5to80 += diffEarly80 * (1 / 3);

  const lateralEnergyFractionLF80 = Math.max(
    0,
    Math.min(1, earlyLateral5to80 / Math.max(1e-9, earlyTotal80))
  );

  // 4. Exact Early Interaural Cross-Correlation IACC_E (0..80 ms, |tau| <= 1 ms) & ASW = 1 - IACC_E
  const fs = 16000;
  const winSamples = Math.round(0.086 * fs); // 80 ms window + 6 ms guard for ITD & pulse width
  const prePadSamples = Math.round(0.003 * fs);
  const bufL = new Float64Array(winSamples);
  const bufR = new Float64Array(winSamples);

  // Short band-limited 1 kHz octave impulse kernel (length 15 samples) for realistic phase-coherent binaural correlation
  const kernelLen = 15;
  const halfK = (kernelLen - 1) * 0.5;
  const kernel = new Float64Array(kernelLen);
  for (let k = 0; k < kernelLen; k++) {
    const u = k - halfK;
    const win = 0.5 * (1 + Math.cos((Math.PI * u) / (halfK + 1)));
    const sinc = Math.abs(u) < 1e-6 ? 1.0 : Math.sin((Math.PI * u) * 0.35) / ((Math.PI * u) * 0.35);
    kernel[k] = win * sinc;
  }

  const stampBinauralPulse = (
    buf: Float64Array,
    tSec: number,
    amp: number,
    headShadowAlpha: number
  ) => {
    const center = prePadSamples + tSec * fs;
    const i0 = Math.floor(center);
    const frac = center - i0;
    // Blend direct kernel with slight smoothing when contralateral ear is head-shadowed
    const hfWeight = 0.55 + 0.45 * Math.min(1.15, headShadowAlpha);
    for (let k = 0; k < kernelLen; k++) {
      const idx = i0 + k - Math.floor(halfK);
      if (idx < 0 || idx + 1 >= buf.length) continue;
      const v = amp * kernel[k] * hfWeight;
      buf[idx] += v * (1 - frac);
      buf[idx + 1] += v * frac;
    }
  };

  for (const r of reflections) {
    const relSec = Math.max(0, (r.arrivalTimeMs - directMs) / 1000);
    if (relSec > 0.08) continue;
    const cues = computeBinauralHRTFCues(r.azimuthRad, r.elevationRad);
    const midAmp = Math.sqrt(0.5 * (r.bandGains[2] ** 2 + r.bandGains[3] ** 2));
    const pol = r.order % 2 === 0 ? 1 : -1;
    const tL = relSec + Math.max(0, cues.itdSec);
    const tR = relSec + Math.max(0, -cues.itdSec);
    stampBinauralPulse(bufL, tL, pol * midAmp * cues.leftGain, cues.leftHeadShadowAlpha);
    stampBinauralPulse(bufR, tR, pol * midAmp * cues.rightGain, cues.rightHeadShadowAlpha);
  }

  // Add deterministic decorrelated early diffuse field (mixingSec..80 ms) matching diffuse energy ratio
  if (diffEarly80 > 1e-9) {
    const rng = createSeededRng(3382);
    const startIdx = Math.min(winSamples - 1, prePadSamples + Math.floor(diffEarlyStart * fs));
    const endIdx = Math.min(winSamples, prePadSamples + Math.floor(0.08 * fs));
    const spanN = Math.max(1, endIdx - startIdx);
    const diffRms = Math.sqrt((diffEarly80 * 0.5) / spanN);
    let lpL = 0;
    let lpR = 0;
    for (let i = startIdx; i < endIdx; i++) {
      const nL = (rng() + rng() - 1) * 2.45;
      const nR = (rng() + rng() - 1) * 2.45;
      lpL = 0.55 * nL + 0.45 * lpL;
      lpR = 0.55 * nR + 0.45 * lpR;
      bufL[i] += lpL * diffRms;
      bufR[i] += lpR * diffRms;
    }
  }

  let eL = 0;
  let eR = 0;
  for (let i = 0; i < winSamples; i++) {
    eL += bufL[i] * bufL[i];
    eR += bufR[i] * bufR[i];
  }
  const denom = Math.sqrt(eL * eR);
  const maxLag = Math.round(0.001 * fs); // ±1.0 ms per ISO 3382-1
  let maxCorr = 0;

  if (denom > 1e-12) {
    for (let lag = -maxLag; lag <= maxLag; lag++) {
      let sum = 0;
      const iStart = Math.max(0, -lag);
      const iEnd = Math.min(winSamples, winSamples - lag);
      for (let i = iStart; i < iEnd; i++) {
        sum += bufL[i] * bufR[i + lag];
      }
      const c = Math.abs(sum) / denom;
      if (c > maxCorr) maxCorr = c;
    }
  }

  const iaccEarly = Math.max(0, Math.min(1, safeFinite(maxCorr, 0)));
  const apparentSourceWidth = Math.max(0, Math.min(1, 1 - iaccEarly));

  // 5. ISO 3382 Strength G (dB relative to free-field direct sound at 10 m)
  const refEnergy10m = 0.01;
  const strengthG = Math.max(
    -8,
    Math.min(
      30,
      safeFinite(10 * Math.log10(Math.max(1e-7, directPlusEarly + totalDiffuseEnergy) / refEnergy10m), 0)
    )
  );

  return {
    edt: Math.max(0.02, safeFinite(edt, 0.1)),
    t30: Math.max(0.02, safeFinite(t30, 0.1)),
    t30ToEdtRatio: Math.max(0.1, safeFinite(t30ToEdtRatio, 1.0)),
    bassRatio: Math.max(0.1, safeFinite(bassRatio, 1.0)),
    brilliance: Math.max(0.1, safeFinite(brilliance, 1.0)),
    stageSupportST1: Math.max(-30, Math.min(0, safeFinite(stageSupportST1, -18))),
    lateralEnergyFractionLF80: Math.max(0, Math.min(1, safeFinite(lateralEnergyFractionLF80, 0))),
    iaccEarly,
    apparentSourceWidth,
    strengthG,
  };
}

/**
 * Smooth log-frequency interpolation of a reflection path's 6-band octave pressure gain at `freqHz`.
 */
function interpolateBandGain(bandGains: SixBandArray, freqHz: number): number {
  const f = Math.max(1, safeFinite(freqHz, 500));
  if (f <= OCTAVE_BANDS[0]) return safeFinite(bandGains[0], 0);
  if (f >= OCTAVE_BANDS[5]) return safeFinite(bandGains[5], 0);
  const logF = Math.log2(f);
  for (let i = 0; i < 5; i++) {
    if (f <= OCTAVE_BANDS[i + 1]) {
      const t = (logF - Math.log2(OCTAVE_BANDS[i])) / (Math.log2(OCTAVE_BANDS[i + 1]) - Math.log2(OCTAVE_BANDS[i]));
      return safeFinite(bandGains[i], 0) * (1 - t) + safeFinite(bandGains[i + 1], 0) * t;
    }
  }
  return safeFinite(bandGains[5], 0);
}

/**
 * Compute phase-coherent complex acoustic transfer function H(f) across [minFreqHz, maxFreqHz]
 * from direct + traced early reflections:
 *   H(f) = Σ_k G_k(f) * exp(-i * 2π * f * τ_k)
 * Normalized in dB relative to free-field direct sound amplitude (0 dB = direct reference).
 */
export function computeCombFilterTransferFunction(
  reflections: ReflectionPath[],
  options?: {
    minFreqHz?: number;
    maxFreqHz?: number;
    numPoints?: number;
  }
): TransferFunctionResult {
  const minFreq = Math.max(5, safeFinite(options?.minFreqHz ?? 20, 20));
  const maxFreq = Math.max(minFreq * 1.5, safeFinite(options?.maxFreqHz ?? 2000, 2000));
  const numPoints = Math.max(16, Math.round(safeFinite(options?.numPoints ?? 140, 140)));

  const directPaths = reflections.filter((r) => r.order === 0);
  // Reference amplitude: RMS sum of free-field direct amplitudes so 0 dB represents direct sound
  const rawRefAmp =
    directPaths.length > 0
      ? Math.sqrt(
          directPaths.reduce((acc, p) => {
            const g = safeFinite(p.broadbandGain, 0);
            return acc + g * g;
          }, 0)
        )
      : reflections.length > 0
      ? Math.max(1e-5, safeFinite(reflections[0].broadbandGain, 1.0))
      : 1.0;
  const refAmp = Math.max(1e-5, safeFinite(rawRefAmp, 1.0));

  // Use earliest arrival time as phase reference (doesn't alter |H(f)|, keeps phase unwrapped/clean)
  const t0Sec = reflections.length > 0 ? safeFinite(reflections[0].arrivalTimeMs, 0) / 1000 : 0;
  const logMin = Math.log10(minFreq);
  const logMax = Math.log10(maxFreq);

  const points: FrequencyResponsePoint[] = [];
  let minDb = Infinity;
  let maxDb = -Infinity;
  let deepestNotchHz = minFreq;
  let deepestNotchDb = Infinity;
  let peakFreqHz = minFreq;
  let peakDb = -Infinity;

  for (let i = 0; i < numPoints; i++) {
    const frac = i / (numPoints - 1);
    const freqHz = Math.pow(10, logMin + frac * (logMax - logMin));
    const twoPiF = 2 * Math.PI * freqHz;

    let re = 0;
    let im = 0;

    for (const path of reflections) {
      const g = interpolateBandGain(path.bandGains, freqHz);
      const tau = safeFinite(path.arrivalTimeMs, 0) / 1000 - t0Sec;
      const angle = twoPiF * tau;
      re += g * Math.cos(angle);
      im -= g * Math.sin(angle);
    }

    const mag = safeFinite(Math.hypot(re, im), 0);
    const rawDb = 20 * Math.log10(Math.max(1e-6, mag) / Math.max(1e-6, refAmp));
    const magnitudeDb = Math.max(-32, Math.min(20, safeFinite(rawDb, 0)));
    const phaseRad = safeFinite(Math.atan2(im, re), 0);

    points.push({
      freqHz,
      magnitudeLinear: mag,
      magnitudeDb,
      phaseRad,
    });

    if (magnitudeDb < minDb) minDb = magnitudeDb;
    if (magnitudeDb > maxDb) maxDb = magnitudeDb;
    if (magnitudeDb < deepestNotchDb) {
      deepestNotchDb = magnitudeDb;
      deepestNotchHz = freqHz;
    }
    if (magnitudeDb > peakDb) {
      peakDb = magnitudeDb;
      peakFreqHz = freqHz;
    }
  }

  if (!Number.isFinite(minDb)) minDb = 0;
  if (!Number.isFinite(maxDb)) maxDb = 0;

  return {
    points,
    minDb,
    maxDb,
    rippleDb: Math.max(0, maxDb - minDb),
    deepestNotchHz,
    deepestNotchDb: Number.isFinite(deepestNotchDb) ? deepestNotchDb : 0,
    peakFreqHz,
    peakDb: Number.isFinite(peakDb) ? peakDb : 0,
  };
}

/** Standard IEC 60268-16 modulation frequencies (Hz) for MTF / STI calculation */
export const STI_MODULATION_FREQS = [
  0.63, 0.8, 1.0, 1.25, 1.6, 2.0, 2.5, 3.15, 4.0, 5.0, 6.3, 8.0, 10.0, 12.5,
] as const;

/** Normalized IEC 60268-16 octave-band STI importance weights across [125..4000 Hz] */
const STI_BAND_WEIGHTS: SixBandArray = [0.092, 0.128, 0.148, 0.175, 0.252, 0.205];

/** Nominal raised-voice speech octave-band SPL (dB re 20 µPa) at 1 m free-field (~68 dBA) */
const SPEECH_BAND_SPL_1M: SixBandArray = [62.9, 65.9, 65.0, 59.0, 53.0, 47.0];

/**
 * Classify a Speech Transmission Index (STI in [0, 1]) into the official IEC 60268-16 rating scale.
 */
export function classifyStiRating(sti: number): StiRating {
  const s = safeFinite(sti, 0);
  if (s >= 0.75) return 'Excellent';
  if (s >= 0.60) return 'Good';
  if (s >= 0.45) return 'Fair';
  if (s >= 0.30) return 'Poor';
  return 'Bad';
}

/**
 * M15: Compute real-time Schroeder / Houtgast Modulation Transfer Function m(F) across 6 octave bands
 * and 14 modulation frequencies (0.63 – 12.5 Hz) -> Speech Transmission Index (STI) & RASTI.
 *
 * Uses exact Houtgast-Steeneken direct+diffuse room MTF combined with ASHRAE/ANSI NC ambient noise SNR:
 *   m_room,k(F) = sqrt(γ_k^2 + (2γ_k + 1) / (1 + (2π F T_k / 13.8155)^2)) / (γ_k + 1)
 *   m_k(F) = m_room,k(F) / (1 + 10^(-SNR_k / 10))
 */
export function computeSpeechIntelligibility(params: {
  eyringRT60: SixBandArray;
  directEnergyAtListener: number;
  earlySupportEnergy?: number;
  diffuseEnergyPerBand: SixBandArray;
  noiseCriterion: NoiseCriterionId;
}): SpeechIntelligibilityResult {
  const {
    eyringRT60,
    directEnergyAtListener,
    earlySupportEnergy = 0,
    diffuseEnergyPerBand,
    noiseCriterion,
  } = params;

  const ncSpec = NOISE_CRITERIA[noiseCriterion] ?? NOISE_CRITERIA.nc25;
  const bandMti: SixBandArray = [0, 0, 0, 0, 0, 0];
  const bandSnrDb: SixBandArray = [0, 0, 0, 0, 0, 0];

  const dirE = Math.max(0, safeFinite(directEnergyAtListener, 1e-4));
  const earlyE = Math.max(0, safeFinite(earlySupportEnergy, 0));
  const usefulSpeechEnergy = Math.max(1e-4, dirE + earlyE * 0.65);
  const speechGainDb = 10 * Math.log10(usefulSpeechEnergy);

  let stiAccum = 0;

  for (let b = 0; b < 6; b++) {
    const T = Math.max(0.04, safeFinite(eyringRT60[b], 0.5));
    const revE = Math.max(1e-5, safeFinite(diffuseEnergyPerBand[b], 1e-4));
    const gamma = Math.max(0, dirE / revE);

    const speechSplDb = SPEECH_BAND_SPL_1M[b] + speechGainDb;
    const snrDb = Math.max(-40, Math.min(60, speechSplDb - ncSpec.bandSplDb[b]));
    bandSnrDb[b] = snrDb;

    const snrFactor = 1 / (1 + Math.pow(10, -snrDb / 10));
    const tauFactor = (2 * Math.PI * T) / 13.815510557964274;
    const gammaSq = gamma * gamma;
    const twoGammaPlus1 = 2 * gamma + 1;
    const invGammaPlus1 = 1 / (gamma + 1);

    let tiSum = 0;
    for (let fIdx = 0; fIdx < STI_MODULATION_FREQS.length; fIdx++) {
      const F = STI_MODULATION_FREQS[fIdx];
      const x = tauFactor * F;
      const mRoom = Math.sqrt(gammaSq + twoGammaPlus1 / (1 + x * x)) * invGammaPlus1;
      const mTotal = Math.max(1e-6, Math.min(0.999999, safeFinite(mRoom * snrFactor, 0.5)));
      const snrApp = Math.max(-15, Math.min(15, 10 * Math.log10(mTotal / (1 - mTotal))));
      tiSum += (snrApp + 15) / 30;
    }

    const mti = Math.max(0, Math.min(1, tiSum / STI_MODULATION_FREQS.length));
    bandMti[b] = mti;
    stiAccum += STI_BAND_WEIGHTS[b] * mti;
  }

  const sti = Math.max(0, Math.min(1, safeFinite(stiAccum, 0)));
  const rasti = Math.max(0, Math.min(1, safeFinite(0.45 * bandMti[2] + 0.55 * bandMti[4], 0)));
  const meanSnrDb = safeFinite((bandSnrDb[2] + bandSnrDb[3] + bandSnrDb[4]) / 3, 0);

  return {
    sti,
    rasti,
    rating: classifyStiRating(sti),
    bandMti,
    bandSnrDb,
    meanSnrDb,
    noiseCriterion: ncSpec.id,
    ambientNoiseDba: ncSpec.approxDba,
  };
}

/**
 * Run the full acoustic simulation for a RoomConfig:
 * geometry, Sabine/Eyring RT60, multi-source Image-Source reflections, stochastic rays,
 * 3D eigenmodes, Schroeder EDC, C80, D50, EDT, Schroeder frequency, Comb-Filter H(f), and M15 STI.
 */
export function simulateRoomAcoustics(
  config: RoomConfig,
  options?: {
    maxImageOrder?: number;
    stochasticRays?: number;
    includeAirAbsorption?: boolean;
  }
): AcousticSimulationResult {
  const requestedMaxOrder = options?.maxImageOrder ?? 3;
  const numRays = options?.stochasticRays ?? 84;
  const includeAir = options?.includeAirAbsorption ?? true;

  const geometry = buildRoomGeometry(config);
  const { planes, volume, totalSurfaceArea, effectiveHeight } = geometry;
  const treatments = getTreatments(config);
  const treatmentSpec = getTreatmentGeometrySpec(config);
  const noiseCriterion = getNoiseCriterion(config);
  const wallSplayDeg = getWallSplayDeg(config);
  const coupledChamber = isCoupledChamberEnabled(config);

  // Effective surface area includes both sides of an active suspended ceiling cloud
  const cloudDoubleArea = treatmentSpec.ceilingCloud.enabled
    ? 2 * treatmentSpec.ceilingCloud.singleArea
    : 0;
  const effectiveSurfaceArea = totalSurfaceArea + cloudDoubleArea;
  const meanFreePath = (4 * volume) / Math.max(1e-6, effectiveSurfaceArea);

  // Equivalent absorption area A_b, mean absorption ᾱ_b, and mean scattering s̄_b across 6 octave bands
  const equivalentAbsorption: SixBandArray = [0, 0, 0, 0, 0, 0];
  const meanAbsorption: SixBandArray = [0, 0, 0, 0, 0, 0];
  const meanScattering: SixBandArray = [0, 0, 0, 0, 0, 0];
  const sabineRT60: SixBandArray = [0, 0, 0, 0, 0, 0];
  const eyringRT60: SixBandArray = [0, 0, 0, 0, 0, 0];

  const backMat = MATERIALS[config.materials.back];
  const avgWallAlphaBand = (b: number) =>
    0.25 *
    (MATERIALS[config.materials.front].absorption[b] +
      MATERIALS[config.materials.back].absorption[b] +
      MATERIALS[config.materials.left].absorption[b] +
      MATERIALS[config.materials.right].absorption[b]);

  for (let b = 0; b < 6; b++) {
    let areaAbs = 0;
    let areaScat = 0;
    for (const p of planes) {
      const effectiveArea = p.doubleSided ? p.area * 2 : p.area;
      areaAbs += effectiveArea * MATERIALS[p.material].absorption[b];
      areaScat += effectiveArea * MATERIALS[p.material].scattering;
    }

    // M24: Non-parallel fan-shaped side walls geometrically break up lateral flutter echo
    if (wallSplayDeg > 0.1) {
      areaScat += effectiveSurfaceArea * (0.0032 * wallSplayDeg);
    }

    // M13: 4x Tri-Corner Superchunk Bass Traps (high 125-250 Hz pressure-antinode coupling + corner edge diffraction)
    if (treatmentSpec.bassTraps.enabled) {
      const trapEffAlpha = Math.min(
        1.38,
        BASS_TRAP_ABSORPTION[b] * BASS_TRAP_CORNER_COUPLING[b]
      );
      const netAlpha = Math.max(0.05, trapEffAlpha - avgWallAlphaBand(b) * 0.45);
      areaAbs += treatmentSpec.bassTraps.totalFaceArea * netAlpha;
      const trapEffScatArea = Math.max(
        treatmentSpec.bassTraps.totalFaceArea,
        effectiveSurfaceArea * 0.04
      );
      areaScat += trapEffScatArea * 0.45;
    }

    // M13: Suspended Broadband Acoustic Ceiling Cloud (double-sided absorption + perimeter edge diffraction)
    if (treatmentSpec.ceilingCloud.enabled) {
      areaAbs += cloudDoubleArea * CEILING_CLOUD_ABSORPTION[b];
      const cloudEffScatArea = Math.max(cloudDoubleArea, effectiveSurfaceArea * 0.06);
      areaScat += cloudEffScatArea * 0.62;
    }

    // M13: Schroeder QRD N=7 Back-Wall Diffuser (mild cavity absorption + strong directional room-field scattering boost)
    if (treatmentSpec.qrdDiffuser.enabled) {
      const qrdArea = treatmentSpec.qrdDiffuser.area;
      const netQrdAbs = Math.max(0.02, QRD_DIFFUSER_ABSORPTION[b] - backMat.absorption[b] * 0.3);
      areaAbs += qrdArea * netQrdAbs;
      // Rear-wall QRD intercepts axial longitudinal reflections across the listening corridor,
      // boosting effective room diffuse scattering noticeably even in large halls.
      const netScatBoost = Math.max(0.12, QRD_DIFFUSER_SCATTERING[b] - backMat.scattering * 0.55);
      const effectiveQrdScatArea = Math.max(qrdArea * 1.4, effectiveSurfaceArea * 0.18);
      areaScat += effectiveQrdScatArea * netScatBoost;
    }

    equivalentAbsorption[b] = areaAbs;
    meanAbsorption[b] = Math.min(0.99, areaAbs / Math.max(1e-6, effectiveSurfaceArea));
    meanScattering[b] = Math.min(1.0, areaScat / Math.max(1e-6, effectiveSurfaceArea));
    const m = includeAir ? AIR_ABSORPTION_M[b] : 0;
    sabineRT60[b] = computeSabineRT60(volume, areaAbs, m);
    eyringRT60[b] = computeEyringRT60(volume, effectiveSurfaceArea, meanAbsorption[b], m);
  }

  const midHighScattering =
    0.25 * (meanScattering[2] + meanScattering[3] + meanScattering[4] + meanScattering[5]);
  const sabineMid = 0.5 * (sabineRT60[2] + sabineRT60[3]);
  const eyringMid = 0.5 * (eyringRT60[2] + eyringRT60[3]);
  const schroederFreq = 2000 * Math.sqrt(eyringMid / Math.max(1, volume));

  // M12: Parabolic Whispering-Gallery Dome acoustic caustic solver
  const domeCaustic = computeDomeCaustic(config);

  // Multi-source ensemble tracing (M07): trace all active spatial sources (1..4)
  const activeSources = getActiveSources(config);
  const perSourceMaxOrder = activeSources.length >= 3 ? Math.min(2, requestedMaxOrder) : requestedMaxOrder;
  const raysPerSource = Math.max(24, Math.floor(numRays / Math.sqrt(activeSources.length)));

  const reflections: ReflectionPath[] = [];
  const stochasticBounces: StochasticBounce[] = [];
  let primaryDirectOccluded = false;

  activeSources.forEach((srcNode, idx) => {
    const traced = traceImageSourceReflections(
      config,
      geometry,
      perSourceMaxOrder,
      {
        id: srcNode.id,
        index: idx,
        position: srcNode.position,
        colorHex: srcNode.colorHex,
        gain: srcNode.gain,
      },
      idx === 0 ? domeCaustic : undefined
    );
    if (idx === 0) primaryDirectOccluded = traced.directOccluded;
    reflections.push(...traced.reflections);

    const stoch = traceStochasticRays(config, geometry, raysPerSource, 6, 2026 + idx * 97, {
      id: srcNode.id,
      position: srcNode.position,
      colorHex: srcNode.colorHex,
    });
    stochasticBounces.push(...stoch);
  });

  reflections.sort((a, b) => a.arrivalTimeMs - b.arrivalTimeMs);

  const eigenmodes = computeEigenmodes(config, effectiveHeight, 4, 28);

  const {
    edc,
    clarityC80,
    definitionD50,
    edt,
    t30,
    t30ToEdtRatio,
    coupledTailRT60,
    directToReverbDb,
  } = computeEnergyProfile(
    reflections,
    eyringRT60,
    volume,
    meanFreePath,
    effectiveSurfaceArea,
    meanAbsorption,
    coupledChamber
  );

  const transferFunction = computeCombFilterTransferFunction(reflections);

  const direct = reflections.find((r) => r.order === 0 && r.sourceIndex === 0) ?? reflections[0];
  const directBinauralCues = computeBinauralHRTFCues(
    direct ? direct.azimuthRad : 0,
    direct ? direct.elevationRad : 0
  );

  // M15: Compute Speech Intelligibility (STI / RASTI) using Schroeder/Houtgast MTF + HVAC NC curve
  const directDist = direct ? direct.totalDistance : 1;
  const directMs = direct ? direct.arrivalTimeMs : 0;
  const directEnergyAtListener = direct
    ? Math.max(1e-4, direct.broadbandGain * direct.broadbandGain)
    : 1 / Math.max(0.25, directDist * directDist);
  let earlySupportEnergy = 0;
  for (const r of reflections) {
    if (r.order >= 1 && r.arrivalTimeMs - directMs <= 50) {
      earlySupportEnergy += r.broadbandGain * r.broadbandGain;
    }
  }
  const volNorm = Math.pow(100 / Math.max(20, volume), 0.12);
  const diffuseEnergyPerBand: SixBandArray = [0, 0, 0, 0, 0, 0];
  for (let b = 0; b < 6; b++) {
    const a = Math.max(0.01, Math.min(0.98, meanAbsorption[b]));
    const roomConst = Math.max(0.5, (effectiveSurfaceArea * a) / (1 - a));
    diffuseEnergyPerBand[b] = (4 / roomConst) * volNorm;
  }

  const stiResult = computeSpeechIntelligibility({
    eyringRT60,
    directEnergyAtListener,
    earlySupportEnergy,
    diffuseEnergyPerBand,
    noiseCriterion,
  });

  // M26: Full ISO 3382-1 Concert Hall Acoustic Metrics Suite
  const iso3382 = computeIso3382Metrics({
    config,
    geometry,
    reflections,
    eyringRT60,
    meanAbsorption,
    totalSurfaceArea: effectiveSurfaceArea,
    volume,
    meanFreePath,
    edt,
    t30,
    t30ToEdtRatio,
  });

  const csd = computeCumulativeSpectralDecay({
    eyringRT60,
    eigenmodes,
    transferFunction,
    bassTrapsActive: treatments.cornerBassTraps,
  });

  return {
    geometry,
    metrics: {
      volume,
      totalSurfaceArea: effectiveSurfaceArea,
      meanFreePath,
      meanAbsorption,
      meanScattering,
      midHighScattering,
      equivalentAbsorption,
      sabineRT60,
      eyringRT60,
      sabineMid,
      eyringMid,
      clarityC80,
      definitionD50,
      edt,
      t30,
      t30ToEdtRatio,
      schroederFreq,
      directToReverbDb,
      directDistance: directDist,
      directArrivalMs: directMs,
      directOccluded: primaryDirectOccluded,
      activeSourceCount: activeSources.length,
      directBinauralCues,
      domeFocusingGainDb: domeCaustic.focusingGainDb,
      treatments,
      sti: stiResult.sti,
      rasti: stiResult.rasti,
      stiRating: stiResult.rating,
      bandMti: stiResult.bandMti,
      speechSnrDb: stiResult.meanSnrDb,
      noiseCriterion: stiResult.noiseCriterion,
      ambientNoiseDba: stiResult.ambientNoiseDba,
      wallSplayDeg,
      coupledChamber,
      coupledTailRT60,
      iso3382,
    },
    activeSources,
    reflections,
    stochasticBounces,
    eigenmodes,
    edc,
    transferFunction,
    domeCaustic,
    csd,
  };
}

/**
 * M22: Compute 3D Cumulative Spectral Decay (CSD) Waterfall Matrix across 30 Hz – 4 kHz over 0 – 600 ms.
 * Combines frequency-dependent Eyring diffuse decay, early comb-filter coloration, and resonant
 * 3D standing-wave eigenmode ridges that visibly flatten when 4x Corner Bass Traps are enabled.
 * Strictly guaranteed monotonic energy decay per frequency bin across ascending time slices.
 */
export function computeCumulativeSpectralDecay(params: {
  eyringRT60: SixBandArray;
  eigenmodes: EigenMode[];
  transferFunction: TransferFunctionResult;
  bassTrapsActive: boolean;
  numFreqs?: number;
  numTimeSlices?: number;
  maxTimeMs?: number;
}): CsdWaterfallResult {
  const numFreqs = Math.max(24, Math.min(96, params.numFreqs ?? 56));
  const numTimeSlices = Math.max(6, Math.min(20, params.numTimeSlices ?? 13));
  const maxTimeMs = Math.max(200, params.maxTimeMs ?? 600);
  const { eyringRT60, eigenmodes, transferFunction, bassTrapsActive } = params;

  const minFreq = 30;
  const maxFreq = 4000;
  const logMin = Math.log10(minFreq);
  const logMax = Math.log10(maxFreq);

  const freqsHz: number[] = [];
  for (let i = 0; i < numFreqs; i++) {
    const u = i / Math.max(1, numFreqs - 1);
    freqsHz.push(Math.pow(10, logMin + u * (logMax - logMin)));
  }

  const timesMs: number[] = [];
  for (let t = 0; t < numTimeSlices; t++) {
    timesMs.push((t / Math.max(1, numTimeSlices - 1)) * maxTimeMs);
  }

  // Helper: interpolate Eyring RT60 log-linearly across frequency [30..4000 Hz]
  const interpRt60 = (f: number): number => {
    if (f <= OCTAVE_BANDS[0]) {
      const octBelow = Math.max(0, Math.log2(OCTAVE_BANDS[0] / Math.max(20, f)));
      // Without corner bass traps, sub-125 Hz structural boundary stiffness prolongs modal decay
      const subBoost = bassTrapsActive ? 0.04 : 0.24;
      return Math.max(0.08, eyringRT60[0] * (1 + subBoost * octBelow));
    }
    if (f >= OCTAVE_BANDS[5]) {
      return Math.max(0.06, eyringRT60[5]);
    }
    for (let b = 0; b < 5; b++) {
      if (f >= OCTAVE_BANDS[b] && f <= OCTAVE_BANDS[b + 1]) {
        const u = Math.log2(f / OCTAVE_BANDS[b]);
        return Math.max(0.06, eyringRT60[b] * (1 - u) + eyringRT60[b + 1] * u);
      }
    }
    return Math.max(0.08, eyringRT60[2]);
  };

  // Sample smoothed early comb-filter transfer function coloration at t = 0
  const tfPts = transferFunction.points;
  const sampleTfLinear = (f: number): number => {
    if (tfPts.length === 0 || f > 2200) return 1.0;
    let lo = 0;
    let hi = tfPts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (tfPts[mid].freqHz <= f) lo = mid;
      else hi = mid;
    }
    const db = Math.max(-10, Math.min(8, tfPts[lo].magnitudeDb * 0.45));
    return Math.pow(10, db / 10);
  };

  // Select prominent standing-wave eigenmodes in 25–420 Hz that produce modal waterfall ridges
  const modalList = eigenmodes
    .filter((m) => m.frequency >= 25 && m.frequency <= 420)
    .slice(0, 22)
    .map((m) => {
      const baseRt = interpRt60(m.frequency);
      const typeWeight = m.type === 'axial' ? 1.55 : m.type === 'tangential' ? 0.98 : 0.56;
      const couplingFactor = 0.36 + 0.64 * m.coupling;
      // 4x Corner Bass Traps sit directly on tri-corner pressure antinodes of all 3D modes,
      // strongly damping modal Q, amplitude, and low-frequency ring time.
      const ampScale = bassTrapsActive ? 0.22 : 1.75;
      const rtMult = bassTrapsActive
        ? 0.58
        : m.type === 'axial'
        ? 1.72
        : m.type === 'tangential'
        ? 1.38
        : 1.15;
      const qWidthHz = Math.max(
        2.2,
        m.frequency * (bassTrapsActive ? 0.085 : 0.032)
      );
      return {
        freq: m.frequency,
        amp: ampScale * typeWeight * couplingFactor,
        rt60: Math.max(0.1, baseRt * rtMult),
        halfWidthSq: qWidthHz * qWidthHz,
      };
    });

  // Precompute frequency-dependent diffuse + early-comb amplitudes & modal coupling per bin
  const diffBaseE = new Float64Array(numFreqs);
  const earlyBaseE = new Float64Array(numFreqs);
  const diffRt60 = new Float64Array(numFreqs);

  for (let fi = 0; fi < numFreqs; fi++) {
    const f = freqsHz[fi];
    const rt = interpRt60(f);
    // Bass traps also absorb diffuse sub-300 Hz room energy faster
    const lowDamp = bassTrapsActive && f < 300 ? 0.72 + 0.28 * (f / 300) : 1.0;
    diffRt60[fi] = Math.max(0.08, rt * lowDamp);

    const tfEnergy = sampleTfLinear(f);
    // Split t=0 energy into fast-decaying early comb term + sustained diffuse reverberant term
    earlyBaseE[fi] = Math.max(0.05, 0.32 * tfEnergy);
    diffBaseE[fi] = Math.max(0.12, 0.68 * (0.65 + 0.35 * tfEnergy));
  }

  // Evaluate raw energy grid [timeIdx][freqIdx] as sum of strictly positive decaying exponentials
  const rawGrid: Float64Array[] = [];
  let peakE0 = 1e-9;

  for (let ti = 0; ti < numTimeSlices; ti++) {
    const tSec = timesMs[ti] / 1000;
    const earlyDecay = Math.exp(-tSec / 0.048);
    const row = new Float64Array(numFreqs);

    for (let fi = 0; fi < numFreqs; fi++) {
      const f = freqsHz[fi];
      let e =
        earlyBaseE[fi] * earlyDecay +
        diffBaseE[fi] * Math.pow(10, (-6 * tSec) / diffRt60[fi]);

      // Add lingering standing-wave modal ridges (only relevant below ~500 Hz)
      if (f <= 520) {
        for (let m = 0; m < modalList.length; m++) {
          const md = modalList[m];
          const df = f - md.freq;
          const lorentz = md.halfWidthSq / (df * df + md.halfWidthSq);
          if (lorentz > 0.015) {
            e += md.amp * lorentz * Math.pow(10, (-6 * tSec) / md.rt60);
          }
        }
      }

      row[fi] = e;
      if (ti === 0 && e > peakE0) peakE0 = e;
    }
    rawGrid.push(row);
  }

  // Convert to dB relative to 0 dB t=0 peak, clamped to [-60, 0]
  const slicesDb: number[][] = [];
  for (let ti = 0; ti < numTimeSlices; ti++) {
    const row = rawGrid[ti];
    const dbRow: number[] = new Array(numFreqs);
    for (let fi = 0; fi < numFreqs; fi++) {
      const db = 10 * Math.log10(Math.max(1e-9, row[fi]) / peakE0);
      dbRow[fi] = Math.max(-60, Math.min(0, db));
    }
    slicesDb.push(dbRow);
  }

  // Compute summary metrics: low-frequency (30–250 Hz) vs mid/high (500–4000 Hz) late tail
  let lowSum = 0;
  let lowCnt = 0;
  let midHighSum = 0;
  let midHighCnt = 0;
  for (let ti = 0; ti < numTimeSlices; ti++) {
    if (timesMs[ti] < 350) continue;
    for (let fi = 0; fi < numFreqs; fi++) {
      const f = freqsHz[fi];
      if (f <= 250) {
        lowSum += slicesDb[ti][fi];
        lowCnt++;
      } else if (f >= 500) {
        midHighSum += slicesDb[ti][fi];
        midHighCnt++;
      }
    }
  }

  // Modal ridge prominence at t ≈ 300 ms in 30–300 Hz region
  const midTimeIdx = Math.min(numTimeSlices - 1, Math.round((numTimeSlices - 1) * 0.5));
  const midSlice = slicesDb[midTimeIdx];
  let lowPeak = -60;
  let lowFloorSum = 0;
  let lowFloorCnt = 0;
  for (let fi = 0; fi < numFreqs; fi++) {
    if (freqsHz[fi] <= 300) {
      if (midSlice[fi] > lowPeak) lowPeak = midSlice[fi];
      lowFloorSum += midSlice[fi];
      lowFloorCnt++;
    }
  }
  const modalRidgeProminenceDb = Math.max(
    0,
    lowPeak - (lowFloorCnt > 0 ? lowFloorSum / lowFloorCnt : -60)
  );

  return {
    freqsHz,
    timesMs,
    slicesDb,
    lowFreqTailMeanDb: lowCnt > 0 ? lowSum / lowCnt : -60,
    midHighTailMeanDb: midHighCnt > 0 ? midHighSum / midHighCnt : -60,
    modalRidgeProminenceDb,
    bassTrapsActive,
  };
}

/**
 * M08: Stamp a single reflection path onto one ear channel using a short-FIR Binaural HRTF filter cascade:
 *  1) Fractional-sample delay from Woodworth spherical-head ITD + surface spectral coloration
 *  2) Brown & Duda (1998) 1st-order spherical-head shadow ILD shelving/low-pass filter
 *  3) Elevation-dependent KEMAR-approximated pinna concha notch biquad (~6–10 kHz)
 */
function stampBinauralHRTFImpulse(
  buf: Float32Array,
  sampleRate: number,
  timeSec: number,
  amp: number,
  surfaceSideTap: number,
  headShadowAlpha: number,
  pinnaNotchHz: number,
  pinnaNotchDepthDb: number
): void {
  const numSamples = buf.length;
  const idxFloat = timeSec * sampleRate;
  const baseIdx = Math.floor(idxFloat);
  const frac = idxFloat - baseIdx;
  const KERNEL_LEN = 28;
  if (baseIdx < 1 || baseIdx + KERNEL_LEN >= numSamples) return;

  // Stage 1: Brown-Duda spherical head-shadow 1st-order shelving filter coefficients
  // H_hs(z) = (b0 + b1 z^-1) / (1 + a1 z^-1)  [DC gain = 1.0, Nyquist gain = headShadowAlpha]
  const headRadiusM = 0.0875;
  const beta = (2 * SPEED_OF_SOUND) / (headRadiusM * sampleRate);
  const hsB0 = (headShadowAlpha + beta) / (1 + beta);
  const hsB1 = (beta - headShadowAlpha) / (1 + beta);
  const hsA1 = (beta - 1) / (1 + beta);

  // Stage 2: Elevation-dependent Pinna Concha Notch (Audio EQ Cookbook peaking notch)
  const f0 = Math.max(2000, Math.min(sampleRate * 0.44, pinnaNotchHz));
  const w0 = (2 * Math.PI * f0) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const Q = 3.8;
  const A = Math.pow(10, pinnaNotchDepthDb / 40); // < 1 for notch
  const alphaQ = sinW0 / (2 * Q);
  const a0 = 1 + alphaQ / A;
  const pnB0 = (1 + alphaQ * A) / a0;
  const pnB1 = (-2 * cosW0) / a0;
  const pnB2 = (1 - alphaQ * A) / a0;
  const pnA1 = (-2 * cosW0) / a0;
  const pnA2 = (1 - alphaQ / A) / a0;

  const centerTap = 1 - 2 * surfaceSideTap;

  // Filter states
  let hsX1 = 0;
  let hsY1 = 0;
  let pnX1 = 0;
  let pnX2 = 0;
  let pnY1 = 0;
  let pnY2 = 0;

  for (let n = 0; n < KERNEL_LEN; n++) {
    // Input fractional-delay + 3-tap surface brightness coloration impulse at n = 0, 1, 2, 3
    let x = 0;
    if (n === 0) x = surfaceSideTap * (1 - frac);
    else if (n === 1) x = centerTap * (1 - frac) + surfaceSideTap * frac;
    else if (n === 2) x = centerTap * frac + surfaceSideTap * (1 - frac);
    else if (n === 3) x = surfaceSideTap * frac;

    // Head-shadow 1st-order filter
    const yHs = hsB0 * x + hsB1 * hsX1 - hsA1 * hsY1;
    hsX1 = x;
    hsY1 = yHs;

    // Pinna elevation notch biquad
    const yPn = pnB0 * yHs + pnB1 * pnX1 + pnB2 * pnX2 - pnA1 * pnY1 - pnA2 * pnY2;
    pnX2 = pnX1;
    pnX1 = yHs;
    pnY2 = pnY1;
    pnY1 = yPn;

    buf[baseIdx - 1 + n] += amp * yPn;
  }
}

/**
 * Synthesize a high-fidelity stereo Room Impulse Response (RIR) buffer ready for Web Audio ConvolverNode.
 * Combines:
 *  - Exact early reflections with M08 Woodworth ITD, Brown-Duda head-shadow ILD low-pass filtering,
 *    and elevation-dependent KEMAR pinna notch cues (~6–10 kHz)
 *  - M13 QRD N=7 micro-diffused phase dispersion taps when rear-wall diffuser is enabled
 *  - Decorrelated 3-band frequency-dependent diffused late reverberation tail matching Eyring RT60
 *  - Peak-safe normalization so preset transitions stay balanced and never clip
 */
export function synthesizeStereoRIR(
  sim: AcousticSimulationResult,
  sampleRate = 44100,
  seed = 4242
): SyntheticRIR {
  const {
    eyringRT60,
    meanFreePath,
    meanAbsorption,
    totalSurfaceArea,
    volume,
    treatments,
    coupledChamber,
    coupledTailRT60,
  } = sim.metrics;
  const maxBandRT = Math.max(...eyringRT60, coupledChamber ? coupledTailRT60 * 0.92 : 0);
  // Cap RIR duration to keep convolution ultra-responsive (0.35s to 6.0s)
  const durationSec = Math.max(0.35, Math.min(coupledChamber ? 6.0 : 5.5, maxBandRT * 1.05));
  const numSamples = Math.max(1024, Math.floor(durationSec * sampleRate));

  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);

  // Align direct sound near t = 0 (keep a tiny 1.5ms pre-offset for fractional Woodworth ITD & crisp transients)
  const directMs = sim.reflections.length > 0 ? sim.reflections[0].arrivalTimeMs : 0;
  const baseOffsetSec = 0.0015;

  // 1. Stamp Direct Sound & Image-Source Early Reflections (with M08 Woodworth ITD, Head-Shadow ILD & Pinna Notch)
  for (const r of sim.reflections) {
    const relTimeSec = Math.max(0, (r.arrivalTimeMs - directMs) / 1000) + baseOffsetSec;
    const cues = computeBinauralHRTFCues(r.azimuthRad, r.elevationRad);

    // Exact Woodworth spherical-head ITD: positive ITD = sound on right -> left ear delayed
    const tL = relTimeSec + Math.max(0, cues.itdSec);
    const tR = relTimeSec + Math.max(0, -cues.itdSec);

    // 3-band surface coloration tilt
    const lowG = 0.5 * (r.bandGains[0] + r.bandGains[1]);
    const midG = 0.5 * (r.bandGains[2] + r.bandGains[3]);
    const highG = 0.5 * (r.bandGains[4] + r.bandGains[5]);
    const gain = r.order === 0 ? r.broadbandGain * 1.15 : r.broadbandGain * 0.95;

    const brightness = highG / Math.max(1e-4, lowG + midG + highG);
    const sideTap = Math.max(0, 0.28 * (0.45 - brightness));

    // Alternate subtle polarity on higher-order reflections to avoid unnatural comb-filter build-up
    const polarity = r.order % 2 === 0 ? 1 : -1;

    const alphaL = cues.leftHeadShadowAlpha * cues.rearHighFactor;
    const alphaR = cues.rightHeadShadowAlpha * cues.rearHighFactor;

    stampBinauralHRTFImpulse(
      left,
      sampleRate,
      tL,
      polarity * gain * cues.leftGain,
      sideTap,
      alphaL,
      cues.pinnaNotchHz,
      cues.pinnaNotchDepthDb
    );
    stampBinauralHRTFImpulse(
      right,
      sampleRate,
      tR,
      polarity * gain * cues.rightGain,
      sideTap,
      alphaR,
      cues.pinnaNotchHz,
      cues.pinnaNotchDepthDb
    );

    // M13: QRD N=7 rear-wall diffuser phase-dispersed micro-cluster taps to break up specular flutter echo
    if (treatments.qrdDiffuser && r.order >= 1 && r.surfaces.includes('back')) {
      const wellTapGain = gain * 0.22;
      for (let w = 0; w < QRD_N7_SEQUENCE.length; w++) {
        const sVal = QRD_N7_SEQUENCE[w];
        const delaySec = (sVal + 0.5) * 0.00055 + w * 0.00018;
        const tapSign = (w + sVal) % 2 === 0 ? 1 : -1;
        const stereoPan = (w - 3) / 3; // -1..+1 spread across diffuser width
        const panL = Math.sqrt(0.5 * (1 - 0.55 * stereoPan));
        const panR = Math.sqrt(0.5 * (1 + 0.55 * stereoPan));
        const idxL = Math.floor((tL + delaySec) * sampleRate);
        const idxR = Math.floor((tR + delaySec + 0.00015) * sampleRate);
        if (idxL >= 1 && idxL < numSamples - 1) left[idxL] += tapSign * wellTapGain * panL;
        if (idxR >= 1 && idxR < numSamples - 1) right[idxR] += -tapSign * wellTapGain * panR;
      }
    }
  }

  // 2. Synthesize 3-band Frequency-Dependent Decorrelated Diffuse Tail
  const rng = createSeededRng(seed);
  const lowRT = Math.max(0.08, 0.5 * (eyringRT60[0] + eyringRT60[1]));
  const midRT = Math.max(0.08, 0.5 * (eyringRT60[2] + eyringRT60[3]));
  const highRT = Math.max(0.06, 0.5 * (eyringRT60[4] + eyringRT60[5]));

  // Mixing time onset (QRD diffuser accelerates early-to-diffuse soundfield mixing)
  const scatterOnsetScale = treatments.qrdDiffuser ? 0.78 : 1.0;
  const onsetSec = Math.max(
    0.01,
    Math.min(0.085, (1.8 * scatterOnsetScale * meanFreePath) / SPEED_OF_SOUND)
  );
  const decayLow = 6.907755278982137 / lowRT; // ln(1000) / RT60 -> -60dB amplitude at RT60
  const decayMid = 6.907755278982137 / midRT;
  const decayHigh = 6.907755278982137 / highRT;

  // M24: Coupled stone chamber secondary decay rates & amplitude scaling
  const coupledRT = coupledChamber ? Math.max(2.2, coupledTailRT60 || midRT * 3.0) : 0;
  const coupledDecayMid = coupledChamber ? 6.907755278982137 / coupledRT : 0;
  const coupledDecayLow = coupledChamber ? 6.907755278982137 / (coupledRT * 1.08) : 0;
  const coupledDecayHigh = coupledChamber ? 6.907755278982137 / (coupledRT * 0.82) : 0;

  // Calibrate diffuse tail energy physically relative to direct sound (sample-rate invariant!)
  // Total diffuse energy / direct energy ≈ (4 / R) / (1 / d^2) = 4 * d^2 / R
  const avgAlpha = Math.max(
    0.012,
    Math.min(0.96, (meanAbsorption[2] + meanAbsorption[3]) * 0.5)
  );
  const roomConstant = (totalSurfaceArea * avgAlpha) / (1 - avgAlpha);
  const directDist = Math.max(0.5, sim.metrics.directDistance);
  const directRef = sim.reflections.length > 0 ? sim.reflections[0].broadbandGain : 0.25;
  const physicalDiffuseRatio = Math.min(
    18.0,
    Math.max(0.03, (4 * directDist * directDist) / Math.max(0.5, roomConstant))
  );
  // Sum of squared noise samples under exp(-2 * decayMid * t) is varNoise * sampleRate * midRT / 13.8155
  const noiseVar = 0.33;
  const effectiveTailSamples = Math.max(1, (noiseVar * sampleRate * midRT) / 13.815510557964274);
  const diffuseBaseAmp =
    Math.sqrt((directRef * directRef * physicalDiffuseRatio) / effectiveTailSamples) *
    Math.pow(120 / Math.max(25, volume), 0.06);

  const coupledEffSamples = coupledChamber
    ? Math.max(1, (noiseVar * sampleRate * coupledRT) / 13.815510557964274)
    : 1;
  const coupledBaseAmp = coupledChamber
    ? Math.sqrt((directRef * directRef * Math.max(0.18, physicalDiffuseRatio) * 0.14) / coupledEffSamples)
    : 0;

  // One-pole crossover coefficients at ~320 Hz and ~1800 Hz
  const aLow = Math.exp((-2 * Math.PI * 320) / sampleRate);
  const aHigh = Math.exp((-2 * Math.PI * 1800) / sampleRate);

  let lpL1 = 0;
  let lpL2 = 0;
  let lpR1 = 0;
  let lpR2 = 0;

  // Tail end fade-out (last 30 ms) to guarantee zero click
  const fadeOutSamples = Math.min(Math.floor(0.03 * sampleRate), Math.floor(numSamples * 0.15));
  const fadeStart = numSamples - fadeOutSamples;

  for (let i = 0; i < numSamples; i++) {
    const tSec = i / sampleRate;
    const ramp = tSec < onsetSec ? (tSec / onsetSec) ** 2 : 1.0;

    // Independent L/R triangular-gaussian noise for lush stereo decorrelation
    const nL = (rng() + rng() + rng() - 1.5) * 1.15;
    const nR = (rng() + rng() + rng() - 1.5) * 1.15;

    // Split white noise into Low (<320Hz), Mid (320-1800Hz), High (>1800Hz)
    lpL1 = (1 - aLow) * nL + aLow * lpL1;
    lpL2 = (1 - aHigh) * nL + aHigh * lpL2;
    const lowL = lpL1;
    const midL = lpL2 - lpL1;
    const highL = nL - lpL2;

    lpR1 = (1 - aLow) * nR + aLow * lpR1;
    lpR2 = (1 - aHigh) * nR + aHigh * lpR2;
    const lowR = lpR1;
    const midR = lpR2 - lpR1;
    const highR = nR - lpR2;

    const envLow = Math.exp(-decayLow * tSec);
    const envMid = Math.exp(-decayMid * tSec);
    const envHigh = Math.exp(-decayHigh * tSec);

    const tailFade = i >= fadeStart ? (numSamples - 1 - i) / Math.max(1, fadeOutSamples) : 1.0;
    const g = diffuseBaseAmp * ramp * tailFade;

    let addL = g * (lowL * envLow * 1.15 + midL * envMid + highL * envHigh * 0.9);
    let addR = g * (lowR * envLow * 1.15 + midR * envMid + highR * envHigh * 0.9);

    if (coupledChamber) {
      const cBuildup = 1 - Math.exp(-tSec / 0.045);
      const gc = coupledBaseAmp * cBuildup * tailFade;
      const cLow = Math.exp(-coupledDecayLow * tSec);
      const cMid = Math.exp(-coupledDecayMid * tSec);
      const cHigh = Math.exp(-coupledDecayHigh * tSec);
      addL += gc * (lowL * cLow * 1.18 + midL * cMid + highL * cHigh * 0.76);
      addR += gc * (lowR * cLow * 1.18 + midR * cMid + highR * cHigh * 0.76);
    }

    left[i] += addL;
    right[i] += addR;
  }

  // 3. Sanitize any non-finite samples & peak-normalize to 0.85 (safe non-clipping headroom even under 4-source superposition)
  let peak = 0;
  for (let i = 0; i < numSamples; i++) {
    if (!Number.isFinite(left[i])) left[i] = 0;
    if (!Number.isFinite(right[i])) right[i] = 0;
    const al = Math.abs(left[i]);
    const ar = Math.abs(right[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }

  const targetScale = peak > 1e-6 ? 0.85 / peak : 1.0;

  let finalPeak = 0;
  for (let i = 0; i < numSamples; i++) {
    left[i] = Math.max(-0.98, Math.min(0.98, left[i] * targetScale));
    right[i] = Math.max(-0.98, Math.min(0.98, right[i] * targetScale));
    const m = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (m > finalPeak) finalPeak = m;
  }

  return {
    sampleRate,
    durationSec,
    left,
    right,
    peakAmplitude: finalPeak,
  };
}

/**
 * M16: Compute a fast 2D Audience Floor-Plane Acoustic Heatmap sweeping listener positions across
 * the room floor for Clarity (C80), ISO 3382 Strength (G), or Sub-Schroeder Modal Bass Pressure.
 */
export function computeFloorAcousticHeatmap(
  config: RoomConfig,
  sim: AcousticSimulationResult,
  metric: FloorHeatmapMetric,
  nx = 22,
  nz = 26
): FloorHeatmapGrid {
  const W = config.width;
  const L = config.length;
  const H = sim.geometry.effectiveHeight;
  const listenerY = Math.max(0.6, Math.min(config.height - 0.5, config.listener.y));
  const values = new Float32Array(nx * nz);

  const activeSources = sim.activeSources;
  const bafflePlane = sim.geometry.planes.find((p) => p.surfaceId === 'baffle') ?? null;

  // Room constant R and late reverberant energy density (4 / R)
  const midAlpha = Math.max(
    0.012,
    Math.min(0.96, 0.5 * (sim.metrics.meanAbsorption[2] + sim.metrics.meanAbsorption[3]))
  );
  const roomConstant = Math.max(0.5, (sim.metrics.totalSurfaceArea * midAlpha) / (1 - midAlpha));
  const midRT = Math.max(0.08, sim.metrics.eyringMid);
  const volNorm = Math.pow(100 / Math.max(20, sim.metrics.volume), 0.1);
  const totalDiffuseEnergy = (4 / roomConstant) * volNorm;

  // Fraction of diffuse exponential decay arriving before vs after 80 ms
  const fracLate80 = Math.exp((-13.815510557964274 * 0.08) / midRT);
  const fracEarly80 = 1 - fracLate80;

  // Precompute 1st-order mirror images of active sources across the 6 primary shoebox planes for rapid early-energy sweep
  const wallMirrorDefs: Array<{
    planePos: Vec3;
    normal: Vec3;
    reflEnergy: number;
  }> = [
    {
      planePos: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 1, z: 0 },
      reflEnergy: 1 - 0.5 * (MATERIALS[config.materials.floor].absorption[2] + MATERIALS[config.materials.floor].absorption[3]),
    },
    {
      planePos: { x: 0, y: H, z: 0 },
      normal: { x: 0, y: -1, z: 0 },
      reflEnergy: 1 - 0.5 * (MATERIALS[config.materials.ceiling].absorption[2] + MATERIALS[config.materials.ceiling].absorption[3]),
    },
    {
      planePos: { x: 0, y: 0, z: -L * 0.5 },
      normal: { x: 0, y: 0, z: 1 },
      reflEnergy: 1 - 0.5 * (MATERIALS[config.materials.front].absorption[2] + MATERIALS[config.materials.front].absorption[3]),
    },
    {
      planePos: { x: 0, y: 0, z: L * 0.5 },
      normal: { x: 0, y: 0, z: -1 },
      reflEnergy: 1 - 0.5 * (MATERIALS[config.materials.back].absorption[2] + MATERIALS[config.materials.back].absorption[3]),
    },
    {
      planePos: { x: -W * 0.5, y: 0, z: 0 },
      normal: { x: 1, y: 0, z: 0 },
      reflEnergy: 1 - 0.5 * (MATERIALS[config.materials.left].absorption[2] + MATERIALS[config.materials.left].absorption[3]),
    },
    {
      planePos: { x: W * 0.5, y: 0, z: 0 },
      normal: { x: -1, y: 0, z: 0 },
      reflEnergy: 1 - 0.5 * (MATERIALS[config.materials.right].absorption[2] + MATERIALS[config.materials.right].absorption[3]),
    },
  ];

  // Precompute mirror image positions per active source
  const sourceMirrors = activeSources.map((src) => ({
    src,
    gainSq: src.gain * src.gain,
    mirrors: wallMirrorDefs.map((w) => ({
      pos: mirrorPointAcrossPlane(src.position, w.planePos, w.normal),
      reflEnergy: w.reflEnergy,
    })),
  }));

  const totalSourcePower = Math.max(
    0.1,
    sourceMirrors.reduce((acc, s) => acc + s.gainSq, 0)
  );
  // ISO 3382 Strength G reference: free-field energy at 10 m (1 / 10^2 = 0.01 per unit source power)
  const refEnergy10m = 0.01 * totalSourcePower;

  // Precompute sub-Schroeder modal weights for 'modalBass'
  const modalSubset = sim.eigenmodes.slice(0, 12);
  const bassTrapDamp = sim.metrics.treatments.cornerBassTraps ? 0.58 : 1.0;

  // Dome caustic hot-spot parameters
  const domeActive = sim.domeCaustic.active;
  const domeFocus = sim.domeCaustic.focalPoint;
  const domeSigma = Math.max(1.2, Math.min(W, L) * 0.22);
  const domeConc = domeActive
    ? Math.max(0.15, Math.min(1.0, 1.35 / Math.max(0.42, sim.domeCaustic.causticSpreadM)))
    : 0;
  const ceilReflEnergy =
    1 - 0.5 * (MATERIALS[config.materials.ceiling].absorption[2] + MATERIALS[config.materials.ceiling].absorption[3]);

  const marginX = Math.min(0.35, W * 0.04);
  const marginZ = Math.min(0.35, L * 0.04);
  const spanX = Math.max(0.2, W - 2 * marginX);
  const spanZ = Math.max(0.2, L - 2 * marginZ);

  let minVal = Infinity;
  let maxVal = -Infinity;

  if (metric === 'modalBass') {
    // Evaluate raw standing-wave modal pressure energy across grid, then express in dB relative to floor mean
    const rawEnergy = new Float64Array(nx * nz);
    let meanEnergy = 0;

    for (let iz = 0; iz < nz; iz++) {
      const z = -L * 0.5 + marginZ + (iz / Math.max(1, nz - 1)) * spanZ;
      const localMaxX = Math.max(0.2, getHalfWidthAtZ(config, z) - marginX);
      for (let ix = 0; ix < nx; ix++) {
        const rawX = -W * 0.5 + marginX + (ix / Math.max(1, nx - 1)) * spanX;
        const x = Math.max(-localMaxX, Math.min(localMaxX, rawX));
        let energySum = 0;

        for (let mIdx = 0; mIdx < modalSubset.length; mIdx++) {
          const mode = modalSubset[mIdx];
          const psiLst = evaluateEigenmodePressure(mode, W, H, L, x, listenerY, z);
          // Weight lower modes more strongly and couple by primary source modal excitation
          const freqWeight = 1 / (1 + mIdx * 0.22);
          const srcCoupling = 0.35 + 0.65 * Math.abs(mode.sourcePressure);
          const dampedAmp = psiLst * srcCoupling * (mode.type === 'axial' ? 1.15 : 0.85);
          energySum += freqWeight * dampedAmp * dampedAmp;
        }

        // Corner bass traps noticeably tame corner/boundary pressure build-up
        const cornerFactor =
          Math.pow(Math.abs(x) / Math.max(0.5, localMaxX), 2) * Math.pow(Math.abs(z) / (L * 0.5), 2);
        const cornerAtten = 1 - (1 - bassTrapDamp) * (0.35 + 0.65 * cornerFactor);
        const finalE = Math.max(1e-4, energySum * cornerAtten);
        rawEnergy[iz * nx + ix] = finalE;
        meanEnergy += finalE;
      }
    }

    meanEnergy /= Math.max(1, nx * nz);
    for (let i = 0; i < values.length; i++) {
      const db = Math.max(-16, Math.min(12, 10 * Math.log10(rawEnergy[i] / Math.max(1e-6, meanEnergy))));
      values[i] = db;
      if (db < minVal) minVal = db;
      if (db > maxVal) maxVal = db;
    }
  } else {
    // Precompute per-band diffuse energy once for M15 STI spatial sweep
    const ncId = getNoiseCriterion(config);
    const stiVolNorm = Math.pow(100 / Math.max(20, sim.metrics.volume), 0.12);
    const diffuseEnergyPerBand: SixBandArray = [0, 0, 0, 0, 0, 0];
    if (metric === 'sti') {
      for (let b = 0; b < 6; b++) {
        const a = Math.max(0.01, Math.min(0.98, sim.metrics.meanAbsorption[b]));
        const rc = Math.max(0.5, (sim.metrics.totalSurfaceArea * a) / (1 - a));
        diffuseEnergyPerBand[b] = (4 / rc) * stiVolNorm;
      }
    }

    for (let iz = 0; iz < nz; iz++) {
      const z = -L * 0.5 + marginZ + (iz / Math.max(1, nz - 1)) * spanZ;
      const localMaxX = Math.max(0.2, getHalfWidthAtZ(config, z) - marginX);
      for (let ix = 0; ix < nx; ix++) {
        const rawX = -W * 0.5 + marginX + (ix / Math.max(1, nx - 1)) * spanX;
        const x = Math.max(-localMaxX, Math.min(localMaxX, rawX));
        const pt: Vec3 = { x, y: listenerY, z };

        let directEnergy = 0;
        let earlyReflEnergy = 0;
        let early50Energy = 0;
        let earliestDirectDist = Infinity;

        for (const sm of sourceMirrors) {
          const d = Math.max(0.45, distance(sm.src.position, pt));
          if (d < earliestDirectDist) earliestDirectDist = d;

          // Check baffle occlusion shadow along direct path
          let shadowScale = 1.0;
          if (bafflePlane && isSegmentOccluded(sm.src.position, pt, [bafflePlane])) {
            shadowScale = 0.16; // ~-8 dB diffraction shadow behind baffle
          }
          directEnergy += (sm.gainSq * shadowScale) / (d * d);

          // Fast 1st-order boundary reflections arriving within 80 ms (and 50 ms for speech STI)
          for (const mir of sm.mirrors) {
            const dm = Math.max(0.6, distance(mir.pos, pt));
            const deltaMs = ((dm - d) / SPEED_OF_SOUND) * 1000;
            if (deltaMs <= 80) {
              const e = (sm.gainSq * mir.reflEnergy) / (dm * dm);
              earlyReflEnergy += e;
              if (deltaMs <= 50) early50Energy += e;
            }
          }
        }

        // M12: Parabolic dome acoustic caustic hot-spot energy boost on floor plane
        if (domeActive) {
          const dFoc = Math.hypot(x - domeFocus.x, z - domeFocus.z);
          const prox = Math.exp(-0.5 * (dFoc / domeSigma) ** 2);
          const focusGain = 1 + 2.25 * domeConc * prox * Math.sqrt(ceilReflEnergy);
          if (focusGain > 1.02) {
            const domeDist = Math.max(2.0, H * 1.4);
            const boostE = ((focusGain * focusGain - 1) * ceilReflEnergy) / (domeDist * domeDist);
            earlyReflEnergy += boostE;
            early50Energy += boostE * 0.5;
          }
        }

        let val: number;
        if (metric === 'c80') {
          const earlyTotal = directEnergy + earlyReflEnergy + totalDiffuseEnergy * fracEarly80 * 0.55;
          const lateTotal = Math.max(1e-7, totalDiffuseEnergy * fracLate80);
          val = Math.max(-12, Math.min(24, 10 * Math.log10(Math.max(1e-7, earlyTotal) / lateTotal)));
        } else if (metric === 'sti') {
          // M15: Local Schroeder/Houtgast MTF Speech Transmission Index [0, 1]
          const localSti = computeSpeechIntelligibility({
            eyringRT60: sim.metrics.eyringRT60,
            directEnergyAtListener: directEnergy,
            earlySupportEnergy: early50Energy,
            diffuseEnergyPerBand,
            noiseCriterion: ncId,
          });
          val = localSti.sti;
        } else {
          // ISO 3382 Acoustic Strength G (dB relative to free-field direct sound at 10 m)
          const totalField = directEnergy + earlyReflEnergy * 0.75 + totalDiffuseEnergy;
          val = Math.max(-6, Math.min(30, 10 * Math.log10(Math.max(1e-7, totalField) / refEnergy10m)));
        }

        values[iz * nx + ix] = val;
        if (val < minVal) minVal = val;
        if (val > maxVal) maxVal = val;
      }
    }
  }

  const label =
    metric === 'c80'
      ? 'Clarity C80'
      : metric === 'strengthG'
      ? 'Strength G'
      : metric === 'sti'
      ? 'Speech STI'
      : 'Modal Bass SPL';

  return {
    metric,
    nx,
    nz,
    width: W,
    length: L,
    listenerY,
    values,
    minVal: Number.isFinite(minVal) ? minVal : 0,
    maxVal: Number.isFinite(maxVal) ? maxVal : 1,
    unit: metric === 'sti' ? 'STI' : 'dB',
    label,
  };
}

/** M27: Stereo Phase Correlation & Lissajous Goniometer Metrics */
export interface StereoCorrelationMetrics {
  /** Zero-lag stereo phase correlation r in [-1, +1] (+1 mono, 0 decorrelated/wide, -1 inverted) */
  correlation: number;
  /** L/R energy balance in [-1, +1] (-1 full left, 0 centered, +1 full right) */
  balance: number;
  /** Side-to-total energy ratio S / (M + S) in [0, 1] illustrating spatial width */
  stereoWidth: number;
  /** Left channel RMS amplitude >= 0 */
  rmsL: number;
  /** Right channel RMS amplitude >= 0 */
  rmsR: number;
  /** Peak absolute amplitude across L & R */
  peak: number;
}

/**
 * M27: Compute exact, NaN-safe stereo correlation r in [-1, 1], L/R balance, and M/S stereo width
 * for either live Web Audio L/R analyser buffers or a synthesized stereo RIR.
 */
export function computeStereoCorrelation(
  left: Float32Array,
  right: Float32Array,
  maxSamples?: number
): StereoCorrelationMetrics {
  const n = Math.min(left.length, right.length, maxSamples ?? Math.min(left.length, right.length));
  if (n <= 0) {
    return { correlation: 0, balance: 0, stereoWidth: 0, rmsL: 0, rmsR: 0, peak: 0 };
  }

  let sumLL = 0;
  let sumRR = 0;
  let sumLR = 0;
  let sumMidSq = 0;
  let sumSideSq = 0;
  let peak = 0;

  for (let i = 0; i < n; i++) {
    const l = Number.isFinite(left[i]) ? left[i] : 0;
    const r = Number.isFinite(right[i]) ? right[i] : 0;
    sumLL += l * l;
    sumRR += r * r;
    sumLR += l * r;
    const m = (l + r) * Math.SQRT1_2;
    const s = (l - r) * Math.SQRT1_2;
    sumMidSq += m * m;
    sumSideSq += s * s;
    const absMax = Math.max(Math.abs(l), Math.abs(r));
    if (absMax > peak) peak = absMax;
  }

  const rmsL = Math.sqrt(sumLL / n);
  const rmsR = Math.sqrt(sumRR / n);
  const denom = Math.sqrt(sumLL * sumRR);
  const correlation =
    denom > 1e-12 ? Math.max(-1, Math.min(1, safeFinite(sumLR / denom, 0))) : 0;
  const rmsSum = rmsL + rmsR;
  const balance =
    rmsSum > 1e-12 ? Math.max(-1, Math.min(1, safeFinite((rmsR - rmsL) / rmsSum, 0))) : 0;
  const msTotal = sumMidSq + sumSideSq;
  const stereoWidth =
    msTotal > 1e-12 ? Math.max(0, Math.min(1, safeFinite(sumSideSq / msTotal, 0))) : 0;

  return {
    correlation,
    balance,
    stereoWidth,
    rmsL,
    rmsR,
    peak,
  };
}

/** M28: Spatial Mix Channel Parameters for each of the 4 Quartet Stage Voices */
export interface QuartetVoiceSpatial {
  voiceIndex: number;
  instrumentName: string;
  sourceId: string;
  colorHex: string;
  enabled: boolean;
  /** Stereo pan in [-0.95, +0.95] derived from 3D azimuth relative to Listener Head Yaw */
  pan: number;
  /** Distance- and headroom-scaled linear gain in [0, 0.85] */
  gain: number;
  /** Direct distance to listener in meters */
  distanceM: number;
  /** Listener-relative azimuth in radians */
  azimuthRad: number;
}

const QUARTET_INSTRUMENT_NAMES = [
  'Lead Harp',
  'Violin I',
  'Warm Cello',
  'Balcony Chime',
] as const;

/**
 * M28: Compute real-time 3D spatial stereo panning, distance gain, and active status
 * for the 4 simultaneous Quartet instruments based on current 3D stage positions & listener yaw.
 */
export function computeQuartetChannelPans(
  config: RoomConfig,
  sim: AcousticSimulationResult
): QuartetVoiceSpatial[] {
  const lst = clampPointInsideRoom(config, config.listener, 0.25);
  const rawSources = config.sources && config.sources.length > 0 ? config.sources : sim.activeSources;
  const result: QuartetVoiceSpatial[] = [];

  for (let i = 0; i < 4; i++) {
    const srcNode = rawSources[i];
    const palette = SOURCE_PALETTE[i] ?? SOURCE_PALETTE[0];
    if (!srcNode) {
      result.push({
        voiceIndex: i,
        instrumentName: QUARTET_INSTRUMENT_NAMES[i],
        sourceId: `src-${i}`,
        colorHex: palette.colorHex,
        enabled: false,
        pan: (i - 1.5) * 0.45,
        gain: 0,
        distanceM: 5.0,
        azimuthRad: 0,
      });
      continue;
    }

    const pos = clampPointInsideRoom(config, srcNode.position, 0.25);
    const dist = Math.max(0.5, distance(pos, lst));
    const arrivalDir = normalize(sub(pos, lst));
    const angles = computeArrivalAngles(arrivalDir, config.listenerYawDeg);
    // Smooth sin(azimuth) * cos(elevation) stereo stage panning with realistic width
    const sinAz = Math.sin(angles.azimuthRad) * Math.cos(angles.elevationRad);
    const pan = Math.max(-0.92, Math.min(0.92, safeFinite(sinAz * 1.15, 0)));
    // Gentle distance law with safe headroom (sum of 4 voices never clips)
    const distScale = Math.max(0.32, Math.min(1.0, 4.2 / Math.max(2.2, dist)));
    const gain = srcNode.enabled
      ? Math.max(0.08, Math.min(0.75, safeFinite(srcNode.gain, 0.85) * distScale * 0.65))
      : 0;

    result.push({
      voiceIndex: i,
      instrumentName: QUARTET_INSTRUMENT_NAMES[i],
      sourceId: srcNode.id,
      colorHex: srcNode.colorHex || palette.colorHex,
      enabled: srcNode.enabled,
      pan,
      gain,
      distanceM: dist,
      azimuthRad: angles.azimuthRad,
    });
  }

  return result;
}

export { OCTAVE_BANDS };
