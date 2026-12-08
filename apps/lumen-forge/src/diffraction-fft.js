/**
 * LumenForge — Wave-Optics 2D Cooley-Tukey Radix-2 FFT Diffraction Engine (M13)
 *
 * Implements genuine physical wave optics on 64×64 / 128×128 complex pupil grids:
 * - Pure-JS double-precision Cooley-Tukey Radix-2 1D & 2D FFT (forward & inverse, Parseval-exact)
 * - Exact Generalized Pupil Function:
 *     P(u, v) = A(u, v) * exp(i * (2π / λ) * W(u, v))
 *   where:
 *   • A(u, v) is the exact anti-aliased N-blade polygonal iris stop (5–13 blades),
 *     circular aperture, or catadioptric annular central-obstruction aperture
 *   • W(u, v) is the real Optical Path Difference (OPD) wavefront error traced via exact
 *     3D OPL ray tracing through the optical system and decomposed into 16 orthonormal
 *     Noll Zernike polynomials (defocus, astigmatism, coma, primary/secondary spherical, trefoil)
 * - Exact Fraunhofer Diffraction Point Spread Function: PSF = |ℱ{P(u, v)}|^2
 *   producing textbook Airy disk rings (first null 1.2197 λ f/#) and dramatic N-point / 2N-point
 *   polygonal starburst diffraction spikes with physical chromatic dispersion across RGB wavelengths
 * - Strehl Ratio S = PSF_peak / PSF_ideal, Maréchal approximation exp(-(2π σ_W)^2),
 *   Wavefront RMS (λ) & PV (λ), Airy Radius (μm), Wave-Optics Diffraction MTF |ℱ{PSF}|,
 *   and Stopped-Down Diffraction-Limit comparison
 * - Scientific Dark-Lab Canvas Renderers for the 2D Log-Stretched Polychromatic PSF,
 *   Pupil Wavefront OPD Interferogram Phase Map, and Wave-Optics MTF comparison plot
 */

import { FRAUNHOFER, wavelengthToRGB, linearToSRGBChannel } from './sellmeier.js';
import { computeParaxialABCD } from './sensor.js';
import {
  compileOpticalSystem3D,
  generateHexapolarPupil,
  findChiefRayAim,
  traceSingleRay3D,
} from './skew-raytracer.js';

export const AIRY_FIRST_NULL_FACTOR = 1.2196698912665045; // First zero of J_1(pi * x)

const _fftPlanCache = new Map();

/**
 * Build and cache bit-reversal permutation and twiddle tables for power-of-2 length N.
 */
function _getFFTPlan(n) {
  let plan = _fftPlanCache.get(n);
  if (plan) return plan;

  if (n < 2 || (n & (n - 1)) !== 0) {
    throw new Error(`FFT size must be a power of 2 >= 2, got ${n}`);
  }

  const bits = Math.round(Math.log2(n));
  const bitRev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const half = n >> 1;
  const cosTable = new Float64Array(half);
  const sinTable = new Float64Array(half);
  const twoPiOverN = (2 * Math.PI) / n;
  for (let k = 0; k < half; k++) {
    const ang = twoPiOverN * k;
    cosTable[k] = Math.cos(ang);
    sinTable[k] = Math.sin(ang);
  }

  plan = { n, bits, bitRev, cosTable, sinTable };
  _fftPlanCache.set(n, plan);
  return plan;
}

/**
 * In-place 1D Cooley-Tukey Radix-2 FFT (double precision).
 * Forward:  X[k] = sum_{n=0}^{N-1} x[n] * exp(-i * 2π * k * n / N)
 * Inverse:  x[n] = (1/N) * sum_{k=0}^{N-1} X[k] * exp(+i * 2π * k * n / N)
 *
 * @param {Float64Array} re - Real part array (modified in-place)
 * @param {Float64Array} im - Imaginary part array (modified in-place)
 * @param {boolean} inverse - If true, computes inverse FFT with 1/N normalization
 */
export function fft1D(re, im, inverse = false) {
  const n = re.length;
  if (n <= 1) return;
  const { bitRev, cosTable, sinTable } = _getFFTPlan(n);

  // Bit-reversal permutation
  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }

  const sinSign = inverse ? 1 : -1;

  for (let size = 2; size <= n; size <<= 1) {
    const halfSize = size >> 1;
    const tableStep = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < halfSize; j++, k += tableStep) {
        const wr = cosTable[k];
        const wi = sinSign * sinTable[k];
        const idx1 = i + j;
        const idx2 = idx1 + halfSize;
        const tRe = wr * re[idx2] - wi * im[idx2];
        const tIm = wr * im[idx2] + wi * re[idx2];
        re[idx2] = re[idx1] - tRe;
        im[idx2] = im[idx1] - tIm;
        re[idx1] += tRe;
        im[idx1] += tIm;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * In-place 2D Cooley-Tukey Radix-2 FFT on row-major Float64Arrays of size width * height.
 * Satisfies Parseval's Theorem:
 *   sum |x[u,v]|^2 = (1 / (width * height)) * sum |X[kx,ky]|^2
 * and exact invertibility: IFFT2D(FFT2D(x)) === x to < 1e-13.
 */
export function fft2D(re, im, width, height = width, inverse = false) {
  const rowRe = new Float64Array(width);
  const rowIm = new Float64Array(width);

  // Transform all rows
  for (let y = 0; y < height; y++) {
    const off = y * width;
    for (let x = 0; x < width; x++) {
      rowRe[x] = re[off + x];
      rowIm[x] = im[off + x];
    }
    fft1D(rowRe, rowIm, inverse);
    for (let x = 0; x < width; x++) {
      re[off + x] = rowRe[x];
      im[off + x] = rowIm[x];
    }
  }

  const colRe = new Float64Array(height);
  const colIm = new Float64Array(height);

  // Transform all columns
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      colRe[y] = re[idx];
      colIm[y] = im[idx];
    }
    fft1D(colRe, colIm, inverse);
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      re[idx] = colRe[y];
      im[idx] = colIm[y];
    }
  }
}

/**
 * Shift zero-frequency (DC) component from (0, 0) to center (width/2, height/2).
 */
export function fftShift2D(src, width, height = width) {
  const dst = new Float64Array(width * height);
  const hw = width >> 1;
  const hh = height >> 1;
  for (let y = 0; y < height; y++) {
    const sy = (y + hh) % height;
    const dstOff = y * width;
    const srcOff = sy * width;
    for (let x = 0; x < width; x++) {
      const sx = (x + hw) % width;
      dst[dstOff + x] = src[srcOff + sx];
    }
  }
  return dst;
}

// ── Orthonormal Noll Zernike Polynomials (Z1..Z16) ─────────────────────────
const SQRT3 = Math.sqrt(3);
const SQRT5 = Math.sqrt(5);
const SQRT6 = Math.sqrt(6);
const SQRT7 = Math.sqrt(7);
const SQRT8 = Math.sqrt(8);
const SQRT10 = Math.sqrt(10);
const SQRT12 = Math.sqrt(12);

export const ZERNIKE_NAMES = [
  'Piston',
  'Tilt Y',
  'Tilt X',
  'Defocus',
  'Astig 45°',
  'Astig 0°',
  'Coma S',
  'Coma T',
  'Trefoil 45°',
  'Trefoil 0°',
  'Spherical 1°',
  'Astig 2° (0°)',
  'Astig 2° (45°)',
  'Coma 2° T',
  'Coma 2° S',
  'Spherical 2°',
];

/**
 * Evaluate the first 16 orthonormal Noll Zernike polynomials on the unit disk (u, v).
 * u = tangential (y) normalized pupil coordinate, v = sagittal (z) normalized pupil coordinate.
 * Normalization: (1/π) ∬_{ρ≤1} Z_j(u,v) Z_k(u,v) du dv = δ_{jk}.
 */
export function evaluateZernikeBasis(u, v, out = null) {
  const z = out || new Float64Array(16);
  const u2 = u * u;
  const v2 = v * v;
  const r2 = u2 + v2;
  const r4 = r2 * r2;
  const r6 = r4 * r2;

  z[0] = 1.0;                                                // Z1: Piston
  z[1] = 2.0 * u;                                            // Z2: Tangential Tilt
  z[2] = 2.0 * v;                                            // Z3: Sagittal Tilt
  z[3] = SQRT3 * (2.0 * r2 - 1.0);                           // Z4: Defocus
  z[4] = SQRT6 * (2.0 * u * v);                              // Z5: Oblique Astigmatism (45°)
  z[5] = SQRT6 * (u2 - v2);                                  // Z6: Vertical/Horizontal Astigmatism (0°)
  z[6] = SQRT8 * (3.0 * r2 - 2.0) * v;                       // Z7: Sagittal Coma
  z[7] = SQRT8 * (3.0 * r2 - 2.0) * u;                       // Z8: Tangential Coma
  z[8] = SQRT8 * (3.0 * u2 * v - v2 * v);                    // Z9: Oblique Trefoil
  z[9] = SQRT8 * (u2 * u - 3.0 * u * v2);                    // Z10: Vertical Trefoil
  z[10] = SQRT5 * (6.0 * r4 - 6.0 * r2 + 1.0);               // Z11: Primary Spherical
  z[11] = SQRT10 * (4.0 * r2 - 3.0) * (u2 - v2);             // Z12: Secondary Astigmatism (0°)
  z[12] = SQRT10 * (4.0 * r2 - 3.0) * (2.0 * u * v);         // Z13: Secondary Astigmatism (45°)
  z[13] = SQRT12 * (10.0 * r4 - 12.0 * r2 + 3.0) * u;        // Z14: Secondary Tangential Coma
  z[14] = SQRT12 * (10.0 * r4 - 12.0 * r2 + 3.0) * v;        // Z15: Secondary Sagittal Coma
  z[15] = SQRT7 * (20.0 * r6 - 30.0 * r4 + 12.0 * r2 - 1.0); // Z16: Secondary Spherical
  return z;
}

