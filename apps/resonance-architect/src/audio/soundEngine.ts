import {
  AcousticSimulationResult,
  QuartetVoiceSpatial,
  SyntheticRIR,
  synthesizeStereoRIR,
} from '../sim/acoustics';

export type SoundSourceId =
  | 'clap'
  | 'arpeggio'
  | 'cello'
  | 'rimshot'
  | 'sweep'
  | 'speech'
  | 'quartet'
  | 'custom'
  | 'mic';

export interface SoundEngineCallbacks {
  onPulse?: (strength: number, source: SoundSourceId, sourceIndex?: number) => void;
  onMicStateChange?: (active: boolean, statusMessage?: string) => void;
}

export interface LoadedCustomAudioInfo {
  name: string;
  durationSec: number;
  sampleRate: number;
}

/**
 * M09: Generate Farina's exact Exponential (Logarithmic) Sine Sweep from fStart to fEnd Hz.
 * Instantaneous frequency: f(t) = fStart * (fEnd / fStart)^(t / T)
 * Phase: φ(t) = 2π * fStart * (T / ln(fEnd/fStart)) * (exp((t/T) * ln(fEnd/fStart)) - 1)
 */
export function generateExponentialSineSweep(
  sampleRate = 44100,
  durationSec = 3.2,
  fStart = 20,
  fEnd = 12000
): Float32Array {
  const sr = Math.max(8000, Math.floor(sampleRate));
  const dur = Math.max(0.25, durationSec);
  const f1 = Math.max(10, fStart);
  const f2 = Math.min(sr * 0.46, Math.max(f1 * 1.5, fEnd));
  const numSamples = Math.max(128, Math.floor(sr * dur));
  const out = new Float32Array(numSamples);

  const lnRatio = Math.log(f2 / f1);
  const L = dur / lnRatio;
  const K = 2 * Math.PI * f1 * L;

  const fadeInSamples = Math.max(16, Math.floor(Math.min(0.02, dur * 0.05) * sr));
  const fadeOutSamples = Math.max(32, Math.floor(Math.min(0.045, dur * 0.08) * sr));
  const peakAmp = 0.78;

  for (let i = 0; i < numSamples; i++) {
    const t = i / sr;
    const phase = K * (Math.exp(t / L) - 1);
    let win = 1.0;
    if (i < fadeInSamples) {
      win = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInSamples));
    } else if (i >= numSamples - fadeOutSamples) {
      const rem = numSamples - 1 - i;
      win = 0.5 * (1 - Math.cos((Math.PI * rem) / fadeOutSamples));
    }
    out[i] = Math.sin(phase) * win * peakAmp;
  }

  return out;
}

/**
 * M09: Pure zero-asset Procedural Speech Formant Phrase synthesizer (ideal for auditioning STI!).
 * Synthesizes 6 distinct consonant-vowel syllables with natural F0 intonation, 3 vocal-tract
 * formant resonators (F1, F2, F3), and unvoiced fricative/plosive transients (~3.5 Hz cadence).
 */
export function generateProceduralSpeechPhrase(
  sampleRate = 44100,
  durationSec = 2.6
): Float32Array {
  const sr = Math.max(8000, Math.floor(sampleRate));
  const dur = Math.max(0.8, durationSec);
  const numSamples = Math.max(1024, Math.floor(sr * dur));
  const out = new Float32Array(numSamples);

  // 6 intelligible speech syllables with vowel formant targets (Hz) and consonant onset bursts
  interface SyllableSpec {
    startSec: number;
    durSec: number;
    f0Start: number;
    f0End: number;
    f1: number;
    f2: number;
    f3: number;
    consonantMs: number;
    consonantFreqHz: number;
  }

  const timeScale = dur / 2.6;
  const syllables: SyllableSpec[] = [
    { startSec: 0.06, durSec: 0.30, f0Start: 132, f0End: 148, f1: 730, f2: 1090, f3: 2440, consonantMs: 38, consonantFreqHz: 5400 }, // "sa"
    { startSec: 0.42, durSec: 0.28, f0Start: 146, f0End: 138, f1: 270, f2: 2290, f3: 3010, consonantMs: 26, consonantFreqHz: 3600 }, // "ti"
    { startSec: 0.78, durSec: 0.34, f0Start: 140, f0End: 156, f1: 530, f2: 1840, f3: 2480, consonantMs: 32, consonantFreqHz: 4600 }, // "ke"
    { startSec: 1.24, durSec: 0.30, f0Start: 150, f0End: 136, f1: 570, f2: 840, f3: 2410, consonantMs: 42, consonantFreqHz: 6100 },  // "sho"
    { startSec: 1.62, durSec: 0.28, f0Start: 135, f0End: 128, f1: 300, f2: 870, f3: 2240, consonantMs: 24, consonantFreqHz: 3200 },  // "tu"
    { startSec: 1.98, durSec: 0.44, f0Start: 134, f0End: 112, f1: 660, f2: 1720, f3: 2410, consonantMs: 36, consonantFreqHz: 5100 }, // "sae"
  ];

  // Deterministic LCG PRNG for reproducible consonant frication
  let rngState = 0x1a2b3c4d;
  const nextNoise = (): number => {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
    return (rngState / 4294967296) * 2 - 1;
  };

  // Helper to apply a 2-pole resonant bandpass formant filter to an excitation segment
  const runFormant = (
    exc: Float32Array,
    freqHz: number,
    bwHz: number,
    gain: number,
    target: Float32Array,
    offset: number
  ) => {
    const f = Math.min(sr * 0.44, Math.max(80, freqHz));
    const r = Math.exp((-Math.PI * bwHz) / sr);
    const a1 = -2 * r * Math.cos((2 * Math.PI * f) / sr);
    const a2 = r * r;
    const norm = (1 - r) * gain;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < exc.length; i++) {
      const y = norm * exc[i] - a1 * y1 - a2 * y2;
      y2 = y1;
      y1 = y;
      const dst = offset + i;
      if (dst < target.length) target[dst] += y;
    }
  };

  for (const syl of syllables) {
    const startIdx = Math.floor(syl.startSec * timeScale * sr);
    const len = Math.min(numSamples - startIdx, Math.floor(syl.durSec * timeScale * sr));
    if (len < 64) continue;

    const consLen = Math.min(Math.floor(len * 0.35), Math.floor((syl.consonantMs / 1000) * sr));
    const voicedExc = new Float32Array(len);
    const fricExc = new Float32Array(len);

    let phase = 0;
    for (let i = 0; i < len; i++) {
      if (i < consLen) {
        const cu = i / Math.max(1, consLen);
        const cEnv = Math.sin(Math.PI * cu);
        fricExc[i] = nextNoise() * cEnv * 0.72;
      }
      if (i >= Math.floor(consLen * 0.55)) {
        const vu = (i - consLen * 0.55) / Math.max(1, len - consLen * 0.55);
        const f0 = syl.f0Start + (syl.f0End - syl.f0Start) * vu;
        phase += f0 / sr;
        if (phase >= 1) phase -= 1;
        // Softened Rosenberg-like glottal pulse (rich harmonics with natural rolloff)
        const glottal = (2 * phase - 1) - 0.35 * Math.sin(2 * Math.PI * phase);
        const attack = Math.min(1, vu / 0.14);
        const release = Math.min(1, (1 - vu) / 0.24);
        const env = attack * release;
        voicedExc[i] = glottal * env;
      }
    }

    // 3 parallel vocal-tract formants (F1, F2, F3) + crisp fricative consonant band
    runFormant(voicedExc, syl.f1, 75, 1.0, out, startIdx);
    runFormant(voicedExc, syl.f2, 110, 0.72, out, startIdx);
    runFormant(voicedExc, syl.f3, 170, 0.38, out, startIdx);
    runFormant(fricExc, syl.consonantFreqHz, 950, 0.55, out, startIdx);
  }

  // Peak normalize cleanly to 0.85
  let peak = 0;
  for (let i = 0; i < numSamples; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 1e-6 ? 0.85 / peak : 1.0;
  for (let i = 0; i < numSamples; i++) {
    out[i] *= scale;
  }

  return out;
}

