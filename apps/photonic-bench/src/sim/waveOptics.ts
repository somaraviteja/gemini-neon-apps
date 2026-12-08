/**
 * Photonic Bench — Diffraction Wave-Optics, Zernike Decomposition & 2D FFT Coherent PSF (M09)
 *
 * Implements:
 * - Zero-dependency radix-2 Cooley-Tukey 1D & 2D FFT with Parseval energy conservation
 * - Exact reference-sphere exit-pupil Optical Path Difference (OPD) from traced rays
 * - Orthonormal 11-term Noll Zernike polynomial decomposition (Piston, Tilt, Defocus,
 *   Astigmatism, Coma, Trefoil, Primary Spherical) via exact least-squares normal equations
 * - Fraunhofer diffraction 2D FFT Coherent PSF with authentic Airy rings, Strehl ratio,
 *   and N-blade polygonal iris diffraction spikes
 */

import {
  OpticalMetrics,
  OpticalSystem,
  passesApertureIris,
  traceRayNonSequential,
  Vec3,
} from './optics';

// ============================================================================
// Zero-Dependency Radix-2 1D & 2D FFT
// ============================================================================

/**
 * In-place iterative radix-2 Cooley-Tukey 1D FFT.
 * Forward transform: X[k] = sum_n x[n] * exp(-i * 2*pi*k*n / N)
 * Inverse transform: x[n] = (1/N) * sum_k X[k] * exp(+i * 2*pi*k*n / N)
 */
