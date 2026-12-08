/**
 * Photonic Bench — High-Resolution Offline Spectral Path-Traced Poster Export (M20)
 *
 * Runs an asynchronous chunked high-sample (50,000 stochastic spectral rays)
 * 2560×1440 HDR ACES filmic tone-mapped optical bench + caustic exhibition poster
 * render without blocking the UI thread, producing a crisp one-click PNG download.
 */

import { wavelengthToSRGB } from '../sim/glass';
import {
  analyzeOpticalSystem,
  OpticalMetrics,
  OpticalSystem,
  traceBenchFan,
} from '../sim/optics';
import { BARREL_MATERIALS, NOMINAL_TEMPERATURE_C } from '../sim/thermal';
import {
  BenchTransform,
  computeBenchTransform,
  renderOpticalBench,
} from './benchRenderer';
import { CausticHdrBuffer } from './causticPass';

export const POSTER_WIDTH = 2560;
export const POSTER_HEIGHT = 1440;
export const POSTER_TOTAL_RAYS = 50_000;

export interface PosterProgress {
  raysDone: number;
  totalRays: number;
  /** Overall completion [0..1] */
  fraction: number;
  stage: 'tracing' | 'tonemapping' | 'compositing' | 'encoding' | 'done';
}

export interface PosterSpectralResult {
  width: number;
  height: number;
  totalRays: number;
  hdrBuffer: CausticHdrBuffer;
  rgba: Uint8ClampedArray;
  peakRadiance: number;
  litPixelCount: number;
}

export interface PosterExportOptions {
  width?: number;
  height?: number;
  totalRays?: number;
  chunkRays?: number;
  pan?: { z: number; y: number };
  zoom?: number;
  onProgress?: (progress: PosterProgress) => void;
  isCancelled?: () => boolean;
}

export interface PosterExportOutput {
  blob: Blob;
  width: number;
  height: number;
  totalRays: number;
  elapsedMs: number;
}

/**
 * Computes the optical bench viewport transform tailored for a widescreen 16:9
 * exhibition poster, reserving a clean bottom typography strip.
 */
export function computePosterTransform(
  system: OpticalSystem,
  width = POSTER_WIDTH,
  height = POSTER_HEIGHT,
  pan = { z: 0, y: 0 },
  zoom = 1.0
): BenchTransform {
  const usableH = Math.round(height * 0.89);
  const baseXf = computeBenchTransform(system, width, usableH, pan, zoom);
  return {
    width,
    height,
    centerZ: baseXf.centerZ,
    centerY: baseXf.centerY,
    scale: baseXf.scale,
    worldToScreen(z: number, y: number): [number, number] {
      const sx = width * 0.5 + (z - baseXf.centerZ) * baseXf.scale;
      const sy = usableH * 0.5 - (y - baseXf.centerY) * baseXf.scale;
      return [sx, sy];
    },
    screenToWorld(sx: number, sy: number): [number, number] {
      const z = baseXf.centerZ + (sx - width * 0.5) / baseXf.scale;
      const y = baseXf.centerY - (sy - usableH * 0.5) / baseXf.scale;
      return [z, y];
    },
  };
}

/**
 * Pure DOM-independent high-resolution stochastic spectral HDR path-traced buffer
 * generator (chunk-steppable and directly verifiable in Vitest).
 */
export class PosterSpectralSession {
  readonly width: number;
  readonly height: number;
  readonly totalRays: number;
  readonly transform: BenchTransform;
  readonly hdrBuffer: CausticHdrBuffer;
  private readonly system: OpticalSystem;

