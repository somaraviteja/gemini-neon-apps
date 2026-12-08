/**
 * Custom City Blueprint Import/Export & GeoJSON Building Footprint Loader (M14)
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 * Provides:
 *  - Lossless Native Studio Blueprint JSON export & import (`exportBlueprintJSON`, `importBlueprintJSON`)
 *  - Standard RFC 7946 GeoJSON Building Footprint & Urban Landuse rasterizer (`importGeoJSON`)
 *    supporting Polygon & MultiPolygon (with interior courtyard holes), `height`, `building:levels`
 *    (× 3.5 m fallback), `material`, `roof:material`, `landuse`, `natural=wood`, `natural=water`,
 *    and automatic lon/lat WGS84 or local-meter projection with centroid latitude extraction
 *  - Clean GeoJSON exporter (`exportGeoJSON`) merging cells into compact maximal rectangles
 *  - Built-in offline sample GeoJSON districts (Barcelona Eixample Superblock & Singapore Marina Pocket District)
 */

import { CANOPY, CELL_SIZE_M, GRID_NX, GRID_NY, GROUND, ROOF } from './constants.js';
import { clamp } from './solar.js';

export const BLUEPRINT_FORMAT = 'aerothermal-twin-blueprint';
export const BLUEPRINT_VERSION = 1;
export const METERS_PER_LEVEL = 3.5;

const VALID_CLIMATE_SCENARIOS = new Set(['summer', 'heat_dome', 'equinox', 'winter']);

const DEFAULT_CUSTOM_PALETTE = {
  facadeLit: [214, 218, 226],
  facadeMid: [154, 164, 180],
  facadeShade: [90, 102, 122],
  roofBase: [112, 120, 134],
  windowTint: [126, 178, 218],
};

const BARCELONA_PALETTE = {
  facadeLit: [236, 210, 178],
  facadeMid: [198, 166, 136],
  facadeShade: [134, 112, 98],
  roofBase: [176, 108, 84],
  windowTint: [78, 104, 124],
};

const SINGAPORE_PALETTE = {
  facadeLit: [188, 214, 224],
  facadeMid: [126, 162, 182],
  facadeShade: [72, 102, 124],
  roofBase: [96, 114, 126],
  windowTint: [134, 214, 232],
};

function _bpClonePalette(palette) {
  const src = palette && typeof palette === 'object' ? palette : DEFAULT_CUSTOM_PALETTE;
  const rgb = (arr, fallback) =>
    Array.isArray(arr) && arr.length === 3 && arr.every((v) => Number.isFinite(v))
      ? [clamp(Math.round(arr[0]), 0, 255), clamp(Math.round(arr[1]), 0, 255), clamp(Math.round(arr[2]), 0, 255)]
      : [...fallback];
  return {
    facadeLit: rgb(src.facadeLit, DEFAULT_CUSTOM_PALETTE.facadeLit),
    facadeMid: rgb(src.facadeMid, DEFAULT_CUSTOM_PALETTE.facadeMid),
    facadeShade: rgb(src.facadeShade, DEFAULT_CUSTOM_PALETTE.facadeShade),
    roofBase: rgb(src.roofBase, DEFAULT_CUSTOM_PALETTE.roofBase),
    windowTint: rgb(src.windowTint, DEFAULT_CUSTOM_PALETTE.windowTint),
  };
}

function _bpComputeGridStats(buildingHeight, roofType, groundType, canopyType) {
  let buildingCells = 0;
  let maxBuildingHeightM = 0;
  let greenRoofCells = 0;
  let treeCells = 0;
  let shadeSailCells = 0;
  let limestoneCells = 0;
  let waterCells = 0;
  let parkCells = 0;

  for (let i = 0; i < buildingHeight.length; i++) {
    const h = buildingHeight[i];
    if (h > 0) {
      buildingCells++;
      if (h > maxBuildingHeightM) maxBuildingHeightM = h;
      if (roofType[i] === ROOF.GREEN_ROOF) greenRoofCells++;
      continue;
    }
    if (canopyType[i] === CANOPY.OAK_TREE) treeCells++;
    else if (canopyType[i] === CANOPY.SHADE_SAIL) shadeSailCells++;

    if (groundType[i] === GROUND.COOL_LIMESTONE) limestoneCells++;
    else if (groundType[i] === GROUND.WATER_PLAZA) waterCells++;
    else if (groundType[i] === GROUND.GRASS_PARK) parkCells++;
  }

  return {
    totalCells: buildingHeight.length,
    buildingCells,
    maxBuildingHeightM: Number(maxBuildingHeightM.toFixed(1)),
    greenRoofCells,
    treeCells,
    shadeSailCells,
    limestoneCells,
    waterCells,
    parkCells,
  };
}

function _bpValidateRouteMarker(pt, nx, ny) {
  if (pt === null || pt === undefined) return { ok: true, value: null };
  if (typeof pt !== 'object' || Array.isArray(pt)) {
    return { ok: false, error: 'Route marker must be an object with numeric { x, y } coordinates.' };
  }
  const x = Number(pt.x);
  const y = Number(pt.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, error: 'Route marker coordinates must be finite numbers.' };
  }
  return {
    ok: true,
    value: {
      x: clamp(Math.round(x), 0, nx - 1),
      y: clamp(Math.round(y), 0, ny - 1),
    },
  };
}

function _bpResampleGrid(src, srcNx, srcNy, dstNx, dstNy, ArrayCtor) {
  if (srcNx === dstNx && srcNy === dstNy) {
    return new ArrayCtor(src);
  }
  const out = new ArrayCtor(dstNx * dstNy);
  for (let y = 0; y < dstNy; y++) {
    const sy = Math.min(srcNy - 1, Math.floor(((y + 0.5) / dstNy) * srcNy));
    const sRow = sy * srcNx;
    const dRow = y * dstNx;
    for (let x = 0; x < dstNx; x++) {
      const sx = Math.min(srcNx - 1, Math.floor(((x + 0.5) / dstNx) * srcNx));
      out[dRow + x] = src[sRow + sx];
    }
  }
  return out;
}

/**
 * Serialize full live city state (grid geometry, all painted interventions, climate/solar/wind,
 * and Cool Path A/B markers) into a lossless plain JS Blueprint object.
 */
export function serializeBlueprint(solver, options = {}) {
  const {
    id = 'custom_blueprint',
    name = 'Custom City Blueprint',
    shortName = null,
    tagline = 'Lossless AeroThermal Twin microclimate scenario',
    palette = null,
    routeEnabled = false,
    routeStart = null,
    routeEnd = null,
    baselineSolver = null,
    includeBaseline = false,
  } = options;

  const baseGrid =
    includeBaseline && baselineSolver && baselineSolver.nx === solver.nx && baselineSolver.ny === solver.ny
      ? {
          buildingHeight: Array.from(baselineSolver.buildingHeight),
          roofType: Array.from(baselineSolver.roofType),
          groundType: Array.from(baselineSolver.groundType),
          canopyType: Array.from(baselineSolver.canopyType),
        }
      : null;

  return {
    format: BLUEPRINT_FORMAT,
    version: BLUEPRINT_VERSION,
    exportedAt: new Date().toISOString(),
    meta: {
      id: String(id),
      name: String(name),
      shortName: String(shortName || name),
      tagline: String(tagline),
      palette: palette ? _bpClonePalette(palette) : null,
    },
    grid: {
      nx: solver.nx,
      ny: solver.ny,
      cellSizeM: solver.cellSizeM,
      buildingHeight: Array.from(solver.buildingHeight),
      roofType: Array.from(solver.roofType),
      groundType: Array.from(solver.groundType),
      canopyType: Array.from(solver.canopyType),
    },
    environment: {
      latitude: solver.latitude,
      dayOfYear: solver.dayOfYear,
      solarHour: solver.solarHour,
      climateScenario: solver.climateScenario || 'summer',
      peakAmbientC: solver.peakAmbientC,
      diurnalRangeC: solver.diurnalRangeC,
      humidityPct: solver.humidityPct,
      windSpeedMs: solver.windSpeedMs,
      windDirDeg: solver.windDirDeg,
      thermalStorageC: solver.thermalStorageC ?? 0.0,
      skyCoolingMul: solver.skyCoolingMul ?? 1.0,
      baseClimate: solver._baseClimate ? { ...solver._baseClimate } : null,
    },
    route: {
      enabled: Boolean(routeEnabled),
      start: routeStart ? { x: Math.round(routeStart.x), y: Math.round(routeStart.y) } : null,
      end: routeEnd ? { x: Math.round(routeEnd.x), y: Math.round(routeEnd.y) } : null,
    },
    baselineGrid: baseGrid,
  };
}

