/**
 * Interactive Guided Urban-Cooling Challenges & Scored Scenarios Engine (M19).
 *
 * 5 Curated Real-World Climate Engineering Missions spanning all 4 urban presets &
 * physics subsystems (UTCI Solar/Shadows, D2Q9 Wind, Cooling Economics ROI,
 * Pedestrian Cool-Path Routing, Traffic PM2.5/EPA AQI, & Coupled Humidity/Latent Heat).
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import { CANOPY, GROUND } from './constants.js';
import { computeCoolingEconomics, formatCurrencyCompact, UNIT_ECONOMICS } from './economics.js';
import { getPresetById } from './presets.js';
import { computePedestrianRoutes, getDefaultRouteEndpoints } from './routing.js';
import { clamp, formatDeltaTemp, formatTemp } from './solar.js';

export const MISSION_STORAGE_KEY = 'aerothermal_twin_missions_v1';
export const EXTREME_HEAT_UTCI_C = 46.0;

export const GRADE_TIERS = [
  { grade: 'S', minScore: 92, stars: 3, label: 'Climate Master', color: '#fbbf24' },
  { grade: 'A', minScore: 84, stars: 3, label: 'Lead Urbanist', color: '#34d399' },
  { grade: 'B', minScore: 76, stars: 2, label: 'Resilient Design', color: '#38bdf8' },
  { grade: 'C', minScore: 70, stars: 1, label: 'Mission Cleared', color: '#a78bfa' },
];

/**
 * 5 Curated Real-World Urban Climate Engineering Missions.
 */
