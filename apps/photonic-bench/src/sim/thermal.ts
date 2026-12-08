/**
 * Photonic Bench — Thermal & Environmental Optical Drift Simulator (M18)
 *
 * Models real Schott / crystal thermo-optic dispersion dn/dT (relative to air),
 * glass bulk thermal expansion alpha_g, and mechanical lens barrel CTE expansion
 * across -20°C .. +60°C for selectable cinema/aerospace barrel materials:
 *   - Aluminum 6061-T6 (23.0 ppm/K)
 *   - Titanium Ti-6Al-4V (8.6 ppm/K)
 *   - Invar 36 FeNi36 (1.2 ppm/K)
 */

import { GlassId, sellmeierIndex } from './glass';
import type { OpticalElement, OpticalSystem } from './optics';

export const NOMINAL_TEMPERATURE_C = 20;
export const MIN_TEMPERATURE_C = -20;
export const MAX_TEMPERATURE_C = 60;

export type BarrelMaterialId = 'aluminum' | 'titanium' | 'invar';

export interface BarrelMaterialSpec {
  id: BarrelMaterialId;
  name: string;
  shortName: string;
  /** Coefficient of thermal expansion in ppm/K (10^-6 K^-1) */
  ctePpmK: number;
  description: string;
}

export const BARREL_MATERIALS: Record<BarrelMaterialId, BarrelMaterialSpec> = {
  aluminum: {
    id: 'aluminum',
    name: 'Aluminum 6061 (23 ppm/K)',
    shortName: 'Al · 23 ppm/K',
    ctePpmK: 23.0,
    description: 'Standard lightweight cinema barrel; large thermal flange drift',
  },
  titanium: {
    id: 'titanium',
    name: 'Titanium Ti-6Al-4V (8.6 ppm/K)',
    shortName: 'Ti · 8.6 ppm/K',
    ctePpmK: 8.6,
    description: 'Aerospace / cine-prime barrel matching typical crown-flint glass thermal slope',
  },
  invar: {
    id: 'invar',
    name: 'Invar 36 (1.2 ppm/K)',
    shortName: 'Invar · 1.2 ppm/K',
    ctePpmK: 1.2,
    description: 'Ultra-low-expansion FeNi36 alloy for athermalized precision optics',
  },
};

export const BARREL_MATERIAL_LIST: BarrelMaterialId[] = ['aluminum', 'titanium', 'invar'];

export interface GlassThermalConstants {
  /** Thermo-optic coefficient dn_rel / dT at 587.56 nm in 10^-6 K^-1 (ppm/K) */
  dnDtPpmK: number;
  /** Weak quadratic thermo-optic curvature D1 in 10^-8 K^-2 */
  d2nDt2: number;
  /** UV spectral dispersion slope of dn/dT (dimensionless multiplier for (0.5876/lambda_um)^2 - 1) */
  spectralSlope: number;
  /** Bulk linear coefficient of thermal expansion alpha_g in ppm/K (10^-6 K^-1) */
  ctePpmK: number;
}

/**
 * Official Schott & crystal thermo-optic constants (relative to standard air at 20°C):
 * - N-BK7: dn_rel/dT = +3.0 ppm/K, CTE = 7.1 ppm/K
 * - N-SF11: dn_rel/dT = +11.8 ppm/K, CTE = 6.1 ppm/K (strong positive flint shift)
 * - N-LASF9: dn_rel/dT = +3.9 ppm/K, CTE = 7.6 ppm/K
 * - CaF2: dn_rel/dT = -10.6 ppm/K, CTE = 18.9 ppm/K (strong negative crystal shift!)
 * - Fused Silica: dn_rel/dT = +10.1 ppm/K, CTE = 0.55 ppm/K
 * - Diamond: dn_rel/dT = +10.0 ppm/K, CTE = 1.0 ppm/K
 */
export const GLASS_THERMAL_CATALOG: Record<GlassId, GlassThermalConstants> = {
  AIR: { dnDtPpmK: 0, d2nDt2: 0, spectralSlope: 0, ctePpmK: 0 },
  'N-BK7': { dnDtPpmK: 3.0, d2nDt2: 0.42, spectralSlope: 0.14, ctePpmK: 7.1 },
  'N-SF11': { dnDtPpmK: 11.8, d2nDt2: 1.35, spectralSlope: 0.24, ctePpmK: 6.1 },
  'N-LASF9': { dnDtPpmK: 3.9, d2nDt2: 0.85, spectralSlope: 0.2, ctePpmK: 7.6 },
  CaF2: { dnDtPpmK: -10.6, d2nDt2: -0.35, spectralSlope: 0.08, ctePpmK: 18.9 },
  FUSED_SILICA: { dnDtPpmK: 10.1, d2nDt2: 0.58, spectralSlope: 0.12, ctePpmK: 0.55 },
  DIAMOND: { dnDtPpmK: 10.0, d2nDt2: 0.45, spectralSlope: 0.15, ctePpmK: 1.0 },
};

