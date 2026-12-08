/**
 * Multi-Band Parallel 2D FDTD Acoustic Wave Dispersion Solver (Milestone M10)
 *
 * Runs three coupled acoustic wavefields in parallel:
 *   - Low  (125 Hz, Red/Amber):  Long wavelength (λ = 2.74 m), strong diffraction around pillars,
 *                                strongly absorbed by Bass Traps, barely attenuated by air.
 *   - Mid  (1 kHz,  Cyan):       Intermediate wavelength, strongly absorbed by Acoustic Foam & Velvet.
 *   - High (4 kHz,  Violet/Blue): Short wavelength, casts sharp acoustic shadows behind pillars,
 *                                strongly absorbed by Foam & Velvet, highest ISO 9613-1 air attenuation.
 *
 * Supports both CPU Float32Array (240x150) and WebGL2 GPU float FBO (512x320) execution with
 * synchronized Split A/B Untreated vs. Treated rendering and instant band inspection (RGB / 125Hz / 1kHz / 4kHz).
 */

import {
  getBandAbsorption,
  getBandAdmittance,
  computeISO9613AirAttenuation,
} from './materials.js';
import { FDTDSolver, SPEED_OF_SOUND } from './fdtd.js';
import {
  WEBGL2_DEFAULT_NX,
  WEBGL2_DEFAULT_NY,
  WEBGL2_MAX_NX,
  WEBGL2_MAX_NY,
  createSharedWebGL2Context,
  detectWebGL2FloatSupport,
  WebGL2FDTDSolver,
} from './fdtd-webgl.js';

export const DISPERSION_BANDS = [
  {
    id: 'low',
    index: 0,
    label: 'Low 125 Hz',
    shortLabel: '125 Hz',
    nominalHz: 125,
    octaveIndex: 1,
    colorHex: '#ff6b4a',
    rgb: [1.0, 0.28, 0.08],
    description: 'Long-wavelength bass (λ = 2.74 m) — diffracts around pillars, absorbed by Bass Traps.',
  },
  {
    id: 'mid',
    index: 1,
    label: 'Mid 1 kHz',
    shortLabel: '1 kHz',
    nominalHz: 1000,
    octaveIndex: 4,
    colorHex: '#22e6ff',
    rgb: [0.06, 0.92, 1.0],
    description: 'Mid-band presence — moderate diffraction, strongly absorbed by Foam & Velvet.',
  },
  {
    id: 'high',
    index: 2,
    label: 'High 4 kHz',
    shortLabel: '4 kHz',
    nominalHz: 4000,
    octaveIndex: 6,
    colorHex: '#9d7bff',
    rgb: [0.58, 0.32, 1.0],
    description: 'Short-wavelength treble — casts sharp shadows, highest ISO 9613-1 air attenuation.',
  },
];

export const DISPERSION_BAND_MAP = {
  low: DISPERSION_BANDS[0],
  mid: DISPERSION_BANDS[1],
  high: DISPERSION_BANDS[2],
};

export const BAND_VIEW_INDEX = {
  rgb: 0,
  low: 1,
  mid: 2,
  high: 3,
};

/**
 * Compute resolution-aware, Nyquist-safe FDTD wave-number, excitation gain,
 * and ISO 9613-1 per-step air damping parameters for a given dispersion band.
 */
