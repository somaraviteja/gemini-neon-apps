/**
 * 3D Pedestrian Walkability Heat-Exposure Routing Engine (Coolest Path Finder).
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 * Computes both:
 *  - Shortest Path: pure Euclidean A* avoiding solid building obstacles (with corner-cut guard)
 *  - Coolest Path: thermally-weighted A* minimizing cumulative UTCI heat-stress dose
 *      sum( dist * (1 + alpha * max(0, UTCI - 26)^gamma) )
 *    so pedestrians naturally hug shaded building corridors, oak tree canopies,
 *    evaporative mist plazas, and ventilated breezeways.
 */

import { CELL_SIZE_M } from './constants.js';
import { clamp } from './solar.js';

export const WALK_SPEED_MS = 1.35;         // Standard urban pedestrian speed (~4.86 km/h)
export const UTCI_COMFORT_C = 26.0;        // UTCI "No Thermal Stress" upper threshold (°C)
export const DEFAULT_THERMAL_ALPHA = 0.024;
export const DEFAULT_THERMAL_GAMMA = 2.0;

// 8-connected neighbor offsets: 4 cardinal + 4 diagonal
const DIRS_X = new Int8Array([1, -1, 0, 0, 1, 1, -1, -1]);
const DIRS_Y = new Int8Array([0, 0, 1, -1, 1, -1, 1, -1]);
const DIRS_DIST = new Float64Array([
  1, 1, 1, 1,
  Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2,
]);

/**
 * Thermal heat-stress penalty multiplier for a single cell UTCI (°C).
 * Equals 1.0 at or below 26°C comfort threshold, rising super-linearly under heat stress.
 */
export function thermalStepMultiplier(
  utciC,
  alpha = DEFAULT_THERMAL_ALPHA,
  gamma = DEFAULT_THERMAL_GAMMA
) {
  const excess = utciC > UTCI_COMFORT_C ? utciC - UTCI_COMFORT_C : 0.0;
  return 1.0 + alpha * Math.pow(excess, gamma);
}

/**
 * Compact binary min-heap for fast, low-allocation A* priority queue.
 */
class MinHeap {
  constructor(capacity = 512) {
    this.nodes = new Int32Array(capacity);
    this.keys = new Float64Array(capacity);
    this.size = 0;
  }

  _grow() {
    const nextCap = this.nodes.length * 2;
    const nextNodes = new Int32Array(nextCap);
    const nextKeys = new Float64Array(nextCap);
    nextNodes.set(this.nodes);
    nextKeys.set(this.keys);
    this.nodes = nextNodes;
    this.keys = nextKeys;
  }

  push(nodeIdx, priority) {
    if (this.size >= this.nodes.length) this._grow();
    let i = this.size++;
    this.nodes[i] = nodeIdx;
    this.keys[i] = priority;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent] <= priority) break;
      this.nodes[i] = this.nodes[parent];
      this.keys[i] = this.keys[parent];
      i = parent;
    }
    this.nodes[i] = nodeIdx;
    this.keys[i] = priority;
  }

  pop() {
    if (this.size === 0) return -1;
    const top = this.nodes[0];
    this.size--;
    if (this.size > 0) {
      const lastNode = this.nodes[this.size];
      const lastKey = this.keys[this.size];
      let i = 0;
      const half = this.size >> 1;
      while (i < half) {
        let child = (i << 1) + 1;
        const right = child + 1;
        if (right < this.size && this.keys[right] < this.keys[child]) {
          child = right;
        }
        if (lastKey <= this.keys[child]) break;
        this.nodes[i] = this.nodes[child];
        this.keys[i] = this.keys[child];
        i = child;
      }
      this.nodes[i] = lastNode;
      this.keys[i] = lastKey;
    }
    return top;
  }
}

/**
 * Snap a grid coordinate (gx, gy) to the nearest walkable street/plaza cell (buildingHeight <= 0).
 */
