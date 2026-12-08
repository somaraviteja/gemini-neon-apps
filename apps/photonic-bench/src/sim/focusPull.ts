/**
 * Photonic Bench — Cinema Focus-Pull Rack Animator & Focus Breathing Analyzer (M22)
 *
 * Models real Gaussian conjugate image-plane shift (1/s_i = 1/f - 1/s_o),
 * cinema focus breathing (ΔFOV%), front-anamorphic close-focus oval bokeh squeeze
 * ("anamorphic mumps"), and off-axis cat's-eye mechanical barrel vignetting across
 * a smooth diopter-linear cinema follow-focus rack from Near (0.8 m) to Infinity (∞).
 */

import { OpticalMetrics, OpticalSystem } from './optics';

export const FOCUS_NEAR_M = 0.8;
export const FOCUS_INF_NORM = 0.995;

export interface FocusPullState {
  /** Whether Focus Pull rack-focus control is active */
  enabled: boolean;
  /** Whether continuous smooth rack animation (Near 0.8 m <-> Infinity) is running */
  animating: boolean;
  /** Diopter-linear focus ring position [0 = Near 0.8 m .. 1 = Infinity] */
  focusNorm: number;
  /** Animation oscillation phase in radians */
  phaseRad: number;
}

export interface FocusPullAnalysis {
  /** True when the optical system has a valid focusing focal length */
  valid: boolean;
  /** Clamped focus ring norm [0..1] */
  focusNorm: number;
  /** Object distance in meters (Infinity when focusNorm >= 0.995) */
  objectDistanceM: number;
  /** Formatted distance label ("0.80 m", "1.60 m", "∞") */
  distanceLabel: string;
  /** Exact Gaussian conjugate image-plane shift Δz = f^2 / (s_o - f) in mm */
  imageShiftMm: number;
  /** Target sensor axial position = focalPlaneZ + imageShiftMm (mm) */
  targetSensorZ: number;
  /** Paraxial transverse magnification m = f / (s_o - f) */
  magnification: number;
  /** Nominal vertical/diagonal field of view at infinity (degrees) */
  fovInfDeg: number;
  /** Effective field of view at current object distance (degrees) */
  fovCurrentDeg: number;
  /** Live Focus Breathing ΔFOV% = (FOV_curr - FOV_inf) / FOV_inf * 100 (negative = tighter FOV) */
  breathingPct: number;
  /** Multiplicative sensor zoom factor representing focus breathing (>= 1 when tighter) */
  fovScale: number;
  /** Vertical-to-horizontal oval bokeh squeeze ratio (1.0 spherical, ~1.78..2.00 anamorphic) */
  bokehSqueezeRatio: number;
  /** True when system contains cylindrical/toric anamorphic surfaces */
  isAnamorphic: boolean;
  /** Off-axis cat's-eye mechanical vignetting strength [0..1] */
  catsEyeVignetting: number;
  /** Normalized focal plane depth [0 = foreground focused, 1 = infinity focused] for sensor rack preview */
  rackDepthNorm: number;
}

export function createDefaultFocusPullState(): FocusPullState {
  return {
    enabled: false,
    animating: false,
    focusNorm: 1.0, // Infinity by default
    phaseRad: 0,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Converts a diopter-linear cinema follow-focus ring position u in [0, 1]
 * into physical object distance in meters (0.8 m at u=0, Infinity at u>=0.995).
 */
export function focusNormToDistanceM(focusNorm: number): number {
  const u = clamp(focusNorm, 0, 1);
  if (u >= FOCUS_INF_NORM) return Infinity;
  const maxDiopters = 1 / FOCUS_NEAR_M; // 1.25 D at 0.8 m
  const diopters = (1 - u) * maxDiopters;
  return diopters > 1e-6 ? 1 / diopters : Infinity;
}

/**
 * Inverse mapping from object distance in meters back to diopter-linear focusNorm [0..1].
 */
export function distanceMToFocusNorm(distanceM: number): number {
  if (!Number.isFinite(distanceM) || distanceM >= 200) return 1.0;
  const d = Math.max(FOCUS_NEAR_M, distanceM);
  const maxDiopters = 1 / FOCUS_NEAR_M;
  return clamp(1 - (1 / d) / maxDiopters, 0, 1);
}

/**
 * Formats object distance cleanly for cinema follow-focus HUD displays.
 */
export function formatFocusDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM >= 80) return '∞';
  if (distanceM < 2.0) return `${distanceM.toFixed(2)} m`;
  if (distanceM < 10.0) return `${distanceM.toFixed(1)} m`;
  return `${Math.round(distanceM)} m`;
}

/**
 * Evaluates Gaussian conjugate image shift, focus breathing ΔFOV%, anamorphic bokeh squeeze,
 * and cat's-eye mechanical vignetting for the active optical system at `focusNorm`.
 */