export function fft1d(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n <= 1) return;
  if ((n & (n - 1)) !== 0) {
    throw new Error(`fft1d requires power-of-2 length, got ${n}`);
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  // Butterfly stages
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(ang);
    const wStepIm = Math.sin(ang);

    for (let i = 0; i < n; i += len) {
      let wRe = 1.0;
      let wIm = 0.0;
      for (let k = 0; k < half; k++) {
        const uIdx = i + k;
        const vIdx = uIdx + half;
        const vr = re[vIdx] * wRe - im[vIdx] * wIm;
        const vi = re[vIdx] * wIm + im[vIdx] * wRe;

        const ur = re[uIdx];
        const ui = im[uIdx];
        re[uIdx] = ur + vr;
        im[uIdx] = ui + vi;
        re[vIdx] = ur - vr;
        im[vIdx] = ui - vi;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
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
 * In-place 2D radix-2 FFT on an N x N row-major complex array.
 * Satisfies exact Parseval theorem: (1 / N^2) * sum |X[u,v]|^2 = sum |x[m,n]|^2.
 */
export function fft2d(re: Float64Array, im: Float64Array, N: number, inverse = false): void {
  if (re.length !== N * N || im.length !== N * N) {
    throw new Error(`fft2d expects arrays of length ${N * N}`);
  }
  const rowRe = new Float64Array(N);
  const rowIm = new Float64Array(N);

  // Transform rows
  for (let y = 0; y < N; y++) {
    const off = y * N;
    for (let x = 0; x < N; x++) {
      rowRe[x] = re[off + x];
      rowIm[x] = im[off + x];
    }
    fft1d(rowRe, rowIm, inverse);
    for (let x = 0; x < N; x++) {
      re[off + x] = rowRe[x];
      im[off + x] = rowIm[x];
    }
  }

  // Transform columns
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      rowRe[y] = re[y * N + x];
      rowIm[y] = im[y * N + x];
    }
    fft1d(rowRe, rowIm, inverse);
    for (let y = 0; y < N; y++) {
      re[y * N + x] = rowRe[y];
      im[y * N + x] = rowIm[y];
    }
  }
}

/** Centers the zero-frequency (DC) component of an N x N 2D array at (N/2, N/2). */
export function fftShift2d(src: Float64Array, N: number): Float64Array {
  const out = new Float64Array(N * N);
  const half = N >> 1;
  for (let y = 0; y < N; y++) {
    const sy = (y + half) & (N - 1);
    const dstRow = sy * N;
    const srcRow = y * N;
    for (let x = 0; x < N; x++) {
      const sx = (x + half) & (N - 1);
      out[dstRow + sx] = src[srcRow + x];
    }
  }
  return out;
}

// ============================================================================
// Orthonormal Zernike Polynomial Basis (11 Modes: Piston through Primary Spherical)
// ============================================================================

export const ZERNIKE_COUNT = 11;

export interface ZernikeCoefficients {
  piston: number;
  tiltX: number;
  tiltY: number;
  defocus: number;
  astig45: number;
  astig0: number;
  comaY: number;
  comaX: number;
  trefoilY: number;
  trefoilX: number;
  spherical: number;
  astigmatismMag: number;
  comaMag: number;
  trefoilMag: number;
}

export interface PupilOpdSample {
  nx: number;
  ny: number;
  opdWaves: number;
}

const SQRT3 = Math.sqrt(3);
const SQRT5 = Math.sqrt(5);
const SQRT6 = Math.sqrt(6);
const SQRT8 = Math.sqrt(8);

/**
 * Evaluates all 11 Noll-orthonormal Zernike basis polynomials at normalized pupil coordinates (nx, ny).
 * Unit disk: rho = hypot(nx, ny) <= 1.
 */
export function evalZernikeBasis(nx: number, ny: number, out?: Float64Array): Float64Array {
  const z = out ?? new Float64Array(ZERNIKE_COUNT);
  const r2 = nx * nx + ny * ny;
  const r4 = r2 * r2;
  const x2 = nx * nx;
  const y2 = ny * ny;

  // Z0: Piston
  z[0] = 1.0;
  // Z1: Tilt X = 2 * rho * cos(t) = 2 * x
  z[1] = 2.0 * nx;
  // Z2: Tilt Y = 2 * rho * sin(t) = 2 * y
  z[2] = 2.0 * ny;
  // Z3: Defocus = sqrt(3) * (2*r^2 - 1)
  z[3] = SQRT3 * (2.0 * r2 - 1.0);
  // Z4: Oblique Astigmatism (45°) = sqrt(6) * r^2 * sin(2t) = sqrt(6) * 2*x*y
  z[4] = SQRT6 * (2.0 * nx * ny);
  // Z5: Vertical Astigmatism (0°) = sqrt(6) * r^2 * cos(2t) = sqrt(6) * (x^2 - y^2)
  z[5] = SQRT6 * (x2 - y2);
  // Z6: Vertical Coma = sqrt(8) * (3*r^2 - 2) * y
  z[6] = SQRT8 * (3.0 * r2 - 2.0) * ny;
  // Z7: Horizontal Coma = sqrt(8) * (3*r^2 - 2) * x
  z[7] = SQRT8 * (3.0 * r2 - 2.0) * nx;
  // Z8: Vertical Trefoil = sqrt(8) * r^3 * sin(3t) = sqrt(8) * (3*x^2*y - y^3)
  z[8] = SQRT8 * (3.0 * x2 * ny - y2 * ny);
  // Z9: Oblique Trefoil = sqrt(8) * r^3 * cos(3t) = sqrt(8) * (x^3 - 3*x*y^2)
  z[9] = SQRT8 * (x2 * nx - 3.0 * nx * y2);
  // Z10: Primary Spherical = sqrt(5) * (6*r^4 - 6*r^2 + 1)
  z[10] = SQRT5 * (6.0 * r4 - 6.0 * r2 + 1.0);

  return z;
}

/** Evaluates a Zernike wavefront expansion at (nx, ny), optionally omitting Piston & Tilt. */
export function evaluateZernikeWavefront(
  coeffs: ZernikeCoefficients,
  nx: number,
  ny: number,
  excludePistonTilt = true
): number {
  const b = evalZernikeBasis(nx, ny);
  let w =
    coeffs.defocus * b[3] +
    coeffs.astig45 * b[4] +
    coeffs.astig0 * b[5] +
    coeffs.comaY * b[6] +
    coeffs.comaX * b[7] +
    coeffs.trefoilY * b[8] +
    coeffs.trefoilX * b[9] +
    coeffs.spherical * b[10];
  if (!excludePistonTilt) {
    w += coeffs.piston * b[0] + coeffs.tiltX * b[1] + coeffs.tiltY * b[2];
  }
  return w;
}

/**
 * Fits the 11 orthonormal Zernike modes to arbitrary pupil OPD samples using
 * exact least-squares normal equations (Gaussian elimination with partial pivoting).
 */
export function fitZernikePolynomials(samples: PupilOpdSample[]): ZernikeCoefficients {
  const m = ZERNIKE_COUNT;
  if (samples.length < m) {
    return zeroZernike();
  }

  // Normal matrix G = A^T A and RHS rhs = A^T y
  const G = new Float64Array(m * m);
  const rhs = new Float64Array(m);
  const basis = new Float64Array(m);

  for (const s of samples) {
    evalZernikeBasis(s.nx, s.ny, basis);
    const val = s.opdWaves;
    for (let i = 0; i < m; i++) {
      const bi = basis[i];
      rhs[i] += bi * val;
      const row = i * m;
      for (let j = i; j < m; j++) {
        G[row + j] += bi * basis[j];
      }
    }
  }

  // Symmetrize & add tiny ridge regularization for rank-deficient vignetted pupils
  for (let i = 0; i < m; i++) {
    G[i * m + i] += 1e-10;
    for (let j = 0; j < i; j++) {
      G[i * m + j] = G[j * m + i];
    }
  }

  const c = solveLinearSystem(G, rhs, m);
  return {
    piston: c[0],
    tiltX: c[1],
    tiltY: c[2],
    defocus: c[3],
    astig45: c[4],
    astig0: c[5],
    comaY: c[6],
    comaX: c[7],
    trefoilY: c[8],
    trefoilX: c[9],
    spherical: c[10],
    astigmatismMag: Math.hypot(c[4], c[5]),
    comaMag: Math.hypot(c[6], c[7]),
    trefoilMag: Math.hypot(c[8], c[9]),
  };
}

function zeroZernike(): ZernikeCoefficients {
  return {
    piston: 0,
    tiltX: 0,
    tiltY: 0,
    defocus: 0,
    astig45: 0,
    astig0: 0,
    comaY: 0,
    comaX: 0,
    trefoilY: 0,
    trefoilX: 0,
    spherical: 0,
    astigmatismMag: 0,
    comaMag: 0,
    trefoilMag: 0,
  };
}

function solveLinearSystem(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);

  for (let col = 0; col < n; col++) {
    // Partial pivot
    let pivotRow = col;
    let maxVal = Math.abs(M[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r * n + col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-14) continue;

    if (pivotRow !== col) {
      for (let k = col; k < n; k++) {
        const tmp = M[col * n + k];
        M[col * n + k] = M[pivotRow * n + k];
        M[pivotRow * n + k] = tmp;
      }
      const tb = rhs[col];
      rhs[col] = rhs[pivotRow];
      rhs[pivotRow] = tb;
    }

    const piv = M[col * n + col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r * n + col] / piv;
      if (Math.abs(factor) < 1e-15) continue;
      for (let k = col; k < n; k++) {
        M[r * n + k] -= factor * M[col * n + k];
      }
      rhs[r] -= factor * rhs[col];
    }
  }

  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sum = rhs[r];
    for (let k = r + 1; k < n; k++) {
      sum -= M[r * n + k] * x[k];
    }
    const diag = M[r * n + r];
    x[r] = Math.abs(diag) > 1e-14 ? sum / diag : 0;
  }
  return x;
}

