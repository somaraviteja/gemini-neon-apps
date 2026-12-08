/**
 * LumenForge — Third-Order Seidel Aberration Calculator & Transverse Ray-Fan (Rayleigh) Analyzer (M19)
 *
 * Computes:
 * 1. Exact Paraxial Marginal (y, u) & Chief (ȳ, ū) Ray Trace across every sequential
 *    refractive, reflective, aspheric (conic k & 4th-order A4), and diffractive (DOE) surface.
 * 2. All 5 classic monochromatic Seidel aberration coefficients (Welford / Zemax convention):
 *      - S1 (S_I)   : Spherical Aberration
 *      - S2 (S_II)  : Coma
 *      - S3 (S_III) : Astigmatism
 *      - S4 (S_IV)  : Petzval Field Curvature  (S_IV = -H² Σ c_j Δ(1/n_j))
 *      - S5 (S_V)   : Distortion               (exact division-free stop-shift invariant form)
 *    PLUS the 2 primary chromatic aberration coefficients:
 *      - CL (C_L)   : Axial / Longitudinal Color   (Σ A_j y_j Δ(δn/n))
 *      - CT (C_T)   : Lateral / Transverse Color   (Σ Ā_j y_j Δ(δn/n))
 *    Returned both surface-by-surface AND as exact system totals, plus wavefront (λ) and
 *    transverse image-plane (mm) conversions.
 * 3. Exact 3D-traced Polychromatic Transverse Ray-Fan (Rayleigh / Rim-Ray) Curves:
 *      - Tangential fan: Py ∈ [-1, +1] → Δy'(Py)
 *      - Sagittal fan:   Px ∈ [-1, +1] → Δx'(Px)
 *    across Fraunhofer F (486.13 nm), d (587.56 nm), and C (656.27 nm) wavelengths
 *    at 0°, 7°, and 14° field angles.
 * 4. Museum-grade dark-lab Canvas2D renderers for:
 *      - Interactive Color-Coded Surface-by-Surface Stacked Seidel Bar Chart (+ System Total Σ)
 *      - Dual Synchronized-Scale Tangential & Sagittal Polychromatic Ray-Fan Plots
 */

import { refractiveIndex, FRAUNHOFER } from './sellmeier.js';
import { safeHalfAperture, normalizeAsphere } from './raytracer.js';
import { DIFFRACTIVE_ABBE_D, zonePlatePower } from './diffractive.js';
import {
  compileOpticalSystem3D,
  traceSingleRay3D,
  findChiefRayAim,
} from './skew-raytracer.js';

const SEIDEL_PLANO_R_LIMIT = 1e5;

export const SEIDEL_TERMS = [
  { key: 'S1', short: 'S₁', name: 'Spherical', color: '#58b4ff', group: 'mono' },
  { key: 'S2', short: 'S₂', name: 'Coma', color: '#5ef2c8', group: 'mono' },
  { key: 'S3', short: 'S₃', name: 'Astigmatism', color: '#ffbe66', group: 'mono' },
  { key: 'S4', short: 'S₄', name: 'Petzval', color: '#b48cff', group: 'mono' },
  { key: 'S5', short: 'S₅', name: 'Distortion', color: '#ff6b8b', group: 'mono' },
  { key: 'CL', short: 'Cₗ', name: 'Axial Color', color: '#64f078', group: 'color' },
  { key: 'CT', short: 'Cₜ', name: 'Lateral Color', color: '#ff8d4d', group: 'color' },
];

export const RAYFAN_WAVELENGTHS = [
  { id: 'F', label: 'F 486', wavelength: FRAUNHOFER.F, color: '#46b8ff' },
  { id: 'd', label: 'd 588', wavelength: FRAUNHOFER.d, color: '#ffe15a' },
  { id: 'C', label: 'C 656', wavelength: FRAUNHOFER.C, color: '#ff5e5e' },
];

export const RAYFAN_FIELD_ANGLES = [0, 7, 14];

function seidelCurvature(r) {
  if (!r || !Number.isFinite(r) || Math.abs(r) >= SEIDEL_PLANO_R_LIMIT) return 0;
  return 1 / r;
}

function glassIndexAndDispersion(glassName, wavelength = FRAUNHOFER.d) {
  if (!glassName || glassName === 'AIR') {
    return { n: 1.0, dn: 0.0 };
  }
  const n = refractiveIndex(glassName, wavelength);
  const nF = refractiveIndex(glassName, FRAUNHOFER.F);
  const nC = refractiveIndex(glassName, FRAUNHOFER.C);
  return {
    n: Number.isFinite(n) ? n : 1.0,
    dn: Number.isFinite(nF) && Number.isFinite(nC) ? (nF - nC) : 0.0,
  };
}

function shortElementTag(el, fallbackIdx) {
  const raw = (el.name || el.id || `E${fallbackIdx}`).trim();
  const token = raw.split(/\s+/)[0];
  if (token.length <= 5 && /^[A-Za-z0-9\-+]+$/.test(token)) return token;
  if (el.type === 'doublet') return `D${fallbackIdx}`;
  if (el.type === 'mirror') return `M${fallbackIdx}`;
  if (el.type === 'zoneplate') return `DO${fallbackIdx}`;
  return `L${fallbackIdx}`;
}

/**
 * Extract ordered sequential axial optical surfaces (refractive lenses, cemented doublets,
 * axial mirrors, and diffractive zone plates) plus the aperture stop geometry.
 */
