/**
 * Photonic Bench — Gradient-Index (GRIN) & Diffractive Optical Elements (DOE) Engine (M15)
 *
 * Implements:
 * - Exact 4th-order Runge-Kutta (RK4) eikonal ray integration through radial GRIN rod lenses:
 *     Parabolic profile: n(r, λ) = n0(λ) * (1 - 0.5 * g^2 * r^2)
 *     Hyperbolic-secant (Mikaelian) profile: n(r, λ) = n0(λ) * sech(g * r)
 *   using the Sharma–Kumar–Ghatak optical ray vector formulation:
 *     dr/dt = T,   dT/dt = n(r) * grad n(r),   |T| = n(r),   d(OPL)/dt = n(r)^2
 * - Exact 3D vector grating-equation Diffractive Optical Element (DOE / Fresnel phase-grating lens):
 *     Phi(r) = -(pi * m / (lambda0 * f0)) * r^2 + c4 * r^4
 *     n2 * d_perp' = n1 * d_perp + (lambda / 2pi) * grad_perp Phi(r)
 *   exhibiting exact wavelength-proportional negative dispersion (V_DOE = -3.453) opposite to glass.
 * - Exact paraxial ABCD ray-transfer matrices for both GRIN rods and thin DOE lenses.
 */

import { GlassId } from './glass';
import { CoatingPresetId } from './coatings';
import { NOMINAL_TEMPERATURE_C, thermalRefractiveIndex } from './thermal';

export type GrinProfile = 'parabolic' | 'sech';

export interface GrinElement {
  id: string;
  kind: 'grin';
  name: string;
  /** Axial position of flat front entrance face (mm) */
  z: number;
  /** Physical rod length along optical axis (mm) */
  length: number;
  /** Rod radial semi-diameter (mm) */
  apertureRadius: number;
  /** Radial gradient constant g (mm^-1); pitch P = 2*pi / g */
  gradientG: number;
  /** Radial refractive-index law: parabolic n0(1 - 0.5*g^2*r^2) or exact aberration-free sech(g*r) */
  profile: GrinProfile;
  /** Base optical glass material defining axial index n0(λ) via Sellmeier dispersion */
  glass: GlassId;
  /** Multi-layer thin-film coating preset on end faces */
  coatingPreset?: CoatingPresetId;
  coatingIndex: number;
  coatingThicknessNm: number;
  /** Optional manufacturing melt refractive index perturbation delta_n (M28 tolerancing) */
  indexOffset?: number;
}

