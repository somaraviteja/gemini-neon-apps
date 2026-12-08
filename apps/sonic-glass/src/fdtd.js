/**
 * Real-Time 2D Finite-Difference Time-Domain (FDTD) Acoustic Wave Equation Solver
 *
 * Solves: d^2p/dt^2 = c^2 * (d^2p/dx^2 + d^2p/dy^2)
 * with:
 * - Courant-Friedrichs-Lewy (CFL) strictly stable stencil (S = 0.65 < 1/sqrt(2))
 * - Locally-reacting frequency-weighted acoustic impedance wall boundaries (Robin BC)
 * - Smooth quadratic Perfectly Matched Layer (PML) absorbing outer boundary
 * - Running energy-density caustic heatmap accumulator
 * - Multi-source Gaussian, Ricker, Sine, and Impulse excitation
 */

import { getBroadbandAbsorption, absorptionToAdmittance } from './materials.js';

export const SPEED_OF_SOUND = 343.0; // m/s at 20C

export class FDTDSolver {
  constructor(options = {}) {
    this.nx = options.nx || 240;
    this.ny = options.ny || 150;
    this.worldWidth = options.worldWidth || 24.0;
    this.worldHeight = options.worldHeight || 15.0;
    this.dx = this.worldWidth / this.nx;
    this.dy = this.worldHeight / this.ny;
    this.c = options.speedOfSound || SPEED_OF_SOUND;

    // Strictly stable 2D CFL number: S <= 1/sqrt(2) (~0.7071)
    this.cfl = Math.min(0.68, options.cfl || 0.65);
    this.cfl2 = this.cfl * this.cfl;
    this.dt = (this.cfl * this.dx) / this.c;

    this.size = this.nx * this.ny;

    // Ping-pong Float32Array pressure fields
    this.pPrev = new Float32Array(this.size);
    this.pCurr = new Float32Array(this.size);
    this.pNext = new Float32Array(this.size);

    // Geometry & boundary impedance grids
    this.solidMask = new Uint8Array(this.size);
    this.wallAbs = new Float32Array(this.size);
    this.wallLambda = new Float32Array(this.size); // precomputed cfl * beta

    // Outer PML absorbing sponge damping
    this.pmlThickness = options.pmlThickness ?? 10;
    this.pmlSigma = new Float32Array(this.size);
    this._buildPML();

    // Standing-wave & caustic energy-density accumulator
    this.energyMap = new Float32Array(this.size);
    this.energyDecay = options.energyDecay ?? 0.9965;
    this.airDamping = options.airDamping ?? 0.00018;

    // Active continuous & pulsed sources
    this.sources = [];
    this.stepCount = 0;
    this.time = 0;
    this.referenceFreqHz = options.referenceFreqHz || null;
  }

  _buildPML() {
    const { nx, ny, pmlThickness, pmlSigma } = this;
    pmlSigma.fill(0);
    if (pmlThickness <= 0) return;

    const maxSigma = 0.42;
    for (let y = 0; y < ny; y++) {
      const dyEdge = Math.min(y, ny - 1 - y);
      const fy = dyEdge < pmlThickness ? (pmlThickness - dyEdge) / pmlThickness : 0;
      for (let x = 0; x < nx; x++) {
        const dxEdge = Math.min(x, nx - 1 - x);
        const fx = dxEdge < pmlThickness ? (pmlThickness - dxEdge) / pmlThickness : 0;
        const f = Math.max(fx, fy);
        if (f > 0) {
          pmlSigma[y * nx + x] = maxSigma * f * f * f;
        }
      }
    }
  }

  worldToGridX(wx) {
    return (wx / this.worldWidth) * this.nx;
  }

  worldToGridY(wy) {
    return (wy / this.worldHeight) * this.ny;
  }

  gridToWorldX(gx) {
    return ((gx + 0.5) / this.nx) * this.worldWidth;
  }

  gridToWorldY(gy) {
    return ((gy + 0.5) / this.ny) * this.worldHeight;
  }

  resetFields() {
    this.pPrev.fill(0);
    this.pCurr.fill(0);
    this.pNext.fill(0);
    this.energyMap.fill(0);
    this.stepCount = 0;
    this.time = 0;
    this.sources = [];
  }

  clearEnergy() {
    this.energyMap.fill(0);
  }

