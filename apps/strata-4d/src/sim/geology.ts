import { clamp, lerp, mulberry32, SeededNoise2D, smoothstep } from './noise';
import { PRESETS } from './presets';
import {
  BASE_DEPTH_KM,
  BIOME_META,
  EUSTATIC_MAX_M,
  EUSTATIC_MIN_M,
  GEOLOGICAL_EPOCHS,
  MAX_ELEVATION_KM,
  MIN_ELEVATION_KM,
  SEA_LEVEL_KM,
  SPHERICAL_MIN_RADIUS,
  STACKED_LAYER_COUNT,
  STRATA_META,
  type AtmosphericRegime,
  type AtmosphericRibbon,
  type AtmosphericRibbonPoint,
  type BoreholeCore,
  type BoreholeInterval,
  type CrossSectionProfile,
  type CrossSectionSample,
  type DualFenceProfiles,
  type FossilSite,
  type FossilTaxon,
  type GeologicalEpoch,
  type GeologicalState,
  type GeologicalStats,
  type GeologicalTimeline,
  type HydraulicDropletTrace,
  type HydraulicErosionState,
  type HydraulicStepResult,
  type PresetConfig,
  type PresetId,
  type ProbeReading,
  type SeaLevelMetrics,
  type SeismicHypocenter,
  type SeismicZoneType,
  type SliceConfig,
  type Vec3Coords,
} from './types';

export const DEFAULT_GRID_SIZE = 96;
export const TIMELINE_START_MA = 500;
export const TIMELINE_END_MA = 0;
export const DEFAULT_STEP_MA = 20;

export function getEpochForAge(ageMa: number): GeologicalEpoch {
  const clamped = clamp(ageMa, TIMELINE_END_MA, TIMELINE_START_MA);
  for (const epoch of GEOLOGICAL_EPOCHS) {
    if (clamped <= epoch.startMa && clamped >= epoch.endMa) {
      return epoch;
    }
  }
  return GEOLOGICAL_EPOCHS[GEOLOGICAL_EPOCHS.length - 1];
}

export interface RawFieldBuffers {
  elevation: Float32Array;
  crustType: Float32Array;
  plateId: Uint8Array;
  velX: Float32Array;
  velZ: Float32Array;
  strain: Float32Array;
  faultSlip: Float32Array;
  foldAmp: Float32Array;
  foldPhase: Float32Array;
  magmaHeight: Float32Array;
  magmaTemp: Float32Array;
  slabTop: Float32Array;
  slabThickness: Float32Array;
  volcanism: Float32Array;
  riverFlow: Float32Array;
  precipitation: Float32Array;
  temperature: Float32Array;
  biome: Uint8Array;
  layerThickness: Float32Array[];
}

export function allocateBuffers(cellCount: number): RawFieldBuffers {
  const layerThickness: Float32Array[] = [];
  for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
    layerThickness.push(new Float32Array(cellCount));
  }
  return {
    elevation: new Float32Array(cellCount),
    crustType: new Float32Array(cellCount),
    plateId: new Uint8Array(cellCount),
    velX: new Float32Array(cellCount),
    velZ: new Float32Array(cellCount),
    strain: new Float32Array(cellCount),
    faultSlip: new Float32Array(cellCount),
    foldAmp: new Float32Array(cellCount),
    foldPhase: new Float32Array(cellCount),
    magmaHeight: new Float32Array(cellCount),
    magmaTemp: new Float32Array(cellCount),
    slabTop: new Float32Array(cellCount),
    slabThickness: new Float32Array(cellCount),
    volcanism: new Float32Array(cellCount),
    riverFlow: new Float32Array(cellCount),
    precipitation: new Float32Array(cellCount),
    temperature: new Float32Array(cellCount),
    biome: new Uint8Array(cellCount),
    layerThickness,
  };
}

/**
 * Enforces exact stratigraphic column invariants at cell i:
 * - elevation bounded in [MIN_ELEVATION_KM, MAX_ELEVATION_KM]
 * - every layer thickness >= 0
 * - sum(layerThickness[0..6]) === elevation - BASE_DEPTH_KM
 */
export function normalizeStratigraphicColumn(
  layerThickness: Float32Array[],
  idx: number,
  elevation: number,
  desiredMantleFloor = 1.2
): void {
  const totalHeight = Math.max(2.0, elevation - BASE_DEPTH_KM);

  // Clamp upper 6 layers (basalt..alluvium) to non-negative
  let upperSum = 0;
  for (let k = 1; k < STACKED_LAYER_COUNT; k++) {
    const t = Math.max(0, layerThickness[k][idx]);
    layerThickness[k][idx] = t;
    upperSum += t;
  }

  const maxUpper = Math.max(0.4, totalHeight - desiredMantleFloor);
  if (upperSum > maxUpper && upperSum > 1e-6) {
    const scale = maxUpper / upperSum;
    upperSum = 0;
    for (let k = 1; k < STACKED_LAYER_COUNT; k++) {
      const scaled = layerThickness[k][idx] * scale;
      layerThickness[k][idx] = scaled;
      upperSum += scaled;
    }
  }

  // Mantle absorbs the remainder so the stack matches elevation - BASE_DEPTH_KM exactly
  layerThickness[0][idx] = Math.max(0, totalHeight - upperSum);
}

/**
 * Evaluates tectonic fields, crustal architecture, magma plumes, subducting slabs,
 * and raw stratigraphic thicknesses for a given preset, seed, and deep-time progress p in [0, 1]
 * (p = 0 at 500 Ma, p = 1 at 0 Ma).
 */
