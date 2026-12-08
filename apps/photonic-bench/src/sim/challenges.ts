/**
 * Photonic Bench — Guided Optical Physics Challenges & Interactive Lab Notebooks (M19)
 *
 * Evaluates four real-physics optical engineering challenges directly from live ray tracing,
 * paraxial ABCD dispersion, M16 multi-bounce coating flare synthesis, and M18 thermal drift:
 *   1. Tame Chromatic Aberration (LCA < 35 µm)
 *   2. Eliminate Cinema Flare (BBAR vs Uncoated, Glare < 2.5%)
 *   3. Athermalize Across -20°C..+60°C (Net Thermal Drift < 25 µm)
 *   4. Total Internal Reflection Prism Trap (>= 3 TIR rays inside a prism)
 */

import { synthesizeLensFlare } from './flare';
import { BenchTraceOutput, OpticalMetrics, OpticalSystem } from './optics';
import { cloneSystem, OPTICAL_PRESETS } from './presets';

export type ChallengeId =
  | 'tame-chromatic'
  | 'eliminate-flare'
  | 'athermalize-barrel'
  | 'tir-prism-trap';

export interface ChallengeMeta {
  id: ChallengeId;
  index: number;
  title: string;
  shortTitle: string;
  goalLabel: string;
  hint: string;
}

export interface ChallengeEvaluation extends ChallengeMeta {
  /** Completion progress percentage [0..100] */
  progress: number;
  /** Compact live physics telemetry readout */
  readout: string;
  /** True when physical engineering goal is met */
  passed: boolean;
}

