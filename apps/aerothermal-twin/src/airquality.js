/**
 * Coupled Eulerian Advection-Diffusion Urban Air Quality Solver (M17).
 *
 * Solves street-level PM2.5 (µg/m³) and NOx (ppb) dispersion coupled directly to the
 * live LBM wind velocity field (u, v), turbulent eddy diffusivity (Smagorinsky / shear curl),
 * vertical canyon ventilation (SVF + buoyancy + downwash), automatic arterial traffic emitters,
 * Oak Tree Canopy dry leaf deposition, and Evaporative Mist Plaza wet scavenging.
 *
 * Computes real US EPA AQI (0–500) and health categories (Good -> Hazardous).
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import { CANOPY, GROUND, ROOF } from './constants.js';
import { clamp } from './solar.js';

export const TRAFFIC_LEVELS = {
  calm: {
    id: 'calm',
    label: 'Calm',
    longLabel: 'Low Traffic',
    desc: 'Light off-peak arterial vehicle flow',
    multiplier: 0.42,
    pm25Bg: 6.0,
    noxBg: 8.5,
  },
  rush: {
    id: 'rush',
    label: 'Rush',
    longLabel: 'Rush Hour',
    desc: 'Commuter rush-hour arterial emissions',
    multiplier: 1.0,
    pm25Bg: 10.5,
    noxBg: 16.0,
  },
  peak: {
    id: 'peak',
    label: 'Peak',
    longLabel: 'Gridlock Peak',
    desc: 'Congested gridlock & idling street-canyon exhaust',
    multiplier: 1.85,
    pm25Bg: 17.0,
    noxBg: 28.0,
  },
};

export const TRAFFIC_LEVEL_ORDER = ['calm', 'rush', 'peak'];

export function normalizeTrafficLevel(level) {
  const key = String(level || 'rush').toLowerCase().trim();
  if (key === 'calm' || key === 'low' || key === 'offpeak') return 'calm';
  if (key === 'peak' || key === 'gridlock' || key === 'high' || key === 'heavy') return 'peak';
  return 'rush';
}

// Official 2024 US EPA PM2.5 (24-hr µg/m³) continuous AQI breakpoints: [cLo, cHi, iLo, iHi]
export const EPA_PM25_BREAKPOINTS = [
  [0.0, 9.0, 0, 50],
  [9.0, 35.4, 50, 100],
  [35.4, 55.4, 100, 150],
  [55.4, 125.4, 150, 200],
  [125.4, 225.4, 200, 300],
  [225.4, 325.4, 300, 500],
];

// Official US EPA NO2 (1-hr ppb) continuous AQI breakpoints: [cLo, cHi, iLo, iHi]
export const EPA_NO2_BREAKPOINTS = [
  [0.0, 53.0, 0, 50],
  [53.0, 100.0, 50, 100],
  [100.0, 360.0, 100, 150],
  [360.0, 649.0, 150, 200],
  [649.0, 1249.0, 200, 300],
  [1249.0, 2049.0, 300, 500],
];

function interpEPAIndex(concentration, table) {
  if (!Number.isFinite(concentration) || concentration <= 0) return 0;
  const last = table[table.length - 1];
  if (concentration >= last[1]) return last[3];
  for (let i = 0; i < table.length; i++) {
    const [cLo, cHi, iLo, iHi] = table[i];
    if (concentration <= cHi) {
      return iLo + ((iHi - iLo) / (cHi - cLo)) * (concentration - cLo);
    }
  }
  return last[3];
}

/**
 * Convert street-level PM2.5 (µg/m³) to US EPA AQI (0–500).
 */
export function pm25ToAQI(pm25UgM3) {
  return clamp(interpEPAIndex(pm25UgM3, EPA_PM25_BREAKPOINTS), 0, 500);
}

/**
 * Convert roadside NOx (ppb) to US EPA NO2-equivalent AQI (0–500).
 * Urban traffic NOx comprises ~55% NO2 by volume after near-field O3 titration.
 */
