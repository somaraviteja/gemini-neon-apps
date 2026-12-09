/**
 * Cascade Reactor (GCP Edition) — Web Audio Live Traffic Flow, Wire Snap & Shield Sonification
 */

export class GcpAudioTelemetry {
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
    if (this.enabled) this._start();
    else this._stop();
    return this.enabled;
  }

  _start() {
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
      this.droneGain.gain.value = 0.018;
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

  _stop() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.droneGain) this.droneGain.gain.setTargetAtTime(0.0001, now, 0.05);
    if (this.stressGain) this.stressGain.gain.setTargetAtTime(0.0001, now, 0.05);
  }

  update(telemetry) {
    if (!this.enabled || !this.ctx || !this.droneOsc) return;
    const now = this.ctx.currentTime;
    const pitch = 96 + Math.min(170, (telemetry.effectiveTotalInflowRps / 4500) * 62);
    this.droneOsc.frequency.setTargetAtTime(pitch, now, 0.08);
    this.droneGain.gain.setTargetAtTime(
      telemetry.cleanDemandRps > 0 ? 0.02 : 0.003,
      now,
      0.08
    );

    const stress = Math.max(
      0,
      Math.min(1, (100 - telemetry.goodputPct) / 70 + (telemetry.retryAmplification - 1.15) * 0.45)
    );
    this.stressOsc.frequency.setTargetAtTime(pitch * 1.414, now, 0.08);
    this.stressGain.gain.setTargetAtTime(0.0001 + stress * 0.024, now, 0.08);
  }

  playSnap(freqA = 660, freqB = 880) {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freqA, now);
    osc.frequency.exponentialRampToValueAtTime(freqB, now + 0.065);
    g.gain.setValueAtTime(0.045, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  playShock() {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.3);
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  playSuccess() {
    this.playSnap(523.25, 1046.5);
  }
}
