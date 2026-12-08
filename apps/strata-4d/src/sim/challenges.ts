import { clamp } from './noise';
import type {
  ChallengeEvaluationContext,
  ChallengeId,
  ChallengeLabSummary,
  ChallengeStatus,
  FieldChallengeDef,
  GeologicalState,
} from './types';

/** Modern continental shelf floor bathymetry (-320 m outer shelf break) */
export const CONTINENTAL_SHELF_FLOOR_KM = -0.32;
export const FOSSIL_TARGET_ALT_KM = 5.0;
export const FOLD_TARGET_DIP_DEG = 30.0;
export const SHELF_EXPOSURE_TARGET_FRAC = 0.30;

export const FIELD_CHALLENGES: readonly FieldChallengeDef[] = [
  {
    id: 'uplifted-marine-fossil',
    number: 1,
    title: 'Uplifted Marine Fossil > 5 km ASL',
    objective: 'Locate & inspect a marine limestone fossil specimen uplifted above +5.0 km ASL.',
    hint: 'Enable Fossil Sites in Himalayan Collision (0 Ma) and click a golden alpine peak specimen.',
    targetLabel: '> +5.0 km',
  },
  {
    id: 'drill-magma-chamber',
    number: 2,
    title: 'Drill Active Magma Chamber',
    objective: 'Plant a borehole core drill directly into an active subsurface magma diapir.',
    hint: 'Toggle Core Drill (or Alt+Click) directly above a glowing volcanic arc or rift plume.',
    targetLabel: 'Intercept',
  },
  {
    id: 'steep-fold-limb',
    number: 3,
    title: 'Steep > 30° Fold Limb Compass',
    objective: 'Measure a steep folded bedding limb (> 30° dip) via the Dip/Strike Structural Compass.',
    hint: 'Hover across buckled mountain ridges or the 2D Cross-Section canvas to read steep bedding dips.',
    targetLabel: '> 30° Dip',
  },
  {
    id: 'ice-age-shelf-exposure',
    number: 4,
    title: 'Ice-Age > 30% Shelf Exposure',
    objective: 'Lower Eustatic Sea Level into an Ice Age to expose > 30% of the continental shelf.',
    hint: 'Drag the Eustatic Sea Level slider toward -140 m Ice Age in the right inspector.',
    targetLabel: '> 30% Shelf',
  },
] as const;

/**
 * Computes the fraction [0..1] of modern continental shelf cells (elevation in [-0.32 km, 0.0 km))
 * that become sub-aerially exposed above the active eustatic sea level.
 */
export function computeExposedShelfFraction(
  state: GeologicalState,
  seaLevelMeters: number
): number {
  if (!Number.isFinite(seaLevelMeters) || seaLevelMeters >= 0) {
    return 0;
  }
  const seaLevelKm = seaLevelMeters / 1000;
  const elev = state.elevation;
  let totalShelf = 0;
  let exposedShelf = 0;

  for (let i = 0; i < elev.length; i++) {
    const h = elev[i];
    if (h >= CONTINENTAL_SHELF_FLOOR_KM && h < 0.0) {
      totalShelf++;
      if (h >= seaLevelKm) {
        exposedShelf++;
      }
    }
  }

  if (totalShelf === 0) return 0;
  return clamp(exposedShelf / totalShelf, 0, 1);
}

/**
 * Evaluates all 4 live-scored M29 earth-science field-work challenges with live progress meters.
 * Passing `stickyCompleted` preserves already-earned badges across subsequent user exploration.
 */
