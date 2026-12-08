/**
 * Photonic Bench — Live Optical Diagnostics Panel Renderers
 *
 * Core Optics Mode:
 * 1. Polychromatic 3D Spot Diagram (with Airy Disk & RMS radius)
 * 2. Modulation Transfer Function (MTF: Tangential, Sagittal & Diffraction Limit)
 * 3. Spectral Transmission T(lambda) & Multi-Layer Coating Reflectance R(lambda)
 *
 * Aberrations Mode (M13):
 * 4. Tangential Ray Intercept Fan (Delta Y vs Pupil Py across 455/550/645 nm)
 * 5. Sagittal Ray Intercept Fan (Delta X vs Pupil Px across 455/550/645 nm)
 * 6. 3rd-Order Seidel Aberration Breakdown (S_I, S_II, S_III, S_IV, S_V, C_L)
 *
 * Wavefront Mode (M09):
 * 7. Exit-Pupil Wavefront OPD Interferogram Map
 * 8. 2D Coherent FFT Diffraction PSF (Airy rings + polygonal iris diffraction spikes)
 * 9. Zernike Polynomial Aberration Decomposition (Defocus, Astigmatism, Coma, Trefoil, Spherical)
 *
 * Focus / Interferogram / Multi-Field Mode (M24, M25, M26):
 * 10. Through-Focus MTF (30 lp/mm) & Depth-of-Field Envelope
 * 11. Live Twyman-Green / Fizeau Double-Pass Interferogram Fringes
 * 12. Multi-Field Off-Axis Matrix (0°, 7°, 14° RMS Spot & Sagittal/Tangential MTF50)
 */

import { ComparatorDelta, formatSignedDeltaMm } from '../sim/comparator';
import { OpticalMetrics, RayFanSeries } from '../sim/optics';
import { MultiFieldMatrixResult, ThroughFocusResult } from '../sim/throughFocus';
import { InterferogramResult, WaveOpticsResult } from '../sim/waveOptics';

export interface MtfCompareOverlay {
  refMetrics: OpticalMetrics;
  delta: ComparatorDelta;
}

