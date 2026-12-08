/**
 * Sonic Glass — Automated Architectural Acoustics & FDTD Physics Test Suite
 * Run with: node --test /home/antigravity/studios/sonic-glass/tests/acoustics.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OCTAVE_BANDS,
  MATERIALS,
  MATERIAL_LIST,
  getNRC,
  getBroadbandAbsorption,
  getBandAbsorption,
  getBandAdmittance,
  absorptionToAdmittance,
  computeISO9613AirAttenuation,
  getAirAttenuation,
} from '../src/materials.js';
import { FDTDSolver } from '../src/fdtd.js';
import {
  WEBGL2_DEFAULT_NX,
  WEBGL2_DEFAULT_NY,
  WEBGL2_MAX_NX,
  WEBGL2_MAX_NY,
  WEBGL2_VERTEX_SHADER,
  WEBGL2_STEP_SHADER,
  WEBGL2_SPLAT_SHADER,
  WEBGL2_VISUALIZE_SHADER,
  WEBGL2_MULTIBAND_VISUALIZE_SHADER,
  WEBGL2_SHADER_CONTRACTS,
  packBoundaryTexture,
  buildPMLField,
  decodeFloat16,
  detectWebGL2FloatSupport,
  WebGL2FDTDSolver,
  createFDTDSolverPair,
} from '../src/fdtd-webgl.js';
import {
  DISPERSION_BANDS,
  getBandGridPhysics,
  MultiBandFDTDSolver,
  WebGL2MultiBandFDTDSolver,
  createMultiBandSolverPair,
} from '../src/fdtd-multiband.js';
import {
  PRESET_ORDER,
  clonePreset,
  resolveWallsForMode,
} from '../src/presets.js';
import {
  traceAcousticRays,
  computeRoomAcoustics,
  generateRoomIR,
} from '../src/raytracer.js';
import {
  HRTF_MODES,
  computeWoodworthITD,
  computePinnaParameters,
  synthesizeKEMARHRIR,
  computeHRTFTransferFunction,
  measureHRIRMagnitudeDb,
  findPinnaNotchFrequency,
} from '../src/hrtf.js';
import {
  WAV_FORMAT_PCM,
  WAV_FORMAT_IEEE_FLOAT,
  isWavFileBytes,
  encodeWavBuffer,
  parseWavBuffer,
  resampleLinear,
  normalizeAudioPeak,
  computeBufferRmsPeak,
  computeWaveformSparkline,
  computeFdtdInjectionFromRms,
  AudioEnvelopeFollower,
  decodeAudioFileBuffer,
  requestLiveMicrophone,
} from '../src/audio-input.js';
import {
  MAX_ENSEMBLE_SOURCES,
  SOURCE_PALETTE,
  ENSEMBLE_INSTRUMENTS,
  isPointInsideRoom,
  clampSourceToRoom,
  createEnsembleSource,
  buildEnsemblePreset,
  findNextSourcePosition,
  getNextFreeSlotIndex,
  injectEnsembleSources,
  traceAndSynthesizeEnsemble,
} from '../src/ensemble.js';
import { BinauralEngine, AUDIO_STEMS } from '../src/binaural.js';
import {
  QRD_PRIMES,
  computeQRDSequence,
  getQRDScatteringAtFrequency,
  generateQRDDiffuser,
  generateCurvedArc,
  snapToRoomVertex,
  computeDiffusionCoefficient,
} from '../src/cad-primitives.js';
import {
  MODE_TYPES,
  BONELLO_THIRD_OCTAVE_CENTERS,
  extractEffectiveAcousticBox,
  computeEigenfrequency,
  classifyEigenmode,
  computeSchroederFrequency,
  computeRoomEigenmodes,
  evaluateBonelloCriterion,
  sampleStandingWavePressure,
  evaluateListenerModalResponse,
  buildInteriorAirMask,
  computeStandingWaveField,
  analyzeRoomEigenmodes,
} from '../src/eigenmodes.js';
import {
  TREATMENT_PROFILES,
  TREATMENT_PROFILE_ORDER,
  getTreatmentProfile,
  captureRoomSnapshot,
  restoreRoomSnapshot,
  stripRoomToUntreated,
  computeAbsorptionDeficit,
  detectRoomCorners,
  detectFlutterWallPairs,
  detectFirstReflectionPoints,
  detectRearDiffuserZone,
  optimizeRoomTreatment,
} from '../src/treatment-optimizer.js';
import {
  BLUEPRINT_SCHEMA_ID,
  BLUEPRINT_SCHEMA_VERSION,
  IR_EXPORT_DEFAULT_SAMPLE_RATE,
  IR_EXPORT_DEFAULT_PEAK_DBFS,
  IR_EXPORT_FORMATS,
  exportRoomIrWav,
  exportRoomJson,
  importRoomJson,
  exportRoomSvg,
} from '../src/export-io.js';
import {
  VIEW_MODES,
  VIEW3D_NEAR_PLANE,
  VIEW3D_EAR_HEIGHT,
  VIEW3D_EARLY_THRESHOLD_MS,
  createCamera3D,
  syncOrbitCameraEye,
  orbitCamera3D,
  zoomCamera3D,
  updatePovCameraFromListener,
  computeCameraBasis,
  projectPoint3D,
  clipSegment3DToNearPlane,
  clipPolygon3DToNearPlane,
  buildRoom3DGeometry,
  computeSourceHeight3D,
  classifyRayArrival,
  build3DAcousticPaths,
  samplePolyline3DAtDistance,
  AcousticView3D,
} from '../src/view3d.js';
import {
  DEFAULT_COVERAGE_COLS,
  DEFAULT_COVERAGE_ROWS,
  COVERAGE_METRICS,
  COVERAGE_METRIC_SPECS,
  isSeatInRoomAir,
  computeAudienceCoverageScan,
  sampleCoverageAt,
  mapCoverageValueToRGBA,
  extractCoverageContours,
  writeCoverageHeatmapRGBA,
} from '../src/coverage.js';
import {
  CHALLENGE_ORDER,
  CHALLENGE_CATALOG,
  CHALLENGES,
  getChallengeById,
  launchChallengeSetup,
  evaluateChallenge,
  evaluateAllChallenges,
  loadChallengeProgress,
  recordChallengeAttempt,
  resetChallengeProgress,
  summarizeChallengeProgress,
} from '../src/challenges.js';
import { SPEED_OF_SOUND } from '../src/fdtd.js';

test('ISO 354 materials library has 8 required materials across 8 octave bands with physically valid coefficients', () => {
  const required = ['concrete', 'marble', 'oak', 'velvet', 'foam', 'glass', 'plaster', 'basstrap'];
  assert.equal(OCTAVE_BANDS.length, 8);
  assert.equal(MATERIAL_LIST.length, 8);

  for (const id of required) {
    const mat = MATERIALS[id];
    assert.ok(mat, `Missing material: ${id}`);
    assert.equal(mat.absorption.length, 8, `${id} should have 8 absorption bands`);
    assert.equal(mat.scattering.length, 8, `${id} should have 8 scattering bands`);
    for (let i = 0; i < 8; i++) {
      assert.ok(mat.absorption[i] >= 0 && mat.absorption[i] <= 1, `${id} absorption[${i}] out of [0,1]`);
      assert.ok(mat.scattering[i] >= 0 && mat.scattering[i] <= 1, `${id} scattering[${i}] out of [0,1]`);
    }
  }

  // Physical ordering: Marble & Concrete are far more reflective than Foam, Velvet, and Bass Trap
  assert.ok(getNRC('marble') < 0.05, 'Marble NRC should be < 0.05');
  assert.ok(getNRC('concrete') < 0.05, 'Concrete NRC should be < 0.05');
  assert.ok(getNRC('foam') > 0.70, 'Acoustic foam NRC should be > 0.70');
  assert.ok(getNRC('velvet') > 0.65, 'Velvet curtain NRC should be > 0.65');
  assert.ok(MATERIALS.basstrap.absorption[0] > 0.60, 'Bass trap should strongly absorb 63Hz');
  assert.ok(
    MATERIALS.basstrap.absorption[0] > MATERIALS.foam.absorption[0] * 3,
    'Bass trap should dominate 63Hz absorption compared to standard foam'
  );
  assert.ok(absorptionToAdmittance(0) === 0, 'Zero absorption must map to zero admittance (rigid Neumann BC)');
  assert.ok(absorptionToAdmittance(0.9) > absorptionToAdmittance(0.05), 'Higher absorption must yield higher admittance');
});

test('FDTD CFL numerical stability: zero NaN/Infinity over 1,500 steps in a complex architectural room', () => {
  const cathedral = clonePreset('cathedral');
  const solver = new FDTDSolver({ nx: 180, ny: 112 });

  // Verify strict 2D Courant-Friedrichs-Lewy condition S < 1/sqrt(2)
  assert.ok(solver.cfl < Math.SQRT1_2, `CFL ${solver.cfl} must be < 1/sqrt(2)`);
  assert.ok(solver.cfl > 0.1, 'CFL should be physically meaningful');

  solver.rasterizeWalls(cathedral.walls);
  // Inject both a broadband Ricker pulse and a continuous sine tone to stress-test stability
  solver.injectPulse(cathedral.source.x, cathedral.source.y, 3.0, 'ricker', 420);
  solver.addSource({ x: 10.0, y: 7.5, type: 'sine', amplitude: 1.5, frequency: 340, durationSteps: 1500 });

  solver.step(1500);

  const check = solver.checkStability();
  assert.equal(check.stable, true, `FDTD became unstable at index ${check.badIndex}`);
  assert.ok(Number.isFinite(check.maxAbs), 'Max pressure must be finite');
  assert.ok(check.maxAbs > 1e-4, 'Wavefield should remain non-trivial under continuous excitation');
  assert.ok(check.maxAbs < 500, `Pressure amplitude unexpectedly huge: ${check.maxAbs}`);

  // Verify energy map has zero NaN/Infinity as well
  for (let i = 0; i < solver.energyMap.length; i++) {
    assert.ok(Number.isFinite(solver.energyMap[i]), `energyMap[${i}] is not finite`);
  }
});

test('FDTD acoustic energy decays dramatically faster in an absorptive room than in a reflective marble room', () => {
  const makeBox = (mat) => [
    { x1: 4, y1: 3, x2: 20, y2: 3, material: mat, thickness: 0.25 },
    { x1: 20, y1: 3, x2: 20, y2: 12, material: mat, thickness: 0.25 },
    { x1: 20, y1: 12, x2: 4, y2: 12, material: mat, thickness: 0.25 },
    { x1: 4, y1: 12, x2: 4, y2: 3, material: mat, thickness: 0.25 },
  ];

  const reflective = new FDTDSolver({ nx: 180, ny: 112 });
  const absorptive = new FDTDSolver({ nx: 180, ny: 112 });

  reflective.rasterizeWalls(makeBox('marble'));
  absorptive.rasterizeWalls(makeBox('basstrap'));

  reflective.injectPulse(12, 7.5, 3.0, 'ricker', 400);
  absorptive.injectPulse(12, 7.5, 3.0, 'ricker', 400);

  // Let wave reflect multiple times off all 4 walls (500 steps ~ 0.12s -> ~40 meters travel)
  reflective.step(500);
  absorptive.step(500);

  const eRefl = reflective.getTotalEnergy();
  const eAbs = absorptive.getTotalEnergy();

  assert.ok(eRefl > 0, 'Reflective room should retain substantial acoustic energy');
  assert.ok(
    eAbs < eRefl * 0.22,
    `Absorptive room energy (${eAbs.toFixed(4)}) should be < 22% of reflective room (${eRefl.toFixed(4)})`
  );
});

test('Whispering Gallery Ellipse focuses acoustic wave energy sharply from Focus F1 onto Focus F2', () => {
  const gallery = clonePreset('whispering');
  const solver = new FDTDSolver({ nx: 240, ny: 150, energyDecay: 0.999 });
  solver.rasterizeWalls(gallery.walls);

  const f1 = gallery.source;
  const f2 = gallery.listener;

  // Emit single crisp pulse at Focus F1
  solver.injectPulse(f1.x, f1.y, 3.2, 'ricker', 440);

  // In an ellipse with semi-major axis a = 9.4m, EVERY reflected ray from F1 to F2 travels exact distance 2a = 18.8m!
  // At c = 343 m/s, arrival time is 18.8 / 343 = 0.0548s. With dt = 0.65 * 0.1 / 343 = 0.0001895s -> ~289 steps.
  // First step past the direct wave so we isolate the caustic reflection focusing at F2!
  solver.step(170);
  solver.clearEnergy(); // Clear direct-wave energy; measure purely the reflected caustic!
  solver.step(200);     // Covers steps 170..370 (right across the 2a = 289-step focal convergence!)

  const focusEnergy = solver.getAccumulatedEnergyInRadius(f2.x, f2.y, 0.75);
  // Compare against off-focus control points inside the same right half of the ellipse
  const offFocusUp = solver.getAccumulatedEnergyInRadius(f2.x - 1.2, f2.y - 2.6, 0.75);
  const offFocusDown = solver.getAccumulatedEnergyInRadius(f2.x - 1.2, f2.y + 2.6, 0.75);
  const offFocusMid = solver.getAccumulatedEnergyInRadius(14.5, 5.2, 0.75);
  const controlMean = (offFocusUp + offFocusDown + offFocusMid) / 3;

  assert.ok(focusEnergy > 0, 'Focus F2 should receive measurable reflected caustic energy');
  assert.ok(
    focusEnergy > controlMean * 2.5,
    `Whispering gallery Focus F2 caustic energy (${focusEnergy.toFixed(4)}) should exceed off-focus control mean (${controlMean.toFixed(4)}) by >2.5x`
  );
});

test('Sabine & Eyring RT60, C80, EDT, and STI sanity checks across all 5 architectural presets', () => {
  const results = {};

  for (const id of PRESET_ORDER) {
    const room = clonePreset(id);
    const rays = traceAcousticRays(room);
    const acoustics = computeRoomAcoustics(room);
    const ir = generateRoomIR(room, rays, acoustics);

    assert.ok(rays.visualPaths.length >= 4, `${id} should trace direct + multiple early reflections`);
    assert.ok(Number.isFinite(acoustics.rt60Sabine) && acoustics.rt60Sabine > 0.1, `${id} invalid Sabine RT60`);
    assert.ok(Number.isFinite(acoustics.rt60Eyring) && acoustics.rt60Eyring > 0.1, `${id} invalid Eyring RT60`);
    // Mathematical identity: Eyring RT60 <= Sabine RT60 because -ln(1 - a) >= a for a in (0, 1)
    assert.ok(
      acoustics.rt60Eyring <= acoustics.rt60Sabine + 1e-6,
      `${id}: Eyring RT60 (${acoustics.rt60Eyring}) must be <= Sabine RT60 (${acoustics.rt60Sabine})`
    );
    assert.ok(Number.isFinite(ir.clarityC80) && ir.clarityC80 > -30 && ir.clarityC80 < 40, `${id} C80 out of range`);
    assert.ok(Number.isFinite(ir.edt) && ir.edt > 0.05, `${id} EDT invalid`);
    assert.ok(Number.isFinite(ir.sti) && ir.sti > 0 && ir.sti <= 1, `${id} STI out of (0,1]`);

    results[id] = { acoustics, ir };
  }

  // Architectural sanity ordering:
  // Gothic Cathedral > Vienna Concert Hall > Mastering Studio Control Room
  assert.ok(
    results.cathedral.acoustics.rt60Eyring > results.vienna.acoustics.rt60Eyring,
    `Cathedral RT60 (${results.cathedral.acoustics.rt60Eyring.toFixed(2)}s) should exceed Vienna Hall (${results.vienna.acoustics.rt60Eyring.toFixed(2)}s)`
  );
  assert.ok(
    results.vienna.acoustics.rt60Eyring > results.mastering.acoustics.rt60Eyring * 2,
    `Vienna Hall RT60 (${results.vienna.acoustics.rt60Eyring.toFixed(2)}s) should be >2x Mastering Studio (${results.mastering.acoustics.rt60Eyring.toFixed(2)}s)`
  );
  assert.ok(
    results.mastering.acoustics.rt60Eyring < 0.75,
    `Mastering Studio RT60 (${results.mastering.acoustics.rt60Eyring.toFixed(2)}s) should be tightly damped (<0.75s)`
  );
  assert.ok(
    results.mastering.ir.sti > results.cathedral.ir.sti,
    'Mastering Studio STI should be higher than Gothic Cathedral STI'
  );

  // Treated vs. Untreated Modern Glass Atrium comparison
  const atrium = clonePreset('atrium');
  const untreatedWalls = resolveWallsForMode(atrium.walls, 'untreated');
  const untreatedAtrium = {
    ...atrium,
    walls: untreatedWalls,
    floorMaterial: atrium.untreatedFloorMaterial,
    ceilingMaterial: atrium.untreatedCeilingMaterial,
  };
  const acTreated = computeRoomAcoustics(atrium);
  const acUntreated = computeRoomAcoustics(untreatedAtrium, untreatedWalls);
  assert.ok(
    acTreated.rt60Eyring < acUntreated.rt60Eyring * 0.55,
    `Treated Glass Atrium RT60 (${acTreated.rt60Eyring.toFixed(2)}s) should be <55% of Untreated (${acUntreated.rt60Eyring.toFixed(2)}s)`
  );
});

test('Stereo Binaural IR generation produces valid length, finite bounded samples, and off-axis ITD/ILD asymmetry', () => {
  for (const id of PRESET_ORDER) {
    const room = clonePreset(id);
    const rays = traceAcousticRays(room);
    const acoustics = computeRoomAcoustics(room);
    const ir = generateRoomIR(room, rays, acoustics, { sampleRate: 44100 });

    assert.equal(ir.left.length, ir.length);
    assert.equal(ir.right.length, ir.length);
    assert.ok(ir.length >= 15000 && ir.length <= 210000, `${id} IR length (${ir.length}) out of expected bounds`);

    let maxAbs = 0;
    let energy = 0;
    for (let i = 0; i < ir.length; i++) {
      const l = ir.left[i];
      const r = ir.right[i];
      assert.ok(Number.isFinite(l) && Number.isFinite(r), `${id} non-finite sample at ${i}`);
      maxAbs = Math.max(maxAbs, Math.abs(l), Math.abs(r));
      energy += l * l + r * r;
    }
    assert.ok(maxAbs > 0.1 && maxAbs <= 1.0, `${id} IR peak (${maxAbs}) should be normalized in (0.1, 1.0]`);
    assert.ok(energy > 0.5, `${id} IR should carry non-zero acoustic energy`);
  }

  // Test binaural off-axis lateralization: source placed strictly to listener's right should yield stronger/earlier right ear direct energy
  const room = clonePreset('mastering');
  room.listener = { x: 12.0, y: 7.5, angle: 0 }; // facing +X (east)
  room.source = { x: 12.0, y: 10.5 };            // strictly to listener's right (+Y in screen coords, azimuth = +pi/2)
  const rays = traceAcousticRays(room);
  const acoustics = computeRoomAcoustics(room);
  const ir = generateRoomIR(room, rays, acoustics, { sampleRate: 44100 });

  // Measure early 15ms direct energy on left vs right channel
  const n15 = Math.floor(0.015 * 44100);
  let eL = 0, eR = 0;
  for (let i = 0; i < n15; i++) {
    eL += ir.left[i] * ir.left[i];
    eR += ir.right[i] * ir.right[i];
  }
  assert.ok(eR > eL * 1.4, `Right-side source should produce higher direct energy in right ear (eR=${eR.toFixed(4)} vs eL=${eL.toFixed(4)})`);
});

/* ═══════════════════════════════════════════════════════════════════════════ *
 * Milestone M9: WebGL2 GPU-Accelerated 512x320 FDTD Solver Unit Tests
 * ═══════════════════════════════════════════════════════════════════════════ */

function countBalanced(src, openChar, closeChar) {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === openChar) depth++;
    else if (src[i] === closeChar) depth--;
    if (depth < 0) return -1;
  }
  return depth;
}

test('M9: WebGL2 GLSL ES 3.00 shaders pass structural validation and physics equation checks', () => {
  const entries = Object.entries(WEBGL2_SHADER_CONTRACTS);
  assert.ok(entries.length >= 6, 'Expected vertex, splat, step, clearEnergy, maskSolid, and visualize shaders');

  for (const [name, spec] of entries) {
    const src = spec.source;
    assert.equal(typeof src, 'string', `${name} shader must be a string`);
    assert.ok(src.startsWith('#version 300 es\n'), `${name} shader must declare #version 300 es on line 1`);
    assert.ok(src.includes('precision highp float;'), `${name} shader must declare highp float precision`);
    assert.ok(src.includes('void main()'), `${name} shader must define void main()`);
    assert.equal(countBalanced(src, '{', '}'), 0, `${name} shader has unbalanced curly braces`);
    assert.equal(countBalanced(src, '(', ')'), 0, `${name} shader has unbalanced parentheses`);
    assert.equal(countBalanced(src, '[', ']'), 0, `${name} shader has unbalanced brackets`);

    if (name === 'vertex') {
      assert.ok(src.includes('gl_Position'), 'Vertex shader must assign gl_Position');
    } else {
      assert.ok(src.includes('out vec4 fragColor;'), `${name} fragment shader must declare out vec4 fragColor`);
      assert.ok(src.includes('fragColor ='), `${name} fragment shader must write fragColor`);
    }
  }

  // Verify FDTD wave equation stencil, Robin admittance damping, PML, and caustic energy accumulator in step shader
  assert.ok(WEBGL2_STEP_SHADER.includes('uCfl2 * lap'), 'Step shader must include CFL^2 * Laplacian term');
  assert.ok(WEBGL2_STEP_SHADER.includes('lambdaSum + bC.b + uAirDamping'), 'Step shader must combine Robin admittance, PML, and air damping');
  assert.ok(WEBGL2_STEP_SHADER.includes('stC.b * uEnergyDecay + pn * pn'), 'Step shader must accumulate caustic energy density in B channel');
  assert.ok(WEBGL2_STEP_SHADER.includes('vec4(pn, pc, en, 1.0)'), 'Step shader must ping-pong (p^{n+1}, p^n, E^n)');

  // Verify Split A/B and HDR wavefield + caustic heatmap transfer in visualize shader
  assert.ok(WEBGL2_VISUALIZE_SHADER.includes('uSplitEnabled'), 'Visualize shader must support Split A/B compare');
  assert.ok(WEBGL2_VISUALIZE_SHADER.includes('evalWaveColor'), 'Visualize shader must include HDR wavefield color mapping');
  assert.ok(WEBGL2_VISUALIZE_SHADER.includes('evalHeatColor'), 'Visualize shader must include caustic energy heatmap mapping');
  assert.ok(WEBGL2_SPLAT_SHADER.includes('exp(-d2 * sp.w)'), 'Splat shader must apply Gaussian spatial kernel');
  assert.ok(WEBGL2_VERTEX_SHADER.includes('in vec2 aPosition;'), 'Vertex shader must declare aPosition attribute');
});

test('M9: WebGL2 shader uniform and attribute contracts match GLSL declarations exactly', () => {
  for (const [name, spec] of Object.entries(WEBGL2_SHADER_CONTRACTS)) {
    const src = spec.source;

    // Parse all `uniform <type> <identifier>[array?];` declarations from GLSL source
    const declaredUniforms = new Set();
    const uniformRegex = /^\s*uniform\s+\w+\s+(\w+)(?:\[\d+\])?\s*;/gm;
    let m;
    while ((m = uniformRegex.exec(src)) !== null) {
      declaredUniforms.add(m[1]);
    }

    const contractUniforms = new Set(spec.uniforms);
    for (const u of contractUniforms) {
      assert.ok(declaredUniforms.has(u), `${name} contract uniform '${u}' missing in GLSL source`);
    }
    for (const u of declaredUniforms) {
      assert.ok(contractUniforms.has(u), `${name} GLSL uniform '${u}' missing from contract manifest`);
    }

    if (name === 'vertex') {
      for (const attr of spec.attributes) {
        const attrRe = new RegExp(`^\\s*in\\s+\\w+\\s+${attr}\\s*;`, 'm');
        assert.ok(attrRe.test(src), `Vertex shader missing declared attribute '${attr}'`);
      }
    }
  }
});

test('M9: 512x320 wall-mask boundary texture packing obeys Robin admittance bounds and cubic PML profile', () => {
  const cfl = 0.65;
  const cathedral = clonePreset('cathedral');
  const packed = packBoundaryTexture(cathedral.walls, {
    nx: WEBGL2_DEFAULT_NX,
    ny: WEBGL2_DEFAULT_NY,
    worldWidth: 24.0,
    worldHeight: 15.0,
    cfl,
  });

  assert.equal(packed.nx, 512);
  assert.equal(packed.ny, 320);
  assert.equal(packed.data.length, 512 * 320 * 4, 'RGBA float boundary texture must have 512*320*4 floats');
  assert.equal(packed.solidMask.length, 512 * 320);

  let solidCount = 0;
  let pmlCount = 0;
  for (let i = 0; i < 512 * 320; i++) {
    const o = i * 4;
    const solid = packed.data[o];
    const lambda = packed.data[o + 1];
    const pml = packed.data[o + 2];
    const alpha = packed.data[o + 3];

    assert.ok(solid === 0 || solid === 1, `Solid mask at ${i} must be 0 or 1`);
    assert.equal(packed.solidMask[i], solid, `solidMask mirror mismatch at ${i}`);
    assert.ok(Number.isFinite(lambda) && lambda >= 0 && lambda <= cfl + 1e-6, `Robin lambda (${lambda}) out of [0, ${cfl}]`);
    assert.ok(Number.isFinite(pml) && pml >= 0 && pml <= 0.42 + 1e-6, `PML sigma (${pml}) out of [0, 0.42]`);
    assert.ok(Number.isFinite(alpha) && alpha >= 0 && alpha <= 1, `Absorption alpha (${alpha}) out of [0, 1]`);

    if (solid === 1) solidCount++;
    else assert.equal(lambda, 0, 'Air cells must have zero wall admittance');
    if (pml > 0) pmlCount++;
  }

  assert.ok(solidCount > 2500, `Expected substantial rasterized wall pixels at 512x320, got ${solidCount}`);
  assert.ok(pmlCount > 10000, `Expected cubic outer PML band pixels at 512x320, got ${pmlCount}`);

  // Verify interior center cell has zero PML damping while border corner has max PML damping
  const centerIdx = Math.floor(320 / 2) * 512 + Math.floor(512 / 2);
  assert.equal(packed.data[centerIdx * 4 + 2], 0, 'Interior center cell must have zero PML damping');
  assert.ok(Math.abs(packed.data[2] - 0.42) < 1e-5, 'Outer corner (0,0) must have max PML sigma = 0.42');

  // Verify absorptive wall material packs strictly higher Robin admittance than reflective marble
  const marbleWall = [{ x1: 6, y1: 7.5, x2: 18, y2: 7.5, material: 'marble', thickness: 0.3 }];
  const trapWall = [{ x1: 6, y1: 7.5, x2: 18, y2: 7.5, material: 'basstrap', thickness: 0.3 }];
  const pMarble = packBoundaryTexture(marbleWall, { nx: 512, ny: 320, cfl });
  const pTrap = packBoundaryTexture(trapWall, { nx: 512, ny: 320, cfl });
  const probeIdx = Math.floor(320 * 0.5) * 512 + Math.floor(512 * 0.5);
  assert.equal(pMarble.solidMask[probeIdx], 1, 'Horizontal marble wall center must rasterize as solid');
  assert.equal(pTrap.solidMask[probeIdx], 1, 'Horizontal bass-trap wall center must rasterize as solid');
  assert.ok(
    pTrap.data[probeIdx * 4 + 1] > pMarble.data[probeIdx * 4 + 1] * 10,
    `Bass trap Robin admittance (${pTrap.data[probeIdx * 4 + 1].toFixed(4)}) must greatly exceed marble (${pMarble.data[probeIdx * 4 + 1].toFixed(4)})`
  );

  // Verify buildPMLField monotonic decay moving inward from left edge
  const pml = buildPMLField(512, 320, 21);
  const midRow = 160 * 512;
  for (let x = 0; x < 20; x++) {
    assert.ok(pml[midRow + x] > pml[midRow + x + 1], `PML must decrease strictly monotonically inward at x=${x}`);
  }
  assert.equal(pml[midRow + 21], 0, 'PML must reach exact zero at pmlThickness boundary');
});