export function getBandGridPhysics(bandOrId, options = {}) {
  const band = typeof bandOrId === 'string' ? DISPERSION_BAND_MAP[bandOrId] || DISPERSION_BANDS[1] : bandOrId;
  const nx = options.nx || 240;
  const worldWidth = options.worldWidth || 24.0;
  const dx = worldWidth / nx;
  const c = options.speedOfSound || SPEED_OF_SOUND;
  const cfl = Math.min(0.68, options.cfl || 0.65);
  const dt = (cfl * dx) / c;

  // Grid-resolvable simulation frequencies strictly ordered fLow < fMid < fHigh with PPW >= 4.4
  // (avoids spatial Nyquist aliasing on 240x150 while preserving genuine diffraction contrast)
  let simFreqHz;
  if (band.id === 'low') {
    simFreqHz = band.nominalHz; // Exact 125 Hz (λ = 2.74 m)
  } else if (band.id === 'mid') {
    simFreqHz = Math.min(band.nominalHz, c / (8.5 * dx));
  } else {
    simFreqHz = Math.min(band.nominalHz, c / (4.4 * dx));
  }

  const wavelengthMeters = c / simFreqHz;
  const physicalWavelengthMeters = c / band.nominalHz;
  const ppw = wavelengthMeters / dx;

  // Spatial Gaussian source footprint scaled to wavelength so high frequencies stay sharp
  const radiusCells = Math.max(0.95, Math.min(2.2, (wavelengthMeters * 0.10) / dx));
  const radiusMeters = radiusCells * dx;
  const kSigma = ((2 * Math.PI * simFreqHz) / c) * radiusMeters;

  // Analytical 2D cylindrical Green's function amplitude normalization so all 3 bands have
  // balanced free-field pressure amplitude at equal distance across both 240x150 and 512x320 grids.
  const refDx = 24.0 / 240;
  const excitationGain =
    ((simFreqHz * Math.sqrt(dx)) / (380 * Math.sqrt(refDx))) *
    Math.pow(1.5 / radiusCells, 2.0) *
    Math.exp(0.5 * kSigma * kSigma) *
    0.64;

  // ISO 9613-1 atmospheric attenuation converted to exact FDTD per-step damping:
  // Intensity I(r) = I0 * exp(-m * r) => 2 * d_air / (c * dt) = m => d_air = 0.5 * m * c * dt
  const iso9613 = computeISO9613AirAttenuation(
    band.nominalHz,
    options.tempC ?? 20.0,
    options.rhPct ?? 50.0,
    options.pressureKPa ?? 101.325
  );
  const airDamping = 0.5 * iso9613.mNpPerM * c * dt;

  return {
    band,
    id: band.id,
    nominalHz: band.nominalHz,
    simFreqHz,
    wavelengthMeters,
    physicalWavelengthMeters,
    ppw,
    radiusCells,
    excitationGain,
    iso9613,
    airDamping,
    dx,
    dt,
    cfl,
    getWallAbsorption: (materialId) => getBandAbsorption(materialId, band.nominalHz),
    getWallAdmittance: (materialId) => getBandAdmittance(materialId, band.nominalHz),
  };
}

/* ── CPU 3-Band Parallel FDTD Solver ───────────────────────────────────────── */

export class MultiBandFDTDSolver {
  constructor(options = {}) {
    this.nx = options.nx || 240;
    this.ny = options.ny || 150;
    this.worldWidth = options.worldWidth || 24.0;
    this.worldHeight = options.worldHeight || 15.0;
    this.dx = this.worldWidth / this.nx;
    this.dy = this.worldHeight / this.ny;
    this.c = options.speedOfSound || SPEED_OF_SOUND;
    this.cfl = Math.min(0.68, options.cfl || 0.65);
    this.dt = (this.cfl * this.dx) / this.c;
    this.size = this.nx * this.ny;

    this.isMultiBand = true;
    this.isGPU = false;
    this.backend = 'cpu-multiband';

    this.bandPhysics = {};
    this.bands = {};
    this.bandList = [];

    for (const band of DISPERSION_BANDS) {
      const phys = getBandGridPhysics(band, {
        nx: this.nx,
        worldWidth: this.worldWidth,
        cfl: this.cfl,
        speedOfSound: this.c,
        tempC: options.tempC,
        rhPct: options.rhPct,
        pressureKPa: options.pressureKPa,
      });
      this.bandPhysics[band.id] = phys;

      const solver = new FDTDSolver({
        nx: this.nx,
        ny: this.ny,
        worldWidth: this.worldWidth,
        worldHeight: this.worldHeight,
        speedOfSound: this.c,
        cfl: this.cfl,
        pmlThickness: options.pmlThickness,
        energyDecay: options.energyDecay,
        airDamping: phys.airDamping,
        referenceFreqHz: band.nominalHz,
      });
      this.bands[band.id] = solver;
      this.bandList.push(solver);
    }

    this.solidMask = this.bands.low.solidMask;
    this.stepCount = 0;
    this.time = 0;
  }