/**
 * Evaluate wavefront OPD W(u, v) in wavelengths from orthonormal Noll Zernike coefficients.
 * @param {number} u - Tangential pupil coordinate
 * @param {number} v - Sagittal pupil coordinate
 * @param {ArrayLike<number>} coeffs - Array of up to 16 Zernike coefficients (waves)
 * @param {boolean} includePistonTilt - Include Z1..Z3 (default false so PSF stays centered)
 */
export function evaluateZernikeOPD(u, v, coeffs, includePistonTilt = false, scratch = null) {
  if (!coeffs || coeffs.length === 0) return 0;
  const basis = evaluateZernikeBasis(u, v, scratch);
  const start = includePistonTilt ? 0 : 3;
  const len = Math.min(coeffs.length, basis.length);
  let sum = 0;
  for (let i = start; i < len; i++) {
    const c = coeffs[i];
    if (c) sum += c * basis[i];
  }
  return sum;
}

/**
 * Solve small symmetric positive-definite linear system A x = b via Gaussian elimination with partial pivoting.
 */
function _diffSolveLinearSystem(A, b, n) {
  const M = new Float64Array(n * n);
  const rhs = new Float64Array(n);
  M.set(A);
  rhs.set(b);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col * n + col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row * n + col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = row;
      }
    }
    if (maxAbs < 1e-14) continue;
    if (pivotRow !== col) {
      for (let k = col; k < n; k++) {
        const tmp = M[col * n + k];
        M[col * n + k] = M[pivotRow * n + k];
        M[pivotRow * n + k] = tmp;
      }
      const tr = rhs[col];
      rhs[col] = rhs[pivotRow];
      rhs[pivotRow] = tr;
    }
    const diag = M[col * n + col];
    for (let row = col + 1; row < n; row++) {
      const factor = M[row * n + col] / diag;
      if (factor === 0) continue;
      for (let k = col; k < n; k++) {
        M[row * n + k] -= factor * M[col * n + k];
      }
      rhs[row] -= factor * rhs[col];
    }
  }

  const x = new Float64Array(n);
  for (let row = n - 1; row >= 0; row--) {
    let s = rhs[row];
    for (let k = row + 1; k < n; k++) {
      s -= M[row * n + k] * x[k];
    }
    const diag = M[row * n + row];
    x[row] = Math.abs(diag) > 1e-14 ? s / diag : 0;
  }
  return x;
}

/**
 * Fit orthonormal Zernike polynomial coefficients (Z1..Z_m) to traced pupil OPD samples.
 * Uses weighted least squares with mild Tikhonov damping for vignetted/sparse off-axis pupils.
 */
export function fitZernikeWavefront(samples, numTerms = 16) {
  const m = Math.max(4, Math.min(16, numTerms));
  const coeffs = new Float64Array(16);
  if (!samples || samples.length < 6) {
    return coeffs;
  }

  // Adaptive order reduction when pupil is heavily vignetted
  const effM = samples.length >= 24 ? m : (samples.length >= 14 ? Math.min(11, m) : Math.min(6, m));
  const AtA = new Float64Array(effM * effM);
  const Atb = new Float64Array(effM);
  const basis = new Float64Array(16);

  for (let s = 0; s < samples.length; s++) {
    const pt = samples[s];
    const w = Math.max(1e-4, pt.weight ?? 1.0);
    evaluateZernikeBasis(pt.u, pt.v, basis);
    const y = pt.opdWaves;
    for (let i = 0; i < effM; i++) {
      const wbi = w * basis[i];
      Atb[i] += wbi * y;
      for (let j = i; j < effM; j++) {
        AtA[i * effM + j] += wbi * basis[j];
      }
    }
  }

  // Symmetrize + tiny Tikhonov regularization for numerical conditioning
  const reg = 1e-7 * samples.length;
  for (let i = 0; i < effM; i++) {
    AtA[i * effM + i] += i >= 11 ? reg * 4 : reg;
    for (let j = 0; j < i; j++) {
      AtA[i * effM + j] = AtA[j * effM + i];
    }
  }

  const solved = _diffSolveLinearSystem(AtA, Atb, effM);
  for (let i = 0; i < effM; i++) {
    coeffs[i] = Number.isFinite(solved[i]) ? solved[i] : 0;
  }
  return coeffs;
}

// ── Aperture Transmission Geometry A(u, v) ─────────────────────────────────

/**
 * Exact point-in-aperture test in normalized pupil coordinates (u, v).
 * - 'circle': unit disk rho <= 1
 * - 'polygon': regular N-blade iris inscribed in unit circle (inradius = cos(π/N)), blades in [5..13]
 * - 'annular': catadioptric / reflex annular pupil with central obstruction eps <= rho <= 1
 * Optional `centralObstruction` (0..0.75) applies to any aperture shape!
 */
export function isPointInsidePupilAperture(u, v, options = {}) {
  const shape = options.apertureShape || 'polygon';
  const blades = Math.max(5, Math.min(13, Math.round(options.blades ?? 9)));
  const rotationRad = options.rotationRad ?? 0;
  const obstruction = Math.max(
    0,
    Math.min(0.75, options.centralObstruction ?? (shape === 'annular' ? 0.36 : 0))
  );

  const rho2 = u * u + v * v;
  if (rho2 > 1.0000001) return false;
  if (obstruction > 1e-6 && rho2 < obstruction * obstruction) return false;

  if (shape === 'circle' || shape === 'annular') {
    return rho2 <= 1.0;
  }

  // Regular N-blade polygonal iris (inscribed in unit circle so circumradius = 1.0)
  const sector = (2 * Math.PI) / blades;
  const halfSector = sector * 0.5;
  const inradius = Math.cos(halfSector);
  const rho = Math.sqrt(rho2);
  if (rho <= inradius) return true;

  let phi = Math.atan2(v, u) - rotationRad;
  let shifted = ((phi + halfSector) % sector + sector) % sector - halfSector;
  return rho * Math.cos(shifted) <= inradius;
}

/**
 * Anti-aliased subpixel-sampled aperture transmission A(u, v) in [0, 1].
 * Uses fast interior/exterior early-out and 4×4 stratified supersampling only on edge pixels.
 */
export function sampleApertureTransmission(u, v, pixelStepUV, options = {}) {
  const rho = Math.hypot(u, v);
  const margin = pixelStepUV * 0.85;
  const shape = options.apertureShape || 'polygon';
  const blades = Math.max(5, Math.min(13, Math.round(options.blades ?? 9)));
  const obstruction = Math.max(
    0,
    Math.min(0.75, options.centralObstruction ?? (shape === 'annular' ? 0.36 : 0))
  );

  // Fast reject far outside unit circle
  if (rho > 1.0 + margin) return 0.0;
  // Fast reject deep inside central obstruction
  if (obstruction > 1e-6 && rho < obstruction - margin) return 0.0;

  // Fast accept deep inside inscribed circle (away from outer edge & central obstruction)
  const safeInner = shape === 'polygon' ? Math.cos(Math.PI / blades) : 1.0;
  if (rho < safeInner - margin && (obstruction <= 1e-6 || rho > obstruction + margin)) {
    return 1.0;
  }

  // 4×4 subpixel supersampling on boundary pixels for crisp starbursts & exact Airy nulls
  const sub = 4;
  const invSub = 1 / sub;
  let hits = 0;
  for (let sy = 0; sy < sub; sy++) {
    const du = ((sy + 0.5) * invSub - 0.5) * pixelStepUV;
    for (let sx = 0; sx < sub; sx++) {
      const dv = ((sx + 0.5) * invSub - 0.5) * pixelStepUV;
      if (isPointInsidePupilAperture(u + du, v + dv, options)) {
        hits++;
      }
    }
  }
  return hits / (sub * sub);
}

// ── Exact 3D OPL Wavefront Tracing from LumenForge Optical Systems ─────────

