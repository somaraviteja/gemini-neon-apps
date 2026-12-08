/**
 * 4 Iconic Urban Microclimate Archetypes for AeroThermal Twin:
 *  1. Phoenix Sun-Baked Plaza
 *  2. Manhattan Wind Canyon
 *  3. Mediterranean Shaded Courtyard
 *  4. Dense Tokyo Alley
 */

import { CANOPY, GRID_NX, GRID_NY, GROUND, ROOF } from './constants.js';

function createEmptyGrid(nx = GRID_NX, ny = GRID_NY, defaultGround = GROUND.ASPHALT) {
  const n = nx * ny;
  const groundType = new Uint8Array(n);
  groundType.fill(defaultGround);
  return {
    nx,
    ny,
    buildingHeight: new Float32Array(n),
    roofType: new Uint8Array(n),
    groundType,
    canopyType: new Uint8Array(n),
  };
}

function fillRect(arr, nx, ny, x0, y0, x1, y1, value) {
  const xa = Math.max(0, Math.min(nx - 1, Math.floor(x0)));
  const xb = Math.max(0, Math.min(nx - 1, Math.floor(x1)));
  const ya = Math.max(0, Math.min(ny - 1, Math.floor(y0)));
  const yb = Math.max(0, Math.min(ny - 1, Math.floor(y1)));
  for (let y = ya; y <= yb; y++) {
    const row = y * nx;
    for (let x = xa; x <= xb; x++) {
      arr[row + x] = value;
    }
  }
}

function addBuilding(grid, x0, y0, x1, y1, heightM, roof = ROOF.STANDARD) {
  const { nx, ny, buildingHeight, roofType, canopyType } = grid;
  const xa = Math.max(2, Math.min(nx - 3, Math.floor(x0)));
  const xb = Math.max(2, Math.min(nx - 3, Math.floor(x1)));
  const ya = Math.max(2, Math.min(ny - 3, Math.floor(y0)));
  const yb = Math.max(2, Math.min(ny - 3, Math.floor(y1)));
  for (let y = ya; y <= yb; y++) {
    const row = y * nx;
    for (let x = xa; x <= xb; x++) {
      buildingHeight[row + x] = heightM;
      roofType[row + x] = roof;
      canopyType[row + x] = CANOPY.NONE;
    }
  }
}

function addSetbackTower(grid, x0, y0, x1, y1, baseH, midH, spireH, greenPodium = false) {
  addBuilding(grid, x0, y0, x1, y1, baseH, greenPodium ? ROOF.GREEN_ROOF : ROOF.STANDARD);
  if (x1 - x0 >= 4 && y1 - y0 >= 4) {
    addBuilding(grid, x0 + 1, y0 + 1, x1 - 1, y1 - 1, midH, ROOF.STANDARD);
  }
  if (spireH && x1 - x0 >= 6 && y1 - y0 >= 6) {
    addBuilding(grid, x0 + 2, y0 + 2, x1 - 2, y1 - 2, spireH, ROOF.STANDARD);
  }
}

function scatterTrees(grid, coords, ground = GROUND.GRASS_PARK) {
  const { nx, ny, buildingHeight, canopyType, groundType } = grid;
  for (const [x, y] of coords) {
    if (x < 1 || x >= nx - 1 || y < 1 || y >= ny - 1) continue;
    const idx = y * nx + x;
    if (buildingHeight[idx] <= 0) {
      canopyType[idx] = CANOPY.OAK_TREE;
      if (ground !== null) groundType[idx] = ground;
    }
  }
}

/**
 * 1. Phoenix Sun-Baked Plaza
 * Wide dark-asphalt heat island screaming near 48°C UTCI with perimeter desert blocks,
 * dramatic gateway wind channels, and a small reference oasis corner to showcase thermal contrast.
 */