export function extractSequentialSeidelSurfaces(elements, wavelength = FRAUNHOFER.d) {
  const rawSurfaces = [];
  let stopEl = null;
  let elNum = 0;

  for (const el of elements) {
    if (!el || el.enabled === false) continue;
    if (el.type === 'aperture') {
      if (!stopEl) stopEl = el;
      continue;
    }

    if (el.type === 'lens') {
      elNum++;
      const tag = shortElementTag(el, elNum);
      const t = Math.max(0.8, el.thickness ?? 6);
      const xv1 = el.x - t * 0.5;
      const xv2 = el.x + t * 0.5;
      const k1 = Number.isFinite(el.k1) ? el.k1 : 0;
      const k2 = Number.isFinite(el.k2) ? el.k2 : 0;
      const asph1 = normalizeAsphere(el.asph1);
      const asph2 = normalizeAsphere(el.asph2);
      const reqH = (el.diameter || 30) * 0.5;
      const h = Math.min(safeHalfAperture(el.r1, reqH, k1), safeHalfAperture(el.r2, reqH, k2));
      const g = glassIndexAndDispersion(el.glass || 'N-BK7', wavelength);

      rawSurfaces.push({
        orderTie: rawSurfaces.length,
        kind: 'refract',
        elementId: el.id,
        elementName: el.name || tag,
        tag: `${tag}·F`,
        xv: xv1,
        r: el.r1 || 0,
        c: seidelCurvature(el.r1),
        k: k1,
        a4: asph1 ? asph1.a4 : 0,
        halfAperture: h,
        leftGlass: 'AIR',
        rightGlass: el.glass || 'N-BK7',
        n1Mag: 1.0,
        n2Mag: g.n,
        dn1: 0.0,
        dn2: g.dn,
      });

      rawSurfaces.push({
        orderTie: rawSurfaces.length,
        kind: 'refract',
        elementId: el.id,
        elementName: el.name || tag,
        tag: `${tag}·R`,
        xv: xv2,
        r: el.r2 || 0,
        c: seidelCurvature(el.r2),
        k: k2,
        a4: asph2 ? asph2.a4 : 0,
        halfAperture: h,
        leftGlass: el.glass || 'N-BK7',
        rightGlass: 'AIR',
        n1Mag: g.n,
        n2Mag: 1.0,
        dn1: g.dn,
        dn2: 0.0,
      });
    } else if (el.type === 'doublet') {
      elNum++;
      const tag = shortElementTag(el, elNum);
      const t1 = Math.max(0.8, el.t1 ?? 6);
      const t2 = Math.max(0.8, el.t2 ?? 3.5);
      const totalT = t1 + t2;
      const xv1 = el.x - totalT * 0.5;
      const xv2 = xv1 + t1;
      const xv3 = xv2 + t2;
      const k1 = Number.isFinite(el.k1) ? el.k1 : 0;
      const k2 = Number.isFinite(el.k2) ? el.k2 : 0;
      const k3 = Number.isFinite(el.k3) ? el.k3 : 0;
      const asph1 = normalizeAsphere(el.asph1);
      const asph2 = normalizeAsphere(el.asph2);
      const asph3 = normalizeAsphere(el.asph3);
      const reqH = (el.diameter || 30) * 0.5;
      const h = Math.min(
        safeHalfAperture(el.r1, reqH, k1),
        safeHalfAperture(el.r2, reqH, k2),
        safeHalfAperture(el.r3, reqH, k3)
      );
      const g1 = glassIndexAndDispersion(el.glass1 || 'N-BK7', wavelength);
      const g2 = glassIndexAndDispersion(el.glass2 || 'N-SF11', wavelength);

      rawSurfaces.push({
        orderTie: rawSurfaces.length,
        kind: 'refract',
        elementId: el.id,
        elementName: el.name || tag,
        tag: `${tag}·1`,
        xv: xv1,
        r: el.r1 || 0,
        c: seidelCurvature(el.r1),
        k: k1,
        a4: asph1 ? asph1.a4 : 0,
        halfAperture: h,
        leftGlass: 'AIR',
        rightGlass: el.glass1 || 'N-BK7',
        n1Mag: 1.0,
        n2Mag: g1.n,
        dn1: 0.0,
        dn2: g1.dn,
      });

      rawSurfaces.push({
        orderTie: rawSurfaces.length,
        kind: 'refract',
        elementId: el.id,
        elementName: el.name || tag,
        tag: `${tag}·2`,
        xv: xv2,
        r: el.r2 || 0,
        c: seidelCurvature(el.r2),
        k: k2,
        a4: asph2 ? asph2.a4 : 0,
        halfAperture: h,
        leftGlass: el.glass1 || 'N-BK7',
        rightGlass: el.glass2 || 'N-SF11',
        n1Mag: g1.n,
        n2Mag: g2.n,
        dn1: g1.dn,
        dn2: g2.dn,
      });

      rawSurfaces.push({
        orderTie: rawSurfaces.length,
        kind: 'refract',
        elementId: el.id,
        elementName: el.name || tag,
        tag: `${tag}·3`,
        xv: xv3,
        r: el.r3 || 0,
        c: seidelCurvature(el.r3),
        k: k3,
        a4: asph3 ? asph3.a4 : 0,
        halfAperture: h,
        leftGlass: el.glass2 || 'N-SF11',
        rightGlass: 'AIR',
        n1Mag: g2.n,
        n2Mag: 1.0,
        dn1: g2.dn,
        dn2: 0.0,
      });
    } else if (el.type === 'mirror' && Math.abs(el.rotation || 0) < 15) {
      elNum++;
      const tag = shortElementTag(el, elNum);
      const k = Number.isFinite(el.k) ? el.k : 0;
      const asph = normalizeAsphere(el.asph);
      const h = safeHalfAperture(el.r, (el.diameter || 34) * 0.5, k);
      rawSurfaces.push({
        orderTie: rawSurfaces.length,
        kind: 'mirror',
        elementId: el.id,
        elementName: el.name || tag,
        tag: `${tag}·M`,
        xv: el.x,
        r: el.r || 0,
        c: seidelCurvature(el.r),
        k,
        a4: asph ? asph.a4 : 0,
        halfAperture: h,
        leftGlass: 'AIR',
        rightGlass: 'MIRROR',
        n1Mag: 1.0,
        n2Mag: 1.0,
        dn1: 0.0,
        dn2: 0.0,
      });
    } else if (el.type === 'zoneplate') {
      elNum++;
      const tag = shortElementTag(el, elNum);
      const power = zonePlatePower(
        el.focalLength0 ?? 120,
        wavelength,
        el.designWavelengthNm ?? FRAUNHOFER.d,
        el.order ?? 1
      );
      rawSurfaces.push({
        orderTie: rawSurfaces.length,
        kind: 'zoneplate',
        elementId: el.id,
        elementName: el.name || tag,
        tag: `${tag}·DO`,
        xv: el.x,
        r: 0,
        c: 0,
        k: 0,
        a4: 0,
        halfAperture: Math.max(2, (el.diameter || 40) * 0.5),
        leftGlass: 'AIR',
        rightGlass: 'DOE',
        power,
        abbeD: DIFFRACTIVE_ABBE_D,
        n1Mag: 1.0,
        n2Mag: 1.0,
        dn1: 0.0,
        dn2: 0.0,
      });
    }
  }

  rawSurfaces.sort((a, b) => (a.xv !== b.xv ? a.xv - b.xv : a.orderTie - b.orderTie));

  // Assign signed optical indices (flipping sign upon each axial mirror reflection)
  let dirSign = 1;
  const surfaces = rawSurfaces.map((s, idx) => {
    const n1 = dirSign * s.n1Mag;
    const dn1 = dirSign * s.dn1;
    if (s.kind === 'mirror') {
      dirSign = -dirSign;
    }
    const n2 = dirSign * s.n2Mag;
    const dn2 = dirSign * s.dn2;
    return {
      ...s,
      index: idx + 1,
      code: `S${idx + 1}`,
      n1,
      n2,
      dn1,
      dn2,
      dirAfter: dirSign,
    };
  });

  const stopX = stopEl
    ? stopEl.x
    : surfaces.length > 0
      ? 0.5 * (surfaces[0].xv + surfaces[surfaces.length - 1].xv)
      : 0;
  const stopRadius = stopEl ? Math.max(0.5, (stopEl.diameter ?? 24) * 0.5) : null;

  return {
    surfaces,
    hasExplicitStop: Boolean(stopEl),
    stopX,
    stopRadius,
  };
}

