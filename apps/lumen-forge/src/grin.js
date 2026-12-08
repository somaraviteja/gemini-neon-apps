/**
 * LumenForge — 4th-Order Runge-Kutta (RK4) Eikonal Gradient-Index (GRIN) & Atmospheric Mirage Integrator (M17)
 *
 * Solves the continuous optical ray eikonal differential equation:
 *   d/ds ( n(r, λ) * dr/ds ) = ∇n(r, λ)
 *
 * Using the canonical Sharma–Kumar–Ghatak (1982) optical-parameter transformation dt = ds / n(r, λ),
 * with ray optical momentum T = n(r, λ) * (dr/ds) = dr/dt (|T| = n):
 *   dr/dt = T
 *   dT/dt = n(r, λ) * ∇n(r, λ) = (1/2) * ∇(n^2)
 *   d(OPL)/dt = n(r, λ)^2
 *
 * Supports two physical continuous GRIN refractive-index profiles (in both 2D meridional & 3D skew spaces):
 *   1. Radial Parabolic GRIN Rod Lens (SELFOC / Luneburg-style, profile: 'radial'):
 *        n(r, λ) = n0(λ) * sqrt(1 - (g * r)^2)
 *      with authentic Schott Sellmeier chromatic dispersion in n0(λ) and periodic self-focusing pitch P = 2π / g.
 *   2. Thermal Atmospheric Mirage Slab (profile: 'mirage'):
 *        n(y, λ) = n_air(λ) + Δn(λ) * exp(-|y - y_ground| / H)
 *      with Edlén dry-air chromatic dispersion & Gladstone–Dale thermal refractivity scaling:
 *        - Desert Inferior Mirage (Δn < 0): hot low-index boundary layer near pavement curves grazing rays smoothly UPWARD.
 *        - Arctic Superior Mirage / Fata Morgana (Δn > 0): cold dense air near ice arches rays smoothly DOWNWARD over the horizon.
 */

import { refractiveIndex, FRAUNHOFER } from './sellmeier.js';

const GRIN_EPS = 1e-6;

/**
 * Standard dry air refractive index n_air(λ) via Edlén (1966) dispersion formula (15 °C, 1 atm).
 * At Fraunhofer d (587.5618 nm): n_air ≈ 1.00027718.
 */
export function airRefractiveIndex(wavelengthNm = FRAUNHOFER.d) {
  const wl = Math.max(250, Math.min(2000, Number.isFinite(wavelengthNm) ? wavelengthNm : FRAUNHOFER.d));
  const sigma = 1000 / wl; // wavenumber in um^-1
  const s2 = sigma * sigma;
  return 1.0 + 1e-8 * (8342.54 + 2406147 / (130 - s2) + 15998 / (38.9 - s2));
}

const AIR_ND = airRefractiveIndex(FRAUNHOFER.d);

/**
 * Periodic full pitch P = 2π / g (mm) of a radial parabolic GRIN rod.
 */
export function grinPitch(g) {
  const absG = Math.abs(Number(g) || 0);
  if (!Number.isFinite(absG) || absG < 1e-9) return Infinity;
  return (2 * Math.PI) / absG;
}

/**
 * Quarter-pitch focus length P/4 = π / (2g) (mm) of a radial parabolic GRIN rod.
 */
export function grinQuarterPitch(g) {
  const absG = Math.abs(Number(g) || 0);
  if (!Number.isFinite(absG) || absG < 1e-9) return Infinity;
  return Math.PI / (2 * absG);
}

/**
 * Normalize a GRIN optical element into a clean compiled GRIN surface descriptor.
 */
export function normalizeGrinSurface(el, options = {}) {
  const profile = el.profile === 'mirage' ? 'mirage' : 'radial';
  const length = Math.max(4, Number.isFinite(el.length) ? el.length : (profile === 'mirage' ? 116 : 78));
  const halfAperture = Math.max(3, ((Number.isFinite(el.diameter) ? el.diameter : (profile === 'mirage' ? 46 : 28)) * 0.5));
  const x = Number.isFinite(el.x) ? el.x : 50;
  const y0 = Number.isFinite(el.y) ? el.y : 0;
  const z0 = Number.isFinite(el.z) ? el.z : 0;
  const x1 = x - length * 0.5;
  const x2 = x + length * 0.5;

  let mirageMode = el.mirageMode === 'superior' ? 'superior' : 'inferior';
  let deltaN;
  if (Number.isFinite(el.deltaN)) {
    deltaN = el.deltaN;
    if (!el.mirageMode) {
      mirageMode = deltaN >= 0 ? 'superior' : 'inferior';
    }
  } else {
    deltaN = mirageMode === 'superior' ? 0.055 : -0.055;
  }

  const g = Math.max(1e-4, Math.min(0.25, Math.abs(Number.isFinite(el.g) ? el.g : 0.03)));
  const n0 = Number.isFinite(el.n0)
    ? el.n0
    : (profile === 'radial' ? 1.60 : AIR_ND);
  const scaleHeight = Math.max(0.8, Number.isFinite(el.scaleHeight) ? el.scaleHeight : 11.0);
  const yGround = Number.isFinite(el.yGround) ? el.yGround : (y0 - halfAperture);

  return {
    kind: options.is3D ? 'grin3d' : 'grin',
    elementId: el.id,
    profile,
    mirageMode,
    x,
    x1,
    x2,
    length,
    y0,
    z0,
    halfAperture,
    halfZ: Math.max(halfAperture, Number.isFinite(el.halfZ) ? el.halfZ : halfAperture * 1.4),
    g,
    n0,
    glass: el.glass || 'F2',
    deltaN,
    scaleHeight,
    yGround,
    coating: options.coatingOverride !== undefined && options.coatingOverride !== null
      ? options.coatingOverride
      : (el.coating || 'none'),
    coatingLambdaNm: el.coatingLambdaNm || 550,
    coatingStack: options.coatingOverride !== undefined && options.coatingOverride !== null
      ? null
      : (Array.isArray(el.coatingStack) ? el.coatingStack : null),
  };
}

