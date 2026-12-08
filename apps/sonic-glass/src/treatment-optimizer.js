/**
 * Acoustic Treatment Auto-Optimizer & Target RT60 Solver (Milestone M16)
 *
 * Physics-driven architectural acoustic treatment solver:
 * - Built-in Target Room Profiles:
 *   - Mastering / Mixing Studio (0.30 s, flat 63Hz–8kHz, STI > 0.80, C80 > +6 dB)
 *   - Voice / Podcast / Lecture Hall (0.55 s, high speech intelligibility STI > 0.75)
 *   - Chamber Music / Recital Hall (1.20 s, warm balanced C80 -1..+3 dB)
 *   - Symphony Concert Hall (1.95 s, lush enveloping reverb + controlled flutter)
 *   - Custom Target RT60 (0.25 s – 3.00 s)
 * - Exact 8-band Sabine & Eyring absorption deficit Delta A(f) across 63Hz–8kHz
 * - Automatic geometric detection of:
 *   - High-pressure room corners (for diagonal superchunk Bass Traps)
 *   - Parallel reflective flutter-echo wall pairs & 1st-order ISM reflection points
 *   - Rear listener wall zone (for physical Schroeder QRD-N Diffusers)
 *   - Clear interior flanking cloud corridors (preserving direct Source->Listener LOS)
 * - Iterative multi-band Eyring convergence with continuous panel heightRatio calibration,
 *   budget/area tracking (m^2 & USD), lossless snapshot Revert, and full Split A/B compatibility.
 */

import {
  OCTAVE_BANDS,
  AIR_ATTENUATION,
  UNTREATED_FALLBACK,
  getMaterial,
} from './materials.js';
import { WORLD_WIDTH, WORLD_HEIGHT, resolveWallsForMode } from './presets.js';
import {
  traceAcousticRays,
  computeRoomAcoustics,
  generateRoomIR,
} from './raytracer.js';
import { generateQRDDiffuser } from './cad-primitives.js';

export const TREATMENT_PROFILE_ORDER = ['studio', 'speech', 'chamber', 'symphony'];

export const TREATMENT_PROFILES = {
  studio: {
    id: 'studio',
    name: 'Mastering / Mixing Studio',
    shortName: 'Studio',
    targetRt60: 0.30,
    targetStiMin: 0.80,
    targetC80Range: [6.0, 16.0],
    bandRatios: [1.10, 1.05, 1.02, 1.00, 1.00, 0.98, 0.95, 0.92],
    preferDiffuserRear: true,
    qrdOrder: 11,
    qrdFreqHz: 600,
    absorberMat: 'foam',
    secondaryMat: 'velvet',
    bassPriority: 1.45,
    description: 'Flat 63Hz–8kHz decay, tight corner bass trapping, STI > 0.80, C80 > +6 dB',
  },
  speech: {
    id: 'speech',
    name: 'Voice / Podcast / Lecture Hall',
    shortName: 'Speech',
    targetRt60: 0.55,
    targetStiMin: 0.75,
    targetC80Range: [3.0, 11.0],
    bandRatios: [1.15, 1.08, 1.03, 1.00, 1.00, 0.98, 0.95, 0.90],
    preferDiffuserRear: false,
    qrdOrder: 7,
    qrdFreqHz: 700,
    absorberMat: 'foam',
    secondaryMat: 'velvet',
    bassPriority: 1.20,
    description: 'High speech intelligibility (STI > 0.75), crisp consonant clarity & zero flutter',
  },
  chamber: {
    id: 'chamber',
    name: 'Chamber Music / Recital Hall',
    shortName: 'Chamber',
    targetRt60: 1.20,
    targetStiMin: 0.55,
    targetC80Range: [-1.0, 3.0],
    bandRatios: [1.22, 1.16, 1.08, 1.00, 1.00, 0.96, 0.90, 0.82],
    preferDiffuserRear: true,
    qrdOrder: 7,
    qrdFreqHz: 500,
    absorberMat: 'velvet',
    secondaryMat: 'foam',
    bassPriority: 0.95,
    description: 'Warm balanced C80 (-1..+3 dB), enveloping lateral diffusion & rich timber decay',
  },
  symphony: {
    id: 'symphony',
    name: 'Symphony Concert Hall',
    shortName: 'Symphony',
    targetRt60: 1.95,
    targetStiMin: 0.40,
    targetC80Range: [-3.5, 1.5],
    bandRatios: [1.28, 1.20, 1.10, 1.00, 1.00, 0.94, 0.86, 0.76],
    preferDiffuserRear: true,
    qrdOrder: 13,
    qrdFreqHz: 500,
    absorberMat: 'velvet',
    secondaryMat: 'foam',
    bassPriority: 0.85,
    description: 'Lush enveloping reverb (1.95 s) with QRD rear diffusion and controlled flutter',
  },
  custom: {
    id: 'custom',
    name: 'Custom Target RT60',
    shortName: 'Custom',
    targetRt60: 0.80,
    targetStiMin: 0.60,
    targetC80Range: [-1.0, 6.0],
    bandRatios: [1.16, 1.10, 1.04, 1.00, 1.00, 0.97, 0.92, 0.86],
    preferDiffuserRear: true,
    qrdOrder: 7,
    qrdFreqHz: 550,
    absorberMat: 'foam',
    secondaryMat: 'velvet',
    bassPriority: 1.15,
    description: 'Custom target RT60 (0.25 s – 3.00 s) with broadband absorption & flutter control',
  },
};

/** Realistic installed architectural acoustic hardware cost per m^2 (USD) */
export const TREATMENT_UNIT_COSTS = {
  basstrap: 145,
  foam: 62,
  velvet: 78,
  qrd: 210,
  oak: 95,
  cloud: 85,
};

export function getTreatmentProfile(profileId) {
  return TREATMENT_PROFILES[profileId] || TREATMENT_PROFILES.custom;
}

/* ── Internal Geometry & Cloning Helpers (namespaced for single-file bundler) ── */

function _optCloneWall(w) {
  return {
    ...w,
    qrd: w.qrd
      ? {
          ...w.qrd,
          residues: w.qrd.residues ? w.qrd.residues.slice() : undefined,
          wellDepths: w.qrd.wellDepths ? w.qrd.wellDepths.slice() : undefined,
          designBandwidthHz: w.qrd.designBandwidthHz ? w.qrd.designBandwidthHz.slice() : undefined,
          bandScattering: w.qrd.bandScattering ? new Float32Array(w.qrd.bandScattering) : undefined,
        }
      : undefined,
    qrdWellBlock: w.qrdWellBlock ? { ...w.qrdWellBlock } : undefined,
    arcMeta: w.arcMeta
      ? {
          ...w.arcMeta,
          focalPoint: w.arcMeta.focalPoint ? { ...w.arcMeta.focalPoint } : null,
          circleCenter: w.arcMeta.circleCenter ? { ...w.arcMeta.circleCenter } : null,
          apex: w.arcMeta.apex ? { ...w.arcMeta.apex } : null,
        }
      : undefined,
  };
}

function _optCloneWalls(walls) {
  return (walls || []).map(_optCloneWall);
}

export function captureRoomSnapshot(room) {
  return {
    walls: _optCloneWalls(room.walls),
    floorMaterial: room.floorMaterial,
    ceilingMaterial: room.ceilingMaterial,
    untreatedFloorMaterial: room.untreatedFloorMaterial,
    untreatedCeilingMaterial: room.untreatedCeilingMaterial,
  };
}

export function restoreRoomSnapshot(room, snapshot) {
  if (!room || !snapshot) return room;
  room.walls = _optCloneWalls(snapshot.walls);
  if (snapshot.floorMaterial !== undefined) room.floorMaterial = snapshot.floorMaterial;
  if (snapshot.ceilingMaterial !== undefined) room.ceilingMaterial = snapshot.ceilingMaterial;
  if (snapshot.untreatedFloorMaterial !== undefined) {
    room.untreatedFloorMaterial = snapshot.untreatedFloorMaterial;
  }
  if (snapshot.untreatedCeilingMaterial !== undefined) {
    room.untreatedCeilingMaterial = snapshot.untreatedCeilingMaterial;
  }
  return room;
}