/**
 * Export full city state to a lossless Native Studio Blueprint JSON string.
 */
export function exportBlueprintJSON(solver, options = {}) {
  const obj = serializeBlueprint(solver, options);
  return JSON.stringify(obj, null, options.pretty ? 2 : 0);
}

/**
 * Parse and validate a Native Studio Blueprint JSON string or object.
 * Never throws: returns `{ ok: true, kind: 'blueprint', layout, baseline, route, stats }`
 * or `{ ok: false, code, error }`.
 */
export function importBlueprintJSON(input, options = {}) {
  const {
    targetNx = GRID_NX,
    targetNy = GRID_NY,
    strictDimensions = false,
  } = options;

  let obj = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) {
      return { ok: false, code: 'EMPTY_INPUT', error: 'Blueprint JSON input is empty.' };
    }
    try {
      obj = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, code: 'INVALID_JSON', error: `Malformed JSON: ${err.message}` };
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, code: 'INVALID_PAYLOAD', error: 'Blueprint root must be a JSON object.' };
  }

  if (obj.format !== BLUEPRINT_FORMAT) {
    return {
      ok: false,
      code: 'WRONG_FORMAT',
      error: `Expected blueprint format "${BLUEPRINT_FORMAT}", received "${String(obj.format ?? 'missing')}".`,
    };
  }

  if (!Number.isInteger(obj.version) || obj.version < 1 || obj.version > BLUEPRINT_VERSION) {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      error: `Unsupported blueprint version: ${String(obj.version)}.`,
    };
  }

  const grid = obj.grid;
  if (!grid || typeof grid !== 'object') {
    return { ok: false, code: 'MISSING_GRID', error: 'Blueprint is missing required "grid" section.' };
  }

  const nx = grid.nx;
  const ny = grid.ny;
  if (!Number.isInteger(nx) || !Number.isInteger(ny) || nx < 8 || ny < 8 || nx > 512 || ny > 512) {
    return {
      ok: false,
      code: 'INVALID_DIMENSIONS',
      error: `Invalid grid dimensions nx=${String(nx)}, ny=${String(ny)}.`,
    };
  }

  if (strictDimensions && (nx !== targetNx || ny !== targetNy)) {
    return {
      ok: false,
      code: 'DIMENSION_MISMATCH',
      error: `Grid dimensions ${nx}×${ny} do not match solver grid ${targetNx}×${targetNy}.`,
    };
  }

  const expectedLen = nx * ny;
  const validateGridArray = (arr, label, minVal, maxVal, mustBeInt = false) => {
    if (!Array.isArray(arr) || arr.length !== expectedLen) {
      return {
        ok: false,
        code: 'INVALID_GRID_ARRAY',
        error: `"${label}" must be an array of length ${expectedLen} (got ${Array.isArray(arr) ? arr.length : typeof arr}).`,
      };
    }
    for (let i = 0; i < expectedLen; i++) {
      const v = arr[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        return {
          ok: false,
          code: 'NON_FINITE_CELL',
          error: `"${label}[${i}]" is not a finite number.`,
        };
      }
      if (v < minVal || v > maxVal || (mustBeInt && !Number.isInteger(v))) {
        return {
          ok: false,
          code: 'OUT_OF_RANGE_CELL',
          error: `"${label}[${i}]" value ${v} is outside valid range [${minVal}, ${maxVal}].`,
        };
      }
    }
    return { ok: true };
  };

  for (const check of [
    validateGridArray(grid.buildingHeight, 'grid.buildingHeight', 0, 500, false),
    validateGridArray(grid.roofType, 'grid.roofType', 0, ROOF.GREEN_ROOF, true),
    validateGridArray(grid.groundType, 'grid.groundType', 0, GROUND.GRASS_PARK, true),
    validateGridArray(grid.canopyType, 'grid.canopyType', 0, CANOPY.SHADE_SAIL, true),
  ]) {
    if (!check.ok) return check;
  }

  const env = obj.environment;
  if (!env || typeof env !== 'object') {
    return { ok: false, code: 'MISSING_ENVIRONMENT', error: 'Blueprint is missing required "environment" section.' };
  }

  const reqEnvNum = (key, lo, hi) => {
    const v = env[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return { ok: false, code: 'INVALID_ENVIRONMENT', error: `"environment.${key}" must be a finite number.` };
    }
    return { ok: true, value: clamp(v, lo, hi) };
  };

  const latRes = reqEnvNum('latitude', -66.5, 66.5);
  const doyRes = reqEnvNum('dayOfYear', 1, 365);
  const hrRes = reqEnvNum('solarHour', 0, 24);
  const peakRes = reqEnvNum('peakAmbientC', -40, 65);
  const rangeRes = reqEnvNum('diurnalRangeC', 0, 35);
  const humRes = reqEnvNum('humidityPct', 5, 100);
  const windSpdRes = reqEnvNum('windSpeedMs', 0.3, 16.0);
  const windDirRes = reqEnvNum('windDirDeg', -720, 720);
  for (const r of [latRes, doyRes, hrRes, peakRes, rangeRes, humRes, windSpdRes, windDirRes]) {
    if (!r.ok) return r;
  }

  const climateScenario = VALID_CLIMATE_SCENARIOS.has(env.climateScenario) ? env.climateScenario : 'summer';
  const thermalStorageC =
    typeof env.thermalStorageC === 'number' && Number.isFinite(env.thermalStorageC)
      ? clamp(env.thermalStorageC, 0, 15)
      : 0.0;
  const skyCoolingMul =
    typeof env.skyCoolingMul === 'number' && Number.isFinite(env.skyCoolingMul)
      ? clamp(env.skyCoolingMul, 0.3, 1.5)
      : 1.0;

  let baseClimate = null;
  if (env.baseClimate && typeof env.baseClimate === 'object') {
    const bc = env.baseClimate;
    if (
      Number.isFinite(bc.dayOfYear) &&
      Number.isFinite(bc.peakAmbientC) &&
      Number.isFinite(bc.diurnalRangeC) &&
      Number.isFinite(bc.humidityPct) &&
      Number.isFinite(bc.windSpeedMs)
    ) {
      baseClimate = {
        dayOfYear: Math.round(clamp(bc.dayOfYear, 1, 365)),
        peakAmbientC: clamp(bc.peakAmbientC, -40, 65),
        diurnalRangeC: clamp(bc.diurnalRangeC, 0, 35),
        humidityPct: clamp(bc.humidityPct, 5, 100),
        windSpeedMs: clamp(bc.windSpeedMs, 0.3, 16.0),
      };
    }
  }

  const rawBH = new Float32Array(grid.buildingHeight);
  const rawRoof = new Uint8Array(grid.roofType);
  const rawGround = new Uint8Array(grid.groundType);
  const rawCanopy = new Uint8Array(grid.canopyType);

  const outNx = nx === targetNx && ny === targetNy ? nx : targetNx;
  const outNy = nx === targetNx && ny === targetNy ? ny : targetNy;
  const buildingHeight = _bpResampleGrid(rawBH, nx, ny, outNx, outNy, Float32Array);
  const roofType = _bpResampleGrid(rawRoof, nx, ny, outNx, outNy, Uint8Array);
  const groundType = _bpResampleGrid(rawGround, nx, ny, outNx, outNy, Uint8Array);
  const canopyType = _bpResampleGrid(rawCanopy, nx, ny, outNx, outNy, Uint8Array);

  // Validate optional baseline grid
  let baseline = null;
  if (obj.baselineGrid && typeof obj.baselineGrid === 'object') {
    const bg = obj.baselineGrid;
    const bChecks = [
      validateGridArray(bg.buildingHeight, 'baselineGrid.buildingHeight', 0, 500, false),
      validateGridArray(bg.roofType, 'baselineGrid.roofType', 0, ROOF.GREEN_ROOF, true),
      validateGridArray(bg.groundType, 'baselineGrid.groundType', 0, GROUND.GRASS_PARK, true),
      validateGridArray(bg.canopyType, 'baselineGrid.canopyType', 0, CANOPY.SHADE_SAIL, true),
    ];
    if (bChecks.every((c) => c.ok)) {
      baseline = {
        buildingHeight: _bpResampleGrid(new Float32Array(bg.buildingHeight), nx, ny, outNx, outNy, Float32Array),
        roofType: _bpResampleGrid(new Uint8Array(bg.roofType), nx, ny, outNx, outNy, Uint8Array),
        groundType: _bpResampleGrid(new Uint8Array(bg.groundType), nx, ny, outNx, outNy, Uint8Array),
        canopyType: _bpResampleGrid(new Uint8Array(bg.canopyType), nx, ny, outNx, outNy, Uint8Array),
      };
    }
  }

  // Validate optional Cool-Path A/B markers
  const routeObj = obj.route && typeof obj.route === 'object' ? obj.route : {};
  const startCheck = _bpValidateRouteMarker(routeObj.start, outNx, outNy);
  if (!startCheck.ok) return { ok: false, code: 'INVALID_ROUTE', error: startCheck.error };
  const endCheck = _bpValidateRouteMarker(routeObj.end, outNx, outNy);
  if (!endCheck.ok) return { ok: false, code: 'INVALID_ROUTE', error: endCheck.error };

  const meta = obj.meta && typeof obj.meta === 'object' ? obj.meta : {};
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : 'Imported Blueprint';
  const shortName =
    typeof meta.shortName === 'string' && meta.shortName.trim() ? meta.shortName.trim() : name.slice(0, 22);

  const layout = {
    id: typeof meta.id === 'string' && meta.id.trim() ? meta.id.trim() : 'custom_blueprint',
    name,
    shortName,
    tagline:
      typeof meta.tagline === 'string' && meta.tagline.trim()
        ? meta.tagline.trim()
        : 'Restored AeroThermal Twin city blueprint',
    nx: outNx,
    ny: outNy,
    cellSizeM:
      typeof grid.cellSizeM === 'number' && Number.isFinite(grid.cellSizeM) && grid.cellSizeM > 0
        ? grid.cellSizeM
        : CELL_SIZE_M,
    buildingHeight,
    roofType,
    groundType,
    canopyType,
    latitude: latRes.value,
    dayOfYear: Math.round(doyRes.value),
    solarHour: ((hrRes.value % 24) + 24) % 24,
    climateScenario,
    peakAmbientC: peakRes.value,
    diurnalRangeC: rangeRes.value,
    humidityPct: humRes.value,
    windSpeedMs: windSpdRes.value,
    windDirDeg: ((windDirRes.value % 360) + 360) % 360,
    thermalStorageC,
    skyCoolingMul,
    baseClimate,
    palette: _bpClonePalette(meta.palette),
  };

  return {
    ok: true,
    kind: 'blueprint',
    layout,
    baseline,
    route: {
      enabled: Boolean(routeObj.enabled),
      start: startCheck.value,
      end: endCheck.value,
    },
    stats: _bpComputeGridStats(buildingHeight, roofType, groundType, canopyType),
  };
}