/**
 * Chromatic axial / ambient refractive index n0(λ) for a GRIN medium.
 * - Radial SELFOC: n0_d scaled by authentic Schott Sellmeier dispersion ratio n_glass(λ) / n_glass(λ_d).
 * - Atmospheric Mirage: exact Edlén dry-air index n_air(λ) (shifted if custom base n0 > 1.001).
 */
export function grinAxialIndex(surf, wavelengthNm = FRAUNHOFER.d) {
  const wl = Number.isFinite(wavelengthNm) ? wavelengthNm : FRAUNHOFER.d;
  if (surf.profile === 'mirage') {
    const nAir = airRefractiveIndex(wl);
    const base = Number.isFinite(surf.n0) && surf.n0 > 1.001 ? surf.n0 : AIR_ND;
    return base + (nAir - AIR_ND);
  }
  const n0d = Math.max(1.05, Number.isFinite(surf.n0) ? surf.n0 : 1.60);
  const refGlass = surf.glass || 'F2';
  const nGlassWl = refractiveIndex(refGlass, wl);
  const nGlassD = refractiveIndex(refGlass, FRAUNHOFER.d);
  return n0d * (nGlassWl / nGlassD);
}

/**
 * Chromatic thermal index contrast Δn(λ) for atmospheric mirage slabs via Gladstone–Dale scaling.
 * Exact Δn at Fraunhofer d; slightly stronger dispersion in the blue than red.
 */
export function grinMirageDeltaN(surf, wavelengthNm = FRAUNHOFER.d) {
  const rawDelta = Number.isFinite(surf.deltaN)
    ? surf.deltaN
    : (surf.mirageMode === 'superior' ? 0.055 : -0.055);
  const nAir = airRefractiveIndex(wavelengthNm);
  const dispFactor = (nAir - 1.0) / Math.max(1e-9, AIR_ND - 1.0);
  return rawDelta * dispFactor;
}

/**
 * Evaluate continuous refractive index n(r, λ), gradient ∇n, and canonical force (1/2)∇(n^2) = n∇n
 * at world point (x, y, z) inside a GRIN medium.
 */
export function evaluateGrinField(surf, x, y, z = 0, wavelengthNm = FRAUNHOFER.d) {
  if (surf.profile === 'mirage') {
    const nBase = grinAxialIndex(surf, wavelengthNm);
    const dN = grinMirageDeltaN(surf, wavelengthNm);
    const H = Math.max(0.5, Number.isFinite(surf.scaleHeight) ? surf.scaleHeight : 11.0);
    const yG = Number.isFinite(surf.yGround) ? surf.yGround : ((surf.y0 || 0) - (surf.halfAperture || 22));
    const dy = y - yG;
    const dist = Math.abs(dy);
    const expTerm = Math.exp(-dist / H);
    const rawN = nBase + dN * expTerm;
    const n = Math.max(0.5, rawN);

    // Smooth sign of (y - yGround) so gradient stays finite even right at y = yGround
    const sgn = dy / Math.sqrt(dy * dy + 1e-14);
    const dndy = rawN > 0.5 ? (-dN / H) * expTerm * sgn : 0;

    return {
      n,
      dndx: 0,
      dndy,
      dndz: 0,
      halfGradN2x: 0,
      halfGradN2y: n * dndy,
      halfGradN2z: 0,
    };
  }

  // Radial parabolic GRIN rod: n(r, λ) = n0(λ) * sqrt(1 - (g * r)^2)
  const n0 = grinAxialIndex(surf, wavelengthNm);
  const g = Math.max(1e-5, Math.abs(Number.isFinite(surf.g) ? surf.g : 0.03));
  const yr = y - (surf.y0 || 0);
  const zr = z - (surf.z0 || 0);
  const rho2 = yr * yr + zr * zr;
  const g2 = g * g;
  const q = 1.0 - g2 * rho2;
  const qMin = Math.max(0.04, 1.0 / (n0 * n0));

  if (q <= qMin) {
    const nFloor = n0 * Math.sqrt(qMin);
    return {
      n: nFloor,
      dndx: 0,
      dndy: 0,
      dndz: 0,
      halfGradN2x: 0,
      halfGradN2y: 0,
      halfGradN2z: 0,
    };
  }

  const n = n0 * Math.sqrt(q);
  const coeff = -n0 * n0 * g2; // (1/2) * d(n^2)/dr^2 * 2 = -n0^2 * g^2
  const hy = coeff * yr;
  const hz = coeff * zr;
  const invN = 1.0 / n;

  return {
    n,
    dndx: 0,
    dndy: hy * invN,
    dndz: hz * invN,
    halfGradN2x: 0,
    halfGradN2y: hy,
    halfGradN2z: hz,
  };
}

/**
 * Exact analytical paraxial sinusoidal solution inside a radial parabolic GRIN rod:
 *   y(x)  = y0 * cos(g * x) + (yp0 / g) * sin(g * x)
 *   y'(x) = -y0 * g * sin(g * x) + yp0 * cos(g * x)
 */
export function solveAnalyticalRadialGrin(y0, yp0, g, xDist) {
  const gx = g * xDist;
  const c = Math.cos(gx);
  const s = Math.sin(gx);
  return {
    y: y0 * c + (Math.abs(g) > 1e-12 ? (yp0 / g) * s : yp0 * xDist),
    yp: -y0 * g * s + yp0 * c,
  };
}

