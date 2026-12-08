/**
 * Photonic Bench — Damped Least Squares (Levenberg-Marquardt) Lens Auto-Optimizer (M11)
 *
 * Tunes spherical/aspheric surface curvatures and sensor plane position to minimize
 * polychromatic RMS spot radius + Longitudinal Chromatic Aberration (LCA) while
 * maintaining target effective focal length and physically realizable lens clearances.
 */

import {
  computeParaxialABCD,
  LensElement,
  OpticalSystem,
  traceRayNonSequential,
} from './optics';

export interface OptimizationState {
  iteration: number;
  maxIterations: number;
  damping: number;
  initialMerit: number;
  currentMerit: number;
  initialRmsMm: number;
  currentRmsMm: number;
  targetEflMm: number;
  converged: boolean;
}

interface OptVariable {
  kind: 'front-curv' | 'back-curv' | 'sensor-z';
  lensIndex: number;
  min: number;
  max: number;
  step: number;
}

function getLensElements(system: OpticalSystem): LensElement[] {
  return system.elements.filter((e): e is LensElement => e.kind === 'lens');
}

function curvFromRadius(r: number): number {
  return !Number.isFinite(r) || Math.abs(r) > 1e5 ? 0 : 1 / r;
}

function radiusFromCurv(c: number): number {
  return Math.abs(c) < 1e-4 ? 1e7 : 1 / c;
}

function collectVariables(system: OpticalSystem): OptVariable[] {
  const vars: OptVariable[] = [];
  const lenses = getLensElements(system);
  for (let i = 0; i < lenses.length; i++) {
    const lens = lenses[i];
    // Preserve cylindrical/anamorphic elements' squeeze geometry; optimize spherical surfaces
    const isCyl =
      (lens.front.radiusX !== undefined && lens.front.radiusX !== lens.front.radiusY) ||
      (lens.back.radiusX !== undefined && lens.back.radiusX !== lens.back.radiusY);
    if (isCyl) continue;

    // Limit max curvature so surfaces stay physically realizable relative to aperture
    const maxC = Math.min(0.048, 0.72 / Math.max(8, lens.apertureRadius));
    vars.push({ kind: 'front-curv', lensIndex: i, min: -maxC, max: maxC, step: 2.5e-4 });
    vars.push({ kind: 'back-curv', lensIndex: i, min: -maxC, max: maxC, step: 2.5e-4 });
  }
  vars.push({ kind: 'sensor-z', lensIndex: -1, min: 14, max: 115, step: 0.08 });
  return vars;
}

function readVarVector(system: OpticalSystem, vars: OptVariable[]): number[] {
  const lenses = getLensElements(system);
  return vars.map((v) => {
    if (v.kind === 'sensor-z') return system.sensorZ;
    const lens = lenses[v.lensIndex];
    return v.kind === 'front-curv'
      ? curvFromRadius(lens.front.radiusY)
      : curvFromRadius(lens.back.radiusY);
  });
}

function applyVarVector(system: OpticalSystem, vars: OptVariable[], vec: number[]): void {
  const lenses = getLensElements(system);
  for (let i = 0; i < vars.length; i++) {
    const v = vars[i];
    const clamped = Math.min(v.max, Math.max(v.min, vec[i]));
    if (v.kind === 'sensor-z') {
      system.sensorZ = clamped;
    } else {
      const lens = lenses[v.lensIndex];
      if (v.kind === 'front-curv') {
        lens.front.radiusY = radiusFromCurv(clamped);
      } else {
        lens.back.radiusY = radiusFromCurv(clamped);
      }
    }
  }
}

/**
 * Evaluates the optical residual vector for Damped Least Squares optimization:
 * - Polychromatic transverse ray errors across pupil heights & 3 wavelengths (460, 550, 645 nm)
 * - Longitudinal Chromatic Aberration (F-C focus shift)
 * - Soft EFL anchor preserving the lens's intended focal length class
 */