  constructor(
    system: OpticalSystem,
    opts?: {
      width?: number;
      height?: number;
      totalRays?: number;
      pan?: { z: number; y: number };
      zoom?: number;
    }
  ) {
    this.system = system;
    this.width = Math.max(64, Math.round(opts?.width ?? POSTER_WIDTH));
    this.height = Math.max(36, Math.round(opts?.height ?? POSTER_HEIGHT));
    this.totalRays = Math.max(100, Math.round(opts?.totalRays ?? POSTER_TOTAL_RAYS));
    this.transform = computePosterTransform(
      system,
      this.width,
      this.height,
      opts?.pan ?? { z: 0, y: 0 },
      opts?.zoom ?? 1.0
    );
    this.hdrBuffer = new CausticHdrBuffer(this.width, this.height);
  }

  get raysDone(): number {
    return this.hdrBuffer.sampleRays;
  }

  get isComplete(): boolean {
    return this.hdrBuffer.sampleRays >= this.totalRays;
  }

  /**
   * Advances stochastic spectral ray accumulation by up to `batchRays` photons.
   */
  stepChunk(batchRays: number): number {
    const remaining = this.totalRays - this.hdrBuffer.sampleRays;
    if (remaining <= 0) return 0;
    const count = Math.min(batchRays, remaining);
    this.hdrBuffer.accumulateBatch(
      this.system,
      (z, y) => this.transform.worldToScreen(z, y),
      count,
      { includeGhosts: this.system.showGhosts }
    );
    return count;
  }

  /**
   * Tone-maps the accumulated HDR radiance buffer into sRGB RGBA pixels using
   * calibrated ACES filmic compression tailored for high-resolution exhibition print.
   */
  finalizeToneMap(): PosterSpectralResult {
    const rgba = new Uint8ClampedArray(this.width * this.height * 4);
    const isPrismOnly = this.system.elements.every((e) => e.kind === 'prism');
    // Scale exposure slightly with vertical resolution because high-res lines cover smaller angular pixel height
    const resScale = Math.sqrt((this.width * this.height) / (540 * 320));
    const exposure = (isPrismOnly ? 34.0 : 24.0) * resScale;
    this.hdrBuffer.toneMapToRgba(rgba, exposure);

    let peakRadiance = 0;
    let litPixelCount = 0;
    const hdr = this.hdrBuffer.hdr;
    const pixels = this.width * this.height;
    for (let p = 0; p < pixels; p++) {
      const idx = p * 3;
      const m = Math.max(hdr[idx], hdr[idx + 1], hdr[idx + 2]);
      if (m > peakRadiance) peakRadiance = m;
      if (rgba[p * 4 + 3] > 8) litPixelCount++;
    }

    return {
      width: this.width,
      height: this.height,
      totalRays: this.hdrBuffer.sampleRays,
      hdrBuffer: this.hdrBuffer,
      rgba,
      peakRadiance,
      litPixelCount,
    };
  }
}

/**
 * Convenience synchronous helper for headless testing of high-res spectral HDR poster generation.
 */
