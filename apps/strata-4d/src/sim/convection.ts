import { sampleBilinear } from './geology';
import { clamp } from './noise';
import {
  BASE_DEPTH_KM,
  type ConvectionRegime,
  type ConvectionStreamline,
  type ConvectionStreamPoint,
  type GeologicalState,
  type MantleConvectionField,
} from './types';

/**
 * M21 — Computes surface geothermal heat-flow density (mW/m²) across the planetary grid.
 * Hot upwelling mantle plumes, active volcanism, and divergent rifts elevate heat flow
 * (140–340+ mW/m²), whereas cold descending oceanic slabs and deep trenches depress it
 * (22–48 mW/m²).
 */
export function computeSurfaceHeatFlow(
  state: GeologicalState,
  reuseBuffer?: Float32Array
): {
  heatFlowMwM2: Float32Array;
  minHeatFlowMwM2: number;
  maxHeatFlowMwM2: number;
  meanHeatFlowMwM2: number;
} {
  const N = state.gridSize;
  const count = N * N;
  const out =
    reuseBuffer && reuseBuffer.length === count ? reuseBuffer : new Float32Array(count);

  const elev = state.elevation;
  const crust = state.crustType;
  const strain = state.strain;
  const magmaH = state.magmaHeight;
  const magmaT = state.magmaTemp;
  const slabTop = state.slabTop;
  const slabTh = state.slabThickness;
  const volc = state.volcanism;

  let minVal = Infinity;
  let maxVal = -Infinity;
  let sum = 0;

  for (let i = 0; i < count; i++) {
    const h = elev[i];
    const c = crust[i];
    // Baseline conductive lithosphere heat flow: ~58 mW/m² continental, ~68 mW/m² oceanic
    let q = 68.0 - 10.0 * c;

    // Radiogenic granite thickening slight warmth in high continental cratons
    if (c > 0.5 && h > 0.5) {
      q += Math.min(14, h * 2.2) * c;
    }

    // 1. Hot upwelling asthenospheric magma plumes & diapirs
    const mt = magmaT[i];
    const mh = magmaH[i];
    if (mt > 0.04 && mh > BASE_DEPTH_KM + 0.35) {
      const burialKm = Math.max(0.2, h - mh);
      const proximity = clamp(1.0 - burialKm / 14.0, 0.08, 1.0);
      q += mt * (62.0 + 132.0 * proximity);
    }

    // 2. Active volcanic vents & caldera conduits
    if (volc[i] > 0.03) {
      q += volc[i] * 92.0;
    }

    // 3. Divergent rift decompression & thinned lithosphere (strain < 0)
    const st = strain[i];
    if (st < -0.04) {
      const ext = clamp(-st, 0, 2.2);
      q += ext * 66.0;
    }

    // 4. Cold subducting oceanic basalt slab thermal sink
    const sth = slabTh[i];
    if (sth > 0.12) {
      const slabDepthKm = Math.max(0.4, h - slabTop[i]);
      const slabProximity = clamp(1.0 - slabDepthKm / 12.5, 0.25, 1.0);
      const coldPull = clamp(sth / 2.0, 0, 1.45) * 38.0 * slabProximity;
      q -= coldPull;
    }

    // 5. Old cold abyssal oceanic trench forearc cooling (where no volcanism/rifting)
    if (h < -2.0 && c < 0.38 && volc[i] < 0.12 && st > -0.1) {
      const trenchFactor = clamp((-h - 2.0) / 4.2, 0, 1);
      q -= trenchFactor * 20.0;
    }

    q = clamp(q, 20.0, 380.0);
    out[i] = q;
    if (q < minVal) minVal = q;
    if (q > maxVal) maxVal = q;
    sum += q;
  }

  return {
    heatFlowMwM2: out,
    minHeatFlowMwM2: Number.isFinite(minVal) ? minVal : 55,
    maxHeatFlowMwM2: Number.isFinite(maxVal) ? maxVal : 65,
    meanHeatFlowMwM2: count > 0 ? sum / count : 60,
  };
}

/**
 * Samples local surface geothermal heat-flow density (mW/m²) at normalized coordinates (x, z) in [-1, 1].
 */
