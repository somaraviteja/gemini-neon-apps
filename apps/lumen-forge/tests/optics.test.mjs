/**
 * LumenForge — Rigorous Automated Optical Physics Test Suite (`node --test`)
 *
 * Verifies:
 * 1. Schott N-BK7 & N-SF11 Sellmeier n(λ) match published Fraunhofer d/F/C values within 1e-4
 * 2. Abbe numbers V_d accuracy & normal dispersion across all 8 optical glasses
 * 3. CIE 1931 spectral-to-RGB colorimetry sanity across 380–780 nm
 * 4. Exact thick/thin lensmaker focal length matches ABCD paraxial matrix & real traced ray convergence
 * 5. Snell's law invariant, Total Internal Reflection (TIR) threshold, Fresnel R in [0,1] & R+T=1
 * 6. Quarter-wave MgF2 thin-film AR coating reflectance reduction vs. uncoated glass
 * 7. Fraunhofer Achromatic Doublet vs. Single Lens chromatic cancellation
 * 8. Zero NaN/Infinity segments or sensor hits across all 5 iconic presets
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REF_TEMP_C,
  FRAUNHOFER,
  GLASS_CATALOG,
  airRefractiveIndexAtTemp,
  glassThermalCoeffs,
  refractiveIndex,
  abbeNumber,
  wavelengthToRGB,
  generateSpectrum,
} from '../src/sellmeier.js';
import {
  surfaceSag,
  surfaceSagDerivative,
  intersectConic,
  computeAsphericDeparture,
  optimizeSurfaceAsphereForSA,
  snellRefract,
  computeFresnel,
  compileOpticalSystem,
  traceSingleRay,
  traceOpticalSystem,
} from '../src/raytracer.js';
import {
  computeParaxialABCD,
  computeOpticalDiagnostics,
} from '../src/sensor.js';
import { PRESETS, GRIN_PRESET, getPresetById } from '../src/presets.js';
import {
  airRefractiveIndex,
  grinPitch,
  grinQuarterPitch,
  grinAxialIndex,
  evaluateGrinField,
  solveAnalyticalRadialGrin,
  grinParaxialABCD,
  mirageMaxTurningAngleDeg,
  normalizeGrinSurface,
  integrateGrinRay2D,
  integrateGrinRay3D,
} from '../src/grin.js';
import {
  PRESCRIPTION_SCHEMA_VERSION,
  mapZemaxGlass,
  toZemaxGlassName,
  exportPrescriptionJSON,
  importPrescriptionJSON,
  parseZemaxZMX,
  exportZemaxZMX,
  importOpticalPrescription,
  BUILTIN_ZMX_PRESCRIPTIONS,
} from '../src/prescription-io.js';
import {
  DLS_PRESETS,
  solveDampedNormalEquations,
  evaluatePhysicalConstraints,
  createDLSOptimizerSession,
  optimizeOpticalSystem,
} from '../src/optimizer.js';
import {
  CAUSTIC_FLOATS_PER_VERTEX,
  CAUSTIC_VERTICES_PER_SEG,
  CAUSTIC_ACCUM_VERT_GLSL,
  CAUSTIC_ACCUM_FRAG_GLSL,
  FULLSCREEN_VERT_GLSL,
  BLOOM_BLUR_FRAG_GLSL,
  TONEMAP_FRAG_GLSL,
  toneMapACESChannel,
  toneMapReinhardChannel,
  toneMapRGB,
  radialGaussianProfile,
  packSpectralRaySegments,
  WebGLCausticAccumulator,
} from '../src/caustics-webgl.js';
import {
  snellRefract3D,
  generateHexapolarPupil,
  isInsideIrisAperture,
  compileOpticalSystem3D,
  intersectSurface3D,
  trace3DSpotDiagram,
  computeFieldCurvatureAstigmatism,
  computePetzvalCurvature,
  analyze3DOpticalSystem,
} from '../src/skew-raytracer.js';
import {
  AIRY_FIRST_NULL_FACTOR,
  fft1D,
  fft2D,
  evaluateZernikeOPD,
  traceSystemWavefrontOPD,
  computeMonochromaticDiffractionPSF,
  computePolychromaticWavePSF,
} from '../src/diffraction-fft.js';
import {
  COATING_MATERIALS,
  COATING_RECIPES,
  coatingMaterialIndex,
  computeAbelesTransferMatrix,
  evaluateCoatingReflectance,
  computeCoatingSpectrum,
  computeCoatingSheenColor,
} from '../src/coatings.js';
import {
  DIFFRACTIVE_ABBE_D,
  gratingDiffract2D,
  gratingDiffract3D,
  computeGratingBlazeEfficiency,
  computeGratingOrders2D,
  zonePlatePower,
  zonePlateFocalLength,
  zonePlateAbbeNumber,
  zonePlateDiffract2D,
  zonePlateDiffract3D,
  computeZonePlateEfficiency,
  designHybridDOAchromat,
} from '../src/diffractive.js';
import {
  CAMERA_SCENES,
  CAMERA_FIELD_ANGLES,
  CAMERA_VERT_GLSL,
  CAMERA_CONVOLVE_FRAG_GLSL,
  normalizeCameraScene,
  extractLensFieldProfile,
  generateProceduralScenePixels,
  convolveImageCPU,
  LensCameraSimulator,
} from '../src/camera-sim.js';
import {
  SEIDEL_TERMS,
  RAYFAN_WAVELENGTHS,
  RAYFAN_FIELD_ANGLES,
  extractSequentialSeidelSurfaces,
  computeSeidelAberrations,
  traceRayFan,
  computeMultiFieldRayFans,
  formatSeidelValue,
} from '../src/seidel.js';
import {
  THERMAL_REF_C,
  BARREL_MATERIALS,
  TOLERANCE_GRADES,
  applyThermalState,
  evaluateThermalPoint,
  analyzeThermalPerformance,
  runToleranceMonteCarlo,
  computeToleranceSensitivities,
} from '../src/tolerance.js';

test('Schott N-BK7 Sellmeier n(λ) matches published Fraunhofer d/F/C values within 1e-4', () => {
  const nd = refractiveIndex('N-BK7', FRAUNHOFER.d);
  const nF = refractiveIndex('N-BK7', FRAUNHOFER.F);
  const nC = refractiveIndex('N-BK7', FRAUNHOFER.C);

  assert.ok(Math.abs(nd - 1.51680) < 1e-4, `N-BK7 nd=${nd} expected 1.51680`);
  assert.ok(Math.abs(nF - 1.52238) < 1e-4, `N-BK7 nF=${nF} expected 1.52238`);
  assert.ok(Math.abs(nC - 1.51432) < 1e-4, `N-BK7 nC=${nC} expected 1.51432`);

  const vd = abbeNumber('N-BK7');
  assert.ok(Math.abs(vd - 64.17) < 0.15, `N-BK7 Vd=${vd} expected ~64.17`);
});

test('Schott N-SF11 Sellmeier n(λ) matches published Fraunhofer d/F/C values within 1e-4', () => {
  const nd = refractiveIndex('N-SF11', FRAUNHOFER.d);
  const nF = refractiveIndex('N-SF11', FRAUNHOFER.F);
  const nC = refractiveIndex('N-SF11', FRAUNHOFER.C);

  assert.ok(Math.abs(nd - 1.78472) < 1e-4, `N-SF11 nd=${nd} expected 1.78472`);
  assert.ok(Math.abs(nF - 1.80651) < 1e-4, `N-SF11 nF=${nF} expected 1.80651`);
  assert.ok(Math.abs(nC - 1.77596) < 1e-4, `N-SF11 nC=${nC} expected 1.77596`);

  const vd = abbeNumber('N-SF11');
  assert.ok(Math.abs(vd - 25.68) < 0.2, `N-SF11 Vd=${vd} expected ~25.68`);
});

test('All 8 catalog glasses satisfy accurate Abbe numbers and monotonic normal dispersion across 380–780 nm', () => {
  const expectedVd = {
    'N-BK7': 64.17,
    'N-SF11': 25.68,
    'N-LASF9': 32.17,
    'FUSED-SILICA': 67.82,
    'CAF2': 95.0,
    'K5': 59.5,
    'F2': 36.37,
    'DIAMOND': 55.3,
  };

  for (const [id, targetVd] of Object.entries(expectedVd)) {
    assert.ok(GLASS_CATALOG[id], `Missing glass ${id}`);
    const vd = abbeNumber(id);
    assert.ok(Math.abs(vd - targetVd) < 0.5, `${id} Vd=${vd} expected ~${targetVd}`);

    let prev = Infinity;
    for (let wl = 380; wl <= 780; wl += 40) {
      const n = refractiveIndex(id, wl);
      assert.ok(Number.isFinite(n) && n > 1.3 && n < 2.6, `${id} n(${wl})=${n} out of range`);
      assert.ok(n < prev, `${id} non-monotonic dispersion at ${wl}nm: ${n} >= ${prev}`);
      prev = n;
    }
  }
});

test('CIE 1931 spectral colorimetry maps blue/green/red wavelengths to valid sRGB primaries', () => {
  const blue = wavelengthToRGB(450);
  const green = wavelengthToRGB(535);
  const red = wavelengthToRGB(640);

  assert.ok(blue.srgb[2] > blue.srgb[0] && blue.srgb[2] > blue.srgb[1], '450nm should be blue-dominant');
  assert.ok(green.srgb[1] > green.srgb[0] && green.srgb[1] > green.srgb[2], '535nm should be green-dominant');
  assert.ok(red.srgb[0] > red.srgb[1] && red.srgb[0] > red.srgb[2], '640nm should be red-dominant');

  const spec = generateSpectrum(11);
  assert.equal(spec.length, 11);
  for (const band of spec) {
    for (const c of band.rgb255) {
      assert.ok(Number.isFinite(c) && c >= 0 && c <= 255);
    }
  }
});

test('Paraxial lensmaker focal length matches ABCD matrix and real traced ray convergence on a thin lens', () => {
  const R1 = 100;
  const R2 = -100;
  const t = 1.2; // Thin lens
  const lensX = 30;
  const glass = 'N-BK7';
  const wl = FRAUNHOFER.d;
  const n = refractiveIndex(glass, wl);

  // Exact thick-lens lensmaker equation: 1/f = (n-1)*[1/R1 - 1/R2 + (n-1)*t/(n*R1*R2)]
  const exactInvF = (n - 1) * (1 / R1 - 1 / R2 + ((n - 1) * t) / (n * R1 * R2));
  const expectedEFL = 1 / exactInvF;

  const elements = [{
    id: 'thin-nbk7',
    type: 'lens',
    name: 'Thin N-BK7 Biconvex',
    x: lensX,
    r1: R1,
    r2: R2,
    thickness: t,
    diameter: 30,
    glass,
    coating: 'none',
  }];

  const abcd = computeParaxialABCD(elements, wl, 10);
  assert.ok(abcd.valid, 'ABCD paraxial computation should be valid');
  assert.ok(
    Math.abs(abcd.efl - expectedEFL) < 1e-4,
    `ABCD EFL=${abcd.efl} should match lensmaker EFL=${expectedEFL}`
  );

  // Trace exact monochromatic Fraunhofer d-line paraxial ray (y = 1.0mm) and verify axis crossing
  const surfaces = compileOpticalSystem(elements);
  const single = traceSingleRay(
    { ox: -10, oy: 1.0, dx: 1, dy: 0, wavelength: wl, intensity: 1.0 },
    surfaces,
    { sensorX: abcd.focalX, traceGhosts: false }
  );
  assert.equal(single.sensorHits.length, 1, 'Paraxial ray must intersect focal plane');
  const hit = single.sensorHits[0];
  const tracedAxisCrossX = hit.x - hit.y / hit.slope;
  assert.ok(
    Math.abs(tracedAxisCrossX - abcd.focalX) < 0.02,
    `Monochromatic traced focal crossing ${tracedAxisCrossX.toFixed(4)} should match paraxial focalX ${abcd.focalX.toFixed(4)}`
  );

  // Also verify polychromatic bundle diagnostics at focal plane stay tight
  const tr = traceOpticalSystem(
    elements,
    { type: 'collimated', x: -10, y: 0, angleDeg: 0, beamHeight: 2.0, rayCount: 5, wavelengthCount: 5 },
    { sensorX: abcd.focalX, traceGhosts: false }
  );
  const diag = computeOpticalDiagnostics(elements, tr, abcd.focalX, { beamHeight: 2.0 });
  assert.ok(diag.rmsRadiusMm < 0.05, `Paraxial spot at focal plane should be tight, got ${diag.rmsRadiusMm}mm`);
});

test('Snell law invariant, Total Internal Reflection (TIR), and Fresnel reflectance conservation in [0, 1]', () => {
  const nAir = 1.0;
  const nGlass = refractiveIndex('N-SF11', FRAUNHOFER.d); // ~1.78472
  const critAngle = Math.asin(nAir / nGlass); // ~34.08 deg

  // 1. Verify Snell's law n1*sin(theta_i) = n2*sin(theta_t) across incident angles
  for (const deg of [5, 15, 30, 45, 65, 80]) {
    const rad = (deg * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    const res = snellRefract(dx, dy, -1, 0, nAir, nGlass);
    assert.equal(res.tir, false);

    const sinI = Math.sin(rad);
    const sinT = Math.abs(res.ty); // normal is (-1, 0), so sin(theta_t) = |ty|
    assert.ok(
      Math.abs(nAir * sinI - nGlass * sinT) < 1e-10,
      `Snell violation at ${deg} deg: ${nAir * sinI} vs ${nGlass * sinT}`
    );
    assert.ok(Math.abs(Math.hypot(res.tx, res.ty) - 1) < 1e-10, 'Transmitted vector must be unit length');
  }

  // 2. Verify TIR triggers cleanly above critical angle when going glass -> air
  const belowCrit = critAngle - 0.05;
  const aboveCrit = critAngle + 0.05;

  const rBelow = snellRefract(Math.cos(belowCrit), Math.sin(belowCrit), -1, 0, nGlass, nAir);
  assert.equal(rBelow.tir, false, 'Below critical angle must refract');

  const rAbove = snellRefract(Math.cos(aboveCrit), Math.sin(aboveCrit), -1, 0, nGlass, nAir);
  assert.equal(rAbove.tir, true, 'Above critical angle must undergo TIR');
  assert.ok(Math.abs(Math.hypot(rAbove.rx, rAbove.ry) - 1) < 1e-10, 'Reflected vector must be unit length');

  const fTIR = computeFresnel(Math.cos(aboveCrit), nGlass, nAir, 550, 'none');
  assert.equal(fTIR.isTIR, true);
  assert.equal(fTIR.R, 1.0);
  assert.equal(fTIR.T, 0.0);

  // 3. Verify Fresnel R in [0, 1] and R + T = 1 across all coating models & angles
  const coatings = ['none', 'mgf2', 'multilayer', 'anamorphic_cyan', 'anamorphic_amber'];
  for (const coating of coatings) {
    for (const wl of [420, 486.1, 550, 656.3]) {
      for (const deg of [0, 15, 35, 60, 82]) {
        const cosI = Math.cos((deg * Math.PI) / 180);
        const f = computeFresnel(cosI, nAir, nGlass, wl, coating, 550);
        assert.ok(Number.isFinite(f.R) && f.R >= 0 && f.R <= 1, `${coating} R=${f.R} out of [0,1]`);
        assert.ok(Number.isFinite(f.T) && f.T >= 0 && f.T <= 1, `${coating} T=${f.T} out of [0,1]`);
        assert.ok(Math.abs(f.R + f.T - 1) < 1e-12, `${coating} energy conservation violated: R+T=${f.R + f.T}`);
      }
    }
  }

  // 4. Quarter-wave MgF2 AR coating reduces normal-incidence reflectance on N-BK7 at 550nm
  const nBK7 = refractiveIndex('N-BK7', 550);
  const fUncoated = computeFresnel(1.0, 1.0, nBK7, 550, 'none', 550);
  const fMgF2 = computeFresnel(1.0, 1.0, nBK7, 550, 'mgf2', 550);
  assert.ok(
    fMgF2.R < fUncoated.R * 0.4,
    `MgF2 AR R=${fMgF2.R.toFixed(4)} should dramatically beat uncoated R=${fUncoated.R.toFixed(4)}`
  );
});

test('Achromatic Crown-Flint Doublet cancels F-to-C chromatic aberration vs. equivalent single lens', () => {
  const preset = PRESETS.find((p) => p.id === 'achromat');
  assert.ok(preset && preset.compareElements);

  const trAch = traceOpticalSystem(preset.elements, preset.source, { sensorX: preset.sensorX });
  const diagAch = computeOpticalDiagnostics(preset.elements, trAch, preset.sensorX, { beamHeight: preset.source.beamHeight });

  const trSng = traceOpticalSystem(preset.compareElements, preset.source, { sensorX: preset.sensorX });
  const diagSng = computeOpticalDiagnostics(preset.compareElements, trSng, preset.sensorX, { beamHeight: preset.source.beamHeight });

  assert.ok(Math.abs(diagAch.lcaSpanMm) < 0.15, `Achromat LCA=${diagAch.lcaSpanMm}mm expected < 0.15mm`);
  assert.ok(Math.abs(diagSng.lcaSpanMm) > 2.0, `Singlet LCA=${diagSng.lcaSpanMm}mm expected > 2.0mm`);
  assert.ok(
    Math.abs(diagAch.lcaSpanMm) < Math.abs(diagSng.lcaSpanMm) * 0.05,
    'Achromat must reduce chromatic aberration by >20x vs single flint lens'
  );
});

test('Zero NaN/Infinity rays and valid sensor diagnostics across all 6 iconic presets', () => {
  assert.equal(PRESETS.length, 6, 'Expected 6 iconic presets including Grating & Hybrid DO');

  for (const preset of PRESETS) {
    const tr = traceOpticalSystem(preset.elements, preset.source, {
      sensorX: preset.sensorX,
      traceGhosts: true,
    });

    assert.ok(tr.segments.length > 200, `${preset.id} should produce rich ray segments`);
    assert.ok(tr.sensorHits.length > 20, `${preset.id} should deliver active sensor hits`);

    for (const seg of tr.segments) {
      assert.ok(
        Number.isFinite(seg.x1) && Number.isFinite(seg.y1) &&
        Number.isFinite(seg.x2) && Number.isFinite(seg.y2) &&
        Number.isFinite(seg.intensity) && Number.isFinite(seg.wavelength),
        `Non-finite ray segment detected in preset ${preset.id}`
      );
    }

    for (const hit of tr.sensorHits) {
      assert.ok(
        Number.isFinite(hit.x) && Number.isFinite(hit.y) &&
        Number.isFinite(hit.slope) && Number.isFinite(hit.intensity),
        `Non-finite sensor hit detected in preset ${preset.id}`
      );
    }

    const diag = computeOpticalDiagnostics(preset.elements, tr, preset.sensorX, {
      beamHeight: preset.source.beamHeight,
      ...preset.opticsHints,
    });
    assert.ok(Number.isFinite(diag.rmsRadiusMm) && diag.rmsRadiusMm >= 0, `${preset.id} invalid RMS spot`);
    assert.ok(Number.isFinite(diag.mtf50) && diag.mtf50 >= 0, `${preset.id} invalid MTF50`);
    assert.ok(Number.isFinite(diag.transmissionPct) && diag.transmissionPct >= 0 && diag.transmissionPct <= 100);
  }
});

test('M9: Spectral ray segment vertex packing builds exact finite oriented capsule quads', () => {
  const spectrum = generateSpectrum(11);
  const segs = [
    { x1: 0, y1: 0, x2: 10, y2: 0, intensity: 1.0, bandIndex: 5, isGhost: false },
    { x1: 2, y1: -3, x2: 8, y2: 5, intensity: 0.4, bandIndex: 1, isGhost: true },
    // Degenerate / invalid segments that must be rejected cleanly
    { x1: 5, y1: 5, x2: 5, y2: 5, intensity: 1.0, bandIndex: 3, isGhost: false },
    { x1: NaN, y1: 0, x2: 10, y2: 0, intensity: 1.0, bandIndex: 3, isGhost: false },
    { x1: 0, y1: 0, x2: 10, y2: 0, intensity: -0.5, bandIndex: 3, isGhost: false },
  ];

  const packed = packSpectralRaySegments(segs, spectrum, {
    scale: 6.0,
    beamWidthPx: 4.2,
    rayCount: 21,
    showGhosts: true,
  });

  assert.equal(packed.segmentCount, 2, 'Should pack exactly 2 valid segments');
  assert.equal(packed.skippedCount, 3, 'Should reject 3 invalid/degenerate segments');
  assert.equal(packed.vertexCount, 2 * CAUSTIC_VERTICES_PER_SEG);
  assert.equal(packed.vertices.length, packed.vertexCount * CAUSTIC_FLOATS_PER_VERTEX);

  // Verify every float in packed vertex buffer is finite
  for (let i = 0; i < packed.vertices.length; i++) {
    assert.ok(Number.isFinite(packed.vertices[i]), `Vertex float [${i}] must be finite`);
  }

  // Verify first horizontal segment (0,0)->(10,0) quad dimensions & local capsule coordinates
  const w = packed.halfWidthWorld;
  assert.ok(Math.abs(w - 4.2 / 6.0) < 1e-6);
  const halfLen0 = 5.0 / w;
  const v = packed.vertices;
  // Vertex 0: (-w, -w), local (-halfLen-1, -1)
  assert.ok(Math.abs(v[0] - (-w)) < 1e-5);
  assert.ok(Math.abs(v[1] - (-w)) < 1e-5);
  assert.ok(Math.abs(v[2] - (-(halfLen0 + 1))) < 1e-5);
  assert.ok(Math.abs(v[3] - (-1)) < 1e-5);
  assert.ok(Math.abs(v[4] - halfLen0) < 1e-5);

  // Ghost filtering excludes ghost segments
  const noGhosts = packSpectralRaySegments(segs, spectrum, {
    scale: 6.0,
    showGhosts: false,
  });
  assert.equal(noGhosts.segmentCount, 1);

  // Real traced Double-Gauss preset packs cleanly with 0 NaN/Infinity
  const dg = PRESETS.find((p) => p.id === 'double-gauss');
  const tr = traceOpticalSystem(dg.elements, dg.source, { sensorX: dg.sensorX, traceGhosts: true });
  const dgPacked = packSpectralRaySegments(tr.segments, tr.spectrum, {
    scale: 5.5,
    rayCount: dg.source.rayCount,
  });
  assert.ok(dgPacked.segmentCount > 200);
  assert.equal(dgPacked.vertexCount, dgPacked.segmentCount * CAUSTIC_VERTICES_PER_SEG);
  for (let i = 0; i < dgPacked.vertices.length; i += 8) {
    assert.ok(Number.isFinite(dgPacked.vertices[i]) && Number.isFinite(dgPacked.vertices[i + 1]));
    assert.ok(dgPacked.vertices[i + 5] >= 0 && dgPacked.vertices[i + 6] >= 0 && dgPacked.vertices[i + 7] >= 0);
  }
});

test('M9: ACES Filmic and Reinhard tone mappers satisfy monotonicity and [0, 1] bounds', () => {
  const samples = [0, 1e-4, 0.01, 0.05, 0.15, 0.5, 1.0, 2.0, 4.0, 8.0, 14.0, 50.0, 500.0, 1e6, Infinity];

  let prevAces = -1;
  let prevReinhard = -1;
  for (const x of samples) {
    const a = toneMapACESChannel(x);
    const r = toneMapReinhardChannel(x);

    assert.ok(Number.isFinite(a) && a >= 0 && a <= 1, `ACES(${x})=${a} out of [0,1]`);
    assert.ok(Number.isFinite(r) && r >= 0 && r <= 1, `Reinhard(${x})=${r} out of [0,1]`);
    assert.ok(a >= prevAces - 1e-12, `ACES non-monotonic at ${x}: ${a} < ${prevAces}`);
    assert.ok(r >= prevReinhard - 1e-12, `Reinhard non-monotonic at ${x}: ${r} < ${prevReinhard}`);

    if (x > 0 && x <= 6.0) {
      assert.ok(a > prevAces, `ACES should be strictly increasing below white point at ${x}`);
    }
    if (x > 0 && Number.isFinite(x)) {
      assert.ok(r > prevReinhard, `Reinhard should be strictly increasing at ${x}`);
    }
    prevAces = a;
    prevReinhard = r;
  }

  assert.equal(toneMapACESChannel(0), 0);
  assert.equal(toneMapReinhardChannel(0), 0);
  assert.equal(toneMapACESChannel(-5), 0);
  assert.equal(toneMapReinhardChannel(-5), 0);
  assert.equal(toneMapACESChannel(NaN), 0);
  assert.equal(toneMapReinhardChannel(NaN), 0);

  // Exposure monotonicity & RGB bounds across both modes
  for (const mode of ['aces', 'reinhard']) {
    const black = toneMapRGB(0, 0, 0, 1.5, mode, true);
    assert.deepEqual(black, [0, 0, 0]);

    let prevSum = -1;
    for (const exp of [0.25, 0.5, 1.0, 2.0, 3.0]) {
      const rgb = toneMapRGB(1.8, 0.7, 0.25, exp, mode, true);
      for (const ch of rgb) {
        assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1, `${mode} RGB channel ${ch} out of [0,1]`);
      }
      const sum = rgb[0] + rgb[1] + rgb[2];
      assert.ok(sum > prevSum, `${mode} luminance should increase with exposure=${exp}`);
      prevSum = sum;
    }
  }
});

test('M9: HDR caustic intensity positivity, linear scaling, path-split conservation, and D65 spectral balance', () => {
  const spectrum = generateSpectrum(11);

  // 1. Path-split conservation: splitting [0,0]->[20,6] into two segments conserves energy & integrated radiance
  const full = packSpectralRaySegments(
    [{ x1: 0, y1: 0, x2: 20, y2: 6, intensity: 0.85, bandIndex: 4, isGhost: false }],
    spectrum,
    { scale: 5 }
  );
  const split = packSpectralRaySegments(
    [
      { x1: 0, y1: 0, x2: 7, y2: 2.1, intensity: 0.85, bandIndex: 4, isGhost: false },
      { x1: 7, y1: 2.1, x2: 20, y2: 6, intensity: 0.85, bandIndex: 4, isGhost: false },
    ],
    spectrum,
    { scale: 5 }
  );
  assert.ok(Math.abs(full.totalEnergy - split.totalEnergy) < 1e-6, 'Path-split must conserve totalEnergy');
  for (let c = 0; c < 3; c++) {
    assert.ok(
      Math.abs(full.totalRadianceRGB[c] - split.totalRadianceRGB[c]) < 1e-5,
      `Path-split must conserve radiance channel ${c}`
    );
  }

  // 2. Linear scaling conservation
  const scaled = packSpectralRaySegments(
    [{ x1: 0, y1: 0, x2: 20, y2: 6, intensity: 0.85 * 2.5, bandIndex: 4, isGhost: false }],
    spectrum,
    { scale: 5 }
  );
  assert.ok(Math.abs(scaled.totalEnergy - full.totalEnergy * 2.5) < 1e-6);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(scaled.totalRadianceRGB[c] - full.totalRadianceRGB[c] * 2.5) < 1e-5);
  }

  // 3. Overlapping full spectrum sums to neutral D65 white with non-negative radiance
  const whiteBundle = spectrum.map((_, bi) => ({
    x1: 0, y1: 0, x2: 10, y2: 0, intensity: 1.0, bandIndex: bi, isGhost: false,
  }));
  const whitePacked = packSpectralRaySegments(whiteBundle, spectrum, { scale: 5, rayCount: 18 });
  const [sumR, sumG, sumB] = whitePacked.totalRadianceRGB;
  assert.ok(sumR > 0 && sumG > 0 && sumB > 0, 'White bundle HDR radiance must be strictly positive');
  assert.ok(Math.abs(sumR - sumG) < 1e-4 && Math.abs(sumG - sumB) < 1e-4, `D65 white balance drift: [${sumR}, ${sumG}, ${sumB}]`);

  // 4. Radial Gaussian beam-width profile peaks at center (1.0) and decays monotonically to 0 at boundary
  assert.ok(Math.abs(radialGaussianProfile(0) - 1.0) < 1e-6);
  assert.equal(radialGaussianProfile(1.0), 0.0);
  assert.equal(radialGaussianProfile(1.5), 0.0);
  let prevP = 1.1;
  for (const d2 of [0, 0.05, 0.15, 0.35, 0.65, 0.85, 0.99, 1.0]) {
    const p = radialGaussianProfile(d2);
    assert.ok(p >= 0 && p <= 1, `Profile out of [0,1] at d2=${d2}`);
    assert.ok(p < prevP, `Profile must strictly decrease at d2=${d2}`);
    prevP = p;
  }
});

test('M9: WebGL2 GLSL 300 es shader sources contain required HDR accumulation, Gaussian falloff, bloom, and ACES/Reinhard kernels', () => {
  const shaders = [
    ['CAUSTIC_ACCUM_VERT_GLSL', CAUSTIC_ACCUM_VERT_GLSL],
    ['CAUSTIC_ACCUM_FRAG_GLSL', CAUSTIC_ACCUM_FRAG_GLSL],
    ['FULLSCREEN_VERT_GLSL', FULLSCREEN_VERT_GLSL],
    ['BLOOM_BLUR_FRAG_GLSL', BLOOM_BLUR_FRAG_GLSL],
    ['TONEMAP_FRAG_GLSL', TONEMAP_FRAG_GLSL],
  ];

  for (const [name, src] of shaders) {
    assert.ok(src.trimStart().startsWith('#version 300 es'), `${name} must declare #version 300 es`);
    assert.ok(src.includes('precision highp float;'), `${name} must declare precision highp float`);
    assert.ok(src.includes('void main()'), `${name} must define void main()`);
  }

  assert.ok(CAUSTIC_ACCUM_VERT_GLSL.includes('a_radiance') && CAUSTIC_ACCUM_VERT_GLSL.includes('u_view'));
  assert.ok(CAUSTIC_ACCUM_FRAG_GLSL.includes('exp(-d2') && CAUSTIC_ACCUM_FRAG_GLSL.includes('fragColor'));
  assert.ok(BLOOM_BLUR_FRAG_GLSL.includes('u_texelStep') && BLOOM_BLUR_FRAG_GLSL.includes('u_applyThreshold'));
  assert.ok(TONEMAP_FRAG_GLSL.includes('toneMapACES') && TONEMAP_FRAG_GLSL.includes('toneMapReinhard'));
  assert.ok(TONEMAP_FRAG_GLSL.includes('u_exposure') && TONEMAP_FRAG_GLSL.includes('linearToSRGBVec'));
});

test('M9: WebGLCausticAccumulator gracefully falls back to Canvas2D with zero errors when WebGL2 or float FBOs are unsupported', () => {
  // 1. No canvas (headless Node)
  const noCanvas = new WebGLCausticAccumulator({ canvas: null });
  assert.equal(noCanvas.isAvailable(), false);
  assert.equal(noCanvas.getStatus().mode, 'canvas2d-fallback');
  assert.equal(noCanvas.render({ segments: [], spectrum: [] }, { width: 800, height: 500, scale: 5 }), false);

  // 2. Canvas returning null WebGL2 context
  const nullGlCanvas = { getContext: () => null };
  const noGl = new WebGLCausticAccumulator({ canvas: nullGlCanvas });
  assert.equal(noGl.isAvailable(), false);
  assert.match(noGl.getStatus().fallbackReason || '', /WebGL2 unsupported/i);

  // 3. WebGL2 context present, but float FBO extensions missing
  const noExtCanvas = {
    getContext: () => ({
      getExtension: () => null,
    }),
  };
  const noExt = new WebGLCausticAccumulator({ canvas: noExtCanvas });
  assert.equal(noExt.isAvailable(), false);
  assert.match(noExt.getStatus().fallbackReason || '', /Floating-point color buffer/i);

  // 4. WebGL2 context where FBO completeness check fails (incomplete float attachment)
  const incompleteFboGl = {
    VERTEX_SHADER: 0x8B31,
    FRAGMENT_SHADER: 0x8B30,
    COMPILE_STATUS: 0x8B81,
    LINK_STATUS: 0x8B82,
    ARRAY_BUFFER: 0x8892,
    FLOAT: 0x1406,
    HALF_FLOAT: 0x140B,
    RGBA: 0x1908,
    RGBA16F: 0x881A,
    RGBA32F: 0x8814,
    TEXTURE_2D: 0x0DE1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812F,
    FRAMEBUFFER: 0x8D40,
    COLOR_ATTACHMENT0: 0x8CE0,
    FRAMEBUFFER_COMPLETE: 0x8CD5,
    getExtension: (name) => (name === 'EXT_color_buffer_float' ? {} : null),
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    getUniformLocation: () => ({}),
    createVertexArray: () => ({}),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    createBuffer: () => ({}),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => ({}),
    deleteTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    createFramebuffer: () => ({}),
    deleteFramebuffer: () => {},
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => 0x8CD6, // FRAMEBUFFER_INCOMPLETE_ATTACHMENT
  };
  const incompleteAcc = new WebGLCausticAccumulator({ canvas: { getContext: () => incompleteFboGl } });
  assert.equal(incompleteAcc.isAvailable(), false);
  assert.match(incompleteAcc.getStatus().fallbackReason || '', /completeness/i);

  // 5. Canvas2D fallback renders real traced segments cleanly without throwing
  const spectrum = generateSpectrum(9);
  const trace = {
    spectrum,
    segments: [
      { x1: 0, y1: 0, x2: 50, y2: 5, intensity: 1.0, bandIndex: 2, isGhost: false },
      { x1: 50, y1: 5, x2: 20, y2: -3, intensity: 0.08, bandIndex: 6, isGhost: true },
    ],
  };
  let strokeCalls = 0;
  let compositeOp = null;
  const mockCtx = {
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() { strokeCalls++; },
    arc() {},
    fill() {},
    createRadialGradient() { return { addColorStop() {} }; },
    set globalCompositeOperation(v) { compositeOp = v; },
    get globalCompositeOperation() { return compositeOp; },
  };
  const okAces = noCanvas.renderFallbackCanvas2D(
    mockCtx,
    trace,
    { offsetX: 100, offsetY: 200, scale: 5, minX: -20, maxX: 150 },
    { exposure: 1.3, toneMapMode: 'aces', rayCount: 15, showGhosts: true }
  );
  assert.equal(okAces, true);
  assert.equal(compositeOp, 'lighter');
  assert.ok(strokeCalls >= 2, 'Fallback Canvas2D should draw bloom + core ray passes');

  const okReinhard = noCanvas.renderFallbackCanvas2D(
    mockCtx,
    trace,
    { offsetX: 100, offsetY: 200, scale: 5, minX: -20, maxX: 150 },
    { exposure: 0.8, toneMapMode: 'reinhard', rayCount: 15, showGhosts: false }
  );
  assert.equal(okReinhard, true);
});

test('M10: 3D vector Snell law preserves unit length |d\'|=1, coplanarity, vector invariant, and 3D TIR', () => {
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (v) => Math.hypot(v[0], v[1], v[2]);

  const n1 = 1.0;
  const n2 = refractiveIndex('N-LASF9', FRAUNHOFER.d); // ~1.85025

  // Test arbitrary skew 3D ray directions against tilted 3D surface normals
  const cases = [
    { d: [0.82, 0.41, -0.39], n: [-0.95, 0.22, 0.22] },
    { d: [0.65, -0.55, 0.52], n: [-0.88, -0.34, 0.33] },
    { d: [0.99, 0.10, 0.10], n: [-1.0, 0.0, 0.0] },
    { d: [0.50, 0.60, 0.62], n: [-0.72, 0.48, -0.50] },
  ];

  for (const { d, n } of cases) {
    const dLen = norm(d);
    const nLen = norm(n);
    const du = d.map((v) => v / dLen);
    const nu = n.map((v) => v / nLen);

    const res = snellRefract3D(du[0], du[1], du[2], nu[0], nu[1], nu[2], n1, n2);
    assert.equal(res.tir, false, 'Air -> glass must refract without TIR');

    const t = [res.tx, res.ty, res.tz];
    const r = [res.rx, res.ry, res.rz];

    // 1. Unit length invariance |t| = 1 and |r| = 1
    assert.ok(Math.abs(norm(t) - 1) < 1e-12, `Transmitted |t|=${norm(t)} != 1`);
    assert.ok(Math.abs(norm(r) - 1) < 1e-12, `Reflected |r|=${norm(r)} != 1`);

    // 2. Coplanarity: t · (d x n) = 0 and r · (d x n) = 0
    const planeNormal = cross(du, nu);
    assert.ok(Math.abs(dot(t, planeNormal)) < 1e-12, `Transmitted ray not coplanar: ${dot(t, planeNormal)}`);
    assert.ok(Math.abs(dot(r, planeNormal)) < 1e-12, `Reflected ray not coplanar: ${dot(r, planeNormal)}`);

    // 3. Exact 3D vector Snell invariant: n1 * |d x n| = n2 * |t x n|
    const sinI = norm(cross(du, nu));
    const sinT = norm(cross(t, nu));
    assert.ok(
      Math.abs(n1 * sinI - n2 * sinT) < 1e-12,
      `3D Snell violation: n1*sinI=${n1 * sinI} vs n2*sinT=${n2 * sinT}`
    );
  }

  // 4. 3D Total Internal Reflection from dense flint -> air above critical angle
  const dSkew = [0.42, 0.64, 0.64];
  const dSkewU = dSkew.map((v) => v / norm(dSkew));
  const tirRes = snellRefract3D(dSkewU[0], dSkewU[1], dSkewU[2], -1, 0, 0, n2, n1);
  assert.equal(tirRes.tir, true, 'Steep glass -> air 3D skew ray must trigger TIR');
  const rTir = [tirRes.rx, tirRes.ry, tirRes.rz];
  assert.ok(Math.abs(norm(rTir) - 1) < 1e-12, 'TIR reflected vector must be unit length');
  assert.ok(Math.abs(dot(rTir, cross(dSkewU, [-1, 0, 0]))) < 1e-12, 'TIR reflected ray must be coplanar');
});

test('M10: On-axis 3D hexapolar spot diagram exhibits exact rotational symmetry (RMS_T == RMS_S, MTF_T == MTF_S)', () => {
  // Verify hexapolar pupil grid structure: 1 + 3*R*(R+1)
  const pupil5 = generateHexapolarPupil(5);
  assert.equal(pupil5.length, 1 + 3 * 5 * 6);
  let sumU = 0, sumV = 0;
  for (const p of pupil5) { sumU += p.u; sumV += p.v; }
  assert.ok(Math.abs(sumU) < 1e-12 && Math.abs(sumV) < 1e-12, 'Hexapolar pupil must be centered at (0,0)');

  for (const presetId of ['double-gauss', 'petzval', 'achromat']) {
    const preset = PRESETS.find((p) => p.id === presetId);
    const spot0 = trace3DSpotDiagram(preset.elements, {
      fieldAngleDeg: 0,
      sensorX: preset.sensorX,
      rings: 5,
      source: preset.source,
    });

    assert.ok(spot0.hits.length >= 200, `${presetId} 0deg should deliver full 3D hexapolar spot hits`);
    assert.ok(Math.abs(spot0.centroidY) < 1e-9, `${presetId} on-axis centroidY=${spot0.centroidY} != 0`);
    assert.ok(Math.abs(spot0.centroidZ) < 1e-9, `${presetId} on-axis centroidZ=${spot0.centroidZ} != 0`);
    assert.ok(
      Math.abs(spot0.rmsT - spot0.rmsS) < 1e-9,
      `${presetId} on-axis rotational symmetry broken: rmsT=${spot0.rmsT} vs rmsS=${spot0.rmsS}`
    );
    assert.ok(
      Math.abs(spot0.mtf50T - spot0.mtf50S) < 0.05,
      `${presetId} on-axis T/S MTF must match within 0.05 lp/mm: mtf50T=${spot0.mtf50T} vs mtf50S=${spot0.mtf50S}`
    );
  }
});

test('M10: Off-axis tangential vs. sagittal astigmatic focus separation on Double-Gauss & Petzval and cylindrical anamorphic power', () => {
  for (const presetId of ['double-gauss', 'petzval']) {
    const preset = PRESETS.find((p) => p.id === presetId);
    const fc = computeFieldCurvatureAstigmatism(preset.elements, {
      maxFieldDeg: 14,
      steps: 8,
      source: preset.source,
    });

    assert.equal(fc.valid, true, `${presetId} field curvature must be valid`);
    assert.equal(fc.points.length, 8);

    // At 0 deg on-axis, tangential and sagittal foci must coincide
    const p0 = fc.points[0];
    assert.equal(p0.fieldAngleDeg, 0);
    assert.ok(Math.abs(p0.astigmatismMm) < 1e-5, `${presetId} on-axis astigmatism must vanish, got ${p0.astigmatismMm}`);

    // At 14 deg off-axis, T and S foci must genuinely separate
    const p14 = fc.points[fc.points.length - 1];
    assert.equal(p14.fieldAngleDeg, 14);
    assert.ok(
      Math.abs(p14.astigmatismMm) > 1.0,
      `${presetId} at 14deg expected substantial T-S astigmatism > 1.0mm, got ${p14.astigmatismMm.toFixed(3)}mm`
    );
    assert.ok(Number.isFinite(p14.shiftPetzval), `${presetId} Petzval surface shift must be finite`);
  }

  // Petzval portrait lens has negative Petzval curvature (inward-curving field)
  const petzvalPreset = PRESETS.find((p) => p.id === 'petzval');
  const cPetzval = computePetzvalCurvature(petzvalPreset.elements);
  assert.ok(cPetzval < 0, `Petzval positive lens must have inward Petzval curvature c_P < 0, got ${cPetzval}`);

  // 2x Anamorphic cylindrical lenses break on-axis T/S symmetry due to cylindrical y-power
  const anamorphic = PRESETS.find((p) => p.id === 'anamorphic');
  const spotAn = trace3DSpotDiagram(anamorphic.elements, {
    fieldAngleDeg: 0,
    sensorX: anamorphic.sensorX,
    rings: 4,
    source: anamorphic.source,
  });
  assert.ok(
    Math.abs(spotAn.rmsT - spotAn.rmsS) > 0.5,
    `Anamorphic cylindrical stack must separate T/S spot spread on-axis: rmsT=${spotAn.rmsT} vs rmsS=${spotAn.rmsS}`
  );
});

test('M10: Cat\'s-eye mechanical vignetting fraction lies in [0, 1], increases off-axis, and polygonal iris matches exact N-gon geometry', () => {
  // Verify polygonal iris aperture geometry for 5..13 blades
  for (const blades of [5, 7, 9, 11, 13]) {
    const rIn = 10;
    assert.equal(isInsideIrisAperture(0, 0, rIn, blades), true);
    assert.equal(isInsideIrisAperture(rIn * 0.99, 0, rIn, blades), true);
    assert.equal(isInsideIrisAperture(rIn * 1.01, 0, rIn, blades), false);
    // Vertex lies at angle pi/blades with distance rIn / cos(pi/blades) > rIn
    const vertexAngle = Math.PI / blades;
    const midCornerR = rIn * (0.5 + 0.5 / Math.cos(vertexAngle));
    assert.equal(
      isInsideIrisAperture(midCornerR * Math.cos(vertexAngle), midCornerR * Math.sin(vertexAngle), rIn, blades),
      true,
      `${blades}-blade iris should admit point inside polygon corner`
    );
  }

  for (const presetId of ['double-gauss', 'petzval']) {
    const preset = PRESETS.find((p) => p.id === presetId);
    const analysis = analyze3DOpticalSystem(preset.elements, {
      sensorX: preset.sensorX,
      source: preset.source,
      fieldAngles: [0, 7, 14],
      rings: 4,
    });

    const v0 = analysis.spotsByField[0].vignettingFraction;
    const v7 = analysis.spotsByField[7].vignettingFraction;
    const v14 = analysis.spotsByField[14].vignettingFraction;

    for (const v of [v0, v7, v14]) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `${presetId} vignetting=${v} out of [0,1]`);
    }
    assert.ok(
      v14 > v7 && v7 > v0,
      `${presetId} cat's-eye mechanical vignetting must grow with field angle: 0°=${v0.toFixed(3)}, 7°=${v7.toFixed(3)}, 14°=${v14.toFixed(3)}`
    );
  }
});

test('M10: Zero NaN/Infinity across full 3D skew-ray spot, field curvature, T/S MTF, and 3D skew fan on all 5 presets', () => {
  for (const preset of PRESETS) {
    const res = analyze3DOpticalSystem(preset.elements, {
      sensorX: preset.sensorX,
      source: preset.source,
      fieldAngles: [0, 7, 14],
      activeFieldDeg: 7,
      rings: 4,
      includeSkewFan: true,
    });

    for (const ang of [0, 7, 14]) {
      const spot = res.spotsByField[ang];
      assert.ok(spot, `${preset.id} missing spot at ${ang}deg`);
      assert.ok(
        Number.isFinite(spot.vignettingFraction) && spot.vignettingFraction >= 0 && spot.vignettingFraction <= 1,
        `${preset.id} ${ang}deg vignetting out of [0,1]`
      );
      assert.ok(
        Number.isFinite(spot.rmsT) && Number.isFinite(spot.rmsS) && Number.isFinite(spot.rmsRadiusMm),
        `${preset.id} ${ang}deg non-finite RMS`
      );
      assert.ok(
        Number.isFinite(spot.mtf50T) && Number.isFinite(spot.mtf50S) && spot.mtf50T >= 0 && spot.mtf50S >= 0,
        `${preset.id} ${ang}deg non-finite MTF50`
      );

      for (const hit of spot.hits) {
        assert.ok(
          Number.isFinite(hit.x) && Number.isFinite(hit.y) && Number.isFinite(hit.z) &&
          Number.isFinite(hit.intensity) && Number.isFinite(hit.wavelength),
          `${preset.id} ${ang}deg non-finite 3D spot hit`
        );
      }

      for (const m of spot.mtfCurve) {
        assert.ok(
          Number.isFinite(m.mtfT) && m.mtfT >= 0 && m.mtfT <= 1.0001 &&
          Number.isFinite(m.mtfS) && m.mtfS >= 0 && m.mtfS <= 1.0001 &&
          Number.isFinite(m.diffMtf),
          `${preset.id} ${ang}deg invalid T/S MTF point`
        );
      }
    }

    for (const pt of res.fieldCurvature.points) {
      assert.ok(
        Number.isFinite(pt.xT) && Number.isFinite(pt.xS) && Number.isFinite(pt.xPetzval) &&
        Number.isFinite(pt.shiftT) && Number.isFinite(pt.shiftS) && Number.isFinite(pt.shiftPetzval) &&
        Number.isFinite(pt.astigmatismMm) && pt.vignettingFraction >= 0 && pt.vignettingFraction <= 1,
        `${preset.id} non-finite field curvature point`
      );
    }

    assert.ok(res.skewFan && res.skewFan.segments.length > 0, `${preset.id} should produce 3D skew fan segments`);
    for (const seg of res.skewFan.segments) {
      assert.ok(
        Number.isFinite(seg.x1) && Number.isFinite(seg.y1) && Number.isFinite(seg.z1) &&
        Number.isFinite(seg.x2) && Number.isFinite(seg.y2) && Number.isFinite(seg.z2) &&
        Number.isFinite(seg.intensity),
        `${preset.id} non-finite 3D skew fan segment`
      );
    }
  }
});

test('M11: ISO 10110 even-order asphere sag & analytical dz/dr match finite differences to < 1e-7 and BFS departure vanishes for pure sphere', () => {
  const cases = [
    // Curved prolate asphere with A4, A6, A8, A10
    { R: 45, k: -0.65, asph: { a4: -3.2e-6, a6: 1.4e-9, a8: -4.5e-13, a10: 2.1e-16 }, rMax: 18 },
    // Curved oblate meniscus with negative R
    { R: -60, k: 0.42, asph: { a4: 2.7e-6, a6: -8.5e-10, a8: 3.0e-13, a10: -1.5e-16 }, rMax: 18 },
    // Hyperbolic fast surface (k < -1)
    { R: 32, k: -1.85, asph: { a4: 1.8e-6, a6: 2.2e-9, a8: -1.1e-12, a10: 6.0e-16 }, rMax: 16 },
    // Plano-base Schmidt corrector plate (c = 0, pure polynomial terms)
    { R: 0, k: 0, asph: { a4: -4.5e-6, a6: 2.0e-9, a8: -5.0e-13, a10: 1.2e-16 }, rMax: 20 },
  ];

  const h = 1e-5;
  for (const tc of cases) {
    // Check even symmetry z(-r) == z(r) and odd slope dz/dr(-r) == -dz/dr(r)
    assert.equal(surfaceSag(tc.R, 0, tc.k, tc.asph), 0, 'Vertex sag z(0) must be 0');
    assert.equal(surfaceSagDerivative(tc.R, 0, tc.k, tc.asph), 0, 'Vertex slope dz/dr(0) must be 0');

    for (const r of [0.5, 3.2, 7.8, 12.4, tc.rMax]) {
      const zPos = surfaceSag(tc.R, r, tc.k, tc.asph);
      const zNeg = surfaceSag(tc.R, -r, tc.k, tc.asph);
      assert.ok(Math.abs(zPos - zNeg) < 1e-14, 'Even asphere sag must satisfy z(-r) = z(r)');

      // Direct ISO 10110 formula verification
      const c = tc.R ? 1 / tc.R : 0;
      const expectedConic = c ? (c * r * r) / (1 + Math.sqrt(1 - (1 + tc.k) * c * c * r * r)) : 0;
      const expectedPoly =
        tc.asph.a4 * Math.pow(r, 4) +
        tc.asph.a6 * Math.pow(r, 6) +
        tc.asph.a8 * Math.pow(r, 8) +
        tc.asph.a10 * Math.pow(r, 10);
      assert.ok(Math.abs(zPos - (expectedConic + expectedPoly)) < 1e-13, 'Sag must match ISO 10110 formula exactly');

      // Central finite-difference derivative check (< 1e-7)
      const numSlope = (surfaceSag(tc.R, r + h, tc.k, tc.asph) - surfaceSag(tc.R, r - h, tc.k, tc.asph)) / (2 * h);
      const anaSlope = surfaceSagDerivative(tc.R, r, tc.k, tc.asph);
      assert.ok(
        Math.abs(anaSlope - numSlope) < 1e-7,
        `Analytical dz/dr=${anaSlope} vs finite-diff=${numSlope} at R=${tc.R}, r=${r}`
      );
      assert.ok(
        Math.abs(surfaceSagDerivative(tc.R, -r, tc.k, tc.asph) + anaSlope) < 1e-14,
        'Slope must satisfy dz/dy(-r) = -dz/dy(r)'
      );
    }

    // Best-fit sphere departure endpoints must be exactly 0 at r = 0 and r = halfAperture
    const dep = computeAsphericDeparture(tc.R, tc.k, tc.asph, tc.rMax, 40);
    assert.ok(Math.abs(dep.points[0].deltaBfsUm) < 1e-9, 'BFS departure at r=0 must be 0');
    assert.ok(Math.abs(dep.points[dep.points.length - 1].deltaBfsUm) < 1e-6, 'BFS departure at rim must be 0');
    assert.ok(dep.maxAbsDepartureUm > 1.0, 'Non-spherical surface must have measurable BFS departure');
  }

  // Pure sphere must produce zero BFS departure everywhere (< 1e-9 um)
  const sphereDep = computeAsphericDeparture(55, 0, null, 18, 40);
  assert.ok(sphereDep.maxAbsDepartureUm < 1e-9, `Pure sphere BFS departure must be ~0, got ${sphereDep.maxAbsDepartureUm}`);
  assert.ok(Math.abs(sphereDep.bfsRadius - 55) < 1e-9, `Pure sphere BFS radius must equal R=55, got ${sphereDep.bfsRadius}`);
});

test('M11: Exact Newton-Raphson ray-asphere intersection converges to residual < 1e-8 mm with exact normals in both 2D and 3D skew tracers', () => {
  const xv = 25.0;
  const R = 42.0;
  const k = -0.58;
  const asph = { a4: -4.1e-6, a6: 1.9e-9, a8: -6.2e-13, a10: 2.5e-16 };
  const halfAperture = 20.0;

  // 1. 2D meridional oblique & marginal rays (including plano-base asphere)
  const rays2D = [
    { ox: -20, oy: 0.0, dx: 1, dy: 0 },
    { ox: -20, oy: 8.5, dx: 1, dy: 0 },
    { ox: -20, oy: -15.2, dx: 0.985, dy: 0.172 },
    { ox: -15, oy: 17.5, dx: 0.96, dy: -0.28 },
    { ox: 80, oy: 11.3, dx: -0.97, dy: -0.243 }, // backward ghost ray
  ];

  for (const cfg of [{ R, k, asph }, { R: 0, k: 0, asph }]) {
    for (const ray of rays2D) {
      const dLen = Math.hypot(ray.dx, ray.dy);
      const dx = ray.dx / dLen;
      const dy = ray.dy / dLen;
      const hit = intersectConic(ray.ox, ray.oy, dx, dy, xv, 0, cfg.R, cfg.k, halfAperture, cfg.asph);
      assert.ok(hit, `2D Newton-Raphson failed to hit surface R=${cfg.R} for ray oy=${ray.oy}`);

      const exactX = xv + surfaceSag(cfg.R, hit.y, cfg.k, cfg.asph);
      const residual = Math.abs(hit.x - exactX);
      assert.ok(residual < 1e-8, `2D ray-asphere residual=${residual} mm must be < 1e-8 mm`);

      // Verify exact unit normal orthogonality to analytical surface tangent (dz/dy, 1)
      assert.ok(Math.abs(Math.hypot(hit.nx, hit.ny) - 1) < 1e-12, '2D normal must be unit length');
      const dzdy = surfaceSagDerivative(cfg.R, hit.y, cfg.k, cfg.asph);
      const tangentDotNormal = dzdy * hit.nx + 1 * hit.ny;
      assert.ok(
        Math.abs(tangentDotNormal) < 1e-10,
        `2D normal not orthogonal to analytical tangent: dot=${tangentDotNormal}`
      );
    }
  }

  // 2. 3D skew rays on rotationally symmetric even-asphere AND cylindrical even-asphere
  const surf3D = {
    kind: 'conic3d',
    xv,
    y0: 0,
    z0: 0,
    r: R,
    k,
    asph,
    halfAperture,
  };
  const rays3D = [
    { ox: -20, oy: 0, oz: 0, dx: 1, dy: 0, dz: 0 },
    { ox: -20, oy: 9.2, oz: 7.4, dx: 0.98, dy: -0.12, dz: 0.158 },
    { ox: -20, oy: -11.5, oz: 12.1, dx: 0.96, dy: 0.21, dz: -0.184 },
    { ox: -20, oy: 4.0, oz: -16.2, dx: 0.99, dy: 0.08, dz: 0.116 },
    { ox: 85, oy: -8.0, oz: 9.5, dx: -0.97, dy: 0.16, dz: -0.183 },
  ];

  for (const ray of rays3D) {
    const dLen = Math.hypot(ray.dx, ray.dy, ray.dz);
    const dx = ray.dx / dLen;
    const dy = ray.dy / dLen;
    const dz = ray.dz / dLen;
    const hit = intersectSurface3D(ray.ox, ray.oy, ray.oz, dx, dy, dz, surf3D);
    assert.ok(hit, `3D Newton-Raphson failed to hit asphere for skew ray (${ray.oy}, ${ray.oz})`);

    const rho = Math.hypot(hit.y, hit.z);
    const exactX = xv + surfaceSag(R, rho, k, asph);
    const residual = Math.abs(hit.x - exactX);
    assert.ok(residual < 1e-8, `3D skew ray-asphere residual=${residual} mm must be < 1e-8 mm`);

    // Verify 3D unit normal & exact orthogonality to both partial surface tangents
    assert.ok(Math.abs(Math.hypot(hit.nx, hit.ny, hit.nz) - 1) < 1e-12, '3D normal must be unit length');
    const dzdr = surfaceSagDerivative(R, rho, k, asph);
    const dzdy = rho > 1e-12 ? dzdr * (hit.y / rho) : 0;
    const dzdz = rho > 1e-12 ? dzdr * (hit.z / rho) : 0;
    assert.ok(Math.abs(dzdy * hit.nx + hit.ny) < 1e-10, '3D normal must be orthogonal to y-tangent');
    assert.ok(Math.abs(dzdz * hit.nx + hit.nz) < 1e-10, '3D normal must be orthogonal to z-tangent');
  }

  // Cylindrical even-asphere 3D check
  const cylSurf3D = { kind: 'cylindrical3d', cylAxis: 'y', xv, y0: 0, z0: 0, r: R, k, asph, halfAperture };
  const cylHit = intersectSurface3D(-20, 11.0, 8.0, 0.985, -0.12, 0.123, cylSurf3D);
  assert.ok(cylHit, '3D cylindrical even-asphere must intersect');
  const cylResidual = Math.abs(cylHit.x - (xv + surfaceSag(R, cylHit.y, k, asph)));
  assert.ok(cylResidual < 1e-8, `3D cylindrical even-asphere residual=${cylResidual} mm must be < 1e-8 mm`);
  assert.ok(Math.abs(cylHit.nz) < 1e-12, 'Y-cylindrical normal must have nz = 0');
});

test('M11: Zero polynomial coefficients (A4=A6=A8=A10=0) reproduce exact spherical/conic focus in both 2D and 3D tracers', () => {
  const baseLens = {
    id: 'conic-ref',
    type: 'lens',
    name: 'Conic Reference Singlet',
    x: 30,
    r1: 48,
    r2: -56,
    k1: -0.45,
    k2: 0.15,
    thickness: 8.5,
    diameter: 38,
    glass: 'N-LASF9',
    coating: 'mgf2',
  };
  const zeroPolyLens = {
    ...baseLens,
    asph1: { a4: 0, a6: 0, a8: 0, a10: 0 },
    asph2: { a4: 0, a6: 0, a8: 0, a10: 0 },
  };
  // Also test tiny epsilon polynomial (1e-18) forced through Newton-Raphson path to confirm Newton == quadratic
  const epsPolyLens = {
    ...baseLens,
    asph1: { a4: 1e-22, a6: 0, a8: 0, a10: 0 },
    asph2: { a4: 1e-22, a6: 0, a8: 0, a10: 0 },
  };

  const abcd = computeParaxialABCD([baseLens], FRAUNHOFER.d, 30);
  const src = { type: 'collimated', x: -20, y: 0, angleDeg: 0, beamHeight: 30, rayCount: 15, wavelengthCount: 5 };

  const trBase = traceOpticalSystem([baseLens], src, { sensorX: abcd.focalX, traceGhosts: false });
  const trZero = traceOpticalSystem([zeroPolyLens], src, { sensorX: abcd.focalX, traceGhosts: false });
  const trEps = traceOpticalSystem([epsPolyLens], src, { sensorX: abcd.focalX, traceGhosts: false });

  assert.equal(trBase.sensorHits.length, trZero.sensorHits.length);
  assert.equal(trBase.sensorHits.length, trEps.sensorHits.length);
  for (let i = 0; i < trBase.sensorHits.length; i++) {
    assert.ok(Math.abs(trBase.sensorHits[i].y - trZero.sensorHits[i].y) < 1e-12);
    assert.ok(Math.abs(trBase.sensorHits[i].y - trEps.sensorHits[i].y) < 1e-8);
  }

  // 3D skew-ray spot comparison
  const spotBase = trace3DSpotDiagram([baseLens], { fieldAngleDeg: 7, sensorX: abcd.focalX, rings: 3, source: src });
  const spotZero = trace3DSpotDiagram([zeroPolyLens], { fieldAngleDeg: 7, sensorX: abcd.focalX, rings: 3, source: src });
  const spotEps = trace3DSpotDiagram([epsPolyLens], { fieldAngleDeg: 7, sensorX: abcd.focalX, rings: 3, source: src });

  assert.equal(spotBase.hits.length, spotZero.hits.length);
  assert.ok(Math.abs(spotBase.rmsRadiusMm - spotZero.rmsRadiusMm) < 1e-12);
  assert.ok(Math.abs(spotBase.rmsRadiusMm - spotEps.rmsRadiusMm) < 1e-7);
});

test('M11: Even-asphere A4 / Auto-k/A4 correction reduces marginal spherical aberration RMS spot radius by > 50% on a fast singlet', () => {
  // Fast f/1.4 N-BK7 spherical singlet with pronounced marginal spherical aberration caustics
  const sphericalSinglet = [{
    id: 'fast-singlet',
    type: 'lens',
    name: 'Fast f/1.4 Spherical Singlet',
    x: 30,
    r1: 48,
    r2: -48,
    k1: 0,
    k2: 0,
    thickness: 9.0,
    diameter: 38,
    glass: 'N-BK7',
    coating: 'mgf2',
  }];

  const abcd = computeParaxialABCD(sphericalSinglet, FRAUNHOFER.d, 34);
  assert.ok(abcd.valid && abcd.fNumber < 1.8, `Expected fast singlet f/# < 1.8, got f/${abcd.fNumber}`);

  const monoSrc = {
    type: 'collimated',
    x: -22,
    y: 0,
    angleDeg: 0,
    beamHeight: 32,
    rayCount: 25,
    wavelengthCount: 3,
  };

  // Measure baseline monochromatic spherical aberration at paraxial focal plane in both 2D and 3D
  const spot3DBefore = trace3DSpotDiagram(sphericalSinglet, {
    fieldAngleDeg: 0,
    sensorX: abcd.focalX,
    rings: 5,
    wavelengths: [FRAUNHOFER.d],
    source: monoSrc,
  });
  assert.ok(
    spot3DBefore.rmsRadiusMm > 0.8,
    `Fast spherical singlet should exhibit substantial SA > 0.8mm, got ${spot3DBefore.rmsRadiusMm.toFixed(3)}mm`
  );

  // 1. Test 1-click Auto-k/A4 optimizer on Front surface S1
  const opt = optimizeSurfaceAsphereForSA(sphericalSinglet, 'fast-singlet', 1, {
    beamHeight: 32,
    sourceX: -22,
  });
  assert.equal(opt.ok, true, `Auto-k/A4 optimizer failed: ${opt.reason}`);
  assert.ok(opt.reductionPct > 90, `Expected >90% SA reduction, got ${opt.reductionPct.toFixed(1)}%`);

  const asphericSinglet = [{
    ...sphericalSinglet[0],
    k1: opt.k,
    asph1: { a4: opt.a4, a6: opt.a6, a8: opt.a8, a10: opt.a10 },
  }];

  const spot3DAfter = trace3DSpotDiagram(asphericSinglet, {
    fieldAngleDeg: 0,
    sensorX: abcd.focalX,
    rings: 5,
    wavelengths: [FRAUNHOFER.d],
    source: monoSrc,
  });
  assert.ok(
    spot3DAfter.rmsRadiusMm < spot3DBefore.rmsRadiusMm * 0.1,
    `Auto-k/A4 must collapse 3D RMS spot by >90%: before=${spot3DBefore.rmsRadiusMm.toFixed(4)}mm -> after=${spot3DAfter.rmsRadiusMm.toFixed(4)}mm`
  );

  // Also verify 2D meridional monochromatic RMS spot collapses cleanly
  const surfsBefore = compileOpticalSystem(sphericalSinglet);
  const surfsAfter = compileOpticalSystem(asphericSinglet);
  const measure2DRms = (surfs) => {
    let s2 = 0, cnt = 0;
    for (let i = -8; i <= 8; i++) {
      const oy = (i / 8) * 15.5;
      const r = traceSingleRay(
        { ox: -22, oy, dx: 1, dy: 0, wavelength: FRAUNHOFER.d, intensity: 1.0 },
        surfs,
        { sensorX: abcd.focalX, traceGhosts: false }
      );
      if (r.sensorHits.length > 0) {
        s2 += r.sensorHits[0].y * r.sensorHits[0].y;
        cnt++;
      }
    }
    return Math.sqrt(s2 / Math.max(1, cnt));
  };
  const rms2DBefore = measure2DRms(surfsBefore);
  const rms2DAfter = measure2DRms(surfsAfter);
  assert.ok(
    rms2DAfter < rms2DBefore * 0.1,
    `Auto-k/A4 must collapse 2D meridional RMS spot by >90%: ${rms2DBefore.toFixed(4)}mm -> ${rms2DAfter.toFixed(4)}mm`
  );

  // 2. Also verify pure polynomial A4 correction alone (with k = 0) reduces RMS spot by > 50%
  const planoSinglet = [{
    id: 'plano-fast',
    type: 'lens',
    name: 'Fast Plano-Convex Singlet',
    x: 30,
    r1: 28,
    r2: 0, // flat rear surface (c2 = 0 -> conic k2 has zero effect; pure A4/A6 Schmidt correction!)
    k1: 0,
    k2: 0,
    thickness: 9.0,
    diameter: 32,
    glass: 'N-BK7',
    coating: 'mgf2',
  }];
  const abcdPlano = computeParaxialABCD(planoSinglet, FRAUNHOFER.d, 26);
  const planoBefore = trace3DSpotDiagram(planoSinglet, {
    fieldAngleDeg: 0,
    sensorX: abcdPlano.focalX,
    rings: 4,
    wavelengths: [FRAUNHOFER.d],
    source: { ...monoSrc, beamHeight: 26 },
  });
  const optPlano = optimizeSurfaceAsphereForSA(planoSinglet, 'plano-fast', 2, {
    beamHeight: 26,
    sourceX: -22,
  });
  assert.equal(optPlano.ok, true, 'Plano-surface pure A4/A6 optimization must succeed');
  assert.equal(optPlano.k, 0, 'Plano surface optimization keeps k=0 and uses A4/A6');
  assert.ok(Math.abs(optPlano.a4) > 1e-7, 'Plano surface must solve non-zero A4');

  const planoA4Only = [{
    ...planoSinglet[0],
    asph2: { a4: optPlano.a4, a6: 0, a8: 0, a10: 0 },
  }];
  const planoAfterA4 = trace3DSpotDiagram(planoA4Only, {
    fieldAngleDeg: 0,
    sensorX: abcdPlano.focalX,
    rings: 4,
    wavelengths: [FRAUNHOFER.d],
    source: { ...monoSrc, beamHeight: 26 },
  });
  assert.ok(
    planoAfterA4.rmsRadiusMm < planoBefore.rmsRadiusMm * 0.5,
    `Pure even-asphere A4 correction must reduce fast singlet RMS spot by >50%: before=${planoBefore.rmsRadiusMm.toFixed(4)}mm -> after=${planoAfterA4.rmsRadiusMm.toFixed(4)}mm`
  );
});

test('M12: Damped normal equation solver solves SPD systems via exact Cholesky and falls back to Gaussian elimination', () => {
  // 4x4 symmetric positive definite matrix A = L * L^T
  const A = [
    [6, 2, 1, 0.5],
    [2, 5, 1.5, 1],
    [1, 1.5, 4, 0.5],
    [0.5, 1, 0.5, 3],
  ];
  const xTrue = [1.5, -2.25, 0.75, 3.0];
  const b = A.map((row) => row.reduce((sum, aij, j) => sum + aij * xTrue[j], 0));

  const res = solveDampedNormalEquations(A, b);
  assert.ok(res && res.x.length === 4, 'Cholesky solver must return 4-vector solution');
  assert.equal(res.method, 'cholesky', 'SPD matrix must solve via Cholesky decomposition');
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(res.x[i] - xTrue[i]) < 1e-11, `Component ${i} mismatch: ${res.x[i]} vs ${xTrue[i]}`);
  }

  // Indefinite non-singular matrix must transparently fall back to Gaussian partial pivoting
  const B = [
    [1, 3, 2],
    [3, 1, -1],
    [2, -1, 4],
  ];
  const yTrue = [-1.0, 2.0, 0.5];
  const rhs = B.map((row) => row.reduce((sum, v, j) => sum + v * yTrue[j], 0));
  const resG = solveDampedNormalEquations(B, rhs);
  assert.ok(resG && resG.method === 'gaussian', 'Indefinite matrix should fall back to Gaussian elimination');
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(resG.x[i] - yTrue[i]) < 1e-11, `Gaussian component ${i} mismatch`);
  }
});

test('M12: DLS optimizer reduces merit monotonically on detuned Double-Gauss & Crown-Flint doublet while preserving EFL (<5%) and non-overlapping physical spacing', () => {
  // 1. Detuned Double-Gauss (perturbed curvatures, rear element position & defocused sensor)
  const dg = getPresetById('double-gauss');
  const dgTargetEfl = computeParaxialABCD(dg.elements, FRAUNHOFER.d, dg.source.beamHeight).efl;
  dg.elements[0].r1 = 44.0;
  dg.elements[1].r2 = 40.0;
  dg.elements[3].r3 = -28.0;
  dg.elements[4].r2 = -42.0;
  dg.elements[4].x = 74.0;

  const resDG = optimizeOpticalSystem(dg.elements, {
    preset: 'achromat',
    sensorX: dg.sensorX + 5.0,
    source: dg.source,
    targetEfl: dgTargetEfl,
    maxIterations: 24,
  });

  assert.equal(resDG.ok, true, `Detuned Double-Gauss DLS failed: ${resDG.reason}`);
  assert.ok(resDG.history.length >= 4, 'Expected multiple DLS iterations');

  // Monotonic merit decrease at every single iteration + zero NaN/Infinity
  for (let i = 0; i < resDG.history.length; i++) {
    const h = resDG.history[i];
    assert.ok(
      Number.isFinite(h.merit) && Number.isFinite(h.rmsCombinedMm) &&
      Number.isFinite(h.lcaMm) && Number.isFinite(h.eflMm) && Number.isFinite(h.sensorX),
      `Non-finite telemetry at DG iter ${i}`
    );
    if (i > 0) {
      assert.ok(
        h.merit <= resDG.history[i - 1].merit + 1e-12,
        `DG merit must decrease monotonically: iter ${i - 1}=${resDG.history[i - 1].merit} -> iter ${i}=${h.merit}`
      );
    }
  }

  assert.ok(resDG.meritDropPct > 90, `Expected >90% DG merit drop, got ${resDG.meritDropPct.toFixed(1)}%`);
  assert.ok(resDG.spotDropPct > 50, `Expected >50% DG RMS spot reduction, got ${resDG.spotDropPct.toFixed(1)}%`);

  const dgEflErrPct = (Math.abs(resDG.final.eflMm - dgTargetEfl) / Math.abs(dgTargetEfl)) * 100;
  assert.ok(dgEflErrPct < 5.0, `DG target EFL must stay within 5%, got ${dgEflErrPct.toFixed(2)}%`);

  const dgPhys = evaluatePhysicalConstraints(resDG.elements, resDG.sensorX);
  assert.ok(dgPhys.minAirGap > 0.25, `DG elements must not overlap: minAirGap=${dgPhys.minAirGap.toFixed(3)}mm`);
  assert.ok(dgPhys.minEdgeThickness > 0.35, `DG glass edges must stay positive: minEdge=${dgPhys.minEdgeThickness.toFixed(3)}mm`);
  assert.ok(dgPhys.bflClearance > 0.5, `DG sensor must remain behind last lens: bfl=${dgPhys.bflClearance.toFixed(3)}mm`);

  // 2. Detuned Fraunhofer Crown-Flint Achromat Doublet (strong chromatic + spherical aberration)
  const ac = getPresetById('achromat');
  ac.elements[0].r1 = 76.0;
  ac.elements[0].r2 = -42.0;
  ac.elements[0].r3 = -92.0;
  const acTargetEfl = computeParaxialABCD(ac.elements, FRAUNHOFER.d, ac.source.beamHeight).efl;

  const resAC = optimizeOpticalSystem(ac.elements, {
    preset: 'achromat',
    sensorX: ac.sensorX,
    source: ac.source,
    targetEfl: acTargetEfl,
    maxIterations: 24,
  });

  assert.equal(resAC.ok, true, `Detuned Achromat Doublet DLS failed: ${resAC.reason}`);
  for (let i = 1; i < resAC.history.length; i++) {
    assert.ok(
      resAC.history[i].merit <= resAC.history[i - 1].merit + 1e-12,
      `Doublet merit must decrease monotonically at iter ${i}`
    );
  }
  assert.ok(resAC.spotDropPct > 60, `Expected >60% doublet RMS spot reduction, got ${resAC.spotDropPct.toFixed(1)}%`);
  assert.ok(
    Math.abs(resAC.final.lcaMm) < Math.abs(resAC.initial.lcaMm) * 0.15,
    `Doublet LCA must collapse cleanly: ${resAC.initial.lcaMm.toFixed(3)}mm -> ${resAC.final.lcaMm.toFixed(3)}mm`
  );
  const acEflErrPct = (Math.abs(resAC.final.eflMm - acTargetEfl) / Math.abs(acTargetEfl)) * 100;
  assert.ok(acEflErrPct < 5.0, `Doublet EFL drift must be <5%, got ${acEflErrPct.toFixed(2)}%`);
  assert.ok(resAC.final.minEdgeThickness > 0.5 && resAC.final.minAirGap > 0.5, 'Doublet clearances must stay strictly positive');
});

test('M12: Wide-Field & Ultra-Compact DLS presets reduce aberrated Cooke triplet RMS spot by >30%, shorten Petzval TTL, and support asphere optimization', () => {
  // Deliberately aberrated 3-element air-spaced Cooke triplet (Wide-Field Sharpness)
  const cooke = [
    { id: 'c1', type: 'lens', name: 'Front Crown', x: 14, r1: 30, r2: 240, thickness: 6.5, diameter: 30, glass: 'N-BK7', coating: 'mgf2' },
    { id: 'c2', type: 'lens', name: 'Center Flint', x: 28, r1: -62, r2: 52, thickness: 3.2, diameter: 24, glass: 'F2', coating: 'mgf2' },
    { id: 'cs', type: 'aperture', name: 'Stop', x: 34, diameter: 22, outerDiameter: 48, blades: 9 },
    { id: 'c3', type: 'lens', name: 'Rear Crown', x: 46, r1: 200, r2: -34, thickness: 6.5, diameter: 30, glass: 'N-BK7', coating: 'mgf2' },
  ];
  const abcdC = computeParaxialABCD(cooke, FRAUNHOFER.d, 22);
  const resCooke = optimizeOpticalSystem(cooke, {
    preset: 'wide-field',
    sensorX: abcdC.focalX + 3.0,
    source: { x: -22, y: 0, beamHeight: 22 },
    targetEfl: abcdC.efl,
    maxIterations: 24,
  });

  assert.equal(resCooke.ok, true, `Cooke Wide-Field DLS failed: ${resCooke.reason}`);
  assert.ok(
    resCooke.spotDropPct > 30,
    `Cooke triplet combined RMS spot must drop >30%, got ${resCooke.spotDropPct.toFixed(1)}%`
  );
  assert.ok(
    resCooke.final.rmsOffAxisMm < resCooke.initial.rmsOffAxisMm * 0.65,
    `Cooke off-axis RMS spot must drop substantially: ${resCooke.initial.rmsOffAxisMm.toFixed(3)} -> ${resCooke.final.rmsOffAxisMm.toFixed(3)} mm`
  );
  const cookeEflErrPct = (Math.abs(resCooke.final.eflMm - abcdC.efl) / Math.abs(abcdC.efl)) * 100;
  assert.ok(cookeEflErrPct < 5.0, `Cooke EFL drift must be <5%, got ${cookeEflErrPct.toFixed(2)}%`);
  assert.ok(resCooke.final.minAirGap > 0.4 && resCooke.final.minEdgeThickness > 0.5, 'Cooke clearances must stay positive');

  // Verify independent 3D hexapolar spot check confirms >30% RMS spot reduction!
  const spot3DBefore = trace3DSpotDiagram(cooke, {
    fieldAngleDeg: 7,
    sensorX: abcdC.focalX + 3.0,
    rings: 4,
    source: { x: -22, y: 0, beamHeight: 22 },
  });
  const spot3DAfter = trace3DSpotDiagram(resCooke.elements, {
    fieldAngleDeg: 7,
    sensorX: resCooke.sensorX,
    rings: 4,
    source: { x: -22, y: 0, beamHeight: 22 },
  });
  assert.ok(
    spot3DAfter.rmsRadiusMm < spot3DBefore.rmsRadiusMm * 0.7,
    `Independent 3D 7° spot RMS must drop >30%: ${spot3DBefore.rmsRadiusMm.toFixed(4)} -> ${spot3DAfter.rmsRadiusMm.toFixed(4)} mm`
  );

  // Ultra-Compact preset on Petzval 85mm shortens Total Track Length while keeping EFL & sharpness
  const pz = getPresetById('petzval');
  const resPZ = optimizeOpticalSystem(pz.elements, {
    preset: 'ultra-compact',
    sensorX: pz.sensorX,
    source: pz.source,
    maxIterations: 20,
  });
  assert.equal(resPZ.ok, true, 'Petzval Ultra-Compact must succeed');
  assert.ok(
    resPZ.final.totalTrackMm < resPZ.initial.totalTrackMm - 2.0,
    `Ultra-Compact must shorten TTL: ${resPZ.initial.totalTrackMm.toFixed(1)} -> ${resPZ.final.totalTrackMm.toFixed(1)} mm`
  );
  assert.ok(resPZ.spotDropPct > 30, `Petzval Ultra-Compact spot drop must exceed 30%, got ${resPZ.spotDropPct.toFixed(1)}%`);
  const pzEflErrPct = (Math.abs(resPZ.final.eflMm - resPZ.targetEfl) / Math.abs(resPZ.targetEfl)) * 100;
  assert.ok(pzEflErrPct < 5.0, `Petzval EFL drift must stay <5%, got ${pzEflErrPct.toFixed(2)}%`);
  assert.ok(resPZ.final.minAirGap > 0.3 && resPZ.final.minEdgeThickness > 0.35, 'Petzval clearances must stay non-overlapping');
});

test('M12: Incremental DLS session steps deterministically, supports asphere variables, and handles all 5 presets with zero NaN/Infinity', () => {
  assert.ok(DLS_PRESETS.achromat && DLS_PRESETS['wide-field'] && DLS_PRESETS['ultra-compact']);

  // Incremental session step-through (mirrors live UI animation)
  const dg = getPresetById('double-gauss');
  dg.elements[0].r1 = 42.0;
  const session = createDLSOptimizerSession(dg.elements, {
    preset: 'achromat',
    sensorX: dg.sensorX + 3.0,
    source: dg.source,
    optimizeAspheres: true,
    maxIterations: 10,
  });
  assert.equal(session.ok, true, 'Incremental DLS session with aspheres must initialize');

  let steps = 0;
  while (!session.done && steps < 15) {
    const r = session.step();
    assert.equal(r.ok, true);
    steps++;
  }
  const sum = session.getSummary();
  assert.ok(sum.final.merit < sum.initial.merit, 'Incremental session must decrease merit');
  assert.ok(sum.spotDropPct > 30, `Incremental aspheric DLS spot drop expected >30%, got ${sum.spotDropPct.toFixed(1)}%`);

  // Verify zero NaN/Infinity across all 5 presets (including graceful rejection of non-lens Prism preset)
  for (const preset of PRESETS) {
    const res = optimizeOpticalSystem(preset.elements, {
      preset: 'achromat',
      sensorX: preset.sensorX,
      source: preset.source,
      maxIterations: 6,
    });
    if (preset.id === 'prism-jewel' || !preset.elements.some((e) => e.type === 'lens' || e.type === 'doublet')) {
      assert.equal(res.ok, false, `Non-lens preset ${preset.id} should gracefully report non-optimizable`);
      continue;
    }
    assert.equal(res.ok, true, `Preset ${preset.id} DLS failed: ${res.reason}`);
    assert.ok(Number.isFinite(res.sensorX) && Number.isFinite(res.final.merit) && Number.isFinite(res.final.eflMm));
    for (const el of res.elements) {
      assert.ok(Number.isFinite(el.x), `${preset.id} element ${el.id} has non-finite x`);
      if (el.r1 !== undefined) assert.ok(Number.isFinite(el.r1), `${preset.id} non-finite r1`);
      if (el.r2 !== undefined) assert.ok(Number.isFinite(el.r2), `${preset.id} non-finite r2`);
      if (el.r3 !== undefined) assert.ok(Number.isFinite(el.r3), `${preset.id} non-finite r3`);
    }
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// M13: Wave-Optics 2D Cooley-Tukey Radix-2 FFT Diffraction PSF & Airy Patterns
// ═══════════════════════════════════════════════════════════════════════════

test('M13: 2D Cooley-Tukey Radix-2 FFT satisfies Parseval energy conservation and inverse roundtrip accuracy < 1e-6', () => {
  for (const n of [64, 128]) {
    const n2 = n * n;
    const origRe = new Float64Array(n2);
    const origIm = new Float64Array(n2);
    let spaceEnergy = 0;

    // Deterministic non-symmetric complex 2D test signal
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const idx = y * n + x;
        const r = Math.sin(0.27 * x + 0.13 * y) * Math.exp(-((x - n * 0.43) ** 2 + (y - n * 0.58) ** 2) / (n * n * 0.08));
        const im = Math.cos(0.19 * x - 0.31 * y) * Math.exp(-((x - n * 0.52) ** 2 + (y - n * 0.41) ** 2) / (n * n * 0.1));
        origRe[idx] = r;
        origIm[idx] = im;
        spaceEnergy += r * r + im * im;
      }
    }

    const re = new Float64Array(origRe);
    const im = new Float64Array(origIm);
    fft2D(re, im, n, n, false);

    // Parseval's Theorem: sum |x[u,v]|^2 == (1 / N^2) * sum |X[kx,ky]|^2
    let freqEnergy = 0;
    for (let i = 0; i < n2; i++) {
      freqEnergy += re[i] * re[i] + im[i] * im[i];
    }
    const scaledFreqEnergy = freqEnergy / n2;
    const relEnergyErr = Math.abs(scaledFreqEnergy - spaceEnergy) / spaceEnergy;
    assert.ok(
      relEnergyErr < 1e-11,
      `N=${n} Parseval relative error ${relEnergyErr.toExponential(3)} exceeds 1e-11`
    );

    // Inverse 2D FFT roundtrip accuracy < 1e-6 (double precision achieves < 1e-12)
    fft2D(re, im, n, n, true);
    let maxErr = 0;
    for (let i = 0; i < n2; i++) {
      const err = Math.hypot(re[i] - origRe[i], im[i] - origIm[i]);
      if (err > maxErr) maxErr = err;
    }
    assert.ok(
      maxErr < 1e-6,
      `N=${n} inverse 2D FFT roundtrip error ${maxErr.toExponential(3)} exceeds 1e-6`
    );
    assert.ok(maxErr < 1e-12, `Expected double-precision roundtrip < 1e-12, got ${maxErr.toExponential(3)}`);
  }
});

test('M13: Zero-aberration circular pupil produces theoretical Airy first-null radius 1.22 λ f/#, Strehl ≈ 1.0, and diffraction-limited Wave MTF', () => {
  const cases = [
    { wavelengthNm: 550.0, fNumber: 4.0 },
    { wavelengthNm: 632.8, fNumber: 8.0 },
  ];

  for (const cfg of cases) {
    const res = computeMonochromaticDiffractionPSF({
      gridSize: 128,
      wavelengthNm: cfg.wavelengthNm,
      fNumber: cfg.fNumber,
      oversampling: 4.0,
      apertureShape: 'circle',
      measureFirstNull: true,
      computeMTF: true,
    });

    const expectedAiryUm = AIRY_FIRST_NULL_FACTOR * (cfg.wavelengthNm * 1e-3) * cfg.fNumber;
    assert.ok(
      Math.abs(res.airyRadiusUm - expectedAiryUm) < 1e-6,
      `Airy formula mismatch: ${res.airyRadiusUm} vs ${expectedAiryUm}`
    );
    assert.ok(
      Number.isFinite(res.measuredFirstNullUm),
      `Measured Airy first null must be finite for λ=${cfg.wavelengthNm}, f/${cfg.fNumber}`
    );
    const relNullErr = Math.abs(res.measuredFirstNullUm - expectedAiryUm) / expectedAiryUm;
    assert.ok(
      relNullErr < 0.06,
      `Airy first null mismatch (${(relNullErr * 100).toFixed(2)}%): measured ${res.measuredFirstNullUm.toFixed(3)} μm vs theory ${expectedAiryUm.toFixed(3)} μm`
    );

    // Zero-aberration circular pupil has Strehl Ratio ≈ 1.0 and exact Parseval energy conservation
    assert.ok(res.strehlRatio > 0.9999 && res.strehlRatio <= 1.000001, `Expected Strehl ≈ 1.0, got ${res.strehlRatio}`);
    assert.ok(res.rmsWavefrontWaves < 1e-12, `Zero aberration RMS must be ~0, got ${res.rmsWavefrontWaves}`);
    const parsevalRatio = res.psfTotalEnergy / res.pupilEnergy;
    assert.ok(Math.abs(parsevalRatio - 1.0) < 1e-11, `PSF Parseval ratio ${parsevalRatio} != 1`);

    // Wave-Optics FFT MTF |ℱ{PSF}| matches analytical circular diffraction limit across frequencies
    let maxMtfErr = 0;
    for (const pt of res.waveMTF.curve) {
      if (pt.freq < res.waveMTF.cutoffLpMm * 0.9) {
        maxMtfErr = Math.max(maxMtfErr, Math.abs(pt.mtfT - pt.diffMtf), Math.abs(pt.mtfS - pt.diffMtf));
      }
    }
    assert.ok(
      maxMtfErr < 0.04,
      `Circular Wave-Optics MTF must match analytical diffraction limit (<0.04), got max err ${maxMtfErr.toFixed(4)}`
    );
  }

  // Catadioptric annular central obstruction reduces mid-frequency MTF relative to clear circular pupil
  const clearCircle = computeMonochromaticDiffractionPSF({
    gridSize: 128, wavelengthNm: 550, fNumber: 4.0, oversampling: 4.0, apertureShape: 'circle', computeMTF: true,
  });
  const annular = computeMonochromaticDiffractionPSF({
    gridSize: 128, wavelengthNm: 550, fNumber: 4.0, oversampling: 4.0, apertureShape: 'annular', centralObstruction: 0.4, computeMTF: true,
  });
  const midIdx = Math.floor(clearCircle.waveMTF.curve.length * 0.38);
  assert.ok(
    annular.waveMTF.curve[midIdx].mtf < clearCircle.waveMTF.curve[midIdx].mtf - 0.08,
    `Annular obstruction must dip mid-frequency MTF: annular=${annular.waveMTF.curve[midIdx].mtf.toFixed(3)} vs clear=${clearCircle.waveMTF.curve[midIdx].mtf.toFixed(3)}`
  );
});

test('M13: Adding λ/14 and λ/4 RMS wavefront aberrations reduces Strehl Ratio matching Maréchal approximation exp(-(2π σ_W)^2)', () => {
  // 1. Classic Rayleigh/Maréchal diffraction limit: σ_W = λ/14 ≈ 0.0714λ -> S ≈ exp(-(2π/14)^2) ≈ 0.818
  const sigmaDiffLim = 1 / 14;
  const zDiffLim = new Float64Array(16);
  zDiffLim[5] = sigmaDiffLim; // Orthonormal Z6 astigmatism -> exact RMS = σ_W on unit disk
  const resDiffLim = computeMonochromaticDiffractionPSF({
    gridSize: 128,
    wavelengthNm: 550,
    fNumber: 4.0,
    oversampling: 4.0,
    apertureShape: 'circle',
    zernikeCoeffs: zDiffLim,
    computeMTF: false,
  });
  const expectedMarechalDL = Math.exp(-Math.pow(2 * Math.PI * resDiffLim.rmsWavefrontWaves, 2));
  assert.ok(
    Math.abs(resDiffLim.rmsWavefrontWaves - sigmaDiffLim) < 0.005,
    `Expected RMS ≈ ${sigmaDiffLim.toFixed(4)}λ, got ${resDiffLim.rmsWavefrontWaves.toFixed(4)}λ`
  );
  assert.ok(
    Math.abs(resDiffLim.strehlRatio - expectedMarechalDL) < 0.02,
    `At λ/14 RMS, Strehl ${resDiffLim.strehlRatio.toFixed(4)} must match Maréchal ${expectedMarechalDL.toFixed(4)} within 0.02`
  );

  // 2. Quarter-wave RMS wavefront error: σ_W = λ/4 = 0.25λ -> Maréchal exp(-(2π * 0.25)^2) ≈ 0.0848
  const sigmaQuarter = 0.25;
  const zQuarter = new Float64Array(16);
  zQuarter[5] = sigmaQuarter; // Astigmatism with RMS = 0.25λ
  const resQuarter = computeMonochromaticDiffractionPSF({
    gridSize: 128,
    wavelengthNm: 550,
    fNumber: 4.0,
    oversampling: 4.0,
    apertureShape: 'circle',
    zernikeCoeffs: zQuarter,
    computeMTF: false,
  });
  const expectedMarechalQ = Math.exp(-Math.pow(2 * Math.PI * resQuarter.rmsWavefrontWaves, 2));
  assert.ok(
    Math.abs(resQuarter.rmsWavefrontWaves - sigmaQuarter) < 0.01,
    `Expected RMS ≈ 0.25λ, got ${resQuarter.rmsWavefrontWaves.toFixed(4)}λ`
  );
  assert.ok(
    resQuarter.strehlRatio < resDiffLim.strehlRatio * 0.25,
    `λ/4 RMS must sharply collapse Strehl relative to λ/14: ${resQuarter.strehlRatio.toFixed(4)} vs ${resDiffLim.strehlRatio.toFixed(4)}`
  );
  assert.ok(
    Math.abs(resQuarter.strehlRatio - expectedMarechalQ) < 0.03,
    `At λ/4 RMS, Strehl ${resQuarter.strehlRatio.toFixed(4)} must match Maréchal ${expectedMarechalQ.toFixed(4)} within 0.03`
  );

  // 3. Real 3D OPL ray-traced wavefront: exact flat-front hyperbolic-rear Cartesian oval
  // (R1=∞, R2=-50, k2=-n_d^2) satisfies Fermat's principle OPL=const to machine precision (~1e-11 λ),
  // and shifting sensorX by +1.5mm induces strong quadratic Z4 defocus OPD!
  const ndBk7 = refractiveIndex('N-BK7', FRAUNHOFER.d);
  const cleanLens = [{
    id: 'cartesian-oval',
    type: 'lens',
    x: 30,
    r1: 0,
    r2: -50,
    k1: 0,
    k2: -(ndBk7 * ndBk7),
    thickness: 6,
    diameter: 24,
    glass: 'N-BK7',
    coating: 'mgf2',
  }];
  const abcd = computeParaxialABCD(cleanLens, FRAUNHOFER.d, 16);
  const opdFocused = traceSystemWavefrontOPD(cleanLens, {
    wavelength: FRAUNHOFER.d,
    sensorX: abcd.focalX,
    source: { x: -20, y: 0, beamHeight: 16 },
    rings: 4,
  });
  const opdDefocused = traceSystemWavefrontOPD(cleanLens, {
    wavelength: FRAUNHOFER.d,
    sensorX: abcd.focalX + 1.5,
    source: { x: -20, y: 0, beamHeight: 16 },
    rings: 4,
  });
  assert.equal(opdFocused.valid, true, 'Cartesian oval singlet OPL trace must succeed');
  assert.ok(
    opdFocused.rmsWaves < 1e-8,
    `Exact Cartesian oval (flat front, k2=-n^2) at paraxial focus must satisfy Fermat OPL=const (<1e-8λ), got ${opdFocused.rmsWaves.toExponential(3)}λ`
  );
  assert.ok(
    Math.abs(opdDefocused.aberrations.defocus) > Math.abs(opdFocused.aberrations.defocus) + 0.5,
    `Shifting sensorX by +1.5mm must induce strong Z4 defocus OPD: ${opdFocused.aberrations.defocus.toFixed(3)} -> ${opdDefocused.aberrations.defocus.toFixed(3)}λ`
  );
});

test('M13: Polygonal N-blade apertures (5, 6, 7, 8, 9 blades) exhibit exact N-fold / 2N-spike rotational diffraction symmetry', () => {
  const sampleBilinear = (arr, n, x, y) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const o0 = y0 * n + x0;
    const o1 = o0 + n;
    return (arr[o0] * (1 - fx) + arr[o0 + 1] * fx) * (1 - fy) + (arr[o1] * (1 - fx) + arr[o1 + 1] * fx) * fy;
  };

  // Helper: compute angular intensity profile I(phi) in the outer diffraction spike annulus
  // (edge diffraction spikes decay as r^-2 while Airy rings decay as r^-3, so spikes dominate for r >= 3.5 r_Airy)
  const measureAngularProfile = (psf, n, airyPx) => {
    const c = n >> 1;
    const M = 360;
    const prof = new Float64Array(M);
    const rMin = airyPx * 3.5;
    const rMax = Math.min(c - 3, airyPx * 10.5);
    const rSteps = 20;
    for (let a = 0; a < M; a++) {
      const phi = (a / M) * Math.PI * 2;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      let s = 0;
      for (let ri = 0; ri < rSteps; ri++) {
        const r = rMin + (ri / (rSteps - 1)) * (rMax - rMin);
        s += sampleBilinear(psf, n, c + r * cp, c + r * sp);
      }
      prof[a] = s / rSteps;
    }
    return prof;
  };

  // Baseline circular pupil has near-flat angular profile (no starburst spikes)
  const circleRes = computeMonochromaticDiffractionPSF({
    gridSize: 128, wavelengthNm: 550, fNumber: 4.0, oversampling: 3.0, apertureShape: 'circle', computeMTF: false,
  });
  const circleProf = measureAngularProfile(circleRes.psf, 128, circleRes.airyRadiusUm / circleRes.pixelPitchUm);
  const cMax = Math.max(...circleProf);
  const cMin = Math.min(...circleProf);
  assert.ok(cMax / Math.max(1e-12, cMin) < 1.35, `Circular pupil should have no starburst spikes, got peak/valley=${(cMax / cMin).toFixed(2)}`);

  // Test 5-blade (10 spikes), 6-blade (6 spikes), 7-blade (14 spikes), 8-blade (8 spikes), 9-blade (18 spikes)
  for (const blades of [5, 6, 7, 8, 9]) {
    const expectedSpikes = blades % 2 === 1 ? blades * 2 : blades;
    const res = computeMonochromaticDiffractionPSF({
      gridSize: 128,
      wavelengthNm: 550,
      fNumber: 4.0,
      oversampling: 3.0,
      apertureShape: 'polygon',
      blades,
      computeMTF: false,
    });
    const airyPx = res.airyRadiusUm / res.pixelPitchUm;
    const prof = measureAngularProfile(res.psf, 128, airyPx);

    // Angular contrast must show distinct starburst spikes well above circular pupil baseline
    const pMax = Math.max(...prof);
    const pMin = Math.min(...prof);
    assert.ok(
      pMax / Math.max(1e-12, pMin) > 1.45,
      `${blades}-blade iris must create distinct diffraction spikes (ratio ${(pMax / pMin).toFixed(2)} <= 1.45)`
    );

    // Dominant angular harmonic in [3..24] must equal exact expectedSpikes (2N for odd N, N for even N)
    const M = prof.length;
    const mean = prof.reduce((a, b) => a + b, 0) / M;
    const harmonicAmp = (k) => {
      let re = 0, im = 0;
      for (let a = 0; a < M; a++) {
        const ang = (2 * Math.PI * k * a) / M;
        const v = prof[a] - mean;
        re += v * Math.cos(ang);
        im += v * Math.sin(ang);
      }
      return Math.hypot(re, im);
    };

    const targetAmp = harmonicAmp(expectedSpikes);
    let bestK = 0;
    let bestAmp = 0;
    for (let k = 3; k <= 24; k++) {
      const amp = harmonicAmp(k);
      if (amp > bestAmp) {
        bestAmp = amp;
        bestK = k;
      }
    }
    assert.equal(
      bestK,
      expectedSpikes,
      `${blades}-blade polygon expected dominant ${expectedSpikes}-spike angular symmetry, got dominant k=${bestK} (amp=${bestAmp.toFixed(2)} vs target=${targetAmp.toFixed(2)})`
    );

    // Rotational invariance under shift by 360° / expectedSpikes
    const shiftBins = M / expectedSpikes;
    let dot = 0, n1 = 0, n2 = 0;
    for (let a = 0; a < M; a++) {
      const aShift = (a + Math.round(shiftBins)) % M;
      const v1 = prof[a] - mean;
      const v2 = prof[aShift] - mean;
      dot += v1 * v2;
      n1 += v1 * v1;
      n2 += v2 * v2;
    }
    const corr = dot / Math.sqrt(Math.max(1e-18, n1 * n2));
    const minCorr = blades <= 8 ? 0.95 : 0.65;
    assert.ok(
      corr > minCorr,
      `${blades}-blade (${expectedSpikes}-spike) rotational correlation ${corr.toFixed(3)} must exceed ${minCorr}`
    );
  }
});

test('M13: Polychromatic RGB Wave-Optics PSF, OPD map, Wave MTF, and Stopped-Down f/8 comparison produce zero NaN/Infinity across all 5 presets', () => {
  for (const preset of PRESETS) {
    for (const stoppedDownMode of [false, true]) {
      const shape = preset.id === 'petzval' ? 'annular' : 'polygon';
      const res = computePolychromaticWavePSF(preset.elements, {
        gridSize: 64,
        sensorX: preset.sensorX,
        source: preset.source,
        blades: preset.opticsHints.apertureBlades,
        apertureShape: shape,
        stoppedDownMode,
      });

      assert.ok(Number.isFinite(res.strehlRatio) && res.strehlRatio >= 0 && res.strehlRatio <= 1, `${preset.id} invalid Strehl=${res.strehlRatio}`);
      assert.ok(Number.isFinite(res.airyRadiusUm) && res.airyRadiusUm > 0, `${preset.id} invalid airyRadiusUm=${res.airyRadiusUm}`);
      assert.ok(Number.isFinite(res.rmsWavefrontWaves) && res.rmsWavefrontWaves >= 0, `${preset.id} invalid rmsWavefrontWaves`);
      assert.ok(Number.isFinite(res.pvWavefrontWaves) && res.pvWavefrontWaves >= 0, `${preset.id} invalid pvWavefrontWaves`);
      assert.ok(Number.isFinite(res.stoppedDown.airyRadiusUm) && res.stoppedDown.airyRadiusUm > 0, `${preset.id} invalid stoppedDown Airy`);
      assert.ok(Number.isFinite(res.stoppedDown.strehlRatio) && res.stoppedDown.strehlRatio >= 0 && res.stoppedDown.strehlRatio <= 1, `${preset.id} invalid stoppedDown Strehl`);

      for (let i = 0; i < res.rgbR.length; i++) {
        assert.ok(
          Number.isFinite(res.rgbR[i]) && res.rgbR[i] >= 0 &&
          Number.isFinite(res.rgbG[i]) && res.rgbG[i] >= 0 &&
          Number.isFinite(res.rgbB[i]) && res.rgbB[i] >= 0 &&
          Number.isFinite(res.opdMap[i]) && Number.isFinite(res.apertureMap[i]),
          `${preset.id} produced NaN/negative pixel at idx ${i}`
        );
      }

      assert.ok(res.waveMTF && res.waveMTF.curve.length >= 20, `${preset.id} missing waveMTF curve`);
      for (const pt of res.waveMTF.curve) {
        assert.ok(
          Number.isFinite(pt.mtfT) && pt.mtfT >= 0 && pt.mtfT <= 1.001 &&
          Number.isFinite(pt.mtfS) && pt.mtfS >= 0 && pt.mtfS <= 1.001 &&
          Number.isFinite(pt.diffMtf) && pt.diffMtf >= 0 && pt.diffMtf <= 1.001,
          `${preset.id} invalid Wave MTF point at freq=${pt.freq}`
        );
      }
    }
  }

  // Verify stopping down Double-Gauss & Achromat to f/8 achieves monochromatic diffraction limit (S_d > 0.95)
  // AND Fraunhofer Achromat achieves polychromatic diffraction limit (S_poly > 0.85) thanks to F–C LCA cancellation!
  for (const id of ['double-gauss', 'achromat']) {
    const preset = getPresetById(id);
    const live = computePolychromaticWavePSF(preset.elements, {
      gridSize: 64, sensorX: preset.sensorX, source: preset.source, blades: preset.opticsHints.apertureBlades, stoppedDownMode: false,
    });
    const stopped = computePolychromaticWavePSF(preset.elements, {
      gridSize: 64, sensorX: preset.sensorX, source: preset.source, blades: preset.opticsHints.apertureBlades, stoppedDownMode: true,
    });
    assert.ok(
      stopped.rmsWavefrontWaves < live.rmsWavefrontWaves * 0.1 && stopped.rmsWavefrontWaves < 0.05,
      `${id} stopped-down f/8 RMS (${stopped.rmsWavefrontWaves.toFixed(4)}λ) must drop >10x below live (${live.rmsWavefrontWaves.toFixed(3)}λ)`
    );
    assert.ok(
      stopped.monoStrehlRatio > 0.95 && stopped.stoppedDown.strehlRatio > 0.95,
      `${id} stopped-down f/8 must reach monochromatic diffraction-limited Strehl > 0.95, got ${stopped.monoStrehlRatio.toFixed(3)}`
    );
    if (id === 'achromat') {
      assert.ok(
        stopped.strehlRatio > 0.85,
        `Fraunhofer Achromat stopped-down f/8 must reach polychromatic diffraction-limited Strehl > 0.85, got ${stopped.strehlRatio.toFixed(3)}`
      );
    }
    assert.ok(
      stopped.airyRadiusUm > live.airyRadiusUm * 2.0,
      `${id} stopped-down Airy disk (${stopped.airyRadiusUm.toFixed(2)}μm) must widen proportionally to f/# vs live (${live.airyRadiusUm.toFixed(2)}μm)`
    );
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// M14: Multi-Layer Thin-Film Coating Stack Designer (2x2 Abeles Matrix) Tests
// ═══════════════════════════════════════════════════════════════════════════

test('M14: Thin-film dielectric catalog satisfies exact n(550nm) targets & monotonic Cauchy dispersion (380–780 nm)', () => {
  const expectedN550 = {
    MGF2: 1.38,
    SIO2: 1.46,
    AL2O3: 1.65,
    ZRO2: 2.05,
    TA2O5: 2.15,
    TIO2: 2.38,
    ZNS: 2.35,
  };

  for (const [id, target] of Object.entries(expectedN550)) {
    assert.ok(COATING_MATERIALS[id], `Missing coating material ${id}`);
    const n550 = coatingMaterialIndex(id, 550);
    assert.ok(
      Math.abs(n550 - target) < 1e-4,
      `${id} n(550nm)=${n550.toFixed(5)} expected ${target}`
    );

    let prev = Infinity;
    for (let wl = 380; wl <= 780; wl += 25) {
      const n = coatingMaterialIndex(id, wl);
      assert.ok(Number.isFinite(n) && n > 1.3 && n < 2.9, `${id} n(${wl})=${n} out of dielectric bounds`);
      assert.ok(n < prev, `${id} must have monotonic normal Cauchy dispersion at ${wl}nm: ${n} >= ${prev}`);
      prev = n;
    }
  }
});

test('M14: 2x2 Abeles transfer matrix conserves energy R + T = 1 ± 1e-9 for s-pol, p-pol & unpolarized at 0° and 30° oblique incidence', () => {
  const nAir = 1.0;
  const customStack = [
    { material: 'MGF2', qwot: 0.92 },
    { material: 'TIO2', qwot: 1.85 },
    { material: 'SIO2', qwot: 0.45 },
    { material: 'ZRO2', qwot: 0.35 },
    { material: 'AL2O3', qwot: 0.65 },
    { material: 'ZNS', qwot: 0.25 },
  ];

  const recipeIds = ['none', 'mgf2', 'vcoat', 'bbar4', 'bragg', 'anamorphic_cyan', 'anamorphic_amber', 'custom'];
  const anglesDeg = [0, 30, 45];
  const wavelengths = [380, 450, 550, 650, 780];

  for (const glass of ['N-BK7', 'N-SF11']) {
    for (const id of recipeIds) {
      for (const deg of anglesDeg) {
        const cosI = Math.cos((deg * Math.PI) / 180);
        for (const wl of wavelengths) {
          const ns = refractiveIndex(glass, wl);

          // Air -> Glass
          const fIn = evaluateCoatingReflectance(cosI, nAir, ns, wl, id, 550, customStack);
          assert.equal(fIn.isTIR, false);
          assert.ok(fIn.Rs >= 0 && fIn.Rs <= 1 && fIn.Ts >= 0 && fIn.Ts <= 1, `${id} s-pol out of bounds`);
          assert.ok(fIn.Rp >= 0 && fIn.Rp <= 1 && fIn.Tp >= 0 && fIn.Tp <= 1, `${id} p-pol out of bounds`);
          assert.ok(Math.abs(fIn.Rs + fIn.Ts - 1) < 1e-9, `${id} Air->${glass} ${deg}° ${wl}nm Rs+Ts=${fIn.Rs + fIn.Ts}`);
          assert.ok(Math.abs(fIn.Rp + fIn.Tp - 1) < 1e-9, `${id} Air->${glass} ${deg}° ${wl}nm Rp+Tp=${fIn.Rp + fIn.Tp}`);
          assert.ok(Math.abs(fIn.R + fIn.T - 1) < 1e-9, `${id} Air->${glass} ${deg}° ${wl}nm R+T=${fIn.R + fIn.T}`);

          // Glass -> Air (at matching refracted angle so no TIR; verifies reciprocity & reverse stack traversal!)
          const sinT = (nAir / ns) * Math.sin((deg * Math.PI) / 180);
          const cosGlass = Math.sqrt(Math.max(0, 1 - sinT * sinT));
          const fOut = evaluateCoatingReflectance(cosGlass, ns, nAir, wl, id, 550, customStack);
          assert.equal(fOut.isTIR, false);
          assert.ok(Math.abs(fOut.Rs + fOut.Ts - 1) < 1e-9, `${id} ${glass}->Air Rs+Ts=${fOut.Rs + fOut.Ts}`);
          assert.ok(Math.abs(fOut.Rp + fOut.Tp - 1) < 1e-9, `${id} ${glass}->Air Rp+Tp=${fOut.Rp + fOut.Tp}`);
          assert.ok(Math.abs(fOut.R + fOut.T - 1) < 1e-9, `${id} ${glass}->Air R+T=${fOut.R + fOut.T}`);
          // Helmholtz reciprocity for lossless dielectric stacks: T(air->glass) === T(glass->air)
          assert.ok(
            Math.abs(fIn.T - fOut.T) < 1e-9,
            `${id} ${glass} ${deg}° ${wl}nm reciprocity mismatch: T_in=${fIn.T} vs T_out=${fOut.T}`
          );
        }
      }
    }
  }
});

test('M14: Zero-thickness multi-layer stack equals exact analytical bare Fresnel reflectance (including Brewster angle)', () => {
  const n0 = 1.0;
  const wl = 550;
  const ns = refractiveIndex('N-BK7', wl);
  const zeroStack = [
    { material: 'MGF2', qwot: 0 },
    { material: 'TIO2', qwot: 0 },
    { material: 'SIO2', thicknessNm: 0 },
  ];

  const brewsterDeg = (Math.atan(ns / n0) * 180) / Math.PI;
  for (const deg of [0, 30, 45, brewsterDeg, 70]) {
    const rad = (deg * Math.PI) / 180;
    const ci = Math.cos(rad);
    const si = Math.sin(rad);
    const st = (n0 / ns) * si;
    const ct = Math.sqrt(1 - st * st);

    // Textbook Fresnel equations
    const rsExact = (n0 * ci - ns * ct) / (n0 * ci + ns * ct);
    const rpExact = (ns * ci - n0 * ct) / (ns * ci + n0 * ct);
    const RsExact = rsExact * rsExact;
    const RpExact = rpExact * rpExact;
    const RExact = 0.5 * (RsExact + RpExact);

    const resEmpty = computeAbelesTransferMatrix([], wl, n0, ns, ci, 550);
    const resZero = computeAbelesTransferMatrix(zeroStack, wl, n0, ns, ci, 550);

    assert.ok(Math.abs(resEmpty.Rs - RsExact) < 1e-12, `Empty stack Rs mismatch at ${deg.toFixed(1)}°`);
    assert.ok(Math.abs(resEmpty.Rp - RpExact) < 1e-12, `Empty stack Rp mismatch at ${deg.toFixed(1)}°`);
    assert.ok(Math.abs(resZero.Rs - RsExact) < 1e-12, `Zero-thickness Rs mismatch at ${deg.toFixed(1)}°`);
    assert.ok(Math.abs(resZero.Rp - RpExact) < 1e-12, `Zero-thickness Rp mismatch at ${deg.toFixed(1)}°`);
    assert.ok(Math.abs(resZero.R - RExact) < 1e-12, `Zero-thickness R mismatch at ${deg.toFixed(1)}°`);

    if (Math.abs(deg - brewsterDeg) < 1e-6) {
      assert.ok(resZero.Rp < 1e-12, `Brewster angle p-pol reflectance must vanish, got ${resZero.Rp}`);
    }
  }
});

test('M14: Classic coating recipes meet exact optical targets (V-Coat <0.2% @550nm, BBAR-4 < MgF2 < Uncoated, Bragg >90% @550nm)', () => {
  const specUncoated = computeCoatingSpectrum('none', 'N-BK7', { stepNm: 5, angleDeg: 0 });
  const specMgF2 = computeCoatingSpectrum('mgf2', 'N-BK7', { stepNm: 5, angleDeg: 0 });
  const specVCoat = computeCoatingSpectrum('vcoat', 'N-BK7', { stepNm: 5, angleDeg: 0 });
  const specBBAR4 = computeCoatingSpectrum('bbar4', 'N-BK7', { stepNm: 5, angleDeg: 0 });
  const specBragg = computeCoatingSpectrum('bragg', 'N-BK7', { stepNm: 5, angleDeg: 0 });

  // 1. V-Coat 550nm Laser achieves near-zero notch R(550nm) < 0.2% (actually < 0.05%)
  assert.ok(
    specVCoat.r550 < 0.002 && specVCoat.r550 < 0.0005,
    `V-Coat R(550nm)=${(specVCoat.r550 * 100).toFixed(4)}% must be < 0.05% (< 0.2% target)`
  );

  // 2. BBAR-4 average reflectance across 420–680nm is < 0.35% AND strictly < MgF2 < Uncoated
  assert.ok(
    specBBAR4.avgRVis < 0.0035,
    `BBAR-4 avg R(420–680nm)=${(specBBAR4.avgRVis * 100).toFixed(3)}% must be < 0.35%`
  );
  assert.ok(
    specBBAR4.avgRVis < specMgF2.avgRVis && specMgF2.avgRVis < specUncoated.avgRVis,
    `Expected BBAR-4 (${(specBBAR4.avgRVis * 100).toFixed(3)}%) < MgF2 (${(specMgF2.avgRVis * 100).toFixed(3)}%) < Uncoated (${(specUncoated.avgRVis * 100).toFixed(3)}%)`
  );

  // 3. Dielectric Bragg Cold Mirror achieves R(550nm) > 90% (actually > 98%) & transmits passband
  assert.ok(
    specBragg.r550 > 0.90,
    `Bragg dielectric cold mirror R(550nm)=${(specBragg.r550 * 100).toFixed(2)}% must exceed 90%`
  );
  const bragg420 = specBragg.samples.find((s) => s.wavelength === 420);
  const bragg700 = specBragg.samples.find((s) => s.wavelength === 700);
  assert.ok(bragg420 && bragg420.T > 0.85, `Bragg cold mirror should transmit blue outside stopband, T(420)=${bragg420?.T}`);
  assert.ok(bragg700 && bragg700.T > 0.85, `Bragg cold mirror should transmit red outside stopband, T(700)=${bragg700?.T}`);
});

test('M14: Thin-film stacks integrate cleanly with ray tracer transmission %, ghost suppression & CIE reflected sheen colorimetry', () => {
  const makeSinglet = (coating, coatingStack = null) => [{
    id: 'test-nbk7',
    type: 'lens',
    name: 'Test N-BK7 Singlet',
    x: 24,
    r1: 75,
    r2: -75,
    thickness: 7.0,
    diameter: 36,
    glass: 'N-BK7',
    coating,
    coatingLambdaNm: 550,
    ...(coatingStack ? { coatingStack } : {}),
  }];
  const src = { type: 'collimated', x: -16, y: 0, angleDeg: 0, beamHeight: 20, rayCount: 9, wavelengthCount: 9 };

  const trUncoated = traceOpticalSystem(makeSinglet('none'), src, { sensorX: 95, traceGhosts: true, minGhostEnergy: 0.001 });
  const trMgF2 = traceOpticalSystem(makeSinglet('mgf2'), src, { sensorX: 95, traceGhosts: true, minGhostEnergy: 0.001 });
  const trBBAR4 = traceOpticalSystem(makeSinglet('bbar4'), src, { sensorX: 95, traceGhosts: true, minGhostEnergy: 0.001 });
  const trBragg = traceOpticalSystem(makeSinglet('bragg'), src, { sensorX: 95, traceGhosts: true, minGhostEnergy: 0.001 });
  const trCustom = traceOpticalSystem(
    makeSinglet('custom', [{ material: 'MGF2', qwot: 0.95 }, { material: 'TA2O5', qwot: 1.98 }, { material: 'SIO2', qwot: 0.39 }, { material: 'TA2O5', qwot: 0.20 }]),
    src,
    { sensorX: 95, traceGhosts: true, minGhostEnergy: 0.001 }
  );

  // Transmission ordering: BBAR-4 > MgF2 > Uncoated > Bragg Cold Mirror
  assert.ok(
    trBBAR4.stats.transmissionPct > trMgF2.stats.transmissionPct &&
    trMgF2.stats.transmissionPct > trUncoated.stats.transmissionPct &&
    trUncoated.stats.transmissionPct > trBragg.stats.transmissionPct,
    `Expected T% ordering BBAR-4 (${trBBAR4.stats.transmissionPct.toFixed(2)}%) > MgF2 (${trMgF2.stats.transmissionPct.toFixed(2)}%) > Uncoated (${trUncoated.stats.transmissionPct.toFixed(2)}%) > Bragg (${trBragg.stats.transmissionPct.toFixed(2)}%)`
  );

  // Custom stack with identical BBAR-4 layers must match BBAR-4 transmission identically
  assert.ok(
    Math.abs(trCustom.stats.transmissionPct - trBBAR4.stats.transmissionPct) < 1e-6,
    `Custom stack T% (${trCustom.stats.transmissionPct}) must match BBAR-4 (${trBBAR4.stats.transmissionPct})`
  );

  // BBAR-4 suppresses Fresnel ghost energy dramatically vs. Uncoated
  assert.ok(
    trBBAR4.stats.ghostEnergyRatio < trUncoated.stats.ghostEnergyRatio * 0.15,
    `BBAR-4 ghost energy (${trBBAR4.stats.ghostEnergyRatio.toFixed(4)}) must be <15% of uncoated (${trUncoated.stats.ghostEnergyRatio.toFixed(4)})`
  );

  // Verify CIE D65 reflected sheen colorimetry returns valid RGB & hue labels for all recipes
  for (const id of Object.keys(COATING_RECIPES)) {
    const sheen = computeCoatingSheenColor(id, 'N-BK7', null, COATING_RECIPES[id].lambda0);
    assert.ok(Array.isArray(sheen.rgb255) && sheen.rgb255.length === 3, `${id} invalid sheen rgb255`);
    for (const c of sheen.rgb255) {
      assert.ok(Number.isFinite(c) && c >= 0 && c <= 255, `${id} sheen channel ${c} out of [0,255]`);
    }
    assert.ok(typeof sheen.label === 'string' && sheen.label.length > 0, `${id} missing sheen label`);
  }
  const bareSheen = computeCoatingSheenColor('none', 'N-BK7');
  assert.equal(bareSheen.label, 'Silver-White', `Bare N-BK7 glass reflection should be neutral Silver-White, got ${bareSheen.label}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// M15: Zemax (.zmx) & Optical Prescription JSON Import/Export Verification
// ═══════════════════════════════════════════════════════════════════════════

test('M15: Lossless native Prescription JSON export -> import roundtrip preserves all elements, coatings, aspheres (A4..A10), source, sensor & camera', () => {
  const customStack = [
    { material: 'MGF2', qwot: 0.96 },
    { material: 'TA2O5', qwot: 1.94 },
    { material: 'SIO2', qwot: 0.41 },
    { material: 'ZRO2', qwot: 0.25 },
  ];

  const origState = {
    presetId: 'm15-full-bench',
    name: 'M15 Full Hybrid Optical Bench',
    subtitle: 'All 5 element types + even-asphere A4..A10 + custom Abeles stack',
    sensorX: 118.45,
    source: {
      type: 'off-axis',
      x: -24,
      y: 2.5,
      angleDeg: 5.5,
      beamHeight: 32,
      spreadDeg: 20,
      rayCount: 27,
      wavelengthCount: 13,
      aimX: 34,
    },
    opticsHints: {
      apertureBlades: 11,
      anamorphicSqueeze: 1.5,
      petzvalSwirl: 0.42,
      bokehScene: 'starfield',
    },
    viewBounds: { minX: -30, maxX: 162, centerY: 1.5, halfY: 52 },
    hdrCaustics: true,
    hdrExposure: 1.35,
    toneMapMode: 'reinhard',
    showGhosts: true,
    boostGhosts: true,
    showSkewFan: true,
    elements: [
      {
        id: 'el-asph-lens',
        type: 'lens',
        name: 'Front Aspheric Meniscus',
        x: 18.25,
        r1: 38.5,
        r2: -142.0,
        k1: -0.68,
        k2: 0.15,
        asph1: { a4: -1.45e-6, a6: 2.3e-9, a8: -4.1e-12, a10: 7.5e-15 },
        asph2: { a4: 3.1e-7, a6: -1.2e-10, a8: 0, a10: 0 },
        thickness: 8.6,
        diameter: 40,
        glass: 'N-LASF9',
        coating: 'custom',
        coatingLambdaNm: 532,
        coatingStack: customStack,
      },
      {
        id: 'el-iris',
        type: 'aperture',
        name: '11-Blade Iris Stop',
        x: 34.0,
        diameter: 28.5,
        outerDiameter: 54,
        blades: 11,
      },
      {
        id: 'el-doublet',
        type: 'doublet',
        name: 'Achromat Doublet',
        x: 52.5,
        r1: 60.0,
        r2: -52.0,
        r3: -185.0,
        k1: 0,
        k2: 0,
        k3: -0.25,
        asph3: { a4: 8.2e-7, a6: 0, a8: 0, a10: 0 },
        t1: 8.0,
        t2: 3.5,
        diameter: 38,
        glass1: 'CAF2',
        glass2: 'F2',
        coating: 'bbar4',
        coatingLambdaNm: 550,
      },
      {
        id: 'el-prism',
        type: 'prism',
        name: 'Aux Prism',
        x: 78.0,
        y: -26.0,
        size: 22,
        rotation: 15,
        shape: 'equilateral',
        glass: 'N-SF11',
        coating: 'vcoat',
        coatingLambdaNm: 550,
        enabled: false,
      },
      {
        id: 'el-mirror',
        type: 'mirror',
        name: 'Aux Fold Mirror',
        x: 84.0,
        y: 30.0,
        r: -180.0,
        k: -1.0,
        rotation: 25,
        diameter: 20,
        reflectivity: 0.985,
        enabled: false,
      },
    ],
  };

  const jsonStr = exportPrescriptionJSON(origState);
  assert.equal(typeof jsonStr, 'string');
  const parsedRaw = JSON.parse(jsonStr);
  assert.equal(parsedRaw.format, 'lumenforge-prescription');
  assert.equal(parsedRaw.schemaVersion, PRESCRIPTION_SCHEMA_VERSION);

  const imported = importPrescriptionJSON(jsonStr);
  assert.equal(imported.ok, true, `JSON import failed: ${imported.error}`);
  assert.equal(imported.warnings.length, 0, `Unexpected JSON import warnings: ${imported.warnings.join('; ')}`);

  const rx = imported.prescription;
  assert.equal(rx.sensorX, origState.sensorX);
  assert.equal(rx.elements.length, origState.elements.length);
  assert.deepEqual(rx.source, origState.source);
  assert.deepEqual(rx.opticsHints, origState.opticsHints);
  assert.deepEqual(rx.viewBounds, origState.viewBounds);
  assert.equal(rx.rendering.toneMapMode, 'reinhard');
  assert.equal(rx.rendering.hdrExposure, 1.35);

  // Verify front even-asphere & custom thin-film coating stack exact fidelity
  const l0 = rx.elements[0];
  assert.equal(l0.r1, 38.5);
  assert.equal(l0.r2, -142.0);
  assert.equal(l0.k1, -0.68);
  assert.equal(l0.k2, 0.15);
  assert.ok(Math.abs(l0.asph1.a4 - (-1.45e-6)) < 1e-12);
  assert.ok(Math.abs(l0.asph1.a6 - 2.3e-9) < 1e-15);
  assert.ok(Math.abs(l0.asph1.a8 - (-4.1e-12)) < 1e-18);
  assert.ok(Math.abs(l0.asph1.a10 - 7.5e-15) < 1e-21);
  assert.equal(l0.coating, 'custom');
  assert.equal(l0.coatingLambdaNm, 532);
  assert.deepEqual(l0.coatingStack, customStack);

  // Verify doublet, stop, prism & mirror preserved
  assert.equal(rx.elements[1].type, 'aperture');
  assert.equal(rx.elements[1].blades, 11);
  assert.equal(rx.elements[2].glass1, 'CAF2');
  assert.equal(rx.elements[2].glass2, 'F2');
  assert.ok(Math.abs(rx.elements[2].asph3.a4 - 8.2e-7) < 1e-12);
  assert.equal(rx.elements[3].enabled, false);
  assert.equal(rx.elements[4].reflectivity, 0.985);

  // Verify identical ray-traced diagnostics before and after JSON roundtrip
  const trA = traceOpticalSystem(origState.elements, origState.source, { sensorX: origState.sensorX });
  const trB = traceOpticalSystem(rx.elements, rx.source, { sensorX: rx.sensorX });
  assert.ok(
    Math.abs(trA.stats.transmissionPct - trB.stats.transmissionPct) < 1e-9,
    `JSON roundtrip transmission mismatch: ${trA.stats.transmissionPct} vs ${trB.stats.transmissionPct}`
  );
  assert.equal(trA.sensorHits.length, trB.sensorHits.length);
});

test('M15: Zemax (.zmx) export -> parse roundtrip preserves curvatures, thicknesses, glass materials, stop position, aspheres (PARM 2..5), and paraxial EFL within 1%', () => {
  // 1) Roundtrip all sequential optical presets (Double-Gauss, Petzval, Achromat)
  for (const presetId of ['double-gauss', 'petzval', 'achromat']) {
    const preset = getPresetById(presetId);
    const zmx = exportZemaxZMX(preset, { name: preset.name });
    assert.ok(zmx.includes('SURF 0') && zmx.includes('UNIT MM') && zmx.includes('CURV'), `${presetId} .zmx missing required headers`);

    const parsed = parseZemaxZMX(zmx);
    assert.equal(parsed.ok, true, `${presetId} .zmx parse failed: ${parsed.error}`);
    const rx = parsed.prescription;

    assert.equal(rx.elements.length, preset.elements.length, `${presetId} element count mismatch after .zmx roundtrip`);
    assert.ok(Math.abs(rx.sensorX - preset.sensorX) < 1e-4, `${presetId} sensorX mismatch: ${rx.sensorX} vs ${preset.sensorX}`);

    const origParax = computeParaxialABCD(preset.elements, FRAUNHOFER.d, preset.source.beamHeight);
    const backParax = computeParaxialABCD(rx.elements, FRAUNHOFER.d, rx.source.beamHeight);
    const relEflErr = Math.abs(backParax.efl - origParax.efl) / Math.abs(origParax.efl);
    assert.ok(
      relEflErr < 0.01,
      `${presetId} .zmx roundtrip EFL drift ${(relEflErr * 100).toFixed(4)}% exceeds 1% (${origParax.efl.toFixed(3)} -> ${backParax.efl.toFixed(3)})`
    );

    // Check per-element curvatures, thicknesses, materials, and stop position
    for (let i = 0; i < preset.elements.length; i++) {
      const a = preset.elements[i];
      const b = rx.elements[i];
      assert.equal(b.type, a.type, `${presetId}[${i}] type mismatch`);
      assert.ok(Math.abs(b.x - a.x) < 1e-4, `${presetId}[${i}] axial x mismatch: ${b.x} vs ${a.x}`);
      assert.ok(Math.abs(b.diameter - a.diameter) < 1e-3, `${presetId}[${i}] diameter mismatch`);
      if (a.type === 'lens') {
        assert.equal(b.glass, a.glass);
        assert.ok(Math.abs(b.thickness - a.thickness) < 1e-4);
        assert.ok(Math.abs(b.r1 - a.r1) < 1e-3);
        assert.ok(Math.abs(b.r2 - a.r2) < 1e-3);
        assert.ok(Math.abs((b.k1 || 0) - (a.k1 || 0)) < 1e-5);
        assert.ok(Math.abs((b.k2 || 0) - (a.k2 || 0)) < 1e-5);
      } else if (a.type === 'doublet') {
        assert.equal(b.glass1, a.glass1);
        assert.equal(b.glass2, a.glass2);
        assert.ok(Math.abs(b.t1 - a.t1) < 1e-4);
        assert.ok(Math.abs(b.t2 - a.t2) < 1e-4);
        assert.ok(Math.abs(b.r1 - a.r1) < 1e-3);
        assert.ok(Math.abs(b.r2 - a.r2) < 1e-3);
        assert.ok(Math.abs(b.r3 - a.r3) < 1e-3);
      }
    }
  }

  // 2) Verify Even-Asphere (EVENASPH + PARM 2..5) + F_SILICA + CAF2 + COAT roundtrip + CM unit scaling
  const asphBench = {
    name: 'Aspheric Silica-Fluorite Objective',
    sensorX: 92.5,
    source: { type: 'collimated', x: -20, y: 0, angleDeg: 0, beamHeight: 24, rayCount: 15, wavelengthCount: 9 },
    elements: [
      {
        id: 'l1',
        type: 'lens',
        name: 'Silica Asphere',
        x: 20,
        r1: 48.0,
        r2: -160.0,
        k1: -0.75,
        k2: 0,
        asph1: { a4: -1.2e-6, a6: 4.5e-10, a8: -8.0e-13, a10: 1.5e-15 },
        thickness: 8.0,
        diameter: 32,
        glass: 'FUSED-SILICA',
        coating: 'bbar4',
        coatingLambdaNm: 550,
      },
      {
        id: 'st',
        type: 'aperture',
        name: 'Stop',
        x: 32,
        diameter: 24,
        outerDiameter: 44,
        blades: 9,
      },
      {
        id: 'l2',
        type: 'lens',
        name: 'Fluorite Collector',
        x: 44,
        r1: 95.0,
        r2: -58.0,
        thickness: 6.5,
        diameter: 30,
        glass: 'CAF2',
        coating: 'vcoat',
        coatingLambdaNm: 550,
      },
    ],
  };

  const zmxAsph = exportZemaxZMX(asphBench);
  assert.ok(zmxAsph.includes('TYPE EVENASPH'), 'Expected TYPE EVENASPH in exported .zmx');
  assert.ok(zmxAsph.includes('GLAS F_SILICA'), 'Expected FUSED-SILICA -> F_SILICA mapping');
  assert.ok(zmxAsph.includes('GLAS CAF2'), 'Expected CAF2 in exported .zmx');
  assert.ok(zmxAsph.includes('COAT BBAR4') && zmxAsph.includes('COAT VCOAT550'), 'Expected COAT tokens');

  const backAsph = parseZemaxZMX(zmxAsph);
  assert.equal(backAsph.ok, true);
  const bl1 = backAsph.prescription.elements[0];
  assert.equal(bl1.glass, 'FUSED-SILICA');
  assert.equal(bl1.coating, 'bbar4');
  assert.ok(Math.abs(bl1.asph1.a4 - (-1.2e-6)) < 1e-11);
  assert.ok(Math.abs(bl1.asph1.a6 - 4.5e-10) < 1e-14);
  assert.ok(Math.abs(bl1.asph1.a8 - (-8.0e-13)) < 1e-17);
  assert.ok(Math.abs(bl1.asph1.a10 - 1.5e-15) < 1e-20);
  assert.equal(backAsph.prescription.elements[2].glass, 'CAF2');
  assert.equal(backAsph.prescription.elements[2].coating, 'vcoat');

  // Verify UNIT CM scales curvatures, thicknesses & semi-diameters accurately to mm (10x)
  const cmZmx = [
    'NAME CM Unit Singlet',
    'UNIT CM X W X CM MR CPMM',
    'SURF 0', '  CURV 0', '  DISZ INFINITY',
    'SURF 1', '  CURV 0.2', '  DISZ 0.6', '  GLAS N-BK7', '  DIAM 1.5',
    'SURF 2', '  CURV -0.2', '  DISZ 4.8', '  DIAM 1.5',
    'SURF 3', '  CURV 0', '  DISZ 0',
  ].join('\n');
  const cmParsed = parseZemaxZMX(cmZmx);
  assert.equal(cmParsed.ok, true);
  assert.equal(cmParsed.meta.unit, 'CM');
  const cmLens = cmParsed.prescription.elements[0];
  assert.ok(Math.abs(cmLens.r1 - 50.0) < 1e-4, `Expected R1=50mm for CURV=0.2 cm^-1, got ${cmLens.r1}`);
  assert.ok(Math.abs(cmLens.r2 - (-50.0)) < 1e-4, `Expected R2=-50mm, got ${cmLens.r2}`);
  assert.ok(Math.abs(cmLens.thickness - 6.0) < 1e-4, `Expected t=6mm, got ${cmLens.thickness}`);
  assert.ok(Math.abs(cmLens.diameter - 30.0) < 1e-4, `Expected diameter=30mm, got ${cmLens.diameter}`);
  assert.equal(toZemaxGlassName('FUSED-SILICA'), 'F_SILICA');
  assert.equal(mapZemaxGlass('F_SILICA').glassId, 'FUSED-SILICA');
});

test('M15: Built-in classic Cooke Triplet & Tessar (.zmx) prescriptions parse cleanly, group doublets/stops accurately, and trace with zero NaN', () => {
  assert.ok(BUILTIN_ZMX_PRESCRIPTIONS.length >= 2, 'Expected built-in Cooke Triplet and Tessar .zmx presets');
  const cookePreset = BUILTIN_ZMX_PRESCRIPTIONS.find((p) => p.id.includes('cooke'));
  const tessarPreset = BUILTIN_ZMX_PRESCRIPTIONS.find((p) => p.id.includes('tessar'));
  assert.ok(cookePreset && tessarPreset, 'Both Cooke Triplet and Tessar .zmx prescriptions must exist');

  for (const item of BUILTIN_ZMX_PRESCRIPTIONS) {
    const res = importOpticalPrescription(item.zmx);
    assert.equal(res.ok, true, `${item.id} failed to parse: ${res.error}`);
    assert.equal(res.format, 'zmx');
    assert.equal(res.warnings.length, 0, `${item.id} had unexpected warnings: ${res.warnings.join('; ')}`);

    const rx = res.prescription;
    const parax = computeParaxialABCD(rx.elements, FRAUNHOFER.d, rx.source.beamHeight);
    assert.ok(parax.valid && Number.isFinite(parax.efl), `${item.id} must have finite paraxial EFL`);
    assert.ok(parax.efl > 45 && parax.efl < 55, `${item.id} expected ~50mm EFL, got ${parax.efl.toFixed(2)}mm`);

    // Trace both 2D meridional and 3D skew-ray engines and guarantee zero NaN/Infinity
    const tr = traceOpticalSystem(rx.elements, rx.source, { sensorX: rx.sensorX, traceGhosts: true });
    assert.ok(tr.segments.length > 40, `${item.id} traced too few ray segments`);
    assert.ok(tr.sensorHits.length > 20, `${item.id} produced too few sensor hits`);
    for (const seg of tr.segments) {
      assert.ok(
        Number.isFinite(seg.x1) && Number.isFinite(seg.y1) &&
        Number.isFinite(seg.x2) && Number.isFinite(seg.y2) &&
        Number.isFinite(seg.intensity),
        `${item.id} produced NaN/Infinity ray segment`
      );
    }
    const diag = computeOpticalDiagnostics(rx.elements, tr, rx.sensorX, { beamHeight: rx.source.beamHeight });
    assert.ok(Number.isFinite(diag.rmsRadiusMm) && diag.rmsRadiusMm > 0 && diag.rmsRadiusMm < 1.5, `${item.id} unreasonable RMS spot: ${diag.rmsRadiusMm}`);
    assert.ok(Number.isFinite(diag.mtf50) && diag.mtf50 > 0);

    const skew = analyze3DOpticalSystem(rx.elements, {
      sensorX: rx.sensorX,
      source: rx.source,
      fieldAngles: [0, 7],
      activeFieldDeg: 0,
      rings: 3,
    });
    assert.ok(skew.activeSpot.hits.length > 0 && Number.isFinite(skew.activeSpot.rmsRadiusMm), `${item.id} 3D skew trace failed`);
  }

  // Verify Tessar automatically grouped its rear K5 + N-LASF9 cemented doublet!
  const tessarParsed = parseZemaxZMX(tessarPreset.zmx);
  const doubletEl = tessarParsed.prescription.elements.find((e) => e.type === 'doublet');
  assert.ok(doubletEl, 'Tessar .zmx must automatically group rear cemented surfaces into a doublet element');
  assert.equal(doubletEl.glass1, 'K5');
  assert.equal(doubletEl.glass2, 'N-LASF9');

  // Verify Cooke Triplet grouped 3 singlets + 1 iris stop
  const cookeParsed = parseZemaxZMX(cookePreset.zmx);
  assert.equal(cookeParsed.prescription.elements.filter((e) => e.type === 'lens').length, 3);
  assert.equal(cookeParsed.prescription.elements.filter((e) => e.type === 'aperture').length, 1);
});

test('M15: Malformed JSON and Zemax (.zmx) inputs return clean structured errors without throwing uncaught exceptions', () => {
  const malformedInputs = [
    null,
    undefined,
    42,
    '',
    '   \n\t  ',
    '{ broken json :::',
    '[]',
    JSON.stringify({ format: 'wrong-format', elements: [{ type: 'lens', x: 10 }] }),
    JSON.stringify({ format: 'lumenforge-prescription', elements: [] }),
    JSON.stringify({ format: 'lumenforge-prescription', elements: [{ type: 'laser-beam', x: 10 }] }),
    JSON.stringify({ format: 'lumenforge-prescription', elements: [{ type: 'lens', x: 'not-a-number' }] }),
    'NOT A ZEMAX FILE AT ALL\nHELLO WORLD',
    'SURF 0\n  CURV 0\n  DISZ INFINITY\nSURF 1\n  CURV NOT_A_NUMBER\n  DISZ 5\n  GLAS N-BK7\nSURF 2\n  CURV 0\n  DISZ 0',
    'SURF 0\n  CURV 0\n  DISZ INFINITY\nSURF 1\n  CURV 0.02\n  DISZ BAD_THICK\n  GLAS N-BK7\nSURF 2\n  CURV 0\n  DISZ 0',
    'SURF 0\n  CURV 0\n  DISZ INFINITY\nSURF 1\n  CURV 0.02\n  DISZ 5\n  GLAS N-BK7',
    'SURF ABC\n  CURV 0',
  ];

  for (const bad of malformedInputs) {
    let res;
    assert.doesNotThrow(() => {
      res = importOpticalPrescription(bad);
    }, `importOpticalPrescription threw on malformed input: ${String(bad).slice(0, 40)}`);
    assert.equal(res.ok, false, `Malformed input should fail cleanly: ${String(bad).slice(0, 40)}`);
    assert.equal(typeof res.error, 'string');
    assert.ok(res.error.length > 0);
    assert.equal(typeof res.code, 'string');
  }

  // Also test direct parseZemaxZMX & importPrescriptionJSON directly on non-strings
  assert.equal(parseZemaxZMX(null).ok, false);
  assert.equal(parseZemaxZMX({}).ok, false);
  assert.equal(importPrescriptionJSON(null).ok, false);
  assert.equal(importPrescriptionJSON('{bad').ok, false);
});

// ═══════════════════════════════════════════════════════════════════════════
// M16: Diffraction Gratings, Fresnel Zone Plates & Holographic Optical Elements
// ═══════════════════════════════════════════════════════════════════════════

test('M16: Grating equation n2*sin(theta_m) - n1*sin(theta_i) = m*lambda/d holds within 1e-9 for m=-1,0,+1 across 450/550/650 nm and blaze sinc^2 conserves energy', () => {
  const wavelengths = [450, 550, 650];
  const grooveDensities = [300, 600, 900];
  const incidentAnglesDeg = [0, 10, -15];
  const orders = [-1, 0, 1];

  for (const mode of ['transmission', 'reflection']) {
    for (const linesPerMm of grooveDensities) {
      const dMm = 1.0 / linesPerMm;
      for (const deg of incidentAnglesDeg) {
        const thetaI = (deg * Math.PI) / 180;
        const dx = Math.cos(thetaI);
        const dy = Math.sin(thetaI);
        // Grating vertical at x = 0: normal opposing ray (-1, 0), dispersion tangent (0, 1)
        const nx = -1, ny = 0, tx = 0, ty = 1;
        const n1 = 1.0;
        const n2 = mode === 'reflection' ? 1.0 : 1.35; // also verify dielectric n2 != n1

        for (const wl of wavelengths) {
          const lambdaMm = wl * 1e-6;
          for (const m of orders) {
            const res2D = gratingDiffract2D(dx, dy, nx, ny, tx, ty, wl, linesPerMm, m, mode, n1, n2);
            const expectedSinM = (n1 * Math.sin(thetaI) + (m * lambdaMm) / dMm) / n2;

            if (Math.abs(expectedSinM) < 1.0 - 1e-9) {
              assert.equal(res2D.evanescent, false, `Order m=${m} should propagate at ${wl}nm, ${linesPerMm} l/mm`);
              assert.ok(Math.abs(Math.hypot(res2D.dx, res2D.dy) - 1) < 1e-12, 'Diffracted ray must be unit length');

              const lhs = n2 * res2D.sinM - n1 * res2D.sinI;
              const rhs = (m * lambdaMm) / dMm;
              assert.ok(
                Math.abs(lhs - rhs) < 1e-9,
                `Grating equation violation (${mode}, ${linesPerMm} l/mm, ${wl}nm, m=${m}): lhs=${lhs} vs rhs=${rhs}`
              );

              // Check half-space direction: reflection bounces back (-x), transmission continues forward (+x)
              if (mode === 'reflection') {
                assert.ok(res2D.dx < 0, `Reflection grating order m=${m} must reflect into -x half-space`);
              } else {
                assert.ok(res2D.dx > 0, `Transmission grating order m=${m} must transmit into +x half-space`);
              }

              // Also check exact 3D vector grating equation matches 2D identically in meridional plane
              const res3D = gratingDiffract3D(dx, dy, 0, nx, ny, 0, tx, ty, 0, 0, 0, 1, wl, linesPerMm, m, mode, n1, n2);
              assert.equal(res3D.evanescent, false);
              assert.ok(Math.abs(res3D.dx - res2D.dx) < 1e-12 && Math.abs(res3D.dy - res2D.dy) < 1e-12 && Math.abs(res3D.dz) < 1e-12);
            }
          }

          // Verify spectral angular fanning: at m=+1, red (650nm) diffracts MORE strongly than blue (450nm)
          if (deg === 0 && linesPerMm === 600 && mode === 'transmission') {
            const b = gratingDiffract2D(1, 0, -1, 0, 0, 1, 450, 600, 1, 'transmission', 1, 1);
            const r = gratingDiffract2D(1, 0, -1, 0, 0, 1, 650, 600, 1, 'transmission', 1, 1);
            assert.ok(r.thetaMRad > b.thetaMRad + 0.1, `Red +1 order (${r.thetaMRad}) must diffract wider than blue (${b.thetaMRad})`);
          }
        }
      }
    }
  }

  // Verify scalar sinc^2 blaze efficiency: peaks at 1.0 at exact blaze angle and Parseval sum <= 1
  // For transmission 600 l/mm at 550nm (lambda/d = 0.33), nBlaze = 1.52 -> theta_B = atan(0.33 / 0.52) = 32.400 deg
  const exactBlazeDeg = (Math.atan(((550 * 1e-6) * 600) / (1.52 - 1.0)) * 180) / Math.PI;
  const peakEff = computeGratingBlazeEfficiency(1, 550, 600, 0, exactBlazeDeg, 'transmission', 1, 1, 1.52);
  assert.ok(Math.abs(peakEff - 1.0) < 1e-9, `Blaze efficiency at exact m=+1 blaze angle must equal 1.0, got ${peakEff}`);

  let sumEff = 0;
  for (let m = -5; m <= 5; m++) {
    const e = computeGratingBlazeEfficiency(m, 550, 600, 0, 20, 'transmission', 1, 1, 1.52);
    assert.ok(Number.isFinite(e) && e >= 0 && e <= 1, `Blaze efficiency out of [0,1]: ${e}`);
    sumEff += e;
  }
  assert.ok(sumEff <= 1.0 + 1e-9 && sumEff > 0.95, `Parseval sum of sinc^2 blaze orders must stay <= 1, got ${sumEff}`);
});

test('M16: Evanescent cutoff triggers cleanly when |sin(theta_m)| >= 1 without producing NaN rays', () => {
  // 1200 l/mm at 650 nm: lambda/d = 0.78 -> m=+1 propagates (0.78 < 1), m=+2 is evanescent (1.56 > 1)!
  const prop1 = gratingDiffract2D(1, 0, -1, 0, 0, 1, 650, 1200, 1, 'transmission', 1, 1);
  assert.equal(prop1.evanescent, false);
  assert.ok(Math.abs(prop1.sinM - 0.78) < 1e-12);

  const cut2 = gratingDiffract2D(1, 0, -1, 0, 0, 1, 650, 1200, 2, 'transmission', 1, 1);
  assert.equal(cut2.evanescent, true, 'm=+2 at 1200 l/mm, 650nm (sin=1.56) must be evanescent');

  const cutNeg2 = gratingDiffract2D(1, 0, -1, 0, 0, 1, 650, 1200, -2, 'reflection', 1, 1);
  assert.equal(cutNeg2.evanescent, true, 'm=-2 at 1200 l/mm, 650nm reflection must be evanescent');

  // Steep oblique incidence (theta_i = 45 deg, sin=0.7071) + 600 l/mm @ 650nm (lambda/d=0.39):
  // m=+1 gives sinM = 1.0971 > 1 -> evanescent! m=-1 gives sinM = 0.3171 -> propagates!
  const ang = Math.PI / 4;
  const steepCut = gratingDiffract2D(Math.cos(ang), Math.sin(ang), -1, 0, 0, 1, 650, 600, 1, 'transmission', 1, 1);
  const steepProp = gratingDiffract2D(Math.cos(ang), Math.sin(ang), -1, 0, 0, 1, 650, 600, -1, 'transmission', 1, 1);
  assert.equal(steepCut.evanescent, true, 'Steep oblique m=+1 exceeding |sin|>=1 must be evanescent');
  assert.equal(steepProp.evanescent, false, 'Steep oblique m=-1 with |sin|<1 must propagate');

  // Verify full raytracer handles evanescent orders gracefully with zero NaN
  const highDensityGrating = [{
    id: 'g-evan',
    type: 'grating',
    name: '1500 l/mm High-Dispersion Grating',
    x: 20,
    y: 0,
    rotation: 0,
    diameter: 40,
    mode: 'transmission',
    linesPerMm: 1500,
    orders: [-2, -1, 0, 1, 2],
    blazeAngleDeg: 25,
  }];
  const tr = traceOpticalSystem(
    highDensityGrating,
    { type: 'collimated', x: -20, y: 0, angleDeg: 25, beamHeight: 16, rayCount: 11, wavelengthCount: 9 },
    { sensorX: 110, traceGhosts: false }
  );
  assert.ok(tr.segments.length > 20, 'Propagating orders must still trace cleanly');
  for (const seg of tr.segments) {
    assert.ok(Number.isFinite(seg.x1) && Number.isFinite(seg.y1) && Number.isFinite(seg.x2) && Number.isFinite(seg.y2));
  }
});

test('M16: Fresnel Zone Plate exhibits opposite dispersion (f_red < f_blue) with effective Abbe number V_d ≈ -3.45 and exact focusing', () => {
  const f0 = 100.0;
  const wl0 = FRAUNHOFER.d; // 587.5618 nm

  // 1. Verify negative diffractive Abbe number V_d ≈ -3.45
  const vd = zonePlateAbbeNumber();
  assert.ok(Math.abs(vd - (-3.4534)) < 0.01, `Diffractive Abbe V_d=${vd} expected ≈ -3.45`);
  assert.equal(vd, DIFFRACTIVE_ABBE_D);

  // Also compute V_d directly from optical powers Phi(d) / (Phi(F) - Phi(C))
  const phiD = zonePlatePower(f0, FRAUNHOFER.d, wl0, 1);
  const phiF = zonePlatePower(f0, FRAUNHOFER.F, wl0, 1);
  const phiC = zonePlatePower(f0, FRAUNHOFER.C, wl0, 1);
  const vdFromPower = phiD / (phiF - phiC);
  assert.ok(Math.abs(vdFromPower - (-3.4534)) < 0.01, `Power-derived V_d=${vdFromPower} expected ≈ -3.45`);

  // 2. Verify opposite dispersion: RED focuses CLOSER than BLUE (f_red < f_green < f_blue)
  const fRed = zonePlateFocalLength(f0, 650, wl0, 1);
  const fGreen = zonePlateFocalLength(f0, 550, wl0, 1);
  const fBlue = zonePlateFocalLength(f0, 450, wl0, 1);
  assert.ok(fRed < fGreen && fGreen < fBlue, `Expected f_red (${fRed}) < f_green (${fGreen}) < f_blue (${fBlue})`);
  assert.ok(Math.abs(fRed - f0 * (wl0 / 650)) < 1e-9);
  assert.ok(Math.abs(fBlue - f0 * (wl0 / 450)) < 1e-9);

  // 3. Verify exact ray-traced focusing & ABCD matrix match in both 2D and 3D!
  const zpX = 25;
  const zpElements = [{
    id: 'zp-solo',
    type: 'zoneplate',
    name: 'Fresnel Zone Plate f0=100mm',
    x: zpX,
    y: 0,
    diameter: 36,
    focalLength0: f0,
    designWavelengthNm: wl0,
    order: 1,
    doeProfile: 'kinoform',
  }];

  const surfs2D = compileOpticalSystem(zpElements);
  const abcdC = computeParaxialABCD(zpElements, FRAUNHOFER.C, 20);
  const abcdF = computeParaxialABCD(zpElements, FRAUNHOFER.F, 20);
  assert.ok(abcdC.valid && abcdF.valid);
  assert.ok(abcdC.focalX < abcdF.focalX - 25, `Zone plate red focus (${abcdC.focalX.toFixed(2)}) must be much closer than blue (${abcdF.focalX.toFixed(2)})`);

  // At design wavelength wl0, even marginal ray (y = 14mm) hits exact focus x = zpX + f0 with < 1e-6 mm error!
  const margRay = traceSingleRay(
    { ox: -10, oy: 14.0, dx: 1, dy: 0, wavelength: wl0, intensity: 1.0 },
    surfs2D,
    { sensorX: zpX + f0, traceGhosts: false }
  );
  assert.equal(margRay.sensorHits.length, 1);
  assert.ok(Math.abs(margRay.sensorHits[0].y) < 1e-6, `Design-wavelength marginal ray must focus cleanly, got y=${margRay.sensorHits[0].y}`);

  // Verify red (656.3nm) paraxial ray crosses axis closer than blue (486.1nm) ray
  const rayC = traceSingleRay({ ox: -10, oy: 2.0, dx: 1, dy: 0, wavelength: FRAUNHOFER.C }, surfs2D, { sensorX: zpX + 50, traceGhosts: false });
  const rayF = traceSingleRay({ ox: -10, oy: 2.0, dx: 1, dy: 0, wavelength: FRAUNHOFER.F }, surfs2D, { sensorX: zpX + 50, traceGhosts: false });
  const crossC = rayC.sensorHits[0].x - rayC.sensorHits[0].y / rayC.sensorHits[0].slope;
  const crossF = rayF.sensorHits[0].x - rayF.sensorHits[0].y / rayF.sensorHits[0].slope;
  assert.ok(crossC < crossF - 25, `Traced red focus (${crossC.toFixed(2)}) must be closer than blue (${crossF.toFixed(2)})`);
  assert.ok(Math.abs(crossC - abcdC.focalX) < 0.15, `Traced red focus (${crossC.toFixed(3)}) should match ABCD (${abcdC.focalX.toFixed(3)})`);
  assert.ok(Math.abs(crossF - abcdF.focalX) < 0.15, `Traced blue focus (${crossF.toFixed(3)}) should match ABCD (${abcdF.focalX.toFixed(3)})`);

  // Verify kinoform efficiency peaks at 1.0 at design wavelength lambda_0
  assert.ok(Math.abs(computeZonePlateEfficiency(1, wl0, wl0, 'kinoform') - 1.0) < 1e-12);
});

test('M16: Hybrid N-BK7 + Fresnel Zone Plate DOE Achromat reduces F-C chromatic aberration by >80% vs bare N-BK7 singlet', () => {
  // 1. Verify analytical Canon-DO hybrid solver produces positive power for BOTH glass and DOE
  const design = designHybridDOAchromat(82, 'N-BK7', FRAUNHOFER.d);
  assert.ok(design.glassPower > 0 && design.doePower > 0, 'Both refractive crown and DOE carry positive power in a Hybrid DO Achromat');
  assert.ok(design.vDoe < -3.4 && design.vDoe > -3.5);

  // 2. Compare the calibrated Hybrid DO Achromat vs. equivalent Bare N-BK7 Singlet from the diffractive-doe preset
  const preset = getPresetById('diffractive-doe');
  assert.ok(preset && preset.compareElements && preset.splitBaselineElements);

  const hybridEls = preset.compareElements;
  const bareEls = preset.splitBaselineElements;
  const src = { ...preset.source, beamHeight: 34 };

  const pHybD = computeParaxialABCD(hybridEls, FRAUNHOFER.d, 34);
  const pBareD = computeParaxialABCD(bareEls, FRAUNHOFER.d, 34);
  assert.ok(pHybD.valid && pBareD.valid);
  assert.ok(Math.abs(pHybD.efl - pBareD.efl) < 1.5, `Hybrid EFL (${pHybD.efl.toFixed(2)}) and Bare EFL (${pBareD.efl.toFixed(2)}) should match closely`);

  const trHyb = traceOpticalSystem(hybridEls, src, { sensorX: pHybD.focalX, traceGhosts: false });
  const diagHyb = computeOpticalDiagnostics(hybridEls, trHyb, pHybD.focalX, { beamHeight: 34 });

  const trBare = traceOpticalSystem(bareEls, src, { sensorX: pBareD.focalX, traceGhosts: false });
  const diagBare = computeOpticalDiagnostics(bareEls, trBare, pBareD.focalX, { beamHeight: 34 });

  const reductionPct = (1 - Math.abs(diagHyb.lcaSpanMm) / Math.abs(diagBare.lcaSpanMm)) * 100;
  assert.ok(Math.abs(diagBare.lcaSpanMm) > 1.0, `Bare N-BK7 singlet LCA (${diagBare.lcaSpanMm.toFixed(3)}mm) should exceed 1.0mm`);
  assert.ok(
    Math.abs(diagHyb.lcaSpanMm) < Math.abs(diagBare.lcaSpanMm) * 0.2,
    `Hybrid DO Achromat must cut F-C LCA by >80%: bare=${diagBare.lcaSpanMm.toFixed(4)}mm -> hybrid=${diagHyb.lcaSpanMm.toFixed(4)}mm (${reductionPct.toFixed(1)}% reduction)`
  );
  assert.ok(reductionPct > 95, `Calibrated Hybrid DO Achromat should exceed 95% LCA reduction, got ${reductionPct.toFixed(2)}%`);

  // Also verify 3D skew-ray polychromatic spot size improves dramatically at best focus
  const spot3DBare = trace3DSpotDiagram(bareEls, { fieldAngleDeg: 0, sensorX: pBareD.focalX, rings: 4, source: src });
  const spot3DHyb = trace3DSpotDiagram(hybridEls, { fieldAngleDeg: 0, sensorX: pHybD.focalX, rings: 4, source: src });
  assert.ok(spot3DHyb.hits.length > 50 && spot3DBare.hits.length > 50);
  assert.ok(
    spot3DHyb.rmsRadiusMm < spot3DBare.rmsRadiusMm * 0.4,
    `3D polychromatic spot RMS must shrink sharply with Hybrid DO: bare=${spot3DBare.rmsRadiusMm.toFixed(4)}mm -> hybrid=${spot3DHyb.rmsRadiusMm.toFixed(4)}mm`
  );
});

test('M16: Zero NaN/Infinity across all presets, reflection/transmission gratings, zone plates, 3D analysis, and JSON prescription roundtrip', () => {
  const doeSystems = [
    {
      name: 'Reflection Blazed Grating',
      sensorX: -12,
      source: { type: 'collimated', x: -24, y: 0, angleDeg: 8, beamHeight: 16, rayCount: 15, wavelengthCount: 11 },
      elements: [{
        id: 'refl-grating',
        type: 'grating',
        name: '600 l/mm Reflection Grating',
        x: 34,
        y: 0,
        rotation: 6,
        diameter: 44,
        mode: 'reflection',
        linesPerMm: 600,
        orders: [-2, -1, 0, 1, 2],
        blazeAngleDeg: 12,
      }],
    },
    {
      name: 'Binary Fresnel Zone Plate Multi-Order',
      sensorX: 115,
      source: { type: 'collimated', x: -20, y: 0, angleDeg: 0, beamHeight: 24, rayCount: 15, wavelengthCount: 9 },
      elements: [{
        id: 'bin-zp',
        type: 'zoneplate',
        name: 'Binary Zone Plate',
        x: 25,
        y: 0,
        diameter: 38,
        focalLength0: 90,
        designWavelengthNm: 550,
        order: 1,
        orders: [-1, 0, 1],
        doeProfile: 'binary',
      }],
    },
    {
      name: 'Hybrid DO Achromat Preset Alt',
      sensorX: 112.1,
      source: { type: 'collimated', x: -22, y: 0, angleDeg: 0, beamHeight: 34, rayCount: 21, wavelengthCount: 13 },
      elements: getPresetById('diffractive-doe').compareElements,
    },
  ];

  for (const sys of doeSystems) {
    const tr = traceOpticalSystem(sys.elements, sys.source, { sensorX: sys.sensorX, traceGhosts: true });
    assert.ok(tr.segments.length > 50, `${sys.name} should trace segments`);
    for (const seg of tr.segments) {
      assert.ok(
        Number.isFinite(seg.x1) && Number.isFinite(seg.y1) &&
        Number.isFinite(seg.x2) && Number.isFinite(seg.y2) &&
        Number.isFinite(seg.intensity),
        `${sys.name} produced non-finite 2D segment`
      );
    }

    const diag = computeOpticalDiagnostics(sys.elements, tr, sys.sensorX, { beamHeight: sys.source.beamHeight });
    assert.ok(Number.isFinite(diag.rmsRadiusMm) && Number.isFinite(diag.transmissionPct));

    const skew = analyze3DOpticalSystem(sys.elements, {
      sensorX: sys.sensorX,
      source: sys.source,
      fieldAngles: [0, 7],
      rings: 3,
      includeSkewFan: true,
    });
    assert.ok(skew && Number.isFinite(skew.activeSpot.rmsRadiusMm), `${sys.name} 3D skew analysis produced NaN`);

    // Native Prescription JSON export -> import roundtrip preserves DOE elements losslessly
    const jsonText = exportPrescriptionJSON({ elements: sys.elements, sensorX: sys.sensorX, source: sys.source }, { name: sys.name });
    const imp = importPrescriptionJSON(jsonText);
    assert.equal(imp.ok, true, `${sys.name} JSON roundtrip failed: ${imp.error}`);
    assert.equal(imp.prescription.elements.length, sys.elements.length);
    assert.equal(imp.prescription.elements[0].type, sys.elements[0].type);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// M17: GRIN (Gradient-Index) Media & Atmospheric Mirage Ray Integration (RK4)
// ═══════════════════════════════════════════════════════════════════════════

test('M17: RK4 radial GRIN ray trajectory matches exact analytical sinusoidal solution y(x) = y0*cos(gx) + (y0\'/g)*sin(gx) within < 0.05 mm over a quarter-pitch rod', () => {
  const g = 0.03; // mm^-1 -> Pitch P = 209.44 mm, Quarter-Pitch P/4 = 52.36 mm
  const qPitch = grinQuarterPitch(g);
  const fullPitch = grinPitch(g);
  assert.ok(Math.abs(qPitch - Math.PI / (2 * g)) < 1e-12);
  assert.ok(Math.abs(fullPitch - (2 * Math.PI) / g) < 1e-12);

  // Verify authentic Sellmeier chromatic dispersion in n0(λ): n0(F 486nm) > n0(d 587nm) > n0(C 656nm)
  const rodEl = {
    id: 'test-grin-qpitch',
    type: 'grin',
    profile: 'radial',
    x: 10 + qPitch * 0.5,
    y: 0,
    length: qPitch,
    diameter: 32,
    n0: 1.60,
    g,
    glass: 'F2',
    coating: 'none',
  };
  const surf = normalizeGrinSurface(rodEl);
  const n0F = grinAxialIndex(surf, FRAUNHOFER.F);
  const n0d = grinAxialIndex(surf, FRAUNHOFER.d);
  const n0C = grinAxialIndex(surf, FRAUNHOFER.C);
  assert.ok(Math.abs(n0d - 1.60) < 1e-12, `Expected exact n0(d)=1.60, got ${n0d}`);
  assert.ok(n0F > n0d && n0d > n0C, `Radial GRIN n0(λ) must exhibit normal dispersion: F=${n0F}, d=${n0d}, C=${n0C}`);

  // Test multiple initial heights y0 and initial internal slopes y0' over a quarter-pitch rod
  const cases = [
    { y0: 3.0, yp0: 0.0 },
    { y0: -2.5, yp0: 0.0 },
    { y0: 2.0, yp0: 0.04 },
    { y0: -1.5, yp0: -0.05 },
    { y0: 0.0, yp0: 0.08 },
  ];

  for (const c of cases) {
    const dLen = Math.hypot(1, c.yp0);
    const res = integrateGrinRay2D(
      surf,
      surf.x1,
      c.y0,
      1 / dLen,
      c.yp0 / dLen,
      FRAUNHOFER.d,
      { visualSegSpacingMm: 0.5 }
    );
    assert.equal(res.absorbed, false, `Ray (y0=${c.y0}, yp0=${c.yp0}) should exit cleanly`);
    assert.equal(res.exitFace, 'right');
    assert.ok(res.points.length >= 20, 'RK4 integration must emit dense smooth curved points');

    // Compare every sample point along the quarter-pitch rod against exact sinusoidal solution
    let maxErrMm = 0;
    for (const pt of res.points) {
      const dx = pt.x - surf.x1;
      const exact = solveAnalyticalRadialGrin(c.y0, c.yp0, g, dx);
      const err = Math.abs(pt.y - exact.y);
      if (err > maxErrMm) maxErrMm = err;
    }
    assert.ok(
      maxErrMm < 0.05,
      `RK4 radial GRIN trajectory (y0=${c.y0}, yp0=${c.yp0}) exceeded 0.05mm tolerance: maxErr=${maxErrMm.toFixed(5)}mm`
    );

    // Check exit height & slope at x = P/4
    const exactExit = solveAnalyticalRadialGrin(c.y0, c.yp0, g, qPitch);
    const exitErr = Math.abs(res.exitY - exactExit.y);
    assert.ok(exitErr < 0.05, `Exit y mismatch at P/4: RK4=${res.exitY.toFixed(5)} vs exact=${exactExit.y.toFixed(5)}`);
  }

  // Also verify 3D helical/radial RK4 matches 2D identically in meridional plane and conserves rotational symmetry
  const res3D = integrateGrinRay3D(
    normalizeGrinSurface(rodEl, { is3D: true }),
    surf.x1, 2.0, 1.5,
    1, 0, 0,
    FRAUNHOFER.d,
    { recordSegments: true }
  );
  assert.equal(res3D.absorbed, false);
  assert.ok(Math.hypot(res3D.exitY, res3D.exitZ) < 0.02, `3D quarter-pitch collimated skew ray must converge near axis, got r=${Math.hypot(res3D.exitY, res3D.exitZ).toFixed(5)}mm`);
});

test('M17: Quarter-pitch SELFOC GRIN rod focuses a collimated bundle at x = x_front + pi/(2g) and agrees with paraxial ABCD & exact non-paraxial eikonal', () => {
  const g = 0.025;
  const qPitch = Math.PI / (2 * g); // 62.83185 mm
  const xFront = 15.0;
  const xFocusExact = xFront + qPitch;

  const grinRod = [{
    id: 'qpitch-selfoc',
    type: 'grin',
    name: 'Quarter-Pitch SELFOC Lens',
    profile: 'radial',
    x: xFront + qPitch * 0.5,
    y: 0,
    length: qPitch,
    diameter: 28,
    n0: 1.60,
    g,
    glass: 'F2',
    coating: 'mgf2',
  }];

  // 1. Verify paraxial ABCD matrix predicts exact EFL = 1/(n0*g), BFL = 0, focalX = xFront + pi/(2g)
  const abcd = computeParaxialABCD(grinRod, FRAUNHOFER.d, 12);
  assert.equal(abcd.valid, true, 'Quarter-pitch radial GRIN ABCD must be valid');
  const expectedEfl = 1 / (1.60 * g);
  assert.ok(Math.abs(abcd.efl - expectedEfl) < 1e-6, `EFL=${abcd.efl} expected ${expectedEfl}`);
  assert.ok(Math.abs(abcd.bfl) < 1e-6, `Quarter-pitch BFL must be 0, got ${abcd.bfl}`);
  assert.ok(Math.abs(abcd.focalX - xFocusExact) < 1e-6, `ABCD focalX=${abcd.focalX} expected ${xFocusExact}`);

  // 2. Verify full 2D raytracer focuses a collimated bundle cleanly at x = xFront + pi/(2g)
  const surfaces = compileOpticalSystem(grinRod);
  const heights = [-4.0, -2.5, -1.0, 0.0, 1.0, 2.5, 4.0];
  let maxFocalYErr = 0;
  for (const y0 of heights) {
    const tr = traceSingleRay(
      { ox: -10, oy: y0, dx: 1, dy: 0, wavelength: FRAUNHOFER.d, intensity: 1.0 },
      surfaces,
      { sensorX: xFocusExact + 0.005, traceGhosts: false }
    );
    assert.equal(tr.sensorHits.length, 1, `Ray at y0=${y0} must reach quarter-pitch focal plane`);
    const yAtFocus = tr.sensorHits[0].y;
    if (Math.abs(yAtFocus) > maxFocalYErr) maxFocalYErr = Math.abs(yAtFocus);
    assert.ok(
      Math.abs(yAtFocus) < 0.05,
      `Collimated ray at y0=${y0} should focus at x=pi/(2g) within 0.05mm, got y=${yAtFocus.toFixed(5)}mm`
    );
  }
  assert.ok(maxFocalYErr < 0.04, `Max collimated bundle focal error at P/4 = ${maxFocalYErr.toFixed(5)}mm`);

  // 3. Verify exact non-paraxial eikonal solution y(x) = y0*cos(g*x / sqrt(1 - (g*y0)^2)) to < 1e-5 mm even for marginal y0 = 8 mm!
  const surf = normalizeGrinSurface(grinRod[0]);
  const yMarg = 8.0;
  const rk4Marg = integrateGrinRay2D(surf, surf.x1, yMarg, 1, 0, FRAUNHOFER.d);
  const exactMargExitY = yMarg * Math.cos((g * qPitch) / Math.sqrt(1 - (g * yMarg) ** 2));
  assert.ok(
    Math.abs(rk4Marg.exitY - exactMargExitY) < 1e-5,
    `RK4 marginal ray must match exact non-paraxial eikonal within 1e-5mm: rk4=${rk4Marg.exitY} vs exact=${exactMargExitY}`
  );

  // 4. Verify 3D skew-ray spot diagram converges tightly at the quarter-pitch focus
  const spot3D = trace3DSpotDiagram(grinRod, {
    fieldAngleDeg: 0,
    sensorX: xFocusExact + 0.005,
    rings: 3,
    wavelengths: [FRAUNHOFER.d],
    source: { x: -10, y: 0, beamHeight: 8 },
  });
  assert.ok(spot3D.hits.length >= 30, 'Expected 3D hexapolar hits through quarter-pitch GRIN rod');
  assert.ok(spot3D.rmsRadiusMm < 0.03, `3D RMS spot at quarter-pitch focus expected <0.03mm, got ${spot3D.rmsRadiusMm.toFixed(5)}mm`);
});

test('M17: Desert inferior mirage bends downward-aimed grazing rays smoothly upward with turning-point reflection, and Arctic superior mirage arches upward rays downward', () => {
  // 1. Desert Inferior Mirage (hot pavement at bottom yGround = -23, Δn = -0.058 < 0)
  const desertEl = {
    id: 'desert-mirage-test',
    type: 'grin',
    profile: 'mirage',
    mirageMode: 'inferior',
    x: 62,
    y: 0,
    length: 118,
    diameter: 46,
    n0: airRefractiveIndex(FRAUNHOFER.d),
    deltaN: -0.058,
    scaleHeight: 11.5,
    yGround: -23,
  };
  const desertSurf = normalizeGrinSurface(desertEl);
  assert.ok(mirageMaxTurningAngleDeg(desertSurf, FRAUNHOFER.d) > 15, 'Desert mirage critical turning angle should exceed 15°');

  // Verify dn/dy > 0 above hot desert pavement (higher index higher up -> upward ray curvature)
  const fieldNearRoad = evaluateGrinField(desertSurf, 62, -18, 0, FRAUNHOFER.d);
  const fieldUpperAir = evaluateGrinField(desertSurf, 62, 12, 0, FRAUNHOFER.d);
  assert.ok(fieldNearRoad.n < fieldUpperAir.n, 'Hot pavement air must have lower refractive index than cool upper air');
  assert.ok(fieldNearRoad.dndy > 0, `Desert inferior mirage must have dn/dy > 0, got ${fieldNearRoad.dndy}`);

  // Launch downward-aimed grazing rays (-6°, -8°, -10°) into desert mirage slab
  for (const deg of [-6, -8, -10]) {
    const rad = (deg * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad); // strictly negative (aimed down toward hot road)
    const res = integrateGrinRay2D(desertSurf, desertSurf.x1, -4, dx, dy, FRAUNHOFER.d);

    assert.equal(res.absorbed, false, `Grazing ray at ${deg}° should reflect smoothly upward without hitting ground`);
    assert.ok(res.turningPoints.length >= 1, `Grazing ray at ${deg}° must exhibit an internal turning-point reflection`);
    assert.ok(res.turningPoints[0].y > desertSurf.yGround, 'Turning point must sit cleanly above the hot desert pavement');
    assert.ok(res.exitDy > 0.04, `Downward ray at ${deg}° must exit curving smoothly UPWARD (exitDy > 0), got ${res.exitDy.toFixed(4)}`);

    // Verify full 2D raytracer also carries the upward-reflected mirage ray cleanly out to the right
    const tr = traceSingleRay(
      { ox: -10, oy: -4 - Math.tan(rad) * (desertSurf.x1 + 10), dx, dy, wavelength: FRAUNHOFER.d, intensity: 1.0 },
      compileOpticalSystem([desertEl]),
      { sensorX: 135, traceGhosts: false }
    );
    assert.ok(tr.segments.length >= 10, 'Curved mirage trajectory should emit multiple smooth ray segments');
    const lastSeg = tr.segments[tr.segments.length - 1];
    assert.ok(lastSeg.y2 > lastSeg.y1, `Final escaping desert mirage ray must travel UPWARD: y1=${lastSeg.y1.toFixed(2)} -> y2=${lastSeg.y2.toFixed(2)}`);
  }

  // 2. Arctic Superior Mirage / Fata Morgana (cold dense ice air at bottom yGround = -23, Δn = +0.058 > 0)
  const arcticEl = {
    id: 'arctic-mirage-test',
    type: 'grin',
    profile: 'mirage',
    mirageMode: 'superior',
    x: 62,
    y: 0,
    length: 118,
    diameter: 46,
    n0: airRefractiveIndex(FRAUNHOFER.d),
    deltaN: 0.058,
    scaleHeight: 11.5,
    yGround: -23,
  };
  const arcticSurf = normalizeGrinSurface(arcticEl);
  const arcticNearIce = evaluateGrinField(arcticSurf, 62, -18, 0, FRAUNHOFER.d);
  const arcticUpper = evaluateGrinField(arcticSurf, 62, 12, 0, FRAUNHOFER.d);
  assert.ok(arcticNearIce.n > arcticUpper.n, 'Cold Arctic surface air must have higher refractive index than warm inversion air above');
  assert.ok(arcticNearIce.dndy < 0, `Arctic superior inversion must have dn/dy < 0, got ${arcticNearIce.dndy}`);

  // Launch upward-aimed grazing ray (+7°) from near the cold ice horizon -> arches smoothly DOWNWARD!
  const upRad = (7 * Math.PI) / 180;
  const arcticRes = integrateGrinRay2D(arcticSurf, arcticSurf.x1, -18, Math.cos(upRad), Math.sin(upRad), FRAUNHOFER.d);
  assert.ok(arcticRes.turningPoints.length >= 1, 'Arctic superior mirage must produce a downward-arching turning point');
  assert.ok(arcticRes.exitDy < -0.02, `Upward ray in Arctic Fata Morgana must arch smoothly DOWNWARD (exitDy < 0), got ${arcticRes.exitDy.toFixed(4)}`);
});

test('M17: Zero NaN/Infinity across all GRIN profiles (SELFOC, Desert Mirage, Arctic Superior), 3D skew, JSON roundtrip, and all existing 6 presets', () => {
  // 1. All 3 GRIN showcase modes from GRIN_PRESET (including extreme steep angles & cladding hits)
  const grinPreset = getPresetById('grin-mirage');
  assert.equal(grinPreset.id, 'grin-mirage');

  const grinCases = [
    { name: 'GRIN SELFOC Rod', elements: grinPreset.elements, source: grinPreset.source, sensorX: grinPreset.sensorX },
    { name: 'GRIN Desert Mirage', elements: grinPreset.compareElements, source: grinPreset.desertSource, sensorX: grinPreset.desertSensorX },
    { name: 'GRIN Arctic Superior', elements: grinPreset.splitBaselineElements, source: grinPreset.arcticSource, sensorX: grinPreset.arcticSensorX },
    {
      name: 'GRIN Extreme Steep Gradient (clamping safety)',
      elements: [{ id: 'g-ext', type: 'grin', profile: 'radial', x: 50, y: 0, length: 80, diameter: 44, n0: 1.65, g: 0.085, glass: 'N-SF11' }],
      source: { type: 'collimated', x: -20, y: 0, angleDeg: 14, beamHeight: 38, rayCount: 17, wavelengthCount: 9 },
      sensorX: 120,
    },
  ];

  for (const cfg of grinCases) {
    const tr = traceOpticalSystem(cfg.elements, cfg.source, { sensorX: cfg.sensorX, traceGhosts: true });
    assert.ok(tr.segments.length > 100, `${cfg.name} expected dense curved GRIN segments, got ${tr.segments.length}`);
    for (const seg of tr.segments) {
      assert.ok(
        Number.isFinite(seg.x1) && Number.isFinite(seg.y1) &&
        Number.isFinite(seg.x2) && Number.isFinite(seg.y2) &&
        Number.isFinite(seg.intensity),
        `${cfg.name} produced non-finite 2D segment`
      );
    }

    const diag = computeOpticalDiagnostics(cfg.elements, tr, cfg.sensorX, { beamHeight: cfg.source.beamHeight });
    assert.ok(Number.isFinite(diag.rmsRadiusMm) && Number.isFinite(diag.transmissionPct));

    const skew = analyze3DOpticalSystem(cfg.elements, {
      sensorX: cfg.sensorX,
      source: cfg.source,
      fieldAngles: [0, 7],
      rings: 3,
      includeSkewFan: true,
    });
    assert.ok(skew && Number.isFinite(skew.activeSpot.rmsRadiusMm), `${cfg.name} 3D skew analysis produced NaN`);

    // Lossless JSON prescription roundtrip for GRIN elements
    const jsonText = exportPrescriptionJSON({ elements: cfg.elements, sensorX: cfg.sensorX, source: cfg.source }, { name: cfg.name });
    const imp = importPrescriptionJSON(jsonText);
    assert.equal(imp.ok, true, `${cfg.name} JSON roundtrip failed: ${imp.error}`);
    assert.equal(imp.prescription.elements.length, cfg.elements.length);
    assert.equal(imp.prescription.elements[0].type, 'grin');
    assert.equal(imp.prescription.elements[0].profile, cfg.elements[0].profile);
  }

  // 2. Verify all 6 existing presets remain 100% finite and unregressed
  assert.equal(PRESETS.length, 6);
  for (const preset of PRESETS) {
    const tr = traceOpticalSystem(preset.elements, preset.source, { sensorX: preset.sensorX, traceGhosts: true });
    assert.ok(tr.segments.length > 20, `Preset ${preset.id} produced too few segments`);
    for (const seg of tr.segments) {
      assert.ok(
        Number.isFinite(seg.x1) && Number.isFinite(seg.y1) &&
        Number.isFinite(seg.x2) && Number.isFinite(seg.y2) &&
        Number.isFinite(seg.intensity),
        `Preset ${preset.id} produced non-finite segment`
      );
    }
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// M18: Real Image Upload & GPU Spatially-Varying Lens Convolution Camera
// ═══════════════════════════════════════════════════════════════════════════

test('M18: Radially varying optical field profile extraction returns finite distortion %, vignetting in [0,1], R/G/B lateral color shift, and T/S blur radii across 0°/7°/14°', () => {
  assert.deepEqual(CAMERA_FIELD_ANGLES, [0, 7, 14]);
  assert.equal(CAMERA_SCENES.length, 4);
  assert.equal(normalizeCameraScene('res-chart'), 'iso-chart');
  assert.equal(normalizeCameraScene('photo'), 'photo');

  const testCases = [
    ...PRESETS.map((p) => ({ name: p.id, preset: p })),
    { name: 'grin-mirage', preset: GRIN_PRESET },
  ];

  for (const { name, preset } of testCases) {
    const tr = traceOpticalSystem(preset.elements, preset.source, { sensorX: preset.sensorX, traceGhosts: true });
    const diag = computeOpticalDiagnostics(preset.elements, tr, preset.sensorX, {
      beamHeight: preset.source.beamHeight,
      ...preset.opticsHints,
    });
    diag.skew3d = analyze3DOpticalSystem(preset.elements, {
      sensorX: preset.sensorX,
      source: preset.source,
      fieldAngles: [0, 7, 14],
      rings: 4,
      ghostEnergyRatio: diag.ghostEnergyRatio,
    });

    const fp = extractLensFieldProfile(preset.elements, diag, {
      sensorX: preset.sensorX,
      source: preset.source,
      blades: preset.opticsHints?.apertureBlades ?? 9,
      anamorphicSqueeze: preset.opticsHints?.anamorphicSqueeze ?? 1.0,
    });

    assert.equal(fp.fields.length, 3, `${name} must extract 3 radial field nodes (0°/7°/14°)`);
    assert.ok(Number.isFinite(fp.distortionPct7) && Math.abs(fp.distortionPct7) <= 30, `${name} finite distortionPct7`);
    assert.ok(Number.isFinite(fp.distortionPct14) && Math.abs(fp.distortionPct14) <= 30, `${name} finite distortionPct14`);
    assert.ok(Number.isFinite(fp.distK1) && Number.isFinite(fp.distK2), `${name} finite distortion polynomial k1/k2`);
    assert.ok(Number.isFinite(fp.lcaRed) && Number.isFinite(fp.lcaBlue), `${name} finite lateral CA R/B shifts`);
    assert.ok(Number.isFinite(fp.lateralCaUm) && fp.lateralCaUm >= 0, `${name} finite non-negative lateralCaUm`);
    assert.ok(fp.blades >= 5 && fp.blades <= 13, `${name} blades within 5..13`);

    for (let i = 0; i < 3; i++) {
      const f = fp.fields[i];
      assert.equal(f.angleDeg, CAMERA_FIELD_ANGLES[i]);
      assert.ok(Number.isFinite(fp.vignette[i]) && fp.vignette[i] >= 0 && fp.vignette[i] <= 1, `${name} vig[${i}] out of [0,1]`);
      assert.ok(Number.isFinite(fp.blurT[i]) && fp.blurT[i] >= 0 && fp.blurT[i] < 0.2, `${name} blurT[${i}] invalid`);
      assert.ok(Number.isFinite(fp.blurS[i]) && fp.blurS[i] >= 0 && fp.blurS[i] < 0.2, `${name} blurS[${i}] invalid`);
      assert.ok(Number.isFinite(f.rmsT) && f.rmsT >= 0 && Number.isFinite(f.rmsS) && f.rmsS >= 0, `${name} T/S rms invalid`);
      assert.ok(Number.isFinite(fp.rgbBlurScale[i]) && fp.rgbBlurScale[i] > 0, `${name} rgbBlurScale[${i}] invalid`);
    }

    // Physical cos^4(14°) ≈ 0.886 guarantees corner vignetting is strictly below on-axis 1.0
    assert.ok(
      fp.vignette[2] < fp.vignette[0] && fp.vignette[2] <= 0.89,
      `${name} corner vignetting (${fp.vignette[2].toFixed(3)}) must be attenuated by >= cos⁴(14°)`
    );
  }

  // Verify standalone call without precomputed diagnostics still computes valid Double-Gauss profile
  const dg = getPresetById('double-gauss');
  const standalone = extractLensFieldProfile(dg.elements, null, { sensorX: dg.sensorX, source: dg.source });
  assert.equal(standalone.valid, true);
  assert.ok(standalone.vignette[2] < 0.89 && standalone.vignette[2] > 0.08);
  assert.ok(standalone.fields[2].rmsT >= 0 && standalone.fields[2].rmsS >= 0);
});

test('M18: CPU fallback convolution preserves [0,255] bounds, exhibits radial corner vignetting attenuation, produces measurable RGB edge separation under lateral CA, and honors Raw/Lens split', () => {
  const W = 72;
  const H = 48;

  // 1. Uniform bright target -> verifies exact radial corner vignetting attenuation vs. center
  const uniformSrc = generateProceduralScenePixels('uniform', W, H);
  const vigProfile = {
    distK1: 0,
    distK2: 0,
    blurT: [0.004, 0.008, 0.014],
    blurS: [0.004, 0.010, 0.018],
    vignette: [1.0, 0.86, 0.54],
    lcaRed: 0,
    lcaBlue: 0,
    rgbBlurScale: [1.0, 1.0, 1.0],
    blades: 9,
    ringWeight: 0.45,
    petzvalSwirl: 0.35,
    catEye: 0.3,
    anamorphicSqueeze: 1.0,
    veilingGlare: 0,
    flareTint: [0.7, 0.85, 1.0],
  };

  const vigOut = convolveImageCPU(uniformSrc.data, W, H, vigProfile);
  assert.equal(vigOut.length, W * H * 4);
  for (let i = 0; i < vigOut.length; i += 4) {
    assert.ok(vigOut[i] >= 0 && vigOut[i] <= 255);
    assert.ok(vigOut[i + 1] >= 0 && vigOut[i + 1] <= 255);
    assert.ok(vigOut[i + 2] >= 0 && vigOut[i + 2] <= 255);
    assert.equal(vigOut[i + 3], 255);
  }

  const pxLum = (buf, x, y) => {
    const o = (y * W + x) * 4;
    return (buf[o] + buf[o + 1] + buf[o + 2]) / 3;
  };
  const centerLum = pxLum(vigOut, W >> 1, H >> 1);
  const cornerLum = 0.25 * (
    pxLum(vigOut, 2, 2) +
    pxLum(vigOut, W - 3, 2) +
    pxLum(vigOut, 2, H - 3) +
    pxLum(vigOut, W - 3, H - 3)
  );
  assert.ok(
    cornerLum < centerLum * 0.85,
    `Corners (${cornerLum.toFixed(1)}) must exhibit clear radial vignetting attenuation vs center (${centerLum.toFixed(1)})`
  );

  // 2. White impulse image -> verifies PSF spread & [0,255] energy bounds
  const impulseSrc = generateProceduralScenePixels('impulse', W, H);
  const impOut = convolveImageCPU(impulseSrc.data, W, H, {
    ...vigProfile,
    blurT: [0.025, 0.032, 0.045],
    blurS: [0.025, 0.038, 0.055],
    veilingGlare: 0.22,
  });
  let nonZeroNeighbors = 0;
  const cx = W >> 1;
  const cy = H >> 1;
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (Math.hypot(dx, dy) >= 2 && pxLum(impOut, cx + dx, cy + dy) > 15) {
        nonZeroNeighbors++;
      }
    }
  }
  assert.ok(nonZeroNeighbors >= 4, 'Defocused PSF kernel must spread white impulse into surrounding bokeh footprint');

  // 3. High-contrast grid & vertical edge bar -> measurable RGB edge separation under non-zero lateral CA
  const gridSrc = generateProceduralScenePixels('grid', W, H);
  const zeroCaOut = convolveImageCPU(gridSrc.data, W, H, {
    ...vigProfile,
    blurT: [0.001, 0.001, 0.001],
    blurS: [0.001, 0.001, 0.001],
    lcaRed: 0,
    lcaBlue: 0,
  });
  const strongCaOut = convolveImageCPU(gridSrc.data, W, H, {
    ...vigProfile,
    blurT: [0.001, 0.001, 0.001],
    blurS: [0.001, 0.001, 0.001],
    lcaRed: 0.032,
    lcaBlue: -0.032,
  });

  // Measure max |R - B| near the high-contrast right vertical white bar (x ≈ 0.84 * W, away from horizontal grid lines)
  let maxDeltaZeroCa = 0;
  let maxDeltaStrongCa = 0;
  const probeY = (H >> 1) + 3;
  for (let x = Math.floor(W * 0.72); x < W - 2; x++) {
    const o = (probeY * W + x) * 4;
    const d0 = Math.abs(zeroCaOut[o] - zeroCaOut[o + 2]);
    const d1 = Math.abs(strongCaOut[o] - strongCaOut[o + 2]);
    if (d0 > maxDeltaZeroCa) maxDeltaZeroCa = d0;
    if (d1 > maxDeltaStrongCa) maxDeltaStrongCa = d1;
  }
  assert.equal(maxDeltaZeroCa, 0, `Zero lateral CA on neutral monochrome grid must have 0 R-B shift, got ${maxDeltaZeroCa}`);
  assert.ok(
    maxDeltaStrongCa >= 35,
    `Non-zero lateral CA must produce strong measurable RGB edge separation, got max|R-B|=${maxDeltaStrongCa}`
  );

  // 4. Split-screen wipe (splitPos = 0.5) preserves exact raw input on left half while convolving right half
  const splitOut = convolveImageCPU(uniformSrc.data, W, H, vigProfile, { splitPos: 0.5 });
  const leftOff = ((H >> 1) * W + 4) * 4;
  assert.equal(splitOut[leftOff], uniformSrc.data[leftOff], 'Left side of 50% split must match raw input exactly');
  assert.equal(splitOut[leftOff + 1], uniformSrc.data[leftOff + 1]);
  assert.equal(splitOut[leftOff + 2], uniformSrc.data[leftOff + 2]);
  const rightCornerLum = pxLum(splitOut, W - 3, 2);
  assert.ok(
    rightCornerLum < uniformSrc.data[0] * 0.85,
    `Right side of 50% split (${rightCornerLum.toFixed(1)}) must apply optical vignetting vs raw (${uniformSrc.data[0]})`
  );
});

test('M18: GLSL ES 3.00 spatially-varying camera shaders satisfy contract and LensCameraSimulator falls back cleanly without WebGL2', () => {
  for (const [name, src] of [
    ['CAMERA_VERT_GLSL', CAMERA_VERT_GLSL],
    ['CAMERA_CONVOLVE_FRAG_GLSL', CAMERA_CONVOLVE_FRAG_GLSL],
  ]) {
    assert.ok(src.trimStart().startsWith('#version 300 es'), `${name} must declare #version 300 es`);
    assert.ok(src.includes('precision highp float;'), `${name} must declare precision highp float`);
    assert.ok(src.includes('void main()'), `${name} must define void main()`);
  }

  // Verify every required physical optical kernel & uniform is present in fragment shader
  const requiredTokens = [
    'u_sceneTex',
    'u_splitPos',
    'u_distK1',
    'u_distK2',
    'u_blurT',
    'u_blurS',
    'u_vignette',
    'u_lcaRed',
    'u_lcaBlue',
    'u_rgbBlurScale',
    'u_blades',
    'u_ringWeight',
    'u_petzvalSwirl',
    'u_catEye',
    'u_anamorphicSqueeze',
    'u_veilingGlare',
    'polygonApertureMask',
    'interpField3',
    'linearToSrgb',
  ];
  for (const tok of requiredTokens) {
    assert.ok(CAMERA_CONVOLVE_FRAG_GLSL.includes(tok), `CAMERA_CONVOLVE_FRAG_GLSL missing required token ${tok}`);
  }

  // Headless Node fallback with null canvas or null WebGL2 context never throws
  const simHeadless = new LensCameraSimulator({ canvas: null });
  assert.equal(simHeadless.isWebGLAvailable(), false);
  assert.equal(simHeadless.getStatus().backend, 'cpu-fallback');

  const simNullGl = new LensCameraSimulator({ canvas: { getContext: () => null } });
  assert.equal(simNullGl.isWebGLAvailable(), false);
  assert.match(simNullGl.getStatus().fallbackReason || '', /WebGL2 unsupported/i);
});

// ═══════════════════════════════════════════════════════════════════════════
// M19: Interactive Seidel Aberration Breakdown & Ray Fan (Rayleigh) Plots
// ═══════════════════════════════════════════════════════════════════════════

test('M19: Seidel surface contributions sum identically to system totals across all 7 terms (S1..S5, CL, CT) and satisfy exact aspheric SA cancellation', () => {
  assert.equal(SEIDEL_TERMS.length, 7);
  assert.equal(RAYFAN_WAVELENGTHS.length, 3);
  assert.deepEqual(RAYFAN_FIELD_ANGLES, [0, 7, 14]);

  const axialPresetIds = ['double-gauss', 'petzval', 'achromat', 'anamorphic'];
  const termKeys = ['S1', 'S2', 'S3', 'S4', 'S5', 'CL', 'CT'];

  for (const id of axialPresetIds) {
    const preset = PRESETS.find((p) => p.id === id);
    assert.ok(preset, `Missing preset ${id}`);
    const res = computeSeidelAberrations(preset.elements, {
      fieldAngleDeg: 14,
      source: preset.source,
    });

    assert.equal(res.valid, true, `${id} should produce valid Seidel breakdown`);
    assert.ok(res.surfaces.length >= 3, `${id} must have >= 3 sequential surfaces`);
    assert.ok(Number.isFinite(res.lagrangeInvariant) && Math.abs(res.lagrangeInvariant) > 0.1);

    for (const key of termKeys) {
      let sum = 0;
      for (const surf of res.surfaces) {
        assert.ok(Number.isFinite(surf[key]), `${id} ${surf.code}.${key} must be finite`);
        sum += surf[key];
      }
      assert.ok(
        Math.abs(sum - res.totals[key]) < 1e-12,
        `${id} ${key} surface sum (${sum}) must match total (${res.totals[key]})`
      );
    }
  }

  // Exact analytical check: parabolic mirror (k = -1) with object at infinity has exact zero Spherical Aberration S1 = 0
  const parabolicMirror = [{
    id: 'parab-m1',
    type: 'mirror',
    name: 'Parabolic Primary',
    x: 40,
    r: -120,
    k: -1.0,
    rotation: 0,
    diameter: 40,
  }];
  const sParab = computeSeidelAberrations(parabolicMirror, { fieldAngleDeg: 7, source: { beamHeight: 30 } });
  assert.equal(sParab.valid, true);
  assert.ok(Math.abs(sParab.totals.S1) < 1e-12, `Parabolic mirror S1=${sParab.totals.S1} must vanish identically`);
  assert.equal(sParab.totals.CL, 0, 'Mirror must have zero axial chromatic aberration');
  assert.equal(sParab.totals.CT, 0, 'Mirror must have zero lateral chromatic aberration');

  // Exact analytical check: Cartesian oval refracting surface (k = -1/n^2) focusing collimated beam inside glass has S1 = 0
  const nBK7 = refractiveIndex('N-BK7', FRAUNHOFER.d);
  const cartesianFront = [{
    id: 'cart-l1',
    type: 'lens',
    x: 20,
    r1: 50,
    r2: 0,
    k1: -1 / (nBK7 * nBK7),
    thickness: 8,
    diameter: 30,
    glass: 'N-BK7',
  }];
  const sCart = computeSeidelAberrations(cartesianFront, { fieldAngleDeg: 7, source: { beamHeight: 20 } });
  assert.ok(
    Math.abs(sCart.surfaces[0].S1) < 1e-12,
    `Cartesian oval front surface S1=${sCart.surfaces[0].S1} must vanish identically`
  );
});

test('M19: Petzval sum S_IV matches exact -sum(c_j * Delta(1/n_j)) invariant across all axial systems', () => {
  for (const id of ['double-gauss', 'petzval', 'achromat', 'anamorphic']) {
    const preset = PRESETS.find((p) => p.id === id);
    const seidel = computeSeidelAberrations(preset.elements, {
      fieldAngleDeg: 14,
      source: preset.source,
    });
    assert.equal(seidel.valid, true);

    // Independently compute -sum_j c_j * (1/n'_j - 1/n_j) directly from extracted sequential surfaces
    const { surfaces } = extractSequentialSeidelSurfaces(preset.elements, FRAUNHOFER.d);
    let directInvariant = 0;
    for (const s of surfaces) {
      directInvariant += -s.c * (1 / s.n2 - 1 / s.n1);
    }

    const H2 = seidel.lagrangeInvariant * seidel.lagrangeInvariant;
    const expectedS4 = H2 * directInvariant;
    const skewPetzval = -computePetzvalCurvature(preset.elements, FRAUNHOFER.d);

    assert.ok(
      Math.abs(seidel.petzvalSum - directInvariant) < 1e-12,
      `${id} petzvalSum (${seidel.petzvalSum}) must equal -sum(c*Delta(1/n)) (${directInvariant})`
    );
    assert.ok(
      Math.abs(seidel.totals.S4 - expectedS4) < 1e-12,
      `${id} S4 (${seidel.totals.S4}) must equal H^2 * (-sum(c*Delta(1/n))) (${expectedS4})`
    );
    assert.ok(
      Math.abs(seidel.petzvalSum - skewPetzval) < 1e-12,
      `${id} petzvalSum (${seidel.petzvalSum}) must agree with skew-raytracer Petzval (${skewPetzval})`
    );
  }
});

test('M19: Achromatic Doublet axial color |C_L| is strictly much smaller than an equivalent single Crown lens', () => {
  const achPreset = PRESETS.find((p) => p.id === 'achromat');
  const sAch = computeSeidelAberrations(achPreset.elements, {
    fieldAngleDeg: 14,
    source: achPreset.source,
  });
  const eflAch = sAch.paraxial.efl;
  assert.ok(Number.isFinite(eflAch) && eflAch > 50, `Expected valid Achromat EFL, got ${eflAch}`);

  // Construct an equivalent-EFL single N-BK7 Crown biconvex lens with identical stop & entrance pupil
  const nCrown = refractiveIndex('N-BK7', FRAUNHOFER.d);
  const rEquiv = 2 * (nCrown - 1) * eflAch;
  const crownSinglet = [
    {
      id: 'crown-singlet',
      type: 'lens',
      name: 'N-BK7 Crown Singlet',
      x: 34,
      r1: rEquiv,
      r2: -rEquiv,
      thickness: 9.0,
      diameter: 44,
      glass: 'N-BK7',
    },
    achPreset.elements[1], // identical iris stop
  ];
  const sCrown = computeSeidelAberrations(crownSinglet, {
    fieldAngleDeg: 14,
    source: achPreset.source,
  });

  // Verify Achromat internal surface cancellation (positive crown + negative flint surfaces)
  const hasPosCL = sAch.surfaces.some((s) => s.CL > 0.01);
  const hasNegCL = sAch.surfaces.some((s) => s.CL < -0.01);
  assert.ok(hasPosCL && hasNegCL, 'Achromatic doublet must exhibit opposing positive & negative surface C_L terms');

  assert.ok(
    Math.abs(sAch.totals.CL) < Math.abs(sCrown.totals.CL) * 0.02,
    `Achromat |C_L| (${Math.abs(sAch.totals.CL).toFixed(6)}) must be < 2% of single Crown lens |C_L| (${Math.abs(sCrown.totals.CL).toFixed(6)})`
  );

  // Also verify Canon-DO Hybrid Refractive-Diffractive Achromat cancels C_L via negative diffractive Abbe V_d
  const doePreset = PRESETS.find((p) => p.id === 'diffractive-doe');
  const sHybridDO = computeSeidelAberrations(doePreset.compareElements, {
    fieldAngleDeg: 14,
    source: { beamHeight: doePreset.hybridBeamHeight },
  });
  const sBareSinglet = computeSeidelAberrations(doePreset.splitBaselineElements, {
    fieldAngleDeg: 14,
    source: { beamHeight: doePreset.hybridBeamHeight },
  });
  assert.ok(
    Math.abs(sHybridDO.totals.CL) < Math.abs(sBareSinglet.totals.CL) * 0.02,
    `Hybrid DO |C_L| (${Math.abs(sHybridDO.totals.CL).toFixed(6)}) must be < 2% of bare N-BK7 singlet (${Math.abs(sBareSinglet.totals.CL).toFixed(6)})`
  );
});

test('M19: Symmetric Double-Gauss cancels odd aberrations (Coma S_II & Distortion S_V) significantly compared to an asymmetric singlet', () => {
  const dgPreset = PRESETS.find((p) => p.id === 'double-gauss');
  const sDG = computeSeidelAberrations(dgPreset.elements, {
    fieldAngleDeg: 14,
    source: dgPreset.source,
  });

  // Asymmetric fast meniscus/plano-convex singlet of matching ~50mm EFL with stop displaced behind lens
  const asymSinglet = [
    {
      id: 'asym-l1',
      type: 'lens',
      name: 'Asymmetric Fast Singlet',
      x: 15,
      r1: 30.0,
      r2: -220.0,
      thickness: 9.0,
      diameter: 42,
      glass: 'N-BK7',
    },
    {
      id: 'asym-stop',
      type: 'aperture',
      x: 42.5,
      diameter: 34,
    },
  ];
  const sAsym = computeSeidelAberrations(asymSinglet, {
    fieldAngleDeg: 14,
    source: dgPreset.source,
  });

  // Verify strong per-surface cancellation inside Double-Gauss (front vs rear halves oppose each other)
  const dgSumAbsS5 = sDG.surfaces.reduce((acc, s) => acc + Math.abs(s.S5), 0);
  assert.ok(
    Math.abs(sDG.totals.S5) < dgSumAbsS5 * 0.25,
    `Double-Gauss distortion |S5| (${Math.abs(sDG.totals.S5).toFixed(4)}) must strongly cancel surface sum (${dgSumAbsS5.toFixed(4)})`
  );

  // Compare directly against asymmetric singlet
  assert.ok(
    Math.abs(sDG.totals.S2) < Math.abs(sAsym.totals.S2) * 0.7,
    `Double-Gauss Coma |S2| (${Math.abs(sDG.totals.S2).toFixed(4)}) must be significantly smaller than asymmetric singlet (${Math.abs(sAsym.totals.S2).toFixed(4)})`
  );
  assert.ok(
    Math.abs(sDG.totals.S5) < Math.abs(sAsym.totals.S5) * 0.2,
    `Double-Gauss Distortion |S5| (${Math.abs(sDG.totals.S5).toFixed(4)}) must be dramatically smaller than asymmetric singlet (${Math.abs(sAsym.totals.S5).toFixed(4)})`
  );
});

test('M19: On-axis tangential ray fan is odd-symmetric Δy(-Py) = -Δy(Py) within 1e-5 mm and polychromatic F/d/C fans have zero NaN across all presets', () => {
  // 1. Strict odd symmetry check on rotationally symmetric axial presets at 0° field
  for (const id of ['double-gauss', 'petzval', 'achromat']) {
    const preset = PRESETS.find((p) => p.id === id);
    const fan0 = traceRayFan(preset.elements, {
      fieldAngleDeg: 0,
      sensorX: preset.sensorX,
      source: preset.source,
      samples: 41,
    });

    assert.equal(fan0.valid, true, `${id} 0° ray fan must be valid`);
    assert.equal(fan0.tangential.length, 3, 'Expected F, d, C tangential bands');
    assert.equal(fan0.sagittal.length, 3, 'Expected F, d, C sagittal bands');

    for (const band of fan0.tangential) {
      const n = band.points.length;
      assert.equal(n, 41);
      let checkedPairs = 0;
      for (let i = 0; i < (n - 1) / 2; i++) {
        const a = band.points[i];
        const b = band.points[n - 1 - i];
        assert.ok(Math.abs(a.p + b.p) < 1e-12, 'Pupil coordinates must be exact opposite pairs');
        if (!a.vignetted && !b.vignetted) {
          checkedPairs++;
          const oddErr = Math.abs(a.delta + b.delta);
          assert.ok(
            oddErr < 1e-5,
            `${id} ${band.id} on-axis tangential fan odd-symmetry violation at p=${b.p.toFixed(2)}: |Δy(-p)+Δy(p)|=${oddErr}`
          );
        }
      }
      assert.ok(checkedPairs >= 10, `${id} ${band.id} must have >=10 transmitted symmetric pupil pairs`);
    }

    // Center d-line ray has zero aberration relative to chief ray
    const dBand = fan0.tangential.find((b) => b.id === 'd');
    const centerPt = dBand.points[20];
    assert.equal(centerPt.p, 0);
    assert.ok(Math.abs(centerPt.delta) < 1e-12, `${id} center chief ray delta must be 0`);
  }

  // 2. Zero NaN / Infinity across ALL 6 topbar presets + GRIN preset for both Seidel & multi-field Ray Fans (0°/7°/14°)
  const allPresets = [...PRESETS, GRIN_PRESET];
  for (const preset of allPresets) {
    const seidel = computeSeidelAberrations(preset.elements, {
      fieldAngleDeg: 14,
      source: preset.source,
    });
    assert.ok(Number.isFinite(seidel.lagrangeInvariant), `${preset.id} lagrangeInvariant finite`);
    assert.ok(Number.isFinite(seidel.petzvalSum), `${preset.id} petzvalSum finite`);
    for (const term of SEIDEL_TERMS) {
      assert.ok(Number.isFinite(seidel.totals[term.key]), `${preset.id} totals.${term.key} finite`);
      assert.ok(Number.isFinite(seidel.wavefrontTotals[term.key]), `${preset.id} wavefrontTotals.${term.key} finite`);
      assert.equal(typeof formatSeidelValue(seidel.totals[term.key], 'mm'), 'string');
      assert.equal(typeof formatSeidelValue(seidel.wavefrontTotals[term.key], 'waves'), 'string');
    }

    const multi = computeMultiFieldRayFans(preset.elements, {
      fieldAngles: [0, 7, 14],
      sensorX: preset.sensorX,
      source: preset.source,
      samples: 25,
    });
    assert.ok(Number.isFinite(multi.globalMaxDeltaMm) && multi.globalMaxDeltaMm >= 0, `${preset.id} finite globalMaxDeltaMm`);
    for (const ang of [0, 7, 14]) {
      const fan = multi.byField[ang];
      assert.ok(fan && Number.isFinite(fan.chiefY) && Number.isFinite(fan.chiefZ), `${preset.id} θ=${ang}° finite chief`);
      for (const series of [...fan.tangential, ...fan.sagittal]) {
        for (const pt of series.points) {
          assert.ok(Number.isFinite(pt.p), `${preset.id} θ=${ang}° pupil p finite`);
          if (!pt.vignetted) {
            assert.ok(Number.isFinite(pt.delta), `${preset.id} θ=${ang}° non-vignetted delta finite`);
          }
        }
      }
    }
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// M20: Thermal Focus Shift (dn/dT + CTE) & Mechanical Tolerance Monte-Carlo
// ═══════════════════════════════════════════════════════════════════════════

test('M20: All 8 catalog glasses expose authentic Schott thermal data, air index drops with T, and T = 20°C produces exact Δf = 0', () => {
  assert.equal(REF_TEMP_C, 20);
  assert.equal(THERMAL_REF_C, 20);

  // Air refractive index decreases with temperature (dn_air/dT ≈ -0.93 ppm/K)
  const nAir20 = airRefractiveIndexAtTemp(FRAUNHOFER.d, 20);
  const nAir70 = airRefractiveIndexAtTemp(FRAUNHOFER.d, 70);
  assert.ok(nAir20 > 1.00025 && nAir20 < 1.00030, `nAir(20°C)=${nAir20} out of range`);
  assert.ok(nAir70 < nAir20, `Ambient air index must drop with heating: ${nAir70} vs ${nAir20}`);

  for (const id of Object.keys(GLASS_CATALOG)) {
    const tc = glassThermalCoeffs(id);
    assert.ok(Number.isFinite(tc.ctePpm) && tc.ctePpm > 0, `${id} CTE must be positive finite`);
    assert.ok(Number.isFinite(tc.dndtAbsPpm) && Number.isFinite(tc.dndtRelPpm), `${id} dn/dT finite`);
    // At T = 20°C, refractiveIndex(id, d, 20, 0) === refractiveIndex(id, d) identically
    assert.equal(refractiveIndex(id, FRAUNHOFER.d, 20, 0), refractiveIndex(id, FRAUNHOFER.d));
  }

  // CaF2 has strongly negative dn/dT while N-SF11 has strongly positive dn/dT
  assert.ok(glassThermalCoeffs('CAF2').dndtRelPpm < -8.0, 'CaF2 must have strongly negative relative dn/dT');
  assert.ok(glassThermalCoeffs('N-SF11').dndtRelPpm > 6.0, 'N-SF11 must have strongly positive relative dn/dT');

  // At T = 20°C, thermal focus shift Δf, barrel shift, and net defocus are identically 0 across all barrels
  const dg = getPresetById('double-gauss');
  for (const barrelId of Object.keys(BARREL_MATERIALS)) {
    const pt20 = evaluateThermalPoint(dg.elements, dg.sensorX, 20, barrelId, { source: dg.source });
    assert.equal(pt20.valid, true);
    assert.equal(pt20.opticalFocusShiftUm, 0, `${barrelId} at 20°C must have exact 0 opticalFocusShiftUm`);
    assert.equal(pt20.barrelShiftUm, 0, `${barrelId} at 20°C must have exact 0 barrelShiftUm`);
    assert.equal(pt20.netDefocusUm, 0, `${barrelId} at 20°C must have exact 0 netDefocusUm`);
    assert.equal(pt20.deltaEflUm, 0, `${barrelId} at 20°C must have exact 0 deltaEflUm`);
  }
});

test('M20: Heating to +70°C shifts focal plane and CaF2 (negative dn/dT) shifts opposite to N-SF11 (positive dn/dT)', () => {
  // Build two matched positive ~100 mm EFL biconvex singlets: CaF2 vs N-SF11
  const makeSinglet = (glassId) => {
    const nd = refractiveIndex(glassId, FRAUNHOFER.d);
    const R = 2 * (nd - 1) * 100; // Thin-lens f ≈ 100 mm
    const els = [{
      id: `lens-${glassId}`,
      type: 'lens',
      name: `${glassId} Singlet`,
      x: 30,
      r1: R,
      r2: -R,
      thickness: 6.0,
      diameter: 32,
      glass: glassId,
      coating: 'mgf2',
    }];
    const abcd = computeParaxialABCD(els, FRAUNHOFER.d, 20);
    return { els, sensorX: abcd.focalX };
  };

  const caf2 = makeSinglet('CAF2');
  const sf11 = makeSinglet('N-SF11');
  const src = { x: -20, y: 0, beamHeight: 20 };

  const ptCaf2Hot = evaluateThermalPoint(caf2.els, caf2.sensorX, 70, 'invar', { source: src });
  const ptSf11Hot = evaluateThermalPoint(sf11.els, sf11.sensorX, 70, 'invar', { source: src });

  assert.equal(ptCaf2Hot.valid, true);
  assert.equal(ptSf11Hot.valid, true);

  // CaF2 has negative dn/dT + high CTE -> focal length lengthens strongly (+Δf > +150 µm at +70°C on f=100mm)
  assert.ok(
    ptCaf2Hot.opticalFocusShiftUm > 150,
    `CaF2 +70°C optical focus shift expected > +150 µm, got ${ptCaf2Hot.opticalFocusShiftUm.toFixed(2)} µm`
  );
  // N-SF11 has strongly positive dn/dT -> focal length shortens (-Δf < -10 µm at +70°C on f=100mm)
  assert.ok(
    ptSf11Hot.opticalFocusShiftUm < -10,
    `N-SF11 +70°C optical focus shift expected < -10 µm, got ${ptSf11Hot.opticalFocusShiftUm.toFixed(2)} µm`
  );
  // Strictly opposite directions!
  assert.ok(
    ptCaf2Hot.opticalFocusShiftUm * ptSf11Hot.opticalFocusShiftUm < 0,
    `CaF2 (${ptCaf2Hot.opticalFocusShiftUm.toFixed(1)} µm) and N-SF11 (${ptSf11Hot.opticalFocusShiftUm.toFixed(1)} µm) must shift in opposite directions`
  );
  // Cooling to -40°C flips the sign of shift for CaF2
  const ptCaf2Cold = evaluateThermalPoint(caf2.els, caf2.sensorX, -40, 'invar', { source: src });
  assert.ok(
    ptCaf2Cold.opticalFocusShiftUm < -180,
    `CaF2 -40°C optical focus shift expected < -180 µm, got ${ptCaf2Cold.opticalFocusShiftUm.toFixed(2)} µm`
  );
});

test('M20: Aluminum (23.1 ppm/K) vs. Invar (1.2 ppm/K) barrel alters net thermal defocus & passive athermalization', () => {
  // 100mm EFL CaF2 lens: positive optical focus shift (+~210 µm at +70°C) is strongly compensated by Aluminum barrel (+~112 µm) vs Invar (+~6 µm)
  const ndCaf2 = refractiveIndex('CAF2', FRAUNHOFER.d);
  const R = 2 * (ndCaf2 - 1) * 100;
  const caf2Lens = [{
    id: 'ath-caf2',
    type: 'lens',
    name: 'CaF2 Objective',
    x: 30,
    r1: R,
    r2: -R,
    thickness: 6.0,
    diameter: 32,
    glass: 'CAF2',
    coating: 'mgf2',
  }];
  const abcd = computeParaxialABCD(caf2Lens, FRAUNHOFER.d, 20);
  const src = { x: -20, y: 0, beamHeight: 20 };

  const thermAl = analyzeThermalPerformance(caf2Lens, {
    sensorX: abcd.focalX,
    source: src,
    temperatureC: 70,
    barrelId: 'aluminum',
  });
  const thermInv = analyzeThermalPerformance(caf2Lens, {
    sensorX: abcd.focalX,
    source: src,
    temperatureC: 70,
    barrelId: 'invar',
  });

  assert.equal(thermAl.valid, true);
  assert.equal(thermInv.valid, true);
  assert.ok(thermAl.current.barrelShiftUm > 80, `Aluminum barrel shift expected >80 µm, got ${thermAl.current.barrelShiftUm.toFixed(1)} µm`);
  assert.ok(thermInv.current.barrelShiftUm < 15, `Invar barrel shift expected <15 µm, got ${thermInv.current.barrelShiftUm.toFixed(1)} µm`);
  assert.ok(
    Math.abs(thermAl.current.netDefocusUm) < Math.abs(thermInv.current.netDefocusUm) - 60,
    `Aluminum barrel must significantly compensate CaF2 thermal defocus vs Invar: |Al|=${Math.abs(thermAl.current.netDefocusUm).toFixed(1)} µm vs |Invar|=${Math.abs(thermInv.current.netDefocusUm).toFixed(1)} µm`
  );
  assert.equal(thermAl.bestBarrelId, 'aluminum', 'Aluminum should be ranked best passive barrel for CaF2 singlet');

  // Conversely, for Fused Silica (negative optical focus shift), CFRP/Invar beats Aluminum cleanly
  const ndFs = refractiveIndex('FUSED-SILICA', FRAUNHOFER.d);
  const Rfs = 2 * (ndFs - 1) * 100;
  const fsLens = [{
    id: 'ath-fs',
    type: 'lens',
    name: 'Fused Silica Objective',
    x: 30,
    r1: Rfs,
    r2: -Rfs,
    thickness: 6.0,
    diameter: 32,
    glass: 'FUSED-SILICA',
    coating: 'mgf2',
  }];
  const abcdFs = computeParaxialABCD(fsLens, FRAUNHOFER.d, 20);
  const fsAl = evaluateThermalPoint(fsLens, abcdFs.focalX, 70, 'aluminum', { source: src });
  const fsInv = evaluateThermalPoint(fsLens, abcdFs.focalX, 70, 'invar', { source: src });
  assert.ok(
    Math.abs(fsInv.netDefocusUm) < Math.abs(fsAl.netDefocusUm) - 60,
    `Invar barrel must strictly beat Aluminum for Fused Silica: |Invar|=${Math.abs(fsInv.netDefocusUm).toFixed(1)} µm vs |Al|=${Math.abs(fsAl.netDefocusUm).toFixed(1)} µm`
  );
});

test('M20: Seeded Monte-Carlo is deterministic, satisfies min <= p50 <= p90 <= worst with yield in [0,100]%, and Aerospace beats Commercial grade', () => {
  const dg = getPresetById('double-gauss');

  const mcAeroA = runToleranceMonteCarlo(dg.elements, {
    sensorX: dg.sensorX,
    source: dg.source,
    grade: 'aerospace',
    trials: 60,
    seed: 133742,
  });
  const mcAeroB = runToleranceMonteCarlo(dg.elements, {
    sensorX: dg.sensorX,
    source: dg.source,
    grade: 'aerospace',
    trials: 60,
    seed: 133742,
  });

  assert.equal(mcAeroA.valid, true);
  assert.equal(mcAeroA.trials, 60);
  // Bit-for-bit deterministic reproducibility with identical seed
  assert.equal(mcAeroA.p50RmsUm, mcAeroB.p50RmsUm);
  assert.equal(mcAeroA.p90RmsUm, mcAeroB.p90RmsUm);
  assert.equal(mcAeroA.worstRmsUm, mcAeroB.worstRmsUm);
  assert.equal(mcAeroA.yieldPct, mcAeroB.yieldPct);

  // Exact percentile ordering & valid yield range
  assert.ok(mcAeroA.minRmsUm <= mcAeroA.p50RmsUm + 1e-12);
  assert.ok(mcAeroA.p50RmsUm <= mcAeroA.p90RmsUm + 1e-12);
  assert.ok(mcAeroA.p90RmsUm <= mcAeroA.worstRmsUm + 1e-12);
  assert.ok(mcAeroA.yieldPct >= 0 && mcAeroA.yieldPct <= 100);
  assert.ok(mcAeroA.sensitivities.length >= 5, 'Must produce ranked sensitivity list');
  assert.ok(
    mcAeroA.sensitivities[0].deltaRmsUm >= mcAeroA.sensitivities[mcAeroA.sensitivities.length - 1].deltaRmsUm,
    'Sensitivity list must be sorted descending by +ΔRMS impact'
  );

  // Compare Commercial vs Aerospace on the exact same lens & shared RMS spec threshold
  const mcComm = runToleranceMonteCarlo(dg.elements, {
    sensorX: dg.sensorX,
    source: dg.source,
    grade: 'commercial',
    trials: 60,
    seed: 133742,
    rmsSpecUm: mcAeroA.rmsSpecUm,
  });
  assert.equal(mcComm.valid, true);
  assert.equal(mcComm.rmsSpecUm, mcAeroA.rmsSpecUm);
  assert.ok(mcComm.minRmsUm <= mcComm.p50RmsUm + 1e-12);
  assert.ok(mcComm.p50RmsUm <= mcComm.p90RmsUm + 1e-12);
  assert.ok(mcComm.p90RmsUm <= mcComm.worstRmsUm + 1e-12);
  assert.ok(mcComm.yieldPct >= 0 && mcComm.yieldPct <= 100);

  // Aerospace must have strictly tighter P90 RMS AND strictly higher manufacturing yield than Commercial!
  assert.ok(
    mcAeroA.p90RmsUm < mcComm.p90RmsUm,
    `Aerospace P90 (${mcAeroA.p90RmsUm.toFixed(1)} µm) must be strictly tighter than Commercial P90 (${mcComm.p90RmsUm.toFixed(1)} µm)`
  );
  assert.ok(
    mcAeroA.yieldPct > mcComm.yieldPct,
    `Aerospace yield (${mcAeroA.yieldPct.toFixed(1)}%) must strictly exceed Commercial yield (${mcComm.yieldPct.toFixed(1)}%)`
  );
});

test('M20: Zero NaN/Infinity across all 6 topbar presets + GRIN preset for thermal sweeps (-40°C..+85°C) and Monte-Carlo runs', () => {
  const allPresets = [...PRESETS, GRIN_PRESET];
  for (const preset of allPresets) {
    const thermal = analyzeThermalPerformance(preset.elements, {
      sensorX: preset.sensorX,
      source: preset.source,
      temperatureC: 70,
      barrelId: 'titanium',
    });
    assert.ok(Number.isFinite(thermal.rayleighDofUm), `${preset.id} finite rayleighDofUm`);
    assert.ok(Number.isFinite(thermal.current.opticalFocusShiftUm), `${preset.id} finite opticalFocusShiftUm`);
    assert.ok(Number.isFinite(thermal.current.barrelShiftUm), `${preset.id} finite barrelShiftUm`);
    assert.ok(Number.isFinite(thermal.current.netDefocusUm), `${preset.id} finite netDefocusUm`);
    assert.ok(Number.isFinite(thermal.current.rmsSpotUm), `${preset.id} finite rmsSpotUm`);
    for (const pt of thermal.sweep) {
      assert.ok(
        Number.isFinite(pt.opticalFocusShiftUm) &&
        Number.isFinite(pt.barrelShiftUm) &&
        Number.isFinite(pt.netDefocusUm) &&
        Number.isFinite(pt.rmsSpotUm),
        `${preset.id} sweep @ ${pt.temperatureC}°C must be finite`
      );
    }

    const mc = runToleranceMonteCarlo(preset.elements, {
      sensorX: preset.sensorX,
      source: preset.source,
      grade: 'precision',
      trials: 30,
      seed: 90210,
      includeSensitivity: true,
    });
    assert.ok(Number.isFinite(mc.nominalRmsUm), `${preset.id} finite nominalRmsUm`);
    assert.ok(Number.isFinite(mc.meanRmsUm), `${preset.id} finite meanRmsUm`);
    assert.ok(Number.isFinite(mc.p50RmsUm), `${preset.id} finite p50RmsUm`);
    assert.ok(Number.isFinite(mc.p90RmsUm), `${preset.id} finite p90RmsUm`);
    assert.ok(Number.isFinite(mc.worstRmsUm), `${preset.id} finite worstRmsUm`);
    assert.ok(Number.isFinite(mc.yieldPct) && mc.yieldPct >= 0 && mc.yieldPct <= 100, `${preset.id} valid yieldPct`);
  }
});











