/**
 * Urban Cooling Economics, Live Intervention ROI Accounting &
 * Budget-Constrained Greedy Cost-Per-Degree Optimizer (Milestone M12).
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import { CANOPY, CANOPY_PROPS, CELL_SIZE_M, GROUND, ROOF } from './constants.js';
import { clamp, computeCellEnergyAndUTCI } from './solar.js';

export const CELL_AREA_M2 = CELL_SIZE_M * CELL_SIZE_M; // 16 m² per 4m x 4m grid cell

export const INTERVENTION_IDS = ['tree', 'limestone', 'shade_sail', 'water', 'green_roof'];

/**
 * Realistic municipal urban-forestry & cool-infrastructure unit economics
 * per 4m x 4m (16 m²) grid cell.
 */
export const UNIT_ECONOMICS = {
  limestone: {
    id: 'limestone',
    name: 'Cool Limestone',
    short: 'Limestone',
    color: '#e7e0cf',
    capexUSD: 520,          // ~$32.5/m² reflective limestone / cool pavement resurfacing (lowest CapEx)
    annualOmUSD: 16,        // periodic sweeping & sealing
    waterLPerHr: 0,         // zero water consumption
    waterM3PerDay: 0,
    co2KgPerYr: 0,
    stormwaterM3PerYr: 0.4,
    hvacKwhPerYr: 0,
    lifespanYr: 25,
    note: 'Lowest CapEx · 0 water · durable 0.68 albedo cooling',
  },
  shade_sail: {
    id: 'shade_sail',
    name: 'Plaza Shade Sails',
    short: 'Shade Sails',
    color: '#fbbf24',
    capexUSD: 1800,         // ~$112/m² tensioned steel posts + architectural UV membrane
    annualOmUSD: 70,        // hardware tensioning & membrane amortization
    waterLPerHr: 0,         // zero water consumption
    waterM3PerDay: 0,
    co2KgPerYr: 0,
    stormwaterM3PerYr: 0,
    hvacKwhPerYr: 0,
    lifespanYr: 15,
    note: 'Instant 88% solar shade · 0 water · preserves street breeze',
  },
  tree: {
    id: 'tree',
    name: 'Mature Oak Canopy',
    short: 'Oak Tree',
    color: '#34d399',
    capexUSD: 2200,         // mature urban specimen oak + Silva-cell structural soil pit + establishment
    annualOmUSD: 110,       // pruning, inspection, light drip maintenance
    waterLPerHr: 1.8,       // low drip water use (~18 L/day over 10 daylight hrs)
    waterM3PerDay: 0.018,
    co2KgPerYr: 22.0,       // ~22 kg CO2/yr carbon sequestration per mature urban oak
    stormwaterM3PerYr: 3.2, // canopy interception & soil infiltration
    hvacKwhPerYr: 45,       // adjacent facade shade offset
    lifespanYr: 45,
    note: 'Dense shade + evapotranspiration + 22 kg/yr CO₂ sink',
  },
  green_roof: {
    id: 'green_roof',
    name: 'Living Green Roof',
    short: 'Green Roof',
    color: '#84cc16',
    capexUSD: 2400,         // $150/m² extensive sedum roof assembly + waterproofing
    annualOmUSD: 105,       // seasonal maintenance & drainage inspection
    waterLPerHr: 0.9,       // supplemental summer irrigation (~9 L/day)
    waterM3PerDay: 0.009,
    co2KgPerYr: 6.0,
    stormwaterM3PerYr: 7.6, // ~475 L/m²/yr stormwater retention
    hvacKwhPerYr: 280,      // ~17.5 kWh/m²/yr building roof HVAC cooling savings
    lifespanYr: 35,
    note: '7.6 m³/yr stormwater + 280 kWh/yr HVAC savings',
  },
  water: {
    id: 'water',
    name: 'Evaporative Mist Plaza',
    short: 'Mist Plaza',
    color: '#38bdf8',
    capexUSD: 2600,         // ~$162/m² shallow stone basin + high-pressure mist manifold
    annualOmUSD: 210,       // pump power, UV filtration, nozzle descaling
    waterLPerHr: 42.0,      // explicit peak evaporative consumption (42 L/hr)
    waterM3PerDay: 0.42,    // 10 operating peak hrs/day = 420 L/day = 0.42 m³/day
    co2KgPerYr: 0,
    stormwaterM3PerYr: 1.5,
    hvacKwhPerYr: 0,
    lifespanYr: 20,
    note: 'Highest localized & downwind cooling · 42 L/hr water',
  },
};

