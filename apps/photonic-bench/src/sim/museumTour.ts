/**
 * Photonic Bench — Guided Cinema Lens Museum Tour (M27)
 *
 * A 5-chapter narrated optical-history exhibit walking viewers through 150+ years
 * of lens design — from Fraunhofer's color-corrected doublet and Petzval's 1840
 * portrait lens to H.D. Taylor's 1893 Cooke Triplet, 1950s Anamorphic CinemaScope,
 * and modern Gradient-Index (GRIN) + Diffractive Optical Element (DOE) hybrids.
 */

import type { Camera3DState } from '../render/barrel3dRenderer';
import type { SensorSceneId } from '../render/sensorRenderer';

export type TourDiagnosticsTab = 'core' | 'aberrations' | 'wavefront' | 'focus-ifg';
export type TourViewMode = '2d' | '3d';

export interface MuseumTourChapter {
  readonly id: string;
  readonly index: number;
  readonly era: string;
  readonly title: string;
  readonly badge: string;
  readonly narration: string;
  readonly presetId: string;
  readonly viewMode: TourViewMode;
  readonly diagTab: TourDiagnosticsTab;
  readonly sceneId: SensorSceneId;
  readonly polarizationEnabled: boolean;
  readonly showGhosts: boolean;
  readonly ifgTiltX?: number;
  readonly camera3D?: Camera3DState;
  readonly durationSec: number;
}

export const MUSEUM_TOUR_CHAPTERS: readonly MuseumTourChapter[] = [
  {
    id: 'cooke-1893',
    index: 1,
    era: '1893 · H.D. Taylor',
    title: '1893 Cooke Triplet',
    badge: 'Seidel Balanced',
    narration:
      'Just three air-spaced crown–flint–crown elements gave Harold Dennis Taylor enough degrees of freedom to cancel all five primary Seidel aberrations simultaneously—becoming the blueprint for modern cinema primes.',
    presetId: 'cooke-triplet',
    viewMode: '2d',
    diagTab: 'core',
    sceneId: 'city-bokeh',
    polarizationEnabled: false,
    showGhosts: true,
    durationSec: 9.0,
  },
  {
    id: 'petzval-1840',
    index: 2,
    era: '1840 · Joseph Petzval',
    title: '1840 Petzval Swirl Portrait',
    badge: '3D Cutaway · f/1.8',
    narration:
      'The first mathematically computed camera lens slashed portrait exposures 16×. Explore the 3D barrel cutaway and ray fans showing its luminous center framed by curved-field sagittal swirl bokeh.',
    presetId: 'petzval-swirl',
    viewMode: '3d',
    diagTab: 'aberrations',
    sceneId: 'city-bokeh',
    polarizationEnabled: false,
    showGhosts: true,
    camera3D: { yaw: -0.46, pitch: 0.24, zoom: 1.04 },
    durationSec: 9.5,
  },
  {
    id: 'fraunhofer-achromat',
    index: 3,
    era: '1817 · J. von Fraunhofer',
    title: 'Fraunhofer Achromatic Doublet',
    badge: 'APO · Live IFG 2×',
    narration:
      'Pairing low-dispersion CaF₂ fluorite crown (Vd 95) with dense N-SF11 flint (Vd 26) locks red and blue onto one focal plane. Watch the live He-Ne Twyman-Green interferogram fringes sweep across the wavefront.',
    presetId: 'achromatic-doublet',
    viewMode: '2d',
    diagTab: 'focus-ifg',
    sceneId: 'resolution-target',
    polarizationEnabled: false,
    showGhosts: false,
    ifgTiltX: 4.0,
    durationSec: 9.5,
  },
  {
    id: 'anamorphic-1950s',
    index: 4,
    era: '1953 · CinemaScope',
    title: '1950s Anamorphic Cinema',
    badge: 'Pol & Stress · 2×',
    narration:
      'Front cylindrical lenses squeeze a 2.39:1 widescreen field onto 35 mm film—producing iconic oval bokeh, horizontal blue-coating flare streaks, and vivid photoelastic stress-birefringence fringes under polarized light.',
    presetId: 'anamorphic-cinema',
    viewMode: '2d',
    diagTab: 'wavefront',
    sceneId: 'filament-stars',
    polarizationEnabled: true,
    showGhosts: true,
    durationSec: 9.5,
  },
  {
    id: 'grin-doe-modern',
    index: 5,
    era: '2000s · Hybrid Photonics',
    title: 'Modern GRIN·DOE Hybrid',
    badge: '3D · RK4 + DOE',
    narration:
      'Radial gradient-index (GRIN) glass bends rays along smooth sinusoidal eikonal paths with flat faces, while a micro-relief Fresnel DOE (Abbe Vd = −3.45) cancels dispersion in a compact hybrid objective.',
    presetId: 'grin-doe-lab',
    viewMode: '3d',
    diagTab: 'focus-ifg',
    sceneId: 'resolution-target',
    polarizationEnabled: false,
    showGhosts: true,
    ifgTiltX: 5.0,
    camera3D: { yaw: 0.42, pitch: 0.27, zoom: 1.02 },
    durationSec: 10.0,
  },
];

