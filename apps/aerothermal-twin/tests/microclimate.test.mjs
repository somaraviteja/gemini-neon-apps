import test from 'node:test';
import assert from 'node:assert/strict';

import { CANOPY, CANOPY_PROPS, GROUND, ROOF } from '../src/constants.js';
import {
  CLIMATE_SCENARIO_ORDER,
  computeSolarPosition,
  computeUTCI,
  formatDayOfYear,
  getUTCIStressCategory,
} from '../src/solar.js';
import {
  computeDewPointC,
  computeEvaporativeEfficiency,
  computePsychrometrics,
  computeWetBulbC,
  getHumidityCategory,
  LATENT_HEAT_VAP_J_KG,
  relativeHumidityFromSpecificHumidity,
  RH_MAX_PCT,
  RH_MIN_PCT,
  saturationVaporPressureHpa,
  specificHumidityFromRH,
  vaporPressureDeficitKpa,
} from '../src/humidity.js';
import {
  computeFrictionVelocity,
  computeLogWindSpeed,
  computeStratifiedWindProfile,
} from '../src/plumes.js';
import { MicroclimateSolver } from '../src/lbm.js';
import { applyAutoCoolPlan, getPresetById, listPresetMeta } from '../src/presets.js';
import {
  computePedestrianRoutes,
  findPedestrianPath,
  getDefaultRouteEndpoints,
  snapToNearestWalkable,
  thermalStepMultiplier,
} from '../src/routing.js';
import {
  computeCoolingEconomics,
  formatCurrencyCompact,
  optimizeCoolingPlan,
  UNIT_ECONOMICS,
} from '../src/economics.js';
import {
  classifyDiurnalStressBandIndex,
  computeCityDiurnalSeries,
  computeDiurnalProfile,
  DIURNAL_STRESS_BANDS,
} from '../src/diurnal.js';
import {
  BLUEPRINT_FORMAT,
  exportBlueprintJSON,
  exportGeoJSON,
  getSampleGeoJSON,
  importBlueprintJSON,
  importCityFile,
  importGeoJSON,
  listSampleGeoJSONDistricts,
  METERS_PER_LEVEL,
} from '../src/blueprint-io.js';
import {
  computeVerticalCanyonSlice,
  sampleSliceField,
  SLICE_MAX_ALTITUDE_M,
} from '../src/slice.js';
import {
  computeD2Q9Equilibrium,
  createWebGLLBMSolver,
  D2Q9_EX,
  D2Q9_EY,
  D2Q9_OPP,
  D2Q9_W,
  LBM_GPU_CONSTANTS,
  LBM_GPU_DEFAULT_RES,
  LBM_GPU_MRT_ATTACHMENTS,
  LBM_SHADERS,
  LBM_UNIFORM_CONTRACTS,
  packUrbanMaskRGBA8,
  probeWebGL2LbmSupport,
  unpackMacroRGBA8,
  validateLbmShaderSources,
} from '../src/lbm-webgl.js';
import {
  buildArterialTrafficMap,
  computeAirQualityStats,
  computeCombinedAQI,
  EPA_NO2_BREAKPOINTS,
  EPA_PM25_BREAKPOINTS,
  getAQICategory,
  normalizeTrafficLevel,
  noxToAQI,
  pm25ToAQI,
  TRAFFIC_LEVEL_ORDER,
  TRAFFIC_LEVELS,
} from '../src/airquality.js';
import {
  computeZoneThermalMetrics,
  evaluateMission,
  getMissionById,
  GRADE_TIERS,
  listMissions,
  loadMissionProgress,
  MISSIONS,
  recordMissionResult,
  resetMissionProgress,
  scoreToGrade,
  setupMissionScenario,
} from '../src/challenges.js';
import {
  collectClimateReportSnapshot,
  exportClimatePosterPng,
  exportClimatePosterSvg,
  exportClimateReportJson,
  exportClimateReportMarkdown,
  POSTER_HEIGHT,
  POSTER_THEMES,
  POSTER_WIDTH,
} from '../src/poster-export.js';