  /**
   * Rasterize architectural wall segments into solidMask and locally-reacting wallLambda.
   * Ensures leak-free diagonal rasterization with minimum 1.15-cell half-thickness.
   */
  rasterizeWalls(walls, frequencyHz = null) {
    this.referenceFreqHz = frequencyHz;
    this.solidMask.fill(0);
    this.wallAbs.fill(0);
    this.wallLambda.fill(0);

    const { nx, ny, dx, cfl, solidMask, wallAbs, wallLambda } = this;
    const minHalfWidthMeters = dx * 1.05;

    for (let wIdx = 0; wIdx < walls.length; wIdx++) {
      const w = walls[wIdx];
      if (w.fdtdIgnore) continue;
      const alpha = getBroadbandAbsorption(w.material, frequencyHz);
      const beta = absorptionToAdmittance(alpha);
      const lambdaVal = cfl * beta;

      if (w.qrdWellBlock) {
        const blk = w.qrdWellBlock;
        const c0x = blk.ox + blk.tx * blk.u0 + blk.nx * blk.frontOffset;
        const c0y = blk.oy + blk.ty * blk.u0 + blk.ny * blk.frontOffset;
        const c1x = blk.ox + blk.tx * blk.u1 + blk.nx * blk.frontOffset;
        const c1y = blk.oy + blk.ty * blk.u1 + blk.ny * blk.frontOffset;
        const c2x = blk.ox + blk.tx * blk.u0 + blk.nx * blk.backOffset;
        const c2y = blk.oy + blk.ty * blk.u0 + blk.ny * blk.backOffset;
        const c3x = blk.ox + blk.tx * blk.u1 + blk.nx * blk.backOffset;
        const c3y = blk.oy + blk.ty * blk.u1 + blk.ny * blk.backOffset;

        const bMinX = Math.max(1, Math.floor(this.worldToGridX(Math.min(c0x, c1x, c2x, c3x) - dx)));
        const bMaxX = Math.min(nx - 2, Math.ceil(this.worldToGridX(Math.max(c0x, c1x, c2x, c3x) + dx)));
        const bMinY = Math.max(1, Math.floor(this.worldToGridY(Math.min(c0y, c1y, c2y, c3y) - dx)));
        const bMaxY = Math.min(ny - 2, Math.ceil(this.worldToGridY(Math.max(c0y, c1y, c2y, c3y) + dx)));

        const uLo = Math.min(blk.u0, blk.u1) - dx * 0.15;
        const uHi = Math.max(blk.u0, blk.u1) + dx * 0.15;
        const vLo = Math.min(blk.frontOffset, blk.backOffset) - dx * 0.15;
        const vHi = Math.max(blk.frontOffset, blk.backOffset);

        for (let gy = bMinY; gy <= bMaxY; gy++) {
          const wy = ((gy + 0.5) / ny) * this.worldHeight;
          for (let gx = bMinX; gx <= bMaxX; gx++) {
            const wx = ((gx + 0.5) / nx) * this.worldWidth;
            const relX = wx - blk.ox;
            const relY = wy - blk.oy;
            const u = relX * blk.tx + relY * blk.ty;
            const v = relX * blk.nx + relY * blk.ny;
            if (u >= uLo && u <= uHi && v >= vLo && v <= vHi) {
              const idx = gy * nx + gx;
              if (!solidMask[idx] || alpha > wallAbs[idx]) {
                solidMask[idx] = 1;
                wallAbs[idx] = alpha;
                wallLambda[idx] = lambdaVal;
              }
            }
          }
        }
        continue;
      }

      const halfThick = w.isThinFin
        ? Math.max(dx * 0.55, (w.thickness || 0.04) * 0.5)
        : Math.max(minHalfWidthMeters, (w.thickness || 0.22) * 0.52);
      const halfThickSq = halfThick * halfThick;

      const minX = Math.max(1, Math.floor(this.worldToGridX(Math.min(w.x1, w.x2) - halfThick)));
      const maxX = Math.min(nx - 2, Math.ceil(this.worldToGridX(Math.max(w.x1, w.x2) + halfThick)));
      const minY = Math.max(1, Math.floor(this.worldToGridY(Math.min(w.y1, w.y2) - halfThick)));
      const maxY = Math.min(ny - 2, Math.ceil(this.worldToGridY(Math.max(w.y1, w.y2) + halfThick)));

      const segDx = w.x2 - w.x1;
      const segDy = w.y2 - w.y1;
      const segLenSq = segDx * segDx + segDy * segDy;

      for (let gy = minY; gy <= maxY; gy++) {
        const wy = ((gy + 0.5) / ny) * this.worldHeight;
        for (let gx = minX; gx <= maxX; gx++) {
          const wx = ((gx + 0.5) / nx) * this.worldWidth;

          let t = 0;
          if (segLenSq > 1e-8) {
            t = ((wx - w.x1) * segDx + (wy - w.y1) * segDy) / segLenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }
          const px = w.x1 + t * segDx;
          const py = w.y1 + t * segDy;
          const distSq = (wx - px) * (wx - px) + (wy - py) * (wy - py);

          if (distSq <= halfThickSq) {
            const idx = gy * nx + gx;
            if (!solidMask[idx] || alpha > wallAbs[idx]) {
              solidMask[idx] = 1;
              wallAbs[idx] = alpha;
              wallLambda[idx] = lambdaVal;
            }
          }
        }
      }
    }

    // Zero pressure inside newly rasterized solid cells
    for (let i = 0; i < this.size; i++) {
      if (solidMask[i]) {
        this.pPrev[i] = 0;
        this.pCurr[i] = 0;
        this.pNext[i] = 0;
      }
    }
  }

