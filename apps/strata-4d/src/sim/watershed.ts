import { clamp } from './noise';
import {
  EUSTATIC_MAX_M,
  EUSTATIC_MIN_M,
  type GeologicalState,
  type WatershedAnalysis,
  type WatershedBasin,
  type WatershedSegment,
  type WatershedStreamPoint,
} from './types';

/** Regional tectonic province width in km (800 km × 800 km = 640,000 km²). */
export const WATERSHED_DOMAIN_KM = 800;

export const WATERSHED_PALETTE: readonly { hex: string; rgb: [number, number, number] }[] = [
  { hex: '#38bdf8', rgb: [0.22, 0.74, 0.97] }, // Glacier Cyan
  { hex: '#34d399', rgb: [0.20, 0.83, 0.60] }, // Emerald Basin
  { hex: '#fbbf24', rgb: [0.98, 0.75, 0.14] }, // Golden Alluvial
  { hex: '#c084fc', rgb: [0.75, 0.52, 0.99] }, // Violet Gorge
  { hex: '#fb7185', rgb: [0.98, 0.44, 0.52] }, // Coral Foothills
  { hex: '#2dd4bf', rgb: [0.18, 0.83, 0.75] }, // Teal Delta
] as const;

const D8_DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const D8_DZ = [-1, -1, -1, 0, 0, 1, 1, 1];
const D8_DIST = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];

const SECONDS_PER_YEAR = 365.25 * 86400;

/**
 * Compact binary min-heap keyed by elevation for fast O(N log N) Priority-Flood depression filling.
 */
class MinHeap {
  private readonly idx: Int32Array;
  private readonly key: Float32Array;
  public size = 0;

  constructor(capacity: number) {
    this.idx = new Int32Array(capacity);
    this.key = new Float32Array(capacity);
  }

  public push(cellIdx: number, elev: number): void {
    let i = this.size++;
    this.idx[i] = cellIdx;
    this.key[i] = elev;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.key[p] <= this.key[i]) break;
      const ti = this.idx[p];
      const tk = this.key[p];
      this.idx[p] = this.idx[i];
      this.key[p] = this.key[i];
      this.idx[i] = ti;
      this.key[i] = tk;
      i = p;
    }
  }

  public pop(): number {
    const out = this.idx[0];
    const last = --this.size;
    if (last > 0) {
      this.idx[0] = this.idx[last];
      this.key[0] = this.key[last];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < last && this.key[l] < this.key[smallest]) smallest = l;
        if (r < last && this.key[r] < this.key[smallest]) smallest = r;
        if (smallest === i) break;
        const ti = this.idx[i];
        const tk = this.key[i];
        this.idx[i] = this.idx[smallest];
        this.key[i] = this.key[smallest];
        this.idx[smallest] = ti;
        this.key[smallest] = tk;
        i = smallest;
      }
    }
    return out;
  }
}

function generateBasinName(
  rank: number,
  headwaterX: number,
  headwaterZ: number,
  headwaterElevKm: number,
  meanPrecipMm: number,
  maxOrder: number
): string {
  const ns = headwaterZ < -0.25 ? 'Northern' : headwaterZ > 0.25 ? 'Southern' : '';
  const ew = headwaterX < -0.25 ? 'Western' : headwaterX > 0.25 ? 'Eastern' : '';
  const compass = [ns, ew].filter(Boolean).join(' ') || 'Central';

  let terrain = 'Piedmont';
  if (headwaterElevKm >= 4.2) terrain = 'Alpine Gorge';
  else if (headwaterElevKm >= 2.2) terrain = 'Highland';
  else if (meanPrecipMm >= 1450) terrain = 'Monsoon';
  else if (meanPrecipMm < 520) terrain = 'Arid Canyon';

  const suffix = maxOrder >= 4 ? 'River Basin' : maxOrder >= 3 ? 'Watershed' : 'Catchment';
  const candidate = `${compass} ${terrain} ${suffix}`;
  // Ensure clean distinction if multiple basins share quadrant
  return rank === 1 ? candidate : `${candidate}`;
}

/**
 * M23 — Computes hydrologically conditioned D8 drainage directions, exact Strahler stream orders (1..5),
 * drainage divide boundaries, catchment areas (km²), and estimated runoff discharge (m³/s)
 * for the top major watersheds.
 */
