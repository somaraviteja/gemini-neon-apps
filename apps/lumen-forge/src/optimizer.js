/**
 * LumenForge — Automatic Damped Least-Squares (DLS / Levenberg-Marquardt) Lens Optimizer (M12)
 *
 * Zemax-style multi-surface optical optimizer solving the weighted damped normal equations:
 *   (J^T W J + λ · diag(J^T W J)) Δp = -J^T W r
 * via exact Cholesky decomposition (with partial-pivoting Gaussian elimination fallback)
 * and adaptive Levenberg-Marquardt damping λ.
 *
 * Configurable Merit Function combines:
 * - Polychromatic on-axis (0°) and off-axis (7°, 12°) transverse ray aberrations (F, d, C lines)
 * - 3D sagittal skew-ray astigmatic residuals for off-axis field flatness
 * - Longitudinal Chromatic Aberration (Fraunhofer F–C paraxial focal shift)
 * - Effective Focal Length (EFL) target preservation
 * - Center/edge glass thickness and physical air-gap clearance constraints (zero element overlap)
 * - Optional Total Track Length (TTL) compactness target
 *
 * Optimizable Variables:
 * - Surface curvatures c = 1/R across lenses and cemented doublets (smooth through plano c = 0)
 * - Inter-element air spacings (axial positions)
 * - CMOS sensor axial focus plane (sensorX)
 * - Optional even-order asphere parameters (conic k & 4th-order A4)
 */

import { FRAUNHOFER } from './sellmeier.js';
import {
  surfaceSag,
  safeHalfAperture,
  normalizeAsphere,
} from './raytracer.js';
import { computeParaxialABCD } from './sensor.js';
import {
  compileOpticalSystem3D,
  traceSingleRay3D,
  findChiefRayAim,
} from './skew-raytracer.js';

const DLS_PLANO_R_LIMIT = 1e5;
const DLS_MIN_CURV_FOR_RADIUS = 1e-4;

export const DLS_PRESETS = {
  achromat: {
    id: 'achromat',
    name: 'Spot + Color (Achromat)',
    shortName: 'Spot + Color',
    description: 'Balances on-axis & 7° polychromatic sharpness with Fraunhofer F–C chromatic cancellation.',
    fields: [
      { angleDeg: 0, weight: 1.0, sagittalWeight: 0.0 },
      { angleDeg: 7, weight: 0.55, sagittalWeight: 0.25 },
    ],
    weights: {
      spot: 1.0,
      lca: 2.2,
      efl: 8.0,
      compact: 0.0,
      constraint: 35.0,
    },
  },
  'wide-field': {
    id: 'wide-field',
    name: 'Wide-Field Sharpness',
    shortName: 'Wide-Field',
    description: 'Minimizes off-axis coma, field curvature, and sagittal/tangential astigmatism across 0°–12°.',
    fields: [
      { angleDeg: 0, weight: 0.72, sagittalWeight: 0.0 },
      { angleDeg: 7, weight: 0.92, sagittalWeight: 0.85 },
      { angleDeg: 12, weight: 0.75, sagittalWeight: 0.80 },
    ],
    weights: {
      spot: 1.0,
      lca: 1.1,
      efl: 8.0,
      compact: 0.0,
      constraint: 35.0,
    },
  },
  'ultra-compact': {
    id: 'ultra-compact',
    name: 'Ultra-Compact',
    shortName: 'Ultra-Compact',
    description: 'Shortens total track length (TTL) while preserving target EFL, spot sharpness, and clearances.',
    fields: [
      { angleDeg: 0, weight: 1.0, sagittalWeight: 0.0 },
      { angleDeg: 7, weight: 0.48, sagittalWeight: 0.22 },
    ],
    weights: {
      spot: 0.95,
      lca: 1.1,
      efl: 9.0,
      compact: 0.42,
      constraint: 40.0,
    },
  },
};

function dlsDeepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function dlsRadiusToCurvature(r) {
  if (!r || !Number.isFinite(r) || Math.abs(r) >= DLS_PLANO_R_LIMIT) return 0;
  return 1 / r;
}

function dlsCurvatureToRadius(c) {
  if (!Number.isFinite(c) || Math.abs(c) < DLS_MIN_CURV_FOR_RADIUS) return 0;
  return 1 / c;
}

/**
 * Solve symmetric positive-definite linear system A * x = b using exact Cholesky decomposition (L L^T),
 * with automatic fallback to Gaussian elimination with partial pivoting for near-singular matrices.
 *
 * @param {number[][]} A - n x n matrix
 * @param {number[]} b - length n right-hand side vector
 * @returns {{ x: number[], method: 'cholesky' | 'gaussian' } | null}
 */
export function solveDampedNormalEquations(A, b) {
  const n = b.length;
  if (n === 0) return { x: [], method: 'cholesky' };

  // 1. Attempt exact Cholesky decomposition A = L * L^T
  const L = Array.from({ length: n }, () => new Float64Array(n));
  let choleskyOk = true;

  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i][j];
      for (let k = 0; k < j; k++) {
        sum -= L[i][k] * L[j][k];
      }
      if (i === j) {
        if (!Number.isFinite(sum) || sum <= 1e-13) {
          choleskyOk = false;
          break;
        }
        L[i][j] = Math.sqrt(sum);
      } else {
        L[i][j] = sum / L[j][j];
      }
    }
    if (!choleskyOk) break;
  }

  if (choleskyOk) {
    // Forward substitution: L * y = b
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sum = b[i];
      for (let k = 0; k < i; k++) sum -= L[i][k] * y[k];
      y[i] = sum / L[i][i];
    }
    // Back substitution: L^T * x = y
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let sum = y[i];
      for (let k = i + 1; k < n; k++) sum -= L[k][i] * x[k];
      x[i] = sum / L[i][i];
      if (!Number.isFinite(x[i])) {
        choleskyOk = false;
        break;
      }
    }
    if (choleskyOk) {
      return { x, method: 'cholesky' };
    }
  }

  // 2. Fallback: Gaussian elimination with partial pivoting
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > maxVal) {
        maxVal = Math.abs(M[r][col]);
        pivotRow = r;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < 1e-14) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const piv = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / piv;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }

  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) sum -= M[i][j] * x[j];
    x[i] = sum / M[i][i];
    if (!Number.isFinite(x[i])) return null;
  }
  return { x, method: 'gaussian' };
}

