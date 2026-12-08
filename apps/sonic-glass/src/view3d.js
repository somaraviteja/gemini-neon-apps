/**
 * 3D Orbitable Isometric & 1st-Person Listener Walkthrough Hybrid Acoustic Ray Visualizer (Milestone M18)
 *
 * Features:
 * - Interactive 3D perspective/isometric orbit camera (azimuth, elevation, zoom) + 1st-Person Listener POV
 *   walkthrough locked directly to the Listener head coordinates (x, y, earHeight) and yaw orientation.
 * - Singularity-free near-plane clipping (Sutherland-Hodgman polygon & parametric segment clipping) so
 *   both orbit views and interior 1st-person walkthroughs render cleanly with zero NaN/Infinity artifacts.
 * - Full architectural 3D extrusion of room perimeter walls, Gothic/concrete piers, stepped Schroeder QRD-N
 *   diffuser well blocks, curved acoustic arcs/shells, hanging acoustic baffles, floor slab, and translucent
 *   vaulted/domed/coffered ceiling canopy at true height H.
 * - Live 2D FDTD wavefield & caustic energy heatmap projected onto the translucent 3D floor plane (z = 0)
 *   via subdivided perspective-warped affine triangle meshing (supports WebGL2 GPU 512x320, CPU 240x150,
 *   Single-Band, Tri-Band RGB, and Split A/B Compare).
 * - True 3D specular & floor (z = 0) / ceiling canopy (z = H) acoustic ray ribbons color-coded by arrival
 *   time (white/cyan direct sound -> gold early reflections <80ms -> violet late reverberant tail) with
 *   animated glowing acoustic photon/pulse beads gliding along every 3D trajectory at unified wave speed.
 * - 3D Ensemble Source(s) S1..S6 rendered at their true elevation height z with floor drop-stalks and badges,
 *   plus 3D Listener head + binaural ear capsules + look-direction arrow.
 */

import { getMaterial } from './materials.js';
import { WORLD_WIDTH, WORLD_HEIGHT } from './presets.js';
import { SPEED_OF_SOUND } from './fdtd.js';

export const VIEW_MODES = {
  PLAN_2D: '2d',
  ISO_3D: 'iso3d',
  POV_WALK: 'pov',
};

export const VIEW3D_NEAR_PLANE = 0.22;
export const VIEW3D_EAR_HEIGHT = 1.5;
export const VIEW3D_EARLY_THRESHOLD_MS = 80.0;

function _v3dClamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function _v3dWrapAngle(a) {
  if (!Number.isFinite(a)) return 0;
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function _v3dSub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function _v3dDot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function _v3dCross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function _v3dNormalize(v, fallback = { x: 1, y: 0, z: 0 }) {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-8) return { ...fallback };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function _v3dHexToRgb(hex) {
  if (typeof hex !== 'string') return [148, 174, 215];
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return Number.isFinite(r) ? [r, g, b] : [148, 174, 215];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return Number.isFinite(r) ? [r, g, b] : [148, 174, 215];
  }
  return [148, 174, 215];
}

function _v3dComputeRoomBounds(room) {
  const walls = (room && room.walls) || [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  if (room && room.ellipse) {
    const { cx, cy, rx, ry } = room.ellipse;
    minX = cx - rx;
    maxX = cx + rx;
    minY = cy - ry;
    maxY = cy + ry;
  } else {
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (!w || w.acousticsIgnore) continue;
      if (w.x1 < minX) minX = w.x1;
      if (w.x2 < minX) minX = w.x2;
      if (w.x1 > maxX) maxX = w.x1;
      if (w.x2 > maxX) maxX = w.x2;
      if (w.y1 < minY) minY = w.y1;
      if (w.y2 < minY) minY = w.y2;
      if (w.y1 > maxY) maxY = w.y1;
      if (w.y2 > maxY) maxY = w.y2;
    }
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
    const b = (room && room.bounds) || { x: 2, y: 2, w: 20, h: 11 };
    minX = b.x;
    minY = b.y;
    maxX = b.x + b.w;
    maxY = b.y + b.h;
  }

  const w = Math.max(2, maxX - minX);
  const h = Math.max(2, maxY - minY);
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: w,
    height: h,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
}

function _v3dPolygonAreaAbs(pts) {
  if (!pts || pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Extract closed polygonal loops (room outer perimeter + interior solid pillars) from structural walls.
 */
function _v3dExtractClosedLoops(walls) {
  const quant = (v) => Math.round(v * 20); // 5cm tolerance
  const keyOf = (x, y) => `${quant(x)},${quant(y)}`;
  const adj = new Map();
  const nodes = new Map();
  const edges = [];

  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w || w.isTreatment || w.rayIgnore || w.acousticsIgnore) continue;
    const k1 = keyOf(w.x1, w.y1);
    const k2 = keyOf(w.x2, w.y2);
    if (k1 === k2) continue;
    if (!nodes.has(k1)) nodes.set(k1, { x: w.x1, y: w.y1 });
    if (!nodes.has(k2)) nodes.set(k2, { x: w.x2, y: w.y2 });
    const edgeIdx = edges.length;
    edges.push({ k1, k2, wall: w, used: false });
    if (!adj.has(k1)) adj.set(k1, []);
    if (!adj.has(k2)) adj.set(k2, []);
    adj.get(k1).push({ next: k2, edgeIdx });
    adj.get(k2).push({ next: k1, edgeIdx });
  }

  const loops = [];
  for (let i = 0; i < edges.length; i++) {
    if (edges[i].used) continue;
    const startKey = edges[i].k1;
    let currKey = edges[i].k2;
    edges[i].used = true;
    const pts = [nodes.get(startKey)];
    const loopWalls = [edges[i].wall];
    let guard = 0;

    while (currKey !== startKey && guard++ < 256) {
      pts.push(nodes.get(currKey));
      const nextList = adj.get(currKey) || [];
      let picked = null;
      for (let k = 0; k < nextList.length; k++) {
        const cand = nextList[k];
        if (!edges[cand.edgeIdx].used) {
          picked = cand;
          break;
        }
      }
      if (!picked) break;
      edges[picked.edgeIdx].used = true;
      loopWalls.push(edges[picked.edgeIdx].wall);
      currKey = picked.next;
    }

    if (currKey === startKey && pts.length >= 3) {
      loops.push({
        points: pts,
        walls: loopWalls,
        area: _v3dPolygonAreaAbs(pts),
      });
    }
  }

  loops.sort((a, b) => b.area - a.area);
  return loops;
}

/**
 * Create a 3D camera state for either Orbitable Isometric ('iso3d') or 1st-Person Listener POV ('pov').
 */
export function createCamera3D(room, mode = VIEW_MODES.ISO_3D, overrides = {}) {
  const bounds = _v3dComputeRoomBounds(room);
  const H = Math.max(2.4, Number(room && room.ceilingHeight) || 8.0);
  const span = Math.hypot(bounds.width, bounds.height);
  const defaultDist = _v3dClamp(span * 1.08 + H * 0.42, 16.0, 38.0);

  const cam = {
    mode: mode === VIEW_MODES.POV_WALK ? VIEW_MODES.POV_WALK : VIEW_MODES.ISO_3D,
    azimuth: Number.isFinite(overrides.azimuth) ? overrides.azimuth : 1.06,
    elevation: _v3dClamp(overrides.elevation ?? 0.56, 0.12, 1.44),
    distance: _v3dClamp(overrides.distance ?? defaultDist, 8.0, 56.0),
    target: overrides.target
      ? { x: overrides.target.x, y: overrides.target.y, z: overrides.target.z }
      : { x: bounds.cx, y: bounds.cy, z: Math.min(H * 0.32, 4.0) },
    eye: { x: bounds.cx, y: bounds.cy + 10, z: 10 },
    fovDeg: _v3dClamp(overrides.fovDeg ?? 42, 24, 90),
    povPitch: _v3dClamp(overrides.povPitch ?? 0.05, -0.82, 0.92),
    povFovDeg: _v3dClamp(overrides.povFovDeg ?? 68, 46, 90),
    yaw: room && room.listener && Number.isFinite(room.listener.angle) ? room.listener.angle : 0,
    near: VIEW3D_NEAR_PLANE,
  };

  if (cam.mode === VIEW_MODES.POV_WALK) {
    updatePovCameraFromListener(cam, room);
  } else {
    syncOrbitCameraEye(cam);
  }
  return cam;
}

/**
 * Recompute 3D orbit camera eye position from (target, azimuth, elevation, distance).
 */
export function syncOrbitCameraEye(camera) {
  const az = Number.isFinite(camera.azimuth) ? camera.azimuth : 1.06;
  const el = _v3dClamp(camera.elevation, 0.12, 1.44);
  const dist = _v3dClamp(camera.distance, 8.0, 56.0);
  camera.azimuth = _v3dWrapAngle(az);
  camera.elevation = el;
  camera.distance = dist;

  const cosEl = Math.cos(el);
  camera.eye = {
    x: camera.target.x + dist * cosEl * Math.cos(camera.azimuth),
    y: camera.target.y + dist * cosEl * Math.sin(camera.azimuth),
    z: camera.target.z + dist * Math.sin(el),
  };
  return camera;
}

/**
 * Orbit the 3D isometric camera by delta azimuth & delta elevation (in radians).
 */
export function orbitCamera3D(camera, deltaAz, deltaEl) {
  camera.azimuth = _v3dWrapAngle((camera.azimuth || 0) + (Number.isFinite(deltaAz) ? deltaAz : 0));
  camera.elevation = _v3dClamp((camera.elevation ?? 0.56) + (Number.isFinite(deltaEl) ? deltaEl : 0), 0.12, 1.44);
  return syncOrbitCameraEye(camera);
}

/**
 * Zoom the 3D orbit camera smoothly by a multiplicative factor (or adjust POV FOV in POV mode).
 */
export function zoomCamera3D(camera, factor) {
  const f = Number.isFinite(factor) && factor > 0 ? factor : 1;
  if (camera.mode === VIEW_MODES.POV_WALK) {
    camera.povFovDeg = _v3dClamp((camera.povFovDeg || 68) * f, 46, 88);
    camera.fovDeg = camera.povFovDeg;
    return camera;
  }
  camera.distance = _v3dClamp((camera.distance || 26) * f, 8.0, 56.0);
  return syncOrbitCameraEye(camera);
}

/**
 * Synchronize 1st-Person Walkthrough POV camera directly to the active Listener pose (x, y, earHeight, yaw).
 */
export function updatePovCameraFromListener(camera, room, options = {}) {
  const H = Math.max(2.4, Number(room && room.ceilingHeight) || 8.0);
  const earZ = Math.min(H - 0.35, options.earHeight ?? VIEW3D_EAR_HEIGHT);
  const lis = (room && room.listener) || { x: WORLD_WIDTH * 0.5, y: WORLD_HEIGHT * 0.5, angle: 0 };

  const yaw = Number.isFinite(lis.angle) ? lis.angle : 0;
  const pitch = _v3dClamp(
    options.pitch !== undefined ? options.pitch : camera.povPitch ?? 0.05,
    -0.82,
    0.92
  );

  camera.mode = VIEW_MODES.POV_WALK;
  camera.yaw = yaw;
  camera.povPitch = pitch;
  camera.fovDeg = _v3dClamp(camera.povFovDeg ?? 68, 46, 90);
  camera.eye = {
    x: Number.isFinite(lis.x) ? lis.x : WORLD_WIDTH * 0.5,
    y: Number.isFinite(lis.y) ? lis.y : WORLD_HEIGHT * 0.5,
    z: earZ,
  };

  const cosP = Math.cos(pitch);
  const fx = cosP * Math.cos(yaw);
  const fy = cosP * Math.sin(yaw);
  const fz = Math.sin(pitch);

  camera.target = {
    x: camera.eye.x + fx * 6.0,
    y: camera.eye.y + fy * 6.0,
    z: camera.eye.z + fz * 6.0,
  };
  return camera;
}

