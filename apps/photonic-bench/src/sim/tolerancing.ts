/**
 * Photonic Bench — Monte Carlo Manufacturing Tolerancing Analyzer (M28)
 *
 * Perturbs lens surface radii (±0.5%), center thicknesses (±25 µm), and glass
 * melt refractive index (±0.0005) across 50 deterministic seeded Monte Carlo
 * trials using exact 3D non-sequential ray tracing and paraxial ABCD solvers.
 * Computes P50, P90, Pass-Yield % telemetry and renders an inline dual
 * RMS Spot & MTF50 Yield Histogram canvas inside the studio inspector.
 */

import {
  computeParaxialABCD,
  OpticalSystem,
  traceRayNonSequential,
  Vec3,
} from './optics';
import { cloneSystem } from './presets';
import { applyThermalGeometry } from './thermal';

export interface ToleranceSpec {
  /** Number of Monte Carlo manufacturing trials (default 50) */
  trials: number;
  /** Deterministic PRNG seed for reproducible yield curves */
  seed: number;
  /** Fractional surface radius tolerance (default 0.005 = ±0.5%) */
  radiusPct: number;
  /** Center thickness / rod length tolerance in mm (default 0.025 = ±25 µm) */
  thicknessMm: number;
  /** Melt refractive index tolerance delta_n (default 0.0005) */
  indexDelta: number;
  /** Spatial frequency in lp/mm for MTF yield evaluation (default 50) */
  mtfFreqLpMm: number;
}

export const DEFAULT_TOLERANCE_SPEC: ToleranceSpec = {
  trials: 50,
  seed: 202607,
  radiusPct: 0.005,
  thicknessMm: 0.025,
  indexDelta: 0.0005,
  mtfFreqLpMm: 50,
};

export interface ToleranceTrialSample {
  trial: number;
  rmsSpotMm: number;
  mtf50: number;
  eflMm: number;
  passed: boolean;
}

export interface HistogramData {
  bins: number[];
  min: number;
  max: number;
  maxCount: number;
}

export interface ToleranceAnalysisResult {
  valid: boolean;
  spec: ToleranceSpec;
  nominalRmsMm: number;
  nominalMtf50: number;
  nominalEflMm: number;
  trials: ToleranceTrialSample[];
  rmsMinMm: number;
  rmsP50Mm: number;
  rmsP90Mm: number;
  rmsMaxMm: number;
  mtf50Min: number;
  mtf50P10: number;
  mtf50P50: number;
  mtf50Max: number;
  passThresholdRmsMm: number;
  passThresholdMtf50: number;
  passCount: number;
  passYieldPct: number;
  rmsHistogram: HistogramData;
  mtfHistogram: HistogramData;
  elapsedMs: number;
}

/** Deterministic Mulberry32 PRNG returning uniform values in [0, 1). */
export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a realistic bounded manufacturing error in [-limit, +limit]
 * using a symmetric 3-sample Irwin-Hall bell curve (approx truncated Gaussian,
 * zero mean, exact support [-limit, +limit]).
 */
