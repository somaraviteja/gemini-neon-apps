/**
 * 2D Spatial Audience Coverage Heatmap & Grid Scanner (Milestone M19)
 *
 * Evaluates a fast regular interior audience seat grid (default 28×18 across the
 * active room's acoustic footprint, strictly excluding exterior space, solid walls,
 * treatment baffles, QRD well blocks, and structural pillars) using geometric direct
 * sound + exact 1st-order specular wall reflections + 2.5D floor/ceiling bounces +
 * Barron-Lee revised statistical diffuse reverberant energy.
 *
 * Computes per-seat ISO 3382 & IEC 60268-16 metrics:
 * - Clarity C80 (dB): Early (0–80 ms) to Late (>80 ms) acoustic energy ratio
 * - Speech Transmission Index (STI, 0.05–0.99): Closed-form Schroeder MTF across 14 mod freqs
 * - SPL Uniformity (ΔSPL in dB) & Direct-to-Reverberant Ratio (DRR in dB)
 * - Local Early Decay Time (EDT in s): Analytical backward-integrated -10 dB decay × 6
 * - Audience Coverage Grade, % seats within ±3 dB, % seats STI ≥ 0.60, % seats C80 ≥ 0 dB
 * - Best Seat (sweet-spot) locator, Marching-Squares iso-contours, and bilinear hover sampling
 */

import { AIR_ATTENUATION, getMaterial } from './materials.js';
import { SPEED_OF_SOUND } from './fdtd.js';
import { WORLD_WIDTH, WORLD_HEIGHT } from './presets.js';
import { computeRoomAcoustics } from './raytracer.js';
import { extractEffectiveAcousticBox } from './eigenmodes.js';

export const DEFAULT_COVERAGE_COLS = 28;
export const DEFAULT_COVERAGE_ROWS = 18;

export const COVERAGE_METRICS = {
  C80: 'c80',
  STI: 'sti',
  SPL: 'spl',
  EDT: 'edt',
};

export const COVERAGE_METRIC_ORDER = ['c80', 'sti', 'spl', 'edt'];

/** Standard IEC 60268-16 14 modulation frequencies (Hz) for Schroeder MTF -> STI */
const _COV_MOD_FREQS = [0.63, 0.8, 1.0, 1.25, 1.6, 2.0, 2.5, 3.15, 4.0, 5.0, 6.3, 8.0, 10.0, 12.5];
const _COV_TWO_PI = Math.PI * 2;
const _COV_LN1E6 = Math.log(1e6); // 13.815510557964274 (exact -60 dB energy decay factor)

/**
 * Perceptual dark-obsidian heatmap scales & iso-contour specs for each metric.
 * Stops are `[t in 0..1, r, g, b]` linearly interpolated in RGB.
 */
export const COVERAGE_METRIC_SPECS = {
  c80: {
    id: 'c80',
    label: 'Clarity C80',
    shortLabel: 'C80',
    unit: 'dB',
    min: -6,
    max: 12,
    contours: [-4, -2, 0, 2, 4, 8, 12, 16],
    highlightContour: 0,
    tickLabels: ['-6 dB', '0 dB', '+12 dB'],
    subtitle: 'Crisp Green/Cyan vs. Muddy Purple',
    stops: [
      [0.0, 88, 28, 155],    // Muddy reverberant deep purple
      [0.24, 124, 58, 237],  // Violet reverberant zone
      [0.40, 59, 130, 246],  // Transition cobalt-blue (~0 dB border)
      [0.62, 34, 211, 238],  // Crisp electric cyan sweet spot
      [0.84, 16, 185, 129],  // Vivid emerald clarity
      [1.0, 110, 245, 200],  // Ultra-dry studio mint
    ],
    format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`,
  },
  sti: {
    id: 'sti',
    label: 'Speech STI',
    shortLabel: 'STI',
    unit: '',
    min: 0.25,
    max: 0.90,
    contours: [0.30, 0.45, 0.60, 0.75, 0.85],
    highlightContour: 0.60,
    tickLabels: ['0.25 Poor', '0.60 Good', '0.90 Exc'],
    subtitle: 'Intelligible Speech vs. Poor Pockets',
    stops: [
      [0.0, 148, 24, 92],    // Bad/Poor magenta-crimson
      [0.24, 225, 68, 88],   // Poor coral-red
      [0.44, 245, 158, 11],  // Fair warm amber (0.45–0.58)
      [0.62, 45, 212, 191],  // Good teal threshold (>= 0.60)
      [0.82, 16, 185, 129],  // Excellent emerald (>= 0.75)
      [1.0, 56, 226, 255],   // Broadcast-grade cyan
    ],
    format: (v) => v.toFixed(2),
  },
  spl: {
    id: 'spl',
    label: 'SPL Uniformity',
    shortLabel: 'SPL',
    unit: 'dB',
    min: -7,
    max: 7,
    contours: [-6, -3, 0, 3, 6],
    highlightContour: 0,
    tickLabels: ['-7 dB', '0 dB', '+7 dB'],
    subtitle: 'ΔSPL vs. Room Mean (±3 dB Band)',
    stops: [
      [0.0, 67, 56, 202],    // Quiet shadow indigo
      [0.25, 56, 142, 232],  // Slightly soft azure (-3.5 dB)
      [0.50, 20, 184, 166],  // Uniform ideal teal (0 dB)
      [0.75, 245, 158, 11],  // Elevated warm amber (+3.5 dB)
      [1.0, 239, 68, 68],    // Loud hot-spot coral-red (+7 dB)
    ],
    format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`,
  },
  edt: {
    id: 'edt',
    label: 'Early Decay EDT',
    shortLabel: 'EDT',
    unit: 's',
    min: 0.15,
    max: 3.5,
    contours: [0.25, 0.4, 0.8, 1.5, 2.5, 3.5],
    highlightContour: 1.5,
    tickLabels: ['0.2s Tight', '1.5s Hall', '3.5s Lush'],
    subtitle: 'Local 0→-10 dB Early Decay Time',
    stops: [
      [0.0, 34, 211, 238],   // Tight studio cyan
      [0.26, 20, 184, 166],  // Controlled speech teal
      [0.52, 245, 158, 11],  // Warm concert hall gold
      [0.78, 217, 70, 239],  // Rich reverberant orchid
      [1.0, 126, 34, 206],   // Cathedral deep violet
    ],
    format: (v) => `${v.toFixed(2)} s`,
  },
};

/* ── Internal Geometry Helpers (namespaced `_cov*` to prevent bundler collisions) ── */