/**
 * Trace a single paraxial ray (y, u) through extracted sequential surfaces and also evaluate
 * its exact height at the stop plane `stopX`.
 */
function traceParaxialRaySequential(surfaces, y0, u0, stopX) {
  let y = y0;
  let u = u0;
  const states = [];
  let yAtStop = null;

  // If stop precedes surface 0, project backward in object space
  if (surfaces.length > 0 && stopX < surfaces[0].xv) {
    yAtStop = y0 + (stopX - surfaces[0].xv) * u0;
  }

  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i];
    let uPrime;
    if (s.kind === 'zoneplate') {
      uPrime = u - y * s.power;
    } else {
      // Exact paraxial refraction/reflection law: n' u' = n u - y c (n' - n)
      uPrime = (s.n1 * u - y * s.c * (s.n2 - s.n1)) / s.n2;
    }

    states.push({ y, u, uPrime });

    if (i < surfaces.length - 1) {
      const next = surfaces[i + 1];
      const dx = next.xv - s.xv;
      // Check whether the stop lies between surface i and surface i+1
      if (yAtStop === null && stopX >= s.xv && stopX <= next.xv) {
        const dStop = s.dirAfter * (stopX - s.xv);
        yAtStop = y + dStop * uPrime;
      }
      const d = s.dirAfter * dx;
      y = y + d * uPrime;
      u = uPrime;
    } else if (yAtStop === null) {
      // Stop lies after the last surface
      const dStop = s.dirAfter * (stopX - s.xv);
      yAtStop = y + dStop * uPrime;
    }
  }

  const last = states[states.length - 1] || { y: y0, u: u0, uPrime: u0 };
  return {
    states,
    yAtStop: Number.isFinite(yAtStop) ? yAtStop : y0,
    yFinal: last.y,
    uFinal: last.uPrime,
  };
}

/**
 * Compute exact third-order Seidel monochromatic (S1..S5) and chromatic (CL, CT)
 * surface-by-surface aberration contributions and system totals.
 *
 * Formulas follow Welford ("Aberrations of Optical Systems") & Zemax OpticStudio:
 *   H     = n (ū y - u ȳ)                                 (Lagrange invariant)
 *   A     = n (y c + u),   Ā = n (ȳ c + ū)               (Refraction invariants)
 *   S1    = -A² y Δ(u/n) + a_asph y⁴                       (Spherical)
 *   S2    = -A Ā y Δ(u/n) + a_asph y³ ȳ                   (Coma)
 *   S3    = -Ā² y Δ(u/n) + a_asph y² ȳ²                   (Astigmatism)
 *   S4    = -H² c Δ(1/n)                                   (Petzval Field Curvature)
 *   S5    = -Ā² y Δ(ū/n) + Ā ȳ H c Δ(1/n) + a_asph y ȳ³ (Distortion; exact = (Ā/A)(S3_sph + S4) + asph)
 *   CL    =  A y Δ(δn/n)                                   (Axial Color)
 *   CT    =  Ā y Δ(δn/n)                                   (Lateral Color)
 * where a_asph = (n' - n)(k c³ + 8 A4).
 *
 * @param {Array} elements - Active optical bench elements
 * @param {object} options
 *   - fieldAngleDeg: Field angle in degrees (default 14; if 0 and !exactFieldAngle, uses refFieldAngleDeg = 14)
 *   - refFieldAngleDeg: Reference non-zero field angle when fieldAngleDeg is 0 (default 14)
 *   - exactFieldAngle: If true, evaluates strictly at fieldAngleDeg even if 0
 *   - wavelength: Reference wavelength in nm (default FRAUNHOFER.d)
 *   - source: Light source object (uses beamHeight for entrance pupil scaling)
 *   - stopX: Optional explicit stop plane X coordinate (mm)
 */
