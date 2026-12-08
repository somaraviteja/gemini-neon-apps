/**
 * Real optical glass dispersion catalog using exact 3-term Sellmeier equations
 * plus CIE 1931 2-degree spectral-to-sRGB chromaticity conversion.
 */

export type GlassId =
  | 'AIR'
  | 'N-BK7'
  | 'N-SF11'
  | 'N-LASF9'
  | 'CaF2'
  | 'FUSED_SILICA'
  | 'DIAMOND';

export interface GlassMaterial {
  id: GlassId;
  name: string;
  shortName: string;
  category: string;
  /** Sellmeier B1, B2, B3 dimensionless coefficients */
  B: [number, number, number];
  /** Sellmeier C1, C2, C3 coefficients in um^2 */
  C: [number, number, number];
  /** Subtle tint RGBA for cross-section rendering on dark optical bench */
  tintRgba: [number, number, number, number];
  /** Edge highlight RGB for glass rim sheen */
  edgeRgb: [number, number, number];
  /** Internal bulk absorption coefficient per mm (approx visible average) */
  absorptionPerMm: number;
  /** Short technical note */
  description: string;
}

export const GLASS_CATALOG: Record<GlassId, GlassMaterial> = {
  AIR: {
    id: 'AIR',
    name: 'Air (STP)',
    shortName: 'Air',
    category: 'Medium',
    B: [0, 0, 0],
    C: [0, 0, 0],
    tintRgba: [0, 0, 0, 0],
    edgeRgb: [120, 140, 160],
    absorptionPerMm: 0,
    description: 'Standard laboratory atmosphere (n ≈ 1.000277)',
  },
  'N-BK7': {
    id: 'N-BK7',
    name: 'Schott N-BK7',
    shortName: 'N-BK7',
    category: 'Borosilicate Crown',
    // Schott official Sellmeier coefficients (lambda in um)
    B: [1.03961212, 0.231792344, 1.01046945],
    C: [0.00600069867, 0.0200179144, 103.560653],
    tintRgba: [110, 210, 245, 0.14],
    edgeRgb: [145, 228, 255],
    absorptionPerMm: 0.0003,
    description: 'Classic precision crown glass (nd = 1.5168, Vd = 64.2)',
  },
  'N-SF11': {
    id: 'N-SF11',
    name: 'Schott N-SF11',
    shortName: 'N-SF11',
    category: 'Dense Flint',
    // Schott official Sellmeier coefficients
    B: [1.73759695, 0.313747346, 1.89878101],
    C: [0.013188707, 0.0623068142, 155.23629],
    tintRgba: [240, 195, 115, 0.17],
    edgeRgb: [255, 215, 145],
    absorptionPerMm: 0.0012,
    description: 'High-index dense flint with vivid dispersion (nd = 1.7847, Vd = 25.8)',
  },
  'N-LASF9': {
    id: 'N-LASF9',
    name: 'Schott N-LASF9',
    shortName: 'N-LASF9',
    category: 'Lanthanum Dense Flint',
    // Schott official Sellmeier coefficients
    B: [2.00029547, 0.298926886, 1.80691843],
    C: [0.0121426017, 0.0538736236, 156.530829],
    tintRgba: [185, 165, 255, 0.16],
    edgeRgb: [208, 190, 255],
    absorptionPerMm: 0.0011,
    description: 'Cinema prime lanthanum flint (nd = 1.8503, Vd = 32.2)',
  },
  CaF2: {
    id: 'CaF2',
    name: 'CaF2 Fluorite',
    shortName: 'CaF2',
    category: 'Fluorite Crystal',
    // Malitson (1963) Sellmeier coefficients
    B: [0.5675888, 0.4710914, 3.8484723],
    C: [0.050263605 ** 2, 0.1003909 ** 2, 34.64904 ** 2],
    tintRgba: [130, 255, 215, 0.12],
    edgeRgb: [160, 255, 230],
    absorptionPerMm: 0.00015,
    description: 'Ultra-low dispersion apochromatic crystal (nd = 1.4338, Vd = 95.2)',
  },
  FUSED_SILICA: {
    id: 'FUSED_SILICA',
    name: 'Fused Silica (SiO2)',
    shortName: 'SiO2',
    category: 'UV-Grade Quartz',
    // Malitson (1965) Sellmeier coefficients
    B: [0.6961663, 0.4079426, 0.8974794],
    C: [0.0684043 ** 2, 0.1162414 ** 2, 9.896161 ** 2],
    tintRgba: [180, 235, 255, 0.11],
    edgeRgb: [215, 245, 255],
    absorptionPerMm: 0.0001,
    description: 'Low-expansion synthetic quartz (nd = 1.4585, Vd = 67.8)',
  },
  DIAMOND: {
    id: 'DIAMOND',
    name: 'Optical Diamond (C)',
    shortName: 'Diamond',
    category: 'Extreme-Index Crystal',
    // Peter (1923) Sellmeier coefficients
    B: [0.3306, 4.3356, 0],
    C: [0.175 ** 2, 0.106 ** 2, 0],
    tintRgba: [220, 240, 255, 0.21],
    edgeRgb: [248, 252, 255],
    absorptionPerMm: 0.0008,
    description: 'Extreme refractive index & brilliant TIR fire (nd = 2.4175, Vd = 55.3)',
  },
};

