import { AcousticSimulationResult, simulateRoomAcoustics } from './acoustics';
import { RoomConfig, getTreatments } from './geometry';
import { MATERIALS, MaterialId, SurfaceId } from './materials';
import { cloneRoomConfig } from './presets';

export type OptimizerGoalId = 'mastering' | 'chamber' | 'lecture';

export interface OptimizerGoalSpec {
  id: OptimizerGoalId;
  name: string;
  shortName: string;
  targetSummary: string;
  targetRt60: number;
  targetStiMin?: number;
}

export const OPTIMIZER_GOALS: Record<OptimizerGoalId, OptimizerGoalSpec> = {
  mastering: {
    id: 'mastering',
    name: 'Mastering Studio 0.30s',
    shortName: 'Studio 0.3s',
    targetSummary: 'RT60 ≈ 0.30s · Flat Bass · Low Comb Ripple',
    targetRt60: 0.3,
  },
  chamber: {
    id: 'chamber',
    name: 'Chamber Hall 1.40s',
    shortName: 'Chamber 1.4s',
    targetSummary: 'RT60 ≈ 1.40s · Warm Timber · Balanced C80',
    targetRt60: 1.4,
  },
  lecture: {
    id: 'lecture',
    name: 'Lecture Hall Max STI',
    shortName: 'Max STI',
    targetSummary: 'Maximize STI ≥ 0.75 · Clear Direct LOS',
    targetRt60: 0.5,
    targetStiMin: 0.75,
  },
};

export const OPTIMIZER_GOAL_LIST: OptimizerGoalSpec[] = [
  OPTIMIZER_GOALS.mastering,
  OPTIMIZER_GOALS.chamber,
  OPTIMIZER_GOALS.lecture,
];

export interface OptimizerStep {
  stepIndex: number;
  actionLabel: string;
  config: RoomConfig;
  loss: number;
  rt60Mid: number;
  sti: number;
  clarityC80: number;
  rippleDb: number;
}

export interface AutoOptimizerResult {
  goal: OptimizerGoalSpec;
  baseline: OptimizerStep;
  best: OptimizerStep;
  steps: OptimizerStep[];
  deltas: {
    deltaRt60: number;
    deltaSti: number;
    deltaC80: number;
    deltaRippleDb: number;
  };
  evaluations: number;
}

type BoundarySurface = Exclude<SurfaceId, 'baffle'>;

const TUNABLE_SURFACES: Array<{ id: BoundarySurface; label: string }> = [
  { id: 'ceiling', label: 'Ceiling' },
  { id: 'back', label: 'Rear Wall' },
  { id: 'left', label: 'Left Wall' },
  { id: 'right', label: 'Right Wall' },
  { id: 'front', label: 'Front Stage' },
  { id: 'floor', label: 'Floor' },
];

const CANDIDATE_MATERIALS: MaterialId[] = [
  'foam',
  'velvet',
  'oak',
  'glass',
  'concrete',
  'marble',
];

/**
 * Evaluate multi-objective acoustic loss (lower is better) for a given simulation result & target goal.
 */
export function evaluateAcousticObjective(
  sim: AcousticSimulationResult,
  goalId: OptimizerGoalId
): number {
  const m = sim.metrics;
  const rt = m.eyringRT60;
  const rtMid = m.eyringMid;
  const rtLow = 0.5 * (rt[0] + rt[1]);
  const rtHigh = 0.5 * (rt[4] + rt[5]);
  const bassRatio = rtLow / Math.max(0.08, rtMid);
  const rippleDb = sim.transferFunction.rippleDb;

  // Spectral decay variance across all 6 octave bands relative to mid-band RT60
  let spectralSpread = 0;
  for (let b = 0; b < 6; b++) {
    const rel = (rt[b] - rtMid) / Math.max(0.15, rtMid);
    spectralSpread += rel * rel;
  }
  spectralSpread = Math.sqrt(spectralSpread / 6);

  const occlusionPenalty = m.directOccluded ? 6.5 : 0;

  if (goalId === 'mastering') {
    const rtErr = Math.abs(rtMid - 0.3);
    const bassExcess = Math.max(0, bassRatio - 1.15);
    const trapBonus = m.treatments.cornerBassTraps ? -0.45 : 0;
    const qrdBonus = m.treatments.qrdDiffuser ? -0.22 : 0;
    const c80Reward = -0.04 * Math.max(-4, Math.min(18, m.clarityC80));
    return (
      rtErr * 16.0 +
      spectralSpread * 3.8 +
      bassExcess * 3.2 +
      rippleDb * 0.055 +
      c80Reward +
      trapBonus +
      qrdBonus +
      occlusionPenalty
    );
  }

  if (goalId === 'chamber') {
    const rtErr = Math.abs(rtMid - 1.4);
    const bassRatioErr = Math.abs(bassRatio - 1.08);
    const highRatioErr = Math.abs(rtHigh / Math.max(0.1, rtMid) - 0.85);
    const c80Err = Math.abs(m.clarityC80 - 2.0);
    const diffuseReward = -1.6 * Math.min(0.65, m.midHighScattering);
    const qrdBonus = m.treatments.qrdDiffuser ? -0.35 : 0;
    return (
      rtErr * 13.0 +
      bassRatioErr * 2.8 +
      highRatioErr * 1.6 +
      c80Err * 0.22 +
      rippleDb * 0.03 +
      diffuseReward +
      qrdBonus +
      occlusionPenalty * 0.6
    );
  }

  // 'lecture': Maximize Speech Transmission Index (STI) & Definition D50 with controlled reverberation
  const stiLoss = (1.0 - m.sti) * 32.0;
  const d50Loss = Math.max(0, 92 - m.definitionD50) * 0.045;
  const rtHighPenalty = Math.max(0, rtMid - 0.65) * 6.5;
  const rtLowPenalty = Math.max(0, 0.22 - rtMid) * 1.2;
  const bassMudPenalty = Math.max(0, bassRatio - 1.18) * 2.2;
  return (
    stiLoss +
    d50Loss +
    rtHighPenalty +
    rtLowPenalty +
    bassMudPenalty +
    rippleDb * 0.045 +
    occlusionPenalty * 1.4
  );
}

