import {
  allocateBuffers,
  DEFAULT_GRID_SIZE,
  DEFAULT_STEP_MA,
  finalizeGeologicalState,
  sampleBilinear,
  TIMELINE_END_MA,
  TIMELINE_START_MA,
} from './geology';
import { clamp, lerp, mulberry32, SeededNoise2D, smoothstep } from './noise';
import { PRESETS } from './presets';
import {
  BASE_DEPTH_KM,
  MAX_ELEVATION_KM,
  MIN_ELEVATION_KM,
  type GeologicalState,
  type GeologicalTimeline,
  type PresetConfig,
} from './types';

export type SketchBrushType = 'craton' | 'trench' | 'hotspot' | 'rift' | 'wind';

export const DEFAULT_SKETCH_RESOLUTION = 48;

export interface SketchBrushMeta {
  id: SketchBrushType;
  label: string;
  shortLabel: string;
  color: string;
  hint: string;
}

export const SKETCH_BRUSHES: readonly SketchBrushMeta[] = [
  {
    id: 'craton',
    label: 'Continental Craton',
    shortLabel: 'Craton',
    color: '#d6a26e',
    hint: 'Paint buoyant granite continents that fold into alpine mountains',
  },
  {
    id: 'trench',
    label: 'Oceanic Trench / Subduction',
    shortLabel: 'Trench',
    color: '#38bdf8',
    hint: 'Carve abyssal trenches driving plunging cold slabs & volcanic arcs',
  },
  {
    id: 'hotspot',
    label: 'Mantle Hotspot',
    shortLabel: 'Hotspot',
    color: '#ff6a1a',
    hint: 'Ignite deep incandescent mantle diapirs & shield volcano plumes',
  },
  {
    id: 'rift',
    label: 'Rift Zone',
    shortLabel: 'Rift',
    color: '#c084fc',
    hint: 'Split crust along stepped normal faults with axial rift volcanism',
  },
  {
    id: 'wind',
    label: 'Prevailing Wind Vector',
    shortLabel: 'Wind',
    color: '#fbbf24',
    hint: 'Drag across the map to orient moisture advection & rain shadows',
  },
] as const;

export interface TectonicSketch {
  resolution: number;
  seed: number;
  name: string;
  /** Continental granite craton mask [0..1] */
  craton: Float32Array;
  /** Oceanic subduction trench axis intensity [0..1] */
  trench: Float32Array;
  /** Subduction strike/dip hint vector X, Z */
  trenchDirX: Float32Array;
  trenchDirZ: Float32Array;
  /** Deep mantle plume / hotspot intensity [0..1] */
  hotspot: Float32Array;
  /** Divergent extensional rift zone intensity [0..1] */
  rift: Float32Array;
  /** Normalized prevailing wind vector */
  windX: number;
  windZ: number;
}

export interface SketchSummary {
  cratonPct: number;
  trenchCells: number;
  hotspotCells: number;
  riftCells: number;
  windAzimuthDeg: number;
  hasFeatures: boolean;
}

export function createEmptySketch(
  resolution = DEFAULT_SKETCH_RESOLUTION,
  seed = 6401,
  name = 'Custom Tectonic Sketch World'
): TectonicSketch {
  const count = resolution * resolution;
  return {
    resolution,
    seed,
    name,
    craton: new Float32Array(count),
    trench: new Float32Array(count),
    trenchDirX: new Float32Array(count),
    trenchDirZ: new Float32Array(count),
    hotspot: new Float32Array(count),
    rift: new Float32Array(count),
    windX: 0.85,
    windZ: -0.52,
  };
}

export function clearSketch(sketch: TectonicSketch): void {
  sketch.craton.fill(0);
  sketch.trench.fill(0);
  sketch.trenchDirX.fill(0);
  sketch.trenchDirZ.fill(0);
  sketch.hotspot.fill(0);
  sketch.rift.fill(0);
}

export function cloneSketch(sketch: TectonicSketch): TectonicSketch {
  return {
    resolution: sketch.resolution,
    seed: sketch.seed,
    name: sketch.name,
    craton: new Float32Array(sketch.craton),
    trench: new Float32Array(sketch.trench),
    trenchDirX: new Float32Array(sketch.trenchDirX),
    trenchDirZ: new Float32Array(sketch.trenchDirZ),
    hotspot: new Float32Array(sketch.hotspot),
    rift: new Float32Array(sketch.rift),
    windX: sketch.windX,
    windZ: sketch.windZ,
  };
}

/**
 * Paints a smooth radial brush stroke onto the 2D planetary tectonic sketch grid.
 * Coordinates xNorm, zNorm are in [-1, 1].
 */
