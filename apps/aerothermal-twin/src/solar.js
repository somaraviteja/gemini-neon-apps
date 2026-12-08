/**
 * Authentic Solar Ephemeris, Dynamic 3D Cast Shadows, Sky View Factor (SVF),
 * Urban Surface Energy Balance, Mean Radiant Temperature (MRT), and
 * Pedestrian-Level UTCI (Universal Thermal Climate Index) module.
 */

import { CANOPY, CANOPY_PROPS, GROUND, GROUND_PROPS, ROOF, ROOF_PROPS } from './constants.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Compute authentic solar position & clear-sky irradiance from latitude,
 * day-of-year (1..365), and local solar hour (0..24).
 *
 * Grid convention: +x = East, +y = South, +z = Up.
 * Azimuth convention: 0° = North, 90° = East, 180° = South, 270° = West.
 */
export function computeSolarPosition({ latitude = 33.45, dayOfYear = 172, solarHour = 14.5 }) {
  const latRad = clamp(latitude, -89.5, 89.5) * DEG2RAD;
  const h = ((solarHour % 24) + 24) % 24;

  // Cooper / Spencer solar declination (degrees)
  const declDeg = 23.44 * Math.sin((2 * Math.PI / 365) * (284 + dayOfYear));
  const declRad = declDeg * DEG2RAD;

  // Solar hour angle: negative in morning (East), 0 at solar noon, positive afternoon (West)
  const hourAngleRad = (h - 12.0) * 15.0 * DEG2RAD;

  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinDecl = Math.sin(declRad);
  const cosDecl = Math.cos(declRad);
  const cosH = Math.cos(hourAngleRad);
  const sinH = Math.sin(hourAngleRad);

  const sinEl = clamp(sinLat * sinDecl + cosLat * cosDecl * cosH, -1, 1);
  const elevationRad = Math.asin(sinEl);
  const elevationDeg = elevationRad * RAD2DEG;

  // Sun unit vector in ENU (East, North, Up)
  const sunEast = -cosDecl * sinH;
  const sunNorth = sinDecl * cosLat - cosDecl * sinLat * cosH;
  const sunUp = sinEl;

  let azimuthRad = Math.atan2(sunEast, sunNorth);
  if (azimuthRad < 0) azimuthRad += 2 * Math.PI;
  const azimuthDeg = azimuthRad * RAD2DEG;

  // Grid vector pointing TOWARD sun (+x = East, +y = South, +z = Up)
  const sunX = sunEast;
  const sunY = -sunNorth;
  const sunZ = sunUp;

  // Clear-sky solar irradiance (Meinel / Kasten-Young air mass)
  let dni = 0;
  let dhi = 0;
  let directHorizontal = 0;
  let ghi = 0;

  if (elevationDeg > 0) {
    const i0 = 1361 * (1 + 0.033 * Math.cos((2 * Math.PI * dayOfYear) / 365));
    const airMass = 1.0 / (sinEl + 0.50572 * Math.pow(elevationDeg + 6.07995, -1.6364));
    dni = i0 * Math.pow(0.7, Math.pow(Math.min(airMass, 38), 0.678));
    directHorizontal = dni * sinEl;
    dhi = 0.115 * i0 * Math.pow(sinEl, 0.62);
    ghi = directHorizontal + dhi;
  }

  return {
    solarHour: h,
    declinationDeg: declDeg,
    elevationRad,
    elevationDeg,
    azimuthRad,
    azimuthDeg,
    sunX,
    sunY,
    sunZ,
    dni,
    dhi,
    directHorizontal,
    ghi,
    isDay: elevationDeg > 0,
  };
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Format calendar day-of-year (1..365) as human-readable "Mon DD" (e.g., 172 -> "Jun 21").
 */
export function formatDayOfYear(dayOfYear) {
  let d = Math.round(dayOfYear);
  d = ((d - 1) % 365 + 365) % 365 + 1;
  for (let m = 0; m < 12; m++) {
    if (d <= MONTH_DAYS[m]) {
      return `${MONTH_NAMES[m]} ${d}`;
    }
    d -= MONTH_DAYS[m];
  }
  return 'Dec 31';
}

/**
 * Seasonal Solstice & Heatwave Climate Scenario Matrix (M11).
 */
export const CLIMATE_SCENARIOS = {
  summer: {
    id: 'summer',
    short: 'Summer',
    name: 'Summer Solstice',
    dayOfYear: 172,
    dateLabel: 'Jun 21',
    ambientOffsetC: 0.0,
    thermalStorageC: 0.0,
    diurnalRangeMul: 1.0,
    windMul: 1.0,
    humidityOffsetPct: 0.0,
    skyCoolingMul: 1.0,
    accent: '#f59e0b',
    badge: 'Solstice UHI',
    desc: 'Jun 21 · High solar altitude & intense urban heat island',
  },
  heat_dome: {
    id: 'heat_dome',
    short: 'Heat Dome',
    name: 'Extreme Heat Dome (Day 5)',
    dayOfYear: 205,
    dateLabel: 'Jul 24',
    ambientOffsetC: 0.0,
    thermalStorageC: 6.5,
    diurnalRangeMul: 0.68,
    windMul: 0.42,
    minWindMs: 1.1,
    maxWindMs: 3.8,
    humidityOffsetPct: 6.0,
    skyCoolingMul: 0.62,
    accent: '#f43f5e',
    badge: '+6.5°C Heat Dome',
    desc: 'Day 5 heatwave · +6.5°C nocturnal thermal storage & stagnant wind',
  },
  equinox: {
    id: 'equinox',
    short: 'Equinox',
    name: 'Equinox Mild',
    dayOfYear: 79,
    dateLabel: 'Mar 20',
    ambientOffsetC: -12.5,
    thermalStorageC: 0.0,
    diurnalRangeMul: 0.92,
    windMul: 0.90,
    humidityOffsetPct: -4.0,
    skyCoolingMul: 1.0,
    accent: '#10b981',
    badge: 'Balanced Mild',
    desc: 'Mar 20 · Balanced solar elevation & comfortable courtyard climate',
  },
  winter: {
    id: 'winter',
    short: 'Winter',
    name: 'Winter Solstice Wind-Chill',
    dayOfYear: 355,
    dateLabel: 'Dec 21',
    ambientOffsetC: -38.5,
    maxPeakAmbientC: -2.5,
    minPeakAmbientC: -14.0,
    thermalStorageC: 0.0,
    diurnalRangeMul: 0.72,
    windMul: 1.40,
    minWindMs: 6.4,
    maxWindMs: 13.5,
    humidityOffsetPct: -10.0,
    skyCoolingMul: 1.08,
    accent: '#60a5fa',
    badge: 'Arctic Wind-Chill',
    desc: 'Dec 21 · Low winter sun, long canyon shadows & Venturi cold-stress',
  },
};

export const CLIMATE_SCENARIO_ORDER = ['summer', 'heat_dome', 'equinox', 'winter'];

export function listClimateScenarios() {
  return CLIMATE_SCENARIO_ORDER.map((id) => CLIMATE_SCENARIOS[id]);
}

/**
 * Resolve concrete atmospheric parameters for a climate scenario applied to a city's base summer climate.
 */
export function resolveClimateScenario(scenarioId, baseClimate = {}) {
  const sc = CLIMATE_SCENARIOS[scenarioId] || CLIMATE_SCENARIOS.summer;
  const basePeak = baseClimate.peakAmbientC ?? 36.0;
  const baseRange = baseClimate.diurnalRangeC ?? 11.0;
  const baseWind = baseClimate.windSpeedMs ?? 5.0;
  const baseHum = baseClimate.humidityPct ?? 35.0;

  let peakAmbientC = basePeak + sc.ambientOffsetC;
  if (sc.maxPeakAmbientC !== undefined) peakAmbientC = Math.min(peakAmbientC, sc.maxPeakAmbientC);
  if (sc.minPeakAmbientC !== undefined) peakAmbientC = Math.max(peakAmbientC, sc.minPeakAmbientC);

  let windSpeedMs = baseWind * sc.windMul;
  if (sc.minWindMs !== undefined) windSpeedMs = Math.max(windSpeedMs, sc.minWindMs);
  if (sc.maxWindMs !== undefined) windSpeedMs = Math.min(windSpeedMs, sc.maxWindMs);
  windSpeedMs = clamp(windSpeedMs, 0.5, 16.0);

  return {
    climateScenario: sc.id,
    dayOfYear: sc.dayOfYear,
    peakAmbientC,
    diurnalRangeC: clamp(baseRange * sc.diurnalRangeMul, 4.0, 18.0),
    windSpeedMs,
    humidityPct: clamp(baseHum + sc.humidityOffsetPct, 10, 95),
    thermalStorageC: sc.thermalStorageC,
    skyCoolingMul: sc.skyCoolingMul,
  };
}

/**
 * Diurnal ambient air temperature curve peaking around 15:00 local solar time,
 * incorporating optional multi-day heatwave nocturnal thermal-mass storage.
 */
export function computeDiurnalAmbientTemp(peakAmbientC, solarHour, diurnalRangeC = 11.0, thermalStorageC = 0.0) {
  const h = ((solarHour % 24) + 24) % 24;
  const phase = (2 * Math.PI * (h - 15.0)) / 24.0;
  const nightFrac = 0.5 * (1.0 - Math.cos(phase));
  const nocturnalRetention = thermalStorageC > 0 ? thermalStorageC * 0.25 * nightFrac : 0.0;
  return peakAmbientC + thermalStorageC + nocturnalRetention - diurnalRangeC * nightFrac;
}

/**
 * Compute geometric Sky View Factor (SVF) for every grid cell from surrounding
 * building heights and overhead tree/sail canopy occlusion.
 */
export function computeSkyViewFactor(buildingHeight, canopyType, nx, ny, cellSizeM, outSvf) {
  const svf = outSvf || new Float32Array(nx * ny);
  // 8 compass directions
  const dirs = [
    [1, 0],
    [0.7071, 0.7071],
    [0, 1],
    [-0.7071, 0.7071],
    [-1, 0],
    [-0.7071, -0.7071],
    [0, -1],
    [0.7071, -0.7071],
  ];
  const maxSteps = 14;

  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const idx = y * nx + x;
      const h0 = buildingHeight[idx];
      let sumCos2 = 0;

      for (let d = 0; d < 8; d++) {
        const dx = dirs[d][0];
        const dy = dirs[d][1];
        let maxTan = 0;

        for (let s = 1; s <= maxSteps; s++) {
          const sx = Math.round(x + dx * s);
          const sy = Math.round(y + dy * s);
          if (sx < 0 || sx >= nx || sy < 0 || sy >= ny) break;
          const sIdx = sy * nx + sx;
          let obsH = buildingHeight[sIdx];
          if (obsH <= 0 && canopyType[sIdx] === CANOPY.OAK_TREE) {
            obsH = CANOPY_PROPS[CANOPY.OAK_TREE].heightM * 0.7;
          }
          const dh = obsH - h0;
          if (dh > 0) {
            const tanAngle = dh / (s * cellSizeM);
            if (tanAngle > maxTan) maxTan = tanAngle;
          }
        }
        // cos^2(atan(t)) = 1 / (1 + t^2)
        sumCos2 += 1.0 / (1.0 + maxTan * maxTan);
      }

      let val = sumCos2 * 0.125;
      // Overhead tree or shade sail reduces local sky view
      if (h0 <= 0) {
        const c = canopyType[idx];
        if (c === CANOPY.OAK_TREE) val *= 0.42;
        else if (c === CANOPY.SHADE_SAIL) val *= 0.35;
      }
      svf[idx] = clamp(val, 0.12, 1.0);
    }
  }
  return svf;
}