export function computeSeidelAberrations(elements, options = {}) {
  const wavelength = options.wavelength ?? FRAUNHOFER.d;
  const refFieldAngleDeg = Number.isFinite(options.refFieldAngleDeg) ? options.refFieldAngleDeg : 14;
  const requestedField = Number.isFinite(options.fieldAngleDeg) ? options.fieldAngleDeg : refFieldAngleDeg;
  const fieldAngleDeg = (!options.exactFieldAngle && Math.abs(requestedField) < 1e-4)
    ? refFieldAngleDeg
    : requestedField;

  const extracted = extractSequentialSeidelSurfaces(elements, wavelength);
  const { surfaces, hasExplicitStop, stopRadius } = extracted;
  const stopX = Number.isFinite(options.stopX) ? options.stopX : extracted.stopX;

  const zeroTotals = { S1: 0, S2: 0, S3: 0, S4: 0, S5: 0, CL: 0, CT: 0 };

  if (surfaces.length === 0) {
    return {
      valid: false,
      fieldAngleDeg,
      wavelength,
      lagrangeInvariant: 0,
      petzvalSum: 0,
      petzvalRadius: Infinity,
      surfaces: [],
      totals: { ...zeroTotals },
      wavefrontTotals: { ...zeroTotals },
      transverseTotals: {
        TSC: 0, SC: 0, TAC: 0, TPC: 0, TD: 0, TACHC: 0, TLCHC: 0, distortionPct: 0,
      },
      paraxial: {
        efl: NaN,
        bfl: NaN,
        focalX: NaN,
        uFinal: 0,
        nFinal: 1,
        imageHeightMm: 0,
        entrancePupilRadius: 0,
        stopX,
      },
    };
  }

  // Trace unit collimated marginal ray (A) and unit-angle field ray (B) to center the chief ray on stopX
  const thetaRad = (fieldAngleDeg * Math.PI) / 180;
  const uBar0 = Math.tan(thetaRad);

  const rayA = traceParaxialRaySequential(surfaces, 1.0, 0.0, stopX);
  const rayB = traceParaxialRaySequential(surfaces, 0.0, uBar0, stopX);

  const beamHalf = ((options.source?.beamHeight ?? options.beamHeight ?? 30)) * 0.5;
  const frontHalf = surfaces[0].halfAperture || 18;
  let yEP = Math.max(0.5, Math.min(beamHalf, frontHalf * 0.96));
  if (hasExplicitStop && stopRadius !== null && Math.abs(rayA.yAtStop) > 1e-6) {
    yEP = Math.max(0.5, Math.min(yEP, stopRadius / Math.abs(rayA.yAtStop)));
  }

  const alphaStop = Math.abs(rayA.yAtStop) > 1e-9
    ? (-rayB.yAtStop / rayA.yAtStop)
    : (-(stopX - surfaces[0].xv) * uBar0);

  const marginalTrace = traceParaxialRaySequential(surfaces, yEP, 0.0, stopX);
  const chiefTrace = traceParaxialRaySequential(surfaces, alphaStop, uBar0, stopX);

  // Exact Lagrange invariant H = n0 * (uBar0 * y0 - u0 * yBar0)
  const n0 = surfaces[0].n1;
  const H = n0 * (uBar0 * yEP);
  const wlMm = wavelength * 1e-6;

  const totals = { ...zeroTotals };
  let petzvalSum = 0;
  const surfResults = [];

  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i];
    const m = marginalTrace.states[i];
    const ch = chiefTrace.states[i];

    const y = m.y;
    const u = m.u;
    const uPrime = m.uPrime;
    const yBar = ch.y;
    const uBar = ch.u;
    const uBarPrime = ch.uPrime;

    let A = 0;
    let Abar = 0;
    let S1 = 0, S2 = 0, S3 = 0, S4 = 0, S5 = 0, CL = 0, CT = 0;
    let S1Sph = 0, S1Asph = 0;
    let petzvalTerm = 0;

    if (s.kind === 'zoneplate') {
      // Thin planar diffractive phase lens (Sweatt n -> infinity limit):
      // Zero Petzval curvature; strong negative chromatic dispersion (Vd ≈ -3.452)
      const abbe = Number.isFinite(s.abbeD) && Math.abs(s.abbeD) > 1e-6 ? s.abbeD : DIFFRACTIVE_ABBE_D;
      CL = (y * y * s.power) / abbe;
      CT = (y * yBar * s.power) / abbe;
    } else {
      const c = s.c;
      const n1 = s.n1;
      const n2 = s.n2;

      A = n1 * (y * c + u);
      Abar = n1 * (yBar * c + uBar);

      const deltaUoverN = (uPrime / n2) - (u / n1);
      const deltaUbarOverN = (uBarPrime / n2) - (uBar / n1);
      const deltaInvN = (1 / n2) - (1 / n1);
      const deltaDispOverN = (s.dn2 / n2) - (s.dn1 / n1);

      // Spherical base surface contributions
      S1Sph = -A * A * y * deltaUoverN;
      const S2Sph = -A * Abar * y * deltaUoverN;
      const S3Sph = -Abar * Abar * y * deltaUoverN;
      petzvalTerm = -c * deltaInvN;
      S4 = H * H * petzvalTerm;
      // Exact division-free identity: S5_sph = (Abar / A) * (S3_sph + S4)
      const S5Sph = -Abar * Abar * y * deltaUbarOverN + Abar * yBar * H * c * deltaInvN;

      // Third-order aspheric contributions from conic constant k and 4th-order A4
      const aAsph = (n2 - n1) * (s.k * c * c * c + 8 * s.a4);
      S1Asph = aAsph * y * y * y * y;
      const S2Asph = aAsph * y * y * y * yBar;
      const S3Asph = aAsph * y * y * yBar * yBar;
      const S5Asph = aAsph * y * yBar * yBar * yBar;

      S1 = S1Sph + S1Asph;
      S2 = S2Sph + S2Asph;
      S3 = S3Sph + S3Asph;
      S5 = S5Sph + S5Asph;

      // Primary chromatic aberration contributions (Fraunhofer F - C)
      CL = A * y * deltaDispOverN;
      CT = Abar * y * deltaDispOverN;
    }

    // Guard finite numbers
    S1 = Number.isFinite(S1) ? S1 : 0;
    S2 = Number.isFinite(S2) ? S2 : 0;
    S3 = Number.isFinite(S3) ? S3 : 0;
    S4 = Number.isFinite(S4) ? S4 : 0;
    S5 = Number.isFinite(S5) ? S5 : 0;
    CL = Number.isFinite(CL) ? CL : 0;
    CT = Number.isFinite(CT) ? CT : 0;
    petzvalTerm = Number.isFinite(petzvalTerm) ? petzvalTerm : 0;

    totals.S1 += S1;
    totals.S2 += S2;
    totals.S3 += S3;
    totals.S4 += S4;
    totals.S5 += S5;
    totals.CL += CL;
    totals.CT += CT;
    petzvalSum += petzvalTerm;

    surfResults.push({
      index: s.index,
      code: s.code,
      tag: s.tag,
      elementId: s.elementId,
      elementName: s.elementName,
      kind: s.kind,
      xv: s.xv,
      r: s.r,
      c: s.c,
      k: s.k,
      a4: s.a4,
      n1: s.n1,
      n2: s.n2,
      y,
      u,
      uPrime,
      yBar,
      uBar,
      uBarPrime,
      A,
      Abar,
      petzvalTerm,
      S1,
      S1Sph,
      S1Asph,
      S2,
      S3,
      S4,
      S5,
      CL,
      CT,
      waves: {
        S1: S1 / (8 * wlMm),
        S2: S2 / (2 * wlMm),
        S3: S3 / (2 * wlMm),
        S4: S4 / (4 * wlMm),
        S5: S5 / (2 * wlMm),
        CL: CL / (2 * wlMm),
        CT: CT / wlMm,
      },
    });
  }

  const lastSurf = surfaces[surfaces.length - 1];
  const uFinal = marginalTrace.uFinal;
  const nFinal = lastSurf.n2;
  const denomNu = nFinal * uFinal;
  const hasFocus = Math.abs(uFinal) > 1e-7 && Number.isFinite(uFinal);
  const efl = hasFocus ? (-yEP / uFinal) : Infinity;
  const bfl = hasFocus ? (-marginalTrace.yFinal / uFinal) : Infinity;
  const focalX = hasFocus ? (lastSurf.xv + lastSurf.dirAfter * bfl) : NaN;
  const imageHeightMm = hasFocus && Math.abs(denomNu) > 1e-9 ? (-H / denomNu) : 0;

  const inv2Nu = Math.abs(denomNu) > 1e-9 ? (-1 / (2 * denomNu)) : 0;
  const invNu = Math.abs(denomNu) > 1e-9 ? (-1 / denomNu) : 0;
  const distortionPct = Math.abs(H) > 1e-9 ? ((totals.S5 / (2 * H)) * 100) : 0;

  return {
    valid: true,
    fieldAngleDeg,
    wavelength,
    lagrangeInvariant: H,
    petzvalSum,
    petzvalRadius: Math.abs(petzvalSum) > 1e-9 ? (1 / petzvalSum) : Infinity,
    surfaces: surfResults,
    totals,
    wavefrontTotals: {
      S1: totals.S1 / (8 * wlMm),
      S2: totals.S2 / (2 * wlMm),
      S3: totals.S3 / (2 * wlMm),
      S4: totals.S4 / (4 * wlMm),
      S5: totals.S5 / (2 * wlMm),
      CL: totals.CL / (2 * wlMm),
      CT: totals.CT / wlMm,
    },
    transverseTotals: {
      TSC: totals.S1 * inv2Nu,
      SC: totals.S2 * inv2Nu,
      TAC: totals.S3 * inv2Nu,
      TPC: totals.S4 * inv2Nu,
      TD: totals.S5 * inv2Nu,
      TACHC: totals.CL * invNu,
      TLCHC: totals.CT * invNu,
      distortionPct: Number.isFinite(distortionPct) ? distortionPct : 0,
    },
    paraxial: {
      efl,
      bfl,
      focalX,
      uFinal,
      nFinal,
      imageHeightMm,
      entrancePupilRadius: yEP,
      stopX,
    },
  };
}