export function paintSketchBrush(
  sketch: TectonicSketch,
  brush: SketchBrushType,
  xNorm: number,
  zNorm: number,
  radiusNorm = 0.2,
  strength = 0.85,
  dirX = 0,
  dirZ = 0
): void {
  if (brush === 'wind') {
    const len = Math.hypot(dirX, dirZ);
    if (len > 0.04) {
      sketch.windX = dirX / len;
      sketch.windZ = dirZ / len;
    }
    return;
  }

  const R = sketch.resolution;
  const rad = clamp(radiusNorm, 0.06, 0.55);
  const str = clamp(strength, 0.08, 1.0);
  const invTwoSigma2 = 1 / (2 * (rad * 0.55) * (rad * 0.55));
  const cx = clamp(xNorm, -1, 1);
  const cz = clamp(zNorm, -1, 1);

  const dirLen = Math.hypot(dirX, dirZ);
  const nDirX = dirLen > 1e-4 ? dirX / dirLen : 0;
  const nDirZ = dirLen > 1e-4 ? dirZ / dirLen : 0;

  for (let iz = 0; iz < R; iz++) {
    const z = (iz / (R - 1)) * 2 - 1;
    const dz = z - cz;
    if (Math.abs(dz) > rad * 1.45) continue;

    for (let ix = 0; ix < R; ix++) {
      const x = (ix / (R - 1)) * 2 - 1;
      const dx = x - cx;
      const d2 = dx * dx + dz * dz;
      if (d2 > rad * rad * 2.1) continue;

      const falloff = Math.exp(-d2 * invTwoSigma2);
      const delta = falloff * str;
      const idx = iz * R + ix;

      if (brush === 'craton') {
        sketch.craton[idx] = clamp(sketch.craton[idx] + delta * 0.72, 0, 1);
        // Painting craton gently lifts trench away so craton edges remain crisp
        sketch.trench[idx] = Math.max(0, sketch.trench[idx] - delta * 0.55);
      } else if (brush === 'trench') {
        sketch.trench[idx] = clamp(sketch.trench[idx] + delta * 0.88, 0, 1);
        // Trench sits in oceanic lithosphere
        sketch.craton[idx] = Math.max(0, sketch.craton[idx] - delta * 0.68);
        sketch.rift[idx] = Math.max(0, sketch.rift[idx] - delta * 0.45);
        if (dirLen > 1e-4) {
          sketch.trenchDirX[idx] = lerp(sketch.trenchDirX[idx], nDirX, clamp(delta, 0, 0.85));
          sketch.trenchDirZ[idx] = lerp(sketch.trenchDirZ[idx], nDirZ, clamp(delta, 0, 0.85));
        }
      } else if (brush === 'hotspot') {
        sketch.hotspot[idx] = clamp(sketch.hotspot[idx] + delta * 0.92, 0, 1);
      } else if (brush === 'rift') {
        sketch.rift[idx] = clamp(sketch.rift[idx] + delta * 0.88, 0, 1);
        sketch.trench[idx] = Math.max(0, sketch.trench[idx] - delta * 0.5);
      }
    }
  }
}

/**
 * Generates an inspiring deterministic planetary tectonic sketch with organic continental cratons,
 * an active oceanic subduction trench, a divergent rift zone, mantle hotspots, and prevailing winds.
 */
export function randomizeSketch(
  seed: number,
  resolution = DEFAULT_SKETCH_RESOLUTION
): TectonicSketch {
  const sketch = createEmptySketch(resolution, seed, `Sketched World #${seed}`);
  const rng = mulberry32(seed ^ 0x51f15e2d);
  const noise = new SeededNoise2D(seed ^ 0x2c1b3c6d);

  // 1. Paint 1-2 sweeping organic continental cratons
  const cratonCx = (rng() - 0.35) * 0.5;
  const cratonCz = (rng() - 0.5) * 0.4;
  const cratonAngle = rng() * Math.PI * 2;
  const cosA = Math.cos(cratonAngle);
  const sinA = Math.sin(cratonAngle);

  for (let s = 0; s < 14; s++) {
    const t = (s / 13) * 2 - 1;
    const lx = t * 0.62;
    const lz = Math.sin(t * 2.4 + rng() * 0.6) * 0.24 + (rng() - 0.5) * 0.14;
    const wx = clamp(cratonCx + lx * cosA - lz * sinA, -0.78, 0.78);
    const wz = clamp(cratonCz + lx * sinA + lz * cosA, -0.78, 0.78);
    paintSketchBrush(sketch, 'craton', wx, wz, 0.28 + rng() * 0.12, 0.82);
  }

  // Optional secondary island-continent block
  const secX = clamp(-cratonCx * 0.85 + (rng() - 0.5) * 0.35, -0.72, 0.72);
  const secZ = clamp(-cratonCz * 0.85 + (rng() - 0.5) * 0.35, -0.72, 0.72);
  for (let s = 0; s < 5; s++) {
    paintSketchBrush(
      sketch,
      'craton',
      clamp(secX + (rng() - 0.5) * 0.32, -0.8, 0.8),
      clamp(secZ + (rng() - 0.5) * 0.32, -0.8, 0.8),
      0.22 + rng() * 0.08,
      0.75
    );
  }

  // 2. Paint a curved offshore oceanic subduction trench flanking the main craton
  const trenchNormalX = -sinA;
  const trenchNormalZ = cosA;
  for (let s = 0; s < 15; s++) {
    const t = (s / 14) * 2 - 1;
    const lx = t * 0.74;
    const lz = -0.34 + 0.12 * Math.cos(t * 2.2) + noise.fbm(t * 2.0, seed * 0.01, 2) * 0.08;
    const wx = clamp(cratonCx + lx * cosA - lz * sinA, -0.88, 0.88);
    const wz = clamp(cratonCz + lx * sinA + lz * cosA, -0.88, 0.88);
    paintSketchBrush(sketch, 'trench', wx, wz, 0.13, 0.85, trenchNormalX, trenchNormalZ);
  }

  // 3. Paint a continental rift splitting part of the craton
  const riftSide = rng() > 0.5 ? 1 : -1;
  for (let s = 0; s < 9; s++) {
    const t = s / 8;
    const lx = lerp(-0.1, 0.52, t);
    const lz = riftSide * lerp(0.08, 0.42, t) + Math.sin(t * 4.0) * 0.05;
    const wx = clamp(cratonCx + lx * cosA - lz * sinA, -0.82, 0.82);
    const wz = clamp(cratonCz + lx * sinA + lz * cosA, -0.82, 0.82);
    paintSketchBrush(sketch, 'rift', wx, wz, 0.12, 0.82);
  }

  // 4. Place 2 deep mantle hotspots (1 oceanic shield chain, 1 intraplate plume)
  for (let h = 0; h < 2; h++) {
    const hx = (rng() * 1.4 - 0.7);
    const hz = (rng() * 1.4 - 0.7);
    paintSketchBrush(sketch, 'hotspot', hx, hz, 0.15 + rng() * 0.06, 0.95);
  }

  // 5. Orient prevailing wind across the trench & mountain arc for vivid rain-shadows
  const windAngle = Math.atan2(trenchNormalZ, trenchNormalX) + (rng() - 0.5) * 0.55;
  sketch.windX = Math.cos(windAngle);
  sketch.windZ = Math.sin(windAngle);

  return sketch;
}

