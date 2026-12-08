/**
 * Photonic Bench — Multi-Layer Thin-Film Characteristic Transfer-Matrix Engine (M07)
 *
 * Implements exact 2x2 Abeles transfer-matrix propagation for arbitrary N-layer
 * dielectric thin-film stacks at oblique incidence for both s (TE) and p (TM) polarizations.
 * Guarantees exact energy conservation R + T = 1 for lossless dielectric stacks.
 */

import { fresnelUnpolarized, FresnelResult } from './optics';

export type CoatingPresetId =
  | 'uncoated'
  | 'mgf2-single'
  | 'bbar-3layer'
  | 'dichroic-mirror';

export interface ThinFilmLayer {
  name: string;
  /** Refractive index of dielectric film layer */
  n: number;
  /** Physical layer thickness in nm at default design wavelength (550 nm) */
  thicknessNm: number;
}

export interface CoatingStackDescriptor {
  id: CoatingPresetId;
  name: string;
  shortName: string;
  description: string;
  /** Reference design wavelength (nm) for nominal thicknesses */
  refWavelengthNm: number;
  layers: ThinFilmLayer[];
}

export const COATING_PRESETS: Record<CoatingPresetId, CoatingStackDescriptor> = {
  uncoated: {
    id: 'uncoated',
    name: 'Uncoated Bare Glass',
    shortName: 'Uncoated',
    description: 'Raw dielectric Fresnel interface (~4%–17% reflection per surface)',
    refWavelengthNm: 550,
    layers: [],
  },
  'mgf2-single': {
    id: 'mgf2-single',
    name: 'Single-Layer MgF₂ (λ/4)',
    shortName: 'MgF₂ λ/4',
    description: 'Classic quarter-wave magnesium fluoride single AR coat (n = 1.38)',
    refWavelengthNm: 550,
    layers: [{ name: 'MgF2', n: 1.38, thicknessNm: 99.64 }],
  },
  'bbar-3layer': {
    id: 'bbar-3layer',
    name: '3-Layer Broadband AR (MgF₂/ZrO₂/Al₂O₃)',
    shortName: '3L BBAR',
    description: 'Cinema quarter-half-quarter broadband multicoat (<0.5% R across 430–670 nm)',
    refWavelengthNm: 550,
    // Ordered Air -> Glass: top MgF2 (lambda/4), mid ZrO2 (lambda/2), bottom Al2O3 (lambda/4)
    layers: [
      { name: 'MgF2', n: 1.38, thicknessNm: 550 / (4 * 1.38) }, // ~99.64 nm
      { name: 'ZrO2', n: 2.1, thicknessNm: 550 / (2 * 2.1) },   // ~130.95 nm
      { name: 'Al2O3', n: 1.65, thicknessNm: 550 / (4 * 1.65) }, // ~83.33 nm
    ],
  },
  'dichroic-mirror': {
    id: 'dichroic-mirror',
    name: '9-Layer Dichroic Bragg (TiO₂/SiO₂)',
    shortName: 'Dichroic 9L',
    description: 'High-contrast quarter-wave Bragg stopband mirror with vivid spectral reflection',
    refWavelengthNm: 550,
    // 9 alternating High/Low quarter-wave dielectric layers (TiO2 n=2.35, SiO2 n=1.46)
    layers: [
      { name: 'TiO2', n: 2.35, thicknessNm: 550 / (4 * 2.35) },
      { name: 'SiO2', n: 1.46, thicknessNm: 550 / (4 * 1.46) },
      { name: 'TiO2', n: 2.35, thicknessNm: 550 / (4 * 2.35) },
      { name: 'SiO2', n: 1.46, thicknessNm: 550 / (4 * 1.46) },
      { name: 'TiO2', n: 2.35, thicknessNm: 550 / (4 * 2.35) },
      { name: 'SiO2', n: 1.46, thicknessNm: 550 / (4 * 1.46) },
      { name: 'TiO2', n: 2.35, thicknessNm: 550 / (4 * 2.35) },
      { name: 'SiO2', n: 1.46, thicknessNm: 550 / (4 * 1.46) },
      { name: 'TiO2', n: 2.35, thicknessNm: 550 / (4 * 2.35) },
    ],
  },
};

