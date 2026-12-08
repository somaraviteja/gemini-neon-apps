import { AcousticSimulationResult, FloorHeatmapMetric } from './acoustics';
import { RoomConfig, Vec3 } from './geometry';
import { ARCHITECTURAL_PRESETS, buildEnsembleSources, cloneRoomConfig } from './presets';
import { SoundSourceId } from '../audio/soundEngine';

export interface TourChapter {
  id: string;
  index: number;
  title: string;
  shortTitle: string;
  keyConcept: string;
  narration: string;
  presetId: string;
  recommendedSource: SoundSourceId;
  camera: {
    position: Vec3;
    target: Vec3;
  };
  viz: {
    diagTab: 'comb' | 'csd';
    floorHeatmap: boolean;
    floorHeatmapMetric?: FloorHeatmapMetric;
    eigenmodeHeatmap: boolean;
    rays: boolean;
    fdtdWave: boolean;
  };
  patchConfig?: (config: RoomConfig) => RoomConfig;
}

export const ACOUSTIC_TOUR_CHAPTERS: TourChapter[] = [
  {
    id: 'cathedral-reverb',
    index: 0,
    title: 'Gothic Cathedral Reverb',
    shortTitle: 'Cathedral',
    keyConcept: 'Low Absorption · 4.3s Eyring Decay',
    narration:
      'Polished marble arches absorb under 2% of sound energy per bounce, sustaining a soaring 4.3s reverberant tail across the Schroeder EDC.',
    presetId: 'gothic-cathedral',
    recommendedSource: 'cello',
    camera: {
      position: { x: 18.5, y: 14.0, z: 23.0 },
      target: { x: 0, y: 5.0, z: -1.5 },
    },
    viz: {
      diagTab: 'comb',
      floorHeatmap: false,
      eigenmodeHeatmap: true,
      rays: true,
      fdtdWave: false,
    },
  },
  {
    id: 'parabolic-focus',
    index: 1,
    title: 'Parabolic Whispering-Gallery Focusing',
    shortTitle: 'Whisper Dome',
    keyConcept: 'Concave Caustic · +Focus Gain',
    narration:
      'A concave marble paraboloid dome converges overhead specular reflections onto a conjugate acoustic caustic spot, amplifying whispers across the hall.',
    presetId: 'whispering-dome',
    recommendedSource: 'clap',
    camera: {
      position: { x: 13.8, y: 9.6, z: 14.2 },
      target: { x: 0.4, y: 3.4, z: 0.4 },
    },
    viz: {
      diagTab: 'comb',
      floorHeatmap: false,
      eigenmodeHeatmap: false,
      rays: true,
      fdtdWave: false,
    },
  },
  {
    id: 'comb-filtering',
    index: 2,
    title: 'Comb-Filter Interference',
    shortTitle: 'Comb H(f)',
    keyConcept: 'Phase Cancellation · Deep Spectral Notches',
    narration:
      'Rigid parallel concrete slabs create strong early reflections arriving milliseconds after the direct wave, carving deep comb-filter notches in H(f).',
    presetId: 'brutalist-gallery',
    recommendedSource: 'arpeggio',
    camera: {
      position: { x: 12.2, y: 6.4, z: 13.6 },
      target: { x: 0, y: 2.0, z: 0 },
    },
    viz: {
      diagTab: 'comb',
      floorHeatmap: false,
      eigenmodeHeatmap: false,
      rays: true,
      fdtdWave: false,
    },
    patchConfig: (cfg) => {
      const next = cloneRoomConfig(cfg);
      next.baffle.enabled = false;
      next.treatments = { cornerBassTraps: false, ceilingCloud: false, qrdDiffuser: false };
      return next;
    },
  },
  {
    id: 'qrd-taming',
    index: 3,
    title: 'QRD Flutter-Echo & Bass-Trap Taming',
    shortTitle: 'QRD + Traps',
    keyConcept: '7-Well Diffusion · Flattened CSD Ridges',
    narration:
      'Adding a rear-wall QRD N=7 diffuser scatters harsh flutter echoes while 4× corner bass traps flatten lingering low-frequency ridges in the 3D CSD waterfall.',
    presetId: 'brutalist-gallery',
    recommendedSource: 'rimshot',
    camera: {
      position: { x: 9.2, y: 5.5, z: -13.4 },
      target: { x: 0, y: 2.6, z: 4.5 },
    },
    viz: {
      diagTab: 'csd',
      floorHeatmap: false,
      eigenmodeHeatmap: false,
      rays: true,
      fdtdWave: false,
    },
    patchConfig: (cfg) => {
      const next = cloneRoomConfig(cfg);
      next.baffle.enabled = false;
      next.treatments = {
        cornerBassTraps: true,
        ceilingCloud: true,
        qrdDiffuser: true,
      };
      return next;
    },
  },
  {
    id: 'sti-clarity',
    index: 4,
    title: 'STI Speech Clarity & Noise Floor',
    shortTitle: 'STI Clarity',
    keyConcept: 'IEC 60268-16 · Excellent STI ≥ 0.75',
    narration:
      'Tight broadband absorption paired with a quiet NC-15 studio noise floor yields emerald-green Excellent speech intelligibility across the floor heatmap.',
    presetId: 'mastering-studio',
    recommendedSource: 'speech',
    camera: {
      position: { x: 7.4, y: 6.9, z: 8.4 },
      target: { x: 0, y: 1.2, z: -0.5 },
    },
    viz: {
      diagTab: 'csd',
      floorHeatmap: true,
      floorHeatmapMetric: 'sti',
      eigenmodeHeatmap: false,
      rays: true,
      fdtdWave: false,
    },
  },
];