export interface ThermalSettings {
  /** Ambient / optical bench temperature in °C (-20 .. +60, nominal 20°C) */
  temperatureC: number;
  /** Mechanical barrel housing material controlling air-gap & flange CTE expansion */
  barrelMaterial: BarrelMaterialId;
  /** Internal marker indicating geometry has already been thermally perturbed */
  _geometryApplied?: boolean;
}

export const DEFAULT_THERMAL_SETTINGS: ThermalSettings = {
  temperatureC: NOMINAL_TEMPERATURE_C,
  barrelMaterial: 'aluminum',
};

export interface ThermalDriftAnalysis {
  temperatureC: number;
  deltaTC: number;
  barrelMaterial: BarrelMaterialId;
  barrelCtePpmK: number;
  /** Nominal optical BFL at 20°C (mm) */
  nominalBflMm: number;
  /** Optical BFL at active temperature T (mm) */
  thermalBflMm: number;
  /** Optical back focal length shift: BFL(T) - BFL(20°C) in µm */
  deltaBflUm: number;
  /** Mechanical barrel rear-flange expansion relative to rear element in µm */
  barrelFlangeShiftUm: number;
  /** Net focus error at the sensor plane: deltaBflUm - barrelFlangeShiftUm in µm */
  netDefocusUm: number;
  /** Peak-to-valley net defocus drift across the full -20°C .. +60°C operating envelope (µm) */
  fullRangeDriftUm: number;
  /** Thermo-optic refractive index shift dn(587.56nm, T) for the primary element */
  primaryDn: number;
  /** Whether paraxial focal evaluation is valid (false for prism-only setups) */
  valid: boolean;
}

/**
 * Evaluates thermo-optic refractive index shift delta_n(lambda, T) relative to T0 = 20°C
 * using Schott polynomial dn/dT dispersion.
 */
export function thermalIndexDelta(
  glassId: GlassId,
  wavelengthNm: number,
  temperatureC: number
): number {
  if (glassId === 'AIR') return 0;
  const dT = temperatureC - NOMINAL_TEMPERATURE_C;
  if (Math.abs(dT) < 1e-6) return 0;

  const c = GLASS_THERMAL_CATALOG[glassId];
  const lamUm = Math.max(0.35, wavelengthNm * 1e-3);
  const dispFactor = 1 + c.spectralSlope * ((0.58756 / lamUm) ** 2 - 1);
  return (c.dnDtPpmK * 1e-6 * dispFactor) * dT + 0.5 * (c.d2nDt2 * 1e-8) * dT * dT;
}

/**
 * Computes temperature-adjusted refractive index n(lambda, T) = n_Sellmeier(lambda, 20°C) + dn(lambda, T).
 */
export function thermalRefractiveIndex(
  glassId: GlassId,
  wavelengthNm: number,
  temperatureC = NOMINAL_TEMPERATURE_C
): number {
  const safeWl = Number.isFinite(wavelengthNm) ? Math.min(2500, Math.max(250, wavelengthNm)) : 587.56;
  const n0 = sellmeierIndex(glassId, safeWl);
  if (glassId === 'AIR' || !Number.isFinite(temperatureC) || Math.abs(temperatureC - NOMINAL_TEMPERATURE_C) < 1e-6) {
    return n0;
  }
  const safeT = Math.min(250, Math.max(-150, temperatureC));
  const dn = thermalIndexDelta(glassId, safeWl, safeT);
  return Math.max(1.0001, Math.min(4.0, n0 + (Number.isFinite(dn) ? dn : 0)));
}

function scaleRadius(r: number, factor: number): number {
  if (!Number.isFinite(r) || Math.abs(r) > 1e5 || Math.abs(r) < 1e-6) return r;
  return r * factor;
}

/**
 * Applies physical thermo-mechanical expansion (glass CTE alpha_g for curvatures/thicknesses
 * and barrel CTE alpha_b for inter-element air gaps, aperture stop, and sensor flange distance)
 * returning a thermally perturbed OpticalSystem ready for exact ray tracing & paraxial ABCD.
 *
 * Returns the original `system` unchanged in O(1) when T == 20°C or already expanded.
 */