/**
 * Evaluate exact center/edge glass thickness, inter-element air-gap clearances,
 * back-focal clearance, total track length (TTL), and surface conic domain safety.
 *
 * @param {Array} elements - Optical system elements
 * @param {number} sensorX - CMOS sensor axial coordinate (mm)
 * @param {Object} limits - Optional clearance targets
 */
export function evaluatePhysicalConstraints(elements, sensorX, limits = {}) {
  const minEdgeTarget = limits.minEdgeThickness ?? 1.0;
  const minAirGapTarget = limits.minAirGap ?? 0.9;
  const minBflTarget = limits.minBflClearance ?? 2.0;
  const orderedIds = limits.orderedAxialIds || null;

  const axial = elements.filter(
    (e) => e.enabled !== false && (e.type === 'lens' || e.type === 'doublet' || e.type === 'aperture')
  );

  // Preserve original left-to-right element order if supplied, so element swaps are detected as negative gaps!
  if (orderedIds && orderedIds.length > 0) {
    const rank = new Map(orderedIds.map((id, idx) => [id, idx]));
    axial.sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  } else {
    axial.sort((a, b) => (a.x ?? 0) - (b.x ?? 0));
  }

  const radialFracs = [0, 0.5, 0.8, 0.98];
  const violations = [];

  let minEdgeThickness = Infinity;
  let minAirGap = Infinity;
  let bflClearance = Infinity;
  let minDomainMargin = Infinity;
  let firstFrontX = Infinity;
  let lastRearX = -Infinity;

  const profileOf = (el) => {
    const reqH = (el.diameter || 30) * 0.5;
    if (el.type === 'lens') {
      const t = Math.max(0.8, el.thickness ?? 6);
      const xv1 = el.x - t * 0.5;
      const xv2 = el.x + t * 0.5;
      const k1 = el.k1 || 0;
      const k2 = el.k2 || 0;
      const a1 = normalizeAsphere(el.asph1);
      const a2 = normalizeAsphere(el.asph2);
      return {
        reqH,
        frontAt: (r) => xv1 + surfaceSag(el.r1, r, k1, a1),
        rearAt: (r) => xv2 + surfaceSag(el.r2, r, k2, a2),
        frontVertex: xv1,
        rearVertex: xv2,
      };
    }
    if (el.type === 'doublet') {
      const t1 = Math.max(0.8, el.t1 ?? 6);
      const t2 = Math.max(0.8, el.t2 ?? 3.5);
      const totalT = t1 + t2;
      const xv1 = el.x - totalT * 0.5;
      const xv2 = xv1 + t1;
      const xv3 = xv2 + t2;
      const k1 = el.k1 || 0;
      const k2 = el.k2 || 0;
      const k3 = el.k3 || 0;
      const a1 = normalizeAsphere(el.asph1);
      const a2 = normalizeAsphere(el.asph2);
      const a3 = normalizeAsphere(el.asph3);
      return {
        reqH,
        frontAt: (r) => xv1 + surfaceSag(el.r1, r, k1, a1),
        midAt: (r) => xv2 + surfaceSag(el.r2, r, k2, a2),
        rearAt: (r) => xv3 + surfaceSag(el.r3, r, k3, a3),
        frontVertex: xv1,
        rearVertex: xv3,
      };
    }
    // aperture stop
    return {
      reqH,
      frontAt: () => el.x,
      rearAt: () => el.x,
      frontVertex: el.x,
      rearVertex: el.x,
    };
  };

  const profiles = axial.map((el) => ({ el, prof: profileOf(el) }));

  // 1. Per-element thickness & conic domain safety
  for (const { el, prof } of profiles) {
    if (el.type === 'lens' || el.type === 'doublet') {
      firstFrontX = Math.min(firstFrontX, prof.frontVertex);
      lastRearX = Math.max(lastRearX, prof.rearVertex);

      const checkDomain = (rVal, kVal) => {
        const c = dlsRadiusToCurvature(rVal);
        const factor = 1 + (kVal || 0);
        if (factor > 0 && c !== 0) {
          const margin = 1 - factor * c * c * prof.reqH * prof.reqH;
          if (margin < minDomainMargin) minDomainMargin = margin;
          if (margin < 0.14) {
            violations.push({ kind: 'domain', amount: (0.14 - margin) * 12 });
          }
        }
      };

      if (el.type === 'lens') {
        checkDomain(el.r1, el.k1);
        checkDomain(el.r2, el.k2);
        let elMinT = Infinity;
        for (const f of radialFracs) {
          const r = f * prof.reqH;
          const th = prof.rearAt(r) - prof.frontAt(r);
          if (th < elMinT) elMinT = th;
        }
        if (elMinT < minEdgeThickness) minEdgeThickness = elMinT;
        if (elMinT < minEdgeTarget) {
          violations.push({ kind: 'edge', elementId: el.id, amount: minEdgeTarget - elMinT });
        }
      } else {
        checkDomain(el.r1, el.k1);
        checkDomain(el.r2, el.k2);
        checkDomain(el.r3, el.k3);
        let minT1 = Infinity;
        let minT2 = Infinity;
        for (const f of radialFracs) {
          const r = f * prof.reqH;
          const th1 = prof.midAt(r) - prof.frontAt(r);
          const th2 = prof.rearAt(r) - prof.midAt(r);
          if (th1 < minT1) minT1 = th1;
          if (th2 < minT2) minT2 = th2;
        }
        const elMinT = Math.min(minT1, minT2);
        if (elMinT < minEdgeThickness) minEdgeThickness = elMinT;
        if (minT1 < minEdgeTarget) {
          violations.push({ kind: 'edge', elementId: el.id, amount: minEdgeTarget - minT1 });
        }
        if (minT2 < minEdgeTarget) {
          violations.push({ kind: 'edge', elementId: el.id, amount: minEdgeTarget - minT2 });
        }
      }
    }
  }

  // 2. Inter-element air-gap clearance between consecutive axial elements
  for (let i = 0; i < profiles.length - 1; i++) {
    const left = profiles[i];
    const right = profiles[i + 1];
    const pairH = Math.min(left.prof.reqH, right.prof.reqH);
    let pairMinGap = Infinity;
    for (const f of radialFracs) {
      const r = f * pairH;
      const gap = right.prof.frontAt(r) - left.prof.rearAt(r);
      if (gap < pairMinGap) pairMinGap = gap;
    }
    if (pairMinGap < minAirGap) minAirGap = pairMinGap;
    if (pairMinGap < minAirGapTarget) {
      violations.push({
        kind: 'gap',
        leftId: left.el.id,
        rightId: right.el.id,
        amount: minAirGapTarget - pairMinGap,
      });
    }
  }

  // 3. Back-focal clearance between last axial element and CMOS sensor
  if (profiles.length > 0 && Number.isFinite(sensorX)) {
    const last = profiles[profiles.length - 1];
    let minBfl = Infinity;
    for (const f of radialFracs) {
      const r = f * last.prof.reqH;
      const g = sensorX - last.prof.rearAt(r);
      if (g < minBfl) minBfl = g;
    }
    bflClearance = minBfl;
    if (minBfl < minBflTarget) {
      violations.push({ kind: 'bfl', amount: minBflTarget - minBfl });
    }
  }

  const totalTrackMm =
    Number.isFinite(firstFrontX) && Number.isFinite(sensorX)
      ? Math.max(0, sensorX - firstFrontX)
      : 0;

  // Hard physical feasibility (strictly non-overlapping elements and positive glass thickness)
  const hardEdgeMin = Math.min(0.45, minEdgeTarget * 0.5);
  const hardGapMin = Math.min(0.30, minAirGapTarget * 0.45);
  const hardBflMin = Math.min(0.8, minBflTarget * 0.4);

  const hasHardViolation =
    minEdgeThickness < hardEdgeMin ||
    minAirGap < hardGapMin ||
    bflClearance < hardBflMin ||
    minDomainMargin < 0.04;

  const totalViolation = violations.reduce((acc, v) => acc + v.amount, 0);

  return {
    minEdgeThickness: Number.isFinite(minEdgeThickness) ? minEdgeThickness : 10,
    minAirGap: Number.isFinite(minAirGap) ? minAirGap : 10,
    bflClearance: Number.isFinite(bflClearance) ? bflClearance : 10,
    minDomainMargin: Number.isFinite(minDomainMargin) ? minDomainMargin : 1,
    firstFrontX,
    lastRearX,
    totalTrackMm,
    violations,
    totalViolation,
    hasHardViolation,
    feasible: !hasHardViolation,
  };
}