export function snapToNearestWalkable(solver, gx, gy) {
  const { nx, ny, buildingHeight } = solver;
  const cx = clamp(Math.round(gx), 0, nx - 1);
  const cy = clamp(Math.round(gy), 0, ny - 1);

  if (buildingHeight[cy * nx + cx] <= 0) {
    return { x: cx, y: cy };
  }

  const maxR = Math.max(nx, ny);
  let bestX = -1;
  let bestY = -1;
  let bestD2 = Infinity;

  for (let r = 1; r <= maxR; r++) {
    const x0 = Math.max(0, cx - r);
    const x1 = Math.min(nx - 1, cx + r);
    const y0 = Math.max(0, cy - r);
    const y1 = Math.min(ny - 1, cy + r);

    for (let x = x0; x <= x1; x++) {
      for (const y of [y0, y1]) {
        if (buildingHeight[y * nx + x] <= 0) {
          const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestX = x;
            bestY = y;
          }
        }
      }
    }
    for (let y = y0 + 1; y < y1; y++) {
      for (const x of [x0, x1]) {
        if (buildingHeight[y * nx + x] <= 0) {
          const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestX = x;
            bestY = y;
          }
        }
      }
    }
    if (bestX >= 0) {
      return { x: bestX, y: bestY };
    }
  }
  return null;
}

/**
 * Return curated scenic Origin A -> Destination B walkable endpoints tailored to each urban preset.
 */
export function getDefaultRouteEndpoints(presetId, solver) {
  const { nx, ny } = solver;
  const sx = nx / 72;
  const sy = ny / 56;

  const rawByPreset = {
    // NW plaza corner -> SE civic steps: straight path cuts across scorching 48°C open asphalt;
    // coolest path curves through the SW oak/mist pocket oasis & shaded colonnade.
    phoenix: {
      start: { x: Math.round(17 * sx), y: Math.round(18 * sy) },
      end: { x: Math.round(42 * sx), y: Math.round(40 * sy) },
    },
    // NW avenue -> SE avenue: coolest path hugs deep skyscraper shadow canyons & Bryant pocket park
    manhattan: {
      start: { x: Math.round(17 * sx), y: Math.round(16 * sy) },
      end: { x: Math.round(53 * sx), y: Math.round(40 * sy) },
    },
    // SW outer approach -> NE outer approach: routes through shaded limestone courtyard & fountain
    mediterranean: {
      start: { x: Math.round(16 * sx), y: Math.round(38 * sy) },
      end: { x: Math.round(55 * sx), y: Math.round(17 * sy) },
    },
    // SW alley -> NE quarter: glides along the breezy urban cooling canal & pocket shrine grove
    tokyo: {
      start: { x: Math.round(11 * sx), y: Math.round(42 * sy) },
      end: { x: Math.round(58 * sx), y: Math.round(12 * sy) },
    },
    // Barcelona Eixample Superblock: West Rambla -> North-South Superilla plaza & chamfered avenues
    barcelona_eixample: {
      start: { x: Math.round(6 * sx), y: Math.round(28 * sy) },
      end: { x: Math.round(36 * sx), y: Math.round(6 * sy) },
    },
    // Singapore Marina Pocket District: SW quay promenade -> NE waterfront bayfront
    singapore_marina: {
      start: { x: Math.round(8 * sx), y: Math.round(44 * sy) },
      end: { x: Math.round(64 * sx), y: Math.round(14 * sy) },
    },
  };

  const raw = rawByPreset[presetId] || rawByPreset.phoenix;
  let start = snapToNearestWalkable(solver, raw.start.x, raw.start.y) || { x: 1, y: 1 };
  let end = snapToNearestWalkable(solver, raw.end.x, raw.end.y) || { x: nx - 2, y: ny - 2 };

  // For custom/imported GeoJSON cities, ensure endpoints don't start trapped inside an enclosed courtyard hole
  if (!rawByPreset[presetId]) {
    const probe = findPedestrianPath(solver, start, end, { mode: 'shortest' });
    if (!probe.reachable) {
      start = snapToNearestWalkable(solver, 1, Math.round(ny * 0.5)) || { x: 1, y: 1 };
      end = snapToNearestWalkable(solver, nx - 2, Math.round(ny * 0.5)) || { x: nx - 2, y: ny - 2 };
    }
  }
  return { start, end };
}

/**
 * Compute detailed distance-weighted walkability & thermal-exposure metrics along a cell path.
 */
