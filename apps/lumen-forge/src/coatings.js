/**
 * LumenForge — 2x2 Abeles Characteristic Transfer-Matrix Thin-Film Optical Coating Engine (M14)
 *
 * Implements exact complex 2x2 Abeles transfer-matrix propagation across arbitrary
 * N-layer dielectric stacks for BOTH s-polarized (TE) and p-polarized (TM) light at
 * normal and oblique incidence across 380–780 nm.
 *
 * Includes:
 * - Authentic thin-film dielectric catalog (MgF2, SiO2, Al2O3, ZrO2, Ta2O5, TiO2, ZnS)
 *   with calibrated Cauchy dispersion n(λ) = A + B/λ² + C/λ⁴
 * - Classic optical coating recipes: Uncoated, Single-Layer λ/4 MgF2, V-Coat 550nm Laser,
 *   Broadband 4-Layer AR (BBAR-4 / Zeiss T*-style), Dielectric Cold Mirror (Bragg stack),
 *   Cinema Cyan/Amber Anamorphic coatings, and editable Custom Stacks
 * - True CIE 1931 D65 reflected sheen chromaticity computation
 * - Dark-lab Spectral Reflectance R(λ) spectrometer canvas renderer (380–780 nm)
 */

import {
  refractiveIndex,
  wavelengthToCIE1931XYZ,
  xyzToLinearSRGB,
  linearToSRGBChannel,
  wavelengthToRGB,
} from './sellmeier.js';

const COAT_EPS = 1e-12;

/**
 * Authentic thin-film dielectric material catalog with Cauchy dispersion:
 *   n(λ) = A + B / λ² + C / λ⁴   (λ in micrometers)
 * Calibrated so n(550 nm) matches published thin-film refractive indices exactly.
 */
export const COATING_MATERIALS = {
  MGF2: {
    id: 'MGF2',
    formula: 'MgF₂',
    name: 'Magnesium Fluoride',
    n550: 1.38,
    A: 1.371853,
    B: 0.00220,
    C: 0.00008,
    role: 'Low-Index AR',
  },
  SIO2: {
    id: 'SIO2',
    formula: 'SiO₂',
    name: 'Silicon Dioxide',
    n550: 1.46,
    A: 1.447751,
    B: 0.00354,
    C: 0.00005,
    role: 'Low-Index Dielectric',
  },
  AL2O3: {
    id: 'AL2O3',
    formula: 'Al₂O₃',
    name: 'Aluminum Oxide',
    n550: 1.65,
    A: 1.630176,
    B: 0.00560,
    C: 0.00012,
    role: 'Mid-Index Binder',
  },
  ZRO2: {
    id: 'ZRO2',
    formula: 'ZrO₂',
    name: 'Zirconium Dioxide',
    n550: 2.05,
    A: 1.995509,
    B: 0.01450,
    C: 0.00060,
    role: 'High-Index AR',
  },
  TA2O5: {
    id: 'TA2O5',
    formula: 'Ta₂O₅',
    name: 'Tantalum Pentoxide',
    n550: 2.15,
    A: 2.082860,
    B: 0.01750,
    C: 0.00085,
    role: 'High-Index BBAR',
  },
  TIO2: {
    id: 'TIO2',
    formula: 'TiO₂',
    name: 'Titanium Dioxide',
    n550: 2.38,
    A: 2.250173,
    B: 0.03200,
    C: 0.00220,
    role: 'Ultra-High Index',
  },
  ZNS: {
    id: 'ZNS',
    formula: 'ZnS',
    name: 'Zinc Sulfide',
    n550: 2.35,
    A: 2.228970,
    B: 0.03000,
    C: 0.00200,
    role: 'High-Index Dichroic',
  },
};

export const COATING_MATERIAL_LIST = Object.values(COATING_MATERIALS);

/**
 * Evaluate Cauchy dispersion refractive index n(λ) for a thin-film coating material.
 * @param {string} materialId - Material key in COATING_MATERIALS
 * @param {number} wavelengthNm - Wavelength in nm (380–780 nm typical)
 * @returns {number}
 */
export function coatingMaterialIndex(materialId, wavelengthNm) {
  const mat = COATING_MATERIALS[materialId];
  if (!mat) {
    return refractiveIndex(materialId, wavelengthNm);
  }
  const lamUm = Math.max(0.28, Math.min(2.5, wavelengthNm * 1e-3));
  const lam2 = lamUm * lamUm;
  return mat.A + mat.B / lam2 + mat.C / (lam2 * lam2);
}

/**
 * Compute physical thickness in nm for a coating layer given optical thickness in QWOT (λ0/4 units)
 * or explicit thicknessNm.
 */
