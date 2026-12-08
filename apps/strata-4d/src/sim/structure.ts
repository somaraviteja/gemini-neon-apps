import { sampleBilinear } from './geology';
import { clamp } from './noise';
import {
  BASE_DEPTH_KM,
  type FaultSenseType,
  type FaultThrowVector,
  type FoldStructureType,
  type GeologicalState,
  type StructuralReading,
} from './types';

/**
 * Regional structural geology horizontal scale (km) spanning normalized coordinates [-1, +1].
 * 40 km across the diorama block yields realistic outcrop bedding dips (0°–75°) and fold wavelengths (3–25 km).
 */
export const STRUCTURAL_DOMAIN_KM = 40.0;

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function azimuthToCardinal(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  return CARDINALS[Math.round(norm / 45) % 8];
}

/**
 * Samples the elevation (km) of the folded sedimentary Sandstone–Marine Limestone bedding horizon
 * (`BASE_DEPTH_KM + sum(layerThickness[0..3])`) at normalized coordinates (xNorm, zNorm).
 */
export function sampleBeddingHorizonKm(
  state: GeologicalState,
  xNorm: number,
  zNorm: number
): number {
  const N = state.gridSize;
  const cx = clamp(xNorm, -1, 1);
  const cz = clamp(zNorm, -1, 1);
  let topKm = BASE_DEPTH_KM;
  for (let k = 0; k <= 3; k++) {
    topKm += sampleBilinear(state.layerThickness[k], N, cx, cz);
  }
  return topKm;
}

/**
 * Estimates dominant fold wavelength (km) along a 1D structural transect through (xNorm, zNorm)
 * directed along unit axis (ax, az) using linearly-detrended Hann-windowed spectral peak estimation.
 */
function estimateFoldWavelengthKm(
  state: GeologicalState,
  xNorm: number,
  zNorm: number,
  ax: number,
  az: number
): number | null {
  const M = 64;
  const halfSpan = 0.82;
  const bound = 0.98;

  // Clip ray P(s) = (xNorm, zNorm) + s*(ax, az) to [-bound, bound]^2
  let sMin = -halfSpan;
  let sMax = halfSpan;
  if (Math.abs(ax) > 1e-6) {
    const t1 = (-bound - xNorm) / ax;
    const t2 = (bound - xNorm) / ax;
    sMin = Math.max(sMin, Math.min(t1, t2));
    sMax = Math.min(sMax, Math.max(t1, t2));
  }
  if (Math.abs(az) > 1e-6) {
    const t1 = (-bound - zNorm) / az;
    const t2 = (bound - zNorm) / az;
    sMin = Math.max(sMin, Math.min(t1, t2));
    sMax = Math.min(sMax, Math.max(t1, t2));
  }

  const spanNorm = sMax - sMin;
  if (spanNorm < 0.35) return null;
  const spanKm = spanNorm * (STRUCTURAL_DOMAIN_KM * 0.5);

  const raw = new Float64Array(M);
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (let i = 0; i < M; i++) {
    const u = i / (M - 1);
    const s = sMin + u * spanNorm;
    const val = sampleBeddingHorizonKm(state, xNorm + ax * s, zNorm + az * s);
    raw[i] = val;
    sumX += u;
    sumY += val;
    sumXX += u * u;
    sumXY += u * val;
  }

  // Linear detrend so uniform regional dip does not masquerade as a fold wave
  const denom = M * sumXX - sumX * sumX || 1;
  const slope = (M * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / M;

  const detrended = new Float64Array(M);
  let sumSq = 0;
  for (let i = 0; i < M; i++) {
    const u = i / (M - 1);
    const d = raw[i] - (intercept + slope * u);
    detrended[i] = d;
    sumSq += d * d;
  }

  const rms = Math.sqrt(sumSq / M);
  if (rms < 0.025) return null;

  // Apply Hann window and evaluate DFT power across harmonics k = 1 .. 16
  const maxK = 16;
  const powers = new Float64Array(maxK + 1);
  let bestK = 1;
  let bestPow = -1;

  for (let k = 1; k <= maxK; k++) {
    let re = 0;
    let im = 0;
    for (let i = 0; i < M; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (M - 1)));
      const angle = (2 * Math.PI * k * i) / M;
      const v = detrended[i] * w;
      re += v * Math.cos(angle);
      im -= v * Math.sin(angle);
    }
    const p = re * re + im * im;
    powers[k] = p;
    if (p > bestPow) {
      bestPow = p;
      bestK = k;
    }
  }

  if (bestPow <= 1e-8) return null;

  // Parabolic peak interpolation around bestK for smooth sub-bin wavelength accuracy
  let interpK = bestK;
  if (bestK > 1 && bestK < maxK) {
    const pL = powers[bestK - 1];
    const pC = powers[bestK];
    const pR = powers[bestK + 1];
    const d = pL - 2 * pC + pR;
    if (Math.abs(d) > 1e-12) {
      interpK = clamp(bestK + (0.5 * (pL - pR)) / d, 0.85, maxK);
    }
  }

  return clamp(spanKm / interpK, 1.5, STRUCTURAL_DOMAIN_KM);
}