export type ChallengeId = 'tame-cathedral' | 'excellent-sti' | 'focus-caustic';

export interface AcousticChallengeSpec {
  id: ChallengeId;
  title: string;
  shortTitle: string;
  objectiveText: string;
  hint: string;
  presetId: string;
  camera: {
    position: Vec3;
    target: Vec3;
  };
  buildInitialConfig: () => RoomConfig;
}

export interface ChallengeEvaluation {
  challengeId: ChallengeId;
  /** Live score from 0 to 100 */
  score: number;
  /** True when all target acoustic criteria are satisfied */
  passed: boolean;
  /** Concise live metric vs target readout */
  metricReadout: string;
  /** Contextual guidance for the user's current room state */
  feedback: string;
}

function getPresetConfig(presetId: string): RoomConfig {
  const found = ARCHITECTURAL_PRESETS.find((p) => p.id === presetId) ?? ARCHITECTURAL_PRESETS[0];
  const cfg = cloneRoomConfig(found.config);
  cfg.sources = buildEnsembleSources(cfg, 1);
  return cfg;
}

export const ACOUSTIC_CHALLENGES: AcousticChallengeSpec[] = [
  {
    id: 'tame-cathedral',
    title: 'Tame Cathedral RT60 < 1.2s',
    shortTitle: 'RT60 < 1.2s',
    objectiveText: 'Reduce Gothic Cathedral mid-band Eyring RT60 below 1.20s while keeping volume ≥ 1,500 m³.',
    hint: 'Add Velvet/Foam surfaces, Ceiling Cloud, and 4× Corner Bass Traps (or run Auto-Tune!).',
    presetId: 'gothic-cathedral',
    camera: {
      position: { x: 18.0, y: 13.5, z: 22.0 },
      target: { x: 0, y: 4.8, z: 0 },
    },
    buildInitialConfig: () => getPresetConfig('gothic-cathedral'),
  },
  {
    id: 'excellent-sti',
    title: 'Achieve Excellent Speech STI ≥ 0.75',
    shortTitle: 'STI ≥ 0.75',
    objectiveText: 'Reach STI ≥ 0.75 (Excellent) with unobstructed direct sightline in the Concrete Gallery.',
    hint: 'Clear or angle the occluding baffle, lower HVAC noise (NC-15/25), and absorb late reflections.',
    presetId: 'brutalist-gallery',
    camera: {
      position: { x: 12.6, y: 7.4, z: 14.0 },
      target: { x: 0, y: 2.0, z: 0 },
    },
    buildInitialConfig: () => {
      const cfg = getPresetConfig('brutalist-gallery');
      cfg.noiseCriterion = 'nc35';
      cfg.baffle.enabled = true;
      cfg.baffle.xNorm = 0.0;
      cfg.baffle.zNorm = 0.0;
      cfg.baffle.angleDeg = 0;
      cfg.baffle.widthFrac = 0.45;
      cfg.source = { x: -0.4, y: 1.8, z: -3.6 };
      cfg.listener = { x: 0.4, y: 1.65, z: 2.8 };
      cfg.sources = buildEnsembleSources(cfg, 1);
      return cfg;
    },
  },
  {
    id: 'focus-caustic',
    title: 'Focus a Parabolic Caustic',
    shortTitle: 'Caustic Focus',
    objectiveText: 'Switch ceiling to Parabolic Dome and align the Listener onto the focal spot for ≥ +4.0 dB gain.',
    hint: 'Enable Dome ceiling (Rise ≥ 2.5m), then drag the cyan Listener head into the glowing rose caustic!',
    presetId: 'whispering-dome',
    camera: {
      position: { x: 13.8, y: 9.8, z: 14.4 },
      target: { x: 0, y: 3.0, z: 0 },
    },
    buildInitialConfig: () => {
      const cfg = getPresetConfig('whispering-dome');
      cfg.ceilingStyle = 'flat';
      cfg.ceilingRise = 0;
      cfg.source = { x: -2.4, y: 1.74, z: -2.6 };
      cfg.listener = { x: 4.6, y: 1.74, z: 4.8 };
      cfg.sources = buildEnsembleSources(cfg, 1);
      return cfg;
    },
  },
];