/**
 * Trace exact polychromatic Transverse Ray-Fan (Rayleigh / Rim-Ray) curves
 * for a single field angle across Fraunhofer F (486nm), d (588nm), and C (656nm):
 *   - Tangential fan: Py ∈ [-1, +1] (Px = 0) → Δy'(Py) = y_hit - y_chief_d
 *   - Sagittal fan:   Px ∈ [-1, +1] (Py = 0) → Δx'(Px) = z_hit - z_chief_d
 */
export function traceRayFan(elements, options = {}) {
  const fieldAngleDeg = Number.isFinite(options.fieldAngleDeg) ? options.fieldAngleDeg : 0;
  const sensorX = Number.isFinite(options.sensorX) ? options.sensorX : 120;
  const source = options.source ?? {};
  // Ensure odd sample count so p = 0 and exact (-p, +p) pairs exist
  let samples = Math.max(9, Math.min(81, Math.round(options.samples ?? 41)));
  if (samples % 2 === 0) samples += 1;

  const bands = options.bands ?? RAYFAN_WAVELENGTHS;
  const surfaces = options.surfaces ?? compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: false,
  });

  const aim = findChiefRayAim(elements, surfaces, fieldAngleDeg, source, FRAUNHOFER.d);
  const theta = (fieldAngleDeg * Math.PI) / 180;
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);

  // Reference d-line chief ray intersection at sensor plane
  const chiefRes = traceSingleRay3D(
    { ox: aim.startX, oy: aim.chiefY0, oz: 0, dx, dy, dz: 0, wavelength: FRAUNHOFER.d, intensity: 1.0 },
    surfaces,
    { sensorX, sensorHalfHeight: 160, ignoreStops: true, maxBounces: 18 }
  );

  let chiefY = chiefRes.sensorHit && Number.isFinite(chiefRes.sensorHit.y) ? chiefRes.sensorHit.y : null;
  let chiefZ = chiefRes.sensorHit && Number.isFinite(chiefRes.sensorHit.z) ? chiefRes.sensorHit.z : null;

  const halfN = (samples - 1) / 2;
  const pupilCoords = [];
  for (let i = 0; i < samples; i++) {
    pupilCoords.push((i - halfN) / halfN);
  }

  const tracePlane = (plane) => {
    const rawByBand = [];
    for (let bi = 0; bi < bands.length; bi++) {
      const band = bands[bi];
      const pts = [];
      for (let i = 0; i < samples; i++) {
        const p = pupilCoords[i];
        const py = plane === 'tangential' ? p * aim.pupilRadius : 0;
        const pz = plane === 'sagittal' ? p * aim.pupilRadius : 0;

        const ox = aim.startX - py * dy;
        const oy = aim.chiefY0 + py * dx;
        const oz = pz;

        const res = traceSingleRay3D(
          { ox, oy, oz, dx, dy, dz: 0, wavelength: band.wavelength, intensity: 1.0 },
          surfaces,
          { sensorX, sensorHalfHeight: 160, maxBounces: 18 }
        );

        if (!res.vignetted && res.sensorHit &&
            Number.isFinite(res.sensorHit.y) && Number.isFinite(res.sensorHit.z)) {
          pts.push({
            p,
            hitY: res.sensorHit.y,
            hitZ: res.sensorHit.z,
            vignetted: false,
          });
        } else {
          pts.push({
            p,
            hitY: null,
            hitZ: null,
            vignetted: true,
          });
        }
      }
      rawByBand.push({ band, pts });
    }
    return rawByBand;
  };

  const rawTan = tracePlane('tangential');
  const rawSag = tracePlane('sagittal');

  // Fallback chief reference if chief ray was blocked on a non-axial prism/grating
  if (chiefY === null || chiefZ === null) {
    const dBandIdx = Math.max(0, bands.findIndex((b) => b.id === 'd'));
    const dPts = rawTan[dBandIdx]?.pts || [];
    let sy = 0, sz = 0, cnt = 0;
    for (const pt of dPts) {
      if (!pt.vignetted) { sy += pt.hitY; sz += pt.hitZ; cnt++; }
    }
    chiefY = cnt > 0 ? sy / cnt : 0;
    chiefZ = cnt > 0 ? sz / cnt : 0;
  }

  let maxAbsTanMm = 0;
  let maxAbsSagMm = 0;
  let validPoints = 0;
  let vignettedPoints = 0;

  const tangential = rawTan.map(({ band, pts }) => {
    const points = pts.map((pt) => {
      if (pt.vignetted) {
        vignettedPoints++;
        return { p: pt.p, delta: null, vignetted: true };
      }
      validPoints++;
      const delta = pt.hitY - chiefY;
      if (Number.isFinite(delta) && Math.abs(delta) > maxAbsTanMm) {
        maxAbsTanMm = Math.abs(delta);
      }
      return { p: pt.p, delta: Number.isFinite(delta) ? delta : null, vignetted: !Number.isFinite(delta) };
    });
    return { id: band.id, label: band.label, wavelength: band.wavelength, color: band.color, points };
  });

  const sagittal = rawSag.map(({ band, pts }) => {
    const points = pts.map((pt) => {
      if (pt.vignetted) {
        vignettedPoints++;
        return { p: pt.p, delta: null, vignetted: true };
      }
      validPoints++;
      const delta = pt.hitZ - chiefZ;
      if (Number.isFinite(delta) && Math.abs(delta) > maxAbsSagMm) {
        maxAbsSagMm = Math.abs(delta);
      }
      return { p: pt.p, delta: Number.isFinite(delta) ? delta : null, vignetted: !Number.isFinite(delta) };
    });
    return { id: band.id, label: band.label, wavelength: band.wavelength, color: band.color, points };
  });

  const maxAbsDeltaMm = Math.max(maxAbsTanMm, maxAbsSagMm);

  return {
    valid: validPoints >= 6,
    fieldAngleDeg,
    sensorX,
    pupilRadius: aim.pupilRadius,
    chiefY,
    chiefZ,
    samples,
    tangential,
    sagittal,
    maxAbsTanMm,
    maxAbsSagMm,
    maxAbsDeltaMm,
    validPoints,
    vignettedPoints,
  };
}