function evaluateTectonics(
  preset: PresetConfig,
  noiseA: SeededNoise2D,
  noiseB: SeededNoise2D,
  gridSize: number,
  ageMa: number,
  buf: RawFieldBuffers
): void {
  const p = clamp((TIMELINE_START_MA - ageMa) / (TIMELINE_START_MA - TIMELINE_END_MA), 0, 1);

  for (let iz = 0; iz < gridSize; iz++) {
    const z = (iz / (gridSize - 1)) * 2 - 1; // -1 (North) .. +1 (South)
    for (let ix = 0; ix < gridSize; ix++) {
      const x = (ix / (gridSize - 1)) * 2 - 1; // -1 (West) .. +1 (East)
      const idx = iz * gridSize + ix;

      // Multi-scale deterministic terrain & geological fabric noise
      const nMacro = noiseA.fbm(x * 1.9 + 3.1, z * 1.9 - 1.7, 4);
      const nDetail = noiseB.fbm(x * 5.2 - 2.4, z * 5.2 + 4.3, 4);
      const nRidge = noiseA.ridged(x * 2.6 + 1.4, z * 2.6 - 0.9, 4);
      const nFineRidge = noiseB.ridged(x * 5.4 - 3.7, z * 5.4 + 2.1, 3);

      let elev = 0;
      let crust = 0.5;
      let plate = 0;
      let vx = 0;
      let vz = 0;
      let strain = 0;
      let faultSlip = 0;
      let foldAmp = 0;
      let foldPhase = 0;
      let magmaH = BASE_DEPTH_KM - 2.0;
      let magmaT = 0;
      let slabTop = BASE_DEPTH_KM - 2.0;
      let slabThick = 0;
      let volc = 0;

      // Base layer thicknesses before preset tectonics
      let basaltT = 1.6;
      let graniteT = 4.2;
      let sandstoneT = 1.4;
      let limestoneT = 1.1;
      let shaleT = 0.85;
      let alluviumT = 0.25;

      if (preset.id === 'himalayan-collision') {
        // Arcuate suture running E-W, migrating slowly northward as Indian craton rams Eurasia
        const arcBow = -0.18 * (1 - x * x * 0.95) + 0.08 * Math.sin(x * 3.1 + nMacro * 1.4);
        const sutureZ = lerp(0.18, -0.05, smoothstep(0.05, 0.95, p)) + arcBow;
        const distFromSuture = z - sutureZ; // > 0 = Southern Indian plate, < 0 = Northern Eurasian plate

        // Tethys Ocean width shrinks from 0.52 at 500 Ma to 0 by ~260 Ma (p ≈ 0.48)
        const tethysHalfWidth = Math.max(0, lerp(0.32, 0.0, smoothstep(0.0, 0.48, p)));
        const collisionPhase = smoothstep(0.32, 1.0, p);
        const erosionMaturity = smoothstep(0.58, 1.0, p);

        if (distFromSuture > tethysHalfWidth) {
          // Southern colliding Indian craton moving rapidly North (-Z)
          plate = 1;
          vx = 0.8;
          vz = -lerp(6.8, 4.2, collisionPhase);
          crust = 0.95;
        } else if (distFromSuture < -tethysHalfWidth) {
          // Northern Eurasian plate resisting slowly
          plate = 0;
          vx = -0.5;
          vz = 1.1;
          crust = 0.95;
        } else {
          // Closing Tethys oceanic basin
          plate = 2;
          vx = 0.2;
          vz = -3.8;
          crust = 0.1;
        }

        // Orogenic mountain belt centered slightly north of suture
        const rangeCenter = -0.04;
        const dRange = distFromSuture - rangeCenter;
        const rangeEnv = Math.exp(-((dRange * dRange) / (2 * 0.23 * 0.23)));
        const peakCore = Math.exp(-((dRange * dRange) / (2 * 0.13 * 0.13)));
        const plateauEnv = smoothstep(0.1, -0.22, distFromSuture) * smoothstep(-1.15, -0.55, distFromSuture);
        const forelandEnv =
          Math.exp(-(((distFromSuture - 0.36) * (distFromSuture - 0.36)) / (2 * 0.17 * 0.17)));
        const southernCoast = smoothstep(0.56, 0.92, distFromSuture);

        // Early Tethys ocean depth vs later massive Himalayan collision uplift
        const oceanMask =
          tethysHalfWidth > 0.01 ? 1 - smoothstep(tethysHalfWidth * 0.6, tethysHalfWidth * 1.25, Math.abs(distFromSuture)) : 0;
        const tethysElev = -3.6 + nMacro * 0.7;

        const alpineRelief =
          collisionPhase *
          (5.45 * rangeEnv * (0.68 + 0.56 * nRidge) +
            1.75 * peakCore * nFineRidge +
            2.45 * plateauEnv * (0.82 + 0.3 * nMacro));
        const forelandSag = -1.25 * collisionPhase * forelandEnv;
        const baseLand = 0.65 + nMacro * 0.55 + nDetail * 0.28;
        const southSea = -2.9 * southernCoast;

        elev = lerp(baseLand + alpineRelief + forelandSag + southSea, tethysElev, oceanMask);
        // Subtle late-epoch glacial summit carving
        elev -= erosionMaturity * 0.35 * peakCore * (1 - nFineRidge);

        // Strain & thrust faulting
        strain = collisionPhase * (1.25 * rangeEnv + 0.35 * plateauEnv) + (1 - collisionPhase) * 0.4 * oceanMask;
        // Stepped thrust faults (Main Central Thrust, Main Boundary Thrust)
        const mct = smoothstep(-0.02, 0.03, dRange) * 0.65;
        const mbt = smoothstep(0.14, 0.19, dRange) * 0.5;
        const hft = smoothstep(0.27, 0.31, dRange) * 0.35;
        faultSlip = collisionPhase * (mct + mbt + hft) * (0.75 + 0.35 * nMacro);

        // Harmonic folding across the collision belt
        foldAmp = collisionPhase * (0.95 * rangeEnv + 0.45 * plateauEnv);
        foldPhase = (distFromSuture * 18.0 + nMacro * 3.8) * (0.4 + 0.6 * collisionPhase);

        // Descending Tethys subducting slab diving northward beneath the Himalayas (continuous across suture hinge)
        if (distFromSuture < 0.2 && distFromSuture > -0.82) {
          const slabDist = Math.max(0, 0.08 - distFromSuture); // 0 at suture -> 0.90 north
          slabTop = -3.2 - slabDist * 11.4 + nMacro * 0.35;
          const entryRamp = smoothstep(0.2, 0.04, distFromSuture);
          const tailRamp = smoothstep(-0.82, -0.68, distFromSuture);
          slabThick = lerp(1.55, 1.05, clamp(slabDist, 0, 1)) * entryRamp * tailRamp;
        }

        // Deep crustal anatectic magma pockets beneath suture & Tibetan plateau
        const magmaZone =
          Math.exp(-(((distFromSuture + 0.16) * (distFromSuture + 0.16)) / (2 * 0.13 * 0.13))) *
          (0.4 + 0.6 * smoothstep(0.15, 0.85, nRidge));
        if (magmaZone > 0.25) {
          const rise = (0.35 + 0.65 * collisionPhase) * magmaZone;
          magmaH = lerp(-12.5, -2.2 + 2.8 * rise, rise);
          magmaT = clamp(rise * 1.15, 0, 1);
          volc = collisionPhase < 0.55 ? clamp((rise - 0.55) * 1.6, 0, 0.8) : clamp((rise - 0.78) * 1.1, 0, 0.45);
        }

        // Stratigraphic thicknesses: dramatic crustal doubling + uplifted marine limestone!
        const foldWave = Math.sin(foldPhase) * 0.42 * foldAmp;
        basaltT = lerp(1.2, 3.1, oceanMask) + 0.5 * southernCoast;
        graniteT = lerp(5.2 + 4.4 * collisionPhase * rangeEnv + 2.2 * collisionPhase * plateauEnv, 0.2, oceanMask);
        graniteT = Math.max(0.2, graniteT * (1 - 0.82 * southernCoast));
        sandstoneT = Math.max(0.15, (1.55 + 0.55 * rangeEnv + foldWave * 0.6) * (1 - 0.7 * oceanMask));
        // Thick Tethys marine limestone uplifted high into the Himalayan peaks!
        limestoneT = Math.max(0.18, 1.45 + 1.05 * rangeEnv * collisionPhase + 0.7 * oceanMask - foldWave * 0.45);
        // Upper shale stripped off sharpest high summits (exposing limestone/granite anticlines)
        const ridgeExposure = smoothstep(3.8, 7.2, elev);
        shaleT = Math.max(0.0, (1.05 + 0.35 * plateauEnv - 0.9 * ridgeExposure) * (1 - 0.5 * oceanMask));
        alluviumT = Math.max(0.05, 0.22 + 1.65 * forelandEnv * collisionPhase + 0.4 * (1 - ridgeExposure) * erosionMaturity);
      } else if (preset.id === 'pacific-subduction') {
        // North-South subduction trench curving slightly eastward
        const trenchCurve = -0.22 + 0.1 * Math.sin(z * 2.5 + 0.4) + 0.06 * nMacro;
        const dx = x - trenchCurve; // < 0 = Oceanic Pacific plate, > 0 = Continental Margin

        const subductPhase = smoothstep(0.05, 0.95, p);
        const arcMaturity = smoothstep(0.25, 1.0, p);

        if (dx < 0) {
          plate = 0; // Dense Oceanic plate moving East (+X)
          vx = lerp(5.5, 7.6, subductPhase);
          vz = 1.2;
          crust = 0.06;
        } else {
          plate = 1; // Overriding Continental plate resisting West (-X)
          vx = -1.6;
          vz = -0.4;
          crust = 0.92;
        }

        // Deep abyssal trench right at dx ≈ -0.02
        const trenchEnv = Math.exp(-(((dx + 0.02) * (dx + 0.02)) / (2 * 0.085 * 0.085)));
        // Accretionary wedge immediately east of trench
        const wedgeEnv = Math.exp(-(((dx - 0.12) * (dx - 0.12)) / (2 * 0.08 * 0.08)));
        // Volcanic cordillera arc ~0.34 east of trench (right above 110 km slab dewatering zone!)
        const arcEnv = Math.exp(-(((dx - 0.36) * (dx - 0.36)) / (2 * 0.16 * 0.16)));
        const backArcEnv = smoothstep(0.45, 0.95, dx);

        // Discrete stratovolcano cones strung along the arc!
        const coneChain =
          Math.pow(0.5 + 0.5 * Math.sin(z * 11.5 + nMacro * 3.2), 3.0) *
          Math.exp(-(((dx - 0.35) * (dx - 0.35)) / (2 * 0.095 * 0.095)));

        const oceanFloor = -3.4 - 2.9 * trenchEnv * (0.5 + 0.5 * subductPhase) + nMacro * 0.55;
        const contLand =
          0.55 +
          1.2 * wedgeEnv * subductPhase +
          arcMaturity * (4.6 * arcEnv * (0.65 + 0.55 * nRidge) + 2.8 * coneChain) +
          0.35 * backArcEnv +
          nMacro * 0.5 +
          nDetail * 0.25;

        const coastBlend = smoothstep(-0.06, 0.14, dx);
        elev = lerp(oceanFloor, contLand, coastBlend);

        // Strain & accretionary thrust faults
        strain = subductPhase * (1.15 * wedgeEnv + 0.85 * arcEnv + 0.55 * trenchEnv);
        faultSlip =
          subductPhase *
          (smoothstep(0.04, 0.09, dx) * 0.6 + smoothstep(0.18, 0.23, dx) * 0.45) *
          (0.8 + 0.3 * nMacro);
        foldAmp = subductPhase * (0.85 * wedgeEnv + 0.7 * arcEnv);
        foldPhase = dx * 19.0 + nMacro * 4.2;

        // Textbook plunging cold oceanic basalt slab descending smoothly eastward into the hot mantle!
        const dipFactor = lerp(0.58, 1.0, subductPhase);
        const slabRun = Math.max(0, dx + 0.06);
        slabTop = -3.8 - slabRun * 10.6 * dipFactor + nMacro * 0.25;
        const slabEntry = smoothstep(-0.18, -0.02, dx);
        const slabExit = smoothstep(0.98, 0.82, dx);
        slabThick = lerp(1.85, 1.25, clamp(slabRun, 0, 1)) * slabEntry * slabExit;

        // Incandescent magma plumes rising vertically from the dewatering slab into the volcanic arc!
        const arcPlume =
          arcMaturity *
          (0.75 * Math.exp(-(((dx - 0.35) * (dx - 0.35)) / (2 * 0.11 * 0.11))) + 0.65 * coneChain);
        if (arcPlume > 0.18) {
          const plumeRise = clamp(arcPlume * (0.72 + 0.45 * nFineRidge), 0, 1.25);
          magmaH = lerp(-12.2, elev - 0.25, clamp(plumeRise * 0.92, 0, 1));
          magmaT = clamp(plumeRise, 0, 1);
          volc = clamp((coneChain * arcMaturity * 1.45) - 0.18, 0, 1);
        }

        const foldWave = Math.sin(foldPhase) * 0.38 * foldAmp;
        basaltT = lerp(3.15, 0.95, coastBlend) + 0.55 * coneChain * arcMaturity;
        graniteT = lerp(0.1, 5.4 + 2.6 * arcEnv * arcMaturity, coastBlend);
        sandstoneT = Math.max(0.1, (1.45 + 0.45 * backArcEnv + foldWave * 0.55) * coastBlend + 0.25 * wedgeEnv);
        limestoneT = Math.max(0.1, 0.45 + 1.15 * coastBlend + 0.55 * wedgeEnv - foldWave * 0.35);
        shaleT = Math.max(0.0, (0.95 + 0.45 * backArcEnv - 0.75 * smoothstep(3.2, 6.2, elev)) * coastBlend);
        alluviumT = Math.max(0.05, 0.15 + 0.95 * backArcEnv * subductPhase + 0.45 * trenchEnv);
      } else if (preset.id === 'east-african-rift') {
        // North-South continental rift splitting a thick craton above a hot mantle superplume
        const riftCurve = 0.04 * Math.sin(z * 2.8) + 0.08 * nMacro;
        const dx = x - riftCurve;
        const absDx = Math.abs(dx);

        const domePhase = smoothstep(0.05, 0.65, p);
        const riftPhase = smoothstep(0.22, 1.0, p);
        const riftHalfWidth = lerp(0.06, 0.22, riftPhase);

        // Diverging plates pulling East & West
        if (dx < 0) {
          plate = 0;
          vx = -lerp(1.2, 4.4, riftPhase);
          vz = 0.3;
        } else {
          plate = 1;
          vx = lerp(1.2, 4.4, riftPhase);
          vz = -0.3;
        }
        crust = lerp(0.95, 0.35, riftPhase * (1 - smoothstep(0.0, riftHalfWidth * 1.15, absDx)));

        // Broad thermal superplume dome + deep stepped graben trough + uplifted shoulders
        const plumeDome = Math.exp(-((absDx * absDx) / (2 * 0.52 * 0.52)));
        const shoulderEnv =
          Math.exp(-(((absDx - (riftHalfWidth + 0.14)) * (absDx - (riftHalfWidth + 0.14))) / (2 * 0.14 * 0.14)));
        const innerGraben = 1 - smoothstep(riftHalfWidth * 0.55, riftHalfWidth * 1.05, absDx);
        const outerStep = 1 - smoothstep(riftHalfWidth * 1.05, riftHalfWidth * 1.42, absDx);

        // Axial fissure volcanoes inside the rift valley
        const fissurePulse =
          Math.pow(0.5 + 0.5 * Math.sin(z * 9.5 + nDetail * 3.5), 2.5) * innerGraben * riftPhase;

        const baseCraton = 0.95 + nMacro * 0.45 + nDetail * 0.22;
        const domeUplift = 2.1 * domePhase * plumeDome;
        const shoulderUplift = 2.55 * riftPhase * shoulderEnv * (0.7 + 0.5 * nRidge);
        const grabenDrop = -3.85 * riftPhase * (0.68 * innerGraben + 0.32 * outerStep);
        const axialRidge = 1.25 * fissurePulse;

        elev = baseCraton + domeUplift + shoulderUplift + grabenDrop + axialRidge;

        // Extensional (negative) strain & stepped normal faults
        strain = -riftPhase * (1.35 * innerGraben + 0.65 * shoulderEnv);
        faultSlip = -riftPhase * (0.95 * innerGraben + 0.5 * outerStep);
        foldAmp = 0.28 * riftPhase * shoulderEnv;
        foldPhase = absDx * 14.0 + nMacro * 3.0;

        // Huge buoyant incandescent mantle superplume rising directly beneath the rift!
        const superPlume =
          (0.45 + 0.55 * domePhase) * Math.exp(-((absDx * absDx) / (2 * 0.32 * 0.32))) +
          0.55 * riftPhase * innerGraben;
        if (superPlume > 0.22) {
          const rise = clamp(superPlume * (0.85 + 0.25 * nFineRidge), 0, 1.3);
          magmaH = lerp(-12.5, Math.min(elev - 0.15, -0.3 + 2.1 * riftPhase * innerGraben), clamp(rise * 0.92, 0, 1));
          magmaT = clamp(rise, 0, 1);
          volc = clamp(fissurePulse * 1.35 + (innerGraben * riftPhase * 0.25) - 0.18, 0, 1);
        }

        // Crustal thinning across the rift!
        const thinning = clamp(1 - 0.78 * riftPhase * innerGraben - 0.32 * riftPhase * outerStep, 0.18, 1.0);
        basaltT = 1.1 + 1.85 * riftPhase * innerGraben;
        graniteT = (6.1 + 0.8 * shoulderEnv) * thinning;
        sandstoneT = (1.55 + 0.3 * nMacro) * (0.35 + 0.65 * thinning);
        limestoneT = (1.15 + 0.25 * nDetail) * (0.3 + 0.7 * thinning);
        shaleT = Math.max(0.05, (0.95 - 0.55 * smoothstep(3.0, 5.2, elev)) * thinning);
        // Thick lacustrine & alluvial sediment filling the rift valley floor!
        alluviumT = 0.25 + 1.65 * riftPhase * innerGraben;
      } else {
        // supercontinent-breakup: Pangaea-style craton splits along a Y-shaped tri-radial rift triple junction
        const riftStart = smoothstep(0.2, 1.0, p);
        const driftSpread = lerp(0.0, 0.44, smoothstep(0.28, 1.0, p));

        // Distance to 3 Y-shaped rift arms radiating from (0, 0) at angles 90°, 210°, 330°
        const angles = [Math.PI * 0.5, Math.PI * 1.167, Math.PI * 1.833];
        let minArmDist = 10;
        let armIndex = 0;
        for (let a = 0; a < 3; a++) {
          const ax = Math.cos(angles[a]);
          const az = Math.sin(angles[a]);
          const proj = x * ax + z * az;
          const clampedProj = Math.max(0, proj);
          const px = x - ax * clampedProj;
          const pz = z - az * clampedProj;
          const d = Math.hypot(px, pz) + 0.045 * nMacro;
          if (d < minArmDist) {
            minArmDist = d;
            armIndex = a;
          }
        }

        // Assign 3 diverging continental plates by angular sector around origin
        const theta = Math.atan2(z, x); // [-pi, pi]
        if (theta >= -Math.PI / 6 && theta < Math.PI / 2) {
          plate = 0;
          vx = 3.6 * riftStart;
          vz = 2.1 * riftStart;
        } else if (theta >= Math.PI / 2 || theta < -Math.PI * 5 / 6) {
          plate = 1;
          vx = -3.6 * riftStart;
          vz = 2.1 * riftStart;
        } else {
          plate = 2;
          vx = 0.0;
          vz = -4.2 * riftStart;
        }

        // Opening central ocean basin along the triple-junction arms
        const oceanMask =
          driftSpread > 0.02 ? 1 - smoothstep(driftSpread * 0.55, driftSpread * 1.18, minArmDist) : 0;
        const passiveMargin =
          driftSpread > 0.02
            ? Math.exp(-(((minArmDist - driftSpread * 1.15) * (minArmDist - driftSpread * 1.15)) / (2 * 0.14 * 0.14)))
            : 0;
        const midOceanRidge =
          driftSpread > 0.06 ? Math.exp(-((minArmDist * minArmDist) / (2 * 0.075 * 0.075))) * riftStart : 0;

        // Ancient pre-breakup central mountain belt that splits and erodes over time
        const ancientBelt =
          Math.exp(-(((x * 0.6 + z * 0.8) * (x * 0.6 + z * 0.8)) / (2 * 0.25 * 0.25))) *
          lerp(1.0, 0.38, p) *
          (0.65 + 0.55 * nRidge);

        const contElev =
          1.15 +
          2.6 * ancientBelt +
          1.4 * passiveMargin * (1 - 0.4 * p) * (0.7 + 0.4 * nRidge) +
          nMacro * 0.55 +
          nDetail * 0.25;
        const newOceanElev = -3.3 + 1.85 * midOceanRidge + nDetail * 0.28;

        elev = lerp(contElev, newOceanElev, oceanMask);
        crust = lerp(0.94, 0.08, oceanMask);

        strain = -riftStart * (1.2 * midOceanRidge + 0.5 * passiveMargin) + (1 - riftStart) * 0.45 * ancientBelt;
        faultSlip = -riftStart * 0.65 * passiveMargin * (armIndex % 2 === 0 ? 1 : 0.85);
        foldAmp = 0.6 * ancientBelt * (1 - oceanMask);
        foldPhase = (x * 11 + z * 14) + nMacro * 3.5;

        // Tri-radial mantle plume & axial mid-ocean ridge magma chamber!
        const plumeCore =
          Math.exp(-((x * x + z * z) / (2 * 0.24 * 0.24))) * (0.4 + 0.6 * smoothstep(0.1, 0.7, p));
        const ridgeMagma = midOceanRidge * 0.95 + plumeCore * 0.85;
        if (ridgeMagma > 0.2) {
          const rise = clamp(ridgeMagma * (0.85 + 0.25 * nFineRidge), 0, 1.25);
          magmaH = lerp(-12.5, Math.min(elev - 0.2, -1.6 + 2.2 * rise), clamp(rise * 0.9, 0, 1));
          magmaT = clamp(rise, 0, 1);
          volc = clamp((midOceanRidge * 0.95 + plumeCore * 0.55) * riftStart - 0.32, 0, 1);
        }

        basaltT = lerp(1.0, 3.2, oceanMask) + 0.5 * midOceanRidge;
        graniteT = lerp(5.4 + 1.4 * ancientBelt, 0.12, oceanMask);
        sandstoneT = lerp(1.75 + 0.4 * ancientBelt, 0.12, oceanMask);
        // Thick fossiliferous marine limestone shelves accumulate on drifting passive margins!
        limestoneT = Math.max(0.15, 0.85 + 1.65 * passiveMargin * riftStart + 0.45 * oceanMask);
        shaleT = Math.max(0.05, lerp(0.95, 0.35, oceanMask) + 0.4 * passiveMargin * riftStart);
        alluviumT = Math.max(0.05, 0.25 + 1.05 * passiveMargin * riftStart);
      }

      elev = clamp(elev, MIN_ELEVATION_KM, MAX_ELEVATION_KM);

      buf.elevation[idx] = elev;
      buf.crustType[idx] = clamp(crust, 0, 1);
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
}

/**
 * Atmospheric moisture advection, orographic precipitation, rain-shadow depletion,
 * temperature-altitude-latitude gradient, and biome classification.
 */
function computeClimateAndBiomes(
  preset: PresetConfig,
  gridSize: number,
  buf: RawFieldBuffers
): void {
  const N = gridSize;
  const len = Math.hypot(preset.windX, preset.windZ) || 1;
  const wx = preset.windX / len;
  const wz = preset.windZ / len;
  const absWx = Math.abs(wx);
  const absWz = Math.abs(wz);
  const weightSum = absWx + absWz || 1;
  const alphaX = absWx / weightSum;
  const alphaZ = absWz / weightSum;

  const sx = wx >= 0 ? 1 : -1;
  const sz = wz >= 0 ? 1 : -1;

  const moisture = new Float32Array(N * N);
  const rawPrecip = new Float32Array(N * N);

  const startX = sx > 0 ? 0 : N - 1;
  const endX = sx > 0 ? N : -1;
  const startZ = sz > 0 ? 0 : N - 1;
  const endZ = sz > 0 ? N : -1;

  const maxOceanMoisture = preset.baseMoisture * 1.25;

  // Causal windward -> leeward sweep guarantees exact upwind advection in O(N^2)
  for (let iz = startZ; iz !== endZ; iz += sz) {
    for (let ix = startX; ix !== endX; ix += sx) {
      const idx = iz * N + ix;
      const h = buf.elevation[idx];

      const prevIx = ix - sx;
      const prevIz = iz - sz;

      const hasPrevX = prevIx >= 0 && prevIx < N;
      const hasPrevZ = prevIz >= 0 && prevIz < N;

      const qX = hasPrevX ? moisture[iz * N + prevIx] : maxOceanMoisture;
      const qZ = hasPrevZ ? moisture[prevIz * N + ix] : maxOceanMoisture;
      const hX = hasPrevX ? buf.elevation[iz * N + prevIx] : Math.min(0, h);
      const hZ = hasPrevZ ? buf.elevation[prevIz * N + ix] : Math.min(0, h);

      const qUp = qX * alphaX + qZ * alphaZ;
      const hUp = hX * alphaX + hZ * alphaZ;

      if (h <= SEA_LEVEL_KM) {
        // Ocean evaporation recharges air column toward saturation
        const recharged = qUp + 0.16 * (maxOceanMoisture - qUp);
        moisture[idx] = clamp(recharged, 0.25, maxOceanMoisture * 1.15);
        rawPrecip[idx] = 820 + 380 * moisture[idx];
      } else {
        // Clausius-Clapeyron inspired altitude saturation ceiling
        const satCap = 1.22 * Math.exp(-0.34 * h);
        const slopeAscent = Math.max(0, h - Math.max(0, hUp));
        const slopeDescent = Math.max(0, Math.max(0, hUp) - h);

        // Windward orographic lifting triggers intense condensation & strips column moisture
        const orographicCondense = qUp * Math.min(0.68, slopeAscent * 1.65);
        const supersatCondense = Math.max(0, qUp - satCap) * 0.58;
        // Background convective rain is strongly suppressed on descending leeward slopes
        const leeSuppression = Math.exp(-slopeDescent * 3.8);
        const bgCondense = qUp * 0.032 * leeSuppression;

        const totalCondensed = Math.min(qUp * 0.82, orographicCondense + supersatCondense + bgCondense);
        const qRemaining = Math.max(0.035, qUp - totalCondensed * 0.86);
        moisture[idx] = qRemaining;

        // Scale condensed flux into realistic mm/yr (range ~60..3900 mm/yr)
        const mm =
          70 +
          qUp * 620 * leeSuppression +
          orographicCondense * 5400 +
          supersatCondense * 2600;
        rawPrecip[idx] = clamp(mm, 45, 4100);
      }
    }
  }

  // Gentle 1-pass meteorological smoothing to remove grid aliasing while preserving crisp rain shadows
  for (let iz = 0; iz < N; iz++) {
    const zNorm = (iz / (N - 1)) * 2 - 1;
    for (let ix = 0; ix < N; ix++) {
      const idx = iz * N + ix;
      let sum = rawPrecip[idx] * 4;
      let w = 4;
      if (ix > 0) {
        sum += rawPrecip[idx - 1];
        w++;
      }
      if (ix < N - 1) {
        sum += rawPrecip[idx + 1];
        w++;
      }
      if (iz > 0) {
        sum += rawPrecip[idx - N];
        w++;
      }
      if (iz < N - 1) {
        sum += rawPrecip[idx + N];
        w++;
      }
      const precip = sum / w;
      buf.precipitation[idx] = precip;

      const h = buf.elevation[idx];
      // Surface temperature: latitude gradient + standard environmental lapse rate (-6.5 °C / km) + volcanic heat
      const latOffset = -6.5 * zNorm;
      const altLapse = h > 0 ? -6.6 * h : -1.2 * Math.abs(h);
      const tempC = preset.baseLatitudeTemp + latOffset + altLapse + buf.volcanism[idx] * 9.0;
      buf.temperature[idx] = clamp(tempC, -32, 42);

      // Classify into 8 museum-grade biomes
      let biomeIdx = 3; // temperate-highland
      if (h <= -0.95) {
        biomeIdx = 0; // abyssal-ocean
      } else if (h <= SEA_LEVEL_KM) {
        biomeIdx = 1; // continental-shelf
      } else if (buf.volcanism[idx] > 0.34) {
        biomeIdx = 7; // volcanic-highlands
      } else if (h >= 4.45 || (h >= 3.2 && tempC <= -3.5)) {
        biomeIdx = 5; // snow-peaks
      } else if (h >= 3.15 || tempC <= 2.5) {
        biomeIdx = 4; // alpine-tundra
      } else if (precip < 520) {
        biomeIdx = 6; // rain-shadow-desert
      } else if (precip >= 1220) {
        biomeIdx = 2; // coastal-forest (windward emerald)
      } else {
        biomeIdx = 3; // temperate-highland
      }
      buf.biome[idx] = biomeIdx;
    }
  }
}

/**
 * D8 steepest-descent river drainage routing, valley incision, and alluvial basin fill.
 */
function computeHydrology(gridSize: number, ageMa: number, buf: RawFieldBuffers): void {
  const N = gridSize;
  const count = N * N;
  const erosionStrength = smoothstep(420, 40, ageMa);

  // Collect land cells sorted descending by elevation
  const landIndices: number[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.elevation[i] > SEA_LEVEL_KM) {
      landIndices.push(i);
    }
  }
  landIndices.sort((a, b) => buf.elevation[b] - buf.elevation[a]);

  const accum = new Float32Array(count);
  for (let i = 0; i < landIndices.length; i++) {
    const idx = landIndices[i];
    // Runoff seeded by local precipitation
    accum[idx] = Math.max(0.08, buf.precipitation[idx] / 1200);
  }

  const d8x = [-1, 0, 1, -1, 1, -1, 0, 1];
  const d8z = [-1, -1, -1, 0, 0, 1, 1, 1];
  const d8dist = [1.414, 1, 1.414, 1, 1, 1.414, 1, 1.414];

  let maxAccum = 1.0;

  for (let k = 0; k < landIndices.length; k++) {
    const idx = landIndices[k];
    const ix = idx % N;
    const iz = (idx - ix) / N;
    const h = buf.elevation[idx];
    const flow = accum[idx];
    if (flow > maxAccum) maxAccum = flow;

    let bestIdx = -1;
    let bestSlope = 0;
    for (let d = 0; d < 8; d++) {
      const nx = ix + d8x[d];
      const nz = iz + d8z[d];
      if (nx < 0 || nx >= N || nz < 0 || nz >= N) continue;
      const nIdx = nz * N + nx;
      const slope = (h - buf.elevation[nIdx]) / d8dist[d];
      if (slope > bestSlope) {
        bestSlope = slope;
        bestIdx = nIdx;
      }
    }

    if (bestIdx >= 0) {
      accum[bestIdx] += flow;
      // Fluvial incision in steep valleys; alluvial deposition in gentle lowland plains
      if (erosionStrength > 0.05) {
        const streamPower = Math.pow(flow, 0.42) * bestSlope;
        if (bestSlope > 0.14 && h > 0.35) {
          const cut = Math.min(0.45, streamPower * 0.16 * erosionStrength);
          buf.elevation[idx] = Math.max(SEA_LEVEL_KM + 0.02, buf.elevation[idx] - cut);
          // Erosion strips thin upper shale/alluvium along canyons
          buf.layerThickness[6][idx] = Math.max(0.02, buf.layerThickness[6][idx] - cut * 0.6);
          buf.layerThickness[5][idx] = Math.max(0.0, buf.layerThickness[5][idx] - cut * 0.4);
        } else if (h > 0.02 && h < 1.6 && flow > 5.0) {
          const deposit = Math.min(0.45, Math.log1p(flow) * 0.09 * erosionStrength);
          buf.layerThickness[6][idx] += deposit;
        }
      }
    }
  }

  // Normalize riverFlow into [0..1] using log scale so major river arteries shine cleanly
  const logMax = Math.log1p(maxAccum);
  for (let i = 0; i < count; i++) {
    if (buf.elevation[i] <= SEA_LEVEL_KM || accum[i] < 4.5) {
      buf.riverFlow[i] = 0;
    } else {
      const norm = Math.log1p(accum[i] - 3.5) / Math.max(1, logMax);
      buf.riverFlow[i] = clamp(Math.pow(norm, 1.35), 0, 1);
    }
  }
}

function computeStats(gridSize: number, buf: RawFieldBuffers): GeologicalStats {
  const count = gridSize * gridSize;
  let minElev = Infinity;
  let maxElev = -Infinity;
  let landSum = 0;
  let landCount = 0;
  let maxPrecip = 0;
  let precipSum = 0;
  let activeVolcanicCells = 0;
  let maxCrustThicknessKm = 0;

  for (let i = 0; i < count; i++) {
    const e = buf.elevation[i];
    if (e < minElev) minElev = e;
    if (e > maxElev) maxElev = e;
    if (e > SEA_LEVEL_KM) {
      landSum += e;
      landCount++;
    }
    const pr = buf.precipitation[i];
    if (pr > maxPrecip) maxPrecip = pr;
    precipSum += pr;
    if (buf.volcanism[i] > 0.25) activeVolcanicCells++;

    let crustSum = 0;
    for (let k = 1; k < STACKED_LAYER_COUNT; k++) {
      crustSum += buf.layerThickness[k][i];
    }
    if (crustSum > maxCrustThicknessKm) maxCrustThicknessKm = crustSum;
  }

  return {
    minElevationKm: minElev,
    maxElevationKm: maxElev,
    meanLandElevationKm: landCount > 0 ? landSum / landCount : 0,
    landFraction: landCount / count,
    maxPrecipitationMm: maxPrecip,
    meanPrecipitationMm: precipSum / count,
    activeVolcanicCells,
    maxCrustThicknessKm,
  };
}

/**
 * Runs orographic rain-shadow climate, D8 fluvial hydrology, strict stratigraphic
 * column normalization, and telemetry statistics on populated tectonic buffers.
 */
export function finalizeGeologicalState(
  preset: PresetConfig,
  seed: number,
  gridSize: number,
  ageMa: number,
  buf: RawFieldBuffers
): GeologicalState {
  const clampedAge = clamp(ageMa, TIMELINE_END_MA, TIMELINE_START_MA);
  const cellCount = gridSize * gridSize;

  computeClimateAndBiomes(preset, gridSize, buf);
  computeHydrology(gridSize, clampedAge, buf);

  // Final pass to guarantee strict stratigraphic layer ordering & conservation everywhere
  for (let i = 0; i < cellCount; i++) {
    buf.elevation[i] = clamp(buf.elevation[i], MIN_ELEVATION_KM, MAX_ELEVATION_KM);
    normalizeStratigraphicColumn(buf.layerThickness, i, buf.elevation[i]);
  }

  const stats = computeStats(gridSize, buf);

  return {
    presetId: preset.id,
    seed,
    gridSize,
    ageMa: clampedAge,
    epoch: getEpochForAge(clampedAge),
    windX: preset.windX,
    windZ: preset.windZ,
    ...buf,
    stats,
  };
}

/**
 * Generates a single geological state snapshot at an exact ageMa (500 Ma -> 0 Ma).
 */
export function simulateSnapshot(
  presetId: PresetId,
  seed?: number,
  ageMa = 0,
  gridSize = DEFAULT_GRID_SIZE
): GeologicalState {
  const preset = PRESETS[presetId];
  const actualSeed = seed ?? preset.defaultSeed;
  const clampedAge = clamp(ageMa, TIMELINE_END_MA, TIMELINE_START_MA);
  const noiseA = new SeededNoise2D(actualSeed);
  const noiseB = new SeededNoise2D(actualSeed ^ 0x9e3779b9);

  const cellCount = gridSize * gridSize;
  const buf = allocateBuffers(cellCount);

  evaluateTectonics(preset, noiseA, noiseB, gridSize, clampedAge, buf);
  return finalizeGeologicalState(preset, actualSeed, gridSize, clampedAge, buf);
}

/**
 * Precomputes a full 500 Ma -> 0 Ma geological timeline for instant 60fps scrubbing & animation.
 */
export function simulateTimeline(
  presetId: PresetId,
  seed?: number,
  gridSize = DEFAULT_GRID_SIZE,
  stepMa = DEFAULT_STEP_MA
): GeologicalTimeline {
  const preset = PRESETS[presetId];
  const actualSeed = seed ?? preset.defaultSeed;
  const snapshots: GeologicalState[] = [];

  for (let age = TIMELINE_START_MA; age >= TIMELINE_END_MA; age -= stepMa) {
    snapshots.push(simulateSnapshot(presetId, actualSeed, age, gridSize));
  }
  if (snapshots[snapshots.length - 1].ageMa !== TIMELINE_END_MA) {
    snapshots.push(simulateSnapshot(presetId, actualSeed, TIMELINE_END_MA, gridSize));
  }

  return {
    preset,
    seed: actualSeed,
    gridSize,
    snapshots,
    stepMa,
  };
}

/**
 * Smoothly samples any fractional ageMa in [0, 500] from a precomputed GeologicalTimeline.
 * When `reuseTarget` with matching `gridSize` is supplied, writes in-place into its pre-allocated
 * TypedArray buffers to eliminate per-frame GC allocations during continuous playback.
 */
export function sampleTimeline(
  timeline: GeologicalTimeline,
  ageMa: number,
  reuseTarget?: GeologicalState | null
): GeologicalState {
  const clamped = clamp(ageMa, TIMELINE_END_MA, TIMELINE_START_MA);
  const snaps = timeline.snapshots;
  const canReuse = reuseTarget != null && reuseTarget.gridSize === timeline.gridSize;

  if (clamped >= snaps[0].ageMa) {
    return canReuse ? copyGeologicalStateInto(snaps[0], reuseTarget) : snaps[0];
  }
  if (clamped <= snaps[snaps.length - 1].ageMa) {
    const last = snaps[snaps.length - 1];
    return canReuse ? copyGeologicalStateInto(last, reuseTarget) : last;
  }

  // Snapshots are descending in ageMa (500 -> 0)
  let hiIdx = 0;
  for (let i = 0; i < snaps.length - 1; i++) {
    if (clamped <= snaps[i].ageMa && clamped >= snaps[i + 1].ageMa) {
      hiIdx = i;
      break;
    }
  }

  const a = snaps[hiIdx];
  const b = snaps[hiIdx + 1];
  const span = a.ageMa - b.ageMa;
  const t = span > 1e-6 ? clamp((a.ageMa - clamped) / span, 0, 1) : 0;
  if (t <= 0.001) return canReuse ? copyGeologicalStateInto(a, reuseTarget) : a;
  if (t >= 0.999) return canReuse ? copyGeologicalStateInto(b, reuseTarget) : b;

  const cellCount = timeline.gridSize * timeline.gridSize;
  const buf: RawFieldBuffers = canReuse
    ? {
        elevation: reuseTarget.elevation,
        crustType: reuseTarget.crustType,
        plateId: reuseTarget.plateId,
        velX: reuseTarget.velX,
        velZ: reuseTarget.velZ,
        strain: reuseTarget.strain,
        faultSlip: reuseTarget.faultSlip,
        foldAmp: reuseTarget.foldAmp,
        foldPhase: reuseTarget.foldPhase,
        magmaHeight: reuseTarget.magmaHeight,
        magmaTemp: reuseTarget.magmaTemp,
        slabTop: reuseTarget.slabTop,
        slabThickness: reuseTarget.slabThickness,
        volcanism: reuseTarget.volcanism,
        riverFlow: reuseTarget.riverFlow,
        precipitation: reuseTarget.precipitation,
        temperature: reuseTarget.temperature,
        biome: reuseTarget.biome,
        layerThickness: reuseTarget.layerThickness,
      }
    : allocateBuffers(cellCount);

  const invT = 1 - t;
  const useA = t < 0.5;
  const aElev = a.elevation, bElev = b.elevation, dElev = buf.elevation;
  const aCrust = a.crustType, bCrust = b.crustType, dCrust = buf.crustType;
  const aPlate = a.plateId, bPlate = b.plateId, dPlate = buf.plateId;
  const aVx = a.velX, bVx = b.velX, dVx = buf.velX;
  const aVz = a.velZ, bVz = b.velZ, dVz = buf.velZ;
  const aStrain = a.strain, bStrain = b.strain, dStrain = buf.strain;
  const aFault = a.faultSlip, bFault = b.faultSlip, dFault = buf.faultSlip;
  const aFAmp = a.foldAmp, bFAmp = b.foldAmp, dFAmp = buf.foldAmp;
  const aFPhase = a.foldPhase, bFPhase = b.foldPhase, dFPhase = buf.foldPhase;
  const aMH = a.magmaHeight, bMH = b.magmaHeight, dMH = buf.magmaHeight;
  const aMT = a.magmaTemp, bMT = b.magmaTemp, dMT = buf.magmaTemp;
  const aST = a.slabTop, bST = b.slabTop, dST = buf.slabTop;
  const aSTh = a.slabThickness, bSTh = b.slabThickness, dSTh = buf.slabThickness;
  const aVolc = a.volcanism, bVolc = b.volcanism, dVolc = buf.volcanism;
  const aRiv = a.riverFlow, bRiv = b.riverFlow, dRiv = buf.riverFlow;
  const aPrec = a.precipitation, bPrec = b.precipitation, dPrec = buf.precipitation;
  const aTemp = a.temperature, bTemp = b.temperature, dTemp = buf.temperature;
  const aBio = a.biome, bBio = b.biome, dBio = buf.biome;
  const aLayers = a.layerThickness, bLayers = b.layerThickness, dLayers = buf.layerThickness;

  for (let i = 0; i < cellCount; i++) {
    const elev = aElev[i] * invT + bElev[i] * t;
    dElev[i] = elev;
    dCrust[i] = aCrust[i] * invT + bCrust[i] * t;
    dPlate[i] = useA ? aPlate[i] : bPlate[i];
    dVx[i] = aVx[i] * invT + bVx[i] * t;
    dVz[i] = aVz[i] * invT + bVz[i] * t;
    dStrain[i] = aStrain[i] * invT + bStrain[i] * t;
    dFault[i] = aFault[i] * invT + bFault[i] * t;
    dFAmp[i] = aFAmp[i] * invT + bFAmp[i] * t;
    dFPhase[i] = aFPhase[i] * invT + bFPhase[i] * t;
    dMH[i] = aMH[i] * invT + bMH[i] * t;
    dMT[i] = aMT[i] * invT + bMT[i] * t;
    dST[i] = aST[i] * invT + bST[i] * t;
    dSTh[i] = aSTh[i] * invT + bSTh[i] * t;
    dVolc[i] = aVolc[i] * invT + bVolc[i] * t;
    dRiv[i] = aRiv[i] * invT + bRiv[i] * t;
    dPrec[i] = aPrec[i] * invT + bPrec[i] * t;
    dTemp[i] = aTemp[i] * invT + bTemp[i] * t;
    dBio[i] = useA ? aBio[i] : bBio[i];

    for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
      dLayers[k][i] = aLayers[k][i] * invT + bLayers[k][i] * t;
    }
    normalizeStratigraphicColumn(dLayers, i, elev);
  }

  const epoch = getEpochForAge(clamped);
  const stats = computeStats(timeline.gridSize, buf);

  if (canReuse) {
    reuseTarget.presetId = timeline.preset.id;
    reuseTarget.seed = timeline.seed;
    reuseTarget.ageMa = clamped;
    reuseTarget.epoch = epoch;
    reuseTarget.windX = timeline.preset.windX;
    reuseTarget.windZ = timeline.preset.windZ;
    reuseTarget.stats = stats;
    return reuseTarget;
  }

  return {
    presetId: timeline.preset.id,
    seed: timeline.seed,
    gridSize: timeline.gridSize,
    ageMa: clamped,
    epoch,
    windX: timeline.preset.windX,
    windZ: timeline.preset.windZ,
    ...buf,
    stats,
  };
}

