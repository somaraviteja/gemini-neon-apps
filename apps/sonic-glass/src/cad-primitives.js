/**
 * Parametric Architectural Acoustics CAD Primitives (Milestone M14)
 *
 * Implements:
 * 1. Schroeder Quadratic Residue Diffuser (QRD-N) generator for prime orders N in {7, 11, 13}:
 *    - Exact quadratic residue sequence s_n = n^2 mod N
 *    - Exact physical well depth sequence d_n = (s_n / N) * (lambda_0 / 2), bounded in [0, lambda_0 / 2]
 *    - Dual physical geometry:
 *      (a) Stepped solid well blocks + thin rigid septa fins for 2D FDTD phase-grating scattering
 *      (b) Front acoustic aperture with 8-band frequency-selective Lambertian/QRD scattering profile
 *          across design bandwidth [f_0, N * f_0 / 2] for the hybrid raytracer & ISO 3382 acoustics
 * 2. Curved Acoustic Arc / Concave Focusing Shell / Convex Polycylindrical Diffuser generator:
 *    - Smooth parametric circular & parabolic arcs with configurable sagitta/bulge
 *    - Exact C0 vertex continuity, radius of curvature, and geometric focal point calculation
 * 3. Architectural snap-to-vertex CAD helper & ISO 17497-2 diffusion coefficient metric.
 */

import { OCTAVE_BANDS, UNTREATED_FALLBACK, getMaterial } from './materials.js';
import { SPEED_OF_SOUND } from './fdtd.js';

export const QRD_PRIMES = [7, 11, 13];
export const QRD_MIN_FREQ_HZ = 250;
export const QRD_MAX_FREQ_HZ = 2000;
export const QRD_DEFAULT_FREQ_HZ = 500;
export const ARC_DEFAULT_SEGMENTS = 16;

let _cadPrimitiveCounter = 1;

function nextPrimitiveId(prefix) {
  return `${prefix}_${_cadPrimitiveCounter++}`;
}

function isOddPrime(n) {
  if (!Number.isInteger(n) || n < 3 || n % 2 === 0) return false;
  const lim = Math.floor(Math.sqrt(n));
  for (let d = 3; d <= lim; d += 2) {
    if (n % d === 0) return false;
  }
  return true;
}

/**
 * Evaluate continuous physical QRD angular scattering coefficient s(f) in [0, 0.92]
 * for a Schroeder diffuser of prime order N and design frequency f0.
 *
 * - Below f0: wavelengths exceed 2 * max well depth -> rolls off quadratically to base surface scattering
 * - Inside design bandwidth [f0, N * f0 / 2]: high phase-grating diffusion plateau (0.76–0.88)
 * - Above N * f0 / 2: gentle roll-off toward geometric fin scattering (~0.48) due to plate modes
 */
export function getQRDScatteringAtFrequency(N, designFreqHz, frequencyHz, baseScattering = 0.08) {
  const order = isOddPrime(N) ? N : 7;
  const f0 = Math.max(100, Number.isFinite(designFreqHz) ? designFreqHz : QRD_DEFAULT_FREQ_HZ);
  const f = Math.max(20, Number.isFinite(frequencyHz) ? frequencyHz : f0);
  const fHigh = (order * f0) / 2;

  // Higher prime orders yield slightly flatter lobe spectrum & higher diffusion plateau
  const peakScattering = Math.min(0.9, 0.76 + (order - 7) * 0.02);
  const base = Math.max(0.02, Math.min(0.45, baseScattering));

  if (f < f0) {
    // Sub-design-frequency roll-off: proportional to (f / f0)^2
    const ratio = f / f0;
    const blend = ratio * ratio;
    return base + (peakScattering * 0.92 - base) * blend;
  }

  if (f <= fHigh) {
    // Smooth high-efficiency diffusion plateau across [f0, N * f0 / 2]
    const span = Math.max(1e-6, Math.log2(fHigh / f0));
    const u = Math.log2(f / f0) / span; // [0, 1]
    // Subtle arch peaking at mid-bandwidth while staying strongly diffusive (>= 0.74) at both edges
    const arch = Math.sin(u * Math.PI);
    return Math.min(0.92, peakScattering * (0.93 + 0.07 * arch));
  }

  // Above N * f0 / 2: plate-mode upper limit -> decays smoothly toward ~0.48 geometric scattering
  const octavesAbove = Math.log2(f / fHigh);
  const hiFloor = Math.max(base, 0.46);
  const decay = Math.exp(-octavesAbove * 0.85);
  return hiFloor + (peakScattering * 0.93 - hiFloor) * decay;
}