  get sources() {
    return this.bands.mid.sources;
  }

  set sources(list) {
    const arr = Array.isArray(list) ? list : [];
    for (const solver of this.bandList) {
      solver.sources = arr.length === 0 ? [] : arr.slice();
    }
  }

  worldToGridX(wx) {
    return this.bands.low.worldToGridX(wx);
  }

  worldToGridY(wy) {
    return this.bands.low.worldToGridY(wy);
  }

  gridToWorldX(gx) {
    return this.bands.low.gridToWorldX(gx);
  }

  gridToWorldY(gy) {
    return this.bands.low.gridToWorldY(gy);
  }

  resetFields() {
    for (const solver of this.bandList) {
      solver.resetFields();
    }
    this.stepCount = 0;
    this.time = 0;
  }

  clearEnergy() {
    for (const solver of this.bandList) {
      solver.clearEnergy();
    }
  }

  /**
   * Rasterize walls independently into each band using its genuine ISO 354 band absorption
   * and locally-reacting Robin boundary admittance (125 Hz, 1 kHz, 4 kHz).
   */
  rasterizeWalls(walls) {
    for (const band of DISPERSION_BANDS) {
      this.bands[band.id].rasterizeWalls(walls, band.nominalHz);
    }
    this.solidMask = this.bands.low.solidMask;
  }

  addSource(sourceConfig) {
    const type = sourceConfig.type || 'ricker';
    const baseAmp = sourceConfig.amplitude ?? 1.8;
    const freqRatio = sourceConfig.frequency ? Math.max(0.7, Math.min(1.4, sourceConfig.frequency / 380)) : 1.0;
    const commonPeakSec = type === 'ricker' ? (sourceConfig.peakTimeSec ?? 1.15 / this.bandPhysics.low.simFreqHz) : null;

    const added = {};
    for (const band of DISPERSION_BANDS) {
      const phys = this.bandPhysics[band.id];
      const fBand = type === 'sine' ? phys.simFreqHz * freqRatio : phys.simFreqHz;
      const ampBand = baseAmp * phys.excitationGain;
      const dur =
        sourceConfig.durationSteps ??
        (type === 'sine'
          ? Infinity
          : commonPeakSec != null
            ? Math.ceil((commonPeakSec + 1.35 / fBand) / this.dt) + 2
            : 48);

      added[band.id] = this.bands[band.id].addSource({
        x: sourceConfig.x,
        y: sourceConfig.y,
        type,
        amplitude: ampBand,
        frequency: fBand,
        durationSteps: dur,
        radiusCells: phys.radiusCells,
        peakTimeSec: commonPeakSec,
        delaySec: sourceConfig.delaySec || 0,
        delaySteps: sourceConfig.delaySteps,
        phaseRad: sourceConfig.phaseRad || 0,
      });
    }
    return added;
  }

  injectPulse(wx, wy, amplitude = 2.6, type = 'ricker', _frequency = 380, extra = null) {
    const delaySec = (extra && extra.delaySec) || 0;
    const delaySteps = extra && extra.delaySteps != null ? extra.delaySteps : undefined;
    const phaseRad = (extra && extra.phaseRad) || 0;

    if (type === 'impulse') {
      for (const band of DISPERSION_BANDS) {
        const phys = this.bandPhysics[band.id];
        this.bands[band.id].injectPulse(wx, wy, amplitude * phys.excitationGain * 0.9, 'impulse', phys.simFreqHz, {
          radiusCells: phys.radiusCells,
          delaySec,
          delaySteps,
          phaseRad,
        });
      }
      return;
    }

    // Align all 3 Ricker wavelet crests at the exact same peak instant tPeak = 1.15 / fLow
    // so the broadband pulse leaves the source together and splits chromatically via physics!
    const commonPeakSec = type === 'ricker' ? 1.15 / this.bandPhysics.low.simFreqHz : null;
    for (const band of DISPERSION_BANDS) {
      const phys = this.bandPhysics[band.id];
      this.bands[band.id].injectPulse(wx, wy, amplitude * phys.excitationGain, type, phys.simFreqHz, {
        radiusCells: phys.radiusCells,
        peakTimeSec: commonPeakSec,
        delaySec,
        delaySteps,
        phaseRad,
      });
    }
  }