export const MISSIONS = [
  {
    id: 'desert_oasis',
    order: 1,
    title: 'Desert Oasis Under $400k',
    shortTitle: 'Desert Oasis',
    cityLabel: 'Phoenix Plaza · Summer 14:30',
    badge: 'BUDGET + UTCI',
    difficulty: 'Core',
    accent: '#f59e0b',
    presetId: 'phoenix',
    climateScenario: 'summer',
    solarHour: 14.5,
    humidityPct: 18,
    trafficLevel: 'rush',
    enableRoute: false,
    recommendedLayer: 'utci',
    budgetCapUSD: 400000,
    focusZone: {
      x0: 26,
      y0: 20,
      x1: 45,
      y1: 35,
      label: 'Central Civic Plaza',
    },
    brief:
      'Transform the blazing Phoenix Central Civic Plaza into a livable desert oasis under $400k: cut plaza mean UTCI by ≥ 2.5°C and pull peak UTCI below 47°C.',
    engineeringLesson:
      'In arid 18% RH air, resurfacing dark asphalt with $520 Cool Limestone stretches budget farthest while upwind Mist Plazas & Shade Sails shave extreme radiant peaks.',
    hints: [
      'Start by resurfacing the blazing dark asphalt inside the gold Central Plaza frame with Cool Limestone ($520/cell — lowest CapEx, zero wind drag).',
      'Place a compact Evaporative Mist Plaza (8–14 cells) on the upwind West side of the Central Plaza so the 18% RH desert breeze sweeps latent cooling downwind.',
      'Cap remaining sunlit hotspots (>47°C) with Plaza Shade Sails ($1.8k/cell) or click ROI Budget → Optimize Within Budget ($400k) to deploy an optimal mix.',
    ],
    objectives: [
      {
        id: 'mean_utci_drop',
        kind: 'target',
        metric: 'meanUtciDrop',
        op: 'gte',
        target: 2.5,
        bonusRef: 4.5,
        label: 'Cut Plaza Mean UTCI ≥ 2.5°C',
      },
      {
        id: 'peak_utci_cap',
        kind: 'target',
        metric: 'curPeakUtci',
        op: 'lt',
        target: 47.0,
        bonusRef: 45.5,
        label: 'Pull Plaza Peak UTCI < 47.0°C',
      },
      {
        id: 'capex_budget',
        kind: 'constraint',
        metric: 'totalCapexUSD',
        op: 'lte',
        target: 400000,
        label: 'Keep CapEx ≤ $400k',
      },
    ],
  },
  {
    id: 'manhattan_smog',
    order: 2,
    title: 'Manhattan Canyon Smog & Heat Rescue',
    shortTitle: 'Manhattan Rescue',
    cityLabel: 'Manhattan Canyon · Rush Hour',
    badge: 'AQI + COOL PATH',
    difficulty: 'Tactical',
    accent: '#a855f7',
    presetId: 'manhattan',
    climateScenario: 'summer',
    solarHour: 12.0,
    humidityPct: 50,
    trafficLevel: 'rush',
    enableRoute: true,
    recommendedLayer: 'aqi',
    budgetCapUSD: null,
    focusZone: null,
    brief:
      'Midday rush-hour exhaust is choking Midtown canyons while pedestrians cross sunlit avenues. Scrub city mean EPA AQI by ≥ 10 points AND boost Cool Path shade to ≥ 65%.',
    engineeringLesson:
      'Mature Oak Canopies capture PM2.5 via dry leaf deposition while casting dense pedestrian shade, and Mist Plazas wash out downwind particulate plumes.',
    hints: [
      'Switch to the AQI layer (A) to spot the crimson rush-hour exhaust corridors running along the Midtown avenues.',
      'Plant Mature Oak Canopies along the congested N–S & E–W arterials and along the cyan A→B Cool Path to simultaneously scrub PM2.5 and lift route shade above 65%.',
      'Drop Evaporative Mist Plazas at major street-canyon intersections for high-efficiency wet particulate scavenging.',
    ],
    objectives: [
      {
        id: 'aqi_drop',
        kind: 'target',
        metric: 'meanAqiDrop',
        op: 'gte',
        target: 10.0,
        bonusRef: 24.0,
        label: 'Lower Mean EPA AQI ≥ 10 pts',
      },
      {
        id: 'cool_path_shade',
        kind: 'target',
        metric: 'coolPathShadePct',
        op: 'gte',
        target: 65.0,
        bonusRef: 88.0,
        label: 'Cool Path Shade ≥ 65%',
      },
    ],
  },
  {
    id: 'humid_tropics',
    order: 3,
    title: 'Humid Tropics Trap',
    shortTitle: 'Humid Tropics',
    cityLabel: 'Tokyo Alley · 75% Humid RH',
    badge: 'HUMIDITY + WATER',
    difficulty: 'Physics',
    accent: '#38bdf8',
    presetId: 'tokyo',
    climateScenario: 'summer',
    solarHour: 15.0,
    humidityPct: 75,
    trafficLevel: 'rush',
    enableRoute: false,
    recommendedLayer: 'humidity',
    budgetCapUSD: null,
    waterCapM3PerDay: 20.0,
    focusZone: null,
    brief:
      'In steamy 75% RH Tokyo micro-canyons, wet-bulb depression is tiny — water misting stalls out and wastes water! Cool mean UTCI by ≥ 1.5°C while keeping water usage ≤ 20 m³/day.',
    engineeringLesson:
      'Near saturation (75% RH), evaporative cooling loses most of its latent punch and spikes mugginess. Dry shade sails, high-albedo limestone, and unobstructed breeze win.',
    hints: [
      'Avoid painting Evaporative Mist Plazas — each mist cell burns 0.42 m³/day of water and delivers weak latent cooling in 75% RH humid air!',
      'Resurface dark asphalt roji alleys with Cool Limestone (0 water, 0 wind drag) to slash radiant heat across the district.',
      'Drape Plaza Shade Sails (0 water, 88% solar shade, minimal wind drag) over sun-exposed intersections to preserve canal airflow and pass ≥ 1.5°C cooling.',
    ],
    objectives: [
      {
        id: 'mean_utci_drop',
        kind: 'target',
        metric: 'meanUtciDrop',
        op: 'gte',
        target: 1.5,
        bonusRef: 3.4,
        label: 'Cool Mean UTCI ≥ 1.5°C',
      },
      {
        id: 'water_cap',
        kind: 'constraint',
        metric: 'waterM3PerDay',
        op: 'lte',
        target: 20.0,
        label: 'Keep Water ≤ 20 m³/day',
      },
    ],
  },
  {
    id: 'heat_dome_survival',
    order: 4,
    title: 'Extreme Heat Dome Survival',
    shortTitle: 'Heat Dome',
    cityLabel: 'Phoenix Plaza · Day-5 Heat Dome',
    badge: 'EXTREME HEAT',
    difficulty: 'Expert',
    accent: '#f43f5e',
    presetId: 'phoenix',
    climateScenario: 'heat_dome',
    solarHour: 8.5,
    humidityPct: 24,
    trafficLevel: 'rush',
    enableRoute: false,
    recommendedLayer: 'utci',
    budgetCapUSD: 600000,
    focusZone: {
      x0: 26,
      y0: 20,
      x1: 45,
      y1: 35,
      label: 'Central Civic Plaza',
    },
    brief:
      'Day 5 of a stagnant +6.5°C Heat Dome locks nearly 100% of Phoenix Plaza above 46°C Extreme Heat by morning. Cut the >46°C walkable fraction by ≥ 40% under $600k!',
    engineeringLesson:
      'During stagnant heat domes, single-layer albedo changes cannot break 46°C alone — stacking Cool Limestone + overhead Shade Sails/Oak Canopies + Mist nuclei drops MRT below lethal thresholds.',
    hints: [
      'Focus all capital inside the gold Central Civic Plaza frame so every dollar removes >46°C Extreme Heat cells.',
      'Combine Cool Limestone ($520/cell) with overhead Shade Sails ($1.8k) and Mature Oak Canopies ($2.2k) — radiant shade cuts MRT by 15–20°C.',
      'Seed 8–16 Evaporative Mist Plaza cells upwind inside the plaza to chill stagnant heat-dome air below 46°C while staying strictly ≤ $600k.',
    ],
    objectives: [
      {
        id: 'extreme_heat_reduction',
        kind: 'target',
        metric: 'extremeHeatReductionPct',
        op: 'gte',
        target: 40.0,
        bonusRef: 70.0,
        label: 'Cut >46°C Area ≥ 40%',
      },
      {
        id: 'capex_budget',
        kind: 'constraint',
        metric: 'totalCapexUSD',
        op: 'lte',
        target: 600000,
        label: 'Keep CapEx ≤ $600k',
      },
    ],
  },
  {
    id: 'courtyard_zero_water',
    order: 5,
    title: 'Courtyard Zero-Water Passive Cooling',
    shortTitle: 'Zero-Water Passive',
    cityLabel: 'Mediterranean Courtyard · Drought',
    badge: 'ZERO WATER',
    difficulty: 'Passive',
    accent: '#10b981',
    presetId: 'mediterranean',
    climateScenario: 'summer',
    solarHour: 13.75,
    humidityPct: 34,
    trafficLevel: 'rush',
    enableRoute: false,
    recommendedLayer: 'utci',
    budgetCapUSD: null,
    waterCapM3PerDay: 0.0,
    focusZone: null,
    brief:
      'Severe drought bans all new irrigation & misting! Cut Mediterranean Courtyard peak UTCI by ≥ 2.0°C using strictly 0 m³/day water (Shade Sails, Cool Limestone & rain-fed Green Roofs only).',
    engineeringLesson:
      'Passive vernacular architecture defeats peak heat without a drop of municipal water by pairing reflective stone pavements, tensile solar shade sails, and extensive sedum roofs.',
    hints: [
      'Do NOT place any Evaporative Mist Plazas or new Oak Trees — both draw active municipal water and violate the strict 0 m³/day drought cap.',
      'Target the blistering sun-baked outer asphalt approaches on the West and East flanks of the courtyard — that is where peak UTCI (>49°C) occurs!',
      'Paint Cool Limestone + Plaza Shade Sails across the hottest sunlit outer asphalt strips and add rain-fed Living Green Roofs to adjacent rooftops to drop peak UTCI ≥ 2.0°C.',
    ],
    objectives: [
      {
        id: 'peak_utci_drop',
        kind: 'target',
        metric: 'peakUtciDrop',
        op: 'gte',
        target: 2.0,
        bonusRef: 4.8,
        label: 'Cut Peak UTCI ≥ 2.0°C',
      },
      {
        id: 'zero_water',
        kind: 'constraint',
        metric: 'activeWaterM3PerDay',
        op: 'lte',
        target: 0.0,
        label: 'Strictly 0 m³/day Water',
      },
    ],
  },
];

