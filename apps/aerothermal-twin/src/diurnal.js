/**
 * Real-Time 24-Hour Diurnal Thermal Profile & Hourly Stress Analytics Engine (M13).
 *
 * Sweeps all 24 hourly solar positions (00:00–23:00) across both the active treated
 * city and the untouched baseline city without mutating live solver fields, producing:
 *   - 24-hour Mean & Peak UTCI curves (Baseline vs. Treated)
 *   - 24-hour Thermal Stress Category stacked fractions (6 UTCI bands summing to 1.0)
 *   - Urban-planning diurnal KPIs: Peak Stress Hours (>38°C), Comfortable Walkable
 *     Hours (9–26°C), Daily Cooling Degree-Hours Saved (°C·h), Cold Stress Hours,
 *     and Peak Hour Timestamp.
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import { CANOPY, CANOPY_PROPS, GROUND, GROUND_PROPS, ROOF, ROOF_PROPS } from './constants.js';
import {
  clamp,
  computeCellEnergyAndUTCI,
  computeDiurnalAmbientTemp,
  computeSkyViewFactor,
  computeSolarPosition,
  formatSolarHour,
} from './solar.js';

export const DIURNAL_PEAK_STRESS_C = 38.0;
export const DIURNAL_COMFORT_MIN_C = 9.0;
export const DIURNAL_COMFORT_MAX_C = 26.0;

export const DIURNAL_STRESS_BANDS = [
  { key: 'extremeCold',  label: 'Extreme Cold',  short: 'Ext Cold', minC: -Infinity, maxC: -13, color: '#818cf8' },
  { key: 'cold',         label: 'Cold',          short: 'Cold',     minC: -13,       maxC: 9,   color: '#38bdf8' },
  { key: 'comfortable',  label: 'Comfortable',   short: 'Comfort',  minC: 9,         maxC: 26,  color: '#10b981' },
  { key: 'moderateHeat', label: 'Moderate Heat', short: 'Mod Heat', minC: 26,        maxC: 32,  color: '#eab308' },
  { key: 'strongHeat',   label: 'Strong Heat',   short: 'Strong',   minC: 32,        maxC: 38,  color: '#f97316' },
  { key: 'extremeHeat',  label: 'Extreme Heat',  short: 'Ext Heat', minC: 38,        maxC: Infinity, color: '#f43f5e' },
];

/**
 * Map a scalar UTCI (°C) value into one of the 6 diurnal histogram band indices (0..5).
 */
export function classifyDiurnalStressBandIndex(utciC) {
  if (utciC < -13.0) return 0; // extremeCold
  if (utciC < 9.0) return 1;   // cold
  if (utciC < 26.0) return 2;  // comfortable
  if (utciC < 32.0) return 3;  // moderateHeat
  if (utciC < 38.0) return 4;  // strongHeat
  return 5;                    // extremeHeat (>= 38°C)
}

/**
 * Fast equality check between two solver geometries (and wind speed fields)
 * to avoid redundant 24h sweeps when baseline and sculpted cities are untouched.
 */