/**
 * Compute exact Schroeder Quadratic Residue Diffuser (QRD-N) well sequence, physical depths,
 * design bandwidth [f0, N * f0 / 2], and 8-band ISO octave scattering profile.
 *
 * Exact formula:
 *   s_n = n^2 mod N,   n = 0, 1, ..., N - 1
 *   d_n = (s_n / N) * (lambda_0 / 2),   where lambda_0 = c / f_0
 */
export function computeQRDSequence(N = 7, designFreqHz = QRD_DEFAULT_FREQ_HZ, options = {}) {
  const order = isOddPrime(N) ? N : 7;
  const f0 = Math.max(125, Math.min(4000, Number.isFinite(designFreqHz) ? designFreqHz : QRD_DEFAULT_FREQ_HZ));
  const c = options.speedOfSound || SPEED_OF_SOUND;
  const wavelength0 = c / f0;
  const halfWavelength = wavelength0 * 0.5;

  const residues = new Array(order);
  const wellDepths = new Array(order);
  let maxResidue = 0;
  let maxDepth = 0;

  for (let n = 0; n < order; n++) {
    const s = (n * n) % order;
    const d = (s / order) * halfWavelength;
    residues[n] = s;
    wellDepths[n] = d;
    if (s > maxResidue) maxResidue = s;
    if (d > maxDepth) maxDepth = d;
  }

  const fLow = f0;
  const fHigh = (order * f0) / 2;

  const mat = getMaterial(options.material || 'oak');
  const bandScattering = new Float32Array(OCTAVE_BANDS.length);
  let inBandSum = 0;
  let inBandCount = 0;

  for (let b = 0; b < OCTAVE_BANDS.length; b++) {
    const f = OCTAVE_BANDS[b];
    const baseS = (mat.scattering && mat.scattering[b]) || 0.1;
    const sVal = getQRDScatteringAtFrequency(order, f0, f, baseS);
    bandScattering[b] = sVal;
    if (f >= fLow * 0.85 && f <= fHigh * 1.15) {
      inBandSum += sVal;
      inBandCount++;
    }
  }

  const inBandScattering =
    inBandCount > 0 ? inBandSum / inBandCount : getQRDScatteringAtFrequency(order, f0, Math.sqrt(fLow * fHigh), 0.15);

  return {
    N: order,
    designFreqHz: f0,
    speedOfSound: c,
    wavelength0,
    halfWavelength,
    residues,
    wellDepths,
    maxResidue,
    maxDepth,
    fLow,
    fHigh,
    designBandwidthHz: [fLow, fHigh],
    bandScattering,
    inBandScattering,
  };
}

/**
 * Generate a complete parametric Schroeder QRD-N acoustic diffuser assembly between
 * chord endpoints (x1, y1) and (x2, y2).
 *
 * Emits:
 * - 1 acoustic aperture wall segment (`fdtdIgnore: true`, `rayIgnore: false`) carrying exact QRD
 *   bandwidth & 8-band scattering metadata for the hybrid raytracer and ISO 3382 Sabine/Eyring area
 * - 1 solid backing plate + M stepped solid well-backing blocks (`qrdWellBlock`) + (M+1) thin rigid
 *   septa fins (`isThinFin: true`, `rayIgnore: true`, `acousticsIgnore: true`) so FDTD resolves
 *   genuine physical quarter-wave phase-grating scattering with zero rear leakage.
 */
