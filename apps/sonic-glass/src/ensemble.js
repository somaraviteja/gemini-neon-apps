/**
 * Multi-Source Orchestra & Ensemble Positioning Engine (Milestone M13)
 *
 * Manages up to 6 simultaneous independent acoustic sources (S1..S6) in any architectural room:
 * - Per-source (x, y) coordinates, 3D elevation (-30°..+60°), instrument stem & excitation frequency,
 *   relative gain, mute state, phase offset (degrees), delay offset (ms), and color-coded badge.
 * - Room-wall interior validation & smooth clamping across all architectural presets & custom walls.
 * - Ensemble presets: Single Solo (1), String Quartet (4), Chamber Ensemble (6), plus + Add Source.
 * - Simultaneous multi-source FDTD wavefield injection (CPU & WebGL2 GPU, Single & Tri-Band RGB)
 *   for exact linear wave superposition, interference fringes, and nodal lines.
 * - Per-source KEMAR 3D early-reflection raytracing & binaural IR synthesis with incremental caching.
 */

import { WORLD_WIDTH, WORLD_HEIGHT } from './presets.js';
import { traceAcousticRays, generateRoomIR } from './raytracer.js';

export const MAX_ENSEMBLE_SOURCES = 6;

export const SOURCE_PALETTE = [
  {
    id: 'S1',
    badge: 'S1',
    color: '#38e2ff',
    glow: 'rgba(56, 226, 255, 0.65)',
    core: '#e0fcff',
    tintRgb: [56, 226, 255],
  },
  {
    id: 'S2',
    badge: 'S2',
    color: '#fbbf24',
    glow: 'rgba(251, 191, 36, 0.65)',
    core: '#fef3c7',
    tintRgb: [251, 191, 36],
  },
  {
    id: 'S3',
    badge: 'S3',
    color: '#a78bfa',
    glow: 'rgba(167, 139, 250, 0.65)',
    core: '#ede9fe',
    tintRgb: [167, 139, 250],
  },
  {
    id: 'S4',
    badge: 'S4',
    color: '#2dd4bf',
    glow: 'rgba(45, 212, 191, 0.65)',
    core: '#ccfbf1',
    tintRgb: [45, 212, 191],
  },
  {
    id: 'S5',
    badge: 'S5',
    color: '#fb7185',
    glow: 'rgba(251, 113, 133, 0.65)',
    core: '#ffe4e6',
    tintRgb: [251, 113, 133],
  },
  {
    id: 'S6',
    badge: 'S6',
    color: '#60a5fa',
    glow: 'rgba(96, 165, 250, 0.65)',
    core: '#dbeafe',
    tintRgb: [96, 165, 250],
  },
];

export const ENSEMBLE_INSTRUMENTS = [
  {
    id: 'cello',
    name: 'Cello',
    shortName: 'Cello',
    code: 'VLC',
    defaultFreqHz: 290,
    defaultElDeg: 0,
    desc: 'Warm bowed string arpeggio',
  },
  {
    id: 'violin',
    name: 'Violin / Harmonic',
    shortName: 'Violin',
    code: 'VLN',
    defaultFreqHz: 460,
    defaultElDeg: 0,
    desc: 'Bright soaring upper string harmonics',
  },
  {
    id: 'percussion',
    name: 'Percussion',
    shortName: 'Percussion',
    code: 'PRC',
    defaultFreqHz: 410,
    defaultElDeg: 6,
    desc: 'Crisp rimshot & clap transients',
  },
  {
    id: 'vocal',
    name: 'Vocal Formant',
    shortName: 'Vocal',
    code: 'VOC',
    defaultFreqHz: 350,
    defaultElDeg: 32,
    desc: 'Resonant choral vowel formants',
  },
  {
    id: 'brass',
    name: 'Brass / Horn',
    shortName: 'Brass',
    code: 'HRN',
    defaultFreqHz: 320,
    defaultElDeg: 8,
    desc: 'Warm French horn & brass fifths',
  },
  {
    id: 'bass',
    name: 'Bass / Timpani',
    shortName: 'Bass',
    code: 'TIM',
    defaultFreqHz: 195,
    defaultElDeg: -6,
    desc: 'Deep orchestral bass & tuned timpani',
  },
  {
    id: 'sweep',
    name: 'Spatial Sweep',
    shortName: 'Sweep',
    code: 'SWP',
    defaultFreqHz: 380,
    defaultElDeg: 0,
    desc: '120Hz–13.5kHz localization chirp',
  },
];

