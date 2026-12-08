import { sampleBilinear } from './geology';
import { clamp, smoothstep } from './noise';
import {
  BASE_DEPTH_KM,
  type CrossSectionProfile,
  type GeologicalState,
  type IsostaticProfile,
  type IsostaticSample,
} from './types';

/** Continental crustal rock density (kg/m³) */
export const RHO_CRUST = 2800;
/** Upper lithospheric mantle peridotite density (kg/m³) */
export const RHO_MANTLE = 3300;
/** Seawater density (kg/m³) */
export const RHO_WATER = 1030;
/** Glacial continental ice-sheet density (kg/m³) */
export const RHO_ICE = 917;

/** Airy crustal buoyancy ratio: rho_c / (rho_m - rho_c) = 2800 / 500 = 5.6 */
export const AIRY_ROOT_RATIO = RHO_CRUST / (RHO_MANTLE - RHO_CRUST);
/** Oceanic basin anti-root ratio: (rho_c - rho_w) / (rho_m - rho_c) = 1770 / 500 = 3.54 */
export const AIRY_OCEAN_RATIO = (RHO_CRUST - RHO_WATER) / (RHO_MANTLE - RHO_CRUST);
/** Glacial isostatic equilibrium depression ratio: rho_ice / rho_m ≈ 0.2779 */
export const GLACIAL_ISOSTASY_RATIO = RHO_ICE / RHO_MANTLE;

/** Reference sea-level continental crust thickness (km) */
export const CONTINENTAL_REF_CRUST_KM = 35.0;
/** Reference abyssal oceanic crust thickness (km) */
export const OCEANIC_REF_CRUST_KM = 7.5;

/**
 * M24 — Computes exact Airy isostatic Moho crustal root thickness beneath elevated topography:
 *   r_root = max(0, h) * rho_c / (rho_m - rho_c)
 * With rho_c = 2800 kg/m³ and rho_m = 3300 kg/m³, a 5 km orogenic mountain chain supports a 28 km root.
 */
export function computeAiryRootKm(elevationKm: number): number {
  if (!Number.isFinite(elevationKm) || elevationKm <= 0) return 0;
  return elevationKm * AIRY_ROOT_RATIO;
}

/**
 * Computes physical Moho depth below sea level (km) combining reference crustal thickness,
 * Airy mountain root, oceanic anti-root thinning, and glacial lithospheric depression.
 */
export function computeMohoDepthKm(
  elevationKm: number,
  crustType: number,
  glacialDepressionKm = 0
): number {
  const c = clamp(crustType, 0, 1);
  const airyRoot = computeAiryRootKm(elevationKm);
  const oceanAntiRoot = elevationKm < 0 ? Math.min(20, -elevationKm * AIRY_OCEAN_RATIO * 0.6) : 0;
  const refThickness = OCEANIC_REF_CRUST_KM + c * (CONTINENTAL_REF_CRUST_KM - OCEANIC_REF_CRUST_KM);
  const moho = refThickness + airyRoot - oceanAntiRoot * (1 - c * 0.45) + Math.max(0, glacialDepressionKm);
  return clamp(moho, 6.5, 92.0);
}

/**
 * Estimates local glacial ice-sheet thickness (km) coupled to the Eustatic Sea-Level / Ice-Age slider
 * (-140 m Ice Age -> heavy 1.2–3.1 km ice caps on highlands & cold cratons;
 *  0 m Modern -> thin alpine glaciers only on high peaks;
 *  +80 m Greenhouse -> ice-free).
 */