// In-memory fallback store so persistence works cleanly in Node & restricted headless environments
let _memoryMissionStore = {};

export function listMissions() {
  return MISSIONS;
}

export function getMissionById(id) {
  return MISSIONS.find((m) => m.id === id) || null;
}

/**
 * Compute walkable thermal metrics (Mean UTCI, Peak UTCI, Extreme Heat >46°C fraction)
 * either across a mission's Focus Zone or across the full city.
 */
export function computeZoneThermalMetrics(solver, focusZone = null) {
  const { nx, ny, buildingHeight, utci } = solver;
  const x0 = focusZone ? clamp(Math.floor(focusZone.x0), 0, nx - 1) : 0;
  const x1 = focusZone ? clamp(Math.floor(focusZone.x1), 0, nx - 1) : nx - 1;
  const y0 = focusZone ? clamp(Math.floor(focusZone.y0), 0, ny - 1) : 0;
  const y1 = focusZone ? clamp(Math.floor(focusZone.y1), 0, ny - 1) : ny - 1;

  let walkableCells = 0;
  let sumUtci = 0;
  let maxUtci = -Infinity;
  let minUtci = Infinity;
  let extremeHeatCells = 0;

  for (let y = y0; y <= y1; y++) {
    const row = y * nx;
    for (let x = x0; x <= x1; x++) {
      const idx = row + x;
      if (buildingHeight[idx] > 0) continue;
      const u = utci[idx];
      walkableCells++;
      sumUtci += u;
      if (u > maxUtci) maxUtci = u;
      if (u < minUtci) minUtci = u;
      if (u > EXTREME_HEAT_UTCI_C) extremeHeatCells++;
    }
  }

  const denom = Math.max(walkableCells, 1);
  const meanUtci = walkableCells > 0 ? sumUtci / denom : solver.ambientTempC;
  const extremeHeatFraction = walkableCells > 0 ? extremeHeatCells / denom : 0;

  return {
    walkableCells,
    meanUtci,
    maxUtci: walkableCells > 0 && Number.isFinite(maxUtci) ? maxUtci : solver.ambientTempC,
    minUtci: walkableCells > 0 && Number.isFinite(minUtci) ? minUtci : solver.ambientTempC,
    extremeHeatCells,
    extremeHeatFraction,
    extremeHeatPct: extremeHeatFraction * 100,
  };
}

