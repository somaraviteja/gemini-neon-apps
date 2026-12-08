/**
 * Photonic Bench — High-Density Stochastic Spectral Caustic Accumulation (M08)
 *
 * Progressive multi-sample stochastic spectral photon accumulator tracing thousands
 * of quasi-random (R2 low-discrepancy) jittered wavelengths and pupil rays across
 * frames into an HDR floating-point irradiance buffer, filmic tone-mapped to sRGB
 * for liquid-smooth volumetric rainbow caustics on lenses and prisms.
 */

import { wavelengthToSRGB } from '../sim/glass';
import { OpticalSystem, traceRayNonSequential, Vec3 } from '../sim/optics';
import { applyThermalGeometry } from '../sim/thermal';
import type { BenchTransform } from './benchRenderer';

// Plastic-constant R2 quasi-random low-discrepancy sequence constants (Roberts 2018)
const R2_G = 1.324717957244746;
const R2_A1 = 1.0 / R2_G;
const R2_A2 = 1.0 / (R2_G * R2_G);

/** Pure linear-light HDR irradiance buffer (DOM-independent for fast headless tests). */
export class CausticHdrBuffer {
  readonly width: number;
  readonly height: number;
  readonly hdr: Float32Array;
  sampleRays = 0;

  constructor(width: number, height: number) {
    this.width = Math.max(16, Math.round(width));
    this.height = Math.max(16, Math.round(height));
    this.hdr = new Float32Array(this.width * this.height * 3);
  }

  clear(): void {
    this.hdr.fill(0);
    this.sampleRays = 0;
  }