function _covClamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function _covPointInPolygon(px, py, pts) {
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

function _covPolygonAreaAbs(pts) {
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return Math.abs(sum) * 0.5;
}

function _covDistToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-10) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function _covPointInQrdBlock(px, py, blk) {
  if (!blk) return false;
  const dx = px - blk.ox;
  const dy = py - blk.oy;
  const u = dx * blk.tx + dy * blk.ty;
  const v = dx * blk.nx + dy * blk.ny;
  const minU = Math.min(blk.u0, blk.u1) - 0.04;
  const maxU = Math.max(blk.u0, blk.u1) + 0.04;
  const minV = Math.min(blk.frontOffset, blk.backOffset) - 0.04;
  const maxV = Math.max(blk.frontOffset, blk.backOffset) + 0.04;
  return u >= minU && u <= maxU && v >= minV && v <= maxV;
}

function _covExtractClosedLoops(walls) {
  if (!walls || walls.length < 3) return [];
  const used = new Uint8Array(walls.length);
  const loops = [];
  const tol = 0.08;
  const samePt = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by) <= tol;

  for (let i = 0; i < walls.length; i++) {
    if (used[i] || walls[i].isTreatment || walls[i].acousticsIgnore || walls[i].rayIgnore) continue;
    const w0 = walls[i];
    const chain = [
      { x: w0.x1, y: w0.y1 },
      { x: w0.x2, y: w0.y2 },
    ];
    const chainIndices = [i];
    let closed = false;

    for (let step = 0; step < walls.length; step++) {
      const tail = chain[chain.length - 1];
      if (chain.length >= 4 && samePt(tail.x, tail.y, chain[0].x, chain[0].y)) {
        chain.pop();
        closed = true;
        break;
      }
      let nextIdx = -1;
      let nextPt = null;
      for (let j = 0; j < walls.length; j++) {
        if (
          used[j] ||
          walls[j].isTreatment ||
          walls[j].acousticsIgnore ||
          walls[j].rayIgnore ||
          chainIndices.includes(j)
        ) {
          continue;
        }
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
      chainIndices.push(nextIdx);
      chain.push(nextPt);
    }

    if (closed && chain.length >= 3) {
      for (const idx of chainIndices) used[idx] = 1;
      loops.push({ points: chain, area: _covPolygonAreaAbs(chain) });
    }
  }

  loops.sort((a, b) => b.area - a.area);
  return loops;
}

function _covIntersectRaySegment(px, py, dx, dy, w) {
  const vx = w.x2 - w.x1;
  const vy = w.y2 - w.y1;
  const denom = dx * vy - dy * vx;
  if (Math.abs(denom) < 1e-9) return null;

  const qx = w.x1 - px;
  const qy = w.y1 - py;
  const t = (qx * vy - qy * vx) / denom;
  if (t <= 1e-4) return null;

  const u = (qx * dy - qy * dx) / denom;
  if (u < -1e-5 || u > 1 + 1e-5) return null;

  return {
    t,
    u,
    x: px + t * dx,
    y: py + t * dy,
  };
}

function _covHasLineOfSight(x1, y1, x2, y2, activeWalls, ignoreIdx = -1) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-5) return true;
  const invD = 1 / dist;
  const ux = dx * invD;
  const uy = dy * invD;

  // Fast AABB rejection per wall before exact ray-segment intersection
  const minX = (x1 < x2 ? x1 : x2) - 0.02;
  const maxX = (x1 > x2 ? x1 : x2) + 0.02;
  const minY = (y1 < y2 ? y1 : y2) - 0.02;
  const maxY = (y1 > y2 ? y1 : y2) + 0.02;

  for (let i = 0; i < activeWalls.length; i++) {
    if (i === ignoreIdx) continue;
    const w = activeWalls[i];
    if (w.maxX < minX || w.minX > maxX || w.maxY < minY || w.minY > maxY) continue;
    const hit = _covIntersectRaySegment(x1, y1, ux, uy, w);
    if (hit && hit.t < dist - 1e-3) {
      return false;
    }
  }
  return true;
}

/**
 * Prepare geometry lookup structure for fast interior air & wall clearance checks.
 */
function _covBuildRoomGeometryCache(room, box, options = {}) {
  const walls = Array.isArray(room && room.walls) ? room.walls : [];
  const loops = room && !room.ellipse ? _covExtractClosedLoops(walls) : [];
  const outerLoop = loops.length > 0 && loops[0].area > 4 ? loops[0] : null;
  const pillarLoops =
    outerLoop && loops.length > 1
      ? loops.slice(1).filter((lp) => lp.area > 0.04 && lp.area < outerLoop.area * 0.5)
      : [];

  const solidWalls = [];
  const qrdBlocks = [];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.qrdWellBlock) {
      qrdBlocks.push(w.qrdWellBlock);
    }
    if (w.rayIgnore) continue;
    const minX = Math.min(w.x1, w.x2);
    const maxX = Math.max(w.x1, w.x2);
    const minY = Math.min(w.y1, w.y2);
    const maxY = Math.max(w.y1, w.y2);
    const clearance = Math.max(0.16, (w.thickness || 0.22) * 0.62);
    solidWalls.push({
      wall: w,
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      minX,
      maxX,
      minY,
      maxY,
      clearance,
    });
  }

  return {
    room,
    box,
    outerLoop,
    pillarLoops,
    solidWalls,
    qrdBlocks,
    solidMask: options.solidMask || null,
    solidNx: options.solidNx || 0,
    solidNy: options.solidNy || 0,
    worldWidth: options.worldWidth || WORLD_WIDTH,
    worldHeight: options.worldHeight || WORLD_HEIGHT,
  };
}

function _covIsPointAir(wx, wy, geomCache) {
  const { room, box, outerLoop, pillarLoops, solidWalls, qrdBlocks, solidMask, solidNx, solidNy, worldWidth, worldHeight } =
    geomCache;

  // 1. Envelope check (ellipse vs. outer structural polygon vs. bounding box)
  let inside = false;
  if (room && room.ellipse) {
    const dx = (wx - room.ellipse.cx) / room.ellipse.rx;
    const dy = (wy - room.ellipse.cy) / room.ellipse.ry;
    inside = dx * dx + dy * dy < 0.965;
  } else if (outerLoop) {
    inside = _covPointInPolygon(wx, wy, outerLoop.points);
    if (inside && pillarLoops.length > 0) {
      for (let p = 0; p < pillarLoops.length; p++) {
        if (_covPointInPolygon(wx, wy, pillarLoops[p].points)) {
          return false;
        }
      }
    }
  } else {
    inside = wx > box.minX + 0.14 && wx < box.maxX - 0.14 && wy > box.minY + 0.14 && wy < box.maxY - 0.14;
  }

  if (!inside) return false;

  // 2. Exclude cells overlapping any architectural wall, treatment baffle, or pillar edge
  for (let i = 0; i < solidWalls.length; i++) {
    const sw = solidWalls[i];
    const c = sw.clearance;
    if (wx < sw.minX - c || wx > sw.maxX + c || wy < sw.minY - c || wy > sw.maxY + c) continue;
    if (_covDistToSegment(wx, wy, sw.x1, sw.y1, sw.x2, sw.y2) < c) {
      return false;
    }
  }

  // 3. Exclude stepped QRD diffuser well-backing solid blocks
  for (let i = 0; i < qrdBlocks.length; i++) {
    if (_covPointInQrdBlock(wx, wy, qrdBlocks[i])) {
      return false;
    }
  }

  // 4. Optional FDTD solidMask exclusion (ensures 100% agreement with FDTD rasterization)
  if (solidMask && solidNx > 0 && solidNy > 0) {
    const gx = Math.max(0, Math.min(solidNx - 1, Math.floor((wx / worldWidth) * solidNx)));
    const gy = Math.max(0, Math.min(solidNy - 1, Math.floor((wy / worldHeight) * solidNy)));
    if (solidMask[gy * solidNx + gx]) {
      return false;
    }
  }

  return true;
}