export const COATING_PRESET_LIST: CoatingPresetId[] = [
  'uncoated',
  'mgf2-single',
  'bbar-3layer',
  'dichroic-mirror',
];

interface Complex {
  re: number;
  im: number;
}

function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

function cSub(a: Complex, b: Complex): Complex {
  return { re: a.re - b.re, im: a.im - b.im };
}

function cMul(a: Complex, b: Complex): Complex {
  return {
    re: a.re * b.re - a.im * b.im,
    im: a.re * b.im + a.im * b.re,
  };
}

function cAbsSq(a: Complex): number {
  return a.re * a.re + a.im * a.im;
}

function cDiv(a: Complex, b: Complex): Complex {
  const d = b.re * b.re + b.im * b.im;
  if (d < 1e-30) return { re: 0, im: 0 };
  return {
    re: (a.re * b.re + a.im * b.im) / d,
    im: (a.im * b.re - a.re * b.im) / d,
  };
}

/**
 * Exact 2x2 Abeles characteristic transfer-matrix reflectance & transmittance
 * for an arbitrary N-layer lossless dielectric thin-film stack.
 *
 * Layers in `layersAirToGlass` are ordered from the lower-index (air) side toward
 * the higher-index (glass) substrate. When light travels from glass -> air (`n1 > n2`),
 * the layer traversal order is automatically reversed so reciprocity holds identically.
 */
export function transferMatrixStack(
  n1: number,
  n2: number,
  cosThetaI: number,
  wavelengthNm: number,
  layersAirToGlass: ThinFilmLayer[],
  thicknessScale = 1.0
): FresnelResult {
  if (layersAirToGlass.length === 0 || thicknessScale <= 0.001) {
    return fresnelUnpolarized(n1, n2, cosThetaI);
  }

  const cos1 = Math.min(1, Math.max(0, cosThetaI));
  const sin1Sq = Math.max(0, 1 - cos1 * cos1);

  // Check Total Internal Reflection into exiting medium n2
  const sin2Sq = (n1 / n2) ** 2 * sin1Sq;
  if (sin2Sq >= 1.0 - 1e-12) {
    return { R: 1, T: 0, Rs: 1, Rp: 1, tir: true, cosThetaT: 0 };
  }
  const cos2 = Math.sqrt(Math.max(0, 1 - sin2Sq));

  // Traverse layers from incident medium (n1) to exiting medium (n2)
  const reverse = n1 > n2;
  const count = layersAirToGlass.length;

  const evalPol = (isP: boolean): number => {
    // Incident and substrate optical admittances
    const eta0 = isP ? n1 / Math.max(1e-7, cos1) : n1 * cos1;
    const etaS = isP ? n2 / Math.max(1e-7, cos2) : n2 * cos2;

    // Characteristic 2x2 complex matrix initialized to Identity
    let m00: Complex = { re: 1, im: 0 };
    let m01: Complex = { re: 0, im: 0 };
    let m10: Complex = { re: 0, im: 0 };
    let m11: Complex = { re: 1, im: 0 };

    for (let idx = 0; idx < count; idx++) {
      const layer = layersAirToGlass[reverse ? count - 1 - idx : idx];
      const nj = layer.n;
      const dj = layer.thicknessNm * thicknessScale;
      if (dj <= 1e-6) continue;

      const sinJSq = (n1 / nj) ** 2 * sin1Sq;
      if (sinJSq >= 1.0 - 1e-10) {
        // Evanescent inside a low-index layer at steep internal incidence
        const kappa = Math.sqrt(Math.max(0, sinJSq - 1));
        const cosJ: Complex = { re: 0, im: kappa };
        // delta = (2*pi/lambda) * nj * dj * i * kappa => cos(delta)=cosh(alpha), -i*sin(delta)=sinh(alpha)
        const alpha = Math.min(25, ((2 * Math.PI) / Math.max(1, wavelengthNm)) * nj * dj * kappa);
        const ch = Math.cosh(alpha);
        const sh = Math.sinh(alpha);
        // Admittance etaJ
        const etaJ: Complex = isP
          ? cDiv({ re: nj, im: 0 }, cosJ)
          : { re: 0, im: nj * kappa };
        // M_j = [[ch, sh / etaJ], [etaJ * sh, ch]]
        const a00: Complex = { re: ch, im: 0 };
        const a01: Complex = cDiv({ re: sh, im: 0 }, etaJ);
        const a10: Complex = cMul(etaJ, { re: sh, im: 0 });
        const a11: Complex = { re: ch, im: 0 };

        const n00 = cAdd(cMul(m00, a00), cMul(m01, a10));
        const n01 = cAdd(cMul(m00, a01), cMul(m01, a11));
        const n10 = cAdd(cMul(m10, a00), cMul(m11, a10));
        const n11 = cAdd(cMul(m10, a01), cMul(m11, a11));
        m00 = n00;
        m01 = n01;
        m10 = n10;
        m11 = n11;
        continue;
      }

      const cosJ = Math.sqrt(Math.max(0, 1 - sinJSq));
      const etaJ = isP ? nj / Math.max(1e-7, cosJ) : nj * cosJ;
      const delta = ((2 * Math.PI) / Math.max(1, wavelengthNm)) * nj * dj * cosJ;
      const cd = Math.cos(delta);
      const sd = Math.sin(delta);

      // M_j = [[cos(d), -i*sin(d)/etaJ], [-i*etaJ*sin(d), cos(d)]]
      const a00: Complex = { re: cd, im: 0 };
      const a01: Complex = { re: 0, im: -sd / etaJ };
      const a10: Complex = { re: 0, im: -etaJ * sd };
      const a11: Complex = { re: cd, im: 0 };

      const n00 = cAdd(cMul(m00, a00), cMul(m01, a10));
      const n01 = cAdd(cMul(m00, a01), cMul(m01, a11));
      const n10 = cAdd(cMul(m10, a00), cMul(m11, a10));
      const n11 = cAdd(cMul(m10, a01), cMul(m11, a11));
      m00 = n00;
      m01 = n01;
      m10 = n10;
      m11 = n11;
    }

    // r = (eta0*m00 + eta0*etaS*m01 - m10 - etaS*m11) / (eta0*m00 + eta0*etaS*m01 + m10 + etaS*m11)
    const termA = cAdd(
      { re: eta0 * m00.re, im: eta0 * m00.im },
      { re: eta0 * etaS * m01.re, im: eta0 * etaS * m01.im }
    );
    const termB = cAdd(m10, { re: etaS * m11.re, im: etaS * m11.im });
    const r = cDiv(cSub(termA, termB), cAdd(termA, termB));
    return Math.min(1, Math.max(0, cAbsSq(r)));
  };

  const Rs = evalPol(false);
  const Rp = evalPol(true);
  const R = Math.min(1, Math.max(0, 0.5 * (Rs + Rp)));
  return { R, T: 1 - R, Rs, Rp, tir: false, cosThetaT: cos2 };
}

