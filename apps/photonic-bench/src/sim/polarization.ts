/**
 * Photonic Bench — Polarization Optics, Jones Calculus & Stress-Birefringence Engine (M10)
 *
 * Implements:
 * - Complex Jones vector [Ep, Es] & 2x2 Jones matrix algebra
 * - Ideal linear polarizer P(theta) (obeying Malus's law I = I0 cos^2(theta))
 * - Quarter-wave plate (QWP) and arbitrary linear retarder W(phi, delta)
 * - Exact complex Fresnel amplitude coefficients (rs, rp, ts, tp) including
 *   Brewster angle zero p-reflection (rp = 0 at tan(theta_B) = n2/n1) and TIR phase retardance
 * - Stokes parameters (S0, S1, S2, S3) & Degree of Polarization
 * - Photoelastic stress-birefringence Michel-Lévy rainbow fringe spectral integrator
 */

import { cie1931XYZ } from './glass';

export interface Complex {
  re: number;
  im: number;
}

/** Jones electric field vector in the local (p = meridional/in-plane, s = sagittal/out-of-plane) basis */
export interface JonesVector {
  ep: Complex;
  es: Complex;
}

export interface JonesMatrix {
  m00: Complex;
  m01: Complex;
  m10: Complex;
  m11: Complex;
}

export interface PolarizationSettings {
  /** Whether Polarization Overlay & Jones ray-modulation mode is active */
  enabled: boolean;
  /** Input linear polarizer transmission axis angle in degrees (0° = p-pol, 90° = s-pol) */
  polarizerAngleDeg: number;
  /** Whether a quarter-wave plate (fast axis at 45°) follows the input polarizer (circular polarization) */
  quarterWavePlate: boolean;
  /** Mechanical mounting stress-birefringence strength [0..1] for photoelastic glass fringes */
  stressBirefringence: number;
}

export const DEFAULT_POLARIZATION_SETTINGS: PolarizationSettings = {
  enabled: false,
  polarizerAngleDeg: 0,
  quarterWavePlate: false,
  stressBirefringence: 0.65,
};

export interface FresnelAmplitudeResult {
  rs: Complex;
  rp: Complex;
  ts: Complex;
  tp: Complex;
  Rs: number;
  Rp: number;
  Ts: number;
  Tp: number;
  tir: boolean;
  cosThetaT: number;
  /** Brewster angle for this interface in radians: atan(n2 / n1) */
  brewsterAngleRad: number;
  /** Whether incidence is within 3.5 degrees of Brewster's angle */
  nearBrewster: boolean;
}

export interface StokesVector {
  s0: number;
  s1: number;
  s2: number;
  s3: number;
  dop: number;
  /** Linear polarization orientation angle in radians [-pi/2, pi/2] */
  azimuthRad: number;
  /** Ellipticity angle in radians [-pi/4, pi/4] (+pi/4 = right circular) */
  ellipticityRad: number;
}

// ============================================================================
// Complex Arithmetic Helpers
// ============================================================================

export function cpx(re: number, im = 0): Complex {
  return { re, im };
}

export function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

export function cSub(a: Complex, b: Complex): Complex {
  return { re: a.re - b.re, im: a.im - b.im };
}

export function cMul(a: Complex, b: Complex): Complex {
  return {
    re: a.re * b.re - a.im * b.im,
    im: a.re * b.im + a.im * b.re,
  };
}

export function cDiv(a: Complex, b: Complex): Complex {
  const denom = b.re * b.re + b.im * b.im;
  if (denom < 1e-30) return { re: 0, im: 0 };
  return {
    re: (a.re * b.re + a.im * b.im) / denom,
    im: (a.im * b.re - a.re * b.im) / denom,
  };
}

export function cConj(a: Complex): Complex {
  return { re: a.re, im: -a.im };
}

export function cAbsSq(a: Complex): number {
  return a.re * a.re + a.im * a.im;
}

export function cExpI(phi: number): Complex {
  return { re: Math.cos(phi), im: Math.sin(phi) };
}

// ============================================================================
// Jones Vectors, Polarizers, Waveplates & Stokes Analysis
// ============================================================================

export function jonesLinear(angleRad: number, amplitude = 1.0): JonesVector {
  return {
    ep: cpx(amplitude * Math.cos(angleRad), 0),
    es: cpx(amplitude * Math.sin(angleRad), 0),
  };
}

export function jonesIntensity(j: JonesVector): number {
  return cAbsSq(j.ep) + cAbsSq(j.es);
}

