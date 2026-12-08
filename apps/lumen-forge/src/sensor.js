/**
 * LumenForge — Live Virtual Camera Sensor & Optical Diagnostics
 *
 * Computes:
 * - Paraxial ABCD ray transfer matrix (EFL, BFL, f-number, principal plane)
 * - Real traced spot diagram, RMS spot radius, centroid, and analytical best-focus plane
 * - Longitudinal Chromatic Aberration (LCA) curve across 410–675 nm
 * - Polychromatic Modulation Transfer Function (MTF) with physical diffraction limit envelope
 * - Real-time Virtual Bokeh & Aberration Preview convolved with the lens's spectral PSF,
 *   polygonal aperture diaphragm (5–13 blades), chromatic fringing, Petzval swirl,
 *   anamorphic squeeze/streak flares, and Fresnel veiling glare.
 */

import { refractiveIndex, FRAUNHOFER, wavelengthToRGB } from './sellmeier.js';
import { zonePlatePower } from './diffractive.js';
import { grinParaxialABCD } from './grin.js';

/**
 * Compute paraxial 2x2 ABCD ray transfer matrix across axial spherical/conic lens, DOE, and GRIN surfaces.
 * Standard convention: [y_out; u_out] = [[A, B], [C, D]] * [y_in; u_in]
 * where u = dy/dx is paraxial ray angle.
 *
 * @param {Array} elements - Optical elements
 * @param {number} wavelengthNm - Reference wavelength (default Fraunhofer d = 587.5618 nm)
 * @param {number} beamHeight - Incident beam diameter (mm) for effective f-number
 */
export function computeParaxialABCD(elements, wavelengthNm = FRAUNHOFER.d, beamHeight = 30) {
  // Collect axial refracting, diffractive & radial GRIN surfaces ordered left-to-right
  const axialSurfaces = [];
  let minApertureDiam = beamHeight || 30;
  let hasPrism = false;
  let hasGrating = false;
  let hasGrinMirage = false;

  for (const el of elements) {
    if (el.enabled === false) continue;
    if (el.type === 'aperture') {
      minApertureDiam = Math.min(minApertureDiam, el.diameter || minApertureDiam);
    } else if (el.type === 'prism') {
      hasPrism = true;
    } else if (el.type === 'grating') {
      hasGrating = true;
    } else if (el.type === 'grin') {
      if (el.profile === 'mirage') {
        hasGrinMirage = true;
      } else {
        const L = Math.max(4, Number.isFinite(el.length) ? el.length : 78);
        const abcd = grinParaxialABCD(el, wavelengthNm);
        minApertureDiam = Math.min(minApertureDiam, el.diameter || minApertureDiam);
        axialSurfaces.push({
          x: el.x - L * 0.5,
          xEnd: el.x + L * 0.5,
          kind: 'grin',
          A: abcd.A,
          B: abcd.B,
          C: abcd.C,
          D: abcd.D,
        });
      }
    } else if (el.type === 'zoneplate') {
      minApertureDiam = Math.min(minApertureDiam, el.diameter || minApertureDiam);
      const power = zonePlatePower(
        el.focalLength0 ?? 120,
        wavelengthNm,
        el.designWavelengthNm ?? FRAUNHOFER.d,
        el.order ?? 1
      );
      axialSurfaces.push({ x: el.x, kind: 'zoneplate', power });
    } else if (el.type === 'lens') {
      const t = Math.max(0.8, el.thickness ?? 6);
      const xv1 = el.x - t * 0.5;
      const xv2 = el.x + t * 0.5;
      const tempC = el.temperatureC ?? 20;
      const nGlass = refractiveIndex(el.glass, wavelengthNm, tempC, el.dn ?? 0);
      minApertureDiam = Math.min(minApertureDiam, el.diameter || minApertureDiam);
      axialSurfaces.push({ x: xv1, r: el.r1 || 0, n1: 1.0, n2: nGlass });
      axialSurfaces.push({ x: xv2, r: el.r2 || 0, n1: nGlass, n2: 1.0 });
    } else if (el.type === 'doublet') {
      const t1 = Math.max(0.8, el.t1 ?? 6);
      const t2 = Math.max(0.8, el.t2 ?? 3.5);
      const totalT = t1 + t2;
      const xv1 = el.x - totalT * 0.5;
      const xv2 = xv1 + t1;
      const xv3 = xv2 + t2;
      const tempC = el.temperatureC ?? 20;
      const n1 = refractiveIndex(el.glass1, wavelengthNm, tempC, el.dn1 ?? el.dn ?? 0);
      const n2 = refractiveIndex(el.glass2, wavelengthNm, tempC, el.dn2 ?? 0);
      minApertureDiam = Math.min(minApertureDiam, el.diameter || minApertureDiam);
      axialSurfaces.push({ x: xv1, r: el.r1 || 0, n1: 1.0, n2: n1 });
      axialSurfaces.push({ x: xv2, r: el.r2 || 0, n1: n1, n2: n2 });
      axialSurfaces.push({ x: xv3, r: el.r3 || 0, n1: n2, n2: 1.0 });
    }
  }

  if (axialSurfaces.length === 0) {
    return {
      valid: false,
      hasPrism,
      hasGrating,
      hasGrinMirage,
      efl: NaN,
      bfl: NaN,
      focalX: NaN,
      fNumber: NaN,
      entrancePupil: minApertureDiam,
      power: 0,
      matrix: [1, 0, 0, 1],
    };
  }

  axialSurfaces.sort((a, b) => a.x - b.x);

  // Multiply M = M_last * ... * M_1
  let A = 1, B = 0, C = 0, D = 1;
  const mul = (mA, mB, mC, mD) => {
    const nA = mA * A + mB * C;
    const nB = mA * B + mB * D;
    const nC = mC * A + mD * C;
    const nD = mC * B + mD * D;
    A = nA; B = nB; C = nC; D = nD;
  };

  for (let i = 0; i < axialSurfaces.length; i++) {
    const s = axialSurfaces[i];
    if (i > 0) {
      const prevEnd = axialSurfaces[i - 1].xEnd ?? axialSurfaces[i - 1].x;
      const d = Math.max(0, s.x - prevEnd);
      // Translation matrix [[1, d], [0, 1]]
      mul(1, d, 0, 1);
    }
    if (s.kind === 'grin') {
      mul(s.A, s.B, s.C, s.D);
    } else if (s.kind === 'zoneplate') {
      // Thin diffractive phase lens matrix [[1, 0], [-Phi(lambda), 1]]
      mul(1, 0, -s.power, 1);
    } else {
      // Refraction matrix at spherical vertex of radius R
      const c = (!s.r || !Number.isFinite(s.r) || Math.abs(s.r) >= 1e5) ? 0 : 1 / s.r;
      const p = -((s.n2 - s.n1) / s.n2) * c;
      const ratio = s.n1 / s.n2;
      mul(1, 0, p, ratio);
    }
  }

  const lastSurf = axialSurfaces[axialSurfaces.length - 1];
  const lastX = lastSurf.xEnd ?? lastSurf.x;
  const power = -C;
  const valid = Math.abs(C) > 1e-6 && Number.isFinite(C);
  const efl = valid ? -1 / C : Infinity;
  const bfl = valid ? -A / C : Infinity;
  const focalX = valid ? lastX + bfl : NaN;
  const entrancePupil = Math.max(1, minApertureDiam);
  const fNumber = valid && Number.isFinite(efl) ? Math.abs(efl) / entrancePupil : NaN;

  return {
    valid,
    hasPrism,
    hasGrating,
    hasGrinMirage,
    efl,
    bfl,
    focalX,
    fNumber,
    entrancePupil,
    power,
    lastVertexX: lastX,
    matrix: [A, B, C, D],
  };
}