export function computeGlacialIceLoadKm(
  elevationKm: number,
  temperatureC: number,
  seaLevelMeters: number
): number {
  const seaLevelKm = seaLevelMeters / 1000;
  const aboveSeaKm = elevationKm - seaLevelKm;
  if (aboveSeaKm <= 0.02) return 0;

  // Ice-Age global cooling couples eustatic sea-level drop (-140 m) to -8.4 °C cooling
  const tempDeltaC = (seaLevelMeters / 140) * 8.4;
  const effTempC = temperatureC + tempDeltaC;

  if (seaLevelMeters >= 25) {
    // Greenhouse Earth: alpine ice sheets completely melted
    return 0;
  }

  // Modern alpine glaciers on freezing high peaks (small baseline ~0..0.38 km)
  const alpineCold = smoothstep(1.5, -14.0, effTempC);
  const alpineAlt = smoothstep(2.4, 5.6, aboveSeaKm);
  const modernAlpineKm = 0.36 * alpineCold * alpineAlt * smoothstep(25, -5, seaLevelMeters);

  // Continental Ice-Age ice-sheet growth as sea level drops below 0 m down to -140 m
  const iceAgeFrac = clamp(-seaLevelMeters / 140, 0, 1);
  if (iceAgeFrac <= 0) return modernAlpineKm;

  const coldZone = smoothstep(11.0, -7.5, effTempC);
  const highlandWeight = smoothstep(0.08, 2.2, aboveSeaKm);
  const sheetWeight = clamp(0.32 * coldZone + 0.68 * coldZone * highlandWeight + 0.22 * highlandWeight, 0, 1);
  const iceSheetKm = iceAgeFrac * (0.55 + 2.45 * sheetWeight);

  return clamp(modernAlpineKm + iceSheetKm, 0, 3.3);
}

/**
 * Computes direct local glacial/post-glacial vertical isostatic deflection (meters) before
 * lateral forebulge flexure coupling:
 *   < 0 m: lithospheric depression under Ice-Age ice sheet (-H_ice * rho_ice / rho_m)
 *   > 0 m: post-glacial isostatic rebound on deglaciated alpine highlands under Greenhouse warming
 */
export function computeLocalGlacialDeflectionM(
  elevationKm: number,
  temperatureC: number,
  seaLevelMeters: number
): { glacialLoadKm: number; directDeflectionM: number } {
  const glacialLoadKm = computeGlacialIceLoadKm(elevationKm, temperatureC, seaLevelMeters);
  const seaLevelKm = seaLevelMeters / 1000;

  if (seaLevelMeters < 0) {
    // Ice Age loading: lithosphere sags downward under ice weight
    const depressionM = -glacialLoadKm * GLACIAL_ISOSTASY_RATIO * 1000;
    return { glacialLoadKm, directDeflectionM: depressionM };
  }

  if (seaLevelMeters > 0) {
    const greenhouseFrac = clamp(seaLevelMeters / 80, 0, 1);
    if (elevationKm > seaLevelKm) {
      // Deglaciated alpine highlands & cratons rebound upward as former ice loads vanish
      const formerIceCapacity = smoothstep(0.4, 4.6, elevationKm) * smoothstep(16.0, -4.0, temperatureC);
      const reboundM = greenhouseFrac * (45 + 245 * formerIceCapacity);
      return { glacialLoadKm, directDeflectionM: reboundM };
    }
    // Flooded continental shelves experience mild hydro-isostatic water-column loading subsidence
    const shelfWeight = smoothstep(-2.4, -0.05, elevationKm);
    const hydroLoadM = -seaLevelMeters * (RHO_WATER / RHO_MANTLE) * (0.45 + 0.55 * shelfWeight);
    return { glacialLoadKm: 0, directDeflectionM: hydroLoadM };
  }

  // Modern 0 m baseline: slight alpine glacier depression on highest snow peaks
  const modernDepM = -glacialLoadKm * GLACIAL_ISOSTASY_RATIO * 1000;
  return { glacialLoadKm, directDeflectionM: modernDepM };
}

/**
 * Maps physical Airy root & flexural deflection onto the 2D Cross-Section canvas vertical coordinate
 * domain [BASE_DEPTH_KM (-14 km), 0 km] so mountain roots and Ice-Age flexure read unmistakably.
 */