export function applyJonesMatrix(m: JonesMatrix, j: JonesVector): JonesVector {
  return {
    ep: cAdd(cMul(m.m00, j.ep), cMul(m.m01, j.es)),
    es: cAdd(cMul(m.m10, j.ep), cMul(m.m11, j.es)),
  };
}

export function multiplyJonesMatrices(a: JonesMatrix, b: JonesMatrix): JonesMatrix {
  return {
    m00: cAdd(cMul(a.m00, b.m00), cMul(a.m01, b.m10)),
    m01: cAdd(cMul(a.m00, b.m01), cMul(a.m01, b.m11)),
    m10: cAdd(cMul(a.m10, b.m00), cMul(a.m11, b.m10)),
    m11: cAdd(cMul(a.m10, b.m01), cMul(a.m11, b.m11)),
  };
}

/** Ideal linear polarizer with transmission axis at angle `thetaRad` from the p-axis. */
export function jonesLinearPolarizer(thetaRad: number): JonesMatrix {
  const c = Math.cos(thetaRad);
  const s = Math.sin(thetaRad);
  return {
    m00: cpx(c * c, 0),
    m01: cpx(c * s, 0),
    m10: cpx(c * s, 0),
    m11: cpx(s * s, 0),
  };
}

/**
 * General linear waveplate / birefringent retarder with fast axis at `fastAxisRad`
 * and phase retardance `retardanceRad` (pi/2 = quarter-wave plate, pi = half-wave plate).
 */
export function jonesWaveplate(fastAxisRad: number, retardanceRad: number): JonesMatrix {
  const c = Math.cos(fastAxisRad);
  const s = Math.sin(fastAxisRad);
  const c2 = c * c;
  const s2 = s * s;
  const cs = c * s;
  // Phase factor exp(-i * delta) along slow axis
  const e = cExpI(-retardanceRad);
  const oneMinusE = cSub(cpx(1, 0), e);

  return {
    m00: cAdd(cpx(c2, 0), cMul(cpx(s2, 0), e)),
    m01: cMul(cpx(cs, 0), oneMinusE),
    m10: cMul(cpx(cs, 0), oneMinusE),
    m11: cAdd(cpx(s2, 0), cMul(cpx(c2, 0), e)),
  };
}

/** Quarter-wave plate (retardance = pi/2) with fast axis at `fastAxisRad`. */
export function jonesQuarterWavePlate(fastAxisRad: number): JonesMatrix {
  return jonesWaveplate(fastAxisRad, Math.PI * 0.5);
}

/** Builds the initial Jones vector produced by the bench polarization source controls. */
export function createSourceJonesVector(settings: PolarizationSettings): JonesVector {
  const alphaRad = (settings.polarizerAngleDeg * Math.PI) / 180;
  let j = jonesLinear(alphaRad, 1.0);
  if (settings.quarterWavePlate) {
    // Fast axis at alpha + 45° converts linear polarization into pure circular polarization
    const qwp = jonesQuarterWavePlate(alphaRad + Math.PI * 0.25);
    j = applyJonesMatrix(qwp, j);
  }
  return j;
}

/** Converts a Jones vector to its exact Stokes parameters (S0, S1, S2, S3). */
export function jonesToStokes(j: JonesVector): StokesVector {
  const ip = cAbsSq(j.ep);
  const is = cAbsSq(j.es);
  const cross = cMul(j.ep, cConj(j.es));

  const s0 = ip + is;
  const s1 = ip - is;
  const s2 = 2 * cross.re;
  const s3 = -2 * cross.im;
  const polMag = Math.sqrt(s1 * s1 + s2 * s2 + s3 * s3);
  const dop = s0 > 1e-12 ? Math.min(1, polMag / s0) : 0;
  const azimuthRad = 0.5 * Math.atan2(s2, s1);
  const ellipticityRad = s0 > 1e-12 ? 0.5 * Math.asin(Math.max(-1, Math.min(1, s3 / s0))) : 0;

  return { s0, s1, s2, s3, dop, azimuthRad, ellipticityRad };
}

// ============================================================================
// Exact Complex Fresnel Amplitude Coefficients & Jones Interface Propagation
// ============================================================================

/** Computes Brewster's angle in radians where p-polarized reflection vanishes identically. */
export function brewsterAngle(n1: number, n2: number): number {
  return Math.atan2(n2, n1);
}

/**
 * Computes exact complex Fresnel amplitude reflection and transmission coefficients
 * (rs, rp, ts, tp) plus energy reflectance/transmittance (Rs, Rp, Ts, Tp) for a
 * dielectric boundary (n1 -> n2), including exact complex TIR phase shifts.
 */