/**
 * Compute full live optical diagnostics from traced rays + paraxial system.
 */
export function computeOpticalDiagnostics(elements, traceResult, sensorX, options = {}) {
  const beamHeight = options.beamHeight ?? 30;
  const paraxialD = computeParaxialABCD(elements, FRAUNHOFER.d, beamHeight);

  // Filter primary (non-ghost) sensor hits
  const primaryHits = traceResult.sensorHits.filter((h) => !h.isGhost && Number.isFinite(h.y) && Number.isFinite(h.slope));
  const allHits = traceResult.sensorHits.filter((h) => Number.isFinite(h.y));

  // Analytical best-focus x (minimizing variance of y(x) = y0 + slope*(x - sensorX))
  let bestFocusX = Number.isFinite(paraxialD.focalX) ? paraxialD.focalX : sensorX;
  let centroidY = 0;
  let rmsRadiusMm = 0;
  let geoRadiusMm = 0;

  if (primaryHits.length >= 2) {
    let sumW = 0;
    let sumY = 0;
    let sumM = 0;
    for (const h of primaryHits) {
      const w = Math.max(0.01, h.intensity);
      sumW += w;
      sumY += w * h.y;
      sumM += w * h.slope;
    }
    const meanY = sumY / sumW;
    const meanM = sumM / sumW;
    centroidY = meanY;

    let sumY2 = 0;
    let numBest = 0;
    let denBest = 0;
    let maxDev = 0;

    for (const h of primaryHits) {
      const w = Math.max(0.01, h.intensity);
      const dy = h.y - meanY;
      const dm = h.slope - meanM;
      sumY2 += w * dy * dy;
      numBest += w * dy * dm;
      denBest += w * dm * dm;
      if (Math.abs(dy) > maxDev) maxDev = Math.abs(dy);
    }

    rmsRadiusMm = Math.sqrt(sumY2 / sumW);
    geoRadiusMm = maxDev;

    if (denBest > 1e-7) {
      const dxOpt = -numBest / denBest;
      // Keep bestFocusX within reasonable bench bounds
      if (Number.isFinite(dxOpt) && Math.abs(dxOpt) < 260) {
        bestFocusX = sensorX + dxOpt;
      }
    }
  } else if (primaryHits.length === 1) {
    centroidY = primaryHits[0].y;
  }

  const defocusMm = sensorX - bestFocusX;

  // Compute Longitudinal Chromatic Aberration (LCA) across spectrum
  const lcaWavelengths = [420, 450, 486.1, 520, 550, 587.6, 620, 656.3, 680];
  const lcaCurve = [];
  const refFocusX = Number.isFinite(paraxialD.focalX) ? paraxialD.focalX : bestFocusX;

  // Also compute real traced per-wavelength focus from sensor hits
  const hitsByBand = new Map();
  for (const h of primaryHits) {
    const key = Math.round(h.wavelength);
    if (!hitsByBand.has(key)) hitsByBand.set(key, []);
    hitsByBand.get(key).push(h);
  }

  for (const wl of lcaWavelengths) {
    const p = computeParaxialABCD(elements, wl, beamHeight);
    let shiftMm = 0;
    if (p.valid && Number.isFinite(p.focalX) && Number.isFinite(paraxialD.focalX)) {
      shiftMm = p.focalX - paraxialD.focalX;
    } else {
      // Fallback: estimate chromatic shift from traced rays near this wavelength
      let nearestKey = null;
      let nearestDiff = Infinity;
      for (const k of hitsByBand.keys()) {
        if (Math.abs(k - wl) < nearestDiff) {
          nearestDiff = Math.abs(k - wl);
          nearestKey = k;
        }
      }
      if (nearestKey !== null) {
        const bh = hitsByBand.get(nearestKey);
        if (bh.length >= 2) {
          let sw = 0, sy = 0, sm = 0;
          for (const h of bh) { sw += h.intensity; sy += h.intensity * h.y; sm += h.intensity * h.slope; }
          const my = sy / sw, mm = sm / sw;
          let num = 0, den = 0;
          for (const h of bh) {
            num += h.intensity * (h.y - my) * (h.slope - mm);
            den += h.intensity * (h.slope - mm) * (h.slope - mm);
          }
          if (den > 1e-7) {
            shiftMm = (sensorX - num / den) - refFocusX;
          }
        }
      }
    }
    lcaCurve.push({
      wavelength: wl,
      shiftMm: Number.isFinite(shiftMm) ? Math.max(-25, Math.min(25, shiftMm)) : 0,
      css: wavelengthToRGB(wl).css,
    });
  }

  // F-line (486.1nm) vs C-line (656.3nm) LCA span
  const lcaF = lcaCurve.find((c) => Math.abs(c.wavelength - 486.1) < 1);
  const lcaC = lcaCurve.find((c) => Math.abs(c.wavelength - 656.3) < 1);
  const lcaSpanMm = (lcaF && lcaC) ? (lcaC.shiftMm - lcaF.shiftMm) : 0;

  // Polychromatic MTF curve from 0 to 100 lp/mm
  const fNumSafe = Number.isFinite(paraxialD.fNumber) && paraxialD.fNumber > 0.4
    ? Math.min(32, paraxialD.fNumber)
    : 2.8;
  // Diffraction cutoff frequency nu_c = 1 / (lambda_mm * f/#), lambda = 0.00055 mm
  const nuCutoff = 1 / (0.00055 * fNumSafe);

  const mtfCurve = [];
  let mtf50 = 0;
  let mtf30Val = 0;
  let foundMtf50 = false;

  // Scale raw bench meridional spread to 35mm sensor spatial frequency scale
  const geoScale = 0.08;

  for (let freq = 0; freq <= 100; freq += 2) {
    // Physical diffraction-limited MTF
    const ratio = freq / nuCutoff;
    const diffMtf = ratio >= 1
      ? 0
      : (2 / Math.PI) * (Math.acos(ratio) - ratio * Math.sqrt(Math.max(0, 1 - ratio * ratio)));

    // Geometric OTF magnitude from actual traced sensor ray positions
    let geoMtf = 1.0;
    if (primaryHits.length >= 2 && freq > 0) {
      let re = 0, im = 0, sw = 0;
      const twoPiF = 2 * Math.PI * freq * geoScale;
      for (const h of primaryHits) {
        const w = Math.max(0.01, h.intensity);
        const phase = twoPiF * (h.y - centroidY);
        re += w * Math.cos(phase);
        im += w * Math.sin(phase);
        sw += w;
      }
      geoMtf = sw > 0 ? Math.hypot(re, im) / sw : 0;
      // Add slight Gaussian smoothing for continuous pupil integration
      const rmsEnv = Math.exp(-2 * Math.PI * Math.PI * freq * freq * (rmsRadiusMm * geoScale * 0.28) ** 2);
      geoMtf = 0.6 * geoMtf + 0.4 * rmsEnv;
    } else if (primaryHits.length < 2) {
      geoMtf = freq === 0 ? 1 : Math.exp(-freq * 0.06);
    }

    // Veiling glare from uncoated reflections reduces contrast slightly across all frequencies
    const glarePenalty = Math.max(0.75, 1 - (traceResult.stats.ghostEnergyRatio || 0) * 0.45);
    const totalMtf = freq === 0 ? 1.0 : Math.max(0, Math.min(diffMtf, geoMtf * diffMtf * glarePenalty));

    mtfCurve.push({ freq, mtf: totalMtf, diffMtf });

    if (freq === 30) mtf30Val = totalMtf;
    if (!foundMtf50 && totalMtf <= 0.5 && freq > 0) {
      const prev = mtfCurve[mtfCurve.length - 2];
      const frac = prev.mtf > totalMtf ? (prev.mtf - 0.5) / (prev.mtf - totalMtf) : 0;
      mtf50 = prev.freq + frac * 2;
      foundMtf50 = true;
    }
  }
  if (!foundMtf50 && mtfCurve.length > 0 && mtfCurve[mtfCurve.length - 1].mtf > 0.5) {
    mtf50 = 100;
  }

  // Per-channel RGB spot spread for real-time Virtual Camera Bokeh PSF
  const channelRadius = (minW, maxW) => {
    const ch = primaryHits.filter((h) => h.wavelength >= minW && h.wavelength <= maxW);
    if (ch.length < 2) return rmsRadiusMm;
    let sw = 0, sy = 0;
    for (const h of ch) { sw += h.intensity; sy += h.intensity * h.y; }
    const mean = sy / sw;
    let s2 = 0;
    for (const h of ch) { const d = h.y - mean; s2 += h.intensity * d * d; }
    return Math.sqrt(s2 / sw);
  };

  const rRadMm = channelRadius(590, 720);
  const gRadMm = channelRadius(500, 590);
  const bRadMm = channelRadius(380, 500);

  // Measure spherical aberration edge-ring tendency (ratio of geo max to RMS)
  const sphericalRatio = rmsRadiusMm > 1e-4 ? Math.min(2.5, geoRadiusMm / rmsRadiusMm) : 1.0;

  // Detect aperture blade count from system
  const apertureEl = elements.find((e) => e.type === 'aperture' && e.enabled !== false);
  const blades = options.apertureBlades ?? apertureEl?.blades ?? 9;

  // Detect anamorphic / Petzval characteristics from preset hints or element properties
  const anamorphicSqueeze = options.anamorphicSqueeze ?? 1.0;
  const hasCyanCoating = elements.some((e) => e.enabled !== false && e.coating === 'anamorphic_cyan');
  const hasAmberCoating = elements.some((e) => e.enabled !== false && e.coating === 'anamorphic_amber');
  const petzvalSwirl = options.petzvalSwirl ?? (Math.abs(sphericalRatio - 1.4) * 0.45);

  return {
    paraxial: paraxialD,
    sensorX,
    bestFocusX,
    defocusMm,
    centroidY,
    rmsRadiusMm,
    rmsRadiusUm: rmsRadiusMm * 1000,
    geoRadiusMm,
    lcaCurve,
    lcaSpanMm,
    mtfCurve,
    mtf50,
    mtf30: mtf30Val,
    transmissionPct: traceResult.stats.transmissionPct,
    ghostEnergyRatio: traceResult.stats.ghostEnergyRatio,
    primaryHits,
    allHits,
    psf: {
      rRadMm,
      gRadMm,
      bRadMm,
      rmsRadiusMm,
      chromaticDeltaMm: Math.abs(rRadMm - bRadMm) + Math.abs(lcaSpanMm) * 0.28,
      ringWeight: Math.max(0.15, Math.min(0.95, (sphericalRatio - 0.9) * 0.55 + (Math.abs(defocusMm) > 2 ? 0.25 : 0))),
      blades: Math.max(5, Math.min(13, Math.round(blades))),
      anamorphicSqueeze,
      hasCyanCoating,
      hasAmberCoating,
      petzvalSwirl: Math.max(0, Math.min(1, petzvalSwirl)),
      veilingGlare: Math.min(0.65, (traceResult.stats.ghostEnergyRatio || 0) * 1.45),
      hasPrism: paraxialD.hasPrism,
    },
  };
}

