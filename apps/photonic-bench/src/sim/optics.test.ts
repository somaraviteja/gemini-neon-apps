import { describe, expect, it } from 'vitest';
import {
  abbeNumber,
  SELECTABLE_GLASSES,
  sellmeierIndex,
  wavelengthToSRGB,
} from './glass';
import {
  analyzeOpticalSystem,
  computeParaxialABCD,
  fresnelUnpolarized,
  OpticalSystem,
  passesApertureIris,
  snellRefract,
  thinFilmReflectance,
  traceRayNonSequential,
} from './optics';
import { OPTICAL_PRESETS } from './presets';

describe('Sellmeier Optical Glass Dispersion Catalog', () => {
  it('maintains strict normal dispersion ordering n(400nm) > n(587.6nm) > n(700nm) for all glasses', () => {
    for (const glass of SELECTABLE_GLASSES) {
      const nBlue = sellmeierIndex(glass, 400);
      const nYellow = sellmeierIndex(glass, 587.56);
      const nRed = sellmeierIndex(glass, 700);
      expect(nBlue).toBeGreaterThan(nYellow);
      expect(nYellow).toBeGreaterThan(nRed);
      expect(nRed).toBeGreaterThan(1.3);
    }
  });

  it('matches known Schott & crystal reference refractive indices n_d (587.56 nm)', () => {
    expect(sellmeierIndex('N-BK7', 587.56)).toBeCloseTo(1.5168, 3);
    expect(sellmeierIndex('N-SF11', 587.56)).toBeCloseTo(1.7847, 3);
    expect(sellmeierIndex('N-LASF9', 587.56)).toBeCloseTo(1.8503, 3);
    expect(sellmeierIndex('CaF2', 587.56)).toBeCloseTo(1.4338, 3);
    expect(sellmeierIndex('FUSED_SILICA', 587.56)).toBeCloseTo(1.4585, 3);
    expect(sellmeierIndex('DIAMOND', 587.56)).toBeCloseTo(2.4175, 2);
  });

  it('orders Abbe dispersion numbers accurately (CaF2 > N-BK7 > N-SF11)', () => {
    const vCaF2 = abbeNumber('CaF2');
    const vBK7 = abbeNumber('N-BK7');
    const vSF11 = abbeNumber('N-SF11');
    expect(vCaF2).toBeGreaterThan(90);
    expect(vBK7).toBeGreaterThan(60);
    expect(vSF11).toBeLessThan(28);
    expect(vCaF2).toBeGreaterThan(vBK7);
    expect(vBK7).toBeGreaterThan(vSF11);
  });

  it('maps spectral wavelengths cleanly to valid sRGB triplets', () => {
    const [rb, , bb] = wavelengthToSRGB(445);
    expect(bb).toBeGreaterThan(rb);
    const [rg, gg, bg] = wavelengthToSRGB(540);
    expect(gg).toBeGreaterThan(bg);
    expect(gg).toBeGreaterThan(rg * 0.8);
    const [rr, gr, br] = wavelengthToSRGB(650);
    expect(rr).toBeGreaterThan(br);
    expect(rr).toBeGreaterThan(gr);
  });
});

describe("Snell's Law & Total Internal Reflection (TIR)", () => {
  it("satisfies n1 * sin(theta1) = n2 * sin(theta2) across incidence angles", () => {
    const n1 = 1.0;
    const n2 = sellmeierIndex('N-SF11', 550);
    const normal = { x: 0, y: 0, z: -1 };

    for (const deg of [0, 15, 30, 45, 65, 80]) {
      const rad = (deg * Math.PI) / 180;
      const dir = { x: 0, y: Math.sin(rad), z: Math.cos(rad) };
      const res = snellRefract(dir, normal, n1, n2);
      expect(res.tir).toBe(false);

      const sinTheta1 = Math.sin(rad);
      const sinTheta2 = Math.hypot(res.dir.x, res.dir.y);
      expect(n1 * sinTheta1).toBeCloseTo(n2 * sinTheta2, 8);
    }
  });

  it('triggers Total Internal Reflection precisely beyond critical angle theta_c = asin(n2/n1)', () => {
    const n1 = sellmeierIndex('DIAMOND', 550); // ~2.42 -> theta_c ~ 24.4 deg
    const n2 = 1.0;
    const criticalRad = Math.asin(n2 / n1);
    const normal = { x: 0, y: 0, z: -1 };

    // Just below critical angle -> transmits
    const below = criticalRad - 0.01;
    const resBelow = snellRefract(
      { x: 0, y: Math.sin(below), z: Math.cos(below) },
      normal,
      n1,
      n2
    );
    expect(resBelow.tir).toBe(false);

    // Just above critical angle -> Total Internal Reflection
    const above = criticalRad + 0.01;
    const resAbove = snellRefract(
      { x: 0, y: Math.sin(above), z: Math.cos(above) },
      normal,
      n1,
      n2
    );
    expect(resAbove.tir).toBe(true);
    // Reflected ray has inverted z and preserved y
    expect(resAbove.dir.z).toBeCloseTo(-Math.cos(above), 8);
    expect(resAbove.dir.y).toBeCloseTo(Math.sin(above), 8);
  });
});

describe('Fresnel Equations & Thin-Film Anti-Reflective Interference', () => {
  it('conserves optical energy R + T = 1 for bare Fresnel across all angles including TIR', () => {
    const nAir = 1.0;
    const nGlass = sellmeierIndex('N-BK7', 550);

    for (let deg = 0; deg <= 89; deg += 7) {
      const cosI = Math.cos((deg * Math.PI) / 180);
      const fIn = fresnelUnpolarized(nAir, nGlass, cosI);
      expect(fIn.R + fIn.T).toBeCloseTo(1.0, 10);
      expect(fIn.R).toBeGreaterThanOrEqual(0);
      expect(fIn.T).toBeGreaterThanOrEqual(0);

      const fOut = fresnelUnpolarized(nGlass, nAir, cosI);
      expect(fOut.R + fOut.T).toBeCloseTo(1.0, 10);
    }
  });

  it("reproduces Brewster's angle zero p-polarized reflectance (Rp ≈ 0)", () => {
    const n1 = 1.0;
    const n2 = 1.52;
    const brewsterRad = Math.atan(n2 / n1);
    const res = fresnelUnpolarized(n1, n2, Math.cos(brewsterRad));
    expect(res.Rp).toBeLessThan(1e-10);
    expect(res.Rs).toBeGreaterThan(0.1);
  });

  it('reduces surface reflectance via quarter-wave MgF2 thin-film interference while conserving R + T = 1', () => {
    const wl = 550;
    const nGlass = sellmeierIndex('N-LASF9', wl); // ~1.85 -> bare R ~ 8.9%
    const nc = 1.38; // MgF2
    const quarterWaveNm = wl / (4 * nc); // ~99.64 nm

    const bare = fresnelUnpolarized(1.0, nGlass, 1.0);
    const coated = thinFilmReflectance(1.0, nGlass, 1.0, wl, nc, quarterWaveNm);
    const halfWave = thinFilmReflectance(1.0, nGlass, 1.0, wl, nc, quarterWaveNm * 2);

    expect(coated.R + coated.T).toBeCloseTo(1.0, 10);
    expect(coated.R).toBeLessThan(bare.R * 0.15); // dramatic AR suppression!
    // Half-wave optical thickness acts as an absentee layer -> matches bare reflectance
    expect(halfWave.R).toBeCloseTo(bare.R, 6);
  });
});

describe('Thin-Lens Focal Length Convergence & Optical System Analysis', () => {
  function makeThinSinglet(R1: number, R2: number, thickness = 1.2): OpticalSystem {
    return {
      id: 'test-singlet',
      name: 'Thin Singlet',
      subtitle: 'Test',
      elements: [
        {
          id: 'l1',
          kind: 'lens',
          name: 'Singlet',
          z: 0,
          thickness,
          apertureRadius: 15,
          front: { radiusY: R1 },
          back: { radiusY: R2 },
          glass: 'N-BK7',
          coatingIndex: 1.38,
          coatingThicknessNm: 99,
        },
      ],
      aperture: { enabled: false, z: -5, radius: 12, outerRadius: 20, blades: 12 },
      sensorZ: 100,
      sensorHalfHeight: 20,
      sourceZ: -30,
      sourceMode: 'collimated',
      sourceAngleDeg: 0,
      beamHalfHeight: 5,
      rayCount: 7,
      wavelengthCount: 3,
      showGhosts: false,
      viewRangeZ: [-40, 120],
      defaultScene: 'resolution-target',
    };
  }

  it("matches the Lensmaker's formula and converges paraxial rays to the predicted focus", () => {
    const wl = 587.56;
    const n = sellmeierIndex('N-BK7', wl);
    const R1 = 100;
    const R2 = -100;
    const d = 1.0;
    // Exact thick-lens Lensmaker's equation:
    // 1/f = (n - 1) * [1/R1 - 1/R2 + (n - 1)*d / (n * R1 * R2)]
    const expectedF =
      1 / ((n - 1) * (1 / R1 - 1 / R2 + ((n - 1) * d) / (n * R1 * R2)));

    const sys = makeThinSinglet(R1, R2, d);
    const abcd = computeParaxialABCD(sys, wl);
    expect(abcd.valid).toBe(true);
    expect(abcd.efl).toBeCloseTo(expectedF, 4);

    // Trace an actual paraxial ray at height y = 1.5 mm onto the focal plane
    sys.sensorZ = abcd.focalPlaneZ;
    const traced = traceRayNonSequential(
      sys,
      { x: 0, y: 1.5, z: -20 },
      { x: 0, y: 0, z: 1 },
      wl
    );
    expect(traced.sensorHit).toBeDefined();
    expect(Math.abs(traced.sensorHit!.y)).toBeLessThan(0.01);
  });

  it('achromatic doublet dramatically reduces longitudinal chromatic aberration vs equivalent N-SF11 singlet', () => {
    const doublet = OPTICAL_PRESETS.find((p) => p.id === 'achromatic-doublet')!.create();
    const doubletMetrics = analyzeOpticalSystem(doublet);

    // Compare against a single flint lens of comparable focal length
    const flintSinglet = makeThinSinglet(115, -115, 6);
    flintSinglet.elements[0].glass = 'N-SF11';
    const singletMetrics = analyzeOpticalSystem(flintSinglet);

    expect(Math.abs(doubletMetrics.lcaMm)).toBeLessThan(Math.abs(singletMetrics.lcaMm) * 0.35);
  });

  it('validates polygonal aperture iris clipping for 6-blade hexagon vs circle', () => {
    // At vertex angle 30 deg on a 6-blade iris, circumradius = r / cos(30 deg) > r
    expect(passesApertureIris(0, 0, 10, 6)).toBe(true);
    expect(passesApertureIris(10.5, 0, 10, 6)).toBe(false); // flat face at angle 0 -> distance 10
    expect(passesApertureIris(9.5, 0, 10, 6)).toBe(true);
  });

  it('analyzes all 5 presets cleanly with valid MTF bounds [0, 1] and normalized RGB PSF', () => {
    for (const preset of OPTICAL_PRESETS) {
      const sys = preset.create();
      const metrics = analyzeOpticalSystem(sys);

      expect(metrics.mtfCurve.length).toBeGreaterThan(10);
      expect(metrics.mtfCurve[0].tangential).toBeCloseTo(1.0, 5);
      expect(metrics.mtfCurve[0].sagittal).toBeCloseTo(1.0, 5);
      for (const s of metrics.mtfCurve) {
        expect(s.tangential).toBeGreaterThanOrEqual(0);
        expect(s.tangential).toBeLessThanOrEqual(1.0001);
        expect(s.sagittal).toBeGreaterThanOrEqual(0);
        expect(s.sagittal).toBeLessThanOrEqual(1.0001);
      }

      // Check PSF energy normalization per channel
      for (let c = 0; c < 3; c++) {
        let chSum = 0;
        for (let i = c; i < metrics.psf.data.length; i += 3) {
          chSum += metrics.psf.data[i];
        }
        expect(chSum).toBeCloseTo(1.0, 3);
      }

      expect(metrics.avgTransmission).toBeGreaterThan(0.5);
      expect(metrics.avgTransmission).toBeLessThanOrEqual(1.0);
    }
  });
});

import {
  COATING_PRESETS,
  evaluateElementCoating,
  transferMatrixStack,
} from './coatings';
import { createOptimizerSession, stepDampedLeastSquares } from './optimizer';
import { cloneSystem } from './presets';