test('M9: 512x320 grid geometry mapping, CFL bounds, and IEEE-754 float16 decoder accuracy', () => {
  const gpu = new WebGL2FDTDSolver({ nx: 512, ny: 320, worldWidth: 24.0, worldHeight: 15.0 });
  assert.equal(gpu.nx, 512);
  assert.equal(gpu.ny, 320);
  assert.equal(gpu.size, 163840);
  assert.ok(Math.abs(gpu.dx - 24.0 / 512) < 1e-9, 'dx must equal 24/512 = 0.046875m');
  assert.ok(Math.abs(gpu.dy - 15.0 / 320) < 1e-9, 'dy must equal 15/320 = 0.046875m');
  assert.ok(Math.abs(gpu.dx - gpu.dy) < 1e-9, '512x320 over 24x15m must have isotropic square cells');
  assert.ok(gpu.cfl < Math.SQRT1_2, `WebGL2 CFL (${gpu.cfl}) must be strictly < 1/sqrt(2)`);
  assert.ok(Math.abs(gpu.dt - (gpu.cfl * gpu.dx) / gpu.c) < 1e-12);

  // Dimensions beyond max must clamp safely to 512x320
  const clamped = new WebGL2FDTDSolver({ nx: 2048, ny: 1024 });
  assert.equal(clamped.nx, WEBGL2_MAX_NX);
  assert.equal(clamped.ny, WEBGL2_MAX_NY);

  // Exact world <-> grid coordinate round-trip for interior cell centers
  for (const [gx, gy] of [[0, 0], [127, 80], [255, 160], [511, 319]]) {
    const wx = gpu.gridToWorldX(gx);
    const wy = gpu.gridToWorldY(gy);
    assert.ok(Math.abs(gpu.worldToGridX(wx) - (gx + 0.5)) < 1e-9, `X round-trip mismatch for gx=${gx}`);
    assert.ok(Math.abs(gpu.worldToGridY(wy) - (gy + 0.5)) < 1e-9, `Y round-trip mismatch for gy=${gy}`);
  }

  // IEEE-754 binary16 decoder spot checks (0, +1.0, -2.0, +0.5, +65504 max normal, smallest subnormal)
  assert.equal(decodeFloat16(0x0000), 0);
  assert.equal(decodeFloat16(0x3c00), 1.0);
  assert.equal(decodeFloat16(0xc000), -2.0);
  assert.equal(decodeFloat16(0x3800), 0.5);
  assert.equal(decodeFloat16(0x7bff), 65504);
  assert.ok(Math.abs(decodeFloat16(0x0001) - Math.pow(2, -24)) < 1e-12);
});

test('M9: Graceful zero-error CPU FDTD fallback in headless Node environment without WebGL2', () => {
  // 1. Capability probe must report unsupported cleanly without throwing
  const caps = detectWebGL2FloatSupport();
  assert.equal(caps.supported, false);
  assert.equal(caps.reason, 'no-dom');

  // 2. Direct WebGL2FDTDSolver construction must not throw and must mark isGPU=false cleanly
  const directGpu = new WebGL2FDTDSolver({ nx: 512, ny: 320 });
  assert.equal(directGpu.isGPU, false);
  assert.equal(directGpu.fallbackReason, 'no-dom');
  assert.doesNotThrow(() => {
    directGpu.rasterizeWalls(clonePreset('vienna').walls);
    directGpu.injectPulse(12, 7.5, 2.5, 'ricker', 420);
    directGpu.step(5);
    directGpu.samplePressure(12, 7.5);
    directGpu.renderVisualization({ showWave: true, showHeat: true });
    directGpu.dispose();
  });

  // 3. Adaptive factory requesting 'webgl2' must seamlessly return working 240x150 CPU FDTDSolver pair
  const pair = createFDTDSolverPair({ preferredMode: 'webgl2' });
  assert.equal(pair.mode, 'cpu');
  assert.equal(pair.gpuSupported, false);
  assert.equal(pair.fallbackReason, 'no-dom');
  assert.ok(pair.primary instanceof FDTDSolver, 'Primary fallback must be a CPU FDTDSolver');
  assert.ok(pair.untreated instanceof FDTDSolver, 'Untreated Split A/B fallback must be a CPU FDTDSolver');
  assert.equal(pair.primary.nx, 240);
  assert.equal(pair.primary.ny, 150);

  // Run both Treated and Untreated fallback solvers for 200 steps and verify stability & energy difference
  const atrium = clonePreset('atrium');
  const untreatedWalls = resolveWallsForMode(atrium.walls, 'untreated');
  pair.primary.rasterizeWalls(atrium.walls);
  pair.untreated.rasterizeWalls(untreatedWalls);

  pair.primary.injectPulse(atrium.source.x, atrium.source.y, 2.8, 'ricker', 400);
  pair.untreated.injectPulse(atrium.source.x, atrium.source.y, 2.8, 'ricker', 400);

  pair.primary.step(200);
  pair.untreated.step(200);

  assert.equal(pair.primary.checkStability().stable, true);
  assert.equal(pair.untreated.checkStability().stable, true);
  assert.ok(pair.primary.getTotalEnergy() > 0, 'Fallback CPU primary solver should propagate non-zero acoustic energy');
  assert.ok(pair.untreated.getTotalEnergy() > 0, 'Fallback CPU untreated solver should propagate non-zero acoustic energy');
  pair.dispose();
});

/* ═══════════════════════════════════════════════════════════════════════════ *
 * Milestone M10: Multi-Band Parallel FDTD Dispersion & Diffraction Unit Tests
 * ═══════════════════════════════════════════════════════════════════════════ */

test('M10: ISO 354 band-specific Robin admittance distinguishes Bass Trap vs. Foam/Velvet vs. Marble across 125Hz/1kHz/4kHz', () => {
  // Exact octave band lookups
  assert.equal(getBandAbsorption('basstrap', 125), MATERIALS.basstrap.absorption[1]);
  assert.equal(getBandAbsorption('foam', 1000), MATERIALS.foam.absorption[4]);
  assert.equal(getBandAbsorption('velvet', 4000), MATERIALS.velvet.absorption[6]);

  const foam125 = getBandAdmittance('foam', 125);
  const foam1k = getBandAdmittance('foam', 1000);
  const foam4k = getBandAdmittance('foam', 4000);

  const velvet125 = getBandAdmittance('velvet', 125);
  const velvet1k = getBandAdmittance('velvet', 1000);
  const velvet4k = getBandAdmittance('velvet', 4000);

  const trap125 = getBandAdmittance('basstrap', 125);
  const trap1k = getBandAdmittance('basstrap', 1000);
  const trap4k = getBandAdmittance('basstrap', 4000);

  const marble125 = getBandAdmittance('marble', 125);
  const marble1k = getBandAdmittance('marble', 1000);
  const marble4k = getBandAdmittance('marble', 4000);

  // Bass Trap strongly dominates 125 Hz absorption over Foam & Velvet
  assert.ok(trap125 > foam125 * 6, `Bass trap 125Hz beta (${trap125.toFixed(4)}) must be >6x Foam (${foam125.toFixed(4)})`);
  assert.ok(trap125 > velvet125 * 5, `Bass trap 125Hz beta (${trap125.toFixed(4)}) must be >5x Velvet (${velvet125.toFixed(4)})`);

  // Foam & Velvet strongly absorb 1kHz–4kHz compared to 125Hz
  assert.ok(foam1k > foam125 * 10, `Foam 1kHz beta (${foam1k.toFixed(4)}) must be >10x 125Hz (${foam125.toFixed(4)})`);
  assert.ok(foam4k > foam125 * 10, `Foam 4kHz beta (${foam4k.toFixed(4)}) must be >10x 125Hz (${foam125.toFixed(4)})`);
  assert.ok(velvet1k > velvet125 * 5, `Velvet 1kHz beta (${velvet1k.toFixed(4)}) must be >5x 125Hz (${velvet125.toFixed(4)})`);
  assert.ok(velvet4k > velvet125 * 6, `Velvet 4kHz beta (${velvet4k.toFixed(4)}) must be >6x 125Hz (${velvet125.toFixed(4)})`);

  // Marble remains strongly reflective across all 3 bands
  assert.ok(marble125 < 0.01 && marble1k < 0.01 && marble4k < 0.01, 'Marble admittance must stay <0.01 across all bands');
  assert.ok(trap1k > marble1k * 40 && trap4k > marble4k * 40, 'Bass trap must vastly exceed Marble admittance across bands');

  // Verify frequency-selective wall damping directly inside a MultiBandFDTDSolver box:
  // In a Foam box, 125 Hz reflects much more strongly than 4 kHz; in a Bass Trap box, 125 Hz is crushed vs Foam!
  const makeBox = (mat) => [
    { x1: 5, y1: 3.5, x2: 19, y2: 3.5, material: mat, thickness: 0.25 },
    { x1: 19, y1: 3.5, x2: 19, y2: 11.5, material: mat, thickness: 0.25 },
    { x1: 19, y1: 11.5, x2: 5, y2: 11.5, material: mat, thickness: 0.25 },
    { x1: 5, y1: 11.5, x2: 5, y2: 3.5, material: mat, thickness: 0.25 },
  ];

  const foamRoom = new MultiBandFDTDSolver({ nx: 180, ny: 112 });
  const trapRoom = new MultiBandFDTDSolver({ nx: 180, ny: 112 });
  foamRoom.rasterizeWalls(makeBox('foam'));
  trapRoom.rasterizeWalls(makeBox('basstrap'));

  foamRoom.injectPulse(12, 7.5, 2.8, 'ricker');
  trapRoom.injectPulse(12, 7.5, 2.8, 'ricker');
  foamRoom.step(360);
  trapRoom.step(360);

  const eFoam = foamRoom.getBandEnergies();
  const eTrap = trapRoom.getBandEnergies();
  assert.ok(
    eFoam.low > eFoam.high * 3.0,
    `In a Foam room, 125Hz bass energy (${eFoam.low.toFixed(4)}) must remain >3x higher than 4kHz (${eFoam.high.toFixed(4)})`
  );
  assert.ok(
    eTrap.low < eFoam.low * 0.35,
    `In a Bass Trap room, 125Hz energy (${eTrap.low.toFixed(4)}) must drop below 35% of Foam room (${eFoam.low.toFixed(4)})`
  );
});

test('M10: ISO 9613-1 atmospheric attenuation increases sharply from 125Hz to 1kHz to 4kHz in both theory and FDTD propagation', () => {
  const iso125 = computeISO9613AirAttenuation(125, 20, 50);
  const iso1k = computeISO9613AirAttenuation(1000, 20, 50);
  const iso4k = computeISO9613AirAttenuation(4000, 20, 50);

  assert.ok(iso125.mNpPerM > 0, '125Hz air attenuation must be strictly positive');
  assert.ok(iso1k.mNpPerM > iso125.mNpPerM * 5, '1kHz ISO 9613-1 attenuation must exceed 5x 125Hz');
  assert.ok(iso4k.mNpPerM > iso1k.mNpPerM * 4, '4kHz ISO 9613-1 attenuation must exceed 4x 1kHz');
  assert.ok(iso4k.mNpPerM > iso125.mNpPerM * 40, '4kHz ISO 9613-1 attenuation must exceed 40x 125Hz');
  assert.equal(getAirAttenuation(4000), iso4k.mNpPerM);

  // Verify FDTD per-step airDamping ordering across both 240x150 and 512x320 grids
  for (const nx of [240, 512]) {
    const pLow = getBandGridPhysics('low', { nx });
    const pMid = getBandGridPhysics('mid', { nx });
    const pHigh = getBandGridPhysics('high', { nx });
    assert.ok(
      pHigh.airDamping > pMid.airDamping && pMid.airDamping > pLow.airDamping && pLow.airDamping > 0,
      `Grid nx=${nx}: expected airDamping high (${pHigh.airDamping}) > mid (${pMid.airDamping}) > low (${pLow.airDamping}) > 0`
    );
    assert.ok(
      pHigh.simFreqHz > pMid.simFreqHz && pMid.simFreqHz > pLow.simFreqHz,
      `Grid nx=${nx}: expected simFreqHz high > mid > low`
    );
  }

  // Verify open-field FDTD propagation under pure ISO 9613-1 damping attenuates 4kHz faster than 125Hz
  // Compare energy retention between step 220 and step 420 inside an idealized rigid mirror box
  const rigidBox = [
    { x1: 3, y1: 2.5, x2: 21, y2: 2.5, material: 'marble', thickness: 0.25 },
    { x1: 21, y1: 2.5, x2: 21, y2: 12.5, material: 'marble', thickness: 0.25 },
    { x1: 21, y1: 12.5, x2: 3, y2: 12.5, material: 'marble', thickness: 0.25 },
    { x1: 3, y1: 12.5, x2: 3, y2: 2.5, material: 'marble', thickness: 0.25 },
  ];
  // Use identical rigid walls (zero wall admittance) so the ONLY loss mechanism is ISO 9613-1 air damping
  const sLow = new FDTDSolver({ nx: 180, ny: 112, airDamping: getBandGridPhysics('low', { nx: 180 }).airDamping });
  const sHigh = new FDTDSolver({ nx: 180, ny: 112, airDamping: getBandGridPhysics('high', { nx: 180 }).airDamping });
  sLow.rasterizeWalls(rigidBox);
  sHigh.rasterizeWalls(rigidBox);
  // Zero out wall admittance to isolate pure ISO 9613-1 atmospheric air absorption
  sLow.wallLambda.fill(0);
  sHigh.wallLambda.fill(0);

  sLow.injectPulse(12, 7.5, 2.5, 'ricker', 360);
  sHigh.injectPulse(12, 7.5, 2.5, 'ricker', 360);
  sLow.step(120);
  sHigh.step(120);
  const eLowEarly = sLow.getTotalEnergy();
  const eHighEarly = sHigh.getTotalEnergy();

  sLow.step(400);
  sHigh.step(400);
  const retLow = sLow.getTotalEnergy() / eLowEarly;
  const retHigh = sHigh.getTotalEnergy() / eHighEarly;

  assert.ok(
    retHigh < retLow * 0.88,
    `ISO 9613-1 4kHz air retention (${retHigh.toFixed(4)}) must be significantly lower than 125Hz (${retLow.toFixed(4)})`
  );
});

test('M10: Tri-band parallel FDTD numerical stability with zero NaN/Infinity over 600 steps in Gothic Cathedral Nave', () => {
  const cathedral = clonePreset('cathedral');
  const solver = new MultiBandFDTDSolver({ nx: 180, ny: 112 });

  assert.equal(DISPERSION_BANDS.length, 3);
  assert.ok(solver.cfl < Math.SQRT1_2, `MultiBand CFL ${solver.cfl} must be strictly < 1/sqrt(2)`);

  solver.rasterizeWalls(cathedral.walls);
  solver.injectPulse(cathedral.source.x, cathedral.source.y, 2.8, 'ricker');
  solver.addSource({ x: 11.5, y: 7.5, type: 'sine', amplitude: 1.2, frequency: 380, durationSteps: 600 });

  solver.step(600);

  const check = solver.checkStability();
  assert.equal(check.stable, true, 'All 3 parallel FDTD bands must remain numerically stable over 600 steps');
  assert.ok(Number.isFinite(check.maxAbs) && check.maxAbs > 1e-4 && check.maxAbs < 500, `Unexpected maxAbs=${check.maxAbs}`);

  for (const id of ['low', 'mid', 'high']) {
    assert.equal(check.bands[id].stable, true, `Band ${id} became unstable`);
    assert.equal(check.bands[id].energyFinite, true, `Band ${id} energyMap contains non-finite value`);
    assert.ok(solver.bands[id].getTotalEnergy() > 0, `Band ${id} should propagate non-zero acoustic energy`);
  }
});

test('M10: Verified bass-vs-treble diffraction contrast behind a cathedral pillar obstacle', () => {
  // 1.0m x 1.2m solid marble pillar directly between source (7.0, 7.5) and shadow probe (14.0, 7.5)
  const pillar = [
    { x1: 11.5, y1: 6.9, x2: 12.5, y2: 6.9, material: 'marble', thickness: 0.24 },
    { x1: 12.5, y1: 6.9, x2: 12.5, y2: 8.1, material: 'marble', thickness: 0.24 },
    { x1: 12.5, y1: 8.1, x2: 11.5, y2: 8.1, material: 'marble', thickness: 0.24 },
    { x1: 11.5, y1: 8.1, x2: 11.5, y2: 6.9, material: 'marble', thickness: 0.24 },
  ];

  const freeField = new MultiBandFDTDSolver({ nx: 240, ny: 150, energyDecay: 1.0 });
  const withPillar = new MultiBandFDTDSolver({ nx: 240, ny: 150, energyDecay: 1.0 });

  freeField.rasterizeWalls([]);
  withPillar.rasterizeWalls(pillar);

  freeField.injectPulse(7.0, 7.5, 2.8, 'ricker');
  withPillar.injectPulse(7.0, 7.5, 2.8, 'ricker');

  // Propagate wavefront completely past the pillar and across the shadow probe at x=14.0m
  freeField.step(280);
  withPillar.step(280);

  const eFree = freeField.getAccumulatedEnergyInRadius(14.0, 7.5, 0.45);
  const eShadow = withPillar.getAccumulatedEnergyInRadius(14.0, 7.5, 0.45);

  const ratioLow = eShadow.low / eFree.low;
  const ratioMid = eShadow.mid / eFree.mid;
  const ratioHigh = eShadow.high / eFree.high;

  assert.ok(eFree.low > 0 && eFree.mid > 0 && eFree.high > 0, 'Free-field reference energies must be non-zero');
  assert.ok(
    ratioLow > 0.45,
    `Low 125Hz bass should diffract strongly around pillar into shadow zone (got ${(ratioLow * 100).toFixed(1)}%)`
  );
  assert.ok(
    ratioHigh < 0.22,
    `High 4kHz treble should cast a sharp shadow behind pillar (got ${(ratioHigh * 100).toFixed(1)}%)`
  );
  assert.ok(
    ratioLow > ratioMid && ratioMid > ratioHigh,
    `Expected monotonic diffraction contrast low (${ratioLow.toFixed(3)}) > mid (${ratioMid.toFixed(3)}) > high (${ratioHigh.toFixed(3)})`
  );
  assert.ok(
    ratioLow > ratioHigh * 3.5,
    `Low bass shadow transmission (${ratioLow.toFixed(3)}) must exceed High treble (${ratioHigh.toFixed(3)}) by >3.5x`
  );
});

test('M10: WebGL2 multi-band visualization shader contract and graceful headless CPU multi-band fallback', () => {
  assert.ok(WEBGL2_SHADER_CONTRACTS.visualizeMultiband, 'Missing visualizeMultiband shader contract');
  assert.ok(WEBGL2_MULTIBAND_VISUALIZE_SHADER.includes('uBandView'), 'Multi-band visualize shader must support uBandView inspector');
  assert.ok(WEBGL2_MULTIBAND_VISUALIZE_SHADER.includes('uLowPrimary'), 'Multi-band visualize shader must sample Low 125Hz texture');
  assert.ok(WEBGL2_MULTIBAND_VISUALIZE_SHADER.includes('uMidPrimary'), 'Multi-band visualize shader must sample Mid 1kHz texture');
  assert.ok(WEBGL2_MULTIBAND_VISUALIZE_SHADER.includes('uHighPrimary'), 'Multi-band visualize shader must sample High 4kHz texture');

  // Direct WebGL2MultiBandFDTDSolver must not throw in headless Node
  const gpuMulti = new WebGL2MultiBandFDTDSolver({ nx: 512, ny: 320 });
  assert.equal(gpuMulti.isGPU, false);
  assert.equal(gpuMulti.isMultiBand, true);
  assert.doesNotThrow(() => {
    gpuMulti.rasterizeWalls(clonePreset('cathedral').walls);
    gpuMulti.injectPulse(12, 7.5, 2.5, 'ricker');
    gpuMulti.step(3);
    gpuMulti.renderVisualization({ showWave: true, showHeat: true, bandView: 'rgb' });
    gpuMulti.dispose();
  });

  // Factory requesting 'webgl2' in headless Node must seamlessly fall back to CPU MultiBandFDTDSolver pair
  const pair = createMultiBandSolverPair({ preferredMode: 'webgl2' });
  assert.equal(pair.mode, 'cpu');
  assert.equal(pair.multiBand, true);
  assert.ok(pair.primary instanceof MultiBandFDTDSolver);
  assert.ok(pair.untreated instanceof MultiBandFDTDSolver);
  pair.primary.rasterizeWalls(clonePreset('mastering').walls);
  pair.primary.injectPulse(6.5, 7.5, 2.6, 'ricker');
  pair.primary.step(40);
  assert.equal(pair.primary.checkStability().stable, true);
  pair.dispose();
});

/* ═══════════════════════════════════════════════════════════════════════════ *
 * Milestone M11: Measured KEMAR / MIT HRTF Elevation & Pinna Notch Unit Tests
 * ═══════════════════════════════════════════════════════════════════════════ */

test('M11: KEMAR pinna notch N1 frequency monotonically rises with elevation (-30 deg < 0 deg < +45 deg < +60 deg)', () => {
  const sampleRate = 44100;
  const elevations = [-30, 0, 30, 45, 60];
  const paramN1 = [];
  const measuredN1 = [];

  for (const el of elevations) {
    const params = computePinnaParameters(0, el, 'left');
    const hrir = synthesizeKEMARHRIR(0, el, { sampleRate });
    const notch = findPinnaNotchFrequency(hrir.left, sampleRate, 5500, 11500, 50);
    const conchaDb = measureHRIRMagnitudeDb(hrir.left, sampleRate, params.conchaHz);

    paramN1.push(params.n1Hz);
    measuredN1.push(notch.freqHz);

    // Secondary notch N2 must always sit strictly above primary notch N1
    assert.ok(params.n2Hz > params.n1Hz + 2000, `el=${el}: N2 (${params.n2Hz}) must exceed N1 (${params.n1Hz}) by >2 kHz`);
    // 4 kHz concha resonance boost must stand clearly above the N1 pinna notch (>12 dB contrast)
    assert.ok(
      conchaDb - notch.magDb > 12.0,
      `el=${el}: Expected >12 dB concha-to-N1 contrast (concha=${conchaDb.toFixed(1)} dB, N1=${notch.magDb.toFixed(1)} dB)`
    );
    // Measured DFT notch must track design frequency within 250 Hz
    assert.ok(
      Math.abs(notch.freqHz - params.n1Hz) <= 250,
      `el=${el}: Measured N1 (${notch.freqHz} Hz) drifted from model N1 (${params.n1Hz.toFixed(0)} Hz)`
    );
  }

  // Verify endpoint calibration: ~6.5 kHz at -30 deg, ~10.5 kHz at +60 deg
  assert.ok(measuredN1[0] >= 6200 && measuredN1[0] <= 6800, `Expected -30 deg N1 near 6.5 kHz, got ${measuredN1[0]} Hz`);
  assert.ok(measuredN1[4] >= 10100 && measuredN1[4] <= 10900, `Expected +60 deg N1 near 10.5 kHz, got ${measuredN1[4]} Hz`);

  // Strictly monotonic rise across -30 < 0 < +30 < +45 < +60
  for (let i = 1; i < elevations.length; i++) {
    assert.ok(
      paramN1[i] > paramN1[i - 1] + 500,
      `Analytical N1 must rise monotonically from ${elevations[i - 1]} deg (${paramN1[i - 1]}) to ${elevations[i]} deg (${paramN1[i]})`
    );
    assert.ok(
      measuredN1[i] > measuredN1[i - 1] + 400,
      `Measured HRIR N1 must rise monotonically from ${elevations[i - 1]} deg (${measuredN1[i - 1]} Hz) to ${elevations[i]} deg (${measuredN1[i]} Hz)`
    );
  }
});

test('M11: Left/Right ITD, ILD, and time-domain HRIR mirror symmetry for +/- theta azimuth', () => {
  const sampleRate = 44100;
  const azDegList = [20, 45, 60, 90, 135];
  const elDegList = [-20, 0, 35];

  for (const elDeg of elDegList) {
    const elRad = (elDeg * Math.PI) / 180;
    for (const azDeg of azDegList) {
      const azRad = (azDeg * Math.PI) / 180;

      // Exact Woodworth ITD antisymmetry
      const itdPos = computeWoodworthITD(azRad, elRad);
      const itdNeg = computeWoodworthITD(-azRad, elRad);
      assert.ok(itdPos > 0, `Positive azimuth +${azDeg} deg must yield positive ITD (right ear earlier)`);
      assert.ok(Math.abs(itdPos + itdNeg) < 1e-12, `ITD(+${azDeg}) and ITD(-${azDeg}) must be exact opposites`);

      // Exact stereo HRIR mirror symmetry: Left(+az) === Right(-az) and Right(+az) === Left(-az)
      const hPos = synthesizeKEMARHRIR(azRad, elDeg, { sampleRate });
      const hNeg = synthesizeKEMARHRIR(-azRad, elDeg, { sampleRate });

      let maxErr = 0;
      let ePosL = 0, ePosR = 0, eNegL = 0, eNegR = 0;
      for (let n = 0; n < hPos.length; n++) {
        maxErr = Math.max(
          maxErr,
          Math.abs(hPos.left[n] - hNeg.right[n]),
          Math.abs(hPos.right[n] - hNeg.left[n])
        );
        ePosL += hPos.left[n] * hPos.left[n];
        ePosR += hPos.right[n] * hPos.right[n];
        eNegL += hNeg.left[n] * hNeg.left[n];
        eNegR += hNeg.right[n] * hNeg.right[n];
      }

      assert.ok(maxErr < 1e-6, `Mirror symmetry violated at az=+/-${azDeg}, el=${elDeg}: maxErr=${maxErr}`);
      assert.ok(ePosR > ePosL * 1.15, `Right-side source (+${azDeg} deg) must deliver stronger energy to right ear`);
      assert.ok(eNegL > eNegR * 1.15, `Left-side source (-${azDeg} deg) must deliver stronger energy to left ear`);

      // High-frequency head-shadow ILD at 4 kHz must strongly favor the ipsilateral ear
      const hfPosR = measureHRIRMagnitudeDb(hPos.right, sampleRate, 4000);
      const hfPosL = measureHRIRMagnitudeDb(hPos.left, sampleRate, 4000);
      const hfNegL = measureHRIRMagnitudeDb(hNeg.left, sampleRate, 4000);
      const hfNegR = measureHRIRMagnitudeDb(hNeg.right, sampleRate, 4000);
      assert.ok(hfPosR - hfPosL > 2.5, `Expected >2.5 dB 4 kHz head-shadow ILD at +${azDeg} deg`);
      assert.ok(Math.abs((hfPosR - hfPosL) - (hfNegL - hfNegR)) < 1e-5, 'Frequency-domain ILD must be strictly symmetric');
    }
  }
});