export function generatePosterSpectralBuffer(
  system: OpticalSystem,
  width = 320,
  height = 180,
  totalRays = 1200,
  chunkRays = 400
): PosterSpectralResult {
  const session = new PosterSpectralSession(system, { width, height, totalRays });
  while (!session.isComplete) {
    session.stepChunk(chunkRays);
  }
  return session.finalizeToneMap();
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Asynchronously renders a 2560×1440 50,000-ray HDR spectral path-traced exhibition poster
 * in non-blocking chunks with live progress callbacks, returning a PNG Blob ready for download.
 */
export async function renderExhibitionPosterPNG(
  system: OpticalSystem,
  existingMetrics?: OpticalMetrics,
  opts?: PosterExportOptions
): Promise<PosterExportOutput | null> {
  const t0 = performance.now();
  const width = opts?.width ?? POSTER_WIDTH;
  const height = opts?.height ?? POSTER_HEIGHT;
  const totalRays = opts?.totalRays ?? POSTER_TOTAL_RAYS;
  const chunkRays = opts?.chunkRays ?? 1500;
  const onProgress = opts?.onProgress;
  const isCancelled = opts?.isCancelled ?? (() => false);

  const session = new PosterSpectralSession(system, {
    width,
    height,
    totalRays,
    pan: opts?.pan,
    zoom: opts?.zoom,
  });

  // Stage 1: Chunked non-blocking 50,000-ray stochastic spectral path tracing
  while (!session.isComplete) {
    if (isCancelled()) return null;
    session.stepChunk(chunkRays);
    onProgress?.({
      raysDone: session.raysDone,
      totalRays,
      fraction: (session.raysDone / totalRays) * 0.86,
      stage: 'tracing',
    });
    await yieldToUi();
  }

  if (isCancelled()) return null;

  // Stage 2: ACES filmic HDR -> sRGB tone-mapping
  onProgress?.({
    raysDone: totalRays,
    totalRays,
    fraction: 0.9,
    stage: 'tonemapping',
  });
  await yieldToUi();

  const spectral = session.finalizeToneMap();
  if (isCancelled()) return null;

  // Stage 3: High-resolution exhibition bench + optical element + typography plate compositing
  onProgress?.({
    raysDone: totalRays,
    totalRays,
    fraction: 0.94,
    stage: 'compositing',
  });
  await yieldToUi();

  const causticCanvas = document.createElement('canvas');
  causticCanvas.width = width;
  causticCanvas.height = height;
  const causticCtx = causticCanvas.getContext('2d')!;
  const imgData = new ImageData(new Uint8ClampedArray(spectral.rgba), width, height);
  causticCtx.putImageData(imgData, 0, 0);

  const posterCanvas = document.createElement('canvas');
  posterCanvas.width = width;
  posterCanvas.height = height;
  const ctx = posterCanvas.getContext('2d')!;

  const metrics = existingMetrics ?? analyzeOpticalSystem(system);
  const benchTrace = traceBenchFan(system);

  // Render full bench optical geometry + HDR 50,000-ray caustic pass at native 2560×1440
  renderOpticalBench(ctx, system, benchTrace, metrics, session.transform, {
    selectedId: null,
    hoveredId: null,
    showCaustics: true,
    showNormals: false,
    showGrid: true,
    pulsePhase: 0,
    causticCanvas,
  });

  // Additive soft cinema bloom pass over intense focal caustics
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.28;
  ctx.filter = 'blur(8px)';
  ctx.drawImage(causticCanvas, 0, 0);
  ctx.restore();

  // Exhibition title & optical telemetry footer plate
  drawPosterExhibitionPlate(ctx, width, height, system, metrics, totalRays);

  if (isCancelled()) return null;

  // Stage 4: Encode lossless PNG Blob
  onProgress?.({
    raysDone: totalRays,
    totalRays,
    fraction: 0.98,
    stage: 'encoding',
  });
  await yieldToUi();

  const blob = await new Promise<Blob>((resolve, reject) => {
    posterCanvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Failed to encode 2560×1440 PNG poster'));
      },
      'image/png'
    );
  });

  onProgress?.({
    raysDone: totalRays,
    totalRays,
    fraction: 1.0,
    stage: 'done',
  });

  return {
    blob,
    width,
    height,
    totalRays,
    elapsedMs: performance.now() - t0,
  };
}