/**
 * Creates a clean curated default starter sketch (Andean-style craton + offshore trench + rift + hotspot)
 * so opening the Sketch Studio immediately showcases how brushes compose a custom planet.
 */
export function createStarterSketch(
  resolution = DEFAULT_SKETCH_RESOLUTION,
  seed = 6401
): TectonicSketch {
  const sketch = createEmptySketch(resolution, seed, 'Sketched Super-Margin');
  // Main eastern continental craton
  for (let s = 0; s < 14; s++) {
    const z = lerp(-0.72, 0.72, s / 13);
    const x = 0.28 + 0.1 * Math.sin(z * 2.6);
    paintSketchBrush(sketch, 'craton', x, z, 0.34, 0.88);
    paintSketchBrush(sketch, 'craton', clamp(x + 0.32, -0.9, 0.9), z * 0.9, 0.3, 0.84);
  }
  // Curved offshore Pacific-style subduction trench on western margin
  for (let s = 0; s < 15; s++) {
    const z = lerp(-0.78, 0.78, s / 14);
    const x = -0.32 + 0.11 * Math.sin(z * 2.5 + 0.3);
    paintSketchBrush(sketch, 'trench', x, z, 0.14, 0.88, 1.0, 0.0);
  }
  // Intraplate divergent rift valley in eastern interior
  for (let s = 0; s < 9; s++) {
    const z = lerp(-0.48, 0.42, s / 8);
    const x = 0.58 + 0.06 * Math.cos(z * 3.8);
    paintSketchBrush(sketch, 'rift', x, z, 0.12, 0.82);
  }
  // Oceanic mantle hotspot volcano west of trench
  paintSketchBrush(sketch, 'hotspot', -0.68, -0.22, 0.18, 0.96);
  // Prevailing westerly trade wind blowing from ocean across trench & cordillera
  sketch.windX = 0.94;
  sketch.windZ = -0.34;
  return sketch;
}

export function summarizeSketch(sketch: TectonicSketch): SketchSummary {
  const count = sketch.resolution * sketch.resolution;
  let cratonCells = 0;
  let trenchCells = 0;
  let hotspotCells = 0;
  let riftCells = 0;
  for (let i = 0; i < count; i++) {
    if (sketch.craton[i] > 0.22) cratonCells++;
    if (sketch.trench[i] > 0.22) trenchCells++;
    if (sketch.hotspot[i] > 0.22) hotspotCells++;
    if (sketch.rift[i] > 0.22) riftCells++;
  }
  // Compass azimuth: 0° = N (-Z), 90° = E (+X)
  const rawDeg = (Math.atan2(sketch.windX, -sketch.windZ) * 180) / Math.PI;
  const windAzimuthDeg = ((Math.round(rawDeg) % 360) + 360) % 360;
  return {
    cratonPct: Math.round((cratonCells / Math.max(1, count)) * 100),
    trenchCells,
    hotspotCells,
    riftCells,
    windAzimuthDeg,
    hasFeatures: cratonCells + trenchCells + hotspotCells + riftCells > 4,
  };
}

/**
 * Separable box blur helper used to derive broad tectonic influence halos
 * (volcanic arc offset, rift shoulders, craton margin gradient) in O(N^2).
 */
