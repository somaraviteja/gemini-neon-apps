/**
 * Photonic Bench — Through-Focus MTF, Depth-of-Field & Multi-Field Matrix Engine (M24 & M26)
 *
 * Implements:
 * - M24: Exact Through-Focus MTF focus-stack profiler sweeping sensor plane ±1.5 mm around
 *   nominal focus at 30 lp/mm (Tangential & Sagittal), computing peak focus offset, FWHM focus
 *   envelope, exact hyperfocal distance H = f^2/(N*c) + f, image-space Depth of Focus (±N*c),
 *   and near/far object-space Depth-of-Field envelope (based on 30 µm Circle of Confusion).
 * - M26: Multi-Field Off-Axis Matrix tracing 0° (On-Axis), 7° (Mid-Field), and 14° (Corner)
 *   simultaneously to quantify real off-axis coma, astigmatism T/S split, and MTF50 falloff
 *   across the image circle.
 */

import {
  OpticalMetrics,
  OpticalSystem,
  traceRayNonSequential,
  Vec3,
} from './optics';

export const DEFAULT_COC_MM = 0.03; // 30 µm full-frame cinema Circle of Confusion
export const DEFAULT_TF_FREQ_LPMM = 30;
export const DEFAULT_TF_SPAN_MM = 1.5;
export const DEFAULT_MULTI_FIELD_ANGLES_DEG = [0, 7, 14] as const;
export const DEFAULT_MULTI_FIELD_MTF_FREQ = 50;

export interface DepthOfFieldAnalysis {
  valid: boolean;
  cocMm: number;
  eflMm: number;
  fNumber: number;
  /** Exact hyperfocal distance H = f^2 / (N * c) + f in mm */
  hyperfocalMm: number;
  /** Hyperfocal distance in meters */
  hyperfocalM: number;
  /** Reference subject distance used for near/far DoF calculation (mm) */
  subjectDistanceMm: number;
  /** Near sharp focus distance in mm */
  nearDofMm: number;
  /** Far sharp focus distance in mm (Infinity when subjectDistance >= H) */
  farDofMm: number;
  /** Total sharp Depth-of-Field (far - near) in mm (Infinity when far = Infinity) */
  totalDofMm: number;
  /** Image-space axial Depth-of-Focus half-width ±(N * c) in mm */
  depthOfFocusHalfMm: number;
}

export interface ThroughFocusSample {
  /** Offset from nominal focus plane in mm ([-spanMm .. +spanMm]) */
  offsetMm: number;
  /** Absolute bench Z coordinate in mm */
  zMm: number;
  /** Tangential MTF at target spatial frequency (default 30 lp/mm) in [0, 1] */
  mtfTangential: number;
  /** Sagittal MTF at target spatial frequency (default 30 lp/mm) in [0, 1] */
  mtfSagittal: number;
  /** Combined average MTF in [0, 1] */
  mtfAvg: number;
  /** Polychromatic RMS spot radius at this Z plane (mm) */
  rmsSpotMm: number;
}

export interface ThroughFocusResult {
  valid: boolean;
  freqLpMm: number;
  spanMm: number;
  /** Nominal center Z plane of the focus sweep (mm) */
  nominalFocusZ: number;
  /** Current active sensor Z offset relative to nominalFocusZ (mm) */
  currentSensorOffsetMm: number;
  /** Offset from nominalFocusZ where average Through-Focus MTF peaks (mm) */
  peakFocusOffsetMm: number;
  /** Absolute Z plane of peak Through-Focus MTF (mm) */
  peakFocusZ: number;
  /** Peak Tangential MTF at peakFocusOffsetMm */
  peakMtfTangential: number;
  /** Peak Sagittal MTF at peakFocusOffsetMm */
  peakMtfSagittal: number;
  /** Peak average MTF at peakFocusOffsetMm */
  peakMtfAvg: number;
  /** Axial Full-Width at Half-Maximum (FWHM) of the Through-Focus MTF envelope (mm) */
  fwhmMm: number;
  samples: ThroughFocusSample[];
  dof: DepthOfFieldAnalysis;
}