/**
 * Build the normalized optimization variable descriptors for the current optical system.
 */
function buildVariableDescriptors(elements, sensorX, options = {}) {
  const optimizeCurvatures = options.optimizeCurvatures !== false;
  const optimizeSpacings = options.optimizeSpacings !== false;
  const optimizeSensor = options.optimizeSensor !== false;
  const optimizeAspheres = Boolean(options.optimizeAspheres);

  const axial = elements
    .filter((e) => e.enabled !== false && (e.type === 'lens' || e.type === 'doublet' || e.type === 'aperture'))
    .sort((a, b) => (a.x ?? 0) - (b.x ?? 0));

  const lensEls = axial.filter((e) => e.type === 'lens' || e.type === 'doublet');
  const vars = [];

  const maxCurvFor = (diam, kVal = 0) => {
    const h = Math.max(5, (diam || 30) * 0.5);
    const kp1 = Math.max(0.15, 1 + (kVal || 0));
    return Math.min(0.088, 0.88 / (h * Math.sqrt(kp1)));
  };

  // 1. Surface curvatures c = 1/R (continuous & linear through plano c = 0!)
  if (optimizeCurvatures) {
    for (const el of lensEls) {
      if (el.type === 'lens') {
        const cMax1 = maxCurvFor(el.diameter, el.k1);
        const cMax2 = maxCurvFor(el.diameter, el.k2);
        vars.push({
          kind: 'curv',
          elementId: el.id,
          prop: 'r1',
          scale: 0.01,
          min: -cMax1 / 0.01,
          max: cMax1 / 0.01,
          maxStep: 1.25,
          fdStep: 1e-3,
        });
        vars.push({
          kind: 'curv',
          elementId: el.id,
          prop: 'r2',
          scale: 0.01,
          min: -cMax2 / 0.01,
          max: cMax2 / 0.01,
          maxStep: 1.25,
          fdStep: 1e-3,
        });
      } else if (el.type === 'doublet') {
        const cMax1 = maxCurvFor(el.diameter, el.k1);
        const cMax2 = maxCurvFor(el.diameter, el.k2);
        const cMax3 = maxCurvFor(el.diameter, el.k3);
        vars.push({
          kind: 'curv',
          elementId: el.id,
          prop: 'r1',
          scale: 0.01,
          min: -cMax1 / 0.01,
          max: cMax1 / 0.01,
          maxStep: 1.25,
          fdStep: 1e-3,
        });
        vars.push({
          kind: 'curv',
          elementId: el.id,
          prop: 'r2',
          scale: 0.01,
          min: -cMax2 / 0.01,
          max: cMax2 / 0.01,
          maxStep: 1.25,
          fdStep: 1e-3,
        });
        vars.push({
          kind: 'curv',
          elementId: el.id,
          prop: 'r3',
          scale: 0.01,
          min: -cMax3 / 0.01,
          max: cMax3 / 0.01,
          maxStep: 1.25,
          fdStep: 1e-3,
        });
      }
    }
  }

  // 2. Inter-element air spacings (optimize lens/doublet positions; anchor first element to prevent rigid shift)
  if (optimizeSpacings && lensEls.length >= 2) {
    const firstX = axial[0].x ?? 10;
    for (let i = 1; i < lensEls.length; i++) {
      const el = lensEls[i];
      vars.push({
        kind: 'posX',
        elementId: el.id,
        scale: 10.0,
        min: (firstX + 2.0) / 10.0,
        max: 215 / 10.0,
        maxStep: 0.9, // max 9 mm shift per single LM step for smooth morphing
        fdStep: 2e-3,
      });
    }
  }

  // Record fractional placement of any aperture stop sitting between two lens/doublet elements
  const interiorStops = [];
  for (let i = 0; i < axial.length; i++) {
    if (axial[i].type !== 'aperture') continue;
    let leftLens = null;
    let rightLens = null;
    for (let l = i - 1; l >= 0; l--) {
      if (axial[l].type === 'lens' || axial[l].type === 'doublet') {
        leftLens = axial[l];
        break;
      }
    }
    for (let r = i + 1; r < axial.length; r++) {
      if (axial[r].type === 'lens' || axial[r].type === 'doublet') {
        rightLens = axial[r];
        break;
      }
    }
    if (leftLens && rightLens && rightLens.x > leftLens.x + 1e-3) {
      interiorStops.push({
        stopId: axial[i].id,
        leftId: leftLens.id,
        rightId: rightLens.id,
        frac: (axial[i].x - leftLens.x) / (rightLens.x - leftLens.x),
      });
    }
  }

  // 3. Optional even-order asphere variables (k & A4 on active aspheric surfaces or front/rear collectors)
  if (optimizeAspheres && lensEls.length > 0) {
    const addAsphereOn = (el, surfIdx) => {
      const kKey = surfIdx === 1 ? 'k1' : surfIdx === 2 ? 'k2' : 'k3';
      const aKey = surfIdx === 1 ? 'asph1' : surfIdx === 2 ? 'asph2' : 'asph3';
      const rVal = surfIdx === 1 ? el.r1 : surfIdx === 2 ? el.r2 : el.r3;
      const h = Math.max(6, (el.diameter || 32) * 0.5);
      const a4Scale = 1 / Math.pow(h, 4);
      if (rVal && Math.abs(rVal) < DLS_PLANO_R_LIMIT) {
        vars.push({
          kind: 'conic',
          elementId: el.id,
          prop: kKey,
          scale: 1.0,
          min: -3.2,
          max: 1.6,
          maxStep: 0.65,
          fdStep: 2e-3,
        });
      }
      vars.push({
        kind: 'a4',
        elementId: el.id,
        prop: aKey,
        scale: a4Scale,
        min: -12.0,
        max: 12.0,
        maxStep: 0.9,
        fdStep: 2e-3,
      });
    };

    let addedAny = false;
    for (const el of lensEls) {
      const hasS1 = Math.abs(el.k1 || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph1));
      const hasS2 = el.type === 'lens' && (Math.abs(el.k2 || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph2)));
      const hasS3 = el.type === 'doublet' && (Math.abs(el.k3 || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph3)));
      if (hasS1) { addAsphereOn(el, 1); addedAny = true; }
      if (hasS2) { addAsphereOn(el, 2); addedAny = true; }
      if (hasS3) { addAsphereOn(el, 3); addedAny = true; }
    }
    if (!addedAny) {
      // Default: enable asphere on the front element S1 (and rear element rear surface if multi-element)
      addAsphereOn(lensEls[0], 1);
      if (lensEls.length >= 2) {
        const last = lensEls[lensEls.length - 1];
        addAsphereOn(last, last.type === 'doublet' ? 3 : 2);
      }
    }
  }

  // 4. CMOS sensor axial focus plane
  if (optimizeSensor && Number.isFinite(sensorX)) {
    vars.push({
      kind: 'sensorX',
      scale: 10.0,
      min: 12 / 10.0,
      max: 270 / 10.0,
      maxStep: 1.8, // up to 18 mm focus pull per step
      fdStep: 1e-3,
    });
  }

  return {
    vars,
    orderedAxialIds: axial.map((e) => e.id),
    interiorStops,
    lensCount: lensEls.length,
  };
}

