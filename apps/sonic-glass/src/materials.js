/**
 * ISO 354 Frequency-Dependent Architectural Acoustic Materials Library
 * Octave bands: 63, 125, 250, 500, 1000, 2000, 4000, 8000 Hz
 */

export const OCTAVE_BANDS = [63, 125, 250, 500, 1000, 2000, 4000, 8000];

// Atmospheric air attenuation coefficient m (Nepers/m) per octave band (20C, 50% RH)
export const AIR_ATTENUATION = [0.0001, 0.0003, 0.0011, 0.0028, 0.0050, 0.0090, 0.0228, 0.0766];

export const MATERIALS = {
  concrete: {
    id: 'concrete',
    name: 'Poured Concrete',
    shortName: 'Concrete',
    category: 'Reflective',
    color: '#7a8ba3',
    glow: 'rgba(122, 139, 163, 0.45)',
    pattern: 'solid',
    description: 'Dense structural concrete; highly reflective across all bands.',
    // ISO 354 absorption coefficients across 63Hz–8kHz
    absorption: [0.01, 0.01, 0.02, 0.02, 0.02, 0.03, 0.03, 0.04],
    scattering: [0.04, 0.05, 0.06, 0.08, 0.10, 0.12, 0.15, 0.18],
  },
  marble: {
    id: 'marble',
    name: 'Polished Marble',
    shortName: 'Marble',
    category: 'Specular',
    color: '#e2e8f5',
    glow: 'rgba(226, 232, 245, 0.60)',
    pattern: 'bevel',
    description: 'Mirror-smooth stone; produces crisp specular caustics and long decay.',
    absorption: [0.01, 0.01, 0.01, 0.01, 0.015, 0.02, 0.02, 0.02],
    scattering: [0.02, 0.03, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08],
  },
  oak: {
    id: 'oak',
    name: 'Oak Timber',
    shortName: 'Oak',
    category: 'Warm / Diffusive',
    color: '#d9934c',
    glow: 'rgba(217, 147, 76, 0.55)',
    pattern: 'grain',
    description: 'Seasoned concert-hall timber paneling; gentle low-mid warmth & diffusion.',
    absorption: [0.16, 0.14, 0.11, 0.08, 0.07, 0.07, 0.08, 0.09],
    scattering: [0.08, 0.12, 0.18, 0.24, 0.30, 0.34, 0.38, 0.40],
  },
  velvet: {
    id: 'velvet',
    name: 'Velvet Curtain',
    shortName: 'Velvet',
    category: 'Absorptive',
    color: '#e04f7b',
    glow: 'rgba(224, 79, 123, 0.55)',
    pattern: 'drape',
    description: 'Heavy pleated theater drapery; tames harsh mid-to-high flutter echoes.',
    absorption: [0.12, 0.24, 0.48, 0.72, 0.85, 0.89, 0.91, 0.92],
    scattering: [0.10, 0.18, 0.28, 0.38, 0.45, 0.50, 0.55, 0.58],
  },
  foam: {
    id: 'foam',
    name: 'Acoustic Foam',
    shortName: 'Foam',
    category: 'Absorptive',
    color: '#2dd4bf',
    glow: 'rgba(45, 212, 191, 0.55)',
    pattern: 'wedge',
    description: 'Open-cell studio wedge absorber; eliminates high-frequency reflections.',
    absorption: [0.08, 0.16, 0.46, 0.82, 0.95, 0.98, 0.97, 0.96],
    scattering: [0.12, 0.20, 0.35, 0.48, 0.58, 0.64, 0.68, 0.70],
  },
  glass: {
    id: 'glass',
    name: 'Architectural Glass',
    shortName: 'Glass',
    category: 'Specular',
    color: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.65)',
    pattern: 'glass',
    description: 'Large plate glazing; resonant slight bass damping, razor-sharp high reflection.',
    absorption: [0.22, 0.15, 0.07, 0.04, 0.03, 0.02, 0.02, 0.02],
    scattering: [0.02, 0.02, 0.03, 0.03, 0.04, 0.04, 0.05, 0.05],
  },
  plaster: {
    id: 'plaster',
    name: 'Lime Plaster',
    shortName: 'Plaster',
    category: 'Reflective',
    color: '#a9b5cc',
    glow: 'rgba(169, 181, 204, 0.45)',
    pattern: 'solid',
    description: 'Traditional smooth lime plaster on masonry; balanced classic hall reflection.',
    absorption: [0.02, 0.02, 0.03, 0.04, 0.05, 0.05, 0.04, 0.04],
    scattering: [0.04, 0.05, 0.06, 0.08, 0.10, 0.12, 0.14, 0.15],
  },
  basstrap: {
    id: 'basstrap',
    name: 'Bass Trap',
    shortName: 'Bass Trap',
    category: 'Broadband Trap',
    color: '#a78bfa',
    glow: 'rgba(167, 139, 250, 0.60)',
    pattern: 'trap',
    description: 'Deep porous/membrane corner trap; strongly damps 63–250Hz room modes.',
    absorption: [0.72, 0.86, 0.92, 0.88, 0.82, 0.78, 0.75, 0.72],
    scattering: [0.15, 0.22, 0.28, 0.32, 0.36, 0.40, 0.42, 0.44],
  },
};