  /**
   * Deposits an anti-aliased spectral photon ray segment into the HDR Float32 buffer
   * using Xiaolin Wu linear subpixel splatting along the dominant axis.
   */
  splatSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    linR: number,
    linG: number,
    linB: number,
    weight: number
  ): void {
    const w = this.width;
    const h = this.height;

    // Parametric slab clip against [0, w-1] x [0, h-1]
    let tMin = 0;
    let tMax = 1;
    const dx = x1 - x0;
    const dy = y1 - y0;

    const clipAxis = (p: number, q: number): boolean => {
      if (Math.abs(p) < 1e-9) return q >= 0;
      const r = q / p;
      if (p < 0) {
        if (r > tMax) return false;
        if (r > tMin) tMin = r;
      } else {
        if (r < tMin) return false;
        if (r < tMax) tMax = r;
      }
      return true;
    };

    if (
      !clipAxis(-dx, x0) ||
      !clipAxis(dx, w - 1.001 - x0) ||
      !clipAxis(-dy, y0) ||
      !clipAxis(dy, h - 1.001 - y0)
    ) {
      return;
    }

    const cx0 = x0 + dx * tMin;
    const cy0 = y0 + dy * tMin;
    const cx1 = x0 + dx * tMax;
    const cy1 = y0 + dy * tMax;

    const adx = Math.abs(cx1 - cx0);
    const ady = Math.abs(cy1 - cy0);
    const steps = Math.max(1, Math.ceil(Math.max(adx, ady)));

    // Normalize per-step energy by arc-length density so diagonal & horizontal rays deposit equal radiance
    const segLen = Math.hypot(cx1 - cx0, cy1 - cy0);
    const stepEnergy = weight * (segLen / steps);
    const er = linR * stepEnergy;
    const eg = linG * stepEnergy;
    const eb = linB * stepEnergy;

    const hdr = this.hdr;
    const steep = ady > adx;

    if (!steep) {
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = cx0 + (cx1 - cx0) * t;
        const y = cy0 + (cy1 - cy0) * t;
        const ix = Math.round(x);
        const iy0 = Math.floor(y);
        const fy = y - iy0;
        if (ix < 0 || ix >= w) continue;

        if (iy0 >= 0 && iy0 < h) {
          const w0 = 1 - fy;
          const idx0 = (iy0 * w + ix) * 3;
          hdr[idx0] += er * w0;
          hdr[idx0 + 1] += eg * w0;
          hdr[idx0 + 2] += eb * w0;
        }
        const iy1 = iy0 + 1;
        if (iy1 >= 0 && iy1 < h) {
          const idx1 = (iy1 * w + ix) * 3;
          hdr[idx1] += er * fy;
          hdr[idx1 + 1] += eg * fy;
          hdr[idx1 + 2] += eb * fy;
        }
      }
    } else {
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = cx0 + (cx1 - cx0) * t;
        const y = cy0 + (cy1 - cy0) * t;
        const iy = Math.round(y);
        const ix0 = Math.floor(x);
        const fx = x - ix0;
        if (iy < 0 || iy >= h) continue;

        if (ix0 >= 0 && ix0 < w) {
          const w0 = 1 - fx;
          const idx0 = (iy * w + ix0) * 3;
          hdr[idx0] += er * w0;
          hdr[idx0 + 1] += eg * w0;
          hdr[idx0 + 2] += eb * w0;
        }
        const ix1 = ix0 + 1;
        if (ix1 >= 0 && ix1 < w) {
          const idx1 = (iy * w + ix1) * 3;
          hdr[idx1] += er * fx;
          hdr[idx1 + 1] += eg * fx;
          hdr[idx1 + 2] += eb * fx;
        }
      }
    }
  }

  /**
   * Traces a batch of stochastic spectral photons through `system` and accumulates
   * their paths into the HDR irradiance buffer.
   */
  accumulateBatch(
    rawSystem: OpticalSystem,
    worldToBuf: (z: number, y: number) => [number, number],
    batchRays: number,
    options?: { includeGhosts?: boolean }
  ): void {
    const system = applyThermalGeometry(rawSystem);
    const includeGhosts = options?.includeGhosts ?? false;
    const tiltRad = (system.sourceAngleDeg * Math.PI) / 180;
    const fieldAngles =
      system.sourceMode === 'dual-field'
        ? [0, Math.abs(system.sourceAngleDeg) < 0.5 ? 10 : system.sourceAngleDeg]
        : [system.sourceAngleDeg];

    for (let i = 0; i < batchRays; i++) {
      const n = ++this.sampleRays;
      // Low-discrepancy R2 quasi-random sample in [0, 1)^2
      const u1 = (0.5 + n * R2_A1) % 1.0; // pupil position
      const u2 = (0.5 + n * R2_A2) % 1.0; // continuous wavelength

      const wl = 404 + u2 * 288; // 404 nm .. 692 nm continuous visible spectrum
      const [sr, sg, sb] = wavelengthToSRGB(wl);
      // Convert display sRGB to linear light for physically accurate additive spectral mixing
      const linR = Math.pow(sr / 255, 2.2);
      const linG = Math.pow(sg / 255, 2.2);
      const linB = Math.pow(sb / 255, 2.2);

      const fieldDeg = fieldAngles[n % fieldAngles.length];
      const fRad = (fieldDeg * Math.PI) / 180;
      const uSigned = u1 * 2 - 1;

      let origin: Vec3;
      let dir: Vec3;
      if (system.sourceMode === 'point') {
        const srcY = Math.tan(tiltRad) * Math.abs(system.sourceZ) * 0.35;
        origin = { x: 0, y: srcY, z: system.sourceZ };
        const maxSpread = Math.atan2(
          system.beamHalfHeight,
          Math.max(20, Math.abs(system.sourceZ))
        );
        const a = -tiltRad * 0.35 + uSigned * maxSpread;
        dir = { x: 0, y: Math.sin(a), z: Math.cos(a) };
      } else {
        const yAtZero = uSigned * system.beamHalfHeight;
        const zStart = system.sourceZ;
        const yStart = yAtZero - Math.tan(fRad) * (0 - zStart);
        origin = { x: 0, y: yStart, z: zStart };
        dir = { x: 0, y: Math.sin(fRad), z: Math.cos(fRad) };
      }

      const traceGhostRay = includeGhosts && system.showGhosts && (n & 3) === 0;
      const traced = traceRayNonSequential(system, origin, dir, wl, {
        maxSteps: 18,
        traceGhosts: traceGhostRay,
        stopAtSensor: true,
      });

      for (const seg of traced.segments) {
        if (seg.isGhost && !includeGhosts) continue;
        const [bx0, by0] = worldToBuf(seg.p0.z, seg.p0.y);
        const [bx1, by1] = worldToBuf(seg.p1.z, seg.p1.y);
        const boost = seg.isGhost ? 1.8 : seg.isTir ? 1.55 : 1.0;
        this.splatSegment(bx0, by0, bx1, by1, linR, linG, linB, seg.intensity * boost);
      }
    }
  }

  /**
   * Tone-maps the accumulated HDR Float32 radiance buffer into sRGB RGBA pixels
   * using exposure-normalized ACES filmic compression + luminous caustic white-core bloom.
   */
  toneMapToRgba(outRgba: Uint8ClampedArray, exposure = 22.0): void {
    const hdr = this.hdr;
    const pixels = this.width * this.height;
    const invSamples = exposure / Math.max(1, this.sampleRays);

    for (let p = 0; p < pixels; p++) {
      const hIdx = p * 3;
      const rRaw = hdr[hIdx] * invSamples;
      const gRaw = hdr[hIdx + 1] * invSamples;
      const bRaw = hdr[hIdx + 2] * invSamples;

      const peak = rRaw > gRaw ? (rRaw > bRaw ? rRaw : bRaw) : gRaw > bRaw ? gRaw : bRaw;
      const oIdx = p * 4;
      if (peak < 1e-5) {
        outRgba[oIdx] = 0;
        outRgba[oIdx + 1] = 0;
        outRgba[oIdx + 2] = 0;
        outRgba[oIdx + 3] = 0;
        continue;
      }

      // Subtle incandescent white-core bleed only at intense focal caustic cusps
      const hotBleed = Math.max(0, (peak - 0.85) * 0.14);
      const rIn = rRaw + hotBleed;
      const gIn = gRaw + hotBleed;
      const bIn = bRaw + hotBleed;

      // ACES-inspired smooth filmic curve: x*(2.51x + 0.03) / (x*(2.43x + 0.59) + 0.14)
      const aces = (x: number) => {
        const num = x * (2.51 * x + 0.03);
        const den = x * (2.43 * x + 0.59) + 0.14;
        return Math.min(1, Math.max(0, num / den));
      };

      const rMap = aces(rIn);
      const gMap = aces(gIn);
      const bMap = aces(bIn);

      // Fast sRGB gamma encoding
      const srgb = (c: number) =>
        c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

      outRgba[oIdx] = Math.round(srgb(rMap) * 255);
      outRgba[oIdx + 1] = Math.round(srgb(gMap) * 255);
      outRgba[oIdx + 2] = Math.round(srgb(bMap) * 255);
      outRgba[oIdx + 3] = Math.min(255, Math.round(Math.min(1, peak * 1.8) * 255));
    }
  }
}