/* ==================== GEOJSON FOOTPRINT IMPORTER & RASTERIZER ==================== */

function _geoParseNumericLengthM(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 0 ? raw : 0;
  }
  if (typeof raw !== 'string') return 0;
  const s = raw.trim().toLowerCase();
  if (!s) return 0;
  const match = s.match(/^(-?\d+(?:\.\d+)?)\s*(m|meters|metres|ft|feet|')?$/);
  if (!match) return 0;
  const val = parseFloat(match[1]);
  if (!Number.isFinite(val) || val <= 0) return 0;
  const unit = match[2] || 'm';
  if (unit === 'ft' || unit === 'feet' || unit === "'") {
    return val * 0.3048;
  }
  return val;
}

function _geoParsePositiveNumber(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 0 ? raw : 0;
  if (typeof raw === 'string') {
    const n = parseFloat(raw.trim());
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return 0;
}

function _geoNormStr(val) {
  return typeof val === 'string' ? val.trim().toLowerCase() : '';
}

function _geoClassifyFeature(props) {
  const p = props && typeof props === 'object' ? props : {};
  const natural = _geoNormStr(p.natural);
  const landuse = _geoNormStr(p.landuse);
  const leisure = _geoNormStr(p.leisure);
  const amenity = _geoNormStr(p.amenity);
  const highway = _geoNormStr(p.highway);
  const place = _geoNormStr(p.place);
  const surface = _geoNormStr(p.surface);
  const material = _geoNormStr(p.material);
  const canopy = _geoNormStr(p.canopy);
  const building = _geoNormStr(p.building);
  const roofMat = _geoNormStr(p['roof:material'] || p.roof_material || p.roof || '');

  // 1. Check explicit building indicators first (height, building:levels, building tag != 'no')
  const explicitHeight =
    _geoParseNumericLengthM(p.height) ||
    _geoParseNumericLengthM(p['building:height']) ||
    _geoParseNumericLengthM(p.height_m);
  const explicitLevels =
    _geoParsePositiveNumber(p['building:levels']) ||
    _geoParsePositiveNumber(p.levels) ||
    _geoParsePositiveNumber(p.floors) ||
    _geoParsePositiveNumber(p.stories);

  const hasBuildingTag = Boolean(building && building !== 'no' && building !== 'false');
  const isNonBuildingNatural =
    natural === 'water' ||
    natural === 'wood' ||
    natural === 'forest' ||
    natural === 'tree_row' ||
    natural === 'scrub' ||
    natural === 'grassland' ||
    Boolean(p.water) ||
    Boolean(p.waterway) ||
    landuse === 'forest' ||
    landuse === 'grass' ||
    landuse === 'meadow' ||
    landuse === 'basin' ||
    landuse === 'reservoir' ||
    leisure === 'park' ||
    leisure === 'garden' ||
    leisure === 'fountain' ||
    leisure === 'plaza' ||
    canopy === 'shade_sail' ||
    canopy === 'oak_tree' ||
    canopy === 'tree';

  if (hasBuildingTag || ((explicitHeight > 0 || explicitLevels > 0) && !isNonBuildingNatural)) {
    let heightM = explicitHeight;
    if (heightM <= 0 && explicitLevels > 0) {
      heightM = explicitLevels * METERS_PER_LEVEL;
    }
    if (heightM <= 0) {
      const defaultsByType = {
        skyscraper: 88,
        tower: 54,
        office: 32,
        commercial: 24,
        hotel: 28,
        apartments: 21,
        residential: 15,
        civic: 18,
        public: 18,
        retail: 10,
        house: 8,
        pavilion: 6,
      };
      heightM = defaultsByType[building] || 14;
    }
    heightM = clamp(heightM, 3, 140);

    const isGreenRoof =
      p.green_roof === true ||
      _geoNormStr(p.green_roof) === 'yes' ||
      _geoNormStr(p.green_roof) === 'true' ||
      /green|grass|veg|living|sedum|garden/.test(roofMat) ||
      /green_roof|living_roof/.test(material);

    return {
      role: 'building',
      priority: 5,
      heightM,
      roofType: isGreenRoof ? ROOF.GREEN_ROOF : ROOF.STANDARD,
    };
  }

  // 2. Water bodies / fountains / evaporative mist plazas
  if (
    natural === 'water' ||
    Boolean(p.water) ||
    Boolean(p.waterway) ||
    landuse === 'basin' ||
    landuse === 'reservoir' ||
    leisure === 'fountain' ||
    amenity === 'fountain' ||
    material === 'water' ||
    material === 'water_plaza' ||
    material === 'mist' ||
    material === 'evaporative'
  ) {
    return {
      role: 'water',
      priority: 2,
      groundType: GROUND.WATER_PLAZA,
    };
  }

  // 3. Wood / Tree Groves / Urban Forest
  if (
    natural === 'wood' ||
    natural === 'forest' ||
    natural === 'tree_row' ||
    natural === 'scrub' ||
    natural === 'trees' ||
    landuse === 'forest' ||
    landuse === 'orchard' ||
    canopy === 'oak' ||
    canopy === 'oak_tree' ||
    canopy === 'tree' ||
    material === 'wood' ||
    material === 'tree' ||
    material === 'oak' ||
    material === 'forest'
  ) {
    return {
      role: 'wood',
      priority: 3,
      groundType: GROUND.GRASS_PARK,
      canopyType: CANOPY.OAK_TREE,
    };
  }

  // 4. Tensile Shade Sails / Pergola Shelters
  if (
    canopy === 'shade_sail' ||
    canopy === 'sail' ||
    canopy === 'pergola' ||
    amenity === 'shelter' ||
    material === 'shade_sail' ||
    material === 'tensile'
  ) {
    return {
      role: 'shade_sail',
      priority: 4,
      canopyType: CANOPY.SHADE_SAIL,
    };
  }

  // 5. Cool Limestone / Travertine / Pedestrian Plazas
  if (
    material === 'limestone' ||
    material === 'cool_limestone' ||
    material === 'travertine' ||
    material === 'marble' ||
    material === 'stone' ||
    surface === 'limestone' ||
    surface === 'paving_stones' ||
    surface === 'stone' ||
    surface === 'granite' ||
    highway === 'pedestrian' ||
    place === 'square' ||
    leisure === 'plaza'
  ) {
    return {
      role: 'ground',
      priority: 1,
      groundType: GROUND.COOL_LIMESTONE,
    };
  }

  // 6. Park Turf / Grass / Gardens
  if (
    landuse === 'grass' ||
    landuse === 'meadow' ||
    landuse === 'recreation_ground' ||
    landuse === 'village_green' ||
    leisure === 'park' ||
    leisure === 'garden' ||
    leisure === 'pitch' ||
    natural === 'grassland' ||
    material === 'grass' ||
    material === 'park' ||
    material === 'turf'
  ) {
    return {
      role: 'ground',
      priority: 1,
      groundType: GROUND.GRASS_PARK,
    };
  }

  // 7. Urban Concrete / Asphalt
  if (material === 'concrete' || surface === 'concrete' || surface === 'paved') {
    return { role: 'ground', priority: 1, groundType: GROUND.CONCRETE };
  }
  if (material === 'asphalt' || surface === 'asphalt') {
    return { role: 'ground', priority: 1, groundType: GROUND.ASPHALT };
  }

  // Fallback: untagged polygon with no landuse/natural tags treated as a low-rise 12m building footprint
  return {
    role: 'building',
    priority: 5,
    heightM: 12,
    roofType: ROOF.STANDARD,
  };
}

function _geoExtractPolygons(geometry) {
  if (!geometry || typeof geometry !== 'object') return null;
  const validateRing = (ring) => {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    const pts = [];
    for (let i = 0; i < ring.length; i++) {
      const pos = ring[i];
      if (!Array.isArray(pos) || pos.length < 2) return null;
      const x = pos[0];
      const y = pos[1];
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
        return null;
      }
      pts.push([x, y]);
    }
    return pts;
  };

  if (geometry.type === 'Polygon') {
    if (!Array.isArray(geometry.coordinates) || geometry.coordinates.length === 0) return null;
    const rings = [];
    for (const r of geometry.coordinates) {
      const vr = validateRing(r);
      if (!vr) return null;
      rings.push(vr);
    }
    return [rings];
  }

  if (geometry.type === 'MultiPolygon') {
    if (!Array.isArray(geometry.coordinates) || geometry.coordinates.length === 0) return null;
    const polys = [];
    for (const poly of geometry.coordinates) {
      if (!Array.isArray(poly) || poly.length === 0) return null;
      const rings = [];
      for (const r of poly) {
        const vr = validateRing(r);
        if (!vr) return null;
        rings.push(vr);
      }
      polys.push(rings);
    }
    return polys;
  }

  return null;
}

function _geoPointInRing(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function _geoPointInPolygon(px, py, rings) {
  if (!_geoPointInRing(px, py, rings[0])) return false;
  for (let h = 1; h < rings.length; h++) {
    if (_geoPointInRing(px, py, rings[h])) return false;
  }
  return true;
}

function _geoDefaultClimateForLat(latDeg, meta = {}) {
  const absLat = Math.abs(latDeg);
  let peakAmbientC = 34.5;
  let diurnalRangeC = 10.2;
  let humidityPct = 44;
  let windSpeedMs = 4.6;
  let windDirDeg = 245;

  if (absLat < 16) {
    // Equatorial tropical (e.g. Singapore)
    peakAmbientC = 33.4;
    diurnalRangeC = 6.8;
    humidityPct = 74;
    windSpeedMs = 4.2;
    windDirDeg = 195;
  } else if (absLat < 36) {
    // Subtropical / arid warm summer
    peakAmbientC = 36.8;
    diurnalRangeC = 11.4;
    humidityPct = 32;
    windSpeedMs = 4.8;
    windDirDeg = 265;
  } else if (absLat < 46) {
    // Mediterranean / mid-latitude summer (e.g. Barcelona)
    peakAmbientC = 33.8;
    diurnalRangeC = 9.8;
    humidityPct = 46;
    windSpeedMs = 4.5;
    windDirDeg = 215;
  } else {
    // Cool temperate summer
    peakAmbientC = 29.5;
    diurnalRangeC = 9.0;
    humidityPct = 56;
    windSpeedMs = 5.4;
    windDirDeg = 255;
  }

  return {
    dayOfYear: Number.isFinite(meta.dayOfYear) ? Math.round(clamp(meta.dayOfYear, 1, 365)) : 172,
    solarHour: Number.isFinite(meta.solarHour) ? ((meta.solarHour % 24) + 24) % 24 : 14.5,
    peakAmbientC: Number.isFinite(meta.peakAmbientC) ? meta.peakAmbientC : peakAmbientC,
    diurnalRangeC: Number.isFinite(meta.diurnalRangeC) ? meta.diurnalRangeC : diurnalRangeC,
    humidityPct: Number.isFinite(meta.humidityPct) ? clamp(meta.humidityPct, 5, 100) : humidityPct,
    windSpeedMs: Number.isFinite(meta.windSpeedMs) ? clamp(meta.windSpeedMs, 0.3, 16) : windSpeedMs,
    windDirDeg: Number.isFinite(meta.windDirDeg) ? ((meta.windDirDeg % 360) + 360) % 360 : windDirDeg,
  };
}

/**
 * Import and rasterize a standard GeoJSON FeatureCollection (or single Feature) of Polygon /
 * MultiPolygon building footprints and urban landuse/natural features onto the LBM grid.
 *
 * Automatically projects WGS84 lon/lat OR local meter coordinates, sets preset latitude from
 * GeoJSON centroid, extracts `height` / `building:levels * 3.5m`, and respects interior holes.
 * Never throws: returns `{ ok: true, kind: 'geojson', layout, stats, geoMeta, warnings }`
 * or `{ ok: false, code, error }`.
 */
export function importGeoJSON(input, options = {}) {
  const {
    nx = GRID_NX,
    ny = GRID_NY,
    margin = 2,
    coordSystem = 'auto', // 'auto' | 'lonlat' | 'meters'
    defaultLatitude = 37.5,
    defaultGround = GROUND.ASPHALT,
    name: overrideName = null,
    palette: overridePalette = null,
  } = options;

  let obj = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) {
      return { ok: false, code: 'EMPTY_INPUT', error: 'GeoJSON input is empty.' };
    }
    try {
      obj = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, code: 'INVALID_JSON', error: `Malformed GeoJSON: ${err.message}` };
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, code: 'INVALID_GEOJSON', error: 'GeoJSON root must be an object.' };
  }

  let rawFeatures;
  if (obj.type === 'FeatureCollection') {
    if (!Array.isArray(obj.features)) {
      return { ok: false, code: 'MISSING_FEATURES', error: 'GeoJSON FeatureCollection is missing a "features" array.' };
    }
    rawFeatures = obj.features;
  } else if (obj.type === 'Feature') {
    rawFeatures = [obj];
  } else {
    return {
      ok: false,
      code: 'UNSUPPORTED_GEOJSON_TYPE',
      error: `Expected GeoJSON "FeatureCollection" or "Feature", got "${String(obj.type ?? 'missing')}".`,
    };
  }

  if (rawFeatures.length === 0) {
    return { ok: false, code: 'EMPTY_FEATURES', error: 'GeoJSON contains zero features.' };
  }

  const parsedFeatures = [];
  const warnings = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let invalidGeomCount = 0;

  for (let fi = 0; fi < rawFeatures.length; fi++) {
    const feat = rawFeatures[fi];
    if (!feat || typeof feat !== 'object' || feat.type !== 'Feature' || !feat.geometry) {
      invalidGeomCount++;
      continue;
    }
    const gType = feat.geometry.type;
    if (gType !== 'Polygon' && gType !== 'MultiPolygon') {
      warnings.push(`Skipped unsupported geometry type "${String(gType)}" on feature #${fi}.`);
      continue;
    }
    const polys = _geoExtractPolygons(feat.geometry);
    if (!polys) {
      return {
        ok: false,
        code: 'MALFORMED_COORDINATES',
        error: `Feature #${fi} has invalid ${gType} coordinate rings.`,
      };
    }

    for (const rings of polys) {
      for (const ring of rings) {
        for (const pt of ring) {
          if (pt[0] < minX) minX = pt[0];
          if (pt[0] > maxX) maxX = pt[0];
          if (pt[1] < minY) minY = pt[1];
          if (pt[1] > maxY) maxY = pt[1];
        }
      }
    }

    const spec = _geoClassifyFeature(feat.properties);
    parsedFeatures.push({ polys, spec });
  }

  if (parsedFeatures.length === 0) {
    return {
      ok: false,
      code: 'NO_POLYGON_FEATURES',
      error:
        invalidGeomCount > 0
          ? 'GeoJSON features are malformed or contain no Polygon/MultiPolygon geometries.'
          : 'GeoJSON contains no Polygon or MultiPolygon footprints to rasterize.',
    };
  }

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX <= 1e-9 && spanY <= 1e-9) {
    return { ok: false, code: 'DEGENERATE_EXTENT', error: 'GeoJSON footprints have zero spatial extent.' };
  }

  const meta =
    (obj.metadata && typeof obj.metadata === 'object' ? obj.metadata : null) ||
    (obj.properties && typeof obj.properties === 'object' ? obj.properties : {});

  // Detect WGS84 lon/lat vs local Cartesian meters
  let isLonLat;
  const explicitCs = _geoNormStr(coordSystem !== 'auto' ? coordSystem : meta.coordSystem || '');
  if (explicitCs === 'lonlat' || explicitCs === 'wgs84' || explicitCs === 'degrees') {
    isLonLat = true;
  } else if (explicitCs === 'meters' || explicitCs === 'local' || explicitCs === 'cartesian') {
    isLonLat = false;
  } else {
    const withinLonLatBounds = Math.abs(minX) <= 180 && Math.abs(maxX) <= 180 && Math.abs(minY) <= 90 && Math.abs(maxY) <= 90;
    isLonLat = withinLonLatBounds && spanX <= 2.0 && spanY <= 2.0;
  }

  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const latitude = isLonLat
    ? Number(clamp(centerY, -66.0, 66.0).toFixed(4))
    : Number(clamp(Number.isFinite(meta.latitude) ? meta.latitude : defaultLatitude, -66.0, 66.0).toFixed(4));

  const metersPerDegLat = 110540.0;
  const metersPerDegLon = 111320.0 * Math.max(0.15, Math.cos((latitude * Math.PI) / 180));

  const projectPoint = (pt) => {
    if (isLonLat) {
      return [
        (pt[0] - centerX) * metersPerDegLon,
        -(pt[1] - centerY) * metersPerDegLat, // North (+lat) maps to top (-y)
      ];
    }
    return [
      pt[0] - centerX,
      -(pt[1] - centerY), // Cartesian +Y (North) maps to top (-y)
    ];
  };

  // Project all polygons into local metric plane and compute metric bounds
  let minMx = Infinity;
  let maxMx = -Infinity;
  let minMy = Infinity;
  let maxMy = -Infinity;

  const projectedFeatures = parsedFeatures.map(({ polys, spec }) => {
    const projPolys = polys.map((rings) =>
      rings.map((ring) =>
        ring.map((pt) => {
          const mp = projectPoint(pt);
          if (mp[0] < minMx) minMx = mp[0];
          if (mp[0] > maxMx) maxMx = mp[0];
          if (mp[1] < minMy) minMy = mp[1];
          if (mp[1] > maxMy) maxMy = mp[1];
          return mp;
        })
      )
    );
    return { projPolys, spec };
  });

  const safeMargin = clamp(Math.floor(margin), 1, Math.min(6, Math.floor(Math.min(nx, ny) / 4)));
  const availW = Math.max(4, nx - safeMargin * 2);
  const availH = Math.max(4, ny - safeMargin * 2);
  const spanMx = Math.max(maxMx - minMx, 1e-3);
  const spanMy = Math.max(maxMy - minMy, 1e-3);

  // Uniform aspect-ratio preserving scale so architectural blocks never stretch
  const scale = Math.min(availW / spanMx, availH / spanMy);
  const offsetX = safeMargin + (availW - spanMx * scale) * 0.5 - minMx * scale;
  const offsetY = safeMargin + (availH - spanMy * scale) * 0.5 - minMy * scale;

  const n = nx * ny;
  const buildingHeight = new Float32Array(n);
  const roofType = new Uint8Array(n);
  const groundType = new Uint8Array(n);
  groundType.fill(defaultGround);
  const canopyType = new Uint8Array(n);

  // Sort features by layer priority: ground -> water -> wood -> shade_sail -> building
  projectedFeatures.sort((a, b) => a.spec.priority - b.spec.priority);

  let buildingFeatureCount = 0;
  let naturalFeatureCount = 0;

  for (const { projPolys, spec } of projectedFeatures) {
    if (spec.role === 'building') buildingFeatureCount++;
    else naturalFeatureCount++;

    const cellMin = spec.role === 'building' ? safeMargin : 1;
    const cellMaxX = spec.role === 'building' ? nx - 1 - safeMargin : nx - 2;
    const cellMaxY = spec.role === 'building' ? ny - 1 - safeMargin : ny - 2;

    for (const rings of projPolys) {
      let gxMin = Infinity;
      let gxMax = -Infinity;
      let gyMin = Infinity;
      let gyMax = -Infinity;

      const gridRings = rings.map((ring) =>
        ring.map((mp) => {
          const gx = mp[0] * scale + offsetX;
          const gy = mp[1] * scale + offsetY;
          if (gx < gxMin) gxMin = gx;
          if (gx > gxMax) gxMax = gx;
          if (gy < gyMin) gyMin = gy;
          if (gy > gyMax) gyMax = gy;
          return [gx, gy];
        })
      );

      const x0 = clamp(Math.floor(gxMin), cellMin, cellMaxX);
      const x1 = clamp(Math.ceil(gxMax), cellMin, cellMaxX);
      const y0 = clamp(Math.floor(gyMin), cellMin, cellMaxY);
      const y1 = clamp(Math.ceil(gyMax), cellMin, cellMaxY);

      const paintCell = (idx) => {
        if (spec.role === 'building') {
          if (spec.heightM >= buildingHeight[idx]) {
            buildingHeight[idx] = spec.heightM;
            roofType[idx] = spec.roofType;
          }
          canopyType[idx] = CANOPY.NONE;
        } else if (spec.role === 'water') {
          groundType[idx] = GROUND.WATER_PLAZA;
          canopyType[idx] = CANOPY.NONE;
        } else if (spec.role === 'wood') {
          if (buildingHeight[idx] <= 0) {
            canopyType[idx] = CANOPY.OAK_TREE;
            if (groundType[idx] === GROUND.ASPHALT || groundType[idx] === GROUND.CONCRETE) {
              groundType[idx] = GROUND.GRASS_PARK;
            }
          }
        } else if (spec.role === 'shade_sail') {
          if (buildingHeight[idx] <= 0) {
            canopyType[idx] = CANOPY.SHADE_SAIL;
          }
        } else if (spec.role === 'ground') {
          groundType[idx] = spec.groundType;
        }
      };

      let hits = 0;
      for (let y = y0; y <= y1; y++) {
        const py = y + 0.5;
        const row = y * nx;
        for (let x = x0; x <= x1; x++) {
          if (_geoPointInPolygon(x + 0.5, py, gridRings)) {
            paintCell(row + x);
            hits++;
          }
        }
      }

      // Preserve tiny narrow footprints whose centroid falls cleanly inside their exterior ring
      if (hits === 0 && gxMax > gxMin && gyMax > gyMin) {
        const cx = clamp(Math.floor((gxMin + gxMax) * 0.5), cellMin, cellMaxX);
        const cy = clamp(Math.floor((gyMin + gyMax) * 0.5), cellMin, cellMaxY);
        if (_geoPointInPolygon((gxMin + gxMax) * 0.5, (gyMin + gyMax) * 0.5, gridRings)) {
          paintCell(cy * nx + cx);
        }
      }
    }
  }

  const climate = _geoDefaultClimateForLat(latitude, meta);
  const resolvedName =
    overrideName ||
    (typeof meta.name === 'string' && meta.name.trim()) ||
    (typeof obj.name === 'string' && obj.name.trim()) ||
    'Imported GeoJSON District';
  const resolvedShort =
    (typeof meta.shortName === 'string' && meta.shortName.trim()) ||
    resolvedName.slice(0, 22);

  const layout = {
    id: (typeof meta.id === 'string' && meta.id.trim()) || 'geojson_import',
    name: resolvedName,
    shortName: resolvedShort,
    tagline:
      (typeof meta.tagline === 'string' && meta.tagline.trim()) ||
      `Rasterized GeoJSON district (${buildingFeatureCount} buildings · ${Math.abs(latitude).toFixed(2)}°${latitude >= 0 ? 'N' : 'S'})`,
    nx,
    ny,
    cellSizeM: CELL_SIZE_M,
    buildingHeight,
    roofType,
    groundType,
    canopyType,
    latitude,
    dayOfYear: climate.dayOfYear,
    solarHour: climate.solarHour,
    climateScenario: 'summer',
    peakAmbientC: climate.peakAmbientC,
    diurnalRangeC: climate.diurnalRangeC,
    humidityPct: climate.humidityPct,
    windSpeedMs: climate.windSpeedMs,
    windDirDeg: climate.windDirDeg,
    thermalStorageC: 0.0,
    skyCoolingMul: 1.0,
    palette: _bpClonePalette(overridePalette || meta.palette),
  };

  const stats = _bpComputeGridStats(buildingHeight, roofType, groundType, canopyType);

  return {
    ok: true,
    kind: 'geojson',
    layout,
    stats,
    warnings,
    geoMeta: {
      coordSystem: isLonLat ? 'wgs84' : 'meters',
      centroidLon: isLonLat ? Number(centerX.toFixed(6)) : null,
      centroidLat: isLonLat ? Number(centerY.toFixed(6)) : null,
      latitude,
      extentMeters: {
        width: Number(spanMx.toFixed(1)),
        height: Number(spanMy.toFixed(1)),
      },
      metersPerCell: Number((1 / scale).toFixed(2)),
      featureCount: parsedFeatures.length,
      buildingFeatureCount,
      naturalFeatureCount,
    },
  };
}