export const CHALLENGE_LIST: ChallengeMeta[] = [
  {
    id: 'tame-chromatic',
    index: 1,
    title: 'Tame Chromatic Aberration',
    shortTitle: 'LCA < 35\u00A0µm',
    goalLabel: 'Longitudinal axial color |LCA| <\u00A035\u00A0µm on a focusing lens',
    hint: 'Pair low-dispersion CaF₂ Fluorite with dense flint (Achromat preset), or add a negative-dispersion Fresnel DOE (Vd = -3.45) to cancel axial color.',
  },
  {
    id: 'eliminate-flare',
    index: 2,
    title: 'Eliminate Cinema Flare',
    shortTitle: 'BBAR Glare < 0.5%',
    goalLabel: 'Suppress multi-bounce veiling glare <\u00A00.5% across ≥\u00A02 elements (Ghosts ON)',
    hint: 'Select any element, set Thin-Film Coating Stack to "3-Layer Broadband AR (BBAR)", and click "Apply All" with Ghosts enabled.',
  },
  {
    id: 'athermalize-barrel',
    index: 3,
    title: 'Athermalize -20°C..+60°C',
    shortTitle: 'Drift < 25\u00A0µm',
    goalLabel: 'Hold -20°C..+60°C net thermal defocus under\u00A025\u00A0µm',
    hint: 'In Thermal Drift, switch Barrel Material from Aluminum (23 ppm/K) to Titanium (8.6 ppm/K) or Invar (1.2 ppm/K) to cancel flange CTE shift.',
  },
  {
    id: 'tir-prism-trap',
    index: 4,
    title: 'TIR Prism Light Trap',
    shortTitle: '≥ 3 TIR Rays',
    goalLabel: 'Trap ≥ 3 spectral rays via Total Internal Reflection inside a prism',
    hint: 'Add or load a prism, switch glass to Optical Diamond (θc = 24.4°) or N-SF11, and rotate the prism or sweep source angle past θc.',
  },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Evaluates all 4 real-physics optical engineering challenges against the active bench state.
 */
export function evaluateChallenges(
  system: OpticalSystem,
  metrics: OpticalMetrics,
  trace: BenchTraceOutput
): ChallengeEvaluation[] {
  const results: ChallengeEvaluation[] = [];

  // 1. Tame Chromatic Aberration (|LCA| < 35 µm on a valid focusing lens)
  {
    const meta = CHALLENGE_LIST[0];
    const hasFocusingOptic =
      system.elements.some((e) => e.kind !== 'prism') &&
      Number.isFinite(metrics.eflMm) &&
      Math.abs(metrics.eflMm) > 10 &&
      Math.abs(metrics.eflMm) < 500;
    const lcaUm = Math.abs(metrics.lcaMm) * 1000;
    const passed = hasFocusingOptic && lcaUm < 35;

    let progress = 0;
    if (hasFocusingOptic) {
      if (passed) {
        progress = 100;
      } else {
        // Smooth logarithmic progress from 1500 µm -> 35 µm
        const logScore =
          (Math.log10(1500) - Math.log10(Math.max(35, lcaUm))) /
          (Math.log10(1500) - Math.log10(35));
        progress = Math.round(clamp(logScore * 96, 4, 96));
      }
    }

    const readout = hasFocusingOptic
      ? `|LCA| = ${lcaUm < 1000 ? `${lcaUm.toFixed(0)}\u00A0µm` : `${(lcaUm / 1000).toFixed(2)}\u00A0mm`} · <\u00A035\u00A0µm`
      : 'Needs focusing lens (EFL > 10 mm)';
    results.push({ ...meta, progress, readout, passed });
  }

  // 2. Eliminate Cinema Flare (BBAR vs Uncoated: veilingGlareIndex < 0.5% with >= 2 elements & Ghosts ON)
  {
    const meta = CHALLENGE_LIST[1];
    const flare = synthesizeLensFlare(system);
    const hasMultiElement = flare.surfaceCount >= 4;
    const glarePct = flare.veilingGlareIndex * 100;
    const ghostsOn = system.showGhosts;
    const passed = hasMultiElement && ghostsOn && flare.veilingGlareIndex < 0.005;

    let progress = 0;
    if (!hasMultiElement) {
      progress = 10;
    } else if (!ghostsOn) {
      progress = 20;
    } else if (passed) {
      progress = 100;
    } else {
      // Smooth logarithmic progress from 30% (Uncoated) -> 1.3% (MgF2) -> 0.5% (BBAR)
      const logScore =
        (Math.log10(30) - Math.log10(Math.max(0.5, glarePct))) /
        (Math.log10(30) - Math.log10(0.5));
      progress = Math.round(clamp(logScore * 95, 6, 95));
    }

    const readout = !hasMultiElement
      ? 'Needs ≥ 2 optical elements'
      : !ghostsOn
        ? 'Enable Ghosts toggle in top bar'
        : `Glare ${glarePct.toFixed(2)}% (${flare.pairCount}p) · <\u00A00.5%`;
    results.push({ ...meta, progress, readout, passed });
  }

  // 3. Athermalize Across -20°C..+60°C (fullRangeDriftUm < 25 µm on valid focusing system)
  {
    const meta = CHALLENGE_LIST[2];
    const td = metrics.thermalDrift;
    const validFocus = td.valid && Math.abs(metrics.eflMm) > 10;
    const driftUm = td.fullRangeDriftUm;
    const passed = validFocus && driftUm < 25;

    let progress = 0;
    if (validFocus) {
      if (passed) {
        progress = 100;
      } else {
        const frac = (120 - driftUm) / (120 - 25);
        progress = Math.round(clamp(frac * 95, 5, 95));
      }
    }

    const matShort =
      td.barrelMaterial === 'aluminum'
        ? 'Al'
        : td.barrelMaterial === 'titanium'
          ? 'Ti'
          : 'Invar';
    const readout = validFocus
      ? `Δ = ${driftUm.toFixed(1)}\u00A0µm (${matShort}) · Target <\u00A025\u00A0µm`
      : 'Needs focusing lens for thermal BFL drift';
    results.push({ ...meta, progress, readout, passed });
  }

  // 4. Total Internal Reflection Prism Trap (>= 3 traced rays undergoing TIR inside a prism)
  {
    const meta = CHALLENGE_LIST[3];
    const hasPrism = system.elements.some((e) => e.kind === 'prism');
    let tirRays = 0;
    let totalTirBounces = 0;
    for (const r of trace.rays) {
      if (r.tirCount > 0) {
        tirRays++;
        totalTirBounces += r.tirCount;
      }
    }
    const passed = hasPrism && tirRays >= 3;

    let progress = 0;
    if (hasPrism) {
      progress = passed ? 100 : Math.round(25 + clamp(tirRays / 3, 0, 1) * 70);
    }

    const readout = !hasPrism
      ? 'Add a prism or click "Load Lab"'
      : `TIR rays: ${tirRays} (${totalTirBounces} bounces) · Target ≥ 3`;
    results.push({ ...meta, progress, readout, passed });
  }

  return results;
}

/**
 * Generates an unsolved starting optical bench configuration tailored for each challenge
 * so users can interactively engineer the physical solution from scratch.
 */
export function createChallengeStarterSystem(id: ChallengeId): OpticalSystem {
  if (id === 'tame-chromatic') {
    // High-dispersion N-SF11 singlet with strong axial color (LCA >> 35 µm)
    return {
      id: 'lab-chromatic-starter',
      name: 'Lab 1: Chromatic Aberration Bench',
      subtitle: 'High-dispersion N-SF11 singlet — replace/pair glasses or add a Fresnel DOE to drive |LCA| < 35 µm',
      elements: [
        {
          id: 'lab1-l1',
          kind: 'lens',
          name: 'L1 Uncorrected Flint',
          z: -12,
          thickness: 8.0,
          apertureRadius: 20,
          front: { radiusY: 56, conic: 0 },
          back: { radiusY: -120, conic: 0 },
          glass: 'N-SF11',
          coatingPreset: 'bbar-3layer',
          coatingIndex: 1.38,
          coatingThicknessNm: 99.6,
        },
      ],
      aperture: { enabled: true, z: -20, radius: 14, outerRadius: 25, blades: 10 },
      sensorZ: 46,
      sensorHalfHeight: 24,
      sourceZ: -74,
      sourceMode: 'collimated',
      sourceAngleDeg: 0,
      beamHalfHeight: 13.5,
      rayCount: 15,
      wavelengthCount: 9,
      showGhosts: false,
      viewRangeZ: [-80, 74],
      defaultScene: 'resolution-target',
      thermal: { temperatureC: 20, barrelMaterial: 'invar' },
    };
  }

  if (id === 'eliminate-flare') {
    // Uncoated Cooke Triplet with strong cinema veiling glare & double-reflection ghost polygons
    const cooke = cloneSystem(OPTICAL_PRESETS[0].create());
    cooke.id = 'lab-flare-starter';
    cooke.name = 'Lab 2: Uncoated Cinema Flare Bench';
    cooke.subtitle =
      'Bare uncoated glass creates 15 ghost pairs — apply 3-Layer BBAR coating to all elements';
    cooke.showGhosts = true;
    cooke.sourceAngleDeg = 12;
    for (const el of cooke.elements) {
      el.coatingPreset = 'uncoated';
      el.coatingThicknessNm = 0;
    }
    return cooke;
  }

  if (id === 'athermalize-barrel') {
    // Cooke Triplet baked at +60°C inside an Aluminum (23 ppm/K) barrel with severe flange drift
    const cooke = cloneSystem(OPTICAL_PRESETS[0].create());
    cooke.id = 'lab-thermal-starter';
    cooke.name = 'Lab 3: Thermal Drift Chamber (+60°C Al)';
    cooke.subtitle =
      'Aluminum 23 ppm/K barrel expands away from focus — athermalize with Titanium or Invar';
    cooke.defaultScene = 'resolution-target';
    cooke.thermal = { temperatureC: 60, barrelMaterial: 'aluminum' };
    return cooke;
  }

  // Challenge 4: TIR Prism Trap starter (N-BK7 prism at non-TIR grazing angle -> switch to Diamond / rotate!)
  const prismSys = cloneSystem(OPTICAL_PRESETS.find((p) => p.id === 'sf11-prism-caustics')!.create());
  prismSys.id = 'lab-tir-starter';
  prismSys.name = 'Lab 4: Prism TIR Trap Chamber';
  prismSys.subtitle =
    'Low-index prism transmits straight through — switch to Diamond or rotate past critical angle θc';
  prismSys.sourceAngleDeg = 8;
  const p0 = prismSys.elements[0];
  if (p0 && p0.kind === 'prism') {
    p0.glass = 'N-BK7';
    p0.angleDeg = 90;
  }
  return prismSys;
}
