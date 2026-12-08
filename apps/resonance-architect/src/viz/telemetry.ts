/**
 * M29: Real-Time WebGL & DSP Performance Telemetry Tracker and Frame-Time Sparkline Renderer.
 */

export interface PerformanceTelemetrySnapshot {
  /** Smoothed frames per second */
  fps: number;
  /** Most recent frame interval in ms */
  lastFrameMs: number;
  /** Average frame interval over rolling window in ms */
  avgFrameMs: number;
  /** 95th-percentile frame interval over rolling window in ms */
  p95FrameMs: number;
  /** Chronological frame-time history (ms) for sparkline */
  frameTimesMs: number[];
  /** WebGL renderer draw calls on last frame */
  drawCalls: number;
  /** WebGL rendered triangles on last frame */
  triangles: number;
  /** Most recent ray-tracing & acoustic simulation compute duration (ms) */
  rayTraceMs: number;
  /** Rolling 2D FDTD acoustic solver steps per second */
  fdtdStepsPerSec: number;
  /** Synthesized stereo RIR convolution length in seconds */
  rirDurationSec: number;
  /** Synthesized stereo RIR convolution buffer sample count per channel */
  rirSamples: number;
  /** RIR / AudioContext sample rate (Hz) */
  sampleRate: number;
  /** Estimated AudioContext latency (ms, 0 when audio not started) */
  audioLatencyMs: number;
}

export class PerformanceTelemetryTracker {
  private readonly capacity: number;
  private readonly ring: Float32Array;
  private writeIdx = 0;
  private filled = 0;
  private lastTickMs: number | null = null;
  private rayTraceMs = 0;

  constructor(windowSize = 60) {
    this.capacity = Math.max(16, Math.min(240, Math.round(windowSize)));
    this.ring = new Float32Array(this.capacity);
  }

  /** Record a frame timestamp (ms from performance.now()) and return computed delta (ms). */
  public recordFrame(nowMs: number): number {
    if (!Number.isFinite(nowMs)) return 0;
    if (this.lastTickMs === null) {
      this.lastTickMs = nowMs;
      return 16.67;
    }
    const rawDt = nowMs - this.lastTickMs;
    this.lastTickMs = nowMs;
    // Ignore tab-hidden multi-second stalls while preserving accurate real frame times
    const dt = Math.max(0.5, Math.min(500, rawDt));
    this.ring[this.writeIdx] = dt;
    this.writeIdx = (this.writeIdx + 1) % this.capacity;
    if (this.filled < this.capacity) this.filled++;
    return dt;
  }

  /** Record an explicit frame-time duration in ms (useful for deterministic unit tests). */
  public pushFrameTimeMs(dtMs: number): void {
    if (!Number.isFinite(dtMs) || dtMs <= 0) return;
    const clamped = Math.max(0.5, Math.min(500, dtMs));
    this.ring[this.writeIdx] = clamped;
    this.writeIdx = (this.writeIdx + 1) % this.capacity;
    if (this.filled < this.capacity) this.filled++;
  }

  public recordRayTraceMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) {
      this.rayTraceMs = ms;
    }
  }

  public getSnapshot(external: {
    drawCalls: number;
    triangles: number;
    fdtdStepsPerSec: number;
    rirDurationSec: number;
    rirSamples: number;
    sampleRate: number;
    audioLatencyMs: number;
  }): PerformanceTelemetrySnapshot {
    const count = this.filled;
    const ordered: number[] = new Array(count);
    const start = count < this.capacity ? 0 : this.writeIdx;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const val = this.ring[(start + i) % this.capacity];
      ordered[i] = val;
      sum += val;
    }

    const avgFrameMs = count > 0 ? sum / count : 16.67;
    const lastFrameMs = count > 0 ? ordered[count - 1] : 16.67;
    const fps = avgFrameMs > 0.1 ? Math.min(240, 1000 / avgFrameMs) : 60;

    let p95FrameMs = avgFrameMs;
    if (count > 0) {
      const sorted = [...ordered].sort((a, b) => a - b);
      const p95Idx = Math.min(count - 1, Math.floor(count * 0.95));
      p95FrameMs = sorted[p95Idx];
    }

    return {
      fps,
      lastFrameMs,
      avgFrameMs,
      p95FrameMs,
      frameTimesMs: ordered,
      drawCalls: Math.max(0, Math.round(external.drawCalls || 0)),
      triangles: Math.max(0, Math.round(external.triangles || 0)),
      rayTraceMs: this.rayTraceMs,
      fdtdStepsPerSec: Math.max(0, Math.round(external.fdtdStepsPerSec || 0)),
      rirDurationSec: Math.max(0, external.rirDurationSec || 0),
      rirSamples: Math.max(0, Math.round(external.rirSamples || 0)),
      sampleRate: Math.max(8000, Math.round(external.sampleRate || 44100)),
      audioLatencyMs: Math.max(0, external.audioLatencyMs || 0),
    };
  }
}

/**
 * Draw a compact high-DPI frame-time sparkline (ms) with 16.7ms (60 FPS) and 33.3ms (30 FPS) guides.
 */
export function drawPerfSparkline(
  canvas: HTMLCanvasElement,
  frameTimesMs: number[]
): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(120, canvas.clientWidth || 212);
  const h = Math.max(28, canvas.clientHeight || 36);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const padL = 2;
  const padR = 24;
  const padT = 3;
  const padB = 3;
  const plotW = Math.max(40, w - padL - padR);
  const plotH = Math.max(12, h - padT - padB);

  const maxObserved = frameTimesMs.length > 0 ? Math.max(...frameTimesMs) : 20;
  const maxMs = Math.max(36, Math.min(120, Math.ceil(maxObserved * 1.15)));
  const yOf = (ms: number) => padT + plotH - (Math.max(0, Math.min(maxMs, ms)) / maxMs) * plotH;

  // Backdrop
  ctx.fillStyle = 'rgba(7, 12, 22, 0.72)';
  ctx.beginPath();
  ctx.roundRect(padL, padT, plotW, plotH, 4);
  ctx.fill();

  // 16.7ms (60 FPS) & 33.3ms (30 FPS) guides
  ctx.font = '7.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const [ms, lbl, color] of [
    [16.67, '16ms', 'rgba(16, 204, 132, 0.45)'],
    [33.33, '33ms', 'rgba(255, 184, 77, 0.40)'],
  ] as const) {
    if (ms > maxMs) continue;
    const y = yOf(ms);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.fillText(lbl, padL + plotW + 3, y);
  }

  if (frameTimesMs.length < 2) return;

  const n = frameTimesMs.length;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const x = padL + (i / (n - 1)) * plotW;
    const y = yOf(frameTimesMs[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }

  const last = frameTimesMs[n - 1];
  const strokeColor = last <= 20 ? '#34d399' : last <= 38 ? '#ffb84d' : '#f87171';
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Soft gradient fill under curve
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.lineTo(padL, padT + plotH);
  ctx.closePath();
  const fillGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  fillGrad.addColorStop(0, last <= 20 ? 'rgba(52, 211, 153, 0.28)' : 'rgba(255, 184, 77, 0.26)');
  fillGrad.addColorStop(1, 'rgba(7, 12, 22, 0.0)');
  ctx.fillStyle = fillGrad;
  ctx.fill();
}