/**
 * Exact paraxial 2x2 ABCD ray transfer matrix for a radial parabolic GRIN rod of length L in air:
 *   [[cos(gL), sin(gL)/(n0*g)], [-n0*g*sin(gL), cos(gL)]]
 */
export function grinParaxialABCD(el, wavelengthNm = FRAUNHOFER.d) {
  const surf = normalizeGrinSurface(el);
  if (surf.profile !== 'radial') {
    return { valid: false, A: 1, B: surf.length, C: 0, D: 1, n0: grinAxialIndex(surf, wavelengthNm) };
  }
  const n0 = grinAxialIndex(surf, wavelengthNm);
  const gL = surf.g * surf.length;
  const cosGL = Math.cos(gL);
  const sinGL = Math.sin(gL);
  return {
    valid: true,
    A: cosGL,
    B: sinGL / (n0 * surf.g),
    C: -n0 * surf.g * sinGL,
    D: cosGL,
    n0,
    pitch: grinPitch(surf.g),
    quarterPitch: grinQuarterPitch(surf.g),
  };
}

/**
 * Maximum theoretical grazing angle θ_max (degrees) that undergoes turning-point reflection
 * inside a thermal atmospheric mirage slab.
 */
export function mirageMaxTurningAngleDeg(surf, wavelengthNm = FRAUNHOFER.d) {
  const s = surf.halfAperture !== undefined ? surf : normalizeGrinSurface(surf);
  const yTop = s.y0 + s.halfAperture;
  const yBot = s.y0 - s.halfAperture;
  const nTop = evaluateGrinField(s, s.x, yTop, 0, wavelengthNm).n;
  const nBot = evaluateGrinField(s, s.x, yBot, 0, wavelengthNm).n;
  const nHi = Math.max(nTop, nBot);
  const nLo = Math.min(nTop, nBot);
  if (nHi <= 1e-9 || nLo >= nHi) return 0;
  const cosMax = Math.max(0, Math.min(1, nLo / nHi));
  return (Math.acos(cosMax) * 180) / Math.PI;
}

/**
 * Single 4th-Order Runge-Kutta (RK4) integration step for the 2D eikonal ray equation:
 *   dr/dt = T,   dT/dt = n(r) ∇n(r) = (1/2)∇(n^2),   d(OPL)/dt = n^2
 */
export function rk4Step2D(surf, x, y, Tx, Ty, dt, wavelengthNm = FRAUNHOFER.d) {
  const f1 = evaluateGrinField(surf, x, y, 0, wavelengthNm);
  const k1x = Tx;
  const k1y = Ty;
  const k1Tx = f1.halfGradN2x;
  const k1Ty = f1.halfGradN2y;

  const hdt = 0.5 * dt;
  const f2 = evaluateGrinField(surf, x + hdt * k1x, y + hdt * k1y, 0, wavelengthNm);
  const k2x = Tx + hdt * k1Tx;
  const k2y = Ty + hdt * k1Ty;
  const k2Tx = f2.halfGradN2x;
  const k2Ty = f2.halfGradN2y;

  const f3 = evaluateGrinField(surf, x + hdt * k2x, y + hdt * k2y, 0, wavelengthNm);
  const k3x = Tx + hdt * k2Tx;
  const k3y = Ty + hdt * k2Ty;
  const k3Tx = f3.halfGradN2x;
  const k3Ty = f3.halfGradN2y;

  const f4 = evaluateGrinField(surf, x + dt * k3x, y + dt * k3y, 0, wavelengthNm);
  const k4x = Tx + dt * k3Tx;
  const k4y = Ty + dt * k3Ty;
  const k4Tx = f4.halfGradN2x;
  const k4Ty = f4.halfGradN2y;

  const s = dt / 6;
  const nx = x + s * (k1x + 2 * k2x + 2 * k3x + k4x);
  const ny = y + s * (k1y + 2 * k2y + 2 * k3y + k4y);
  let nTx = Tx + s * (k1Tx + 2 * k2Tx + 2 * k3Tx + k4Tx);
  let nTy = Ty + s * (k1Ty + 2 * k2Ty + 2 * k3Ty + k4Ty);
  const dOpl = s * (f1.n * f1.n + 2 * f2.n * f2.n + 2 * f3.n * f3.n + f4.n * f4.n);

  const fEnd = evaluateGrinField(surf, nx, ny, 0, wavelengthNm);
  const tMag = Math.hypot(nTx, nTy);
  if (tMag > 1e-12 && Math.abs(tMag - fEnd.n) > 1e-10 * fEnd.n) {
    const corr = fEnd.n / tMag;
    nTx *= corr;
    nTy *= corr;
  }

  return { x: nx, y: ny, Tx: nTx, Ty: nTy, n: fEnd.n, dOpl };
}

/**
 * Single 4th-Order Runge-Kutta (RK4) integration step for the 3D eikonal ray equation:
 *   dr/dt = T,   dT/dt = n(r) ∇n(r) = (1/2)∇(n^2),   d(OPL)/dt = n^2
 */