function assertAllFinite(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}[${i}] is not finite: ${arr[i]}`);
  }
}

test('Solar ephemeris: noon elevation > morning/evening and night irradiance is strictly zero', () => {
  const morning = computeSolarPosition({ latitude: 35.0, dayOfYear: 172, solarHour: 7.5 });
  const noon = computeSolarPosition({ latitude: 35.0, dayOfYear: 172, solarHour: 12.0 });
  const evening = computeSolarPosition({ latitude: 35.0, dayOfYear: 172, solarHour: 17.5 });
  const midnight = computeSolarPosition({ latitude: 35.0, dayOfYear: 172, solarHour: 0.5 });
  const lateNight = computeSolarPosition({ latitude: 35.0, dayOfYear: 172, solarHour: 23.0 });

  assert.ok(noon.elevationDeg > morning.elevationDeg, `Expected noon (${noon.elevationDeg}) > morning (${morning.elevationDeg})`);
  assert.ok(noon.elevationDeg > evening.elevationDeg, `Expected noon (${noon.elevationDeg}) > evening (${evening.elevationDeg})`);
  assert.ok(noon.ghi > morning.ghi && noon.ghi > evening.ghi, 'Noon GHI must exceed morning & evening');

  // Morning sun is Eastern, afternoon sun is Western
  assert.ok(morning.azimuthDeg > 45 && morning.azimuthDeg < 135, `Expected morning azimuth East, got ${morning.azimuthDeg}`);
  assert.ok(evening.azimuthDeg > 225 && evening.azimuthDeg < 315, `Expected evening azimuth West, got ${evening.azimuthDeg}`);

  // Nighttime irradiance strictly zero
  assert.equal(midnight.isDay, false);
  assert.equal(midnight.dni, 0);
  assert.equal(midnight.dhi, 0);
  assert.equal(midnight.ghi, 0);
  assert.equal(midnight.directHorizontal, 0);

  assert.equal(lateNight.isDay, false);
  assert.equal(lateNight.ghi, 0);
});

test('UTCI comfort model responds monotonically to air temp and radiant load', () => {
  const cool = computeUTCI(24, 24, 2.0, 40);
  const warmShaded = computeUTCI(36, 36, 2.0, 25);
  const warmSunlit = computeUTCI(36, 62, 2.0, 25);
  const extreme = computeUTCI(41, 68, 1.2, 20);

  assert.ok(warmShaded > cool, 'Higher air temp must raise UTCI');
  assert.ok(warmSunlit > warmShaded + 4.0, 'Direct solar MRT load must substantially raise UTCI');
  assert.ok(extreme >= 45.0, `Expected extreme Phoenix plaza UTCI >= 45°C, got ${extreme.toFixed(2)}°C`);
});

test('LBM fluid + thermal solver remains stable (0 NaN/Infinity) over 800 steps across all presets with zero velocity on obstacles', () => {
  const presets = listPresetMeta();
  assert.equal(presets.length, 4, 'Expected 4 iconic presets');

  for (const meta of presets) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(meta.id));

    // Run 800 LBM steps (400 calls of 2 fluid steps + coupled thermal)
    for (let s = 0; s < 400; s++) {
      solver.step(2);
    }

    assert.equal(solver.stepCount, 800, `${meta.id} should complete 800 LBM steps`);

    assertAllFinite(solver.rho, `${meta.id}.rho`);
    assertAllFinite(solver.uPhys, `${meta.id}.uPhys`);
    assertAllFinite(solver.vPhys, `${meta.id}.vPhys`);
    assertAllFinite(solver.speed, `${meta.id}.speed`);
    assertAllFinite(solver.vorticity, `${meta.id}.vorticity`);
    assertAllFinite(solver.airTemp, `${meta.id}.airTemp`);
    assertAllFinite(solver.surfaceTemp, `${meta.id}.surfaceTemp`);
    assertAllFinite(solver.mrt, `${meta.id}.mrt`);
    assertAllFinite(solver.utci, `${meta.id}.utci`);

    // Verify strict no-slip zero velocity inside all solid building cells
    let solidCount = 0;
    for (let i = 0; i < solver.n; i++) {
      if (solver.buildingHeight[i] > 0) {
        solidCount++;
        assert.equal(solver.uPhys[i], 0, `${meta.id} solid cell ${i} uPhys must be 0`);
        assert.equal(solver.vPhys[i], 0, `${meta.id} solid cell ${i} vPhys must be 0`);
        assert.equal(solver.speed[i], 0, `${meta.id} solid cell ${i} speed must be 0`);
      }
    }
    assert.ok(solidCount > 50, `${meta.id} should contain solid buildings`);

    const stats = solver.computeStats();
    assert.ok(stats.meanWindSpeed > 0.2, `${meta.id} should sustain active wind flow`);
    assert.ok(stats.meanAbsVorticity > 0.01, `${meta.id} should produce measurable wake vorticity`);

    if (meta.id === 'manhattan') {
      assert.ok(
        stats.venturiRatio > 1.12,
        `Manhattan canyon should exhibit Venturi acceleration (>1.12x), got ${stats.venturiRatio.toFixed(2)}x`
      );
    }
  }
});

test('Arbitrary 360° compass wind directions drive bulk flow in the expected direction', () => {
  const cases = [
    { dirDeg: 270, check: (u, v) => u > 0.8 && Math.abs(v) < Math.abs(u) * 0.4, label: 'West wind -> +x' },
    { dirDeg: 90, check: (u, v) => u < -0.8 && Math.abs(v) < Math.abs(u) * 0.4, label: 'East wind -> -x' },
    { dirDeg: 0, check: (u, v) => v > 0.8 && Math.abs(u) < Math.abs(v) * 0.4, label: 'North wind -> +y' },
    { dirDeg: 180, check: (u, v) => v < -0.8 && Math.abs(u) < Math.abs(v) * 0.4, label: 'South wind -> -y' },
  ];

  for (const tc of cases) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById('phoenix'));
    solver.setEnvironment({ windDirDeg: tc.dirDeg, windSpeedMs: 6.0 });
    solver.resetFields();
    solver.warmup(120);

    let sumU = 0;
    let sumV = 0;
    let cnt = 0;
    for (let i = 0; i < solver.n; i++) {
      if (solver.buildingHeight[i] <= 0) {
        sumU += solver.uPhys[i];
        sumV += solver.vPhys[i];
        cnt++;
      }
    }
    const meanU = sumU / cnt;
    const meanV = sumV / cnt;
    assert.ok(tc.check(meanU, meanV), `${tc.label} failed: meanU=${meanU.toFixed(2)}, meanV=${meanV.toFixed(2)}`);
  }
});

test('Urban cooling interventions (trees, high-albedo limestone, water plaza, full plan) measurably reduce mean & peak UTCI', () => {
  // Baseline Phoenix sun-baked dark asphalt plaza
  const baseSolver = new MicroclimateSolver();
  baseSolver.loadLayout(getPresetById('phoenix'));
  for (let i = 0; i < baseSolver.n; i++) {
    if (baseSolver.buildingHeight[i] <= 0) {
      baseSolver.groundType[i] = GROUND.ASPHALT;
      baseSolver.canopyType[i] = CANOPY.NONE;
    }
  }
  baseSolver.markGeometryDirty();
  baseSolver.resetFields();
  baseSolver.warmup(160);
  const baseStats = baseSolver.computeStats();

  assert.ok(
    baseStats.maxUtci >= 45.0 && baseStats.maxUtci <= 54.0,
    `Phoenix dark-asphalt baseline peak UTCI should be realistically extreme (45–54°C), got ${baseStats.maxUtci.toFixed(2)}°C`
  );

  // Helper to clone baseline geometry, apply an intervention, and measure UTCI
  const runIntervention = (mutator) => {
    const s = new MicroclimateSolver();
    s.loadLayout(getPresetById('phoenix'));
    s.restoreGeometrySnapshot(baseSolver.captureGeometrySnapshot());
    mutator(s);
    s.markGeometryDirty();
    s.resetFields();
    s.warmup(160);
    return s.computeStats();
  };

  // 1. Mature Oak Tree Canopies across street corridors & plaza
  const treeStats = runIntervention((s) => {
    for (let i = 0; i < s.n; i++) {
      if (s.buildingHeight[i] <= 0) {
        s.canopyType[i] = CANOPY.OAK_TREE;
      }
    }
  });
  assert.ok(
    treeStats.meanUtci < baseStats.meanUtci - 4.0,
    `Oak trees must strongly reduce mean UTCI (base=${baseStats.meanUtci.toFixed(2)}, trees=${treeStats.meanUtci.toFixed(2)})`
  );
  assert.ok(
    treeStats.maxUtci < baseStats.maxUtci - 3.5,
    `Oak trees must strongly reduce peak UTCI (base=${baseStats.maxUtci.toFixed(2)}, trees=${treeStats.maxUtci.toFixed(2)})`
  );

  // 2. High-Albedo Cool Limestone Pavement across open streets & plaza
  const limestoneStats = runIntervention((s) => {
    for (let i = 0; i < s.n; i++) {
      if (s.buildingHeight[i] <= 0) {
        s.groundType[i] = GROUND.COOL_LIMESTONE;
      }
    }
  });
  assert.ok(
    limestoneStats.meanUtci < baseStats.meanUtci - 1.2,
    `Cool limestone must reduce mean UTCI (base=${baseStats.meanUtci.toFixed(2)}, limestone=${limestoneStats.meanUtci.toFixed(2)})`
  );
  assert.ok(
    limestoneStats.maxUtci < baseStats.maxUtci - 1.2,
    `Cool limestone must reduce peak UTCI (base=${baseStats.maxUtci.toFixed(2)}, limestone=${limestoneStats.maxUtci.toFixed(2)})`
  );

  // 3. Evaporative Water Plaza across open streets & plaza
  const waterStats = runIntervention((s) => {
    for (let i = 0; i < s.n; i++) {
      if (s.buildingHeight[i] <= 0) {
        s.groundType[i] = GROUND.WATER_PLAZA;
      }
    }
  });
  assert.ok(
    waterStats.meanUtci < baseStats.meanUtci - 4.5,
    `Water plaza must strongly reduce mean UTCI (base=${baseStats.meanUtci.toFixed(2)}, water=${waterStats.meanUtci.toFixed(2)})`
  );
  assert.ok(
    waterStats.maxUtci < baseStats.maxUtci - 4.0,
    `Water plaza must strongly reduce peak UTCI (base=${baseStats.maxUtci.toFixed(2)}, water=${waterStats.maxUtci.toFixed(2)})`
  );

  // 4. Full Auto-Cool City Plan (combined green roofs, cool limestone, mist plaza, oak trees, shade sails)
  const autoCoolStats = runIntervention((s) => {
    applyAutoCoolPlan(s);
  });
  assert.ok(
    autoCoolStats.meanUtci < baseStats.meanUtci - 2.5,
    `Auto-cool plan must strongly reduce mean UTCI (base=${baseStats.meanUtci.toFixed(2)}, cooled=${autoCoolStats.meanUtci.toFixed(2)})`
  );
  assert.ok(
    autoCoolStats.maxUtci < baseStats.maxUtci - 1.0,
    `Auto-cool plan must reduce peak UTCI (base=${baseStats.maxUtci.toFixed(2)}, cooled=${autoCoolStats.maxUtci.toFixed(2)})`
  );
});

test('Wind speed increase accelerates thermal flushing on a sun-baked plaza', () => {
  const lowWind = new MicroclimateSolver();
  lowWind.loadLayout(getPresetById('phoenix'));
  lowWind.setEnvironment({ windSpeedMs: 1.0, solarHour: 14.5 });
  lowWind.resetFields();
  lowWind.warmup(200);

  const highWind = new MicroclimateSolver();
  highWind.loadLayout(getPresetById('phoenix'));
  highWind.setEnvironment({ windSpeedMs: 9.0, solarHour: 14.5 });
  highWind.resetFields();
  highWind.warmup(200);

  const lowStats = lowWind.computeStats();
  const highStats = highWind.computeStats();

  const lowAirExcess = lowStats.meanAirTemp - lowWind.ambientTempC;
  const highAirExcess = highStats.meanAirTemp - highWind.ambientTempC;

  assert.ok(
    highAirExcess < lowAirExcess - 0.35,
    `Higher wind must accelerate thermal flushing of canyon air heat (low excess=${lowAirExcess.toFixed(2)}°C, high excess=${highAirExcess.toFixed(2)}°C)`
  );
  assert.ok(
    highStats.meanUtci < lowStats.meanUtci - 1.5,
    `Higher wind must measurably lower mean UTCI on sun-baked plaza (low=${lowStats.meanUtci.toFixed(2)}°C, high=${highStats.meanUtci.toFixed(2)}°C)`
  );
});

test('M9: Stratified logarithmic vertical wind profile satisfies U(35m) > U(15m) > U(1.5m) analytically and across coupled 2.5D layers', () => {
  // 1. Analytic logarithmic ABL law monotonicity across realistic roughness regimes
  for (const [windMs, z0, d] of [
    [2.5, 0.12, 0.24],
    [5.0, 0.16, 0.32],
    [9.5, 0.22, 0.44],
  ]) {
    const uStar = computeFrictionVelocity(windMs * 1.42, 10.0, z0, d);
    const u1_5 = computeLogWindSpeed(1.5, uStar, z0, d);
    const u15 = computeLogWindSpeed(15.0, uStar, z0, d);
    const u35 = computeLogWindSpeed(35.0, uStar, z0, d);

    assert.ok(uStar > 0 && Number.isFinite(uStar), `Friction velocity must be positive finite, got ${uStar}`);
    assert.ok(
      u35 > u15 && u15 > u1_5 && u1_5 > 0,
      `Log ABL profile must be strictly monotonic U(35m)>${u15.toFixed(2)}>U(1.5m): got ${u35.toFixed(2)}, ${u15.toFixed(2)}, ${u1_5.toFixed(2)}`
    );

    const prof = computeStratifiedWindProfile(windMs, { z0, d });
    assert.ok(prof.u35 > prof.u15 && prof.u15 > prof.u1_5, 'Stratified profile helper must satisfy u35 > u15 > u1_5');
  }

  // 2. Coupled 2.5D multi-layer spatial mean wind speeds across all 4 presets
  for (const meta of listPresetMeta()) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(meta.id));
    solver.warmup(100);
    const stats = solver.computeStats();

    assert.ok(
      stats.meanWindRoof > stats.meanWindMid,
      `${meta.id}: expected 35m Roof mean wind (${stats.meanWindRoof.toFixed(2)}) > 15m Mid (${stats.meanWindMid.toFixed(2)})`
    );
    assert.ok(
      stats.meanWindMid > stats.meanWindStreet,
      `${meta.id}: expected 15m Mid mean wind (${stats.meanWindMid.toFixed(2)}) > 1.5m Street (${stats.meanWindStreet.toFixed(2)})`
    );

    // 3D velocity sampler must respect vertical shear over open plaza/street cells
    let sampled = false;
    for (let y = 6; y < solver.ny - 6 && !sampled; y++) {
      for (let x = 6; x < solver.nx - 6 && !sampled; x++) {
        const idx = y * solver.nx + x;
        if (solver.buildingHeight[idx] <= 0 && solver.svf[idx] > 0.65) {
          const vStreet = solver.sampleVelocity3D(x + 0.5, y + 0.5, 1.5);
          const vMid = solver.sampleVelocity3D(x + 0.5, y + 0.5, 15.0);
          const vRoof = solver.sampleVelocity3D(x + 0.5, y + 0.5, 35.0);
          if (!vStreet.solid && !vMid.solid && !vRoof.solid) {
            assert.ok(
              vRoof.speed > vMid.speed && vMid.speed > vStreet.speed,
              `${meta.id} open cell (${x},${y}) 3D shear expected roof(${vRoof.speed.toFixed(2)}) > mid(${vMid.speed.toFixed(2)}) > street(${vStreet.speed.toFixed(2)})`
            );
            sampled = true;
          }
        }
      }
    }
    assert.ok(sampled, `${meta.id} should have open high-SVF street cell to verify 3D shear`);
  }
});

test('M9: Boussinesq buoyancy drives positive updrafts over hot asphalt/roofs and near-zero/negative downdrafts over shaded cooled plazas & oak groves', () => {
  // Hot sun-baked Phoenix dark asphalt + dark bitumen roofs at 14:30 peak sun
  const hotSolver = new MicroclimateSolver();
  hotSolver.loadLayout(getPresetById('phoenix'));
  for (let i = 0; i < hotSolver.n; i++) {
    if (hotSolver.buildingHeight[i] <= 0) {
      hotSolver.groundType[i] = GROUND.ASPHALT;
      hotSolver.canopyType[i] = CANOPY.NONE;
    } else {
      hotSolver.roofType[i] = ROOF.STANDARD;
    }
  }
  hotSolver.markGeometryDirty();
  hotSolver.resetFields();
  hotSolver.warmup(140);

  let sumHotAsphaltW = 0;
  let hotAsphaltCnt = 0;
  let sumHotRoofW = 0;
  let hotRoofCnt = 0;

  for (let i = 0; i < hotSolver.n; i++) {
    if (hotSolver.buildingHeight[i] <= 0 && hotSolver.shadow[i] < 0.2) {
      sumHotAsphaltW += hotSolver.wVel[i];
      hotAsphaltCnt++;
    } else if (hotSolver.buildingHeight[i] > 0) {
      sumHotRoofW += hotSolver.wVel[i];
      hotRoofCnt++;
    }
  }
  const meanHotAsphaltW = sumHotAsphaltW / Math.max(hotAsphaltCnt, 1);
  const meanHotRoofW = sumHotRoofW / Math.max(hotRoofCnt, 1);

  assert.ok(
    meanHotAsphaltW > 0.35,
    `Sun-baked dark asphalt must drive strong positive buoyancy updraft w > 0.35 m/s, got ${meanHotAsphaltW.toFixed(3)} m/s`
  );
  assert.ok(
    meanHotRoofW > 0.30,
    `Unshaded dark bitumen roofs must drive positive thermal plume updraft w > 0.30 m/s, got ${meanHotRoofW.toFixed(3)} m/s`
  );

  // Shaded cooled plaza: Oak tree grove + evaporative water mist plazas + living green roofs
  const coolSolver = new MicroclimateSolver();
  coolSolver.loadLayout(getPresetById('phoenix'));
  for (let y = 0; y < coolSolver.ny; y++) {
    for (let x = 0; x < coolSolver.nx; x++) {
      const idx = y * coolSolver.nx + x;
      if (coolSolver.buildingHeight[idx] <= 0) {
        if ((x + y) % 2 === 0) {
          coolSolver.groundType[idx] = GROUND.WATER_PLAZA;
          coolSolver.canopyType[idx] = CANOPY.NONE;
        } else {
          coolSolver.groundType[idx] = GROUND.GRASS_PARK;
          coolSolver.canopyType[idx] = CANOPY.OAK_TREE;
        }
      } else {
        coolSolver.roofType[idx] = ROOF.GREEN_ROOF;
      }
    }
  }
  coolSolver.markGeometryDirty();
  coolSolver.resetFields();
  coolSolver.warmup(140);

  let sumCoolPlazaW = 0;
  let coolPlazaCnt = 0;
  let sumMistW = 0;
  let mistCnt = 0;

  for (let i = 0; i < coolSolver.n; i++) {
    if (coolSolver.buildingHeight[i] <= 0) {
      sumCoolPlazaW += coolSolver.wVel[i];
      coolPlazaCnt++;
      if (coolSolver.groundType[i] === GROUND.WATER_PLAZA) {
        sumMistW += coolSolver.wVel[i];
        mistCnt++;
      }
    }
  }
  const meanCoolPlazaW = sumCoolPlazaW / Math.max(coolPlazaCnt, 1);
  const meanMistW = sumMistW / Math.max(mistCnt, 1);

  assert.ok(
    meanCoolPlazaW <= 0.05,
    `Shaded oak + mist cooled plaza must have near-zero or negative vertical velocity (w <= 0.05), got ${meanCoolPlazaW.toFixed(3)} m/s`
  );
  assert.ok(
    meanMistW < -0.10,
    `Evaporative water/mist plaza must induce cool sinking downdraft (w < -0.10), got ${meanMistW.toFixed(3)} m/s`
  );
  assert.ok(
    meanHotAsphaltW > meanCoolPlazaW + 0.55,
    `Hot asphalt updraft (${meanHotAsphaltW.toFixed(3)}) must strongly exceed shaded cooled plaza (${meanCoolPlazaW.toFixed(3)})`
  );
});

test('M9: Coupled 2.5D stratified wind, tall-building downwash, and buoyancy fields remain finite across 400 coupled steps', () => {
  const solver = new MicroclimateSolver();
  solver.loadLayout(getPresetById('manhattan'));

  for (let s = 0; s < 400; s++) {
    solver.step(2);
  }

  assertAllFinite(solver.uMid, 'manhattan.uMid');
  assertAllFinite(solver.vMid, 'manhattan.vMid');
  assertAllFinite(solver.speedMid, 'manhattan.speedMid');
  assertAllFinite(solver.uRoof, 'manhattan.uRoof');
  assertAllFinite(solver.vRoof, 'manhattan.vRoof');
  assertAllFinite(solver.speedRoof, 'manhattan.speedRoof');
  assertAllFinite(solver.wVel, 'manhattan.wVel');
  assertAllFinite(solver.buoyancy, 'manhattan.buoyancy');
  assertAllFinite(solver.downdraft, 'manhattan.downdraft');

  // Verify tall-building windward downdraft entrainment occurs in Manhattan skyline
  let minMechDownwash = 0;
  for (let i = 0; i < solver.n; i++) {
    if (solver.buildingHeight[i] > 15.0) {
      assert.equal(solver.speedMid[i], 0, `Manhattan cell ${i} (>15m) must have 0 mid-canyon speed`);
    }
    if (solver.buildingHeight[i] > 35.0) {
      assert.equal(solver.speedRoof[i], 0, `Manhattan cell ${i} (>35m) must have 0 rooftop-slice speed`);
    }
    if (solver.downdraft[i] < minMechDownwash) {
      minMechDownwash = solver.downdraft[i];
    }
  }
  assert.ok(
    minMechDownwash < -0.15,
    `Manhattan tall skyscrapers must generate windward downdraft entrainment (< -0.15 m/s), got ${minMechDownwash.toFixed(3)} m/s`
  );
});

function assertValidWalkableContiguousPath(solver, pathResult, label) {
  assert.equal(pathResult.reachable, true, `${label} must be reachable`);
  const cells = pathResult.cells;
  assert.ok(cells.length >= 2, `${label} must contain at least 2 cells`);
  assert.deepEqual(cells[0], pathResult.start, `${label} must begin at start cell`);
  assert.deepEqual(cells[cells.length - 1], pathResult.end, `${label} must end at destination cell`);

  const { nx, ny, buildingHeight } = solver;
  for (let i = 0; i < cells.length; i++) {
    const { x, y } = cells[i];
    assert.ok(x >= 0 && x < nx && y >= 0 && y < ny, `${label}[${i}] out of bounds: (${x},${y})`);
    assert.ok(
      buildingHeight[y * nx + x] <= 0,
      `${label}[${i}] stepped into solid building at (${x},${y}), h=${buildingHeight[y * nx + x]}`
    );
    if (i > 0) {
      const prev = cells[i - 1];
      const dx = x - prev.x;
      const dy = y - prev.y;
      assert.ok(
        Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && (dx !== 0 || dy !== 0),
        `${label} non-contiguous jump from (${prev.x},${prev.y}) to (${x},${y})`
      );
      if (dx !== 0 && dy !== 0) {
        assert.ok(
          buildingHeight[prev.y * nx + x] <= 0 && buildingHeight[y * nx + prev.x] <= 0,
          `${label} diagonally clipped building corner between (${prev.x},${prev.y}) and (${x},${y})`
        );
      }
    }
  }

  const m = pathResult.metrics;
  assert.ok(m && Number.isFinite(m.distanceM) && m.distanceM > 0, `${label} distanceM must be positive finite`);
  assert.ok(Number.isFinite(m.walkTimeSec) && m.walkTimeSec > 0, `${label} walkTimeSec must be positive finite`);
  assert.ok(Number.isFinite(m.meanUtci) && Number.isFinite(m.peakUtci), `${label} UTCI metrics must be finite`);
  assert.ok(Number.isFinite(m.thermalDose) && m.thermalDose >= m.distanceM - 1e-6, `${label} thermalDose must be >= distanceM`);
  assert.ok(m.shadeFraction >= 0 && m.shadeFraction <= 1, `${label} shadeFraction must be in [0,1]`);
}

test('M10: A* pedestrian routing avoids building obstacles, stays contiguous across all 4 presets, and Coolest Path strictly beats or equals Shortest Path heat dose', () => {
  // Thermal penalty multiplier sanity
  assert.equal(thermalStepMultiplier(20), 1.0, 'UTCI below 26°C must have neutral multiplier 1.0');
  assert.equal(thermalStepMultiplier(26), 1.0, 'UTCI at 26°C comfort limit must have multiplier 1.0');
  assert.ok(
    thermalStepMultiplier(48) > thermalStepMultiplier(38) && thermalStepMultiplier(38) > thermalStepMultiplier(30),
    'Thermal step multiplier must increase monotonically with heat stress'
  );

  for (const meta of listPresetMeta()) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(meta.id));
    solver.warmup(90);

    const { start, end } = getDefaultRouteEndpoints(meta.id, solver);
    const routes = computePedestrianRoutes(solver, start, end);

    assert.equal(routes.reachable, true, `${meta.id} default A->B route must be reachable`);
    assertValidWalkableContiguousPath(solver, routes.shortest, `${meta.id}.shortest`);
    assertValidWalkableContiguousPath(solver, routes.coolest, `${meta.id}.coolest`);

    // Admissible A* mathematical guarantee: coolest thermalDose <= shortest thermalDose
    assert.ok(
      routes.coolest.metrics.thermalDose <= routes.shortest.metrics.thermalDose + 1e-6,
      `${meta.id}: coolest dose (${routes.coolest.metrics.thermalDose.toFixed(2)}) must be <= shortest dose (${routes.shortest.metrics.thermalDose.toFixed(2)})`
    );

    // Shortest path must achieve <= coolest path distance
    assert.ok(
      routes.shortest.metrics.distanceM <= routes.coolest.metrics.distanceM + 1e-6,
      `${meta.id}: shortest distance (${routes.shortest.metrics.distanceM.toFixed(2)}) must be <= coolest distance (${routes.coolest.metrics.distanceM.toFixed(2)})`
    );

    // Hot daytime presets should measurably reduce heat-stress dose & mean UTCI
    assert.ok(
      routes.comparison.doseReductionPct > 5.0,
      `${meta.id}: coolest path should achieve >5% thermal dose reduction, got ${routes.comparison.doseReductionPct.toFixed(1)}%`
    );
    assert.ok(
      routes.comparison.utciReductionC > 0.5,
      `${meta.id}: coolest path should lower mean UTCI by >0.5°C, got ${routes.comparison.utciReductionC.toFixed(2)}°C`
    );
  }
});

test('M10: Painting a shaded oak corridor shifts the Coolest Path toward the newly cooled cells and lowers route thermal dose', () => {
  // Build clean open sun-baked Phoenix asphalt plaza between West (18, 25) and East (52, 25)
  const solver = new MicroclimateSolver();
  solver.loadLayout(getPresetById('phoenix'));
  for (let y = 14; y <= 41; y++) {
    for (let x = 16; x <= 55; x++) {
      const idx = y * solver.nx + x;
      solver.buildingHeight[idx] = 0;
      solver.groundType[idx] = GROUND.ASPHALT;
      solver.canopyType[idx] = CANOPY.NONE;
    }
  }
  solver.markGeometryDirty();
  solver.resetFields();
  solver.warmup(100);

  const start = { x: 18, y: 25 };
  const end = { x: 52, y: 25 };

  // Baseline route across uniform blazing asphalt (rows ~25)
  const before = computePedestrianRoutes(solver, start, end);
  assertValidWalkableContiguousPath(solver, before.coolest, 'before.coolest');

  const countInCorridor = (cells) =>
    cells.filter((c) => c.x >= 21 && c.x <= 49 && c.y >= 17 && c.y <= 21).length;
  const beforeCorridorHits = countInCorridor(before.coolest.cells);

  // Paint a lush shaded Oak Tree + Park Turf corridor shifted North (rows 18..20)
  for (let y = 18; y <= 20; y++) {
    for (let x = 20; x <= 50; x++) {
      const idx = y * solver.nx + x;
      solver.canopyType[idx] = CANOPY.OAK_TREE;
      solver.groundType[idx] = GROUND.GRASS_PARK;
    }
  }
  solver.markGeometryDirty();
  solver.warmup(100);

  const after = computePedestrianRoutes(solver, start, end);
  assertValidWalkableContiguousPath(solver, after.coolest, 'after.coolest');

  const afterCorridorHits = countInCorridor(after.coolest.cells);
  assert.ok(
    afterCorridorHits > beforeCorridorHits + 12,
    `Painting a northern oak corridor must pull Coolest Path into newly cooled cells (before=${beforeCorridorHits}, after=${afterCorridorHits})`
  );
  assert.ok(
    after.coolest.metrics.thermalDose < before.coolest.metrics.thermalDose * 0.85,
    `Shaded oak corridor must substantially reduce Coolest Path thermal dose (before=${before.coolest.metrics.thermalDose.toFixed(1)}, after=${after.coolest.metrics.thermalDose.toFixed(1)})`
  );
  assert.ok(
    after.coolest.metrics.meanUtci < after.shortest.metrics.meanUtci - 2.0,
    `Coolest Path via oak corridor (${after.coolest.metrics.meanUtci.toFixed(1)}°C) must be >2°C cooler than Shortest Path (${after.shortest.metrics.meanUtci.toFixed(1)}°C)`
  );
  assert.ok(
    after.coolest.metrics.shadePct > after.shortest.metrics.shadePct + 35,
    `Coolest Path shade (${after.coolest.metrics.shadePct.toFixed(0)}%) must strongly exceed Shortest Path shade (${after.shortest.metrics.shadePct.toFixed(0)}%)`
  );
});

test('M10: Snap-to-walkable escapes building footprints and walled-off enclosures gracefully report unreachable', () => {
  const solver = new MicroclimateSolver();
  solver.loadLayout(getPresetById('phoenix'));
  solver.warmup(20);

  // Snap point inside solid West gateway tower (10, 18) -> must return nearby walkable cell
  assert.ok(solver.buildingHeight[18 * solver.nx + 10] > 0, 'Test point (10,18) should be inside a building');
  const snapped = snapToNearestWalkable(solver, 10, 18);
  assert.ok(snapped !== null, 'snapToNearestWalkable should find an open street cell');
  assert.equal(solver.buildingHeight[snapped.y * solver.nx + snapped.x], 0, 'Snapped cell must be walkable');

  // Completely wall off a 1x1 courtyard cell (36, 20) with a solid building ring
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const idx = (20 + dy) * solver.nx + (36 + dx);
      solver.buildingHeight[idx] = dx === 0 && dy === 0 ? 0 : 24;
    }
  }
  const blocked = findPedestrianPath(solver, { x: 36, y: 20 }, { x: 50, y: 20 }, { mode: 'coolest', strictEndpoints: true });
  assert.equal(blocked.reachable, false, 'Walled-off courtyard must gracefully report reachable=false');
  assert.equal(blocked.cells.length, 0);
});

test('M11: Summer Solstice noon solar altitude strictly exceeds Equinox > Winter Solstice at northern mid-latitudes and UTCI stress classifier spans full cold-to-extreme-heat range', () => {
  // Calendar day-of-year formatting checks
  assert.equal(formatDayOfYear(1), 'Jan 1');
  assert.equal(formatDayOfYear(79), 'Mar 20');
  assert.equal(formatDayOfYear(172), 'Jun 21');
  assert.equal(formatDayOfYear(265), 'Sep 22');
  assert.equal(formatDayOfYear(355), 'Dec 21');

  // Northern mid-latitude cities (Phoenix, Tokyo, Mediterranean, Manhattan)
  for (const lat of [33.45, 35.68, 37.39, 40.75]) {
    const summerNoon = computeSolarPosition({ latitude: lat, dayOfYear: 172, solarHour: 12.0 });
    const springEqNoon = computeSolarPosition({ latitude: lat, dayOfYear: 79, solarHour: 12.0 });
    const autumnEqNoon = computeSolarPosition({ latitude: lat, dayOfYear: 265, solarHour: 12.0 });
    const winterNoon = computeSolarPosition({ latitude: lat, dayOfYear: 355, solarHour: 12.0 });

    assert.ok(
      summerNoon.elevationDeg > springEqNoon.elevationDeg + 18.0,
      `lat=${lat}: Summer noon (${summerNoon.elevationDeg.toFixed(1)}°) must strongly exceed Spring Equinox (${springEqNoon.elevationDeg.toFixed(1)}°)`
    );
    assert.ok(
      springEqNoon.elevationDeg > winterNoon.elevationDeg + 18.0,
      `lat=${lat}: Spring Equinox noon (${springEqNoon.elevationDeg.toFixed(1)}°) must strongly exceed Winter Solstice (${winterNoon.elevationDeg.toFixed(1)}°)`
    );
    assert.ok(
      autumnEqNoon.elevationDeg > winterNoon.elevationDeg + 18.0,
      `lat=${lat}: Autumn Equinox noon (${autumnEqNoon.elevationDeg.toFixed(1)}°) must strongly exceed Winter Solstice (${winterNoon.elevationDeg.toFixed(1)}°)`
    );
    assert.ok(
      summerNoon.ghi > springEqNoon.ghi && springEqNoon.ghi > winterNoon.ghi,
      `lat=${lat}: Noon clear-sky GHI must satisfy Summer > Equinox > Winter`
    );
  }

  // Full cold-to-extreme-heat UTCI thermal-stress classifier coverage
  assert.equal(getUTCIStressCategory(-30).label, 'Extreme Cold Stress');
  assert.equal(getUTCIStressCategory(-18).label, 'Strong Cold Stress');
  assert.equal(getUTCIStressCategory(-8).label, 'Moderate Cold Stress');
  assert.equal(getUTCIStressCategory(4).label, 'Slight Cold Stress');
  assert.equal(getUTCIStressCategory(18).label, 'No Thermal Stress');
  assert.equal(getUTCIStressCategory(29).label, 'Moderate Heat');
  assert.equal(getUTCIStressCategory(35).label, 'Strong Heat Stress');
  assert.equal(getUTCIStressCategory(41).label, 'Very Strong Heat');
  assert.equal(getUTCIStressCategory(50).label, 'Extreme Heat Stress');
});

test('M11: Extreme Heat Dome (Day 5) yields strictly higher daytime peak and nocturnal UTCI than standard Summer Solstice', () => {
  // 1. Daytime peak comparison (14:30 in Phoenix)
  const summerDay = new MicroclimateSolver();
  summerDay.loadLayout(getPresetById('phoenix'));
  summerDay.setClimateScenario('summer', { resetFlow: true });
  summerDay.setEnvironment({ solarHour: 14.5 });
  summerDay.resetFields();
  summerDay.warmup(110);
  const summerDayStats = summerDay.computeStats();

  const domeDay = new MicroclimateSolver();
  domeDay.loadLayout(getPresetById('phoenix'));
  domeDay.setClimateScenario('heat_dome', { resetFlow: true });
  domeDay.setEnvironment({ solarHour: 14.5 });
  domeDay.resetFields();
  domeDay.warmup(110);
  const domeDayStats = domeDay.computeStats();

  assert.ok(
    domeDay.thermalStorageC >= 6.0,
    `Heat Dome must carry >= +6.0°C multi-day thermal storage, got ${domeDay.thermalStorageC}`
  );
  assert.ok(
    domeDay.windSpeedMs < summerDay.windSpeedMs,
    `Heat Dome synoptic wind (${domeDay.windSpeedMs}) must be more sluggish than standard Summer (${summerDay.windSpeedMs})`
  );
  assert.ok(
    domeDayStats.meanUtci > summerDayStats.meanUtci + 5.0,
    `Heat Dome daytime mean UTCI (${domeDayStats.meanUtci.toFixed(2)}°C) must exceed Summer (${summerDayStats.meanUtci.toFixed(2)}°C) by >5°C`
  );
  assert.ok(
    domeDayStats.maxUtci >= 50.0 && domeDayStats.maxUtci > summerDayStats.maxUtci + 4.5,
    `Heat Dome peak UTCI (${domeDayStats.maxUtci.toFixed(2)}°C) must hit 50°C+ extreme stress and exceed Summer (${summerDayStats.maxUtci.toFixed(2)}°C)`
  );

  // 2. Nocturnal thermal-mass retention comparison (03:00 pre-dawn)
  const summerNight = new MicroclimateSolver();
  summerNight.loadLayout(getPresetById('phoenix'));
  summerNight.setClimateScenario('summer', { resetFlow: true });
  summerNight.setEnvironment({ solarHour: 3.0 });
  summerNight.resetFields();
  summerNight.warmup(100);
  const summerNightStats = summerNight.computeStats();

  const domeNight = new MicroclimateSolver();
  domeNight.loadLayout(getPresetById('phoenix'));
  domeNight.setClimateScenario('heat_dome', { resetFlow: true });
  domeNight.setEnvironment({ solarHour: 3.0 });
  domeNight.resetFields();
  domeNight.warmup(100);
  const domeNightStats = domeNight.computeStats();

  assert.ok(
    domeNightStats.meanUtci > summerNightStats.meanUtci + 7.0,
    `Heat Dome nocturnal UTCI (${domeNightStats.meanUtci.toFixed(2)}°C) must exceed Summer nocturnal UTCI (${summerNightStats.meanUtci.toFixed(2)}°C) by >7°C due to thermal-mass storage`
  );
});

test('M11: Winter Solstice Wind-Chill casts longer Manhattan shadows and produces lower UTCI in high-wind Venturi corridors than sheltered leeward pockets', () => {
  // Compare winter vs summer shadow coverage in Manhattan at 13:00
  const manSummer = new MicroclimateSolver();
  manSummer.loadLayout(getPresetById('manhattan'));
  manSummer.setClimateScenario('summer', { resetFlow: true });
  manSummer.setEnvironment({ solarHour: 13.0 });
  manSummer.resetFields();
  manSummer.warmup(60);
  const summerStats = manSummer.computeStats();

  const manWinter = new MicroclimateSolver();
  manWinter.loadLayout(getPresetById('manhattan'));
  manWinter.setClimateScenario('winter', { resetFlow: true });
  manWinter.setEnvironment({ solarHour: 13.0 });
  manWinter.resetFields();
  manWinter.warmup(140);
  const winterStats = manWinter.computeStats();

  assert.ok(
    winterStats.shadedPct > summerStats.shadedPct + 12.0,
    `Low Dec 21 winter sun must cast strictly more shadow across Manhattan canyons (winter=${winterStats.shadedPct.toFixed(1)}%, summer=${summerStats.shadedPct.toFixed(1)}%)`
  );
  assert.ok(
    winterStats.meanUtci < -10.0,
    `Winter Solstice Manhattan mean UTCI must reach sub-zero cold-stress (<-10°C), got ${winterStats.meanUtci.toFixed(2)}°C`
  );

  // Partition open Manhattan street cells into high-wind Venturi corridors vs. sheltered leeward pockets
  const streetCells = [];
  for (let i = 0; i < manWinter.n; i++) {
    if (manWinter.buildingHeight[i] <= 0) {
      streetCells.push({ speed: manWinter.speed[i], utci: manWinter.utci[i] });
    }
  }
  streetCells.sort((a, b) => a.speed - b.speed);
  const qCount = Math.max(10, Math.floor(streetCells.length * 0.2));

  let shelteredUtciSum = 0;
  let shelteredSpdSum = 0;
  for (let i = 0; i < qCount; i++) {
    shelteredUtciSum += streetCells[i].utci;
    shelteredSpdSum += streetCells[i].speed;
  }
  let venturiUtciSum = 0;
  let venturiSpdSum = 0;
  for (let i = streetCells.length - qCount; i < streetCells.length; i++) {
    venturiUtciSum += streetCells[i].utci;
    venturiSpdSum += streetCells[i].speed;
  }

  const shelteredMeanUtci = shelteredUtciSum / qCount;
  const venturiMeanUtci = venturiUtciSum / qCount;
  const shelteredMeanSpd = shelteredSpdSum / qCount;
  const venturiMeanSpd = venturiSpdSum / qCount;

  assert.ok(
    venturiMeanSpd > shelteredMeanSpd * 2.2,
    `Manhattan Venturi corridors (${venturiMeanSpd.toFixed(2)} m/s) must strongly exceed sheltered pockets (${shelteredMeanSpd.toFixed(2)} m/s)`
  );
  assert.ok(
    venturiMeanUtci < shelteredMeanUtci - 4.0,
    `Winter Venturi corridors (${venturiMeanUtci.toFixed(2)}°C) must experience strictly colder wind-chill UTCI than sheltered leeward pockets (${shelteredMeanUtci.toFixed(2)}°C)`
  );
});

test('M11: Zero NaN/Infinity across all 4 climate scenarios with strict monotonic seasonal temperature ordering', () => {
  assert.deepEqual(CLIMATE_SCENARIO_ORDER, ['summer', 'heat_dome', 'equinox', 'winter']);

  for (const presetId of ['phoenix', 'manhattan']) {
    const meanByScenario = {};
    for (const scId of CLIMATE_SCENARIO_ORDER) {
      const solver = new MicroclimateSolver();
      solver.loadLayout(getPresetById(presetId));
      solver.setClimateScenario(scId, { resetFlow: true });
      for (let step = 0; step < 80; step++) {
        solver.step(2);
      }

      assertAllFinite(solver.rho, `${presetId}.${scId}.rho`);
      assertAllFinite(solver.uPhys, `${presetId}.${scId}.uPhys`);
      assertAllFinite(solver.vPhys, `${presetId}.${scId}.vPhys`);
      assertAllFinite(solver.speed, `${presetId}.${scId}.speed`);
      assertAllFinite(solver.airTemp, `${presetId}.${scId}.airTemp`);
      assertAllFinite(solver.surfaceTemp, `${presetId}.${scId}.surfaceTemp`);
      assertAllFinite(solver.mrt, `${presetId}.${scId}.mrt`);
      assertAllFinite(solver.utci, `${presetId}.${scId}.utci`);
      assertAllFinite(solver.wVel, `${presetId}.${scId}.wVel`);

      const stats = solver.computeStats();
      assert.ok(Number.isFinite(stats.meanUtci) && Number.isFinite(stats.minUtci) && Number.isFinite(stats.maxUtci));
      meanByScenario[scId] = stats.meanUtci;
    }

    assert.ok(
      meanByScenario.heat_dome > meanByScenario.summer &&
        meanByScenario.summer > meanByScenario.equinox &&
        meanByScenario.equinox > meanByScenario.winter,
      `${presetId} seasonal UTCI ordering expected heat_dome > summer > equinox > winter, got ${JSON.stringify(meanByScenario)}`
    );
  }
});

test('M12: Zero interventions report $0 CapEx & 0 water; each cooling brush increases CapEx with accurate water & co-benefit accounting', () => {
  // Unit economics sanity checks
  assert.ok(
    UNIT_ECONOMICS.limestone.capexUSD < UNIT_ECONOMICS.shade_sail.capexUSD &&
      UNIT_ECONOMICS.limestone.capexUSD < UNIT_ECONOMICS.tree.capexUSD &&
      UNIT_ECONOMICS.limestone.capexUSD < UNIT_ECONOMICS.green_roof.capexUSD &&
      UNIT_ECONOMICS.limestone.capexUSD < UNIT_ECONOMICS.water.capexUSD,
    'Cool Limestone must have the lowest per-cell CapEx'
  );
  assert.equal(UNIT_ECONOMICS.limestone.waterLPerHr, 0);
  assert.equal(UNIT_ECONOMICS.shade_sail.waterLPerHr, 0);
  assert.ok(
    UNIT_ECONOMICS.water.waterLPerHr > UNIT_ECONOMICS.tree.waterLPerHr * 10,
    'Evaporative Mist Plaza must carry explicit high L/hr water usage compared to oak trees'
  );
  assert.equal(formatCurrencyCompact(0), '$0');
  assert.equal(formatCurrencyCompact(400000), '$400k');
  assert.equal(formatCurrencyCompact(1250000), '$1.25M');

  const base = new MicroclimateSolver();
  base.loadLayout(getPresetById('phoenix'));
  base.warmup(40);

  // 1. Untouched city -> strictly $0 CapEx, $0 O&M, 0 water, 0 cells
  const untouched = new MicroclimateSolver();
  untouched.loadLayout(getPresetById('phoenix'));
  untouched.warmup(40);
  const zeroEcon = computeCoolingEconomics(untouched, base);

  assert.equal(zeroEcon.totalCells, 0, 'Untouched city must have 0 intervention cells');
  assert.equal(zeroEcon.totalCapexUSD, 0, 'Untouched city must have $0 CapEx');
  assert.equal(zeroEcon.annualOmUSD, 0, 'Untouched city must have $0 annual O&M');
  assert.equal(zeroEcon.waterLPerHr, 0, 'Untouched city must have 0 L/hr water usage');
  assert.equal(zeroEcon.waterM3PerDay, 0, 'Untouched city must have 0 m³/day water usage');
  assert.equal(zeroEcon.efficiencyCPer100k, 0, 'Untouched city efficiency must be 0');

  // Helper to paint a single brush cleanly onto a fresh baseline clone
  const paintAndMeasure = (brushId, x, y, radius = 1) => {
    const s = new MicroclimateSolver();
    s.loadLayout(getPresetById('phoenix'));
    const changed = s.applyBrush(brushId, x, y, radius);
    assert.equal(changed, true, `Brush "${brushId}" should modify cells at (${x},${y})`);
    return computeCoolingEconomics(s, base);
  };

  // Street hotspot center (30, 22) is open dark asphalt in Phoenix; (10, 8) is a building rooftop
  const limestoneEcon = paintAndMeasure('limestone', 30, 22, 1);
  assert.ok(limestoneEcon.counts.limestone > 0 && limestoneEcon.totalCapexUSD > 0, 'Limestone must increase CapEx');
  assert.equal(limestoneEcon.waterLPerHr, 0, 'Limestone must consume strictly 0 L/hr water');
  assert.equal(limestoneEcon.waterM3PerDay, 0, 'Limestone must consume strictly 0 m³/day water');

  const sailEcon = paintAndMeasure('shade_sail', 30, 22, 1);
  assert.ok(sailEcon.counts.shade_sail > 0 && sailEcon.totalCapexUSD > 0, 'Shade Sails must increase CapEx');
  assert.equal(sailEcon.waterLPerHr, 0, 'Shade Sails must consume strictly 0 L/hr water');
  assert.equal(sailEcon.waterM3PerDay, 0, 'Shade Sails must consume strictly 0 m³/day water');

  const treeEcon = paintAndMeasure('tree', 30, 22, 1);
  assert.ok(treeEcon.counts.tree > 0 && treeEcon.totalCapexUSD > 0, 'Oak Tree must increase CapEx');
  assert.ok(treeEcon.annualOmUSD > 0, 'Oak Tree must include annual maintenance cost');
  assert.ok(treeEcon.waterLPerHr > 0 && treeEcon.waterM3PerDay > 0, 'Oak Tree must include low irrigation water use');
  assert.ok(treeEcon.co2KgPerYr > 0, 'Oak Tree must provide positive CO2 carbon sequestration');

  const mistEcon = paintAndMeasure('water', 30, 22, 1);
  assert.ok(mistEcon.counts.water > 0 && mistEcon.totalCapexUSD > 0, 'Mist Plaza must increase CapEx');
  assert.ok(
    mistEcon.waterLPerHr > treeEcon.waterLPerHr * 10 && mistEcon.waterM3PerDay > 1.0,
    `Mist Plaza must strongly increase water usage (mist=${mistEcon.waterLPerHr} L/h vs tree=${treeEcon.waterLPerHr} L/h)`
  );

  const roofEcon = paintAndMeasure('green_roof', 10, 8, 1);
  assert.ok(roofEcon.counts.green_roof > 0 && roofEcon.totalCapexUSD > 0, 'Green Roof must increase CapEx');
  assert.ok(roofEcon.stormwaterM3PerYr > 0, 'Green Roof must report positive stormwater retention');
  assert.ok(roofEcon.hvacKwhPerYr > 0 && roofEcon.hvacSavingsUSDPerYr > 0, 'Green Roof must report HVAC energy savings');
});

test('M12: optimizeCoolingPlan strictly stays within budget cap and achieves measurable mean & peak UTCI cooling on Phoenix Plaza', () => {
  const base = new MicroclimateSolver();
  base.loadLayout(getPresetById('phoenix'));
  base.warmup(200);

  const budgetUSD = 400000;
  const solver = new MicroclimateSolver();
  solver.loadLayout(getPresetById('phoenix'));
  solver.warmup(100);

  const plan = optimizeCoolingPlan(solver, budgetUSD, { baseline: base });
  assert.ok(plan.spentUSD > 0 && plan.spentUSD <= budgetUSD, `Plan spend ($${plan.spentUSD}) must stay strictly within $${budgetUSD}`);
  assert.ok(plan.appliedCount >= 50, `Expected substantial hotspot coverage for $400k, got ${plan.appliedCount} cells`);

  // Verify multi-intervention mix (trees, limestone, shade sails, mist plazas, green roofs)
  assert.ok(plan.counts.tree > 0, 'Optimizer should deploy Mature Oak Canopies');
  assert.ok(plan.counts.limestone > 0, 'Optimizer should deploy Cool Limestone');
  assert.ok(plan.counts.shade_sail > 0, 'Optimizer should deploy Plaza Shade Sails');
  assert.ok(plan.counts.water > 0, 'Optimizer should deploy Evaporative Mist Plazas');
  assert.ok(plan.counts.green_roof > 0, 'Optimizer should deploy Living Green Roofs');

  solver.warmup(100);
  assertAllFinite(solver.utci, 'phoenix.m12.400k.utci');
  assertAllFinite(solver.airTemp, 'phoenix.m12.400k.airTemp');
  assertAllFinite(solver.speed, 'phoenix.m12.400k.speed');

  const econ = computeCoolingEconomics(solver, base);
  assert.equal(econ.totalCapexUSD, plan.spentUSD, 'Economics CapEx accounting must match optimizer spentUSD exactly');
  assert.ok(econ.totalCapexUSD <= budgetUSD, `Total CapEx ($${econ.totalCapexUSD}) must not exceed budget ($${budgetUSD})`);
  assert.ok(
    econ.meanUtciReductionC > 0.6,
    `$400k optimized plan must achieve measurable mean UTCI cooling (>0.6°C), got ${econ.meanUtciReductionC.toFixed(2)}°C`
  );
  assert.ok(
    econ.peakUtciReductionC > 0.15,
    `$400k optimized plan must achieve measurable peak UTCI reduction (>0.15°C), got ${econ.peakUtciReductionC.toFixed(2)}°C`
  );
  assert.ok(
    econ.efficiencyCPer100k > 0.15 && Number.isFinite(econ.efficiencyCPer100k),
    `Efficiency (°C/$100k) must be positive finite, got ${econ.efficiencyCPer100k.toFixed(3)}`
  );

  // Edge case: zero budget makes zero changes and spends $0
  const zeroSolver = new MicroclimateSolver();
  zeroSolver.loadLayout(getPresetById('phoenix'));
  zeroSolver.warmup(20);
  const zeroPlan = optimizeCoolingPlan(zeroSolver, 0, { baseline: base });
  assert.equal(zeroPlan.spentUSD, 0);
  assert.equal(zeroPlan.appliedCount, 0);
});

test('M12: Higher cooling budget achieves greater or equal cooling than smaller budget while strictly obeying each dollar cap', () => {
  const base = new MicroclimateSolver();
  base.loadLayout(getPresetById('phoenix'));
  base.warmup(200);

  const budgets = [150000, 400000, 800000];
  const results = [];

  for (const budgetUSD of budgets) {
    const s = new MicroclimateSolver();
    s.loadLayout(getPresetById('phoenix'));
    s.warmup(100);
    const plan = optimizeCoolingPlan(s, budgetUSD, { baseline: base });
    s.warmup(100);
    const econ = computeCoolingEconomics(s, base);

    assert.ok(econ.totalCapexUSD <= budgetUSD, `Budget $${budgetUSD}: spent $${econ.totalCapexUSD} exceeded cap`);
    assert.equal(econ.totalCapexUSD, plan.spentUSD, `Budget $${budgetUSD}: spentUSD mismatch`);
    assert.ok(econ.meanUtciReductionC > 0.2, `Budget $${budgetUSD}: expected positive mean cooling, got ${econ.meanUtciReductionC.toFixed(2)}°C`);
    assert.ok(econ.peakUtciReductionC > 0.1, `Budget $${budgetUSD}: expected positive peak cooling, got ${econ.peakUtciReductionC.toFixed(2)}°C`);

    results.push({ budgetUSD, econ });
  }

  const [r150, r400, r800] = results;
  assert.ok(
    r400.econ.meanUtciReductionC >= r150.econ.meanUtciReductionC,
    `$400k cooling (${r400.econ.meanUtciReductionC.toFixed(2)}°C) must be >= $150k cooling (${r150.econ.meanUtciReductionC.toFixed(2)}°C)`
  );
  assert.ok(
    r800.econ.meanUtciReductionC >= r400.econ.meanUtciReductionC,
    `$800k cooling (${r800.econ.meanUtciReductionC.toFixed(2)}°C) must be >= $400k cooling (${r400.econ.meanUtciReductionC.toFixed(2)}°C)`
  );
  assert.ok(
    r800.econ.meanUtciReductionC > r150.econ.meanUtciReductionC + 1.0,
    `$800k cooling (${r800.econ.meanUtciReductionC.toFixed(2)}°C) should substantially outperform $150k (${r150.econ.meanUtciReductionC.toFixed(2)}°C)`
  );
});

test('M13: 24-hour diurnal sweep returns 24 finite records with Summer afternoon peak (12:00–17:00), stress-band fractions summing to 1.0 ± 1e-6, and zero live-solver mutation', () => {
  // Stress-band classifier sanity checks across all 6 bands
  assert.equal(DIURNAL_STRESS_BANDS.length, 6);
  assert.equal(classifyDiurnalStressBandIndex(-20), 0); // Extreme Cold
  assert.equal(classifyDiurnalStressBandIndex(2), 1);   // Cold
  assert.equal(classifyDiurnalStressBandIndex(18), 2);  // Comfortable
  assert.equal(classifyDiurnalStressBandIndex(29), 3);  // Moderate Heat
  assert.equal(classifyDiurnalStressBandIndex(35), 4);  // Strong Heat
  assert.equal(classifyDiurnalStressBandIndex(42), 5);  // Extreme Heat

  for (const meta of listPresetMeta()) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(meta.id));
    solver.warmup(40);

    const prevSolarHour = solver.solarHour;
    const prevUtciSample = solver.utci[Math.floor(solver.n / 2)];

    const series = computeCityDiurnalSeries(solver);
    assert.equal(series.hours.length, 24, `${meta.id}: expected exactly 24 hourly records`);

    // Ensure sweep is strictly read-only / non-destructive on live solver
    assert.equal(solver.solarHour, prevSolarHour, `${meta.id}: diurnal sweep must not mutate solver.solarHour`);
    assert.equal(solver.utci[Math.floor(solver.n / 2)], prevUtciSample, `${meta.id}: diurnal sweep must not mutate solver.utci`);

    for (let h = 0; h < 24; h++) {
      const rec = series.hours[h];
      assert.equal(rec.hour, h, `${meta.id}: hour index mismatch at ${h}`);
      assert.ok(Number.isFinite(rec.ambientTempC), `${meta.id} h=${h} ambientTempC must be finite`);
      assert.ok(Number.isFinite(rec.meanUtci), `${meta.id} h=${h} meanUtci must be finite`);
      assert.ok(Number.isFinite(rec.peakUtci), `${meta.id} h=${h} peakUtci must be finite`);
      assert.ok(Number.isFinite(rec.minUtci), `${meta.id} h=${h} minUtci must be finite`);
      assert.ok(rec.peakUtci >= rec.meanUtci - 1e-6 && rec.meanUtci >= rec.minUtci - 1e-6);

      let bandSum = 0;
      for (const b of DIURNAL_STRESS_BANDS) {
        const frac = rec.bands[b.key];
        assert.ok(Number.isFinite(frac) && frac >= 0 && frac <= 1, `${meta.id} h=${h} band ${b.key} invalid: ${frac}`);
        bandSum += frac;
      }
      assert.ok(
        Math.abs(bandSum - 1.0) <= 1e-6,
        `${meta.id} h=${h}: stress-band fractions must sum to 1.0 ± 1e-6, got ${bandSum}`
      );
    }

    // Summer peak UTCI must occur during afternoon solar+thermal peak window (12:00–17:00)
    assert.ok(
      series.kpis.peakHour >= 12 && series.kpis.peakHour <= 17,
      `${meta.id}: Summer peak hour expected in 12:00–17:00, got ${series.kpis.peakHourLabel}`
    );
    assert.ok(
      series.kpis.peakMeanUtci > series.kpis.minMeanUtci + 5.0,
      `${meta.id}: diurnal swing must exceed 5°C (min=${series.kpis.minMeanUtci.toFixed(1)}, peak=${series.kpis.peakMeanUtci.toFixed(1)})`
    );
  }
});

test('M13: Auto-Cool interventions yield strictly positive daily Degree-Hours Saved and fewer extreme-heat hours than Phoenix baseline', () => {
  const base = new MicroclimateSolver();
  base.loadLayout(getPresetById('phoenix'));
  base.warmup(60);

  // Untouched comparison yields strictly 0 saved degree-hours
  const sameProfile = computeDiurnalProfile(base, base);
  assert.equal(sameProfile.hasBaselineDiff, false);
  assert.equal(sameProfile.kpis.coolingDegreeHoursSaved, 0);
  assert.equal(sameProfile.kpis.peakStressHoursSaved, 0);

  // Apply Auto-Cool interventions to treated Phoenix city
  const treated = new MicroclimateSolver();
  treated.loadLayout(getPresetById('phoenix'));
  applyAutoCoolPlan(treated);
  treated.warmup(60);

  const profile = computeDiurnalProfile(treated, base);
  assert.equal(profile.hasBaselineDiff, true);
  assert.equal(profile.treated.length, 24);
  assert.equal(profile.baseline.length, 24);

  const k = profile.kpis;
  assert.ok(
    k.coolingDegreeHoursSaved > 25.0 && Number.isFinite(k.coolingDegreeHoursSaved),
    `Auto-Cool Phoenix must save substantial daily Cooling Degree-Hours (>25 °C·h), got ${k.coolingDegreeHoursSaved.toFixed(2)} °C·h`
  );
  assert.ok(
    k.peakStressHours < k.baselinePeakStressHours,
    `Auto-Cool must reduce peak-stress (>38°C) hours (base=${k.baselinePeakStressHours}h, treated=${k.peakStressHours}h)`
  );
  assert.ok(
    k.extremeHeatCellHours < k.baselineExtremeHeatCellHours - 1.5,
    `Auto-Cool must substantially reduce area-weighted extreme-heat hours (base=${k.baselineExtremeHeatCellHours.toFixed(2)}h, treated=${k.extremeHeatCellHours.toFixed(2)}h)`
  );
  assert.ok(
    k.comfortableWalkableHours > k.baselineComfortableWalkableHours,
    `Auto-Cool must expand comfortable walkable hours (base=${k.baselineComfortableWalkableHours.toFixed(2)}h, treated=${k.comfortableWalkableHours.toFixed(2)}h)`
  );
  assert.ok(
    k.peakMeanUtci < k.baselinePeakMeanUtci - 2.5,
    `Auto-Cool daily peak mean UTCI (${k.peakMeanUtci.toFixed(2)}°C) must beat baseline (${k.baselinePeakMeanUtci.toFixed(2)}°C)`
  );
});

test('M13: Winter Solstice scenario registers cold-stress hours and zero extreme-heat hours while Heat Dome intensifies peak heat stress', () => {
  // Winter Solstice Manhattan
  const winterMan = new MicroclimateSolver();
  winterMan.loadLayout(getPresetById('manhattan'));
  winterMan.setClimateScenario('winter', { resetFlow: true });
  winterMan.warmup(50);

  const winterProfile = computeDiurnalProfile(winterMan);
  assert.equal(winterProfile.treated.length, 24);
  assert.ok(
    winterProfile.kpis.coldStressHours >= 18,
    `Winter Manhattan must register cold-stress (<9°C) hours, got ${winterProfile.kpis.coldStressHours}h`
  );
  assert.ok(
    winterProfile.kpis.coldStressCellHours >= 18.0 && winterProfile.kpis.extremeColdCellHours > 6.0,
    `Winter Manhattan must register cold & extreme-cold walkable stress hours (cold=${winterProfile.kpis.coldStressCellHours.toFixed(1)}h, extCold=${winterProfile.kpis.extremeColdCellHours.toFixed(1)}h)`
  );
  assert.equal(winterProfile.kpis.peakStressHours, 0, 'Winter scenario must have 0 extreme-heat hours');

  // Verify every winter hourly histogram sums to 1.0 ± 1e-6
  for (let h = 0; h < 24; h++) {
    const sum = DIURNAL_STRESS_BANDS.reduce((acc, b) => acc + winterProfile.treated[h].bands[b.key], 0);
    assert.ok(Math.abs(sum - 1.0) <= 1e-6, `Winter h=${h} band sum=${sum}`);
  }

  // Compare Phoenix Summer vs Extreme Heat Dome (Day 5)
  const summerPhx = new MicroclimateSolver();
  summerPhx.loadLayout(getPresetById('phoenix'));
  summerPhx.setClimateScenario('summer', { resetFlow: true });
  summerPhx.warmup(40);
  const summerProf = computeDiurnalProfile(summerPhx);

  const domePhx = new MicroclimateSolver();
  domePhx.loadLayout(getPresetById('phoenix'));
  domePhx.setClimateScenario('heat_dome', { resetFlow: true });
  domePhx.warmup(40);
  const domeProf = computeDiurnalProfile(domePhx);

  assert.ok(
    domeProf.kpis.peakStressHours > summerProf.kpis.peakStressHours &&
      domeProf.kpis.extremeHeatCellHours > summerProf.kpis.extremeHeatCellHours + 3.0,
    `Heat Dome must drive strictly more extreme-heat hours than standard Summer (dome=${domeProf.kpis.peakStressHours}h / ${domeProf.kpis.extremeHeatCellHours.toFixed(1)}ch vs summer=${summerProf.kpis.peakStressHours}h / ${summerProf.kpis.extremeHeatCellHours.toFixed(1)}ch)`
  );
});

test('M14: Lossless Native Blueprint JSON export -> import roundtrip preserves every building height, intervention cell, environment setting, and A/B route marker identically', () => {
  const src = new MicroclimateSolver();
  const base = new MicroclimateSolver();
  const preset = getPresetById('phoenix');
  src.loadLayout(preset);
  base.loadLayout(preset);

  // Sculpt every single urban intervention type onto Phoenix Plaza
  src.applyBrush('tree', 28, 24, 2);
  src.applyBrush('limestone', 38, 22, 2);
  src.applyBrush('water', 32, 30, 1);
  src.applyBrush('shade_sail', 44, 30, 1);
  src.applyBrush('green_roof', 10, 8, 2);
  src.applyBrush('tower', 46, 20, 1);
  src.applyBrush('demolish', 35, 27, 0);

  // Configure custom climate scenario, solar time, wind, and latitude
  src.setClimateScenario('heat_dome', { resetFlow: true });
  src.setEnvironment({
    latitude: 34.12,
    solarHour: 16.25,
    windSpeedMs: 6.3,
    windDirDeg: 142,
  });

  const routeStart = { x: 18, y: 20 };
  const routeEnd = { x: 48, y: 36 };

  const jsonStr = exportBlueprintJSON(src, {
    id: 'phoenix_sculpted_v1',
    name: 'Phoenix Heat-Dome Study',
    shortName: 'Phoenix Study',
    routeEnabled: true,
    routeStart,
    routeEnd,
    baselineSolver: base,
    includeBaseline: true,
  });

  assert.equal(typeof jsonStr, 'string');
  const parsedObj = JSON.parse(jsonStr);
  assert.equal(parsedObj.format, BLUEPRINT_FORMAT);

  const imported = importBlueprintJSON(jsonStr, { strictDimensions: true });
  assert.equal(imported.ok, true, `Expected valid blueprint import, got: ${imported.error}`);
  assert.equal(imported.kind, 'blueprint');
  assert.equal(imported.layout.nx, src.nx);
  assert.equal(imported.layout.ny, src.ny);
  assert.equal(imported.layout.name, 'Phoenix Heat-Dome Study');

  // Verify bit-exact cell-by-cell identity across all 4 grid layers
  for (let i = 0; i < src.n; i++) {
    assert.equal(imported.layout.buildingHeight[i], src.buildingHeight[i], `buildingHeight mismatch at cell ${i}`);
    assert.equal(imported.layout.roofType[i], src.roofType[i], `roofType mismatch at cell ${i}`);
    assert.equal(imported.layout.groundType[i], src.groundType[i], `groundType mismatch at cell ${i}`);
    assert.equal(imported.layout.canopyType[i], src.canopyType[i], `canopyType mismatch at cell ${i}`);
  }

  // Verify full environment & route marker restoration
  assert.equal(imported.layout.latitude, src.latitude);
  assert.equal(imported.layout.dayOfYear, src.dayOfYear);
  assert.equal(imported.layout.solarHour, src.solarHour);
  assert.equal(imported.layout.climateScenario, 'heat_dome');
  assert.equal(imported.layout.windSpeedMs, src.windSpeedMs);
  assert.equal(imported.layout.windDirDeg, src.windDirDeg);
  assert.equal(imported.layout.thermalStorageC, src.thermalStorageC);
  assert.deepEqual(imported.route, { enabled: true, start: routeStart, end: routeEnd });
  assert.ok(imported.baseline, 'Expected optional baselineGrid snapshot to roundtrip cleanly');

  // Restore into a brand-new solver and verify auto-detect importCityFile agrees identically
  const dst = new MicroclimateSolver();
  dst.loadLayout(imported.layout);
  for (let i = 0; i < src.n; i++) {
    assert.equal(dst.buildingHeight[i], src.buildingHeight[i]);
    assert.equal(dst.roofType[i], src.roofType[i]);
    assert.equal(dst.groundType[i], src.groundType[i]);
    assert.equal(dst.canopyType[i], src.canopyType[i]);
  }
  const viaAuto = importCityFile(jsonStr);
  assert.equal(viaAuto.ok, true);
  assert.equal(viaAuto.kind, 'blueprint');
});

test('M14: GeoJSON Polygon + MultiPolygon rasterizer accurately maps height, building:levels*3.5m, interior holes, natural=wood/water, and centroid latitude', () => {
  // 1. Local-meter synthetic GeoJSON testing explicit height, building:levels fallback, MultiPolygon,
  //    interior courtyard hole, green roof, natural=wood, natural=water, cool limestone & shade sail
  const syntheticMetersGeoJSON = {
    type: 'FeatureCollection',
    name: 'Synthetic Courtyard Test',
    features: [
      // Bounding frame plaza (200m x 160m)
      {
        type: 'Feature',
        properties: { material: 'cool_limestone' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[0, 0], [200, 0], [200, 160], [0, 160], [0, 0]]],
        },
      },
      // Building A: explicit height string ("42m") with interior courtyard hole
      {
        type: 'Feature',
        properties: { building: 'commercial', height: '42m', 'roof:material': 'green_roof' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [[10, 80], [90, 80], [90, 150], [10, 150], [10, 80]],
            [[32, 98], [68, 98], [68, 132], [32, 132], [32, 98]],
          ],
        },
      },
      // Water fountain inside Building A's courtyard hole
      {
        type: 'Feature',
        properties: { natural: 'water' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[38, 104], [62, 104], [62, 126], [38, 126], [38, 104]]],
        },
      },
      // Building B: MultiPolygon using building:levels (6 * 3.5m = 21.0m) fallback
      {
        type: 'Feature',
        properties: { building: 'apartments', 'building:levels': 6 },
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            [[[115, 95], [145, 95], [145, 145], [115, 145], [115, 95]]],
            [[[158, 95], [190, 95], [190, 145], [158, 145], [158, 95]]],
          ],
        },
      },
      // Oak grove (natural=wood) in South-West quadrant
      {
        type: 'Feature',
        properties: { natural: 'wood' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[15, 12], [85, 12], [85, 62], [15, 62], [15, 12]]],
        },
      },
      // Tensile shade sail in South-East quadrant
      {
        type: 'Feature',
        properties: { canopy: 'shade_sail' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[120, 16], [175, 16], [175, 58], [120, 58], [120, 16]]],
        },
      },
    ],
  };

  const res = importGeoJSON(syntheticMetersGeoJSON);
  assert.equal(res.ok, true, `Synthetic GeoJSON import failed: ${res.error}`);
  assert.equal(res.geoMeta.coordSystem, 'meters');

  const { buildingHeight, roofType, groundType, canopyType } = res.layout;
  let count42Green = 0;
  let count21Levels = 0;
  let countWood = 0;
  let countWater = 0;
  let countLimestone = 0;
  let countShadeSail = 0;

  for (let i = 0; i < buildingHeight.length; i++) {
    const h = buildingHeight[i];
    if (Math.abs(h - 42) < 0.01 && roofType[i] === ROOF.GREEN_ROOF) count42Green++;
    if (Math.abs(h - 6 * METERS_PER_LEVEL) < 0.01) count21Levels++;
    if (h === 0 && canopyType[i] === CANOPY.OAK_TREE) countWood++;
    if (h === 0 && groundType[i] === GROUND.WATER_PLAZA) countWater++;
    if (h === 0 && groundType[i] === GROUND.COOL_LIMESTONE) countLimestone++;
    if (h === 0 && canopyType[i] === CANOPY.SHADE_SAIL) countShadeSail++;
  }

  assert.ok(count42Green >= 80, `Expected >=80 green-roof 42m building cells, got ${count42Green}`);
  assert.ok(count21Levels >= 80, `Expected >=80 MultiPolygon 21m (6 levels * 3.5m) building cells, got ${count21Levels}`);
  assert.ok(countWater >= 12, `Expected courtyard hole water cells preserved (>=12), got ${countWater}`);
  assert.ok(countWood >= 50, `Expected >=50 natural=wood oak canopy cells, got ${countWood}`);
  assert.ok(countLimestone >= 40, `Expected >=40 cool limestone plaza cells, got ${countLimestone}`);
  assert.ok(countShadeSail >= 20, `Expected >=20 shade sail cells, got ${countShadeSail}`);

  // 2. WGS84 Lon/Lat centroid latitude extraction & GeoJSON export roundtrip
  const solver = new MicroclimateSolver();
  solver.loadLayout(res.layout);
  solver.setEnvironment({ latitude: 48.8566 });
  const exportedGeo = exportGeoJSON(solver, { name: 'Paris Roundtrip', originLon: 2.3522, originLat: 48.8566 });
  const reimported = importGeoJSON(exportedGeo);
  assert.equal(reimported.ok, true, `Exported GeoJSON re-import failed: ${reimported.error}`);
  assert.equal(reimported.geoMeta.coordSystem, 'wgs84');
  assert.ok(
    Math.abs(reimported.layout.latitude - 48.8566) < 0.02,
    `Expected centroid latitude ~48.86°N, got ${reimported.layout.latitude}`
  );
  assert.ok(reimported.stats.buildingCells > 100);
  assert.ok(reimported.stats.treeCells > 30);
  assert.ok(reimported.stats.waterCells > 10);
});

test('M14: Malformed JSON and GeoJSON payloads return clean structured errors without throwing', () => {
  const badBlueprints = [
    '',
    '{ broken json',
    '[]',
    JSON.stringify({ format: 'wrong-format', version: 1 }),
    JSON.stringify({ format: BLUEPRINT_FORMAT, version: 99, grid: {}, environment: {} }),
    JSON.stringify({
      format: BLUEPRINT_FORMAT,
      version: 1,
      grid: { nx: 72, ny: 56, buildingHeight: [0, 1], roofType: [], groundType: [], canopyType: [] },
      environment: {},
    }),
    JSON.stringify({
      format: BLUEPRINT_FORMAT,
      version: 1,
      grid: {
        nx: 8,
        ny: 8,
        buildingHeight: new Array(64).fill(-5), // negative height must be rejected
        roofType: new Array(64).fill(0),
        groundType: new Array(64).fill(0),
        canopyType: new Array(64).fill(0),
      },
      environment: {
        latitude: 33,
        dayOfYear: 172,
        solarHour: 12,
        peakAmbientC: 35,
        diurnalRangeC: 10,
        humidityPct: 30,
        windSpeedMs: 4,
        windDirDeg: 270,
      },
    }),
  ];

  for (const payload of badBlueprints) {
    const res = importBlueprintJSON(payload);
    assert.equal(res.ok, false, 'Expected malformed blueprint to fail cleanly');
    assert.equal(typeof res.code, 'string');
    assert.equal(typeof res.error, 'string');
    assert.ok(res.error.length > 0);
  }

  const badGeoJSONs = [
    '',
    '{{{ not geojson',
    JSON.stringify({ type: 'Point', coordinates: [0, 0] }),
    JSON.stringify({ type: 'FeatureCollection', features: [] }),
    JSON.stringify({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { building: 'yes' }, geometry: { type: 'Point', coordinates: [2.1, 41.3] } }],
    }),
    JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { building: 'yes' },
          geometry: { type: 'Polygon', coordinates: [[['bad', 41.3], [2.1, 41.3], [2.1, 41.4]]] },
        },
      ],
    }),
  ];

  for (const payload of badGeoJSONs) {
    const res = importGeoJSON(payload);
    assert.equal(res.ok, false, 'Expected malformed GeoJSON to fail cleanly');
    assert.equal(typeof res.code, 'string');
    assert.equal(typeof res.error, 'string');
    assert.ok(res.error.length > 0);
  }

  const unrecognized = importCityFile(JSON.stringify({ hello: 'world' }));
  assert.equal(unrecognized.ok, false);
  assert.equal(unrecognized.code, 'UNRECOGNIZED_FORMAT');
});

test('M14: Built-in Barcelona Eixample Superblock & Singapore Marina GeoJSON districts rasterize accurately and run 200 LBM steps with zero NaN', () => {
  const samples = listSampleGeoJSONDistricts();
  assert.ok(samples.length >= 2, 'Expected at least 2 built-in offline sample GeoJSON districts');

  // 1. Barcelona Eixample Superblock: 41.39°N chamfered courtyard blocks + Superilla plaza
  const bcnGeo = getSampleGeoJSON('barcelona_eixample');
  assert.ok(bcnGeo && bcnGeo.type === 'FeatureCollection');
  const bcnRes = importGeoJSON(bcnGeo);
  assert.equal(bcnRes.ok, true, `Barcelona Eixample import failed: ${bcnRes.error}`);
  assert.equal(bcnRes.geoMeta.coordSystem, 'wgs84');
  assert.ok(
    Math.abs(bcnRes.layout.latitude - 41.3917) < 0.05,
    `Expected Barcelona centroid latitude ~41.39°N, got ${bcnRes.layout.latitude}`
  );
  assert.ok(bcnRes.stats.buildingCells > 600, `Expected >600 Eixample building cells, got ${bcnRes.stats.buildingCells}`);
  assert.ok(bcnRes.stats.treeCells > 40, `Expected >40 Eixample tree cells, got ${bcnRes.stats.treeCells}`);
  assert.ok(bcnRes.stats.waterCells >= 8, `Expected >=8 Superilla fountain cells, got ${bcnRes.stats.waterCells}`);
  assert.ok(bcnRes.stats.greenRoofCells > 100, `Expected >100 Eixample green roof cells, got ${bcnRes.stats.greenRoofCells}`);

  // Run 200 LBM + thermal + 2.5D plume steps on Barcelona Eixample with ZERO NaN/Infinity
  const bcnSolver = new MicroclimateSolver();
  bcnSolver.loadLayout(bcnRes.layout);
  for (let s = 0; s < 100; s++) {
    bcnSolver.step(2); // 100 * 2 = 200 LBM fluid steps
  }
  assert.equal(bcnSolver.stepCount, 200);
  assertAllFinite(bcnSolver.uPhys, 'barcelona.uPhys');
  assertAllFinite(bcnSolver.vPhys, 'barcelona.vPhys');
  assertAllFinite(bcnSolver.speed, 'barcelona.speed');
  assertAllFinite(bcnSolver.uMid, 'barcelona.uMid');
  assertAllFinite(bcnSolver.uRoof, 'barcelona.uRoof');
  assertAllFinite(bcnSolver.wVel, 'barcelona.wVel');
  assertAllFinite(bcnSolver.airTemp, 'barcelona.airTemp');
  assertAllFinite(bcnSolver.surfaceTemp, 'barcelona.surfaceTemp');
  assertAllFinite(bcnSolver.mrt, 'barcelona.mrt');
  assertAllFinite(bcnSolver.utci, 'barcelona.utci');

  for (let i = 0; i < bcnSolver.n; i++) {
    if (bcnSolver.buildingHeight[i] > 0) {
      assert.equal(bcnSolver.speed[i], 0, `Barcelona solid building cell ${i} must have strictly 0 street velocity`);
    }
  }
  const bcnRoute = computePedestrianRoutes(
    bcnSolver,
    getDefaultRouteEndpoints('barcelona_eixample', bcnSolver).start,
    getDefaultRouteEndpoints('barcelona_eixample', bcnSolver).end
  );
  assert.equal(bcnRoute.reachable, true, 'Barcelona Eixample Superblock must support walkable Cool Path routing');

  // 2. Singapore Marina Pocket District: 1.28°N equatorial skyline + bay canal + supertree grove
  const sgGeo = getSampleGeoJSON('singapore_marina');
  assert.ok(sgGeo && sgGeo.type === 'FeatureCollection');
  const sgRes = importGeoJSON(sgGeo);
  assert.equal(sgRes.ok, true, `Singapore Marina import failed: ${sgRes.error}`);
  assert.equal(sgRes.geoMeta.coordSystem, 'wgs84');
  assert.ok(
    Math.abs(sgRes.layout.latitude - 1.2834) < 0.05,
    `Expected Singapore centroid latitude ~1.28°N, got ${sgRes.layout.latitude}`
  );
  assert.ok(sgRes.stats.buildingCells > 400);
  assert.ok(sgRes.stats.maxBuildingHeightM >= 90);
  assert.ok(sgRes.stats.waterCells > 100);
  assert.ok(sgRes.stats.treeCells > 30);
  assert.ok(sgRes.stats.shadeSailCells >= 10);

  const sgSolver = new MicroclimateSolver();
  sgSolver.loadLayout(sgRes.layout);
  for (let s = 0; s < 100; s++) {
    sgSolver.step(2);
  }
  assertAllFinite(sgSolver.speed, 'singapore.speed');
  assertAllFinite(sgSolver.utci, 'singapore.utci');
  assertAllFinite(sgSolver.wVel, 'singapore.wVel');
});

test('M15: Vertical cross-section sampler returns exact building profile heights along X/Y transects and enforces strictly zero velocity inside solid building interiors', () => {
  const solver = new MicroclimateSolver();
  solver.loadLayout(getPresetById('manhattan'));
  // Pick an X-slice row and Y-slice col that slice directly through Manhattan skyscrapers and street canyons
  let rowIdx = 18;
  for (let y = 8; y < solver.ny - 8; y++) {
    let bCnt = 0;
    for (let x = 0; x < solver.nx; x++) {
      if (solver.buildingHeight[y * solver.nx + x] > 20) bCnt++;
    }
    if (bCnt >= 14) {
      rowIdx = y;
      break;
    }
  }
  let colIdx = 22;
  for (let x = 8; x < solver.nx - 8; x++) {
    let bCnt = 0;
    for (let y = 0; y < solver.ny; y++) {
      if (solver.buildingHeight[y * solver.nx + x] > 20) bCnt++;
    }
    if (bCnt >= 12) {
      colIdx = x;
      break;
    }
  }
  // Add a green roof, oak canopy, and shade sail along rowIdx to verify material fidelity
  let greenRoofMarked = false;
  let treeMarked = false;
  let sailMarked = false;
  for (let x = 2; x < solver.nx - 2; x++) {
    const idx = rowIdx * solver.nx + x;
    if (solver.buildingHeight[idx] > 0 && !greenRoofMarked) {
      solver.roofType[idx] = ROOF.GREEN_ROOF;
      greenRoofMarked = true;
    } else if (solver.buildingHeight[idx] <= 0 && !treeMarked) {
      solver.canopyType[idx] = CANOPY.OAK_TREE;
      treeMarked = true;
    } else if (solver.buildingHeight[idx] <= 0 && !sailMarked) {
      solver.canopyType[idx] = CANOPY.SHADE_SAIL;
      sailMarked = true;
    }
  }
  assert.ok(greenRoofMarked && treeMarked && sailMarked, 'Expected green roof, oak tree, and shade sail on transect');
  solver.markGeometryDirty();
  solver.warmup(100);

  for (const [axis, idxPos] of [
    ['x', rowIdx],
    ['y', colIdx],
  ]) {
    const slice = computeVerticalCanyonSlice(solver, { axis, index: idxPos, zMaxM: SLICE_MAX_ALTITUDE_M });
    assert.equal(slice.axis, axis);
    assert.equal(slice.index, idxPos);
    assert.equal(slice.zMaxM, 75.0);
    assert.equal(slice.zLevels[0], 0);
    assert.ok(Math.abs(slice.zLevels[slice.nz - 1] - 75.0) < 1e-4, 'Top zLevel must reach 75m');
    assert.equal(slice.ns, axis === 'x' ? solver.nx : solver.ny);

    // 1. Exact building height, roofType, canopyType, and groundType fidelity along transect
    let solidCellsChecked = 0;
    for (let s = 0; s < slice.ns; s++) {
      const gridIdx = axis === 'x' ? idxPos * solver.nx + s : s * solver.nx + idxPos;
      assert.equal(
        slice.buildingHeight[s],
        solver.buildingHeight[gridIdx],
        `${axis}-slice buildingHeight[${s}] must match solver exactly`
      );
      assert.equal(slice.roofType[s], solver.roofType[gridIdx]);
      assert.equal(slice.canopyType[s], solver.canopyType[gridIdx]);
      assert.equal(slice.groundType[s], solver.groundType[gridIdx]);

      const bh = slice.buildingHeight[s];
      for (let iz = 0; iz < slice.nz; iz++) {
        const z = slice.zLevels[iz];
        const k = iz * slice.ns + s;
        if (bh > 0 && z < bh) {
          solidCellsChecked++;
          assert.equal(slice.solid[k], 1, `${axis}-slice (${s}, z=${z.toFixed(1)}m < ${bh}m) must be marked solid`);
          assert.equal(slice.uPar[k], 0, `${axis}-slice solid cell (${s}, z=${z.toFixed(1)}m) uPar must be 0`);
          assert.equal(slice.wVel[k], 0, `${axis}-slice solid cell (${s}, z=${z.toFixed(1)}m) wVel must be 0`);
          assert.equal(slice.speed[k], 0, `${axis}-slice solid cell (${s}, z=${z.toFixed(1)}m) speed must be 0`);
        } else {
          assert.equal(slice.solid[k], 0, `${axis}-slice air cell (${s}, z=${z.toFixed(1)}m >= ${bh}m) must be non-solid`);
        }
      }
    }
    assert.ok(solidCellsChecked > 80, `${axis}-slice in Manhattan must contain solid building interior cells`);

    // 2. All 2D fields finite across all altitude levels 0..75m
    assertAllFinite(slice.airTemp, `${axis}.airTemp`);
    assertAllFinite(slice.tempAnomaly, `${axis}.tempAnomaly`);
    assertAllFinite(slice.uPar, `${axis}.uPar`);
    assertAllFinite(slice.wVel, `${axis}.wVel`);
    assertAllFinite(slice.speed, `${axis}.speed`);
    assertAllFinite(slice.shade, `${axis}.shade`);
    assertAllFinite(slice.vortexMask, `${axis}.vortexMask`);
    assert.ok(slice.streamlines.length > 0, `${axis}-slice must generate 2D vertical streamlines`);

    // 3. Continuous bilinear sampler respects solid interior cells
    for (let s = 0; s < slice.ns; s++) {
      if (slice.buildingHeight[s] >= 12) {
        const inside = sampleSliceField(slice, s, slice.buildingHeight[s] * 0.5);
        assert.equal(inside.solid, true);
        assert.equal(inside.uPar, 0);
        assert.equal(inside.wVel, 0);
        assert.equal(inside.speed, 0);
        break;
      }
    }
  }
});

test('M15: Horizontal wind speed at rooftop altitude strictly exceeds sheltered street canyon bottom and exhibits canyon recirculation & downwash', () => {
  // Manhattan skyscrapers with strong cross-canyon West wind (270° -> +x)
  const solver = new MicroclimateSolver();
  solver.loadLayout(getPresetById('manhattan'));
  solver.setEnvironment({ windDirDeg: 270, windSpeedMs: 6.5 });
  solver.resetFields();
  solver.warmup(120);

  // Pick a transect row slicing cleanly across Manhattan street canyons
  let bestSlice = null;
  for (let y = 10; y < solver.ny - 10; y++) {
    const candidate = computeVerticalCanyonSlice(solver, { axis: 'x', index: y });
    if (candidate.summary.canyonCount >= 2 && candidate.summary.maxBuildingHeightM >= 40) {
      bestSlice = candidate;
      break;
    }
  }
  assert.ok(bestSlice !== null, 'Manhattan must contain multi-canyon East-West transects');

  assert.ok(
    bestSlice.summary.meanRoofSpeed > bestSlice.summary.meanStreetSpeed + 0.8,
    `Rooftop altitude horizontal wind (${bestSlice.summary.meanRoofSpeed.toFixed(2)} m/s) must strictly exceed sheltered street canyon bottom (${bestSlice.summary.meanStreetSpeed.toFixed(2)} m/s)`
  );

  // Check individual flanked canyon: rooftop skimming speed > street bottom speed + nonzero vertical downwash/vortex roll
  const flankedCanyon = bestSlice.canyons.find((c) => c.flanked && c.hMean >= 20 && c.widthCells >= 2);
  assert.ok(flankedCanyon, 'Expected a flanked deep street canyon in Manhattan slice');

  const midS = 0.5 * (flankedCanyon.sStart + flankedCanyon.sEnd);
  const streetSample = sampleSliceField(bestSlice, midS, 2.0);
  const roofSample = sampleSliceField(bestSlice, midS, Math.min(flankedCanyon.hMean + 12.0, 68.0));

  assert.equal(streetSample.solid, false);
  assert.equal(roofSample.solid, false);
  assert.ok(
    Math.abs(roofSample.uPar) > Math.abs(streetSample.uPar) + 0.6,
    `Canyon rooftop skimming wind |u|=${Math.abs(roofSample.uPar).toFixed(2)} must exceed sheltered canyon bottom |u|=${Math.abs(streetSample.uPar).toFixed(2)}`
  );

  // Verify measurable downwash near windward wall (right wall for +x wind)
  const windwardSample = sampleSliceField(
    bestSlice,
    flankedCanyon.sEnd - 0.15,
    Math.min(flankedCanyon.hMean * 0.5, 25.0)
  );
  assert.ok(
    windwardSample.wVel < -0.15,
    `Cross-canyon wind hitting windward skyscraper facade must induce negative downwash (w < -0.15 m/s), got ${windwardSample.wVel.toFixed(3)} m/s`
  );
});

test('M15: Positive buoyancy thermal updraft rises above hot unshaded street cells while shaded oak/mist pockets stay cooler with suppressed/negative vertical motion', () => {
  // 1. Hot sun-baked Phoenix plaza (14:30 peak summer sun)
  const hotSolver = new MicroclimateSolver();
  hotSolver.loadLayout(getPresetById('phoenix'));
  const sliceRow = 28;
  for (let x = 18; x <= 52; x++) {
    const idx = sliceRow * hotSolver.nx + x;
    hotSolver.buildingHeight[idx] = 0;
    hotSolver.groundType[idx] = GROUND.ASPHALT;
    hotSolver.canopyType[idx] = CANOPY.NONE;
  }
  hotSolver.markGeometryDirty();
  hotSolver.resetFields();
  hotSolver.warmup(140);

  const hotSlice = computeVerticalCanyonSlice(hotSolver, { axis: 'x', index: sliceRow });
  assertAllFinite(hotSlice.airTemp, 'phoenixHot.airTemp');
  assertAllFinite(hotSlice.wVel, 'phoenixHot.wVel');

  let sumHotW = 0;
  let sumHotT = 0;
  let hotCnt = 0;
  for (let x = 22; x <= 48; x++) {
    if (hotSlice.buildingHeight[x] <= 0 && hotSlice.shadowGround[x] < 0.25) {
      const sampleLow = sampleSliceField(hotSlice, x, 6.0);
      assert.equal(sampleLow.solid, false);
      sumHotW += sampleLow.wVel;
      sumHotT += sampleLow.airTemp;
      hotCnt++;
    }
  }
  assert.ok(hotCnt >= 10, 'Expected >=10 hot unshaded asphalt street cells along Phoenix transect');
  const meanHotW = sumHotW / hotCnt;
  const meanHotT = sumHotT / hotCnt;
  assert.ok(
    meanHotW > 0.30,
    `Hot unshaded dark-asphalt street cells must produce strong positive buoyancy updraft (w > 0.30 m/s), got ${meanHotW.toFixed(3)} m/s`
  );
  assert.ok(
    meanHotT > hotSlice.ambientTempC + 0.8,
    `Warm heat plume above hot asphalt (${meanHotT.toFixed(2)}°C) must exceed ambient (${hotSlice.ambientTempC.toFixed(2)}°C)`
  );

  // 2. Transform the same transect plaza into a shaded Oak Canopy + Evaporative Mist Plaza
  const coolSolver = new MicroclimateSolver();
  coolSolver.loadLayout(getPresetById('phoenix'));
  for (let y = sliceRow - 4; y <= sliceRow + 4; y++) {
    for (let x = 18; x <= 52; x++) {
      const idx = y * coolSolver.nx + x;
      coolSolver.buildingHeight[idx] = 0;
      if ((x + y) % 2 === 0) {
        coolSolver.groundType[idx] = GROUND.WATER_PLAZA;
        coolSolver.canopyType[idx] = CANOPY.NONE;
      } else {
        coolSolver.groundType[idx] = GROUND.GRASS_PARK;
        coolSolver.canopyType[idx] = CANOPY.OAK_TREE;
      }
    }
  }
  coolSolver.markGeometryDirty();
  coolSolver.resetFields();
  coolSolver.warmup(140);

  const coolSlice = computeVerticalCanyonSlice(coolSolver, { axis: 'x', index: sliceRow });
  assertAllFinite(coolSlice.airTemp, 'phoenixCool.airTemp');
  assertAllFinite(coolSlice.wVel, 'phoenixCool.wVel');

  let sumCoolW = 0;
  let sumCoolT = 0;
  let coolCnt = 0;
  for (let x = 22; x <= 48; x++) {
    const sampleLow = sampleSliceField(coolSlice, x, 6.0);
    sumCoolW += sampleLow.wVel;
    sumCoolT += sampleLow.airTemp;
    coolCnt++;
  }
  const meanCoolW = sumCoolW / coolCnt;
  const meanCoolT = sumCoolT / coolCnt;

  assert.ok(
    meanCoolW < 0.05 && meanHotW > meanCoolW + 0.45,
    `Shaded oak + mist plaza vertical velocity (${meanCoolW.toFixed(3)} m/s) must suppress/invert buoyancy compared to hot asphalt (${meanHotW.toFixed(3)} m/s)`
  );
  assert.ok(
    meanCoolT < meanHotT - 2.0,
    `Shaded oak + mist canyon air plume (${meanCoolT.toFixed(2)}°C) must be >2°C cooler than sun-baked asphalt plume (${meanHotT.toFixed(2)}°C)`
  );
});

test('M15: Vertical slice remains finite and preserves exact solar day/night transition across all 4 presets', () => {
  for (const meta of listPresetMeta()) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(meta.id));
    solver.warmup(60);

    const daySlice = computeVerticalCanyonSlice(solver, { axis: 'x', index: Math.floor(solver.ny / 2) });
    assert.equal(daySlice.solar.isDay, true, `${meta.id} daytime slice should report solar.isDay=true`);
    assert.ok(daySlice.solar.rayDirZ < 0, 'Daytime solar ray vector must point downward (-z)');
    assertAllFinite(daySlice.airTemp, `${meta.id}.day.airTemp`);
    assertAllFinite(daySlice.uPar, `${meta.id}.day.uPar`);
    assertAllFinite(daySlice.wVel, `${meta.id}.day.wVel`);

    // Midnight check
    solver.setEnvironment({ solarHour: 1.5 });
    solver.updateGeometryAndSolar();
    solver.step(2);
    const nightSlice = computeVerticalCanyonSlice(solver, { axis: 'y', index: Math.floor(solver.nx / 2) });
    assert.equal(nightSlice.solar.isDay, false, `${meta.id} midnight slice should report solar.isDay=false`);
    assertAllFinite(nightSlice.airTemp, `${meta.id}.night.airTemp`);
    assertAllFinite(nightSlice.wVel, `${meta.id}.night.wVel`);
  }
});

// ============================================================================
// Milestone M16: WebGL2 Ping-Pong Float-Texture 256×256 D2Q9 MRT LBM Engine
// ============================================================================

test('M16: GLSL ES 3.00 shader suite validates D2Q9 3-MRT collision/streaming, macroscopic curl & uniform/texture contracts', () => {
  const report = validateLbmShaderSources(LBM_SHADERS, LBM_UNIFORM_CONTRACTS);
  assert.equal(report.ok, true, `GLSL ES 3.00 shader validation failed: ${report.errors.join('; ')}`);
  assert.equal(LBM_GPU_DEFAULT_RES, 256, 'Default WebGL2 LBM resolution must be 256×256');
  assert.equal(LBM_GPU_MRT_ATTACHMENTS, 3, 'D2Q9 populations f0..f8 must pack across 3 MRT attachments');

  // Verify every shader begins cleanly with GLSL ES 3.00 header
  for (const [key, src] of Object.entries(LBM_SHADERS)) {
    assert.ok(src.startsWith('#version 300 es\n'), `${key} shader must begin with #version 300 es`);
  }

  // Verify step shader implements Smagorinsky-LES relaxation, bounce-back, porous drag, Zou-He inlet & outflow
  const stepSrc = LBM_SHADERS.step;
  assert.match(stepSrc, /layout\s*\(\s*location\s*=\s*0\s*\)\s*out\s+vec4\s+outF0\s*;/);
  assert.match(stepSrc, /layout\s*\(\s*location\s*=\s*1\s*\)\s*out\s+vec4\s+outF1\s*;/);
  assert.match(stepSrc, /layout\s*\(\s*location\s*=\s*2\s*\)\s*out\s+vec4\s+outF2\s*;/);
  assert.match(stepSrc, /\bisSolidCell\b/, 'Step shader must implement solid building half-way bounce-back');
  assert.match(stepSrc, /\bmask\.g\b/, 'Step shader must apply porous tree canopy drag from mask.g');
  assert.match(stepSrc, /\btauEff\b/, 'Step shader must compute Smagorinsky subgrid eddy viscosity tauEff');
  assert.match(stepSrc, /\brhoB\b/, 'Step shader must implement Zou-He velocity inlet boundary');
  assert.match(stepSrc, /\brTarget\b/, 'Step shader must implement convective outflow boundary with density anchor');

  // Verify macroscopic pass computes velocity, speed magnitude & centered-difference vorticity/curl
  const macroSrc = LBM_SHADERS.macroscopic;
  assert.match(macroSrc, /\bdvdx\s*-\s*dudy\b/, 'Macroscopic shader must compute curl = dv/dx - du/dy');
  assert.match(macroSrc, /\blength\s*\(\s*vec2\s*\(\s*uPhys\s*,\s*vPhys\s*\)\s*\)/, 'Macroscopic shader must compute speed magnitude');

  // Verify RGBA8 pack/unpack round-trip precision for driver-safe macroscopic readback
  const samples = [
    { u: 6.4, v: -3.2, s: 7.15, vort: 0.42 },
    { u: -11.5, v: 8.8, s: 14.48, vort: -0.85 },
    { u: 0.0, v: 0.0, s: 0.0, vort: 0.0 },
  ];
  const packed = new Uint8Array(samples.length * 4);
  const { PACK_MAX_VEL_MS, PACK_MAX_SPEED_MS, PACK_MAX_VORT_INV_S } = LBM_GPU_CONSTANTS;
  for (let i = 0; i < samples.length; i++) {
    packed[i * 4] = Math.round(Math.min(1, Math.max(0, (samples[i].u / PACK_MAX_VEL_MS) * 0.5 + 0.5)) * 255);
    packed[i * 4 + 1] = Math.round(Math.min(1, Math.max(0, (samples[i].v / PACK_MAX_VEL_MS) * 0.5 + 0.5)) * 255);
    packed[i * 4 + 2] = Math.round(Math.min(1, Math.max(0, samples[i].s / PACK_MAX_SPEED_MS)) * 255);
    packed[i * 4 + 3] = Math.round(Math.min(1, Math.max(0, (samples[i].vort / PACK_MAX_VORT_INV_S) * 0.5 + 0.5)) * 255);
  }
  const uOut = new Float32Array(samples.length);
  const vOut = new Float32Array(samples.length);
  const sOut = new Float32Array(samples.length);
  const vortOut = new Float32Array(samples.length);
  unpackMacroRGBA8(packed, samples.length, uOut, vOut, sOut, vortOut);
  for (let i = 0; i < samples.length; i++) {
    assert.ok(Math.abs(uOut[i] - samples[i].u) < 0.15, `u unpack drift too high: ${uOut[i]} vs ${samples[i].u}`);
    assert.ok(Math.abs(vOut[i] - samples[i].v) < 0.15, `v unpack drift too high: ${vOut[i]} vs ${samples[i].v}`);
    assert.ok(Math.abs(sOut[i] - samples[i].s) < 0.12, `speed unpack drift too high: ${sOut[i]} vs ${samples[i].s}`);
    assert.ok(Math.abs(vortOut[i] - samples[i].vort) < 0.02, `vorticity unpack drift too high: ${vortOut[i]} vs ${samples[i].vort}`);
  }
});