export function layerPhysicalThicknessNm(layer, lambda0 = 550) {
  if (!layer) return 0;
  if (Number.isFinite(layer.thicknessNm) && layer.thicknessNm >= 0) {
    return layer.thicknessNm;
  }
  const qwot = Number.isFinite(layer.qwot) ? Math.max(0, layer.qwot) : 1.0;
  if (qwot <= 0) return 0;
  const refWl = Number.isFinite(layer.lambda0) && layer.lambda0 > 100 ? layer.lambda0 : (lambda0 || 550);
  const n0 = coatingMaterialIndex(layer.material || 'MGF2', refWl);
  return (qwot * refWl) / (4 * n0);
}

/**
 * Classic built-in thin-film optical coating recipes.
 * Layer arrays are ordered from Air-side (index 0) -> Substrate-side (last index).
 */
export const COATING_RECIPES = {
  none: {
    id: 'none',
    name: 'Uncoated Glass',
    shortName: 'Uncoated',
    badge: 'Bare Fresnel',
    lambda0: 550,
    description: 'Bare uncoated glass surface (~4.2%–8% Fresnel reflection per air-glass interface).',
    layers: [],
  },
  mgf2: {
    id: 'mgf2',
    name: 'Single-Layer λ/4 MgF₂',
    shortName: 'MgF₂ λ/4',
    badge: '~1.3% AR',
    lambda0: 550,
    description: 'Classic single-layer quarter-wave MgF₂ anti-reflection coating (~1.3% mid-band on crown glass).',
    layers: [
      { material: 'MGF2', qwot: 1.0 },
    ],
  },
  vcoat: {
    id: 'vcoat',
    name: 'V-Coat 550nm Laser',
    shortName: 'V-Coat 550',
    badge: '<0.05% Notch',
    lambda0: 550,
    description: '2-layer MgF₂ / TiO₂ laser V-coat producing a near-zero (<0.01%) reflectance notch at 550 nm.',
    layers: [
      { material: 'MGF2', qwot: 1.301 },
      { material: 'TIO2', qwot: 0.194 },
    ],
  },
  bbar4: {
    id: 'bbar4',
    name: 'Broadband AR (BBAR-4 · T*)',
    shortName: 'BBAR-4 T*',
    badge: '<0.15% Vis',
    lambda0: 550,
    description: 'Zeiss T* / Leica-style 4-layer MgF₂/Ta₂O₅/SiO₂/Ta₂O₅ broadband AR (<0.35% across 420–680 nm).',
    layers: [
      { material: 'MGF2', qwot: 0.95 },
      { material: 'TA2O5', qwot: 1.98 },
      { material: 'SIO2', qwot: 0.39 },
      { material: 'TA2O5', qwot: 0.20 },
    ],
  },
  bragg: {
    id: 'bragg',
    name: 'Dielectric Cold Mirror (Bragg)',
    shortName: 'Cold Mirror',
    badge: '>99% Stopband',
    lambda0: 550,
    description: '11-layer quarter-wave (TiO₂/SiO₂)⁵ TiO₂ dielectric Bragg mirror / dichroic beam-splitter.',
    layers: [
      { material: 'TIO2', qwot: 1.0 },
      { material: 'SIO2', qwot: 1.0 },
      { material: 'TIO2', qwot: 1.0 },
      { material: 'SIO2', qwot: 1.0 },
      { material: 'TIO2', qwot: 1.0 },
      { material: 'SIO2', qwot: 1.0 },
      { material: 'TIO2', qwot: 1.0 },
      { material: 'SIO2', qwot: 1.0 },
      { material: 'TIO2', qwot: 1.0 },
      { material: 'SIO2', qwot: 1.0 },
      { material: 'TIO2', qwot: 1.0 },
    ],
  },
  custom: {
    id: 'custom',
    name: 'Custom Stack',
    shortName: 'Custom',
    badge: 'N-Layer',
    lambda0: 550,
    description: 'User-defined arbitrary multi-layer thin-film stack (Air → Substrate).',
    layers: [
      { material: 'MGF2', qwot: 1.0 },
      { material: 'ZRO2', qwot: 2.0 },
      { material: 'AL2O3', qwot: 0.5 },
    ],
  },
  anamorphic_cyan: {
    id: 'anamorphic_cyan',
    name: 'Cinema Cyan Flare Coat',
    shortName: 'Cyan Flare',
    badge: '475nm Streak',
    lambda0: 475,
    description: 'High-index ZrO₂ quarter-wave cinema coating tuned for iconic 475 nm cyan anamorphic flare.',
    layers: [
      { material: 'ZRO2', qwot: 1.0 },
    ],
    cinemaOnly: true,
  },
  anamorphic_amber: {
    id: 'anamorphic_amber',
    name: 'Cinema Amber Flare Coat',
    shortName: 'Amber Flare',
    badge: '605nm Streak',
    lambda0: 605,
    description: 'High-index ZrO₂ quarter-wave cinema coating tuned for warm 605 nm amber anamorphic flare.',
    layers: [
      { material: 'ZRO2', qwot: 1.0 },
    ],
    cinemaOnly: true,
  },
};