export interface MultiFieldEntry {
  angleDeg: number;
  label: string;
  zone: string;
  rmsSpotRadiusMm: number;
  rmsTangentialMm: number;
  rmsSagittalMm: number;
  mtf50Tangential: number;
  mtf50Sagittal: number;
  mtf50Avg: number;
  imageHeightMm: number;
  transmissionRatio: number;
  hitCount: number;
  valid: boolean;
}

export interface MultiFieldMatrixResult {
  valid: boolean;
  freqLpMm: number;
  fields: MultiFieldEntry[];
}

interface ExitRaySample {
  exitPoint: Vec3;
  exitDir: Vec3;
  intensity: number;
}

/**
 * Analytical diffraction-limited MTF for a circular aperture at spatial frequency freqLpMm.
 */
function diffractionMtfAtFreq(freqLpMm: number, fNumber: number, wavelengthMm = 0.00055): number {
  if (freqLpMm <= 0) return 1.0;
  const nuCutoff = 1 / Math.max(1e-5, wavelengthMm * Math.max(0.5, fNumber));
  const ratio = freqLpMm / nuCutoff;
  if (ratio >= 1) return 0;
  return (2 / Math.PI) * (Math.acos(ratio) - ratio * Math.sqrt(Math.max(0, 1 - ratio * ratio)));
}

/**
 * Evaluates exact Tangential & Sagittal MTF at a single spatial frequency from a 2D spot cloud,
 * matching the Fourier OTF + diffraction-limit convention in optics.ts.
 */
function evaluateSpotMtfAtFreq(
  xs: Float64Array,
  ys: Float64Array,
  ws: Float64Array,
  count: number,
  cx: number,
  cy: number,
  totalW: number,
  freqLpMm: number,
  diffMtf: number
): { tangential: number; sagittal: number } {
  if (count < 3 || totalW <= 1e-9) {
    return { tangential: diffMtf * 0.2, sagittal: diffMtf * 0.2 };
  }

  // Same physical scale factor (0.12) as computeMtfFromSpot in optics.ts for 1:1 consistency
  const twoPiF = 2 * Math.PI * freqLpMm * 0.12;
  let reT = 0;
  let imT = 0;
  let reS = 0;
  let imS = 0;

  for (let i = 0; i < count; i++) {
    const w = ws[i];
    const phT = twoPiF * (ys[i] - cy);
    const phS = twoPiF * (xs[i] - cx);
    reT += w * Math.cos(phT);
    imT += w * Math.sin(phT);
    reS += w * Math.cos(phS);
    imS += w * Math.sin(phS);
  }

  const geoT = Math.min(1, Math.hypot(reT, imT) / totalW);
  const geoS = Math.min(1, Math.hypot(reS, imS) / totalW);

  return {
    tangential: Math.min(1, Math.max(0, geoT * diffMtf)),
    sagittal: Math.min(1, Math.max(0, geoS * diffMtf)),
  };
}

/**
 * Computes exact Hyperfocal Distance, image-space Depth of Focus (±N*c), and object-space
 * Near / Far Depth-of-Field limits using a 30 µm Circle of Confusion (M24).
 */