export function noxToAQI(noxPpb, no2Fraction = 0.55) {
  const no2Equiv = Math.max(0, noxPpb) * no2Fraction;
  return clamp(interpEPAIndex(no2Equiv, EPA_NO2_BREAKPOINTS), 0, 500);
}

/**
 * Combined US EPA AQI governed by the higher of PM2.5 and NO2-equivalent sub-indices.
 */
export function computeCombinedAQI(pm25UgM3, noxPpb) {
  return Math.max(pm25ToAQI(pm25UgM3), noxToAQI(noxPpb));
}

/**
 * Map US EPA AQI (0–500) to official health category metadata & display accent color.
 */
export function getAQICategory(aqi) {
  const v = Number.isFinite(aqi) ? aqi : 0;
  if (v <= 50) return { id: 'good', label: 'Good', short: 'Good', color: '#10b981' };
  if (v <= 100) return { id: 'moderate', label: 'Moderate', short: 'Moderate', color: '#f59e0b' };
  if (v <= 150) return { id: 'usg', label: 'Unhealthy for Sensitive Groups', short: 'USG', color: '#f97316' };
  if (v <= 200) return { id: 'unhealthy', label: 'Unhealthy', short: 'Unhealthy', color: '#f43f5e' };
  if (v <= 300) return { id: 'very_unhealthy', label: 'Very Unhealthy', short: 'V. Unhealthy', color: '#a855f7' };
  return { id: 'hazardous', label: 'Hazardous', short: 'Hazardous', color: '#d946ef' };
}

/**
 * Helper to paint an arterial road band onto the normalized emission array [0..1],
 * skipping solid buildings (and optionally water canals).
 */
function paintRoadBand(em, solver, x0, y0, x1, y1, weight, { skipWater = true } = {}) {
  const { nx, ny, buildingHeight, groundType } = solver;
  const xa = clamp(Math.floor(x0), 1, nx - 2);
  const xb = clamp(Math.floor(x1), 1, nx - 2);
  const ya = clamp(Math.floor(y0), 1, ny - 2);
  const yb = clamp(Math.floor(y1), 1, ny - 2);
  for (let y = ya; y <= yb; y++) {
    const row = y * nx;
    for (let x = xa; x <= xb; x++) {
      const idx = row + x;
      if (buildingHeight[idx] > 0) continue;
      if (skipWater && groundType[idx] === GROUND.WATER_PLAZA) continue;
      const cur = em[idx];
      // Boost intersections subtly where two arterial avenues cross
      em[idx] = cur > 0.15 ? Math.min(1.0, Math.max(cur, weight) + 0.18) : Math.max(cur, weight);
    }
  }
}

/**
 * Automatically detect and populate arterial vehicle corridor emitters for built-in presets
 * and arbitrary custom/GeoJSON imported cities.
 * Preserves emitters beneath oak canopies so tree dry deposition actively scrubs street exhaust.
 */