export function stripRoomToUntreated(room) {
  return {
    ...room,
    source: room.source ? { ...room.source } : { x: 6, y: 7.5 },
    listener: room.listener ? { ...room.listener } : { x: 18, y: 7.5, angle: Math.PI },
    bounds: room.bounds ? { ...room.bounds } : undefined,
    ellipse: room.ellipse ? { ...room.ellipse } : undefined,
    floorMaterial: room.untreatedFloorMaterial || room.floorMaterial || 'concrete',
    ceilingMaterial: room.untreatedCeilingMaterial || room.ceilingMaterial || 'concrete',
    walls: resolveWallsForMode(_optCloneWalls(room.walls), 'untreated'),
  };
}

function _optSegLen(w) {
  return Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
}

function _optDistPointToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-10) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function _optSegsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) =>
    (p3y - p1y) * (p2x - p1x) - (p2y - p1y) * (p3x - p1x);
  const d1 = ccw(cx, cy, dx, dy, ax, ay);
  const d2 = ccw(cx, cy, dx, dy, bx, by);
  const d3 = ccw(ax, ay, bx, by, cx, cy);
  const d4 = ccw(ax, ay, bx, by, dx, dy);
  return ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
    ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6));
}

function _optSegToSegDist(ax, ay, bx, by, cx, cy, dx, dy) {
  if (_optSegsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    _optDistPointToSeg(ax, ay, cx, cy, dx, dy),
    _optDistPointToSeg(bx, by, cx, cy, dx, dy),
    _optDistPointToSeg(cx, cy, ax, ay, bx, by),
    _optDistPointToSeg(dx, dy, ax, ay, bx, by)
  );
}

function _optPointInPoly(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function _optPolyAreaAbs(pts) {
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Extract structural envelope loops (outer perimeter + interior pillars) and inward normals.
 */
function _optExtractStructure(room, structuralWalls) {
  const walls = structuralWalls.filter((w) => !w.acousticsIgnore && !w.rayIgnore);
  const used = new Uint8Array(walls.length);
  const loops = [];
  const tol = 0.09;
  const samePt = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by) <= tol;

  for (let i = 0; i < walls.length; i++) {
    if (used[i]) continue;
    const w0 = walls[i];
    const pts = [
      { x: w0.x1, y: w0.y1 },
      { x: w0.x2, y: w0.y2 },
    ];
    const idxs = [i];
    let closed = false;

    for (let step = 0; step < walls.length; step++) {
      const tail = pts[pts.length - 1];
      if (pts.length >= 4 && samePt(tail.x, tail.y, pts[0].x, pts[0].y)) {
        pts.pop();
        closed = true;
        break;
      }
      let nextIdx = -1;
      let nextPt = null;
      for (let j = 0; j < walls.length; j++) {
        if (used[j] || idxs.includes(j)) continue;
        const w = walls[j];
        if (samePt(tail.x, tail.y, w.x1, w.y1)) {
          nextIdx = j;
          nextPt = { x: w.x2, y: w.y2 };
          break;
        }
        if (samePt(tail.x, tail.y, w.x2, w.y2)) {
          nextIdx = j;
          nextPt = { x: w.x1, y: w.y1 };
          break;
        }
      }
      if (nextIdx < 0) break;
      idxs.push(nextIdx);
      pts.push(nextPt);
    }

    if (closed && pts.length >= 3) {
      for (const idx of idxs) used[idx] = 1;
      loops.push({ points: pts, wallIndices: idxs, area: _optPolyAreaAbs(pts) });
    }
  }

  loops.sort((a, b) => b.area - a.area);
  const outerLoop = loops.length > 0 ? loops[0] : null;
  const obstacleLoops = loops.slice(1);

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const w of walls) {
    minX = Math.min(minX, w.x1, w.x2);
    minY = Math.min(minY, w.y1, w.y2);
    maxX = Math.max(maxX, w.x1, w.x2);
    maxY = Math.max(maxY, w.y1, w.y2);
  }
  if (!Number.isFinite(minX)) {
    minX = 2;
    minY = 2;
    maxX = 22;
    maxY = 13;
  }

  const cx = room.ellipse ? room.ellipse.cx : (minX + maxX) * 0.5;
  const cy = room.ellipse ? room.ellipse.cy : (minY + maxY) * 0.5;

  const isInsideOuter = (x, y, margin = 0.02) => {
    if (x < 0.35 || x > WORLD_WIDTH - 0.35 || y < 0.35 || y > WORLD_HEIGHT - 0.35) return false;
    if (room.ellipse) {
      const { cx: ecx, cy: ecy, rx, ry } = room.ellipse;
      const rxEff = Math.max(0.5, rx - margin);
      const ryEff = Math.max(0.5, ry - margin);
      const dx = (x - ecx) / rxEff;
      const dy = (y - ecy) / ryEff;
      return dx * dx + dy * dy <= 1.0;
    }
    if (outerLoop) {
      if (!_optPointInPoly(x, y, outerLoop.points)) return false;
      if (margin > 0.03) {
        const pts = outerLoop.points;
        for (let k = 0; k < pts.length; k++) {
          const pA = pts[k];
          const pB = pts[(k + 1) % pts.length];
          if (_optDistPointToSeg(x, y, pA.x, pA.y, pB.x, pB.y) < margin) return false;
        }
      }
      return true;
    }
    return x >= minX + margin && x <= maxX - margin && y >= minY + margin && y <= maxY - margin;
  };

  const isInsideObstacle = (x, y, margin = 0.25) => {
    for (const ob of obstacleLoops) {
      if (_optPointInPoly(x, y, ob.points)) return true;
      const pts = ob.points;
      for (let k = 0; k < pts.length; k++) {
        const pA = pts[k];
        const pB = pts[(k + 1) % pts.length];
        if (_optDistPointToSeg(x, y, pA.x, pA.y, pB.x, pB.y) < margin) return true;
      }
    }
    return false;
  };

  // Build oriented outer wall records with exact inward unit normals
  const outerWalls = [];
  const outerSet = new Set(outerLoop ? outerLoop.wallIndices : []);
  const obstacleWalls = [];

  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const len = _optSegLen(w);
    if (len < 0.1) continue;
    const tx = (w.x2 - w.x1) / len;
    const ty = (w.y2 - w.y1) / len;
    const mx = (w.x1 + w.x2) * 0.5;
    const my = (w.y1 + w.y2) * 0.5;

    let inx = -ty;
    let iny = tx;
    const probe = 0.28;
    const plusIn = isInsideOuter(mx + inx * probe, my + iny * probe, 0.01);
    const minusIn = isInsideOuter(mx - inx * probe, my - iny * probe, 0.01);
    if (minusIn && !plusIn) {
      inx = -inx;
      iny = -iny;
    } else if (plusIn === minusIn) {
      if ((cx - mx) * inx + (cy - my) * iny < 0) {
        inx = -inx;
        iny = -iny;
      }
    }

    const rec = {
      wall: w,
      index: i,
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      mx,
      my,
      len,
      tx,
      ty,
      inx,
      iny,
      material: w.material,
    };

    if (outerLoop ? outerSet.has(i) : true) {
      outerWalls.push(rec);
    } else {
      obstacleWalls.push(rec);
    }
  }

  return {
    walls,
    outerLoop,
    obstacleLoops,
    outerWalls,
    obstacleWalls,
    bounds: { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, cx, cy },
    isInsideOuter,
    isInsideObstacle,
  };
}

/**
 * Validate that a proposed treatment segment stays cleanly inside the room and avoids
 * Source, Listener, direct LOS corridor, interior pillars, and previously placed treatments.
 */