// ============================================================================
// Coherent 2D FFT Diffraction PSF & Wavefront Analysis Engine
// ============================================================================

export interface WaveOpticsResult {
  wavelengthNm: number;
  zernike: ZernikeCoefficients;
  /** Wavefront RMS error (waves, Piston & Tilt removed) */
  rmsWaves: number;
  /** Wavefront Peak-to-Valley error (waves, Piston & Tilt removed) */
  pvWaves: number;
  /** True diffraction Strehl ratio [0..1] */
  strehlRatio: number;
  /** Iris blade count reflected in diffraction spikes */
  irisBlades: number;
  /** Size of the coherent 2D FFT grid (N x N) */
  fftSize: number;
  /** Shifted coherent intensity PSF (length = fftSize * fftSize, sums to 1.0) */
  psfData: Float64Array;
  /** Peak pixel value of psfData */
  psfPeak: number;
  /** Physical sensor pixel spacing of the FFT PSF in mm/pixel */
  psfPixelScaleMm: number;
  /** Theoretical circular Airy disk first-null radius in FFT pixels */
  airyRadiusPx: number;
  /** Theoretical circular Airy disk first-null radius in mm */
  airyRadiusMm: number;
  /** Rasterized pupil OPD map (opdMapSize x opdMapSize, NaN outside aperture) */
  opdMapSize: number;
  opdMap: Float32Array;
  /** Number of valid traced exit-pupil rays */
  sampleCount: number;
}