export function renderSpotDiagram(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  metrics: OpticalMetrics,
  refMetrics?: OpticalMetrics | null
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padTop = 18;
  const padBot = 23;
  const cx = w * 0.5;
  const cy = padTop + (h - padTop - padBot) * 0.5;
  const plotR = Math.max(12, Math.min(w * 0.5 - 10, (h - padTop - padBot) * 0.5 - 3));

  // Compute centroid of spot points
  let sumX = 0;
  let sumY = 0;
  let sumW = 0;
  for (const pt of metrics.spotPoints) {
    sumX += pt.x * pt.intensity;
    sumY += pt.y * pt.intensity;
    sumW += pt.intensity;
  }
  const meanX = sumW > 1e-9 ? sumX / sumW : 0;
  const meanY = sumW > 1e-9 ? sumY / sumW : 0;

  const refGeo = refMetrics ? refMetrics.geoSpotRadiusMm : 0;
  const spanMm = Math.max(
    metrics.airyRadiusMm * 3,
    metrics.geoSpotRadiusMm * 1.15,
    refGeo * 1.05,
    0.08
  );

  // Precision polar reticle circles
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.14)';
  ctx.lineWidth = 1;
  for (const frac of [0.33, 0.66, 1.0]) {
    ctx.beginPath();
    ctx.arc(cx, cy, plotR * frac, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx - plotR, cy);
  ctx.lineTo(cx + plotR, cy);
  ctx.moveTo(cx, cy - plotR);
  ctx.lineTo(cx, cy + plotR);
  ctx.stroke();

  // Optional M21 Reference A RMS radius ring (dashed cyan)
  if (refMetrics) {
    const refRmsPx = Math.min(plotR, (refMetrics.rmsSpotRadiusMm / spanMm) * plotR);
    if (refRmsPx >= 1.5) {
      ctx.save();
      ctx.strokeStyle = 'rgba(92, 230, 255, 0.72)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.arc(cx, cy, refRmsPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Airy diffraction limit disk reference circle
  const airyPx = Math.min(plotR, (metrics.airyRadiusMm / spanMm) * plotR);
  if (airyPx >= 1.5) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 212, 120, 0.72)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, airyPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Polychromatic spot intersections
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const pt of metrics.spotPoints) {
    const px = cx + ((pt.x - meanX) / spanMm) * plotR;
    const py = cy - ((pt.y - meanY) / spanMm) * plotR;
    const [r, g, b] = pt.rgb;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.85)`;
    ctx.beginPath();
    ctx.arc(px, py, 2.0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // QA Fix #1: Compact non-colliding top header (left: SPOT, right: RMS value) + bottom scale tag
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillText(refMetrics ? 'SPOT A|B' : 'SPOT', 7, 11);

  ctx.fillStyle = refMetrics ? '#ffbe5c' : '#66ecff';
  ctx.textAlign = 'right';
  const rmsStr =
    metrics.rmsSpotRadiusMm < 0.5
      ? `${(metrics.rmsSpotRadiusMm * 1000).toFixed(0)}µm`
      : `${metrics.rmsSpotRadiusMm.toFixed(2)}mm`;
  ctx.fillText(rmsStr, w - 7, 11);

  ctx.fillStyle = 'rgba(140, 170, 202, 0.56)';
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  const scaleStr = spanMm < 1 ? `±${(spanMm * 1000).toFixed(0)}µm` : `±${spanMm.toFixed(2)}mm`;
  ctx.fillText(scaleStr, cx, h - 9);
}

export function renderMtfChart(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  metrics: OpticalMetrics,
  compare?: MtfCompareOverlay | null
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padL = 24;
  const padR = 8;
  const padT = 18;
  const padB = 16;
  const pw = Math.max(10, w - padL - padR);
  const ph = Math.max(10, h - padT - padB);

  // Horizontal grid lines (0, 0.5, 1.0)
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.13)';
  ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(140, 170, 202, 0.55)';
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  for (const v of [0, 0.5, 1.0]) {
    const y = padT + ph * (1 - v);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + pw, y);
    ctx.stroke();
    ctx.fillText(v.toFixed(1), padL - 3, y + 3);
  }

  // Vertical frequency grid (0, 50, 100 lp/mm)
  ctx.textAlign = 'center';
  for (const f of [0, 50, 100]) {
    const x = padL + (f / 100) * pw;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + ph);
    ctx.stroke();
    ctx.fillText(`${f}`, x, h - 4);
  }

  const curve = metrics.mtfCurve;
  if (curve.length < 2) return;

  const plotCurve = (
    samples: typeof curve,
    getter: (s: (typeof curve)[number]) => number,
    stroke: string,
    dashed = false,
    lineWidth = dashed ? 1.0 : 1.7,
    fillUnder?: string
  ) => {
    ctx.save();
    ctx.beginPath();
    samples.forEach((s, i) => {
      const x = padL + (s.freqLpMm / 100) * pw;
      const y = padT + ph * (1 - Math.min(1, Math.max(0, getter(s))));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.stroke();

    if (fillUnder) {
      ctx.lineTo(padL + pw, padT + ph);
      ctx.lineTo(padL, padT + ph);
      ctx.closePath();
      ctx.fillStyle = fillUnder;
      ctx.fill();
    }
    ctx.restore();
  };

  plotCurve(curve, (s) => s.diffractionLimit, 'rgba(155, 180, 210, 0.36)', true, 0.95);

  if (compare && compare.refMetrics.mtfCurve.length >= 2) {
    // M21 A/B Comparator Mode: Reference A (dashed cyan) vs Live Lens B (solid amber)
    plotCurve(
      compare.refMetrics.mtfCurve,
      (s) => 0.5 * (s.tangential + s.sagittal),
      '#5ce6ff',
      true,
      1.6
    );
    plotCurve(
      curve,
      (s) => 0.5 * (s.tangential + s.sagittal),
      '#ffbe5c',
      false,
      1.95,
      'rgba(255, 190, 92, 0.11)'
    );

    // Compact ΔRMS & ΔLCA comparison badge tucked cleanly inside upper-right of plot
    const d = compare.delta;
    const rmsTag = `ΔR ${formatSignedDeltaMm(d.deltaRmsMm)}`;
    const lcaTag = `ΔC ${formatSignedDeltaMm(d.deltaLcaMm)}`;
    ctx.save();
    ctx.font = '600 7.2px ui-monospace, SFMono-Regular, Menlo, monospace';
    const bW = Math.min(pw - 4, Math.max(ctx.measureText(rmsTag).width, ctx.measureText(lcaTag).width) + 8);
    const bH = 21;
    const bx = padL + pw - bW - 2;
    const by = padT + 2;
    ctx.fillStyle = 'rgba(6, 11, 20, 0.86)';
    ctx.strokeStyle = 'rgba(130, 185, 240, 0.32)';
    ctx.lineWidth = 0.9;
    ctx.fillRect(bx, by, bW, bH);
    ctx.strokeRect(bx, by, bW, bH);

    ctx.textAlign = 'right';
    ctx.fillStyle = d.rmsImproved ? '#73f0cb' : d.deltaRmsMm > 1e-4 ? '#ff8fa3' : '#b8d0e8';
    ctx.fillText(rmsTag, bx + bW - 3.5, by + 8.5);
    ctx.fillStyle = d.lcaImproved ? '#73f0cb' : d.deltaLcaMm > 1e-4 ? '#ff8fa3' : '#b8d0e8';
    ctx.fillText(lcaTag, bx + bW - 3.5, by + 18);
    ctx.restore();

    // Header: MTF A|B with cyan A (dashed) & amber B (solid)
    ctx.textAlign = 'left';
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(175, 206, 238, 0.88)';
    ctx.fillText('MTF A|B', 7, 11);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#5ce6ff';
    ctx.fillText('A┄', w - 20, 11);
    ctx.fillStyle = '#ffbe5c';
    ctx.fillText('B━', w - 6, 11);
    return;
  }

  // Standard single-lens Tangential / Sagittal MTF mode
  plotCurve(curve, (s) => s.sagittal, '#ffb95c', false, 1.7);
  plotCurve(curve, (s) => s.tangential, '#4ce4ff', false, 1.7, 'rgba(76, 228, 255, 0.08)');

  // Compact non-colliding header
  ctx.textAlign = 'left';
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.fillText('MTF', 7, 11);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#4ce4ff';
  ctx.fillText('T', w - 18, 11);
  ctx.fillStyle = '#ffb95c';
  ctx.fillText('S', w - 7, 11);
}

export function renderSpectralChart(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  metrics: OpticalMetrics
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padL = 26;
  const padR = 8;
  const padT = 18;
  const padB = 19;
  const pw = Math.max(10, w - padL - padR);
  const ph = Math.max(10, h - padT - padB);

  const curve = metrics.spectralCurve;
  if (curve.length < 2) return;

  // Grid lines (0%, 50%, 100%)
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.13)';
  ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(140, 170, 202, 0.55)';
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  for (const pct of [0, 50, 100]) {
    const y = padT + ph * (1 - pct / 100);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + pw, y);
    ctx.stroke();
    ctx.fillText(`${pct}%`, padL - 3, y + 3);
  }

  // Visible spectrum rainbow reference bar along the x-axis
  const barY = padT + ph + 3;
  for (let i = 0; i < curve.length - 1; i++) {
    const s = curve[i];
    const x0 = padL + ((s.wavelengthNm - 380) / 400) * pw;
    const x1 = padL + ((curve[i + 1].wavelengthNm - 380) / 400) * pw;
    const [r, g, b] = s.rgb;
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.fillRect(x0, barY, Math.ceil(x1 - x0) + 1, 3.2);
  }

  // Wavelength labels
  ctx.fillStyle = 'rgba(140, 170, 202, 0.58)';
  ctx.textAlign = 'center';
  for (const wl of [400, 550, 700]) {
    const x = padL + ((wl - 380) / 400) * pw;
    ctx.fillText(`${wl}`, x, h - 3);
  }

  // Filled Transmission curve T(lambda)
  ctx.save();
  ctx.beginPath();
  curve.forEach((s, i) => {
    const x = padL + ((s.wavelengthNm - 380) / 400) * pw;
    const y = padT + ph * (1 - Math.min(1, Math.max(0, s.transmission)));
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  const fillGrad = ctx.createLinearGradient(padL, padT, padL + pw, padT);
  fillGrad.addColorStop(0, 'rgba(110, 95, 255, 0.22)');
  fillGrad.addColorStop(0.35, 'rgba(65, 235, 195, 0.22)');
  fillGrad.addColorStop(0.65, 'rgba(255, 225, 85, 0.20)');
  fillGrad.addColorStop(1, 'rgba(255, 80, 95, 0.22)');
  ctx.strokeStyle = '#79f2d0';
  ctx.lineWidth = 1.65;
  ctx.stroke();
  ctx.lineTo(padL + pw, padT + ph);
  ctx.lineTo(padL, padT + ph);
  ctx.closePath();
  ctx.fillStyle = fillGrad;
  ctx.fill();
  ctx.restore();

  // Single-surface coating reflectance R(lambda) — auto-scaled (1x for dichroic mirror, 4x for AR coats)
  let maxR = 0;
  for (const s of curve) if (s.surfaceReflectance > maxR) maxR = s.surfaceReflectance;
  const rScale = maxR > 0.22 ? 1.0 : 4.0;

  ctx.save();
  ctx.beginPath();
  curve.forEach((s, i) => {
    const x = padL + ((s.wavelengthNm - 380) / 400) * pw;
    const y = padT + ph * (1 - Math.min(1, s.surfaceReflectance * rScale));
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = 'rgba(255, 130, 195, 0.88)';
  ctx.lineWidth = 1.25;
  ctx.setLineDash([3, 2]);
  ctx.stroke();
  ctx.restore();

  // QA Fix #1: Short non-colliding header (left: T/R(λ), right: 94.2%)
  ctx.textAlign = 'left';
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.fillText(rScale === 1 ? 'T/R(λ)' : 'T(λ)', 7, 11);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#79f2d0';
  ctx.fillText(`${(metrics.avgTransmission * 100).toFixed(1)}%`, w - 7, 11);
}

// ============================================================================
// M13 — Tangential / Sagittal Ray Intercept Fans & Seidel 3rd-Order Breakdown
// ============================================================================

export function renderRayInterceptFan(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  series: RayFanSeries[],
  title: string,
  axisLabel: string
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padL = 10;
  const padR = 10;
  const padT = 18;
  const padB = 16;
  const pw = Math.max(10, w - padL - padR);
  const ph = Math.max(10, h - padT - padB);
  const cx = padL + pw * 0.5;
  const cy = padT + ph * 0.5;

  // Determine symmetric Y error scale
  let maxErr = 0.05;
  for (const s of series) {
    for (const pt of s.samples) {
      const a = Math.abs(pt.errorMm);
      if (a > maxErr) maxErr = a;
    }
  }
  const ySpan = maxErr * 1.18;

  // Crosshair axes (Pupil P in [-1, 1], Error in [-ySpan, +ySpan])
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.2)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, cy);
  ctx.lineTo(padL + pw, cy);
  ctx.moveTo(cx, padT);
  ctx.lineTo(cx, padT + ph);
  ctx.stroke();

  // Faint half-amplitude guides
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.08)';
  ctx.beginPath();
  ctx.moveTo(padL, padT + ph * 0.25);
  ctx.lineTo(padL + pw, padT + ph * 0.25);
  ctx.moveTo(padL, padT + ph * 0.75);
  ctx.lineTo(padL + pw, padT + ph * 0.75);
  ctx.stroke();

  // Plot polychromatic ray fan curves (455 nm blue, 550 nm green, 645 nm red)
  ctx.save();
  for (const s of series) {
    if (s.samples.length < 2) continue;
    const [r, g, b] = s.rgb;
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.92)`;
    ctx.lineWidth = s.wavelengthNm === 550 ? 1.8 : 1.3;
    ctx.beginPath();
    s.samples.forEach((pt, i) => {
      const x = cx + pt.pupil * (pw * 0.48);
      const y = cy - (pt.errorMm / ySpan) * (ph * 0.46);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  ctx.restore();

  // Compact header (left: title, right: +/- scale)
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.textAlign = 'left';
  ctx.fillText(title, 7, 11);

  ctx.fillStyle = '#66ecff';
  ctx.textAlign = 'right';
  const spanStr = ySpan < 1 ? `±${(ySpan * 1000).toFixed(0)}µm` : `±${ySpan.toFixed(1)}mm`;
  ctx.fillText(spanStr, w - 7, 11);

  ctx.fillStyle = 'rgba(140, 170, 202, 0.54)';
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(axisLabel, cx, h - 4);
}

export function renderSeidelChart(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  metrics: OpticalMetrics
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const s = metrics.seidel;
  const items: Array<{ code: string; value: number; color: string }> = [
    { code: 'SPH', value: s.sphericalMm, color: '#4ce4ff' },
    { code: 'COM', value: s.comaMm, color: '#79f2d0' },
    { code: 'AST', value: s.astigmatismMm, color: '#ffd166' },
    { code: 'PTZ', value: s.fieldCurvatureMm, color: '#ff9a5c' },
    { code: 'DST', value: s.distortionMm, color: '#c490ff' },
    { code: 'LCA', value: s.axialColorMm, color: '#ff6b98' },
  ];

  const padL = 28;
  const padR = 8;
  const padT = 18;
  const padB = 10;
  const pw = Math.max(10, w - padL - padR);
  const ph = Math.max(10, h - padT - padB);

  let maxV = 0.25;
  for (const it of items) {
    if (it.value > maxV) maxV = it.value;
  }

  const rowH = ph / items.length;
  const barH = Math.max(5, rowH * 0.56);

  ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';

  items.forEach((it, idx) => {
    const yMid = padT + (idx + 0.5) * rowH;
    const barW = Math.max(2, (Math.min(maxV, it.value) / maxV) * (pw - 28));

    // Code label
    ctx.fillStyle = 'rgba(155, 184, 214, 0.78)';
    ctx.textAlign = 'right';
    ctx.fillText(it.code, padL - 4, yMid + 2.5);

    // Track
    ctx.fillStyle = 'rgba(130, 175, 225, 0.08)';
    ctx.fillRect(padL, yMid - barH * 0.5, pw - 28, barH);

    // Value bar
    ctx.fillStyle = it.color;
    ctx.fillRect(padL, yMid - barH * 0.5, barW, barH);

    // Value readout
    ctx.fillStyle = 'rgba(200, 224, 248, 0.8)';
    ctx.textAlign = 'right';
    const valStr = it.value < 0.1 ? `${(it.value * 1000).toFixed(0)}µ` : `${it.value.toFixed(2)}`;
    ctx.fillText(valStr, w - 5, yMid + 2.5);
  });

  // Compact header
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.textAlign = 'left';
  ctx.fillText('SEIDEL', 7, 11);

  ctx.fillStyle = 'rgba(140, 170, 202, 0.65)';
  ctx.textAlign = 'right';
  ctx.fillText('mm', w - 7, 11);
}

// ============================================================================
// M09 — Wavefront OPD Interferogram, 2D Coherent FFT PSF & Zernike Spectrum
// ============================================================================

let opdOffCanvas: HTMLCanvasElement | null = null;
let psfOffCanvas: HTMLCanvasElement | null = null;

function divergingPhaseColor(norm: number, fringePhase: number): [number, number, number] {
  // Diverging optical phase map: deep indigo (-1) -> cyan (-0.35) -> slate (0) -> amber (+0.35) -> rose (+1)
  const t = Math.max(-1, Math.min(1, norm));
  let r: number;
  let g: number;
  let b: number;
  if (t < 0) {
    const a = -t;
    r = 22 * (1 - a) + 32 * a;
    g = 34 * (1 - a) + 218 * a * (1 - 0.35 * a);
    b = 54 * (1 - a) + 255 * a;
  } else {
    const a = t;
    r = 22 * (1 - a) + 255 * a;
    g = 34 * (1 - a) + 190 * a * (1 - 0.45 * a);
    b = 54 * (1 - a) + 120 * a * (1 - 0.55 * a);
  }
  // Subtle Mach-Zehnder interferogram cosine contour modulation
  const fringe = 0.84 + 0.16 * Math.cos(fringePhase);
  return [
    Math.min(255, Math.round(r * fringe)),
    Math.min(255, Math.round(g * fringe)),
    Math.min(255, Math.round(b * fringe)),
  ];
}

export function renderWavefrontMap(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  wave: WaveOpticsResult
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padTop = 18;
  const padBot = 26;
  const cx = w * 0.5;
  const cy = padTop + (h - padTop - padBot) * 0.5;
  const plotR = Math.max(12, Math.min(w * 0.5 - 10, (h - padTop - padBot) * 0.5 - 3));

  const sz = wave.opdMapSize;
  if (!opdOffCanvas || opdOffCanvas.width !== sz) {
    opdOffCanvas = document.createElement('canvas');
    opdOffCanvas.width = sz;
    opdOffCanvas.height = sz;
  }
  const octx = opdOffCanvas.getContext('2d')!;
  const img = octx.createImageData(sz, sz);
  const d = img.data;

  const scaleSpan = Math.max(0.25, wave.pvWaves * 0.55);
  for (let i = 0; i < sz * sz; i++) {
    const val = wave.opdMap[i];
    const o = i * 4;
    if (!Number.isFinite(val)) {
      d[o] = 0;
      d[o + 1] = 0;
      d[o + 2] = 0;
      d[o + 3] = 0;
      continue;
    }
    const [r, g, b] = divergingPhaseColor(val / scaleSpan, 2 * Math.PI * val);
    d[o] = r;
    d[o + 1] = g;
    d[o + 2] = b;
    d[o + 3] = 255;
  }
  octx.putImageData(img, 0, 0);

  // Draw subtle reference ring
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, plotR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(opdOffCanvas, cx - plotR, cy - plotR, plotR * 2, plotR * 2);
  ctx.restore();

  // Compact non-colliding header
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.textAlign = 'left';
  ctx.fillText('OPD', 7, 11);

  ctx.fillStyle = '#66ecff';
  ctx.textAlign = 'right';
  const rmsStr =
    wave.rmsWaves < 10 ? `${wave.rmsWaves.toFixed(2)}λ` : `${wave.rmsWaves.toFixed(1)}λ`;
  ctx.fillText(rmsStr, w - 7, 11);

  ctx.fillStyle = 'rgba(140, 170, 202, 0.58)';
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  const pvStr = wave.pvWaves < 10 ? `${wave.pvWaves.toFixed(2)}λ` : `${wave.pvWaves.toFixed(1)}λ`;
  ctx.fillText(`PV ${pvStr}`, cx, h - 11);
}

export function renderCoherentPsf(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  wave: WaveOpticsResult
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padTop = 18;
  const padBot = 26;
  const cx = w * 0.5;
  const cy = padTop + (h - padTop - padBot) * 0.5;
  const boxSide = Math.max(24, Math.min(w - 16, h - padTop - padBot - 4));

  // Crop central 64x64 around DC peak from the 128x128 FFT PSF to highlight Airy rings & blade spikes
  const N = wave.fftSize;
  const crop = Math.min(N, 64);
  const start = (N - crop) >> 1;

  if (!psfOffCanvas || psfOffCanvas.width !== crop) {
    psfOffCanvas = document.createElement('canvas');
    psfOffCanvas.width = crop;
    psfOffCanvas.height = crop;
  }
  const octx = psfOffCanvas.getContext('2d')!;
  const img = octx.createImageData(crop, crop);
  const d = img.data;

  const peak = Math.max(1e-12, wave.psfPeak);
  const logGain = 900;
  const invLogDen = 1 / Math.log(1 + logGain);

  for (let iy = 0; iy < crop; iy++) {
    const sy = start + iy;
    for (let ix = 0; ix < crop; ix++) {
      const sx = start + ix;
      const val = wave.psfData[sy * N + sx] / peak;
      // Logarithmic contrast stretch reveals faint 2nd/3rd Airy rings & N-blade diffraction spikes
      const t = Math.log(1 + logGain * Math.max(0, val)) * invLogDen;

      // Optical plasma colormap: obsidian -> deep blue -> electric cyan -> incandescent white
      let r: number;
      let g: number;
      let b: number;
      if (t < 0.35) {
        const u = t / 0.35;
        r = 6 + u * 20;
        g = 10 + u * 64;
        b = 20 + u * 168;
      } else if (t < 0.72) {
        const u = (t - 0.35) / 0.37;
        r = 26 + u * 98;
        g = 74 + u * 160;
        b = 188 + u * 67;
      } else {
        const u = (t - 0.72) / 0.28;
        r = 124 + u * 131;
        g = 234 + u * 21;
        b = 255;
      }

      const o = (iy * crop + ix) * 4;
      d[o] = Math.min(255, Math.round(r));
      d[o + 1] = Math.min(255, Math.round(g));
      d[o + 2] = Math.min(255, Math.round(b));
      d[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);

  const bx = cx - boxSide * 0.5;
  const by = cy - boxSide * 0.5;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(psfOffCanvas, bx, by, boxSide, boxSide);
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.2)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx, by, boxSide, boxSide);
  ctx.restore();

  // Compact non-colliding header
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.textAlign = 'left';
  ctx.fillText('FFT PSF', 7, 11);

  ctx.fillStyle = wave.strehlRatio >= 0.8 ? '#73f0cb' : '#ffbe5c';
  ctx.textAlign = 'right';
  ctx.fillText(`S=${wave.strehlRatio.toFixed(2)}`, w - 7, 11);

  ctx.fillStyle = 'rgba(140, 170, 202, 0.58)';
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  const airyUm = (wave.airyRadiusMm * 1000).toFixed(1);
  const bladeTag = wave.irisBlades >= 12 ? '○' : `${wave.irisBlades}b`;
  ctx.fillText(`Airy ${airyUm}µm · ${bladeTag}`, cx, h - 11);
}

export function renderZernikeChart(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  wave: WaveOpticsResult
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const z = wave.zernike;
  const items: Array<{ code: string; value: number; color: string }> = [
    { code: 'DEF', value: Math.abs(z.defocus), color: '#4ce4ff' },
    { code: 'AST', value: z.astigmatismMag, color: '#ffd166' },
    { code: 'COM', value: z.comaMag, color: '#79f2d0' },
    { code: 'TRF', value: z.trefoilMag, color: '#c490ff' },
    { code: 'SPH', value: Math.abs(z.spherical), color: '#ff9a5c' },
    { code: 'RMS', value: wave.rmsWaves, color: '#ff6b98' },
  ];

  const padL = 28;
  const padR = 8;
  const padT = 18;
  const padB = 10;
  const pw = Math.max(10, w - padL - padR);
  const ph = Math.max(10, h - padT - padB);

  let maxV = 0.25;
  for (const it of items) {
    if (it.value > maxV) maxV = it.value;
  }

  const rowH = ph / items.length;
  const barH = Math.max(5, rowH * 0.56);

  ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';

  items.forEach((it, idx) => {
    const yMid = padT + (idx + 0.5) * rowH;
    const barW = Math.max(2, (Math.min(maxV, it.value) / maxV) * (pw - 28));

    ctx.fillStyle = 'rgba(155, 184, 214, 0.78)';
    ctx.textAlign = 'right';
    ctx.fillText(it.code, padL - 4, yMid + 2.5);

    ctx.fillStyle = 'rgba(130, 175, 225, 0.08)';
    ctx.fillRect(padL, yMid - barH * 0.5, pw - 28, barH);

    ctx.fillStyle = it.color;
    ctx.fillRect(padL, yMid - barH * 0.5, barW, barH);

    ctx.fillStyle = 'rgba(200, 224, 248, 0.8)';
    ctx.textAlign = 'right';
    const valStr = it.value < 10 ? it.value.toFixed(2) : it.value.toFixed(1);
    ctx.fillText(valStr, w - 5, yMid + 2.5);
  });

  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.86)';
  ctx.textAlign = 'left';
  ctx.fillText('ZERNIKE', 7, 11);

  ctx.fillStyle = 'rgba(140, 170, 202, 0.65)';
  ctx.textAlign = 'right';
  ctx.fillText('λ', w - 7, 11);
}

// ============================================================================
// M24 — Through-Focus MTF (30 lp/mm) & Depth-of-Field (DoF) Profiler Chart
// ============================================================================

export function renderThroughFocusChart(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  tf: ThroughFocusResult
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padL = 22;
  const padR = 7;
  const padT = 18;
  const padB = 26;
  const pw = Math.max(10, w - padL - padR);
  const ph = Math.max(10, h - padT - padB);

  // Header
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.88)';
  ctx.textAlign = 'left';
  ctx.fillText(`TF ${tf.freqLpMm}`, 7, 11);

  if (!tf.valid || tf.samples.length < 2) {
    ctx.fillStyle = 'rgba(140, 170, 202, 0.56)';
    ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Focusing lens required', w * 0.5, h * 0.52);
    return;
  }

  const span = Math.max(0.1, tf.spanMm);
  const xForOffset = (off: number) => padL + ((off + span) / (2 * span)) * pw;
  const yForMtf = (m: number) => padT + ph * (1 - Math.min(1, Math.max(0, m)));

  // Horizontal MTF grid (0.0, 0.5, 1.0)
  ctx.strokeStyle = 'rgba(130, 175, 225, 0.12)';
  ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(140, 170, 202, 0.52)';
  ctx.font = '7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  for (const v of [0, 0.5, 1.0]) {
    const y = yForMtf(v);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + pw, y);
    ctx.stroke();
    ctx.fillText(v.toFixed(1), padL - 2.5, y + 2.5);
  }

  // Vertical focus offset ticks (-1.5, 0, +1.5 mm)
  ctx.textAlign = 'center';
  for (const off of [-span, 0, span]) {
    const x = xForOffset(off);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + ph);
    ctx.stroke();
  }

  // Image-space CoC Depth-of-Focus envelope (± N * c) shaded around peak focus
  const dofHalf = tf.dof.depthOfFocusHalfMm;
  if (dofHalf > 0) {
    const x0 = Math.max(padL, xForOffset(tf.peakFocusOffsetMm - dofHalf));
    const x1 = Math.min(padL + pw, xForOffset(tf.peakFocusOffsetMm + dofHalf));
    if (x1 > x0) {
      ctx.fillStyle = 'rgba(115, 240, 203, 0.11)';
      ctx.fillRect(x0, padT, Math.max(2, x1 - x0), ph);
      ctx.strokeStyle = 'rgba(115, 240, 203, 0.32)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(x0, padT);
      ctx.lineTo(x0, padT + ph);
      ctx.moveTo(x1, padT);
      ctx.lineTo(x1, padT + ph);
      ctx.stroke();
    }
  }

  // Current sensor position tick if inside sweep range
  if (Math.abs(tf.currentSensorOffsetMm) <= span) {
    const sx = xForOffset(tf.currentSensorOffsetMm);
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 190, 92, 0.45)';
    ctx.setLineDash([2, 2]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sx, padT);
    ctx.lineTo(sx, padT + ph);
    ctx.stroke();
    ctx.restore();
  }

  // Plot Sagittal (amber) and Tangential (cyan) Through-Focus MTF curves
  const plotSeries = (
    getter: (s: ThroughFocusResult['samples'][number]) => number,
    stroke: string,
    fill?: string
  ) => {
    ctx.save();
    ctx.beginPath();
    tf.samples.forEach((s, i) => {
      const x = xForOffset(s.offsetMm);
      const y = yForMtf(getter(s));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.65;
    ctx.stroke();
    if (fill) {
      ctx.lineTo(xForOffset(tf.samples[tf.samples.length - 1].offsetMm), padT + ph);
      ctx.lineTo(xForOffset(tf.samples[0].offsetMm), padT + ph);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.restore();
  };

  plotSeries((s) => s.mtfSagittal, '#ffb95c');
  plotSeries((s) => s.mtfTangential, '#4ce4ff', 'rgba(76, 228, 255, 0.1)');

  // Peak focus highlight dot & subtle dashed guide
  const pkX = xForOffset(tf.peakFocusOffsetMm);
  const pkY = yForMtf(Math.max(tf.peakMtfTangential, tf.peakMtfSagittal));
  ctx.save();
  ctx.strokeStyle = 'rgba(115, 240, 203, 0.55)';
  ctx.setLineDash([2, 2]);
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(pkX, pkY);
  ctx.lineTo(pkX, padT + ph);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#73f0cb';
  ctx.beginPath();
  ctx.arc(pkX, pkY, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Header right: peak offset readout + T/S indicator
  const pkSign = tf.peakFocusOffsetMm >= 0 ? '+' : '';
  ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#73f0cb';
  ctx.fillText(`pk ${pkSign}${tf.peakFocusOffsetMm.toFixed(1)}mm`, w - 6, 11);

  // Bottom DoF telemetry line (Hyperfocal H & Near–Far DoF @ 3m or active focus distance)
  const d = tf.dof;
  const hStr = d.hyperfocalM >= 10 ? `${Math.round(d.hyperfocalM)}m` : `${d.hyperfocalM.toFixed(1)}m`;
  const nearM = (d.nearDofMm / 1000).toFixed(1);
  const farStr = Number.isFinite(d.farDofMm) ? `${(d.farDofMm / 1000).toFixed(1)}m` : '∞';
  ctx.fillStyle = 'rgba(148, 184, 218, 0.68)';
  ctx.font = '7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`H ${hStr} · ${nearM}–${farStr}`, padL + pw * 0.5, h - 10);
}

// ============================================================================
// M25 — Live Twyman-Green / Fizeau Double-Pass Optical Interferogram Visualizer
// ============================================================================

let ifgOffCanvas: HTMLCanvasElement | null = null;

export function renderInterferogram(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  ifg: InterferogramResult
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  const padTop = 18;
  const padBot = 26;
  const cx = w * 0.5;
  const cy = padTop + (h - padTop - padBot) * 0.5;
  const plotR = Math.max(12, Math.min(w * 0.5 - 10, (h - padTop - padBot) * 0.5 - 2));

  const sz = ifg.size;
  if (!ifgOffCanvas || ifgOffCanvas.width !== sz) {
    ifgOffCanvas = document.createElement('canvas');
    ifgOffCanvas.width = sz;
    ifgOffCanvas.height = sz;
  }
  const octx = ifgOffCanvas.getContext('2d')!;
  const img = octx.createImageData(sz, sz);
  const d = img.data;

  // Authentic He-Ne 632.8 nm optical testing laser fringe colormap:
  // dark destructive null -> deep ruby -> incandescent laser crimson-peach bright peak
  for (let i = 0; i < sz * sz; i++) {
    const val = ifg.intensity[i];
    const o = i * 4;
    if (!Number.isFinite(val)) {
      d[o] = 0;
      d[o + 1] = 0;
      d[o + 2] = 0;
      d[o + 3] = 0;
      continue;
    }
    const v = Math.pow(Math.min(1, Math.max(0, val)), 0.86);
    let r: number;
    let g: number;
    let b: number;
    if (v < 0.55) {
      const u = v / 0.55;
      r = 9 + u * 212;
      g = 5 + u * 22;
      b = 14 + u * 34;
    } else {
      const u = (v - 0.55) / 0.45;
      r = 221 + u * 34;
      g = 27 + u * 188;
      b = 48 + u * 158;
    }
    d[o] = Math.min(255, Math.round(r));
    d[o + 1] = Math.min(255, Math.round(g));
    d[o + 2] = Math.min(255, Math.round(b));
    d[o + 3] = 255;
  }
  octx.putImageData(img, 0, 0);

  // Subtle Fizeau optical flat bezel + quadrant alignment ticks
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 118, 146, 0.28)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, plotR + 1, 0, Math.PI * 2);
  ctx.stroke();

  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(ifgOffCanvas, cx - plotR, cy - plotR, plotR * 2, plotR * 2);

  // Precision quadrant crosshair ticks outside bezel
  ctx.strokeStyle = 'rgba(255, 164, 180, 0.36)';
  ctx.lineWidth = 0.9;
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * (plotR - 1), cy + dy * (plotR - 1));
    ctx.lineTo(cx + dx * (plotR + 4), cy + dy * (plotR + 4));
    ctx.stroke();
  }
  ctx.restore();

  // Compact header
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(255, 178, 192, 0.92)';
  ctx.textAlign = 'left';
  ctx.fillText('IFG 2×', 7, 11);

  ctx.fillStyle = '#ff92a8';
  ctx.textAlign = 'right';
  const tiltTag = Math.abs(ifg.tiltFringesX) < 0.05 ? 'Null' : `T=${ifg.tiltFringesX.toFixed(0)}λ`;
  ctx.fillText(tiltTag, w - 7, 11);

  // Live phase-stepped laser readout along bottom (lifted cleanly above card border)
  const phiPi = (((ifg.phaseRad / Math.PI) % 2) + 2) % 2;
  ctx.fillStyle = 'rgba(190, 165, 182, 0.68)';
  ctx.font = '7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`HeNe · φ=${phiPi.toFixed(1)}π`, cx, h - 10);
}