export const MATERIAL_LIST = Object.values(MATERIALS);

export const UNTREATED_FALLBACK = {
  velvet: 'concrete',
  foam: 'concrete',
  basstrap: 'concrete',
  oak: 'plaster',
  concrete: 'concrete',
  marble: 'marble',
  glass: 'glass',
  plaster: 'concrete',
};

export function getMaterial(id) {
  return MATERIALS[id] || MATERIALS.concrete;
}

/**
 * Compute Noise Reduction Coefficient (mean of 250, 500, 1000, 2000 Hz bands).
 */
export function getNRC(materialOrId) {
  const mat = typeof materialOrId === 'string' ? getMaterial(materialOrId) : materialOrId;
  const a = mat.absorption;
  // indices 2 (250Hz), 3 (500Hz), 4 (1kHz), 5 (2kHz)
  return (a[2] + a[3] + a[4] + a[5]) / 4;
}

/**
 * Broadband energy-weighted absorption coefficient used by the 2D FDTD wave solver.
 * Weights emphasize 250Hz–2kHz where room acoustics perception and FDTD wavelengths align.
 */
const FDTD_BAND_WEIGHTS = [0.06, 0.12, 0.18, 0.24, 0.20, 0.12, 0.05, 0.03];

/**
 * Exact ISO 354 octave-band absorption coefficient at `frequencyHz` (63Hz–8kHz),
 * matching exact nominal octave bands (63, 125, 250, 500, 1000, 2000, 4000, 8000 Hz)
 * and log2-interpolating smoothly between adjacent bands.
 */
export function getBandAbsorption(materialOrId, frequencyHz) {
  const mat = typeof materialOrId === 'string' ? getMaterial(materialOrId) : materialOrId;
  const a = mat.absorption;
  const f = Math.max(OCTAVE_BANDS[0], Math.min(OCTAVE_BANDS[OCTAVE_BANDS.length - 1], frequencyHz));

  for (let i = 0; i < OCTAVE_BANDS.length; i++) {
    if (Math.abs(f - OCTAVE_BANDS[i]) < 1e-6) {
      return Math.max(0.005, Math.min(0.995, a[i]));
    }
    if (i < OCTAVE_BANDS.length - 1 && f > OCTAVE_BANDS[i] && f < OCTAVE_BANDS[i + 1]) {
      const frac = Math.log2(f / OCTAVE_BANDS[i]) / Math.log2(OCTAVE_BANDS[i + 1] / OCTAVE_BANDS[i]);
      return Math.max(0.005, Math.min(0.995, a[i] * (1 - frac) + a[i + 1] * frac));
    }
  }
  return Math.max(0.005, Math.min(0.995, a[a.length - 1]));
}

