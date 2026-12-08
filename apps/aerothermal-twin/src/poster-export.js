/**
 * High-Resolution Architectural Report & SVG/PNG Poster Exporter (Milestone M20).
 *
 * Generates publication-grade urban microclimate engineering deliverables 100% offline
 * with ZERO external font, CDN, or network URL dependencies:
 *  - exportClimatePosterSvg()      : 1600x1000 self-contained vector SVG poster
 *                                    (Dark Obsidian Presentation & Light Architectural Print themes)
 *  - exportClimatePosterPng()      : 2x high-resolution PNG showcase compositing the live 3D
 *                                    isometric canvas with engineering title banner, colorbar & KPI strip
 *  - exportClimateReportMarkdown() : Complete executive Markdown engineering audit report
 *  - exportClimateReportJson()     : Structured machine-readable JSON audit report
 */

import { CANOPY, CELL_SIZE_M, GROUND, ROOF } from './constants.js';
import {
  CLIMATE_SCENARIOS,
  clamp,
  formatDayOfYear,
  formatDeltaTemp,
  formatSolarHour,
  formatTemp,
  getUTCIStressCategory,
} from './solar.js';
import { TRAFFIC_LEVELS, getAQICategory, normalizeTrafficLevel } from './airquality.js';
import { getHumidityCategory } from './humidity.js';
import { CELL_AREA_M2, computeCoolingEconomics, formatCurrencyCompact } from './economics.js';
import { DIURNAL_STRESS_BANDS, computeDiurnalProfile } from './diurnal.js';
import { computePedestrianRoutes, formatWalkTime, getDefaultRouteEndpoints } from './routing.js';
import {
  buildAqiLegendSpec,
  buildRhLegendSpec,
  buildThermalLegendSpec,
  sampleAqiRGB,
  sampleRhRGB,
  sampleUtciRGB,
} from './renderer.js';

export const POSTER_WIDTH = 1600;
export const POSTER_HEIGHT = 1000;

export const POSTER_THEMES = {
  dark: {
    id: 'dark',
    label: 'Dark Obsidian',
    sheetBg: '#060a14',
    sheetBgAlt: '#0a1222',
    cardBg: '#0c1426',
    cardBgInner: '#101b32',
    mapBg: '#08101f',
    borderOuter: '#223554',
    borderInner: '#192944',
    borderAccent: '#38bdf8',
    gridLine: 'rgba(148,179,214,0.14)',
    textPrimary: '#f1f5f9',
    textSecondary: '#94a3b8',
    textMuted: '#64748b',
    accentCyan: '#38bdf8',
    accentEmerald: '#34d399',
    accentAmber: '#fbbf24',
    accentCoral: '#fb7185',
    accentIndigo: '#818cf8',
    bldgBase: '#1b263c',
    bldgTall: '#334666',
    bldgStroke: '#47618a',
    bldgShadow: '#03060d',
    greenRoofFill: '#4d7c0f',
    greenRoofStroke: '#a3e635',
    treeFill: '#10b981',
    treeStroke: '#065f46',
    treeHi: '#6ee7b7',
    sailFill: '#f59e0b',
    sailStroke: '#fef3c7',
    waterStroke: '#7dd3fc',
    windStroke: '#e0f2fe',
    comfortBand: 'rgba(16,185,129,0.13)',
    savedFill: 'rgba(52,211,153,0.22)',
    playhead: '#fbbf24',
    routeShort: '#fb7185',
    routeCool: '#22d3ee',
  },
  print: {
    id: 'print',
    label: 'Light Print',
    sheetBg: '#f6f4ef',
    sheetBgAlt: '#edeae2',
    cardBg: '#ffffff',
    cardBgInner: '#f8fafc',
    mapBg: '#ece9e1',
    borderOuter: '#94a3b8',
    borderInner: '#cbd5e1',
    borderAccent: '#0284c7',
    gridLine: 'rgba(71,85,105,0.16)',
    textPrimary: '#0f172a',
    textSecondary: '#334155',
    textMuted: '#64748b',
    accentCyan: '#0284c7',
    accentEmerald: '#059669',
    accentAmber: '#d97706',
    accentCoral: '#e11d48',
    accentIndigo: '#4f46e5',
    bldgBase: '#cbd5e1',
    bldgTall: '#64748b',
    bldgStroke: '#334155',
    bldgShadow: '#94a3b8',
    greenRoofFill: '#65a30d',
    greenRoofStroke: '#3f6212',
    treeFill: '#10b981',
    treeStroke: '#047857',
    treeHi: '#a7f3d0',
    sailFill: '#f59e0b',
    sailStroke: '#78350f',
    waterStroke: '#0369a1',
    windStroke: '#0f172a',
    comfortBand: 'rgba(5,150,105,0.12)',
    savedFill: 'rgba(5,150,105,0.20)',
    playhead: '#d97706',
    routeShort: '#e11d48',
    routeCool: '#0284c7',
  },
};

const POSTER_FONT_SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const POSTER_FONT_MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

function _posterEscXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function _posterCompassCardinal(deg) {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx];
}

function _posterNormalizeLayer(layer) {
  const key = String(layer || 'utci').toLowerCase().trim();
  if (key === 'aqi' || key === 'pm25') return 'aqi';
  if (key === 'humidity' || key === 'rh') return 'humidity';
  return 'utci';
}

function _posterRgbHex(r, g, b) {
  const cr = clamp(Math.round(r), 0, 255).toString(16).padStart(2, '0');
  const cg = clamp(Math.round(g), 0, 255).toString(16).padStart(2, '0');
  const cb = clamp(Math.round(b), 0, 255).toString(16).padStart(2, '0');
  return `#${cr}${cg}${cb}`;
}

function _posterFmtSigned(val, decimals = 1, suffix = '') {
  const v = Number.isFinite(val) ? val : 0;
  const sign = v > 0.0005 ? '+' : '';
  return `${sign}${v.toFixed(decimals)}${suffix}`;
}

function _posterFmtNum(val, decimals = 1) {
  const v = Number.isFinite(val) ? val : 0;
  return v.toFixed(decimals);
}

function _posterResolveRoute(solver, options = {}) {
  if (options.routeData && typeof options.routeData === 'object') {
    return options.routeData;
  }
  if (options.includeRoute === false) {
    return null;
  }
  let start = options.routeStart || null;
  let end = options.routeEnd || null;
  if (!start || !end) {
    const def = getDefaultRouteEndpoints(solver.presetId || 'phoenix', solver);
    start = def.start;
    end = def.end;
  }
  if (!start || !end) return null;
  return computePedestrianRoutes(solver, start, end);
}

/**
 * Assemble a complete, consistent urban microclimate engineering snapshot
 * shared by the Vector SVG Poster, 2x PNG Showcase, Markdown Report, and JSON Audit.
 */