/* ==================== GEOJSON EXPORTER ==================== */

function _geoMergeRects(nx, ny, keyAt) {
  const visited = new Uint8Array(nx * ny);
  const rects = [];

  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const idx = y * nx + x;
      if (visited[idx]) continue;
      const key = keyAt(idx);
      if (key === null) continue;

      let x1 = x;
      while (x1 + 1 < nx && !visited[y * nx + x1 + 1] && keyAt(y * nx + x1 + 1) === key) {
        x1++;
      }

      let y1 = y;
      outer: while (y1 + 1 < ny) {
        const nextRow = (y1 + 1) * nx;
        for (let cx = x; cx <= x1; cx++) {
          if (visited[nextRow + cx] || keyAt(nextRow + cx) !== key) {
            break outer;
          }
        }
        y1++;
      }

      for (let cy = y; cy <= y1; cy++) {
        const row = cy * nx;
        for (let cx = x; cx <= x1; cx++) {
          visited[row + cx] = 1;
        }
      }

      rects.push({ x0: x, y0: y, x1: x1 + 1, y1: y1 + 1, key });
    }
  }

  return rects;
}

/**
 * Serialize current solver geometry & urban interventions into a standard RFC 7946 GeoJSON
 * FeatureCollection object with WGS84 lon/lat polygons anchored at the city's latitude.
 */
