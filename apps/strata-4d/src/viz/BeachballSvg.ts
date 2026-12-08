import {
  evaluatePWavePolarity,
  planeToNormalAndSlip,
  wrapAzimuth360,
} from '../sim/seismology';
import { type FocalMechanism, type NodalPlane, type PrincipalAxis } from '../sim/types';

const DEG2RAD = Math.PI / 180;

interface DiskPt {
  x: number; // East (+ right) in [-1, 1]
  y: number; // North (+ up) in [-1, 1]
}

/**
 * Exact Lambert equal-area lower-hemisphere projection from unit vector (uN, uE, uD >= 0)
 * onto the unit stereonet disk (x = East, y = North).
 */
function projectLowerHemisphere(uN: number, uE: number, uD: number): DiskPt {
  const len = Math.hypot(uN, uE, uD) || 1;
  let n = uN / len;
  let e = uE / len;
  let d = uD / len;
  if (d < 0) {
    n = -n;
    e = -e;
    d = -d;
  }
  const denom = Math.sqrt(1 + d);
  return { x: e / denom, y: n / denom };
}

/**
 * Inverse Lambert equal-area projection from unit stereonet disk (x, y) back to lower-hemisphere unit ray.
 */
function unprojectDisk(x: number, y: number): [number, number, number] {
  const r2 = Math.min(1, x * x + y * y);
  const scale = Math.sqrt(Math.max(0, 2 - r2));
  return [y * scale, x * scale, 1 - r2];
}

function projectAxis(axis: PrincipalAxis): DiskPt {
  const tr = axis.trendDeg * DEG2RAD;
  const pl = axis.plungeDeg * DEG2RAD;
  const cosPl = Math.cos(pl);
  return projectLowerHemisphere(cosPl * Math.cos(tr), cosPl * Math.sin(tr), Math.sin(pl));
}

function diskToSvg(pt: DiskPt, cx: number, cy: number, radius: number): [number, number] {
  return [cx + pt.x * radius, cy - pt.y * radius];
}

function pointsToSvgPath(pts: DiskPt[], cx: number, cy: number, radius: number, close = false): string {
  if (pts.length === 0) return '';
  let d = '';
  for (let i = 0; i < pts.length; i++) {
    const [sx, sy] = diskToSvg(pts[i], cx, cy, radius);
    d += i === 0 ? `M${sx.toFixed(2)} ${sy.toFixed(2)}` : ` L${sx.toFixed(2)} ${sy.toFixed(2)}`;
  }
  if (close) d += ' Z';
  return d;
}

/**
 * Evaluates a point along a nodal plane's lower-hemisphere great circle at parameter theta in [0, PI].
 *   theta = 0   => strike rim endpoint (az = strike)
 *   theta = PI/2 => deepest down-dip point
 *   theta = PI  => antipodal strike rim endpoint (az = strike + 180°)
 */
function evalNodalGreatCircle(plane: NodalPlane, theta: number): [number, number, number] {
  const phi = wrapAzimuth360(plane.strikeDeg) * DEG2RAD;
  const delta = Math.max(0, Math.min(90, plane.dipDeg)) * DEG2RAD;

  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const cosD = Math.cos(delta);
  const sinD = Math.sin(delta);

  // Strike unit vector s and down-dip unit vector w (w_D = +sinD >= 0)
  const sN = cosP;
  const sE = sinP;
  const wN = -cosD * sinP;
  const wE = cosD * cosP;
  const wD = sinD;

  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  return [ct * sN + st * wN, ct * sE + st * wE, st * wD];
}

function sampleNodalArc(plane: NodalPlane, tStart: number, tEnd: number, steps = 28): DiskPt[] {
  const pts: DiskPt[] = [];
  for (let i = 0; i <= steps; i++) {
    const theta = tStart + ((tEnd - tStart) * i) / steps;
    const [uN, uE, uD] = evalNodalGreatCircle(plane, theta);
    pts.push(projectLowerHemisphere(uN, uE, uD));
  }
  return pts;
}

/**
 * Samples the outer stereonet rim clockwise in compass azimuth from azStartDeg to azEndDeg (delta > 0).
 */