function _optValidateSegment(
  x1,
  y1,
  x2,
  y2,
  room,
  struct,
  existingTreatments,
  options = {}
) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (!Number.isFinite(len) || len < (options.minLength ?? 0.65)) return false;

  const wallMargin = options.wallMargin ?? 0.08;
  const actorMargin = options.actorMargin ?? 0.85;
  const pillarMargin = options.pillarMargin ?? 0.32;
  const overlapMargin = options.overlapMargin ?? 0.24;
  const checkLOS = options.checkLOS !== false;
  const losMargin = options.losMargin ?? 0.75;

  // Sample 7 points along segment to guarantee strict interior containment
  for (let k = 0; k <= 6; k++) {
    const f = k / 6;
    const px = x1 + (x2 - x1) * f;
    const py = y1 + (y2 - y1) * f;
    if (!struct.isInsideOuter(px, py, wallMargin)) return false;
    if (struct.isInsideObstacle(px, py, pillarMargin)) return false;
  }

  // Keep clear of source & listener
  if (room.source && _optDistPointToSeg(room.source.x, room.source.y, x1, y1, x2, y2) < actorMargin) {
    return false;
  }
  if (room.listener && _optDistPointToSeg(room.listener.x, room.listener.y, x1, y1, x2, y2) < actorMargin) {
    return false;
  }

  // Keep direct Source->Listener sightline unobstructed
  if (checkLOS && room.source && room.listener) {
    const dLos = _optSegToSegDist(
      x1,
      y1,
      x2,
      y2,
      room.source.x,
      room.source.y,
      room.listener.x,
      room.listener.y
    );
    if (dLos < losMargin) return false;
  }

  // Avoid crossing interior structural baffles/pillars
  for (const ob of struct.obstacleWalls) {
    if (_optSegToSegDist(x1, y1, x2, y2, ob.x1, ob.y1, ob.x2, ob.y2) < pillarMargin) {
      return false;
    }
  }

  // Avoid colliding with already-placed treatment segments
  for (const tw of existingTreatments) {
    if (tw.rayIgnore || tw.acousticsIgnore) continue;
    if (_optSegToSegDist(x1, y1, x2, y2, tw.x1, tw.y1, tw.x2, tw.y2) < overlapMargin) {
      return false;
    }
  }

  return true;
}

/* ── Physics Analysis Exports ──────────────────────────────────────────────── */

/**
 * Compute exact 8-band Sabine & Eyring absorption deficit Delta A(f) across 63Hz–8kHz,
 * plus spectral bass/mid/treble balance and low-frequency dominance diagnosis.
 */
export function computeAbsorptionDeficit(acoustics, targetRt60, profileOrId = 'custom') {
  const profile = typeof profileOrId === 'string' ? getTreatmentProfile(profileOrId) : (profileOrId || TREATMENT_PROFILES.custom);
  const clampedTarget = Math.max(0.25, Math.min(3.0, Number(targetRt60) || profile.targetRt60 || 0.55));
  const V = acoustics.volume;
  const S = acoustics.totalSurfaceArea;

  const targetRt60Bands = new Float32Array(OCTAVE_BANDS.length);
  const currentEyringAbs = new Float32Array(OCTAVE_BANDS.length);
  const targetEyringAbs = new Float32Array(OCTAVE_BANDS.length);
  const deltaEyring = new Float32Array(OCTAVE_BANDS.length);
  const currentSabineAbs = new Float32Array(OCTAVE_BANDS.length);
  const targetSabineAbs = new Float32Array(OCTAVE_BANDS.length);
  const deltaSabine = new Float32Array(OCTAVE_BANDS.length);

  for (let b = 0; b < OCTAVE_BANDS.length; b++) {
    const ratio = (profile.bandRatios && profile.bandRatios[b]) || 1.0;
    const tTarget = Math.max(0.18, Math.min(4.0, clampedTarget * ratio));
    targetRt60Bands[b] = tTarget;

    const airTerm = 4 * AIR_ATTENUATION[b] * V;
    const curEyring = Math.max(0, (0.161 * V) / Math.max(0.05, acoustics.eyringBands[b]) - airTerm);
    const reqEyring = Math.max(0, (0.161 * V) / tTarget - airTerm);

    const alphaCur = acoustics.meanAlphaBands[b];
    const alphaReq = Math.max(0.012, Math.min(0.94, 1 - Math.exp(-reqEyring / Math.max(10, S))));

    const curSabine = alphaCur * S;
    const reqSabine = alphaReq * S;

    currentEyringAbs[b] = curEyring;
    targetEyringAbs[b] = reqEyring;
    deltaEyring[b] = reqEyring - curEyring;
    currentSabineAbs[b] = curSabine;
    targetSabineAbs[b] = reqSabine;
    deltaSabine[b] = reqSabine - curSabine;
  }

  const bassRt60 = 0.5 * (acoustics.eyringBands[0] + acoustics.eyringBands[1]);
  const midRt60 = 0.5 * (acoustics.eyringBands[3] + acoustics.eyringBands[4]);
  const trebleRt60 = 0.5 * (acoustics.eyringBands[6] + acoustics.eyringBands[7]);

  const targetBassRt60 = 0.5 * (targetRt60Bands[0] + targetRt60Bands[1]);
  const targetMidRt60 = 0.5 * (targetRt60Bands[3] + targetRt60Bands[4]);

  const bassDeficitSabins = 0.5 * (deltaSabine[0] + deltaSabine[1]);
  const midDeficitSabins = (deltaSabine[2] + deltaSabine[3] + deltaSabine[4]) / 3;
  const trebleDeficitSabins = (deltaSabine[5] + deltaSabine[6] + deltaSabine[7]) / 3;

  const bassExcessRatio = bassRt60 / Math.max(0.1, targetBassRt60);
  const midExcessRatio = midRt60 / Math.max(0.1, targetMidRt60);
  const bassToMidRatio = bassRt60 / Math.max(0.08, midRt60);

  // Bass dominates when 63-125Hz RT60 disproportionately exceeds mid-band RT60 (e.g., foam/drapery rooms with booming low end)
  const bassDominant =
    bassDeficitSabins > 2.0 &&
    (bassToMidRatio > 1.75 || (bassExcessRatio > midExcessRatio * 1.35 && bassExcessRatio > 1.40));

  return {
    targetRt60: clampedTarget,
    targetRt60Bands,
    currentEyringAbs,
    targetEyringAbs,
    deltaEyring,
    currentSabineAbs,
    targetSabineAbs,
    deltaSabine,
    bassRt60,
    midRt60,
    trebleRt60,
    bassDeficitSabins,
    midDeficitSabins,
    trebleDeficitSabins,
    bassToMidRatio,
    bassExcessRatio,
    midExcessRatio,
    bassDominant,
    needsAbsorption: deltaSabine[3] + deltaSabine[4] > 1.0 || bassDeficitSabins > 2.5,
  };
}

/**
 * Detect high-pressure room corners (for diagonal superchunk Bass Traps).
 */
export function detectRoomCorners(room, structOverride = null) {
  const baseWalls = (room.walls || []).filter((w) => !w.isTreatment && !w.acousticsIgnore && !w.rayIgnore);
  const struct = structOverride || _optExtractStructure(room, baseWalls);
  const corners = [];

  if (struct.outerLoop && !room.ellipse) {
    const pts = struct.outerLoop.points;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];

      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 0.8 || l2 < 0.8) continue;

      const u1x = v1x / l1;
      const u1y = v1y / l1;
      const u2x = v2x / l2;
      const u2y = v2y / l2;
      const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
      const angleDeg = (Math.acos(dot) * 180) / Math.PI;

      // True pressure-zone acoustic corners sit between 45 deg and 152 deg
      if (angleDeg < 45 || angleDeg > 152) continue;

      // Bisector must point into the interior (convex corner, not reflex pillar corner)
      const bx = u1x + u2x;
      const by = u1y + u2y;
      const bLen = Math.hypot(bx, by);
      if (bLen < 1e-4) continue;
      const bisX = bx / bLen;
      const bisY = by / bLen;
      if (!struct.isInsideOuter(curr.x + bisX * 0.45, curr.y + bisY * 0.45, 0.02)) continue;

      // Scale superchunk trap leg smoothly to room size (1.3m .. 2.3m)
      const leg1 = Math.min(2.25, Math.max(1.1, l1 * 0.24));
      const leg2 = Math.min(2.25, Math.max(1.1, l2 * 0.24));
      const leg = Math.min(leg1, leg2);

      // Slight inward nudge along bisector so diagonal trap sits flush inside walls
      const inset = 0.14;
      const x1 = curr.x + u1x * leg + bisX * inset;
      const y1 = curr.y + u1y * leg + bisY * inset;
      const x2 = curr.x + u2x * leg + bisX * inset;
      const y2 = curr.y + u2y * leg + bisY * inset;

      corners.push({
        vertex: { x: curr.x, y: curr.y },
        angleDeg,
        bisector: { x: bisX, y: bisY },
        x1,
        y1,
        x2,
        y2,
        length: Math.hypot(x2 - x1, y2 - y1),
        priority: 100 + (152 - angleDeg) * 0.5, // sharper 90 deg trihedral corners have higher pressure buildup
      });
    }
  }

  // Smooth elliptical / circular galleries: place 4 symmetric quadrant boundary bass traps
  if (corners.length < 2 && room.ellipse) {
    const { cx, cy, rx, ry } = room.ellipse;
    const angles = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.75, -Math.PI * 0.25];
    const span = 0.19;
    const rScale = 0.93;
    for (const a of angles) {
      const x1 = cx + rx * rScale * Math.cos(a - span);
      const y1 = cy + ry * rScale * Math.sin(a - span);
      const x2 = cx + rx * rScale * Math.cos(a + span);
      const y2 = cy + ry * rScale * Math.sin(a + span);
      corners.push({
        vertex: { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) },
        angleDeg: 135,
        bisector: { x: -Math.cos(a), y: -Math.sin(a) },
        x1,
        y1,
        x2,
        y2,
        length: Math.hypot(x2 - x1, y2 - y1),
        priority: 95,
      });
    }
  }

  corners.sort((a, b) => b.priority - a.priority);
  return corners;
}

