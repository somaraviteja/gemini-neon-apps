/**
 * LumenForge — Schott Optical Glass Sellmeier Catalog & CIE 1931 Spectral Colorimetry
 *
 * Implements exact Sellmeier dispersion equations across 380–780 nm:
 *   n^2(λ) = 1 + B1*λ^2/(λ^2 - C1) + B2*λ^2/(λ^2 - C2) + B3*λ^2/(λ^2 - C3)
 * with wavelength λ in micrometers (μm), refractive index relative to standard air (n_air = 1.0).
 *
 * Includes Wyman-Sloan-Shirley (2013) analytic CIE 1931 2-degree standard observer matching functions
 * converted to linear sRGB and gamma-encoded sRGB for physically authentic spectral dispersion.
 */

export const FRAUNHOFER = {
  i: 365.0146, // UV Hg
  h: 404.6561, // Violet Hg
  g: 435.8343, // Blue Hg
  F: 486.1327, // Blue H-beta
  e: 546.0740, // Green Hg
  d: 587.5618, // Yellow He (primary Abbe reference)
  D: 589.2938, // Yellow Na doublet
  C: 656.2725, // Red H-alpha
  r: 706.5188, // Deep Red He
};

/**
 * Authentic Schott & optical crystal Sellmeier dispersion catalog.
 * Coefficients B1, B2, B3 (dimensionless) and C1, C2, C3 (μm^2).
 */
export const REF_TEMP_C = 20;

export const GLASS_CATALOG = {
  'N-BK7': {
    id: 'N-BK7',
    name: 'Schott N-BK7',
    category: 'Borosilicate Crown',
    description: 'Industry-standard precision crown glass; low dispersion, high transmission.',
    B: [1.03961212, 0.231792344, 1.01046945],
    C: [0.00600069867, 0.0200179144, 103.560653],
    tint: [140, 215, 255],
    thermal: { ctePpm: 7.1, dndtAbsPpm: 1.4 },
  },
  'N-SF11': {
    id: 'N-SF11',
    name: 'Schott N-SF11',
    category: 'Dense Flint',
    description: 'High-index, high-dispersion flint glass for achromats and dramatic prisms.',
    B: [1.73759695, 0.313747346, 1.89878101],
    C: [0.013188707, 0.0623068142, 155.23629],
    tint: [255, 200, 120],
    thermal: { ctePpm: 6.1, dndtAbsPpm: 6.7 },
  },
  'N-LASF9': {
    id: 'N-LASF9',
    name: 'Schott N-LASF9',
    category: 'Lanthanum Dense Flint',
    description: 'Ultra-high-index lanthanum glass for fast cinema & apochromatic objectives.',
    B: [2.00029547, 0.298926886, 1.80691843],
    C: [0.0121426017, 0.0538736236, 156.530829],
    tint: [195, 165, 255],
    thermal: { ctePpm: 7.6, dndtAbsPpm: 2.6 },
  },
  'FUSED-SILICA': {
    id: 'FUSED-SILICA',
    name: 'Fused Silica',
    category: 'Synthetic Quartz (SiO₂)',
    description: 'Ultra-pure amorphous silica (Malitson 1965); minimal thermal expansion & low dispersion.',
    B: [0.6961663, 0.4079426, 0.8974794],
    C: [0.00467914826, 0.0135120631, 97.9340025],
    tint: [165, 235, 255],
    thermal: { ctePpm: 0.55, dndtAbsPpm: 9.8 },
  },
  'CAF2': {
    id: 'CAF2',
    name: 'CaF₂ Fluorite',
    category: 'Fluorite Crystal',
    description: 'Anomalous partial dispersion crystal (Malitson 1963); Vd ≈ 95 for apochromats.',
    B: [0.5675888, 0.4710914, 3.8484723],
    C: [0.0025264300, 0.0100783328, 1200.55597],
    tint: [145, 255, 235],
    thermal: { ctePpm: 18.9, dndtAbsPpm: -11.5 },
  },
  'K5': {
    id: 'K5',
    name: 'Schott Crown K5',
    category: 'Classic Crown',
    description: 'Traditional crown glass favored in vintage portrait & Petzval doublets.',
    B: [1.10765941, 0.17716109, 0.86182534],
    C: [0.0069648, 0.0241834, 100.384588],
    tint: [165, 220, 240],
    thermal: { ctePpm: 8.2, dndtAbsPpm: 0.5 },
  },
  'F2': {
    id: 'F2',
    name: 'Schott Flint F2',
    category: 'Classic Lead Flint',
    description: 'Classic optical flint paired with crown glass in Fraunhofer achromatic doublets.',
    B: [1.34533359, 0.209073176, 0.937357162],
    C: [0.00997743871, 0.0470450767, 111.886764],
    tint: [255, 222, 155],
    thermal: { ctePpm: 8.2, dndtAbsPpm: 2.8 },
  },
  'DIAMOND': {
    id: 'DIAMOND',
    name: 'Diamond (C)',
    category: 'Isometric Crystal',
    description: 'Extreme refractive index (n ≈ 2.42) & strong brilliance/TIR fire (Peter 1923).',
    B: [0.3306, 4.3356, 0.0],
    C: [0.030625, 0.011236, 0.0],
    tint: [210, 245, 255],
    thermal: { ctePpm: 1.1, dndtAbsPpm: 9.6 },
  },
};