export function applyThermalGeometry(system: OpticalSystem): OpticalSystem {
  const th = system.thermal;
  if (!th || th._geometryApplied) return system;
  const safeT = Number.isFinite(th.temperatureC)
    ? Math.min(250, Math.max(-150, th.temperatureC))
    : NOMINAL_TEMPERATURE_C;
  const dT = safeT - NOMINAL_TEMPERATURE_C;
  if (Math.abs(dT) < 1e-6) return system;

  const barrelCte = (BARREL_MATERIALS[th.barrelMaterial]?.ctePpmK ?? 23.0) * 1e-6;
  const sBarrel = Math.max(0.5, 1 + barrelCte * dT);

  // Sort element indices by nominal axial position so air gaps expand cleanly front-to-back
  const indexed = system.elements.map((el, idx) => ({ el, idx }));
  indexed.sort((a, b) => a.el.z - b.el.z);

  const newElements: OpticalElement[] = new Array(system.elements.length);
  const anchorZ = indexed.length > 0 ? indexed[0].el.z : 0;

  let prevNomBackZ = anchorZ;
  let prevNewBackZ = anchorZ;

  for (let k = 0; k < indexed.length; k++) {
    const { el, idx } = indexed[k];
    const glassCte = GLASS_THERMAL_CATALOG[el.glass].ctePpmK * 1e-6;
    const sGlass = Math.max(0.5, 1 + glassCte * dT);

    let newZ: number;
    if (k === 0) {
      newZ = anchorZ;
    } else {
      const nomGap = el.z - prevNomBackZ;
      // Preserve cemented glass doublets (gap <= 0.08 mm) without introducing an artificial air gap
      const expandedGap = Math.abs(nomGap) <= 0.08 ? nomGap : nomGap * sBarrel;
      newZ = prevNewBackZ + expandedGap;
    }

    if (el.kind === 'lens') {
      const safeThick = Math.max(0.05, Number.isFinite(el.thickness) ? el.thickness : 0.05);
      const newThickness = Math.max(0.05, safeThick * sGlass);
      const invS3 = 1 / (sGlass * sGlass * sGlass);
      const invS5 = invS3 / (sGlass * sGlass);
      newElements[idx] = {
        ...el,
        z: newZ,
        thickness: newThickness,
        apertureRadius: Math.max(0.5, el.apertureRadius * sGlass),
        front: {
          ...el.front,
          radiusY: scaleRadius(el.front.radiusY, sGlass),
          radiusX:
            el.front.radiusX !== undefined ? scaleRadius(el.front.radiusX, sGlass) : undefined,
          a4: el.front.a4 !== undefined ? el.front.a4 * invS3 : undefined,
          a6: el.front.a6 !== undefined ? el.front.a6 * invS5 : undefined,
        },
        back: {
          ...el.back,
          radiusY: scaleRadius(el.back.radiusY, sGlass),
          radiusX:
            el.back.radiusX !== undefined ? scaleRadius(el.back.radiusX, sGlass) : undefined,
          a4: el.back.a4 !== undefined ? el.back.a4 * invS3 : undefined,
          a6: el.back.a6 !== undefined ? el.back.a6 * invS5 : undefined,
        },
      };
      prevNomBackZ = el.z + safeThick;
      prevNewBackZ = newZ + newThickness;
    } else if (el.kind === 'grin') {
      const safeLen = Math.max(0.05, Number.isFinite(el.length) ? el.length : 0.05);
      const newLength = Math.max(0.05, safeLen * sGlass);
      newElements[idx] = {
        ...el,
        z: newZ,
        length: newLength,
        apertureRadius: Math.max(0.5, el.apertureRadius * sGlass),
        // Radial expansion stretches r -> s_g * r, reducing gradient constant g -> g / s_g
        gradientG: el.gradientG / sGlass,
      };
      prevNomBackZ = el.z + safeLen;
      prevNewBackZ = newZ + newLength;
    } else if (el.kind === 'doe') {
      const safeThick = Math.max(0.05, Number.isFinite(el.thickness) ? el.thickness : 0.05);
      const newThickness = Math.max(0.05, safeThick * sGlass);
      // Diffractive zone radii expand as r -> s_g * r, so f0 = r_1^2 / (2*lambda0) scales as s_g^2!
      newElements[idx] = {
        ...el,
        z: newZ,
        thickness: newThickness,
        apertureRadius: Math.max(0.5, el.apertureRadius * sGlass),
        designFocalLengthMm: el.designFocalLengthMm * sGlass * sGlass,
      };
      prevNomBackZ = el.z + safeThick;
      prevNewBackZ = newZ + newThickness;
    } else {
      // Prism
      const safeRad = Math.max(0.5, Number.isFinite(el.radius) ? el.radius : 10);
      newElements[idx] = {
        ...el,
        z: anchorZ + (el.z - anchorZ) * sBarrel,
        radius: Math.max(0.5, safeRad * sGlass),
      };
      prevNomBackZ = el.z + safeRad * 0.5;
      prevNewBackZ = (newElements[idx] as typeof el).z + safeRad * 0.5 * sGlass;
    }
  }

  // Expand rear barrel flange from last element back vertex to sensor plane
  const nomRearFlange = system.sensorZ - prevNomBackZ;
  const newSensorZ = prevNewBackZ + nomRearFlange * sBarrel;

  // Expand iris stop axial position and clear diameter with barrel CTE
  const newAperture = {
    ...system.aperture,
    z: anchorZ + (system.aperture.z - anchorZ) * sBarrel,
    radius: system.aperture.radius * sBarrel,
    outerRadius: system.aperture.outerRadius * sBarrel,
  };

  return {
    ...system,
    elements: newElements,
    aperture: newAperture,
    sensorZ: newSensorZ,
    thermal: {
      ...th,
      _geometryApplied: true,
    },
  };
}

