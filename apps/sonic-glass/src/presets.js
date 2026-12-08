/**
 * 5 Iconic Architectural Acoustics Presets
 * World coordinate system: 24.0m (width) x 15.0m (height)
 */

import { UNTREATED_FALLBACK } from './materials.js';

export const WORLD_WIDTH = 24.0;
export const WORLD_HEIGHT = 15.0;

let _wallIdCounter = 1;
function makeWall(x1, y1, x2, y2, material, extra = {}) {
  return {
    id: `w_${_wallIdCounter++}`,
    x1,
    y1,
    x2,
    y2,
    material,
    untreatedMaterial: extra.untreatedMaterial || UNTREATED_FALLBACK[material] || 'concrete',
    isTreatment: Boolean(extra.isTreatment),
    thickness: extra.thickness || 0.24,
    heightRatio: extra.heightRatio ?? 1.0,
  };
}

function makePolygon(points, material, closed = true, extra = {}) {
  const walls = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    walls.push(makeWall(p1[0], p1[1], p2[0], p2[1], material, extra));
  }
  return walls;
}

function makeRectPillar(cx, cy, w, h, material, extra = {}) {
  const hw = w / 2;
  const hh = h / 2;
  return makePolygon(
    [
      [cx - hw, cy - hh],
      [cx + hw, cy - hh],
      [cx + hw, cy + hh],
      [cx - hw, cy + hh],
    ],
    material,
    true,
    extra
  );
}

function makeEllipseWalls(cx, cy, rx, ry, segments, material, extra = {}) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    pts.push([cx + rx * Math.cos(theta), cy + ry * Math.sin(theta)]);
  }
  return makePolygon(pts, material, true, extra);
}

function buildCathedral() {
  const walls = [];
  // Main nave outer stone/plaster envelope with polygonal Gothic apse on the east (right) end
  const outer = [
    [2.0, 2.2],
    [17.5, 2.2],
    [20.2, 3.3],
    [21.8, 5.4],
    [21.8, 9.6],
    [20.2, 11.7],
    [17.5, 12.8],
    [2.0, 12.8],
  ];
  for (let i = 0; i < outer.length; i++) {
    const p1 = outer[i];
    const p2 = outer[(i + 1) % outer.length];
    // Apse facets in marble, side aisles in lime plaster, west entrance with oak organ gallery
    let mat = 'plaster';
    if (i >= 1 && i <= 5) mat = 'marble';
    if (i === 7) mat = 'oak';
    walls.push(makeWall(p1[0], p1[1], p2[0], p2[1], mat, { untreatedMaterial: 'concrete' }));
  }

  // Symmetrical rows of marble Gothic nave piers creating diffraction & lateral reflections
  const pillarXs = [6.2, 10.2, 14.2];
  for (const px of pillarXs) {
    walls.push(...makeRectPillar(px, 4.7, 0.72, 0.72, 'marble', { untreatedMaterial: 'marble' }));
    walls.push(...makeRectPillar(px, 10.3, 0.72, 0.72, 'marble', { untreatedMaterial: 'marble' }));
  }

  // Acoustic velvet banners hung in side bays (treatment elements that vanish when untreated)
  walls.push(makeWall(4.0, 2.65, 6.8, 2.65, 'velvet', { isTreatment: true, thickness: 0.18, heightRatio: 0.26 }));
  walls.push(makeWall(11.4, 2.65, 14.8, 2.65, 'velvet', { isTreatment: true, thickness: 0.18, heightRatio: 0.26 }));
  walls.push(makeWall(4.0, 12.35, 6.8, 12.35, 'velvet', { isTreatment: true, thickness: 0.18, heightRatio: 0.26 }));
  walls.push(makeWall(11.4, 12.35, 14.8, 12.35, 'velvet', { isTreatment: true, thickness: 0.18, heightRatio: 0.26 }));

  // Carved oak choir screen baffles near apse
  walls.push(makeWall(16.6, 5.2, 18.8, 5.2, 'oak', { isTreatment: true, thickness: 0.2, heightRatio: 0.35 }));
  walls.push(makeWall(16.6, 9.8, 18.8, 9.8, 'oak', { isTreatment: true, thickness: 0.2, heightRatio: 0.35 }));

  return {
    id: 'cathedral',
    name: 'Gothic Cathedral Nave',
    shortName: 'Cathedral',
    subtitle: 'Marble piers, vaulted polygonal apse, soaring liturgical reverberation',
    ceilingHeight: 16.5,
    floorMaterial: 'marble',
    ceilingMaterial: 'plaster',
    untreatedFloorMaterial: 'marble',
    untreatedCeilingMaterial: 'concrete',
    defaultStem: 'cello',
    source: { x: 18.4, y: 7.5 },
    listener: { x: 8.2, y: 7.5, angle: 0 },
    bounds: { x: 2.0, y: 2.2, w: 19.8, h: 10.6 },
    walls,
  };
}