export const MIN_INTERVENTION_COST_USD = Math.min(
  ...INTERVENTION_IDS.map((id) => UNIT_ECONOMICS[id].capexUSD)
);

const ELECTRICITY_USD_PER_KWH = 0.16;

function extractGeometry(geoOrSolver) {
  return {
    buildingHeight: geoOrSolver.buildingHeight,
    roofType: geoOrSolver.roofType,
    groundType: geoOrSolver.groundType,
    canopyType: geoOrSolver.canopyType,
  };
}

/**
 * Count newly added cooling interventions in `current` relative to untouched `baseline`.
 * Zero changes relative to baseline strictly returns 0 for every intervention.
 */
export function countInterventions(current, baseline) {
  const cur = extractGeometry(current);
  const base = extractGeometry(baseline);
  const n = cur.buildingHeight.length;

  const counts = {
    tree: 0,
    limestone: 0,
    shade_sail: 0,
    water: 0,
    green_roof: 0,
    totalCells: 0,
  };

  for (let i = 0; i < n; i++) {
    const curH = cur.buildingHeight[i];
    const baseH = base.buildingHeight[i];

    if (curH <= 0) {
      const curCan = cur.canopyType[i];
      const baseCan = base.canopyType[i];
      const curGnd = cur.groundType[i];
      const baseGnd = base.groundType[i];

      if (curCan === CANOPY.OAK_TREE && (baseCan !== CANOPY.OAK_TREE || baseH > 0)) {
        counts.tree++;
      } else if (curCan === CANOPY.SHADE_SAIL && (baseCan !== CANOPY.SHADE_SAIL || baseH > 0)) {
        counts.shade_sail++;
      }

      if (curGnd === GROUND.COOL_LIMESTONE && (baseGnd !== GROUND.COOL_LIMESTONE || baseH > 0)) {
        counts.limestone++;
      } else if (curGnd === GROUND.WATER_PLAZA && (baseGnd !== GROUND.WATER_PLAZA || baseH > 0)) {
        counts.water++;
      }
    } else {
      const curRoof = cur.roofType[i];
      const baseRoof = base.roofType[i];
      if (curRoof === ROOF.GREEN_ROOF && (baseRoof !== ROOF.GREEN_ROOF || baseH <= 0)) {
        counts.green_roof++;
      }
    }
  }

  counts.totalCells =
    counts.tree + counts.limestone + counts.shade_sail + counts.water + counts.green_roof;
  return counts;
}

/**
 * Compute full live Urban Cooling Economics & ROI Dashboard telemetry comparing
 * the sculpted `solver` against the untouched `baseline`.
 */