export function collectClimateReportSnapshot(solver, baselineSolver = null, options = {}) {
  const unit = options.unit === 'F' ? 'F' : 'C';
  const layer = _posterNormalizeLayer(options.layer);
  const themeKey = options.theme === 'print' ? 'print' : 'dark';
  const theme = POSTER_THEMES[themeKey];

  const baseRef = baselineSolver || solver;
  const currentStats = options.currentStats || solver.computeStats();
  const baselineStats =
    options.baselineStats ||
    (baselineSolver && typeof baselineSolver.computeStats === 'function'
      ? baselineSolver.computeStats()
      : currentStats);

  const economics =
    options.economics ||
    computeCoolingEconomics(solver, baseRef, {
      currentStats,
      baselineStats,
    });

  const diurnal =
    options.diurnalProfile ||
    computeDiurnalProfile(solver, baselineSolver, {
      baselineSeries: options.baselineDiurnalSeries || undefined,
    });

  const route = _posterResolveRoute(solver, options);

  const scenarioId = solver.climateScenario || 'summer';
  const scenarioSpec = CLIMATE_SCENARIOS[scenarioId] || CLIMATE_SCENARIOS.summer;
  const trafficId = normalizeTrafficLevel(solver.trafficLevel);
  const trafficSpec = TRAFFIC_LEVELS[trafficId] || TRAFFIC_LEVELS.rush;
  const solarPos = solver.solarPos || { elevationDeg: 0, azimuthDeg: 180, ghi: 0, isDay: false };

  const lat = Number.isFinite(solver.latitude) ? solver.latitude : 33.45;
  const latLabel = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}`;
  const dateLabel = formatDayOfYear(solver.dayOfYear || 172);
  const solarHour = Number.isFinite(solver.solarHour) ? solver.solarHour : 14.5;
  const solarHourLabel = formatSolarHour(solarHour);
  const windDirDeg = Number.isFinite(solver.windDirDeg) ? Math.round(((solver.windDirDeg % 360) + 360) % 360) : 270;
  const windCardinal = _posterCompassCardinal(windDirDeg);
  const windSpeedMs = Number.isFinite(solver.windSpeedMs) ? solver.windSpeedMs : 4.0;
  const ambientRhPct = Number.isFinite(solver.humidityPct) ? solver.humidityPct : currentStats.ambientRh || 35;

  const cityMeta = {
    id: (options.cityMeta && options.cityMeta.id) || solver.presetId || 'urban_district',
    name: (options.cityMeta && options.cityMeta.name) || options.districtName || 'Urban Microclimate District',
    shortName: (options.cityMeta && options.cityMeta.shortName) || options.districtName || 'Urban District',
    tagline: (options.cityMeta && options.cityMeta.tagline) || '',
  };

  const cellSizeM = solver.cellSizeM || CELL_SIZE_M;
  const deltas = {
    meanUtciDeltaC: currentStats.meanUtci - baselineStats.meanUtci,
    peakUtciDeltaC: currentStats.maxUtci - baselineStats.maxUtci,
    meanAirDeltaC: currentStats.meanAirTemp - baselineStats.meanAirTemp,
    meanAqiDelta: currentStats.meanAqi - baselineStats.meanAqi,
    meanPm25Delta: currentStats.meanPm25 - baselineStats.meanPm25,
    meanNoxDelta: currentStats.meanNox - baselineStats.meanNox,
    meanRhDelta: currentStats.meanRh - baselineStats.meanRh,
    meanWetBulbDeltaC: currentStats.meanWetBulb - baselineStats.meanWetBulb,
    canopyGainPct: currentStats.canopyCoverPct - baselineStats.canopyCoverPct,
    ventilationDelta: currentStats.ventilationIndex - baselineStats.ventilationIndex,
  };

  const stressCategory = getUTCIStressCategory(currentStats.meanUtci);
  const peakStressCategory = getUTCIStressCategory(currentStats.maxUtci);
  const aqiCategory = currentStats.aqiCategory || getAQICategory(currentStats.meanAqi);
  const humidityCategory = currentStats.humidityCategory || getHumidityCategory(currentStats.meanRh, currentStats.meanWetBulb);

  return {
    unit,
    layer,
    themeKey,
    theme,
    cityMeta,
    environment: {
      latitude: lat,
      latLabel,
      dayOfYear: solver.dayOfYear || 172,
      dateLabel,
      solarHour,
      solarHourLabel,
      climateScenarioId: scenarioId,
      climateScenarioName: scenarioSpec.name,
      climateScenarioShort: scenarioSpec.short,
      windSpeedMs,
      windDirDeg,
      windCardinal,
      ambientRhPct,
      trafficLevel: trafficId,
      trafficLabel: trafficSpec.longLabel,
      trafficShort: trafficSpec.label,
      solarElevationDeg: solarPos.elevationDeg || 0,
      solarAzimuthDeg: solarPos.azimuthDeg || 180,
      solarGhi: solarPos.ghi || 0,
      gridNx: solver.nx,
      gridNy: solver.ny,
      cellSizeM,
      domainWidthM: solver.nx * cellSizeM,
      domainHeightM: solver.ny * cellSizeM,
      engineLabel: solver.isGpuActive && solver.isGpuActive() ? 'WebGL2 GPU 256×256 MRT' : `CPU ${solver.nx}×${solver.ny} LES`,
    },
    currentStats,
    baselineStats,
    deltas,
    stressCategory,
    peakStressCategory,
    aqiCategory,
    humidityCategory,
    economics,
    diurnal,
    route,
    mission: options.missionEval || null,
  };
}

/**
 * Compute legend spec (color stops + labels) for the selected poster layer.
 */
function _posterLegendForLayer(layer, stats, unit) {
  if (layer === 'aqi') {
    const spec = buildAqiLegendSpec(stats.maxAqi || 180);
    const stops = [];
    for (let i = 0; i <= 10; i++) {
      const f = i / 10;
      const v = spec.lo + (spec.hi - spec.lo) * f;
      const rgb = sampleAqiRGB(v);
      stops.push({ offset: `${Math.round(f * 100)}%`, color: _posterRgbHex(rgb[0], rgb[1], rgb[2]) });
    }
    return {
      title: 'US EPA AQI (PM2.5 / NOx)',
      unitLabel: 'AQI',
      ticks: spec.ticks,
      stops,
      badge: (stats.aqiCategory || getAQICategory(stats.meanAqi)).short,
      badgeColor: (stats.aqiCategory || getAQICategory(stats.meanAqi)).color,
    };
  }
  if (layer === 'humidity') {
    const spec = buildRhLegendSpec();
    const stops = [];
    for (let i = 0; i <= 10; i++) {
      const f = i / 10;
      const v = spec.lo + (spec.hi - spec.lo) * f;
      const rgb = sampleRhRGB(v);
      stops.push({ offset: `${Math.round(f * 100)}%`, color: _posterRgbHex(rgb[0], rgb[1], rgb[2]) });
    }
    const hc = stats.humidityCategory || getHumidityCategory(stats.meanRh, stats.meanWetBulb);
    return {
      title: 'RELATIVE HUMIDITY PLUME',
      unitLabel: 'RH%',
      ticks: spec.ticks,
      stops,
      badge: hc.short,
      badgeColor: hc.color,
    };
  }
  const spec = buildThermalLegendSpec('utci', stats.minUtci, stats.maxUtci);
  const stops = [];
  for (let i = 0; i <= 10; i++) {
    const f = i / 10;
    const v = spec.lo + (spec.hi - spec.lo) * f;
    const rgb = sampleUtciRGB(v);
    stops.push({ offset: `${Math.round(f * 100)}%`, color: _posterRgbHex(rgb[0], rgb[1], rgb[2]) });
  }
  const sc = getUTCIStressCategory(stats.meanUtci);
  return {
    title: 'UTCI FEELS-LIKE THERMAL MAP',
    unitLabel: `°${unit}`,
    ticks: spec.ticks.map((c) => `${Math.round(unit === 'F' ? c * 1.8 + 32 : c)}°`),
    stops,
    badge: sc.short,
    badgeColor: sc.color,
  };
}

/**
 * Render the scaled plan-view microclimate map SVG elements:
 * thermal/AQI/RH heatmap, water plazas, buildings + green roofs, oak canopies,
 * shade sails, wind vector arrows, and optional Coolest vs Shortest route overlay.
 */
function _posterBuildPlanMapSvg(solver, snap, box) {
  const { nx, ny, buildingHeight, groundType, canopyType, roofType, utci, aqi, relHumidity, shadow, uPhys, vPhys, speed } =
    solver;
  const { theme, layer, route, environment } = snap;

  // Inner map plotting area with margin for coordinate axis ticks and bottom legend strip
  const padL = 42;
  const padR = 18;
  const padT = 36;
  const padB = 96;
  const availW = box.w - padL - padR;
  const availH = box.h - padT - padB;
  const cellPx = Math.min(availW / nx, availH / ny);
  const mapW = nx * cellPx;
  const mapH = ny * cellPx;
  const ox = box.x + padL + (availW - mapW) * 0.5;
  const oy = box.y + padT + (availH - mapH) * 0.5;

  const isPrint = theme.id === 'print';
  const parts = [];

  // Map panel outer container
  parts.push(
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="12" fill="${theme.cardBg}" stroke="${theme.borderOuter}" stroke-width="1.2"/>`
  );
  // Map header strip
  const layerNameMap = {
    utci: 'PLAN-VIEW UTCI MICROCLIMATE HEAT-MAP & WIND FIELD',
    aqi: 'PLAN-VIEW EPA AQI / PM2.5 DISPERSION & CANYON FLOW',
    humidity: 'PLAN-VIEW RELATIVE HUMIDITY PLUME & VAPOR FIELD',
  };
  parts.push(
    `<text x="${box.x + 16}" y="${box.y + 22}" fill="${theme.textPrimary}" font-family="${POSTER_FONT_SANS}" font-size="11.5" font-weight="700" letter-spacing="1.1">${_posterEscXml(layerNameMap[layer])}</text>`
  );
  parts.push(
    `<text x="${box.x + box.w - 16}" y="${box.y + 22}" text-anchor="end" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="10">${environment.domainWidthM}m × ${environment.domainHeightM}m · ${nx}×${ny} Grid (${environment.cellSizeM}m/cell)</text>`
  );

  // Subtle map frame backdrop
  parts.push(
    `<rect x="${(ox - 2).toFixed(1)}" y="${(oy - 2).toFixed(1)}" width="${(mapW + 4).toFixed(1)}" height="${(mapH + 4).toFixed(1)}" rx="4" fill="${theme.mapBg}" stroke="${theme.borderInner}" stroke-width="1.2"/>`
  );

  // 1. Horizontal RLE-merged heatmap cells (walkable streets & water plazas) + building height tracking
  const heatRects = [];
  const waterCircles = [];
  const bldgShadows = [];
  const bldgRects = [];
  const greenRoofRects = [];
  const treeElems = [];
  const sailElems = [];

  let maxBldgH = 12;
  for (let i = 0; i < buildingHeight.length; i++) {
    if (buildingHeight[i] > maxBldgH) maxBldgH = buildingHeight[i];
  }

  const shadowFactor = solver.solarPos && solver.solarPos.isDay ? 0.16 : 0.04;
  const cw = (cellPx + 0.25).toFixed(2);
  const ch = (cellPx + 0.25).toFixed(2);

  for (let y = 0; y < ny; y++) {
    const row = y * nx;
    const py = oy + y * cellPx;
    let runColor = null;
    let runStart = 0;

    const flushRun = (endX) => {
      if (runColor !== null && endX > runStart) {
        const rx = ox + runStart * cellPx;
        const rw = (endX - runStart) * cellPx + 0.25;
        heatRects.push(
          `<rect x="${rx.toFixed(1)}" y="${py.toFixed(1)}" width="${rw.toFixed(1)}" height="${ch}" fill="${runColor}"/>`
        );
      }
      runColor = null;
    };

    for (let x = 0; x < nx; x++) {
      const idx = row + x;
      const bh = buildingHeight[idx];

      if (bh > 0) {
        flushRun(x);
        const hFrac = clamp(bh / Math.max(maxBldgH, 24), 0.12, 1.0);
        // Subtle architectural shading by height
        let br;
        let bg;
        let bb;
        if (isPrint) {
          br = 216 - hFrac * 102;
          bg = 222 - hFrac * 96;
          bb = 230 - hFrac * 84;
        } else {
          br = 26 + hFrac * 34;
          bg = 37 + hFrac * 44;
          bb = 58 + hFrac * 56;
        }
        const bHex = _posterRgbHex(br, bg, bb);
        const px = ox + x * cellPx;
        // Subtle SE drop shadow offset
        const shOff = clamp(1.2 + hFrac * 2.8, 1.2, 4.0);
        bldgShadows.push(
          `<rect x="${(px + shOff).toFixed(1)}" y="${(py + shOff).toFixed(1)}" width="${cw}" height="${ch}" fill="${theme.bldgShadow}" opacity="${isPrint ? '0.28' : '0.42'}"/>`
        );
        bldgRects.push(
          `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${cw}" height="${ch}" fill="${bHex}"/>`
        );
        if (roofType[idx] === ROOF.GREEN_ROOF) {
          const inset = cellPx * 0.16;
          greenRoofRects.push(
            `<rect x="${(px + inset).toFixed(1)}" y="${(py + inset).toFixed(1)}" width="${(cellPx - inset * 2).toFixed(1)}" height="${(cellPx - inset * 2).toFixed(1)}" rx="1.2" fill="${theme.greenRoofFill}" stroke="${theme.greenRoofStroke}" stroke-width="0.6" opacity="0.92"/>`
          );
        }
        continue;
      }

      // Walkable street cell color by selected layer
      let rgb;
      if (layer === 'aqi') {
        rgb = sampleAqiRGB(aqi[idx]);
      } else if (layer === 'humidity') {
        rgb = sampleRhRGB(relHumidity[idx]);
      } else {
        rgb = sampleUtciRGB(utci[idx]);
      }

      // Subtle cast-shadow contrast + water / cool-limestone visual cues
      const sh = shadow[idx] || 0;
      const gType = groundType[idx];
      let r = rgb[0];
      let g = rgb[1];
      let b = rgb[2];

      if (gType === GROUND.WATER_PLAZA && layer === 'utci') {
        r = r * 0.55 + 24 * 0.45;
        g = g * 0.55 + 184 * 0.45;
        b = b * 0.55 + 236 * 0.45;
      } else if (gType === GROUND.COOL_LIMESTONE && layer === 'utci') {
        r = r * 0.86 + 234 * 0.14;
        g = g * 0.86 + 228 * 0.14;
        b = b * 0.86 + 214 * 0.14;
      }

      const shadeMul = 1.0 - sh * shadowFactor;
      r *= shadeMul;
      g *= shadeMul;
      b *= shadeMul;

      // Quantize gently to 4-step RGB buckets to maximize clean horizontal RLE compression
      const hex = _posterRgbHex(Math.round(r / 4) * 4, Math.round(g / 4) * 4, Math.round(b / 4) * 4);
      if (hex !== runColor) {
        flushRun(x);
        runColor = hex;
        runStart = x;
      }

      // Water plaza ripple motif
      if (gType === GROUND.WATER_PLAZA) {
        const cx = ox + (x + 0.5) * cellPx;
        const cy = oy + (y + 0.5) * cellPx;
        waterCircles.push(
          `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(cellPx * 0.34).toFixed(1)}" fill="none" stroke="${theme.waterStroke}" stroke-width="0.9" opacity="0.82"/>`
        );
      }

      // Canopy overlays (Oak Tree / Shade Sail)
      const cType = canopyType[idx];
      if (cType === CANOPY.OAK_TREE) {
        const cx = ox + (x + 0.5) * cellPx;
        const cy = oy + (y + 0.5) * cellPx;
        const rad = cellPx * 0.48;
        treeElems.push(
          `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rad.toFixed(1)}" fill="${theme.treeFill}" fill-opacity="0.78" stroke="${theme.treeStroke}" stroke-width="0.85"/>` +
            `<circle cx="${(cx - rad * 0.25).toFixed(1)}" cy="${(cy - rad * 0.25).toFixed(1)}" r="${(rad * 0.26).toFixed(1)}" fill="${theme.treeHi}" opacity="0.55"/>`
        );
      } else if (cType === CANOPY.SHADE_SAIL) {
        const cx = ox + (x + 0.5) * cellPx;
        const cy = oy + (y + 0.5) * cellPx;
        const r = cellPx * 0.44;
        sailElems.push(
          `<polygon points="${cx.toFixed(1)},${(cy - r).toFixed(1)} ${(cx + r).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + r).toFixed(1)} ${(cx - r).toFixed(1)},${cy.toFixed(1)}" fill="${theme.sailFill}" fill-opacity="0.82" stroke="${theme.sailStroke}" stroke-width="0.8"/>`
        );
      }
    }
    flushRun(nx);
  }

  // Crisp building perimeter edge lines (only between solid and open street)
  const bldgEdges = [];
  for (let y = 0; y < ny; y++) {
    const row = y * nx;
    for (let x = 0; x < nx; x++) {
      if (buildingHeight[row + x] <= 0) continue;
      const x0 = ox + x * cellPx;
      const y0 = oy + y * cellPx;
      const x1 = x0 + cellPx;
      const y1 = y0 + cellPx;
      if (y === 0 || buildingHeight[(y - 1) * nx + x] <= 0) {
        bldgEdges.push(`M${x0.toFixed(1)} ${y0.toFixed(1)}H${x1.toFixed(1)}`);
      }
      if (y === ny - 1 || buildingHeight[(y + 1) * nx + x] <= 0) {
        bldgEdges.push(`M${x0.toFixed(1)} ${y1.toFixed(1)}H${x1.toFixed(1)}`);
      }
      if (x === 0 || buildingHeight[row + x - 1] <= 0) {
        bldgEdges.push(`M${x0.toFixed(1)} ${y0.toFixed(1)}V${y1.toFixed(1)}`);
      }
      if (x === nx - 1 || buildingHeight[row + x + 1] <= 0) {
        bldgEdges.push(`M${x1.toFixed(1)} ${y0.toFixed(1)}V${y1.toFixed(1)}`);
      }
    }
  }

  parts.push(`<g id="poster-heatmap">${heatRects.join('')}</g>`);
  if (waterCircles.length > 0) {
    parts.push(`<g id="poster-water">${waterCircles.join('')}</g>`);
  }
  parts.push(`<g id="poster-bldg-shadows">${bldgShadows.join('')}</g>`);
  parts.push(`<g id="poster-buildings">${bldgRects.join('')}</g>`);
  if (bldgEdges.length > 0) {
    parts.push(
      `<path id="poster-bldg-edges" d="${bldgEdges.join(' ')}" fill="none" stroke="${theme.bldgStroke}" stroke-width="0.95" stroke-linecap="square"/>`
    );
  }
  if (greenRoofRects.length > 0) {
    parts.push(`<g id="poster-green-roofs">${greenRoofRects.join('')}</g>`);
  }
  if (treeElems.length > 0) {
    parts.push(`<g id="poster-trees">${treeElems.join('')}</g>`);
  }
  if (sailElems.length > 0) {
    parts.push(`<g id="poster-shade-sails">${sailElems.join('')}</g>`);
  }

  // 2. Wind Vector Arrows across open streets (every 5 cells)
  const windElems = [];
  const step = 5;
  const maxRefWind = Math.max(solver.windSpeedMs || 4.0, 2.5);
  for (let y = 2; y < ny - 2; y += step) {
    for (let x = 2; x < nx - 2; x += step) {
      const idx = y * nx + x;
      if (buildingHeight[idx] > 0) continue;
      const spd = speed[idx];
      if (!Number.isFinite(spd) || spd < 0.18) continue;
      const ux = uPhys[idx];
      const uy = vPhys[idx];
      const mag = Math.hypot(ux, uy);
      if (mag < 1e-4) continue;
      const dx = ux / mag;
      const dy = uy / mag;
      const len = clamp((spd / maxRefWind) * 14.5, 6.5, 19.0);
      const cx = ox + (x + 0.5) * cellPx;
      const cy = oy + (y + 0.5) * cellPx;
      const x1 = cx - dx * len * 0.42;
      const y1 = cy - dy * len * 0.42;
      const x2 = cx + dx * len * 0.58;
      const y2 = cy + dy * len * 0.58;
      // Arrowhead barbs
      const headLen = 4.2;
      const px = -dy;
      const py = dx;
      const hx1 = x2 - dx * headLen + px * (headLen * 0.58);
      const hy1 = y2 - dy * headLen + py * (headLen * 0.58);
      const hx2 = x2 - dx * headLen - px * (headLen * 0.58);
      const hy2 = y2 - dy * headLen - py * (headLen * 0.58);
      const alpha = clamp(0.45 + (spd / (maxRefWind * 1.3)) * 0.48, 0.45, 0.92).toFixed(2);
      windElems.push(
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${theme.windStroke}" stroke-width="1.25" stroke-linecap="round" opacity="${alpha}"/>` +
          `<polyline points="${hx1.toFixed(1)},${hy1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}" fill="none" stroke="${theme.windStroke}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" opacity="${alpha}"/>`
      );
    }
  }
  if (windElems.length > 0) {
    parts.push(`<g id="poster-wind-vectors">${windElems.join('')}</g>`);
  }

  // 3. Optional Coolest vs. Shortest Pedestrian Route Overlay
  if (route && route.reachable && route.shortest && route.coolest) {
    const toPolyline = (pts) =>
      pts
        .map((p) => `${(ox + p.x * cellPx).toFixed(1)},${(oy + p.y * cellPx).toFixed(1)}`)
        .join(' ');
    const shortPts = route.shortest.smoothPoints || route.shortest.cells.map((c) => ({ x: c.x + 0.5, y: c.y + 0.5 }));
    const coolPts = route.coolest.smoothPoints || route.coolest.cells.map((c) => ({ x: c.x + 0.5, y: c.y + 0.5 }));

    const ax = ox + (route.start.x + 0.5) * cellPx;
    const ay = oy + (route.start.y + 0.5) * cellPx;
    const bx = ox + (route.end.x + 0.5) * cellPx;
    const by = oy + (route.end.y + 0.5) * cellPx;

    parts.push(
      `<g id="poster-routes">` +
        `<polyline points="${toPolyline(shortPts)}" fill="none" stroke="${theme.routeShort}" stroke-width="2.6" stroke-dasharray="6 4" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>` +
        `<polyline points="${toPolyline(coolPts)}" fill="none" stroke="${isPrint ? '#ffffff' : '#04121f'}" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.65"/>` +
        `<polyline points="${toPolyline(coolPts)}" fill="none" stroke="${theme.routeCool}" stroke-width="3.0" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="8.5" fill="${theme.accentCyan}" stroke="${isPrint ? '#ffffff' : '#060a14'}" stroke-width="2"/>` +
        `<text x="${ax.toFixed(1)}" y="${(ay + 3.5).toFixed(1)}" text-anchor="middle" fill="${isPrint ? '#ffffff' : '#04121f'}" font-family="${POSTER_FONT_MONO}" font-size="10" font-weight="800">A</text>` +
        `<circle cx="${bx.toFixed(1)}" cy="${by.toFixed(1)}" r="8.5" fill="${theme.accentAmber}" stroke="${isPrint ? '#ffffff' : '#060a14'}" stroke-width="2"/>` +
        `<text x="${bx.toFixed(1)}" y="${(by + 3.5).toFixed(1)}" text-anchor="middle" fill="#060a14" font-family="${POSTER_FONT_MONO}" font-size="10" font-weight="800">B</text>` +
        `</g>`
    );
  }

  // 4. Coordinate Ruler Ticks (meters along West & Top edges)
  const tickStepM = 48;
  const maxX = environment.domainWidthM;
  const maxY = environment.domainHeightM;
  const rulerParts = [];
  for (let m = 0; m <= maxX; m += tickStepM) {
    const tx = ox + (m / maxX) * mapW;
    rulerParts.push(
      `<line x1="${tx.toFixed(1)}" y1="${(oy - 4).toFixed(1)}" x2="${tx.toFixed(1)}" y2="${(oy - 1).toFixed(1)}" stroke="${theme.textMuted}" stroke-width="1"/>` +
        `<text x="${tx.toFixed(1)}" y="${(oy - 6).toFixed(1)}" text-anchor="middle" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">${m}m</text>`
    );
  }
  for (let m = 0; m <= maxY; m += tickStepM) {
    const ty = oy + (m / maxY) * mapH;
    rulerParts.push(
      `<line x1="${(ox - 4).toFixed(1)}" y1="${ty.toFixed(1)}" x2="${(ox - 1).toFixed(1)}" y2="${ty.toFixed(1)}" stroke="${theme.textMuted}" stroke-width="1"/>` +
        `<text x="${(ox - 7).toFixed(1)}" y="${(ty + 3).toFixed(1)}" text-anchor="end" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">${m}m</text>`
    );
  }
  parts.push(`<g id="poster-map-rulers">${rulerParts.join('')}</g>`);

  // 5. Map Footer: Colorbar + Architectural Key + North Arrow + Scale Bar
  const footY = box.y + box.h - 78;
  const legend = _posterLegendForLayer(layer, snap.currentStats, snap.unit);
  const gradId = `poster-legend-grad-${theme.id}`;
  const gradStops = legend.stops
    .map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`)
    .join('');

  parts.push(
    `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">${gradStops}</linearGradient></defs>`
  );

  const cbX = box.x + 18;
  const cbW = 316;
  parts.push(
    `<text x="${cbX}" y="${footY + 11}" fill="${theme.textSecondary}" font-family="${POSTER_FONT_SANS}" font-size="9.5" font-weight="700" letter-spacing="0.7">${_posterEscXml(legend.title)}</text>` +
      `<text x="${cbX + cbW}" y="${footY + 11}" text-anchor="end" fill="${legend.badgeColor}" font-family="${POSTER_FONT_MONO}" font-size="9.5" font-weight="700">${_posterEscXml(legend.badge)} (${_posterEscXml(legend.unitLabel)})</text>` +
      `<rect x="${cbX}" y="${footY + 18}" width="${cbW}" height="12" rx="4" fill="url(#${gradId})" stroke="${theme.borderInner}" stroke-width="0.9"/>`
  );
  legend.ticks.forEach((tk, idx) => {
    const frac = idx / Math.max(legend.ticks.length - 1, 1);
    const tx = cbX + frac * cbW;
    const anchor = idx === 0 ? 'start' : idx === legend.ticks.length - 1 ? 'end' : 'middle';
    parts.push(
      `<text x="${tx.toFixed(1)}" y="${footY + 42}" text-anchor="${anchor}" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="9">${_posterEscXml(tk)}</text>`
    );
  });

  // Architectural Legend Swatches (center of map footer)
  const keyX = cbX + cbW + 28;
  const keyRow1Y = footY + 16;
  const keyRow2Y = footY + 38;
  parts.push(
    `<g font-family="${POSTER_FONT_SANS}" font-size="9.5" fill="${theme.textSecondary}">` +
      `<rect x="${keyX}" y="${keyRow1Y - 7}" width="10" height="10" rx="1.5" fill="${theme.bldgTall}" stroke="${theme.bldgStroke}" stroke-width="0.8"/>` +
      `<text x="${keyX + 14}" y="${keyRow1Y + 1}">Building</text>` +
      `<rect x="${keyX + 76}" y="${keyRow1Y - 7}" width="10" height="10" rx="1.5" fill="${theme.greenRoofFill}" stroke="${theme.greenRoofStroke}" stroke-width="0.8"/>` +
      `<text x="${keyX + 90}" y="${keyRow1Y + 1}">Green Roof</text>` +
      `<circle cx="${keyX + 168}" cy="${keyRow1Y - 2}" r="5" fill="${theme.treeFill}" stroke="${theme.treeStroke}" stroke-width="0.9"/>` +
      `<text x="${keyX + 177}" y="${keyRow1Y + 1}">Oak Canopy</text>` +
      `<polygon points="${keyX + 258},${keyRow1Y - 7} ${keyX + 263},${keyRow1Y - 2} ${keyX + 258},${keyRow1Y + 3} ${keyX + 253},${keyRow1Y - 2}" fill="${theme.sailFill}" stroke="${theme.sailStroke}" stroke-width="0.7"/>` +
      `<text x="${keyX + 268}" y="${keyRow1Y + 1}">Shade Sail</text>` +
      `<circle cx="${keyX + 5}" cy="${keyRow2Y - 2}" r="5" fill="#0ea5e9" fill-opacity="0.35" stroke="${theme.waterStroke}" stroke-width="1"/>` +
      `<text x="${keyX + 14}" y="${keyRow2Y + 1}">Mist Plaza</text>` +
      `<line x1="${keyX + 76}" y1="${keyRow2Y - 2}" x2="${keyX + 90}" y2="${keyRow2Y - 2}" stroke="${theme.windStroke}" stroke-width="1.4"/>` +
      `<polyline points="${keyX + 86},${keyRow2Y - 5} ${keyX + 90},${keyRow2Y - 2} ${keyX + 86},${keyRow2Y + 1}" fill="none" stroke="${theme.windStroke}" stroke-width="1.2"/>` +
      `<text x="${keyX + 95}" y="${keyRow2Y + 1}">Wind Flow</text>` +
      (route && route.reachable
        ? `<line x1="${keyX + 164}" y1="${keyRow2Y - 2}" x2="${keyX + 180}" y2="${keyRow2Y - 2}" stroke="${theme.routeCool}" stroke-width="2.5"/>` +
          `<text x="${keyX + 185}" y="${keyRow2Y + 1}">Coolest Path</text>` +
          `<line x1="${keyX + 254}" y1="${keyRow2Y - 2}" x2="${keyX + 270}" y2="${keyRow2Y - 2}" stroke="${theme.routeShort}" stroke-width="2.2" stroke-dasharray="4 3"/>` +
          `<text x="${keyX + 275}" y="${keyRow2Y + 1}">Shortest</text>`
        : '') +
      `</g>`
  );

  // Architectural Scale Bar (right side of map footer)
  const scaleM = 80;
  const scalePx = (scaleM / environment.domainWidthM) * mapW;
  const scX = box.x + box.w - 22 - scalePx;
  const scY = footY + 26;
  parts.push(
    `<g id="poster-scalebar">` +
      `<rect x="${scX.toFixed(1)}" y="${scY}" width="${(scalePx * 0.5).toFixed(1)}" height="5" fill="${theme.textPrimary}"/>` +
      `<rect x="${(scX + scalePx * 0.5).toFixed(1)}" y="${scY}" width="${(scalePx * 0.5).toFixed(1)}" height="5" fill="${theme.cardBgInner}" stroke="${theme.textPrimary}" stroke-width="0.8"/>` +
      `<text x="${scX.toFixed(1)}" y="${scY + 16}" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">0</text>` +
      `<text x="${(scX + scalePx * 0.5).toFixed(1)}" y="${scY + 16}" text-anchor="middle" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">${scaleM / 2}m</text>` +
      `<text x="${(scX + scalePx).toFixed(1)}" y="${scY + 16}" text-anchor="end" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">${scaleM}m</text>` +
      `<text x="${(scX + scalePx).toFixed(1)}" y="${scY - 6}" text-anchor="end" fill="${theme.textSecondary}" font-family="${POSTER_FONT_MONO}" font-size="8.5" font-weight="700">NORTH ↑ · PLAN SCALE</text>` +
      `</g>`
  );

  return parts.join('\n');
}