export function rk4Step3D(surf, x, y, z, Tx, Ty, Tz, dt, wavelengthNm = FRAUNHOFER.d) {
  const f1 = evaluateGrinField(surf, x, y, z, wavelengthNm);
  const k1x = Tx, k1y = Ty, k1z = Tz;
  const k1Tx = f1.halfGradN2x, k1Ty = f1.halfGradN2y, k1Tz = f1.halfGradN2z;

  const hdt = 0.5 * dt;
  const f2 = evaluateGrinField(surf, x + hdt * k1x, y + hdt * k1y, z + hdt * k1z, wavelengthNm);
  const k2x = Tx + hdt * k1Tx, k2y = Ty + hdt * k1Ty, k2z = Tz + hdt * k1Tz;
  const k2Tx = f2.halfGradN2x, k2Ty = f2.halfGradN2y, k2Tz = f2.halfGradN2z;

  const f3 = evaluateGrinField(surf, x + hdt * k2x, y + hdt * k2y, z + hdt * k2z, wavelengthNm);
  const k3x = Tx + hdt * k2Tx, k3y = Ty + hdt * k2Ty, k3z = Tz + hdt * k2Tz;
  const k3Tx = f3.halfGradN2x, k3Ty = f3.halfGradN2y, k3Tz = f3.halfGradN2z;

  const f4 = evaluateGrinField(surf, x + dt * k3x, y + dt * k3y, z + dt * k3z, wavelengthNm);
  const k4x = Tx + dt * k3Tx, k4y = Ty + dt * k3Ty, k4z = Tz + dt * k3Tz;
  const k4Tx = f4.halfGradN2x, k4Ty = f4.halfGradN2y, k4Tz = f4.halfGradN2z;

  const s = dt / 6;
  const nx = x + s * (k1x + 2 * k2x + 2 * k3x + k4x);
  const ny = y + s * (k1y + 2 * k2y + 2 * k3y + k4y);
  const nz = z + s * (k1z + 2 * k2z + 2 * k3z + k4z);
  let nTx = Tx + s * (k1Tx + 2 * k2Tx + 2 * k3Tx + k4Tx);
  let nTy = Ty + s * (k1Ty + 2 * k2Ty + 2 * k3Ty + k4Ty);
  let nTz = Tz + s * (k1Tz + 2 * k2Tz + 2 * k3Tz + k4Tz);
  const dOpl = s * (f1.n * f1.n + 2 * f2.n * f2.n + 2 * f3.n * f3.n + f4.n * f4.n);

  const fEnd = evaluateGrinField(surf, nx, ny, nz, wavelengthNm);
  const tMag = Math.hypot(nTx, nTy, nTz);
  if (tMag > 1e-12 && Math.abs(tMag - fEnd.n) > 1e-10 * fEnd.n) {
    const corr = fEnd.n / tMag;
    nTx *= corr;
    nTy *= corr;
    nTz *= corr;
  }

  return { x: nx, y: ny, z: nz, Tx: nTx, Ty: nTy, Tz: nTz, n: fEnd.n, dOpl };
}

/**
 * Intersect a 2D ray with the axis-aligned bounding slab of a GRIN medium:
 *   x in [surf.x1, surf.x2], y in [surf.y0 - surf.halfAperture, surf.y0 + surf.halfAperture]
 * Returns { t, x, y, nx, ny, entryFace, startedInside } with outward face normal (nx, ny).
 */
export function intersectGrinSlab2D(ox, oy, dx, dy, surf) {
  const xMin = surf.x1;
  const xMax = surf.x2;
  const yMin = surf.y0 - surf.halfAperture;
  const yMax = surf.y0 + surf.halfAperture;

  // Check if ray origin already lies strictly inside the GRIN volume
  if (ox > xMin + GRIN_EPS && ox < xMax - GRIN_EPS && oy > yMin + GRIN_EPS && oy < yMax - GRIN_EPS) {
    return {
      t: 2e-5,
      x: ox,
      y: oy,
      nx: -dx,
      ny: -dy,
      entryFace: 'inside',
      startedInside: true,
    };
  }

  let tMin = -Infinity;
  let tMax = Infinity;
  let hitFace = null;
  let hitNx = 0;
  let hitNy = 0;

  // X slab
  if (Math.abs(dx) < 1e-12) {
    if (ox < xMin || ox > xMax) return null;
  } else {
    const invDx = 1 / dx;
    let tx1 = (xMin - ox) * invDx;
    let tx2 = (xMax - ox) * invDx;
    let face1 = 'left', nx1 = -1;
    let face2 = 'right', nx2 = 1;
    if (tx1 > tx2) {
      const tmp = tx1; tx1 = tx2; tx2 = tmp;
      face1 = 'right'; nx1 = 1;
      face2 = 'left'; nx2 = -1;
    }
    if (tx1 > tMin) {
      tMin = tx1;
      hitFace = face1;
      hitNx = nx1;
      hitNy = 0;
    }
    if (tx2 < tMax) tMax = tx2;
    if (tMin > tMax) return null;
  }

  // Y slab
  if (Math.abs(dy) < 1e-12) {
    if (oy < yMin || oy > yMax) return null;
  } else {
    const invDy = 1 / dy;
    let ty1 = (yMin - oy) * invDy;
    let ty2 = (yMax - oy) * invDy;
    let face1 = 'bottom', ny1 = -1;
    let face2 = 'top', ny2 = 1;
    if (ty1 > ty2) {
      const tmp = ty1; ty1 = ty2; ty2 = tmp;
      face1 = 'top'; ny1 = 1;
      face2 = 'bottom'; ny2 = -1;
    }
    if (ty1 > tMin) {
      tMin = ty1;
      hitFace = face1;
      hitNx = 0;
      hitNy = ny1;
    }
    if (ty2 < tMax) tMax = ty2;
    if (tMin > tMax) return null;
  }

  if (tMax <= 1e-5) return null;
  if (tMin <= 1e-5) {
    // Ray starts on or barely inside the boundary heading into the slab
    if (tMax > 1e-4) {
      return {
        t: 2e-5,
        x: ox + 2e-5 * dx,
        y: oy + 2e-5 * dy,
        nx: -dx,
        ny: -dy,
        entryFace: 'inside',
        startedInside: true,
      };
    }
    return null;
  }

  const hx = ox + tMin * dx;
  const hy = oy + tMin * dy;
  return {
    t: tMin,
    x: Math.max(xMin, Math.min(xMax, hx)),
    y: Math.max(yMin, Math.min(yMax, hy)),
    nx: hitNx,
    ny: hitNy,
    entryFace: hitFace,
    startedInside: false,
  };
}