export function generateQRDDiffuser(x1, y1, x2, y2, options = {}) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 0.15) {
    return null;
  }

  const tx = dx / length;
  const ty = dy / length;
  const flip = Boolean(options.flipNormal);
  // Outward normal facing incident room sound
  const nx = flip ? ty : -ty;
  const ny = flip ? -tx : tx;

  const material = options.material || 'oak';
  const untreatedMaterial = options.untreatedMaterial || UNTREATED_FALLBACK[material] || 'concrete';
  const isTreatment = options.isTreatment !== undefined ? Boolean(options.isTreatment) : true;
  const periods = Math.max(1, Math.min(4, Math.round(options.periods || 1)));
  const groupId = options.groupId || nextPrimitiveId('qrd');
  const heightRatio = options.heightRatio ?? 0.85;

  const spec = computeQRDSequence(options.N ?? 7, options.designFreqHz ?? QRD_DEFAULT_FREQ_HZ, {
    material,
    speedOfSound: options.speedOfSound,
  });

  const totalWells = spec.N * periods;
  const wellWidth = length / totalWells;
  const backThickness = Math.max(0.08, options.backThickness ?? 0.14);
  const finThickness = Math.max(0.02, options.finThickness ?? 0.04);
  const backDepth = spec.maxDepth + backThickness;

  // Expanded per-well arrays across all periods
  const expandedResidues = new Array(totalWells);
  const expandedDepths = new Array(totalWells);
  for (let k = 0; k < totalWells; k++) {
    const idx = k % spec.N;
    expandedResidues[k] = spec.residues[idx];
    expandedDepths[k] = spec.wellDepths[idx];
  }

  const qrdMeta = {
    N: spec.N,
    periods,
    designFreqHz: spec.designFreqHz,
    fLow: spec.fLow,
    fHigh: spec.fHigh,
    designBandwidthHz: spec.designBandwidthHz,
    wavelength0: spec.wavelength0,
    halfWavelength: spec.halfWavelength,
    maxDepth: spec.maxDepth,
    backDepth,
    wellWidth,
    totalWells,
    length,
    residues: spec.residues.slice(),
    wellDepths: spec.wellDepths.slice(),
    bandScattering: new Float32Array(spec.bandScattering),
    inBandScattering: spec.inBandScattering,
    nx,
    ny,
    tx,
    ty,
    flipNormal: flip,
  };

  const walls = [];
  const wellRects = [];

  // 1. Front acoustic aperture segment (used by Raytracer & ISO 3382 room acoustics; open air in FDTD)
  const apertureWall = {
    id: `${groupId}_ap`,
    groupId,
    primitiveType: 'qrd',
    qrdRole: 'aperture',
    x1,
    y1,
    x2,
    y2,
    material,
    untreatedMaterial,
    isTreatment,
    thickness: 0.08,
    heightRatio,
    fdtdIgnore: true,
    rayIgnore: false,
    acousticsIgnore: false,
    qrd: qrdMeta,
  };
  walls.push(apertureWall);

  // 2. Solid backing plate behind the deepest well (zero rear wave leakage in FDTD)
  const bx1 = x1 - nx * backDepth;
  const by1 = y1 - ny * backDepth;
  const bx2 = x2 - nx * backDepth;
  const by2 = y2 - ny * backDepth;
  walls.push({
    id: `${groupId}_back`,
    groupId,
    primitiveType: 'qrd',
    qrdRole: 'back',
    x1: bx1,
    y1: by1,
    x2: bx2,
    y2: by2,
    material,
    untreatedMaterial,
    isTreatment,
    thickness: backThickness,
    heightRatio,
    fdtdIgnore: false,
    rayIgnore: true,
    acousticsIgnore: true,
    qrd: qrdMeta,
  });

  // 3. Stepped solid well-bottom blocks for exact FDTD phase-delay cavities
  const profilePoints = [];
  for (let k = 0; k < totalWells; k++) {
    const u0 = k * wellWidth;
    const u1 = (k + 1) * wellWidth;
    const d = expandedDepths[k];

    const wx1 = x1 + tx * u0 - nx * d;
    const wy1 = y1 + ty * u0 - ny * d;
    const wx2 = x1 + tx * u1 - nx * d;
    const wy2 = y1 + ty * u1 - ny * d;

    const rBack1x = x1 + tx * u0 - nx * backDepth;
    const rBack1y = y1 + ty * u0 - ny * backDepth;
    const rBack2x = x1 + tx * u1 - nx * backDepth;
    const rBack2y = y1 + ty * u1 - ny * backDepth;

    wellRects.push({
      wellIndex: k,
      residue: expandedResidues[k],
      depth: d,
      corners: [
        { x: wx1, y: wy1 },
        { x: wx2, y: wy2 },
        { x: rBack2x, y: rBack2y },
        { x: rBack1x, y: rBack1y },
      ],
    });

    profilePoints.push({ x: wx1, y: wy1 }, { x: wx2, y: wy2 });

    walls.push({
      id: `${groupId}_w${k}`,
      groupId,
      primitiveType: 'qrd',
      qrdRole: 'well',
      wellIndex: k,
      residue: expandedResidues[k],
      wellDepth: d,
      x1: wx1,
      y1: wy1,
      x2: wx2,
      y2: wy2,
      material,
      untreatedMaterial,
      isTreatment,
      thickness: 0.08,
      heightRatio,
      fdtdIgnore: false,
      rayIgnore: true,
      acousticsIgnore: true,
      qrdWellBlock: {
        ox: x1,
        oy: y1,
        tx,
        ty,
        nx,
        ny,
        u0,
        u1,
        frontOffset: -d,
        backOffset: -backDepth,
      },
      qrd: qrdMeta,
    });
  }

  // 4. Thin rigid septa (fins) separating adjacent wells + side end-caps
  for (let k = 0; k <= totalWells; k++) {
    const u = k * wellWidth;
    const isOuter = k === 0 || k === totalWells;
    const adjLeft = k > 0 ? expandedDepths[k - 1] : 0;
    const adjRight = k < totalWells ? expandedDepths[k] : 0;
    const finDepth = isOuter ? backDepth : Math.max(adjLeft, adjRight);
    if (finDepth <= 1e-4) continue;

    const fx1 = x1 + tx * u;
    const fy1 = y1 + ty * u;
    const fx2 = fx1 - nx * finDepth;
    const fy2 = fy1 - ny * finDepth;

    walls.push({
      id: `${groupId}_f${k}`,
      groupId,
      primitiveType: 'qrd',
      qrdRole: 'fin',
      finIndex: k,
      isOuterFin: isOuter,
      x1: fx1,
      y1: fy1,
      x2: fx2,
      y2: fy2,
      material,
      untreatedMaterial,
      isTreatment,
      thickness: finThickness,
      heightRatio,
      isThinFin: true,
      fdtdIgnore: false,
      rayIgnore: true,
      acousticsIgnore: true,
      qrd: qrdMeta,
    });
  }

  return {
    groupId,
    primitiveType: 'qrd',
    spec,
    qrdMeta,
    walls,
    apertureWall,
    wellRects,
    profilePoints,
    normal: { x: nx, y: ny },
    tangent: { x: tx, y: ty },
    length,
    wellWidth,
    totalWells,
    backDepth,
  };
}