/**
 * Compute polychromatic Ray Fans across multiple field angles (default 0°, 7°, 14°)
 * sharing a compiled 3D optical surface list for crisp real-time performance (< 3 ms).
 */
export function computeMultiFieldRayFans(elements, options = {}) {
  const fieldAngles = options.fieldAngles ?? RAYFAN_FIELD_ANGLES;
  const surfaces = options.surfaces ?? compileOpticalSystem3D(elements, {
    coatingOverride: options.coatingOverride ?? null,
    polygonalIris: false,
  });

  const byField = {};
  let globalMaxDeltaMm = 0;

  for (const ang of fieldAngles) {
    const fan = traceRayFan(elements, {
      ...options,
      fieldAngleDeg: ang,
      surfaces,
    });
    byField[ang] = fan;
    if (fan.maxAbsDeltaMm > globalMaxDeltaMm) {
      globalMaxDeltaMm = fan.maxAbsDeltaMm;
    }
  }

  return {
    fieldAngles,
    byField,
    globalMaxDeltaMm,
  };
}

/**
 * Format signed optical aberration magnitude cleanly in compact scientific / fixed notation.
 */
export function formatSeidelValue(val, unit = 'mm') {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  const sign = val > 1e-9 ? '+' : (val < -1e-9 ? '−' : '');
  if (unit === 'waves') {
    if (abs < 0.005) return '0.00λ';
    if (abs < 10) return `${sign}${abs.toFixed(2)}λ`;
    if (abs < 100) return `${sign}${abs.toFixed(1)}λ`;
    return `${sign}${Math.round(abs)}λ`;
  }
  if (abs < 1e-4) return '0.000';
  if (abs < 0.01) return `${sign}${abs.toFixed(4)}`;
  if (abs < 1) return `${sign}${abs.toFixed(3)}`;
  if (abs < 100) return `${sign}${abs.toFixed(2)}`;
  return `${sign}${abs.toFixed(1)}`;
}

/**
 * Render the interactive Color-Coded Surface-by-Surface Stacked Seidel Bar Chart
 * (S1..SN surfaces + highlighted Σ System Total column) onto a Canvas2D element.
 *
 * Stores column hit-test rectangles on `canvas._seidelHitLayout` for live hover inspection.
 */