export const ENSEMBLE_INSTRUMENT_MAP = Object.fromEntries(
  ENSEMBLE_INSTRUMENTS.map((inst) => [inst.id, inst])
);

export const ENSEMBLE_PRESETS = {
  solo: {
    id: 'solo',
    name: 'Single Solo',
    shortName: 'Solo',
    description: 'Single acoustic point source for crisp room impulse inspection',
  },
  quartet: {
    id: 'quartet',
    name: 'String Quartet',
    shortName: 'Quartet',
    description: '4-piece curved chamber arc: Violin, Cello, Vocal/Viola & Bass',
  },
  chamber: {
    id: 'chamber',
    name: 'Chamber Ensemble',
    shortName: 'Chamber',
    description: '6-piece spatial orchestra: Strings, Percussion, Elevated Choir, Brass & Timpani',
  },
};

export function getSourcePalette(index = 0) {
  const safe = ((index % SOURCE_PALETTE.length) + SOURCE_PALETTE.length) % SOURCE_PALETTE.length;
  return SOURCE_PALETTE[safe];
}

export function getInstrumentSpec(stemId = 'cello') {
  return ENSEMBLE_INSTRUMENT_MAP[stemId] || ENSEMBLE_INSTRUMENT_MAP.cello;
}

/* ── Room Interior Geometry Validation & Clamping ──────────────────────────── */

function ensembleDistToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointInPolygon(px, py, pts) {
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

function polygonAreaAbs(pts) {
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Extract closed wall polygon loops (outer shell + interior pillars) from room.walls.
 */
function extractClosedWallLoops(walls) {
  if (!walls || walls.length < 3) return [];
  const used = new Uint8Array(walls.length);
  const loops = [];
  const tol = 0.08;
  const samePt = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by) <= tol;

  for (let i = 0; i < walls.length; i++) {
    if (used[i] || walls[i].isTreatment) continue;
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
        if (used[j] || walls[j].isTreatment || chainIndices.includes(j)) continue;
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
      loops.push({ points: chain, area: polygonAreaAbs(chain) });
    }
  }

  loops.sort((a, b) => b.area - a.area);
  return loops;
}

/**
 * Determine whether world point (x, y) lies strictly inside the room envelope,
 * outside any solid pillars, and clear of every wall segment by `marginMeters`.
 */
export function isPointInsideRoom(x, y, room, marginMeters = 0.42) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (x < 0.6 || x > WORLD_WIDTH - 0.6 || y < 0.6 || y > WORLD_HEIGHT - 0.6) return false;
  if (!room) return true;

  if (room.ellipse) {
    const { cx, cy, rx, ry } = room.ellipse;
    const effRx = Math.max(0.5, rx - marginMeters);
    const effRy = Math.max(0.5, ry - marginMeters);
    const nx = (x - cx) / effRx;
    const ny = (y - cy) / effRy;
    if (nx * nx + ny * ny > 1.0) return false;
  } else {
    if (room.bounds) {
      const b = room.bounds;
      if (
        x < b.x + marginMeters ||
        x > b.x + b.w - marginMeters ||
        y < b.y + marginMeters ||
        y > b.y + b.h - marginMeters
      ) {
        return false;
      }
    }

    const loops = extractClosedWallLoops(room.walls);
    if (loops.length > 0 && loops[0].area > 15) {
      if (!pointInPolygon(x, y, loops[0].points)) return false;
      // Reject points inside interior closed pillars
      for (let k = 1; k < loops.length; k++) {
        if (loops[k].area > 0.05 && loops[k].area < loops[0].area * 0.5) {
          if (pointInPolygon(x, y, loops[k].points)) return false;
        }
      }
    }
  }

  // Ensure clearance from every wall, baffle, corner bass trap, and pillar face
  const walls = room.walls || [];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const minClear = Math.max(marginMeters, (w.thickness || 0.24) * 0.52 + 0.18);
    if (ensembleDistToSegment(x, y, w.x1, w.y1, w.x2, w.y2) < minClear) {
      return false;
    }
  }

  return true;
}