/**
 * Trace exact 3D hexapolar OPL rays through the optical system and compute the physical
 * Hopkins reference-sphere Optical Path Difference W(u, v) in wavelengths.
 *
 * Reference sphere centered at image point P0 = (sensorX, chiefY, chiefZ) with radius
 * R_ref = ||Q_chief - P0||. Using cancellation-free identity:
 *   L_ref = OPL_to_Q + t_closest + h_perp^2 / (R_ref + sqrt(R_ref^2 - h_perp^2))
 *   OPD(u, v) = (L_ref(u, v) - L_ref(0, 0)) / lambda_mm   [in waves]
 *
 * @param {Array} elements - LumenForge optical elements
 * @param {Object} options
 */
export function traceSystemWavefrontOPD(elements, options = {}) {
  const wavelength = options.wavelength ?? FRAUNHOFER.d;
  const lambdaMm = wavelength * 1e-6;
  const fieldAngleDeg = options.fieldAngleDeg ?? 0;
  const sensorX = options.sensorX ?? 100;
  const source = options.source ?? {};
  const rings = options.rings ?? 5; // 91 hexapolar rays across pupil
  const pupilScale = Math.max(0.08, Math.min(1.0, options.pupilScale ?? 1.0));
  const surfaces = options.surfaces ?? compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: false,
  });

  const aim = findChiefRayAim(elements, surfaces, fieldAngleDeg, source, wavelength);
  const effPupilRadius = Math.max(0.5, aim.pupilRadius * pupilScale);
  const theta = (fieldAngleDeg * Math.PI) / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);

  // Trace reference chief ray (u=0, v=0) with stops ignored so reference point P0 always exists
  const chiefRes = traceSingleRay3D(
    { ox: aim.startX, oy: aim.chiefY0, oz: 0, dx, dy, dz: 0, wavelength, intensity: 1.0 },
    surfaces,
    { sensorX, sensorHalfHeight: 260, ignoreStops: true, trackOPL: true, maxBounces: 18 }
  );

  if (!aim.hasAxialOptics || !chiefRes.sensorHit || !chiefRes.exitSurface) {
    return {
      valid: false,
      wavelength,
      fieldAngleDeg,
      pupilRadius: effPupilRadius,
      samples: [],
      zernikeCoeffs: new Float64Array(16),
      rmsWaves: 0,
      pvWaves: 0,
      aberrations: { defocus: 0, astigmatism: 0, coma: 0, spherical: 0 },
    };
  }

  // Reference image point P0 on the sensor plane
  const p0x = chiefRes.sensorHit.x;
  const p0y = chiefRes.sensorHit.y;
  const p0z = chiefRes.sensorHit.z;

  // Reference sphere radius R_ref = distance from chief exit surface to P0
  const ce = chiefRes.exitSurface;
  const rRef = Math.max(10.0, Math.hypot(ce.x - p0x, ce.y - p0y, ce.z - p0z));

  const computeSphereOPL = (rayRes) => {
    const ex = rayRes.exitSurface;
    if (!ex) return null;
    const vx = ex.x - p0x;
    const vy = ex.y - p0y;
    const vz = ex.z - p0z;
    const tClosest = -(vx * ex.dx + vy * ex.dy + vz * ex.dz);
    const px = vx + tClosest * ex.dx;
    const py = vy + tClosest * ex.dy;
    const pz = vz + tClosest * ex.dz;
    const hPerp2 = px * px + py * py + pz * pz;
    const disc = rRef * rRef - hPerp2;
    const sphereCorr = disc >= 0
      ? hPerp2 / (rRef + Math.sqrt(disc))
      : hPerp2 / (2 * rRef);
    return ex.opl + tClosest + sphereCorr;
  };

  const chiefLRef = computeSphereOPL(chiefRes);
  if (!Number.isFinite(chiefLRef)) {
    return {
      valid: false,
      wavelength,
      fieldAngleDeg,
      pupilRadius: effPupilRadius,
      samples: [],
      zernikeCoeffs: new Float64Array(16),
      rmsWaves: 0,
      pvWaves: 0,
      aberrations: { defocus: 0, astigmatism: 0, coma: 0, spherical: 0 },
    };
  }

  const pupilPts = generateHexapolarPupil(rings);
  const samples = [];

  for (let i = 0; i < pupilPts.length; i++) {
    const p = pupilPts[i];
    const py = p.u * effPupilRadius;
    const pz = p.v * effPupilRadius;
    const ox = aim.startX - py * dy;
    const oy = aim.chiefY0 + py * dx;
    const oz = pz;

    const res = traceSingleRay3D(
      { ox, oy, oz, dx, dy, dz: 0, wavelength, intensity: 1.0 },
      surfaces,
      { sensorX, sensorHalfHeight: 240, trackOPL: true, maxBounces: 18 }
    );

    if (res.vignetted || !res.sensorHit || !res.exitSurface) continue;
    const lRef = computeSphereOPL(res);
    if (!Number.isFinite(lRef)) continue;

    // Positive W means wavefront phase lags relative to chief ray
    const opdWaves = (chiefLRef - lRef) / lambdaMm;
    if (!Number.isFinite(opdWaves) || Math.abs(opdWaves) > 50000) continue;

    samples.push({
      u: p.u,
      v: p.v,
      rho: p.rho,
      opdWaves,
      weight: Math.max(0.1, res.sensorHit.intensity),
    });
  }

  const zernikeCoeffs = fitZernikeWavefront(samples, 16);

  // Compute exact RMS and PV over the unit disk from fitted Zernikes (piston & tilt removed)
  let sumSq = 0;
  for (let i = 3; i < 16; i++) {
    sumSq += zernikeCoeffs[i] * zernikeCoeffs[i];
  }
  const rmsWaves = Math.sqrt(sumSq);

  // Measure PV over sampled points (piston & tilt removed)
  let minW = Infinity;
  let maxW = -Infinity;
  const scratch = new Float64Array(16);
  for (let i = 0; i < samples.length; i++) {
    const wVal = evaluateZernikeOPD(samples[i].u, samples[i].v, zernikeCoeffs, false, scratch);
    if (wVal < minW) minW = wVal;
    if (wVal > maxW) maxW = wVal;
  }
  const pvWaves = Number.isFinite(maxW - minW) ? (maxW - minW) : 0;

  return {
    valid: samples.length >= 7,
    wavelength,
    fieldAngleDeg,
    pupilRadius: effPupilRadius,
    chiefHitY: p0y,
    chiefHitZ: p0z,
    samples,
    zernikeCoeffs,
    rmsWaves,
    pvWaves,
    aberrations: {
      defocus: zernikeCoeffs[3],
      astigmatism: Math.hypot(zernikeCoeffs[4], zernikeCoeffs[5]),
      coma: Math.hypot(zernikeCoeffs[6], zernikeCoeffs[7]),
      spherical: zernikeCoeffs[10],
    },
  };
}

// ── Core Monochromatic Fraunhofer Diffraction PSF & Wave-Optics MTF ────────

/**
 * Measure the radial profile first local minimum (first dark Airy ring) of a centered 2D PSF.
 */
function _measureAiryFirstNull(psfShifted, gridSize, pixelPitchUm) {
  const c = gridSize >> 1;
  const maxR = Math.min(c - 2, 40);
  const step = 0.05;
  const numSteps = Math.floor(maxR / step) + 1;
  const numAngles = 32;
  const cosA = new Float64Array(numAngles);
  const sinA = new Float64Array(numAngles);
  for (let a = 0; a < numAngles; a++) {
    const phi = (a / numAngles) * Math.PI * 2;
    cosA[a] = Math.cos(phi);
    sinA[a] = Math.sin(phi);
  }

  const sampleBilinear = (x, y) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 >= gridSize - 1 || y0 >= gridSize - 1) return 0;
    const fx = x - x0;
    const fy = y - y0;
    const off0 = y0 * gridSize + x0;
    const off1 = off0 + gridSize;
    const v0 = psfShifted[off0] * (1 - fx) + psfShifted[off0 + 1] * fx;
    const v1 = psfShifted[off1] * (1 - fx) + psfShifted[off1 + 1] * fx;
    return v0 * (1 - fy) + v1 * fy;
  };

  const radial = new Float64Array(numSteps);
  for (let i = 0; i < numSteps; i++) {
    const r = i * step;
    if (r === 0) {
      radial[i] = psfShifted[c * gridSize + c];
      continue;
    }
    let s = 0;
    for (let a = 0; a < numAngles; a++) {
      s += sampleBilinear(c + r * cosA[a], c + r * sinA[a]);
    }
    radial[i] = s / numAngles;
  }

  const peak = radial[0] || 1e-12;
  // Walk outward from peak until radial intensity reaches its first local minimum below 5% of peak
  for (let i = 4; i < numSteps - 2; i++) {
    const prev = radial[i - 1];
    const cur = radial[i];
    const next = radial[i + 1];
    if (cur < peak * 0.05 && cur <= prev && cur <= next) {
      const denom = prev - 2 * cur + next;
      let refine = 0;
      if (Math.abs(denom) > 1e-18) {
        refine = Math.max(-0.5, Math.min(0.5, 0.5 * (prev - next) / denom));
      }
      return (i + refine) * step * pixelPitchUm;
    }
  }
  return NaN;
}