test('M11: Front-vs-back spectral pinna cue differentiation at identical zero ITD/ILD median plane', () => {
  const sampleRate = 44100;
  const front = synthesizeKEMARHRIR(0, 0, { sampleRate });
  const back = synthesizeKEMARHRIR(Math.PI, 0, { sampleRate });

  // Both front (0 deg) and back (180 deg) lie on the median plane: ITD == 0 and L === R
  assert.ok(Math.abs(front.itdSec) < 1e-12, 'Front source must have zero ITD');
  assert.ok(Math.abs(back.itdSec) < 1e-12, 'Back source must have zero ITD');
  for (let i = 0; i < front.length; i++) {
    assert.ok(Math.abs(front.left[i] - front.right[i]) < 1e-6, 'Front L/R must be identical');
    assert.ok(Math.abs(back.left[i] - back.right[i]) < 1e-6, 'Back L/R must be identical');
  }

  // Distinct pinna spectral cues differentiate Front vs Back:
  // 1) 4 kHz concha resonance is markedly stronger in front than behind (>4 dB)
  const front4k = measureHRIRMagnitudeDb(front.left, sampleRate, 4100);
  const back4k = measureHRIRMagnitudeDb(back.left, sampleRate, 4100);
  assert.ok(
    front4k - back4k > 4.0,
    `Front 4.1 kHz concha boost (${front4k.toFixed(2)} dB) must exceed Rear (${back4k.toFixed(2)} dB) by >4 dB`
  );

  // 2) High-frequency pinna-flange energy above N1 (e.g. 9.2 kHz) is brighter from front than rear (>3 dB)
  const front9k = measureHRIRMagnitudeDb(front.left, sampleRate, 9200);
  const back9k = measureHRIRMagnitudeDb(back.left, sampleRate, 9200);
  assert.ok(
    front9k - back9k > 3.0,
    `Front 9.2 kHz flange response (${front9k.toFixed(2)} dB) must exceed Rear (${back9k.toFixed(2)} dB) by >3 dB`
  );

  // 3) Blauert rear-band warmth (~1.35 kHz) is slightly elevated behind vs front
  const front1350 = measureHRIRMagnitudeDb(front.left, sampleRate, 1350);
  const back1350 = measureHRIRMagnitudeDb(back.left, sampleRate, 1350);
  assert.ok(
    back1350 > front1350 + 1.0,
    `Rear 1.35 kHz Blauert band (${back1350.toFixed(2)} dB) should exceed Front (${front1350.toFixed(2)} dB) by >1 dB`
  );
});

test('M11: Finite bounded KEMAR stereo HRIR energy across full 3D azimuth/elevation sphere and sample rates', () => {
  const sampleRates = [44100, 48000];
  const elevations = [-30, -10, 0, 25, 60];

  for (const sr of sampleRates) {
    for (const el of elevations) {
      for (let azDeg = -180; azDeg < 180; azDeg += 30) {
        const azRad = (azDeg * Math.PI) / 180;
        const hrir = synthesizeKEMARHRIR(azRad, el, { sampleRate: sr });

        assert.equal(hrir.left.length, hrir.length);
        assert.equal(hrir.right.length, hrir.length);
        assert.ok(hrir.length >= 96 && hrir.length <= 256, `Unexpected HRIR length ${hrir.length}`);

        let eL = 0;
        let eR = 0;
        let peak = 0;
        for (let i = 0; i < hrir.length; i++) {
          const l = hrir.left[i];
          const r = hrir.right[i];
          assert.ok(Number.isFinite(l) && Number.isFinite(r), `Non-finite HRIR sample at az=${azDeg}, el=${el}, sr=${sr}`);
          eL += l * l;
          eR += r * r;
          peak = Math.max(peak, Math.abs(l), Math.abs(r));
        }

        const totalStereoEnergy = eL + eR;
        assert.ok(peak > 0.05 && peak < 4.5, `HRIR peak (${peak}) out of bounded range at az=${azDeg}, el=${el}`);
        assert.ok(
          totalStereoEnergy > 0.15 && totalStereoEnergy < 6.0,
          `HRIR stereo energy (${totalStereoEnergy.toFixed(4)}) out of bounds at az=${azDeg}, el=${el}, sr=${sr}`
        );
      }
    }

    // Verify analytical transfer function helper produces finite dB curves in both KEMAR & Simple modes
    for (const mode of [HRTF_MODES.KEMAR, HRTF_MODES.SIMPLE]) {
      const tf = computeHRTFTransferFunction(Math.PI / 4, 30, { sampleRate: sr, mode });
      assert.equal(tf.freqs.length, 64);
      assert.equal(tf.leftDb.length, 64);
      assert.equal(tf.rightDb.length, 64);
      for (let k = 0; k < 64; k++) {
        assert.ok(Number.isFinite(tf.leftDb[k]) && Number.isFinite(tf.rightDb[k]), `Non-finite TF bin ${k} in ${mode}`);
      }
    }
  }
});

test('M11: Ceiling/floor elevation angles and source elevation are physically reflected in synthesized room binaural IR', () => {
  const sampleRate = 44100;
  const vienna = clonePreset('vienna');
  // Face listener directly toward source along horizontal axis for clean frontal median-plane elevation test
  vienna.source = { x: 8.0, y: 7.5 };
  vienna.listener = { x: 16.0, y: 7.5, angle: Math.PI };

  const acoustics = computeRoomAcoustics(vienna);

  // 1. Verify traced floor & ceiling vertical bounce angles
  const raysLevel = traceAcousticRays(vienna, { sourceElevationDeg: 0 });
  const floorRay = raysLevel.allEarlyPaths.find((p) => p.surfaceType === 'floor');
  const ceilRay = raysLevel.allEarlyPaths.find((p) => p.surfaceType === 'ceiling');
  const directRay = raysLevel.allEarlyPaths.find((p) => p.surfaceType === 'direct');

  assert.ok(directRay && Math.abs(directRay.elevationDeg) < 1e-6, 'Level direct ray must have 0 deg elevation');
  assert.ok(floorRay && floorRay.elevationDeg < -10, `Floor bounce must have negative elevation (got ${floorRay?.elevationDeg})`);
  assert.ok(ceilRay && ceilRay.elevationDeg > 35, `Ceiling canopy bounce must have strong positive elevation (got ${ceilRay?.elevationDeg})`);

  // 2. Verify ceiling bounce vs floor bounce carry distinct elevated vs depressed pinna notches in synthesized room IR
  const irFloorOnly = generateRoomIR(
    vienna,
    { allEarlyPaths: [floorRay], sourceElevationDeg: 0 },
    acoustics,
    { sampleRate, hrtfMode: HRTF_MODES.KEMAR, includeDiffuseTail: false }
  );
  const irCeilOnly = generateRoomIR(
    vienna,
    { allEarlyPaths: [ceilRay], sourceElevationDeg: 0 },
    acoustics,
    { sampleRate, hrtfMode: HRTF_MODES.KEMAR, includeDiffuseTail: false }
  );

  const floorStart = irFloorOnly.elevationReflections.floor.sampleIndex;
  const ceilStart = irCeilOnly.elevationReflections.ceiling.sampleIndex;
  const floorSeg = irFloorOnly.left.subarray(floorStart, floorStart + 128);
  const ceilSeg = irCeilOnly.left.subarray(ceilStart, ceilStart + 128);

  const n1Floor = findPinnaNotchFrequency(floorSeg, sampleRate, 5500, 11800, 50);
  const n1Ceil = findPinnaNotchFrequency(ceilSeg, sampleRate, 5500, 11800, 50);
  assert.ok(
    n1Ceil.freqHz > n1Floor.freqHz + 1500,
    `Ceiling canopy reflection N1 (${n1Ceil.freqHz} Hz at +${ceilRay.elevationDeg.toFixed(1)} deg) must be >1.5 kHz above Floor bounce N1 (${n1Floor.freqHz} Hz at ${floorRay.elevationDeg.toFixed(1)} deg)`
  );

  // 3. Verify changing Source Elevation (-30 deg vs +45 deg) shifts the direct-arrival pinna notch inside full room binaural IR
  const raysLow = traceAcousticRays(vienna, { sourceElevationDeg: -30 });
  const raysHigh = traceAcousticRays(vienna, { sourceElevationDeg: 45 });
  const irLow = generateRoomIR(vienna, raysLow, acoustics, { sampleRate, hrtfMode: HRTF_MODES.KEMAR });
  const irHigh = generateRoomIR(vienna, raysHigh, acoustics, { sampleRate, hrtfMode: HRTF_MODES.KEMAR });

  const dLowIdx = irLow.elevationReflections.direct.sampleIndex;
  const dHighIdx = irHigh.elevationReflections.direct.sampleIndex;
  const n1LowDirect = findPinnaNotchFrequency(irLow.left.subarray(dLowIdx, dLowIdx + 128), sampleRate, 5500, 11500, 50);
  const n1HighDirect = findPinnaNotchFrequency(irHigh.left.subarray(dHighIdx, dHighIdx + 128), sampleRate, 5500, 11500, 50);

  assert.ok(
    n1HighDirect.freqHz > n1LowDirect.freqHz + 2000,
    `Full room IR direct arrival N1 at +45 deg (${n1HighDirect.freqHz} Hz) must exceed -30 deg (${n1LowDirect.freqHz} Hz) by >2 kHz`
  );

  // 4. Verify KEMAR vs Simple mode both produce valid room IRs and KEMAR carries stronger elevation spectral differentiation
  const irSimpleHigh = generateRoomIR(vienna, raysHigh, acoustics, { sampleRate, hrtfMode: HRTF_MODES.SIMPLE });
  assert.equal(irHigh.hrtfMode, HRTF_MODES.KEMAR);
  assert.equal(irSimpleHigh.hrtfMode, HRTF_MODES.SIMPLE);
  assert.ok(irHigh.directHrir && irSimpleHigh.directHrir, 'Both HRTF modes must provide directHrir for live binaural dry path');
  assert.ok(Number.isFinite(irHigh.clarityC80) && Number.isFinite(irSimpleHigh.clarityC80));
});

/* ═══════════════════════════════════════════════════════════════════════════ *
 * Milestone M12: Live Microphone / Drag-and-Drop WAV Audition Input Tests
 * ═══════════════════════════════════════════════════════════════════════════ */

test('M12: Pure-JS WAV generator + parser roundtrip for 16-bit PCM mono, 24-bit PCM stereo downmix, 32-bit float, and metadata chunk skipping', () => {
  // 1. 16-bit PCM mono roundtrip (44.1 kHz sine + harmonic test signal)
  const sr16 = 44100;
  const n16 = 2205; // 50ms
  const mono16 = new Float32Array(n16);
  for (let i = 0; i < n16; i++) {
    const t = i / sr16;
    mono16[i] = 0.72 * Math.sin(2 * Math.PI * 440 * t) + 0.18 * Math.cos(2 * Math.PI * 1320 * t);
  }
  const wav16 = encodeWavBuffer(mono16, { sampleRate: sr16, bitsPerSample: 16, audioFormat: WAV_FORMAT_PCM });
  assert.equal(isWavFileBytes(wav16), true, 'Encoded 16-bit WAV must carry RIFF/WAVE magic');

  const dec16 = parseWavBuffer(wav16);
  assert.equal(dec16.format, 'pcm');
  assert.equal(dec16.bitsPerSample, 16);
  assert.equal(dec16.numChannels, 1);
  assert.equal(dec16.sampleRate, sr16);
  assert.equal(dec16.frameCount, n16);
  assert.ok(Math.abs(dec16.durationSec - 0.05) < 1e-6);

  let maxErr16 = 0;
  for (let i = 0; i < n16; i++) {
    maxErr16 = Math.max(maxErr16, Math.abs(dec16.mono[i] - mono16[i]));
  }
  assert.ok(maxErr16 < 1e-4, `16-bit PCM mono roundtrip error too high: ${maxErr16}`);

  // 2. 24-bit PCM stereo roundtrip + exact stereo -> mono downmix (L + R) / 2
  const sr24 = 48000;
  const n24 = 1200;
  const left24 = new Float32Array(n24);
  const right24 = new Float32Array(n24);
  for (let i = 0; i < n24; i++) {
    const t = i / sr24;
    left24[i] = 0.85 * Math.sin(2 * Math.PI * 330 * t);
    right24[i] = -0.55 * Math.sin(2 * Math.PI * 660 * t) + 0.25 * Math.cos(2 * Math.PI * 220 * t);
  }
  const wav24 = encodeWavBuffer([left24, right24], { sampleRate: sr24, bitsPerSample: 24, audioFormat: WAV_FORMAT_PCM });
  const dec24 = parseWavBuffer(wav24);
  assert.equal(dec24.format, 'pcm');
  assert.equal(dec24.bitsPerSample, 24);
  assert.equal(dec24.numChannels, 2);
  assert.equal(dec24.sampleRate, sr24);
  assert.equal(dec24.frameCount, n24);

  let maxChanErr24 = 0;
  let maxMonoErr24 = 0;
  for (let i = 0; i < n24; i++) {
    maxChanErr24 = Math.max(
      maxChanErr24,
      Math.abs(dec24.channels[0][i] - left24[i]),
      Math.abs(dec24.channels[1][i] - right24[i])
    );
    const expectedMono = 0.5 * (left24[i] + right24[i]);
    maxMonoErr24 = Math.max(maxMonoErr24, Math.abs(dec24.mono[i] - expectedMono));
  }
  assert.ok(maxChanErr24 < 1e-6, `24-bit PCM stereo channel error too high: ${maxChanErr24}`);
  assert.ok(maxMonoErr24 < 1e-6, `24-bit PCM stereo->mono downmix error too high: ${maxMonoErr24}`);

  // 3. 32-bit IEEE float WAV roundtrip (plus injected JUNK chunk before data chunk to verify RIFF chunk walker)
  const sr32f = 44100;
  const n32f = 1024;
  const sig32f = new Float32Array(n32f);
  for (let i = 0; i < n32f; i++) {
    sig32f[i] = Math.sin(2 * Math.PI * 997 * (i / sr32f)) * 0.91;
  }
  const wav32f = encodeWavBuffer(sig32f, { sampleRate: sr32f, bitsPerSample: 32, audioFormat: WAV_FORMAT_IEEE_FLOAT });

  // Splice a 13-byte odd-sized JUNK chunk (word-aligned with 1 pad byte = 22 bytes total) between fmt and data
  const origBytes = new Uint8Array(wav32f);
  const junkPayloadSize = 13;
  const junkTotalSize = 8 + junkPayloadSize + 1; // odd chunk padded to even boundary per RIFF spec
  const withJunk = new Uint8Array(origBytes.length + junkTotalSize);
  withJunk.set(origBytes.subarray(0, 36), 0); // RIFF + fmt
  const junkView = new DataView(withJunk.buffer);
  junkView.setUint32(4, withJunk.length - 8, true);
  withJunk[36] = 'J'.charCodeAt(0);
  withJunk[37] = 'U'.charCodeAt(0);
  withJunk[38] = 'N'.charCodeAt(0);
  withJunk[39] = 'K'.charCodeAt(0);
  junkView.setUint32(40, junkPayloadSize, true);
  withJunk.set(origBytes.subarray(36), 36 + junkTotalSize); // data chunk

  const dec32f = parseWavBuffer(withJunk);
  assert.equal(dec32f.format, 'ieee-float');
  assert.equal(dec32f.audioFormat, WAV_FORMAT_IEEE_FLOAT);
  assert.equal(dec32f.bitsPerSample, 32);
  assert.equal(dec32f.frameCount, n32f);

  let maxErr32f = 0;
  for (let i = 0; i < n32f; i++) {
    maxErr32f = Math.max(maxErr32f, Math.abs(dec32f.mono[i] - sig32f[i]));
  }
  assert.ok(maxErr32f < 1e-6, `32-bit IEEE float roundtrip error too high: ${maxErr32f}`);

  // 4. 8-bit unsigned PCM and 32-bit integer PCM quick verification
  const wav8 = encodeWavBuffer(mono16.subarray(0, 256), { sampleRate: 22050, bitsPerSample: 8, audioFormat: WAV_FORMAT_PCM });
  const dec8 = parseWavBuffer(wav8);
  assert.equal(dec8.bitsPerSample, 8);
  assert.equal(dec8.frameCount, 256);

  const wav32i = encodeWavBuffer(mono16.subarray(0, 256), { sampleRate: 44100, bitsPerSample: 32, audioFormat: WAV_FORMAT_PCM });
  const dec32i = parseWavBuffer(wav32i);
  assert.equal(dec32i.bitsPerSample, 32);
  assert.ok(Math.abs(dec32i.mono[120] - mono16[120]) < 1e-6);
});

test('M12: Malformed WAV headers, truncated chunks, and unsupported codecs are rejected cleanly', () => {
  // 1. Too short buffer
  assert.throws(() => parseWavBuffer(new Uint8Array(12)), /too short/i);

  // 2. Non-RIFF / non-WAVE garbage bytes
  const badMagic = new Uint8Array(64);
  badMagic.set([0x49, 0x44, 0x33, 0x03]); // ID3 MP3 header
  assert.equal(isWavFileBytes(badMagic), false);
  assert.throws(() => parseWavBuffer(badMagic), /invalid RIFF\/WAVE/i);

  // Build valid base WAV to mutate for specific corruption tests
  const baseSig = new Float32Array([0.1, -0.2, 0.3, -0.4, 0.25, -0.15, 0.05, 0]);
  const validBuf = encodeWavBuffer(baseSig, { sampleRate: 44100, bitsPerSample: 16 });

  // 3. Truncated data chunk (declares more bytes than exist)
  const truncData = validBuf.slice(0, validBuf.byteLength - 6);
  assert.throws(() => parseWavBuffer(truncData), /exceeds file size/i);

  // 4. Unsupported format code (e.g., ADPCM = 17)
  const badFmt = validBuf.slice(0);
  new DataView(badFmt).setUint16(20, 17, true);
  assert.throws(() => parseWavBuffer(badFmt), /Unsupported WAV format/i);

  // 5. Unsupported PCM bit depth (e.g., 12-bit)
  const badBits = validBuf.slice(0);
  new DataView(badBits).setUint16(34, 12, true);
  assert.throws(() => parseWavBuffer(badBits), /Unsupported WAV PCM bit depth/i);

  // 6. Invalid channel count (0 channels)
  const zeroCh = validBuf.slice(0);
  new DataView(zeroCh).setUint16(22, 0, true);
  assert.throws(() => parseWavBuffer(zeroCh), /invalid channel count/i);

  // 7. Invalid sample rate (50 Hz)
  const badSr = validBuf.slice(0);
  new DataView(badSr).setUint32(24, 50, true);
  assert.throws(() => parseWavBuffer(badSr), /invalid sample rate/i);

  // 8. Missing data chunk (only RIFF + fmt)
  const noData = validBuf.slice(0, 36);
  assert.throws(() => parseWavBuffer(noData), /too short|missing data/i);

  // 9. Zero-frame data chunk
  const zeroFrames = encodeWavBuffer(new Float32Array(0), { sampleRate: 44100, bitsPerSample: 16 });
  assert.throws(() => parseWavBuffer(zeroFrames), /zero audio frames/i);
});

test('M12: Linear resampling accuracy, peak normalization bounds, and waveform sparkline invariants', () => {
  // 1. Upsample 22050 Hz -> 44100 Hz and downsample 48000 Hz -> 44100 Hz
  const srcRate = 22050;
  const dstRate = 44100;
  const dur = 0.04;
  const srcLen = Math.round(srcRate * dur);
  const tone = new Float32Array(srcLen);
  for (let i = 0; i < srcLen; i++) {
    tone[i] = 0.5 * Math.sin(2 * Math.PI * 500 * (i / srcRate));
  }

  const up = resampleLinear(tone, srcRate, dstRate);
  assert.equal(up.length, Math.round(srcLen * (dstRate / srcRate)));
  // Check interpolated midpoint matches theoretical sine closely
  for (let i = 20; i < up.length - 20; i++) {
    const expected = 0.5 * Math.sin(2 * Math.PI * 500 * (i / dstRate));
    assert.ok(Math.abs(up[i] - expected) < 0.015, `Upsampled sine error at ${i}: got ${up[i]}, expected ${expected}`);
  }

  // Downsample via parseWavBuffer targetSampleRate + normalizePeak
  const wav48 = encodeWavBuffer(tone, { sampleRate: 48000, bitsPerSample: 16 });
  const parsed = parseWavBuffer(wav48, { targetSampleRate: 44100, normalizePeak: 0.9, sparklineBins: 48 });
  assert.equal(parsed.sampleRate, 44100);
  assert.equal(parsed.originalSampleRate, 48000);
  assert.equal(parsed.sparkline.length, 48);
  assert.ok(parsed.peak <= 0.9001 && parsed.peak >= 0.88, `Expected normalized peak near 0.90, got ${parsed.peak}`);

  // 2. Peak normalization edge cases: quiet signal, clipping signal, digital silence
  const quiet = new Float32Array([0.05, -0.1, 0.08, -0.02]);
  const normQuiet = normalizeAudioPeak(quiet, 0.92);
  assert.ok(Math.abs(normQuiet.peakAfter - 0.92) < 1e-5);
  assert.ok(Math.abs(normQuiet.gain - 9.2) < 1e-4);

  const hot = new Float32Array([2.5, -3.0, 1.5, NaN]);
  const normHot = normalizeAudioPeak(hot, 0.9);
  assert.ok(normHot.peakAfter <= 0.9001, 'Hot input must be attenuated to <= targetPeak');
  for (let i = 0; i < normHot.samples.length; i++) {
    assert.ok(Number.isFinite(normHot.samples[i]) && Math.abs(normHot.samples[i]) <= 1.0);
  }

  const silence = new Float32Array(64);
  const normSilence = normalizeAudioPeak(silence, 0.92);
  assert.equal(normSilence.peakAfter, 0);
  assert.equal(normSilence.gain, 1);

  // 3. Sparkline bounds & envelope fidelity
  const spark = computeWaveformSparkline(parsed.mono, 64);
  assert.equal(spark.length, 64);
  let maxBin = 0;
  for (let i = 0; i < spark.length; i++) {
    assert.ok(Number.isFinite(spark[i]) && spark[i] >= 0 && spark[i] <= 1.0);
    if (spark[i] > maxBin) maxBin = spark[i];
  }
  assert.ok(maxBin > 0.95, 'Non-silent waveform sparkline should normalize max bin near 1.0');
});

test('M12: RMS envelope -> FDTD injection amplitude scaling, echo-safe feedback guard, and zero-error headless mic/custom audio handling', async () => {
  // 1. Noise gate suppresses low background noise; amplitude scales monotonically & stays bounded
  const belowGate = computeFdtdInjectionFromRms(0.005);
  assert.equal(belowGate.active, false);
  assert.equal(belowGate.amplitude, 0);

  const levels = [0.03, 0.08, 0.16, 0.3, 0.5, 1.2];
  const amps = levels.map((r) => computeFdtdInjectionFromRms(r, { maxAmplitude: 3.4 }));
  for (let i = 0; i < amps.length; i++) {
    assert.equal(amps[i].active, true);
    assert.ok(Number.isFinite(amps[i].amplitude));
    assert.ok(amps[i].amplitude > 0 && amps[i].amplitude <= 3.4, `Amplitude ${amps[i].amplitude} out of (0, 3.4]`);
    if (i > 0 && levels[i] <= 0.42) {
      assert.ok(
        amps[i].amplitude > amps[i - 1].amplitude,
        `FDTD injection amplitude must increase monotonically with RMS (${levels[i - 1]} -> ${levels[i]})`
      );
    }
  }
  // Saturated input must saturate cleanly at maxAmplitude (preserving FDTD CFL stability)
  assert.equal(amps[amps.length - 1].amplitude, 3.4);

  // 2. Stateful AudioEnvelopeFollower voice pulse cadence & feedback guard
  const env = new AudioEnvelopeFollower({ noiseFloor: 0.02, maxAmplitude: 3.2, feedbackHoldSec: 0.3 });
  // Ambient silence -> never emits FDTD pulses
  for (let i = 0; i < 15; i++) {
    const st = env.update(0.004, 0.009, 1 / 60, { monitorMuted: false });
    assert.equal(st.shouldEmit, false);
    assert.equal(st.feedbackWarning, false);
  }

  // Spoken voice transient -> triggers FDTD wave pulse with bounded amplitude
  const onset = env.update(0.18, 0.35, 1 / 60, { monitorMuted: false });
  assert.equal(onset.shouldEmit, true, 'Voice transient above gate must trigger FDTD pulse');
  assert.ok(onset.amplitude > 0.5 && onset.amplitude <= 3.2);

  // Sustained near-clipping unmuted RMS triggers acoustic feedback guard
  let triggeredWarning = false;
  for (let i = 0; i < 30; i++) {
    const st = env.update(0.9, 0.96, 1 / 60, { monitorMuted: false });
    if (st.feedbackWarning) triggeredWarning = true;
  }
  assert.equal(triggeredWarning, true, 'Sustained near-clipping unmuted mic RMS must trigger feedback guard');

  // Muting monitor clears feedback warning cleanly
  let clearedWarning = false;
  for (let i = 0; i < 30; i++) {
    const st = env.update(0.9, 0.96, 1 / 60, { monitorMuted: true });
    if (!st.feedbackWarning) clearedWarning = true;
  }
  assert.equal(clearedWarning, true, 'Headphone/output mute mode must clear acoustic feedback warning');

  // 3. Injecting voice-scaled pulse into FDTD solver maintains strict stability
  const solver = new FDTDSolver({ nx: 120, ny: 75 });
  solver.rasterizeWalls(clonePreset('mastering').walls);
  solver.injectPulse(6.5, 7.5, onset.amplitude, 'ricker', 380);
  solver.step(120);
  assert.equal(solver.checkStability().stable, true);
  assert.ok(solver.getTotalEnergy() > 0);

  // 4. Zero-error headless Node microphone & custom WAV decoding fallback
  const micReq = await requestLiveMicrophone();
  assert.equal(micReq.ok, false);
  assert.equal(micReq.code, 'unsupported');
  assert.ok(micReq.message.length > 10);

  const engine = new BinauralEngine();
  const micStart = await engine.startMicrophone();
  assert.equal(micStart.ok, false);
  assert.equal(engine.micActive, false);
  assert.deepEqual(engine.getInputMeter(), { rms: 0, peak: 0, dbFs: -96, clipping: false });

  // Headless custom WAV decode works deterministically via pure-JS parser even without AudioContext
  const sampleWav = encodeWavBuffer(new Float32Array(882).map((_, i) => 0.4 * Math.sin(2 * Math.PI * 440 * (i / 44100))), {
    sampleRate: 44100,
    bitsPerSample: 16,
  });
  const decoded = await decodeAudioFileBuffer(sampleWav, 'voice-clap.wav', null);
  assert.equal(decoded.decodedVia, 'wav-parser');
  assert.equal(decoded.name, 'voice-clap.wav');
  assert.equal(decoded.formatLabel, 'WAV 16b');
  assert.ok(decoded.peak > 0.85 && decoded.peak <= 0.95);

  const loaded = await engine.loadCustomFile(sampleWav, 'voice-clap.wav', { autoPlay: false });
  assert.equal(loaded.ok, true);
  assert.equal(engine.inputMode, 'custom');
  assert.equal(engine.customTrack.name, 'voice-clap.wav');

  const stats = computeBufferRmsPeak(decoded.mono);
  assert.ok(stats.rms > 0.2 && stats.dbFs > -20 && stats.dbFs <= 0);
});

/* ── Milestone M13: Multi-Source Orchestra & Ensemble Positioning Tests ─────── */