/**
 * Clamp or project a candidate world coordinate smoothly into the room's valid interior.
 */
export function clampSourceToRoom(x, y, room, marginMeters = 0.45) {
  const cx = Math.max(0.8, Math.min(WORLD_WIDTH - 0.8, Number(x) || WORLD_WIDTH * 0.5));
  const cy = Math.max(0.8, Math.min(WORLD_HEIGHT - 0.8, Number(y) || WORLD_HEIGHT * 0.5));

  if (!room || isPointInsideRoom(cx, cy, room, marginMeters)) {
    return { x: Number(cx.toFixed(3)), y: Number(cy.toFixed(3)) };
  }

  // Pull radially toward known room interior anchor (stage center / default source / room center)
  const anchors = [];
  if (room.source && isPointInsideRoom(room.source.x, room.source.y, room, marginMeters * 0.8)) {
    anchors.push(room.source);
  }
  if (room.ellipse) {
    anchors.push({ x: room.ellipse.cx, y: room.ellipse.cy });
  } else if (room.bounds) {
    anchors.push({ x: room.bounds.x + room.bounds.w * 0.5, y: room.bounds.y + room.bounds.h * 0.5 });
  } else {
    anchors.push({ x: WORLD_WIDTH * 0.5, y: WORLD_HEIGHT * 0.5 });
  }

  const anchor = anchors[0];
  for (let step = 1; step <= 24; step++) {
    const t = step / 24;
    const tx = cx + (anchor.x - cx) * t;
    const ty = cy + (anchor.y - cy) * t;
    if (isPointInsideRoom(tx, ty, room, marginMeters)) {
      return { x: Number(tx.toFixed(3)), y: Number(ty.toFixed(3)) };
    }
  }

  // Fallback spiral search around candidate
  for (let r = 0.35; r <= 3.2; r += 0.35) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const tx = cx + Math.cos(ang) * r;
      const ty = cy + Math.sin(ang) * r;
      if (isPointInsideRoom(tx, ty, room, marginMeters)) {
        return { x: Number(tx.toFixed(3)), y: Number(ty.toFixed(3)) };
      }
    }
  }

  return { x: Number(anchor.x.toFixed(3)), y: Number(anchor.y.toFixed(3)) };
}

/* ── Source Creation & Stage Ensemble Presets ──────────────────────────────── */

export function createEnsembleSource(slotIndex, overrides = {}, room = null) {
  const safeIdx = Math.max(0, Math.min(MAX_ENSEMBLE_SOURCES - 1, Math.floor(slotIndex || 0)));
  const palette = getSourcePalette(safeIdx);
  const stemId = overrides.stemId || (safeIdx === 0 ? 'cello' : ENSEMBLE_INSTRUMENTS[safeIdx % 6].id);
  const inst = getInstrumentSpec(stemId);

  const rawX = overrides.x ?? (room && room.source ? room.source.x : WORLD_WIDTH * 0.35);
  const rawY = overrides.y ?? (room && room.source ? room.source.y : WORLD_HEIGHT * 0.5);
  const pos = room && overrides.skipClamp !== true ? clampSourceToRoom(rawX, rawY, room) : { x: rawX, y: rawY };

  const elevationDeg = Math.max(
    -30,
    Math.min(60, Math.round(overrides.elevationDeg ?? inst.defaultElDeg ?? 0))
  );
  const gain = Math.max(0, Math.min(1.5, Number.isFinite(overrides.gain) ? overrides.gain : 1.0));
  const frequency = Math.max(
    140,
    Math.min(620, Math.round(overrides.frequency ?? inst.defaultFreqHz ?? 380))
  );
  const phaseDeg = (((Math.round(overrides.phaseDeg || 0) % 360) + 360) % 360);
  const delayMs = Math.max(0, Math.min(50, Number.isFinite(overrides.delayMs) ? overrides.delayMs : 0));

  return {
    id: overrides.id || palette.id,
    slotIndex: safeIdx,
    badge: palette.badge,
    color: palette.color,
    glow: palette.glow,
    core: palette.core,
    tintRgb: palette.tintRgb,
    x: pos.x,
    y: pos.y,
    elevationDeg,
    stemId: inst.id,
    label: overrides.label || inst.shortName,
    frequency,
    gain,
    muted: Boolean(overrides.muted),
    phaseDeg,
    delayMs,
  };
}