export function getBroadbandAbsorption(materialOrId, frequencyHz = null) {
  const mat = typeof materialOrId === 'string' ? getMaterial(materialOrId) : materialOrId;
  const a = mat.absorption;
  if (typeof frequencyHz === 'number' && Number.isFinite(frequencyHz) && frequencyHz > 0) {
    return getBandAbsorption(mat, frequencyHz);
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * FDTD_BAND_WEIGHTS[i];
  }
  return Math.max(0.005, Math.min(0.995, sum));
}

/**
 * Pressure reflection coefficient R = sqrt(1 - alpha) for a specific octave band.
 */
export function getBandReflectionGain(materialOrId, bandIndex) {
  const mat = typeof materialOrId === 'string' ? getMaterial(materialOrId) : materialOrId;
  const alpha = Math.max(0, Math.min(0.999, mat.absorption[bandIndex] ?? 0.05));
  return Math.sqrt(1 - alpha);
}

/**
 * Locally reacting specific acoustic admittance beta for FDTD Robin boundary condition.
 * From R = (1 - beta) / (1 + beta) = sqrt(1 - alpha) => beta = (1 - R) / (1 + R).
 */
export function absorptionToAdmittance(alpha) {
  const clamped = Math.max(0, Math.min(0.995, alpha));
  const R = Math.sqrt(1 - clamped);
  return (1 - R) / (1 + R);
}

/**
 * Locally-reacting ISO 354 band-specific acoustic admittance beta at `frequencyHz`.
 */
export function getBandAdmittance(materialOrId, frequencyHz) {
  return absorptionToAdmittance(getBandAbsorption(materialOrId, frequencyHz));
}

/**
 * ISO 9613-1 atmospheric sound absorption in air (classical + O2/N2 vibrational relaxation).
 * Returns energy attenuation m (Nepers/m, I(r) = I0 * exp(-m * r)) and dB/m / dB/km.
 * Default reference conditions: 20 C, 50% RH, 101.325 kPa.
 */
export function computeISO9613AirAttenuation(
  frequencyHz,
  tempC = 20.0,
  rhPct = 50.0,
  pressureKPa = 101.325
) {
  const f = Math.max(10, Number.isFinite(frequencyHz) ? frequencyHz : 1000);
  const T0 = 293.15;
  const T01 = 273.16;
  const pr = 101.325;
  const Tk = tempC + 273.15;
  const pa = Math.max(50, pressureKPa);
  const rh = Math.max(5, Math.min(100, rhPct));

  // Saturation vapor pressure & molar concentration of water vapor h (%)
  const psat = pr * Math.pow(10, -6.8346 * Math.pow(T01 / Tk, 1.261) + 4.6151);
  const h = rh * (psat / pa);

  // Oxygen & nitrogen vibrational relaxation frequencies (Hz)
  const frO = (pa / pr) * (24 + 4.04e4 * h * ((0.02 + h) / (0.391 + h)));
  const frN =
    (pa / pr) *
    Math.pow(Tk / T0, -0.5) *
    (9 + 280 * h * Math.exp(-4.170 * (Math.pow(Tk / T0, -1 / 3) - 1)));

  const f2 = f * f;
  const classical = 1.84e-11 * (pr / pa) * Math.sqrt(Tk / T0);
  const vibrational =
    Math.pow(Tk / T0, -2.5) *
    ((0.01275 * Math.exp(-2239.1 / Tk)) / (frO + f2 / frO) +
      (0.1068 * Math.exp(-3352.0 / Tk)) / (frN + f2 / frN));

  const alphaDbPerM = 8.686 * f2 * (classical + vibrational);
  // Energy attenuation m (Np/m): 10 * log10(e) = 4.342944819
  const mNpPerM = alphaDbPerM / 4.342944819;

  return {
    frequencyHz: f,
    alphaDbPerM,
    alphaDbPerKm: alphaDbPerM * 1000,
    mNpPerM,
  };
}

/**
 * Convenience helper returning ISO 9613-1 energy attenuation coefficient m (Nepers/m).
 */
export function getAirAttenuation(frequencyHz, options = {}) {
  return computeISO9613AirAttenuation(
    frequencyHz,
    options.tempC ?? 20.0,
    options.rhPct ?? 50.0,
    options.pressureKPa ?? 101.325
  ).mNpPerM;
}