test('M13: Multi-source FDTD superposition linearity holds within float32 precision and respects mute', () => {
  const room = clonePreset('vienna');
  const opts = { nx: 160, ny: 100 };

  const s1 = createEnsembleSource(0, { x: 6.2, y: 5.8, gain: 1.0, frequency: 340, phaseDeg: 0, delayMs: 0 }, room);
  const s2 = createEnsembleSource(1, { x: 6.8, y: 9.2, gain: 0.85, frequency: 410, phaseDeg: 45, delayMs: 4 }, room);
  const sMuted = createEnsembleSource(2, { x: 8.5, y: 7.5, gain: 1.2, muted: true, frequency: 380 }, room);

  const solverA = new FDTDSolver(opts);
  const solverB = new FDTDSolver(opts);
  const solverAB = new FDTDSolver(opts);

  solverA.rasterizeWalls(room.walls);
  solverB.rasterizeWalls(room.walls);
  solverAB.rasterizeWalls(room.walls);

  injectEnsembleSources(solverA, [s1], { type: 'ricker', baseAmplitude: 2.2, normalizeEnsembleGain: false });
  injectEnsembleSources(solverB, [s2], { type: 'ricker', baseAmplitude: 2.2, normalizeEnsembleGain: false });
  injectEnsembleSources(solverAB, [s1, s2, sMuted], { type: 'ricker', baseAmplitude: 2.2, normalizeEnsembleGain: false });

  solverA.step(140);
  solverB.step(140);
  solverAB.step(140);

  let maxErr = 0;
  let maxField = 0;
  for (let i = 0; i < solverAB.size; i++) {
    const expected = solverA.pCurr[i] + solverB.pCurr[i];
    const actual = solverAB.pCurr[i];
    const err = Math.abs(actual - expected);
    if (err > maxErr) maxErr = err;
    if (Math.abs(actual) > maxField) maxField = Math.abs(actual);
  }

  assert.ok(maxField > 0.05, `Expected active acoustic wavefield, got peak=${maxField}`);
  assert.ok(
    maxErr < 1e-4,
    `FDTD linear superposition violated: max |p(S1+S2) - (p(S1)+p(S2))| = ${maxErr} (peak=${maxField})`
  );

  // Muted source alone must inject exact zero energy
  const solverMute = new FDTDSolver(opts);
  solverMute.rasterizeWalls(room.walls);
  const injected = injectEnsembleSources(solverMute, [sMuted], { type: 'ricker', baseAmplitude: 2.5 });
  solverMute.step(40);
  assert.equal(injected, 0);
  assert.equal(solverMute.getTotalEnergy(), 0);
});

test('M13: Two coherent sources produce crisp constructive antinodes and destructive nodal interference fringes', () => {
  // Free-field PML tank (no interior walls) with 2 symmetric coherent sine sources at f = 343 Hz (lambda = 1.0 m)
  const opts = { nx: 240, ny: 150, energyDecay: 1.0, airDamping: 0 };
  const f0 = 343.0; // lambda = c / f = 1.000 m
  const xSrc = 8.0;
  const y1 = 6.0;
  const y2 = 9.0; // separation d = 3.0 m = 3*lambda

  // Probe x = 14.0 (6 m downstream):
  // - Geometric bisector (14.0, 7.5): r1 == r2 => Delta_r = 0 (constructive for in-phase, nodal for 180 deg anti-phase)
  // - Off-axis destructive fringe where |r1 - r2| = 0.5*lambda = 0.5 m:
  //   At x = 14.0, y = 7.5 + dy: sqrt(36 + (dy+1.5)^2) - sqrt(36 + (dy-1.5)^2) = 0.5 => dy ≈ 1.045 m (y = 8.545)
  const probeX = 14.0;
  const constructiveY = 7.5;
  const destructiveY = 8.545;

  const sInPhase1 = createEnsembleSource(0, { x: xSrc, y: y1, frequency: f0, phaseDeg: 0, gain: 1.0, skipClamp: true });
  const sInPhase2 = createEnsembleSource(1, { x: xSrc, y: y2, frequency: f0, phaseDeg: 0, gain: 1.0, skipClamp: true });
  const sAntiPhase2 = createEnsembleSource(1, { x: xSrc, y: y2, frequency: f0, phaseDeg: 180, gain: 1.0, skipClamp: true });

  const inPhase = new FDTDSolver(opts);
  const antiPhase = new FDTDSolver(opts);

  injectEnsembleSources(inPhase, [sInPhase1, sInPhase2], {
    type: 'sine',
    baseAmplitude: 1.8,
    normalizeEnsembleGain: false,
  });
  injectEnsembleSources(antiPhase, [sInPhase1, sAntiPhase2], {
    type: 'sine',
    baseAmplitude: 1.8,
    normalizeEnsembleGain: false,
  });

  // Propagate to steady state, then measure steady-state RMS energy over 2 full wave cycles
  inPhase.step(180);
  antiPhase.step(180);
  inPhase.clearEnergy();
  antiPhase.clearEnergy();
  inPhase.step(60);
  antiPhase.step(60);

  const eConstructive = inPhase.getAccumulatedEnergyInRadius(probeX, constructiveY, 0.22);
  const eDestructiveFringe = inPhase.getAccumulatedEnergyInRadius(probeX, destructiveY, 0.22);
  const eAntiBisector = antiPhase.getAccumulatedEnergyInRadius(probeX, constructiveY, 0.14);
  const pInBisector = Math.abs(inPhase.samplePressure(probeX, constructiveY));
  const pAntiBisector = Math.abs(antiPhase.samplePressure(probeX, constructiveY));

  assert.ok(eConstructive > 0.1, `Expected strong constructive antinode energy, got ${eConstructive}`);
  const fringeRatio = eConstructive / Math.max(1e-12, eDestructiveFringe);
  assert.ok(
    fringeRatio > 5.0,
    `Expected strong constructive/destructive geometric fringe contrast (>5x), got ${fringeRatio.toFixed(2)}x (E_max=${eConstructive.toFixed(4)}, E_min=${eDestructiveFringe.toFixed(4)})`
  );

  // Exact symmetric anti-phase (0° vs 180°) cancellation along the central nodal line
  const antiRatio = eAntiBisector / eConstructive;
  assert.ok(
    antiRatio < 0.02,
    `Expected sharp anti-phase destructive nodal line on bisector (<2% of in-phase), got ${(antiRatio * 100).toFixed(3)}%`
  );
  assert.ok(
    pAntiBisector < 5e-3 && pAntiBisector < pInBisector * 5e-3,
    `Expected sharp pressure null (>46 dB cancellation) on anti-phase symmetry axis, got |p_anti|=${pAntiBisector} vs |p_in|=${pInBisector}`
  );
});

test('M13: Ensemble KEMAR 3D raytracer produces distinct per-source azimuth, ITD, ILD, and elevation pinna separation', () => {
  for (const presetId of ['vienna', 'cathedral']) {
    const room = clonePreset(presetId);
    const acoustics = computeRoomAcoustics(room);
    const chamber = buildEnsemblePreset('chamber', room);
    assert.equal(chamber.length, 6);

    const cache = new Map();
    const res = traceAndSynthesizeEnsemble(room, chamber, acoustics, {
      hrtfMode: 'kemar',
      selectedSourceId: 'S1',
      cache,
      geometryVersion: 1,
    });

    assert.equal(res.entries.length, 6);
    const violin = res.byId.get('S1');     // Stage left (listener's LEFT -> negative azimuth/ITD)
    const cello = res.byId.get('S2');      // Stage right (listener's RIGHT -> positive azimuth/ITD)
    const perc = res.byId.get('S3');       // Upstage center (near 0 azimuth, longer direct delay)
    const vocal = res.byId.get('S4');      // Elevated choir (+34 deg -> higher N1 pinna notch)

    assert.ok(
      violin.azimuthDeg < -5 && violin.itdMs < -0.04,
      `${presetId}: Violin (S1) must be on listener's left (az=${violin.azimuthDeg.toFixed(1)}°, ITD=${violin.itdMs.toFixed(3)}ms)`
    );
    assert.ok(
      cello.azimuthDeg > 5 && cello.itdMs > 0.04,
      `${presetId}: Cello (S2) must be on listener's right (az=${cello.azimuthDeg.toFixed(1)}°, ITD=${cello.itdMs.toFixed(3)}ms)`
    );
    assert.ok(
      Math.abs(perc.azimuthDeg) < 6 && Math.abs(perc.itdMs) < 0.06,
      `${presetId}: Percussion (S3) must be near center (az=${perc.azimuthDeg.toFixed(1)}°, ITD=${perc.itdMs.toFixed(3)}ms)`
    );
    assert.ok(
      perc.directDelayMs > violin.directDelayMs,
      `${presetId}: Upstage Percussion (${perc.directDelayMs.toFixed(2)}ms) should arrive later than downstage Violin (${violin.directDelayMs.toFixed(2)}ms)`
    );

    // Direct KEMAR HRIR lateralization energy check: Violin louder in Left ear, Cello louder in Right ear
    const energyOf = (arr) => arr.reduce((acc, v) => acc + v * v, 0);
    assert.ok(
      energyOf(violin.irData.directHrir.left) > energyOf(violin.irData.directHrir.right),
      `${presetId}: Violin direct HRIR must be louder in left ear`
    );
    assert.ok(
      energyOf(cello.irData.directHrir.right) > energyOf(cello.irData.directHrir.left),
      `${presetId}: Cello direct HRIR must be louder in right ear`
    );

    // Elevated Choir/Vocal (S4, +34°) must shift KEMAR N1 pinna notch significantly upward vs ear-level S1 (0°)
    assert.ok(
      vocal.irData.directHrtf.n1Hz > violin.irData.directHrtf.n1Hz + 800,
      `${presetId}: Elevated Choir N1 (${vocal.irData.directHrtf.n1Hz}Hz) must exceed ear-level Violin N1 (${violin.irData.directHrtf.n1Hz}Hz) by >800Hz`
    );

    // Incremental cache check: moving only S2 reuses exact cached IR references for S1, S3..S6
    const moved = chamber.map((s) => (s.id === 'S2' ? { ...s, x: s.x + 0.35 } : s));
    const res2 = traceAndSynthesizeEnsemble(room, moved, acoustics, {
      hrtfMode: 'kemar',
      selectedSourceId: 'S2',
      cache,
      geometryVersion: 1,
    });
    assert.equal(res2.byId.get('S1').irData === violin.irData, true, 'Unmoved S1 should reuse cached IR');
    assert.equal(res2.byId.get('S3').irData === perc.irData, true, 'Unmoved S3 should reuse cached IR');
    assert.equal(res2.byId.get('S2').irData !== cello.irData, true, 'Moved S2 must recompute fresh IR');
  }
});

test('M13: All ensemble presets and +Add Source placements stay strictly inside room walls and air cells across all 5 presets', () => {
  assert.equal(MAX_ENSEMBLE_SOURCES, 6);
  assert.equal(SOURCE_PALETTE.length, 6);
  assert.ok(ENSEMBLE_INSTRUMENTS.length >= 6);

  const requiredStems = ['cello', 'violin', 'percussion', 'vocal', 'brass', 'bass'];
  const stemIds = new Set(AUDIO_STEMS.map((s) => s.id));
  for (const st of requiredStems) {
    assert.ok(stemIds.has(st), `AUDIO_STEMS missing M13 ensemble stem "${st}"`);
  }

  for (const presetId of PRESET_ORDER) {
    const room = clonePreset(presetId);
    const solver = new FDTDSolver({ nx: 240, ny: 150 });
    solver.rasterizeWalls(room.walls);

    const expectedCounts = { solo: 1, quartet: 4, chamber: 6 };
    for (const [ensKey, expectedLen] of Object.entries(expectedCounts)) {
      const sources = buildEnsemblePreset(ensKey, room);
      assert.equal(sources.length, expectedLen, `${presetId}/${ensKey} source count mismatch`);

      const seenIds = new Set();
      for (const s of sources) {
        assert.ok(!seenIds.has(s.id), `${presetId}/${ensKey} duplicate badge ${s.id}`);
        seenIds.add(s.id);
        assert.ok(
          isPointInsideRoom(s.x, s.y, room, 0.34),
          `${presetId}/${ensKey} source ${s.id} (${s.x}, ${s.y}) is outside room interior walls!`
        );
        const gx = Math.floor(solver.worldToGridX(s.x));
        const gy = Math.floor(solver.worldToGridY(s.y));
        assert.equal(
          solver.solidMask[gy * solver.nx + gx],
          0,
          `${presetId}/${ensKey} source ${s.id} (${s.x}, ${s.y}) landed on a solid FDTD wall cell!`
        );
      }
    }

    // Iteratively add sources from Solo up to MAX_ENSEMBLE_SOURCES=6 via findNextSourcePosition
    const growing = buildEnsemblePreset('solo', room);
    while (growing.length < MAX_ENSEMBLE_SOURCES) {
      const slot = getNextFreeSlotIndex(growing);
      const next = findNextSourcePosition(growing, room);
      const created = createEnsembleSource(slot, next, room);
      assert.ok(
        isPointInsideRoom(created.x, created.y, room, 0.34),
        `${presetId}/+Add source ${created.id} (${created.x}, ${created.y}) outside room!`
      );
      growing.push(created);
    }
    assert.equal(growing.length, 6);

    // Out-of-bounds coordinates clamp cleanly back inside room walls
    const clamped = clampSourceToRoom(0.1, 0.1, room);
    assert.ok(isPointInsideRoom(clamped.x, clamped.y, room, 0.34), `${presetId}: clampSourceToRoom must return interior point`);
  }
});

test('M13: Zero NaN/Infinity across 400 steps with all 6 simultaneous ensemble sources in Single-Band, Tri-Band, GPU fallback, and BinauralEngine', () => {
  const cathedral = clonePreset('cathedral');
  const chamber = buildEnsemblePreset('chamber', cathedral);

  // 1. Single-Band CPU FDTD (240x150) with 6 simultaneous pulsed + continuous sources over 400 steps
  const single = new FDTDSolver({ nx: 240, ny: 150 });
  single.rasterizeWalls(cathedral.walls);
  const countSingle = injectEnsembleSources(single, chamber, {
    type: 'ricker',
    baseAmplitude: 2.6,
    normalizeEnsembleGain: true,
  });
  assert.equal(countSingle, 6);
  single.step(200);
  injectEnsembleSources(single, chamber, {
    type: 'sine',
    baseAmplitude: 1.6,
    normalizeEnsembleGain: true,
    durationSteps: 200,
  });
  single.step(200);

  const stSingle = single.checkStability();
  assert.equal(stSingle.stable, true, 'Single-band 6-source FDTD must remain finite across 400 steps');
  assert.ok(stSingle.maxAbs > 0 && stSingle.maxAbs < 50, `Unexpected peak amplitude ${stSingle.maxAbs}`);
  for (let i = 0; i < single.energyMap.length; i++) {
    assert.ok(Number.isFinite(single.energyMap[i]) && single.energyMap[i] >= 0);
  }

  // 2. Tri-Band Parallel FDTD (160x100) with 6 simultaneous sources over 400 steps
  const multi = new MultiBandFDTDSolver({ nx: 160, ny: 100 });
  multi.rasterizeWalls(cathedral.walls);
  injectEnsembleSources(multi, chamber, {
    type: 'ricker',
    baseAmplitude: 2.4,
    normalizeEnsembleGain: true,
  });
  multi.step(400);

  const stMulti = multi.checkStability();
  assert.equal(stMulti.stable, true, 'Tri-band 6-source FDTD must remain finite across 400 steps');
  assert.ok(multi.getTotalEnergy() > 0);

  // 3. Headless WebGL2 GPU solver handles 6-source injection with phase/delay cleanly without throwing
  const gpu = new WebGL2FDTDSolver({ nx: 512, ny: 320 });
  assert.doesNotThrow(() => {
    gpu.rasterizeWalls(cathedral.walls);
    const n = injectEnsembleSources(gpu, chamber, { type: 'ricker', baseAmplitude: 2.4 });
    assert.equal(n, 6);
    assert.equal(gpu.sources.length, 6);
    gpu.step(10);
  });

  // 4. Headless BinauralEngine accepts 6-source ensemble state cleanly without throwing
  const acoustics = computeRoomAcoustics(cathedral);
  const ensRes = traceAndSynthesizeEnsemble(cathedral, chamber, acoustics, { hrtfMode: 'kemar', numRays: 120 });
  const irMap = new Map(ensRes.entries.map((e) => [e.id, e.irData]));
  const binaural = new BinauralEngine();
  binaural.updateEnsembleState(chamber, irMap);
  assert.equal(binaural.ensembleMode, true);
  assert.equal(binaural.ensembleSources.length, 6);
  assert.equal(binaural.ensembleIRMap.size, 6);
});

/* ── Milestone M14: Quadratic Residue Diffuser (QRD) & Curved Arc CAD Tests ── */

test('M14: Exact Schroeder QRD-N quadratic residue sequences (N=7, 11, 13), well-depth bounds <= lambda_0/2, and design bandwidth [f0, N*f0/2]', () => {
  const expectedSequences = {
    7: [0, 1, 4, 2, 2, 4, 1],
    11: [0, 1, 4, 9, 5, 3, 3, 5, 9, 4, 1],
    13: [0, 1, 4, 9, 3, 12, 10, 10, 12, 3, 9, 4, 1],
  };

  assert.deepEqual(QRD_PRIMES, [7, 11, 13]);

  for (const N of QRD_PRIMES) {
    for (const f0 of [500, 1000, 1600]) {
      const spec = computeQRDSequence(N, f0, { material: 'oak' });
      assert.equal(spec.N, N);
      assert.deepEqual(spec.residues, expectedSequences[N], `Exact n^2 mod ${N} sequence must match`);

      const lambda0 = 343.0 / f0;
      const halfLambda = lambda0 * 0.5;
      assert.ok(Math.abs(spec.wavelength0 - lambda0) < 1e-9);
      assert.ok(Math.abs(spec.halfWavelength - halfLambda) < 1e-9);
      assert.deepEqual(spec.designBandwidthHz, [f0, (N * f0) / 2]);

      for (let n = 0; n < N; n++) {
        const expectedDepth = (expectedSequences[N][n] / N) * halfLambda;
        assert.ok(Math.abs(spec.wellDepths[n] - expectedDepth) < 1e-9, `Well ${n} depth mismatch for QRD-${N}`);
        assert.ok(spec.wellDepths[n] >= 0, 'Well depth must be non-negative');
        assert.ok(spec.wellDepths[n] <= halfLambda + 1e-12, `Well depth must satisfy d_n <= lambda_0/2`);
      }
      assert.ok(spec.maxDepth <= halfLambda + 1e-12);
      assert.ok(spec.maxDepth > 0);

      // Scattering efficiency must be markedly higher inside [f0, N*f0/2] than well below f0
      const sSub = getQRDScatteringAtFrequency(N, f0, f0 * 0.25, 0.1);
      const sMid = getQRDScatteringAtFrequency(N, f0, f0 * 1.8, 0.1);
      assert.ok(sMid > 0.7, `In-band QRD-${N} scattering should exceed 0.70 (got ${sMid})`);
      assert.ok(sMid > sSub * 2.5, `In-band scattering (${sMid}) must exceed sub-f0 scattering (${sSub})`);
    }
  }
});

test('M14: Curved Concave vs. Convex Arc geometry continuity, focal sagitta sign, and FDTD concave caustic focusing vs. convex dispersion', () => {
  const x1 = 8.0, y1 = 5.5, x2 = 16.0, y2 = 5.5; // chord L = 8.0 m, normal = (0, +1)

  for (const curveType of ['circular', 'parabolic']) {
    const convex = generateCurvedArc(x1, y1, x2, y2, {
      arcMode: 'convex',
      curveType,
      bulge: 0.25,
      segments: 20,
      material: 'marble',
    });
    const concave = generateCurvedArc(x1, y1, x2, y2, {
      arcMode: 'concave',
      curveType,
      bulge: 0.25,
      segments: 20,
      material: 'marble',
    });

    assert.equal(convex.curvatureType, 'convex');
    assert.equal(concave.curvatureType, 'concave');
    assert.ok(convex.sagitta > 0, `${curveType} convex sagitta must be positive`);
    assert.ok(concave.sagitta < 0, `${curveType} concave sagitta must be negative`);
    assert.ok(Math.abs(convex.sagitta + concave.sagitta) < 1e-9, 'Symmetric bulge must produce opposite signed sagittas');

    // Exact endpoint pinning & C0 vertex continuity across all CAD wall segments
    for (const arc of [convex, concave]) {
      assert.equal(arc.walls.length, 20);
      assert.ok(Math.hypot(arc.walls[0].x1 - x1, arc.walls[0].y1 - y1) < 1e-9, 'Arc start must pin to (x1, y1)');
      const lastW = arc.walls[arc.walls.length - 1];
      assert.ok(Math.hypot(lastW.x2 - x2, lastW.y2 - y2) < 1e-9, 'Arc end must pin to (x2, y2)');
      for (let k = 0; k < arc.walls.length - 1; k++) {
        const cur = arc.walls[k];
        const nxt = arc.walls[k + 1];
        assert.ok(
          Math.hypot(cur.x2 - nxt.x1, cur.y2 - nxt.y1) < 1e-9,
          `Segment ${k}->${k + 1} must have exact C0 vertex continuity`
        );
      }
      assert.ok(Number.isFinite(arc.focalLength) && arc.focalLength > 0);
      assert.ok(arc.focalPoint && Number.isFinite(arc.focalPoint.x) && Number.isFinite(arc.focalPoint.y));
    }

    // Check exact parabolic focal length f = L^2 / (16|h|) and circular radius R = (L^2/(8|h|)) + |h|/2
    if (curveType === 'parabolic') {
      const expectedF = (8.0 * 8.0) / (16 * Math.abs(concave.sagitta)); // 64 / 32 = 2.0 m
      assert.ok(Math.abs(concave.focalLength - expectedF) < 1e-9);
      assert.ok(Math.abs(concave.apex.y - 3.5) < 1e-9);
      assert.ok(Math.abs(concave.focalPoint.y - 5.5) < 1e-9);
    } else {
      const h = Math.abs(concave.sagitta);
      const expectedR = (8.0 * 8.0) / (8 * h) + h * 0.5;
      assert.ok(Math.abs(concave.radiusOfCurvature - expectedR) < 1e-9);
      assert.ok(Math.abs(concave.focalLength - expectedR * 0.5) < 1e-9);
      for (const pt of concave.points) {
        const distToCenter = Math.hypot(pt.x - concave.circleCenter.x, pt.y - concave.circleCenter.y);
        assert.ok(Math.abs(distToCenter - expectedR) < 1e-6, 'All circular arc vertices must lie at exact radius R');
      }
    }
  }

  // FDTD physical check: concave parabolic shell focuses plane-wave energy sharply onto focalPoint
  // whereas convex parabolic diffuser disperses energy away from the focal spot
  const concaveShell = generateCurvedArc(8.0, 5.5, 16.0, 5.5, {
    arcMode: 'concave',
    curveType: 'parabolic',
    bulge: 0.25,
    segments: 24,
    material: 'marble',
  });
  const convexShell = generateCurvedArc(8.0, 5.5, 16.0, 5.5, {
    arcMode: 'convex',
    curveType: 'parabolic',
    bulge: 0.25,
    segments: 24,
    material: 'marble',
  });

  const measureFocusConcentration = (walls) => {
    const s = new FDTDSolver({ nx: 240, ny: 150, pmlThickness: 10 });
    const free = new FDTDSolver({ nx: 240, ny: 150, pmlThickness: 10 });
    s.rasterizeWalls(walls);
    free.rasterizeWalls([]);
    for (let k = 0; k < 21; k++) {
      const sx = 8.8 + (k / 20) * 6.4;
      s.injectPulse(sx, 11.0, 0.25, 'ricker', 550);
      free.injectPulse(sx, 11.0, 0.25, 'ricker', 550);
    }
    const fp = concaveShell.focalPoint;
    let focusE = 0;
    let flankE = 0;
    for (let step = 0; step < 250; step++) {
      s.step(1);
      free.step(1);
      const pf = s.samplePressure(fp.x, fp.y) - free.samplePressure(fp.x, fp.y);
      const pl = s.samplePressure(fp.x - 2.6, fp.y) - free.samplePressure(fp.x - 2.6, fp.y);
      const pr = s.samplePressure(fp.x + 2.6, fp.y) - free.samplePressure(fp.x + 2.6, fp.y);
      focusE += pf * pf;
      flankE += 0.5 * (pl * pl + pr * pr);
    }
    assert.equal(s.checkStability().stable, true);
    return { focusE, flankE, ratio: focusE / Math.max(1e-9, flankE) };
  };

  const concMetrics = measureFocusConcentration(concaveShell.walls);
  const convMetrics = measureFocusConcentration(convexShell.walls);
  assert.ok(
    concMetrics.ratio > 8.0,
    `Concave shell must focus sound sharply onto its focal spot (ratio=${concMetrics.ratio.toFixed(2)})`
  );
  assert.ok(
    concMetrics.focusE > convMetrics.focusE * 4.0,
    `Concave focal energy (${concMetrics.focusE.toFixed(2)}) must greatly exceed convex (${convMetrics.focusE.toFixed(2)})`
  );
});

test('M14: FDTD QRD-7 wall produces measurably broader angular scattering dispersion than a flat rigid specular wall', () => {
  const flatWall = [{ id: 'flat_ref', x1: 8.5, y1: 5.5, x2: 15.5, y2: 5.5, material: 'marble', thickness: 0.24 }];
  const qrd7 = generateQRDDiffuser(8.5, 5.5, 15.5, 5.5, {
    N: 7,
    designFreqHz: 500,
    periods: 2,
    material: 'marble',
  });

  // Also verify WebGL2 packBoundaryTexture rasterizes QRD stepped wells cleanly into solidMask
  const packed = packBoundaryTexture(qrd7.walls, { nx: 512, ny: 320 });
  let solidCells = 0;
  for (let i = 0; i < packed.solidMask.length; i++) solidCells += packed.solidMask[i];
  assert.ok(solidCells > 500, 'WebGL2 boundary texture must rasterize stepped QRD-7 wells and fins');

  const measureAngularDispersion = (walls) => {
    const nx = 300;
    const ny = 188;
    const wallSolver = new FDTDSolver({ nx, ny, worldWidth: 24, worldHeight: 15, pmlThickness: 13 });
    const freeSolver = new FDTDSolver({ nx, ny, worldWidth: 24, worldHeight: 15, pmlThickness: 13 });
    wallSolver.rasterizeWalls(walls);
    freeSolver.rasterizeWalls([]);

    // Collimated normal-incidence plane-wave beam illuminating the reflector face
    for (let k = 0; k < 25; k++) {
      const sx = 9.2 + (k / 24) * 5.6;
      const win = Math.sin(((k + 0.5) / 25) * Math.PI);
      const amp = 0.25 * (0.35 + 0.65 * win);
      wallSolver.injectPulse(sx, 8.2, amp, 'ricker', 820);
      freeSolver.injectPulse(sx, 8.2, amp, 'ricker', 820);
    }

    const anglesDeg = [];
    for (let a = -65; a <= 65; a += 5) anglesDeg.push(a);
    const energies = new Float64Array(anglesDeg.length);
    const cx = 12.0;
    const cy = 5.5;
    const R = 6.2;

    for (let step = 0; step < 340; step++) {
      wallSolver.step(1);
      freeSolver.step(1);
      for (let k = 0; k < anglesDeg.length; k++) {
        const rad = (anglesDeg[k] * Math.PI) / 180;
        const rx = cx + R * Math.sin(rad);
        const ry = cy + R * Math.cos(rad);
        const ps = wallSolver.samplePressure(rx, ry) - freeSolver.samplePressure(rx, ry);
        energies[k] += ps * ps;
      }
    }

    assert.equal(wallSolver.checkStability().stable, true);

    let totalE = 0;
    let offAxisE = 0;
    let specularE = 0;
    let weightedAngSq = 0;
    for (let k = 0; k < anglesDeg.length; k++) {
      totalE += energies[k];
      if (Math.abs(anglesDeg[k]) >= 25) offAxisE += energies[k];
      if (Math.abs(anglesDeg[k]) <= 15) specularE += energies[k];
      weightedAngSq += energies[k] * anglesDeg[k] * anglesDeg[k];
    }
    return {
      diffusionCoeff: computeDiffusionCoefficient(energies),
      offAxisRatio: offAxisE / Math.max(1e-12, totalE),
      specularRatio: specularE / Math.max(1e-12, totalE),
      rmsAngleDeg: Math.sqrt(weightedAngSq / Math.max(1e-12, totalE)),
    };
  };

  const flat = measureAngularDispersion(flatWall);
  const diff = measureAngularDispersion(qrd7.walls);

  assert.ok(
    diff.diffusionCoeff > flat.diffusionCoeff + 0.1,
    `QRD-7 diffusion coefficient (${diff.diffusionCoeff.toFixed(3)}) must exceed flat wall (${flat.diffusionCoeff.toFixed(3)})`
  );
  assert.ok(
    diff.offAxisRatio > flat.offAxisRatio * 2.0,
    `QRD-7 off-axis wide-angle energy (${diff.offAxisRatio.toFixed(3)}) must be >2x flat specular wall (${flat.offAxisRatio.toFixed(3)})`
  );
  assert.ok(
    diff.rmsAngleDeg > flat.rmsAngleDeg + 7.0,
    `QRD-7 angular RMS dispersion (${diff.rmsAngleDeg.toFixed(1)} deg) must be measurably broader than flat wall (${flat.rmsAngleDeg.toFixed(1)} deg)`
  );
  assert.ok(
    diff.specularRatio < flat.specularRatio - 0.15,
    `QRD-7 must break up specular beam concentration (${diff.specularRatio.toFixed(3)} vs flat ${flat.specularRatio.toFixed(3)})`
  );
});

