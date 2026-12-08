import { clamp } from '../sim/noise';
import type { PaleoclimateSeries } from '../sim/types';

const PAD_L = 32;
const PAD_R = 30;
const PAD_T = 14;
const PAD_B = 18;

/**
 * Converts a clientX coordinate on the Paleoclimate Analytics canvas into a deep-time ageMa [500 -> 0].
 */
export function ageMaFromClimateCanvasX(canvas: HTMLCanvasElement, clientX: number): number {
  const rect = canvas.getBoundingClientRect();
  const plotW = Math.max(1, rect.width - PAD_L - PAD_R);
  const t = clamp((clientX - rect.left - PAD_L) / plotW, 0, 1);
  return (1 - t) * 500;
}

/**
 * M22 — Renders the deep-time 500 Ma -> 0 Ma Paleoclimate chart plotting
 * Mean Elevation (km), Glaciation (%), and Rain-Shadow Aridity (%) with a live vertical playhead.
 */
export function renderClimateAnalyticsCanvas(
  canvas: HTMLCanvasElement,
  series: PaleoclimateSeries,
  currentAgeMa: number
): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 312;
  const cssH = canvas.clientHeight || 112;
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  // Obsidian chart background
  const bgGrad = ctx.createLinearGradient(0, 0, 0, cssH);
  bgGrad.addColorStop(0, '#09101d');
  bgGrad.addColorStop(1, '#060a12');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, cssW, cssH);

  const plotW = Math.max(10, cssW - PAD_L - PAD_R);
  const plotH = Math.max(10, cssH - PAD_T - PAD_B);
  const points = series.points;
  const maxElev = Math.max(1.5, series.maxElevationKm);

  const xOfAge = (ageMa: number): number => PAD_L + (1 - clamp(ageMa, 0, 500) / 500) * plotW;
  const yOfElev = (elevKm: number): number => PAD_T + (1 - clamp(elevKm / maxElev, 0, 1)) * plotH;
  const yOfPct = (pct: number): number => PAD_T + (1 - clamp(pct / 100, 0, 1)) * plotH;

  // Horizontal grid lines (0%, 50%, 100%)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.font = '8.5px JetBrains Mono, ui-monospace, monospace';

  for (const frac of [0, 0.5, 1]) {
    const y = PAD_T + (1 - frac) * plotH;
    ctx.beginPath();
    ctx.moveTo(PAD_L, y);
    ctx.lineTo(PAD_L + plotW, y);
    ctx.stroke();

    // Left axis: Mean Elevation (km)
    ctx.fillStyle = 'rgba(251, 191, 36, 0.78)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${(frac * maxElev).toFixed(1)}k`, PAD_L - 4, y);

    // Right axis: Percentage (%)
    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(frac * 100)}%`, PAD_L + plotW + 4, y);
  }

  // Vertical epoch grid ticks (500, 300, 180, 80, 0 Ma)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const ageTick of [500, 350, 200, 100, 0]) {
    const x = xOfAge(ageTick);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.beginPath();
    ctx.moveTo(x, PAD_T);
    ctx.lineTo(x, PAD_T + plotH);
    ctx.stroke();

    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.fillText(ageTick === 0 ? '0 Ma' : `${ageTick}`, x, PAD_T + plotH + 4);
  }

  if (points.length >= 2) {
    // 1. Subtle gradient fill under Mean Elevation curve
    ctx.beginPath();
    ctx.moveTo(xOfAge(points[0].ageMa), PAD_T + plotH);
    for (let i = 0; i < points.length; i++) {
      ctx.lineTo(xOfAge(points[i].ageMa), yOfElev(points[i].meanElevationKm));
    }
    ctx.lineTo(xOfAge(points[points.length - 1].ageMa), PAD_T + plotH);
    ctx.closePath();
    const areaGrad = ctx.createLinearGradient(0, PAD_T, 0, PAD_T + plotH);
    areaGrad.addColorStop(0, 'rgba(251, 191, 36, 0.22)');
    areaGrad.addColorStop(1, 'rgba(251, 191, 36, 0.02)');
    ctx.fillStyle = areaGrad;
    ctx.fill();

    // Helper to stroke a crisp curve
    const drawCurve = (
      color: string,
      width: number,
      getY: (p: PaleoclimateSeries['points'][number]) => number,
      dash: number[] = []
    ): void => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.setLineDash(dash);
      ctx.beginPath();
      for (let i = 0; i < points.length; i++) {
        const x = xOfAge(points[i].ageMa);
        const y = getY(points[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    // Mean Elevation (km) — Amber
    drawCurve('#fbbf24', 1.85, (p) => yOfElev(p.meanElevationKm));
    // Rain-Shadow Aridity (%) — Terracotta Orange
    drawCurve('#f97316', 1.6, (p) => yOfPct(p.aridityPct));
    // Glaciation (%) — Glacial Ice Cyan
    drawCurve('#bae6fd', 1.6, (p) => yOfPct(p.glaciationPct));

    // Interpolate current playhead values
    const clampedAge = clamp(currentAgeMa, 0, 500);
    let idx = 0;
    for (let i = 0; i < points.length - 1; i++) {
      if (clampedAge <= points[i].ageMa && clampedAge >= points[i + 1].ageMa) {
        idx = i;
        break;
      }
    }
    const a = points[idx];
    const b = points[Math.min(points.length - 1, idx + 1)];
    const span = Math.max(1e-6, a.ageMa - b.ageMa);
    const frac = clamp((a.ageMa - clampedAge) / span, 0, 1);

    const curElev = a.meanElevationKm + (b.meanElevationKm - a.meanElevationKm) * frac;
    const curGlac = a.glaciationPct + (b.glaciationPct - a.glaciationPct) * frac;
    const curArid = a.aridityPct + (b.aridityPct - a.aridityPct) * frac;

    const px = xOfAge(clampedAge);

    // Live vertical playhead line
    ctx.save();
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.moveTo(px, PAD_T - 2);
    ctx.lineTo(px, PAD_T + plotH);
    ctx.stroke();
    ctx.restore();

    // Glowing playhead markers on each curve
    const drawDot = (y: number, color: string): void => {
      ctx.beginPath();
      ctx.arc(px, y, 3.1, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#060a12';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    };
    drawDot(yOfElev(curElev), '#fbbf24');
    drawDot(yOfPct(curArid), '#f97316');
    drawDot(yOfPct(curGlac), '#bae6fd');

    // Compact playhead age pill at top
    const pillText = `${Math.round(clampedAge)} Ma`;
    ctx.font = '600 8.5px JetBrains Mono, ui-monospace, monospace';
    const tw = ctx.measureText(pillText).width + 8;
    const pillX = clamp(px - tw * 0.5, PAD_L, PAD_L + plotW - tw);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX, 1.5, tw, 11, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fef3c7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pillText, pillX + tw * 0.5, 7);
  }

  ctx.restore();
}
