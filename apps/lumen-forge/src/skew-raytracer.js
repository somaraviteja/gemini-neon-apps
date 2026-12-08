/**
 * LumenForge — Exact 3D Analytical Skew-Ray Tracer & Sagittal/Tangential Astigmatism Analyzer (M10)
 *
 * Coordinate System (aligned 1:1 with LumenForge optical bench):
 * - x : Optical axis (rail coordinate, left -> right, mm)
 * - y : Tangential / meridional transverse height (vertical on bench, mm)
 * - z : Sagittal / out-of-plane transverse coordinate (horizontal perpendicular to bench, mm)
 *
 * Capabilities:
 * - Exact 3D vector Snell's law & Fresnel reflection/refraction with unit-length & coplanarity invariants
 * - Analytical 3D ray intersection for spherical, conic-aspheric, cylindrical (anamorphic),
 *   cemented doublet, circular/polygonal iris diaphragm, extruded prism, and mirror surfaces
 * - 2D Hexapolar / concentric entrance pupil sampling with real chief-ray stop aiming
 * - Genuine 2D Sensor Spot Diagrams (coma tails, sagittal vs tangential astigmatic lines,
 *   and physical cat's-eye mechanical vignetting across field angles 0°, 7°, 14°)
 * - Differential Coddington/skew-ray Field Curvature & Astigmatism curves:
 *   Z_Tangential(θ), Z_Sagittal(θ), and exact Petzval surface Z_Petzval(θ)
 * - Polychromatic Sagittal vs. Tangential MTF curves alongside physical diffraction limit
 */

import { refractiveIndex, FRAUNHOFER, wavelengthToRGB } from './sellmeier.js';
import {
  safeHalfAperture,
  surfaceSag,
  surfaceSagSlopeOverR,
  normalizeAsphere,
  computeFresnel,
  getPrismVertices,
} from './raytracer.js';
import { computeParaxialABCD } from './sensor.js';
import {
  normalizeDiffractionOrders,
  gratingDiffract3D,
  computeGratingBlazeEfficiency,
  zonePlateDiffract3D,
  computeZonePlateEfficiency,
} from './diffractive.js';
import {
  normalizeGrinSurface,
  evaluateGrinField,
  intersectGrinSlab3D,
  integrateGrinRay3D,
} from './grin.js';

const SKEW_EPS = 1e-5;
const SKEW_PLANO_R_LIMIT = 1e5;

/**
 * Exact 3D vector Snell's law refraction & reflection.
 *
 * @param {number} dx - Unit incident ray direction x
 * @param {number} dy - Unit incident ray direction y
 * @param {number} dz - Unit incident ray direction z
 * @param {number} nx - Unit surface normal x (oriented opposing the ray: d·n < 0)
 * @param {number} ny - Unit surface normal y
 * @param {number} nz - Unit surface normal z
 * @param {number} n1 - Incident medium refractive index
 * @param {number} n2 - Transmitted medium refractive index
 */
export function snellRefract3D(dx, dy, dz, nx, ny, nz, n1, n2) {
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const idx = dx / dLen;
  const idy = dy / dLen;
  const idz = dz / dLen;

  const nLen = Math.hypot(nx, ny, nz) || 1;
  let inx = nx / nLen;
  let iny = ny / nLen;
  let inz = nz / nLen;

  let dot = idx * inx + idy * iny + idz * inz;
  if (dot > 0) {
    inx = -inx;
    iny = -iny;
    inz = -inz;
    dot = -dot;
  }

  const cosI = Math.max(0, Math.min(1, -dot));
  const eta = n1 / n2;
  const sin2T = eta * eta * Math.max(0, 1 - cosI * cosI);

  // Exact 3D reflection vector: r = d + 2*cosI*n
  const rxRaw = idx + 2 * cosI * inx;
  const ryRaw = idy + 2 * cosI * iny;
  const rzRaw = idz + 2 * cosI * inz;
  const rLen = Math.hypot(rxRaw, ryRaw, rzRaw) || 1;
  const rx = rxRaw / rLen;
  const ry = ryRaw / rLen;
  const rz = rzRaw / rLen;

  if (sin2T >= 1.0 - 1e-12) {
    return {
      tir: true,
      cosI,
      cosT: 0,
      rx, ry, rz,
      tx: 0, ty: 0, tz: 0,
    };
  }

  const cosT = Math.sqrt(Math.max(0, 1 - sin2T));
  const k = eta * cosI - cosT;
  const txRaw = eta * idx + k * inx;
  const tyRaw = eta * idy + k * iny;
  const tzRaw = eta * idz + k * inz;
  const tLen = Math.hypot(txRaw, tyRaw, tzRaw) || 1;

  return {
    tir: false,
    cosI,
    cosT,
    rx, ry, rz,
    tx: txRaw / tLen,
    ty: tyRaw / tLen,
    tz: tzRaw / tLen,
  };
}

/**
 * Generate a 2D hexapolar / concentric entrance pupil sampling grid.
 * Ring 0 has 1 chief ray (0, 0); Ring m has 6*m rays at radius m/rings.
 * Total points = 1 + 3*rings*(rings + 1).
 * Guaranteed 6-fold rotational symmetry & exact mirror symmetry in u (tangential) and v (sagittal).
 *
 * @param {number} rings - Number of concentric rings (default 5 -> 91 pupil rays)
 * @returns {Array<{ u: number, v: number, rho: number, phi: number, ring: number }>}
 */
export function generateHexapolarPupil(rings = 5) {
  const R = Math.max(1, Math.min(12, Math.round(rings)));
  const pts = [{ u: 0, v: 0, rho: 0, phi: 0, ring: 0 }];
  for (let m = 1; m <= R; m++) {
    const rho = m / R;
    const count = 6 * m;
    for (let j = 0; j < count; j++) {
      const phi = (j / count) * Math.PI * 2;
      pts.push({
        u: rho * Math.cos(phi), // tangential (y) normalized coordinate
        v: rho * Math.sin(phi), // sagittal (z) normalized coordinate
        rho,
        phi,
        ring: m,
      });
    }
  }
  return pts;
}

/**
 * Test if transverse point (dy, dz) lies inside a circular or regular N-blade polygonal iris opening.
 * Inradius = innerRadius; as blades -> infinity, approaches exact circle rho <= innerRadius.
 */
export function isInsideIrisAperture(dy, dz, innerRadius, blades = 0) {
  const rho = Math.hypot(dy, dz);
  if (rho <= 1e-12) return true;
  if (!blades || blades < 3 || blades > 24) {
    return rho <= innerRadius + 1e-7;
  }
  const sector = (2 * Math.PI) / blades;
  const halfSector = sector * 0.5;
  let phi = Math.atan2(dz, dy);
  if (phi < 0) phi += Math.PI * 2;
  const localPhi = ((phi + halfSector) % sector) - halfSector;
  const apothemDist = rho * Math.cos(localPhi);
  return apothemDist <= innerRadius + 1e-7;
}

/**
 * Compile high-level LumenForge optical elements into analytical 3D surfaces,
 * including spherical/conic-aspheric caps, cylindrical anamorphic surfaces,
 * circular/polygonal iris stops, lens mounting baffles for cat's-eye vignetting,
 * extruded prisms, and rotated 3D mirrors.
 */