/**
 * Compute exact Wave-Optics Diffraction MTF directly from the 2D PSF via 2D FFT:
 *   OTF(fx, fy) = ℱ{PSF} / sum(PSF),   MTF = |OTF|
 * Extracts Tangential (y-axis) and Sagittal (x-axis) MTF profiles alongside the
 * exact analytical circular diffraction limit up to `maxFreqLpMm` (or diffraction cutoff).
 */
export function computeWaveOpticsMTFFromPSF(psfCentered, gridSize, pixelPitchUm, fNumber, wavelengthNm = FRAUNHOFER.d, maxFreqLpMm = null) {
  const n2 = gridSize * gridSize;
  const re = new Float64Array(n2);
  const im = new Float64Array(n2);

  // Unshift PSF so peak is at (0, 0) before FFT (only affects OTF phase, not |OTF|, but keeps phase clean)
  const hw = gridSize >> 1;
  let totalEnergy = 0;
  for (let y = 0; y < gridSize; y++) {
    const sy = (y + hw) % gridSize;
    const dstOff = y * gridSize;
    const srcOff = sy * gridSize;
    for (let x = 0; x < gridSize; x++) {
      const sx = (x + hw) % gridSize;
      const v = psfCentered[srcOff + sx];
      re[dstOff + x] = v;
      totalEnergy += v;
    }
  }

  fft2D(re, im, gridSize, gridSize, false);

  const dc = Math.max(1e-15, Math.hypot(re[0], im[0]), totalEnergy);
  const lambdaMm = wavelengthNm * 1e-6;
  const pixelPitchMm = pixelPitchUm * 1e-3;
  const dfLpMm = 1.0 / (gridSize * pixelPitchMm); // Spatial frequency spacing (lp/mm)
  const fSafe = Math.max(0.5, Math.min(64, Number.isFinite(fNumber) ? fNumber : 2.8));
  const cutoffLpMm = 1.0 / (lambdaMm * fSafe);

  const mtfTGrid = new Float64Array(hw + 1);
  const mtfSGrid = new Float64Array(hw + 1);
  for (let k = 0; k <= hw; k++) {
    // Sagittal (horizontal x-axis frequency bin k, row 0)
    const idxS = k;
    mtfSGrid[k] = Math.min(1.0, Math.hypot(re[idxS], im[idxS]) / dc);
    // Tangential (vertical y-axis frequency bin k, col 0)
    const idxT = k * gridSize;
    mtfTGrid[k] = Math.min(1.0, Math.hypot(re[idxT], im[idxT]) / dc);
  }

  const sampleLinear = (arr, freqLpMm) => {
    const pos = freqLpMm / dfLpMm;
    if (pos <= 0) return 1.0;
    if (pos >= hw) return 0.0;
    const i0 = Math.floor(pos);
    const i1 = Math.min(hw, i0 + 1);
    const frac = pos - i0;
    return arr[i0] * (1 - frac) + arr[i1] * frac;
  };

  const upperFreq = maxFreqLpMm ?? Math.min(600, Math.max(100, Math.ceil(cutoffLpMm * 1.05 / 20) * 20));
  const steps = 40;
  const curve = [];
  let mtf50T = 0;
  let mtf50S = 0;
  let foundT = false;
  let foundS = false;

  for (let i = 0; i <= steps; i++) {
    const freq = (i / steps) * upperFreq;
    const mtfT = i === 0 ? 1.0 : Math.max(0, Math.min(1, sampleLinear(mtfTGrid, freq)));
    const mtfS = i === 0 ? 1.0 : Math.max(0, Math.min(1, sampleLinear(mtfSGrid, freq)));
    const ratio = freq / cutoffLpMm;
    const diffMtf = ratio >= 1
      ? 0
      : (2 / Math.PI) * (Math.acos(ratio) - ratio * Math.sqrt(Math.max(0, 1 - ratio * ratio)));
    curve.push({ freq, mtfT, mtfS, mtf: 0.5 * (mtfT + mtfS), diffMtf });

    if (!foundT && i > 0 && mtfT <= 0.5) {
      const prev = curve[i - 1];
      const frac = prev.mtfT > mtfT ? (prev.mtfT - 0.5) / (prev.mtfT - mtfT) : 0;
      mtf50T = prev.freq + frac * (freq - prev.freq);
      foundT = true;
    }
    if (!foundS && i > 0 && mtfS <= 0.5) {
      const prev = curve[i - 1];
      const frac = prev.mtfS > mtfS ? (prev.mtfS - 0.5) / (prev.mtfS - mtfS) : 0;
      mtf50S = prev.freq + frac * (freq - prev.freq);
      foundS = true;
    }
  }
  if (!foundT && curve[curve.length - 1].mtfT > 0.5) mtf50T = upperFreq;
  if (!foundS && curve[curve.length - 1].mtfS > 0.5) mtf50S = upperFreq;

  return {
    curve,
    dfLpMm,
    cutoffLpMm,
    upperFreq,
    mtf50T,
    mtf50S,
    mtf50: 0.5 * (mtf50T + mtf50S),
  };
}

/**
 * Compute exact Monochromatic Fraunhofer Diffraction PSF via 2D Cooley-Tukey Radix-2 FFT.
 *
 *   P(u, v) = A(u, v) * exp(i * 2π * W(u, v))
 *   PSF(ξ, η) = |ℱ{P(u, v)}|^2
 *
 * Image-plane pixel pitch is exact:
 *   Δξ = (λ_μm * f/#) / Q,   where Q = gridSize / (2 * pupilRadiusPx)
 * so the Airy first dark ring sits at r_Airy = 1.21967 * λ_μm * f/# (μm).
 */