function sampleBoundedBell(rng: () => number, limit: number): number {
  if (limit <= 0) return 0;
  // Average of 3 uniforms in [-1, 1] -> bell-shaped with exact support [-1, 1]
  const u = (rng() + rng() + rng()) / 3;
  return (u * 2 - 1) * limit;
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const clamped = Math.min(1, Math.max(0, p));
  const idx = clamped * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.min(sorted.length - 1, Math.ceil(idx));
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function buildHistogram(values: number[], binCount: number): HistogramData {
  const count = Math.max(4, Math.round(binCount));
  const bins = new Array<number>(count).fill(0);
  if (values.length === 0) {
    return { bins, min: 0, max: 1, maxCount: 1 };
  }
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = max - min;
  if (span < 1e-9) {
    bins[Math.floor(count / 2)] = values.length;
    return { bins, min: min - 1e-4, max: max + 1e-4, maxCount: values.length };
  }
  for (const v of values) {
    const idx = Math.min(count - 1, Math.max(0, Math.floor(((v - min) / span) * count)));
    bins[idx]++;
  }
  let maxCount = 1;
  for (const b of bins) if (b > maxCount) maxCount = b;
  return { bins, min, max, maxCount };
}

function perturbRadius(r: number, frac: number): number {
  if (!Number.isFinite(r) || Math.abs(r) > 1e5 || Math.abs(r) < 1e-6) return r;
  return r * (1 + frac);
}

/**
 * Creates a single manufacturing-perturbed clone of `baseSystem` using deterministic `rng`.
 */
export function perturbOpticalSystem(
  baseSystem: OpticalSystem,
  spec: ToleranceSpec,
  rng: () => number
): OpticalSystem {
  const perturbed = cloneSystem(baseSystem);
  // Ensure fresh thermal geometry pass if thermal settings are present
  if (perturbed.thermal) {
    perturbed.thermal._geometryApplied = false;
  }

  for (const el of perturbed.elements) {
    const dn = sampleBoundedBell(rng, spec.indexDelta);
    el.indexOffset = (el.indexOffset ?? 0) + dn;

    if (el.kind === 'lens') {
      const fR1 = sampleBoundedBell(rng, spec.radiusPct);
      const fR2 = sampleBoundedBell(rng, spec.radiusPct);
      const dt = sampleBoundedBell(rng, spec.thicknessMm);
      el.front.radiusY = perturbRadius(el.front.radiusY, fR1);
      if (el.front.radiusX !== undefined) {
        el.front.radiusX = perturbRadius(el.front.radiusX, fR1);
      }
      el.back.radiusY = perturbRadius(el.back.radiusY, fR2);
      if (el.back.radiusX !== undefined) {
        el.back.radiusX = perturbRadius(el.back.radiusX, fR2);
      }
      el.thickness = Math.max(0.05, el.thickness + dt);
    } else if (el.kind === 'grin') {
      const dt = sampleBoundedBell(rng, spec.thicknessMm);
      const fg = sampleBoundedBell(rng, spec.radiusPct);
      el.length = Math.max(0.05, el.length + dt);
      el.gradientG = Math.max(1e-4, el.gradientG * (1 + fg));
    } else if (el.kind === 'doe') {
      const dt = sampleBoundedBell(rng, spec.thicknessMm);
      const ff = sampleBoundedBell(rng, spec.radiusPct);
      el.thickness = Math.max(0.05, el.thickness + dt);
      el.designFocalLengthMm = perturbRadius(el.designFocalLengthMm, ff);
    } else if (el.kind === 'prism') {
      const dr = sampleBoundedBell(rng, spec.thicknessMm);
      el.radius = Math.max(1.0, el.radius + dr);
    }
  }
  return perturbed;
}

/**
 * Lightweight exact 3D hexapolar spot & MTF50 evaluator used inside the 50-trial Monte Carlo loop.
 * Uses the exact same non-sequential ray tracer, Sellmeier+melt index, and diffraction OTF physics.
 */
function evaluateTrialOptics(
  rawSystem: OpticalSystem,
  freqLpMm: number
): { rmsSpotMm: number; mtf50: number; eflMm: number; valid: boolean } {
  const system = applyThermalGeometry(rawSystem);
  const parax = computeParaxialABCD(system, 587.56);
  const eflMm = parax.valid ? parax.efl : 0;

  const pupilDiameter = system.aperture.enabled
    ? Math.max(1.5, system.aperture.radius * 2)
    : Math.max(2, system.beamHalfHeight * 2);
  const fNumber =
    parax.valid && Math.abs(eflMm) > 1
      ? Math.max(0.7, Math.abs(eflMm) / pupilDiameter)
      : 2.8;

  // 3-ring hexapolar 3D pupil (37 rays × 3 wavelengths = 111 exact 3D rays per trial)
  const rings = 3;
  const maxPupilR = Math.max(
    system.beamHalfHeight,
    system.aperture.enabled ? system.aperture.radius * 1.35 : system.beamHalfHeight
  );
  const fieldRad = (system.sourceAngleDeg * Math.PI) / 180;
  const dir: Vec3 = { x: 0, y: Math.sin(fieldRad), z: Math.cos(fieldRad) };
  const zStart = system.sourceZ;
  const yShift = -Math.tan(fieldRad) * (0 - zStart);

  const hitsX: number[] = [];
  const hitsY: number[] = [];
  const hitsW: number[] = [];
  let sumX = 0;
  let sumY = 0;
  let sumW = 0;

  const wavelengths = [455, 550, 645];
  for (const wl of wavelengths) {
    // Center ray
    const cRes = traceRayNonSequential(
      system,
      { x: 0, y: yShift, z: zStart },
      dir,
      wl,
      { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
    );
    if (cRes.sensorHit) {
      const h = cRes.sensorHit;
      hitsX.push(h.x);
      hitsY.push(h.y);
      hitsW.push(h.intensity);
      sumX += h.x * h.intensity;
      sumY += h.y * h.intensity;
      sumW += h.intensity;
    }

    for (let ring = 1; ring <= rings; ring++) {
      const rFrac = ring / rings;
      const pts = ring * 6;
      for (let k = 0; k < pts; k++) {
        const theta = (k / pts) * 2 * Math.PI + ring * 0.17;
        const px = rFrac * maxPupilR * Math.cos(theta);
        const py = rFrac * maxPupilR * Math.sin(theta);
        const res = traceRayNonSequential(
          system,
          { x: px, y: py + yShift, z: zStart },
          dir,
          wl,
          { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
        );
        if (res.sensorHit) {
          const h = res.sensorHit;
          hitsX.push(h.x);
          hitsY.push(h.y);
          hitsW.push(h.intensity);
          sumX += h.x * h.intensity;
          sumY += h.y * h.intensity;
          sumW += h.intensity;
        }
      }
    }
  }

  if (hitsX.length < 3 || sumW <= 1e-9) {
    return { rmsSpotMm: 0.5, mtf50: 0, eflMm, valid: false };
  }

  const cx = sumX / sumW;
  const cy = sumY / sumW;

  let rmsSq = 0;
  const twoPiF = 2 * Math.PI * freqLpMm * 0.12;
  let reT = 0;
  let imT = 0;
  let reS = 0;
  let imS = 0;

  for (let i = 0; i < hitsX.length; i++) {
    const dx = hitsX[i] - cx;
    const dy = hitsY[i] - cy;
    const w = hitsW[i];
    rmsSq += (dx * dx + dy * dy) * w;
    const phT = twoPiF * dy;
    const phS = twoPiF * dx;
    reT += w * Math.cos(phT);
    imT += w * Math.sin(phT);
    reS += w * Math.cos(phS);
    imS += w * Math.sin(phS);
  }

  const rmsSpotMm = Math.sqrt(Math.max(0, rmsSq / sumW));

  // Analytical diffraction-limited MTF at freqLpMm (550 nm)
  const nuCutoff = 1 / Math.max(1e-5, 0.00055 * fNumber);
  const ratio = freqLpMm / nuCutoff;
  const diffMtf =
    ratio < 1
      ? (2 / Math.PI) * (Math.acos(ratio) - ratio * Math.sqrt(Math.max(0, 1 - ratio * ratio)))
      : 0;

  const geoT = Math.min(1, Math.hypot(reT, imT) / sumW);
  const geoS = Math.min(1, Math.hypot(reS, imS) / sumW);
  const mtf50 = Math.min(1, Math.max(0, 0.5 * (geoT + geoS) * diffMtf));

  return {
    rmsSpotMm: Number.isFinite(rmsSpotMm) ? rmsSpotMm : 0.5,
    mtf50: Number.isFinite(mtf50) ? mtf50 : 0,
    eflMm: Number.isFinite(eflMm) ? eflMm : 0,
    valid: parax.valid || hitsX.length >= 6,
  };
}

/**
 * Runs a deterministic seeded Monte Carlo manufacturing tolerance analysis (default 50 trials).
 */
export function runMonteCarloTolerancing(
  system: OpticalSystem,
  options?: Partial<ToleranceSpec>
): ToleranceAnalysisResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const spec: ToleranceSpec = {
    trials: Math.max(5, Math.min(200, Math.round(options?.trials ?? DEFAULT_TOLERANCE_SPEC.trials))),
    seed: options?.seed ?? DEFAULT_TOLERANCE_SPEC.seed,
    radiusPct: Math.max(0, options?.radiusPct ?? DEFAULT_TOLERANCE_SPEC.radiusPct),
    thicknessMm: Math.max(0, options?.thicknessMm ?? DEFAULT_TOLERANCE_SPEC.thicknessMm),
    indexDelta: Math.max(0, options?.indexDelta ?? DEFAULT_TOLERANCE_SPEC.indexDelta),
    mtfFreqLpMm: Math.max(5, options?.mtfFreqLpMm ?? DEFAULT_TOLERANCE_SPEC.mtfFreqLpMm),
  };

  const hasFocusingElement = system.elements.some((el) => el.kind !== 'prism');
  const nominal = evaluateTrialOptics(system, spec.mtfFreqLpMm);

  if (!hasFocusingElement || !nominal.valid) {
    const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      valid: false,
      spec,
      nominalRmsMm: nominal.rmsSpotMm,
      nominalMtf50: nominal.mtf50,
      nominalEflMm: nominal.eflMm,
      trials: [],
      rmsMinMm: 0,
      rmsP50Mm: 0,
      rmsP90Mm: 0,
      rmsMaxMm: 0,
      mtf50Min: 0,
      mtf50P10: 0,
      mtf50P50: 0,
      mtf50Max: 0,
      passThresholdRmsMm: 0,
      passThresholdMtf50: 0,
      passCount: 0,
      passYieldPct: 0,
      rmsHistogram: { bins: [], min: 0, max: 1, maxCount: 1 },
      mtfHistogram: { bins: [], min: 0, max: 1, maxCount: 1 },
      elapsedMs: Math.max(0, tEnd - t0),
    };
  }

  // Optical QA pass envelope relative to nominal as-designed performance:
  // As-built lens passes if RMS stays within +35% (min 35 µm floor) AND MTF50 stays >= 75% of nominal.
  const passThresholdRmsMm = Math.max(nominal.rmsSpotMm * 1.35, nominal.rmsSpotMm + 0.025, 0.045);
  const passThresholdMtf50 = Math.max(0.05, nominal.mtf50 * 0.75);

  const rng = createSeededRng(spec.seed);
  const trials: ToleranceTrialSample[] = [];
  const rmsValues: number[] = [];
  const mtfValues: number[] = [];
  let passCount = 0;

  for (let i = 0; i < spec.trials; i++) {
    const perturbed = perturbOpticalSystem(system, spec, rng);
    const ev = evaluateTrialOptics(perturbed, spec.mtfFreqLpMm);
    const passed =
      ev.valid &&
      ev.rmsSpotMm <= passThresholdRmsMm + 1e-9 &&
      ev.mtf50 >= passThresholdMtf50 - 1e-9;
    if (passed) passCount++;
    trials.push({
      trial: i + 1,
      rmsSpotMm: ev.rmsSpotMm,
      mtf50: ev.mtf50,
      eflMm: ev.eflMm,
      passed,
    });
    rmsValues.push(ev.rmsSpotMm);
    mtfValues.push(ev.mtf50);
  }

  const rmsSorted = [...rmsValues].sort((a, b) => a - b);
  const mtfSorted = [...mtfValues].sort((a, b) => a - b);
  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    valid: true,
    spec,
    nominalRmsMm: nominal.rmsSpotMm,
    nominalMtf50: nominal.mtf50,
    nominalEflMm: nominal.eflMm,
    trials,
    rmsMinMm: rmsSorted[0],
    rmsP50Mm: percentileSorted(rmsSorted, 0.5),
    rmsP90Mm: percentileSorted(rmsSorted, 0.9),
    rmsMaxMm: rmsSorted[rmsSorted.length - 1],
    mtf50Min: mtfSorted[0],
    mtf50P10: percentileSorted(mtfSorted, 0.1),
    mtf50P50: percentileSorted(mtfSorted, 0.5),
    mtf50Max: mtfSorted[mtfSorted.length - 1],
    passThresholdRmsMm,
    passThresholdMtf50,
    passCount,
    passYieldPct: (passCount / spec.trials) * 100,
    rmsHistogram: buildHistogram(rmsValues, 10),
    mtfHistogram: buildHistogram(mtfValues, 10),
    elapsedMs: Math.max(0, tEnd - t0),
  };
}