export function analyzeFocusPull(
  system: OpticalSystem,
  metrics: OpticalMetrics,
  focusNorm: number
): FocusPullAnalysis {
  const u = clamp(focusNorm, 0, 1);
  const objectDistanceM = focusNormToDistanceM(u);
  const distanceLabel = formatFocusDistance(objectDistanceM);

  const isAnamorphic = system.elements.some(
    (e) =>
      e.kind === 'lens' &&
      ((e.front.radiusX !== undefined && Math.abs(e.front.radiusX - e.front.radiusY) > 0.5) ||
        (e.back.radiusX !== undefined && Math.abs(e.back.radiusX - e.back.radiusY) > 0.5))
  );

  const efl = Math.abs(metrics.eflMm);
  const valid =
    Number.isFinite(metrics.eflMm) &&
    Number.isFinite(metrics.focalPlaneZ) &&
    efl > 5 &&
    efl < 600 &&
    system.elements.some((e) => e.kind !== 'prism');

  if (!valid) {
    return {
      valid: false,
      focusNorm: u,
      objectDistanceM,
      distanceLabel,
      imageShiftMm: 0,
      targetSensorZ: system.sensorZ,
      magnification: 0,
      fovInfDeg: 0,
      fovCurrentDeg: 0,
      breathingPct: 0,
      fovScale: 1.0,
      bokehSqueezeRatio: isAnamorphic ? 2.0 : 1.0,
      isAnamorphic,
      catsEyeVignetting: 0,
      rackDepthNorm: u,
    };
  }

  // Exact Gaussian conjugate equation: 1/s_i = 1/f - 1/s_o -> Δz = s_i - f = f^2 / (s_o - f)
  const sObjMm = Number.isFinite(objectDistanceM) ? objectDistanceM * 1000 : Infinity;
  let imageShiftMm = 0;
  let magnification = 0;
  if (Number.isFinite(sObjMm) && sObjMm > efl * 1.05) {
    magnification = efl / (sObjMm - efl);
    imageShiftMm = efl * magnification; // = f^2 / (s_o - f)
  }

  // Compute physical optical barrel track length (front-most to rear-most surface)
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const el of system.elements) {
    if (el.kind === 'lens' || el.kind === 'doe') {
      if (el.z < minZ) minZ = el.z;
      if (el.z + el.thickness > maxZ) maxZ = el.z + el.thickness;
    } else if (el.kind === 'grin') {
      if (el.z < minZ) minZ = el.z;
      if (el.z + el.length > maxZ) maxZ = el.z + el.length;
    }
  }
  const barrelLengthMm = Number.isFinite(minZ) && Number.isFinite(maxZ) ? Math.max(4, maxZ - minZ) : 20;

  // Sensor half-height (standard full-frame vertical/diagonal reference)
  const sensorH = Math.max(8, system.sensorHalfHeight * 0.75); // ~18 mm half-diagonal / vertical reference
  const fovInfRad = 2 * Math.atan(sensorH / efl);

  // Unit-focus effective focal length extension s_i = f * (1 + m) modulated mildly by telephoto/retrofocus asymmetry
  const pupilFactor = clamp(1.0 + (barrelLengthMm / Math.max(25, efl) - 0.5) * 0.12, 0.85, 1.28);
  const effFocalCurrent = efl * (1 + magnification * pupilFactor);
  const fovCurrRad = 2 * Math.atan(sensorH / effFocalCurrent);

  const fovInfDeg = (fovInfRad * 180) / Math.PI;
  const fovCurrentDeg = (fovCurrRad * 180) / Math.PI;
  const breathingPct = fovInfDeg > 1e-6 ? ((fovCurrentDeg - fovInfDeg) / fovInfDeg) * 100 : 0;
  const fovScale = fovCurrRad > 1e-6 ? Math.tan(fovInfRad * 0.5) / Math.tan(fovCurrRad * 0.5) : 1.0;

  // Anamorphic bokeh squeeze ratio: 2.00x at infinity gently drops toward ~1.78x at 0.8m ("anamorphic mumps")
  const baseSqueeze = isAnamorphic ? Math.max(1.65, Math.min(2.15, metrics.psf.anamorphicRatio > 1.25 ? metrics.psf.anamorphicRatio * 1.15 : 2.0)) : 1.0;
  const bokehSqueezeRatio = isAnamorphic
    ? Number((baseSqueeze * (1 - 0.11 * (1 - u))).toFixed(3))
    : 1.0;

  // Cat's-eye mechanical vignetting: increases with wider aperture (lower f/#), longer barrel, and close-focus extension
  const apertureFactor = clamp(2.6 / Math.max(1.0, metrics.fNumber), 0.12, 1.0);
  const barrelFactor = clamp(barrelLengthMm / 48, 0.25, 1.0);
  const extensionBoost = 1 + Math.min(0.45, magnification * 2.5);
  const catsEyeVignetting = clamp(apertureFactor * barrelFactor * extensionBoost * 0.78, 0.08, 0.94);

  const targetSensorZ = clamp(metrics.focalPlaneZ + imageShiftMm, 15, 115);

  return {
    valid: true,
    focusNorm: u,
    objectDistanceM,
    distanceLabel,
    imageShiftMm,
    targetSensorZ,
    magnification,
    fovInfDeg,
    fovCurrentDeg,
    breathingPct,
    fovScale,
    bokehSqueezeRatio,
    isAnamorphic,
    catsEyeVignetting,
    rackDepthNorm: u,
  };
}

/**
 * Advances the smooth rack-focus animation oscillation between Near (0.8 m) and Infinity (∞)
 * with a gentle sinusoidal dwell at both endpoints (authentic cinema follow-focus feel).
 */
export function stepFocusPullPhase(state: FocusPullState, dtSec: number): number {
  const speedRadPerSec = 0.72; // ~8.7s full Near -> Inf -> Near cycle
  state.phaseRad = (state.phaseRad + dtSec * speedRadPerSec) % (Math.PI * 2);
  // Smooth cosine ease-in-out with gentle endpoint dwell
  const raw = 0.5 + 0.5 * Math.cos(state.phaseRad);
  const eased = raw * raw * (3 - 2 * raw);
  state.focusNorm = clamp(eased, 0, 1);
  return state.focusNorm;
}