/**
 * Detect parallel reflective wall pairs susceptible to strong early flutter echo.
 */
export function detectFlutterWallPairs(room, structOverride = null) {
  const baseWalls = (room.walls || []).filter((w) => !w.isTreatment && !w.acousticsIgnore && !w.rayIgnore);
  const struct = structOverride || _optExtractStructure(room, baseWalls);
  const ow = struct.outerWalls;
  const pairs = [];

  for (let i = 0; i < ow.length; i++) {
    const a = ow[i];
    if (a.len < 1.8) continue;
    const matA = getMaterial(a.material);
    const alphaA = (matA.absorption[3] + matA.absorption[4] + matA.absorption[5]) / 3;
    if (alphaA > 0.45) continue;

    for (let j = i + 1; j < ow.length; j++) {
      const b = ow[j];
      if (b.len < 1.8) continue;
      const matB = getMaterial(b.material);
      const alphaB = (matB.absorption[3] + matB.absorption[4] + matB.absorption[5]) / 3;
      if (alphaB > 0.45) continue;

      // Parallel tangents & opposing inward normals
      const parDot = Math.abs(a.tx * b.tx + a.ty * b.ty);
      if (parDot < 0.94) continue;
      const normDot = a.inx * b.inx + a.iny * b.iny;
      if (normDot > -0.85) continue;

      // Separation distance along inward normal of wall A
      const sep = (b.mx - a.mx) * a.inx + (b.my - a.my) * a.iny;
      if (sep < 2.2) continue;

      // Project both walls onto tangent of A to compute overlapping flutter span
      const proj = (px, py) => (px - a.x1) * a.tx + (py - a.y1) * a.ty;
      const a0 = 0;
      const a1 = a.len;
      const pb1 = proj(b.x1, b.y1);
      const pb2 = proj(b.x2, b.y2);
      const b0 = Math.min(pb1, pb2);
      const b1 = Math.max(pb1, pb2);

      const ov0 = Math.max(a0, b0);
      const ov1 = Math.min(a1, b1);
      const overlapLen = ov1 - ov0;
      if (overlapLen < 1.5) continue;

      const reflA = 1 - alphaA;
      const reflB = 1 - alphaB;
      const scatMean =
        0.5 * ((matA.scattering[4] || 0.1) + (matB.scattering[4] || 0.1));
      const specularFactor = 1.0 + Math.max(0, 0.35 - scatMean) * 1.4;
      const severity = overlapLen * reflA * reflB * specularFactor;

      pairs.push({
        wallA: a,
        wallB: b,
        separationMeters: sep,
        overlapMeters: overlapLen,
        flutterHz: 343 / (2 * sep),
        severity,
      });
    }
  }

  pairs.sort((a, b) => b.severity - a.severity);
  return pairs;
}

/**
 * Compute exact 1st-order specular reflection bounce points from Source to Listener on outer walls.
 */
export function detectFirstReflectionPoints(room, structOverride = null) {
  const baseWalls = (room.walls || []).filter((w) => !w.isTreatment && !w.acousticsIgnore && !w.rayIgnore);
  const struct = structOverride || _optExtractStructure(room, baseWalls);
  const hits = [];
  if (!room.source || !room.listener) return hits;

  const sx = room.source.x;
  const sy = room.source.y;
  const lx = room.listener.x;
  const ly = room.listener.y;

  for (const ow of struct.outerWalls) {
    if (ow.len < 0.8) continue;
    const dSigned = (sx - ow.x1) * ow.inx + (sy - ow.y1) * ow.iny;
    if (dSigned <= 0.1) continue;
    const imgX = sx - 2 * dSigned * ow.inx;
    const imgY = sy - 2 * dSigned * ow.iny;

    const dx = lx - imgX;
    const dy = ly - imgY;
    const vx = ow.x2 - ow.x1;
    const vy = ow.y2 - ow.y1;
    const denom = dx * vy - dy * vx;
    if (Math.abs(denom) < 1e-8) continue;

    const qx = ow.x1 - imgX;
    const qy = ow.y1 - imgY;
    const t = (qx * vy - qy * vx) / denom;
    const u = (qx * dy - qy * dx) / denom;

    if (t > 0.01 && t < 0.99 && u >= 0.04 && u <= 0.96) {
      const hx = imgX + t * dx;
      const hy = imgY + t * dy;
      const dist = Math.hypot(hx - sx, hy - sy) + Math.hypot(lx - hx, ly - hy);
      hits.push({
        wallIndex: ow.index,
        wallId: ow.wall.id,
        x: hx,
        y: hy,
        u,
        distance: dist,
        material: ow.material,
      });
    }
  }

  hits.sort((a, b) => a.distance - b.distance);
  return hits;
}

/**
 * Identify the optimal rear wall behind the Listener for placing a Schroeder QRD-N Diffuser.
 */
export function detectRearDiffuserZone(room, structOverride = null) {
  const baseWalls = (room.walls || []).filter((w) => !w.isTreatment && !w.acousticsIgnore && !w.rayIgnore);
  const struct = structOverride || _optExtractStructure(room, baseWalls);
  if (!room.source || !room.listener || room.ellipse) return null;

  const slx = room.listener.x - room.source.x;
  const sly = room.listener.y - room.source.y;
  const slLen = Math.hypot(slx, sly);
  if (slLen < 0.5) return null;
  const dirX = slx / slLen;
  const dirY = sly / slLen;

  let best = null;
  let bestScore = -Infinity;

  for (const ow of struct.outerWalls) {
    if (ow.len < 2.6) continue;
    // Wall midpoint should lie behind the listener relative to source -> listener axis
    const relX = ow.mx - room.listener.x;
    const relY = ow.my - room.listener.y;
    const behind = relX * dirX + relY * dirY;
    const facingListener = ow.inx * -dirX + ow.iny * -dirY;
    if (behind < 0.6 || facingListener < 0.55) continue;

    const score = facingListener * 3.0 + Math.min(6.0, ow.len) * 0.4 - Math.abs(behind - 4.0) * 0.15;
    if (score > bestScore) {
      bestScore = score;
      best = ow;
    }
  }

  if (!best) return null;

  const spanLen = Math.min(4.4, Math.max(2.2, best.len * 0.44));
  // Center around listener projection onto this wall, clamped away from corners
  const projL = (room.listener.x - best.x1) * best.tx + (room.listener.y - best.y1) * best.ty;
  const minCenter = Math.min(best.len * 0.5, Math.max(1.5, spanLen * 0.5 + 0.8));
  const maxCenter = Math.max(best.len * 0.5, best.len - Math.max(1.5, spanLen * 0.5 + 0.8));
  const centerU = Math.max(minCenter, Math.min(maxCenter, projL));
  const u0 = Math.max(0.7, centerU - spanLen * 0.5);
  const u1 = Math.min(best.len - 0.7, centerU + spanLen * 0.5);
  if (u1 - u0 < 1.8) return null;

  return {
    wall: best,
    u0,
    u1,
    spanLen: u1 - u0,
  };
}