function buildPhoenix(nx = GRID_NX, ny = GRID_NY) {
  const g = createEmptyGrid(nx, ny, GROUND.ASPHALT);

  // Subtle concrete perimeter sidewalks around the massive scorching dark asphalt central plaza
  fillRect(g.groundType, nx, ny, 16, 13, 55, 42, GROUND.ASPHALT);
  fillRect(g.groundType, nx, ny, 22, 18, 49, 37, GROUND.ASPHALT);
  // Concrete civic steps around plaza rim
  fillRect(g.groundType, nx, ny, 19, 15, 52, 16, GROUND.CONCRETE);
  fillRect(g.groundType, nx, ny, 19, 39, 52, 40, GROUND.CONCRETE);

  // North perimeter desert civic blocks (with wind passage gaps)
  addBuilding(g, 5, 4, 17, 11, 22);
  addBuilding(g, 21, 4, 33, 12, 30);
  addBuilding(g, 23, 5, 31, 10, 44);
  addBuilding(g, 39, 4, 51, 12, 26);
  addBuilding(g, 55, 4, 66, 11, 20);

  // South perimeter blocks
  addBuilding(g, 6, 44, 18, 51, 24);
  addBuilding(g, 22, 43, 35, 51, 34);
  addBuilding(g, 25, 45, 32, 49, 52);
  addBuilding(g, 41, 43, 53, 51, 22);
  addBuilding(g, 57, 44, 66, 51, 28);

  // West wind-tunnel gateway towers (create strong Venturi jet shooting right across the plaza!)
  addSetbackTower(g, 5, 14, 15, 23, 28, 48, null, false);
  addSetbackTower(g, 5, 31, 15, 41, 30, 56, null, false);

  // East framing mid-rise blocks
  addSetbackTower(g, 56, 14, 66, 24, 24, 40, null, false);
  addSetbackTower(g, 56, 31, 66, 41, 26, 44, null, false);

  // Small central transit pavilion (gives a crisp shadow anchor inside the blazing plaza)
  addBuilding(g, 34, 26, 37, 29, 14);

  // Small existing corner pocket oasis (SW corner of plaza) so first-time viewers immediately see
  // vivid emerald-cyan cooling plume contrasted against 48°C molten asphalt!
  fillRect(g.groundType, nx, ny, 19, 33, 25, 38, GROUND.COOL_LIMESTONE);
  fillRect(g.groundType, nx, ny, 21, 35, 23, 37, GROUND.WATER_PLAZA);
  scatterTrees(g, [
    [19, 34], [20, 33], [24, 34], [20, 38], [24, 37], [25, 35],
  ], GROUND.COOL_LIMESTONE);

  return {
    ...g,
    id: 'phoenix',
    name: 'Phoenix Sun-Baked Plaza',
    shortName: 'Phoenix Plaza',
    tagline: 'Blistering 48°C asphalt heat island primed for urban cooling',
    latitude: 33.45,
    dayOfYear: 172,
    solarHour: 14.5,
    peakAmbientC: 39.2,
    diurnalRangeC: 12.5,
    humidityPct: 18,
    windSpeedMs: 4.8,
    windDirDeg: 278,
    palette: {
      facadeLit: [216, 186, 156],
      facadeMid: [176, 142, 114],
      facadeShade: [112, 92, 82],
      roofBase: [138, 122, 108],
      windowTint: [78, 106, 128],
    },
  };
}

/**
 * 2. Manhattan Wind Canyon
 * Soaring glassy Midtown skyscraper corridors with fierce Venturi acceleration jets
 * and dramatic Karman-like swirling wake eddies behind corner supertalls.
 */