/**
 * Intersect a 3D ray with a GRIN rod cylinder (radial profile) or extruded atmospheric slab (mirage profile).
 */
export function intersectGrinSlab3D(ox, oy, oz, dx, dy, dz, surf) {
  const xMin = surf.x1;
  const xMax = surf.x2;
  const y0 = surf.y0 || 0;
  const z0 = surf.z0 || 0;
  const R = surf.halfAperture;

  if (surf.profile === 'radial') {
    const rho0 = Math.hypot(oy - y0, oz - z0);
    if (ox > xMin + GRIN_EPS && ox < xMax - GRIN_EPS && rho0 < R - GRIN_EPS) {
      return {
        t: 2e-5,
        x: ox,
        y: oy,
        z: oz,
        nx: -dx,
        ny: -dy,
        nz: -dz,
        entryFace: 'inside',
        startedInside: true,
      };
    }

    let best = null;
    const consider = (t, x, y, z, nx, ny, nz, entryFace) => {
      if (!Number.isFinite(t) || t <= 1e-5) return;
      if (!best || t < best.t) {
        best = { t, x, y, z, nx, ny, nz, entryFace, startedInside: false };
      }
    };

    // Flat circular end caps x = xMin and x = xMax
    if (Math.abs(dx) > 1e-12) {
      const tL = (xMin - ox) / dx;
      if (tL > 1e-5) {
        const yL = oy + tL * dy;
        const zL = oz + tL * dz;
        if (Math.hypot(yL - y0, zL - z0) <= R + 1e-6) {
          consider(tL, xMin, yL, zL, -1, 0, 0, 'left');
        }
      }
      const tR = (xMax - ox) / dx;
      if (tR > 1e-5) {
        const yR = oy + tR * dy;
        const zR = oz + tR * dz;
        if (Math.hypot(yR - y0, zR - z0) <= R + 1e-6) {
          consider(tR, xMax, yR, zR, 1, 0, 0, 'right');
        }
      }
    }

    // Cylindrical cladding wall (y - y0)^2 + (z - z0)^2 = R^2
    const uy = oy - y0;
    const uz = oz - z0;
    const A = dy * dy + dz * dz;
    if (A > 1e-12) {
      const B = 2 * (uy * dy + uz * dz);
      const C = uy * uy + uz * uz - R * R;
      const disc = B * B - 4 * A * C;
      if (disc >= 0) {
        const sqrtD = Math.sqrt(disc);
        for (const tC of [(-B - sqrtD) / (2 * A), (-B + sqrtD) / (2 * A)]) {
          if (tC <= 1e-5) continue;
          const xC = ox + tC * dx;
          if (xC >= xMin - 1e-6 && xC <= xMax + 1e-6) {
            const yC = oy + tC * dy;
            const zC = oz + tC * dz;
            const len = Math.hypot(yC - y0, zC - z0) || 1;
            consider(tC, xC, yC, zC, 0, (yC - y0) / len, (zC - z0) / len, 'barrel');
          }
        }
      }
    }

    return best;
  }

  // Mirage 3D extruded AABB slab
  const yMin = y0 - R;
  const yMax = y0 + R;
  const zMin = z0 - (surf.halfZ || R * 1.4);
  const zMax = z0 + (surf.halfZ || R * 1.4);

  if (
    ox > xMin + GRIN_EPS && ox < xMax - GRIN_EPS &&
    oy > yMin + GRIN_EPS && oy < yMax - GRIN_EPS &&
    oz > zMin + GRIN_EPS && oz < zMax - GRIN_EPS
  ) {
    return {
      t: 2e-5,
      x: ox, y: oy, z: oz,
      nx: -dx, ny: -dy, nz: -dz,
      entryFace: 'inside',
      startedInside: true,
    };
  }

  let tMin = -Infinity;
  let tMax = Infinity;
  let face = null;
  let nx = 0, ny = 0, nz = 0;

  const slabAxis = (o, d, minB, maxB, fLo, fHi, ax) => {
    if (Math.abs(d) < 1e-12) {
      return !(o < minB || o > maxB);
    }
    const inv = 1 / d;
    let t1 = (minB - o) * inv;
    let t2 = (maxB - o) * inv;
    let fl = fLo, nl = -1;
    if (t1 > t2) {
      const tmp = t1; t1 = t2; t2 = tmp;
      fl = fHi; nl = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      face = fl;
      nx = ax === 0 ? nl : 0;
      ny = ax === 1 ? nl : 0;
      nz = ax === 2 ? nl : 0;
    }
    if (t2 < tMax) tMax = t2;
    return tMin <= tMax;
  };

  if (!slabAxis(ox, dx, xMin, xMax, 'left', 'right', 0)) return null;
  if (!slabAxis(oy, dy, yMin, yMax, 'bottom', 'top', 1)) return null;
  if (!slabAxis(oz, dz, zMin, zMax, 'zneg', 'zpos', 2)) return null;
  if (tMax <= 1e-5 || tMin <= 1e-5) return null;

  return {
    t: tMin,
    x: Math.max(xMin, Math.min(xMax, ox + tMin * dx)),
    y: Math.max(yMin, Math.min(yMax, oy + tMin * dy)),
    z: Math.max(zMin, Math.min(zMax, oz + tMin * dz)),
    nx, ny, nz,
    entryFace: face,
    startedInside: false,
  };
}