function geometriesAreIdentical(a, b) {
  if (!a || !b || a.n !== b.n) return false;
  if (a === b) return true;
  const n = a.n;
  for (let i = 0; i < n; i++) {
    if (
      a.buildingHeight[i] !== b.buildingHeight[i] ||
      a.groundType[i] !== b.groundType[i] ||
      a.canopyType[i] !== b.canopyType[i] ||
      a.roofType[i] !== b.roofType[i]
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Fast street-only 3D cast shadow ray-marcher matching solar.js physics
 * without wasting rays on solid building rooftops that do not enter street UTCI.
 */
function computeStreetShadowsFast(bh, canopyType, nx, ny, solarPos, cellSizeM, streetIndices, maxH, outShadow) {
  if (solarPos.elevationDeg <= 0.5) {
    outShadow.fill(1.0);
    return;
  }

  const horizLen = Math.hypot(solarPos.sunX, solarPos.sunY);
  const stepDirX = horizLen > 1e-5 ? solarPos.sunX / horizLen : 0;
  const stepDirY = horizLen > 1e-5 ? solarPos.sunY / horizLen : 0;
  const tanEl = Math.tan(Math.max(solarPos.elevationRad, 0.03));
  const maxSteps = Math.min(64, Math.ceil(maxH / (cellSizeM * tanEl)) + 2);
  const stepInc = 0.9;
  const oakShade = CANOPY_PROPS[CANOPY.OAK_TREE].shadeFraction;
  const sailShade = CANOPY_PROPS[CANOPY.SHADE_SAIL].shadeFraction;
  const oakH = CANOPY_PROPS[CANOPY.OAK_TREE].heightM;
  const sailH = CANOPY_PROPS[CANOPY.SHADE_SAIL].heightM;
  const stepZ = cellSizeM * tanEl;
  const hasHoriz = horizLen > 1e-4;

  for (let si = 0; si < streetIndices.length; si++) {
    const idx = streetIndices[si];
    const x = idx % nx;
    const y = (idx - x) / nx;

    let sh = 0.0;
    const c = canopyType[idx];
    if (c === CANOPY.OAK_TREE) sh = oakShade;
    else if (c === CANOPY.SHADE_SAIL) sh = sailShade;

    if (sh < 0.99 && hasHoriz) {
      for (let s = stepInc; s <= maxSteps; s += stepInc) {
        const sx = Math.round(x + stepDirX * s);
        const sy = Math.round(y + stepDirY * s);
        if (sx < 0 || sx >= nx || sy < 0 || sy >= ny) break;
        if (sx === x && sy === y) continue;

        const rayZ = s * stepZ;
        const sIdx = sy * nx + sx;
        const bH = bh[sIdx];

        if (bH > rayZ) {
          const penumbra = clamp((bH - rayZ) / 1.4, 0.35, 1.0);
          if (penumbra > sh) sh = penumbra;
          if (sh >= 0.99) break;
        } else if (bH <= 0) {
          const sc = canopyType[sIdx];
          if (sc !== CANOPY.NONE) {
            const cH = sc === CANOPY.OAK_TREE ? oakH : sailH;
            if (cH > rayZ && rayZ > 2.0) {
              const cShade = (sc === CANOPY.OAK_TREE ? oakShade : sailShade) * 0.85;
              if (cShade > sh) sh = cShade;
            }
          }
        }
      }
    }

    outShadow[idx] = sh > 1.0 ? 1.0 : sh < 0.0 ? 0.0 : sh;
  }
}

/**
 * Sweep all 24 hourly solar positions (00:00..23:00) for a single city solver
 * without mutating any live state on the solver.
 */
export function computeCityDiurnalSeries(solver, envOverrides = {}) {
  const nx = solver.nx;
  const ny = solver.ny;
  const n = solver.n;
  const cellSizeM = solver.cellSizeM;
  const bh = solver.buildingHeight;
  const groundType = solver.groundType;
  const canopyType = solver.canopyType;
  const roofType = solver.roofType;
  const speed = solver.speed;

  const latitude = envOverrides.latitude ?? solver.latitude;
  const dayOfYear = envOverrides.dayOfYear ?? solver.dayOfYear;
  const peakAmbientC = envOverrides.peakAmbientC ?? solver.peakAmbientC;
  const diurnalRangeC = envOverrides.diurnalRangeC ?? solver.diurnalRangeC;
  const humidityPct = envOverrides.humidityPct ?? solver.humidityPct;
  const windSpeedMs = envOverrides.windSpeedMs ?? solver.windSpeedMs;
  const thermalStorageC = envOverrides.thermalStorageC ?? solver.thermalStorageC ?? 0.0;
  const skyCoolingMul = envOverrides.skyCoolingMul ?? solver.skyCoolingMul ?? 1.0;

  // Use existing SVF unless geometry was dirtied since the last update
  const svfBuf = solver._geometryDirty
    ? computeSkyViewFactor(bh, canopyType, nx, ny, cellSizeM, new Float32Array(n))
    : solver.svf;

  // Precompute street-cell indices, max building height, and adjacent rooftop plume spillover
  const streetIndices = [];
  const adjRoofHeat = new Float32Array(n);
  const adjRoofHas = new Uint8Array(n);
  let maxH = 12;

  for (let y = 0; y < ny; y++) {
    const row = y * nx;
    for (let x = 0; x < nx; x++) {
      const idx = row + x;
      if (bh[idx] > 0) {
        if (bh[idx] > maxH) maxH = bh[idx];
        continue;
      }
      streetIndices.push(idx);

      let rSum = 0;
      let rCnt = 0;
      if (x > 0 && bh[idx - 1] > 0) {
        rSum += (ROOF_PROPS[roofType[idx - 1]] || ROOF_PROPS[ROOF.STANDARD]).plumeHeatC;
        rCnt++;
      }
      if (x < nx - 1 && bh[idx + 1] > 0) {
        rSum += (ROOF_PROPS[roofType[idx + 1]] || ROOF_PROPS[ROOF.STANDARD]).plumeHeatC;
        rCnt++;
      }
      if (y > 0 && bh[idx - nx] > 0) {
        rSum += (ROOF_PROPS[roofType[idx - nx]] || ROOF_PROPS[ROOF.STANDARD]).plumeHeatC;
        rCnt++;
      }
      if (y < ny - 1 && bh[idx + nx] > 0) {
        rSum += (ROOF_PROPS[roofType[idx + nx]] || ROOF_PROPS[ROOF.STANDARD]).plumeHeatC;
        rCnt++;
      }
      if (rCnt > 0) {
        adjRoofHeat[idx] = rSum / rCnt;
        adjRoofHas[idx] = 1;
      }
    }
  }

  const shadowBuf = new Float32Array(n);
  const airBuf = new Float32Array(n);
  const airDiffBuf = new Float32Array(n);
  const streetCount = streetIndices.length;
  const maxAirExcess = thermalStorageC > 0 ? 6.4 : 5.8;
  const roofWindDenom = 1.0 + 0.08 * windSpeedMs;

  const hours = new Array(24);
  const bandCounts = new Int32Array(6);

  // Reusable parameter object to avoid 60k+ heap allocations per 24h sweep
  const cellParams = {
    airTempC: 25,
    windSpeedMs: 1,
    humidityPct,
    solarPos: null,
    shadow: 0,
    svf: 1,
    groundType: 0,
    canopyType: 0,
    buildingHeightM: 0,
    roofType: 0,
    thermalStorageC,
    skyCoolingMul,
  };

  let peakStressHours = 0;
  let peakHotspotStressHours = 0;
  let extremeHeatCellHours = 0;
  let strongOrExtremeHeatCellHours = 0;
  let coldStressHours = 0;
  let coldStressCellHours = 0;
  let extremeColdCellHours = 0;
  let comfortableHours = 0;
  let comfortableWalkableHours = 0;

  let peakHour = 14;
  let peakMeanUtci = -Infinity;
  let peakMaxUtci = -Infinity;
  let coldestHour = 4;
  let minMeanUtci = Infinity;
  let minColdUtci = Infinity;
  let sumDailyMeanUtci = 0;

  for (let h = 0; h < 24; h++) {
    const solarPos = computeSolarPosition({ latitude, dayOfYear, solarHour: h });
    const ambientTempC = computeDiurnalAmbientTemp(peakAmbientC, h, diurnalRangeC, thermalStorageC);
    computeStreetShadowsFast(bh, canopyType, nx, ny, solarPos, cellSizeM, streetIndices, maxH, shadowBuf);

    const solarScale = clamp(solarPos.ghi / 920.0, 0, 1.15);
    const evapTempScale = clamp(ambientTempC / 14.0, 0.08, 1.0);
    const evapStrength = (0.45 + 0.75 * solarScale) * evapTempScale;
    const roofSolarFactor = (0.25 + 0.85 * solarScale) / roofWindDenom;
    const skyCoolHumFactor = 55.0 * (1.0 - 0.35 * (humidityPct / 100)) * skyCoolingMul;
    const maxDTsurf = thermalStorageC > 0 ? 24.5 + Math.min(thermalStorageC * 0.35, 2.5) : 24.5;

    // Pass 1: Quasi-steady local canyon air temperature equilibrium per walkable street cell
    for (let si = 0; si < streetCount; si++) {
      const idx = streetIndices[si];
      const gType = groundType[idx];
      const cType = canopyType[idx];
      const gProps = GROUND_PROPS[gType] || GROUND_PROPS[GROUND.ASPHALT];
      const cProps = CANOPY_PROPS[cType] || CANOPY_PROPS[CANOPY.NONE];
      const localWind = speed[idx] > 0.25 ? speed[idx] : 0.25;
      const svf = svfBuf[idx];
      const sh = shadowBuf[idx];

      // Surface excess estimate matching solar.js surface energy balance
      const evapW = (gProps.evapCoolW + cProps.evapCoolW * 0.65) * evapTempScale;
      const totalIncident = solarPos.directHorizontal * (1.0 - sh) + solarPos.dhi * svf;
      const absorbedSw = (1.0 - gProps.albedo) * totalIncident;
      const storedFluxW = thermalStorageC > 0
        ? thermalStorageC * (12.0 + gProps.thermalMass * 14.0) * gProps.heatFactor
        : 0.0;
      const hConv = 6.2 + 4.2 * Math.pow(localWind, 0.78);
      const hGround = 9.0 + gProps.thermalMass * 5.0;
      const skyCoolingW = skyCoolHumFactor * svf;

      let dTsurf0 = (absorbedSw + storedFluxW - evapW - skyCoolingW) / (hConv + 6.2 + hGround);
      if (gType === GROUND.WATER_PLAZA) {
        dTsurf0 = ambientTempC < 4.0
          ? clamp(dTsurf0 * 0.25 + (2.0 - ambientTempC) * 0.15, -3.5, 3.5)
          : clamp(dTsurf0 * 0.32 - 3.6, -8.5, 1.5);
      } else {
        dTsurf0 = clamp(dTsurf0, -6.5, maxDTsurf);
      }

      const canyonTrap = 1.0 + 0.35 * (1.0 - svf);
      const sensibleGain = 0.014 * dTsurf0 * canyonTrap;
      const latentSink = -(gProps.airSinkC + cProps.airSinkC) * 0.056 * evapStrength;
      const heatDomeCarry = thermalStorageC > 0
        ? thermalStorageC * 0.008 * (1.0 - 0.35 * svf)
        : 0.0;
      const spillDelta = adjRoofHas[idx] ? 0.015 * adjRoofHeat[idx] * roofSolarFactor : 0.0;
      const vMix = 0.022 + 0.024 * localWind;

      const dAir = clamp(
        (sensibleGain + latentSink + heatDomeCarry + spillDelta) / (vMix + 0.014 * canyonTrap),
        -7.5,
        maxAirExcess
      );
      airBuf[idx] = ambientTempC + dAir;
    }

    // Pass 2: Light spatial diffusion across open street neighbors so mist/oak cooling plumes spread smoothly
    for (let si = 0; si < streetCount; si++) {
      const idx = streetIndices[si];
      const x = idx % nx;
      const y = (idx - x) / nx;
      let sumN = 0;
      let cntN = 0;
      if (x > 0 && bh[idx - 1] <= 0) { sumN += airBuf[idx - 1]; cntN++; }
      if (x < nx - 1 && bh[idx + 1] <= 0) { sumN += airBuf[idx + 1]; cntN++; }
      if (y > 0 && bh[idx - nx] <= 0) { sumN += airBuf[idx - nx]; cntN++; }
      if (y < ny - 1 && bh[idx + nx] <= 0) { sumN += airBuf[idx + nx]; cntN++; }
      airDiffBuf[idx] = cntN > 0 ? airBuf[idx] * 0.72 + (sumN / cntN) * 0.28 : airBuf[idx];
    }

    // Pass 3: Full surface energy balance, pedestrian MRT, Bröde-Fiala UTCI, and 6-band stress histogram
    bandCounts.fill(0);
    let sumUtci = 0;
    let maxUtci = -Infinity;
    let minUtci = Infinity;
    let sumAir = 0;
    let sumMrt = 0;
    let shadedCount = 0;

    cellParams.solarPos = solarPos;

    for (let si = 0; si < streetCount; si++) {
      const idx = streetIndices[si];
      const localWind = speed[idx] > 0.25 ? speed[idx] : 0.25;
      const localAir = airDiffBuf[idx];
      const sh = shadowBuf[idx];

      cellParams.airTempC = localAir;
      cellParams.windSpeedMs = localWind;
      cellParams.shadow = sh;
      cellParams.svf = svfBuf[idx];
      cellParams.groundType = groundType[idx];
      cellParams.canopyType = canopyType[idx];
      cellParams.roofType = roofType[idx];

      const res = computeCellEnergyAndUTCI(cellParams);

      const u = res.utciC;
      sumUtci += u;
      if (u > maxUtci) maxUtci = u;
      if (u < minUtci) minUtci = u;
      sumAir += localAir;
      sumMrt += res.mrtC;
      if (sh > 0.5) shadedCount++;

      bandCounts[classifyDiurnalStressBandIndex(u)]++;
    }

    let meanUtci;
    let peakUtci;
    let hourMinUtci;
    let meanAirTemp;
    let meanMrt;
    let shadedPct;
    let bands;

    if (streetCount > 0) {
      const inv = 1.0 / streetCount;
      meanUtci = sumUtci * inv;
      peakUtci = maxUtci;
      hourMinUtci = minUtci;
      meanAirTemp = sumAir * inv;
      meanMrt = sumMrt * inv;
      shadedPct = (shadedCount * inv) * 100.0;
      bands = {
        extremeCold: bandCounts[0] * inv,
        cold: bandCounts[1] * inv,
        comfortable: bandCounts[2] * inv,
        moderateHeat: bandCounts[3] * inv,
        strongHeat: bandCounts[4] * inv,
        extremeHeat: bandCounts[5] * inv,
      };
    } else {
      meanUtci = ambientTempC;
      peakUtci = ambientTempC;
      hourMinUtci = ambientTempC;
      meanAirTemp = ambientTempC;
      meanMrt = ambientTempC;
      shadedPct = solarPos.isDay ? 0 : 100;
      const bIdx = classifyDiurnalStressBandIndex(ambientTempC);
      bands = {
        extremeCold: bIdx === 0 ? 1 : 0,
        cold: bIdx === 1 ? 1 : 0,
        comfortable: bIdx === 2 ? 1 : 0,
        moderateHeat: bIdx === 3 ? 1 : 0,
        strongHeat: bIdx === 4 ? 1 : 0,
        extremeHeat: bIdx === 5 ? 1 : 0,
      };
    }

    hours[h] = {
      hour: h,
      label: formatSolarHour(h),
      ambientTempC,
      solarElevationDeg: solarPos.elevationDeg,
      ghi: solarPos.ghi,
      isDay: solarPos.isDay,
      meanUtci,
      peakUtci,
      minUtci: hourMinUtci,
      meanAirTemp,
      meanMrt,
      shadedPct,
      bands,
    };

    if (meanUtci > DIURNAL_PEAK_STRESS_C) peakStressHours++;
    if (peakUtci > DIURNAL_PEAK_STRESS_C) peakHotspotStressHours++;
    extremeHeatCellHours += bands.extremeHeat;
    strongOrExtremeHeatCellHours += bands.strongHeat + bands.extremeHeat;

    if (meanUtci < DIURNAL_COMFORT_MIN_C) coldStressHours++;
    coldStressCellHours += bands.cold + bands.extremeCold;
    extremeColdCellHours += bands.extremeCold;

    if (meanUtci >= DIURNAL_COMFORT_MIN_C && meanUtci < DIURNAL_COMFORT_MAX_C) comfortableHours++;
    comfortableWalkableHours += bands.comfortable;

    if (meanUtci > peakMeanUtci) {
      peakMeanUtci = meanUtci;
      peakHour = h;
    }
    if (peakUtci > peakMaxUtci) peakMaxUtci = peakUtci;
    if (meanUtci < minMeanUtci) {
      minMeanUtci = meanUtci;
      coldestHour = h;
    }
    if (hourMinUtci < minColdUtci) minColdUtci = hourMinUtci;
    sumDailyMeanUtci += meanUtci;
  }

  return {
    hours,
    kpis: {
      peakStressHours,
      peakHotspotStressHours,
      extremeHeatCellHours,
      strongOrExtremeHeatCellHours,
      coldStressHours,
      coldStressCellHours,
      extremeColdCellHours,
      comfortableHours,
      comfortableWalkableHours,
      peakHour,
      peakHourLabel: formatSolarHour(peakHour),
      peakMeanUtci,
      peakMaxUtci,
      coldestHour,
      coldestHourLabel: formatSolarHour(coldestHour),
      minMeanUtci,
      minColdUtci,
      dailyMeanUtci: sumDailyMeanUtci / 24.0,
    },
  };
}

/**
 * Compute comparative 24-hour diurnal thermal profile across Treated vs. Baseline city.
 * Returns both 24-hour hourly arrays, stress-band fractions, and urban-planning KPIs.
 */
export function computeDiurnalProfile(solver, baselineSolver = null, options = {}) {
  const envOverrides = options.envOverrides || {};
  const treated = computeCityDiurnalSeries(solver, envOverrides);

  const hasSeparateBaseline = Boolean(baselineSolver) && !geometriesAreIdentical(solver, baselineSolver);
  const baseline = hasSeparateBaseline
    ? (options.baselineSeries || computeCityDiurnalSeries(baselineSolver, envOverrides))
    : treated;

  let coolingDegreeHoursSaved = 0;
  let positiveCoolingDegreeHours = 0;
  let peakCoolingDegreeHoursSaved = 0;
  let maxHourlyCoolingC = 0;

  for (let h = 0; h < 24; h++) {
    const dMean = baseline.hours[h].meanUtci - treated.hours[h].meanUtci;
    const dPeak = baseline.hours[h].peakUtci - treated.hours[h].peakUtci;
    coolingDegreeHoursSaved += dMean;
    if (dMean > 0) positiveCoolingDegreeHours += dMean;
    peakCoolingDegreeHoursSaved += dPeak;
    if (dMean > maxHourlyCoolingC) maxHourlyCoolingC = dMean;
  }

  const peakStressHoursSaved = baseline.kpis.peakStressHours - treated.kpis.peakStressHours;
  const extremeHeatCellHoursSaved = baseline.kpis.extremeHeatCellHours - treated.kpis.extremeHeatCellHours;
  const comfortableHoursGained = treated.kpis.comfortableWalkableHours - baseline.kpis.comfortableWalkableHours;

  return {
    hours: treated.hours,
    treated: treated.hours,
    baseline: baseline.hours,
    treatedKpis: treated.kpis,
    baselineKpis: baseline.kpis,
    hasBaselineDiff: hasSeparateBaseline,
    climateScenario: solver.climateScenario || 'summer',
    dayOfYear: solver.dayOfYear,
    kpis: {
      ...treated.kpis,
      baselinePeakStressHours: baseline.kpis.peakStressHours,
      baselineExtremeHeatCellHours: baseline.kpis.extremeHeatCellHours,
      baselineComfortableWalkableHours: baseline.kpis.comfortableWalkableHours,
      baselinePeakMeanUtci: baseline.kpis.peakMeanUtci,
      coolingDegreeHoursSaved,
      positiveCoolingDegreeHours,
      peakCoolingDegreeHoursSaved,
      maxHourlyCoolingC,
      peakStressHoursSaved,
      extremeHeatCellHoursSaved,
      comfortableHoursGained,
    },
  };
}
