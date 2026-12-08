/**
 * LumenForge — Exact Analytical 2D Meridional Spectral Ray Tracer
 *
 * Supports:
 * - Spherical & conic-aspheric lenses (biconvex, biconcave, plano-convex, meniscus)
 * - Cemented achromatic doublets (3 surfaces, 2 glass types)
 * - Arbitrary convex polygon prisms & faceted caustic crystals (multi-bounce TIR)
 * - Flat, spherical, and conic mirrors (with arbitrary rotation)
 * - Variable-diameter aperture stops (iris diaphragm)
 * - Exact Snell's law refraction, Total Internal Reflection (TIR), unpolarized Fresnel reflectance
 * - Quarter-wave MgF2 thin-film interference AR coating, 2-layer broadband AR, and cinema coatings
 */

import { refractiveIndex, generateSpectrum, FRAUNHOFER } from './sellmeier.js';
import { evaluateCoatingReflectance } from './coatings.js';
import {
  normalizeDiffractionOrders,
  computeGratingOrders2D,
  zonePlateDiffract2D,
  computeZonePlateEfficiency,
} from './diffractive.js';
import {
  normalizeGrinSurface,
  evaluateGrinField,
  intersectGrinSlab2D,
  integrateGrinRay2D,
} from './grin.js';

const EPS = 1e-5;
const PLANO_R_LIMIT = 1e5;

/**
 * Normalize optional even-order polynomial asphere coefficients (A4, A6, A8, A10).
 * Returns null when all polynomial terms are zero so spherical/conic fast paths stay zero-overhead.
 */
export function normalizeAsphere(asph) {
  if (!asph || typeof asph !== 'object') return null;
  const a4 = Number(asph.a4 ?? asph.A4 ?? 0);
  const a6 = Number(asph.a6 ?? asph.A6 ?? 0);
  const a8 = Number(asph.a8 ?? asph.A8 ?? 0);
  const a10 = Number(asph.a10 ?? asph.A10 ?? 0);
  const c4 = Number.isFinite(a4) ? a4 : 0;
  const c6 = Number.isFinite(a6) ? a6 : 0;
  const c8 = Number.isFinite(a8) ? a8 : 0;
  const c10 = Number.isFinite(a10) ? a10 : 0;
  if (c4 === 0 && c6 === 0 && c8 === 0 && c10 === 0) return null;
  return { a4: c4, a6: c6, a8: c8, a10: c10 };
}

/**
 * Compute sag z(r) = x - xv for an ISO 10110 / Zemax even-order polynomial asphere at radial height y:
 *   z(r) = c*r^2 / (1 + sqrt(1 - (1+k)*c^2*r^2)) + A4*r^4 + A6*r^6 + A8*r^8 + A10*r^10
 * Supports both curved (c = 1/R) and plano-base (c = 0, e.g. Schmidt plate) aspheres.
 */
export function surfaceSag(r, y, k = 0, asph = null) {
  if (y === 0) return 0;
  const r2 = y * y;
  let conic = 0;
  if (r && Number.isFinite(r) && Math.abs(r) < PLANO_R_LIMIT) {
    const c = 1 / r;
    const disc = 1 - (1 + k) * c * c * r2;
    if (disc <= 0) {
      // Clamp to maximum valid aperture of conic
      const maxY2 = 1 / ((1 + k) * c * c);
      conic = c * maxY2;
    } else {
      conic = (c * r2) / (1 + Math.sqrt(disc));
    }
  }
  if (!asph) return conic || 0;
  const a4 = asph.a4 ?? asph.A4 ?? 0;
  const a6 = asph.a6 ?? asph.A6 ?? 0;
  const a8 = asph.a8 ?? asph.A8 ?? 0;
  const a10 = asph.a10 ?? asph.A10 ?? 0;
  if (a4 === 0 && a6 === 0 && a8 === 0 && a10 === 0) return conic || 0;
  const r4 = r2 * r2;
  return (conic + r4 * (a4 + r2 * (a6 + r2 * (a8 + r2 * a10)))) || 0;
}

/**
 * Singularity-free radial slope ratio alpha(r^2) = (1/r) * (dz/dr):
 *   alpha(r^2) = c / sqrt(1 - (1+k)*c^2*r^2) + 4*A4*r^2 + 6*A6*r^4 + 8*A8*r^6 + 10*A10*r^8
 * Returns null if r^2 exceeds the real conic domain.
 */
export function surfaceSagSlopeOverR(r, r2, k = 0, asph = null) {
  let alpha = 0;
  if (r && Number.isFinite(r) && Math.abs(r) < PLANO_R_LIMIT) {
    const c = 1 / r;
    const disc = 1 - (1 + k) * c * c * r2;
    if (disc <= 1e-12) return null;
    alpha = c / Math.sqrt(disc);
  }
  if (asph) {
    const a4 = asph.a4 ?? asph.A4 ?? 0;
    const a6 = asph.a6 ?? asph.A6 ?? 0;
    const a8 = asph.a8 ?? asph.A8 ?? 0;
    const a10 = asph.a10 ?? asph.A10 ?? 0;
    if (a4 !== 0 || a6 !== 0 || a8 !== 0 || a10 !== 0) {
      alpha += r2 * (4 * a4 + r2 * (6 * a6 + r2 * (8 * a8 + r2 * 10 * a10)));
    }
  }
  return alpha;
}

/**
 * Exact analytical derivative dz/dr (or dz/dy for signed y) of the ISO 10110 even-order asphere:
 *   dz/dr = c*r / sqrt(1 - (1+k)*c^2*r^2) + 4*A4*r^3 + 6*A6*r^5 + 8*A8*r^7 + 10*A10*r^9
 */
export function surfaceSagDerivative(r, y, k = 0, asph = null) {
  if (y === 0) return 0;
  const r2 = y * y;
  const alpha = surfaceSagSlopeOverR(r, r2, k, asph);
  if (alpha === null) {
    const c = (r && Number.isFinite(r) && Math.abs(r) < PLANO_R_LIMIT) ? 1 / r : 0;
    return ((c / 1e-6) * y) || 0;
  }
  return (alpha * y) || 0;
}

/**
 * Clamp semi-diameter so conic surfaces remain real and do not self-intersect.
 */
export function safeHalfAperture(r, requestedHalf, k = 0) {
  if (!r || !Number.isFinite(r) || Math.abs(r) >= PLANO_R_LIMIT) return requestedHalf;
  const factor = 1 + k;
  if (factor <= 0) return requestedHalf; // hyperbola / parabola unbounded
  const maxY = (Math.abs(r) / Math.sqrt(factor)) * 0.96;
  return Math.min(requestedHalf, maxY);
}

/**
 * Compute ISO 10110 Aspheric Departure Δz(r) vs. Best-Fit Sphere (in µm) and slope departure (mrad).
 * Best-Fit Sphere passes through vertex (0, 0) and clear-aperture edge (R_ap, z_asph(R_ap)):
 *   c_bfs = 2 * z_edge / (R_ap^2 + z_edge^2)
 */
export function computeAsphericDeparture(r, k = 0, asph = null, halfAperture = 18, samples = 48) {
  const h = Math.max(0.5, safeHalfAperture(r, halfAperture, k));
  const normAsph = normalizeAsphere(asph);
  const zEdge = surfaceSag(r, h, k, normAsph);
  const denom = h * h + zEdge * zEdge;
  const cBfs = denom > 1e-12 ? (2 * zEdge) / denom : 0;
  const bfsRadius = Math.abs(cBfs) > 1e-9 ? 1 / cBfs : Infinity;

  const points = [];
  let minDepUm = 0;
  let maxDepUm = 0;
  let maxAbsDepUm = 0;
  let maxSlopeDiffMrad = 0;

  const n = Math.max(8, samples);
  for (let i = 0; i <= n; i++) {
    const rNorm = i / n;
    const rho = rNorm * h;
    const zAsph = surfaceSag(r, rho, k, normAsph);
    const zBfs = Math.abs(cBfs) > 1e-12 ? surfaceSag(bfsRadius, rho, 0, null) : 0;
    const deltaBfsUm = (zAsph - zBfs) * 1000;
    const slopeAsph = surfaceSagDerivative(r, rho, k, normAsph);
    const slopeBfs = Math.abs(cBfs) > 1e-12 ? surfaceSagDerivative(bfsRadius, rho, 0, null) : 0;
    const slopeDiffMrad = (slopeAsph - slopeBfs) * 1000;

    if (deltaBfsUm < minDepUm) minDepUm = deltaBfsUm;
    if (deltaBfsUm > maxDepUm) maxDepUm = deltaBfsUm;
    if (Math.abs(deltaBfsUm) > maxAbsDepUm) maxAbsDepUm = Math.abs(deltaBfsUm);
    if (Math.abs(slopeDiffMrad) > maxSlopeDiffMrad) maxSlopeDiffMrad = Math.abs(slopeDiffMrad);

    points.push({ r: rho, rNorm, zAsph, zBfs, deltaBfsUm, slopeDiffMrad });
  }

  return {
    halfAperture: h,
    bfsRadius,
    minDepartureUm: minDepUm,
    maxDepartureUm: maxDepUm,
    pvDepartureUm: maxDepUm - minDepUm,
    maxAbsDepartureUm: maxAbsDepUm,
    maxSlopeDiffMrad,
    points,
  };
}