test('M16: D2Q9 lattice weights strictly sum to 1.0, opposite vectors are involutions, and equilibrium conserves mass & momentum', () => {
  assert.equal(D2Q9_W.length, 9);
  let wSum = 0;
  for (let k = 0; k < 9; k++) {
    wSum += D2Q9_W[k];
    const opp = D2Q9_OPP[k];
    assert.equal(D2Q9_OPP[opp], k, `D2Q9_OPP[${k}] must be an involution`);
    assert.equal(D2Q9_EX[opp] + D2Q9_EX[k], 0, `D2Q9_EX[${opp}] + D2Q9_EX[${k}] must equal 0`);
    assert.equal(D2Q9_EY[opp] + D2Q9_EY[k], 0, `D2Q9_EY[${opp}] + D2Q9_EY[${k}] must equal 0`);
  }
  assert.ok(Math.abs(wSum - 1.0) < 1e-6, `D2Q9 weights must sum to 1.0, got ${wSum}`);

  const cases = [
    { rho: 1.0, ux: 0.0, uy: 0.0 },
    { rho: 1.0, ux: 0.08, uy: 0.0 },
    { rho: 1.04, ux: -0.06, uy: 0.09 },
    { rho: 0.96, ux: 0.12, uy: -0.11 },
    { rho: 1.12, ux: -0.13, uy: -0.13 },
  ];

  for (const tc of cases) {
    const fEq = computeD2Q9Equilibrium(tc.rho, tc.ux, tc.uy);
    let mass = 0;
    let momX = 0;
    let momY = 0;
    for (let k = 0; k < 9; k++) {
      assert.ok(Number.isFinite(fEq[k]) && fEq[k] > 0, `fEq[${k}] must be finite & positive, got ${fEq[k]}`);
      mass += fEq[k];
      momX += D2Q9_EX[k] * fEq[k];
      momY += D2Q9_EY[k] * fEq[k];
    }
    assert.ok(Math.abs(mass - tc.rho) < 1e-5, `Mass conservation failed: ${mass} vs ${tc.rho}`);
    assert.ok(Math.abs(momX - tc.rho * tc.ux) < 1e-5, `X-momentum conservation failed: ${momX} vs ${tc.rho * tc.ux}`);
    assert.ok(Math.abs(momY - tc.rho * tc.uy) < 1e-5, `Y-momentum conservation failed: ${momY} vs ${tc.rho * tc.uy}`);
  }
});