  step(numSteps = 1) {
    for (let i = 0; i < this.bandList.length; i++) {
      this.bandList[i].step(numSteps);
    }
    this.stepCount = this.bands.low.stepCount;
    this.time = this.bands.low.time;
  }

  sampleBandPressures(wx, wy) {
    return {
      low: this.bands.low.samplePressure(wx, wy),
      mid: this.bands.mid.samplePressure(wx, wy),
      high: this.bands.high.samplePressure(wx, wy),
    };
  }

  samplePressure(wx, wy) {
    const pL = this.bands.low.samplePressure(wx, wy);
    const pM = this.bands.mid.samplePressure(wx, wy);
    const pH = this.bands.high.samplePressure(wx, wy);
    return (pL + pM + pH) / Math.SQRT3;
  }

  getBandEnergies() {
    const low = this.bands.low.getTotalEnergy();
    const mid = this.bands.mid.getTotalEnergy();
    const high = this.bands.high.getTotalEnergy();
    return { low, mid, high, total: low + mid + high };
  }

  getTotalEnergy() {
    return this.getBandEnergies().total;
  }

  getBandAccumulatedEnergyInRadius(bandId, wx, wy, radiusMeters = 0.7) {
    const s = this.bands[bandId];
    return s ? s.getAccumulatedEnergyInRadius(wx, wy, radiusMeters) : 0;
  }

  getAccumulatedEnergyInRadius(wx, wy, radiusMeters = 0.7) {
    const low = this.bands.low.getAccumulatedEnergyInRadius(wx, wy, radiusMeters);
    const mid = this.bands.mid.getAccumulatedEnergyInRadius(wx, wy, radiusMeters);
    const high = this.bands.high.getAccumulatedEnergyInRadius(wx, wy, radiusMeters);
    return { low, mid, high, total: low + mid + high };
  }

  checkStability() {
    let stable = true;
    let maxAbs = 0;
    const perBand = {};

    for (const band of DISPERSION_BANDS) {
      const s = this.bands[band.id];
      const res = s.checkStability();
      let energyFinite = true;
      for (let i = 0; i < s.energyMap.length; i++) {
        if (!Number.isFinite(s.energyMap[i])) {
          energyFinite = false;
          break;
        }
      }
      const ok = res.stable && energyFinite;
      perBand[band.id] = { stable: ok, maxAbs: res.maxAbs, energyFinite };
      if (!ok) stable = false;
      if (res.maxAbs > maxAbs) maxAbs = res.maxAbs;
    }

    return { stable, maxAbs, bands: perBand };
  }

  dispose() {}
}

/* ── WebGL2 GPU 3-Band Parallel FDTD Solver (up to 512x320) ────────────────── */

