import {
  AcousticSimulationResult,
  StereoCorrelationMetrics,
  SyntheticRIR,
  computeStereoCorrelation,
} from '../sim/acoustics';
import { FdtdProbeSnapshot } from '../sim/fdtd';
import { OCTAVE_BANDS } from '../sim/materials';
import { SnapshotOverlayPair } from '../sim/snapshots';

function setupCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
} {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(120, canvas.clientWidth || 300);
  const h = Math.max(60, canvas.clientHeight || 120);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

/**
 * Draw the Schroeder Energy Decay Curve (EDC) across Low, Mid, High, and Broadband curves,
 * or overlay Snapshot A (dashed cyan) vs Snapshot B (solid amber) when M17 A/B Compare is active.
 */
export function drawEdcChart(
  canvas: HTMLCanvasElement,
  sim: AcousticSimulationResult,
  overlay: SnapshotOverlayPair | null = null
): void {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const padL = 34;
  const padR = 10;
  const padT = 10;
  const padB = 20;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const edc = sim.edc;
  if (edc.length < 2) return;

  const edcA = overlay?.snapA.sim.edc ?? null;
  const edcB = overlay?.snapB.sim.edc ?? null;
  const maxTimeMs =
    edcA && edcB && edcA.length > 1 && edcB.length > 1
      ? Math.max(edcA[edcA.length - 1].timeMs, edcB[edcB.length - 1].timeMs)
      : edc[edc.length - 1].timeMs;

  const xOf = (tMs: number) => padL + (tMs / Math.max(1, maxTimeMs)) * plotW;
  const yOf = (db: number) => padT + (Math.max(0, Math.min(60, -db)) / 60) * plotH;

  // Grid lines (0, -15, -30, -45, -60 dB)
  ctx.font = '9.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (let db = 0; db >= -60; db -= 15) {
    const y = yOf(db);
    ctx.strokeStyle =
      db === -60 || db === 0 ? 'rgba(148, 163, 184, 0.22)' : 'rgba(148, 163, 184, 0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();

    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.fillText(`${db}`, padL - 5, y);
  }

  if (edcA && edcB && edcA.length > 1 && edcB.length > 1) {
    // M17 Overlay Mode: Snapshot B (solid amber) + Snapshot A (dashed cyan)
    // Draw Snapshot B fill + solid amber stroke
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < edcB.length; i++) {
      const x = xOf(edcB[i].timeMs);
      const y = yOf(edcB[i].midDb);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#ffb84d';
    ctx.lineWidth = 2.0;
    ctx.stroke();

    ctx.lineTo(xOf(edcB[edcB.length - 1].timeMs), padT + plotH);
    ctx.lineTo(padL, padT + plotH);
    ctx.closePath();
    const gradB = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    gradB.addColorStop(0, 'rgba(255, 184, 77, 0.20)');
    gradB.addColorStop(1, 'rgba(255, 184, 77, 0.0)');
    ctx.fillStyle = gradB;
    ctx.fill();

    // Draw Snapshot A dashed cyan stroke
    ctx.beginPath();
    for (let i = 0; i < edcA.length; i++) {
      const x = xOf(edcA[i].timeMs);
      const y = yOf(edcA[i].midDb);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = '#38e8ff';
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  } else {
    // Standard multi-band view: Low (coral), High (violet), Mid (cyan), Broadband (warm ivory)
    const drawCurve = (
      accessor: (p: (typeof edc)[number]) => number,
      color: string,
      lineWidth: number,
      fillGrad = false
    ) => {
      ctx.beginPath();
      for (let i = 0; i < edc.length; i++) {
        const x = xOf(edc[i].timeMs);
        const y = yOf(accessor(edc[i]));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.stroke();

      if (fillGrad) {
        ctx.lineTo(xOf(edc[edc.length - 1].timeMs), padT + plotH);
        ctx.lineTo(padL, padT + plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, 'rgba(56, 232, 255, 0.16)');
        grad.addColorStop(1, 'rgba(56, 232, 255, 0.0)');
        ctx.fillStyle = grad;
        ctx.fill();
      }
    };

    // M24: When Coupled Reverberation Chamber is enabled, draw subtle dashed early-slope EDT guide so double-slope knee pops visually
    if (sim.metrics.coupledChamber && sim.metrics.edt > 0.05) {
      const edtEndMs = Math.min(maxTimeMs, sim.metrics.edt * 1000);
      const edtEndDb = Math.max(-60, (-60 * edtEndMs) / (sim.metrics.edt * 1000));
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255, 184, 77, 0.45)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(0));
      ctx.lineTo(xOf(edtEndMs), yOf(edtEndDb));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    drawCurve((p) => p.lowDb, 'rgba(248, 113, 113, 0.72)', 1.2);
    drawCurve((p) => p.highDb, 'rgba(192, 132, 252, 0.72)', 1.2);
    drawCurve((p) => p.midDb, '#38e8ff', 1.8, true);
    drawCurve((p) => p.broadbandDb, 'rgba(253, 243, 208, 0.92)', 1.3);

    // M24: Crisp top-right badge showing non-exponential double-slope T30/EDT ratio
    if (sim.metrics.coupledChamber) {
      ctx.save();
      const tag = `2-Slope · T30/EDT ${sim.metrics.t30ToEdtRatio.toFixed(1)}×`;
      ctx.font = '8.5px "JetBrains Mono", ui-monospace, monospace';
      const tw = ctx.measureText(tag).width;
      const pillW = tw + 8;
      const pillH = 12;
      const pillX = w - padR - pillW - 1;
      const pillY = padT + 1;

      ctx.fillStyle = 'rgba(9, 14, 24, 0.88)';
      ctx.strokeStyle = 'rgba(255, 184, 77, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 3);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffd584';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, pillX + 4, pillY + pillH * 0.5 + 0.5);
      ctx.restore();
    }
  }

  // 80ms Clarity (C80) vertical demarcation line — label placed cleanly at bottom away from decay curves
  const c80Time = sim.metrics.directArrivalMs + 80;
  if (c80Time < maxTimeMs * 0.92) {
    const x80 = xOf(c80Time);
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 190, 85, 0.48)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x80, padT);
    ctx.lineTo(x80, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    // Pill tag anchored cleanly near the bottom-left below the curve so it never collides with t=0 decay
    const labelText = 'C80 · 80ms';
    const textW = ctx.measureText(labelText).width;
    const pillW = textW + 8;
    const pillH = 13;
    const pillX = Math.min(w - padR - pillW - 2, x80 + 4);
    const pillY = padT + plotH - pillH - 3;

    ctx.fillStyle = 'rgba(9, 14, 24, 0.86)';
    ctx.strokeStyle = 'rgba(255, 190, 85, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffd584';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, pillX + 4, pillY + pillH * 0.5 + 0.5);
    ctx.restore();
  }

  // X-axis time ticks
  ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const tickCount = 4;
  for (let i = 0; i <= tickCount; i++) {
    const t = (maxTimeMs * i) / tickCount;
    const label = t >= 1000 ? `${(t / 1000).toFixed(1)}s` : `${Math.round(t)}ms`;
    ctx.fillText(label, xOf(t), padT + plotH + 4);
  }
}