function packParameters(elements, sensorX, vars) {
  const byId = new Map(elements.map((e) => [e.id, e]));
  return vars.map((v) => {
    if (v.kind === 'sensorX') return sensorX / v.scale;
    const el = byId.get(v.elementId);
    if (!el) return 0;
    if (v.kind === 'curv') return dlsRadiusToCurvature(el[v.prop]) / v.scale;
    if (v.kind === 'posX') return (el.x ?? 0) / v.scale;
    if (v.kind === 'conic') return (el[v.prop] || 0) / v.scale;
    if (v.kind === 'a4') return ((el[v.prop] && el[v.prop].a4) || 0) / v.scale;
    return 0;
  });
}

function unpackParameters(baseElements, p, vars, interiorStops = []) {
  const cloned = dlsDeepClone(baseElements);
  const byId = new Map(cloned.map((e) => [e.id, e]));
  let outSensorX = null;

  for (let j = 0; j < vars.length; j++) {
    const v = vars[j];
    const clamped = Math.max(v.min, Math.min(v.max, p[j]));
    if (v.kind === 'sensorX') {
      outSensorX = clamped * v.scale;
      continue;
    }
    const el = byId.get(v.elementId);
    if (!el) continue;
    if (v.kind === 'curv') {
      const c = clamped * v.scale;
      el[v.prop] = dlsCurvatureToRadius(c);
    } else if (v.kind === 'posX') {
      el.x = clamped * v.scale;
    } else if (v.kind === 'conic') {
      const kv = clamped * v.scale;
      el[v.prop] = Math.abs(kv) < 1e-6 ? 0 : kv;
    } else if (v.kind === 'a4') {
      const a4v = clamped * v.scale;
      if (!el[v.prop] || typeof el[v.prop] !== 'object') {
        el[v.prop] = { a4: 0, a6: 0, a8: 0, a10: 0 };
      }
      el[v.prop].a4 = Math.abs(a4v) < 1e-18 ? 0 : a4v;
    }
  }

  // Maintain fractional placement of interior aperture stops between adjacent lenses
  for (const st of interiorStops) {
    const stopEl = byId.get(st.stopId);
    const leftEl = byId.get(st.leftId);
    const rightEl = byId.get(st.rightId);
    if (stopEl && leftEl && rightEl) {
      stopEl.x = leftEl.x + st.frac * (rightEl.x - leftEl.x);
    }
  }

  return { elements: cloned, sensorX: outSensorX };
}

/**
 * Build fixed pupil ray slots for each configured field so the merit residual vector
 * maintains constant dimension and the optimizer cannot cheat by vignetting outer rays.
 */