export function sampleHeatFlowAt(
  state: GeologicalState,
  xNorm: number,
  zNorm: number,
  cachedHeatFlow?: Float32Array | null
): number {
  const N = state.gridSize;
  if (cachedHeatFlow && cachedHeatFlow.length === N * N) {
    return sampleBilinear(cachedHeatFlow, N, xNorm, zNorm);
  }
  const { heatFlowMwM2 } = computeSurfaceHeatFlow(state);
  return sampleBilinear(heatFlowMwM2, N, xNorm, zNorm);
}

/**
 * Maps normalized convection thermal buoyancy [0..1] to RGB [0..1]:
 * 1.0 = incandescent crimson upwelling plume,
 * 0.5 = luminous amber-orange lateral ridge push,
 * 0.0 = electric cyan cold downwelling slab pull.
 */
export function mantleConvectionColor(tempNorm: number): [number, number, number] {
  const t = clamp(tempNorm, 0, 1);
  if (t < 0.5) {
    const f = t * 2.0;
    // Cyan [0.12, 0.82, 0.98] -> Amber-Orange [1.0, 0.56, 0.12]
    return [
      0.12 + (1.0 - 0.12) * f,
      0.82 + (0.56 - 0.82) * f,
      0.98 + (0.12 - 0.98) * f,
    ];
  }
  const f = (t - 0.5) * 2.0;
  // Amber-Orange [1.0, 0.56, 0.12] -> Incandescent Crimson [0.98, 0.14, 0.22]
  return [
    1.0 + (0.98 - 1.0) * f,
    0.56 + (0.14 - 0.56) * f,
    0.12 + (0.22 - 0.12) * f,
  ];
}

function classifyRegime(vy: number, tempNorm: number): ConvectionRegime {
  if (vy > 0.14 || tempNorm >= 0.67) return 'upwelling';
  if (vy < -0.14 || tempNorm <= 0.33) return 'downwelling';
  return 'lateral';
}

/**
 * M21 — Computes the 3D subsurface asthenospheric thermal convection streamlines
 * (hot upwelling plumes -> lateral ridge push -> cold descending slab pull)
 * alongside the full surface geothermal heat-flow density field (mW/m²).
 */