test('M16: 256×256 obstacle & porous canopy upsampling mask packer preserves building footprints, solid fraction, and drag coefficients', () => {
  for (const meta of listPresetMeta()) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(meta.id));

    // Paint distinct Oak Tree & Shade Sail pockets on Phoenix to verify porous canopy drag packing
    if (meta.id === 'phoenix') {
      solver.applyBrush('tree', 34, 28, 2);
      solver.applyBrush('shade_sail', 42, 28, 1);
    }

    const packed = packUrbanMaskRGBA8(solver.buildingHeight, solver.canopyType, solver.nx, solver.ny, 256, 256);
    assert.equal(packed.width, 256);
    assert.equal(packed.height, 256);
    assert.equal(packed.data.length, 256 * 256 * 4);
    assert.ok(packed.solidCount > 1000, `${meta.id} 256×256 mask should contain upsampled solid building cells`);

    // Solid fraction must match source 72×56 solid fraction within 0.8%
    const fracDiff = Math.abs(packed.solidFraction - packed.srcSolidFraction);
    assert.ok(
      fracDiff < 0.008,
      `${meta.id} solid fraction drift too large: GPU=${packed.solidFraction.toFixed(4)} vs CPU=${packed.srcSolidFraction.toFixed(4)}`
    );

    // Every source building & street cell center must map to matching solid/fluid state & exact canopy drag
    const expectedOakDrag = Math.round(CANOPY_PROPS[CANOPY.OAK_TREE].windDrag * 255);
    const expectedSailDrag = Math.round(CANOPY_PROPS[CANOPY.SHADE_SAIL].windDrag * 255);
    let checkedOak = 0;
    let checkedSail = 0;

    for (let sy = 0; sy < solver.ny; sy++) {
      const gy = Math.min(255, Math.floor(((sy + 0.5) / solver.ny) * 256));
      for (let sx = 0; sx < solver.nx; sx++) {
        const gx = Math.min(255, Math.floor(((sx + 0.5) / solver.nx) * 256));
        const sIdx = sy * solver.nx + sx;
        const off = (gy * 256 + gx) * 4;
        const isSolidSrc = solver.buildingHeight[sIdx] > 0;

        if (isSolidSrc) {
          assert.equal(packed.data[off], 255, `${meta.id} building (${sx},${sy}) must be solid (R=255) on 256×256 mask`);
          assert.equal(packed.data[off + 1], 0, `${meta.id} solid cell (${sx},${sy}) must have G=0 drag`);
          assert.ok(packed.data[off + 2] > 0, `${meta.id} solid cell (${sx},${sy}) must encode positive height in B`);
        } else {
          assert.equal(packed.data[off], 0, `${meta.id} open street (${sx},${sy}) must be fluid (R=0) on 256×256 mask`);
          const cType = solver.canopyType[sIdx];
          if (cType === CANOPY.OAK_TREE) {
            assert.equal(packed.data[off + 1], expectedOakDrag, 'Oak tree cell must pack exact porous windDrag byte');
            checkedOak++;
          } else if (cType === CANOPY.SHADE_SAIL) {
            assert.equal(packed.data[off + 1], expectedSailDrag, 'Shade sail cell must pack exact porous windDrag byte');
            checkedSail++;
          } else {
            assert.equal(packed.data[off + 1], 0, 'Open canopy cell must pack G=0 drag');
          }
        }
        assert.equal(packed.data[off + 3], 255, 'Alpha channel must be 255');
      }
    }

    if (meta.id === 'phoenix') {
      assert.ok(checkedOak >= 5, 'Expected >=5 verified oak tree canopy cells in Phoenix mask');
      assert.ok(checkedSail >= 3, 'Expected >=3 verified shade sail canopy cells in Phoenix mask');
    }
  }
});