function fastSimulate(config: RoomConfig): AcousticSimulationResult {
  return simulateRoomAcoustics(config, {
    maxImageOrder: 2,
    stochasticRays: 14,
    includeAirAbsorption: true,
  });
}

function fullSimulate(config: RoomConfig): AcousticSimulationResult {
  return simulateRoomAcoustics(config, {
    maxImageOrder: 3,
    stochasticRays: 48,
    includeAirAbsorption: true,
  });
}

function makeStep(
  stepIndex: number,
  actionLabel: string,
  config: RoomConfig,
  sim: AcousticSimulationResult,
  goalId: OptimizerGoalId
): OptimizerStep {
  return {
    stepIndex,
    actionLabel,
    config: cloneRoomConfig(config),
    loss: evaluateAcousticObjective(sim, goalId),
    rt60Mid: sim.metrics.eyringMid,
    sti: sim.metrics.sti,
    clarityC80: sim.metrics.clarityC80,
    rippleDb: sim.transferFunction.rippleDb,
  };
}

/**
 * M21: Deterministic Multi-Objective Acoustic Treatment Auto-Optimizer.
 * Tunes wall materials, modular treatments (4x Corner Bass Traps, Ceiling Cloud, QRD N=7 Diffuser),
 * and interior baffle state/angle/material to converge toward the selected architectural target
 * while preserving the user's room dimensions and source/listener layout.
 */