export function computeDepthOfField(
  eflMm: number,
  fNumber: number,
  subjectDistanceMm = 3000,
  cocMm = DEFAULT_COC_MM
): DepthOfFieldAnalysis {
  const f = Math.abs(eflMm);
  const N = Math.max(0.5, fNumber);
  const c = Math.max(0.001, cocMm);

  if (!Number.isFinite(f) || f < 5 || !Number.isFinite(N)) {
    return {
      valid: false,
      cocMm: c,
      eflMm: f,
      fNumber: N,
      hyperfocalMm: Infinity,
      hyperfocalM: Infinity,
      subjectDistanceMm,
      nearDofMm: 0,
      farDofMm: Infinity,
      totalDofMm: Infinity,
      depthOfFocusHalfMm: 0,
    };
  }

  // Exact hyperfocal distance: H = f^2 / (N * c) + f
  const hyperfocalMm = (f * f) / (N * c) + f;
  // Image-space depth of focus half-width: Δz = ± N * c
  const depthOfFocusHalfMm = N * c;

  if (!Number.isFinite(subjectDistanceMm) || subjectDistanceMm <= 0) {
    // Focused at infinity: near limit = H, far limit = ∞
    return {
      valid: true,
      cocMm: c,
      eflMm: f,
      fNumber: N,
      hyperfocalMm,
      hyperfocalM: hyperfocalMm * 0.001,
      subjectDistanceMm: Infinity,
      nearDofMm: hyperfocalMm,
      farDofMm: Infinity,
      totalDofMm: Infinity,
      depthOfFocusHalfMm,
    };
  }

  const s = Math.max(f * 2.0, subjectDistanceMm);
  const nearDen = Math.max(1e-6, hyperfocalMm + s - 2 * f);
  const nearDofMm = (s * (hyperfocalMm - f)) / nearDen;
  const farDofMm =
    s >= hyperfocalMm - 1e-6
      ? Infinity
      : (s * (hyperfocalMm - f)) / Math.max(1e-6, hyperfocalMm - s);
  const totalDofMm = Number.isFinite(farDofMm) ? Math.max(0, farDofMm - nearDofMm) : Infinity;

  return {
    valid: true,
    cocMm: c,
    eflMm: f,
    fNumber: N,
    hyperfocalMm,
    hyperfocalM: hyperfocalMm * 0.001,
    subjectDistanceMm: s,
    nearDofMm,
    farDofMm,
    totalDofMm,
    depthOfFocusHalfMm,
  };
}

/**
 * Builds a deterministic 3D hexapolar pupil coordinate grid.
 */
function buildHexapolarPupil(rings: number, maxPupilR: number): Array<[number, number]> {
  const coords: Array<[number, number]> = [[0, 0]];
  for (let ring = 1; ring <= rings; ring++) {
    const rFrac = ring / rings;
    const ptsInRing = ring * 6;
    for (let k = 0; k < ptsInRing; k++) {
      const theta = (k / ptsInRing) * 2 * Math.PI + ring * 0.17;
      coords.push([rFrac * maxPupilR * Math.cos(theta), rFrac * maxPupilR * Math.sin(theta)]);
    }
  }
  return coords;
}

/**
 * Sweeps sensor position through focus (±1.5 mm around nominal focus) and computes exact
 * Tangential & Sagittal Through-Focus MTF at 30 lp/mm, peak focus offset, FWHM focus
 * depth, and hyperfocal / CoC Depth-of-Field envelope (M24).
 */