export function computeMantleConvection(
  state: GeologicalState,
  streamlineCount = 24,
  stepsPerLine = 32,
  reuseHeatBuffer?: Float32Array
): MantleConvectionField {
  const N = state.gridSize;
  const { heatFlowMwM2, minHeatFlowMwM2, maxHeatFlowMwM2, meanHeatFlowMwM2 } =
    computeSurfaceHeatFlow(state, reuseHeatBuffer);

  const heatSpan = Math.max(25, maxHeatFlowMwM2 - minHeatFlowMwM2);

  // Sample 3D asthenospheric velocity (vx, vy, vz) and thermal buoyancy at (xNorm, zNorm, yKm)
  const sampleConvectionAt = (
    x: number,
    z: number,
    yKm: number
  ): { vx: number; vy: number; vz: number; tempNorm: number; speed: number; ceilKm: number } => {
    const cx = clamp(x, -0.96, 0.96);
    const cz = clamp(z, -0.96, 0.96);
    const eps = 0.06;

    const surfKm = sampleBilinear(state.elevation, N, cx, cz);
    const ceilKm = Math.max(BASE_DEPTH_KM + 2.4, Math.min(surfKm - 0.85, -1.1));
    const floorKm = BASE_DEPTH_KM + 0.65;
    const zFrac = clamp((yKm - floorKm) / Math.max(0.5, ceilKm - floorKm), 0, 1);

    const qC = sampleBilinear(heatFlowMwM2, N, cx, cz);
    const qXp = sampleBilinear(heatFlowMwM2, N, Math.min(0.98, cx + eps), cz);
    const qXm = sampleBilinear(heatFlowMwM2, N, Math.max(-0.98, cx - eps), cz);
    const qZp = sampleBilinear(heatFlowMwM2, N, cx, Math.min(0.98, cz + eps));
    const qZm = sampleBilinear(heatFlowMwM2, N, cx, Math.max(-0.98, cz - eps));

    const gradX = (qXp - qXm) / (2 * eps * heatSpan);
    const gradZ = (qZp - qZm) / (2 * eps * heatSpan);

    const plateVx = sampleBilinear(state.velX, N, cx, cz) * 0.14;
    const plateVz = sampleBilinear(state.velZ, N, cx, cz) * 0.14;
    const magmaT = sampleBilinear(state.magmaTemp, N, cx, cz);
    const slabTh = sampleBilinear(state.slabThickness, N, cx, cz);
    const strain = sampleBilinear(state.strain, N, cx, cz);

    // Thermal anomaly relative to planetary mean [-1 .. +1]
    const thermalAnom = clamp((qC - meanHeatFlowMwM2) / Math.max(24, heatSpan * 0.42), -1, 1);

    // Vertical buoyancy: plumes & rifts rise, cold slabs & convergent trenches sink
    let buoyancy = thermalAnom * 0.72 + magmaT * 0.85 + clamp(-strain, 0, 1.4) * 0.45;
    buoyancy -= clamp(slabTh / 2.0, 0, 1.3) * 0.95;
    buoyancy -= clamp(strain, 0, 1.4) * 0.32;

    // Taper vertical velocity near the lithosphere lid and deep mantle floor so cells overturn smoothly
    const lidTaper = Math.sin(zFrac * Math.PI);
    let vy = buoyancy * (0.32 + 0.85 * lidTaper);
    if (zFrac > 0.86 && vy > 0) vy *= (1 - zFrac) / 0.14;
    if (zFrac < 0.14 && vy < 0) vy *= zFrac / 0.14;

    // Lateral flow: upper asthenosphere spreads outward from hot zones + coupled to plate velocity;
    // lower asthenosphere returns inward toward upwelling roots to close convection cells.
    const overturnSign = zFrac >= 0.46 ? 1.0 : -0.82;
    let vx = (-gradX * 0.95 + plateVx * 0.72) * overturnSign;
    let vz = (-gradZ * 0.95 + plateVz * 0.72) * overturnSign;

    // Ensure graceful horizontal sweep even in quiet uniform cratons
    const horizMag = Math.hypot(vx, vz);
    if (horizMag < 0.18) {
      const ang = Math.atan2(cz, cx) + (zFrac >= 0.46 ? 0.0 : Math.PI);
      vx += Math.cos(ang) * 0.24;
      vz += Math.sin(ang) * 0.24;
    }

    const speed = Math.hypot(vx, vy * 0.85, vz);
    // Thermal buoyancy color scalar [0..1]
    const tempNorm = clamp(
      0.5 + thermalAnom * 0.34 + magmaT * 0.34 - clamp(slabTh / 2.2, 0, 1) * 0.45 + vy * 0.24,
      0,
      1
    );

    return { vx, vy, vz, tempNorm, speed, ceilKm };
  };

  // Build deterministic seed points: hot upwelling roots + cold slab pull entries + distributed cell grid
  interface SeedPt {
    x: number;
    z: number;
    yKm: number;
  }
  const seeds: SeedPt[] = [];

  // Scan coarse candidates for hot plumes and cold slabs
  const hotCandidates: { x: number; z: number; score: number }[] = [];
  const coldCandidates: { x: number; z: number; score: number }[] = [];
  const scanStep = Math.max(4, Math.floor(N / 14));
  for (let iz = scanStep; iz < N - scanStep; iz += scanStep) {
    for (let ix = scanStep; ix < N - scanStep; ix += scanStep) {
      const idx = iz * N + ix;
      const x = (ix / (N - 1)) * 2 - 1;
      const z = (iz / (N - 1)) * 2 - 1;
      const hotScore = heatFlowMwM2[idx] + state.magmaTemp[idx] * 90 + Math.max(0, -state.strain[idx]) * 45;
      const coldScore =
        state.slabThickness[idx] * 60 +
        Math.max(0, meanHeatFlowMwM2 - heatFlowMwM2[idx]) * 1.4 +
        Math.max(0, state.strain[idx]) * 25;
      hotCandidates.push({ x, z, score: hotScore });
      coldCandidates.push({ x, z, score: coldScore });
    }
  }
  hotCandidates.sort((a, b) => b.score - a.score);
  coldCandidates.sort((a, b) => b.score - a.score);

  const addSpacedSeeds = (
    list: { x: number; z: number; score: number }[],
    quota: number,
    yKm: number,
    minDist: number
  ): void => {
    let added = 0;
    for (const cand of list) {
      if (added >= quota) break;
      let tooClose = false;
      for (const s of seeds) {
        if (Math.hypot(cand.x - s.x, cand.z - s.z) < minDist) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        seeds.push({ x: cand.x, z: cand.z, yKm });
        added++;
      }
    }
  };

  // Seed hot roots deep in asthenosphere so they rise crimson -> arch orange laterally
  addSpacedSeeds(hotCandidates, Math.floor(streamlineCount * 0.38), BASE_DEPTH_KM + 1.5, 0.28);
  // Seed cold slab-pull paths higher so they sweep laterally orange -> plunge cyan into mantle
  addSpacedSeeds(coldCandidates, Math.floor(streamlineCount * 0.34), -4.2, 0.28);

  // Fill remaining slots with structured asthenospheric cell seeds across the block
  const cols = 4;
  const rows = 4;
  for (let r = 0; r < rows && seeds.length < streamlineCount; r++) {
    for (let c = 0; c < cols && seeds.length < streamlineCount; c++) {
      const x = -0.72 + (c / (cols - 1)) * 1.44;
      const z = -0.72 + (r / (rows - 1)) * 1.44;
      let tooClose = false;
      for (const s of seeds) {
        if (Math.hypot(x - s.x, z - s.z) < 0.22) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        const yKm = (r + c) % 2 === 0 ? BASE_DEPTH_KM + 3.2 : -6.4;
        seeds.push({ x, z, yKm });
      }
    }
  }

  const streamlines: ConvectionStreamline[] = [];
  const dtStep = 0.095;
  const verticalKmScale = 3.2;

  for (let sIdx = 0; sIdx < seeds.length; sIdx++) {
    let x = seeds[sIdx].x;
    let z = seeds[sIdx].z;
    let yKm = seeds[sIdx].yKm;

    const points: ConvectionStreamPoint[] = [];
    let upCount = 0;
    let downCount = 0;

    for (let step = 0; step < stepsPerLine; step++) {
      const k1 = sampleConvectionAt(x, z, yKm);
      const floorKm = BASE_DEPTH_KM + 0.6;
      yKm = clamp(yKm, floorKm, k1.ceilKm);

      const regime = classifyRegime(k1.vy, k1.tempNorm);
      if (regime === 'upwelling') upCount++;
      else if (regime === 'downwelling') downCount++;

      points.push({
        t: stepsPerLine > 1 ? step / (stepsPerLine - 1) : 0,
        x,
        z,
        elevationKm: yKm,
        temperatureNorm: k1.tempNorm,
        speed: k1.speed,
        regime,
      });

      // Normalize step length so convection ribbons span smooth uniform visual arcs
      const norm1 = Math.max(0.25, Math.hypot(k1.vx, k1.vy * 0.85, k1.vz));
      const mx = clamp(x + (k1.vx / norm1) * dtStep * 0.5, -0.94, 0.94);
      const mz = clamp(z + (k1.vz / norm1) * dtStep * 0.5, -0.94, 0.94);
      const my = clamp(yKm + (k1.vy / norm1) * dtStep * verticalKmScale * 0.5, floorKm, k1.ceilKm);

      const k2 = sampleConvectionAt(mx, mz, my);
      const norm2 = Math.max(0.25, Math.hypot(k2.vx, k2.vy * 0.85, k2.vz));

      const nextX = x + (k2.vx / norm2) * dtStep;
      const nextZ = z + (k2.vz / norm2) * dtStep;
      const nextY = clamp(yKm + (k2.vy / norm2) * dtStep * verticalKmScale, floorKm, k2.ceilKm);

      if (Math.abs(nextX) > 0.95 || Math.abs(nextZ) > 0.95) {
        x = clamp(nextX, -0.95, 0.95);
        z = clamp(nextZ, -0.95, 0.95);
        yKm = nextY;
        break;
      }
      x = nextX;
      z = nextZ;
      yKm = nextY;
    }

    if (points.length >= 6) {
      // Renormalize t smoothly to [0..1]
      const m = points.length;
      for (let i = 0; i < m; i++) {
        points[i].t = i / (m - 1);
      }
      const dominantRegime: ConvectionRegime =
        upCount >= downCount && upCount >= m * 0.28
          ? 'upwelling'
          : downCount > upCount && downCount >= m * 0.28
            ? 'downwelling'
            : 'lateral';

      streamlines.push({
        id: sIdx,
        phase: (sIdx * 0.271) % 1,
        dominantRegime,
        points,
      });
    }
  }

  return {
    gridSize: N,
    heatFlowMwM2,
    minHeatFlowMwM2,
    maxHeatFlowMwM2,
    meanHeatFlowMwM2,
    streamlines,
  };
}