test('M14: Hybrid raytracer applies physical QRD Lambertian scattering within [f0, N*f0/2], preserves Sabine/Eyring area, and snaps to vertices accurately', () => {
  // Build a simple shoebox room and compare flat oak rear wall vs. QRD-11 rear wall (f0=500Hz -> [500, 2750] Hz)
  const baseWalls = [
    { id: 'wN', x1: 2.0, y1: 2.0, x2: 22.0, y2: 2.0, material: 'plaster', thickness: 0.24 },
    { id: 'wS', x1: 22.0, y1: 13.0, x2: 2.0, y2: 13.0, material: 'plaster', thickness: 0.24 },
    { id: 'wW', x1: 2.0, y1: 13.0, x2: 2.0, y2: 2.0, material: 'plaster', thickness: 0.24 },
  ];
  const flatRear = { id: 'wE_flat', x1: 22.0, y1: 2.0, x2: 22.0, y2: 13.0, material: 'oak', thickness: 0.24 };
  // QRD-11 along east wall (22, 2) -> (22, 13): tangent=(0, +1), left-hand normal=(-1, 0) pointing into room!
  const qrd11 = generateQRDDiffuser(22.0, 2.0, 22.0, 13.0, {
    N: 11,
    designFreqHz: 500,
    material: 'oak',
    isTreatment: true,
    heightRatio: 1.0,
  });

  const flatRoom = {
    ceilingHeight: 8.0,
    floorMaterial: 'oak',
    ceilingMaterial: 'plaster',
    source: { x: 8.0, y: 7.5 },
    listener: { x: 15.0, y: 7.5, angle: 0 },
    walls: [...baseWalls, flatRear],
  };
  const qrdRoom = {
    ...flatRoom,
    walls: [...baseWalls, ...qrd11.walls],
  };

  // Sabine/Eyring total surface area must match identically (internal QRD fins must NOT overcount wall area!)
  const acFlat = computeRoomAcoustics(flatRoom);
  const acQrd = computeRoomAcoustics(qrdRoom);
  assert.ok(
    Math.abs(acFlat.totalSurfaceArea - acQrd.totalSurfaceArea) < 1e-6,
    `QRD internal fins must not inflate Sabine surface area (${acQrd.totalSurfaceArea} vs ${acFlat.totalSurfaceArea})`
  );

  const raysQrd = traceAcousticRays(qrdRoom, { numRays: 240 });
  const diffusedPaths = raysQrd.allEarlyPaths.filter((p) => p.isDiffused);
  assert.ok(diffusedPaths.length >= 5, `QRD-11 room must generate multiple Lambertian diffused reflection paths (got ${diffusedPaths.length})`);

  // Diffused QRD paths must carry far more energy inside design bandwidth [500, 2750] Hz (idx 4 = 1kHz)
  // than well below design frequency (idx 0 = 63Hz)
  const sampleDiff = diffusedPaths[0];
  assert.ok(
    sampleDiff.bandGains[4] > sampleDiff.bandGains[0] * 2.0,
    `QRD diffuse ray gain at 1kHz (${sampleDiff.bandGains[4].toFixed(4)}) must exceed 63Hz (${sampleDiff.bandGains[0].toFixed(4)})`
  );

  // Snap-to-vertex check
  const nearCorner = snapToRoomVertex(2.18, 2.22, flatRoom.walls, 0.45);
  assert.equal(nearCorner.snapped, true);
  assert.equal(nearCorner.x, 2.0);
  assert.equal(nearCorner.y, 2.0);

  const farPoint = snapToRoomVertex(12.0, 7.5, flatRoom.walls, 0.45);
  assert.equal(farPoint.snapped, false);
});

test('M14: Zero NaN/Infinity across 400 steps in Single-Band FDTD, Tri-Band FDTD, and Raytracer/IR with QRD-7, QRD-13, Concave & Convex Arcs', () => {
  const room = clonePreset('vienna');
  const qrd7 = generateQRDDiffuser(19.5, 3.2, 19.5, 7.2, { N: 7, designFreqHz: 600, material: 'oak' });
  const qrd13 = generateQRDDiffuser(19.5, 7.8, 19.5, 11.8, { N: 13, designFreqHz: 1000, material: 'oak' });
  const concaveArc = generateCurvedArc(5.0, 2.6, 11.0, 2.6, { arcMode: 'concave', curveType: 'circular', bulge: 0.26, material: 'marble' });
  const convexArc = generateCurvedArc(5.0, 12.4, 11.0, 12.4, { arcMode: 'convex', curveType: 'parabolic', bulge: 0.24, material: 'oak' });

  room.walls.push(...qrd7.walls, ...qrd13.walls, ...concaveArc.walls, ...convexArc.walls);

  // 1. Single-Band CPU FDTD stability
  const fdtd = new FDTDSolver({ nx: 240, ny: 150 });
  fdtd.rasterizeWalls(room.walls);
  fdtd.injectPulse(room.source.x, room.source.y, 2.8, 'ricker', 480);
  fdtd.step(400);
  const st1 = fdtd.checkStability();
  assert.equal(st1.stable, true, 'Single-band FDTD with QRD & curved arcs must have zero NaN/Infinity');
  assert.ok(st1.maxAbs > 0 && st1.maxAbs < 50);

  // 2. Tri-Band CPU FDTD stability
  const multi = new MultiBandFDTDSolver({ nx: 160, ny: 100 });
  multi.rasterizeWalls(room.walls);
  multi.injectPulse(room.source.x, room.source.y, 2.4, 'ricker');
  multi.step(400);
  assert.equal(multi.checkStability().stable, true, 'Tri-band FDTD with QRD & curved arcs must have zero NaN/Infinity');

  // 3. Raytracer + KEMAR Stereo IR synthesis stability
  const ac = computeRoomAcoustics(room);
  const rays = traceAcousticRays(room, { numRays: 180 });
  const ir = generateRoomIR(room, rays, ac, { hrtfMode: 'kemar', sampleRate: 22050 });
  assert.ok(Number.isFinite(ac.rt60Eyring) && ac.rt60Eyring > 0.2);
  assert.ok(Number.isFinite(ir.clarityC80) && Number.isFinite(ir.sti));
  for (let i = 0; i < ir.length; i++) {
    assert.ok(Number.isFinite(ir.left[i]) && Math.abs(ir.left[i]) <= 1.0);
    assert.ok(Number.isFinite(ir.right[i]) && Math.abs(ir.right[i]) <= 1.0);
  }
});

/* ── Milestone M15: Room Eigenmode & Standing-Wave Modal Calculator Tests ──── */

test('M15: Exact analytical eigenfrequencies f(1,0,0), f(1,1,0), f(1,1,1) and Axial/Tangential/Oblique classification counts', () => {
  const Lx = 6.8;
  const Ly = 4.6;
  const Lz = 3.1;
  const c = SPEED_OF_SOUND; // 343.0 m/s

  // Exact analytical formulas
  const expected100 = c / (2 * Lx);
  const expected010 = c / (2 * Ly);
  const expected001 = c / (2 * Lz);
  const expected110 = (c / 2) * Math.sqrt(1 / (Lx * Lx) + 1 / (Ly * Ly));
  const expected111 = (c / 2) * Math.sqrt(1 / (Lx * Lx) + 1 / (Ly * Ly) + 1 / (Lz * Lz));

  assert.ok(Math.abs(computeEigenfrequency(1, 0, 0, Lx, Ly, Lz, c) - expected100) < 1e-12);
  assert.ok(Math.abs(computeEigenfrequency(0, 1, 0, Lx, Ly, Lz, c) - expected010) < 1e-12);
  assert.ok(Math.abs(computeEigenfrequency(0, 0, 1, Lx, Ly, Lz, c) - expected001) < 1e-12);
  assert.ok(Math.abs(computeEigenfrequency(1, 1, 0, Lx, Ly, Lz, c) - expected110) < 1e-12);
  assert.ok(Math.abs(computeEigenfrequency(1, 1, 1, Lx, Ly, Lz, c) - expected111) < 1e-12);

  // Mode type classification
  assert.equal(classifyEigenmode(1, 0, 0), MODE_TYPES.AXIAL);
  assert.equal(classifyEigenmode(0, 3, 0), MODE_TYPES.AXIAL);
  assert.equal(classifyEigenmode(0, 0, 2), MODE_TYPES.AXIAL);
  assert.equal(classifyEigenmode(1, 1, 0), MODE_TYPES.TANGENTIAL);
  assert.equal(classifyEigenmode(2, 0, 1), MODE_TYPES.TANGENTIAL);
  assert.equal(classifyEigenmode(0, 1, 2), MODE_TYPES.TANGENTIAL);
  assert.equal(classifyEigenmode(1, 1, 1), MODE_TYPES.OBLIQUE);
  assert.equal(classifyEigenmode(2, 3, 1), MODE_TYPES.OBLIQUE);

  // Enumerate all modes in 20–300 Hz and verify exact match & classification counts
  const res = computeRoomEigenmodes({ Lx, Ly, Lz }, { minFreqHz: 20, maxFreqHz: 300, c });
  const byId = new Map(res.modes.map((m) => [m.id, m]));

  assert.ok(byId.has('1_0_0'), '(1,0,0) must be inside 20-300 Hz for 6.8m length');
  assert.ok(Math.abs(byId.get('1_0_0').frequency - expected100) < 1e-9);
  assert.equal(byId.get('1_0_0').type, MODE_TYPES.AXIAL);

  assert.ok(byId.has('1_1_0'));
  assert.ok(Math.abs(byId.get('1_1_0').frequency - expected110) < 1e-9);
  assert.equal(byId.get('1_1_0').type, MODE_TYPES.TANGENTIAL);

  assert.ok(byId.has('1_1_1'));
  assert.ok(Math.abs(byId.get('1_1_1').frequency - expected111) < 1e-9);
  assert.equal(byId.get('1_1_1').type, MODE_TYPES.OBLIQUE);

  // Counts must partition total cleanly and match independent brute-force enumeration
  assert.equal(
    res.counts.axial + res.counts.tangential + res.counts.oblique,
    res.counts.total,
    'Axial + Tangential + Oblique must equal total mode count'
  );
  assert.equal(res.modes.length, res.counts.total);

  // Independent axial count check: floor(2*300*Lx/c) + floor(2*300*Ly/c) + floor(2*300*Lz/c)
  // (since all fundamentals > 20 Hz for 6.8 x 4.6 x 3.1m)
  const exactAxialCount =
    Math.floor((2 * 300 * Lx) / c) +
    Math.floor((2 * 300 * Ly) / c) +
    Math.floor((2 * 300 * Lz) / c);
  assert.equal(res.counts.axial, exactAxialCount, `Expected exactly ${exactAxialCount} axial modes in 20–300 Hz`);
  assert.ok(res.counts.tangential > res.counts.axial, 'Tangential mode count should exceed axial count across 20-300 Hz');
  assert.ok(res.counts.oblique > res.counts.tangential, 'Oblique mode count should exceed tangential count across 20-300 Hz');

  // Verify ascending frequency sort order
  for (let i = 1; i < res.modes.length; i++) {
    assert.ok(res.modes[i].frequency >= res.modes[i - 1].frequency - 1e-12);
  }
});

test('M15: Schroeder crossover frequency scales strictly with sqrt(RT60 / V) across parameter sweeps and presets', () => {
  const f1 = computeSchroederFrequency(1.0, 400);
  assert.ok(Math.abs(f1 - 2000 * Math.sqrt(1.0 / 400)) < 1e-12);
  assert.ok(Math.abs(f1 - 100.0) < 1e-12, `f_s(RT60=1.0, V=400) must equal 100 Hz (got ${f1})`);

  // Doubling RT60 scales f_s by sqrt(2)
  const fDoubleRt = computeSchroederFrequency(2.0, 400);
  assert.ok(Math.abs(fDoubleRt / f1 - Math.SQRT2) < 1e-12, 'Doubling RT60 must scale f_s by sqrt(2)');

  // Quadrupling Volume halves f_s
  const fQuadVol = computeSchroederFrequency(1.0, 1600);
  assert.ok(Math.abs(fQuadVol / f1 - 0.5) < 1e-12, 'Quadrupling volume must halve f_s');

  // Verify across all 5 architectural presets
  for (const id of PRESET_ORDER) {
    const room = clonePreset(id);
    const ac = computeRoomAcoustics(room);
    const analysis = analyzeRoomEigenmodes(room, ac);
    const expectedFs = 2000 * Math.sqrt(ac.rt60Eyring / ac.volume);
    assert.ok(
      Math.abs(analysis.schroederFreq - expectedFs) < 1e-6,
      `Preset ${id}: Schroeder f_s (${analysis.schroederFreq}) must match 2000*sqrt(RT60/V) (${expectedFs})`
    );
    assert.ok(analysis.schroederFreq > 15 && analysis.schroederFreq < 400);
  }
});

test('M15: Bonello modal density criterion flags degenerate cubic room (Lx=Ly=Lz) and passes well-proportioned room', () => {
  // 1. Degenerate cubic room 5m x 5m x 5m: triple-coincident axial/tangential modes & band gaps
  const cubeEigen = computeRoomEigenmodes({ Lx: 5.0, Ly: 5.0, Lz: 5.0 }, { minFreqHz: 20, maxFreqHz: 300 });
  const cubeBonello = evaluateBonelloCriterion(cubeEigen.allModes, { box: cubeEigen.box, maxEvalFreqHz: 200 });

  assert.equal(cubeBonello.passed, false, 'Cubic room (5x5x5m) must FAIL Bonello criterion');
  assert.equal(cubeBonello.status, 'warn');
  assert.equal(cubeBonello.monotonicPassed, false, 'Cubic room must fail 1/3-octave monotonic growth (31.5Hz: 3 -> 40Hz: 0)');
  assert.equal(cubeBonello.doubledPassed, false, 'Cubic room must fail doubled/clustered mode check');
  assert.equal(cubeBonello.hasAxialDegeneracy, true, 'Cubic room must flag degenerate equal axes');
  assert.ok(cubeBonello.doubledClusters.length >= 3, 'Cubic room must detect multiple 3x degenerate clusters');
  assert.ok(cubeBonello.violations.length >= 2);
  assert.equal(cubeBonello.bands.length, BONELLO_THIRD_OCTAVE_CENTERS.length);

  // 2. Well-proportioned acoustic studio (Louden/Bolt ratio 7.2m x 5.6m x 3.9m ≈ 1 : 1.44 : 1.85)
  const goodEigen = computeRoomEigenmodes({ Lx: 7.2, Ly: 5.6, Lz: 3.9 }, { minFreqHz: 20, maxFreqHz: 300 });
  const goodBonello = evaluateBonelloCriterion(goodEigen.allModes, { box: goodEigen.box, maxEvalFreqHz: 200 });

  assert.equal(goodBonello.passed, true, `Well-proportioned 7.2x5.6x3.9m room must PASS Bonello (violations: ${goodBonello.violations.join('; ')})`);
  assert.equal(goodBonello.status, 'pass');
  assert.equal(goodBonello.monotonicPassed, true);
  assert.equal(goodBonello.doubledPassed, true);
  assert.equal(goodBonello.hasAxialDegeneracy, false);

  // 3. Built-in presets sanity: Vienna Hall & Mastering Studio pass; Glass Atrium (Ly=Lz=11m) flags degeneracy
  const viennaRoom = clonePreset('vienna');
  const viennaAnalysis = analyzeRoomEigenmodes(viennaRoom, computeRoomAcoustics(viennaRoom));
  assert.equal(viennaAnalysis.bonello.passed, true, 'Vienna Shoebox Concert Hall should pass Bonello criterion');

  const atriumRoom = clonePreset('atrium');
  const atriumAnalysis = analyzeRoomEigenmodes(atriumRoom, computeRoomAcoustics(atriumRoom));
  assert.equal(atriumAnalysis.bonello.hasAxialDegeneracy, true, 'Glass Atrium (Ly=Lz=11.0m) must flag transverse/vertical axial degeneracy');
  assert.equal(atriumAnalysis.bonello.passed, false);
});

test('M15: Standing-wave (1,0,0) pressure nodal zero-crossing at x = x0 + Lx/2, strict interior air masking, and Listener seat null/peak detection', () => {
  const room = clonePreset('vienna');
  const box = extractEffectiveAcousticBox(room);
  const mode100 = { id: '1_0_0', nx: 1, ny: 0, nz: 0, label: '(1,0,0)', frequency: computeEigenfrequency(1, 0, 0, box.Lx, box.Ly, box.Lz), type: MODE_TYPES.AXIAL, ampWeight: 1.0 };

  // 1. Exact analytical nodal zero crossing at x = minX + Lx / 2
  const pMid = sampleStandingWavePressure(mode100, box, box.minX + box.Lx * 0.5, box.cy);
  const pLeft = sampleStandingWavePressure(mode100, box, box.minX, box.cy);
  const pRight = sampleStandingWavePressure(mode100, box, box.maxX, box.cy);
  assert.ok(Math.abs(pMid) < 1e-12, `Mode (1,0,0) pressure at x=Lx/2 must be exact zero (got ${pMid})`);
  assert.ok(Math.abs(pLeft - 1.0) < 1e-12, `Mode (1,0,0) pressure at x=0 must be +1 (got ${pLeft})`);
  assert.ok(Math.abs(pRight + 1.0) < 1e-12, `Mode (1,0,0) pressure at x=Lx must be -1 (got ${pRight})`);

  // 2. 2D Standing-wave field strictly masked to interior air cells (including Whispering Gallery ellipse & Cathedral pillars!)
  const fdtdCathedral = new FDTDSolver({ nx: 160, ny: 100 });
  const cathedral = clonePreset('cathedral');
  fdtdCathedral.rasterizeWalls(cathedral.walls);
  const catBox = extractEffectiveAcousticBox(cathedral);
  const fieldCat = computeStandingWaveField(mode100, cathedral, {
    nx: 160,
    ny: 100,
    box: catBox,
    solidMask: fdtdCathedral.solidMask,
    solidNx: 160,
    solidNy: 100,
  });

  assert.ok(fieldCat.interiorCellCount > 3000, 'Cathedral interior air mask must cover interior nave');
  // Every exterior & solid cell MUST have pressure === 0
  for (let i = 0; i < fieldCat.pressure.length; i++) {
    if (!fieldCat.interiorMask[i]) {
      assert.equal(fieldCat.pressure[i], 0, `Exterior/solid cell ${i} must have strictly zero standing-wave pressure`);
    }
  }
  // Corner outside room (0.5m, 0.5m) must be masked out (0)
  const extIdx = Math.floor((0.5 / 15.0) * 100) * 160 + Math.floor((0.5 / 24.0) * 160);
  assert.equal(fieldCat.interiorMask[extIdx], 0);
  assert.equal(fieldCat.pressure[extIdx], 0);

  // Nodal x-position for (1,0,0) must sit at exact room midpoint minX + Lx/2
  assert.equal(fieldCat.nodalXPositions.length, 1);
  assert.ok(Math.abs(fieldCat.nodalXPositions[0] - (catBox.minX + catBox.Lx * 0.5)) < 1e-9);
  assert.ok(fieldCat.nodalSegments.length >= 1, 'Mode (1,0,0) must emit clipped interior nodal segment(s)');

  // Verify pressure changes sign across x = minX + Lx/2 along central nave axis
  const gyMid = Math.floor((catBox.cy / 15.0) * 100);
  const gxLeft = Math.floor(((catBox.minX + catBox.Lx * 0.25) / 24.0) * 160);
  const gxRight = Math.floor(((catBox.minX + catBox.Lx * 0.75) / 24.0) * 160);
  assert.ok(fieldCat.pressure[gyMid * 160 + gxLeft] > 0.5, 'Left quarter of (1,0,0) must be positive antinode lobe');
  assert.ok(fieldCat.pressure[gyMid * 160 + gxRight] < -0.5, 'Right quarter of (1,0,0) must be negative antinode lobe');

  // 3. Ellipse interior mask check (Whispering Gallery)
  const ellipseRoom = clonePreset('whispering');
  const ellMask = buildInteriorAirMask(ellipseRoom, 120, 75);
  // Outside bounding corner of ellipse (rx=9.4, ry=5.9 at cx=12, cy=7.5 -> point (3.0, 2.0) is outside ellipse!)
  const ellCornerGx = Math.floor((3.0 / 24.0) * 120);
  const ellCornerGy = Math.floor((2.0 / 15.0) * 75);
  assert.equal(ellMask[ellCornerGy * 120 + ellCornerGx], 0, 'Point outside Whispering Gallery ellipse must be masked out');

  // 4. Listener seat modal response detects NULL at midpoint and PEAK near antinode wall
  const seatAtNull = evaluateListenerModalResponse([mode100], box, { x: box.minX + box.Lx * 0.5, y: box.cy, z: 1.5 });
  const nullInfo = seatAtNull.perMode.get('1_0_0');
  assert.equal(nullInfo.seatStatus, 'null', 'Listener at x=Lx/2 must detect a bass NULL for (1,0,0)');
  assert.ok(nullInfo.coupling3D < 1e-6);

  const seatAtPeak = evaluateListenerModalResponse([mode100], box, { x: box.minX + box.Lx * 0.04, y: box.cy, z: 1.5 });
  const peakInfo = seatAtPeak.perMode.get('1_0_0');
  assert.equal(peakInfo.seatStatus, 'peak', 'Listener near x=0 wall antinode must detect a bass PEAK for (1,0,0)');
  assert.ok(peakInfo.coupling3D > 0.95);
});

test('M15: Exciting a low-frequency room eigenmode via FDTD sine source builds stable standing-wave energy with zero NaN', () => {
  const room = clonePreset('mastering');
  const ac = computeRoomAcoustics(room);
  const analysis = analyzeRoomEigenmodes(room, ac);
  const mode200 = analysis.allModes.find((m) => m.id === '2_0_0');
  assert.ok(mode200 && mode200.frequency > 20 && mode200.frequency < 30, 'Mastering (2,0,0) should sit around ~22.6 Hz');

  const fdtd = new FDTDSolver({ nx: 240, ny: 150 });
  fdtd.rasterizeWalls(room.walls);
  fdtd.addSource({
    x: room.source.x,
    y: room.source.y,
    type: 'sine',
    amplitude: 2.35,
    frequency: mode200.frequency,
  });
  fdtd.step(300);

  const st = fdtd.checkStability();
  assert.equal(st.stable, true, 'Low-frequency eigenmode sine FDTD excitation must remain strictly stable');
  assert.ok(fdtd.getTotalEnergy() > 0.1, 'Continuous eigenfrequency sine source must pump measurable standing-wave energy into the room');
});

/* ── Milestone M16: Acoustic Treatment Auto-Optimizer (Target RT60 Solver) ──── */

test('M16: Optimizing bare Glass Atrium for Speech (0.55s) and Studio (0.30s) reduces RT60 error by >70%, boosts STI/C80, and detects flutter pairs & corners', () => {
  const bareAtrium = stripRoomToUntreated(clonePreset('atrium'));
  const bareAc = computeRoomAcoustics(bareAtrium);
  assert.ok(bareAc.rt60Eyring > 4.0, `Bare Glass Atrium RT60 should be > 4.0s (got ${bareAc.rt60Eyring})`);

  // Verify geometric detectors identify all 4 corners, parallel glass flutter-echo pairs, first reflections, and rear wall
  const corners = detectRoomCorners(bareAtrium);
  const flutterPairs = detectFlutterWallPairs(bareAtrium);
  const firstHits = detectFirstReflectionPoints(bareAtrium);
  const rearZone = detectRearDiffuserZone(bareAtrium);

  assert.equal(corners.length, 4, `Rectangular Glass Atrium must detect 4 pressure corners (got ${corners.length})`);
  assert.ok(flutterPairs.length >= 2, `Bare Glass Atrium must detect >= 2 parallel flutter wall pairs (got ${flutterPairs.length})`);
  assert.ok(flutterPairs[0].severity > 15, `Parallel glass wall pair should have high flutter severity (got ${flutterPairs[0].severity})`);
  assert.ok(firstHits.length >= 2, `Should detect 1st-order ISM reflection points (got ${firstHits.length})`);
  assert.ok(rearZone !== null && rearZone.spanLen >= 2.0, 'Should detect valid rear diffuser zone behind Listener');

  // Verify all built-in target room profiles exist with exact target RT60s
  assert.deepEqual(TREATMENT_PROFILE_ORDER, ['studio', 'speech', 'chamber', 'symphony']);
  assert.equal(getTreatmentProfile('studio').targetRt60, 0.30);
  assert.equal(getTreatmentProfile('speech').targetRt60, 0.55);
  assert.equal(getTreatmentProfile('chamber').targetRt60, 1.20);
  assert.equal(getTreatmentProfile('symphony').targetRt60, 1.95);
  assert.ok(TREATMENT_PROFILES.custom);

  // 1. Optimize bare Glass Atrium for Speech (0.55 s)
  const speechRes = optimizeRoomTreatment(bareAtrium, { profileId: 'speech' });
  assert.ok(
    speechRes.errorReductionPct > 70,
    `Speech optimization must reduce RT60 error by >70% (got ${speechRes.errorReductionPct.toFixed(1)}%, ${speechRes.before.rt60Eyring.toFixed(2)}s -> ${speechRes.after.rt60Eyring.toFixed(2)}s)`
  );
  assert.ok(
    Math.abs(speechRes.after.rt60Eyring - 0.55) < 0.12,
    `Speech optimized RT60 should converge near 0.55s (got ${speechRes.after.rt60Eyring.toFixed(2)}s)`
  );
  assert.ok(
    speechRes.after.sti - speechRes.before.sti > 0.20,
    `Speech optimization must significantly increase STI (${speechRes.before.sti.toFixed(2)} -> ${speechRes.after.sti.toFixed(2)})`
  );
  assert.ok(speechRes.counts.basstrap >= 1, 'Speech solution should place corner bass traps');
  assert.ok(
    speechRes.counts.foam + speechRes.counts.velvet >= 2,
    'Speech solution should place acoustic foam/velvet panels on flutter/first-reflection walls'
  );
  assert.ok(speechRes.totalAreaSqm > 10 && Number.isFinite(speechRes.totalAreaSqm));
  assert.ok(speechRes.totalCostUsd > 500 && Number.isFinite(speechRes.totalCostUsd));

  // 2. Optimize bare Glass Atrium for Mastering / Mixing Studio (0.30 s)
  const studioRes = optimizeRoomTreatment(bareAtrium, { profileId: 'studio' });
  assert.ok(
    studioRes.errorReductionPct > 70,
    `Studio optimization must reduce RT60 error by >70% (got ${studioRes.errorReductionPct.toFixed(1)}%, ${studioRes.before.rt60Eyring.toFixed(2)}s -> ${studioRes.after.rt60Eyring.toFixed(2)}s)`
  );
  assert.ok(
    studioRes.after.sti - studioRes.before.sti > 0.22,
    `Studio optimization must significantly increase STI (${studioRes.before.sti.toFixed(2)} -> ${studioRes.after.sti.toFixed(2)})`
  );
  assert.ok(
    studioRes.after.clarityC80 > studioRes.before.clarityC80 + 2.5,
    `Studio optimization must significantly raise Clarity C80 (${studioRes.before.clarityC80.toFixed(1)} -> ${studioRes.after.clarityC80.toFixed(1)} dB)`
  );
  assert.ok(studioRes.counts.qrd >= 1, 'Studio LEDE profile should place a rear QRD diffuser');

  // 3. Monotonic target convergence across Studio < Speech < Custom(0.85s) < Chamber < Symphony
  const customRes = optimizeRoomTreatment(bareAtrium, { profileId: 'custom', targetRt60: 0.85 });
  const chamberRes = optimizeRoomTreatment(bareAtrium, { profileId: 'chamber' });
  const symphonyRes = optimizeRoomTreatment(bareAtrium, { profileId: 'symphony' });

  assert.ok(chamberRes.counts.qrd >= 1, 'Chamber recital profile should preserve spaciousness with a rear QRD diffuser');
  assert.ok(symphonyRes.counts.qrd >= 1, 'Symphony hall profile should deploy a rear QRD diffuser');
  assert.ok(
    studioRes.after.rt60Eyring < speechRes.after.rt60Eyring &&
      speechRes.after.rt60Eyring < customRes.after.rt60Eyring &&
      customRes.after.rt60Eyring < chamberRes.after.rt60Eyring &&
      chamberRes.after.rt60Eyring < symphonyRes.after.rt60Eyring,
    `Expected monotonic RT60 convergence: studio(${studioRes.after.rt60Eyring.toFixed(2)}) < speech(${speechRes.after.rt60Eyring.toFixed(2)}) < custom0.85(${customRes.after.rt60Eyring.toFixed(2)}) < chamber(${chamberRes.after.rt60Eyring.toFixed(2)}) < symphony(${symphonyRes.after.rt60Eyring.toFixed(2)})`
  );
});