export function serializeGeoJSON(solver, options = {}) {
  const {
    name = 'AeroThermal Twin Export',
    originLon = 0.0,
    originLat = solver.latitude,
  } = options;

  const nx = solver.nx;
  const ny = solver.ny;
  const cellM = solver.cellSizeM || CELL_SIZE_M;
  const metersPerDegLat = 110540.0;
  const metersPerDegLon = 111320.0 * Math.max(0.15, Math.cos((originLat * Math.PI) / 180));

  const halfW = nx * 0.5;
  const halfH = ny * 0.5;
  const toLonLat = (gx, gy) => {
    const mx = (gx - halfW) * cellM;
    const my = -(gy - halfH) * cellM; // top (y=0) is North (+lat)
    return [
      Number((originLon + mx / metersPerDegLon).toFixed(6)),
      Number((originLat + my / metersPerDegLat).toFixed(6)),
    ];
  };

  const rectToPoly = (r) => {
    // Counter-clockwise exterior ring in lon/lat (SW -> SE -> NE -> NW -> SW)
    const sw = toLonLat(r.x0, r.y1);
    const se = toLonLat(r.x1, r.y1);
    const ne = toLonLat(r.x1, r.y0);
    const nw = toLonLat(r.x0, r.y0);
    return {
      type: 'Polygon',
      coordinates: [[sw, se, ne, nw, sw]],
    };
  };

  const features = [];

  // 1. Non-asphalt ground zones (cool limestone, grass park, water plaza, concrete)
  const groundRects = _geoMergeRects(nx, ny, (idx) => {
    if (solver.buildingHeight[idx] > 0) return null;
    const g = solver.groundType[idx];
    if (g === GROUND.ASPHALT) return null;
    return g;
  });

  for (const r of groundRects) {
    let props;
    if (r.key === GROUND.WATER_PLAZA) {
      props = { natural: 'water', material: 'water_plaza' };
    } else if (r.key === GROUND.COOL_LIMESTONE) {
      props = { material: 'cool_limestone', highway: 'pedestrian' };
    } else if (r.key === GROUND.GRASS_PARK) {
      props = { landuse: 'grass', leisure: 'park' };
    } else {
      props = { material: 'concrete' };
    }
    features.push({ type: 'Feature', properties: props, geometry: rectToPoly(r) });
  }

  // 2. Canopy interventions (Oak Trees & Shade Sails)
  const canopyRects = _geoMergeRects(nx, ny, (idx) => {
    if (solver.buildingHeight[idx] > 0) return null;
    const c = solver.canopyType[idx];
    return c === CANOPY.NONE ? null : c;
  });
  for (const r of canopyRects) {
    const props =
      r.key === CANOPY.OAK_TREE
        ? { natural: 'wood', canopy: 'oak_tree' }
        : { canopy: 'shade_sail', amenity: 'shelter' };
    features.push({ type: 'Feature', properties: props, geometry: rectToPoly(r) });
  }

  // 3. Building footprints grouped by rounded height & roof type
  const bldRects = _geoMergeRects(nx, ny, (idx) => {
    const h = solver.buildingHeight[idx];
    if (h <= 0) return null;
    return `${Math.round(h * 10)}_${solver.roofType[idx]}`;
  });
  for (const r of bldRects) {
    const [hTenthsStr, roofStr] = r.key.split('_');
    const heightM = Number(hTenthsStr) / 10;
    const isGreen = Number(roofStr) === ROOF.GREEN_ROOF;
    features.push({
      type: 'Feature',
      properties: {
        building: 'yes',
        height: heightM,
        'building:levels': Math.max(1, Math.round(heightM / METERS_PER_LEVEL)),
        'roof:material': isGreen ? 'green_roof' : 'bitumen',
      },
      geometry: rectToPoly(r),
    });
  }

  return {
    type: 'FeatureCollection',
    name,
    metadata: {
      name,
      latitude: solver.latitude,
      dayOfYear: solver.dayOfYear,
      solarHour: solver.solarHour,
      peakAmbientC: solver.peakAmbientC,
      diurnalRangeC: solver.diurnalRangeC,
      humidityPct: solver.humidityPct,
      windSpeedMs: solver.windSpeedMs,
      windDirDeg: solver.windDirDeg,
    },
    features,
  };
}

