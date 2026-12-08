/**
 * Room Eigenmode, Schroeder Crossover & Standing-Wave Modal Engine (Milestone M15)
 *
 * Computes:
 * - Effective acoustic bounding volume (Lx, Ly, Lz) from active room geometry
 * - Exact analytical 3D Axial, Tangential, and Oblique room eigenmodes:
 *     f(nx, ny, nz) = (c / 2) * sqrt((nx / Lx)^2 + (ny / Ly)^2 + (nz / Lz)^2)
 * - Schroeder crossover frequency: f_s = 2000 * sqrt(RT60 / V)
 * - Bonello modal density criterion across 1/3-octave bands (monotonic growth + doubled/clustered mode flags)
 * - Listener seat modal coupling (bass peaks & nulls at exact current Listener coordinates)
 * - Exact 2D Standing-Wave Pressure Nodal Map cos(nx*pi*x/Lx)*cos(ny*pi*y/Ly) masked strictly to interior air cells
 */

import { SPEED_OF_SOUND } from './fdtd.js';
import { WORLD_WIDTH, WORLD_HEIGHT } from './presets.js';

export const MODE_TYPES = {
  AXIAL: 'Axial',
  TANGENTIAL: 'Tangential',
  OBLIQUE: 'Oblique',
};

/** ISO 266 standard 1/3-octave band center frequencies covering the 20–300 Hz modal range */
export const BONELLO_THIRD_OCTAVE_CENTERS = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250,
];

const THIRD_OCTAVE_FACTOR = Math.pow(2, 1 / 6); // ~1.12246205

/* ── Internal Geometry Helpers (namespaced to avoid bundler collisions) ────── */

function _modalPointInPolygon(px, py, pts) {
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

function _modalPolygonAreaAbs(pts) {
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
  }
  return Math.abs(sum) * 0.5;
}

function _modalExtractClosedLoops(walls) {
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
      loops.push({ points: chain, area: _modalPolygonAreaAbs(chain) });
    }
  }

  loops.sort((a, b) => b.area - a.area);
  return loops;
}

/* ── Core Analytical Eigenmode & Schroeder Calculations ────────────────────── */

/**
 * Extract the effective acoustic bounding box (Lx, Ly, Lz) and volume from a room
 * object (or an explicit `{ Lx, Ly, Lz }` dimension descriptor).
 */