/**
 * Render the embedded 24-Hour Diurnal Baseline vs. Treated Sparkline + Stress Strip SVG card.
 */
function _posterBuildDiurnalCardSvg(snap, box) {
  const { theme, diurnal, unit, environment } = snap;
  const treated = diurnal.treated || diurnal.hours;
  const baseline = diurnal.baseline || treated;
  const k = diurnal.kpis;
  const parts = [];

  parts.push(
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="12" fill="${theme.cardBg}" stroke="${theme.borderOuter}" stroke-width="1.2"/>`
  );

  // Header + Degree-Hours Saved pill
  parts.push(
    `<text x="${box.x + 16}" y="${box.y + 22}" fill="${theme.textPrimary}" font-family="${POSTER_FONT_SANS}" font-size="11" font-weight="700" letter-spacing="1.0">24-HOUR DIURNAL UTCI PROFILE</text>`
  );

  const dhSaved = k.coolingDegreeHoursSaved || 0;
  const dhDisp = unit === 'F' ? dhSaved * 1.8 : dhSaved;
  const dhLabel =
    Math.abs(dhSaved) < 0.05
      ? 'Baseline Parity (0.0 °C·h)'
      : `Saved ${dhDisp >= 0 ? '+' : ''}${dhDisp.toFixed(1)} °${unit}·h`;
  const pillW = 166;
  const pillX = box.x + box.w - pillW - 14;
  const pillColor = dhSaved > 0.2 ? theme.accentEmerald : theme.textSecondary;
  parts.push(
    `<rect x="${pillX}" y="${box.y + 9}" width="${pillW}" height="19" rx="5" fill="${theme.cardBgInner}" stroke="${pillColor}" stroke-width="0.9"/>` +
      `<text x="${pillX + pillW * 0.5}" y="${box.y + 21.5}" text-anchor="middle" fill="${pillColor}" font-family="${POSTER_FONT_MONO}" font-size="9.5" font-weight="700">${_posterEscXml(dhLabel)}</text>`
  );

  // Chart geometry
  const padL = 42;
  const padR = 16;
  const padT = 38;
  const histH = 22;
  const histGap = 8;
  const padB = 46;
  const plotX = box.x + padL;
  const plotY = box.y + padT;
  const plotW = box.w - padL - padR;
  const sparkH = box.h - padT - padB - histH - histGap;
  const histY = plotY + sparkH + histGap;

  let minC = Infinity;
  let maxC = -Infinity;
  for (let i = 0; i < 24; i++) {
    const a = treated[i].meanUtci;
    const b = baseline[i].meanUtci;
    if (a < minC) minC = a;
    if (b < minC) minC = b;
    if (a > maxC) maxC = a;
    if (b > maxC) maxC = b;
  }
  const span = Math.max(maxC - minC, 8);
  const yMinC = Math.floor((minC - span * 0.14) / 2) * 2;
  const yMaxC = Math.ceil((maxC + span * 0.14) / 2) * 2;
  const xForH = (h) => plotX + (h / 23) * plotW;
  const yForC = (c) => plotY + sparkH - ((c - yMinC) / Math.max(yMaxC - yMinC, 1)) * sparkH;

  // Plot frame
  parts.push(
    `<rect x="${plotX}" y="${plotY}" width="${plotW}" height="${sparkH}" rx="4" fill="${theme.cardBgInner}" stroke="${theme.borderInner}" stroke-width="0.8"/>`
  );

  // Comfortable 9..26°C shaded reference band
  const cTop = clamp(yForC(26), plotY, plotY + sparkH);
  const cBot = clamp(yForC(9), plotY, plotY + sparkH);
  if (cBot > cTop + 1) {
    parts.push(
      `<rect x="${plotX}" y="${cTop.toFixed(1)}" width="${plotW}" height="${(cBot - cTop).toFixed(1)}" fill="${theme.comfortBand}"/>`
    );
  }

  // Horizontal gridlines & Y ticks
  const yTicks = 4;
  for (let t = 0; t <= yTicks; t++) {
    const frac = t / yTicks;
    const cVal = yMinC + (yMaxC - yMinC) * (1 - frac);
    const yy = plotY + frac * sparkH;
    const dispVal = Math.round(unit === 'F' ? cVal * 1.8 + 32 : cVal);
    parts.push(
      `<line x1="${plotX}" y1="${yy.toFixed(1)}" x2="${plotX + plotW}" y2="${yy.toFixed(1)}" stroke="${theme.gridLine}" stroke-width="0.8"/>` +
        `<text x="${plotX - 6}" y="${(yy + 3).toFixed(1)}" text-anchor="end" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">${dispVal}°</text>`
    );
  }

  // Shaded Cooling Degree-Hours Saved polygon between Baseline & Treated
  if (diurnal.hasBaselineDiff) {
    const polyPts = [];
    for (let i = 0; i < 24; i++) {
      polyPts.push(`${xForH(i).toFixed(1)},${yForC(baseline[i].meanUtci).toFixed(1)}`);
    }
    for (let i = 23; i >= 0; i--) {
      polyPts.push(`${xForH(i).toFixed(1)},${yForC(treated[i].meanUtci).toFixed(1)}`);
    }
    parts.push(`<polygon points="${polyPts.join(' ')}" fill="${theme.savedFill}"/>`);
  }

  // Baseline dashed coral curve & Treated solid cyan-emerald curve
  const basePts = baseline.map((pt, i) => `${xForH(i).toFixed(1)},${yForC(pt.meanUtci).toFixed(1)}`).join(' ');
  const treatPts = treated.map((pt, i) => `${xForH(i).toFixed(1)},${yForC(pt.meanUtci).toFixed(1)}`).join(' ');
  parts.push(
    `<polyline points="${basePts}" fill="none" stroke="${theme.accentCoral}" stroke-width="${diurnal.hasBaselineDiff ? '1.9' : '1.2'}" stroke-dasharray="5 3" opacity="${diurnal.hasBaselineDiff ? '0.92' : '0.45'}"/>` +
      `<polyline points="${treatPts}" fill="none" stroke="${theme.accentCyan}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`
  );

  // Live solar hour playhead line + dot
  const sh = clamp(environment.solarHour, 0, 23.99);
  const h0 = Math.floor(sh) % 24;
  const h1 = (h0 + 1) % 24;
  const hf = sh - Math.floor(sh);
  const curVal = treated[h0].meanUtci * (1 - hf) + treated[h1].meanUtci * hf;
  const px = plotX + (sh / 23) * plotW;
  const py = yForC(curVal);
  parts.push(
    `<line x1="${px.toFixed(1)}" y1="${plotY}" x2="${px.toFixed(1)}" y2="${(histY + histH).toFixed(1)}" stroke="${theme.playhead}" stroke-width="1.3" stroke-dasharray="3 2"/>` +
      `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="${theme.playhead}" stroke="${theme.cardBg}" stroke-width="1.4"/>`
  );

  // Stacked 24-hour UTCI Stress Histogram strip
  const colW = plotW / 24;
  const barW = Math.max(4, colW - 2.2);
  const histBars = [];
  for (let i = 0; i < 24; i++) {
    const bands = treated[i].bands;
    const bx = plotX + i * colW + 1.1;
    let yCur = histY + histH;
    for (let b = 0; b < DIURNAL_STRESS_BANDS.length; b++) {
      const spec = DIURNAL_STRESS_BANDS[b];
      const frac = bands[spec.key] || 0;
      if (frac <= 0.001) continue;
      const segH = frac * histH;
      yCur -= segH;
      histBars.push(
        `<rect x="${bx.toFixed(1)}" y="${yCur.toFixed(1)}" width="${barW.toFixed(1)}" height="${(segH + 0.2).toFixed(1)}" fill="${spec.color}"/>`
      );
    }
  }
  parts.push(`<g id="poster-diurnal-hist">${histBars.join('')}</g>`);

  // X-axis hour ticks
  for (const th of [0, 3, 6, 9, 12, 15, 18, 21, 24]) {
    const tx = plotX + (th / 24) * plotW;
    const anchor = th === 0 ? 'start' : th === 24 ? 'end' : 'middle';
    parts.push(
      `<text x="${tx.toFixed(1)}" y="${(histY + histH + 12).toFixed(1)}" text-anchor="${anchor}" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">${String(th).padStart(2, '0')}:00</text>`
    );
  }

  // Diurnal KPI footer row
  const footY = box.y + box.h - 12;
  const peakStressStr = `Stress >38°C: ${k.peakStressHours}h`;
  const comfortStr = `Comfort 9–26°C: ${k.comfortableWalkableHours.toFixed(1)}h`;
  const peakHrStr = `Peak: ${k.peakHourLabel} (${formatTemp(k.peakMeanUtci, unit)})`;
  parts.push(
    `<text x="${box.x + 16}" y="${footY}" fill="${theme.textSecondary}" font-family="${POSTER_FONT_MONO}" font-size="9">${_posterEscXml(peakStressStr)}</text>` +
      `<text x="${box.x + box.w * 0.5}" y="${footY}" text-anchor="middle" fill="${theme.accentEmerald}" font-family="${POSTER_FONT_MONO}" font-size="9" font-weight="700">${_posterEscXml(comfortStr)}</text>` +
      `<text x="${box.x + box.w - 16}" y="${footY}" text-anchor="end" fill="${theme.accentAmber}" font-family="${POSTER_FONT_MONO}" font-size="9">${_posterEscXml(peakHrStr)}</text>`
  );

  return parts.join('\n');
}