export function evaluateFieldChallenges(
  ctx: ChallengeEvaluationContext,
  stickyCompleted?: ReadonlySet<ChallengeId>
): ChallengeLabSummary {
  const isSticky = (id: ChallengeId): boolean => Boolean(stickyCompleted && stickyCompleted.has(id));

  // 1. Locate an Uplifted Marine Fossil > 5 km ASL
  const currentFossilAltKm = ctx.inspectedFossil ? ctx.inspectedFossil.horizonElevationKm : -Infinity;
  const bestFossilAltKm = Math.max(
    Number.isFinite(ctx.peakInspectedFossilAltKm) ? ctx.peakInspectedFossilAltKm : -Infinity,
    currentFossilAltKm
  );
  const c1LiveDone = bestFossilAltKm > FOSSIL_TARGET_ALT_KM;
  const c1Done = c1LiveDone || isSticky('uplifted-marine-fossil');
  let c1Progress = 0;
  if (c1Done) {
    c1Progress = 1;
  } else if (Number.isFinite(bestFossilAltKm) && bestFossilAltKm > 0) {
    c1Progress = clamp(0.2 + (bestFossilAltKm / FOSSIL_TARGET_ALT_KM) * 0.78, 0.2, 0.99);
  } else if (ctx.showFossils) {
    c1Progress = 0.2;
  }
  const c1Reading = Number.isFinite(bestFossilAltKm)
    ? `Best: ${bestFossilAltKm >= 0 ? '+' : ''}${bestFossilAltKm.toFixed(2)} km`
    : ctx.showFossils
      ? 'Pins active · click peak'
      : 'Enable Fossil Sites';

  // 2. Drill Into an Active Magma Chamber
  const c2LiveDone =
    ctx.hasDrilledMagmaIntercept ||
    (ctx.drilledCore !== null && ctx.drilledCore.magmaInterceptDepthKm !== null);
  const c2Done = c2LiveDone || isSticky('drill-magma-chamber');
  const c2Progress = c2Done ? 1 : ctx.drilledCore !== null ? 0.45 : 0;
  const c2Reading =
    ctx.drilledCore && ctx.drilledCore.magmaInterceptDepthKm !== null
      ? `Magma @ ${ctx.drilledCore.magmaInterceptDepthKm.toFixed(1)} km`
      : c2Done
        ? 'Magma chamber intercepted'
        : ctx.drilledCore !== null
          ? 'Core dry · drill plume'
          : 'No borehole drilled';

  // 3. Measure a Steep > 30° Fold Limb via Dip/Strike Compass
  const liveFoldDip =
    ctx.measuredStructure &&
    ctx.measuredStructure.foldClass !== 'Horizontal Strata' &&
    Number.isFinite(ctx.measuredStructure.dipAngleDeg)
      ? ctx.measuredStructure.dipAngleDeg
      : 0;
  const bestFoldDip = Math.max(
    Number.isFinite(ctx.maxMeasuredFoldDipDeg) ? ctx.maxMeasuredFoldDipDeg : 0,
    liveFoldDip
  );
  const c3LiveDone = bestFoldDip > FOLD_TARGET_DIP_DEG;
  const c3Done = c3LiveDone || isSticky('steep-fold-limb');
  const c3Progress = c3Done ? 1 : clamp(bestFoldDip / FOLD_TARGET_DIP_DEG, 0, 0.99);
  const c3Reading =
    bestFoldDip > 0.5 ? `Peak Dip: ${bestFoldDip.toFixed(1)}°` : 'Hover folded ridge';

  // 4. Expose > 30% Continental Shelf via Ice-Age Eustasy
  const exposedShelfFraction = computeExposedShelfFraction(ctx.state, ctx.seaLevelMeters);
  const c4LiveDone = ctx.seaLevelMeters < 0 && exposedShelfFraction > SHELF_EXPOSURE_TARGET_FRAC;
  const c4Done = c4LiveDone || isSticky('ice-age-shelf-exposure');
  const c4Progress = c4Done
    ? 1
    : clamp(exposedShelfFraction / SHELF_EXPOSURE_TARGET_FRAC, 0, 0.99);
  const shelfPct = Math.round(exposedShelfFraction * 100);
  const c4Reading =
    ctx.seaLevelMeters < 0
      ? `Exposed: ${shelfPct}% (${Math.round(ctx.seaLevelMeters)} m)`
      : `Sea ${ctx.seaLevelMeters > 0 ? '+' : ''}${Math.round(ctx.seaLevelMeters)} m · 0%`;

  const items: ChallengeStatus[] = [
    { def: FIELD_CHALLENGES[0], completed: c1Done, progress: c1Progress, readingText: c1Reading },
    { def: FIELD_CHALLENGES[1], completed: c2Done, progress: c2Progress, readingText: c2Reading },
    { def: FIELD_CHALLENGES[2], completed: c3Done, progress: c3Progress, readingText: c3Reading },
    { def: FIELD_CHALLENGES[3], completed: c4Done, progress: c4Progress, readingText: c4Reading },
  ];

  const completedCount = items.reduce((acc, item) => acc + (item.completed ? 1 : 0), 0);
  const totalCount = items.length;
  const scorePct = Math.round((completedCount / totalCount) * 100);

  return {
    completedCount,
    totalCount,
    scorePct,
    allComplete: completedCount === totalCount,
    exposedShelfFraction,
    items,
  };
}