export const GLASS_LIST = Object.values(GLASS_CATALOG);

/**
 * Magnesium Fluoride (MgF2) ordinary-ray Sellmeier dispersion for thin-film AR coatings.
 * Dodge (1984): n_o(550 nm) ≈ 1.3785.
 */
const MGF2_SELLMEIER = {
  B: [0.48755108, 0.39875031, 2.3120353],
  C: [0.001882178, 0.008951888, 566.13559],
  thermal: { ctePpm: 10.4, dndtAbsPpm: 1.9 },
};

/**
 * Edlén / Zemax standard dry air refractive index n_air(λ, T) at 1 atm (101325 Pa).
 * Anchored at T_0 = 20°C with constant-pressure ideal-gas refractivity scaling:
 *   n_air(λ, T) = 1 + (n_air(λ, 20°C) - 1) / (1 + (T - 20) / 293.15)
 * Yields dn_air/dT ≈ -0.930 × 10^-6 K^-1 at 20°C, 587.6 nm.
 */
export function airRefractiveIndexAtTemp(wavelengthNm, temperatureC = REF_TEMP_C) {
  const lam = Math.max(0.25, Math.min(2.5, wavelengthNm * 1e-3));
  const invLam2 = 1 / (lam * lam);
  const n15Minus1 = 1e-8 * (8342.13 + 2406030 / (130 - invLam2) + 15997 / (38.9 - invLam2));
  const n20Minus1 = n15Minus1 / (1 + 3.4785e-3 * (REF_TEMP_C - 15));
  const dT = (Number.isFinite(temperatureC) ? temperatureC : REF_TEMP_C) - REF_TEMP_C;
  if (dT === 0) return 1.0 + n20Minus1;
  return 1.0 + n20Minus1 / (1 + dT / 293.15);
}

/**
 * Compute exact refractive index n(λ, T) relative to ambient air at temperature T (°C),
 * accounting for both absolute glass dn_abs/dT and ambient air thermal index drift dn_air/dT,
 * plus an optional manufacturing melt index tolerance offset deltaN.
 *
 * At T = 20°C and deltaN = 0, reduces identically to the standard Sellmeier equation.
 *
 * @param {string} glassId - Glass identifier ('AIR', 'MGF2', or a key in GLASS_CATALOG)
 * @param {number} wavelengthNm - Wavelength in nanometers (typically 380–780 nm)
 * @param {number} [temperatureC=20] - Ambient & glass temperature in °C (-40..+85°C)
 * @param {number} [deltaN=0] - Optional refractive index tolerance offset (±δn)
 * @returns {number} Refractive index relative to ambient air at temperatureC
 */
export function refractiveIndex(glassId, wavelengthNm, temperatureC = REF_TEMP_C, deltaN = 0) {
  if (!glassId || glassId === 'AIR') return 1.0;

  const entry = glassId === 'MGF2' ? MGF2_SELLMEIER : GLASS_CATALOG[glassId];
  if (!entry) return 1.5 + (Number.isFinite(deltaN) ? deltaN : 0);

  const lam = Math.max(0.2, Math.min(2.5, wavelengthNm * 1e-3)); // μm
  const lam2 = lam * lam;

  let n2 = 1.0;
  for (let i = 0; i < 3; i++) {
    const b = entry.B[i];
    if (b === 0) continue;
    const denom = lam2 - entry.C[i];
    if (Math.abs(denom) < 1e-9) continue;
    n2 += (b * lam2) / denom;
  }

  let nRel = n2 > 1.0 ? Math.sqrt(n2) : 1.0;

  const temp = Number.isFinite(temperatureC) ? temperatureC : REF_TEMP_C;
  const dT = temp - REF_TEMP_C;
  if (dT !== 0 && entry.thermal) {
    const nAir20 = airRefractiveIndexAtTemp(wavelengthNm, REF_TEMP_C);
    const nAirT = airRefractiveIndexAtTemp(wavelengthNm, temp);
    const nAbs20 = nRel * nAir20;
    const nAbsT = nAbs20 + (entry.thermal.dndtAbsPpm * 1e-6) * dT;
    nRel = nAbsT / nAirT;
  }

  if (deltaN && Number.isFinite(deltaN)) {
    nRel += deltaN;
  }

  return Math.max(1.0001, nRel);
}