/**
 * Compute stage-frame basis vectors for a given room:
 * - stageCenter: open acoustic stage anchor inside room
 * - upstage: unit vector pointing away from listener toward stage back
 * - right: unit vector pointing to listener's RIGHT ear (+azimuth)
 * - left: -right (listener's LEFT ear, -azimuth)
 */
function getRoomStageFrame(room) {
  const lis = room.listener || { x: 15.0, y: 7.5, angle: Math.PI };
  const src = room.source || { x: 5.0, y: 7.5 };

  let stageCenter = { x: src.x, y: src.y };
  let latScale = 2.3;
  let depthScale = 1.4;

  if (room.id === 'cathedral') {
    stageCenter = { x: 17.6, y: 7.5 };
    latScale = 1.35;
    depthScale = 1.45;
  } else if (room.id === 'vienna') {
    stageCenter = { x: 5.0, y: 7.5 };
    latScale = 2.55;
    depthScale = 1.55;
  } else if (room.id === 'mastering') {
    // Open front-mid room clear of console baffle (x=7.1) and corner bass traps
    stageCenter = { x: 8.6, y: 7.5 };
    latScale = 2.25;
    depthScale = 0.85;
  } else if (room.id === 'whispering') {
    stageCenter = { x: 6.7, y: 7.5 };
    latScale = 2.25;
    depthScale = 1.35;
  } else if (room.id === 'atrium') {
    stageCenter = { x: 5.4, y: 7.5 };
    latScale = 2.15;
    depthScale = 1.05;
  }

  let dx = stageCenter.x - lis.x;
  let dy = stageCenter.y - lis.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) {
    dx = Math.cos(lis.angle || 0);
    dy = Math.sin(lis.angle || 0);
  } else {
    dx /= dist;
    dy /= dist;
  }

  // In screen coordinates (+x right, +y down), rotating forward vector (dx, dy) by +90°
  // gives (-dy, dx), which matches +azimuth (listener's RIGHT ear).
  const rightX = -dy;
  const rightY = dx;

  return {
    stageCenter,
    upstageX: dx,
    upstageY: dy,
    rightX,
    rightY,
    latScale,
    depthScale,
  };
}

/**
 * Build an ensemble source layout ('solo' | 'quartet' | 'chamber') tailored to any room
 * with every source guaranteed strictly inside the room walls and outside pillars.
 */