function sampleRimArc(azStartDeg: number, deltaDeg: number, steps = 24): DiskPt[] {
  const pts: DiskPt[] = [];
  for (let i = 0; i <= steps; i++) {
    const az = (azStartDeg + (deltaDeg * i) / steps) * DEG2RAD;
    pts.push({ x: Math.sin(az), y: Math.cos(az) });
  }
  return pts;
}

function polygonCentroid(pts: DiskPt[]): DiskPt {
  if (pts.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

/**
 * Computes exact closed vector polygons for the compressional (P-wave first-motion > 0)
 * quadrants of ANY double-couple focal mechanism on a lower-hemisphere equal-area stereonet.
 */
function buildCompressionalQuadrantPolygons(mechanism: FocalMechanism): DiskPt[][] {
  const { plane1, plane2, tensor } = mechanism;
  const polygons: DiskPt[][] = [];

  const testAndPush = (poly: DiskPt[], testPt?: DiskPt): void => {
    if (poly.length < 3) return;
    const probe = testPt ?? polygonCentroid(poly);
    const [uN, uE, uD] = unprojectDisk(probe.x, probe.y);
    if (evaluatePWavePolarity(tensor, uN, uE, uD) > 0) {
      polygons.push(poly);
    }
  };

  // Special case 1: Nearly horizontal fault plane (dip < 0.8°) -> the vertical auxiliary plane splits disk into 2 semicircles
  if (plane1.dipDeg < 0.8 || plane2.dipDeg < 0.8) {
    const vertPlane = plane1.dipDeg >= plane2.dipDeg ? plane1 : plane2;
    const az0 = wrapAzimuth360(vertPlane.strikeDeg);
    const diam = sampleNodalArc(vertPlane, 0, Math.PI, 24);
    const rimA = sampleRimArc(az0 + 180, 180, 24);
    const polyA = [...diam, ...rimA.slice(1)];
    const midAzA = (az0 + 270) * DEG2RAD;
    testAndPush(polyA, { x: 0.5 * Math.sin(midAzA), y: 0.5 * Math.cos(midAzA) });

    const rimB = sampleRimArc(az0, 180, 24);
    const polyB = [...diam.slice().reverse(), ...rimB.slice(1)];
    const midAzB = (az0 + 90) * DEG2RAD;
    testAndPush(polyB, { x: 0.5 * Math.sin(midAzB), y: 0.5 * Math.cos(midAzB) });
    return polygons;
  }

  // Compute exact null axis B = n x d oriented into lower hemisphere (bD >= 0)
  const { normal: n, slip: d } = planeToNormalAndSlip(plane1);
  let bN = n[1] * d[2] - n[2] * d[1];
  let bE = n[2] * d[0] - n[0] * d[2];
  let bD = n[0] * d[1] - n[1] * d[0];
  const bLen = Math.hypot(bN, bE, bD) || 1;
  bN /= bLen;
  bE /= bLen;
  bD /= bLen;
  if (bD < 0) {
    bN = -bN;
    bE = -bE;
    bD = -bD;
  }

  // Special case 2: Pure dip-slip (thrust or normal) where null axis B lies on the outer rim (bD < 0.025)
  if (bD < 0.025) {
    const az0 = wrapAzimuth360(plane1.strikeDeg);
    const arc1 = sampleNodalArc(plane1, 0, Math.PI, 32);

    // Align plane2's arc direction so it starts near az0 and ends near az0 + 180°
    const diff = Math.abs((((plane2.strikeDeg - az0) % 360) + 540) % 360 - 180);
    const arc2 =
      diff < 90
        ? sampleNodalArc(plane2, 0, Math.PI, 32)
        : sampleNodalArc(plane2, Math.PI, 0, 32);

    // Signed offset of each arc's midpoint perpendicular to strike (+ = right side, - = left side)
    const rightAz = (az0 + 90) * DEG2RAD;
    const rx = Math.sin(rightAz);
    const ry = Math.cos(rightAz);
    const mid1 = arc1[Math.floor(arc1.length / 2)];
    const mid2 = arc2[Math.floor(arc2.length / 2)];
    const off1 = mid1.x * rx + mid1.y * ry;
    const off2 = mid2.x * rx + mid2.y * ry;

    const rightArc = off1 >= off2 ? arc1 : arc2;
    const leftArc = off1 >= off2 ? arc2 : arc1;
    const rightMid = off1 >= off2 ? mid1 : mid2;
    const leftMid = off1 >= off2 ? mid2 : mid1;

    // Region 1: Central lens bounded by rightArc (0 -> PI) and leftArc (PI -> 0)
    const lensPoly = [...rightArc, ...leftArc.slice().reverse().slice(1)];
    const lensProbe: DiskPt = {
      x: (rightMid.x + leftMid.x) * 0.5,
      y: (rightMid.y + leftMid.y) * 0.5,
    };
    testAndPush(lensPoly, lensProbe);

    // Region 2: Right crescent bounded by rim (az0 -> az0+180) and rightArc reversed
    const rimRight = sampleRimArc(az0, 180, 28);
    const rightPoly = [...rimRight, ...rightArc.slice().reverse().slice(1)];
    const rightRimMid: DiskPt = { x: rx, y: ry };
    testAndPush(rightPoly, {
      x: (rightMid.x + rightRimMid.x) * 0.5,
      y: (rightMid.y + rightRimMid.y) * 0.5,
    });

    // Region 3: Left crescent bounded by leftArc (0 -> PI) and rim (az0+180 -> az0+360)
    const rimLeft = sampleRimArc(az0 + 180, 180, 28);
    const leftPoly = [...leftArc, ...rimLeft.slice(1)];
    const leftRimMid: DiskPt = { x: -rx, y: -ry };
    testAndPush(leftPoly, {
      x: (leftMid.x + leftRimMid.x) * 0.5,
      y: (leftMid.y + leftRimMid.y) * 0.5,
    });

    return polygons;
  }

  // General case: Null axis B lies strictly inside the lower hemisphere -> 4 exact sectors radiating from B
  const findThetaB = (plane: NodalPlane): number => {
    const phi = wrapAzimuth360(plane.strikeDeg) * DEG2RAD;
    const delta = plane.dipDeg * DEG2RAD;
    const sN = Math.cos(phi);
    const sE = Math.sin(phi);
    const wN = -Math.cos(delta) * Math.sin(phi);
    const wE = Math.cos(delta) * Math.cos(phi);
    const wD = Math.sin(delta);
    const dotS = bN * sN + bE * sE;
    const dotW = bN * wN + bE * wE + bD * wD;
    let theta = Math.atan2(dotW, dotS);
    if (theta < 0) theta += Math.PI;
    return Math.max(0.02, Math.min(Math.PI - 0.02, theta));
  };

  const t1B = findThetaB(plane1);
  const t2B = findThetaB(plane2);

  interface HalfRay {
    rimAzDeg: number;
    ptsFromB: DiskPt[];
  }

  const rays: HalfRay[] = [
    { rimAzDeg: wrapAzimuth360(plane1.strikeDeg), ptsFromB: sampleNodalArc(plane1, t1B, 0, 20) },
    { rimAzDeg: wrapAzimuth360(plane1.strikeDeg + 180), ptsFromB: sampleNodalArc(plane1, t1B, Math.PI, 20) },
    { rimAzDeg: wrapAzimuth360(plane2.strikeDeg), ptsFromB: sampleNodalArc(plane2, t2B, 0, 20) },
    { rimAzDeg: wrapAzimuth360(plane2.strikeDeg + 180), ptsFromB: sampleNodalArc(plane2, t2B, Math.PI, 20) },
  ];

  rays.sort((a, b) => a.rimAzDeg - b.rimAzDeg);

  for (let k = 0; k < 4; k++) {
    const rA = rays[k];
    const rB = rays[(k + 1) % 4];
    let deltaAz = rB.rimAzDeg - rA.rimAzDeg;
    if (deltaAz <= 0) deltaAz += 360;
    if (deltaAz < 0.5) continue;

    const rimPts = sampleRimArc(rA.rimAzDeg, deltaAz, Math.max(6, Math.ceil(deltaAz / 8)));
    const sectorPoly: DiskPt[] = [
      ...rA.ptsFromB,
      ...rimPts.slice(1),
      ...rB.ptsFromB.slice().reverse().slice(1),
    ];

    // Evaluate polarity cleanly at an interior point pulled slightly inward from the rim midpoint toward B
    const bDisk = rA.ptsFromB[0];
    const midAz = (rA.rimAzDeg + deltaAz * 0.5) * DEG2RAD;
    const rimMidX = Math.sin(midAz);
    const rimMidY = Math.cos(midAz);
    const probePt: DiskPt = {
      x: bDisk.x * 0.35 + rimMidX * 0.65,
      y: bDisk.y * 0.35 + rimMidY * 0.65,
    };
    testAndPush(sectorPoly, probePt);
  }

  return polygons;
}

/**
 * M25 — Renders an exact lower-hemisphere equal-area stereonet Vector SVG "Beachball" focal mechanism diagram
 * showing shaded compressional quadrants, both nodal plane great circles, P & T principal axes, and North tick.
 */
export function renderBeachballSvg(mechanism: FocalMechanism, size = 96): string {
  const vb = 100;
  const cx = 50;
  const cy = 50;
  const r = 40;
  const clipId = `bb-clip-${mechanism.eventId}`;

  const compPolys = buildCompressionalQuadrantPolygons(mechanism);
  const compPathsSvg = compPolys
    .map(
      (poly) =>
        `<path d="${pointsToSvgPath(poly, cx, cy, r, true)}" fill="${mechanism.accentColor}" fill-opacity="0.92"/>`
    )
    .join('\n      ');

  const np1Pts = sampleNodalArc(mechanism.plane1, 0, Math.PI, 40);
  const np2Pts = sampleNodalArc(mechanism.plane2, 0, Math.PI, 40);
  const np1Path = pointsToSvgPath(np1Pts, cx, cy, r, false);
  const np2Path = pointsToSvgPath(np2Pts, cx, cy, r, false);

  const [px, py] = diskToSvg(projectAxis(mechanism.pAxis), cx, cy, r);
  const [tx, ty] = diskToSvg(projectAxis(mechanism.tAxis), cx, cy, r);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${size}" height="${size}" role="img" aria-label="Focal mechanism beachball diagram for ${mechanism.regime}">
  <defs>
    <clipPath id="${clipId}">
      <circle cx="${cx}" cy="${cy}" r="${r}"/>
    </clipPath>
    <radialGradient id="bb-shade-${mechanism.eventId}" cx="36%" cy="32%" r="72%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.14"/>
      <stop offset="65%" stop-color="#000000" stop-opacity="0.0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.34"/>
    </radialGradient>
  </defs>
  <line x1="50" y1="3.5" x2="50" y2="8.5" stroke="#fbbf24" stroke-width="1.5" stroke-linecap="round"/>
  <text x="50" y="97.5" text-anchor="middle" fill="#64748b" font-size="6.4" font-family="ui-monospace, monospace">LOWER HEMISPHERE</text>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="#e2e8f0"/>
  <g clip-path="url(#${clipId})">
      ${compPathsSvg}
      <path d="${np1Path}" fill="none" stroke="#0f172a" stroke-width="1.8" stroke-linecap="round"/>
      <path d="${np2Path}" fill="none" stroke="#0f172a" stroke-width="1.45" stroke-dasharray="3.2 2" stroke-linecap="round"/>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#bb-shade-${mechanism.eventId})"/>
  </g>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#94a3b8" stroke-width="1.5"/>
  <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.4" fill="#f8fafc" stroke="#0f172a" stroke-width="1.3"/>
  <text x="${(px + 5.2).toFixed(1)}" y="${(py + 2.4).toFixed(1)}" fill="#0f172a" stroke="#f8fafc" stroke-width="1.8" paint-order="stroke" font-size="7.2" font-weight="700" font-family="ui-monospace, monospace">P</text>
  <circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="3.4" fill="#0f172a" stroke="#f8fafc" stroke-width="1.2"/>
  <text x="${(tx + 5.2).toFixed(1)}" y="${(ty + 2.4).toFixed(1)}" fill="#f8fafc" stroke="#0f172a" stroke-width="1.8" paint-order="stroke" font-size="7.2" font-weight="700" font-family="ui-monospace, monospace">T</text>
</svg>`;
}
