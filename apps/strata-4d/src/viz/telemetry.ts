import { clamp } from '../sim/noise';
import { STACKED_LAYER_COUNT } from '../sim/types';

export type TelemetryBudgetStatus = 'optimal' | 'steady' | 'heavy';

export interface RenderStatsSnapshot {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  gridSize: number;
  horizonCount: number;
}

export interface TelemetryMetrics {
  fps: number;
  frameTimeMs: number;
  p95FrameTimeMs: number;
  minFps: number;
  sampleCount: number;
  budgetStatus: TelemetryBudgetStatus;
  historyMs: readonly number[];
  render: RenderStatsSnapshot;
}

export class PerformanceTelemetryTracker {
  private readonly capacity: number;
  private history: number[] = [];
  private emaFrameMs = 16.67;
  private hasSample = false;
  private renderStats: RenderStatsSnapshot = {
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    gridSize: 96,
    horizonCount: STACKED_LAYER_COUNT,
  };

  constructor(capacity = 60) {
    this.capacity = Math.max(10, Math.min(240, Math.floor(capacity)));
  }

  public recordFrame(
    frameTimeMs: number,
    renderUpdate?: Partial<RenderStatsSnapshot>
  ): TelemetryMetrics {
    const safeMs = Number.isFinite(frameTimeMs) ? clamp(frameTimeMs, 1.0, 250.0) : 16.67;

    if (!this.hasSample) {
      this.emaFrameMs = safeMs;
      this.hasSample = true;
    } else {
      this.emaFrameMs = this.emaFrameMs * 0.85 + safeMs * 0.15;
    }

    this.history.push(safeMs);
    if (this.history.length > this.capacity) {
      this.history.shift();
    }

    if (renderUpdate) {
      this.renderStats = {
        ...this.renderStats,
        ...renderUpdate,
      };
    }

    return this.getMetrics();
  }

  public getMetrics(): TelemetryMetrics {
    const n = this.history.length;
    if (n === 0) {
      return {
        fps: 60,
        frameTimeMs: 16.67,
        p95FrameTimeMs: 16.67,
        minFps: 60,
        sampleCount: 0,
        budgetStatus: 'optimal',
        historyMs: [],
        render: { ...this.renderStats },
      };
    }

    const sorted = [...this.history].sort((a, b) => a - b);
    const p95Idx = Math.min(n - 1, Math.floor(0.95 * (n - 1)));
    const p95FrameTimeMs = sorted[p95Idx];
    const worstMs = sorted[n - 1];

    const fps = clamp(1000 / Math.max(1, this.emaFrameMs), 1, 240);
    const minFps = clamp(1000 / Math.max(1, worstMs), 1, 240);

    let budgetStatus: TelemetryBudgetStatus = 'optimal';
    if (fps < 30) {
      budgetStatus = 'heavy';
    } else if (fps < 50) {
      budgetStatus = 'steady';
    }

    return {
      fps,
      frameTimeMs: this.emaFrameMs,
      p95FrameTimeMs,
      minFps,
      sampleCount: n,
      budgetStatus,
      historyMs: [...this.history],
      render: { ...this.renderStats },
    };
  }

  public reset(): void {
    this.history = [];
    this.emaFrameMs = 16.67;
    this.hasSample = false;
  }
}

export function formatTriangleCount(triangles: number): string {
  if (triangles >= 1_000_000) return `${(triangles / 1_000_000).toFixed(2)}M`;
  if (triangles >= 1_000) return `${(triangles / 1_000).toFixed(1)}k`;
  return String(Math.max(0, Math.round(triangles)));
}

/**
 * Renders a compact high-DPI obsidian frame-time sparkline with 60 fps (16.7 ms) and 30 fps (33.3 ms) guides.
 */
export function renderPerfSparklineCanvas(
  canvas: HTMLCanvasElement,
  historyMs: readonly number[]
): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = Math.max(120, canvas.clientWidth || 196);
  const cssH = Math.max(24, canvas.clientHeight || 32);
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  // Obsidian chart background
  ctx.fillStyle = 'rgba(6, 10, 18, 0.85)';
  ctx.fillRect(0, 0, cssW, cssH);

  const maxMs = 45;
  const toY = (ms: number): number => cssH - 2 - (clamp(ms, 0, maxMs) / maxMs) * (cssH - 5);

  // 16.7ms (60 FPS) & 33.3ms (30 FPS) reference hairlines
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.28)';
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 3]);
  const y60 = toY(16.67);
  ctx.beginPath();
  ctx.moveTo(0, y60);
  ctx.lineTo(cssW, y60);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(245, 158, 11, 0.25)';
  const y30 = toY(33.33);
  ctx.beginPath();
  ctx.moveTo(0, y30);
  ctx.lineTo(cssW, y30);
  ctx.stroke();
  ctx.setLineDash([]);

  const n = historyMs.length;
  if (n > 0) {
    const slotW = cssW / Math.max(60, n);
    const startX = cssW - n * slotW;

    // Subtle filled gradient area under sparkline
    ctx.beginPath();
    ctx.moveTo(startX, cssH);
    for (let i = 0; i < n; i++) {
      ctx.lineTo(startX + i * slotW, toY(historyMs[i]));
    }
    ctx.lineTo(startX + (n - 1) * slotW, cssH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, cssH);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.28)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0.02)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Colored sparkline stroke
    for (let i = 1; i < n; i++) {
      const ms = historyMs[i];
      ctx.strokeStyle = ms <= 20 ? '#34d399' : ms <= 34 ? '#fbbf24' : '#f87171';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(startX + (i - 1) * slotW, toY(historyMs[i - 1]));
      ctx.lineTo(startX + i * slotW, toY(ms));
      ctx.stroke();
    }
  }

  ctx.restore();
}