export const PRIMARY_COATING_RECIPES = [
  COATING_RECIPES.none,
  COATING_RECIPES.mgf2,
  COATING_RECIPES.vcoat,
  COATING_RECIPES.bbar4,
  COATING_RECIPES.bragg,
  COATING_RECIPES.custom,
];

export const ALL_COATING_RECIPES = Object.values(COATING_RECIPES);

/**
 * Normalize legacy coating IDs (e.g., 'multilayer' -> 'bbar4') and resolve layers + λ0.
 */
export function normalizeCoatingId(coatingId) {
  if (!coatingId) return 'none';
  if (coatingId === 'multilayer') return 'bbar4';
  if (COATING_RECIPES[coatingId]) return coatingId;
  return 'none';
}

export function cloneCoatingLayers(layers) {
  if (!Array.isArray(layers)) return [];
  return layers.map((lay) => ({
    material: COATING_MATERIALS[lay.material] ? lay.material : 'MGF2',
    qwot: Number.isFinite(lay.qwot) ? Math.max(0, lay.qwot) : 1.0,
    ...(Number.isFinite(lay.thicknessNm) ? { thicknessNm: Math.max(0, lay.thicknessNm) } : {}),
  }));
}

export function resolveCoatingStack(coating, customStack = null, coatingLambdaNm = null) {
  if (Array.isArray(coating)) {
    return {
      id: 'custom',
      name: 'Custom Stack',
      layers: coating,
      lambda0: Number.isFinite(coatingLambdaNm) && coatingLambdaNm > 100 ? coatingLambdaNm : 550,
    };
  }
  const normId = normalizeCoatingId(coating);
  const recipe = COATING_RECIPES[normId] || COATING_RECIPES.none;
  const lambda0 = Number.isFinite(coatingLambdaNm) && coatingLambdaNm > 100
    ? coatingLambdaNm
    : (recipe.lambda0 || 550);

  if (normId === 'custom' && Array.isArray(customStack)) {
    return {
      id: 'custom',
      name: recipe.name,
      layers: customStack,
      lambda0,
    };
  }
  return {
    id: normId,
    name: recipe.name,
    layers: recipe.layers,
    lambda0,
  };
}

/**
 * Complex arithmetic helpers for exact 2x2 Abeles characteristic transfer matrix.
 * Supports both propagating (real cos θ) and evanescent (pure imaginary cos θ) layers.
 */
function cCos(xr, xi) {
  if (xi === 0) return [Math.cos(xr), 0];
  return [Math.cos(xr) * Math.cosh(xi), -Math.sin(xr) * Math.sinh(xi)];
}

function cSin(xr, xi) {
  if (xi === 0) return [Math.sin(xr), 0];
  return [Math.sin(xr) * Math.cosh(xi), Math.cos(xr) * Math.sinh(xi)];
}

function cMul(ar, ai, br, bi) {
  return [ar * br - ai * bi, ar * bi + ai * br];
}

function cDiv(ar, ai, br, bi) {
  const d = br * br + bi * bi;
  if (d < 1e-30) return [0, 0];
  return [(ar * br + ai * bi) / d, (ai * br - ar * bi) / d];
}

/**
 * Exact 2x2 Abeles Characteristic Transfer-Matrix evaluation for an arbitrary
 * multi-layer lossless dielectric stack at normal or oblique incidence.
 *
 * Conventions:
 * - `layers` is ordered from Air-side (index 0) -> Substrate-side (last index).
 * - If light travels from substrate -> air (n0 > ns), the stack is traversed in reverse order.
 * - Both R and T are computed independently from the complex reflection and transmission
 *   amplitudes (r, t) for s-polarization (TE) and p-polarization (TM), ensuring exact
 *   physical energy conservation R + T = 1 for lossless dielectric stacks.
 *
 * @param {Array<{material: string, qwot?: number, thicknessNm?: number}>} layers
 * @param {number} wavelengthNm - Wavelength in nm
 * @param {number} n0 - Incident medium refractive index (real > 0)
 * @param {number} ns - Exit/substrate medium refractive index (real > 0)
 * @param {number} cosI - cos(theta_i) in (0, 1]
 * @param {number} lambda0 - Reference design wavelength in nm (default 550)
 * @returns {{ R: number, T: number, Rs: number, Ts: number, Rp: number, Tp: number, isTIR: boolean, cosT: number }}
 */