/**
 * Render the Microclimate KPI Engineering Matrix card (2x4 tiles).
 */
function _posterBuildKpiMatrixSvg(snap, box) {
  const { theme, currentStats, deltas, unit, stressCategory, aqiCategory, humidityCategory, route, environment } = snap;
  const parts = [];

  parts.push(
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="12" fill="${theme.cardBg}" stroke="${theme.borderOuter}" stroke-width="1.2"/>`
  );
  parts.push(
    `<text x="${box.x + 16}" y="${box.y + 22}" fill="${theme.textPrimary}" font-family="${POSTER_FONT_SANS}" font-size="11" font-weight="700" letter-spacing="1.0">MICROCLIMATE KPI TELEMETRY</text>` +
      `<text x="${box.x + box.w - 16}" y="${box.y + 22}" text-anchor="end" fill="${stressCategory.color}" font-family="${POSTER_FONT_MONO}" font-size="9.5" font-weight="700">${_posterEscXml(stressCategory.short.toUpperCase())}</text>`
  );

  const meanDeltaStr =
    Math.abs(deltas.meanUtciDeltaC) >= 0.05
      ? `Δ ${formatDeltaTemp(deltas.meanUtciDeltaC, unit)} vs base`
      : 'Baseline reference';
  const peakDeltaStr =
    Math.abs(deltas.peakUtciDeltaC) >= 0.05
      ? `Δ ${formatDeltaTemp(deltas.peakUtciDeltaC, unit)} vs base`
      : `Min ${formatTemp(currentStats.minUtci, unit)}`;
  const aqiDeltaStr =
    Math.abs(deltas.meanAqiDelta) >= 0.5
      ? `${_posterFmtSigned(deltas.meanAqiDelta, 0)} AQI · ${currentStats.meanPm25.toFixed(1)} µg/m³`
      : `PM2.5 ${currentStats.meanPm25.toFixed(1)} µg/m³ · ${aqiCategory.short}`;

  const walkTile =
    route && route.reachable && route.comparison
      ? {
          label: 'COOLEST PEDESTRIAN PATH',
          val: `${formatDeltaTemp(-route.comparison.utciReductionC, unit)} avg`,
          sub: `-${route.comparison.doseReductionPct.toFixed(0)}% dose · ${route.coolest.metrics.shadePct.toFixed(0)}% shade`,
          valColor: theme.accentCyan,
          subColor: theme.accentEmerald,
        }
      : {
          label: 'SOLAR IRRADIANCE · NOx',
          val: `${Math.round(environment.solarGhi)} W/m²`,
          sub: `El ${environment.solarElevationDeg.toFixed(0)}° · NOx ${currentStats.meanNox.toFixed(0)} ppb`,
          valColor: theme.accentAmber,
          subColor: theme.textSecondary,
        };

  const tiles = [
    {
      label: 'MEAN STREET UTCI',
      val: formatTemp(currentStats.meanUtci, unit),
      sub: meanDeltaStr,
      valColor: theme.textPrimary,
      subColor: deltas.meanUtciDeltaC <= -0.1 ? theme.accentEmerald : theme.textSecondary,
    },
    {
      label: 'PEAK HOTSPOT UTCI',
      val: formatTemp(currentStats.maxUtci, unit),
      sub: peakDeltaStr,
      valColor: snap.peakStressCategory.color,
      subColor: deltas.peakUtciDeltaC <= -0.1 ? theme.accentEmerald : theme.textSecondary,
    },
    {
      label: 'US EPA AQI (STREET)',
      val: `AQI ${Math.round(currentStats.meanAqi)}`,
      sub: aqiDeltaStr,
      valColor: aqiCategory.color,
      subColor: deltas.meanAqiDelta <= -1 ? theme.accentEmerald : theme.textSecondary,
    },
    {
      label: 'HUMIDITY & WET-BULB',
      val: `${currentStats.meanRh.toFixed(0)}% RH`,
      sub: `Tw ${formatTemp(currentStats.meanWetBulb, unit)} · Td ${formatTemp(currentStats.meanDewPoint, unit)}`,
      valColor: humidityCategory.color,
      subColor: theme.textSecondary,
    },
    {
      label: 'CANOPY & COOL COVER',
      val: `${currentStats.canopyCoverPct.toFixed(1)}%`,
      sub: `Shaded ${currentStats.shadedPct.toFixed(0)}% · Green Roof ${currentStats.greenRoofPct.toFixed(0)}%`,
      valColor: theme.accentEmerald,
      subColor: theme.textSecondary,
    },
    {
      label: 'VENTILATION INDEX',
      val: `${Math.round(currentStats.ventilationIndex)}%`,
      sub: `Avg ${currentStats.meanWindSpeed.toFixed(1)} · Max ${currentStats.maxWindSpeed.toFixed(1)} m/s`,
      valColor: theme.accentCyan,
      subColor: theme.textSecondary,
    },
    {
      label: 'MEAN CANYON AIR TEMP',
      val: formatTemp(currentStats.meanAirTemp, unit),
      sub: `Up ↑${currentStats.maxUpdraft.toFixed(1)} · Down ↓${Math.abs(currentStats.minDowndraft).toFixed(1)} m/s`,
      valColor: theme.textPrimary,
      subColor: theme.textSecondary,
    },
    walkTile,
  ];

  const cols = 2;
  const rows = 4;
  const gapX = 10;
  const gapY = 8;
  const padX = 14;
  const topY = box.y + 34;
  const tileW = (box.w - padX * 2 - gapX) / cols;
  const tileH = (box.h - 46 - gapY * (rows - 1)) / rows;

  tiles.forEach((t, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const tx = box.x + padX + col * (tileW + gapX);
    const ty = topY + row * (tileH + gapY);
    parts.push(
      `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tileW.toFixed(1)}" height="${tileH.toFixed(1)}" rx="7" fill="${theme.cardBgInner}" stroke="${theme.borderInner}" stroke-width="0.9"/>` +
        `<text x="${(tx + 9).toFixed(1)}" y="${(ty + 13).toFixed(1)}" fill="${theme.textMuted}" font-family="${POSTER_FONT_SANS}" font-size="8.2" font-weight="700" letter-spacing="0.6">${_posterEscXml(t.label)}</text>` +
        `<text x="${(tx + 9).toFixed(1)}" y="${(ty + 30).toFixed(1)}" fill="${t.valColor}" font-family="${POSTER_FONT_MONO}" font-size="14.5" font-weight="800">${_posterEscXml(t.val)}</text>` +
        `<text x="${(tx + 9).toFixed(1)}" y="${(ty + 42).toFixed(1)}" fill="${t.subColor}" font-family="${POSTER_FONT_MONO}" font-size="8.5">${_posterEscXml(t.sub)}</text>`
    );
  });

  return parts.join('\n');
}