/**
 * Configure a solver (and optional untouched baselineSolver) to the exact deterministic
 * starting state of a mission. Used identically by the browser controller and Node tests.
 */
export function setupMissionScenario(missionOrId, solver, baselineSolver = null, options = {}) {
  const mission = typeof missionOrId === 'string' ? getMissionById(missionOrId) : missionOrId;
  if (!mission) {
    throw new Error(`Unknown mission: ${String(missionOrId)}`);
  }

  const warmupSteps = Number.isFinite(options.warmupSteps) ? options.warmupSteps : 64;
  const preset = getPresetById(mission.presetId, solver.nx, solver.ny);

  const configureSingle = (targetSolver) => {
    targetSolver.loadLayout(preset);
    if (mission.climateScenario && mission.climateScenario !== 'summer') {
      targetSolver.setClimateScenario(mission.climateScenario, { resetFlow: true });
    }
    const envPatch = {};
    if (Number.isFinite(mission.solarHour)) envPatch.solarHour = mission.solarHour;
    if (Number.isFinite(mission.windSpeedMs)) envPatch.windSpeedMs = mission.windSpeedMs;
    if (Number.isFinite(mission.windDirDeg)) envPatch.windDirDeg = mission.windDirDeg;
    if (Object.keys(envPatch).length > 0) {
      targetSolver.setEnvironment(envPatch);
    }
    if (Number.isFinite(mission.humidityPct)) {
      targetSolver.setAmbientHumidity(mission.humidityPct, { updateBaseClimate: true });
    }
    if (mission.trafficLevel) {
      targetSolver.setTrafficLevel(mission.trafficLevel);
    }
  };

  configureSingle(solver);
  solver.warmup(warmupSteps);

  if (baselineSolver) {
    configureSingle(baselineSolver);
    if (typeof options.copyFields === 'function') {
      options.copyFields(solver, baselineSolver);
    } else {
      baselineSolver.f.set(solver.f);
      baselineSolver.fNext.set(solver.fNext);
      baselineSolver.rho.set(solver.rho);
      baselineSolver.uxLat.set(solver.uxLat);
      baselineSolver.uyLat.set(solver.uyLat);
      baselineSolver.uPhys.set(solver.uPhys);
      baselineSolver.vPhys.set(solver.vPhys);
      baselineSolver.speed.set(solver.speed);
      baselineSolver.vorticity.set(solver.vorticity);
      baselineSolver.uMid.set(solver.uMid);
      baselineSolver.vMid.set(solver.vMid);
      baselineSolver.speedMid.set(solver.speedMid);
      baselineSolver.uRoof.set(solver.uRoof);
      baselineSolver.vRoof.set(solver.vRoof);
      baselineSolver.speedRoof.set(solver.speedRoof);
      baselineSolver.wVel.set(solver.wVel);
      baselineSolver.wVelNext.set(solver.wVelNext);
      baselineSolver.buoyancy.set(solver.buoyancy);
      baselineSolver.downdraft.set(solver.downdraft);
      baselineSolver.svf.set(solver.svf);
      baselineSolver.shadow.set(solver.shadow);
      baselineSolver.airTemp.set(solver.airTemp);
      baselineSolver.airTempNext.set(solver.airTempNext);
      baselineSolver.surfaceTemp.set(solver.surfaceTemp);
      baselineSolver.mrt.set(solver.mrt);
      baselineSolver.utci.set(solver.utci);
      baselineSolver.specificHumidity.set(solver.specificHumidity);
      baselineSolver.specificHumidityNext.set(solver.specificHumidityNext);
      baselineSolver.relHumidity.set(solver.relHumidity);
      baselineSolver.dewPoint.set(solver.dewPoint);
      baselineSolver.wetBulb.set(solver.wetBulb);
      baselineSolver.latentCoolingRate.set(solver.latentCoolingRate);
      baselineSolver.evapFlux.set(solver.evapFlux);
      baselineSolver.pm25.set(solver.pm25);
      baselineSolver.pm25Next.set(solver.pm25Next);
      baselineSolver.nox.set(solver.nox);
      baselineSolver.noxNext.set(solver.noxNext);
      baselineSolver.aqi.set(solver.aqi);
      baselineSolver.trafficEmission.set(solver.trafficEmission);
      baselineSolver.solarPos = { ...solver.solarPos };
      baselineSolver.ambientTempC = solver.ambientTempC;
      baselineSolver._geometryDirty = false;
      baselineSolver._solarDirty = false;
    }
  }

  const defRoute = getDefaultRouteEndpoints(mission.presetId, solver);
  return {
    mission,
    preset,
    routeStart: defRoute.start,
    routeEnd: defRoute.end,
  };
}