export function extractEffectiveAcousticBox(room, acousticsOverride = null) {
  if (!room) {
    return {
      minX: 2.0,
      minY: 2.0,
      maxX: 22.0,
      maxY: 13.0,
      Lx: 20.0,
      Ly: 11.0,
      Lz: 8.0,
      cx: 12.0,
      cy: 7.5,
      floorArea: 220.0,
      volume: 1760.0,
      isEllipse: false,
    };
  }

  // Direct analytical dimensions support (ideal for exact parametric room calculations & unit tests)
  if (
    Number.isFinite(room.Lx) &&
    Number.isFinite(room.Ly) &&
    Number.isFinite(room.Lz) &&
    room.Lx > 0 &&
    room.Ly > 0 &&
    room.Lz > 0
  ) {
    const minX = Number.isFinite(room.minX) ? room.minX : (WORLD_WIDTH - room.Lx) * 0.5;
    const minY = Number.isFinite(room.minY) ? room.minY : (WORLD_HEIGHT - room.Ly) * 0.5;
    const floorArea = Number.isFinite(room.floorArea) ? room.floorArea : room.Lx * room.Ly;
    const volume =
      acousticsOverride && Number.isFinite(acousticsOverride.volume)
        ? acousticsOverride.volume
        : Number.isFinite(room.volume)
          ? room.volume
          : floorArea * room.Lz;
    return {
      minX,
      minY,
      maxX: minX + room.Lx,
      maxY: minY + room.Ly,
      Lx: room.Lx,
      Ly: room.Ly,
      Lz: room.Lz,
      cx: minX + room.Lx * 0.5,
      cy: minY + room.Ly * 0.5,
      floorArea,
      volume,
      isEllipse: Boolean(room.ellipse),
    };
  }

  const Lz = Math.max(1.5, Number(room.ceilingHeight) || 8.0);

  if (room.ellipse) {
    const { cx, cy, rx, ry } = room.ellipse;
    const Lx = Math.max(1.0, rx * 2);
    const Ly = Math.max(1.0, ry * 2);
    const floorArea = Math.PI * rx * ry;
    const volume =
      acousticsOverride && Number.isFinite(acousticsOverride.volume)
        ? acousticsOverride.volume
        : floorArea * Lz;
    return {
      minX: cx - rx,
      minY: cy - ry,
      maxX: cx + rx,
      maxY: cy + ry,
      Lx,
      Ly,
      Lz,
      cx,
      cy,
      floorArea,
      volume,
      isEllipse: true,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const walls = Array.isArray(room.walls) ? room.walls : [];
  // Prefer structural perimeter walls so interior acoustic baffles don't shrink/skew the outer box
  const structuralWalls = walls.filter((w) => !w.acousticsIgnore && !w.isTreatment);
  const scanWalls = structuralWalls.length >= 3 ? structuralWalls : walls.filter((w) => !w.acousticsIgnore);

  for (let i = 0; i < scanWalls.length; i++) {
    const w = scanWalls[i];
    minX = Math.min(minX, w.x1, w.x2);
    minY = Math.min(minY, w.y1, w.y2);
    maxX = Math.max(maxX, w.x1, w.x2);
    maxY = Math.max(maxY, w.y1, w.y2);
  }

  if (!Number.isFinite(minX) || maxX - minX < 0.5 || maxY - minY < 0.5) {
    if (room.bounds) {
      minX = room.bounds.x;
      minY = room.bounds.y;
      maxX = room.bounds.x + room.bounds.w;
      maxY = room.bounds.y + room.bounds.h;
    } else {
      minX = 2.0;
      minY = 2.0;
      maxX = 22.0;
      maxY = 13.0;
    }
  }

  const Lx = Math.max(1.0, maxX - minX);
  const Ly = Math.max(1.0, maxY - minY);
  const floorArea =
    acousticsOverride && Number.isFinite(acousticsOverride.floorArea)
      ? acousticsOverride.floorArea
      : Lx * Ly;
  const volume =
    acousticsOverride && Number.isFinite(acousticsOverride.volume)
      ? acousticsOverride.volume
      : floorArea * Lz;

  return {
    minX,
    minY,
    maxX,
    maxY,
    Lx,
    Ly,
    Lz,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    floorArea,
    volume,
    isEllipse: false,
  };
}

/**
 * Exact analytical room eigenfrequency:
 *   f(nx, ny, nz) = (c / 2) * sqrt((nx / Lx)^2 + (ny / Ly)^2 + (nz / Lz)^2)
 */
export function computeEigenfrequency(nx, ny, nz, Lx, Ly, Lz, c = SPEED_OF_SOUND) {
  const tx = nx / Lx;
  const ty = ny / Ly;
  const tz = nz / Lz;
  return 0.5 * c * Math.sqrt(tx * tx + ty * ty + tz * tz);
}

/**
 * Classify a room eigenmode (nx, ny, nz) by number of non-zero modal indices:
 *   1 non-zero -> Axial (strongest, 0 dB)
 *   2 non-zero -> Tangential (-3 dB energy)
 *   3 non-zero -> Oblique (-6 dB energy)
 */
export function classifyEigenmode(nx, ny, nz) {
  const nonZero = (nx > 0 ? 1 : 0) + (ny > 0 ? 1 : 0) + (nz > 0 ? 1 : 0);
  if (nonZero <= 1) return MODE_TYPES.AXIAL;
  if (nonZero === 2) return MODE_TYPES.TANGENTIAL;
  return MODE_TYPES.OBLIQUE;
}

/**
 * Exact Schroeder Crossover Frequency:
 *   f_s = 2000 * sqrt(RT60 / V)
 * Separates the discrete modal standing-wave regime (f < f_s) from the diffuse statistical field (f > f_s).
 */
export function computeSchroederFrequency(rt60, volume) {
  const safeRt = Math.max(1e-4, Number(rt60) || 0.5);
  const safeVol = Math.max(1.0, Number(volume) || 100);
  return 2000 * Math.sqrt(safeRt / safeVol);
}

/**
 * Compute all exact analytical Axial, Tangential, and Oblique room eigenmodes up to `maxFreqHz`.
 * Returns both `modes` (strictly inside `[minFreqHz, maxFreqHz]`, default `20–300 Hz`)
 * and `allModes` (all modes `0 < f <= maxFreqHz`, including sub-20Hz fundamentals in large halls).
 */
export function computeRoomEigenmodes(roomOrDims, options = {}) {
  const c = options.c || SPEED_OF_SOUND;
  const minFreqHz = options.minFreqHz ?? 20;
  const maxFreqHz = options.maxFreqHz ?? 300;
  const box = extractEffectiveAcousticBox(roomOrDims, options.acoustics || null);
  const { Lx, Ly, Lz } = box;

  const inv2c = 0.5 * c;
  const maxF2 = maxFreqHz * maxFreqHz + 1e-6;
  const maxNx = Math.min(64, Math.floor((2 * maxFreqHz * Lx) / c));
  const maxNy = Math.min(64, Math.floor((2 * maxFreqHz * Ly) / c));
  const maxNz = Math.min(64, Math.floor((2 * maxFreqHz * Lz) / c));

  const allModes = [];

  for (let nx = 0; nx <= maxNx; nx++) {
    const fx = (inv2c * nx) / Lx;
    const fx2 = fx * fx;
    if (fx2 > maxF2) break;

    for (let ny = 0; ny <= maxNy; ny++) {
      const fy = (inv2c * ny) / Ly;
      const fxy2 = fx2 + fy * fy;
      if (fxy2 > maxF2) break;

      for (let nz = 0; nz <= maxNz; nz++) {
        if (nx === 0 && ny === 0 && nz === 0) continue;
        const fz = (inv2c * nz) / Lz;
        const f2 = fxy2 + fz * fz;
        if (f2 > maxF2) break;

        const frequency = Math.sqrt(f2);
        const type = classifyEigenmode(nx, ny, nz);
        const nonZero = type === MODE_TYPES.AXIAL ? 1 : type === MODE_TYPES.TANGENTIAL ? 2 : 3;
        const energyWeight = nonZero === 1 ? 1.0 : nonZero === 2 ? 0.5 : 0.25;
        const ampWeight = Math.sqrt(energyWeight);

        allModes.push({
          id: `${nx}_${ny}_${nz}`,
          nx,
          ny,
          nz,
          label: `(${nx},${ny},${nz})`,
          frequency,
          type,
          typeCode: nonZero === 1 ? 'AX' : nonZero === 2 ? 'TG' : 'OB',
          order: nonZero,
          energyWeight,
          ampWeight,
          inBand: frequency >= minFreqHz && frequency <= maxFreqHz,
          axis:
            nonZero === 1
              ? nx > 0
                ? 'Length (X)'
                : ny > 0
                  ? 'Width (Y)'
                  : 'Height (Z)'
              : nonZero === 2
                ? nz === 0
                  ? 'Horizontal (XY)'
                  : nx === 0
                    ? 'Transverse (YZ)'
                    : 'Longitudinal (XZ)'
                : '3D Oblique (XYZ)',
        });
      }
    }
  }

  allModes.sort((a, b) => {
    const df = a.frequency - b.frequency;
    if (Math.abs(df) > 1e-6) return df;
    if (a.order !== b.order) return a.order - b.order;
    if (a.nx !== b.nx) return a.nx - b.nx;
    if (a.ny !== b.ny) return a.ny - b.ny;
    return a.nz - b.nz;
  });

  const modes = [];
  const counts = { total: 0, axial: 0, tangential: 0, oblique: 0 };
  const allCounts = { total: allModes.length, axial: 0, tangential: 0, oblique: 0 };

  for (let i = 0; i < allModes.length; i++) {
    const m = allModes[i];
    if (m.type === MODE_TYPES.AXIAL) allCounts.axial++;
    else if (m.type === MODE_TYPES.TANGENTIAL) allCounts.tangential++;
    else allCounts.oblique++;

    if (m.frequency >= minFreqHz && m.frequency <= maxFreqHz) {
      modes.push(m);
      counts.total++;
      if (m.type === MODE_TYPES.AXIAL) counts.axial++;
      else if (m.type === MODE_TYPES.TANGENTIAL) counts.tangential++;
      else counts.oblique++;
    }
  }

  return {
    box,
    minFreqHz,
    maxFreqHz,
    modes,
    allModes,
    counts,
    allCounts,
  };
}

/**
 * Evaluate the Bonello Modal Density Criterion across ISO 266 1/3-octave bands:
 *   1. Monotonic growth: From the first occupied 1/3-octave band up through the upper
 *      modal evaluation limit (default 200 Hz), each successive band must have N[k] >= N[k-1].
 *   2. No doubled/clustered modes: Detect coincident/degenerate mode clusters (within tight
 *      frequency spacing tolerance) and flag violations in sparse bands (< 5 modes) or
 *      degenerate axial dimension matches (e.g. Lx ≈ Ly or Ly ≈ Lz).
 */
export function evaluateBonelloCriterion(modes, options = {}) {
  const centers = options.centers || BONELLO_THIRD_OCTAVE_CENTERS;
  const maxEvalFreqHz = options.maxEvalFreqHz ?? 200;
  const box = options.box || null;

  const bands = centers.map((centerHz) => ({
    centerHz,
    lowHz: centerHz / THIRD_OCTAVE_FACTOR,
    highHz: centerHz * THIRD_OCTAVE_FACTOR,
    modes: [],
    count: 0,
    evaluated: false,
    monotonicOk: true,
    doubledPairs: 0,
    bandDoubledViolation: false,
    hasCluster: false,
  }));

  // Assign modes to 1/3-octave bands
  for (let i = 0; i < modes.length; i++) {
    const m = modes[i];
    for (let b = 0; b < bands.length; b++) {
      if (m.frequency >= bands[b].lowHz && m.frequency < bands[b].highHz) {
        bands[b].modes.push(m);
        bands[b].count++;
        break;
      }
    }
  }

  // Detect coincident / doubled / clustered modes across the evaluated modal range
  const doubledClusters = [];
  const evalModes = modes.filter((m) => m.frequency <= maxEvalFreqHz * THIRD_OCTAVE_FACTOR);
  let idx = 0;
  while (idx < evalModes.length) {
    const base = evalModes[idx];
    const tolHz = Math.max(0.45, base.frequency * 0.006);
    const cluster = [base];
    let j = idx + 1;
    while (j < evalModes.length && evalModes[j].frequency - base.frequency <= tolHz) {
      cluster.push(evalModes[j]);
      j++;
    }
    if (cluster.length >= 2) {
      const hasAxial = cluster.some((m) => m.type === MODE_TYPES.AXIAL);
      doubledClusters.push({
        freqHz: base.frequency,
        multiplicity: cluster.length,
        hasAxial,
        modes: cluster.map((m) => m.label),
      });
    }
    idx = j;
  }

  // Check per-band monotonic growth and doubled-mode criterion
  let firstActiveBand = -1;
  for (let b = 0; b < bands.length; b++) {
    if (bands[b].centerHz <= maxEvalFreqHz && bands[b].count > 0) {
      firstActiveBand = b;
      break;
    }
  }

  let monotonicPassed = true;
  let doubledPassed = true;
  const violations = [];
  let totalDoubledPairs = 0;

  // Check explicit degenerate axial dimension pairing if box dimensions are supplied
  let hasAxialDegeneracy = false;
  if (box && box.Lx > 0 && box.Ly > 0 && box.Lz > 0) {
    const pairs = [
      ['Lx', box.Lx, 'Ly', box.Ly],
      ['Lx', box.Lx, 'Lz', box.Lz],
      ['Ly', box.Ly, 'Lz', box.Lz],
    ];
    for (const [nA, vA, nB, vB] of pairs) {
      const ratio = Math.max(vA, vB) / Math.min(vA, vB);
      if (ratio <= 1.015) {
        hasAxialDegeneracy = true;
        doubledPassed = false;
        violations.push(`Degenerate axis ratio ${nA} ≈ ${nB} (${vA.toFixed(1)}m) causes doubled axial modes`);
      }
    }
  }

  let prevCount = 0;
  for (let b = 0; b < bands.length; b++) {
    const band = bands[b];
    const inEvalRange = firstActiveBand >= 0 && b >= firstActiveBand && band.centerHz <= maxEvalFreqHz;
    band.evaluated = inEvalRange;

    // Count coincident pairs inside this band
    let bandPairs = 0;
    for (let i = 0; i < band.modes.length; i++) {
      const fi = band.modes[i].frequency;
      const tolHz = Math.max(0.45, fi * 0.006);
      for (let j = i + 1; j < band.modes.length; j++) {
        if (band.modes[j].frequency - fi <= tolHz) {
          bandPairs++;
        } else {
          break;
        }
      }
    }
    band.doubledPairs = bandPairs;
    band.hasCluster = bandPairs > 0;
    if (inEvalRange) {
      totalDoubledPairs += bandPairs;
    }

    if (inEvalRange) {
      if (b > firstActiveBand && band.count < prevCount) {
        band.monotonicOk = false;
        monotonicPassed = false;
        violations.push(`Mode drop at ${band.centerHz} Hz band (${prevCount} → ${band.count})`);
      }
      // Classic Bonello criterion 2: no doubled/coincident modes unless band has >= 5 modes
      if (bandPairs > 0 && band.count < 5) {
        band.bandDoubledViolation = true;
        doubledPassed = false;
        violations.push(`Doubled modes in sparse ${band.centerHz} Hz band (${band.count} modes)`);
      }
      prevCount = band.count;
    }
  }

  const passed = monotonicPassed && doubledPassed;
  const status = passed ? 'pass' : 'warn';

  let summary = 'Smooth monotonic 1/3-oct modal growth';
  if (!passed) {
    summary = violations[0] || 'Non-monotonic or clustered room modes detected';
  } else if (doubledClusters.length > 0) {
    summary = `Monotonic growth (${doubledClusters.length} high-density clusters)`;
  }

  return {
    passed,
    status,
    monotonicPassed,
    doubledPassed,
    hasAxialDegeneracy,
    maxEvalFreqHz,
    firstActiveCenterHz: firstActiveBand >= 0 ? bands[firstActiveBand].centerHz : null,
    totalDoubledPairs,
    doubledClusters,
    violations,
    summary,
    bands: bands.map((b) => ({
      centerHz: b.centerHz,
      lowHz: b.lowHz,
      highHz: b.highHz,
      count: b.count,
      evaluated: b.evaluated,
      monotonicOk: b.monotonicOk,
      doubledPairs: b.doubledPairs,
      bandDoubledViolation: b.bandDoubledViolation,
      hasCluster: b.hasCluster,
    })),
  };
}

/* ── Listener Seat Modal Response & Standing-Wave Nodal Map ────────────────── */

/**
 * Exact analytical 2D standing-wave pressure amplitude at world point (wx, wy):
 *   p(x, y) = cos(nx * pi * (x - minX) / Lx) * cos(ny * pi * (y - minY) / Ly)
 */
export function sampleStandingWavePressure(mode, box, wx, wy) {
  const u = Math.max(0, Math.min(1, (wx - box.minX) / box.Lx));
  const v = Math.max(0, Math.min(1, (wy - box.minY) / box.Ly));
  return Math.cos(mode.nx * Math.PI * u) * Math.cos(mode.ny * Math.PI * v);
}

/**
 * Evaluate Listener Seat modal coupling (peaks vs. nulls) for a set of room eigenmodes
 * plus a smooth log-frequency damped modal response curve across 20–300 Hz.
 */
export function evaluateListenerModalResponse(modes, box, listener, options = {}) {
  const lx = listener && Number.isFinite(listener.x) ? listener.x : box.cx;
  const ly = listener && Number.isFinite(listener.y) ? listener.y : box.cy;
  const earHeight =
    listener && Number.isFinite(listener.z)
      ? listener.z
      : options.earHeight ?? 1.5;
  const rt60 = Math.max(0.15, options.rt60 || 1.2);

  const u = Math.max(0, Math.min(1, (lx - box.minX) / box.Lx));
  const v = Math.max(0, Math.min(1, (ly - box.minY) / box.Ly));
  const w = Math.max(0, Math.min(1, earHeight / box.Lz));

  const perMode = new Map();
  let peakCount = 0;
  let nullCount = 0;
  let balancedCount = 0;
  let worstPeak = null;
  let deepestNull = null;

  for (let i = 0; i < modes.length; i++) {
    const m = modes[i];
    const p2d = Math.cos(m.nx * Math.PI * u) * Math.cos(m.ny * Math.PI * v);
    const pz = Math.cos(m.nz * Math.PI * w);
    const p3d = p2d * pz;
    const coupling2D = Math.abs(p2d);
    const coupling3D = Math.abs(p3d);
    const couplingDb = 20 * Math.log10(Math.max(0.01, coupling3D));

    let seatStatus = 'balanced';
    if (coupling3D >= 0.72) {
      seatStatus = 'peak';
      peakCount++;
      if (!worstPeak || coupling3D * m.ampWeight > worstPeak.score) {
        worstPeak = { mode: m, coupling: coupling3D, couplingDb, score: coupling3D * m.ampWeight };
      }
    } else if (coupling3D <= 0.25) {
      seatStatus = 'null';
      nullCount++;
      if (!deepestNull || (1 - coupling3D) * m.ampWeight > deepestNull.score) {
        deepestNull = { mode: m, coupling: coupling3D, couplingDb, score: (1 - coupling3D) * m.ampWeight };
      }
    } else {
      balancedCount++;
    }

    perMode.set(m.id, {
      pressure2D: p2d,
      pressure3D: p3d,
      coupling2D,
      coupling3D,
      couplingDb,
      seatStatus,
    });
  }

  // Synthesize compact log-spaced Listener Seat modal frequency response (20..300 Hz)
  const curveBins = options.curveBins || 48;
  const fMin = 20;
  const fMax = 300;
  const freqs = new Float32Array(curveBins);
  const magDb = new Float32Array(curveBins);
  const halfBw = Math.max(0.75, 1.1 / rt60); // half of -3 dB modal bandwidth (2.2 / RT60)
  const halfBw2 = halfBw * halfBw;

  // Use modes up to 315 Hz for smooth Lorentzian boundary behavior
  const activeModes = modes.filter((m) => m.frequency >= 12 && m.frequency <= 315);
  const rawVals = new Float32Array(curveBins);
  for (let k = 0; k < curveBins; k++) {
    const f = fMin * Math.pow(fMax / fMin, k / (curveBins - 1));
    freqs[k] = f;
    let sumSq = 0;
    for (let i = 0; i < activeModes.length; i++) {
      const m = activeModes[i];
      const df = f - m.frequency;
      if (Math.abs(df) > halfBw * 12) continue;
      const entry = perMode.get(m.id);
      const cVal = entry ? entry.coupling3D : 0.5;
      const resp = (m.ampWeight * cVal * halfBw) / Math.sqrt(df * df + halfBw2);
      sumSq += resp * resp;
    }
    rawVals[k] = Math.sqrt(sumSq + 1e-4);
  }

  // Normalize around mean dB for crisp visual deviation readout (-15..+15 dB)
  let sumDb = 0;
  for (let k = 0; k < curveBins; k++) {
    magDb[k] = 20 * Math.log10(rawVals[k]);
    sumDb += magDb[k];
  }
  const meanDb = sumDb / curveBins;
  for (let k = 0; k < curveBins; k++) {
    magDb[k] = Math.max(-18, Math.min(18, magDb[k] - meanDb));
  }

  return {
    listener: { x: lx, y: ly, z: earHeight },
    normPos: { u, v, w },
    perMode,
    peakCount,
    nullCount,
    balancedCount,
    worstPeak,
    deepestNull,
    curve: { freqs, magDb },
  };
}

/**
 * Build a binary interior air-cell mask (1 = inside room air, 0 = exterior or solid wall/pillar)
 * strictly matching the room's polygon / ellipse envelope and optional FDTD solidMask.
 */
export function buildInteriorAirMask(room, nx = 160, ny = 100, options = {}) {
  const worldWidth = options.worldWidth || WORLD_WIDTH;
  const worldHeight = options.worldHeight || WORLD_HEIGHT;
  const box = options.box || extractEffectiveAcousticBox(room);
  const solidMask = options.solidMask || null;
  const solidNx = options.solidNx || nx;
  const solidNy = options.solidNy || ny;

  const mask = new Uint8Array(nx * ny);
  const loops = room && !room.ellipse && Array.isArray(room.walls) ? _modalExtractClosedLoops(room.walls) : [];
  const outerLoop = loops.length > 0 && loops[0].area > 4 ? loops[0] : null;
  const pillarLoops =
    outerLoop && loops.length > 1
      ? loops.slice(1).filter((lp) => lp.area > 0.04 && lp.area < outerLoop.area * 0.5)
      : [];

  for (let gy = 0; gy < ny; gy++) {
    const wy = ((gy + 0.5) / ny) * worldHeight;
    const row = gy * nx;
    for (let gx = 0; gx < nx; gx++) {
      const wx = ((gx + 0.5) / nx) * worldWidth;

      let inside = false;
      if (room && room.ellipse) {
        const dx = (wx - room.ellipse.cx) / room.ellipse.rx;
        const dy = (wy - room.ellipse.cy) / room.ellipse.ry;
        inside = dx * dx + dy * dy < 0.992;
      } else if (outerLoop) {
        inside = _modalPointInPolygon(wx, wy, outerLoop.points);
        if (inside && pillarLoops.length > 0) {
          for (let p = 0; p < pillarLoops.length; p++) {
            if (_modalPointInPolygon(wx, wy, pillarLoops[p].points)) {
              inside = false;
              break;
            }
          }
        }
      } else {
        inside = wx > box.minX && wx < box.maxX && wy > box.minY && wy < box.maxY;
      }

      if (inside && solidMask) {
        const sgx = Math.max(0, Math.min(solidNx - 1, Math.floor((wx / worldWidth) * solidNx)));
        const sgy = Math.max(0, Math.min(solidNy - 1, Math.floor((wy / worldHeight) * solidNy)));
        if (solidMask[sgy * solidNx + sgx]) {
          inside = false;
        }
      }

      mask[row + gx] = inside ? 1 : 0;
    }
  }

  return mask;
}

/**
 * Compute exact 2D Standing-Wave Pressure Nodal Map for mode (nx, ny, nz):
 *   p(x, y) = cos(nx * pi * (x - minX) / Lx) * cos(ny * pi * (y - minY) / Ly)
 * masked strictly to interior air cells (`interiorMask[i] === 1`), plus clipped interior nodal lines.
 */
export function computeStandingWaveField(mode, room, options = {}) {
  const gridNx = options.nx || 160;
  const gridNy = options.ny || 100;
  const worldWidth = options.worldWidth || WORLD_WIDTH;
  const worldHeight = options.worldHeight || WORLD_HEIGHT;
  const box = options.box || extractEffectiveAcousticBox(room);

  const interiorMask =
    options.interiorMask && options.interiorMask.length === gridNx * gridNy
      ? options.interiorMask
      : buildInteriorAirMask(room, gridNx, gridNy, {
          worldWidth,
          worldHeight,
          box,
          solidMask: options.solidMask || null,
          solidNx: options.solidNx,
          solidNy: options.solidNy,
        });

  const pressure = new Float32Array(gridNx * gridNy);
  const mnX = mode.nx || 0;
  const mnY = mode.ny || 0;
  const invLx = 1 / box.Lx;
  const invLy = 1 / box.Ly;

  let interiorCellCount = 0;
  let exteriorNonZeroCount = 0;

  for (let gy = 0; gy < gridNy; gy++) {
    const wy = ((gy + 0.5) / gridNy) * worldHeight;
    const v = Math.max(0, Math.min(1, (wy - box.minY) * invLy));
    const cosY = Math.cos(mnY * Math.PI * v);
    const row = gy * gridNx;

    for (let gx = 0; gx < gridNx; gx++) {
      const idx = row + gx;
      if (!interiorMask[idx]) {
        pressure[idx] = 0;
        continue;
      }
      interiorCellCount++;
      const wx = ((gx + 0.5) / gridNx) * worldWidth;
      const u = Math.max(0, Math.min(1, (wx - box.minX) * invLx));
      pressure[idx] = Math.cos(mnX * Math.PI * u) * cosY;
    }
  }

  // Build analytical nodal lines clipped strictly to interior air spans
  const isInsideCell = (wx, wy) => {
    const gx = Math.floor((wx / worldWidth) * gridNx);
    const gy = Math.floor((wy / worldHeight) * gridNy);
    if (gx < 0 || gx >= gridNx || gy < 0 || gy >= gridNy) return false;
    return interiorMask[gy * gridNx + gx] === 1;
  };

  const nodalSegments = [];
  const nodalXPositions = [];
  const nodalYPositions = [];

  if (mnX > 0) {
    for (let k = 0; k < mnX; k++) {
      const xPos = box.minX + ((k + 0.5) / mnX) * box.Lx;
      nodalXPositions.push(xPos);
      // Clip vertical line along y in [box.minY, box.maxY] into interior spans
      const steps = 64;
      let segStart = null;
      for (let s = 0; s <= steps; s++) {
        const yPos = box.minY + (s / steps) * box.Ly;
        const ok = s < steps && isInsideCell(xPos, yPos);
        if (ok && segStart === null) {
          segStart = yPos;
        } else if (!ok && segStart !== null) {
          const prevY = box.minY + ((s - 1) / steps) * box.Ly;
          if (prevY - segStart > 0.15) {
            nodalSegments.push({ x1: xPos, y1: segStart, x2: xPos, y2: prevY, orientation: 'vertical' });
          }
          segStart = null;
        }
      }
    }
  }

  if (mnY > 0) {
    for (let k = 0; k < mnY; k++) {
      const yPos = box.minY + ((k + 0.5) / mnY) * box.Ly;
      nodalYPositions.push(yPos);
      const steps = 80;
      let segStart = null;
      for (let s = 0; s <= steps; s++) {
        const xPos = box.minX + (s / steps) * box.Lx;
        const ok = s < steps && isInsideCell(xPos, yPos);
        if (ok && segStart === null) {
          segStart = xPos;
        } else if (!ok && segStart !== null) {
          const prevX = box.minX + ((s - 1) / steps) * box.Lx;
          if (prevX - segStart > 0.15) {
            nodalSegments.push({ x1: segStart, y1: yPos, x2: prevX, y2: yPos, orientation: 'horizontal' });
          }
          segStart = null;
        }
      }
    }
  }

  return {
    mode,
    box,
    nx: gridNx,
    ny: gridNy,
    worldWidth,
    worldHeight,
    pressure,
    interiorMask,
    interiorCellCount,
    exteriorNonZeroCount,
    nodalXPositions,
    nodalYPositions,
    nodalSegments,
  };
}

/**
 * Full one-call Room Eigenmode Analysis combining:
 * - Effective acoustic box (Lx, Ly, Lz, V)
 * - Schroeder crossover frequency f_s = 2000 * sqrt(RT60 / V)
 * - Exact Axial/Tangential/Oblique modes across 20–300 Hz (plus fundamental modes)
 * - Bonello 1/3-octave modal density criterion
 * - Listener Seat modal coupling & frequency response curve
 * - Curated `displayModes` list ready for interactive UI inspection
 */
export function analyzeRoomEigenmodes(room, acoustics = null, options = {}) {
  const box = extractEffectiveAcousticBox(room, acoustics);
  const rt60 =
    (acoustics && Number.isFinite(acoustics.rt60Eyring) ? acoustics.rt60Eyring : null) ??
    options.rt60 ??
    1.2;
  const schroederFreq = computeSchroederFrequency(rt60, box.volume);

  const eigen = computeRoomEigenmodes(room, {
    minFreqHz: options.minFreqHz ?? 20,
    maxFreqHz: options.maxFreqHz ?? 300,
    acoustics,
    c: options.c || SPEED_OF_SOUND,
  });

  // Evaluate Bonello across full 1/3-octave bands starting at 20 Hz [17.82, 22.45) Hz
  const bonello = evaluateBonelloCriterion(eigen.allModes, {
    maxEvalFreqHz: options.bonelloMaxHz ?? 200,
    box,
  });

  const listener = options.listener || (room && room.listener) || { x: box.cx, y: box.cy };
  const seatResponse = evaluateListenerModalResponse(eigen.allModes, box, listener, {
    rt60,
    earHeight: options.earHeight ?? 1.5,
  });

  // Attach listener seat metadata onto a curated list of top resonant modes for the UI inspector:
  // Always include iconic fundamental modes (1,0,0), (0,1,0), (0,0,1), (1,1,0), (2,0,0), (0,2,0)
  // alongside the lowest/strongest modes inside 20–300 Hz so every hall has crisp inspectable modes!
  const attachSeat = (m) => {
    const sr = seatResponse.perMode.get(m.id);
    return {
      ...m,
      seatCoupling: sr ? sr.coupling3D : 0.5,
      seatCoupling2D: sr ? sr.coupling2D : 0.5,
      seatCouplingDb: sr ? sr.couplingDb : -6,
      seatStatus: sr ? sr.seatStatus : 'balanced',
    };
  };

  const featuredIds = new Set();
  const displayModes = [];

  // 1. Add key low-order axial & horizontal tangential modes first (even if fundamental is < 20 Hz in large halls)
  const keyOrders = [
    '1_0_0', '0_1_0', '0_0_1', '1_1_0', '2_0_0', '0_2_0', '2_1_0', '1_2_0', '3_0_0', '0_0_2',
  ];
  const byId = new Map(eigen.allModes.map((m) => [m.id, m]));
  for (const id of keyOrders) {
    const m = byId.get(id);
    if (m && !featuredIds.has(id)) {
      featuredIds.add(id);
      displayModes.push(attachSeat(m));
    }
  }

  // 2. Add lowest resonant modes inside 20–300 Hz, balancing Axial, Tangential, and Oblique modes
  const capPerType = { Axial: 18, Tangential: 16, Oblique: 10 };
  const takenType = { Axial: 0, Tangential: 0, Oblique: 0 };
  for (let i = 0; i < eigen.modes.length; i++) {
    const m = eigen.modes[i];
    if (featuredIds.has(m.id)) {
      takenType[m.type]++;
      continue;
    }
    if (takenType[m.type] < capPerType[m.type]) {
      featuredIds.add(m.id);
      takenType[m.type]++;
      displayModes.push(attachSeat(m));
    }
    if (displayModes.length >= 44) break;
  }

  displayModes.sort((a, b) => a.frequency - b.frequency || a.order - b.order);

  return {
    box,
    rt60,
    schroederFreq,
    minFreqHz: eigen.minFreqHz,
    maxFreqHz: eigen.maxFreqHz,
    modes: eigen.modes,
    allModes: eigen.allModes,
    counts: eigen.counts,
    allCounts: eigen.allCounts,
    bonello,
    seatResponse,
    displayModes,
  };
}