export function computeMonochromaticDiffractionPSF(options = {}) {
  const gridSize = options.gridSize ?? 128;
  const wavelengthNm = options.wavelengthNm ?? FRAUNHOFER.d;
  const lambdaUm = wavelengthNm * 1e-3;
  const fNumber = Math.max(0.5, Math.min(64, Number.isFinite(options.fNumber) ? options.fNumber : 2.8));
  const oversampling = Math.max(2.0, Math.min(8.0, options.oversampling ?? 4.0));
  const pupilRadiusPx = options.pupilRadiusPx ?? (gridSize / (2 * oversampling));
  const effQ = gridSize / (2 * pupilRadiusPx);
  const pixelPitchUm = (lambdaUm * fNumber) / effQ;
  const airyRadiusUm = AIRY_FIRST_NULL_FACTOR * lambdaUm * fNumber;

  const apertureOpts = {
    apertureShape: options.apertureShape || 'polygon',
    blades: options.blades ?? 9,
    centralObstruction: options.centralObstruction ?? (options.apertureShape === 'annular' ? 0.36 : 0),
    rotationRad: options.rotationRad ?? 0,
  };

  const zernikeCoeffs = options.zernikeCoeffs || null;
  const opdFn = typeof options.opdFn === 'function' ? options.opdFn : null;
  const includePistonTilt = Boolean(options.includePistonTilt);
  const allowNyquistClamp = Boolean(options.allowNyquistClamp);

  const n = gridSize;
  const n2 = n * n;
  const center = (n - 1) * 0.5;
  const invR = 1.0 / pupilRadiusPx;

  const apertureMap = new Float64Array(n2);
  const opdMap = new Float64Array(n2);
  const zScratch = new Float64Array(16);

  let sumA = 0;
  let sumAW = 0;
  let sumAW2 = 0;
  let minW = Infinity;
  let maxW = -Infinity;

  // Step 1: Populate aperture A(u, v) and raw wavefront OPD W(u, v) in wavelengths
  // Only iterate over the bounding box of the active pupil (skips ~85% zero-padded exterior)
  const boxRad = Math.ceil(pupilRadiusPx + 2);
  const yMin = Math.max(0, Math.floor(center - boxRad));
  const yMax = Math.min(n - 1, Math.ceil(center + boxRad));
  const xMin = Math.max(0, Math.floor(center - boxRad));
  const xMax = Math.min(n - 1, Math.ceil(center + boxRad));

  for (let y = yMin; y <= yMax; y++) {
    const u = -(y - center) * invR; // +u tangential UP
    const off = y * n;
    for (let x = xMin; x <= xMax; x++) {
      const v = (x - center) * invR; // +v sagittal RIGHT
      const amp = sampleApertureTransmission(u, v, invR, apertureOpts);
      if (amp <= 0) continue;
      apertureMap[off + x] = amp;
      let w = 0;
      if (opdFn) {
        w = opdFn(u, v);
      } else if (zernikeCoeffs) {
        w = evaluateZernikeOPD(u, v, zernikeCoeffs, includePistonTilt, zScratch);
      }
      if (!Number.isFinite(w)) w = 0;
      opdMap[off + x] = w;
      const weight = amp * amp;
      sumA += weight;
      sumAW += weight * w;
      sumAW2 += weight * w * w;
      if (amp >= 0.5) {
        if (w < minW) minW = w;
        if (w > maxW) maxW = w;
      }
    }
  }

  const meanW = sumA > 0 ? sumAW / sumA : 0;
  const varianceW = sumA > 0 ? Math.max(0, sumAW2 / sumA - meanW * meanW) : 0;
  const rmsWavefrontWaves = Math.sqrt(varianceW);
  const pvWavefrontWaves = Number.isFinite(maxW - minW) ? (maxW - minW) : 0;
  const marechalStrehl = Math.exp(-Math.pow(2 * Math.PI * rmsWavefrontWaves, 2));

  // Measure max pixel-to-pixel OPD gradient inside pupil to detect Nyquist wrap-around
  let maxGradWavesPerPx = 0;
  for (let y = 1; y < n - 1; y++) {
    const off = y * n;
    for (let x = 1; x < n - 1; x++) {
      if (apertureMap[off + x] < 0.9) continue;
      if (apertureMap[off + x + 1] >= 0.9) {
        const g = Math.abs(opdMap[off + x + 1] - opdMap[off + x]);
        if (g > maxGradWavesPerPx) maxGradWavesPerPx = g;
      }
      if (apertureMap[off + n + x] >= 0.9) {
        const g = Math.abs(opdMap[off + n + x] - opdMap[off + x]);
        if (g > maxGradWavesPerPx) maxGradWavesPerPx = g;
      }
    }
  }

  const nyquistLimit = 0.42;
  const nyquistScaled = allowNyquistClamp && maxGradWavesPerPx > nyquistLimit;
  const phaseScale = nyquistScaled ? (nyquistLimit / maxGradWavesPerPx) : 1.0;

  // Step 2: Construct complex Generalized Pupil Function P(u, v) = A(u, v) * exp(i * 2π * W_eff(u, v))
  const re = new Float64Array(n2);
  const im = new Float64Array(n2);
  const idealRe = new Float64Array(n2);
  const idealIm = new Float64Array(n2);

  let pupilEnergy = 0;
  let idealAmpSum = 0;

  for (let i = 0; i < n2; i++) {
    const amp = apertureMap[i];
    if (amp > 0) {
      pupilEnergy += amp * amp;
      idealAmpSum += amp;
      idealRe[i] = amp;
      const phase = 2 * Math.PI * (opdMap[i] - meanW) * phaseScale;
      re[i] = amp * Math.cos(phase);
      im[i] = amp * Math.sin(phase);
    }
  }

  // Step 3: Exact 2D Cooley-Tukey Radix-2 FFT -> Fraunhofer Diffraction Pattern
  fft2D(re, im, n, n, false);

  const psfRaw = new Float64Array(n2);
  let psfPeak = 0;
  let psfSum = 0;
  for (let i = 0; i < n2; i++) {
    const mag2 = re[i] * re[i] + im[i] * im[i];
    psfRaw[i] = mag2;
    psfSum += mag2;
    if (mag2 > psfPeak) psfPeak = mag2;
  }

  // Ideal zero-aberration peak is analytically exact: |sum A(u, v)|^2
  const idealPeak = idealAmpSum * idealAmpSum;

  let psfIdeal = null;
  if (options.computeIdealPSF) {
    fft2D(idealRe, idealIm, n, n, false);
    const idealRaw = new Float64Array(n2);
    for (let i = 0; i < n2; i++) {
      idealRaw[i] = idealRe[i] * idealRe[i] + idealIm[i] * idealIm[i];
    }
    psfIdeal = fftShift2D(idealRaw, n, n);
  }

  const psf = fftShift2D(psfRaw, n, n);

  // Exact Strehl Ratio S = PSF_peak / PSF_ideal_peak (when unscaled).
  // If Nyquist-clamped on severely aberrated wide-open lenses, compute true unaliased
  // on-axis Strehl directly from the pupil integral capped by physical Maréchal decay.
  let strehlRatio = idealPeak > 1e-12 ? Math.min(1.0, psfPeak / idealPeak) : 0;
  if (nyquistScaled && idealPeak > 1e-12) {
    let rawRe = 0;
    let rawIm = 0;
    for (let i = 0; i < n2; i++) {
      const amp = apertureMap[i];
      if (amp > 0) {
        const ph = 2 * Math.PI * (opdMap[i] - meanW);
        rawRe += amp * Math.cos(ph);
        rawIm += amp * Math.sin(ph);
      }
    }
    const directStrehl = (rawRe * rawRe + rawIm * rawIm) / idealPeak;
    strehlRatio = Math.min(1.0, directStrehl, Math.max(marechalStrehl, 0.002));
  }

  // Optional Wave-Optics Diffraction MTF via 2D FFT of PSF
  const waveMTF = options.computeMTF !== false
    ? computeWaveOpticsMTFFromPSF(psf, n, pixelPitchUm, fNumber, wavelengthNm, options.maxFreqLpMm ?? null)
    : null;

  const measuredFirstNullUm = options.measureFirstNull
    ? _measureAiryFirstNull(psf, n, pixelPitchUm)
    : NaN;

  return {
    gridSize: n,
    wavelengthNm,
    fNumber,
    oversampling: effQ,
    pupilRadiusPx,
    pixelPitchUm,
    fieldOfViewUm: n * pixelPitchUm,
    airyRadiusUm,
    measuredFirstNullUm,
    strehlRatio,
    marechalStrehl,
    rmsWavefrontWaves,
    pvWavefrontWaves,
    maxGradWavesPerPx,
    nyquistScaled,
    phaseScale,
    pupilEnergy,
    psfTotalEnergy: psfSum / n2,
    psfPeak,
    idealPeak,
    psf,
    psfIdeal,
    opdMap,
    apertureMap,
    meanOpdWaves: meanW,
    waveMTF,
  };
}

// ── Full Polychromatic RGB Wave-Optics Diffraction Engine ──────────────────

const POLY_SPECTRAL_BANDS = [465, 515, 550, FRAUNHOFER.d, 650]; // 5 CIE-balanced visible bands (nm)

/**
 * Compute full Polychromatic RGB Fraunhofer Diffraction PSF, Pupil Wavefront OPD Phase Map,
 * Wave-Optics Diffraction MTF, and Stopped-Down Diffraction-Limit comparison for any LumenForge system.
 */