/**
 * Exact Fresnel & multi-layer thin-film interference reflectance via 2x2 Abeles
 * characteristic transfer matrix (unpolarized average of s and p + individual Rs/Rp/Ts/Tp).
 * Always returns physically conserved R in [0, 1], T in [0, 1], R + T = 1.
 *
 * @param {number} cosI - cos(theta_i) in (0, 1]
 * @param {number} n1 - Incident medium refractive index
 * @param {number} n2 - Transmitted medium refractive index
 * @param {number} wavelengthNm - Wavelength in nm
 * @param {string|Array} coating - 'none' | 'mgf2' | 'vcoat' | 'bbar4' | 'multilayer' | 'bragg' | 'anamorphic_cyan' | 'anamorphic_amber' | 'custom' | layer[]
 * @param {number} coatingLambdaNm - Design wavelength for quarter-wave coating (default 550 nm)
 * @param {Array|null} customStack - Optional custom layer stack when coating === 'custom'
 */
export function computeFresnel(
  cosI,
  n1,
  n2,
  wavelengthNm,
  coating = 'none',
  coatingLambdaNm = 550,
  customStack = null
) {
  return evaluateCoatingReflectance(cosI, n1, n2, wavelengthNm, coating, coatingLambdaNm, customStack);
}

/**
 * Exact Snell's law refraction & reflection vector calculation.
 * @param {number} dx - Unit ray direction x
 * @param {number} dy - Unit ray direction y
 * @param {number} nx - Unit surface normal x (oriented opposing the ray: d·n < 0)
 * @param {number} ny - Unit surface normal y
 * @param {number} n1 - Incident index
 * @param {number} n2 - Transmitted index
 */
export function snellRefract(dx, dy, nx, ny, n1, n2) {
  const cosI = -(dx * nx + dy * ny);
  const eta = n1 / n2;
  const sin2T = eta * eta * Math.max(0, 1 - cosI * cosI);

  // Reflection vector r = d + 2*cosI*n
  const rx = dx + 2 * cosI * nx;
  const ry = dy + 2 * cosI * ny;
  const rLen = Math.hypot(rx, ry) || 1;

  if (sin2T >= 1.0 - 1e-12) {
    return {
      tir: true,
      cosI,
      cosT: 0,
      rx: rx / rLen,
      ry: ry / rLen,
      tx: 0,
      ty: 0,
    };
  }

  const cosT = Math.sqrt(Math.max(0, 1 - sin2T));
  const k = eta * cosI - cosT;
  const tx = eta * dx + k * nx;
  const ty = eta * dy + k * ny;
  const tLen = Math.hypot(tx, ty) || 1;

  return {
    tir: false,
    cosI,
    cosT,
    rx: rx / rLen,
    ry: ry / rLen,
    tx: tx / tLen,
    ty: ty / tLen,
  };
}

/**
 * Generate polygon vertices in world space for a prism element.
 */
export function getPrismVertices(el) {
  const cx = el.x || 0;
  const cy = el.y || 0;
  const rot = ((el.rotation || 0) * Math.PI) / 180;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);

  let local = el.vertices;
  if (!local || local.length < 3) {
    const size = el.size || 38;
    const shape = el.shape || 'equilateral';
    if (shape === 'equilateral') {
      const r = size * 0.62;
      // Equilateral prism pointing up (apex at +y or -y)
      local = [
        [0, -r],
        [r * Math.cos(Math.PI / 6), r * Math.sin(Math.PI / 6)],
        [-r * Math.cos(Math.PI / 6), r * Math.sin(Math.PI / 6)],
      ];
    } else if (shape === 'jewel') {
      // Faceted hexagonal / brilliant-cut caustic crystal
      const r = size * 0.56;
      local = [
        [-r * 0.55, -r * 0.88],
        [r * 0.55, -r * 0.88],
        [r * 1.02, -r * 0.12],
        [r * 0.68, r * 0.78],
        [0, r * 1.05],
        [-r * 0.68, r * 0.78],
        [-r * 1.02, -r * 0.12],
      ];
    } else if (shape === 'pentaprism') {
      const r = size * 0.55;
      local = [];
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
        local.push([r * Math.cos(a), r * Math.sin(a)]);
      }
    } else {
      // Right-angle dispersing prism
      const h = size * 0.5;
      local = [
        [-h, -h],
        [h, 0],
        [-h, h],
      ];
    }
  }

  // Ensure Counter-Clockwise winding so outward edge normals are (ey, -ex)
  let signedArea = 0;
  for (let i = 0; i < local.length; i++) {
    const [x1, y1] = local[i];
    const [x2, y2] = local[(i + 1) % local.length];
    signedArea += x1 * y2 - x2 * y1;
  }
  const ordered = signedArea < 0 ? [...local].reverse() : local;

  return ordered.map(([lx, ly]) => ({
    x: cx + lx * cosR - ly * sinR,
    y: cy + lx * sinR + ly * cosR,
  }));
}

/**
 * Compile high-level optical elements into a flat list of analytical surfaces
 * for fast, exact ray-surface intersection.
 */