export function buildArterialTrafficMap(solver, presetId = null, outArr = null) {
  const { nx, ny, n, buildingHeight, groundType } = solver;
  const em = outArr || solver.trafficEmission || new Float32Array(n);
  em.fill(0);

  const pid = String(presetId || solver.presetId || '').toLowerCase();

  if (pid === 'phoenix') {
    // Major E-W urban arterials framing the sun-baked central plaza + central gateway corridor
    paintRoadBand(em, solver, 2, 13, nx - 3, 14, 0.92);
    paintRoadBand(em, solver, 2, 41, nx - 3, 42, 0.92);
    paintRoadBand(em, solver, 2, 26, 33, 28, 0.85);
    paintRoadBand(em, solver, 38, 26, nx - 3, 28, 0.85);
    // N-S cross-arterials flanking the plaza
    paintRoadBand(em, solver, 16, 2, 17, ny - 3, 0.80);
    paintRoadBand(em, solver, 54, 2, 55, ny - 3, 0.80);
    // Perimeter ring boulevards
    paintRoadBand(em, solver, 2, 2, nx - 3, 3, 0.62);
    paintRoadBand(em, solver, 2, ny - 4, nx - 3, ny - 3, 0.62);
    paintRoadBand(em, solver, 2, 2, 3, ny - 3, 0.58);
    paintRoadBand(em, solver, nx - 4, 2, nx - 3, ny - 3, 0.58);
  } else if (pid === 'manhattan') {
    // 3 Iconic Midtown N-S skyscraper avenues + 3 E-W cross-streets
    paintRoadBand(em, solver, 17, 2, 19, ny - 3, 0.95);
    paintRoadBand(em, solver, 33, 2, 36, 21, 0.88);
    paintRoadBand(em, solver, 33, 34, 36, ny - 3, 0.88);
    paintRoadBand(em, solver, 50, 2, 53, ny - 3, 0.95);
    // E-W crosstown avenues
    paintRoadBand(em, solver, 2, 14, nx - 3, 17, 0.90);
    paintRoadBand(em, solver, 2, 27, 28, 29, 0.86);
    paintRoadBand(em, solver, 43, 27, nx - 3, 29, 0.86);
    paintRoadBand(em, solver, 2, 39, nx - 3, 42, 0.90);
    // Perimeter collector avenues
    paintRoadBand(em, solver, 2, 2, nx - 3, 3, 0.65);
    paintRoadBand(em, solver, 2, ny - 4, nx - 3, ny - 3, 0.65);
    paintRoadBand(em, solver, 2, 2, 3, ny - 3, 0.62);
    paintRoadBand(em, solver, nx - 4, 2, nx - 3, ny - 3, 0.62);
  } else if (pid === 'mediterranean') {
    // Outer arterial ring roads surrounding the pedestrianized historic stone courtyard
    paintRoadBand(em, solver, 3, 2, 5, ny - 3, 0.86);
    paintRoadBand(em, solver, 15, 2, 17, ny - 3, 0.88);
    paintRoadBand(em, solver, 54, 2, 56, ny - 3, 0.88);
    paintRoadBand(em, solver, 66, 2, 68, ny - 3, 0.82);
    paintRoadBand(em, solver, 2, 3, nx - 3, 4, 0.72);
    paintRoadBand(em, solver, 2, ny - 5, nx - 3, ny - 4, 0.72);
  } else if (pid === 'tokyo') {
    // Dense Tokyo arterial avenues weaving around the urban cooling canal
    paintRoadBand(em, solver, 2, 11, nx - 3, 12, 0.90);
    paintRoadBand(em, solver, 2, 20, nx - 3, 21, 0.86);
    paintRoadBand(em, solver, 2, 41, nx - 3, 42, 0.88);
    paintRoadBand(em, solver, 11, 2, 12, ny - 3, 0.86);
    paintRoadBand(em, solver, 51, 2, 52, ny - 3, 0.90);
    // Perimeter ring roads
    paintRoadBand(em, solver, 2, 2, nx - 3, 3, 0.65);
    paintRoadBand(em, solver, 2, ny - 4, nx - 3, ny - 3, 0.65);
    paintRoadBand(em, solver, 2, 2, 3, ny - 3, 0.62);
    paintRoadBand(em, solver, nx - 4, 2, nx - 3, ny - 3, 0.62);
  } else {
    // Generic automatic street-canyon & perimeter arterial detector (for GeoJSON / custom blueprints)
    paintRoadBand(em, solver, 2, 2, nx - 3, 3, 0.72);
    paintRoadBand(em, solver, 2, ny - 4, nx - 3, ny - 3, 0.72);
    paintRoadBand(em, solver, 2, 2, 3, ny - 3, 0.70);
    paintRoadBand(em, solver, nx - 4, 2, nx - 3, ny - 3, 0.70);

    // Detect continuous open street rows (E-W corridors)
    const rowOpen = new Float32Array(ny);
    for (let y = 5; y < ny - 5; y++) {
      let open = 0;
      for (let x = 2; x < nx - 2; x++) {
        const idx = y * nx + x;
        if (buildingHeight[idx] <= 0 && groundType[idx] !== GROUND.WATER_PLAZA) open++;
      }
      rowOpen[y] = open / (nx - 4);
    }
    let lastRow = -10;
    for (let y = 6; y < ny - 6; y++) {
      if (rowOpen[y] >= 0.72 && y - lastRow >= 9) {
        paintRoadBand(em, solver, 2, y, nx - 3, y + 1, 0.85);
        lastRow = y;
      }
    }

    // Detect continuous open street columns (N-S corridors)
    const colOpen = new Float32Array(nx);
    for (let x = 5; x < nx - 5; x++) {
      let open = 0;
      for (let y = 2; y < ny - 2; y++) {
        const idx = y * nx + x;
        if (buildingHeight[idx] <= 0 && groundType[idx] !== GROUND.WATER_PLAZA) open++;
      }
      colOpen[x] = open / (ny - 4);
    }
    let lastCol = -10;
    for (let x = 6; x < nx - 6; x++) {
      if (colOpen[x] >= 0.72 && x - lastCol >= 11) {
        paintRoadBand(em, solver, x, 2, x + 1, ny - 3, 0.85);
        lastCol = x;
      }
    }
  }

  // Strictly enforce zero direct tailpipe emission inside solid building interiors
  for (let i = 0; i < n; i++) {
    if (buildingHeight[i] > 0) em[i] = 0;
  }

  return em;
}