function drawPosterExhibitionPlate(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  system: OpticalSystem,
  metrics: OpticalMetrics,
  totalRays: number
): void {
  const plateH = Math.round(h * 0.115);
  const plateY = h - plateH;

  ctx.save();

  // Frosted obsidian bottom plate
  const plateGrad = ctx.createLinearGradient(0, plateY - 24, 0, h);
  plateGrad.addColorStop(0, 'rgba(5, 7, 12, 0)');
  plateGrad.addColorStop(0.24, 'rgba(6, 10, 18, 0.92)');
  plateGrad.addColorStop(1, 'rgba(4, 6, 11, 0.98)');
  ctx.fillStyle = plateGrad;
  ctx.fillRect(0, plateY - 24, w, plateH + 24);

  // Subtle hairline rule
  ctx.strokeStyle = 'rgba(120, 175, 230, 0.24)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(64, plateY + 4);
  ctx.lineTo(w - 64, plateY + 4);
  ctx.stroke();

  // Left: Exhibition title & subtitle
  ctx.fillStyle = '#e8f2fc';
  ctx.font = '700 36px -apple-system, BlinkMacSystemFont, Inter, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(system.name.toUpperCase(), 64, plateY + 58);

  ctx.fillStyle = '#8aa8c7';
  ctx.font = '500 18px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(
    `PHOTONIC BENCH · ${totalRays.toLocaleString()} STOCHASTIC SPECTRAL RAYS · ${w}×${h} HDR ACES`,
    64,
    plateY + 92
  );

  // Continuous CIE 1931 visible spectrum calibration bar (400..700 nm)
  const barW = 360;
  const barH = 7;
  const barX = 64;
  const barY = plateY + 112;
  const steps = 60;
  for (let i = 0; i < steps; i++) {
    const wl = 400 + (i / (steps - 1)) * 300;
    const [r, g, b] = wavelengthToSRGB(wl);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(barX + (i / steps) * barW, barY, Math.ceil(barW / steps) + 1, barH);
  }
  ctx.fillStyle = '#6c85a3';
  ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('400nm', barX, barY + 23);
  ctx.textAlign = 'center';
  ctx.fillText('550nm', barX + barW * 0.5, barY + 23);
  ctx.textAlign = 'right';
  ctx.fillText('700nm', barX + barW, barY + 23);

  // Right: Optical prescription telemetry cards
  const eflStr = Math.abs(metrics.eflMm) > 1 ? `${metrics.eflMm.toFixed(1)} mm` : 'PRISM';
  const rmsStr =
    metrics.rmsSpotRadiusMm < 0.5
      ? `${(metrics.rmsSpotRadiusMm * 1000).toFixed(0)} µm`
      : `${metrics.rmsSpotRadiusMm.toFixed(2)} mm`;
  const lcaStr =
    Math.abs(metrics.lcaMm) < 0.5
      ? `${(metrics.lcaMm * 1000).toFixed(0)} µm`
      : `${metrics.lcaMm.toFixed(2)} mm`;
  const tempC = system.thermal?.temperatureC ?? NOMINAL_TEMPERATURE_C;
  const barrelId = system.thermal?.barrelMaterial ?? 'aluminum';
  const barrelShort = BARREL_MATERIALS[barrelId].shortName.split(' ')[0];

  const stats: Array<[string, string]> = [
    ['EFL', eflStr],
    ['APERTURE', `f/${metrics.fNumber.toFixed(2)}`],
    ['RMS SPOT', rmsStr],
    ['LCA', lcaStr],
    ['TRANS', `${(metrics.avgTransmission * 100).toFixed(1)}%`],
    ['ENV', `${Math.round(tempC)}°C · ${barrelShort}`],
  ];

  const cardW = 165;
  const cardGap = 14;
  const totalCardsW = stats.length * cardW + (stats.length - 1) * cardGap;
  let cx = w - 64 - totalCardsW;
  const cy = plateY + 34;

  for (const [k, v] of stats) {
    ctx.fillStyle = 'rgba(12, 19, 32, 0.85)';
    ctx.strokeStyle = 'rgba(120, 175, 225, 0.25)';
    ctx.lineWidth = 1.2;
    ctx.fillRect(cx, cy, cardW, 74);
    ctx.strokeRect(cx, cy, cardW, 74);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#6c85a3';
    ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(k, cx + cardW - 14, cy + 25);

    ctx.fillStyle = '#5ce6ff';
    ctx.font = '700 22px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(v, cx + cardW - 14, cy + 56);

    cx += cardW + cardGap;
  }

  // Subtle corner exhibition border
  ctx.strokeStyle = 'rgba(130, 185, 240, 0.16)';
  ctx.lineWidth = 2;
  ctx.strokeRect(22, 22, w - 44, h - 44);

  ctx.restore();
}
