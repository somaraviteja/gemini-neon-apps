/**
 * Cascade Reactor — Web Audio Hydrodynamic Turbine, Cavitation & Relief-Valve Synth
 * Audibly sonifies production cluster health:
 *   - Smooth 110 Hz harmonic turbine drone when flow is laminar
 *   - Rising pitch & dissonant cavitation crackle during retry storms / queue saturation
 *   - Crisp pneumatic valve click on resilience valve toggle or cache stampede water-hammer
 */

export class ReactorAudioSynth {
  constructor() {
    this.ctx = null;
    this.droneOsc = null;
    this.droneGain = null;
    this.stressOsc = null;
    this.stressGain = null;
    this.enabled = false;
  }

  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) {
      this._startEngine();
    } else {
      this._stopEngine();
    }
    return this.enabled;
  }

  _startEngine() {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx) this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});

    if (!this.droneOsc) {
      this.droneOsc = this.ctx.createOscillator();
      this.droneGain = this.ctx.createGain();
      this.droneOsc.type = 'triangle';
      this.droneOsc.frequency.value = 110;
      this.droneGain.gain.value = 0.022;
      this.droneOsc.connect(this.droneGain);
      this.droneGain.connect(this.ctx.destination);
      this.droneOsc.start();

      this.stressOsc = this.ctx.createOscillator();
      this.stressGain = this.ctx.createGain();
      this.stressOsc.type = 'sawtooth';
      this.stressOsc.frequency.value = 165;
      this.stressGain.gain.value = 0.0001;
      this.stressOsc.connect(this.stressGain);
      this.stressGain.connect(this.ctx.destination);
      this.stressOsc.start();
    }
  }

  _stopEngine() {
    if (this.droneGain && this.ctx) {
      this.droneGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.05);
    }
    if (this.stressGain && this.ctx) {
      this.stressGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.05);
    }
  }

  updateTelemetry(telemetry) {
    if (!this.enabled || !this.ctx || !this.droneOsc) return;
    const now = this.ctx.currentTime;
    const loadPitch = 98 + Math.min(180, (telemetry.effectiveTotalInflowRps / 3000) * 65);
    this.droneOsc.frequency.setTargetAtTime(loadPitch, now, 0.08);
    this.droneGain.gain.setTargetAtTime(0.024, now, 0.08);

    // Dissonant tritone cavitation harmonic when retry amplification > 1.25x or goodput < 85%
    const stressLevel = Math.max(
      0,
      Math.min(1, (100 - telemetry.goodputPct) / 70 + (telemetry.retryAmplification - 1.15) * 0.5)
    );
    this.stressOsc.frequency.setTargetAtTime(loadPitch * 1.414, now, 0.08);
    this.stressGain.gain.setTargetAtTime(0.0001 + stressLevel * 0.026, now, 0.08);
  }

  playWaterHammer() {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.34);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.38);
  }

  playValveClick() {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(740, now);
    osc.frequency.exponentialRampToValueAtTime(990, now + 0.06);
    g.gain.setValueAtTime(0.045, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }
}