export function compileOpticalSystem3D(elements, options = {}) {
  const surfaces = [];
  const coatingOverride = options.coatingOverride ?? null;
  const usePolygonalIris = options.polygonalIris ?? false;

  for (const el of elements) {
    if (el.enabled === false) continue;
    const coating = coatingOverride !== null ? coatingOverride : (el.coating || 'none');
    const coatingLambdaNm = el.coatingLambdaNm || 550;
    const coatingStack = coatingOverride !== null ? null : (Array.isArray(el.coatingStack) ? el.coatingStack : null);
    const z0 = el.z || 0;

    if (el.type === 'lens') {
      const t = Math.max(0.8, el.thickness ?? 6);
      const xv1 = el.x - t * 0.5;
      const xv2 = el.x + t * 0.5;
      const y0 = el.y || 0;
      const k1 = el.k1 || 0;
      const k2 = el.k2 || 0;
      const asph1 = normalizeAsphere(el.asph1);
      const asph2 = normalizeAsphere(el.asph2);
      const reqH = (el.diameter || 30) * 0.5;
      const h = Math.min(
        safeHalfAperture(el.r1, reqH, k1),
        safeHalfAperture(el.r2, reqH, k2)
      );
      const cylAxis = el.cylindrical === 'y' || el.cylindrical === 'z'
        ? el.cylindrical
        : (el.cylindrical === true ? 'y' : null);
      const kind = cylAxis ? 'cylindrical3d' : 'conic3d';

      const tempC = el.temperatureC ?? 20;
      const dn = el.dn ?? 0;
      const degToRad = Math.PI / 180;
      const tiltY1 = ((el.tiltY1Deg ?? el.tiltYDeg ?? 0) * degToRad);
      const tiltZ1 = ((el.tiltZ1Deg ?? el.tiltZDeg ?? 0) * degToRad);
      const tiltY2 = ((el.tiltY2Deg ?? el.tiltYDeg ?? 0) * degToRad);
      const tiltZ2 = ((el.tiltZ2Deg ?? el.tiltZDeg ?? 0) * degToRad);

      surfaces.push({
        kind,
        cylAxis,
        elementId: el.id,
        xv: xv1,
        y0: y0 + (el.y1 || 0),
        z0: z0 + (el.z1 || 0),
        r: el.r1 || 0,
        k: k1,
        asph: asph1,
        halfAperture: h,
        leftGlass: 'AIR',
        rightGlass: el.glass || 'N-BK7',
        leftDn: 0,
        rightDn: dn,
        temperatureC: tempC,
        tiltYRad: tiltY1,
        tiltZRad: tiltZ1,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      surfaces.push({
        kind,
        cylAxis,
        elementId: el.id,
        xv: xv2,
        y0: y0 + (el.y2 || 0),
        z0: z0 + (el.z2 || 0),
        r: el.r2 || 0,
        k: k2,
        asph: asph2,
        halfAperture: h,
        leftGlass: el.glass || 'N-BK7',
        rightGlass: 'AIR',
        leftDn: dn,
        rightDn: 0,
        temperatureC: tempC,
        tiltYRad: tiltY2,
        tiltZRad: tiltZ2,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      // Lens mounting baffle at element center for physical cat's-eye mechanical vignetting
      surfaces.push({
        kind: 'annulus3d',
        elementId: el.id,
        xv: el.x,
        y0,
        z0,
        innerRadius: h * 1.005,
        outerRadius: Math.max(h + 36, 72),
      });

      // Cylindrical lens barrel wall
      const xEdge1 = xv1 + surfaceSag(el.r1, h, k1, asph1);
      const xEdge2 = xv2 + surfaceSag(el.r2, h, k2, asph2);
      if (xEdge2 > xEdge1 + 0.08) {
        surfaces.push({
          kind: 'barrel3d',
          elementId: el.id,
          x1: xEdge1,
          x2: xEdge2,
          y0,
          z0,
          radius: h * 1.005,
        });
      }
    } else if (el.type === 'doublet') {
      const t1 = Math.max(0.8, el.t1 ?? 6);
      const t2 = Math.max(0.8, el.t2 ?? 3.5);
      const totalT = t1 + t2;
      const xv1 = el.x - totalT * 0.5;
      const xv2 = xv1 + t1;
      const xv3 = xv2 + t2;
      const y0 = el.y || 0;
      const k1 = el.k1 || 0;
      const k2 = el.k2 || 0;
      const k3 = el.k3 || 0;
      const asph1 = normalizeAsphere(el.asph1);
      const asph2 = normalizeAsphere(el.asph2);
      const asph3 = normalizeAsphere(el.asph3);
      const reqH = (el.diameter || 30) * 0.5;
      const h = Math.min(
        safeHalfAperture(el.r1, reqH, k1),
        safeHalfAperture(el.r2, reqH, k2),
        safeHalfAperture(el.r3, reqH, k3)
      );
      const tempC = el.temperatureC ?? 20;
      const dn1 = el.dn1 ?? el.dn ?? 0;
      const dn2 = el.dn2 ?? 0;
      const degToRad = Math.PI / 180;
      const tiltY1 = ((el.tiltY1Deg ?? el.tiltYDeg ?? 0) * degToRad);
      const tiltZ1 = ((el.tiltZ1Deg ?? el.tiltZDeg ?? 0) * degToRad);
      const tiltY2 = ((el.tiltY2Deg ?? el.tiltYDeg ?? 0) * degToRad);
      const tiltZ2 = ((el.tiltZ2Deg ?? el.tiltZDeg ?? 0) * degToRad);
      const tiltY3 = ((el.tiltY3Deg ?? el.tiltYDeg ?? 0) * degToRad);
      const tiltZ3 = ((el.tiltZ3Deg ?? el.tiltZDeg ?? 0) * degToRad);

      surfaces.push({
        kind: 'conic3d',
        elementId: el.id,
        xv: xv1,
        y0: y0 + (el.y1 || 0),
        z0: z0 + (el.z1 || 0),
        r: el.r1 || 0,
        k: k1,
        asph: asph1,
        halfAperture: h,
        leftGlass: 'AIR',
        rightGlass: el.glass1 || 'N-BK7',
        leftDn: 0,
        rightDn: dn1,
        temperatureC: tempC,
        tiltYRad: tiltY1,
        tiltZRad: tiltZ1,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      surfaces.push({
        kind: 'conic3d',
        elementId: el.id,
        xv: xv2,
        y0: y0 + (el.y2 || 0),
        z0: z0 + (el.z2 || 0),
        r: el.r2 || 0,
        k: k2,
        asph: asph2,
        halfAperture: h,
        leftGlass: el.glass1 || 'N-BK7',
        rightGlass: el.glass2 || 'N-SF11',
        leftDn: dn1,
        rightDn: dn2,
        temperatureC: tempC,
        tiltYRad: tiltY2,
        tiltZRad: tiltZ2,
        coating: 'none',
        coatingLambdaNm,
        coatingStack: null,
      });

      surfaces.push({
        kind: 'conic3d',
        elementId: el.id,
        xv: xv3,
        y0: y0 + (el.y3 || 0),
        z0: z0 + (el.z3 || 0),
        r: el.r3 || 0,
        k: k3,
        asph: asph3,
        halfAperture: h,
        leftGlass: el.glass2 || 'N-SF11',
        rightGlass: 'AIR',
        leftDn: dn2,
        rightDn: 0,
        temperatureC: tempC,
        tiltYRad: tiltY3,
        tiltZRad: tiltZ3,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      surfaces.push({
        kind: 'annulus3d',
        elementId: el.id,
        xv: el.x,
        y0,
        z0,
        innerRadius: h * 1.005,
        outerRadius: Math.max(h + 36, 72),
      });

      const xEdge1 = xv1 + surfaceSag(el.r1, h, k1, asph1);
      const xEdge3 = xv3 + surfaceSag(el.r3, h, k3, asph3);
      if (xEdge3 > xEdge1 + 0.08) {
        surfaces.push({
          kind: 'barrel3d',
          elementId: el.id,
          x1: xEdge1,
          x2: xEdge3,
          y0,
          z0,
          radius: h * 1.005,
        });
      }
    } else if (el.type === 'aperture') {
      const innerR = Math.max(0.5, (el.diameter ?? 22) * 0.5);
      const outerR = Math.max(innerR + 24, (el.outerDiameter ?? 54) * 0.5, 72);
      surfaces.push({
        kind: 'iris3d',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        z0,
        innerRadius: innerR,
        outerRadius: outerR,
        blades: usePolygonalIris ? (el.blades || 0) : 0,
      });
    } else if (el.type === 'mirror') {
      const rot = ((el.rotation || 0) * Math.PI) / 180;
      surfaces.push({
        kind: 'mirror3d',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        z0,
        r: el.r || 0,
        k: el.k || 0,
        asph: normalizeAsphere(el.asph),
        rotation: rot,
        cosR: Math.cos(rot),
        sinR: Math.sin(rot),
        halfAperture: safeHalfAperture(el.r, (el.diameter || 34) * 0.5, el.k || 0),
        reflectivity: el.reflectivity ?? 0.96,
      });
    } else if (el.type === 'prism') {
      const verts = getPrismVertices(el);
      const halfZ = (el.size || 40) * 0.65;
      const tempC = el.temperatureC ?? 20;
      const dn = el.dn ?? 0;
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        const ex = b.x - a.x;
        const ey = b.y - a.y;
        const len = Math.hypot(ex, ey);
        if (len < 1e-6) continue;
        surfaces.push({
          kind: 'prism_face3d',
          elementId: el.id,
          x1: a.x, y1: a.y,
          x2: b.x, y2: b.y,
          z0,
          halfZ,
          nx: ey / len,
          ny: -ex / len,
          nz: 0,
          glass: el.glass || 'N-SF11',
          dn,
          temperatureC: tempC,
          coating,
          coatingLambdaNm,
          coatingStack,
        });
      }
    } else if (el.type === 'grating') {
      const rot = ((el.rotation || 0) * Math.PI) / 180;
      const halfAperture = Math.max(2, (el.diameter || 38) * 0.5);
      const mode = el.mode === 'reflection' ? 'reflection' : 'transmission';
      const orders = normalizeDiffractionOrders(el.orders, [-1, 0, 1, 2]);
      // Choose primary order for single-branch 3D skew trace (prefer +1, else first non-zero, else 0)
      const primaryOrder = orders.includes(1)
        ? 1
        : (orders.find((m) => m !== 0) ?? orders[0] ?? 0);
      surfaces.push({
        kind: 'grating3d',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        z0,
        rotation: rot,
        cosR: Math.cos(rot),
        sinR: Math.sin(rot),
        halfAperture,
        mode,
        linesPerMm: Math.max(10, Number(el.linesPerMm) || 600),
        orders,
        primaryOrder,
        blazeAngleDeg: Number.isFinite(el.blazeAngleDeg) ? el.blazeAngleDeg : (mode === 'reflection' ? 12 : 20),
        blazeIndex: Number.isFinite(el.blazeIndex) ? el.blazeIndex : 1.52,
        efficiency: Math.max(0.05, Math.min(1.0, el.efficiency ?? (mode === 'reflection' ? 0.92 : 0.96))),
      });
    } else if (el.type === 'zoneplate') {
      const halfAperture = Math.max(2, (el.diameter || 40) * 0.5);
      const order = Number.isFinite(el.order) ? Math.round(el.order) : 1;
      surfaces.push({
        kind: 'zoneplate3d',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        z0,
        halfAperture,
        focalLength0: Number.isFinite(el.focalLength0) ? el.focalLength0 : 120,
        designWavelengthNm: Number.isFinite(el.designWavelengthNm) ? el.designWavelengthNm : FRAUNHOFER.d,
        order,
        doeProfile: el.doeProfile === 'binary' ? 'binary' : 'kinoform',
        efficiency: Math.max(0.05, Math.min(1.0, el.efficiency ?? 0.98)),
      });
      surfaces.push({
        kind: 'annulus3d',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        z0,
        innerRadius: halfAperture * 1.005,
        outerRadius: Math.max(halfAperture + 36, 72),
      });
    } else if (el.type === 'grin') {
      surfaces.push(normalizeGrinSurface(el, { coatingOverride, is3D: true }));
    }
  }

  return surfaces;
}

/**
 * Exact 3D damped Newton-Raphson intersection of a 3D skew ray with a rotationally symmetric
 * ISO 10110 even-order polynomial asphere:
 *   f(t) = (ox + t*dx - xv) - z(sqrt((y(t)-y0)^2 + (z(t)-z0)^2)) = 0
 * Converges to |f(t)| < 1e-12 mm (strictly < 1e-9 mm) with exact 3D analytical unit normal.
 */
function intersectEvenAsphere3D(ox, oy, oz, dx, dy, dz, xv, y0, z0, r, k, halfAperture, asph) {
  const hasCurv = Boolean(r && Number.isFinite(r) && Math.abs(r) < SKEW_PLANO_R_LIMIT);
  const c = hasCurv ? 1 / r : 0;
  const kp1 = 1 + k;

  const guesses = [];
  const pushGuess = (t0) => {
    if (!Number.isFinite(t0) || t0 <= SKEW_EPS) return;
    for (let i = 0; i < guesses.length; i++) {
      if (Math.abs(guesses[i] - t0) < 0.25) return;
    }
    guesses.push(t0);
  };

  if (hasCurv) {
    const ux = ox - xv;
    const uy = oy - y0;
    const uz = oz - z0;
    const A = c * (kp1 * dx * dx + dy * dy + dz * dz);
    const B = 2 * (c * (kp1 * ux * dx + uy * dy + uz * dz) - dx);
    const C = c * (kp1 * ux * ux + uy * uy + uz * uz) - 2 * ux;
    if (Math.abs(A) < 1e-12) {
      if (Math.abs(B) > 1e-12) pushGuess(-C / B);
    } else {
      const disc = B * B - 4 * A * C;
      if (disc >= 0) {
        const sqrtD = Math.sqrt(disc);
        let r1 = NaN, r2 = NaN;
        if (Math.abs(B) < 1e-12) {
          r1 = (-B - sqrtD) / (2 * A);
          r2 = (-B + sqrtD) / (2 * A);
        } else {
          const q = -0.5 * (B + (B >= 0 ? sqrtD : -sqrtD));
          if (Math.abs(q) > 1e-15) {
            r1 = q / A;
            r2 = C / q;
          }
        }
        const broadH2 = (halfAperture * 1.45) * (halfAperture * 1.45);
        for (const cand of [r1, r2]) {
          if (!(cand > SKEW_EPS)) continue;
          const cx = ox + cand * dx;
          const cy = oy + cand * dy - y0;
          const cz = oz + cand * dz - z0;
          if (cy * cy + cz * cz <= broadH2 && (1 - c * kp1 * (cx - xv)) > 1e-5) {
            pushGuess(cand);
          }
        }
      }
    }
  }

  if (Math.abs(dx) > 1e-9) {
    pushGuess((xv - ox) / dx);
    const rimSag = surfaceSag(r, halfAperture, k, asph);
    if (Math.abs(rimSag) > 0.2) {
      pushGuess((xv + rimSag - ox) / dx);
    }
  }

  const maxStep = Math.max(40, halfAperture * 3);
  const maxH2 = (halfAperture + 1e-7) * (halfAperture + 1e-7);
  let best = null;

  for (let gi = 0; gi < guesses.length; gi++) {
    let t = guesses[gi];
    let dy0 = oy + t * dy - y0;
    let dz0 = oz + t * dz - z0;
    if (hasCurv && 1 - kp1 * c * c * (dy0 * dy0 + dz0 * dz0) <= 1e-10) continue;

    let converged = false;
    let lastAbsF = Infinity;

    for (let iter = 0; iter < 32; iter++) {
      dy0 = oy + t * dy - y0;
      dz0 = oz + t * dz - z0;
      const rho2 = dy0 * dy0 + dz0 * dz0;
      const alpha = surfaceSagSlopeOverR(r, rho2, k, asph);
      if (alpha === null) break;

      const rho = Math.sqrt(rho2);
      const f = (ox + t * dx - xv) - surfaceSag(r, rho, k, asph);
      const absF = Math.abs(f);
      lastAbsF = absF;
      if (absF < 1e-12) {
        converged = true;
        break;
      }

      const fp = dx - alpha * (dy0 * dy + dz0 * dz);
      if (!Number.isFinite(fp) || Math.abs(fp) < 1e-12) break;

      let step = f / fp;
      if (step > maxStep) step = maxStep;
      else if (step < -maxStep) step = -maxStep;

      let accepted = false;
      let usedStep = step;
      for (let bt = 0; bt < 6; bt++) {
        const tCand = t - usedStep;
        const yCand = oy + tCand * dy - y0;
        const zCand = oz + tCand * dz - z0;
        const r2Cand = yCand * yCand + zCand * zCand;
        if (!hasCurv || 1 - kp1 * c * c * r2Cand > 1e-10) {
          const fCand = (ox + tCand * dx - xv) - surfaceSag(r, Math.sqrt(r2Cand), k, asph);
          if (Math.abs(fCand) < absF || Math.abs(fCand) < 1e-12 || Math.abs(usedStep) < 1e-12) {
            t = tCand;
            lastAbsF = Math.abs(fCand);
            accepted = true;
            break;
          }
        }
        usedStep *= 0.5;
      }

      if (!accepted) break;
      if (Math.abs(usedStep) < 1e-12 && lastAbsF < 1e-10) {
        converged = true;
        break;
      }
    }

    if (!converged && lastAbsF >= 1e-9) continue;
    if (!Number.isFinite(t) || t <= SKEW_EPS) continue;

    const x = ox + t * dx;
    const y = oy + t * dy;
    const z = oz + t * dz;
    const fDy = y - y0;
    const fDz = z - z0;
    const rho2 = fDy * fDy + fDz * fDz;
    if (rho2 > maxH2) continue;

    const alpha = surfaceSagSlopeOverR(r, rho2, k, asph);
    if (alpha === null) continue;
    const residual = Math.abs((x - xv) - surfaceSag(r, Math.sqrt(rho2), k, asph));
    if (residual >= 1e-9) continue;

    if (!best || t < best.t) {
      const gy = -alpha * fDy;
      const gz = -alpha * fDz;
      const gLen = Math.hypot(1, gy, gz) || 1;
      best = { t, x, y, z, nx: 1 / gLen, ny: gy / gLen, nz: gz / gLen, residual };
    }
  }

  return best;
}

/**
 * Intersect a 3D ray with a rotationally symmetric conic/spherical or even-order asphere surface:
 *   x - xv = c*rho^2 / (1 + sqrt(1 - (1+k)*c^2*rho^2)) + A4*rho^4 + A6*rho^6 + A8*rho^8 + A10*rho^10
 * Returns { t, x, y, z, nx, ny, nz } with normal pointing in +x direction (left -> right).
 */
function intersectConic3D(ox, oy, oz, dx, dy, dz, xv, y0, z0, r, k, halfAperture, asph = null) {
  const normAsph = asph ? normalizeAsphere(asph) : null;
  if (normAsph) {
    return intersectEvenAsphere3D(ox, oy, oz, dx, dy, dz, xv, y0, z0, r, k, halfAperture, normAsph);
  }

  if (!r || !Number.isFinite(r) || Math.abs(r) >= SKEW_PLANO_R_LIMIT) {
    if (Math.abs(dx) < 1e-12) return null;
    const t = (xv - ox) / dx;
    if (t <= SKEW_EPS) return null;
    const y = oy + t * dy;
    const z = oz + t * dz;
    if (Math.hypot(y - y0, z - z0) > halfAperture + 1e-7) return null;
    return { t, x: xv, y, z, nx: 1, ny: 0, nz: 0 };
  }

  const c = 1 / r;
  const kp1 = 1 + k;
  const ux = ox - xv;
  const uy = oy - y0;
  const uz = oz - z0;

  const A = c * (kp1 * dx * dx + dy * dy + dz * dz);
  const B = 2 * (c * (kp1 * ux * dx + uy * dy + uz * dz) - dx);
  const C = c * (kp1 * ux * ux + uy * uy + uz * uz) - 2 * ux;

  let t1 = NaN;
  let t2 = NaN;
  if (Math.abs(A) < 1e-12) {
    if (Math.abs(B) > 1e-12) t1 = -C / B;
  } else {
    const disc = B * B - 4 * A * C;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    if (Math.abs(B) < 1e-12) {
      t1 = (-B - sqrtD) / (2 * A);
      t2 = (-B + sqrtD) / (2 * A);
    } else {
      const q = -0.5 * (B + (B >= 0 ? sqrtD : -sqrtD));
      if (Math.abs(q) > 1e-15) {
        t1 = q / A;
        t2 = C / q;
      }
    }
  }

  const maxH2 = (halfAperture + 1e-7) * (halfAperture + 1e-7);
  let bestT = Infinity;
  let bestX = 0, bestY = 0, bestZ = 0, bestGx = 0, bestDy0 = 0, bestDz0 = 0;

  for (let idx = 0; idx < 2; idx++) {
    const t = idx === 0 ? t1 : t2;
    if (!(t > SKEW_EPS) || t >= bestT) continue;
    const x = ox + t * dx;
    const y = oy + t * dy;
    const z = oz + t * dz;
    const dy0 = y - y0;
    const dz0 = z - z0;
    if (dy0 * dy0 + dz0 * dz0 > maxH2) continue;

    // Valid vertex branch check
    const gx = 1 - c * kp1 * (x - xv);
    if (gx <= 1e-6) continue;

    bestT = t;
    bestX = x;
    bestY = y;
    bestZ = z;
    bestGx = gx;
    bestDy0 = dy0;
    bestDz0 = dz0;
  }

  if (bestT === Infinity) return null;
  const gy = -c * bestDy0;
  const gz = -c * bestDz0;
  const gLen = Math.hypot(bestGx, gy, gz) || 1;
  return { t: bestT, x: bestX, y: bestY, z: bestZ, nx: bestGx / gLen, ny: gy / gLen, nz: gz / gLen };
}

/**
 * Intersect a 3D ray with a cylindrical lens surface curved along `cylAxis` ('y' or 'z')
 * and flat along the orthogonal transverse axis (supports conic & even-order aspheres).
 */
function intersectCylindrical3D(ox, oy, oz, dx, dy, dz, xv, y0, z0, r, k, halfAperture, cylAxis = 'y', asph = null) {
  const normAsph = asph ? normalizeAsphere(asph) : null;
  const isY = cylAxis !== 'z';

  if (normAsph) {
    // 1D curved even-asphere along cylAxis using exact damped Newton-Raphson
    const hasCurv = Boolean(r && Number.isFinite(r) && Math.abs(r) < SKEW_PLANO_R_LIMIT);
    const c = hasCurv ? 1 / r : 0;
    const kp1 = 1 + k;
    const ut0 = isY ? (oy - y0) : (oz - z0);
    const dt = isY ? dy : dz;
    const guesses = [];
    if (Math.abs(dx) > 1e-9) {
      const tp = (xv - ox) / dx;
      if (tp > SKEW_EPS) guesses.push(tp);
      const rimSag = surfaceSag(r, halfAperture, k, normAsph);
      const tr = (xv + rimSag - ox) / dx;
      if (tr > SKEW_EPS && Math.abs(tr - tp) > 0.25) guesses.push(tr);
    }
    const maxH2 = (halfAperture + 1e-7) * (halfAperture + 1e-7);
    let best = null;
    for (const g0 of guesses) {
      let t = g0;
      let lastAbsF = Infinity;
      for (let iter = 0; iter < 32; iter++) {
        const uVal = ut0 + t * dt;
        const alpha = surfaceSagSlopeOverR(r, uVal * uVal, k, normAsph);
        if (alpha === null) break;
        const f = (ox + t * dx - xv) - surfaceSag(r, uVal, k, normAsph);
        lastAbsF = Math.abs(f);
        if (lastAbsF < 1e-12) break;
        const fp = dx - alpha * uVal * dt;
        if (!Number.isFinite(fp) || Math.abs(fp) < 1e-12) break;
        let step = Math.max(-halfAperture * 3, Math.min(halfAperture * 3, f / fp));
        let ok = false;
        for (let bt = 0; bt < 6; bt++) {
          const tCand = t - step;
          const uCand = ut0 + tCand * dt;
          if (!hasCurv || 1 - kp1 * c * c * uCand * uCand > 1e-10) {
            const fCand = (ox + tCand * dx - xv) - surfaceSag(r, uCand, k, normAsph);
            if (Math.abs(fCand) < lastAbsF || Math.abs(fCand) < 1e-12 || Math.abs(step) < 1e-12) {
              t = tCand;
              lastAbsF = Math.abs(fCand);
              ok = true;
              break;
            }
          }
          step *= 0.5;
        }
        if (!ok || (Math.abs(step) < 1e-12 && lastAbsF < 1e-10)) break;
      }
      if (!(t > SKEW_EPS) || lastAbsF >= 1e-9) continue;
      const x = ox + t * dx;
      const y = oy + t * dy;
      const z = oz + t * dz;
      const dy0 = y - y0;
      const dz0 = z - z0;
      if (dy0 * dy0 + dz0 * dz0 > maxH2) continue;
      const uVal = isY ? dy0 : dz0;
      const alpha = surfaceSagSlopeOverR(r, uVal * uVal, k, normAsph);
      if (alpha === null) continue;
      const gy = isY ? -alpha * dy0 : 0;
      const gz = isY ? 0 : -alpha * dz0;
      const gLen = Math.hypot(1, gy, gz) || 1;
      if (!best || t < best.t) {
        best = { t, x, y, z, nx: 1 / gLen, ny: gy / gLen, nz: gz / gLen, residual: lastAbsF };
      }
    }
    return best;
  }

  if (!r || !Number.isFinite(r) || Math.abs(r) >= SKEW_PLANO_R_LIMIT) {
    if (Math.abs(dx) < 1e-12) return null;
    const t = (xv - ox) / dx;
    if (t <= SKEW_EPS) return null;
    const y = oy + t * dy;
    const z = oz + t * dz;
    if (Math.hypot(y - y0, z - z0) > halfAperture + 1e-7) return null;
    return { t, x: xv, y, z, nx: 1, ny: 0, nz: 0 };
  }

  const c = 1 / r;
  const kp1 = 1 + k;
  const ux = ox - xv;
  const ut = isY ? (oy - y0) : (oz - z0);
  const dt = isY ? dy : dz;

  const A = c * (kp1 * dx * dx + dt * dt);
  const B = 2 * (c * (kp1 * ux * dx + ut * dt) - dx);
  const C = c * (kp1 * ux * ux + ut * ut) - 2 * ux;

  let t1 = NaN;
  let t2 = NaN;
  if (Math.abs(A) < 1e-12) {
    if (Math.abs(B) > 1e-12) t1 = -C / B;
  } else {
    const disc = B * B - 4 * A * C;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    if (Math.abs(B) < 1e-12) {
      t1 = (-B - sqrtD) / (2 * A);
      t2 = (-B + sqrtD) / (2 * A);
    } else {
      const q = -0.5 * (B + (B >= 0 ? sqrtD : -sqrtD));
      if (Math.abs(q) > 1e-15) {
        t1 = q / A;
        t2 = C / q;
      }
    }
  }

  const maxH2 = (halfAperture + 1e-7) * (halfAperture + 1e-7);
  let bestT = Infinity;
  let bestX = 0, bestY = 0, bestZ = 0, bestGx = 0, bestDy0 = 0, bestDz0 = 0;

  for (let idx = 0; idx < 2; idx++) {
    const t = idx === 0 ? t1 : t2;
    if (!(t > SKEW_EPS) || t >= bestT) continue;
    const x = ox + t * dx;
    const y = oy + t * dy;
    const z = oz + t * dz;
    const dy0 = y - y0;
    const dz0 = z - z0;
    if (dy0 * dy0 + dz0 * dz0 > maxH2) continue;

    const gx = 1 - c * kp1 * (x - xv);
    if (gx <= 1e-6) continue;

    bestT = t;
    bestX = x;
    bestY = y;
    bestZ = z;
    bestGx = gx;
    bestDy0 = dy0;
    bestDz0 = dz0;
  }

  if (bestT === Infinity) return null;
  const gy = isY ? -c * bestDy0 : 0;
  const gz = isY ? 0 : -c * bestDz0;
  const gLen = Math.hypot(bestGx, gy, gz) || 1;
  return { t: bestT, x: bestX, y: bestY, z: bestZ, nx: bestGx / gLen, ny: gy / gLen, nz: gz / gLen };
}

/**
 * Intersect a 3D ray with a flat annular or polygonal iris stop at x = xv.
 * Returns a hit ONLY when the ray strikes the opaque stop blade (i.e. is vignetted).
 */
function intersectStopPlane3D(ox, oy, oz, dx, dy, dz, surf) {
  if (Math.abs(dx) < 1e-12) return null;
  const t = (surf.xv - ox) / dx;
  if (t <= SKEW_EPS) return null;
  const y = oy + t * dy;
  const z = oz + t * dz;
  const dy0 = y - surf.y0;
  const dz0 = z - surf.z0;
  const rho = Math.hypot(dy0, dz0);
  if (rho > surf.outerRadius) return null;

  const inside = surf.kind === 'iris3d'
    ? isInsideIrisAperture(dy0, dz0, surf.innerRadius, surf.blades)
    : (rho <= surf.innerRadius);

  if (inside) return null;
  return { t, x: surf.xv, y, z, nx: 1, ny: 0, nz: 0 };
}

/**
 * Intersect a 3D ray with a cylindrical absorbing lens barrel wall.
 */
function intersectBarrel3D(ox, oy, oz, dx, dy, dz, surf) {
  const uy = oy - surf.y0;
  const uz = oz - surf.z0;
  const A = dy * dy + dz * dz;
  if (A < 1e-12) return null;
  const B = 2 * (uy * dy + uz * dz);
  const C = uy * uy + uz * uz - surf.radius * surf.radius;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return null;
  const sqrtD = Math.sqrt(disc);
  const t1 = (-B - sqrtD) / (2 * A);
  const t2 = (-B + sqrtD) / (2 * A);
  let bestT = Infinity;
  let bestX = 0;
  for (let idx = 0; idx < 2; idx++) {
    const t = idx === 0 ? t1 : t2;
    if (!(t > SKEW_EPS) || t >= bestT) continue;
    const x = ox + t * dx;
    if (x < surf.x1 - 1e-6 || x > surf.x2 + 1e-6) continue;
    bestT = t;
    bestX = x;
  }
  if (bestT === Infinity) return null;
  return { t: bestT, x: bestX, y: oy + bestT * dy, z: oz + bestT * dz, nx: 0, ny: 0, nz: 0 };
}

/**
 * Intersect a 3D ray with a rotated 3D conic/even-aspheric mirror (rotated in the xy plane around z).
 */
function intersectMirror3D(ox, oy, oz, dx, dy, dz, surf) {
  if (Math.abs(surf.rotation) < 1e-9) {
    return intersectConic3D(ox, oy, oz, dx, dy, dz, surf.xv, surf.y0, surf.z0, surf.r, surf.k, surf.halfAperture, surf.asph);
  }
  const rx = ox - surf.xv;
  const ry = oy - surf.y0;
  const rz = oz - surf.z0;
  const lox = rx * surf.cosR + ry * surf.sinR;
  const loy = -rx * surf.sinR + ry * surf.cosR;
  const ldx = dx * surf.cosR + dy * surf.sinR;
  const ldy = -dx * surf.sinR + dy * surf.cosR;

  const hit = intersectConic3D(lox, loy, rz, ldx, ldy, dz, 0, 0, 0, surf.r, surf.k, surf.halfAperture, surf.asph);
  if (!hit) return null;

  return {
    t: hit.t,
    x: surf.xv + hit.x * surf.cosR - hit.y * surf.sinR,
    y: surf.y0 + hit.x * surf.sinR + hit.y * surf.cosR,
    z: surf.z0 + hit.z,
    nx: hit.nx * surf.cosR - hit.ny * surf.sinR,
    ny: hit.nx * surf.sinR + hit.ny * surf.cosR,
    nz: hit.nz,
  };
}

/**
 * Intersect a 3D ray with an extruded planar prism face parallel to the z-axis.
 */
function intersectPrismFace3D(ox, oy, oz, dx, dy, dz, surf) {
  const sx = surf.x2 - surf.x1;
  const sy = surf.y2 - surf.y1;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const qpx = surf.x1 - ox;
  const qpy = surf.y1 - oy;
  const t = (qpx * sy - qpy * sx) / denom;
  if (t <= SKEW_EPS) return null;
  const u = (qpx * dy - qpy * dx) / denom;
  if (u < -1e-6 || u > 1 + 1e-6) return null;
  const z = oz + t * dz;
  if (Math.abs(z - surf.z0) > surf.halfZ) return null;
  return {
    t,
    x: ox + t * dx,
    y: oy + t * dy,
    z,
    nx: surf.nx,
    ny: surf.ny,
    nz: 0,
  };
}

/**
 * Intersect a 3D ray with a flat (optionally rotated around z) diffraction grating surface.
 */
function intersectGrating3D(ox, oy, oz, dx, dy, dz, surf) {
  const rx = ox - surf.xv;
  const ry = oy - surf.y0;
  const lox = rx * surf.cosR + ry * surf.sinR;
  const loy = -rx * surf.sinR + ry * surf.cosR;
  const ldx = dx * surf.cosR + dy * surf.sinR;
  const ldy = -dx * surf.sinR + dy * surf.cosR;

  if (Math.abs(ldx) < 1e-12) return null;
  const t = -lox / ldx;
  if (t <= SKEW_EPS) return null;
  const ly = loy + t * ldy;
  const z = oz + t * dz;
  const dz0 = z - surf.z0;
  if (Math.hypot(ly, dz0) > surf.halfAperture + 1e-7) return null;

  return {
    t,
    x: surf.xv - ly * surf.sinR,
    y: surf.y0 + ly * surf.cosR,
    z,
    nx: surf.cosR,
    ny: surf.sinR,
    nz: 0,
    tx: -surf.sinR,
    ty: surf.cosR,
    tz: 0,
    gx: 0,
    gy: 0,
    gz: 1,
  };
}

/**
 * Intersect a 3D ray with a flat axial Fresnel Zone Plate / DOE surface.
 */
function intersectZonePlate3D(ox, oy, oz, dx, dy, dz, surf) {
  if (Math.abs(dx) < 1e-12) return null;
  const t = (surf.xv - ox) / dx;
  if (t <= SKEW_EPS) return null;
  const y = oy + t * dy;
  const z = oz + t * dz;
  const yRel = y - surf.y0;
  const zRel = z - surf.z0;
  if (Math.hypot(yRel, zRel) > surf.halfAperture + 1e-7) return null;
  return { t, x: surf.xv, y, z, yRel, zRel, nx: 1, ny: 0, nz: 0 };
}

function intersectTiltedConic3D(ox, oy, oz, dx, dy, dz, surf) {
  const ty = surf.tiltYRad || 0;
  const tz = surf.tiltZRad || 0;
  if (Math.abs(ty) < 1e-12 && Math.abs(tz) < 1e-12) {
    return intersectConic3D(ox, oy, oz, dx, dy, dz, surf.xv, surf.y0, surf.z0, surf.r, surf.k, surf.halfAperture, surf.asph);
  }
  const cy = Math.cos(ty), sy = Math.sin(ty);
  const cz = Math.cos(tz), sz = Math.sin(tz);
  // Translate to vertex frame
  const rx = ox - surf.xv;
  const ry = oy - surf.y0;
  const rz = oz - surf.z0;
  // Rotate world -> local: R_y(-tz) * R_z(-ty)
  const ox1 = rx * cy + ry * sy;
  const oy1 = -rx * sy + ry * cy;
  const lox = ox1 * cz + rz * sz;
  const loy = oy1;
  const loz = -ox1 * sz + rz * cz;

  const dx1 = dx * cy + dy * sy;
  const dy1 = -dx * sy + dy * cy;
  const ldx = dx1 * cz + dz * sz;
  const ldy = dy1;
  const ldz = -dx1 * sz + dz * cz;

  const hit = intersectConic3D(lox, loy, loz, ldx, ldy, ldz, 0, 0, 0, surf.r, surf.k, surf.halfAperture, surf.asph);
  if (!hit) return null;

  // Rotate local -> world: R_z(ty) * R_y(tz)
  const hx1 = hit.x * cz - hit.z * sz;
  const hz1 = hit.x * sz + hit.z * cz;
  const wx = surf.xv + hx1 * cy - hit.y * sy;
  const wy = surf.y0 + hx1 * sy + hit.y * cy;
  const wz = surf.z0 + hz1;

  const nx1 = hit.nx * cz - hit.nz * sz;
  const nz1 = hit.nx * sz + hit.nz * cz;
  const wnx = nx1 * cy - hit.ny * sy;
  const wny = nx1 * sy + hit.ny * cy;
  const wnz = nz1;

  return { t: hit.t, x: wx, y: wy, z: wz, nx: wnx, ny: wny, nz: wnz };
}

/**
 * Unified 3D ray-surface intersection dispatcher.
 */
export function intersectSurface3D(ox, oy, oz, dx, dy, dz, surf) {
  if (surf.kind === 'conic3d') {
    return intersectTiltedConic3D(ox, oy, oz, dx, dy, dz, surf);
  }
  if (surf.kind === 'cylindrical3d') {
    return intersectCylindrical3D(ox, oy, oz, dx, dy, dz, surf.xv, surf.y0, surf.z0, surf.r, surf.k, surf.halfAperture, surf.cylAxis, surf.asph);
  }
  if (surf.kind === 'iris3d' || surf.kind === 'annulus3d') {
    return intersectStopPlane3D(ox, oy, oz, dx, dy, dz, surf);
  }
  if (surf.kind === 'barrel3d') {
    return intersectBarrel3D(ox, oy, oz, dx, dy, dz, surf);
  }
  if (surf.kind === 'mirror3d') {
    return intersectMirror3D(ox, oy, oz, dx, dy, dz, surf);
  }
  if (surf.kind === 'prism_face3d') {
    return intersectPrismFace3D(ox, oy, oz, dx, dy, dz, surf);
  }
  if (surf.kind === 'grating3d') {
    return intersectGrating3D(ox, oy, oz, dx, dy, dz, surf);
  }
  if (surf.kind === 'zoneplate3d') {
    return intersectZonePlate3D(ox, oy, oz, dx, dy, dz, surf);
  }
  if (surf.kind === 'grin3d') {
    return intersectGrinSlab3D(ox, oy, oz, dx, dy, dz, surf);
  }
  return null;
}

/**
 * Trace a single 3D skew ray through a compiled 3D optical system (primary transmitted path).
 *
 * @param {Object} rayInit - { ox, oy, oz, dx, dy, dz, wavelength, intensity }
 * @param {Array} surfaces - Output of compileOpticalSystem3D
 * @param {Object} options - { sensorX, sensorHalfHeight, maxBounces, maxDist, recordSegments, ignoreStops }
 */
export function traceSingleRay3D(rayInit, surfaces, options = {}) {
  const maxBounces = options.maxBounces ?? 18;
  const maxDist = options.maxDist ?? 420;
  const sensorX = options.sensorX ?? 160;
  const sensorHalfHeight = options.sensorHalfHeight ?? 95;
  const recordSegments = Boolean(options.recordSegments);
  const ignoreStops = Boolean(options.ignoreStops);
  const trackOPL = Boolean(options.trackOPL);

  let ox = rayInit.ox;
  let oy = rayInit.oy;
  let oz = rayInit.oz ?? 0;
  const initLen = Math.hypot(rayInit.dx, rayInit.dy, rayInit.dz ?? 0);
  if (!Number.isFinite(initLen) || initLen < 1e-12) {
    return { vignetted: true, sensorHit: null, exitRay: null, segments: [], opl: 0, exitSurface: null };
  }
  let dx = rayInit.dx / initLen;
  let dy = rayInit.dy / initLen;
  let dz = (rayInit.dz ?? 0) / initLen;
  const wavelength = rayInit.wavelength ?? FRAUNHOFER.d;
  let intensity = rayInit.intensity ?? 1.0;

  const segments = recordSegments ? [] : null;
  let sensorHit = null;
  let vignetted = false;
  let inGlass = false;
  let currentGlass = 'AIR';
  let prevX = ox;
  let prevY = oy;
  let prevZ = oz;
  let opl = 0;
  let exitSurface = null;

  for (let bounce = 0; bounce <= maxBounces; bounce++) {
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
        !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) ||
        intensity < 1e-5) {
      vignetted = true;
      break;
    }

    let nearest = null;
    for (let i = 0; i < surfaces.length; i++) {
      const s = surfaces[i];
      if (ignoreStops && (s.kind === 'iris3d' || s.kind === 'annulus3d' || s.kind === 'barrel3d')) {
        continue;
      }
      const hit = intersectSurface3D(ox, oy, oz, dx, dy, dz, s);
      if (hit && hit.t > SKEW_EPS && (!nearest || hit.t < nearest.hit.t)) {
        nearest = { surf: s, hit };
      }
    }

    // Check sensor plane crossing before nearest surface
    if (!sensorHit && Number.isFinite(sensorX) && Math.abs(dx) > 1e-9) {
      const ts = (sensorX - ox) / dx;
      const limitT = nearest ? nearest.hit.t : maxDist;
      if (ts > SKEW_EPS && ts <= limitT + 1e-7) {
        const sy = oy + ts * dy;
        const sz = oz + ts * dz;
        if (Math.hypot(sy, sz) <= sensorHalfHeight) {
          sensorHit = {
            x: sensorX,
            y: sy,
            z: sz,
            dx,
            dy,
            dz,
            slopeY: dy / dx,
            slopeZ: dz / dx,
            wavelength,
            intensity,
          };
          if (trackOPL && !nearest) {
            const nCur = currentGlass === 'AIR' ? 1.0 : refractiveIndex(currentGlass, wavelength);
            opl += Math.hypot(sensorX - prevX, sy - prevY, sz - prevZ) * nCur;
            prevX = sensorX; prevY = sy; prevZ = sz;
          }
          if (recordSegments && !nearest) {
            segments.push({
              x1: ox, y1: oy, z1: oz,
              x2: sensorX, y2: sy, z2: sz,
              wavelength,
              intensity,
              inGlass,
            });
          }
          if (!nearest) break;
        }
      }
    }

    if (!nearest) {
      if (recordSegments) {
        const x2 = ox + dx * maxDist;
        const y2 = oy + dy * maxDist;
        const z2 = oz + dz * maxDist;
        if (Number.isFinite(x2) && Number.isFinite(y2) && Number.isFinite(z2)) {
          segments.push({
            x1: ox, y1: oy, z1: oz,
            x2, y2, z2,
            wavelength,
            intensity,
            inGlass,
          });
        }
      }
      break;
    }

    const { surf, hit } = nearest;

    if (recordSegments && !hit.startedInside) {
      segments.push({
        x1: ox, y1: oy, z1: oz,
        x2: hit.x, y2: hit.y, z2: hit.z,
        wavelength,
        intensity,
        inGlass,
        elementId: surf.elementId,
      });
    }

    if (surf.kind === 'iris3d' || surf.kind === 'annulus3d' || surf.kind === 'barrel3d') {
      vignetted = true;
      break;
    }

    if (bounce >= maxBounces) {
      vignetted = true;
      break;
    }

    if (surf.kind === 'grin3d') {
      const isRadial = surf.profile === 'radial';
      if (trackOPL && !hit.startedInside) {
        const nCur = currentGlass === 'AIR' ? 1.0 : refractiveIndex(currentGlass, wavelength);
        opl += Math.hypot(hit.x - prevX, hit.y - prevY, hit.z - prevZ) * nCur;
        prevX = hit.x; prevY = hit.y; prevZ = hit.z;
      }

      let inDx = dx, inDy = dy, inDz = dz;
      if (!hit.startedInside) {
        if (isRadial) {
          if (hit.entryFace === 'barrel') {
            vignetted = true;
            break;
          }
          const nIn = evaluateGrinField(surf, hit.x, hit.y, hit.z, wavelength).n;
          const snellIn = snellRefract3D(dx, dy, dz, hit.nx, hit.ny, hit.nz, 1.0, nIn);
          const fresnelIn = computeFresnel(
            snellIn.cosI, 1.0, nIn, wavelength,
            surf.coating, surf.coatingLambdaNm, surf.coatingStack
          );
          if (snellIn.tir || fresnelIn.isTIR) {
            vignetted = true;
            break;
          }
          inDx = snellIn.tx; inDy = snellIn.ty; inDz = snellIn.tz;
          intensity *= fresnelIn.T;
        } else if (hit.entryFace === 'bottom') {
          vignetted = true;
          break;
        }
      }

      const grinRes = integrateGrinRay3D(
        surf,
        hit.x, hit.y, hit.z,
        inDx, inDy, inDz,
        wavelength,
        { sensorX, sensorHalfHeight, recordSegments }
      );

      if (recordSegments) {
        for (let gi = 0; gi < grinRes.segments.length; gi++) {
          const gseg = grinRes.segments[gi];
          segments.push({
            x1: gseg.x1, y1: gseg.y1, z1: gseg.z1,
            x2: gseg.x2, y2: gseg.y2, z2: gseg.z2,
            wavelength,
            intensity,
            inGlass: isRadial,
            elementId: surf.elementId,
          });
        }
      }

      if (!sensorHit && grinRes.internalSensorHit) {
        const ih = grinRes.internalSensorHit;
        sensorHit = {
          x: ih.x, y: ih.y, z: ih.z,
          dx: ih.dx, dy: ih.dy, dz: ih.dz,
          slopeY: ih.slopeY, slopeZ: ih.slopeZ,
          wavelength,
          intensity,
        };
      }

      if (trackOPL) {
        opl += grinRes.opl;
        prevX = grinRes.exitX; prevY = grinRes.exitY; prevZ = grinRes.exitZ;
      }

      if (grinRes.absorbed) {
        vignetted = !sensorHit;
        break;
      }

      let outNx = 1, outNy = 0, outNz = 0;
      if (grinRes.exitFace === 'left') { outNx = -1; outNy = 0; outNz = 0; }
      else if (grinRes.exitFace === 'top') { outNx = 0; outNy = 1; outNz = 0; }
      else if (grinRes.exitFace === 'bottom') { outNx = 0; outNy = -1; outNz = 0; }
      else if (grinRes.exitFace === 'zpos') { outNx = 0; outNy = 0; outNz = 1; }
      else if (grinRes.exitFace === 'zneg') { outNx = 0; outNy = 0; outNz = -1; }

      if (isRadial) {
        const snellOut = snellRefract3D(
          grinRes.exitDx, grinRes.exitDy, grinRes.exitDz,
          -outNx, -outNy, -outNz,
          grinRes.exitN, 1.0
        );
        const fresnelOut = computeFresnel(
          snellOut.cosI, grinRes.exitN, 1.0, wavelength,
          surf.coating, surf.coatingLambdaNm, surf.coatingStack
        );
        if (snellOut.tir || fresnelOut.isTIR) {
          vignetted = true;
          break;
        }
        dx = snellOut.tx; dy = snellOut.ty; dz = snellOut.tz;
        intensity *= fresnelOut.T;
      } else {
        dx = grinRes.exitDx; dy = grinRes.exitDy; dz = grinRes.exitDz;
      }

      ox = grinRes.exitX + outNx * 2e-4;
      oy = grinRes.exitY + outNy * 2e-4;
      oz = grinRes.exitZ + outNz * 2e-4;
      inGlass = false;
      currentGlass = 'AIR';
      if (trackOPL) {
        exitSurface = { x: grinRes.exitX, y: grinRes.exitY, z: grinRes.exitZ, dx, dy, dz, opl };
      }
      continue;
    }

    if (surf.kind === 'grating3d') {
      if (trackOPL) {
        const nCur = currentGlass === 'AIR' ? 1.0 : refractiveIndex(currentGlass, wavelength);
        opl += Math.hypot(hit.x - prevX, hit.y - prevY, hit.z - prevZ) * nCur;
        prevX = hit.x; prevY = hit.y; prevZ = hit.z;
      }
      const diff = gratingDiffract3D(
        dx, dy, dz,
        hit.nx, hit.ny, hit.nz,
        hit.tx, hit.ty, hit.tz,
        hit.gx, hit.gy, hit.gz,
        wavelength,
        surf.linesPerMm,
        surf.primaryOrder,
        surf.mode,
        1.0,
        1.0
      );
      if (diff.evanescent) {
        vignetted = true;
        break;
      }
      const thetaI = Math.atan2(diff.sinI, Math.max(1e-12, diff.cosI));
      const blazeEff = computeGratingBlazeEfficiency(
        surf.primaryOrder, wavelength, surf.linesPerMm, thetaI, surf.blazeAngleDeg, surf.mode, 1.0, 1.0, surf.blazeIndex
      );
      dx = diff.dx; dy = diff.dy; dz = diff.dz;
      ox = hit.x + dx * 1e-4;
      oy = hit.y + dy * 1e-4;
      oz = hit.z + dz * 1e-4;
      intensity *= Math.max(0.05, blazeEff) * surf.efficiency;
      inGlass = false;
      currentGlass = 'AIR';
      if (trackOPL) {
        exitSurface = { x: hit.x, y: hit.y, z: hit.z, dx, dy, dz, opl };
      }
      continue;
    }

    if (surf.kind === 'zoneplate3d') {
      if (trackOPL) {
        const nCur = currentGlass === 'AIR' ? 1.0 : refractiveIndex(currentGlass, wavelength);
        opl += Math.hypot(hit.x - prevX, hit.y - prevY, hit.z - prevZ) * nCur;
        prevX = hit.x; prevY = hit.y; prevZ = hit.z;
      }
      const diff = zonePlateDiffract3D(
        dx, dy, dz,
        hit.yRel, hit.zRel,
        wavelength,
        surf.focalLength0,
        surf.designWavelengthNm,
        surf.order,
        1.0,
        1.0
      );
      if (diff.evanescent) {
        vignetted = true;
        break;
      }
      if (trackOPL) {
        opl += diff.oplDelta;
      }
      const eff = computeZonePlateEfficiency(surf.order, wavelength, surf.designWavelengthNm, surf.doeProfile);
      dx = diff.dx; dy = diff.dy; dz = diff.dz;
      ox = hit.x + dx * 1e-4;
      oy = hit.y + dy * 1e-4;
      oz = hit.z + dz * 1e-4;
      intensity *= Math.max(0.05, eff) * surf.efficiency;
      inGlass = false;
      currentGlass = 'AIR';
      if (trackOPL) {
        exitSurface = { x: hit.x, y: hit.y, z: hit.z, dx, dy, dz, opl };
      }
      continue;
    }

    if (surf.kind === 'mirror3d') {
      if (trackOPL) {
        const nCur = currentGlass === 'AIR' ? 1.0 : refractiveIndex(currentGlass, wavelength);
        opl += Math.hypot(hit.x - prevX, hit.y - prevY, hit.z - prevZ) * nCur;
        prevX = hit.x; prevY = hit.y; prevZ = hit.z;
      }
      let nx = hit.nx, ny = hit.ny, nz = hit.nz;
      if (dx * nx + dy * ny + dz * nz > 0) {
        nx = -nx; ny = -ny; nz = -nz;
      }
      const cosI = -(dx * nx + dy * ny + dz * nz);
      const rx = dx + 2 * cosI * nx;
      const ry = dy + 2 * cosI * ny;
      const rz = dz + 2 * cosI * nz;
      const rLen = Math.hypot(rx, ry, rz) || 1;
      dx = rx / rLen; dy = ry / rLen; dz = rz / rLen;
      ox = hit.x + dx * 1e-4;
      oy = hit.y + dy * 1e-4;
      oz = hit.z + dz * 1e-4;
      intensity *= surf.reflectivity;
      inGlass = false;
      currentGlass = 'AIR';
      if (trackOPL) {
        exitSurface = { x: hit.x, y: hit.y, z: hit.z, dx, dy, dz, opl };
      }
      continue;
    }

    // Determine incident & transmitted media
    let n1Glass, n2Glass, n1Dn = 0, n2Dn = 0, nx, ny, nz;
    if (surf.kind === 'conic3d' || surf.kind === 'cylindrical3d') {
      const dot = dx * hit.nx + dy * hit.ny + dz * hit.nz;
      if (dot > 0) {
        n1Glass = surf.leftGlass;
        n2Glass = surf.rightGlass;
        n1Dn = surf.leftDn || 0;
        n2Dn = surf.rightDn || 0;
        nx = -hit.nx; ny = -hit.ny; nz = -hit.nz;
      } else {
        n1Glass = surf.rightGlass;
        n2Glass = surf.leftGlass;
        n1Dn = surf.rightDn || 0;
        n2Dn = surf.leftDn || 0;
        nx = hit.nx; ny = hit.ny; nz = hit.nz;
      }
    } else {
      // prism_face3d: normal points outward glass -> AIR
      const dot = dx * hit.nx + dy * hit.ny + dz * hit.nz;
      if (dot < 0) {
        n1Glass = 'AIR';
        n2Glass = surf.glass;
        n1Dn = 0;
        n2Dn = surf.dn || 0;
        nx = hit.nx; ny = hit.ny; nz = hit.nz;
      } else {
        n1Glass = surf.glass;
        n2Glass = 'AIR';
        n1Dn = surf.dn || 0;
        n2Dn = 0;
        nx = -hit.nx; ny = -hit.ny; nz = -hit.nz;
      }
    }

    const tempC = surf.temperatureC ?? 20;
    const n1 = refractiveIndex(n1Glass, wavelength, tempC, n1Dn);
    const n2 = refractiveIndex(n2Glass, wavelength, tempC, n2Dn);
    if (trackOPL) {
      opl += Math.hypot(hit.x - prevX, hit.y - prevY, hit.z - prevZ) * n1;
      prevX = hit.x; prevY = hit.y; prevZ = hit.z;
    }
    const snell = snellRefract3D(dx, dy, dz, nx, ny, nz, n1, n2);
    const fresnel = computeFresnel(
      snell.cosI,
      n1,
      n2,
      wavelength,
      surf.coating,
      surf.coatingLambdaNm,
      surf.coatingStack
    );

    if (snell.tir || fresnel.isTIR) {
      dx = snell.rx; dy = snell.ry; dz = snell.rz;
      ox = hit.x + dx * 1e-4;
      oy = hit.y + dy * 1e-4;
      oz = hit.z + dz * 1e-4;
      inGlass = n1Glass !== 'AIR';
      currentGlass = n1Glass;
    } else {
      dx = snell.tx; dy = snell.ty; dz = snell.tz;
      ox = hit.x + dx * 1e-4;
      oy = hit.y + dy * 1e-4;
      oz = hit.z + dz * 1e-4;
      intensity *= fresnel.T;
      inGlass = n2Glass !== 'AIR';
      currentGlass = n2Glass;
      if (trackOPL && n2Glass === 'AIR') {
        exitSurface = { x: hit.x, y: hit.y, z: hit.z, dx, dy, dz, opl };
      }
    }
  }

  return {
    vignetted,
    sensorHit,
    exitRay: { ox, oy, oz, dx, dy, dz, intensity },
    segments: segments || [],
    opl: trackOPL ? opl : undefined,
    exitSurface: trackOPL ? exitSurface : null,
  };
}

/**
 * Determine optical system entrance reference plane, stop plane, and nominal entrance pupil radius.
 */
function getSystemPupilGeometry(elements, source = {}) {
  const active = elements.filter((e) => e.enabled !== false);
  const stopEl = active.find((e) => e.type === 'aperture');
  const lenses = active.filter(
    (e) => e.type === 'lens' || e.type === 'doublet' || e.type === 'zoneplate' || (e.type === 'grin' && e.profile !== 'mirage')
  );

  let minX = Infinity;
  let maxX = -Infinity;
  let frontLens = null;
  for (const l of lenses) {
    const t = l.type === 'lens'
      ? (l.thickness ?? 6)
      : l.type === 'doublet'
      ? ((l.t1 ?? 6) + (l.t2 ?? 3.5))
      : l.type === 'grin'
      ? (l.length ?? 60)
      : 0.4;
    const xFront = l.x - t * 0.5;
    if (xFront < minX) {
      minX = xFront;
      frontLens = l;
    }
    if (l.x + t * 0.5 > maxX) maxX = l.x + t * 0.5;
  }

  const hasAxialOptics = lenses.length > 0;
  const startX = Number.isFinite(source.x)
    ? Math.min(source.x, hasAxialOptics ? minX - 18 : source.x)
    : (hasAxialOptics ? minX - 24 : -24);

  const stopX = stopEl
    ? stopEl.x
    : (hasAxialOptics ? (minX + maxX) * 0.5 : (source.aimX ?? 28));

  const frontHalfAp = frontLens ? (frontLens.diameter || 36) * 0.5 : 18;
  const beamHalf = (source.beamHeight ?? 30) * 0.5;
  const pupilRadius = Math.max(2.0, Math.min(beamHalf, frontHalfAp * 0.96));

  return {
    hasAxialOptics,
    startX,
    stopX,
    stopY: stopEl ? (stopEl.y || 0) : 0,
    pupilRadius,
    frontX: hasAxialOptics ? minX : (source.aimX ?? 28),
  };
}

/**
 * Find the exact launch height y0 at `startX` so a chief ray at `fieldAngleDeg`
 * passes precisely through the center of the aperture stop (stopX, stopY, 0).
 * Uses 5 secant iterations on the exact 3D system (stops ignored during aim solve).
 */
export function findChiefRayAim(elements, surfaces, fieldAngleDeg, source = {}, wavelength = FRAUNHOFER.d) {
  const geom = getSystemPupilGeometry(elements, source);
  const theta = (fieldAngleDeg * Math.PI) / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);

  if (Math.abs(fieldAngleDeg) < 1e-7 || !geom.hasAxialOptics) {
    const fallbackY = (source.y || 0) - Math.tan(theta) * (geom.stopX - geom.startX);
    return {
      startX: geom.startX,
      chiefY0: fallbackY,
      pupilRadius: geom.pupilRadius,
      stopX: geom.stopX,
      hasAxialOptics: geom.hasAxialOptics,
    };
  }

  // Initial geometric guess aimed directly at stop center
  let yA = geom.stopY - Math.tan(theta) * (geom.stopX - geom.startX);
  const evalAtStop = (yLaunch) => {
    const res = traceSingleRay3D(
      { ox: geom.startX, oy: yLaunch, oz: 0, dx, dy, dz: 0, wavelength, intensity: 1.0 },
      surfaces,
      { sensorX: geom.stopX, sensorHalfHeight: 200, ignoreStops: true, maxBounces: 12 }
    );
    if (!res.sensorHit) return null;
    return res.sensorHit.y - geom.stopY;
  };

  let fA = evalAtStop(yA);
  if (fA !== null && Math.abs(fA) > 1e-4) {
    let yB = yA - fA * 0.85;
    let fB = evalAtStop(yB);
    for (let iter = 0; iter < 5; iter++) {
      if (fB === null || Math.abs(fB) < 1e-4) break;
      const denom = fB - fA;
      if (Math.abs(denom) < 1e-9) break;
      const yNext = yB - fB * ((yB - yA) / denom);
      if (!Number.isFinite(yNext) || Math.abs(yNext - yA) > 120) break;
      const fNext = evalAtStop(yNext);
      if (fNext === null) break;
      yA = yB; fA = fB;
      yB = yNext; fB = fNext;
    }
    if (fB !== null && Math.abs(fB) < Math.abs(fA)) {
      yA = yB;
    }
  }

  return {
    startX: geom.startX,
    chiefY0: yA,
    pupilRadius: geom.pupilRadius,
    stopX: geom.stopX,
    hasAxialOptics: geom.hasAxialOptics,
  };
}

/**
 * Compute Sagittal vs. Tangential MTF curves (0..100 lp/mm) from 3D skew-ray sensor hits.
 */
export function computeSagittalTangentialMTF(hits, centroidY, centroidZ, options = {}) {
  const fNumSafe = Number.isFinite(options.fNumber) && options.fNumber > 0.4
    ? Math.min(32, options.fNumber)
    : 2.8;
  const nuCutoff = 1 / (0.00055 * fNumSafe);
  const geoScale = options.geoScale ?? 0.08;
  const glarePenalty = Math.max(0.75, 1 - (options.ghostEnergyRatio || 0) * 0.45);
  const rmsT = options.rmsT ?? 0;
  const rmsS = options.rmsS ?? 0;

  const curve = [];
  let mtf50T = 0;
  let mtf50S = 0;
  let foundT = false;
  let foundS = false;

  for (let freq = 0; freq <= 100; freq += 2) {
    const ratio = freq / nuCutoff;
    const diffMtf = ratio >= 1
      ? 0
      : (2 / Math.PI) * (Math.acos(ratio) - ratio * Math.sqrt(Math.max(0, 1 - ratio * ratio)));

    let geoT = 1.0;
    let geoS = 1.0;

    if (hits.length >= 2 && freq > 0) {
      let reT = 0, imT = 0, reS = 0, imS = 0, sw = 0;
      const twoPiF = 2 * Math.PI * freq * geoScale;
      for (let i = 0; i < hits.length; i++) {
        const h = hits[i];
        const w = Math.max(0.01, h.intensity);
        const phT = twoPiF * (h.y - centroidY);
        const phS = twoPiF * (h.z - centroidZ);
        reT += w * Math.cos(phT);
        imT += w * Math.sin(phT);
        reS += w * Math.cos(phS);
        imS += w * Math.sin(phS);
        sw += w;
      }
      if (sw > 0) {
        geoT = Math.hypot(reT, imT) / sw;
        geoS = Math.hypot(reS, imS) / sw;
      }
      const envT = Math.exp(-2 * Math.PI * Math.PI * freq * freq * (rmsT * geoScale * 0.28) ** 2);
      const envS = Math.exp(-2 * Math.PI * Math.PI * freq * freq * (rmsS * geoScale * 0.28) ** 2);
      geoT = 0.65 * geoT + 0.35 * envT;
      geoS = 0.65 * geoS + 0.35 * envS;
    } else if (hits.length < 2) {
      geoT = freq === 0 ? 1 : Math.exp(-freq * 0.06);
      geoS = geoT;
    }

    const mtfT = freq === 0 ? 1.0 : Math.max(0, Math.min(diffMtf, geoT * diffMtf * glarePenalty));
    const mtfS = freq === 0 ? 1.0 : Math.max(0, Math.min(diffMtf, geoS * diffMtf * glarePenalty));
    const mtfAvg = 0.5 * (mtfT + mtfS);

    curve.push({ freq, mtfT, mtfS, mtf: mtfAvg, diffMtf });

    if (!foundT && mtfT <= 0.5 && freq > 0) {
      const prev = curve[curve.length - 2];
      const frac = prev.mtfT > mtfT ? (prev.mtfT - 0.5) / (prev.mtfT - mtfT) : 0;
      mtf50T = prev.freq + frac * 2;
      foundT = true;
    }
    if (!foundS && mtfS <= 0.5 && freq > 0) {
      const prev = curve[curve.length - 2];
      const frac = prev.mtfS > mtfS ? (prev.mtfS - 0.5) / (prev.mtfS - mtfS) : 0;
      mtf50S = prev.freq + frac * 2;
      foundS = true;
    }
  }

  if (!foundT && curve.length > 0 && curve[curve.length - 1].mtfT > 0.5) mtf50T = 100;
  if (!foundS && curve.length > 0 && curve[curve.length - 1].mtfS > 0.5) mtf50S = 100;

  return { curve, mtf50T, mtf50S, mtf50: 0.5 * (mtf50T + mtf50S) };
}

/**
 * Trace a full 2D hexapolar 3D skew-ray Spot Diagram at a specified field angle & sensor plane.
 * Captures genuine off-axis coma tails, sagittal vs tangential astigmatic lines,
 * chromatic lateral/longitudinal scatter, and cat's-eye mechanical vignetting.
 */
export function trace3DSpotDiagram(elements, options = {}) {
  const fieldAngleDeg = options.fieldAngleDeg ?? 0;
  const sensorX = options.sensorX ?? 120;
  const rings = options.rings ?? 5;
  const wavelengths = options.wavelengths ?? [FRAUNHOFER.F, 540, FRAUNHOFER.d, FRAUNHOFER.C];
  const source = options.source ?? {};
  const surfaces = options.surfaces ?? compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: options.polygonalIris ?? false,
  });

  const pupil = generateHexapolarPupil(rings);
  const aim = findChiefRayAim(elements, surfaces, fieldAngleDeg, source, FRAUNHOFER.d);
  const theta = (fieldAngleDeg * Math.PI) / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);

  // Perpendicular in meridional plane for off-axis beam width preservation
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const hits = [];
  const pupilFootprint = [];
  let totalRays = 0;
  let passedRays = 0;

  // Color lookup table for selected wavelengths
  const wlColors = wavelengths.map((wl) => ({
    wavelength: wl,
    rgb255: wavelengthToRGB(wl).rgb255,
  }));

  for (let pi = 0; pi < pupil.length; pi++) {
    const p = pupil[pi];
    const py = p.u * aim.pupilRadius;
    const pz = p.v * aim.pupilRadius;

    // Launch point on wavefront plane perpendicular to chief ray direction
    const ox = aim.startX - py * sinT;
    const oy = aim.chiefY0 + py * cosT;
    const oz = pz;

    let passedAtRefWl = false;

    for (let wi = 0; wi < wlColors.length; wi++) {
      const { wavelength, rgb255 } = wlColors[wi];
      totalRays++;

      const res = traceSingleRay3D(
        { ox, oy, oz, dx, dy, dz: 0, wavelength, intensity: 1.0 },
        surfaces,
        { sensorX, sensorHalfHeight: 110, maxBounces: 18 }
      );

      if (!res.vignetted && res.sensorHit) {
        passedRays++;
        if (wi === Math.floor(wlColors.length / 2)) passedAtRefWl = true;
        hits.push({
          x: res.sensorHit.x,
          y: res.sensorHit.y,
          z: res.sensorHit.z,
          dx: res.sensorHit.dx,
          dyDir: res.sensorHit.dy,
          dzDir: res.sensorHit.dz,
          u: p.u,
          v: p.v,
          ring: p.ring,
          wavelength,
          rgb255,
          intensity: res.sensorHit.intensity,
        });
      }
    }

    pupilFootprint.push({ u: p.u, v: p.v, passed: passedAtRefWl });
  }

  let centroidY = 0;
  let centroidZ = 0;
  let rmsT = 0;
  let rmsS = 0;
  let rmsRadiusMm = 0;
  let geoRadiusMm = 0;

  if (hits.length > 0) {
    let sw = 0, sy = 0, sz = 0;
    for (const h of hits) {
      const w = Math.max(0.01, h.intensity);
      sw += w;
      sy += w * h.y;
      sz += w * h.z;
    }
    centroidY = sy / sw;
    centroidZ = sz / sw;

    let sT2 = 0, sS2 = 0, maxR = 0;
    for (const h of hits) {
      const w = Math.max(0.01, h.intensity);
      const dyc = h.y - centroidY;
      const dzc = h.z - centroidZ;
      h.dy = dyc;
      h.dz = dzc;
      sT2 += w * dyc * dyc;
      sS2 += w * dzc * dzc;
      const r = Math.hypot(dyc, dzc);
      if (r > maxR) maxR = r;
    }

    rmsT = Math.sqrt(sT2 / sw);
    rmsS = Math.sqrt(sS2 / sw);
    rmsRadiusMm = Math.sqrt((sT2 + sS2) / sw);
    geoRadiusMm = maxR;
  }

  const transmissionFraction = totalRays > 0 ? Math.max(0, Math.min(1, passedRays / totalRays)) : 0;
  const vignettingFraction = Math.max(0, Math.min(1, 1 - transmissionFraction));

  const mtf = computeSagittalTangentialMTF(hits, centroidY, centroidZ, {
    fNumber: options.fNumber,
    ghostEnergyRatio: options.ghostEnergyRatio,
    rmsT,
    rmsS,
  });

  return {
    fieldAngleDeg,
    sensorX,
    pupilRadius: aim.pupilRadius,
    totalRays,
    passedRays,
    transmissionFraction,
    vignettingFraction,
    centroidY,
    centroidZ,
    rmsT,
    rmsS,
    rmsRadiusMm,
    geoRadiusMm,
    hits,
    pupilFootprint,
    mtfCurve: mtf.curve,
    mtf50T: mtf.mtf50T,
    mtf50S: mtf.mtf50S,
    mtf50: mtf.mtf50,
  };
}

/**
 * Compute exact Petzval curvature sum across axial refracting surfaces:
 *   c_P = - sum_j (n_j' - n_j) / (n_j * n_j' * R_j)
 * For a thin positive lens in air of index n and focal length f, c_P = -1 / (n * f) < 0,
 * meaning the Petzval surface curves inward (toward the lens, negative Δx).
 */
export function computePetzvalCurvature(elements, wavelength = FRAUNHOFER.d) {
  let sum = 0;
  for (const el of elements) {
    if (el.enabled === false) continue;
    const addSurf = (r, n1, n2) => {
      if (!r || !Number.isFinite(r) || Math.abs(r) >= SKEW_PLANO_R_LIMIT) return;
      sum += (n2 - n1) / (n1 * n2 * r);
    };
    if (el.type === 'lens') {
      const n = refractiveIndex(el.glass, wavelength);
      addSurf(el.r1, 1.0, n);
      addSurf(el.r2, n, 1.0);
    } else if (el.type === 'doublet') {
      const n1 = refractiveIndex(el.glass1, wavelength);
      const n2 = refractiveIndex(el.glass2, wavelength);
      addSurf(el.r1, 1.0, n1);
      addSurf(el.r2, n1, n2);
      addSurf(el.r3, n2, 1.0);
    }
  }
  return -sum;
}

/**
 * Compute Field Curvature & Astigmatism curves across field angle θ ∈ [0°, maxFieldDeg]:
 * - Exact differential tangential focus X_T(θ) and shift Z_T(θ) = X_T(θ) - X_0
 * - Exact differential sagittal focus X_S(θ) and shift Z_S(θ) = X_S(θ) - X_0
 * - Exact Petzval surface X_P(θ) and shift Z_P(θ) = X_P(θ) - X_0
 * - Astigmatic focus separation Δ_TS(θ) = X_T(θ) - X_S(θ)
 * - Cat's-eye vignetting fraction vs field angle
 */
export function computeFieldCurvatureAstigmatism(elements, options = {}) {
  const maxFieldDeg = options.maxFieldDeg ?? 14;
  const steps = Math.max(3, options.steps ?? 8);
  const wavelength = options.wavelength ?? FRAUNHOFER.d;
  const source = options.source ?? {};
  const surfaces = options.surfaces ?? compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: false,
  });

  const paraxial = computeParaxialABCD(elements, wavelength, source.beamHeight ?? 30);
  const petzvalCurvature = computePetzvalCurvature(elements, wavelength);
  const geom = getSystemPupilGeometry(elements, source);

  if (!paraxial.valid || !Number.isFinite(paraxial.focalX) || !geom.hasAxialOptics) {
    return {
      valid: false,
      paraxialFocusX: NaN,
      petzvalCurvature,
      petzvalRadius: Math.abs(petzvalCurvature) > 1e-9 ? 1 / petzvalCurvature : Infinity,
      maxFieldDeg,
      points: [],
      maxAstigmatismMm: 0,
    };
  }

  const refFocusX = paraxial.focalX;
  const probePlaneX = refFocusX;
  const delta = Math.max(0.18, Math.min(1.2, geom.pupilRadius * 0.04));

  // Helper: trace a small differential triad around chief ray to find exact X_T and X_S
  const traceTSAtAngle = (angleDeg) => {
    const aim = findChiefRayAim(elements, surfaces, angleDeg, source, wavelength);
    const theta = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);

    const traceDiff = (du, dv) => {
      const ox = aim.startX - du * dy;
      const oy = aim.chiefY0 + du * dx;
      const oz = dv;
      return traceSingleRay3D(
        { ox, oy, oz, dx, dy, dz: 0, wavelength, intensity: 1.0 },
        surfaces,
        { sensorX: probePlaneX, sensorHalfHeight: 260, ignoreStops: true, maxBounces: 18 }
      );
    };

    const chief = traceDiff(0, 0);
    const tPlus = traceDiff(delta, 0);
    const tMinus = traceDiff(-delta, 0);
    const sPlus = traceDiff(0, delta);
    const sMinus = traceDiff(0, -delta);

    if (!chief.sensorHit || !tPlus.sensorHit || !tMinus.sensorHit || !sPlus.sensorHit || !sMinus.sensorHit) {
      return null;
    }

    const imageHeightMm = chief.sensorHit.y;

    // Exact tangential focus X_T where y_+(x) = y_-(x)
    const tp = tPlus.sensorHit;
    const tm = tMinus.sensorHit;
    const dmT = tp.slopeY - tm.slopeY;
    let xT = refFocusX;
    if (Math.abs(dmT) > 1e-8) {
      xT = probePlaneX - (tp.y - tm.y) / dmT;
    }

    // Exact sagittal focus X_S where z_+(x) = z_-(x) (equivalently z = 0)
    const sp = sPlus.sensorHit;
    const sm = sMinus.sensorHit;
    const dmS = sp.slopeZ - sm.slopeZ;
    let xS = refFocusX;
    if (Math.abs(dmS) > 1e-8) {
      xS = probePlaneX - (sp.z - sm.z) / dmS;
    }

    // Exact Petzval surface longitudinal sag at image height y_c
    const cP = petzvalCurvature;
    const arg = 1 - cP * cP * imageHeightMm * imageHeightMm;
    const shiftPetzval = arg > 0
      ? (cP * imageHeightMm * imageHeightMm) / (1 + Math.sqrt(arg))
      : 0.5 * cP * imageHeightMm * imageHeightMm;
    const xPetzval = refFocusX + shiftPetzval;

    // Quick 2-ring hexapolar vignetting check (19 rays)
    const vPupil = generateHexapolarPupil(2);
    let vPass = 0;
    for (const p of vPupil) {
      const py = p.u * aim.pupilRadius;
      const pz = p.v * aim.pupilRadius;
      const r = traceSingleRay3D(
        { ox: aim.startX - py * dy, oy: aim.chiefY0 + py * dx, oz: pz, dx, dy, dz: 0, wavelength, intensity: 1.0 },
        surfaces,
        { sensorX: probePlaneX, sensorHalfHeight: 160, maxBounces: 18 }
      );
      if (!r.vignetted && r.sensorHit) vPass++;
    }
    const vignettingFraction = Math.max(0, Math.min(1, 1 - vPass / vPupil.length));

    return {
      fieldAngleDeg: angleDeg,
      imageHeightMm,
      xT,
      xS,
      xPetzval,
      shiftT: Math.max(-45, Math.min(45, xT - refFocusX)),
      shiftS: Math.max(-45, Math.min(45, xS - refFocusX)),
      shiftPetzval: Math.max(-45, Math.min(45, shiftPetzval)),
      astigmatismMm: xT - xS,
      vignettingFraction,
    };
  };

  const points = [];
  let maxAstigmatismMm = 0;

  for (let i = 0; i < steps; i++) {
    const angleDeg = (i / (steps - 1)) * maxFieldDeg;
    const pt = traceTSAtAngle(angleDeg);
    if (pt && Number.isFinite(pt.xT) && Number.isFinite(pt.xS) && Number.isFinite(pt.xPetzval)) {
      points.push(pt);
      if (Math.abs(pt.astigmatismMm) > maxAstigmatismMm) {
        maxAstigmatismMm = Math.abs(pt.astigmatismMm);
      }
    }
  }

  return {
    valid: points.length >= 2,
    paraxialFocusX: refFocusX,
    petzvalCurvature,
    petzvalRadius: Math.abs(petzvalCurvature) > 1e-9 ? 1 / petzvalCurvature : Infinity,
    maxFieldDeg,
    points,
    maxAstigmatismMm,
  };
}