export function buildEnsemblePreset(presetKey, room, options = {}) {
  const key = presetKey === 'quartet' || presetKey === 'chamber' ? presetKey : 'solo';
  const defaultStem = options.defaultStem || (room && room.defaultStem) || 'cello';
  const defaultFreq = options.defaultFreq || 380;
  const defaultEl = options.defaultEl ?? 0;

  if (key === 'solo') {
    return [
      createEnsembleSource(
        0,
        {
          id: 'S1',
          x: room && room.source ? room.source.x : WORLD_WIDTH * 0.35,
          y: room && room.source ? room.source.y : WORLD_HEIGHT * 0.5,
          stemId: defaultStem,
          frequency: defaultFreq,
          elevationDeg: defaultEl,
          gain: 1.0,
          muted: false,
          phaseDeg: 0,
          delayMs: 0,
        },
        room
      ),
    ];
  }

  const frame = getRoomStageFrame(room);
  const place = (latUnits, depthUnits) => ({
    x: frame.stageCenter.x + frame.rightX * (latUnits * frame.latScale) + frame.upstageX * (depthUnits * frame.depthScale),
    y: frame.stageCenter.y + frame.rightY * (latUnits * frame.latScale) + frame.upstageY * (depthUnits * frame.depthScale),
  });

  if (key === 'quartet') {
    // Classic String Quartet semi-circular arc: Violin (L), Cello (R), Vocal/Viola (inner L), Bass/Cello II (inner R)
    const specs = [
      { slot: 0, stemId: 'violin', lat: -0.95, depth: -0.25, el: 0, gain: 1.0, freq: 440, phaseDeg: 0, delayMs: 0 },
      { slot: 1, stemId: 'cello', lat: 0.95, depth: -0.25, el: 0, gain: 1.0, freq: 310, phaseDeg: 0, delayMs: 0 },
      { slot: 2, stemId: 'vocal', lat: -0.45, depth: 0.55, el: 10, gain: 0.92, freq: 360, phaseDeg: 0, delayMs: 2 },
      { slot: 3, stemId: 'bass', lat: 0.45, depth: 0.55, el: -6, gain: 0.95, freq: 210, phaseDeg: 0, delayMs: 2 },
    ];
    return specs.map((sp) => {
      const pt = place(sp.lat, sp.depth);
      return createEnsembleSource(
        sp.slot,
        {
          x: pt.x,
          y: pt.y,
          stemId: sp.stemId,
          elevationDeg: sp.el,
          gain: sp.gain,
          frequency: sp.freq,
          phaseDeg: sp.phaseDeg,
          delayMs: sp.delayMs,
        },
        room
      );
    });
  }

  // 'chamber': 6-source full spatial ensemble spanning width, depth, and vertical elevation!
  // S1 Violin (stage left), S2 Cello (stage right), S3 Percussion (upstage center),
  // S4 Vocal/Choir (elevated loft +34°), S5 Brass/Horn (upstage right), S6 Bass/Timpani (upstage left)
  const specs = [
    { slot: 0, stemId: 'violin', lat: -1.0, depth: -0.45, el: 0, gain: 1.0, freq: 460, phaseDeg: 0, delayMs: 0 },
    { slot: 1, stemId: 'cello', lat: 1.0, depth: -0.45, el: 0, gain: 1.0, freq: 290, phaseDeg: 0, delayMs: 0 },
    { slot: 2, stemId: 'percussion', lat: 0.0, depth: 0.85, el: 6, gain: 0.95, freq: 410, phaseDeg: 0, delayMs: 3 },
    { slot: 3, stemId: 'vocal', lat: 0.0, depth: 0.15, el: 34, gain: 0.92, freq: 350, phaseDeg: 0, delayMs: 1 },
    { slot: 4, stemId: 'brass', lat: 0.72, depth: 0.75, el: 10, gain: 0.9, freq: 320, phaseDeg: 0, delayMs: 2 },
    { slot: 5, stemId: 'bass', lat: -0.72, depth: 0.75, el: -8, gain: 0.95, freq: 195, phaseDeg: 0, delayMs: 2 },
  ];

  return specs.map((sp) => {
    const pt = place(sp.lat, sp.depth);
    return createEnsembleSource(
      sp.slot,
      {
        x: pt.x,
        y: pt.y,
        stemId: sp.stemId,
        elevationDeg: sp.el,
        gain: sp.gain,
        frequency: sp.freq,
        phaseDeg: sp.phaseDeg,
        delayMs: sp.delayMs,
      },
      room
    );
  });
}

/**
 * Pick the next well-spaced stage position & default instrument when the user clicks "+ Add Source".
 */