/**
 * Renders an inline dual-panel RMS Spot (µm) & MTF50 (%) Monte Carlo yield histogram
 * inside the collapsible studio inspector.
 */
export function renderToleranceHistogram(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  result: ToleranceAnalysisResult | null
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  if (!result) {
    ctx.fillStyle = 'rgba(140, 172, 206, 0.65)';
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Click "Run 50× Tolerance" to simulate', w * 0.5, h * 0.45);
    ctx.fillStyle = 'rgba(115, 240, 203, 0.6)';
    ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('R ±0.5% · d ±25µm · n ±0.0005', w * 0.5, h * 0.63);
    return;
  }

  if (!result.valid || result.trials.length === 0) {
    ctx.fillStyle = 'rgba(255, 190, 92, 0.78)';
    ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('Focusing lens required for yield', w * 0.5, h * 0.54);
    return;
  }

  const gap = 8;
  const panelW = (w - 14 - gap) * 0.5;
  const padT = 17;
  const padB = 18;
  const plotH = Math.max(24, h - padT - padB);

  const drawPanel = (
    x0: number,
    title: string,
    hist: HistogramData,
    p50: number,
    markerVal: number,
    markerColor: string,
    passVal: number,
    higherIsBetter: boolean,
    formatVal: (v: number) => string
  ) => {
    // Panel subtle frame
    ctx.fillStyle = 'rgba(13, 21, 35, 0.72)';
    ctx.fillRect(x0, padT, panelW, plotH);
    ctx.strokeStyle = 'rgba(130, 175, 225, 0.14)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, padT, panelW, plotH);

    // Header title
    ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(182, 212, 242, 0.9)';
    ctx.textAlign = 'left';
    ctx.fillText(title, x0 + 1, 11);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#5ce6ff';
    ctx.fillText(formatVal(p50), x0 + panelW - 1, 11);

    const nBins = hist.bins.length;
    const span = Math.max(1e-9, hist.max - hist.min);
    const barSlot = panelW / Math.max(1, nBins);

    for (let i = 0; i < nBins; i++) {
      const cnt = hist.bins[i];
      if (cnt <= 0) continue;
      const fracH = cnt / Math.max(1, hist.maxCount);
      const bh = Math.max(2, fracH * (plotH - 6));
      const binCenter = hist.min + ((i + 0.5) / nBins) * span;
      const isPassingBin = higherIsBetter ? binCenter >= passVal : binCenter <= passVal;

      ctx.fillStyle = isPassingBin ? 'rgba(92, 230, 255, 0.78)' : 'rgba(255, 132, 152, 0.78)';
      ctx.fillRect(
        x0 + i * barSlot + 1,
        padT + plotH - bh - 1,
        Math.max(2, barSlot - 2),
        bh
      );
    }

    const xForVal = (v: number) =>
      x0 + Math.min(1, Math.max(0, (v - hist.min) / span)) * panelW;

    // P50 cyan vertical line
    const xP50 = xForVal(p50);
    ctx.strokeStyle = '#5ce6ff';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(xP50, padT + 1);
    ctx.lineTo(xP50, padT + plotH - 1);
    ctx.stroke();

    // P90 (or P10) amber marker line
    const xMk = xForVal(markerVal);
    ctx.strokeStyle = markerColor;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(xMk, padT + 1);
    ctx.lineTo(xMk, padT + plotH - 1);
    ctx.stroke();

    // Pass threshold dashed mint line
    if (passVal >= hist.min && passVal <= hist.max) {
      const xPass = xForVal(passVal);
      ctx.save();
      ctx.strokeStyle = 'rgba(115, 240, 203, 0.85)';
      ctx.setLineDash([3, 2]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xPass, padT + 1);
      ctx.lineTo(xPass, padT + plotH - 1);
      ctx.stroke();
      ctx.restore();
    }

    // Bottom axis range
    ctx.font = '7.2px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(140, 170, 202, 0.62)';
    ctx.textAlign = 'left';
    ctx.fillText(formatVal(hist.min), x0 + 1, h - 5);
    ctx.textAlign = 'right';
    ctx.fillText(formatVal(hist.max), x0 + panelW - 1, h - 5);
  };

  const fmtRms = (mm: number) =>
    mm < 0.995 ? `${Math.round(mm * 1000)}µ` : `${mm.toFixed(2)}m`;
  const fmtMtf = (m: number) => `${Math.round(m * 100)}%`;

  // Left: RMS Spot histogram (P50 cyan, P90 amber)
  drawPanel(
    7,
    'RMS P50',
    result.rmsHistogram,
    result.rmsP50Mm,
    result.rmsP90Mm,
    '#ffbe5c',
    result.passThresholdRmsMm,
    false,
    fmtRms
  );

  // Right: MTF50 Yield histogram (P50 cyan, P10 amber)
  drawPanel(
    7 + panelW + gap,
    'MTF50 P50',
    result.mtfHistogram,
    result.mtf50P50,
    result.mtf50P10,
    '#ffbe5c',
    result.passThresholdMtf50,
    true,
    fmtMtf
  );
}