/* ── Candidate Treatment Generation & Multi-Band Eyring Optimization ───────── */

function _optGenerateCandidates(room, struct, deficit, profile, corners, flutterPairs, firstHits, qrdMeta) {
  const candidates = [];
  let seq = 1;

  const flutterWallSet = new Set();
  const flutterScoreByWall = new Map();
  for (const fp of flutterPairs) {
    flutterWallSet.add(fp.wallA.index);
    flutterWallSet.add(fp.wallB.index);
    flutterScoreByWall.set(
      fp.wallA.index,
      Math.max(flutterScoreByWall.get(fp.wallA.index) || 0, fp.severity)
    );
    flutterScoreByWall.set(
      fp.wallB.index,
      Math.max(flutterScoreByWall.get(fp.wallB.index) || 0, fp.severity)
    );
  }

  const firstHitByWall = new Map();
  for (const hit of firstHits) {
    if (!firstHitByWall.has(hit.wallIndex)) firstHitByWall.set(hit.wallIndex, []);
    firstHitByWall.get(hit.wallIndex).push(hit);
  }

  // 1. Corner Bass Trap candidates (superchunks in high-pressure corners)
  for (let i = 0; i < corners.length; i++) {
    const c = corners[i];
    candidates.push({
      uid: `opt_bt_corner_${seq++}`,
      kind: 'basstrap',
      role: 'Corner Bass Trap',
      material: 'basstrap',
      x1: c.x1,
      y1: c.y1,
      x2: c.x2,
      y2: c.y2,
      thickness: 0.30,
      heightRatio: 1.0,
      priority: 120 + (deficit.bassDominant ? 45 : 0) - i * 2,
      isCorner: true,
    });
  }

  // 2. Perimeter Wall Panel candidates (First-Reflection / Flutter-Echo / Wall Bass Traps)
  const primaryMat = profile.absorberMat || 'foam';
  const secondaryMat = profile.secondaryMat || 'velvet';

  if (room.ellipse) {
    // Group smooth ellipse arcs into clean inset chord panels along reflective flanks
    const { cx, cy, rx, ry } = room.ellipse;
    const panelCount = 12;
    const rInset = 0.92;
    for (let k = 0; k < panelCount; k++) {
      const a0 = (k / panelCount) * Math.PI * 2 + 0.05;
      const a1 = ((k + 1) / panelCount) * Math.PI * 2 - 0.05;
      // Skip angles occupied by the 4 diagonal corner bass traps
      const aMid = 0.5 * (a0 + a1);
      const nearDiag = [0.25, 0.75, 1.25, 1.75].some((q) => {
        let d = Math.abs(aMid - q * Math.PI);
        if (d > Math.PI) d = Math.PI * 2 - d;
        return d < 0.24;
      });
      if (nearDiag) continue;

      const x1 = cx + rx * rInset * Math.cos(a0);
      const y1 = cy + ry * rInset * Math.sin(a0);
      const x2 = cx + rx * rInset * Math.cos(a1);
      const y2 = cy + ry * rInset * Math.sin(a1);

      const mat = k % 3 === 0 ? secondaryMat : primaryMat;
      candidates.push({
        uid: `opt_ell_panel_${seq++}`,
        kind: 'panel',
        role: 'Curved Flank Absorber',
        material: mat,
        x1,
        y1,
        x2,
        y2,
        thickness: 0.22,
        heightRatio: 1.0,
        priority: 72,
      });
    }
  } else {
    for (const ow of struct.outerWalls) {
      if (ow.len < 2.1) continue;

      // Trim ends so panels don't collide with diagonal corner bass traps
      const endTrim = Math.min(1.85, Math.max(0.55, ow.len * 0.14));
      const usableStart = endTrim;
      const usableEnd = ow.len - endTrim;
      const usableLen = usableEnd - usableStart;
      if (usableLen < 1.1) continue;

      // Break long walls into architectural panel bays (~2.6m - 3.6m each)
      const numBays = Math.max(1, Math.min(6, Math.round(usableLen / 3.0)));
      const bayStep = usableLen / numBays;
      const gap = numBays > 1 ? 0.24 : 0.0;
      const inset = 0.34;
      const hitsOnWall = firstHitByWall.get(ow.index) || [];
      const isFlutterWall = flutterWallSet.has(ow.index);
      const flutterSev = flutterScoreByWall.get(ow.index) || 0;

      for (let b = 0; b < numBays; b++) {
        const u0 = usableStart + b * bayStep + gap * 0.5;
        const u1 = usableStart + (b + 1) * bayStep - gap * 0.5;
        if (u1 - u0 < 0.9) continue;

        // Skip bay if it overlaps the rear QRD diffuser zone on this wall
        if (qrdMeta && qrdMeta.wallIndex === ow.index) {
          if (u1 > qrdMeta.u0 - 0.3 && u0 < qrdMeta.u1 + 0.3) continue;
        }

        const x1 = ow.x1 + ow.tx * u0 + ow.inx * inset;
        const y1 = ow.y1 + ow.ty * u0 + ow.iny * inset;
        const x2 = ow.x1 + ow.tx * u1 + ow.inx * inset;
        const y2 = ow.y1 + ow.ty * u1 + ow.iny * inset;

        const uMid = 0.5 * (u0 + u1) / ow.len;
        const isFirstRefl = hitsOnWall.some((h) => Math.abs(h.u - uMid) < (bayStep / ow.len) * 0.65);

        let role = 'Wall Absorber Panel';
        let priority = 58;
        if (isFirstRefl) {
          role = 'First-Reflection Panel';
          priority += 34;
        }
        if (isFlutterWall) {
          role = isFirstRefl ? 'First-Refl / Flutter Panel' : 'Flutter-Echo Absorber';
          priority += 18 + Math.min(20, flutterSev * 1.1);
        }

        // Choose material: alternate primary/secondary or offer broadband bass trap when bass dominates
        const matChoice = isFirstRefl
          ? primaryMat
          : b % 2 === 1
            ? secondaryMat
            : primaryMat;

        candidates.push({
          uid: `opt_wall_${ow.index}_${b}_${seq++}`,
          kind: 'panel',
          role,
          material: matChoice,
          x1,
          y1,
          x2,
          y2,
          thickness: 0.22,
          heightRatio: 1.0,
          priority,
          wallIndex: ow.index,
          isFirstReflection: isFirstRefl,
          isFlutter: isFlutterWall,
        });

        // Also offer a wall-mounted porous/membrane Bass Trap variant on the same slot when 63–125 Hz bass dominates
        if (deficit.bassDominant) {
          candidates.push({
            uid: `opt_wallbt_${ow.index}_${b}_${seq++}`,
            kind: 'basstrap',
            role: 'Broadband Wall Bass Trap',
            material: 'basstrap',
            x1,
            y1,
            x2,
            y2,
            thickness: 0.28,
            heightRatio: 1.0,
            priority: priority + 28,
            wallIndex: ow.index,
            slotKey: `wall_${ow.index}_${b}`,
          });
          candidates[candidates.length - 2].slotKey = `wall_${ow.index}_${b}`;
        }
      }
    }
  }

  // 3. Interior Suspended Acoustic Cloud Baffles (flanking corridors, strictly clear of Source->Listener LOS!)
  // Enables even massive 2000-3500 m^3 bare halls to converge to ultra-dry targets (0.25s - 0.55s)
  const { minX, maxX, minY, maxY, w: bw, h: bh } = struct.bounds;
  if (bw >= 7.0 && bh >= 5.5) {
    const laneFracs = [0.22, 0.78, 0.34, 0.66];
    const cols = Math.max(2, Math.min(5, Math.floor((bw - 3.6) / 3.4)));
    const xStart = minX + 2.2;
    const xEnd = maxX - 2.2;
    const xStep = (xEnd - xStart) / cols;

    for (let li = 0; li < laneFracs.length; li++) {
      const yLane = minY + bh * laneFracs[li];
      for (let c = 0; c < cols; c++) {
        const bx1 = xStart + c * xStep + 0.35;
        const bx2 = xStart + (c + 1) * xStep - 0.35;
        if (bx2 - bx1 < 1.2) continue;

        // Subtle architectural splay breaks parallel acoustic flutter even further
        const tilt = (c % 2 === 0 ? 1 : -1) * 0.14 * (laneFracs[li] < 0.5 ? 1 : -1);
        const by1 = yLane - tilt;
        const by2 = yLane + tilt;
        const mat = deficit.bassDominant ? 'basstrap' : (c + li) % 2 === 0 ? primaryMat : secondaryMat;

        candidates.push({
          uid: `opt_cloud_${li}_${c}_${seq++}`,
          kind: mat === 'basstrap' ? 'basstrap' : 'baffle',
          role: mat === 'basstrap' ? 'Suspended Bass Cloud' : 'Suspended Acoustic Cloud',
          material: mat,
          x1: bx1,
          y1: by1,
          x2: bx2,
          y2: by2,
          thickness: 0.20,
          heightRatio: 0.85,
          priority: 24 - li * 4,
          isCloud: true,
        });
      }
    }
  }

  return candidates;
}