export function computeAbelesTransferMatrix(layers, wavelengthNm, n0, ns, cosI = 1.0, lambda0 = 550) {
  const ci = Math.max(1e-7, Math.min(1.0, cosI));
  const sin2I = Math.max(0, 1.0 - ci * ci);
  const alpha2 = n0 * n0 * sin2I; // (n0 * sin θ0)^2 — Snell invariant
  const sin2S = alpha2 / (ns * ns);

  if (sin2S >= 1.0 - COAT_EPS) {
    return {
      R: 1.0,
      T: 0.0,
      Rs: 1.0,
      Ts: 0.0,
      Rp: 1.0,
      Tp: 0.0,
      isTIR: true,
      cosT: 0.0,
    };
  }

  const cs = Math.sqrt(Math.max(0, 1.0 - sin2S));
  const layerCount = Array.isArray(layers) ? layers.length : 0;

  // Fast exact bare Fresnel path when stack is empty
  if (layerCount === 0) {
    const y0s = n0 * ci;
    const yss = ns * cs;
    const rs = (y0s - yss) / (y0s + yss);
    const ts = (2 * y0s) / (y0s + yss);
    const Rs = rs * rs;
    const Ts = (yss / y0s) * ts * ts;

    const y0p = n0 / ci;
    const ysp = ns / cs;
    const rp = (y0p - ysp) / (y0p + ysp);
    const tp = (2 * y0p) / (y0p + ysp);
    const Rp = rp * rp;
    const Tp = (ysp / y0p) * tp * tp;

    return {
      R: 0.5 * (Rs + Rp),
      T: 0.5 * (Ts + Tp),
      Rs,
      Ts,
      Rp,
      Tp,
      isTIR: false,
      cosT: cs,
    };
  }

  // If traversing from dense glass -> air (n0 > ns), traverse layers in reverse order
  const reverseOrder = n0 > ns;

  // Precompute per-layer refractive index, physical thickness, and cos(theta_j)
  const layerData = [];
  const k0 = (2 * Math.PI) / wavelengthNm;

  for (let idx = 0; idx < layerCount; idx++) {
    const lay = layers[reverseOrder ? (layerCount - 1 - idx) : idx];
    if (!lay) continue;
    const dNm = layerPhysicalThicknessNm(lay, lambda0);
    if (dNm <= 0) continue; // Zero-thickness layer is exact identity matrix I

    const nj = Number.isFinite(lay.n) && lay.n > 0
      ? lay.n
      : coatingMaterialIndex(lay.material || 'MGF2', wavelengthNm);
    const sin2J = alpha2 / (nj * nj);
    let cjr, cji;
    if (sin2J <= 1.0) {
      cjr = Math.sqrt(Math.max(0, 1.0 - sin2J));
      cji = 0;
    } else {
      // Evanescent wave inside low-index layer at extreme oblique incidence
      cjr = 0;
      cji = Math.sqrt(sin2J - 1.0);
    }

    const delR = k0 * nj * dNm * cjr;
    const delI = k0 * nj * dNm * cji;
    const [cosR, cosIm] = cCos(delR, delI);
    const [sinR, sinIm] = cSin(delR, delI);
    // i * sin(delta) = (-sinIm, sinR)
    const iSinR = -sinIm;
    const iSinI = sinR;

    layerData.push({ nj, cjr, cji, cosR, cosIm, iSinR, iSinI });
  }

  // If all layers had zero thickness, fall back cleanly to exact bare Fresnel
  if (layerData.length === 0) {
    return computeAbelesTransferMatrix([], wavelengthNm, n0, ns, ci, lambda0);
  }

  const evalPolarization = (isP) => {
    const y0 = isP ? n0 / ci : n0 * ci;
    const ys = isP ? ns / cs : ns * cs;

    // Characteristic matrix M starts as 2x2 Identity
    let m11r = 1, m11i = 0;
    let m12r = 0, m12i = 0;
    let m21r = 0, m21i = 0;
    let m22r = 1, m22i = 0;

    for (let i = 0; i < layerData.length; i++) {
      const ld = layerData[i];
      // Layer admittance eta_j (real for propagating, imaginary for evanescent)
      let yjr, yji;
      if (isP) {
        [yjr, yji] = cDiv(ld.nj, 0, ld.cjr, ld.cji);
      } else {
        yjr = ld.nj * ld.cjr;
        yji = ld.nj * ld.cji;
      }

      // Layer characteristic matrix:
      //   M_j = [[ cos(δ), (i/η_j)*sin(δ) ],
      //          [ i*η_j*sin(δ), cos(δ)   ]]
      const a11r = ld.cosR, a11i = ld.cosIm;
      const [a12r, a12i] = cDiv(ld.iSinR, ld.iSinI, yjr, yji);
      const [a21r, a21i] = cMul(yjr, yji, ld.iSinR, ld.iSinI);
      const a22r = ld.cosR, a22i = ld.cosIm;

      // M <- M * M_j
      const n11r = m11r * a11r - m11i * a11i + m12r * a21r - m12i * a21i;
      const n11i = m11r * a11i + m11i * a11r + m12r * a21i + m12i * a21r;

      const n12r = m11r * a12r - m11i * a12i + m12r * a22r - m12i * a22i;
      const n12i = m11r * a12i + m11i * a12r + m12r * a22i + m12i * a22r;

      const n21r = m21r * a11r - m21i * a11i + m22r * a21r - m22i * a21i;
      const n21i = m21r * a11i + m21i * a11r + m22r * a21i + m22i * a21r;

      const n22r = m21r * a12r - m21i * a12i + m22r * a22r - m22i * a22i;
      const n22i = m21r * a12i + m21i * a12r + m22r * a22i + m22i * a22r;

      m11r = n11r; m11i = n11i;
      m12r = n12r; m12i = n12i;
      m21r = n21r; m21i = n21i;
      m22r = n22r; m22i = n22i;
    }

    // Reflection & transmission amplitudes:
    //   D = y0*m11 + y0*ys*m12 + m21 + ys*m22
    //   N = y0*m11 + y0*ys*m12 - m21 - ys*m22
    //   r = N / D,   t = 2*y0 / D
    //   R = |r|^2,   T = (ys / y0) * |t|^2
    const dr = y0 * m11r + y0 * ys * m12r + m21r + ys * m22r;
    const di = y0 * m11i + y0 * ys * m12i + m21i + ys * m22i;
    const nr = y0 * m11r + y0 * ys * m12r - m21r - ys * m22r;
    const ni = y0 * m11i + y0 * ys * m12i - m21i - ys * m22i;

    const d2 = dr * dr + di * di;
    if (d2 < 1e-30) {
      return { R: 0, T: 1 };
    }
    const R = (nr * nr + ni * ni) / d2;
    const T = (ys / y0) * ((4 * y0 * y0) / d2);
    return {
      R: Math.max(0, Math.min(1, R)),
      T: Math.max(0, Math.min(1, T)),
    };
  };

  const sPol = evalPolarization(false);
  const pPol = evalPolarization(true);

  return {
    R: 0.5 * (sPol.R + pPol.R),
    T: 0.5 * (sPol.T + pPol.T),
    Rs: sPol.R,
    Ts: sPol.T,
    Rp: pPol.R,
    Tp: pPol.T,
    isTIR: false,
    cosT: cs,
  };
}