/**
 * Check whether world coordinate (wx, wy) is a valid interior air seat
 * (strictly inside room envelope and outside all walls, baffles, QRD blocks, and pillars).
 */
export function isSeatInRoomAir(room, wx, wy, options = {}) {
  const box = options.box || extractEffectiveAcousticBox(room);
  const geomCache = _covBuildRoomGeometryCache(room, box, options);
  return _covIsPointAir(wx, wy, geomCache);
}

/**
 * Resolve active acoustic sources (handling both single `room.source` and multi-source ensemble).
 */
function _covResolveSources(room, ceilingHeight, options = {}) {
  const earHeight = options.earHeight ?? 1.5;
  const rawSources =
    Array.isArray(options.sources) && options.sources.length > 0
      ? options.sources
      : room && room.source
        ? [room.source]
        : [{ x: WORLD_WIDTH * 0.5, y: WORLD_HEIGHT * 0.5 }];

  const out = [];
  for (let i = 0; i < rawSources.length; i++) {
    const s = rawSources[i];
    if (!s || s.muted) continue;
    const gain = typeof s.gain === 'number' ? Math.max(0, s.gain) : 1.0;
    if (gain <= 0.01) continue;
    const elDeg = _covClamp(
      typeof s.elevationDeg === 'number'
        ? s.elevationDeg
        : typeof options.sourceElevationDeg === 'number'
          ? options.sourceElevationDeg
          : 0,
      -45,
      75
    );
    const elRad = (elDeg * Math.PI) / 180;
    const z = _covClamp(earHeight + 3.2 * Math.tan(elRad), 0.35, Math.max(0.8, ceilingHeight - 0.35));
    out.push({
      id: s.id || `S${i + 1}`,
      x: s.x,
      y: s.y,
      z,
      gain,
      power: gain * gain,
      elevationDeg: elDeg,
    });
  }

  if (out.length === 0 && room && room.source) {
    out.push({
      id: 'S1',
      x: room.source.x,
      y: room.source.y,
      z: earHeight,
      gain: 1.0,
      power: 1.0,
      elevationDeg: 0,
    });
  }
  return out;
}

/**
 * Compute exact local EDT (seconds) from discrete reflection arrivals + exponential diffuse tail
 * using analytical backward Schroeder integration E_rem(t) = 0.1 * E_tot -> EDT = 6 * t(-10 dB).
 */
function _covComputeLocalEDT(arrivals, arrivalCount, revEnergy, tMix, tauE, totalEnergy, rt60) {
  if (totalEnergy <= 1e-15) return rt60 * 0.92;
  const targetRem = 0.1 * totalEnergy; // -10 dB threshold

  // Sort discrete arrival indices (small array, typically 4..60 entries — fast insertion sort)
  // arrivals stores pairs [relTimeSec, energy] packed into Float64Array
  for (let i = 1; i < arrivalCount; i++) {
    const t = arrivals[i * 2];
    const e = arrivals[i * 2 + 1];
    let j = i - 1;
    while (j >= 0 && arrivals[j * 2] > t) {
      arrivals[(j + 1) * 2] = arrivals[j * 2];
      arrivals[(j + 1) * 2 + 1] = arrivals[j * 2 + 1];
      j--;
    }
    arrivals[(j + 1) * 2] = t;
    arrivals[(j + 1) * 2 + 1] = e;
  }

  // Track remaining discrete energy strictly AFTER each arrival time
  let remDiscrete = totalEnergy - revEnergy;
  let prevT = 0;

  // Helper: remaining diffuse energy at time t
  const revAt = (t) => (t <= tMix ? revEnergy : revEnergy * Math.exp(-(t - tMix) / tauE));

  let t10 = null;

  for (let i = 0; i < arrivalCount; i++) {
    const ti = arrivals[i * 2];
    const ei = arrivals[i * 2 + 1];

    // Check continuous exponential decay interval (prevT, ti] before arrival i is subtracted
    const remBefore = remDiscrete + revAt(ti);
    if (remBefore <= targetRem) {
      // Crossed -10 dB smoothly during exponential tail between max(prevT, tMix) and ti
      const neededRev = targetRem - remDiscrete;
      if (neededRev > 1e-15 && revEnergy > neededRev) {
        t10 = tMix + tauE * Math.log(revEnergy / neededRev);
      } else {
        t10 = ti;
      }
      break;
    }

    // Subtract impulse i at time ti
    remDiscrete = Math.max(0, remDiscrete - ei);
    const remAfter = remDiscrete + revAt(ti);
    if (remAfter <= targetRem) {
      // Discrete early reflection pushed EDC across -10 dB at time ti (smooth sub-frame interpolation)
      const drop = Math.max(1e-15, remBefore - remAfter);
      const frac = _covClamp((remBefore - targetRem) / drop, 0, 1);
      // Avoid 0.000s artifact when direct sound alone > 90%: anchor to realistic early transition
      const effectiveT = i === 0 ? Math.max(0.012, tMix * 0.55 * frac + 0.010) : prevT + (ti - prevT) * (0.5 + 0.5 * frac);
      t10 = effectiveT;
      break;
    }
    prevT = ti;
  }

  // If still above -10 dB after all discrete early reflections, solve exact exponential tail crossing!
  if (t10 === null) {
    if (revEnergy > targetRem) {
      t10 = tMix + tauE * Math.log(revEnergy / targetRem);
    } else {
      t10 = Math.max(prevT, tMix);
    }
  }

  return _covClamp(t10 * 6.0, 0.06, Math.max(0.25, rt60 * 1.35));
}

/**
 * Compute exact closed-form Schroeder MTF -> Speech Transmission Index (STI in [0.05, 0.99])
 * from discrete early arrivals + continuous exponential reverberant tail.
 */