/**
 * Ray-march 3D cast shadows from buildings, trees, and shade sails onto every cell.
 * Returns shadow factor in [0, 1] where 0 = full direct sun, 1 = full shadow.
 */
export function computeCastShadows(buildingHeight, canopyType, nx, ny, solarPos, cellSizeM, outShadow) {
  const shadow = outShadow || new Float32Array(nx * ny);

  if (solarPos.elevationDeg <= 0.5) {
    shadow.fill(1.0);
    return shadow;
  }

  const horizLen = Math.hypot(solarPos.sunX, solarPos.sunY);
  const stepDirX = horizLen > 1e-5 ? solarPos.sunX / horizLen : 0;
  const stepDirY = horizLen > 1e-5 ? solarPos.sunY / horizLen : 0;
  const tanEl = Math.tan(Math.max(solarPos.elevationRad, 0.03));

  // Find max height to bound ray march length
  let maxH = 12;
  for (let i = 0; i < buildingHeight.length; i++) {
    if (buildingHeight[i] > maxH) maxH = buildingHeight[i];
  }
  const maxSteps = Math.min(64, Math.ceil(maxH / (cellSizeM * tanEl)) + 2);
  const stepInc = 0.75;

  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const idx = y * nx + x;
      const baseH = buildingHeight[idx];
      let sh = 0.0;

      // Overhead direct shading from tree or shade sail on street level
      if (baseH <= 0) {
        const c = canopyType[idx];
        if (c === CANOPY.OAK_TREE) sh = Math.max(sh, CANOPY_PROPS[CANOPY.OAK_TREE].shadeFraction);
        else if (c === CANOPY.SHADE_SAIL) sh = Math.max(sh, CANOPY_PROPS[CANOPY.SHADE_SAIL].shadeFraction);
      }

      if (sh < 0.99 && horizLen > 1e-4) {
        for (let s = stepInc; s <= maxSteps; s += stepInc) {
          const sx = Math.round(x + stepDirX * s);
          const sy = Math.round(y + stepDirY * s);
          if (sx < 0 || sx >= nx || sy < 0 || sy >= ny) break;
          if (sx === x && sy === y) continue;

          const rayZ = baseH + s * cellSizeM * tanEl;
          const sIdx = sy * nx + sx;
          const bH = buildingHeight[sIdx];

          if (bH > rayZ) {
            // Soft penumbra over top 1.2m of obstacle edge
            const penumbra = clamp((bH - rayZ) / 1.4, 0.35, 1.0);
            if (penumbra > sh) sh = penumbra;
            if (sh >= 0.99) break;
          } else if (baseH <= 0 && bH <= 0) {
            const c = canopyType[sIdx];
            if (c !== CANOPY.NONE) {
              const cH = CANOPY_PROPS[c].heightM;
              if (cH > rayZ && rayZ > 2.0) {
                const cShade = CANOPY_PROPS[c].shadeFraction * 0.85;
                if (cShade > sh) sh = cShade;
              }
            }
          }
        }
      }

      shadow[idx] = clamp(sh, 0, 1);
    }
  }
  return shadow;
}