export function fresnelAmplitudes(
  n1: number,
  n2: number,
  cosThetaI: number
): FresnelAmplitudeResult {
  const cosI = Math.min(1, Math.max(0, cosThetaI));
  const sinISq = Math.max(0, 1 - cosI * cosI);
  const thetaI = Math.acos(cosI);
  const thetaB = brewsterAngle(n1, n2);
  const nearBrewster = Math.abs(thetaI - thetaB) <= (3.5 * Math.PI) / 180;

  const eta = n1 / n2;
  const sinTSq = eta * eta * sinISq;

  if (sinTSq >= 1.0 - 1e-12) {
    // Total Internal Reflection: cosThetaT = i * kappa -> complex unit-magnitude reflection phases!
    const kappa = Math.sqrt(Math.max(0, sinTSq - 1));
    const cosTCpx = cpx(0, kappa);
    const n1CosI = cpx(n1 * cosI, 0);
    const n2CosI = cpx(n2 * cosI, 0);
    const n1CosT = cMul(cpx(n1, 0), cosTCpx);
    const n2CosT = cMul(cpx(n2, 0), cosTCpx);

    const rs = cDiv(cSub(n1CosI, n2CosT), cAdd(n1CosI, n2CosT));
    const rp = cDiv(cSub(n2CosI, n1CosT), cAdd(n2CosI, n1CosT));

    return {
      rs,
      rp,
      ts: cpx(0, 0),
      tp: cpx(0, 0),
      Rs: 1,
      Rp: 1,
      Ts: 0,
      Tp: 0,
      tir: true,
      cosThetaT: 0,
      brewsterAngleRad: thetaB,
      nearBrewster: false,
    };
  }

  const cosT = Math.sqrt(Math.max(0, 1 - sinTSq));

  const denomS = n1 * cosI + n2 * cosT;
  const denomP = n2 * cosI + n1 * cosT;

  const rsVal = Math.abs(denomS) > 1e-15 ? (n1 * cosI - n2 * cosT) / denomS : -1;
  const rpVal = Math.abs(denomP) > 1e-15 ? (n2 * cosI - n1 * cosT) / denomP : 1;
  const tsVal = Math.abs(denomS) > 1e-15 ? (2 * n1 * cosI) / denomS : 0;
  const tpVal = Math.abs(denomP) > 1e-15 ? (2 * n1 * cosI) / denomP : 0;

  const Rs = Math.min(1, Math.max(0, rsVal * rsVal));
  const Rp = Math.min(1, Math.max(0, rpVal * rpVal));
  // Flux-normalized transmittance: T = (n2 cosT / (n1 cosI)) * |t|^2 = 1 - R
  const fluxRatio = cosI > 1e-12 ? (n2 * cosT) / (n1 * cosI) : 0;
  const Ts = Math.min(1, Math.max(0, fluxRatio * tsVal * tsVal));
  const Tp = Math.min(1, Math.max(0, fluxRatio * tpVal * tpVal));

  return {
    rs: cpx(rsVal, 0),
    rp: cpx(rpVal, 0),
    ts: cpx(tsVal, 0),
    tp: cpx(tpVal, 0),
    Rs,
    Rp,
    Ts,
    Tp,
    tir: false,
    cosThetaT: cosT,
    brewsterAngleRad: thetaB,
    nearBrewster,
  };
}

/**
 * Propagates a Jones vector across a dielectric interface using exact Fresnel / coating
 * s & p reflectances, returning updated reflected and transmitted Jones states and energy ratios.
 */
export function propagateJonesInterface(
  jIn: JonesVector,
  Rs: number,
  Rp: number,
  amp: FresnelAmplitudeResult
): {
  reflected: JonesVector;
  transmitted: JonesVector;
  R: number;
  T: number;
} {
  const iIn = jonesIntensity(jIn);
  if (iIn < 1e-15) {
    return {
      reflected: { ep: cpx(0, 0), es: cpx(0, 0) },
      transmitted: { ep: cpx(0, 0), es: cpx(0, 0) },
      R: 0,
      T: 0,
    };
  }

  // Preserve exact Fresnel phase signs while respecting thin-film stack Rs/Rp magnitudes
  const rMagP = Math.sqrt(Math.max(0, Math.min(1, Rp)));
  const rMagS = Math.sqrt(Math.max(0, Math.min(1, Rs)));
  const tMagP = Math.sqrt(Math.max(0, 1 - Math.min(1, Rp)));
  const tMagS = Math.sqrt(Math.max(0, 1 - Math.min(1, Rs)));

  let rpScaled: Complex;
  let rsScaled: Complex;
  if (amp.tir) {
    rpScaled = amp.rp;
    rsScaled = amp.rs;
  } else {
    const signP = amp.rp.re < 0 ? -1 : 1;
    const signS = amp.rs.re < 0 ? -1 : 1;
    rpScaled = cpx(signP * rMagP, 0);
    rsScaled = cpx(signS * rMagS, 0);
  }

  const reflected: JonesVector = {
    ep: cMul(rpScaled, jIn.ep),
    es: cMul(rsScaled, jIn.es),
  };

  const transmitted: JonesVector = amp.tir
    ? { ep: cpx(0, 0), es: cpx(0, 0) }
    : {
        ep: cMul(cpx(tMagP, 0), jIn.ep),
        es: cMul(cpx(tMagS, 0), jIn.es),
      };

  const iRef = jonesIntensity(reflected);
  const iTrans = jonesIntensity(transmitted);
  return {
    reflected,
    transmitted,
    R: Math.min(1, Math.max(0, iRef / iIn)),
    T: Math.min(1, Math.max(0, iTrans / iIn)),
  };
}