export interface DoeElement {
  id: string;
  kind: 'doe';
  name: string;
  /** Axial position of substrate front face (mm) */
  z: number;
  /** Thin optical substrate thickness (mm) */
  thickness: number;
  /** Semi-diameter aperture (mm) */
  apertureRadius: number;
  /** Nominal focal length f0 (mm) at design wavelength λ0 and order m = +1 */
  designFocalLengthMm: number;
  /** Design blaze wavelength λ0 (nm), typically 550 nm */
  designWavelengthNm: number;
  /** Active diffraction order m (typically +1, supports -2..+2) */
  diffractionOrder: number;
  /** Optional 4th-order radial phase coefficient c4 (rad / mm^4) for spherical correction */
  asphericPhaseC4?: number;
  /** Optical substrate material (e.g., FUSED_SILICA or N-BK7) */
  glass: GlassId;
  /** Multi-layer thin-film coating preset */
  coatingPreset?: CoatingPresetId;
  coatingIndex: number;
  coatingThicknessNm: number;
  /** Optional manufacturing melt refractive index perturbation delta_n (M28 tolerancing) */
  indexOffset?: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface GrinIndexSample {
  n: number;
  /** n * dn/dx */
  nGradX: number;
  /** n * dn/dy */
  nGradY: number;
}

export interface GrinTraceOutput {
  /** Polyline vertices along the smoothly curved RK4 trajectory inside the GRIN rod */
  points: Vec3Like[];
  /** Unit ray direction just before exiting the GRIN medium */
  exitDir: Vec3Like;
  /** Local refractive index at exit point */
  exitIndex: number;
  /** Exact accumulated optical path length integral(n ds) inside the rod (mm) */
  oplMm: number;
  /** Total geometric arc length inside the rod (mm) */
  arcLengthMm: number;
  /** Which face/boundary terminated the internal trace */
  exitBoundary: 'back' | 'front' | 'wall';
}

export interface DoeDiffractionResult {
  dir: Vec3Like;
  evanescent: boolean;
  /** Scalar kinoform blaze diffraction efficiency eta_m(λ) in [0, 1] */
  efficiency: number;
}

const MIN_GRIN_INDEX = 1.05;

/**
 * Evaluates the radial refractive index n(r, λ) and optical force term n(r) * grad n(r)
 * for a GRIN rod lens at transverse coordinates (x, y).
 */
export function evaluateGrinIndex(
  grin: GrinElement,
  x: number,
  y: number,
  wavelengthNm: number,
  temperatureC = NOMINAL_TEMPERATURE_C
): GrinIndexSample {
  const dn = Number.isFinite(grin.indexOffset) ? Math.max(-0.25, Math.min(0.25, grin.indexOffset!)) : 0;
  const n0 = Math.max(MIN_GRIN_INDEX, thermalRefractiveIndex(grin.glass, wavelengthNm, temperatureC) + dn);
  const g = Math.max(0, Number.isFinite(grin.gradientG) ? grin.gradientG : 0);
  const r2 = x * x + y * y;

  if (g < 1e-8) {
    return { n: n0, nGradX: 0, nGradY: 0 };
  }

  if (grin.profile === 'sech') {
    const r = Math.sqrt(r2);
    const gr = Math.min(20, g * r);
    const coshGr = Math.cosh(gr);
    const sechGr = 1 / coshGr;
    const rawN = n0 * sechGr;
    if (rawN <= MIN_GRIN_INDEX) {
      return { n: MIN_GRIN_INDEX, nGradX: 0, nGradY: 0 };
    }
    // dn/dr = -n0 * g * sech(gr) * tanh(gr) = -n * g * tanh(gr)
    // (1/r) * dn/dr = -n * g^2 * (tanh(gr) / gr), smoothly -> -n0 * g^2 as r -> 0
    const sincH = gr > 1e-5 ? Math.tanh(gr) / gr : 1 - (gr * gr) / 3 + (2 * gr ** 4) / 15;
    const factor = -rawN * rawN * g * g * sincH;
    return {
      n: rawN,
      nGradX: factor * x,
      nGradY: factor * y,
    };
  }

  // Parabolic radial GRIN profile: n(r) = n0 * (1 - 0.5 * g^2 * r^2)
  const rawN = n0 * (1 - 0.5 * g * g * r2);
  if (rawN <= MIN_GRIN_INDEX) {
    return { n: MIN_GRIN_INDEX, nGradX: 0, nGradY: 0 };
  }
  // dn/dx = -n0 * g^2 * x  =>  n * dn/dx = -n * n0 * g^2 * x
  const factor = -rawN * n0 * g * g;
  return {
    n: rawN,
    nGradX: factor * x,
    nGradY: factor * y,
  };
}

/**
 * Exact full sinusoidal pitch length P = 2*pi / g (mm) of a radial GRIN rod.
 */
export function grinPitchMm(gradientG: number): number {
  return gradientG > 1e-8 ? (2 * Math.PI) / gradientG : Infinity;
}

/**
 * Exact paraxial ABCD ray-transfer matrix [[A, B], [C, D]] for a GRIN rod
 * in the optical direction-cosine convention [y, n*theta]^T.
 */
export function grinParaxialABCD(
  grin: GrinElement,
  wavelengthNm: number,
  temperatureC = NOMINAL_TEMPERATURE_C
): [number, number, number, number] {
  const dn = Number.isFinite(grin.indexOffset) ? Math.max(-0.25, Math.min(0.25, grin.indexOffset!)) : 0;
  const n0 = Math.max(MIN_GRIN_INDEX, thermalRefractiveIndex(grin.glass, wavelengthNm, temperatureC) + dn);
  const g = Math.max(0, Number.isFinite(grin.gradientG) ? grin.gradientG : 0);
  const L = Math.max(0.05, Number.isFinite(grin.length) ? grin.length : 0.05);
  if (g < 1e-7) {
    return [1, L / n0, 0, 1];
  }
  const gl = g * L;
  const cosGL = Math.cos(gl);
  const sinGL = Math.sin(gl);
  return [cosGL, sinGL / (n0 * g), -n0 * g * sinGL, cosGL];
}

/**
 * Integrates a 3D ray inside a radial GRIN rod lens using exact 4th-order Runge-Kutta (RK4)
 * on the Sharma–Kumar–Ghatak eikonal ODE:
 *   dr/dt = T,   dT/dt = n(r) * grad n(r),   with |T| = n(r) and d(OPL)/dt = n(r)^2.
 *
 * Returns smoothly curving polyline vertices from entry point to exact exit face or wall crossing.
 */
export function traceGrinRodRK4(
  grin: GrinElement,
  entryPoint: Vec3Like,
  entryDirInside: Vec3Like,
  wavelengthNm: number,
  options?: { stepMm?: number; maxSteps?: number; temperatureC?: number }
): GrinTraceOutput {
  const tempC = options?.temperatureC ?? NOMINAL_TEMPERATURE_C;
  const zFront = grin.z;
  const zBack = grin.z + grin.length;
  const rMaxSq = grin.apertureRadius * grin.apertureRadius;

  const initSample = evaluateGrinIndex(grin, entryPoint.x, entryPoint.y, wavelengthNm, tempC);
  const dirLen = Math.hypot(entryDirInside.x, entryDirInside.y, entryDirInside.z) || 1;
  const dx0 = entryDirInside.x / dirLen;
  const dy0 = entryDirInside.y / dirLen;
  const dz0 = entryDirInside.z / dirLen;

  let rx = entryPoint.x;
  let ry = entryPoint.y;
  let rz = entryPoint.z;

  // Optical ray vector T = n(r) * unit_dir
  let tx = initSample.n * dx0;
  let ty = initSample.n * dy0;
  let tz = initSample.n * dz0;

  // Target physical step ds (mm); convert to optical parameter step dt = ds / n0
  const n0 = thermalRefractiveIndex(grin.glass, wavelengthNm, tempC);
  const targetDs = options?.stepMm ?? Math.min(0.85, Math.max(0.25, grin.length / 36));
  const dt = targetDs / Math.max(1.0, n0);
  const maxSteps = options?.maxSteps ?? Math.max(160, Math.ceil((grin.length * 4) / targetDs));

  const points: Vec3Like[] = [{ x: rx, y: ry, z: rz }];
  let oplMm = 0;
  let arcLengthMm = 0;
  let exitBoundary: 'back' | 'front' | 'wall' = 'back';

  const rk4Step = (
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    h: number
  ) => {
    // Stage 1
    const s1 = evaluateGrinIndex(grin, x, y, wavelengthNm, tempC);
    const k1x = vx;
    const k1y = vy;
    const k1z = vz;
    const l1x = s1.nGradX;
    const l1y = s1.nGradY;

    // Stage 2
    const x2 = x + 0.5 * h * k1x;
    const y2 = y + 0.5 * h * k1y;
    const vx2 = vx + 0.5 * h * l1x;
    const vy2 = vy + 0.5 * h * l1y;
    const s2 = evaluateGrinIndex(grin, x2, y2, wavelengthNm, tempC);
    const k2x = vx2;
    const k2y = vy2;
    const k2z = vz;
    const l2x = s2.nGradX;
    const l2y = s2.nGradY;

    // Stage 3
    const x3 = x + 0.5 * h * k2x;
    const y3 = y + 0.5 * h * k2y;
    const vx3 = vx + 0.5 * h * l2x;
    const vy3 = vy + 0.5 * h * l2y;
    const s3 = evaluateGrinIndex(grin, x3, y3, wavelengthNm, tempC);
    const k3x = vx3;
    const k3y = vy3;
    const k3z = vz;
    const l3x = s3.nGradX;
    const l3y = s3.nGradY;

    // Stage 4
    const x4 = x + h * k3x;
    const y4 = y + h * k3y;
    const vx4 = vx + h * l3x;
    const vy4 = vy + h * l3y;
    const s4 = evaluateGrinIndex(grin, x4, y4, wavelengthNm, tempC);
    const k4x = vx4;
    const k4y = vy4;
    const k4z = vz;
    const l4x = s4.nGradX;
    const l4y = s4.nGradY;

    const nx = x + (h / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
    const ny = y + (h / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);
    const nz = z + (h / 6) * (k1z + 2 * k2z + 2 * k3z + k4z);
    const nvx = vx + (h / 6) * (l1x + 2 * l2x + 2 * l3x + l4x);
    const nvy = vy + (h / 6) * (l1y + 2 * l2y + 2 * l3y + l4y);
    const nvz = vz;

    // Simpson's rule for exact OPL = integral(n^2 dt) and geometric arc length = integral(|T| dt)
    const dOpl = (h / 6) * (s1.n * s1.n + 2 * s2.n * s2.n + 2 * s3.n * s3.n + s4.n * s4.n);
    const dArc = Math.hypot(nx - x, ny - y, nz - z);

    return { nx, ny, nz, nvx, nvy, nvz, dOpl, dArc };
  };

  for (let step = 0; step < maxSteps; step++) {
    const next = rk4Step(rx, ry, rz, tx, ty, tz, dt);

    // Check back face exit crossing (z >= zBack)
    if (next.nz >= zBack && tz > 1e-9) {
      const frac = Math.max(0, Math.min(1, (zBack - rz) / Math.max(1e-12, next.nz - rz)));
      const sub = rk4Step(rx, ry, rz, tx, ty, tz, dt * frac);
      rx = sub.nx;
      ry = sub.ny;
      rz = zBack;
      tx = sub.nvx;
      ty = sub.nvy;
      tz = sub.nvz;
      oplMm += sub.dOpl;
      arcLengthMm += sub.dArc;
      points.push({ x: rx, y: ry, z: rz });
      exitBoundary = 'back';
      break;
    }

    // Check front face exit crossing (ray traveling backward: z <= zFront)
    if (next.nz <= zFront && tz < -1e-9) {
      const frac = Math.max(0, Math.min(1, (rz - zFront) / Math.max(1e-12, rz - next.nz)));
      const sub = rk4Step(rx, ry, rz, tx, ty, tz, dt * frac);
      rx = sub.nx;
      ry = sub.ny;
      rz = zFront;
      tx = sub.nvx;
      ty = sub.nvy;
      tz = sub.nvz;
      oplMm += sub.dOpl;
      arcLengthMm += sub.dArc;
      points.push({ x: rx, y: ry, z: rz });
      exitBoundary = 'front';
      break;
    }

    // Check cylindrical aperture wall crossing (r > apertureRadius)
    const nextR2 = next.nx * next.nx + next.ny * next.ny;
    if (nextR2 > rMaxSq) {
      const rCur = Math.hypot(rx, ry);
      const rNext = Math.sqrt(nextR2);
      const frac = Math.max(
        0,
        Math.min(1, (grin.apertureRadius - rCur) / Math.max(1e-12, rNext - rCur))
      );
      const sub = rk4Step(rx, ry, rz, tx, ty, tz, dt * frac);
      rx = sub.nx;
      ry = sub.ny;
      rz = sub.nz;
      tx = sub.nvx;
      ty = sub.nvy;
      tz = sub.nvz;
      oplMm += sub.dOpl;
      arcLengthMm += sub.dArc;
      points.push({ x: rx, y: ry, z: rz });
      exitBoundary = 'wall';
      break;
    }

    rx = next.nx;
    ry = next.ny;
    rz = next.nz;
    tx = next.nvx;
    ty = next.nvy;
    tz = next.nvz;
    oplMm += next.dOpl;
    arcLengthMm += next.dArc;
    points.push({ x: rx, y: ry, z: rz });
  }

  const exitSample = evaluateGrinIndex(grin, rx, ry, wavelengthNm, tempC);
  const tNorm = Math.hypot(tx, ty, tz) || 1;
  return {
    points,
    exitDir: { x: tx / tNorm, y: ty / tNorm, z: tz / tNorm },
    exitIndex: exitSample.n,
    oplMm,
    arcLengthMm,
    exitBoundary,
  };
}

// ============================================================================
// Diffractive Optical Element (DOE / Fresnel Phase-Grating Lens)
// ============================================================================

/**
 * Exact optical power phi(λ) = m * λ / (f0 * λ0) (mm^-1) of a phase-grating DOE.
 * Longer wavelengths diffract MORE strongly -> f(λ) = f0 * λ0 / (m * λ).
 */
export function doeOpticalPower(doe: DoeElement, wavelengthNm: number): number {
  if (!Number.isFinite(doe.designFocalLengthMm) || Math.abs(doe.designFocalLengthMm) < 1e-4) {
    return 0;
  }
  const order = doe.diffractionOrder === 0 ? 1 : doe.diffractionOrder;
  const wl0 = Math.max(200, doe.designWavelengthNm);
  return (order * wavelengthNm) / (doe.designFocalLengthMm * wl0);
}

/**
 * Exact wavelength-dependent focal length f(λ) = 1 / phi(λ) (mm) of a DOE lens.
 */
export function doeFocalLengthMm(doe: DoeElement, wavelengthNm: number): number {
  const phi = doeOpticalPower(doe, wavelengthNm);
  return Math.abs(phi) > 1e-9 ? 1 / phi : Infinity;
}

/**
 * Effective Abbe number of a diffractive optical element:
 *   V_DOE = λ_d / (λ_F - λ_C) = 587.56 / (486.13 - 656.27) ≈ -3.4534
 * Negative sign is opposite to every refractive optical glass, enabling ultra-compact hybrid achromats!
 */
export function doeAbbeNumber(): number {
  return 587.56 / (486.13 - 656.27);
}

/**
 * Scalar blazed kinoform diffraction efficiency eta_m(λ) = sinc^2(m - λ0 / λ) in [0, 1].
 * Equals 1.0 at design wavelength λ0 for m = +1.
 */
export function doeDiffractionEfficiency(doe: DoeElement, wavelengthNm: number): number {
  const m = Math.abs(doe.diffractionOrder === 0 ? 1 : doe.diffractionOrder);
  const delta = m - doe.designWavelengthNm / Math.max(100, wavelengthNm);
  if (Math.abs(delta) < 1e-6) return 1.0;
  const x = Math.PI * delta;
  const sinc = Math.sin(x) / x;
  return Math.min(1, Math.max(0.05, sinc * sinc));
}

/**
 * Applies the exact 3D vector grating equation across a planar DOE surface:
 *   n2 * d_x' = n1 * d_x + K_x(x, y)
 *   n2 * d_y' = n1 * d_y + K_y(x, y)
 * where K = (λ / 2π) * grad_perp Phi(x, y) = -phi(λ) * (x, y) + (λ / 2π) * 4 * c4 * r^2 * (x, y).
 */
export function diffractRayThroughDOE(
  doe: DoeElement,
  hitPoint: Vec3Like,
  incidentDir: Vec3Like,
  n1: number,
  n2: number,
  wavelengthNm: number
): DoeDiffractionResult {
  const phi = doeOpticalPower(doe, wavelengthNm);
  const c4 = doe.asphericPhaseC4 ?? 0;
  const r2 = hitPoint.x * hitPoint.x + hitPoint.y * hitPoint.y;
  const lambdaMm = wavelengthNm * 1e-6;

  // Radial phase gradient factor: K_perp = (-phi + (lambda / 2pi) * 4 * c4 * r^2) * (x, y)
  const asphTerm = c4 !== 0 ? (lambdaMm / (2 * Math.PI)) * 4 * c4 * r2 : 0;
  const kScale = -phi + asphTerm;

  // Forward-traveling rays receive +K; backward-traveling rays receive +K as well on same physical grating
  const kx = kScale * hitPoint.x;
  const ky = kScale * hitPoint.y;

  const dxOut = (n1 * incidentDir.x + kx) / Math.max(1e-6, n2);
  const dyOut = (n1 * incidentDir.y + ky) / Math.max(1e-6, n2);
  const sin2 = dxOut * dxOut + dyOut * dyOut;

  if (sin2 >= 1.0 - 1e-9) {
    return {
      dir: { x: incidentDir.x, y: incidentDir.y, z: -incidentDir.z },
      evanescent: true,
      efficiency: 0,
    };
  }

  const dzSign = incidentDir.z >= 0 ? 1 : -1;
  const dzOut = dzSign * Math.sqrt(Math.max(0, 1 - sin2));
  return {
    dir: { x: dxOut, y: dyOut, z: dzOut },
    evanescent: false,
    efficiency: doeDiffractionEfficiency(doe, wavelengthNm),
  };
}

/**
 * Computes Fresnel zone radii r_k (mm) for visualizing authentic quadratically-spaced
 * kinoform micro-relief rings on a DOE element.
 */
export function computeDoeZoneRadii(doe: DoeElement, maxZones = 18): number[] {
  const fAbs = Math.abs(doe.designFocalLengthMm);
  if (fAbs < 1e-3) return [];
  const radii: number[] = [];
  // Scaled visual zone period (representing multiple physical Fresnel zones per graphic tooth)
  const rMax = doe.apertureRadius;
  const stepFactor = (rMax * rMax) / maxZones;
  for (let k = 1; k <= maxZones; k++) {
    const rk = Math.sqrt(k * stepFactor);
    if (rk <= rMax) radii.push(rk);
  }
  return radii;
}