/**
 * Generate a smooth parametric Curved Acoustic Arc (Concave Focusing Shell or Convex
 * Polycylindrical Diffuser) between chord endpoints (x1, y1) and (x2, y2).
 *
 * Sign convention along chord left-hand normal n = (-ty, tx):
 * - sagitta > 0 ('convex'): bulges along +n (outward convex polycylindrical diffuser -> scatters sound)
 * - sagitta < 0 ('concave'): cups along -n (concave shell facing +n -> focuses sound onto focalPoint!)
 * - Focal point (on the concave side of the arc):
 *     Circular arc:  R = (L^2 / (8|h|)) + |h|/2,   f = R / 2
 *     Parabolic arc: y = h * (1 - (2x/L)^2),        f = L^2 / (16|h|)
 *     F = Apex - sign(h) * f * n
 */
export function generateCurvedArc(x1, y1, x2, y2, options = {}) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const chordLength = Math.hypot(dx, dy);
  if (!Number.isFinite(chordLength) || chordLength < 0.15) {
    return null;
  }

  const tx = dx / chordLength;
  const ty = dy / chordLength;
  const nx = -ty;
  const ny = tx;
  const midX = (x1 + x2) * 0.5;
  const midY = (y1 + y2) * 0.5;

  const curveType = options.curveType === 'parabolic' ? 'parabolic' : 'circular';
  const segments = Math.max(4, Math.min(48, Math.round(options.segments ?? ARC_DEFAULT_SEGMENTS)));
  const maxSagitta = chordLength * 0.48;

  let sagitta;
  if (typeof options.sagitta === 'number' && Number.isFinite(options.sagitta)) {
    sagitta = Math.max(-maxSagitta, Math.min(maxSagitta, options.sagitta));
  } else {
    const rawBulge = typeof options.bulge === 'number' && Number.isFinite(options.bulge) ? options.bulge : 0.28;
    const clampedMag = Math.max(0, Math.min(0.48, Math.abs(rawBulge)));
    if (options.arcMode === 'concave') {
      sagitta = -clampedMag * chordLength;
    } else if (options.arcMode === 'convex') {
      sagitta = clampedMag * chordLength;
    } else {
      sagitta = Math.sign(rawBulge || 1) * clampedMag * chordLength;
    }
  }

  const absH = Math.abs(sagitta);
  const bulgeRatio = sagitta / chordLength;
  const curvatureType = absH < 1e-4 ? 'flat' : sagitta > 0 ? 'convex' : 'concave';

  const apex = {
    x: midX + nx * sagitta,
    y: midY + ny * sagitta,
  };

  let radiusOfCurvature = Infinity;
  let focalLength = Infinity;
  let focalPoint = null;
  let circleCenter = null;
  const points = new Array(segments + 1);

  if (absH < 1e-4) {
    for (let k = 0; k <= segments; k++) {
      const f = k / segments;
      points[k] = { x: x1 + dx * f, y: y1 + dy * f };
    }
  } else if (curveType === 'parabolic') {
    // Exact parametric parabola passing through A (-1), Apex (0), B (+1)
    focalLength = (chordLength * chordLength) / (16 * absH);
    radiusOfCurvature = 2 * focalLength; // Vertex radius of curvature for parabola is 2f
    const signH = sagitta > 0 ? 1 : -1;
    focalPoint = {
      x: apex.x - signH * focalLength * nx,
      y: apex.y - signH * focalLength * ny,
    };

    for (let k = 0; k <= segments; k++) {
      const u = -1 + (2 * k) / segments;
      const along = u * chordLength * 0.5;
      const offset = sagitta * (1 - u * u);
      points[k] = {
        x: midX + tx * along + nx * offset,
        y: midY + ty * along + ny * offset,
      };
    }
    // Pin exact endpoints to eliminate floating-point drift
    points[0] = { x: x1, y: y1 };
    points[segments] = { x: x2, y: y2 };
  } else {
    // Exact circular arc passing through A, Apex, B
    const halfL = chordLength * 0.5;
    const signH = sagitta > 0 ? 1 : -1;
    radiusOfCurvature = (halfL * halfL + absH * absH) / (2 * absH);
    focalLength = radiusOfCurvature * 0.5;

    const centerOffset = sagitta - signH * radiusOfCurvature;
    const cx = midX + nx * centerOffset;
    const cy = midY + ny * centerOffset;
    circleCenter = { x: cx, y: cy };
    focalPoint = {
      x: apex.x - signH * focalLength * nx,
      y: apex.y - signH * focalLength * ny,
    };

    const thetaA = Math.atan2(y1 - cy, x1 - cx);
    const thetaApex = Math.atan2(apex.y - cy, apex.x - cx);
    const thetaB = Math.atan2(y2 - cy, x2 - cx);

    // Compute signed sweep from thetaA through thetaApex to thetaB
    const normAng = (a) => {
      let r = a;
      while (r > Math.PI) r -= Math.PI * 2;
      while (r < -Math.PI) r += Math.PI * 2;
      return r;
    };
    const d1 = normAng(thetaApex - thetaA);
    const d2 = normAng(thetaB - thetaApex);
    const totalSweep = d1 + d2;

    for (let k = 0; k <= segments; k++) {
      const ang = thetaA + (totalSweep * k) / segments;
      points[k] = {
        x: cx + radiusOfCurvature * Math.cos(ang),
        y: cy + radiusOfCurvature * Math.sin(ang),
      };
    }
    points[0] = { x: x1, y: y1 };
    points[segments] = { x: x2, y: y2 };
  }

  const material = options.material || 'marble';
  const untreatedMaterial = options.untreatedMaterial || UNTREATED_FALLBACK[material] || 'concrete';
  const isTreatment =
    options.isTreatment !== undefined
      ? Boolean(options.isTreatment)
      : ['foam', 'velvet', 'basstrap'].includes(material);
  const thickness = Math.max(0.12, options.thickness ?? 0.22);
  const heightRatio = options.heightRatio ?? 1.0;
  const groupId = options.groupId || nextPrimitiveId('arc');

  const arcMeta = {
    curveType,
    curvatureType,
    sagitta,
    bulgeRatio,
    chordLength,
    radiusOfCurvature,
    focalLength,
    focalPoint,
    circleCenter,
    apex,
    segments,
  };

  let arcLength = 0;
  const walls = [];
  for (let k = 0; k < segments; k++) {
    const pA = points[k];
    const pB = points[k + 1];
    arcLength += Math.hypot(pB.x - pA.x, pB.y - pA.y);
    walls.push({
      id: `${groupId}_s${k}`,
      groupId,
      primitiveType: 'arc',
      arcIndex: k,
      arcCount: segments,
      x1: pA.x,
      y1: pA.y,
      x2: pB.x,
      y2: pB.y,
      material,
      untreatedMaterial,
      isTreatment,
      thickness,
      heightRatio,
      arcMeta,
    });
  }

  return {
    groupId,
    primitiveType: 'arc',
    curveType,
    curvatureType,
    sagitta,
    bulgeRatio,
    chordLength,
    arcLength,
    radiusOfCurvature,
    focalLength,
    focalPoint,
    circleCenter,
    apex,
    normal: { x: nx, y: ny },
    tangent: { x: tx, y: ty },
    points,
    walls,
    arcMeta,
  };
}