/**
 * Compute surface temperature, Mean Radiant Temperature (MRT), and UTCI
 * for a single cell given environmental parameters.
 */
export function computeCellEnergyAndUTCI({
  airTempC,
  windSpeedMs,
  humidityPct,
  solarPos,
  shadow,
  svf,
  groundType,
  canopyType,
  buildingHeightM,
  roofType,
  thermalStorageC = 0.0,
  skyCoolingMul = 1.0,
}, out = null) {
  const isBuilding = buildingHeightM > 0;
  const gProps = GROUND_PROPS[groundType] || GROUND_PROPS[GROUND.ASPHALT];
  const cProps = CANOPY_PROPS[canopyType] || CANOPY_PROPS[CANOPY.NONE];
  const rProps = ROOF_PROPS[roofType] || ROOF_PROPS[ROOF.STANDARD];

  const albedo = isBuilding ? rProps.albedo : gProps.albedo;
  // Evapotranspiration & mist cooling naturally damp in freezing winter air AND near saturation (wet-bulb depression limit)
  const localRh = clamp(Number.isFinite(humidityPct) ? humidityPct : 35.0, 5.0, 100.0);
  const evapTempScale = clamp(airTempC / 14.0, 0.08, 1.0);
  const evapRhScale = clamp((100.0 - localRh) / 68.0, 0.14, 1.18);
  const evapW = (isBuilding ? rProps.evapCoolW : (gProps.evapCoolW + cProps.evapCoolW * 0.65)) * evapTempScale * evapRhScale;

  const sunlitFrac = 1.0 - shadow;
  const directHoriz = solarPos.directHorizontal * sunlitFrac;
  const diffuseHoriz = solarPos.dhi * svf;
  const totalIncident = directHoriz + diffuseHoriz;
  const absorbedShortwave = (1.0 - albedo) * totalIncident;

  // Multi-day heatwave thermal-mass release from sun-soaked asphalt, masonry, and roofs
  const massFactor = isBuilding ? (roofType === ROOF.GREEN_ROOF ? 0.35 : 0.95) : gProps.heatFactor;
  const storedFluxW = thermalStorageC > 0
    ? thermalStorageC * (12.0 + (isBuilding ? 0.8 : gProps.thermalMass) * 14.0) * massFactor
    : 0.0;

  // Convective heat transfer coefficient (Jürges formula) + linearized longwave + substrate conduction
  const hConv = 6.2 + 4.2 * Math.pow(Math.max(windSpeedMs, 0.25), 0.78);
  const hRad = 6.2;
  const hGround = isBuilding ? 9.5 : (9.0 + gProps.thermalMass * 5.0);

  // Nighttime longwave sky cooling (stronger when SVF is high; suppressed under stagnant heat dome)
  const skyCoolingW = 55.0 * svf * (1.0 - 0.35 * (localRh / 100)) * skyCoolingMul;

  // Surface equilibrium temperature delta relative to local air temp
  let dTsurf = (absorbedShortwave + storedFluxW - evapW - skyCoolingW) / (hConv + hRad + hGround);

  // Water bodies have high thermal inertia and cool strongly via evaporation in arid air (damped near saturation)
  if (!isBuilding && groundType === GROUND.WATER_PLAZA) {
    dTsurf = airTempC < 4.0
      ? clamp(dTsurf * 0.25 + (2.0 - airTempC) * 0.15, -3.5, 3.5)
      : clamp(dTsurf * 0.32 - 3.6 * clamp(evapRhScale, 0.22, 1.15), -8.5, 1.5);
  } else {
    const maxDTsurf = thermalStorageC > 0 ? 24.5 + Math.min(thermalStorageC * 0.35, 2.5) : 24.5;
    dTsurf = clamp(dTsurf, -6.5, maxDTsurf);
  }

  const surfaceTempC = airTempC + dTsurf;

  // Pedestrian Mean Radiant Temperature (MRT) at 1.5m standing human height
  // Human projected area factor fp for standing cylinder/ellipsoid
  const elRad = Math.max(solarPos.elevationRad, 0.05);
  const fp = solarPos.isDay ? (0.308 * Math.cos(elRad * (0.998 - (elRad * elRad) / 50000))) : 0;
  const humanAbsorp = 0.70; // shortwave absorptance of clothed pedestrian

  const directBodyW = solarPos.isDay ? solarPos.dni * fp * sunlitFrac * humanAbsorp : 0;
  const diffuseSkyW = 0.45 * diffuseHoriz * humanAbsorp;
  const reflectedGroundW = 0.35 * totalIncident * albedo * humanAbsorp * (isBuilding ? 0.25 : 0.42);
  const shortwaveGainK = (directBodyW + diffuseSkyW + reflectedGroundW) / 9.2;

  // Longwave radiative environment: blend of ground surface, surrounding facades, and cool sky
  const skyTempC = airTempC - 14.0 * (1.0 - 0.3 * (humidityPct / 100)) * skyCoolingMul;
  const wallHeatRetention = thermalStorageC > 0 ? thermalStorageC * 0.32 * (1.0 - svf * 0.5) : 0.0;
  const wallTempC = airTempC + 0.42 * Math.max(0, dTsurf) * (1.0 - svf * 0.45) + wallHeatRetention;
  const lwMeanTempC =
    0.46 * surfaceTempC +
    0.28 * svf * skyTempC +
    (0.54 - 0.28 * svf) * wallTempC;

  // Canopy overhead blocks sky loss and substitutes cool shaded foliage/sail temperature
  let mrtC = lwMeanTempC + shortwaveGainK;
  if (!isBuilding && canopyType === CANOPY.OAK_TREE) {
    const foliageTemp = airTempC - 1.5 * evapTempScale;
    mrtC = mrtC * 0.52 + foliageTemp * 0.48;
  } else if (!isBuilding && canopyType === CANOPY.SHADE_SAIL) {
    const sailTemp = airTempC + 2.0 * (solarPos.ghi / 950);
    mrtC = mrtC * 0.60 + sailTemp * 0.40;
  }

  const utciC = computeUTCI(airTempC, mrtC, windSpeedMs, humidityPct);

  if (out) {
    out.surfaceTempC = surfaceTempC;
    out.mrtC = mrtC;
    out.utciC = utciC;
    return out;
  }
  return {
    surfaceTempC,
    mrtC,
    utciC,
  };
}