/**
 * Export current city buildings & urban interventions as a standard GeoJSON string.
 */
export function exportGeoJSON(solver, options = {}) {
  const fc = serializeGeoJSON(solver, options);
  return JSON.stringify(fc, null, options.pretty ? 2 : 0);
}

/**
 * Auto-detect and import either a Native Studio Blueprint JSON or a standard GeoJSON file.
 */
export function importCityFile(rawText, options = {}) {
  let obj = rawText;
  if (typeof rawText === 'string') {
    const trimmed = rawText.trim();
    if (!trimmed) {
      return { ok: false, code: 'EMPTY_INPUT', error: 'File is empty.' };
    }
    try {
      obj = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, code: 'INVALID_JSON', error: `Malformed JSON syntax: ${err.message}` };
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, code: 'INVALID_PAYLOAD', error: 'File must contain a JSON object.' };
  }
  if (obj.format === BLUEPRINT_FORMAT) {
    return importBlueprintJSON(obj, options);
  }
  if (obj.type === 'FeatureCollection' || obj.type === 'Feature') {
    return importGeoJSON(obj, options);
  }
  return {
    ok: false,
    code: 'UNRECOGNIZED_FORMAT',
    error: 'Unrecognized JSON file. Expected an AeroThermal Twin Blueprint (.json) or GeoJSON FeatureCollection (.geojson).',
  };
}

