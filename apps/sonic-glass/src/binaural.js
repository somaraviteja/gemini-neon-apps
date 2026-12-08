/**
 * Real-Time Web Audio API Binaural Convolution Engine
 *
 * - Zero external audio files: synthesizes 4 rich dry musical stems procedurally in-browser:
 *   1. Cello Arpeggio (warm bowed Bach-style harmonic arpeggio)
 *   2. Percussion Rimshot / Clap Impulse (crisp transients for RT60 & flutter echo audition)
 *   3. Vocal Vowel Formant (resonant sung choral "Ah–Oo–Ee" formant sustain)
 *   4. Spatial Sweep (clean logarithmic frequency chirp + localization clicks)
 * - Dual-ConvolverNode smooth crossfading (zero clicks/pops when moving source, listener, or walls)
 * - Instant one-shot acoustic clap impulse audition through live stereo HRTF room IR
 */

import {
  decodeAudioFileBuffer,
  requestLiveMicrophone,
  computeBufferRmsPeak,
} from './audio-input.js';

export const AUDIO_STEMS = [
  { id: 'cello', name: 'Cello Arpeggio', desc: 'Warm bowed string harmonics' },
  { id: 'violin', name: 'Violin / Harmonic', desc: 'Soaring upper string melody' },
  { id: 'percussion', name: 'Rimshot / Clap', desc: 'Crisp transients for decay & flutter' },
  { id: 'vocal', name: 'Vocal Formants', desc: 'Choral vowel resonance' },
  { id: 'brass', name: 'Brass / Horn', desc: 'Warm French horn & brass fifths' },
  { id: 'bass', name: 'Bass / Timpani', desc: 'Deep orchestral bass & timpani' },
  { id: 'sweep', name: 'Spatial Sweep', desc: 'Log chirp & localization pulses' },
];

/**
 * Simple 2-pole resonant bandpass filter helper for procedural dry stem synthesis.
 */
function applyResonantBandpass(input, sampleRate, freqHz, q) {
  const N = input.length;
  const out = new Float32Array(N);
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const b0 = alpha;
  const b1 = 0;
  const b2 = -alpha;
  const a0 = 1 + alpha;
  const a1 = -2 * Math.cos(w0);
  const a2 = 1 - alpha;

  const nb0 = b0 / a0;
  const nb1 = b1 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < N; i++) {
    const x0 = input[i];
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    out[i] = y0;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
  }
  return out;
}

/**
 * Synthesize dry Cello Arpeggio stem (4.0 seconds loop, Bach Suite-inspired D minor / F major cadence).
 */
function synthCelloStem(sampleRate) {
  const duration = 4.0;
  const N = Math.floor(duration * sampleRate);
  const buf = new Float32Array(N);

  // D2, A2, F3, E3, F3, A2, D3, A2 (8 musical eighth notes at 120 BPM)
  const notes = [146.83, 220.0, 349.23, 329.63, 349.23, 220.0, 293.66, 220.0];
  const noteDur = duration / notes.length;

  let phase = 0;
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    const nIdx = Math.min(notes.length - 1, Math.floor(t / noteDur));
    const localT = t - nIdx * noteDur;
    const f0 = notes[nIdx];

    // Natural expressive bow vibrato (5.2 Hz, slight onset delay)
    const vibDepth = Math.min(1, localT / 0.16) * 0.0045;
    const freq = f0 * (1 + vibDepth * Math.sin(2 * Math.PI * 5.2 * t));
    phase += (2 * Math.PI * freq) / sampleRate;

    // Bowed string additive harmonic spectrum (warm cello body roll-off)
    let s =
      1.0 * Math.sin(phase) +
      0.62 * Math.sin(2 * phase + 0.3) +
      0.38 * Math.sin(3 * phase + 0.7) +
      0.24 * Math.sin(4 * phase + 1.1) +
      0.14 * Math.sin(5 * phase + 0.4) +
      0.08 * Math.sin(6 * phase + 1.6) +
      0.04 * Math.sin(7 * phase);

    // Smooth bow attack & decay envelope
    const attack = Math.min(1, localT / 0.055);
    const release = localT > noteDur - 0.09 ? Math.max(0, (noteDur - localT) / 0.09) : 1;
    const sustainDecay = Math.exp(-localT * 1.4);
    buf[i] = s * attack * release * (0.45 + 0.55 * sustainDecay) * 0.24;
  }

  // Gentle wood-body resonance filter (~260Hz + 580Hz warm shelf)
  const body1 = applyResonantBandpass(buf, sampleRate, 260, 2.2);
  const body2 = applyResonantBandpass(buf, sampleRate, 620, 2.5);
  for (let i = 0; i < N; i++) {
    buf[i] = Math.tanh((buf[i] * 0.72 + body1[i] * 0.42 + body2[i] * 0.28) * 1.15) * 0.65;
  }
  return buf;
}

/**
 * Synthesize dry Percussion Rimshot & Acoustic Handclap Impulse stem (2.4 seconds loop).
 * Ideal for hearing crisp RT60 decay tails and parallel-wall flutter echoes!
 */
function synthPercussionStem(sampleRate) {
  const duration = 2.4;
  const N = Math.floor(duration * sampleRate);
  const buf = new Float32Array(N);

  // Hit schedule (seconds): Rimshot, quiet wood click, Acoustic Handclap, pause for full room tail!
  const hits = [
    { t: 0.05, kind: 'rimshot', amp: 0.95 },
    { t: 0.65, kind: 'wood', amp: 0.65 },
    { t: 1.25, kind: 'clap', amp: 0.92 },
  ];

  let seed = 4219;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };

  for (const hit of hits) {
    const start = Math.floor(hit.t * sampleRate);
    if (hit.kind === 'rimshot') {
      const len = Math.floor(0.085 * sampleRate);
      for (let i = 0; i < len && start + i < N; i++) {
        const dt = i / sampleRate;
        const click = Math.sin(2 * Math.PI * 1680 * dt) * Math.exp(-dt * 120);
        const body = Math.sin(2 * Math.PI * 410 * dt) * Math.exp(-dt * 52);
        const noise = rand() * Math.exp(-dt * 150) * 0.55;
        buf[start + i] += hit.amp * (click * 0.55 + body * 0.45 + noise) * 0.85;
      }
    } else if (hit.kind === 'wood') {
      const len = Math.floor(0.045 * sampleRate);
      for (let i = 0; i < len && start + i < N; i++) {
        const dt = i / sampleRate;
        const tone = (Math.sin(2 * Math.PI * 980 * dt) + 0.5 * Math.sin(2 * Math.PI * 2450 * dt)) * Math.exp(-dt * 110);
        buf[start + i] += hit.amp * tone * 0.65;
      }
    } else if (hit.kind === 'clap') {
      // Multi-burst dry acoustic handclap (3 micro-transients spaced 9ms apart)
      const bursts = [0, 0.008, 0.017, 0.025];
      const temp = new Float32Array(Math.floor(0.11 * sampleRate));
      for (let b = 0; b < bursts.length; b++) {
        const bStart = Math.floor(bursts[b] * sampleRate);
        const decay = b === bursts.length - 1 ? 65 : 220;
        for (let i = 0; i < temp.length - bStart; i++) {
          const dt = i / sampleRate;
          temp[bStart + i] += rand() * Math.exp(-dt * decay) * (b === bursts.length - 1 ? 0.9 : 0.65);
        }
      }
      const filtered = applyResonantBandpass(temp, sampleRate, 1350, 1.35);
      for (let i = 0; i < filtered.length && start + i < N; i++) {
        buf[start + i] += hit.amp * filtered[i] * 1.45;
      }
    }
  }

  for (let i = 0; i < N; i++) {
    buf[i] = Math.max(-0.92, Math.min(0.92, buf[i]));
  }
  return buf;
}