export function computePolychromaticWavePSF(elements, options = {}) {
  const gridSize = options.gridSize ?? 128;
  const fieldAngleDeg = options.fieldAngleDeg ?? 0;
  const sensorX = options.sensorX ?? 100;
  const source = options.source ?? {};
  const blades = Math.max(5, Math.min(13, Math.round(options.blades ?? 9)));
  const apertureShape = options.apertureShape || 'polygon'; // 'polygon' | 'circle' | 'annular'
  const centralObstruction = options.centralObstruction ?? (apertureShape === 'annular' ? 0.36 : 0);
  const stoppedDownMode = Boolean(options.stoppedDownMode);
  const stoppedDownFNumber = options.stoppedDownFNumber ?? 8.0;
  const refocusAtStop = options.refocusAtStop !== false;
  const wavelengths = options.wavelengths ?? POLY_SPECTRAL_BANDS;

  const surfaces = options.surfaces ?? compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: false,
  });

  const paraxialD = computeParaxialABCD(elements, FRAUNHOFER.d, source.beamHeight ?? 30);
  const liveFNumber = paraxialD.valid && Number.isFinite(paraxialD.fNumber) && paraxialD.fNumber > 0.45
    ? Math.min(32, paraxialD.fNumber)
    : 2.8;

  // Target stopped-down f/# (always at least f/8 or 2× slower than live if already slow)
  const compareStopFNumber = Math.max(stoppedDownFNumber, liveFNumber >= 7.5 ? Math.min(22, liveFNumber * 2) : stoppedDownFNumber);
  const activeFNumber = stoppedDownMode ? compareStopFNumber : liveFNumber;
  const pupilScale = activeFNumber > liveFNumber ? Math.max(0.12, liveFNumber / activeFNumber) : 1.0;

  const refWl = FRAUNHOFER.d;
  const refOversampling = 4.0;
  const refPupilRadiusPx = gridSize / (2 * refOversampling);
  const refPixelPitchUm = ((refWl * 1e-3) * activeFNumber) / refOversampling;

  // Trace reference d-line wavefront OPD for primary telemetry & OPD phase map
  const refTrace = traceSystemWavefrontOPD(elements, {
    wavelength: refWl,
    fieldAngleDeg,
    sensorX,
    source,
    rings: 4,
    pupilScale,
    surfaces,
  });

  // Also trace stopped-down comparison (at compareStopFNumber) when in live mode
  const stopPupilScale = Math.max(0.12, liveFNumber / compareStopFNumber);
  const stopTrace = stoppedDownMode
    ? refTrace
    : traceSystemWavefrontOPD(elements, {
        wavelength: refWl,
        fieldAngleDeg,
        sensorX,
        source,
        rings: 3,
        pupilScale: stopPupilScale,
        surfaces,
      });

  // Trace 2 chromatic anchor wavelengths (F and C) for spectral OPD interpolation across RGB bands
  const traceF = traceSystemWavefrontOPD(elements, {
    wavelength: FRAUNHOFER.F,
    fieldAngleDeg,
    sensorX,
    source,
    rings: 3,
    pupilScale,
    surfaces,
  });
  const traceC = traceSystemWavefrontOPD(elements, {
    wavelength: FRAUNHOFER.C,
    fieldAngleDeg,
    sensorX,
    source,
    rings: 3,
    pupilScale,
    surfaces,
  });

  // In stopped-down mode, refocusing removes the common d-line focus shift (Z4) caused by
  // spherical aberration while preserving chromatic F–C defocus and residual higher-order aberrations!
  const activeDefocusOffset = (stoppedDownMode && refocusAtStop && refTrace.valid)
    ? refTrace.zernikeCoeffs[3]
    : 0;

  const interpZernikeForWl = (wl) => {
    const out = new Float64Array(16);
    if (!refTrace.valid) return out;
    const cF = traceF.valid ? traceF.zernikeCoeffs : refTrace.zernikeCoeffs;
    const cD = refTrace.zernikeCoeffs;
    const cC = traceC.valid ? traceC.zernikeCoeffs : refTrace.zernikeCoeffs;

    if (wl <= refWl) {
      const t = Math.max(0, Math.min(1.3, (refWl - wl) / (refWl - FRAUNHOFER.F)));
      for (let i = 0; i < 16; i++) out[i] = cD[i] * (1 - t) + cF[i] * t;
    } else {
      const t = Math.max(0, Math.min(1.3, (wl - refWl) / (FRAUNHOFER.C - refWl)));
      for (let i = 0; i < 16; i++) out[i] = cD[i] * (1 - t) + cC[i] * t;
    }
    if (activeDefocusOffset) {
      out[3] -= activeDefocusOffset * (refWl / wl);
    }
    return out;
  };

  // Compute CIE-balanced D65 spectral weights so overlapping diffraction rings sum to crisp white
  const bandMeta = wavelengths.map((wl) => {
    const col = wavelengthToRGB(wl);
    return { wl, lin: col.normalizedLinear };
  });
  let sumR = 0, sumG = 0, sumB = 0;
  for (const b of bandMeta) {
    sumR += b.lin[0]; sumG += b.lin[1]; sumB += b.lin[2];
  }
  const avgSum = (sumR + sumG + sumB) / 3 || 1;
  const gR = sumR > 1e-6 ? avgSum / sumR : 1;
  const gG = sumG > 1e-6 ? avgSum / sumG : 1;
  const gB = sumB > 1e-6 ? avgSum / sumB : 1;

  const n2 = gridSize * gridSize;
  const rgbR = new Float64Array(n2);
  const rgbG = new Float64Array(n2);
  const rgbB = new Float64Array(n2);
  const polyPsfLum = new Float64Array(n2);

  let dMono = null;
  let totalStrehlWeight = 0;
  let weightedStrehl = 0;

  for (let bi = 0; bi < bandMeta.length; bi++) {
    const { wl, lin } = bandMeta[bi];
    // Scale pupil radius in pixels inversely with λ so ALL bands share exact refPixelPitchUm!
    const bandPupilRadiusPx = Math.min(gridSize * 0.42, Math.max(4, refPupilRadiusPx * (refWl / wl)));
    const zCoeffs = interpZernikeForWl(wl);
    const isRefD = Math.abs(wl - refWl) < 1.0;

    const mono = computeMonochromaticDiffractionPSF({
      gridSize,
      wavelengthNm: wl,
      fNumber: activeFNumber,
      pupilRadiusPx: bandPupilRadiusPx,
      apertureShape,
      blades,
      centralObstruction,
      zernikeCoeffs: zCoeffs,
      allowNyquistClamp: true,
      computeMTF: false,
    });

    if (isRefD) dMono = mono;

    // Normalize each spectral band by its ideal diffraction peak so Strehl drop dims peak naturally
    const norm = mono.idealPeak > 1e-12 ? 1.0 / mono.idealPeak : 1.0;
    const wR = (lin[0] * gR) / bandMeta.length;
    const wG = (lin[1] * gG) / bandMeta.length;
    const wB = (lin[2] * gB) / bandMeta.length;
    const wLum = 0.2126 * wR + 0.7152 * wG + 0.0722 * wB;

    weightedStrehl += mono.strehlRatio * wLum;
    totalStrehlWeight += wLum;

    const psf = mono.psf;
    for (let i = 0; i < n2; i++) {
      const v = psf[i] * norm;
      rgbR[i] += v * wR;
      rgbG[i] += v * wG;
      rgbB[i] += v * wB;
      polyPsfLum[i] += v * wLum;
    }
  }

  // Fallback d-line FFT only if custom wavelengths array omitted Fraunhofer d
  if (!dMono) {
    dMono = computeMonochromaticDiffractionPSF({
      gridSize,
      wavelengthNm: refWl,
      fNumber: activeFNumber,
      pupilRadiusPx: refPupilRadiusPx,
      apertureShape,
      blades,
      centralObstruction,
      zernikeCoeffs: interpZernikeForWl(refWl),
      allowNyquistClamp: true,
      computeMTF: false,
    });
  }

  // Compute polychromatic Wave-Optics Diffraction MTF directly from the polychromatic luminance PSF
  const maxFreqDisplay = Math.min(400, Math.max(120, Math.ceil((1 / ((refWl * 1e-6) * activeFNumber)) * 1.05 / 20) * 20));
  const waveMTF = computeWaveOpticsMTFFromPSF(
    polyPsfLum,
    gridSize,
    refPixelPitchUm,
    activeFNumber,
    refWl,
    maxFreqDisplay
  );

  // Stopped-Down Diffraction-Limit comparison (refocused to paraxial focus at compareStopFNumber)
  const stopCoeffs = new Float64Array(16);
  if (stopTrace.valid) {
    stopCoeffs.set(stopTrace.zernikeCoeffs);
    if (refocusAtStop) stopCoeffs[3] = 0;
  }
  const stoppedDownPSF = computeMonochromaticDiffractionPSF({
    gridSize: Math.min(64, gridSize),
    wavelengthNm: refWl,
    fNumber: compareStopFNumber,
    oversampling: 4.0,
    apertureShape,
    blades,
    centralObstruction,
    zernikeCoeffs: stopTrace.valid ? stopCoeffs : null,
    allowNyquistClamp: true,
    computeMTF: true,
    maxFreqLpMm: maxFreqDisplay,
  });

  const polyStrehl = totalStrehlWeight > 0 ? weightedStrehl / totalStrehlWeight : dMono.strehlRatio;
  const peakLum = polyPsfLum.reduce((m, v) => (v > m ? v : m), 0);

  const activeZernikeCoeffs = new Float64Array(16);
  if (refTrace.valid) {
    activeZernikeCoeffs.set(refTrace.zernikeCoeffs);
    if (activeDefocusOffset) activeZernikeCoeffs[3] -= activeDefocusOffset;
  }

  return {
    valid: refTrace.valid,
    gridSize,
    apertureShape,
    blades,
    centralObstruction,
    fieldAngleDeg,
    liveFNumber,
    activeFNumber,
    stoppedDownMode,
    compareStopFNumber,
    wavelengthNm: refWl,
    pixelPitchUm: refPixelPitchUm,
    fieldOfViewUm: gridSize * refPixelPitchUm,
    airyRadiusUm: dMono.airyRadiusUm,
    strehlRatio: Math.max(0, Math.min(1, polyStrehl)),
    monoStrehlRatio: dMono.strehlRatio,
    marechalStrehl: dMono.marechalStrehl,
    rmsWavefrontWaves: dMono.rmsWavefrontWaves,
    pvWavefrontWaves: dMono.pvWavefrontWaves,
    nyquistScaled: dMono.nyquistScaled,
    zernikeCoeffs: activeZernikeCoeffs,
    aberrations: {
      defocus: activeZernikeCoeffs[3],
      astigmatism: Math.hypot(activeZernikeCoeffs[4], activeZernikeCoeffs[5]),
      coma: Math.hypot(activeZernikeCoeffs[6], activeZernikeCoeffs[7]),
      spherical: activeZernikeCoeffs[10],
    },
    rgbR,
    rgbG,
    rgbB,
    polyPsfLum,
    peakLum,
    opdMap: dMono.opdMap,
    apertureMap: dMono.apertureMap,
    meanOpdWaves: dMono.meanOpdWaves,
    pupilRadiusPx: refPupilRadiusPx,
    waveMTF,
    stoppedDown: {
      fNumber: compareStopFNumber,
      airyRadiusUm: stoppedDownPSF.airyRadiusUm,
      strehlRatio: stoppedDownPSF.strehlRatio,
      rmsWavefrontWaves: stoppedDownPSF.rmsWavefrontWaves,
      cutoffLpMm: stoppedDownPSF.waveMTF.cutoffLpMm,
      mtfCurve: stoppedDownPSF.waveMTF.curve,
      mtf50: stoppedDownPSF.waveMTF.mtf50,
    },
  };
}

