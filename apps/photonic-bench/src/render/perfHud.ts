/**
 * Photonic Bench — Real-Time Frame-Budget & Ray-Throughput Performance HUD (M29)
 *
 * Tracks live FPS, 60-frame rolling frame-time sparkline (ms), traced rays/sec,
 * progressive stochastic caustic sample count, and last 2D FFT wavefront compute
 * time (ms) in a compact toggleable dark-room telemetry pill.
 */

export interface PerfSnapshot {
  fps: number;
  lastFrameMs: number;
  avgFrameMs: number;
  maxFrameMs: number;
  raysPerSec: number;
  causticSamples: number;
  causticMax: number;
  lastFftMs: number;
  /** Ordered oldest -> newest frame durations in ms (up to capacity) */
  historyMs: number[];
}

export class PerfTelemetryTracker {
  private readonly capacity: number;
  private readonly frameRing: Float32Array;
  private readonly rayRing: Float32Array;
  private head = 0;
  private count = 0;
  private lastFrameMs = 16.67;
  private causticSamples = 0;
  private causticMax = 6000;
  private lastFftMs = 0;

  constructor(capacity = 60) {
    this.capacity = Math.max(10, Math.round(capacity));
    this.frameRing = new Float32Array(this.capacity);
    this.rayRing = new Float32Array(this.capacity);
  }

  recordFftCompute(elapsedMs: number): void {
    if (Number.isFinite(elapsedMs) && elapsedMs >= 0) {
      this.lastFftMs = elapsedMs;
    }
  }

  recordFrame(
    frameDeltaMs: number,
    raysTracedThisFrame: number,
    causticSamples: number,
    causticMax = 6000
  ): void {
    const safeDt = Number.isFinite(frameDeltaMs)
      ? Math.max(0.5, Math.min(250, frameDeltaMs))
      : 16.67;
    const safeRays = Number.isFinite(raysTracedThisFrame)
      ? Math.max(0, raysTracedThisFrame)
      : 0;

    this.lastFrameMs = safeDt;
    this.frameRing[this.head] = safeDt;
    this.rayRing[this.head] = safeRays;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;

    this.causticSamples = Number.isFinite(causticSamples) ? Math.max(0, Math.round(causticSamples)) : 0;
    this.causticMax = Number.isFinite(causticMax) ? Math.max(1, Math.round(causticMax)) : 6000;
  }

  getSnapshot(): PerfSnapshot {
    const n = this.count;
    if (n === 0) {
      return {
        fps: 60,
        lastFrameMs: 16.67,
        avgFrameMs: 16.67,
        maxFrameMs: 16.67,
        raysPerSec: 0,
        causticSamples: this.causticSamples,
        causticMax: this.causticMax,
        lastFftMs: this.lastFftMs,
        historyMs: [],
      };
    }

    const historyMs = new Array<number>(n);
    const start = n < this.capacity ? 0 : this.head;
    let sumMs = 0;
    let maxMs = 0;
    let sumRays = 0;

    for (let i = 0; i < n; i++) {
      const idx = (start + i) % this.capacity;
      const dt = this.frameRing[idx];
      historyMs[i] = dt;
      sumMs += dt;
      if (dt > maxMs) maxMs = dt;
      sumRays += this.rayRing[idx];
    }

    const avgFrameMs = sumMs / n;
    const fps = avgFrameMs > 1e-3 ? Math.min(240, 1000 / avgFrameMs) : 60;
    const raysPerSec = sumMs > 1e-3 ? (sumRays / sumMs) * 1000 : 0;

    return {
      fps,
      lastFrameMs: this.lastFrameMs,
      avgFrameMs,
      maxFrameMs: maxMs,
      raysPerSec,
      causticSamples: this.causticSamples,
      causticMax: this.causticMax,
      lastFftMs: this.lastFftMs,
      historyMs,
    };
  }
}

export function formatRaysPerSec(raysPerSec: number): string {
  if (!Number.isFinite(raysPerSec) || raysPerSec <= 0) return '0/s';
  if (raysPerSec >= 1_000_000) return `${(raysPerSec / 1_000_000).toFixed(2)}M/s`;
  if (raysPerSec >= 1000) return `${(raysPerSec / 1000).toFixed(1)}k/s`;
  return `${Math.round(raysPerSec)}/s`;
}

/**
 * Draws the 60-sample frame-time sparkline (ms) with a 16.6ms (60fps) dashed budget line.
 */
export function renderPerfSparkline(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  snap: PerfSnapshot
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  const padX = 3;
  const padY = 3;
  const pw = Math.max(8, w - padX * 2);
  const ph = Math.max(8, h - padY * 2);

  // Scale ceiling: at least 33.3ms (30fps) so 16.6ms sits cleanly around mid-height
  const maxScale = Math.max(33.3, snap.maxFrameMs * 1.12);
  const yForMs = (ms: number) =>
    padY + ph * (1 - Math.min(1, Math.max(0, ms / maxScale)));

  // 16.67ms (60fps) dashed budget guide line
  const y60 = yForMs(16.67);
  ctx.save();
  ctx.strokeStyle = 'rgba(115, 240, 203, 0.36)';
  ctx.setLineDash([3, 2]);
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(padX, y60);
  ctx.lineTo(padX + pw, y60);
  ctx.stroke();
  ctx.restore();

  const hist = snap.historyMs;
  if (hist.length < 2) return;

  const stepX = pw / Math.max(1, hist.length - 1);

  // Filled under-curve gradient
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < hist.length; i++) {
    const x = padX + i * stepX;
    const y = yForMs(hist[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle =
    snap.avgFrameMs <= 18 ? '#5ce6ff' : snap.avgFrameMs <= 34 ? '#ffbe5c' : '#ff7b8d';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.lineTo(padX + (hist.length - 1) * stepX, padY + ph);
  ctx.lineTo(padX, padY + ph);
  ctx.closePath();
  ctx.fillStyle =
    snap.avgFrameMs <= 18
      ? 'rgba(92, 230, 255, 0.14)'
      : snap.avgFrameMs <= 34
        ? 'rgba(255, 190, 92, 0.14)'
        : 'rgba(255, 123, 141, 0.16)';
  ctx.fill();
  ctx.restore();
}