test('M16: Headless Node environment performs zero-error graceful fallback to CPU LBM with full physics stability', () => {
  const caps = probeWebGL2LbmSupport();
  assert.equal(caps.supported, false, 'Headless Node must report WebGL2 unsupported cleanly');
  assert.ok(typeof caps.reason === 'string' && caps.reason.length > 0, 'Unsupported probe must report diagnostic reason');

  const gpuBackend = createWebGLLBMSolver({ width: 256, height: 256 });
  assert.equal(gpuBackend.ready, false, 'WebGLLBMSolver must not crash in headless Node and must mark ready=false');
  assert.ok(typeof gpuBackend.fallbackReason === 'string' && gpuBackend.fallbackReason.length > 0);

  const solver = new MicroclimateSolver();
  solver.loadLayout(getPresetById('manhattan'));
  const switchRes = solver.setEngineMode('gpu');
  assert.equal(switchRes.mode, 'cpu', 'Switching to GPU in headless Node must gracefully fall back to CPU');
  assert.equal(switchRes.activeBackend, 'cpu');
  assert.equal(switchRes.fallback, true);
  assert.equal(solver.isGpuActive(), false);
  assert.ok(typeof switchRes.reason === 'string' && switchRes.reason.length > 0);

  // Subsequent simulation steps continue seamlessly on CPU with 0 NaN & strict zero solid velocity
  solver.warmup(30);
  solver.step(4);
  assertAllFinite(solver.uPhys, 'fallback.uPhys');
  assertAllFinite(solver.vPhys, 'fallback.vPhys');
  assertAllFinite(solver.speed, 'fallback.speed');
  assertAllFinite(solver.vorticity, 'fallback.vorticity');
  assertAllFinite(solver.utci, 'fallback.utci');
  for (let i = 0; i < solver.n; i++) {
    if (solver.buildingHeight[i] > 0) {
      assert.equal(solver.speed[i], 0, `Fallback solid cell ${i} speed must remain 0`);
    }
  }

  // Switching explicitly back to 'cpu' clears fallback flag cleanly
  const cpuRes = solver.setEngineMode('cpu');
  assert.equal(cpuRes.mode, 'cpu');
  assert.equal(cpuRes.fallback, false);
  const info = solver.getEngineInfo();
  assert.equal(info.activeBackend, 'cpu');
  assert.equal(info.resolution, `${solver.nx}×${solver.ny}`);
});