// ============================================================================
// Stress-Birefringence Photoelastic Michel-Lévy Rainbow Fringes
// ============================================================================

/**
 * Computes the perceived photoelastic interference RGB color [0..255] for a glass
 * sample with optical path retardance `retardanceNm` (OPD = d * delta_n in nm) and
 * principal stress axis angle `stressAxisRad`, observed through the active polarizer +
 * optional quarter-wave plate + crossed analyzer.
 */
export function evaluateBirefringenceRGB(
  retardanceNm: number,
  stressAxisRad: number,
  settings: PolarizationSettings
): [number, number, number] {
  const alphaRad = (settings.polarizerAngleDeg * Math.PI) / 180;
  // Crossed analyzer orthogonal to input polarizer reveals photoelastic stress fringes cleanly
  const analyzer = jonesLinearPolarizer(alphaRad + Math.PI * 0.5);
  const jSource = createSourceJonesVector(settings);

  let X = 0;
  let Y = 0;
  let Z = 0;

  // Integrate exact Jones transmission across the visible band (400..700 nm in 15 nm steps)
  for (let wl = 400; wl <= 700; wl += 15) {
    const phase = (2 * Math.PI * retardanceNm) / wl;
    const sample = jonesWaveplate(stressAxisRad, phase);
    const jAfterSample = applyJonesMatrix(sample, jSource);
    const jOut = applyJonesMatrix(analyzer, jAfterSample);
    const T = jonesIntensity(jOut);

    const [cx, cy, cz] = cie1931XYZ(wl);
    X += T * cx;
    Y += T * cy;
    Z += T * cz;
  }

  // Normalize against D65 white-light reference integral (~7.1 for 15nm steps)
  const norm = 1 / 6.8;
  X *= norm;
  Y *= norm;
  Z *= norm;

  let r = Math.max(0, 3.2406 * X - 1.5372 * Y - 0.4986 * Z);
  let g = Math.max(0, -0.9689 * X + 1.8758 * Y + 0.0415 * Z);
  let b = Math.max(0, 0.0557 * X - 0.2040 * Y + 1.0570 * Z);

  const gamma = (v: number) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  };

  return [
    Math.round(gamma(r) * 255),
    Math.round(gamma(g) * 255),
    Math.round(gamma(b) * 255),
  ];
}

/**
 * Evaluates a physically inspired mounting-stress retardance field inside a lens or prism
 * cross-section in normalized local coordinates (u in [-1, 1] along z, v in [-1, 1] along y).
 * Stress concentrates near mechanical barrel clamping rims (v = +/-1) and internal corners.
 */
export function computeElementStressField(
  u: number,
  v: number,
  glassScale: number,
  stressStrength: number
): { retardanceNm: number; principalAxisRad: number } {
  // Clamping compression at top (v=+1) and bottom (v=-1) barrel flanges + radial gradient
  const r2 = u * u * 0.45 + v * v;
  const edge = (1 - Math.abs(v)) * 3.8;
  const rimStress = Math.pow(Math.abs(v), 1.85) * 1.15 + Math.exp(-(edge * edge)) * 0.62;
  const shear = Math.abs(u * v) * 0.78;
  // Optical path retardance spans 0 .. ~1650 nm (Orders 0 through 3 of Michel-Lévy chart!)
  const retardanceNm = (rimStress + shear + r2 * 0.38) * 1120 * glassScale * stressStrength;
  const principalAxisRad = Math.atan2(v * 0.65, u * 0.9 + 0.25) * 0.48 + 0.62;
  return { retardanceNm, principalAxisRad };
}