function mapMohoToPlotKm(
  elevationKm: number,
  crustType: number,
  airyRootKm: number,
  reboundMeters: number
): { mohoPlotKm: number; baselineMohoPlotKm: number } {
  // Baseline unloaded Moho position in cutaway coordinates:
  // ~ -4.5 km under oceanic basalt crust, ~ -6.4 km under sea-level continental granite crust
  const c = clamp(crustType, 0, 1);
  const oceanLift = elevationKm < 0 ? Math.min(1.4, -elevationKm * 0.24) : 0;
  const baselineMohoPlotKm = clamp(-4.6 - c * 1.9 + oceanLift * (1 - c * 0.5), -7.2, -3.4);

  // Airy mountain root scales cleanly into the -6.4 .. -13.5 km cutaway depth window
  const rootVisualDropKm = airyRootKm * 0.165;
  // Exaggerate flexural glacial depression / forebulge rebound visually so dragging -140m <-> +80m visibly flexes the Moho!
  const flexureVisualKm = (reboundMeters / 1000) * 1.85;

  const upperLimit = Math.min(-2.2, elevationKm - 1.0);
  const mohoPlotKm = clamp(
    baselineMohoPlotKm - rootVisualDropKm + flexureVisualKm,
    BASE_DEPTH_KM + 0.45,
    upperLimit
  );
  return { mohoPlotKm, baselineMohoPlotKm };
}

/**
 * M24 — Samples Airy isostatic Moho root thickness, physical Moho depth, and glacial-load
 * depression / forebulge rebound at normalized coordinates (xNorm, zNorm) for the live Hover Probe.
 */
export function sampleIsostasyAt(
  state: GeologicalState,
  xNorm: number,
  zNorm: number,
  seaLevelMeters = 0
): IsostaticSample {
  const N = state.gridSize;
  const cx = clamp(xNorm, -1, 1);
  const cz = clamp(zNorm, -1, 1);
  const elev = sampleBilinear(state.elevation, N, cx, cz);
  const crust = sampleBilinear(state.crustType, N, cx, cz);
  const temp = sampleBilinear(state.temperature, N, cx, cz);

  const airyRootKm = computeAiryRootKm(elev);
  const { glacialLoadKm, directDeflectionM } = computeLocalGlacialDeflectionM(
    elev,
    temp,
    seaLevelMeters
  );

  // Estimate peripheral glacial forebulge by sampling a ring of 8 neighbors (~0.24 norm radius)
  let reboundMeters = directDeflectionM;
  if (seaLevelMeters < -5) {
    let ringIceSum = 0;
    const ringRadius = 0.24;
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const nx = clamp(cx + Math.cos(ang) * ringRadius, -1, 1);
      const nz = clamp(cz + Math.sin(ang) * ringRadius, -1, 1);
      const nElev = sampleBilinear(state.elevation, N, nx, nz);
      const nTemp = sampleBilinear(state.temperature, N, nx, nz);
      ringIceSum += computeGlacialIceLoadKm(nElev, nTemp, seaLevelMeters);
    }
    const meanNeighborIce = ringIceSum / 8;
    // Asthenosphere pushed outward from adjacent heavy ice sheets lifts a peripheral forebulge!
    const forebulgeExcess = Math.max(0, meanNeighborIce - glacialLoadKm * 1.15);
    const forebulgeM = forebulgeExcess * GLACIAL_ISOSTASY_RATIO * 1000 * 0.28;
    reboundMeters += forebulgeM;
  }

  const glacialDepressionKm = reboundMeters < 0 ? -reboundMeters / 1000 : 0;
  const mohoDepthKm = computeMohoDepthKm(elev, crust, glacialDepressionKm);
  const { mohoPlotKm, baselineMohoPlotKm } = mapMohoToPlotKm(elev, crust, airyRootKm, reboundMeters);

  return {
    x: cx,
    z: cz,
    elevationKm: elev,
    airyRootKm,
    mohoDepthKm,
    glacialLoadKm,
    reboundMeters,
    mohoPlotKm,
    baselineMohoPlotKm,
  };
}

/**
 * M24 — Computes the full 1D Airy Isostatic Moho Root & Flexural Glacial Forebulge profile
 * aligned sample-for-sample with a 2D Cross-Section profile.
 */