test('M17: US EPA AQI breakpoint conversion is exact, strictly monotonic, and classifies all 6 health categories', () => {
  // Exact 2024 US EPA PM2.5 (µg/m³) AQI breakpoints
  assert.equal(pm25ToAQI(-5), 0);
  assert.equal(pm25ToAQI(0), 0);
  assert.ok(Math.abs(pm25ToAQI(9.0) - 50) < 1e-6, `Expected 9.0 µg/m³ -> AQI 50, got ${pm25ToAQI(9.0)}`);
  assert.ok(Math.abs(pm25ToAQI(35.4) - 100) < 1e-6, `Expected 35.4 µg/m³ -> AQI 100, got ${pm25ToAQI(35.4)}`);
  assert.ok(Math.abs(pm25ToAQI(55.4) - 150) < 1e-6, `Expected 55.4 µg/m³ -> AQI 150, got ${pm25ToAQI(55.4)}`);
  assert.ok(Math.abs(pm25ToAQI(125.4) - 200) < 1e-6, `Expected 125.4 µg/m³ -> AQI 200, got ${pm25ToAQI(125.4)}`);
  assert.ok(Math.abs(pm25ToAQI(225.4) - 300) < 1e-6, `Expected 225.4 µg/m³ -> AQI 300, got ${pm25ToAQI(225.4)}`);
  assert.equal(pm25ToAQI(325.4), 500);
  assert.equal(pm25ToAQI(900), 500);

  // Strict monotonicity across fine PM2.5 sweep
  let prev = -1;
  for (let c = 0; c <= 330; c += 3.5) {
    const idx = pm25ToAQI(c);
    assert.ok(Number.isFinite(idx) && idx >= 0 && idx <= 500);
    assert.ok(idx >= prev, `pm25ToAQI must be monotonic at ${c}: ${idx} < ${prev}`);
    prev = idx;
  }

  // NOx -> NO2-equivalent EPA AQI monotonicity & combined AQI max semantics
  assert.equal(noxToAQI(0), 0);
  assert.ok(noxToAQI(200) > noxToAQI(80) && noxToAQI(80) > noxToAQI(20));
  assert.equal(computeCombinedAQI(10.0, 220.0), Math.max(pm25ToAQI(10.0), noxToAQI(220.0)));
  assert.equal(computeCombinedAQI(80.0, 20.0), pm25ToAQI(80.0));

  // Verify breakpoint tables & all 6 EPA AQI health categories
  assert.equal(EPA_PM25_BREAKPOINTS.length, 6);
  assert.equal(EPA_NO2_BREAKPOINTS.length, 6);
  assert.equal(getAQICategory(25).short, 'Good');
  assert.equal(getAQICategory(75).short, 'Moderate');
  assert.equal(getAQICategory(125).short, 'USG');
  assert.equal(getAQICategory(175).short, 'Unhealthy');
  assert.equal(getAQICategory(250).short, 'V. Unhealthy');
  assert.equal(getAQICategory(350).short, 'Hazardous');

  // Traffic level normalization & aliases
  assert.deepEqual(TRAFFIC_LEVEL_ORDER, ['calm', 'rush', 'peak']);
  assert.equal(normalizeTrafficLevel('low'), 'calm');
  assert.equal(normalizeTrafficLevel('rush'), 'rush');
  assert.equal(normalizeTrafficLevel('gridlock'), 'peak');
  assert.ok(TRAFFIC_LEVELS.peak.multiplier > TRAFFIC_LEVELS.rush.multiplier);
  assert.ok(TRAFFIC_LEVELS.rush.multiplier > TRAFFIC_LEVELS.calm.multiplier);
});

test('M17: Coupled Eulerian PM2.5 & NOx solver remains finite and strictly non-negative with zero NaN over 300 steps across all 4 presets', () => {
  for (const meta of listPresetMeta()) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(meta.id));

    // Run 300 coupled LBM + thermal + air-quality steps
    for (let s = 0; s < 300; s++) {
      solver.step(1);
    }

    assertAllFinite(solver.pm25, `${meta.id}.pm25`);
    assertAllFinite(solver.nox, `${meta.id}.nox`);
    assertAllFinite(solver.aqi, `${meta.id}.aqi`);
    assertAllFinite(solver.trafficEmission, `${meta.id}.trafficEmission`);

    let emitterCount = 0;
    for (let i = 0; i < solver.n; i++) {
      assert.ok(solver.pm25[i] >= 0, `${meta.id} pm25[${i}] must be non-negative: ${solver.pm25[i]}`);
      assert.ok(solver.nox[i] >= 0, `${meta.id} nox[${i}] must be non-negative: ${solver.nox[i]}`);
      assert.ok(solver.aqi[i] >= 0 && solver.aqi[i] <= 500, `${meta.id} aqi[${i}] out of [0,500]: ${solver.aqi[i]}`);
      if (solver.buildingHeight[i] > 0) {
        assert.equal(solver.trafficEmission[i], 0, `${meta.id} solid building cell ${i} must have 0 traffic emission`);
      } else if (solver.trafficEmission[i] > 0.2) {
        emitterCount++;
      }
    }

    assert.ok(emitterCount > 50, `${meta.id} must populate automatic arterial traffic emitters, got ${emitterCount}`);

    const stats = solver.computeStats();
    const aq = computeAirQualityStats(solver);
    assert.ok(Math.abs(stats.meanPm25 - aq.meanPm25) < 1e-6);
    assert.ok(stats.meanPm25 > 8.0 && stats.maxPm25 > stats.meanPm25, `${meta.id} expected realistic PM2.5 gradient`);
    assert.ok(stats.meanNox > 10.0 && stats.maxNox > stats.meanNox, `${meta.id} expected realistic NOx gradient`);
    assert.ok(stats.meanAqi > 20 && stats.maxAqi >= stats.meanAqi, `${meta.id} expected valid EPA AQI range`);
    assert.ok(stats.aqiCategory && typeof stats.aqiCategory.short === 'string');
  }
});

test('M17: Traffic intensity scales PM2.5, NOx & AQI monotonically (Peak / Gridlock > Rush Hour > Calm / Low)', () => {
  const runTraffic = (level) => {
    const s = new MicroclimateSolver();
    s.loadLayout(getPresetById('manhattan'));
    s.setTrafficLevel(level);
    s.resetFields();
    s.warmup(140);
    return s.computeStats();
  };

  const calm = runTraffic('low');      // alias for 'calm'
  const rush = runTraffic('rush');
  const peak = runTraffic('gridlock'); // alias for 'peak'

  assert.equal(calm.trafficLevel, 'calm');
  assert.equal(rush.trafficLevel, 'rush');
  assert.equal(peak.trafficLevel, 'peak');

  assert.ok(
    rush.meanPm25 > calm.meanPm25 + 6.0,
    `Rush Hour mean PM2.5 (${rush.meanPm25.toFixed(1)}) must exceed Calm (${calm.meanPm25.toFixed(1)}) by >6 µg/m³`
  );
  assert.ok(
    peak.meanPm25 > rush.meanPm25 + 10.0,
    `Peak/Gridlock mean PM2.5 (${peak.meanPm25.toFixed(1)}) must exceed Rush Hour (${rush.meanPm25.toFixed(1)}) by >10 µg/m³`
  );
  assert.ok(
    peak.maxPm25 > rush.maxPm25 && rush.maxPm25 > calm.maxPm25,
    `Peak max PM2.5 (${peak.maxPm25.toFixed(1)}) > Rush (${rush.maxPm25.toFixed(1)}) > Calm (${calm.maxPm25.toFixed(1)})`
  );
  assert.ok(
    peak.meanNox > rush.meanNox && rush.meanNox > calm.meanNox,
    `Mean NOx must scale Peak (${peak.meanNox.toFixed(1)}) > Rush (${rush.meanNox.toFixed(1)}) > Calm (${calm.meanNox.toFixed(1)})`
  );
  assert.ok(
    peak.meanAqi > rush.meanAqi && rush.meanAqi > calm.meanAqi,
    `Mean EPA AQI must scale Peak (${peak.meanAqi.toFixed(1)}) > Rush (${rush.meanAqi.toFixed(1)}) > Calm (${calm.meanAqi.toFixed(1)})`
  );
});

test('M17: Higher wind speed flushes canyon mean & peak PM2.5 lower than stagnant wind', () => {
  const stagnant = new MicroclimateSolver();
  stagnant.loadLayout(getPresetById('manhattan'));
  stagnant.setTrafficLevel('rush');
  stagnant.setEnvironment({ windSpeedMs: 1.0 });
  stagnant.resetFields();
  stagnant.warmup(180);

  const breezy = new MicroclimateSolver();
  breezy.loadLayout(getPresetById('manhattan'));
  breezy.setTrafficLevel('rush');
  breezy.setEnvironment({ windSpeedMs: 9.0 });
  breezy.resetFields();
  breezy.warmup(180);

  const stagStats = stagnant.computeStats();
  const breezeStats = breezy.computeStats();

  assert.ok(
    breezeStats.meanPm25 < stagStats.meanPm25 * 0.72,
    `Brisk wind (9 m/s) must flush canyon mean PM2.5 strongly lower than stagnant (1 m/s): stag=${stagStats.meanPm25.toFixed(1)}, breezy=${breezeStats.meanPm25.toFixed(1)} µg/m³`
  );
  assert.ok(
    breezeStats.maxPm25 < stagStats.maxPm25 * 0.75,
    `Brisk wind must lower peak canyon PM2.5: stag=${stagStats.maxPm25.toFixed(1)}, breezy=${breezeStats.maxPm25.toFixed(1)} µg/m³`
  );
  assert.ok(
    breezeStats.meanNox < stagStats.meanNox * 0.72,
    `Brisk wind must flush mean NOx: stag=${stagStats.meanNox.toFixed(1)}, breezy=${breezeStats.meanNox.toFixed(1)} ppb`
  );
  assert.ok(
    breezeStats.meanAqi < stagStats.meanAqi - 15,
    `Brisk wind must lower city-wide mean AQI by >15 points: stag=${stagStats.meanAqi.toFixed(1)}, breezy=${breezeStats.meanAqi.toFixed(1)}`
  );
});

test('M17: Oak Tree Canopy dry leaf deposition and Evaporative Mist Plaza wet scavenging measurably lower local & city-wide PM2.5', () => {
  // Untreated Phoenix Sun-Baked Plaza baseline with Rush Hour traffic
  const base = new MicroclimateSolver();
  base.loadLayout(getPresetById('phoenix'));
  base.setTrafficLevel('rush');
  for (let i = 0; i < base.n; i++) {
    if (base.buildingHeight[i] <= 0) {
      base.groundType[i] = GROUND.ASPHALT;
      base.canopyType[i] = CANOPY.NONE;
    }
  }
  base.markGeometryDirty();
  base.resetFields();
  base.warmup(160);
  const baseStats = base.computeStats();

  // Compute baseline PM2.5 specifically on the central E-W arterial (y=13..14, x=20..50)
  // and on the downwind open plaza zone (y=20..24, x=24..46) where arterial emission is 0
  const meanRegionPm = (solver, x0, y0, x1, y1) => {
    let sum = 0;
    let cnt = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const idx = y * solver.nx + x;
        if (solver.buildingHeight[idx] <= 0) {
          sum += solver.pm25[idx];
          cnt++;
        }
      }
    }
    return sum / Math.max(cnt, 1);
  };

  const baseArterialPm = meanRegionPm(base, 20, 13, 50, 14);
  const baseDownwindPm = meanRegionPm(base, 24, 20, 46, 24);

  // 1. Plant Mature Oak Tree Canopies directly over arterial avenue & street corridors (dry leaf deposition)
  // Note: arterial traffic emissions remain active beneath the oak canopies!
  const oakSolver = new MicroclimateSolver();
  oakSolver.loadLayout(getPresetById('phoenix'));
  oakSolver.setTrafficLevel('rush');
  oakSolver.restoreGeometrySnapshot(base.captureGeometrySnapshot());
  for (let y = 12; y <= 43; y++) {
    for (let x = 16; x <= 55; x++) {
      const idx = y * oakSolver.nx + x;
      if (oakSolver.buildingHeight[idx] <= 0) {
        oakSolver.canopyType[idx] = CANOPY.OAK_TREE;
      }
    }
  }
  oakSolver.markGeometryDirty();
  oakSolver.resetFields();
  oakSolver.warmup(160);
  const oakStats = oakSolver.computeStats();
  const oakArterialPm = meanRegionPm(oakSolver, 20, 13, 50, 14);

  // Verify traffic emitters stayed active beneath oak trees (proving dry deposition, not deleted roads!)
  assert.ok(
    oakSolver.trafficEmission[13 * oakSolver.nx + 30] > 0.5,
    'Arterial road emitter must remain active beneath oak tree canopy'
  );
  assert.ok(
    oakArterialPm < baseArterialPm * 0.72,
    `Oak canopy dry leaf deposition must strongly scrub local arterial PM2.5 (base=${baseArterialPm.toFixed(1)}, oak=${oakArterialPm.toFixed(1)} µg/m³)`
  );
  assert.ok(
    oakStats.meanPm25 < baseStats.meanPm25 - 3.0,
    `Oak canopies must lower city-wide mean PM2.5 (base=${baseStats.meanPm25.toFixed(1)}, oak=${oakStats.meanPm25.toFixed(1)} µg/m³)`
  );

  // 2. Add Evaporative Mist Plaza purely on the non-emitting downwind plaza cells (y=20..24, x=24..46)
  // to isolate pure wet particulate scavenging washout on advected traffic plumes
  const mistSolver = new MicroclimateSolver();
  mistSolver.loadLayout(getPresetById('phoenix'));
  mistSolver.setTrafficLevel('rush');
  mistSolver.restoreGeometrySnapshot(base.captureGeometrySnapshot());
  for (let y = 20; y <= 24; y++) {
    for (let x = 24; x <= 46; x++) {
      const idx = y * mistSolver.nx + x;
      if (mistSolver.buildingHeight[idx] <= 0) {
        mistSolver.groundType[idx] = GROUND.WATER_PLAZA;
      }
    }
  }
  mistSolver.markGeometryDirty();
  mistSolver.resetFields();
  mistSolver.warmup(160);
  const mistStats = mistSolver.computeStats();
  const mistDownwindPm = meanRegionPm(mistSolver, 24, 20, 46, 24);

  assert.equal(base.trafficEmission[22 * base.nx + 35], 0, 'Downwind plaza cell should have 0 direct emission');
  assert.ok(
    mistDownwindPm < baseDownwindPm * 0.65,
    `Evaporative Mist Plaza wet scavenging must wash out downwind advected PM2.5 (base=${baseDownwindPm.toFixed(1)}, mist=${mistDownwindPm.toFixed(1)} µg/m³)`
  );
  assert.ok(
    mistStats.meanPm25 < baseStats.meanPm25 - 0.35,
    `Mist Plaza wet scavenging must lower city-wide mean PM2.5 (base=${baseStats.meanPm25.toFixed(2)}, mist=${mistStats.meanPm25.toFixed(2)} µg/m³)`
  );

  // 3. Combined Oak Canopies + Mist Plazas (Auto-Cool Plan) yields even stronger city-wide AQI improvement
  const combined = new MicroclimateSolver();
  combined.loadLayout(getPresetById('phoenix'));
  combined.setTrafficLevel('rush');
  combined.restoreGeometrySnapshot(base.captureGeometrySnapshot());
  applyAutoCoolPlan(combined);
  combined.resetFields();
  combined.warmup(160);
  const combStats = combined.computeStats();

  assert.ok(
    combStats.meanPm25 < baseStats.meanPm25 - 3.5,
    `Combined Oak + Mist Auto-Cool plan must measurably cut city-wide PM2.5 (base=${baseStats.meanPm25.toFixed(1)}, combined=${combStats.meanPm25.toFixed(1)} µg/m³)`
  );
  assert.ok(
    combStats.meanAqi < baseStats.meanAqi - 6.0,
    `Combined Oak + Mist Auto-Cool plan must measurably cut city-wide EPA AQI (base=${baseStats.meanAqi.toFixed(1)}, combined=${combStats.meanAqi.toFixed(1)})`
  );

  // 4. Generic automatic arterial traffic map works on custom/GeoJSON imported cities too
  const barca = importGeoJSON(getSampleGeoJSON('barcelona_eixample'));
  assert.equal(barca.ok, true);
  const geoSolver = new MicroclimateSolver();
  geoSolver.loadLayout(barca.layout);
  geoSolver.warmup(80);
  const geoEmitters = buildArterialTrafficMap(geoSolver, 'barcelona_eixample');
  let geoCount = 0;
  for (let i = 0; i < geoEmitters.length; i++) if (geoEmitters[i] > 0.2) geoCount++;
  assert.ok(geoCount > 40, `Custom GeoJSON district must auto-detect arterial corridors, got ${geoCount}`);
  assertAllFinite(geoSolver.pm25, 'barcelona.pm25');
  assertAllFinite(geoSolver.nox, 'barcelona.nox');
  assertAllFinite(geoSolver.aqi, 'barcelona.aqi');
});

/* ==================== M18: DYNAMIC HUMIDITY PLUME TRANSPORT & LATENT HEAT VAPOR COUPLING ==================== */

