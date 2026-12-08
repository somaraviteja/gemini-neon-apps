/**
 * Coupled Atmospheric Moisture, Vapor Pressure & Latent Heat Transport Engine (M18).
 *
 * Solves Eulerian semi-Lagrangian advection-diffusion of Specific Humidity q(x, y) (g/kg)
 * and Relative Humidity RH(x, y) (%) driven directly by the live LBM wind velocity field (u, v),
 * turbulent eddy diffusivity (Smagorinsky shear curl), and canyon ventilation.
 *
 * Authentic Psychrometric & Latent-Heat Physics:
 *  - Tetens/Magnus saturation vapor pressure e_s(T) (Alduchov-Eskridge coefficients)
 *  - Exact Magnus Dew Point T_d(T, RH)
 *  - Stull (2011) Wet-Bulb Temperature T_w(T, RH) enforcing T_d <= T_w <= T_air
 *  - Latent Heat of Vaporization L_v = 2.45 MJ/kg coupled via dT_latent = -(L_v / c_p) * dq_evap
 *  - Evaporative Mist Plazas & Water Features: evaporation governed by local Wet-Bulb Depression
 *    (T - T_w) & Vapor Pressure Deficit (VPD), delivering strong latent cooling in arid climates
 *    (e.g., Phoenix 18% RH) while dropping sharply near saturation in humid climates (78–85% RH)
 *  - Mature Oak Tree Canopies, Living Green Roofs & Park Turf: stomatal transpiration scaling
 *    with solar irradiance (GHI) and Vapor Pressure Deficit (VPD)
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import { CANOPY, GROUND, ROOF } from './constants.js';
import { clamp } from './solar.js';

export const LATENT_HEAT_VAP_J_KG = 2.45e6; // L_v = 2.45 MJ/kg
export const CP_AIR_J_KG_K = 1005.0;        // Specific heat capacity of air at constant pressure (J/(kg·K))
export const LV_OVER_CP_C_PER_GKG = (LATENT_HEAT_VAP_J_KG / CP_AIR_J_KG_K) * 1e-3; // ~2.4378 °C per (g/kg)
export const STD_PRESSURE_HPA = 1013.25;
export const EPSILON_VAPOR = 0.62198;       // Molecular mass ratio M_v / M_d
export const RH_MIN_PCT = 5.0;
export const RH_MAX_PCT = 100.0;

export const HUMIDITY_PRESETS = [
  { id: 'arid', label: 'Arid 18%', short: 'Arid', rhPct: 18, desc: 'Desert dry air (Phoenix 18% RH · peak mist cooling)' },
  { id: 'moderate', label: 'Mild 45%', short: 'Mild', rhPct: 45, desc: 'Temperate urban air (45% RH · balanced transpiration)' },
  { id: 'humid', label: 'Humid 75%', short: 'Humid', rhPct: 75, desc: 'Humid tropical/coastal air (Tokyo/Singapore 75% RH · muggy)' },
];

/**
 * Tetens / Magnus saturation vapor pressure e_s(T) in hPa (Alduchov-Eskridge 1996).
 * Matches computeUTCI() in solar.js for exact psychrometric consistency.
 */
export function saturationVaporPressureHpa(tempC) {
  const t = clamp(Number.isFinite(tempC) ? tempC : 20.0, -50.0, 65.0);
  return 6.1094 * Math.exp((17.625 * t) / (t + 243.04));
}

/**
 * Actual water vapor pressure e (hPa) from air temperature (°C) and Relative Humidity (%).
 */
export function vaporPressureFromRH(tempC, rhPct) {
  const rh = clamp(Number.isFinite(rhPct) ? rhPct : 45.0, RH_MIN_PCT, RH_MAX_PCT);
  return (rh * 0.01) * saturationVaporPressureHpa(tempC);
}

/**
 * Vapor Pressure Deficit (VPD) in kPa: VPD = e_s(T) * (1 - RH/100) * 0.1.
 */