/**
 * Bilinearly samples a Float32Array grid at normalized coordinates (x, z) in [-1, 1].
 */
export function sampleBilinear(field: Float32Array, gridSize: number, x: number, z: number): number {
  const gx = clamp((x + 1) * 0.5, 0, 1) * (gridSize - 1);
  const gz = clamp((z + 1) * 0.5, 0, 1) * (gridSize - 1);
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const x1 = Math.min(gridSize - 1, x0 + 1);
  const z1 = Math.min(gridSize - 1, z0 + 1);
  const fx = gx - x0;
  const fz = gz - z0;

  const v00 = field[z0 * gridSize + x0];
  const v10 = field[z0 * gridSize + x1];
  const v01 = field[z1 * gridSize + x0];
  const v11 = field[z1 * gridSize + x1];

  return (v00 * (1 - fx) + v10 * fx) * (1 - fz) + (v01 * (1 - fx) + v11 * fx) * fz;
}

/**
 * Computes the exact line segment intersection of the cutting plane `nx*x + nz*z = d`
 * with the square domain `[-1, 1] x [-1, 1]`.
 * The retained solid half-space is `nx*x + nz*z <= d`, and the outward normal of the cutaway face is `(nx, nz)`.
 */
export function computeSliceSegment(slice: SliceConfig): {
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  normalX: number;
  normalZ: number;
  offset: number;
} {
  let nx = 1;
  let nz = 0;
  let d = clamp(slice.position, -0.95, 0.95);

  if (slice.mode === 'x') {
    nx = 1;
    nz = 0;
  } else if (slice.mode === 'z') {
    nx = 0;
    nz = 1;
  } else if (slice.mode === 'azimuth') {
    const rad = (slice.azimuthDeg * Math.PI) / 180;
    nx = Math.cos(rad);
    nz = Math.sin(rad);
  } else if (slice.mode === 'corner' || slice.mode === 'fence') {
    // Primary diagnostic profile across E-W (Z) face of the corner wedge / dual fence
    nx = 0;
    nz = 1;
    d = clamp(slice.cornerZ, -0.85, 0.85);
  } else {
    // 'none': inspect southern perimeter wall (z = 1)
    nx = 0;
    nz = 1;
    d = 1.0;
  }

  // Tangent direction along the cut face such that cross(up, tangent) points outward along (nx, nz):
  // With Y up: tangent = (-nz, nx) => (-nz, 0, nx) x (0, 1, 0) = (-nx, 0, -nz), so use tangent = (nz, -nx)
  // Let's verify: (0,1,0) x (nz, 0, -nx) = (-nx, 0, -nz); tangent = (-nz, 0, nx) -> tangent x up = (-nx, 0, -nz).
  // Specifically for z = d (nx=0, nz=1): tangent (+1, 0) runs West (-1) -> East (+1), outward normal is +Z!
  const tx = nz;
  const tz = -nx;

  // Point on line: p0 = (nx * d, nz * d); p(s) = p0 + s * (tx, tz)
  const p0x = nx * d;
  const p0z = nz * d;

  // Intersect ray p0 + s * t with [-1, 1] x [-1, 1]
  let sMin = -10;
  let sMax = 10;

  if (Math.abs(tx) > 1e-7) {
    const t1 = (-1 - p0x) / tx;
    const t2 = (1 - p0x) / tx;
    sMin = Math.max(sMin, Math.min(t1, t2));
    sMax = Math.min(sMax, Math.max(t1, t2));
  } else if (Math.abs(p0x) > 1.0001) {
    sMin = 1;
    sMax = -1;
  }

  if (Math.abs(tz) > 1e-7) {
    const t1 = (-1 - p0z) / tz;
    const t2 = (1 - p0z) / tz;
    sMin = Math.max(sMin, Math.min(t1, t2));
    sMax = Math.min(sMax, Math.max(t1, t2));
  } else if (Math.abs(p0z) > 1.0001) {
    sMin = 1;
    sMax = -1;
  }

  if (sMin >= sMax) {
    return {
      startX: -1,
      startZ: 0,
      endX: 1,
      endZ: 0,
      normalX: 0,
      normalZ: 1,
      offset: 0,
    };
  }

  return {
    startX: clamp(p0x + sMin * tx, -1, 1),
    startZ: clamp(p0z + sMin * tz, -1, 1),
    endX: clamp(p0x + sMax * tx, -1, 1),
    endZ: clamp(p0z + sMax * tz, -1, 1),
    normalX: nx,
    normalZ: nz,
    offset: d,
  };
}