function buildMasteringStudio() {
  const walls = [];
  // Non-environment LEDE (Live End Dead End) mastering control room with splayed side walls
  // Centered gracefully inside 24x15 viewport
  const shell = [
    [4.4, 3.2],   // front-left corner
    [7.2, 1.9],   // splayed front wall to ceiling/side
    [16.8, 1.9],  // north wall
    [19.6, 3.6],  // rear-north corner
    [19.6, 11.4], // rear wall
    [16.8, 13.1], // south wall
    [7.2, 13.1],  // splayed front-south
    [4.4, 11.8],  // front-south corner
  ];
  const shellMats = [
    'foam',     // front-north splay (dead end)
    'foam',     // north side absorber
    'oak',      // rear-north angled diffuser
    'oak',      // rear QRD diffuser wall (live end)
    'oak',      // rear-south angled diffuser
    'foam',     // south side absorber
    'foam',     // front-south splay
    'foam',     // front monitor baffle wall
  ];
  for (let i = 0; i < shell.length; i++) {
    const p1 = shell[i];
    const p2 = shell[(i + 1) % shell.length];
    walls.push(makeWall(p1[0], p1[1], p2[0], p2[1], shellMats[i], { untreatedMaterial: 'concrete' }));
  }

  // Deep diagonal superchunk corner Bass Traps (all 4 corners + front soffits)
  walls.push(makeWall(4.7, 4.9, 7.6, 2.3, 'basstrap', { isTreatment: true, thickness: 0.34 }));
  walls.push(makeWall(4.7, 10.1, 7.6, 12.7, 'basstrap', { isTreatment: true, thickness: 0.34 }));
  walls.push(makeWall(16.6, 2.3, 19.2, 4.7, 'basstrap', { isTreatment: true, thickness: 0.34 }));
  walls.push(makeWall(16.6, 12.7, 19.2, 10.3, 'basstrap', { isTreatment: true, thickness: 0.34 }));

  // First-reflection broadband foam panels & rear velvet cloud absorption
  walls.push(makeWall(9.4, 2.35, 14.0, 2.35, 'foam', { isTreatment: true, thickness: 0.22 }));
  walls.push(makeWall(9.4, 12.65, 14.0, 12.65, 'foam', { isTreatment: true, thickness: 0.22 }));
  walls.push(makeWall(19.0, 5.4, 19.0, 9.6, 'velvet', { isTreatment: true, thickness: 0.22 }));

  // Mastering console desk acoustic baffle / monitor soffit divider
  walls.push(makeWall(7.1, 6.2, 7.1, 8.8, 'oak', { isTreatment: false, untreatedMaterial: 'concrete', thickness: 0.18, heightRatio: 0.45 }));

  return {
    id: 'mastering',
    name: 'Mastering Studio Control Room',
    shortName: 'Mastering Studio',
    subtitle: 'Splayed LEDE walls, corner bass traps & surgical sweet-spot imaging',
    ceilingHeight: 4.2,
    floorMaterial: 'oak',
    ceilingMaterial: 'oak',
    untreatedFloorMaterial: 'concrete',
    untreatedCeilingMaterial: 'concrete',
    defaultStem: 'percussion',
    source: { x: 5.8, y: 5.4 },
    listener: { x: 11.4, y: 7.5, angle: Math.PI },
    bounds: { x: 4.4, y: 1.9, w: 15.2, h: 11.2 },
    walls,
  };
}