/**
 * Map a numeric score [0..100] and completion state to S / A / B / C grade & stars.
 */
export function scoreToGrade(score, completed) {
  if (!completed) {
    return { grade: null, stars: 0, label: 'In Progress', color: '#94a3b8' };
  }
  const s = clamp(Math.round(Number.isFinite(score) ? score : 0), 0, 100);
  for (const tier of GRADE_TIERS) {
    if (s >= tier.minScore) {
      return { grade: tier.grade, stars: tier.stars, label: tier.label, color: tier.color };
    }
  }
  return { grade: 'C', stars: 1, label: 'Mission Cleared', color: '#a78bfa' };
}

function formatObjectiveMetricValue(obj, value, unit = 'C') {
  const m = obj.metric;
  if (m === 'meanUtciDrop' || m === 'peakUtciDrop') {
    const signed = value > 0.02 ? -value : 0;
    return formatDeltaTemp(signed, unit);
  }
  if (m === 'curPeakUtci') {
    return formatTemp(value, unit);
  }
  if (m === 'totalCapexUSD') {
    return formatCurrencyCompact(value);
  }
  if (m === 'meanAqiDrop') {
    const v = Math.max(0, value);
    return `-${v.toFixed(1)} AQI`;
  }
  if (m === 'coolPathShadePct') {
    return `${Math.round(value)}%`;
  }
  if (m === 'waterM3PerDay' || m === 'activeWaterM3PerDay') {
    return `${value.toFixed(1)} m³/d`;
  }
  if (m === 'extremeHeatReductionPct') {
    return `-${Math.max(0, value).toFixed(0)}%`;
  }
  return value.toFixed(1);
}

function formatObjectiveTarget(obj, unit = 'C') {
  const m = obj.metric;
  if (m === 'meanUtciDrop' || m === 'peakUtciDrop') {
    return `≥ ${formatDeltaTemp(-obj.target, unit).replace('-', '')}`;
  }
  if (m === 'curPeakUtci') {
    return `< ${formatTemp(obj.target, unit)}`;
  }
  if (m === 'totalCapexUSD') {
    return `≤ ${formatCurrencyCompact(obj.target)}`;
  }
  if (m === 'meanAqiDrop') {
    return `≥ -${obj.target} AQI`;
  }
  if (m === 'coolPathShadePct') {
    return `≥ ${obj.target}%`;
  }
  if (m === 'waterM3PerDay' || m === 'activeWaterM3PerDay') {
    return obj.target === 0 ? '0.0 m³/d' : `≤ ${obj.target} m³/d`;
  }
  if (m === 'extremeHeatReductionPct') {
    return `≥ -${obj.target}%`;
  }
  return String(obj.target);
}