/**
 * Render the Intervention Mix & Capital Allocation Card.
 */
function _posterBuildPortfolioCardSvg(snap, box) {
  const { theme, economics } = snap;
  const parts = [];

  parts.push(
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="12" fill="${theme.cardBg}" stroke="${theme.borderOuter}" stroke-width="1.2"/>`
  );
  parts.push(
    `<text x="${box.x + 16}" y="${box.y + 21}" fill="${theme.textPrimary}" font-family="${POSTER_FONT_SANS}" font-size="11" font-weight="700" letter-spacing="1.0">INTERVENTION PORTFOLIO MIX</text>` +
      `<text x="${box.x + box.w - 16}" y="${box.y + 21}" text-anchor="end" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="9.5">${economics.totalCells} cells · ${economics.totalAreaM2.toLocaleString('en-US')} m²</text>`
  );

  // Stacked capital bar
  const barX = box.x + 16;
  const barY = box.y + 30;
  const barW = box.w - 32;
  const barH = 9;
  parts.push(
    `<rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="4.5" fill="${theme.cardBgInner}" stroke="${theme.borderInner}" stroke-width="0.8"/>`
  );
  if (economics.totalCapexUSD > 0) {
    let curX = barX;
    for (const item of economics.breakdown) {
      if (item.sharePct <= 0) continue;
      const segW = (item.sharePct / 100) * barW;
      parts.push(
        `<rect x="${curX.toFixed(1)}" y="${barY}" width="${Math.max(segW, 1.5).toFixed(1)}" height="${barH}" fill="${item.color}"/>`
      );
      curX += segW;
    }
  }

  // 5-row compact breakdown table
  const startY = box.y + 54;
  const rowStep = 20;
  economics.breakdown.forEach((item, idx) => {
    const ry = startY + idx * rowStep;
    const isActive = item.cells > 0;
    const textCol = isActive ? theme.textPrimary : theme.textMuted;
    const waterTxt = item.waterM3PerDay > 0 ? `${item.waterM3PerDay.toFixed(1)} m³/d` : '0 m³/d';
    parts.push(
      `<rect x="${barX}" y="${ry - 8}" width="8" height="8" rx="2" fill="${item.color}" opacity="${isActive ? '1' : '0.4'}"/>` +
        `<text x="${barX + 14}" y="${ry}" fill="${textCol}" font-family="${POSTER_FONT_SANS}" font-size="10" font-weight="${isActive ? '700' : '500'}">${_posterEscXml(item.name)}</text>` +
        `<text x="${box.x + 250}" y="${ry}" text-anchor="end" fill="${theme.textSecondary}" font-family="${POSTER_FONT_MONO}" font-size="9.5">${item.cells} cells (${item.areaM2} m²)</text>` +
        `<text x="${box.x + 364}" y="${ry}" text-anchor="end" fill="${textCol}" font-family="${POSTER_FONT_MONO}" font-size="9.5" font-weight="700">${formatCurrencyCompact(item.capexUSD)}</text>` +
        `<text x="${box.x + box.w - 16}" y="${ry}" text-anchor="end" fill="${item.waterM3PerDay > 0 ? theme.accentCyan : theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="9.5">${waterTxt}</text>`
    );
  });

  return parts.join('\n');
}

/**
 * Render the Full-Width Bottom Cooling Budget & ROI Summary Bar + Engineering Title Stamp.
 */
function _posterBuildRoiBannerSvg(snap, box) {
  const { theme, economics, unit, environment } = snap;
  const parts = [];

  parts.push(
    `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="12" fill="${theme.cardBg}" stroke="${theme.borderOuter}" stroke-width="1.3"/>`
  );

  // Subtle top accent line
  parts.push(
    `<rect x="${box.x + 12}" y="${box.y}" width="${box.w - 24}" height="2.5" rx="1.2" fill="${theme.borderAccent}" opacity="0.85"/>`
  );

  const effVal = unit === 'F' ? economics.efficiencyCPer100k * 1.8 : economics.efficiencyCPer100k;
  const costDegStr =
    economics.costPerDegreeUSD > 0 ? `${formatCurrencyCompact(economics.costPerDegreeUSD)} / °C` : 'No CapEx spent';
  const co2Str =
    economics.co2KgPerYr >= 1000
      ? `${economics.co2TonnesPerYr.toFixed(2)} t/yr`
      : `${Math.round(economics.co2KgPerYr)} kg/yr`;

  const blocks = [
    {
      label: 'COOLING CAPEX & O&M',
      val: formatCurrencyCompact(economics.totalCapexUSD),
      sub: `Annual O&M ${formatCurrencyCompact(economics.annualOmUSD)}/yr`,
      color: theme.accentAmber,
    },
    {
      label: 'DAILY WATER DEMAND',
      val: `${economics.waterM3PerDay.toFixed(1)} m³/day`,
      sub: `Peak ${Math.round(economics.waterLPerHr)} L/hr mist + drip`,
      color: theme.accentCyan,
    },
    {
      label: 'COOLING ROI EFFICIENCY',
      val: `${effVal.toFixed(2)} °${unit}/$100k`,
      sub: costDegStr,
      color: theme.accentEmerald,
    },
    {
      label: 'CO₂ & STORMWATER',
      val: `${co2Str} CO₂`,
      sub: `${Math.round(economics.stormwaterM3PerYr)} m³/yr stormwater retained`,
      color: theme.accentEmerald,
    },
    {
      label: 'ROOFTOP HVAC CO-BENEFIT',
      val: `${economics.hvacMwhPerYr.toFixed(1)} MWh/yr`,
      sub: `${formatCurrencyCompact(economics.hvacSavingsUSDPerYr)}/yr energy offset`,
      color: theme.accentIndigo,
    },
  ];

  const stampW = 292;
  const metricsW = box.w - stampW - 24;
  const colW = metricsW / blocks.length;

  blocks.forEach((b, i) => {
    const bx = box.x + 14 + i * colW;
    if (i > 0) {
      parts.push(
        `<line x1="${bx.toFixed(1)}" y1="${box.y + 18}" x2="${bx.toFixed(1)}" y2="${box.y + box.h - 18}" stroke="${theme.borderInner}" stroke-width="1"/>`
      );
    }
    parts.push(
      `<text x="${(bx + 12).toFixed(1)}" y="${box.y + 34}" fill="${theme.textMuted}" font-family="${POSTER_FONT_SANS}" font-size="9" font-weight="700" letter-spacing="0.8">${_posterEscXml(b.label)}</text>` +
        `<text x="${(bx + 12).toFixed(1)}" y="${box.y + 66}" fill="${b.color}" font-family="${POSTER_FONT_MONO}" font-size="20" font-weight="800">${_posterEscXml(b.val)}</text>` +
        `<text x="${(bx + 12).toFixed(1)}" y="${box.y + 88}" fill="${theme.textSecondary}" font-family="${POSTER_FONT_MONO}" font-size="10">${_posterEscXml(b.sub)}</text>`
    );
  });

  // Right Engineering Title Block Sign-off Stamp
  const sx = box.x + box.w - stampW - 10;
  parts.push(
    `<rect x="${sx}" y="${box.y + 14}" width="${stampW}" height="${box.h - 28}" rx="8" fill="${theme.cardBgInner}" stroke="${theme.borderInner}" stroke-width="1"/>` +
      `<text x="${sx + 14}" y="${box.y + 34}" fill="${theme.accentCyan}" font-family="${POSTER_FONT_MONO}" font-size="9.5" font-weight="800" letter-spacing="1.0">AEROTHERMAL TWIN · v3.0</text>` +
      `<text x="${sx + 14}" y="${box.y + 53}" fill="${theme.textPrimary}" font-family="${POSTER_FONT_SANS}" font-size="11" font-weight="700">Urban Climate Engineering Sheet</text>` +
      `<text x="${sx + 14}" y="${box.y + 70}" fill="${theme.textSecondary}" font-family="${POSTER_FONT_MONO}" font-size="9">${_posterEscXml(environment.engineLabel)}</text>` +
      `<text x="${sx + 14}" y="${box.y + 85}" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">D2Q9 LES · UTCI · EPA AQI · Stull Tw</text>` +
      `<text x="${sx + 14}" y="${box.y + 100}" fill="${theme.textMuted}" font-family="${POSTER_FONT_MONO}" font-size="8.5">100% Self-Contained Offline Vector Plate</text>`
  );

  return parts.join('\n');
}