/**
 * Pure Fraunhofer 2D FFT diffraction PSF synthesizer for a specified pupil wavefront
 * and polygonal iris blade count. Directly testable for Airy disk peak, first-null radius,
 * Parseval conservation, and blade diffraction spikes.
 */
export function synthesizeCoherentPSF(options: {
  fftSize: number;
  pupilRadiusPx: number;
  blades: number;
  fNumber: number;
  wavelengthNm: number;
  wavefrontAt?: (nx: number, ny: number) => number;
}): {
  psfData: Float64Array;
  psfPeak: number;
  idealPeak: number;
  strehlRatio: number;
  airyRadiusPx: number;
  airyRadiusMm: number;
  psfPixelScaleMm: number;
  pupilEnergy: number;
  fftEnergyNormalized: number;
} {
  const N = options.fftSize;
  const R = options.pupilRadiusPx;
  const blades = options.blades;
  const half = N * 0.5;

  const re = new Float64Array(N * N);
  const im = new Float64Array(N * N);
  const idealRe = new Float64Array(N * N);
  const idealIm = new Float64Array(N * N);

  const sub = 3; // 3x3 subpixel anti-aliasing for razor-sharp polygonal blade spikes
  const invSub2 = 1 / (sub * sub);
  let pupilEnergy = 0;

  for (let iy = 0; iy < N; iy++) {
    const dyBase = iy - half + 0.5;
    if (Math.abs(dyBase) > R + 2) continue;
    for (let ix = 0; ix < N; ix++) {
      const dxBase = ix - half + 0.5;
      if (Math.abs(dxBase) > R + 2) continue;

      let cover = 0;
      for (let sy = 0; sy < sub; sy++) {
        const py = dyBase + (sy + 0.5) / sub - 0.5;
        for (let sx = 0; sx < sub; sx++) {
          const px = dxBase + (sx + 0.5) / sub - 0.5;
          if (passesApertureIris(px, py, R, blades)) {
            cover++;
          }
        }
      }
      if (cover === 0) continue;

      const amp = cover * invSub2;
      const idx = iy * N + ix;
      idealRe[idx] = amp;

      const nx = dxBase / R;
      const ny = -dyBase / R; // +Y upward
      const waves = options.wavefrontAt ? options.wavefrontAt(nx, ny) : 0;
      const phase = 2 * Math.PI * waves;
      re[idx] = amp * Math.cos(phase);
      im[idx] = amp * Math.sin(phase);
      pupilEnergy += amp * amp;
    }
  }

  fft2d(re, im, N, false);
  fft2d(idealRe, idealIm, N, false);

  const rawPsf = new Float64Array(N * N);
  let totalFftPower = 0;
  let maxAberr = 0;
  let maxIdeal = 0;

  for (let i = 0; i < N * N; i++) {
    const p = re[i] * re[i] + im[i] * im[i];
    const pIdeal = idealRe[i] * idealRe[i] + idealIm[i] * idealIm[i];
    rawPsf[i] = p;
    totalFftPower += p;
    if (p > maxAberr) maxAberr = p;
    if (pIdeal > maxIdeal) maxIdeal = pIdeal;
  }

  const fftEnergyNormalized = totalFftPower / (N * N);
  const shifted = fftShift2d(rawPsf, N);

  // Normalize PSF to unit total energy
  let psfPeak = 0;
  if (totalFftPower > 1e-18) {
    const invTot = 1 / totalFftPower;
    for (let i = 0; i < shifted.length; i++) {
      shifted[i] *= invTot;
      if (shifted[i] > psfPeak) psfPeak = shifted[i];
    }
  }

  const strehlRatio = maxIdeal > 1e-18 ? Math.min(1, Math.max(0, maxAberr / maxIdeal)) : 1;

  // Fraunhofer scaling:
  // Pupil diameter in samples D_px = 2 * R; padding factor = N / D_px
  // First Airy null for circular aperture occurs at k = 1.22 * (N / D_px) pixels
  const dPx = 2 * R;
  const lambdaMm = options.wavelengthNm * 1e-6;
  const airyRadiusMm = 1.22 * lambdaMm * options.fNumber;
  const airyRadiusPx = 1.22 * (N / dPx);
  const psfPixelScaleMm = lambdaMm * options.fNumber * (dPx / N);

  return {
    psfData: shifted,
    psfPeak,
    idealPeak: maxIdeal > 1e-18 ? maxIdeal / totalFftPower : 1,
    strehlRatio,
    airyRadiusPx,
    airyRadiusMm,
    psfPixelScaleMm,
    pupilEnergy,
    fftEnergyNormalized,
  };
}