function selectContextualHint(mission, objectives, metrics, completed) {
  if (completed) {
    return `Mission cleared! ${mission.engineeringLesson}`;
  }
  const violatedConstraint = objectives.find((o) => o.kind === 'constraint' && o.violated);
  if (violatedConstraint) {
    if (violatedConstraint.metric === 'totalCapexUSD') {
      const over = formatCurrencyCompact(metrics.totalCapexUSD - violatedConstraint.target);
      return `Over budget by ${over} — Undo expensive strokes and favor $520 Cool Limestone + targeted Shade Sails${mission.focusZone ? ' inside the gold Plaza frame' : ''}.`;
    }
    if (violatedConstraint.metric === 'waterM3PerDay') {
      return `Water usage (${metrics.waterM3PerDay.toFixed(1)} m³/d) exceeds 20 m³/d! Replace Mist Plazas (0.42 m³/d each) with zero-water Cool Limestone & Shade Sails — misting stalls in 75% RH air.`;
    }
    if (violatedConstraint.metric === 'activeWaterM3PerDay') {
      return `Active water detected (${metrics.activeWaterM3PerDay.toFixed(2)} m³/d)! Remove new Mist Plazas or Oak Trees and use strictly passive Shade Sails, Cool Limestone & rain-fed Green Roofs.`;
    }
  }

  const firstUnmetTarget = objectives.find((o) => o.kind === 'target' && !o.passed);
  if (!firstUnmetTarget) return mission.hints[0];

  if (firstUnmetTarget.id === 'peak_utci_cap') {
    return `Peak UTCI is still ${metrics.curPeakUtci.toFixed(1)}°C — paint Shade Sails or Cool Limestone directly on the hottest sunlit corner cells inside ${mission.focusZone ? mission.focusZone.label : 'the city'}.`;
  }
  if (firstUnmetTarget.id === 'aqi_drop') {
    return `AQI reduced by ${Math.max(0, metrics.meanAqiDrop).toFixed(1)} / 10 pts — plant Mature Oak Canopies along the crimson arterial avenues and add Mist Plazas at busy intersections.`;
  }
  if (firstUnmetTarget.id === 'cool_path_shade') {
    return `Cool Path shade is ${Math.round(metrics.coolPathShadePct)}% / 65% — line the glowing cyan pedestrian corridor with Oak Canopies or Plaza Shade Sails.`;
  }
  if (firstUnmetTarget.id === 'extreme_heat_reduction') {
    return `Reduced >46°C walkable area by ${Math.max(0, metrics.extremeHeatReductionPct).toFixed(0)}% / 40% — layer Cool Limestone + Shade Sails/Oaks + upwind Mist nuclei inside the gold Plaza frame.`;
  }
  if (firstUnmetTarget.id === 'peak_utci_drop') {
    return `Peak UTCI dropped ${Math.max(0, metrics.peakUtciDrop).toFixed(1)}°C / 2.0°C — cool the sunlit outer West & East asphalt flanks with Cool Limestone and Shade Sails (0 water!).`;
  }
  return mission.hints[0];
}

/**
 * Evaluate a mission live against real solver + baselineSolver physics, economics,
 * air quality, humidity, and pedestrian routing state.
 */