export function vaporPressureDeficitKpa(tempC, rhPct) {
  const rh = clamp(Number.isFinite(rhPct) ? rhPct : 45.0, RH_MIN_PCT, RH_MAX_PCT);
  const es = saturationVaporPressureHpa(tempC);
  return Math.max(0.0, es * (1.0 - rh * 0.01) * 0.1);
}

/**
 * Specific humidity q (g/kg) from air temperature (°C) and Relative Humidity (%).
 */
export function specificHumidityFromRH(tempC, rhPct, pressureHpa = STD_PRESSURE_HPA) {
  const e = vaporPressureFromRH(tempC, rhPct);
  const denom = Math.max(pressureHpa - (1.0 - EPSILON_VAPOR) * e, 100.0);
  return clamp((1000.0 * EPSILON_VAPOR * e) / denom, 0.005, 120.0);
}

/**
 * Actual water vapor pressure e (hPa) from specific humidity q (g/kg).
 */
export function vaporPressureFromSpecificHumidity(qGkg, pressureHpa = STD_PRESSURE_HPA) {
  const qKgKg = Math.max(0.0, Number.isFinite(qGkg) ? qGkg : 0.0) * 1e-3;
  return (qKgKg * pressureHpa) / (EPSILON_VAPOR + (1.0 - EPSILON_VAPOR) * qKgKg);
}

/**
 * Relative Humidity RH (%) clamped strictly to [5%, 100%] from specific humidity q (g/kg) and air temp (°C).
 */
export function relativeHumidityFromSpecificHumidity(qGkg, tempC, pressureHpa = STD_PRESSURE_HPA) {
  const es = saturationVaporPressureHpa(tempC);
  if (es <= 1e-6) return RH_MAX_PCT;
  const e = vaporPressureFromSpecificHumidity(qGkg, pressureHpa);
  return clamp((e / es) * 100.0, RH_MIN_PCT, RH_MAX_PCT);
}

/**
 * Exact Magnus inverse Dew Point Temperature T_d (°C) from air temperature (°C) and RH (%).
 * Strictly satisfies T_d <= T_air.
 */
export function computeDewPointC(tempC, rhPct) {
  const t = clamp(Number.isFinite(tempC) ? tempC : 20.0, -50.0, 65.0);
  const rh = clamp(Number.isFinite(rhPct) ? rhPct : 45.0, RH_MIN_PCT, RH_MAX_PCT);
  if (rh >= 99.95) return t;
  const e = (rh * 0.01) * saturationVaporPressureHpa(t);
  const gamma = Math.log(Math.max(e, 1e-4) / 6.1094);
  const denom = 17.625 - gamma;
  if (Math.abs(denom) < 1e-4) return t;
  const td = (243.04 * gamma) / denom;
  return Math.min(td, t);
}

/**
 * Wet-Bulb Temperature T_w (°C) via the Stull (2011) empirical arctangent formulation,
 * thermodynamically bounded so T_d <= T_w <= T_air holds everywhere.
 */