export function analyzeWatersheds(
  state: GeologicalState,
  seaLevelMeters = 0,
  maxBasins = 6
): WatershedAnalysis {
  const N = state.gridSize;
  const count = N * N;
  const clampedM = clamp(seaLevelMeters, EUSTATIC_MIN_M, EUSTATIC_MAX_M);
  const seaLevelKm = clampedM / 1000;
  const elev = state.elevation;
  const precip = state.precipitation;

  // 1. Priority-Flood depression filling (strictly on scratch buffer) for continuous headwater-to-coast routing
  const filled = new Float32Array(count);
  const visited = new Uint8Array(count);
  const heap = new MinHeap(count);

  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const i = iz * N + ix;
      const isBorder = ix === 0 || ix === N - 1 || iz === 0 || iz === N - 1;
      if (elev[i] <= seaLevelKm || isBorder) {
        filled[i] = elev[i];
        visited[i] = 1;
        heap.push(i, elev[i]);
      }
    }
  }

  const eps = 1e-4;
  while (heap.size > 0) {
    const u = heap.pop();
    const ux = u % N;
    const uz = (u / N) | 0;
    const fu = filled[u];

    for (let d = 0; d < 8; d++) {
      const vx = ux + D8_DX[d];
      const vz = uz + D8_DZ[d];
      if (vx < 0 || vx >= N || vz < 0 || vz >= N) continue;
      const v = vz * N + vx;
      if (visited[v]) continue;
      visited[v] = 1;
      const ev = elev[v];
      const nextF = ev <= fu + eps ? fu + eps : ev;
      filled[v] = nextF;
      heap.push(v, nextF);
    }
  }

  // 2. Compute D8 steepest-descent flow direction for every land cell
  const flowDir = new Int32Array(count);
  flowDir.fill(-1);
  const landIndices: number[] = [];

  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const i = iz * N + ix;
      if (elev[i] <= seaLevelKm) continue;
      landIndices.push(i);

      let bestSlope = 0;
      let bestNb = -1;
      const fi = filled[i];

      for (let d = 0; d < 8; d++) {
        const vx = ix + D8_DX[d];
        const vz = iz + D8_DZ[d];
        if (vx < 0 || vx >= N || vz < 0 || vz >= N) continue;
        const v = vz * N + vx;
        const drop = fi - filled[v];
        if (drop > 0) {
          const slope = drop / D8_DIST[d];
          if (slope > bestSlope) {
            bestSlope = slope;
            bestNb = v;
          }
        }
      }

      // If steepest neighbor is ocean, this cell is the coastal river mouth (outlet -> flowDir = -1)
      if (bestNb >= 0 && elev[bestNb] > seaLevelKm) {
        flowDir[i] = bestNb;
      } else {
        flowDir[i] = -1;
      }
    }
  }

  // 3. Topological sort (descending filled elevation: strict upstream -> downstream DAG order)
  landIndices.sort((a, b) => filled[b] - filled[a]);

  // 4. Flow accumulation & physical runoff discharge (m³/s)
  const cellSideKm = WATERSHED_DOMAIN_KM / Math.max(1, N - 1);
  const cellAreaKm2 = cellSideKm * cellSideKm;
  const cellAreaM2 = cellAreaKm2 * 1_000_000;

  const flowAccum = new Float32Array(count);
  const runoffAccum = new Float32Array(count);

  for (let k = 0; k < landIndices.length; k++) {
    const i = landIndices[k];
    flowAccum[i] = 1;
    const hRel = Math.max(0, elev[i] - seaLevelKm);
    const pMm = Math.max(20, precip[i]);
    const runoffCoeff = clamp(0.24 + 0.055 * hRel + 0.2 * clamp(pMm / 2400, 0, 1), 0.16, 0.74);
    runoffAccum[i] = (cellAreaM2 * (pMm / 1000) * runoffCoeff) / SECONDS_PER_YEAR;
  }

  for (let k = 0; k < landIndices.length; k++) {
    const u = landIndices[k];
    const d = flowDir[u];
    if (d >= 0) {
      flowAccum[d] += flowAccum[u];
      runoffAccum[d] += runoffAccum[u];
    }
  }

  // 5. Exact Strahler Stream Order (1..5) in upstream -> downstream topological order
  const channelThreshold = Math.max(3, Math.round(N * 0.04));
  const strahlerOrder = new Uint8Array(count);
  const inMaxOrder = new Uint8Array(count);
  const inMaxCount = new Uint8Array(count);

  for (let k = 0; k < landIndices.length; k++) {
    const u = landIndices[k];
    if (flowAccum[u] < channelThreshold) continue;

    let ord: number;
    if (inMaxOrder[u] === 0) {
      ord = 1;
    } else if (inMaxCount[u] >= 2) {
      ord = Math.min(5, inMaxOrder[u] + 1);
    } else {
      ord = inMaxOrder[u];
    }
    strahlerOrder[u] = ord;

    const d = flowDir[u];
    if (d >= 0) {
      if (ord > inMaxOrder[d]) {
        inMaxOrder[d] = ord;
        inMaxCount[d] = 1;
      } else if (ord === inMaxOrder[d]) {
        inMaxCount[d] += 1;
      }
    }
  }

  // 6. Delineate drainage basins by propagating outlet IDs upstream (downstream -> upstream)
  const rawBasin = new Int32Array(count);
  rawBasin.fill(-1);
  const outletCells: number[] = [];

  for (let k = landIndices.length - 1; k >= 0; k--) {
    const u = landIndices[k];
    const d = flowDir[u];
    if (d < 0) {
      rawBasin[u] = outletCells.length;
      outletCells.push(u);
    } else {
      rawBasin[u] = rawBasin[d];
    }
  }

  // Aggregate per-outlet basin metrics
  interface RawBasinAcc {
    rawId: number;
    mouthCell: number;
    cellCount: number;
    maxOrder: number;
    precipSum: number;
    headwaterCell: number;
    headwaterElev: number;
    dischargeM3s: number;
  }

  const accList: RawBasinAcc[] = outletCells.map((mouthCell, rawId) => ({
    rawId,
    mouthCell,
    cellCount: 0,
    maxOrder: 0,
    precipSum: 0,
    headwaterCell: mouthCell,
    headwaterElev: elev[mouthCell],
    dischargeM3s: runoffAccum[mouthCell],
  }));

  for (let k = 0; k < landIndices.length; k++) {
    const u = landIndices[k];
    const rid = rawBasin[u];
    if (rid < 0) continue;
    const acc = accList[rid];
    acc.cellCount++;
    acc.precipSum += precip[u];
    if (strahlerOrder[u] > acc.maxOrder) acc.maxOrder = strahlerOrder[u];
    if (elev[u] > acc.headwaterElev) {
      acc.headwaterElev = elev[u];
      acc.headwaterCell = u;
    }
  }

  // Filter viable watersheds and rank by discharge + catchment area
  const minBasinCells = Math.max(12, Math.floor(landIndices.length * 0.012));
  const ranked = accList
    .filter((b) => b.cellCount >= minBasinCells && b.dischargeM3s > 0)
    .sort((a, b) => {
      const scoreA = a.dischargeM3s * 0.6 + a.cellCount * cellAreaKm2 * 0.04;
      const scoreB = b.dischargeM3s * 0.6 + b.cellCount * cellAreaKm2 * 0.04;
      return scoreB - scoreA;
    })
    .slice(0, maxBasins);

  // Fallback: if very tiny land area, take largest available land basins
  if (ranked.length === 0 && accList.length > 0) {
    accList.sort((a, b) => b.cellCount - a.cellCount);
    ranked.push(...accList.slice(0, Math.min(maxBasins, accList.length)));
  }

  // Map raw basin ID -> top 1..K basin ID
  const rawToTop = new Int16Array(outletCells.length);
  const topBasinId = new Uint8Array(count);
  for (let r = 0; r < ranked.length; r++) {
    rawToTop[ranked[r].rawId] = r + 1;
  }

  for (let k = 0; k < landIndices.length; k++) {
    const u = landIndices[k];
    const rid = rawBasin[u];
    if (rid >= 0) {
      topBasinId[u] = rawToTop[rid];
    }
  }

  // 7. Compute drainage divide boundary mask
  const divideMask = new Float32Array(count);
  for (let iz = 1; iz < N - 1; iz++) {
    for (let ix = 1; ix < N - 1; ix++) {
      const i = iz * N + ix;
      const b = topBasinId[i];
      if (b === 0) continue;
      const n1 = topBasinId[i - 1];
      const n2 = topBasinId[i + 1];
      const n3 = topBasinId[i - N];
      const n4 = topBasinId[i + N];
      if (
        (n1 > 0 && n1 !== b) ||
        (n2 > 0 && n2 !== b) ||
        (n3 > 0 && n3 !== b) ||
        (n4 > 0 && n4 !== b)
      ) {
        divideMask[i] = 1.0;
      } else if (
        (n1 === 0 && elev[i - 1] > seaLevelKm) ||
        (n2 === 0 && elev[i + 1] > seaLevelKm) ||
        (n3 === 0 && elev[i - N] > seaLevelKm) ||
        (n4 === 0 && elev[i + N] > seaLevelKm)
      ) {
        divideMask[i] = 0.45;
      }
    }
  }

  // 8. Build upstream adjacency for tracing each basin's primary trunk river (headwater -> delta)
  const bestUpstream = new Int32Array(count);
  bestUpstream.fill(-1);
  for (let k = 0; k < landIndices.length; k++) {
    const u = landIndices[k];
    const d = flowDir[u];
    if (d >= 0) {
      const prev = bestUpstream[d];
      if (prev < 0 || flowAccum[u] > flowAccum[prev]) {
        bestUpstream[d] = u;
      }
    }
  }

  const toNorm = (i: number): { x: number; z: number } => ({
    x: ((i % N) / (N - 1)) * 2 - 1,
    z: (((i / N) | 0) / (N - 1)) * 2 - 1,
  });

  // Collect per-basin stream segments & main stem paths
  const segmentsByBasin: WatershedSegment[][] = ranked.map(() => []);
  for (let k = 0; k < landIndices.length; k++) {
    const u = landIndices[k];
    const bId = topBasinId[u];
    if (bId === 0) continue;
    const ord = strahlerOrder[u];
    if (ord === 0) continue;
    const d = flowDir[u];
    if (d < 0) continue;

    // Include order >= 2 streams, or order 1 streams with meaningful flow for crisp dendritic trees
    const minOrderForDraw = ranked[bId - 1].maxOrder >= 3 ? 2 : 1;
    if (ord >= minOrderForDraw || flowAccum[u] >= channelThreshold * 2.2) {
      const p0 = toNorm(u);
      const p1 = toNorm(d);
      segmentsByBasin[bId - 1].push({
        x0: p0.x,
        z0: p0.z,
        elev0Km: elev[u],
        x1: p1.x,
        z1: p1.z,
        elev1Km: elev[d],
        strahlerOrder: ord,
        basinId: bId,
      });
    }
  }

  const usedNames = new Set<string>();
  const basins: WatershedBasin[] = ranked.map((acc, idx) => {
    const bId = idx + 1;
    const palette = WATERSHED_PALETTE[idx % WATERSHED_PALETTE.length];

    // Trace main stem backward from coastal mouth to headwater
    const stemReversed: WatershedStreamPoint[] = [];
    let cur = acc.mouthCell;
    const maxSteps = N * 3;
    let guard = 0;
    while (cur >= 0 && guard < maxSteps) {
      const p = toNorm(cur);
      stemReversed.push({
        x: p.x,
        z: p.z,
        elevationKm: elev[cur],
        strahlerOrder: Math.max(1, strahlerOrder[cur]),
        dischargeM3s: runoffAccum[cur],
      });
      const up = bestUpstream[cur];
      if (up < 0 || up === cur) break;
      cur = up;
      guard++;
    }
    stemReversed.reverse();

    const headPt = stemReversed[0] ?? {
      ...toNorm(acc.headwaterCell),
      elevationKm: acc.headwaterElev,
      strahlerOrder: 1,
      dischargeM3s: runoffAccum[acc.headwaterCell],
    };
    const mouthPt = stemReversed[stemReversed.length - 1] ?? {
      ...toNorm(acc.mouthCell),
      elevationKm: elev[acc.mouthCell],
      strahlerOrder: Math.max(1, acc.maxOrder),
      dischargeM3s: acc.dischargeM3s,
    };

    const meanPrecip = acc.cellCount > 0 ? acc.precipSum / acc.cellCount : 0;
    let name = generateBasinName(
      bId,
      headPt.x,
      headPt.z,
      headPt.elevationKm,
      meanPrecip,
      Math.max(1, acc.maxOrder)
    );
    if (usedNames.has(name)) {
      name = `${name} #${bId}`;
    }
    usedNames.add(name);

    return {
      id: bId,
      name,
      colorHex: palette.hex,
      colorRgb: palette.rgb,
      cellCount: acc.cellCount,
      areaKm2: Math.round(acc.cellCount * cellAreaKm2),
      maxStrahlerOrder: Math.max(1, acc.maxOrder),
      dischargeM3s: Math.max(1, Math.round(acc.dischargeM3s)),
      meanPrecipitationMm: Math.round(meanPrecip),
      headwaterX: headPt.x,
      headwaterZ: headPt.z,
      headwaterElevKm: headPt.elevationKm,
      mouthX: mouthPt.x,
      mouthZ: mouthPt.z,
      mouthElevKm: mouthPt.elevationKm,
      mainStem: stemReversed,
      segments: segmentsByBasin[idx],
    };
  });

  return {
    gridSize: N,
    seaLevelKm,
    flowDir,
    flowAccum,
    strahlerOrder,
    basinId: topBasinId,
    divideMask,
    basins,
  };
}