/**
 * Samples a high-resolution stratigraphic cross-section along an arbitrary segment (x0, z0) -> (x1, z1).
 */
export function sampleSegmentCrossSection(
  state: GeologicalState,
  startX: number,
  startZ: number,
  endX: number,
  endZ: number,
  normalX: number,
  normalZ: number,
  sampleCount = 192
): CrossSectionProfile {
  const N = state.gridSize;
  const samples: CrossSectionSample[] = new Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    const t = sampleCount > 1 ? i / (sampleCount - 1) : 0;
    const x = lerp(startX, endX, t);
    const z = lerp(startZ, endZ, t);

    const elevation = sampleBilinear(state.elevation, N, x, z);
    const thicknesses: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
    let sum = 0;
    for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
      const th = Math.max(0, sampleBilinear(state.layerThickness[k], N, x, z));
      thicknesses[k] = th;
      sum += th;
    }

    // Re-normalize tiny bilinear drift so layerTops[6] === elevation exactly
    const targetSum = Math.max(1.0, elevation - BASE_DEPTH_KM);
    if (sum > 1e-6) {
      const scale = targetSum / sum;
      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        thicknesses[k] *= scale;
      }
    }

    const layerTops: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
    let cursor = BASE_DEPTH_KM;
    for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
      cursor += thicknesses[k];
      layerTops[k] = cursor;
    }
    layerTops[STACKED_LAYER_COUNT - 1] = elevation;

    const gx = Math.round(clamp((x + 1) * 0.5, 0, 1) * (N - 1));
    const gz = Math.round(clamp((z + 1) * 0.5, 0, 1) * (N - 1));
    const nearestIdx = gz * N + gx;

    samples[i] = {
      t,
      x,
      z,
      elevation,
      layerTops,
      layerThicknesses: thicknesses,
      magmaHeight: sampleBilinear(state.magmaHeight, N, x, z),
      magmaTemp: sampleBilinear(state.magmaTemp, N, x, z),
      slabTop: sampleBilinear(state.slabTop, N, x, z),
      slabThickness: sampleBilinear(state.slabThickness, N, x, z),
      faultSlip: sampleBilinear(state.faultSlip, N, x, z),
      strain: sampleBilinear(state.strain, N, x, z),
      foldPhase: sampleBilinear(state.foldPhase, N, x, z),
      precipitation: sampleBilinear(state.precipitation, N, x, z),
      temperature: sampleBilinear(state.temperature, N, x, z),
      riverFlow: sampleBilinear(state.riverFlow, N, x, z),
      volcanism: sampleBilinear(state.volcanism, N, x, z),
      biomeIndex: state.biome[nearestIdx],
    };
  }

  return {
    startX,
    startZ,
    endX,
    endZ,
    normalX,
    normalZ,
    lengthNorm: Math.hypot(endX - startX, endZ - startZ),
    samples,
  };
}

