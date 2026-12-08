/**
 * LumenForge — Diffractive Optical Elements (DOE) & Grating Physics Engine (M16)
 *
 * Implements exact analytical wave-vector diffraction optics:
 * - Transmission & Reflection Diffraction Gratings:
 *     n2 * sin(theta_m) - n1 * sin(theta_i) = m * lambda / d
 *   across orders m in {-2, -1, 0, +1, +2}, with evanescent cutoff (|sin(theta_m)| >= 1),
 *   3D conical diffraction, and exact scalar sinc^2 sawtooth blaze efficiency envelope.
 * - Fresnel Zone Plates / Kinoform Diffractive Phase Lenses (DOE):
 *     Phi(lambda) = m * Phi_0 * (lambda / lambda_0)
 *   exhibiting negative diffractive Abbe dispersion (V_d = lambda_d / (lambda_F - lambda_C) ≈ -3.45,
 *   where red focuses closer than blue) to enable Canon-DO / Nikon-PF style Hybrid
 *   Refractive-Diffractive Achromats with a single glass element + DOE.
 */

import { FRAUNHOFER, abbeNumber } from './sellmeier.js';

export const DIFFRACTIVE_ABBE_D = FRAUNHOFER.d / (FRAUNHOFER.F - FRAUNHOFER.C); // ≈ -3.453406

/**
 * Unnormalized cardinal sine sinc(x) = sin(x) / x with Taylor expansion near 0.
 */
export function sinc(x) {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax < 1e-8) return 1 - (x * x) / 6;
  return Math.sin(x) / x;
}

/**
 * Squared cardinal sine sinc^2(x) in [0, 1].
 */
export function sinc2(x) {
  const s = sinc(x);
  return s * s;
}

/**
 * Normalize a list of integer diffraction orders (clamped to [-3, +3], deduplicated, sorted).
 */