/**
 * Calibrated Universal Thermal Climate Index (UTCI) approximation in °C
 * based on Bröde et al. (2012) Fiala multi-node thermal comfort response,
 * spanning both Arctic winter wind-chill (<-25°C) and extreme heat domes (>50°C).
 *
 * @param {number} taC Air temperature (°C)
 * @param {number} tmrtC Mean radiant temperature (°C)
 * @param {number} vaMs Street-level wind speed at ~1.5m (m/s)
 * @param {number} rhPct Relative humidity (0..100%)
 * @returns {number} UTCI equivalent "feels-like" temperature (°C)
 */
export function computeUTCI(taC, tmrtC, vaMs, rhPct) {
  const ta = clamp(taC, -40, 56);
  const dTmrt = clamp(tmrtC - ta, -30, 58);
  // Convert pedestrian 1.5m wind speed to 10m UTCI reference height
  const v10 = clamp(Math.max(vaMs, 0.2) * 1.35, 0.5, 17.0);
  const rh = clamp(rhPct, 5, 100);

  // Saturation vapor pressure (hPa) -> actual vapor pressure pa (kPa)
  const esHpa = 6.1094 * Math.exp((17.625 * ta) / (ta + 243.04));
  const paKpa = (rh / 100) * esHpa * 0.1;

  // Radiant load contribution (attenuated modestly by convective wind shedding)
  const radWindFactor = 1.0 / (1.0 + 0.055 * (v10 - 0.5));
  const radOffset = (0.255 * dTmrt + 0.0012 * dTmrt * Math.abs(dTmrt)) * radWindFactor;

  // Wind cooling effect (strongest when air is below skin temp ~34°C; still cools radiant stress above)
  const skinDiff = Math.max(0, 35.5 - ta);
  const windCool = -0.34 * Math.pow(v10 - 0.5, 0.68) * (0.28 + 0.058 * skinDiff);
  // Enhanced Bröde-Fiala convective wind-chill in cold air (activates smoothly below 12°C; 0 in warm regimes)
  const coldDeficit = Math.max(0, 12.0 - ta);
  const coldWindChill = coldDeficit > 0
    ? -0.22 * coldDeficit * Math.pow(Math.max(0, v10 - 0.5), 0.58)
    : 0.0;
  // Extra mild convective relief when strong wind blows across high-radiation surfaces
  const radConvectiveRelief = dTmrt > 4 ? -0.045 * Math.sqrt(v10) * Math.min(dTmrt, 35) : 0;

  // Humidity heat-stress penalty (activates above physiological ~1.55 kPa / ~13.5°C dew point in warm air)
  const warmWeight = clamp((ta - 20.0) / 16.0, 0, 1.35);
  const humidOffset = Math.max(0, paKpa - 1.55) * (2.05 * warmWeight + 0.032 * Math.max(0, dTmrt));

  // Very dry heat slight evaporative comfort advantage
  const dryRelief = ta > 26 && paKpa < 1.1 ? -0.45 * (1.1 - paKpa) : 0;

  return ta + radOffset + windCool + coldWindChill + radConvectiveRelief + humidOffset + dryRelief;
}