export function computeCrossSectionIsostasy(
  state: GeologicalState,
  profile: CrossSectionProfile,
  seaLevelMeters = 0
): IsostaticProfile {
  const N = state.gridSize;
  const count = profile.samples.length;
  const rawIce = new Float32Array(count);
  const rawDirectM = new Float32Array(count);
  const crusts = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const s = profile.samples[i];
    const crust = sampleBilinear(state.crustType, N, s.x, s.z);
    crusts[i] = crust;
    const { glacialLoadKm, directDeflectionM } = computeLocalGlacialDeflectionM(
      s.elevation,
      s.temperature,
      seaLevelMeters
    );
    rawIce[i] = glacialLoadKm;
    rawDirectM[i] = directDeflectionM;
  }

  // Smooth thin-plate flexural kernel for peripheral glacial forebulge during Ice Age loading
  const flexuralReboundM = new Float32Array(count);
  const iceAgeActive = seaLevelMeters < -4;
  const innerSigma = Math.max(2, count * 0.045);
  const outerSigma = Math.max(6, count * 0.14);
  const radius = Math.min(count - 1, Math.ceil(outerSigma * 2.2));

  for (let i = 0; i < count; i++) {
    if (!iceAgeActive) {
      flexuralReboundM[i] = rawDirectM[i];
      continue;
    }
    let innerSum = 0;
    let innerW = 0;
    let outerSum = 0;
    let outerW = 0;
    const j0 = Math.max(0, i - radius);
    const j1 = Math.min(count - 1, i + radius);
    for (let j = j0; j <= j1; j++) {
      const d = j - i;
      const wIn = Math.exp(-(d * d) / (2 * innerSigma * innerSigma));
      const wOut = Math.exp(-(d * d) / (2 * outerSigma * outerSigma));
      innerSum += rawDirectM[j] * wIn;
      innerW += wIn;
      outerSum += rawDirectM[j] * wOut;
      outerW += wOut;
    }
    const localFlex = innerW > 0 ? innerSum / innerW : rawDirectM[i];
    const broadFlex = outerW > 0 ? outerSum / outerW : localFlex;
    // Difference-of-Gaussians elastic plate flexure: deep central trough + peripheral forebulge uplift!
    const forebulgeLift = Math.max(0, localFlex - broadFlex) * 0.42;
    flexuralReboundM[i] = localFlex + forebulgeLift;
  }

  const samples: IsostaticSample[] = new Array(count);
  let maxAiryRootKm = 0;
  let maxMohoDepthKm = 0;
  let minReboundMeters = 0;
  let maxReboundMeters = 0;

  for (let i = 0; i < count; i++) {
    const s = profile.samples[i];
    const airyRootKm = computeAiryRootKm(s.elevation);
    const reboundMeters = flexuralReboundM[i];
    const glacialDepKm = reboundMeters < 0 ? -reboundMeters / 1000 : 0;
    const mohoDepthKm = computeMohoDepthKm(s.elevation, crusts[i], glacialDepKm);
    const { mohoPlotKm, baselineMohoPlotKm } = mapMohoToPlotKm(
      s.elevation,
      crusts[i],
      airyRootKm,
      reboundMeters
    );

    if (airyRootKm > maxAiryRootKm) maxAiryRootKm = airyRootKm;
    if (mohoDepthKm > maxMohoDepthKm) maxMohoDepthKm = mohoDepthKm;
    if (reboundMeters < minReboundMeters) minReboundMeters = reboundMeters;
    if (reboundMeters > maxReboundMeters) maxReboundMeters = reboundMeters;

    samples[i] = {
      x: s.x,
      z: s.z,
      elevationKm: s.elevation,
      airyRootKm,
      mohoDepthKm,
      glacialLoadKm: rawIce[i],
      reboundMeters,
      mohoPlotKm,
      baselineMohoPlotKm,
    };
  }

  return {
    seaLevelMeters,
    samples,
    maxAiryRootKm,
    maxMohoDepthKm,
    minReboundMeters,
    maxReboundMeters,
  };
}