/**
 * Integrate a 2D ray continuously through a GRIN medium using 4th-Order Runge-Kutta (RK4).
 * Uses fine physical RK4 steps for high accuracy (< 1e-6 mm) with exact fractional RK4
 * boundary landing, turning-point detection, internal sensor plane hits, and smooth
 * downsampled output segments suitable for WebGL2 HDR caustics & Canvas2D rendering.
 */
export function integrateGrinRay2D(surf, entryX, entryY, dx, dy, wavelengthNm = FRAUNHOFER.d, options = {}) {
  const s = surf.x1 !== undefined ? surf : normalizeGrinSurface(surf);
  const dLen = Math.hypot(dx, dy) || 1;
  const ux = dx / dLen;
  const uy = dy / dLen;

  const f0 = evaluateGrinField(s, entryX, entryY, 0, wavelengthNm);
  let x = entryX;
  let y = entryY;
  let Tx = f0.n * ux;
  let Ty = f0.n * uy;
  let nCur = f0.n;
  let opl = 0;

  const xMin = s.x1;
  const xMax = s.x2;
  const yMin = s.y0 - s.halfAperture;
  const yMax = s.y0 + s.halfAperture;

  // Fine RK4 physics step size for sub-micron accuracy across quarter/full pitches & steep mirages
  const defaultDs = s.profile === 'mirage'
    ? Math.max(0.12, Math.min(0.75, s.length / 64, s.scaleHeight / 14))
    : Math.max(0.12, Math.min(0.65, s.length / 56, 0.035 / Math.max(s.g, 1e-4)));
  const ds = Number.isFinite(options.stepSizeMm) ? Math.max(0.04, options.stepSizeMm) : defaultDs;
  const maxSteps = options.maxSteps ?? 1600;
  const visualSegSpacing = Number.isFinite(options.visualSegSpacingMm)
    ? Math.max(0.25, options.visualSegSpacingMm)
    : Math.max(2.2, Math.min(3.4, s.length / 30));

  const sensorX = options.sensorX;
  const sensorHalfHeight = options.sensorHalfHeight ?? 75;
  const checkSensor = Number.isFinite(sensorX) && sensorX > xMin + 1e-4 && sensorX < xMax - 1e-4;

  const points = [{ x, y }];
  const turningPoints = [];
  const internalSensorHits = [];
  let lastEmitX = x;
  let lastEmitY = y;

  let exitFace = 'right';
  let absorbed = false;
  let steps = 0;

  const pushEmitPoint = (px, py) => {
    if (Math.hypot(px - lastEmitX, py - lastEmitY) > 1e-5) {
      points.push({ x: px, y: py });
      lastEmitX = px;
      lastEmitY = py;
    }
  };

  for (let i = 0; i < maxSteps; i++) {
    steps = i + 1;
    const dt = ds / Math.max(0.5, nCur);
    const next = rk4Step2D(s, x, y, Tx, Ty, dt, wavelengthNm);

    if (
      !Number.isFinite(next.x) || !Number.isFinite(next.y) ||
      !Number.isFinite(next.Tx) || !Number.isFinite(next.Ty)
    ) {
      absorbed = true;
      break;
    }

    // Check earliest boundary crossing on this step
    let hitBound = null;
    const checkBound = (face, coordPrev, coordNext, limit, dirSign) => {
      if (dirSign > 0 ? (coordNext >= limit && coordPrev <= limit + 1e-9) : (coordNext <= limit && coordPrev >= limit - 1e-9)) {
        const denom = coordNext - coordPrev;
        const frac = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, (limit - coordPrev) / denom)) : 0;
        if (i === 0 && frac < 1e-6) return; // ignore entry face at t=0
        if (!hitBound || frac < hitBound.frac) {
          hitBound = { face, limit, frac, isX: face === 'left' || face === 'right' };
        }
      }
    };

    checkBound('right', x, next.x, xMax, +1);
    checkBound('left', x, next.x, xMin, -1);
    checkBound('top', y, next.y, yMax, +1);
    checkBound('bottom', y, next.y, yMin, -1);

    let stepEnd = next;
    let effectiveDt = dt;

    if (hitBound) {
      // Refine exact landing onto exit plane via 3 fractional RK4 secant/Newton iterations
      let f = Math.max(1e-7, Math.min(1.0, hitBound.frac));
      for (let it = 0; it < 3; it++) {
        const cand = rk4Step2D(s, x, y, Tx, Ty, f * dt, wavelengthNm);
        const val = (hitBound.isX ? cand.x : cand.y) - hitBound.limit;
        const vel = hitBound.isX ? cand.Tx : cand.Ty;
        if (Math.abs(val) < 1e-10) {
          stepEnd = cand;
          effectiveDt = f * dt;
          break;
        }
        if (Math.abs(vel) > 1e-9) {
          const df = val / (vel * dt);
          f = Math.max(1e-7, Math.min(1.0, f - df));
        }
        stepEnd = rk4Step2D(s, x, y, Tx, Ty, f * dt, wavelengthNm);
        effectiveDt = f * dt;
      }
      // Snap coordinate exactly to boundary plane
      if (hitBound.face === 'right') stepEnd.x = xMax;
      else if (hitBound.face === 'left') stepEnd.x = xMin;
      else if (hitBound.face === 'top') stepEnd.y = yMax;
      else if (hitBound.face === 'bottom') stepEnd.y = yMin;
    }

    // Detect vertical turning point (apex of mirage reflection or GRIN sinusoidal crest/trough)
    if (Ty * stepEnd.Ty < 0) {
      const fTurn = Math.abs(Ty) / Math.max(1e-12, Math.abs(Ty) + Math.abs(stepEnd.Ty));
      const tp = rk4Step2D(s, x, y, Tx, Ty, fTurn * effectiveDt, wavelengthNm);
      if (tp.x >= xMin - 1e-6 && tp.x <= xMax + 1e-6 && tp.y >= yMin - 1e-6 && tp.y <= yMax + 1e-6) {
        turningPoints.push({ x: tp.x, y: tp.y, n: tp.n, fromSign: Ty < 0 ? -1 : 1 });
        pushEmitPoint(tp.x, tp.y);
      }
    }

    // Detect internal sensor plane crossing if sensor sits inside the GRIN slab
    if (checkSensor && (x - sensorX) * (stepEnd.x - sensorX) <= 0 && Math.abs(stepEnd.x - x) > 1e-12) {
      const fSens = Math.max(0, Math.min(1, (sensorX - x) / (stepEnd.x - x)));
      const sp = rk4Step2D(s, x, y, Tx, Ty, fSens * effectiveDt, wavelengthNm);
      if (Math.abs(sp.y) <= sensorHalfHeight) {
        const sMag = Math.hypot(sp.Tx, sp.Ty) || 1;
        const sdx = sp.Tx / sMag;
        const sdy = sp.Ty / sMag;
        internalSensorHits.push({
          x: sensorX,
          y: sp.y,
          dx: sdx,
          dy: sdy,
          slope: Math.abs(sdx) > 1e-9 ? sdy / sdx : 0,
        });
      }
    }

    x = stepEnd.x;
    y = stepEnd.y;
    Tx = stepEnd.Tx;
    Ty = stepEnd.Ty;
    nCur = stepEnd.n;
    opl += stepEnd.dOpl;

    if (hitBound) {
      pushEmitPoint(x, y);
      exitFace = hitBound.face;
      if (s.profile === 'radial') {
        absorbed = exitFace === 'top' || exitFace === 'bottom';
      } else {
        // Mirage slab: bottom hot pavement / cold ice absorbs steep rays; top/left/right are open atmosphere
        absorbed = exitFace === 'bottom';
      }
      break;
    }

    if (Math.hypot(x - lastEmitX, y - lastEmitY) >= visualSegSpacing) {
      pushEmitPoint(x, y);
    }

    if (i === maxSteps - 1) {
      pushEmitPoint(x, y);
      absorbed = true;
    }
  }

  const tLen = Math.hypot(Tx, Ty) || 1;
  const exitDx = Tx / tLen;
  const exitDy = Ty / tLen;

  // Build clean polyline segment list
  const segments = [];
  for (let i = 0; i < points.length - 1; i++) {
    segments.push({
      x1: points[i].x,
      y1: points[i].y,
      x2: points[i + 1].x,
      y2: points[i + 1].y,
    });
  }

  return {
    points,
    segments,
    exitX: x,
    exitY: y,
    exitDx,
    exitDy,
    exitN: nCur,
    exitFace,
    absorbed,
    turningPoints,
    internalSensorHits,
    opl,
    steps,
  };
}