/**
 * Draw a polygonal bokeh disc (5 to 13 blades, slightly rounded cat's-eye / anamorphic)
 * with realistic spherical aberration outer ring and red/cyan chromatic aberration rim.
 */
function drawBokehSplat(ctx, x, y, radius, color, psf, nx, ny) {
  const [cr, cg, cb] = color;
  const blades = psf.blades || 9;
  const squeeze = psf.anamorphicSqueeze || 1.0;

  // Corner radial distance for Petzval swirl & cat's-eye mechanical vignetting
  const radial = Math.hypot(nx, ny);
  const swirlAngle = Math.atan2(ny, nx) + Math.PI * 0.5;
  const catEyeScale = 1 - Math.min(0.48, radial * radial * (0.28 + psf.petzvalSwirl * 0.48));

  const rx = Math.max(1.2, radius / squeeze);
  const ry = Math.max(1.2, radius);

  // Subtle chromatic edge halo (red/cyan longitudinal chromatic fringing)
  const fringe = Math.min(3.5, psf.chromaticDeltaMm * 0.65);

  const tracePolygon = (rX, rY, scaleMult = 1) => {
    ctx.beginPath();
    const steps = blades;
    const cornerRound = 0.08;
    for (let i = 0; i <= steps; i++) {
      const a0 = (i / steps) * Math.PI * 2 - Math.PI / 2;
      const a1 = ((i + 0.5) / steps) * Math.PI * 2 - Math.PI / 2;
      const p0x = Math.cos(a0) * rX * scaleMult;
      const p0y = Math.sin(a0) * rY * scaleMult;
      const midR = 1 + cornerRound;
      const cpx = Math.cos(a1) * rX * scaleMult * midR;
      const cpy = Math.sin(a1) * rY * scaleMult * midR;
      if (i === 0) ctx.moveTo(p0x, p0y);
      else {
        const prevMidA = ((i - 0.5) / steps) * Math.PI * 2 - Math.PI / 2;
        const pcx = Math.cos(prevMidA) * rX * scaleMult * midR;
        const pcy = Math.sin(prevMidA) * rY * scaleMult * midR;
        ctx.quadraticCurveTo(pcx, pcy, p0x, p0y);
      }
      if (i === steps) break;
    }
    ctx.closePath();
  };

  ctx.save();
  ctx.translate(x, y);

  // Rotate bokeh disc tangentially for Petzval swirl / cat's-eye corners
  if (radial > 0.12 && squeeze <= 1.05) {
    ctx.rotate(swirlAngle);
    ctx.scale(1, catEyeScale);
  } else if (radial > 0.15) {
    ctx.scale(1, Math.max(0.75, catEyeScale));
  }

  // 1. Chromatic aberration RGB channel offset fringes (visible when LCA > 0.3mm or defocused)
  if (fringe > 0.25 && radius > 2.4) {
    // Outer red/warm ring or cyan/violet ring depending on defocus sign
    const outerIsCyan = psf.bRadMm > psf.rRadMm;
    ctx.lineWidth = Math.max(1.1, Math.min(2.6, fringe * 0.9));
    tracePolygon(rx + fringe * 0.55, ry + fringe * 0.55, 1.0);
    ctx.strokeStyle = outerIsCyan
      ? `rgba(60, 215, 255, ${Math.min(0.55, 0.22 + fringe * 0.1)})`
      : `rgba(255, 85, 70, ${Math.min(0.55, 0.22 + fringe * 0.1)})`;
    ctx.stroke();

    tracePolygon(Math.max(0.8, rx - fringe * 0.45), Math.max(0.8, ry - fringe * 0.45), 1.0);
    ctx.strokeStyle = outerIsCyan
      ? `rgba(255, 95, 75, ${Math.min(0.45, 0.18 + fringe * 0.08)})`
      : `rgba(70, 225, 255, ${Math.min(0.45, 0.18 + fringe * 0.08)})`;
    ctx.stroke();
  }

  // 2. Main aperture-clipped bokeh disc with spherical aberration radial profile
  const maxR = Math.max(rx, ry);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, maxR);
  const energyComp = Math.min(1.0, 3.6 / Math.pow(Math.max(2.2, radius), 0.72));
  const coreAlpha = Math.min(0.92, (0.48 - psf.ringWeight * 0.22) * energyComp + 0.16);
  const rimAlpha = Math.min(0.95, (0.28 + psf.ringWeight * 0.52) * energyComp + 0.12);

  grad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${coreAlpha.toFixed(3)})`);
  grad.addColorStop(0.68, `rgba(${cr}, ${cg}, ${cb}, ${(coreAlpha * 0.85).toFixed(3)})`);
  grad.addColorStop(0.89, `rgba(${Math.min(255, cr + 30)}, ${Math.min(255, cg + 30)}, ${Math.min(255, cb + 30)}, ${rimAlpha.toFixed(3)})`);
  grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);

  tracePolygon(rx, ry, 1.0);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.restore();

  // 3. Anamorphic horizontal streak flare on bright highlights
  if (squeeze > 1.25 && radius > 2.0) {
    const streakW = Math.min(180, 48 + radius * 4.5);
    const streakH = Math.max(1.4, 3.2 - Math.min(1.6, radius * 0.06));
    const flareCol = psf.hasAmberCoating && !psf.hasCyanCoating
      ? [255, 175, 75]
      : [70, 210, 255];
    const sGrad = ctx.createLinearGradient(x - streakW, y, x + streakW, y);
    sGrad.addColorStop(0, `rgba(${flareCol[0]}, ${flareCol[1]}, ${flareCol[2]}, 0)`);
    sGrad.addColorStop(0.32, `rgba(${flareCol[0]}, ${flareCol[1]}, ${flareCol[2]}, 0.16)`);
    sGrad.addColorStop(0.5, `rgba(230, 248, 255, 0.52)`);
    sGrad.addColorStop(0.68, `rgba(${flareCol[0]}, ${flareCol[1]}, ${flareCol[2]}, 0.16)`);
    sGrad.addColorStop(1, `rgba(${flareCol[0]}, ${flareCol[1]}, ${flareCol[2]}, 0)`);
    ctx.fillStyle = sGrad;
    ctx.fillRect(x - streakW, y - streakH * 0.5, streakW * 2, streakH);
  }
}

// Deterministic procedural scene point tables (so preview never flickers on re-render)
const NIGHT_CITY_LIGHTS = [
  // Skyline neon & tower beacons
  { x: 0.12, y: 0.24, r: 1.05, c: [255, 185, 95], depth: 0.9 },
  { x: 0.21, y: 0.34, r: 0.95, c: [85, 225, 255], depth: 1.0 },
  { x: 0.29, y: 0.19, r: 1.25, c: [255, 110, 145], depth: 0.85 },
  { x: 0.39, y: 0.28, r: 1.15, c: [255, 215, 125], depth: 0.95 },
  { x: 0.50, y: 0.22, r: 1.35, c: [115, 240, 255], depth: 0.8 },
  { x: 0.61, y: 0.30, r: 1.1, c: [255, 140, 85], depth: 1.0 },
  { x: 0.72, y: 0.20, r: 1.2, c: [185, 130, 255], depth: 0.9 },
  { x: 0.83, y: 0.27, r: 1.05, c: [255, 200, 110], depth: 0.95 },
  { x: 0.91, y: 0.36, r: 0.95, c: [80, 235, 210], depth: 1.0 },
  // Midground street bokeh orbs & signage
  { x: 0.08, y: 0.55, r: 1.3, c: [255, 125, 80], depth: 1.1 },
  { x: 0.18, y: 0.62, r: 1.45, c: [255, 210, 120], depth: 1.2 },
  { x: 0.27, y: 0.52, r: 1.0, c: [95, 215, 255], depth: 0.9 },
  { x: 0.36, y: 0.66, r: 1.5, c: [255, 90, 125], depth: 1.15 },
  { x: 0.46, y: 0.54, r: 1.35, c: [255, 230, 165], depth: 1.0 },
  { x: 0.56, y: 0.63, r: 1.4, c: [85, 235, 255], depth: 1.15 },
  { x: 0.66, y: 0.50, r: 1.15, c: [255, 170, 90], depth: 0.95 },
  { x: 0.76, y: 0.65, r: 1.45, c: [255, 105, 150], depth: 1.2 },
  { x: 0.86, y: 0.56, r: 1.25, c: [120, 245, 215], depth: 1.05 },
  { x: 0.93, y: 0.69, r: 1.15, c: [255, 195, 105], depth: 1.1 },
  // Foreground wet-asphalt reflections & headlights
  { x: 0.14, y: 0.82, r: 1.2, c: [255, 235, 185], depth: 1.25 },
  { x: 0.31, y: 0.85, r: 1.35, c: [255, 95, 85], depth: 1.3 },
  { x: 0.49, y: 0.80, r: 1.4, c: [110, 230, 255], depth: 1.2 },
  { x: 0.68, y: 0.84, r: 1.3, c: [255, 200, 115], depth: 1.25 },
  { x: 0.84, y: 0.82, r: 1.2, c: [255, 110, 155], depth: 1.2 },
];

const STARFIELD_STARS = [
  { x: 0.50, y: 0.48, r: 1.55, c: [210, 235, 255] }, // Bright Vega-class A0 star
  { x: 0.24, y: 0.30, r: 1.35, c: [255, 175, 110] }, // Betelgeuse red-orange giant
  { x: 0.76, y: 0.34, r: 1.4, c: [145, 205, 255] },  // Rigel blue supergiant
  { x: 0.35, y: 0.72, r: 1.2, c: [255, 235, 175] },  // Capella yellow giant
  { x: 0.70, y: 0.74, r: 1.25, c: [195, 225, 255] },
  { x: 0.13, y: 0.60, r: 1.0, c: [170, 215, 255] },
  { x: 0.88, y: 0.56, r: 1.05, c: [255, 195, 140] },
  { x: 0.18, y: 0.18, r: 0.85, c: [220, 235, 255] },
  { x: 0.43, y: 0.21, r: 0.9, c: [255, 240, 210] },
  { x: 0.62, y: 0.18, r: 0.95, c: [155, 210, 255] },
  { x: 0.84, y: 0.20, r: 0.85, c: [255, 165, 125] },
  { x: 0.12, y: 0.84, r: 0.9, c: [185, 225, 255] },
  { x: 0.56, y: 0.85, r: 0.95, c: [255, 220, 170] },
  { x: 0.88, y: 0.83, r: 0.9, c: [165, 215, 255] },
  { x: 0.32, y: 0.48, r: 0.75, c: [230, 240, 255] },
  { x: 0.66, y: 0.51, r: 0.8, c: [255, 215, 180] },
];

/**
 * Render the Live Virtual Camera Sensor & Bokeh Preview widget.
 */
export function renderVirtualBokehPreview(canvas, diagnostics, options = {}) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 280;
  const h = canvas.clientHeight || 170;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);

  const scene = options.scene || 'night-city';
  const psf = diagnostics.psf;

  // Map actual physical RMS spot radius (mm) + defocus into vivid perceptual bokeh disc radius (px)
  // Keep a small graceful bokeh minimum on background city lights even near focus so depth feels alive!
  const rawBlurPx = Math.min(26, Math.max(1.4, diagnostics.rmsRadiusMm * 3.1));

  // Background atmosphere
  if (scene === 'night-city') {
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#070a14');
    bg.addColorStop(0.58, '#0c1324');
    bg.addColorStop(1, '#080b12');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle city building silhouettes (blurred proportionally to PSF)
    ctx.save();
    ctx.fillStyle = 'rgba(18, 28, 48, 0.72)';
    const buildings = [
      [0.04, 0.32, 0.11], [0.16, 0.24, 0.10], [0.27, 0.15, 0.12],
      [0.41, 0.20, 0.14], [0.57, 0.26, 0.11], [0.69, 0.17, 0.13], [0.83, 0.28, 0.14],
    ];
    for (const [bx, by, bw] of buildings) {
      ctx.fillRect(bx * w, by * h, bw * w, h * (0.72 - by));
    }
    ctx.restore();

    // Horizon reflection sheen
    const roadGrad = ctx.createLinearGradient(0, h * 0.72, 0, h);
    roadGrad.addColorStop(0, 'rgba(35, 55, 92, 0.28)');
    roadGrad.addColorStop(1, 'rgba(8, 12, 20, 0.95)');
    ctx.fillStyle = roadGrad;
    ctx.fillRect(0, h * 0.72, w, h * 0.28);

    // Splat luminous lights with real spectral PSF + aperture blades
    // Fast cinema aperture (low f/#) creates lush shallow-DOF background bokeh orbs even when subject plane is in focus!
    const fNumBokeh = Number.isFinite(diagnostics.paraxial.fNumber) ? Math.max(1.0, diagnostics.paraxial.fNumber) : 2.0;
    const shallowDofBoost = Math.min(2.2, 3.2 / fNumBokeh);
    ctx.globalCompositeOperation = 'lighter';
    for (const pt of NIGHT_CITY_LIGHTS) {
      const px = pt.x * w;
      const py = pt.y * h;
      const nx = (pt.x - 0.5) * 2;
      const ny = (pt.y - 0.5) * 2;
      // Depth parallax: distant skyline & foreground lights bloom into rich polygonal bokeh discs
      const depthFactor = (Math.abs(pt.depth - 0.92) * 24 + 2.4) * shallowDofBoost;
      const r = Math.min(24, Math.max(2.8, (rawBlurPx * 0.92 + depthFactor) * pt.r));
      drawBokehSplat(ctx, px, py, r, pt.c, psf, nx, ny);
    }

    // If prism dispersion is present, overlay a subtle live spectral caustic prism rainbow across sensor!
    if (psf.hasPrism && diagnostics.primaryHits.length > 0) {
      const stripGrad = ctx.createLinearGradient(w * 0.12, h * 0.45, w * 0.88, h * 0.55);
      stripGrad.addColorStop(0, 'rgba(130, 80, 255, 0.22)');
      stripGrad.addColorStop(0.25, 'rgba(60, 175, 255, 0.28)');
      stripGrad.addColorStop(0.5, 'rgba(90, 255, 165, 0.26)');
      stripGrad.addColorStop(0.75, 'rgba(255, 215, 70, 0.26)');
      stripGrad.addColorStop(1, 'rgba(255, 75, 65, 0.22)');
      ctx.fillStyle = stripGrad;
      ctx.fillRect(0, h * 0.36, w, h * 0.28);
    }
    ctx.globalCompositeOperation = 'source-over';
  } else if (scene === 'starfield') {
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 5, w * 0.5, h * 0.5, w * 0.75);
    bg.addColorStop(0, '#0d1428');
    bg.addColorStop(0.6, '#060913');
    bg.addColorStop(1, '#03050a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle emission nebula wash
    const neb = ctx.createRadialGradient(w * 0.36, h * 0.42, 4, w * 0.36, h * 0.42, w * 0.35);
    neb.addColorStop(0, 'rgba(90, 120, 255, 0.12)');
    neb.addColorStop(0.5, 'rgba(180, 75, 160, 0.06)');
    neb.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = neb;
    ctx.fillRect(0, 0, w, h);

    ctx.globalCompositeOperation = 'lighter';
    for (const st of STARFIELD_STARS) {
      const px = st.x * w;
      const py = st.y * h;
      const nx = (st.x - 0.5) * 2;
      const ny = (st.y - 0.5) * 2;
      const r = Math.max(1.5, rawBlurPx * 0.92 * st.r);
      drawBokehSplat(ctx, px, py, r, st.c, psf, nx, ny);
    }
    ctx.globalCompositeOperation = 'source-over';
  } else {
    // Resolution & Chromatic Aberration Test Chart (USAF-style bars + Siemens star)
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, w, h);

    const blurPx = Math.min(8, diagnostics.rmsRadiusMm * 0.95);
    const caShift = Math.min(4.5, psf.chromaticDeltaMm * 0.95);

    const drawTargetLayer = (color, dx, alpha) => {
      ctx.save();
      ctx.translate(dx, 0);
      if (blurPx > 0.45 && typeof ctx.filter === 'string') {
        ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;

      // Center Siemens star
      const cx = w * 0.5, cy = h * 0.5, rad = Math.min(w, h) * 0.34;
      const spokes = 16;
      for (let i = 0; i < spokes; i++) {
        const a0 = (i / spokes) * Math.PI * 2;
        const a1 = ((i + 0.5) / spokes) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, rad, a0, a1);
        ctx.closePath();
        ctx.fill();
      }

      // Left & right USAF bar triplets (increasing spatial frequencies)
      const groups = [
        { x: 16, y: 20, bw: 5.5, bh: 28 },
        { x: 16, y: 60, bw: 3.5, bh: 24 },
        { x: 16, y: 96, bw: 2.0, bh: 20 },
        { x: 16, y: 126, bw: 1.2, bh: 16 },
      ];
      for (const g of groups) {
        for (let b = 0; b < 3; b++) {
          ctx.fillRect(g.x + b * g.bw * 2, g.y, g.bw, g.bh);
          ctx.fillRect(w - g.x - g.bh, g.y + b * g.bw * 2, g.bh, g.bw);
        }
      }
      ctx.restore();
    };

    ctx.globalCompositeOperation = 'lighter';
    drawTargetLayer('rgb(255, 70, 60)', -caShift, 0.85);
    drawTargetLayer('rgb(70, 255, 110)', 0, 0.9);
    drawTargetLayer('rgb(65, 155, 255)', caShift, 0.85);
    ctx.globalCompositeOperation = 'source-over';
  }

  // Fresnel veiling glare haze (visibly drops when MgF2 AR coating is toggled ON!)
  if (psf.veilingGlare > 0.02) {
    const glareGrad = ctx.createRadialGradient(w * 0.5, h * 0.5, 4, w * 0.5, h * 0.5, w * 0.65);
    const ga = Math.min(0.32, psf.veilingGlare * 0.42);
    glareGrad.addColorStop(0, `rgba(185, 205, 235, ${ga.toFixed(3)})`);
    glareGrad.addColorStop(1, `rgba(120, 145, 185, ${(ga * 0.25).toFixed(3)})`);
    ctx.fillStyle = glareGrad;
    ctx.fillRect(0, 0, w, h);
  }

  // Subtle camera viewfinder corner brackets & live PSF badge
  ctx.strokeStyle = 'rgba(180, 208, 245, 0.32)';
  ctx.lineWidth = 1;
  const m = 8, len = 10;
  ctx.beginPath();
  ctx.moveTo(m, m + len); ctx.lineTo(m, m); ctx.lineTo(m + len, m);
  ctx.moveTo(w - m - len, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + len);
  ctx.moveTo(m, h - m - len); ctx.lineTo(m, h - m); ctx.lineTo(m + len, h - m);
  ctx.moveTo(w - m - len, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - len);
  ctx.stroke();

  // Bottom HUD bar inside sensor preview
  ctx.fillStyle = 'rgba(7, 10, 18, 0.68)';
  ctx.fillRect(0, h - 20, w, 20);
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#a8c2e0';
  const focusLabel = Math.abs(diagnostics.defocusMm) < 0.8
    ? 'IN FOCUS'
    : `Δf ${diagnostics.defocusMm >= 0 ? '+' : ''}${diagnostics.defocusMm.toFixed(1)}mm`;
  const bladeStr = `${psf.blades}-BLADE${psf.anamorphicSqueeze > 1.1 ? ' · 2× ANAMORPHIC' : ''}`;
  ctx.fillText(bladeStr, 8, h - 6);
  ctx.textAlign = 'right';
  ctx.fillStyle = Math.abs(diagnostics.defocusMm) < 0.8 ? '#5ef2b6' : '#f7c56e';
  ctx.fillText(focusLabel, w - 8, h - 6);

  ctx.restore();
}

/**
 * Draw a single 2D polychromatic 3D skew-ray spot plot inside a sub-rectangle.
 */
function drawSpotPanel(ctx, x0, y0, w, h, spot, fNum, options = {}) {
  const cx = x0 + w * 0.5;
  const cy = y0 + h * 0.52;
  const plotR = Math.min(w, h) * (options.compact ? 0.34 : 0.37);

  // Crosshair & reference rings
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - plotR - 5, cy); ctx.lineTo(cx + plotR + 5, cy);
  ctx.moveTo(cx, cy - plotR - 5); ctx.lineTo(cx, cy + plotR + 5);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, plotR, 0, Math.PI * 2);
  ctx.arc(cx, cy, plotR * 0.5, 0, Math.PI * 2);
  ctx.stroke();

  const geoR = spot ? spot.geoRadiusMm : 0;
  const rmsR = spot ? spot.rmsRadiusMm : 0;
  const scaleMaxMm = options.scaleMaxMm || Math.max(0.25, geoR * 1.18, rmsR * 2.2);

  // Airy disk reference circle
  const airyMm = 1.22 * 0.000587 * fNum * 12;
  const airyPx = Math.max(2.5, Math.min(plotR, (airyMm / scaleMaxMm) * plotR));
  ctx.save();
  ctx.setLineDash([3, 2]);
  ctx.strokeStyle = 'rgba(110, 235, 195, 0.45)';
  ctx.beginPath();
  ctx.arc(cx, cy, airyPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Plot true 2D 3D-traced skew-ray scatter (sagittal z -> horizontal, tangential y -> vertical)
  const hits = spot?.hits || [];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const dotR = options.compact ? 1.25 : 1.5;
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const dz = hit.dz ?? (hit.z - (spot.centroidZ || 0));
    const dy = hit.dy ?? (hit.y - (spot.centroidY || 0));
    const sx = cx + (dz / scaleMaxMm) * plotR;
    const sy = cy - (dy / scaleMaxMm) * plotR; // +y tangential UP
    if (Math.hypot(sx - cx, sy - cy) > plotR + 4) continue;
    const col = hit.rgb255 || wavelengthToRGB(hit.wavelength).rgb255;
    ctx.fillStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, 0.78)`;
    ctx.beginPath();
    ctx.arc(sx, sy, dotR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Optional Cat's-Eye Entrance Pupil Footprint inset (shows real mechanical vignetting silhouette)
  if (options.showPupilInset && spot?.pupilFootprint?.length) {
    const pr = Math.min(14, w * 0.14);
    const px = x0 + w - pr - 5;
    const py = y0 + pr + 13;
    ctx.save();
    ctx.fillStyle = 'rgba(6, 10, 18, 0.84)';
    ctx.strokeStyle = 'rgba(130, 165, 210, 0.28)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(px, py, pr + 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    for (const fp of spot.pupilFootprint) {
      const fx = px + fp.v * (pr - 1.5);
      const fy = py - fp.u * (pr - 1.5);
      ctx.fillStyle = fp.passed ? 'rgba(94, 242, 200, 0.85)' : 'rgba(255, 107, 122, 0.25)';
      ctx.beginPath();
      ctx.arc(fx, fy, 1.0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Labels & readouts
  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#86a2c4';
  if (options.title) {
    ctx.fillStyle = '#cde2fa';
    ctx.fillText(options.title, x0 + 5, y0 + 11);
  } else {
    ctx.fillText(`±${scaleMaxMm.toFixed(2)}mm`, x0 + 5, y0 + 11);
  }

  if (spot && spot.vignettingFraction > 0.005) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffbe66';
    ctx.fillText(`V${Math.round(spot.vignettingFraction * 100)}%`, x0 + w - 5, y0 + 11);
  } else if (spot && Number.isFinite(spot.fieldAngleDeg)) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#5ef2c8';
    ctx.fillText(`${spot.fieldAngleDeg.toFixed(0)}° 3D`, x0 + w - 5, y0 + 11);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = '#6f89a8';
  if (options.title) {
    ctx.fillText(`±${scaleMaxMm.toFixed(2)}`, x0 + 5, y0 + h - 5);
  } else {
    ctx.fillText('S→ T↑', x0 + 5, y0 + h - 5);
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = '#d3e4f8';
  const rmsText = rmsR < 1.0 ? `${(rmsR * 1000).toFixed(0)}μm` : `${rmsR.toFixed(2)}mm`;
  ctx.fillText(`RMS ${rmsText}`, x0 + w - 5, y0 + h - 5);
}

/**
 * Render true 2D Polychromatic 3D Skew-Ray Spot Diagram at the sensor plane.
 */
export function renderSpotDiagram(canvas, diagnostics, options = {}) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 130;
  const h = canvas.clientHeight || 110;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, w, h);

  const fNum = Number.isFinite(diagnostics.paraxial.fNumber) ? Math.min(22, diagnostics.paraxial.fNumber) : 2.8;
  const spot3d = options.spot || diagnostics.skew3d?.activeSpot;

  if (spot3d && spot3d.hits && spot3d.hits.length > 0) {
    drawSpotPanel(ctx, 0, 0, w, h, spot3d, fNum, {
      compact: false,
      showPupilInset: spot3d.vignettingFraction > 0.02,
    });
    ctx.restore();
    return;
  }

  // Fallback for systems without 3D hits (e.g., beam aimed completely off-sensor)
  const cx = w * 0.5;
  const cy = h * 0.52;
  const plotR = Math.min(w, h) * 0.37;
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - plotR - 5, cy); ctx.lineTo(cx + plotR + 5, cy);
  ctx.moveTo(cx, cy - plotR - 5); ctx.lineTo(cx, cy + plotR + 5);
  ctx.arc(cx, cy, plotR, 0, Math.PI * 2);
  ctx.stroke();

  const scaleMaxMm = Math.max(0.5, diagnostics.geoRadiusMm * 1.25, diagnostics.rmsRadiusMm * 2.2);
  ctx.globalCompositeOperation = 'lighter';
  const hits = diagnostics.primaryHits || [];
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const dy = hit.y - diagnostics.centroidY;
    const sy = cy - (dy / scaleMaxMm) * plotR;
    if (Math.abs(sy - cy) > plotR + 4) continue;
    const col = wavelengthToRGB(hit.wavelength).rgb255;
    ctx.fillStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, 0.72)`;
    ctx.beginPath();
    ctx.arc(cx, sy, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';

  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#86a2c4';
  ctx.fillText(`±${scaleMaxMm.toFixed(2)}mm`, 6, 12);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#d3e4f8';
  ctx.fillText(`RMS ${diagnostics.rmsRadiusMm.toFixed(2)}mm`, w - 6, h - 5);

  ctx.restore();
}

/**
 * Render Multi-Field 3D Skew-Ray Spot Diagram Strip (0°, 7°, 14°) with Cat's-Eye Pupil Insets.
 */
export function renderMultiFieldSpotDiagram(canvas, diagnostics) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 300;
  const h = canvas.clientHeight || 168;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, w, h);

  const skew3d = diagnostics.skew3d;
  const angles = skew3d?.fieldAngles || [0, 7, 14];
  const fNum = Number.isFinite(diagnostics.paraxial.fNumber) ? Math.min(22, diagnostics.paraxial.fNumber) : 2.8;
  const colW = w / angles.length;

  for (let i = 0; i < angles.length; i++) {
    const ang = angles[i];
    const x0 = i * colW;
    if (i > 0) {
      ctx.strokeStyle = 'rgba(130, 165, 210, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x0) + 0.5, 4);
      ctx.lineTo(Math.round(x0) + 0.5, h - 4);
      ctx.stroke();
    }
    const spot = skew3d?.spotsByField?.[ang] || null;
    drawSpotPanel(ctx, x0, 0, colW, h, spot, fNum, {
      compact: true,
      title: `θ=${ang}°`,
      showPupilInset: true,
    });
  }

  ctx.restore();
}

/**
 * Render Field Curvature & Astigmatism (Z_Tangential vs Z_Sagittal vs Petzval Surface)
 * across field angles 0°..14°.
 */
export function renderFieldCurvatureChart(canvas, diagnostics) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 300;
  const h = canvas.clientHeight || 168;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, w, h);

  const fc = diagnostics.skew3d?.fieldCurvature;
  if (!fc || !fc.valid || !fc.points || fc.points.length < 2) {
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#7c96b8';
    ctx.textAlign = 'center';
    ctx.fillText('Afocal / Prism system — no axial T/S focal surface', w * 0.5, h * 0.5);
    ctx.restore();
    return;
  }

  const padL = 30, padR = 12, padT = 22, padB = 22;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const maxField = Math.max(1, fc.maxFieldDeg || 14);

  let maxShift = 1.0;
  for (const pt of fc.points) {
    maxShift = Math.max(
      maxShift,
      Math.abs(pt.shiftT) * 1.18,
      Math.abs(pt.shiftS) * 1.18,
      Math.abs(pt.shiftPetzval) * 1.18
    );
  }
  maxShift = Math.min(45, maxShift);

  const xOf = (shiftMm) => padL + pw * 0.5 + (shiftMm / maxShift) * (pw * 0.46);
  const yOf = (deg) => padT + (1 - deg / maxField) * ph;
  const zeroX = xOf(0);

  // Grid lines
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.12)';
  ctx.lineWidth = 1;
  for (const deg of [0, 3.5, 7, 10.5, 14]) {
    if (deg > maxField + 0.1) continue;
    const y = yOf(deg);
    ctx.beginPath();
    ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y);
    ctx.stroke();
  }
  for (const frac of [-0.5, 0, 0.5]) {
    const x = zeroX + frac * pw * 0.92;
    ctx.strokeStyle = frac === 0 ? 'rgba(130, 165, 210, 0.28)' : 'rgba(130, 165, 210, 0.1)';
    ctx.beginPath();
    ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph);
    ctx.stroke();
  }

  // Shaded astigmatic zone between Z_T and Z_S
  ctx.beginPath();
  for (let i = 0; i < fc.points.length; i++) {
    const pt = fc.points[i];
    const x = xOf(pt.shiftT);
    const y = yOf(pt.fieldAngleDeg);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let i = fc.points.length - 1; i >= 0; i--) {
    const pt = fc.points[i];
    ctx.lineTo(xOf(pt.shiftS), yOf(pt.fieldAngleDeg));
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(94, 242, 200, 0.10)';
  ctx.fill();

  // Petzval Surface (dotted blue-violet)
  ctx.save();
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  for (let i = 0; i < fc.points.length; i++) {
    const pt = fc.points[i];
    const x = xOf(pt.shiftPetzval);
    const y = yOf(pt.fieldAngleDeg);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = 'rgba(148, 174, 255, 0.72)';
  ctx.lineWidth = 1.3;
  ctx.stroke();
  ctx.restore();

  // Sagittal Surface Z_S(θ) (dashed amber)
  ctx.save();
  ctx.setLineDash([5, 3]);
  ctx.beginPath();
  for (let i = 0; i < fc.points.length; i++) {
    const pt = fc.points[i];
    const x = xOf(pt.shiftS);
    const y = yOf(pt.fieldAngleDeg);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#ffbe66';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();

  // Tangential Surface Z_T(θ) (solid cyan)
  ctx.beginPath();
  for (let i = 0; i < fc.points.length; i++) {
    const pt = fc.points[i];
    const x = xOf(pt.shiftT);
    const y = yOf(pt.fieldAngleDeg);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#5ef2c8';
  ctx.lineWidth = 1.9;
  ctx.stroke();

  // Data point markers
  for (const pt of fc.points) {
    const y = yOf(pt.fieldAngleDeg);
    ctx.fillStyle = '#5ef2c8';
    ctx.beginPath();
    ctx.arc(xOf(pt.shiftT), y, 2.0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffbe66';
    ctx.beginPath();
    ctx.arc(xOf(pt.shiftS), y, 2.0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Axis labels
  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#86a2c4';
  ctx.fillText(`${maxField.toFixed(0)}°`, padL - 4, padT + 4);
  ctx.fillText(`${(maxField * 0.5).toFixed(0)}°`, padL - 4, padT + ph * 0.5 + 3);
  ctx.fillText('0°', padL - 4, padT + ph + 3);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#6f89a8';
  ctx.fillText(`-${maxShift.toFixed(1)}mm`, padL + 16, h - 6);
  ctx.fillText('0 (F₀)', zeroX, h - 6);
  ctx.fillText(`+${maxShift.toFixed(1)}mm`, padL + pw - 16, h - 6);

  // Top legend & astigmatism readout
  ctx.textAlign = 'left';
  ctx.fillStyle = '#5ef2c8';
  ctx.fillText('━ T', 8, 13);
  ctx.fillStyle = '#ffbe66';
  ctx.fillText('┅ S', 36, 13);
  ctx.fillStyle = '#94aeff';
  ctx.fillText('· Pz', 64, 13);

  ctx.textAlign = 'right';
  ctx.fillStyle = fc.maxAstigmatismMm < 1.5 ? '#5ef2b6' : '#ffbe66';
  ctx.fillText(`max |T−S| ${fc.maxAstigmatismMm.toFixed(2)}mm`, w - 8, 13);

  ctx.restore();
}

/**
 * Render Longitudinal Chromatic Aberration (LCA) plot: Δf (mm) vs Wavelength (420–680nm).
 */
export function renderLCAChart(canvas, diagnostics) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 130;
  const h = canvas.clientHeight || 110;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, w, h);

  const padL = 24, padR = 8, padT = 16, padB = 18;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const curve = diagnostics.lcaCurve || [];
  let maxAbs = 1.0;
  for (const pt of curve) maxAbs = Math.max(maxAbs, Math.abs(pt.shiftMm) * 1.25);

  // Zero-shift vertical reference line
  const zeroX = padL + pw * 0.5;
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(zeroX, padT); ctx.lineTo(zeroX, padT + ph);
  ctx.stroke();

  // Horizontal grid lines (486F, 588d, 656C)
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.1)';
  for (const wl of [486.1, 587.6, 656.3]) {
    const ty = (wl - 420) / (680 - 420);
    const y = padT + (1 - ty) * ph;
    ctx.beginPath();
    ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y);
    ctx.stroke();
  }

  // Spectrum vertical bar on left margin
  const specGrad = ctx.createLinearGradient(0, padT + ph, 0, padT);
  specGrad.addColorStop(0, '#6a40ff');
  specGrad.addColorStop(0.28, '#28b4ff');
  specGrad.addColorStop(0.52, '#40f088');
  specGrad.addColorStop(0.76, '#ffd238');
  specGrad.addColorStop(1, '#ff3e30');
  ctx.fillStyle = specGrad;
  ctx.fillRect(padL - 5, padT, 3, ph);

  // Plot LCA curve
  if (curve.length > 1) {
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const pt = curve[i];
      const x = zeroX + (pt.shiftMm / maxAbs) * (pw * 0.46);
      const y = padT + (1 - (pt.wavelength - 420) / (680 - 420)) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#d6e8ff';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    for (const pt of curve) {
      const x = zeroX + (pt.shiftMm / maxAbs) * (pw * 0.46);
      const y = padT + (1 - (pt.wavelength - 420) / (680 - 420)) * ph;
      ctx.fillStyle = pt.css;
      ctx.beginPath();
      ctx.arc(x, y, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#86a2c4';
  ctx.fillText('λ nm', 2, 11);
  ctx.textAlign = 'right';
  ctx.fillStyle = Math.abs(diagnostics.lcaSpanMm) < 0.8 ? '#5ef2b6' : '#f7c56e';
  ctx.fillText(`ΔFC ${diagnostics.lcaSpanMm >= 0 ? '+' : ''}${diagnostics.lcaSpanMm.toFixed(2)}mm`, w - 5, 11);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#6f89a8';
  ctx.fillText(`-${maxAbs.toFixed(1)}`, padL + 8, h - 5);
  ctx.fillText('0', zeroX, h - 5);
  ctx.fillText(`+${maxAbs.toFixed(1)}`, padL + pw - 8, h - 5);

  ctx.restore();
}

/**
 * Render Sagittal vs. Tangential MTF (Modulation Transfer Function) sharpness curve (0–100 lp/mm).
 */
export function renderMTFChart(canvas, diagnostics) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 260;
  const h = canvas.clientHeight || 96;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#070b13';
  ctx.fillRect(0, 0, w, h);

  const padL = 26, padR = 10, padT = 16, padB = 18;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  // Grid lines
  ctx.strokeStyle = 'rgba(130, 165, 210, 0.14)';
  ctx.lineWidth = 1;
  for (const v of [0, 0.5, 1.0]) {
    const y = padT + (1 - v) * ph;
    ctx.beginPath();
    ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y);
    ctx.stroke();
  }
  for (const f of [0, 25, 50, 75, 100]) {
    const x = padL + (f / 100) * pw;
    ctx.beginPath();
    ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph);
    ctx.stroke();
  }

  const spot3d = diagnostics.skew3d?.activeSpot;
  const hasTS = Boolean(spot3d && spot3d.mtfCurve && spot3d.mtfCurve.length > 1 && spot3d.hits.length >= 2);
  const curve = hasTS ? spot3d.mtfCurve : (diagnostics.mtfCurve || []);

  if (curve.length > 1) {
    // Diffraction limit dotted reference
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = padL + (curve[i].freq / 100) * pw;
      const y = padT + (1 - curve[i].diffMtf) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(130, 185, 255, 0.36)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.restore();

    // Filled Tangential MTF area
    const areaGrad = ctx.createLinearGradient(0, padT, 0, padT + ph);
    areaGrad.addColorStop(0, 'rgba(92, 232, 198, 0.24)');
    areaGrad.addColorStop(1, 'rgba(92, 232, 198, 0.02)');
    ctx.beginPath();
    ctx.moveTo(padL, padT + ph);
    for (let i = 0; i < curve.length; i++) {
      const x = padL + (curve[i].freq / 100) * pw;
      const v = hasTS ? curve[i].mtfT : curve[i].mtf;
      const y = padT + (1 - v) * ph;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(padL + pw, padT + ph);
    ctx.closePath();
    ctx.fillStyle = areaGrad;
    ctx.fill();

    // Tangential MTF stroke (solid cyan)
    ctx.beginPath();
    for (let i = 0; i < curve.length; i++) {
      const x = padL + (curve[i].freq / 100) * pw;
      const v = hasTS ? curve[i].mtfT : curve[i].mtf;
      const y = padT + (1 - v) * ph;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#5ef2c8';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Sagittal MTF stroke (dashed amber)
    if (hasTS) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i < curve.length; i++) {
        const x = padL + (curve[i].freq / 100) * pw;
        const y = padT + (1 - curve[i].mtfS) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#ffbe66';
      ctx.lineWidth = 1.7;
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#86a2c4';
  ctx.fillText('1.0', 4, padT + 4);
  ctx.fillText('0.5', 4, padT + ph * 0.5 + 3);
  ctx.fillText('0', 12, padT + ph + 3);
  ctx.fillText('0', padL, h - 5);
  ctx.fillText('50', padL + pw * 0.5 - 6, h - 5);
  ctx.fillText('100 lp/mm', padL + pw - 44, h - 5);

  if (hasTS) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#5ef2c8';
    ctx.fillText('━ T', padL + 2, 11);
    ctx.fillStyle = '#ffbe66';
    ctx.fillText('┅ S', padL + 28, 11);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#5ef2c8';
    const diffTS = Math.abs(spot3d.mtf50T - spot3d.mtf50S);
    const label = diffTS < 0.8
      ? `T=S ${spot3d.mtf50T.toFixed(0)} lp/mm`
      : `T50 ${spot3d.mtf50T.toFixed(0)} · S50 ${spot3d.mtf50S.toFixed(0)}`;
    ctx.fillText(label, w - 8, 11);
  } else {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#5ef2c8';
    ctx.fillText(`MTF50 ${diagnostics.mtf50.toFixed(0)} lp/mm`, w - 8, 11);
  }

  ctx.restore();
}