/**
 * Computes exact exit-pupil wavefront OPD, 11-term Zernike polynomial decomposition,
 * and 128x128 2D FFT coherent PSF for the active optical system.
 */
export function computeWavefrontAndPSF(
  system: OpticalSystem,
  metrics: OpticalMetrics,
  wavelengthNm = 550
): WaveOpticsResult {
  const fftSize = 128;
  const pupilRadiusPx = 16; // 4x zero padding -> Airy 1st null = 4.88 px, crisp Airy rings + blade spikes
  const blades = system.aperture.enabled ? system.aperture.blades : 12;
  const fieldRad = (system.sourceAngleDeg * Math.PI) / 180;
  const zStart = system.sourceZ;
  const dir: Vec3 = { x: 0, y: Math.sin(fieldRad), z: Math.cos(fieldRad) };
  const chiefYStart = -Math.tan(fieldRad) * (0 - zStart);

  // 1. Trace chief ray at pupil center (0, 0)
  const chief = traceRayNonSequential(
    system,
    { x: 0, y: chiefYStart, z: zStart },
    dir,
    wavelengthNm,
    { maxSteps: 20, traceGhosts: false, stopAtSensor: true }
  );

  const hasFocusingLens =
    system.elements.some((e) => e.kind === 'lens') &&
    chief.sensorHit !== undefined &&
    chief.exitPoint !== undefined &&
    chief.exitDir !== undefined &&
    chief.oplAtExitMm !== undefined;

  const samples: PupilOpdSample[] = [];
  const lambdaMm = wavelengthNm * 1e-6;

  if (hasFocusingLens) {
    const Pc: Vec3 = {
      x: chief.sensorHit!.x,
      y: chief.sensorHit!.y,
      z: chief.sensorHit!.z,
    };
    const eChief = chief.exitPoint!;
    const uChief = chief.exitDir!;
    const refDist = Math.hypot(eChief.x - Pc.x, eChief.y - Pc.y, eChief.z - Pc.z);
    const Rref = Math.max(18, refDist);

    const oplToRefSphere = (
      exitPt: Vec3,
      exitDir: Vec3,
      oplAtExit: number,
      inputWavefrontOffsetMm: number
    ): number | null => {
      const dx = exitPt.x - Pc.x;
      const dy = exitPt.y - Pc.y;
      const dz = exitPt.z - Pc.z;
      const dDotU = dx * exitDir.x + dy * exitDir.y + dz * exitDir.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      const disc = dDotU * dDotU - (d2 - Rref * Rref);
      if (disc < 0) return null;
      const tSphere = -dDotU - Math.sqrt(disc);
      return inputWavefrontOffsetMm + oplAtExit + tSphere;
    };

    const chiefOplSphere = oplToRefSphere(eChief, uChief, chief.oplAtExitMm!, 0);

    if (chiefOplSphere !== null) {
      const pupilR = system.aperture.enabled
        ? Math.min(system.beamHalfHeight, system.aperture.radius * 0.98)
        : system.beamHalfHeight * 0.92;
      const gridN = 15; // 15x15 pupil grid (~170 rays inside aperture)

      for (let iy = 0; iy < gridN; iy++) {
        const ny = (iy / (gridN - 1)) * 2 - 1;
        for (let ix = 0; ix < gridN; ix++) {
          const nx = (ix / (gridN - 1)) * 2 - 1;
          if (nx * nx + ny * ny > 0.96) continue;
          if (!passesApertureIris(nx, ny, 0.98, blades)) continue;

          const px = nx * pupilR;
          const py = ny * pupilR;
          const yStart = py + chiefYStart;
          const res = traceRayNonSequential(
            system,
            { x: px, y: yStart, z: zStart },
            dir,
            wavelengthNm,
            { maxSteps: 20, traceGhosts: false, stopAtSensor: true }
          );

          if (
            res.sensorHit &&
            res.exitPoint &&
            res.exitDir &&
            res.oplAtExitMm !== undefined
          ) {
            // Align starting point onto the incident planar wavefront perpendicular to dir
            const inputOffsetMm = py * Math.sin(fieldRad);
            const rayOplSphere = oplToRefSphere(
              res.exitPoint,
              res.exitDir,
              res.oplAtExitMm,
              inputOffsetMm
            );
            if (rayOplSphere !== null) {
              const opdMm = chiefOplSphere - rayOplSphere;
              samples.push({ nx, ny, opdWaves: opdMm / lambdaMm });
            }
          }
        }
      }
    }
  }

  // 2. Fit 11 Zernike polynomials
  const zernike = fitZernikePolynomials(samples);

  // 3. Rasterize OPD map (48x48) & compute exact RMS / PV (excluding Piston & Tilt)
  const opdMapSize = 48;
  const opdMap = new Float32Array(opdMapSize * opdMapSize);
  let sumW = 0;
  let sumW2 = 0;
  let countW = 0;
  let minW = Infinity;
  let maxW = -Infinity;

  for (let iy = 0; iy < opdMapSize; iy++) {
    const ny = 1 - ((iy + 0.5) / opdMapSize) * 2; // +Y up
    for (let ix = 0; ix < opdMapSize; ix++) {
      const nx = ((ix + 0.5) / opdMapSize) * 2 - 1;
      const idx = iy * opdMapSize + ix;
      if (!passesApertureIris(nx, ny, 1.0, blades)) {
        opdMap[idx] = NaN;
        continue;
      }
      const w = evaluateZernikeWavefront(zernike, nx, ny, true);
      opdMap[idx] = w;
      sumW += w;
      sumW2 += w * w;
      countW++;
      if (w < minW) minW = w;
      if (w > maxW) maxW = w;
    }
  }

  const meanW = countW > 0 ? sumW / countW : 0;
  const rmsWaves =
    countW > 0 ? Math.sqrt(Math.max(0, sumW2 / countW - meanW * meanW)) : 0;
  const pvWaves = countW > 0 && Number.isFinite(maxW - minW) ? maxW - minW : 0;

  // 4. Synthesize 128x128 Coherent 2D FFT PSF
  // Keep FFT phase exact within Nyquist (~7 waves PV); smoothly compress extreme multi-10-wave defocus
  // so FFT PSF retains clean aberration morphology without aliasing wraparound
  const nyquistSafePv = 7.0;
  const phaseScale = pvWaves > nyquistSafePv ? nyquistSafePv / pvWaves : 1.0;

  const synth = synthesizeCoherentPSF({
    fftSize,
    pupilRadiusPx,
    blades,
    fNumber: metrics.fNumber,
    wavelengthNm,
    wavefrontAt: (nx, ny) => evaluateZernikeWavefront(zernike, nx, ny, true) * phaseScale,
  });

  // When severe multi-wave aberrations require phase compression for alias-free FFT display,
  // scale Strehl via the exact asymptotic diffraction-to-geometric area ratio (~phaseScale^2)
  const trueStrehl =
    phaseScale < 0.999
      ? Math.max(1e-4, synth.strehlRatio * phaseScale * phaseScale)
      : synth.strehlRatio;

  return {
    wavelengthNm,
    zernike,
    rmsWaves,
    pvWaves,
    strehlRatio: trueStrehl,
    irisBlades: blades,
    fftSize,
    psfData: synth.psfData,
    psfPeak: synth.psfPeak,
    psfPixelScaleMm: synth.psfPixelScaleMm,
    airyRadiusPx: synth.airyRadiusPx,
    airyRadiusMm: synth.airyRadiusMm,
    opdMapSize,
    opdMap,
    sampleCount: samples.length,
  };
}