/**
 * Trace a lightweight 3D skew-ray fan (sagittal + oblique ring rays with z != 0)
 * for direct 2.5D projected visualization on the optical bench canvas.
 */
export function trace3DSkewFan(elements, source = {}, options = {}) {
  const sensorX = options.sensorX ?? 120;
  const fieldAngleDeg = options.fieldAngleDeg ?? (source.angleDeg || 0);
  const surfaces = options.surfaces ?? compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: false,
  });

  const aim = findChiefRayAim(elements, surfaces, fieldAngleDeg, source, FRAUNHOFER.d);
  const theta = (fieldAngleDeg * Math.PI) / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);

  // Sample 2 concentric rings (outer + mid) focused on out-of-plane sagittal/skew rays (|v| > 0.15)
  const pupil = generateHexapolarPupil(2).filter((p) => Math.abs(p.v) > 0.15);
  const wavelengths = [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C];
  const segments = [];

  for (const p of pupil) {
    const py = p.u * aim.pupilRadius;
    const pz = p.v * aim.pupilRadius;
    const ox = aim.startX - py * dy;
    const oy = aim.chiefY0 + py * dx;
    const oz = pz;

    for (const wl of wavelengths) {
      const res = traceSingleRay3D(
        { ox, oy, oz, dx, dy, dz: 0, wavelength: wl, intensity: 1.0 },
        surfaces,
        { sensorX, sensorHalfHeight: 110, recordSegments: true, maxBounces: 16 }
      );
      for (const seg of res.segments) {
        if (Number.isFinite(seg.x1) && Number.isFinite(seg.y1) && Number.isFinite(seg.z1) &&
            Number.isFinite(seg.x2) && Number.isFinite(seg.y2) && Number.isFinite(seg.z2)) {
          segments.push({
            ...seg,
            pupilU: p.u,
            pupilV: p.v,
            isSagittal: Math.abs(p.u) < 0.15,
          });
        }
      }
    }
  }

  return {
    fieldAngleDeg,
    pupilRadius: aim.pupilRadius,
    segments,
  };
}