/**
 * Samples the active Cake-Slicer cross-section profile for any SliceConfig.
 */
export function sampleCrossSection(
  state: GeologicalState,
  slice: SliceConfig,
  sampleCount = 192
): CrossSectionProfile {
  const seg = computeSliceSegment(slice);
  return sampleSegmentCrossSection(
    state,
    seg.startX,
    seg.startZ,
    seg.endX,
    seg.endZ,
    seg.normalX,
    seg.normalZ,
    sampleCount
  );
}

/**
 * Probes all geological, climatic, and stratigraphic readings at normalized coordinates (x, z) in [-1, 1].
 */
export function probeState(state: GeologicalState, x: number, z: number): ProbeReading {
  const N = state.gridSize;
  const cx = clamp(x, -1, 1);
  const cz = clamp(z, -1, 1);
  const gx = Math.round(((cx + 1) * 0.5) * (N - 1));
  const gz = Math.round(((cz + 1) * 0.5) * (N - 1));
  const idx = gz * N + gx;

  const elevationKm = sampleBilinear(state.elevation, N, cx, cz);
  const magmaHeight = sampleBilinear(state.magmaHeight, N, cx, cz);
  const magmaTemp = sampleBilinear(state.magmaTemp, N, cx, cz);
  const magmaDepthKm = magmaTemp > 0.15 && magmaHeight > BASE_DEPTH_KM + 0.5 ? Math.max(0, elevationKm - magmaHeight) : null;

  const layerThicknesses: number[] = [];
  for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
    layerThicknesses.push(sampleBilinear(state.layerThickness[k], N, cx, cz));
  }

  return {
    x: cx,
    z: cz,
    elevationKm,
    biome: BIOME_META[state.biome[idx]] ?? BIOME_META[3],
    precipitationMm: sampleBilinear(state.precipitation, N, cx, cz),
    temperatureC: sampleBilinear(state.temperature, N, cx, cz),
    strain: sampleBilinear(state.strain, N, cx, cz),
    riverFlow: sampleBilinear(state.riverFlow, N, cx, cz),
    volcanism: sampleBilinear(state.volcanism, N, cx, cz),
    magmaDepthKm,
    layerThicknesses,
  };
}

/**
 * M10 — Computes eustatic sea-level & glaciation climate response for global sea level
 * offset in [-140 m (Last Glacial Maximum Ice Age), +80 m (Greenhouse Earth)].
 */
export function computeSeaLevelMetrics(
  state: GeologicalState,
  seaLevelMeters: number
): SeaLevelMetrics {
  const clampedM = clamp(seaLevelMeters, EUSTATIC_MIN_M, EUSTATIC_MAX_M);
  const seaLevelKm = clampedM / 1000;
  // Ice Age (-140 m) lowers global temperatures by ~6.5 °C; Greenhouse (+80 m) warms by ~4.5 °C
  const globalTempDeltaC = clampedM < 0 ? (clampedM / 140) * 6.5 : (clampedM / 80) * 4.5;

  const count = state.gridSize * state.gridSize;
  let oceanCells = 0;
  let glacialCells = 0;
  let oceanVolumeUnits = 0;

  for (let i = 0; i < count; i++) {
    const elev = state.elevation[i];
    if (elev <= seaLevelKm) {
      oceanCells++;
      oceanVolumeUnits += seaLevelKm - elev;
    } else {
      const adjTemp = state.temperature[i] + globalTempDeltaC;
      const snowLineKm = 4.2 + globalTempDeltaC * 0.22;
      if (elev >= snowLineKm || (elev >= 1.6 && adjTemp <= -2.5)) {
        glacialCells++;
      }
    }
  }

  const oceanFraction = oceanCells / count;
  return {
    seaLevelMeters: clampedM,
    seaLevelKm,
    globalTempDeltaC,
    oceanFraction,
    landFraction: 1 - oceanFraction,
    oceanVolumeUnits: oceanVolumeUnits / count,
    glacialFraction: glacialCells / count,
  };
}

const FORMATION_METADATA: readonly {
  ageOffsetMa: number;
  fossilMarker: string | null;
  lithologyNote: string;
}[] = [
  {
    ageOffsetMa: 1450,
    fossilMarker: null,
    lithologyNote: 'Ductile olivine-rich peridotite upper mantle',
  },
  {
    ageOffsetMa: 920,
    fossilMarker: null,
    lithologyNote: 'Dense mafic sheeted dikes & pillow basalt',
  },
  {
    ageOffsetMa: 680,
    fossilMarker: null,
    lithologyNote: 'Felsic biotite-quartz crystalline craton basement',
  },
  {
    ageOffsetMa: 265,
    fossilMarker: 'Trilobite & Brachiopod Beds',
    lithologyNote: 'Cross-bedded quartz arenite & folded red sandstone',
  },
  {
    ageOffsetMa: 145,
    fossilMarker: 'Ammonite & Crinoid Reef Horizon',
    lithologyNote: 'Fossiliferous marine shelf carbonate limestone',
  },
  {
    ageOffsetMa: 52,
    fossilMarker: 'Graptolite & Microfossil Laminae',
    lithologyNote: 'Fissile dark basin mudstone & organic shale',
  },
  {
    ageOffsetMa: 4,
    fossilMarker: 'Holocene Pollen & River Gravels',
    lithologyNote: 'Unconsolidated fluvial silt, deltaic sand & loam',
  },
];

/**
 * M08 — Extracts a vertical geological borehole core log at normalized coordinates (x, z),
 * ordered strictly from drill collar (surface) downward to BASE_DEPTH_KM with monotonic
 * radiometric ages, paleontological fossil markers, and subsurface magma/slab intercepts.
 */
export function extractBoreholeCore(
  state: GeologicalState,
  x: number,
  z: number,
  seaLevelMeters = 0
): BoreholeCore {
  const N = state.gridSize;
  const cx = clamp(x, -1, 1);
  const cz = clamp(z, -1, 1);
  const seaLevelKm = clamp(seaLevelMeters, EUSTATIC_MIN_M, EUSTATIC_MAX_M) / 1000;

  const surfaceElevationKm = sampleBilinear(state.elevation, N, cx, cz);
  const isSubmarine = surfaceElevationKm < seaLevelKm;
  const waterDepthKm = isSubmarine ? seaLevelKm - surfaceElevationKm : 0;

  const thicknesses: number[] = new Array(STACKED_LAYER_COUNT);
  let sum = 0;
  for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
    const th = Math.max(0, sampleBilinear(state.layerThickness[k], N, cx, cz));
    thicknesses[k] = th;
    sum += th;
  }

  const targetTotal = Math.max(1.0, surfaceElevationKm - BASE_DEPTH_KM);
  if (sum > 1e-6) {
    const scale = targetTotal / sum;
    for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
      thicknesses[k] *= scale;
    }
  }

  // Compute cumulative layer tops from bottom -> top
  const tops: number[] = new Array(STACKED_LAYER_COUNT);
  const bottoms: number[] = new Array(STACKED_LAYER_COUNT);
  let cursor = BASE_DEPTH_KM;
  for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
    bottoms[k] = cursor;
    cursor += thicknesses[k];
    tops[k] = cursor;
  }
  tops[STACKED_LAYER_COUNT - 1] = surfaceElevationKm;

  // Build borehole intervals ordered from top (surface) downward
  const intervals: BoreholeInterval[] = [];
  let prevAge = -1;
  for (let k = STACKED_LAYER_COUNT - 1; k >= 0; k--) {
    const th = thicknesses[k];
    if (th < 0.02) continue;
    const meta = STRATA_META[k];
    const fmt = FORMATION_METADATA[k];
    const topKm = tops[k];
    const bottomKm = bottoms[k];
    const depthTopKm = Math.max(0, surfaceElevationKm - topKm);
    const depthBottomKm = Math.max(depthTopKm, surfaceElevationKm - bottomKm);
    const rawAge = Math.round(state.ageMa + fmt.ageOffsetMa);
    const radiometricAgeMa = Math.max(prevAge + 1, rawAge);
    prevAge = radiometricAgeMa;

    intervals.push({
      layerIndex: k,
      key: meta.key,
      name: meta.name,
      color: meta.color,
      topKm,
      bottomKm,
      thicknessKm: th,
      depthTopKm,
      depthBottomKm,
      radiometricAgeMa,
      fossilMarker: fmt.fossilMarker,
      lithologyNote: fmt.lithologyNote,
    });
  }

  const magmaHeight = sampleBilinear(state.magmaHeight, N, cx, cz);
  const magmaTemp = sampleBilinear(state.magmaTemp, N, cx, cz);
  const magmaInterceptDepthKm =
    magmaTemp > 0.16 && magmaHeight > BASE_DEPTH_KM + 0.5
      ? Math.max(0, surfaceElevationKm - Math.min(surfaceElevationKm, magmaHeight))
      : null;

  const slabTop = sampleBilinear(state.slabTop, N, cx, cz);
  const slabThickness = sampleBilinear(state.slabThickness, N, cx, cz);
  let slabInterceptRangeKm: [number, number] | null = null;
  if (slabThickness > 0.25 && slabTop > BASE_DEPTH_KM + 0.3 && slabTop < surfaceElevationKm) {
    const dTop = Math.max(0, surfaceElevationKm - slabTop);
    const dBot = Math.min(targetTotal, surfaceElevationKm - (slabTop - slabThickness));
    if (dBot > dTop + 0.1) {
      slabInterceptRangeKm = [dTop, dBot];
    }
  }

  const gx = Math.round(((cx + 1) * 0.5) * (N - 1));
  const gz = Math.round(((cz + 1) * 0.5) * (N - 1));
  const biome = BIOME_META[state.biome[gz * N + gx]] ?? BIOME_META[3];

  return {
    x: cx,
    z: cz,
    surfaceElevationKm,
    seaLevelKm,
    isSubmarine,
    waterDepthKm,
    biome,
    ageMa: state.ageMa,
    totalCoreDepthKm: targetTotal,
    intervals,
    magmaInterceptDepthKm,
    slabInterceptRangeKm,
  };
}

/**
 * M12 — Deterministically generates 3D Wadati-Benioff subduction, crustal thrust/rift,
 * and volcanic-swarm seismic hypocenters directly coupled to active tectonic fields.
 */
export function generateSeismicHypocenters(
  state: GeologicalState,
  maxEvents = 84
): SeismicHypocenter[] {
  const N = state.gridSize;
  const rng = mulberry32((state.seed ^ Math.round(state.ageMa * 37) ^ 0x51a7e123) >>> 0);
  const candidates: SeismicHypocenter[] = [];
  let nextId = 1;

  const step = Math.max(2, Math.floor(N / 28));
  for (let iz = 2; iz < N - 2; iz += step) {
    const baseZ = (iz / (N - 1)) * 2 - 1;
    for (let ix = 2; ix < N - 2; ix += step) {
      const baseX = (ix / (N - 1)) * 2 - 1;
      const idx = iz * N + ix;

      const slabThick = state.slabThickness[idx];
      const slabTop = state.slabTop[idx];
      const strain = state.strain[idx];
      const magmaTemp = state.magmaTemp[idx];
      const magmaH = state.magmaHeight[idx];
      const volc = state.volcanism[idx];

      // 1. Wadati-Benioff subduction zone earthquakes tracing the plunging cold basalt slab!
      if (slabThick > 0.35 && slabTop > BASE_DEPTH_KM + 0.6 && rng() < 0.42) {
        const jx = clamp(baseX + (rng() - 0.5) * 0.05, -0.96, 0.96);
        const jz = clamp(baseZ + (rng() - 0.5) * 0.05, -0.96, 0.96);
        const sTop = sampleBilinear(state.slabTop, N, jx, jz);
        const sTh = sampleBilinear(state.slabThickness, N, jx, jz);
        const sElev = sampleBilinear(state.elevation, N, jx, jz);
        const quakeElev = clamp(sTop - sTh * (0.2 + rng() * 0.55), BASE_DEPTH_KM + 0.3, sElev - 0.5);
        const depthBelow = Math.max(0.5, sElev - quakeElev);
        // Megathrust & Benioff magnitudes Mw 5.4..8.8
        const shallowBoost = smoothstep(10.0, 2.5, depthBelow) * 1.1;
        const mag = clamp(5.4 + rng() * 2.3 + shallowBoost, 5.2, 8.8);
        candidates.push({
          id: nextId++,
          x: jx,
          z: jz,
          elevationKm: quakeElev,
          depthBelowSurfaceKm: depthBelow,
          magnitude: mag,
          zoneType: 'subduction',
          phase: rng(),
        });
      }

      // 2. Orogenic thrust-fault / rift normal-fault crustal earthquakes
      const absStrain = Math.abs(strain);
      if (absStrain > 0.38 && rng() < 0.32 * Math.min(1.5, absStrain)) {
        const jx = clamp(baseX + (rng() - 0.5) * 0.06, -0.96, 0.96);
        const jz = clamp(baseZ + (rng() - 0.5) * 0.06, -0.96, 0.96);
        const sElev = sampleBilinear(state.elevation, N, jx, jz);
        const zoneType: SeismicZoneType = strain >= 0 ? 'thrust' : 'rift';
        const depthBelow = zoneType === 'thrust' ? 1.2 + rng() * 4.4 : 0.7 + rng() * 3.1;
        const quakeElev = clamp(sElev - depthBelow, BASE_DEPTH_KM + 0.5, sElev - 0.35);
        const mag = clamp(
          (zoneType === 'thrust' ? 4.9 : 4.4) + absStrain * 1.35 + rng() * 1.5,
          4.3,
          8.1
        );
        candidates.push({
          id: nextId++,
          x: jx,
          z: jz,
          elevationKm: quakeElev,
          depthBelowSurfaceKm: Math.max(0.35, sElev - quakeElev),
          magnitude: mag,
          zoneType,
          phase: rng(),
        });
      }

      // 3. Volcanic / magma-chamber roof harmonic tremors
      if ((volc > 0.32 || (magmaTemp > 0.55 && magmaH > -5.5)) && rng() < 0.34) {
        const jx = clamp(baseX + (rng() - 0.5) * 0.04, -0.96, 0.96);
        const jz = clamp(baseZ + (rng() - 0.5) * 0.04, -0.96, 0.96);
        const sElev = sampleBilinear(state.elevation, N, jx, jz);
        const mH = sampleBilinear(state.magmaHeight, N, jx, jz);
        const quakeElev = clamp(mH + (rng() - 0.3) * 1.1, BASE_DEPTH_KM + 0.8, sElev - 0.25);
        const mag = clamp(3.9 + volc * 1.2 + rng() * 1.1, 3.8, 6.2);
        candidates.push({
          id: nextId++,
          x: jx,
          z: jz,
          elevationKm: quakeElev,
          depthBelowSurfaceKm: Math.max(0.25, sElev - quakeElev),
          magnitude: mag,
          zoneType: 'volcanic',
          phase: rng(),
        });
      }
    }
  }

  // Keep highest-significance events while ensuring good spatial spread
  candidates.sort((a, b) => b.magnitude - a.magnitude);
  return candidates.slice(0, maxEvents);
}