function _covComputeSeatSTI(arrivals, arrivalCount, revEnergy, tMix, tauE, totalEnergy) {
  if (totalEnergy <= 1e-15) return 0.5;
  const invTotal = 1 / totalEnergy;
  let tiSum = 0;

  for (let m = 0; m < _COV_MOD_FREQS.length; m++) {
    const omega = _COV_TWO_PI * _COV_MOD_FREQS[m];
    let re = 0;
    let im = 0;

    for (let i = 0; i < arrivalCount; i++) {
      const dt = arrivals[i * 2];
      const e = arrivals[i * 2 + 1];
      const ph = omega * dt;
      re += e * Math.cos(ph);
      im -= e * Math.sin(ph);
    }

    // Closed-form Fourier transform of (revEnergy / tauE) * exp(-(t - tMix)/tauE) * u(t - tMix):
    //   revEnergy * exp(-j * omega * tMix) / (1 + j * omega * tauE)
    if (revEnergy > 1e-15) {
      const wTau = omega * tauE;
      const denom = 1 + wTau * wTau;
      const cosM = Math.cos(omega * tMix);
      const sinM = Math.sin(omega * tMix);
      const scale = revEnergy / denom;
      // (cosM - j sinM) * (1 - j wTau) = (cosM - wTau*sinM) - j*(sinM + wTau*cosM)
      re += scale * (cosM - wTau * sinM);
      im -= scale * (sinM + wTau * cosM);
    }

    const mtf = _covClamp(Math.hypot(re, im) * invTotal, 0.001, 0.999);
    const snr = _covClamp(10 * Math.log10(mtf / (1 - mtf)), -15, 15);
    tiSum += (snr + 15) / 30;
  }

  return _covClamp(tiSum / _COV_MOD_FREQS.length, 0.05, 0.989);
}

/**
 * Evaluate overall Audience Coverage Grade from KPI percentages.
 */
function _covComputeGrade(pctWithin3dB, pctGoodSti, pctGoodC80) {
  const score = 0.36 * pctWithin3dB + 0.38 * pctGoodSti + 0.26 * pctGoodC80;
  let grade = 'D';
  if (score >= 84) grade = 'A+';
  else if (score >= 72) grade = 'A';
  else if (score >= 58) grade = 'B';
  else if (score >= 40) grade = 'C';
  return { grade, gradeScore: score };
}

/**
 * Compute full 2D Spatial Audience Coverage Grid Scan across the active room.
 *
 * @param {object} room - Active room architecture (walls, source, listener, ceilingHeight, ellipse, etc.)
 * @param {object} [acousticsOverride] - Precomputed `computeRoomAcoustics(room)` snapshot
 * @param {object} [options] - `{ cols=28, rows=18, sources, sourceElevationDeg, solidMask, solidNx, solidNy, version }`
 * @returns {object} Complete spatial coverage scan with per-seat grids, KPIs, Best Seat, and metadata
 */