export function evaluateMission(missionOrId, solver, baselineSolver, options = {}) {
  const mission = typeof missionOrId === 'string' ? getMissionById(missionOrId) : missionOrId;
  if (!mission) {
    throw new Error(`Unknown mission: ${String(missionOrId)}`);
  }

  const unit = options.unit === 'F' ? 'F' : 'C';
  const curStats = options.currentStats || solver.computeStats();
  const baseStats = options.baselineStats || (baselineSolver ? baselineSolver.computeStats() : curStats);
  const econ =
    options.economics ||
    computeCoolingEconomics(solver, baselineSolver || solver, {
      currentStats: curStats,
      baselineStats: baseStats,
    });

  const hasChanges = econ.totalCells > 0 || options.hasSculpted === true;

  // Thermal metrics over mission focusZone (or whole city when focusZone is null)
  const curZone = mission.focusZone
    ? computeZoneThermalMetrics(solver, mission.focusZone)
    : computeZoneThermalMetrics(solver, null);
  const baseZone = mission.focusZone
    ? computeZoneThermalMetrics(baselineSolver || solver, mission.focusZone)
    : computeZoneThermalMetrics(baselineSolver || solver, null);

  const meanUtciDrop = hasChanges ? Math.max(0, baseZone.meanUtci - curZone.meanUtci) : 0;
  const peakUtciDrop = hasChanges ? Math.max(0, baseZone.maxUtci - curZone.maxUtci) : 0;
  const meanAqiDrop = hasChanges ? Math.max(0, (baseStats.meanAqi || 0) - (curStats.meanAqi || 0)) : 0;

  // Extreme heat (>46°C) relative walkable fraction reduction (%)
  const baseExtFrac = baseZone.extremeHeatFraction;
  const curExtFrac = curZone.extremeHeatFraction;
  const extremeHeatReductionPct =
    hasChanges && baseExtFrac > 1e-6
      ? clamp(((baseExtFrac - curExtFrac) / baseExtFrac) * 100, 0, 100)
      : 0;

  // Pedestrian Cool Path shade evaluation (computed when needed or passed in)
  const needsRoute = mission.objectives.some((o) => o.metric === 'coolPathShadePct');
  let coolPathShadePct = 0;
  let baseCoolPathShadePct = 0;
  if (needsRoute) {
    let routeData = options.routeData || null;
    if (!routeData || !routeData.reachable) {
      const def = getDefaultRouteEndpoints(mission.presetId, solver);
      const st = options.routeStart || def.start;
      const en = options.routeEnd || def.end;
      routeData = computePedestrianRoutes(solver, st, en);
    }
    if (routeData && routeData.reachable && routeData.coolest && routeData.coolest.metrics) {
      coolPathShadePct = routeData.coolest.metrics.shadePct;
    }
    if (options.baselineRouteData && options.baselineRouteData.reachable) {
      baseCoolPathShadePct = options.baselineRouteData.coolest.metrics.shadePct;
    } else if (baselineSolver) {
      const defB = getDefaultRouteEndpoints(mission.presetId, baselineSolver);
      const stB = options.routeStart || defB.start;
      const enB = options.routeEnd || defB.end;
      const baseR = computePedestrianRoutes(baselineSolver, stB, enB);
      if (baseR && baseR.reachable && baseR.coolest && baseR.coolest.metrics) {
        baseCoolPathShadePct = baseR.coolest.metrics.shadePct;
      }
    }
  }

  // Active municipal street water excludes self-irrigated rain-fed extensive sedum green roofs
  const activeWaterM3PerDay =
    econ.counts.water * UNIT_ECONOMICS.water.waterM3PerDay +
    econ.counts.tree * UNIT_ECONOMICS.tree.waterM3PerDay;

  const metrics = {
    curMeanUtci: curZone.meanUtci,
    baseMeanUtci: baseZone.meanUtci,
    meanUtciDrop,
    curPeakUtci: curZone.maxUtci,
    basePeakUtci: baseZone.maxUtci,
    peakUtciDrop,
    curAqi: curStats.meanAqi || 0,
    baseAqi: baseStats.meanAqi || 0,
    meanAqiDrop,
    coolPathShadePct,
    baseCoolPathShadePct,
    curExtremeHeatPct: curZone.extremeHeatPct,
    baseExtremeHeatPct: baseZone.extremeHeatPct,
    extremeHeatReductionPct,
    totalCapexUSD: econ.totalCapexUSD,
    waterM3PerDay: econ.waterM3PerDay,
    activeWaterM3PerDay,
    meanRh: curStats.meanRh ?? solver.humidityPct,
    meanWetBulb: curStats.meanWetBulb ?? solver.ambientTempC,
    totalCells: econ.totalCells,
  };

  // Evaluate each objective deterministically
  const evaluatedObjectives = mission.objectives.map((obj) => {
    const val = metrics[obj.metric];
    let passed = false;
    let violated = false;
    let progress = 0;
    let bonus = 0;

    if (obj.kind === 'target') {
      if (obj.op === 'gte') {
        passed = val >= obj.target - 1e-6;
        // For coolPathShadePct, baseline already starts around ~44%; measure clean [0..1] progress
        progress = obj.target > 0 ? clamp(val / obj.target, 0, 1) : passed ? 1 : 0;
        if (passed && obj.bonusRef > obj.target) {
          bonus = clamp((val - obj.target) / (obj.bonusRef - obj.target), 0, 1);
        }
      } else if (obj.op === 'lt') {
        passed = val < obj.target;
        const startRef = Math.max(baseZone.maxUtci, obj.target + 2.5);
        progress = clamp((startRef - val) / Math.max(startRef - obj.target, 0.5), 0, 1);
        if (passed && obj.bonusRef < obj.target) {
          bonus = clamp((obj.target - val) / (obj.target - obj.bonusRef), 0, 1);
        }
      } else if (obj.op === 'lte') {
        passed = val <= obj.target + 1e-6;
        const startRef = Math.max(baseZone.maxUtci, obj.target + 2.5);
        progress = clamp((startRef - val) / Math.max(startRef - obj.target, 0.5), 0, 1);
        if (passed && obj.bonusRef < obj.target) {
          bonus = clamp((obj.target - val) / (obj.target - obj.bonusRef), 0, 1);
        }
      }
    } else {
      // Constraint objective (budget cap or water cap)
      passed = val <= obj.target + 1e-6;
      violated = !passed;
      if (obj.target === 0) {
        progress = passed ? 1 : 0;
        bonus = passed ? 1 : 0;
      } else {
        // Progress shows remaining headroom ratio (used / cap) clamped [0..1]
        progress = clamp(val / obj.target, 0, 1);
        // Efficiency bonus for staying meaningfully under budget/water cap
        bonus = passed ? clamp(1.0 - val / obj.target, 0, 1) : 0;
      }
    }

    return {
      id: obj.id,
      kind: obj.kind,
      metric: obj.metric,
      label: obj.label,
      currentValue: val,
      targetValue: obj.target,
      currentText: formatObjectiveMetricValue(obj, val, unit),
      targetText: formatObjectiveTarget(obj, unit),
      progress,
      bonus,
      passed,
      violated,
    };
  });

  const targets = evaluatedObjectives.filter((o) => o.kind === 'target');
  const constraints = evaluatedObjectives.filter((o) => o.kind === 'constraint');

  const passedTargetsCount = targets.filter((o) => o.passed).length;
  const totalTargetsCount = targets.length;
  const passedConstraintsCount = constraints.filter((o) => o.passed).length;
  const totalConstraintsCount = constraints.length;

  const allTargetsPassed = passedTargetsCount === totalTargetsCount;
  const allConstraintsPassed = passedConstraintsCount === totalConstraintsCount;
  const completed = hasChanges && allTargetsPassed && allConstraintsPassed;

  // Compute deterministic score strictly in [0, 100]
  let score = 0;
  if (!hasChanges) {
    score = 0;
  } else if (completed) {
    const avgTargetBonus =
      totalTargetsCount > 0
        ? targets.reduce((acc, t) => acc + t.bonus, 0) / totalTargetsCount
        : 0;
    const avgConstraintBonus =
      totalConstraintsCount > 0
        ? constraints.reduce((acc, c) => acc + c.bonus, 0) / totalConstraintsCount
        : avgTargetBonus;
    score = Math.round(clamp(72 + avgTargetBonus * 20 + avgConstraintBonus * 8, 70, 100));
  } else {
    const avgTargetProg =
      totalTargetsCount > 0
        ? targets.reduce((acc, t) => acc + t.progress, 0) / totalTargetsCount
        : 0;
    const penalty = allConstraintsPassed ? 1.0 : 0.55;
    score = Math.round(clamp(avgTargetProg * 65 * penalty, 0, 69));
  }

  const tier = scoreToGrade(score, completed);
  const hint = selectContextualHint(mission, evaluatedObjectives, metrics, completed);

  return {
    missionId: mission.id,
    mission,
    hasChanges,
    objectives: evaluatedObjectives,
    passedTargetsCount,
    totalTargetsCount,
    passedConstraintsCount,
    totalConstraintsCount,
    passedCount: passedTargetsCount + passedConstraintsCount,
    totalCount: evaluatedObjectives.length,
    allTargetsPassed,
    allConstraintsPassed,
    completed,
    score,
    grade: tier.grade,
    stars: tier.stars,
    gradeLabel: tier.label,
    gradeColor: tier.color,
    hint,
    metrics,
  };
}