/**
 * Deep-clones a GeologicalState so live interactive modifications (such as M09 Hydraulic Erosion)
 * never mutate precomputed timeline snapshots.
 */
export function cloneGeologicalState(state: GeologicalState): GeologicalState {
  return {
    ...state,
    elevation: new Float32Array(state.elevation),
    crustType: new Float32Array(state.crustType),
    plateId: new Uint8Array(state.plateId),
    velX: new Float32Array(state.velX),
    velZ: new Float32Array(state.velZ),
    strain: new Float32Array(state.strain),
    faultSlip: new Float32Array(state.faultSlip),
    foldAmp: new Float32Array(state.foldAmp),
    foldPhase: new Float32Array(state.foldPhase),
    magmaHeight: new Float32Array(state.magmaHeight),
    magmaTemp: new Float32Array(state.magmaTemp),
    slabTop: new Float32Array(state.slabTop),
    slabThickness: new Float32Array(state.slabThickness),
    volcanism: new Float32Array(state.volcanism),
    riverFlow: new Float32Array(state.riverFlow),
    precipitation: new Float32Array(state.precipitation),
    temperature: new Float32Array(state.temperature),
    biome: new Uint8Array(state.biome),
    layerThickness: state.layerThickness.map((arr) => new Float32Array(arr)),
    stats: { ...state.stats },
  };
}

/**
 * Copies all fields of `src` into pre-allocated `dst` TypedArray buffers (zero allocation).
 * Falls back to `cloneGeologicalState` if grid sizes differ.
 */
export function copyGeologicalStateInto(
  src: GeologicalState,
  dst: GeologicalState | null
): GeologicalState {
  if (!dst || dst.gridSize !== src.gridSize) {
    return cloneGeologicalState(src);
  }
  dst.presetId = src.presetId;
  dst.seed = src.seed;
  dst.ageMa = src.ageMa;
  dst.epoch = src.epoch;
  dst.windX = src.windX;
  dst.windZ = src.windZ;
  dst.elevation.set(src.elevation);
  dst.crustType.set(src.crustType);
  dst.plateId.set(src.plateId);
  dst.velX.set(src.velX);
  dst.velZ.set(src.velZ);
  dst.strain.set(src.strain);
  dst.faultSlip.set(src.faultSlip);
  dst.foldAmp.set(src.foldAmp);
  dst.foldPhase.set(src.foldPhase);
  dst.magmaHeight.set(src.magmaHeight);
  dst.magmaTemp.set(src.magmaTemp);
  dst.slabTop.set(src.slabTop);
  dst.slabThickness.set(src.slabThickness);
  dst.volcanism.set(src.volcanism);
  dst.riverFlow.set(src.riverFlow);
  dst.precipitation.set(src.precipitation);
  dst.temperature.set(src.temperature);
  dst.biome.set(src.biome);
  for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
    dst.layerThickness[k].set(src.layerThickness[k]);
  }
  dst.stats = { ...src.stats };
  return dst;
}

/**
 * Interpolates a single CrossSectionSample along a sampled profile at normalized parameter t in [0, 1].
 */
function interpolateProfileSample(profile: CrossSectionProfile, t: number): CrossSectionSample {
  const samples = profile.samples;
  const n = samples.length;
  const clampedT = clamp(t, 0, 1);
  const fIdx = clampedT * (n - 1);
  const i0 = Math.floor(fIdx);
  const i1 = Math.min(n - 1, i0 + 1);
  const frac = fIdx - i0;
  const a = samples[i0];
  const b = samples[i1];

  const layerTops: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
  const layerThicknesses: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
    layerTops[k] = lerp(a.layerTops[k], b.layerTops[k], frac);
    layerThicknesses[k] = lerp(a.layerThicknesses[k], b.layerThicknesses[k], frac);
  }

  return {
    t: clampedT,
    x: lerp(a.x, b.x, frac),
    z: lerp(a.z, b.z, frac),
    elevation: lerp(a.elevation, b.elevation, frac),
    layerTops,
    layerThicknesses,
    magmaHeight: lerp(a.magmaHeight, b.magmaHeight, frac),
    magmaTemp: lerp(a.magmaTemp, b.magmaTemp, frac),
    slabTop: lerp(a.slabTop, b.slabTop, frac),
    slabThickness: lerp(a.slabThickness, b.slabThickness, frac),
    faultSlip: lerp(a.faultSlip, b.faultSlip, frac),
    strain: lerp(a.strain, b.strain, frac),
    foldPhase: lerp(a.foldPhase, b.foldPhase, frac),
    precipitation: lerp(a.precipitation, b.precipitation, frac),
    temperature: lerp(a.temperature, b.temperature, frac),
    riverFlow: lerp(a.riverFlow, b.riverFlow, frac),
    volcanism: lerp(a.volcanism, b.volcanism, frac),
    biomeIndex: frac < 0.5 ? a.biomeIndex : b.biomeIndex,
  };
}

/**
 * M11 — Samples two intersecting perpendicular full-span stratigraphic cross-section walls
 * (E–W along z = fenceZ and N–S along x = fenceX) for museum structural-geology fence diagrams.
 */
export function sampleDualFenceProfiles(
  state: GeologicalState,
  fenceX: number,
  fenceZ: number,
  sampleCount = 192
): DualFenceProfiles {
  const fx = clamp(fenceX, -0.85, 0.85);
  const fz = clamp(fenceZ, -0.85, 0.85);

  // E–W wall spanning x in [-1, 1] at z = fz
  const profileZ = sampleSegmentCrossSection(state, -1, fz, 1, fz, 0, 1, sampleCount);
  // N–S wall spanning z in [-1, 1] at x = fx
  const profileX = sampleSegmentCrossSection(state, fx, -1, fx, 1, 1, 0, sampleCount);

  const intersectionZ = interpolateProfileSample(profileZ, (fx + 1) * 0.5);
  const intersectionX = interpolateProfileSample(profileX, (fz + 1) * 0.5);

  return {
    fenceX: fx,
    fenceZ: fz,
    profileZ,
    profileX,
    intersectionZ,
    intersectionX,
  };
}

/**
 * M09 — Creates initial hydraulic erosion & alluvial delta state from a GeologicalState snapshot.
 */
export function createHydraulicErosionState(state: GeologicalState): HydraulicErosionState {
  const cellCount = state.gridSize * state.gridSize;
  const rngState = ((state.seed ^ Math.round(state.ageMa * 131) ^ 0x9e3779b9) >>> 0) || 1;
  return {
    gridSize: state.gridSize,
    baseElevation: new Float32Array(state.elevation),
    erosionDelta: new Float32Array(cellCount),
    sedimentFlux: new Float32Array(cellCount),
    deltaDeposit: new Float32Array(cellCount),
    rngState,
    telemetry: {
      totalDroplets: 0,
      erodedVolumeKm3: 0,
      depositedVolumeKm3: 0,
      outflowVolumeKm3: 0,
      maxCanyonDepthKm: 0,
      deltaCells: 0,
    },
  };
}

/**
 * Reinitializes an existing HydraulicErosionState in-place when gridSize matches (zero allocation).
 */
export function reinitHydraulicErosionState(
  state: GeologicalState,
  target: HydraulicErosionState | null
): HydraulicErosionState {
  if (!target || target.gridSize !== state.gridSize) {
    return createHydraulicErosionState(state);
  }
  target.baseElevation.set(state.elevation);
  target.erosionDelta.fill(0);
  target.sedimentFlux.fill(0);
  target.deltaDeposit.fill(0);
  target.rngState = ((state.seed ^ Math.round(state.ageMa * 131) ^ 0x9e3779b9) >>> 0) || 1;
  target.telemetry.totalDroplets = 0;
  target.telemetry.erodedVolumeKm3 = 0;
  target.telemetry.depositedVolumeKm3 = 0;
  target.telemetry.outflowVolumeKm3 = 0;
  target.telemetry.maxCanyonDepthKm = 0;
  target.telemetry.deltaCells = 0;
  return target;
}

const EROSION_DOMAIN_KM = 400; // 400 km x 400 km regional planetary block

/**
 * M09 — Steps live rainstorm hydraulic erosion with steepest-descent canyon incision,
 * glowing valley sediment transport pulses, alluvial delta fan deposition, and strict mass conservation.
 */