/**
 * Draw Phase-Coherent Comb-Filter Frequency Response H(f) (20 Hz – 2 kHz) (M11).
 */
export function drawTransferFunctionChart(
  canvas: HTMLCanvasElement,
  sim: AcousticSimulationResult
): void {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const tf = sim.transferFunction;
  if (!tf || tf.points.length < 2) return;

  const padL = 34;
  const padR = 10;
  const padT = 12;
  const padB = 20;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const minF = 20;
  const maxF = 2000;
  const logMin = Math.log10(minF);
  const logMax = Math.log10(maxF);
  const minDb = -24;
  const maxDb = 16;

  const xOf = (f: number) =>
    padL + ((Math.log10(Math.max(minF, Math.min(maxF, f))) - logMin) / (logMax - logMin)) * plotW;
  const yOf = (db: number) =>
    padT + ((maxDb - Math.max(minDb, Math.min(maxDb, db))) / (maxDb - minDb)) * plotH;

  ctx.font = '9.5px "JetBrains Mono", ui-monospace, monospace';

  // Horizontal dB grid (+12, 0, -12, -24 dB)
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const db of [12, 0, -12, -24]) {
    const y = yOf(db);
    ctx.strokeStyle = db === 0 ? 'rgba(255, 198, 105, 0.36)' : 'rgba(148, 163, 184, 0.10)';
    ctx.lineWidth = db === 0 ? 1.1 : 1;
    ctx.save();
    if (db === 0) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = db === 0 ? 'rgba(255, 212, 130, 0.85)' : 'rgba(148, 163, 184, 0.68)';
    ctx.fillText(`${db > 0 ? '+' : ''}${db}`, padL - 5, y);
  }

  // Vertical log-frequency ticks
  const freqTicks = [20, 50, 100, 250, 500, 1000, 2000];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const f of freqTicks) {
    const x = xOf(f);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();

    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x, padT + plotH + 4);
  }

  const zeroY = yOf(0);

  // Subtle fill relative to 0 dB direct reference
  ctx.beginPath();
  ctx.moveTo(xOf(tf.points[0].freqHz), zeroY);
  for (const pt of tf.points) {
    ctx.lineTo(xOf(pt.freqHz), yOf(pt.magnitudeDb));
  }
  ctx.lineTo(xOf(tf.points[tf.points.length - 1].freqHz), zeroY);
  ctx.closePath();

  const fillGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  fillGrad.addColorStop(0, 'rgba(255, 184, 77, 0.28)');
  fillGrad.addColorStop(0.4, 'rgba(56, 232, 255, 0.14)');
  fillGrad.addColorStop(1, 'rgba(248, 113, 113, 0.24)');
  ctx.fillStyle = fillGrad;
  ctx.fill();

  // Main phase-coherent H(f) trace
  const strokeGrad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  strokeGrad.addColorStop(0, '#ffd075');
  strokeGrad.addColorStop(0.42, '#38e8ff');
  strokeGrad.addColorStop(1, '#fb7185');

  ctx.beginPath();
  for (let i = 0; i < tf.points.length; i++) {
    const pt = tf.points[i];
    const x = xOf(pt.freqHz);
    const y = yOf(pt.magnitudeDb);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = strokeGrad;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Highlight deepest comb-filter cancellation notch with clean non-overlapping bottom pill
  if (tf.deepestNotchDb < -2.5) {
    const nx = xOf(tf.deepestNotchHz);
    const ny = yOf(tf.deepestNotchDb);
    ctx.fillStyle = '#fb7185';
    ctx.beginPath();
    ctx.arc(nx, ny, 3.0, 0, Math.PI * 2);
    ctx.fill();

    const notchLabel = `▼ ${Math.round(tf.deepestNotchHz)}Hz ${tf.deepestNotchDb.toFixed(1)}dB`;
    const tw = ctx.measureText(notchLabel).width;
    const pillW = tw + 8;
    const pillH = 13;
    const pillX = Math.max(padL + 3, Math.min(w - padR - pillW - 2, nx - pillW * 0.5));
    const pillY = padT + plotH - pillH - 2;

    ctx.fillStyle = 'rgba(9, 14, 24, 0.88)';
    ctx.strokeStyle = 'rgba(251, 113, 133, 0.48)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fda4af';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(notchLabel, pillX + 4, pillY + pillH * 0.5 + 0.5);
  }
}