function buildMeritRayPlan(elements, sensorX, source, presetCfg) {
  const surfaces3D = compileOpticalSystem3D(elements, { polygonalIris: false });
  const wavelengths = [
    { wl: FRAUNHOFER.F, weight: 0.85 },
    { wl: FRAUNHOFER.d, weight: 1.0 },
    { wl: FRAUNHOFER.C, weight: 0.85 },
  ];

  const fieldPlans = [];

  for (const fld of presetCfg.fields) {
    const angleDeg = fld.angleDeg;
    const aim = findChiefRayAim(elements, surfaces3D, angleDeg, source, FRAUNHOFER.d);
    const theta = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);

    const candMeridional = angleDeg === 0
      ? [0.16, 0.36, 0.56, 0.74, 0.90]
      : [-0.74, -0.44, -0.18, 0.0, 0.18, 0.44, 0.74];

    const passingU = [];
    for (const u of candMeridional) {
      const py = u * aim.pupilRadius;
      const ox = aim.startX - py * dy;
      const oy = aim.chiefY0 + py * dx;
      const res = traceSingleRay3D(
        { ox, oy, oz: 0, dx, dy, dz: 0, wavelength: FRAUNHOFER.d, intensity: 1.0 },
        surfaces3D,
        { sensorX, sensorHalfHeight: 140, maxBounces: 18 }
      );
      if (!res.vignetted && res.sensorHit) {
        passingU.push(u);
      }
    }

    // Fallback to safe inner fan if extreme angle was heavily vignetted
    const finalU = passingU.length >= 3
      ? passingU
      : (angleDeg === 0 ? [0.18, 0.40, 0.62] : [-0.36, 0.0, 0.36]);

    const passingV = [];
    if (fld.sagittalWeight > 0) {
      for (const v of [0.38, 0.68]) {
        const pz = v * aim.pupilRadius;
        const res = traceSingleRay3D(
          { ox: aim.startX, oy: aim.chiefY0, oz: pz, dx, dy, dz: 0, wavelength: FRAUNHOFER.d, intensity: 1.0 },
          surfaces3D,
          { sensorX, sensorHalfHeight: 140, maxBounces: 18 }
        );
        if (!res.vignetted && res.sensorHit) {
          passingV.push(v);
        }
      }
    }

    fieldPlans.push({
      angleDeg,
      fieldWeight: fld.weight,
      sagittalWeight: fld.sagittalWeight,
      meridionalU: finalU,
      sagittalV: passingV,
      wavelengths,
    });
  }

  return fieldPlans;
}

/**
 * Evaluate the full Zemax-style optical merit function M(p) = sum(w_i * r_i^2),
 * returning both the exact weighted residual vector for Jacobian construction
 * and rich physical optical telemetry (on-axis/off-axis RMS spot, LCA, EFL, clearances).
 */