export function compileOpticalSystem(elements, options = {}) {
  const surfaces = [];
  const coatingOverride = options.coatingOverride || null; // e.g., 'none' or 'mgf2' for Split Compare

  for (const el of elements) {
    if (el.enabled === false) continue;
    const coating = coatingOverride !== null ? coatingOverride : (el.coating || 'none');
    const coatingLambdaNm = el.coatingLambdaNm || 550;
    const coatingStack = coatingOverride !== null ? null : (Array.isArray(el.coatingStack) ? el.coatingStack : null);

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

      const tempC = el.temperatureC ?? 20;
      const dn = el.dn ?? 0;

      surfaces.push({
        kind: 'conic',
        elementId: el.id,
        xv: xv1,
        y0: y0 + (el.y1 || 0),
        r: el.r1 || 0,
        k: k1,
        asph: asph1,
        halfAperture: h,
        leftGlass: 'AIR',
        rightGlass: el.glass || 'N-BK7',
        leftDn: 0,
        rightDn: dn,
        temperatureC: tempC,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      surfaces.push({
        kind: 'conic',
        elementId: el.id,
        xv: xv2,
        y0: y0 + (el.y2 || 0),
        r: el.r2 || 0,
        k: k2,
        asph: asph2,
        halfAperture: h,
        leftGlass: el.glass || 'N-BK7',
        rightGlass: 'AIR',
        leftDn: dn,
        rightDn: 0,
        temperatureC: tempC,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      // Absorbing lens barrel rims (top & bottom)
      const xTop1 = xv1 + surfaceSag(el.r1, h, k1, asph1);
      const xTop2 = xv2 + surfaceSag(el.r2, h, k2, asph2);
      if (xTop2 > xTop1 + 0.05) {
        surfaces.push({
          kind: 'absorber',
          elementId: el.id,
          x1: xTop1, y1: y0 + h,
          x2: xTop2, y2: y0 + h,
        });
        surfaces.push({
          kind: 'absorber',
          elementId: el.id,
          x1: xTop1, y1: y0 - h,
          x2: xTop2, y2: y0 - h,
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

      surfaces.push({
        kind: 'conic',
        elementId: el.id,
        xv: xv1,
        y0: y0 + (el.y1 || 0),
        r: el.r1 || 0,
        k: k1,
        asph: asph1,
        halfAperture: h,
        leftGlass: 'AIR',
        rightGlass: el.glass1 || 'N-BK7',
        leftDn: 0,
        rightDn: dn1,
        temperatureC: tempC,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      // Cemented interface (no AR coating needed between cemented glasses)
      surfaces.push({
        kind: 'conic',
        elementId: el.id,
        xv: xv2,
        y0: y0 + (el.y2 || 0),
        r: el.r2 || 0,
        k: k2,
        asph: asph2,
        halfAperture: h,
        leftGlass: el.glass1 || 'N-BK7',
        rightGlass: el.glass2 || 'N-SF11',
        leftDn: dn1,
        rightDn: dn2,
        temperatureC: tempC,
        coating: 'none',
        coatingLambdaNm,
        coatingStack: null,
      });

      surfaces.push({
        kind: 'conic',
        elementId: el.id,
        xv: xv3,
        y0: y0 + (el.y3 || 0),
        r: el.r3 || 0,
        k: k3,
        asph: asph3,
        halfAperture: h,
        leftGlass: el.glass2 || 'N-SF11',
        rightGlass: 'AIR',
        leftDn: dn2,
        rightDn: 0,
        temperatureC: tempC,
        coating,
        coatingLambdaNm,
        coatingStack,
      });

      const xTop1 = xv1 + surfaceSag(el.r1, h, k1, asph1);
      const xTop3 = xv3 + surfaceSag(el.r3, h, k3, asph3);
      if (xTop3 > xTop1 + 0.05) {
        surfaces.push({
          kind: 'absorber',
          elementId: el.id,
          x1: xTop1, y1: y0 + h,
          x2: xTop3, y2: y0 + h,
        });
        surfaces.push({
          kind: 'absorber',
          elementId: el.id,
          x1: xTop1, y1: y0 - h,
          x2: xTop3, y2: y0 - h,
        });
      }
    } else if (el.type === 'prism') {
      const verts = getPrismVertices(el);
      const tempC = el.temperatureC ?? 20;
      const dn = el.dn ?? 0;
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        const ex = b.x - a.x;
        const ey = b.y - a.y;
        const len = Math.hypot(ex, ey);
        if (len < 1e-6) continue;
        // Outward normal for CCW polygon
        const nx = ey / len;
        const ny = -ex / len;
        surfaces.push({
          kind: 'prism_edge',
          elementId: el.id,
          x1: a.x, y1: a.y,
          x2: b.x, y2: b.y,
          nx, ny,
          glass: el.glass || 'N-SF11',
          dn,
          temperatureC: tempC,
          coating,
          coatingLambdaNm,
          coatingStack,
        });
      }
    } else if (el.type === 'mirror') {
      const rot = ((el.rotation || 0) * Math.PI) / 180;
      surfaces.push({
        kind: 'mirror',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        r: el.r || 0,
        k: el.k || 0,
        asph: normalizeAsphere(el.asph),
        rotation: rot,
        cosR: Math.cos(rot),
        sinR: Math.sin(rot),
        halfAperture: safeHalfAperture(el.r, (el.diameter || 34) * 0.5, el.k || 0),
        reflectivity: el.reflectivity ?? 0.96,
      });
    } else if (el.type === 'aperture') {
      const innerH = Math.max(0.5, (el.diameter ?? 22) * 0.5);
      const outerH = Math.max(innerH + 4, (el.outerDiameter ?? 52) * 0.5);
      const y0 = el.y || 0;
      surfaces.push({
        kind: 'absorber',
        elementId: el.id,
        x1: el.x, y1: y0 + innerH,
        x2: el.x, y2: y0 + outerH,
      });
      surfaces.push({
        kind: 'absorber',
        elementId: el.id,
        x1: el.x, y1: y0 - outerH,
        x2: el.x, y2: y0 - innerH,
      });
    } else if (el.type === 'grating') {
      const rot = ((el.rotation || 0) * Math.PI) / 180;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const halfAperture = Math.max(2, (el.diameter || 38) * 0.5);
      const mode = el.mode === 'reflection' ? 'reflection' : 'transmission';
      const orders = normalizeDiffractionOrders(el.orders, [-1, 0, 1, 2]);
      surfaces.push({
        kind: 'grating',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        rotation: rot,
        cosR,
        sinR,
        halfAperture,
        mode,
        linesPerMm: Math.max(10, Number(el.linesPerMm) || 600),
        orders,
        blazeAngleDeg: Number.isFinite(el.blazeAngleDeg) ? el.blazeAngleDeg : (mode === 'reflection' ? 12 : 20),
        blazeIndex: Number.isFinite(el.blazeIndex) ? el.blazeIndex : 1.52,
        gratingProfile: el.gratingProfile || 'blazed',
        efficiency: Math.max(0.05, Math.min(1.0, el.efficiency ?? (mode === 'reflection' ? 0.92 : 0.96))),
      });
    } else if (el.type === 'zoneplate') {
      const halfAperture = Math.max(2, (el.diameter || 40) * 0.5);
      const order = Number.isFinite(el.order) ? Math.round(el.order) : 1;
      const orders = Array.isArray(el.orders) && el.orders.length > 0
        ? normalizeDiffractionOrders(el.orders, [order])
        : [order];
      surfaces.push({
        kind: 'zoneplate',
        elementId: el.id,
        xv: el.x,
        y0: el.y || 0,
        halfAperture,
        focalLength0: Number.isFinite(el.focalLength0) ? el.focalLength0 : 120,
        designWavelengthNm: Number.isFinite(el.designWavelengthNm) ? el.designWavelengthNm : FRAUNHOFER.d,
        order,
        orders,
        doeProfile: el.doeProfile === 'binary' ? 'binary' : 'kinoform',
        efficiency: Math.max(0.05, Math.min(1.0, el.efficiency ?? 0.98)),
      });
    } else if (el.type === 'grin') {
      surfaces.push(normalizeGrinSurface(el, { coatingOverride, is3D: false }));
    }
  }

  return surfaces;
}

/**
 * Exact damped Newton-Raphson intersection of 2D ray (ox, oy) + t*(dx, dy) with an
 * ISO 10110 even-order polynomial asphere surface:
 *   f(t) = (ox + t*dx - xv) - z(|oy + t*dy - y0|) = 0
 * Converges to |f(t)| < 1e-12 mm (strictly < 1e-9 mm) with exact analytical derivative & normal.
 */
function intersectEvenAsphere2D(ox, oy, dx, dy, xv, y0, r, k, halfAperture, asph) {
  const hasCurv = Boolean(r && Number.isFinite(r) && Math.abs(r) < PLANO_R_LIMIT);
  const c = hasCurv ? 1 / r : 0;
  const kp1 = 1 + k;

  // Gather robust starting guesses (base conic roots + vertex plane + rim sag plane)
  const guesses = [];
  const pushGuess = (t0) => {
    if (!Number.isFinite(t0) || t0 <= EPS) return;
    for (let i = 0; i < guesses.length; i++) {
      if (Math.abs(guesses[i] - t0) < 0.25) return;
    }
    guesses.push(t0);
  };

  if (hasCurv) {
    const ux = ox - xv;
    const uy = oy - y0;
    const A = c * (kp1 * dx * dx + dy * dy);
    const B = 2 * (c * (kp1 * ux * dx + uy * dy) - dx);
    const C = c * (kp1 * ux * ux + uy * uy) - 2 * ux;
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
        // Only keep vertex-branch conic roots near the aperture
        for (const cand of [r1, r2]) {
          if (!(cand > EPS)) continue;
          const cx = ox + cand * dx;
          const cy = oy + cand * dy - y0;
          if (Math.abs(cy) <= halfAperture * 1.45 && (1 - c * kp1 * (cx - xv)) > 1e-5) {
            pushGuess(cand);
          }
        }
      }
    }
  }

  if (Math.abs(dx) > 1e-9) {
    const tPlane = (xv - ox) / dx;
    pushGuess(tPlane);
    const rimSag = surfaceSag(r, halfAperture, k, asph);
    if (Math.abs(rimSag) > 0.2) {
      pushGuess((xv + rimSag - ox) / dx);
    }
  }

  const maxStep = Math.max(40, halfAperture * 3);
  let best = null;

  for (let gi = 0; gi < guesses.length; gi++) {
    let t = guesses[gi];
    // Ensure initial guess sits inside valid conic domain
    let yRel = oy + t * dy - y0;
    if (hasCurv && 1 - kp1 * c * c * yRel * yRel <= 1e-10) continue;

    let converged = false;
    let lastAbsF = Infinity;

    for (let iter = 0; iter < 32; iter++) {
      yRel = oy + t * dy - y0;
      const r2 = yRel * yRel;
      const alpha = surfaceSagSlopeOverR(r, r2, k, asph);
      if (alpha === null) break;

      const f = (ox + t * dx - xv) - surfaceSag(r, yRel, k, asph);
      const absF = Math.abs(f);
      lastAbsF = absF;
      if (absF < 1e-12) {
        converged = true;
        break;
      }

      const fp = dx - alpha * yRel * dy;
      if (!Number.isFinite(fp) || Math.abs(fp) < 1e-12) break;

      let step = f / fp;
      if (step > maxStep) step = maxStep;
      else if (step < -maxStep) step = -maxStep;

      // Damped backtracking to prevent leaving conic domain or diverging
      let accepted = false;
      let usedStep = step;
      for (let bt = 0; bt < 6; bt++) {
        const tCand = t - usedStep;
        const yCand = oy + tCand * dy - y0;
        const r2Cand = yCand * yCand;
        if (!hasCurv || 1 - kp1 * c * c * r2Cand > 1e-10) {
          const fCand = (ox + tCand * dx - xv) - surfaceSag(r, yCand, k, asph);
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
    if (!Number.isFinite(t) || t <= EPS) continue;

    const x = ox + t * dx;
    const y = oy + t * dy;
    const dy0 = y - y0;
    if (Math.abs(dy0) > halfAperture + 1e-7) continue;

    const alpha = surfaceSagSlopeOverR(r, dy0 * dy0, k, asph);
    if (alpha === null) continue;
    const residual = Math.abs((x - xv) - surfaceSag(r, dy0, k, asph));
    if (residual >= 1e-9) continue;

    if (!best || t < best.t) {
      // Exact analytical normal pointing in +x direction: grad((x - xv) - z(y - y0)) = (1, -alpha*(y - y0))
      const nyRaw = -alpha * dy0;
      const gLen = Math.hypot(1, nyRaw) || 1;
      best = { t, x, y, nx: 1 / gLen, ny: nyRaw / gLen, residual };
    }
  }

  return best;
}

/**
 * Intersect ray (ox, oy) + t*(dx, dy) with a conic or even-order polynomial asphere surface at vertex (xv, y0).
 * Returns { t, x, y, nx, ny } where (nx, ny) points in the +x direction (leftGlass -> rightGlass).
 */
export function intersectConic(ox, oy, dx, dy, xv, y0, r, k, halfAperture, asph = null) {
  const normAsph = asph ? normalizeAsphere(asph) : null;
  if (normAsph) {
    return intersectEvenAsphere2D(ox, oy, dx, dy, xv, y0, r, k, halfAperture, normAsph);
  }

  if (!r || !Number.isFinite(r) || Math.abs(r) >= PLANO_R_LIMIT) {
    // Flat plane x = xv
    if (Math.abs(dx) < 1e-12) return null;
    const t = (xv - ox) / dx;
    if (t <= EPS) return null;
    const y = oy + t * dy;
    if (Math.abs(y - y0) > halfAperture) return null;
    return { t, x: xv, y, nx: 1, ny: 0 };
  }

  const c = 1 / r;
  const kp1 = 1 + k;
  const ux = ox - xv;
  const uy = oy - y0;

  const A = c * (kp1 * dx * dx + dy * dy);
  const B = 2 * (c * (kp1 * ux * dx + uy * dy) - dx);
  const C = c * (kp1 * ux * ux + uy * uy) - 2 * ux;

  const candidates = [];
  if (Math.abs(A) < 1e-12) {
    if (Math.abs(B) > 1e-12) candidates.push(-C / B);
  } else {
    const disc = B * B - 4 * A * C;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    if (Math.abs(B) < 1e-12) {
      candidates.push((-B - sqrtD) / (2 * A), (-B + sqrtD) / (2 * A));
    } else {
      // Numerically stable Citardauq quadratic roots
      const q = -0.5 * (B + (B >= 0 ? sqrtD : -sqrtD));
      if (Math.abs(q) > 1e-15) {
        candidates.push(q / A, C / q);
      }
    }
  }

  let best = null;
  for (const t of candidates) {
    if (!Number.isFinite(t) || t <= EPS) continue;
    const x = ox + t * dx;
    const y = oy + t * dy;
    const dy0 = y - y0;
    if (Math.abs(dy0) > halfAperture + 1e-7) continue;

    // Ensure point lies on the valid vertex branch of the conic (not far hemisphere)
    const gx = 1 - c * kp1 * (x - xv);
    if (gx <= 1e-6) continue;

    if (!best || t < best.t) {
      const gy = -c * dy0;
      const gLen = Math.hypot(gx, gy) || 1;
      best = { t, x, y, nx: gx / gLen, ny: gy / gLen };
    }
  }
  return best;
}

/**
 * Intersect ray (ox, oy) + t*(dx, dy) with line segment (x1, y1) -> (x2, y2).
 */
function intersectSegment(ox, oy, dx, dy, x1, y1, x2, y2) {
  const sx = x2 - x1;
  const sy = y2 - y1;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-12) return null;

  const qpx = x1 - ox;
  const qpy = y1 - oy;
  const t = (qpx * sy - qpy * sx) / denom;
  if (t <= EPS) return null;

  const u = (qpx * dy - qpy * dx) / denom;
  if (u < -1e-6 || u > 1 + 1e-6) return null;

  return { t, x: ox + t * dx, y: oy + t * dy };
}

/**
 * Intersect ray with a potentially rotated conic or even-aspheric mirror.
 */
function intersectMirror(ox, oy, dx, dy, surf) {
  if (Math.abs(surf.rotation) < 1e-9) {
    return intersectConic(ox, oy, dx, dy, surf.xv, surf.y0, surf.r, surf.k, surf.halfAperture, surf.asph);
  }
  // Transform ray into mirror-local space
  const rx = ox - surf.xv;
  const ry = oy - surf.y0;
  const lox = rx * surf.cosR + ry * surf.sinR;
  const loy = -rx * surf.sinR + ry * surf.cosR;
  const ldx = dx * surf.cosR + dy * surf.sinR;
  const ldy = -dx * surf.sinR + dy * surf.cosR;

  const hit = intersectConic(lox, loy, ldx, ldy, 0, 0, surf.r, surf.k, surf.halfAperture, surf.asph);
  if (!hit) return null;

  const wx = surf.xv + hit.x * surf.cosR - hit.y * surf.sinR;
  const wy = surf.y0 + hit.x * surf.sinR + hit.y * surf.cosR;
  const wnx = hit.nx * surf.cosR - hit.ny * surf.sinR;
  const wny = hit.nx * surf.sinR + hit.ny * surf.cosR;
  return { t: hit.t, x: wx, y: wy, nx: wnx, ny: wny };
}

/**
 * Intersect a 2D ray with a flat (optionally rotated) diffraction grating surface.
 * Returns { t, x, y, nx, ny, tx, ty, localY } where (nx, ny) is the surface normal
 * and (tx, ty) is the unit dispersion tangent perpendicular to the grooves.
 */
function intersectGrating2D(ox, oy, dx, dy, surf) {
  const rx = ox - surf.xv;
  const ry = oy - surf.y0;
  const lox = rx * surf.cosR + ry * surf.sinR;
  const loy = -rx * surf.sinR + ry * surf.cosR;
  const ldx = dx * surf.cosR + dy * surf.sinR;
  const ldy = -dx * surf.sinR + dy * surf.cosR;

  if (Math.abs(ldx) < 1e-12) return null;
  const t = -lox / ldx;
  if (t <= EPS) return null;
  const ly = loy + t * ldy;
  if (Math.abs(ly) > surf.halfAperture + 1e-7) return null;

  const wx = surf.xv - ly * surf.sinR;
  const wy = surf.y0 + ly * surf.cosR;
  return {
    t,
    x: wx,
    y: wy,
    nx: surf.cosR,
    ny: surf.sinR,
    tx: -surf.sinR,
    ty: surf.cosR,
    localY: ly,
  };
}

/**
 * Intersect a 2D ray with a flat axial Fresnel Zone Plate / Diffractive Phase Lens (DOE).
 */
function intersectZonePlate2D(ox, oy, dx, dy, surf) {
  if (Math.abs(dx) < 1e-12) return null;
  const t = (surf.xv - ox) / dx;
  if (t <= EPS) return null;
  const y = oy + t * dy;
  const yRel = y - surf.y0;
  if (Math.abs(yRel) > surf.halfAperture + 1e-7) return null;
  return { t, x: surf.xv, y, yRel, nx: 1, ny: 0 };
}

/**
 * Trace a single spectral ray (and optional Fresnel ghost reflection branches)
 * through a compiled optical system.
 */
export function traceSingleRay(rayInit, surfaces, options = {}) {
  const {
    maxBounces = 14,
    maxDist = 420,
    sensorX = 160,
    sensorHalfHeight = 65,
    traceGhosts = true,
    minGhostEnergy = 0.008,
    maxGhostDepth = 2,
  } = options;

  const segments = [];
  const sensorHits = [];

  // Stack for iterative ray + ghost + diffraction-order tracing (avoids deep recursion)
  const queue = [{
    ox: rayInit.ox,
    oy: rayInit.oy,
    dx: rayInit.dx,
    dy: rayInit.dy,
    wavelength: rayInit.wavelength,
    intensity: rayInit.intensity ?? 1.0,
    bounces: 0,
    ghostDepth: 0,
    isGhost: false,
    rayIndex: rayInit.rayIndex ?? 0,
    pupilY: rayInit.pupilY ?? rayInit.oy,
    inGlass: false,
    diffractionOrder: 0,
  }];

  let ghostCount = 0;
  let branchCount = 0;
  const MAX_GHOSTS_PER_RAY = 4;
  const MAX_BRANCHES_PER_RAY = 28;

  while (queue.length > 0) {
    const r = queue.pop();
    if (!Number.isFinite(r.ox) || !Number.isFinite(r.oy) ||
        !Number.isFinite(r.dx) || !Number.isFinite(r.dy) ||
        r.intensity < 1e-4) {
      continue;
    }

    const dLen = Math.hypot(r.dx, r.dy);
    if (dLen < 1e-9) continue;
    const dx = r.dx / dLen;
    const dy = r.dy / dLen;

    // Find nearest surface hit
    let nearest = null;
    for (let i = 0; i < surfaces.length; i++) {
      const s = surfaces[i];
      let hit = null;
      if (s.kind === 'conic') {
        hit = intersectConic(r.ox, r.oy, dx, dy, s.xv, s.y0, s.r, s.k, s.halfAperture, s.asph);
      } else if (s.kind === 'prism_edge') {
        const segHit = intersectSegment(r.ox, r.oy, dx, dy, s.x1, s.y1, s.x2, s.y2);
        if (segHit) hit = { ...segHit, nx: s.nx, ny: s.ny };
      } else if (s.kind === 'mirror') {
        hit = intersectMirror(r.ox, r.oy, dx, dy, s);
      } else if (s.kind === 'grating') {
        hit = intersectGrating2D(r.ox, r.oy, dx, dy, s);
      } else if (s.kind === 'zoneplate') {
        hit = intersectZonePlate2D(r.ox, r.oy, dx, dy, s);
      } else if (s.kind === 'grin') {
        hit = intersectGrinSlab2D(r.ox, r.oy, dx, dy, s);
      } else if (s.kind === 'absorber') {
        hit = intersectSegment(r.ox, r.oy, dx, dy, s.x1, s.y1, s.x2, s.y2);
      }

      if (hit && hit.t > EPS && (!nearest || hit.t < nearest.hit.t)) {
        nearest = { surf: s, hit };
      }
    }

    // Check if the ray crosses the sensor plane BEFORE hitting the next surface
    let hitSensorBeforeSurface = false;
    let tSensor = Infinity;
    if (Number.isFinite(sensorX) && Math.abs(dx) > 1e-9) {
      const ts = (sensorX - r.ox) / dx;
      if (ts > EPS && ts < (nearest ? nearest.hit.t : maxDist)) {
        const sy = r.oy + ts * dy;
        if (Math.abs(sy) <= sensorHalfHeight) {
          tSensor = ts;
          hitSensorBeforeSurface = true;
          sensorHits.push({
            x: sensorX,
            y: sy,
            dx,
            dy,
            slope: dy / dx,
            wavelength: r.wavelength,
            intensity: r.intensity,
            isGhost: r.isGhost,
            rayIndex: r.rayIndex,
            pupilY: r.pupilY,
            diffractionOrder: r.diffractionOrder ?? 0,
          });
        }
      }
    }

    if (!nearest) {
      // Ray escapes to infinity (clip at maxDist or sensor if hitSensorStops is set)
      const dist = hitSensorBeforeSurface && options.stopAtSensor ? tSensor : maxDist;
      const x2 = r.ox + dx * dist;
      const y2 = r.oy + dy * dist;
      if (Number.isFinite(x2) && Number.isFinite(y2)) {
        segments.push({
          x1: r.ox, y1: r.oy,
          x2, y2,
          wavelength: r.wavelength,
          intensity: r.intensity,
          isGhost: r.isGhost,
          isTIR: false,
          inGlass: r.inGlass,
          depth: r.bounces,
          diffractionOrder: r.diffractionOrder ?? 0,
        });
      }
      continue;
    }

    const { surf, hit } = nearest;

    // Record segment up to surface hit (skip zero-length segment when ray starts inside a GRIN medium)
    if (!hit.startedInside) {
      segments.push({
        x1: r.ox, y1: r.oy,
        x2: hit.x, y2: hit.y,
        wavelength: r.wavelength,
        intensity: r.intensity,
        isGhost: r.isGhost,
        isTIR: false,
        inGlass: r.inGlass,
        depth: r.bounces,
        elementId: surf.elementId,
        diffractionOrder: r.diffractionOrder ?? 0,
      });
    }

    if (surf.kind === 'absorber' || r.bounces >= maxBounces) {
      continue;
    }

    if (surf.kind === 'grin') {
      const isRadial = surf.profile === 'radial';
      let inDx = dx;
      let inDy = dy;
      let inEnergy = r.intensity;

      if (!hit.startedInside) {
        if (isRadial) {
          // Cladding/barrel wall absorbs rays striking top/bottom outside end-faces
          if (hit.entryFace === 'top' || hit.entryFace === 'bottom') {
            continue;
          }
          const nIn = evaluateGrinField(surf, hit.x, hit.y, 0, r.wavelength).n;
          const snellIn = snellRefract(dx, dy, hit.nx, hit.ny, 1.0, nIn);
          const fresnelIn = computeFresnel(
            snellIn.cosI, 1.0, nIn, r.wavelength,
            surf.coating, surf.coatingLambdaNm, surf.coatingStack
          );
          if (snellIn.tir || fresnelIn.isTIR) {
            queue.push({
              ox: hit.x + snellIn.rx * 2e-4,
              oy: hit.y + snellIn.ry * 2e-4,
              dx: snellIn.rx,
              dy: snellIn.ry,
              wavelength: r.wavelength,
              intensity: r.intensity,
              bounces: r.bounces + 1,
              ghostDepth: r.ghostDepth,
              isGhost: r.isGhost,
              rayIndex: r.rayIndex,
              pupilY: r.pupilY,
              inGlass: false,
            });
            continue;
          }
          inDx = snellIn.tx;
          inDy = snellIn.ty;
          inEnergy = r.intensity * fresnelIn.T;

          // Optional entrance Fresnel ghost reflection
          const reflEnergy = r.intensity * fresnelIn.R;
          const isStrongDielectricRefl = fresnelIn.R >= 0.25 && reflEnergy >= 0.02;
          if (
            (traceGhosts || isStrongDielectricRefl) &&
            r.ghostDepth < maxGhostDepth &&
            ghostCount < MAX_GHOSTS_PER_RAY &&
            reflEnergy >= minGhostEnergy
          ) {
            ghostCount++;
            queue.push({
              ox: hit.x + snellIn.rx * 2e-4,
              oy: hit.y + snellIn.ry * 2e-4,
              dx: snellIn.rx,
              dy: snellIn.ry,
              wavelength: r.wavelength,
              intensity: reflEnergy,
              bounces: r.bounces + 1,
              ghostDepth: r.ghostDepth + 1,
              isGhost: !isStrongDielectricRefl,
              rayIndex: r.rayIndex,
              pupilY: r.pupilY,
              inGlass: false,
            });
          }
        } else if (hit.entryFace === 'bottom') {
          // Ground/pavement boundary absorbs rays entering from underneath
          continue;
        }
      }

      if (inEnergy < 1e-4) continue;

      const grinRes = integrateGrinRay2D(
        surf,
        hit.x,
        hit.y,
        inDx,
        inDy,
        r.wavelength,
        {
          sensorX,
          sensorHalfHeight,
          stepSizeMm: options.grinStepSizeMm,
          visualSegSpacingMm: options.grinVisualSegSpacingMm,
        }
      );

      for (let gi = 0; gi < grinRes.segments.length; gi++) {
        const gseg = grinRes.segments[gi];
        segments.push({
          x1: gseg.x1, y1: gseg.y1,
          x2: gseg.x2, y2: gseg.y2,
          wavelength: r.wavelength,
          intensity: inEnergy,
          isGhost: r.isGhost,
          isTIR: false,
          inGlass: isRadial,
          inGrin: true,
          depth: r.bounces + 1,
          elementId: surf.elementId,
          diffractionOrder: r.diffractionOrder ?? 0,
        });
      }

      for (let hi = 0; hi < grinRes.internalSensorHits.length; hi++) {
        const ih = grinRes.internalSensorHits[hi];
        sensorHits.push({
          x: ih.x,
          y: ih.y,
          dx: ih.dx,
          dy: ih.dy,
          slope: ih.slope,
          wavelength: r.wavelength,
          intensity: inEnergy,
          isGhost: r.isGhost,
          rayIndex: r.rayIndex,
          pupilY: r.pupilY,
          diffractionOrder: r.diffractionOrder ?? 0,
        });
      }

      if (grinRes.absorbed) {
        continue;
      }

      // Outward normal at exit face
      let outNx = 1, outNy = 0;
      if (grinRes.exitFace === 'left') { outNx = -1; outNy = 0; }
      else if (grinRes.exitFace === 'top') { outNx = 0; outNy = 1; }
      else if (grinRes.exitFace === 'bottom') { outNx = 0; outNy = -1; }

      if (isRadial) {
        // Exit glass -> AIR with exact Snell + Fresnel refraction
        const snellOut = snellRefract(grinRes.exitDx, grinRes.exitDy, -outNx, -outNy, grinRes.exitN, 1.0);
        const fresnelOut = computeFresnel(
          snellOut.cosI, grinRes.exitN, 1.0, r.wavelength,
          surf.coating, surf.coatingLambdaNm, surf.coatingStack
        );
        if (snellOut.tir || fresnelOut.isTIR) {
          queue.push({
            ox: grinRes.exitX - outNx * 2e-4,
            oy: grinRes.exitY - outNy * 2e-4,
            dx: snellOut.rx,
            dy: snellOut.ry,
            wavelength: r.wavelength,
            intensity: inEnergy,
            bounces: r.bounces + 1,
            ghostDepth: r.ghostDepth,
            isGhost: r.isGhost,
            rayIndex: r.rayIndex,
            pupilY: r.pupilY,
            inGlass: true,
          });
        } else {
          const outEnergy = inEnergy * fresnelOut.T;
          if (outEnergy > 1e-4) {
            queue.push({
              ox: grinRes.exitX + outNx * 2e-4,
              oy: grinRes.exitY + outNy * 2e-4,
              dx: snellOut.tx,
              dy: snellOut.ty,
              wavelength: r.wavelength,
              intensity: outEnergy,
              bounces: r.bounces + 1,
              ghostDepth: r.ghostDepth,
              isGhost: r.isGhost,
              rayIndex: r.rayIndex,
              pupilY: r.pupilY,
              inGlass: false,
            });
          }
        }
      } else {
        // Atmospheric mirage slab: smooth continuous exit into ambient air
        queue.push({
          ox: grinRes.exitX + outNx * 2e-4,
          oy: grinRes.exitY + outNy * 2e-4,
          dx: grinRes.exitDx,
          dy: grinRes.exitDy,
          wavelength: r.wavelength,
          intensity: inEnergy,
          bounces: r.bounces + 1,
          ghostDepth: r.ghostDepth,
          isGhost: r.isGhost,
          rayIndex: r.rayIndex,
          pupilY: r.pupilY,
          inGlass: false,
        });
      }
      continue;
    }

    if (surf.kind === 'grating') {
      let nx = hit.nx;
      let ny = hit.ny;
      if (dx * nx + dy * ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      const orderRays = computeGratingOrders2D(
        dx, dy, nx, ny, hit.tx, hit.ty, r.wavelength, surf, 1.0, 1.0
      );
      for (let oi = 0; oi < orderRays.length; oi++) {
        if (branchCount >= MAX_BRANCHES_PER_RAY) break;
        const ord = orderRays[oi];
        const outEnergy = r.intensity * ord.efficiency * surf.efficiency;
        if (outEnergy < 1e-4) continue;
        branchCount++;
        queue.push({
          ox: hit.x + ord.dx * 1e-4,
          oy: hit.y + ord.dy * 1e-4,
          dx: ord.dx,
          dy: ord.dy,
          wavelength: r.wavelength,
          intensity: outEnergy,
          bounces: r.bounces + 1,
          ghostDepth: r.ghostDepth,
          isGhost: r.isGhost,
          rayIndex: r.rayIndex,
          pupilY: r.pupilY,
          inGlass: false,
          diffractionOrder: ord.order,
        });
      }
      continue;
    }

    if (surf.kind === 'zoneplate') {
      const orders = surf.orders || [surf.order ?? 1];
      for (let oi = 0; oi < orders.length; oi++) {
        if (branchCount >= MAX_BRANCHES_PER_RAY) break;
        const m = orders[oi];
        const diff = zonePlateDiffract2D(
          dx, dy, hit.yRel, r.wavelength, surf.focalLength0, surf.designWavelengthNm, m, 1.0, 1.0
        );
        if (diff.evanescent) continue;
        const eff = orders.length === 1
          ? computeZonePlateEfficiency(m, r.wavelength, surf.designWavelengthNm, surf.doeProfile)
          : computeZonePlateEfficiency(m, r.wavelength, surf.designWavelengthNm, surf.doeProfile);
        const outEnergy = r.intensity * eff * surf.efficiency;
        if (outEnergy < 1e-4) continue;
        branchCount++;
        queue.push({
          ox: hit.x + diff.dx * 1e-4,
          oy: hit.y + diff.dy * 1e-4,
          dx: diff.dx,
          dy: diff.dy,
          wavelength: r.wavelength,
          intensity: outEnergy,
          bounces: r.bounces + 1,
          ghostDepth: r.ghostDepth,
          isGhost: r.isGhost,
          rayIndex: r.rayIndex,
          pupilY: r.pupilY,
          inGlass: false,
          diffractionOrder: m,
        });
      }
      continue;
    }

    if (surf.kind === 'mirror') {
      let nx = hit.nx;
      let ny = hit.ny;
      if (dx * nx + dy * ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      const cosI = -(dx * nx + dy * ny);
      const rx = dx + 2 * cosI * nx;
      const ry = dy + 2 * cosI * ny;
      const rLen = Math.hypot(rx, ry) || 1;
      queue.push({
        ox: hit.x + (rx / rLen) * 1e-4,
        oy: hit.y + (ry / rLen) * 1e-4,
        dx: rx / rLen,
        dy: ry / rLen,
        wavelength: r.wavelength,
        intensity: r.intensity * surf.reflectivity,
        bounces: r.bounces + 1,
        ghostDepth: r.ghostDepth,
        isGhost: r.isGhost,
        rayIndex: r.rayIndex,
        pupilY: r.pupilY,
        inGlass: false,
      });
      continue;
    }

    // Determine incident & transmitted media from surface normal orientation
    let n1Glass, n2Glass, n1Dn = 0, n2Dn = 0, nx, ny;
    if (surf.kind === 'conic') {
      // surf normal (hit.nx, hit.ny) points from leftGlass -> rightGlass (+x side)
      const dot = dx * hit.nx + dy * hit.ny;
      if (dot > 0) {
        // Traveling left -> right
        n1Glass = surf.leftGlass;
        n2Glass = surf.rightGlass;
        n1Dn = surf.leftDn || 0;
        n2Dn = surf.rightDn || 0;
        nx = -hit.nx;
        ny = -hit.ny;
      } else {
        // Traveling right -> left
        n1Glass = surf.rightGlass;
        n2Glass = surf.leftGlass;
        n1Dn = surf.rightDn || 0;
        n2Dn = surf.leftDn || 0;
        nx = hit.nx;
        ny = hit.ny;
      }
    } else {
      // prism_edge: (hit.nx, hit.ny) points outward from glass -> AIR
      const dot = dx * hit.nx + dy * hit.ny;
      if (dot < 0) {
        // Entering prism from AIR -> glass
        n1Glass = 'AIR';
        n2Glass = surf.glass;
        n1Dn = 0;
        n2Dn = surf.dn || 0;
        nx = hit.nx;
        ny = hit.ny;
      } else {
        // Exiting prism from glass -> AIR
        n1Glass = surf.glass;
        n2Glass = 'AIR';
        n1Dn = surf.dn || 0;
        n2Dn = 0;
        nx = -hit.nx;
        ny = -hit.ny;
      }
    }

    const tempC = surf.temperatureC ?? 20;
    const n1 = refractiveIndex(n1Glass, r.wavelength, tempC, n1Dn);
    const n2 = refractiveIndex(n2Glass, r.wavelength, tempC, n2Dn);
    const snell = snellRefract(dx, dy, nx, ny, n1, n2);
    const fresnel = computeFresnel(
      snell.cosI,
      n1,
      n2,
      r.wavelength,
      surf.coating,
      surf.coatingLambdaNm,
      surf.coatingStack
    );

    if (snell.tir || fresnel.isTIR) {
      // Total Internal Reflection (full energy conservation)
      queue.push({
        ox: hit.x + snell.rx * 1e-4,
        oy: hit.y + snell.ry * 1e-4,
        dx: snell.rx,
        dy: snell.ry,
        wavelength: r.wavelength,
        intensity: r.intensity,
        bounces: r.bounces + 1,
        ghostDepth: r.ghostDepth,
        isGhost: r.isGhost,
        rayIndex: r.rayIndex,
        pupilY: r.pupilY,
        inGlass: n1Glass !== 'AIR',
      });
    } else {
      // Transmitted refracted ray
      const transEnergy = r.intensity * fresnel.T;
      if (transEnergy > 1e-4) {
        queue.push({
          ox: hit.x + snell.tx * 1e-4,
          oy: hit.y + snell.ty * 1e-4,
          dx: snell.tx,
          dy: snell.ty,
          wavelength: r.wavelength,
          intensity: transEnergy,
          bounces: r.bounces + 1,
          ghostDepth: r.ghostDepth,
          isGhost: r.isGhost,
          rayIndex: r.rayIndex,
          pupilY: r.pupilY,
          inGlass: n2Glass !== 'AIR',
        });
      }

      // Fresnel / thin-film reflected ray (faint ghost or bright Bragg dichroic reflection)
      const reflEnergy = r.intensity * fresnel.R;
      const isStrongDielectricRefl = fresnel.R >= 0.25 && reflEnergy >= 0.02;
      if (
        (traceGhosts || isStrongDielectricRefl) &&
        r.ghostDepth < maxGhostDepth &&
        ghostCount < MAX_GHOSTS_PER_RAY &&
        reflEnergy >= minGhostEnergy
      ) {
        ghostCount++;
        queue.push({
          ox: hit.x + snell.rx * 1e-4,
          oy: hit.y + snell.ry * 1e-4,
          dx: snell.rx,
          dy: snell.ry,
          wavelength: r.wavelength,
          intensity: reflEnergy,
          bounces: r.bounces + 1,
          ghostDepth: r.ghostDepth + 1,
          isGhost: !isStrongDielectricRefl,
          rayIndex: r.rayIndex,
          pupilY: r.pupilY,
          inGlass: n1Glass !== 'AIR',
        });
      }
    }
  }

  return { segments, sensorHits };
}

/**
 * Trace a full polychromatic bundle of rays across 9–15 spectral wavelengths.
 *
 * @param {Array} elements - Optical elements list
 * @param {Object} source - { type: 'collimated'|'point'|'off-axis', x, y, angleDeg, beamHeight, spreadDeg, rayCount, wavelengthCount }
 * @param {Object} options - { sensorX, sensorHalfHeight, traceGhosts, coatingOverride, maxDist, maxBounces }
 */
export function traceOpticalSystem(elements, source = {}, options = {}) {
  const surfaces = compileOpticalSystem(elements, {
    coatingOverride: options.coatingOverride ?? null,
  });

  const wavelengthCount = Math.max(3, Math.min(21, source.wavelengthCount ?? 11));
  const spectrum = generateSpectrum(wavelengthCount);
  const rayCount = Math.max(3, Math.min(65, source.rayCount ?? 19));

  const srcType = source.type || 'collimated';
  const srcX = source.x ?? -24;
  const srcY = source.y ?? 0;
  const angleRad = ((source.angleDeg ?? 0) * Math.PI) / 180;
  const beamHeight = source.beamHeight ?? 30;
  const spreadRad = ((source.spreadDeg ?? 20) * Math.PI) / 180;

  const allSegments = [];
  const allSensorHits = [];
  let totalEmittedEnergy = 0;
  let totalTransmittedEnergy = 0;
  let totalGhostEnergy = 0;

  for (let wi = 0; wi < spectrum.length; wi++) {
    const band = spectrum[wi];
    const wl = band.wavelength;

    for (let ri = 0; ri < rayCount; ri++) {
      const frac = rayCount === 1 ? 0 : (ri / (rayCount - 1)) * 2 - 1; // [-1, +1]
      let ox, oy, dx, dy, pupilY;

      if (srcType === 'point') {
        const a = angleRad + frac * (spreadRad * 0.5);
        ox = srcX;
        oy = srcY;
        dx = Math.cos(a);
        dy = Math.sin(a);
        pupilY = frac * (beamHeight * 0.5);
      } else if (srcType === 'off-axis') {
        const effectiveAngle = Math.abs(angleRad) < 0.01 ? (7.5 * Math.PI) / 180 : angleRad;
        // Aim bundle centered at optical entrance (x ≈ 20) so off-axis beam passes cleanly through lens
        const targetX = source.aimX ?? 22;
        const offsetY = srcY - Math.tan(effectiveAngle) * (targetX - srcX);
        ox = srcX;
        oy = offsetY + frac * (beamHeight * 0.5);
        dx = Math.cos(effectiveAngle);
        dy = Math.sin(effectiveAngle);
        pupilY = frac * (beamHeight * 0.5);
      } else {
        // Collimated parallel beam (with optional tilt angleDeg)
        const targetX = source.aimX ?? 22;
        const offsetY = srcY - Math.tan(angleRad) * (targetX - srcX);
        ox = srcX;
        oy = offsetY + frac * (beamHeight * 0.5);
        dx = Math.cos(angleRad);
        dy = Math.sin(angleRad);
        pupilY = frac * (beamHeight * 0.5);
      }

      totalEmittedEnergy += 1.0;

      const res = traceSingleRay(
        { ox, oy, dx, dy, wavelength: wl, intensity: 1.0, rayIndex: ri, pupilY },
        surfaces,
        {
          maxBounces: options.maxBounces ?? 14,
          maxDist: options.maxDist ?? 420,
          sensorX: options.sensorX ?? 160,
          sensorHalfHeight: options.sensorHalfHeight ?? 75,
          traceGhosts: options.traceGhosts ?? true,
          minGhostEnergy: options.minGhostEnergy ?? 0.004,
          maxGhostDepth: options.maxGhostDepth ?? 2,
          stopAtSensor: options.stopAtSensor ?? false,
        }
      );

      for (let s = 0; s < res.segments.length; s++) {
        const seg = res.segments[s];
        seg.bandIndex = wi;
        if (seg.isGhost) totalGhostEnergy += seg.intensity;
        allSegments.push(seg);
      }

      for (let h = 0; h < res.sensorHits.length; h++) {
        const hit = res.sensorHits[h];
        hit.bandIndex = wi;
        if (!hit.isGhost) totalTransmittedEnergy += hit.intensity;
        allSensorHits.push(hit);
      }
    }
  }

  const transmissionPct = totalEmittedEnergy > 0
    ? Math.min(100, (totalTransmittedEnergy / totalEmittedEnergy) * 100)
    : 0;

  return {
    spectrum,
    surfaces,
    segments: allSegments,
    sensorHits: allSensorHits,
    stats: {
      rayCount: rayCount * spectrum.length,
      segmentCount: allSegments.length,
      sensorHitCount: allSensorHits.length,
      transmissionPct,
      ghostEnergyRatio: totalEmittedEnergy > 0 ? totalGhostEnergy / totalEmittedEnergy : 0,
    },
  };
}

/**
 * Tiny exact Gaussian elimination solver for 2x2 or 3x3 linear systems (A * x = b).
 */
function solveSmallLinearSystem(A, b) {
  const n = b.length;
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
    if (maxVal < 1e-14) return null;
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
  return x;
}

/**
 * 1-Click "Zero Spherical Aberration (Auto-k/A4)" solver.
 * Uses damped Levenberg-Marquardt optimization on exact meridional ray heights at the
 * monochromatic Fraunhofer d-line paraxial focal plane to collapse marginal spherical
 * aberration caustics into a razor-sharp diffraction-limited spot.
 *
 * @param {Array} elements - Current optical bench elements (not mutated)
 * @param {string} elementId - Target lens/doublet/mirror element ID
 * @param {number} surfaceIndex - Surface index: 1 (Front), 2 (Rear / Cement), 3 (Doublet Rear)
 * @param {Object} options - { wavelength, beamHeight, sourceX, allowA6Polish }
 */
export function optimizeSurfaceAsphereForSA(elements, elementId, surfaceIndex = 1, options = {}) {
  const wavelength = options.wavelength ?? 587.5618; // Fraunhofer d-line
  const allowA6Polish = options.allowA6Polish !== false;
  const cloned = JSON.parse(JSON.stringify(elements));
  const target = cloned.find((e) => e.id === elementId && e.enabled !== false);

  if (!target || (target.type !== 'lens' && target.type !== 'doublet' && target.type !== 'mirror')) {
    return { ok: false, reason: 'Select an enabled lens, doublet, or mirror surface.' };
  }

  const getSurfRadius = (el, idx) => {
    if (el.type === 'mirror') return el.r || 0;
    if (idx === 1) return el.r1 || 0;
    if (idx === 2) return el.r2 || 0;
    return el.r3 || 0;
  };

  const getSurfCurrent = (el, idx) => {
    if (el.type === 'mirror') {
      const a = el.asph || {};
      return { k: el.k || 0, a4: a.a4 || 0, a6: a.a6 || 0, a8: a.a8 || 0, a10: a.a10 || 0 };
    }
    const kKey = idx === 1 ? 'k1' : idx === 2 ? 'k2' : 'k3';
    const aKey = idx === 1 ? 'asph1' : idx === 2 ? 'asph2' : 'asph3';
    const a = el[aKey] || {};
    return { k: el[kKey] || 0, a4: a.a4 || 0, a6: a.a6 || 0, a8: a.a8 || 0, a10: a.a10 || 0 };
  };

  const setSurfParams = (el, idx, k, a4, a6, a8 = 0, a10 = 0) => {
    const clean = (v) => (Math.abs(v) < 1e-20 || !Number.isFinite(v) ? 0 : v);
    const asphObj = { a4: clean(a4), a6: clean(a6), a8: clean(a8), a10: clean(a10) };
    if (el.type === 'mirror') {
      el.k = clean(k);
      el.asph = asphObj;
    } else {
      const kKey = idx === 1 ? 'k1' : idx === 2 ? 'k2' : 'k3';
      const aKey = idx === 1 ? 'asph1' : idx === 2 ? 'asph2' : 'asph3';
      el[kKey] = clean(k);
      el[aKey] = asphObj;
    }
  };

  const surfR = getSurfRadius(target, surfaceIndex);
  const hasCurv = Boolean(surfR && Number.isFinite(surfR) && Math.abs(surfR) < PLANO_R_LIMIT);

  let minElX = Infinity;
  let minDiam = options.beamHeight ?? 34;
  for (const el of cloned) {
    if (el.enabled === false) continue;
    if (Number.isFinite(el.x)) minElX = Math.min(minElX, el.x);
    if (el.type === 'lens' || el.type === 'doublet' || el.type === 'aperture' || el.type === 'mirror') {
      if (el.diameter) minDiam = Math.min(minDiam, el.diameter * 0.94);
    }
  }
  const startX = Number.isFinite(options.sourceX)
    ? Math.min(options.sourceX, minElX - 18)
    : (Number.isFinite(minElX) ? minElX - 24 : -24);

  // Helper: trace an on-axis collimated ray at height y0 and return its final escaping air segment
  const traceExitSegment = (y0, surfaces) => {
    const res = traceSingleRay(
      { ox: startX, oy: y0, dx: 1, dy: 0, wavelength, intensity: 1.0 },
      surfaces,
      { sensorX: NaN, traceGhosts: false, maxDist: 420, maxBounces: 18 }
    );
    if (!res.segments || res.segments.length < 2) return null;
    const last = res.segments[res.segments.length - 1];
    if (last.inGlass) return null;
    const len = Math.hypot(last.x2 - last.x1, last.y2 - last.y1);
    if (len < 150) return null; // Vignetted / absorbed before escaping
    return last;
  };

  // 1. Find exact paraxial focal plane (invariant to k, A4, A6, A8, A10!)
  const baseSurfaces = compileOpticalSystem(cloned);
  const paraxSeg = traceExitSegment(0.12, baseSurfaces);
  if (!paraxSeg) {
    return { ok: false, reason: 'Paraxial ray did not transmit through system.' };
  }
  const pDx = paraxSeg.x2 - paraxSeg.x1;
  const pDy = paraxSeg.y2 - paraxSeg.y1;
  if (Math.abs(pDy) < 1e-8 || Math.abs(pDx) < 1e-8) {
    return { ok: false, reason: 'System is afocal (no finite focal plane).' };
  }
  const focusX = paraxSeg.x1 - paraxSeg.y1 * (pDx / pDy);
  if (!Number.isFinite(focusX) || Math.abs(focusX) > 600) {
    return { ok: false, reason: 'Paraxial focus lies outside bench range.' };
  }

  // 2. Select unvignetted pupil zones spanning up to full clear beam
  const maxPupil = Math.max(2.0, minDiam * 0.5);
  const candidateFracs = [0.18, 0.30, 0.42, 0.54, 0.66, 0.78, 0.88, 0.96];
  const zones = [];
  for (const f of candidateFracs) {
    const y0 = f * maxPupil;
    if (traceExitSegment(y0, baseSurfaces)) {
      zones.push(y0);
    }
  }
  if (zones.length < 3) {
    return { ok: false, reason: 'Insufficient unvignetted rays to optimize.' };
  }

  const evalZoneErrors = (kVal, a4Val, a6Val, a8Val = 0, a10Val = 0) => {
    setSurfParams(target, surfaceIndex, kVal, a4Val, a6Val, a8Val, a10Val);
    const surfs = compileOpticalSystem(cloned);
    const errs = [];
    for (let i = 0; i < zones.length; i++) {
      const seg = traceExitSegment(zones[i], surfs);
      if (!seg) return null;
      const dx = seg.x2 - seg.x1;
      if (Math.abs(dx) < 1e-9) return null;
      const yAtF = seg.y1 + ((focusX - seg.x1) / dx) * (seg.y2 - seg.y1);
      if (!Number.isFinite(yAtF)) return null;
      errs.push(yAtF);
    }
    return errs;
  };

  const rmsOf = (errs) => {
    if (!errs || errs.length === 0) return Infinity;
    let s2 = 0;
    for (let i = 0; i < errs.length; i++) s2 += errs[i] * errs[i];
    return Math.sqrt(s2 / errs.length);
  };

  const init = getSurfCurrent(target, surfaceIndex);
  const initErrs = evalZoneErrors(init.k, init.a4, init.a6, init.a8, init.a10);
  const rmsBeforeMm = rmsOf(initErrs);

  const maxZone = Math.max(4, zones[zones.length - 1]);
  const scaleA4 = 1 / Math.pow(maxZone, 4);
  const scaleA6 = 1 / Math.pow(maxZone, 6);

  // Generic damped Levenberg-Marquardt helper over chosen parameter subset
  const runLM = (startVec, unpack, clampVec, maxIter = 16) => {
    let p = [...startVec];
    const evalP = (vec) => {
      const { k, a4, a6 } = unpack(vec);
      return evalZoneErrors(k, a4, a6, 0, 0);
    };

    let errs = evalP(p);
    let bestP = [...p];
    let bestRms = rmsOf(errs);
    let lambda = 1e-3;
    let totalIters = 0;

    for (let iter = 0; iter < maxIter; iter++) {
      totalIters = iter + 1;
      if (!errs || bestRms < 2e-5) break;

      const m = errs.length;
      const d = p.length;
      // Central-difference Jacobian J (m x d)
      const J = Array.from({ length: m }, () => new Array(d).fill(0));
      let jacOk = true;
      for (let j = 0; j < d; j++) {
        const h = 1e-3;
        const pPlus = [...p];
        const pMinus = [...p];
        pPlus[j] += h;
        pMinus[j] -= h;
        const ePlus = evalP(pPlus);
        const eMinus = evalP(pMinus);
        if (!ePlus || !eMinus) {
          jacOk = false;
          break;
        }
        for (let i = 0; i < m; i++) {
          J[i][j] = (ePlus[i] - eMinus[i]) / (2 * h);
        }
      }
      if (!jacOk) break;

      // Normal equations (J^T J + lambda * diag) * delta = -J^T e
      const JTJ = Array.from({ length: d }, () => new Array(d).fill(0));
      const g = new Array(d).fill(0);
      for (let j = 0; j < d; j++) {
        for (let i = 0; i < m; i++) g[j] -= J[i][j] * errs[i];
        for (let l = 0; l < d; l++) {
          let sum = 0;
          for (let i = 0; i < m; i++) sum += J[i][j] * J[i][l];
          JTJ[j][l] = sum;
        }
      }

      let improved = false;
      for (let attempt = 0; attempt < 6; attempt++) {
        const A = JTJ.map((row, j) =>
          row.map((val, l) => (j === l ? val + lambda * (Math.abs(val) + 1e-4) : val))
        );
        const delta = solveSmallLinearSystem(A, g);
        if (!delta) {
          lambda *= 10;
          continue;
        }
        const cand = clampVec(p.map((v, j) => v + delta[j]));
        const candErrs = evalP(cand);
        const candRms = rmsOf(candErrs);
        if (candRms < bestRms) {
          p = cand;
          errs = candErrs;
          bestP = [...cand];
          bestRms = candRms;
          lambda = Math.max(1e-7, lambda * 0.35);
          improved = true;
          break;
        }
        lambda = Math.min(1e6, lambda * 5.0);
      }

      if (!improved) break;
    }

    return { params: unpack(bestP), rms: bestRms, iterations: totalIters };
  };

  let result;
  if (hasCurv) {
    // Stage 1: Optimize conic constant k (kept cleanly in [-4, 2]) + 4th-order A4
    const stage1 = runLM(
      [0, 0],
      ([uk, u4]) => ({ k: uk, a4: u4 * scaleA4, a6: 0 }),
      ([uk, u4]) => [
        Math.max(-4.0, Math.min(2.0, uk)),
        Math.max(-25.0, Math.min(25.0, u4)),
      ],
      16
    );
    result = stage1;

    // Stage 2: Optional A6 polish if ultra-fast lens still has > 2 µm zonal residual
    if (allowA6Polish && stage1.rms > 0.002) {
      const stage2 = runLM(
        [stage1.params.k, stage1.params.a4 / scaleA4, 0],
        ([uk, u4, u6]) => ({ k: uk, a4: u4 * scaleA4, a6: u6 * scaleA6 }),
        ([uk, u4, u6]) => [
          Math.max(-4.0, Math.min(2.0, uk)),
          Math.max(-25.0, Math.min(25.0, u4)),
          Math.max(-15.0, Math.min(15.0, u6)),
        ],
        12
      );
      if (stage2.rms < stage1.rms) {
        result = {
          params: stage2.params,
          rms: stage2.rms,
          iterations: stage1.iterations + stage2.iterations,
        };
      }
    }
  } else {
    // Plano base surface (c = 0): conic k has zero effect, so optimize (A4, A6) directly (Schmidt corrector!)
    result = runLM(
      [0, 0],
      ([u4, u6]) => ({ k: 0, a4: u4 * scaleA4, a6: u6 * scaleA6 }),
      ([u4, u6]) => [
        Math.max(-25.0, Math.min(25.0, u4)),
        Math.max(-15.0, Math.min(15.0, u6)),
      ],
      18
    );
  }

  const rmsAfterMm = result.rms;
  const reductionPct = rmsBeforeMm > 1e-9
    ? Math.max(0, ((rmsBeforeMm - rmsAfterMm) / rmsBeforeMm) * 100)
    : 0;

  return {
    ok: Number.isFinite(rmsAfterMm),
    k: Math.abs(result.params.k) < 1e-6 ? 0 : result.params.k,
    a4: Math.abs(result.params.a4) < 1e-18 ? 0 : result.params.a4,
    a6: Math.abs(result.params.a6) < 1e-20 ? 0 : result.params.a6,
    a8: 0,
    a10: 0,
    rmsBeforeMm,
    rmsAfterMm,
    reductionPct,
    focusX,
    iterations: result.iterations,
  };
}