/* ==================== BUILT-IN SAMPLE GEOJSON DISTRICTS (100% OFFLINE) ==================== */

function _geoMakeLonLatConverter(centerLon, centerLat) {
  const mLat = 110540.0;
  const mLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);
  return (mx, myNorth) => [
    Number((centerLon + mx / mLon).toFixed(6)),
    Number((centerLat + myNorth / mLat).toFixed(6)),
  ];
}

function _geoRectRing(toLL, x0, y0, x1, y1) {
  const sw = toLL(x0, y0);
  const se = toLL(x1, y0);
  const ne = toLL(x1, y1);
  const nw = toLL(x0, y1);
  return [sw, se, ne, nw, sw];
}

function _geoChamferRing(toLL, x0, y0, x1, y1, ch) {
  const pts = [
    toLL(x0 + ch, y0),
    toLL(x1 - ch, y0),
    toLL(x1, y0 + ch),
    toLL(x1, y1 - ch),
    toLL(x1 - ch, y1),
    toLL(x0 + ch, y1),
    toLL(x0, y1 - ch),
    toLL(x0, y0 + ch),
  ];
  pts.push(pts[0]);
  return pts;
}

/**
 * Sample District 1: Barcelona Eixample Superblock (Superilla)
 * Iconic Cerdà octagonal chamfered courtyard blocks (Polygons with interior courtyard holes),
 * sunlit 45° chamfered intersections, pedestrianized Cool Limestone Superilla plaza,
 * plane/oak tree groves, and central cooling basin at 41.3917°N, 2.1649°E.
 */
function buildBarcelonaEixampleGeoJSON() {
  const toLL = _geoMakeLonLatConverter(2.1649, 41.3917);
  const features = [];

  // Pedestrianized central Superilla cross-avenues & chamfered central plaza
  features.push({
    type: 'Feature',
    properties: { name: 'Superilla E-W Rambla', highway: 'pedestrian', material: 'cool_limestone' },
    geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, -124, -15, 124, 15)] },
  });
  features.push({
    type: 'Feature',
    properties: { name: 'Superilla N-S Rambla', highway: 'pedestrian', material: 'cool_limestone' },
    geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, -15, -96, 15, 96)] },
  });
  features.push({
    type: 'Feature',
    properties: { name: 'Central Octagonal Plaza', leisure: 'plaza', material: 'cool_limestone' },
    geometry: { type: 'Polygon', coordinates: [_geoChamferRing(toLL, -32, -32, 32, 32, 14)] },
  });

  // Central evaporative fountain basin inside the Superilla intersection
  features.push({
    type: 'Feature',
    properties: { name: 'Superilla Mist Basin', natural: 'water', amenity: 'fountain' },
    geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, -9, -9, 9, 9)] },
  });

  // 4 Iconic Cerdà Chamfered Octagonal Courtyard Blocks (each with interior courtyard hole!)
  const blocks = [
    { name: 'Illa NW', x0: -116, y0: 18, x1: -18, y1: 94, levels: 6, greenRoof: false },
    { name: 'Illa NE', x0: 18, y0: 18, x1: 116, y1: 94, levels: 7, greenRoof: true },
    { name: 'Illa SW', x0: -116, y0: -94, x1: -18, y1: -18, levels: 6, greenRoof: true },
    { name: 'Illa SE', x0: 18, y0: -94, x1: 116, y1: -18, levels: 6, greenRoof: false },
  ];

  for (const b of blocks) {
    const wall = 19;
    const outer = _geoChamferRing(toLL, b.x0, b.y0, b.x1, b.y1, 15);
    // Interior courtyard hole (clockwise)
    const hole = _geoRectRing(toLL, b.x0 + wall, b.y0 + wall, b.x1 - wall, b.y1 - wall).reverse();

    // Lush interior courtyard park & tree garden inside the hole
    features.push({
      type: 'Feature',
      properties: { name: `${b.name} Interior Garden`, leisure: 'park', landuse: 'grass' },
      geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, b.x0 + wall - 1, b.y0 + wall - 1, b.x1 - wall + 1, b.y1 - wall + 1)] },
    });
    features.push({
      type: 'Feature',
      properties: { name: `${b.name} Courtyard Grove`, natural: 'wood' },
      geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, b.x0 + wall + 7, b.y0 + wall + 7, b.x1 - wall - 7, b.y1 - wall - 7)] },
    });

    // Octagonal perimeter apartment block (using building:levels for 3.5m/level fallback)
    features.push({
      type: 'Feature',
      properties: {
        name: b.name,
        building: 'apartments',
        'building:levels': b.levels,
        'roof:material': b.greenRoof ? 'green_roof' : 'terracotta',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [outer, hole],
      },
    });
  }

  // Shaded plane-tree pockets lining the 4 chamfered corners of the Superilla plaza
  const treePockets = [
    [-26, 15, -16, 25],
    [16, 15, 26, 25],
    [-26, -25, -16, -15],
    [16, -25, 26, -15],
    [-76, -11, -56, -4],
    [56, 4, 76, 11],
  ];
  for (let i = 0; i < treePockets.length; i++) {
    const [tx0, ty0, tx1, ty1] = treePockets[i];
    features.push({
      type: 'Feature',
      properties: { name: `Platanus Pocket ${i + 1}`, natural: 'wood' },
      geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, tx0, ty0, tx1, ty1)] },
    });
  }

  return {
    type: 'FeatureCollection',
    name: 'Barcelona Eixample Superblock',
    metadata: {
      id: 'barcelona_eixample',
      name: 'Barcelona Eixample Superblock',
      shortName: 'Barcelona Eixample',
      tagline: 'Cerdà chamfered courtyard blocks & pedestrianized Superilla (41.39°N)',
      dayOfYear: 185,
      solarHour: 14.5,
      peakAmbientC: 34.2,
      diurnalRangeC: 9.6,
      humidityPct: 48,
      windSpeedMs: 4.6,
      windDirDeg: 215,
      palette: BARCELONA_PALETTE,
    },
    features,
  };
}