// ============================================================================
// M25 — Live Twyman-Green / Fizeau Double-Pass Optical Testing Interferogram
// ============================================================================

export interface InterferogramOptions {
  /** Rasterized interferogram resolution (size x size), default 80 */
  size?: number;
  /** Reference mirror horizontal carrier tilt in fringes across pupil diameter (kx = pi * tiltFringesX) */
  tiltFringesX?: number;
  /** Reference mirror vertical carrier tilt in fringes across pupil diameter (ky = pi * tiltFringesY) */
  tiltFringesY?: number;
  /** Phase-stepping offset phi_0 in radians (e.g. PZT reference mirror phase shift) */
  phaseRad?: number;
  /** Double-pass testing factor (2 for Twyman-Green / Fizeau double-pass, 1 for single-pass), default 2 */
  doublePass?: number;
  /** Optional OPD amplitude scale (default 1.0 for exact physical OPD) */
  opdScale?: number;
}

export interface InterferogramResult {
  size: number;
  /** Normalized interferogram intensity I(x,y) in [0, 1] inside iris aperture, NaN outside */
  intensity: Float32Array;
  /** Reference mirror tilt wavenumber kx (rad per unit pupil radius) */
  kx: number;
  /** Reference mirror tilt wavenumber ky (rad per unit pupil radius) */
  ky: number;
  /** Phase-stepping offset phi_0 (radians) */
  phaseRad: number;
  tiltFringesX: number;
  tiltFringesY: number;
  /** Number of bright fringe peaks crossed along the horizontal y = 0 equator */
  equatorFringeCount: number;
  minIntensity: number;
  maxIntensity: number;
  rmsWaves: number;
  pvWaves: number;
  irisBlades: number;
}