  /**
   * Inject a spatial acoustic pulse or register a time-evolving excitation source.
   * type: 'gaussian' | 'ricker' | 'impulse' | 'sine'
   */
  addSource(sourceConfig) {
    const delaySteps =
      sourceConfig.delaySteps != null
        ? Math.max(0, Math.round(sourceConfig.delaySteps))
        : sourceConfig.delaySec
          ? Math.max(0, Math.round(sourceConfig.delaySec / this.dt))
          : 0;
    const src = {
      x: sourceConfig.x,
      y: sourceConfig.y,
      type: sourceConfig.type || 'ricker',
      amplitude: sourceConfig.amplitude ?? 1.8,
      frequency: sourceConfig.frequency ?? 420, // Hz
      startStep: this.stepCount,
      delaySteps,
      phaseRad: sourceConfig.phaseRad || 0,
      durationSteps: sourceConfig.durationSteps ?? (sourceConfig.type === 'sine' ? Infinity : 28),
      radiusCells: sourceConfig.radiusCells ?? 1.6,
      peakTimeSec: sourceConfig.peakTimeSec ?? null,
    };
    this.sources.push(src);
    return src;
  }

  /**
   * Immediately inject a crisp spatially-smoothed broadband acoustic pulse at (wx, wy).
   */
  injectPulse(wx, wy, amplitude = 2.6, type = 'ricker', frequency = 460, extra = null) {
    const radiusCells = (extra && extra.radiusCells) ?? (type === 'impulse' ? 1.45 : 1.5);
    const delaySec = (extra && extra.delaySec) || 0;
    const delaySteps =
      extra && extra.delaySteps != null
        ? Math.max(0, Math.round(extra.delaySteps))
        : delaySec > 0
          ? Math.max(0, Math.round(delaySec / this.dt))
          : 0;
    const phaseRad = (extra && extra.phaseRad) || 0;

    if (type === 'impulse') {
      if (delaySteps > 0) {
        this.addSource({
          x: wx,
          y: wy,
          type: 'impulse',
          amplitude,
          frequency,
          durationSteps: 1,
          radiusCells,
          delaySteps,
          phaseRad,
        });
      } else {
        const polarity = phaseRad ? Math.cos(phaseRad) : 1;
        this._splatGaussian(wx, wy, amplitude * 1.4 * polarity, radiusCells);
      }
      return;
    }
    const maxF = 0.45 * (this.c / this.dx);
    const f0 = Math.min(maxF, Math.max(60, frequency));
    const peakTimeSec = (extra && extra.peakTimeSec != null) ? extra.peakTimeSec : null;
    const defaultDur = peakTimeSec != null
      ? Math.ceil((peakTimeSec + 1.35 / f0) / this.dt) + 2
      : (type === 'gaussian' ? 22 : Math.max(30, Math.ceil((2.45 / f0) / this.dt) + 2));
    this.addSource({
      x: wx,
      y: wy,
      type,
      amplitude,
      frequency: f0,
      durationSteps: (extra && extra.durationSteps) ?? defaultDur,
      radiusCells,
      peakTimeSec,
      delaySteps,
      phaseRad,
    });
  }

