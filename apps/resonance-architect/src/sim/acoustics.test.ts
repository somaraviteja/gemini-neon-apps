import { describe, expect, it } from 'vitest';
import {
  classifyStiRating,
  computeBinauralHRTFCues,
  computeCombFilterTransferFunction,
  computeCumulativeSpectralDecay,
  computeDomeCaustic,
  computeEigenmodes,
  computeEyringRT60,
  computeFloorAcousticHeatmap,
  computeQuartetChannelPans,
  computeSabineRT60,
  computeSpeechIntelligibility,
  computeStereoCorrelation,
  computeWoodworthITD,
  evaluateEigenmodePressure,
  simulateRoomAcoustics,
  synthesizeStereoRIR,
  traceImageSourceReflections,
} from './acoustics';
import { PerformanceTelemetryTracker } from '../viz/telemetry';
import {
  RoomConfig,
  buildRoomGeometry,
  distance,
  dot,
  getFanHalfWidths,
  normalize,
  sub,
} from './geometry';
import { MATERIALS, MaterialId, NoiseCriterionId, SPEED_OF_SOUND } from './materials';
import { ARCHITECTURAL_PRESETS, buildEnsembleSources, cloneRoomConfig } from './presets';
import { RoomSnapshotComparator, captureRoomSnapshot, computeSnapshotDelta } from './snapshots';
import { Fdtd2DSolver } from './fdtd';
import {
  ROOM_HASH_PREFIX,
  decodeRoomConfigFromHash,
  encodeRoomConfigToHash,
  generateAcousticSpecReportHtml,
} from './blueprintExport';
import {
  generateExponentialSineSweep,
  generateProceduralSpeechPhrase,
} from '../audio/soundEngine';
import { encodeStereoWav24 } from '../audio/wavExport';
import { runAcousticAutoOptimizer } from './optimizer';
import {
  ACOUSTIC_CHALLENGES,
  ACOUSTIC_TOUR_CHAPTERS,
  buildTourChapterConfig,
  evaluateAcousticChallenge,
} from './acousticTour';

function makeShoeboxRoom(material: MaterialId, w = 10, h = 5, l = 8): RoomConfig {
  return {
    width: w,
    height: h,
    length: l,
    ceilingStyle: 'flat',
    ceilingRise: 0,
    materials: {
      floor: material,
      ceiling: material,
      front: material,
      back: material,
      left: material,
      right: material,
    },
    baffle: {
      enabled: false,
      xNorm: 0,
      zNorm: 0,
      widthFrac: 0.3,
      heightFrac: 0.6,
      angleDeg: 0,
      material: 'foam',
    },
    source: { x: 0, y: 1.8, z: -2.0 },
    listener: { x: 0, y: 1.6, z: 2.0 },
    listenerYawDeg: 0,
  };
}

describe('Architectural Acoustics Kernel — Sabine & Eyring RT60', () => {
  it('matches exact textbook Sabine and Eyring formulas for a shoebox room', () => {
    const room = makeShoeboxRoom('oak', 10, 5, 8);
    const sim = simulateRoomAcoustics(room, {
      maxImageOrder: 1,
      stochasticRays: 12,
      includeAirAbsorption: false,
    });

    const expectedVolume = 10 * 5 * 8; // 400 m^3
    const expectedArea = 2 * (10 * 5 + 10 * 8 + 5 * 8); // 340 m^2
    expect(sim.metrics.volume).toBeCloseTo(expectedVolume, 5);
    expect(sim.metrics.totalSurfaceArea).toBeCloseTo(expectedArea, 5);
    expect(sim.metrics.meanFreePath).toBeCloseTo((4 * expectedVolume) / expectedArea, 5);

    for (let b = 0; b < 6; b++) {
      const alpha = MATERIALS.oak.absorption[b];
      const A = expectedArea * alpha;
      const expectedSabine = (0.161 * expectedVolume) / A;
      const expectedEyring = (0.161 * expectedVolume) / (-expectedArea * Math.log(1 - alpha));

      expect(sim.metrics.sabineRT60[b]).toBeCloseTo(expectedSabine, 4);
      expect(sim.metrics.eyringRT60[b]).toBeCloseTo(expectedEyring, 4);
      // Eyring RT60 is always <= Sabine RT60 since -ln(1-α) >= α
      expect(sim.metrics.eyringRT60[b]).toBeLessThanOrEqual(sim.metrics.sabineRT60[b] + 1e-9);
    }
  });

  it('exhibits strictly monotonic RT60 decrease as surface absorption increases', () => {
    const orderedMaterials: MaterialId[] = ['marble', 'concrete', 'oak', 'velvet', 'foam'];
    const midBandEyring: number[] = [];
    const midBandSabine: number[] = [];

    for (const mat of orderedMaterials) {
      const sim = simulateRoomAcoustics(makeShoeboxRoom(mat, 10, 6, 12), {
        maxImageOrder: 1,
        stochasticRays: 12,
      });
      midBandEyring.push(sim.metrics.eyringMid);
      midBandSabine.push(sim.metrics.sabineMid);
    }

    for (let i = 1; i < orderedMaterials.length; i++) {
      expect(midBandEyring[i]).toBeLessThan(midBandEyring[i - 1]);
      expect(midBandSabine[i]).toBeLessThan(midBandSabine[i - 1]);
    }
  });

  it('pure Sabine and Eyring helpers handle edge absorption values safely', () => {
    expect(computeSabineRT60(200, 40)).toBeCloseTo((0.161 * 200) / 40, 6);
    expect(computeEyringRT60(200, 200, 0.2)).toBeCloseTo(
      (0.161 * 200) / (-200 * Math.log(0.8)),
      6
    );
    expect(Number.isFinite(computeEyringRT60(100, 120, 1.0))).toBe(true);
  });
});

describe('3D Room Standing-Wave Eigenmode Solver', () => {
  it('computes exact analytical axial, tangential, and oblique eigenmode frequencies', () => {
    const W = 10;
    const H = 5;
    const L = 8;
    const room = makeShoeboxRoom('concrete', W, H, L);
    const modes = computeEigenmodes(room, H, 3, 40);

    const findMode = (nx: number, ny: number, nz: number) =>
      modes.find((m) => m.nx === nx && m.ny === ny && m.nz === nz);

    const m100 = findMode(1, 0, 0);
    const m001 = findMode(0, 0, 1);
    const m010 = findMode(0, 1, 0);
    const m101 = findMode(1, 0, 1);
    const m111 = findMode(1, 1, 1);

    expect(m100).toBeDefined();
    expect(m100!.type).toBe('axial');
    expect(m100!.frequency).toBeCloseTo(SPEED_OF_SOUND / (2 * W), 4);

    expect(m001).toBeDefined();
    expect(m001!.type).toBe('axial');
    expect(m001!.frequency).toBeCloseTo(SPEED_OF_SOUND / (2 * L), 4);

    expect(m010).toBeDefined();
    expect(m010!.type).toBe('axial');
    expect(m010!.frequency).toBeCloseTo(SPEED_OF_SOUND / (2 * H), 4);

    expect(m101).toBeDefined();
    expect(m101!.type).toBe('tangential');
    expect(m101!.frequency).toBeCloseTo(
      (SPEED_OF_SOUND / 2) * Math.hypot(1 / W, 1 / L),
      4
    );

    expect(m111).toBeDefined();
    expect(m111!.type).toBe('oblique');
    expect(m111!.frequency).toBeCloseTo(
      (SPEED_OF_SOUND / 2) * Math.sqrt((1 / W) ** 2 + (1 / H) ** 2 + (1 / L) ** 2),
      4
    );

    // Modes should be strictly sorted ascending by frequency
    for (let i = 1; i < modes.length; i++) {
      expect(modes[i].frequency).toBeGreaterThanOrEqual(modes[i - 1].frequency);
    }
  });

  it('evaluates pressure antinodes at walls and nodal zeros at center for (1,0,0)', () => {
    const mode = { nx: 1, ny: 0, nz: 0 };
    // At left wall x = -W/2: cos(0) = +1
    expect(evaluateEigenmodePressure(mode, 10, 5, 8, -5, 2.5, 0)).toBeCloseTo(1, 5);
    // At room center x = 0: cos(pi/2) = 0
    expect(evaluateEigenmodePressure(mode, 10, 5, 8, 0, 2.5, 0)).toBeCloseTo(0, 5);
    // At right wall x = +W/2: cos(pi) = -1
    expect(evaluateEigenmodePressure(mode, 10, 5, 8, 5, 2.5, 0)).toBeCloseTo(-1, 5);
  });
});

describe('3D Image-Source Ray Reflection Law, Energy Attenuation & Baffle Occlusion', () => {
  it('obeys the law of specular reflection (incident angle == reflected angle) on 1st-order reflections', () => {
    const room = makeShoeboxRoom('marble', 10, 6, 12);
    room.source = { x: -1.5, y: 1.8, z: -3.0 };
    room.listener = { x: 2.0, y: 1.5, z: 3.0 };
    const geom = buildRoomGeometry(room);
    const { reflections, directOccluded } = traceImageSourceReflections(room, geom, 2);

    expect(directOccluded).toBe(false);
    const firstOrder = reflections.filter((r) => r.order === 1);
    expect(firstOrder.length).toBe(6); // All 6 shoebox walls produce a valid 1st-order reflection

    for (const refl of firstOrder) {
      const [src, bounce, lst] = refl.points;
      const plane = geom.planes.find((p) => p.surfaceId === refl.surfaces[0])!;
      expect(plane).toBeDefined();

      // Incoming ray toward bounce point, outgoing ray from bounce point
      const inVec = normalize(sub(src, bounce));
      const outVec = normalize(sub(lst, bounce));
      const cosIn = dot(inVec, plane.normal);
      const cosOut = dot(outVec, plane.normal);

      // Equal angles with respect to plane normal
      expect(cosIn).toBeGreaterThan(0);
      expect(cosIn).toBeCloseTo(cosOut, 4);

      // Total distance matches sum of segments and arrival time matches d / c
      const segSum = distance(src, bounce) + distance(bounce, lst);
      expect(refl.totalDistance).toBeCloseTo(segSum, 4);
      expect(refl.arrivalTimeMs).toBeCloseTo((segSum / SPEED_OF_SOUND) * 1000, 4);
    }
  });

  it('attenuates reflection energy with both distance and higher wall absorption', () => {
    const marbleRoom = makeShoeboxRoom('marble', 10, 6, 12);
    const foamRoom = makeShoeboxRoom('foam', 10, 6, 12);
    const simMarble = simulateRoomAcoustics(marbleRoom, { maxImageOrder: 2, stochasticRays: 16 });
    const simFoam = simulateRoomAcoustics(foamRoom, { maxImageOrder: 2, stochasticRays: 16 });

    const directMarble = simMarble.reflections.find((r) => r.order === 0)!;
    const firstMarble = simMarble.reflections.find((r) => r.order === 1)!;
    const firstFoam = simFoam.reflections.find((r) => r.order === 1)!;

    // 1st-order reflection is strictly weaker than direct sound
    expect(firstMarble.broadbandGain).toBeLessThan(directMarble.broadbandGain);
    // Foam wall reflection is strictly weaker than marble wall reflection
    expect(firstFoam.broadbandGain).toBeLessThan(firstMarble.broadbandGain * 0.6);
  });

  it('detects direct-path occlusion when an interior acoustic baffle blocks source-to-listener', () => {
    const room = makeShoeboxRoom('oak', 10, 5, 12);
    room.source = { x: 0, y: 1.5, z: -3.5 };
    room.listener = { x: 0, y: 1.5, z: 3.5 };
    room.baffle = {
      enabled: true,
      xNorm: 0,
      zNorm: 0,
      widthFrac: 0.5,
      heightFrac: 0.8,
      angleDeg: 0,
      material: 'foam',
    };

    const geom = buildRoomGeometry(room);
    const { reflections, directOccluded } = traceImageSourceReflections(room, geom, 1);
    expect(directOccluded).toBe(true);

    // Compare direct broadband gain with baffle disabled
    room.baffle.enabled = false;
    const openGeom = buildRoomGeometry(room);
    const openRes = traceImageSourceReflections(room, openGeom, 1);
    expect(openRes.directOccluded).toBe(false);
    expect(reflections[0].broadbandGain).toBeLessThan(openRes.reflections[0].broadbandGain);
  });
});

describe('Real-Time Stereo Room Impulse Response (RIR) Synthesizer', () => {
  it('generates valid, finite, peak-normalized stereo buffers with realistic room contrast', () => {
    const cathedral = ARCHITECTURAL_PRESETS.find((p) => p.id === 'gothic-cathedral')!;
    const studio = ARCHITECTURAL_PRESETS.find((p) => p.id === 'mastering-studio')!;

    const simCathedral = simulateRoomAcoustics(cloneRoomConfig(cathedral.config));
    const simStudio = simulateRoomAcoustics(cloneRoomConfig(studio.config));

    const rirCathedral = synthesizeStereoRIR(simCathedral, 44100);
    const rirStudio = synthesizeStereoRIR(simStudio, 44100);

    for (const rir of [rirCathedral, rirStudio]) {
      expect(rir.left.length).toBeGreaterThan(1000);
      expect(rir.left.length).toBe(rir.right.length);
      expect(rir.peakAmplitude).toBeGreaterThan(0.05);
      expect(rir.peakAmplitude).toBeLessThanOrEqual(0.95);

      let hasNaN = false;
      let diffEnergy = 0;
      for (let i = 0; i < rir.left.length; i++) {
        if (!Number.isFinite(rir.left[i]) || !Number.isFinite(rir.right[i])) {
          hasNaN = true;
          break;
        }
        diffEnergy += (rir.left[i] - rir.right[i]) ** 2;
      }
      expect(hasNaN).toBe(false);
      // Stereo decorrelation: left and right channels must not be identical mono clones
      expect(diffEnergy).toBeGreaterThan(1e-4);
    }

    // Cathedral must have dramatically longer RIR duration and higher RT60 than Mastering Studio
    expect(rirCathedral.durationSec).toBeGreaterThan(rirStudio.durationSec * 2.5);
    expect(simCathedral.metrics.eyringMid).toBeGreaterThan(simStudio.metrics.eyringMid * 5);
  });

  it('produces valid monotonically decaying Schroeder EDC across all 5 architectural presets', () => {
    for (const preset of ARCHITECTURAL_PRESETS) {
      const sim = simulateRoomAcoustics(cloneRoomConfig(preset.config));
      expect(sim.metrics.volume).toBeGreaterThan(50);
      expect(sim.metrics.eyringMid).toBeGreaterThan(0.1);
      expect(sim.eigenmodes.length).toBeGreaterThan(10);
      expect(sim.edc.length).toBeGreaterThan(50);
      expect(sim.edc[0].broadbandDb).toBeCloseTo(0, 3);

      // Schroeder EDC is backward-integrated so it must be monotonically non-increasing
      for (let i = 1; i < sim.edc.length; i++) {
        expect(sim.edc[i].broadbandDb).toBeLessThanOrEqual(sim.edc[i - 1].broadbandDb + 1e-6);
      }
    }
  });
});