export function evaluateOpticalMerit(elements, sensorX, context) {
  const {
    source,
    beamHeight,
    targetEfl,
    targetTrackMm,
    presetCfg,
    fieldPlans,
    constraintLimits,
  } = context;

  const wCfg = presetCfg.weights;
  const residuals = [];
  const weights = [];

  const pushRes = (val, w) => {
    residuals.push(val);
    weights.push(w);
  };

  // 1. Paraxial ABCD analysis at Fraunhofer d, F, C lines
  const pD = computeParaxialABCD(elements, FRAUNHOFER.d, beamHeight);
  const pF = computeParaxialABCD(elements, FRAUNHOFER.F, beamHeight);
  const pC = computeParaxialABCD(elements, FRAUNHOFER.C, beamHeight);

  const eflValid = pD.valid && Number.isFinite(pD.efl) && Math.abs(pD.efl) < 2000 && Math.abs(pD.efl) > 2;
  if (!eflValid) {
    return { valid: false, merit: Infinity, reason: 'Invalid paraxial EFL' };
  }

  const eflMm = pD.efl;
  const lcaMm =
    pF.valid && pC.valid && Number.isFinite(pF.focalX) && Number.isFinite(pC.focalX)
      ? Math.max(-35, Math.min(35, pC.focalX - pF.focalX))
      : 0;

  // 2. Physical glass thickness, air-gap & BFL clearances
  const phys = evaluatePhysicalConstraints(elements, sensorX, constraintLimits);

  // 3. Exact 3D polychromatic ray tracing across configured fields
  const surfaces3D = compileOpticalSystem3D(elements, { polygonalIris: false });

  let totalRays = 0;
  let failedRays = 0;
  let rmsOnAxisMm = 0;
  let rmsOffAxisMm = 0;
  let offAxisCount = 0;
  let sumAllFieldSq = 0;
  let sumAllFieldW = 0;
  const fieldRms = {};

  for (const plan of fieldPlans) {
    const theta = (plan.angleDeg * Math.PI) / 180;
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);
    const aim = findChiefRayAim(elements, surfaces3D, plan.angleDeg, source, FRAUNHOFER.d);

    const hits = [];
    const rawSlotResults = [];

    for (let wi = 0; wi < plan.wavelengths.length; wi++) {
      const { wl, weight: wlW } = plan.wavelengths[wi];
      for (let ui = 0; ui < plan.meridionalU.length; ui++) {
        const u = plan.meridionalU[ui];
        totalRays++;
        const py = u * aim.pupilRadius;
        const ox = aim.startX - py * dy;
        const oy = aim.chiefY0 + py * dx;

        const res = traceSingleRay3D(
          { ox, oy, oz: 0, dx, dy, dz: 0, wavelength: wl, intensity: 1.0 },
          surfaces3D,
          { sensorX, sensorHalfHeight: 160, ignoreStops: true, maxBounces: 18 }
        );

        const zoneW = plan.angleDeg === 0 ? Math.max(0.35, Math.sqrt(Math.abs(u))) : 1.0;
        const rayW = wlW * zoneW;

        if (!res.vignetted && res.sensorHit && Number.isFinite(res.sensorHit.y)) {
          hits.push({ y: res.sensorHit.y, w: rayW });
          rawSlotResults.push({ ok: true, y: res.sensorHit.y, w: rayW });
        } else {
          failedRays++;
          rawSlotResults.push({ ok: false, y: 0, w: rayW });
        }
      }
    }

    // Reference image height for this field: 0 on-axis, weighted polychromatic centroid off-axis
    let refY = 0;
    if (plan.angleDeg !== 0 && hits.length > 0) {
      let sw = 0;
      let sy = 0;
      for (const h of hits) {
        sw += h.w;
        sy += h.w * h.y;
      }
      refY = sw > 0 ? sy / sw : 0;
    }

    let fieldSq = 0;
    let fieldW = 0;
    const normFactor = Math.max(1, rawSlotResults.reduce((s, r) => s + r.w, 0));

    for (const slot of rawSlotResults) {
      const err = slot.ok ? (slot.y - refY) : 9.0; // Heavy penalty prevents cheating by vignetting
      const slotWeight = (wCfg.spot * plan.fieldWeight * slot.w) / normFactor;
      pushRes(err, slotWeight);
      if (slot.ok) {
        fieldSq += slot.w * err * err;
        fieldW += slot.w;
      }
    }

    // Off-axis sagittal skew rays (capture sagittal focus & astigmatism directly)
    let sagSq = 0;
    let sagW = 0;
    if (plan.sagittalV.length > 0 && plan.sagittalWeight > 0) {
      const sagNorm = plan.sagittalV.length;
      for (const v of plan.sagittalV) {
        totalRays++;
        const pz = v * aim.pupilRadius;
        const res = traceSingleRay3D(
          { ox: aim.startX, oy: aim.chiefY0, oz: pz, dx, dy, dz: 0, wavelength: FRAUNHOFER.d, intensity: 1.0 },
          surfaces3D,
          { sensorX, sensorHalfHeight: 160, ignoreStops: true, maxBounces: 18 }
        );
        const ok = !res.vignetted && res.sensorHit && Number.isFinite(res.sensorHit.z);
        if (!ok) failedRays++;
        const zErr = ok ? res.sensorHit.z : 9.0;
        const sw = (wCfg.spot * plan.sagittalWeight) / sagNorm;
        pushRes(zErr, sw);
        if (ok) {
          sagSq += zErr * zErr;
          sagW += 1;
        }
      }
    }

    const totalFieldW = fieldW + sagW;
    const fRms = totalFieldW > 0 ? Math.sqrt((fieldSq + sagSq) / totalFieldW) : 9.0;
    fieldRms[plan.angleDeg] = fRms;
    sumAllFieldSq += plan.fieldWeight * fRms * fRms;
    sumAllFieldW += plan.fieldWeight;

    if (plan.angleDeg === 0) {
      rmsOnAxisMm = fRms;
    } else {
      rmsOffAxisMm += fRms;
      offAxisCount++;
    }
  }

  // Reject candidates where too many rays failed/TIR'd
  if (totalRays > 0 && failedRays / totalRays > 0.38) {
    return { valid: false, merit: Infinity, reason: 'Excessive ray vignetting/TIR' };
  }

  if (offAxisCount > 0) rmsOffAxisMm /= offAxisCount;
  const rmsCombinedMm = sumAllFieldW > 0 ? Math.sqrt(sumAllFieldSq / sumAllFieldW) : rmsOnAxisMm;

  // 4. Longitudinal Chromatic Aberration (F–C color shift) residual
  pushRes(lcaMm, wCfg.lca);

  // 5. Effective Focal Length (EFL) target preservation residual
  if (Number.isFinite(targetEfl) && Math.abs(targetEfl) > 1e-3) {
    const eflFracErr = ((eflMm - targetEfl) / Math.abs(targetEfl)) * 10.0;
    pushRes(eflFracErr, wCfg.efl);
  }

  // 6. Optional Ultra-Compact Total Track Length (TTL) residual
  if (wCfg.compact > 0 && Number.isFinite(targetTrackMm) && targetTrackMm > 5) {
    const ttlExcess = Math.max(0, (phys.totalTrackMm - targetTrackMm) / 10.0);
    pushRes(ttlExcess, wCfg.compact);
  }

  // 7. Physical thickness, air-gap, BFL & conic domain barrier residuals (fixed-structure soft penalty)
  const constraintPenalty = phys.totalViolation;
  pushRes(constraintPenalty, wCfg.constraint);

  // Compute exact weighted scalar merit M = sum(w_i * r_i^2)
  let merit = 0;
  for (let i = 0; i < residuals.length; i++) {
    const r = residuals[i];
    const w = weights[i];
    if (!Number.isFinite(r) || !Number.isFinite(w)) {
      return { valid: false, merit: Infinity, reason: 'Non-finite residual' };
    }
    merit += w * r * r;
  }

  if (!Number.isFinite(merit)) {
    return { valid: false, merit: Infinity, reason: 'Non-finite merit' };
  }

  return {
    valid: true,
    merit,
    residuals,
    weights,
    rmsOnAxisMm,
    rmsOffAxisMm,
    rmsCombinedMm,
    fieldRms,
    lcaMm,
    eflMm,
    fNumber: pD.fNumber,
    totalTrackMm: phys.totalTrackMm,
    minEdgeThickness: phys.minEdgeThickness,
    minAirGap: phys.minAirGap,
    bflClearance: phys.bflClearance,
    feasible: phys.feasible,
    totalViolation: phys.totalViolation,
    failedRays,
    totalRays,
  };
}

/**
 * Create an incremental step-by-step Damped Least-Squares (Levenberg-Marquardt) optimization session.
 * Ideal for live animated UI step-through (calling `session.step()` on each animation frame)
 * as well as deterministic batch execution via `optimizeOpticalSystem`.
 *
 * @param {Array} initialElements - Optical bench elements (not mutated)
 * @param {Object} options - Configuration:
 *   - preset: 'achromat' | 'wide-field' | 'ultra-compact'
 *   - sensorX: initial CMOS sensor plane X (mm)
 *   - source: light source config ({ x, y, beamHeight, ... })
 *   - targetEfl: target effective focal length (mm, defaults to initial paraxial EFL)
 *   - optimizeCurvatures: boolean (default true)
 *   - optimizeSpacings: boolean (default true)
 *   - optimizeSensor: boolean (default true)
 *   - optimizeAspheres: boolean (default false)
 *   - maxIterations: number (default 24)
 *   - initialLambda: number (default 0.02)
 */