export function renderSeidelBarChart(canvas, seidel, options = {}) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 300;
  const h = canvas.clientHeight || 164;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  if (!seidel || !seidel.valid || !seidel.surfaces || seidel.surfaces.length === 0) {
    canvas._seidelHitLayout = null;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#7c96b8';
    ctx.textAlign = 'center';
    ctx.fillText('Non-axial / Prism / Grating system', w * 0.5, h * 0.46);
    ctx.fillStyle = '#536c8c';
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText('No sequential paraxial Seidel surfaces', w * 0.5, h * 0.60);
    ctx.restore();
    return;
  }

  const unitMode = options.unitMode === 'waves' ? 'waves' : 'seidel';
  const isolateTerm = options.isolateTerm || null;
  const hoverCol = Number.isInteger(options.hoverCol) ? options.hoverCol : -1;

  const activeTerms = isolateTerm
    ? SEIDEL_TERMS.filter((t) => t.key === isolateTerm)
    : SEIDEL_TERMS;

  const padL = 32;
  const padR = 8;
  const padT = 18;
  const padB = 22;
  const pw = Math.max(40, w - padL - padR);
  const ph = Math.max(40, h - padT - padB);

  const nSurf = seidel.surfaces.length;
  const totalCols = nSurf + 1; // S1..SN + Σ Total

  // Extract values per column (surface rows + system total)
  const getVal = (row, key) => (unitMode === 'waves' ? (row.waves ? row.waves[key] : 0) : (row[key] ?? 0));
  const getTotalVal = (key) => (unitMode === 'waves' ? (seidel.wavefrontTotals?.[key] ?? 0) : (seidel.totals?.[key] ?? 0));

  const columns = [];
  let maxStackAbs = unitMode === 'waves' ? 0.5 : 0.02;

  for (let i = 0; i < nSurf; i++) {
    const s = seidel.surfaces[i];
    let posSum = 0;
    let negSum = 0;
    const vals = {};
    for (const term of activeTerms) {
      const v = getVal(s, term.key);
      vals[term.key] = v;
      if (v >= 0) posSum += v;
      else negSum += -v;
    }
    maxStackAbs = Math.max(maxStackAbs, posSum, negSum);
    columns.push({
      colIdx: i,
      isTotal: false,
      label: s.code,
      subLabel: s.tag,
      surface: s,
      vals,
      posSum,
      negSum,
    });
  }

  // Final column: System Total Σ
  {
    let posSum = 0;
    let negSum = 0;
    const vals = {};
    for (const term of activeTerms) {
      const v = getTotalVal(term.key);
      vals[term.key] = v;
      if (v >= 0) posSum += v;
      else negSum += -v;
    }
    maxStackAbs = Math.max(maxStackAbs, posSum, negSum);
    columns.push({
      colIdx: nSurf,
      isTotal: true,
      label: 'Σ',
      subLabel: 'System Total',
      surface: null,
      vals,
      posSum,
      negSum,
    });
  }

  const yMax = maxStackAbs * 1.16;
  const zeroY = padT + ph * 0.5;
  const halfH = ph * 0.48;
  const yOf = (val) => zeroY - (val / yMax) * halfH;

  // Horizontal grid lines (+max, +0.5, 0, -0.5, -max)
  ctx.lineWidth = 1;
  for (const frac of [-1, -0.5, 0, 0.5, 1]) {
    const y = Math.round(zeroY - frac * halfH) + 0.5;
    ctx.strokeStyle = frac === 0 ? 'rgba(160, 198, 240, 0.36)' : 'rgba(130, 165, 210, 0.11)';
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + pw, y);
    ctx.stroke();
  }

  // Compute column layout with extra separator space before Σ Total column
  const sepGap = 8;
  const colW = (pw - sepGap) / totalCols;
  const barW = Math.max(6, Math.min(24, colW * 0.66));
  const hitBoxes = [];

  for (let ci = 0; ci < totalCols; ci++) {
    const col = columns[ci];
    const xLeft = padL + ci * colW + (col.isTotal ? sepGap : 0);
    const xCenter = xLeft + colW * 0.5;
    const bx = xCenter - barW * 0.5;

    hitBoxes.push({
      colIdx: ci,
      x1: xLeft,
      x2: xLeft + colW,
      isTotal: col.isTotal,
      label: col.label,
      subLabel: col.subLabel,
    });

    // Subtle highlighted column background for Σ Total or hovered column
    if (col.isTotal) {
      const sepX = Math.round(xLeft - sepGap * 0.5) + 0.5;
      ctx.save();
      ctx.setLineDash([2, 2]);
      ctx.strokeStyle = 'rgba(138, 174, 222, 0.28)';
      ctx.beginPath();
      ctx.moveTo(sepX, padT);
      ctx.lineTo(sepX, padT + ph);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = hoverCol === ci ? 'rgba(94, 242, 200, 0.13)' : 'rgba(94, 242, 200, 0.05)';
      ctx.fillRect(xLeft + 1, padT, colW - 2, ph);
    } else if (hoverCol === ci) {
      ctx.fillStyle = 'rgba(88, 180, 255, 0.12)';
      ctx.fillRect(xLeft + 1, padT, colW - 2, ph);
    }

    // Stack positive terms upward from zeroY and negative terms downward from zeroY
    let posAcc = 0;
    let negAcc = 0;

    for (const term of activeTerms) {
      const v = col.vals[term.key] || 0;
      if (Math.abs(v) < yMax * 1e-4) continue;

      let yTop, segH;
      if (v > 0) {
        const y0 = yOf(posAcc);
        const y1 = yOf(posAcc + v);
        posAcc += v;
        yTop = y1;
        segH = Math.max(1.2, y0 - y1);
      } else {
        const y0 = yOf(negAcc);
        const y1 = yOf(negAcc + v);
        negAcc += v;
        yTop = y0;
        segH = Math.max(1.2, y1 - y0);
      }

      ctx.fillStyle = term.color;
      ctx.globalAlpha = hoverCol === ci || col.isTotal ? 0.96 : 0.84;
      ctx.fillRect(bx, yTop, barW, segH);
    }
    ctx.globalAlpha = 1;

    // Crisp outline on hovered or Σ Total column bar envelope
    if (hoverCol === ci || col.isTotal) {
      const yTopEnv = yOf(posAcc);
      const yBotEnv = yOf(negAcc);
      if (yBotEnv - yTopEnv > 1.5) {
        ctx.strokeStyle = hoverCol === ci ? 'rgba(255, 255, 255, 0.65)' : 'rgba(94, 242, 200, 0.5)';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx - 0.5, yTopEnv - 0.5, barW + 1, yBotEnv - yTopEnv + 1);
      }
    }

    // X-axis surface label
    ctx.font = col.isTotal
      ? 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace'
      : '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = col.isTotal
      ? '#5ef2c8'
      : (hoverCol === ci ? '#ffffff' : '#86a2c4');
    // Skip alternate labels only if extremely crowded (>12 surfaces)
    if (col.isTotal || nSurf <= 12 || ci % 2 === 0 || hoverCol === ci) {
      ctx.fillText(col.label, xCenter, h - 7);
    }
  }

  // Y-axis scale ticks
  const fmtTick = (val) => {
    const a = Math.abs(val);
    const sgn = val > 0 ? '+' : (val < 0 ? '−' : '');
    if (unitMode === 'waves') {
      return a < 10 ? `${sgn}${a.toFixed(1)}` : `${sgn}${Math.round(a)}`;
    }
    if (a < 0.1) return `${sgn}${a.toFixed(2)}`;
    if (a < 10) return `${sgn}${a.toFixed(1)}`;
    return `${sgn}${Math.round(a)}`;
  };
  ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#7590b0';
  ctx.fillText(fmtTick(yMax), padL - 3, padT + 6);
  ctx.fillText('0', padL - 3, zeroY + 3);
  ctx.fillText(fmtTick(-yMax), padL - 3, padT + ph);

  // Top header inside canvas: active mode + reference field + Petzval sum
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9db7d8';
  const modeTag = isolateTerm
    ? `${SEIDEL_TERMS.find((t) => t.key === isolateTerm)?.name || isolateTerm} Only`
    : '7-Term Surface Cancellation';
  ctx.fillText(`${modeTag} (${unitMode === 'waves' ? 'λ' : 'mm'})`, padL, 11);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#b48cff';
  ctx.fillText(`θ=${seidel.fieldAngleDeg.toFixed(0)}° · Pz=${seidel.petzvalSum.toFixed(4)}`, w - 6, 11);

  canvas._seidelHitLayout = {
    padL,
    padT,
    pw,
    ph,
    hitBoxes,
  };

  ctx.restore();
}