export function evaluatePathMetrics(
  solver,
  cells,
  {
    alpha = DEFAULT_THERMAL_ALPHA,
    gamma = DEFAULT_THERMAL_GAMMA,
    walkSpeedMs = WALK_SPEED_MS,
  } = {}
) {
  if (!cells || cells.length === 0) return null;

  const { nx, utci, shadow, speed, solarPos } = solver;
  const cellSizeM = solver.cellSizeM || CELL_SIZE_M;
  const isDay = solarPos ? solarPos.isDay : true;

  if (cells.length === 1) {
    const idx = cells[0].y * nx + cells[0].x;
    const u = utci[idx];
    const sh = isDay ? clamp(shadow[idx], 0, 1) : 1.0;
    return {
      distanceM: 0,
      walkTimeSec: 0,
      meanUtci: u,
      peakUtci: u,
      minUtci: u,
      thermalDose: 0,
      excessDose: 0,
      shadeFraction: sh,
      shadePct: sh * 100,
      meanWindMs: speed[idx],
      cellCount: 1,
    };
  }

  let totalDist = 0;
  let weightedUtci = 0;
  let totalThermalDose = 0;
  let totalExcessDose = 0;
  let weightedShade = 0;
  let weightedWind = 0;
  let peakUtci = -Infinity;
  let minUtci = Infinity;

  let prev = cells[0];
  let prevIdx = prev.y * nx + prev.x;
  let prevUtci = utci[prevIdx];
  let prevMult = thermalStepMultiplier(prevUtci, alpha, gamma);
  let prevShade = isDay ? clamp(shadow[prevIdx], 0, 1) : 1.0;
  let prevWind = speed[prevIdx];

  peakUtci = prevUtci;
  minUtci = prevUtci;

  for (let i = 1; i < cells.length; i++) {
    const cur = cells[i];
    const curIdx = cur.y * nx + cur.x;
    const stepDist = Math.hypot(cur.x - prev.x, cur.y - prev.y) * cellSizeM;

    const curUtci = utci[curIdx];
    const curMult = thermalStepMultiplier(curUtci, alpha, gamma);
    const curShade = isDay ? clamp(shadow[curIdx], 0, 1) : 1.0;
    const curWind = speed[curIdx];

    const avgUtci = 0.5 * (prevUtci + curUtci);
    const avgMult = 0.5 * (prevMult + curMult);
    const avgShade = 0.5 * (prevShade + curShade);
    const avgWind = 0.5 * (prevWind + curWind);

    totalDist += stepDist;
    weightedUtci += stepDist * avgUtci;
    totalThermalDose += stepDist * avgMult;
    totalExcessDose += stepDist * Math.max(0, avgUtci - UTCI_COMFORT_C);
    weightedShade += stepDist * avgShade;
    weightedWind += stepDist * avgWind;

    if (curUtci > peakUtci) peakUtci = curUtci;
    if (curUtci < minUtci) minUtci = curUtci;

    prev = cur;
    prevIdx = curIdx;
    prevUtci = curUtci;
    prevMult = curMult;
    prevShade = curShade;
    prevWind = curWind;
  }

  const invDist = totalDist > 1e-9 ? 1.0 / totalDist : 0;
  const shadeFraction = clamp(weightedShade * invDist, 0, 1);

  return {
    distanceM: totalDist,
    walkTimeSec: totalDist / Math.max(walkSpeedMs, 0.2),
    meanUtci: weightedUtci * invDist,
    peakUtci,
    minUtci,
    thermalDose: totalThermalDose,
    excessDose: totalExcessDose,
    shadeFraction,
    shadePct: shadeFraction * 100,
    meanWindMs: weightedWind * invDist,
    cellCount: cells.length,
  };
}

/**
 * Gently smooth discrete cell centers for architectural 3D ribbon rendering while strictly
 * refusing to pull any point inside a building footprint.
 */
