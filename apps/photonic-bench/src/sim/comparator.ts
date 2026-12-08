/**
 * Photonic Bench — Live A/B Lens Comparator Engine (M21)
 *
 * Captures an immutable deep-cloned Reference A optical prescription & analysis snapshot
 * and computes live differential optical quality telemetry (ΔRMS spot, ΔLCA, ΔMTF50, ΔTrans)
 * against the actively edited Lens B.
 */

import {
  analyzeOpticalSystem,
  MtfSample,
  OpticalMetrics,
  OpticalSystem,
} from './optics';
import { cloneSystem, OPTICAL_PRESETS } from './presets';

/**
 * Resolves a concise, non-truncated display label for the Reference A badge.
 * Uses the curated preset short label when matching a known preset ID, and falls back
 * to clean word-boundary truncation for custom or imported prescriptions.
 */
export function resolveReferenceShortLabel(system: OpticalSystem): string {
  const matchedPreset = OPTICAL_PRESETS.find((p) => p.id === system.id);
  if (matchedPreset) {
    return matchedPreset.label;
  }

  const cleaned = system.name
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Ref A';
  if (cleaned.length <= 16) return cleaned;

  const words = cleaned.split(' ');
  let acc = '';
  for (const w of words) {
    const candidate = acc ? `${acc} ${w}` : w;
    if (candidate.length <= 16) {
      acc = candidate;
    } else {
      break;
    }
  }
  if (acc.length >= 4) return acc;
  return `${cleaned.slice(0, 15)}…`;
}

export interface PinnedReferenceSnapshot {
  /** Short human-readable label for the Reference A badge */
  label: string;
  /** Timestamp (ms) used as a fast cache key for sensor A/B offscreen rendering */
  pinnedAtMs: number;
  /** Deep-cloned optical prescription immune to live edits on Lens B */
  system: OpticalSystem;
  /** Deep-cloned optical metrics snapshot of Reference A */
  metrics: OpticalMetrics;
}

export interface ComparatorDelta {
  /** Live RMS - Ref RMS in mm (negative means Lens B is sharper) */
  deltaRmsMm: number;
  /** Live RMS - Ref RMS in micrometers */
  deltaRmsUm: number;
  /** |Live LCA| - |Ref LCA| in mm (negative means Lens B has lower axial color) */
  deltaLcaMm: number;
  /** |Live LCA| - |Ref LCA| in micrometers */
  deltaLcaUm: number;
  /** Live MTF(50 lp/mm) - Ref MTF(50 lp/mm) (positive means Lens B has higher contrast) */
  deltaMtf50: number;
  /** Live avg transmission - Ref avg transmission in percentage points */
  deltaTransPct: number;
  /** True when Lens B reduces RMS spot radius meaningfully */
  rmsImproved: boolean;
  /** True when Lens B reduces absolute LCA meaningfully */
  lcaImproved: boolean;
}

export const SPLIT_RATIO_MIN = 0.08;
export const SPLIT_RATIO_MAX = 0.92;

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, ratio));
}

function cloneMetricsSnapshot(m: OpticalMetrics): OpticalMetrics {
  return {
    ...m,
    spotPoints: m.spotPoints.map((p) => ({ ...p, rgb: [...p.rgb] as [number, number, number] })),
    mtfCurve: m.mtfCurve.map((s) => ({ ...s })),
    spectralCurve: m.spectralCurve.map((s) => ({ ...s, rgb: [...s.rgb] as [number, number, number] })),
    psf: {
      ...m.psf,
      data: new Float32Array(m.psf.data),
    },
    tangentialFan: m.tangentialFan.map((f) => ({
      ...f,
      rgb: [...f.rgb] as [number, number, number],
      samples: f.samples.map((pt) => ({ ...pt })),
    })),
    sagittalFan: m.sagittalFan.map((f) => ({
      ...f,
      rgb: [...f.rgb] as [number, number, number],
      samples: f.samples.map((pt) => ({ ...pt })),
    })),
    seidel: { ...m.seidel },
    thermalDrift: { ...m.thermalDrift },
  };
}

/**
 * Extracts an interpolated combined Tangential/Sagittal MTF value at target spatial frequency.
 */
export function sampleMtfAtFreq(curve: MtfSample[], freqLpMm: number): number {
  if (curve.length === 0) return 0;
  if (freqLpMm <= curve[0].freqLpMm) {
    return 0.5 * (curve[0].tangential + curve[0].sagittal);
  }
  const last = curve[curve.length - 1];
  if (freqLpMm >= last.freqLpMm) {
    return 0.5 * (last.tangential + last.sagittal);
  }
  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i];
    const b = curve[i + 1];
    if (freqLpMm >= a.freqLpMm && freqLpMm <= b.freqLpMm) {
      const span = Math.max(1e-9, b.freqLpMm - a.freqLpMm);
      const t = (freqLpMm - a.freqLpMm) / span;
      const ma = 0.5 * (a.tangential + a.sagittal);
      const mb = 0.5 * (b.tangential + b.sagittal);
      return ma + (mb - ma) * t;
    }
  }
  return 0;
}

/**
 * Creates an immutable deep-cloned Reference A snapshot from the active optical system.
 */
export function createPinnedReference(
  system: OpticalSystem,
  metrics?: OpticalMetrics
): PinnedReferenceSnapshot {
  const clonedSystem = cloneSystem(system);
  const computed = metrics ? cloneMetricsSnapshot(metrics) : analyzeOpticalSystem(clonedSystem);
  const shortLabel = resolveReferenceShortLabel(clonedSystem);

  return {
    label: shortLabel || 'Ref A',
    pinnedAtMs: Date.now(),
    system: clonedSystem,
    metrics: computed,
  };
}

/**
 * Computes differential optical performance metrics comparing live Lens B against Reference A.
 */
export function computeComparatorDelta(
  refMetrics: OpticalMetrics,
  liveMetrics: OpticalMetrics
): ComparatorDelta {
  const deltaRmsMm = liveMetrics.rmsSpotRadiusMm - refMetrics.rmsSpotRadiusMm;
  const deltaLcaMm = Math.abs(liveMetrics.lcaMm) - Math.abs(refMetrics.lcaMm);
  const refMtf50 = sampleMtfAtFreq(refMetrics.mtfCurve, 50);
  const liveMtf50 = sampleMtfAtFreq(liveMetrics.mtfCurve, 50);
  const deltaMtf50 = liveMtf50 - refMtf50;
  const deltaTransPct = (liveMetrics.avgTransmission - refMetrics.avgTransmission) * 100;

  return {
    deltaRmsMm,
    deltaRmsUm: deltaRmsMm * 1000,
    deltaLcaMm,
    deltaLcaUm: deltaLcaMm * 1000,
    deltaMtf50,
    deltaTransPct,
    rmsImproved: deltaRmsMm < -1e-4,
    lcaImproved: deltaLcaMm < -1e-4,
  };
}

/**
 * Formats a signed aberration delta (in mm) compactly as µm or mm.
 */
export function formatSignedDeltaMm(deltaMm: number): string {
  const absMm = Math.abs(deltaMm);
  if (absMm < 0.0005) return '0µm';
  const sign = deltaMm > 0 ? '+' : '−';
  if (absMm < 0.95) {
    return `${sign}${Math.round(absMm * 1000)}µm`;
  }
  return `${sign}${absMm.toFixed(2)}mm`;
}