describe('M07 — Multi-Layer Thin-Film Transfer-Matrix Coating Engine', () => {
  it('conserves energy R + T = 1 across wavelengths and angles for BBAR and Dichroic stacks', () => {
    const nGlass = sellmeierIndex('N-BK7', 550);
    for (const presetId of ['mgf2-single', 'bbar-3layer', 'dichroic-mirror'] as const) {
      for (const wl of [420, 500, 550, 620, 680]) {
        for (const deg of [0, 25, 50, 72]) {
          const cosI = Math.cos((deg * Math.PI) / 180);
          const res = evaluateElementCoating(1.0, nGlass, cosI, wl, presetId, 1.38, 99.64);
          expect(res.R + res.T).toBeCloseTo(1.0, 9);
          expect(res.R).toBeGreaterThanOrEqual(0);
          expect(res.T).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('satisfies optical reciprocity between Air->Glass and Glass->Air traversal at normal incidence', () => {
    const nGlass = sellmeierIndex('N-SF11', 550);
    const layers = COATING_PRESETS['bbar-3layer'].layers;
    const forward = transferMatrixStack(1.0, nGlass, 1.0, 550, layers, 1.0);
    const backward = transferMatrixStack(nGlass, 1.0, 1.0, 550, layers, 1.0);
    expect(forward.R).toBeCloseTo(backward.R, 8);
    expect(forward.T).toBeCloseTo(backward.T, 8);
  });

  it('3-Layer Broadband AR dramatically reduces broadband visible reflectance (< 1%) vs uncoated glass', () => {
    let bareAvg = 0;
    let bbarAvg = 0;
    const wls = [450, 490, 530, 570, 610, 650];
    for (const wl of wls) {
      const nG = sellmeierIndex('N-BK7', wl);
      bareAvg += evaluateElementCoating(1.0, nG, 1.0, wl, 'uncoated', 1.38, 0).R;
      bbarAvg += evaluateElementCoating(1.0, nG, 1.0, wl, 'bbar-3layer', 1.38, 99.64).R;
    }
    bareAvg /= wls.length;
    bbarAvg /= wls.length;
    expect(bareAvg).toBeGreaterThan(0.04);
    expect(bbarAvg).toBeLessThan(0.01);
  });

  it('9-Layer Dichroic Bragg stack creates a high-reflectivity stopband (> 85%) at 550 nm', () => {
    const nG = sellmeierIndex('N-BK7', 550);
    const stopband = evaluateElementCoating(1.0, nG, 1.0, 550, 'dichroic-mirror', 1.38, 99.64);
    const passbandBlue = evaluateElementCoating(1.0, nG, 1.0, 415, 'dichroic-mirror', 1.38, 99.64);
    expect(stopband.R).toBeGreaterThan(0.85);
    expect(stopband.R + stopband.T).toBeCloseTo(1.0, 9);
    expect(passbandBlue.T).toBeGreaterThan(0.5);
  });
});

describe('M11 — Damped Least Squares Lens Auto-Optimizer', () => {
  it('strictly reduces merit and RMS spot radius on a defocused Cooke Triplet', () => {
    const sys = cloneSystem(OPTICAL_PRESETS[0].create());
    // Intentionally defocus & perturb front lens radius
    sys.sensorZ += 9.5;
    if (sys.elements[0].kind === 'lens') {
      sys.elements[0].front.radiusY = 34.0;
    }

    let opt = createOptimizerSession(sys, 20);
    expect(opt).not.toBeNull();
    const startMerit = opt!.initialMerit;
    const startRms = opt!.initialRmsMm;

    for (let i = 0; i < 20 && !opt!.converged; i++) {
      opt = stepDampedLeastSquares(sys, opt!);
    }

    expect(opt!.currentMerit).toBeLessThan(startMerit * 0.25);
    expect(opt!.currentRmsMm).toBeLessThan(startRms * 0.45);
  });
});

describe('M13 — Ray Intercept Fans & 3rd-Order Seidel Aberrations', () => {
  it('generates Tangential and Sagittal ray intercept fans anchored at chief ray zero', () => {
    const sys = OPTICAL_PRESETS[0].create();
    const metrics = analyzeOpticalSystem(sys);

    expect(metrics.tangentialFan.length).toBe(3);
    expect(metrics.sagittalFan.length).toBe(3);

    const greenT = metrics.tangentialFan.find((s) => s.wavelengthNm === 550)!;
    expect(greenT.samples.length).toBeGreaterThan(8);
    const centerSample = greenT.samples.find((s) => Math.abs(s.pupil) < 1e-6);
    expect(centerSample).toBeDefined();
    expect(Math.abs(centerSample!.errorMm)).toBeLessThan(1e-6);
  });

  it('computes valid non-negative Seidel 3rd-order aberrations and detects off-axis coma', () => {
    const onAxis = OPTICAL_PRESETS[0].create();
    onAxis.sourceAngleDeg = 0;
    const mOn = analyzeOpticalSystem(onAxis);

    const offAxis = cloneSystem(onAxis);
    offAxis.sourceAngleDeg = 12;
    const mOff = analyzeOpticalSystem(offAxis);

    expect(mOn.seidel.sphericalMm).toBeGreaterThanOrEqual(0);
    expect(mOn.seidel.fieldCurvatureMm).toBeGreaterThan(0);
    expect(mOff.seidel.comaMm).toBeGreaterThan(mOn.seidel.comaMm);
  });
});

import { CausticHdrBuffer } from '../render/causticPass';
import {
  applyJonesMatrix,
  brewsterAngle,
  cAbsSq,
  createSourceJonesVector,
  DEFAULT_POLARIZATION_SETTINGS,
  evaluateBirefringenceRGB,
  fresnelAmplitudes,
  jonesIntensity,
  jonesLinear,
  jonesLinearPolarizer,
  jonesQuarterWavePlate,
  jonesToStokes,
} from './polarization';
import {
  exportBenchSVG,
  exportPrescriptionJSON,
  importPrescriptionJSON,
} from './prescription';
import { traceBenchFan } from './optics';
import {
  computeWavefrontAndPSF,
  evalZernikeBasis,
  fft2d,
  fitZernikePolynomials,
  PupilOpdSample,
  synthesizeCoherentPSF,
} from './waveOptics';

describe('M08 — High-Density Stochastic Spectral Caustic Accumulation', () => {
  it('progressively accumulates spectral HDR radiance and filmic tone-maps to valid sRGB', () => {
    const sys = OPTICAL_PRESETS.find((p) => p.id === 'sf11-prism-caustics')!.create();
    const buf = new CausticHdrBuffer(160, 100);
    const worldToBuf = (z: number, y: number): [number, number] => [
      ((z + 82) / 156) * 160,
      50 - (y / 80) * 100,
    ];

    buf.accumulateBatch(sys, worldToBuf, 150);
    expect(buf.sampleRays).toBe(150);
    let energy1 = 0;
    for (let i = 0; i < buf.hdr.length; i++) energy1 += buf.hdr[i];
    expect(energy1).toBeGreaterThan(10);

    // Progressive second batch increases total accumulated HDR energy smoothly
    buf.accumulateBatch(sys, worldToBuf, 150);
    expect(buf.sampleRays).toBe(300);
    let energy2 = 0;
    for (let i = 0; i < buf.hdr.length; i++) energy2 += buf.hdr[i];
    expect(energy2).toBeGreaterThan(energy1 * 1.7);

    const rgba = new Uint8ClampedArray(160 * 100 * 4);
    buf.toneMapToRgba(rgba, 28);
    let litPixels = 0;
    for (let p = 0; p < 160 * 100; p++) {
      const a = rgba[p * 4 + 3];
      if (a > 20) litPixels++;
    }
    expect(litPixels).toBeGreaterThan(150);
  });
});

describe('M09 — Diffraction Wave-Optics, Zernike Fit & 2D FFT Coherent PSF', () => {
  it('satisfies exact 2D FFT Parseval energy conservation and lossless inverse round-trip', () => {
    const N = 32;
    const re = new Float64Array(N * N);
    const im = new Float64Array(N * N);
    const origRe = new Float64Array(N * N);
    const origIm = new Float64Array(N * N);

    let spatialEnergy = 0;
    for (let i = 0; i < N * N; i++) {
      // Deterministic complex aperture field
      const r = Math.sin(i * 0.37) * Math.cos(i * 0.13);
      const m = Math.cos(i * 0.29) * 0.6;
      re[i] = origRe[i] = r;
      im[i] = origIm[i] = m;
      spatialEnergy += r * r + m * m;
    }

    fft2d(re, im, N, false);

    let freqEnergy = 0;
    for (let i = 0; i < N * N; i++) {
      freqEnergy += re[i] * re[i] + im[i] * im[i];
    }
    // Exact Parseval theorem: (1 / N^2) * sum |X[u,v]|^2 == sum |x[m,n]|^2
    expect(freqEnergy / (N * N)).toBeCloseTo(spatialEnergy, 10);

    // Exact inverse FFT round-trip
    fft2d(re, im, N, true);
    for (let i = 0; i < N * N; i++) {
      expect(re[i]).toBeCloseTo(origRe[i], 10);
      expect(im[i]).toBeCloseTo(origIm[i], 10);
    }
  });

  it('reproduces exact Airy disk peak, Strehl=1, and first dark ring radius 1.22*lambda*f/#', () => {
    const N = 128;
    const pupilRadiusPx = 16; // 4x zero-padding -> theoretical first Airy null at 4.88 px
    const fNumber = 4.0;
    const wavelengthNm = 550;

    const synth = synthesizeCoherentPSF({
      fftSize: N,
      pupilRadiusPx,
      blades: 12, // circular aperture
      fNumber,
      wavelengthNm,
    });

    // Parseval energy match inside PSF synthesizer
    expect(synth.fftEnergyNormalized).toBeCloseTo(synth.pupilEnergy, 8);
    expect(synth.strehlRatio).toBeCloseTo(1.0, 6);

    // Total PSF sums to 1.0 and peak is strictly centered at DC (N/2, N/2)
    let sum = 0;
    for (let i = 0; i < synth.psfData.length; i++) sum += synth.psfData[i];
    expect(sum).toBeCloseTo(1.0, 8);

    const c = N >> 1;
    const centerVal = synth.psfData[c * N + c];
    expect(centerVal).toBeCloseTo(synth.psfPeak, 10);

    // Scan horizontal radial profile from center to locate first Airy null & 1st bright secondary ring
    let nullIdx = 1;
    let nullVal = centerVal;
    for (let dx = 1; dx <= 8; dx++) {
      const v = synth.psfData[c * N + (c + dx)];
      if (v < nullVal) {
        nullVal = v;
        nullIdx = dx;
      }
    }
    const measuredNullMm = nullIdx * synth.psfPixelScaleMm;
    const expectedAiryMm = 1.22 * (wavelengthNm * 1e-6) * fNumber;

    expect(nullVal).toBeLessThan(centerVal * 0.004);
    expect(Math.abs(measuredNullMm - expectedAiryMm)).toBeLessThan(synth.psfPixelScaleMm * 0.8);

    // Secondary Airy ring peaks beyond first null near ~6.5 px (~1.75% of central peak)
    const ringPeak = Math.max(
      synth.psfData[c * N + (c + 6)],
      synth.psfData[c * N + (c + 7)]
    );
    expect(ringPeak).toBeGreaterThan(nullVal * 4);
    expect(ringPeak / centerVal).toBeGreaterThan(0.01);
    expect(ringPeak / centerVal).toBeLessThan(0.03);
  });

  it('produces authentic polygonal-blade diffraction spikes for a 6-blade hexagonal iris', () => {
    const N = 128;
    const synth = synthesizeCoherentPSF({
      fftSize: N,
      pupilRadiusPx: 16,
      blades: 6,
      fNumber: 4.0,
      wavelengthNm: 550,
    });
    const c = N >> 1;
    // 6-blade hexagon has flat edges perpendicular to 0°, 60°, 120° -> spikes along 0° axis,
    // while 30° diagonal lies strictly in the dark valley between spikes!
    let spikeEnergy = 0;
    let valleyEnergy = 0;
    for (let r = 8; r <= 18; r++) {
      spikeEnergy += synth.psfData[c * N + (c + r)];
      const vx = Math.round(r * Math.cos(Math.PI / 6));
      const vy = Math.round(r * Math.sin(Math.PI / 6));
      valleyEnergy += synth.psfData[(c + vy) * N + (c + vx)];
    }
    expect(spikeEnergy).toBeGreaterThan(valleyEnergy * 2.5);
  });

  it('recovers exact Zernike polynomial coefficients (Piston through Spherical) via least-squares fit', () => {
    const truth = [0.25, -0.15, 0.32, 0.48, -0.22, 0.35, 0.18, -0.27, 0.14, -0.19, 0.41];
    const samples: PupilOpdSample[] = [];
    const grid = 17;
    for (let iy = 0; iy < grid; iy++) {
      const ny = (iy / (grid - 1)) * 2 - 1;
      for (let ix = 0; ix < grid; ix++) {
        const nx = (ix / (grid - 1)) * 2 - 1;
        if (nx * nx + ny * ny > 0.98) continue;
        const b = evalZernikeBasis(nx, ny);
        let w = 0;
        for (let k = 0; k < truth.length; k++) w += truth[k] * b[k];
        samples.push({ nx, ny, opdWaves: w });
      }
    }

    const fit = fitZernikePolynomials(samples);
    expect(fit.piston).toBeCloseTo(truth[0], 5);
    expect(fit.tiltX).toBeCloseTo(truth[1], 5);
    expect(fit.tiltY).toBeCloseTo(truth[2], 5);
    expect(fit.defocus).toBeCloseTo(truth[3], 5);
    expect(fit.astig45).toBeCloseTo(truth[4], 5);
    expect(fit.astig0).toBeCloseTo(truth[5], 5);
    expect(fit.comaY).toBeCloseTo(truth[6], 5);
    expect(fit.comaX).toBeCloseTo(truth[7], 5);
    expect(fit.trefoilY).toBeCloseTo(truth[8], 5);
    expect(fit.trefoilX).toBeCloseTo(truth[9], 5);
    expect(fit.spherical).toBeCloseTo(truth[10], 5);
  });

  it('computes real exit-pupil wavefront OPD and detects increased Zernike defocus when defocused', () => {
    const focused = cloneSystem(OPTICAL_PRESETS[0].create());
    const mFoc = analyzeOpticalSystem(focused);
    focused.sensorZ = mFoc.focalPlaneZ;
    const waveFoc = computeWavefrontAndPSF(focused, analyzeOpticalSystem(focused), 550);

    const defocused = cloneSystem(focused);
    defocused.sensorZ += 4.5;
    const waveDef = computeWavefrontAndPSF(defocused, analyzeOpticalSystem(defocused), 550);

    expect(waveFoc.sampleCount).toBeGreaterThan(40);
    expect(waveFoc.strehlRatio).toBeGreaterThan(0);
    expect(waveFoc.strehlRatio).toBeLessThanOrEqual(1);
    expect(Math.abs(waveDef.zernike.defocus)).toBeGreaterThan(Math.abs(waveFoc.zernike.defocus) + 1.0);
  });
});

describe('M10 — Polarization Optics, Jones Calculus, Brewster Angle & Stress-Birefringence', () => {
  it("obeys Malus's law I(theta) = cos^2(theta) exactly for linear polarizers", () => {
    const jIn = jonesLinear(0, 1.0);
    for (const deg of [0, 15, 30, 45, 60, 75, 90, 135, 180]) {
      const rad = (deg * Math.PI) / 180;
      const pol = jonesLinearPolarizer(rad);
      const jOut = applyJonesMatrix(pol, jIn);
      expect(jonesIntensity(jOut)).toBeCloseTo(Math.cos(rad) ** 2, 11);
    }
  });

  it('converts linear polarization to pure circular polarization via Quarter-Wave Plate (|S3| = 1)', () => {
    const jLin = jonesLinear(0, 1.0);
    const qwp = jonesQuarterWavePlate(Math.PI / 4);
    const jCirc = applyJonesMatrix(qwp, jLin);
    const stokes = jonesToStokes(jCirc);

    expect(stokes.s0).toBeCloseTo(1.0, 10);
    expect(Math.abs(stokes.s1)).toBeLessThan(1e-10);
    expect(Math.abs(stokes.s2)).toBeLessThan(1e-10);
    expect(Math.abs(stokes.s3)).toBeCloseTo(1.0, 10);
    expect(stokes.dop).toBeCloseTo(1.0, 10);

    const srcCirc = createSourceJonesVector({
      ...DEFAULT_POLARIZATION_SETTINGS,
      enabled: true,
      polarizerAngleDeg: 20,
      quarterWavePlate: true,
    });
    expect(Math.abs(jonesToStokes(srcCirc).s3)).toBeCloseTo(1.0, 10);
  });

  it('produces exact Brewster-angle zero p-reflection (rp = 0, Rp = 0) and conserves s/p energy', () => {
    for (const glass of ['N-BK7', 'N-SF11', 'DIAMOND'] as const) {
      const n2 = sellmeierIndex(glass, 550);
      const thetaB = brewsterAngle(1.0, n2);
      const amp = fresnelAmplitudes(1.0, n2, Math.cos(thetaB));

      expect(amp.tir).toBe(false);
      expect(amp.nearBrewster).toBe(true);
      expect(cAbsSq(amp.rp)).toBeLessThan(1e-12);
      expect(amp.Rp).toBeLessThan(1e-12);
      expect(amp.Tp).toBeCloseTo(1.0, 10);
      expect(amp.Rs + amp.Ts).toBeCloseTo(1.0, 10);
      expect(amp.Rs).toBeGreaterThan(0.14);
    }

    // Above TIR critical angle in Diamond, |rs| = |rp| = 1 with non-zero phase shift
    const nDiamond = sellmeierIndex('DIAMOND', 550);
    const ampTir = fresnelAmplitudes(nDiamond, 1.0, Math.cos((45 * Math.PI) / 180));
    expect(ampTir.tir).toBe(true);
    expect(cAbsSq(ampTir.rs)).toBeCloseTo(1.0, 10);
    expect(cAbsSq(ampTir.rp)).toBeCloseTo(1.0, 10);
  });

  it('eliminates reflected p-pol ghost at Brewster angle while preserving s-pol reflection in ray tracer', () => {
    const nBK7 = sellmeierIndex('N-BK7', 550);
    const thetaB = brewsterAngle(1.0, nBK7);
    const slab: OpticalSystem = {
      id: 'brewster-slab',
      name: 'Brewster Window',
      subtitle: 'Flat uncoated N-BK7 plate',
      elements: [
        {
          id: 'win',
          kind: 'lens',
          name: 'Plate',
          z: 0,
          thickness: 12,
          apertureRadius: 30,
          front: { radiusY: 1e7 },
          back: { radiusY: 1e7 },
          glass: 'N-BK7',
          coatingPreset: 'uncoated',
          coatingIndex: 1.38,
          coatingThicknessNm: 0,
        },
      ],
      aperture: { enabled: false, z: -20, radius: 20, outerRadius: 30, blades: 12 },
      sensorZ: 40,
      sensorHalfHeight: 40,
      sourceZ: -30,
      sourceMode: 'collimated',
      sourceAngleDeg: 0,
      beamHalfHeight: 5,
      rayCount: 3,
      wavelengthCount: 1,
      showGhosts: true,
      viewRangeZ: [-40, 50],
      defaultScene: 'resolution-target',
    };

    const dir = { x: 0, y: Math.sin(thetaB), z: Math.cos(thetaB) };
    const origin = { x: 0, y: -Math.tan(thetaB) * 20, z: -20 };

    const pTrace = traceRayNonSequential(slab, origin, dir, 550, {
      traceGhosts: true,
      polarization: { enabled: true, polarizerAngleDeg: 0, quarterWavePlate: false, stressBirefringence: 0 },
    });
    const sTrace = traceRayNonSequential(slab, origin, dir, 550, {
      traceGhosts: true,
      polarization: { enabled: true, polarizerAngleDeg: 90, quarterWavePlate: false, stressBirefringence: 0 },
    });

    const pGhosts = pTrace.segments.filter((s) => s.isGhost).length;
    const sGhosts = sTrace.segments.filter((s) => s.isGhost).length;
    expect(pGhosts).toBe(0);
    expect(sGhosts).toBeGreaterThan(0);
    expect(pTrace.brewsterHits && pTrace.brewsterHits.length).toBeGreaterThan(0);
  });

  it('produces dark extinction at zero retardance and bright Michel-Lévy color at half-wave stress', () => {
    const pol = {
      enabled: true,
      polarizerAngleDeg: 0,
      quarterWavePlate: false,
      stressBirefringence: 0.8,
    };
    const [r0, g0, b0] = evaluateBirefringenceRGB(0, Math.PI / 4, pol);
    expect(r0 + g0 + b0).toBe(0);

    const [r1, g1, b1] = evaluateBirefringenceRGB(275, Math.PI / 4, pol);
    expect(r1 + g1 + b1).toBeGreaterThan(250);
  });
});

describe('M12 — Optical Prescription JSON Export/Import & SVG Schematic', () => {
  it('round-trips all 5 optical presets through JSON export/import with identical physics', () => {
    for (const preset of OPTICAL_PRESETS) {
      const orig = cloneSystem(preset.create());
      orig.polarization = {
        enabled: true,
        polarizerAngleDeg: 35,
        quarterWavePlate: true,
        stressBirefringence: 0.7,
      };
      const json = exportPrescriptionJSON(orig);
      const restored = importPrescriptionJSON(json);

      expect(restored.name).toBe(orig.name);
      expect(restored.elements.length).toBe(orig.elements.length);
      expect(restored.sensorZ).toBeCloseTo(orig.sensorZ, 6);
      expect(restored.polarization?.polarizerAngleDeg).toBe(35);
      expect(restored.polarization?.quarterWavePlate).toBe(true);

      const mOrig = analyzeOpticalSystem(orig);
      const mRest = analyzeOpticalSystem(restored);
      expect(mRest.eflMm).toBeCloseTo(mOrig.eflMm, 5);
      expect(mRest.rmsSpotRadiusMm).toBeCloseTo(mOrig.rmsSpotRadiusMm, 5);
      expect(mRest.lcaMm).toBeCloseTo(mOrig.lcaMm, 5);
    }
  });

  it('rejects malformed or schema-invalid prescription JSON cleanly', () => {
    expect(() => importPrescriptionJSON('{bad json')).toThrow();
    expect(() => importPrescriptionJSON(JSON.stringify({ schema: 'unknown/v9', system: {} }))).toThrow();
    expect(() => importPrescriptionJSON(JSON.stringify({ elements: [] }))).toThrow();
  });

  it('exports a self-contained vector SVG optical bench schematic', () => {
    const sys = OPTICAL_PRESETS[0].create();
    const trace = traceBenchFan(sys);
    const metrics = analyzeOpticalSystem(sys);
    const svg = exportBenchSVG(sys, trace, metrics);

    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    expect(svg).toContain('Cooke Triplet');
    expect(svg).toContain('<polygon');
    expect(svg).toContain('<line');
  });
});

import {
  doeAbbeNumber,
  doeFocalLengthMm,
  DoeElement,
  GrinElement,
  grinParaxialABCD,
  grinPitchMm,
  traceGrinRodRK4,
} from './grinDoe';
import { synthesizeLensFlare } from './flare';
import {
  buildCamera3D,
  CUTAWAY_ARC_RAD,
  DEFAULT_CAMERA_3D,
  generateLensCutawayVertices,
  projectPoint3D,
  trace3DBundle,
} from '../render/barrel3dRenderer';

describe('M15 — Gradient-Index (GRIN) RK4 Integration & Diffractive Optical Elements (DOE)', () => {
  it('traces exact aberration-free Mikaelian sech GRIN quarter-pitch focusing via RK4', () => {
    const g = 0.05; // Pitch P = 2*pi/g ~ 125.66 mm, quarter-pitch = pi/(2g) ~ 31.416 mm
    const quarterPitch = Math.PI / (2 * g);
    const grin: GrinElement = {
      id: 'g-sech',
      kind: 'grin',
      name: 'Sech GRIN',
      z: 0,
      length: quarterPitch,
      apertureRadius: 15,
      gradientG: g,
      profile: 'sech',
      glass: 'N-BK7',
      coatingPreset: 'bbar-3layer',
      coatingIndex: 1.38,
      coatingThicknessNm: 99.6,
    };

    expect(grinPitchMm(g)).toBeCloseTo((2 * Math.PI) / g, 6);

    // Exact analytical Mikaelian theorem: ALL meridional rays at any y0 focus to y = 0 at z = pi/(2g)!
    for (const y0 of [2.0, 5.0, 8.0]) {
      const res = traceGrinRodRK4(grin, { x: 0, y: y0, z: 0 }, { x: 0, y: 0, z: 1 }, 550);
      expect(res.exitBoundary).toBe('back');
      expect(res.points.length).toBeGreaterThan(20);
      const exitPt = res.points[res.points.length - 1];
      expect(exitPt.z).toBeCloseTo(quarterPitch, 4);
      expect(Math.abs(exitPt.y)).toBeLessThan(0.015);

      // Verify midpoint trajectory matches exact analytical sinh(g*y(z)) = sinh(g*y0)*cos(g*z)
      const midPt = res.points[Math.floor(res.points.length / 2)];
      const expectedSinh = Math.sinh(g * y0) * Math.cos(g * midPt.z);
      expect(Math.sinh(g * midPt.y)).toBeCloseTo(expectedSinh, 3);
    }
  });

  it('reproduces half-pitch sinusoidal inversion in a parabolic GRIN rod and unimodular ABCD matrix', () => {
    const g = 0.06;
    const halfPitch = Math.PI / g;
    const grin: GrinElement = {
      id: 'g-parab',
      kind: 'grin',
      name: 'Parabolic GRIN',
      z: 0,
      length: halfPitch,
      apertureRadius: 14,
      gradientG: g,
      profile: 'parabolic',
      glass: 'N-BK7',
      coatingPreset: 'bbar-3layer',
      coatingIndex: 1.38,
      coatingThicknessNm: 99.6,
    };

    const [A, B, C, D] = grinParaxialABCD(grin, 550);
    expect(A * D - B * C).toBeCloseTo(1.0, 10);
    expect(A).toBeCloseTo(-1.0, 6);

    // Paraxial ray enters at y0 = 2.0 mm parallel to z -> exits inverted near y = -2.0 mm parallel to z
    const res = traceGrinRodRK4(grin, { x: 0, y: 2.0, z: 0 }, { x: 0, y: 0, z: 1 }, 550);
    const exitPt = res.points[res.points.length - 1];
    expect(res.exitBoundary).toBe('back');
    expect(exitPt.y).toBeCloseTo(-2.0, 1);
    expect(Math.abs(res.exitDir.y)).toBeLessThan(0.02);
  });

  it('produces exact negative DOE grating dispersion (opposite Abbe number to glass) and hybrid achromatization', () => {
    const vDoe = doeAbbeNumber();
    expect(vDoe).toBeCloseTo(-3.453, 2);
    for (const glass of SELECTABLE_GLASSES) {
      expect(abbeNumber(glass)).toBeGreaterThan(0);
      expect(vDoe * abbeNumber(glass)).toBeLessThan(0); // strictly opposite sign!
    }

    const doe: DoeElement = {
      id: 'd1',
      kind: 'doe',
      name: 'Fresnel DOE',
      z: 0,
      thickness: 2.0,
      apertureRadius: 15,
      designFocalLengthMm: 80,
      designWavelengthNm: 550,
      diffractionOrder: 1,
      glass: 'FUSED_SILICA',
      coatingPreset: 'bbar-3layer',
      coatingIndex: 1.38,
      coatingThicknessNm: 99.6,
    };

    // Longer red wavelength bends MORE strongly -> shorter focal length f(C) < f(d) < f(F)
    const fRed = doeFocalLengthMm(doe, 656.27);
    const fGreen = doeFocalLengthMm(doe, 550);
    const fBlue = doeFocalLengthMm(doe, 486.13);
    expect(fGreen).toBeCloseTo(80, 6);
    expect(fRed).toBeLessThan(fGreen);
    expect(fBlue).toBeGreaterThan(fGreen);

    // Verify in full non-sequential ray tracer: red focuses SHORTER than blue (negative LCA!)
    const doeSys: OpticalSystem = {
      id: 'doe-test',
      name: 'DOE Only',
      subtitle: 'Test',
      elements: [doe],
      aperture: { enabled: false, z: -10, radius: 12, outerRadius: 20, blades: 12 },
      sensorZ: 82,
      sensorHalfHeight: 20,
      sourceZ: -30,
      sourceMode: 'collimated',
      sourceAngleDeg: 0,
      beamHalfHeight: 4,
      rayCount: 5,
      wavelengthCount: 3,
      showGhosts: false,
      viewRangeZ: [-40, 120],
      defaultScene: 'resolution-target',
    };
    const mDoe = analyzeOpticalSystem(doeSys);
    expect(mDoe.lcaMm).toBeLessThan(-10); // f_C - f_F < 0 (opposite sign to positive glass lens!)

    // Verify exact paraxial ray hits sensor center at design wavelength 550 nm
    const abcd550 = computeParaxialABCD(doeSys, 550);
    doeSys.sensorZ = abcd550.focalPlaneZ;
    const traced550 = traceRayNonSequential(
      doeSys,
      { x: 0, y: 2.0, z: -20 },
      { x: 0, y: 0, z: 1 },
      550
    );
    expect(traced550.sensorHit).toBeDefined();
    expect(Math.abs(traced550.sensorHit!.y)).toBeLessThan(0.02);

    // Hybrid refractive N-BK7 lens + weak positive DOE cancels chromatic aberration dramatically!
    const refractiveOnly: OpticalSystem = {
      ...doeSys,
      elements: [
        {
          id: 'l-crown',
          kind: 'lens',
          name: 'N-BK7 Crown',
          z: 0,
          thickness: 5.0,
          apertureRadius: 16,
          front: { radiusY: 60 },
          back: { radiusY: -60 },
          glass: 'N-BK7',
          coatingPreset: 'bbar-3layer',
          coatingIndex: 1.38,
          coatingThicknessNm: 99.6,
        },
      ],
    };
    const mGlassOnly = analyzeOpticalSystem(refractiveOnly);
    expect(mGlassOnly.lcaMm).toBeGreaterThan(0.5); // glass has positive LCA (f_C > f_F)

    const hybridAchromat: OpticalSystem = {
      ...refractiveOnly,
      elements: [
        ...refractiveOnly.elements,
        {
          ...doe,
          z: 6.0,
          designFocalLengthMm: 1080, // weak positive DOE balances V_glass / |V_DOE| ~ 18.6x ratio
        },
      ],
    };
    const mHybrid = analyzeOpticalSystem(hybridAchromat);
    expect(Math.abs(mHybrid.lcaMm)).toBeLessThan(Math.abs(mGlassOnly.lcaMm) * 0.2);
  });
});

describe('M16 — Multi-Bounce Veiling Glare & Physical Cinema Lens Flare Synthesizer', () => {
  it('enumerates exact N(N-1)/2 double-reflection ghost pairs across multi-element lens systems', () => {
    const cooke = OPTICAL_PRESETS.find((p) => p.id === 'cooke-triplet')!.create();
    const flareCooke = synthesizeLensFlare(cooke);
    expect(flareCooke.surfaceCount).toBe(6);
    expect(flareCooke.pairCount).toBe((6 * 5) / 2); // 15 pairs
    expect(flareCooke.ghosts.length).toBe(15);

    const petzval = OPTICAL_PRESETS.find((p) => p.id === 'petzval-swirl')!.create();
    const flarePetzval = synthesizeLensFlare(petzval);
    expect(flarePetzval.surfaceCount).toBe(8);
    expect(flarePetzval.pairCount).toBe((8 * 7) / 2); // 28 pairs
    expect(flarePetzval.ghosts.length).toBe(28);

    const anamorphic = OPTICAL_PRESETS.find((p) => p.id === 'anamorphic-cinema')!.create();
    const flareAna = synthesizeLensFlare(anamorphic);
    expect(flareAna.surfaceCount).toBe(10);
    expect(flareAna.pairCount).toBe((10 * 9) / 2); // 45 pairs
    expect(flareAna.anamorphicRatio).toBeGreaterThan(1.4);
  });

  it('dramatically suppresses ghost flare & veiling glare with 3-Layer BBAR vs Uncoated and boosts Dichroic flare', () => {
    const makeCoatedCooke = (preset: 'uncoated' | 'bbar-3layer' | 'dichroic-mirror') => {
      const sys = cloneSystem(OPTICAL_PRESETS[0].create());
      for (const el of sys.elements) {
        el.coatingPreset = preset;
        el.coatingThicknessNm = preset === 'uncoated' ? 0 : 99.64;
      }
      return sys;
    };

    const flareUncoated = synthesizeLensFlare(makeCoatedCooke('uncoated'));
    const flareBbar = synthesizeLensFlare(makeCoatedCooke('bbar-3layer'));
    const flareDichroic = synthesizeLensFlare(makeCoatedCooke('dichroic-mirror'));

    // 3-Layer BBAR suppresses double-reflection ghost energy by > 25x compared to Uncoated glass!
    expect(flareBbar.totalGhostEnergy).toBeLessThan(flareUncoated.totalGhostEnergy / 25);
    expect(flareBbar.veilingGlareIndex).toBeLessThan(flareUncoated.veilingGlareIndex * 0.12);

    // 9-Layer Dichroic Bragg produces dramatically stronger colored flare than uncoated glass
    expect(flareDichroic.totalGhostEnergy).toBeGreaterThan(flareUncoated.totalGhostEnergy * 3);

    // Shifting source field angle smoothly shifts flare anchor across the virtual sensor
    const negAngle = cloneSystem(OPTICAL_PRESETS[0].create());
    negAngle.sourceAngleDeg = -18;
    const posAngle = cloneSystem(OPTICAL_PRESETS[0].create());
    posAngle.sourceAngleDeg = 18;
    const fNeg = synthesizeLensFlare(negAngle);
    const fPos = synthesizeLensFlare(posAngle);
    expect(fPos.sourceAnchorNorm[1]).toBeGreaterThan(fNeg.sourceAnchorNorm[1] + 0.5);
  });
});

describe('M14 — Interactive 3D Cutaway Cinema Lens Barrel Projection Invariants', () => {
  it('constructs an orthonormal 3D orbit camera preserving perspective foreshortening & zoom invariants', () => {
    const sys = OPTICAL_PRESETS[0].create();
    const camSide = buildCamera3D(sys, { yaw: 0, pitch: 0, zoom: 1.0 }, 800, 600);

    // Orthonormality of (right, up, forward) basis
    const normSq = (v: { x: number; y: number; z: number }) => v.x * v.x + v.y * v.y + v.z * v.z;
    const dot = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
      a.x * b.x + a.y * b.y + a.z * b.z;
    expect(normSq(camSide.right)).toBeCloseTo(1.0, 10);
    expect(normSq(camSide.up)).toBeCloseTo(1.0, 10);
    expect(normSq(camSide.forward)).toBeCloseTo(1.0, 10);
    expect(Math.abs(dot(camSide.right, camSide.up))).toBeLessThan(1e-10);
    expect(Math.abs(dot(camSide.right, camSide.forward))).toBeLessThan(1e-10);
    expect(Math.abs(dot(camSide.up, camSide.forward))).toBeLessThan(1e-10);

    // At yaw = 0, pitch = 0: +z projects to the RIGHT and +y projects UPWARD (smaller screen y)
    const pCenter = projectPoint3D(camSide.target, camSide);
    const pRight = projectPoint3D({ x: 0, y: 0, z: camSide.target.z + 20 }, camSide);
    const pUp = projectPoint3D({ x: 0, y: 20, z: camSide.target.z }, camSide);
    expect(pRight.x).toBeGreaterThan(pCenter.x + 20);
    expect(pUp.y).toBeLessThan(pCenter.y - 20);

    // Perspective foreshortening: closer point (-x) has strictly larger projection scale than farther point (+x)
    const pNear = projectPoint3D({ x: -20, y: 0, z: camSide.target.z }, camSide);
    const pFar = projectPoint3D({ x: 20, y: 0, z: camSide.target.z }, camSide);
    expect(pNear.depth).toBeLessThan(pFar.depth);
    expect(pNear.scale).toBeGreaterThan(pFar.scale);

    // Doubling camera zoom doubles projected displacement from screen center
    const camZoom2 = buildCamera3D(sys, { yaw: 0, pitch: 0, zoom: 2.0 }, 800, 600);
    const pRightZ2 = projectPoint3D({ x: 0, y: 0, z: camSide.target.z + 20 }, camZoom2);
    expect(pRightZ2.x - camZoom2.cx).toBeCloseTo((pRight.x - camSide.cx) * 2, 5);
  });

  it('generates exact 270-degree cutaway glass lens geometry and true 3D volumetric spectral ray bundles', () => {
    const sys = OPTICAL_PRESETS[0].create();
    expect(CUTAWAY_ARC_RAD).toBeCloseTo(1.5 * Math.PI, 10);

    const lens = sys.elements[0];
    expect(lens.kind).toBe('lens');
    if (lens.kind === 'lens') {
      const { front, back } = generateLensCutawayVertices(lens, 4, 18);
      expect(front.length).toBe(19);
      expect(back.length).toBe(19);
      // Verify upper-front 90-degree cutaway quadrant (x < -0.5 && y > 0.5) is completely open!
      for (const row of front) {
        for (const v of row) {
          expect(v.x < -0.5 && v.y > 0.5).toBe(false);
        }
      }
    }

    // Verify 3D ray bundle includes out-of-plane sagittal rays (|x| > 1) and reaches the sensor
    const bundle = trace3DBundle(sys);
    expect(bundle.length).toBeGreaterThan(40);
    const has3DSagittal = bundle.some((r) => r.segments.some((s) => Math.abs(s.p0.x) > 1.0));
    const hasSensorHits = bundle.filter((r) => r.sensorHit !== undefined).length;
    expect(has3DSagittal).toBe(true);
    expect(hasSensorHits).toBeGreaterThan(20);

    // Verify default 3D hero camera projects the optical center cleanly inside viewport
    const heroCam = buildCamera3D(sys, DEFAULT_CAMERA_3D, 760, 620);
    const proj = projectPoint3D(heroCam.target, heroCam);
    expect(proj.visible).toBe(true);
    expect(proj.x).toBeGreaterThan(100);
    expect(proj.x).toBeLessThan(660);
  });
});

import {
  applyThermalGeometry,
  BARREL_MATERIALS,
  computeThermalDrift,
  NOMINAL_TEMPERATURE_C,
  thermalIndexDelta,
  thermalRefractiveIndex,
} from './thermal';
import {
  CHALLENGE_LIST,
  createChallengeStarterSystem,
  evaluateChallenges,
} from './challenges';
import {
  generatePosterSpectralBuffer,
  POSTER_HEIGHT,
  POSTER_TOTAL_RAYS,
  POSTER_WIDTH,
  PosterSpectralSession,
} from '../render/posterExporter';

describe('M18 — Thermal & Environmental Optical Drift Simulator (dn/dT & Barrel CTE)', () => {
  it('models real Schott positive dn/dT (N-BK7, N-SF11) and negative crystal dn/dT (CaF2) across -20°C..+60°C', () => {
    // Zero index shift at nominal 20°C
    expect(thermalIndexDelta('N-BK7', 587.56, NOMINAL_TEMPERATURE_C)).toBe(0);
    expect(thermalRefractiveIndex('N-BK7', 587.56, 20)).toBeCloseTo(sellmeierIndex('N-BK7', 587.56), 12);

    // Positive dn/dT glasses increase index with temperature; N-SF11 shifts stronger than N-BK7
    const dnBk7Hot = thermalIndexDelta('N-BK7', 587.56, 60);
    const dnSf11Hot = thermalIndexDelta('N-SF11', 587.56, 60);
    const dnBk7Cold = thermalIndexDelta('N-BK7', 587.56, -20);
    expect(dnBk7Hot).toBeGreaterThan(1e-4);
    expect(dnSf11Hot).toBeGreaterThan(dnBk7Hot * 3);
    expect(dnBk7Cold).toBeLessThan(-1e-4);

    // CaF2 Fluorite exhibits negative thermo-optic dn/dT (~ -10.6 ppm/K)
    const dnCaf2Hot = thermalIndexDelta('CaF2', 587.56, 60);
    const dnCaf2Cold = thermalIndexDelta('CaF2', 587.56, -20);
    expect(dnCaf2Hot).toBeLessThan(-3.5e-4);
    expect(dnCaf2Cold).toBeGreaterThan(3.5e-4);
  });

  it('orders barrel CTE expansion Aluminum > Titanium > Invar and yields lower thermal focus drift for Invar than Aluminum', () => {
    expect(BARREL_MATERIALS.aluminum.ctePpmK).toBeCloseTo(23.0, 2);
    expect(BARREL_MATERIALS.titanium.ctePpmK).toBeCloseTo(8.6, 2);
    expect(BARREL_MATERIALS.invar.ctePpmK).toBeCloseTo(1.2, 2);
    expect(BARREL_MATERIALS.aluminum.ctePpmK).toBeGreaterThan(BARREL_MATERIALS.titanium.ctePpmK);
    expect(BARREL_MATERIALS.titanium.ctePpmK).toBeGreaterThan(BARREL_MATERIALS.invar.ctePpmK);

    // Evaluate an N-BK7 singlet across -20°C..+60°C with Aluminum vs Titanium vs Invar barrels
    const makeBk7Singlet = (barrelMaterial: 'aluminum' | 'titanium' | 'invar', tempC: number): OpticalSystem => ({
      id: 'bk7-thermal',
      name: 'BK7 Thermal Test',
      subtitle: 'Test',
      elements: [
        {
          id: 'l1',
          kind: 'lens',
          name: 'L1',
          z: 0,
          thickness: 6,
          apertureRadius: 18,
          front: { radiusY: 60 },
          back: { radiusY: -60 },
          glass: 'N-BK7',
          coatingPreset: 'bbar-3layer',
          coatingIndex: 1.38,
          coatingThicknessNm: 99.6,
        },
      ],
      aperture: { enabled: true, z: -4, radius: 12, outerRadius: 22, blades: 10 },
      sensorZ: 60,
      sensorHalfHeight: 24,
      sourceZ: -40,
      sourceMode: 'collimated',
      sourceAngleDeg: 0,
      beamHalfHeight: 10,
      rayCount: 9,
      wavelengthCount: 3,
      showGhosts: false,
      viewRangeZ: [-50, 80],
      defaultScene: 'resolution-target',
      thermal: { temperatureC: tempC, barrelMaterial },
    });

    const driftAl = computeThermalDrift(makeBk7Singlet('aluminum', 60), computeParaxialABCD);
    const driftTi = computeThermalDrift(makeBk7Singlet('titanium', 60), computeParaxialABCD);
    const driftInvar = computeThermalDrift(makeBk7Singlet('invar', 60), computeParaxialABCD);

    expect(driftAl.valid).toBe(true);
    expect(driftInvar.valid).toBe(true);
    expect(Math.abs(driftAl.barrelFlangeShiftUm)).toBeGreaterThan(Math.abs(driftTi.barrelFlangeShiftUm) * 2);
    expect(Math.abs(driftTi.barrelFlangeShiftUm)).toBeGreaterThan(Math.abs(driftInvar.barrelFlangeShiftUm) * 5);

    // Invar net thermal drift is dramatically smaller than Aluminum drift!
    expect(driftInvar.fullRangeDriftUm).toBeLessThan(driftAl.fullRangeDriftUm * 0.25);
    expect(Math.abs(driftInvar.netDefocusUm)).toBeLessThan(Math.abs(driftAl.netDefocusUm) * 0.25);

    // Cooke Triplet also has substantially lower thermal drift in Invar/Titanium than Aluminum
    const cookeAl = cloneSystem(OPTICAL_PRESETS[0].create());
    cookeAl.thermal = { temperatureC: 60, barrelMaterial: 'aluminum' };
    const cookeInvar = cloneSystem(OPTICAL_PRESETS[0].create());
    cookeInvar.thermal = { temperatureC: 60, barrelMaterial: 'invar' };
    const cookeAlMetrics = analyzeOpticalSystem(cookeAl);
    const cookeInvarMetrics = analyzeOpticalSystem(cookeInvar);
    expect(cookeInvarMetrics.thermalDrift.fullRangeDriftUm).toBeLessThan(
      cookeAlMetrics.thermalDrift.fullRangeDriftUm
    );

    // Verify applyThermalGeometry physically expands sensorZ & lens thickness at +60°C
    const expanded = applyThermalGeometry(cookeAl);
    expect(expanded.sensorZ).toBeGreaterThan(cookeAl.sensorZ);
    expect(expanded.elements[0].kind === 'lens' && cookeAl.elements[0].kind === 'lens').toBe(true);
    if (expanded.elements[0].kind === 'lens' && cookeAl.elements[0].kind === 'lens') {
      expect(expanded.elements[0].thickness).toBeGreaterThan(cookeAl.elements[0].thickness);
    }

    // Verify thermal settings survive JSON prescription round-trip
    const roundTripped = importPrescriptionJSON(exportPrescriptionJSON(cookeInvar));
    expect(roundTripped.thermal?.temperatureC).toBe(60);
    expect(roundTripped.thermal?.barrelMaterial).toBe('invar');
  });

  it('visibly shifts non-sequential traced ray intercept height on the sensor across -20°C..+60°C', () => {
    // High-index CaF2 singlet has strong negative dn/dT -> positive df/dT, causing clear ray focus shift
    const makeCaf2At = (tempC: number): OpticalSystem => ({
      id: 'caf2-ray-thermal',
      name: 'CaF2 Thermal Ray Test',
      subtitle: 'Test',
      elements: [
        {
          id: 'l1',
          kind: 'lens',
          name: 'L1 CaF2',
          z: 0,
          thickness: 6,
          apertureRadius: 18,
          front: { radiusY: 55 },
          back: { radiusY: -55 },
          glass: 'CaF2',
          coatingPreset: 'bbar-3layer',
          coatingIndex: 1.38,
          coatingThicknessNm: 99.6,
        },
      ],
      aperture: { enabled: false, z: -5, radius: 14, outerRadius: 22, blades: 12 },
      sensorZ: 64.5,
      sensorHalfHeight: 24,
      sourceZ: -30,
      sourceMode: 'collimated',
      sourceAngleDeg: 0,
      beamHalfHeight: 12,
      rayCount: 7,
      wavelengthCount: 3,
      showGhosts: false,
      viewRangeZ: [-40, 80],
      defaultScene: 'resolution-target',
      thermal: { temperatureC: tempC, barrelMaterial: 'invar' },
    });

    const nom = makeCaf2At(20);
    const paraxNom = computeParaxialABCD(nom, 587.56);
    const cold = makeCaf2At(-20);
    const hot = makeCaf2At(60);
    cold.sensorZ = paraxNom.focalPlaneZ;
    hot.sensorZ = paraxNom.focalPlaneZ;

    const rayCold = traceRayNonSequential(
      cold,
      { x: 0, y: 10, z: -30 },
      { x: 0, y: 0, z: 1 },
      587.56
    );
    const rayHot = traceRayNonSequential(
      hot,
      { x: 0, y: 10, z: -30 },
      { x: 0, y: 0, z: 1 },
      587.56
    );
    expect(rayCold.sensorHit).toBeDefined();
    expect(rayHot.sensorHit).toBeDefined();
    // Heating CaF2 lengthens its focal length (df/dT > 0), shifting marginal ray intercept upward (+y)
    expect(rayHot.sensorHit!.y).toBeGreaterThan(rayCold.sensorHit!.y + 0.02);
  });
});

describe('M19 — Guided Optical Physics Challenges & Interactive Lab Evaluators', () => {
  it('evaluates all 4 challenge starters as initially unsolved and verifies passing solutions', () => {
    expect(CHALLENGE_LIST.length).toBe(4);

    // 1. Tame Chromatic Aberration (LCA < 35 µm)
    const lab1Start = createChallengeStarterSystem('tame-chromatic');
    const ev1Start = evaluateChallenges(
      lab1Start,
      analyzeOpticalSystem(lab1Start),
      traceBenchFan(lab1Start)
    ).find((c) => c.id === 'tame-chromatic')!;
    expect(ev1Start.passed).toBe(false);
    expect(ev1Start.progress).toBeLessThan(100);

    // Built-in Fraunhofer Achromat preset satisfies |LCA| < 35 µm directly
    const achromat = OPTICAL_PRESETS.find((p) => p.id === 'achromatic-doublet')!.create();
    const ev1Achromat = evaluateChallenges(
      achromat,
      analyzeOpticalSystem(achromat),
      traceBenchFan(achromat)
    ).find((c) => c.id === 'tame-chromatic')!;
    expect(ev1Achromat.passed).toBe(true);
    expect(ev1Achromat.progress).toBe(100);

    // Hybrid N-BK7 + negative-dispersion Fresnel DOE also cancels axial color below 35 µm
    const hybridSolved: OpticalSystem = {
      ...lab1Start,
      elements: [
        {
          id: 'c1-crown',
          kind: 'lens',
          name: 'L1 Crown',
          z: -10,
          thickness: 6,
          apertureRadius: 18,
          front: { radiusY: 50 },
          back: { radiusY: -100 },
          glass: 'N-BK7',
          coatingPreset: 'bbar-3layer',
          coatingIndex: 1.38,
          coatingThicknessNm: 99.6,
        },
        {
          id: 'c1-doe',
          kind: 'doe',
          name: 'D2 Achromatizing DOE',
          z: -2,
          thickness: 2.4,
          apertureRadius: 18,
          designFocalLengthMm: 1080,
          designWavelengthNm: 550,
          diffractionOrder: 1,
          glass: 'FUSED_SILICA',
          coatingPreset: 'bbar-3layer',
          coatingIndex: 1.38,
          coatingThicknessNm: 99.6,
        },
      ],
    };
    const ev1Pass = evaluateChallenges(
      hybridSolved,
      analyzeOpticalSystem(hybridSolved),
      traceBenchFan(hybridSolved)
    ).find((c) => c.id === 'tame-chromatic')!;
    expect(ev1Pass.passed).toBe(true);
    expect(ev1Pass.progress).toBe(100);

    // 2. Eliminate Cinema Flare (BBAR vs Uncoated)
    const lab2Start = createChallengeStarterSystem('eliminate-flare');
    const ev2Start = evaluateChallenges(
      lab2Start,
      analyzeOpticalSystem(lab2Start),
      traceBenchFan(lab2Start)
    ).find((c) => c.id === 'eliminate-flare')!;
    expect(ev2Start.passed).toBe(false);

    const lab2Solved = cloneSystem(lab2Start);
    for (const el of lab2Solved.elements) {
      el.coatingPreset = 'bbar-3layer';
      el.coatingThicknessNm = 99.64;
    }
    const ev2Pass = evaluateChallenges(
      lab2Solved,
      analyzeOpticalSystem(lab2Solved),
      traceBenchFan(lab2Solved)
    ).find((c) => c.id === 'eliminate-flare')!;
    expect(ev2Pass.passed).toBe(true);
    expect(ev2Pass.progress).toBe(100);

    // 3. Athermalize Across -20°C..+60°C
    const lab3Start = createChallengeStarterSystem('athermalize-barrel');
    const ev3Start = evaluateChallenges(
      lab3Start,
      analyzeOpticalSystem(lab3Start),
      traceBenchFan(lab3Start)
    ).find((c) => c.id === 'athermalize-barrel')!;
    expect(ev3Start.passed).toBe(false);

    const lab3Solved = cloneSystem(lab3Start);
    lab3Solved.thermal = { temperatureC: 60, barrelMaterial: 'titanium' };
    const ev3Pass = evaluateChallenges(
      lab3Solved,
      analyzeOpticalSystem(lab3Solved),
      traceBenchFan(lab3Solved)
    ).find((c) => c.id === 'athermalize-barrel')!;
    expect(ev3Pass.passed).toBe(true);
    expect(ev3Pass.progress).toBe(100);

    // 4. Total Internal Reflection Prism Trap
    const lab4Start = createChallengeStarterSystem('tir-prism-trap');
    const ev4Start = evaluateChallenges(
      lab4Start,
      analyzeOpticalSystem(lab4Start),
      traceBenchFan(lab4Start)
    ).find((c) => c.id === 'tir-prism-trap')!;
    expect(ev4Start.passed).toBe(false);

    const lab4Solved = cloneSystem(lab4Start);
    if (lab4Solved.elements[0]?.kind === 'prism') {
      lab4Solved.elements[0].glass = 'DIAMOND';
      lab4Solved.elements[0].angleDeg = 75;
    }
    lab4Solved.sourceAngleDeg = 22;
    const ev4Pass = evaluateChallenges(
      lab4Solved,
      analyzeOpticalSystem(lab4Solved),
      traceBenchFan(lab4Solved)
    ).find((c) => c.id === 'tir-prism-trap')!;
    expect(ev4Pass.passed).toBe(true);
    expect(ev4Pass.progress).toBe(100);
  });

  it('produces valid bounded progress [0..100] and non-empty readouts across all presets', () => {
    for (const preset of OPTICAL_PRESETS) {
      const sys = preset.create();
      const evals = evaluateChallenges(sys, analyzeOpticalSystem(sys), traceBenchFan(sys));
      expect(evals.length).toBe(4);
      for (const ev of evals) {
        expect(ev.progress).toBeGreaterThanOrEqual(0);
        expect(ev.progress).toBeLessThanOrEqual(100);
        expect(ev.readout.length).toBeGreaterThan(5);
        expect(ev.hint.length).toBeGreaterThan(10);
      }
    }
  });
});

describe('M20 — High-Resolution Offline Spectral Path-Traced Poster Buffer', () => {
  it('defines 2560×1440 50,000-ray exhibition spec and generates chunked HDR spectral caustic buffers', () => {
    expect(POSTER_WIDTH).toBe(2560);
    expect(POSTER_HEIGHT).toBe(1440);
    expect(POSTER_TOTAL_RAYS).toBe(50_000);

    const prism = OPTICAL_PRESETS.find((p) => p.id === 'sf11-prism-caustics')!.create();
    const session = new PosterSpectralSession(prism, {
      width: 240,
      height: 135,
      totalRays: 900,
    });

    let chunks = 0;
    while (!session.isComplete) {
      const added = session.stepChunk(300);
      expect(added).toBeGreaterThan(0);
      chunks++;
    }
    expect(chunks).toBe(3);
    expect(session.raysDone).toBe(900);

    const res = session.finalizeToneMap();
    expect(res.width).toBe(240);
    expect(res.height).toBe(135);
    expect(res.rgba.length).toBe(240 * 135 * 4);
    expect(res.hdrBuffer.hdr.length).toBe(240 * 135 * 3);
    expect(res.peakRadiance).toBeGreaterThan(0.5);
    expect(res.litPixelCount).toBeGreaterThan(400);

    // Verify full-spectrum R, G, and B channels all accumulate positive caustic energy with zero NaNs
    let nonFiniteHdr = 0;
    let negativeHdr = 0;
    for (let i = 0; i < res.hdrBuffer.hdr.length; i++) {
      const v = res.hdrBuffer.hdr[i];
      if (!Number.isFinite(v)) nonFiniteHdr++;
      if (v < 0) negativeHdr++;
    }
    expect(nonFiniteHdr).toBe(0);
    expect(negativeHdr).toBe(0);

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let outOfRangeRgba = 0;
    for (let i = 0; i < res.rgba.length; i += 4) {
      const r = res.rgba[i];
      const g = res.rgba[i + 1];
      const b = res.rgba[i + 2];
      if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) outOfRangeRgba++;
      sumR += r;
      sumG += g;
      sumB += b;
    }
    expect(outOfRangeRgba).toBe(0);
    expect(sumR).toBeGreaterThan(5000);
    expect(sumG).toBeGreaterThan(5000);
    expect(sumB).toBeGreaterThan(5000);

    // Verify synchronous helper produces deterministic non-empty output for Cooke Triplet
    const cooke = OPTICAL_PRESETS[0].create();
    const resCooke = generatePosterSpectralBuffer(cooke, 200, 112, 600, 200);
    expect(resCooke.totalRays).toBe(600);
    expect(resCooke.litPixelCount).toBeGreaterThan(300);
  });
});

import {
  clampSplitRatio,
  computeComparatorDelta,
  createPinnedReference,
  formatSignedDeltaMm,
  sampleMtfAtFreq,
} from './comparator';
import {
  analyzeFocusPull,
  createDefaultFocusPullState,
  distanceMToFocusNorm,
  FOCUS_NEAR_M,
  focusNormToDistanceM,
  formatFocusDistance,
  stepFocusPullPhase,
} from './focusPull';
import {
  getGlassMapPoints,
  GLASS_MAP_BOUNDS,
  hitTestGlassMap,
  NORMAL_GLASS_LINE,
  projectGlassToCanvas,
} from '../render/glassMap';

describe('M21 — Live A/B Lens Comparator (Deep-Clone Snapshot & Differential Telemetry)', () => {
  it('deep-clones Reference A optical prescription & metrics completely immune to live Lens B edits', () => {
    const live = cloneSystem(OPTICAL_PRESETS[0].create());
    const liveMetricsBefore = analyzeOpticalSystem(live);
    const refA = createPinnedReference(live, liveMetricsBefore);

    const origSensorZ = refA.system.sensorZ;
    const origGlass = refA.system.elements[0].glass;
    const origRms = refA.metrics.rmsSpotRadiusMm;
    const origPsf0 = refA.metrics.psf.data[0];

    // Mutate live Lens B heavily across elements, glass, sensorZ, and PSF buffer
    live.sensorZ += 9.5;
    live.elements[0].glass = 'DIAMOND';
    if (live.elements[0].kind === 'lens') {
      live.elements[0].front.radiusY = 120;
    }
    liveMetricsBefore.psf.data[0] = 999;

    // Reference A must remain 100% untouched
    expect(refA.system.sensorZ).toBe(origSensorZ);
    expect(refA.system.elements[0].glass).toBe(origGlass);
    expect(refA.metrics.rmsSpotRadiusMm).toBe(origRms);
    expect(refA.metrics.psf.data[0]).toBe(origPsf0);
  });

  it('computes accurate ΔRMS, ΔLCA, and ΔMTF50 deltas and clamps split wipe ratio cleanly', () => {
    // Comparing identical systems yields zero deltas
    const cooke = cloneSystem(OPTICAL_PRESETS[0].create());
    const mCooke = analyzeOpticalSystem(cooke);
    const refSame = createPinnedReference(cooke, mCooke);
    const dZero = computeComparatorDelta(refSame.metrics, mCooke);
    expect(dZero.deltaRmsMm).toBeCloseTo(0, 10);
    expect(dZero.deltaLcaMm).toBeCloseTo(0, 10);
    expect(dZero.deltaMtf50).toBeCloseTo(0, 10);
    expect(dZero.rmsImproved).toBe(false);
    expect(dZero.lcaImproved).toBe(false);

    // Comparing defocused Ref A against sharp in-focus Lens B (stopped-down Fraunhofer Achromat) shows improved RMS & higher MTF50
    const achromatBase = cloneSystem(
      OPTICAL_PRESETS.find((p) => p.id === 'achromatic-doublet')!.create()
    );
    achromatBase.aperture.radius = 4.0;
    const mAchNom = analyzeOpticalSystem(achromatBase);

    const defocused = cloneSystem(achromatBase);
    defocused.sensorZ = mAchNom.focalPlaneZ + 3.5;
    const mDef = analyzeOpticalSystem(defocused);
    const refDef = createPinnedReference(defocused, mDef);

    const sharp = cloneSystem(achromatBase);
    sharp.sensorZ = mAchNom.focalPlaneZ;
    const mSharp = analyzeOpticalSystem(sharp);

    const dFocus = computeComparatorDelta(refDef.metrics, mSharp);
    expect(dFocus.deltaRmsMm).toBeLessThan(-0.05);
    expect(dFocus.deltaRmsUm).toBeCloseTo(dFocus.deltaRmsMm * 1000, 6);
    expect(dFocus.rmsImproved).toBe(true);
    expect(dFocus.deltaMtf50).toBeGreaterThan(0.05);
    expect(sampleMtfAtFreq(mSharp.mtfCurve, 50)).toBeGreaterThan(
      sampleMtfAtFreq(mDef.mtfCurve, 50)
    );

    // Comparing high-LCA N-SF11 singlet (Ref A) against Fraunhofer Achromat (Live B) shows strong ΔLCA reduction
    const singlet = createChallengeStarterSystem('tame-chromatic');
    const achromat = OPTICAL_PRESETS.find((p) => p.id === 'achromatic-doublet')!.create();
    const refSinglet = createPinnedReference(singlet);
    const mAchromat = analyzeOpticalSystem(achromat);
    const dChroma = computeComparatorDelta(refSinglet.metrics, mAchromat);
    expect(dChroma.deltaLcaMm).toBeLessThan(-0.1);
    expect(dChroma.lcaImproved).toBe(true);

    // Formatting & split-ratio clamping invariants
    expect(formatSignedDeltaMm(0)).toBe('0µm');
    expect(formatSignedDeltaMm(-0.025)).toBe('−25µm');
    expect(formatSignedDeltaMm(0.042)).toBe('+42µm');
    expect(formatSignedDeltaMm(1.25)).toBe('+1.25mm');
    expect(clampSplitRatio(-0.5)).toBeCloseTo(0.08, 6);
    expect(clampSplitRatio(1.5)).toBeCloseTo(0.92, 6);
    expect(clampSplitRatio(0.45)).toBeCloseTo(0.45, 6);
    expect(clampSplitRatio(Number.NaN)).toBe(0.5);
  });
});

describe('M22 — Cinema Focus-Pull Rack Animator & Focus Breathing Analyzer', () => {
  it('maps diopter-linear focus ring cleanly between Near 0.8 m and Infinity with exact round-trip', () => {
    expect(focusNormToDistanceM(0)).toBeCloseTo(FOCUS_NEAR_M, 6);
    expect(focusNormToDistanceM(1)).toBe(Infinity);
    expect(formatFocusDistance(Infinity)).toBe('∞');
    expect(formatFocusDistance(0.8)).toBe('0.80 m');
    expect(formatFocusDistance(2.5)).toBe('2.5 m');

    for (const d of [0.8, 1.2, 2.0, 5.0, 12.0]) {
      const u = distanceMToFocusNorm(d);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThan(1);
      expect(focusNormToDistanceM(u)).toBeCloseTo(d, 5);
    }
  });

  it('computes exact Gaussian conjugate image-plane shift Δz = f^2/(s_o - f) and cinema focus breathing ΔFOV%', () => {
    const cooke = cloneSystem(OPTICAL_PRESETS[0].create());
    const mCooke = analyzeOpticalSystem(cooke);
    const efl = Math.abs(mCooke.eflMm);

    const atInf = analyzeFocusPull(cooke, mCooke, 1.0);
    const atMid = analyzeFocusPull(cooke, mCooke, 0.5); // 1.6 m
    const atNear = analyzeFocusPull(cooke, mCooke, 0.0); // 0.8 m

    expect(atInf.valid).toBe(true);
    expect(atInf.imageShiftMm).toBeCloseTo(0, 6);
    expect(atInf.breathingPct).toBeCloseTo(0, 6);
    expect(atInf.fovScale).toBeCloseTo(1.0, 6);
    expect(atInf.bokehSqueezeRatio).toBeCloseTo(1.0, 6);
    expect(atInf.isAnamorphic).toBe(false);

    // Exact Gaussian conjugate check at Near 0.8 m (s_o = 800 mm): Δz = f^2 / (800 - f)
    const expectedShiftNear = (efl * efl) / (800 - efl);
    expect(atNear.objectDistanceM).toBeCloseTo(0.8, 5);
    expect(atNear.imageShiftMm).toBeCloseTo(expectedShiftNear, 4);
    expect(atNear.imageShiftMm).toBeGreaterThan(atMid.imageShiftMm);
    expect(atMid.imageShiftMm).toBeGreaterThan(0);

    // Unit-focus close-focusing narrows FOV (negative focus breathing ΔFOV% < 0, fovScale > 1)
    expect(atNear.breathingPct).toBeLessThan(-2.0);
    expect(atNear.breathingPct).toBeLessThan(atMid.breathingPct);
    expect(atMid.breathingPct).toBeLessThan(0);
    expect(atNear.fovScale).toBeGreaterThan(1.02);

    // Cat's-eye mechanical vignetting stays bounded in (0, 1) and increases at close focus
    expect(atNear.catsEyeVignetting).toBeGreaterThan(atInf.catsEyeVignetting);
    expect(atNear.catsEyeVignetting).toBeLessThan(1.0);
  });

  it('detects anamorphic oval bokeh squeeze with close-focus mumps and animates focus rack smoothly', () => {
    const ana = cloneSystem(OPTICAL_PRESETS.find((p) => p.id === 'anamorphic-cinema')!.create());
    const mAna = analyzeOpticalSystem(ana);
    const anaInf = analyzeFocusPull(ana, mAna, 1.0);
    const anaNear = analyzeFocusPull(ana, mAna, 0.0);

    expect(anaInf.valid).toBe(true);
    expect(anaInf.isAnamorphic).toBe(true);
    expect(anaInf.bokehSqueezeRatio).toBeGreaterThan(1.6);
    // Anamorphic mumps: squeeze ratio reduces slightly at close focus (0.8 m < Inf)
    expect(anaNear.bokehSqueezeRatio).toBeLessThan(anaInf.bokehSqueezeRatio);
    expect(anaNear.bokehSqueezeRatio).toBeGreaterThan(1.4);

    // Smooth rack oscillator stays within [0, 1] and traverses near & far focus
    const fpState = createDefaultFocusPullState();
    let minNorm = 1;
    let maxNorm = 0;
    for (let i = 0; i < 120; i++) {
      const u = stepFocusPullPhase(fpState, 0.1);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(1);
      if (u < minNorm) minNorm = u;
      if (u > maxNorm) maxNorm = u;
    }
    expect(minNorm).toBeLessThan(0.05);
    expect(maxNorm).toBeGreaterThan(0.95);
  });
});

describe('M23 — Interactive Schott Glass Map (V_d vs. n_d) Coordinate Ordering & Lookup', () => {
  it('orders glasses strictly on inverted-Vd X-axis and ascending-nd Y-axis and highlights anomalous CaF2', () => {
    const pts = getGlassMapPoints();
    expect(pts.length).toBe(SELECTABLE_GLASSES.length);
    expect(NORMAL_GLASS_LINE.length).toBeGreaterThanOrEqual(4);
    expect(GLASS_MAP_BOUNDS.vdMax).toBeGreaterThan(GLASS_MAP_BOUNDS.vdMin);
    expect(GLASS_MAP_BOUNDS.ndMax).toBeGreaterThan(GLASS_MAP_BOUNDS.ndMin);

    const byId = Object.fromEntries(pts.map((p) => [p.id, p]));
    expect(byId['CaF2'].isAnomalous).toBe(true);
    expect(byId['N-BK7'].isAnomalous).toBe(false);

    const W = 244;
    const H = 126;
    const pCaf2 = projectGlassToCanvas(byId['CaF2'].nd, byId['CaF2'].vd, W, H);
    const pSio2 = projectGlassToCanvas(byId['FUSED_SILICA'].nd, byId['FUSED_SILICA'].vd, W, H);
    const pBk7 = projectGlassToCanvas(byId['N-BK7'].nd, byId['N-BK7'].vd, W, H);
    const pDiamond = projectGlassToCanvas(byId['DIAMOND'].nd, byId['DIAMOND'].vd, W, H);
    const pLasf9 = projectGlassToCanvas(byId['N-LASF9'].nd, byId['N-LASF9'].vd, W, H);
    const pSf11 = projectGlassToCanvas(byId['N-SF11'].nd, byId['N-SF11'].vd, W, H);

    // Inverted Abbe V_d X-axis: CaF2 (95.2) < SiO2 (67.8) < N-BK7 (64.2) < Diamond (55.3) < N-LASF9 (32.2) < N-SF11 (25.8)
    expect(pCaf2.x).toBeLessThan(pSio2.x);
    expect(pSio2.x).toBeLessThan(pBk7.x);
    expect(pBk7.x).toBeLessThan(pDiamond.x);
    expect(pDiamond.x).toBeLessThan(pLasf9.x);
    expect(pLasf9.x).toBeLessThan(pSf11.x);

    // Ascending Refractive Index n_d upward (smaller canvas Y = higher n_d):
    // Diamond (2.42) < N-LASF9 (1.85) < N-SF11 (1.78) < N-BK7 (1.52) < SiO2 (1.46) < CaF2 (1.43)
    expect(pDiamond.y).toBeLessThan(pLasf9.y);
    expect(pLasf9.y).toBeLessThan(pSf11.y);
    expect(pSf11.y).toBeLessThan(pBk7.y);
    expect(pBk7.y).toBeLessThan(pSio2.y);
    expect(pSio2.y).toBeLessThan(pCaf2.y);
  });

  it('resolves exact glass click hit-testing across every catalog dot and returns null in empty space', () => {
    const W = 244;
    const H = 126;
    const pts = getGlassMapPoints();

    for (const pt of pts) {
      const pos = projectGlassToCanvas(pt.nd, pt.vd, W, H);
      expect(hitTestGlassMap(pos.x, pos.y, W, H)).toBe(pt.id);
      expect(hitTestGlassMap(pos.x + 2, pos.y - 2, W, H)).toBe(pt.id);
    }

    // Far top-left empty corner (high Vd=100, high nd=2.5) has no glass dot
    expect(hitTestGlassMap(GLASS_MAP_BOUNDS.padL + 2, GLASS_MAP_BOUNDS.padT + 2, W, H, 12)).toBeNull();
  });
});

import { resolveReferenceShortLabel } from './comparator';
import { computeBenchTransform, computeElementLabelOffsets } from '../render/benchRenderer';
import {
  computeDepthOfField,
  computeMultiFieldMatrix,
  computeThroughFocusProfile,
  DEFAULT_COC_MM,
} from './throughFocus';
import { synthesizeInterferogram } from './waveOptics';

describe('Wave 5 Micro-Polish — Concise A|B Preset Labels & Staggered Lens Material Labels', () => {
  it('uses concise curated preset short names in Reference A badge without mid-word clipping', () => {
    const petzval = OPTICAL_PRESETS.find((p) => p.id === 'petzval-swirl')!.create();
    const snap = createPinnedReference(petzval);
    expect(snap.label).toBe('Petzval Swirl');
    expect(snap.label).not.toContain('Port');

    for (const preset of OPTICAL_PRESETS) {
      const sys = preset.create();
      expect(resolveReferenceShortLabel(sys)).toBe(preset.label);
    }

    // Custom long name truncates cleanly on word boundary instead of mid-word
    const custom = cloneSystem(petzval);
    custom.id = 'custom-cinema-lens';
    custom.name = 'Custom Ultra Wide Cinema Prime (Prototype)';
    const customLabel = resolveReferenceShortLabel(custom);
    expect(customLabel.length).toBeLessThanOrEqual(16);
    expect(customLabel).toBe('Custom Ultra');
  });

  it('staggers alternating glass material labels vertically on closely spaced lenses (Petzval L1/L2)', () => {
    const petzval = OPTICAL_PRESETS.find((p) => p.id === 'petzval-swirl')!.create();
    const xf = computeBenchTransform(petzval, 600, 620, { z: 0, y: 0 }, 1.0);
    const offsets = computeElementLabelOffsets(petzval.elements, xf);

    const yL1 = offsets.get('pz-front-crown')!;
    const yL2 = offsets.get('pz-front-flint')!;
    expect(yL1).toBeDefined();
    expect(yL2).toBeDefined();
    // Closely spaced L1 (N-BK7) and L2 (N-SF11) must stagger vertically by >= 10 px
    expect(Math.abs(yL2 - yL1)).toBeGreaterThanOrEqual(10);
  });
});

describe('M24 — Through-Focus MTF & Depth-of-Field (DoF) Focus-Stack Profiler', () => {
  it('sweeps ±1.5 mm around nominal focus at 30 lp/mm with peak MTF near best focus', () => {
    const cooke = OPTICAL_PRESETS.find((p) => p.id === 'cooke-triplet')!.create();
    const metrics = analyzeOpticalSystem(cooke);
    const tf = computeThroughFocusProfile(cooke, metrics);

    expect(tf.valid).toBe(true);
    expect(tf.freqLpMm).toBe(30);
    expect(tf.spanMm).toBeCloseTo(1.5, 6);
    expect(tf.samples.length).toBe(31);
    expect(tf.samples[0].offsetMm).toBeCloseTo(-1.5, 6);
    expect(tf.samples[tf.samples.length - 1].offsetMm).toBeCloseTo(1.5, 6);

    // Every sample MTF must be finite and within [0, 1]
    for (const s of tf.samples) {
      expect(s.mtfTangential).toBeGreaterThanOrEqual(0);
      expect(s.mtfTangential).toBeLessThanOrEqual(1);
      expect(s.mtfSagittal).toBeGreaterThanOrEqual(0);
      expect(s.mtfSagittal).toBeLessThanOrEqual(1);
      expect(Number.isFinite(s.rmsSpotMm)).toBe(true);
    }

    // Best focus peak lies cleanly near nominal focus and beats extreme ±1.5 mm defocus
    expect(Math.abs(tf.peakFocusOffsetMm)).toBeLessThan(1.1);
    expect(tf.peakMtfAvg).toBeGreaterThan(0.2);
    const edgeAvg = 0.5 * (tf.samples[0].mtfAvg + tf.samples[tf.samples.length - 1].mtfAvg);
    expect(tf.peakMtfAvg).toBeGreaterThan(edgeAvg);

    // High-resolution Achromatic Doublet achieves strong Through-Focus peak MTF at 30 lp/mm
    const achromat = OPTICAL_PRESETS.find((p) => p.id === 'achromatic-doublet')!.create();
    const tfAcho = computeThroughFocusProfile(achromat, analyzeOpticalSystem(achromat));
    expect(tfAcho.valid).toBe(true);
    expect(tfAcho.peakMtfAvg).toBeGreaterThan(0.6);
  });

  it('computes exact hyperfocal distance & widens both object-space DoF and Through-Focus FWHM when stopping down f-stop', () => {
    // Exact analytical check: f = 50 mm, N = 2.0, c = 0.030 mm -> H = 50^2/(2*0.03) + 50 = 41716.67 mm
    const dofF2 = computeDepthOfField(50, 2.0, 3000, DEFAULT_COC_MM);
    const dofF8 = computeDepthOfField(50, 8.0, 3000, DEFAULT_COC_MM);
    expect(dofF2.valid).toBe(true);
    expect(dofF2.hyperfocalMm).toBeCloseTo((50 * 50) / (2.0 * 0.03) + 50, 4);
    expect(dofF8.hyperfocalMm).toBeCloseTo((50 * 50) / (8.0 * 0.03) + 50, 4);
    expect(dofF8.hyperfocalMm).toBeLessThan(dofF2.hyperfocalMm);
    expect(dofF8.totalDofMm).toBeGreaterThan(dofF2.totalDofMm * 3.5);
    expect(dofF8.depthOfFocusHalfMm).toBeCloseTo(dofF2.depthOfFocusHalfMm * 4, 6);

    // Stopping down Cooke Triplet aperture radius widens DoF & Through-Focus envelope
    const wide = cloneSystem(OPTICAL_PRESETS.find((p) => p.id === 'cooke-triplet')!.create());
    wide.aperture.radius = 12.0;
    const stopped = cloneSystem(wide);
    stopped.aperture.radius = 5.0;

    const tfWide = computeThroughFocusProfile(wide, analyzeOpticalSystem(wide));
    const tfStopped = computeThroughFocusProfile(stopped, analyzeOpticalSystem(stopped));

    expect(tfStopped.dof.fNumber).toBeGreaterThan(tfWide.dof.fNumber * 1.8);
    expect(tfStopped.dof.hyperfocalMm).toBeLessThan(tfWide.dof.hyperfocalMm);
    expect(tfStopped.dof.totalDofMm).toBeGreaterThan(tfWide.dof.totalDofMm);
    expect(tfStopped.dof.depthOfFocusHalfMm).toBeGreaterThan(tfWide.dof.depthOfFocusHalfMm);
    expect(tfStopped.fwhmMm).toBeGreaterThanOrEqual(tfWide.fwhmMm);
  });
});

describe('M25 — Live Twyman-Green / Fizeau Double-Pass Interferogram Visualizer', () => {
  it('enforces exact [0, 1] intensity bounds, NaN outside iris, accurate tilt fringe count, and pi phase inversion', () => {
    const flatWave = {
      zernike: {
        piston: 0,
        tiltX: 0,
        tiltY: 0,
        defocus: 0,
        astig45: 0,
        astig0: 0,
        comaY: 0,
        comaX: 0,
        trefoilY: 0,
        trefoilX: 0,
        spherical: 0,
        astigmatismMag: 0,
        comaMag: 0,
        trefoilMag: 0,
      },
      rmsWaves: 0,
      pvWaves: 0,
      irisBlades: 12,
    };

    const ifg4 = synthesizeInterferogram(flatWave, {
      size: 96,
      tiltFringesX: 4,
      tiltFringesY: 0,
      phaseRad: 0,
    });
    const ifg8 = synthesizeInterferogram(flatWave, {
      size: 96,
      tiltFringesX: 8,
      tiltFringesY: 0,
      phaseRad: 0,
    });
    const ifg4Pi = synthesizeInterferogram(flatWave, {
      size: 96,
      tiltFringesX: 4,
      tiltFringesY: 0,
      phaseRad: Math.PI,
    });

    expect(ifg4.minIntensity).toBeGreaterThanOrEqual(0);
    expect(ifg4.maxIntensity).toBeLessThanOrEqual(1);
    expect(ifg4.maxIntensity - ifg4.minIntensity).toBeGreaterThan(0.95);
    // Corner pixel outside circular iris must be NaN
    expect(Number.isNaN(ifg4.intensity[0])).toBe(true);

    // Exact carrier fringe count scales directly with reference mirror tilt
    expect(ifg4.equatorFringeCount).toBeGreaterThanOrEqual(3);
    expect(ifg4.equatorFringeCount).toBeLessThanOrEqual(5);
    expect(ifg8.equatorFringeCount).toBeGreaterThanOrEqual(7);
    expect(ifg8.equatorFringeCount).toBeLessThanOrEqual(9);
    expect(ifg8.equatorFringeCount).toBeGreaterThan(ifg4.equatorFringeCount);

    // Phase-stepping by pi exactly complements fringe intensity: I(phi + pi) = 1 - I(phi)
    let checked = 0;
    for (let i = 0; i < ifg4.intensity.length; i++) {
      const a = ifg4.intensity[i];
      const b = ifg4Pi.intensity[i];
      if (Number.isFinite(a) && Number.isFinite(b)) {
        expect(a + b).toBeCloseTo(1.0, 5);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(4000);

    // Real traced Cooke Triplet wavefront also yields valid [0, 1] fringes
    const cooke = OPTICAL_PRESETS[0].create();
    const wave = computeWavefrontAndPSF(cooke, analyzeOpticalSystem(cooke), 550);
    const ifgCooke = synthesizeInterferogram(wave, { size: 64, tiltFringesX: 5, phaseRad: 0.7 });
    expect(ifgCooke.minIntensity).toBeGreaterThanOrEqual(0);
    expect(ifgCooke.maxIntensity).toBeLessThanOrEqual(1);
    expect(ifgCooke.maxIntensity).toBeGreaterThan(0.9);
  });
});

describe('M26 — Multi-Field Off-Axis Matrix (0°, 7°, 14° Simultaneous Spot & MTF50 Grid)', () => {
  it('captures real off-axis RMS spot growth and image-height progression across 0°/7°/14° on Cooke & Petzval', () => {
    for (const presetId of ['cooke-triplet', 'petzval-swirl']) {
      const sys = OPTICAL_PRESETS.find((p) => p.id === presetId)!.create();
      const metrics = analyzeOpticalSystem(sys);
      const matrix = computeMultiFieldMatrix(sys, metrics);

      expect(matrix.valid).toBe(true);
      expect(matrix.freqLpMm).toBe(50);
      expect(matrix.fields.map((f) => f.angleDeg)).toEqual([0, 7, 14]);

      const [f0, f7, f14] = matrix.fields;
      expect(f0.valid).toBe(true);
      expect(f7.valid).toBe(true);
      expect(f14.valid).toBe(true);

      // Image height grows strictly from 0° -> 7° -> 14°
      expect(f0.imageHeightMm).toBeLessThan(0.05);
      expect(f7.imageHeightMm).toBeGreaterThan(f0.imageHeightMm + 2);
      expect(f14.imageHeightMm).toBeGreaterThan(f7.imageHeightMm + 2);

      // Off-axis coma & astigmatism enlarge corner (14°) RMS spot compared to on-axis (0°)
      expect(f14.rmsSpotRadiusMm).toBeGreaterThan(f0.rmsSpotRadiusMm);

      // All T/S MTF50 values stay strictly within [0, 1]
      for (const f of matrix.fields) {
        expect(f.mtf50Tangential).toBeGreaterThanOrEqual(0);
        expect(f.mtf50Tangential).toBeLessThanOrEqual(1);
        expect(f.mtf50Sagittal).toBeGreaterThanOrEqual(0);
        expect(f.mtf50Sagittal).toBeLessThanOrEqual(1);
        expect(Number.isFinite(f.rmsSpotRadiusMm)).toBe(true);
      }
    }

    // Prism-only mode returns valid=false gracefully without NaN
    const prism = OPTICAL_PRESETS.find((p) => p.id === 'sf11-prism-caustics')!.create();
    const prismMatrix = computeMultiFieldMatrix(prism, analyzeOpticalSystem(prism));
    expect(prismMatrix.valid).toBe(false);
    expect(prismMatrix.fields.length).toBe(3);
  });
});

// ============================================================================
// Wave 7 Tests — M27 Museum Tour, M28 Tolerancing, M29 Perf HUD & M30 Stress
// ============================================================================

import {
  createInitialTourState,
  exitMuseumTour,
  getCurrentTourChapter,
  MUSEUM_TOUR_CHAPTERS,
  nextTourChapter,
  prevTourChapter,
  startMuseumTour,
  stepMuseumTour,
  toggleTourPlaying,
} from './museumTour';
import { runMonteCarloTolerancing } from './tolerancing';
import { formatRaysPerSec, PerfTelemetryTracker } from '../render/perfHud';
import { BARREL_MATERIAL_LIST } from './thermal';

describe('M27 — Guided Cinema Lens Museum Tour (5-Chapter Optical History Exhibit)', () => {
  it('defines all 5 narrated chapters mapped to valid presets with 2D/3D, Pol & IFG view variety', () => {
    expect(MUSEUM_TOUR_CHAPTERS.length).toBe(5);

    const presetIds = new Set(OPTICAL_PRESETS.map((p) => p.id));
    for (let i = 0; i < MUSEUM_TOUR_CHAPTERS.length; i++) {
      const ch = MUSEUM_TOUR_CHAPTERS[i];
      expect(ch.index).toBe(i + 1);
      expect(presetIds.has(ch.presetId)).toBe(true);
      expect(ch.title.length).toBeGreaterThan(8);
      expect(ch.narration.length).toBeGreaterThan(40);
      expect(ch.durationSec).toBeGreaterThanOrEqual(5);
    }

    // Must showcase both 3D Cutaway, Polarization Overlay, and Live Interferogram views
    expect(MUSEUM_TOUR_CHAPTERS.some((c) => c.viewMode === '3d')).toBe(true);
    expect(MUSEUM_TOUR_CHAPTERS.some((c) => c.polarizationEnabled)).toBe(true);
    expect(MUSEUM_TOUR_CHAPTERS.some((c) => c.diagTab === 'focus-ifg')).toBe(true);
  });

  it('transitions cleanly across Prev, Next, Play/Pause, auto-advance wrap-around, and Exit', () => {
    const idle = createInitialTourState();
    expect(idle.active).toBe(false);

    let tour = startMuseumTour(0);
    expect(tour.active).toBe(true);
    expect(tour.playing).toBe(true);
    expect(getCurrentTourChapter(tour).presetId).toBe('cooke-triplet');

    // Wrap backward from Chapter 1 -> Chapter 5
    const wrappedBack = prevTourChapter(tour);
    expect(wrappedBack.chapterIndex).toBe(4);
    expect(getCurrentTourChapter(wrappedBack).presetId).toBe('grin-doe-lab');

    // Wrap forward from Chapter 5 -> Chapter 1
    const wrappedFwd = nextTourChapter(wrappedBack);
    expect(wrappedFwd.chapterIndex).toBe(0);
    expect(getCurrentTourChapter(wrappedFwd).presetId).toBe('cooke-triplet');

    // Pause freezes elapsed progress without advancing chapter
    const paused = toggleTourPlaying(tour);
    expect(paused.playing).toBe(false);
    const pausedStep = stepMuseumTour(paused, 1.0);
    expect(pausedStep.chapterChanged).toBe(false);
    expect(pausedStep.state.elapsedSec).toBe(0);

    // Stepping across full chapter duration auto-advances to Chapter 2
    const dur = getCurrentTourChapter(tour).durationSec;
    let changed = false;
    for (let k = 0; k < Math.ceil(dur / 0.5) + 1; k++) {
      const res = stepMuseumTour(tour, 0.5);
      tour = res.state;
      if (res.chapterChanged) {
        changed = true;
        break;
      }
    }
    expect(changed).toBe(true);
    expect(tour.chapterIndex).toBe(1);
    expect(getCurrentTourChapter(tour).presetId).toBe('petzval-swirl');

    // Exit resets active/playing flags cleanly
    const exited = exitMuseumTour(tour);
    expect(exited.active).toBe(false);
    expect(exited.playing).toBe(false);
  });
});

describe('M28 — Monte Carlo Manufacturing Tolerancing Analyzer (50 Seeded Trials)', () => {
  it('runs 50 deterministic seeded trials with exact reproducibility and strict yield/percentile invariants', () => {
    const cooke = OPTICAL_PRESETS[0].create();
    const runA = runMonteCarloTolerancing(cooke, {
      trials: 50,
      seed: 202607,
      radiusPct: 0.005,
      thicknessMm: 0.025,
      indexDelta: 0.0005,
    });
    const runB = runMonteCarloTolerancing(cooke, {
      trials: 50,
      seed: 202607,
      radiusPct: 0.005,
      thicknessMm: 0.025,
      indexDelta: 0.0005,
    });
    const runDiffSeed = runMonteCarloTolerancing(cooke, {
      trials: 50,
      seed: 999111,
      radiusPct: 0.005,
      thicknessMm: 0.025,
      indexDelta: 0.0005,
    });

    expect(runA.valid).toBe(true);
    expect(runA.trials.length).toBe(50);

    // Exact determinism with identical seed
    expect(runA.rmsP50Mm).toBeCloseTo(runB.rmsP50Mm, 12);
    expect(runA.rmsP90Mm).toBeCloseTo(runB.rmsP90Mm, 12);
    expect(runA.mtf50P50).toBeCloseTo(runB.mtf50P50, 12);
    expect(runA.passYieldPct).toBe(runB.passYieldPct);

    // Distinct seeds produce distinct perturbed trials
    expect(runA.trials[0].rmsSpotMm).not.toBe(runDiffSeed.trials[0].rmsSpotMm);

    // Strict ordering & boundedness invariants
    expect(runA.rmsMinMm).toBeGreaterThan(0);
    expect(runA.rmsMinMm).toBeLessThanOrEqual(runA.rmsP50Mm);
    expect(runA.rmsP50Mm).toBeLessThanOrEqual(runA.rmsP90Mm);
    expect(runA.rmsP90Mm).toBeLessThanOrEqual(runA.rmsMaxMm);

    expect(runA.mtf50Min).toBeGreaterThanOrEqual(0);
    expect(runA.mtf50Min).toBeLessThanOrEqual(runA.mtf50P10);
    expect(runA.mtf50P10).toBeLessThanOrEqual(runA.mtf50P50);
    expect(runA.mtf50P50).toBeLessThanOrEqual(runA.mtf50Max);
    expect(runA.mtf50Max).toBeLessThanOrEqual(1);

    expect(runA.passCount).toBeGreaterThanOrEqual(0);
    expect(runA.passCount).toBeLessThanOrEqual(50);
    expect(runA.passYieldPct).toBeCloseTo((runA.passCount / 50) * 100, 8);

    // Histogram counts sum to exactly 50 trials
    const rmsBinSum = runA.rmsHistogram.bins.reduce((acc, b) => acc + b, 0);
    const mtfBinSum = runA.mtfHistogram.bins.reduce((acc, b) => acc + b, 0);
    expect(rmsBinSum).toBe(50);
    expect(mtfBinSum).toBe(50);
  });

  it('produces 100% yield under zero perturbation and degrades yield under loose manufacturing tolerances', () => {
    const achromat = OPTICAL_PRESETS.find((p) => p.id === 'achromatic-doublet')!.create();

    const zeroTol = runMonteCarloTolerancing(achromat, {
      trials: 20,
      seed: 42,
      radiusPct: 0,
      thicknessMm: 0,
      indexDelta: 0,
    });
    expect(zeroTol.valid).toBe(true);
    expect(zeroTol.passYieldPct).toBe(100);
    expect(zeroTol.rmsP50Mm).toBeCloseTo(zeroTol.nominalRmsMm, 8);
    expect(zeroTol.rmsP90Mm).toBeCloseTo(zeroTol.nominalRmsMm, 8);

    const looseTol = runMonteCarloTolerancing(achromat, {
      trials: 50,
      seed: 42,
      radiusPct: 0.04,
      thicknessMm: 0.25,
      indexDelta: 0.006,
    });
    expect(looseTol.valid).toBe(true);
    expect(looseTol.rmsP90Mm).toBeGreaterThan(zeroTol.rmsP90Mm);
    expect(looseTol.passYieldPct).toBeLessThanOrEqual(zeroTol.passYieldPct);

    // Prism-only mode returns valid=false gracefully
    const prism = OPTICAL_PRESETS.find((p) => p.id === 'sf11-prism-caustics')!.create();
    const prismTol = runMonteCarloTolerancing(prism, { trials: 15, seed: 7 });
    expect(prismTol.valid).toBe(false);
    expect(prismTol.trials.length).toBe(0);
  });
});

describe('M29 — Real-Time Frame-Budget & Ray-Throughput Performance HUD Telemetry', () => {
  it('computes accurate rolling FPS, rays/sec, caustic progress, FFT timing, and wraps ring buffer cleanly', () => {
    const tracker = new PerfTelemetryTracker(60);
    tracker.recordFftCompute(2.35);

    // Push 75 frames (> capacity 60) at steady 16.0 ms with 200 rays/frame -> 62.5 FPS, 12,500 rays/s
    for (let i = 0; i < 75; i++) {
      tracker.recordFrame(16.0, 200, Math.min(6000, (i + 1) * 140), 6000);
    }

    const snap = tracker.getSnapshot();
    expect(snap.historyMs.length).toBe(60);
    expect(snap.avgFrameMs).toBeCloseTo(16.0, 4);
    expect(snap.fps).toBeCloseTo(62.5, 2);
    expect(snap.raysPerSec).toBeCloseTo(12500, 1);
    expect(snap.causticSamples).toBe(6000);
    expect(snap.lastFftMs).toBeCloseTo(2.35, 5);
    expect(formatRaysPerSec(snap.raysPerSec)).toBe('12.5k/s');

    // Degenerate/NaN frame inputs never corrupt telemetry
    tracker.recordFrame(NaN, -100, NaN, 0);
    const safeSnap = tracker.getSnapshot();
    expect(Number.isFinite(safeSnap.fps)).toBe(true);
    expect(Number.isFinite(safeSnap.raysPerSec)).toBe(true);
    expect(safeSnap.raysPerSec).toBeGreaterThanOrEqual(0);
  });
});

describe('M30 — Edge-Case Stress Test Suite & Numerical Hardening', () => {
  it('handles ultra-fast f/0.95 apertures cleanly with finite metrics, valid MTF [0,1], and coherent FFT PSF', () => {
    const fastLens = cloneSystem(OPTICAL_PRESETS[0].create());
    const parax = computeParaxialABCD(fastLens, 587.56);
    const radiusForF095 = Math.abs(parax.efl) / (2 * 0.95);
    // Widen clear apertures and iris to achieve exact ultra-fast f/0.95
    for (const el of fastLens.elements) {
      if (el.kind === 'lens') {
        el.apertureRadius = Math.max(el.apertureRadius, radiusForF095 + 2);
      }
    }
    fastLens.aperture.enabled = true;
    fastLens.aperture.radius = radiusForF095;
    fastLens.aperture.outerRadius = radiusForF095 + 8;
    fastLens.beamHalfHeight = radiusForF095 * 0.96;

    const metrics = analyzeOpticalSystem(fastLens);
    expect(Number.isFinite(metrics.eflMm)).toBe(true);
    expect(metrics.fNumber).toBeCloseTo(0.95, 2);
    expect(Number.isFinite(metrics.rmsSpotRadiusMm)).toBe(true);
    expect(metrics.rmsSpotRadiusMm).toBeGreaterThan(0);

    for (const m of metrics.mtfCurve) {
      expect(m.tangential).toBeGreaterThanOrEqual(0);
      expect(m.tangential).toBeLessThanOrEqual(1);
      expect(m.sagittal).toBeGreaterThanOrEqual(0);
      expect(m.sagittal).toBeLessThanOrEqual(1);
      expect(Number.isFinite(m.diffractionLimit)).toBe(true);
    }

    const wave = computeWavefrontAndPSF(fastLens, metrics, 550);
    expect(Number.isFinite(wave.rmsWaves)).toBe(true);
    expect(Number.isFinite(wave.strehlRatio)).toBe(true);
    expect(wave.strehlRatio).toBeGreaterThanOrEqual(0);
    expect(wave.strehlRatio).toBeLessThanOrEqual(1);
  });

  it('preserves R + T = 1 and NaN-free unit vectors at grazing incidence (89.9°) and TIR critical thresholds', () => {
    const nDiamond = sellmeierIndex('DIAMOND', 550);
    const nSF11 = sellmeierIndex('N-SF11', 550);
    const normal = { x: 0, y: 0, z: -1 };

    // Grazing external incidence (89.9 deg) air -> Diamond & air -> SF11
    const grazingRad = (89.9 * Math.PI) / 180;
    const gDir = { x: 0, y: Math.sin(grazingRad), z: Math.cos(grazingRad) };
    const snellG = snellRefract(gDir, normal, 1.0, nDiamond);
    expect(snellG.tir).toBe(false);
    expect(Math.hypot(snellG.dir.x, snellG.dir.y, snellG.dir.z)).toBeCloseTo(1.0, 8);

    const fresG = fresnelUnpolarized(1.0, nDiamond, Math.cos(grazingRad));
    expect(fresG.R + fresG.T).toBeCloseTo(1.0, 10);
    expect(fresG.R).toBeGreaterThan(0.95);

    // Multi-layer coating stack at grazing TIR (Diamond -> Air & SF11 -> Air)
    for (const nHigh of [nDiamond, nSF11]) {
      const crit = Math.asin(1.0 / nHigh);
      for (const delta of [-1e-5, 0, 1e-5, 0.25]) {
        const ang = Math.min((89.95 * Math.PI) / 180, Math.max(0.01, crit + delta));
        const cosI = Math.cos(ang);
        const dir = { x: 0, y: Math.sin(ang), z: Math.cos(ang) };
        const s = snellRefract(dir, normal, nHigh, 1.0);
        expect(Math.hypot(s.dir.x, s.dir.y, s.dir.z)).toBeCloseTo(1.0, 8);
        expect(Number.isFinite(s.dir.y)).toBe(true);
        expect(Number.isFinite(s.dir.z)).toBe(true);

        const coat = evaluateElementCoating(nHigh, 1.0, cosI, 550, 'bbar-3layer', 1.38, 99.6);
        expect(coat.R + coat.T).toBeCloseTo(1.0, 8);
        expect(Number.isFinite(coat.R)).toBe(true);

        const amp = fresnelAmplitudes(nHigh, 1.0, cosI);
        expect(Number.isFinite(amp.rs.re)).toBe(true);
        expect(Number.isFinite(amp.rp.im)).toBe(true);
      }
    }

    // Degenerate/NaN guard checks on Snell & Fresnel
    const safeSnell = snellRefract({ x: 0, y: 0, z: 1 }, normal, NaN, -2);
    expect(Number.isFinite(safeSnell.dir.z)).toBe(true);
    const safeFres = fresnelUnpolarized(-1, NaN, NaN);
    expect(safeFres.R + safeFres.T).toBeCloseTo(1.0, 8);
  });

  it('survives -40°C and +85°C thermal extremes across every glass and barrel material without NaNs', () => {
    for (const glass of SELECTABLE_GLASSES) {
      const nCold = thermalRefractiveIndex(glass, 587.56, -40);
      const nNom = thermalRefractiveIndex(glass, 587.56, 20);
      const nHot = thermalRefractiveIndex(glass, 587.56, 85);
      expect(Number.isFinite(nCold)).toBe(true);
      expect(Number.isFinite(nHot)).toBe(true);
      expect(nCold).toBeGreaterThan(1.0);
      expect(nHot).toBeGreaterThan(1.0);

      if (glass === 'CaF2') {
        // CaF2 has negative dn/dT: hotter crystal has lower refractive index
        expect(nHot).toBeLessThan(nNom);
        expect(nCold).toBeGreaterThan(nNom);
      } else {
        // Positive dn/dT glasses increase refractive index with temperature
        expect(nHot).toBeGreaterThan(nNom);
        expect(nCold).toBeLessThan(nNom);
      }
    }

    for (const tempC of [-40, 85]) {
      for (const barrelMaterial of BARREL_MATERIAL_LIST) {
        const sys = cloneSystem(OPTICAL_PRESETS[0].create());
        sys.thermal = { temperatureC: tempC, barrelMaterial };
        const metrics = analyzeOpticalSystem(sys);
        const drift = computeThermalDrift(sys, computeParaxialABCD);
        expect(drift.valid).toBe(true);
        expect(Number.isFinite(drift.deltaBflUm)).toBe(true);
        expect(Number.isFinite(drift.netDefocusUm)).toBe(true);
        expect(Number.isFinite(metrics.eflMm)).toBe(true);
        expect(Number.isFinite(metrics.rmsSpotRadiusMm)).toBe(true);
        expect(metrics.avgTransmission).toBeGreaterThan(0);
        expect(metrics.avgTransmission).toBeLessThanOrEqual(1);
      }
    }
  });

  it('clamps zero-thickness, negative-thickness, and degenerate geometry inputs safely without NaNs', () => {
    // Degenerate zero/negative thickness lens + zero-length GRIN + zero-thickness DOE
    const hybrid = cloneSystem(OPTICAL_PRESETS.find((p) => p.id === 'grin-doe-lab')!.create());
    for (const el of hybrid.elements) {
      if (el.kind === 'lens') {
        el.thickness = 0;
      } else if (el.kind === 'grin') {
        el.length = 0;
      } else if (el.kind === 'doe') {
        el.thickness = -2.0;
      }
    }
    hybrid.aperture.radius = 0.05;

    const parax = computeParaxialABCD(hybrid, 587.56);
    expect(Number.isFinite(parax.focalPlaneZ)).toBe(true);

    const metrics = analyzeOpticalSystem(hybrid);
    expect(Number.isFinite(metrics.rmsSpotRadiusMm)).toBe(true);
    expect(Number.isFinite(metrics.lcaMm)).toBe(true);
    expect(metrics.avgTransmission).toBeGreaterThan(0);
    expect(metrics.avgTransmission).toBeLessThanOrEqual(1);

    const wave = computeWavefrontAndPSF(hybrid, metrics, 550);
    expect(Number.isFinite(wave.rmsWaves)).toBe(true);
    expect(Number.isFinite(wave.strehlRatio)).toBe(true);

    const tf = computeThroughFocusProfile(hybrid, metrics);
    expect(Number.isFinite(tf.peakFocusOffsetMm)).toBe(true);

    const mf = computeMultiFieldMatrix(hybrid, metrics);
    expect(mf.fields.length).toBe(3);
    for (const f of mf.fields) {
      expect(Number.isFinite(f.rmsSpotRadiusMm)).toBe(true);
      expect(Number.isFinite(f.mtf50Tangential)).toBe(true);
    }

    // Negative thickness lens under thermal shift also stays strictly finite
    const cookeNeg = cloneSystem(OPTICAL_PRESETS[0].create());
    if (cookeNeg.elements[0].kind === 'lens') {
      cookeNeg.elements[0].thickness = -1.5;
    }
    cookeNeg.thermal = { temperatureC: 85, barrelMaterial: 'aluminum' };
    const negMetrics = analyzeOpticalSystem(cookeNeg);
    expect(Number.isFinite(negMetrics.eflMm)).toBe(true);
    expect(negMetrics.avgTransmission).toBeGreaterThan(0);
    expect(negMetrics.avgTransmission).toBeLessThanOrEqual(1);
  });

  it('guarantees NaN-free numerical invariants across all 6 presets through every optical kernel', () => {
    for (const preset of OPTICAL_PRESETS) {
      const sys = preset.create();
      const metrics = analyzeOpticalSystem(sys);
      expect(Number.isFinite(metrics.eflMm)).toBe(true);
      expect(Number.isFinite(metrics.fNumber)).toBe(true);
      expect(Number.isFinite(metrics.rmsSpotRadiusMm)).toBe(true);
      expect(Number.isFinite(metrics.lcaMm)).toBe(true);
      expect(Number.isFinite(metrics.avgTransmission)).toBe(true);
      expect(metrics.avgTransmission).toBeGreaterThan(0);
      expect(metrics.avgTransmission).toBeLessThanOrEqual(1);

      const wave = computeWavefrontAndPSF(sys, metrics, 550);
      expect(Number.isFinite(wave.rmsWaves)).toBe(true);
      expect(Number.isFinite(wave.pvWaves)).toBe(true);
      expect(Number.isFinite(wave.strehlRatio)).toBe(true);

      const ifg = synthesizeInterferogram(wave, { size: 48, tiltFringesX: 4, phaseRad: 0.5 });
      expect(Number.isFinite(ifg.minIntensity)).toBe(true);
      expect(Number.isFinite(ifg.maxIntensity)).toBe(true);

      const tf = computeThroughFocusProfile(sys, metrics);
      expect(Number.isFinite(tf.peakFocusOffsetMm)).toBe(true);

      const mf = computeMultiFieldMatrix(sys, metrics);
      expect(mf.fields.length).toBe(3);

      const tol = runMonteCarloTolerancing(sys, { trials: 10, seed: 2026 });
      expect(Number.isFinite(tol.passYieldPct)).toBe(true);
      expect(tol.passYieldPct).toBeGreaterThanOrEqual(0);
      expect(tol.passYieldPct).toBeLessThanOrEqual(100);

      const flare = synthesizeLensFlare(sys);
      expect(Number.isFinite(flare.veilingGlareIndex)).toBe(true);
    }
  });
});