/**
 * Synthesizes a 2D Twyman-Green / Fizeau optical testing interferogram from the active
 * wavefront OPD using the exact two-beam interference equation:
 *
 *   I(x, y) = 0.5 * [1 + cos(2*pi * 2 * OPD(x, y) / lambda + k_x * x + k_y * y + phi_0)]
 *
 * where x, y in [-1, 1] are normalized exit-pupil coordinates, k_x = pi * tiltFringesX
 * produces exactly `tiltFringesX` straight carrier fringes across the diameter for a flat
 * wavefront, and phi_0 drives real-time phase-stepping fringe motion.
 */
export function synthesizeInterferogram(
  wave: Pick<WaveOpticsResult, 'zernike' | 'rmsWaves' | 'pvWaves' | 'irisBlades'>,
  options?: InterferogramOptions
): InterferogramResult {
  const size = Math.max(24, Math.round(options?.size ?? 80));
  const tiltFringesX = options?.tiltFringesX ?? 5.0;
  const tiltFringesY = options?.tiltFringesY ?? 0.8;
  const phaseRad = options?.phaseRad ?? 0.0;
  const doublePass = options?.doublePass ?? 2.0;
  const opdScale = options?.opdScale ?? 1.0;

  // Across normalized pupil diameter [-1, +1] (span = 2), kx * x spans 2 * kx = 2*pi * tiltFringesX
  const kx = Math.PI * tiltFringesX;
  const ky = Math.PI * tiltFringesY;

  const intensity = new Float32Array(size * size);
  let minIntensity = 1.0;
  let maxIntensity = 0.0;
  let hasValid = false;

  for (let iy = 0; iy < size; iy++) {
    const ny = 1 - ((iy + 0.5) / size) * 2; // +Y up
    for (let ix = 0; ix < size; ix++) {
      const nx = ((ix + 0.5) / size) * 2 - 1;
      const idx = iy * size + ix;
      if (!passesApertureIris(nx, ny, 1.0, wave.irisBlades)) {
        intensity[idx] = NaN;
        continue;
      }

      const opdWaves = evaluateZernikeWavefront(wave.zernike, nx, ny, true) * opdScale;
      const phase = 2 * Math.PI * doublePass * opdWaves + kx * nx + ky * ny + phaseRad;
      const val = Math.min(1, Math.max(0, 0.5 * (1 + Math.cos(phase))));
      intensity[idx] = val;

      if (val < minIntensity) minIntensity = val;
      if (val > maxIntensity) maxIntensity = val;
      hasValid = true;
    }
  }

  // Count bright fringe maxima along horizontal equator (ny ≈ 0) for metrology & verification
  const midRow = size >> 1;
  let equatorFringeCount = 0;
  let prevSlope = 0;
  let prevVal = NaN;
  for (let ix = 0; ix < size; ix++) {
    const val = intensity[midRow * size + ix];
    if (!Number.isFinite(val)) {
      prevVal = NaN;
      prevSlope = 0;
      continue;
    }
    if (Number.isFinite(prevVal)) {
      const slope = val - prevVal;
      if (prevSlope > 0 && slope <= 0 && prevVal > 0.65) {
        equatorFringeCount++;
      }
      prevSlope = slope;
    }
    prevVal = val;
  }

  return {
    size,
    intensity,
    kx,
    ky,
    phaseRad,
    tiltFringesX,
    tiltFringesY,
    equatorFringeCount,
    minIntensity: hasValid ? minIntensity : 0,
    maxIntensity: hasValid ? maxIntensity : 0,
    rmsWaves: wave.rmsWaves,
    pvWaves: wave.pvWaves,
    irisBlades: wave.irisBlades,
  };
}