export class WebGL2MultiBandFDTDSolver {
  constructor(options = {}) {
    this.nx = Math.min(WEBGL2_MAX_NX, Math.max(16, options.nx || WEBGL2_DEFAULT_NX));
    this.ny = Math.min(WEBGL2_MAX_NY, Math.max(16, options.ny || WEBGL2_DEFAULT_NY));
    this.worldWidth = options.worldWidth || 24.0;
    this.worldHeight = options.worldHeight || 15.0;
    this.dx = this.worldWidth / this.nx;
    this.dy = this.worldHeight / this.ny;
    this.c = options.speedOfSound || SPEED_OF_SOUND;
    this.cfl = Math.min(0.68, options.cfl || 0.65);
    this.dt = (this.cfl * this.dx) / this.c;
    this.size = this.nx * this.ny;

    this.isMultiBand = true;
    this.backend = 'webgl2-multiband';
    this.isGPU = false;
    this.precisionFormat = null;
    this.fallbackReason = null;

    this._ownsSharedGL = false;
    this._sharedGL = options.sharedGL || null;

    if (!this._sharedGL) {
      const created = createSharedWebGL2Context({ initialWidth: this.nx, initialHeight: this.ny });
      if (created.supported) {
        this._sharedGL = created;
        this._ownsSharedGL = true;
      } else {
        this.fallbackReason = created.reason || 'webgl2-unavailable';
      }
    }

    this.bandPhysics = {};
    this.bands = {};
    this.bandList = [];

    let allReady = Boolean(this._sharedGL && this._sharedGL.supported);
    for (const band of DISPERSION_BANDS) {
      const phys = getBandGridPhysics(band, {
        nx: this.nx,
        worldWidth: this.worldWidth,
        cfl: this.cfl,
        speedOfSound: this.c,
        tempC: options.tempC,
        rhPct: options.rhPct,
        pressureKPa: options.pressureKPa,
      });
      this.bandPhysics[band.id] = phys;

      const solver = new WebGL2FDTDSolver({
        nx: this.nx,
        ny: this.ny,
        worldWidth: this.worldWidth,
        worldHeight: this.worldHeight,
        speedOfSound: this.c,
        cfl: this.cfl,
        pmlThickness: options.pmlThickness,
        energyDecay: options.energyDecay,
        airDamping: phys.airDamping,
        referenceFreqHz: band.nominalHz,
        sharedGL: this._sharedGL,
      });
      if (!solver.isGPU) {
        allReady = false;
        this.fallbackReason = this.fallbackReason || solver.fallbackReason || 'fbo-init-failed';
      }
      this.bands[band.id] = solver;
      this.bandList.push(solver);
    }

    this.isGPU = allReady;
    this.precisionFormat = allReady && this._sharedGL ? this._sharedGL.format : null;
    this.solidMask = this.bands.low.solidMask;
    this.stepCount = 0;
    this.time = 0;
  }

  get canvas() {
    return this._sharedGL ? this._sharedGL.canvas : null;
  }

  get sources() {
    return this.bands.mid.sources;
  }

  set sources(list) {
    const arr = Array.isArray(list) ? list : [];
    for (const solver of this.bandList) {
      solver.sources = arr.length === 0 ? [] : arr.slice();
    }
  }

  worldToGridX(wx) {
    return this.bands.low.worldToGridX(wx);
  }

  worldToGridY(wy) {
    return this.bands.low.worldToGridY(wy);
  }

  gridToWorldX(gx) {
    return this.bands.low.gridToWorldX(gx);
  }

  gridToWorldY(gy) {
    return this.bands.low.gridToWorldY(gy);
  }

  resetFields() {
    for (const solver of this.bandList) {
      solver.resetFields();
    }
    this.stepCount = 0;
    this.time = 0;
  }

  clearEnergy() {
    for (const solver of this.bandList) {
      solver.clearEnergy();
    }
  }

  rasterizeWalls(walls) {
    for (const band of DISPERSION_BANDS) {
      this.bands[band.id].rasterizeWalls(walls, band.nominalHz);
    }
    this.solidMask = this.bands.low.solidMask;
  }

  addSource(sourceConfig) {
    const type = sourceConfig.type || 'ricker';
    const baseAmp = sourceConfig.amplitude ?? 1.8;
    const freqRatio = sourceConfig.frequency ? Math.max(0.7, Math.min(1.4, sourceConfig.frequency / 380)) : 1.0;
    const commonPeakSec = type === 'ricker' ? (sourceConfig.peakTimeSec ?? 1.15 / this.bandPhysics.low.simFreqHz) : null;

    const added = {};
    for (const band of DISPERSION_BANDS) {
      const phys = this.bandPhysics[band.id];
      const fBand = type === 'sine' ? phys.simFreqHz * freqRatio : phys.simFreqHz;
      const ampBand = baseAmp * phys.excitationGain;
      const dur =
        sourceConfig.durationSteps ??
        (type === 'sine'
          ? Infinity
          : commonPeakSec != null
            ? Math.ceil((commonPeakSec + 1.35 / fBand) / this.dt) + 2
            : Math.round(48 * (this.nx / 240)));

      added[band.id] = this.bands[band.id].addSource({
        x: sourceConfig.x,
        y: sourceConfig.y,
        type,
        amplitude: ampBand,
        frequency: fBand,
        durationSteps: dur,
        radiusCells: phys.radiusCells,
        peakTimeSec: commonPeakSec,
        delaySec: sourceConfig.delaySec || 0,
        delaySteps: sourceConfig.delaySteps,
        phaseRad: sourceConfig.phaseRad || 0,
        bypassResAmpScale: true,
      });
    }
    return added;
  }