export function computeAudienceCoverageScan(room, acousticsOverride = null, options = {}) {
  const acoustics = acousticsOverride || computeRoomAcoustics(room);
  const cols = Math.max(8, Math.min(64, Math.floor(options.cols ?? DEFAULT_COVERAGE_COLS)));
  const rows = Math.max(6, Math.min(48, Math.floor(options.rows ?? DEFAULT_COVERAGE_ROWS)));
  const box = options.box || extractEffectiveAcousticBox(room, acoustics);
  const H = room && room.ceilingHeight ? room.ceilingHeight : box.Lz || 8.0;
  const earHeight = options.earHeight ?? 1.5;

  const geomCache = _covBuildRoomGeometryCache(room, box, options);
  const sources = _covResolveSources(room, H, options);

  // Room global statistical reverberation parameters (Eyring mid-band 500/1kHz)
  const rt60 = Math.max(0.10, acoustics.rt60Eyring || 1.2);
  const tauE = rt60 / _COV_LN1E6; // Energy decay constant (s): exp(-T60 / tauE) = 1e-6 (-60 dB)
  const meanAlpha = _covClamp(
    acoustics.meanAlphaBands ? (acoustics.meanAlphaBands[3] + acoustics.meanAlphaBands[4]) * 0.5 : 0.15,
    0.015,
    0.95
  );
  const totalArea = Math.max(20, acoustics.totalSurfaceArea || 250);
  const volume = Math.max(20, acoustics.volume || 400);
  // Eyring room constant R_E = S * (-ln(1 - alpha)) / (1 - alpha) -> matches high-absorption studios accurately!
  const alphaEyring = -Math.log(1 - meanAlpha);
  const roomConstant = Math.max(4.0, (totalArea * alphaEyring) / Math.max(0.05, 1 - meanAlpha));
  const meanFreePath = (4 * volume) / totalArea;
  const tMix = _covClamp(meanFreePath / SPEED_OF_SOUND, 0.014, 0.042);
  const airM = (AIR_ATTENUATION[3] + AIR_ATTENUATION[4]) * 0.5; // Mid-band 500/1kHz atmospheric attenuation

  // Floor & ceiling mid-band energy reflection coefficients
  const floorMat = getMaterial((room && room.floorMaterial) || 'oak');
  const ceilMat = getMaterial((room && room.ceilingMaterial) || 'plaster');
  const floorRefl = 1 - (floorMat.absorption[3] + floorMat.absorption[4]) * 0.5;
  const ceilRefl = 1 - (ceilMat.absorption[3] + ceilMat.absorption[4]) * 0.5;

  // Precompute active reflection walls + 1st-order image sources ONCE per source
  const activeWalls = [];
  const rawWalls = Array.isArray(room && room.walls) ? room.walls : [];
  for (let i = 0; i < rawWalls.length; i++) {
    const w = rawWalls[i];
    if (w.rayIgnore) continue;
    const vx = w.x2 - w.x1;
    const vy = w.y2 - w.y1;
    const len = Math.hypot(vx, vy);
    if (len < 1e-4) continue;
    const nx = -vy / len;
    const ny = vx / len;
    const mat = getMaterial(w.material);
    const midAlpha = (mat.absorption[3] + mat.absorption[4]) * 0.5;
    const isQrd = w.primitiveType === 'qrd' && w.qrd && w.qrd.bandScattering;
    const reflEnergy = Math.max(0.02, (1 - midAlpha) * (w.heightRatio ?? 1.0));
    activeWalls.push({
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      minX: Math.min(w.x1, w.x2),
      maxX: Math.max(w.x1, w.x2),
      minY: Math.min(w.y1, w.y2),
      maxY: Math.max(w.y1, w.y2),
      nx,
      ny,
      len,
      reflEnergy,
      isQrd: Boolean(isQrd),
    });
  }

  // Precompute image source coordinates for each (source, wall) pair
  const perSourceImages = sources.map((src) => {
    const imgs = new Array(activeWalls.length);
    for (let i = 0; i < activeWalls.length; i++) {
      const w = activeWalls[i];
      const dSigned = (src.x - w.x1) * w.nx + (src.y - w.y1) * w.ny;
      imgs[i] = {
        ix: src.x - 2 * dSigned * w.nx,
        iy: src.y - 2 * dSigned * w.ny,
        dSigned,
      };
    }
    return imgs;
  });

  const totalCells = cols * rows;
  const seatMask = new Uint8Array(totalCells);
  const directLosMask = new Uint8Array(totalCells);
  const spl = new Float32Array(totalCells);
  const deltaSpl = new Float32Array(totalCells);
  const drr = new Float32Array(totalCells);
  const c80 = new Float32Array(totalCells);
  const sti = new Float32Array(totalCells);
  const edt = new Float32Array(totalCells);

  spl.fill(NaN);
  deltaSpl.fill(NaN);
  drr.fill(NaN);
  c80.fill(NaN);
  sti.fill(NaN);
  edt.fill(NaN);

  const cellW = box.Lx / cols;
  const cellH = box.Ly / rows;

  // Scratch arrival buffer reused across every seat (zero GC allocation in inner loop!)
  const maxArrivals = Math.max(32, sources.length * (activeWalls.length + 4));
  const arrivalBuf = new Float64Array(maxArrivals * 2);

  let validSeatCount = 0;
  let splSum = 0;
  let minSpl = Infinity;
  let maxSpl = -Infinity;
  let c80Sum = 0;
  let minC80 = Infinity;
  let maxC80 = -Infinity;
  let stiSum = 0;
  let minSti = Infinity;
  let maxSti = -Infinity;
  let edtSum = 0;
  let minEdt = Infinity;
  let maxEdt = -Infinity;
  let goodStiCount = 0;
  let goodC80Count = 0;

  const inv4Pi = 1 / (4 * Math.PI);
  const cInv = 1 / SPEED_OF_SOUND;
  const earlyDiffuseFrac = 1 - Math.exp(-Math.max(0, 0.080 - tMix) / tauE);
  const lateDiffuseFrac = 1 - earlyDiffuseFrac;
  const wallCount = activeWalls.length;
  // Cap explicit 1st-order ISM checks only if user drew >120 walls (normal rooms have 4..55 walls)
  const ismStep = wallCount > 120 ? Math.ceil(wallCount / 120) : 1;

  for (let gy = 0; gy < rows; gy++) {
    const wy = box.minY + (gy + 0.5) * cellH;
    const rowOff = gy * cols;

    for (let gx = 0; gx < cols; gx++) {
      const wx = box.minX + (gx + 0.5) * cellW;
      const idx = rowOff + gx;

      if (!_covIsPointAir(wx, wy, geomCache)) {
        seatMask[idx] = 0;
        continue;
      }

      seatMask[idx] = 1;
      validSeatCount++;

      let arrivalCount = 0;
      let minAbsTime = Infinity;
      let directEnergy = 0;
      let anyDirectLos = false;
      let totalRevEnergy = 0;

      // Accumulate direct + 1st-order specular wall + 2.5D floor/ceiling + Barron-Lee diffuse energy per source
      for (let sIdx = 0; sIdx < sources.length; sIdx++) {
        const src = sources[sIdx];
        const dx = wx - src.x;
        const dy = wy - src.y;
        const hDist = Math.hypot(dx, dy);
        const dz = src.z - earHeight;
        const dist3D = Math.hypot(hDist, dz);
        const safeD0 = Math.max(0.45, dist3D);
        const t0 = dist3D * cInv;
        if (t0 < minAbsTime) minAbsTime = t0;

        const los = _covHasLineOfSight(src.x, src.y, wx, wy, activeWalls, -1);
        if (los) anyDirectLos = true;

        const losAmp = los ? 1.0 : 0.22;
        const eDirect = src.power * losAmp * losAmp * inv4Pi * Math.exp(-airM * dist3D) / (safeD0 * safeD0);
        directEnergy += eDirect;

        if (arrivalCount < maxArrivals) {
          arrivalBuf[arrivalCount * 2] = t0;
          arrivalBuf[arrivalCount * 2 + 1] = eDirect;
          arrivalCount++;
        }

        // 2.5D Floor bounce & Ceiling canopy bounce
        const floorDist = Math.hypot(hDist, src.z + earHeight);
        const ceilDist = Math.hypot(hDist, Math.max(1.2, 2 * H - src.z - earHeight));
        const eFloor =
          src.power * (los ? 0.72 : 0.16) * floorRefl * inv4Pi * Math.exp(-airM * floorDist) / Math.max(0.36, floorDist * floorDist);
        const eCeil =
          src.power * 0.72 * ceilRefl * inv4Pi * Math.exp(-airM * ceilDist) / Math.max(0.36, ceilDist * ceilDist);

        if (arrivalCount < maxArrivals) {
          arrivalBuf[arrivalCount * 2] = floorDist * cInv;
          arrivalBuf[arrivalCount * 2 + 1] = eFloor;
          arrivalCount++;
        }
        if (arrivalCount < maxArrivals) {
          arrivalBuf[arrivalCount * 2] = ceilDist * cInv;
          arrivalBuf[arrivalCount * 2 + 1] = eCeil;
          arrivalCount++;
        }

        // Exact 1st-order Image Source reflections from room walls
        const imgs = perSourceImages[sIdx];
        for (let wi = 0; wi < wallCount; wi += ismStep) {
          const w = activeWalls[wi];
          const img = imgs[wi];
          // Quick same-side visibility test: source & seat must be on the same side of the wall line
          const seatSigned = (wx - w.x1) * w.nx + (wy - w.y1) * w.ny;
          if (seatSigned * img.dSigned <= 1e-4) continue;

          const rdx = wx - img.ix;
          const rdy = wy - img.iy;
          const rLen = Math.hypot(rdx, rdy);
          if (rLen < 0.15) continue;

          const hit = _covIntersectRaySegment(img.ix, img.iy, rdx / rLen, rdy / rLen, w);
          if (!hit || hit.t >= rLen - 1e-3) continue;

          // Verify unobstructed source -> hit and hit -> seat
          if (
            _covHasLineOfSight(src.x, src.y, hit.x, hit.y, activeWalls, wi) &&
            _covHasLineOfSight(hit.x, hit.y, wx, wy, activeWalls, wi)
          ) {
            const d3 = Math.hypot(rLen, dz);
            const safeDk = Math.max(0.5, d3);
            // QRD distributes coherent energy more evenly across angle without inflating total power
            const qrdWeight = w.isQrd ? 0.72 : 1.0;
            const eRefl =
              src.power * w.reflEnergy * qrdWeight * ismStep * inv4Pi * Math.exp(-airM * d3) / (safeDk * safeDk);
            if (arrivalCount < maxArrivals) {
              arrivalBuf[arrivalCount * 2] = d3 * cInv;
              arrivalBuf[arrivalCount * 2 + 1] = eRefl;
              arrivalCount++;
            }
          }
        }

        // Barron-Lee (1988) revised diffuse reverberant tail starting after tMix:
        //   E_rev(r) = (4 / R_E) * exp(-(r / c + tMix) / tauE)
        // Guarantees exact Sabine critical-distance transition AND realistic distance rolloff in large halls!
        const barronAtten = Math.exp(-(t0 * 0.55 + tMix * 0.45) / tauE);
        const eRevSrc = src.power * (4.0 / roomConstant) * barronAtten;
        totalRevEnergy += eRevSrc;
      }

      directLosMask[idx] = anyDirectLos ? 1 : 0;

      // Normalize all discrete arrival times relative to first arriving wavefront (ISO 3382 t = 0)
      let specEarly = 0;
      let specLate = 0;
      for (let k = 0; k < arrivalCount; k++) {
        const relT = Math.max(0, arrivalBuf[k * 2] - minAbsTime);
        arrivalBuf[k * 2] = relT;
        const e = arrivalBuf[k * 2 + 1];
        if (relT <= 0.080) specEarly += e;
        else specLate += e;
      }

      const revEarly = totalRevEnergy * earlyDiffuseFrac;
      const revLate = totalRevEnergy * lateDiffuseFrac;

      const early80 = specEarly + revEarly;
      const late80 = specLate + revLate;
      const totalEnergy = early80 + late80;
      const reverbAndRefl = Math.max(1e-12, totalEnergy - directEnergy);

      // Per-seat acoustic metrics
      const seatSpl = 94.0 + 10 * Math.log10(Math.max(1e-10, 4 * Math.PI * totalEnergy));
      const seatDrr = _covClamp(10 * Math.log10(Math.max(1e-12, directEnergy) / reverbAndRefl), -24, 24);
      const seatC80 = _covClamp(10 * Math.log10((early80 + 1e-12) / (late80 + 1e-12)), -15, 24);
      const seatSti = _covComputeSeatSTI(arrivalBuf, arrivalCount, totalRevEnergy, tMix, tauE, totalEnergy);
      const seatEdt = _covComputeLocalEDT(arrivalBuf, arrivalCount, totalRevEnergy, tMix, tauE, totalEnergy, rt60);

      spl[idx] = seatSpl;
      drr[idx] = seatDrr;
      c80[idx] = seatC80;
      sti[idx] = seatSti;
      edt[idx] = seatEdt;

      splSum += seatSpl;
      if (seatSpl < minSpl) minSpl = seatSpl;
      if (seatSpl > maxSpl) maxSpl = seatSpl;

      c80Sum += seatC80;
      if (seatC80 < minC80) minC80 = seatC80;
      if (seatC80 > maxC80) maxC80 = seatC80;

      stiSum += seatSti;
      if (seatSti < minSti) minSti = seatSti;
      if (seatSti > maxSti) maxSti = seatSti;

      edtSum += seatEdt;
      if (seatEdt < minEdt) minEdt = seatEdt;
      if (seatEdt > maxEdt) maxEdt = seatEdt;

      if (seatSti >= 0.60) goodStiCount++;
      if (seatC80 >= 0.0) goodC80Count++;
    }
  }

  const meanSpl = validSeatCount > 0 ? splSum / validSeatCount : 72.0;
  const meanC80 = validSeatCount > 0 ? c80Sum / validSeatCount : 0.0;
  const meanSti = validSeatCount > 0 ? stiSum / validSeatCount : 0.5;
  const meanEdt = validSeatCount > 0 ? edtSum / validSeatCount : rt60;

  // Second lightweight pass: compute ΔSPL vs. mean SPL, % within ±3 dB, and Best Seat sweet spot!
  let within3dBCount = 0;
  let bestSeat = null;
  let bestScore = -Infinity;

  for (let gy = 0; gy < rows; gy++) {
    const wy = box.minY + (gy + 0.5) * cellH;
    const rowOff = gy * cols;
    for (let gx = 0; gx < cols; gx++) {
      const idx = rowOff + gx;
      if (!seatMask[idx]) continue;

      const wx = box.minX + (gx + 0.5) * cellW;
      const dSpl = spl[idx] - meanSpl;
      deltaSpl[idx] = dSpl;
      if (Math.abs(dSpl) <= 3.0) within3dBCount++;

      // Distance from closest source so Best Seat lands in a realistic listening sweet spot (not atop the speaker cone)
      let minSrcDist = Infinity;
      for (let s = 0; s < sources.length; s++) {
        const d = Math.hypot(wx - sources[s].x, wy - sources[s].y);
        if (d < minSrcDist) minSrcDist = d;
      }

      const normSti = sti[idx];
      const normC80 = _covClamp((c80[idx] + 4.0) / 14.0, 0, 1);
      const normUniform = Math.max(0, 1 - Math.abs(dSpl) / 7.5);
      const losBonus = directLosMask[idx] ? 0.08 : -0.10;
      // Gentle near-field penalty inside 1.35 m so the star marks a real audience seat
      const nearPenalty = minSrcDist < 1.35 ? (1.35 - minSrcDist) * 0.28 : 0;

      const score = 0.42 * normSti + 0.30 * normC80 + 0.28 * normUniform + losBonus - nearPenalty;
      if (score > bestScore) {
        bestScore = score;
        bestSeat = {
          x: wx,
          y: wy,
          gx,
          gy,
          index: idx,
          c80: c80[idx],
          sti: sti[idx],
          spl: spl[idx],
          deltaSpl: dSpl,
          drr: drr[idx],
          edt: edt[idx],
          directLos: Boolean(directLosMask[idx]),
          score,
        };
      }
    }
  }

  const pctWithin3dB = validSeatCount > 0 ? (within3dBCount / validSeatCount) * 100 : 0;
  const pctGoodSti = validSeatCount > 0 ? (goodStiCount / validSeatCount) * 100 : 0;
  const pctGoodC80 = validSeatCount > 0 ? (goodC80Count / validSeatCount) * 100 : 0;
  const { grade, gradeScore } = _covComputeGrade(pctWithin3dB, pctGoodSti, pctGoodC80);

  return {
    cols,
    rows,
    totalCells,
    validSeatCount,
    excludedCount: totalCells - validSeatCount,
    box,
    cellW,
    cellH,
    rt60,
    roomConstant,
    sourceCount: sources.length,
    seatMask,
    directLosMask,
    grids: {
      c80,
      sti,
      spl: deltaSpl,
      splAbs: spl,
      drr,
      edt,
    },
    c80,
    sti,
    spl,
    deltaSpl,
    drr,
    edt,
    summary: {
      validSeatCount,
      meanSpl,
      minSpl: Number.isFinite(minSpl) ? minSpl : meanSpl,
      maxSpl: Number.isFinite(maxSpl) ? maxSpl : meanSpl,
      splRangeDb: Number.isFinite(maxSpl - minSpl) ? maxSpl - minSpl : 0,
      pctWithin3dB,
      meanC80,
      minC80: Number.isFinite(minC80) ? minC80 : 0,
      maxC80: Number.isFinite(maxC80) ? maxC80 : 0,
      pctGoodC80,
      meanSti,
      minSti: Number.isFinite(minSti) ? minSti : 0.5,
      maxSti: Number.isFinite(maxSti) ? maxSti : 0.5,
      pctGoodSti,
      meanEdt,
      minEdt: Number.isFinite(minEdt) ? minEdt : rt60,
      maxEdt: Number.isFinite(maxEdt) ? maxEdt : rt60,
      grade,
      gradeScore,
    },
    bestSeat,
    _contourCache: new Map(),
    cacheVersion: options.version || 0,
  };
}