/**
 * Return standard UTCI thermal stress category metadata spanning
 * Extreme Cold Stress (<-25°C) through No Thermal Stress (9..26°C) to Extreme Heat (>=46°C).
 */
export function getUTCIStressCategory(utciC) {
  if (utciC >= 46) return { label: 'Extreme Heat Stress', short: 'Extreme Heat', color: '#ff4d7d', kind: 'heat' };
  if (utciC >= 38) return { label: 'Very Strong Heat', short: 'Very Strong Heat', color: '#ff6b2b', kind: 'heat' };
  if (utciC >= 32) return { label: 'Strong Heat Stress', short: 'Strong Heat', color: '#f59e0b', kind: 'heat' };
  if (utciC >= 26) return { label: 'Moderate Heat', short: 'Moderate Heat', color: '#eab308', kind: 'heat' };
  if (utciC >= 9) return { label: 'No Thermal Stress', short: 'No Thermal Stress', color: '#10b981', kind: 'neutral' };
  if (utciC >= 0) return { label: 'Slight Cold Stress', short: 'Slight Cold', color: '#38bdf8', kind: 'cold' };
  if (utciC >= -13) return { label: 'Moderate Cold Stress', short: 'Moderate Cold', color: '#60a5fa', kind: 'cold' };
  if (utciC >= -25) return { label: 'Strong Cold Stress', short: 'Strong Cold', color: '#818cf8', kind: 'cold' };
  return { label: 'Extreme Cold Stress', short: 'Extreme Cold Stress', color: '#c4b5fd', kind: 'cold' };
}

export function cToF(c) {
  return c * 1.8 + 32;
}

export function formatTemp(c, unit = 'C', showSign = false) {
  const val = unit === 'F' ? cToF(c) : c;
  const sign = showSign && val > 0.05 ? '+' : '';
  return `${sign}${val.toFixed(1)}°${unit}`;
}

export function formatDeltaTemp(dc, unit = 'C') {
  const val = unit === 'F' ? dc * 1.8 : dc;
  const sign = val > 0.05 ? '+' : '';
  return `${sign}${val.toFixed(1)}°${unit}`;
}

export function formatSolarHour(hour) {
  const h = ((hour % 24) + 24) % 24;
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