/**
 * Compute orthonormal 3D camera basis matching Sonic Glass 2D plan handedness:
 * +x = East, +y = South, +z = Up => Right = normalize(WorldUp x Forward), Up = normalize(Forward x Right).
 */
export function computeCameraBasis(camera) {
  const eye = camera.eye || { x: 12, y: 20, z: 12 };
  const target = camera.target || { x: 12, y: 7.5, z: 2.5 };
  const forward = _v3dNormalize(_v3dSub(target, eye), { x: 0, y: -1, z: 0 });
  const worldUp = { x: 0, y: 0, z: 1 };

  // WorldUp x Forward preserves exact 2D plan orientation (East right when looking North; +y right when facing +x)
  let rawRight = _v3dCross(worldUp, forward);
  if (Math.hypot(rawRight.x, rawRight.y, rawRight.z) < 1e-6) {
    const az = Number.isFinite(camera.azimuth) ? camera.azimuth : 0;
    rawRight = { x: Math.sin(az), y: -Math.cos(az), z: 0 };
  }
  const right = _v3dNormalize(rawRight, { x: 1, y: 0, z: 0 });
  const up = _v3dNormalize(_v3dCross(forward, right), { x: 0, y: 0, z: 1 });
  const near = Math.max(0.05, Number(camera.near) || VIEW3D_NEAR_PLANE);

  return { eye, target, forward, right, up, near };
}

function _v3dWorldToCam(basis, pt) {
  const dx = (Number.isFinite(pt.x) ? pt.x : 0) - basis.eye.x;
  const dy = (Number.isFinite(pt.y) ? pt.y : 0) - basis.eye.y;
  const dz = (Number.isFinite(pt.z) ? pt.z : 0) - basis.eye.z;
  return {
    cx: dx * basis.right.x + dy * basis.right.y + dz * basis.right.z,
    cy: dx * basis.up.x + dy * basis.up.y + dz * basis.up.z,
    cz: dx * basis.forward.x + dy * basis.forward.y + dz * basis.forward.z,
  };
}

function _v3dViewportParams(camera, viewport) {
  const w = Math.max(100, Number(viewport && viewport.width) || 1200);
  const h = Math.max(100, Number(viewport && viewport.height) || 750);
  const centerX = Number.isFinite(viewport && viewport.centerX) ? viewport.centerX : w * 0.5;
  const centerY = Number.isFinite(viewport && viewport.centerY) ? viewport.centerY : h * 0.5;
  const fovDeg = _v3dClamp(camera.fovDeg ?? 44, 20, 105);
  const fovRad = (fovDeg * Math.PI) / 180;
  const refSize = Math.min(w * 0.86, h * 1.08);
  const focal = (refSize * 0.5) / Math.tan(fovRad * 0.5);
  return { w, h, centerX, centerY, focal };
}

function _v3dProjectCamPoint(camPt, vp, near) {
  const behind = camPt.cz < near - 1e-7;
  const safeZ = Math.max(near, camPt.cz);
  const invZ = vp.focal / safeZ;
  const x = vp.centerX + camPt.cx * invZ;
  const y = vp.centerY - camPt.cy * invZ;
  return {
    x,
    y,
    depth: camPt.cz,
    camX: camPt.cx,
    camY: camPt.cy,
    camZ: camPt.cz,
    scale: invZ,
    behind,
    visible: !behind && Number.isFinite(x) && Number.isFinite(y),
  };
}

/**
 * Project a 3D world point { x, y, z } into 2D screen pixels with singularity-safe near-plane handling.
 * Guaranteed never to return NaN or Infinity.
 */
export function projectPoint3D(camera, point, viewport = { width: 1200, height: 750 }, basisOverride = null) {
  const basis = basisOverride || computeCameraBasis(camera);
  const vp = _v3dViewportParams(camera, viewport);
  const camPt = _v3dWorldToCam(basis, point || { x: 0, y: 0, z: 0 });
  return _v3dProjectCamPoint(camPt, vp, basis.near);
}

/**
 * Clip a 3D line segment [pA, pB] against the camera near plane (camZ >= near).
 * Returns null if wholly behind the camera, or { a, b, avgDepth } in camera space + projected screen points.
 */
export function clipSegment3DToNearPlane(camera, pA, pB, viewport = { width: 1200, height: 750 }, basisOverride = null) {
  const basis = basisOverride || computeCameraBasis(camera);
  const vp = _v3dViewportParams(camera, viewport);
  const near = basis.near;

  let a = _v3dWorldToCam(basis, pA);
  let b = _v3dWorldToCam(basis, pB);

  const aIn = a.cz >= near;
  const bIn = b.cz >= near;
  if (!aIn && !bIn) return null;

  if (!aIn && bIn) {
    const denom = b.cz - a.cz;
    const t = Math.abs(denom) > 1e-8 ? (near - a.cz) / denom : 0;
    a = {
      cx: a.cx + (b.cx - a.cx) * t,
      cy: a.cy + (b.cy - a.cy) * t,
      cz: near,
    };
  } else if (aIn && !bIn) {
    const denom = b.cz - a.cz;
    const t = Math.abs(denom) > 1e-8 ? (near - a.cz) / denom : 1;
    b = {
      cx: a.cx + (b.cx - a.cx) * t,
      cy: a.cy + (b.cy - a.cy) * t,
      cz: near,
    };
  }

  const sa = _v3dProjectCamPoint(a, vp, near);
  const sb = _v3dProjectCamPoint(b, vp, near);
  return {
    a: sa,
    b: sb,
    avgDepth: (a.cz + b.cz) * 0.5,
  };
}

/**
 * Sutherland-Hodgman clip of a 3D polygon against the camera near plane (camZ >= near).
 * Returns an array of projected screen points (empty if wholly behind near plane).
 */
export function clipPolygon3DToNearPlane(camera, poly3D, viewport = { width: 1200, height: 750 }, basisOverride = null) {
  if (!poly3D || poly3D.length < 3) return [];
  const basis = basisOverride || computeCameraBasis(camera);
  const vp = _v3dViewportParams(camera, viewport);
  const near = basis.near;

  const camPts = new Array(poly3D.length);
  for (let i = 0; i < poly3D.length; i++) {
    camPts[i] = _v3dWorldToCam(basis, poly3D[i]);
  }

  const clipped = [];
  for (let i = 0; i < camPts.length; i++) {
    const curr = camPts[i];
    const next = camPts[(i + 1) % camPts.length];
    const currIn = curr.cz >= near;
    const nextIn = next.cz >= near;

    if (currIn) {
      clipped.push(curr);
    }
    if (currIn !== nextIn) {
      const denom = next.cz - curr.cz;
      const t = Math.abs(denom) > 1e-8 ? (near - curr.cz) / denom : 0.5;
      clipped.push({
        cx: curr.cx + (next.cx - curr.cx) * t,
        cy: curr.cy + (next.cy - curr.cy) * t,
        cz: near,
      });
    }
  }

  if (clipped.length < 3) return [];
  const projected = new Array(clipped.length);
  for (let i = 0; i < clipped.length; i++) {
    projected[i] = _v3dProjectCamPoint(clipped[i], vp, near);
  }
  return projected;
}

/**
 * Extrude active room walls, Gothic/concrete piers, stepped Schroeder QRD-N well blocks,
 * curved acoustic arcs/shells, floor slab, and translucent vaulted/domed/flat ceiling canopy into 3D geometry.
 */