/**
 * Render a Polychromatic Transverse Ray-Fan (Rayleigh / Rim-Ray) Plot:
 *   - plane === 'tangential' : Py ∈ [-1, +1] vs Δy' (mm / μm)
 *   - plane === 'sagittal'   : Px ∈ [-1, +1] vs Δx' (mm / μm)
 * across Fraunhofer F (486nm blue), d (588nm yellow-green), and C (656nm red).
 */
export function renderRayFanChart(canvas, fan, plane = 'tangential', options = {}) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 148;
  const h = canvas.clientHeight || 118;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  const isTan = plane !== 'sagittal';
  const seriesList = fan ? (isTan ? fan.tangential : fan.sagittal) : null;

  if (!fan || !fan.valid || !seriesList || seriesList.length === 0) {
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#7c96b8';
    ctx.textAlign = 'center';
    ctx.fillText('No traced fan hits', w * 0.5, h * 0.52);
    ctx.restore();
    return;
  }

  const padL = 24;
  const padR = 7;
  const padT = 17;
  const padB = 16;
  const pw = Math.max(30, w - padL - padR);
  const ph = Math.max(30, h - padT - padB);

  const rawScale = Number.isFinite(options.scaleMm) && options.scaleMm > 0
    ? options.scaleMm
    : Math.max(0.05, fan.maxAbsDeltaMm * 1.18);
  const scaleMm = Math.min(40, Math.max(0.02, rawScale));

  const xOf = (p) => padL + (0.5 + p * 0.48) * pw;
  const yOf = (deltaMm) => padT + ph * 0.5 - (deltaMm / scaleMm) * (ph * 0.46);
  const zeroX = xOf(0);
  const zeroY = yOf(0);

  // Subtle background grid
  ctx.lineWidth = 1;
  for (const pTick of [-1, -0.5, 0, 0.5, 1]) {
    const x = Math.round(xOf(pTick)) + 0.5;
    ctx.strokeStyle = pTick === 0 ? 'rgba(160, 198, 240, 0.30)' : 'rgba(130, 165, 210, 0.10)';
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + ph);
    ctx.stroke();
  }
  for (const yTick of [-1, -0.5, 0, 0.5, 1]) {
    const y = Math.round(padT + ph * 0.5 - yTick * ph * 0.46) + 0.5;
    ctx.strokeStyle = yTick === 0 ? 'rgba(160, 198, 240, 0.30)' : 'rgba(130, 165, 210, 0.10)';
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + pw, y);
    ctx.stroke();
  }

  // Plot F, C, then d (so d-line stays crisp on top)
  const drawOrder = [...seriesList].sort((a, b) => (a.id === 'd' ? 1 : (b.id === 'd' ? -1 : 0)));

  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, pw, ph);
  ctx.clip();

  for (const band of drawOrder) {
    ctx.beginPath();
    let penDown = false;
    for (let i = 0; i < band.points.length; i++) {
      const pt = band.points[i];
      if (pt.vignetted || pt.delta === null || !Number.isFinite(pt.delta)) {
        penDown = false;
        continue;
      }
      const x = xOf(pt.p);
      const y = yOf(pt.delta);
      if (!penDown) {
        ctx.moveTo(x, y);
        penDown = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = band.color;
    ctx.lineWidth = band.id === 'd' ? 1.8 : 1.45;
    ctx.globalAlpha = band.id === 'd' ? 0.96 : 0.88;
    ctx.stroke();
  }

  ctx.globalAlpha = 1;
  ctx.restore();

  // Origin crosshair dot
  ctx.fillStyle = '#ffe15a';
  ctx.beginPath();
  ctx.arc(zeroX, zeroY, 1.8, 0, Math.PI * 2);
  ctx.fill();

  // Top header: Plane title + F/d/C color dots + scale readout
  ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillStyle = isTan ? '#5ef2c8' : '#ffbe66';
  ctx.fillText(isTan ? 'Δy(Py)' : 'Δx(Px)', 5, 11);

  // Compact F/d/C wavelength legend dots
  const legStartX = 44;
  ctx.fillStyle = '#46b8ff'; ctx.fillText('F', legStartX, 11);
  ctx.fillStyle = '#ffe15a'; ctx.fillText('d', legStartX + 9, 11);
  ctx.fillStyle = '#ff5e5e'; ctx.fillText('C', legStartX + 18, 11);

  const scaleStr = scaleMm < 0.95
    ? `±${Math.round(scaleMm * 1000)}μm`
    : `±${scaleMm.toFixed(2)}mm`;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#9db7d8';
  ctx.fillText(`${scaleStr}`, w - 5, 11);

  // Axis edge labels
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#6f89a8';
  ctx.textAlign = 'left';
  ctx.fillText('-1', padL, h - 4);
  ctx.textAlign = 'center';
  ctx.fillText(isTan ? `Py · ${fan.fieldAngleDeg.toFixed(0)}°` : `Px · ${fan.fieldAngleDeg.toFixed(0)}°`, zeroX, h - 4);
  ctx.textAlign = 'right';
  ctx.fillText('+1', padL + pw, h - 4);

  // Y-axis + / 0 / - markers
  ctx.textAlign = 'right';
  ctx.fillStyle = '#6f89a8';
  ctx.fillText('+', padL - 4, padT + 7);
  ctx.fillText('0', padL - 4, zeroY + 3);
  ctx.fillText('−', padL - 4, padT + ph - 1);

  ctx.restore();
}
