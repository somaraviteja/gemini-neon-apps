import { clamp, lerp } from '../sim/noise';
import { easeInOutCubic, interpolateAngleShortest } from '../sim/tours';
import type {
  CameraPose,
  CameraPresetConfig,
  CameraPresetId,
  GeologicalState,
  SliceConfig,
} from '../sim/types';

export const CAMERA_MIN_POLAR_RAD = 0.22;
export const CAMERA_MAX_POLAR_RAD = Math.PI * 0.56;
export const CAMERA_MIN_DISTANCE = 5.8;
export const CAMERA_MAX_DISTANCE = 30.0;

export const DEFAULT_CAMERA_POSE: CameraPose = {
  azimuthRad: Math.atan2(11.6, 12.2),
  polarRad: Math.acos((8.6 - -0.7) / Math.hypot(11.6, 8.6 - -0.7, 12.2)),
  distance: Math.hypot(11.6, 8.6 - -0.7, 12.2),
  targetX: 0,
  targetY: -0.7,
  targetZ: 0,
};

/**
 * M28 — 4 Curated Exhibition Camera Presets for dramatic museum framing and Auto-Flyover tours.
 */
export const CAMERA_PRESETS: readonly CameraPresetConfig[] = [
  {
    id: 'alpine-peak',
    label: 'Alpine Peak',
    shortLabel: 'Alpine Peak',
    description: 'Low ridge-skimming perspective framing uplifted alpine peaks and snow-capped summits.',
    pose: {
      azimuthRad: 0.78,
      polarRad: 1.18,
      distance: 12.6,
      targetX: 0.2,
      targetY: 0.35,
      targetZ: -0.15,
    },
    arcLift: 1.4,
  },
  {
    id: 'abyssal-trench',
    label: 'Abyssal Trench',
    shortLabel: 'Abyssal Trench',
    description: 'Steep bathymetric dive overlooking the oceanic subduction trench and deep seafloor.',
    pose: {
      azimuthRad: -0.92,
      polarRad: 1.04,
      distance: 13.4,
      targetX: -0.35,
      targetY: -1.05,
      targetZ: 0.2,
    },
    arcLift: 1.6,
  },
  {
    id: 'magma-cutaway',
    label: 'Magma Cutaway',
    shortLabel: 'Magma Cutaway',
    description: 'Close-up stratigraphic cross-section framing folded rock strata and glowing magma plumes.',
    pose: {
      azimuthRad: 1.48,
      polarRad: 1.32,
      distance: 11.4,
      targetX: 0.0,
      targetY: -0.9,
      targetZ: 0.0,
    },
    arcLift: 1.2,
  },
  {
    id: 'orbital-wedge',
    label: 'Orbital Wedge',
    shortLabel: 'Orbital Wedge',
    description: 'High planetary orbital overview showcasing continental relief and curved lithosphere geometry.',
    pose: {
      azimuthRad: 0.56,
      polarRad: 0.64,
      distance: 21.8,
      targetX: 0.0,
      targetY: -0.5,
      targetZ: 0.0,
    },
    arcLift: 1.8,
  },
] as const;

export const CAMERA_PRESET_MAP: Record<CameraPresetId, CameraPresetConfig> = {
  'alpine-peak': CAMERA_PRESETS[0],
  'abyssal-trench': CAMERA_PRESETS[1],
  'magma-cutaway': CAMERA_PRESETS[2],
  'orbital-wedge': CAMERA_PRESETS[3],
};

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Clamps and sanitizes a camera pose so coordinates are always finite and inside safe OrbitControls limits.
 */
export function clampCameraPose(pose: CameraPose): CameraPose {
  return {
    azimuthRad: finiteOr(pose.azimuthRad, DEFAULT_CAMERA_POSE.azimuthRad),
    polarRad: clamp(finiteOr(pose.polarRad, DEFAULT_CAMERA_POSE.polarRad), CAMERA_MIN_POLAR_RAD, CAMERA_MAX_POLAR_RAD),
    distance: clamp(finiteOr(pose.distance, DEFAULT_CAMERA_POSE.distance), CAMERA_MIN_DISTANCE, CAMERA_MAX_DISTANCE),
    targetX: clamp(finiteOr(pose.targetX, 0), -4.0, 4.0),
    targetY: clamp(finiteOr(pose.targetY, -0.7), -3.2, 2.5),
    targetZ: clamp(finiteOr(pose.targetZ, 0), -4.0, 4.0),
  };
}

/**
 * Resolves a camera preset into an exact target pose, subtly adapting to active slice orientation and peak relief.
 */
export function resolveCameraPresetPose(
  presetId: CameraPresetId,
  state?: GeologicalState | null,
  slice?: SliceConfig | null
): CameraPose {
  const cfg = CAMERA_PRESET_MAP[presetId] ?? CAMERA_PRESETS[0];
  const base: CameraPose = { ...cfg.pose };

  if (presetId === 'alpine-peak' && state) {
    const peakBoost = clamp((state.stats.maxElevationKm - 3.0) * 0.09, -0.25, 0.55);
    base.targetY = clamp(base.targetY + peakBoost, -0.4, 1.1);
  } else if (presetId === 'magma-cutaway' && slice) {
    if (slice.mode === 'z') {
      base.azimuthRad = 0.08;
    } else if (slice.mode === 'azimuth') {
      base.azimuthRad = (slice.azimuthDeg * Math.PI) / 180 + Math.PI * 0.5;
    } else if (slice.mode === 'corner' || slice.mode === 'fence') {
      base.azimuthRad = 0.78;
    }
  }

  return clampCameraPose(base);
}

/**
 * Smooth cubic-eased camera spline interpolation with shortest-arc azimuth and gentle mid-flight elevation arc.
 * Guarantees exact endpoint convergence at t=0 (clamped `from`) and t=1 (clamped `to`) with zero NaNs.
 */
export function evaluateCameraSpline(
  from: CameraPose,
  to: CameraPose,
  t: number,
  arcLift = 1.4
): CameraPose {
  const safeFrom = clampCameraPose(from);
  const safeTo = clampCameraPose(to);
  const clampedT = clamp(finiteOr(t, 0), 0, 1);

  if (clampedT <= 0) return safeFrom;
  if (clampedT >= 1) return safeTo;

  const u = easeInOutCubic(clampedT);
  const lift = Math.sin(Math.PI * u) * clamp(finiteOr(arcLift, 0), 0, 4.5);

  return clampCameraPose({
    azimuthRad: interpolateAngleShortest(safeFrom.azimuthRad, safeTo.azimuthRad, u),
    polarRad: lerp(safeFrom.polarRad, safeTo.polarRad, u) - lift * 0.045,
    distance: lerp(safeFrom.distance, safeTo.distance, u) + lift,
    targetX: lerp(safeFrom.targetX, safeTo.targetX, u),
    targetY: lerp(safeFrom.targetY, safeTo.targetY, u) + lift * 0.12,
    targetZ: lerp(safeFrom.targetZ, safeTo.targetZ, u),
  });
}