test('M16: Solver computes 8-band Sabine/Eyring deficit and selects Bass Traps when low-frequency 63–125Hz RT60 dominates', () => {
  // Construct a foam-lined room: mid/high RT60 is already dry (~0.16s), while 63–125Hz low end booms (~1.32s)!
  const bassHeavyRoom = {
    id: 'bass-heavy-studio',
    name: 'Foam-Lined Bass-Heavy Room',
    ceilingHeight: 3.8,
    floorMaterial: 'oak',
    ceilingMaterial: 'foam',
    untreatedFloorMaterial: 'concrete',
    untreatedCeilingMaterial: 'concrete',
    source: { x: 7.0, y: 7.5 },
    listener: { x: 17.0, y: 7.5, angle: Math.PI },
    walls: [
      { id: 'bh_n', x1: 4.0, y1: 3.0, x2: 20.0, y2: 3.0, material: 'foam', untreatedMaterial: 'concrete', isTreatment: false, thickness: 0.24, heightRatio: 1.0 },
      { id: 'bh_e', x1: 20.0, y1: 3.0, x2: 20.0, y2: 12.0, material: 'foam', untreatedMaterial: 'concrete', isTreatment: false, thickness: 0.24, heightRatio: 1.0 },
      { id: 'bh_s', x1: 20.0, y1: 12.0, x2: 4.0, y2: 12.0, material: 'foam', untreatedMaterial: 'concrete', isTreatment: false, thickness: 0.24, heightRatio: 1.0 },
      { id: 'bh_w', x1: 4.0, y1: 12.0, x2: 4.0, y2: 3.0, material: 'foam', untreatedMaterial: 'concrete', isTreatment: false, thickness: 0.24, heightRatio: 1.0 },
    ],
  };

  const baseAc = computeRoomAcoustics(bassHeavyRoom);
  const deficit = computeAbsorptionDeficit(baseAc, 0.30, 'studio');

  assert.equal(deficit.deltaSabine.length, 8);
  assert.equal(deficit.deltaEyring.length, 8);
  assert.equal(deficit.bassDominant, true, 'Room with booming 63–125Hz vs dry mid-band must be diagnosed as bassDominant');
  assert.ok(
    deficit.bassDeficitSabins > deficit.midDeficitSabins,
    `63–125Hz absorption deficit (${deficit.bassDeficitSabins.toFixed(1)}) must exceed mid-band deficit (${deficit.midDeficitSabins.toFixed(1)})`
  );

  const res = optimizeRoomTreatment(bassHeavyRoom, { profileId: 'studio', targetRt60: 0.30 });
  assert.ok(res.counts.basstrap >= 4, `Solver must select corner/wall Bass Traps when 63–125Hz dominates (got ${res.counts.basstrap})`);
  assert.ok(
    res.areaByKind.basstrap > (res.areaByKind.foam + res.areaByKind.velvet) * 2.0,
    `Bass Trap area (${res.areaByKind.basstrap.toFixed(1)} m^2) must dominate Foam+Velvet (${(res.areaByKind.foam + res.areaByKind.velvet).toFixed(1)} m^2)`
  );
  assert.ok(
    res.after.rt60Bass < res.before.rt60Bass * 0.55,
    `Low-frequency 63–125Hz RT60 must drop sharply (${res.before.rt60Bass.toFixed(2)}s -> ${res.after.rt60Bass.toFixed(2)}s)`
  );
});

test('M16: Optimization never breaks room geometry/enclosure across all 5 presets, stays FDTD-stable with zero NaN, and integrates cleanly with Split A/B Compare', () => {
  for (const presetId of PRESET_ORDER) {
    const room = clonePreset(presetId);
    const origStructural = room.walls.filter((w) => !w.isTreatment && !w.acousticsIgnore && !w.rayIgnore);

    const res = optimizeRoomTreatment(room, { profileId: 'speech' });

    // Every original structural wall's exact geometry (x1, y1, x2, y2) must remain preserved!
    const optStructural = res.optimizedWalls.filter((w) => !w.isTreatment && !w.acousticsIgnore && !w.rayIgnore);
    assert.equal(
      optStructural.length,
      origStructural.length,
      `Preset ${presetId}: structural wall count must never change (${origStructural.length} vs ${optStructural.length})`
    );
    for (let i = 0; i < origStructural.length; i++) {
      assert.equal(optStructural[i].x1, origStructural[i].x1, `${presetId} structural wall ${i} x1 changed`);
      assert.equal(optStructural[i].y1, origStructural[i].y1, `${presetId} structural wall ${i} y1 changed`);
      assert.equal(optStructural[i].x2, origStructural[i].x2, `${presetId} structural wall ${i} x2 changed`);
      assert.equal(optStructural[i].y2, origStructural[i].y2, `${presetId} structural wall ${i} y2 changed`);
    }

    // All placed treatment segments must have finite coordinates strictly inside world bounds & valid heightRatio
    const addedTreatments = res.optimizedWalls.filter((w) => w.isTreatment);
    for (const tw of addedTreatments) {
      assert.ok(
        Number.isFinite(tw.x1) && Number.isFinite(tw.y1) && Number.isFinite(tw.x2) && Number.isFinite(tw.y2),
        `${presetId}: non-finite treatment coordinates`
      );
      assert.ok(tw.x1 > 0.2 && tw.x1 < 23.8 && tw.x2 > 0.2 && tw.x2 < 23.8);
      assert.ok(tw.y1 > 0.2 && tw.y1 < 14.8 && tw.y2 > 0.2 && tw.y2 < 14.8);
      assert.ok(tw.heightRatio >= 0.15 && tw.heightRatio <= 1.0);
    }

    // Split A/B Compare compatibility: resolveWallsForMode(..., 'untreated') strips every auto-placed treatment cleanly!
    const untreatedSplit = resolveWallsForMode(res.optimizedWalls, 'untreated');
    assert.equal(
      untreatedSplit.filter((w) => w.isTreatment || w.isAutoTreatment).length,
      0,
      `Preset ${presetId}: Split A/B untreated resolution must strip all auto-placed treatments`
    );
  }

  // Run Single-Band & Tri-Band FDTD on optimized bare Glass Atrium (Studio profile with Traps + Panels + QRD)
  const bareAtrium = stripRoomToUntreated(clonePreset('atrium'));
  const optStudio = optimizeRoomTreatment(bareAtrium, { profileId: 'studio' });

  const single = new FDTDSolver({ nx: 180, ny: 112 });
  single.rasterizeWalls(optStudio.optimizedWalls);
  single.injectPulse(bareAtrium.source.x, bareAtrium.source.y, 2.8, 'ricker', 380);
  single.step(350);
  const stSingle = single.checkStability();
  assert.equal(stSingle.stable, true, 'Single-Band FDTD on auto-optimized room must remain strictly stable with zero NaN');
  assert.ok(Number.isFinite(stSingle.maxAbs) && stSingle.maxAbs < 100);

  const multi = new MultiBandFDTDSolver({ nx: 160, ny: 100 });
  multi.rasterizeWalls(optStudio.optimizedWalls);
  multi.injectPulse(bareAtrium.source.x, bareAtrium.source.y, 2.4, 'ricker');
  multi.step(250);
  assert.equal(multi.checkStability().stable, true, 'Tri-Band FDTD on auto-optimized room must remain strictly stable with zero NaN');
});

test('M16: Revert restores exact initial walls, materials, and baseline RT60 after optimization', () => {
  for (const room of [stripRoomToUntreated(clonePreset('atrium')), clonePreset('cathedral'), clonePreset('mastering')]) {
    const snapshot = captureRoomSnapshot(room);
    const origWallJson = JSON.stringify(room.walls);
    const origCeil = room.ceilingMaterial;
    const origFloor = room.floorMaterial;
    const origRt60 = computeRoomAcoustics(room).rt60Eyring;

    // Run multiple sequential optimizations (Speech -> Studio -> Symphony) mutating the room
    for (const pid of ['speech', 'studio', 'symphony']) {
      const res = optimizeRoomTreatment(room, { profileId: pid });
      room.walls = res.optimizedWalls;
      room.ceilingMaterial = res.ceilingMaterial;
      room.floorMaterial = res.floorMaterial;
    }

    // Revert back to captured snapshot
    restoreRoomSnapshot(room, snapshot);

    assert.equal(room.walls.length, snapshot.walls.length, `${room.id}: wall count must match initial room exactly`);
    assert.equal(JSON.stringify(room.walls), origWallJson, `${room.id}: Revert must restore exact initial walls bit-for-bit`);
    assert.equal(room.ceilingMaterial, origCeil, `${room.id}: Revert must restore exact initial ceilingMaterial`);
    assert.equal(room.floorMaterial, origFloor, `${room.id}: Revert must restore exact initial floorMaterial`);
    assert.ok(
      Math.abs(computeRoomAcoustics(room).rt60Eyring - origRt60) < 1e-12,
      `${room.id}: Reverted RT60 must match original RT60 exactly`
    );
  }
});

/* ── M17: Room IR WAV Export & Architectural JSON/SVG Blueprint Export/Import ─ */

test('M17: Stereo 24-bit PCM & 32-bit IEEE Float Room IR WAV export roundtrips cleanly through parseWavBuffer with <= -0.5 dBFS headroom and zero clipping', () => {
  const room = clonePreset('cathedral');
  // Offset source laterally so stereo KEMAR 3D binaural L/R channels carry genuine ILD/ITD separation
  room.source = { x: 17.5, y: 4.5, elevationDeg: 18 };
  room.listener = { x: 8.2, y: 7.5, angle: 0 };

  // 1. 24-bit PCM Stereo @ 48000 Hz (native KEMAR 3D synthesis)
  const wav24 = exportRoomIrWav(room, {
    format: IR_EXPORT_FORMATS.PCM24,
    sampleRate: IR_EXPORT_DEFAULT_SAMPLE_RATE,
    targetPeakDbFs: IR_EXPORT_DEFAULT_PEAK_DBFS,
    hrtfMode: 'kemar',
  });

  assert.equal(wav24.numChannels, 2);
  assert.equal(wav24.sampleRate, 48000);
  assert.equal(wav24.bitsPerSample, 24);
  assert.equal(wav24.audioFormat, WAV_FORMAT_PCM);
  assert.equal(wav24.clipped, false);
  assert.ok(isWavFileBytes(wav24.buffer), '24-bit IR WAV must have valid RIFF/WAVE header');
  assert.ok(wav24.filename.endsWith('.wav'));

  const parsed24 = parseWavBuffer(wav24.buffer);
  assert.equal(parsed24.numChannels, 2, 'Parsed 24-bit IR WAV must be stereo (2 channels)');
  assert.equal(parsed24.sampleRate, 48000, 'Parsed 24-bit IR WAV sample rate must be exactly 48000 Hz');
  assert.equal(parsed24.bitsPerSample, 24);
  assert.equal(parsed24.audioFormat, WAV_FORMAT_PCM);
  assert.equal(parsed24.channels.length, 2);
  assert.ok(parsed24.originalFrameCount >= 24000, 'Cathedral IR @ 48kHz should span >0.5s');

  let peak24L = 0;
  let peak24R = 0;
  let diffEnergy24 = 0;
  for (let i = 0; i < parsed24.originalFrameCount; i++) {
    const l = parsed24.channels[0][i];
    const r = parsed24.channels[1][i];
    assert.ok(Number.isFinite(l) && Number.isFinite(r), 'All decoded 24-bit samples must be finite');
    if (Math.abs(l) > peak24L) peak24L = Math.abs(l);
    if (Math.abs(r) > peak24R) peak24R = Math.abs(r);
    const d = l - r;
    diffEnergy24 += d * d;
  }
  const peak24 = Math.max(peak24L, peak24R);
  const peak24Db = 20 * Math.log10(peak24);
  assert.ok(peak24 > 0.5 && peak24 < 0.945, `24-bit stereo peak (${peak24.toFixed(4)}) must be non-zero and strictly < -0.5 dBFS`);
  assert.ok(peak24Db <= -0.5 && peak24Db >= -1.25, `24-bit stereo peak dBFS (${peak24Db.toFixed(2)}) must sit safely near -1.0 dBFS headroom`);
  assert.ok(diffEnergy24 > 1e-3, 'Stereo binaural L/R channels must be genuinely distinct');

  // 2. 32-bit IEEE Float Stereo @ 48000 Hz
  const wav32f = exportRoomIrWav(room, {
    format: IR_EXPORT_FORMATS.FLOAT32,
    sampleRate: 48000,
    targetPeakDbFs: -1.0,
    hrtfMode: 'kemar',
  });
  assert.equal(wav32f.bitsPerSample, 32);
  assert.equal(wav32f.audioFormat, WAV_FORMAT_IEEE_FLOAT);
  assert.equal(wav32f.clipped, false);
  assert.ok(isWavFileBytes(wav32f.buffer));

  const parsed32f = parseWavBuffer(wav32f.buffer);
  assert.equal(parsed32f.numChannels, 2);
  assert.equal(parsed32f.sampleRate, 48000);
  assert.equal(parsed32f.bitsPerSample, 32);
  assert.equal(parsed32f.audioFormat, WAV_FORMAT_IEEE_FLOAT);
  let peak32f = 0;
  for (let i = 0; i < parsed32f.originalFrameCount; i++) {
    const l = parsed32f.channels[0][i];
    const r = parsed32f.channels[1][i];
    assert.ok(Number.isFinite(l) && Number.isFinite(r), 'All decoded 32-bit float samples must be finite');
    peak32f = Math.max(peak32f, Math.abs(l), Math.abs(r));
  }
  const peak32fDb = 20 * Math.log10(peak32f);
  assert.ok(peak32fDb <= -0.5 && peak32fDb >= -1.1, `32-bit float peak (${peak32fDb.toFixed(2)} dBFS) must target -1.0 dBFS`);

  // 3. Direct irData input resampling path (44.1 kHz irData -> 48 kHz 24-bit stereo WAV)
  const ac = computeRoomAcoustics(room);
  const rays = traceAcousticRays(room, { sourceElevationDeg: 18 });
  const ir441 = generateRoomIR(room, rays, ac, { sampleRate: 44100, hrtfMode: 'kemar' });
  const wavResampled = exportRoomIrWav(ir441, { sampleRate: 48000, bitDepth: 24 });
  const parsedResampled = parseWavBuffer(wavResampled.buffer);
  assert.equal(parsedResampled.numChannels, 2);
  assert.equal(parsedResampled.sampleRate, 48000);
  assert.ok(
    Math.abs(parsedResampled.durationSec - ir441.length / 44100) < 0.01,
    'Resampled 48kHz IR WAV must preserve exact impulse duration'
  );
  const peakResDb = 20 * Math.log10(Math.max(
    computeBufferRmsPeak(parsedResampled.channels[0]).peak,
    computeBufferRmsPeak(parsedResampled.channels[1]).peak
  ));
  assert.ok(peakResDb <= -0.5 && peakResDb >= -1.2, `Resampled IR peak (${peakResDb.toFixed(2)} dBFS) must respect -1.0 dBFS headroom`);
});

test('M17: Lossless JSON blueprint export -> import roundtrip preserves walls, QRD diffusers, curved arcs, ellipse, listener, ensemble S1..S6, and active settings', () => {
  const room = clonePreset('vienna');
  room.ceilingHeight = 14.25;
  room.listener = { x: 15.65, y: 7.15, angle: 2.85 };

  // Add a physical QRD-11 Schroeder diffuser & a Concave Parabolic Curved Arc
  const qrd = generateQRDDiffuser(21.4, 4.2, 21.4, 10.8, {
    N: 11,
    designFreqHz: 750,
    material: 'oak',
    flipNormal: true,
  });
  const arc = generateCurvedArc(5.2, 2.3, 10.8, 2.3, {
    arcMode: 'concave',
    curveType: 'parabolic',
    bulge: 0.26,
    segments: 12,
    material: 'marble',
  });
  room.walls.push(...qrd.walls, ...arc.walls);

  const sources = buildEnsemblePreset('chamber', room);
  sources[2].muted = true;
  sources[3].phaseDeg = 135;
  sources[3].delayMs = 14;
  sources[4].gain = 1.25;

  const origAcoustics = computeRoomAcoustics(room);
  const settings = {
    hrtfMode: 'kemar',
    sourceElevationDeg: 24,
    engineMode: 'cpu',
    dispersionMode: 'triband',
    bandView: 'mid',
    waveType: 'sine',
    toneFreq: 142,
    wetMix: 0.64,
    showWavefield: true,
    showHeatmap: false,
    showRays: true,
    showModes: true,
    splitCompare: false,
    activeAudioMode: 'treated',
  };

  const exported = exportRoomJson({
    room,
    sources,
    ensemblePreset: 'chamber',
    selectedSourceId: 'S4',
    settings,
    acoustics: origAcoustics,
  });

  assert.equal(exported.data.schema, BLUEPRINT_SCHEMA_ID);
  assert.equal(exported.data.version, BLUEPRINT_SCHEMA_VERSION);
  assert.ok(exported.filename.endsWith('.json'));

  const imported = importRoomJson(exported.json);
  assert.equal(imported.ok, true, `Valid exported JSON must import cleanly: ${imported.error || ''}`);
  assert.equal(imported.room.name, room.name);
  assert.equal(imported.room.ceilingHeight, 14.25);
  assert.equal(imported.room.floorMaterial, room.floorMaterial);
  assert.equal(imported.room.ceilingMaterial, room.ceilingMaterial);
  assert.equal(imported.room.listener.x, 15.65);
  assert.equal(imported.room.listener.y, 7.15);
  assert.equal(imported.room.listener.angle, 2.85);
  assert.equal(imported.room.walls.length, room.walls.length, 'All walls, QRD wells/fins, and arc segments must roundtrip losslessly');

  // Verify QRD diffuser restored with genuine Float32Array bandScattering & well blocks
  const importedQrdAp = imported.room.walls.find((w) => w.primitiveType === 'qrd' && w.qrdRole === 'aperture');
  const importedQrdWell = imported.room.walls.find((w) => w.primitiveType === 'qrd' && w.qrdRole === 'well');
  assert.ok(importedQrdAp && importedQrdAp.qrd, 'QRD aperture wall and metadata must be preserved');
  assert.equal(importedQrdAp.qrd.N, 11);
  assert.equal(importedQrdAp.qrd.designFreqHz, 750);
  assert.equal(importedQrdAp.qrd.flipNormal, true);
  assert.ok(importedQrdAp.qrd.bandScattering instanceof Float32Array, 'QRD bandScattering must be restored as Float32Array');
  assert.equal(importedQrdAp.qrd.bandScattering.length, 8);
  assert.ok(importedQrdWell && importedQrdWell.qrdWellBlock, 'QRD well blocks for FDTD must be preserved');

  // Verify Curved Arc metadata & focal point preserved
  const importedArcSegs = imported.room.walls.filter((w) => w.primitiveType === 'arc');
  assert.equal(importedArcSegs.length, 12);
  assert.equal(importedArcSegs[0].arcMeta.curveType, 'parabolic');
  assert.equal(importedArcSegs[0].arcMeta.curvatureType, 'concave');
  assert.ok(
    importedArcSegs[0].arcMeta.focalPoint &&
      Math.abs(importedArcSegs[0].arcMeta.focalPoint.x - arc.focalPoint.x) < 1e-6 &&
      Math.abs(importedArcSegs[0].arcMeta.focalPoint.y - arc.focalPoint.y) < 1e-6,
    'Curved arc focal point must roundtrip accurately'
  );

  // Verify all 6 ensemble sources S1..S6 preserved
  assert.equal(imported.sources.length, 6);
  assert.equal(imported.ensemblePreset, 'chamber');
  assert.equal(imported.selectedSourceId, 'S4');
  for (let i = 0; i < 6; i++) {
    assert.equal(imported.sources[i].id, sources[i].id);
    assert.ok(Math.abs(imported.sources[i].x - sources[i].x) < 1e-6);
    assert.ok(Math.abs(imported.sources[i].y - sources[i].y) < 1e-6);
    assert.equal(imported.sources[i].elevationDeg, sources[i].elevationDeg);
    assert.equal(imported.sources[i].stemId, sources[i].stemId);
    assert.equal(imported.sources[i].muted, sources[i].muted);
    assert.equal(imported.sources[i].phaseDeg, sources[i].phaseDeg);
    assert.equal(imported.sources[i].delayMs, sources[i].delayMs);
    assert.ok(Math.abs(imported.sources[i].gain - sources[i].gain) < 1e-6);
  }

  // Verify active HRTF/FDTD settings preserved
  assert.equal(imported.settings.hrtfMode, 'kemar');
  assert.equal(imported.settings.dispersionMode, 'triband');
  assert.equal(imported.settings.bandView, 'mid');
  assert.equal(imported.settings.waveType, 'sine');
  assert.equal(imported.settings.toneFreq, 142);
  assert.ok(Math.abs(imported.settings.wetMix - 0.64) < 1e-6);
  assert.equal(imported.settings.showModes, true);

  // Verify identical acoustic physics RT60 & stable FDTD after import
  const restoredAcoustics = computeRoomAcoustics(imported.room);
  assert.ok(
    Math.abs(restoredAcoustics.rt60Eyring - origAcoustics.rt60Eyring) < 1e-10,
    `Restored RT60 (${restoredAcoustics.rt60Eyring}) must match original (${origAcoustics.rt60Eyring})`
  );
  const solver = new FDTDSolver({ nx: 144, ny: 90 });
  solver.rasterizeWalls(imported.room.walls);
  solver.injectPulse(imported.sources[0].x, imported.sources[0].y, 2.5, 'ricker', 360);
  solver.step(120);
  assert.equal(solver.checkStability().stable, true, 'Imported room with QRD & Arc must run cleanly in FDTD');

  // Verify Whispering Gallery ellipse metadata also roundtrips losslessly
  const whisper = clonePreset('whispering');
  const wImp = importRoomJson(exportRoomJson(whisper).json);
  assert.equal(wImp.ok, true);
  assert.ok(wImp.room.ellipse, 'Whispering Gallery ellipse metadata must survive JSON roundtrip');
  assert.ok(Math.abs(wImp.room.ellipse.focalDist - whisper.ellipse.focalDist) < 1e-9);
});

test('M17: Architectural SVG blueprint export produces valid well-formed <svg> with meter scale, ISO 354 legend, title block metrics, and all walls', () => {
  const room = clonePreset('mastering');
  const qrd = generateQRDDiffuser(19.0, 4.8, 19.0, 10.2, {
    N: 7,
    designFreqHz: 650,
    material: 'oak',
  });
  const arc = generateCurvedArc(8.0, 2.5, 13.0, 2.5, {
    arcMode: 'concave',
    curveType: 'circular',
    bulge: 0.25,
    segments: 8,
    material: 'marble',
  });
  room.walls.push(...qrd.walls, ...arc.walls);

  const sources = buildEnsemblePreset('quartet', room);
  const acoustics = computeRoomAcoustics(room);
  const rayResult = traceAcousticRays(room);
  const irData = generateRoomIR(room, rayResult, acoustics, { sampleRate: 44100, hrtfMode: 'kemar' });
  const modal = analyzeRoomEigenmodes(room, acoustics);

  for (const theme of ['blueprint', 'light']) {
    const out = exportRoomSvg(
      { room, sources, rayResult, acoustics, irData, modalAnalysis: modal, hrtfMode: 'kemar' },
      { theme, includeRays: true }
    );

    const svg = out.svg;
    assert.ok(svg.startsWith('<svg '), `SVG (${theme}) must start with <svg opening tag`);
    assert.ok(svg.trim().endsWith('</svg>'), `SVG (${theme}) must end with </svg> closing tag`);
    assert.ok(svg.includes('viewBox="0 0 1200 820"'), 'SVG must include calibrated viewBox');
    assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'), 'Standalone SVG must carry standard SVG XML namespace');
    assert.ok(svg.includes('5m SCALE') && svg.includes('36 px/m'), 'SVG must include calibrated meter scale bar');
    assert.ok(svg.includes('ISO 354 MATERIAL LEGEND'), 'SVG must include ISO 354 material legend');
    assert.ok(svg.includes('RT60 EYRING') && svg.includes('CLARITY C80') && svg.includes('EARLY DECAY EDT') && svg.includes('SPEECH STI') && svg.includes('VOLUME') && svg.includes('SCHROEDER fs'), 'SVG title block must include all ISO 3382 metrics & Schroeder fs');
    assert.ok(svg.includes(`${acoustics.rt60Eyring.toFixed(2)} s`), 'SVG title block must show exact RT60 value');
    assert.ok(svg.includes(`${modal.schroederFreq.toFixed(1)} Hz`), 'SVG title block must show exact Schroeder frequency');
    assert.ok(svg.includes('QRD-7 (650Hz)'), 'SVG must annotate QRD diffuser order and design frequency');
    assert.ok(svg.includes('FOCUS'), 'SVG must render concave arc focal crosshair');
    assert.ok(svg.includes('id="early-reflection-rays"') && svg.includes('<path d="M'), 'SVG must include early-reflection ray paths');
    assert.ok(svg.includes('id="listener-marker"') && svg.includes('LISTENER'), 'SVG must include listener orientation marker');

    // Every ensemble source S1..S4 must be rendered
    for (const s of sources) {
      assert.ok(svg.includes(`data-source-id="${s.id}"`), `SVG missing source marker ${s.id}`);
    }

    // Every wall in room.walls must be present in the SVG floorplan
    for (const w of room.walls) {
      assert.ok(svg.includes(`data-wall-id="${w.id}"`), `SVG missing wall segment ${w.id}`);
    }

    // Verify balanced <g> / </g> tags and zero raw unescaped NaN/undefined artifacts
    const openG = (svg.match(/<g[\s>]/g) || []).length;
    const closeG = (svg.match(/<\/g>/g) || []).length;
    assert.equal(openG, closeG, 'SVG <g> group tags must be strictly balanced');
    assert.ok(!svg.includes('NaN') && !svg.includes('undefined'), 'SVG must contain zero NaN or undefined strings');
  }
});