/**
 * Generate a publication-grade 1600x1000 self-contained Architectural Vector SVG Poster.
 * Supports `theme: 'dark'` (Dark Obsidian Presentation) and `theme: 'print'` (Light Architectural Print).
 * Contains ZERO external font or network URLs.
 */
export function exportClimatePosterSvg(solver, baselineSolver = null, options = {}) {
  const snap = collectClimateReportSnapshot(solver, baselineSolver, options);
  const { theme, cityMeta, environment } = snap;
  const W = POSTER_WIDTH;
  const H = POSTER_HEIGHT;

  // Mini Vector Compass Wind Rose in header right
  const roseCx = 1236;
  const roseCy = 68;
  const windRoseSvg =
    `<g id="poster-header-windrose">` +
    `<circle cx="${roseCx}" cy="${roseCy}" r="24" fill="${theme.cardBgInner}" stroke="${theme.borderOuter}" stroke-width="1.1"/>` +
    `<circle cx="${roseCx}" cy="${roseCy}" r="15" fill="none" stroke="${theme.gridLine}" stroke-dasharray="2 2"/>` +
    `<text x="${roseCx}" y="${roseCy - 16}" text-anchor="middle" fill="${theme.accentCyan}" font-family="${POSTER_FONT_MONO}" font-size="7.5" font-weight="700">N</text>` +
    `<g transform="rotate(${environment.windDirDeg} ${roseCx} ${roseCy})">` +
    `<line x1="${roseCx}" y1="${roseCy - 14}" x2="${roseCx}" y2="${roseCy + 13}" stroke="${theme.accentCyan}" stroke-width="2.1" stroke-linecap="round"/>` +
    `<polygon points="${roseCx},${roseCy + 16} ${roseCx - 4},${roseCy + 9} ${roseCx + 4},${roseCy + 9}" fill="${theme.accentCyan}"/>` +
    `</g>` +
    `<circle cx="${roseCx}" cy="${roseCy}" r="2.2" fill="${theme.cardBg}" stroke="${theme.accentCyan}" stroke-width="1.2"/>` +
    `</g>`;

  // Header Environment Telemetry Pills (right side)
  const envPills = [
    { lbl: 'WIND VECTOR', val: `${environment.windCardinal} ${environment.windDirDeg}° · ${environment.windSpeedMs.toFixed(1)} m/s`, col: theme.accentCyan },
    { lbl: 'AMBIENT RH', val: `${Math.round(environment.ambientRhPct)}% · ${snap.humidityCategory.short}`, col: snap.humidityCategory.color },
    { lbl: 'TRAFFIC', val: environment.trafficShort.toUpperCase(), col: snap.aqiCategory.color },
  ];
  const pillStartX = 1274;
  const pillGap = 8;
  const pillWidths = [126, 94, 54];
  let pxCur = pillStartX;
  const headerPillsSvg = envPills
    .map((p, i) => {
      const pw = pillWidths[i];
      const out =
        `<rect x="${pxCur}" y="46" width="${pw}" height="44" rx="7" fill="${theme.cardBgInner}" stroke="${theme.borderInner}" stroke-width="1"/>` +
        `<text x="${pxCur + 8}" y="60" fill="${theme.textMuted}" font-family="${POSTER_FONT_SANS}" font-size="7.8" font-weight="700" letter-spacing="0.6">${_posterEscXml(p.lbl)}</text>` +
        `<text x="${pxCur + 8}" y="79" fill="${p.col}" font-family="${POSTER_FONT_MONO}" font-size="10.2" font-weight="700">${_posterEscXml(p.val)}</text>`;
      pxCur += pw + pillGap;
      return out;
    })
    .join('');

  // Architectural Corner Registration Marks
  const cropMarks =
    `<g stroke="${theme.borderOuter}" stroke-width="1" opacity="0.7">` +
    `<path d="M14 28H24V14 M1586 28H1576V14 M14 972H24V986 M1586 972H1576V986" fill="none"/>` +
    `</g>`;

  const planMapSvg = _posterBuildPlanMapSvg(solver, snap, { x: 38, y: 112, w: 992, h: 702 });
  const kpiSvg = _posterBuildKpiMatrixSvg(snap, { x: 1046, y: 112, w: 516, h: 250 });
  const diurnalSvg = _posterBuildDiurnalCardSvg(snap, { x: 1046, y: 374, w: 516, h: 274 });
  const portfolioSvg = _posterBuildPortfolioCardSvg(snap, { x: 1046, y: 660, w: 516, h: 154 });
  const roiBannerSvg = _posterBuildRoiBannerSvg(snap, { x: 38, y: 828, w: 1524, h: 136 });

  const subtitle = `${environment.latLabel} · ${environment.dateLabel} (D${environment.dayOfYear}) · ${environment.solarHourLabel} Local Solar · ${environment.climateScenarioName} · El ${environment.solarElevationDeg.toFixed(0)}° · GHI ${Math.round(environment.solarGhi)} W/m²`;

  const svg = [
    `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${_posterEscXml(`AeroThermal Twin Urban Climate Engineering Poster - ${cityMeta.name}`)}">`,
    `<title>${_posterEscXml(`AeroThermal Twin — ${cityMeta.name} (${theme.label})`)}</title>`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="${theme.sheetBg}"/>`,
    `<rect x="20" y="20" width="${W - 40}" height="${H - 40}" rx="14" fill="${theme.sheetBgAlt}" stroke="${theme.borderOuter}" stroke-width="1.4"/>`,
    cropMarks,
    // Header Title Block
    `<g id="poster-header">`,
    `<rect x="38" y="34" width="1524" height="66" rx="10" fill="${theme.cardBg}" stroke="${theme.borderOuter}" stroke-width="1.2"/>`,
    `<rect x="38" y="34" width="6" height="66" rx="3" fill="${theme.accentCyan}"/>`,
    `<text x="58" y="54" fill="${theme.accentCyan}" font-family="${POSTER_FONT_MONO}" font-size="9.5" font-weight="800" letter-spacing="1.4">AEROTHERMAL TWIN // URBAN MICROCLIMATE ENGINEERING TITLE BLOCK</text>`,
    `<text x="58" y="79" fill="${theme.textPrimary}" font-family="${POSTER_FONT_SANS}" font-size="22" font-weight="800">${_posterEscXml(cityMeta.name)}</text>`,
    `<text x="58" y="93" fill="${theme.textSecondary}" font-family="${POSTER_FONT_MONO}" font-size="9.5">${_posterEscXml(subtitle)}</text>`,
    windRoseSvg,
    headerPillsSvg,
    `</g>`,
    planMapSvg,
    kpiSvg,
    diurnalSvg,
    portfolioSvg,
    roiBannerSvg,
    `</svg>`,
  ].join('\n');

  return {
    svg,
    width: W,
    height: H,
    theme: snap.themeKey,
    layer: snap.layer,
    snapshot: snap,
  };
}

/**
 * Composite the live 3D isometric canvas onto a high-resolution 2x offscreen Canvas
 * framed with a sleek architectural engineering title banner, UTCI/AQI/RH colorbar,
 * and live microclimate + ROI KPI strip for 1-click social/presentation PNG download.
 */