export function findNextSourcePosition(existingSources, room) {
  const frame = getRoomStageFrame(room);
  const candidates = [
    { lat: -0.85, depth: -0.2, stemId: 'violin', el: 0 },
    { lat: 0.85, depth: -0.2, stemId: 'cello', el: 0 },
    { lat: 0.0, depth: 0.75, stemId: 'percussion', el: 6 },
    { lat: 0.0, depth: 0.15, stemId: 'vocal', el: 30 },
    { lat: 0.65, depth: 0.65, stemId: 'brass', el: 10 },
    { lat: -0.65, depth: 0.65, stemId: 'bass', el: -6 },
  ];

  let bestPos = null;
  let bestMinDist = -1;
  let bestSpec = candidates[existingSources.length % candidates.length];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const rawX = frame.stageCenter.x + frame.rightX * (c.lat * frame.latScale) + frame.upstageX * (c.depth * frame.depthScale);
    const rawY = frame.stageCenter.y + frame.rightY * (c.lat * frame.latScale) + frame.upstageY * (c.depth * frame.depthScale);
    const pt = clampSourceToRoom(rawX, rawY, room);

    let minDist = Infinity;
    for (let j = 0; j < existingSources.length; j++) {
      const d = Math.hypot(pt.x - existingSources[j].x, pt.y - existingSources[j].y);
      if (d < minDist) minDist = d;
    }
    if (minDist > bestMinDist) {
      bestMinDist = minDist;
      bestPos = pt;
      bestSpec = c;
    }
  }

  // Pick first unused instrument stem if possible
  const usedStems = new Set(existingSources.map((s) => s.stemId));
  const stemOrder = ['violin', 'cello', 'percussion', 'vocal', 'brass', 'bass'];
  let stemId = bestSpec.stemId;
  if (usedStems.has(stemId)) {
    const unused = stemOrder.find((id) => !usedStems.has(id));
    if (unused) stemId = unused;
  }

  return {
    x: bestPos ? bestPos.x : frame.stageCenter.x,
    y: bestPos ? bestPos.y : frame.stageCenter.y,
    stemId,
    elevationDeg: getInstrumentSpec(stemId).defaultElDeg,
  };
}

/**
 * Pick the lowest free slot index (0..5) for a newly added source.
 */
export function getNextFreeSlotIndex(existingSources) {
  const used = new Set(existingSources.map((s) => s.slotIndex));
  for (let i = 0; i < MAX_ENSEMBLE_SOURCES; i++) {
    if (!used.has(i)) return i;
  }
  return existingSources.length % MAX_ENSEMBLE_SOURCES;
}

/* ── Simultaneous Multi-Source FDTD Wave Injection ─────────────────────────── */

/**
 * Inject all active (unmuted, gain > 0) ensemble sources simultaneously into any FDTD solver
 * (CPU FDTDSolver, WebGL2FDTDSolver, MultiBandFDTDSolver, WebGL2MultiBandFDTDSolver).
 *
 * Preserves exact linear superposition when `normalizeEnsembleGain` is false (default),
 * or applies mild headroom scaling when `normalizeEnsembleGain: true` for crisp HDR visual contrast.
 */
export function injectEnsembleSources(solver, sources, options = {}) {
  if (!solver || !Array.isArray(sources) || sources.length === 0) return 0;

  const active = sources.filter((s) => s && !s.muted && (s.gain ?? 1) > 1e-4);
  if (active.length === 0) return 0;

  const type = options.type || 'ricker';
  const baseAmplitude = options.baseAmplitude ?? 2.6;
  const normScale =
    options.normalizeEnsembleGain && active.length > 1
      ? 1 / Math.pow(active.length, 0.28)
      : 1.0;

  let injectedCount = 0;
  for (let i = 0; i < active.length; i++) {
    const src = active[i];
    const amp = baseAmplitude * (src.gain ?? 1.0) * normScale;
    const freq = options.frequencyOverride ?? src.frequency ?? options.defaultFrequency ?? 380;
    const phaseRad = ((src.phaseDeg || 0) * Math.PI) / 180;
    const delaySec = Math.max(0, (src.delayMs || 0) / 1000);

    if (type === 'sine') {
      solver.addSource({
        x: src.x,
        y: src.y,
        type: 'sine',
        amplitude: amp,
        frequency: freq,
        phaseRad,
        delaySec,
        durationSteps: options.durationSteps ?? Infinity,
      });
    } else {
      solver.injectPulse(src.x, src.y, amp, type, freq, {
        phaseRad,
        delaySec,
        durationSteps: options.durationSteps,
      });
    }
    injectedCount++;
  }
  return injectedCount;
}