/**
 * Bilinearly sample all coverage metrics at an arbitrary world coordinate `(wx, wy)`.
 * Returns `null` if `(wx, wy)` lies outside the room or inside a wall/pillar solid.
 */
export function sampleCoverageAt(scan, wx, wy) {
  if (!scan || !scan.box || !scan.seatMask) return null;
  const { cols, rows, box, cellW, cellH, seatMask, c80, sti, spl, deltaSpl, drr, edt } = scan;

  if (wx < box.minX || wx > box.maxX || wy < box.minY || wy > box.maxY) return null;

  const fx = (wx - box.minX) / cellW - 0.5;
  const fy = (wy - box.minY) / cellH - 0.5;

  const nearestX = _covClamp(Math.round(fx), 0, cols - 1);
  const nearestY = _covClamp(Math.round(fy), 0, rows - 1);
  if (!seatMask[nearestY * cols + nearestX]) return null;

  const x0 = _covClamp(Math.floor(fx), 0, cols - 1);
  const y0 = _covClamp(Math.floor(fy), 0, rows - 1);
  const x1 = Math.min(cols - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const tx = _covClamp(fx - x0, 0, 1);
  const ty = _covClamp(fy - y0, 0, 1);

  const corners = [
    [y0 * cols + x0, (1 - tx) * (1 - ty)],
    [y0 * cols + x1, tx * (1 - ty)],
    [y1 * cols + x0, (1 - tx) * ty],
    [y1 * cols + x1, tx * ty],
  ];

  let wSum = 0;
  let vC80 = 0;
  let vSti = 0;
  let vSpl = 0;
  let vDeltaSpl = 0;
  let vDrr = 0;
  let vEdt = 0;

  for (let k = 0; k < 4; k++) {
    const idx = corners[k][0];
    const w = corners[k][1];
    if (!seatMask[idx] || w <= 0) continue;
    wSum += w;
    vC80 += c80[idx] * w;
    vSti += sti[idx] * w;
    vSpl += spl[idx] * w;
    vDeltaSpl += deltaSpl[idx] * w;
    vDrr += drr[idx] * w;
    vEdt += edt[idx] * w;
  }

  if (wSum <= 1e-9) return null;
  const invW = 1 / wSum;

  return {
    x: wx,
    y: wy,
    c80: vC80 * invW,
    sti: vSti * invW,
    spl: vSpl * invW,
    deltaSpl: vDeltaSpl * invW,
    drr: vDrr * invW,
    edt: vEdt * invW,
  };
}

/**
 * Map a scalar acoustic coverage metric value to an RGBA color tuple `[r, g, b, a]` (0..255).
 */
export function mapCoverageValueToRGBA(metricId, value, alphaScale = 0.72) {
  const spec = COVERAGE_METRIC_SPECS[metricId] || COVERAGE_METRIC_SPECS.c80;
  const t = _covClamp((value - spec.min) / Math.max(1e-6, spec.max - spec.min), 0, 1);
  const stops = spec.stops;

  let r = stops[0][1];
  let g = stops[0][2];
  let b = stops[0][3];

  for (let i = 0; i < stops.length - 1; i++) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (t >= s0[0] && t <= s1[0]) {
      const f = (t - s0[0]) / Math.max(1e-6, s1[0] - s0[0]);
      r = Math.round(s0[1] + (s1[1] - s0[1]) * f);
      g = Math.round(s0[2] + (s1[2] - s0[2]) * f);
      b = Math.round(s0[3] + (s1[3] - s0[3]) * f);
      break;
    }
  }

  const a = Math.round(_covClamp(alphaScale, 0, 1) * 255);
  return [r, g, b, a];
}