export function exportClimatePosterPng(sourceCanvas, solver, baselineSolver = null, options = {}) {
  const snap = collectClimateReportSnapshot(solver, baselineSolver, options);
  const { theme, cityMeta, environment, currentStats, deltas, economics, diurnal, unit, layer } = snap;

  const scale = options.scale || 2;
  const baseW = options.width || 1200;
  const baseH = options.height || 760;
  const outW = Math.round(baseW * scale);
  const outH = Math.round(baseH * scale);

  const canvas =
    options.targetCanvas ||
    (typeof document !== 'undefined' && typeof document.createElement === 'function'
      ? document.createElement('canvas')
      : null);

  if (!canvas) {
    throw new Error('exportClimatePosterPng requires a browser DOM or targetCanvas');
  }
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');

  ctx.save();
  ctx.scale(scale, scale);

  // 1. Studio Backdrop
  ctx.fillStyle = theme.sheetBg;
  ctx.fillRect(0, 0, baseW, baseH);

  const pad = 16;
  const bannerH = 148;
  const stageX = pad;
  const stageY = pad;
  const stageW = baseW - pad * 2;
  const stageH = baseH - bannerH - pad * 2 - 10;

  // 2. Live 3D Isometric Canvas Showcase Frame
  ctx.save();
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(stageX, stageY, stageW, stageH, 12);
  } else {
    ctx.rect(stageX, stageY, stageW, stageH);
  }
  ctx.clip();
  ctx.fillStyle = theme.mapBg;
  ctx.fillRect(stageX, stageY, stageW, stageH);

  if (sourceCanvas && sourceCanvas.width > 0 && sourceCanvas.height > 0) {
    const srcAspect = sourceCanvas.width / sourceCanvas.height;
    const dstAspect = stageW / stageH;
    let drawW = stageW;
    let drawH = stageH;
    let drawX = stageX;
    let drawY = stageY;
    if (srcAspect > dstAspect) {
      drawH = stageH;
      drawW = stageH * srcAspect;
      drawX = stageX + (stageW - drawW) * 0.5;
    } else {
      drawW = stageW;
      drawH = stageW / srcAspect;
      drawY = stageY + (stageH - drawH) * 0.5;
    }
    ctx.drawImage(sourceCanvas, drawX, drawY, drawW, drawH);
  }

  // Sleek top-left floating engineering watermark pill on 3D canvas
  const wmW = 360;
  const wmH = 44;
  ctx.fillStyle = theme.id === 'print' ? 'rgba(255,255,255,0.88)' : 'rgba(6,10,20,0.82)';
  ctx.strokeStyle = theme.borderOuter;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(stageX + 14, stageY + 14, wmW, wmH, 8);
  } else {
    ctx.rect(stageX + 14, stageY + 14, wmW, wmH);
  }
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = theme.accentCyan;
  ctx.font = `800 9px ${POSTER_FONT_MONO}`;
  ctx.textBaseline = 'top';
  ctx.fillText('AEROTHERMAL TWIN · 2× HIGH-RES SHOWCASE', stageX + 24, stageY + 21);

  ctx.fillStyle = theme.textPrimary;
  ctx.font = `700 13px ${POSTER_FONT_SANS}`;
  ctx.fillText(
    `${cityMeta.name} · ${environment.dateLabel} ${environment.solarHourLabel}`,
    stageX + 24,
    stageY + 35
  );
  ctx.restore();

  // Frame border around 3D stage
  ctx.strokeStyle = theme.borderOuter;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(stageX, stageY, stageW, stageH, 12);
  } else {
    ctx.rect(stageX, stageY, stageW, stageH);
  }
  ctx.stroke();

  // 3. Bottom Architectural Engineering Title Banner
  const by = stageY + stageH + 10;
  ctx.fillStyle = theme.cardBg;
  ctx.strokeStyle = theme.borderOuter;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(pad, by, stageW, bannerH, 12);
  } else {
    ctx.rect(pad, by, stageW, bannerH);
  }
  ctx.fill();
  ctx.stroke();

  // Left accent bar
  ctx.fillStyle = theme.accentCyan;
  ctx.fillRect(pad, by + 10, 4, bannerH - 20);

  // Left Title Block (x = pad + 18 .. pad + 350)
  const lx = pad + 18;
  ctx.fillStyle = theme.accentCyan;
  ctx.font = `800 9.5px ${POSTER_FONT_MONO}`;
  ctx.fillText(`URBAN MICROCLIMATE REPORT · ${environment.climateScenarioShort.toUpperCase()}`, lx, by + 16);

  ctx.fillStyle = theme.textPrimary;
  ctx.font = `800 18px ${POSTER_FONT_SANS}`;
  ctx.fillText(cityMeta.name, lx, by + 33);

  ctx.fillStyle = theme.textSecondary;
  ctx.font = `600 10px ${POSTER_FONT_MONO}`;
  ctx.fillText(
    `${environment.latLabel} · ${environment.dateLabel} · ${environment.solarHourLabel} · Wind ${environment.windCardinal} ${environment.windSpeedMs.toFixed(1)} m/s`,
    lx,
    by + 58
  );
  ctx.fillText(
    `RH ${Math.round(environment.ambientRhPct)}% · Traffic ${environment.trafficShort} · ${environment.engineLabel}`,
    lx,
    by + 74
  );

  // Embedded Colorbar below Title Block (x = lx, y = by + 98, w = 310)
  const legend = _posterLegendForLayer(layer, currentStats, unit);
  const cbW = 314;
  const cbY = by + 104;
  const grad = ctx.createLinearGradient(lx, cbY, lx + cbW, cbY);
  legend.stops.forEach((s, idx) => {
    grad.addColorStop(idx / Math.max(legend.stops.length - 1, 1), s.color);
  });
  ctx.fillStyle = theme.textMuted;
  ctx.font = `700 8.5px ${POSTER_FONT_SANS}`;
  ctx.fillText(legend.title, lx, by + 91);
  ctx.fillStyle = legend.badgeColor;
  ctx.textAlign = 'right';
  ctx.font = `700 8.5px ${POSTER_FONT_MONO}`;
  ctx.fillText(`${legend.badge} (${legend.unitLabel})`, lx + cbW, by + 91);
  ctx.textAlign = 'left';

  ctx.fillStyle = grad;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(lx, cbY, cbW, 12, 4);
  } else {
    ctx.rect(lx, cbY, cbW, 12);
  }
  ctx.fill();
  ctx.strokeStyle = theme.borderInner;
  ctx.lineWidth = 0.8;
  ctx.stroke();

  ctx.fillStyle = theme.textMuted;
  ctx.font = `600 8.5px ${POSTER_FONT_MONO}`;
  legend.ticks.forEach((tk, idx) => {
    const frac = idx / Math.max(legend.ticks.length - 1, 1);
    ctx.textAlign = idx === 0 ? 'left' : idx === legend.ticks.length - 1 ? 'right' : 'center';
    ctx.fillText(tk, lx + frac * cbW, cbY + 16);
  });
  ctx.textAlign = 'left';

  // Right KPI Strip (2 rows x 3 cards cleanly laid out in remaining banner space)
  const kpiX = lx + cbW + 24;
  const kpiW = pad + stageW - kpiX - 14;
  const cols = 3;
  const rows = 2;
  const gap = 8;
  const cardW = (kpiW - gap * (cols - 1)) / cols;
  const cardH = (bannerH - 28 - gap) / rows;

  const dhSaved = diurnal.kpis.coolingDegreeHoursSaved || 0;
  const dhDisp = unit === 'F' ? dhSaved * 1.8 : dhSaved;
  const effDisp = unit === 'F' ? economics.efficiencyCPer100k * 1.8 : economics.efficiencyCPer100k;

  const kpiCards = [
    {
      lbl: 'MEAN / PEAK UTCI',
      val: `${formatTemp(currentStats.meanUtci, unit)} / ${formatTemp(currentStats.maxUtci, unit)}`,
      sub: `Δ ${formatDeltaTemp(deltas.meanUtciDeltaC, unit)} avg · ${formatDeltaTemp(deltas.peakUtciDeltaC, unit)} peak`,
      valColor: theme.textPrimary,
      subColor: deltas.meanUtciDeltaC <= -0.1 ? theme.accentEmerald : theme.textSecondary,
    },
    {
      lbl: 'EPA AQI & PM2.5',
      val: `AQI ${Math.round(currentStats.meanAqi)} · ${snap.aqiCategory.short}`,
      sub: `PM2.5 ${currentStats.meanPm25.toFixed(1)} µg/m³ · NOx ${currentStats.meanNox.toFixed(0)} ppb`,
      valColor: snap.aqiCategory.color,
      subColor: theme.textSecondary,
    },
    {
      lbl: 'PSYCHROMETRICS',
      val: `${currentStats.meanRh.toFixed(0)}% RH · Tw ${formatTemp(currentStats.meanWetBulb, unit)}`,
      sub: `Dew Pt ${formatTemp(currentStats.meanDewPoint, unit)} · ${snap.humidityCategory.short}`,
      valColor: snap.humidityCategory.color,
      subColor: theme.textSecondary,
    },
    {
      lbl: '24H DIURNAL SAVED',
      val: `${dhDisp >= 0 ? '+' : ''}${dhDisp.toFixed(1)} °${unit}·h`,
      sub: `Comfort ${diurnal.kpis.comfortableWalkableHours.toFixed(1)}h · Peak ${diurnal.kpis.peakHourLabel}`,
      valColor: theme.accentCyan,
      subColor: theme.textSecondary,
    },
    {
      lbl: 'COOLING CAPEX & ROI',
      val: `${formatCurrencyCompact(economics.totalCapexUSD)} · ${effDisp.toFixed(2)}°/$100k`,
      sub: `Water ${economics.waterM3PerDay.toFixed(1)} m³/d · O&M ${formatCurrencyCompact(economics.annualOmUSD)}/yr`,
      valColor: theme.accentAmber,
      subColor: theme.textSecondary,
    },
    {
      lbl: 'CANOPY & VENTILATION',
      val: `${currentStats.canopyCoverPct.toFixed(1)}% Cool · ${Math.round(currentStats.ventilationIndex)}% Vent`,
      sub: `CO₂ ${Math.round(economics.co2KgPerYr)} kg/yr · HVAC ${economics.hvacMwhPerYr.toFixed(1)} MWh/yr`,
      valColor: theme.accentEmerald,
      subColor: theme.textSecondary,
    },
  ];

  kpiCards.forEach((c, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cx = kpiX + col * (cardW + gap);
    const cy = by + 14 + row * (cardH + gap);

    ctx.fillStyle = theme.cardBgInner;
    ctx.strokeStyle = theme.borderInner;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(cx, cy, cardW, cardH, 7);
    } else {
      ctx.rect(cx, cy, cardW, cardH);
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = theme.textMuted;
    ctx.font = `700 8px ${POSTER_FONT_SANS}`;
    ctx.fillText(c.lbl, cx + 9, cy + 8);

    ctx.fillStyle = c.valColor;
    ctx.font = `800 12.5px ${POSTER_FONT_MONO}`;
    ctx.fillText(c.val, cx + 9, cy + 21);

    ctx.fillStyle = c.subColor;
    ctx.font = `600 8.8px ${POSTER_FONT_MONO}`;
    ctx.fillText(c.sub, cx + 9, cy + 39);
  });

  ctx.restore();

  let cachedDataUrl = null;
  return {
    canvas,
    get dataUrl() {
      if (cachedDataUrl === null) {
        cachedDataUrl = typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
      }
      return cachedDataUrl;
    },
    width: outW,
    height: outH,
    theme: snap.themeKey,
    snapshot: snap,
    toBlob: () =>
      new Promise((resolve) => {
        if (typeof canvas.toBlob === 'function') {
          canvas.toBlob((blob) => resolve(blob), 'image/png');
        } else {
          resolve(null);
        }
      }),
  };
}

/**
 * Generate a publication-ready Executive Markdown Engineering Audit Report covering:
 *  - Site & Climate Metadata
 *  - Microclimate KPIs (Treated vs. Baseline)
 *  - 24-Hour Diurnal Degree-Hours Saved & Stress Analytics
 *  - Coupled Air Quality (EPA AQI, PM2.5, NOx)
 *  - Psychrometrics & Latent Vapor Coupling (RH%, Dew Point, Wet-Bulb)
 *  - Pedestrian Walkability & Cool Path Savings
 *  - Capital Budget, Intervention Portfolio & ROI Co-Benefits
 */