export function buildRoom3DGeometry(room, options = {}) {
  const walls = options.wallsOverride || (room && room.walls) || [];
  const H = Math.max(2.4, Number(room && room.ceilingHeight) || 8.0);
  const bounds = _v3dComputeRoomBounds(room);

  // 1. Floor & Ceiling Footprint + Interior Pillars
  let floorPolygon = null;
  const pillars = [];
  const outerWallIds = new Set();
  const pillarWallIds = new Set();

  if (room && room.ellipse) {
    const { cx, cy, rx, ry } = room.ellipse;
    const segs = 48;
    floorPolygon = [];
    for (let i = 0; i < segs; i++) {
      const theta = (i / segs) * Math.PI * 2;
      floorPolygon.push({
        x: cx + rx * Math.cos(theta),
        y: cy + ry * Math.sin(theta),
        z: 0,
      });
    }
    for (let i = 0; i < walls.length; i++) {
      if (!walls[i].isTreatment && !walls[i].rayIgnore) {
        outerWallIds.add(walls[i].id);
      }
    }
  } else {
    const loops = _v3dExtractClosedLoops(walls);
    if (loops.length > 0 && loops[0].area > 18) {
      floorPolygon = loops[0].points.map((p) => ({ x: p.x, y: p.y, z: 0 }));
      for (const w of loops[0].walls) outerWallIds.add(w.id);

      // Smaller closed loops are interior structural pillars (e.g., Cathedral piers, Atrium cores)
      for (let li = 1; li < loops.length; li++) {
        const lp = loops[li];
        if (lp.area >= 0.08 && lp.area <= 14.0 && lp.points.length >= 3) {
          let pcx = 0;
          let pcy = 0;
          for (const pt of lp.points) {
            pcx += pt.x;
            pcy += pt.y;
          }
          pcx /= lp.points.length;
          pcy /= lp.points.length;
          const matId = (lp.walls[0] && lp.walls[0].material) || 'marble';
          for (const w of lp.walls) pillarWallIds.add(w.id);
          pillars.push({
            id: `pillar_${li}`,
            cx: pcx,
            cy: pcy,
            height: H,
            material: matId,
            basePolygon: lp.points.map((p) => ({ x: p.x, y: p.y, z: 0 })),
            topPolygon: lp.points.map((p) => ({ x: p.x, y: p.y, z: H })),
          });
        }
      }
    } else {
      floorPolygon = [
        { x: bounds.minX, y: bounds.minY, z: 0 },
        { x: bounds.maxX, y: bounds.minY, z: 0 },
        { x: bounds.maxX, y: bounds.maxY, z: 0 },
        { x: bounds.minX, y: bounds.maxY, z: 0 },
      ];
    }
  }

  const ceilingPolygon = floorPolygon.map((p) => ({ x: p.x, y: p.y, z: H }));

  // 2. Extrude Walls, Treatments, Curved Shells & Stepped Schroeder QRD-N Blocks
  const wallQuads = [];
  const qrdBlocks = [];
  const curvedArcs = [];

  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (!w) continue;
    const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
    if (!Number.isFinite(len) || len < 1e-4) continue;

    const hr = _v3dClamp(w.heightRatio ?? 1.0, 0.12, 1.0);
    let z0 = 0;
    let z1 = H * hr;
    if (w.isTreatment && (w.material === 'velvet' || w.material === 'foam') && hr < 0.55) {
      z0 = Math.min(H * 0.22, Math.max(0.4, (H - H * hr) * 0.35));
      z1 = Math.min(H, z0 + H * hr);
    }
    z0 = _v3dClamp(z0, 0, H);
    z1 = _v3dClamp(z1, z0 + 0.1, H);

    const mx = (w.x1 + w.x2) * 0.5;
    const my = (w.y1 + w.y2) * 0.5;
    let nx = -(w.y2 - w.y1) / len;
    let ny = (w.x2 - w.x1) / len;
    // Orient normal outward from room center for exterior cutaway detection
    const toCenterDot = (bounds.cx - mx) * nx + (bounds.cy - my) * ny;
    const outNx = toCenterDot > 0 ? -nx : nx;
    const outNy = toCenterDot > 0 ? -ny : ny;

    // Specialized 3D stepped well block for Schroeder QRD-N diffuser
    if (w.primitiveType === 'qrd') {
      if (w.qrdRole === 'well' && w.qrdWellBlock) {
        const blk = w.qrdWellBlock;
        const c0 = {
          x: blk.ox + blk.tx * blk.u0 + blk.nx * blk.frontOffset,
          y: blk.oy + blk.ty * blk.u0 + blk.ny * blk.frontOffset,
        };
        const c1 = {
          x: blk.ox + blk.tx * blk.u1 + blk.nx * blk.frontOffset,
          y: blk.oy + blk.ty * blk.u1 + blk.ny * blk.frontOffset,
        };
        const c2 = {
          x: blk.ox + blk.tx * blk.u1 + blk.nx * blk.backOffset,
          y: blk.oy + blk.ty * blk.u1 + blk.ny * blk.backOffset,
        };
        const c3 = {
          x: blk.ox + blk.tx * blk.u0 + blk.nx * blk.backOffset,
          y: blk.oy + blk.ty * blk.u0 + blk.ny * blk.backOffset,
        };
        const block = {
          id: w.id,
          groupId: w.groupId,
          material: w.material || 'oak',
          wellIndex: w.wellIndex ?? 0,
          residue: w.residue ?? 0,
          z0,
          z1,
          cx: (c0.x + c1.x + c2.x + c3.x) * 0.25,
          cy: (c0.y + c1.y + c2.y + c3.y) * 0.25,
          cz: (z0 + z1) * 0.5,
          faces: [
            // Front well face
            {
              kind: 'qrd-front',
              quad: [
                { x: c0.x, y: c0.y, z: z0 },
                { x: c1.x, y: c1.y, z: z0 },
                { x: c1.x, y: c1.y, z: z1 },
                { x: c0.x, y: c0.y, z: z1 },
              ],
              normal: { x: blk.nx, y: blk.ny, z: 0 },
            },
            // Top cap
            {
              kind: 'qrd-top',
              quad: [
                { x: c0.x, y: c0.y, z: z1 },
                { x: c1.x, y: c1.y, z: z1 },
                { x: c2.x, y: c2.y, z: z1 },
                { x: c3.x, y: c3.y, z: z1 },
              ],
              normal: { x: 0, y: 0, z: 1 },
            },
          ],
        };
        qrdBlocks.push(block);
        continue;
      }
      if (w.qrdRole === 'aperture') {
        // Store subtle aperture frame quad (wireframe only)
        wallQuads.push({
          id: w.id,
          material: w.material || 'oak',
          isOuter: false,
          isPillar: false,
          isTreatment: true,
          isQrdAperture: true,
          isCurved: false,
          length: len,
          z0,
          z1,
          center: { x: mx, y: my, z: (z0 + z1) * 0.5 },
          outwardNormal: { x: outNx, y: outNy, z: 0 },
          quad: [
            { x: w.x1, y: w.y1, z: z0 },
            { x: w.x2, y: w.y2, z: z0 },
            { x: w.x2, y: w.y2, z: z1 },
            { x: w.x1, y: w.y1, z: z1 },
          ],
        });
        continue;
      }
      // QRD backing & septa fins render cleanly as extruded walls
    }

    const isOuter = outerWallIds.has(w.id);
    const isPillar = pillarWallIds.has(w.id);
    const isCurved = w.primitiveType === 'arc';

    const quadObj = {
      id: w.id,
      groupId: w.groupId || null,
      material: w.material || 'concrete',
      isOuter,
      isPillar,
      isTreatment: Boolean(w.isTreatment),
      isQrdPart: w.primitiveType === 'qrd',
      isQrdAperture: false,
      isCurved,
      curvatureType: w.arcMeta ? w.arcMeta.curvatureType : null,
      length: len,
      z0,
      z1,
      center: { x: mx, y: my, z: (z0 + z1) * 0.5 },
      outwardNormal: { x: outNx, y: outNy, z: 0 },
      quad: [
        { x: w.x1, y: w.y1, z: z0 },
        { x: w.x2, y: w.y2, z: z0 },
        { x: w.x2, y: w.y2, z: z1 },
        { x: w.x1, y: w.y1, z: z1 },
      ],
    };

    wallQuads.push(quadObj);
    if (isCurved) curvedArcs.push(quadObj);
  }

  // 3. Vaulted / Domed / Coffered Translucent Ceiling Canopy Ribs at height H
  const ceilingRibs = [];
  let ceilingStyle = 'flat';

  if (room && room.id === 'cathedral') {
    ceilingStyle = 'vaulted';
    const bayXs = [4.0, 6.2, 10.2, 14.2, 17.5];
    const yNorth = bounds.minY;
    const ySouth = bounds.maxY;
    const yMid = bounds.cy;
    const springZ = H * 0.78;
    for (let i = 0; i < bayXs.length; i++) {
      const bx = bayXs[i];
      // Pointed Gothic transverse arch peaking cleanly at z = H
      const arch = [];
      const steps = 10;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const y = yNorth + (ySouth - yNorth) * u;
        const distFromCenter = Math.abs(u - 0.5) * 2; // 0 at apex, 1 at wall
        const z = springZ + (H - springZ) * Math.pow(1 - distFromCenter, 0.72);
        arch.push({ x: bx, y, z: _v3dClamp(z, 0, H) });
      }
      ceilingRibs.push(arch);
    }
    // Central nave ridge beam at z = H
    ceilingRibs.push([
      { x: bounds.minX, y: yMid, z: H },
      { x: bounds.maxX - 1.5, y: yMid, z: H },
    ]);
  } else if (room && room.ellipse) {
    ceilingStyle = 'dome';
    const { cx, cy, rx, ry } = room.ellipse;
    const springZ = H * 0.76;
    // 8 elliptical dome meridian ribs meeting at the oculus (z = H)
    for (let k = 0; k < 8; k++) {
      const theta = (k / 8) * Math.PI * 2;
      const rib = [];
      for (let s = 0; s <= 8; s++) {
        const u = s / 8; // 0 = perimeter, 1 = oculus
        const rFrac = 1 - u * 0.85;
        const z = springZ + (H - springZ) * Math.sin(u * Math.PI * 0.5);
        rib.push({
          x: cx + rx * rFrac * Math.cos(theta),
          y: cy + ry * rFrac * Math.sin(theta),
          z: _v3dClamp(z, 0, H),
        });
      }
      ceilingRibs.push(rib);
    }
    // Oculus halo ring at z = H
    const oculus = [];
    for (let s = 0; s <= 24; s++) {
      const a = (s / 24) * Math.PI * 2;
      oculus.push({
        x: cx + rx * 0.16 * Math.cos(a),
        y: cy + ry * 0.16 * Math.sin(a),
        z: H,
      });
    }
    ceilingRibs.push(oculus);
  } else {
    ceilingStyle = room && room.id === 'atrium' ? 'skylight' : 'coffered';
    // Architectural transverse ceiling acoustic beams at z = H
    const cols = 4;
    for (let c = 1; c < cols; c++) {
      const bx = bounds.minX + (bounds.width * c) / cols;
      ceilingRibs.push([
        { x: bx, y: bounds.minY, z: H },
        { x: bx, y: bounds.maxY, z: H },
      ]);
    }
    const rows = 2;
    for (let r = 1; r < rows; r++) {
      const by = bounds.minY + (bounds.height * r) / rows;
      ceilingRibs.push([
        { x: bounds.minX, y: by, z: H },
        { x: bounds.maxX, y: by, z: H },
      ]);
    }
  }

  return {
    bounds,
    ceilingHeight: H,
    ceilingStyle,
    floorPolygon,
    ceilingPolygon,
    walls: wallQuads,
    pillars,
    qrdBlocks,
    curvedArcs,
    ceilingRibs,
  };
}

/**
 * Compute true 3D elevation height z (in meters, strictly within [0.25, H - 0.25]) for a source.
 */
export function computeSourceHeight3D(room, source, elevationDegOverride = null) {
  const H = Math.max(2.4, Number(room && room.ceilingHeight) || 8.0);
  const earZ = Math.min(H - 0.35, VIEW3D_EAR_HEIGHT);
  const lis = (room && room.listener) || { x: WORLD_WIDTH * 0.5, y: WORLD_HEIGHT * 0.5 };
  const src = source || (room && room.source) || { x: 6, y: 7.5 };

  const rawEl =
    elevationDegOverride !== null && Number.isFinite(elevationDegOverride)
      ? elevationDegOverride
      : typeof src.elevationDeg === 'number' && Number.isFinite(src.elevationDeg)
        ? src.elevationDeg
        : room && typeof room.sourceElevationDeg === 'number'
          ? room.sourceElevationDeg
          : 0;
  const elDeg = _v3dClamp(rawEl, -45, 75);
  const elRad = (elDeg * Math.PI) / 180;
  const horizDist = Math.hypot((lis.x || 0) - (src.x || 0), (lis.y || 0) - (src.y || 0));
  const effSpan = Math.max(1.2, Math.min(horizDist, 5.0));
  return _v3dClamp(earZ + effSpan * Math.tan(elRad), 0.25, H - 0.25);
}

/**
 * Classify a 3D acoustic ray by arrival time:
 * - 'direct' -> white / electric cyan
 * - 'early'  -> luminous gold (< 80 ms)
 * - 'late'   -> luminous violet (>= 80 ms)
 */
export function classifyRayArrival(path, directDelayMs = 0) {
  if (!path || path.order === 0 || path.surfaceType === 'direct') {
    return {
      arrivalClass: 'direct',
      colorRgb: [224, 252, 255],
      accentRgb: [56, 226, 255],
    };
  }
  const relMs = Math.max(0, (Number(path.delayMs) || 0) - (Number(directDelayMs) || 0));
  if (relMs < VIEW3D_EARLY_THRESHOLD_MS) {
    return {
      arrivalClass: 'early',
      colorRgb: [251, 191, 36],
      accentRgb: [253, 224, 71],
    };
  }
  return {
    arrivalClass: 'late',
    colorRgb: [167, 139, 250],
    accentRgb: [192, 132, 252],
  };
}

function _v3dPolylineLength3D(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
  }
  return total;
}

/**
 * Sample an exact 3D coordinate & unit tangent along a 3D polyline at physical distance `distMeters`.
 */
export function samplePolyline3DAtDistance(points3D, distMeters) {
  if (!points3D || points3D.length < 2 || !Number.isFinite(distMeters) || distMeters < 0) {
    return null;
  }
  let acc = 0;
  for (let i = 1; i < points3D.length; i++) {
    const a = points3D[i - 1];
    const b = points3D[i];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (segLen < 1e-6) continue;
    if (distMeters <= acc + segLen) {
      const t = (distMeters - acc) / segLen;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        tx: (b.x - a.x) / segLen,
        ty: (b.y - a.y) / segLen,
        tz: (b.z - a.z) / segLen,
        segmentIndex: i - 1,
      };
    }
    acc += segLen;
  }
  return null;
}

/**
 * Build true 3D specular & floor/ceiling acoustic ray trajectories from a room + raytracer result.
 * Guarantees every 3D ray vertex z-coordinate lies strictly within [0, ceilingHeight], with:
 * - Exact floor specular reflection vertex at z = 0
 * - Exact ceiling canopy specular reflection vertex at z = H
 * - Synthesized 2nd-order wall+ceiling and wall+floor canopy bounces for rich 3D architectural volume
 */