/**
 * Draw M22 3D Perspective Waterfall Cumulative Spectral Decay (CSD) Plot (30 Hz – 4 kHz over 0 – 600 ms).
 * Drawn back-to-front (t = 0 ms rear -> t = 600 ms foreground) so lingering low-frequency modal ridges
 * cascade forward in unmistakable 3D relief and visibly flatten when 4x Corner Bass Traps are enabled.
 */
export function drawCsdWaterfallChart(
  canvas: HTMLCanvasElement,
  sim: AcousticSimulationResult
): void {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const csd = sim.csd;
  if (!csd || csd.slicesDb.length < 2 || csd.freqsHz.length < 2) return;

  const numSlices = csd.slicesDb.length;
  const numFreqs = csd.freqsHz.length;
  const minF = csd.freqsHz[0];
  const maxF = csd.freqsHz[numFreqs - 1];
  const logMin = Math.log10(minF);
  const logMax = Math.log10(maxF);

  // 3D isometric-perspective projection parameters tuned for crisp readability at 104px height
  const padL = 12;
  const padR = 30;
  const padT = 14;
  const padB = 16;

  const shiftX = Math.min(26, w * 0.105);
  const shiftY = Math.max(26, (h - padT - padB) * 0.54);
  const backW = Math.max(80, w - padL - padR - shiftX);
  const peakAmpH = Math.max(22, (h - padT - padB) * 0.50);
  const backBaseY = padT + peakAmpH + 2;

  const project = (freqHz: number, depth01: number, db: number): { x: number; y: number } => {
    const uF = (Math.log10(Math.max(minF, Math.min(maxF, freqHz))) - logMin) / (logMax - logMin);
    const perspW = backW * (0.94 + 0.06 * depth01);
    const x0 = padL + depth01 * shiftX;
    const baseY = backBaseY + depth01 * shiftY;
    const normAmp = Math.max(0, Math.min(1, (db + 60) / 60));
    const ampScale = 0.88 + 0.12 * depth01;
    return {
      x: x0 + uF * perspW,
      y: baseY - normAmp * peakAmpH * ampScale,
    };
  };

  // Subtle 3D perspective floor plane & frequency/time guide grid
  const f0Back = project(minF, 0, -60);
  const f1Back = project(maxF, 0, -60);
  const f0Front = project(minF, 1, -60);
  const f1Front = project(maxF, 1, -60);

  ctx.fillStyle = 'rgba(10, 17, 30, 0.55)';
  ctx.beginPath();
  ctx.moveTo(f0Back.x, f0Back.y);
  ctx.lineTo(f1Back.x, f1Back.y);
  ctx.lineTo(f1Front.x, f1Front.y);
  ctx.lineTo(f0Front.x, f0Front.y);
  ctx.closePath();
  ctx.fill();

  const freqTicks = [30, 63, 125, 250, 500, 1000, 2000, 4000];
  ctx.font = '8.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  for (const f of freqTicks) {
    const pBack = project(f, 0, -60);
    const pFront = project(f, 1, -60);
    ctx.beginPath();
    ctx.moveTo(pBack.x, pBack.y);
    ctx.lineTo(pFront.x, pFront.y);
    ctx.stroke();
  }

  // Subtle back wall dB reference lines (0 dB, -30 dB, -60 dB)
  for (const db of [0, -30, -60]) {
    const pL = project(minF, 0, db);
    const pR = project(maxF, 0, db);
    ctx.strokeStyle = db === -60 ? 'rgba(148, 163, 184, 0.22)' : 'rgba(148, 163, 184, 0.09)';
    ctx.beginPath();
    ctx.moveTo(pL.x, pL.y);
    ctx.lineTo(pR.x, pR.y);
    ctx.stroke();
  }

  // Painter's algorithm: draw slices back (t=0 ms) to front (t=600 ms)
  for (let ti = 0; ti < numSlices; ti++) {
    const depth = ti / Math.max(1, numSlices - 1);
    const row = csd.slicesDb[ti];
    const baseLeft = project(minF, depth, -60);
    const baseRight = project(maxF, depth, -60);

    // 1. Opaque dark curtain fill beneath the spectral ridge for crisp 3D hidden-line occlusion
    ctx.beginPath();
    ctx.moveTo(baseLeft.x, baseLeft.y);
    for (let fi = 0; fi < numFreqs; fi++) {
      const pt = project(csd.freqsHz[fi], depth, row[fi]);
      ctx.lineTo(pt.x, pt.y);
    }
    ctx.lineTo(baseRight.x, baseRight.y);
    ctx.closePath();

    const curtainGrad = ctx.createLinearGradient(0, baseLeft.y - peakAmpH, 0, baseLeft.y);
    if (csd.bassTrapsActive) {
      curtainGrad.addColorStop(0, `rgba(16, 185, 129, ${(0.22 - depth * 0.08).toFixed(3)})`);
      curtainGrad.addColorStop(0.55, 'rgba(10, 17, 30, 0.88)');
      curtainGrad.addColorStop(1, 'rgba(7, 11, 20, 0.94)');
    } else {
      curtainGrad.addColorStop(0, `rgba(255, 138, 66, ${(0.26 - depth * 0.07).toFixed(3)})`);
      curtainGrad.addColorStop(0.55, 'rgba(11, 17, 30, 0.88)');
      curtainGrad.addColorStop(1, 'rgba(7, 11, 20, 0.94)');
    }
    ctx.fillStyle = curtainGrad;
    ctx.fill();

    // 2. Luminous frequency-colored ridge stroke (coral/amber bass -> cyan mid -> violet treble)
    const strokeGrad = ctx.createLinearGradient(baseLeft.x, 0, baseRight.x, 0);
    const alpha = 0.52 + 0.48 * Math.pow(1 - depth * 0.35, 1.1);
    strokeGrad.addColorStop(0.0, `rgba(251, 113, 133, ${alpha.toFixed(2)})`);
    strokeGrad.addColorStop(0.32, `rgba(255, 184, 77, ${alpha.toFixed(2)})`);
    strokeGrad.addColorStop(0.62, `rgba(56, 232, 255, ${alpha.toFixed(2)})`);
    strokeGrad.addColorStop(1.0, `rgba(192, 132, 252, ${alpha.toFixed(2)})`);

    ctx.beginPath();
    for (let fi = 0; fi < numFreqs; fi++) {
      const pt = project(csd.freqsHz[fi], depth, row[fi]);
      if (fi === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.strokeStyle = strokeGrad;
    ctx.lineWidth = ti === 0 || ti === numSlices - 1 ? 1.55 : 1.15;
    ctx.stroke();
  }

  // Front frequency axis labels (30, 125, 500, 1k, 4k Hz)
  ctx.fillStyle = 'rgba(148, 163, 184, 0.78)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const f of [30, 125, 500, 1000, 4000]) {
    const p = project(f, 1, -60);
    const lbl = f >= 1000 ? `${f / 1000}k` : `${f}`;
    ctx.fillText(lbl, p.x, p.y + 3);
  }

  // Right receding time axis labels (0, 300, 600ms)
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const [depth, label] of [
    [0, '0ms'],
    [0.5, '300'],
    [1, '600'],
  ] as const) {
    const p = project(maxF, depth, -60);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.fillText(label, p.x + 4, p.y);
  }

  // Compact top-right acoustic status pill (immediately confirms Bass Traps damping)
  const tagText = csd.bassTrapsActive ? 'Bass Traps Damped' : 'Modal Bass Ridges';
  ctx.font = '8.5px "JetBrains Mono", ui-monospace, monospace';
  const tw = ctx.measureText(tagText).width;
  const pillW = tw + 8;
  const pillH = 12;
  const pillX = w - pillW - 4;
  const pillY = 2;

  ctx.fillStyle = 'rgba(9, 14, 24, 0.88)';
  ctx.strokeStyle = csd.bassTrapsActive
    ? 'rgba(16, 204, 132, 0.55)'
    : 'rgba(255, 184, 77, 0.48)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 3);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = csd.bassTrapsActive ? '#6ee7b7' : '#ffd584';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, pillX + 4, pillY + pillH * 0.5 + 0.5);
}