export interface MuseumTourState {
  active: boolean;
  chapterIndex: number;
  playing: boolean;
  elapsedSec: number;
}

export function createInitialTourState(): MuseumTourState {
  return {
    active: false,
    chapterIndex: 0,
    playing: true,
    elapsedSec: 0,
  };
}

export function normalizeChapterIndex(index: number): number {
  const n = MUSEUM_TOUR_CHAPTERS.length;
  if (!Number.isFinite(index) || n === 0) return 0;
  return ((Math.trunc(index) % n) + n) % n;
}

export function getCurrentTourChapter(tour: MuseumTourState): MuseumTourChapter {
  return MUSEUM_TOUR_CHAPTERS[normalizeChapterIndex(tour.chapterIndex)];
}

export function startMuseumTour(startIndex = 0): MuseumTourState {
  return {
    active: true,
    chapterIndex: normalizeChapterIndex(startIndex),
    playing: true,
    elapsedSec: 0,
  };
}

export function nextTourChapter(tour: MuseumTourState): MuseumTourState {
  return {
    ...tour,
    active: true,
    chapterIndex: normalizeChapterIndex(tour.chapterIndex + 1),
    elapsedSec: 0,
  };
}

export function prevTourChapter(tour: MuseumTourState): MuseumTourState {
  return {
    ...tour,
    active: true,
    chapterIndex: normalizeChapterIndex(tour.chapterIndex - 1),
    elapsedSec: 0,
  };
}

export function toggleTourPlaying(tour: MuseumTourState): MuseumTourState {
  return {
    ...tour,
    playing: !tour.playing,
  };
}

export function exitMuseumTour(tour: MuseumTourState): MuseumTourState {
  return {
    ...tour,
    active: false,
    playing: false,
    elapsedSec: 0,
  };
}

export function stepMuseumTour(
  tour: MuseumTourState,
  dtSec: number
): { state: MuseumTourState; chapterChanged: boolean; progress: number } {
  const chapter = getCurrentTourChapter(tour);
  const dur = Math.max(1.0, chapter.durationSec);
  if (!tour.active || !tour.playing) {
    return {
      state: tour,
      chapterChanged: false,
      progress: Math.min(1, Math.max(0, tour.elapsedSec / dur)),
    };
  }

  const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(1.0, dtSec)) : 0;
  const nextElapsed = tour.elapsedSec + safeDt;
  if (nextElapsed >= dur) {
    const advanced = nextTourChapter(tour);
    return {
      state: advanced,
      chapterChanged: true,
      progress: 0,
    };
  }

  return {
    state: { ...tour, elapsedSec: nextElapsed },
    chapterChanged: false,
    progress: Math.min(1, Math.max(0, nextElapsed / dur)),
  };
}