/**
 * Synthesize dry Vocal Vowel Formant stem (4.0s loop: sustained choral "Ah" -> "Oo" -> "Ee").
 */
function synthVocalStem(sampleRate) {
  const duration = 4.0;
  const N = Math.floor(duration * sampleRate);
  const glottal = new Float32Array(N);

  // Sung tenor/alto melodic phrase (G3 -> A3 -> B3 -> G3)
  const f0s = [196.0, 220.0, 246.94, 196.0];
  let phase = 0;
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    const seg = Math.min(3, Math.floor(t));
    const localT = t - seg;
    const freq = f0s[seg] * (1 + 0.006 * Math.sin(2 * Math.PI * 5.6 * t));
    phase += (2 * Math.PI * freq) / sampleRate;

    // Band-limited sawtooth-like glottal pulse train
    let g = 0;
    for (let h = 1; h <= 14; h++) {
      g += Math.sin(h * phase) / (h * Math.pow(h, 0.25));
    }
    const env = Math.min(1, localT / 0.14) * Math.min(1, (1.0 - localT) / 0.16);
    glottal[i] = g * env * 0.28;
  }

  // Vowel formant filters: "Ah" (730, 1090, 2440 Hz) blended with warm "Oo" (380, 870, 2240 Hz)
  const f1 = applyResonantBandpass(glottal, sampleRate, 620, 5.5);
  const f2 = applyResonantBandpass(glottal, sampleRate, 1140, 7.0);
  const f3 = applyResonantBandpass(glottal, sampleRate, 2520, 8.5);

  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    out[i] = Math.tanh((f1[i] * 1.15 + f2[i] * 0.78 + f3[i] * 0.32) * 1.4) * 0.65;
  }
  return out;
}

/**
 * Synthesize dry Spatial Sweep & Broadband Pinna Calibration stem (3.2s loop).
 * Spans 120 Hz -> 13.5 kHz so KEMAR concha (4 kHz) and elevation pinna notches (6.5-14 kHz) are vividly audible.
 */
function synthSweepStem(sampleRate) {
  const duration = 3.2;
  const N = Math.floor(duration * sampleRate);
  const buf = new Float32Array(N);

  // 0.0-1.45s: smooth logarithmic sine sweep from 120 Hz to 13500 Hz
  const sweepDur = 1.45;
  const fStart = 120;
  const fEnd = Math.min(13500, sampleRate * 0.42);
  const k = Math.log(fEnd / fStart) / sweepDur;
  const sweepN = Math.floor(sweepDur * sampleRate);

  for (let i = 0; i < sweepN; i++) {
    const t = i / sampleRate;
    const phase = (2 * Math.PI * fStart * (Math.exp(k * t) - 1)) / k;
    const env = Math.min(1, t / 0.06) * Math.min(1, (sweepDur - t) / 0.08);
    // Gentle high-frequency rolloff so 10-13.5 kHz stays comfortable on headphones
    const hfTame = 1 / (1 + 0.35 * (t / sweepDur));
    buf[i] = Math.sin(phase) * env * hfTame * 0.34;
  }

  // Two crisp broadband localization bursts at 1.90s and 2.52s (rich 3-14 kHz cues for elevation pinna notches)
  let seed = 73913;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };
  for (const t0 of [1.9, 2.52]) {
    const idx = Math.floor(t0 * sampleRate);
    const len = Math.floor(0.032 * sampleRate);
    for (let i = 0; i < len && idx + i < N; i++) {
      const dt = i / sampleRate;
      const env = Math.min(1, dt / 0.0012) * Math.exp(-dt * 145);
      const click = Math.sin(2 * Math.PI * 1600 * dt) * 0.32 + rand() * 0.68;
      buf[idx + i] += click * env * 0.65;
    }
  }
  return buf;
}

/**
 * Synthesize a single dry acoustic handclap for one-shot "Audition Clap" button.
 */
function synthSingleClap(sampleRate) {
  const N = Math.floor(0.08 * sampleRate);
  const temp = new Float32Array(N);
  let seed = 91827;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };
  for (const offset of [0, 0.007, 0.014]) {
    const s = Math.floor(offset * sampleRate);
    for (let i = 0; i < N - s; i++) {
      const dt = i / sampleRate;
      temp[s + i] += rand() * Math.exp(-dt * 115);
    }
  }
  const bp = applyResonantBandpass(temp, sampleRate, 1450, 1.3);
  for (let i = 0; i < N; i++) {
    // Blend crisp high-frequency slap air so KEMAR pinna cues stand out on clap audition
    const s = bp[i] * 1.48 + temp[i] * 0.24;
    bp[i] = Math.max(-0.9, Math.min(0.9, s));
  }
  return bp;
}

/**
 * Synthesize dry Violin / Harmonic stem (4.0s loop in D minor / F major @ 120 BPM,
 * harmonizing cleanly with Cello Arpeggio for live String Quartet & Chamber Ensemble mixing).
 */