// ── Dark-Lab Scientific Canvas Renderers ───────────────────────────────────

/**
 * Map normalized OPD value t in [-1, 1] to a high-contrast interferometric colormap
 * (deep indigo-blue -> midnight cyan -> teal -> luminous amber-coral).
 */
function _opdColorRGB(t) {
  const c = Math.max(-1, Math.min(1, t));
  if (c < -0.5) {
    const u = (c + 1) * 2; // 0..1
    return [
      Math.round(32 + u * 26),
      Math.round(28 + u * 86),
      Math.round(135 + u * 98),
    ];
  }
  if (c < 0) {
    const u = (c + 0.5) * 2; // 0..1
    return [
      Math.round(58 - u * 34),
      Math.round(114 + u * 86),
      Math.round(233 - u * 55),
    ];
  }
  if (c < 0.5) {
    const u = c * 2; // 0..1
    return [
      Math.round(24 + u * 185),
      Math.round(200 + u * 36),
      Math.round(178 - u * 102),
    ];
  }
  const u = (c - 0.5) * 2; // 0..1
  return [
    Math.round(209 + u * 46),
    Math.round(236 - u * 144),
    Math.round(76 - u * 12),
  ];
}

// Reusable offscreen buffer canvas for crisp pixel-exact PSF & OPD blitting
let _waveOffscreen = null;
function _getOffscreen(size) {
  if (typeof document === 'undefined') return null;
  if (!_waveOffscreen) {
    _waveOffscreen = document.createElement('canvas');
  }
  if (_waveOffscreen.width !== size || _waveOffscreen.height !== size) {
    _waveOffscreen.width = size;
    _waveOffscreen.height = size;
  }
  return _waveOffscreen;
}

/**
 * Render glowing Log-Stretched 2D Polychromatic Fraunhofer Diffraction Airy / Starburst PSF.
 */