/**
 * Draw Octave-Band RT60 Bar Chart (125 Hz – 4 kHz) with Eyring bars and Sabine markers,
 * or overlay Snapshot A (dashed cyan) vs Snapshot B (solid amber) when M17 A/B Compare is active.
 */
export function drawRt60Chart(
  canvas: HTMLCanvasElement,
  sim: AcousticSimulationResult,
  overlay: SnapshotOverlayPair | null = null
): void {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const padL = 32;
  const padR = 8;
  const padT = 16;
  const padB = 20;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const eyring = sim.metrics.eyringRT60;
  const sabine = sim.metrics.sabineRT60;

  const rtA = overlay?.snapA.sim.metrics.eyringRT60 ?? null;
  const rtB = overlay?.snapB.sim.metrics.eyringRT60 ?? null;

  const maxVal =
    rtA && rtB
      ? Math.max(1.2, Math.max(...rtA, ...rtB) * 1.2)
      : Math.max(1.2, Math.max(...eyring, ...sabine) * 1.18);

  const yOf = (val: number) => padT + plotH - (val / maxVal) * plotH;

  // Horizontal reference grid
  ctx.font = '9.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const steps = 3;
  for (let i = 0; i <= steps; i++) {
    const v = (maxVal * i) / steps;
    const y = yOf(v);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
    ctx.fillText(`${v.toFixed(1)}`, padL - 5, y);
  }

  const slotW = plotW / OCTAVE_BANDS.length;

  if (rtA && rtB) {
    // M17 Overlay Mode: side-by-side Snapshot A (dashed cyan) vs Snapshot B (solid amber)
    const subBarW = Math.max(7, slotW * 0.34);
    const gap = 2;

    for (let i = 0; i < OCTAVE_BANDS.length; i++) {
      const cx = padL + slotW * (i + 0.5);
      const valA = rtA[i];
      const valB = rtB[i];
      const hA = Math.max(2, (valA / maxVal) * plotH);
      const hB = Math.max(2, (valB / maxVal) * plotH);
      const yA = padT + plotH - hA;
      const yB = padT + plotH - hB;

      // Snapshot A sub-bar (translucent cyan fill + dashed cyan border)
      const xA = cx - gap * 0.5 - subBarW;
      ctx.save();
      ctx.fillStyle = 'rgba(56, 232, 255, 0.22)';
      ctx.beginPath();
      ctx.roundRect(xA, yA, subBarW, hA, [2, 2, 0, 0]);
      ctx.fill();
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = '#38e8ff';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.restore();

      // Snapshot B sub-bar (solid amber gradient)
      const xB = cx + gap * 0.5;
      const gradB = ctx.createLinearGradient(0, yB, 0, padT + plotH);
      gradB.addColorStop(0, '#ffb84d');
      gradB.addColorStop(1, 'rgba(255, 184, 77, 0.24)');
      ctx.fillStyle = gradB;
      ctx.beginPath();
      ctx.roundRect(xB, yB, subBarW, hB, [2, 2, 0, 0]);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 214, 138, 0.85)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Delta label cleanly above taller bar
      const delta = valB - valA;
      const topY = Math.min(yA, yB) - 3;
      ctx.fillStyle = delta <= 0 ? '#7ef3d1' : '#ffd584';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${delta >= 0 ? '+' : ''}${delta.toFixed(1)}`, cx, Math.max(11, topY));

      // Frequency label
      const freq = OCTAVE_BANDS[i];
      const fLabel = freq >= 1000 ? `${freq / 1000}k` : `${freq}`;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
      ctx.textBaseline = 'top';
      ctx.fillText(fLabel, cx, padT + plotH + 4);
    }

    // Crisp trend envelopes: dashed cyan (A) & solid amber (B)
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < OCTAVE_BANDS.length; i++) {
      const cx = padL + slotW * (i + 0.5);
      const y = yOf(rtA[i]);
      if (i === 0) ctx.moveTo(cx, y);
      else ctx.lineTo(cx, y);
    }
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(56, 232, 255, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.beginPath();
    for (let i = 0; i < OCTAVE_BANDS.length; i++) {
      const cx = padL + slotW * (i + 0.5);
      const y = yOf(rtB[i]);
      if (i === 0) ctx.moveTo(cx, y);
      else ctx.lineTo(cx, y);
    }
    ctx.strokeStyle = 'rgba(255, 184, 77, 0.92)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
    return;
  }

  const barW = Math.max(12, slotW * 0.56);

  for (let i = 0; i < OCTAVE_BANDS.length; i++) {
    const cx = padL + slotW * (i + 0.5);
    const eVal = eyring[i];
    const sVal = sabine[i];
    const barH = (eVal / maxVal) * plotH;
    const yTop = padT + plotH - barH;

    // Gradient bar (low warm -> mid cyan -> high violet)
    const hue = i < 2 ? '#f59e0b' : i < 4 ? '#38e8ff' : '#a78bfa';
    const grad = ctx.createLinearGradient(0, yTop, 0, padT + plotH);
    grad.addColorStop(0, hue);
    grad.addColorStop(1, 'rgba(30, 41, 59, 0.35)');
    ctx.fillStyle = grad;

    ctx.beginPath();
    ctx.roundRect(cx - barW * 0.5, yTop, barW, Math.max(2, barH), [3, 3, 0, 0]);
    ctx.fill();

    // Sabine RT60 diamond indicator
    const sy = yOf(sVal);
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.moveTo(cx, sy - 3.5);
    ctx.lineTo(cx + 3.5, sy);
    ctx.lineTo(cx, sy + 3.5);
    ctx.lineTo(cx - 3.5, sy);
    ctx.closePath();
    ctx.fill();

    // Value label cleanly above both bar top and Sabine diamond
    const labelY = Math.min(yTop, sy - 4) - 3;
    ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${eVal.toFixed(2)}s`, cx, Math.max(11, labelY));

    // Frequency label
    const freq = OCTAVE_BANDS[i];
    const fLabel = freq >= 1000 ? `${freq / 1000}k` : `${freq}`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
    ctx.textBaseline = 'top';
    ctx.fillText(fLabel, cx, padT + plotH + 4);
  }
}