/* ── Multi-Source KEMAR 3D Early-Reflection Raytracing & Binaural IR Builder ── */

/**
 * Compute per-source raytracing & KEMAR 3D stereo early-reflection IRs for every source
 * in the ensemble. Supports incremental caching keyed by geometry version + listener pose
 * so dragging a single source only recomputes that one source!
 */
export function traceAndSynthesizeEnsemble(room, sources, acoustics, options = {}) {
  const list = Array.isArray(sources) && sources.length > 0
    ? sources
    : [createEnsembleSource(0, { x: room.source.x, y: room.source.y }, room)];

  const hrtfMode = options.hrtfMode || 'kemar';
  const sampleRate = options.sampleRate || 44100;
  const includeDiffuseTail = options.includeDiffuseTail !== false;
  const selectedId = options.selectedSourceId || list[0].id;
  const cache = options.cache || null;
  const geomVersion = options.geometryVersion || 0;
  const lis = room.listener || { x: 12, y: 7.5, angle: 0 };

  const entries = [];
  const byId = new Map();

  for (let i = 0; i < list.length; i++) {
    const src = list[i];
    const numRays = options.numRays ?? (list.length === 1 ? 480 : 280);

    const cacheKey = cache
      ? `${geomVersion}|${hrtfMode}|${sampleRate}|${includeDiffuseTail ? 1 : 0}|${numRays}|${lis.x.toFixed(3)},${lis.y.toFixed(3)},${(lis.angle || 0).toFixed(4)}|${src.x.toFixed(3)},${src.y.toFixed(3)},${Math.round(src.elevationDeg || 0)}`
      : null;

    let cached = cache && cacheKey ? cache.get(src.id) : null;
    if (cached && cached.cacheKey === cacheKey) {
      const entry = { ...cached.entry, source: src };
      entries.push(entry);
      byId.set(src.id, entry);
      continue;
    }

    const srcRoom = {
      ...room,
      source: { x: src.x, y: src.y, elevationDeg: src.elevationDeg || 0 },
    };

    const rayResult = traceAcousticRays(srcRoom, {
      sourceElevationDeg: src.elevationDeg || 0,
      numRays,
    });
    const irData = generateRoomIR(srcRoom, rayResult, acoustics, {
      hrtfMode,
      sampleRate,
      includeDiffuseTail,
    });

    const directPath = rayResult.allEarlyPaths && rayResult.allEarlyPaths[0];
    const azimuthRad = directPath ? directPath.azimuth : 0;
    const azimuthDeg = (azimuthRad * 180) / Math.PI;
    const itdMs = irData.directHrtf ? irData.directHrtf.itdMs : 0;

    const entry = {
      id: src.id,
      source: src,
      rayResult,
      irData,
      azimuthRad,
      azimuthDeg,
      elevationDeg: src.elevationDeg || 0,
      itdMs,
      directDistance: directPath ? directPath.distance : Math.hypot(lis.x - src.x, lis.y - src.y),
      directDelayMs: directPath ? directPath.delayMs : 0,
    };

    if (cache && cacheKey) {
      cache.set(src.id, { cacheKey, entry });
    }

    entries.push(entry);
    byId.set(src.id, entry);
  }

  return {
    entries,
    byId,
    selected: byId.get(selectedId) || entries[0],
  };
}