function blurField2D(src: Float32Array, N: number, radius: number, passes = 2): Float32Array {
  let cur = new Float32Array(src);
  let tmp = new Float32Array(N * N);
  const r = Math.max(1, Math.round(radius));

  for (let pass = 0; pass < passes; pass++) {
    // Horizontal pass
    for (let iz = 0; iz < N; iz++) {
      const row = iz * N;
      for (let ix = 0; ix < N; ix++) {
        let sum = 0;
        let cnt = 0;
        const x0 = Math.max(0, ix - r);
        const x1 = Math.min(N - 1, ix + r);
        for (let k = x0; k <= x1; k++) {
          sum += cur[row + k];
          cnt++;
        }
        tmp[row + ix] = sum / cnt;
      }
    }
    // Vertical pass
    for (let iz = 0; iz < N; iz++) {
      const z0 = Math.max(0, iz - r);
      const z1 = Math.min(N - 1, iz + r);
      for (let ix = 0; ix < N; ix++) {
        let sum = 0;
        let cnt = 0;
        for (let k = z0; k <= z1; k++) {
          sum += tmp[k * N + ix];
          cnt++;
        }
        cur[iz * N + ix] = sum / cnt;
      }
    }
  }
  return cur;
}

interface CompiledSketchFields {
  craton: Float32Array;
  cratonBroad: Float32Array;
  trench: Float32Array;
  trenchBroad: Float32Array;
  hotspot: Float32Array;
  hotspotBroad: Float32Array;
  rift: Float32Array;
  riftBroad: Float32Array;
  /** Nearest trench distance in normalized [-1..1] units (capped at 1.2) */
  trenchDist: Float32Array;
  /** Signed distance along subduction plunge direction (> 0 = overriding plate inland of trench) */
  slabRun: Float32Array;
  /** Strength of nearest subduction trench [0..1] */
  slabStrength: Float32Array;
  /** Subduction plunge unit direction X, Z for each cell */
  subDirX: Float32Array;
  subDirZ: Float32Array;
}

function precomputeSketchFields(sketch: TectonicSketch, gridSize: number): CompiledSketchFields {
  const N = gridSize;
  const count = N * N;
  const R = sketch.resolution;

  const craton = new Float32Array(count);
  const trench = new Float32Array(count);
  const hotspot = new Float32Array(count);
  const rift = new Float32Array(count);

  for (let iz = 0; iz < N; iz++) {
    const z = (iz / (N - 1)) * 2 - 1;
    for (let ix = 0; ix < N; ix++) {
      const x = (ix / (N - 1)) * 2 - 1;
      const idx = iz * N + ix;
      craton[idx] = clamp(sampleBilinear(sketch.craton, R, x, z), 0, 1);
      trench[idx] = clamp(sampleBilinear(sketch.trench, R, x, z), 0, 1);
      hotspot[idx] = clamp(sampleBilinear(sketch.hotspot, R, x, z), 0, 1);
      rift[idx] = clamp(sampleBilinear(sketch.rift, R, x, z), 0, 1);
    }
  }

  const blurRad = Math.max(2, Math.round(N * 0.085));
  const cratonBroad = blurField2D(craton, N, blurRad, 2);
  const trenchBroad = blurField2D(trench, N, blurRad, 2);
  const hotspotBroad = blurField2D(hotspot, N, Math.max(2, Math.round(N * 0.065)), 2);
  const riftBroad = blurField2D(rift, N, Math.max(2, Math.round(N * 0.075)), 2);

  // Extract sparse trench control nodes (sampled from sketch grid) so slab plunge & volcanic arcs
  // orient physically beneath the adjacent continental craton!
  const trenchNodes: { x: number; z: number; dx: number; dz: number; w: number }[] = [];
  const stepR = Math.max(1, Math.floor(R / 24));
  for (let iz = 0; iz < R; iz += stepR) {
    const z = (iz / (R - 1)) * 2 - 1;
    for (let ix = 0; ix < R; ix += stepR) {
      const idx = iz * R + ix;
      const w = sketch.trench[idx];
      if (w < 0.24) continue;
      const x = (ix / (R - 1)) * 2 - 1;

      // Compute gradient of cratonBroad at (x, z) so slab naturally dives beneath the overriding craton!
      const gx =
        sampleBilinear(cratonBroad, N, clamp(x + 0.16, -1, 1), z) -
        sampleBilinear(cratonBroad, N, clamp(x - 0.16, -1, 1), z);
      const gz =
        sampleBilinear(cratonBroad, N, x, clamp(z + 0.16, -1, 1)) -
        sampleBilinear(cratonBroad, N, x, clamp(z - 0.16, -1, 1));
      const gLen = Math.hypot(gx, gz);
      let dx = sketch.trenchDirX[idx];
      let dz = sketch.trenchDirZ[idx];
      if (gLen > 0.04) {
        dx = gx / gLen;
        dz = gz / gLen;
      } else {
        const dLen = Math.hypot(dx, dz);
        if (dLen > 0.05) {
          dx /= dLen;
          dz /= dLen;
        } else {
          // Default eastward plunge if no craton gradient or stroke hint
          dx = 1;
          dz = 0;
        }
      }
      trenchNodes.push({ x, z, dx, dz, w });
    }
  }

  const trenchDist = new Float32Array(count);
  const slabRun = new Float32Array(count);
  const slabStrength = new Float32Array(count);
  const subDirX = new Float32Array(count);
  const subDirZ = new Float32Array(count);
  trenchDist.fill(1.2);

  if (trenchNodes.length > 0) {
    for (let iz = 0; iz < N; iz++) {
      const z = (iz / (N - 1)) * 2 - 1;
      for (let ix = 0; ix < N; ix++) {
        const x = (ix / (N - 1)) * 2 - 1;
        const idx = iz * N + ix;

        let bestD2 = 1.44;
        let bestNode = trenchNodes[0];
        for (let k = 0; k < trenchNodes.length; k++) {
          const n = trenchNodes[k];
          const d2 = (x - n.x) * (x - n.x) + (z - n.z) * (z - n.z);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestNode = n;
          }
        }
        const dist = Math.sqrt(bestD2);
        trenchDist[idx] = dist;
        if (dist < 0.95) {
          const rx = x - bestNode.x;
          const rz = z - bestNode.z;
          const along = rx * bestNode.dx + rz * bestNode.dz;
          const perp = Math.abs(-rx * bestNode.dz + rz * bestNode.dx);
          slabRun[idx] = along;
          slabStrength[idx] = bestNode.w * (1 - smoothstep(0.18, 0.55, perp));
          subDirX[idx] = bestNode.dx;
          subDirZ[idx] = bestNode.dz;
        }
      }
    }
  }

  return {
    craton,
    cratonBroad,
    trench,
    trenchBroad,
    hotspot,
    hotspotBroad,
    rift,
    riftBroad,
    trenchDist,
    slabRun,
    slabStrength,
    subDirX,
    subDirZ,
  };
}