describe('Wave 2 — Multi-Source Ensemble Superposition (M07)', () => {
  it('traces 4 independent spatial sources with distinct colors and sums their stereo RIR cleanly', () => {
    const base = makeShoeboxRoom('oak', 14, 7, 18);
    const soloSim = simulateRoomAcoustics(base, { maxImageOrder: 2, stochasticRays: 24 });
    expect(soloSim.metrics.activeSourceCount).toBe(1);

    const quartet = cloneRoomConfig(base);
    quartet.sources = buildEnsembleSources(quartet, 4);
    const quartetSim = simulateRoomAcoustics(quartet, { maxImageOrder: 2, stochasticRays: 36 });

    expect(quartetSim.metrics.activeSourceCount).toBe(4);
    expect(quartetSim.activeSources.length).toBe(4);

    // Every enabled source produces its own order-0 direct path & distinct reflections
    const directPaths = quartetSim.reflections.filter((r) => r.order === 0);
    expect(directPaths.length).toBe(4);
    const uniqueIds = new Set(directPaths.map((r) => r.sourceId));
    const uniqueColors = new Set(directPaths.map((r) => r.sourceColor));
    expect(uniqueIds.size).toBe(4);
    expect(uniqueColors.size).toBe(4);

    // Total traced reflections scale up substantially with 4 sources
    expect(quartetSim.reflections.length).toBeGreaterThan(soloSim.reflections.length * 2.5);

    // Stereo RIR synthesis remains finite and peak-normalized under 4-source superposition
    const rir = synthesizeStereoRIR(quartetSim, 44100);
    expect(rir.peakAmplitude).toBeCloseTo(0.85, 2);
    expect(rir.left.every((v) => Number.isFinite(v))).toBe(true);
    expect(rir.right.every((v) => Number.isFinite(v))).toBe(true);
  });
});