export function build3DAcousticPaths(room, rayResult, options = {}) {
  const H = Math.max(2.4, Number(room && room.ceilingHeight) || 8.0);
  const earZ = Math.min(H - 0.35, options.earHeight ?? VIEW3D_EAR_HEIGHT);
  const src = (room && room.source) || { x: 6, y: 7.5 };
  const lis = (room && room.listener) || { x: 16, y: 7.5 };

  const sourceZ =
    rayResult && Number.isFinite(rayResult.sourceHeight)
      ? _v3dClamp(rayResult.sourceHeight, 0.25, H - 0.25)
      : computeSourceHeight3D(room, src, options.sourceElevationDeg ?? null);

  const rawPaths =
    (rayResult && Array.isArray(rayResult.allEarlyPaths) && rayResult.allEarlyPaths.length > 0
      ? rayResult.allEarlyPaths
      : rayResult && Array.isArray(rayResult.visualPaths)
        ? rayResult.visualPaths
        : []) || [];

  let directDelayMs = 0;
  for (let i = 0; i < rawPaths.length; i++) {
    if (rawPaths[i].order === 0 || rawPaths[i].surfaceType === 'direct') {
      directDelayMs = Number(rawPaths[i].delayMs) || 0;
      break;
    }
  }

  const maxVisualPaths = options.maxPaths ?? 56;
  const paths3D = [];
  let hasFloor = false;
  let hasCeiling = false;
  const firstOrderWalls = [];

  for (let i = 0; i < rawPaths.length; i++) {
    const p = rawPaths[i];
    if (!p || !p.points || p.points.length < 2) continue;

    // Preserve direct, floor, ceiling always; cap dense wall paths cleanly
    const isEssential = p.order === 0 || p.surfaceType === 'floor' || p.surfaceType === 'ceiling';
    if (!isEssential && paths3D.length >= maxVisualPaths) continue;

    let points3D = null;
    const bouncePoints = [];

    if (p.order === 0 || p.surfaceType === 'direct') {
      const p0 = p.points[0];
      const p1 = p.points[p.points.length - 1];
      points3D = [
        { x: p0.x, y: p0.y, z: sourceZ },
        { x: p1.x, y: p1.y, z: earZ },
      ];
    } else if (p.surfaceType === 'floor') {
      hasFloor = true;
      const p0 = p.points[0];
      const p1 = p.points[p.points.length - 1];
      // Exact mirror reflection on floor z = 0: t = zS / (zS + zL)
      const tFloor = sourceZ / Math.max(1e-5, sourceZ + earZ);
      const fx = p0.x + (p1.x - p0.x) * tFloor;
      const fy = p0.y + (p1.y - p0.y) * tFloor;
      points3D = [
        { x: p0.x, y: p0.y, z: sourceZ },
        { x: fx, y: fy, z: 0 },
        { x: p1.x, y: p1.y, z: earZ },
      ];
      bouncePoints.push({ x: fx, y: fy, z: 0, kind: 'floor' });
    } else if (p.surfaceType === 'ceiling') {
      hasCeiling = true;
      const p0 = p.points[0];
      const p1 = p.points[p.points.length - 1];
      // Exact mirror reflection on ceiling z = H: t = (H - zS) / ((H - zS) + (H - zL))
      const denom = Math.max(1e-5, (H - sourceZ) + (H - earZ));
      const tCeil = (H - sourceZ) / denom;
      const cx = p0.x + (p1.x - p0.x) * tCeil;
      const cy = p0.y + (p1.y - p0.y) * tCeil;
      points3D = [
        { x: p0.x, y: p0.y, z: sourceZ },
        { x: cx, y: cy, z: H },
        { x: p1.x, y: p1.y, z: earZ },
      ];
      bouncePoints.push({ x: cx, y: cy, z: H, kind: 'ceiling' });
    } else {
      // Wall or QRD-diffused specular reflection: interpolate z smoothly along cumulative 2D distance
      const cum = new Float64Array(p.points.length);
      let total2D = 0;
      for (let k = 1; k < p.points.length; k++) {
        total2D += Math.hypot(p.points[k].x - p.points[k - 1].x, p.points[k].y - p.points[k - 1].y);
        cum[k] = total2D;
      }
      const denom = Math.max(1e-5, total2D);
      points3D = new Array(p.points.length);
      for (let k = 0; k < p.points.length; k++) {
        const frac = cum[k] / denom;
        const z = _v3dClamp(sourceZ + (earZ - sourceZ) * frac, 0, H);
        points3D[k] = { x: p.points[k].x, y: p.points[k].y, z };
        if (k > 0 && k < p.points.length - 1) {
          bouncePoints.push({
            x: p.points[k].x,
            y: p.points[k].y,
            z,
            kind: p.isDiffused ? 'qrd' : 'wall',
          });
        }
      }
      if (p.order === 1 && !p.isDiffused && p.points.length === 3 && firstOrderWalls.length < 6) {
        firstOrderWalls.push({ p, total2D });
      }
    }

    const dist3D = _v3dPolylineLength3D(points3D);
    const delayMs = Number.isFinite(p.delayMs) ? p.delayMs : (dist3D / SPEED_OF_SOUND) * 1000;
    const cls = classifyRayArrival({ ...p, delayMs }, directDelayMs);

    paths3D.push({
      points3D,
      bouncePoints,
      order: p.order ?? 1,
      surfaceType: p.surfaceType || 'wall',
      isDiffused: Boolean(p.isDiffused),
      occluded: Boolean(p.occluded),
      energy: Number.isFinite(p.energy) ? p.energy : 0.05,
      distance3D: dist3D,
      delayMs,
      relativeDelayMs: Math.max(0, delayMs - directDelayMs),
      arrivalClass: cls.arrivalClass,
      colorRgb: cls.colorRgb,
      accentRgb: cls.accentRgb,
    });
  }

  // Guarantee exact floor (z=0) & ceiling (z=H) specular paths exist even if rayResult omitted them
  if (!hasFloor) {
    const tFloor = sourceZ / Math.max(1e-5, sourceZ + earZ);
    const fx = src.x + (lis.x - src.x) * tFloor;
    const fy = src.y + (lis.y - src.y) * tFloor;
    const pts = [
      { x: src.x, y: src.y, z: sourceZ },
      { x: fx, y: fy, z: 0 },
      { x: lis.x, y: lis.y, z: earZ },
    ];
    const dist3D = _v3dPolylineLength3D(pts);
    const delayMs = (dist3D / SPEED_OF_SOUND) * 1000;
    const cls = classifyRayArrival({ order: 1, surfaceType: 'floor', delayMs }, directDelayMs);
    paths3D.push({
      points3D: pts,
      bouncePoints: [{ x: fx, y: fy, z: 0, kind: 'floor' }],
      order: 1,
      surfaceType: 'floor',
      isDiffused: false,
      occluded: false,
      energy: 0.14,
      distance3D: dist3D,
      delayMs,
      relativeDelayMs: Math.max(0, delayMs - directDelayMs),
      arrivalClass: cls.arrivalClass,
      colorRgb: cls.colorRgb,
      accentRgb: cls.accentRgb,
    });
  }

  if (!hasCeiling) {
    const tCeil = (H - sourceZ) / Math.max(1e-5, (H - sourceZ) + (H - earZ));
    const cx = src.x + (lis.x - src.x) * tCeil;
    const cy = src.y + (lis.y - src.y) * tCeil;
    const pts = [
      { x: src.x, y: src.y, z: sourceZ },
      { x: cx, y: cy, z: H },
      { x: lis.x, y: lis.y, z: earZ },
    ];
    const dist3D = _v3dPolylineLength3D(pts);
    const delayMs = (dist3D / SPEED_OF_SOUND) * 1000;
    const cls = classifyRayArrival({ order: 1, surfaceType: 'ceiling', delayMs }, directDelayMs);
    paths3D.push({
      points3D: pts,
      bouncePoints: [{ x: cx, y: cy, z: H, kind: 'ceiling' }],
      order: 1,
      surfaceType: 'ceiling',
      isDiffused: false,
      occluded: false,
      energy: 0.12,
      distance3D: dist3D,
      delayMs,
      relativeDelayMs: Math.max(0, delayMs - directDelayMs),
      arrivalClass: cls.arrivalClass,
      colorRgb: cls.colorRgb,
      accentRgb: cls.accentRgb,
    });
  }

  // Synthesize true 2nd-order 3D Wall + Ceiling Canopy & Wall + Floor bounces from strongest 1st-order walls
  const canopyCount = Math.min(4, firstOrderWalls.length);
  for (let i = 0; i < canopyCount; i++) {
    const { p, total2D } = firstOrderWalls[i];
    const p0 = p.points[0];
    const pW = p.points[1];
    const pL = p.points[2];
    const d1 = Math.hypot(pW.x - p0.x, pW.y - p0.y);
    const d2 = Math.hypot(pL.x - pW.x, pL.y - pW.y);
    if (d1 < 0.2 || d2 < 0.2 || total2D < 0.5) continue;

    const uWall = d1 / total2D;
    // Unfolded mirror reflection off ceiling z = H
    const uCeil = (H - sourceZ) / Math.max(1e-5, (H - sourceZ) + (H - earZ));
    const ceilPos2D =
      uCeil <= uWall
        ? {
            x: p0.x + (pW.x - p0.x) * (uCeil / Math.max(1e-5, uWall)),
            y: p0.y + (pW.y - p0.y) * (uCeil / Math.max(1e-5, uWall)),
          }
        : {
            x: pW.x + (pL.x - pW.x) * ((uCeil - uWall) / Math.max(1e-5, 1 - uWall)),
            y: pW.y + (pL.y - pW.y) * ((uCeil - uWall) / Math.max(1e-5, 1 - uWall)),
          };

    const zUnfoldedWall = sourceZ + (2 * H - earZ - sourceZ) * uWall;
    const zWall = _v3dClamp(zUnfoldedWall <= H ? zUnfoldedWall : 2 * H - zUnfoldedWall, 0, H);

    const ptsCeil =
      uCeil <= uWall
        ? [
            { x: p0.x, y: p0.y, z: sourceZ },
            { x: ceilPos2D.x, y: ceilPos2D.y, z: H },
            { x: pW.x, y: pW.y, z: zWall },
            { x: pL.x, y: pL.y, z: earZ },
          ]
        : [
            { x: p0.x, y: p0.y, z: sourceZ },
            { x: pW.x, y: pW.y, z: zWall },
            { x: ceilPos2D.x, y: ceilPos2D.y, z: H },
            { x: pL.x, y: pL.y, z: earZ },
          ];
    const distC = _v3dPolylineLength3D(ptsCeil);
    const delayC = (distC / SPEED_OF_SOUND) * 1000;
    const clsC = classifyRayArrival({ order: 2, surfaceType: 'wall-ceiling', delayMs: delayC }, directDelayMs);
    paths3D.push({
      points3D: ptsCeil,
      bouncePoints: [
        { x: ceilPos2D.x, y: ceilPos2D.y, z: H, kind: 'ceiling' },
        { x: pW.x, y: pW.y, z: zWall, kind: 'wall' },
      ],
      order: 2,
      surfaceType: 'wall-ceiling',
      isDiffused: false,
      occluded: false,
      energy: Math.max(0.015, (p.energy || 0.06) * 0.52),
      distance3D: distC,
      delayMs: delayC,
      relativeDelayMs: Math.max(0, delayC - directDelayMs),
      arrivalClass: clsC.arrivalClass,
      colorRgb: clsC.colorRgb,
      accentRgb: clsC.accentRgb,
    });

    // Also add 2 Wall + Floor bounces for rich lower-hemisphere spatial reflection geometry
    if (i < 2) {
      const uFloor = sourceZ / Math.max(1e-5, sourceZ + earZ);
      const floorPos2D =
        uFloor <= uWall
          ? {
              x: p0.x + (pW.x - p0.x) * (uFloor / Math.max(1e-5, uWall)),
              y: p0.y + (pW.y - p0.y) * (uFloor / Math.max(1e-5, uWall)),
            }
          : {
              x: pW.x + (pL.x - pW.x) * ((uFloor - uWall) / Math.max(1e-5, 1 - uWall)),
              y: pW.y + (pL.y - pW.y) * ((uFloor - uWall) / Math.max(1e-5, 1 - uWall)),
            };
      const zUnfoldedFloor = sourceZ - (sourceZ + earZ) * uWall;
      const zWallF = _v3dClamp(Math.abs(zUnfoldedFloor), 0, H);
      const ptsFloor =
        uFloor <= uWall
          ? [
              { x: p0.x, y: p0.y, z: sourceZ },
              { x: floorPos2D.x, y: floorPos2D.y, z: 0 },
              { x: pW.x, y: pW.y, z: zWallF },
              { x: pL.x, y: pL.y, z: earZ },
            ]
          : [
              { x: p0.x, y: p0.y, z: sourceZ },
              { x: pW.x, y: pW.y, z: zWallF },
              { x: floorPos2D.x, y: floorPos2D.y, z: 0 },
              { x: pL.x, y: pL.y, z: earZ },
            ];
      const distF = _v3dPolylineLength3D(ptsFloor);
      const delayF = (distF / SPEED_OF_SOUND) * 1000;
      const clsF = classifyRayArrival({ order: 2, surfaceType: 'wall-floor', delayMs: delayF }, directDelayMs);
      paths3D.push({
        points3D: ptsFloor,
        bouncePoints: [
          { x: floorPos2D.x, y: floorPos2D.y, z: 0, kind: 'floor' },
          { x: pW.x, y: pW.y, z: zWallF, kind: 'wall' },
        ],
        order: 2,
        surfaceType: 'wall-floor',
        isDiffused: false,
        occluded: false,
        energy: Math.max(0.015, (p.energy || 0.06) * 0.48),
        distance3D: distF,
        delayMs: delayF,
        relativeDelayMs: Math.max(0, delayF - directDelayMs),
        arrivalClass: clsF.arrivalClass,
        colorRgb: clsF.colorRgb,
        accentRgb: clsF.accentRgb,
      });
    }
  }

  paths3D.sort((a, b) => a.delayMs - b.delayMs);
  let maxDelayMs = directDelayMs + 40;
  for (let i = 0; i < paths3D.length; i++) {
    if (paths3D[i].delayMs > maxDelayMs) maxDelayMs = paths3D[i].delayMs;
  }

  return {
    paths3D,
    directDelayMs,
    maxDelayMs,
    sourceHeight: sourceZ,
    earHeight: earZ,
    ceilingHeight: H,
  };
}