  injectPulse(wx, wy, amplitude = 2.6, type = 'ricker', _frequency = 380, extra = null) {
    const delaySec = (extra && extra.delaySec) || 0;
    const delaySteps = extra && extra.delaySteps != null ? extra.delaySteps : undefined;
    const phaseRad = (extra && extra.phaseRad) || 0;

    if (type === 'impulse') {
      for (const band of DISPERSION_BANDS) {
        const phys = this.bandPhysics[band.id];
        this.bands[band.id].injectPulse(wx, wy, amplitude * phys.excitationGain * 0.9, 'impulse', phys.simFreqHz, {
          radiusCells: phys.radiusCells,
          delaySec,
          delaySteps,
          phaseRad,
          bypassResAmpScale: true,
        });
      }
      return;
    }

    const commonPeakSec = type === 'ricker' ? 1.15 / this.bandPhysics.low.simFreqHz : null;
    for (const band of DISPERSION_BANDS) {
      const phys = this.bandPhysics[band.id];
      this.bands[band.id].injectPulse(wx, wy, amplitude * phys.excitationGain, type, phys.simFreqHz, {
        radiusCells: phys.radiusCells,
        peakTimeSec: commonPeakSec,
        delaySec,
        delaySteps,
        phaseRad,
        bypassResAmpScale: true,
      });
    }
  }

  step(numSteps = 1) {
    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) return;
    for (let i = 0; i < this.bandList.length; i++) {
      this.bandList[i].step(numSteps);
    }
    this.stepCount = this.bands.low.stepCount;
    this.time = this.bands.low.time;
  }

  sampleBandPressures(wx, wy) {
    return {
      low: this.bands.low.samplePressure(wx, wy),
      mid: this.bands.mid.samplePressure(wx, wy),
      high: this.bands.high.samplePressure(wx, wy),
    };
  }

  samplePressure(wx, wy) {
    // Sample mid + low cheaply on GPU (2 single-texel reads) for live SPL meter
    const pL = this.bands.low.samplePressure(wx, wy);
    const pM = this.bands.mid.samplePressure(wx, wy);
    return (pL + pM) * 0.7071;
  }

  /**
   * Single-pass WebGL2 Tri-Band RGB / Single-Band Inspector visualization with Split A/B support.
   */
  renderVisualization(options = {}) {
    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) return null;

    const { gl, canvas, programs, vao } = this._sharedGL;
    const vis = programs.visualizeMultiband;
    if (!vis) return null;

    const outW = Math.min(1024, Math.max(this.nx, Math.round(options.outputWidth || this.nx)));
    const outH = Math.min(640, Math.max(this.ny, Math.round(options.outputHeight || this.ny)));

    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW;
      canvas.height = outH;
    }

    const secondary =
      options.secondarySolver && options.secondarySolver.isGPU && options.secondarySolver.isMultiBand
        ? options.secondarySolver
        : this;
    const splitEnabled = Boolean(
      options.splitEnabled && options.secondarySolver && options.secondarySolver.isGPU && options.secondarySolver.isMultiBand
    );

    const bandViewKey = options.bandView || 'rgb';
    const bandViewIdx = typeof bandViewKey === 'number' ? bandViewKey : (BAND_VIEW_INDEX[bandViewKey] ?? 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, outW, outH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(vis.program);

    const bindTex = (unit, tex, uniformLoc) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(uniformLoc, unit);
    };

    bindTex(0, this.bands.low._stateTex[this.bands.low._readIdx], vis.uniforms.uLowPrimary);
    bindTex(1, this.bands.mid._stateTex[this.bands.mid._readIdx], vis.uniforms.uMidPrimary);
    bindTex(2, this.bands.high._stateTex[this.bands.high._readIdx], vis.uniforms.uHighPrimary);
    bindTex(3, this.bands.low._boundaryTex, vis.uniforms.uBoundaryPrimary);

    bindTex(4, secondary.bands.low._stateTex[secondary.bands.low._readIdx], vis.uniforms.uLowSecondary);
    bindTex(5, secondary.bands.mid._stateTex[secondary.bands.mid._readIdx], vis.uniforms.uMidSecondary);
    bindTex(6, secondary.bands.high._stateTex[secondary.bands.high._readIdx], vis.uniforms.uHighSecondary);
    bindTex(7, secondary.bands.low._boundaryTex, vis.uniforms.uBoundarySecondary);

    const resHeatScale = 240 / this.nx;
    gl.uniform2i(vis.uniforms.uGridSize, this.nx, this.ny);
    gl.uniform1i(vis.uniforms.uSplitEnabled, splitEnabled ? 1 : 0);
    gl.uniform1f(vis.uniforms.uSplitRatio, options.splitRatio ?? 0.5);
    gl.uniform1i(vis.uniforms.uShowWave, options.showWave ? 1 : 0);
    gl.uniform1i(vis.uniforms.uShowHeat, options.showHeat ? 1 : 0);
    gl.uniform1i(vis.uniforms.uBandView, bandViewIdx);
    gl.uniform1f(vis.uniforms.uWaveGain, options.waveGain ?? 1.15);
    gl.uniform1f(vis.uniforms.uHeatGain, options.heatGain ?? (0.24 * resHeatScale));

    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);

    return canvas;
  }

  dispose() {
    for (const solver of this.bandList) {
      if (solver && solver.dispose) solver.dispose();
    }
    this.isGPU = false;
    if (this._ownsSharedGL && this._sharedGL && this._sharedGL.dispose) {
      this._sharedGL.dispose();
    }
    this._ownsSharedGL = false;
  }
}

