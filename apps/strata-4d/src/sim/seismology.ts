import { sampleBilinear } from './geology';
import { clamp } from './noise';
import {
  type FocalMechanism,
  type FocalRegime,
  type GeologicalState,
  type MomentTensorNED,
  type NodalPlane,
  type PrincipalAxis,
  type SeismicHypocenter,
} from './types';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function wrapAzimuth360(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

export function wrapRake180(deg: number): number {
  let r = ((deg + 180) % 360 + 360) % 360 - 180;
  if (r === -180) r = 180;
  return r;
}

export function focalRegimeColor(regime: FocalRegime): string {
  switch (regime) {
    case 'Megathrust Subduction':
      return '#f43f5e';
    case 'Intraslab Down-Dip':
      return '#38bdf8';
    case 'Continental Thrust':
      return '#f59e0b';
    case 'Normal Rift':
      return '#a855f7';
    case 'Volcanic Strike-Slip':
      return '#fb923c';
  }
}

/**
 * Converts a 3D unit vector in (North, East, Down) coordinates into a lower-hemisphere
 * principal axis (trendDeg in [0, 360), plungeDeg in [0, 90]).
 */
export function vectorToLowerHemisphereAxis(n: number, e: number, d: number): PrincipalAxis {
  const len = Math.hypot(n, e, d) || 1;
  let vn = n / len;
  let ve = e / len;
  let vd = d / len;
  if (vd < 0) {
    vn = -vn;
    ve = -ve;
    vd = -vd;
  }
  const plungeDeg = Math.asin(clamp(vd, 0, 1)) * RAD2DEG;
  const trendDeg =
    Math.hypot(vn, ve) < 1e-6 ? 0 : wrapAzimuth360(Math.atan2(ve, vn) * RAD2DEG);
  return { trendDeg, plungeDeg };
}

/**
 * Computes Aki & Richards (1980) fault normal vector `n` and slip vector `d` in (N, E, D) coordinates.
 * Convention:
 *   - strike φ: clockwise from North [0, 360), fault dips to the right (φ + 90°)
 *   - dip δ: downward from horizontal [0, 90]
 *   - rake λ: slip direction of hanging wall relative to footwall [-180, 180]
 *     (+90° = pure thrust/reverse, -90° = pure normal, 0° = left-lateral, ±180° = right-lateral)
 */
export function planeToNormalAndSlip(plane: NodalPlane): {
  normal: [number, number, number];
  slip: [number, number, number];
} {
  const phi = wrapAzimuth360(plane.strikeDeg) * DEG2RAD;
  const delta = clamp(plane.dipDeg, 0, 90) * DEG2RAD;
  const lambda = wrapRake180(plane.rakeDeg) * DEG2RAD;

  const sinP = Math.sin(phi);
  const cosP = Math.cos(phi);
  const sinD = Math.sin(delta);
  const cosD = Math.cos(delta);
  const sinL = Math.sin(lambda);
  const cosL = Math.cos(lambda);

  // Upward-pointing hanging-wall normal in (N, E, D)
  const nN = -sinD * sinP;
  const nE = sinD * cosP;
  const nD = -cosD;

  // Slip vector in (N, E, D)
  const dN = cosL * cosP + cosD * sinL * sinP;
  const dE = cosL * sinP - cosD * sinL * cosP;
  const dD = -sinD * sinL;

  return {
    normal: [nN, nE, nD],
    slip: [dN, dE, dD],
  };
}

/**
 * Extracts right-hand-rule (strikeDeg, dipDeg, rakeDeg) from an orthogonal unit normal `n`
 * and slip vector `d` in (N, E, D) coordinates.
 */
function normalAndSlipToPlane(
  normal: [number, number, number],
  slip: [number, number, number],
  fallbackStrikeDeg: number
): NodalPlane {
  let [nN, nE, nD] = normal;
  let [dN, dE, dD] = slip;

  // Enforce upward-pointing fault normal (nD <= 0)
  if (nD > 0) {
    nN = -nN;
    nE = -nE;
    nD = -nD;
    dN = -dN;
    dE = -dE;
    dD = -dD;
  }

  const dipRad = Math.acos(clamp(-nD, -1, 1));
  const dipDeg = dipRad * RAD2DEG;
  const sinD = Math.sin(dipRad);

  if (sinD < 1e-5) {
    // Horizontal nodal plane: align strike with slip azimuth
    const strikeDeg =
      Math.hypot(dN, dE) > 1e-5
        ? wrapAzimuth360(Math.atan2(dE, dN) * RAD2DEG)
        : wrapAzimuth360(fallbackStrikeDeg + 180);
    return { strikeDeg, dipDeg: 0, rakeDeg: 0 };
  }

  const strikeRad = Math.atan2(-nN, nE);
  const strikeDeg = wrapAzimuth360(strikeRad * RAD2DEG);

  // Orthonormal in-plane basis: strike vector s (rake = 0°) and up-dip vector u (rake = +90°)
  const cosP = Math.cos(strikeRad);
  const sinP = Math.sin(strikeRad);
  const cosD = Math.cos(dipRad);

  const sN = cosP;
  const sE = sinP;
  // sD = 0
  const uN = cosD * sinP;
  const uE = -cosD * cosP;
  const uD = -sinD;

  const alongStrike = dN * sN + dE * sE;
  const upDip = dN * uN + dE * uE + dD * uD;
  const rakeDeg = wrapRake180(Math.atan2(upDip, alongStrike) * RAD2DEG);

  return { strikeDeg, dipDeg, rakeDeg };
}

/**
 * M25 — Computes the exact normalized Aki-Richards double-couple moment tensor,
 * orthogonal auxiliary nodal plane (`plane2`), and P / T / B principal axes from `plane1`.
 */
export function computeMomentTensorFromPlane(plane1Input: NodalPlane): {
  plane1: NodalPlane;
  plane2: NodalPlane;
  tensor: MomentTensorNED;
  pAxis: PrincipalAxis;
  tAxis: PrincipalAxis;
  bAxis: PrincipalAxis;
} {
  const plane1: NodalPlane = {
    strikeDeg: wrapAzimuth360(plane1Input.strikeDeg),
    dipDeg: clamp(plane1Input.dipDeg, 0, 90),
    rakeDeg: wrapRake180(plane1Input.rakeDeg),
  };

  const { normal: n, slip: d } = planeToNormalAndSlip(plane1);
  const plane2 = normalAndSlipToPlane(d, n, plane1.strikeDeg);

  // Normalized double-couple moment tensor: M_ij = n_i d_j + n_j d_i (trace === 0, eigenvalues +1, 0, -1)
  const tensor: MomentTensorNED = {
    mnn: 2 * n[0] * d[0],
    mee: 2 * n[1] * d[1],
    mdd: 2 * n[2] * d[2],
    mne: n[0] * d[1] + n[1] * d[0],
    mnd: n[0] * d[2] + n[2] * d[0],
    med: n[1] * d[2] + n[2] * d[1],
  };

  // Principal axes: T = (n + d)/sqrt(2) (eigenvalue +1, compressional),
  //                 P = (n - d)/sqrt(2) (eigenvalue -1, dilatational),
  //                 B = n x d           (eigenvalue 0, null intersection axis)
  const invS2 = Math.SQRT1_2;
  const tVec: [number, number, number] = [
    (n[0] + d[0]) * invS2,
    (n[1] + d[1]) * invS2,
    (n[2] + d[2]) * invS2,
  ];
  const pVec: [number, number, number] = [
    (n[0] - d[0]) * invS2,
    (n[1] - d[1]) * invS2,
    (n[2] - d[2]) * invS2,
  ];
  const bVec: [number, number, number] = [
    n[1] * d[2] - n[2] * d[1],
    n[2] * d[0] - n[0] * d[2],
    n[0] * d[1] - n[1] * d[0],
  ];

  return {
    plane1,
    plane2,
    tensor,
    pAxis: vectorToLowerHemisphereAxis(pVec[0], pVec[1], pVec[2]),
    tAxis: vectorToLowerHemisphereAxis(tVec[0], tVec[1], tVec[2]),
    bAxis: vectorToLowerHemisphereAxis(bVec[0], bVec[1], bVec[2]),
  };
}

/**
 * Evaluates exact far-field P-wave radiation polarity R_P(u) = u^T M u on the focal sphere
 * for unit take-off ray u = (uN, uE, uD).
 *   R_P > 0 => compressional first motion (shaded beachball quadrant)
 *   R_P < 0 => dilatational first motion (light beachball quadrant)
 */
export function evaluatePWavePolarity(
  tensor: MomentTensorNED,
  uN: number,
  uE: number,
  uD: number
): number {
  return (
    tensor.mnn * uN * uN +
    tensor.mee * uE * uE +
    tensor.mdd * uD * uD +
    2 * tensor.mne * uN * uE +
    2 * tensor.mnd * uN * uD +
    2 * tensor.med * uE * uD
  );
}

/**
 * Formats scalar seismic moment M0 (N·m) cleanly in scientific notation (e.g. "6.3 × 10²⁰ N·m").
 */
export function formatSeismicMoment(momentNm: number): string {
  if (!Number.isFinite(momentNm) || momentNm <= 0) return '—';
  const exp = Math.floor(Math.log10(momentNm));
  const mant = momentNm / Math.pow(10, exp);
  return `${mant.toFixed(1)}×10^${exp} N·m`;
}

/**
 * Computes compass azimuth (0° = North = -Z, 90° = East = +X) of a local horizontal vector (dx, dz).
 */
function vectorToCompassAzimuth(dx: number, dz: number): number {
  // In diorama coordinates: +X is East, -Z is North
  const north = -dz;
  const east = dx;
  if (Math.hypot(north, east) < 1e-6) return 90;
  return wrapAzimuth360(Math.atan2(east, north) * RAD2DEG);
}

/**
 * M25 — Computes a physically consistent double-couple Moment-Tensor Focal Mechanism for a
 * Wadati-Benioff or crustal seismic hypocenter directly from local tectonic fields.
 */
export function computeFocalMechanism(
  state: GeologicalState,
  event: SeismicHypocenter
): FocalMechanism {
  const N = state.gridSize;
  const eps = 2.0 / Math.max(8, N - 1);
  const cx = clamp(event.x, -0.96, 0.96);
  const cz = clamp(event.z, -0.96, 0.96);

  // Sample local tectonic velocity, strain, slab slope, and topographic slope
  const vx = sampleBilinear(state.velX, N, cx, cz);
  const vz = sampleBilinear(state.velZ, N, cx, cz);
  const strain = sampleBilinear(state.strain, N, cx, cz);

  const dSlabDx =
    (sampleBilinear(state.slabTop, N, clamp(cx + eps, -1, 1), cz) -
      sampleBilinear(state.slabTop, N, clamp(cx - eps, -1, 1), cz)) /
    (2 * eps);
  const dSlabDz =
    (sampleBilinear(state.slabTop, N, cx, clamp(cz + eps, -1, 1)) -
      sampleBilinear(state.slabTop, N, cx, clamp(cz - eps, -1, 1))) /
    (2 * eps);

  const dElevDx =
    (sampleBilinear(state.elevation, N, clamp(cx + eps, -1, 1), cz) -
      sampleBilinear(state.elevation, N, clamp(cx - eps, -1, 1), cz)) /
    (2 * eps);
  const dElevDz =
    (sampleBilinear(state.elevation, N, cx, clamp(cz + eps, -1, 1)) -
      sampleBilinear(state.elevation, N, cx, clamp(cz - eps, -1, 1))) /
    (2 * eps);

  // Deterministic subtle natural fault-plane variation per hypocenter phase
  const jitter = (event.phase - 0.5) * 14;

  let regime: FocalRegime;
  let strikeDeg: number;
  let dipDeg: number;
  let rakeDeg: number;
  let summary: string;

  if (event.zoneType === 'subduction') {
    // Down-dip slab direction points opposite to slabTop gradient (deeper slab)
    const slabGradMag = Math.hypot(dSlabDx, dSlabDz);
    const downDipAz =
      slabGradMag > 0.15
        ? vectorToCompassAzimuth(-dSlabDx, -dSlabDz)
        : Math.hypot(vx, vz) > 0.1
          ? vectorToCompassAzimuth(vx, vz)
          : 90;
    // Right-hand-rule strike is 90° counter-clockwise from down-dip direction
    strikeDeg = wrapAzimuth360(downDipAz - 90 + jitter * 0.5);

    if (event.depthBelowSurfaceKm >= 6.5) {
      regime = 'Intraslab Down-Dip';
      // Deep Wadati-Benioff slab-pull down-dip tension inside plunging oceanic slab
      dipDeg = clamp(54 + (event.depthBelowSurfaceKm - 6.5) * 2.1 + jitter * 0.35, 48, 72);
      rakeDeg = clamp(-88 + jitter * 0.9, -115, -62);
      summary = 'Deep Wadati-Benioff down-dip slab-pull extension within the cold descending basalt lithosphere.';
    } else {
      regime = 'Megathrust Subduction';
      // Shallow locked interplate megathrust interface
      dipDeg = clamp(21 + event.depthBelowSurfaceKm * 1.4 + jitter * 0.3, 16, 32);
      rakeDeg = clamp(90 + jitter * 0.8, 72, 110);
      summary = 'Shallow locked plate-interface megathrust rupture releasing accumulated subduction convergence.';
    }
  } else if (event.zoneType === 'rift') {
    regime = 'Normal Rift';
    const extAz =
      Math.hypot(vx, vz) > 0.15
        ? vectorToCompassAzimuth(vx, vz)
        : vectorToCompassAzimuth(dElevDx, dElevDz);
    // Normal faults strike perpendicular to horizontal extension axis
    strikeDeg = wrapAzimuth360(extAz - 90 + jitter * 0.65);
    dipDeg = clamp(55 + jitter * 0.45, 46, 66);
    rakeDeg = clamp(-90 + jitter * 1.1, -118, -62);
    summary = 'Steep extensional normal faulting dropping graben blocks along an actively stretching rift axis.';
  } else if (event.zoneType === 'thrust') {
    regime = 'Continental Thrust';
    const compAz =
      Math.hypot(vx, vz) > 0.15
        ? vectorToCompassAzimuth(vx, vz)
        : vectorToCompassAzimuth(-dElevDx, -dElevDz);
    // Orogenic thrust faults strike perpendicular to horizontal compression
    strikeDeg = wrapAzimuth360(compAz - 90 + jitter * 0.65);
    dipDeg = clamp(36 + event.depthBelowSurfaceKm * 1.8 + jitter * 0.45, 28, 50);
    rakeDeg = clamp(90 + jitter * 1.1, 68, 114);
    summary = 'Crustal-shortening reverse thrust fault stacking continental sedimentary nappes under collision.';
  } else {
    // Volcanic conduit / magma-chamber roof fracture
    const baseAz =
      Math.hypot(dElevDx, dElevDz) > 0.1
        ? vectorToCompassAzimuth(dElevDx, dElevDz)
        : vectorToCompassAzimuth(vx, vz);
    if (strain < -0.18) {
      regime = 'Normal Rift';
      strikeDeg = wrapAzimuth360(baseAz + jitter);
      dipDeg = clamp(58 + jitter * 0.4, 48, 68);
      rakeDeg = clamp(-84 + jitter, -110, -60);
      summary = 'Magma-assisted extensional dike intrusion fracturing the upper volcanic rift roof.';
    } else {
      regime = 'Volcanic Strike-Slip';
      strikeDeg = wrapAzimuth360(baseAz + 45 + jitter);
      dipDeg = clamp(81 + jitter * 0.35, 74, 88);
      rakeDeg = event.phase >= 0.5 ? clamp(12 + jitter * 0.8, -18, 28) : clamp(168 + jitter * 0.8, 152, 180);
      summary = 'High-angle volcano-tectonic strike-slip shear accommodating pressurized magma ascent.';
    }
  }

  const solved = computeMomentTensorFromPlane({ strikeDeg, dipDeg, rakeDeg });
  const seismicMomentNm = Math.pow(10, 1.5 * event.magnitude + 9.1);

  return {
    eventId: event.id,
    magnitude: event.magnitude,
    depthKm: event.depthBelowSurfaceKm,
    regime,
    accentColor: focalRegimeColor(regime),
    plane1: solved.plane1,
    plane2: solved.plane2,
    tensor: solved.tensor,
    pAxis: solved.pAxis,
    tAxis: solved.tAxis,
    bAxis: solved.bAxis,
    seismicMomentNm,
    summary,
  };
}