/**
 * Draw a single textured triangle from `img` source UV coords (u0,v0)..(u2,v2) to screen coords (x0,y0)..(x2,y2)
 * using an exact 2D affine canvas transform.
 */
function _v3dDrawTexturedTriangle(ctx, img, x0, y0, x1, y1, x2, y2, u0, v0, u1, v1, u2, v2) {
  const denom = u0 * (v1 - v2) + u1 * (v2 - v0) + u2 * (v0 - v1);
  if (Math.abs(denom) < 1e-6) return;

  // Reject degenerate or wildly offscreen triangles
  const area2 = Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0));
  if (!Number.isFinite(area2) || area2 < 0.5) return;

  const a = (x0 * (v1 - v2) + x1 * (v2 - v0) + x2 * (v0 - v1)) / denom;
  const c = (x0 * (u2 - u1) + x1 * (u0 - u2) + x2 * (u1 - u0)) / denom;
  const e = (x0 * (u1 * v2 - u2 * v1) + x1 * (u2 * v0 - u0 * v2) + x2 * (u0 * v1 - u1 * v0)) / denom;

  const b = (y0 * (v1 - v2) + y1 * (v2 - v0) + y2 * (v0 - v1)) / denom;
  const d = (y0 * (u2 - u1) + y1 * (u0 - u2) + y2 * (u1 - u0)) / denom;
  const f = (y0 * (u1 * v2 - u2 * v1) + y1 * (u2 * v0 - u0 * v2) + y2 * (u0 * v1 - u1 * v0)) / denom;

  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) return;

  // Expand clip triangle slightly by 0.45px outward from centroid to prevent hairline seams between adjacent triangles
  const cx = (x0 + x1 + x2) / 3;
  const cy = (y0 + y1 + y2) / 3;
  const pad = (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const l = Math.hypot(dx, dy);
    if (l < 1e-4) return [x, y];
    return [x + (dx / l) * 0.45, y + (dy / l) * 0.45];
  };
  const [px0, py0] = pad(x0, y0);
  const [px1, py1] = pad(x1, y1);
  const [px2, py2] = pad(x2, y2);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(px0, py0);
  ctx.lineTo(px1, py1);
  ctx.lineTo(px2, py2);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/**
 * Museum-Grade 3D Isometric & POV Walkthrough Acoustic Visualizer Renderer
 */
export class AcousticView3D {
  constructor() {
    this._geomCacheKey = null;
    this._geomCache = null;
    this._rayCacheKey = null;
    this._rayCache = null;
  }

  _getGeometry(room, geometryVersion, splitCompare, wallsOverride = null) {
    const key = `${room.id || 'room'}|${geometryVersion || 0}|${splitCompare ? 1 : 0}|${room.walls.length}|${room.ceilingHeight}`;
    if (!wallsOverride && this._geomCacheKey === key && this._geomCache) {
      return this._geomCache;
    }
    const g = buildRoom3DGeometry(room, wallsOverride ? { wallsOverride } : {});
    if (!wallsOverride) {
      this._geomCacheKey = key;
      this._geomCache = g;
    }
    return g;
  }

  _getPaths3D(room, rayResult, sourceElevationDeg) {
    const rayCount = rayResult && rayResult.allEarlyPaths ? rayResult.allEarlyPaths.length : 0;
    const firstDelay = rayCount > 0 ? rayResult.allEarlyPaths[0].delayMs.toFixed(3) : '0';
    const key = `${room.id}|${room.ceilingHeight}|${room.source.x.toFixed(3)},${room.source.y.toFixed(3)}|${room.listener.x.toFixed(3)},${room.listener.y.toFixed(3)}|${sourceElevationDeg}|${rayCount}|${firstDelay}`;
    if (this._rayCacheKey === key && this._rayCache) {
      return this._rayCache;
    }
    const built = build3DAcousticPaths(room, rayResult, { sourceElevationDeg });
    this._rayCacheKey = key;
    this._rayCache = built;
    return built;
  }

  render(ctx, state, viewport, fieldCanvas = null, coverageCanvas = null) {
    const room = state.room;
    if (!room) return;

    const mode = state.viewMode === VIEW_MODES.POV_WALK ? VIEW_MODES.POV_WALK : VIEW_MODES.ISO_3D;
    const camera = state.camera3D || createCamera3D(room, mode);
    if (mode === VIEW_MODES.POV_WALK) {
      updatePovCameraFromListener(camera, room);
    } else {
      camera.mode = VIEW_MODES.ISO_3D;
      syncOrbitCameraEye(camera);
    }

    const basis = computeCameraBasis(camera);
    const vp = {
      width: viewport.width,
      height: viewport.height,
      centerX: viewport.centerX ?? viewport.width * 0.5,
      centerY: viewport.centerY ?? viewport.height * 0.5,
      safeLeft: viewport.safeLeft ?? 16,
      safeRight: viewport.safeRight ?? viewport.width - 16,
      safeTop: viewport.safeTop ?? 14,
      safeBottom: viewport.safeBottom ?? viewport.height - 14,
    };

    const geom = this._getGeometry(room, state.geometryVersion, state.splitCompare);
    const pathsData = this._getPaths3D(room, state.rayResult, state.sourceElevationDeg || 0);
    const showCeiling = state.showCeiling3D !== false;
    const showPhotons = state.showPhotons3D !== false;

    // 1. Atmospheric Obsidian 3D Backdrop
    this._drawBackdrop(ctx, vp, mode, camera);

    // 2. Translucent Architectural Floor Slab + Reference Grid + Coverage Heatmap + Live 2D FDTD Wavefield Projection
    this._drawFloorAndWavefield(ctx, camera, basis, vp, geom, fieldCanvas, state, coverageCanvas);

    // 3. Classify & Depth-Sort 3D Walls, Pillars, QRD Diffuser Blocks
    const backItems = [];
    const frontCutawayItems = [];
    this._collectWallDrawItems(geom, basis, mode, backItems, frontCutawayItems);
    backItems.sort((a, b) => b.depth - a.depth);
    frontCutawayItems.sort((a, b) => b.depth - a.depth);

    // Draw back & interior solid architecture
    for (let i = 0; i < backItems.length; i++) {
      this._draw3DSurfaceItem(ctx, camera, basis, vp, backItems[i], false);
    }

    // 4. True 3D Specular & Floor/Ceiling Acoustic Ray Ribbons + Animated Photons
    if (state.showRays) {
      this._drawSecondaryEnsembleRays3D(ctx, camera, basis, vp, room, state);
      this._drawAcousticPaths3D(ctx, camera, basis, vp, pathsData, state.animTime || 0, showPhotons, mode);
    }

    // 5. 3D Sources (S1..S6) at true elevation height z + 3D Listener Head & Look Arrow
    this._drawSourcesAndListener3D(ctx, camera, basis, vp, room, state, mode);

    // 6. Translucent Vaulted / Domed / Coffered Ceiling Canopy at height H
    if (showCeiling) {
      this._drawCeilingCanopy(ctx, camera, basis, vp, geom, mode);
    }

    // 7. In 3D Iso mode, render front-facing cutaway glass outer walls LAST so interior glows cleanly inside
    if (mode === VIEW_MODES.ISO_3D) {
      for (let i = 0; i < frontCutawayItems.length; i++) {
        this._draw3DSurfaceItem(ctx, camera, basis, vp, frontCutawayItems[i], true);
      }
    }

    // 8. Precision 3D / POV HUD Overlay (Arrival-Time Legend, Camera Telemetry / Walkthrough Compass)
    this._draw3DOverlayHUD(ctx, vp, mode, camera, room, geom, pathsData);
  }

  _drawBackdrop(ctx, vp, mode, camera) {
    const grad = ctx.createRadialGradient(
      vp.centerX,
      vp.centerY * (mode === VIEW_MODES.POV_WALK ? 0.92 : 0.88),
      Math.min(vp.width, vp.height) * 0.06,
      vp.centerX,
      vp.centerY,
      Math.max(vp.width, vp.height) * 0.78
    );
    grad.addColorStop(0, '#0d1629');
    grad.addColorStop(0.55, '#060b15');
    grad.addColorStop(1, '#020409');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, vp.width, vp.height);