// ============================================================================
// M26 — Multi-Field Off-Axis Matrix (0°, 7°, 14° RMS Spot & T/S MTF50 Bars)
// ============================================================================

export function renderMultiFieldMatrix(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  matrix: MultiFieldMatrixResult
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);

  // Header
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(175, 206, 238, 0.88)';
  ctx.textAlign = 'left';
  ctx.fillText('FIELD', 7, 11);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#4ce4ff';
  ctx.fillText('T', w - 18, 11);
  ctx.fillStyle = '#ffb95c';
  ctx.fillText('S', w - 7, 11);

  if (!matrix.valid || matrix.fields.length === 0) {
    ctx.fillStyle = 'rgba(140, 170, 202, 0.56)';
    ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Focusing lens required', w * 0.5, h * 0.52);
    return;
  }

  const padL = 7;
  const padR = 6;
  const padT = 18;
  const padB = 20;
  const ph = Math.max(24, h - padT - padB);
  const rowCount = matrix.fields.length;
  const rowH = ph / rowCount;

  const labelColW = 36;
  const pctColW = 24;
  const barX = padL + labelColW;
  const barMaxW = Math.max(16, w - barX - pctColW - padR);
  const barH = Math.max(4, Math.min(6.5, rowH * 0.24));

  matrix.fields.forEach((f, idx) => {
    const y0 = padT + idx * rowH;
    const yMid = y0 + rowH * 0.5;

    // Subtle row separator
    if (idx > 0) {
      ctx.strokeStyle = 'rgba(130, 175, 225, 0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y0);
      ctx.lineTo(w - padR, y0);
      ctx.stroke();
    }

    // Left column: Field angle (0° / 7° / 14°) + RMS spot radius
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#dcebfb';
    ctx.textAlign = 'left';
    ctx.fillText(f.label, padL, yMid - 1.5);

    const rmsUm = f.rmsSpotRadiusMm * 1000;
    const rmsStr = !f.valid
      ? 'clip'
      : rmsUm < 995
        ? `${Math.round(rmsUm)}µ`
        : `${f.rmsSpotRadiusMm.toFixed(1)}m`;
    ctx.font = '600 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = !f.valid
      ? 'rgba(140, 160, 185, 0.45)'
      : rmsUm < 90
        ? '#73f0cb'
        : rmsUm < 260
          ? '#ffd166'
          : '#ff859d';
    ctx.fillText(rmsStr, padL, yMid + 8.5);

    // Paired Tangential (top, cyan) & Sagittal (bottom, amber) MTF50 bars
    const yBarT = yMid - barH - 1.2;
    const yBarS = yMid + 1.2;

    // Bar tracks
    ctx.fillStyle = 'rgba(130, 175, 225, 0.09)';
    ctx.fillRect(barX, yBarT, barMaxW, barH);
    ctx.fillRect(barX, yBarS, barMaxW, barH);

    // Filled MTF50 bars
    const tW = Math.max(f.valid ? 1.5 : 0, Math.min(1, f.mtf50Tangential) * barMaxW);
    const sW = Math.max(f.valid ? 1.5 : 0, Math.min(1, f.mtf50Sagittal) * barMaxW);

    ctx.fillStyle = '#4ce4ff';
    ctx.fillRect(barX, yBarT, tW, barH);
    ctx.fillStyle = '#ffb95c';
    ctx.fillRect(barX, yBarS, sW, barH);

    // Right percentage readouts
    ctx.font = '600 7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(130, 232, 255, 0.9)';
    ctx.fillText(`${Math.round(f.mtf50Tangential * 100)}%`, w - padR, yBarT + barH - 0.3);
    ctx.fillStyle = 'rgba(255, 200, 118, 0.9)';
    ctx.fillText(`${Math.round(f.mtf50Sagittal * 100)}%`, w - padR, yBarS + barH - 0.3);
  });

  // Footer
  ctx.fillStyle = 'rgba(140, 170, 202, 0.58)';
  ctx.font = '7.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`MTF@${matrix.freqLpMm}lp · RMS`, w * 0.5, h - 9);
}