export function renderWavePSFCanvas(canvas, waveResult, options = {}) {
  if (!canvas || !waveResult) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
  const w = canvas.clientWidth || 144;
  const h = canvas.clientHeight || 136;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#050810';
  ctx.fillRect(0, 0, w, h);

  const n = waveResult.gridSize;
  const offCanvas = _getOffscreen(n);
  if (offCanvas) {
    const octx = offCanvas.getContext('2d');
    const img = octx.createImageData(n, n);
    const data = img.data;

    // Peak RGB channel across the PSF for logarithmic dynamic-range stretch
    let maxVal = 1e-12;
    const { rgbR, rgbG, rgbB } = waveResult;
    for (let i = 0; i < n * n; i++) {
      const m = Math.max(rgbR[i], rgbG[i], rgbB[i]);
      if (m > maxVal) maxVal = m;
    }

    // High dynamic range log10 stretch reveals 1st–4th Airy rings & N-blade diffraction spikes
    const logGain = options.logGain ?? 1600;
    const invLogDenom = 1.0 / Math.log10(1.0 + logGain);

    for (let i = 0; i < n * n; i++) {
      const r = rgbR[i] / maxVal;
      const g = rgbG[i] / maxVal;
      const b = rgbB[i] / maxVal;
      const lum = Math.max(1e-12, 0.2126 * r + 0.7152 * g + 0.0722 * b);
      const mappedLum = Math.log10(1.0 + logGain * lum) * invLogDenom;
      const gain = mappedLum / lum;

      // Preserve vivid spectral ring hue while allowing scorching incandescent core
      let outR = r * gain;
      let outG = g * gain;
      let outB = b * gain;
      const maxC = Math.max(outR, outG, outB);
      if (maxC > 1.0) {
        const overflow = (maxC - 1.0) * 0.45;
        outR = Math.min(1.0, outR / maxC + overflow);
        outG = Math.min(1.0, outG / maxC + overflow);
        outB = Math.min(1.0, outB / maxC + overflow);
      }

      const p = i * 4;
      data[p] = Math.round(linearToSRGBChannel(outR) * 255);
      data[p + 1] = Math.round(linearToSRGBChannel(outG) * 255);
      data[p + 2] = Math.round(linearToSRGBChannel(outB) * 255);
      data[p + 3] = 255;
    }
    octx.putImageData(img, 0, 0);

    // Center square crop inside plot area
    const padT = 15;
    const padB = 16;
    const drawSize = Math.min(w - 8, h - padT - padB);
    const dx = (w - drawSize) * 0.5;
    const dy = padT + (h - padT - padB - drawSize) * 0.5;

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(offCanvas, dx, dy, drawSize, drawSize);

    // Subtle Airy disk first-null reference circle (1.22 λ f/#)
    const cx = dx + drawSize * 0.5;
    const cy = dy + drawSize * 0.5;
    const airyPx = (waveResult.airyRadiusUm / waveResult.fieldOfViewUm) * drawSize;
    if (airyPx >= 3 && airyPx < drawSize * 0.48) {
      ctx.save();
      ctx.setLineDash([2.5, 2.5]);
      ctx.strokeStyle = 'rgba(94, 242, 200, 0.55)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(cx, cy, airyPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Subtle square metrology border
    ctx.strokeStyle = 'rgba(138, 174, 222, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(dx + 0.5, dy + 0.5, drawSize - 1, drawSize - 1);

    // Physical scale bar (bottom-left inside PSF)
    const barUm = waveResult.fieldOfViewUm > 80 ? 20 : (waveResult.fieldOfViewUm > 35 ? 10 : 5);
    const barPx = Math.max(10, Math.min(drawSize * 0.42, (barUm / waveResult.fieldOfViewUm) * drawSize));
    const bx = dx + 5;
    const by = dy + drawSize - 5;
    ctx.strokeStyle = 'rgba(230, 244, 255, 0.8)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + barPx, by);
    ctx.stroke();
    ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(210, 232, 255, 0.85)';
    ctx.textAlign = 'left';
    ctx.fillText(`${barUm}μm`, bx, by - 3);
  }

  // Top header micro-readouts
  ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  const spikeCount = waveResult.apertureShape === 'polygon'
    ? (waveResult.blades % 2 === 1 ? waveResult.blades * 2 : waveResult.blades)
    : 0;
  const apLabel = waveResult.apertureShape === 'polygon'
    ? `${waveResult.blades}B · ${spikeCount}-Spike`
    : waveResult.apertureShape === 'annular'
    ? `Annular ε=${Math.round(waveResult.centralObstruction * 100)}%`
    : 'Circular Airy';
  ctx.fillStyle = '#9db8d8';
  ctx.fillText(apLabel, 5, 11);

  ctx.textAlign = 'right';
  ctx.fillStyle = waveResult.strehlRatio >= 0.8 ? '#5ef2c8' : (waveResult.strehlRatio >= 0.35 ? '#ffbe66' : '#ff8a96');
  ctx.fillText(`S=${waveResult.strehlRatio.toFixed(2)}`, w - 5, 11);

  // Bottom footer micro-readouts
  ctx.textAlign = 'left';
  ctx.fillStyle = '#7590b0';
  ctx.fillText(`f/${waveResult.activeFNumber.toFixed(1)}`, 5, h - 4);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#5ef2c8';
  ctx.fillText(`Airy ${waveResult.airyRadiusUm.toFixed(2)}μm`, w - 5, h - 4);

  ctx.restore();
}

/**
 * Render Pupil Wavefront OPD Phase Map with Twyman-Green interferometric phase fringes
 * clipped to the exact N-blade / Circular / Catadioptric Annular pupil mask.
 */
export function renderPupilOPDCanvas(canvas, waveResult) {
  if (!canvas || !waveResult) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
  const w = canvas.clientWidth || 144;
  const h = canvas.clientHeight || 136;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#050810';
  ctx.fillRect(0, 0, w, h);

  // Render pupil cleanly at 96×96 zoomed to the active pupil diameter (fills canvas!)
  const mapSize = 96;
  const offCanvas = _getOffscreen(mapSize);
  if (offCanvas) {
    const octx = offCanvas.getContext('2d');
    const img = octx.createImageData(mapSize, mapSize);
    const data = img.data;

    const apertureOpts = {
      apertureShape: waveResult.apertureShape,
      blades: waveResult.blades,
      centralObstruction: waveResult.centralObstruction,
    };
    const coeffs = waveResult.zernikeCoeffs;
    const zScratch = new Float64Array(16);
    const meanW = waveResult.meanOpdWaves || 0;
    const scaleW = Math.max(0.25, waveResult.pvWavefrontWaves * 0.55, waveResult.rmsWavefrontWaves * 2.0);
    const invHalf = 2.0 / (mapSize - 6);
    const center = (mapSize - 1) * 0.5;

    for (let y = 0; y < mapSize; y++) {
      const u = -(y - center) * invHalf;
      for (let x = 0; x < mapSize; x++) {
        const v = (x - center) * invHalf;
        const amp = sampleApertureTransmission(u, v, invHalf, apertureOpts);
        const p = (y * mapSize + x) * 4;
        if (amp <= 0.01) {
          // Dark optical stop plate
          data[p] = 7;
          data[p + 1] = 11;
          data[p + 2] = 20;
          data[p + 3] = 255;
        } else {
          const wVal = (coeffs ? evaluateZernikeOPD(u, v, coeffs, false, zScratch) : 0) - meanW;
          const norm = wVal / scaleW;
          const [cr, cg, cb] = _opdColorRGB(norm);
          // Subtle Twyman-Green interferometric fringe modulation (capped frequency so dense waves stay legible)
          const fringeWaves = Math.abs(wVal) > 4 ? (wVal / Math.max(1, waveResult.pvWavefrontWaves * 0.28)) : wVal;
          const fringe = 0.84 + 0.16 * Math.cos(2 * Math.PI * fringeWaves);
          data[p] = Math.round((7 + (cr * fringe - 7) * amp));
          data[p + 1] = Math.round((11 + (cg * fringe - 11) * amp));
          data[p + 2] = Math.round((20 + (cb * fringe - 20) * amp));
          data[p + 3] = 255;
        }
      }
    }
    octx.putImageData(img, 0, 0);

    const padT = 15;
    const padB = 16;
    const drawSize = Math.min(w - 8, h - padT - padB);
    const dx = (w - drawSize) * 0.5;
    const dy = padT + (h - padT - padB - drawSize) * 0.5;

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(offCanvas, dx, dy, drawSize, drawSize);

    // Crosshair reticle over pupil
    const cx = dx + drawSize * 0.5;
    const cy = dy + drawSize * 0.5;
    ctx.strokeStyle = 'rgba(180, 210, 245, 0.16)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(dx + 3, cy); ctx.lineTo(dx + drawSize - 3, cy);
    ctx.moveTo(cx, dy + 3); ctx.lineTo(cx, dy + drawSize - 3);
    ctx.stroke();

    // Mini diverging colorbar along right edge
    const cbX = dx + drawSize - 4;
    const cbY = dy + 8;
    const cbH = drawSize - 16;
    const grad = ctx.createLinearGradient(0, cbY, 0, cbY + cbH);
    grad.addColorStop(0, '#ff5c40');
    grad.addColorStop(0.25, '#d1ec4c');
    grad.addColorStop(0.5, '#18c8b2');
    grad.addColorStop(0.75, '#3a72e9');
    grad.addColorStop(1, '#201c87');
    ctx.fillStyle = grad;
    ctx.fillRect(cbX, cbY, 2.5, cbH);
  }

  // Header & footer telemetry
  ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9db8d8';
  ctx.fillText('OPD W(u,v)', 5, 11);

  ctx.textAlign = 'right';
  const rms = waveResult.rmsWavefrontWaves;
  ctx.fillStyle = rms <= 0.075 ? '#5ef2c8' : (rms <= 0.25 ? '#ffbe66' : '#ff8a96');
  const rmsStr = rms < 10 ? `${rms.toFixed(2)}λ` : `${rms.toFixed(1)}λ`;
  ctx.fillText(`σ ${rmsStr}`, w - 5, 11);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#7590b0';
  const pvStr = waveResult.pvWavefrontWaves < 10
    ? `${waveResult.pvWavefrontWaves.toFixed(2)}λ`
    : `${waveResult.pvWavefrontWaves.toFixed(1)}λ`;
  ctx.fillText(`PV ${pvStr}`, 5, h - 4);

  ctx.textAlign = 'right';
  ctx.fillStyle = rms <= 0.075 ? '#5ef2c8' : '#8ea6c5';
  ctx.fillText(rms <= 0.075 ? 'DIFF-LIM' : `θ=${waveResult.fieldAngleDeg.toFixed(0)}°`, w - 5, h - 4);

  ctx.restore();
}

/**
 * Render Wave-Optics Diffraction MTF |ℱ{PSF}| vs Ideal Diffraction Limit & Stopped-Down f/8 Limit.
 */
export function renderWaveMTFCanvas(canvas, waveResult) {
  if (!canvas || !waveResult || !waveResult.waveMTF) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
  const w = canvas.clientWidth || 280;
  const h = canvas.clientHeight || 92;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, w, h);

  const padL = 24, padR = 8, padT = 15, padB = 16;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const mtf = waveResult.waveMTF;
  const upperF = mtf.upperFreq || 200;

  // Grid
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.13)';
  ctx.lineWidth = 1;
  for (const v of [0, 0.5, 1.0]) {
    const y = padT + (1 - v) * ph;
    ctx.beginPath();
    ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y);
    ctx.stroke();
  }
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const x = padL + frac * pw;
    ctx.beginPath();
    ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph);
    ctx.stroke();
  }

  const xOf = (f) => padL + Math.min(1, f / upperF) * pw;
  const yOf = (v) => padT + (1 - Math.max(0, Math.min(1, v))) * ph;

  // 1. Ideal circular diffraction limit at active f/# (dotted blue)
  ctx.save();
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  for (let i = 0; i < mtf.curve.length; i++) {
    const pt = mtf.curve[i];
    const x = xOf(pt.freq);
    const y = yOf(pt.diffMtf);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = 'rgba(110, 180, 255, 0.48)';
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.restore();

  // 2. Stopped-down f/8 Diffraction-Limit comparison curve (dashed violet)
  const stopCurve = waveResult.stoppedDown?.mtfCurve;
  if (stopCurve && stopCurve.length > 1) {
    ctx.save();
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    for (let i = 0; i < stopCurve.length; i++) {
      const pt = stopCurve[i];
      const x = xOf(pt.freq);
      const y = yOf(pt.diffMtf);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(176, 138, 255, 0.62)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }

  // 3. Wave-Optics Tangential MTF area + stroke (solid cyan)
  const areaGrad = ctx.createLinearGradient(0, padT, 0, padT + ph);
  areaGrad.addColorStop(0, 'rgba(94, 242, 200, 0.22)');
  areaGrad.addColorStop(1, 'rgba(94, 242, 200, 0.02)');
  ctx.beginPath();
  ctx.moveTo(padL, padT + ph);
  for (let i = 0; i < mtf.curve.length; i++) {
    ctx.lineTo(xOf(mtf.curve[i].freq), yOf(mtf.curve[i].mtfT));
  }
  ctx.lineTo(padL + pw, padT + ph);
  ctx.closePath();
  ctx.fillStyle = areaGrad;
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i < mtf.curve.length; i++) {
    const x = xOf(mtf.curve[i].freq);
    const y = yOf(mtf.curve[i].mtfT);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#5ef2c8';
  ctx.lineWidth = 1.7;
  ctx.stroke();

  // 4. Wave-Optics Sagittal MTF stroke (dashed amber)
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  for (let i = 0; i < mtf.curve.length; i++) {
    const x = xOf(mtf.curve[i].freq);
    const y = yOf(mtf.curve[i].mtfS);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#ffbe66';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  // Axes & Legend
  ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#86a2c4';
  ctx.textAlign = 'left';
  ctx.fillText('1.0', 3, padT + 4);
  ctx.fillText('0.5', 3, padT + ph * 0.5 + 3);
  ctx.fillText('0', 11, padT + ph + 3);

  ctx.fillText('0', padL, h - 4);
  ctx.textAlign = 'center';
  ctx.fillText(`${Math.round(upperF * 0.5)}`, padL + pw * 0.5, h - 4);
  ctx.textAlign = 'right';
  ctx.fillText(`${Math.round(upperF)} lp/mm`, padL + pw, h - 4);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#5ef2c8';
  ctx.fillText('━T', padL + 1, 11);
  ctx.fillStyle = '#ffbe66';
  ctx.fillText('┅S', padL + 22, 11);
  ctx.fillStyle = '#6eb4ff';
  ctx.fillText('·Diff', padL + 43, 11);
  ctx.fillStyle = '#b08aff';
  ctx.fillText(`┅f/${waveResult.compareStopFNumber.toFixed(0)}`, padL + 74, 11);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#5ef2c8';
  ctx.fillText(`fc ${Math.round(mtf.cutoffLpMm)} lp/mm`, w - 6, 11);

  ctx.restore();
}