export const SELECTABLE_GLASSES: GlassId[] = [
  'N-BK7',
  'N-SF11',
  'N-LASF9',
  'CaF2',
  'FUSED_SILICA',
  'DIAMOND',
];

/**
 * Exact 3-term Sellmeier refractive index n(lambda).
 * @param glassId Optical glass identifier
 * @param wavelengthNm Wavelength in nanometers (380 - 780 nm)
 */
export function sellmeierIndex(glassId: GlassId, wavelengthNm: number): number {
  if (glassId === 'AIR') {
    return 1.0;
  }
  const mat = GLASS_CATALOG[glassId];
  const lamUm = wavelengthNm * 1e-3;
  const lam2 = lamUm * lamUm;
  let n2 = 1.0;
  for (let i = 0; i < 3; i++) {
    const Bi = mat.B[i];
    if (Bi === 0) continue;
    const denom = lam2 - mat.C[i];
    if (Math.abs(denom) > 1e-12) {
      n2 += (Bi * lam2) / denom;
    }
  }
  return Math.sqrt(Math.max(1.0, n2));
}

/**
 * Computes Abbe number V_d = (n_d - 1) / (n_F - n_C)
 * where d = 587.56 nm, F = 486.13 nm, C = 656.27 nm.
 */
export function abbeNumber(glassId: GlassId): number {
  if (glassId === 'AIR') return Infinity;
  const nd = sellmeierIndex(glassId, 587.56);
  const nF = sellmeierIndex(glassId, 486.13);
  const nC = sellmeierIndex(glassId, 656.27);
  return (nd - 1) / Math.max(1e-9, nF - nC);
}

/**
 * Analytic CIE 1931 2-degree color matching functions
 * (Wyman, Sloan & Shirley 2013 piecewise Gaussian fit).
 */
export function cie1931XYZ(wavelengthNm: number): [number, number, number] {
  const w = wavelengthNm;

  const t1x = (w - 442.0) * (w < 442.0 ? 0.0624 : 0.0374);
  const t2x = (w - 599.8) * (w < 599.8 ? 0.0264 : 0.0323);
  const t3x = (w - 501.1) * (w < 501.1 ? 0.0490 : 0.0382);
  const x =
    0.362 * Math.exp(-0.5 * t1x * t1x) +
    1.056 * Math.exp(-0.5 * t2x * t2x) -
    0.065 * Math.exp(-0.5 * t3x * t3x);

  const t1y = (w - 568.8) * (w < 568.8 ? 0.0213 : 0.0247);
  const t2y = (w - 530.9) * (w < 530.9 ? 0.0613 : 0.0322);
  const y =
    0.821 * Math.exp(-0.5 * t1y * t1y) +
    0.286 * Math.exp(-0.5 * t2y * t2y);

  const t1z = (w - 437.0) * (w < 437.0 ? 0.0845 : 0.0278);
  const t2z = (w - 459.0) * (w < 459.0 ? 0.0385 : 0.0725);
  const z =
    1.217 * Math.exp(-0.5 * t1z * t1z) +
    0.681 * Math.exp(-0.5 * t2z * t2z);

  return [Math.max(0, x), Math.max(0, y), Math.max(0, z)];
}