/**
 * High-level thin-film reflectance evaluation integrated into ray tracers.
 * Coatings apply only to air-glass interfaces (not internal cemented glass-glass interfaces).
 */
export function evaluateCoatingReflectance(
  cosI,
  n1,
  n2,
  wavelengthNm,
  coating = 'none',
  coatingLambdaNm = 550,
  customStack = null
) {
  const isAirInterface = Math.min(n1, n2) < 1.05;
  if (!isAirInterface || !coating || coating === 'none') {
    return computeAbelesTransferMatrix([], wavelengthNm, n1, n2, cosI, coatingLambdaNm || 550);
  }
  const resolved = resolveCoatingStack(coating, customStack, coatingLambdaNm);
  return computeAbelesTransferMatrix(
    resolved.layers,
    wavelengthNm,
    n1,
    n2,
    cosI,
    resolved.lambda0
  );
}

/**
 * Standard CIE D65 Daylight Relative Spectral Power Distribution (380–780 nm, 20 nm knots).
 */
const D65_SPD_KNOTS = [
  [380, 49.98], [400, 82.75], [420, 93.43], [440, 104.86], [460, 117.81],
  [480, 115.92], [500, 109.35], [520, 104.79], [540, 104.41], [560, 100.00],
  [580, 95.79], [600, 90.01], [620, 87.70], [640, 83.70], [660, 80.21],
  [680, 78.28], [700, 71.61], [720, 61.60], [740, 75.09], [760, 46.42], [780, 63.38],
];

export function illuminantD65(wavelengthNm) {
  if (wavelengthNm <= 380) return D65_SPD_KNOTS[0][1];
  if (wavelengthNm >= 780) return D65_SPD_KNOTS[D65_SPD_KNOTS.length - 1][1];
  const idx = Math.floor((wavelengthNm - 380) / 20);
  const [w0, v0] = D65_SPD_KNOTS[idx];
  const [w1, v1] = D65_SPD_KNOTS[idx + 1];
  return v0 + (v1 - v0) * ((wavelengthNm - w0) / (w1 - w0));
}