/**
 * Integrate a 3D skew ray continuously through a GRIN rod (radial cylindrical) or mirage slab via RK4.
 */
export function integrateGrinRay3D(surf, entryX, entryY, entryZ, dx, dy, dz, wavelengthNm = FRAUNHOFER.d, options = {}) {
  const s = surf.x1 !== undefined ? surf : normalizeGrinSurface(surf, { is3D: true });
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / dLen;
  const uy = dy / dLen;
  const uz = dz / dLen;

  const f0 = evaluateGrinField(s, entryX, entryY, entryZ, wavelengthNm);
  let x = entryX;
  let y = entryY;
  let z = entryZ;
  let Tx = f0.n * ux;
  let Ty = f0.n * uy;
  let Tz = f0.n * uz;
  let nCur = f0.n;
  let opl = 0;

  const xMin = s.x1;
  const xMax = s.x2;
  const y0 = s.y0 || 0;
  const z0 = s.z0 || 0;
  const R = s.halfAperture;
  const yMin = y0 - R;
  const yMax = y0 + R;
  const zMin = z0 - (s.halfZ || R * 1.4);
  const zMax = z0 + (s.halfZ || R * 1.4);

  const defaultDs = s.profile === 'mirage'
    ? Math.max(0.15, Math.min(0.85, s.length / 56, s.scaleHeight / 12))
    : Math.max(0.15, Math.min(0.7, s.length / 50, 0.04 / Math.max(s.g, 1e-4)));
  const ds = Number.isFinite(options.stepSizeMm) ? Math.max(0.05, options.stepSizeMm) : defaultDs;
  const maxSteps = options.maxSteps ?? 1200;
  const recordSegments = Boolean(options.recordSegments);
  const visualSegSpacing = Math.max(2.5, s.length / 26);

  const sensorX = options.sensorX;
  const sensorHalfHeight = options.sensorHalfHeight ?? 95;
  const checkSensor = Number.isFinite(sensorX) && sensorX > xMin + 1e-4 && sensorX < xMax - 1e-4;

  const points = recordSegments ? [{ x, y, z }] : null;
  let lastEmitX = x, lastEmitY = y, lastEmitZ = z;
  let internalSensorHit = null;
  let exitFace = 'right';
  let absorbed = false;

  const pushPt = (px, py, pz) => {
    if (!recordSegments) return;
    if (Math.hypot(px - lastEmitX, py - lastEmitY, pz - lastEmitZ) > 1e-5) {
      points.push({ x: px, y: py, z: pz });
      lastEmitX = px; lastEmitY = py; lastEmitZ = pz;
    }
  };

  for (let i = 0; i < maxSteps; i++) {
    const dt = ds / Math.max(0.5, nCur);
    const next = rk4Step3D(s, x, y, z, Tx, Ty, Tz, dt, wavelengthNm);

    if (
      !Number.isFinite(next.x) || !Number.isFinite(next.y) || !Number.isFinite(next.z) ||
      !Number.isFinite(next.Tx) || !Number.isFinite(next.Ty) || !Number.isFinite(next.Tz)
    ) {
      absorbed = true;
      break;
    }

    let hitBound = null;
    const considerLinear = (face, prevV, nextV, limit, dirSign) => {
      if (dirSign > 0 ? (nextV >= limit && prevV <= limit + 1e-9) : (nextV <= limit && prevV >= limit - 1e-9)) {
        const denom = nextV - prevV;
        const frac = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, (limit - prevV) / denom)) : 0;
        if (i === 0 && frac < 1e-6) return;
        if (!hitBound || frac < hitBound.frac) {
          hitBound = { face, limit, frac };
        }
      }
    };

    considerLinear('right', x, next.x, xMax, +1);
    considerLinear('left', x, next.x, xMin, -1);

    if (s.profile === 'radial') {
      const rhoPrev = Math.hypot(y - y0, z - z0);
      const rhoNext = Math.hypot(next.y - y0, next.z - z0);
      if (rhoNext >= R && rhoPrev <= R + 1e-9) {
        const frac = Math.abs(rhoNext - rhoPrev) > 1e-12 ? Math.max(0, Math.min(1, (R - rhoPrev) / (rhoNext - rhoPrev))) : 0;
        if (!(i === 0 && frac < 1e-6) && (!hitBound || frac < hitBound.frac)) {
          hitBound = { face: 'barrel', limit: R, frac };
        }
      }
    } else {
      considerLinear('top', y, next.y, yMax, +1);
      considerLinear('bottom', y, next.y, yMin, -1);
      considerLinear('zpos', z, next.z, zMax, +1);
      considerLinear('zneg', z, next.z, zMin, -1);
    }

    let stepEnd = next;
    let effectiveDt = dt;

    if (hitBound) {
      let f = Math.max(1e-7, Math.min(1.0, hitBound.frac));
      if (hitBound.face === 'right' || hitBound.face === 'left') {
        for (let it = 0; it < 3; it++) {
          const cand = rk4Step3D(s, x, y, z, Tx, Ty, Tz, f * dt, wavelengthNm);
          const val = cand.x - hitBound.limit;
          if (Math.abs(val) < 1e-10) {
            stepEnd = cand;
            effectiveDt = f * dt;
            break;
          }
          if (Math.abs(cand.Tx) > 1e-9) {
            f = Math.max(1e-7, Math.min(1.0, f - val / (cand.Tx * dt)));
          }
          stepEnd = rk4Step3D(s, x, y, z, Tx, Ty, Tz, f * dt, wavelengthNm);
          effectiveDt = f * dt;
        }
        stepEnd.x = hitBound.limit;
      } else {
        stepEnd = rk4Step3D(s, x, y, z, Tx, Ty, Tz, f * dt, wavelengthNm);
        effectiveDt = f * dt;
      }
    }

    if (checkSensor && !internalSensorHit && (x - sensorX) * (stepEnd.x - sensorX) <= 0 && Math.abs(stepEnd.x - x) > 1e-12) {
      const fSens = Math.max(0, Math.min(1, (sensorX - x) / (stepEnd.x - x)));
      const sp = rk4Step3D(s, x, y, z, Tx, Ty, Tz, fSens * effectiveDt, wavelengthNm);
      if (Math.hypot(sp.y, sp.z) <= sensorHalfHeight) {
        const sMag = Math.hypot(sp.Tx, sp.Ty, sp.Tz) || 1;
        const sdx = sp.Tx / sMag;
        const sdy = sp.Ty / sMag;
        const sdz = sp.Tz / sMag;
        internalSensorHit = {
          x: sensorX,
          y: sp.y,
          z: sp.z,
          dx: sdx,
          dy: sdy,
          dz: sdz,
          slopeY: Math.abs(sdx) > 1e-9 ? sdy / sdx : 0,
          slopeZ: Math.abs(sdx) > 1e-9 ? sdz / sdx : 0,
          opl: opl + sp.dOpl,
        };
      }
    }

    x = stepEnd.x;
    y = stepEnd.y;
    z = stepEnd.z;
    Tx = stepEnd.Tx;
    Ty = stepEnd.Ty;
    Tz = stepEnd.Tz;
    nCur = stepEnd.n;
    opl += stepEnd.dOpl;

    if (hitBound) {
      pushPt(x, y, z);
      exitFace = hitBound.face;
      if (s.profile === 'radial') {
        absorbed = exitFace === 'barrel';
      } else {
        absorbed = exitFace === 'bottom';
      }
      break;
    }

    if (recordSegments && Math.hypot(x - lastEmitX, y - lastEmitY, z - lastEmitZ) >= visualSegSpacing) {
      pushPt(x, y, z);
    }

    if (i === maxSteps - 1) {
      pushPt(x, y, z);
      absorbed = true;
    }
  }

  const tLen = Math.hypot(Tx, Ty, Tz) || 1;
  const segments = [];
  if (recordSegments && points) {
    for (let i = 0; i < points.length - 1; i++) {
      segments.push({
        x1: points[i].x, y1: points[i].y, z1: points[i].z,
        x2: points[i + 1].x, y2: points[i + 1].y, z2: points[i + 1].z,
      });
    }
  }

  return {
    segments,
    exitX: x,
    exitY: y,
    exitZ: z,
    exitDx: Tx / tLen,
    exitDy: Ty / tLen,
    exitDz: Tz / tLen,
    exitN: nCur,
    exitFace,
    absorbed,
    internalSensorHit,
    opl,
  };
}