/**
 * Evaluates an element's active coating stack reflectance/transmittance via exact
 * transfer-matrix propagation (preserving backward compatibility with custom single-layer thickness).
 */
export function evaluateElementCoating(
  n1: number,
  n2: number,
  cosThetaI: number,
  wavelengthNm: number,
  coatingPreset: CoatingPresetId | undefined,
  coatingIndex: number,
  coatingThicknessNm: number
): FresnelResult {
  const presetId: CoatingPresetId =
    coatingPreset ?? (coatingThicknessNm > 0.1 ? 'mgf2-single' : 'uncoated');

  if (presetId === 'uncoated' || coatingThicknessNm <= 0.1) {
    return fresnelUnpolarized(n1, n2, cosThetaI);
  }

  if (presetId === 'mgf2-single') {
    const layer: ThinFilmLayer = {
      name: 'MgF2',
      n: coatingIndex > 1.001 ? coatingIndex : 1.38,
      thicknessNm: coatingThicknessNm,
    };
    return transferMatrixStack(n1, n2, cosThetaI, wavelengthNm, [layer], 1.0);
  }

  const stack = COATING_PRESETS[presetId];
  // Use coatingThicknessNm relative to nominal 99.64 nm so the coating slider shifts the stack's center wavelength!
  const scale = Math.max(0.25, Math.min(2.2, coatingThicknessNm / 99.64));
  return transferMatrixStack(n1, n2, cosThetaI, wavelengthNm, stack.layers, scale);
}