export function stepHydraulicErosion(
  state: GeologicalState,
  erosion: HydraulicErosionState,
  dropletCount = 48,
  seaLevelKm = SEA_LEVEL_KM
): HydraulicStepResult {
  const N = state.gridSize;
  const cellCount = N * N;
  const cellWidthKm = EROSION_DOMAIN_KM / Math.max(1, N - 1);
  const cellAreaKm2 = cellWidthKm * cellWidthKm;
  const elev = state.elevation;

  const nextRand = (): number => {
    erosion.rngState = (erosion.rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(erosion.rngState ^ (erosion.rngState >>> 15), 1 | erosion.rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Decay ephemeral sediment glow pulses smoothly each frame
  for (let i = 0; i < cellCount; i++) {
    erosion.sedimentFlux[i] *= 0.86;
  }

  const sampleElevAndGrad = (
    gx: number,
    gz: number
  ): { h: number; gradX: number; gradZ: number; ix: number; iz: number; fx: number; fz: number } => {
    const ix = clamp(Math.floor(gx), 0, N - 2);
    const iz = clamp(Math.floor(gz), 0, N - 2);
    const fx = clamp(gx - ix, 0, 1);
    const fz = clamp(gz - iz, 0, 1);
    const i00 = iz * N + ix;
    const i10 = i00 + 1;
    const i01 = i00 + N;
    const i11 = i01 + 1;
    const h00 = elev[i00];
    const h10 = elev[i10];
    const h01 = elev[i01];
    const h11 = elev[i11];
    const h = (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
    const gradX = (h10 - h00) * (1 - fz) + (h11 - h01) * fz;
    const gradZ = (h01 - h00) * (1 - fx) + (h11 - h10) * fx;
    return { h, gradX, gradZ, ix, iz, fx, fz };
  };

  const depositBilinear = (
    ix: number,
    iz: number,
    fx: number,
    fz: number,
    amount: number,
    forceDelta: boolean
  ): number => {
    if (amount <= 0) return 0;
    const idxs = [iz * N + ix, iz * N + ix + 1, (iz + 1) * N + ix, (iz + 1) * N + ix + 1];
    const weights = [(1 - fx) * (1 - fz), fx * (1 - fz), (1 - fx) * fz, fx * fz];
    let deposited = 0;
    for (let c = 0; c < 4; c++) {
      const idx = idxs[c];
      const req = amount * weights[c];
      if (req <= 0) continue;
      const room = Math.max(0, MAX_ELEVATION_KM - elev[idx]);
      const actual = Math.min(req, room);
      if (actual <= 0) continue;
      elev[idx] += actual;
      erosion.erosionDelta[idx] += actual;
      if (forceDelta || elev[idx] <= seaLevelKm + 1.15) {
        erosion.deltaDeposit[idx] += actual;
      }
      state.layerThickness[6][idx] += actual;
      normalizeStratigraphicColumn(state.layerThickness, idx, elev[idx]);
      deposited += actual;
    }
    return deposited;
  };

  const erodeBilinear = (ix: number, iz: number, fx: number, fz: number, amount: number): number => {
    if (amount <= 0) return 0;
    const idxs = [iz * N + ix, iz * N + ix + 1, (iz + 1) * N + ix, (iz + 1) * N + ix + 1];
    const weights = [(1 - fx) * (1 - fz), fx * (1 - fz), (1 - fx) * fz, fx * fz];
    let eroded = 0;
    for (let c = 0; c < 4; c++) {
      const idx = idxs[c];
      const req = amount * weights[c];
      if (req <= 0) continue;
      // Cap local canyon depth at 1.85 km below original relief and well above crust floor
      const minAllowed = Math.max(MIN_ELEVATION_KM + 0.2, seaLevelKm - 0.12, erosion.baseElevation[idx] - 1.85);
      const avail = Math.max(0, elev[idx] - minAllowed);
      const actual = Math.min(req, avail);
      if (actual <= 0) continue;
      elev[idx] -= actual;
      erosion.erosionDelta[idx] -= actual;

      // Strip upper sedimentary strata top-down before normalizing column
      let rem = actual;
      for (const layerIdx of [6, 5, 4, 3]) {
        const take = Math.min(rem, state.layerThickness[layerIdx][idx]);
        state.layerThickness[layerIdx][idx] -= take;
        rem -= take;
        if (rem <= 1e-6) break;
      }
      normalizeStratigraphicColumn(state.layerThickness, idx, elev[idx]);
      state.riverFlow[idx] = Math.min(1, state.riverFlow[idx] + actual * 2.4);
      eroded += actual;
    }
    return eroded;
  };

  const traces: HydraulicDropletTrace[] = [];
  const maxTraces = 220;
  const maxSteps = 44;
  const inertia = 0.24;

  for (let d = 0; d < dropletCount; d++) {
    // Rainstorm spawns preferentially on elevated, high-precipitation windward slopes
    let bestGx = -1;
    let bestGz = -1;
    let bestScore = -1;
    for (let tries = 0; tries < 6; tries++) {
      const rx = 2 + nextRand() * (N - 5);
      const rz = 2 + nextRand() * (N - 5);
      const idx = Math.round(rz) * N + Math.round(rx);
      const h = elev[idx];
      if (h <= seaLevelKm + 0.12) continue;
      const score = (h - seaLevelKm) * (0.45 + state.precipitation[idx] / 1400);
      if (score > bestScore) {
        bestScore = score;
        bestGx = rx;
        bestGz = rz;
      }
    }
    if (bestGx < 0) continue;

    erosion.telemetry.totalDroplets++;
    let gx = bestGx;
    let gz = bestGz;
    let dirX = 0;
    let dirZ = 0;
    let speed = 1.0;
    let water = 1.0;
    let sediment = 0.0;

    for (let step = 0; step < maxSteps; step++) {
      const cur = sampleElevAndGrad(gx, gz);
      dirX = dirX * inertia - cur.gradX * (1 - inertia);
      dirZ = dirZ * inertia - cur.gradZ * (1 - inertia);
      const dirLen = Math.hypot(dirX, dirZ);
      if (dirLen < 1e-5) {
        const ang = nextRand() * Math.PI * 2;
        dirX = Math.cos(ang);
        dirZ = Math.sin(ang);
      } else {
        dirX /= dirLen;
        dirZ /= dirLen;
      }

      const ngx = gx + dirX;
      const ngz = gz + dirZ;

      // Flush suspended load past map edge into outflow
      if (ngx < 1 || ngx >= N - 2 || ngz < 1 || ngz >= N - 2) {
        if (sediment > 0) {
          erosion.telemetry.outflowVolumeKm3 += sediment * cellAreaKm2;
          sediment = 0;
        }
        break;
      }

      const next = sampleElevAndGrad(ngx, ngz);
      const deltaH = next.h - cur.h;

      // Coastal delta fan deposition when runoff enters ocean / lake basin!
      if (next.h <= seaLevelKm) {
        if (sediment > 0) {
          const deltaTarget = sediment * 0.72;
          const actualDep = depositBilinear(cur.ix, cur.iz, cur.fx, cur.fz, deltaTarget, true);
          erosion.telemetry.depositedVolumeKm3 += actualDep * cellAreaKm2;
          sediment -= actualDep;
          if (sediment > 0) {
            erosion.telemetry.outflowVolumeKm3 += sediment * cellAreaKm2;
            sediment = 0;
          }
        }
        const cIdx = Math.round(gz) * N + Math.round(gx);
        erosion.sedimentFlux[cIdx] = Math.min(1, erosion.sedimentFlux[cIdx] + 0.55);
        if (traces.length < maxTraces) {
          traces.push({
            x: (ngx / (N - 1)) * 2 - 1,
            z: (ngz / (N - 1)) * 2 - 1,
            elevationKm: Math.max(next.h, seaLevelKm),
            sediment: 0.4,
            speed,
            isDelta: true,
          });
        }
        break;
      }

      const capacity = Math.max(-deltaH, 0.015) * speed * water * 2.5;
      if (sediment > capacity || deltaH > 0) {
        const rawDep = deltaH > 0 ? Math.min(deltaH, sediment) : (sediment - capacity) * 0.36;
        const depAmt = Math.min(sediment, Math.max(0, rawDep));
        const actualDep = depositBilinear(cur.ix, cur.iz, cur.fx, cur.fz, depAmt, false);
        sediment -= actualDep;
        erosion.telemetry.depositedVolumeKm3 += actualDep * cellAreaKm2;
      } else {
        const erodeAmt = Math.min((capacity - sediment) * 0.28, -deltaH * 0.85, 0.068);
        const actualErode = erodeBilinear(cur.ix, cur.iz, cur.fx, cur.fz, Math.max(0, erodeAmt));
        sediment += actualErode;
        erosion.telemetry.erodedVolumeKm3 += actualErode * cellAreaKm2;
      }

      const cIdx = Math.round(gz) * N + Math.round(gx);
      erosion.sedimentFlux[cIdx] = Math.min(1, erosion.sedimentFlux[cIdx] + 0.16 + sediment * 4.8);

      speed = Math.sqrt(Math.max(0.06, speed * speed + Math.max(0, -deltaH) * 4.2));
      water *= 0.965;

      if (step % 2 === 0 && traces.length < maxTraces) {
        traces.push({
          x: (ngx / (N - 1)) * 2 - 1,
          z: (ngz / (N - 1)) * 2 - 1,
          elevationKm: next.h,
          sediment,
          speed,
          isDelta: next.h <= seaLevelKm + 0.55 && sediment > 0.012,
        });
      }

      gx = ngx;
      gz = ngz;
    }

    // Strictly conserve any residual sediment at end of droplet path
    if (sediment > 1e-9) {
      const end = sampleElevAndGrad(gx, gz);
      const actualDep = depositBilinear(end.ix, end.iz, end.fx, end.fz, sediment, end.h <= seaLevelKm + 0.8);
      erosion.telemetry.depositedVolumeKm3 += actualDep * cellAreaKm2;
      sediment -= actualDep;
      if (sediment > 0) {
        erosion.telemetry.outflowVolumeKm3 += sediment * cellAreaKm2;
        sediment = 0;
      }
    }
  }

  // Recompute telemetry extrema, delta cell count, and surface relief bounds
  let maxCanyon = 0;
  let deltaCells = 0;
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let i = 0; i < cellCount; i++) {
    const e = elev[i];
    if (e < minElev) minElev = e;
    if (e > maxElev) maxElev = e;
    const d = erosion.erosionDelta[i];
    if (d < -maxCanyon) maxCanyon = -d;
    if (erosion.deltaDeposit[i] > 0.012) deltaCells++;
  }
  erosion.telemetry.maxCanyonDepthKm = maxCanyon;
  erosion.telemetry.deltaCells = deltaCells;
  state.stats.minElevationKm = minElev;
  state.stats.maxElevationKm = maxElev;

  return {
    telemetry: { ...erosion.telemetry },
    traces,
  };
}

/**
 * M09 — Resets eroded relief back to its original snapshot elevation & zeroes telemetry.
 */
export function resetHydraulicErosion(state: GeologicalState, erosion: HydraulicErosionState): void {
  const cellCount = state.gridSize * state.gridSize;
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let i = 0; i < cellCount; i++) {
    const e = erosion.baseElevation[i];
    state.elevation[i] = e;
    erosion.erosionDelta[i] = 0;
    erosion.sedimentFlux[i] = 0;
    erosion.deltaDeposit[i] = 0;
    normalizeStratigraphicColumn(state.layerThickness, i, e);
    if (e < minElev) minElev = e;
    if (e > maxElev) maxElev = e;
  }
  state.stats.minElevationKm = minElev;
  state.stats.maxElevationKm = maxElev;
  erosion.telemetry = {
    totalDroplets: 0,
    erodedVolumeKm3: 0,
    depositedVolumeKm3: 0,
    outflowVolumeKm3: 0,
    maxCanyonDepthKm: 0,
    deltaCells: 0,
  };
}

interface FossilCatalogEntry {
  taxon: FossilTaxon;
  speciesName: string;
  commonName: string;
  periodName: string;
  ageOffsetMa: number;
  depositionalDepthM: number;
  formation: string;
  habitatNote: string;
}

const FOSSIL_CATALOG: readonly FossilCatalogEntry[] = [
  {
    taxon: 'ammonite',
    speciesName: 'Perisphinctes himalayensis',
    commonName: 'Tethyan Ammonite',
    periodName: 'Late Jurassic',
    ageOffsetMa: 154,
    depositionalDepthM: -180,
    formation: 'Tethyan Shelf Carbonate Limestone',
    habitatNote: 'pelagic cephalopod shell deposited in warm Tethys Sea waters',
  },
  {
    taxon: 'crinoid',
    speciesName: 'Encrinus liliiformis',
    commonName: 'Alpine Sea-Lily Crinoid',
    periodName: 'Middle Triassic',
    ageOffsetMa: 238,
    depositionalDepthM: -95,
    formation: 'Crinoidal Bioherm Limestone',
    habitatNote: 'stalked echinoderm garden anchored on sunlit carbonate shoals',
  },
  {
    taxon: 'trilobite',
    speciesName: 'Olenellus vermontanus',
    commonName: 'Shelf Trilobite',
    periodName: 'Early Cambrian',
    ageOffsetMa: 512,
    depositionalDepthM: -260,
    formation: 'Basal Marine Sandstone–Limestone Contact',
    habitatNote: 'benthic marine arthropod preserved along continental shelf muds',
  },
  {
    taxon: 'brachiopod',
    speciesName: 'Spirifer striatus',
    commonName: 'Winged Reef Brachiopod',
    periodName: 'Early Carboniferous',
    ageOffsetMa: 342,
    depositionalDepthM: -135,
    formation: 'Bioclastic Shelf Limestone',
    habitatNote: 'filter-feeding marine bivalve colony from shallow epicontinental seas',
  },
  {
    taxon: 'coral',
    speciesName: 'Favosites gothlandicus',
    commonName: 'Honeycomb Tabulate Coral',
    periodName: 'Silurian',
    ageOffsetMa: 428,
    depositionalDepthM: -45,
    formation: 'Reef-Crest Dolomitic Limestone',
    habitatNote: 'tropical shallow-water reef builder requiring sunlit coastal shelves',
  },
];

/**
 * M13 — Deterministically discovers exposed and tectonically uplifted marine fossil limestone
 * localities across the terrain, highlighting alpine peaks bearing ancient seafloor ammonites & crinoids.
 */
export function discoverFossilSites(state: GeologicalState, maxSites = 8): FossilSite[] {
  const N = state.gridSize;
  const rng = mulberry32((state.seed ^ Math.round(state.ageMa * 53) ^ 0x4f05511d) >>> 0);

  interface Candidate {
    x: number;
    z: number;
    surfaceElevationKm: number;
    horizonElevationKm: number;
    burialDepthKm: number;
    limestoneThick: number;
    score: number;
  }

  const candidates: Candidate[] = [];
  const step = Math.max(2, Math.floor(N / 32));

  for (let iz = 3; iz < N - 3; iz += step) {
    const z = (iz / (N - 1)) * 2 - 1;
    for (let ix = 3; ix < N - 3; ix += step) {
      const x = (ix / (N - 1)) * 2 - 1;
      const idx = iz * N + ix;
      const surf = state.elevation[idx];
      const limeThick = state.layerThickness[4][idx];
      if (limeThick < 0.14) continue;

      // Compute exact marine fossil limestone (layer 4) mid-horizon elevation
      let baseKm = BASE_DEPTH_KM;
      for (let k = 0; k < 4; k++) {
        baseKm += state.layerThickness[k][idx];
      }
      const horizonElevationKm = baseKm + limeThick * 0.5;
      const burialDepthKm = Math.max(0, surf - horizonElevationKm);

      // Prefer terrestrial exposures, dramatic alpine uplift, and near-surface outcrops
      if (surf < 0.15) continue;
      const upliftScore = Math.max(0, horizonElevationKm + 0.4) * 2.2;
      const exposureScore = 1.6 / (0.35 + burialDepthKm);
      const thickScore = Math.min(1.8, limeThick) * 0.9;
      const score = upliftScore + exposureScore + thickScore + rng() * 0.35;

      candidates.push({
        x,
        z,
        surfaceElevationKm: surf,
        horizonElevationKm,
        burialDepthKm,
        limestoneThick: limeThick,
        score,
      });
    }
  }

  // Fallback for ocean-heavy early snapshots: allow submarine shelf limestone sites if no terrestrial sites
  if (candidates.length === 0) {
    for (let iz = 4; iz < N - 4; iz += step * 2) {
      const z = (iz / (N - 1)) * 2 - 1;
      for (let ix = 4; ix < N - 4; ix += step * 2) {
        const x = (ix / (N - 1)) * 2 - 1;
        const idx = iz * N + ix;
        const limeThick = state.layerThickness[4][idx];
        if (limeThick < 0.08) continue;
        let baseKm = BASE_DEPTH_KM;
        for (let k = 0; k < 4; k++) baseKm += state.layerThickness[k][idx];
        const horizonElevationKm = baseKm + limeThick * 0.5;
        const surf = state.elevation[idx];
        candidates.push({
          x,
          z,
          surfaceElevationKm: surf,
          horizonElevationKm,
          burialDepthKm: Math.max(0, surf - horizonElevationKm),
          limestoneThick: limeThick,
          score: surf + limeThick + rng() * 0.2,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const selected: FossilSite[] = [];
  const minSeparation = 0.28;

  for (const c of candidates) {
    if (selected.length >= maxSites) break;
    let tooClose = false;
    for (const s of selected) {
      if (Math.hypot(c.x - s.x, c.z - s.z) < minSeparation) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    // Assign ammonites & crinoids first to the highest uplifted alpine peaks!
    const catIdx = selected.length % FOSSIL_CATALOG.length;
    const cat = FOSSIL_CATALOG[catIdx];
    const upliftMeters = Math.round(c.horizonElevationKm * 1000 - cat.depositionalDepthM);
    const ageMa = Math.round(state.ageMa + cat.ageOffsetMa);
    const elevM = Math.round(c.horizonElevationKm * 1000);

    const significance =
      upliftMeters > 2200
        ? `Marine ${cat.habitatNote} at ${Math.abs(cat.depositionalDepthM)} m seafloor depth, later thrust +${upliftMeters.toLocaleString()} m skyward into alpine limestone strata (now ${elevM.toLocaleString()} m ASL).`
        : upliftMeters > 300
          ? `Ancient ${cat.habitatNote} at ${Math.abs(cat.depositionalDepthM)} m depth, elevated +${upliftMeters.toLocaleString()} m by crustal folding and exposed ${c.burialDepthKm.toFixed(1)} km beneath the ridge.`
          : `Preserved ${cat.habitatNote} in marine carbonate beds (${c.limestoneThick.toFixed(1)} km formation thickness).`;

    selected.push({
      id: `fossil-${selected.length + 1}`,
      x: c.x,
      z: c.z,
      surfaceElevationKm: c.surfaceElevationKm,
      horizonElevationKm: c.horizonElevationKm,
      burialDepthKm: c.burialDepthKm,
      depositionalDepthM: cat.depositionalDepthM,
      upliftMeters,
      ageMa,
      periodName: cat.periodName,
      speciesName: cat.speciesName,
      commonName: cat.commonName,
      taxon: cat.taxon,
      formation: cat.formation,
      significance,
    });
  }

  return selected;
}

/**
 * M15 — Continuously maps flat diorama world coordinates (wx, wy, wz) onto a curved planetary
 * spherical lithosphere shell of radius R = SPHERICAL_MIN_RADIUS / curvature centered at (0, -R, 0).
 * Guaranteed C^infinity continuous as curvature -> 0+ (flat diorama) and preserves exact radial depth r = R + wy.
 */
export function mapDioramaToSpherical(
  wx: number,
  wy: number,
  wz: number,
  curvature: number
): Vec3Coords {
  const c = clamp(curvature, 0, 1);
  if (c <= 1e-5) {
    return { x: wx, y: wy, z: wz };
  }
  const R = SPHERICAL_MIN_RADIUS / c;
  const s = Math.hypot(wx, wz);
  const theta = s / R;
  const sinRatio = theta > 1e-5 ? Math.sin(theta) / theta : 1 - (theta * theta) / 6;
  const r = R + wy;
  const radialScale = r / R;
  return {
    x: radialScale * wx * sinRatio,
    y: r * Math.cos(theta) - R,
    z: radialScale * wz * sinRatio,
  };
}

/**
 * M15 — Exact inverse of mapDioramaToSpherical for pixel-accurate raycasting on curved planetary terrain.
 */
export function unmapSphericalToDiorama(
  sx: number,
  sy: number,
  sz: number,
  curvature: number
): Vec3Coords {
  const c = clamp(curvature, 0, 1);
  if (c <= 1e-5) {
    return { x: sx, y: sy, z: sz };
  }
  const R = SPHERICAL_MIN_RADIUS / c;
  const py = sy + R;
  const horiz = Math.hypot(sx, sz);
  const r = Math.hypot(horiz, py);
  const theta = Math.atan2(horiz, py);
  const s = R * theta;
  const scale = horiz > 1e-6 ? s / horiz : 1;
  return {
    x: sx * scale,
    y: r - R,
    z: sz * scale,
  };
}

/**
 * M15 — Computes the outward radial planetary unit normal at flat horizontal coordinates (wx, wz).
 */
export function sphericalUpNormal(wx: number, wz: number, curvature: number): Vec3Coords {
  const c = clamp(curvature, 0, 1);
  if (c <= 1e-5) {
    return { x: 0, y: 1, z: 0 };
  }
  const R = SPHERICAL_MIN_RADIUS / c;
  const s = Math.hypot(wx, wz);
  const theta = s / R;
  const sinRatio = theta > 1e-5 ? Math.sin(theta) / theta : 1 - (theta * theta) / 6;
  return {
    x: (wx / R) * sinRatio,
    y: Math.cos(theta),
    z: (wz / R) * sinRatio,
  };
}

/**
 * Clausius-Clapeyron inspired saturation specific humidity proxy as a function of air temperature (°C).
 */
function saturationVaporProxy(tempC: number): number {
  return 0.34 * Math.exp(0.064 * clamp(tempC, -45, 45));
}

/**
 * M16 — Computes flowing 3D atmospheric jetstream & orographic adiabatic ribbon trajectories
 * aligned with prevailing winds. Each streamline arcs smoothly up and over mountain ridges,
 * cooling moist-adiabatically into luminous windward cloud bands before descending dry-adiabatically
 * as warm Foehn rain-shadow winds.
 */
export function computeAtmosphericRibbons(
  state: GeologicalState,
  ribbonCount = 14,
  samplesPerRibbon = 56,
  seaLevelKm = SEA_LEVEL_KM
): AtmosphericRibbon[] {
  const N = state.gridSize;
  const windLen = Math.hypot(state.windX, state.windZ) || 1;
  const wx = state.windX / windLen;
  const wz = state.windZ / windLen;
  // Cross-wind perpendicular axis
  const px = -wz;
  const pz = wx;

  const ribbons: AtmosphericRibbon[] = [];
  const bound = 0.96;
  const count = Math.max(2, ribbonCount);
  const M = Math.max(12, samplesPerRibbon);

  for (let r = 0; r < count; r++) {
    const laneFrac = count === 1 ? 0 : (r / (count - 1)) * 2 - 1; // [-1..1]
    const laneOffset = laneFrac * 0.86;
    // Two interlaced tropospheric altitude bands (lower moist inflow + upper jetstream)
    const tier = r % 2;
    const altitudeBandKm = tier === 0 ? 1.05 : 1.95;
    const minClearanceKm = tier === 0 ? 0.85 : 1.45;
    const phase = (r * 0.371 + tier * 0.21) % 1;

    // Intersect ray P(s) = (px * laneOffset, pz * laneOffset) + s * (wx, wz) with [-bound, bound]^2
    let sMin = -2.2;
    let sMax = 2.2;
    const cx = px * laneOffset;
    const cz = pz * laneOffset;

    if (Math.abs(wx) > 1e-6) {
      const t1 = (-bound - cx) / wx;
      const t2 = (bound - cx) / wx;
      sMin = Math.max(sMin, Math.min(t1, t2));
      sMax = Math.min(sMax, Math.max(t1, t2));
    } else if (Math.abs(cx) > bound) {
      continue;
    }

    if (Math.abs(wz) > 1e-6) {
      const t1 = (-bound - cz) / wz;
      const t2 = (bound - cz) / wz;
      sMin = Math.max(sMin, Math.min(t1, t2));
      sMax = Math.min(sMax, Math.max(t1, t2));
    } else if (Math.abs(cz) > bound) {
      continue;
    }

    if (sMax - sMin < 0.45) continue;

    // Pass 1: Sample horizontal path (with gentle aerodynamic meander) & raw terrain envelope
    const xs = new Float32Array(M);
    const zs = new Float32Array(M);
    const terrainHs = new Float32Array(M);
    const rawAlts = new Float32Array(M);
    const precips = new Float32Array(M);

    for (let i = 0; i < M; i++) {
      const t = i / (M - 1);
      const s = lerp(sMin, sMax, t);
      const meander = Math.sin(t * Math.PI * 2.2 + r * 1.35) * 0.032;
      const x = clamp(cx + wx * s + px * meander, -bound, bound);
      const z = clamp(cz + wz * s + pz * meander, -bound, bound);
      const h = sampleBilinear(state.elevation, N, x, z);
      const surfaceBase = Math.max(seaLevelKm, h);
      xs[i] = x;
      zs[i] = z;
      terrainHs[i] = h;
      rawAlts[i] = surfaceBase + altitudeBandKm;
      precips[i] = sampleBilinear(state.precipitation, N, x, z);
    }

    // Pass 2: Smooth aerodynamic streamline altitude envelope (starts lifting smoothly upwind of ridges)
    const smoothAlts = new Float32Array(M);
    const kernelRadius = 4;
    for (let i = 0; i < M; i++) {
      let sum = 0;
      let wSum = 0;
      for (let k = -kernelRadius; k <= kernelRadius; k++) {
        const j = clamp(i + k, 0, M - 1);
        // Slightly look ahead (k > 0) so air arcs upward ahead of windward escarpments
        const d = k - 0.6;
        const w = Math.exp(-(d * d) / 6.5);
        sum += rawAlts[j] * w;
        wSum += w;
      }
      const groundFloor = Math.max(seaLevelKm, terrainHs[i]) + minClearanceKm;
      smoothAlts[i] = Math.max(sum / wSum, groundFloor);
    }

    // Pass 3: March physical air parcel along streamline computing dry/moist adiabatic T, RH, & condensation
    const startSurfTemp = sampleBilinear(state.temperature, N, xs[0], zs[0]);
    const startGround = Math.max(seaLevelKm, terrainHs[0]);
    let parcelTemp = clamp(startSurfTemp - 5.5 * (smoothAlts[0] - startGround), -12, 26);
    const initMarine = terrainHs[0] <= seaLevelKm + 0.08 ? 0.88 : 0.78;
    let q = saturationVaporProxy(parcelTemp) * initMarine;
    let condensation = 0;
    let peakCrossedKm = smoothAlts[0];

    const points: AtmosphericRibbonPoint[] = [];

    for (let i = 0; i < M; i++) {
      const t = i / (M - 1);
      const alt = smoothAlts[i];
      const h = terrainHs[i];
      const dh = i === 0 ? 0 : alt - smoothAlts[i - 1];
      if (alt > peakCrossedKm) peakCrossedKm = alt;

      if (h <= seaLevelKm + 0.03) {
        // Warm maritime boundary layer recharges vapor toward oceanic saturation
        const marineTargetT = clamp(sampleBilinear(state.temperature, N, xs[i], zs[i]) - 5.0 * (alt - seaLevelKm), -6, 26);
        parcelTemp = lerp(parcelTemp, marineTargetT, 0.22);
        const qSatOcean = saturationVaporProxy(parcelTemp);
        q = lerp(q, qSatOcean * 0.88, 0.24);
        condensation *= 0.55;
      } else if (dh > 0.005) {
        // Orographic ascent: cool dry-adiabatically (-9.8 °C/km) until saturated, then moist-adiabatically (-5.2 °C/km)
        const tDry = parcelTemp - 9.8 * dh;
        const qSatDry = saturationVaporProxy(tDry);
        if (q >= qSatDry * 0.86) {
          parcelTemp = clamp(parcelTemp - 5.2 * dh, -38, 36);
          const qSatMoist = saturationVaporProxy(parcelTemp);
          const excess = Math.max(0, q - qSatMoist * 0.92);
          // Precipitate condensed moisture on windward slope!
          q = Math.max(0.04, q - excess * 0.82 - q * Math.min(0.18, dh * 0.14));
          const liftBoost = clamp(dh * 2.2 + excess * 4.5, 0, 1);
          condensation = clamp(condensation * 0.55 + 0.45 + liftBoost * 0.55, 0, 1);
        } else {
          parcelTemp = clamp(tDry, -38, 36);
          const rhCheck = q / Math.max(0.02, qSatDry);
          condensation = clamp(condensation * 0.65 + Math.max(0, rhCheck - 0.72) * 1.4, 0, 0.85);
        }
      } else if (dh < -0.005) {
        // Leeward descent: dry adiabatic Foehn warming (+9.8 °C/km) evaporates clouds & drops RH sharply
        parcelTemp = clamp(parcelTemp - 9.8 * dh, -35, 42);
        condensation *= 0.18;
      } else {
        // Level flow over plateau/plains: cloud dissipation
        condensation *= 0.55;
      }

      const qSatNow = Math.max(0.02, saturationVaporProxy(parcelTemp));
      const rawRh = clamp(q / qSatNow, 0.08, 1.0);
      // Couple with underlying simulated precipitation field for rain-shadow coherence
      const precipRh = clamp((precips[i] - 180) / 1600, 0.1, 1.0);
      const leewardDrop = peakCrossedKm - alt > 0.55 && h > seaLevelKm ? 0.22 : 0;
      const relativeHumidity = clamp(rawRh * 0.68 + precipRh * 0.32 - leewardDrop, 0.08, 1.0);

      // Peak cloud crest glow strictly on windward ascent / ridge crest (never on dry leeward descent)
      const isDescending = dh < -0.02 || peakCrossedKm - alt > 0.45;
      const ridgeCloud =
        !isDescending && h > 1.6 && relativeHumidity > 0.55
          ? clamp((h - 1.4) * 0.25 * relativeHumidity, 0, 0.85)
          : 0;
      const finalCondensation = isDescending
        ? clamp(condensation * 0.35, 0, 0.25)
        : clamp(Math.max(condensation, ridgeCloud), 0, 1);

      let regime: AtmosphericRegime = 'oceanic-vapor';
      if (finalCondensation >= 0.42 && relativeHumidity >= 0.52) {
        regime = 'orographic-cloud';
      } else if (relativeHumidity < 0.50 || (peakCrossedKm - alt > 0.65 && h > seaLevelKm && precips[i] < 700)) {
        regime = 'foehn-descent';
      }

      points.push({
        t,
        x: xs[i],
        z: zs[i],
        terrainElevationKm: h,
        altitudeKm: alt,
        temperatureC: parcelTemp,
        relativeHumidity,
        condensation: finalCondensation,
        regime,
      });
    }

    ribbons.push({
      id: r,
      laneOffset,
      altitudeBandKm,
      phase,
      points,
    });
  }

  return ribbons;
}

/**
 * M16 — Maps an AtmosphericRibbonPoint's adiabatic humidity & condensation state to RGB [0..1]:
 * - Saturated oceanic vapor -> deep oceanic sapphire blue
 * - Condensing windward orographic clouds -> luminous cyan / cloud white
 * - Dry adiabatic leeward Foehn descent -> warm amber / desert ochre
 */
export function atmosphericRibbonColor(pt: AtmosphericRibbonPoint): [number, number, number] {
  const rh = clamp(pt.relativeHumidity, 0, 1);
  const cond = clamp(pt.condensation, 0, 1);

  const dryOchre: [number, number, number] = [0.96, 0.44, 0.11];
  const warmAmber: [number, number, number] = [1.0, 0.72, 0.18];
  const azureVapor: [number, number, number] = [0.14, 0.68, 0.98];
  const deepOceanBlue: [number, number, number] = [0.08, 0.40, 0.96];
  const cloudCyanWhite: [number, number, number] = [0.86, 0.97, 1.0];

  let r: number;
  let g: number;
  let b: number;

  if (rh < 0.46) {
    const f = clamp((rh - 0.12) / 0.34, 0, 1);
    r = lerp(dryOchre[0], warmAmber[0], f);
    g = lerp(dryOchre[1], warmAmber[1], f);
    b = lerp(dryOchre[2], warmAmber[2], f);
  } else if (rh < 0.68) {
    const f = clamp((rh - 0.46) / 0.22, 0, 1);
    r = lerp(warmAmber[0], azureVapor[0], f);
    g = lerp(warmAmber[1], azureVapor[1], f);
    b = lerp(warmAmber[2], azureVapor[2], f);
  } else {
    const f = clamp((rh - 0.68) / 0.32, 0, 1);
    r = lerp(azureVapor[0], deepOceanBlue[0], f);
    g = lerp(azureVapor[1], deepOceanBlue[1], f);
    b = lerp(azureVapor[2], deepOceanBlue[2], f);
  }

  // Blend condensing windward cloud bands toward luminous icy cyan-white
  const cloudMix = smoothstep(0.28, 0.82, cond) * smoothstep(0.45, 0.78, rh);
  r = lerp(r, cloudCyanWhite[0], cloudMix);
  g = lerp(g, cloudCyanWhite[1], cloudMix);
  b = lerp(b, cloudCyanWhite[2], cloudMix);

  return [clamp(r, 0, 1), clamp(g, 0, 1), clamp(b, 0, 1)];
}