test('M17: Malformed, corrupt, and schema-invalid JSON blueprints are gracefully rejected without throwing', () => {
  const validRoom = clonePreset('atrium');
  const validData = exportRoomJson(validRoom).data;

  const badCases = [
    ['empty string', ''],
    ['whitespace only', '   \n\t  '],
    ['invalid JSON syntax', '{"schema": "sonic-glass-blueprint", "room": {broken'],
    ['array root', '[]'],
    ['primitive root', '42'],
    ['null input', null],
    ['wrong schema', { ...validData, schema: 'other-app-v1' }],
    ['unsupported version', { ...validData, version: 99 }],
    ['missing room', { schema: BLUEPRINT_SCHEMA_ID, version: 1 }],
    ['empty walls', { ...validData, room: { ...validData.room, walls: [] } }],
    [
      'non-finite wall coords',
      {
        ...validData,
        room: {
          ...validData.room,
          walls: [{ id: 'bad1', x1: 'abc', y1: 2, x2: 10, y2: 2, material: 'concrete' }],
        },
      },
    ],
    [
      'out-of-bounds wall coords',
      {
        ...validData,
        room: {
          ...validData.room,
          walls: [{ id: 'bad2', x1: 999, y1: 2, x2: 10, y2: 2, material: 'concrete' }],
        },
      },
    ],
    [
      'unknown wall material',
      {
        ...validData,
        room: {
          ...validData.room,
          walls: [{ id: 'bad3', x1: 2, y1: 2, x2: 10, y2: 2, material: 'unobtainium' }],
        },
      },
    ],
    [
      'invalid ceilingHeight',
      {
        ...validData,
        room: { ...validData.room, ceilingHeight: -4 },
      },
    ],
    [
      'missing listener',
      {
        ...validData,
        room: { ...validData.room, listener: null },
      },
    ],
    [
      'too many ensemble sources',
      {
        ...validData,
        ensemble: {
          preset: 'custom',
          sources: Array.from({ length: 8 }, (_, i) => ({ id: `S${i + 1}`, x: 5, y: 5, stemId: 'cello' })),
        },
      },
    ],
  ];

  for (const [label, payload] of badCases) {
    let res;
    assert.doesNotThrow(() => {
      res = importRoomJson(payload);
    }, `importRoomJson must never throw on ${label}`);
    assert.equal(res.ok, false, `Case "${label}" must be rejected with ok: false`);
    assert.ok(typeof res.error === 'string' && res.error.length > 0, `Case "${label}" must include an error message`);
    assert.ok(Array.isArray(res.errors) && res.errors.length >= 1, `Case "${label}" must return non-empty errors array`);
  }
});

test('M18: 3D camera projection, orthonormal basis, perspective depth ordering, and singularity-free near-plane clipping', () => {
  const room = clonePreset('cathedral');
  const vp = { width: 1200, height: 760, centerX: 600, centerY: 380 };
  const cam = createCamera3D(room, VIEW_MODES.ISO_3D);

  // Verify orthonormal basis across full 360° orbit and elevation extremes
  for (const dAz of [0, 0.9, 1.8, -2.4, 3.14]) {
    for (const dEl of [-2.0, 0, 0.4, 2.0]) {
      orbitCamera3D(cam, dAz, dEl);
      assert.ok(cam.elevation >= 0.12 - 1e-9 && cam.elevation <= 1.44 + 1e-9, 'Orbit elevation must stay clamped in [0.12, 1.44]');
      const basis = computeCameraBasis(cam);
      const lenF = Math.hypot(basis.forward.x, basis.forward.y, basis.forward.z);
      const lenR = Math.hypot(basis.right.x, basis.right.y, basis.right.z);
      const lenU = Math.hypot(basis.up.x, basis.up.y, basis.up.z);
      assert.ok(Math.abs(lenF - 1) < 1e-5, 'Forward vector must be unit length');
      assert.ok(Math.abs(lenR - 1) < 1e-5, 'Right vector must be unit length');
      assert.ok(Math.abs(lenU - 1) < 1e-5, 'Up vector must be unit length');
      const dotFR = basis.forward.x * basis.right.x + basis.forward.y * basis.right.y + basis.forward.z * basis.right.z;
      const dotFU = basis.forward.x * basis.up.x + basis.forward.y * basis.up.y + basis.forward.z * basis.up.z;
      const dotRU = basis.right.x * basis.up.x + basis.right.y * basis.up.y + basis.right.z * basis.up.z;
      assert.ok(Math.abs(dotFR) < 1e-5 && Math.abs(dotFU) < 1e-5 && Math.abs(dotRU) < 1e-5, 'Camera basis must be orthonormal');
    }
  }

  // Perspective depth ordering & scale invariance: nearer point has smaller depth and larger perspective scale
  const cam2 = createCamera3D(room, VIEW_MODES.ISO_3D);
  const basis2 = computeCameraBasis(cam2);
  const nearPt = {
    x: cam2.eye.x + basis2.forward.x * 5,
    y: cam2.eye.y + basis2.forward.y * 5,
    z: cam2.eye.z + basis2.forward.z * 5,
  };
  const farPt = {
    x: cam2.eye.x + basis2.forward.x * 20,
    y: cam2.eye.y + basis2.forward.y * 20,
    z: cam2.eye.z + basis2.forward.z * 20,
  };
  const pNear = projectPoint3D(cam2, nearPt, vp, basis2);
  const pFar = projectPoint3D(cam2, farPt, vp, basis2);
  assert.equal(pNear.visible, true);
  assert.equal(pFar.visible, true);
  assert.ok(pNear.depth < pFar.depth, `Near point depth (${pNear.depth}) must be < far depth (${pFar.depth})`);
  assert.ok(pNear.scale > pFar.scale * 3.5, 'Near point at 5m must have ~4x perspective scale vs 20m');

  // Singularity stress test: point at eye, inside near plane (0.5*near), and behind camera never emit NaN/Infinity
  const singularities = [
    cam2.eye,
    { x: cam2.eye.x + basis2.forward.x * (VIEW3D_NEAR_PLANE * 0.5), y: cam2.eye.y + basis2.forward.y * (VIEW3D_NEAR_PLANE * 0.5), z: cam2.eye.z + basis2.forward.z * (VIEW3D_NEAR_PLANE * 0.5) },
    { x: cam2.eye.x - basis2.forward.x * 4, y: cam2.eye.y - basis2.forward.y * 4, z: cam2.eye.z - basis2.forward.z * 4 },
  ];
  for (const sp of singularities) {
    const res = projectPoint3D(cam2, sp, vp, basis2);
    assert.ok(Number.isFinite(res.x) && Number.isFinite(res.y) && Number.isFinite(res.depth) && Number.isFinite(res.scale), 'Projected point must always be finite');
    assert.equal(res.behind, true, 'At-eye, inside-near-plane, and behind-camera points must be flagged behind=true');
  }

  // Segment & polygon near-plane clipping
  const behindPt = {
    x: cam2.eye.x - basis2.forward.x * 3,
    y: cam2.eye.y - basis2.forward.y * 3,
    z: cam2.eye.z - basis2.forward.z * 3,
  };
  const clippedSeg = clipSegment3DToNearPlane(cam2, behindPt, farPt, vp, basis2);
  assert.ok(clippedSeg !== null, 'Segment crossing near plane must clip cleanly rather than vanish');
  assert.ok(Number.isFinite(clippedSeg.a.x) && Number.isFinite(clippedSeg.b.x), 'Clipped segment endpoints must be finite');
  assert.equal(clipSegment3DToNearPlane(cam2, behindPt, cam2.eye, vp, basis2), null, 'Fully behind-camera segment must be culled');

  const crossingPoly = [
    { x: behindPt.x - basis2.right.x * 2, y: behindPt.y - basis2.right.y * 2, z: behindPt.z },
    { x: behindPt.x + basis2.right.x * 2, y: behindPt.y + basis2.right.y * 2, z: behindPt.z },
    { x: farPt.x + basis2.right.x * 2, y: farPt.y + basis2.right.y * 2, z: farPt.z },
    { x: farPt.x - basis2.right.x * 2, y: farPt.y - basis2.right.y * 2, z: farPt.z },
  ];
  const clippedPoly = clipPolygon3DToNearPlane(cam2, crossingPoly, vp, basis2);
  assert.ok(clippedPoly.length >= 3, 'Polygon crossing near plane must produce >= 3 finite clipped screen vertices');
  for (const v of clippedPoly) {
    assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && v.camZ >= VIEW3D_NEAR_PLANE - 1e-6);
  }

  // Zoom bounds
  zoomCamera3D(cam2, 0.01);
  assert.ok(cam2.distance >= 8.0 - 1e-6, 'Zoom-in must clamp at min distance 8m');
  zoomCamera3D(cam2, 100);
  assert.ok(cam2.distance <= 56.0 + 1e-6, 'Zoom-out must clamp at max distance 56m');
});

test('M18: 3D acoustic ray-path elevation coordinates stay strictly in [0, H] with exact floor z=0 and ceiling z=H specular bounces', () => {
  for (const presetId of PRESET_ORDER) {
    const room = clonePreset(presetId);
    const H = room.ceilingHeight;
    for (const elDeg of [-25, 0, 35]) {
      const rayRes = traceAcousticRays(room, { sourceElevationDeg: elDeg });
      const built = build3DAcousticPaths(room, rayRes, { sourceElevationDeg: elDeg });

      assert.ok(built.paths3D.length >= 5, `${presetId} must build >= 5 3D acoustic paths`);
      assert.ok(built.sourceHeight >= 0.25 && built.sourceHeight <= H - 0.25, `${presetId} sourceHeight out of bounds`);

      let foundDirect = false;
      let foundFloorZero = false;
      let foundCeilingH = false;

      for (const p of built.paths3D) {
        assert.ok(p.points3D.length >= 2, 'Each 3D path needs >= 2 vertices');
        for (const pt of p.points3D) {
          assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z), 'All 3D ray vertices must be finite');
          assert.ok(pt.z >= -1e-9 && pt.z <= H + 1e-9, `${presetId} ray vertex z=${pt.z} exceeds [0, ${H}]`);
        }

        if (p.surfaceType === 'direct') {
          foundDirect = true;
          assert.equal(p.arrivalClass, 'direct');
        }
        if (p.surfaceType === 'floor') {
          const mid = p.points3D[1];
          assert.ok(Math.abs(mid.z) < 1e-9, `${presetId} floor bounce must touch z=0, got ${mid.z}`);
          // Specular vertical angle equality: tan(theta_in) == tan(theta_out)
          const dIn = Math.hypot(mid.x - p.points3D[0].x, mid.y - p.points3D[0].y);
          const dOut = Math.hypot(p.points3D[2].x - mid.x, p.points3D[2].y - mid.y);
          if (dIn > 0.1 && dOut > 0.1) {
            const slopeIn = p.points3D[0].z / dIn;
            const slopeOut = p.points3D[2].z / dOut;
            assert.ok(Math.abs(slopeIn - slopeOut) < 1e-4, `${presetId} floor specular slope mismatch: ${slopeIn} vs ${slopeOut}`);
          }
          foundFloorZero = true;
        }
        if (p.surfaceType === 'ceiling') {
          const mid = p.points3D[1];
          assert.ok(Math.abs(mid.z - H) < 1e-9, `${presetId} ceiling bounce must touch z=H (${H}), got ${mid.z}`);
          const dIn = Math.hypot(mid.x - p.points3D[0].x, mid.y - p.points3D[0].y);
          const dOut = Math.hypot(p.points3D[2].x - mid.x, p.points3D[2].y - mid.y);
          if (dIn > 0.1 && dOut > 0.1) {
            const slopeIn = (H - p.points3D[0].z) / dIn;
            const slopeOut = (H - p.points3D[2].z) / dOut;
            assert.ok(Math.abs(slopeIn - slopeOut) < 1e-4, `${presetId} ceiling specular slope mismatch: ${slopeIn} vs ${slopeOut}`);
          }
          foundCeilingH = true;
        }

        // Photon polyline sampling mid-flight stays strictly bounded in [0, H]
        const midSample = samplePolyline3DAtDistance(p.points3D, p.distance3D * 0.5);
        assert.ok(midSample !== null, 'Mid-flight photon sample must exist');
        assert.ok(midSample.z >= -1e-6 && midSample.z <= H + 1e-6, 'Sampled photon z must lie within [0, H]');
      }

      assert.equal(foundDirect, true, `${presetId} must include a 3D direct ray`);
      assert.equal(foundFloorZero, true, `${presetId} must include an exact z=0 floor specular bounce`);
      assert.equal(foundCeilingH, true, `${presetId} must include an exact z=H ceiling canopy bounce`);
    }
  }

  // Verify arrival-time color taxonomy: direct -> early (<80ms) -> late (>=80ms)
  assert.equal(classifyRayArrival({ order: 0, surfaceType: 'direct', delayMs: 12 }, 12).arrivalClass, 'direct');
  assert.equal(classifyRayArrival({ order: 1, surfaceType: 'wall', delayMs: 42 }, 12).arrivalClass, 'early');
  assert.equal(classifyRayArrival({ order: 3, surfaceType: 'wall', delayMs: 12 + VIEW3D_EARLY_THRESHOLD_MS + 15 }, 12).arrivalClass, 'late');
});

test('M18: POV Walkthrough camera tracks Listener (x, y, earHeight, yaw) and preserves exact binaural left/right handedness', () => {
  const room = clonePreset('vienna');
  const vp = { width: 1200, height: 720, centerX: 600, centerY: 360 };
  const cam = createCamera3D(room, VIEW_MODES.POV_WALK);

  const poses = [
    { x: 10.0, y: 7.5, angle: 0 },
    { x: 12.4, y: 6.2, angle: Math.PI * 0.5 },
    { x: 15.2, y: 7.5, angle: Math.PI },
    { x: 8.5, y: 9.0, angle: -Math.PI * 0.5 },
    { x: 11.0, y: 8.0, angle: 0.72 },
  ];

  for (const pose of poses) {
    room.listener.x = pose.x;
    room.listener.y = pose.y;
    room.listener.angle = pose.angle;
    updatePovCameraFromListener(cam, room, { pitch: 0 });

    const expectedEarZ = Math.min(room.ceilingHeight - 0.35, VIEW3D_EAR_HEIGHT);
    assert.ok(Math.abs(cam.eye.x - pose.x) < 1e-6, 'POV eye.x must track listener.x');
    assert.ok(Math.abs(cam.eye.y - pose.y) < 1e-6, 'POV eye.y must track listener.y');
    assert.ok(Math.abs(cam.eye.z - expectedEarZ) < 1e-6, 'POV eye.z must track listener ear height');
    assert.ok(Math.abs(cam.yaw - pose.angle) < 1e-6, 'POV yaw must track listener.angle');

    const basis = computeCameraBasis(cam);
    // Point directly in front of Listener's gaze projects straight onto viewport center!
    const aheadPt = {
      x: pose.x + Math.cos(pose.angle) * 5.0,
      y: pose.y + Math.sin(pose.angle) * 5.0,
      z: expectedEarZ,
    };
    const pAhead = projectPoint3D(cam, aheadPt, vp, basis);
    assert.equal(pAhead.visible, true);
    assert.ok(Math.abs(pAhead.x - vp.centerX) < 1e-3, `Ahead point should center horizontally, got ${pAhead.x} vs ${vp.centerX}`);
    assert.ok(Math.abs(pAhead.y - vp.centerY) < 1e-3, `Ahead point should center vertically, got ${pAhead.y} vs ${vp.centerY}`);

    // Binaural right-ear point (angle + pi/2 in 2D plan) must project to RIGHT of viewport center!
    const rightPt = {
      x: aheadPt.x + Math.cos(pose.angle + Math.PI * 0.5) * 2.0,
      y: aheadPt.y + Math.sin(pose.angle + Math.PI * 0.5) * 2.0,
      z: expectedEarZ,
    };
    const leftPt = {
      x: aheadPt.x + Math.cos(pose.angle - Math.PI * 0.5) * 2.0,
      y: aheadPt.y + Math.sin(pose.angle - Math.PI * 0.5) * 2.0,
      z: expectedEarZ,
    };
    const pRight = projectPoint3D(cam, rightPt, vp, basis);
    const pLeft = projectPoint3D(cam, leftPt, vp, basis);
    assert.ok(pRight.x > vp.centerX + 20, `Right-ear sound must project right of center (${pRight.x} > ${vp.centerX})`);
    assert.ok(pLeft.x < vp.centerX - 20, `Left-ear sound must project left of center (${pLeft.x} < ${vp.centerX})`);

    // Point above ear height must project ABOVE center (smaller screen y)
    const upPt = { x: aheadPt.x, y: aheadPt.y, z: expectedEarZ + 2.0 };
    const pUp = projectPoint3D(cam, upPt, vp, basis);
    assert.ok(pUp.y < vp.centerY - 20, `Elevated point must project above center (${pUp.y} < ${vp.centerY})`);
  }
});

test('M18: All 5 architectural presets plus QRD-7 diffusers and Curved Arcs build valid 3D extruded wall, pillar, and canopy geometry', () => {
  for (const presetId of PRESET_ORDER) {
    const room = clonePreset(presetId);
    const H = room.ceilingHeight;
    const geom = buildRoom3DGeometry(room);

    assert.equal(geom.ceilingHeight, H);
    assert.ok(geom.floorPolygon.length >= 4, `${presetId} must have >= 4 floor polygon vertices`);
    assert.equal(geom.ceilingPolygon.length, geom.floorPolygon.length, `${presetId} ceiling must match floor footprint`);
    assert.ok(geom.walls.length >= 4, `${presetId} must extrude >= 4 3D walls`);
    assert.ok(geom.ceilingRibs.length >= 2, `${presetId} must build translucent ceiling canopy ribs`);

    for (const p of geom.floorPolygon) {
      assert.equal(p.z, 0, `${presetId} floor vertex z must be 0`);
    }
    for (const p of geom.ceilingPolygon) {
      assert.equal(p.z, H, `${presetId} ceiling vertex z must be H`);
    }
    for (const w of geom.walls) {
      assert.equal(w.quad.length, 4);
      assert.ok(w.z0 >= 0 && w.z1 <= H + 1e-6 && w.z1 > w.z0, `${presetId} wall z-bounds invalid: [${w.z0}, ${w.z1}]`);
      for (const v of w.quad) {
        assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
      }
    }

    if (presetId === 'cathedral') {
      assert.equal(geom.ceilingStyle, 'vaulted');
      assert.equal(geom.pillars.length, 6, 'Cathedral must detect all 6 Gothic marble nave piers as 3D pillars');
    } else if (presetId === 'whispering') {
      assert.equal(geom.ceilingStyle, 'dome');
      assert.ok(geom.floorPolygon.length >= 32, 'Whispering Gallery must have smooth elliptical 3D floor');
    } else if (presetId === 'atrium') {
      assert.equal(geom.pillars.length, 2, 'Glass Atrium must detect both exposed concrete structural cores');
    }
  }

  // Verify stepped QRD-7 diffuser blocks and Curved Arc shells extrude cleanly in 3D
  const studio = clonePreset('mastering');
  const qrd = generateQRDDiffuser(18.5, 4.5, 18.5, 10.5, { N: 7, designFreqHz: 600, material: 'oak' });
  const arc = generateCurvedArc(6.0, 3.0, 12.0, 3.0, { arcMode: 'concave', curveType: 'parabolic', material: 'marble' });
  studio.walls.push(...qrd.walls, ...arc.walls);

  const geom = buildRoom3DGeometry(studio);
  assert.equal(geom.qrdBlocks.length, 7, 'QRD-7 diffuser must extrude 7 stepped 3D well blocks');
  assert.ok(geom.curvedArcs.length >= 8, 'Curved arc must extrude curved 3D shell facets');
  for (const blk of geom.qrdBlocks) {
    assert.ok(blk.faces.length >= 2 && blk.z0 >= 0 && blk.z1 <= studio.ceilingHeight + 1e-6);
  }
});