/**
 * Initialize street-level PM2.5, NOx, AQI, and arterial traffic emission fields cleanly.
 */
export function initAirQualityFields(solver) {
  const { n, buildingHeight } = solver;
  const level = normalizeTrafficLevel(solver.trafficLevel);
  solver.trafficLevel = level;
  const spec = TRAFFIC_LEVELS[level];

  buildArterialTrafficMap(solver, solver.presetId, solver.trafficEmission);

  const baseAqi = computeCombinedAQI(spec.pm25Bg, spec.noxBg);
  for (let i = 0; i < n; i++) {
    const isBld = buildingHeight[i] > 0;
    const pm = isBld ? spec.pm25Bg * 0.6 : spec.pm25Bg + solver.trafficEmission[i] * 8.0 * spec.multiplier;
    const nox = isBld ? spec.noxBg * 0.6 : spec.noxBg + solver.trafficEmission[i] * 16.0 * spec.multiplier;
    solver.pm25[i] = pm;
    solver.pm25Next[i] = pm;
    solver.nox[i] = nox;
    solver.noxNext[i] = nox;
    solver.aqi[i] = isBld ? baseAqi * 0.6 : computeCombinedAQI(pm, nox);
  }
}

// Physical transport & urban mitigation coefficients
const AQ_DT_ADV = 0.68;             // semi-Lagrangian advection step (s)
const AQ_PM25_EMIT_RATE = 2.65;     // street-canyon PM2.5 source rate (µg/m³ per step at full arterial load)
const AQ_NOX_EMIT_RATE = 5.80;      // street-canyon NOx source rate (ppb per step at full arterial load)
const AQ_DRY_DEP_OAK_PM = 0.165;    // Mature Oak Canopy dry leaf particulate deposition per step
const AQ_DRY_DEP_OAK_NOX = 0.062;   // Oak stomatal NOx uptake per step
const AQ_WET_SCAV_MIST_PM = 0.215;  // Evaporative Mist Plaza wet droplet PM2.5 washout per step
const AQ_WET_SCAV_MIST_NOX = 0.055; // Soluble NO2 wet scavenging per step
const AQ_DRY_DEP_GRASS_PM = 0.036;
const AQ_DRY_DEP_GRASS_NOX = 0.016;
const AQ_MAX_PM25 = 420.0;
const AQ_MAX_NOX = 1400.0;

/**
 * Advance coupled Eulerian semi-Lagrangian advection-diffusion-deposition air quality fields
 * driven directly by the live LBM wind velocity (uPhys, vPhys), vorticity/eddy diffusivity,
 * building canyon ventilation, and urban green/mist mitigation surfaces.
 */