/**
 * Evaluates full thermal focal drift (optical delta-BFL, barrel flange shift,
 * net defocus at sensor, and full -20°C..+60°C operating range drift) for any OpticalSystem.
 */
export function computeThermalDrift(
  system: OpticalSystem,
  evalParaxial: (sys: OpticalSystem, wavelengthNm: number) => { bfl: number; focalPlaneZ: number; valid: boolean }
): ThermalDriftAnalysis {
  const th: ThermalSettings = system.thermal
    ? { temperatureC: system.thermal.temperatureC, barrelMaterial: system.thermal.barrelMaterial }
    : { ...DEFAULT_THERMAL_SETTINGS };

  const barrelSpec = BARREL_MATERIALS[th.barrelMaterial] ?? BARREL_MATERIALS.aluminum;
  const dT = th.temperatureC - NOMINAL_TEMPERATURE_C;

  // Evaluate nominal reference at 20°C
  const sysNom: OpticalSystem = {
    ...system,
    thermal: { temperatureC: NOMINAL_TEMPERATURE_C, barrelMaterial: th.barrelMaterial },
  };
  const nomParax = evalParaxial(sysNom, 587.56);

  const primaryGlass: GlassId = system.elements[0]?.glass ?? 'N-BK7';
  const primaryDn = thermalIndexDelta(primaryGlass, 587.56, th.temperatureC);

  if (!nomParax.valid) {
    return {
      temperatureC: th.temperatureC,
      deltaTC: dT,
      barrelMaterial: th.barrelMaterial,
      barrelCtePpmK: barrelSpec.ctePpmK,
      nominalBflMm: 0,
      thermalBflMm: 0,
      deltaBflUm: 0,
      barrelFlangeShiftUm: 0,
      netDefocusUm: 0,
      fullRangeDriftUm: 0,
      primaryDn,
      valid: false,
    };
  }

  const evalAtTemp = (tempC: number): { bflMm: number; deltaBflUm: number; flangeShiftUm: number; netDefocusUm: number } => {
    const sysT: OpticalSystem = {
      ...system,
      thermal: { temperatureC: tempC, barrelMaterial: th.barrelMaterial },
    };
    const expanded = applyThermalGeometry(sysT);
    const paraxT = evalParaxial(expanded, 587.56);

    // Distance from last axial element to sensor plane at nominal vs T
    const lastNomZ = nomParax.focalPlaneZ - nomParax.bfl;
    const lastExpandedZ = paraxT.focalPlaneZ - paraxT.bfl;
    const nomFlange = system.sensorZ - lastNomZ;
    const expandedFlange = expanded.sensorZ - lastExpandedZ;

    const deltaBflUm = (paraxT.bfl - nomParax.bfl) * 1000;
    const flangeShiftUm = (expandedFlange - nomFlange) * 1000;
    const netDefocusUm = deltaBflUm - flangeShiftUm;
    return { bflMm: paraxT.bfl, deltaBflUm, flangeShiftUm, netDefocusUm };
  };

  const cur = evalAtTemp(th.temperatureC);
  const cold = evalAtTemp(MIN_TEMPERATURE_C);
  const hot = evalAtTemp(MAX_TEMPERATURE_C);
  const fullRangeDriftUm = Math.abs(hot.netDefocusUm - cold.netDefocusUm);

  return {
    temperatureC: th.temperatureC,
    deltaTC: dT,
    barrelMaterial: th.barrelMaterial,
    barrelCtePpmK: barrelSpec.ctePpmK,
    nominalBflMm: nomParax.bfl,
    thermalBflMm: cur.bflMm,
    deltaBflUm: cur.deltaBflUm,
    barrelFlangeShiftUm: cur.flangeShiftUm,
    netDefocusUm: cur.netDefocusUm,
    fullRangeDriftUm,
    primaryDn,
    valid: true,
  };
}