/**
 * Browser progressive caustic pass controller: manages an offscreen HDR accumulator
 * and sRGB tone-mapped canvas composited onto the optical bench at 60fps.
 */
export class StochasticCausticAccumulator {
  private buffer: CausticHdrBuffer | null = null;
  private offCanvas: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private imgData: ImageData | null = null;
  private lastTransformKey = '';
  private readonly maxRays: number;

  constructor(maxRays = 6000) {
    this.maxRays = maxRays;
    this.offCanvas = document.createElement('canvas');
    this.offCtx = this.offCanvas.getContext('2d')!;
  }

  get totalRays(): number {
    return this.buffer ? this.buffer.sampleRays : 0;
  }

  get isConverged(): boolean {
    return this.totalRays >= this.maxRays;
  }

  get canvas(): HTMLCanvasElement | null {
    return this.buffer && this.buffer.sampleRays > 0 ? this.offCanvas : null;
  }

  reset(): void {
    if (this.buffer) {
      this.buffer.clear();
    }
    this.lastTransformKey = '';
  }

  /**
   * Advances progressive stochastic photon accumulation by `batchRays` for the current frame.
   * Automatically resets when the bench viewport or pan/zoom transform changes.
   */
  step(system: OpticalSystem, xf: BenchTransform, batchRays = 135): void {
    const scaleDown = Math.min(0.72, 540 / Math.max(1, xf.width));
    const bw = Math.max(160, Math.round(xf.width * scaleDown));
    const bh = Math.max(100, Math.round(xf.height * scaleDown));

    const xfKey = `${bw}|${bh}|${xf.centerZ.toFixed(3)}|${xf.centerY.toFixed(3)}|${xf.scale.toFixed(4)}`;
    if (!this.buffer || this.buffer.width !== bw || this.buffer.height !== bh) {
      this.buffer = new CausticHdrBuffer(bw, bh);
      this.offCanvas.width = bw;
      this.offCanvas.height = bh;
      this.imgData = this.offCtx.createImageData(bw, bh);
      this.lastTransformKey = xfKey;
    } else if (xfKey !== this.lastTransformKey) {
      this.buffer.clear();
      this.lastTransformKey = xfKey;
    }

    if (this.buffer.sampleRays >= this.maxRays) {
      return;
    }

    const sxRatio = bw / Math.max(1, xf.width);
    const syRatio = bh / Math.max(1, xf.height);
    const worldToBuf = (z: number, y: number): [number, number] => {
      const [sx, sy] = xf.worldToScreen(z, y);
      return [sx * sxRatio, sy * syRatio];
    };

    const remaining = this.maxRays - this.buffer.sampleRays;
    const count = Math.min(batchRays, remaining);
    this.buffer.accumulateBatch(system, worldToBuf, count);

    // Calibrate exposure for prism vs multi-lens so rainbow caustics glow richly without washing out
    const isPrismOnly = system.elements.every((e) => e.kind === 'prism');
    const exposure = isPrismOnly ? 32.0 : 21.0;

    if (this.imgData) {
      this.buffer.toneMapToRgba(this.imgData.data, exposure);
      this.offCtx.putImageData(this.imgData, 0, 0);
    }
  }
}