export function evaluateMeritResiduals(
  system: OpticalSystem,
  targetEflMm: number
): { residuals: number[]; merit: number; rmsMm: number } {
  const wavelengths = [460, 550, 645];
  const pupilFracs = [0.22, 0.45, 0.68, 0.88];
  const maxH = system.aperture.enabled
    ? Math.min(system.beamHalfHeight, system.aperture.radius * 0.94)
    : system.beamHalfHeight * 0.9;

  const residuals: number[] = [];
  let sqSum = 0;
  let hitCount = 0;

  for (const wl of wavelengths) {
    const wlWeight = wl === 550 ? 1.35 : 1.0;
    for (const pf of pupilFracs) {
      const y0 = pf * maxH;
      const traced = traceRayNonSequential(
        system,
        { x: 0, y: y0, z: system.sourceZ },
        { x: 0, y: 0, z: 1 },
        wl,
        { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
      );
      if (traced.sensorHit) {
        const err = traced.sensorHit.y;
        residuals.push(err * wlWeight);
        sqSum += err * err;
        hitCount++;
      } else {
        // Penalty for rays missing or clipping
        residuals.push(8.0 * wlWeight);
        sqSum += 64.0;
        hitCount++;
      }
    }
  }

  // Paraxial focal & LCA terms
  const parD = computeParaxialABCD(system, 587.56);
  const parF = computeParaxialABCD(system, 486.13);
  const parC = computeParaxialABCD(system, 656.27);

  if (parF.valid && parC.valid) {
    const lca = parC.focalPlaneZ - parF.focalPlaneZ;
    residuals.push(lca * 0.35);
  } else {
    residuals.push(5.0);
  }

  if (parD.valid && Math.abs(targetEflMm) > 5) {
    const eflErr = (parD.efl - targetEflMm) / Math.max(20, Math.abs(targetEflMm));
    residuals.push(eflErr * 2.2);
  } else if (Math.abs(targetEflMm) > 5) {
    residuals.push(6.0);
  }

  let merit = 0;
  for (const r of residuals) merit += r * r;
  const rmsMm = hitCount > 0 ? Math.sqrt(sqSum / hitCount) : 9.9;
  return { residuals, merit, rmsMm };
}

/**
 * Solves dense linear system A * x = b via Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > pivotVal) {
        pivotVal = v;
        pivotRow = r;
      }
    }
    if (pivotVal < 1e-14) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      if (Math.abs(factor) < 1e-16) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * x[j];
    }
    x[i] = sum / M[i][i];
  }
  return x;
}

/**
 * Initializes a Damped Least Squares optimization session for the active optical system.
 */
export function createOptimizerSession(
  system: OpticalSystem,
  maxIterations = 24
): OptimizationState | null {
  const lenses = getLensElements(system);
  if (lenses.length === 0) return null;

  const parD = computeParaxialABCD(system, 587.56);
  const targetEflMm =
    parD.valid && Math.abs(parD.efl) > 12 && Math.abs(parD.efl) < 350 ? parD.efl : 60;

  const eval0 = evaluateMeritResiduals(system, targetEflMm);
  return {
    iteration: 0,
    maxIterations,
    damping: 0.08,
    initialMerit: eval0.merit,
    currentMerit: eval0.merit,
    initialRmsMm: eval0.rmsMm,
    currentRmsMm: eval0.rmsMm,
    targetEflMm,
    converged: false,
  };
}

/**
 * Performs one Levenberg-Marquardt Damped Least Squares iteration in place on `system`.
 * Designed to be called either once per animation frame (for live animated convergence!)
 * or synchronously in a tight loop for automated testing.
 */
export function stepDampedLeastSquares(
  system: OpticalSystem,
  optState: OptimizationState
): OptimizationState {
  if (optState.converged || optState.iteration >= optState.maxIterations) {
    return { ...optState, converged: true };
  }

  const vars = collectVariables(system);
  if (vars.length === 0) {
    return { ...optState, converged: true };
  }

  const x0 = readVarVector(system, vars);
  const base = evaluateMeritResiduals(system, optState.targetEflMm);
  const m = base.residuals.length;
  const n = vars.length;

  // Build finite-difference Jacobian J (m x n)
  const J: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    const xPert = [...x0];
    const h = vars[j].step;
    xPert[j] = Math.min(vars[j].max, Math.max(vars[j].min, x0[j] + h));
    const actualH = xPert[j] - x0[j];
    if (Math.abs(actualH) < 1e-12) continue;

    applyVarVector(system, vars, xPert);
    const pert = evaluateMeritResiduals(system, optState.targetEflMm);
    for (let i = 0; i < m; i++) {
      J[i][j] = (pert.residuals[i] - base.residuals[i]) / actualH;
    }
  }
  // Restore baseline before trial steps
  applyVarVector(system, vars, x0);

  // Normal equations: (J^T J + lambda * diag(J^T J)) * dx = -J^T r
  const JTJ: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const negJTr: number[] = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    let g = 0;
    for (let k = 0; k < m; k++) g += J[k][i] * base.residuals[k];
    negJTr[i] = -g;
    for (let j = i; j < n; j++) {
      let s = 0;
      for (let k = 0; k < m; k++) s += J[k][i] * J[k][j];
      JTJ[i][j] = s;
      JTJ[j][i] = s;
    }
  }

  let lambda = optState.damping;
  let accepted = false;
  let nextMerit = base.merit;
  let nextRms = base.rmsMm;

  // Backtracking damping search (up to 5 tries)
  for (let attempt = 0; attempt < 5; attempt++) {
    const A = JTJ.map((row, i) =>
      row.map((val, j) => (i === j ? val + lambda * Math.max(val, 1e-4) + 1e-6 : val))
    );
    const dx = solveLinearSystem(A, negJTr);
    if (!dx) {
      lambda *= 4;
      continue;
    }

    // Limit maximum single-frame step for smooth visual animation and stability
    const xTrial = x0.map((v, j) => {
      const maxDelta = vars[j].kind === 'sensor-z' ? 4.5 : 0.0045;
      const stepClamped = Math.max(-maxDelta, Math.min(maxDelta, dx[j]));
      return Math.min(vars[j].max, Math.max(vars[j].min, v + stepClamped));
    });

    applyVarVector(system, vars, xTrial);
    const trial = evaluateMeritResiduals(system, optState.targetEflMm);

    if (trial.merit < base.merit * 0.9995) {
      nextMerit = trial.merit;
      nextRms = trial.rmsMm;
      lambda = Math.max(1e-4, lambda * 0.55);
      accepted = true;
      break;
    } else {
      applyVarVector(system, vars, x0);
      lambda = Math.min(1e4, lambda * 3.2);
    }
  }

  const nextIter = optState.iteration + 1;
  const relGain = (base.merit - nextMerit) / Math.max(1e-9, base.merit);
  const converged = !accepted || nextIter >= optState.maxIterations || (relGain < 1e-4 && nextRms < 0.12);

  return {
    ...optState,
    iteration: nextIter,
    damping: lambda,
    currentMerit: nextMerit,
    currentRmsMm: nextRms,
    converged,
  };
}