/**
 * M19 — Computes complete structural geology measurements directly from the stratigraphic
 * horizon elevation field at normalized coordinates (xNorm, zNorm):
 * - Bedding dip angle (0°–90°) & down-dip direction
 * - Right-hand-rule strike azimuth (0°–360°)
 * - Principal curvature & fold classification (Anticline Crest / Syncline Trough / Monocline Limb / Horizontal Strata)
 * - Dominant fold wavelength (km)
 * - Fault throw & slip sense vector
 */
export function analyzeStructureAt(
  state: GeologicalState,
  xNorm: number,
  zNorm: number
): StructuralReading {
  const N = state.gridSize;
  const eps = Math.max(2 / Math.max(2, N - 1), 0.02);
  const epsCurv = Math.max(eps * 2.0, 0.04);

  const cx = clamp(xNorm, -1 + epsCurv, 1 - epsCurv);
  const cz = clamp(zNorm, -1 + epsCurv, 1 - epsCurv);

  const dxKm = eps * (STRUCTURAL_DOMAIN_KM * 0.5);
  const dxCurvKm = epsCurv * (STRUCTURAL_DOMAIN_KM * 0.5);

  const hC = sampleBeddingHorizonKm(state, cx, cz);
  const hXp = sampleBeddingHorizonKm(state, cx + eps, cz);
  const hXm = sampleBeddingHorizonKm(state, cx - eps, cz);
  const hZp = sampleBeddingHorizonKm(state, cx, cz + eps);
  const hZm = sampleBeddingHorizonKm(state, cx, cz - eps);

  // First derivatives (rise per km)
  const dHdx = (hXp - hXm) / (2 * dxKm);
  const dHdz = (hZp - hZm) / (2 * dxKm);
  const gradMag = Math.hypot(dHdx, dHdz);

  const dipAngleDeg = clamp((Math.atan(gradMag) * 180) / Math.PI, 0, 90);

  // Compass azimuth: 0° = North (-Z), 90° = East (+X), 180° = South (+Z), 270° = West (-X)
  // Down-dip vector is (-dHdx, -dHdz)
  let dipDirectionDeg = 90;
  let strikeAzimuthDeg = 0;
  if (gradMag > 1e-5) {
    dipDirectionDeg = ((Math.atan2(-dHdx, dHdz) * 180) / Math.PI + 360) % 360;
    // Right-hand rule: looking along strike, beds dip to the right (+90° clockwise)
    strikeAzimuthDeg = (dipDirectionDeg - 90 + 360) % 360;
  }

  // Second derivatives (Hessian in km^-1) for fold curvature & principal bending axis
  const hXp2 = sampleBeddingHorizonKm(state, cx + epsCurv, cz);
  const hXm2 = sampleBeddingHorizonKm(state, cx - epsCurv, cz);
  const hZp2 = sampleBeddingHorizonKm(state, cx, cz + epsCurv);
  const hZm2 = sampleBeddingHorizonKm(state, cx, cz - epsCurv);
  const hPP = sampleBeddingHorizonKm(state, cx + epsCurv, cz + epsCurv);
  const hPM = sampleBeddingHorizonKm(state, cx + epsCurv, cz - epsCurv);
  const hMP = sampleBeddingHorizonKm(state, cx - epsCurv, cz + epsCurv);
  const hMM = sampleBeddingHorizonKm(state, cx - epsCurv, cz - epsCurv);

  const hxx = (hXp2 - 2 * hC + hXm2) / (dxCurvKm * dxCurvKm);
  const hzz = (hZp2 - 2 * hC + hZm2) / (dxCurvKm * dxCurvKm);
  const hxz = (hPP - hPM - hMP + hMM) / (4 * dxCurvKm * dxCurvKm);

  const trace = hxx + hzz;
  const diff = Math.hypot(hxx - hzz, 2 * hxz);
  const k1 = 0.5 * (trace + diff);
  const k2 = 0.5 * (trace - diff);
  // Dominant principal curvature: negative = upward arch (Anticline), positive = downward trough (Syncline)
  const curvature = Math.abs(k1) >= Math.abs(k2) ? k1 : k2;

  let foldClass: FoldStructureType;
  if (dipAngleDeg < 4.5 && Math.abs(curvature) < 0.035) {
    foldClass = 'Horizontal Strata';
  } else if (curvature <= -0.035 && (dipAngleDeg < 22 || Math.abs(curvature) > 0.09)) {
    foldClass = 'Anticline Crest';
  } else if (curvature >= 0.035 && (dipAngleDeg < 22 || Math.abs(curvature) > 0.09)) {
    foldClass = 'Syncline Trough';
  } else {
    foldClass = 'Monocline Limb';
  }

  // Choose principal fold-profile transect direction perpendicular to fold axis
  let ax = 1;
  let az = 0;
  if (Math.abs(curvature) > 0.015) {
    // Eigenvector of Hessian corresponding to dominant eigenvalue `curvature`
    const vx = hxz;
    const vz = curvature - hxx;
    const vLen = Math.hypot(vx, vz);
    if (vLen > 1e-6) {
      ax = vx / vLen;
      az = vz / vLen;
    } else if (Math.abs(hzz) > Math.abs(hxx)) {
      ax = 0;
      az = 1;
    }
  } else if (gradMag > 1e-4) {
    ax = -dHdx / gradMag;
    az = -dHdz / gradMag;
  }

  const foldWavelengthKm = estimateFoldWavelengthKm(state, cx, cz, ax, az);

  // Fault throw & slip sense vector from local faultSlip and tectonic strain
  const faultSlip = sampleBilinear(state.faultSlip, N, cx, cz);
  const strain = sampleBilinear(state.strain, N, cx, cz);
  const faultMag = Math.abs(faultSlip);

  let sense: FaultSenseType = 'none';
  if (faultMag >= 0.05) {
    if (strain > 0.08 && faultSlip > 0) {
      sense = 'thrust';
    } else if (strain < -0.08 || faultSlip < 0) {
      sense = 'normal';
    } else {
      sense = 'strike-slip';
    }
  }

  // Fault slip azimuth follows steepest slip gradient if present, else local dip direction
  const fXp = sampleBilinear(state.faultSlip, N, cx + eps, cz);
  const fXm = sampleBilinear(state.faultSlip, N, cx - eps, cz);
  const fZp = sampleBilinear(state.faultSlip, N, cx, cz + eps);
  const fZm = sampleBilinear(state.faultSlip, N, cx, cz - eps);
  const dfX = fXp - fXm;
  const dfZ = fZp - fZm;
  const dfLen = Math.hypot(dfX, dfZ);
  const faultAzimuthDeg =
    dfLen > 1e-4 ? ((Math.atan2(dfX, -dfZ) * 180) / Math.PI + 360) % 360 : dipDirectionDeg;

  let verticalKm = 0;
  let horizontalKm = 0;
  if (sense === 'thrust') {
    const dipRad = (35 * Math.PI) / 180;
    verticalKm = faultMag * Math.sin(dipRad);
    horizontalKm = faultMag * Math.cos(dipRad);
  } else if (sense === 'normal') {
    const dipRad = (60 * Math.PI) / 180;
    verticalKm = -faultMag * Math.sin(dipRad);
    horizontalKm = faultMag * Math.cos(dipRad);
  } else if (sense === 'strike-slip') {
    verticalKm = faultMag * 0.12;
    horizontalKm = faultMag * 0.99;
  }

  const faultThrow: FaultThrowVector = {
    sense,
    magnitudeKm: faultMag,
    verticalKm,
    horizontalKm,
    azimuthDeg: faultAzimuthDeg,
  };

  const strikePad = String(Math.round(strikeAzimuthDeg) % 360).padStart(3, '0');
  const dipRounded = Math.round(dipAngleDeg);
  const notation =
    dipAngleDeg < 2.0
      ? '000° / 0° Flat'
      : `${strikePad}° / ${dipRounded}° ${azimuthToCardinal(dipDirectionDeg)}`;

  return {
    x: cx,
    z: cz,
    horizonElevationKm: hC,
    dipAngleDeg,
    dipDirectionDeg,
    strikeAzimuthDeg,
    curvature,
    foldClass,
    foldWavelengthKm,
    faultThrow,
    notation,
  };
}