export function computeCoolingEconomics(solver, baseline, options = {}) {
  const counts = countInterventions(solver, baseline);

  let totalCapexUSD = 0;
  let annualOmUSD = 0;
  let waterLPerHr = 0;
  let waterM3PerDay = 0;
  let co2KgPerYr = 0;
  let stormwaterM3PerYr = 0;
  let hvacKwhPerYr = 0;

  const breakdown = [];
  for (const id of INTERVENTION_IDS) {
    const u = UNIT_ECONOMICS[id];
    const cells = counts[id];
    const capexUSD = cells * u.capexUSD;
    const omUSD = cells * u.annualOmUSD;
    const wLhr = cells * u.waterLPerHr;
    const wM3d = cells * u.waterM3PerDay;
    const co2 = cells * u.co2KgPerYr;
    const storm = cells * u.stormwaterM3PerYr;
    const hvac = cells * u.hvacKwhPerYr;

    totalCapexUSD += capexUSD;
    annualOmUSD += omUSD;
    waterLPerHr += wLhr;
    waterM3PerDay += wM3d;
    co2KgPerYr += co2;
    stormwaterM3PerYr += storm;
    hvacKwhPerYr += hvac;

    breakdown.push({
      id,
      name: u.name,
      short: u.short,
      color: u.color,
      cells,
      areaM2: cells * CELL_AREA_M2,
      capexUSD,
      annualOmUSD: omUSD,
      waterLPerHr: wLhr,
      waterM3PerDay: wM3d,
      co2KgPerYr: co2,
      stormwaterM3PerYr: storm,
      hvacKwhPerYr: hvac,
      sharePct: 0,
    });
  }

  for (const item of breakdown) {
    item.sharePct = totalCapexUSD > 0 ? (item.capexUSD / totalCapexUSD) * 100 : 0;
  }

  const currentStats = options.currentStats || solver.computeStats();
  const baseStats =
    options.baselineStats ||
    (baseline && typeof baseline.computeStats === 'function' ? baseline.computeStats() : currentStats);

  const meanUtciReductionC = counts.totalCells > 0 ? baseStats.meanUtci - currentStats.meanUtci : 0;
  const peakUtciReductionC = counts.totalCells > 0 ? baseStats.maxUtci - currentStats.maxUtci : 0;
  const capexIn100k = totalCapexUSD / 100000;
  const efficiencyCPer100k = totalCapexUSD > 0 ? meanUtciReductionC / capexIn100k : 0;
  const peakEfficiencyCPer100k = totalCapexUSD > 0 ? peakUtciReductionC / capexIn100k : 0;
  const costPerDegreeUSD = meanUtciReductionC > 0.02 ? totalCapexUSD / meanUtciReductionC : 0;

  const hvacSavingsUSDPerYr = hvacKwhPerYr * ELECTRICITY_USD_PER_KWH;
  const netAnnualOmUSD = Math.max(0, annualOmUSD - hvacSavingsUSDPerYr);

  return {
    counts,
    breakdown,
    totalCells: counts.totalCells,
    totalAreaM2: counts.totalCells * CELL_AREA_M2,
    totalCapexUSD,
    totalCapexK: totalCapexUSD / 1000,
    annualOmUSD,
    annualOmK: annualOmUSD / 1000,
    netAnnualOmUSD,
    waterLPerHr,
    waterM3PerDay,
    co2KgPerYr,
    co2TonnesPerYr: co2KgPerYr / 1000,
    stormwaterM3PerYr,
    hvacKwhPerYr,
    hvacMwhPerYr: hvacKwhPerYr / 1000,
    hvacSavingsUSDPerYr,
    meanUtciReductionC,
    peakUtciReductionC,
    efficiencyCPer100k,
    peakEfficiencyCPer100k,
    costPerDegreeUSD,
  };
}

/**
 * Budget-Constrained Greedy Urban Cooling Optimizer (`optimizeCoolingPlan`).
 *
 * Greedily ranks high-exposure hotspot cells across the district and selects the
 * highest °C-per-dollar mix of interventions (trees, cool limestone, shade sails,
 * mist plazas, and perimeter green roofs) without exceeding `budgetUSD`.
 *
 * @param {import('./lbm.js').MicroclimateSolver} solver
 * @param {number} budgetUSD Dollar cap in USD (e.g., 150000, 400000, 800000)
 * @param {object} [options]
 * @param {object} [options.baseline] Untouched baseline solver or geometry snapshot
 * @param {boolean} [options.resetToBaseline=true] Restore baseline before optimizing when baseline is supplied
 * @returns {object} Optimization plan summary including spentUSD, remainingUSD, counts, and selections
 */