function synthViolinStem(sampleRate) {
  const duration = 4.0;
  const N = Math.floor(duration * sampleRate);
  const buf = new Float32Array(N);

  // Expressive upper string melodic line: A4, F4, G4, A4, C5, Bb4, A4, F4
  const notes = [440.0, 349.23, 392.0, 440.0, 523.25, 466.16, 440.0, 349.23];
  const noteDur = duration / notes.length;

  let phase = 0;
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    const nIdx = Math.min(notes.length - 1, Math.floor(t / noteDur));
    const localT = t - nIdx * noteDur;
    const f0 = notes[nIdx];

    // Expressive lyrical violin vibrato (5.8 Hz)
    const vibDepth = Math.min(1, localT / 0.14) * 0.0062;
    const freq = f0 * (1 + vibDepth * Math.sin(2 * Math.PI * 5.8 * t));
    phase += (2 * Math.PI * freq) / sampleRate;

    // Bright bowed violin harmonic series (rich 2nd..9th overtones)
    const s =
      1.0 * Math.sin(phase) +
      0.74 * Math.sin(2 * phase + 0.25) +
      0.52 * Math.sin(3 * phase + 0.6) +
      0.36 * Math.sin(4 * phase + 1.0) +
      0.24 * Math.sin(5 * phase + 0.3) +
      0.16 * Math.sin(6 * phase + 1.4) +
      0.1 * Math.sin(7 * phase + 0.8) +
      0.06 * Math.sin(8 * phase);

    const attack = Math.min(1, localT / 0.065);
    const release = localT > noteDur - 0.08 ? Math.max(0, (noteDur - localT) / 0.08) : 1;
    const bowSwell = 0.65 + 0.35 * Math.sin(Math.min(1, localT / noteDur) * Math.PI);
    buf[i] = s * attack * release * bowSwell * 0.17;
  }

  // Classic violin spruce-body & singer's bridge formant (~520 Hz + 2650 Hz)
  const body = applyResonantBandpass(buf, sampleRate, 520, 2.4);
  const bridge = applyResonantBandpass(buf, sampleRate, 2650, 2.8);
  for (let i = 0; i < N; i++) {
    buf[i] = Math.tanh((buf[i] * 0.68 + body[i] * 0.35 + bridge[i] * 0.42) * 1.1) * 0.6;
  }
  return buf;
}

/**
 * Synthesize dry Brass / French Horn stem (4.0s loop: warm D-minor / F-major horn swells).
 */
function synthBrassStem(sampleRate) {
  const duration = 4.0;
  const N = Math.floor(duration * sampleRate);
  const buf = new Float32Array(N);

  // Two-beat brass harmonic pads: D3 -> A3 -> F3 -> A3
  const notes = [146.83, 220.0, 174.61, 220.0];
  const noteDur = duration / notes.length;

  let phase = 0;
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    const nIdx = Math.min(notes.length - 1, Math.floor(t / noteDur));
    const localT = t - nIdx * noteDur;
    const f0 = notes[nIdx];
    const freq = f0 * (1 + 0.0028 * Math.sin(2 * Math.PI * 4.5 * t));
    phase += (2 * Math.PI * freq) / sampleRate;

    // Brass dynamic flare: upper harmonics bloom smoothly during the middle of each note
    const flare = Math.sin(Math.min(1, localT / noteDur) * Math.PI);
    const s =
      1.0 * Math.sin(phase) +
      (0.75 + 0.25 * flare) * Math.sin(2 * phase + 0.15) +
      (0.45 + 0.35 * flare) * Math.sin(3 * phase + 0.4) +
      (0.22 + 0.3 * flare) * Math.sin(4 * phase + 0.9) +
      (0.1 + 0.22 * flare) * Math.sin(5 * phase + 1.2) +
      (0.05 + 0.14 * flare) * Math.sin(6 * phase);

    const attack = Math.min(1, localT / 0.11);
    const release = localT > noteDur - 0.14 ? Math.max(0, (noteDur - localT) / 0.14) : 1;
    buf[i] = s * attack * release * 0.19;
  }

  const bell = applyResonantBandpass(buf, sampleRate, 780, 1.9);
  for (let i = 0; i < N; i++) {
    buf[i] = Math.tanh((buf[i] * 0.72 + bell[i] * 0.5) * 1.15) * 0.62;
  }
  return buf;
}

/**
 * Synthesize dry Bass / Timpani stem (4.0s loop: resonant orchestral contrabass & tuned timpani).
 */
function synthBassTimpaniStem(sampleRate) {
  const duration = 4.0;
  const N = Math.floor(duration * sampleRate);
  const buf = new Float32Array(N);

  // Tuned timpani & contrabass anchor hits on D2 (73.42 Hz), A1 (55 Hz -> 110 Hz), F2 (87.31 Hz), A2 (110 Hz)
  const hits = [
    { t: 0.0, f0: 73.42, amp: 0.95 },
    { t: 1.0, f0: 110.0, amp: 0.82 },
    { t: 2.0, f0: 87.31, amp: 0.9 },
    { t: 3.0, f0: 110.0, amp: 0.85 },
    { t: 3.5, f0: 82.41, amp: 0.68 },
  ];

  for (const h of hits) {
    const start = Math.floor(h.t * sampleRate);
    const len = Math.floor(0.95 * sampleRate);
    for (let i = 0; i < len && start + i < N; i++) {
      const dt = i / sampleRate;
      const pitchBend = 1 + 0.045 * Math.exp(-dt * 28);
      const w = 2 * Math.PI * h.f0 * pitchBend * dt;
      // Kettle-drum preferred membrane overtones (1.0, 1.5, 2.0, 2.42) + soft felt mallet attack
      const env = Math.min(1, dt / 0.008) * Math.exp(-dt * 3.4);
      const mallet = Math.sin(2 * Math.PI * 220 * dt) * Math.exp(-dt * 42) * 0.35;
      const tone =
        1.0 * Math.sin(w) +
        0.48 * Math.sin(1.5 * w) * Math.exp(-dt * 4.5) +
        0.32 * Math.sin(2.0 * w) * Math.exp(-dt * 6.0) +
        0.14 * Math.sin(2.42 * w) * Math.exp(-dt * 9.0);
      buf[start + i] += h.amp * (tone * env * 0.42 + mallet * 0.25);
    }
  }

  for (let i = 0; i < N; i++) {
    buf[i] = Math.tanh(buf[i] * 1.15) * 0.72;
  }
  return buf;
}

