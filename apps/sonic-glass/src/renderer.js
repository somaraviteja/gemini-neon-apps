/**
 * Museum-Grade Dark-Obsidian Precision Acoustic Viewport & Telemetry Chart Renderer
 *
 * Layers:
 * 1. Architectural obsidian background & calibrated 1-meter blueprint coordinate grid
 * 2. HDR luminous FDTD pressure wavefield (electric cyan / indigo / incandescent amber interference caustics)
 * 3. Optional standing-wave caustic energy-density heatmap overlay
 * 4. Crisp glowing early-reflection ray ribbons (0..4 bounces) with bounce nodes
 * 5. Material-coded architectural walls (bevel marble, crystal glass, wedge foam, drape velvet, oak grain, bass trap)
 * 6. Draggable Split-Screen Untreated vs. Treated optical divider & badges
 * 7. Draggable Sound Source emitter & rotatable Listener Binaural Head with orientation cone
 * 8. CAD Draw / Brush / Erase interactive preview overlays
 * 9. Dedicated HiDPI HUD mini-chart renderers (Schroeder EDC + Frequency Response / Band RT60)
 */

import { getMaterial, OCTAVE_BANDS } from './materials.js';
import { WORLD_WIDTH, WORLD_HEIGHT } from './presets.js';
import { generateQRDDiffuser, generateCurvedArc } from './cad-primitives.js';
import {
  COVERAGE_METRIC_SPECS,
  writeCoverageHeatmapRGBA,
  extractCoverageContours,
} from './coverage.js';
import { AcousticView3D, VIEW_MODES } from './view3d.js';

/**
 * Precompute 512-entry HDR perceptual pressure LUT:
 * Index 0..255 = negative rarefaction (indigo -> luminous magenta-violet -> glowing amber-gold peak)
 * Index 256..511 = positive compression (deep sapphire -> electric cyan -> incandescent ice-white peak)
 */
function buildWaveLUT() {
  const lut = new Uint8ClampedArray(512 * 4);
  for (let i = 0; i < 512; i++) {
    const signed = (i - 255.5) / 255.5; // [-1, +1]
    const mag = Math.abs(signed);
    const g = Math.pow(mag, 0.78);
    let r = 0, gr = 0, b = 0, a = 0;

    if (signed >= 0) {
      // Positive compression: deep cobalt -> electric cyan -> pinpoint ice-white peak only at >0.82
      const core = Math.max(0, (mag - 0.78) / 0.22);
      r = Math.min(255, Math.round(12 * g + 210 * core * core));
      gr = Math.min(255, Math.round(212 * g + 43 * core));
      b = Math.min(255, Math.round(255 * Math.pow(mag, 0.62)));
      a = Math.min(240, Math.round(235 * Math.pow(mag, 0.74)));
    } else {
      // Negative rarefaction: royal indigo -> violet -> warm luminous amber-gold crests
      const warm = Math.max(0, (mag - 0.42) / 0.58);
      r = Math.min(255, Math.round(78 * g + 172 * Math.pow(warm, 0.95)));
      gr = Math.min(255, Math.round(36 * g + 134 * Math.pow(warm, 1.25)));
      b = Math.min(255, Math.round(225 * g * (1 - 0.72 * warm) + 28 * warm));
      a = Math.min(235, Math.round(228 * Math.pow(mag, 0.78)));
    }

    const o = i * 4;
    lut[o] = r;
    lut[o + 1] = gr;
    lut[o + 2] = b;
    lut[o + 3] = a;
  }
  return lut;
}

/**
 * Precompute 256-entry standing-wave caustic energy heatmap LUT (deep violet -> copper -> amber-gold)
 */
function buildHeatmapLUT() {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const g = Math.pow(t, 0.78);
    const r = Math.min(255, Math.round(245 * Math.pow(t, 0.55)));
    const gr = Math.min(255, Math.round(165 * Math.pow(Math.max(0, t - 0.22) / 0.78, 0.95)));
    const b = Math.min(255, Math.round(135 * Math.sin(t * Math.PI) * 0.42 + 120 * Math.pow(Math.max(0, t - 0.8) / 0.2, 1.5)));
    const a = Math.min(185, Math.round(185 * g));
    const o = i * 4;
    lut[o] = r;
    lut[o + 1] = gr;
    lut[o + 2] = b;
    lut[o + 3] = a;
  }
  return lut;
}

/**
 * Precompute 512-entry premultiplied spectral LUT for each dispersion band:
 *   0 = Low 125 Hz (Red / Warm Amber)
 *   1 = Mid 1 kHz  (Electric Cyan / Ocean Teal)
 *   2 = High 4 kHz (Electric Violet / Cobalt Blue)
 * Stores [R, G, B, A] in 0..255 matching WEBGL2_MULTIBAND_VISUALIZE_SHADER.
 */
function buildBandWaveLUT(bandIdx) {
  const lut = new Uint8ClampedArray(512 * 4);
  const weight = bandIdx === 2 ? 0.92 : 0.88;
  for (let i = 0; i < 512; i++) {
    const mapped = (i - 255.5) / 255.5;
    const mag = Math.abs(mapped);
    if (mag <= 0.002) continue;

    const g = Math.pow(mag, 0.76);
    const core = Math.max(0, (mag - 0.76) / 0.24);
    const core2 = core * core;
    const a = Math.min(0.95, 0.92 * Math.pow(mag, 0.74)) * weight;

    let r = 0, gr = 0, b = 0;
    if (bandIdx === 0) {
      r = (mapped >= 0 ? 1.0 : 0.96) * g;
      gr = (mapped >= 0 ? 0.24 : 0.48) * g + 0.44 * core2;
      b = (mapped >= 0 ? 0.08 : 0.07) * g + 0.28 * core2;
    } else if (bandIdx === 1) {
      r = (mapped >= 0 ? 0.06 : 0.04) * g + 0.52 * core2;
      gr = (mapped >= 0 ? 0.92 : 0.62) * g + 0.08 * core2;
      b = (mapped >= 0 ? 1.0 : 0.86) * g;
    } else {
      r = (mapped >= 0 ? 0.60 : 0.26) * g + 0.32 * core2;
      gr = (mapped >= 0 ? 0.30 : 0.34) * g + 0.42 * core2;
      b = (mapped >= 0 ? 1.0 : 0.98) * g;
    }

    const o = i * 4;
    lut[o] = Math.min(255, Math.round(Math.min(1, r * a) * 255));
    lut[o + 1] = Math.min(255, Math.round(Math.min(1, gr * a) * 255));
    lut[o + 2] = Math.min(255, Math.round(Math.min(1, b * a) * 255));
    lut[o + 3] = Math.min(255, Math.round(a * 255));
  }
  return lut;
}

function buildBandHeatLUT(bandIdx) {
  const lut = new Uint8ClampedArray(256 * 4);
  const tint = bandIdx === 0 ? [0.98, 0.34, 0.09] : bandIdx === 1 ? [0.08, 0.85, 0.96] : [0.54, 0.30, 0.98];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const g = Math.pow(t, 0.78) * 0.76;
    const o = i * 4;
    lut[o] = Math.min(255, Math.round(tint[0] * g * 255));
    lut[o + 1] = Math.min(255, Math.round(tint[1] * g * 255));
    lut[o + 2] = Math.min(255, Math.round(tint[2] * g * 255));
    lut[o + 3] = Math.min(255, Math.round(g * 255));
  }
  return lut;
}