/**
 * Draw Stereo Room Impulse Response (RIR) Waveform Oscilloscope (Left cyan / Right gold).
 */
export function drawRirWaveform(canvas: HTMLCanvasElement, rir: SyntheticRIR | null): void {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const midY = h * 0.5;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(w, midY);
  ctx.stroke();

  if (!rir || rir.left.length === 0) return;

  const cols = Math.floor(w);
  const samplesPerCol = Math.max(1, Math.floor(rir.left.length / cols));
  const ampScale = h * 0.44;

  // Draw Left channel envelope (upper half, cyan) and Right channel envelope (lower half, amber)
  for (let x = 0; x < cols; x++) {
    const start = x * samplesPerCol;
    const end = Math.min(rir.left.length, start + samplesPerCol);
    let maxL = 0;
    let maxR = 0;
    for (let i = start; i < end; i++) {
      const al = Math.abs(rir.left[i]);
      const ar = Math.abs(rir.right[i]);
      if (al > maxL) maxL = al;
      if (ar > maxR) maxR = ar;
    }

    const hL = Math.pow(maxL, 0.58) * ampScale;
    const hR = Math.pow(maxR, 0.58) * ampScale;

    ctx.fillStyle = 'rgba(56, 232, 255, 0.85)';
    ctx.fillRect(x, midY - hL, 1, Math.max(1, hL));

    ctx.fillStyle = 'rgba(255, 179, 71, 0.78)';
    ctx.fillRect(x, midY, 1, Math.max(1, hR));
  }

  // Duration stamp
  ctx.font = '9.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(`RIR ${rir.durationSec.toFixed(2)}s · 24-bit Stereo`, w - 5, 3);
}

/**
 * M25: Draw live 2D FDTD Virtual Probe Microphone waveform p(t) (top strip)
 * and real-time Radix-2 FFT spectrum (bottom strip) showing low-frequency diffraction
 * bending around the baffle vs high-frequency acoustic shadow.
 */