export function buildSketchPresetConfig(sketch: TectonicSketch): PresetConfig {
  const base = PRESETS['custom-sketch'];
  const summary = summarizeSketch(sketch);
  const windLen = Math.hypot(sketch.windX, sketch.windZ) || 1;
  return {
    ...base,
    name: sketch.name || base.name,
    subtitle: `Craton ${summary.cratonPct}% · Wind ${summary.windAzimuthDeg}° · Custom 500 Ma Evolution`,
    defaultSeed: sketch.seed,
    windX: sketch.windX / windLen,
    windZ: sketch.windZ / windLen,
  };
}

/**
 * Compiles a user-painted TectonicSketch into a full physical GeologicalState at any ageMa (500 Ma -> 0 Ma),
 * feeding folded stratigraphy, plunging slabs, volcanic arcs, mantle hotspots, rift grabens,
 * rain-shadow biomes, and D8 rivers into the full Strata 4D engine.
 */
export function compileSketchSnapshot(
  sketch: TectonicSketch,
  ageMa = 0,
  gridSize = DEFAULT_GRID_SIZE,
  cachedFields?: CompiledSketchFields
): GeologicalState {
  const clampedAge = clamp(ageMa, TIMELINE_END_MA, TIMELINE_START_MA);
  const p = clamp((TIMELINE_START_MA - clampedAge) / (TIMELINE_START_MA - TIMELINE_END_MA), 0, 1);

  const preset = buildSketchPresetConfig(sketch);
  const fields = cachedFields ?? precomputeSketchFields(sketch, gridSize);
  const noiseA = new SeededNoise2D(sketch.seed);
  const noiseB = new SeededNoise2D(sketch.seed ^ 0x9e3779b9);

  const cellCount = gridSize * gridSize;
  const buf = allocateBuffers(cellCount);

  const convergePhase = smoothstep(0.08, 0.96, p);
  const orogenyPhase = smoothstep(0.22, 1.0, p);
  const riftPhase = smoothstep(0.18, 1.0, p);
  const plumePhase = smoothstep(0.05, 0.85, p);

  for (let iz = 0; iz < gridSize; iz++) {
    const z = (iz / (gridSize - 1)) * 2 - 1;
    for (let ix = 0; ix < gridSize; ix++) {
      const x = (ix / (gridSize - 1)) * 2 - 1;
      const idx = iz * gridSize + ix;

      const nMacro = noiseA.fbm(x * 2.1 + 1.7, z * 2.1 - 2.3, 4);
      const nDetail = noiseB.fbm(x * 5.0 - 1.9, z * 5.0 + 3.4, 4);
      const nRidge = noiseA.ridged(x * 2.8 + 0.9, z * 2.8 - 1.2, 4);
      const nFineRidge = noiseB.ridged(x * 5.5 - 2.6, z * 5.5 + 1.8, 3);

      const cr = fields.craton[idx];
      const crBroad = fields.cratonBroad[idx];
      const tr = fields.trench[idx];
      const hs = fields.hotspot[idx];
      const hsBroad = fields.hotspotBroad[idx];
      const rf = fields.rift[idx];
      const rfBroad = fields.riftBroad[idx];

      const sRun = fields.slabRun[idx];
      const sStr = fields.slabStrength[idx];
      const sDirX = fields.subDirX[idx];
      const sDirZ = fields.subDirZ[idx];

      // 1. Continental vs Oceanic Crust foundation
      const cratonMask = smoothstep(0.14, 0.68, cr);
      const shelfMask = smoothstep(0.05, 0.42, crBroad) * (1 - cratonMask);

      // 2. Subduction Trench, Accretionary Wedge & Volcanic Cordillera Arc
      const trenchDepth = tr * (3.1 + 2.1 * convergePhase);
      const arcBand =
        sStr > 0.08
          ? sStr * Math.exp(-(((sRun - 0.3) * (sRun - 0.3)) / (2 * 0.14 * 0.14)))
          : 0;
      const wedgeBand =
        sStr > 0.08
          ? sStr * Math.exp(-(((sRun - 0.12) * (sRun - 0.12)) / (2 * 0.08 * 0.08)))
          : 0;
      const arcCones =
        arcBand * Math.pow(0.5 + 0.5 * Math.sin((x * sDirZ - z * sDirX) * 14.0 + nMacro * 3.0), 2.5);

      // 3. Intraplate Craton Uplift & Convergent Folding near trenches or interior ridges
      const interiorCore = smoothstep(0.45, 0.95, cr);
      const orogenicCordillera =
        orogenyPhase *
        (4.8 * arcBand * (0.65 + 0.55 * nRidge) +
          2.6 * arcCones +
          1.75 * wedgeBand +
          1.45 * interiorCore * cratonMask * (0.55 + 0.6 * nRidge));

      // 4. Divergent Rift Graben & Uplifted Shoulders
      const riftShoulder = Math.max(0, rfBroad - rf * 0.65) * 1.85;
      const riftDrop = -3.4 * riftPhase * rf;
      const riftUplift = 2.45 * riftPhase * riftShoulder * (0.72 + 0.45 * nRidge);

      // 5. Mantle Hotspot Thermal Swell & Volcanic Shield/Stratovolcano Edifice
      const hotspotDome = 2.25 * plumePhase * hsBroad + 3.65 * orogenyPhase * hs * (0.72 + 0.48 * nFineRidge);

      // Combine surface elevation
      const oceanBase = -3.1 + nMacro * 0.58 + nDetail * 0.22;
      const cratonBase = 0.72 + 0.95 * cr + nMacro * 0.5 + nDetail * 0.24;
      let elev =
        lerp(oceanBase, cratonBase, cratonMask) +
        0.75 * shelfMask +
        orogenicCordillera -
        trenchDepth +
        riftUplift +
        riftDrop +
        hotspotDome;
      elev = clamp(elev, MIN_ELEVATION_KM, MAX_ELEVATION_KM);

      // Crustal type & Tectonic Plate assignment
      const crustType = clamp(
        cratonMask * (1 - 0.58 * riftPhase * rf) + 0.12 * arcBand * orogenyPhase,
        0.04,
        0.96
      );
      let plate = 0;
      if (cratonMask > 0.45) {
        plate = x * preset.windX + z * preset.windZ > 0 ? 1 : 2;
      }
      // Plate velocities: oceanic slab converges toward trench; rift diverges outward
      let vx = (cratonMask > 0.45 ? -1.4 : 4.2) * convergePhase * (sStr > 0.08 ? sDirX : preset.windX * 0.6);
      let vz = (cratonMask > 0.45 ? -1.4 : 4.2) * convergePhase * (sStr > 0.08 ? sDirZ : preset.windZ * 0.6);
      if (rfBroad > 0.12) {
        const rGx =
          sampleBilinear(fields.riftBroad, gridSize, clamp(x + 0.08, -1, 1), z) -
          sampleBilinear(fields.riftBroad, gridSize, clamp(x - 0.08, -1, 1), z);
        const rGz =
          sampleBilinear(fields.riftBroad, gridSize, x, clamp(z + 0.08, -1, 1)) -
          sampleBilinear(fields.riftBroad, gridSize, x, clamp(z - 0.08, -1, 1));
        const rLen = Math.hypot(rGx, rGz) || 1;
        vx -= (rGx / rLen) * 3.8 * riftPhase * rfBroad;
        vz -= (rGz / rLen) * 3.8 * riftPhase * rfBroad;
      }

      // Tectonic strain & faulting (positive = convergent thrust, negative = extensional rift)
      const compStrain = convergePhase * (1.15 * wedgeBand + 0.95 * arcBand + 0.65 * tr);
      const extStrain = -riftPhase * (1.35 * rf + 0.55 * riftShoulder);
      const strain = compStrain + extStrain;
      const faultSlip =
        convergePhase * (0.65 * wedgeBand + 0.45 * arcBand) * (0.8 + 0.3 * nMacro) -
        riftPhase * (0.85 * rf + 0.4 * riftShoulder);

      // Sedimentary folding across convergent margins & cratons
      const foldAmp = clamp(orogenyPhase * (0.9 * arcBand + 0.75 * wedgeBand + 0.4 * cratonMask), 0, 1.35);
      const foldPhase = ((sStr > 0.08 ? sRun * 18.5 : (x * 10 + z * 11)) + nMacro * 3.8) * (0.45 + 0.55 * orogenyPhase);

      // Plunging Cold Oceanic Basalt Slab descending along painted trench direction!
      let slabTop = BASE_DEPTH_KM - 2.0;
      let slabThick = 0;
      if (sStr > 0.12 && sRun > -0.14 && sRun < 0.88) {
        const dipRun = Math.max(0, sRun + 0.04);
        const dipFactor = lerp(0.58, 1.0, convergePhase);
        slabTop = -3.4 - dipRun * 10.8 * dipFactor + nMacro * 0.25;
        const entry = smoothstep(-0.14, 0.0, sRun);
        const exit = smoothstep(0.88, 0.72, sRun);
        slabThick = lerp(1.75, 1.15, clamp(dipRun, 0, 1)) * entry * exit * clamp(sStr * 1.15, 0, 1);
      }

      // Incandescent Magma Diapirs from 3 sources: subduction arc dewatering, mantle hotspots, and axial rifts!
      let magmaH = BASE_DEPTH_KM - 2.0;
      let magmaT = 0;
      let volc = 0;

      const arcPlume = orogenyPhase * (0.78 * arcBand + 0.62 * arcCones);
      const hsPlume = (0.45 + 0.7 * plumePhase) * (0.85 * hs + 0.55 * hsBroad);
      const riftPlume = riftPhase * (0.78 * rf + 0.35 * rfBroad);
      const totalPlume = Math.max(arcPlume, hsPlume, riftPlume);

      if (totalPlume > 0.16) {
        const rise = clamp(totalPlume * (0.78 + 0.35 * nFineRidge), 0, 1.3);
        magmaH = lerp(-12.4, Math.min(elev - 0.18, -0.4 + 3.0 * rise), clamp(rise * 0.9, 0, 1));
        magmaT = clamp(rise, 0, 1);
        volc = clamp(
          Math.max(
            arcCones * orogenyPhase * 1.45 - 0.15,
            hs * (0.55 + 0.7 * orogenyPhase) - 0.14,
            rf * riftPhase * 0.82 - 0.25
          ),
          0,
          1
        );
      }

      // 6 upper stratigraphic layer thicknesses (mantle absorbs remainder in finalizeGeologicalState)
      const foldWave = Math.sin(foldPhase) * 0.38 * foldAmp;
      const riftThin = clamp(1 - 0.72 * riftPhase * rf - 0.22 * riftPhase * riftShoulder, 0.2, 1.0);
      const ridgeExpose = smoothstep(3.6, 6.8, elev);

      const basaltT =
        lerp(3.15, 1.05, cratonMask) + 1.55 * riftPhase * rf + 0.85 * hs * plumePhase + 0.45 * arcCones;
      const graniteT = Math.max(
        0.1,
        (lerp(0.15, 5.45, cratonMask) + 2.85 * arcBand * orogenyPhase + 1.1 * interiorCore * orogenyPhase) *
          riftThin
      );
      const sandstoneT = Math.max(
        0.1,
        (1.45 * cratonMask + 0.45 * arcBand + 0.3 * shelfMask + foldWave * 0.55) * (0.35 + 0.65 * riftThin)
      );
      // Rich marine fossil limestone along passive shelves & uplifted orogenic arcs!
      const limestoneT = Math.max(
        0.12,
        (0.45 + 1.25 * cratonMask + 1.15 * arcBand * orogenyPhase + 0.9 * shelfMask - foldWave * 0.4) *
          (0.35 + 0.65 * riftThin)
      );
      const shaleT = Math.max(
        0.0,
        (0.95 * cratonMask + 0.45 * shelfMask - 0.82 * ridgeExpose) * riftThin
      );
      const alluviumT = Math.max(
        0.05,
        0.18 + 1.55 * riftPhase * rf + 0.65 * shelfMask + 0.45 * tr + 0.35 * (1 - ridgeExpose) * cratonMask
      );

      buf.elevation[idx] = elev;
      buf.crustType[idx] = crustType;
      buf.plateId[idx] = plate;
      buf.velX[idx] = vx;
      buf.velZ[idx] = vz;
      buf.strain[idx] = strain;
      buf.faultSlip[idx] = faultSlip;
      buf.foldAmp[idx] = foldAmp;
      buf.foldPhase[idx] = foldPhase;
      buf.magmaHeight[idx] = magmaH;
      buf.magmaTemp[idx] = magmaT;
      buf.slabTop[idx] = slabTop;
      buf.slabThickness[idx] = slabThick;
      buf.volcanism[idx] = volc;

      buf.layerThickness[1][idx] = basaltT;
      buf.layerThickness[2][idx] = graniteT;
      buf.layerThickness[3][idx] = sandstoneT;
      buf.layerThickness[4][idx] = limestoneT;
      buf.layerThickness[5][idx] = shaleT;
      buf.layerThickness[6][idx] = alluviumT;
    }
  }

  return finalizeGeologicalState(preset, sketch.seed, gridSize, clampedAge, buf);
}