function buildWhisperingGallery() {
  const cx = 12.0;
  const cy = 7.5;
  const rx = 9.4;
  const ry = 5.9;
  // Exact focal distance c = sqrt(a^2 - b^2)
  const focalDist = Math.sqrt(rx * rx - ry * ry); // ~7.3178m

  const walls = makeEllipseWalls(cx, cy, rx, ry, 52, 'marble', {
    untreatedMaterial: 'marble',
    thickness: 0.26,
  });

  // Optional subtle acoustic velvet damping curtains along outer focal flanks in treated mode?
  // Keep Whispering Gallery pure marble by default so focal caustics are razor-sharp and unmistakable!
  return {
    id: 'whispering',
    name: 'Whispering Gallery Ellipse',
    shortName: 'Whispering Gallery',
    subtitle: 'Exact elliptic marble gallery — every ray from Focus F1 converges onto Focus F2',
    ceilingHeight: 9.5,
    floorMaterial: 'marble',
    ceilingMaterial: 'marble',
    untreatedFloorMaterial: 'marble',
    untreatedCeilingMaterial: 'marble',
    defaultStem: 'vocal',
    source: { x: Number((cx - focalDist).toFixed(3)), y: cy },
    listener: { x: Number((cx + focalDist).toFixed(3)), y: cy, angle: Math.PI },
    ellipse: { cx, cy, rx, ry, focalDist },
    bounds: { x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2 },
    walls,
  };
}

function buildViennaHall() {
  const walls = [];
  // Musikverein-inspired Golden Shoebox Concert Hall (21m x 12m)
  const outer = [
    [1.6, 1.8],
    [22.4, 1.8],
    [22.4, 13.2],
    [1.6, 13.2],
  ];
  // Stage back = oak, side walls = plaster/oak, rear wall = plaster with mid-level velvet drapery
  walls.push(makeWall(outer[0][0], outer[0][1], outer[1][0], outer[1][1], 'plaster', { untreatedMaterial: 'concrete' }));
  walls.push(makeWall(outer[1][0], outer[1][1], outer[2][0], outer[2][1], 'plaster', { untreatedMaterial: 'concrete' }));
  walls.push(makeWall(outer[2][0], outer[2][1], outer[3][0], outer[3][1], 'plaster', { untreatedMaterial: 'concrete' }));
  walls.push(makeWall(outer[3][0], outer[3][1], outer[0][0], outer[0][1], 'oak', { untreatedMaterial: 'concrete' }));

  // Splayed oak stage acoustic canopies (direct early energy toward audience)
  walls.push(makeWall(1.9, 3.6, 6.2, 2.5, 'oak', { untreatedMaterial: 'concrete', thickness: 0.24, heightRatio: 0.55 }));
  walls.push(makeWall(1.9, 11.4, 6.2, 12.5, 'oak', { untreatedMaterial: 'concrete', thickness: 0.24, heightRatio: 0.55 }));

  // Side balcony serrated oak diffusers (provide enveloping lateral early reflections!)
  const diffXs = [8.2, 11.4, 14.6, 17.8];
  for (const dx of diffXs) {
    walls.push(makeWall(dx, 1.9, dx + 1.5, 2.55, 'oak', { isTreatment: true, thickness: 0.18, heightRatio: 0.45 }));
    walls.push(makeWall(dx, 13.1, dx + 1.5, 12.45, 'oak', { isTreatment: true, thickness: 0.18, heightRatio: 0.45 }));
  }

  // Rear velvet acoustic drapery & corner bass traps to prevent rear-wall slapback echo
  walls.push(makeWall(21.9, 3.4, 21.9, 11.6, 'velvet', { isTreatment: true, thickness: 0.22, heightRatio: 0.48 }));
  walls.push(makeWall(20.6, 2.0, 22.2, 3.6, 'basstrap', { isTreatment: true, thickness: 0.26, heightRatio: 0.45 }));
  walls.push(makeWall(20.6, 13.0, 22.2, 11.4, 'basstrap', { isTreatment: true, thickness: 0.26, heightRatio: 0.45 }));

  return {
    id: 'vienna',
    name: 'Vienna Shoebox Concert Hall',
    shortName: 'Vienna Hall',
    subtitle: 'Classic shoebox proportions with splayed oak stage canopies & balcony diffusers',
    ceilingHeight: 13.8,
    floorMaterial: 'oak',
    ceilingMaterial: 'plaster',
    untreatedFloorMaterial: 'marble',
    untreatedCeilingMaterial: 'concrete',
    defaultStem: 'cello',
    source: { x: 4.2, y: 7.5 },
    listener: { x: 15.2, y: 7.5, angle: Math.PI },
    bounds: { x: 1.6, y: 1.8, w: 20.8, h: 11.4 },
    walls,
  };
}