/**
 * Full M10 3D Skew-Ray & Astigmatism analysis bundle for live UI diagnostics.
 */
export function analyze3DOpticalSystem(elements, options = {}) {
  const sensorX = options.sensorX ?? 120;
  const source = options.source ?? {};
  const fieldAngles = options.fieldAngles ?? [0, 7, 14];
  const activeFieldDeg = options.activeFieldDeg ?? 0;
  const rings = options.rings ?? 4; // 61 hexapolar rays * 3 wavelengths = 183 3D rays per field (<2ms!)
  const wavelengths = options.wavelengths ?? [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C];

  const surfaces = compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: options.polygonalIris ?? false,
  });

  const paraxial = computeParaxialABCD(elements, FRAUNHOFER.d, source.beamHeight ?? 30);

  const spotsByField = {};
  for (const ang of fieldAngles) {
    spotsByField[ang] = trace3DSpotDiagram(elements, {
      fieldAngleDeg: ang,
      sensorX,
      rings,
      wavelengths,
      source,
      surfaces,
      fNumber: paraxial.fNumber,
      ghostEnergyRatio: options.ghostEnergyRatio ?? 0,
    });
  }

  // Ensure active spot exists (either one of [0, 7, 14] or custom)
  const activeSpot = spotsByField[activeFieldDeg] || trace3DSpotDiagram(elements, {
    fieldAngleDeg: activeFieldDeg,
    sensorX,
    rings,
    wavelengths,
    source,
    surfaces,
    fNumber: paraxial.fNumber,
    ghostEnergyRatio: options.ghostEnergyRatio ?? 0,
  });

  const fieldCurvature = computeFieldCurvatureAstigmatism(elements, {
    maxFieldDeg: Math.max(14, ...fieldAngles),
    steps: 8,
    wavelength: FRAUNHOFER.d,
    source,
    surfaces,
  });

  const skewFan = options.includeSkewFan
    ? trace3DSkewFan(elements, source, {
        sensorX,
        fieldAngleDeg: Math.abs(source.angleDeg || 0) >= 0.5 ? source.angleDeg : activeFieldDeg,
        surfaces,
      })
    : null;

  return {
    fieldAngles,
    activeFieldDeg,
    activeSpot,
    spotsByField,
    fieldCurvature,
    skewFan,
  };
}
