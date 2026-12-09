/**
 * LightCone Cloud — Web Audio DWDM Optical Carrier & Quorum Wavefront Sonification
 * Lets engineers literally HEAR the speed of light around Planet Earth:
 * each replica emits a crystalline optical carrier ping at its real millisecond RTT delay
 * (scaled 3.2× so a 100ms transoceanic RTT spans a perceptible 320ms stereo cadence),
 * culminating in a warm harmonic chord at the exact Quorum Commit Horizon!
 */

export class OpticalSonarSynth {
  constructor() {
    this.ctx = null;
    this.enabled = false;
  }

  ensureContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) {
      this.ensureContext();
      this.playConfirmChime();
    }
    return this.enabled;
  }

  playConfirmChime() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._ping(now, 587.33, 0.08, 0.05, 0);
    this._ping(now + 0.07, 880.0, 0.12, 0.05, 0);
  }

  /**
   * Auditions a full distributed write quorum across Earth's optical cables!
   */
  playQuorumWavefront(spacetime) {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + 0.015;
    const TIME_STRETCH = 0.0034; // 100 ms physical RTT -> 0.34 s perceptible acoustic delay
    const scaleNotes = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66];

    // Origin dispatch pulse
    this._ping(now, 440, 0.09, 0.06, 0);

    spacetime.replicaWavefronts.forEach((wf, idx) => {
      if (!wf.reachable || !Number.isFinite(wf.ackReturnMs)) return;
      const delaySec = Math.min(1.6, wf.ackReturnMs * TIME_STRETCH);
      const freq = scaleNotes[idx % scaleNotes.length];
      const pan = Math.max(-0.85, Math.min(0.85, (idx % 2 === 0 ? -1 : 1) * 0.45));
      this._ping(now + delaySec, freq, 0.11, 0.045, pan);
    });

    if (spacetime.hasQuorum && Number.isFinite(spacetime.coordinatorCommitMs)) {
      const commitSec = Math.min(1.7, spacetime.coordinatorCommitMs * TIME_STRETCH);
      // Warm major-9th Quorum Lock Chord
      this._ping(now + commitSec, 523.25, 0.24, 0.055, -0.25);
      this._ping(now + commitSec, 659.25, 0.24, 0.05, 0.25);
      this._ping(now + commitSec, 783.99, 0.28, 0.05, 0);
    } else {
      // Dissonant quorum-lost warning
      this._ping(now + 0.25, 233.08, 0.32, 0.07, 0, 'sawtooth');
      this._ping(now + 0.31, 220.0, 0.35, 0.07, 0, 'sawtooth');
    }
  }

  playCableSeverSnap() {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._ping(now, 190, 0.14, 0.08, 0, 'triangle');
    this._ping(now + 0.03, 132, 0.18, 0.07, 0, 'sawtooth');
  }

  _ping(when, freqHz, durationSec, gainPeak, panVal = 0, type = 'sine') {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqHz, when);

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(gainPeak, when + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + durationSec);

    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(panVal, when);
      osc.connect(gain);
      gain.connect(panner);
      panner.connect(ctx.destination);
    } else {
      osc.connect(gain);
      gain.connect(ctx.destination);
    }

    osc.start(when);
    osc.stop(when + durationSec + 0.02);
  }
}