function buildManhattan(nx = GRID_NX, ny = GRID_NY) {
  const g = createEmptyGrid(nx, ny, GROUND.ASPHALT);

  // Sidewalks & central Bryant-like concrete pocket plaza
  fillRect(g.groundType, nx, ny, 28, 22, 43, 33, GROUND.CONCRETE);
  fillRect(g.groundType, nx, ny, 31, 25, 40, 30, GROUND.GRASS_PARK);
  scatterTrees(g, [
    [32, 26], [35, 26], [39, 26], [32, 29], [39, 29],
  ], GROUND.GRASS_PARK);

  // Avenue grid: 3 major N-S canyons & 3 E-W cross-streets creating tight Venturi corridors
  // Row 1 (North blocks)
  addSetbackTower(g, 5, 4, 15, 13, 46, 82, 116, false);
  addSetbackTower(g, 20, 4, 31, 13, 52, 94, 132, true);
  addSetbackTower(g, 37, 4, 48, 13, 44, 78, 108, false);
  addSetbackTower(g, 54, 4, 65, 13, 58, 102, 138, false);

  // Row 2 (Mid-North blocks flanking the central pocket plaza)
  addSetbackTower(g, 5, 18, 16, 26, 42, 74, 98, false);
  addSetbackTower(g, 20, 18, 26, 25, 62, 104, null, false);
  addSetbackTower(g, 45, 18, 52, 25, 56, 92, null, true);
  addSetbackTower(g, 56, 18, 66, 26, 48, 86, 118, false);

  // Row 3 (Mid-South blocks — tight narrow Venturi funnel on the West!)
  addSetbackTower(g, 5, 30, 16, 38, 54, 96, 128, false);
  addSetbackTower(g, 20, 31, 26, 38, 48, 84, null, false);
  addSetbackTower(g, 45, 31, 52, 38, 66, 112, null, false);
  addSetbackTower(g, 56, 30, 66, 38, 44, 76, 104, false);

  // Row 4 (South blocks)
  addSetbackTower(g, 5, 43, 15, 51, 40, 72, null, false);
  addSetbackTower(g, 20, 43, 32, 51, 56, 98, 126, true);
  addSetbackTower(g, 38, 43, 49, 51, 48, 84, 110, false);
  addSetbackTower(g, 55, 43, 66, 51, 50, 88, null, false);

  return {
    ...g,
    id: 'manhattan',
    name: 'Manhattan Wind Canyon',
    shortName: 'Manhattan Canyon',
    tagline: 'Supertall glassy corridors generating 1.8× Venturi jets & wake eddies',
    latitude: 40.75,
    dayOfYear: 196,
    solarHour: 15.25,
    peakAmbientC: 33.5,
    diurnalRangeC: 9.2,
    humidityPct: 50,
    windSpeedMs: 7.4,
    windDirDeg: 256,
    palette: {
      facadeLit: [176, 198, 222],
      facadeMid: [118, 144, 172],
      facadeShade: [68, 88, 114],
      roofBase: [86, 98, 114],
      windowTint: [152, 206, 240],
    },
  };
}

/**
 * 3. Mediterranean Shaded Courtyard
 * Tight whitewashed stone alleys encircling a passive-cooled central fountain courtyard,
 * contrasted with sun-baked outer stone terraces.
 */
function buildMediterranean(nx = GRID_NX, ny = GRID_NY) {
  const g = createEmptyGrid(nx, ny, GROUND.CONCRETE);

  // Sun-baked outer plaza approaches on West and East
  fillRect(g.groundType, nx, ny, 2, 2, 16, 53, GROUND.ASPHALT);
  fillRect(g.groundType, nx, ny, 55, 2, 69, 53, GROUND.ASPHALT);

  // Cool limestone inner alleys & grand central courtyard
  fillRect(g.groundType, nx, ny, 18, 10, 53, 45, GROUND.COOL_LIMESTONE);

  // Central evaporative courtyard fountain (cross-shaped Moorish/Andalusian basin)
  fillRect(g.groundType, nx, ny, 33, 24, 38, 31, GROUND.WATER_PLAZA);
  fillRect(g.groundType, nx, ny, 30, 26, 41, 29, GROUND.WATER_PLAZA);

  // Courtyard cypress / orange / oak grove framing the fountain
  scatterTrees(g, [
    [28, 22], [31, 22], [40, 22], [43, 22],
    [28, 33], [31, 33], [40, 33], [43, 33],
    [27, 27], [44, 27],
  ], GROUND.COOL_LIMESTONE);

  // Shade sails over South courtyard colonnade
  for (let x = 31; x <= 40; x += 2) {
    g.canopyType[35 * nx + x] = CANOPY.SHADE_SAIL;
    g.canopyType[20 * nx + x] = CANOPY.SHADE_SAIL;
  }

  // Historic courtyard perimeter walls & tightly woven stone blocks (10m–20m height)
  // North wing with narrow shaded alleys
  addBuilding(g, 19, 10, 28, 17, 15);
  addBuilding(g, 31, 10, 40, 17, 18);
  addBuilding(g, 43, 10, 52, 17, 15);

  // South wing with narrow alleys
  addBuilding(g, 19, 38, 28, 45, 16);
  addBuilding(g, 31, 38, 40, 45, 19);
  addBuilding(g, 43, 38, 52, 45, 15);

  // West wing (narrow entrance portals funneling breeze into the fountain!)
  addBuilding(g, 19, 20, 24, 25, 14);
  addBuilding(g, 19, 30, 24, 35, 16);

  // East wing
  addBuilding(g, 47, 20, 52, 25, 15);
  addBuilding(g, 47, 30, 52, 35, 14);

  // Outer dense medina residential clusters with tight 2-cell alleys
  addBuilding(g, 7, 6, 14, 15, 13);
  addBuilding(g, 7, 19, 14, 27, 16);
  addBuilding(g, 7, 32, 14, 41, 14);
  addBuilding(g, 7, 45, 14, 50, 12);

  addBuilding(g, 57, 6, 64, 15, 14);
  addBuilding(g, 57, 19, 64, 28, 17);
  addBuilding(g, 57, 33, 64, 42, 15);
  addBuilding(g, 57, 45, 64, 50, 13);

  // Bell tower / Alcazar watchtower accent
  addBuilding(g, 48, 11, 51, 14, 34);

  return {
    ...g,
    id: 'mediterranean',
    name: 'Mediterranean Shaded Courtyard',
    shortName: 'Med Courtyard',
    tagline: 'Passive stone alleys & central evaporative fountain oasis',
    latitude: 37.39,
    dayOfYear: 185,
    solarHour: 13.75,
    peakAmbientC: 36.2,
    diurnalRangeC: 11.2,
    humidityPct: 34,
    windSpeedMs: 4.4,
    windDirDeg: 235,
    palette: {
      facadeLit: [242, 232, 214],
      facadeMid: [212, 194, 168],
      facadeShade: [148, 136, 126],
      roofBase: [184, 110, 82],
      windowTint: [64, 84, 102],
    },
  };
}

