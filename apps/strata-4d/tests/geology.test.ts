import { describe, expect, it } from 'vitest';
import {
  computeExposedShelfFraction,
  evaluateFieldChallenges,
  FIELD_CHALLENGES,
} from '../src/sim/challenges';
import {
  computePaleoclimateSeries,
  computePaleoclimateSnapshot,
} from '../src/sim/climateAnalytics';
import {
  computeMantleConvection,
  computeSurfaceHeatFlow,
  mantleConvectionColor,
  sampleHeatFlowAt,
} from '../src/sim/convection';
import {
  atmosphericRibbonColor,
  cloneGeologicalState,
  computeAtmosphericRibbons,
  computeSeaLevelMetrics,
  computeSliceSegment,
  copyGeologicalStateInto,
  createHydraulicErosionState,
  discoverFossilSites,
  extractBoreholeCore,
  generateSeismicHypocenters,
  getEpochForAge,
  mapDioramaToSpherical,
  normalizeStratigraphicColumn,
  probeState,
  reinitHydraulicErosionState,
  resetHydraulicErosion,
  sampleBilinear,
  sampleCrossSection,
  sampleDualFenceProfiles,
  sampleSegmentCrossSection,
  sampleTimeline,
  simulateSnapshot,
  simulateTimeline,
  sphericalUpNormal,
  stepHydraulicErosion,
  unmapSphericalToDiorama,
} from '../src/sim/geology';
import {
  AIRY_ROOT_RATIO,
  computeAiryRootKm,
  computeCrossSectionIsostasy,
  RHO_CRUST,
  RHO_MANTLE,
  sampleIsostasyAt,
} from '../src/sim/isostasy';
import { PRESET_LIST, PRESETS } from '../src/sim/presets';
import {
  computeFocalMechanism,
  computeMomentTensorFromPlane,
  evaluatePWavePolarity,
} from '../src/sim/seismology';
import {
  clearSketch,
  compileSketchSnapshot,
  compileSketchTimeline,
  createEmptySketch,
  createStarterSketch,
  paintSketchBrush,
  randomizeSketch,
  summarizeSketch,
} from '../src/sim/sketchEditor';
import { analyzeStructureAt, STRUCTURAL_DOMAIN_KM } from '../src/sim/structure';
import {
  easeInOutCubic,
  getTourForPreset,
  interpolateAngleShortest,
  PRESET_TOURS,
  sampleTourFrame,
  TOUR_MAX_DISTANCE,
  TOUR_MAX_POLAR_RAD,
  TOUR_MIN_DISTANCE,
  TOUR_MIN_POLAR_RAD,
} from '../src/sim/tours';
import {
  BASE_DEPTH_KM,
  MAX_ELEVATION_KM,
  MIN_ELEVATION_KM,
  SPHERICAL_MIN_RADIUS,
  STACKED_LAYER_COUNT,
  STRATA_META,
  type CameraPose,
  type ChallengeId,
  type PresetId,
  type SliceConfig,
  type WorldSharePayload,
} from '../src/sim/types';
import { analyzeWatersheds } from '../src/sim/watershed';
import {
  decodeWorldHash,
  encodeWorldHash,
  parseWorldJson,
  reconstructSketchFromPayload,
  serializeWorldJson,
  WORLD_SHARE_VERSION,
} from '../src/sim/worldShare';
import { renderBeachballSvg } from '../src/viz/BeachballSvg';
import {
  CAMERA_MAX_DISTANCE,
  CAMERA_MAX_POLAR_RAD,
  CAMERA_MIN_DISTANCE,
  CAMERA_MIN_POLAR_RAD,
  CAMERA_PRESETS,
  clampCameraPose,
  evaluateCameraSpline,
  resolveCameraPresetPose,
} from '../src/viz/cameraPresets';
import {
  computeCrossSectionCompare,
  renderDipStrikeCompassSvg,
} from '../src/viz/CrossSectionCanvas';
import { generateCrossSectionSvgPlate } from '../src/viz/exportPlate';
import { formatTriangleCount, PerformanceTelemetryTracker } from '../src/viz/telemetry';