export class BinauralEngine {
  constructor() {
    this.ctx = null;
    this.isPlaying = false;
    this.currentStemId = 'cello';
    this.inputMode = 'stem'; // 'stem' | 'custom' | 'mic'
    this.wetMix = 0.78;
    this.masterVolume = 0.75;
    this.hrtfMode = 'kemar';
    this.sourceElevationDeg = 0;

    this.stemBuffers = {};
    this.clapBuffer = null;

    // M12: Custom uploaded/dropped audio track & Live Microphone state
    this.customTrack = null;
    this.micActive = false;
    this.micMonitorMuted = false;
    this.micDeviceLabel = '';
    this.micStream = null;
    this.micSourceNode = null;
    this.micHighpass = null;
    this.micInputGain = null;

    // Web Audio nodes
    this.sourceNode = null;
    this.inputBus = null;
    this.inputAnalyser = null;
    this.dryGain = null;
    this.wetGain = null;
    this.safetyLimiter = null;
    this.masterGain = null;
    this.monitorGain = null;
    this.analyser = null;

    // Reusable metering scratch arrays
    this._inputFloatBuf = null;
    this._inputByteBuf = null;
    this._outByteBuf = null;

    // Dual convolver ping-pong for zero-click room IR & direct KEMAR HRIR updates
    this.convA = null;
    this.convB = null;
    this.convGainA = null;
    this.convGainB = null;
    this.dryConvA = null;
    this.dryConvB = null;
    this.dryConvGainA = null;
    this.dryConvGainB = null;
    this.activeSlot = 'A';

    this.pendingIR = null;

    // M13: Multi-Source Ensemble Binaural Spatial Mixer (up to 6 simultaneous KEMAR 3D convolver strips)
    this.ensembleMode = false;
    this.ensembleSources = [];
    this.ensembleIRMap = new Map();
    this._ensembleChannels = [];
    this._ensembleUnitBuf = null;
  }

  _ensureContext() {
    if (this.ctx) return true;
    const AudioCtx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AudioCtx) return false;

    this.ctx = new AudioCtx();
    const sr = this.ctx.sampleRate;

    // Build dry audio stems procedurally
    const makeBuf = (arr) => {
      const ab = this.ctx.createBuffer(1, arr.length, sr);
      ab.getChannelData(0).set(arr);
      return ab;
    };

    this.stemBuffers = {
      cello: makeBuf(synthCelloStem(sr)),
      violin: makeBuf(synthViolinStem(sr)),
      percussion: makeBuf(synthPercussionStem(sr)),
      vocal: makeBuf(synthVocalStem(sr)),
      brass: makeBuf(synthBrassStem(sr)),
      bass: makeBuf(synthBassTimpaniStem(sr)),
      sweep: makeBuf(synthSweepStem(sr)),
    };
    this.clapBuffer = makeBuf(synthSingleClap(sr));

    // If a custom track was decoded prior to AudioContext creation, materialize its AudioBuffer now
    if (this.customTrack && this.customTrack.mono && !this.customTrack.audioBuffer) {
      this.customTrack.audioBuffer = this._buildMonoAudioBuffer(
        this.customTrack.mono,
        this.customTrack.sampleRate || sr,
        sr
      );
    }

    // Routing graph (both direct dry path & full room IR are binaurally spatialized with zero-click crossfading):
    // source -> inputBus -> inputAnalyser (pre-convolver input RMS/peak meter & voice FDTD feed)
    //        -> dryConvA/B -> dryConvGainA/B -> dryGain -> safetyLimiter -> masterGain -> monitorGain -> analyser -> destination
    //        -> convA/B    -> convGainA/B    -> wetGain -> safetyLimiter
    this.inputBus = this.ctx.createGain();
    this.inputBus.gain.value = 1.0;

    this.inputAnalyser = this.ctx.createAnalyser();
    this.inputAnalyser.fftSize = 256;
    this.inputAnalyser.smoothingTimeConstant = 0.6;
    this._inputFloatBuf = new Float32Array(this.inputAnalyser.fftSize);
    this._inputByteBuf = new Uint8Array(this.inputAnalyser.fftSize);

    this.dryGain = this.ctx.createGain();
    this.wetGain = this.ctx.createGain();

    // Soft limiter / acoustic feedback safety guard
    this.safetyLimiter = typeof this.ctx.createDynamicsCompressor === 'function'
      ? this.ctx.createDynamicsCompressor()
      : null;

    this.masterGain = this.ctx.createGain();
    this.monitorGain = this.ctx.createGain();
    this.monitorGain.gain.value = 1.0;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;
    this._outByteBuf = new Uint8Array(this.analyser.frequencyBinCount);

    this.convA = this.ctx.createConvolver();
    this.convB = this.ctx.createConvolver();
    this.convA.normalize = false;
    this.convB.normalize = false;

    this.convGainA = this.ctx.createGain();
    this.convGainB = this.ctx.createGain();
    this.convGainA.gain.value = 1.0;
    this.convGainB.gain.value = 0.0;

    this.dryConvA = this.ctx.createConvolver();
    this.dryConvB = this.ctx.createConvolver();
    this.dryConvA.normalize = false;
    this.dryConvB.normalize = false;

    this.dryConvGainA = this.ctx.createGain();
    this.dryConvGainB = this.ctx.createGain();
    this.dryConvGainA.gain.value = 1.0;
    this.dryConvGainB.gain.value = 0.0;

    // Default unit stereo impulse for dry convolvers until first IR loads
    const unitBuf = this.ctx.createBuffer(2, 16, sr);
    unitBuf.getChannelData(0)[0] = 1.0;
    unitBuf.getChannelData(1)[0] = 1.0;
    this.dryConvA.buffer = unitBuf;
    this.dryConvB.buffer = unitBuf;

    this.inputBus.connect(this.inputAnalyser);

    this.inputBus.connect(this.dryConvA);
    this.inputBus.connect(this.dryConvB);
    this.dryConvA.connect(this.dryConvGainA);
    this.dryConvB.connect(this.dryConvGainB);
    this.dryConvGainA.connect(this.dryGain);
    this.dryConvGainB.connect(this.dryGain);

    this.inputBus.connect(this.convA);
    this.inputBus.connect(this.convB);
    this.convA.connect(this.convGainA);
    this.convB.connect(this.convGainB);
    this.convGainA.connect(this.wetGain);
    this.convGainB.connect(this.wetGain);

    if (this.safetyLimiter) {
      this.dryGain.connect(this.safetyLimiter);
      this.wetGain.connect(this.safetyLimiter);
      this.safetyLimiter.connect(this.masterGain);
    } else {
      this.dryGain.connect(this.masterGain);
      this.wetGain.connect(this.masterGain);
    }
    this.masterGain.connect(this.monitorGain);
    this.monitorGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    this._applySafetyLimiterProfile(false);
    this._applyMix();