/**
 * 4. Dense Tokyo Alley
 * Fine-grained high-density micro-canyons sliced by a breezy urban cooling canal
 * and pocket shrines/parks in humid summer heat.
 */
function buildTokyo(nx = GRID_NX, ny = GRID_NY) {
  const g = createEmptyGrid(nx, ny, GROUND.ASPHALT);

  // Diagonal cooling urban canal (runs SW -> NE carrying bay breeze)
  for (let x = 2; x < nx - 2; x++) {
    const cy = Math.round(45 - x * 0.56);
    for (let dy = -2; dy <= 2; dy++) {
      const y = cy + dy;
      if (y >= 1 && y < ny - 1) {
        g.groundType[y * nx + x] = GROUND.WATER_PLAZA;
      }
    }
    // Limestone canal promenade embankments
    for (const dy of [-3, 3]) {
      const y = cy + dy;
      if (y >= 1 && y < ny - 1) {
        g.groundType[y * nx + x] = GROUND.COOL_LIMESTONE;
      }
    }
  }

  // Helper to place Tokyo micro-blocks only where they don't overwrite the canal
  const placeBlockSafe = (x0, y0, x1, y1, h, roof = ROOF.STANDARD) => {
    for (let y = Math.max(2, y0); y <= Math.min(ny - 3, y1); y++) {
      for (let x = Math.max(2, x0); x <= Math.min(nx - 3, x1); x++) {
        const idx = y * nx + x;
        if (g.groundType[idx] === GROUND.WATER_PLAZA || g.groundType[idx] === GROUND.COOL_LIMESTONE) continue;
        g.buildingHeight[idx] = h;
        g.roofType[idx] = roof;
      }
    }
  };

  // Fine-grained roji alley grid (tight 2-cell alleys between varied height mid-rise & towers)
  const blocks = [
    // NW dense commercial quarter
    [4, 4, 10, 10, 38], [13, 4, 19, 11, 24], [22, 4, 28, 10, 48], [31, 4, 38, 11, 32],
    [41, 4, 47, 10, 56], [50, 4, 56, 9, 28],
    [4, 13, 10, 19, 22], [13, 14, 19, 20, 44], [22, 13, 28, 19, 20], [31, 14, 37, 19, 52],
    [4, 22, 9, 28, 34], [12, 23, 18, 29, 18], [21, 22, 27, 27, 28],
    [4, 31, 10, 37, 26], [13, 32, 18, 37, 42],

    // SE dense station & tower quarter
    [54, 16, 61, 22, 62], [63, 15, 68, 22, 36],
    [44, 22, 50, 28, 30], [53, 25, 60, 31, 74], [62, 25, 68, 31, 40],
    [34, 29, 41, 35, 24], [44, 31, 50, 37, 46], [53, 34, 60, 40, 34], [62, 34, 68, 40, 52],
    [24, 37, 31, 43, 28], [34, 38, 40, 44, 58], [43, 40, 50, 46, 22], [53, 43, 60, 49, 44],
    [62, 43, 68, 49, 30],
    [14, 44, 21, 50, 32], [24, 46, 31, 51, 20], [34, 47, 41, 51, 38], [44, 48, 50, 51, 26],
  ];

  for (let i = 0; i < blocks.length; i++) {
    const [x0, y0, x1, y1, h] = blocks[i];
    const roof = i % 7 === 0 ? ROOF.GREEN_ROOF : ROOF.STANDARD;
    placeBlockSafe(x0, y0, x1, y1, h, roof);
  }

  // Pocket shrine park along the canal bank
  fillRect(g.groundType, nx, ny, 24, 26, 30, 32, GROUND.GRASS_PARK);
  for (let y = 26; y <= 32; y++) {
    for (let x = 24; x <= 30; x++) {
      g.buildingHeight[y * nx + x] = 0;
    }
  }
  scatterTrees(g, [
    [25, 27], [28, 27], [26, 30], [29, 29],
    [40, 19], [46, 16], [19, 35], [14, 39], [52, 13],
  ], null);

  return {
    ...g,
    id: 'tokyo',
    name: 'Dense Tokyo Alley',
    shortName: 'Tokyo Alley',
    tagline: 'Intricate micro-canyons with cooling canal breeze & pocket parks',
    latitude: 35.68,
    dayOfYear: 205,
    solarHour: 15.0,
    peakAmbientC: 34.5,
    diurnalRangeC: 8.2,
    humidityPct: 72,
    windSpeedMs: 5.6,
    windDirDeg: 215,
    palette: {
      facadeLit: [198, 202, 212],
      facadeMid: [142, 148, 162],
      facadeShade: [84, 90, 106],
      roofBase: [104, 108, 118],
      windowTint: [130, 178, 218],
    },
  };
}