/**
 * Architectural CAD snap-to-vertex helper.
 * Snaps world cursor (wx, wy) onto the nearest wall endpoint within `snapRadiusMeters`.
 */
export function snapToRoomVertex(wx, wy, walls, snapRadiusMeters = 0.45) {
  let bestX = wx;
  let bestY = wy;
  let bestDist = snapRadiusMeters;
  let snapped = false;

  if (!walls || walls.length === 0) {
    return { x: wx, y: wy, snapped: false, dist: Infinity };
  }

  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.rayIgnore) continue;
    const d1 = Math.hypot(wx - w.x1, wy - w.y1);
    if (d1 < bestDist) {
      bestDist = d1;
      bestX = w.x1;
      bestY = w.y1;
      snapped = true;
    }
    const d2 = Math.hypot(wx - w.x2, wy - w.y2);
    if (d2 < bestDist) {
      bestDist = d2;
      bestX = w.x2;
      bestY = w.y2;
      snapped = true;
    }
  }

  return {
    x: bestX,
    y: bestY,
    snapped,
    dist: snapped ? bestDist : Infinity,
  };
}

/**
 * ISO 17497-2 / Cox & D'Antonio normalized acoustic diffusion coefficient d in [0, 1]
 * computed from angular scattered energy samples E_1 .. E_n.
 *   d = ( (sum E_i)^2 - sum(E_i^2) ) / ( (n - 1) * sum(E_i^2) )
 * Returns 1.0 for perfectly uniform omnidirectional scattering and ~0 for a single specular spike.
 */
export function computeDiffusionCoefficient(energies) {
  if (!energies || energies.length < 2) return 0;
  const n = energies.length;
  let sumE = 0;
  let sumE2 = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.max(0, Number.isFinite(energies[i]) ? energies[i] : 0);
    sumE += e;
    sumE2 += e * e;
  }
  if (sumE2 <= 1e-24) return 0;
  const num = sumE * sumE - sumE2;
  const den = (n - 1) * sumE2;
  return Math.max(0, Math.min(1, num / den));
}