test('M18: Magnus saturation vapor pressure, specific humidity roundtrip & Stull wet-bulb satisfy Td <= Tw <= Tair everywhere', () => {
  // Exact Latent Heat of Vaporization physical constant (2.45 MJ/kg)
  assert.equal(LATENT_HEAT_VAP_J_KG, 2.45e6, 'Latent heat of vaporization Lv must be 2.45 MJ/kg');

  // Tetens/Magnus saturation vapor pressure textbook anchors (hPa) & strict monotonicity with T
  const es0 = saturationVaporPressureHpa(0);
  const es20 = saturationVaporPressureHpa(20);
  const es35 = saturationVaporPressureHpa(35);
  assert.ok(Math.abs(es0 - 6.1094) < 0.02, `es(0°C) expected ~6.11 hPa, got ${es0.toFixed(3)}`);
  assert.ok(Math.abs(es20 - 23.33) < 0.15, `es(20°C) expected ~23.33 hPa, got ${es20.toFixed(3)}`);
  assert.ok(Math.abs(es35 - 56.18) < 0.25, `es(35°C) expected ~56.18 hPa, got ${es35.toFixed(3)}`);
  assert.ok(es0 < es20 && es20 < es35, 'Saturation vapor pressure must rise strictly with temperature');

  // Stull (2011) Wet-Bulb accuracy against psychrometric chart anchors
  const p20 = computePsychrometrics(20, 50);
  assert.ok(Math.abs(p20.wetBulbC - 13.7) < 0.35, `Tw(20°C, 50%) expected ~13.7°C, got ${p20.wetBulbC.toFixed(2)}`);
  assert.ok(Math.abs(p20.dewPointC - 9.26) < 0.25, `Td(20°C, 50%) expected ~9.26°C, got ${p20.dewPointC.toFixed(2)}`);

  const pPhx = computePsychrometrics(39, 18);
  assert.ok(pPhx.wetBulbDepressionC > 15.0, `Arid Phoenix (39°C, 18%) must have large wet-bulb depression >15°C, got ${pPhx.wetBulbDepressionC.toFixed(2)}`);

  const pHumid = computePsychrometrics(35, 85);
  assert.ok(pHumid.wetBulbDepressionC < 3.0, `Humid Tropics (35°C, 85%) must have narrow wet-bulb depression <3°C, got ${pHumid.wetBulbDepressionC.toFixed(2)}`);
  assert.ok(
    computeEvaporativeEfficiency(39, 18) > computeEvaporativeEfficiency(35, 85) * 3.0,
    'Evaporative efficiency in arid desert air must vastly exceed humid near-saturated air'
  );

  // Full temperature [-20°C..50°C] x RH [5%..100%] sweep enforcing Td <= Tw <= Tair and q <-> RH roundtrip
  const temps = [-20, -10, 0, 10, 20, 30, 39, 50];
  const rhs = [5, 18, 35, 50, 72, 85, 95, 100];
  for (const T of temps) {
    for (const RH of rhs) {
      const td = computeDewPointC(T, RH);
      const tw = computeWetBulbC(T, RH);
      const q = specificHumidityFromRH(T, RH);
      const rhBack = relativeHumidityFromSpecificHumidity(q, T);

      assert.ok(Number.isFinite(td) && Number.isFinite(tw) && Number.isFinite(q), `Non-finite psychrometric value at T=${T}, RH=${RH}`);
      assert.ok(td <= tw + 1e-6, `Thermodynamic violation Td <= Tw at T=${T}, RH=${RH}: Td=${td.toFixed(3)}, Tw=${tw.toFixed(3)}`);
      assert.ok(tw <= T + 1e-6, `Thermodynamic violation Tw <= Tair at T=${T}, RH=${RH}: Tw=${tw.toFixed(3)}, T=${T}`);
      assert.ok(Math.abs(rhBack - RH) < 0.25, `q <-> RH roundtrip drift at T=${T}, RH=${RH}: got ${rhBack.toFixed(3)}`);
      if (RH === 100) {
        assert.ok(Math.abs(td - T) < 1e-4 && Math.abs(tw - T) < 1e-4, `At RH=100%, Td == Tw == Tair must hold (T=${T})`);
      }
    }
  }

  // UTCI humidity coupling check: higher RH strictly raises feels-like UTCI in warm air
  assert.ok(
    computeUTCI(35, 48, 2.0, 80) > computeUTCI(35, 48, 2.0, 20) + 2.0,
    'Higher relative humidity must measurably increase warm-weather UTCI mugginess stress'
  );
  assert.equal(getHumidityCategory(18, 20).id, 'arid');
  assert.equal(getHumidityCategory(75, 30).id, 'oppressive');
});

test('M18: Evaporative Mist Plaza creates a positive downwind RH plume, cools sensible air via latent heat & Oak/Green-Roof transpiration scales with solar and VPD', () => {
  const base = new MicroclimateSolver();
  base.loadLayout(getPresetById('phoenix'));
  for (let i = 0; i < base.n; i++) {
    if (base.buildingHeight[i] <= 0) {
      base.groundType[i] = GROUND.ASPHALT;
      base.canopyType[i] = CANOPY.NONE;
    }
  }
  base.setEnvironment({ humidityPct: 18, windDirDeg: 270, windSpeedMs: 4.6, peakAmbientC: 38.5, solarHour: 14.5 });
  base.markGeometryDirty();
  base.resetFields();
  base.warmup(140);

  const mist = new MicroclimateSolver();
  mist.loadLayout(getPresetById('phoenix'));
  mist.restoreGeometrySnapshot(base.captureGeometrySnapshot());
  for (let y = 22; y <= 28; y++) {
    for (let x = 24; x <= 29; x++) {
      const idx = y * mist.nx + x;
      if (mist.buildingHeight[idx] <= 0) mist.groundType[idx] = GROUND.WATER_PLAZA;
    }
  }
  mist.setEnvironment({ humidityPct: 18, windDirDeg: 270, windSpeedMs: 4.6, peakAmbientC: 38.5, solarHour: 14.5 });
  mist.markGeometryDirty();
  mist.resetFields();
  mist.warmup(140);

  // Measure strictly downwind of the Mist Plaza (x=30..38, y=22..28 where ground is still asphalt)
  let baseDownRh = 0;
  let mistDownRh = 0;
  let baseDownQ = 0;
  let mistDownQ = 0;
  let baseDownT = 0;
  let mistDownT = 0;
  let cnt = 0;
  for (let y = 22; y <= 28; y++) {
    for (let x = 30; x <= 38; x++) {
      const idx = y * base.nx + x;
      if (base.buildingHeight[idx] <= 0 && mist.groundType[idx] === GROUND.ASPHALT) {
        baseDownRh += base.relHumidity[idx];
        mistDownRh += mist.relHumidity[idx];
        baseDownQ += base.specificHumidity[idx];
        mistDownQ += mist.specificHumidity[idx];
        baseDownT += base.airTemp[idx];
        mistDownT += mist.airTemp[idx];
        cnt++;
      }
    }
  }
  assert.ok(cnt > 20, 'Must sample at least 20 open downwind cells');
  const dRhDown = (mistDownRh - baseDownRh) / cnt;
  const dQDown = (mistDownQ - baseDownQ) / cnt;
  const dTDown = (mistDownT - baseDownT) / cnt;

  assert.ok(
    dQDown > 0.45,
    `Mist Plaza must advect a positive specific-humidity vapor plume downwind (dQ=${dQDown.toFixed(2)} g/kg)`
  );
  assert.ok(
    dRhDown > 5.0,
    `Mist Plaza must create a strong positive downwind RH plume (dRH=+${dRhDown.toFixed(1)}%)`
  );
  assert.ok(
    dTDown < -2.0,
    `Mist Plaza latent heat absorption must cool downwind sensible air temperature (dT=${dTDown.toFixed(2)}°C)`
  );

  // Verify Oak Tree Canopy & Living Green Roof transpiration scales with solar irradiance & VPD
  const dayTree = new MicroclimateSolver();
  dayTree.loadLayout(getPresetById('phoenix'));
  dayTree.setEnvironment({ humidityPct: 22, solarHour: 13.5, peakAmbientC: 37.0 });
  for (let y = 22; y <= 26; y++) {
    for (let x = 24; x <= 28; x++) {
      const idx = y * dayTree.nx + x;
      if (dayTree.buildingHeight[idx] <= 0) dayTree.canopyType[idx] = CANOPY.OAK_TREE;
    }
  }
  // Add a Living Green Roof on a building cell
  const bldIdx = 6 * dayTree.nx + 10;
  assert.ok(dayTree.buildingHeight[bldIdx] > 0, 'Test building cell must be solid');
  dayTree.roofType[bldIdx] = ROOF.GREEN_ROOF;
  dayTree.markGeometryDirty();
  dayTree.resetFields();
  dayTree.warmup(60);

  const nightTree = new MicroclimateSolver();
  nightTree.loadLayout(getPresetById('phoenix'));
  nightTree.restoreGeometrySnapshot(dayTree.captureGeometrySnapshot());
  nightTree.setEnvironment({ humidityPct: 22, solarHour: 2.5, peakAmbientC: 37.0 });
  nightTree.markGeometryDirty();
  nightTree.resetFields();
  nightTree.warmup(60);

  const treeCellIdx = 24 * dayTree.nx + 26;
  assert.ok(
    dayTree.evapFlux[treeCellIdx] > nightTree.evapFlux[treeCellIdx] * 2.5,
    `Oak canopy midday transpiration (${dayTree.evapFlux[treeCellIdx].toFixed(4)}) must strictly exceed night (${nightTree.evapFlux[treeCellIdx].toFixed(4)})`
  );
  assert.ok(
    dayTree.evapFlux[bldIdx] > nightTree.evapFlux[bldIdx] * 2.5,
    `Living Green Roof midday transpiration (${dayTree.evapFlux[bldIdx].toFixed(4)}) must strictly exceed night (${nightTree.evapFlux[bldIdx].toFixed(4)})`
  );
});

test('M18: Evaporative Mist Plaza cooling delta in arid 18% RH strictly exceeds humid 85% RH due to wet-bulb depression physics', () => {
  const measureMistCooling = (ambientRh) => {
    const base = new MicroclimateSolver();
    base.loadLayout(getPresetById('phoenix'));
    for (let i = 0; i < base.n; i++) {
      if (base.buildingHeight[i] <= 0) {
        base.groundType[i] = GROUND.ASPHALT;
        base.canopyType[i] = CANOPY.NONE;
      }
    }
    base.setEnvironment({ humidityPct: ambientRh, windDirDeg: 270, windSpeedMs: 4.5, peakAmbientC: 37.0, solarHour: 14.5 });
    base.markGeometryDirty();
    base.resetFields();
    base.warmup(140);

    const mist = new MicroclimateSolver();
    mist.loadLayout(getPresetById('phoenix'));
    mist.restoreGeometrySnapshot(base.captureGeometrySnapshot());
    for (let y = 23; y <= 27; y++) {
      for (let x = 25; x <= 29; x++) {
        const idx = y * mist.nx + x;
        if (mist.buildingHeight[idx] <= 0) mist.groundType[idx] = GROUND.WATER_PLAZA;
      }
    }
    mist.setEnvironment({ humidityPct: ambientRh, windDirDeg: 270, windSpeedMs: 4.5, peakAmbientC: 37.0, solarHour: 14.5 });
    mist.markGeometryDirty();
    mist.resetFields();
    mist.warmup(140);

    let plazaCoolSum = 0;
    let plazaCnt = 0;
    let downCoolSum = 0;
    let downCnt = 0;
    let latentSum = 0;

    for (let y = 23; y <= 27; y++) {
      for (let x = 25; x <= 29; x++) {
        const idx = y * base.nx + x;
        if (base.buildingHeight[idx] <= 0) {
          plazaCoolSum += base.airTemp[idx] - mist.airTemp[idx];
          latentSum += -mist.latentCoolingRate[idx];
          plazaCnt++;
        }
      }
      for (let x = 30; x <= 36; x++) {
        const idx = y * base.nx + x;
        if (base.buildingHeight[idx] <= 0) {
          downCoolSum += base.airTemp[idx] - mist.airTemp[idx];
          downCnt++;
        }
      }
    }

    return {
      plazaCoolingC: plazaCoolSum / Math.max(plazaCnt, 1),
      downwindCoolingC: downCoolSum / Math.max(downCnt, 1),
      meanLatentRateC: latentSum / Math.max(plazaCnt, 1),
      plazaMeanRh: mist.relHumidity[25 * mist.nx + 27],
    };
  };

  const arid = measureMistCooling(18);
  const humid = measureMistCooling(85);

  assert.ok(
    arid.plazaCoolingC > humid.plazaCoolingC * 1.8,
    `Arid 18% RH mist cooling (${arid.plazaCoolingC.toFixed(2)}°C) must vastly exceed humid 85% RH (${humid.plazaCoolingC.toFixed(2)}°C)`
  );
  assert.ok(
    arid.downwindCoolingC > humid.downwindCoolingC * 1.6,
    `Arid 18% RH downwind mist cooling (${arid.downwindCoolingC.toFixed(2)}°C) must strictly exceed humid 85% RH (${humid.downwindCoolingC.toFixed(2)}°C)`
  );
  assert.ok(
    arid.meanLatentRateC > humid.meanLatentRateC * 3.0,
    `Arid latent cooling rate (${arid.meanLatentRateC.toFixed(3)}°C/step) must vastly exceed humid rate (${humid.meanLatentRateC.toFixed(3)}°C/step)`
  );
  assert.ok(
    humid.plazaMeanRh > arid.plazaMeanRh + 35.0,
    `Humid plaza RH (${humid.plazaMeanRh.toFixed(1)}%) must remain far above arid plaza RH (${arid.plazaMeanRh.toFixed(1)}%)`
  );
});

test('M18: RH stays strictly clamped in [5%, 100%] with zero NaN and Td <= Tw <= Tair over 300 coupled steps across all 4 presets', () => {
  const presetIds = ['phoenix', 'manhattan', 'mediterranean', 'tokyo'];
  const meanRhs = {};

  for (const id of presetIds) {
    const solver = new MicroclimateSolver();
    solver.loadLayout(getPresetById(id));
    for (let s = 0; s < 150; s++) {
      solver.step(2); // 300 coupled LBM + humidity + thermal + plume + AQ steps
    }

    assertAllFinite(solver.specificHumidity, `${id}.specificHumidity`);
    assertAllFinite(solver.relHumidity, `${id}.relHumidity`);
    assertAllFinite(solver.dewPoint, `${id}.dewPoint`);
    assertAllFinite(solver.wetBulb, `${id}.wetBulb`);
    assertAllFinite(solver.latentCoolingRate, `${id}.latentCoolingRate`);
    assertAllFinite(solver.evapFlux, `${id}.evapFlux`);
    assertAllFinite(solver.utci, `${id}.utci`);

    for (let i = 0; i < solver.n; i++) {
      const rh = solver.relHumidity[i];
      const td = solver.dewPoint[i];
      const tw = solver.wetBulb[i];
      const ta = solver.airTemp[i];
      assert.ok(
        rh >= RH_MIN_PCT - 1e-4 && rh <= RH_MAX_PCT + 1e-4,
        `${id}: relHumidity[${i}] out of [5%, 100%]: ${rh}`
      );
      assert.ok(
        td <= tw + 1e-3 && tw <= ta + 1e-3,
        `${id}: psychrometric ordering violated at ${i}: Td=${td.toFixed(2)}, Tw=${tw.toFixed(2)}, Ta=${ta.toFixed(2)}`
      );
      assert.ok(
        solver.specificHumidity[i] > 0 && solver.latentCoolingRate[i] <= 1e-6,
        `${id}: specific humidity must be positive and latent cooling rate <= 0 at ${i}`
      );
    }

    const stats = solver.computeStats();
    assert.ok(Number.isFinite(stats.meanRh) && stats.meanRh >= 5 && stats.meanRh <= 100);
    assert.ok(Number.isFinite(stats.meanDewPoint) && Number.isFinite(stats.meanWetBulb));
    meanRhs[id] = stats.meanRh;
  }

  // City climate humidity initialization check: Humid Tokyo strictly exceeds Arid Phoenix
  assert.ok(
    meanRhs.tokyo > meanRhs.phoenix + 35.0,
    `Humid Tokyo mean RH (${meanRhs.tokyo.toFixed(1)}%) must vastly exceed Arid Phoenix (${meanRhs.phoenix.toFixed(1)}%)`
  );
});

// ==================== MILESTONE M19: GUIDED URBAN-COOLING CHALLENGES & SCORED SCENARIOS ====================

test('M19: All 5 curated missions load cleanly with valid preset/climate/wind/humidity state and untouched baselines start uncompleted with 0 passed cooling targets', () => {
  const missions = listMissions();
  assert.equal(missions.length, 5, 'Expected exactly 5 curated climate engineering missions');
  assert.equal(MISSIONS.length, 5);

  const expectedIds = [
    'desert_oasis',
    'manhattan_smog',
    'humid_tropics',
    'heat_dome_survival',
    'courtyard_zero_water',
  ];
  assert.deepEqual(
    missions.map((m) => m.id),
    expectedIds,
    'Mission roster must match the 5 curated M19 scenarios'
  );

  for (const m of missions) {
    assert.equal(getMissionById(m.id).id, m.id);
    assert.ok(m.hints.length >= 3, `${m.id} must provide contextual engineering hints`);

    const solver = new MicroclimateSolver();
    const baseline = new MicroclimateSolver();
    const setup = setupMissionScenario(m.id, solver, baseline, { warmupSteps: 16 });

    assert.equal(solver.presetId, m.presetId, `${m.id} preset mismatch`);
    assert.equal(solver.climateScenario, m.climateScenario, `${m.id} climate scenario mismatch`);
    assert.ok(Number.isFinite(solver.windSpeedMs) && solver.windSpeedMs > 0.5, `${m.id} invalid wind speed`);
    assert.ok(
      Math.abs(solver.humidityPct - m.humidityPct) <= 1.0,
      `${m.id} expected humidity ~${m.humidityPct}%, got ${solver.humidityPct}%`
    );
    assert.ok(
      Math.abs(solver.solarHour - m.solarHour) < 0.05,
      `${m.id} expected solarHour ${m.solarHour}, got ${solver.solarHour}`
    );
    assert.ok(setup.routeStart && setup.routeEnd, `${m.id} must supply valid walkable A/B endpoints`);
    assertAllFinite(solver.utci, `${m.id}.utci`);
    assertAllFinite(solver.aqi, `${m.id}.aqi`);
    assertAllFinite(solver.relHumidity, `${m.id}.relHumidity`);

    const ev = evaluateMission(m.id, solver, baseline, {
      routeStart: setup.routeStart,
      routeEnd: setup.routeEnd,
    });
    assert.equal(ev.completed, false, `${m.id} untouched baseline must start uncompleted`);
    assert.equal(
      ev.passedTargetsCount,
      0,
      `${m.id} untouched baseline must have 0 passed cooling/AQI/shade targets, got ${ev.passedTargetsCount}`
    );
    assert.equal(ev.score, 0, `${m.id} untouched baseline score must be 0`);
    assert.equal(ev.grade, null, `${m.id} untouched baseline must have no completion grade`);
    assert.equal(ev.stars, 0, `${m.id} untouched baseline must have 0 stars`);
    assert.ok(ev.hint && ev.hint.length > 10, `${m.id} must provide a contextual hint`);
  }
});