export function exportClimateReportMarkdown(solver, baselineSolver = null, options = {}) {
  const snap = collectClimateReportSnapshot(solver, baselineSolver, options);
  const {
    cityMeta,
    environment,
    currentStats: cur,
    baselineStats: base,
    deltas,
    diurnal,
    economics,
    route,
    unit,
  } = snap;

  const dk = diurnal.kpis;
  const dhSaved = unit === 'F' ? dk.coolingDegreeHoursSaved * 1.8 : dk.coolingDegreeHoursSaved;
  const effDisp = unit === 'F' ? economics.efficiencyCPer100k * 1.8 : economics.efficiencyCPer100k;
  const wetBulbDepC = Math.max(0, cur.meanAirTemp - cur.meanWetBulb);

  const lines = [
    `# AeroThermal Twin — Urban Climate Engineering Audit Report`,
    ``,
    `## 1. District & Atmospheric Boundary Conditions`,
    `| Parameter | Value |`,
    `| --- | --- |`,
    `| **District** | ${cityMeta.name} |`,
    `| **Latitude & Domain** | ${environment.latLabel} · ${environment.domainWidthM} m × ${environment.domainHeightM} m (${environment.gridNx}×${environment.gridNy} @ ${environment.cellSizeM} m/cell) |`,
    `| **Calendar Date & Solar Time** | ${environment.dateLabel} (Day ${environment.dayOfYear}) · ${environment.solarHourLabel} Local Solar |`,
    `| **Climate Scenario** | ${environment.climateScenarioName} |`,
    `| **Solar Geometry & Irradiance** | Elevation ${_posterFmtNum(environment.solarElevationDeg, 1)}° · Azimuth ${_posterFmtNum(environment.solarAzimuthDeg, 0)}° · Clear-Sky GHI ${_posterFmtNum(environment.solarGhi, 0)} W/m² |`,
    `| **Inlet Wind Vector** | ${environment.windCardinal} (${environment.windDirDeg}°) @ ${_posterFmtNum(environment.windSpeedMs, 1)} m/s |`,
    `| **Ambient Relative Humidity** | ${_posterFmtNum(environment.ambientRhPct, 0)}% (${snap.humidityCategory.label}) |`,
    `| **Arterial Traffic Regime** | ${environment.trafficLabel} |`,
    `| **Fluid Solver Backend** | ${environment.engineLabel} |`,
    ``,
    `## 2. Urban Microclimate KPIs (Baseline vs. Treated)`,
    `| Metric | Baseline | Treated | Delta |`,
    `| --- | ---: | ---: | ---: |`,
    `| **Mean Street UTCI** | ${formatTemp(base.meanUtci, unit)} | ${formatTemp(cur.meanUtci, unit)} (${snap.stressCategory.short}) | ${formatDeltaTemp(deltas.meanUtciDeltaC, unit)} |`,
    `| **Peak Hotspot UTCI** | ${formatTemp(base.maxUtci, unit)} | ${formatTemp(cur.maxUtci, unit)} | ${formatDeltaTemp(deltas.peakUtciDeltaC, unit)} |`,
    `| **Min Street UTCI** | ${formatTemp(base.minUtci, unit)} | ${formatTemp(cur.minUtci, unit)} | ${formatDeltaTemp(cur.minUtci - base.minUtci, unit)} |`,
    `| **Mean Canyon Air Temp** | ${formatTemp(base.meanAirTemp, unit)} | ${formatTemp(cur.meanAirTemp, unit)} | ${formatDeltaTemp(deltas.meanAirDeltaC, unit)} |`,
    `| **Canopy & Cool Surface Cover** | ${_posterFmtNum(base.canopyCoverPct, 1)}% | ${_posterFmtNum(cur.canopyCoverPct, 1)}% | ${_posterFmtSigned(deltas.canopyGainPct, 1, '%')} |`,
    `| **Shaded Street Area** | ${_posterFmtNum(base.shadedPct, 1)}% | ${_posterFmtNum(cur.shadedPct, 1)}% | ${_posterFmtSigned(cur.shadedPct - base.shadedPct, 1, '%')} |`,
    `| **Living Green Roof Coverage** | ${_posterFmtNum(base.greenRoofPct, 1)}% | ${_posterFmtNum(cur.greenRoofPct, 1)}% | ${_posterFmtSigned(cur.greenRoofPct - base.greenRoofPct, 1, '%')} |`,
    `| **Ventilation Index** | ${_posterFmtNum(base.ventilationIndex, 1)}% | ${_posterFmtNum(cur.ventilationIndex, 1)}% | ${_posterFmtSigned(deltas.ventilationDelta, 1, '%')} |`,
    `| **Wind Speed (1.5m / 15m / 35m)** | ${_posterFmtNum(base.meanWindStreet, 2)} / ${_posterFmtNum(base.meanWindMid, 2)} / ${_posterFmtNum(base.meanWindRoof, 2)} m/s | ${_posterFmtNum(cur.meanWindStreet, 2)} / ${_posterFmtNum(cur.meanWindMid, 2)} / ${_posterFmtNum(cur.meanWindRoof, 2)} m/s | Venturi ${_posterFmtNum(cur.venturiRatio, 2)}× |`,
    ``,
    `## 3. 24-Hour Diurnal Thermal Analytics`,
    `| Diurnal Metric | Value |`,
    `| --- | ---: |`,
    `| **Daily Cooling Degree-Hours Saved** | ${_posterFmtSigned(dhSaved, 2)} °${unit}·h |`,
    `| **Daily Mean UTCI (24h Avg)** | ${formatTemp(dk.dailyMeanUtci, unit)} |`,
    `| **Diurnal Peak Hour & Mean UTCI** | ${dk.peakHourLabel} (${formatTemp(dk.peakMeanUtci, unit)}) |`,
    `| **Peak Heat Stress Hours (>38°C)** | ${dk.peakStressHours} h (Baseline: ${dk.baselinePeakStressHours} h) |`,
    `| **Comfortable Walkable Hours (9–26°C)** | ${_posterFmtNum(dk.comfortableWalkableHours, 2)} h (Baseline: ${_posterFmtNum(dk.baselineComfortableWalkableHours, 2)} h) |`,
    `| **Cold Stress Hours (<9°C)** | ${dk.coldStressHours} h |`,
    ``,
    `## 4. Coupled Air Quality & Traffic Dispersion (2024 US EPA AQI)`,
    `| Air Quality Metric | Baseline | Treated | Delta |`,
    `| --- | ---: | ---: | ---: |`,
    `| **Mean Street EPA AQI** | ${_posterFmtNum(base.meanAqi, 1)} | ${_posterFmtNum(cur.meanAqi, 1)} (${snap.aqiCategory.label}) | ${_posterFmtSigned(deltas.meanAqiDelta, 1)} |`,
    `| **Peak Canyon EPA AQI** | ${_posterFmtNum(base.maxAqi, 1)} | ${_posterFmtNum(cur.maxAqi, 1)} | ${_posterFmtSigned(cur.maxAqi - base.maxAqi, 1)} |`,
    `| **Mean Street PM2.5** | ${_posterFmtNum(base.meanPm25, 2)} µg/m³ | ${_posterFmtNum(cur.meanPm25, 2)} µg/m³ | ${_posterFmtSigned(deltas.meanPm25Delta, 2, ' µg/m³')} |`,
    `| **Peak Canyon PM2.5** | ${_posterFmtNum(base.maxPm25, 2)} µg/m³ | ${_posterFmtNum(cur.maxPm25, 2)} µg/m³ | ${_posterFmtSigned(cur.maxPm25 - base.maxPm25, 2, ' µg/m³')} |`,
    `| **Mean Street NOx** | ${_posterFmtNum(base.meanNox, 1)} ppb | ${_posterFmtNum(cur.meanNox, 1)} ppb | ${_posterFmtSigned(deltas.meanNoxDelta, 1, ' ppb')} |`,
    ``,
    `## 5. Atmospheric Psychrometrics & Latent Vapor Coupling`,
    `| Psychrometric Metric | Value |`,
    `| --- | ---: |`,
    `| **Mean Street Relative Humidity (RH)** | ${_posterFmtNum(cur.meanRh, 1)}% (Range ${_posterFmtNum(cur.minRh, 1)}% – ${_posterFmtNum(cur.maxRh, 1)}%) |`,
    `| **Specific Humidity (q)** | ${_posterFmtNum(cur.meanSpecificHumidity, 2)} g/kg |`,
    `| **Mean Dew Point (Td)** | ${formatTemp(cur.meanDewPoint, unit)} |`,
    `| **Mean / Peak Wet-Bulb (Tw)** | ${formatTemp(cur.meanWetBulb, unit)} / ${formatTemp(cur.maxWetBulb, unit)} |`,
    `| **Mean Wet-Bulb Depression (T − Tw)** | ${_posterFmtNum(wetBulbDepC, 2)} °C |`,
    `| **Humidity Regime** | ${snap.humidityCategory.label} |`,
    ``,
    `## 6. Pedestrian Walkability — Coolest vs. Shortest Route`,
  ];

  if (route && route.reachable && route.comparison) {
    const sm = route.shortest.metrics;
    const cm = route.coolest.metrics;
    const cmp = route.comparison;
    lines.push(
      `| Route Metric | Shortest Path | Coolest Path | Advantage |`,
      `| --- | ---: | ---: | ---: |`,
      `| **Walk Distance & Time** | ${_posterFmtNum(sm.distanceM, 0)} m (${formatWalkTime(sm.walkTimeSec)}) | ${_posterFmtNum(cm.distanceM, 0)} m (${formatWalkTime(cm.walkTimeSec)}) | +${_posterFmtNum(cmp.detourM, 0)} m (+${_posterFmtNum(cmp.detourPct, 1)}%) |`,
      `| **Mean Route UTCI** | ${formatTemp(sm.meanUtci, unit)} | ${formatTemp(cm.meanUtci, unit)} | ${formatDeltaTemp(-cmp.utciReductionC, unit)} |`,
      `| **Peak Route UTCI** | ${formatTemp(sm.peakUtci, unit)} | ${formatTemp(cm.peakUtci, unit)} | ${formatDeltaTemp(-cmp.peakReductionC, unit)} |`,
      `| **Shaded Walk Fraction** | ${_posterFmtNum(sm.shadePct, 1)}% | ${_posterFmtNum(cm.shadePct, 1)}% | ${_posterFmtSigned(cmp.shadeGainPct, 1, '%')} |`,
      `| **Heat-Stress Dose Reduction** | ${_posterFmtNum(sm.thermalDose, 1)} | ${_posterFmtNum(cm.thermalDose, 1)} | -${_posterFmtNum(cmp.doseReductionPct, 1)}% |`
    );
  } else {
    lines.push(`_No unobstructed pedestrian corridor between selected A/B markers._`);
  }

  lines.push(
    ``,
    `## 7. Capital Cooling Budget, Intervention Mix & ROI`,
    `| Financial & Co-Benefit Metric | Value |`,
    `| --- | ---: |`,
    `| **Total Capital Expenditure (CapEx)** | ${formatCurrencyCompact(economics.totalCapexUSD)} ($${Math.round(economics.totalCapexUSD).toLocaleString('en-US')}) |`,
    `| **Annual O&M (Gross / Net of HVAC)** | ${formatCurrencyCompact(economics.annualOmUSD)}/yr / ${formatCurrencyCompact(economics.netAnnualOmUSD)}/yr |`,
    `| **Daily Water Consumption** | ${_posterFmtNum(economics.waterM3PerDay, 2)} m³/day (${_posterFmtNum(economics.waterLPerHr, 1)} L/hr peak) |`,
    `| **Cooling Efficiency** | ${_posterFmtNum(effDisp, 2)} °${unit} per $100k |`,
    `| **Cost per °C Mean UTCI Reduced** | ${economics.costPerDegreeUSD > 0 ? formatCurrencyCompact(economics.costPerDegreeUSD) : '$0'} |`,
    `| **Annual CO₂ Sequestration** | ${_posterFmtNum(economics.co2KgPerYr, 1)} kg/yr (${_posterFmtNum(economics.co2TonnesPerYr, 3)} t/yr) |`,
    `| **Annual Stormwater Retention** | ${_posterFmtNum(economics.stormwaterM3PerYr, 1)} m³/yr |`,
    `| **Annual Rooftop HVAC Energy Offset** | ${_posterFmtNum(economics.hvacKwhPerYr, 0)} kWh/yr (${formatCurrencyCompact(economics.hvacSavingsUSDPerYr)}/yr) |`,
    ``,
    `### Intervention Portfolio Breakdown (${economics.totalCells} cells · ${economics.totalAreaM2} m² @ ${CELL_AREA_M2} m²/cell)`,
    `| Intervention | Cells | Area (m²) | CapEx | Annual O&M | Water (m³/day) |`,
    `| --- | ---: | ---: | ---: | ---: | ---: |`
  );

  for (const item of economics.breakdown) {
    lines.push(
      `| ${item.name} | ${item.cells} | ${item.areaM2} | ${formatCurrencyCompact(item.capexUSD)} | ${formatCurrencyCompact(item.annualOmUSD)}/yr | ${_posterFmtNum(item.waterM3PerDay, 2)} |`
    );
  }

  lines.push(
    ``,
    `---`,
    `_Generated offline by AeroThermal Twin v3.0 · D2Q9 Smagorinsky-LES LBM + Bröde-Fiala UTCI + 2024 US EPA AQI + Stull Psychrometrics._`
  );

  return lines.join('\n');
}

/**
 * Generate a structured JSON audit report payload for archival or downstream GIS/BIM tools.
 */
export function exportClimateReportJson(solver, baselineSolver = null, options = {}) {
  const snap = collectClimateReportSnapshot(solver, baselineSolver, options);
  const payload = {
    schema: 'aerothermal-twin.audit-report.v1',
    city: snap.cityMeta,
    environment: snap.environment,
    microclimate: {
      unit: snap.unit,
      baseline: snap.baselineStats,
      treated: snap.currentStats,
      deltas: snap.deltas,
    },
    diurnal: {
      kpis: snap.diurnal.kpis,
      hasBaselineDiff: snap.diurnal.hasBaselineDiff,
      hours: snap.diurnal.treated.map((h, i) => ({
        hour: h.hour,
        label: h.label,
        treatedMeanUtci: Number(h.meanUtci.toFixed(2)),
        baselineMeanUtci: Number(snap.diurnal.baseline[i].meanUtci.toFixed(2)),
        treatedPeakUtci: Number(h.peakUtci.toFixed(2)),
        ambientTempC: Number(h.ambientTempC.toFixed(2)),
      })),
    },
    routing: snap.route && snap.route.reachable
      ? {
          reachable: true,
          start: snap.route.start,
          end: snap.route.end,
          shortest: snap.route.shortest.metrics,
          coolest: snap.route.coolest.metrics,
          comparison: snap.route.comparison,
        }
      : { reachable: false },
    economics: snap.economics,
  };
  return options.pretty !== false ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
}