/**
 * Live Web Audio API Convolution & Procedural Dry Source Studio Engine.
 * - Zero external audio files (100% procedural Web Audio synthesis + optional user dry sample drop)
 * - Dual-ConvolverNode A/B crossfade for click-free real-time RIR updates & M17 A/B comparison
 * - M09 Built-in studio test signals (Exponential Sine Sweep 20Hz–12kHz & Procedural Speech Formant)
 * - M09 Guarded Live Microphone input with feedback-protection limiter
 * - Real-time dry/wet mixing + master limiter + live output energy metering
 */
export class ResonanceSoundEngine {
  private ctx: AudioContext | null = null;
  private sourceBus: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private convA: ConvolverNode | null = null;
  private convB: ConvolverNode | null = null;
  private convGainA: GainNode | null = null;
  private convGainB: GainNode | null = null;
  private activeConv: 'A' | 'B' = 'A';
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private timeData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024));
  private leftData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024));
  private rightData: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024));

  // M28: 4 independent spatial StereoPanner channels for Spatial Quartet Mix Studio
  private quartetChannels: Array<{ gain: GainNode; panner: StereoPannerNode }> = [];
  private quartetSpatial: QuartetVoiceSpatial[] = [];

  private wetMix = 0.72;
  private masterVolume = 0.85;
  private activeSource: SoundSourceId = 'arpeggio';
  private isPlaying = false;
  private pendingSim: AcousticSimulationResult | null = null;
  private lastRir: SyntheticRIR | null = null;

  // Sequencer / continuous voice handles
  private seqTimer: number | null = null;
  private seqStep = 0;
  private celloNodes: { stop: () => void } | null = null;
  private activeBufferSource: AudioBufferSourceNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private sweepBuffer: AudioBuffer | null = null;
  private speechBuffer: AudioBuffer | null = null;
  private customAudioBuffer: AudioBuffer | null = null;
  private customAudioFileName: string | null = null;

  // M09 Guarded Live Microphone state
  private micStream: MediaStream | null = null;
  private micNodes: AudioNode[] = [];
  private isMicActive = false;

  private callbacks: SoundEngineCallbacks;

  constructor(callbacks: SoundEngineCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public get initialized(): boolean {
    return this.ctx !== null;
  }

  public get playing(): boolean {
    return this.isPlaying || this.isMicActive;
  }

  public get micActive(): boolean {
    return this.isMicActive;
  }

  public get currentSource(): SoundSourceId {
    return this.activeSource;
  }

  public get currentWetMix(): number {
    return this.wetMix;
  }

  public get latestRIR(): SyntheticRIR | null {
    return this.lastRir;
  }

  public get customAudioName(): string | null {
    return this.customAudioFileName;
  }

  public hasCustomAudio(): boolean {
    return this.customAudioBuffer !== null;
  }

  public async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      this.ctx = ctx;

      this.sourceBus = ctx.createGain();
      this.sourceBus.gain.value = 1.0;

      // M28: Build 4 independent spatial stereo-panned voice channels feeding sourceBus
      this.quartetChannels = [];
      for (let i = 0; i < 4; i++) {
        const gain = ctx.createGain();
        gain.gain.value = 0.55;
        const panner = ctx.createStereoPanner();
        panner.pan.value = (i - 1.5) * 0.45;
        gain.connect(panner);
        panner.connect(this.sourceBus);
        this.quartetChannels.push({ gain, panner });
      }
      this.applyQuartetSpatialNodes();

      this.dryGain = ctx.createGain();
      this.wetGain = ctx.createGain();

      // Dual convolvers for click-free RIR hot-swapping
      this.convA = ctx.createConvolver();
      this.convA.normalize = true;
      this.convB = ctx.createConvolver();
      this.convB.normalize = true;

      this.convGainA = ctx.createGain();
      this.convGainA.gain.value = 1.0;
      this.convGainB = ctx.createGain();
      this.convGainB.gain.value = 0.0;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -10;
      compressor.knee.value = 18;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.14;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.72;
      this.timeData = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));

      // M27: Stereo L/R split analysers for real-time Lissajous Goniometer & Correlation Meter
      const splitter = ctx.createChannelSplitter(2);
      this.analyserL = ctx.createAnalyser();
      this.analyserL.fftSize = 512;
      this.analyserL.smoothingTimeConstant = 0.65;
      this.analyserR = ctx.createAnalyser();
      this.analyserR.fftSize = 512;
      this.analyserR.smoothingTimeConstant = 0.65;
      this.leftData = new Float32Array(new ArrayBuffer(this.analyserL.fftSize * 4));
      this.rightData = new Float32Array(new ArrayBuffer(this.analyserR.fftSize * 4));

      // Routing graph:
      // quartetChannels[0..3] -> sourceBus -> dryGain -> compressor -> masterGain -> analyser -> destination
      // sourceBus -> convA -> convGainA -> wetGain -> compressor
      // sourceBus -> convB -> convGainB -> wetGain -> compressor
      // masterGain -> splitter -> analyserL / analyserR
      this.sourceBus.connect(this.dryGain);
      this.dryGain.connect(compressor);

      this.sourceBus.connect(this.convA);
      this.convA.connect(this.convGainA);
      this.convGainA.connect(this.wetGain);

      this.sourceBus.connect(this.convB);
      this.convB.connect(this.convGainB);
      this.convGainB.connect(this.wetGain);

      this.wetGain.connect(compressor);
      compressor.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.masterGain.connect(splitter);
      splitter.connect(this.analyserL, 0);
      splitter.connect(this.analyserR, 1);
      this.analyser.connect(ctx.destination);

      this.noiseBuffer = this.createWhiteNoiseBuffer(ctx, 2.0);
      this.applyMixLevels();

      if (this.lastRir) {
        this.loadPrecomputedRIR(this.lastRir);
      } else if (this.pendingSim) {
        this.updateRoomImpulse(this.pendingSim);
      }
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  /**
   * M28: Update live 3D stereo panning, distance gain & mute state for the 4 Spatial Quartet voices.
   */
  public updateSpatialPositions(voices: QuartetVoiceSpatial[]): void {
    this.quartetSpatial = voices;
    this.applyQuartetSpatialNodes();
  }

  private applyQuartetSpatialNodes(): void {
    if (!this.ctx || this.quartetChannels.length < 4) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      const ch = this.quartetChannels[i];
      const spec = this.quartetSpatial[i];
      if (!spec) continue;
      ch.panner.pan.setTargetAtTime(Math.max(-0.95, Math.min(0.95, spec.pan)), now, 0.03);
      ch.gain.gain.setTargetAtTime(spec.enabled ? Math.max(0.05, spec.gain) : 0.0, now, 0.03);
    }
  }

  /**
   * M27: Read live stereo L/R time-domain buffers from Web Audio output for the Lissajous Goniometer.
   */
  public getStereoTimeDomainData(): {
    left: Float32Array;
    right: Float32Array;
    liveAudio: boolean;
  } | null {
    if (!this.analyserL || !this.analyserR || !this.playing) return null;
    this.analyserL.getFloatTimeDomainData(this.leftData);
    this.analyserR.getFloatTimeDomainData(this.rightData);
    let energy = 0;
    for (let i = 0; i < this.leftData.length; i += 4) {
      energy += this.leftData[i] * this.leftData[i] + this.rightData[i] * this.rightData[i];
    }
    if (energy < 1e-6) return null;
    return { left: this.leftData, right: this.rightData, liveAudio: true };
  }

  /**
   * M29: Report DSP / AudioContext & RIR convolution telemetry for the Performance HUD.
   */
  public getAudioTelemetry(): {
    sampleRate: number;
    rirDurationSec: number;
    rirSamples: number;
    audioLatencyMs: number;
    active: boolean;
  } {
    const sr = this.lastRir?.sampleRate ?? this.ctx?.sampleRate ?? 44100;
    const rirSamples = this.lastRir?.left.length ?? 0;
    const rirDurationSec = this.lastRir?.durationSec ?? 0;
    const rawLatency = this.ctx
      ? ((this.ctx.baseLatency || 0) + ((this.ctx as AudioContext & { outputLatency?: number }).outputLatency || 0)) *
        1000
      : 0;
    return {
      sampleRate: sr,
      rirDurationSec,
      rirSamples,
      audioLatencyMs: Number.isFinite(rawLatency) ? rawLatency : 0,
      active: this.playing,
    };
  }

  private createWhiteNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private getOrCreateSweepBuffer(ctx: AudioContext): AudioBuffer {
    if (this.sweepBuffer && this.sweepBuffer.sampleRate === ctx.sampleRate) {
      return this.sweepBuffer;
    }
    const samples = generateExponentialSineSweep(ctx.sampleRate, 3.0, 20, 12000);
    const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buf.copyToChannel(new Float32Array(samples), 0);
    this.sweepBuffer = buf;
    return buf;
  }

  private getOrCreateSpeechBuffer(ctx: AudioContext): AudioBuffer {
    if (this.speechBuffer && this.speechBuffer.sampleRate === ctx.sampleRate) {
      return this.speechBuffer;
    }
    const samples = generateProceduralSpeechPhrase(ctx.sampleRate, 2.6);
    const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buf.copyToChannel(new Float32Array(samples), 0);
    this.speechBuffer = buf;
    return buf;
  }

  private applyMixLevels(): void {
    if (!this.ctx || !this.dryGain || !this.wetGain) return;
    const now = this.ctx.currentTime;
    // When Live Mic is active, duck dry monitoring aggressively to prevent acoustic speaker-mic feedback
    const effectiveWet = this.isMicActive ? Math.max(0.88, this.wetMix) : this.wetMix;
    const dry = this.isMicActive ? 0.06 : Math.cos(effectiveWet * Math.PI * 0.5);
    const wet = Math.sin(effectiveWet * Math.PI * 0.5) * 1.15;
    this.dryGain.gain.setTargetAtTime(dry, now, 0.025);
    this.wetGain.gain.setTargetAtTime(wet, now, 0.025);
  }

  public setWetMix(mix: number): void {
    this.wetMix = Math.max(0, Math.min(1, mix));
    this.applyMixLevels();
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.025);
    }
  }

  public setSource(source: SoundSourceId): void {
    if (source === 'custom' && !this.customAudioBuffer) return;
    const wasPlaying = this.isPlaying;
    this.activeSource = source;
    if (wasPlaying) {
      this.stopLoop();
      void this.startLoop();
    }
  }

  /**
   * M09: Decode and load any user-dropped dry .wav/.mp3/.ogg audio file into the live convolver engine.
   */
  public async loadCustomAudioFile(file: File): Promise<LoadedCustomAudioInfo> {
    const ctx = await this.ensureContext();
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    this.customAudioBuffer = decoded;
    this.customAudioFileName = file.name;
    this.activeSource = 'custom';
    // Automatically start auditioning the dropped sample through the room RIR
    await this.startLoop();
    return {
      name: file.name,
      durationSec: decoded.duration,
      sampleRate: decoded.sampleRate,
    };
  }

  /**
   * M09: Guarded Live Microphone toggle with feedback-protection highpass + soft-clipper + fast limiter.
   */
  public async toggleLiveMic(): Promise<{ active: boolean; error?: string }> {
    if (this.isMicActive) {
      this.stopLiveMic();
      return { active: false };
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Microphone API unavailable in this browser context';
      this.callbacks.onMicStateChange?.(false, msg);
      return { active: false, error: msg };
    }

    try {
      const ctx = await this.ensureContext();
      if (!this.sourceBus) {
        return { active: false, error: 'Audio bus unavailable' };
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      this.stopLoop();
      this.micStream = stream;

      const micSource = ctx.createMediaStreamSource(stream);

      // Stage 1: 85 Hz High-pass filter eliminates sub-bass rumble & desk feedback resonance
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 85;
      hp.Q.value = 0.7;

      // Stage 2: Gentle 8 kHz low-pass feedback-whistle guard
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 8500;
      lp.Q.value = 0.7;

      // Stage 3: Soft-clipper WaveShaper guard (prevents runaway digital feedback spikes)
      const shaper = ctx.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = (i * 2) / 255 - 1;
        curve[i] = Math.tanh(x * 1.6);
      }
      shaper.curve = curve;
      shaper.oversample = '2x';

      // Stage 4: Fast-attack feedback-protection DynamicsCompressor limiter
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -14;
      limiter.knee.value = 6;
      limiter.ratio.value = 14;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;

      const micGain = ctx.createGain();
      micGain.gain.value = 0.72;

      micSource.connect(hp);
      hp.connect(lp);
      lp.connect(shaper);
      shaper.connect(limiter);
      limiter.connect(micGain);
      micGain.connect(this.sourceBus);

      this.micNodes = [micSource, hp, lp, shaper, limiter, micGain];
      this.isMicActive = true;
      this.applyMixLevels();
      this.callbacks.onMicStateChange?.(true, 'Live Mic active (limiter guarded · use headphones)');
      return { active: true };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission denied'
          : 'Unable to access microphone';
      this.stopLiveMic();
      this.callbacks.onMicStateChange?.(false, msg);
      return { active: false, error: msg };
    }
  }

  public stopLiveMic(): void {
    this.isMicActive = false;
    for (const node of this.micNodes) {
      try {
        node.disconnect();
      } catch {
        // ignore already disconnected
      }
    }
    this.micNodes = [];
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }
    this.applyMixLevels();
    this.callbacks.onMicStateChange?.(false);
  }

  /**
   * M17: Load a precomputed SyntheticRIR directly into the inactive ConvolverNode
   * with click-free 65ms crossfade (instant A <-> B snapshot audio comparison).
   */
  public loadPrecomputedRIR(rir: SyntheticRIR): SyntheticRIR {
    this.lastRir = rir;
    if (!this.ctx || !this.convA || !this.convB || !this.convGainA || !this.convGainB) {
      return rir;
    }

    const audioBuf = this.ctx.createBuffer(2, rir.left.length, rir.sampleRate);
    audioBuf.copyToChannel(new Float32Array(rir.left), 0);
    audioBuf.copyToChannel(new Float32Array(rir.right), 1);

    const now = this.ctx.currentTime;
    const fadeSec = 0.065;

    if (this.activeConv === 'A') {
      this.convB.buffer = audioBuf;
      this.convGainA.gain.cancelScheduledValues(now);
      this.convGainB.gain.cancelScheduledValues(now);
      this.convGainA.gain.setValueAtTime(this.convGainA.gain.value, now);
      this.convGainB.gain.setValueAtTime(this.convGainB.gain.value, now);
      this.convGainA.gain.linearRampToValueAtTime(0, now + fadeSec);
      this.convGainB.gain.linearRampToValueAtTime(1, now + fadeSec);
      this.activeConv = 'B';
    } else {
      this.convA.buffer = audioBuf;
      this.convGainA.gain.cancelScheduledValues(now);
      this.convGainB.gain.cancelScheduledValues(now);
      this.convGainA.gain.setValueAtTime(this.convGainA.gain.value, now);
      this.convGainB.gain.setValueAtTime(this.convGainB.gain.value, now);
      this.convGainB.gain.linearRampToValueAtTime(0, now + fadeSec);
      this.convGainA.gain.linearRampToValueAtTime(1, now + fadeSec);
      this.activeConv = 'A';
    }

    return rir;
  }

  /**
   * Re-synthesize and hot-swap the stereo Room Impulse Response into the inactive ConvolverNode,
   * crossfading cleanly over 65ms.
   */
  public updateRoomImpulse(sim: AcousticSimulationResult): SyntheticRIR {
    this.pendingSim = sim;
    const sampleRate = this.ctx ? this.ctx.sampleRate : 44100;
    const rir = synthesizeStereoRIR(sim, sampleRate, 4242);
    return this.loadPrecomputedRIR(rir);
  }

  /**
   * Fire an immediate acoustic hand-clap impulse (works even when loop is stopped!).
   */
  public async triggerClapImpulse(): Promise<void> {
    const ctx = await this.ensureContext();
    const count = Math.max(1, this.pendingSim?.metrics.activeSourceCount ?? 1);
    this.playHandClap(ctx, ctx.currentTime + 0.005);
    this.callbacks.onPulse?.(1.0, 'clap', 0);
    // In multi-source ensemble mode, emit simultaneous color-coded wavefronts from each active orb
    for (let i = 1; i < count; i++) {
      window.setTimeout(() => {
        this.callbacks.onPulse?.(0.82, 'clap', i);
      }, i * 45);
    }
  }

  /**
   * Audition a soft resonant tone at an exact standing-wave eigenmode frequency.
   */
  public async auditionEigenmode(freqHz: number): Promise<void> {
    const ctx = await this.ensureContext();
    if (!this.sourceBus) return;
    const now = ctx.currentTime + 0.005;
    const clampedFreq = Math.max(24, Math.min(2000, freqHz));

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(clampedFreq, now);

    // Subtle 2nd harmonic so very low sub-bass modes (<45 Hz) remain audible on laptop speakers
    const harm = ctx.createOscillator();
    harm.type = 'sine';
    harm.frequency.setValueAtTime(clampedFreq * 2, now);

    const harmGain = ctx.createGain();
    harmGain.gain.value = clampedFreq < 70 ? 0.35 : 0.12;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.exponentialRampToValueAtTime(0.45, now + 0.05);
    env.gain.exponentialRampToValueAtTime(0.28, now + 0.42);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);

    osc.connect(env);
    harm.connect(harmGain);
    harmGain.connect(env);
    env.connect(this.sourceBus);

    osc.start(now);
    harm.start(now);
    osc.stop(now + 1.1);
    harm.stop(now + 1.1);

    this.callbacks.onPulse?.(0.75, 'cello', 0);
  }

  public async togglePlayback(): Promise<boolean> {
    if (this.isPlaying) {
      this.stopLoop();
      return false;
    }
    if (this.isMicActive) {
      this.stopLiveMic();
    }
    await this.startLoop();
    return true;
  }

  public async startLoop(): Promise<void> {
    const ctx = await this.ensureContext();
    this.stopLoop();
    this.isPlaying = true;
    this.seqStep = 0;

    const getCount = () => Math.max(1, this.pendingSim?.metrics.activeSourceCount ?? 1);

    if (this.activeSource === 'sweep') {
      const buf = this.getOrCreateSweepBuffer(ctx);
      const fireSweep = () => {
        if (!this.isPlaying || !this.ctx || !this.sourceBus) return;
        this.stopActiveBufferSource();
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.sourceBus);
        src.start(this.ctx.currentTime + 0.01);
        this.activeBufferSource = src;
        this.callbacks.onPulse?.(0.95, 'sweep', this.seqStep++ % getCount());
      };
      fireSweep();
      // Leave 0.9s ring-out gap after each 3.0s sweep so room decay tail is clearly audible
      this.seqTimer = window.setInterval(fireSweep, Math.round((buf.duration + 0.95) * 1000));
      return;
    }

    if (this.activeSource === 'speech') {
      const buf = this.getOrCreateSpeechBuffer(ctx);
      const fireSpeech = () => {
        if (!this.isPlaying || !this.ctx || !this.sourceBus) return;
        this.stopActiveBufferSource();
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.sourceBus);
        src.start(this.ctx.currentTime + 0.01);
        this.activeBufferSource = src;
        const baseIdx = this.seqStep++ % getCount();
        this.callbacks.onPulse?.(0.82, 'speech', baseIdx);
        // Trigger a couple gentle mid-phrase wavefront pulses matching syllable cadence
        window.setTimeout(() => {
          if (this.isPlaying && this.activeSource === 'speech') {
            this.callbacks.onPulse?.(0.68, 'speech', baseIdx);
          }
        }, 780);
        window.setTimeout(() => {
          if (this.isPlaying && this.activeSource === 'speech') {
            this.callbacks.onPulse?.(0.72, 'speech', baseIdx);
          }
        }, 1620);
      };
      fireSpeech();
      this.seqTimer = window.setInterval(fireSpeech, Math.round((buf.duration + 0.75) * 1000));
      return;
    }

    if (this.activeSource === 'custom' && this.customAudioBuffer) {
      if (!this.sourceBus) return;
      const src = ctx.createBufferSource();
      src.buffer = this.customAudioBuffer;
      src.loop = true;
      src.connect(this.sourceBus);
      src.start(ctx.currentTime + 0.01);
      this.activeBufferSource = src;
      this.callbacks.onPulse?.(0.9, 'custom', 0);
      this.seqTimer = window.setInterval(() => {
        if (!this.isPlaying) return;
        this.callbacks.onPulse?.(0.65, 'custom', this.seqStep++ % getCount());
      }, 1200);
      return;
    }

    if (this.activeSource === 'cello') {
      this.startCelloDrone(ctx);
      this.callbacks.onPulse?.(0.85, 'cello', 0);
      this.seqTimer = window.setInterval(() => {
        if (!this.isPlaying) return;
        const idx = this.seqStep++ % getCount();
        this.callbacks.onPulse?.(0.55, 'cello', idx);
      }, 1500);
      return;
    }

    if (this.activeSource === 'clap') {
      const fire = () => {
        if (!this.isPlaying || !this.ctx) return;
        const count = getCount();
        const idx = this.seqStep++ % count;
        this.playHandClap(this.ctx, this.ctx.currentTime + 0.01);
        this.callbacks.onPulse?.(1.0, 'clap', idx);
      };
      fire();
      this.seqTimer = window.setInterval(fire, 2200);
      return;
    }

    if (this.activeSource === 'arpeggio') {
      // Luminous acoustic guitar / concert harp arpeggio in D Dorian / A minor 9
      const notes = [
        146.83, // D3
        220.0, // A3
        261.63, // C4
        329.63, // E4
        392.0, // G4
        329.63, // E4
        293.66, // D4
        220.0, // A3
        174.61, // F3
        220.0, // A3
        261.63, // C4
        329.63, // E4
        440.0, // A4
        392.0, // G4
        329.63, // E4
        261.63, // C4
      ];
      const fireNote = () => {
        if (!this.isPlaying || !this.ctx) return;
        const freq = notes[this.seqStep % notes.length];
        const accent = this.seqStep % 4 === 0 ? 1.0 : 0.74;
        const srcIdx = this.seqStep % getCount();
        this.playPluckedString(this.ctx, this.ctx.currentTime + 0.01, freq, accent);
        this.callbacks.onPulse?.(accent * 0.85, 'arpeggio', srcIdx);
        this.seqStep++;
      };
      fireNote();
      this.seqTimer = window.setInterval(fireNote, 360);
      return;
    }

    if (this.activeSource === 'rimshot') {
      // Crisp studio percussion groove (rests allow hearing room tail clearly)
      const pattern = [1.0, 0, 0.55, 0, 0.85, 0, 0, 0.45, 0, 0, 0, 0];
      const fireHit = () => {
        if (!this.isPlaying || !this.ctx) return;
        const vel = pattern[this.seqStep % pattern.length];
        if (vel > 0) {
          const srcIdx = this.seqStep % getCount();
          this.playSnareRimshot(this.ctx, this.ctx.currentTime + 0.01, vel);
          this.callbacks.onPulse?.(vel, 'rimshot', srcIdx);
        }
        this.seqStep++;
      };
      fireHit();
      this.seqTimer = window.setInterval(fireHit, 220);
      return;
    }

    if (this.activeSource === 'quartet') {
      // M28: Spatial 4-Part Mix Studio — 4 simultaneous procedural instruments routed to the 4 independent 3D stage orbs
      // 16-step D Dorian / Fmaj7 chamber cycle (340 ms per 8th-note step)
      const harpNotes: Array<number | 0> = [
        293.66, 0, 349.23, 440.0, 0, 523.25, 440.0, 0,
        349.23, 0, 392.0, 440.0, 0, 587.33, 523.25, 0,
      ]; // Voice 0: Lead Harp (Stage C · Amber)
      const violinNotes: Array<number | 0> = [
        0, 659.25, 0, 587.33, 659.25, 0, 783.99, 659.25,
        0, 587.33, 659.25, 0, 880.0, 0, 783.99, 659.25,
      ]; // Voice 1: Violin I Arpeggio (Stage L · Emerald)
      const celloBass: Array<number | 0> = [
        73.42, 0, 0, 0, 110.0, 0, 0, 0,
        87.31, 0, 0, 0, 98.0, 0, 110.0, 0,
      ]; // Voice 2: Warm Cello Bass (Stage R · Rose)
      const chimeNotes: Array<number | 0> = [
        0, 0, 0, 0, 1174.66, 0, 0, 0,
        0, 0, 0, 0, 1318.51, 0, 0, 0,
      ]; // Voice 3: Balcony Chime (Rear Balcony · Violet)

      const fireQuartetStep = () => {
        if (!this.isPlaying || !this.ctx) return;
        const step = this.seqStep % 16;
        const now = this.ctx.currentTime + 0.01;
        const getDest = (vIdx: number) =>
          this.quartetChannels[vIdx]?.gain ?? this.sourceBus ?? null;
        const isVoiceEnabled = (vIdx: number) =>
          this.quartetSpatial[vIdx] ? this.quartetSpatial[vIdx].enabled : true;

        // Map raw 0..3 voice index to active orb index in scene3d
        const resolveOrbIdx = (vIdx: number): number => {
          const activeList = this.pendingSim?.activeSources;
          if (!activeList || activeList.length === 0) return vIdx;
          const found = activeList.findIndex((s) => s.id === `src-${vIdx}`);
          return found >= 0 ? found : vIdx % activeList.length;
        };

        // Voice 0: Lead Harp
        const hFreq = harpNotes[step];
        if (hFreq > 0 && isVoiceEnabled(0)) {
          const dest = getDest(0);
          if (dest) {
            this.playPluckedString(this.ctx, now, hFreq, step % 4 === 0 ? 0.72 : 0.56, dest);
            this.callbacks.onPulse?.(0.86, 'quartet', resolveOrbIdx(0));
          }
        }

        // Voice 1: Violin I Arpeggio
        const vFreq = violinNotes[step];
        if (vFreq > 0 && isVoiceEnabled(1)) {
          const dest = getDest(1);
          if (dest) {
            this.playBowedViolinNote(this.ctx, now, vFreq, 0.42, 0.56, dest);
            this.callbacks.onPulse?.(0.76, 'quartet', resolveOrbIdx(1));
          }
        }

        // Voice 2: Warm Cello Bass
        const cFreq = celloBass[step];
        if (cFreq > 0 && isVoiceEnabled(2)) {
          const dest = getDest(2);
          if (dest) {
            this.playBowedCelloBassNote(this.ctx, now, cFreq, 0.54, 1.25, dest);
            this.callbacks.onPulse?.(0.88, 'quartet', resolveOrbIdx(2));
          }
        }

        // Voice 3: Balcony Chime
        const bFreq = chimeNotes[step];
        if (bFreq > 0 && isVoiceEnabled(3)) {
          const dest = getDest(3);
          if (dest) {
            this.playBalconyChime(this.ctx, now, bFreq, 0.48, dest);
            this.callbacks.onPulse?.(0.92, 'quartet', resolveOrbIdx(3));
          }
        }

        this.seqStep++;
      };

      fireQuartetStep();
      this.seqTimer = window.setInterval(fireQuartetStep, 340);
    }
  }

  private stopActiveBufferSource(): void {
    if (this.activeBufferSource) {
      try {
        this.activeBufferSource.stop();
        this.activeBufferSource.disconnect();
      } catch {
        // ignore already stopped
      }
      this.activeBufferSource = null;
    }
  }

  public stopLoop(): void {
    this.isPlaying = false;
    if (this.seqTimer !== null) {
      window.clearInterval(this.seqTimer);
      this.seqTimer = null;
    }
    this.stopActiveBufferSource();
    if (this.celloNodes) {
      this.celloNodes.stop();
      this.celloNodes = null;
    }
  }

  /**
   * Returns current live audio output RMS level in [0, 1] for visual meters & glow.
   */
  public getOutputLevel(): number {
    if (!this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.timeData);
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const s = this.timeData[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    return Math.min(1, rms * 3.8);
  }

  // ===================== PROCEDURAL DRY SYNTHESIS =====================

  private playHandClap(ctx: AudioContext, startTime: number): void {
    if (!this.sourceBus || !this.noiseBuffer) return;

    // 3 micro-flam bursts mimicking natural palms striking
    const offsets = [0, 0.0085, 0.018];
    const gains = [0.85, 0.65, 1.0];

    offsets.forEach((off, idx) => {
      const t = startTime + off;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1150 + idx * 140, t);
      bp.Q.setValueAtTime(1.25, t);

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(420, t);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(gains[idx] * 0.85, t + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + (idx === 2 ? 0.055 : 0.016));

      src.connect(bp);
      bp.connect(hp);
      hp.connect(env);
      env.connect(this.sourceBus!);

      src.start(t, Math.random() * 0.5, 0.08);
    });

    // Subtle palm-cup air thump (280 Hz -> 140 Hz)
    const body = ctx.createOscillator();
    body.type = 'triangle';
    body.frequency.setValueAtTime(290, startTime);
    body.frequency.exponentialRampToValueAtTime(135, startTime + 0.025);

    const bodyEnv = ctx.createGain();
    bodyEnv.gain.setValueAtTime(0.28, startTime);
    bodyEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.03);

    body.connect(bodyEnv);
    bodyEnv.connect(this.sourceBus);
    body.start(startTime);
    body.stop(startTime + 0.035);
  }

  private playPluckedString(
    ctx: AudioContext,
    startTime: number,
    freq: number,
    velocity: number,
    destNode?: AudioNode
  ): void {
    const target = destNode ?? this.sourceBus;
    if (!target || !this.noiseBuffer) return;

    // Warm plucked harp / classical guitar: layered harmonics with faster high-partial damping
    const partials = [
      { mult: 1, amp: 0.48, decay: 1.45, type: 'triangle' as OscillatorType },
      { mult: 2, amp: 0.24, decay: 0.92, type: 'sine' as OscillatorType },
      { mult: 3, amp: 0.12, decay: 0.52, type: 'sine' as OscillatorType },
      { mult: 4, amp: 0.055, decay: 0.28, type: 'sine' as OscillatorType },
    ];

    const voiceFilter = ctx.createBiquadFilter();
    voiceFilter.type = 'lowpass';
    voiceFilter.frequency.setValueAtTime(Math.min(5200, freq * 9), startTime);
    voiceFilter.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 2.2), startTime + 0.45);
    voiceFilter.Q.value = 0.8;
    voiceFilter.connect(target);

    for (const p of partials) {
      const osc = ctx.createOscillator();
      osc.type = p.type;
      osc.frequency.setValueAtTime(freq * p.mult, startTime);
      // Natural tiny pitch settle on pluck
      osc.frequency.exponentialRampToValueAtTime(freq * p.mult * 0.9985, startTime + 0.03);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(p.amp * velocity, startTime + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + p.decay);

      osc.connect(env);
      env.connect(voiceFilter);
      osc.start(startTime);
      osc.stop(startTime + p.decay + 0.03);
    }

    // Finger-on-nylon pluck transient noise click
    const pluck = ctx.createBufferSource();
    pluck.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2200, startTime);
    bp.Q.value = 1.6;
    const pEnv = ctx.createGain();
    pEnv.gain.setValueAtTime(0.16 * velocity, startTime);
    pEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.012);
    pluck.connect(bp);
    bp.connect(pEnv);
    pEnv.connect(target);
    pluck.start(startTime, Math.random() * 0.5, 0.02);
  }

  /** M28: Expressive bowed Violin I upper-register arpeggio voice */
  private playBowedViolinNote(
    ctx: AudioContext,
    startTime: number,
    freq: number,
    velocity: number,
    durSec: number,
    destNode: AudioNode
  ): void {
    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(freq, startTime);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(freq * 1.003, startTime);

    // Subtle 5.4 Hz violin bow vibrato
    const vib = ctx.createOscillator();
    vib.type = 'sine';
    vib.frequency.setValueAtTime(5.4, startTime);
    const vibDepth = ctx.createGain();
    vibDepth.gain.setValueAtTime(freq * 0.006, startTime);
    vib.connect(vibDepth);
    vibDepth.connect(oscA.frequency);
    vibDepth.connect(oscB.frequency);

    // Violin bridge/body formant shaping
    const bp = ctx.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.setValueAtTime(2400, startTime);
    bp.gain.setValueAtTime(4.0, startTime);
    bp.Q.value = 1.8;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(5400, freq * 5.2), startTime);
    lp.Q.value = 0.9;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(0.28 * velocity, startTime + 0.065);
    env.gain.exponentialRampToValueAtTime(0.18 * velocity, startTime + durSec * 0.65);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + durSec);

    oscA.connect(bp);
    oscB.connect(bp);
    bp.connect(lp);
    lp.connect(env);
    env.connect(destNode);

    oscA.start(startTime);
    oscB.start(startTime);
    vib.start(startTime);
    const stopAt = startTime + durSec + 0.03;
    oscA.stop(stopAt);
    oscB.stop(stopAt);
    vib.stop(stopAt);
  }

  /** M28: Resonant bowed Cello bass progression voice */
  private playBowedCelloBassNote(
    ctx: AudioContext,
    startTime: number,
    freq: number,
    velocity: number,
    durSec: number,
    destNode: AudioNode
  ): void {
    const oscRoot = ctx.createOscillator();
    oscRoot.type = 'sawtooth';
    oscRoot.frequency.setValueAtTime(freq, startTime);

    const oscFifth = ctx.createOscillator();
    oscFifth.type = 'triangle';
    oscFifth.frequency.setValueAtTime(freq * 1.5, startTime);
    const fifthGain = ctx.createGain();
    fifthGain.gain.value = 0.28;

    const bodyPeak = ctx.createBiquadFilter();
    bodyPeak.type = 'peaking';
    bodyPeak.frequency.setValueAtTime(360, startTime);
    bodyPeak.gain.setValueAtTime(4.5, startTime);
    bodyPeak.Q.value = 1.8;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(860, startTime);
    lp.Q.value = 1.1;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(0.42 * velocity, startTime + 0.11);
    env.gain.exponentialRampToValueAtTime(0.26 * velocity, startTime + durSec * 0.72);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + durSec);

    oscRoot.connect(bodyPeak);
    oscFifth.connect(fifthGain);
    fifthGain.connect(bodyPeak);
    bodyPeak.connect(lp);
    lp.connect(env);
    env.connect(destNode);

    oscRoot.start(startTime);
    oscFifth.start(startTime);
    const stopAt = startTime + durSec + 0.04;
    oscRoot.stop(stopAt);
    oscFifth.stop(stopAt);
  }

  /** M28: Shimmering metallic Balcony Chime / orchestral tubular bell voice */
  private playBalconyChime(
    ctx: AudioContext,
    startTime: number,
    freq: number,
    velocity: number,
    destNode: AudioNode
  ): void {
    // Classic resonant bell/chime partial ratios with crisp mallet onset
    const partials = [
      { mult: 1.0, amp: 0.42, decay: 1.95 },
      { mult: 2.0, amp: 0.22, decay: 1.25 },
      { mult: 2.756, amp: 0.14, decay: 0.85 },
      { mult: 4.07, amp: 0.075, decay: 0.42 },
    ];

    for (const p of partials) {
      const f = Math.min(ctx.sampleRate * 0.44, freq * p.mult);
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, startTime);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(p.amp * velocity, startTime + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + p.decay);

      osc.connect(env);
      env.connect(destNode);
      osc.start(startTime);
      osc.stop(startTime + p.decay + 0.04);
    }
  }

  private playSnareRimshot(ctx: AudioContext, startTime: number, velocity: number): void {
    if (!this.sourceBus || !this.noiseBuffer) return;

    // 1. Snare shell crack (240 Hz -> 165 Hz)
    const shell = ctx.createOscillator();
    shell.type = 'triangle';
    shell.frequency.setValueAtTime(255, startTime);
    shell.frequency.exponentialRampToValueAtTime(160, startTime + 0.035);
    const shellEnv = ctx.createGain();
    shellEnv.gain.setValueAtTime(0.55 * velocity, startTime);
    shellEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.065);
    shell.connect(shellEnv);
    shellEnv.connect(this.sourceBus);
    shell.start(startTime);
    shell.stop(startTime + 0.07);

    // 2. Metallic rim ping (1780 Hz + 2890 Hz)
    for (const [f, g] of [
      [1780, 0.22],
      [2890, 0.14],
    ] as const) {
      const rim = ctx.createOscillator();
      rim.type = 'sine';
      rim.frequency.setValueAtTime(f, startTime);
      const rEnv = ctx.createGain();
      rEnv.gain.setValueAtTime(g * velocity, startTime);
      rEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.035);
      rim.connect(rEnv);
      rEnv.connect(this.sourceBus);
      rim.start(startTime);
      rim.stop(startTime + 0.04);
    }

    // 3. Snare wire snap (highpass white noise)
    const wire = ctx.createBufferSource();
    wire.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1900, startTime);
    const wEnv = ctx.createGain();
    wEnv.gain.setValueAtTime(0.58 * velocity, startTime);
    wEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.075);
    wire.connect(hp);
    hp.connect(wEnv);
    wEnv.connect(this.sourceBus);
    wire.start(startTime, Math.random() * 0.5, 0.09);
  }

  private startCelloDrone(ctx: AudioContext): void {
    if (!this.sourceBus) return;
    const now = ctx.currentTime;

    // Warm resonant cello open-fifth + ninth voicing: D2 (73.42), A2 (110), E3 (164.81), A3 (220)
    const freqs = [
      { f: 73.42, gain: 0.28 },
      { f: 110.0, gain: 0.24 },
      { f: 164.81, gain: 0.16 },
      { f: 220.0, gain: 0.11 },
    ];

    const droneBus = ctx.createGain();
    droneBus.gain.setValueAtTime(0.0001, now);
    droneBus.gain.exponentialRampToValueAtTime(0.65, now + 0.55);

    // Cello spruce/maple body formant filters
    const bodyLP = ctx.createBiquadFilter();
    bodyLP.type = 'lowpass';
    bodyLP.frequency.setValueAtTime(1250, now);
    bodyLP.Q.value = 1.4;

    const bodyPeak = ctx.createBiquadFilter();
    bodyPeak.type = 'peaking';
    bodyPeak.frequency.setValueAtTime(420, now);
    bodyPeak.gain.setValueAtTime(4.5, now);
    bodyPeak.Q.value = 2.2;

    // Slow expressive bow-pressure swell LFO
    const swellLfo = ctx.createOscillator();
    swellLfo.type = 'sine';
    swellLfo.frequency.value = 0.24;
    const swellDepth = ctx.createGain();
    swellDepth.gain.value = 260;
    swellLfo.connect(swellDepth);
    swellDepth.connect(bodyLP.frequency);
    swellLfo.start(now);

    // Gentle string vibrato LFO
    const vibLfo = ctx.createOscillator();
    vibLfo.type = 'sine';
    vibLfo.frequency.value = 4.9;
    const vibDepth = ctx.createGain();
    vibDepth.gain.value = 0.85;
    vibLfo.connect(vibDepth);
    vibLfo.start(now);

    const oscs: OscillatorNode[] = [swellLfo, vibLfo];

    for (const v of freqs) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(v.f, now);
      vibDepth.connect(osc.frequency);

      const g = ctx.createGain();
      g.gain.value = v.gain;

      osc.connect(g);
      g.connect(bodyPeak);
      osc.start(now);
      oscs.push(osc);
    }

    bodyPeak.connect(bodyLP);
    bodyLP.connect(droneBus);
    droneBus.connect(this.sourceBus);

    this.celloNodes = {
      stop: () => {
        const t = ctx.currentTime;
        droneBus.gain.cancelScheduledValues(t);
        droneBus.gain.setValueAtTime(Math.max(0.0001, droneBus.gain.value), t);
        droneBus.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        window.setTimeout(() => {
          for (const o of oscs) {
            try {
              o.stop();
              o.disconnect();
            } catch {
              // ignore already stopped
            }
          }
          droneBus.disconnect();
        }, 240);
      },
    };
  }
}