  _splatGaussian(wx, wy, amp, radiusCells = 1.5) {
    const cx = this.worldToGridX(wx);
    const cy = this.worldToGridY(wy);
    const r = Math.ceil(radiusCells * 2.2);
    const ix0 = Math.max(2, Math.floor(cx - r));
    const ix1 = Math.min(this.nx - 3, Math.ceil(cx + r));
    const iy0 = Math.max(2, Math.floor(cy - r));
    const iy1 = Math.min(this.ny - 3, Math.ceil(cy + r));
    const invTwoSigma2 = 1 / (2 * radiusCells * radiusCells);

    for (let gy = iy0; gy <= iy1; gy++) {
      const dy = gy + 0.5 - cy;
      for (let gx = ix0; gx <= ix1; gx++) {
        const idx = gy * this.nx + gx;
        if (this.solidMask[idx]) continue;
        const dx = gx + 0.5 - cx;
        const w = Math.exp(-(dx * dx + dy * dy) * invTwoSigma2);
        this.pCurr[idx] += amp * w;
      }
    }
  }

  _applySources() {
    if (this.sources.length === 0) return;

    const maxF = 0.45 * (this.c / this.dx);
    const remaining = [];
    for (let s = 0; s < this.sources.length; s++) {
      const src = this.sources[s];
      const age = this.stepCount - (src.startStep + (src.delaySteps || 0));
      if (age < 0) {
        remaining.push(src);
        continue;
      }
      if (age >= src.durationSteps) continue;

      let val = 0;
      const t = age * this.dt;
      const phaseRad = src.phaseRad || 0;

      if (src.type === 'gaussian') {
        const t0 = src.peakTimeSec != null ? src.peakTimeSec : src.durationSteps * 0.42 * this.dt;
        const sigma = src.durationSteps * 0.14 * this.dt;
        const u = (t - t0) / sigma;
        const polarity = phaseRad ? Math.cos(phaseRad) : 1;
        val = src.amplitude * polarity * Math.exp(-0.5 * u * u);
      } else if (src.type === 'ricker') {
        // Zero-mean Ricker wavelet (second derivative of Gaussian): crisp bright ring, no DC buildup!
        const f0 = Math.min(maxF, Math.max(60, src.frequency));
        const t0 = src.peakTimeSec != null ? src.peakTimeSec : 1.15 / f0;
        const a = Math.PI * f0 * (t - t0);
        const a2 = a * a;
        if (phaseRad) {
          const even = 1 - 2 * a2;
          const odd = -2.33164398 * a; // sqrt(2*e) normalized zero-mean odd Gaussian derivative
          val = src.amplitude * (Math.cos(phaseRad) * even + Math.sin(phaseRad) * odd) * Math.exp(-a2);
        } else {
          val = src.amplitude * (1 - 2 * a2) * Math.exp(-a2);
        }
        if (t > t0 + 1.25 / f0) continue;
      } else if (src.type === 'sine') {
        const ramp = Math.min(1, age / 18);
        const f0 = Math.min(maxF, Math.max(12, src.frequency));
        val = src.amplitude * 0.42 * ramp * Math.sin(2 * Math.PI * f0 * t + phaseRad);
      } else {
        // Impulse
        const polarity = phaseRad ? Math.cos(phaseRad) : 1;
        val = age === 0 ? src.amplitude * 1.4 * polarity : 0;
      }

      if (Math.abs(val) > 1e-6) {
        this._splatGaussian(src.x, src.y, val, src.radiusCells);
      }
      remaining.push(src);
    }
    this.sources = remaining;
  }