export function stepAirQuality(solver, dtScale = 1.0) {
  const {
    nx,
    ny,
    n,
    cellSizeM,
    buildingHeight,
    groundType,
    canopyType,
    roofType,
    uPhys,
    vPhys,
    speed,
    vorticity,
    svf,
    wVel,
    downdraft,
    trafficEmission,
  } = solver;

  const pm = solver.pm25;
  const pmNext = solver.pm25Next;
  const nox = solver.nox;
  const noxNext = solver.noxNext;
  const aqi = solver.aqi;

  const level = normalizeTrafficLevel(solver.trafficLevel);
  const spec = TRAFFIC_LEVELS[level];
  const pmBg = spec.pm25Bg;
  const noxBg = spec.noxBg;
  const trafficMul = spec.multiplier;

  const dtAdv = AQ_DT_ADV * clamp(dtScale, 0.4, 1.5);
  const invCell = 1.0 / cellSizeM;
  const solarFrac = solver.solarPos ? clamp((solver.solarPos.ghi || 0) / 920.0, 0, 1.1) : 0.5;
  // Photochemical NOx decay increases modestly under sunny daytime UV
  const kChemNox = 0.014 + 0.018 * solarFrac;

  for (let y = 0; y < ny; y++) {
    const row = y * nx;
    for (let x = 0; x < nx; x++) {
      const idx = row + x;

      if (buildingHeight[idx] > 0) {
        pmNext[idx] = pmBg * 0.6;
        noxNext[idx] = noxBg * 0.6;
        aqi[idx] = pm25ToAQI(pmNext[idx]);
        continue;
      }

      // 1. Semi-Lagrangian back-trace along live LBM street-canyon wind velocity (u, v)
      const bx = x - uPhys[idx] * dtAdv * invCell;
      const by = y - vPhys[idx] * dtAdv * invCell;

      let pmAdv;
      let noxAdv;
      if (bx < 0.0 || bx > nx - 1.0 || by < 0.0 || by > ny - 1.0) {
        // Fresh upwind urban background air entering the district drives wind flushing
        pmAdv = pmBg;
        noxAdv = noxBg;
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

        // Zero-flux Neumann wall condition on solid building facades
        const p00 = buildingHeight[i00] > 0 ? pm[idx] : pm[i00];
        const p10 = buildingHeight[i10] > 0 ? pm[idx] : pm[i10];
        const p01 = buildingHeight[i01] > 0 ? pm[idx] : pm[i01];
        const p11 = buildingHeight[i11] > 0 ? pm[idx] : pm[i11];

        const n00 = buildingHeight[i00] > 0 ? nox[idx] : nox[i00];
        const n10 = buildingHeight[i10] > 0 ? nox[idx] : nox[i10];
        const n01 = buildingHeight[i01] > 0 ? nox[idx] : nox[i01];
        const n11 = buildingHeight[i11] > 0 ? nox[idx] : nox[i11];

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        pmAdv = p00 * w00 + p10 * w10 + p01 * w01 + p11 * w11;
        noxAdv = n00 * w00 + n10 * w10 + n01 * w01 + n11 * w11;
      }

      // 2. Turbulent eddy diffusivity (base molecular + Smagorinsky shear curl + wind turbulence)
      const locSpeed = speed[idx];
      const absVort = Math.abs(vorticity[idx]);
      const eddyDiff = clamp(0.055 + 0.085 * absVort + 0.008 * locSpeed, 0.045, 0.21);

      let sumPm = 0;
      let sumNox = 0;
      let countN = 0;
      let adjGreenRoofs = 0;
      let adjWalls = 0;
      let adjTrees = 0;
      let adjMist = 0;

      if (x > 0) {
        const ni = idx - 1;
        if (buildingHeight[ni] > 0) {
          adjWalls++;
          if (roofType[ni] === ROOF.GREEN_ROOF) adjGreenRoofs++;
        } else {
          sumPm += pm[ni];
          sumNox += nox[ni];
          countN++;
          if (canopyType[ni] === CANOPY.OAK_TREE) adjTrees++;
          if (groundType[ni] === GROUND.WATER_PLAZA) adjMist++;
        }
      }
      if (x < nx - 1) {
        const ni = idx + 1;
        if (buildingHeight[ni] > 0) {
          adjWalls++;
          if (roofType[ni] === ROOF.GREEN_ROOF) adjGreenRoofs++;
        } else {
          sumPm += pm[ni];
          sumNox += nox[ni];
          countN++;
          if (canopyType[ni] === CANOPY.OAK_TREE) adjTrees++;
          if (groundType[ni] === GROUND.WATER_PLAZA) adjMist++;
        }
      }
      if (y > 0) {
        const ni = idx - nx;
        if (buildingHeight[ni] > 0) {
          adjWalls++;
          if (roofType[ni] === ROOF.GREEN_ROOF) adjGreenRoofs++;
        } else {
          sumPm += pm[ni];
          sumNox += nox[ni];
          countN++;
          if (canopyType[ni] === CANOPY.OAK_TREE) adjTrees++;
          if (groundType[ni] === GROUND.WATER_PLAZA) adjMist++;
        }
      }
      if (y < ny - 1) {
        const ni = idx + nx;
        if (buildingHeight[ni] > 0) {
          adjWalls++;
          if (roofType[ni] === ROOF.GREEN_ROOF) adjGreenRoofs++;
        } else {
          sumPm += pm[ni];
          sumNox += nox[ni];
          countN++;
          if (canopyType[ni] === CANOPY.OAK_TREE) adjTrees++;
          if (groundType[ni] === GROUND.WATER_PLAZA) adjMist++;
        }
      }

      let pmNew = pmAdv;
      let noxNew = noxAdv;
      if (countN > 0) {
        pmNew += eddyDiff * (sumPm / countN - pm[idx]);
        noxNew += eddyDiff * (sumNox / countN - nox[idx]);
      }

      // Building-geometry canyon openness (exclude porous tree/sail shade so canopies do not mimic skyscraper walls)
      const cType = canopyType[idx];
      const bldgSvf = clamp(svf[idx] + (cType !== CANOPY.NONE ? 0.34 : 0.0), 0.12, 1.0);

      // 3. Arterial Traffic Emissions + Street-Canyon / Leeward Wake Trapping
      const em = trafficEmission[idx] * trafficMul;
      if (em > 0) {
        const stagBoost = clamp((2.6 - locSpeed) / 2.6, 0, 1);
        const canyonTrap = 1.0 + 0.78 * (1.0 - bldgSvf) + 0.48 * stagBoost;
        pmNew += em * AQ_PM25_EMIT_RATE * canyonTrap;
        noxNew += em * AQ_NOX_EMIT_RATE * canyonTrap;
      }

      // 4. Vertical Street-Canyon Ventilation & Turbulent Mixing with Clean Boundary Layer Aloft
      // High wind + open sky (high building SVF) + updrafts/downwash flush pollution;
      // deep stagnant leeward wakes behind tall skyscrapers trap pockets!
      const updraftVent = 0.009 * Math.max(0, wVel[idx]) + 0.013 * Math.abs(downdraft[idx]);
      const skyOpen = 0.30 + 0.70 * bldgSvf;
      const vVent = clamp((0.016 + 0.025 * locSpeed + updraftVent) * skyOpen, 0.008, 0.36);

      pmNew = pmNew + vVent * (pmBg - pmNew);
      noxNew = noxNew + vVent * (noxBg - noxNew);

      // 5. Physical Urban Mitigation Sinks:
      //    - Oak Tree Canopies: active dry leaf particulate interception + stomatal NOx uptake (+ overhanging crown halo)
      //    - Evaporative Mist Plazas: active wet droplet PM2.5 washout + soluble NO2 scavenging (+ drifting mist halo)
      //    - Park Turf & Living Green Roofs: secondary vegetative deposition
      let kSinkPm = 0.004; // mild gravitational settling
      let kSinkNox = kChemNox;

      if (cType === CANOPY.OAK_TREE) {
        kSinkPm += AQ_DRY_DEP_OAK_PM;
        kSinkNox += AQ_DRY_DEP_OAK_NOX;
      } else if (adjTrees > 0) {
        // Overhanging 8–10m mature oak foliage crown scrubs particulates along adjacent lane/sidewalk
        kSinkPm += 0.036 * Math.min(adjTrees, 2);
        kSinkNox += 0.014 * Math.min(adjTrees, 2);
      }

      if (groundType[idx] === GROUND.WATER_PLAZA) {
        kSinkPm += AQ_WET_SCAV_MIST_PM;
        kSinkNox += AQ_WET_SCAV_MIST_NOX;
      } else {
        if (groundType[idx] === GROUND.GRASS_PARK) {
          kSinkPm += AQ_DRY_DEP_GRASS_PM;
          kSinkNox += AQ_DRY_DEP_GRASS_NOX;
        }
        if (adjMist > 0) {
          // Fine evaporative mist plume drifting across adjacent plaza cells washes out aerosols
          kSinkPm += 0.044 * Math.min(adjMist, 2);
          kSinkNox += 0.012 * Math.min(adjMist, 2);
        }
      }

      if (adjGreenRoofs > 0 && adjWalls > 0) {
        const gFrac = adjGreenRoofs / adjWalls;
        kSinkPm += 0.020 * gFrac;
        kSinkNox += 0.010 * gFrac;
      }

      pmNew *= 1.0 - clamp(kSinkPm, 0, 0.44);
      noxNew *= 1.0 - clamp(kSinkNox, 0, 0.38);

      // Enforce strict non-negativity and upper stability bounds
      pmNew = clamp(Number.isFinite(pmNew) ? pmNew : pmBg, 0, AQ_MAX_PM25);
      noxNew = clamp(Number.isFinite(noxNew) ? noxNew : noxBg, 0, AQ_MAX_NOX);

      pmNext[idx] = pmNew;
      noxNext[idx] = noxNew;
    }
  }

  // Swap concentration buffers & update per-cell US EPA AQI
  solver.pm25 = pmNext;
  solver.pm25Next = pm;
  solver.nox = noxNext;
  solver.noxNext = nox;

  const pmCur = solver.pm25;
  const noxCur = solver.nox;
  for (let i = 0; i < n; i++) {
    if (buildingHeight[i] > 0) {
      aqi[i] = pm25ToAQI(pmCur[i]);
    } else {
      aqi[i] = computeCombinedAQI(pmCur[i], noxCur[i]);
    }
  }
}