export function createDLSOptimizerSession(initialElements, options = {}) {
  const presetId = DLS_PRESETS[options.preset] ? options.preset : 'achromat';
  const presetCfg = DLS_PRESETS[presetId];
  const baseElements = dlsDeepClone(initialElements);
  const source = options.source ? { ...options.source } : { x: -22, y: 0, beamHeight: 34 };
  const beamHeight = options.beamHeight ?? source.beamHeight ?? 34;

  const initParaxial = computeParaxialABCD(baseElements, FRAUNHOFER.d, beamHeight);
  const { vars, orderedAxialIds, interiorStops, lensCount } = buildVariableDescriptors(
    baseElements,
    options.sensorX ?? (Number.isFinite(initParaxial.focalX) ? initParaxial.focalX : 120),
    options
  );

  if (lensCount === 0 || vars.length === 0 || !initParaxial.valid || !Number.isFinite(initParaxial.efl)) {
    return {
      ok: false,
      reason: 'No refractive lens or doublet elements with finite focal length to optimize.',
      presetId,
      done: true,
      history: [],
      step() {
        return { ok: false, done: true, reason: this.reason };
      },
    };
  }

  let curSensorX = Number.isFinite(options.sensorX) ? options.sensorX : initParaxial.focalX;
  const targetEfl =
    Number.isFinite(options.targetEfl) && Math.abs(options.targetEfl) > 2
      ? options.targetEfl
      : initParaxial.efl;

  // Adapt clearance limits so initially tight-but-valid presets remain feasible while preventing overlap
  const initPhys = evaluatePhysicalConstraints(baseElements, curSensorX, { orderedAxialIds });
  const constraintLimits = {
    orderedAxialIds,
    minEdgeThickness: Math.max(0.6, Math.min(1.1, initPhys.minEdgeThickness * 0.9)),
    minAirGap: Math.max(0.5, Math.min(1.0, initPhys.minAirGap * 0.85)),
    minBflClearance: Math.max(1.5, Math.min(2.5, initPhys.bflClearance * 0.8)),
  };

  const targetTrackMm =
    presetId === 'ultra-compact'
      ? Math.max(25, Math.min(initPhys.totalTrackMm * 0.80, Math.abs(targetEfl) * 1.45))
      : initPhys.totalTrackMm;

  const fieldPlans = buildMeritRayPlan(baseElements, curSensorX, source, presetCfg);

  const context = {
    source,
    beamHeight,
    targetEfl,
    targetTrackMm,
    presetCfg,
    fieldPlans,
    constraintLimits,
  };

  let p = packParameters(baseElements, curSensorX, vars);
  let curState = unpackParameters(baseElements, p, vars, interiorStops);
  if (curState.sensorX === null) curState.sensorX = curSensorX;

  let curEval = evaluateOpticalMerit(curState.elements, curState.sensorX, context);
  if (!curEval.valid) {
    // If sensor was initially way off focus or extreme, snap sensor to paraxial focus once and retry
    if (Number.isFinite(initParaxial.focalX)) {
      curSensorX = Math.max(initPhys.lastRearX + 2.5, Math.min(265, initParaxial.focalX));
      p = packParameters(baseElements, curSensorX, vars);
      curState = unpackParameters(baseElements, p, vars, interiorStops);
      if (curState.sensorX === null) curState.sensorX = curSensorX;
      curEval = evaluateOpticalMerit(curState.elements, curState.sensorX, context);
    }
  }

  if (!curEval.valid) {
    return {
      ok: false,
      reason: curEval.reason || 'Initial optical configuration could not be evaluated.',
      presetId,
      done: true,
      history: [],
      step() {
        return { ok: false, done: true, reason: this.reason };
      },
    };
  }

  const maxIterations = Math.max(1, Math.min(60, options.maxIterations ?? 24));
  let lambda = options.initialLambda ?? 0.025;
  let iteration = 0;
  let done = false;
  let stalledCount = 0;
  let lastSolverMethod = 'cholesky';

  const makeSnapshot = (iter, evalRes, stateObj, accepted, solverMethod) => ({
    iter,
    merit: evalRes.merit,
    rmsOnAxisMm: evalRes.rmsOnAxisMm,
    rmsOffAxisMm: evalRes.rmsOffAxisMm,
    rmsCombinedMm: evalRes.rmsCombinedMm,
    lcaMm: evalRes.lcaMm,
    eflMm: evalRes.eflMm,
    fNumber: evalRes.fNumber,
    totalTrackMm: evalRes.totalTrackMm,
    minEdgeThickness: evalRes.minEdgeThickness,
    minAirGap: evalRes.minAirGap,
    bflClearance: evalRes.bflClearance,
    feasible: evalRes.feasible,
    lambda,
    accepted,
    solverMethod,
    sensorX: stateObj.sensorX,
    elements: dlsDeepClone(stateObj.elements),
  });

  const initialSnapshot = makeSnapshot(0, curEval, curState, true, 'init');
  const history = [initialSnapshot];

  const evalVec = (vec) => {
    const unpacked = unpackParameters(baseElements, vec, vars, interiorStops);
    const sx = unpacked.sensorX !== null ? unpacked.sensorX : curSensorX;
    const ev = evaluateOpticalMerit(unpacked.elements, sx, context);
    return { unpacked: { elements: unpacked.elements, sensorX: sx }, ev };
  };

  /**
   * Execute one Levenberg-Marquardt damped least-squares iteration:
   * 1. Build weighted Jacobian J (m x d) via central finite differences
   * 2. Assemble normal equations H = J^T W J, g = -J^T W r
   * 3. Solve (H + λ diag(H)) Δp = g via Cholesky (Gaussian fallback) with adaptive λ
   * 4. Enforce monotonic merit decrease and physical non-overlap feasibility
   */
  const step = () => {
    if (done) {
      return {
        ok: true,
        done: true,
        snapshot: history[history.length - 1],
      };
    }

    iteration++;
    const m = curEval.residuals.length;
    const d = vars.length;

    // 1. Compute exact Jacobian J (m x d) via central finite differences (with one-sided fallback near bounds)
    const J = Array.from({ length: m }, () => new Float64Array(d));

    for (let j = 0; j < d; j++) {
      const v = vars[j];
      const h = v.fdStep || 1e-3;
      const pPlus = p.slice();
      const pMinus = p.slice();
      pPlus[j] = Math.min(v.max, p[j] + h);
      pMinus[j] = Math.max(v.min, p[j] - h);

      const dPlus = pPlus[j] - p[j];
      const dMinus = p[j] - pMinus[j];

      const resPlus = dPlus > 1e-9 ? evalVec(pPlus).ev : null;
      const resMinus = dMinus > 1e-9 ? evalVec(pMinus).ev : null;

      if (resPlus && resPlus.valid && resMinus && resMinus.valid &&
          resPlus.residuals.length === m && resMinus.residuals.length === m) {
        const invSpan = 1 / (dPlus + dMinus);
        for (let i = 0; i < m; i++) {
          J[i][j] = (resPlus.residuals[i] - resMinus.residuals[i]) * invSpan;
        }
      } else if (resPlus && resPlus.valid && resPlus.residuals.length === m && dPlus > 1e-9) {
        const invSpan = 1 / dPlus;
        for (let i = 0; i < m; i++) {
          J[i][j] = (resPlus.residuals[i] - curEval.residuals[i]) * invSpan;
        }
      } else if (resMinus && resMinus.valid && resMinus.residuals.length === m && dMinus > 1e-9) {
        const invSpan = 1 / dMinus;
        for (let i = 0; i < m; i++) {
          J[i][j] = (curEval.residuals[i] - resMinus.residuals[i]) * invSpan;
        }
      }
    }

    // 2. Assemble weighted normal equations: H = J^T W J, g = -J^T W r
    const H = Array.from({ length: d }, () => new Array(d).fill(0));
    const g = new Array(d).fill(0);
    const wVec = curEval.weights;
    const rVec = curEval.residuals;

    for (let j = 0; j < d; j++) {
      let gSum = 0;
      for (let i = 0; i < m; i++) {
        gSum -= J[i][j] * wVec[i] * rVec[i];
      }
      g[j] = gSum;
      for (let l = j; l < d; l++) {
        let hSum = 0;
        for (let i = 0; i < m; i++) {
          hSum += J[i][j] * wVec[i] * J[i][l];
        }
        H[j][l] = hSum;
        H[l][j] = hSum;
      }
    }

    // 3. Adaptive Levenberg-Marquardt damping trials
    let accepted = false;
    let bestTrial = null;

    for (let trial = 0; trial < 8; trial++) {
      const A = H.map((row, j) =>
        row.map((val, l) => (j === l ? val + lambda * (Math.abs(val) + 1e-3) + 1e-6 : val))
      );

      const solved = solveDampedNormalEquations(A, g);
      if (!solved) {
        lambda = Math.min(1e6, lambda * 5.0);
        continue;
      }

      lastSolverMethod = solved.method;

      // Trust-region step clipping (smooth visual morphing & prevents leaping across non-physical regimes)
      const delta = solved.x;
      let scaleDown = 1.0;
      for (let j = 0; j < d; j++) {
        const lim = vars[j].maxStep || 1.25;
        if (Math.abs(delta[j]) > lim) {
          scaleDown = Math.min(scaleDown, lim / Math.abs(delta[j]));
        }
      }

      const pCand = p.map((val, j) =>
        Math.max(vars[j].min, Math.min(vars[j].max, val + delta[j] * scaleDown))
      );

      const cand = evalVec(pCand);

      // Enforce hard physical feasibility: never move from feasible -> overlapping!
      const feasibilityOk =
        cand.ev.valid &&
        (cand.ev.feasible || (!curEval.feasible && cand.ev.totalViolation <= curEval.totalViolation + 1e-6));

      if (feasibilityOk && cand.ev.merit < curEval.merit - 1e-10) {
        bestTrial = { pCand, unpacked: cand.unpacked, ev: cand.ev };
        accepted = true;
        lambda = Math.max(1e-5, lambda * 0.42);
        break;
      }

      lambda = Math.min(1e6, lambda * 4.0);
    }

    if (accepted && bestTrial) {
      const relDrop = curEval.merit > 1e-12 ? (curEval.merit - bestTrial.ev.merit) / curEval.merit : 0;
      p = bestTrial.pCand;
      curState = bestTrial.unpacked;
      curEval = bestTrial.ev;
      stalledCount = relDrop < 1e-4 ? stalledCount + 1 : 0;
    } else {
      stalledCount++;
    }

    const snap = makeSnapshot(iteration, curEval, curState, accepted, lastSolverMethod);
    history.push(snap);

    if (iteration >= maxIterations || stalledCount >= 4 || curEval.merit < 1e-7) {
      done = true;
    }

    return {
      ok: true,
      done,
      accepted,
      snapshot: snap,
    };
  };

  const getSummary = () => {
    const first = history[0];
    const last = history[history.length - 1];
    const meritDropPct =
      first.merit > 1e-12 ? Math.max(0, ((first.merit - last.merit) / first.merit) * 100) : 0;
    const spotDropPct =
      first.rmsCombinedMm > 1e-9
        ? ((first.rmsCombinedMm - last.rmsCombinedMm) / first.rmsCombinedMm) * 100
        : 0;
    const onAxisDropPct =
      first.rmsOnAxisMm > 1e-9
        ? ((first.rmsOnAxisMm - last.rmsOnAxisMm) / first.rmsOnAxisMm) * 100
        : 0;

    return {
      ok: true,
      presetId,
      presetName: presetCfg.name,
      targetEfl,
      variableCount: vars.length,
      iterations: history.length - 1,
      initial: first,
      final: last,
      elements: dlsDeepClone(last.elements),
      sensorX: last.sensorX,
      meritDropPct,
      spotDropPct,
      onAxisDropPct,
      history,
    };
  };

  return {
    ok: true,
    presetId,
    presetName: presetCfg.name,
    targetEfl,
    maxIterations,
    variableCount: vars.length,
    get done() { return done; },
    get iteration() { return iteration; },
    get history() { return history; },
    get initial() { return initialSnapshot; },
    get current() { return history[history.length - 1]; },
    step,
    getSummary,
  };
}

/**
 * Run a complete synchronous Damped Least-Squares optimization pass over an optical system.
 * Returns initial/final optical metrics, optimized elements & sensorX, and full iteration history.
 */
export function optimizeOpticalSystem(elements, options = {}) {
  const session = createDLSOptimizerSession(elements, options);
  if (!session.ok) {
    return {
      ok: false,
      reason: session.reason,
      presetId: session.presetId,
      history: [],
    };
  }

  while (!session.done) {
    session.step();
  }

  return session.getSummary();
}