/**
 * Converts a spectral wavelength (380-780 nm) into accurate display sRGB [0..255]
 * using CIE 1931 XYZ -> linear sRGB matrix, chromatic normalization, and sRGB gamma.
 */
export function wavelengthToSRGB(wavelengthNm: number): [number, number, number] {
  const [X, Y, Z] = cie1931XYZ(wavelengthNm);

  // IEC 61966-2-1 XYZ to linear sRGB matrix (D65)
  let r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z;
  let g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z;
  let b = 0.0557 * X - 0.2040 * Y + 1.0570 * Z;

  // Gentle desaturation of out-of-gamut negative lobes while preserving hue
  const minVal = Math.min(r, g, b);
  if (minVal < 0) {
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const desat = Math.max(0, luma) * 0.12;
    r = Math.max(0, r - minVal * 0.22 + desat);
    g = Math.max(0, g - minVal * 0.22 + desat);
    b = Math.max(0, b - minVal * 0.22 + desat);
  }

  r = Math.max(0, r);
  g = Math.max(0, g);
  b = Math.max(0, b);

  // Normalize peak brightness so spectral beams stay vibrant across the visible band
  const peak = Math.max(r, g, b, 1e-6);
  // Subtle photopic visibility roll-off at extreme UV/IR ends (380nm, 780nm)
  let edgeAtten = 1.0;
  if (wavelengthNm < 420) {
    edgeAtten = 0.35 + 0.65 * Math.max(0, (wavelengthNm - 380) / 40);
  } else if (wavelengthNm > 685) {
    edgeAtten = 0.32 + 0.68 * Math.max(0, (780 - wavelengthNm) / 95);
  }

  r = (r / peak) * edgeAtten;
  g = (g / peak) * edgeAtten;
  b = (b / peak) * edgeAtten;

  const gammaEncode = (c: number) => {
    const clamped = Math.min(1, Math.max(0, c));
    return clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  };

  return [
    Math.round(gammaEncode(r) * 255),
    Math.round(gammaEncode(g) * 255),
    Math.round(gammaEncode(b) * 255),
  ];
}

/**
 * Generates evenly spaced spectral wavelengths across the visible band (405 - 690 nm).
 */
export function sampleWavelengths(count: number): number[] {
  const n = Math.max(1, Math.round(count));
  if (n === 1) return [587.56];
  if (n === 3) return [450, 550, 650];
  const minW = 408;
  const maxW = 688;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(minW + ((maxW - minW) * i) / (n - 1));
  }
  return out;
}

/**
 * Computes the perceived coating reflection tint color (RGB 0..255) for a given
 * thin-film coating reflectance function sampled across the visible spectrum.
 */
export function spectrumToReflectanceRGB(
  reflectanceAtNm: (wavelengthNm: number) => number
): [number, number, number] {
  let X = 0;
  let Y = 0;
  let Z = 0;
  for (let w = 400; w <= 700; w += 10) {
    const R = reflectanceAtNm(w);
    const [cx, cy, cz] = cie1931XYZ(w);
    X += R * cx;
    Y += R * cy;
    Z += R * cz;
  }
  let r = Math.max(0, 3.2406 * X - 1.5372 * Y - 0.4986 * Z);
  let g = Math.max(0, -0.9689 * X + 1.8758 * Y + 0.0415 * Z);
  let b = Math.max(0, 0.0557 * X - 0.2040 * Y + 1.0570 * Z);
  const peak = Math.max(r, g, b, 1e-6);
  r = Math.pow(r / peak, 1 / 2.2);
  g = Math.pow(g / peak, 1 / 2.2);
  b = Math.pow(b / peak, 1 / 2.2);
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}