/**
 * Compute weighted 8-band log-RT60 + mid-band convergence objective J(acoustics).
 */
function _optEvaluateCost(acoustics, deficit, profile) {
  const targetBands = deficit.targetRt60Bands;
  const targetMid = deficit.targetRt60;
  const bp = profile.bassPriority || 1.1;
  const bassBoost = deficit.bassDominant ? 2.4 : 1.0;

  const weights = [
    1.15 * bp * bassBoost, // 63 Hz
    1.35 * bp * bassBoost, // 125 Hz
    1.05,                  // 250 Hz
    1.75,                  // 500 Hz
    1.75,                  // 1000 Hz
    0.95,                  // 2000 Hz
    0.60,                  // 4000 Hz
    0.35,                  // 8000 Hz
  ];

  let cost = 0;
  for (let b = 0; b < OCTAVE_BANDS.length; b++) {
    const ratio = acoustics.eyringBands[b] / Math.max(0.1, targetBands[b]);
    const logErr = Math.log(Math.max(0.05, ratio));
    cost += weights[b] * logErr * logErr;
  }

  const midRelErr = (acoustics.rt60Eyring - targetMid) / Math.max(0.15, targetMid);
  // Extra penalty if overshooting dry (going significantly below target)
  const overshootPen = acoustics.rt60Eyring < targetMid * 0.92 ? 2.4 : 1.0;
  cost += 4.2 * overshootPen * midRelErr * midRelErr;

  return cost;
}

function _optMakeTreatmentWall(cand, heightRatioOverride = null) {
  const hr = Math.max(0.15, Math.min(1.0, heightRatioOverride ?? cand.heightRatio ?? 1.0));
  return {
    id: cand.uid,
    x1: cand.x1,
    y1: cand.y1,
    x2: cand.x2,
    y2: cand.y2,
    material: cand.material,
    untreatedMaterial: UNTREATED_FALLBACK[cand.material] || 'concrete',
    isTreatment: true,
    isAutoTreatment: true,
    treatmentKind: cand.kind,
    treatmentRole: cand.role,
    thickness: cand.thickness || 0.22,
    heightRatio: hr,
  };
}

/**
 * Evaluate room telemetry (RT60, STI, C80, EDT) fast and deterministically.
 */
function _optMeasureMetrics(room, walls) {
  const evalRoom = { ...room, walls };
  const acoustics = computeRoomAcoustics(evalRoom, walls);
  const rays = traceAcousticRays(evalRoom, { numRays: 180 });
  const ir = generateRoomIR(evalRoom, rays, acoustics, {
    sampleRate: 22050,
    hrtfMode: 'simple',
  });
  return {
    acoustics,
    rt60Eyring: acoustics.rt60Eyring,
    rt60Sabine: acoustics.rt60Sabine,
    rt60Bass: 0.5 * (acoustics.eyringBands[0] + acoustics.eyringBands[1]),
    rt60Mid: acoustics.rt60Eyring,
    rt60Treble: 0.5 * (acoustics.eyringBands[6] + acoustics.eyringBands[7]),
    eyringBands: new Float32Array(acoustics.eyringBands),
    sti: ir.sti,
    clarityC80: ir.clarityC80,
    edt: ir.edt,
  };
}

/**
 * Main M16 Acoustic Treatment Auto-Optimizer & Target RT60 Solver.
 *
 * Pure function (does not mutate input `room`): computes the optimal physical placement of
 * Corner/Wall Bass Traps, First-Reflection / Flutter-Echo Foam & Velvet Panels, Suspended Clouds,
 * and Rear Schroeder QRD Diffusers to converge Eyring RT60 smoothly onto the chosen target profile.
 */