test('M18: Headless AcousticView3D renders both 3D Iso and POV Walk cleanly with zero exceptions or NaN coordinates', () => {
  const room = clonePreset('cathedral');
  const rayResult = traceAcousticRays(room, { sourceElevationDeg: 18 });
  const sources = buildEnsemblePreset('quartet', room);
  const view3d = new AcousticView3D();
  const vp = { width: 1200, height: 750, centerX: 600, centerY: 375, safeLeft: 220, safeRight: 880, safeTop: 32, safeBottom: 704 };

  // Minimal Canvas2D recorder verifying finite draw coordinates
  let drawOps = 0;
  const checkFinite = (...vals) => {
    for (const v of vals) {
      assert.ok(Number.isFinite(v), `Canvas2D draw call received non-finite coordinate: ${v}`);
    }
    drawOps++;
  };
  const mockCtx = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    clip() {},
    fill() { drawOps++; },
    stroke() { drawOps++; },
    setLineDash() {},
    transform(a, b, c, d, e, f) { checkFinite(a, b, c, d, e, f); },
    drawImage() { drawOps++; },
    fillRect(x, y, w, h) { checkFinite(x, y, w, h); },
    moveTo(x, y) { checkFinite(x, y); },
    lineTo(x, y) { checkFinite(x, y); },
    arc(x, y, r) { checkFinite(x, y, r); },
    ellipse(x, y, rx, ry) { checkFinite(x, y, rx, ry); },
    roundRect(x, y, w, h) { checkFinite(x, y, w, h); },
    fillText(_txt, x, y) { checkFinite(x, y); },
    measureText(txt) { return { width: String(txt).length * 6 }; },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      checkFinite(x0, y0, r0, x1, y1, r1);
      return { addColorStop() {} };
    },
    createLinearGradient(x0, y0, x1, y1) {
      checkFinite(x0, y0, x1, y1);
      return { addColorStop() {} };
    },
  };

  const mockField = { width: 240, height: 150 };
  for (const mode of [VIEW_MODES.ISO_3D, VIEW_MODES.POV_WALK]) {
    const cam = createCamera3D(room, mode);
    drawOps = 0;
    assert.doesNotThrow(() => {
      view3d.render(
        mockCtx,
        {
          room,
          sources,
          selectedSourceId: sources[0].id,
          rayResult,
          showWavefield: true,
          showHeatmap: true,
          showRays: true,
          showCeiling3D: true,
          showPhotons3D: true,
          viewMode: mode,
          camera3D: cam,
          animTime: 0.75,
          sourceElevationDeg: 18,
          geometryVersion: 1,
        },
        vp,
        mockField
      );
    });
    assert.ok(drawOps > 80, `${mode} should emit rich 3D geometry, wavefield floor, and ray draw operations (got ${drawOps})`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   Milestone M19: Spatial Audience Coverage Heatmap (RT60 / C80 / STI Grid Scan)
   ═══════════════════════════════════════════════════════════════════════════ */

test('M19: Grid scanner strictly excludes all solid wall/pillar/exterior cells and evaluates finite C80/STI/SPL/EDT across interior seats', () => {
  // Check Cathedral marble pillars & Glass Atrium concrete cores explicitly
  const cathedral = clonePreset('cathedral');
  const cathedralPillarCenters = [
    [6.2, 4.7],
    [10.2, 4.7],
    [14.2, 4.7],
    [6.2, 10.3],
    [10.2, 10.3],
    [14.2, 10.3],
  ];
  for (const [px, py] of cathedralPillarCenters) {
    assert.equal(
      isSeatInRoomAir(cathedral, px, py),
      false,
      `Cathedral marble pillar center (${px}, ${py}) must be excluded from audience seats`
    );
  }

  const atrium = clonePreset('atrium');
  for (const [px, py] of [
    [8.2, 5.2],
    [15.8, 9.8],
  ]) {
    assert.equal(
      isSeatInRoomAir(atrium, px, py),
      false,
      `Glass Atrium structural concrete core (${px}, ${py}) must be excluded`
    );
  }

  // Test across all 5 architectural presets with FDTD solidMask cross-check
  for (const presetId of PRESET_ORDER) {
    const room = clonePreset(presetId);
    const acoustics = computeRoomAcoustics(room);
    const fdtd = new FDTDSolver({ nx: 180, ny: 112 });
    fdtd.rasterizeWalls(room.walls);

    const scan = computeAudienceCoverageScan(room, acoustics, {
      cols: DEFAULT_COVERAGE_COLS,
      rows: DEFAULT_COVERAGE_ROWS,
      solidMask: fdtd.solidMask,
      solidNx: fdtd.nx,
      solidNy: fdtd.ny,
    });

    assert.equal(scan.cols, DEFAULT_COVERAGE_COLS);
    assert.equal(scan.rows, DEFAULT_COVERAGE_ROWS);
    assert.ok(scan.validSeatCount > 150, `${presetId}: should evaluate a dense interior audience grid (got ${scan.validSeatCount})`);
    assert.ok(scan.excludedCount > 0, `${presetId}: should exclude solid wall/pillar/exterior cells`);

    for (let gy = 0; gy < scan.rows; gy++) {
      const wy = scan.box.minY + (gy + 0.5) * scan.cellH;
      for (let gx = 0; gx < scan.cols; gx++) {
        const wx = scan.box.minX + (gx + 0.5) * scan.cellW;
        const idx = gy * scan.cols + gx;

        // Verify FDTD solid cells are NEVER marked valid
        const fgx = Math.max(0, Math.min(fdtd.nx - 1, Math.floor((wx / 24.0) * fdtd.nx)));
        const fgy = Math.max(0, Math.min(fdtd.ny - 1, Math.floor((wy / 15.0) * fdtd.ny)));
        if (fdtd.solidMask[fgy * fdtd.nx + fgx]) {
          assert.equal(
            scan.seatMask[idx],
            0,
            `${presetId}: solid FDTD wall/pillar cell at (${wx.toFixed(2)}, ${wy.toFixed(2)}) must be excluded`
          );
        }

        if (scan.seatMask[idx]) {
          assert.ok(Number.isFinite(scan.c80[idx]), `${presetId}: C80[${idx}] must be finite`);
          assert.ok(Number.isFinite(scan.sti[idx]) && scan.sti[idx] >= 0.05 && scan.sti[idx] <= 0.99, `${presetId}: STI[${idx}] out of [0.05, 0.99]`);
          assert.ok(Number.isFinite(scan.spl[idx]), `${presetId}: SPL[${idx}] must be finite`);
          assert.ok(Number.isFinite(scan.deltaSpl[idx]), `${presetId}: deltaSpl[${idx}] must be finite`);
          assert.ok(Number.isFinite(scan.edt[idx]) && scan.edt[idx] > 0.04, `${presetId}: EDT[${idx}] must be positive & finite`);
        } else {
          assert.ok(Number.isNaN(scan.c80[idx]), `${presetId}: excluded cell C80 must be NaN`);
          assert.ok(Number.isNaN(scan.sti[idx]), `${presetId}: excluded cell STI must be NaN`);
        }
      }
    }

    assert.ok(scan.summary.pctWithin3dB >= 0 && scan.summary.pctWithin3dB <= 100);
    assert.ok(scan.summary.pctGoodSti >= 0 && scan.summary.pctGoodSti <= 100);
    assert.ok(scan.summary.pctGoodC80 >= 0 && scan.summary.pctGoodC80 <= 100);
    assert.ok(['A+', 'A', 'B', 'C', 'D'].includes(scan.summary.grade));
  }
});

test('M19: Seats closer to the active source exhibit higher direct SPL, higher Clarity C80, and higher Speech STI than far reverberant corners', () => {
  // Check both Vienna Shoebox Concert Hall and Gothic Cathedral Nave
  for (const presetId of ['vienna', 'cathedral']) {
    const room = clonePreset(presetId);
    const acoustics = computeRoomAcoustics(room);
    const scan = computeAudienceCoverageScan(room, acoustics);

    const nearSeats = [];
    const farSeats = [];

    for (let gy = 0; gy < scan.rows; gy++) {
      const wy = scan.box.minY + (gy + 0.5) * scan.cellH;
      for (let gx = 0; gx < scan.cols; gx++) {
        const wx = scan.box.minX + (gx + 0.5) * scan.cellW;
        const idx = gy * scan.cols + gx;
        if (!scan.seatMask[idx]) continue;

        const d = Math.hypot(wx - room.source.x, wy - room.source.y);
        const rec = {
          d,
          spl: scan.spl[idx],
          drr: scan.drr[idx],
          c80: scan.c80[idx],
          sti: scan.sti[idx],
          edt: scan.edt[idx],
        };
        if (d >= 1.2 && d <= 3.5 && scan.directLosMask[idx]) {
          nearSeats.push(rec);
        } else if (d >= 13.0) {
          farSeats.push(rec);
        }
      }
    }

    assert.ok(nearSeats.length >= 6, `${presetId}: expected >= 6 near-field seats`);
    assert.ok(farSeats.length >= 6, `${presetId}: expected >= 6 far-corner seats`);

    const avg = (arr, key) => arr.reduce((s, x) => s + x[key], 0) / arr.length;
    const nearSpl = avg(nearSeats, 'spl');
    const farSpl = avg(farSeats, 'spl');
    const nearDrr = avg(nearSeats, 'drr');
    const farDrr = avg(farSeats, 'drr');
    const nearC80 = avg(nearSeats, 'c80');
    const farC80 = avg(farSeats, 'c80');
    const nearSti = avg(nearSeats, 'sti');
    const farSti = avg(farSeats, 'sti');

    assert.ok(
      nearSpl > farSpl + 1.5,
      `${presetId}: near seats SPL (${nearSpl.toFixed(2)} dB) must exceed far corners (${farSpl.toFixed(2)} dB)`
    );
    assert.ok(
      nearDrr > farDrr + 6.0,
      `${presetId}: near seats DRR (${nearDrr.toFixed(2)} dB) must strongly exceed far corners (${farDrr.toFixed(2)} dB)`
    );
    assert.ok(
      nearC80 > farC80 + 2.0,
      `${presetId}: near seats C80 (${nearC80.toFixed(2)} dB) must exceed far reverberant corners (${farC80.toFixed(2)} dB)`
    );
    assert.ok(
      nearSti > farSti + 0.08,
      `${presetId}: near seats STI (${nearSti.toFixed(3)}) must exceed far reverberant corners (${farSti.toFixed(3)})`
    );
  }
});

test('M19: Acoustically treated Mastering Studio achieves dramatically higher mean STI and % good speech seats than bare Glass Atrium', () => {
  const studio = clonePreset('mastering');
  const studioAc = computeRoomAcoustics(studio);
  const studioScan = computeAudienceCoverageScan(studio, studioAc);

  const atrium = clonePreset('atrium');
  const bareAtrium = {
    ...atrium,
    walls: resolveWallsForMode(atrium.walls, 'untreated'),
    floorMaterial: atrium.untreatedFloorMaterial || 'marble',
    ceilingMaterial: atrium.untreatedCeilingMaterial || 'glass',
  };
  const bareAtriumAc = computeRoomAcoustics(bareAtrium);
  const bareAtriumScan = computeAudienceCoverageScan(bareAtrium, bareAtriumAc);

  const treatedAtriumAc = computeRoomAcoustics(atrium);
  const treatedAtriumScan = computeAudienceCoverageScan(atrium, treatedAtriumAc);

  assert.ok(
    studioScan.summary.meanSti > bareAtriumScan.summary.meanSti + 0.35,
    `Mastering Studio mean STI (${studioScan.summary.meanSti.toFixed(3)}) must vastly exceed bare Glass Atrium (${bareAtriumScan.summary.meanSti.toFixed(3)})`
  );
  assert.ok(
    studioScan.summary.pctGoodSti > bareAtriumScan.summary.pctGoodSti + 60,
    `Mastering Studio % good speech seats (${studioScan.summary.pctGoodSti.toFixed(1)}%) must vastly exceed bare Glass Atrium (${bareAtriumScan.summary.pctGoodSti.toFixed(1)}%)`
  );
  assert.ok(
    studioScan.summary.meanC80 > bareAtriumScan.summary.meanC80 + 10,
    `Mastering Studio mean C80 (${studioScan.summary.meanC80.toFixed(1)} dB) must exceed bare Glass Atrium (${bareAtriumScan.summary.meanC80.toFixed(1)} dB)`
  );
  assert.ok(
    treatedAtriumScan.summary.meanSti > bareAtriumScan.summary.meanSti + 0.30,
    `Treated Glass Atrium mean STI (${treatedAtriumScan.summary.meanSti.toFixed(3)}) must vastly exceed bare Glass Atrium (${bareAtriumScan.summary.meanSti.toFixed(3)})`
  );
  assert.ok(
    studioScan.summary.meanEdt < bareAtriumScan.summary.meanEdt * 0.25,
    `Mastering Studio mean EDT (${studioScan.summary.meanEdt.toFixed(2)}s) must be much tighter than bare Glass Atrium (${bareAtriumScan.summary.meanEdt.toFixed(2)}s)`
  );
});

test('M19: Best Seat coordinates lie strictly inside room air across all 5 presets and multi-source ensembles', () => {
  for (const presetId of PRESET_ORDER) {
    const room = clonePreset(presetId);
    const acoustics = computeRoomAcoustics(room);
    const fdtd = new FDTDSolver({ nx: 180, ny: 112 });
    fdtd.rasterizeWalls(room.walls);

    // Solo source check
    const soloScan = computeAudienceCoverageScan(room, acoustics, {
      solidMask: fdtd.solidMask,
      solidNx: fdtd.nx,
      solidNy: fdtd.ny,
    });
    const bs = soloScan.bestSeat;
    assert.ok(bs, `${presetId}: bestSeat must be identified`);
    assert.equal(soloScan.seatMask[bs.index], 1, `${presetId}: bestSeat index must be an interior air seat`);
    assert.equal(
      isSeatInRoomAir(room, bs.x, bs.y, { solidMask: fdtd.solidMask, solidNx: fdtd.nx, solidNy: fdtd.ny }),
      true,
      `${presetId}: bestSeat (${bs.x.toFixed(2)}, ${bs.y.toFixed(2)}) must lie strictly inside room air`
    );
    assert.ok(Number.isFinite(bs.c80) && Number.isFinite(bs.sti) && Number.isFinite(bs.spl) && Number.isFinite(bs.edt));

    // Bilinear hover sampler returns finite metrics at Best Seat and null outside room
    const sampledBest = sampleCoverageAt(soloScan, bs.x, bs.y);
    assert.ok(sampledBest, `${presetId}: sampleCoverageAt(bestSeat) must return finite readout`);
    assert.ok(Math.abs(sampledBest.c80 - bs.c80) < 0.25, `${presetId}: bilinear sample at bestSeat must match grid value`);
    assert.equal(sampleCoverageAt(soloScan, 0.05, 0.05), null, `${presetId}: exterior corner (0.05, 0.05) must sample as null`);

    // Multi-source Quartet ensemble scan check
    const quartet = buildEnsemblePreset('quartet', room);
    const ensScan = computeAudienceCoverageScan(room, acoustics, {
      sources: quartet,
      solidMask: fdtd.solidMask,
      solidNx: fdtd.nx,
      solidNy: fdtd.ny,
    });
    assert.equal(ensScan.sourceCount, quartet.length);
    assert.ok(ensScan.bestSeat && isSeatInRoomAir(room, ensScan.bestSeat.x, ensScan.bestSeat.y));
  }
});

test('M19: Bilinear RGBA heatmap strictly masks exterior/solid pixels, iso-contours stay in bounds, and 3D Iso floor projection renders cleanly', () => {
  const room = clonePreset('cathedral');
  const acoustics = computeRoomAcoustics(room);
  const scan = computeAudienceCoverageScan(room, acoustics);
  const fineNx = 120;
  const fineNy = 75;
  const fineMask = buildInteriorAirMask(room, fineNx, fineNy);

  for (const metricId of Object.values(COVERAGE_METRICS)) {
    const rgba = new Uint8ClampedArray(fineNx * fineNy * 4);
    writeCoverageHeatmapRGBA(scan, metricId, rgba, fineNx, fineNy, {
      fineInteriorMask: fineMask,
      alphaScale: 0.72,
    });

    let opaqueInterior = 0;
    let exteriorNonZero = 0;
    for (let i = 0; i < fineNx * fineNy; i++) {
      const a = rgba[i * 4 + 3];
      if (!fineMask[i] && a > 0) exteriorNonZero++;
      if (fineMask[i] && a > 0) opaqueInterior++;
    }

    assert.equal(exteriorNonZero, 0, `${metricId}: zero exterior/solid pixels may have non-zero alpha`);
    assert.ok(opaqueInterior > 1000, `${metricId}: interior air pixels must be smoothly shaded (got ${opaqueInterior})`);

    const contours = extractCoverageContours(scan, metricId);
    for (const c of contours) {
      for (const seg of c.segments) {
        assert.ok(
          seg.x1 >= scan.box.minX && seg.x1 <= scan.box.maxX && seg.y1 >= scan.box.minY && seg.y1 <= scan.box.maxY,
          `${metricId}: contour endpoint 1 must lie inside room bounding box`
        );
        assert.ok(
          seg.x2 >= scan.box.minX && seg.x2 <= scan.box.maxX && seg.y2 >= scan.box.minY && seg.y2 <= scan.box.maxY,
          `${metricId}: contour endpoint 2 must lie inside room bounding box`
        );
      }
    }

    const sampleColor = mapCoverageValueToRGBA(metricId, COVERAGE_METRIC_SPECS[metricId].min);
    assert.equal(sampleColor.length, 4);
    assert.ok(sampleColor[3] > 0);
  }

  // Verify headless 3D Iso rendering with Coverage Heatmap projected on the 3D floor produces zero NaN/exceptions
  const view3d = new AcousticView3D();
  const rayResult = traceAcousticRays(room);
  const cam = createCamera3D(room, VIEW_MODES.ISO_3D);
  let drawOps = 0;
  const checkFinite = (...nums) => {
    for (const v of nums) assert.ok(Number.isFinite(v), `Non-finite 3D coverage coordinate: ${v}`);
  };
  const mockCtx = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    clip() {},
    fill() { drawOps++; },
    stroke() { drawOps++; },
    setLineDash() {},
    setTransform() {},
    transform(a, b, c, d, e, f) { checkFinite(a, b, c, d, e, f); },
    drawImage() { drawOps++; },
    fillRect(x, y, w, h) { checkFinite(x, y, w, h); drawOps++; },
    strokeRect(x, y, w, h) { checkFinite(x, y, w, h); drawOps++; },
    moveTo(x, y) { checkFinite(x, y); },
    lineTo(x, y) { checkFinite(x, y); },
    arc(x, y, r) { checkFinite(x, y, r); },
    ellipse(x, y, rx, ry) { checkFinite(x, y, rx, ry); },
    roundRect(x, y, w, h) { checkFinite(x, y, w, h); },
    fillText(_txt, x, y) { checkFinite(x, y); },
    measureText(txt) { return { width: String(txt).length * 6 }; },
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      checkFinite(x0, y0, r0, x1, y1, r1);
      return { addColorStop() {} };
    },
    createLinearGradient(x0, y0, x1, y1) {
      checkFinite(x0, y0, x1, y1);
      return { addColorStop() {} };
    },
  };
  const mockCovCanvas = { width: 384, height: 240 };
  assert.doesNotThrow(() => {
    view3d.render(
      mockCtx,
      {
        room,
        rayResult,
        showWavefield: true,
        showHeatmap: true,
        showRays: true,
        showCoverage: true,
        coverageMetric: COVERAGE_METRICS.C80,
        coverageScan: scan,
        viewMode: VIEW_MODES.ISO_3D,
        camera3D: cam,
        animTime: 0.5,
        geometryVersion: 1,
      },
      { width: 1280, height: 760, centerX: 640, centerY: 380, safeLeft: 210, safeRight: 980, safeTop: 32, safeBottom: 710 },
      { width: 240, height: 150 },
      mockCovCanvas
    );
  });
  assert.ok(drawOps > 120, `3D Iso with floor coverage projection should emit >120 draw ops (got ${drawOps})`);
});

/* ── M20: Interactive Guided Acoustics Masterclass & Acoustic Challenges ──── */

test('M20: All 5 curated challenges launch cleanly with valid presets, finite [0, 100] scores, zero NaN, and uncompleted baselines', () => {
  assert.equal(CHALLENGE_ORDER.length, 5);
  assert.equal(CHALLENGES.length, 5);

  for (const id of CHALLENGE_ORDER) {
    const ch = getChallengeById(id);
    assert.ok(ch && CHALLENGE_CATALOG[id] === ch, `${id}: must exist in CHALLENGE_CATALOG`);
    assert.ok(typeof ch.title === 'string' && ch.title.length > 5);
    assert.ok(typeof ch.lessonTitle === 'string' && ch.lessonTitle.length > 5);
    assert.ok(typeof ch.physicsLesson === 'string' && ch.physicsLesson.length > 40);
    assert.ok(Array.isArray(ch.hints) && ch.hints.length >= 2);
    assert.ok(PRESET_ORDER.includes(ch.presetId), `${id}: presetId ${ch.presetId} must be a valid preset`);

    const setup = launchChallengeSetup(id);
    assert.ok(setup && setup.room && Array.isArray(setup.room.walls) && setup.room.walls.length >= 4);
    assert.equal(setup.room.id, ch.presetId);
    assert.ok(Array.isArray(setup.sources) && setup.sources.length >= 1);

    const evalRes = evaluateChallenge(id, setup);
    assert.equal(evalRes.challengeId, id);
    assert.equal(evalRes.validRoom, true);
    assert.equal(evalRes.completed, false, `${id}: baseline launch must start uncompleted`);
    assert.equal(evalRes.grade, 'C', `${id}: uncompleted baseline must have grade C`);
    assert.ok(
      Number.isFinite(evalRes.score) && evalRes.score >= 0 && evalRes.score <= 100,
      `${id}: score must lie strictly in [0, 100] (got ${evalRes.score})`
    );
    assert.ok(Number.isInteger(evalRes.stars) && evalRes.stars >= 0 && evalRes.stars <= 3);
    assert.ok(evalRes.objectives.length >= 3);
    for (const obj of evalRes.objectives) {
      assert.ok(Number.isFinite(obj.progress) && obj.progress >= 0 && obj.progress <= 1);
      assert.ok(!String(obj.currentText).includes('NaN'), `${id}/${obj.id}: currentText must never contain NaN`);
    }
    for (const [k, v] of Object.entries(evalRes.telemetry)) {
      if (typeof v === 'number') {
        assert.ok(Number.isFinite(v), `${id}: telemetry.${k} must be finite (got ${v})`);
      }
    }
  }

  // Unknown challenge ID fails gracefully with bounded score 0 and zero NaN
  const unknown = evaluateChallenge('nonexistent-id', {});
  assert.equal(unknown.completed, false);
  assert.equal(unknown.score, 0);
  assert.equal(unknown.grade, 'C');
});

test('M20: Challenge 1 (Glass Atrium Flutter) starts bare at ~5.19s uncompleted and passes with S/A/B grade after Treatment Optimizer for Speech', () => {
  const setup = launchChallengeSetup('atrium-flutter');
  const baseline = evaluateChallenge('atrium-flutter', setup);

  assert.equal(baseline.completed, false);
  assert.ok(
    baseline.telemetry.rt60Eyring >= 4.5,
    `Bare Glass Atrium RT60 should start near 5.19s (got ${baseline.telemetry.rt60Eyring.toFixed(2)}s)`
  );
  assert.ok(baseline.telemetry.sti < 0.50, `Bare Glass Atrium STI should start poor (got ${baseline.telemetry.sti.toFixed(2)})`);

  // Apply M16 Treatment Optimizer targeting Speech (0.55 s)
  const opt = optimizeRoomTreatment(setup.room, { profileId: 'speech' });
  const solved = evaluateChallenge('atrium-flutter', {
    ...setup,
    room: opt.optimizedRoom,
  });

  assert.equal(solved.completed, true, 'Atrium Flutter challenge must pass after Speech Treatment Optimizer');
  assert.ok(['S', 'A', 'B'].includes(solved.grade), `Expected S/A/B grade (got ${solved.grade})`);
  assert.ok(solved.score >= 72 && solved.score <= 100, `Solved score must be in [72, 100] (got ${solved.score})`);
  assert.ok(solved.telemetry.rt60Eyring <= 0.70, `RT60 must be <= 0.70s (got ${solved.telemetry.rt60Eyring.toFixed(2)}s)`);
  assert.ok(solved.telemetry.sti >= 0.70, `STI must be >= 0.70 (got ${solved.telemetry.sti.toFixed(3)})`);
  assert.ok(solved.stars >= 2);
});

test('M20: Challenge 2 (Whispering Gallery Caustic) rewards conjugate foci F1/F2 lock with peak focal convergence', () => {
  const setup = launchChallengeSetup('whispering-caustic');
  const offFocus = evaluateChallenge('whispering-caustic', setup);
  assert.equal(offFocus.completed, false);
  assert.ok(offFocus.telemetry.focalErrorM > 2.0);
  assert.ok(offFocus.telemetry.focalGainDb < 10.0);

  // Move Source & Listener onto exact conjugate foci F1 / F2
  const exactRoom = clonePreset('whispering');
  const solved = evaluateChallenge('whispering-caustic', { ...setup, room: exactRoom });
  assert.equal(solved.completed, true);
  assert.ok(['S', 'A', 'B'].includes(solved.grade), `Expected S/A/B grade (got ${solved.grade})`);
  assert.ok(solved.telemetry.focalErrorM < 0.05);
  assert.ok(solved.telemetry.focalGainDb >= 12.0, `Expected focal gain >= +12 dB (got ${solved.telemetry.focalGainDb.toFixed(2)})`);
  assert.ok(solved.telemetry.focalRayCount >= 36);
  assert.ok(solved.telemetry.delayStdMs <= 1.0);

  // Swapped conjugate foci (S at F2, L at F1) must also pass cleanly!
  const swappedRoom = clonePreset('whispering');
  const tmpS = { ...swappedRoom.source };
  swappedRoom.source.x = swappedRoom.listener.x;
  swappedRoom.source.y = swappedRoom.listener.y;
  swappedRoom.listener.x = tmpS.x;
  swappedRoom.listener.y = tmpS.y;
  const swapped = evaluateChallenge('whispering-caustic', { ...setup, room: swappedRoom });
  assert.equal(swapped.completed, true);
  assert.ok(['S', 'A', 'B'].includes(swapped.grade));
});

test('M20: Challenge 3 (Mastering Room Bass-Mode Surgery) tames 63-125Hz RT60 with Bass Traps and passes C80 + STI targets', () => {
  const setup = launchChallengeSetup('mastering-bass');
  const bare = evaluateChallenge('mastering-bass', setup);
  assert.equal(bare.completed, false);
  assert.ok(bare.telemetry.rt60Bass > 5.0, `Bare mastering bass RT60 should boom >5s (got ${bare.telemetry.rt60Bass.toFixed(2)}s)`);

  // Apply M16 Treatment Optimizer for Mastering Studio
  const opt = optimizeRoomTreatment(setup.room, { profileId: 'studio' });
  const solved = evaluateChallenge('mastering-bass', {
    ...setup,
    room: opt.optimizedRoom,
  });

  assert.equal(solved.completed, true, 'Mastering Bass Surgery challenge must pass after Studio Optimizer');
  assert.ok(['S', 'A', 'B'].includes(solved.grade), `Expected S/A/B grade (got ${solved.grade})`);
  assert.ok(solved.telemetry.rt60Eyring >= 0.22 && solved.telemetry.rt60Eyring <= 0.42);
  assert.ok(solved.telemetry.rt60Bass <= 0.50);
  assert.ok(solved.telemetry.bassTraps >= 2);
  assert.ok(solved.telemetry.clarityC80 >= 8.0);
  assert.ok(solved.telemetry.sti >= 0.85);
});

test('M20: Challenge 4 (Vienna Hall Diffuse Without Deadening) detects placed QRD Diffuser, preserves concert RT60, and rejects over-damping', () => {
  const setup = launchChallengeSetup('vienna-qrd');
  const base = evaluateChallenge('vienna-qrd', setup);
  assert.equal(base.completed, false);
  assert.equal(base.telemetry.qrdCount, 0);

  // Place physical Schroeder QRD-7 Diffuser along Vienna Hall rear wall
  const qrd = generateQRDDiffuser(21.5, 4.2, 21.5, 10.8, {
    N: 7,
    designFreqHz: 500,
    material: 'oak',
    isTreatment: true,
  });
  setup.room.walls.push(...qrd.walls);

  const solved = evaluateChallenge('vienna-qrd', setup);
  assert.equal(solved.completed, true, 'Vienna Hall challenge must pass once Schroeder QRD Diffuser is placed');
  assert.ok(['S', 'A', 'B'].includes(solved.grade), `Expected S/A/B grade (got ${solved.grade})`);
  assert.ok(solved.telemetry.qrdCount >= 1);
  assert.ok(solved.telemetry.rt60Eyring >= 1.60 && solved.telemetry.rt60Eyring <= 2.35);
  assert.ok(solved.telemetry.sweetSpotCoveragePct >= 60.0);

  // Over-deadening Vienna Hall (Studio 0.30s profile) must FAIL even if a QRD is present!
  const overDry = optimizeRoomTreatment(stripRoomToUntreated(clonePreset('vienna')), { profileId: 'studio' });
  overDry.optimizedRoom.walls.push(...qrd.walls);
  const failedDry = evaluateChallenge('vienna-qrd', { ...setup, room: overDry.optimizedRoom });
  assert.equal(failedDry.completed, false, 'Over-deadened Vienna Hall must fail RT60 & sweet-spot coverage');
});

test('M20: Challenge 5 (Chamber Quartet Spatial Balance) detects active multi-source ensemble + KEMAR HRTF and safe progress persistence', () => {
  const setup = launchChallengeSetup('quartet-spatial');
  const base = evaluateChallenge('quartet-spatial', setup);
  assert.equal(base.completed, false);
  assert.equal(base.telemetry.activeSources, 1);
  assert.equal(base.telemetry.hrtfMode, 'simple');

  // Activate String Quartet (4 sources) but keep Simple HRTF -> still incomplete!
  const quartetVienna = buildEnsemblePreset('quartet', setup.room);
  const missingKemar = evaluateChallenge('quartet-spatial', {
    ...setup,
    sources: quartetVienna,
    hrtfMode: 'simple',
  });
  assert.equal(missingKemar.completed, false, 'Quartet without KEMAR 3D Pinna HRTF must not complete');
  assert.equal(missingKemar.objectives.find((o) => o.id === 'ensemble').passed, true);
  assert.equal(missingKemar.objectives.find((o) => o.id === 'spread').passed, true);
  assert.equal(missingKemar.objectives.find((o) => o.id === 'hrtf').passed, false);

  // Enable KEMAR 3D Pinna HRTF -> PASSES in Vienna Hall!
  const solvedVienna = evaluateChallenge('quartet-spatial', {
    ...setup,
    sources: quartetVienna,
    hrtfMode: 'kemar',
  });
  assert.equal(solvedVienna.completed, true);
  assert.ok(['S', 'A', 'B'].includes(solvedVienna.grade), `Expected S/A/B grade (got ${solvedVienna.grade})`);
  assert.ok(solvedVienna.telemetry.activeSources >= 3);
  assert.ok(solvedVienna.telemetry.leftCount >= 1 && solvedVienna.telemetry.rightCount >= 1);

  // Also passes in Gothic Cathedral Nave with Quartet + KEMAR HRTF!
  const cathedral = clonePreset('cathedral');
  const quartetCathedral = buildEnsemblePreset('quartet', cathedral);
  const solvedCathedral = evaluateChallenge('quartet-spatial', {
    room: cathedral,
    sources: quartetCathedral,
    hrtfMode: 'kemar',
  });
  assert.equal(solvedCathedral.completed, true);
  assert.ok(['S', 'A', 'B'].includes(solvedCathedral.grade));

  // Verify evaluateAllChallenges returns 5 finite results
  const allRes = evaluateAllChallenges({ room: cathedral, sources: quartetCathedral, hrtfMode: 'kemar' });
  assert.equal(allRes.length, 5);
  for (const r of allRes) {
    assert.ok(Number.isFinite(r.score) && r.score >= 0 && r.score <= 100);
  }

  // Verify safe memory + custom storage persistence (including throwing storage resilience)
  const memMap = new Map();
  const mockStorage = {
    getItem: (k) => (memMap.has(k) ? memMap.get(k) : null),
    setItem: (k, v) => memMap.set(k, String(v)),
    removeItem: (k) => memMap.delete(k),
  };
  resetChallengeProgress(null, mockStorage);
  recordChallengeAttempt(missingKemar, mockStorage);
  let prog = loadChallengeProgress(mockStorage);
  assert.equal(prog['quartet-spatial'].completed, false);
  assert.equal(prog['quartet-spatial'].bestGrade, 'C');

  recordChallengeAttempt(solvedVienna, mockStorage);
  prog = loadChallengeProgress(mockStorage);
  assert.equal(prog['quartet-spatial'].completed, true);
  assert.ok(['S', 'A', 'B'].includes(prog['quartet-spatial'].bestGrade));

  // Recording a lower attempt later must NOT downgrade bestGrade or bestScore!
  recordChallengeAttempt(base, mockStorage);
  prog = loadChallengeProgress(mockStorage);
  assert.equal(prog['quartet-spatial'].completed, true);
  assert.equal(prog['quartet-spatial'].bestScore, solvedVienna.score);

  const summary = summarizeChallengeProgress(prog);
  assert.equal(summary.completedCount, 1);
  assert.equal(summary.totalCount, 5);
  assert.ok(summary.totalStars >= 2);

  resetChallengeProgress(null, mockStorage);
  assert.equal(summarizeChallengeProgress(loadChallengeProgress(mockStorage)).completedCount, 0);

  // Throwing storage fallback must never throw
  const brokenStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('SecurityError'); },
  };
  assert.doesNotThrow(() => {
    recordChallengeAttempt(solvedVienna, brokenStorage);
    const loaded = loadChallengeProgress(brokenStorage);
    assert.equal(loaded['quartet-spatial'].completed, true);
    resetChallengeProgress(null, brokenStorage);
  });
});