export function drawFdtdProbeChart(
  canvas: HTMLCanvasElement,
  probe: FdtdProbeSnapshot | null
): void {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  if (!probe || probe.freqsHz.length < 4) {
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Enable 2D FDTD to inspect live probe FFT', w * 0.5, h * 0.5);
    return;
  }

  const padL = 28;
  const padR = 8;
  const waveTop = 4;
  const waveH = Math.max(22, Math.floor(h * 0.27));
  const waveMidY = waveTop + waveH * 0.5;
  const specTop = waveTop + waveH + 7;
  const specBot = h - 16;
  const specH = Math.max(26, specBot - specTop);
  const plotW = Math.max(60, w - padL - padR);

  // --- 1. Top Strip: Probe Microphone Time-Domain Waveform p(t) ---
  ctx.fillStyle = 'rgba(10, 17, 30, 0.55)';
  ctx.fillRect(padL, waveTop, plotW, waveH);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, waveMidY);
  ctx.lineTo(w - padR, waveMidY);
  ctx.stroke();

  const wf = probe.waveform;
  let wfPeak = 0.008;
  for (let i = 0; i < wf.length; i++) {
    const a = Math.abs(wf[i]);
    if (a > wfPeak) wfPeak = a;
  }

  ctx.beginPath();
  for (let i = 0; i < wf.length; i++) {
    const x = padL + (i / Math.max(1, wf.length - 1)) * plotW;
    const y = waveMidY - (wf[i] / wfPeak) * (waveH * 0.44);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#38e8ff';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.font = '8.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.78)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText('p(t)', padL - 4, waveMidY);

  // --- 2. Bottom Strip: Real-Time Radix-2 FFT Magnitude Spectrum (dB) ---
  const freqs = probe.freqsHz;
  const dbs = probe.magnitudesDb;
  const maxFreq = Math.max(120, freqs[freqs.length - 1]);
  const minDb = -54;
  const maxDb = 0;

  const xOf = (f: number) => padL + (Math.max(0, Math.min(maxFreq, f)) / maxFreq) * plotW;
  const yOf = (db: number) =>
    specTop + ((maxDb - Math.max(minDb, Math.min(maxDb, db))) / (maxDb - minDb)) * specH;

  // Horizontal dB grid (0, -24, -48 dB)
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const db of [0, -24, -48]) {
    const y = yOf(db);
    ctx.strokeStyle = db === -48 ? 'rgba(148, 163, 184, 0.2)' : 'rgba(148, 163, 184, 0.1)';
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.68)';
    ctx.fillText(`${db}`, padL - 4, y);
  }

  // Excitation drive target guide line (for Sine / Ricker)
  if (probe.waveformType !== 'gaussian' && probe.excitationFreqHz <= maxFreq) {
    const fx = xOf(probe.excitationFreqHz);
    ctx.save();
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = 'rgba(255, 184, 77, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(fx, specTop);
    ctx.lineTo(fx, specBot);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // FFT gradient area fill
  ctx.beginPath();
  ctx.moveTo(xOf(freqs[0]), specBot);
  for (let i = 0; i < freqs.length; i++) {
    ctx.lineTo(xOf(freqs[i]), yOf(dbs[i]));
  }
  ctx.lineTo(xOf(freqs[freqs.length - 1]), specBot);
  ctx.closePath();

  const fillGrad = ctx.createLinearGradient(padL, 0, w - padR, 0);
  fillGrad.addColorStop(0.0, 'rgba(255, 184, 77, 0.30)');
  fillGrad.addColorStop(0.45, 'rgba(56, 232, 255, 0.24)');
  fillGrad.addColorStop(1.0, 'rgba(192, 132, 252, 0.20)');
  ctx.fillStyle = fillGrad;
  ctx.fill();

  // FFT luminous ridge stroke
  const strokeGrad = ctx.createLinearGradient(padL, 0, w - padR, 0);
  strokeGrad.addColorStop(0.0, '#ffb84d');
  strokeGrad.addColorStop(0.5, '#38e8ff');
  strokeGrad.addColorStop(1.0, '#c084fc');

  ctx.beginPath();
  for (let i = 0; i < freqs.length; i++) {
    const x = xOf(freqs[i]);
    const y = yOf(dbs[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = strokeGrad;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Peak frequency dot
  if (probe.peakMagnitude > 1e-5 && probe.peakFreqHz > 0) {
    const px = xOf(probe.peakFreqHz);
    const py = yOf(0);
    ctx.fillStyle = '#ffd584';
    ctx.beginPath();
    ctx.arc(px, py, 2.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Frequency axis ticks
  ctx.fillStyle = 'rgba(148, 163, 184, 0.74)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const tickStep = maxFreq >= 600 ? 200 : 100;
  for (let f = 0; f <= maxFreq; f += tickStep) {
    ctx.fillText(f === 0 ? '0' : `${f}Hz`, xOf(f), specBot + 3);
  }

  // Compact shadow / diffraction status pill on top-right of FFT area
  const tag = probe.probeInBaffleShadow
    ? 'Shadow · Diffraction'
    : probe.waveformType === 'sine'
    ? `Sine ${Math.round(probe.excitationFreqHz)}Hz`
    : probe.waveformType === 'ricker'
    ? `Ricker ${Math.round(probe.excitationFreqHz)}Hz`
    : 'Broadband Probe';
  const tw = ctx.measureText(tag).width;
  const pillW = tw + 8;
  const pillH = 11.5;
  const pillX = w - padR - pillW - 1;
  const pillY = specTop + 1;
  ctx.fillStyle = 'rgba(9, 14, 24, 0.88)';
  ctx.strokeStyle = probe.probeInBaffleShadow
    ? 'rgba(255, 184, 77, 0.52)'
    : 'rgba(56, 232, 255, 0.44)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = probe.probeInBaffleShadow ? '#ffd584' : '#9beeff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(tag, pillX + 4, pillY + pillH * 0.5 + 0.5);
}

export interface GoniometerDrawOptions {
  sim: AcousticSimulationResult;
  rir: SyntheticRIR | null;
  liveStereo?: { left: Float32Array; right: Float32Array; liveAudio: boolean } | null;
}

/**
 * M27: Draw Stereo Lissajous Goniometer (rotated M/S vectorscope) & Phase Correlation Meter (-1 <-> +1),
 * synced to live Web Audio L/R channels when playing or to the synthesized stereo RIR early+diffuse field,
 * visually confirming binaural spaciousness (1 - IACC_E) and Listener Head Yaw panning.
 */
export function drawStereoGoniometer(
  canvas: HTMLCanvasElement,
  opts: GoniometerDrawOptions
): StereoCorrelationMetrics {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const { sim, rir, liveStereo } = opts;
  const useLive = Boolean(liveStereo && liveStereo.liveAudio && liveStereo.left.length > 0);

  // Choose source stereo buffers: live Web Audio L/R if actively outputting sound, otherwise stereo RIR window
  let leftBuf: Float32Array;
  let rightBuf: Float32Array;
  let sampleCount = 0;

  if (useLive && liveStereo) {
    leftBuf = liveStereo.left;
    rightBuf = liveStereo.right;
    sampleCount = Math.min(leftBuf.length, rightBuf.length);
  } else if (rir && rir.left.length > 0) {
    leftBuf = rir.left;
    rightBuf = rir.right;
    // Focus on first ~280 ms of RIR (early binaural HRTF reflections + onset of diffuse spaciousness)
    sampleCount = Math.min(leftBuf.length, Math.max(1024, Math.floor(rir.sampleRate * 0.28)));
  } else {
    leftBuf = new Float32Array(0);
    rightBuf = new Float32Array(0);
  }

  const stats = computeStereoCorrelation(leftBuf, rightBuf, sampleCount);

  // --- 1. Left Side: Circular Polar Lissajous Vectorscope ---
  const scopeR = Math.min(43, h * 0.43);
  const cx = Math.max(scopeR + 12, w * 0.24);
  const cy = h * 0.52;

  // Polar dark backdrop & concentric rings
  ctx.fillStyle = 'rgba(7, 13, 24, 0.85)';
  ctx.beginPath();
  ctx.arc(cx, cy, scopeR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, scopeR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, scopeR * 0.55, 0, Math.PI * 2);
  ctx.stroke();

  // M (vertical) & S (horizontal) axes + L/R 45° diagonals
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.beginPath();
  ctx.moveTo(cx, cy - scopeR);
  ctx.lineTo(cx, cy + scopeR);
  ctx.moveTo(cx - scopeR, cy);
  ctx.lineTo(cx + scopeR, cy);
  ctx.stroke();

  const diag = scopeR * Math.SQRT1_2;
  ctx.strokeStyle = 'rgba(56, 232, 255, 0.18)';
  ctx.beginPath();
  ctx.moveTo(cx - diag, cy - diag);
  ctx.lineTo(cx + diag, cy + diag);
  ctx.moveTo(cx + diag, cy - diag);
  ctx.lineTo(cx - diag, cy + diag);
  ctx.stroke();

  // Polar labels: M, L, R
  ctx.font = '8px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.78)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('M', cx, cy - scopeR - 1);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(56, 232, 255, 0.82)';
  ctx.fillText('L', cx - diag - 2, cy - diag + 2);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 184, 77, 0.85)';
  ctx.fillText('R', cx + diag + 2, cy - diag + 2);

  // Plot rotated M/S Lissajous trace clipped to scope circle
  if (sampleCount > 1 && stats.peak > 1e-6) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, scopeR - 1, 0, Math.PI * 2);
    ctx.clip();

    // Auto-scale using RMS+peak blend so both transient RIRs and continuous live audio bloom richly
    const normScale = useLive
      ? 1 / Math.max(0.08, stats.peak * 1.05)
      : 1 / Math.max(0.04, stats.peak * 0.42 + Math.max(stats.rmsL, stats.rmsR) * 4.2);

    const maxPts = 420;
    const stride = Math.max(1, Math.floor(sampleCount / maxPts));

    // Luminous vector path
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < sampleCount; i += stride) {
      const l = leftBuf[i] * normScale;
      const r = rightBuf[i] * normScale;
      // Rotate +45°: X = Side = (R - L)/sqrt(2) (right ear -> +X), Y = Mid = (L + R)/sqrt(2) (mono -> vertical)
      const side = Math.tanh((r - l) * Math.SQRT1_2 * 1.15);
      const mid = Math.tanh((l + r) * Math.SQRT1_2 * 1.15);
      const px = cx + side * (scopeR * 0.9);
      const py = cy - mid * (scopeR * 0.9);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.strokeStyle = useLive ? 'rgba(56, 232, 255, 0.42)' : 'rgba(56, 232, 255, 0.30)';
    ctx.lineWidth = 1.0;
    ctx.stroke();

    // Highlight stereo scatter dots (color shifts cyan->amber with lateral energy)
    for (let i = 0; i < sampleCount; i += stride) {
      const l = leftBuf[i] * normScale;
      const r = rightBuf[i] * normScale;
      const side = Math.tanh((r - l) * Math.SQRT1_2 * 1.15);
      const mid = Math.tanh((l + r) * Math.SQRT1_2 * 1.15);
      const px = cx + side * (scopeR * 0.9);
      const py = cy - mid * (scopeR * 0.9);
      const lateral = Math.min(1, Math.abs(side) * 1.6);
      ctx.fillStyle =
        lateral > 0.48
          ? 'rgba(255, 184, 77, 0.78)'
          : 'rgba(56, 232, 255, 0.72)';
      ctx.fillRect(px - 0.75, py - 0.75, 1.5, 1.5);
    }

    // Dominant direct-sound binaural arrival vector (tilts cleanly L <-> R during Sweep Head!)
    const hrtf = sim.metrics.directBinauralCues;
    const directTilt = Math.sin(hrtf.azimuthRad) * Math.cos(hrtf.elevationRad);
    const vecAngle = directTilt * (Math.PI * 0.36); // leans toward L (-45°) or R (+45°)
    const vx = Math.sin(vecAngle) * (scopeR * 0.82);
    const vy = Math.cos(vecAngle) * (scopeR * 0.82);
    ctx.strokeStyle = 'rgba(255, 213, 132, 0.92)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx - vx * 0.35, cy + vy * 0.35);
    ctx.lineTo(cx + vx, cy - vy);
    ctx.stroke();
    ctx.fillStyle = '#ffd584';
    ctx.beginPath();
    ctx.arc(cx + vx, cy - vy, 2.3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // --- 2. Right Side: Phase Correlation Meter (-1 <-> +1), Spatial Width (1 - IACC_E) & L/R Balance ---
  const rightX = Math.max(cx + scopeR + 12, w * 0.47);
  const rightW = Math.max(82, w - rightX - 6);

  // Header status pill ("LIVE L-R" vs "RIR FIELD")
  const modeTag = useLive ? 'LIVE L-R' : 'RIR FIELD';
  ctx.font = '8px "JetBrains Mono", ui-monospace, monospace';
  const tagW = ctx.measureText(modeTag).width + 8;
  ctx.fillStyle = useLive ? 'rgba(16, 204, 132, 0.16)' : 'rgba(56, 232, 255, 0.12)';
  ctx.strokeStyle = useLive ? 'rgba(16, 204, 132, 0.55)' : 'rgba(56, 232, 255, 0.42)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(rightX, 5, tagW, 12, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = useLive ? '#6ee7b7' : '#9beeff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(modeTag, rightX + 4, 11.5);

  // Numeric correlation value on top-right
  const corr = stats.correlation;
  const corrStr = `r ${corr >= 0 ? '+' : ''}${corr.toFixed(2)}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = corr < -0.15 ? '#fda4af' : corr < 0.35 ? '#ffd584' : '#7ef3d1';
  ctx.fillText(corrStr, rightX + rightW, 11.5);

  // Correlation Bar (-1 .. 0 .. +1)
  const corrY = 27;
  const barH = 7;
  const corrGrad = ctx.createLinearGradient(rightX, 0, rightX + rightW, 0);
  corrGrad.addColorStop(0.0, '#f87171');
  corrGrad.addColorStop(0.5, '#ffb84d');
  corrGrad.addColorStop(1.0, '#10cc84');

  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.beginPath();
  ctx.roundRect(rightX, corrY, rightW, barH, 3.5);
  ctx.fill();
  ctx.fillStyle = corrGrad;
  ctx.globalAlpha = 0.34;
  ctx.beginPath();
  ctx.roundRect(rightX, corrY, rightW, barH, 3.5);
  ctx.fill();
  ctx.globalAlpha = 1.0;

  // Center 0 tick & correlation needle
  const zeroX = rightX + rightW * 0.5;
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
  ctx.beginPath();
  ctx.moveTo(zeroX, corrY - 1);
  ctx.lineTo(zeroX, corrY + barH + 1);
  ctx.stroke();

  const needleX = rightX + ((corr + 1) * 0.5) * rightW;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(needleX - 1.5, corrY - 1.5, 3, barH + 3, 1.5);
  ctx.fill();

  // Scale ticks (-1, 0, +1)
  ctx.font = '7.8px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText('-1', rightX, corrY + barH + 2);
  ctx.textAlign = 'center';
  ctx.fillText('0', zeroX, corrY + barH + 2);
  ctx.textAlign = 'right';
  ctx.fillText('+1', rightX + rightW, corrY + barH + 2);

  // Spatial Width (ASW = 1 - IACC_E) progress bar
  const asw = sim.metrics.iso3382.apparentSourceWidth;
  const aswY = 55;
  ctx.font = '8.2px "JetBrains Mono", ui-monospace, monospace';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.85)';
  ctx.fillText('Width (1-IACC)', rightX, aswY - 2);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#9beeff';
  ctx.fillText(`${Math.round(asw * 100)}%`, rightX + rightW, aswY - 2);

  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.beginPath();
  ctx.roundRect(rightX, aswY, rightW, 6, 3);
  ctx.fill();
  const aswGrad = ctx.createLinearGradient(rightX, 0, rightX + rightW, 0);
  aswGrad.addColorStop(0, '#38e8ff');
  aswGrad.addColorStop(1, '#c084fc');
  ctx.fillStyle = aswGrad;
  ctx.beginPath();
  ctx.roundRect(rightX, aswY, Math.max(4, rightW * asw), 6, 3);
  ctx.fill();

  // Binaural L/R Balance & Yaw Bar
  const balY = 79;
  const yawSigned = ((sim.metrics.directBinauralCues.azimuthRad * 180) / Math.PI);
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.82)';
  ctx.fillText('L/R Image', rightX, balY - 2);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#ffd584';
  const balPct = Math.round(stats.balance * 100);
  ctx.fillText(
    Math.abs(balPct) <= 2 ? 'Center' : balPct > 0 ? `R +${balPct}%` : `L ${balPct}%`,
    rightX + rightW,
    balY - 2
  );

  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.beginPath();
  ctx.roundRect(rightX, balY, rightW, 6, 3);
  ctx.fill();

  // Combine acoustic balance with direct-arrival azimuth so head sweeps visibly track across the L/R meter
  const balPos = Math.max(-1, Math.min(1, stats.balance * 0.65 + Math.sin((yawSigned * Math.PI) / 180) * 0.35));
  const dotX = rightX + ((balPos + 1) * 0.5) * rightW;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.beginPath();
  ctx.moveTo(zeroX, balY);
  ctx.lineTo(zeroX, balY + 6);
  ctx.stroke();

  ctx.fillStyle = '#ffb84d';
  ctx.beginPath();
  ctx.arc(dotX, balY + 3, 3.2, 0, Math.PI * 2);
  ctx.fill();

  return stats;
}