  /**
   * Advance the FDTD wave equation by `numSteps` time steps.
   */
  step(numSteps = 1) {
    const {
      nx,
      ny,
      cfl2,
      solidMask,
      wallLambda,
      pmlSigma,
      energyMap,
      energyDecay,
      airDamping,
    } = this;

    for (let iter = 0; iter < numSteps; iter++) {
      this._applySources();

      const pPrev = this.pPrev;
      const pCurr = this.pCurr;
      const pNext = this.pNext;

      for (let y = 1; y < ny - 1; y++) {
        const row = y * nx;
        for (let x = 1; x < nx - 1; x++) {
          const i = row + x;
          if (solidMask[i]) {
            pNext[i] = 0;
            continue;
          }

          const pc = pCurr[i];
          let lap = 0;
          let lambda = 0;

          const iL = i - 1;
          if (solidMask[iL]) lambda += wallLambda[iL];
          else lap += pCurr[iL] - pc;

          const iR = i + 1;
          if (solidMask[iR]) lambda += wallLambda[iR];
          else lap += pCurr[iR] - pc;

          const iU = i - nx;
          if (solidMask[iU]) lambda += wallLambda[iU];
          else lap += pCurr[iU] - pc;

          const iD = i + nx;
          if (solidMask[iD]) lambda += wallLambda[iD];
          else lap += pCurr[iD] - pc;

          const d = lambda + pmlSigma[i] + airDamping;
          const pn = (2.0 * pc - (1.0 - d) * pPrev[i] + cfl2 * lap) / (1.0 + d);
          pNext[i] = pn;

          // Update standing-wave / caustic energy-density accumulator
          energyMap[i] = energyMap[i] * energyDecay + pn * pn;
        }
      }

      // Rotate ping-pong buffers without allocation
      this.pPrev = pCurr;
      this.pCurr = pNext;
      this.pNext = pPrev;

      this.stepCount++;
      this.time += this.dt;
    }
  }

  /**
   * Bilinear sample of acoustic pressure at world coordinate (wx, wy).
   */
  samplePressure(wx, wy) {
    const gx = Math.max(1, Math.min(this.nx - 2.001, this.worldToGridX(wx) - 0.5));
    const gy = Math.max(1, Math.min(this.ny - 2.001, this.worldToGridY(wy) - 0.5));
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const i00 = y0 * this.nx + x0;
    const p = this.pCurr;
    const v0 = p[i00] * (1 - fx) + p[i00 + 1] * fx;
    const v1 = p[i00 + this.nx] * (1 - fx) + p[i00 + this.nx + 1] * fx;
    return v0 * (1 - fy) + v1 * fy;
  }

  /**
   * Total instantaneous acoustic potential energy sum(p^2) across all air cells.
   */
  getTotalEnergy() {
    let sum = 0;
    const p = this.pCurr;
    const solid = this.solidMask;
    for (let i = 0; i < this.size; i++) {
      if (!solid[i]) {
        const v = p[i];
        sum += v * v;
      }
    }
    return sum;
  }

  /**
   * Mean accumulated caustic energy density within a circular disc around (wx, wy).
   */
  getAccumulatedEnergyInRadius(wx, wy, radiusMeters = 0.7) {
    const cx = this.worldToGridX(wx);
    const cy = this.worldToGridY(wy);
    const rx = radiusMeters / this.dx;
    const ry = radiusMeters / this.dy;
    const ix0 = Math.max(1, Math.floor(cx - rx));
    const ix1 = Math.min(this.nx - 2, Math.ceil(cx + rx));
    const iy0 = Math.max(1, Math.floor(cy - ry));
    const iy1 = Math.min(this.ny - 2, Math.ceil(cy + ry));
    const r2 = radiusMeters * radiusMeters;

    let sum = 0;
    let count = 0;
    for (let gy = iy0; gy <= iy1; gy++) {
      const py = this.gridToWorldY(gy);
      for (let gx = ix0; gx <= ix1; gx++) {
        const idx = gy * this.nx + gx;
        if (this.solidMask[idx]) continue;
        const px = this.gridToWorldX(gx);
        const d2 = (px - wx) * (px - wx) + (py - wy) * (py - wy);
        if (d2 <= r2) {
          sum += this.energyMap[idx];
          count++;
        }
      }
    }
    return count > 0 ? sum / count : 0;
  }

  /**
   * Diagnostic check for numerical stability (zero NaN/Infinity).
   */
  checkStability() {
    let maxAbs = 0;
    for (let i = 0; i < this.size; i++) {
      const v = this.pCurr[i];
      if (!Number.isFinite(v)) {
        return { stable: false, maxAbs: Infinity, badIndex: i };
      }
      const a = Math.abs(v);
      if (a > maxAbs) maxAbs = a;
    }
    return { stable: true, maxAbs };
  }
}