/* ==================== SAFE PERSISTENCE (MEMORY + LOCALSTORAGE FALLBACK) ==================== */

function getSafeStorage(explicitStorage = null) {
  if (explicitStorage) return explicitStorage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadMissionProgress(storage = null) {
  const store = getSafeStorage(storage);
  if (store) {
    try {
      const raw = store.getItem(MISSION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          _memoryMissionStore = { ...parsed };
          return { ..._memoryMissionStore };
        }
      }
    } catch {
      // Safe fallback to in-memory store
    }
  }
  return { ..._memoryMissionStore };
}

export function saveMissionProgress(progress, storage = null) {
  const clean = progress && typeof progress === 'object' ? { ...progress } : {};
  _memoryMissionStore = clean;
  const store = getSafeStorage(storage);
  if (store) {
    try {
      store.setItem(MISSION_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore quota / security errors in sandboxed or headless contexts
    }
  }
  return clean;
}

/**
 * Record a completed mission evaluation, preserving highest score & grade per mission.
 */
export function recordMissionResult(missionId, evaluation, storage = null) {
  const progress = loadMissionProgress(storage);
  if (!evaluation || !evaluation.completed) {
    return { progress, isNewBest: false, newlyCompleted: false };
  }

  const prev = progress[missionId] || null;
  const newlyCompleted = !prev || !prev.completed;
  const isNewBest = !prev || evaluation.score > (prev.bestScore || 0);

  if (newlyCompleted || isNewBest) {
    progress[missionId] = {
      completed: true,
      bestScore: Math.max(evaluation.score, prev ? prev.bestScore || 0 : 0),
      bestGrade: isNewBest ? evaluation.grade : prev.bestGrade,
      bestStars: Math.max(evaluation.stars, prev ? prev.bestStars || 0 : 0),
      updatedAt: new Date().toISOString(),
    };
    saveMissionProgress(progress, storage);
  }

  return { progress, isNewBest, newlyCompleted };
}

export function resetMissionProgress(storage = null) {
  _memoryMissionStore = {};
  const store = getSafeStorage(storage);
  if (store) {
    try {
      store.removeItem(MISSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  return {};
}