export function optimizeRoomTreatment(room, options = {}) {
  const profileId = options.profileId || 'speech';
  const profile = getTreatmentProfile(profileId);
  const targetRt60 = Math.max(
    0.25,
    Math.min(3.0, Number.isFinite(options.targetRt60) ? options.targetRt60 : profile.targetRt60)
  );
  const H = room.ceilingHeight || 8.0;

  const initialSnapshot = captureRoomSnapshot(room);
  const before = _optMeasureMetrics(room, room.walls);

  // Preserve ALL structural (non-treatment) walls untouched so geometry & enclosure never break!
  let baseWalls = _optCloneWalls(room.walls).filter((w) => !w.isTreatment);
  let effectiveCeiling = room.ceilingMaterial;
  let effectiveFloor = room.floorMaterial;
  let shellRefinished = false;

  // Check if stripping prior treatments already gives a live enough baseline for targetRt60
  let evalRoom = {
    ...room,
    walls: baseWalls,
    ceilingMaterial: effectiveCeiling,
    floorMaterial: effectiveFloor,
  };
  let baseAcoustics = computeRoomAcoustics(evalRoom, baseWalls);

  // If the stripped room is STILL much drier than targetRt60 (e.g. Mastering Studio foam shell or foam ceiling
  // when requesting Chamber 1.20s / Symphony 1.95s), relax absorptive finishes toward timber/plaster
  // while keeping exact structural wall coordinates intact!
  if (baseAcoustics.rt60Eyring < targetRt60 * 0.90) {
    if (['foam', 'velvet', 'basstrap'].includes(effectiveCeiling)) {
      effectiveCeiling = room.untreatedCeilingMaterial || 'plaster';
      shellRefinished = true;
    }
    evalRoom = {
      ...room,
      walls: baseWalls,
      ceilingMaterial: effectiveCeiling,
      floorMaterial: effectiveFloor,
    };
    baseAcoustics = computeRoomAcoustics(evalRoom, baseWalls);

    if (baseAcoustics.rt60Eyring < targetRt60 * 0.88) {
      baseWalls = baseWalls.map((w) => {
        if (['foam', 'velvet', 'basstrap'].includes(w.material)) {
          shellRefinished = true;
          return {
            ...w,
            material: targetRt60 >= 1.5 ? 'plaster' : 'oak',
          };
        }
        return w;
      });
      evalRoom = {
        ...room,
        walls: baseWalls,
        ceilingMaterial: effectiveCeiling,
        floorMaterial: effectiveFloor,
      };
      baseAcoustics = computeRoomAcoustics(evalRoom, baseWalls);
    }
  }

  const placedTreatmentWalls = [];
  const placedItems = [];
  let qrdMetaInfo = null;
  let ceilingCloudApplied = false;

  // Diagnose spectral bass dominance on the bare structural room BEFORE any overhead foam cloud is added
  const preCloudDeficit = computeAbsorptionDeficit(baseAcoustics, targetRt60, profile);

  // Step 0: Overhead Acoustic Ceiling Cloud Canopy for dry targets (<= 0.70s) in specular/reflective-ceiling rooms
  // Eliminates harsh overhead slapback & boosts STI / C80 without cluttering the floorplan!
  if (
    options.allowCeilingCloud !== false &&
    targetRt60 <= 0.70 &&
    ['glass', 'marble', 'concrete', 'plaster'].includes(effectiveCeiling) &&
    baseAcoustics.rt60Eyring > targetRt60 * 1.9
  ) {
    effectiveCeiling = 'foam';
    ceilingCloudApplied = true;
    evalRoom = {
      ...room,
      walls: baseWalls,
      ceilingMaterial: effectiveCeiling,
      floorMaterial: effectiveFloor,
    };
    baseAcoustics = computeRoomAcoustics(evalRoom, baseWalls);
    const cloudArea = baseAcoustics.floorArea * 0.65;
    placedItems.push({
      id: 'opt_ceiling_cloud',
      kind: 'ceiling-cloud',
      role: 'Overhead Ceiling Cloud Canopy',
      material: 'foam',
      lengthMeters: Math.sqrt(cloudArea),
      heightRatio: 1.0,
      areaSqm: cloudArea,
      costUsd: cloudArea * TREATMENT_UNIT_COSTS.cloud,
    });
  }

  const struct = _optExtractStructure(evalRoom, baseWalls);
  const deficit = computeAbsorptionDeficit(baseAcoustics, targetRt60, profile);
  // Preserve original room's bass-dominance classification for flat-wall panel vs wall-trap selection
  deficit.wallBassDominant = preCloudDeficit.bassDominant;
  if (!preCloudDeficit.bassDominant) {
    deficit.bassDominant = false;
  }
  const corners = detectRoomCorners(evalRoom, struct);
  const flutterPairs = detectFlutterWallPairs(evalRoom, struct);
  const firstHits = detectFirstReflectionPoints(evalRoom, struct);
  const rearZone = detectRearDiffuserZone(evalRoom, struct);

  // Step 1: Place Rear-Wall Schroeder QRD Diffuser when profile values diffusion & spaciousness
  const wantsQrd =
    options.enableQrd !== false &&
    rearZone !== null &&
    (profile.preferDiffuserRear || targetRt60 >= 0.95);

  if (wantsQrd) {
    const rw = rearZone.wall;
    const qrdOrder = profile.qrdOrder || 7;
    const qrdFreqHz = profile.qrdFreqHz || 550;
    const approxDepth = 0.5 * (343 / qrdFreqHz) * ((qrdOrder - 1) / qrdOrder) + 0.14;
    const qrdInset = Math.min(0.62, approxDepth + 0.12);

    const qx1 = rw.x1 + rw.tx * rearZone.u0 + rw.inx * qrdInset;
    const qy1 = rw.y1 + rw.ty * rearZone.u0 + rw.iny * qrdInset;
    const qx2 = rw.x1 + rw.tx * rearZone.u1 + rw.inx * qrdInset;
    const qy2 = rw.y1 + rw.ty * rearZone.u1 + rw.iny * qrdInset;

    if (
      _optValidateSegment(qx1, qy1, qx2, qy2, evalRoom, struct, placedTreatmentWalls, {
        wallMargin: 0.08,
        actorMargin: 0.95,
        losMargin: 0.45,
      })
    ) {
      // Ensure QRD front active normal points into room interior (aligned with rw.inx, rw.iny)
      const qrdTest = generateQRDDiffuser(qx1, qy1, qx2, qy2, {
        N: qrdOrder,
        designFreqHz: qrdFreqHz,
        flipNormal: false,
        material: 'oak',
        isTreatment: true,
        heightRatio: 0.78,
      });
      const dotIn = qrdTest
        ? qrdTest.normal.x * rw.inx + qrdTest.normal.y * rw.iny
        : 1;
      const qrd =
        dotIn < 0
          ? generateQRDDiffuser(qx1, qy1, qx2, qy2, {
              N: qrdOrder,
              designFreqHz: qrdFreqHz,
              flipNormal: true,
              material: 'oak',
              isTreatment: true,
              heightRatio: 0.78,
            })
          : qrdTest;

      if (qrd && qrd.walls.length > 0) {
        // Verify QRD backing plate stays safely inside room bounds
        const backWall = qrd.walls.find((w) => w.qrdRole === 'back');
        const backOk =
          !backWall ||
          (struct.isInsideOuter(backWall.x1, backWall.y1, 0.02) &&
            struct.isInsideOuter(backWall.x2, backWall.y2, 0.02));
        if (backOk) {
          for (const qw of qrd.walls) {
            qw.isAutoTreatment = true;
            qw.treatmentKind = 'qrd';
            qw.treatmentRole = `Rear QRD-${qrdOrder} Diffuser`;
          }
          placedTreatmentWalls.push(...qrd.walls);
          placedItems.push({
            id: qrd.groupId,
            kind: 'qrd',
            role: `Rear QRD-${qrdOrder} Diffuser`,
            material: 'oak',
            lengthMeters: qrd.length,
            heightRatio: 0.78,
            areaSqm: qrd.length * H * 0.78,
            costUsd: qrd.length * H * 0.78 * TREATMENT_UNIT_COSTS.qrd,
            qrdOrder,
            designFreqHz: qrdFreqHz,
          });
          qrdMetaInfo = {
            wallIndex: rw.index,
            u0: rearZone.u0,
            u1: rearZone.u1,
          };
        }
      }
    }
  }

  // Step 2: Generate prioritized physical candidate slots
  const rawCandidates = _optGenerateCandidates(
    evalRoom,
    struct,
    deficit,
    profile,
    corners,
    flutterPairs,
    firstHits,
    qrdMetaInfo
  );

  // Filter valid interior candidates up front
  const candidates = rawCandidates.filter((c) =>
    _optValidateSegment(c.x1, c.y1, c.x2, c.y2, evalRoom, struct, placedTreatmentWalls, {
      wallMargin: c.isCorner ? 0.04 : c.isCloud ? 0.95 : 0.08,
      actorMargin: c.isCloud ? 1.35 : 0.75,
      pillarMargin: c.isCloud ? 0.65 : 0.28,
      losMargin: c.isCloud ? 1.25 : 0.55,
      checkLOS: true,
    })
  );

  // Step 3: Greedy Multi-Band Eyring Optimization Loop
  let currentWalls = baseWalls.concat(placedTreatmentWalls);
  let currentAc = computeRoomAcoustics(evalRoom, currentWalls);
  let currentCost = _optEvaluateCost(currentAc, deficit, profile);

  const usedIndices = new Set();
  const usedSlotKeys = new Set();
  const absorberIndices = []; // indices into placedTreatmentWalls / placedItems for fine polish
  const maxSteps = Math.min(candidates.length, 32);

  for (let step = 0; step < maxSteps; step++) {
    // Stop early if already converged tightly across mid & bass bands
    const midErr = Math.abs(currentAc.rt60Eyring - targetRt60) / targetRt60;
    const bassRt = 0.5 * (currentAc.eyringBands[0] + currentAc.eyringBands[1]);
    const bassTarget = 0.5 * (deficit.targetRt60Bands[0] + deficit.targetRt60Bands[1]);
    const bassErr = Math.abs(bassRt - bassTarget) / Math.max(0.2, bassTarget);
    if (midErr < 0.025 && bassErr < 0.14) break;

    let bestIdx = -1;
    let bestScore = -Infinity;
    let bestHeightRatio = 1.0;
    let bestAc = null;
    let bestNewCost = currentCost;

    for (let i = 0; i < candidates.length; i++) {
      if (usedIndices.has(i)) continue;
      const cand = candidates[i];
      if (cand.slotKey && usedSlotKeys.has(cand.slotKey)) continue;

      // Skip cloud baffles while perimeter panels/traps are still making strong progress
      if (cand.isCloud && step < 4 && candidates.some((oc, oi) => !usedIndices.has(oi) && !oc.isCloud)) {
        continue;
      }

      // Collision-check against already-placed treatments
      if (
        !_optValidateSegment(cand.x1, cand.y1, cand.x2, cand.y2, evalRoom, struct, placedTreatmentWalls, {
          wallMargin: cand.isCorner ? 0.04 : cand.isCloud ? 0.95 : 0.08,
          actorMargin: cand.isCloud ? 1.35 : 0.75,
          pillarMargin: cand.isCloud ? 0.65 : 0.28,
          overlapMargin: cand.isCloud ? 0.85 : 0.18,
          losMargin: cand.isCloud ? 1.25 : 0.55,
          checkLOS: true,
        })
      ) {
        continue;
      }

      // Evaluate full candidate first
      const fullHr = cand.heightRatio ?? 1.0;
      const testWall = _optMakeTreatmentWall(cand, fullHr);
      currentWalls.push(testWall);
      let acTest = computeRoomAcoustics(evalRoom, currentWalls);
      let hrChosen = fullHr;
      let costTest = _optEvaluateCost(acTest, deficit, profile);

      // If full height overshoots below targetRt60, bisect heightRatio in [0.18, fullHr] for smooth lock!
      if (acTest.rt60Eyring < targetRt60 * 0.98 && currentAc.rt60Eyring > targetRt60) {
        let lo = 0.18;
        let hi = fullHr;
        let bestLocalHr = fullHr;
        let bestLocalCost = costTest;
        let bestLocalAc = acTest;
        for (let iter = 0; iter < 10; iter++) {
          const mid = 0.5 * (lo + hi);
          testWall.heightRatio = mid;
          const acMid = computeRoomAcoustics(evalRoom, currentWalls);
          const cMid = _optEvaluateCost(acMid, deficit, profile);
          if (cMid < bestLocalCost) {
            bestLocalCost = cMid;
            bestLocalHr = mid;
            bestLocalAc = acMid;
          }
          if (acMid.rt60Eyring < targetRt60) {
            hi = mid;
          } else {
            lo = mid;
          }
        }
        hrChosen = bestLocalHr;
        costTest = bestLocalCost;
        acTest = bestLocalAc;
      }

      currentWalls.pop();

      const improvement = currentCost - costTest;
      if (improvement <= 1e-4) continue;

      // Combine physical cost reduction with architectural placement priority (corners, first-refl, flutter)
      const priorityMult = 1.0 + Math.min(0.45, Math.max(0, cand.priority) * 0.0028);
      const score = improvement * priorityMult;

      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
        bestHeightRatio = hrChosen;
        bestAc = acTest;
        bestNewCost = costTest;
      }
    }

    if (bestIdx < 0) break;

    const chosen = candidates[bestIdx];
    usedIndices.add(bestIdx);
    if (chosen.slotKey) usedSlotKeys.add(chosen.slotKey);

    const wallObj = _optMakeTreatmentWall(chosen, bestHeightRatio);
    placedTreatmentWalls.push(wallObj);
    currentWalls.push(wallObj);
    currentAc = bestAc;
    currentCost = bestNewCost;

    const segLen = _optSegLen(wallObj);
    const areaSqm = segLen * H * wallObj.heightRatio;
    const unitCost = TREATMENT_UNIT_COSTS[chosen.material] || TREATMENT_UNIT_COSTS.foam;
    const itemIdx = placedItems.length;
    placedItems.push({
      id: wallObj.id,
      kind: chosen.kind,
      role: chosen.role,
      material: chosen.material,
      lengthMeters: segLen,
      heightRatio: wallObj.heightRatio,
      areaSqm,
      costUsd: areaSqm * unitCost,
    });
    absorberIndices.push({ wallRef: wallObj, itemRef: placedItems[itemIdx], baseHr: wallObj.heightRatio });
  }

  // Step 4: Fine Global Height-Ratio Polish (lock Eyring RT60 cleanly onto targetRt60!)
  if (absorberIndices.length > 0 && Math.abs(currentAc.rt60Eyring - targetRt60) / targetRt60 > 0.025) {
    const needLessAbs = currentAc.rt60Eyring < targetRt60;
    const needMoreAbs = currentAc.rt60Eyring > targetRt60;
    if (needLessAbs || needMoreAbs) {
      let lo = needLessAbs ? 0.16 : 1.0;
      let hi = needLessAbs ? 1.0 : 1.8;
      let bestScale = 1.0;
      let bestPolishCost = currentCost;

      for (let iter = 0; iter < 14; iter++) {
        const s = 0.5 * (lo + hi);
        for (const entry of absorberIndices) {
          entry.wallRef.heightRatio = Math.max(0.15, Math.min(1.0, entry.baseHr * s));
        }
        const acTry = computeRoomAcoustics(evalRoom, currentWalls);
        const cTry = _optEvaluateCost(acTry, deficit, profile);
        if (cTry < bestPolishCost) {
          bestPolishCost = cTry;
          bestScale = s;
        }
        if (acTry.rt60Eyring < targetRt60) {
          hi = s;
        } else {
          lo = s;
        }
      }

      for (const entry of absorberIndices) {
        const hr = Math.max(0.15, Math.min(1.0, entry.baseHr * bestScale));
        entry.wallRef.heightRatio = hr;
        const areaSqm = entry.itemRef.lengthMeters * H * hr;
        entry.itemRef.heightRatio = hr;
        entry.itemRef.areaSqm = areaSqm;
        const unitCost = TREATMENT_UNIT_COSTS[entry.itemRef.material] || TREATMENT_UNIT_COSTS.foam;
        entry.itemRef.costUsd = areaSqm * unitCost;
      }
      currentAc = computeRoomAcoustics(evalRoom, currentWalls);
    }
  }

  // Measure full Before -> After metrics (RT60, STI, C80, EDT)
  const optimizedRoom = {
    ...evalRoom,
    walls: currentWalls,
  };
  const after = _optMeasureMetrics(optimizedRoom, currentWalls);

  // Aggregate budget, area, and treatment breakdown
  const counts = { basstrap: 0, foam: 0, velvet: 0, qrd: 0, cloud: 0 };
  const areaByKind = { basstrap: 0, foam: 0, velvet: 0, qrd: 0, cloud: 0 };
  let totalAreaSqm = 0;
  let totalCostUsd = 0;

  for (const item of placedItems) {
    totalAreaSqm += item.areaSqm;
    totalCostUsd += item.costUsd;
    if (item.kind === 'qrd') {
      counts.qrd++;
      areaByKind.qrd += item.areaSqm;
    } else if (item.kind === 'ceiling-cloud') {
      counts.cloud++;
      areaByKind.cloud += item.areaSqm;
    } else if (item.material === 'basstrap') {
      counts.basstrap++;
      areaByKind.basstrap += item.areaSqm;
    } else if (item.material === 'velvet') {
      counts.velvet++;
      areaByKind.velvet += item.areaSqm;
    } else {
      counts.foam++;
      areaByKind.foam += item.areaSqm;
    }
    if (item.kind === 'baffle') counts.cloud++;
  }

  const beforeRtErr = Math.abs(before.rt60Eyring - targetRt60);
  const afterRtErr = Math.abs(after.rt60Eyring - targetRt60);
  const errorReductionPct =
    beforeRtErr > 1e-4 ? Math.max(0, ((beforeRtErr - afterRtErr) / beforeRtErr) * 100) : 100;

  const mixParts = [];
  if (counts.basstrap > 0) mixParts.push(`${counts.basstrap} Trap${counts.basstrap > 1 ? 's' : ''}`);
  if (counts.foam > 0) mixParts.push(`${counts.foam} Foam`);
  if (counts.velvet > 0) mixParts.push(`${counts.velvet} Velvet`);
  if (counts.qrd > 0) mixParts.push(`${counts.qrd} QRD`);
  if (ceilingCloudApplied) mixParts.push('Cloud');
  const mixSummary = mixParts.length > 0 ? mixParts.join(' · ') : 'Baseline Tuned';

  return {
    profileId: profile.id,
    profileName: profile.name,
    targetRt60,
    initialSnapshot,
    optimizedWalls: currentWalls,
    optimizedRoom,
    ceilingMaterial: effectiveCeiling,
    floorMaterial: effectiveFloor,
    ceilingCloudApplied,
    shellRefinished,
    before,
    after,
    beforeRtErr,
    afterRtErr,
    errorReductionPct,
    deficit,
    cornersDetected: corners.length,
    flutterPairsDetected: flutterPairs.length,
    firstReflectionsDetected: firstHits.length,
    treatments: placedItems,
    counts,
    areaByKind,
    totalAreaSqm,
    totalCostUsd,
    mixSummary,
    converged: afterRtErr <= Math.max(0.08, targetRt60 * 0.14),
  };
}