function buildSmoothRibbonPoints(solver, cells) {
  if (!cells || cells.length === 0) return [];
  const { nx, ny, buildingHeight } = solver;
  const pts = cells.map((c) => ({ x: c.x + 0.5, y: c.y + 0.5 }));
  if (pts.length <= 2) return pts;

  const out = new Array(pts.length);
  out[0] = pts[0];
  out[pts.length - 1] = pts[pts.length - 1];

  for (let i = 1; i < pts.length - 1; i++) {
    const sx = 0.25 * pts[i - 1].x + 0.5 * pts[i].x + 0.25 * pts[i + 1].x;
    const sy = 0.25 * pts[i - 1].y + 0.5 * pts[i].y + 0.25 * pts[i + 1].y;
    const ix = clamp(Math.floor(sx), 0, nx - 1);
    const iy = clamp(Math.floor(sy), 0, ny - 1);
    if (buildingHeight[iy * nx + ix] <= 0) {
      out[i] = { x: sx, y: sy };
    } else {
      out[i] = pts[i];
    }
  }
  return out;
}

/**
 * Find optimal 8-connected pedestrian path from start -> end using admissible A*.
 *
 * @param {object} solver MicroclimateSolver instance
 * @param {{x:number, y:number}} startPt
 * @param {{x:number, y:number}} endPt
 * @param {object} options { mode: 'coolest'|'shortest', alpha, gamma, walkSpeedMs, strictEndpoints }
 */
export function findPedestrianPath(solver, startPt, endPt, options = {}) {
  const mode = options.mode === 'shortest' ? 'shortest' : 'coolest';
  const alpha = options.alpha ?? DEFAULT_THERMAL_ALPHA;
  const gamma = options.gamma ?? DEFAULT_THERMAL_GAMMA;
  const walkSpeedMs = options.walkSpeedMs ?? WALK_SPEED_MS;
  const strictEndpoints = Boolean(options.strictEndpoints);

  const { nx, ny, n, buildingHeight, utci } = solver;
  const cellSizeM = solver.cellSizeM || CELL_SIZE_M;

  let start;
  let end;
  if (strictEndpoints) {
    const sx = Math.round(startPt.x);
    const sy = Math.round(startPt.y);
    const ex = Math.round(endPt.x);
    const ey = Math.round(endPt.y);
    if (
      sx < 0 || sx >= nx || sy < 0 || sy >= ny ||
      ex < 0 || ex >= nx || ey < 0 || ey >= ny ||
      buildingHeight[sy * nx + sx] > 0 ||
      buildingHeight[ey * nx + ex] > 0
    ) {
      return { reachable: false, mode, start: startPt, end: endPt, cells: [], smoothPoints: [], metrics: null };
    }
    start = { x: sx, y: sy };
    end = { x: ex, y: ey };
  } else {
    start = snapToNearestWalkable(solver, startPt.x, startPt.y);
    end = snapToNearestWalkable(solver, endPt.x, endPt.y);
    if (!start || !end) {
      return { reachable: false, mode, start: startPt, end: endPt, cells: [], smoothPoints: [], metrics: null };
    }
  }

  const startIdx = start.y * nx + start.x;
  const endIdx = end.y * nx + end.x;

  if (startIdx === endIdx) {
    const cells = [{ x: start.x, y: start.y }];
    return {
      reachable: true,
      mode,
      start,
      end,
      cells,
      smoothPoints: buildSmoothRibbonPoints(solver, cells),
      metrics: evaluatePathMetrics(solver, cells, { alpha, gamma, walkSpeedMs }),
    };
  }

  // Precompute thermal multipliers & exact admissible lower bound minMult
  let mult = null;
  let minMult = 1.0;
  if (mode === 'coolest') {
    mult = new Float64Array(n);
    minMult = Infinity;
    for (let i = 0; i < n; i++) {
      if (buildingHeight[i] <= 0) {
        const m = thermalStepMultiplier(utci[i], alpha, gamma);
        mult[i] = m;
        if (m < minMult) minMult = m;
      }
    }
    if (!Number.isFinite(minMult) || minMult < 1.0) minMult = 1.0;
  }

  const gScore = new Float64Array(n);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(n);
  cameFrom.fill(-1);
  const closed = new Uint8Array(n);

  const heap = new MinHeap(512);
  const ex = end.x;
  const ey = end.y;
  const hScale = cellSizeM * minMult;

  gScore[startIdx] = 0;
  heap.push(startIdx, Math.hypot(ex - start.x, ey - start.y) * hScale);

  let found = false;

  while (heap.size > 0) {
    const cur = heap.pop();
    if (closed[cur]) continue;
    if (cur === endIdx) {
      found = true;
      break;
    }
    closed[cur] = 1;

    const cx = cur % nx;
    const cy = (cur - cx) / nx;
    const curG = gScore[cur];

    for (let d = 0; d < 8; d++) {
      const dx = DIRS_X[d];
      const dy = DIRS_Y[d];
      const tx = cx + dx;
      const ty = cy + dy;
      if (tx < 0 || tx >= nx || ty < 0 || ty >= ny) continue;

      const nextIdx = ty * nx + tx;
      if (closed[nextIdx] || buildingHeight[nextIdx] > 0) continue;

      // Prevent diagonal corner-cutting through building corners
      if (dx !== 0 && dy !== 0) {
        if (buildingHeight[cy * nx + tx] > 0 || buildingHeight[ty * nx + cx] > 0) {
          continue;
        }
      }

      const stepDist = DIRS_DIST[d] * cellSizeM;
      const stepCost = mode === 'coolest' ? stepDist * 0.5 * (mult[cur] + mult[nextIdx]) : stepDist;
      const tentativeG = curG + stepCost;

      if (tentativeG < gScore[nextIdx]) {
        gScore[nextIdx] = tentativeG;
        cameFrom[nextIdx] = cur;
        const h = Math.hypot(ex - tx, ey - ty) * hScale;
        heap.push(nextIdx, tentativeG + h);
      }
    }
  }

  if (!found) {
    return { reachable: false, mode, start, end, cells: [], smoothPoints: [], metrics: null };
  }

  // Reconstruct contiguous cell sequence from start -> end
  const rev = [];
  let trace = endIdx;
  while (trace !== -1) {
    const x = trace % nx;
    const y = (trace - x) / nx;
    rev.push({ x, y });
    if (trace === startIdx) break;
    trace = cameFrom[trace];
  }
  rev.reverse();

  return {
    reachable: true,
    mode,
    start,
    end,
    cells: rev,
    smoothPoints: buildSmoothRibbonPoints(solver, rev),
    metrics: evaluatePathMetrics(solver, rev, { alpha, gamma, walkSpeedMs }),
  };
}