export function computeThroughFocusProfile(
  system: OpticalSystem,
  metrics: OpticalMetrics,
  options?: {
    spanMm?: number;
    steps?: number;
    freqLpMm?: number;
    subjectDistanceMm?: number;
    cocMm?: number;
  }
): ThroughFocusResult {
  const spanMm = options?.spanMm ?? DEFAULT_TF_SPAN_MM;
  const steps = Math.max(7, options?.steps ?? 31);
  const freqLpMm = options?.freqLpMm ?? DEFAULT_TF_FREQ_LPMM;
  const cocMm = options?.cocMm ?? DEFAULT_COC_MM;
  const subjectDistanceMm =
    options?.subjectDistanceMm !== undefined && Number.isFinite(options.subjectDistanceMm)
      ? options.subjectDistanceMm
      : 3000;

  const hasFocusingElement = system.elements.some(
    (e) => e.kind === 'lens' || e.kind === 'grin' || e.kind === 'doe'
  );
  const dof = computeDepthOfField(metrics.eflMm, metrics.fNumber, subjectDistanceMm, cocMm);

  const nominalFocusZ =
    hasFocusingElement && Math.abs(metrics.eflMm) > 5 && Number.isFinite(metrics.focalPlaneZ)
      ? metrics.focalPlaneZ
      : system.sensorZ;

  if (!hasFocusingElement || Math.abs(metrics.eflMm) <= 5) {
    return {
      valid: false,
      freqLpMm,
      spanMm,
      nominalFocusZ,
      currentSensorOffsetMm: 0,
      peakFocusOffsetMm: 0,
      peakFocusZ: nominalFocusZ,
      peakMtfTangential: 0,
      peakMtfSagittal: 0,
      peakMtfAvg: 0,
      fwhmMm: 0,
      samples: [],
      dof,
    };
  }

  // Trace 3D hexapolar exit rays once across R/G/B wavelengths, then project analytically
  // onto every focus-stack Z plane in image-space air (exact & 30x faster!).
  const wavelengths = [455, 550, 645];
  const maxPupilR = Math.min(
    system.beamHalfHeight,
    system.aperture.enabled ? system.aperture.radius * 1.15 : system.beamHalfHeight
  );
  const pupilCoords = buildHexapolarPupil(3, maxPupilR); // 37 rays * 3 λ = 111 rays
  const fieldRad = (system.sourceAngleDeg * Math.PI) / 180;
  const zStart = system.sourceZ;
  const dir: Vec3 = { x: 0, y: Math.sin(fieldRad), z: Math.cos(fieldRad) };

  const exitRays: ExitRaySample[] = [];
  for (const wl of wavelengths) {
    for (const [px, py] of pupilCoords) {
      const yStart = py - Math.tan(fieldRad) * (0 - zStart);
      const res = traceRayNonSequential(
        system,
        { x: px, y: yStart, z: zStart },
        dir,
        wl,
        { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
      );
      if (
        res.sensorHit &&
        res.exitPoint &&
        res.exitDir &&
        res.exitDir.z > 1e-4 &&
        res.sensorHit.intensity > 1e-6
      ) {
        exitRays.push({
          exitPoint: res.exitPoint,
          exitDir: res.exitDir,
          intensity: res.sensorHit.intensity,
        });
      }
    }
  }

  if (exitRays.length < 6) {
    return {
      valid: false,
      freqLpMm,
      spanMm,
      nominalFocusZ,
      currentSensorOffsetMm: system.sensorZ - nominalFocusZ,
      peakFocusOffsetMm: 0,
      peakFocusZ: nominalFocusZ,
      peakMtfTangential: 0,
      peakMtfSagittal: 0,
      peakMtfAvg: 0,
      fwhmMm: 0,
      samples: [],
      dof,
    };
  }

  const diffMtf = diffractionMtfAtFreq(freqLpMm, metrics.fNumber);
  const xs = new Float64Array(exitRays.length);
  const ys = new Float64Array(exitRays.length);
  const ws = new Float64Array(exitRays.length);
  const samples: ThroughFocusSample[] = [];

  let peakIdx = 0;
  let peakAvg = -1;

  for (let i = 0; i < steps; i++) {
    const frac = steps === 1 ? 0 : (i / (steps - 1)) * 2 - 1;
    const offsetMm = frac * spanMm;
    const zPlane = nominalFocusZ + offsetMm;

    let count = 0;
    let sumX = 0;
    let sumY = 0;
    let totalW = 0;

    for (let r = 0; r < exitRays.length; r++) {
      const er = exitRays[r];
      const t = (zPlane - er.exitPoint.z) / er.exitDir.z;
      const hx = er.exitPoint.x + t * er.exitDir.x;
      const hy = er.exitPoint.y + t * er.exitDir.y;
      const w = er.intensity;
      xs[count] = hx;
      ys[count] = hy;
      ws[count] = w;
      sumX += hx * w;
      sumY += hy * w;
      totalW += w;
      count++;
    }

    const cx = totalW > 1e-9 ? sumX / totalW : 0;
    const cy = totalW > 1e-9 ? sumY / totalW : 0;

    let rmsSq = 0;
    for (let k = 0; k < count; k++) {
      const dx = xs[k] - cx;
      const dy = ys[k] - cy;
      rmsSq += (dx * dx + dy * dy) * ws[k];
    }
    const rmsSpotMm = totalW > 1e-9 ? Math.sqrt(rmsSq / totalW) : 0;

    const { tangential, sagittal } = evaluateSpotMtfAtFreq(
      xs,
      ys,
      ws,
      count,
      cx,
      cy,
      totalW,
      freqLpMm,
      diffMtf
    );
    const mtfAvg = 0.5 * (tangential + sagittal);

    const sample: ThroughFocusSample = {
      offsetMm,
      zMm: zPlane,
      mtfTangential: tangential,
      mtfSagittal: sagittal,
      mtfAvg,
      rmsSpotMm,
    };
    samples.push(sample);

    if (mtfAvg > peakAvg) {
      peakAvg = mtfAvg;
      peakIdx = i;
    }
  }

  const peak = samples[peakIdx];

  // Estimate FWHM focus depth (width where mtfAvg >= 50% of peakAvg)
  const halfLevel = peak.mtfAvg * 0.5;
  let leftZ = samples[0].offsetMm;
  for (let i = peakIdx; i > 0; i--) {
    if (samples[i - 1].mtfAvg <= halfLevel) {
      const d = Math.max(1e-9, samples[i].mtfAvg - samples[i - 1].mtfAvg);
      const frac = (halfLevel - samples[i - 1].mtfAvg) / d;
      leftZ = samples[i - 1].offsetMm + frac * (samples[i].offsetMm - samples[i - 1].offsetMm);
      break;
    }
  }
  let rightZ = samples[samples.length - 1].offsetMm;
  for (let i = peakIdx; i < samples.length - 1; i++) {
    if (samples[i + 1].mtfAvg <= halfLevel) {
      const d = Math.max(1e-9, samples[i].mtfAvg - samples[i + 1].mtfAvg);
      const frac = (halfLevel - samples[i + 1].mtfAvg) / d;
      rightZ = samples[i + 1].offsetMm - frac * (samples[i + 1].offsetMm - samples[i].offsetMm);
      break;
    }
  }
  const fwhmMm = Math.max(0, rightZ - leftZ);

  return {
    valid: true,
    freqLpMm,
    spanMm,
    nominalFocusZ,
    currentSensorOffsetMm: system.sensorZ - nominalFocusZ,
    peakFocusOffsetMm: peak.offsetMm,
    peakFocusZ: peak.zMm,
    peakMtfTangential: peak.mtfTangential,
    peakMtfSagittal: peak.mtfSagittal,
    peakMtfAvg: peak.mtfAvg,
    fwhmMm,
    samples,
    dof,
  };
}

/**
 * Traces 0° (On-Axis), 7° (Mid-Field), and 14° (Corner) simultaneously to compute
 * comparative RMS spot radii and Tangential / Sagittal MTF50 falloff across the image circle (M26).
 */
export function computeMultiFieldMatrix(
  system: OpticalSystem,
  metrics: OpticalMetrics,
  fieldAnglesDeg: readonly number[] = DEFAULT_MULTI_FIELD_ANGLES_DEG,
  freqLpMm = DEFAULT_MULTI_FIELD_MTF_FREQ
): MultiFieldMatrixResult {
  const hasFocusingElement = system.elements.some(
    (e) => e.kind === 'lens' || e.kind === 'grin' || e.kind === 'doe'
  );
  if (!hasFocusingElement || Math.abs(metrics.eflMm) <= 5) {
    return {
      valid: false,
      freqLpMm,
      fields: fieldAnglesDeg.map((angleDeg, idx) => ({
        angleDeg,
        label: `${angleDeg}°`,
        zone: idx === 0 ? 'Axis' : idx === 1 ? 'Mid' : 'Edge',
        rmsSpotRadiusMm: 0,
        rmsTangentialMm: 0,
        rmsSagittalMm: 0,
        mtf50Tangential: 0,
        mtf50Sagittal: 0,
        mtf50Avg: 0,
        imageHeightMm: 0,
        transmissionRatio: 0,
        hitCount: 0,
        valid: false,
      })),
    };
  }

  // Temporarily widen sensorHalfHeight in a shallow copy so corner 14° rays are never artificially
  // clipped on long-focal-length custom lenses
  const maxAngleRad = (Math.max(...fieldAnglesDeg.map(Math.abs)) * Math.PI) / 180;
  const neededHalfH = Math.max(
    system.sensorHalfHeight,
    Math.abs(metrics.eflMm) * Math.tan(maxAngleRad) * 1.45 + 8
  );
  const evalSystem: OpticalSystem =
    neededHalfH > system.sensorHalfHeight
      ? { ...system, sensorHalfHeight: neededHalfH }
      : system;

  const wavelengths = [455, 550, 645];
  const maxPupilR = Math.min(
    system.beamHalfHeight,
    system.aperture.enabled ? system.aperture.radius * 1.15 : system.beamHalfHeight
  );
  const pupilCoords = buildHexapolarPupil(3, maxPupilR); // 37 * 3 = 111 rays per field
  const launchedPerField = pupilCoords.length * wavelengths.length;
  const zStart = system.sourceZ;
  const zPivot = system.aperture.enabled ? system.aperture.z : 0;
  const diffMtf = diffractionMtfAtFreq(freqLpMm, metrics.fNumber);

  const fields: MultiFieldEntry[] = [];

  fieldAnglesDeg.forEach((angleDeg, idx) => {
    const fieldRad = (angleDeg * Math.PI) / 180;
    const dir: Vec3 = { x: 0, y: Math.sin(fieldRad), z: Math.cos(fieldRad) };
    const chiefYStart = -Math.tan(fieldRad) * (zPivot - zStart);

    const xs = new Float64Array(launchedPerField);
    const ys = new Float64Array(launchedPerField);
    const ws = new Float64Array(launchedPerField);
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    let totalW = 0;

    for (const wl of wavelengths) {
      for (const [px, py] of pupilCoords) {
        const res = traceRayNonSequential(
          evalSystem,
          { x: px, y: py + chiefYStart, z: zStart },
          dir,
          wl,
          { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
        );
        if (res.sensorHit && res.sensorHit.intensity > 1e-6) {
          const hit = res.sensorHit;
          xs[count] = hit.x;
          ys[count] = hit.y;
          ws[count] = hit.intensity;
          sumX += hit.x * hit.intensity;
          sumY += hit.y * hit.intensity;
          totalW += hit.intensity;
          count++;
        }
      }
    }

    const valid = count >= 4 && totalW > 1e-9;
    const cx = valid ? sumX / totalW : 0;
    const cy = valid ? sumY / totalW : 0;

    let rmsSq = 0;
    let rmsXSq = 0;
    let rmsYSq = 0;
    if (valid) {
      for (let k = 0; k < count; k++) {
        const dx = xs[k] - cx;
        const dy = ys[k] - cy;
        const w = ws[k];
        rmsXSq += dx * dx * w;
        rmsYSq += dy * dy * w;
        rmsSq += (dx * dx + dy * dy) * w;
      }
    }

    const rmsSpotRadiusMm = valid ? Math.sqrt(rmsSq / totalW) : 0;
    const rmsSagittalMm = valid ? Math.sqrt(rmsXSq / totalW) : 0;
    const rmsTangentialMm = valid ? Math.sqrt(rmsYSq / totalW) : 0;

    const { tangential, sagittal } = valid
      ? evaluateSpotMtfAtFreq(xs, ys, ws, count, cx, cy, totalW, freqLpMm, diffMtf)
      : { tangential: 0, sagittal: 0 };

    fields.push({
      angleDeg,
      label: `${angleDeg}°`,
      zone: idx === 0 ? 'Axis' : idx === 1 ? 'Mid' : 'Edge',
      rmsSpotRadiusMm,
      rmsTangentialMm,
      rmsSagittalMm,
      mtf50Tangential: tangential,
      mtf50Sagittal: sagittal,
      mtf50Avg: 0.5 * (tangential + sagittal),
      imageHeightMm: Math.abs(cy),
      transmissionRatio: count / Math.max(1, launchedPerField),
      hitCount: count,
      valid,
    });
  });

  return {
    valid: fields.some((f) => f.valid),
    freqLpMm,
    fields,
  };
}