export function optimizeCoolingPlan(solver, budgetUSD, options = {}) {
  const capUSD = Math.max(0, Number.isFinite(budgetUSD) ? budgetUSD : 0);
  const resetToBaseline = options.resetToBaseline !== false;

  let baseSnap;
  if (options.baseline) {
    baseSnap = {
      buildingHeight: new Float32Array(options.baseline.buildingHeight),
      roofType: new Uint8Array(options.baseline.roofType),
      groundType: new Uint8Array(options.baseline.groundType),
      canopyType: new Uint8Array(options.baseline.canopyType),
    };
    if (resetToBaseline) {
      solver.restoreGeometrySnapshot(baseSnap);
    }
  } else {
    baseSnap = solver.captureGeometrySnapshot();
  }

  solver.updateGeometryAndSolar();
  if (solver.stepCount === 0) {
    solver._initializeThermalEquilibrium();
  }

  const emptyCounts = {
    tree: 0,
    limestone: 0,
    shade_sail: 0,
    water: 0,
    green_roof: 0,
    totalCells: 0,
  };

  if (capUSD < MIN_INTERVENTION_COST_USD) {
    return {
      budgetUSD: capUSD,
      spentUSD: 0,
      remainingUSD: capUSD,
      counts: emptyCounts,
      appliedCount: 0,
      candidatesEvaluated: 0,
    };
  }

  const nx = solver.nx;
  const ny = solver.ny;
  const bh = solver.buildingHeight;
  const gnd = solver.groundType;
  const can = solver.canopyType;
  const roof = solver.roofType;
  const utci = solver.utci;
  const shadow = solver.shadow;
  const svf = solver.svf;
  const speed = solver.speed;
  const airTemp = solver.airTemp;

  const focusZone = options.focusZone || null;
  const xMin = focusZone ? clamp(Math.floor(focusZone.x0), 0, nx - 1) : 0;
  const xMax = focusZone ? clamp(Math.floor(focusZone.x1), 0, nx - 1) : nx - 1;
  const yMin = focusZone ? clamp(Math.floor(focusZone.y0), 0, ny - 1) : 0;
  const yMax = focusZone ? clamp(Math.floor(focusZone.y1), 0, ny - 1) : ny - 1;

  // Baseline street thermal bounds for hotspot peak-shaving priority
  let maxUtci = -Infinity;
  let sumUtci = 0;
  let streetCount = 0;
  for (let y = yMin; y <= yMax; y++) {
    const row = y * nx;
    for (let x = xMin; x <= xMax; x++) {
      const i = row + x;
      if (bh[i] <= 0) {
        const u = utci[i];
        if (u > maxUtci) maxUtci = u;
        sumUtci += u;
        streetCount++;
      }
    }
  }
  if (!Number.isFinite(maxUtci)) {
    maxUtci = solver.ambientTempC;
  }
  const meanUtci = streetCount > 0 ? sumUtci / streetCount : solver.ambientTempC;

  const { dirX, dirY } = solver.getInletWind();
  const dryFactor = clamp(1.12 - solver.humidityPct / 115.0, 0.38, 1.05);

  const evalCell = (idx, overrides) =>
    computeCellEnergyAndUTCI({
      airTempC: overrides.airTempC !== undefined ? overrides.airTempC : airTemp[idx],
      windSpeedMs: overrides.windSpeedMs !== undefined ? overrides.windSpeedMs : Math.max(speed[idx], 0.25),
      humidityPct: overrides.humidityPct !== undefined
        ? overrides.humidityPct
        : solver.relHumidity
        ? solver.relHumidity[idx]
        : solver.humidityPct,
      solarPos: solver.solarPos,
      shadow: overrides.shadow !== undefined ? overrides.shadow : shadow[idx],
      svf: overrides.svf !== undefined ? overrides.svf : svf[idx],
      groundType: overrides.groundType !== undefined ? overrides.groundType : gnd[idx],
      canopyType: overrides.canopyType !== undefined ? overrides.canopyType : can[idx],
      buildingHeightM: 0,
      roofType: ROOF.STANDARD,
      thermalStorageC: solver.thermalStorageC,
      skyCoolingMul: solver.skyCoolingMul,
    }).utciC;

  const candidates = [];

  for (let y = yMin; y <= yMax; y++) {
    const row = y * nx;
    for (let x = xMin; x <= xMax; x++) {
      const idx = row + x;
      const h = bh[idx];
      const isInterior = x >= 1 && x < nx - 1 && y >= 1 && y < ny - 1;

      if (h <= 0) {
        const curGnd = gnd[idx];
        const curCan = can[idx];
        const curUtci = utci[idx];
        const curSh = shadow[idx];
        const curSvf = svf[idx];
        const curSpd = Math.max(speed[idx], 0.25);
        const curAir = airTemp[idx];
        const sunlit = 1.0 - curSh;

        // Compute open sunlit downwind fetch (1..6 cells) for evaporative cooling plumes
        let downwindFetch = 0;
        for (let step = 1; step <= 6; step++) {
          const fx = Math.round(x + dirX * step);
          const fy = Math.round(y + dirY * step);
          if (fx < 0 || fx >= nx || fy < 0 || fy >= ny) break;
          const fIdx = fy * nx + fx;
          if (bh[fIdx] > 0) break;
          if (gnd[fIdx] !== GROUND.WATER_PLAZA) {
            downwindFetch += 0.55 + 0.45 * (1.0 - shadow[fIdx]);
          }
        }

        // Hotspot weighting prioritizes extreme peak pockets first while maintaining high mean ROI
        const excessC = Math.max(0, curUtci - Math.min(26.0, meanUtci - 4.0));
        const nearPeak = clamp((curUtci - (maxUtci - 3.2)) / 3.2, 0, 1);
        const hotspotWeight = 1.0 + 0.04 * excessC + 10.0 * nearPeak * nearPeak;

        // 1. High-Albedo Cool Limestone (lowest CapEx, 0 water, 0 wind drag -> peak-shaving workhorse)
        if (
          (curGnd === GROUND.ASPHALT || curGnd === GROUND.CONCRETE) &&
          curCan === CANOPY.NONE &&
          sunlit > 0.2
        ) {
          const newUtci = evalCell(idx, {
            groundType: GROUND.COOL_LIMESTONE,
            airTempC: curAir - 0.30 * sunlit,
          });
          const localDrop = Math.max(0, curUtci - newUtci);
          // Zero wind drag makes cool limestone especially valuable in stagnant leeward pockets
          const dragFreeBonus = curSpd < 1.2 ? 1.24 : 1.06;
          const effCool = localDrop * dragFreeBonus;
          if (effCool > 0.25) {
            const cost = UNIT_ECONOMICS.limestone.capexUSD;
            candidates.push({
              idx,
              x,
              y,
              type: 'limestone',
              cost,
              effCool,
              scorePerDollar: (effCool * hotspotWeight) / cost,
            });
          }
        }

        // 2. Mature Oak Canopy (shade + evapotranspiration + cast shadow + CO2 sink)
        if (isInterior && curCan === CANOPY.NONE && curGnd !== GROUND.WATER_PLAZA && sunlit > 0.15) {
          const nextGnd = curGnd === GROUND.ASPHALT ? GROUND.GRASS_PARK : curGnd;
          const newUtci = evalCell(idx, {
            canopyType: CANOPY.OAK_TREE,
            groundType: nextGnd,
            shadow: Math.max(curSh, CANOPY_PROPS[CANOPY.OAK_TREE].shadeFraction),
            svf: Math.max(0.12, curSvf * 0.42),
            windSpeedMs: Math.max(0.25, curSpd * (1.0 - CANOPY_PROPS[CANOPY.OAK_TREE].windDrag)),
            airTempC: curAir - 1.35 * (0.35 + 0.65 * sunlit) * dryFactor,
          });
          const localDrop = Math.max(0, curUtci - newUtci);
          const plumeBonus = 0.45 * Math.min(downwindFetch, 4.0) * dryFactor;
          // Penalize oak wind drag in tight stagnant wakes (<0.9 m/s) or high-speed Venturi jets (>3.6 m/s)
          const breezeFactor = curSpd < 0.9 ? 0.72 : curSpd > 3.6 ? 0.78 : 1.05;
          const effCool = (localDrop + plumeBonus) * breezeFactor;
          if (effCool > 0.5) {
            const cost = UNIT_ECONOMICS.tree.capexUSD;
            candidates.push({
              idx,
              x,
              y,
              type: 'tree',
              cost,
              effCool,
              scorePerDollar: (effCool * hotspotWeight) / cost,
            });
          }
        }

        // 3. Plaza Shade Sails (zero water, instant 88% solar shade, near-zero wind drag)
        if (isInterior && curCan === CANOPY.NONE && curGnd !== GROUND.WATER_PLAZA && sunlit > 0.25) {
          const newUtci = evalCell(idx, {
            canopyType: CANOPY.SHADE_SAIL,
            shadow: Math.max(curSh, CANOPY_PROPS[CANOPY.SHADE_SAIL].shadeFraction),
            svf: Math.max(0.12, curSvf * 0.35),
            windSpeedMs: Math.max(0.25, curSpd * (1.0 - CANOPY_PROPS[CANOPY.SHADE_SAIL].windDrag)),
            airTempC: curAir - 0.35 * sunlit,
          });
          const localDrop = Math.max(0, curUtci - newUtci);
          // Shade sails preserve breeze in both stagnant leeward hotspots and breezy Venturi corridors
          const corridorBoost = curSpd < 1.0 || curSpd >= 3.2 ? 1.24 : 0.96;
          const effCool = localDrop * corridorBoost;
          if (effCool > 0.5) {
            const cost = UNIT_ECONOMICS.shade_sail.capexUSD;
            candidates.push({
              idx,
              x,
              y,
              type: 'shade_sail',
              cost,
              effCool,
              scorePerDollar: (effCool * hotspotWeight) / cost,
            });
          }
        }

        // 4. Evaporative Mist Plaza (highest localized & downwind evaporative cooling plume, zero drag)
        if (
          isInterior &&
          curGnd !== GROUND.WATER_PLAZA &&
          curCan === CANOPY.NONE &&
          curSvf > 0.42 &&
          downwindFetch >= 2.0
        ) {
          const newUtci = evalCell(idx, {
            groundType: GROUND.WATER_PLAZA,
            airTempC: curAir - 2.8 * dryFactor,
          });
          const localDrop = Math.max(0, curUtci - newUtci);
          const plumeBonus = 1.65 * Math.min(downwindFetch, 4.5) * dryFactor;
          const effCool = localDrop + plumeBonus;
          if (effCool > 1.2) {
            const cost = UNIT_ECONOMICS.water.capexUSD;
            candidates.push({
              idx,
              x,
              y,
              type: 'water',
              cost,
              effCool,
              scorePerDollar: (effCool * hotspotWeight) / cost,
            });
          }
        }
      } else if (
        x >= 2 &&
        x < nx - 2 &&
        y >= 2 &&
        y < ny - 2 &&
        h <= 62 &&
        roof[idx] === ROOF.STANDARD
      ) {
        // 5. Living Green Roof on perimeter rooftops bordering hot open street canyons
        let adjStreets = 0;
        let adjHotUtci = 0;
        const nIdxs = [idx - 1, idx + 1, idx - nx, idx + nx];
        for (let k = 0; k < 4; k++) {
          const ni = nIdxs[k];
          if (bh[ni] <= 0) {
            adjStreets++;
            if (utci[ni] > adjHotUtci) adjHotUtci = utci[ni];
          }
        }
        if (adjStreets > 0) {
          const nearPeak = clamp((adjHotUtci - (maxUtci - 2.6)) / 2.6, 0, 1);
          const canyonWeight = 1.0 + 0.04 * Math.max(0, adjHotUtci - 28.0) + 1.4 * nearPeak;
          // Rooftop plume flip (+1.6C -> -1.35C) + street spillover + HVAC/stormwater co-benefit
          const effCool = (4.6 + 2.8 * adjStreets) * canyonWeight;
          const cost = UNIT_ECONOMICS.green_roof.capexUSD;
          candidates.push({
            idx,
            x,
            y,
            type: 'green_roof',
            cost,
            effCool,
            scorePerDollar: effCool / cost,
          });
        }
      }
    }
  }

  // Deterministic descending sort by °C-equivalent per dollar
  const TYPE_TIE_ORDER = { water: 0, limestone: 1, shade_sail: 2, tree: 3, green_roof: 4 };
  candidates.sort((a, b) => {
    const diff = b.scorePerDollar - a.scorePerDollar;
    if (Math.abs(diff) > 1e-12) return diff;
    if (a.idx !== b.idx) return a.idx - b.idx;
    return TYPE_TIE_ORDER[a.type] - TYPE_TIE_ORDER[b.type];
  });

  // Portfolio guardrails keep a realistic multi-intervention urban plan (no single-brush monopoly)
  const maxShare = focusZone
    ? {
        limestone: capUSD * 0.56,
        tree: capUSD * 0.24,
        shade_sail: capUSD * 0.36,
        water: capUSD * 0.14,
        green_roof: capUSD * 0.06,
      }
    : {
        limestone: capUSD * 0.32,
        tree: capUSD * 0.36,
        shade_sail: capUSD * 0.24,
        water: capUSD * 0.16,
        green_roof: capUSD * 0.10,
      };

  const spentByType = { tree: 0, limestone: 0, shade_sail: 0, water: 0, green_roof: 0 };
  const counts = { tree: 0, limestone: 0, shade_sail: 0, water: 0, green_roof: 0, totalCells: 0 };
  const cellTouched = new Uint8Array(solver.n);
  const cellCanopyApplied = new Uint8Array(solver.n);
  const cellWaterApplied = new Uint8Array(solver.n);
  const cellLimestoneApplied = new Uint8Array(solver.n);

  let spentUSD = 0;

  // Helper: count already-planted oak trees in 8-neighborhood to preserve street ventilation corridors
  const countAdjacentTrees = (x, y) => {
    let t = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= ny) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const xx = x + dx;
        if (xx < 0 || xx >= nx) continue;
        if (can[yy * nx + xx] === CANOPY.OAK_TREE) t++;
      }
    }
    return t;
  };

  const applyCandidate = (cand) => {
    const i = cand.idx;
    if (cand.type === 'tree') {
      can[i] = CANOPY.OAK_TREE;
      if (gnd[i] === GROUND.ASPHALT) {
        gnd[i] = GROUND.GRASS_PARK;
      }
      cellCanopyApplied[i] = 1;
    } else if (cand.type === 'limestone') {
      gnd[i] = GROUND.COOL_LIMESTONE;
      cellLimestoneApplied[i] = 1;
    } else if (cand.type === 'shade_sail') {
      can[i] = CANOPY.SHADE_SAIL;
      cellCanopyApplied[i] = 1;
    } else if (cand.type === 'water') {
      gnd[i] = GROUND.WATER_PLAZA;
      can[i] = CANOPY.NONE;
      cellWaterApplied[i] = 1;
    } else if (cand.type === 'green_roof') {
      roof[i] = ROOF.GREEN_ROOF;
    }
    cellTouched[i] = 1;
    spentUSD += cand.cost;
    spentByType[cand.type] += cand.cost;
    counts[cand.type]++;
    counts.totalCells++;
  };

  // Pass 1: Spread highest-ROI primary interventions across distinct hotspot cells with breathable grove spacing
  for (let c = 0; c < candidates.length; c++) {
    const cand = candidates[c];
    if (spentUSD + cand.cost > capUSD) continue;
    if (cellTouched[cand.idx]) continue;
    const isPeakCell = bh[cand.idx] <= 0 && utci[cand.idx] >= maxUtci - 1.2;
    const typeLimit = isPeakCell && cand.type === 'limestone' ? capUSD * 0.44 : maxShare[cand.type];
    if (spentByType[cand.type] + cand.cost > typeLimit) continue;
    if (cand.type === 'tree' && countAdjacentTrees(cand.x, cand.y) >= 3) continue;

    applyCandidate(cand);
    if (capUSD - spentUSD < MIN_INTERVENTION_COST_USD) break;
  }

  // Pass 2: Allocate any remaining budget to additional untouched hotspots or shade upgrades over limestone
  if (capUSD - spentUSD >= MIN_INTERVENTION_COST_USD) {
    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      if (spentUSD + cand.cost > capUSD) continue;
      const i = cand.idx;

      if (!cellTouched[i]) {
        if (cand.type === 'water' && spentByType.water + cand.cost > capUSD * 0.24) continue;
        if (cand.type === 'green_roof' && spentByType.green_roof + cand.cost > capUSD * 0.16) continue;
        if (cand.type === 'tree' && countAdjacentTrees(cand.x, cand.y) >= 3) continue;
        applyCandidate(cand);
      } else if (
        cellLimestoneApplied[i] &&
        !cellCanopyApplied[i] &&
        !cellWaterApplied[i] &&
        (cand.type === 'shade_sail' || (cand.type === 'tree' && countAdjacentTrees(cand.x, cand.y) < 3))
      ) {
        applyCandidate(cand);
      } else if (
        focusZone &&
        cellCanopyApplied[i] &&
        !cellLimestoneApplied[i] &&
        !cellWaterApplied[i] &&
        cand.type === 'limestone'
      ) {
        applyCandidate(cand);
      }

      if (capUSD - spentUSD < MIN_INTERVENTION_COST_USD) break;
    }
  }

  if (counts.totalCells > 0) {
    solver.markGeometryDirty();
  }

  return {
    budgetUSD: capUSD,
    spentUSD,
    remainingUSD: capUSD - spentUSD,
    counts,
    appliedCount: counts.totalCells,
    candidatesEvaluated: candidates.length,
    baselineSnapshot: baseSnap,
  };
}

/**
 * Format USD amounts compactly for HUD telemetry (e.g., "$0", "$148k", "$1.25M").
 */
export function formatCurrencyCompact(usd) {
  const v = Math.max(0, Number.isFinite(usd) ? usd : 0);
  if (v === 0) return '$0';
  if (v >= 1000000) return `$${(v / 1000000).toFixed(2)}M`;
  if (v >= 10000) return `$${Math.round(v / 1000)}k`;
  if (v >= 1000) return `$${(v / 1000).toFixed(1)}k`;
  return `$${Math.round(v)}`;
}