/**
 * Compute BOTH the Shortest Path and Coolest Shaded Path plus comparative walkability telemetry.
 */
export function computePedestrianRoutes(solver, startPt, endPt, options = {}) {
  const shortest = findPedestrianPath(solver, startPt, endPt, { ...options, mode: 'shortest' });
  const coolest = findPedestrianPath(solver, startPt, endPt, { ...options, mode: 'coolest' });

  if (!shortest.reachable || !coolest.reachable) {
    return {
      reachable: false,
      start: shortest.start || startPt,
      end: shortest.end || endPt,
      shortest,
      coolest,
      comparison: null,
    };
  }

  const sm = shortest.metrics;
  const cm = coolest.metrics;

  const utciReductionC = sm.meanUtci - cm.meanUtci;
  const peakReductionC = sm.peakUtci - cm.peakUtci;
  const doseReduction = Math.max(0, sm.thermalDose - cm.thermalDose);
  const doseReductionPct = sm.thermalDose > 1e-6 ? (doseReduction / sm.thermalDose) * 100 : 0;
  const excessDoseReductionPct =
    sm.excessDose > 1e-6 ? Math.max(0, ((sm.excessDose - cm.excessDose) / sm.excessDose) * 100) : 0;
  const detourM = cm.distanceM - sm.distanceM;
  const detourPct = sm.distanceM > 1e-6 ? (detourM / sm.distanceM) * 100 : 0;
  const extraTimeSec = cm.walkTimeSec - sm.walkTimeSec;
  const shadeGainPct = (cm.shadeFraction - sm.shadeFraction) * 100;

  return {
    reachable: true,
    start: coolest.start,
    end: coolest.end,
    shortest,
    coolest,
    comparison: {
      utciReductionC,
      peakReductionC,
      doseReduction,
      doseReductionPct,
      excessDoseReductionPct,
      detourM,
      detourPct,
      extraTimeSec,
      shadeGainPct,
    },
  };
}

/**
 * Format pedestrian walk duration cleanly (e.g., "2m 18s" or "44s").
 */
export function formatWalkTime(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins <= 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}