/**
 * Extract crisp Marching-Squares iso-contour segments strictly inside valid interior air quads.
 */
export function extractCoverageContours(scan, metricId = 'c80') {
  if (!scan || !scan.grids) return [];
  if (scan._contourCache && scan._contourCache.has(metricId)) {
    return scan._contourCache.get(metricId);
  }

  const spec = COVERAGE_METRIC_SPECS[metricId] || COVERAGE_METRIC_SPECS.c80;
  const grid = scan.grids[metricId] || scan.c80;
  const { cols, rows, box, cellW, cellH, seatMask } = scan;
  const levels = spec.contours || [];
  const results = [];

  const interp = (a, b, va, vb, level) => {
    const d = vb - va;
    if (Math.abs(d) < 1e-8) return (a + b) * 0.5;
    return a + _covClamp((level - va) / d, 0, 1) * (b - a);
  };

  for (let li = 0; li < levels.length; li++) {
    const level = levels[li];
    const segments = [];

    for (let gy = 0; gy < rows - 1; gy++) {
      const y0 = box.minY + (gy + 0.5) * cellH;
      const y1 = y0 + cellH;
      const r0 = gy * cols;
      const r1 = (gy + 1) * cols;

      for (let gx = 0; gx < cols - 1; gx++) {
        const i00 = r0 + gx;
        const i10 = r0 + gx + 1;
        const i11 = r1 + gx + 1;
        const i01 = r1 + gx;

        // Require all 4 corners to be valid interior air seats so contours never cross walls/pillars
        if (!seatMask[i00] || !seatMask[i10] || !seatMask[i11] || !seatMask[i01]) continue;

        const v00 = grid[i00];
        const v10 = grid[i10];
        const v11 = grid[i11];
        const v01 = grid[i01];

        const b0 = v00 >= level ? 1 : 0;
        const b1 = v10 >= level ? 2 : 0;
        const b2 = v11 >= level ? 4 : 0;
        const b3 = v01 >= level ? 8 : 0;
        const state = b0 | b1 | b2 | b3;
        if (state === 0 || state === 15) continue;

        const x0 = box.minX + (gx + 0.5) * cellW;
        const x1 = x0 + cellW;

        // Edge crossing points: top(0), right(1), bottom(2), left(3)
        const pts = [];
        if ((b0 !== 0) !== (b1 !== 0)) {
          pts.push({ x: interp(x0, x1, v00, v10, level), y: y0 });
        }
        if ((b1 !== 0) !== (b2 !== 0)) {
          pts.push({ x: x1, y: interp(y0, y1, v10, v11, level) });
        }
        if ((b2 !== 0) !== (b3 !== 0)) {
          pts.push({ x: interp(x0, x1, v01, v11, level), y: y1 });
        }
        if ((b3 !== 0) !== (b0 !== 0)) {
          pts.push({ x: x0, y: interp(y0, y1, v00, v01, level) });
        }

        if (pts.length === 2) {
          segments.push({ x1: pts[0].x, y1: pts[0].y, x2: pts[1].x, y2: pts[1].y });
        } else if (pts.length === 4) {
          segments.push({ x1: pts[0].x, y1: pts[0].y, x2: pts[1].x, y2: pts[1].y });
          segments.push({ x1: pts[2].x, y1: pts[2].y, x2: pts[3].x, y2: pts[3].y });
        }
      }
    }

    if (segments.length > 0) {
      results.push({
        level,
        isHighlight: Math.abs(level - spec.highlightContour) < 1e-6,
        label: spec.format(level),
        segments,
      });
    }
  }

  if (scan._contourCache) {
    scan._contourCache.set(metricId, results);
  }
  return results;
}