export const PRESETS = [
  buildPhoenix,
  buildManhattan,
  buildMediterranean,
  buildTokyo,
];

export function getPresetById(id, nx = GRID_NX, ny = GRID_NY) {
  const map = {
    phoenix: buildPhoenix,
    manhattan: buildManhattan,
    mediterranean: buildMediterranean,
    tokyo: buildTokyo,
  };
  const fn = map[id] || buildPhoenix;
  return fn(nx, ny);
}

export function listPresetMeta() {
  return PRESETS.map((fn) => {
    const p = fn();
    return {
      id: p.id,
      name: p.name,
      shortName: p.shortName,
      tagline: p.tagline,
    };
  });
}

/**
 * Apply an automated urban cooling intervention plan tailored to the current layout
 * (plants oak groves, adds mist plazas, converts dark asphalt to cool limestone,
 * adds shade sails & living green roofs) so users can also test instant Split-Screen delta.
 */
export function applyAutoCoolPlan(solver) {
  const { nx, ny, buildingHeight, groundType, canopyType, roofType } = solver;

  // 1. Convert mid-rise & podium building rooftops cleanly into cohesive Living Green Roofs
  for (let y = 2; y < ny - 2; y++) {
    for (let x = 2; x < nx - 2; x++) {
      const idx = y * nx + x;
      if (buildingHeight[idx] > 0 && buildingHeight[idx] <= 58) {
        roofType[idx] = ROOF.GREEN_ROOF;
      }
    }
  }

  // 2. Transform blazing sunlit dark asphalt into Cool Limestone + Oak Groves + Mist Plaza + Shade Sails
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const idx = y * nx + x;
      if (buildingHeight[idx] > 0) continue;

      if (groundType[idx] === GROUND.ASPHALT) {
        groundType[idx] = GROUND.COOL_LIMESTONE;
      }

      if (x < 3 || x >= nx - 3 || y < 3 || y >= ny - 3) continue;

      // Expansive evaporative mist water plaza feature in open central square
      const distCenter = Math.hypot(x - nx * 0.5, y - ny * 0.5);
      if (distCenter < 7.8 && distCenter > 2.2 && groundType[idx] !== GROUND.WATER_PLAZA) {
        groundType[idx] = GROUND.WATER_PLAZA;
        canopyType[idx] = CANOPY.NONE;
        continue;
      }

      // Structured lush urban oak groves & shaded pedestrian avenues
      if (groundType[idx] !== GROUND.WATER_PLAZA && canopyType[idx] === CANOPY.NONE) {
        if ((x % 3 === 0 && y % 2 === 0) || (x % 4 === 1 && y % 3 === 1)) {
          canopyType[idx] = CANOPY.OAK_TREE;
        } else if (distCenter >= 8.0 && distCenter <= 13.5 && (x + y) % 3 === 0) {
          canopyType[idx] = CANOPY.SHADE_SAIL;
        }
      }
    }
  }

  solver.markGeometryDirty();
}