/**
 * Retrieve authentic Schott/crystal thermal properties and derived relative dn_rel/dT
 * and optothermal expansion coefficient x_f = α - (1/(n_d - 1))*(dn_rel/dT) (in ppm/K).
 */
export function glassThermalCoeffs(glassId) {
  const entry = GLASS_CATALOG[glassId];
  if (!entry || !entry.thermal) {
    return { ctePpm: 0, dndtAbsPpm: 0, dndtRelPpm: 0, optothermalPpm: 0 };
  }
  const nd20 = refractiveIndex(glassId, FRAUNHOFER.d, REF_TEMP_C, 0);
  const nd21 = refractiveIndex(glassId, FRAUNHOFER.d, REF_TEMP_C + 1, 0);
  const dndtRelPpm = (nd21 - nd20) * 1e6;
  const ctePpm = entry.thermal.ctePpm;
  const optothermalPpm = nd20 > 1.01 ? ctePpm - dndtRelPpm / (nd20 - 1.0) : ctePpm;
  return {
    ctePpm,
    dndtAbsPpm: entry.thermal.dndtAbsPpm,
    dndtRelPpm,
    optothermalPpm,
  };
}

/**
 * Compute Abbe number V_d = (n_d - 1) / (n_F - n_C)
 * @param {string} glassId
 * @returns {number}
 */
export function abbeNumber(glassId) {
  if (!glassId || glassId === 'AIR') return Infinity;
  const nd = refractiveIndex(glassId, FRAUNHOFER.d);
  const nF = refractiveIndex(glassId, FRAUNHOFER.F);
  const nC = refractiveIndex(glassId, FRAUNHOFER.C);
  const disp = nF - nC;
  if (Math.abs(disp) < 1e-12) return Infinity;
  return (nd - 1.0) / disp;
}

/**
 * Convenience metadata summary for UI display.
 */
export function glassSpecs(glassId) {
  const g = GLASS_CATALOG[glassId];
  if (!g) {
    return { id: 'AIR', name: 'Air', nd: 1.0, nF: 1.0, nC: 1.0, vd: Infinity, thermal: { ctePpm: 0, dndtAbsPpm: 0 } };
  }
  const nd = refractiveIndex(glassId, FRAUNHOFER.d);
  const nF = refractiveIndex(glassId, FRAUNHOFER.F);
  const nC = refractiveIndex(glassId, FRAUNHOFER.C);
  const vd = (nd - 1.0) / (nF - nC);
  return { ...g, nd, nF, nC, vd };
}

/**
 * CIE 1931 2-degree standard observer color matching functions (Wyman, Sloan & Shirley 2013).
 * Piecewise Gaussian analytic fit accurate across 380–780 nm.
 * @param {number} wavelengthNm
 * @returns {{ X: number, Y: number, Z: number }}
 */
export function wavelengthToCIE1931XYZ(wavelengthNm) {
  const w = wavelengthNm;
  if (w < 360 || w > 830) return { X: 0, Y: 0, Z: 0 };

  const t1 = (w - 442.0) * (w < 442.0 ? 0.0624 : 0.0374);
  const t2 = (w - 599.8) * (w < 599.8 ? 0.0264 : 0.0323);
  const t3 = (w - 501.1) * (w < 501.1 ? 0.0490 : 0.0382);
  const X =
    0.362 * Math.exp(-0.5 * t1 * t1) +
    1.056 * Math.exp(-0.5 * t2 * t2) -
    0.065 * Math.exp(-0.5 * t3 * t3);

  const u1 = (w - 568.8) * (w < 568.8 ? 0.0213 : 0.0247);
  const u2 = (w - 530.9) * (w < 530.9 ? 0.0613 : 0.0322);
  const Y =
    0.821 * Math.exp(-0.5 * u1 * u1) +
    0.286 * Math.exp(-0.5 * u2 * u2);

  const v1 = (w - 437.0) * (w < 437.0 ? 0.0845 : 0.0278);
  const v2 = (w - 459.0) * (w < 459.0 ? 0.0385 : 0.0725);
  const Z =
    1.217 * Math.exp(-0.5 * v1 * v1) +
    0.681 * Math.exp(-0.5 * v2 * v2);

  return {
    X: Math.max(0, X),
    Y: Math.max(0, Y),
    Z: Math.max(0, Z),
  };
}

/**
 * Convert CIE 1931 XYZ to linear sRGB (IEC 61966-2-1 D65 matrix).
 */