    if (this.pendingIR) {
      this.updateImpulseResponse(this.pendingIR);
    }
    return true;
  }

  _buildMonoAudioBuffer(monoSrc, srcRate, targetRate) {
    let mono = monoSrc;
    const srcLen = monoSrc.length;
    if (srcRate && targetRate && Math.abs(srcRate - targetRate) > 1e-6) {
      const newLen = Math.max(16, Math.round((srcLen * targetRate) / srcRate));
      const resampled = new Float32Array(newLen);
      const ratio = srcRate / targetRate;
      const last = srcLen - 1;
      for (let i = 0; i < newLen; i++) {
        const pos = i * ratio;
        const i0 = Math.min(last, Math.floor(pos));
        const i1 = Math.min(last, i0 + 1);
        const f = pos - i0;
        resampled[i] = monoSrc[i0] + (monoSrc[i1] - monoSrc[i0]) * f;
      }
      mono = resampled;
    }
    const ab = this.ctx.createBuffer(1, mono.length, targetRate);
    ab.getChannelData(0).set(mono);
    return ab;
  }

  _buildStereoAudioBuffer(leftSrc, rightSrc, srcRate, targetRate, minLen = 16) {
    let left = leftSrc;
    let right = rightSrc;
    const srcLen = leftSrc.length;

    if (srcRate !== targetRate) {
      const newLen = Math.max(minLen, Math.floor((srcLen * targetRate) / srcRate));
      const rL = new Float32Array(newLen);
      const rR = new Float32Array(newLen);
      const ratio = srcLen / newLen;
      for (let i = 0; i < newLen; i++) {
        const pos = i * ratio;
        const i0 = Math.min(srcLen - 1, Math.floor(pos));
        const i1 = Math.min(srcLen - 1, i0 + 1);
        const f = pos - i0;
        rL[i] = left[i0] * (1 - f) + left[i1] * f;
        rR[i] = right[i0] * (1 - f) + right[i1] * f;
      }
      left = rL;
      right = rR;
    }

    const audioBuf = this.ctx.createBuffer(2, left.length, targetRate);
    audioBuf.getChannelData(0).set(left);
    audioBuf.getChannelData(1).set(right);
    return audioBuf;
  }

  _applySafetyLimiterProfile(micMode) {
    if (!this.ctx || !this.safetyLimiter) return;
    const now = this.ctx.currentTime;
    if (micMode) {
      // Strict echo-safe soft limiter for live microphone monitoring
      this.safetyLimiter.threshold.setTargetAtTime(-14, now, 0.01);
      this.safetyLimiter.knee.setTargetAtTime(10, now, 0.01);
      this.safetyLimiter.ratio.setTargetAtTime(14, now, 0.01);
      this.safetyLimiter.attack.setTargetAtTime(0.002, now, 0.01);
      this.safetyLimiter.release.setTargetAtTime(0.12, now, 0.01);
    } else {
      // Gentle master headroom guard for stems & custom WAV playback
      this.safetyLimiter.threshold.setTargetAtTime(-4, now, 0.02);
      this.safetyLimiter.knee.setTargetAtTime(12, now, 0.02);
      this.safetyLimiter.ratio.setTargetAtTime(4, now, 0.02);
      this.safetyLimiter.attack.setTargetAtTime(0.005, now, 0.02);
      this.safetyLimiter.release.setTargetAtTime(0.15, now, 0.02);
    }
  }

  _applyMix() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    // Equal-power wet/dry blend with slight makeup gain for rich convolution presence
    const dry = Math.cos(this.wetMix * Math.PI * 0.5) * 0.65;
    const wet = Math.sin(this.wetMix * Math.PI * 0.5) * 1.45;
    this.dryGain.gain.setTargetAtTime(dry, now, 0.03);
    this.wetGain.gain.setTargetAtTime(wet, now, 0.03);
    const volScale = this.micActive ? this.masterVolume * 0.78 : this.masterVolume;
    this.masterGain.gain.setTargetAtTime(volScale, now, 0.03);
    if (this.monitorGain) {
      const monitorTarget = this.micActive && this.micMonitorMuted ? 0.0 : 1.0;
      this.monitorGain.gain.setTargetAtTime(monitorTarget, now, 0.02);
    }
  }

  setWetMix(mix) {
    this.wetMix = Math.max(0, Math.min(1, mix));
    this._applyMix();
  }

  setMasterVolume(vol) {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    this._applyMix();
  }

  setMicMonitorMuted(muted) {
    this.micMonitorMuted = Boolean(muted);
    this._applyMix();
    return this.micMonitorMuted;
  }

  /**
   * Load stereo Float32Array room IR + direct-path KEMAR/Simple HRIR into inactive convolvers
   * and crossfade smoothly over 110ms (zero clicks when moving source, listener, or elevation).
   */
  updateImpulseResponse(irData) {
    this.pendingIR = irData;
    if (irData) {
      if (irData.hrtfMode) this.hrtfMode = irData.hrtfMode;
      if (typeof irData.sourceElevationDeg === 'number') {
        this.sourceElevationDeg = irData.sourceElevationDeg;
      }
    }
    if (!this.ctx || !irData || !irData.left || !irData.right) return;

    const targetRate = this.ctx.sampleRate;
    const srcRate = irData.sampleRate || 44100;

    const roomBuf = this._buildStereoAudioBuffer(irData.left, irData.right, srcRate, targetRate, 512);

    let dryBuf;
    if (irData.directHrir && irData.directHrir.left && irData.directHrir.right) {
      dryBuf = this._buildStereoAudioBuffer(
        irData.directHrir.left,
        irData.directHrir.right,
        irData.directHrir.sampleRate || srcRate,
        targetRate,
        32
      );
    } else {
      dryBuf = this.ctx.createBuffer(2, 16, targetRate);
      dryBuf.getChannelData(0)[0] = 1.0;
      dryBuf.getChannelData(1)[0] = 1.0;
    }

    const now = this.ctx.currentTime;
    const fadeSec = 0.11;

    if (this.activeSlot === 'A') {
      this.convB.buffer = roomBuf;
      this.dryConvB.buffer = dryBuf;
      this.convGainA.gain.cancelScheduledValues(now);
      this.convGainB.gain.cancelScheduledValues(now);
      this.dryConvGainA.gain.cancelScheduledValues(now);
      this.dryConvGainB.gain.cancelScheduledValues(now);
      this.convGainA.gain.setValueAtTime(this.convGainA.gain.value, now);
      this.convGainB.gain.setValueAtTime(this.convGainB.gain.value, now);
      this.dryConvGainA.gain.setValueAtTime(this.dryConvGainA.gain.value, now);
      this.dryConvGainB.gain.setValueAtTime(this.dryConvGainB.gain.value, now);
      this.convGainA.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      this.convGainB.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      this.dryConvGainA.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      this.dryConvGainB.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      this.activeSlot = 'B';
    } else {
      this.convA.buffer = roomBuf;
      this.dryConvA.buffer = dryBuf;
      this.convGainA.gain.cancelScheduledValues(now);
      this.convGainB.gain.cancelScheduledValues(now);
      this.dryConvGainA.gain.cancelScheduledValues(now);
      this.dryConvGainB.gain.cancelScheduledValues(now);
      this.convGainA.gain.setValueAtTime(this.convGainA.gain.value, now);
      this.convGainB.gain.setValueAtTime(this.convGainB.gain.value, now);
      this.dryConvGainA.gain.setValueAtTime(this.dryConvGainA.gain.value, now);
      this.dryConvGainB.gain.setValueAtTime(this.dryConvGainB.gain.value, now);
      this.convGainB.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      this.convGainA.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      this.dryConvGainB.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      this.dryConvGainA.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      this.activeSlot = 'A';
    }
  }

  /**
   * Decode and load a custom WAV/MP3/OGG/FLAC/M4A file for loop audition through the room convolver.
   */
  async loadCustomFile(arrayBuffer, filename = 'custom.wav', options = {}) {
    const autoPlay = options.autoPlay !== false;
    const hasCtx = this._ensureContext();
    if (hasCtx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch (_) {
        // Ignore resume failure if not inside user gesture
      }
    }

    try {
      const targetRate = this.ctx ? this.ctx.sampleRate : 44100;
      const decoded = await decodeAudioFileBuffer(arrayBuffer, filename, this.ctx, {
        targetSampleRate: targetRate,
        normalizePeak: 0.9,
        sparklineBins: 64,
      });

      const audioBuffer = this.ctx
        ? this._buildMonoAudioBuffer(decoded.mono, decoded.sampleRate, this.ctx.sampleRate)
        : null;

      this.customTrack = {
        ...decoded,
        audioBuffer,
      };

      if (this.micActive) {
        this.stopMicrophone();
      }
      this.inputMode = 'custom';
      this.ensembleMode = false;

      if (autoPlay && this.ctx) {
        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }
        this._startActiveBufferLoop();
        this.isPlaying = true;
      }

      return { ok: true, track: this.customTrack };
    } catch (err) {
      return {
        ok: false,
        message: (err && err.message) || `Could not decode audio file "${filename}".`,
      };
    }
  }

  clearCustomTrack() {
    this.customTrack = null;
    if (this.inputMode === 'custom') {
      this.inputMode = 'stem';
      this.ensembleMode = this.ensembleSources.length > 1 && !this.micActive;
      if (this.isPlaying && this.ctx && !this.micActive) {
        if (this.ensembleMode) {
          this._startEnsembleLoops();
        } else {
          this._startActiveBufferLoop();
        }
      }
    }
  }

  /**
   * Start live microphone audition through KEMAR 3D binaural convolver with soft limiter guard.
   * Never throws or logs console errors when microphone is unavailable/denied/headless.
   */
  async startMicrophone() {
    if (this.micActive) {
      return { ok: true, deviceLabel: this.micDeviceLabel };
    }

    const req = await requestLiveMicrophone();
    if (!req.ok) {
      return req;
    }

    if (!this._ensureContext()) {
      try {
        req.stream.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      return {
        ok: false,
        code: 'unsupported',
        message: 'Web Audio API is unavailable in this environment.',
      };
    }

    try {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }

      // Stop any looping stem, ensemble, or custom buffer source
      this._stopBufferSource();
      this.ensembleMode = false;

      const micSource = this.ctx.createMediaStreamSource(req.stream);
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 80;
      hp.Q.value = 0.707;

      const micGain = this.ctx.createGain();
      micGain.gain.value = 0.92;

      micSource.connect(hp);
      hp.connect(micGain);
      micGain.connect(this.inputBus);

      this.micStream = req.stream;
      this.micSourceNode = micSource;
      this.micHighpass = hp;
      this.micInputGain = micGain;
      this.micDeviceLabel = req.deviceLabel || 'Live Microphone';
      this.micActive = true;
      this.inputMode = 'mic';
      this.isPlaying = true;

      this._applySafetyLimiterProfile(true);
      this._applyMix();

      return { ok: true, deviceLabel: this.micDeviceLabel };
    } catch (_) {
      try {
        req.stream.getTracks().forEach((t) => t.stop());
      } catch (__) {}
      this.stopMicrophone();
      return {
        ok: false,
        code: 'error',
        message: 'Live microphone routing failed — drop a local WAV/MP3 file or audition built-in stems.',
      };
    }
  }

  stopMicrophone() {
    if (this.micSourceNode) {
      try { this.micSourceNode.disconnect(); } catch (_) {}
      this.micSourceNode = null;
    }
    if (this.micHighpass) {
      try { this.micHighpass.disconnect(); } catch (_) {}
      this.micHighpass = null;
    }
    if (this.micInputGain) {
      try { this.micInputGain.disconnect(); } catch (_) {}
      this.micInputGain = null;
    }
    if (this.micStream) {
      try {
        this.micStream.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      this.micStream = null;
    }

    const wasMic = this.micActive;
    this.micActive = false;
    this.micDeviceLabel = '';
    if (this.inputMode === 'mic') {
      this.inputMode = this.customTrack ? 'custom' : 'stem';
      this.isPlaying = false;
    }
    if (wasMic) {
      this._applySafetyLimiterProfile(false);
      this._applyMix();
    }
  }

  async toggleMicrophone() {
    if (this.micActive) {
      this.stopMicrophone();
      return { ok: true, active: false };
    }
    const res = await this.startMicrophone();
    return { ...res, active: Boolean(res.ok) };
  }

  _stopBufferSource() {
    if (this.sourceNode) {
      try {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch (_) {
        // already stopped
      }
      this.sourceNode = null;
    }
    this._stopEnsembleLoops();
  }

  _ensureEnsembleChannels(count) {
    if (!this.ctx) return;
    const needed = Math.min(6, Math.max(0, count));
    if (!this._ensembleUnitBuf) {
      const unit = this.ctx.createBuffer(2, 16, this.ctx.sampleRate);
      unit.getChannelData(0)[0] = 1.0;
      unit.getChannelData(1)[0] = 1.0;
      this._ensembleUnitBuf = unit;
    }

    while (this._ensembleChannels.length < needed) {
      const gainNode = this.ctx.createGain();
      gainNode.gain.value = 0.0;

      const dryConvA = this.ctx.createConvolver();
      const dryConvB = this.ctx.createConvolver();
      dryConvA.normalize = false;
      dryConvB.normalize = false;
      dryConvA.buffer = this._ensembleUnitBuf;
      dryConvB.buffer = this._ensembleUnitBuf;

      const dryGainA = this.ctx.createGain();
      const dryGainB = this.ctx.createGain();
      dryGainA.gain.value = 1.0;
      dryGainB.gain.value = 0.0;

      const wetConvA = this.ctx.createConvolver();
      const wetConvB = this.ctx.createConvolver();
      wetConvA.normalize = false;
      wetConvB.normalize = false;
      wetConvA.buffer = this._ensembleUnitBuf;
      wetConvB.buffer = this._ensembleUnitBuf;

      const wetGainA = this.ctx.createGain();
      const wetGainB = this.ctx.createGain();
      wetGainA.gain.value = 1.0;
      wetGainB.gain.value = 0.0;

      // Feed inputAnalyser so live Input RMS/Peak meter reflects ensemble energy
      if (this.inputAnalyser) {
        gainNode.connect(this.inputAnalyser);
      }

      gainNode.connect(dryConvA);
      gainNode.connect(dryConvB);
      dryConvA.connect(dryGainA);
      dryConvB.connect(dryGainB);
      dryGainA.connect(this.dryGain);
      dryGainB.connect(this.dryGain);

      gainNode.connect(wetConvA);
      gainNode.connect(wetConvB);
      wetConvA.connect(wetGainA);
      wetConvB.connect(wetGainB);
      wetGainA.connect(this.wetGain);
      wetGainB.connect(this.wetGain);

      this._ensembleChannels.push({
        sourceId: null,
        stemId: null,
        sourceNode: null,
        gainNode,
        dryConvA,
        dryConvB,
        dryGainA,
        dryGainB,
        wetConvA,
        wetConvB,
        wetGainA,
        wetGainB,
        activeSlot: 'A',
        lastIrRef: null,
      });
    }
  }

  _crossfadeChannelIR(ch, irData) {
    if (!this.ctx || !ch || !irData || !irData.left || !irData.right) return;
    if (ch.lastIrRef === irData) return;
    ch.lastIrRef = irData;

    const targetRate = this.ctx.sampleRate;
    const srcRate = irData.sampleRate || 44100;
    const roomBuf = this._buildStereoAudioBuffer(irData.left, irData.right, srcRate, targetRate, 512);
    const dryBuf =
      irData.directHrir && irData.directHrir.left && irData.directHrir.right
        ? this._buildStereoAudioBuffer(
            irData.directHrir.left,
            irData.directHrir.right,
            irData.directHrir.sampleRate || srcRate,
            targetRate,
            32
          )
        : this._ensembleUnitBuf;

    const now = this.ctx.currentTime;
    const fadeSec = 0.09;

    if (ch.activeSlot === 'A') {
      ch.wetConvB.buffer = roomBuf;
      ch.dryConvB.buffer = dryBuf;
      ch.wetGainA.gain.cancelScheduledValues(now);
      ch.wetGainB.gain.cancelScheduledValues(now);
      ch.dryGainA.gain.cancelScheduledValues(now);
      ch.dryGainB.gain.cancelScheduledValues(now);
      ch.wetGainA.gain.setValueAtTime(ch.wetGainA.gain.value, now);
      ch.wetGainB.gain.setValueAtTime(ch.wetGainB.gain.value, now);
      ch.dryGainA.gain.setValueAtTime(ch.dryGainA.gain.value, now);
      ch.dryGainB.gain.setValueAtTime(ch.dryGainB.gain.value, now);
      ch.wetGainA.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      ch.wetGainB.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      ch.dryGainA.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      ch.dryGainB.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      ch.activeSlot = 'B';
    } else {
      ch.wetConvA.buffer = roomBuf;
      ch.dryConvA.buffer = dryBuf;
      ch.wetGainA.gain.cancelScheduledValues(now);
      ch.wetGainB.gain.cancelScheduledValues(now);
      ch.dryGainA.gain.cancelScheduledValues(now);
      ch.dryGainB.gain.cancelScheduledValues(now);
      ch.wetGainA.gain.setValueAtTime(ch.wetGainA.gain.value, now);
      ch.wetGainB.gain.setValueAtTime(ch.wetGainB.gain.value, now);
      ch.dryGainA.gain.setValueAtTime(ch.dryGainA.gain.value, now);
      ch.dryGainB.gain.setValueAtTime(ch.dryGainB.gain.value, now);
      ch.wetGainB.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      ch.wetGainA.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      ch.dryGainB.gain.linearRampToValueAtTime(0.0, now + fadeSec);
      ch.dryGainA.gain.linearRampToValueAtTime(1.0, now + fadeSec);
      ch.activeSlot = 'A';
    }
  }

  _stopEnsembleLoops() {
    for (let i = 0; i < this._ensembleChannels.length; i++) {
      const ch = this._ensembleChannels[i];
      if (ch.sourceNode) {
        try {
          ch.sourceNode.stop();
          ch.sourceNode.disconnect();
        } catch (_) {
          // already stopped
        }
        ch.sourceNode = null;
      }
      ch.sourceId = null;
      ch.stemId = null;
      if (this.ctx && ch.gainNode) {
        ch.gainNode.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.02);
      }
    }
  }

  _startEnsembleLoops() {
    if (!this.ctx) return;
    if (this.sourceNode) {
      try {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch (_) {}
      this.sourceNode = null;
    }
    this._stopEnsembleLoops();

    const list = this.ensembleSources || [];
    if (list.length === 0) return;

    this._ensureEnsembleChannels(list.length);
    const activeCount = Math.max(1, list.filter((s) => !s.muted && (s.gain ?? 1) > 0).length);
    const normScale = 1 / Math.sqrt(activeCount);
    const startBase = this.ctx.currentTime + 0.018;

    for (let i = 0; i < list.length && i < this._ensembleChannels.length; i++) {
      const s = list[i];
      const ch = this._ensembleChannels[i];
      ch.sourceId = s.id;
      ch.stemId = s.stemId || 'cello';

      const ir = this.ensembleIRMap.get(s.id) || this.pendingIR;
      if (ir) {
        this._crossfadeChannelIR(ch, ir);
      }

      const targetGain = s.muted ? 0.0 : Math.max(0, Math.min(1.5, s.gain ?? 1.0)) * normScale;
      ch.gainNode.gain.cancelScheduledValues(this.ctx.currentTime);
      ch.gainNode.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.025);

      const buf = this.stemBuffers[ch.stemId] || this.stemBuffers.cello;
      if (buf) {
        const node = this.ctx.createBufferSource();
        node.buffer = buf;
        node.loop = true;
        node.connect(ch.gainNode);
        const delaySec = Math.max(0, (s.delayMs || 0) / 1000);
        node.start(startBase + delaySec);
        ch.sourceNode = node;
      }
    }
  }

  /**
   * Synchronize up to 6 independent ensemble sources & their per-source KEMAR 3D room IRs.
   * Smoothly crossfades only the sources whose IRs changed and updates gains without glitches.
   */
  updateEnsembleState(sources, irMap = null) {
    const list = Array.isArray(sources) ? sources.slice(0, 6) : [];
    const prevMode = this.ensembleMode;
    const prevSig = this.ensembleSources.map((s) => `${s.id}:${s.stemId}`).join('|');

    this.ensembleSources = list.map((s) => ({
      id: s.id,
      stemId: s.stemId || 'cello',
      gain: s.gain ?? 1.0,
      muted: Boolean(s.muted),
      delayMs: s.delayMs || 0,
    }));

    if (irMap instanceof Map) {
      this.ensembleIRMap = new Map(irMap);
    }

    this.ensembleMode = this.ensembleSources.length > 1 && this.inputMode === 'stem' && !this.micActive;
    const nextSig = this.ensembleSources.map((s) => `${s.id}:${s.stemId}`).join('|');

    if (!this.ctx) return;

    if (this.ensembleMode) {
      this._ensureEnsembleChannels(this.ensembleSources.length);
      const activeCount = Math.max(
        1,
        this.ensembleSources.filter((s) => !s.muted && (s.gain ?? 1) > 0).length
      );
      const normScale = 1 / Math.sqrt(activeCount);
      const now = this.ctx.currentTime;

      for (let i = 0; i < this._ensembleChannels.length; i++) {
        const ch = this._ensembleChannels[i];
        const s = this.ensembleSources[i];
        if (!s) {
          ch.gainNode.gain.setTargetAtTime(0.0, now, 0.025);
          continue;
        }
        const targetGain = s.muted ? 0.0 : Math.max(0, Math.min(1.5, s.gain ?? 1.0)) * normScale;
        ch.gainNode.gain.setTargetAtTime(targetGain, now, 0.025);

        const ir = this.ensembleIRMap.get(s.id) || this.pendingIR;
        if (ir) {
          this._crossfadeChannelIR(ch, ir);
        }
      }

      if (this.isPlaying && (!prevMode || prevSig !== nextSig)) {
        this._startEnsembleLoops();
      }
    } else if (prevMode && this.isPlaying) {
      this._startActiveBufferLoop();
    }
  }

  async play(stemId = null) {
    if (!this._ensureContext()) return false;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.micActive) {
      this.stopMicrophone();
    }
    if (stemId) {
      this.currentStemId = stemId;
      this.inputMode = 'stem';
    } else if (this.inputMode === 'mic') {
      this.inputMode = this.customTrack ? 'custom' : 'stem';
    }
    this.ensembleMode = this.ensembleSources.length > 1 && this.inputMode === 'stem' && !this.micActive;
    if (this.ensembleMode) {
      this._startEnsembleLoops();
    } else {
      this._startActiveBufferLoop();
    }
    this.isPlaying = true;
    return true;
  }

  stop() {
    if (this.micActive) {
      this.stopMicrophone();
    }
    this._stopBufferSource();
    this.isPlaying = false;
  }

  async toggle(stemId = null) {
    if (this.isPlaying) {
      this.stop();
      return false;
    }
    return await this.play(stemId);
  }

  setStem(stemId) {
    this.currentStemId = stemId;
    if (this.micActive) {
      this.stopMicrophone();
    }
    this.inputMode = 'stem';
    this.ensembleMode = this.ensembleSources.length > 1 && !this.micActive;
    if (this.isPlaying && this.ctx) {
      if (this.ensembleMode) {
        this._startEnsembleLoops();
      } else {
        this._startActiveBufferLoop();
      }
    }
  }

  _startActiveBufferLoop() {
    this._stopBufferSource();
    let buf = this.stemBuffers[this.currentStemId] || this.stemBuffers.cello;
    if (this.inputMode === 'custom' && this.customTrack && this.customTrack.audioBuffer) {
      buf = this.customTrack.audioBuffer;
    }
    if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(this.inputBus);
    src.start(0);
    this.sourceNode = src;
  }

  /**
   * Fire a crisp dry acoustic clap through the live binaural room convolver
   * (or through every active spatialized ensemble source when multi-source ensemble is active).
   */
  async triggerClap() {
    if (!this._ensureContext()) return;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (!this.clapBuffer) return;

    if (this.ensembleSources.length > 1 && !this.micActive) {
      this._ensureEnsembleChannels(this.ensembleSources.length);
      const active = this.ensembleSources.filter((s) => !s.muted && (s.gain ?? 1) > 0);
      const normScale = 1 / Math.sqrt(Math.max(1, active.length));
      const now = this.ctx.currentTime + 0.008;

      for (let i = 0; i < this.ensembleSources.length && i < this._ensembleChannels.length; i++) {
        const s = this.ensembleSources[i];
        if (s.muted || (s.gain ?? 1) <= 0) continue;
        const ch = this._ensembleChannels[i];
        const ir = this.ensembleIRMap.get(s.id) || this.pendingIR;
        if (ir) this._crossfadeChannelIR(ch, ir);
        ch.gainNode.gain.setTargetAtTime(Math.max(0, Math.min(1.5, s.gain ?? 1.0)) * normScale, this.ctx.currentTime, 0.01);

        const clap = this.ctx.createBufferSource();
        clap.buffer = this.clapBuffer;
        clap.connect(ch.gainNode);
        clap.start(now + Math.max(0, (s.delayMs || 0) / 1000));
      }
      return;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = this.clapBuffer;
    src.connect(this.inputBus);
    src.start(0);
  }

  /**
   * Sample real-time pre-convolver Input RMS & Peak level (works for stems, custom WAVs, and live mic).
   */
  getInputMeter() {
    if (!this.inputAnalyser || (!this.isPlaying && !this.micActive)) {
      return { rms: 0, peak: 0, dbFs: -96, clipping: false };
    }
    if (typeof this.inputAnalyser.getFloatTimeDomainData === 'function' && this._inputFloatBuf) {
      this.inputAnalyser.getFloatTimeDomainData(this._inputFloatBuf);
      const stats = computeBufferRmsPeak(this._inputFloatBuf);
      return { ...stats, clipping: stats.peak >= 0.94 };
    }
    if (this._inputByteBuf) {
      this.inputAnalyser.getByteTimeDomainData(this._inputByteBuf);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < this._inputByteBuf.length; i++) {
        const v = (this._inputByteBuf[i] - 128) / 128;
        sum += v * v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      const rms = Math.sqrt(sum / this._inputByteBuf.length);
      const dbFs = rms > 1e-5 ? Math.max(-96, 20 * Math.log10(rms)) : -96;
      return { rms, peak, dbFs, clipping: peak >= 0.94 };
    }
    return { rms: 0, peak: 0, dbFs: -96, clipping: false };
  }

  /**
   * Sample live output audio RMS level (0..1) if playing, for subtle visual feedback.
   */
  getLiveLevel() {
    if (!this.analyser || !this.isPlaying) return 0;
    const arr = this._outByteBuf || new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(arr);
    let sum = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = (arr[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / arr.length);
  }
}