/**
 * Sample District 2: Singapore Marina Pocket District
 * Equatorial tropical high-rise skyline (1.2834°N, 103.8607°E) with green sky-terrace podiums,
 * Marina waterfront cooling channel, tropical supertree park grove, travertine promenade & shade sails.
 */
function buildSingaporeMarinaGeoJSON() {
  const toLL = _geoMakeLonLatConverter(103.8607, 1.2834);
  const features = [];

  // Waterfront travertine promenade & plaza base
  features.push({
    type: 'Feature',
    properties: { name: 'Marina Bay Promenade', material: 'cool_limestone', highway: 'pedestrian' },
    geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, -120, -94, 120, 94)] },
  });

  // Diagonal tropical waterfront bay channel carrying sea breeze SW -> NE
  const canal = [
    toLL(-126, -86),
    toLL(-92, -96),
    toLL(126, 26),
    toLL(126, 62),
    toLL(-126, -54),
    toLL(-126, -86),
  ];
  features.push({
    type: 'Feature',
    properties: { name: 'Marina Waterfront Channel', natural: 'water' },
    geometry: { type: 'Polygon', coordinates: [canal] },
  });

  // Bay-side tropical park & supertree grove (SE quadrant)
  features.push({
    type: 'Feature',
    properties: { name: 'Bay Pocket Gardens', leisure: 'park', landuse: 'grass' },
    geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, 24, -86, 112, -26)] },
  });
  features.push({
    type: 'Feature',
    properties: { name: 'Supertree Canopy Grove', natural: 'wood' },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [
        [_geoRectRing(toLL, 32, -78, 56, -56)],
        [_geoRectRing(toLL, 68, -74, 96, -50)],
        [_geoRectRing(toLL, 42, -46, 66, -30)],
      ],
    },
  });

  // Tensile waterfront shade sails along the quay
  features.push({
    type: 'Feature',
    properties: { name: 'Quay Shade Sails', canopy: 'shade_sail', amenity: 'shelter' },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [
        [_geoRectRing(toLL, -36, -34, -18, -22)],
        [_geoRectRing(toLL, 4, -14, 24, -2)],
      ],
    },
  });

  // Stepped Sky-Garden Podiums & Supertall Towers (NW waterfront skyline + SE civic pavilion)
  const towers = [
    // NW Twin Waterfront Towers on Living Green Podiums
    { name: 'Marina Tower North Podium', rect: [-112, 34, -68, 84], height: 22, greenRoof: true },
    { name: 'Marina Tower North Spire', rect: [-102, 46, -78, 72], height: 84, greenRoof: false },
    { name: 'Marina Tower Central Podium', rect: [-52, 26, -4, 84], height: 26, greenRoof: true },
    { name: 'Marina Tower Central Spire', rect: [-40, 40, -16, 70], height: 96, greenRoof: false },
    // North-East terraced hotel block
    { name: 'Bayfront Eco-Hotel', rect: [14, 48, 66, 88], height: 48, greenRoof: true },
    { name: 'Bayfront Tower East', rect: [80, 62, 114, 90], height: 64, greenRoof: false },
    // West commercial blocks framing a breezy sea-breeze Venturi corridor
    { name: 'Raffles West Block', rect: [-114, -24, -76, 18], height: 52, greenRoof: false },
    { name: 'Quay Civic Pavilion', rect: [-60, -14, -36, 10], height: 18, greenRoof: true },
    // South-West mid-rise residential complex
    { name: 'South Pier Residences', rect: [-52, -88, 6, -52], levels: 11, greenRoof: true },
  ];

  for (const t of towers) {
    const [x0, y0, x1, y1] = t.rect;
    const props = {
      name: t.name,
      building: 'commercial',
      'roof:material': t.greenRoof ? 'green_roof' : 'glass',
    };
    if (t.height !== undefined) props.height = t.height;
    if (t.levels !== undefined) props['building:levels'] = t.levels;
    features.push({
      type: 'Feature',
      properties: props,
      geometry: { type: 'Polygon', coordinates: [_geoRectRing(toLL, x0, y0, x1, y1)] },
    });
  }

  return {
    type: 'FeatureCollection',
    name: 'Singapore Marina Pocket District',
    metadata: {
      id: 'singapore_marina',
      name: 'Singapore Marina Pocket District',
      shortName: 'Singapore Marina',
      tagline: 'Equatorial sky-garden towers, waterfront canal & tropical supertree grove (1.28°N)',
      dayOfYear: 172,
      solarHour: 13.5,
      peakAmbientC: 33.4,
      diurnalRangeC: 6.8,
      humidityPct: 74,
      windSpeedMs: 4.5,
      windDirDeg: 205,
      palette: SINGAPORE_PALETTE,
    },
    features,
  };
}

const SAMPLE_GEOJSON_BUILDERS = {
  barcelona_eixample: {
    id: 'barcelona_eixample',
    name: 'Barcelona Eixample Superblock',
    shortName: 'Barcelona Eixample',
    region: '41.39°N · Mediterranean',
    summary: '4 Cerdà chamfered courtyard blocks (with holes), Superilla limestone plaza & fountain',
    accent: '#f59e0b',
    build: buildBarcelonaEixampleGeoJSON,
  },
  singapore_marina: {
    id: 'singapore_marina',
    name: 'Singapore Marina Pocket District',
    shortName: 'Singapore Marina',
    region: '1.28°N · Equatorial',
    summary: 'Green-podium skyline towers, diagonal bay canal, supertree grove & quay shade sails',
    accent: '#10b981',
    build: buildSingaporeMarinaGeoJSON,
  },
};

export function listSampleGeoJSONDistricts() {
  return Object.values(SAMPLE_GEOJSON_BUILDERS).map(({ id, name, shortName, region, summary, accent }) => ({
    id,
    name,
    shortName,
    region,
    summary,
    accent,
  }));
}

export function getSampleGeoJSON(id) {
  const entry = SAMPLE_GEOJSON_BUILDERS[id];
  return entry ? entry.build() : null;
}