test('M19: Budget-optimized & targeted interventions pass Desert Oasis ($400k) and Courtyard Zero-Water Passive missions with valid S/A/B score in [0, 100]', () => {
  // 1. Desert Oasis Under $400k (Phoenix Plaza, Summer 14:30)
  {
    const m = getMissionById('desert_oasis');
    const solver = new MicroclimateSolver();
    const baseline = new MicroclimateSolver();
    setupMissionScenario(m.id, solver, baseline, { warmupSteps: 36 });

    // Deploy budget-optimized Central Plaza mix under $400k:
    // Full Cool Limestone base ($520/cell) + Shade Sails on every hotspot >= 46.5°C
    const z = m.focusZone;
    let spent = 0;
    for (let y = z.y0; y <= z.y1; y++) {
      for (let x = z.x0; x <= z.x1; x++) {
        const idx = y * solver.nx + x;
        if (solver.buildingHeight[idx] > 0) continue;
        if (
          solver.groundType[idx] !== GROUND.COOL_LIMESTONE &&
          solver.groundType[idx] !== GROUND.WATER_PLAZA &&
          spent + UNIT_ECONOMICS.limestone.capexUSD <= 398000
        ) {
          solver.groundType[idx] = GROUND.COOL_LIMESTONE;
          spent += UNIT_ECONOMICS.limestone.capexUSD;
        }
      }
    }
    solver.markGeometryDirty();
    solver.warmup(28);

    // Rank hottest sunlit plaza cells & cap with Shade Sails strictly within $400k
    const hot = [];
    for (let y = z.y0; y <= z.y1; y++) {
      for (let x = z.x0; x <= z.x1; x++) {
        const idx = y * solver.nx + x;
        if (
          solver.buildingHeight[idx] <= 0 &&
          solver.canopyType[idx] === CANOPY.NONE &&
          solver.groundType[idx] !== GROUND.WATER_PLAZA
        ) {
          hot.push(idx);
        }
      }
    }
    hot.sort((a, b) => solver.utci[b] - solver.utci[a]);
    for (const idx of hot) {
      if (spent + UNIT_ECONOMICS.shade_sail.capexUSD > 398000) break;
      solver.canopyType[idx] = CANOPY.SHADE_SAIL;
      spent += UNIT_ECONOMICS.shade_sail.capexUSD;
    }
    solver.markGeometryDirty();
    solver.warmup(28);

    const ev = evaluateMission(m.id, solver, baseline);
    assert.equal(ev.completed, true, `Desert Oasis must pass, got: ${JSON.stringify(ev.objectives.map((o) => [o.id, o.currentText, o.passed]))}`);
    assert.ok(ev.metrics.meanUtciDrop >= 2.5, `Expected mean UTCI drop >= 2.5°C, got ${ev.metrics.meanUtciDrop.toFixed(2)}°C`);
    assert.ok(ev.metrics.curPeakUtci < 47.0, `Expected peak UTCI < 47.0°C, got ${ev.metrics.curPeakUtci.toFixed(2)}°C`);
    assert.ok(ev.metrics.totalCapexUSD <= 400000, `Expected CapEx <= $400k, got $${ev.metrics.totalCapexUSD}`);
    assert.ok(ev.score >= 70 && ev.score <= 100, `Score must be in [70, 100], got ${ev.score}`);
    assert.ok(['S', 'A', 'B'].includes(ev.grade), `Expected S/A/B grade for strong Desert Oasis clear, got ${ev.grade}`);
    assert.ok(ev.stars >= 2 && ev.stars <= 3);
  }

  // 2. Courtyard Zero-Water Passive Cooling (Mediterranean Courtyard)
  {
    const m = getMissionById('courtyard_zero_water');
    const solver = new MicroclimateSolver();
    const baseline = new MicroclimateSolver();
    setupMissionScenario(m.id, solver, baseline, { warmupSteps: 22 });

    // Apply strictly zero-water passive interventions: Cool Limestone + Plaza Shade Sails + rain-fed Green Roofs
    for (let i = 0; i < solver.n; i++) {
      if (solver.buildingHeight[i] > 0) {
        if (i % 5 === 0) solver.roofType[i] = ROOF.GREEN_ROOF;
      } else if (solver.groundType[i] === GROUND.ASPHALT || solver.groundType[i] === GROUND.CONCRETE) {
        solver.groundType[i] = GROUND.COOL_LIMESTONE;
        if (solver.canopyType[i] === CANOPY.NONE) {
          solver.canopyType[i] = CANOPY.SHADE_SAIL;
        }
      }
    }
    solver.markGeometryDirty();
    solver.warmup(24);

    const ev = evaluateMission(m.id, solver, baseline);
    assert.equal(ev.completed, true, `Zero-Water Passive mission must pass, got: ${JSON.stringify(ev.objectives.map((o) => [o.id, o.currentText, o.passed]))}`);
    assert.ok(ev.metrics.peakUtciDrop >= 2.0, `Expected peak UTCI drop >= 2.0°C, got ${ev.metrics.peakUtciDrop.toFixed(2)}°C`);
    assert.equal(ev.metrics.activeWaterM3PerDay, 0, 'Active water usage must be strictly 0 m³/day');
    assert.ok(ev.score >= 76 && ev.score <= 100, `Expected score in [76, 100], got ${ev.score}`);
    assert.ok(['S', 'A', 'B'].includes(ev.grade), `Expected S/A/B grade, got ${ev.grade}`);

    // Verify adding even a single Mist Plaza on an open street immediately violates the strict 0 m³/day constraint
    const appliedMist = solver.applyBrush('water', 4, 20, 0);
    assert.equal(appliedMist, true, 'Mist brush must paint onto open street cell (4, 20)');
    const violatedEv = evaluateMission(m.id, solver, baseline);
    assert.equal(violatedEv.completed, false, 'Adding mist water must invalidate Zero-Water Passive mission');
    const waterObj = violatedEv.objectives.find((o) => o.id === 'zero_water');
    assert.equal(waterObj.violated, true, 'zero_water constraint must be flagged as violated');
  }
});

test('M19: Humid Tropics Trap rejects excessive water misting while passing with passive shade + cool limestone, plus Manhattan AQI/Shade, Heat Dome & headless persistence', () => {
  // 1. Humid Tropics Trap (Tokyo Alley, 75% Humid RH)
  {
    const m = getMissionById('humid_tropics');
    const solver = new MicroclimateSolver();
    const baseline = new MicroclimateSolver();
    setupMissionScenario(m.id, solver, baseline, { warmupSteps: 20 });

    // Excessive water misting (> 55 mist cells => > 23 m³/day > 20 m³/day cap) MUST be rejected
    let mistPlaced = 0;
    for (let y = 4; y < solver.ny - 4 && mistPlaced < 60; y++) {
      for (let x = 4; x < solver.nx - 4 && mistPlaced < 60; x++) {
        const idx = y * solver.nx + x;
        if (solver.buildingHeight[idx] <= 0 && solver.groundType[idx] === GROUND.ASPHALT) {
          solver.groundType[idx] = GROUND.WATER_PLAZA;
          mistPlaced++;
        }
      }
    }
    solver.markGeometryDirty();
    solver.warmup(18);
    const wetEv = evaluateMission(m.id, solver, baseline);
    assert.equal(wetEv.completed, false, 'Excessive mist water (>20 m³/day) must fail Humid Tropics Trap');
    assert.ok(wetEv.metrics.waterM3PerDay > 20.0, `Expected water > 20 m³/day, got ${wetEv.metrics.waterM3PerDay.toFixed(1)}`);
    assert.equal(wetEv.objectives.find((o) => o.id === 'water_cap').violated, true);

    // Reset and solve cleanly using dry Cool Limestone + Shade Sails (0 water!)
    setupMissionScenario(m.id, solver, baseline, { warmupSteps: 18 });
    for (let i = 0; i < solver.n; i++) {
      if (solver.buildingHeight[i] <= 0 && solver.groundType[i] === GROUND.ASPHALT) {
        solver.groundType[i] = GROUND.COOL_LIMESTONE;
        if (i % 3 === 0 && solver.canopyType[i] === CANOPY.NONE) {
          solver.canopyType[i] = CANOPY.SHADE_SAIL;
        }
      }
    }
    solver.markGeometryDirty();
    solver.warmup(20);
    const dryEv = evaluateMission(m.id, solver, baseline);
    assert.equal(dryEv.completed, true, `Dry passive Tokyo solution must pass, got: ${JSON.stringify(dryEv.objectives.map((o) => [o.id, o.currentText, o.passed]))}`);
    assert.ok(dryEv.metrics.meanUtciDrop >= 1.5);
    assert.ok(dryEv.metrics.waterM3PerDay <= 20.0);
    assert.ok(['S', 'A', 'B'].includes(dryEv.grade));
  }

  // 2. Manhattan Canyon Smog & Heat Rescue (AQI drop >= 10 + Cool Path shade >= 65%)
  {
    const m = getMissionById('manhattan_smog');
    const solver = new MicroclimateSolver();
    const baseline = new MicroclimateSolver();
    const setup = setupMissionScenario(m.id, solver, baseline, { warmupSteps: 26 });
    const baseRoute = computePedestrianRoutes(baseline, setup.routeStart, setup.routeEnd);

    for (let i = 0; i < solver.n; i++) {
      if (solver.buildingHeight[i] <= 0 && solver.trafficEmission[i] > 0.5) {
        const x = i % solver.nx;
        const y = (i - x) / solver.nx;
        if ((x + y) % 2 === 0) solver.canopyType[i] = CANOPY.OAK_TREE;
        else if (x % 6 === 0) solver.groundType[i] = GROUND.WATER_PLAZA;
      }
    }
    for (const c of baseRoute.coolest.cells) {
      const idx = c.y * solver.nx + c.x;
      if (solver.buildingHeight[idx] <= 0 && solver.groundType[idx] !== GROUND.WATER_PLAZA) {
        solver.canopyType[idx] = CANOPY.OAK_TREE;
      }
    }
    solver.markGeometryDirty();
    solver.warmup(28);

    const ev = evaluateMission(m.id, solver, baseline, {
      routeStart: setup.routeStart,
      routeEnd: setup.routeEnd,
    });
    assert.equal(ev.completed, true, `Manhattan Smog Rescue must pass, got: ${JSON.stringify(ev.objectives.map((o) => [o.id, o.currentText, o.passed]))}`);
    assert.ok(ev.metrics.meanAqiDrop >= 10.0, `Expected AQI drop >= 10, got ${ev.metrics.meanAqiDrop.toFixed(1)}`);
    assert.ok(ev.metrics.coolPathShadePct >= 65.0, `Expected Cool Path shade >= 65%, got ${ev.metrics.coolPathShadePct.toFixed(1)}%`);
  }

  // 3. Extreme Heat Dome Survival (>= 40% reduction in >46°C walkable fraction under $600k)
  {
    const m = getMissionById('heat_dome_survival');
    const solver = new MicroclimateSolver();
    const baseline = new MicroclimateSolver();
    setupMissionScenario(m.id, solver, baseline, { warmupSteps: 22 });

    const z = m.focusZone;
    const baseZone = computeZoneThermalMetrics(baseline, z);
    assert.ok(baseZone.extremeHeatPct > 90, `Heat Dome baseline plaza must be >90% Extreme Heat, got ${baseZone.extremeHeatPct.toFixed(1)}%`);

    let spent = 0;
    for (let y = z.y0; y <= z.y1; y++) {
      for (let x = z.x0; x <= z.x1; x++) {
        const idx = y * solver.nx + x;
        if (solver.buildingHeight[idx] > 0) continue;
        if (x % 4 === 0 && y % 4 === 0 && spent + 2600 <= 596000) {
          solver.groundType[idx] = GROUND.WATER_PLAZA;
          spent += 2600;
        } else if (spent + 2200 <= 596000) {
          solver.canopyType[idx] = CANOPY.OAK_TREE;
          solver.groundType[idx] = GROUND.GRASS_PARK;
          spent += 2200;
        }
      }
    }
    solver.markGeometryDirty();
    solver.warmup(26);

    const ev = evaluateMission(m.id, solver, baseline);
    assert.equal(ev.completed, true, `Heat Dome Survival must pass, got: ${JSON.stringify(ev.objectives.map((o) => [o.id, o.currentText, o.passed]))}`);
    assert.ok(ev.metrics.extremeHeatReductionPct >= 40.0);
    assert.ok(ev.metrics.totalCapexUSD <= 600000);
    assert.ok(ev.score >= 70 && ev.score <= 100);
  }

  // 4. Deterministic S/A/B/C grading tiers & safe headless persistence fallback
  assert.equal(GRADE_TIERS.length, 4);
  assert.equal(scoreToGrade(95, true).grade, 'S');
  assert.equal(scoreToGrade(86, true).grade, 'A');
  assert.equal(scoreToGrade(78, true).grade, 'B');
  assert.equal(scoreToGrade(71, true).grade, 'C');
  assert.equal(scoreToGrade(68, false).grade, null);

  resetMissionProgress();
  const r1 = recordMissionResult('desert_oasis', { completed: true, score: 82, grade: 'B', stars: 2 });
  assert.equal(r1.newlyCompleted, true);
  assert.equal(r1.progress.desert_oasis.bestScore, 82);
  const r2 = recordMissionResult('desert_oasis', { completed: true, score: 94, grade: 'S', stars: 3 });
  assert.equal(r2.isNewBest, true);
  assert.equal(loadMissionProgress().desert_oasis.bestGrade, 'S');
  resetMissionProgress();
  assert.deepEqual(loadMissionProgress(), {});
});

/* ==================== M20: HIGH-RESOLUTION ARCHITECTURAL REPORT & SVG/PNG POSTER EXPORTER ==================== */

let _m20CachedFixture = null;
function getM20Fixture() {
  if (_m20CachedFixture) return _m20CachedFixture;
  const preset = getPresetById('phoenix');
  const baseline = new MicroclimateSolver();
  baseline.loadLayout(preset);
  baseline.warmup(14);

  const treated = new MicroclimateSolver();
  treated.loadLayout(preset);
  applyAutoCoolPlan(treated);
  treated.warmup(14);

  const defRoute = getDefaultRouteEndpoints('phoenix', treated);
  const routeData = computePedestrianRoutes(treated, defRoute.start, defRoute.end);
  const diurnalProfile = computeDiurnalProfile(treated, baseline);
  _m20CachedFixture = { preset, baseline, treated, routeData, diurnalProfile };
  return _m20CachedFixture;
}

test('M20: Self-contained 1600x1000 vector SVG poster renders cleanly in Dark Obsidian and Light Print themes with zero external URLs', () => {
  assert.equal(POSTER_WIDTH, 1600);
  assert.equal(POSTER_HEIGHT, 1000);

  const { baseline, treated, routeData, diurnalProfile } = getM20Fixture();
  assert.equal(routeData.reachable, true);

  const commonOpts = {
    cityMeta: { id: 'phoenix', name: 'Phoenix Sun-Baked Plaza & Civic Core', shortName: 'Phoenix Plaza' },
    routeData,
    diurnalProfile,
    unit: 'C',
  };

  for (const themeKey of ['dark', 'print']) {
    const res = exportClimatePosterSvg(treated, baseline, { ...commonOpts, theme: themeKey, layer: 'utci' });
    const svg = res.svg;

    assert.equal(res.width, 1600);
    assert.equal(res.height, 1000);
    assert.equal(res.theme, themeKey);
    assert.ok(svg.startsWith('<svg viewBox="0 0 1600 1000" width="1600" height="1000"'), `SVG (${themeKey}) must start with 1600x1000 root`);
    assert.ok(svg.trim().endsWith('</svg>'), `SVG (${themeKey}) must close with </svg>`);

    // Strict zero-external-URL guard (no http:// or https:// anywhere in exported SVG)
    assert.equal(/https?:\/\//i.test(svg), false, `SVG (${themeKey}) must contain zero http:// or https:// URLs`);
    assert.equal(/\b(NaN|Infinity|undefined)\b/.test(svg), false, `SVG (${themeKey}) must contain zero NaN/Infinity/undefined`);

    // Theme-specific paper/obsidian sheet fill & XML escaping (& -> &amp;)
    assert.ok(svg.includes(`fill="${POSTER_THEMES[themeKey].sheetBg}"`), `SVG (${themeKey}) must apply theme sheet background`);
    assert.ok(svg.includes('Phoenix Sun-Baked Plaza &amp; Civic Core'), `SVG (${themeKey}) must XML-escape district title`);

    // Core architectural poster sections: Plan map, buildings, green roofs, trees, wind vectors, Coolest vs Shortest route
    assert.ok(svg.includes('id="poster-heatmap"'), 'SVG must include scaled thermal heat-map grid');
    assert.ok(svg.includes('id="poster-buildings"'), 'SVG must include building footprints');
    assert.ok(svg.includes('id="poster-green-roofs"'), 'SVG must include living green roofs');
    assert.ok(svg.includes('id="poster-trees"'), 'SVG must include mature oak tree canopies');
    assert.ok(svg.includes('id="poster-wind-vectors"'), 'SVG must include wind vector arrows');
    assert.ok(svg.includes('id="poster-routes"'), 'SVG must include Coolest vs Shortest pedestrian route overlay');

    // Title block metadata, UTCI / AQI / RH KPIs, 24h diurnal sparkline & Cooling Budget / ROI bar
    assert.ok(svg.includes('33.45°N') && svg.includes('Jun 21') && svg.includes('14:30'), 'SVG must include latitude, date, and solar hour');
    assert.ok(svg.includes('MEAN STREET UTCI') && svg.includes('US EPA AQI') && svg.includes('HUMIDITY &amp; WET-BULB'), 'SVG must include UTCI/AQI/RH KPI tiles');
    assert.ok(svg.includes('24-HOUR DIURNAL UTCI PROFILE') && svg.includes('Saved +'), 'SVG must embed 24h diurnal curve with Degree-Hours Saved callout');
    assert.ok(svg.includes('COOLING CAPEX &amp; O&amp;M') && svg.includes('DAILY WATER DEMAND') && svg.includes('COOLING ROI EFFICIENCY'), 'SVG must include Cooling Budget & ROI summary bar');
  }

  // Verify AQI and RH% layer posters render cleanly with zero external URLs
  const aqiSvg = exportClimatePosterSvg(treated, baseline, { ...commonOpts, theme: 'dark', layer: 'aqi' }).svg;
  const rhSvg = exportClimatePosterSvg(treated, baseline, { ...commonOpts, theme: 'print', layer: 'humidity' }).svg;
  assert.ok(aqiSvg.includes('US EPA AQI (PM2.5 / NOx)'));
  assert.ok(rhSvg.includes('RELATIVE HUMIDITY PLUME'));
  assert.equal(/https?:\/\//i.test(aqiSvg), false);
  assert.equal(/https?:\/\//i.test(rhSvg), false);
});

test('M20: Executive Markdown and JSON audit reports contain finite numbers across microclimate, diurnal, AQI, psychrometrics, Cool Path & Capital ROI', () => {
  const { preset, baseline, treated, routeData, diurnalProfile } = getM20Fixture();
  const opts = {
    cityMeta: { id: 'phoenix', name: preset.name, shortName: preset.shortName },
    routeData,
    diurnalProfile,
    unit: 'C',
  };

  const md = exportClimateReportMarkdown(treated, baseline, opts);
  assert.equal(/\b(NaN|Infinity|undefined)\b/.test(md), false, 'Markdown report must contain zero NaN/Infinity/undefined');
  assert.equal(/https?:\/\//i.test(md), false, 'Markdown report must contain zero external URLs');

  // Verify all 7 engineering sections & concrete metrics are present
  const expectedHeaders = [
    '## 1. District & Atmospheric Boundary Conditions',
    '## 2. Urban Microclimate KPIs (Baseline vs. Treated)',
    '## 3. 24-Hour Diurnal Thermal Analytics',
    '## 4. Coupled Air Quality & Traffic Dispersion (2024 US EPA AQI)',
    '## 5. Atmospheric Psychrometrics & Latent Vapor Coupling',
    '## 6. Pedestrian Walkability — Coolest vs. Shortest Route',
    '## 7. Capital Cooling Budget, Intervention Mix & ROI',
  ];
  for (const h of expectedHeaders) {
    assert.ok(md.includes(h), `Markdown audit report missing section: ${h}`);
  }
  assert.ok(md.includes('Daily Cooling Degree-Hours Saved'), 'Must report 24h Cooling Degree-Hours Saved');
  assert.ok(md.includes('Mean Street PM2.5') && md.includes('µg/m³'), 'Must report PM2.5 metrics');
  assert.ok(md.includes('Mean Dew Point (Td)') && md.includes('Mean / Peak Wet-Bulb (Tw)'), 'Must report psychrometric Td/Tw');
  assert.ok(md.includes('Heat-Stress Dose Reduction'), 'Must report Cool Path dose savings');
  assert.ok(md.includes('Total Capital Expenditure (CapEx)') && md.includes('Cooling Efficiency'), 'Must report Capital ROI');

  // Verify JSON audit report parses cleanly and carries finite values across every subsystem
  const jsonStr = exportClimateReportJson(treated, baseline, opts);
  const parsed = JSON.parse(jsonStr);
  assert.equal(parsed.schema, 'aerothermal-twin.audit-report.v1');
  assert.equal(parsed.diurnal.hours.length, 24);
  assert.equal(parsed.routing.reachable, true);
  assert.ok(Number.isFinite(parsed.microclimate.treated.meanUtci));
  assert.ok(Number.isFinite(parsed.microclimate.treated.meanAqi));
  assert.ok(Number.isFinite(parsed.microclimate.treated.meanPm25));
  assert.ok(Number.isFinite(parsed.microclimate.treated.meanRh));
  assert.ok(Number.isFinite(parsed.microclimate.treated.meanDewPoint));
  assert.ok(Number.isFinite(parsed.microclimate.treated.meanWetBulb));
  assert.ok(parsed.economics.totalCapexUSD > 0 && Number.isFinite(parsed.economics.efficiencyCPer100k));
  assert.ok(parsed.diurnal.kpis.coolingDegreeHoursSaved > 0);
});

test('M20: High-res 2x PNG showcase poster composites source 3D canvas with banner, colorbar & KPI strip cleanly', async () => {
  const { preset, baseline, treated, routeData, diurnalProfile } = getM20Fixture();

  const ops = [];
  const fakeGrad = { addColorStop: (o, c) => ops.push(['stop', o, c]) };
  const fakeCtx = {
    save: () => {},
    restore: () => {},
    scale: (sx, sy) => ops.push(['scale', sx, sy]),
    fillRect: (...a) => ops.push(['fillRect', ...a]),
    strokeRect: (...a) => ops.push(['strokeRect', ...a]),
    beginPath: () => {},
    rect: () => {},
    roundRect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    drawImage: (...a) => ops.push(['drawImage', a[1], a[2], a[3], a[4]]),
    fillText: (txt) => ops.push(['text', txt]),
    createLinearGradient: () => fakeGrad,
  };
  const fakeTargetCanvas = {
    width: 0,
    height: 0,
    getContext: () => fakeCtx,
    toDataURL: () => 'data:image/png;base64,stub',
    toBlob: (cb) => cb({ size: 1234, type: 'image/png' }),
  };
  const fakeSourceCanvas = { width: 1440, height: 900 };

  const out = exportClimatePosterPng(fakeSourceCanvas, treated, baseline, {
    targetCanvas: fakeTargetCanvas,
    scale: 2,
    theme: 'dark',
    cityMeta: { id: 'phoenix', name: preset.name, shortName: preset.shortName },
    routeData,
    diurnalProfile,
  });

  assert.equal(out.width, 2400);
  assert.equal(out.height, 1520);
  assert.ok(ops.some((o) => o[0] === 'scale' && o[1] === 2 && o[2] === 2), 'Must scale 2x for crisp retina output');
  assert.ok(ops.some((o) => o[0] === 'drawImage'), 'Must composite live 3D source canvas');
  assert.ok(ops.filter((o) => o[0] === 'stop').length >= 10, 'Must paint full colorbar gradient');
  assert.ok(ops.some((o) => o[0] === 'text' && String(o[1]).includes('Phoenix Sun-Baked Plaza')), 'Must render district title in banner');
  const blob = await out.toBlob();
  assert.equal(blob.type, 'image/png');
});