function buildGlassAtrium() {
  const walls = [];
  // Modern Glass Atrium: parallel floor-to-ceiling glass curtain walls -> severe flutter echo when untreated!
  walls.push(makeWall(2.2, 2.0, 21.8, 2.0, 'glass', { untreatedMaterial: 'glass' }));
  walls.push(makeWall(21.8, 2.0, 21.8, 13.0, 'concrete', { untreatedMaterial: 'concrete' }));
  walls.push(makeWall(21.8, 13.0, 2.2, 13.0, 'glass', { untreatedMaterial: 'glass' }));
  walls.push(makeWall(2.2, 13.0, 2.2, 2.0, 'glass', { untreatedMaterial: 'glass' }));

  // Exposed structural concrete cores
  walls.push(...makeRectPillar(8.2, 5.2, 0.85, 0.85, 'concrete', { untreatedMaterial: 'concrete' }));
  walls.push(...makeRectPillar(15.8, 9.8, 0.85, 0.85, 'concrete', { untreatedMaterial: 'concrete' }));

  // Acoustic retrofit treatment package (visible & active in Treated mode, stripped in Untreated mode!)
  // Suspended vertical acoustic foam clouds & angled oak/velvet baffles breaking parallel flutter echo
  walls.push(makeWall(5.2, 2.6, 8.8, 2.9, 'foam', { isTreatment: true, thickness: 0.22 }));
  walls.push(makeWall(12.2, 2.9, 16.4, 2.6, 'foam', { isTreatment: true, thickness: 0.22 }));
  walls.push(makeWall(5.2, 12.4, 8.8, 12.1, 'foam', { isTreatment: true, thickness: 0.22 }));
  walls.push(makeWall(12.2, 12.1, 16.4, 12.4, 'foam', { isTreatment: true, thickness: 0.22 }));

  // Velvet acoustic curtains along east concrete wall & central hanging acoustic fins
  walls.push(makeWall(21.3, 3.2, 21.3, 11.8, 'velvet', { isTreatment: true, thickness: 0.22 }));
  walls.push(makeWall(11.4, 5.4, 12.8, 6.2, 'foam', { isTreatment: true, thickness: 0.2 }));
  walls.push(makeWall(11.4, 9.6, 12.8, 8.8, 'foam', { isTreatment: true, thickness: 0.2 }));

  // Corner bass traps
  walls.push(makeWall(2.4, 3.8, 4.0, 2.2, 'basstrap', { isTreatment: true, thickness: 0.28 }));
  walls.push(makeWall(2.4, 11.2, 4.0, 12.8, 'basstrap', { isTreatment: true, thickness: 0.28 }));
  walls.push(makeWall(19.8, 2.2, 21.6, 4.0, 'basstrap', { isTreatment: true, thickness: 0.28 }));
  walls.push(makeWall(19.8, 12.8, 21.6, 11.0, 'basstrap', { isTreatment: true, thickness: 0.28 }));

  return {
    id: 'atrium',
    name: 'Modern Glass Atrium',
    shortName: 'Glass Atrium',
    subtitle: 'Parallel glass flutter echo — toggle Split A/B to witness acoustic treatment in action',
    ceilingHeight: 11.0,
    floorMaterial: 'oak',
    ceilingMaterial: 'foam',
    untreatedFloorMaterial: 'marble',
    untreatedCeilingMaterial: 'glass',
    defaultStem: 'percussion',
    source: { x: 5.5, y: 7.5 },
    listener: { x: 18.2, y: 7.5, angle: Math.PI },
    bounds: { x: 2.2, y: 2.0, w: 19.6, h: 11.0 },
    walls,
  };
}

export function createPresets() {
  _wallIdCounter = 1;
  return {
    vienna: buildViennaHall(),
    cathedral: buildCathedral(),
    whispering: buildWhisperingGallery(),
    mastering: buildMasteringStudio(),
    atrium: buildGlassAtrium(),
  };
}

export const PRESET_ORDER = ['whispering', 'cathedral', 'vienna', 'mastering', 'atrium'];

export function clonePreset(presetId) {
  const all = createPresets();
  const base = all[presetId] || all.whispering;
  return {
    ...base,
    source: { ...base.source },
    listener: { ...base.listener },
    bounds: { ...base.bounds },
    ellipse: base.ellipse ? { ...base.ellipse } : undefined,
    walls: base.walls.map((w) => ({ ...w })),
  };
}

/**
 * Resolve effective walls for a given treatment mode:
 * - 'treated': all walls with their designed acoustic materials
 * - 'untreated': strips `isTreatment` baffles and swaps materials to bare untreatedMaterial
 */
export function resolveWallsForMode(walls, mode = 'treated') {
  if (mode === 'treated') return walls;
  const out = [];
  for (const w of walls) {
    if (w.isTreatment) continue;
    out.push({
      ...w,
      material: w.untreatedMaterial || UNTREATED_FALLBACK[w.material] || 'concrete',
    });
  }
  return out;
}