/**
 * Render a smooth bilinear-interpolated translucent coverage heatmap directly into an
 * RGBA pixel buffer (`Uint8ClampedArray`), strictly masked to interior air cells so
 * walls, pillars, and exterior space remain 100% transparent.
 */
export function writeCoverageHeatmapRGBA(
  scan,
  metricId,
  rgbaOut,
  outNx,
  outNy,
  options = {}
) {
  const worldWidth = options.worldWidth || WORLD_WIDTH;
  const worldHeight = options.worldHeight || WORLD_HEIGHT;
  const fineInteriorMask = options.fineInteriorMask || null;
  const alphaScale = options.alphaScale ?? 0.68;

  if (!scan || !scan.grids || !rgbaOut) return;
  const grid = scan.grids[metricId] || scan.c80;
  const { cols, rows, box, cellW, cellH, seatMask } = scan;
  const spec = COVERAGE_METRIC_SPECS[metricId] || COVERAGE_METRIC_SPECS.c80;
  const minV = spec.min;
  const invSpan = 1 / Math.max(1e-6, spec.max - minV);
  const stops = spec.stops;
  const stopCount = stops.length;
  const baseAlpha = Math.round(_covClamp(alphaScale, 0, 1) * 255);

  // Build 256-entry color LUT once per call for ultra-fast pixel fill
  const lutR = new Uint8Array(256);
  const lutG = new Uint8Array(256);
  const lutB = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let r = stops[0][1];
    let g = stops[0][2];
    let b = stops[0][3];
    for (let s = 0; s < stopCount - 1; s++) {
      const s0 = stops[s];
      const s1 = stops[s + 1];
      if (t >= s0[0] && t <= s1[0]) {
        const f = (t - s0[0]) / Math.max(1e-6, s1[0] - s0[0]);
        r = Math.round(s0[1] + (s1[1] - s0[1]) * f);
        g = Math.round(s0[2] + (s1[2] - s0[2]) * f);
        b = Math.round(s0[3] + (s1[3] - s0[3]) * f);
        break;
      }
    }
    lutR[i] = r;
    lutG[i] = g;
    lutB[i] = b;
  }

  for (let py = 0; py < outNy; py++) {
    const wy = ((py + 0.5) / outNy) * worldHeight;
    const rowOff = py * outNx;
    const inY = wy >= box.minY && wy <= box.maxY;

    for (let px = 0; px < outNx; px++) {
      const i = rowOff + px;
      const o = i * 4;

      if (!inY || (fineInteriorMask && !fineInteriorMask[i])) {
        rgbaOut[o + 3] = 0;
        continue;
      }

      const wx = ((px + 0.5) / outNx) * worldWidth;
      if (wx < box.minX || wx > box.maxX) {
        rgbaOut[o + 3] = 0;
        continue;
      }

      const fx = (wx - box.minX) / cellW - 0.5;
      const fy = (wy - box.minY) / cellH - 0.5;
      const x0 = _covClamp(Math.floor(fx), 0, cols - 1);
      const y0 = _covClamp(Math.floor(fy), 0, rows - 1);
      const x1 = Math.min(cols - 1, x0 + 1);
      const y1 = Math.min(rows - 1, y0 + 1);
      const tx = _covClamp(fx - x0, 0, 1);
      const ty = _covClamp(fy - y0, 0, 1);

      const i00 = y0 * cols + x0;
      const i10 = y0 * cols + x1;
      const i01 = y1 * cols + x0;
      const i11 = y1 * cols + x1;

      const w00 = seatMask[i00] ? (1 - tx) * (1 - ty) : 0;
      const w10 = seatMask[i10] ? tx * (1 - ty) : 0;
      const w01 = seatMask[i01] ? (1 - tx) * ty : 0;
      const w11 = seatMask[i11] ? tx * ty : 0;
      const wSum = w00 + w10 + w01 + w11;

      if (wSum <= 1e-6) {
        // Fallback: if pixel is inside fineInteriorMask right near a wall edge, search 3x3 nearest valid seat
        const nx0 = _covClamp(Math.round(fx), 0, cols - 1);
        const ny0 = _covClamp(Math.round(fy), 0, rows - 1);
        let fallbackVal = NaN;
        let bestD2 = Infinity;
        for (let dy = -1; dy <= 1; dy++) {
          const cy = ny0 + dy;
          if (cy < 0 || cy >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const cx = nx0 + dx;
            if (cx < 0 || cx >= cols) continue;
            const ci = cy * cols + cx;
            if (!seatMask[ci]) continue;
            const d2 = (cx - fx) * (cx - fx) + (cy - fy) * (cy - fy);
            if (d2 < bestD2) {
              bestD2 = d2;
              fallbackVal = grid[ci];
            }
          }
        }
        if (!Number.isFinite(fallbackVal)) {
          rgbaOut[o + 3] = 0;
          continue;
        }
        const lutIdx = _covClamp(Math.round(((fallbackVal - minV) * invSpan) * 255), 0, 255);
        rgbaOut[o] = lutR[lutIdx];
        rgbaOut[o + 1] = lutG[lutIdx];
        rgbaOut[o + 2] = lutB[lutIdx];
        rgbaOut[o + 3] = Math.round(baseAlpha * 0.85);
        continue;
      }

      let val = 0;
      if (w00 > 0) val += grid[i00] * w00;
      if (w10 > 0) val += grid[i10] * w10;
      if (w01 > 0) val += grid[i01] * w01;
      if (w11 > 0) val += grid[i11] * w11;
      val /= wSum;

      const lutIdx = _covClamp(Math.round(((val - minV) * invSpan) * 255), 0, 255);
      rgbaOut[o] = lutR[lutIdx];
      rgbaOut[o + 1] = lutG[lutIdx];
      rgbaOut[o + 2] = lutB[lutIdx];
      rgbaOut[o + 3] = baseAlpha;
    }
  }
}