    // Subtle acoustic horizon glow in POV walkthrough mode
    if (mode === VIEW_MODES.POV_WALK) {
      const pitchOffset = Math.tan(_v3dClamp(camera.povPitch || 0, -0.7, 0.7)) * vp.height * 0.42;
      const hy = vp.centerY + pitchOffset;
      const hGrad = ctx.createLinearGradient(0, hy - 90, 0, hy + 90);
      hGrad.addColorStop(0, 'rgba(56, 226, 255, 0)');
      hGrad.addColorStop(0.5, 'rgba(56, 226, 255, 0.055)');
      hGrad.addColorStop(1, 'rgba(56, 226, 255, 0)');
      ctx.fillStyle = hGrad;
      ctx.fillRect(0, hy - 90, vp.width, 180);
    }
  }

  _drawFloorAndWavefield(ctx, camera, basis, vp, geom, fieldCanvas, state, coverageCanvas = null) {
    // Translucent obsidian floor slab clipped cleanly to near plane
    const floorScreen = clipPolygon3DToNearPlane(camera, geom.floorPolygon, vp, basis);
    if (floorScreen.length >= 3) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < floorScreen.length; i++) {
        if (i === 0) ctx.moveTo(floorScreen[i].x, floorScreen[i].y);
        else ctx.lineTo(floorScreen[i].x, floorScreen[i].y);
      }
      ctx.closePath();

      const floorMat = getMaterial((state.room && state.room.floorMaterial) || 'oak');
      const [fr, fg, fb] = _v3dHexToRgb(floorMat.color);
      ctx.fillStyle = `rgba(${Math.round(fr * 0.16 + 7)}, ${Math.round(fg * 0.18 + 12)}, ${Math.round(fb * 0.2 + 22)}, 0.86)`;
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 226, 255, 0.34)';
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Clip floor acoustic grid, coverage heatmap & live FDTD wavefield projection strictly to room floor footprint!
      ctx.clip();

      // Subtle 2-meter floor blueprint gridlines at z = 0
      ctx.strokeStyle = 'rgba(110, 175, 245, 0.11)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const xStart = Math.floor(geom.bounds.minX / 2) * 2;
      const yStart = Math.floor(geom.bounds.minY / 2) * 2;
      for (let gx = xStart; gx <= geom.bounds.maxX + 0.1; gx += 2) {
        const seg = clipSegment3DToNearPlane(
          camera,
          { x: gx, y: geom.bounds.minY, z: 0 },
          { x: gx, y: geom.bounds.maxY, z: 0 },
          vp,
          basis
        );
        if (seg) {
          ctx.moveTo(seg.a.x, seg.a.y);
          ctx.lineTo(seg.b.x, seg.b.y);
        }
      }
      for (let gy = yStart; gy <= geom.bounds.maxY + 0.1; gy += 2) {
        const seg = clipSegment3DToNearPlane(
          camera,
          { x: geom.bounds.minX, y: gy, z: 0 },
          { x: geom.bounds.maxX, y: gy, z: 0 },
          vp,
          basis
        );
        if (seg) {
          ctx.moveTo(seg.a.x, seg.a.y);
          ctx.lineTo(seg.b.x, seg.b.y);
        }
      }
      ctx.stroke();

      // M19: Project Spatial Audience Coverage Heatmap (C80 / STI / SPL / EDT) onto the 3D floor plane (z = 0)
      if (state.showCoverage && coverageCanvas && coverageCanvas.width > 0 && coverageCanvas.height > 0) {
        this._projectFieldOntoFloor3D(ctx, camera, basis, vp, geom.bounds, coverageCanvas, {
          composite: 'source-over',
          alpha: 0.86,
        });
      }

      // Project LIVE 2D FDTD wavefield + caustic heatmap onto the translucent 3D floor plane (z = 0)
      if (fieldCanvas && fieldCanvas.width > 0 && fieldCanvas.height > 0 && (state.showWavefield || state.showHeatmap)) {
        this._projectFieldOntoFloor3D(ctx, camera, basis, vp, geom.bounds, fieldCanvas, {
          composite: 'screen',
          alpha: state.showCoverage ? 0.56 : 0.94,
        });
      }

      // M19: Highlight Best Seat sweet-spot floor target ring & glowing star marker in 3D
      if (state.showCoverage && state.coverageScan && state.coverageScan.bestSeat) {
        const bs = state.coverageScan.bestSeat;
        this._drawFloorRing3D(ctx, camera, basis, vp, bs.x, bs.y, 0.58, 'rgba(253, 224, 71, 0.9)');
        const projBs = projectPoint3D(camera, { x: bs.x, y: bs.y, z: 0.12 }, vp, basis);
        if (!projBs.behind) {
          ctx.save();
          ctx.fillStyle = '#fde047';
          ctx.shadowColor = 'rgba(253, 224, 71, 0.9)';
          ctx.shadowBlur = 10;
          ctx.font = '700 13px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('★', projBs.x, projBs.y);
          ctx.shadowBlur = 0;
          ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = 'rgba(254, 249, 195, 0.95)';
          ctx.fillText('BEST SEAT', projBs.x, projBs.y - 12);
          ctx.restore();
        }
      }

      // Subtle Whispering Gallery F1 / F2 golden rings on floor
      if (state.room && state.room.ellipse) {
        const e = state.room.ellipse;
        this._drawFloorRing3D(ctx, camera, basis, vp, e.cx - e.focalDist, e.cy, 0.72, 'rgba(251, 191, 36, 0.58)');
        this._drawFloorRing3D(ctx, camera, basis, vp, e.cx + e.focalDist, e.cy, 0.72, 'rgba(251, 191, 36, 0.58)');
      }

      ctx.restore();
    }
  }

  _projectFieldOntoFloor3D(ctx, camera, basis, vp, bounds, fieldCanvas, opts = {}) {
    const cols = 10;
    const rows = 6;
    const texW = fieldCanvas.width;
    const texH = fieldCanvas.height;

    const minX = Math.max(0, bounds.minX);
    const maxX = Math.min(WORLD_WIDTH, bounds.maxX);
    const minY = Math.max(0, bounds.minY);
    const maxY = Math.min(WORLD_HEIGHT, bounds.maxY);
    if (maxX <= minX || maxY <= minY) return;

    // Precompute grid vertices in camera & screen space
    const grid = new Array((rows + 1) * (cols + 1));
    for (let r = 0; r <= rows; r++) {
      const wy = minY + ((maxY - minY) * r) / rows;
      const v = (wy / WORLD_HEIGHT) * texH;
      for (let c = 0; c <= cols; c++) {
        const wx = minX + ((maxX - minX) * c) / cols;
        const u = (wx / WORLD_WIDTH) * texW;
        const proj = projectPoint3D(camera, { x: wx, y: wy, z: 0 }, vp, basis);
        grid[r * (cols + 1) + c] = { wx, wy, u, v, proj };
      }
    }

    ctx.save();
    ctx.globalCompositeOperation = opts.composite || 'screen';
    ctx.globalAlpha = opts.alpha ?? 0.94;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';

    const drawClippedTexturedTri = (a, b, c) => {
      // Fast path when all 3 vertices are cleanly in front of near plane
      if (!a.proj.behind && !b.proj.behind && !c.proj.behind) {
        _v3dDrawTexturedTriangle(
          ctx,
          fieldCanvas,
          a.proj.x,
          a.proj.y,
          b.proj.x,
          b.proj.y,
          c.proj.x,
          c.proj.y,
          a.u,
          a.v,
          b.u,
          b.v,
          c.u,
          c.v
        );
        return;
      }

      // Near-plane UV-preserving clip for POV walkthrough floor tiles right beneath the listener's feet!
      const near = basis.near;
      const verts = [a, b, c].map((pt) => ({
        cx: pt.proj.camX,
        cy: pt.proj.camY,
        cz: pt.proj.camZ,
        u: pt.u,
        v: pt.v,
      }));
      const out = [];
      for (let i = 0; i < 3; i++) {
        const cur = verts[i];
        const nxt = verts[(i + 1) % 3];
        const cIn = cur.cz >= near;
        const nIn = nxt.cz >= near;
        if (cIn) out.push(cur);
        if (cIn !== nIn) {
          const denom = nxt.cz - cur.cz;
          const t = Math.abs(denom) > 1e-8 ? (near - cur.cz) / denom : 0.5;
          out.push({
            cx: cur.cx + (nxt.cx - cur.cx) * t,
            cy: cur.cy + (nxt.cy - cur.cy) * t,
            cz: near,
            u: cur.u + (nxt.u - cur.u) * t,
            v: cur.v + (nxt.v - cur.v) * t,
          });
        }
      }
      if (out.length < 3) return;
      const vpParams = _v3dViewportParams(camera, vp);
      const sp = out.map((pt) => ({
        ..._v3dProjectCamPoint(pt, vpParams, near),
        u: pt.u,
        v: pt.v,
      }));
      for (let k = 1; k < sp.length - 1; k++) {
        _v3dDrawTexturedTriangle(
          ctx,
          fieldCanvas,
          sp[0].x,
          sp[0].y,
          sp[k].x,
          sp[k].y,
          sp[k + 1].x,
          sp[k + 1].y,
          sp[0].u,
          sp[0].v,
          sp[k].u,
          sp[k].v,
          sp[k + 1].u,
          sp[k + 1].v
        );
      }
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const g00 = grid[r * (cols + 1) + c];
        const g10 = grid[r * (cols + 1) + (c + 1)];
        const g11 = grid[(r + 1) * (cols + 1) + (c + 1)];
        const g01 = grid[(r + 1) * (cols + 1) + c];
        drawClippedTexturedTri(g00, g10, g11);
        drawClippedTexturedTri(g00, g11, g01);
      }
    }

    ctx.restore();
  }

  _drawFloorRing3D(ctx, camera, basis, vp, cx, cy, radius, strokeStyle) {
    const segs = 20;
    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const p = projectPoint3D(camera, { x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius, z: 0.02 }, vp, basis);
      if (p.behind) {
        started = false;
        continue;
      }
      if (!started) {
        ctx.moveTo(p.x, p.y);
        started = true;
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  _collectWallDrawItems(geom, basis, mode, backItems, frontCutawayItems) {
    // 1. Walls & Treatments & Curved Arcs
    for (let i = 0; i < geom.walls.length; i++) {
      const w = geom.walls[i];
      const camC = _v3dWorldToCam(basis, w.center);
      const toEye = _v3dNormalize(_v3dSub(basis.eye, w.center));
      const outwardDot = _v3dDot(w.outwardNormal, toEye);
      const isFrontCutaway = mode === VIEW_MODES.ISO_3D && w.isOuter && outwardDot > 0.14;

      const item = {
        kind: w.isQrdAperture ? 'qrd-aperture' : 'wall',
        material: w.material,
        quad: w.quad,
        normal: w.outwardNormal,
        isOuter: w.isOuter,
        isPillar: w.isPillar,
        isTreatment: w.isTreatment,
        isCurved: w.isCurved,
        depth: camC.cz,
      };
      if (isFrontCutaway) frontCutawayItems.push(item);
      else backItems.push(item);
    }

    // 2. Pillar Top Caps
    for (let i = 0; i < geom.pillars.length; i++) {
      const pil = geom.pillars[i];
      const camTop = _v3dWorldToCam(basis, { x: pil.cx, y: pil.cy, z: pil.height });
      backItems.push({
        kind: 'pillar-cap',
        material: pil.material,
        quad: pil.topPolygon,
        normal: { x: 0, y: 0, z: 1 },
        isOuter: false,
        isPillar: true,
        isTreatment: false,
        depth: camTop.cz,
      });
    }

    // 3. Stepped Schroeder QRD-N Diffuser 3D Well Blocks
    for (let i = 0; i < geom.qrdBlocks.length; i++) {
      const blk = geom.qrdBlocks[i];
      const camC = _v3dWorldToCam(basis, { x: blk.cx, y: blk.cy, z: blk.cz });
      for (let f = 0; f < blk.faces.length; f++) {
        const face = blk.faces[f];
        backItems.push({
          kind: face.kind,
          material: blk.material,
          quad: face.quad,
          normal: face.normal,
          isOuter: false,
          isPillar: false,
          isTreatment: true,
          depth: camC.cz - (face.kind === 'qrd-top' ? 0.05 : 0),
        });
      }
    }
  }

  _draw3DSurfaceItem(ctx, camera, basis, vp, item, isCutaway) {
    const pts = clipPolygon3DToNearPlane(camera, item.quad, vp, basis);
    if (pts.length < 3) return;

    const mat = getMaterial(item.material);
    const [r, g, b] = _v3dHexToRgb(mat.color);

    // Directional architectural key lighting (warm upper-west key + cool ambient fill)
    const lightDir = { x: -0.45, y: -0.52, z: 0.72 };
    const nDot = Math.abs(_v3dDot(item.normal || { x: 0, y: 0, z: 1 }, lightDir));
    const shade = 0.42 + 0.52 * nDot;

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
      else ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.closePath();

    if (item.kind === 'qrd-aperture') {
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.42)';
      ctx.lineWidth = 1.0;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      return;
    }

    const isGlass = item.material === 'glass';
    let fillAlpha = isGlass ? 0.19 : item.isTreatment ? 0.62 : item.isPillar ? 0.78 : 0.48;
    let strokeAlpha = isGlass ? 0.62 : item.isPillar ? 0.75 : 0.44;
    if (isCutaway) {
      fillAlpha = isGlass ? 0.07 : 0.11;
      strokeAlpha = 0.28;
    }

    const sr = Math.min(255, Math.round(r * shade * 0.72 + 10));
    const sg = Math.min(255, Math.round(g * shade * 0.74 + 14));
    const sb = Math.min(255, Math.round(b * shade * 0.8 + 24));

    ctx.fillStyle = `rgba(${sr}, ${sg}, ${sb}, ${fillAlpha})`;
    ctx.fill();

    // Crisp architectural silhouette edge highlight
    const er = Math.min(255, Math.round(r * 0.92 + 30));
    const eg = Math.min(255, Math.round(g * 0.92 + 34));
    const eb = Math.min(255, Math.round(b * 0.95 + 42));
    ctx.strokeStyle = `rgba(${er}, ${eg}, ${eb}, ${strokeAlpha})`;
    ctx.lineWidth = item.isPillar || item.kind === 'qrd-front' ? 1.25 : isCutaway ? 0.85 : 1.05;
    ctx.stroke();

    // Subtle glass crystalline sheen line on architectural glass walls
    if (isGlass && !isCutaway && pts.length >= 4) {
      ctx.strokeStyle = 'rgba(224, 248, 255, 0.26)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pts[0].x * 0.7 + pts[1].x * 0.3, pts[0].y * 0.7 + pts[1].y * 0.3);
      ctx.lineTo(pts[3].x * 0.3 + pts[2].x * 0.7, pts[3].y * 0.3 + pts[2].y * 0.7);
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawCeilingCanopy(ctx, camera, basis, vp, geom, mode) {
    const ceilPts = clipPolygon3DToNearPlane(camera, geom.ceilingPolygon, vp, basis);
    ctx.save();
    if (ceilPts.length >= 3) {
      ctx.beginPath();
      for (let i = 0; i < ceilPts.length; i++) {
        if (i === 0) ctx.moveTo(ceilPts[i].x, ceilPts[i].y);
        else ctx.lineTo(ceilPts[i].x, ceilPts[i].y);
      }
      ctx.closePath();
      ctx.fillStyle =
        mode === VIEW_MODES.POV_WALK
          ? 'rgba(56, 189, 248, 0.065)'
          : 'rgba(120, 185, 255, 0.045)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.28)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    // Translucent vaulted / domed / coffered ceiling canopy ribs
    ctx.strokeStyle =
      geom.ceilingStyle === 'vaulted'
        ? 'rgba(186, 224, 255, 0.28)'
        : geom.ceilingStyle === 'dome'
          ? 'rgba(226, 232, 245, 0.26)'
          : 'rgba(125, 211, 252, 0.22)';
    ctx.lineWidth = 1.05;
    for (let r = 0; r < geom.ceilingRibs.length; r++) {
      const rib = geom.ceilingRibs[r];
      ctx.beginPath();
      for (let k = 1; k < rib.length; k++) {
        const seg = clipSegment3DToNearPlane(camera, rib[k - 1], rib[k], vp, basis);
        if (!seg) continue;
        ctx.moveTo(seg.a.x, seg.a.y);
        ctx.lineTo(seg.b.x, seg.b.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawSecondaryEnsembleRays3D(ctx, camera, basis, vp, room, state) {
    const entries = state.ensembleEntries;
    if (!entries || entries.length <= 1) return;
    const selectedId = state.selectedSourceId;
    const H = Math.max(2.4, Number(room.ceilingHeight) || 8.0);
    const earZ = Math.min(H - 0.35, VIEW3D_EAR_HEIGHT);
    const lis = room.listener;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || !entry.source || entry.id === selectedId || entry.source.muted) continue;
      const src = entry.source;
      const srcZ = computeSourceHeight3D(room, src, src.elevationDeg ?? 0);
      const rgb = src.tintRgb || [56, 226, 255];

      // Direct 3D beam from secondary ensemble source to listener
      const seg = clipSegment3DToNearPlane(
        camera,
        { x: src.x, y: src.y, z: srcZ },
        { x: lis.x, y: lis.y, z: earZ },
        vp,
        basis
      );
      if (seg) {
        ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.44)`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(seg.a.x, seg.a.y);
        ctx.lineTo(seg.b.x, seg.b.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawAcousticPaths3D(ctx, camera, basis, vp, pathsData, animTime, showPhotons, mode) {
    const paths = pathsData.paths3D;
    if (!paths || paths.length === 0) return;

    // Unified physical acoustic wavefront speed for synchronized animated photon pulse beads
    const maxDist = Math.max(12, (pathsData.maxDelayMs / 1000) * SPEED_OF_SOUND);
    const visualSpeed = 16.5; // m/s (crisp slow-motion acoustic wave propagation across room)
    const cycleSec = Math.max(1.15, Math.min(2.8, maxDist / visualSpeed + 0.32));
    const waveDist1 = (((animTime || 0) % cycleSec) + cycleSec) % cycleSec * visualSpeed;
    const waveDist2 = ((((animTime || 0) + cycleSec * 0.5) % cycleSec) + cycleSec) % cycleSec * visualSpeed;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Draw late -> early -> direct so direct beam & golden early reflections stay crisp on top
    for (let i = paths.length - 1; i >= 0; i--) {
      const p = paths[i];
      const pts = p.points3D;
      if (!pts || pts.length < 2) continue;

      const [r, g, b] = p.colorRgb;
      const energyBoost = Math.min(1, Math.sqrt(p.energy) * 5.2);
      const isDirect = p.arrivalClass === 'direct';
      const isVertical =
        p.surfaceType === 'floor' ||
        p.surfaceType === 'ceiling' ||
        p.surfaceType === 'wall-ceiling' ||
        p.surfaceType === 'wall-floor';

      let alpha;
      let width;
      if (isDirect) {
        alpha = p.occluded ? 0.36 : 0.86;
        width = p.occluded ? 1.4 : 2.5;
      } else if (p.arrivalClass === 'early') {
        alpha = _v3dClamp(energyBoost * (isVertical ? 0.72 : 0.58), 0.16, 0.74);
        width = isVertical ? 1.9 : 1.55;
      } else {
        alpha = _v3dClamp(energyBoost * (isVertical ? 0.56 : 0.44), 0.12, 0.58);
        width = isVertical ? 1.5 : 1.2;
      }

      if (p.occluded || p.isDiffused) {
        ctx.setLineDash(p.occluded ? [5, 5] : [4, 3]);
      } else {
        ctx.setLineDash([]);
      }

      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let k = 1; k < pts.length; k++) {
        const seg = clipSegment3DToNearPlane(camera, pts[k - 1], pts[k], vp, basis);
        if (!seg) continue;
        ctx.moveTo(seg.a.x, seg.a.y);
        ctx.lineTo(seg.b.x, seg.b.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Luminous bounce impact markers on floor (z=0), ceiling canopy (z=H), and walls
      if (p.bouncePoints && p.bouncePoints.length > 0 && p.order <= 2) {
        for (let k = 0; k < p.bouncePoints.length; k++) {
          const bp = p.bouncePoints[k];
          const sp = projectPoint3D(camera, bp, vp, basis);
          if (!sp.visible) continue;
          const rad = bp.kind === 'floor' || bp.kind === 'ceiling' ? 3.4 : 2.3;
          ctx.fillStyle = `rgba(${p.accentRgb[0]}, ${p.accentRgb[1]}, ${p.accentRgb[2]}, ${bp.kind === 'floor' || bp.kind === 'ceiling' ? 0.86 : 0.62})`;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
          ctx.fill();

          if (bp.kind === 'floor' || bp.kind === 'ceiling') {
            ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.55)`;
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, rad + 3.5, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      // Animated glowing acoustic photon / pulse beads gliding along every 3D ray trajectory
      if (showPhotons) {
        for (const wd of [waveDist1, waveDist2]) {
          if (wd <= 0.1 || wd >= p.distance3D) continue;
          const head = samplePolyline3DAtDistance(pts, wd);
          if (!head) continue;
          const tailDist = Math.max(0, wd - 1.15);
          const tail = samplePolyline3DAtDistance(pts, tailDist);

          const headProj = projectPoint3D(camera, head, vp, basis);
          if (!headProj.visible) continue;

          // Comet streak behind photon bead
          if (tail) {
            const cometSeg = clipSegment3DToNearPlane(camera, tail, head, vp, basis);
            if (cometSeg) {
              ctx.strokeStyle = `rgba(${p.accentRgb[0]}, ${p.accentRgb[1]}, ${p.accentRgb[2]}, ${isDirect ? 0.92 : 0.72})`;
              ctx.lineWidth = isDirect ? 3.0 : 2.1;
              ctx.beginPath();
              ctx.moveTo(cometSeg.a.x, cometSeg.a.y);
              ctx.lineTo(cometSeg.b.x, cometSeg.b.y);
              ctx.stroke();
            }
          }

          // Glowing photon core
          const beadR = _v3dClamp(
            (isDirect ? 4.2 : p.arrivalClass === 'early' ? 3.4 : 2.8) * (mode === VIEW_MODES.POV_WALK ? Math.min(1.8, 7.5 / Math.max(1.5, headProj.depth)) : 1),
            2.1,
            6.8
          );
          const halo = ctx.createRadialGradient(headProj.x, headProj.y, 0.5, headProj.x, headProj.y, beadR * 2.4);
          halo.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
          halo.addColorStop(0.45, `rgba(${p.accentRgb[0]}, ${p.accentRgb[1]}, ${p.accentRgb[2]}, 0.72)`);
          halo.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(headProj.x, headProj.y, beadR * 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.restore();
  }

  _drawSourcesAndListener3D(ctx, camera, basis, vp, room, state, mode) {
    const H = Math.max(2.4, Number(room.ceilingHeight) || 8.0);
    const earZ = Math.min(H - 0.35, VIEW3D_EAR_HEIGHT);
    const sources = state.sources && state.sources.length > 0
      ? state.sources
      : [
          {
            id: 'S1',
            badge: 'S1',
            x: room.source.x,
            y: room.source.y,
            elevationDeg: state.sourceElevationDeg || 0,
            color: '#38e2ff',
            core: '#e0fcff',
            tintRgb: [56, 226, 255],
            muted: false,
          },
        ];

    const entities = [];
    const selectedId = state.selectedSourceId || sources[0].id;

    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const z = computeSourceHeight3D(
        room,
        s,
        sources.length === 1 ? state.sourceElevationDeg ?? s.elevationDeg ?? 0 : s.elevationDeg ?? 0
      );
      const proj = projectPoint3D(camera, { x: s.x, y: s.y, z }, vp, basis);
      entities.push({
        type: 'source',
        source: s,
        z,
        isSelected: s.id === selectedId,
        depth: proj.depth,
      });
    }

    // In 3D Iso mode, render the 3D Listener head + look arrow; in POV mode camera IS the listener eye!
    if (mode !== VIEW_MODES.POV_WALK && room.listener) {
      const lp = projectPoint3D(camera, { x: room.listener.x, y: room.listener.y, z: earZ }, vp, basis);
      entities.push({
        type: 'listener',
        listener: room.listener,
        z: earZ,
        depth: lp.depth,
      });
    }

    entities.sort((a, b) => b.depth - a.depth);

    for (let i = 0; i < entities.length; i++) {
      const ent = entities[i];
      if (ent.type === 'source') {
        this._drawSingleSource3D(ctx, camera, basis, vp, ent.source, ent.z, ent.isSelected, state, sources.length > 1);
      } else {
        this._drawListener3D(ctx, camera, basis, vp, ent.listener, ent.z);
      }
    }
  }

  _drawSingleSource3D(ctx, camera, basis, vp, src, z, isSelected, state, isEnsemble) {
    const pos3D = { x: src.x, y: src.y, z };
    const floor3D = { x: src.x, y: src.y, z: 0 };
    const sp = projectPoint3D(camera, pos3D, vp, basis);
    const fp = projectPoint3D(camera, floor3D, vp, basis);
    const rgb = src.tintRgb || [56, 226, 255];
    const color = src.color || '#38e2ff';
    const muted = Boolean(src.muted);

    ctx.save();
    // Vertical elevation stalk from floor (z=0) to source true elevation z
    const stalk = clipSegment3DToNearPlane(camera, floor3D, pos3D, vp, basis);
    if (stalk) {
      ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${muted ? 0.2 : 0.45})`;
      ctx.lineWidth = isSelected ? 1.5 : 1.1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(stalk.a.x, stalk.a.y);
      ctx.lineTo(stalk.b.x, stalk.b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Floor anchor ring
    if (fp.visible) {
      ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${muted ? 0.22 : 0.48})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(fp.x, fp.y, 7.5, 4.0, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (!sp.visible) {
      ctx.restore();
      return;
    }

    const t = Math.max(0, state.animTime || 0);
    const pulse = muted ? 0 : 0.5 + 0.5 * Math.sin(t * 4.5 + (src.slotIndex || 0));
    const audioBoost = state.audioPlaying && !muted ? Math.max(0, state.audioLevel || 0) * 10 : 0;
    const baseR = _v3dClamp((isSelected ? 10.5 : 8.5) * Math.min(1.5, Math.max(0.65, 22 / Math.max(6, sp.depth))), 6.5, 16);

    // Expanding sonar pulse halo
    if (!muted) {
      const ringR = baseR + 4 + ((t * 18) % 20);
      const ringA = Math.max(0, 1 - (ringR - baseR - 4) / 20) * 0.5;
      ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${ringA})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, ringR + audioBoost * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Radiant 3D acoustic emitter sphere
    const halo = ctx.createRadialGradient(sp.x, sp.y, 1.5, sp.x, sp.y, baseR * 2.5 + pulse * 4 + audioBoost);
    halo.addColorStop(0, muted ? 'rgba(148,163,184,0.45)' : 'rgba(255, 255, 255, 0.95)');
    halo.addColorStop(0.35, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${muted ? 0.2 : 0.68})`);
    halo.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, baseR * 2.5 + pulse * 4 + audioBoost, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#061220';
    ctx.strokeStyle = muted ? '#64748b' : color;
    ctx.lineWidth = isSelected ? 2.2 : 1.6;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, baseR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = muted ? '#94a3b8' : src.core || '#e0fcff';
    if (isEnsemble) {
      ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(src.badge || src.id || 'S1', sp.x, sp.y + 0.5);
    } else {
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, Math.max(3, baseR * 0.36), 0, Math.PI * 2);
      ctx.fill();
    }

    // Floating elevation & badge label
    const elDeg = Math.round(src.elevationDeg || 0);
    const label = isEnsemble
      ? `${src.badge || src.id} · z=${z.toFixed(1)}m`
      : elDeg === 0
        ? `SOURCE · z=${z.toFixed(1)}m`
        : `SOURCE ${elDeg > 0 ? '+' : ''}${elDeg}° · z=${z.toFixed(1)}m`;
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = muted ? 'rgba(148, 163, 184, 0.72)' : 'rgba(224, 250, 255, 0.94)';
    ctx.fillText(label, sp.x, sp.y - baseR - 5);
    ctx.restore();
  }

  _drawListener3D(ctx, camera, basis, vp, listener, earZ) {
    const pos = { x: listener.x, y: listener.y, z: earZ };
    const floor = { x: listener.x, y: listener.y, z: 0 };
    const angle = listener.angle || 0;
    const lookTip = {
      x: listener.x + Math.cos(angle) * 2.2,
      y: listener.y + Math.sin(angle) * 2.2,
      z: earZ,
    };
    const leftEar = {
      x: listener.x + Math.cos(angle - Math.PI * 0.5) * 0.32,
      y: listener.y + Math.sin(angle - Math.PI * 0.5) * 0.32,
      z: earZ,
    };
    const rightEar = {
      x: listener.x + Math.cos(angle + Math.PI * 0.5) * 0.32,
      y: listener.y + Math.sin(angle + Math.PI * 0.5) * 0.32,
      z: earZ,
    };

    const sp = projectPoint3D(camera, pos, vp, basis);
    const fp = projectPoint3D(camera, floor, vp, basis);

    ctx.save();
    // Vertical pedestal drop to floor
    const ped = clipSegment3DToNearPlane(camera, floor, pos, vp, basis);
    if (ped) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(ped.a.x, ped.a.y);
      ctx.lineTo(ped.b.x, ped.b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (fp.visible) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(fp.x, fp.y, 8, 4.2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 3D Look-direction arrow & forward acoustic gaze cone
    const lookSeg = clipSegment3DToNearPlane(camera, pos, lookTip, vp, basis);
    if (lookSeg) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.92)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lookSeg.a.x, lookSeg.a.y);
      ctx.lineTo(lookSeg.b.x, lookSeg.b.y);
      ctx.stroke();

      // Arrowhead triangle
      const dx = lookSeg.b.x - lookSeg.a.x;
      const dy = lookSeg.b.y - lookSeg.a.y;
      const l = Math.hypot(dx, dy);
      if (l > 6) {
        const ux = dx / l;
        const uy = dy / l;
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.moveTo(lookSeg.b.x, lookSeg.b.y);
        ctx.lineTo(lookSeg.b.x - ux * 8 - uy * 4.5, lookSeg.b.y - uy * 8 + ux * 4.5);
        ctx.lineTo(lookSeg.b.x - ux * 8 + uy * 4.5, lookSeg.b.y - uy * 8 - ux * 4.5);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Left / Right binaural ear capsules
    const pL = projectPoint3D(camera, leftEar, vp, basis);
    const pR = projectPoint3D(camera, rightEar, vp, basis);
    if (pL.visible) {
      ctx.fillStyle = '#38e2ff';
      ctx.beginPath();
      ctx.arc(pL.x, pL.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    if (pR.visible) {
      ctx.fillStyle = '#fb923c';
      ctx.beginPath();
      ctx.arc(pR.x, pR.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Stylized 3D binaural head orb
    if (sp.visible) {
      const r = _v3dClamp(9.5 * Math.min(1.4, Math.max(0.7, 22 / Math.max(6, sp.depth))), 7, 14);
      const glow = ctx.createRadialGradient(sp.x, sp.y, 1, sp.x, sp.y, r * 2.2);
      glow.addColorStop(0, 'rgba(254, 240, 138, 0.9)');
      glow.addColorStop(0.4, 'rgba(251, 191, 36, 0.45)');
      glow.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, r * 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#14120c';
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fef3c7';
      ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('L', sp.x, sp.y + 0.5);

      ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(254, 243, 199, 0.94)';
      ctx.fillText(`LISTENER · z=${earZ.toFixed(1)}m`, sp.x, sp.y - r - 5);
    }

    ctx.restore();
  }

  _draw3DOverlayHUD(ctx, vp, mode, camera, room, geom, pathsData) {
    const safeW = Math.max(180, vp.safeRight - vp.safeLeft);
    if (safeW < 210) return;

    ctx.save();

    // Arrival-time ray color legend pill (top-left of safe viewport)
    const legendTextW = 248;
    const lx = vp.safeLeft + 8;
    const ly = vp.safeTop + 8;
    if (safeW >= legendTextW + 24) {
      ctx.fillStyle = 'rgba(7, 11, 20, 0.84)';
      ctx.strokeStyle = 'rgba(148, 174, 215, 0.26)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(lx, ly, legendTextW, 24, 12);
      ctx.fill();
      ctx.stroke();

      const items = [
        { label: 'Direct', col: '#e0fcff', x: lx + 12 },
        { label: 'Early <80ms', col: '#fbbf24', x: lx + 74 },
        { label: 'Late ≥80ms', col: '#a78bfa', x: lx + 164 },
      ];
      ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const it of items) {
        ctx.fillStyle = it.col;
        ctx.beginPath();
        ctx.arc(it.x, ly + 12, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e2edf9';
        ctx.fillText(it.label, it.x + 7, ly + 12.5);
      }
    }

    if (mode === VIEW_MODES.POV_WALK) {
      // Top-center subtle 1st-Person Listener Heading Compass & Center Acoustic Crosshair
      const yawDeg = Math.round((((camera.yaw || 0) * 180) / Math.PI + 360) % 360);
      const pitchDeg = Math.round(((camera.povPitch || 0) * 180) / Math.PI);
      const compassW = Math.min(240, safeW - 24);
      const cx = (vp.safeLeft + vp.safeRight) * 0.5;
      const cy = vp.safeTop + 42;

      ctx.fillStyle = 'rgba(7, 11, 20, 0.84)';
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.42)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cx - compassW * 0.5, cy - 11, compassW, 22, 11);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fef3c7';
      ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `POV WALK · YAW ${yawDeg}° · PITCH ${pitchDeg >= 0 ? '+' : ''}${pitchDeg}° · H ${geom.ceilingHeight.toFixed(1)}m`,
        cx,
        cy + 0.5,
        compassW - 16
      );

      // Minimal translucent center gaze reticle
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.36)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(vp.centerX, vp.centerY, 8, 0, Math.PI * 2);
      ctx.moveTo(vp.centerX - 14, vp.centerY);
      ctx.lineTo(vp.centerX - 5, vp.centerY);
      ctx.moveTo(vp.centerX + 5, vp.centerY);
      ctx.lineTo(vp.centerX + 14, vp.centerY);
      ctx.stroke();
    } else {
      // Top-right 3D Iso Camera Telemetry pill
      const azDeg = Math.round((((camera.azimuth || 0) * 180) / Math.PI + 360) % 360);
      const elDeg = Math.round(((camera.elevation || 0) * 180) / Math.PI);
      const info = `3D ISO · AZ ${azDeg}° · EL ${elDeg}° · H ${geom.ceilingHeight.toFixed(1)}m · ${pathsData.paths3D.length} RAYS`;
      ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const pillW = Math.min(safeW - 20, ctx.measureText(info).width + 20);
      const px = vp.safeRight - pillW - 8;
      const py = vp.safeTop + 8;

      if (px > lx + legendTextW + 10) {
        ctx.fillStyle = 'rgba(7, 11, 20, 0.84)';
        ctx.strokeStyle = 'rgba(56, 226, 255, 0.34)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(px, py, pillW, 24, 12);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ccf6ff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(info, px + pillW * 0.5, py + 12.5, pillW - 12);
      }
    }

    ctx.restore();
  }
}