/**
 * Compute city-wide street-level air quality KPIs (Mean/Peak PM2.5, NOx, and US EPA AQI).
 */
export function computeAirQualityStats(solver) {
  const { n, buildingHeight, pm25, nox, aqi } = solver;
  let streetCount = 0;
  let sumPm = 0;
  let maxPm = 0;
  let sumNox = 0;
  let maxNox = 0;
  let sumAqi = 0;
  let maxAqi = 0;

  for (let i = 0; i < n; i++) {
    if (buildingHeight[i] > 0) continue;
    streetCount++;
    const p = pm25[i];
    const nxv = nox[i];
    const aq = aqi[i];
    sumPm += p;
    if (p > maxPm) maxPm = p;
    sumNox += nxv;
    if (nxv > maxNox) maxNox = nxv;
    sumAqi += aq;
    if (aq > maxAqi) maxAqi = aq;
  }

  const denom = Math.max(streetCount, 1);
  const meanPm25 = sumPm / denom;
  const meanNox = sumNox / denom;
  const meanAqi = sumAqi / denom;
  const category = getAQICategory(meanAqi);
  const peakCategory = getAQICategory(maxAqi);

  return {
    meanPm25,
    maxPm25: maxPm,
    meanNox,
    maxNox,
    meanAqi,
    maxAqi,
    aqiCategory: category,
    peakAqiCategory: peakCategory,
    trafficLevel: normalizeTrafficLevel(solver.trafficLevel),
  };
}