describe('Strata 4D Geological Simulation Kernel', () => {
  it('produces bit-identical deterministic outputs for the same preset and seed, and distinct terrain for different seeds', () => {
    const a = simulateSnapshot('himalayan-collision', 4201, 0, 48);
    const b = simulateSnapshot('himalayan-collision', 4201, 0, 48);
    const c = simulateSnapshot('himalayan-collision', 9999, 0, 48);

    expect(a.elevation.length).toBe(48 * 48);
    for (let i = 0; i < a.elevation.length; i++) {
      expect(a.elevation[i]).toBe(b.elevation[i]);
      expect(a.precipitation[i]).toBe(b.precipitation[i]);
      expect(a.magmaHeight[i]).toBe(b.magmaHeight[i]);
      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        expect(a.layerThickness[k][i]).toBe(b.layerThickness[k][i]);
      }
    }

    let maxDiff = 0;
    for (let i = 0; i < a.elevation.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(a.elevation[i] - c.elevation[i]));
    }
    expect(maxDiff).toBeGreaterThan(0.25);
  });

  it('enforces strict stratigraphic ordering, non-negative thickness, elevation bounds, and column height conservation across all presets and epochs', () => {
    const testAges = [500, 260, 0];
    let worstConservationErr = 0;
    let outOfBoundsCount = 0;
    let negativeThicknessCount = 0;
    let nonFiniteCount = 0;

    for (const preset of PRESET_LIST) {
      for (const ageMa of testAges) {
        const state = simulateSnapshot(preset.id, preset.defaultSeed, ageMa, 48);
        const count = state.gridSize * state.gridSize;

        for (let i = 0; i < count; i++) {
          const elev = state.elevation[i];
          if (!Number.isFinite(elev)) nonFiniteCount++;
          if (elev < MIN_ELEVATION_KM || elev > MAX_ELEVATION_KM) outOfBoundsCount++;

          let sum = 0;
          for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
            const th = state.layerThickness[k][i];
            if (!Number.isFinite(th)) nonFiniteCount++;
            if (th < 0) negativeThicknessCount++;
            sum += th;
          }

          const err = Math.abs(sum - (elev - BASE_DEPTH_KM));
          if (err > worstConservationErr) worstConservationErr = err;
        }
      }
    }

    expect(nonFiniteCount).toBe(0);
    expect(outOfBoundsCount).toBe(0);
    expect(negativeThicknessCount).toBe(0);
    expect(worstConservationErr).toBeLessThan(1e-3);
  });

  it('evolves Himalayan Collision from early Tethys sea to towering orogenic uplift with crustal thickening', () => {
    const early = simulateSnapshot('himalayan-collision', 4201, 500, 64);
    const modern = simulateSnapshot('himalayan-collision', 4201, 0, 64);

    expect(getEpochForAge(500).id).toBe('precambrian-rift');
    expect(getEpochForAge(240).id).toBe('orogenic-uplift');
    expect(getEpochForAge(0).id).toBe('modern-relief');

    expect(modern.stats.maxElevationKm).toBeGreaterThan(5.5);
    expect(modern.stats.maxElevationKm - early.stats.maxElevationKm).toBeGreaterThan(3.0);
    expect(modern.stats.maxCrustThicknessKm).toBeGreaterThan(early.stats.maxCrustThicknessKm);
  });

  it('models Pacific Subduction trench, descending cold basalt slab, and active volcanic arc magma plumes', () => {
    const state = simulateSnapshot('pacific-subduction', 7319, 0, 64);

    // Deep abyssal trench exists
    expect(state.stats.minElevationKm).toBeLessThan(-4.2);
    // Active volcanic arc vents exist
    expect(state.stats.activeVolcanicCells).toBeGreaterThan(5);

    // Sample west-to-east profile at z = 0: slab deepens moving east from trench
    const slice: SliceConfig = { mode: 'z', position: 0, azimuthDeg: 90, cornerX: 0, cornerZ: 0 };
    const profile = sampleCrossSection(state, slice, 128);
    const slabSamples = profile.samples.filter((s) => s.slabThickness > 0.5 && s.slabTop > BASE_DEPTH_KM + 0.5);
    expect(slabSamples.length).toBeGreaterThan(15);

    const westSlab = slabSamples[0];
    const eastSlab = slabSamples[slabSamples.length - 1];
    expect(eastSlab.x).toBeGreaterThan(westSlab.x);
    // Cold slab plunges deeper moving east beneath the overriding continent
    expect(eastSlab.slabTop).toBeLessThan(westSlab.slabTop - 2.0);
  });

  it('models East African Rift crustal thinning, extensional strain, and axial mantle superplume', () => {
    const state = simulateSnapshot('east-african-rift', 9107, 0, 64);
    const riftAxis = probeState(state, 0.0, 0.0);
    const westShoulder = probeState(state, -0.36, 0.0);
    const eastShoulder = probeState(state, 0.36, 0.0);

    // Extensional (negative) strain inside rift
    expect(riftAxis.strain).toBeLessThan(-0.3);
    // Rift floor is lower than flanking uplifted shoulders
    expect(riftAxis.elevationKm).toBeLessThan(Math.min(westShoulder.elevationKm, eastShoulder.elevationKm));
    // Granite basement (layer index 2) thinned dramatically beneath the rift floor vs shoulders
    expect(riftAxis.layerThicknesses[2]).toBeLessThan(westShoulder.layerThicknesses[2] * 0.75);
    // Shallow magma plume detected beneath the rift
    expect(riftAxis.magmaDepthKm).not.toBeNull();
  });

  it('models Ancient Supercontinent Breakup opening an ocean basin over 500 Ma', () => {
    const pangaea = simulateSnapshot('supercontinent-breakup', 5583, 500, 64);
    const dispersed = simulateSnapshot('supercontinent-breakup', 5583, 0, 64);

    expect(pangaea.stats.landFraction).toBeGreaterThan(0.85);
    expect(dispersed.stats.landFraction).toBeLessThan(pangaea.stats.landFraction - 0.15);
    expect(dispersed.stats.minElevationKm).toBeLessThan(-1.5);
  });

  it('produces strong orographic precipitation on windward slopes and a clear rain-shadow moisture drop across mountain barriers', () => {
    // Himalayan Collision: monsoon blows S -> N (+Z -> -Z)
    const himalaya = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const N = himalaya.gridSize;
    let windwardSum = 0;
    let windwardCount = 0;
    let leewardSum = 0;
    let leewardCount = 0;

    for (let iz = 0; iz < N; iz++) {
      const z = (iz / (N - 1)) * 2 - 1;
      for (let ix = Math.floor(N * 0.2); ix < Math.floor(N * 0.8); ix++) {
        const idx = iz * N + ix;
        if (himalaya.elevation[idx] <= 0) continue;
        // Southern windward mountain flank (+0.05..+0.35) vs Northern leeward plateau (-0.85..-0.35)
        if (z >= 0.02 && z <= 0.35) {
          windwardSum += himalaya.precipitation[idx];
          windwardCount++;
        } else if (z >= -0.85 && z <= -0.35) {
          leewardSum += himalaya.precipitation[idx];
          leewardCount++;
        }
      }
    }

    const windwardMean = windwardSum / Math.max(1, windwardCount);
    const leewardMean = leewardSum / Math.max(1, leewardCount);
    expect(windwardCount).toBeGreaterThan(20);
    expect(leewardCount).toBeGreaterThan(20);
    // Windward monsoon slope must be dramatically wetter than leeward Tibetan rain-shadow desert
    expect(windwardMean).toBeGreaterThan(leewardMean * 2.0);
    expect(leewardMean).toBeLessThan(700);

    // Pacific Subduction: westerlies blow W -> E (-X -> +X)
    const pacific = simulateSnapshot('pacific-subduction', 7319, 0, 64);
    let pacWindwardSum = 0;
    let pacWindwardCount = 0;
    let pacLeewardSum = 0;
    let pacLeewardCount = 0;

    for (let iz = Math.floor(N * 0.15); iz < Math.floor(N * 0.85); iz++) {
      for (let ix = 0; ix < N; ix++) {
        const x = (ix / (N - 1)) * 2 - 1;
        const idx = iz * N + ix;
        if (pacific.elevation[idx] <= 0) continue;
        if (x >= -0.05 && x <= 0.2) {
          pacWindwardSum += pacific.precipitation[idx];
          pacWindwardCount++;
        } else if (x >= 0.45 && x <= 0.9) {
          pacLeewardSum += pacific.precipitation[idx];
          pacLeewardCount++;
        }
      }
    }

    const pacWindMean = pacWindwardSum / Math.max(1, pacWindwardCount);
    const pacLeeMean = pacLeewardSum / Math.max(1, pacLeewardCount);
    expect(pacWindMean).toBeGreaterThan(pacLeeMean * 1.8);
  });

  it('samples accurate arbitrary-azimuth cross-sections with exact plane alignment and monotonic strata tops', () => {
    const state = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const slices: SliceConfig[] = [
      { mode: 'x', position: 0.15, azimuthDeg: 0, cornerX: 0, cornerZ: 0 },
      { mode: 'z', position: -0.22, azimuthDeg: 90, cornerX: 0, cornerZ: 0 },
      { mode: 'azimuth', position: 0.1, azimuthDeg: 37, cornerX: 0, cornerZ: 0 },
      { mode: 'azimuth', position: -0.35, azimuthDeg: 145, cornerX: 0, cornerZ: 0 },
    ];

    for (const slice of slices) {
      const seg = computeSliceSegment(slice);
      const profile = sampleCrossSection(state, slice, 128);
      expect(profile.samples.length).toBe(128);
      expect(profile.lengthNorm).toBeGreaterThan(0.5);

      for (const s of profile.samples) {
        // Point lies on cutting plane nx*x + nz*z = offset
        const planeDist = Math.abs(seg.normalX * s.x + seg.normalZ * s.z - seg.offset);
        expect(planeDist).toBeLessThan(1e-4);

        // Elevation matches bilinear ground truth
        const expectedElev = sampleBilinear(state.elevation, state.gridSize, s.x, s.z);
        expect(Math.abs(s.elevation - expectedElev)).toBeLessThan(1e-4);

        // Strictly monotonic non-decreasing layer tops ending exactly at surface elevation
        let prev = BASE_DEPTH_KM;
        for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
          expect(s.layerThicknesses[k]).toBeGreaterThanOrEqual(0);
          expect(s.layerTops[k]).toBeGreaterThanOrEqual(prev - 1e-5);
          prev = s.layerTops[k];
        }
        expect(Math.abs(s.layerTops[STACKED_LAYER_COUNT - 1] - s.elevation)).toBeLessThan(1e-4);
      }
    }
  });

  it('precomputes and smoothly interpolates the 500 Ma -> 0 Ma timeline while preserving conservation invariants', () => {
    const timeline = simulateTimeline('himalayan-collision', 4201, 48, 50);
    expect(timeline.snapshots[0].ageMa).toBe(500);
    expect(timeline.snapshots[timeline.snapshots.length - 1].ageMa).toBe(0);

    const interp = sampleTimeline(timeline, 175);
    expect(interp.ageMa).toBe(175);
    expect(interp.epoch.id).toBe('erosion-basin-fill');

    for (let i = 0; i < interp.elevation.length; i += 17) {
      let sum = 0;
      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        expect(interp.layerThickness[k][i]).toBeGreaterThanOrEqual(0);
        sum += interp.layerThickness[k][i];
      }
      expect(Math.abs(sum - (interp.elevation[i] - BASE_DEPTH_KM))).toBeLessThan(1e-3);
    }
  });

  it('extracts valid borehole core logs with exact depth conservation, monotonic radiometric ages, fossils, and magma/slab intercepts', () => {
    const pacific = simulateSnapshot('pacific-subduction', 7319, 0, 64);

    // Drill directly on the Pacific volcanic arc (x ≈ 0.14, z ≈ 0.0): hits continental strata, magma & plunging slab
    const arcCore = extractBoreholeCore(pacific, 0.14, 0.0, 0);
    expect(arcCore.intervals.length).toBeGreaterThanOrEqual(4);

    let sumThick = 0;
    let prevAge = -1;
    let prevDepthBot = 0;
    for (const iv of arcCore.intervals) {
      expect(iv.thicknessKm).toBeGreaterThan(0);
      expect(iv.depthBottomKm).toBeGreaterThanOrEqual(iv.depthTopKm);
      expect(iv.depthTopKm).toBeGreaterThanOrEqual(prevDepthBot - 1e-3);
      expect(iv.radiometricAgeMa).toBeGreaterThan(prevAge);
      prevAge = iv.radiometricAgeMa;
      prevDepthBot = iv.depthBottomKm;
      sumThick += iv.thicknessKm;
    }

    // Total core thickness matches surface elevation down to BASE_DEPTH_KM
    expect(Math.abs(sumThick - arcCore.totalCoreDepthKm)).toBeLessThan(0.08);
    expect(arcCore.magmaInterceptDepthKm).not.toBeNull();
    expect(arcCore.slabInterceptRangeKm).not.toBeNull();
    expect(arcCore.intervals.some((iv) => iv.fossilMarker !== null)).toBe(true);

    // Submarine borehole west of trench detects water depth accurately
    const trenchCore = extractBoreholeCore(pacific, -0.6, 0.0, 0);
    expect(trenchCore.isSubmarine).toBe(true);
    expect(trenchCore.waterDepthKm).toBeGreaterThan(2.0);
  });

  it('maintains strict ocean-volume and coastline monotonicity across the eustatic sea-level & glaciation range (-140 m to +80 m)', () => {
    const levels = [-140, -70, 0, 40, 80];
    for (const preset of PRESET_LIST) {
      const state = simulateSnapshot(preset.id, preset.defaultSeed, 0, 64);
      const metrics = levels.map((m) => computeSeaLevelMetrics(state, m));

      for (let i = 1; i < metrics.length; i++) {
        // Rising eustatic sea level monotonically increases ocean fraction & ocean water volume
        expect(metrics[i].oceanFraction).toBeGreaterThanOrEqual(metrics[i - 1].oceanFraction);
        expect(metrics[i].landFraction).toBeLessThanOrEqual(metrics[i - 1].landFraction);
        if (metrics[i].oceanFraction > 0) {
          expect(metrics[i].oceanVolumeUnits).toBeGreaterThan(metrics[i - 1].oceanVolumeUnits);
        }
        // Warmer greenhouse climate monotonically reduces glacial ice/snow cover
        expect(metrics[i].glacialFraction).toBeLessThanOrEqual(metrics[i - 1].glacialFraction + 1e-6);
      }
      // Ice Age (-140 m) must show measurably higher glacial cover than Greenhouse (+80 m) on mountain presets
      if (preset.id === 'himalayan-collision' || preset.id === 'pacific-subduction') {
        expect(metrics[0].glacialFraction).toBeGreaterThan(metrics[metrics.length - 1].glacialFraction);
      }
    }
  });

  it('generates deterministic Wadati-Benioff seismic hypocenters whose depth correlates strongly with slab subduction distance', () => {
    const pacific = simulateSnapshot('pacific-subduction', 7319, 0, 64);
    const eventsA = generateSeismicHypocenters(pacific, 90);
    const eventsB = generateSeismicHypocenters(pacific, 90);

    // Bit-identical deterministic event generation
    expect(eventsA.length).toBeGreaterThan(20);
    expect(eventsA).toEqual(eventsB);

    const benioff = eventsA.filter((e) => e.zoneType === 'subduction');
    expect(benioff.length).toBeGreaterThan(10);

    // Pearson correlation between eastward distance (x) and hypocenter depth below surface must be strongly positive
    let meanX = 0;
    let meanD = 0;
    for (const e of benioff) {
      meanX += e.x;
      meanD += e.depthBelowSurfaceKm;
    }
    meanX /= benioff.length;
    meanD /= benioff.length;

    let cov = 0;
    let varX = 0;
    let varD = 0;
    for (const e of benioff) {
      const dx = e.x - meanX;
      const dd = e.depthBelowSurfaceKm - meanD;
      cov += dx * dd;
      varX += dx * dx;
      varD += dd * dd;
    }
    const corr = cov / Math.sqrt(Math.max(1e-9, varX * varD));
    expect(corr).toBeGreaterThan(0.75);

    // Every hypocenter stays physically underground and within valid magnitude bounds
    for (const e of eventsA) {
      expect(e.depthBelowSurfaceKm).toBeGreaterThan(0);
      expect(e.elevationKm).toBeGreaterThanOrEqual(BASE_DEPTH_KM);
      expect(e.magnitude).toBeGreaterThanOrEqual(3.8);
      expect(e.magnitude).toBeLessThanOrEqual(8.9);
    }
  });

  it('M09: enforces strict hydraulic erosion sediment mass conservation, canyon incision, alluvial delta formation, stratigraphic conservation, and clean relief reset', () => {
    const base = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const working = cloneGeologicalState(base);
    const erosion = createHydraulicErosionState(working);

    let totalTraces = 0;
    for (let step = 0; step < 12; step++) {
      const res = stepHydraulicErosion(working, erosion, 50, 0);
      totalTraces += res.traces.length;
    }

    const t = erosion.telemetry;
    expect(t.totalDroplets).toBeGreaterThan(400);
    expect(totalTraces).toBeGreaterThan(200);
    expect(t.erodedVolumeKm3).toBeGreaterThan(10);
    expect(t.depositedVolumeKm3).toBeGreaterThan(5);
    expect(t.maxCanyonDepthKm).toBeGreaterThan(0.05);
    expect(t.deltaCells).toBeGreaterThan(0);

    // Exact mass conservation: eroded volume === deposited + coastal/boundary outflow
    const massErr = Math.abs(t.erodedVolumeKm3 - (t.depositedVolumeKm3 + t.outflowVolumeKm3));
    expect(massErr).toBeLessThan(1e-3);

    // Every eroded cell still satisfies strict stratigraphic column height conservation
    let maxColErr = 0;
    for (let i = 0; i < working.elevation.length; i++) {
      let sum = 0;
      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        expect(working.layerThickness[k][i]).toBeGreaterThanOrEqual(0);
        sum += working.layerThickness[k][i];
      }
      maxColErr = Math.max(maxColErr, Math.abs(sum - (working.elevation[i] - BASE_DEPTH_KM)));
    }
    expect(maxColErr).toBeLessThan(1e-3);

    // Reset Relief restores exact untouched snapshot relief & zeroes telemetry
    resetHydraulicErosion(working, erosion);
    expect(erosion.telemetry.erodedVolumeKm3).toBe(0);
    expect(erosion.telemetry.maxCanyonDepthKm).toBe(0);
    for (let i = 0; i < working.elevation.length; i++) {
      expect(working.elevation[i]).toBe(base.elevation[i]);
    }
  });

  it('M11: samples consistent perpendicular dual-slice fence diagram walls agreeing at the exact (fenceX, fenceZ) intersection', () => {
    const state = simulateSnapshot('pacific-subduction', 7319, 0, 64);
    const coords: [number, number][] = [
      [0.0, 0.0],
      [-0.35, 0.28],
      [0.42, -0.45],
    ];

    for (const [fx, fz] of coords) {
      const dual = sampleDualFenceProfiles(state, fx, fz, 192);
      expect(dual.profileZ.startX).toBe(-1);
      expect(dual.profileZ.endX).toBe(1);
      expect(dual.profileZ.startZ).toBeCloseTo(fz, 5);
      expect(dual.profileX.startZ).toBe(-1);
      expect(dual.profileX.endZ).toBe(1);
      expect(dual.profileX.startX).toBeCloseTo(fx, 5);

      const trueElev = sampleBilinear(state.elevation, state.gridSize, fx, fz);
      expect(Math.abs(dual.intersectionZ.x - fx)).toBeLessThan(1e-4);
      expect(Math.abs(dual.intersectionZ.z - fz)).toBeLessThan(1e-4);
      expect(Math.abs(dual.intersectionX.x - fx)).toBeLessThan(1e-4);
      expect(Math.abs(dual.intersectionX.z - fz)).toBeLessThan(1e-4);

      expect(Math.abs(dual.intersectionZ.elevation - trueElev)).toBeLessThan(0.02);
      expect(Math.abs(dual.intersectionX.elevation - trueElev)).toBeLessThan(0.02);
      expect(Math.abs(dual.intersectionZ.elevation - dual.intersectionX.elevation)).toBeLessThan(0.02);

      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        expect(
          Math.abs(dual.intersectionZ.layerTops[k] - dual.intersectionX.layerTops[k])
        ).toBeLessThan(0.03);
      }
    }
  });

  it('M13: discovers deterministic paleontological fossil horizons with accurate alpine uplift calculations for uplifted marine ammonites and crinoids', () => {
    const himalaya = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const sitesA = discoverFossilSites(himalaya, 8);
    const sitesB = discoverFossilSites(himalaya, 8);

    expect(sitesA.length).toBeGreaterThanOrEqual(4);
    expect(sitesA).toEqual(sitesB);

    // Must discover marine ammonites & crinoids uplifted thousands of meters onto alpine peaks
    const marineAlpine = sitesA.filter(
      (s) => (s.taxon === 'ammonite' || s.taxon === 'crinoid') && s.upliftMeters > 2000
    );
    expect(marineAlpine.length).toBeGreaterThanOrEqual(2);

    // Verify uplift math, marine depositional depth (< 0), burial depth, and spatial separation
    for (let i = 0; i < sitesA.length; i++) {
      const s = sitesA[i];
      expect(s.depositionalDepthM).toBeLessThan(0);
      expect(s.upliftMeters).toBe(Math.round(s.horizonElevationKm * 1000 - s.depositionalDepthM));
      expect(s.burialDepthKm).toBeGreaterThanOrEqual(0);
      expect(s.horizonElevationKm).toBeLessThanOrEqual(s.surfaceElevationKm + 1e-5);
      expect(s.ageMa).toBeGreaterThan(100);

      for (let j = i + 1; j < sitesA.length; j++) {
        const dist = Math.hypot(s.x - sitesA[j].x, s.z - sitesA[j].z);
        expect(dist).toBeGreaterThanOrEqual(0.27);
      }
    }
  });

  it('M15: maps flat diorama coordinates smoothly onto a curved planetary spherical shell with exact radial shell continuity and invertible projection', () => {
    const testPoints: [number, number, number][] = [
      [0, 0, 0],
      [5, 0, 0],
      [-5, 2.2, 5],
      [3.5, -3.4, -4.1],
      [-2.1, -1.2, 4.8],
    ];

    // Curvature = 0 is exact identity
    for (const [wx, wy, wz] of testPoints) {
      const flat = mapDioramaToSpherical(wx, wy, wz, 0);
      expect(flat.x).toBe(wx);
      expect(flat.y).toBe(wy);
      expect(flat.z).toBe(wz);
    }

    // Smooth continuity as curvature -> 0+ (no discontinuity at transition)
    for (const [wx, wy, wz] of testPoints) {
      const tiny = mapDioramaToSpherical(wx, wy, wz, 1e-4);
      expect(Math.hypot(tiny.x - wx, tiny.y - wy, tiny.z - wz)).toBeLessThan(0.01);
    }

    // Exact spherical shell radial distance r = R + wy and exact round-trip inversion across curvatures
    for (const c of [0.15, 0.5, 1.0]) {
      const R = SPHERICAL_MIN_RADIUS / c;
      for (const [wx, wy, wz] of testPoints) {
        const mapped = mapDioramaToSpherical(wx, wy, wz, c);
        const radialDist = Math.hypot(mapped.x, mapped.y + R, mapped.z);
        expect(radialDist).toBeCloseTo(R + wy, 5);

        const inv = unmapSphericalToDiorama(mapped.x, mapped.y, mapped.z, c);
        expect(inv.x).toBeCloseTo(wx, 4);
        expect(inv.y).toBeCloseTo(wy, 4);
        expect(inv.z).toBeCloseTo(wz, 4);

        const up = sphericalUpNormal(wx, wz, c);
        const upLen = Math.hypot(up.x, up.y, up.z);
        expect(upLen).toBeCloseTo(1, 6);
      }
    }
  });

  it('M16: computes 3D atmospheric jetstream ribbons that arc smoothly over mountain ridges with adiabatic cooling, windward condensation, and dry leeward Foehn descent', () => {
    const himalaya = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const ribbonsA = computeAtmosphericRibbons(himalaya, 12, 56, 0);
    const ribbonsB = computeAtmosphericRibbons(himalaya, 12, 56, 0);

    // Deterministic output
    expect(ribbonsA.length).toBeGreaterThanOrEqual(8);
    expect(ribbonsA).toEqual(ribbonsB);

    let maxPeakAlt = -Infinity;
    let maxWindwardCond = 0;
    let windwardRhSum = 0;
    let windwardRhCount = 0;
    let leewardRhSum = 0;
    let leewardRhCount = 0;
    let sawOrographicCloud = false;
    let sawFoehnDescent = false;

    for (const r of ribbonsA) {
      expect(r.points.length).toBe(56);
      let ribbonPeakIdx = 0;
      for (let i = 0; i < r.points.length; i++) {
        const pt = r.points[i];
        // Every ribbon point maintains strictly positive vertical clearance above terrain and sea level
        expect(pt.altitudeKm).toBeGreaterThan(Math.max(0, pt.terrainElevationKm) + 0.5);
        expect(pt.relativeHumidity).toBeGreaterThanOrEqual(0.08);
        expect(pt.relativeHumidity).toBeLessThanOrEqual(1.0);
        expect(Number.isFinite(pt.temperatureC)).toBe(true);
        if (pt.altitudeKm > r.points[ribbonPeakIdx].altitudeKm) ribbonPeakIdx = i;
        if (pt.altitudeKm > maxPeakAlt) maxPeakAlt = pt.altitudeKm;
        if (pt.condensation > maxWindwardCond) maxWindwardCond = pt.condensation;
        if (pt.regime === 'orographic-cloud') sawOrographicCloud = true;
        if (pt.regime === 'foehn-descent') sawFoehnDescent = true;

        // Verify color mapping produces valid RGB in [0..1]
        const [cr, cg, cb] = atmosphericRibbonColor(pt);
        expect(cr).toBeGreaterThanOrEqual(0);
        expect(cr).toBeLessThanOrEqual(1);
        expect(cg).toBeGreaterThanOrEqual(0);
        expect(cg).toBeLessThanOrEqual(1);
        expect(cb).toBeGreaterThanOrEqual(0);
        expect(cb).toBeLessThanOrEqual(1);
      }

      // Windward inflow (first third) vs leeward rain-shadow (last third)
      for (let i = 2; i < Math.floor(r.points.length * 0.35); i++) {
        windwardRhSum += r.points[i].relativeHumidity;
        windwardRhCount++;
      }
      for (let i = Math.floor(r.points.length * 0.72); i < r.points.length - 1; i++) {
        leewardRhSum += r.points[i].relativeHumidity;
        leewardRhCount++;
      }

      // Adiabatic cooling: ridge crest parcel temperature is colder than windward starting parcel
      if (r.points[ribbonPeakIdx].altitudeKm - r.points[0].altitudeKm > 2.0) {
        expect(r.points[ribbonPeakIdx].temperatureC).toBeLessThan(r.points[0].temperatureC - 6.0);
      }
    }

    // Streamlines genuinely arc skyward over the 6+ km Himalayan range
    expect(maxPeakAlt).toBeGreaterThan(6.0);
    expect(maxWindwardCond).toBeGreaterThan(0.5);
    expect(sawOrographicCloud).toBe(true);
    expect(sawFoehnDescent).toBe(true);
    // Windward air is significantly more humid than leeward rain-shadow air
    expect(windwardRhSum / windwardRhCount).toBeGreaterThan((leewardRhSum / leewardRhCount) + 0.12);

    // Color ramp check: saturated oceanic vapor is blue-dominant, dry Foehn is warm amber/red-dominant
    const [bR, , bB] = atmosphericRibbonColor({
      t: 0.1,
      x: 0,
      z: 0.8,
      terrainElevationKm: -1,
      altitudeKm: 1.2,
      temperatureC: 18,
      relativeHumidity: 0.92,
      condensation: 0.05,
      regime: 'oceanic-vapor',
    });
    const [fR, , fB] = atmosphericRibbonColor({
      t: 0.85,
      x: 0,
      z: -0.7,
      terrainElevationKm: 2.0,
      altitudeKm: 3.1,
      temperatureC: 16,
      relativeHumidity: 0.22,
      condensation: 0.02,
      regime: 'foehn-descent',
    });
    expect(bB).toBeGreaterThan(bR + 0.5);
    expect(fR).toBeGreaterThan(fB + 0.5);
  });

  it('M17: generates well-formed standalone XML Vector SVG Cross-Section Plates with all stratigraphic layers, axes, magma/slab contours, rainfall curve, datum, fossils, and legend', () => {
    const pacific = simulateSnapshot('pacific-subduction', 7319, 0, 64);
    const preset = PRESETS['pacific-subduction'];
    const slice: SliceConfig = { mode: 'z', position: 0.0, azimuthDeg: 90, cornerX: 0, cornerZ: 0 };
    const profile = sampleCrossSection(pacific, slice, 160);
    const fossils = discoverFossilSites(pacific, 8);

    const svg = generateCrossSectionSvgPlate({
      preset,
      epoch: pacific.epoch,
      ageMa: pacific.ageMa,
      seed: pacific.seed,
      profile,
      slice,
      showOcean: true,
      seaLevelMeters: 0,
      verticalExaggeration: 1.35,
      fossilSites: fossils,
    });

    // Well-formed XML header & root SVG
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg.trim().endsWith('</svg>')).toBe(true);

    // Balanced XML tag stack check (verifies no unclosed/mismatched elements)
    const stripped = svg.replace(/<\?xml[\s\S]*?\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
    const tagRegex = /<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*?)?(\/?)>/g;
    const stack: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(stripped)) !== null) {
      const full = match[0];
      const tagName = match[1];
      const selfClosing = match[2] === '/';
      if (full.startsWith('</')) {
        expect(stack.pop()).toBe(tagName);
      } else if (!selfClosing) {
        stack.push(tagName);
      }
    }
    expect(stack.length).toBe(0);

    // Required geological plate annotations & geometry groups
    expect(svg).toContain(preset.name.replace(/&/g, '&amp;'));
    expect(svg).toContain('0 Ma (Present)');
    expect(svg).toContain('id="elevation-axis"');
    expect(svg).toContain('id="distance-axis"');
    expect(svg).toContain('id="sea-level-datum"');
    expect(svg).toContain('id="rainfall-curve"');
    expect(svg).toContain('id="subducting-slab-contours"');
    expect(svg).toContain('id="magma-plume-contours"');
    expect(svg).toContain('id="fossil-markers"');
    expect(svg).toContain('id="lithology-legend"');
    expect(svg).toContain('ELEVATION / DEPTH (km)');

    // Every single one of the 7 stratigraphic layers is rendered & listed in the legend
    for (const meta of STRATA_META) {
      expect(svg).toContain(`id="layer-${meta.key}"`);
      expect(svg).toContain(meta.name.replace(/&/g, '&amp;'));
    }
  });

  it('M19: computes exact dip/strike compass geometry on flat, tilted, and folded strata with accurate anticline/syncline curvature sign and wavelength recovery', () => {
    const base = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const N = base.gridSize;

    // Helper to synthesize a clean controlled bedding horizon H(xKm, zKm)
    const makeSyntheticState = (horizonFn: (xKm: number, zKm: number) => number) => {
      const st = cloneGeologicalState(base);
      const halfKm = STRUCTURAL_DOMAIN_KM * 0.5;
      for (let iz = 0; iz < N; iz++) {
        const z = (iz / (N - 1)) * 2 - 1;
        for (let ix = 0; ix < N; ix++) {
          const x = (ix / (N - 1)) * 2 - 1;
          const idx = iz * N + ix;
          const hTarget = horizonFn(x * halfKm, z * halfKm);
          // Place Sandstone–Limestone contact (layer 0..3 top) at hTarget, with 2.0 km overburden above
          const elev = hTarget + 2.0;
          st.elevation[idx] = elev;
          st.layerThickness[1][idx] = 1.0;
          st.layerThickness[2][idx] = 2.0;
          st.layerThickness[3][idx] = 1.0;
          st.layerThickness[4][idx] = 1.0;
          st.layerThickness[5][idx] = 0.6;
          st.layerThickness[6][idx] = 0.4;
          st.faultSlip[idx] = 0;
          st.strain[idx] = 0;
          normalizeStratigraphicColumn(st.layerThickness, idx, elev);
        }
      }
      return st;
    };

    // 1. Flat horizontal strata -> exact 0° dip & Horizontal Strata classification
    const flatState = makeSyntheticState(() => 0.0);
    const flatRes = analyzeStructureAt(flatState, 0.0, 0.0);
    expect(flatRes.dipAngleDeg).toBeCloseTo(0, 3);
    expect(flatRes.foldClass).toBe('Horizontal Strata');
    expect(flatRes.foldWavelengthKm).toBeNull();
    expect(flatRes.faultThrow.sense).toBe('none');

    // 2. Uniformly tilted monocline dipping 45° due East (+X): H(x) = -x (slope = -1)
    // Right-hand rule: down-dip = 90° (E) => strike = 0° (N)
    const tiltedState = makeSyntheticState((xKm) => -xKm * 0.25); // 14.04° dip to keep within elevation bounds
    const tiltedRes = analyzeStructureAt(tiltedState, 0.0, 0.0);
    expect(tiltedRes.dipAngleDeg).toBeCloseTo((Math.atan(0.25) * 180) / Math.PI, 1);
    expect(tiltedRes.dipDirectionDeg).toBeCloseTo(90, 1);
    expect(tiltedRes.strikeAzimuthDeg).toBeCloseTo(0, 1);
    expect(tiltedRes.foldClass).toBe('Monocline Limb');

    // 3. Harmonic folded anticline/syncline wave: H(xKm) = 2.4 * cos(2*pi*xKm / 12)
    // Crest at xKm = 0 (Anticline, curvature < 0), Trough at xKm = 6 (Syncline, curvature > 0),
    // Steep Monocline Limb at xKm = 3 (dip = atan(2.4 * 2*pi / 12) ≈ 51.5°), wavelength = 12 km!
    const lambdaKm = 12.0;
    const foldedState = makeSyntheticState((xKm) => 2.4 * Math.cos((2 * Math.PI * xKm) / lambdaKm));

    const crest = analyzeStructureAt(foldedState, 0.0, 0.0);
    expect(crest.foldClass).toBe('Anticline Crest');
    expect(crest.curvature).toBeLessThan(-0.15);
    expect(crest.dipAngleDeg).toBeLessThan(3.0);
    expect(crest.foldWavelengthKm).not.toBeNull();
    expect(Math.abs(crest.foldWavelengthKm! - lambdaKm)).toBeLessThan(1.5);

    const trough = analyzeStructureAt(foldedState, 6.0 / (STRUCTURAL_DOMAIN_KM * 0.5), 0.0);
    expect(trough.foldClass).toBe('Syncline Trough');
    expect(trough.curvature).toBeGreaterThan(0.15);
    expect(trough.dipAngleDeg).toBeLessThan(3.0);

    const limb = analyzeStructureAt(foldedState, 3.0 / (STRUCTURAL_DOMAIN_KM * 0.5), 0.0);
    expect(limb.dipAngleDeg).toBeGreaterThan(42);
    expect(limb.dipDirectionDeg).toBeCloseTo(90, 2);
    expect(limb.foldClass).toBe('Monocline Limb');

    // 4. Real Himalayan orogenic collision belt exhibits steep folded dips & thrust fault throw + valid rosette SVG
    let maxRealDip = 0;
    let sawThrust = false;
    for (let z = -0.35; z <= 0.35; z += 0.05) {
      const r = analyzeStructureAt(base, 0.0, z);
      if (r.dipAngleDeg > maxRealDip) maxRealDip = r.dipAngleDeg;
      if (r.faultThrow.sense === 'thrust' && r.faultThrow.verticalKm > 0.1) sawThrust = true;
    }
    expect(maxRealDip).toBeGreaterThan(15);
    expect(sawThrust).toBe(true);

    const rosetteSvg = renderDipStrikeCompassSvg(limb, 48);
    expect(rosetteSvg).toContain('<svg');
    expect(rosetteSvg).toContain('</svg>');
    expect(rosetteSvg).toContain('>N<');
  });

  it('M14: compiles custom painted tectonic sketches across 500 Ma -> 0 Ma with deterministic reproducibility and strict stratigraphic conservation', () => {
    const sketchA = randomizeSketch(8421, 48);
    const sketchB = randomizeSketch(8421, 48);
    expect(sketchA.craton).toEqual(sketchB.craton);
    expect(sketchA.trench).toEqual(sketchB.trench);
    expect(sketchA.hotspot).toEqual(sketchB.hotspot);
    expect(sketchA.rift).toEqual(sketchB.rift);

    const summary = summarizeSketch(sketchA);
    expect(summary.hasFeatures).toBe(true);
    expect(summary.cratonPct).toBeGreaterThan(10);
    expect(summary.trenchCells).toBeGreaterThan(5);
    expect(summary.hotspotCells).toBeGreaterThan(3);
    expect(summary.riftCells).toBeGreaterThan(3);

    const timeline = compileSketchTimeline(sketchA, 48, 100);
    expect(timeline.preset.id).toBe('custom-sketch');
    expect(timeline.snapshots[0].ageMa).toBe(500);
    expect(timeline.snapshots[timeline.snapshots.length - 1].ageMa).toBe(0);

    let worstErr = 0;
    let outOfBounds = 0;
    let nonFinite = 0;
    for (const snap of timeline.snapshots) {
      const count = snap.gridSize * snap.gridSize;
      for (let i = 0; i < count; i++) {
        const elev = snap.elevation[i];
        if (!Number.isFinite(elev)) nonFinite++;
        if (elev < MIN_ELEVATION_KM || elev > MAX_ELEVATION_KM) outOfBounds++;
        let sum = 0;
        for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
          const th = snap.layerThickness[k][i];
          if (!Number.isFinite(th) || th < 0) nonFinite++;
          sum += th;
        }
        worstErr = Math.max(worstErr, Math.abs(sum - (elev - BASE_DEPTH_KM)));
      }
    }
    expect(nonFinite).toBe(0);
    expect(outOfBounds).toBe(0);
    expect(worstErr).toBeLessThan(1e-3);

    // Clearing sketch zeroes every layer cleanly
    clearSketch(sketchB);
    expect(summarizeSketch(sketchB).hasFeatures).toBe(false);
  });

  it('M14: translates each painted tectonic brush (craton, trench, hotspot, rift, wind) into causal 3D geology, slabs, magma diapirs, seismic zones, fossils, and rain shadows', () => {
    const sketch = createEmptySketch(48, 6401, 'Causal Test World');

    // Paint thick continental craton on the eastern half (x in [0.05..0.85])
    for (let z = -0.75; z <= 0.75; z += 0.14) {
      paintSketchBrush(sketch, 'craton', 0.25, z, 0.34, 0.9);
      paintSketchBrush(sketch, 'craton', 0.62, z, 0.34, 0.9);
    }
    // Paint N-S oceanic subduction trench offshore at x = -0.32
    for (let z = -0.75; z <= 0.75; z += 0.12) {
      paintSketchBrush(sketch, 'trench', -0.32, z, 0.14, 0.9, 1.0, 0.0);
    }
    // Paint intraplate mantle hotspot in SW ocean at (-0.72, 0.45)
    paintSketchBrush(sketch, 'hotspot', -0.72, 0.45, 0.2, 1.0);
    // Paint continental rift zone in far eastern craton at x = 0.68, z = -0.1..0.4
    for (let z = -0.3; z <= 0.4; z += 0.12) {
      paintSketchBrush(sketch, 'rift', 0.68, z, 0.12, 0.9);
    }
    // Paint westerly prevailing wind vector (+X)
    paintSketchBrush(sketch, 'wind', 0, 0, 0.2, 1.0, 1.0, 0.0);
    expect(sketch.windX).toBeCloseTo(1.0, 4);
    expect(sketch.windZ).toBeCloseTo(0.0, 4);

    const early = compileSketchSnapshot(sketch, 500, 64);
    const modern = compileSketchSnapshot(sketch, 0, 64);

    // 1. Painted trench creates abyssal depth & plunging cold slab beneath overriding craton
    const trenchProbe = probeState(modern, -0.32, 0.0);
    const arcProbe = probeState(modern, 0.0, 0.0);
    expect(trenchProbe.elevationKm).toBeLessThan(-3.5);
    expect(arcProbe.elevationKm).toBeGreaterThan(2.0);
    expect(modern.stats.maxElevationKm).toBeGreaterThan(early.stats.maxElevationKm + 1.5);

    const ewSlice: SliceConfig = { mode: 'z', position: 0, azimuthDeg: 90, cornerX: 0, cornerZ: 0 };
    const profile = sampleCrossSection(modern, ewSlice, 128);
    const slabSamples = profile.samples.filter((s) => s.slabThickness > 0.4 && s.slabTop > BASE_DEPTH_KM + 0.5);
    expect(slabSamples.length).toBeGreaterThan(10);
    expect(slabSamples[slabSamples.length - 1].slabTop).toBeLessThan(slabSamples[0].slabTop - 1.5);

    // 2. Painted mantle hotspot produces shallow magma diapir & volcanic activity
    const hotspotProbe = probeState(modern, -0.72, 0.45);
    expect(hotspotProbe.magmaDepthKm).not.toBeNull();
    expect(hotspotProbe.volcanism).toBeGreaterThan(0.25);

    // 3. Painted rift creates negative extensional strain & thinned granite vs intact craton
    const riftProbe = probeState(modern, 0.68, 0.05);
    const cratonProbe = probeState(modern, 0.32, -0.35);
    expect(riftProbe.strain).toBeLessThan(-0.3);
    expect(riftProbe.layerThicknesses[2]).toBeLessThan(cratonProbe.layerThicknesses[2] * 0.85);

    // 4. Painted westerly wind drives windward precipitation & leeward rain shadow across cordillera
    const windwardRain = probeState(modern, -0.08, 0.0).precipitationMm;
    const leewardRain = probeState(modern, 0.48, 0.0).precipitationMm;
    expect(windwardRain).toBeGreaterThan(leewardRain * 1.4);

    // 5. Downstream seismic hypocenters & paleontological fossil sites work seamlessly on sketched worlds
    expect(generateSeismicHypocenters(modern, 60).length).toBeGreaterThan(15);
    expect(discoverFossilSites(modern, 6).length).toBeGreaterThanOrEqual(2);
  });

  it('M18: provides bounded, smoothly choreographed multi-chapter museum tours for every preset including custom sketches', () => {
    const allPresetIds: PresetId[] = [
      'himalayan-collision',
      'pacific-subduction',
      'east-african-rift',
      'supercontinent-breakup',
      'custom-sketch',
    ];

    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5, 6);
    expect(easeInOutCubic(1)).toBe(1);

    // Shortest-path angle interpolation across +/- PI wraparound
    const wrappedMid = interpolateAngleShortest(Math.PI - 0.2, -Math.PI + 0.2, 0.5);
    expect(Math.abs(Math.sin(wrappedMid))).toBeLessThan(1e-5);

    for (const presetId of allPresetIds) {
      const tour = getTourForPreset(presetId);
      expect(tour.presetId).toBe(presetId);
      expect(PRESET_TOURS[presetId]).toBeDefined();
      expect(tour.chapters.length).toBeGreaterThanOrEqual(4);
      expect(tour.chapters.length).toBeLessThanOrEqual(5);

      // Starts near 500 Ma and finishes at 0 Ma (Present)
      expect(tour.chapters[0].startAgeMa).toBe(500);
      expect(tour.chapters[tour.chapters.length - 1].endAgeMa).toBe(0);

      for (let c = 0; c < tour.chapters.length; c++) {
        const ch = tour.chapters[c];
        expect(ch.title.length).toBeGreaterThan(5);
        expect(ch.narration.length).toBeGreaterThan(20);
        expect(ch.durationSec).toBeGreaterThanOrEqual(5);
        expect(ch.endAgeMa).toBeLessThanOrEqual(ch.startAgeMa);

        const startFrame = sampleTourFrame(tour, c, 0);
        const midFrame = sampleTourFrame(tour, c, 0.5);
        const endFrame = sampleTourFrame(tour, c, 1);

        expect(startFrame.ageMa).toBeCloseTo(ch.startAgeMa, 4);
        expect(endFrame.ageMa).toBeCloseTo(ch.endAgeMa, 4);
        expect(midFrame.ageMa).toBeGreaterThanOrEqual(ch.endAgeMa - 1e-4);
        expect(midFrame.ageMa).toBeLessThanOrEqual(ch.startAgeMa + 1e-4);

        for (const f of [startFrame, midFrame, endFrame]) {
          expect(Number.isFinite(f.ageMa)).toBe(true);
          expect(f.ageMa).toBeGreaterThanOrEqual(0);
          expect(f.ageMa).toBeLessThanOrEqual(500);
          expect(f.slice.position).toBeGreaterThanOrEqual(-0.92);
          expect(f.slice.position).toBeLessThanOrEqual(0.92);
          expect(f.planetaryCurvature).toBeGreaterThanOrEqual(0);
          expect(f.planetaryCurvature).toBeLessThanOrEqual(1);
          expect(f.camera.polarRad).toBeGreaterThanOrEqual(TOUR_MIN_POLAR_RAD);
          expect(f.camera.polarRad).toBeLessThanOrEqual(TOUR_MAX_POLAR_RAD);
          expect(f.camera.distance).toBeGreaterThanOrEqual(TOUR_MIN_DISTANCE);
          expect(f.camera.distance).toBeLessThanOrEqual(TOUR_MAX_DISTANCE);
        }
      }
    }
  });

  it('M20: tracks rolling frame-time telemetry, p95 latency, FPS budget classification, and triangle formatting accurately', () => {
    const tracker = new PerformanceTelemetryTracker(30);
    expect(tracker.getMetrics().sampleCount).toBe(0);
    expect(tracker.getMetrics().budgetStatus).toBe('optimal');

    // Record 35 smooth 60 FPS frames (16ms) + 2 occasional spikes (28ms)
    for (let i = 0; i < 35; i++) {
      const ms = i === 10 || i === 25 ? 28 : 16;
      tracker.recordFrame(ms, { drawCalls: 18, triangles: 48250, gridSize: 96, horizonCount: 7 });
    }
    const opt = tracker.getMetrics();
    expect(opt.sampleCount).toBe(30); // capped to ring-buffer capacity
    expect(opt.fps).toBeGreaterThan(50);
    expect(opt.budgetStatus).toBe('optimal');
    expect(opt.p95FrameTimeMs).toBeGreaterThanOrEqual(16);
    expect(opt.p95FrameTimeMs).toBeLessThanOrEqual(28);
    expect(opt.render.drawCalls).toBe(18);
    expect(opt.render.triangles).toBe(48250);
    expect(formatTriangleCount(48250)).toBe('48.3k');
    expect(formatTriangleCount(1_250_000)).toBe('1.25M');
    expect(formatTriangleCount(840)).toBe('840');

    // Heavy frame load transitions cleanly to 'heavy' budget status
    tracker.reset();
    expect(tracker.getMetrics().sampleCount).toBe(0);
    for (let i = 0; i < 20; i++) {
      tracker.recordFrame(45);
    }
    const heavy = tracker.getMetrics();
    expect(heavy.fps).toBeLessThan(30);
    expect(heavy.budgetStatus).toBe('heavy');
  });

  it('M20: satisfies deterministic simulation step timing & interactive performance budget invariants', () => {
    const t0 = performance.now();
    const state96 = simulateSnapshot('himalayan-collision', 4201, 0, 96);
    const snapMs = performance.now() - t0;

    const t1 = performance.now();
    const profile = sampleCrossSection(
      state96,
      { mode: 'azimuth', position: 0.05, azimuthDeg: 35, cornerX: 0, cornerZ: 0 },
      256
    );
    const sliceMs = performance.now() - t1;

    const t2 = performance.now();
    const structure = analyzeStructureAt(state96, 0.05, -0.05);
    const structMs = performance.now() - t2;

    const starter = createStarterSketch(48, 6401);
    const t3 = performance.now();
    const customState96 = compileSketchSnapshot(starter, 0, 96);
    const customMs = performance.now() - t3;

    // Verify correctness alongside generous CI-safe interactive latency bounds
    expect(state96.elevation.length).toBe(96 * 96);
    expect(profile.samples.length).toBe(256);
    expect(Number.isFinite(structure.dipAngleDeg)).toBe(true);
    expect(customState96.elevation.length).toBe(96 * 96);

    expect(snapMs).toBeLessThan(1500);
    expect(sliceMs).toBeLessThan(200);
    expect(structMs).toBeLessThan(100);
    expect(customMs).toBeLessThan(2000);
  });

  it('Wave 4 Perf: reuses pre-allocated Float32Array buffers in sampleTimeline, copyGeologicalStateInto, and reinitHydraulicErosionState with exact fidelity', () => {
    const timeline = simulateTimeline('himalayan-collision', 4201, 48, 50);
    const freshA = sampleTimeline(timeline, 173);
    const reuseBuf = cloneGeologicalState(freshA);
    const origElevRef = reuseBuf.elevation;
    const origLayer0Ref = reuseBuf.layerThickness[0];

    const sampled1 = sampleTimeline(timeline, 173, reuseBuf);
    expect(sampled1).toBe(reuseBuf);
    expect(sampled1.elevation).toBe(origElevRef);
    expect(sampled1.layerThickness[0]).toBe(origLayer0Ref);

    // Exact match against freshly allocated sample
    for (let i = 0; i < freshA.elevation.length; i += 7) {
      expect(sampled1.elevation[i]).toBeCloseTo(freshA.elevation[i], 5);
      expect(sampled1.precipitation[i]).toBeCloseTo(freshA.precipitation[i], 4);
    }

    // Subsequent step at another age reuses the exact same buffers
    const freshB = sampleTimeline(timeline, 62);
    const sampled2 = sampleTimeline(timeline, 62, reuseBuf);
    expect(sampled2.elevation).toBe(origElevRef);
    expect(sampled2.ageMa).toBeCloseTo(62, 5);
    expect(sampled2.elevation[500]).toBeCloseTo(freshB.elevation[500], 5);

    // copyGeologicalStateInto & reinitHydraulicErosionState preserve buffer identity
    const dst = cloneGeologicalState(freshA);
    const dstElevRef = dst.elevation;
    const copied = copyGeologicalStateInto(freshB, dst);
    expect(copied.elevation).toBe(dstElevRef);
    expect(copied.elevation[500]).toBeCloseTo(freshB.elevation[500], 5);

    const erosion = createHydraulicErosionState(freshA);
    const baseRef = erosion.baseElevation;
    const reinited = reinitHydraulicErosionState(freshB, erosion);
    expect(reinited).toBe(erosion);
    expect(reinited.baseElevation).toBe(baseRef);
    expect(reinited.telemetry.totalDroplets).toBe(0);
  });

  it('M21: elevates geothermal heat-flow density (mW/m²) over hot plumes & divergent rifts vs cold subduction trenches and builds valid 3D mantle convection streamlines', () => {
    // 1. Pacific Subduction: volcanic arc magma plumes must have much higher heat flow than cold descending trench slab
    const sub = simulateSnapshot('pacific-subduction', 7319, 0, 64);
    const subField = computeMantleConvection(sub, 24, 28);
    expect(subField.heatFlowMwM2.length).toBe(64 * 64);
    expect(subField.streamlines.length).toBeGreaterThanOrEqual(12);

    let hotSum = 0;
    let hotCnt = 0;
    let coldSum = 0;
    let coldCnt = 0;
    for (let i = 0; i < sub.elevation.length; i++) {
      if (sub.magmaTemp[i] > 0.45 || sub.volcanism[i] > 0.35) {
        hotSum += subField.heatFlowMwM2[i];
        hotCnt++;
      }
      if (sub.slabThickness[i] > 0.5 && sub.elevation[i] < -1.5 && sub.magmaTemp[i] < 0.1) {
        coldSum += subField.heatFlowMwM2[i];
        coldCnt++;
      }
    }
    expect(hotCnt).toBeGreaterThan(5);
    expect(coldCnt).toBeGreaterThan(5);
    const meanHotPlumeMw = hotSum / hotCnt;
    const meanColdTrenchMw = coldSum / coldCnt;
    expect(meanHotPlumeMw).toBeGreaterThan(meanColdTrenchMw + 45);
    expect(meanHotPlumeMw).toBeGreaterThan(105);
    expect(meanColdTrenchMw).toBeLessThan(65);

    // 2. East African Rift: divergent rift core must show elevated geothermal heat flow over stable flanks
    const rift = simulateSnapshot('east-african-rift', 5182, 0, 64);
    const riftHeat = computeSurfaceHeatFlow(rift);
    let riftCoreSum = 0;
    let riftCoreCnt = 0;
    let stableSum = 0;
    let stableCnt = 0;
    for (let i = 0; i < rift.elevation.length; i++) {
      if (rift.strain[i] < -0.35 || rift.magmaTemp[i] > 0.4) {
        riftCoreSum += riftHeat.heatFlowMwM2[i];
        riftCoreCnt++;
      } else if (Math.abs(rift.strain[i]) < 0.08 && rift.magmaTemp[i] < 0.05) {
        stableSum += riftHeat.heatFlowMwM2[i];
        stableCnt++;
      }
    }
    expect(riftCoreCnt).toBeGreaterThan(5);
    expect(stableCnt).toBeGreaterThan(10);
    expect(riftCoreSum / riftCoreCnt).toBeGreaterThan(stableSum / stableCnt + 25);

    // 3. Streamlines stay finite, subsurface, and color ramp maps cold cyan -> warm orange -> hot crimson
    for (const line of subField.streamlines) {
      expect(line.points.length).toBeGreaterThanOrEqual(6);
      for (const pt of line.points) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.z)).toBe(true);
        expect(Number.isFinite(pt.elevationKm)).toBe(true);
        expect(pt.elevationKm).toBeGreaterThanOrEqual(BASE_DEPTH_KM);
        expect(pt.temperatureNorm).toBeGreaterThanOrEqual(0);
        expect(pt.temperatureNorm).toBeLessThanOrEqual(1);
      }
    }
    const [rHot, , bHot] = mantleConvectionColor(1.0);
    const [rCold, , bCold] = mantleConvectionColor(0.0);
    expect(rHot).toBeGreaterThan(0.9);
    expect(bCold).toBeGreaterThan(0.9);
    expect(rCold).toBeLessThan(0.3);
    expect(bHot).toBeLessThan(0.35);

    const probedHeat = sampleHeatFlowAt(sub, 0.1, 0.0, subField.heatFlowMwM2);
    expect(probedHeat).toBeGreaterThanOrEqual(20);
    expect(probedHeat).toBeLessThanOrEqual(380);
  });

  it('M22: computes exact 100%-conserving biome distributions, Ice Age glaciation expansion, and bounded 500 Ma -> 0 Ma paleoclimate curves', () => {
    const timeline = simulateTimeline('himalayan-collision', 4201, 48, 50);

    for (const seaM of [-140, 0, 80]) {
      const series = computePaleoclimateSeries(timeline, seaM);
      expect(series.points.length).toBe(timeline.snapshots.length);
      expect(series.points[0].ageMa).toBe(500);
      expect(series.points[series.points.length - 1].ageMa).toBe(0);
      expect(series.maxElevationKm).toBeGreaterThanOrEqual(1.5);

      for (let i = 0; i < series.points.length; i++) {
        const pt = series.points[i];
        if (i > 0) {
          expect(pt.ageMa).toBeLessThan(series.points[i - 1].ageMa);
        }
        expect(pt.biomes.length).toBe(6);

        let fracSum = 0;
        let pctSum = 0;
        for (const b of pt.biomes) {
          expect(b.fraction).toBeGreaterThanOrEqual(0);
          expect(b.fraction).toBeLessThanOrEqual(1);
          expect(b.percent).toBeGreaterThanOrEqual(0);
          expect(b.percent).toBeLessThanOrEqual(100);
          fracSum += b.fraction;
          pctSum += b.percent;
        }
        expect(fracSum).toBeCloseTo(1.0, 6);
        expect(pctSum).toBeCloseTo(100.0, 4);

        expect(pt.meanElevationKm).toBeGreaterThanOrEqual(0);
        expect(pt.meanElevationKm).toBeLessThanOrEqual(MAX_ELEVATION_KM);
        expect(pt.glaciationPct).toBeGreaterThanOrEqual(0);
        expect(pt.glaciationPct).toBeLessThanOrEqual(100);
        expect(pt.aridityPct).toBeGreaterThanOrEqual(0);
        expect(pt.aridityPct).toBeLessThanOrEqual(100);
      }
    }

    // Ice Age (-140 m) must produce strictly more Glacial Ice and less Ocean than Greenhouse (+80 m)
    const modern = timeline.snapshots[timeline.snapshots.length - 1];
    const iceAge = computePaleoclimateSnapshot(modern, -140);
    const greenhouse = computePaleoclimateSnapshot(modern, 80);
    expect(iceAge.glaciationPct).toBeGreaterThan(greenhouse.glaciationPct);
    expect(iceAge.oceanPct).toBeLessThan(greenhouse.oceanPct);
  });

  it('M23: computes exact D8 watersheds, monotonic Strahler stream orders (1-5), positive catchment discharge, and alpine-to-delta main stems', () => {
    const state = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const ws = analyzeWatersheds(state, 0, 6);
    const N = ws.gridSize;
    const count = N * N;

    expect(ws.basins.length).toBeGreaterThanOrEqual(2);
    expect(ws.basins.length).toBeLessThanOrEqual(6);

    // 1. Verify strict Strahler monotonicity across EVERY channel cell in the entire grid:
    //    - Downstream order never decreases
    //    - Whenever >= 2 upstream tributaries of equal order k (< 5) meet at cell d, order(d) >= k + 1
    const inMax = new Uint8Array(count);
    const inCnt = new Uint8Array(count);
    let confluenceBoostCount = 0;

    for (let u = 0; u < count; u++) {
      const ord = ws.strahlerOrder[u];
      expect(ord).toBeGreaterThanOrEqual(0);
      expect(ord).toBeLessThanOrEqual(5);
      if (ord === 0) continue;

      const d = ws.flowDir[u];
      if (d >= 0) {
        // Downstream Strahler order must be monotonically non-decreasing
        expect(ws.strahlerOrder[d]).toBeGreaterThanOrEqual(ord);
        if (ord > inMax[d]) {
          inMax[d] = ord;
          inCnt[d] = 1;
        } else if (ord === inMax[d]) {
          inCnt[d]++;
        }
      }
    }

    for (let d = 0; d < count; d++) {
      if (ws.strahlerOrder[d] > 0 && inCnt[d] >= 2 && inMax[d] < 5) {
        expect(ws.strahlerOrder[d]).toBeGreaterThanOrEqual(inMax[d] + 1);
        confluenceBoostCount++;
      }
    }
    expect(confluenceBoostCount).toBeGreaterThan(0);

    // 2. Verify every top major watershed has positive area, positive discharge, valid Strahler order, and headwater >= mouth elevation
    for (const basin of ws.basins) {
      expect(basin.areaKm2).toBeGreaterThan(0);
      expect(basin.dischargeM3s).toBeGreaterThan(0);
      expect(basin.maxStrahlerOrder).toBeGreaterThanOrEqual(1);
      expect(basin.maxStrahlerOrder).toBeLessThanOrEqual(5);
      expect(basin.mainStem.length).toBeGreaterThanOrEqual(2);
      expect(basin.headwaterElevKm).toBeGreaterThanOrEqual(basin.mouthElevKm - 1e-3);
    }
  });

  it('M23: increases Strahler stream order strictly at equal-order confluences on a controlled dendritic valley network', () => {
    // Build a deterministic synthetic terrain with two converging alpine valleys draining south into an ocean
    const base = simulateSnapshot('himalayan-collision', 4201, 0, 32);
    const N = base.gridSize;
    const synth = cloneGeologicalState(base);
    synth.precipitation.fill(1800);

    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const i = iz * N + ix;
        if (iz >= N - 2) {
          // Southern ocean coast
          synth.elevation[i] = -1.0;
          continue;
        }
        // North-to-south regional slope + twin converging V-valleys meeting at (ix=16, iz=18)
        const southSlope = (N - 2 - iz) * 0.14;
        const leftBranchX = 8 + Math.min(8, Math.max(0, (iz - 4) * 0.57));
        const rightBranchX = 24 - Math.min(8, Math.max(0, (iz - 4) * 0.57));
        const dLeft = iz < 18 ? Math.abs(ix - leftBranchX) : Math.abs(ix - 16);
        const dRight = iz < 18 ? Math.abs(ix - rightBranchX) : Math.abs(ix - 16);
        const valleyCarve = Math.min(dLeft, dRight) * 0.22;
        synth.elevation[i] = 0.25 + southSlope + valleyCarve;
      }
    }

    const ws = analyzeWatersheds(synth, 0, 4);
    expect(ws.basins.length).toBeGreaterThanOrEqual(1);
    const primary = ws.basins[0];
    // Twin converging headwater valleys MUST merge into at least a Strahler Order >= 2 trunk!
    expect(primary.maxStrahlerOrder).toBeGreaterThanOrEqual(2);
    expect(primary.dischargeM3s).toBeGreaterThan(500);
    expect(primary.headwaterElevKm).toBeGreaterThan(primary.mouthElevKm);
  });

  it('M24: enforces exact Airy isostatic root linear proportionality (rho_c=2800, rho_m=3300) and Ice Age (-140m) glacial depression vs Greenhouse (+80m) rebound', () => {
    // 1. Exact Airy formula r_root = h * rho_c / (rho_m - rho_c) = 5.6 * h
    expect(RHO_CRUST).toBe(2800);
    expect(RHO_MANTLE).toBe(3300);
    expect(AIRY_ROOT_RATIO).toBeCloseTo(5.6, 8);

    expect(computeAiryRootKm(-3.5)).toBe(0);
    expect(computeAiryRootKm(0)).toBe(0);
    expect(computeAiryRootKm(2.0)).toBeCloseTo(11.2, 6);
    expect(computeAiryRootKm(5.0)).toBeCloseTo(28.0, 6);
    // Strict linear scaling: doubling elevation doubles root thickness
    expect(computeAiryRootKm(6.0)).toBeCloseTo(computeAiryRootKm(3.0) * 2, 6);

    // 2. Full Himalayan cross-section isostasy under Ice Age (-140m), Modern (0m), and Greenhouse (+80m)
    const himalaya = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const slice: SliceConfig = { mode: 'x', position: 0.08, azimuthDeg: 0, cornerX: 0, cornerZ: 0 };
    const profile = sampleCrossSection(himalaya, slice, 128);

    const isoIceAge = computeCrossSectionIsostasy(himalaya, profile, -140);
    const isoModern = computeCrossSectionIsostasy(himalaya, profile, 0);
    const isoGreenhouse = computeCrossSectionIsostasy(himalaya, profile, 80);

    // Mountain belt produces substantial Airy Moho crustal root (> 20 km root, > 55 km total Moho depth)
    expect(isoModern.maxAiryRootKm).toBeGreaterThan(20);
    expect(isoModern.maxMohoDepthKm).toBeGreaterThan(55);

    // Every sample has exact Airy root proportionality and finite Moho plot depth inside cutaway bounds
    for (let i = 0; i < isoModern.samples.length; i++) {
      const s = isoModern.samples[i];
      expect(s.airyRootKm).toBeCloseTo(computeAiryRootKm(s.elevationKm), 5);
      expect(Number.isFinite(s.mohoPlotKm)).toBe(true);
      expect(s.mohoPlotKm).toBeGreaterThanOrEqual(BASE_DEPTH_KM);
      expect(s.mohoPlotKm).toBeLessThan(s.elevationKm);
    }

    // Ice Age (-140 m) must drive strictly stronger negative glacial lithospheric depression than Modern (0 m)
    expect(isoIceAge.minReboundMeters).toBeLessThan(-350);
    expect(isoIceAge.minReboundMeters).toBeLessThan(isoModern.minReboundMeters - 250);
    // Greenhouse (+80 m) deglaciation produces positive post-glacial rebound over formerly glaciated ranges
    expect(isoGreenhouse.maxReboundMeters).toBeGreaterThan(80);
    expect(isoGreenhouse.maxReboundMeters).toBeGreaterThan(isoModern.maxReboundMeters + 50);

    // Point hover probe consistency on highest Himalayan peak
    let peakIdx = 0;
    for (let i = 1; i < profile.samples.length; i++) {
      if (profile.samples[i].elevation > profile.samples[peakIdx].elevation) peakIdx = i;
    }
    const peakPt = profile.samples[peakIdx];
    const probeIce = sampleIsostasyAt(himalaya, peakPt.x, peakPt.z, -140);
    const probeWarm = sampleIsostasyAt(himalaya, peakPt.x, peakPt.z, 80);
    expect(probeIce.airyRootKm).toBeCloseTo(computeAiryRootKm(probeIce.elevationKm), 5);
    expect(probeIce.reboundMeters).toBeLessThan(-300);
    expect(probeWarm.reboundMeters).toBeGreaterThan(60);
    expect(probeIce.mohoDepthKm).toBeGreaterThan(probeWarm.mohoDepthKm);
  });

  it('M25: solves exact Aki-Richards double-couple moment tensors, orthogonal auxiliary nodal planes, tectonic regimes, and well-formed vector SVG beachballs', () => {
    // 1. Exact double-couple invariants across canonical fault geometries (thrust, normal, strike-slip, oblique, horizontal)
    const testPlanes = [
      { strikeDeg: 0, dipDeg: 30, rakeDeg: 90 },
      { strikeDeg: 45, dipDeg: 60, rakeDeg: -90 },
      { strikeDeg: 120, dipDeg: 86, rakeDeg: 8 },
      { strikeDeg: 215, dipDeg: 48, rakeDeg: -132 },
      { strikeDeg: 310, dipDeg: 0, rakeDeg: 0 },
    ];

    for (const p of testPlanes) {
      const solved = computeMomentTensorFromPlane(p);
      const { tensor, plane2, pAxis, tAxis, bAxis } = solved;

      // Pure deviatoric double-couple => trace === 0
      expect(tensor.mnn + tensor.mee + tensor.mdd).toBeCloseTo(0, 6);

      // Auxiliary nodal plane MUST produce the EXACT same symmetric moment tensor!
      const auxSolved = computeMomentTensorFromPlane(plane2);
      expect(auxSolved.tensor.mnn).toBeCloseTo(tensor.mnn, 4);
      expect(auxSolved.tensor.mee).toBeCloseTo(tensor.mee, 4);
      expect(auxSolved.tensor.mdd).toBeCloseTo(tensor.mdd, 4);
      expect(auxSolved.tensor.mne).toBeCloseTo(tensor.mne, 4);
      expect(auxSolved.tensor.mnd).toBeCloseTo(tensor.mnd, 4);
      expect(auxSolved.tensor.med).toBeCloseTo(tensor.med, 4);

      // P-wave radiation polarity: T-axis = +1 (compressional), P-axis = -1 (dilatational), B-axis = 0 (null)
      const axisToVec = (ax: { trendDeg: number; plungeDeg: number }): [number, number, number] => {
        const tr = (ax.trendDeg * Math.PI) / 180;
        const pl = (ax.plungeDeg * Math.PI) / 180;
        return [Math.cos(pl) * Math.cos(tr), Math.cos(pl) * Math.sin(tr), Math.sin(pl)];
      };
      const [tN, tE, tD] = axisToVec(tAxis);
      const [pN, pE, pD] = axisToVec(pAxis);
      const [bN, bE, bD] = axisToVec(bAxis);
      expect(evaluatePWavePolarity(tensor, tN, tE, tD)).toBeCloseTo(1.0, 4);
      expect(evaluatePWavePolarity(tensor, pN, pE, pD)).toBeCloseTo(-1.0, 4);
      expect(evaluatePWavePolarity(tensor, bN, bE, bD)).toBeCloseTo(0.0, 4);
    }

    // 2. Tectonic regime classification & well-formed balanced Vector SVG beachball across presets
    const checkWellFormedSvg = (svg: string) => {
      expect(svg.startsWith('<svg ')).toBe(true);
      expect(svg.trim().endsWith('</svg>')).toBe(true);
      expect(svg).toContain('<clipPath');
      expect(svg).toContain('<path ');
      expect(svg).toContain('>P<');
      expect(svg).toContain('>T<');

      const tagRegex = /<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*?)?(\/?)>/g;
      const stack: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = tagRegex.exec(svg)) !== null) {
        const full = m[0];
        const tag = m[1];
        const selfClose = m[2] === '/';
        if (full.startsWith('</')) {
          expect(stack.pop()).toBe(tag);
        } else if (!selfClose) {
          stack.push(tag);
        }
      }
      expect(stack.length).toBe(0);
    };

    const pacific = simulateSnapshot('pacific-subduction', 7319, 0, 64);
    const pacEvents = generateSeismicHypocenters(pacific, 84);
    const pacRegimes = new Set<string>();
    for (const ev of pacEvents) {
      const mech = computeFocalMechanism(pacific, ev);
      pacRegimes.add(mech.regime);
      expect(mech.seismicMomentNm).toBeGreaterThan(1e14);
      expect(mech.plane1.dipDeg).toBeGreaterThanOrEqual(0);
      expect(mech.plane1.dipDeg).toBeLessThanOrEqual(90);
      if (mech.regime === 'Megathrust Subduction') {
        expect(mech.plane1.dipDeg).toBeLessThan(35);
        expect(mech.plane1.rakeDeg).toBeGreaterThan(45);
      }
      if (mech.regime === 'Intraslab Down-Dip') {
        expect(mech.plane1.rakeDeg).toBeLessThan(-45);
      }
    }
    expect(pacRegimes.has('Megathrust Subduction')).toBe(true);
    expect(pacRegimes.has('Intraslab Down-Dip')).toBe(true);
    checkWellFormedSvg(renderBeachballSvg(computeFocalMechanism(pacific, pacEvents[0]), 96));

    const himalaya = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const himEvents = generateSeismicHypocenters(himalaya, 60);
    const thrustEv = himEvents.find((e) => e.zoneType === 'thrust');
    expect(thrustEv).toBeDefined();
    const thrustMech = computeFocalMechanism(himalaya, thrustEv!);
    expect(thrustMech.regime).toBe('Continental Thrust');
    expect(thrustMech.plane1.rakeDeg).toBeGreaterThan(45);
    checkWellFormedSvg(renderBeachballSvg(thrustMech, 96));

    const rift = simulateSnapshot('east-african-rift', 6109, 0, 64);
    const riftEvents = generateSeismicHypocenters(rift, 60);
    const riftEv = riftEvents.find((e) => e.zoneType === 'rift');
    expect(riftEv).toBeDefined();
    const riftMech = computeFocalMechanism(rift, riftEv!);
    expect(riftMech.regime).toBe('Normal Rift');
    expect(riftMech.plane1.rakeDeg).toBeLessThan(-45);
    checkWellFormedSvg(renderBeachballSvg(riftMech, 96));
  });

  it('M26: computes exact multi-epoch cross-section comparator uplift deltas between 500 Ma primordial and 0 Ma modern folded mountain belts', () => {
    const timeline = simulateTimeline('himalayan-collision', 4201, 48, 50);
    const primordial = sampleTimeline(timeline, 500);
    const modern = sampleTimeline(timeline, 0);

    const slice: SliceConfig = { mode: 'x', position: 0.08, azimuthDeg: 0, cornerX: 0, cornerZ: 0 };
    const modernProfile = sampleCrossSection(modern, slice, 128);
    const baseProfile = sampleSegmentCrossSection(
      primordial,
      modernProfile.startX,
      modernProfile.startZ,
      modernProfile.endX,
      modernProfile.endZ,
      modernProfile.normalX,
      modernProfile.normalZ,
      modernProfile.samples.length
    );

    const cmp = computeCrossSectionCompare(modernProfile, baseProfile, 0, 500);
    const exactModernPeak = Math.max(...modernProfile.samples.map((s) => s.elevation));
    const exactBasePeak = Math.max(...baseProfile.samples.map((s) => s.elevation));

    expect(cmp.baselineAgeMa).toBe(500);
    expect(cmp.currentAgeMa).toBe(0);
    expect(cmp.deltaPeakKm).toBeCloseTo(exactModernPeak - exactBasePeak, 6);
    // Himalayan collision must exhibit dramatic multi-kilometer mountain uplift from 500 Ma -> 0 Ma
    expect(cmp.deltaPeakKm).toBeGreaterThan(2.5);
    expect(cmp.maxLocalUpliftKm).toBeGreaterThanOrEqual(cmp.deltaPeakKm - 1e-4);
    expect(Number.isFinite(cmp.meanDeltaKm)).toBe(true);

    // Self-comparison yields exact zero delta across every metric
    const zeroCmp = computeCrossSectionCompare(modernProfile, modernProfile, 0, 0);
    expect(zeroCmp.deltaPeakKm).toBeCloseTo(0, 6);
    expect(zeroCmp.maxLocalUpliftKm).toBeCloseTo(0, 6);
    expect(zeroCmp.meanDeltaKm).toBeCloseTo(0, 6);
  });

  it('M27: round-trips shareable #world=... Base64URL hashes & JSON exports (including custom sketch strokes) and safely rejects malformed hashes', () => {
    const customPayload: WorldSharePayload = {
      version: WORLD_SHARE_VERSION,
      presetId: 'custom-sketch',
      seed: 7331,
      ageMa: 145.5,
      slice: { mode: 'azimuth', position: 0.24, azimuthDeg: 132, cornerX: -0.15, cornerZ: 0.3 },
      viewMode: 'xray',
      verticalExaggeration: 1.65,
      planetaryCurvature: 0.72,
      seaLevelMeters: -110,
      sketchBase: 'empty',
      sketchSeed: 7331,
      sketchWind: [0.6, -0.8],
      sketchStrokes: [
        { b: 'craton', x: -0.35, z: 0.1, r: 0.26, s: 0.85 },
        { b: 'trench', x: 0.25, z: -0.2, r: 0.18, s: 0.8, dx: 0.4, dz: -0.6 },
        { b: 'hotspot', x: 0.05, z: 0.45, r: 0.15, s: 0.9 },
        { b: 'rift', x: -0.5, z: -0.4, r: 0.2, s: 0.75 },
      ],
    };

    const hash = encodeWorldHash(customPayload);
    expect(hash.startsWith('#world=')).toBe(true);
    expect(hash.length).toBeLessThan(650);
    // Base64URL must contain only URL-safe characters after #world=
    expect(/^[A-Za-z0-9\-_]+$/.test(hash.slice('#world='.length))).toBe(true);

    const decoded = decodeWorldHash(`https://strata4d.museum/exhibit${hash}&utm=test`);
    expect(decoded).not.toBeNull();
    expect(decoded!.presetId).toBe('custom-sketch');
    expect(decoded!.seed).toBe(7331);
    expect(decoded!.ageMa).toBeCloseTo(145.5, 1);
    expect(decoded!.slice.mode).toBe('azimuth');
    expect(decoded!.slice.position).toBeCloseTo(0.24, 2);
    expect(decoded!.slice.azimuthDeg).toBe(132);
    expect(decoded!.viewMode).toBe('xray');
    expect(decoded!.planetaryCurvature).toBeCloseTo(0.72, 2);
    expect(decoded!.seaLevelMeters).toBe(-110);
    expect(decoded!.sketchBase).toBe('empty');
    expect(decoded!.sketchStrokes?.length).toBe(4);

    // Deterministic sketch reconstruction produces identical grids before/after URL hash round-trip
    const skA = reconstructSketchFromPayload(customPayload, 32);
    const skB = reconstructSketchFromPayload(decoded!, 32);
    for (let i = 0; i < skA.craton.length; i++) {
      expect(skA.craton[i]).toBeCloseTo(skB.craton[i], 5);
      expect(skA.trench[i]).toBeCloseTo(skB.trench[i], 5);
      expect(skA.hotspot[i]).toBeCloseTo(skB.hotspot[i], 5);
      expect(skA.rift[i]).toBeCloseTo(skB.rift[i], 5);
    }

    // JSON export/import round-trip
    const jsonText = serializeWorldJson(customPayload);
    const parsedJson = parseWorldJson(jsonText);
    expect(parsedJson).not.toBeNull();
    expect(parsedJson!.seed).toBe(7331);
    expect(parsedJson!.sketchStrokes?.length).toBe(4);
    expect(parsedJson!.seaLevelMeters).toBe(-110);

    // Malformed / adversarial hashes & JSON must return null cleanly without throwing
    const badHashes = [
      '',
      '#',
      '#other=abc',
      '#world=',
      '#world=!!!not_base64!!!',
      '#world=YQ', // valid b64url ("a") but invalid JSON
      '#world=e30', // "{}" missing presetId
      `#world=${'A'.repeat(40000)}`, // oversized payload
    ];
    for (const bad of badHashes) {
      expect(() => decodeWorldHash(bad)).not.toThrow();
      expect(decodeWorldHash(bad)).toBeNull();
    }
    expect(parseWorldJson('')).toBeNull();
    expect(parseWorldJson('{bad json')).toBeNull();
    expect(parseWorldJson(JSON.stringify({ version: 99, presetId: 'himalayan-collision' }))).toBeNull();
    expect(parseWorldJson(JSON.stringify({ version: 1, presetId: 'invalid-planet' }))).toBeNull();
  });

  it('M28: evaluates all 4 cinematic exhibition camera presets and guarantees exact cubic spline endpoint convergence & clamping', () => {
    expect(CAMERA_PRESETS.length).toBe(4);
    const ids = CAMERA_PRESETS.map((p) => p.id);
    expect(ids).toEqual(['alpine-peak', 'abyssal-trench', 'magma-cutaway', 'orbital-wedge']);

    const him = simulateSnapshot('himalayan-collision', 4201, 0, 48);
    const sliceZ: SliceConfig = { mode: 'z', position: 0.1, azimuthDeg: 0, cornerX: 0, cornerZ: 0 };

    for (const cfg of CAMERA_PRESETS) {
      const target = resolveCameraPresetPose(cfg.id, him, sliceZ);
      expect(target.polarRad).toBeGreaterThanOrEqual(CAMERA_MIN_POLAR_RAD);
      expect(target.polarRad).toBeLessThanOrEqual(CAMERA_MAX_POLAR_RAD);
      expect(target.distance).toBeGreaterThanOrEqual(CAMERA_MIN_DISTANCE);
      expect(target.distance).toBeLessThanOrEqual(CAMERA_MAX_DISTANCE);
    }

    // Spline endpoints converge exactly to from (t=0) and to (t=1), with mid-flight arc lift at t=0.5
    const from: CameraPose = {
      azimuthRad: Math.PI * 0.92,
      polarRad: 1.15,
      distance: 13.0,
      targetX: -0.3,
      targetY: -0.8,
      targetZ: 0.2,
    };
    const to: CameraPose = {
      azimuthRad: -Math.PI * 0.92, // crosses ±π seam via shortest arc
      polarRad: 0.68,
      distance: 20.0,
      targetX: 0.2,
      targetY: 0.3,
      targetZ: -0.1,
    };

    const p0 = evaluateCameraSpline(from, to, 0, 1.6);
    const pMid = evaluateCameraSpline(from, to, 0.5, 1.6);
    const p1 = evaluateCameraSpline(from, to, 1, 1.6);

    expect(p0.azimuthRad).toBeCloseTo(from.azimuthRad, 6);
    expect(p0.polarRad).toBeCloseTo(from.polarRad, 6);
    expect(p0.distance).toBeCloseTo(from.distance, 6);
    expect(p0.targetY).toBeCloseTo(from.targetY, 6);

    expect(p1.azimuthRad).toBeCloseTo(to.azimuthRad, 6);
    expect(p1.polarRad).toBeCloseTo(to.polarRad, 6);
    expect(p1.distance).toBeCloseTo(to.distance, 6);
    expect(p1.targetY).toBeCloseTo(to.targetY, 6);

    // Mid-flight spline adds smooth arc lift above linear midpoint distance
    expect(pMid.distance).toBeGreaterThan((from.distance + to.distance) * 0.5 + 1.0);
    // Shortest-arc azimuth midpoint stays near ±π rather than swinging back through 0
    expect(Math.abs(Math.cos(pMid.azimuthRad))).toBeGreaterThan(0.95);

    // NaN/Infinity input hardening
    const sanitized = clampCameraPose({
      azimuthRad: Number.NaN,
      polarRad: Number.POSITIVE_INFINITY,
      distance: -50,
      targetX: Number.NaN,
      targetY: 999,
      targetZ: -999,
    });
    expect(Number.isFinite(sanitized.azimuthRad)).toBe(true);
    expect(sanitized.polarRad).toBeGreaterThanOrEqual(CAMERA_MIN_POLAR_RAD);
    expect(sanitized.distance).toBeGreaterThanOrEqual(CAMERA_MIN_DISTANCE);
    expect(sanitized.targetY).toBeLessThanOrEqual(2.5);
  });

  it('M29: accurately scores all 4 interactive geology field-work challenges from unmet -> partial -> verified badges', () => {
    expect(FIELD_CHALLENGES.length).toBe(4);
    const him = simulateSnapshot('himalayan-collision', 4201, 0, 64);
    const fossils = discoverFossilSites(him);
    const highFossil = fossils.find((f) => f.horizonElevationKm > 5.0);
    expect(highFossil).toBeDefined();

    // Find a cell with active magma & a steep fold limb
    let magmaX = 0;
    let magmaZ = 0;
    let foundMagma = false;
    let steepStruct = analyzeStructureAt(him, 0, 0);
    for (let iz = 6; iz < him.gridSize - 6; iz += 2) {
      for (let ix = 6; ix < him.gridSize - 6; ix += 2) {
        const x = (ix / (him.gridSize - 1)) * 2 - 1;
        const z = (iz / (him.gridSize - 1)) * 2 - 1;
        if (!foundMagma && him.magmaHeight[iz * him.gridSize + ix] > BASE_DEPTH_KM + 1.5) {
          magmaX = x;
          magmaZ = z;
          foundMagma = true;
        }
        const st = analyzeStructureAt(him, x, z);
        if (st.foldClass !== 'Horizontal Strata' && st.dipAngleDeg > steepStruct.dipAngleDeg) {
          steepStruct = st;
        }
      }
    }
    expect(foundMagma).toBe(true);
    expect(steepStruct.dipAngleDeg).toBeGreaterThan(30);

    const magmaCore = extractBoreholeCore(him, magmaX, magmaZ, 0);
    expect(magmaCore.magmaInterceptDepthKm).not.toBeNull();

    // Baseline: 0 / 4 complete
    const baseSummary = evaluateFieldChallenges({
      state: him,
      seaLevelMeters: 0,
      showFossils: false,
      inspectedFossil: null,
      peakInspectedFossilAltKm: Number.NEGATIVE_INFINITY,
      drilledCore: null,
      hasDrilledMagmaIntercept: false,
      measuredStructure: null,
      maxMeasuredFoldDipDeg: 0,
    });
    expect(baseSummary.completedCount).toBe(0);
    expect(baseSummary.scorePct).toBe(0);
    expect(baseSummary.allComplete).toBe(false);
    expect(computeExposedShelfFraction(him, 0)).toBe(0);
    expect(computeExposedShelfFraction(him, 80)).toBe(0);
    expect(computeExposedShelfFraction(him, -140)).toBeGreaterThan(0.30);

    // Partial progress check (fossils enabled, 15° fold dip, -50 m sea level)
    const partialSummary = evaluateFieldChallenges({
      state: him,
      seaLevelMeters: -50,
      showFossils: true,
      inspectedFossil: null,
      peakInspectedFossilAltKm: 2.5,
      drilledCore: null,
      hasDrilledMagmaIntercept: false,
      measuredStructure: null,
      maxMeasuredFoldDipDeg: 15,
    });
    expect(partialSummary.items[0].progress).toBeGreaterThan(0.5);
    expect(partialSummary.items[2].progress).toBeCloseTo(0.5, 2);
    expect(partialSummary.completedCount).toBeLessThan(4);

    // Full 4/4 completion check
    const fullSummary = evaluateFieldChallenges({
      state: him,
      seaLevelMeters: -140,
      showFossils: true,
      inspectedFossil: highFossil!,
      peakInspectedFossilAltKm: highFossil!.horizonElevationKm,
      drilledCore: magmaCore,
      hasDrilledMagmaIntercept: true,
      measuredStructure: steepStruct,
      maxMeasuredFoldDipDeg: steepStruct.dipAngleDeg,
    });
    expect(fullSummary.completedCount).toBe(4);
    expect(fullSummary.scorePct).toBe(100);
    expect(fullSummary.allComplete).toBe(true);
    for (const item of fullSummary.items) {
      expect(item.completed).toBe(true);
      expect(item.progress).toBe(1);
    }

    // Sticky completion badge retention when user later returns sea level to 0 m
    const sticky = new Set<ChallengeId>(['ice-age-shelf-exposure']);
    const stickySummary = evaluateFieldChallenges(
      {
        state: him,
        seaLevelMeters: 0,
        showFossils: false,
        inspectedFossil: null,
        peakInspectedFossilAltKm: Number.NEGATIVE_INFINITY,
        drilledCore: null,
        hasDrilledMagmaIntercept: false,
        measuredStructure: null,
        maxMeasuredFoldDipDeg: 0,
      },
      sticky
    );
    expect(stickySummary.completedCount).toBe(1);
    expect(stickySummary.items[3].completed).toBe(true);
  });

  it('M30 Stress 1: survives extreme sketch brushes (240+ overlapping out-of-bounds strokes & empty sketch) with zero NaN and strict conservation', () => {
    // Empty zero-feature sketch compiles cleanly
    const emptySk = createEmptySketch(32, 9101);
    const emptyState = compileSketchSnapshot(emptySk, 0, 48);
    for (let i = 0; i < emptyState.elevation.length; i++) {
      expect(Number.isFinite(emptyState.elevation[i])).toBe(true);
      let sum = 0;
      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        expect(emptyState.layerThickness[k][i]).toBeGreaterThanOrEqual(0);
        sum += emptyState.layerThickness[k][i];
      }
      expect(Math.abs(sum - (emptyState.elevation[i] - BASE_DEPTH_KM))).toBeLessThan(1e-3);
    }

    // Heavy overlapping out-of-bounds brush stress across all 5 brushes
    const stressSk = createEmptySketch(48, 9202);
    const brushes = ['craton', 'trench', 'hotspot', 'rift', 'wind'] as const;
    for (let s = 0; s < 240; s++) {
      const b = brushes[s % brushes.length];
      const x = ((s * 37) % 100) / 25 - 2.0; // intentionally outside [-1, 1]
      const z = ((s * 53) % 100) / 25 - 2.0;
      const r = s % 3 === 0 ? 0.001 : s % 3 === 1 ? 4.5 : 0.28; // extreme min & max radii
      const str = s % 2 === 0 ? 10.0 : -2.0; // extreme strength clamped safely
      paintSketchBrush(stressSk, b, x, z, r, str, Math.sin(s), Math.cos(s));
    }
    // Degenerate zero-length wind vector must not produce NaN wind
    paintSketchBrush(stressSk, 'wind', 0, 0, 0.2, 1.0, 0, 0);
    expect(Number.isFinite(stressSk.windX)).toBe(true);
    expect(Number.isFinite(stressSk.windZ)).toBe(true);

    const compiled = compileSketchSnapshot(stressSk, 0, 48);
    for (let i = 0; i < compiled.elevation.length; i++) {
      expect(Number.isFinite(compiled.elevation[i])).toBe(true);
      expect(compiled.elevation[i]).toBeGreaterThanOrEqual(MIN_ELEVATION_KM - 0.1);
      expect(compiled.elevation[i]).toBeLessThanOrEqual(MAX_ELEVATION_KM + 0.1);
      expect(Number.isFinite(compiled.precipitation[i])).toBe(true);
      expect(Number.isFinite(compiled.temperature[i])).toBe(true);
      let sum = 0;
      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        const th = compiled.layerThickness[k][i];
        expect(Number.isFinite(th)).toBe(true);
        expect(th).toBeGreaterThanOrEqual(0);
        sum += th;
      }
      expect(Math.abs(sum - (compiled.elevation[i] - BASE_DEPTH_KM))).toBeLessThan(1e-3);
    }
  });

  it('M30 Stress 2: maintains 100% spherical curvature round-trip accuracy and unit up-normals across full 3D diorama corners, peaks & mantle floor', () => {
    const curvatures = [0.0, 0.25, 0.5, 0.85, 1.0];
    const coords = [-5.0, -2.5, 0.0, 2.5, 5.0];
    const heights = [-2.5, -1.2, 0.0, 1.4, 2.2];

    let maxErr = 0;
    for (const c of curvatures) {
      for (const wx of coords) {
        for (const wz of coords) {
          const up = sphericalUpNormal(wx, wz, c);
          const upLen = Math.hypot(up.x, up.y, up.z);
          expect(Number.isFinite(upLen)).toBe(true);
          expect(upLen).toBeCloseTo(1.0, 5);

          for (const wy of heights) {
            const curved = mapDioramaToSpherical(wx, wy, wz, c);
            expect(Number.isFinite(curved.x)).toBe(true);
            expect(Number.isFinite(curved.y)).toBe(true);
            expect(Number.isFinite(curved.z)).toBe(true);

            const back = unmapSphericalToDiorama(curved.x, curved.y, curved.z, c);
            const err = Math.hypot(back.x - wx, back.y - wy, back.z - wz);
            if (err > maxErr) maxErr = err;
          }
        }
      }
    }
    expect(maxErr).toBeLessThan(1e-4);
  });

  it('M30 Stress 3: enforces strict sediment mass bounds, relief stability, and stratigraphic conservation across 500 consecutive hydraulic erosion steps', () => {
    const state = simulateSnapshot('himalayan-collision', 4201, 0, 48);
    const erosion = createHydraulicErosionState(state);

    let prevEroded = 0;
    for (let step = 0; step < 500; step++) {
      const res = stepHydraulicErosion(state, erosion, 8, 0.0);
      expect(res.telemetry.erodedVolumeKm3).toBeGreaterThanOrEqual(prevEroded - 1e-6);
      prevEroded = res.telemetry.erodedVolumeKm3;
    }

    const { erodedVolumeKm3, depositedVolumeKm3, outflowVolumeKm3, maxCanyonDepthKm } =
      erosion.telemetry;
    expect(erodedVolumeKm3).toBeGreaterThan(10);
    expect(maxCanyonDepthKm).toBeGreaterThan(0.02);
    expect(maxCanyonDepthKm).toBeLessThan(6.0);

    // Mass balance: eroded sediment equals deposited + coastal/boundary outflow within floating tolerance
    const massErr = Math.abs(erodedVolumeKm3 - (depositedVolumeKm3 + outflowVolumeKm3));
    expect(massErr / Math.max(1, erodedVolumeKm3)).toBeLessThan(0.02);

    // Zero NaNs, bounded relief, and strict stratigraphic column conservation after 500 steps
    for (let i = 0; i < state.elevation.length; i++) {
      const h = state.elevation[i];
      expect(Number.isFinite(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(MIN_ELEVATION_KM - 0.5);
      expect(h).toBeLessThanOrEqual(MAX_ELEVATION_KM + 0.5);
      let sum = 0;
      for (let k = 0; k < STACKED_LAYER_COUNT; k++) {
        const th = state.layerThickness[k][i];
        expect(Number.isFinite(th)).toBe(true);
        expect(th).toBeGreaterThanOrEqual(0);
        sum += th;
      }
      expect(Math.abs(sum - (h - BASE_DEPTH_KM))).toBeLessThan(1e-3);
    }
  });

  it(
    'M30 Stress 4: guarantees zero-NaN finite invariants across every simulation kernel, preset, epoch, and extreme eustasy state',
    () => {
      const presets: PresetId[] = [
        'himalayan-collision',
        'pacific-subduction',
        'east-african-rift',
        'supercontinent-breakup',
      ];
      const testAges = [500, 250, 0];
      const testSeaLevels = [-140, 80];

      for (const preset of presets) {
        for (const ageMa of testAges) {
          const state = simulateSnapshot(preset, 4201, ageMa, 36);

          // 1. Core fields & stratigraphy
          for (let i = 0; i < state.elevation.length; i++) {
            expect(Number.isFinite(state.elevation[i])).toBe(true);
            expect(Number.isFinite(state.strain[i])).toBe(true);
            expect(Number.isFinite(state.faultSlip[i])).toBe(true);
            expect(Number.isFinite(state.magmaHeight[i])).toBe(true);
            expect(Number.isFinite(state.slabTop[i])).toBe(true);
            expect(Number.isFinite(state.precipitation[i])).toBe(true);
            expect(Number.isFinite(state.temperature[i])).toBe(true);
            expect(Number.isFinite(state.riverFlow[i])).toBe(true);
          }

          // 2. Cross-section & dual fence
          const profile = sampleCrossSection(
            state,
            { mode: 'azimuth', position: 0.15, azimuthDeg: 47, cornerX: 0, cornerZ: 0 },
            48
          );
          for (const s of profile.samples) {
            expect(Number.isFinite(s.elevation)).toBe(true);
            expect(Number.isFinite(s.precipitation)).toBe(true);
          }
          const fence = sampleDualFenceProfiles(state, 0.12, -0.18, 36);
          expect(Number.isFinite(fence.intersectionX.elevation)).toBe(true);

          // 3. Borehole core & structural compass
          const core = extractBoreholeCore(state, -0.25, 0.25, 0);
          expect(Number.isFinite(core.totalCoreDepthKm)).toBe(true);
          const struct = analyzeStructureAt(state, 0.1, -0.1);
          expect(Number.isFinite(struct.dipAngleDeg)).toBe(true);
          expect(Number.isFinite(struct.strikeAzimuthDeg)).toBe(true);
          expect(Number.isFinite(struct.curvature)).toBe(true);

          // 4. Mantle convection, atmospheric ribbons, fossils, seismic & focal mechanisms
          const mantle = computeMantleConvection(state);
          expect(Number.isFinite(mantle.meanHeatFlowMwM2)).toBe(true);
          const ribbons = computeAtmosphericRibbons(state);
          expect(ribbons.length).toBeGreaterThan(0);
          for (const r of ribbons) {
            for (const pt of r.points) {
              expect(Number.isFinite(pt.altitudeKm)).toBe(true);
              expect(Number.isFinite(pt.relativeHumidity)).toBe(true);
            }
          }
          const fossils = discoverFossilSites(state);
          for (const f of fossils) {
            expect(Number.isFinite(f.horizonElevationKm)).toBe(true);
          }
          const quakes = generateSeismicHypocenters(state, 20);
          for (const q of quakes.slice(0, 4)) {
            const mech = computeFocalMechanism(state, q);
            expect(Number.isFinite(mech.seismicMomentNm)).toBe(true);
            expect(Number.isFinite(mech.tensor.mnn)).toBe(true);
            expect(Number.isFinite(mech.pAxis.plungeDeg)).toBe(true);
          }

          // 5. Extreme eustasy: paleoclimate, isostasy, and watersheds
          for (const seaM of testSeaLevels) {
            const climate = computePaleoclimateSnapshot(state, seaM);
            expect(Number.isFinite(climate.meanElevationKm)).toBe(true);
            const pctSum = climate.biomes.reduce((a, b) => a + b.percent, 0);
            expect(pctSum).toBeCloseTo(100, 3);

            const iso = computeCrossSectionIsostasy(state, profile, seaM);
            expect(Number.isFinite(iso.maxAiryRootKm)).toBe(true);
            expect(Number.isFinite(iso.minReboundMeters)).toBe(true);
            expect(Number.isFinite(iso.maxReboundMeters)).toBe(true);
          }

          if (ageMa === 0) {
            const ws = analyzeWatersheds(state, 0);
            for (const b of ws.basins) {
              expect(Number.isFinite(b.areaKm2)).toBe(true);
              expect(Number.isFinite(b.dischargeM3s)).toBe(true);
            }
          }
        }
      }
    },
    15_000
  );

  it('M30 Stress 5: validates #world=... URL hash clamping and lossless round-trip across all 4 presets and all 6 slice modes', () => {
    const presets: PresetId[] = [
      'himalayan-collision',
      'pacific-subduction',
      'east-african-rift',
      'supercontinent-breakup',
    ];
    const modes: SliceConfig['mode'][] = ['x', 'z', 'azimuth', 'corner', 'fence', 'none'];

    for (let i = 0; i < modes.length; i++) {
      const presetId = presets[i % presets.length];
      const payload: WorldSharePayload = {
        version: WORLD_SHARE_VERSION,
        presetId,
        seed: 1000 + i * 777,
        ageMa: i * 95,
        slice: {
          mode: modes[i],
          position: (i - 2.5) * 0.3,
          azimuthDeg: (i * 73) % 360,
          cornerX: -0.4 + i * 0.14,
          cornerZ: 0.4 - i * 0.14,
        },
        viewMode: (['biomes', 'hypsometric', 'tectonics', 'climate', 'xray'] as const)[i % 5],
        verticalExaggeration: 1.0 + i * 0.25,
        planetaryCurvature: i / (modes.length - 1),
        seaLevelMeters: -140 + i * 44,
      };
      const hash = encodeWorldHash(payload);
      const back = decodeWorldHash(hash);
      expect(back).not.toBeNull();
      expect(back!.presetId).toBe(presetId);
      expect(back!.slice.mode).toBe(modes[i]);
      expect(back!.seed).toBe(payload.seed);
      expect(back!.seaLevelMeters).toBe(payload.seaLevelMeters);
      expect(back!.planetaryCurvature).toBeCloseTo(payload.planetaryCurvature, 2);
    }

    // Extreme out-of-range JSON values are safely clamped to physical simulation bounds
    const extremeJson = JSON.stringify({
      version: 1,
      presetId: 'himalayan-collision',
      seed: 99999999,
      ageMa: 9999,
      slice: { mode: 'x', position: 42, azimuthDeg: -725, cornerX: 99, cornerZ: -99 },
      viewMode: 'biomes',
      verticalExaggeration: 50,
      planetaryCurvature: 12,
      seaLevelMeters: -9999,
    });
    const clamped = parseWorldJson(extremeJson);
    expect(clamped).not.toBeNull();
    expect(clamped!.ageMa).toBe(500);
    expect(clamped!.slice.position).toBe(0.95);
    expect(clamped!.slice.azimuthDeg).toBeGreaterThanOrEqual(0);
    expect(clamped!.slice.azimuthDeg).toBeLessThan(360);
    expect(clamped!.verticalExaggeration).toBe(2.4);
    expect(clamped!.planetaryCurvature).toBe(1);
    expect(clamped!.seaLevelMeters).toBe(-140);
  });
});