/**
 * Build the room configuration for a specific Guided Tour chapter.
 */
export function buildTourChapterConfig(chapter: TourChapter): RoomConfig {
  const base = getPresetConfig(chapter.presetId);
  return chapter.patchConfig ? chapter.patchConfig(base) : base;
}

/**
 * Pure deterministic evaluator for M23 live-scored acoustic-tuning challenges.
 */
export function evaluateAcousticChallenge(
  challengeId: ChallengeId,
  config: RoomConfig,
  sim: AcousticSimulationResult
): ChallengeEvaluation {
  const m = sim.metrics;

  if (challengeId === 'tame-cathedral') {
    const rt = m.eyringMid;
    const volOk = m.volume >= 1500;
    const passed = rt < 1.2 && volOk;
    // Progress from 4.35s baseline down to 1.20s target
    const rawProgress = Math.max(0, Math.min(1, (4.35 - rt) / (4.35 - 1.2)));
    const score = passed
      ? 100
      : Math.round(rawProgress * (volOk ? 95 : 70));

    return {
      challengeId,
      score,
      passed,
      metricReadout: `RT60 ${rt.toFixed(2)}s / <1.20s · Vol ${Math.round(m.volume).toLocaleString()} m³`,
      feedback: passed
        ? 'Cathedral reverberation tamed while preserving monumental volume!'
        : !volOk
        ? 'Keep room volume ≥ 1,500 m³ — treat surfaces instead of shrinking the nave.'
        : 'Add Velvet/Foam panels, Ceiling Cloud, or Corner Bass Traps to drop RT60 below 1.20s.',
    };
  }

  if (challengeId === 'excellent-sti') {
    const sti = m.sti;
    const losClear = !m.directOccluded;
    const passed = sti >= 0.75 && losClear;
    // Baseline ~0.35 up to 0.75
    const rawProgress = Math.max(0, Math.min(1, (sti - 0.30) / (0.75 - 0.30)));
    const score = passed
      ? 100
      : Math.round(rawProgress * (losClear ? 95 : 80));

    return {
      challengeId,
      score,
      passed,
      metricReadout: `STI ${sti.toFixed(2)} (${m.stiRating}) / ≥0.75 · ${losClear ? 'LOS Clear' : 'Occluded'}`,
      feedback: passed
        ? 'Excellent speech intelligibility achieved with crystal-clear direct sightline!'
        : !losClear
        ? 'Direct path is blocked by the baffle — disable or move it out of the sightline.'
        : 'Add acoustic absorption/cloud and lower HVAC NC floor to boost STI ≥ 0.75.',
    };
  }

  // 'focus-caustic'
  const isDome = config.ceilingStyle === 'dome' && sim.domeCaustic.active;
  const gainDb = isDome ? sim.domeCaustic.focusingGainDb : 0;
  const passed = isDome && gainDb >= 4.0;
  let score = 0;
  if (isDome) {
    score = passed ? 100 : Math.min(96, Math.round(22 + (Math.min(4.0, gainDb) / 4.0) * 74));
  } else if (config.ceilingStyle === 'dome') {
    score = 12;
  }

  return {
    challengeId,
    score,
    passed,
    metricReadout: `Focus +${gainDb.toFixed(1)} dB / ≥+4.0 dB · ${isDome ? 'Dome Active' : 'Flat Ceiling'}`,
    feedback: passed
      ? `Parabolic caustic locked at +${gainDb.toFixed(1)} dB whispering-gallery focusing gain!`
      : !isDome
      ? 'Select Dome ceiling profile with Rise ≥ 2.5m to form an overhead parabolic caustic.'
      : `Move the cyan Listener head closer to the glowing rose focal spot (${sim.domeCaustic.listenerFocalDistM.toFixed(1)}m away).`,
  };
}
