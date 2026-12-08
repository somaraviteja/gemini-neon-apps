import { clamp } from './noise';
import {
  EUSTATIC_MAX_M,
  EUSTATIC_MIN_M,
  type BiomeAnalyticsKey,
  type BiomeBreakdownItem,
  type GeologicalState,
  type GeologicalTimeline,
  type PaleoclimateSeries,
  type PaleoclimateSnapshotMetrics,
} from './types';

export const BIOME_ANALYTICS_META: readonly {
  key: BiomeAnalyticsKey;
  label: string;
  shortLabel: string;
  color: string;
}[] = [
  { key: 'ocean', label: 'Ocean', shortLabel: 'Ocean', color: '#0284c7' },
  { key: 'rainforest', label: 'Rainforest', shortLabel: 'Rainforest', color: '#10b981' },
  { key: 'temperate', label: 'Temperate', shortLabel: 'Temperate', color: '#65a30d' },
  { key: 'tundra', label: 'Tundra', shortLabel: 'Tundra', color: '#94a3b8' },
  { key: 'glacial', label: 'Glacial Ice', shortLabel: 'Glacial', color: '#e0f2fe' },
  { key: 'desert', label: 'Rain-Shadow Desert', shortLabel: 'Desert', color: '#d97706' },
] as const;

/**
 * M22 — Computes the 6-category surface biome distribution (strictly summing to 100%)
 * and paleoclimate summary indicators (Mean Elevation km, Glaciation %, Rain-Shadow Aridity %)
 * coupled to live eustatic sea-level & glaciation temperature offsets.
 */
export function computePaleoclimateSnapshot(
  state: GeologicalState,
  seaLevelMeters = 0
): PaleoclimateSnapshotMetrics {
  const clampedM = clamp(seaLevelMeters, EUSTATIC_MIN_M, EUSTATIC_MAX_M);
  const seaLevelKm = clampedM / 1000;
  const globalTempDeltaC = clampedM < 0 ? (clampedM / 140) * 6.5 : (clampedM / 80) * 4.5;
  const snowLineShiftKm = globalTempDeltaC * 0.24;

  const count = state.gridSize * state.gridSize;
  const elev = state.elevation;
  const precip = state.precipitation;
  const temp = state.temperature;

  let oceanCount = 0;
  let rainforestCount = 0;
  let temperateCount = 0;
  let tundraCount = 0;
  let glacialCount = 0;
  let desertCount = 0;

  let landCount = 0;
  let landElevSum = 0;
  let landPrecipSum = 0;

  for (let i = 0; i < count; i++) {
    const hRel = elev[i] - seaLevelKm;
    if (hRel <= 0) {
      oceanCount++;
      continue;
    }

    landCount++;
    landElevSum += hRel;
    const p = precip[i];
    landPrecipSum += p;
    const effTemp = temp[i] + globalTempDeltaC;
    const arid = clamp(1 - (p - 260) / 560, 0, 1);
    const snowLine = 3.9 + 1.1 * arid + snowLineShiftKm;

    if (hRel >= snowLine || (effTemp <= -2.5 && hRel >= 1.5)) {
      glacialCount++;
    } else if (hRel >= 2.85 || effTemp <= 2.5) {
      tundraCount++;
    } else if (p < 540) {
      desertCount++;
    } else if (p >= 1120 && effTemp >= 7.5) {
      rainforestCount++;
    } else {
      temperateCount++;
    }
  }

  const invTotal = count > 0 ? 1 / count : 0;
  const counts: Record<BiomeAnalyticsKey, number> = {
    ocean: oceanCount,
    rainforest: rainforestCount,
    temperate: temperateCount,
    tundra: tundraCount,
    glacial: glacialCount,
    desert: desertCount,
  };

  const biomes: BiomeBreakdownItem[] = BIOME_ANALYTICS_META.map((meta) => {
    const fraction = counts[meta.key] * invTotal;
    return {
      key: meta.key,
      label: meta.label,
      color: meta.color,
      fraction,
      percent: fraction * 100,
    };
  });

  const meanElevationKm = landCount > 0 ? Math.max(0, landElevSum / landCount) : 0;
  const glaciationPct = clamp(glacialCount * invTotal * 100, 0, 100);
  const aridityPct = clamp(landCount > 0 ? (desertCount / landCount) * 100 : 0, 0, 100);
  const oceanPct = clamp(oceanCount * invTotal * 100, 0, 100);
  const meanLandPrecipMm = landCount > 0 ? landPrecipSum / landCount : 0;

  return {
    ageMa: state.ageMa,
    meanElevationKm,
    glaciationPct,
    aridityPct,
    oceanPct,
    meanLandPrecipMm,
    biomes,
  };
}

/**
 * M22 — Computes the full 500 Ma -> 0 Ma deep-time paleoclimate curve across a GeologicalTimeline.
 */
export function computePaleoclimateSeries(
  timeline: GeologicalTimeline,
  seaLevelMeters = 0
): PaleoclimateSeries {
  const points: PaleoclimateSnapshotMetrics[] = [];
  let maxElevationKm = 1.0;

  for (const snap of timeline.snapshots) {
    const m = computePaleoclimateSnapshot(snap, seaLevelMeters);
    points.push(m);
    if (m.meanElevationKm > maxElevationKm) {
      maxElevationKm = m.meanElevationKm;
    }
  }

  return {
    seaLevelMeters,
    points,
    maxElevationKm: Math.max(1.5, Math.ceil(maxElevationKm * 2) / 2),
  };
}