export class AcousticRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);

    this.waveLUT = buildWaveLUT();
    this.heatLUT = buildHeatmapLUT();
    this.bandWaveLUTs = [buildBandWaveLUT(0), buildBandWaveLUT(1), buildBandWaveLUT(2)];
    this.bandHeatLUTs = [buildBandHeatLUT(0), buildBandHeatLUT(1), buildBandHeatLUT(2)];

    // Offscreen ImageData buffers for smooth bilinear upscaling of FDTD grids
    this._offCanvas = null;
    this._offCtx = null;
    this._offImageData = null;

    this._heatCanvas = null;
    this._heatCtx = null;
    this._heatImageData = null;

    this._modeCanvas = null;
    this._modeCtx = null;
    this._modeImageData = null;
    this._modeCacheKey = null;

    this._covCanvas = null;
    this._covCtx = null;
    this._covImageData = null;
    this._covCacheKey = null;

    this._covUntreatedCanvas = null;
    this._covUntreatedCtx = null;
    this._covUntreatedImageData = null;
    this._covUntreatedCacheKey = null;

    this._cov3dCanvas = null;
    this._cov3dCtx = null;
    this._cov3dCacheKey = null;

    this._floorFieldCanvas = null;
    this._floorFieldCtx = null;
    this.view3d = new AcousticView3D();

    // Viewport transform cache (world meters <-> CSS pixels)
    this.view = {
      width: 1200,
      height: 750,
      scale: 45,
      offsetX: 60,
      offsetY: 35,
      safeLeft: 60,
      safeRight: 1140,
      safeTop: 32,
      safeBottom: 704,
      centerX: 600,
      centerY: 375,
    };
  }

  resize(hudCollapsed = false, leftCollapsed = false) {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(280, Math.floor(rect.width));
    const cssH = Math.max(220, Math.floor(rect.height));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);

    if (this.canvas.width !== Math.floor(cssW * this.dpr) || this.canvas.height !== Math.floor(cssH * this.dpr)) {
      this.canvas.width = Math.floor(cssW * this.dpr);
      this.canvas.height = Math.floor(cssH * this.dpr);
    }

    // Reserve unobstructed safe stage margins around Left CAD Dock & Right Telemetry HUD
    const isNarrow = cssW < 768;
    const padLeft = isNarrow ? 26 : leftCollapsed ? 32 : cssW > 1024 ? 222 : 186;
    const padRight = isNarrow ? 16 : hudCollapsed ? 32 : cssW > 1024 ? 324 : 282;
    const padTop = isNarrow ? 56 : 32;
    const padBottom = isNarrow ? 24 : 46;

    const availW = Math.max(220, cssW - padLeft - padRight);
    const availH = Math.max(180, cssH - padTop - padBottom);
    const scale = Math.min(availW / WORLD_WIDTH, availH / WORLD_HEIGHT);

    this.view = {
      width: cssW,
      height: cssH,
      scale,
      offsetX: padLeft + (availW - WORLD_WIDTH * scale) * 0.5,
      offsetY: padTop + (availH - WORLD_HEIGHT * scale) * 0.5,
      safeLeft: padLeft,
      safeRight: cssW - padRight,
      safeTop: padTop,
      safeBottom: cssH - padBottom,
      centerX: padLeft + availW * 0.5,
      centerY: padTop + availH * 0.5,
    };
  }

  worldToScreen(wx, wy) {
    return {
      x: this.view.offsetX + wx * this.view.scale,
      y: this.view.offsetY + wy * this.view.scale,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.view.offsetX) / this.view.scale,
      y: (sy - this.view.offsetY) / this.view.scale,
    };
  }

  _ensureOffscreen(nx, ny) {
    if (this._offCanvas && this._offCanvas.width === nx && this._offCanvas.height === ny) return;
    this._offCanvas = document.createElement('canvas');
    this._offCanvas.width = nx;
    this._offCanvas.height = ny;
    this._offCtx = this._offCanvas.getContext('2d');
    this._offImageData = this._offCtx.createImageData(nx, ny);

    this._heatCanvas = document.createElement('canvas');
    this._heatCanvas.width = nx;
    this._heatCanvas.height = ny;
    this._heatCtx = this._heatCanvas.getContext('2d');
    this._heatImageData = this._heatCtx.createImageData(nx, ny);
  }

  /**
   * Render pressure wavefield & optional caustic heatmap from one or two FDTD solvers (Split A/B).
   */
  _renderFieldImage(fdtdPrimary, fdtdUntreated, splitEnabled, splitRatio, showWave, showHeat) {
    const nx = fdtdPrimary.nx;
    const ny = fdtdPrimary.ny;
    this._ensureOffscreen(nx, ny);

    const splitGridX = splitEnabled ? Math.floor(splitRatio * nx) : -1;
    const waveData = this._offImageData.data;
    const heatData = this._heatImageData.data;
    const waveLUT = this.waveLUT;
    const heatLUT = this.heatLUT;

    // Balanced HDR gain preserving fine cyan/indigo/amber interference caustics without white blow-out
    const waveGain = 1.08;
    const heatGain = 0.22;

    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      for (let x = 0; x < nx; x++) {
        const i = row + x;
        const solver = splitEnabled && fdtdUntreated && x < splitGridX ? fdtdUntreated : fdtdPrimary;
        const o = i * 4;

        if (solver.solidMask[i]) {
          waveData[o + 3] = 0;
          heatData[o + 3] = 0;
          continue;
        }

        if (showWave) {
          const p = solver.pCurr[i] * waveGain;
          // Soft HDR tone-map tanh into [-1, 1]
          const mapped = Math.tanh(p);
          const lutIdx = Math.max(0, Math.min(511, Math.floor((mapped + 1) * 255.5))) * 4;
          waveData[o] = waveLUT[lutIdx];
          waveData[o + 1] = waveLUT[lutIdx + 1];
          waveData[o + 2] = waveLUT[lutIdx + 2];
          waveData[o + 3] = waveLUT[lutIdx + 3];
        } else {
          waveData[o + 3] = 0;
        }

        if (showHeat) {
          const e = solver.energyMap[i] * heatGain;
          const norm = Math.tanh(Math.sqrt(Math.max(0, e)) * 0.85);
          const hIdx = Math.max(0, Math.min(255, Math.floor(norm * 255))) * 4;
          heatData[o] = heatLUT[hIdx];
          heatData[o + 1] = heatLUT[hIdx + 1];
          heatData[o + 2] = heatLUT[hIdx + 2];
          heatData[o + 3] = heatLUT[hIdx + 3];
        } else {
          heatData[o + 3] = 0;
        }
      }
    }

    if (showHeat) this._heatCtx.putImageData(this._heatImageData, 0, 0);
    if (showWave) this._offCtx.putImageData(this._offImageData, 0, 0);
  }

  /**
   * Render 3-band parallel RGB dispersion wavefield & spectral caustic energy map on CPU Canvas2D
   * (supports Tri-Band RGB composite or inspecting any single band: low 125Hz / mid 1kHz / high 4kHz + Split A/B).
   */
  _renderMultiBandFieldImage(solverPrimary, solverUntreated, splitEnabled, splitRatio, showWave, showHeat, bandView = 'rgb') {
    const nx = solverPrimary.nx;
    const ny = solverPrimary.ny;
    this._ensureOffscreen(nx, ny);

    const splitGridX = splitEnabled ? Math.floor(splitRatio * nx) : -1;
    const waveData = this._offImageData.data;
    const heatData = this._heatImageData.data;
    const [lutL, lutM, lutH] = this.bandWaveLUTs;
    const [hLutL, hLutM, hLutH] = this.bandHeatLUTs;

    const waveGain = 1.15;
    const heatGain = 0.24;
    const viewIdx = bandView === 'low' ? 1 : bandView === 'mid' ? 2 : bandView === 'high' ? 3 : 0;

    const pL1 = solverPrimary.bands.low.pCurr;
    const pM1 = solverPrimary.bands.mid.pCurr;
    const pH1 = solverPrimary.bands.high.pCurr;
    const eL1 = solverPrimary.bands.low.energyMap;
    const eM1 = solverPrimary.bands.mid.energyMap;
    const eH1 = solverPrimary.bands.high.energyMap;
    const s1 = solverPrimary.solidMask;

    const hasSec = Boolean(splitEnabled && solverUntreated && solverUntreated.isMultiBand);
    const pL2 = hasSec ? solverUntreated.bands.low.pCurr : pL1;
    const pM2 = hasSec ? solverUntreated.bands.mid.pCurr : pM1;
    const pH2 = hasSec ? solverUntreated.bands.high.pCurr : pH1;
    const eL2 = hasSec ? solverUntreated.bands.low.energyMap : eL1;
    const eM2 = hasSec ? solverUntreated.bands.mid.energyMap : eM1;
    const eH2 = hasSec ? solverUntreated.bands.high.energyMap : eH1;
    const s2 = hasSec ? solverUntreated.solidMask : s1;

    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      for (let x = 0; x < nx; x++) {
        const i = row + x;
        const useSec = hasSec && x < splitGridX;
        const o = i * 4;

        if ((useSec ? s2[i] : s1[i])) {
          waveData[o] = 0;
          waveData[o + 1] = 0;
          waveData[o + 2] = 0;
          waveData[o + 3] = 0;
          heatData[o] = 0;
          heatData[o + 1] = 0;
          heatData[o + 2] = 0;
          heatData[o + 3] = 0;
          continue;
        }

        if (showWave) {
          if (viewIdx === 0) {
            const idxL = Math.max(0, Math.min(511, Math.floor((Math.tanh((useSec ? pL2[i] : pL1[i]) * waveGain) + 1) * 255.5))) * 4;
            const idxM = Math.max(0, Math.min(511, Math.floor((Math.tanh((useSec ? pM2[i] : pM1[i]) * waveGain) + 1) * 255.5))) * 4;
            const idxH = Math.max(0, Math.min(511, Math.floor((Math.tanh((useSec ? pH2[i] : pH1[i]) * waveGain) + 1) * 255.5))) * 4;

            // Optical screen blend matching WebGL2 Tri-Band shader
            waveData[o] = 255 - (((255 - lutL[idxL]) * (255 - lutM[idxM]) * (255 - lutH[idxH])) / 65025);
            waveData[o + 1] = 255 - (((255 - lutL[idxL + 1]) * (255 - lutM[idxM + 1]) * (255 - lutH[idxH + 1])) / 65025);
            waveData[o + 2] = 255 - (((255 - lutL[idxL + 2]) * (255 - lutM[idxM + 2]) * (255 - lutH[idxH + 2])) / 65025);
            waveData[o + 3] = 255;
          } else {
            const pArr = viewIdx === 1 ? (useSec ? pL2 : pL1) : viewIdx === 2 ? (useSec ? pM2 : pM1) : (useSec ? pH2 : pH1);
            const lut = this.bandWaveLUTs[viewIdx - 1];
            const idx = Math.max(0, Math.min(511, Math.floor((Math.tanh(pArr[i] * waveGain) + 1) * 255.5))) * 4;
            waveData[o] = lut[idx];
            waveData[o + 1] = lut[idx + 1];
            waveData[o + 2] = lut[idx + 2];
            waveData[o + 3] = 255;
          }
        } else {
          waveData[o + 3] = 0;
        }

        if (showHeat) {
          if (viewIdx === 0) {
            const iL = Math.max(0, Math.min(255, Math.floor(Math.tanh(Math.sqrt(Math.max(0, (useSec ? eL2[i] : eL1[i]) * heatGain)) * 0.85) * 255))) * 4;
            const iM = Math.max(0, Math.min(255, Math.floor(Math.tanh(Math.sqrt(Math.max(0, (useSec ? eM2[i] : eM1[i]) * heatGain)) * 0.85) * 255))) * 4;
            const iH = Math.max(0, Math.min(255, Math.floor(Math.tanh(Math.sqrt(Math.max(0, (useSec ? eH2[i] : eH1[i]) * heatGain)) * 0.85) * 255))) * 4;

            heatData[o] = 255 - (((255 - hLutL[iL]) * (255 - hLutM[iM]) * (255 - hLutH[iH])) / 65025);
            heatData[o + 1] = 255 - (((255 - hLutL[iL + 1]) * (255 - hLutM[iM + 1]) * (255 - hLutH[iH + 1])) / 65025);
            heatData[o + 2] = 255 - (((255 - hLutL[iL + 2]) * (255 - hLutM[iM + 2]) * (255 - hLutH[iH + 2])) / 65025);
            heatData[o + 3] = 255;
          } else {
            const eArr = viewIdx === 1 ? (useSec ? eL2 : eL1) : viewIdx === 2 ? (useSec ? eM2 : eM1) : (useSec ? eH2 : eH1);
            const hLut = this.bandHeatLUTs[viewIdx - 1];
            const idx = Math.max(0, Math.min(255, Math.floor(Math.tanh(Math.sqrt(Math.max(0, eArr[i] * heatGain)) * 0.85) * 255))) * 4;
            heatData[o] = hLut[idx];
            heatData[o + 1] = hLut[idx + 1];
            heatData[o + 2] = hLut[idx + 2];
            heatData[o + 3] = 255;
          }
        } else {
          heatData[o + 3] = 0;
        }
      }
    }

    if (showHeat) this._heatCtx.putImageData(this._heatImageData, 0, 0);
    if (showWave) this._offCtx.putImageData(this._offImageData, 0, 0);
  }

  /**
   * Composite the active live 2D FDTD wavefield & caustic heatmap (GPU 512x320 or CPU 240x150,
   * Single-Band or Tri-Band RGB, plus Split A/B) onto an offscreen canvas for 3D floor projection.
   */
  _prepareFloorFieldCanvas(state) {
    if (!state.fdtd) return null;
    const splitEnabled = Boolean(state.splitCompare);
    const splitRatio = state.splitRatio ?? 0.5;
    const bandView = state.bandView || 'rgb';
    const showWave = Boolean(state.showWavefield);
    const showHeat = Boolean(state.showHeatmap);
    if (!showWave && !showHeat) return null;

    if (state.fdtd.isGPU) {
      return state.fdtd.renderVisualization({
        secondarySolver: splitEnabled ? state.fdtdUntreated : null,
        splitEnabled,
        splitRatio,
        showWave,
        showHeat,
        bandView,
        outputWidth: 384,
        outputHeight: 240,
      });
    }

    const nx = state.fdtd.nx || 240;
    const ny = state.fdtd.ny || 150;
    if (!this._floorFieldCanvas || this._floorFieldCanvas.width !== nx || this._floorFieldCanvas.height !== ny) {
      this._floorFieldCanvas = document.createElement('canvas');
      this._floorFieldCanvas.width = nx;
      this._floorFieldCanvas.height = ny;
      this._floorFieldCtx = this._floorFieldCanvas.getContext('2d');
    }

    if (state.fdtd.isMultiBand) {
      this._renderMultiBandFieldImage(
        state.fdtd,
        state.fdtdUntreated,
        splitEnabled,
        splitRatio,
        showWave,
        showHeat,
        bandView
      );
    } else {
      this._renderFieldImage(
        state.fdtd,
        state.fdtdUntreated,
        splitEnabled,
        splitRatio,
        showWave,
        showHeat
      );
    }

    const fctx = this._floorFieldCtx;
    fctx.clearRect(0, 0, nx, ny);
    if (showHeat && this._heatCanvas) {
      fctx.save();
      fctx.globalCompositeOperation = 'screen';
      fctx.globalAlpha = showWave ? 0.34 : 0.92;
      fctx.drawImage(this._heatCanvas, 0, 0, nx, ny);
      fctx.restore();
    }
    if (showWave && this._offCanvas) {
      fctx.save();
      fctx.globalCompositeOperation = 'screen';
      fctx.globalAlpha = 0.98;
      fctx.drawImage(this._offCanvas, 0, 0, nx, ny);
      fctx.restore();
    }
    return this._floorFieldCanvas;
  }

  render(state) {
    const ctx = this.ctx;
    const { width, height, scale, offsetX, offsetY } = this.view;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // M18 + M19: 3D Isometric Orbit or 1st-Person Listener POV Walkthrough Viewport (with 3D floor Coverage Heatmap projection!)
    if (state.viewMode === VIEW_MODES.ISO_3D || state.viewMode === VIEW_MODES.POV_WALK) {
      const floorField = this._prepareFloorFieldCanvas(state);
      const coverageFloor = this._prepareCoverageFloorCanvas(state);
      this.view3d.render(ctx, state, this.view, floorField, coverageFloor);
      ctx.restore();
      return;
    }

    // 1. Deep dark-obsidian architectural backdrop with subtle radial vignette
    const bgGrad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.48,
      Math.min(width, height) * 0.1,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.72
    );
    bgGrad.addColorStop(0, '#0a101c');
    bgGrad.addColorStop(0.6, '#060a12');
    bgGrad.addColorStop(1, '#03050a');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // 2. Calibrated architectural blueprint grid (1m major, 0.5m minor)
    this._drawGrid(ctx);

    const worldX = offsetX;
    const worldY = offsetY;
    const worldW = WORLD_WIDTH * scale;
    const worldH = WORLD_HEIGHT * scale;

    const splitEnabled = Boolean(state.splitCompare);
    const splitRatio = state.splitRatio ?? 0.5;
    const splitScreenX = worldX + splitRatio * worldW;
    const bandView = state.bandView || 'rgb';
    const coverageActive = Boolean(state.showCoverage && state.coverageScan);

    // 2b. M19 Spatial Audience Coverage Heatmap (bilinear interpolated, strictly interior-masked, with iso-contours)
    if (coverageActive) {
      this._drawCoverageHeatmap2D(ctx, state, worldX, worldY, worldW, worldH, splitEnabled, splitScreenX);
    }

    // 3. FDTD Luminous Wavefield + Standing-Wave Caustic Heatmap (WebGL2 GPU or CPU Canvas2D, Single or Tri-Band)
    if (state.showWavefield || state.showHeatmap) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const waveScreenAlpha = coverageActive ? 0.56 : 1.0;

      if (state.fdtd && state.fdtd.isGPU) {
        const gpuCanvas = state.fdtd.renderVisualization({
          secondarySolver: splitEnabled ? state.fdtdUntreated : null,
          splitEnabled,
          splitRatio,
          showWave: state.showWavefield,
          showHeat: state.showHeatmap,
          bandView,
          outputWidth: Math.round(worldW * this.dpr),
          outputHeight: Math.round(worldH * this.dpr),
        });
        if (gpuCanvas) {
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = waveScreenAlpha;
          ctx.drawImage(gpuCanvas, worldX, worldY, worldW, worldH);
          ctx.restore();
        }
      } else if (state.fdtd && state.fdtd.isMultiBand) {
        this._renderMultiBandFieldImage(
          state.fdtd,
          state.fdtdUntreated,
          splitEnabled,
          splitRatio,
          state.showWavefield,
          state.showHeatmap,
          bandView
        );

        if (state.showHeatmap) {
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = (state.showWavefield ? 0.30 : 0.90) * waveScreenAlpha;
          ctx.drawImage(this._heatCanvas, worldX, worldY, worldW, worldH);
          ctx.restore();
        }

        if (state.showWavefield) {
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = 0.98 * waveScreenAlpha;
          ctx.drawImage(this._offCanvas, worldX, worldY, worldW, worldH);
          ctx.restore();
        }
      } else {
        this._renderFieldImage(
          state.fdtd,
          state.fdtdUntreated,
          splitEnabled,
          splitRatio,
          state.showWavefield,
          state.showHeatmap
        );

        if (state.showHeatmap) {
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = (state.showWavefield ? 0.30 : 0.90) * waveScreenAlpha;
          ctx.drawImage(this._heatCanvas, worldX, worldY, worldW, worldH);
          ctx.restore();
        }

        if (state.showWavefield) {
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = 0.95 * waveScreenAlpha;
          ctx.drawImage(this._offCanvas, worldX, worldY, worldW, worldH);
          ctx.restore();
        }
      }
    }

    // 3b. M15 Standing-Wave Pressure & Nodal Line Overlay (strictly masked to interior air cells)
    if (state.showModes && state.activeModeField) {
      this._drawStandingWaveOverlay(
        ctx,
        state.activeModeField,
        state.animTime,
        worldX,
        worldY,
        worldW,
        worldH,
        state.room.listener,
        Boolean(state.modeExciting)
      );
    }

    // 4. Early-Reflection Glowing Ray Ribbons (clipped per side if Split A/B is active)
    if (state.showRays) {
      if (splitEnabled && state.rayResultUntreated) {
        // Left: Untreated rays
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitScreenX, height);
        ctx.clip();
        if (state.ensembleEntriesUntreated && state.ensembleEntriesUntreated.length > 1) {
          this._drawEnsembleSecondaryRays(ctx, state.ensembleEntriesUntreated, state.selectedSourceId);
        }
        this._drawRays(ctx, state.rayResultUntreated.visualPaths, true);
        ctx.restore();

        // Right: Treated rays
        ctx.save();
        ctx.beginPath();
        ctx.rect(splitScreenX, 0, width - splitScreenX, height);
        ctx.clip();
        if (state.ensembleEntries && state.ensembleEntries.length > 1) {
          this._drawEnsembleSecondaryRays(ctx, state.ensembleEntries, state.selectedSourceId);
        }
        this._drawRays(ctx, state.rayResult.visualPaths, false);
        ctx.restore();
      } else if (state.rayResult) {
        if (state.ensembleEntries && state.ensembleEntries.length > 1) {
          this._drawEnsembleSecondaryRays(ctx, state.ensembleEntries, state.selectedSourceId);
        }
        this._drawRays(ctx, state.rayResult.visualPaths, false);
      }
    }

    // 5. Whispering Gallery subtle focal markers (if present)
    if (state.room.ellipse) {
      this._drawEllipseFoci(ctx, state.room.ellipse);
    }

    // 6. Architectural Walls Color-Coded by Material (incl. stepped QRD diffusers & smooth Curved Arcs)
    if (splitEnabled && state.wallsUntreated) {
      // Left side: Untreated walls
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitScreenX, height);
      ctx.clip();
      this._drawWalls(ctx, state.wallsUntreated, state.hoveredWallId, state.hoveredGroupId, state.tool);
      ctx.restore();

      // Right side: Treated walls
      ctx.save();
      ctx.beginPath();
      ctx.rect(splitScreenX, 0, width - splitScreenX, height);
      ctx.clip();
      this._drawWalls(ctx, state.room.walls, state.hoveredWallId, state.hoveredGroupId, state.tool);
      ctx.restore();
    } else {
      this._drawWalls(ctx, state.room.walls, state.hoveredWallId, state.hoveredGroupId, state.tool);
    }

    // 7. CAD Draw-Wall / QRD Diffuser / Curved Arc Rubber Band Preview + Snap-to-Vertex Indicator
    if (state.drawDraft) {
      if (state.drawDraft.kind === 'qrd') {
        this._drawQRDDraft(ctx, state.drawDraft, state.selectedMaterial);
      } else if (state.drawDraft.kind === 'arc') {
        this._drawArcDraft(ctx, state.drawDraft, state.selectedMaterial);
      } else {
        this._drawWallDraft(ctx, state.drawDraft, state.selectedMaterial);
      }
    }
    if (state.snapVertex && state.snapVertex.snapped) {
      this._drawSnapMarker(ctx, state.snapVertex);
    }

    // 8. Split-Screen A/B Optical Divider Bar & Badges
    if (splitEnabled) {
      this._drawSplitDivider(ctx, splitScreenX, worldY, worldH, state.activeAudioMode);
    }

    // 8b. Tri-Band Spectral Dispersion Key Pill (only when Multi-Band mode is active)
    if (state.fdtd && state.fdtd.isMultiBand) {
      this._drawDispersionKey(ctx, worldX, worldY, worldW, worldH, splitEnabled, bandView);
    }

    // 8c. Active Room Eigenmode Overlay Badge Pill
    if (state.showModes && state.activeModeField) {
      this._drawActiveModePill(
        ctx,
        state.activeModeField.mode,
        worldX,
        worldY,
        worldW,
        worldH,
        splitEnabled,
        Boolean(state.modeExciting)
      );
    }

    // 9. Sound Source(s) (Solo or Multi-Source S1..S6 Ensemble) & Rotatable Binaural Listener Head
    if (state.sources && state.sources.length > 1) {
      const selectedId = state.selectedSourceId || state.sources[0].id;
      let selectedSrc = null;
      for (let i = 0; i < state.sources.length; i++) {
        const src = state.sources[i];
        if (src.id === selectedId) {
          selectedSrc = src;
          continue;
        }
        this._drawEnsembleSource(
          ctx,
          src,
          state.animTime,
          state.audioPlaying,
          state.audioLevel,
          false,
          state.hoverSourceId === src.id
        );
      }
      if (selectedSrc) {
        this._drawEnsembleSource(
          ctx,
          selectedSrc,
          state.animTime,
          state.audioPlaying,
          state.audioLevel,
          true,
          state.hoverSourceId === selectedSrc.id
        );
      }
    } else {
      this._drawSource(
        ctx,
        state.room.source,
        state.animTime,
        state.audioPlaying,
        state.audioLevel,
        state.sourceElevationDeg || 0
      );
    }
    this._drawListener(ctx, state.room.listener, state.hoverTarget === 'listener' || state.hoverTarget === 'listener-rot');

    // 10. M19 Audience Coverage Best Seat Marker, Legend Pill & Live Hover Telemetry Readout
    if (coverageActive) {
      const covMetric = state.coverageMetric || 'c80';
      if (state.coverageScan.bestSeat) {
        this._drawBestSeatMarker(ctx, state.coverageScan.bestSeat, covMetric, state.animTime || 0);
      }
      this._drawCoverageLegendPill(
        ctx,
        state.coverageScan,
        covMetric,
        worldX,
        worldY,
        worldW,
        worldH,
        splitEnabled,
        Boolean(state.showModes && state.activeModeField)
      );
      if (state.coverageHover) {
        this._drawCoverageHoverTooltip(ctx, state.coverageHover, covMetric);
      }
    }

    ctx.restore();
  }

  _drawDispersionKey(ctx, worldX, worldY, worldW, worldH, splitEnabled, bandView) {
    if (worldW < 240) return;
    ctx.save();
    const items = [
      { id: 'low', label: '125Hz', color: '#ff6b4a' },
      { id: 'mid', label: '1kHz', color: '#22e6ff' },
      { id: 'high', label: '4kHz', color: '#9d7bff' },
    ];

    const pillW = 196;
    const pillH = 22;
    const px = worldX + worldW - pillW - 10;
    const py = splitEnabled ? worldY + worldH - pillH - 10 : worldY + 10;

    ctx.fillStyle = 'rgba(7, 11, 20, 0.82)';
    ctx.strokeStyle = 'rgba(148, 174, 215, 0.24)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 11);
    ctx.fill();
    ctx.stroke();

    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    let cx = px + 11;
    const cy = py + pillH * 0.5;
    for (const item of items) {
      const active = bandView === 'rgb' || bandView === item.id;
      ctx.globalAlpha = active ? 1.0 : 0.28;
      ctx.fillStyle = item.color;
      ctx.beginPath();
      ctx.arc(cx + 3.5, cy, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = active ? '#eef4fc' : '#94a6c2';
      ctx.fillText(item.label, cx + 10.5, cy + 0.5);
      cx += item.id === 'low' ? 66 : 56;
    }
    ctx.restore();
  }

  _ensureModeCanvas(nx, ny) {
    if (this._modeCanvas && this._modeCanvas.width === nx && this._modeCanvas.height === ny) return;
    this._modeCanvas = document.createElement('canvas');
    this._modeCanvas.width = nx;
    this._modeCanvas.height = ny;
    this._modeCtx = this._modeCanvas.getContext('2d');
    this._modeImageData = this._modeCtx.createImageData(nx, ny);
    this._modeCacheKey = null;
  }

  _drawStandingWaveOverlay(ctx, modeField, animTime, worldX, worldY, worldW, worldH, listener, isExciting) {
    if (!modeField || !modeField.pressure || !modeField.interiorMask) return;
    const { nx, ny, pressure, interiorMask, mode, nodalSegments } = modeField;
    this._ensureModeCanvas(nx, ny);

    const cacheKey = `${modeField.cacheVersion || 0}|${mode.id}|${nx}x${ny}`;
    if (this._modeCacheKey !== cacheKey) {
      const data = this._modeImageData.data;
      const total = nx * ny;
      for (let i = 0; i < total; i++) {
        const o = i * 4;
        if (!interiorMask[i]) {
          data[o] = 0;
          data[o + 1] = 0;
          data[o + 2] = 0;
          data[o + 3] = 0;
          continue;
        }
        const p = pressure[i]; // [-1, +1]
        const mag = Math.abs(p);
        const shaped = Math.pow(mag, 0.85);
        // Subtle luminous zero-pressure contour band near |p| < 0.045
        if (mag < 0.045) {
          const lineFade = 1 - mag / 0.045;
          data[o] = 216;
          data[o + 1] = 232;
          data[o + 2] = 255;
          data[o + 3] = Math.round(62 * lineFade);
        } else if (p >= 0) {
          // Positive pressure antinode: electric teal -> ice cyan
          data[o] = Math.round(28 + 34 * shaped);
          data[o + 1] = Math.round(195 + 48 * shaped);
          data[o + 2] = Math.round(225 + 30 * shaped);
          data[o + 3] = Math.round(125 * shaped);
        } else {
          // Negative pressure antinode: violet -> warm coral-rose
          data[o] = Math.round(215 + 38 * shaped);
          data[o + 1] = Math.round(66 + 46 * shaped);
          data[o + 2] = Math.round(148 + 38 * (1 - shaped));
          data[o + 3] = Math.round(125 * shaped);
        }
      }
      this._modeCtx.putImageData(this._modeImageData, 0, 0);
      this._modeCacheKey = cacheKey;
    }

    // Gentle standing-wave breathing pulse when overlaid
    const breath = isExciting
      ? 0.62 + 0.28 * Math.abs(Math.cos((animTime || 0) * 4.4))
      : 0.72 + 0.1 * Math.sin((animTime || 0) * 2.2);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = breath;
    ctx.drawImage(this._modeCanvas, worldX, worldY, worldW, worldH);
    ctx.restore();

    // Crisp glowing nodal zero-crossing lines clipped strictly inside room interior
    if (nodalSegments && nodalSegments.length > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(226, 240, 255, 0.78)';
      ctx.shadowColor = 'rgba(167, 139, 250, 0.75)';
      ctx.shadowBlur = 7;
      ctx.lineWidth = 1.45;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      for (let i = 0; i < nodalSegments.length; i++) {
        const seg = nodalSegments[i];
        const a = this.worldToScreen(seg.x1, seg.y1);
        const b = this.worldToScreen(seg.x2, seg.y2);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Highlight Listener seat modal coupling (PEAK antinode vs NULL node)
    if (listener && mode && mode.seatStatus) {
      const lp = this.worldToScreen(listener.x, listener.y);
      ctx.save();
      if (mode.seatStatus === 'peak') {
        const r = 30 + 3 * Math.sin((animTime || 0) * 5.0);
        ctx.strokeStyle = 'rgba(251, 113, 133, 0.85)';
        ctx.lineWidth = 1.8;
        ctx.shadowColor = 'rgba(251, 113, 133, 0.75)';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(lp.x, lp.y, r, 0, Math.PI * 2);
        ctx.stroke();
      } else if (mode.seatStatus === 'null') {
        ctx.strokeStyle = 'rgba(148, 197, 255, 0.72)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(lp.x, lp.y, 31, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
  }

  _drawActiveModePill(ctx, mode, worldX, worldY, worldW, worldH, splitEnabled, isExciting) {
    if (!mode || worldW < 220) return;
    ctx.save();
    const seatLbl =
      mode.seatStatus === 'peak'
        ? 'SEAT PEAK'
        : mode.seatStatus === 'null'
          ? 'SEAT NULL'
          : 'SEAT OK';
    const text = `MODE ${mode.label} · ${mode.frequency.toFixed(1)} Hz · ${mode.type.toUpperCase()} · ${seatLbl}${isExciting ? ' · LIVE' : ''}`;
    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = Math.min(worldW - 24, ctx.measureText(text).width + 22);
    const pillH = 22;
    const px = worldX + 10;
    const py = splitEnabled ? worldY + worldH - pillH - 10 : worldY + 10;

    const accent =
      mode.seatStatus === 'peak'
        ? '#fb7185'
        : mode.seatStatus === 'null'
          ? '#60a5fa'
          : '#2dd4bf';

    ctx.fillStyle = 'rgba(7, 11, 20, 0.86)';
    ctx.strokeStyle = isExciting ? '#38e2ff' : accent;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.roundRect(px, py, tw, pillH, 11);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isExciting ? '#38e2ff' : accent;
    ctx.beginPath();
    ctx.arc(px + 10, py + pillH * 0.5, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#eef4fc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + 18, py + pillH * 0.5 + 0.5, tw - 24);
    ctx.restore();
  }

  /* ── M19: Spatial Audience Coverage Heatmap, Iso-Contours, Best Seat & Hover Readout ── */

  _ensureCoverageCanvas(scan, metricId, fineMask, fineNx, fineNy, isUntreated = false) {
    if (!scan) return null;
    const covNx = fineMask && fineNx > 0 ? fineNx : 192;
    const covNy = fineMask && fineNy > 0 ? fineNy : 120;
    const key = `${scan.cacheVersion || 0}|${metricId}|${covNx}x${covNy}|${isUntreated ? 'U' : 'T'}`;

    if (isUntreated) {
      if (!this._covUntreatedCanvas || this._covUntreatedCanvas.width !== covNx || this._covUntreatedCanvas.height !== covNy) {
        this._covUntreatedCanvas = document.createElement('canvas');
        this._covUntreatedCanvas.width = covNx;
        this._covUntreatedCanvas.height = covNy;
        this._covUntreatedCtx = this._covUntreatedCanvas.getContext('2d');
        this._covUntreatedImageData = this._covUntreatedCtx.createImageData(covNx, covNy);
        this._covUntreatedCacheKey = null;
      }
      if (this._covUntreatedCacheKey !== key) {
        writeCoverageHeatmapRGBA(scan, metricId, this._covUntreatedImageData.data, covNx, covNy, {
          fineInteriorMask: fineMask,
          alphaScale: 0.72,
        });
        this._covUntreatedCtx.putImageData(this._covUntreatedImageData, 0, 0);
        this._covUntreatedCacheKey = key;
      }
      return this._covUntreatedCanvas;
    }

    if (!this._covCanvas || this._covCanvas.width !== covNx || this._covCanvas.height !== covNy) {
      this._covCanvas = document.createElement('canvas');
      this._covCanvas.width = covNx;
      this._covCanvas.height = covNy;
      this._covCtx = this._covCanvas.getContext('2d');
      this._covImageData = this._covCtx.createImageData(covNx, covNy);
      this._covCacheKey = null;
    }
    if (this._covCacheKey !== key) {
      writeCoverageHeatmapRGBA(scan, metricId, this._covImageData.data, covNx, covNy, {
        fineInteriorMask: fineMask,
        alphaScale: 0.72,
      });
      this._covCtx.putImageData(this._covImageData, 0, 0);
      this._covCacheKey = key;
    }
    return this._covCanvas;
  }

  /**
   * Prepare world-mapped coverage heatmap + iso-contour canvas for 3D Iso / POV floor projection.
   */
  _prepareCoverageFloorCanvas(state) {
    if (!state.showCoverage || !state.coverageScan) return null;
    const metricId = state.coverageMetric || 'c80';
    const splitEnabled = Boolean(state.splitCompare && state.coverageScanUntreated);
    const splitRatio = state.splitRatio ?? 0.5;
    const fineMask = state.coverageFineMask || null;
    const fineMaskUntreated = state.coverageFineMaskUntreated || fineMask;
    const fineNx = state.coverageFineNx || 192;
    const fineNy = state.coverageFineNy || 120;

    const treatedCvs = this._ensureCoverageCanvas(state.coverageScan, metricId, fineMask, fineNx, fineNy, false);
    if (!treatedCvs) return null;

    const outW = 384;
    const outH = 240;
    const key3d = `${state.coverageScan.cacheVersion || 0}|${metricId}|${splitEnabled ? Math.round(splitRatio * 100) : 'full'}`;
    if (!this._cov3dCanvas || this._cov3dCanvas.width !== outW || this._cov3dCanvas.height !== outH) {
      this._cov3dCanvas = document.createElement('canvas');
      this._cov3dCanvas.width = outW;
      this._cov3dCanvas.height = outH;
      this._cov3dCtx = this._cov3dCanvas.getContext('2d');
      this._cov3dCacheKey = null;
    }
    if (this._cov3dCacheKey === key3d) return this._cov3dCanvas;

    const cctx = this._cov3dCtx;
    cctx.clearRect(0, 0, outW, outH);
    cctx.imageSmoothingEnabled = true;
    cctx.imageSmoothingQuality = 'high';

    const toTex = (wx, wy) => ({
      x: (wx / WORLD_WIDTH) * outW,
      y: (wy / WORLD_HEIGHT) * outH,
    });

    if (splitEnabled && state.coverageScanUntreated) {
      const splitPx = splitRatio * outW;
      const untreatedCvs = this._ensureCoverageCanvas(
        state.coverageScanUntreated,
        metricId,
        fineMaskUntreated,
        fineNx,
        fineNy,
        true
      );
      if (untreatedCvs) {
        cctx.save();
        cctx.beginPath();
        cctx.rect(0, 0, splitPx, outH);
        cctx.clip();
        cctx.drawImage(untreatedCvs, 0, 0, outW, outH);
        this._drawCoverageContours(cctx, extractCoverageContours(state.coverageScanUntreated, metricId), toTex, false);
        cctx.restore();
      }
      cctx.save();
      cctx.beginPath();
      cctx.rect(splitPx, 0, outW - splitPx, outH);
      cctx.clip();
      cctx.drawImage(treatedCvs, 0, 0, outW, outH);
      this._drawCoverageContours(cctx, extractCoverageContours(state.coverageScan, metricId), toTex, false);
      cctx.restore();
    } else {
      cctx.drawImage(treatedCvs, 0, 0, outW, outH);
      this._drawCoverageContours(cctx, extractCoverageContours(state.coverageScan, metricId), toTex, false);
    }

    this._cov3dCacheKey = key3d;
    return this._cov3dCanvas;
  }

  _drawCoverageHeatmap2D(ctx, state, worldX, worldY, worldW, worldH, splitEnabled, splitScreenX) {
    const metricId = state.coverageMetric || 'c80';
    const fineMask = state.coverageFineMask || null;
    const fineMaskUntreated = state.coverageFineMaskUntreated || fineMask;
    const fineNx = state.coverageFineNx || 192;
    const fineNy = state.coverageFineNy || 120;

    const treatedCvs = this._ensureCoverageCanvas(state.coverageScan, metricId, fineMask, fineNx, fineNy, false);
    if (!treatedCvs) return;

    const toScreen = (wx, wy) => this.worldToScreen(wx, wy);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (splitEnabled && state.coverageScanUntreated) {
      const untreatedCvs = this._ensureCoverageCanvas(
        state.coverageScanUntreated,
        metricId,
        fineMaskUntreated,
        fineNx,
        fineNy,
        true
      );
      if (untreatedCvs) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitScreenX, this.view.height);
        ctx.clip();
        ctx.globalAlpha = 0.86;
        ctx.drawImage(untreatedCvs, worldX, worldY, worldW, worldH);
        this._drawCoverageContours(ctx, extractCoverageContours(state.coverageScanUntreated, metricId), toScreen, true);
        ctx.restore();
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(splitScreenX, 0, this.view.width - splitScreenX, this.view.height);
      ctx.clip();
      ctx.globalAlpha = 0.86;
      ctx.drawImage(treatedCvs, worldX, worldY, worldW, worldH);
      this._drawCoverageContours(ctx, extractCoverageContours(state.coverageScan, metricId), toScreen, true);
      ctx.restore();
    } else {
      ctx.globalAlpha = 0.86;
      ctx.drawImage(treatedCvs, worldX, worldY, worldW, worldH);
      this._drawCoverageContours(ctx, extractCoverageContours(state.coverageScan, metricId), toScreen, true);
    }

    ctx.restore();
  }

  _drawCoverageContours(ctx, contours, toScreenFn, drawLabels = true) {
    if (!contours || contours.length === 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < contours.length; i++) {
      const c = contours[i];
      const segs = c.segments;
      if (!segs || segs.length === 0) continue;

      ctx.strokeStyle = c.isHighlight
        ? 'rgba(248, 252, 255, 0.72)'
        : 'rgba(226, 240, 255, 0.28)';
      ctx.lineWidth = c.isHighlight ? 1.55 : 0.95;
      ctx.setLineDash(c.isHighlight ? [] : [3, 3]);

      ctx.beginPath();
      for (let s = 0; s < segs.length; s++) {
        const seg = segs[s];
        const a = toScreenFn(seg.x1, seg.y1);
        const b = toScreenFn(seg.x2, seg.y2);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      // Place one crisp contour numeric pill near the midpoint of the longest/middle segment
      if (drawLabels && segs.length >= 3) {
        const midSeg = segs[Math.floor(segs.length * 0.5)];
        const mp = toScreenFn((midSeg.x1 + midSeg.x2) * 0.5, (midSeg.y1 + midSeg.y2) * 0.5);
        ctx.setLineDash([]);
        ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(c.label).width + 8;
        ctx.fillStyle = c.isHighlight ? 'rgba(8, 15, 28, 0.86)' : 'rgba(8, 13, 24, 0.68)';
        ctx.strokeStyle = c.isHighlight ? 'rgba(226, 248, 255, 0.55)' : 'rgba(148, 174, 215, 0.24)';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.roundRect(mp.x - tw * 0.5, mp.y - 7.5, tw, 15, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = c.isHighlight ? '#f8fafc' : 'rgba(226, 238, 252, 0.86)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.label, mp.x, mp.y + 0.5);
      }
    }

    ctx.setLineDash([]);
    ctx.restore();
  }

  _drawBestSeatMarker(ctx, bestSeat, metricId, animTime) {
    if (!bestSeat) return;
    const p = this.worldToScreen(bestSeat.x, bestSeat.y);
    const spec = COVERAGE_METRIC_SPECS[metricId] || COVERAGE_METRIC_SPECS.c80;
    const pulse = 0.5 + 0.5 * Math.sin(animTime * 3.8);

    ctx.save();
    // Glowing sweet-spot target aura
    const ringR = 13 + pulse * 3.2;
    ctx.strokeStyle = `rgba(253, 224, 71, ${0.42 + pulse * 0.35})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Crisp 5-point golden-cyan star marker
    const outerR = 8.4;
    const innerR = 3.8;
    ctx.fillStyle = '#fde047';
    ctx.strokeStyle = '#08101e';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = 'rgba(253, 224, 71, 0.9)';
    ctx.shadowBlur = 11;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = -Math.PI * 0.5 + (i * Math.PI) / 5;
      const sx = p.x + Math.cos(a) * r;
      const sy = p.y + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.stroke();

    // Sleek compact Best Seat badge pill
    const valStr =
      metricId === 'sti'
        ? bestSeat.sti.toFixed(2)
        : metricId === 'spl'
          ? spec.format(bestSeat.deltaSpl)
          : metricId === 'edt'
            ? spec.format(bestSeat.edt)
            : spec.format(bestSeat.c80);
    const label = `★ BEST SEAT · ${spec.shortLabel} ${valStr}`;
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(label).width + 12;
    const bx = Math.max(this.view.safeLeft + 6, Math.min(this.view.safeRight - tw - 6, p.x - tw * 0.5));
    const by = p.y - 28;
    ctx.fillStyle = 'rgba(8, 13, 24, 0.9)';
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.72)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, tw, 17, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fef08a';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + 6, by + 9);
    ctx.restore();
  }

  _drawCoverageLegendPill(ctx, scan, metricId, worldX, worldY, worldW, worldH, splitEnabled, hasModePill) {
    if (!scan || worldW < 230) return;
    const spec = COVERAGE_METRIC_SPECS[metricId] || COVERAGE_METRIC_SPECS.c80;
    const pillW = Math.min(252, worldW - 20);
    const pillH = 42;
    const px = worldX + 10;
    const py =
      splitEnabled && hasModePill
        ? worldY + worldH - pillH - 38
        : worldY + worldH - pillH - 10;

    ctx.save();
    ctx.fillStyle = 'rgba(7, 11, 20, 0.88)';
    ctx.strokeStyle = 'rgba(56, 226, 255, 0.32)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 9);
    ctx.fill();
    ctx.stroke();

    // Top row: Metric title + Coverage Grade badge
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#e2f1ff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`COVERAGE · ${spec.label.toUpperCase()}`, px + 9, py + 11);

    const gradeText = `GRADE ${scan.summary.grade}`;
    const gradeColor =
      scan.summary.grade === 'A+' || scan.summary.grade === 'A'
        ? '#2dd4bf'
        : scan.summary.grade === 'B'
          ? '#38e2ff'
          : scan.summary.grade === 'C'
            ? '#fbbf24'
            : '#fb7185';
    ctx.textAlign = 'right';
    ctx.fillStyle = gradeColor;
    ctx.fillText(gradeText, px + pillW - 9, py + 11);

    // Smooth perceptual color gradient bar
    const barX = px + 9;
    const barY = py + 19;
    const barW = pillW - 18;
    const barH = 7;
    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    for (let i = 0; i < spec.stops.length; i++) {
      const [stopT, r, g, b] = spec.stops[i];
      grad.addColorStop(stopT, `rgb(${r},${g},${b})`);
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 3.5);
    ctx.fill();

    // Tick labels
    ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(186, 204, 228, 0.86)';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(spec.tickLabels[0], barX, barY + barH + 2.5);
    ctx.textAlign = 'center';
    ctx.fillText(spec.tickLabels[1], barX + barW * 0.5, barY + barH + 2.5);
    ctx.textAlign = 'right';
    ctx.fillText(spec.tickLabels[2], barX + barW, barY + barH + 2.5);
    ctx.restore();
  }

  _drawCoverageHoverTooltip(ctx, hover, metricId) {
    if (!hover || !Number.isFinite(hover.c80)) return;
    const p = this.worldToScreen(hover.x, hover.y);
    const spec = COVERAGE_METRIC_SPECS[metricId] || COVERAGE_METRIC_SPECS.c80;
    const activeVal =
      metricId === 'sti'
        ? hover.sti
        : metricId === 'spl'
          ? hover.deltaSpl
          : metricId === 'edt'
            ? hover.edt
            : hover.c80;

    ctx.save();
    // Crisp measurement crosshair ring on hovered seat
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.shadowColor = 'rgba(56, 226, 255, 0.9)';
    ctx.shadowBlur = 7;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;

    const stiLbl =
      hover.sti >= 0.75 ? 'Exc' : hover.sti >= 0.6 ? 'Good' : hover.sti >= 0.45 ? 'Fair' : 'Poor';
    const line1 = `${spec.shortLabel} ${spec.format(activeVal)}${metricId === 'sti' ? ` (${stiLbl})` : ''}  ·  (${hover.x.toFixed(1)}m, ${hover.y.toFixed(1)}m)`;
    const line2 = `C80 ${hover.c80 >= 0 ? '+' : ''}${hover.c80.toFixed(1)}dB · STI ${hover.sti.toFixed(2)} · ΔSPL ${hover.deltaSpl >= 0 ? '+' : ''}${hover.deltaSpl.toFixed(1)}dB · EDT ${hover.edt.toFixed(2)}s`;

    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const w1 = ctx.measureText(line1).width;
    ctx.font = '500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const w2 = ctx.measureText(line2).width;

    const tipW = Math.max(w1, w2) + 18;
    const tipH = 36;
    let tx = p.x + 14;
    let ty = p.y - tipH - 10;
    if (tx + tipW > this.view.safeRight - 6) tx = p.x - tipW - 14;
    if (tx < this.view.safeLeft + 6) tx = this.view.safeLeft + 6;
    if (ty < this.view.safeTop + 6) ty = p.y + 14;

    ctx.fillStyle = 'rgba(6, 11, 22, 0.94)';
    ctx.strokeStyle = 'rgba(56, 226, 255, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(tx, ty, tipW, tipH, 7);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#e6fcff';
    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(line1, tx + 9, ty + 12);

    ctx.fillStyle = '#9db4d2';
    ctx.font = '500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(line2, tx + 9, ty + 25);
    ctx.restore();
  }

  _drawGrid(ctx) {
    const { scale, offsetX, offsetY } = this.view;
    const worldW = WORLD_WIDTH * scale;
    const worldH = WORLD_HEIGHT * scale;

    ctx.save();
    // Minor 0.5m lines
    ctx.strokeStyle = 'rgba(110, 155, 220, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= WORLD_WIDTH; x += 0.5) {
      const sx = offsetX + x * scale;
      ctx.moveTo(sx, offsetY);
      ctx.lineTo(sx, offsetY + worldH);
    }
    for (let y = 0; y <= WORLD_HEIGHT; y += 0.5) {
      const sy = offsetY + y * scale;
      ctx.moveTo(offsetX, sy);
      ctx.lineTo(offsetX + worldW, sy);
    }
    ctx.stroke();

    // Major 2m architectural gridlines
    ctx.strokeStyle = 'rgba(120, 175, 245, 0.095)';
    ctx.beginPath();
    for (let x = 0; x <= WORLD_WIDTH; x += 2) {
      const sx = offsetX + x * scale;
      ctx.moveTo(sx, offsetY);
      ctx.lineTo(sx, offsetY + worldH);
    }
    for (let y = 0; y <= WORLD_HEIGHT; y += 2) {
      const sy = offsetY + y * scale;
      ctx.moveTo(offsetX, sy);
      ctx.lineTo(offsetX + worldW, sy);
    }
    ctx.stroke();

    // Calibrated meter ruler labels along top & left border
    ctx.fillStyle = 'rgba(148, 174, 210, 0.36)';
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    for (let x = 0; x <= WORLD_WIDTH; x += 4) {
      ctx.fillText(`${x}m`, offsetX + x * scale, offsetY - 7);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = 0; y <= WORLD_HEIGHT; y += 3) {
      ctx.fillText(`${y}m`, offsetX - 7, offsetY + y * scale);
    }

    // Subtle acoustic chamber frame border
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1;
    ctx.strokeRect(offsetX, offsetY, worldW, worldH);
    ctx.restore();
  }

  _drawEllipseFoci(ctx, ellipse) {
    const f1 = this.worldToScreen(ellipse.cx - ellipse.focalDist, ellipse.cy);
    const f2 = this.worldToScreen(ellipse.cx + ellipse.focalDist, ellipse.cy);

    ctx.save();
    for (const [pt, label] of [
      [f1, 'FOCUS F1'],
      [f2, 'FOCUS F2'],
    ]) {
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(250, 204, 21, 0.62)';
      ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, pt.x, pt.y + 38);
    }
    ctx.restore();
  }

  _drawRays(ctx, paths, isUntreatedSide) {
    if (!paths || paths.length === 0) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = paths.length - 1; i >= 0; i--) {
      const p = paths[i];
      if (!p.points || p.points.length < 2) continue;

      const order = p.order;
      const energyBoost = Math.min(1, Math.sqrt(p.energy) * 5.2);

      if (order === 0) {
        // Direct sound beam
        ctx.strokeStyle = p.occluded ? 'rgba(248, 113, 113, 0.35)' : 'rgba(224, 252, 255, 0.72)';
        ctx.lineWidth = p.occluded ? 1.2 : 2.1;
        if (p.occluded) ctx.setLineDash([5, 5]);
        else ctx.setLineDash([]);
      } else if (p.isDiffused) {
        // Physical QRD Lambertian-scattered diffuse reflection ribbon
        const alpha = Math.max(0.11, Math.min(0.46, energyBoost * 0.44));
        ctx.strokeStyle = isUntreatedSide
          ? `rgba(251, 191, 36, ${alpha})`
          : `rgba(45, 212, 191, ${alpha})`;
        ctx.lineWidth = Math.max(0.95, 1.45 - order * 0.16);
        ctx.setLineDash([4, 3]);
      } else {
        ctx.setLineDash([]);
        // Color-code bounce order: 1st = cyan, 2nd = amber-gold, 3rd = violet, 4th = rose
        const orderColors = isUntreatedSide
          ? [
              [251, 146, 60], // harsh orange-amber reflections on untreated side
              [248, 113, 113],
              [232, 121, 249],
              [244, 114, 182],
            ]
          : [
              [56, 226, 255],
              [251, 191, 36],
              [167, 139, 250],
              [244, 114, 182],
            ];
        const col = orderColors[Math.min(3, order - 1)];
        const alpha = Math.max(0.11, Math.min(0.62, energyBoost * (0.58 - order * 0.08)));
        ctx.strokeStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${alpha})`;
        ctx.lineWidth = Math.max(0.95, 2.0 - order * 0.25);
      }

      ctx.beginPath();
      for (let k = 0; k < p.points.length; k++) {
        const sp = this.worldToScreen(p.points[k].x, p.points[k].y);
        if (k === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      }
      ctx.stroke();

      // Luminous bounce nodes for 1st & 2nd order reflections
      if (order >= 1 && order <= 2) {
        for (let k = 1; k < p.points.length - 1; k++) {
          const sp = this.worldToScreen(p.points[k].x, p.points[k].y);
          ctx.fillStyle = p.isDiffused
            ? 'rgba(45, 212, 191, 0.78)'
            : order === 1
              ? 'rgba(125, 249, 255, 0.72)'
              : 'rgba(253, 224, 71, 0.45)';
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, order === 1 ? 2.4 : 1.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.restore();
  }

  _drawWalls(ctx, walls, hoveredWallId, hoveredGroupId, tool) {
    const scale = this.view.scale;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const mat = getMaterial(w.material);
      const isHovered =
        hoveredWallId === w.id || (Boolean(hoveredGroupId) && w.groupId === hoveredGroupId);

      // Specialized architectural rendering for QRD Diffuser primitives
      if (w.primitiveType === 'qrd') {
        const strokeCol = isHovered && tool === 'erase' ? '#f87171' : mat.color;
        if (w.qrdRole === 'aperture') {
          // Subtle front acoustic aperture reference line
          const p1 = this.worldToScreen(w.x1, w.y1);
          const p2 = this.worldToScreen(w.x2, w.y2);
          ctx.save();
          ctx.strokeStyle = isHovered
            ? tool === 'erase'
              ? 'rgba(248, 113, 113, 0.85)'
              : 'rgba(56, 226, 255, 0.85)'
            : 'rgba(45, 212, 191, 0.42)';
          ctx.lineWidth = isHovered ? 1.8 : 1.15;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
          continue;
        }

        if (w.qrdRole === 'well' && w.qrdWellBlock) {
          // Draw solid stepped well-backing block with architectural fill + bevel face
          const blk = w.qrdWellBlock;
          const c0 = this.worldToScreen(
            blk.ox + blk.tx * blk.u0 + blk.nx * blk.frontOffset,
            blk.oy + blk.ty * blk.u0 + blk.ny * blk.frontOffset
          );
          const c1 = this.worldToScreen(
            blk.ox + blk.tx * blk.u1 + blk.nx * blk.frontOffset,
            blk.oy + blk.ty * blk.u1 + blk.ny * blk.frontOffset
          );
          const c2 = this.worldToScreen(
            blk.ox + blk.tx * blk.u1 + blk.nx * blk.backOffset,
            blk.oy + blk.ty * blk.u1 + blk.ny * blk.backOffset
          );
          const c3 = this.worldToScreen(
            blk.ox + blk.tx * blk.u0 + blk.nx * blk.backOffset,
            blk.oy + blk.ty * blk.u0 + blk.ny * blk.backOffset
          );

          ctx.save();
          ctx.fillStyle = strokeCol;
          ctx.globalAlpha = isHovered ? 0.92 : 0.76;
          ctx.beginPath();
          ctx.moveTo(c0.x, c0.y);
          ctx.lineTo(c1.x, c1.y);
          ctx.lineTo(c2.x, c2.y);
          ctx.lineTo(c3.x, c3.y);
          ctx.closePath();
          ctx.fill();

          // Bright well-bottom acoustic reflection face
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = isHovered && tool === 'erase' ? '#fecaca' : 'rgba(255, 244, 224, 0.82)';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(c0.x, c0.y);
          ctx.lineTo(c1.x, c1.y);
          ctx.stroke();
          ctx.restore();
          continue;
        }

        if (w.qrdRole === 'fin' || w.qrdRole === 'back') {
          const p1 = this.worldToScreen(w.x1, w.y1);
          const p2 = this.worldToScreen(w.x2, w.y2);
          ctx.save();
          ctx.shadowColor = isHovered ? (tool === 'erase' ? '#ef4444' : '#38bdf8') : mat.glow;
          ctx.shadowBlur = isHovered ? 12 : 5;
          ctx.strokeStyle = strokeCol;
          ctx.lineWidth = w.qrdRole === 'back' ? Math.max(3.0, (w.thickness || 0.14) * scale * 0.72) : Math.max(1.8, (w.thickness || 0.04) * scale * 0.9);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
          ctx.restore();
          continue;
        }
      }

      const p1 = this.worldToScreen(w.x1, w.y1);
      const p2 = this.worldToScreen(w.x2, w.y2);
      const pxThick = Math.max(4.0, (w.thickness || 0.22) * scale * 0.85);

      // Subtle architectural outer glow
      ctx.save();
      ctx.shadowColor = isHovered ? (tool === 'erase' ? '#ef4444' : '#38bdf8') : mat.glow;
      ctx.shadowBlur = isHovered ? 16 : 8;
      ctx.strokeStyle = isHovered && tool === 'erase' ? '#f87171' : mat.color;
      ctx.lineWidth = pxThick;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.restore();

      // Material-specific architectural detailing
      if (mat.pattern === 'glass') {
        // Crystalline double specular core
        ctx.strokeStyle = 'rgba(224, 248, 255, 0.85)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      } else if (mat.pattern === 'wedge' || mat.pattern === 'drape' || mat.pattern === 'trap') {
        // Porous acoustic treatment dashed inner texture
        ctx.strokeStyle = 'rgba(6, 10, 18, 0.62)';
        ctx.lineWidth = Math.max(1.5, pxThick * 0.36);
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (mat.pattern === 'bevel') {
        // Polished marble bright specular spine
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      } else if (mat.pattern === 'grain') {
        // Warm oak interior highlight
        ctx.strokeStyle = 'rgba(255, 232, 198, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  _drawCadPill(ctx, x, y, label, borderColor) {
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(label).width + 14;
    ctx.fillStyle = 'rgba(8, 13, 24, 0.92)';
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x - tw / 2, y - 11, tw, 22, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f1f5f9';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y);
  }

  _drawSnapMarker(ctx, snap) {
    const sp = this.worldToScreen(snap.x, snap.y);
    ctx.save();
    ctx.translate(sp.x, sp.y);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = 'rgba(56, 226, 255, 0.25)';
    ctx.strokeStyle = '#38e2ff';
    ctx.lineWidth = 1.6;
    ctx.shadowColor = 'rgba(56, 226, 255, 0.85)';
    ctx.shadowBlur = 10;
    ctx.fillRect(-5, -5, 10, 10);
    ctx.strokeRect(-5, -5, 10, 10);
    ctx.restore();
  }

  _drawWallDraft(ctx, draft, materialId) {
    const mat = getMaterial(materialId);
    const p1 = this.worldToScreen(draft.x1, draft.y1);
    const p2 = this.worldToScreen(draft.x2, draft.y2);
    const dist = Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1);
    const angleDeg = (Math.atan2(draft.y2 - draft.y1, draft.x2 - draft.x1) * 180) / Math.PI;

    ctx.save();
    ctx.strokeStyle = mat.color;
    ctx.lineWidth = 5;
    ctx.setLineDash([8, 6]);
    ctx.shadowColor = mat.glow;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const mx = (p1.x + p2.x) * 0.5;
    const my = (p1.y + p2.y) * 0.5 - 16;
    this._drawCadPill(ctx, mx, my, `${dist.toFixed(2)}m · ${angleDeg.toFixed(0)}° (${mat.shortName})`, mat.color);
    ctx.restore();
  }

  _drawQRDDraft(ctx, draft, materialId) {
    const mat = getMaterial(materialId);
    const p1 = this.worldToScreen(draft.x1, draft.y1);
    const p2 = this.worldToScreen(draft.x2, draft.y2);
    const dist = Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1);

    ctx.save();
    if (dist < 0.35) {
      ctx.strokeStyle = '#2dd4bf';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const qrd = generateQRDDiffuser(draft.x1, draft.y1, draft.x2, draft.y2, {
      N: draft.qrdOrder || 7,
      designFreqHz: draft.qrdFreqHz || 500,
      flipNormal: Boolean(draft.flipNormal),
      material: materialId,
    });
    if (!qrd) {
      ctx.restore();
      return;
    }

    // Translucent stepped well blocks preview
    for (const wr of qrd.wellRects) {
      const pts = wr.corners.map((c) => this.worldToScreen(c.x, c.y));
      ctx.fillStyle = mat.color;
      ctx.globalAlpha = 0.48;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[2].x, pts[2].y);
      ctx.lineTo(pts[3].x, pts[3].y);
      ctx.closePath();
      ctx.fill();
    }

    // Crisp fin teeth & aperture baseline
    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = mat.color;
    ctx.lineWidth = 1.8;
    ctx.shadowColor = mat.glow;
    ctx.shadowBlur = 10;
    for (const w of qrd.walls) {
      if (w.qrdRole !== 'fin' && w.qrdRole !== 'back') continue;
      const a = this.worldToScreen(w.x1, w.y1);
      const b = this.worldToScreen(w.x2, w.y2);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Active scattering normal arrow indicator
    const midWorldX = (draft.x1 + draft.x2) * 0.5;
    const midWorldY = (draft.y1 + draft.y2) * 0.5;
    const midS = this.worldToScreen(midWorldX, midWorldY);
    const tipS = this.worldToScreen(midWorldX + qrd.normal.x * 0.85, midWorldY + qrd.normal.y * 0.85);
    ctx.strokeStyle = '#2dd4bf';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(midS.x, midS.y);
    ctx.lineTo(tipS.x, tipS.y);
    ctx.stroke();
    ctx.fillStyle = '#2dd4bf';
    ctx.beginPath();
    ctx.arc(tipS.x, tipS.y, 3, 0, Math.PI * 2);
    ctx.fill();

    const fLowK = (qrd.spec.fLow / 1000).toFixed(2).replace(/0$/, '');
    const fHighK = (qrd.spec.fHigh / 1000).toFixed(1);
    const label = `QRD-${qrd.spec.N} · ${qrd.spec.designFreqHz}Hz · ${dist.toFixed(2)}m (${fLowK}–${fHighK}kHz)`;
    this._drawCadPill(ctx, midS.x, midS.y - 20, label, '#2dd4bf');
    ctx.restore();
  }

  _drawArcDraft(ctx, draft, materialId) {
    const mat = getMaterial(materialId);
    const p1 = this.worldToScreen(draft.x1, draft.y1);
    const p2 = this.worldToScreen(draft.x2, draft.y2);
    const dist = Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1);

    ctx.save();
    if (dist < 0.35) {
      ctx.strokeStyle = mat.color;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const arc = generateCurvedArc(draft.x1, draft.y1, draft.x2, draft.y2, {
      arcMode: draft.arcMode || 'convex',
      curveType: draft.curveType || 'circular',
      bulge: draft.bulge ?? 0.28,
      material: materialId,
    });
    if (!arc) {
      ctx.restore();
      return;
    }

    // Subtle chord baseline
    ctx.strokeStyle = 'rgba(148, 174, 215, 0.32)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    // Glowing parametric curved arc
    ctx.strokeStyle = mat.color;
    ctx.lineWidth = 4.6;
    ctx.setLineDash([7, 5]);
    ctx.shadowColor = mat.glow;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    for (let k = 0; k < arc.points.length; k++) {
      const sp = this.worldToScreen(arc.points[k].x, arc.points[k].y);
      if (k === 0) ctx.moveTo(sp.x, sp.y);
      else ctx.lineTo(sp.x, sp.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.shadowBlur = 0;

    // For concave focusing shells, display live geometric focal crosshair + converging rays!
    if (arc.curvatureType === 'concave' && arc.focalPoint) {
      const fp = this.worldToScreen(arc.focalPoint.x, arc.focalPoint.y);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.42)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(fp.x, fp.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(fp.x, fp.y, 7, 0, Math.PI * 2);
      ctx.moveTo(fp.x - 11, fp.y);
      ctx.lineTo(fp.x + 11, fp.y);
      ctx.moveTo(fp.x, fp.y - 11);
      ctx.lineTo(fp.x, fp.y + 11);
      ctx.stroke();

      ctx.fillStyle = '#fde68a';
      ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('FOCUS', fp.x, fp.y - 12);
    }

    const apexS = this.worldToScreen(arc.apex.x, arc.apex.y);
    const modeLbl = arc.curvatureType === 'concave' ? 'Concave' : 'Convex';
    const shapeLbl = arc.curveType === 'parabolic' ? 'Parabola' : 'Arc';
    const focStr = Number.isFinite(arc.focalLength) ? ` · f=${arc.focalLength.toFixed(1)}m` : '';
    const label = `${modeLbl} ${shapeLbl} · ${dist.toFixed(2)}m${focStr}`;
    this._drawCadPill(ctx, apexS.x, apexS.y - 18, label, arc.curvatureType === 'concave' ? '#fbbf24' : mat.color);
    ctx.restore();
  }

  _drawSplitDivider(ctx, sx, worldY, worldH, activeAudioMode) {
    ctx.save();
    // Vertical precision laser divider
    const grad = ctx.createLinearGradient(sx, worldY, sx, worldY + worldH);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.2)');
    grad.addColorStop(0.5, 'rgba(255, 255, 255, 0.95)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.2)');

    ctx.strokeStyle = grad;
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(56, 189, 248, 0.85)';
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(sx, worldY);
    ctx.lineTo(sx, worldY + worldH);
    ctx.stroke();

    // Drag handle grip pill in middle
    const cy = worldY + worldH * 0.5;
    ctx.fillStyle = '#0b1220';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(sx - 13, cy - 24, 26, 48, 13);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⟨ ⟩', sx, cy);

    // Top A/B Badges
    const badgeY = worldY + 18;
    const drawBadge = (x, text, accent, active) => {
      ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const w = ctx.measureText(text).width + 18;
      ctx.fillStyle = active ? 'rgba(15, 23, 42, 0.92)' : 'rgba(8, 12, 20, 0.78)';
      ctx.strokeStyle = accent;
      ctx.lineWidth = active ? 1.5 : 1;
      ctx.beginPath();
      ctx.roundRect(x - w / 2, badgeY - 12, w, 24, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, badgeY);
    };

    drawBadge(
      Math.max(this.view.offsetX + 95, sx - 105),
      'A · UNTREATED (BARE)',
      '#fb923c',
      activeAudioMode === 'untreated'
    );
    drawBadge(
      Math.min(this.view.offsetX + WORLD_WIDTH * this.view.scale - 95, sx + 105),
      'B · TREATED (ACOUSTIC)',
      '#2dd4bf',
      activeAudioMode === 'treated'
    );

    ctx.restore();
  }

  _drawSource(ctx, source, animTime, audioPlaying, audioLevel, elevationDeg = 0) {
    const p = this.worldToScreen(source.x, source.y);
    const t = Math.max(0, animTime || 0);
    const pulse = 0.5 + 0.5 * Math.sin(t * 4.2);
    const ringR = 15 + (((t * 22) % 24) + 24) % 24;
    const ringAlpha = Math.max(0, 1 - (ringR - 15) / 24) * 0.55;
    const audioBoost = audioPlaying ? Math.max(0, audioLevel) * 18 : 0;

    ctx.save();
    // Animated sonar emission ring
    ctx.strokeStyle = `rgba(56, 226, 255, ${ringAlpha})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ringR + audioBoost, 0, Math.PI * 2);
    ctx.stroke();

    // Soft radial emitter halo
    const halo = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, 24 + pulse * 6 + audioBoost);
    halo.addColorStop(0, 'rgba(224, 252, 255, 0.95)');
    halo.addColorStop(0.35, 'rgba(0, 229, 255, 0.65)');
    halo.addColorStop(0.7, 'rgba(56, 189, 248, 0.18)');
    halo.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 26 + pulse * 6 + audioBoost, 0, Math.PI * 2);
    ctx.fill();

    // Precision emitter core
    ctx.fillStyle = '#06131f';
    ctx.strokeStyle = '#38e2ff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#e0fcff';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.8, 0, Math.PI * 2);
    ctx.fill();

    // Label (with compact 3D elevation tag when elevated/depressed)
    ctx.fillStyle = 'rgba(224, 248, 255, 0.92)';
    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    const elRounded = Math.round(elevationDeg || 0);
    const label = elRounded === 0 ? 'SOURCE' : `SOURCE ${elRounded > 0 ? '+' : ''}${elRounded}°`;
    ctx.fillText(label, p.x, p.y - 17);
    ctx.restore();
  }

  _drawEnsembleSecondaryRays(ctx, entries, selectedSourceId) {
    if (!entries || entries.length <= 1) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || !entry.source || entry.id === selectedSourceId || entry.source.muted) continue;
      const paths = entry.rayResult && entry.rayResult.visualPaths;
      if (!paths || paths.length === 0) continue;

      const rgb = entry.source.tintRgb || [56, 226, 255];
      let drawn1st = 0;
      for (let k = 0; k < paths.length; k++) {
        const p = paths[k];
        if (!p.points || p.points.length < 2) continue;
        if (p.order === 0) {
          ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${p.occluded ? 0.16 : 0.42})`;
          ctx.lineWidth = p.occluded ? 1.0 : 1.5;
          if (p.occluded) ctx.setLineDash([4, 4]);
          else ctx.setLineDash([]);
        } else if (p.order === 1 && drawn1st < 4) {
          drawn1st++;
          ctx.setLineDash([]);
          ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.17)`;
          ctx.lineWidth = 1.0;
        } else {
          continue;
        }

        ctx.beginPath();
        for (let m = 0; m < p.points.length; m++) {
          const sp = this.worldToScreen(p.points[m].x, p.points[m].y);
          if (m === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        }
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  _drawEnsembleSource(ctx, source, animTime, audioPlaying, audioLevel, isSelected, isHovered) {
    const p = this.worldToScreen(source.x, source.y);
    const t = Math.max(0, animTime || 0) + (source.slotIndex || 0) * 0.37;
    const muted = Boolean(source.muted);
    const rgb = source.tintRgb || [56, 226, 255];
    const color = source.color || '#38e2ff';
    const core = source.core || '#e0fcff';
    const badge = source.badge || source.id || 'S1';
    const pulse = muted ? 0 : 0.5 + 0.5 * Math.sin(t * 4.2);
    const audioBoost = !muted && audioPlaying ? Math.max(0, audioLevel) * 14 : 0;

    ctx.save();
    ctx.globalAlpha = muted ? 0.45 : 1.0;

    // Animated sonar emission ring (active unmuted sources)
    if (!muted) {
      const ringR = 14 + (((t * 20) % 22) + 22) % 22;
      const ringAlpha = Math.max(0, 1 - (ringR - 14) / 22) * (isSelected ? 0.55 : 0.34);
      ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${ringAlpha})`;
      ctx.lineWidth = isSelected ? 1.6 : 1.15;
      ctx.beginPath();
      ctx.arc(p.x, p.y, ringR + audioBoost, 0, Math.PI * 2);
      ctx.stroke();

      // Soft color-coded radial emitter halo
      const haloR = (isSelected ? 26 : 20) + pulse * 4 + audioBoost;
      const halo = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, haloR);
      halo.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.72)`);
      halo.addColorStop(0.55, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.22)`);
      halo.addColorStop(1, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0)`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Selection / hover outer precision ring
    if (isSelected || isHovered) {
      ctx.strokeStyle = isSelected ? '#f8fbff' : color;
      ctx.lineWidth = isSelected ? 1.5 : 1.1;
      ctx.setLineDash(isSelected ? [] : [3, 2]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 15.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Color-coded emitter badge circle with S1..S6 ID inside
    const nodeR = isSelected ? 11.5 : 10.2;
    ctx.fillStyle = '#07111e';
    ctx.strokeStyle = color;
    ctx.lineWidth = isSelected ? 2.4 : 1.9;
    if (muted) ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, nodeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = muted ? '#94a6c2' : core;
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge, p.x, p.y + 0.4);

    // Compact floating instrument & elevation tag above node
    const elRounded = Math.round(source.elevationDeg || 0);
    const elStr = elRounded === 0 ? '' : ` ${elRounded > 0 ? '+' : ''}${elRounded}°`;
    const instTag = `${(source.label || 'Src').toUpperCase()}${elStr}${muted ? ' · M' : ''}`;
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = isSelected ? '#f8fbff' : color;
    ctx.fillText(instTag, p.x, p.y - 16);

    ctx.restore();
  }

  _drawListener(ctx, listener, highlighted) {
    const p = this.worldToScreen(listener.x, listener.y);
    const angle = listener.angle || 0;

    ctx.save();
    ctx.translate(p.x, p.y);

    // Subtle outer rotation track ring
    ctx.strokeStyle = highlighted ? 'rgba(251, 191, 36, 0.65)' : 'rgba(251, 191, 36, 0.24)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(0, 0, 25, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.rotate(angle);

    // Stereo binaural listening cone
    const coneGrad = ctx.createRadialGradient(0, 0, 6, 0, 0, 56);
    coneGrad.addColorStop(0, 'rgba(251, 191, 36, 0.26)');
    coneGrad.addColorStop(1, 'rgba(251, 191, 36, 0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 56, -0.58, 0.58);
    ctx.closePath();
    ctx.fill();

    // Left & Right pinna (ears)
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.ellipse(0, -11.5, 4.2, 2.4, 0, 0, Math.PI * 2);
    ctx.ellipse(0, 11.5, 4.2, 2.4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Forward nose indicator
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.moveTo(14.5, 0);
    ctx.lineTo(8.5, -4.5);
    ctx.lineTo(8.5, 4.5);
    ctx.closePath();
    ctx.fill();

    // Head cranium circle
    ctx.fillStyle = '#151209';
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, 10.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Rotation knob at front of track ring
    ctx.fillStyle = highlighted ? '#fef08a' : '#f59e0b';
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(25, 0, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.restore();

    // Upright label
    ctx.save();
    ctx.fillStyle = 'rgba(254, 240, 138, 0.92)';
    ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('LISTENER', p.x, p.y - 29);
    ctx.restore();
  }
}

/**
 * Render Schroeder Energy Decay Curve (EDC) in dB (0 to -60 dB) with 80ms C80 marker
 * and optional Untreated comparison overlay.
 */
export function renderSchroederChart(canvas, irTreated, irUntreated = null) {
  if (!canvas || !irTreated) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 260;
  const h = canvas.clientHeight || 96;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(7, 11, 20, 0.68)';
  ctx.fillRect(0, 0, w, h);

  const padL = 28, padR = 8, padT = 8, padB = 18;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const maxTime = Math.max(
    irTreated.durationSec,
    irUntreated ? irUntreated.durationSec : 0,
    0.5
  );

  // Horizontal dB gridlines (0, -20, -40, -60 dB)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.font = '500 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (const db of [0, -20, -40, -60]) {
    const y = padT + ((-db) / 60) * ph;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(`${db}`, padL - 4, y);
  }

  // 80ms Clarity C80 vertical marker
  const x80 = padL + Math.min(1, 0.08 / maxTime) * pw;
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(x80, padT);
  ctx.lineTo(x80, padT + ph);
  ctx.stroke();
  ctx.setLineDash([]);

  const drawCurve = (ir, strokeColor, fillColor) => {
    const dbArr = ir.edcDb;
    const tArr = ir.edcTimes;
    ctx.beginPath();
    for (let i = 0; i < dbArr.length; i++) {
      const x = padL + Math.min(1, tArr[i] / maxTime) * pw;
      const y = padT + Math.min(1, Math.max(0, -dbArr[i] / 60)) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    if (fillColor) {
      ctx.lineTo(padL + Math.min(1, tArr[dbArr.length - 1] / maxTime) * pw, padT + ph);
      ctx.lineTo(padL, padT + ph);
      ctx.closePath();
      ctx.fillStyle = fillColor;
      ctx.fill();
    }
  };

  if (irUntreated) {
    drawCurve(irUntreated, 'rgba(251, 146, 60, 0.82)', null);
  }
  const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
  grad.addColorStop(0, 'rgba(45, 212, 191, 0.28)');
  grad.addColorStop(1, 'rgba(45, 212, 191, 0.0)');
  drawCurve(irTreated, '#2dd4bf', grad);

  // X-axis time labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('0s', padL, padT + ph + 4);
  ctx.fillText(`${(maxTime * 0.5).toFixed(1)}s`, padL + pw * 0.5, padT + ph + 4);
  ctx.fillText(`${maxTime.toFixed(1)}s`, w - padR - 8, padT + ph + 4);

  ctx.restore();
}

/**
 * Render Live Frequency Response & 8-Octave-Band RT60 Spectrum Mini-Chart (63Hz–8kHz).
 */
export function renderSpectrumChart(canvas, irTreated, acousticsTreated, acousticsUntreated = null) {
  if (!canvas || !irTreated || !acousticsTreated) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 260;
  const h = canvas.clientHeight || 96;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(7, 11, 20, 0.68)';
  ctx.fillRect(0, 0, w, h);

  const padL = 26, padR = 8, padT = 10, padB = 18;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  // 8 Octave-Band Eyring RT60 translucent bars in background
  const bands = acousticsTreated.eyringBands;
  const maxRT = Math.max(
    1.0,
    ...Array.from(bands),
    ...(acousticsUntreated ? Array.from(acousticsUntreated.eyringBands) : [0])
  );
  const barSlot = pw / OCTAVE_BANDS.length;

  for (let b = 0; b < OCTAVE_BANDS.length; b++) {
    const bx = padL + b * barSlot + 3;
    const bw = Math.max(4, barSlot - 6);

    if (acousticsUntreated) {
      const uh = Math.min(1, acousticsUntreated.eyringBands[b] / maxRT) * ph;
      ctx.fillStyle = 'rgba(251, 146, 60, 0.22)';
      ctx.fillRect(bx, padT + ph - uh, bw, uh);
    }

    const th = Math.min(1, bands[b] / maxRT) * ph;
    ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.fillRect(bx, padT + ph - th, bw, th);
  }

  // 0 dB center reference line
  const zeroY = padT + ph * 0.44;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, zeroY);
  ctx.lineTo(w - padR, zeroY);
  ctx.stroke();

  // Room comb-filter frequency response curve (-18 dB to +14 dB)
  const spec = irTreated.spectrum;
  if (spec && spec.magDb) {
    ctx.beginPath();
    for (let k = 0; k < spec.magDb.length; k++) {
      const x = padL + (k / (spec.magDb.length - 1)) * pw;
      const norm = (14 - spec.magDb[k]) / 32; // +14dB top, -18dB bottom
      const y = padT + Math.max(0, Math.min(1, norm)) * ph;
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#38e2ff';
    ctx.lineWidth = 1.7;
    ctx.stroke();
  }

  // Axis labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.font = '500 8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('+12', padL - 3, padT + 4);
  ctx.fillText('0dB', padL - 3, zeroY);
  ctx.fillText('-18', padL - 3, padT + ph - 2);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const labels = ['63', '125', '250', '500', '1k', '2k', '4k', '8k'];
  for (let b = 0; b < labels.length; b++) {
    ctx.fillText(labels[b], padL + (b + 0.5) * barSlot, padT + ph + 4);
  }

  ctx.restore();
}

/**
 * Render subtle compact KEMAR Pinna L/R Transfer-Function mini-chart (500 Hz – 16 kHz, -24..+12 dB)
 * showing Left (cyan) & Right (amber) HRTF curves and live N1 elevation pinna notch marker.
 */
export function renderPinnaTransferChart(canvas, hrtfData) {
  if (!canvas || !hrtfData || !hrtfData.freqs) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 256;
  const h = canvas.clientHeight || 56;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(7, 11, 20, 0.72)';
  ctx.fillRect(0, 0, w, h);

  const padL = 22, padR = 7, padT = 7, padB = 14;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const fMin = hrtfData.freqs[0] || 500;
  const fMax = hrtfData.freqs[hrtfData.freqs.length - 1] || 16000;
  const logSpan = Math.log(fMax / fMin);
  const freqToX = (f) => padL + Math.max(0, Math.min(1, Math.log(f / fMin) / logSpan)) * pw;

  const dbMax = 12;
  const dbMin = -24;
  const dbToY = (db) => padT + Math.max(0, Math.min(1, (dbMax - db) / (dbMax - dbMin))) * ph;

  // Horizontal 0 dB and -12 dB reference hairlines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  for (const db of [0, -12]) {
    const y = dbToY(db);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
  }

  // Subtle vertical tick gridlines (1k, 4k, 8k, 12k)
  const ticks = [
    { f: 1000, label: '1k' },
    { f: 4000, label: '4k' },
    { f: 8000, label: '8k' },
    { f: 12000, label: '12k' },
  ];
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  for (const tk of ticks) {
    const tx = freqToX(tk.f);
    ctx.beginPath();
    ctx.moveTo(tx, padT);
    ctx.lineTo(tx, padT + ph);
    ctx.stroke();
  }

  // Live N1 elevation pinna notch vertical marker (KEMAR mode only)
  if (hrtfData.mode === 'kemar' && hrtfData.n1Hz) {
    const nx = freqToX(hrtfData.n1Hz);
    ctx.save();
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.58)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(nx, padT);
    ctx.lineTo(nx, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(196, 181, 253, 0.85)';
    ctx.font = '700 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = nx > w - 26 ? 'right' : 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('N1', nx > w - 26 ? nx - 3 : nx + 3, padT + 1);
    ctx.restore();
  }

  const drawEar = (arr, color) => {
    ctx.beginPath();
    for (let k = 0; k < arr.length; k++) {
      const x = freqToX(hrtfData.freqs[k]);
      const y = dbToY(arr[k]);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.45;
    ctx.stroke();
  };

  drawEar(hrtfData.leftDb, '#38e2ff');
  drawEar(hrtfData.rightDb, '#fbbf24');

  // Y-axis compact labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.58)';
  ctx.font = '500 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('0', padL - 3, dbToY(0));
  ctx.fillText('-12', padL - 3, dbToY(-12));

  // X-axis compact frequency labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const tk of ticks) {
    ctx.fillText(tk.label, freqToX(tk.f), padT + ph + 3);
  }

  ctx.restore();
}

/**
 * Render a compact symmetric peak waveform sparkline for dropped/loaded custom WAV/audio tracks.
 */
export function renderWaveformSparkline(canvas, sparkline, options = {}) {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 248;
  const h = canvas.clientHeight || 30;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(7, 11, 20, 0.78)';
  ctx.fillRect(0, 0, w, h);

  const midY = h * 0.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(4, midY);
  ctx.lineTo(w - 4, midY);
  ctx.stroke();

  if (!sparkline || sparkline.length === 0) {
    ctx.restore();
    return;
  }

  const bins = sparkline.length;
  const padX = 4;
  const usableW = Math.max(8, w - padX * 2);
  const slot = usableW / bins;
  const barW = Math.max(1.2, slot - 1);
  const maxHalfH = Math.max(2, h * 0.42);
  const active = Boolean(options.active);

  const grad = ctx.createLinearGradient(0, 0, w, 0);
  if (active) {
    grad.addColorStop(0, '#38e2ff');
    grad.addColorStop(0.5, '#2dd4bf');
    grad.addColorStop(1, '#38e2ff');
  } else {
    grad.addColorStop(0, 'rgba(56, 226, 255, 0.6)');
    grad.addColorStop(1, 'rgba(45, 212, 191, 0.6)');
  }
  ctx.fillStyle = grad;

  for (let i = 0; i < bins; i++) {
    const v = Math.max(0.04, Math.min(1, sparkline[i] || 0));
    const halfH = Math.max(1.2, v * maxHalfH);
    const x = padX + i * slot;
    ctx.fillRect(x, midY - halfH, barW, halfH * 2);
  }

  ctx.restore();
}

/**
 * Render compact Bonello 1/3-Octave Modal Density & Listener Seat Response Chart (20–250 Hz)
 * showing monotonic 1/3-octave mode counts, Schroeder crossover f_s marker, and live seat peaks/nulls.
 */
export function renderBonelloChart(canvas, modalAnalysis, activeMode = null) {
  if (!canvas || !modalAnalysis || !modalAnalysis.bonello) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 256;
  const h = canvas.clientHeight || 62;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(7, 11, 20, 0.74)';
  ctx.fillRect(0, 0, w, h);

  const padL = 20, padR = 7, padT = 9, padB = 14;
  const pw = Math.max(40, w - padL - padR);
  const ph = Math.max(20, h - padT - padB);

  const bands = modalAnalysis.bonello.bands || [];
  const fMin = 17.5;
  const fMax = 290;
  const logSpan = Math.log(fMax / fMin);
  const freqToX = (f) => padL + Math.max(0, Math.min(1, Math.log(Math.max(fMin, f) / fMin) / logSpan)) * pw;

  // Compute sqrt-scaled max bar height so sparse low bands (1..5) and dense high bands both read cleanly
  let maxSqrt = 2.0;
  for (let i = 0; i < bands.length; i++) {
    maxSqrt = Math.max(maxSqrt, Math.sqrt(bands[i].count));
  }

  // Subtle horizontal reference gridline
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT + ph * 0.5);
  ctx.lineTo(w - padR, padT + ph * 0.5);
  ctx.stroke();

  // Draw 1/3-octave Bonello bars
  const slotW = pw / Math.max(1, bands.length);
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    const bx = padL + i * slotW + 1.5;
    const bw = Math.max(3, slotW - 3);
    const bh = b.count > 0 ? Math.max(2.5, (Math.sqrt(b.count) / maxSqrt) * (ph - 2)) : 1;

    let fill = 'rgba(45, 212, 191, 0.42)';
    if (!b.monotonicOk) {
      fill = 'rgba(244, 63, 94, 0.74)';
    } else if (b.bandDoubledViolation) {
      fill = 'rgba(251, 191, 36, 0.72)';
    } else if (b.count === 0) {
      fill = 'rgba(148, 163, 184, 0.14)';
    }

    ctx.fillStyle = fill;
    ctx.fillRect(bx, padT + ph - bh, bw, bh);
  }

  // Overlay Listener Seat Modal Frequency Response curve (cyan glow)
  const curve = modalAnalysis.seatResponse && modalAnalysis.seatResponse.curve;
  if (curve && curve.freqs && curve.magDb) {
    ctx.beginPath();
    for (let k = 0; k < curve.freqs.length; k++) {
      const x = freqToX(curve.freqs[k]);
      const norm = (16 - curve.magDb[k]) / 32; // +16 dB top .. -16 dB bottom
      const y = padT + Math.max(0.05, Math.min(0.95, norm)) * ph;
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(56, 226, 255, 0.88)';
    ctx.lineWidth = 1.35;
    ctx.stroke();
  }

  // Schroeder Crossover Frequency f_s vertical dashed marker
  const fs = modalAnalysis.schroederFreq;
  if (Number.isFinite(fs) && fs >= fMin && fs <= fMax) {
    const fsX = freqToX(fs);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.78)';
    ctx.lineWidth = 1.1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(fsX, padT);
    ctx.lineTo(fsX, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#fde68a';
    ctx.font = '700 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = fsX > w - 30 ? 'right' : 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`fs ${Math.round(fs)}`, fsX > w - 30 ? fsX - 3 : fsX + 3, padT + 1);
  }

  // Highlight currently selected mode marker on the chart
  if (activeMode && activeMode.frequency >= fMin && activeMode.frequency <= fMax) {
    const mx = freqToX(activeMode.frequency);
    ctx.strokeStyle = 'rgba(244, 114, 182, 0.85)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(mx, padT);
    ctx.lineTo(mx, padT + ph);
    ctx.stroke();
  }

  // Compact axis labels
  ctx.fillStyle = 'rgba(148, 163, 184, 0.62)';
  ctx.font = '500 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', padL - 4, padT + 5);
  ctx.fillText('0', padL - 4, padT + ph - 2);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const lblHz of [20, 40, 80, 160, 250]) {
    ctx.fillText(`${lblHz}`, freqToX(lblHz), padT + ph + 3);
  }

  ctx.restore();
}