function classifySheenHueName(r255, g255, b255) {
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const delta = maxC - minC;
  const sat = maxC > 1e-6 ? delta / maxC : 0;
  if (sat < 0.06) return 'Silver-White';

  let hue = 0;
  if (delta > 1e-6) {
    if (maxC === r) hue = 60 * (((g - b) / delta) % 6);
    else if (maxC === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
  }
  if (hue < 0) hue += 360;

  if (hue < 20 || hue >= 340) return 'Ruby-Red';
  if (hue < 48) return 'Amber';
  if (hue < 75) return 'Gold';
  if (hue < 155) return 'Emerald';
  if (hue < 195) return 'Cyan';
  if (hue < 250) return 'Sapphire';
  if (hue < 290) return 'Violet';
  return 'Magenta';
}

function rgbToHex(r, g, b) {
  const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/**
 * Compute full spectral reflectance curve R(λ), Rs(λ), Rp(λ), T(λ) across 380–780 nm
 * plus exact CIE 1931 D65 reflected sheen chromaticity.
 */
export function computeCoatingSpectrum(coating, substrateGlass = 'N-BK7', options = {}) {
  const minNm = options.minNm ?? 380;
  const maxNm = options.maxNm ?? 780;
  const stepNm = options.stepNm ?? 5;
  const angleDeg = Number.isFinite(options.angleDeg) ? Math.max(0, Math.min(85, options.angleDeg)) : 0;
  const cosI = Math.cos((angleDeg * Math.PI) / 180);
  const customStack = options.customStack ?? null;
  const coatingLambdaNm = options.coatingLambdaNm ?? null;

  const resolved = resolveCoatingStack(coating, customStack, coatingLambdaNm);
  const samples = [];

  let X = 0, Y = 0, Z = 0;
  let Ywhite = 0;
  let sumRVis = 0, sumBareVis = 0, visCount = 0;
  let maxRVis = 0, minRVis = 1;
  let maxRAll = 0;

  for (let wl = minNm; wl <= maxNm + 1e-6; wl += stepNm) {
    const ns = refractiveIndex(substrateGlass || 'N-BK7', wl);
    const res = computeAbelesTransferMatrix(resolved.layers, wl, 1.0, ns, cosI, resolved.lambda0);
    const bare = computeAbelesTransferMatrix([], wl, 1.0, ns, cosI, resolved.lambda0);

    samples.push({
      wavelength: wl,
      R: res.R,
      T: res.T,
      Rs: res.Rs,
      Rp: res.Rp,
      bareR: bare.R,
    });

    if (res.R > maxRAll) maxRAll = res.R;
    if (wl >= 420 && wl <= 680) {
      sumRVis += res.R;
      sumBareVis += bare.R;
      visCount++;
      if (res.R > maxRVis) maxRVis = res.R;
      if (res.R < minRVis) minRVis = res.R;
    }

    const spd = illuminantD65(wl);
    const xyz = wavelengthToCIE1931XYZ(wl);
    X += spd * res.R * xyz.X;
    Y += spd * res.R * xyz.Y;
    Z += spd * res.R * xyz.Z;
    Ywhite += spd * xyz.Y;
  }

  const ns550 = refractiveIndex(substrateGlass || 'N-BK7', 550);
  const at550 = computeAbelesTransferMatrix(resolved.layers, 550, 1.0, ns550, cosI, resolved.lambda0);

  // Convert reflected CIE XYZ to chromaticity-normalized sRGB sheen color
  let { r: linR, g: linG, b: linB } = xyzToLinearSRGB(X, Y, Z);
  const minLin = Math.min(linR, linG, linB);
  if (minLin < 0) {
    // Softly lift out-of-gamut spectral reflections onto sRGB boundary preserving dominant hue
    const lift = -minLin * 0.22;
    linR = Math.max(0, linR + lift);
    linG = Math.max(0, linG + lift);
    linB = Math.max(0, linB + lift);
  }
  const maxLin = Math.max(linR, linG, linB, 1e-12);
  const sr = linearToSRGBChannel(linR / maxLin);
  const sg = linearToSRGBChannel(linG / maxLin);
  const sb = linearToSRGBChannel(linB / maxLin);
  const rgb255 = [Math.round(sr * 255), Math.round(sg * 255), Math.round(sb * 255)];
  const luminousReflectance = Ywhite > 1e-12 ? Y / Ywhite : at550.R;

  const sheen = {
    rgb255,
    css: `rgb(${rgb255[0]}, ${rgb255[1]}, ${rgb255[2]})`,
    hex: rgbToHex(rgb255[0], rgb255[1], rgb255[2]),
    label: classifySheenHueName(rgb255[0], rgb255[1], rgb255[2]),
    luminousReflectance,
    xyz: { X, Y, Z },
  };

  return {
    coatingId: resolved.id,
    coatingName: resolved.name,
    layers: resolved.layers,
    lambda0: resolved.lambda0,
    substrateGlass: substrateGlass || 'N-BK7',
    angleDeg,
    samples,
    r550: at550.R,
    t550: at550.T,
    rs550: at550.Rs,
    rp550: at550.Rp,
    avgRVis: visCount > 0 ? sumRVis / visCount : at550.R,
    bareAvgRVis: visCount > 0 ? sumBareVis / visCount : 0.042,
    maxRVis,
    minRVis,
    maxRAll,
    sheen,
  };
}

// Lightweight LRU-style cache for fast 60fps renderer sheen lookups
const _sheenCache = new Map();

export function computeCoatingSheenColor(
  coating,
  substrateGlass = 'N-BK7',
  customStack = null,
  coatingLambdaNm = 550,
  angleDeg = 0
) {
  const resolved = resolveCoatingStack(coating, customStack, coatingLambdaNm);
  const stackKey = resolved.layers.map((l) => `${l.material}:${(l.qwot ?? 0).toFixed(3)}`).join('|');
  const key = `${resolved.id}@${resolved.lambda0}@${substrateGlass}@${angleDeg}@${stackKey}`;
  if (_sheenCache.has(key)) {
    return _sheenCache.get(key);
  }
  const spec = computeCoatingSpectrum(resolved.id, substrateGlass, {
    stepNm: 10,
    angleDeg,
    customStack: resolved.layers,
    coatingLambdaNm: resolved.lambda0,
  });
  const val = {
    ...spec.sheen,
    avgRVis: spec.avgRVis,
    r550: spec.r550,
    isHighReflector: spec.maxRAll > 0.35,
  };
  if (_sheenCache.size > 160) {
    _sheenCache.clear();
  }
  _sheenCache.set(key, val);
  return val;
}

/**
 * Render live dark-lab Spectral Reflectance R(λ) Curve (380–780 nm) onto a canvas.
 */
export function renderCoatingSpectrumCanvas(canvas, spectrumData) {
  if (!canvas || !spectrumData || !spectrumData.samples || spectrumData.samples.length < 2) return;

  const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
  const w = canvas.clientWidth || 300;
  const h = canvas.clientHeight || 104;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);

  // Dark-lab optical spectrometer background
  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  const padL = 30;
  const padR = 8;
  const padT = 12;
  const padB = 20;
  const plotW = Math.max(40, w - padL - padR);
  const plotH = Math.max(24, h - padT - padB);

  // Adaptive Y-axis ceiling so low-reflectance BBAR-4 (<0.35%) AND 99% Bragg mirrors are both crisp
  const maxSampleR = spectrumData.maxRAll;
  let yMax = 0.08;
  if (maxSampleR > 0.45) yMax = 1.0;
  else if (maxSampleR > 0.22) yMax = 0.5;
  else if (maxSampleR > 0.11) yMax = 0.25;
  else if (maxSampleR > 0.055) yMax = 0.12;
  else if (maxSampleR <= 0.012 && spectrumData.coatingId !== 'none') yMax = 0.02;
  else if (maxSampleR <= 0.035 && spectrumData.coatingId !== 'none') yMax = 0.05;

  const minNm = 380;
  const maxNm = 780;
  const toX = (wl) => padL + ((wl - minNm) / (maxNm - minNm)) * plotW;
  const toY = (R) => padT + (1 - Math.min(1, Math.max(0, R / yMax))) * plotH;

  // Horizontal grid & Y percentage labels
  ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.lineWidth = 1;
  const yTicks = [0, 0.25, 0.5, 0.75, 1.0];
  for (const frac of yTicks) {
    const y = padT + (1 - frac) * plotH;
    ctx.strokeStyle = frac === 0 ? 'rgba(138, 174, 222, 0.24)' : 'rgba(130, 168, 220, 0.10)';
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();

    const pct = frac * yMax * 100;
    const lbl = yMax <= 0.05 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
    ctx.fillStyle = 'rgba(130, 160, 198, 0.78)';
    ctx.textAlign = 'right';
    ctx.fillText(lbl, padL - 4, y + 2.5);
  }

  // Vertical wavelength grid (400, 500, 550, 600, 700 nm)
  for (const wl of [400, 500, 600, 700]) {
    const gx = toX(wl);
    ctx.strokeStyle = 'rgba(130, 168, 220, 0.09)';
    ctx.beginPath();
    ctx.moveTo(gx, padT);
    ctx.lineTo(gx, padT + plotH);
    ctx.stroke();
  }

  // Rainbow visible spectrum bar right below X-axis
  const barY = padT + plotH + 2;
  const barH = 3.5;
  const gradSpec = ctx.createLinearGradient(padL, 0, padL + plotW, 0);
  for (let wl = 380; wl <= 780; wl += 20) {
    const t = (wl - 380) / 400;
    gradSpec.addColorStop(t, wavelengthToRGB(wl).css);
  }
  ctx.fillStyle = gradSpec;
  ctx.globalAlpha = 0.78;
  ctx.fillRect(padL, barY, plotW, barH);
  ctx.globalAlpha = 1.0;

  // Wavelength axis ticks
  ctx.fillStyle = 'rgba(130, 160, 198, 0.78)';
  ctx.textAlign = 'center';
  for (const wl of [400, 500, 600, 700]) {
    ctx.fillText(`${wl}`, toX(wl), h - 3);
  }
  ctx.textAlign = 'right';
  ctx.fillText('nm', padL + plotW, h - 3);

  const samples = spectrumData.samples;

  // Bare uncoated Fresnel reference curve (faint dashed white-slate)
  if (spectrumData.coatingId !== 'none') {
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(180, 200, 228, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < samples.length; i++) {
      const x = toX(samples[i].wavelength);
      const y = toY(samples[i].bareR);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Oblique s-pol and p-pol curves when angleDeg > 0.5
  if (spectrumData.angleDeg > 0.5) {
    const drawPol = (key, strokeColor) => {
      ctx.save();
      ctx.setLineDash([2, 2]);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const x = toX(samples[i].wavelength);
        const y = toY(samples[i][key]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };
    drawPol('Rs', 'rgba(88, 180, 255, 0.65)');
    drawPol('Rp', 'rgba(255, 190, 102, 0.65)');
  }

  // Design wavelength λ0 reference marker
  const refWl = Math.max(minNm, Math.min(maxNm, spectrumData.lambda0 || 550));
  const refX = toX(refWl);
  ctx.save();
  ctx.setLineDash([2, 3]);
  ctx.strokeStyle = 'rgba(94, 242, 200, 0.34)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(refX, padT);
  ctx.lineTo(refX, padT + plotH);
  ctx.stroke();
  ctx.restore();

  // Soft gradient fill beneath primary unpolarized R(λ) curve using true reflected CIE sheen hue
  const [sr, sg, sb] = spectrumData.sheen.rgb255;
  const fillGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  fillGrad.addColorStop(0, `rgba(${sr}, ${sg}, ${sb}, 0.28)`);
  fillGrad.addColorStop(1, `rgba(${sr}, ${sg}, ${sb}, 0.03)`);

  ctx.beginPath();
  ctx.moveTo(toX(samples[0].wavelength), padT + plotH);
  for (let i = 0; i < samples.length; i++) {
    ctx.lineTo(toX(samples[i].wavelength), toY(samples[i].R));
  }
  ctx.lineTo(toX(samples[samples.length - 1].wavelength), padT + plotH);
  ctx.closePath();
  ctx.fillStyle = fillGrad;
  ctx.fill();

  // Primary R(λ) glowing curve
  ctx.save();
  ctx.shadowColor = `rgba(${sr}, ${sg}, ${sb}, 0.55)`;
  ctx.shadowBlur = 5;
  ctx.strokeStyle = `rgb(${Math.max(95, sr)}, ${Math.max(115, sg)}, ${Math.max(120, sb)})`;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  for (let i = 0; i < samples.length; i++) {
    const x = toX(samples[i].wavelength);
    const y = toY(samples[i].R);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();

  // Dot at 550 nm
  const dotX = toX(550);
  const dotY = toY(spectrumData.r550);
  ctx.fillStyle = '#5ef2c8';
  ctx.beginPath();
  ctx.arc(dotX, dotY, 2.5, 0, Math.PI * 2);
  ctx.fill();

  // Top legend micro-text
  ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(182, 212, 245, 0.86)';
  ctx.fillText(
    `R(λ) · ${spectrumData.substrateGlass} · θ=${spectrumData.angleDeg.toFixed(0)}°`,
    padL + 2,
    9
  );
  if (spectrumData.angleDeg > 0.5) {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(88, 180, 255, 0.85)';
    ctx.fillText('s', padL + plotW - 14, 9);
    ctx.fillStyle = 'rgba(255, 190, 102, 0.85)';
    ctx.fillText('p', padL + plotW - 2, 9);
  } else {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#5ef2c8';
    ctx.fillText(`550nm: ${(spectrumData.r550 * 100).toFixed(2)}%`, padL + plotW, 9);
  }

  ctx.restore();
}