export function normalizeDiffractionOrders(orders, fallback = [-1, 0, 1]) {
  if (!Array.isArray(orders) || orders.length === 0) return [...fallback];
  const seen = new Set();
  const out = [];
  for (const raw of orders) {
    const m = Math.round(Number(raw));
    if (Number.isFinite(m) && m >= -3 && m <= 3 && !seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  if (out.length === 0) return [...fallback];
  out.sort((a, b) => a - b);
  return out;
}

/**
 * Exact 2D grating equation for transmission & reflection diffraction gratings:
 *   n2 * sin(theta_m) - n1 * sin(theta_i) = m * lambda / d
 *
 * Sign convention:
 * - (nx, ny) is oriented opposing the incident ray (d · n <= 0)
 * - (tx, ty) is the unit dispersion tangent perpendicular to the grooves
 * - sin(theta_i) = d · t, sin(theta_m) = d_m · t
 * - For transmission, ray propagates into the -n half-space with index n2
 * - For reflection, ray propagates into the +n half-space with index n2 = n1
 * - When |sin(theta_m)| >= 1, returns { evanescent: true } (cutoff!)
 */
export function gratingDiffract2D(
  dx,
  dy,
  nx,
  ny,
  tx,
  ty,
  wavelengthNm,
  linesPerMm,
  order = 1,
  mode = 'transmission',
  n1 = 1.0,
  n2 = 1.0
) {
  const dLen = Math.hypot(dx, dy) || 1;
  const idx = dx / dLen;
  const idy = dy / dLen;

  const nLen = Math.hypot(nx, ny) || 1;
  let inx = nx / nLen;
  let iny = ny / nLen;
  if (idx * inx + idy * iny > 0) {
    inx = -inx;
    iny = -iny;
  }

  const tLen = Math.hypot(tx, ty) || 1;
  const itx = tx / tLen;
  const ity = ty / tLen;

  const cosI = Math.max(0, Math.min(1, -(idx * inx + idy * iny)));
  const sinI = Math.max(-1, Math.min(1, idx * itx + idy * ity));
  const thetaIRad = Math.atan2(sinI, Math.max(1e-12, cosI));

  const isReflection = mode === 'reflection';
  const nOut = isReflection ? n1 : n2;
  const lambdaOverD = (wavelengthNm * 1e-6) * linesPerMm;
  const sinM = (n1 * sinI + order * lambdaOverD) / nOut;

  if (!Number.isFinite(sinM) || Math.abs(sinM) >= 1.0 - 1e-12) {
    return {
      evanescent: true,
      order,
      sinI,
      sinM,
      cosI,
      cosM: 0,
      thetaIRad,
      thetaMRad: NaN,
      dx: 0,
      dy: 0,
    };
  }

  const cosM = Math.sqrt(Math.max(0, 1 - sinM * sinM));
  const nSign = isReflection ? 1 : -1;
  const ox = sinM * itx + nSign * cosM * inx;
  const oy = sinM * ity + nSign * cosM * iny;
  const oLen = Math.hypot(ox, oy) || 1;

  return {
    evanescent: false,
    order,
    sinI,
    sinM,
    cosI,
    cosM,
    thetaIRad,
    thetaMRad: Math.asin(Math.max(-1, Math.min(1, sinM))),
    dx: ox / oLen,
    dy: oy / oLen,
  };
}

/**
 * Exact 3D conical diffraction grating equation:
 * - Dispersion component along tangent t obeys n_out * (d_m · t) = n1 * (d · t) + m * lambda / d
 * - Groove-parallel component along g obeys n_out * (d_m · g) = n1 * (d · g)
 * - Evanescent cutoff when (d_m · t)^2 + (d_m · g)^2 >= 1
 */
export function gratingDiffract3D(
  dx,
  dy,
  dz,
  nx,
  ny,
  nz,
  tx,
  ty,
  tz,
  gx,
  gy,
  gz,
  wavelengthNm,
  linesPerMm,
  order = 1,
  mode = 'transmission',
  n1 = 1.0,
  n2 = 1.0
) {
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const idx = dx / dLen;
  const idy = dy / dLen;
  const idz = dz / dLen;

  const nLen = Math.hypot(nx, ny, nz) || 1;
  let inx = nx / nLen;
  let iny = ny / nLen;
  let inz = nz / nLen;
  if (idx * inx + idy * iny + idz * inz > 0) {
    inx = -inx;
    iny = -iny;
    inz = -inz;
  }

  const tLen = Math.hypot(tx, ty, tz) || 1;
  const itx = tx / tLen;
  const ity = ty / tLen;
  const itz = tz / tLen;

  const gLen = Math.hypot(gx, gy, gz) || 1;
  const igx = gx / gLen;
  const igy = gy / gLen;
  const igz = gz / gLen;

  const cosI = Math.max(0, Math.min(1, -(idx * inx + idy * iny + idz * inz)));
  const sinI = idx * itx + idy * ity + idz * itz;
  const sinG = idx * igx + idy * igy + idz * igz;

  const isReflection = mode === 'reflection';
  const nOut = isReflection ? n1 : n2;
  const lambdaOverD = (wavelengthNm * 1e-6) * linesPerMm;

  const sinM = (n1 * sinI + order * lambdaOverD) / nOut;
  const sinGOut = (n1 * sinG) / nOut;
  const cos2M = 1 - sinM * sinM - sinGOut * sinGOut;

  if (!Number.isFinite(cos2M) || cos2M <= 1e-12) {
    return {
      evanescent: true,
      order,
      sinI,
      sinM,
      cosI,
      cosM: 0,
      dx: 0,
      dy: 0,
      dz: 0,
    };
  }

  const cosM = Math.sqrt(cos2M);
  const nSign = isReflection ? 1 : -1;
  const ox = sinM * itx + sinGOut * igx + nSign * cosM * inx;
  const oy = sinM * ity + sinGOut * igy + nSign * cosM * iny;
  const oz = sinM * itz + sinGOut * igz + nSign * cosM * inz;
  const oLen = Math.hypot(ox, oy, oz) || 1;

  return {
    evanescent: false,
    order,
    sinI,
    sinM,
    cosI,
    cosM,
    dx: ox / oLen,
    dy: oy / oLen,
    dz: oz / oLen,
  };
}

/**
 * Scalar sawtooth blaze efficiency envelope:
 *   eta_m(lambda) = sinc^2(pi * (m - m_blaze(lambda)))
 *
 * Satisfies:
 * - eta_m in [0, 1]
 * - eta_m = 1.0 at exact blaze wavelength & incidence angle
 * - Parseval energy conservation: sum_{m in Z} sinc^2(pi * (m - m_blaze)) === 1
 */
export function computeGratingBlazeEfficiency(
  order,
  wavelengthNm,
  linesPerMm,
  thetaIRad = 0,
  blazeAngleDeg = 18,
  mode = 'transmission',
  n1 = 1.0,
  n2 = 1.0,
  nBlaze = 1.52
) {
  const lambdaOverD = (wavelengthNm * 1e-6) * linesPerMm;
  if (!Number.isFinite(lambdaOverD) || lambdaOverD <= 1e-12) {
    return order === 0 ? 1.0 : 0.0;
  }

  const clampedBlaze = Math.max(-70, Math.min(70, Number(blazeAngleDeg) || 0));
  const thetaB = (clampedBlaze * Math.PI) / 180;

  let mBlaze = 0;
  if (mode === 'reflection') {
    // Specular reflection off sawtooth facet tilted by thetaB: theta_m^spec = theta_i + 2*theta_B
    const deltaSin = n1 * (Math.sin(thetaIRad + 2 * thetaB) - Math.sin(thetaIRad));
    mBlaze = deltaSin / lambdaOverD;
  } else {
    // Sawtooth transmission prism facet with index nBlaze: optical path step (nBlaze - 1)*tan(thetaB) per pitch
    const deltaSin = (nBlaze - 1.0) * Math.tan(thetaB);
    mBlaze = deltaSin / lambdaOverD;
  }

  const eff = sinc2(Math.PI * (order - mBlaze));
  return Number.isFinite(eff) ? Math.max(0, Math.min(1, eff)) : 0;
}

/**
 * Evaluate all active propagating diffraction orders for a compiled 2D grating surface.
 * Returns an array of propagating orders weighted by scalar blaze efficiency.
 */
export function computeGratingOrders2D(dx, dy, nx, ny, tx, ty, wavelengthNm, surf, n1 = 1.0, n2 = 1.0) {
  const orders = normalizeDiffractionOrders(surf.orders, [-1, 0, 1]);
  const mode = surf.mode === 'reflection' ? 'reflection' : 'transmission';
  const linesPerMm = Math.max(10, Number(surf.linesPerMm) || 600);
  const blazeDeg = Number.isFinite(surf.blazeAngleDeg) ? surf.blazeAngleDeg : 18;
  const nBlaze = Number.isFinite(surf.blazeIndex) ? surf.blazeIndex : 1.52;
  const profile = surf.gratingProfile || 'blazed';

  const results = [];
  for (let i = 0; i < orders.length; i++) {
    const m = orders[i];
    const diff = gratingDiffract2D(dx, dy, nx, ny, tx, ty, wavelengthNm, linesPerMm, m, mode, n1, n2);
    if (diff.evanescent) continue;

    let efficiency;
    if (profile === 'symmetric' || (Math.abs(blazeDeg) < 1e-4 && orders.length > 1 && surf.symmetricFallback)) {
      // Equal-weight symmetric phase grating mode
      efficiency = m === 0 ? 0.34 : (Math.abs(m) === 1 ? 0.28 : 0.05);
    } else {
      efficiency = computeGratingBlazeEfficiency(
        m,
        wavelengthNm,
        linesPerMm,
        diff.thetaIRad,
        blazeDeg,
        mode,
        n1,
        n2,
        nBlaze
      );
    }

    if (efficiency > 1e-4) {
      results.push({
        ...diff,
        efficiency,
      });
    }
  }

  return results;
}

/**
 * Exact paraxial optical power of a Fresnel Zone Plate / Diffractive Phase Lens (DOE):
 *   Phi(lambda) = m * Phi_0 * (lambda / lambda_0) = (m / f_0) * (lambda / lambda_0)
 */
export function zonePlatePower(focalLength0, wavelengthNm, designWavelengthNm = FRAUNHOFER.d, order = 1) {
  if (!Number.isFinite(focalLength0) || Math.abs(focalLength0) < 1e-6 || Math.abs(focalLength0) > 1e7) {
    return 0;
  }
  const wl0 = Number.isFinite(designWavelengthNm) && designWavelengthNm > 100 ? designWavelengthNm : FRAUNHOFER.d;
  return (order / focalLength0) * (wavelengthNm / wl0);
}

/**
 * Exact paraxial focal length of a Fresnel Zone Plate / DOE at wavelength lambda:
 *   f(lambda) = (f_0 / m) * (lambda_0 / lambda)
 * Note: For positive f_0 and m = +1, f_red < f_blue (opposite of refractive glass!).
 */
export function zonePlateFocalLength(focalLength0, wavelengthNm, designWavelengthNm = FRAUNHOFER.d, order = 1) {
  const phi = zonePlatePower(focalLength0, wavelengthNm, designWavelengthNm, order);
  return Math.abs(phi) > 1e-12 ? 1 / phi : Infinity;
}

/**
 * Effective Fraunhofer Abbe number V_d of any diffractive lens:
 *   V_d = Phi_d / (Phi_F - Phi_C) = lambda_d / (lambda_F - lambda_C) ≈ -3.4534
 */
export function zonePlateAbbeNumber() {
  return DIFFRACTIVE_ABBE_D;
}

/**
 * Scalar diffraction efficiency of a Fresnel Zone Plate / Kinoform DOE in order m at wavelength lambda.
 * - Kinoform (blazed continuous phase): eta_m(lambda) = sinc^2(pi * (m - lambda_0 / lambda))
 * - Binary amplitude Fresnel zone plate: eta_0 = 0.25, eta_{±1,±3,...} = 1 / (pi * m)^2
 */
export function computeZonePlateEfficiency(
  order = 1,
  wavelengthNm = FRAUNHOFER.d,
  designWavelengthNm = FRAUNHOFER.d,
  profile = 'kinoform'
) {
  if (profile === 'binary') {
    if (order === 0) return 0.25;
    if (Math.abs(order) % 2 === 1) return 1 / (Math.PI * Math.PI * order * order);
    return 0;
  }
  const wl0 = Number.isFinite(designWavelengthNm) && designWavelengthNm > 100 ? designWavelengthNm : FRAUNHOFER.d;
  const eff = sinc2(Math.PI * (order - wl0 / wavelengthNm));
  return Number.isFinite(eff) ? Math.max(0, Math.min(1, eff)) : 0;
}

/**
 * Exact 2D ray deflection through a Fresnel Zone Plate / Diffractive Phase Lens (DOE)
 * with exact Fresnel zone phase profile:
 *   OPL_DOE(r) = m * (lambda / lambda_0) * sign(f_0) * (|f_0| - sqrt(f_0^2 + r^2))
 *
 * Properties:
 * - Zero spherical aberration at design wavelength lambda_0 (exact Fresnel zone radii r_k = sqrt(2*k*lambda_0*f_0 + k^2*lambda_0^2))
 * - Exact paraxial optical power Phi(lambda) = m * (lambda / lambda_0) / f_0
 * - Evanescent cutoff when |sin(theta_out)| >= 1
 */
export function zonePlateDiffract2D(
  dx,
  dy,
  yRel,
  wavelengthNm,
  focalLength0,
  designWavelengthNm = FRAUNHOFER.d,
  order = 1,
  n1 = 1.0,
  n2 = 1.0
) {
  const dLen = Math.hypot(dx, dy) || 1;
  const idx = dx / dLen;
  const idy = dy / dLen;

  const wl0 = Number.isFinite(designWavelengthNm) && designWavelengthNm > 100 ? designWavelengthNm : FRAUNHOFER.d;
  const fAbs = Math.abs(focalLength0);
  const fSign = focalLength0 >= 0 ? 1 : -1;
  const active = Number.isFinite(focalLength0) && fAbs > 1e-6 && fAbs < 1e7 && order !== 0;

  let dPhiDy = 0;
  let oplDelta = 0;
  if (active) {
    const scale = order * (wavelengthNm / wl0);
    const denom = Math.hypot(fAbs, yRel);
    dPhiDy = scale * ((-fSign * yRel) / denom);
    oplDelta = scale * fSign * (fAbs - denom);
  }

  const outDy = (n1 * idy + dPhiDy) / n2;
  if (!Number.isFinite(outDy) || Math.abs(outDy) >= 1.0 - 1e-12) {
    return { evanescent: true, order, dx: 0, dy: 0, oplDelta: 0 };
  }

  const xSign = idx >= 0 ? 1 : -1;
  const outDx = xSign * Math.sqrt(Math.max(0, 1 - outDy * outDy));
  const oLen = Math.hypot(outDx, outDy) || 1;

  return {
    evanescent: false,
    order,
    dx: outDx / oLen,
    dy: outDy / oLen,
    oplDelta,
  };
}

/**
 * Exact 3D rotationally symmetric ray deflection through a Fresnel Zone Plate / DOE.
 */
export function zonePlateDiffract3D(
  dx,
  dy,
  dz,
  yRel,
  zRel,
  wavelengthNm,
  focalLength0,
  designWavelengthNm = FRAUNHOFER.d,
  order = 1,
  n1 = 1.0,
  n2 = 1.0
) {
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const idx = dx / dLen;
  const idy = dy / dLen;
  const idz = dz / dLen;

  const wl0 = Number.isFinite(designWavelengthNm) && designWavelengthNm > 100 ? designWavelengthNm : FRAUNHOFER.d;
  const fAbs = Math.abs(focalLength0);
  const fSign = focalLength0 >= 0 ? 1 : -1;
  const active = Number.isFinite(focalLength0) && fAbs > 1e-6 && fAbs < 1e7 && order !== 0;

  let dPhiDy = 0;
  let dPhiDz = 0;
  let oplDelta = 0;
  if (active) {
    const scale = order * (wavelengthNm / wl0);
    const r = Math.hypot(yRel, zRel);
    const denom = Math.hypot(fAbs, r);
    dPhiDy = scale * ((-fSign * yRel) / denom);
    dPhiDz = scale * ((-fSign * zRel) / denom);
    oplDelta = scale * fSign * (fAbs - denom);
  }

  const outDy = (n1 * idy + dPhiDy) / n2;
  const outDz = (n1 * idz + dPhiDz) / n2;
  const cos2 = 1 - outDy * outDy - outDz * outDz;

  if (!Number.isFinite(cos2) || cos2 <= 1e-12) {
    return { evanescent: true, order, dx: 0, dy: 0, dz: 0, oplDelta: 0 };
  }

  const xSign = idx >= 0 ? 1 : -1;
  const outDx = xSign * Math.sqrt(cos2);
  const oLen = Math.hypot(outDx, outDy, outDz) || 1;

  return {
    evanescent: false,
    order,
    dx: outDx / oLen,
    dy: outDy / oLen,
    dz: outDz / oLen,
    oplDelta,
  };
}

/**
 * Analytical Hybrid Refractive-Diffractive Achromat solver (Canon DO / Nikon PF principle).
 * Solves:
 *   Phi_glass + Phi_DOE = 1 / targetEflMm
 *   Phi_glass / V_glass + Phi_DOE / V_DOE = 0
 * where V_DOE ≈ -3.4534 has OPPOSITE sign to refractive glass V_glass > 0, so BOTH
 * elements carry positive converging power!
 */
export function designHybridDOAchromat(targetEflMm = 80, glassId = 'N-BK7', designWavelengthNm = FRAUNHOFER.d) {
  const vGlass = abbeNumber(glassId);
  const vDoe = zonePlateAbbeNumber();
  const phiTot = 1 / targetEflMm;

  const phiGlass = phiTot * (vGlass / (vGlass - vDoe));
  const phiDoe = phiTot * (-vDoe / (vGlass - vDoe));

  return {
    targetEflMm,
    glassId,
    vGlass,
    vDoe,
    designWavelengthNm,
    glassPower: phiGlass,
    doePower: phiDoe,
    glassFocalLengthMm: 1 / phiGlass,
    doeFocalLength0Mm: 1 / phiDoe,
    doePowerFractionPct: (phiDoe / phiTot) * 100,
  };
}