/**
 * Compiles a complete 500 Ma -> 0 Ma GeologicalTimeline from a custom painted TectonicSketch.
 */
export function compileSketchTimeline(
  sketch: TectonicSketch,
  gridSize = DEFAULT_GRID_SIZE,
  stepMa = DEFAULT_STEP_MA
): GeologicalTimeline {
  const preset = buildSketchPresetConfig(sketch);
  const cachedFields = precomputeSketchFields(sketch, gridSize);
  const snapshots: GeologicalState[] = [];

  for (let age = TIMELINE_START_MA; age >= TIMELINE_END_MA; age -= stepMa) {
    snapshots.push(compileSketchSnapshot(sketch, age, gridSize, cachedFields));
  }
  if (snapshots[snapshots.length - 1].ageMa !== TIMELINE_END_MA) {
    snapshots.push(compileSketchSnapshot(sketch, TIMELINE_END_MA, gridSize, cachedFields));
  }

  return {
    preset,
    seed: sketch.seed,
    gridSize,
    snapshots,
    stepMa,
  };
}

/**
 * Renders the 2D interactive planetary tectonic sketch canvas inside the Sketch Studio modal.
 */
export function renderSketchMapCanvas(
  canvas: HTMLCanvasElement,
  sketch: TectonicSketch,
  hoverCoord: { x: number; z: number; radiusNorm: number; brush: SketchBrushType } | null = null
): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = Math.max(200, canvas.clientWidth || 340);
  const cssH = Math.max(200, canvas.clientHeight || 340);
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  // Render field pixel buffer cleanly via ImageData on an offscreen resolution canvas
  const R = sketch.resolution;
  const off = document.createElement('canvas');
  off.width = R;
  off.height = R;
  const octx = off.getContext('2d');
  if (octx) {
    const img = octx.createImageData(R, R);
    const d = img.data;
    for (let i = 0; i < R * R; i++) {
      const cr = sketch.craton[i];
      const tr = sketch.trench[i];
      const hs = sketch.hotspot[i];
      const rf = sketch.rift[i];

      // Abyssal ocean base
      let r = 10;
      let g = 28;
      let b = 52;

      // Continental granite craton (warm terracotta-sandstone-emerald relief)
      if (cr > 0.04) {
        const shelf = smoothstep(0.04, 0.25, cr);
        const land = smoothstep(0.22, 0.78, cr);
        r = lerp(r, 27, shelf);
        g = lerp(g, 92, shelf);
        b = lerp(b, 114, shelf);
        r = lerp(r, 198, land);
        g = lerp(g, 146, land);
        b = lerp(b, 94, land);
        if (cr > 0.72) {
          const peak = smoothstep(0.72, 1.0, cr);
          r = lerp(r, 238, peak);
          g = lerp(g, 224, peak);
          b = lerp(b, 198, peak);
        }
      }

      // Oceanic trench (luminous deep cyan-blue abyssal furrow)
      if (tr > 0.06) {
        const t = smoothstep(0.06, 0.85, tr);
        r = lerp(r, 14, t);
        g = lerp(g, 165, t);
        b = lerp(b, 233, t);
      }

      // Divergent rift zone (vibrant violet-magenta graben)
      if (rf > 0.06) {
        const t = smoothstep(0.06, 0.85, rf);
        r = lerp(r, 192, t);
        g = lerp(g, 96, t);
        b = lerp(b, 252, t);
      }

      // Mantle hotspot plume (incandescent magma orange-gold core)
      if (hs > 0.06) {
        const t = smoothstep(0.06, 0.88, hs);
        r = lerp(r, 255, t);
        g = lerp(g, lerp(98, 224, smoothstep(0.45, 0.95, hs)), t);
        b = lerp(b, 28, t);
      }

      d[i * 4] = Math.round(clamp(r, 0, 255));
      d[i * 4 + 1] = Math.round(clamp(g, 0, 255));
      d[i * 4 + 2] = Math.round(clamp(b, 0, 255));
      d[i * 4 + 3] = 255;
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, 0, 0, cssW, cssH);
  }

  // Subtle lat/lon cartographic graticule
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const x = (cssW * i) / 4;
    const y = (cssH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssH);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(cssW, y);
    ctx.stroke();
  }

  // Prevailing wind streamlines & directional arrowheads
  const wLen = Math.hypot(sketch.windX, sketch.windZ) || 1;
  const wx = sketch.windX / wLen;
  const wz = sketch.windZ / wLen;
  const px = -wz;
  const pz = wx;

  ctx.save();
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.62)';
  ctx.fillStyle = 'rgba(251, 191, 36, 0.82)';
  ctx.lineWidth = 1.4;
  for (let lane = -1; lane <= 1; lane++) {
    const cx = cssW * 0.5 + px * lane * (cssW * 0.24);
    const cy = cssH * 0.5 + pz * lane * (cssH * 0.24);
    const halfSpan = cssW * 0.22;
    const x0 = cx - wx * halfSpan;
    const y0 = cy - wz * halfSpan;
    const x1 = cx + wx * halfSpan;
    const y1 = cy + wz * halfSpan;

    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead
    const headLen = 7;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - wx * headLen - wz * 4, y1 - wz * headLen + wx * 4);
    ctx.lineTo(x1 - wx * headLen + wz * 4, y1 - wz * headLen - wx * 4);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Compass N / E / S / W edge ticks
  ctx.font = '600 9px Inter, system-ui, sans-serif';
  ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
  ctx.textAlign = 'center';
  ctx.fillText('N', cssW * 0.5, 11);
  ctx.fillText('S', cssW * 0.5, cssH - 4);
  ctx.textAlign = 'left';
  ctx.fillText('W', 5, cssH * 0.5 + 3);
  ctx.textAlign = 'right';
  ctx.fillText('E', cssW - 5, cssH * 0.5 + 3);

  // Brush cursor preview ring
  if (hoverCoord) {
    const hx = (hoverCoord.x + 1) * 0.5 * cssW;
    const hy = (hoverCoord.z + 1) * 0.5 * cssH;
    const brushMeta = SKETCH_BRUSHES.find((b) => b.id === hoverCoord.brush) ?? SKETCH_BRUSHES[0];
    ctx.strokeStyle = brushMeta.color;
    ctx.lineWidth = 1.6;
    if (hoverCoord.brush === 'wind') {
      ctx.beginPath();
      ctx.arc(hx, hy, 8, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const rPx = hoverCoord.radiusNorm * cssW * 0.5;
      ctx.beginPath();
      ctx.arc(hx, hy, rPx, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  ctx.restore();
}