/* ── Adaptive Multi-Band Factory (GPU 512x320 -> CPU 240x150 Fallback) ─────── */

export function createMultiBandSolverPair(options = {}) {
  const preferredMode = options.preferredMode || 'webgl2';
  const worldWidth = options.worldWidth || 24.0;
  const worldHeight = options.worldHeight || 15.0;
  const gpuNx = Math.min(WEBGL2_MAX_NX, options.gpuNx || WEBGL2_DEFAULT_NX);
  const gpuNy = Math.min(WEBGL2_MAX_NY, options.gpuNy || WEBGL2_DEFAULT_NY);
  const cpuNx = options.cpuNx || 240;
  const cpuNy = options.cpuNy || 150;

  let fallbackReason = null;

  if (preferredMode === 'webgl2') {
    const sharedGL = createSharedWebGL2Context({ initialWidth: gpuNx, initialHeight: gpuNy });
    if (sharedGL.supported) {
      const primary = new WebGL2MultiBandFDTDSolver({
        nx: gpuNx,
        ny: gpuNy,
        worldWidth,
        worldHeight,
        sharedGL,
      });
      const untreated = new WebGL2MultiBandFDTDSolver({
        nx: gpuNx,
        ny: gpuNy,
        worldWidth,
        worldHeight,
        sharedGL,
      });
      if (primary.isGPU && untreated.isGPU) {
        return {
          mode: 'webgl2',
          multiBand: true,
          gpuSupported: true,
          precision: sharedGL.format,
          fallbackReason: null,
          sharedGL,
          primary,
          untreated,
          dispose() {
            primary.dispose();
            untreated.dispose();
            sharedGL.dispose();
          },
        };
      }
      fallbackReason = primary.fallbackReason || untreated.fallbackReason || 'fbo-init-failed';
      primary.dispose();
      untreated.dispose();
      sharedGL.dispose();
    } else {
      fallbackReason = sharedGL.reason || 'webgl2-unsupported';
    }
  }

  const primary = new MultiBandFDTDSolver({ nx: cpuNx, ny: cpuNy, worldWidth, worldHeight });
  const untreated = new MultiBandFDTDSolver({ nx: cpuNx, ny: cpuNy, worldWidth, worldHeight });

  const gpuSupported = preferredMode === 'cpu' ? detectWebGL2FloatSupport().supported : false;

  return {
    mode: 'cpu',
    multiBand: true,
    gpuSupported,
    precision: 'Float32',
    fallbackReason,
    sharedGL: null,
    primary,
    untreated,
    dispose() {},
  };
}