describe('Wave 2 — 24-bit PCM Stereo WAV RIR Encoder (M10)', () => {
  it('writes exact RIFF/WAVE header fields and lossless 24-bit signed little-endian PCM samples', () => {
    const sampleRate = 48000;
    const left = new Float32Array([0.0, 0.5, -0.5, 1.0, -1.0]);
    const right = new Float32Array([0.25, -0.25, 0.75, -0.75, 0.0]);
    const wav = encodeStereoWav24({
      sampleRate,
      durationSec: left.length / sampleRate,
      left,
      right,
      peakAmplitude: 1.0,
    });

    const expectedDataBytes = left.length * 2 * 3; // 30 bytes
    expect(wav.byteLength).toBe(44 + expectedDataBytes);

    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const ascii = (start: number, len: number) =>
      String.fromCharCode(...wav.slice(start, start + len));

    expect(ascii(0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + expectedDataBytes);
    expect(ascii(8, 4)).toBe('WAVE');
    expect(ascii(12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16); // PCM subchunk size
    expect(view.getUint16(20, true)).toBe(1); // PCM format
    expect(view.getUint16(22, true)).toBe(2); // Stereo
    expect(view.getUint32(24, true)).toBe(sampleRate);
    expect(view.getUint32(28, true)).toBe(sampleRate * 6); // ByteRate
    expect(view.getUint16(32, true)).toBe(6); // BlockAlign
    expect(view.getUint16(34, true)).toBe(24); // BitsPerSample
    expect(ascii(36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(expectedDataBytes);

    // Decode 24-bit signed LE samples and verify accuracy
    const decodeInt24 = (offset: number): number => {
      const b0 = wav[offset];
      const b1 = wav[offset + 1];
      const b2 = wav[offset + 2];
      let val = b0 | (b1 << 8) | (b2 << 16);
      if (val & 0x800000) val |= ~0xffffff; // sign-extend 24-bit
      return val / 8388607;
    };

    for (let i = 0; i < left.length; i++) {
      expect(decodeInt24(44 + i * 6)).toBeCloseTo(left[i], 5);
      expect(decodeInt24(44 + i * 6 + 3)).toBeCloseTo(right[i], 5);
    }
  });
});

describe('Wave 2 — Phase-Coherent Comb-Filter Transfer Function H(f) (M11)', () => {
  it('matches exact analytical two-ray comb-filter constructive peaks and destructive notches', () => {
    // Direct path at t=0 (gain 1.0) + reflection delayed by Δτ = 2.5 ms (gain 0.9)
    // Expect notches at f = (2k+1)/(2 * 0.0025) = 200 Hz, 600 Hz, 1000 Hz
    // Expect peaks at f = k / 0.0025 = 400 Hz, 800 Hz, 1200 Hz
    const makeSyntheticPath = (order: number, arrivalTimeMs: number, gain: number) => ({
      order,
      sourceId: 'src-0',
      sourceIndex: 0,
      sourceColor: '#ffb84d',
      points: [
        { x: 0, y: 1, z: 0 },
        { x: 0, y: 1, z: 1 },
      ],
      surfaces: [],
      totalDistance: (arrivalTimeMs / 1000) * SPEED_OF_SOUND,
      arrivalTimeMs,
      bandGains: [gain, gain, gain, gain, gain, gain] as [
        number,
        number,
        number,
        number,
        number,
        number,
      ],
      broadbandGain: gain,
      azimuthRad: 0,
      elevationRad: 0,
    });

    const tf = computeCombFilterTransferFunction(
      [makeSyntheticPath(0, 10.0, 1.0), makeSyntheticPath(1, 12.5, 0.9)],
      { minFreqHz: 100, maxFreqHz: 1200, numPoints: 400 }
    );

    const nearest = (targetHz: number) =>
      tf.points.reduce((best, p) =>
        Math.abs(p.freqHz - targetHz) < Math.abs(best.freqHz - targetHz) ? p : best
      );

    // At 200 Hz (first notch): |1 - 0.9| = 0.1 -> -20 dB
    expect(nearest(200).magnitudeDb).toBeLessThan(-17.5);
    // At 400 Hz (first constructive peak): |1 + 0.9| = 1.9 -> +5.58 dB
    expect(nearest(400).magnitudeDb).toBeCloseTo(20 * Math.log10(1.9), 0);
    // At 600 Hz (second notch): deeply attenuated
    expect(nearest(600).magnitudeDb).toBeLessThan(-16.0);
    expect(tf.rippleDb).toBeGreaterThan(22);
  });

  it('dramatically reduces high-band (1000–2000 Hz) comb-filter ripple with acoustic foam vs marble and shifts H(f) when moving source', () => {
    const marbleRoom = makeShoeboxRoom('marble', 8, 4, 10);
    const foamRoom = makeShoeboxRoom('foam', 8, 4, 10);
    const marbleSim = simulateRoomAcoustics(marbleRoom, {
      maxImageOrder: 2,
      stochasticRays: 16,
    });
    const foamSim = simulateRoomAcoustics(foamRoom, {
      maxImageOrder: 2,
      stochasticRays: 16,
    });

    const highBandRmsDev = (pts: typeof marbleSim.transferFunction.points) => {
      const high = pts.filter((p) => p.freqHz >= 1000);
      const meanSq = high.reduce((acc, p) => acc + p.magnitudeDb * p.magnitudeDb, 0) / high.length;
      return Math.sqrt(meanSq);
    };

    expect(marbleSim.transferFunction.points.length).toBeGreaterThan(100);
    expect(highBandRmsDev(marbleSim.transferFunction.points)).toBeGreaterThan(
      highBandRmsDev(foamSim.transferFunction.points) * 2.5
    );

    // Moving the source changes reflection delays and shifts the transfer function curve
    const movedRoom = makeShoeboxRoom('marble', 8, 4, 10);
    movedRoom.source = { x: 1.8, y: 2.2, z: -3.2 };
    const movedSim = simulateRoomAcoustics(movedRoom, {
      maxImageOrder: 2,
      stochasticRays: 16,
    });
    let totalDiffDb = 0;
    for (let i = 0; i < marbleSim.transferFunction.points.length; i++) {
      totalDiffDb += Math.abs(
        marbleSim.transferFunction.points[i].magnitudeDb -
          movedSim.transferFunction.points[i].magnitudeDb
      );
    }
    expect(totalDiffDb / marbleSim.transferFunction.points.length).toBeGreaterThan(1.5);
  });
});

describe('Wave 2B — Binaural Elevation & Pinna-Cue HRTF Spatializer (M08)', () => {
  it('satisfies exact Woodworth spherical-head ITD formula and odd antisymmetry across listener yaw angles', () => {
    const a = 0.0875;
    // Straight ahead & directly overhead yield zero ITD
    expect(computeWoodworthITD(0, 0, a)).toBeCloseTo(0, 8);
    expect(computeWoodworthITD(Math.PI, 0, a)).toBeCloseTo(0, 8);
    expect(computeWoodworthITD(Math.PI / 2, Math.PI / 2, a)).toBeCloseTo(0, 8);

    // Pure right ear (+90°) matches (a / c) * (pi/2 + 1) ≈ +0.656 ms
    const maxItd = (a / SPEED_OF_SOUND) * (Math.PI / 2 + 1);
    expect(computeWoodworthITD(Math.PI / 2, 0, a)).toBeCloseTo(maxItd, 7);
    expect(computeWoodworthITD(-Math.PI / 2, 0, a)).toBeCloseTo(-maxItd, 7);

    // Symmetry across listener yaw rotation (0°..360°) for a centered front stage source
    const room = makeShoeboxRoom('oak', 10, 5, 12);
    room.source = { x: 0, y: 1.7, z: -3.5 };
    room.listener = { x: 0, y: 1.7, z: 2.5 };

    for (const yawDeg of [30, 60, 90, 135]) {
      room.listenerYawDeg = yawDeg;
      const simPos = simulateRoomAcoustics(room, { maxImageOrder: 1, stochasticRays: 8 });
      room.listenerYawDeg = (360 - yawDeg) % 360;
      const simNeg = simulateRoomAcoustics(room, { maxImageOrder: 1, stochasticRays: 8 });

      const cPos = simPos.metrics.directBinauralCues;
      const cNeg = simNeg.metrics.directBinauralCues;

      // Exact Woodworth ITD antisymmetry across symmetric listener yaw angles
      expect(cPos.itdSec).toBeCloseTo(-cNeg.itdSec, 7);
      // Exact swapped L/R head-shadow high-frequency shelving factors
      expect(cPos.leftHeadShadowAlpha).toBeCloseTo(cNeg.rightHeadShadowAlpha, 6);
      expect(cPos.rightHeadShadowAlpha).toBeCloseTo(cNeg.leftHeadShadowAlpha, 6);
    }
  });

  it('produces frequency-dependent contralateral head shadow and monotonic 6–10 kHz elevation pinna notch cues', () => {
    const lowEl = computeBinauralHRTFCues(0, -Math.PI / 6);
    const horizon = computeBinauralHRTFCues(0, 0);
    const highEl = computeBinauralHRTFCues(0, Math.PI / 3);

    expect(lowEl.pinnaNotchHz).toBeGreaterThanOrEqual(5800);
    expect(highEl.pinnaNotchHz).toBeLessThanOrEqual(10200);
    expect(lowEl.pinnaNotchHz).toBeLessThan(horizon.pinnaNotchHz);
    expect(horizon.pinnaNotchHz).toBeLessThan(highEl.pinnaNotchHz);
    expect(horizon.pinnaNotchDepthDb).toBeLessThan(-6);

    // Right-ear source (+90°): right ear ipsilateral > left ear contralateral shadowed
    const rightCues = computeBinauralHRTFCues(Math.PI / 2, 0);
    expect(rightCues.itdSec).toBeGreaterThan(0.0005);
    expect(rightCues.rightHeadShadowAlpha).toBeGreaterThan(rightCues.leftHeadShadowAlpha * 4);

    // Synthesize stereo RIR for a heavily damped room with source directly to listener's right (yaw=270°)
    const room = makeShoeboxRoom('foam', 10, 5, 10);
    room.source = { x: 0, y: 1.7, z: -3.0 };
    room.listener = { x: 0, y: 1.7, z: 1.0 };
    room.listenerYawDeg = 270; // facing -X -> source at -Z is directly to listener's RIGHT (+90°)
    const sim = simulateRoomAcoustics(room, { maxImageOrder: 1, stochasticRays: 8 });
    const rir = synthesizeStereoRIR(sim, 44100);

    // Measure high-frequency derivative energy (first-difference proxy) in early direct window (0..4 ms)
    const winEnd = Math.floor(0.004 * 44100);
    let hfLeft = 0;
    let hfRight = 0;
    for (let i = 1; i < winEnd; i++) {
      const dl = rir.left[i] - rir.left[i - 1];
      const dr = rir.right[i] - rir.right[i - 1];
      hfLeft += dl * dl;
      hfRight += dr * dr;
    }
    // Contralateral left ear must be strongly head-shadow low-pass filtered compared to ipsilateral right ear
    expect(hfRight).toBeGreaterThan(hfLeft * 2.5);
  });
});

describe('Wave 2B — Parabolic Whispering-Gallery Dome & Acoustic Focusing (M12)', () => {
  it('converges specular dome reflection rays onto a focal caustic with realistic focusing gain in the RIR', () => {
    const domePreset = ARCHITECTURAL_PRESETS.find((p) => p.id === 'whispering-dome')!;
    expect(domePreset).toBeDefined();

    const domeConfig = cloneRoomConfig(domePreset.config);
    const geom = buildRoomGeometry(domeConfig);
    const expectedVol =
      domeConfig.width * domeConfig.length * domeConfig.height +
      (Math.PI / 8) * domeConfig.width * domeConfig.length * domeConfig.ceilingRise;
    expect(geom.volume).toBeCloseTo(expectedVol, 3);

    const caustic = computeDomeCaustic(domeConfig);
    expect(caustic.active).toBe(true);
    expect(caustic.rays.length).toBe(18);
    // Tight parabolic ray convergence at the conjugate focal point
    expect(caustic.causticSpreadM).toBeLessThan(1.5);
    expect(caustic.focusingGainDb).toBeGreaterThan(3.0);
    expect(caustic.focusingGainLinear).toBeGreaterThan(1.4);

    // Compare listener sitting AT the caustic focal point vs moved far away from focus
    const focusedSim = simulateRoomAcoustics(domeConfig, { maxImageOrder: 2, stochasticRays: 16 });
    const offFocusConfig = cloneRoomConfig(domeConfig);
    offFocusConfig.listener = { x: -5.5, y: 1.74, z: 5.5 };
    const offFocusSim = simulateRoomAcoustics(offFocusConfig, {
      maxImageOrder: 2,
      stochasticRays: 16,
    });

    expect(focusedSim.domeCaustic.focusingGainDb).toBeGreaterThan(
      offFocusSim.domeCaustic.focusingGainDb + 2.0
    );

    // Focused dome simulation produces focused 1st-order ceiling reflection path(s) stronger than flat ceiling
    const flatConfig = cloneRoomConfig(domeConfig);
    flatConfig.ceilingStyle = 'flat';
    flatConfig.ceilingRise = 0;
    const flatSim = simulateRoomAcoustics(flatConfig, { maxImageOrder: 2, stochasticRays: 16 });
    expect(flatSim.domeCaustic.active).toBe(false);
    expect(flatSim.domeCaustic.focusingGainDb).toBe(0);

    const domeCeilMax = Math.max(
      ...focusedSim.reflections
        .filter((r) => r.order === 1 && r.surfaces[0] === 'ceiling')
        .map((r) => r.broadbandGain)
    );
    const flatCeilMax = Math.max(
      ...flatSim.reflections
        .filter((r) => r.order === 1 && r.surfaces[0] === 'ceiling')
        .map((r) => r.broadbandGain)
    );
    expect(domeCeilMax).toBeGreaterThan(flatCeilMax * 1.25);
  });
});

describe('Wave 2B — Modular Acoustic Treatments: Bass Traps, Ceiling Cloud & QRD N=7 (M13)', () => {
  it('reduces low-frequency RT60 preferentially with 4x Corner Bass Traps', () => {
    const bare = makeShoeboxRoom('concrete', 8, 4, 10);
    const trapped = cloneRoomConfig(bare);
    trapped.treatments = { cornerBassTraps: true, ceilingCloud: false, qrdDiffuser: false };

    const bareSim = simulateRoomAcoustics(bare, { maxImageOrder: 2, stochasticRays: 16 });
    const trapSim = simulateRoomAcoustics(trapped, { maxImageOrder: 2, stochasticRays: 16 });

    // Strict reduction at 125 Hz and 250 Hz
    expect(trapSim.metrics.eyringRT60[0]).toBeLessThan(bareSim.metrics.eyringRT60[0] * 0.65);
    expect(trapSim.metrics.eyringRT60[1]).toBeLessThan(bareSim.metrics.eyringRT60[1] * 0.72);

    // Low-frequency percentage reduction exceeds high-frequency (4 kHz) percentage reduction
    const drop125 = 1 - trapSim.metrics.eyringRT60[0] / bareSim.metrics.eyringRT60[0];
    const drop4k = 1 - trapSim.metrics.eyringRT60[5] / bareSim.metrics.eyringRT60[5];
    expect(drop125).toBeGreaterThan(drop4k);
  });

  it('reduces broadband RT60 and ceiling bounce gain with Suspended Acoustic Ceiling Cloud', () => {
    const bare = makeShoeboxRoom('concrete', 9, 4.2, 11);
    const clouded = cloneRoomConfig(bare);
    clouded.treatments = { cornerBassTraps: false, ceilingCloud: true, qrdDiffuser: false };

    const bareSim = simulateRoomAcoustics(bare, { maxImageOrder: 2, stochasticRays: 16 });
    const cloudSim = simulateRoomAcoustics(clouded, { maxImageOrder: 2, stochasticRays: 16 });

    expect(cloudSim.metrics.eyringMid).toBeLessThan(bareSim.metrics.eyringMid * 0.7);
    const bareCeil = bareSim.reflections.find((r) => r.order === 1 && r.surfaces[0] === 'ceiling')!;
    const cloudCeil = cloudSim.reflections.find((r) => r.order === 1 && r.surfaces[0] === 'ceiling')!;
    expect(cloudCeil.broadbandGain).toBeLessThan(bareCeil.broadbandGain * 0.6);
  });

  it('boosts mid/high scattering and tames rear-wall specular bounce with QRD N=7 Diffuser', () => {
    const bare = makeShoeboxRoom('marble', 9, 4.5, 11);
    const diffused = cloneRoomConfig(bare);
    diffused.treatments = { cornerBassTraps: false, ceilingCloud: false, qrdDiffuser: true };

    const bareSim = simulateRoomAcoustics(bare, { maxImageOrder: 2, stochasticRays: 16 });
    const qrdSim = simulateRoomAcoustics(diffused, { maxImageOrder: 2, stochasticRays: 16 });

    // Mid/high scattering increases strictly across 500 Hz – 4 kHz
    expect(qrdSim.metrics.midHighScattering).toBeGreaterThan(bareSim.metrics.midHighScattering);
    for (let b = 2; b <= 5; b++) {
      expect(qrdSim.metrics.meanScattering[b]).toBeGreaterThan(bareSim.metrics.meanScattering[b]);
    }

    // Coherent specular rear-wall bounce energy is dispersed by the QRD diffuser
    const bareBack = bareSim.reflections.find((r) => r.order === 1 && r.surfaces[0] === 'back')!;
    const qrdBack = qrdSim.reflections.find((r) => r.order === 1 && r.surfaces[0] === 'back')!;
    expect(qrdBack.broadbandGain).toBeLessThan(bareBack.broadbandGain * 0.8);
  });
});

describe('Wave 2B — Audience Floor-Plane Acoustic Heatmap (M16)', () => {
  it('computes finite, accurately bounded C80, Strength G, and Modal Bass maps with monotonicity near the source', () => {
    const room = makeShoeboxRoom('oak', 12, 6, 18);
    room.source = { x: 0, y: 1.8, z: -6.5 };
    room.listener = { x: 0, y: 1.6, z: 3.0 };
    const sim = simulateRoomAcoustics(room, { maxImageOrder: 2, stochasticRays: 20 });

    const nx = 16;
    const nz = 20;

    for (const metric of ['c80', 'strengthG', 'modalBass'] as const) {
      const grid = computeFloorAcousticHeatmap(room, sim, metric, nx, nz);
      expect(grid.values.length).toBe(nx * nz);
      expect(grid.minVal).toBeLessThanOrEqual(grid.maxVal);

      let actualMin = Infinity;
      let actualMax = -Infinity;
      for (let i = 0; i < grid.values.length; i++) {
        expect(Number.isFinite(grid.values[i])).toBe(true);
        if (grid.values[i] < actualMin) actualMin = grid.values[i];
        if (grid.values[i] > actualMax) actualMax = grid.values[i];
      }
      expect(grid.minVal).toBeCloseTo(actualMin, 5);
      expect(grid.maxVal).toBeCloseTo(actualMax, 5);
      expect(grid.maxVal - grid.minVal).toBeGreaterThan(1.0);
    }

    // Spatial monotonicity: along room centerline (ix = nx/2), Clarity C80 and Strength G
    // are strictly higher near the front stage source (small iz) than far back in the hall (large iz)
    const c80Grid = computeFloorAcousticHeatmap(room, sim, 'c80', nx, nz);
    const gGrid = computeFloorAcousticHeatmap(room, sim, 'strengthG', nx, nz);

    const midIx = Math.floor(nx / 2);
    const nearIz = 2; // closest row to z = -6.5 m
    const midIz = 10;
    const farIz = nz - 2; // rear wall row

    expect(c80Grid.values[nearIz * nx + midIx]).toBeGreaterThan(c80Grid.values[midIz * nx + midIx]);
    expect(c80Grid.values[midIz * nx + midIx]).toBeGreaterThan(c80Grid.values[farIz * nx + midIx]);

    expect(gGrid.values[nearIz * nx + midIx]).toBeGreaterThan(gGrid.values[midIz * nx + midIx]);
    expect(gGrid.values[midIz * nx + midIx]).toBeGreaterThan(gGrid.values[farIz * nx + midIx]);
  });
});

describe('Wave 3 — Dynamic Effective Scattering Boost (QRD N=7 Visual QA)', () => {
  it('visibly boosts effective mid/high scattering percentage even in a large Gothic Cathedral', () => {
    const cathedral = ARCHITECTURAL_PRESETS.find((p) => p.id === 'gothic-cathedral')!;
    const baseCfg = cloneRoomConfig(cathedral.config);
    baseCfg.treatments = { cornerBassTraps: false, ceilingCloud: false, qrdDiffuser: false };

    const qrdCfg = cloneRoomConfig(baseCfg);
    qrdCfg.treatments = { cornerBassTraps: false, ceilingCloud: false, qrdDiffuser: true };

    const baseSim = simulateRoomAcoustics(baseCfg, { maxImageOrder: 1, stochasticRays: 12 });
    const qrdSim = simulateRoomAcoustics(qrdCfg, { maxImageOrder: 1, stochasticRays: 12 });

    const basePct = Math.round(baseSim.metrics.midHighScattering * 100);
    const qrdPct = Math.round(qrdSim.metrics.midHighScattering * 100);
    // Toggling QRD N=7 visibly jumps the header Scat % badge by at least +6 percentage points
    expect(qrdPct).toBeGreaterThanOrEqual(basePct + 6);
    expect(qrdSim.metrics.midHighScattering).toBeLessThanOrEqual(1.0);
  });
});

describe('Wave 3 — M09 Exponential Sine Sweep & Procedural Speech Formant Test Signals', () => {
  it('generates a clean, finite, tapered Exponential Sine Sweep (20 Hz – 12 kHz) with monotonically rising frequency', () => {
    const sr = 44100;
    const dur = 2.0;
    const sweep = generateExponentialSineSweep(sr, dur, 20, 12000);

    expect(sweep.length).toBe(Math.floor(sr * dur));

    let peak = 0;
    for (let i = 0; i < sweep.length; i++) {
      expect(Number.isFinite(sweep[i])).toBe(true);
      const a = Math.abs(sweep[i]);
      if (a > peak) peak = a;
    }
    expect(peak).toBeGreaterThan(0.65);
    expect(peak).toBeLessThanOrEqual(1.0);

    // Zero-click fade-in and fade-out tapers at endpoints
    expect(Math.abs(sweep[0])).toBeLessThan(0.01);
    expect(Math.abs(sweep[sweep.length - 1])).toBeLessThan(0.02);

    // Estimate instantaneous frequency via positive-going zero crossings across 4 consecutive 0.4s windows
    const estimateHz = (startSec: number, lenSec: number): number => {
      const i0 = Math.floor(startSec * sr);
      const i1 = Math.min(sweep.length - 1, Math.floor((startSec + lenSec) * sr));
      let crossings = 0;
      for (let i = i0 + 1; i <= i1; i++) {
        if (sweep[i - 1] <= 0 && sweep[i] > 0) crossings++;
      }
      return crossings / lenSec;
    };

    const fQ1 = estimateHz(0.05, 0.35);
    const fQ2 = estimateHz(0.55, 0.35);
    const fQ3 = estimateHz(1.05, 0.35);
    const fQ4 = estimateHz(1.55, 0.35);

    expect(fQ1).toBeGreaterThan(15);
    expect(fQ1).toBeLessThan(120);
    expect(fQ2).toBeGreaterThan(fQ1 * 2.5);
    expect(fQ3).toBeGreaterThan(fQ2 * 2.5);
    expect(fQ4).toBeGreaterThan(fQ3 * 2.5);
    expect(fQ4).toBeGreaterThan(2500);
  });

  it('generates a finite, peak-normalized Procedural Speech Formant Phrase with syllabic modulation', () => {
    const sr = 44100;
    const dur = 2.6;
    const speech = generateProceduralSpeechPhrase(sr, dur);

    expect(speech.length).toBe(Math.floor(sr * dur));
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < speech.length; i++) {
      expect(Number.isFinite(speech[i])).toBe(true);
      const v = speech[i];
      if (Math.abs(v) > peak) peak = Math.abs(v);
      sumSq += v * v;
    }
    expect(peak).toBeCloseTo(0.85, 2);
    expect(Math.sqrt(sumSq / speech.length)).toBeGreaterThan(0.08);

    // Syllabic modulation: check contrast between voiced syllable centers and inter-syllable gaps
    const rmsSlice = (t0: number, t1: number) => {
      const a = Math.floor(t0 * sr);
      const b = Math.min(speech.length, Math.floor(t1 * sr));
      let e = 0;
      for (let i = a; i < b; i++) e += speech[i] * speech[i];
      return Math.sqrt(e / Math.max(1, b - a));
    };
    const voicedRms = rmsSlice(0.14, 0.28);
    const gapRms = rmsSlice(0.37, 0.41);
    expect(voicedRms).toBeGreaterThan(gapRms * 2.0);
  });
});

describe('Wave 3 — M15 Speech Intelligibility (STI / RASTI), HVAC Noise Floor & STI Heatmap', () => {
  it('keeps STI and RASTI strictly bounded in [0, 1] and classifies all IEC 60268-16 ratings accurately', () => {
    expect(classifyStiRating(0.18)).toBe('Bad');
    expect(classifyStiRating(0.35)).toBe('Poor');
    expect(classifyStiRating(0.52)).toBe('Fair');
    expect(classifyStiRating(0.68)).toBe('Good');
    expect(classifyStiRating(0.84)).toBe('Excellent');

    for (const preset of ARCHITECTURAL_PRESETS) {
      const sim = simulateRoomAcoustics(cloneRoomConfig(preset.config), {
        maxImageOrder: 2,
        stochasticRays: 16,
      });
      expect(sim.metrics.sti).toBeGreaterThanOrEqual(0);
      expect(sim.metrics.sti).toBeLessThanOrEqual(1);
      expect(sim.metrics.rasti).toBeGreaterThanOrEqual(0);
      expect(sim.metrics.rasti).toBeLessThanOrEqual(1);
      expect(['Bad', 'Poor', 'Fair', 'Good', 'Excellent']).toContain(sim.metrics.stiRating);
    }
  });

  it('exhibits strictly monotonic STI drop with higher RT60 and with higher HVAC NC noise floor', () => {
    // 1. Direct Schroeder/Houtgast MTF monotonicity wrt RT60
    const rtValues = [0.25, 0.6, 1.2, 2.4, 4.5];
    const stiByRt = rtValues.map(
      (rt) =>
        computeSpeechIntelligibility({
          eyringRT60: [rt, rt, rt, rt, rt, rt],
          directEnergyAtListener: 0.04,
          earlySupportEnergy: 0.02,
          diffuseEnergyPerBand: [0.08, 0.08, 0.08, 0.08, 0.08, 0.08],
          noiseCriterion: 'nc25',
        }).sti
    );
    for (let i = 1; i < stiByRt.length; i++) {
      expect(stiByRt[i]).toBeLessThan(stiByRt[i - 1]);
    }

    // 2. Full room simulation monotonicity across materials (increasing RT60: foam -> velvet -> oak -> concrete -> marble)
    const mats: MaterialId[] = ['foam', 'velvet', 'oak', 'concrete', 'marble'];
    const stiByMat = mats.map((mat) => {
      const r = makeShoeboxRoom(mat, 10, 6, 14);
      r.noiseCriterion = 'nc25';
      return simulateRoomAcoustics(r, { maxImageOrder: 1, stochasticRays: 12 }).metrics.sti;
    });
    for (let i = 1; i < stiByMat.length; i++) {
      expect(stiByMat[i]).toBeLessThan(stiByMat[i - 1]);
    }

    // 3. Strictly monotonic STI drop as ambient HVAC noise rises (NC-15 -> NC-25 -> NC-35 -> NC-45)
    const ncLevels: NoiseCriterionId[] = ['nc15', 'nc25', 'nc35', 'nc45'];
    const baseRoom = makeShoeboxRoom('oak', 10, 5, 14);
    baseRoom.source = { x: 0, y: 1.7, z: -5.0 };
    baseRoom.listener = { x: 0, y: 1.6, z: 3.5 };
    const stiByNc = ncLevels.map((nc) => {
      const cfg = cloneRoomConfig(baseRoom);
      cfg.noiseCriterion = nc;
      return simulateRoomAcoustics(cfg, { maxImageOrder: 1, stochasticRays: 12 }).metrics.sti;
    });
    for (let i = 1; i < stiByNc.length; i++) {
      expect(stiByNc[i]).toBeLessThan(stiByNc[i - 1]);
    }
  });

  it('generates an accurate 2D STI Floor Acoustic Heatmap in [0, 1] with spatial & NC-noise monotonicity', () => {
    const room = makeShoeboxRoom('oak', 12, 6, 18);
    room.source = { x: 0, y: 1.7, z: -6.5 };
    room.listener = { x: 0, y: 1.6, z: 3.0 };
    room.noiseCriterion = 'nc15';

    const simQuiet = simulateRoomAcoustics(room, { maxImageOrder: 2, stochasticRays: 16 });
    const gridQuiet = computeFloorAcousticHeatmap(room, simQuiet, 'sti', 16, 20);

    expect(gridQuiet.metric).toBe('sti');
    expect(gridQuiet.unit).toBe('STI');
    expect(gridQuiet.values.length).toBe(16 * 20);
    for (let i = 0; i < gridQuiet.values.length; i++) {
      expect(gridQuiet.values[i]).toBeGreaterThanOrEqual(0);
      expect(gridQuiet.values[i]).toBeLessThanOrEqual(1);
    }

    // Spatial monotonicity: closer to stage source has strictly higher STI than rear of hall
    const midIx = 8;
    expect(gridQuiet.values[2 * 16 + midIx]).toBeGreaterThan(gridQuiet.values[10 * 16 + midIx]);
    expect(gridQuiet.values[10 * 16 + midIx]).toBeGreaterThan(gridQuiet.values[18 * 16 + midIx]);

    // Switching HVAC floor to noisy NC-45 lowers floor-wide average STI strictly
    const noisyRoom = cloneRoomConfig(room);
    noisyRoom.noiseCriterion = 'nc45';
    const simNoisy = simulateRoomAcoustics(noisyRoom, { maxImageOrder: 2, stochasticRays: 16 });
    const gridNoisy = computeFloorAcousticHeatmap(noisyRoom, simNoisy, 'sti', 16, 20);

    const meanOf = (arr: Float32Array) => arr.reduce((a, b) => a + b, 0) / arr.length;
    expect(meanOf(gridNoisy.values)).toBeLessThan(meanOf(gridQuiet.values) - 0.05);
  });
});

describe('Wave 3 — M17 A/B Room Snapshot Comparator (Deep-Clone Isolation & Delta Metrics)', () => {
  it('deep-clones RoomConfig, simulation metrics, and RIR arrays with complete mutation isolation', () => {
    const liveConfig = makeShoeboxRoom('concrete', 10, 5, 14);
    liveConfig.treatments = { cornerBassTraps: false, ceilingCloud: false, qrdDiffuser: false };
    liveConfig.noiseCriterion = 'nc35';

    const liveSim = simulateRoomAcoustics(liveConfig, { maxImageOrder: 2, stochasticRays: 16 });
    const liveRir = synthesizeStereoRIR(liveSim, 22050);

    const origWidth = liveConfig.width;
    const origRt60Mid = liveSim.metrics.eyringMid;
    const origRirSample0 = liveRir.left[100];

    const snapA = captureRoomSnapshot('A', 'Untreated Concrete', liveConfig, liveSim, liveRir);

    // Mutate every live structure aggressively after capturing Snapshot A
    liveConfig.width = 22;
    liveConfig.materials.floor = 'foam';
    liveConfig.treatments.cornerBassTraps = true;
    liveConfig.noiseCriterion = 'nc15';
    liveConfig.source.x = 4.2;
    liveSim.metrics.eyringRT60[2] = 99.9;
    liveRir.left[100] = -0.999;

    // Snapshot A must remain 100% untouched
    expect(snapA.config.width).toBe(origWidth);
    expect(snapA.config.materials.floor).toBe('concrete');
    expect(snapA.config.treatments?.cornerBassTraps).toBe(false);
    expect(snapA.config.noiseCriterion).toBe('nc35');
    expect(snapA.config.source.x).toBe(0);
    expect(snapA.sim.metrics.eyringMid).toBeCloseTo(origRt60Mid, 6);
    expect(snapA.sim.metrics.eyringRT60[2]).not.toBe(99.9);
    expect(snapA.rir.left[100]).toBeCloseTo(origRirSample0, 6);
  });

  it('computes accurate A -> B delta metrics and handles instant A <-> B switching & overlay state', () => {
    const comparator = new RoomSnapshotComparator();
    expect(comparator.hasBoth()).toBe(false);
    expect(comparator.getDelta()).toBeNull();
    expect(comparator.getOverlayPair()).toBeNull();

    // Snapshot A: Untreated bare concrete hall
    const cfgA = makeShoeboxRoom('concrete', 10, 5, 14);
    cfgA.noiseCriterion = 'nc25';
    const simA = simulateRoomAcoustics(cfgA, { maxImageOrder: 2, stochasticRays: 16 });
    const rirA = synthesizeStereoRIR(simA, 22050);
    comparator.pin('A', 'Bare Concrete', cfgA, simA, rirA);

    expect(comparator.hasAny()).toBe(true);
    expect(comparator.hasBoth()).toBe(false);
    expect(comparator.isOverlayEnabled()).toBe(false);

    // Snapshot B: Same room treated with Foam + Corner Bass Traps + Ceiling Cloud + QRD Diffuser
    const cfgB = cloneRoomConfig(cfgA);
    cfgB.materials.ceiling = 'foam';
    cfgB.materials.back = 'velvet';
    cfgB.materials.left = 'velvet';
    cfgB.treatments = { cornerBassTraps: true, ceilingCloud: true, qrdDiffuser: true };
    const simB = simulateRoomAcoustics(cfgB, { maxImageOrder: 2, stochasticRays: 16 });
    const rirB = synthesizeStereoRIR(simB, 22050);
    comparator.pin('B', 'Treated Hall', cfgB, simB, rirB);

    // Both slots pinned -> Overlay auto-activates and deltas show dramatic acoustic improvement
    expect(comparator.hasBoth()).toBe(true);
    expect(comparator.isOverlayEnabled()).toBe(true);
    expect(comparator.getOverlayPair()).not.toBeNull();

    const delta = comparator.getDelta()!;
    const directDelta = computeSnapshotDelta(comparator.get('A')!, comparator.get('B')!);
    expect(delta.deltaRt60Mid).toBeCloseTo(directDelta.deltaRt60Mid, 6);
    expect(delta.deltaRt60Mid).toBeLessThan(-1.0); // Treated room has dramatically shorter RT60
    expect(delta.deltaC80).toBeGreaterThan(2.0); // Treated room has substantially higher Clarity C80
    expect(delta.deltaSti).toBeGreaterThan(0.15); // Treated room has substantially higher Speech STI

    // Instant A <-> B slot toggle alternates cleanly and returns deep-cloned restoredConfig
    expect(comparator.getActiveSlot()).toBe('B');
    const toA = comparator.toggleSlot()!;
    expect(toA.snapshot.slot).toBe('A');
    expect(toA.restoredConfig.materials.ceiling).toBe('concrete');
    toA.restoredConfig.materials.ceiling = 'glass'; // mutate returned clone
    expect(comparator.get('A')!.config.materials.ceiling).toBe('concrete'); // stored snapshot unaffected

    const toB = comparator.toggleSlot()!;
    expect(toB.snapshot.slot).toBe('B');
    expect(toB.restoredConfig.materials.ceiling).toBe('foam');

    // Overlay toggle works cleanly
    expect(comparator.toggleOverlay()).toBe(false);
    expect(comparator.getOverlayPair()).toBeNull();
    expect(comparator.toggleOverlay()).toBe(true);
    expect(comparator.getOverlayPair()).not.toBeNull();
  });
});

describe('Wave 4 — M19 Real-Time 2D FDTD Acoustic Wave Equation Solver', () => {
  it('enforces 2D CFL stability (λ < 1/√2), stays finite over 450 steps, and decays faster with absorbing walls', () => {
    const marbleRoom = makeShoeboxRoom('marble', 12, 5, 12);
    const foamRoom = makeShoeboxRoom('foam', 12, 5, 12);

    // Deliberately pass excessive Courant number (> 1/sqrt(2)) to verify automatic CFL clamping
    const solverMarble = new Fdtd2DSolver(marbleRoom, { maxGridDim: 64, courant: 0.99 });
    const solverFoam = new Fdtd2DSolver(foamRoom, { maxGridDim: 64, courant: 0.64 });

    expect(solverMarble.courant).toBeLessThan(Math.SQRT1_2);
    expect(solverFoam.courant).toBeLessThan(Math.SQRT1_2);

    solverMarble.injectPulse(0, 0, 1.0, 2.0);
    solverFoam.injectPulse(0, 0, 1.0, 2.0);

    const e0Marble = solverMarble.getFieldEnergy();
    const e0Foam = solverFoam.getFieldEnergy();
    expect(e0Marble).toBeGreaterThan(0.05);
    expect(e0Foam).toBeCloseTo(e0Marble, 5);

    solverMarble.step(450);
    solverFoam.step(450);

    // Every single cell must remain finite and well-bounded (zero CFL blow-up)
    expect(solverMarble.pCurr.every((v) => Number.isFinite(v))).toBe(true);
    expect(solverFoam.pCurr.every((v) => Number.isFinite(v))).toBe(true);
    expect(solverMarble.getMaxAbsPressure()).toBeLessThan(1.5);
    expect(solverFoam.getMaxAbsPressure()).toBeLessThan(1.5);

    // Acoustic field energy decays monotonically over time and absorbing foam decays strictly faster than marble
    const eEndMarble = solverMarble.getFieldEnergy();
    const eEndFoam = solverFoam.getFieldEnergy();
    expect(eEndMarble).toBeLessThan(e0Marble * 0.75);
    expect(eEndFoam).toBeLessThan(eEndMarble * 0.45);
  });

  it('propagates an isotropic circular wavefront at exact physical speed of sound c = 343 m/s', () => {
    const openRoom = makeShoeboxRoom('foam', 16, 5, 16);
    const solver = new Fdtd2DSolver(openRoom, {
      maxGridDim: 96,
      courant: 0.64,
      openBoundaries: true,
    });

    solver.injectPulse(0, 0, 1.2, 2.0);

    // Advance until wavefront should reach radius ~4.5 m (well before hitting 8 m boundary)
    const targetDistM = 4.5;
    const expectedTimeSec = targetDistM / SPEED_OF_SOUND;
    const steps = Math.round(expectedTimeSec / solver.dt);
    solver.step(steps);

    const simTimeSec = solver.getElapsedSimSec();
    const theoreticalRadiusM = SPEED_OF_SOUND * simTimeSec;

    // Scan radial profile along +X axis from r = 0.5m to r = 7.0m to locate leading positive wavefront peak
    let peakR = 0;
    let peakVal = -Infinity;
    for (let r = 0.5; r <= 7.0; r += 0.05) {
      const p = solver.samplePressureAt(r, 0);
      if (p > peakVal) {
        peakVal = p;
        peakR = r;
      }
    }

    expect(peakVal).toBeGreaterThan(0.08);
    // Wavefront crest tracks c * t accurately within 2.5 grid spacings
    expect(Math.abs(peakR - theoreticalRadiusM)).toBeLessThan(solver.dx * 2.5);

    // Isotropic circular symmetry across +X, -X, +Z, -Z axes
    const pPosX = solver.samplePressureAt(peakR, 0);
    const pNegX = solver.samplePressureAt(-peakR, 0);
    const pPosZ = solver.samplePressureAt(0, peakR);
    const pNegZ = solver.samplePressureAt(0, -peakR);
    expect(Math.abs(pPosX - pNegX)).toBeLessThan(0.015);
    expect(Math.abs(pPosX - pPosZ)).toBeLessThan(0.015);
    expect(Math.abs(pPosZ - pNegZ)).toBeLessThan(0.015);
  });

  it('creates an acoustic shadow behind a solid baffle while allowing real wave diffraction around its edges', () => {
    const base = makeShoeboxRoom('oak', 12, 5, 14);
    base.baffle = {
      enabled: false,
      xNorm: 0,
      zNorm: 0,
      widthFrac: 0.42,
      heightFrac: 0.8,
      angleDeg: 0,
      material: 'concrete',
    };

    const baffled = cloneRoomConfig(base);
    baffled.baffle.enabled = true;

    const openSolver = new Fdtd2DSolver(base, {
      maxGridDim: 84,
      courant: 0.64,
      openBoundaries: true,
    });
    const baffleSolver = new Fdtd2DSolver(baffled, {
      maxGridDim: 84,
      courant: 0.64,
      openBoundaries: true,
    });

    // Verify solid baffle mask was rasterized cleanly
    let solidCells = 0;
    for (let i = 0; i < baffleSolver.solid.length; i++) {
      if (baffleSolver.solid[i]) solidCells++;
    }
    expect(solidCells).toBeGreaterThan(20);

    // Inject identical pulse in front of baffle (z = -3.0 m) and probe directly behind baffle (z = +1.5 m)
    openSolver.injectPulse(0, -3.0, 1.5, 1.8);
    baffleSolver.injectPulse(0, -3.0, 1.5, 1.8);

    // Track peak arrival energy in the direct arrival window vs longer diffraction window
    let openEnergyBehind = 0;
    let baffleEnergyBehind = 0;
    let baffleEarlyArrivalPeak = 0;
    let baffleLateDiffractedPeak = 0;

    // Direct distance is 4.5 m (t ≈ 13.1 ms); diffracted detour around +/-2.52m baffle edge is ~6.8 m (t ≈ 19.8 ms)
    const totalSteps = Math.ceil(0.028 / openSolver.dt);
    const directArrivalStep = Math.round((4.5 / SPEED_OF_SOUND) / openSolver.dt);

    for (let s = 1; s <= totalSteps; s++) {
      openSolver.step(1);
      baffleSolver.step(1);

      const pOpen = openSolver.samplePressureAt(0, 1.5);
      const pBaffle = baffleSolver.samplePressureAt(0, 1.5);
      openEnergyBehind += pOpen * pOpen;
      baffleEnergyBehind += pBaffle * pBaffle;

      if (s <= directArrivalStep + 3) {
        baffleEarlyArrivalPeak = Math.max(baffleEarlyArrivalPeak, Math.abs(pBaffle));
      } else {
        baffleLateDiffractedPeak = Math.max(baffleLateDiffractedPeak, Math.abs(pBaffle));
      }
    }

    // Solid baffle cells remain strictly zero (zero pressure leakage through wall)
    for (let i = 0; i < baffleSolver.solid.length; i++) {
      if (baffleSolver.solid[i]) {
        expect(baffleSolver.pCurr[i]).toBe(0);
      }
    }

    // Acoustic shadow: energy behind the baffle is strictly attenuated vs open room
    expect(baffleEnergyBehind).toBeLessThan(openEnergyBehind * 0.55);
    // Wave diffraction: significant delayed pressure bends around baffle edges into the shadow zone!
    expect(baffleLateDiffractedPeak).toBeGreaterThan(0.04);
    expect(baffleLateDiffractedPeak).toBeGreaterThan(baffleEarlyArrivalPeak * 3.0);
  });
});

describe('Wave 4 — M20 Shareable Architectural Blueprint URLs & Spec Report Export', () => {
  it('losslessly round-trips complex RoomConfigs (ensemble, baffle, treatments, dome, NC, yaw) via #room=... hash', () => {
    for (const preset of ARCHITECTURAL_PRESETS) {
      const cfg = cloneRoomConfig(preset.config);
      cfg.sources = buildEnsembleSources(cfg, 3);
      cfg.listenerYawDeg = 137.5;
      cfg.treatments = {
        cornerBassTraps: true,
        ceilingCloud: preset.id !== 'gothic-cathedral',
        qrdDiffuser: true,
      };
      cfg.noiseCriterion = 'nc35';

      const hash = encodeRoomConfigToHash(cfg, preset.id);
      expect(hash.startsWith(ROOM_HASH_PREFIX)).toBe(true);
      // URL-safe base64url characters only after '#room='
      expect(hash.slice(ROOM_HASH_PREFIX.length)).toMatch(/^[A-Za-z0-9_-]+$/);

      const decoded = decodeRoomConfigFromHash(hash);
      expect(decoded).not.toBeNull();
      expect(decoded!.presetId).toBe(preset.id);

      const out = decoded!.config;
      expect(out.width).toBeCloseTo(cfg.width, 2);
      expect(out.height).toBeCloseTo(cfg.height, 2);
      expect(out.length).toBeCloseTo(cfg.length, 2);
      expect(out.ceilingStyle).toBe(cfg.ceilingStyle);
      expect(out.ceilingRise).toBeCloseTo(cfg.ceilingRise, 2);
      expect(out.materials).toEqual(cfg.materials);
      expect(out.baffle.enabled).toBe(cfg.baffle.enabled);
      expect(out.baffle.angleDeg).toBeCloseTo(cfg.baffle.angleDeg, 1);
      expect(out.baffle.material).toBe(cfg.baffle.material);
      expect(out.treatments).toEqual(cfg.treatments);
      expect(out.noiseCriterion).toBe('nc35');
      expect(out.listenerYawDeg).toBeCloseTo(137.5, 1);
      expect(out.sources?.filter((s) => s.enabled).length).toBe(3);
    }
  });

  it('safely rejects empty, malformed, or corrupted #room=... URL hashes without throwing', () => {
    expect(decodeRoomConfigFromHash('')).toBeNull();
    expect(decodeRoomConfigFromHash('#other=123')).toBeNull();
    expect(decodeRoomConfigFromHash('#room=!!!invalid-base64!!!')).toBeNull();
    expect(decodeRoomConfigFromHash('#room=e30')).toBeNull(); // valid '{}' missing schema v:1
    expect(decodeRoomConfigFromHash('#room=eyJ2Ijo5OX0')).toBeNull(); // unsupported version
  });

  it('generates a complete, zero-CDN printable HTML/SVG Architectural Acoustic Spec Report', () => {
    const preset = ARCHITECTURAL_PRESETS.find((p) => p.id === 'mastering-studio')!;
    const cfg = cloneRoomConfig(preset.config);
    const sim = simulateRoomAcoustics(cfg, { maxImageOrder: 2, stochasticRays: 20 });

    const html = generateAcousticSpecReportHtml(cfg, sim, preset.name);

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(preset.name);
    // Zero external CDN assets or remote script/stylesheet loads
    expect(html).not.toMatch(/(src|href)\s*=\s*["']https?:\/\//i);
    expect(html).not.toMatch(/@import/i);
    // Printable CSS & key acoustic telemetry
    expect(html).toContain('@media print');
    expect(html).toContain(`${sim.metrics.eyringMid.toFixed(2)} s`);
    expect(html).toContain(sim.metrics.sti.toFixed(2));
    expect(html).toContain(sim.metrics.stiRating);
    expect(html).toContain('4× Corner Bass Traps');
    expect(html).toContain('QRD N=7 Rear Diffuser');
    // All 3 inline vector SVG plots embedded with strictly finite coordinates
    expect(html).not.toContain('NaN');
    expect(html).toContain('aria-label="Room Floorplan Blueprint"');
    expect(html).toContain('aria-label="Schroeder Energy Decay Curve"');
    expect(html).toContain('aria-label="Octave-Band RT60 Chart"');
    expect((html.match(/<svg /g) ?? []).length).toBe(3);
  });
});

describe('Wave 5 — M21 Acoustic Treatment Auto-Optimizer', () => {
  it('converges a reflective room toward Mastering Studio 0.30s while preserving room envelope', () => {
    const room = makeShoeboxRoom('concrete', 7.5, 3.6, 9.0);
    const result = runAcousticAutoOptimizer(room, 'mastering');

    expect(result.evaluations).toBeGreaterThan(15);
    expect(result.steps.length).toBeGreaterThan(2);
    // Strict objective loss improvement
    expect(result.best.loss).toBeLessThan(result.baseline.loss);
    // Converges tightly toward 0.30 s target from reflective concrete (~2.8 s)
    const baseErr = Math.abs(result.baseline.rt60Mid - 0.3);
    const bestErr = Math.abs(result.best.rt60Mid - 0.3);
    expect(bestErr).toBeLessThan(baseErr * 0.25);
    expect(result.best.rt60Mid).toBeLessThan(0.55);
    // Bass traps should be enabled for studio low-end modal flattening
    expect(result.best.config.treatments?.cornerBassTraps).toBe(true);
    // Room dimensions remain untouched
    expect(result.best.config.width).toBe(room.width);
    expect(result.best.config.height).toBe(room.height);
    expect(result.best.config.length).toBe(room.length);
  });

  it('tunes a Gothic Cathedral tightly toward Chamber Hall 1.40s target RT60', () => {
    const cathedral = cloneRoomConfig(
      ARCHITECTURAL_PRESETS.find((p) => p.id === 'gothic-cathedral')!.config
    );
    const result = runAcousticAutoOptimizer(cathedral, 'chamber');

    expect(result.best.loss).toBeLessThan(result.baseline.loss);
    expect(Math.abs(result.best.rt60Mid - 1.4)).toBeLessThan(
      Math.abs(result.baseline.rt60Mid - 1.4) * 0.3
    );
    expect(result.best.rt60Mid).toBeGreaterThan(0.9);
    expect(result.best.rt60Mid).toBeLessThan(1.95);
    expect(result.deltas.deltaRt60).toBeLessThan(-1.5);
  });

  it('maximizes Lecture Hall Speech Intelligibility (STI >= 0.75) and clears an occluding baffle', () => {
    const challenge = ACOUSTIC_CHALLENGES.find((c) => c.id === 'excellent-sti')!;
    const occludedGallery = challenge.buildInitialConfig();
    const baseSim = simulateRoomAcoustics(occludedGallery, { maxImageOrder: 2, stochasticRays: 16 });
    expect(baseSim.metrics.directOccluded).toBe(true);
    expect(baseSim.metrics.sti).toBeLessThan(0.65);

    const result = runAcousticAutoOptimizer(occludedGallery, 'lecture');
    expect(result.best.sti).toBeGreaterThanOrEqual(0.75);
    expect(result.deltas.deltaSti).toBeGreaterThan(0.2);

    const finalSim = simulateRoomAcoustics(result.best.config, { maxImageOrder: 2, stochasticRays: 16 });
    expect(finalSim.metrics.directOccluded).toBe(false);
  });
});

describe('Wave 5 — M22 3D Cumulative Spectral Decay (CSD) Waterfall', () => {
  it('spans 30 Hz – 4 kHz over 0 – 600 ms with strictly monotonic energy decay across time slices', () => {
    const gallery = cloneRoomConfig(
      ARCHITECTURAL_PRESETS.find((p) => p.id === 'brutalist-gallery')!.config
    );
    const sim = simulateRoomAcoustics(gallery, { maxImageOrder: 2, stochasticRays: 16 });
    const csd = sim.csd;

    expect(csd.freqsHz.length).toBeGreaterThanOrEqual(40);
    expect(csd.timesMs.length).toBeGreaterThanOrEqual(10);
    expect(csd.freqsHz[0]).toBeCloseTo(30, 1);
    expect(csd.freqsHz[csd.freqsHz.length - 1]).toBeCloseTo(4000, 0);
    expect(csd.timesMs[0]).toBe(0);
    expect(csd.timesMs[csd.timesMs.length - 1]).toBe(600);

    // Every single frequency bin must decay monotonically (non-increasing dB) across time
    for (let fi = 0; fi < csd.freqsHz.length; fi++) {
      for (let ti = 1; ti < csd.timesMs.length; ti++) {
        const prev = csd.slicesDb[ti - 1][fi];
        const curr = csd.slicesDb[ti][fi];
        expect(Number.isFinite(curr)).toBe(true);
        expect(curr).toBeGreaterThanOrEqual(-60);
        expect(curr).toBeLessThanOrEqual(0);
        expect(curr).toBeLessThanOrEqual(prev + 1e-6);
      }
      // Energy at 600 ms must be strictly lower than at 0 ms
      expect(csd.slicesDb[csd.timesMs.length - 1][fi]).toBeLessThan(csd.slicesDb[0][fi]);
    }
  });

  it('visibly flattens lingering low-frequency modal ridges when 4x Corner Bass Traps are enabled', () => {
    const bare = makeShoeboxRoom('concrete', 8.0, 3.8, 10.0);
    bare.treatments = { cornerBassTraps: false, ceilingCloud: false, qrdDiffuser: false };

    const trapped = cloneRoomConfig(bare);
    trapped.treatments = { cornerBassTraps: true, ceilingCloud: false, qrdDiffuser: false };

    const simBare = simulateRoomAcoustics(bare, { maxImageOrder: 2, stochasticRays: 16 });
    const simTrapped = simulateRoomAcoustics(trapped, { maxImageOrder: 2, stochasticRays: 16 });

    expect(simBare.csd.bassTrapsActive).toBe(false);
    expect(simTrapped.csd.bassTrapsActive).toBe(true);

    // Late low-frequency tail (30-250 Hz at t >= 350 ms) drops substantially with corner bass traps
    expect(simTrapped.csd.lowFreqTailMeanDb).toBeLessThan(simBare.csd.lowFreqTailMeanDb - 4.0);
    // Modal ridge prominence above diffuse floor is sharply reduced
    expect(simTrapped.csd.modalRidgeProminenceDb).toBeLessThan(
      simBare.csd.modalRidgeProminenceDb * 0.7
    );
  });
});

describe('Wave 5 — M23 Guided Acoustic Museum Tour & Scored Challenges', () => {
  it('provides 5 complete architectural acoustics tour chapters with valid presets, cameras, and physics', () => {
    expect(ACOUSTIC_TOUR_CHAPTERS.length).toBe(5);

    for (let i = 0; i < ACOUSTIC_TOUR_CHAPTERS.length; i++) {
      const ch = ACOUSTIC_TOUR_CHAPTERS[i];
      expect(ch.index).toBe(i);
      expect(ch.title.length).toBeGreaterThan(4);
      expect(ch.narration.length).toBeGreaterThan(20);
      expect(Number.isFinite(ch.camera.position.x)).toBe(true);
      expect(Number.isFinite(ch.camera.target.y)).toBe(true);

      const cfg = buildTourChapterConfig(ch);
      const sim = simulateRoomAcoustics(cfg, { maxImageOrder: 2, stochasticRays: 16 });
      expect(Number.isFinite(sim.metrics.eyringMid)).toBe(true);
      expect(sim.metrics.sti).toBeGreaterThanOrEqual(0);
      expect(sim.metrics.sti).toBeLessThanOrEqual(1);
    }

    // Chapter 2 (Parabolic Whispering-Gallery) must have active dome focusing gain
    const ch2Cfg = buildTourChapterConfig(ACOUSTIC_TOUR_CHAPTERS[1]);
    const ch2Sim = simulateRoomAcoustics(ch2Cfg, { maxImageOrder: 2, stochasticRays: 16 });
    expect(ch2Sim.domeCaustic.active).toBe(true);
    expect(ch2Sim.domeCaustic.focusingGainDb).toBeGreaterThan(3.0);

    // Chapter 4 (QRD + Bass Traps) must activate QRD & Bass Traps and switch to CSD view
    const ch4Cfg = buildTourChapterConfig(ACOUSTIC_TOUR_CHAPTERS[3]);
    expect(ACOUSTIC_TOUR_CHAPTERS[3].viz.diagTab).toBe('csd');
    expect(ch4Cfg.treatments?.qrdDiffuser).toBe(true);
    expect(ch4Cfg.treatments?.cornerBassTraps).toBe(true);
  });

  it('accurately scores and validates all 3 live acoustic-tuning challenges', () => {
    expect(ACOUSTIC_CHALLENGES.length).toBe(3);

    // 1. Tame Cathedral RT60 < 1.2s
    const c1 = ACOUSTIC_CHALLENGES.find((c) => c.id === 'tame-cathedral')!;
    const c1Init = c1.buildInitialConfig();
    const c1InitEval = evaluateAcousticChallenge(
      'tame-cathedral',
      c1Init,
      simulateRoomAcoustics(c1Init, { maxImageOrder: 2, stochasticRays: 16 })
    );
    expect(c1InitEval.passed).toBe(false);
    expect(c1InitEval.score).toBeLessThan(20);

    // Guard: shrinking cathedral below 1500 m^3 must not pass
    const c1Cheated = cloneRoomConfig(c1Init);
    c1Cheated.width = 5;
    c1Cheated.height = 4;
    c1Cheated.length = 6;
    c1Cheated.materials.ceiling = 'foam';
    c1Cheated.materials.left = 'foam';
    c1Cheated.materials.right = 'foam';
    const c1CheatEval = evaluateAcousticChallenge(
      'tame-cathedral',
      c1Cheated,
      simulateRoomAcoustics(c1Cheated, { maxImageOrder: 2, stochasticRays: 16 })
    );
    expect(c1CheatEval.passed).toBe(false);

    // Legitimate acoustic treatment solution passes with 100/100
    const c1SolvedCfg = runAcousticAutoOptimizer(c1Init, 'mastering').best.config;
    const c1SolvedEval = evaluateAcousticChallenge(
      'tame-cathedral',
      c1SolvedCfg,
      simulateRoomAcoustics(c1SolvedCfg, { maxImageOrder: 2, stochasticRays: 16 })
    );
    expect(c1SolvedEval.passed).toBe(true);
    expect(c1SolvedEval.score).toBe(100);

    // 2. Achieve Excellent Speech STI >= 0.75
    const c2 = ACOUSTIC_CHALLENGES.find((c) => c.id === 'excellent-sti')!;
    const c2Init = c2.buildInitialConfig();
    const c2InitEval = evaluateAcousticChallenge(
      'excellent-sti',
      c2Init,
      simulateRoomAcoustics(c2Init, { maxImageOrder: 2, stochasticRays: 16 })
    );
    expect(c2InitEval.passed).toBe(false);

    const c2SolvedCfg = runAcousticAutoOptimizer(c2Init, 'lecture').best.config;
    const c2SolvedEval = evaluateAcousticChallenge(
      'excellent-sti',
      c2SolvedCfg,
      simulateRoomAcoustics(c2SolvedCfg, { maxImageOrder: 2, stochasticRays: 16 })
    );
    expect(c2SolvedEval.passed).toBe(true);
    expect(c2SolvedEval.score).toBe(100);

    // 3. Focus a Parabolic Caustic
    const c3 = ACOUSTIC_CHALLENGES.find((c) => c.id === 'focus-caustic')!;
    const c3Init = c3.buildInitialConfig();
    const c3InitEval = evaluateAcousticChallenge(
      'focus-caustic',
      c3Init,
      simulateRoomAcoustics(c3Init, { maxImageOrder: 2, stochasticRays: 16 })
    );
    expect(c3InitEval.passed).toBe(false);
    expect(c3InitEval.score).toBe(0);

    const c3SolvedCfg = cloneRoomConfig(
      ARCHITECTURAL_PRESETS.find((p) => p.id === 'whispering-dome')!.config
    );
    const c3SolvedEval = evaluateAcousticChallenge(
      'focus-caustic',
      c3SolvedCfg,
      simulateRoomAcoustics(c3SolvedCfg, { maxImageOrder: 2, stochasticRays: 16 })
    );
    expect(c3SolvedEval.passed).toBe(true);
    expect(c3SolvedEval.score).toBe(100);
  });
});

describe('Wave 6 — M24 Fan-Shaped Concert Hall & Coupled-Volume Double-Slope Decay', () => {
  it('splays Fan-Shaped Hall side walls outward with exact non-parallel inward normals, areas, and watertight ceiling profiles', () => {
    const base = makeShoeboxRoom('oak', 12, 7, 18);
    const fan = cloneRoomConfig(base);
    fan.wallSplayDeg = 12;

    const { hwFront, hwBack, deltaHW } = getFanHalfWidths(fan);
    expect(deltaHW).toBeGreaterThan(1.0);
    expect(hwFront).toBeLessThan(base.width * 0.5);
    expect(hwBack).toBeGreaterThan(base.width * 0.5);
    expect(hwFront + hwBack).toBeCloseTo(base.width, 6);

    const geomBase = buildRoomGeometry(base);
    const geomFan = buildRoomGeometry(fan);

    const leftWall = geomFan.planes.find((p) => p.id === 'left')!;
    const rightWall = geomFan.planes.find((p) => p.id === 'right')!;
    const floorPlane = geomFan.planes.find((p) => p.id === 'floor')!;

    // Non-parallel side walls point inward (+X / -X) and rearward (+Z) to eliminate parallel flutter echo
    expect(leftWall.normal.x).toBeGreaterThan(0.8);
    expect(leftWall.normal.z).toBeGreaterThan(0.08);
    expect(rightWall.normal.x).toBeLessThan(-0.8);
    expect(rightWall.normal.z).toBeGreaterThan(0.08);
    expect(dot(leftWall.normal, rightWall.normal)).toBeGreaterThan(-0.98);

    // Splayed side wall area strictly exceeds rectangular side wall area: H * hypot(L, 2*deltaHW)
    const expectedSideArea = fan.height * Math.hypot(fan.length, 2 * deltaHW);
    expect(leftWall.area).toBeCloseTo(expectedSideArea, 3);
    expect(rightWall.area).toBeCloseTo(expectedSideArea, 3);
    expect(leftWall.area).toBeGreaterThan(geomBase.planes.find((p) => p.id === 'left')!.area);

    // Trapezoidal floor preserves nominal area W * L exactly
    expect(floorPlane.area).toBeCloseTo(fan.width * fan.length, 3);

    // All 4 ceiling styles remain watertight & finite under Fan Hall splay
    for (const style of ['flat', 'sloped', 'vaulted', 'dome'] as const) {
      const cfg = cloneRoomConfig(fan);
      cfg.ceilingStyle = style;
      cfg.ceilingRise = style === 'flat' ? 0 : 2.8;
      const sim = simulateRoomAcoustics(cfg, { maxImageOrder: 2, stochasticRays: 18 });
      expect(sim.geometry.volume).toBeGreaterThan(500);
      expect(Number.isFinite(sim.metrics.eyringMid)).toBe(true);
      expect(sim.metrics.wallSplayDeg).toBe(12);
    }

    // URL blueprint hash losslessly preserves wallSplayDeg & coupledChamber
    fan.coupledChamber = true;
    const hash = encodeRoomConfigToHash(fan, 'cedar-concert-hall');
    const decoded = decodeRoomConfigFromHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.config.wallSplayDeg).toBeCloseTo(12, 1);
    expect(decoded!.config.coupledChamber).toBe(true);
  });

  it('produces an authentic non-exponential double-slope Schroeder EDC (T30 > EDT) and extended RIR tail when Coupled Chamber is enabled', () => {
    const cedarBase = cloneRoomConfig(
      ARCHITECTURAL_PRESETS.find((p) => p.id === 'cedar-concert-hall')!.config
    );
    cedarBase.coupledChamber = false;

    const cedarCoupled = cloneRoomConfig(cedarBase);
    cedarCoupled.coupledChamber = true;

    const simSingle = simulateRoomAcoustics(cedarBase, { maxImageOrder: 2, stochasticRays: 20 });
    const simCoupled = simulateRoomAcoustics(cedarCoupled, { maxImageOrder: 2, stochasticRays: 20 });

    expect(simCoupled.metrics.coupledChamber).toBe(true);
    expect(simCoupled.metrics.coupledTailRT60).toBeGreaterThan(simSingle.metrics.eyringMid * 1.8);

    // Classic coupled-volume signature: T30 strictly exceeds EDT with a clear double-slope ratio > 1.25
    expect(simCoupled.metrics.t30).toBeGreaterThan(simCoupled.metrics.edt * 1.25);
    expect(simCoupled.metrics.t30ToEdtRatio).toBeGreaterThan(1.25);
    expect(simCoupled.metrics.t30).toBeGreaterThan(simSingle.metrics.t30 * 1.25);

    // Verify Schroeder EDC late decay slope (-20..-40 dB) is shallower (slower) than initial slope (0..-10 dB)
    const findMs = (edc: typeof simCoupled.edc, db: number) =>
      edc.find((pt) => pt.midDb <= db)?.timeMs ?? -1;
    const t10 = findMs(simCoupled.edc, -10);
    const t20 = findMs(simCoupled.edc, -20);
    const t40 = findMs(simCoupled.edc, -40);
    expect(t10).toBeGreaterThan(0);
    expect(t20).toBeGreaterThan(t10);
    expect(t40).toBeGreaterThan(t20);
    const earlySlopeDbPerSec = 10 / (t10 / 1000);
    const lateSlopeDbPerSec = 20 / ((t40 - t20) / 1000);
    expect(lateSlopeDbPerSec).toBeLessThan(earlySlopeDbPerSec * 0.72);

    // Also verify coupled chamber produces T30 > EDT even in a damped studio room
    const studioCoupled = cloneRoomConfig(
      ARCHITECTURAL_PRESETS.find((p) => p.id === 'mastering-studio')!.config
    );
    studioCoupled.coupledChamber = true;
    const simStudioCoupled = simulateRoomAcoustics(studioCoupled, { maxImageOrder: 2, stochasticRays: 16 });
    expect(simStudioCoupled.metrics.t30).toBeGreaterThan(simStudioCoupled.metrics.edt * 1.4);

    // Audible stereo RIR carries the longer secondary stone-chamber tail cleanly without clipping/NaN
    const rirSingle = synthesizeStereoRIR(simSingle, 22050, 99);
    const rirCoupled = synthesizeStereoRIR(simCoupled, 22050, 99);
    expect(rirCoupled.durationSec).toBeGreaterThan(rirSingle.durationSec);
    expect(rirCoupled.peakAmplitude).toBeLessThanOrEqual(0.86);
    expect(Number.isFinite(rirCoupled.left[rirCoupled.left.length - 1])).toBe(true);
  });
});

describe('Wave 6 — M25 Multi-Frequency 2D FDTD Source Waveforms & Virtual Probe FFT', () => {
  it('propagates continuous Sine excitation and accurately resolves the drive frequency at the virtual probe FFT', () => {
    const room = makeShoeboxRoom('concrete', 10, 4, 10);
    room.source = { x: 0, y: 1.5, z: -2.2 };
    room.listener = { x: 0, y: 1.5, z: 1.8 };

    const solver = new Fdtd2DSolver(room, { maxGridDim: 80, courant: 0.64, openBoundaries: true });
    const targetHz = 140;
    solver.setProbePosition(room.listener.x, room.listener.z);
    solver.setExcitation({
      waveform: 'sine',
      freqHz: targetHz,
      sources: [{ x: room.source.x, z: room.source.z, gain: 1.0 }],
      amplitude: 1.6,
    });
    solver.triggerExcitation(1.0);
    solver.step(640);

    const snap = solver.getProbeSpectrum(700);
    expect(snap.waveformType).toBe('sine');
    expect(snap.rmsPressure).toBeGreaterThan(1e-3);
    expect(Number.isFinite(snap.peakFreqHz)).toBe(true);
    // Probe FFT dominant peak resolves the continuous sine frequency accurately within ±10 Hz
    expect(Math.abs(snap.peakFreqHz - targetHz)).toBeLessThan(10);
    // All pressure samples and FFT bins stay strictly finite & bounded
    expect(solver.getMaxAbsPressure()).toBeLessThan(10);
    for (let i = 0; i < snap.magnitudesDb.length; i++) {
      expect(Number.isFinite(snap.magnitudesDb[i])).toBe(true);
    }
  });

  it('propagates a zero-DC Ricker wavelet cleanly with spectral energy centered near its wavelet frequency', () => {
    const room = makeShoeboxRoom('oak', 10, 4, 10);
    room.source = { x: 0, y: 1.5, z: -2.0 };
    room.listener = { x: 0, y: 1.5, z: 1.5 };

    const solver = new Fdtd2DSolver(room, { maxGridDim: 80, courant: 0.64, openBoundaries: true });
    const waveletHz = 135;
    solver.setProbePosition(room.listener.x, room.listener.z);
    solver.setExcitation({
      waveform: 'ricker',
      freqHz: waveletHz,
      sources: [{ x: room.source.x, z: room.source.z, gain: 1.0 }],
      amplitude: 2.0,
    });
    solver.triggerExcitation(1.0);
    solver.step(520);

    const snap = solver.getProbeSpectrum(700);
    expect(snap.waveformType).toBe('ricker');
    expect(snap.peakMagnitude).toBeGreaterThan(1e-4);
    // Zero-DC property of Ricker wavelet
    expect(snap.magnitudes[0]).toBeLessThan(snap.peakMagnitude * 0.2);
    // Spectral peak aligns with Ricker wavelet passband (within ±45 Hz due to 2D cylindrical propagation)
    expect(snap.peakFreqHz).toBeGreaterThan(waveletHz * 0.65);
    expect(snap.peakFreqHz).toBeLessThan(waveletHz * 1.45);
  });

  it('measures low-frequency wave diffraction bending around the baffle vs high-frequency acoustic shadow in the probe FFT', () => {
    const openRoom = makeShoeboxRoom('concrete', 12, 4, 12);
    openRoom.source = { x: 0, y: 1.5, z: -3.0 };
    openRoom.listener = { x: 0, y: 1.5, z: 3.0 };
    openRoom.baffle.enabled = false;

    const baffledRoom = cloneRoomConfig(openRoom);
    baffledRoom.baffle = {
      enabled: true,
      xNorm: 0,
      zNorm: 0,
      widthFrac: 0.42,
      heightFrac: 0.85,
      angleDeg: 0,
      material: 'concrete',
    };

    const openSolver = new Fdtd2DSolver(openRoom, { maxGridDim: 84, courant: 0.64, openBoundaries: true });
    const baffleSolver = new Fdtd2DSolver(baffledRoom, { maxGridDim: 84, courant: 0.64, openBoundaries: true });

    openSolver.setProbePosition(openRoom.listener.x, openRoom.listener.z);
    baffleSolver.setProbePosition(baffledRoom.listener.x, baffledRoom.listener.z);
    openSolver.triggerExcitation(1.5);
    baffleSolver.triggerExcitation(1.5);
    openSolver.step(420);
    baffleSolver.step(420);

    const openSnap = openSolver.getProbeSpectrum(700);
    const baffleSnap = baffleSolver.getProbeSpectrum(700);
    expect(openSnap.probeInBaffleShadow).toBe(false);
    expect(baffleSnap.probeInBaffleShadow).toBe(true);

    // Compute transmission ratio T(f) = baffle / open in low band (40..180 Hz) vs high band (340..620 Hz)
    const bandPower = (snap: typeof openSnap, lo: number, hi: number) => {
      let sum = 0;
      for (let k = 1; k < snap.freqsHz.length; k++) {
        const f = snap.freqsHz[k];
        if (f >= lo && f <= hi) sum += snap.magnitudes[k] ** 2;
      }
      return sum;
    };
    const lowRatio = bandPower(baffleSnap, 40, 180) / Math.max(1e-12, bandPower(openSnap, 40, 180));
    const highRatio = bandPower(baffleSnap, 340, 620) / Math.max(1e-12, bandPower(openSnap, 340, 620));
    // Longer wavelengths bend around the acoustic baffle much better than shorter wavelengths!
    expect(lowRatio).toBeGreaterThan(highRatio * 1.35);
  });
});

describe('Wave 6 — M26 Full ISO 3382-1 Concert Hall Metrics Suite', () => {
  it('computes exact, finite, bounded ISO 3382-1 metrics across all 6 architectural presets', () => {
    for (const preset of ARCHITECTURAL_PRESETS) {
      const cfg = cloneRoomConfig(preset.config);
      const sim = simulateRoomAcoustics(cfg, { maxImageOrder: 2, stochasticRays: 20 });
      const iso = sim.metrics.iso3382;
      const rt = sim.metrics.eyringRT60;

      // Exact analytical Bass Ratio & Treble Brilliance identities
      const expectedBR = (rt[0] + rt[1]) / (rt[2] + rt[3]);
      const expectedBril = (rt[4] + rt[5]) / (rt[2] + rt[3]);
      expect(iso.bassRatio).toBeCloseTo(expectedBR, 6);
      expect(iso.brilliance).toBeCloseTo(expectedBril, 6);

      // Strict physical bounds across every ISO 3382-1 quantity
      expect(iso.edt).toBeGreaterThan(0.03);
      expect(iso.t30).toBeGreaterThan(0.03);
      expect(iso.bassRatio).toBeGreaterThan(0);
      expect(iso.brilliance).toBeGreaterThan(0);
      expect(iso.stageSupportST1).toBeGreaterThanOrEqual(-30);
      expect(iso.stageSupportST1).toBeLessThanOrEqual(0);
      expect(iso.lateralEnergyFractionLF80).toBeGreaterThanOrEqual(0);
      expect(iso.lateralEnergyFractionLF80).toBeLessThanOrEqual(1);
      expect(iso.iaccEarly).toBeGreaterThanOrEqual(0);
      expect(iso.iaccEarly).toBeLessThanOrEqual(1);
      expect(iso.apparentSourceWidth).toBeCloseTo(1 - iso.iaccEarly, 6);
      expect(Number.isFinite(iso.strengthG)).toBe(true);
    }
  });

  it('shows higher lateral envelopment (LF80) and wider Apparent Source Width (1 - IACC_E) in a reflective hall than a dead foam room', () => {
    const reflectiveHall = makeShoeboxRoom('marble', 12, 8, 18);
    reflectiveHall.source = { x: 0, y: 1.8, z: -5.5 };
    reflectiveHall.listener = { x: 0.4, y: 1.65, z: 3.5 };

    const deadRoom = makeShoeboxRoom('foam', 12, 8, 18);
    deadRoom.source = { x: 0, y: 1.8, z: -5.5 };
    deadRoom.listener = { x: 0.4, y: 1.65, z: 3.5 };

    const simHall = simulateRoomAcoustics(reflectiveHall, { maxImageOrder: 3, stochasticRays: 20 });
    const simDead = simulateRoomAcoustics(deadRoom, { maxImageOrder: 3, stochasticRays: 20 });

    expect(simHall.metrics.iso3382.lateralEnergyFractionLF80).toBeGreaterThan(
      simDead.metrics.iso3382.lateralEnergyFractionLF80
    );
    expect(simHall.metrics.iso3382.apparentSourceWidth).toBeGreaterThan(
      simDead.metrics.iso3382.apparentSourceWidth
    );
    expect(simHall.metrics.iso3382.stageSupportST1).toBeGreaterThan(
      simDead.metrics.iso3382.stageSupportST1
    );
  });
});

describe('Wave 7 — M27 Binaural Head-Sweep & Stereo Lissajous Goniometer Correlation', () => {
  it('computes exact stereo phase correlation r in [-1, 1] for mono (+1), anti-phase (-1), orthogonal (0), and silence', () => {
    const N = 1024;
    const mono = new Float32Array(N);
    const inv = new Float32Array(N);
    const quad = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const th = (2 * Math.PI * 8 * i) / N;
      mono[i] = Math.sin(th);
      inv[i] = -Math.sin(th);
      quad[i] = Math.cos(th);
    }

    const rMono = computeStereoCorrelation(mono, mono);
    expect(rMono.correlation).toBeCloseTo(1.0, 5);
    expect(rMono.stereoWidth).toBeCloseTo(0.0, 5);
    expect(rMono.balance).toBeCloseTo(0.0, 5);

    const rInv = computeStereoCorrelation(mono, inv);
    expect(rInv.correlation).toBeCloseTo(-1.0, 5);
    expect(rInv.stereoWidth).toBeCloseTo(1.0, 5);

    const rQuad = computeStereoCorrelation(mono, quad);
    expect(Math.abs(rQuad.correlation)).toBeLessThan(0.02);
    expect(rQuad.stereoWidth).toBeCloseTo(0.5, 2);

    const zeros = new Float32Array(N);
    const rSilent = computeStereoCorrelation(zeros, zeros);
    expect(rSilent.correlation).toBe(0);
    expect(rSilent.stereoWidth).toBe(0);
    expect(Number.isFinite(rSilent.balance)).toBe(true);
  });

  it('keeps stereo goniometer correlation strictly within [-1, 1] across all presets and -60°..+60° head yaw sweep', () => {
    const hall = cloneRoomConfig(
      ARCHITECTURAL_PRESETS.find((p) => p.id === 'cedar-concert-hall')!.config
    );
    const yawAngles = [300, 330, 0, 30, 60]; // -60° .. +60°
    const itds: number[] = [];

    for (const yaw of yawAngles) {
      const cfg = cloneRoomConfig(hall);
      cfg.listenerYawDeg = yaw;
      const sim = simulateRoomAcoustics(cfg, { maxImageOrder: 2, stochasticRays: 16 });
      const rir = synthesizeStereoRIR(sim, 22050, 777);
      const stats = computeStereoCorrelation(rir.left, rir.right);

      expect(Number.isFinite(stats.correlation)).toBe(true);
      expect(stats.correlation).toBeGreaterThanOrEqual(-1);
      expect(stats.correlation).toBeLessThanOrEqual(1);
      expect(stats.stereoWidth).toBeGreaterThanOrEqual(0);
      expect(stats.stereoWidth).toBeLessThanOrEqual(1);
      expect(stats.balance).toBeGreaterThanOrEqual(-1);
      expect(stats.balance).toBeLessThanOrEqual(1);
      itds.push(sim.metrics.directBinauralCues.itdSec);
    }

    // Sweeping head from -60° (300°) to +60° shifts binaural ITD across opposite ears
    expect(itds[0] * itds[itds.length - 1]).toBeLessThan(0);
  });
});

describe('Wave 7 — M28 Multi-Track 4-Instrument Spatial Quartet Mix Studio', () => {
  it('routes 4 distinct spatial Quartet instruments with bounded stereo panning and live yaw rotation', () => {
    const hall = cloneRoomConfig(
      ARCHITECTURAL_PRESETS.find((p) => p.id === 'cedar-concert-hall')!.config
    );
    hall.sources = buildEnsembleSources(hall, 4);
    hall.listenerYawDeg = 0;

    const sim0 = simulateRoomAcoustics(hall, { maxImageOrder: 2, stochasticRays: 16 });
    const voices0 = computeQuartetChannelPans(hall, sim0);

    expect(voices0).toHaveLength(4);
    expect(voices0.map((v) => v.instrumentName)).toEqual([
      'Lead Harp',
      'Violin I',
      'Warm Cello',
      'Balcony Chime',
    ]);

    for (const v of voices0) {
      expect(v.enabled).toBe(true);
      expect(v.pan).toBeGreaterThanOrEqual(-0.95);
      expect(v.pan).toBeLessThanOrEqual(0.95);
      expect(v.gain).toBeGreaterThan(0);
      expect(v.gain).toBeLessThanOrEqual(0.75);
    }

    // Ensemble L (index 1, negative X) pans left of Ensemble R (index 2, positive X) when facing stage (0°)
    expect(voices0[1].pan).toBeLessThan(voices0[2].pan);

    // Turning listener 180° flips L/R stage panning cleanly
    const hall180 = cloneRoomConfig(hall);
    hall180.listenerYawDeg = 180;
    const sim180 = simulateRoomAcoustics(hall180, { maxImageOrder: 2, stochasticRays: 16 });
    const voices180 = computeQuartetChannelPans(hall180, sim180);
    expect(voices180[1].pan).toBeGreaterThan(voices180[2].pan);

    // Muting a single voice zeroes its gain without muting the others
    hall.sources[2].enabled = false;
    const voicesMuted = computeQuartetChannelPans(hall, sim0);
    expect(voicesMuted[2].enabled).toBe(false);
    expect(voicesMuted[2].gain).toBe(0);
    expect(voicesMuted[0].gain).toBeGreaterThan(0);
  });
});

describe('Wave 7 — M29 Real-Time WebGL & DSP Performance Telemetry Tracker', () => {
  it('computes accurate rolling FPS, frame-time sparkline, draw calls, ray-trace ms, FDTD steps/sec, and RIR length', () => {
    const tracker = new PerformanceTelemetryTracker(32);
    for (let i = 0; i < 20; i++) {
      tracker.pushFrameTimeMs(16.6667);
    }
    tracker.recordRayTraceMs(3.45);

    const snap = tracker.getSnapshot({
      drawCalls: 42,
      triangles: 18400,
      fdtdStepsPerSec: 300,
      rirDurationSec: 2.25,
      rirSamples: 99225,
      sampleRate: 44100,
      audioLatencyMs: 12.4,
    });

    expect(snap.fps).toBeCloseTo(60, 0);
    expect(snap.avgFrameMs).toBeCloseTo(16.67, 1);
    expect(snap.frameTimesMs).toHaveLength(20);
    expect(snap.drawCalls).toBe(42);
    expect(snap.triangles).toBe(18400);
    expect(snap.rayTraceMs).toBeCloseTo(3.45, 2);
    expect(snap.fdtdStepsPerSec).toBe(300);
    expect(snap.rirDurationSec).toBeCloseTo(2.25, 2);
    expect(snap.rirSamples).toBe(99225);
  });
});

describe('Wave 7 — M30 Edge-Case Acoustic Physics Stress Test Suite & Hardening', () => {
  it('handles extreme room dimensions from a 3m vocal booth to an 80m basilica with zero NaNs or Infinities', () => {
    const vocalBooth = makeShoeboxRoom('foam', 3.0, 2.4, 3.0);
    vocalBooth.source = { x: 0, y: 1.4, z: -0.7 };
    vocalBooth.listener = { x: 0, y: 1.4, z: 0.7 };
    vocalBooth.treatments = { cornerBassTraps: true, ceilingCloud: true, qrdDiffuser: true };

    const basilica = makeShoeboxRoom('marble', 38.0, 28.0, 80.0);
    basilica.ceilingStyle = 'vaulted';
    basilica.ceilingRise = 10.0;
    basilica.wallSplayDeg = 12;
    basilica.coupledChamber = true;
    basilica.source = { x: 0, y: 2.0, z: -28.0 };
    basilica.listener = { x: 2.0, y: 1.7, z: 18.0 };

    const simBooth = simulateRoomAcoustics(vocalBooth, { maxImageOrder: 2, stochasticRays: 16 });
    const simBasilica = simulateRoomAcoustics(basilica, { maxImageOrder: 2, stochasticRays: 16 });

    for (const sim of [simBooth, simBasilica]) {
      const m = sim.metrics;
      expect(Number.isFinite(m.volume) && m.volume > 0).toBe(true);
      expect(Number.isFinite(m.totalSurfaceArea) && m.totalSurfaceArea > 0).toBe(true);
      expect(Number.isFinite(m.eyringMid) && m.eyringMid > 0).toBe(true);
      expect(Number.isFinite(m.sabineMid) && m.sabineMid > 0).toBe(true);
      expect(Number.isFinite(m.clarityC80)).toBe(true);
      expect(Number.isFinite(m.definitionD50)).toBe(true);
      expect(Number.isFinite(m.sti) && m.sti >= 0 && m.sti <= 1).toBe(true);
      expect(Number.isFinite(m.iso3382.iaccEarly) && m.iso3382.iaccEarly >= 0 && m.iso3382.iaccEarly <= 1).toBe(true);
      expect(Number.isFinite(m.iso3382.lateralEnergyFractionLF80)).toBe(true);
      expect(Number.isFinite(m.iso3382.stageSupportST1)).toBe(true);
      expect(Number.isFinite(m.iso3382.bassRatio) && m.iso3382.bassRatio > 0).toBe(true);
      expect(sim.eigenmodes.length).toBeGreaterThan(0);
      expect(sim.edc.every((p) => Number.isFinite(p.midDb) && Number.isFinite(p.broadbandDb))).toBe(true);
      expect(sim.transferFunction.points.every((p) => Number.isFinite(p.magnitudeDb))).toBe(true);
    }

    // Physical sanity: 80m marble basilica has vastly longer RT60 & lower Schroeder frequency than 3m foam booth
    expect(simBasilica.metrics.eyringMid).toBeGreaterThan(simBooth.metrics.eyringMid * 15);
    expect(simBasilica.metrics.volume).toBeGreaterThan(80000);
    expect(simBooth.metrics.eyringMid).toBeLessThan(0.25);
    expect(simBooth.metrics.sti).toBeGreaterThan(0.8);
  });

  it('respects near-anechoic (alpha=0.99) and ultra-reflective marble reverberation limits without singularities', () => {
    const V = 200;
    const S = 220;

    const rtAnechoic = computeEyringRT60(V, S, 0.99);
    const rtNearOne = computeEyringRT60(V, S, 1.0); // clamped safely to 0.995
    const rtZeroAlpha = computeEyringRT60(V, S, 0.0);
    const rtMarble = computeEyringRT60(V, S, 0.015);
    const rtSabineZero = computeSabineRT60(V, 0);

    for (const rt of [rtAnechoic, rtNearOne, rtZeroAlpha, rtMarble, rtSabineZero]) {
      expect(Number.isFinite(rt)).toBe(true);
      expect(rt).toBeGreaterThan(0);
    }

    // Monotonicity across extreme absorption limits
    expect(rtNearOne).toBeLessThanOrEqual(rtAnechoic);
    expect(rtAnechoic).toBeLessThan(0.05);
    expect(rtMarble).toBeGreaterThan(rtAnechoic * 50);
    expect(rtZeroAlpha).toBeGreaterThan(rtMarble);
  });

  it('maintains strict non-clipping headroom (< 0.95 peak, zero NaNs) under maximum 4-source Quartet superposition', () => {
    for (const mat of ['marble', 'foam'] as MaterialId[]) {
      const room = makeShoeboxRoom(mat, 14, 9, 22);
      room.coupledChamber = mat === 'marble';
      room.sources = buildEnsembleSources(room, 4);
      // Max out all 4 source gains simultaneously
      room.sources.forEach((s) => {
        s.enabled = true;
        s.gain = 1.0;
      });

      const sim = simulateRoomAcoustics(room, { maxImageOrder: 2, stochasticRays: 16 });
      const rir = synthesizeStereoRIR(sim, 22050, 9999);

      expect(sim.metrics.activeSourceCount).toBe(4);
      expect(rir.peakAmplitude).toBeGreaterThan(0.1);
      expect(rir.peakAmplitude).toBeLessThanOrEqual(0.95);

      let maxAbs = 0;
      let nonFinite = 0;
      for (let i = 0; i < rir.left.length; i++) {
        const l = rir.left[i];
        const r = rir.right[i];
        if (!Number.isFinite(l) || !Number.isFinite(r)) {
          nonFinite++;
        } else {
          const al = Math.abs(l);
          const ar = Math.abs(r);
          if (al > maxAbs) maxAbs = al;
          if (ar > maxAbs) maxAbs = ar;
        }
      }
      expect(nonFinite).toBe(0);
      expect(maxAbs).toBeLessThanOrEqual(0.95);
    }
  });

  it('remains strictly CFL-stable across 1,100+ continuous 2D FDTD steps without NaN or numerical blowup', () => {
    const configs: Array<{ cfg: RoomConfig; wf: 'gaussian' | 'sine' | 'ricker'; freq: number }> = [
      {
        cfg: (() => {
          const r = makeShoeboxRoom('marble', 12, 6, 16);
          r.wallSplayDeg = 16;
          r.baffle.enabled = true;
          r.baffle.widthFrac = 0.45;
          r.treatments = { cornerBassTraps: true, ceilingCloud: false, qrdDiffuser: false };
          return r;
        })(),
        wf: 'sine',
        freq: 140,
      },
      {
        cfg: makeShoeboxRoom('concrete', 3.2, 2.5, 3.4),
        wf: 'ricker',
        freq: 220,
      },
      {
        cfg: makeShoeboxRoom('marble', 30, 14, 48),
        wf: 'gaussian',
        freq: 90,
      },
    ];

    for (const { cfg, wf, freq } of configs) {
      const solver = new Fdtd2DSolver(cfg, { maxGridDim: 56, courant: 0.64 });
      solver.setProbePosition(cfg.listener.x, cfg.listener.z);
      solver.setExcitation({
        waveform: wf,
        freqHz: freq,
        sources: [{ x: cfg.source.x, z: cfg.source.z, gain: 1.0 }],
      });
      solver.triggerExcitation(1.0);

      // Run 1,100 continuous explicit leapfrog steps
      solver.step(1100);

      const maxP = solver.getMaxAbsPressure();
      expect(Number.isFinite(maxP)).toBe(true);
      expect(maxP).toBeLessThan(25.0);

      for (let i = 0; i < solver.pCurr.length; i++) {
        expect(Number.isFinite(solver.pCurr[i])).toBe(true);
      }

      const probe = solver.getProbeSpectrum();
      expect(Number.isFinite(probe.peakFreqHz)).toBe(true);
      expect(Number.isFinite(probe.rmsPressure)).toBe(true);
      expect(probe.magnitudesDb.every((v) => Number.isFinite(v))).toBe(true);
    }
  });

  it('guards all acoustic, ISO 3382, HRTF, STI, CSD, and stereo correlation functions against NaN/Inf/degenerate inputs', () => {
    // 1. Sabine & Eyring NaN / negative / zero guards
    expect(Number.isFinite(computeSabineRT60(NaN, NaN, NaN))).toBe(true);
    expect(Number.isFinite(computeSabineRT60(-10, -5, -1))).toBe(true);
    expect(Number.isFinite(computeEyringRT60(NaN, NaN, NaN, NaN))).toBe(true);
    expect(Number.isFinite(computeEyringRT60(-5, 0, 1.5, -2))).toBe(true);

    // 2. Woodworth ITD & Binaural HRTF NaN/Inf guards
    expect(Number.isFinite(computeWoodworthITD(NaN, NaN, NaN))).toBe(true);
    const hrtfNan = computeBinauralHRTFCues(NaN, Infinity);
    expect(Number.isFinite(hrtfNan.itdSec)).toBe(true);
    expect(Number.isFinite(hrtfNan.leftGain)).toBe(true);
    expect(Number.isFinite(hrtfNan.rightGain)).toBe(true);
    expect(Number.isFinite(hrtfNan.pinnaNotchHz)).toBe(true);
    expect(Number.isFinite(hrtfNan.rearHighFactor)).toBe(true);

    // 3. Stereo correlation NaN/Inf tainted buffers & empty buffers
    const taintedL = new Float32Array([NaN, Infinity, -Infinity, 0.5, -0.5]);
    const taintedR = new Float32Array([0.2, NaN, 0.3, 0.5, -0.5]);
    const corrTainted = computeStereoCorrelation(taintedL, taintedR);
    expect(Number.isFinite(corrTainted.correlation)).toBe(true);
    expect(corrTainted.correlation).toBeGreaterThanOrEqual(-1);
    expect(corrTainted.correlation).toBeLessThanOrEqual(1);
    expect(Number.isFinite(corrTainted.stereoWidth)).toBe(true);
    expect(computeStereoCorrelation(new Float32Array(0), new Float32Array(0)).correlation).toBe(0);

    // 4. STI & Comb-Filter & CSD NaN / empty guards
    const stiBad = computeSpeechIntelligibility({
      eyringRT60: [NaN, -1, 0, Infinity, 0.5, 0.4],
      directEnergyAtListener: NaN,
      earlySupportEnergy: -5,
      diffuseEnergyPerBand: [NaN, 0, -1, Infinity, 0.1, 0.1],
      noiseCriterion: 'nc25',
    });
    expect(Number.isFinite(stiBad.sti) && stiBad.sti >= 0 && stiBad.sti <= 1).toBe(true);
    expect(Number.isFinite(stiBad.rasti) && stiBad.rasti >= 0 && stiBad.rasti <= 1).toBe(true);

    const tfEmpty = computeCombFilterTransferFunction([]);
    expect(tfEmpty.points.length).toBeGreaterThan(0);
    expect(Number.isFinite(tfEmpty.rippleDb)).toBe(true);

    const csdEmpty = computeCumulativeSpectralDecay({
      eyringRT60: [0.5, 0.5, 0.5, 0.5, 0.4, 0.3],
      eigenmodes: [],
      transferFunction: tfEmpty,
      bassTrapsActive: false,
    });
    expect(csdEmpty.slicesDb.every((row) => row.every((v) => Number.isFinite(v)))).toBe(true);

    // 5. Degenerate room: coincident source & listener + extreme NaN yaw + dome with 0 rise
    const degenerate = makeShoeboxRoom('concrete', 6, 3, 6);
    degenerate.source = { x: 0, y: 1.5, z: 0 };
    degenerate.listener = { x: 0, y: 1.5, z: 0 };
    degenerate.listenerYawDeg = NaN;
    degenerate.ceilingStyle = 'dome';
    degenerate.ceilingRise = 0;

    const simDeg = simulateRoomAcoustics(degenerate, { maxImageOrder: 2, stochasticRays: 12 });
    expect(Number.isFinite(simDeg.metrics.eyringMid)).toBe(true);
    expect(Number.isFinite(simDeg.metrics.clarityC80)).toBe(true);
    expect(Number.isFinite(simDeg.metrics.sti)).toBe(true);
    expect(Number.isFinite(simDeg.metrics.iso3382.iaccEarly)).toBe(true);
    expect(Number.isFinite(simDeg.metrics.directBinauralCues.itdSec)).toBe(true);
  });
});