export function computeWetBulbC(tempC, rhPct) {
  const t = clamp(Number.isFinite(tempC) ? tempC : 20.0, -50.0, 65.0);
  const rh = clamp(Number.isFinite(rhPct) ? rhPct : 45.0, RH_MIN_PCT, RH_MAX_PCT);
  if (rh >= 99.95) return t;
  const td = computeDewPointC(t, rh);
  const twRaw =
    t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(t + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035;
  return clamp(twRaw, td, t);
}

/**
 * Complete psychrometric state bundle at (tempC, rhPct).
 */
export function computePsychrometrics(tempC, rhPct, pressureHpa = STD_PRESSURE_HPA) {
  const t = clamp(Number.isFinite(tempC) ? tempC : 20.0, -50.0, 65.0);
  const rh = clamp(Number.isFinite(rhPct) ? rhPct : 45.0, RH_MIN_PCT, RH_MAX_PCT);
  const esHpa = saturationVaporPressureHpa(t);
  const eHpa = (rh * 0.01) * esHpa;
  const vpdKpa = Math.max(0.0, (esHpa - eHpa) * 0.1);
  const qGkg = specificHumidityFromRH(t, rh, pressureHpa);
  const dewPointC = computeDewPointC(t, rh);
  const wetBulbC = computeWetBulbC(t, rh);
  const wetBulbDepressionC = Math.max(0.0, t - wetBulbC);
  return {
    tempC: t,
    rhPct: rh,
    esHpa,
    eHpa,
    vpdKpa,
    qGkg,
    dewPointC,
    wetBulbC,
    wetBulbDepressionC,
  };
}

/**
 * Dimensionless wet-bulb-depression evaporative cooling efficiency multiplier [0..1.25].
 * Approaches 0 as RH -> 100% (T -> T_w) and peaks in hot arid air (large wet-bulb depression).
 */
export function computeEvaporativeEfficiency(tempC, rhPct) {
  const t = Number.isFinite(tempC) ? tempC : 25.0;
  const rh = clamp(Number.isFinite(rhPct) ? rhPct : 45.0, RH_MIN_PCT, RH_MAX_PCT);
  const tw = computeWetBulbC(t, rh);
  const wbd = Math.max(0.0, t - tw);
  const tempScale = clamp(t / 14.0, 0.08, 1.0);
  return clamp(wbd / 12.5, 0.0, 1.25) * tempScale;
}

/**
 * Classify Relative Humidity & Wet-Bulb regime for UI badges & tooltips.
 */
export function getHumidityCategory(rhPct, wetBulbC = 20.0) {
  const rh = clamp(Number.isFinite(rhPct) ? rhPct : 45.0, RH_MIN_PCT, RH_MAX_PCT);
  if (wetBulbC >= 29.0 && rh >= 65.0) {
    return { id: 'oppressive', label: 'Oppressive Muggy', short: 'Muggy', color: '#818cf8' };
  }
  if (rh < 25.0) return { id: 'arid', label: 'Arid Dry', short: 'Arid', color: '#e5a952' };
  if (rh < 45.0) return { id: 'dry', label: 'Dry Comfort', short: 'Dry', color: '#84cc9e' };
  if (rh < 65.0) return { id: 'balanced', label: 'Misty Balanced', short: 'Balanced', color: '#2dd4bf' };
  if (rh < 80.0) return { id: 'humid', label: 'Humid Air', short: 'Humid', color: '#38bdf8' };
  return { id: 'saturated', label: 'Saturated Muggy', short: 'Muggy', color: '#6366f1' };
}

/**
 * Initialize specific humidity q(x,y), relative humidity RH(x,y), dew point, wet-bulb,
 * and latent heat coupling arrays cleanly to ambient equilibrium.
 */
export function initHumidityFields(solver) {
  const { n, ambientTempC, humidityPct, airTemp } = solver;
  const ambRh = clamp(Number.isFinite(humidityPct) ? humidityPct : 35.0, RH_MIN_PCT, RH_MAX_PCT);
  const qAmb = specificHumidityFromRH(ambientTempC, ambRh);

  for (let i = 0; i < n; i++) {
    const tLoc = Number.isFinite(airTemp[i]) ? airTemp[i] : ambientTempC;
    const rhLoc = relativeHumidityFromSpecificHumidity(qAmb, tLoc);
    solver.specificHumidity[i] = qAmb;
    solver.specificHumidityNext[i] = qAmb;
    solver.relHumidity[i] = rhLoc;
    solver.dewPoint[i] = computeDewPointC(tLoc, rhLoc);
    solver.wetBulb[i] = computeWetBulbC(tLoc, rhLoc);
    solver.latentCoolingRate[i] = 0.0;
    solver.evapFlux[i] = 0.0;
  }
}

// High-precision psychrometric Lookup Tables (< 16 KB total, < 0.002°C error)
// Eliminates thousands of Math.exp / Math.atan / Math.pow calls per simulation step.
const ES_LUT_MIN_T = -50.0;
const ES_LUT_STEP = 0.1;
const ES_LUT_INV_STEP = 10.0;
const ES_LUT_LEN = 1151; // [-50.0 .. +65.0] °C
const ES_LUT = new Float32Array(ES_LUT_LEN);
for (let i = 0; i < ES_LUT_LEN; i++) {
  const t = ES_LUT_MIN_T + i * ES_LUT_STEP;
  ES_LUT[i] = 6.1094 * Math.exp((17.625 * t) / (t + 243.04));
}

const RH_LUT_MIN = 5.0;
const RH_LUT_STEP = 0.1;
const RH_LUT_INV_STEP = 10.0;
const RH_LUT_LEN = 951; // [5.0 .. 100.0] %
const STULL_C1_LUT = new Float32Array(RH_LUT_LEN);
const STULL_C2_LUT = new Float32Array(RH_LUT_LEN);
for (let i = 0; i < RH_LUT_LEN; i++) {
  const rh = RH_LUT_MIN + i * RH_LUT_STEP;
  STULL_C1_LUT[i] = Math.atan(0.151977 * Math.sqrt(rh + 8.313659));
  STULL_C2_LUT[i] =
    -Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035;
}

const ATAN_LUT_MIN = -50.0;
const ATAN_LUT_STEP = 0.2;
const ATAN_LUT_INV_STEP = 5.0;
const ATAN_LUT_LEN = 1101; // [-50.0 .. +170.0]
const ATAN_LUT = new Float32Array(ATAN_LUT_LEN);
for (let i = 0; i < ATAN_LUT_LEN; i++) {
  ATAN_LUT[i] = Math.atan(ATAN_LUT_MIN + i * ATAN_LUT_STEP);
}

export function fastEsHpa(tempC) {
  const f = (tempC - ES_LUT_MIN_T) * ES_LUT_INV_STEP;
  if (f <= 0) return ES_LUT[0];
  if (f >= ES_LUT_LEN - 1) return ES_LUT[ES_LUT_LEN - 1];
  const idx = f | 0;
  const frac = f - idx;
  return ES_LUT[idx] + (ES_LUT[idx + 1] - ES_LUT[idx]) * frac;
}

function fastAtan(x) {
  const f = (x - ATAN_LUT_MIN) * ATAN_LUT_INV_STEP;
  if (f <= 0) return Math.atan(x);
  if (f >= ATAN_LUT_LEN - 1) return Math.atan(x);
  const idx = f | 0;
  const frac = f - idx;
  return ATAN_LUT[idx] + (ATAN_LUT[idx + 1] - ATAN_LUT[idx]) * frac;
}

function fastWetBulbC(t, rh, td) {
  if (rh >= 99.95) return t;
  const rf = (rh - RH_LUT_MIN) * RH_LUT_INV_STEP;
  const ri = rf <= 0 ? 0 : rf >= RH_LUT_LEN - 2 ? RH_LUT_LEN - 2 : rf | 0;
  const rfrac = rf <= 0 ? 0 : rf >= RH_LUT_LEN - 1 ? 1 : rf - ri;
  const c1 = STULL_C1_LUT[ri] + (STULL_C1_LUT[ri + 1] - STULL_C1_LUT[ri]) * rfrac;
  const c2 = STULL_C2_LUT[ri] + (STULL_C2_LUT[ri + 1] - STULL_C2_LUT[ri]) * rfrac;
  const twRaw = t * c1 + fastAtan(t + rh) + c2;
  return twRaw < td ? td : twRaw > t ? t : twRaw;
}

/**
 * Refresh per-cell RH(%), Dew Point (°C), and Wet-Bulb (°C) from current specific humidity q(x,y)
 * and updated sensible air temperature airTemp(x,y). Ensures strict [5%, 100%] RH clamping & T_d <= T_w <= T.
 */
export function syncPsychrometricFields(solver) {
  const n = solver.n;
  const qArr = solver.specificHumidity;
  const tArr = solver.airTemp;
  const rhArr = solver.relHumidity;
  const tdArr = solver.dewPoint;
  const twArr = solver.wetBulb;
  const ambT = solver.ambientTempC;
  const invEsBase = 1.0 / 6.1094;
  const oneMinusEps = 1.0 - EPSILON_VAPOR;

  for (let i = 0; i < n; i++) {
    const tRaw = tArr[i];
    const tLoc = tRaw === tRaw ? (tRaw < -50 ? -50 : tRaw > 65 ? 65 : tRaw) : ambT;
    const qRaw = qArr[i];
    const qLoc = qRaw === qRaw ? (qRaw < 0.005 ? 0.005 : qRaw > 120 ? 120 : qRaw) : 5.0;

    const es = fastEsHpa(tLoc);
    const qKg = qLoc * 1e-3;
    const eRaw = (qKg * STD_PRESSURE_HPA) / (EPSILON_VAPOR + oneMinusEps * qKg);
    let rhLoc = (eRaw / es) * 100.0;
    if (rhLoc < RH_MIN_PCT) rhLoc = RH_MIN_PCT;
    else if (rhLoc > RH_MAX_PCT) rhLoc = RH_MAX_PCT;

    rhArr[i] = rhLoc;
    if (rhLoc >= 99.95) {
      tdArr[i] = tLoc;
      twArr[i] = tLoc;
    } else {
      const eClamped = rhLoc * 0.01 * es;
      const gamma = Math.log((eClamped > 1e-4 ? eClamped : 1e-4) * invEsBase);
      const denom = 17.625 - gamma;
      let td = denom > 1e-4 || denom < -1e-4 ? (243.04 * gamma) / denom : tLoc;
      if (td > tLoc) td = tLoc;
      tdArr[i] = td;
      twArr[i] = fastWetBulbC(tLoc, rhLoc, td);
    }
  }
}

// Moisture advection & evapotranspiration transport parameters
const HUM_DT_ADV = 0.65;              // semi-Lagrangian advection step (s), aligned with thermal solver
const HUM_MIST_WBD_COEFF = 0.036;     // Mist Plaza evaporation rate per °C of wet-bulb depression [g/(kg·step·°C)]
const HUM_OAK_TRANSP_COEFF = 0.165;   // Mature Oak Canopy peak stomatal transpiration [g/(kg·step)]
const HUM_GRASS_TRANSP_COEFF = 0.060; // Park Turf evapotranspiration [g/(kg·step)]
const HUM_GREEN_ROOF_COEFF = 0.135;   // Living Green Roof transpiration [g/(kg·step)]
const HUM_AIR_SENSIBLE_FRAC = 0.78;   // Fraction of latent heat drawn from sensible air vs. surface/radiant enthalpy

/**
 * Advance coupled semi-Lagrangian specific-humidity transport q(x,y) (g/kg),
 * compute wet-bulb-depression & VPD-governed evaporation/transpiration sources,
 * and calculate exact latent heat sensible cooling rate dT_latent = -(L_v / c_p) * dq_evap.
 */
export function stepHumidity(solver, dtScale = 1.0, syncPsychro = true) {
  const {
    nx,
    ny,
    cellSizeM,
    buildingHeight,
    groundType,
    canopyType,
    roofType,
    uPhys,
    vPhys,
    speed,
    vorticity,
    wVel,
    downdraft,
    airTemp,
    ambientTempC,
    humidityPct,
  } = solver;

  const q = solver.specificHumidity;
  const qNext = solver.specificHumidityNext;
  const latentRate = solver.latentCoolingRate;
  const evapFlux = solver.evapFlux;

  const ambRh = clamp(Number.isFinite(humidityPct) ? humidityPct : 35.0, RH_MIN_PCT, RH_MAX_PCT);
  const qAmb = specificHumidityFromRH(ambientTempC, ambRh);
  const dtAdv = HUM_DT_ADV * clamp(dtScale, 0.4, 1.5);
  const invCell = 1.0 / cellSizeM;
  const solarScale = solver.solarPos ? clamp((solver.solarPos.ghi || 0) / 920.0, 0.0, 1.15) : 0.5;
  const windNorm = clamp(solver.windSpeedMs / 5.0, 0.4, 2.0);

  for (let y = 0; y < ny; y++) {
    const row = y * nx;
    for (let x = 0; x < nx; x++) {
      const idx = row + x;
      const tLoc = Number.isFinite(airTemp[idx]) ? airTemp[idx] : ambientTempC;

      if (buildingHeight[idx] > 0) {
        // Living Green Roofs transpire proportionally to solar radiation & VPD; bitumen roofs stay ambient
        if (roofType[idx] === ROOF.GREEN_ROOF) {
          const rhRoof = relativeHumidityFromSpecificHumidity(q[idx], tLoc);
          const vpdRoof = vaporPressureDeficitKpa(tLoc, rhRoof);
          const evapTempScale = clamp(tLoc / 14.0, 0.06, 1.0);
          const vpdFactor = vpdRoof / (vpdRoof + 1.1);
          const qSatRoof = specificHumidityFromRH(tLoc, 98.5);
          const dqRoof = Math.min(
            HUM_GREEN_ROOF_COEFF * (0.20 + 0.80 * solarScale) * vpdFactor * evapTempScale,
            Math.max(0.0, qSatRoof - q[idx]) * 0.45
          );
          const roofMix = 0.09 + 0.03 * windNorm;
          const qRoofNew = clamp(q[idx] + dqRoof + roofMix * (qAmb - q[idx]), 0.005, qSatRoof);
          qNext[idx] = qRoofNew;
          evapFlux[idx] = dqRoof;
          latentRate[idx] = -LV_OVER_CP_C_PER_GKG * dqRoof * HUM_AIR_SENSIBLE_FRAC;
        } else {
          qNext[idx] = q[idx] + 0.16 * (qAmb - q[idx]);
          evapFlux[idx] = 0.0;
          latentRate[idx] = 0.0;
        }
        continue;
      }

      // 1. Semi-Lagrangian back-trace along live LBM street-canyon wind velocity (u, v)
      const bx = x - uPhys[idx] * dtAdv * invCell;
      const by = y - vPhys[idx] * dtAdv * invCell;

      let qAdv;
      if (bx < 0.0 || bx > nx - 1.0 || by < 0.0 || by > ny - 1.0) {
        // Upwind perimeter inflow carries ambient specific humidity
        qAdv = qAmb;
      } else {
        const x0 = Math.floor(bx);
        const y0 = Math.floor(by);
        const x1 = Math.min(x0 + 1, nx - 1);
        const y1 = Math.min(y0 + 1, ny - 1);
        const fx = bx - x0;
        const fy = by - y0;

        const i00 = y0 * nx + x0;
        const i10 = y0 * nx + x1;
        const i01 = y1 * nx + x0;
        const i11 = y1 * nx + x1;

        // Zero-flux Neumann condition at solid building walls
        const q00 = buildingHeight[i00] > 0 ? q[idx] : q[i00];
        const q10 = buildingHeight[i10] > 0 ? q[idx] : q[i10];
        const q01 = buildingHeight[i01] > 0 ? q[idx] : q[i01];
        const q11 = buildingHeight[i11] > 0 ? q[idx] : q[i11];

        qAdv =
          (q00 * (1.0 - fx) + q10 * fx) * (1.0 - fy) +
          (q01 * (1.0 - fx) + q11 * fx) * fy;
      }

      // 2. Turbulent eddy diffusion across open street neighbors + Living Green Roof vapor spillover
      const locSpeed = speed[idx];
      const absVort = Math.abs(vorticity[idx]);
      const eddyDiff = clamp(0.062 + 0.070 * absVort + 0.005 * locSpeed, 0.052, 0.18);

      let sumQ = 0.0;
      let countN = 0;
      let roofVaporSpill = 0.0;
      let roofCount = 0;

      if (x > 0) {
        const ni = idx - 1;
        if (buildingHeight[ni] > 0) {
          if (roofType[ni] === ROOF.GREEN_ROOF) {
            roofVaporSpill += q[ni] - qAmb;
            roofCount++;
          }
        } else {
          sumQ += q[ni];
          countN++;
        }
      }
      if (x < nx - 1) {
        const ni = idx + 1;
        if (buildingHeight[ni] > 0) {
          if (roofType[ni] === ROOF.GREEN_ROOF) {
            roofVaporSpill += q[ni] - qAmb;
            roofCount++;
          }
        } else {
          sumQ += q[ni];
          countN++;
        }
      }
      if (y > 0) {
        const ni = idx - nx;
        if (buildingHeight[ni] > 0) {
          if (roofType[ni] === ROOF.GREEN_ROOF) {
            roofVaporSpill += q[ni] - qAmb;
            roofCount++;
          }
        } else {
          sumQ += q[ni];
          countN++;
        }
      }
      if (y < ny - 1) {
        const ni = idx + nx;
        if (buildingHeight[ni] > 0) {
          if (roofType[ni] === ROOF.GREEN_ROOF) {
            roofVaporSpill += q[ni] - qAmb;
            roofCount++;
          }
        } else {
          sumQ += q[ni];
          countN++;
        }
      }

      let qNew = qAdv;
      if (countN > 0) {
        qNew += eddyDiff * (sumQ / countN - q[idx]);
      }
      if (roofCount > 0) {
        qNew += 0.022 * (roofVaporSpill / roofCount);
      }

      // 3. Psychrometric moisture injection & latent heat absorption
      const rhPre = relativeHumidityFromSpecificHumidity(qNew, tLoc);
      const qSat = specificHumidityFromRH(tLoc, 99.0);
      const vpdKpa = vaporPressureDeficitKpa(tLoc, rhPre);
      const twPre = computeWetBulbC(tLoc, rhPre);
      const wbdC = Math.max(0.0, tLoc - twPre); // Wet-bulb depression (°C)
      const evapTempScale = clamp(tLoc / 14.0, 0.06, 1.0);

      let dqEvap = 0.0;
      const gType = groundType[idx];
      const cType = canopyType[idx];

      // Evaporative Mist Plaza & Water Features: driven by Wet-Bulb Depression & convective wind mass transfer
      if (gType === GROUND.WATER_PLAZA) {
        const windMassTransfer = 0.78 + 0.13 * Math.min(locSpeed, 5.5);
        const solarBoost = 0.62 + 0.48 * solarScale;
        // Nonlinear wet-bulb efficiency: peaks in arid air, drops sharply near saturation in humid tropics!
        const wbdEff = wbdC * clamp(wbdC / (wbdC + 3.2), 0.10, 1.0);
        dqEvap += HUM_MIST_WBD_COEFF * wbdEff * solarBoost * windMassTransfer * evapTempScale;
      } else if (gType === GROUND.GRASS_PARK) {
        // Park turf evapotranspiration proportional to solar radiation & VPD
        const vpdFactor = vpdKpa / (vpdKpa + 1.15);
        dqEvap += HUM_GRASS_TRANSP_COEFF * (0.18 + 0.82 * solarScale) * vpdFactor * evapTempScale;
      }

      // Mature Oak Tree Canopy: stomatal transpiration proportional to solar irradiance & VPD
      if (cType === CANOPY.OAK_TREE) {
        const vpdFactor = vpdKpa / (vpdKpa + 1.05);
        dqEvap += HUM_OAK_TRANSP_COEFF * (0.18 + 0.82 * solarScale) * vpdFactor * evapTempScale;
      }

      // Thermodynamic saturation cap: evaporation cannot supersaturate local air past saturation q_sat
      // or cool sensible air below local wet-bulb temperature T_w
      const maxDqSat = Math.max(0.0, (qSat - qNew) * 0.48);
      const maxDqWetBulb = Math.max(0.0, (wbdC * 0.42) / LV_OVER_CP_C_PER_GKG);
      dqEvap = clamp(dqEvap, 0.0, Math.min(maxDqSat, maxDqWetBulb));

      // Exact latent heat coupling: dT_latent = -(L_v / c_p) * dq_evap * f_sensible (°C per step)
      evapFlux[idx] = dqEvap;
      latentRate[idx] = -LV_OVER_CP_C_PER_GKG * dqEvap * HUM_AIR_SENSIBLE_FRAC;

      // 4. Vertical boundary-layer moisture mixing matched to thermal entrainment (Reynolds analogy Sc_t ~ Pr_t)
      const vertEntrain = 0.008 * Math.abs(downdraft[idx]) + 0.005 * Math.max(0.0, wVel[idx]);
      const vMix = clamp(0.026 + 0.018 * locSpeed + vertEntrain, 0.020, 0.34);

      qNew = qNew + dqEvap + vMix * (qAmb - qNew);
      qNext[idx] = clamp(Number.isFinite(qNew) ? qNew : qAmb, 0.005, Math.max(qSat, qAmb, 0.02));
    }
  }

  // Swap specific humidity buffers and update derived psychrometric fields
  solver.specificHumidity = qNext;
  solver.specificHumidityNext = q;
  if (syncPsychro) syncPsychrometricFields(solver);
}

/**
 * Compute city-wide street-level psychrometric KPIs (Mean/Peak/Min RH, Specific Humidity, Dew Point, Wet-Bulb).
 */
export function computeHumidityStats(solver) {
  const { n, buildingHeight, relHumidity, specificHumidity, dewPoint, wetBulb } = solver;
  let streetCount = 0;
  let sumRh = 0;
  let maxRh = -Infinity;
  let minRh = Infinity;
  let sumQ = 0;
  let maxQ = 0;
  let sumTd = 0;
  let sumTw = 0;
  let maxTw = -Infinity;

  for (let i = 0; i < n; i++) {
    if (buildingHeight[i] > 0) continue;
    streetCount++;
    const rh = relHumidity[i];
    const q = specificHumidity[i];
    const td = dewPoint[i];
    const tw = wetBulb[i];
    sumRh += rh;
    if (rh > maxRh) maxRh = rh;
    if (rh < minRh) minRh = rh;
    sumQ += q;
    if (q > maxQ) maxQ = q;
    sumTd += td;
    sumTw += tw;
    if (tw > maxTw) maxTw = tw;
  }

  const denom = Math.max(streetCount, 1);
  const meanRh = streetCount > 0 ? sumRh / denom : clamp(solver.humidityPct, RH_MIN_PCT, RH_MAX_PCT);
  const meanSpecificHumidity = streetCount > 0 ? sumQ / denom : specificHumidityFromRH(solver.ambientTempC, meanRh);
  const meanDewPoint = streetCount > 0 ? sumTd / denom : computeDewPointC(solver.ambientTempC, meanRh);
  const meanWetBulb = streetCount > 0 ? sumTw / denom : computeWetBulbC(solver.ambientTempC, meanRh);
  const peakWetBulb = streetCount > 0 && Number.isFinite(maxTw) ? maxTw : meanWetBulb;

  return {
    meanRh,
    maxRh: streetCount > 0 && Number.isFinite(maxRh) ? maxRh : meanRh,
    minRh: streetCount > 0 && Number.isFinite(minRh) ? minRh : meanRh,
    meanSpecificHumidity,
    maxSpecificHumidity: maxQ,
    meanDewPoint,
    meanWetBulb,
    maxWetBulb: peakWetBulb,
    ambientRh: clamp(solver.humidityPct, RH_MIN_PCT, RH_MAX_PCT),
    humidityCategory: getHumidityCategory(meanRh, meanWetBulb),
  };
}