export function runAcousticAutoOptimizer(
  initialConfig: RoomConfig,
  goalId: OptimizerGoalId
): AutoOptimizerResult {
  const goal = OPTIMIZER_GOALS[goalId];
  let evaluations = 0;

  const evalFast = (cfg: RoomConfig) => {
    evaluations++;
    const sim = fastSimulate(cfg);
    return { sim, loss: evaluateAcousticObjective(sim, goalId) };
  };

  let bestConfig = cloneRoomConfig(initialConfig);
  const baseFast = evalFast(bestConfig);
  let bestLoss = baseFast.loss;

  const steps: OptimizerStep[] = [
    makeStep(0, 'Baseline Room State', bestConfig, baseFast.sim, goalId),
  ];

  const recordStep = (label: string, cfg: RoomConfig, sim: AcousticSimulationResult, loss: number) => {
    bestConfig = cloneRoomConfig(cfg);
    bestLoss = loss;
    steps.push(makeStep(steps.length, label, bestConfig, sim, goalId));
  };

  // Phase 1: Modular Treatments (Corner Bass Traps, Ceiling Cloud, QRD N=7 Diffuser)
  const treatmentSteps: Array<{
    key: 'cornerBassTraps' | 'ceilingCloud' | 'qrdDiffuser';
    onLabel: string;
    offLabel: string;
  }> = [
    {
      key: 'cornerBassTraps',
      onLabel: '4× Bass Traps ON',
      offLabel: 'Bass Traps OFF',
    },
    {
      key: 'ceilingCloud',
      onLabel: 'Ceiling Cloud ON',
      offLabel: 'Ceiling Cloud OFF',
    },
    {
      key: 'qrdDiffuser',
      onLabel: 'QRD N=7 ON',
      offLabel: 'QRD N=7 OFF',
    },
  ];

  const optimizeTreatmentsPass = () => {
    for (const trSpec of treatmentSteps) {
      const currTr = getTreatments(bestConfig);
      const toggledVal = !currTr[trSpec.key];
      const cand = cloneRoomConfig(bestConfig);
      cand.treatments = { ...currTr, [trSpec.key]: toggledVal };
      const res = evalFast(cand);
      if (res.loss < bestLoss - 0.015) {
        recordStep(toggledVal ? trSpec.onLabel : trSpec.offLabel, cand, res.sim, res.loss);
      }
    }
  };

  optimizeTreatmentsPass();

  // Phase 2: Coordinate descent over the 6 boundary surfaces (up to 2 passes)
  for (let pass = 0; pass < 2; pass++) {
    let improvedInPass = false;
    for (const surf of TUNABLE_SURFACES) {
      const currentMat = bestConfig.materials[surf.id];
      let localBestMat: MaterialId = currentMat;
      let localBestLoss = bestLoss;
      let localBestSim: AcousticSimulationResult | null = null;

      for (const mat of CANDIDATE_MATERIALS) {
        if (mat === currentMat) continue;
        const cand = cloneRoomConfig(bestConfig);
        cand.materials[surf.id] = mat;
        const res = evalFast(cand);
        if (res.loss < localBestLoss - 0.02) {
          localBestLoss = res.loss;
          localBestMat = mat;
          localBestSim = res.sim;
        }
      }

      if (localBestMat !== currentMat && localBestSim) {
        const nextCfg = cloneRoomConfig(bestConfig);
        nextCfg.materials[surf.id] = localBestMat;
        recordStep(
          `${surf.label} → ${MATERIALS[localBestMat].shortName}`,
          nextCfg,
          localBestSim,
          localBestLoss
        );
        improvedInPass = true;
      }
    }
    if (!improvedInPass) break;
  }

  // Phase 3: Acoustic Baffle state, yaw angle & material tuning
  {
    let bestBaffleCfg: RoomConfig | null = null;
    let bestBaffleLoss = bestLoss;
    let bestBaffleSim: AcousticSimulationResult | null = null;
    let bestBaffleLabel = '';

    // Test disabling baffle (often relieves direct LOS occlusion for Lecture / Studio)
    if (bestConfig.baffle.enabled) {
      const candOff = cloneRoomConfig(bestConfig);
      candOff.baffle.enabled = false;
      const res = evalFast(candOff);
      if (res.loss < bestBaffleLoss - 0.02) {
        bestBaffleLoss = res.loss;
        bestBaffleCfg = candOff;
        bestBaffleSim = res.sim;
        bestBaffleLabel = 'Clear Baffle LOS';
      }
    }

    // Test angled diffusive/absorptive baffle placements
    const baffleAngles = [-42, -18, 0, 18, 42];
    const baffleMats: MaterialId[] =
      goalId === 'chamber' ? ['oak', 'velvet'] : ['foam', 'velvet', 'oak'];

    for (const mat of baffleMats) {
      for (const angleDeg of baffleAngles) {
        const cand = cloneRoomConfig(bestConfig);
        cand.baffle.enabled = true;
        cand.baffle.material = mat;
        cand.baffle.angleDeg = angleDeg;
        const res = evalFast(cand);
        if (res.loss < bestBaffleLoss - 0.03) {
          bestBaffleLoss = res.loss;
          bestBaffleCfg = cand;
          bestBaffleSim = res.sim;
          bestBaffleLabel = `Baffle ${angleDeg}° ${MATERIALS[mat].shortName}`;
        }
      }
    }

    if (bestBaffleCfg && bestBaffleSim) {
      recordStep(bestBaffleLabel, bestBaffleCfg, bestBaffleSim, bestBaffleLoss);
    }
  }

  // Phase 4: Final modular treatment re-check after wall materials & baffle have settled
  optimizeTreatmentsPass();

  // Phase 5: Silence excessive HVAC noise floor for speech clarity (Lecture) or studio reference (Mastering)
  if (goalId === 'lecture' || goalId === 'mastering') {
    const currNc = bestConfig.noiseCriterion ?? 'nc25';
    if (currNc !== 'nc15') {
      const cand = cloneRoomConfig(bestConfig);
      cand.noiseCriterion = 'nc15';
      const res = evalFast(cand);
      if (res.loss < bestLoss - 0.05) {
        recordStep('Silence HVAC Ducts → NC-15 Studio Quiet', cand, res.sim, res.loss);
      }
    }
  }

  // Compute exact full-precision baseline & final best metrics matching main UI diagnostics
  const baselineFullSim = fullSimulate(initialConfig);
  const bestFullSim = fullSimulate(bestConfig);
  const baseline = makeStep(0, 'Baseline Room State', initialConfig, baselineFullSim, goalId);
  const best = makeStep(
    steps.length - 1,
    steps.length > 1 ? steps[steps.length - 1].actionLabel : 'Already Optimal',
    bestConfig,
    bestFullSim,
    goalId
  );

  // Sync first and last step metrics with exact full simulation
  steps[0] = baseline;
  steps[steps.length - 1] = best;

  return {
    goal,
    baseline,
    best,
    steps,
    deltas: {
      deltaRt60: best.rt60Mid - baseline.rt60Mid,
      deltaSti: best.sti - baseline.sti,
      deltaC80: best.clarityC80 - baseline.clarityC80,
      deltaRippleDb: best.rippleDb - baseline.rippleDb,
    },
    evaluations,
  };
}