export function xyzToLinearSRGB(X, Y, Z) {
  const r =  3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const g = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  const b =  0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  return { r, g, b };
}

/**
 * Convert linear sRGB component [0, 1] to gamma-encoded sRGB [0, 1].
 */
export function linearToSRGBChannel(c) {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/**
 * Convert wavelength (380–780 nm) to physically grounded linear sRGB and display sRGB.
 * Uses soft gamut desaturation (lifting negative out-of-gamut lobes minimally) so
 * monochromatic spectral lines stay vivid while summing to clean D65 white.
 *
 * @param {number} wavelengthNm
 * @returns {{ linear: [number, number, number], srgb: [number, number, number], css: string, rgb255: [number, number, number], xyz: { X: number, Y: number, Z: number } }}
 */
export function wavelengthToRGB(wavelengthNm) {
  const xyz = wavelengthToCIE1931XYZ(wavelengthNm);
  let { r, g, b } = xyzToLinearSRGB(xyz.X, xyz.Y, xyz.Z);

  // Softly pull out-of-gamut spectral primaries onto the sRGB gamut boundary
  // while preserving hue and preventing harsh zero-clipping.
  const minC = Math.min(r, g, b);
  if (minC < 0) {
    const lift = -minC * 0.16;
    r = Math.max(0, r + lift);
    g = Math.max(0, g + lift);
    b = Math.max(0, b + lift);
  }

  // Smooth taper only at the extreme edges of human vision (380–405 nm, 680–780 nm)
  let edgeAtten = 1.0;
  if (wavelengthNm < 405) {
    edgeAtten = Math.max(0.18, (wavelengthNm - 375) / 30);
  } else if (wavelengthNm > 685) {
    edgeAtten = Math.max(0.15, (775 - wavelengthNm) / 90);
  }

  // Normalize peak channel for vivid monochromatic display while keeping relative weights
  const maxC = Math.max(r, g, b, 1e-6);
  const normR = (r / maxC) * edgeAtten;
  const normG = (g / maxC) * edgeAtten;
  const normB = (b / maxC) * edgeAtten;

  const sr = linearToSRGBChannel(normR);
  const sg = linearToSRGBChannel(normG);
  const sb = linearToSRGBChannel(normB);

  const r255 = Math.round(sr * 255);
  const g255 = Math.round(sg * 255);
  const b255 = Math.round(sb * 255);

  return {
    linear: [Math.max(0, r), Math.max(0, g), Math.max(0, b)],
    normalizedLinear: [normR, normG, normB],
    srgb: [sr, sg, sb],
    rgb255: [r255, g255, b255],
    css: `rgb(${r255}, ${g255}, ${b255})`,
    xyz,
  };
}

/**
 * Generate a balanced spectral band array of `count` wavelengths (9–15 recommended)
 * spanning 410–675 nm with CIE-balanced additive weights so overlapping rays sum to
 * crisp neutral white light while dispersed rays exhibit true rainbow luminance.
 *
 * @param {number} count - Number of spectral samples (clamped to 3..31)
 * @returns {Array<{ wavelength: number, rgb255: [number, number, number], linear: [number, number, number], additiveWeight: [number, number, number], css: string }>}
 */
export function generateSpectrum(count = 11) {
  const n = Math.max(3, Math.min(31, Math.round(count)));
  const minW = 415;
  const maxW = 670;
  const bands = [];

  let sumR = 0, sumG = 0, sumB = 0;

  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const wavelength = minW + t * (maxW - minW);
    const color = wavelengthToRGB(wavelength);
    sumR += color.normalizedLinear[0];
    sumG += color.normalizedLinear[1];
    sumB += color.normalizedLinear[2];
    bands.push({
      wavelength,
      ...color,
    });
  }

  // Balance additive RGB weights so full-spectrum overlap equals neutral D65 white
  const avg = (sumR + sumG + sumB) / 3;
  const gainR = sumR > 1e-6 ? avg / sumR : 1;
  const gainG = sumG > 1e-6 ? avg / sumG : 1;
  const gainB = sumB > 1e-6 ? avg / sumB : 1;

  for (const b of bands) {
    const wr = b.normalizedLinear[0] * gainR;
    const wg = b.normalizedLinear[1] * gainG;
    const wb = b.normalizedLinear[2] * gainB;
    const m = Math.max(wr, wg, wb, 1);
    b.additiveRGB = [
      Math.round(linearToSRGBChannel(wr / m) * 255),
      Math.round(linearToSRGBChannel(wg / m) * 255),
      Math.round(linearToSRGBChannel(wb / m) * 255),
    ];
    b.additiveWeight = [wr / n, wg / n, wb / n];
  }

  return bands;
}
