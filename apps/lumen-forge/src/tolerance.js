/**
 * LumenForge — M20 Thermal Focus Shift (dn/dT + CTE) & Mechanical Tolerance Monte-Carlo Engine
 *
 * Physics & Manufacturing Engineering:
 * 1. Athermalization & Thermal Focus Shift (-40°C to +85°C):
 *    - Authentic Schott & optical crystal thermo-optic (dn_abs/dT) & linear CTE (α_glass) data
 *      for every catalog glass (N-BK7, N-SF11, N-LASF9, Fused Silica, CaF2, K5, F2, Diamond),
 *      evaluated relative to Edlén/Zemax dry-air thermal index drift n_air(λ, T).
 *    - Glass geometric expansion: R(T) = R(1 + α_g ΔT), t(T) = t(1 + α_g ΔT), D(T) = D(1 + α_g ΔT),
 *      and dimensional scaling of even-order aspheres A_{2m}(T) = A_{2m} / (1 + α_g ΔT)^(2m-1).
 *    - Lens barrel housing CTE: Aluminum 6061-T6 (23.1 ppm/K), Titanium Ti-6Al-4V (8.6 ppm/K),
 *      Invar 36 (1.2 ppm/K), and Carbon Fiber CFRP (-0.5 ppm/K) scaling all inter-element air
 *      spacings and the flange-to-sensor back focus distance.
 *    - Computes exact optical focus shift Δf_opt(T) (µm), barrel flange shift ΔL_barrel(T) (µm),
 *      net sensor thermal defocus Δz_net(T) (µm), defocused 3D RMS spot curve, Rayleigh quarter-wave
 *      Depth of Focus (DOF = ±2λ(f/#)²), and 4-barrel athermalization margin comparison.
 *
 * 2. Manufacturing Tolerance Monte-Carlo Analyzer:
 *    - Deterministic Mulberry32 seeded Monte-Carlo engine with truncated Gaussian (2σ = tol)
 *      perturbation of surface radii (±δR%), center thickness (±δt µm), inter-element air spacing
 *      (±δd µm), 3D element decenter (±δy, ±δz µm), surface wedge/tilt (±δθ arcmin), and glass
 *      melt refractive index (±δn) across Commercial, Precision, and Aerospace ISO 10110 grades.
 *    - Computes Nominal, Mean, Median (P50), 90th-Percentile (P90), and Worst-Case 3D RMS spot (µm),
 *      Manufacturing Yield %, RMS distribution histogram, and deterministic One-At-A-Time (OAT)
 *      sensitivity ranking identifying the tightest fabrication tolerances.
 */

import {
  REF_TEMP_C,
  FRAUNHOFER,
  glassThermalCoeffs,
} from './sellmeier.js';
import { computeParaxialABCD } from './sensor.js';
import {
  compileOpticalSystem3D,
  trace3DSpotDiagram,
} from './skew-raytracer.js';

export const THERMAL_MIN_C = -40;
export const THERMAL_MAX_C = 85;
export const THERMAL_REF_C = REF_TEMP_C; // 20°C
export const THERMAL_SWEEP_TEMPS = [-40, -25, -10, 5, 20, 35, 50, 65, 85];

/**
 * Mechanical lens barrel / optical bench housing materials (CTE in ppm/K = 10^-6 K^-1).
 */
export const BARREL_MATERIALS = {
  aluminum: {
    id: 'aluminum',
    name: 'Aluminum 6061-T6',
    shortName: 'Aluminum',
    symbol: 'Al',
    ctePpm: 23.1,
    color: '#58b4ff',
    note: 'High CTE (23.1 ppm/K); passively compensates positive CaF₂ / Crown focus drift.',
  },
  titanium: {
    id: 'titanium',
    name: 'Titanium Ti-6Al-4V',
    shortName: 'Titanium',
    symbol: 'Ti',
    ctePpm: 8.6,
    color: '#ffbe66',
    note: 'Medium CTE (8.6 ppm/K); closely tracks borosilicate crown & flint expansion.',
  },
  invar: {
    id: 'invar',
    name: 'Invar 36 (Fe-36Ni)',
    shortName: 'Invar',
    symbol: 'Invar',
    ctePpm: 1.2,
    color: '#5ef2c8',
    note: 'Ultra-low CTE (1.2 ppm/K); stabilizes spacing for precision aerospace optics.',
  },
  cfrp: {
    id: 'cfrp',
    name: 'Carbon Fiber (CFRP)',
    shortName: 'CFRP',
    symbol: 'CFRP',
    ctePpm: -0.5,
    color: '#b48cff',
    note: 'Near-zero/negative CTE (−0.5 ppm/K); space-grade optical tube metering.',
  },
};

export const BARREL_LIST = Object.values(BARREL_MATERIALS);

/**
 * ISO 10110 / Optical Shop Manufacturing Tolerance Grades (limits represent 2σ tolerance band).
 */
export const TOLERANCE_GRADES = {
  commercial: {
    id: 'commercial',
    name: 'Commercial',
    shortName: 'Commercial',
    radiusPct: 0.50,      // ±0.50% surface radius error
    thicknessUm: 150,     // ±150 µm center thickness
    spacingUm: 150,       // ±150 µm air gap spacing
    decenterUm: 100,      // ±100 µm element decenter (y, z)
    wedgeArcmin: 6.0,     // ±6.0 arcmin surface wedge/tilt
    indexDn: 0.0010,      // ±0.0010 melt refractive index
    summary: '±0.50% R · ±150µm t/d · ±100µm dec · ±6′ wedge · ±1e-3 n',
  },
  precision: {
    id: 'precision',
    name: 'Precision',
    shortName: 'Precision',
    radiusPct: 0.15,      // ±0.15% surface radius error
    thicknessUm: 50,      // ±50 µm center thickness
    spacingUm: 40,        // ±40 µm air gap spacing
    decenterUm: 25,       // ±25 µm element decenter (y, z)
    wedgeArcmin: 1.5,     // ±1.5 arcmin surface wedge/tilt
    indexDn: 0.0005,      // ±0.0005 melt refractive index
    summary: '±0.15% R · ±50µm t · ±40µm d · ±25µm dec · ±1.5′ wedge · ±5e-4 n',
  },
  aerospace: {
    id: 'aerospace',
    name: 'Aerospace',
    shortName: 'Aerospace',
    radiusPct: 0.05,      // ±0.05% surface radius error
    thicknessUm: 15,      // ±15 µm center thickness
    spacingUm: 12,        // ±12 µm air gap spacing
    decenterUm: 8,        // ±8 µm element decenter (y, z)
    wedgeArcmin: 0.4,     // ±0.4 arcmin surface wedge/tilt
    indexDn: 0.0002,      // ±0.0002 melt refractive index
    summary: '±0.05% R · ±15µm t · ±12µm d · ±8µm dec · ±0.4′ wedge · ±2e-4 n',
  },
};

export const TOLERANCE_GRADE_LIST = Object.values(TOLERANCE_GRADES);

const TOL_PLANO_R = 1e5;

function tolCloneElements(elements) {
  return JSON.parse(JSON.stringify(elements || []));
}

function tolGetBarrel(barrelId) {
  return BARREL_MATERIALS[barrelId] || BARREL_MATERIALS.aluminum;
}

function tolGetGrade(gradeId) {
  return TOLERANCE_GRADES[gradeId] || TOLERANCE_GRADES.precision;
}

function tolElementHalfThick(el) {
  if (el.type === 'lens') return Math.max(0.8, el.thickness ?? 6) * 0.5;
  if (el.type === 'doublet') return (Math.max(0.8, el.t1 ?? 6) + Math.max(0.8, el.t2 ?? 3.5)) * 0.5;
  if (el.type === 'grin') return Math.max(4, el.length ?? 60) * 0.5;
  return 0;
}

function tolScaleRadius(r, scale) {
  if (!r || !Number.isFinite(r) || Math.abs(r) >= TOL_PLANO_R) return r;
  return r * scale;
}

function tolScaleAsphere(asph, scale) {
  if (!asph || typeof asph !== 'object') return asph;
  const s3 = scale * scale * scale;
  const s5 = s3 * scale * scale;
  const s7 = s5 * scale * scale;
  const s9 = s7 * scale * scale;
  return {
    a4: (asph.a4 ?? asph.A4 ?? 0) / s3,
    a6: (asph.a6 ?? asph.A6 ?? 0) / s5,
    a8: (asph.a8 ?? asph.A8 ?? 0) / s7,
    a10: (asph.a10 ?? asph.A10 ?? 0) / s9,
  };
}

/**
 * Check whether an element list contains axial imaging optics amenable to focal shift & spot analysis.
 */
function tolHasAxialImagingOptics(elements) {
  if (!Array.isArray(elements)) return false;
  return elements.some(
    (e) =>
      e.enabled !== false &&
      (e.type === 'lens' ||
        e.type === 'doublet' ||
        e.type === 'zoneplate' ||
        (e.type === 'grin' && e.profile !== 'mirage'))
  );
}

/**
 * Apply physically rigorous thermo-mechanical expansion and refractive-index thermal shift
 * to an optical system + sensor mount at temperature `temperatureC` inside a `barrelId` housing.
 *
 * At temperatureC === 20°C, returns an exact unperturbed clone with zero shift.
 *
 * @param {Array} elements - Nominal optical elements at 20°C
 * @param {number} sensorX - Nominal CMOS sensor axial coordinate (mm) at 20°C
 * @param {number} [temperatureC=20] - Target ambient temperature (°C, clamped to [-40, +85])
 * @param {string} [barrelId='aluminum'] - Barrel housing material ID
 */
export function applyThermalState(elements, sensorX, temperatureC = THERMAL_REF_C, barrelId = 'aluminum') {
  const barrel = tolGetBarrel(barrelId);
  const tempC = Number.isFinite(temperatureC)
    ? Math.max(THERMAL_MIN_C, Math.min(THERMAL_MAX_C, temperatureC))
    : THERMAL_REF_C;
  const deltaT = tempC - THERMAL_REF_C;
  const cloned = tolCloneElements(elements);

  if (deltaT === 0) {
    return {
      elements: cloned,
      sensorX,
      temperatureC: THERMAL_REF_C,
      deltaT: 0,
      barrel,
      barrelShiftUm: 0,
      backFlangeNomMm: 0,
      backFlangeTempMm: 0,
    };
  }

  const alphaBarrel = barrel.ctePpm * 1e-6;
  const barrelScale = 1 + alphaBarrel * deltaT;

  // Sort active elements along the optical rail to accumulate thermal spacing shifts from front datum
  const activeIndices = [];
  for (let i = 0; i < cloned.length; i++) {
    if (cloned[i].enabled !== false) activeIndices.push(i);
  }
  activeIndices.sort((ia, ib) => {
    const ea = cloned[ia];
    const eb = cloned[ib];
    return (ea.x - tolElementHalfThick(ea)) - (eb.x - tolElementHalfThick(eb));
  });

  if (activeIndices.length === 0) {
    return {
      elements: cloned,
      sensorX,
      temperatureC: tempC,
      deltaT,
      barrel,
      barrelShiftUm: 0,
      backFlangeNomMm: 0,
      backFlangeTempMm: 0,
    };
  }

  // Front mechanical datum: front vertex of first element
  const firstEl = cloned[activeIndices[0]];
  const frontDatumX = firstEl.x - tolElementHalfThick(firstEl);

  let prevNomRear = frontDatumX;
  let prevTempRear = frontDatumX;
  let lastAxialNomRear = frontDatumX;
  let lastAxialTempRear = frontDatumX;

  for (let k = 0; k < activeIndices.length; k++) {
    const el = cloned[activeIndices[k]];
    const nomHalfT = tolElementHalfThick(el);
    const nomFront = el.x - nomHalfT;
    const nomRear = el.x + nomHalfT;

    // Inter-element air gap expands with barrel CTE
    const nomGap = k === 0 ? 0 : (nomFront - prevNomRear);
    const tempFront = k === 0 ? frontDatumX : (prevTempRear + nomGap * barrelScale);

    if (el.type === 'lens') {
      const gTherm = glassThermalCoeffs(el.glass || 'N-BK7');
      const gScale = 1 + (gTherm.ctePpm * 1e-6) * deltaT;
      const newThick = Math.max(0.8, (el.thickness ?? 6) * gScale);
      el.thickness = newThick;
      el.x = tempFront + newThick * 0.5;
      el.r1 = tolScaleRadius(el.r1, gScale);
      el.r2 = tolScaleRadius(el.r2, gScale);
      if (el.asph1) el.asph1 = tolScaleAsphere(el.asph1, gScale);
      if (el.asph2) el.asph2 = tolScaleAsphere(el.asph2, gScale);
      if (el.diameter) el.diameter *= gScale;
      el.temperatureC = tempC;
      prevNomRear = nomRear;
      prevTempRear = tempFront + newThick;
      lastAxialNomRear = prevNomRear;
      lastAxialTempRear = prevTempRear;
    } else if (el.type === 'doublet') {
      const g1 = glassThermalCoeffs(el.glass1 || 'N-BK7');
      const g2 = glassThermalCoeffs(el.glass2 || 'N-SF11');
      const s1 = 1 + (g1.ctePpm * 1e-6) * deltaT;
      const s2 = 1 + (g2.ctePpm * 1e-6) * deltaT;
      const sMid = 0.5 * (s1 + s2);
      const newT1 = Math.max(0.8, (el.t1 ?? 6) * s1);
      const newT2 = Math.max(0.8, (el.t2 ?? 3.5) * s2);
      const totalT = newT1 + newT2;
      el.t1 = newT1;
      el.t2 = newT2;
      el.x = tempFront + totalT * 0.5;
      el.r1 = tolScaleRadius(el.r1, s1);
      el.r2 = tolScaleRadius(el.r2, sMid);
      el.r3 = tolScaleRadius(el.r3, s2);
      if (el.asph1) el.asph1 = tolScaleAsphere(el.asph1, s1);
      if (el.asph2) el.asph2 = tolScaleAsphere(el.asph2, sMid);
      if (el.asph3) el.asph3 = tolScaleAsphere(el.asph3, s2);
      if (el.diameter) el.diameter *= sMid;
      el.temperatureC = tempC;
      prevNomRear = nomRear;
      prevTempRear = tempFront + totalT;
      lastAxialNomRear = prevNomRear;
      lastAxialTempRear = prevTempRear;
    } else if (el.type === 'zoneplate') {
      // Diffractive phase zone radii expand with substrate glass CTE (Fused Silica / N-BK7)
      const subTherm = glassThermalCoeffs(el.substrateGlass || 'N-BK7');
      const sSub = 1 + (subTherm.ctePpm * 1e-6) * deltaT;
      el.x = tempFront;
      if (Number.isFinite(el.focalLength0)) {
        el.focalLength0 = el.focalLength0 * sSub * sSub;
      }
      if (el.diameter) el.diameter *= sSub;
      prevNomRear = nomRear;
      prevTempRear = tempFront;
      lastAxialNomRear = prevNomRear;
      lastAxialTempRear = prevTempRear;
    } else if (el.type === 'grin') {
      const gTherm = glassThermalCoeffs(el.glass || 'N-BK7');
      const gScale = 1 + (gTherm.ctePpm * 1e-6) * deltaT;
      const newLen = Math.max(4, (el.length ?? 60) * gScale);
      el.length = newLen;
      el.x = tempFront + newLen * 0.5;
      if (el.profile !== 'mirage' && Number.isFinite(el.g)) {
        el.g = el.g / gScale;
      }
      el.temperatureC = tempC;
      prevNomRear = nomRear;
      prevTempRear = tempFront + newLen;
      if (el.profile !== 'mirage') {
        lastAxialNomRear = prevNomRear;
        lastAxialTempRear = prevTempRear;
      }
    } else if (el.type === 'aperture') {
      el.x = tempFront;
      if (el.diameter) el.diameter *= barrelScale;
      prevNomRear = nomRear;
      prevTempRear = tempFront;
    } else if (el.type === 'mirror') {
      const mScale = 1 + (3.3e-6) * deltaT; // Borosilicate mirror substrate
      el.x = tempFront;
      el.r = tolScaleRadius(el.r, mScale);
      if (el.diameter) el.diameter *= mScale;
      prevNomRear = nomRear;
      prevTempRear = tempFront;
    } else if (el.type === 'prism') {
      const gTherm = glassThermalCoeffs(el.glass || 'N-SF11');
      const gScale = 1 + (gTherm.ctePpm * 1e-6) * deltaT;
      el.x = frontDatumX + (el.x - frontDatumX) * barrelScale;
      if (el.size) el.size *= gScale;
      el.temperatureC = tempC;
      prevNomRear = nomRear;
      prevTempRear = el.x;
    } else if (el.type === 'grating') {
      const subScale = 1 + (7.1e-6) * deltaT;
      el.x = tempFront;
      if (Number.isFinite(el.linesPerMm)) {
        el.linesPerMm = el.linesPerMm / subScale;
      }
      prevNomRear = nomRear;
      prevTempRear = tempFront;
    }
  }

  // Barrel flange-to-sensor spacing expands with barrel CTE
  const backFlangeNomMm = sensorX - lastAxialNomRear;
  const backFlangeTempMm = backFlangeNomMm * barrelScale;
  const shiftedSensorX = lastAxialTempRear + backFlangeTempMm;
  const barrelShiftUm = (backFlangeTempMm - backFlangeNomMm) * 1000;

  return {
    elements: cloned,
    sensorX: shiftedSensorX,
    temperatureC: tempC,
    deltaT,
    barrel,
    barrelShiftUm,
    backFlangeNomMm,
    backFlangeTempMm,
  };
}

/**
 * Evaluate optical focus shift, barrel flange expansion, net thermal defocus,
 * and defocused 3D RMS spot radius at a single temperature point.
 */
export function evaluateThermalPoint(elements, sensorX, temperatureC, barrelId = 'aluminum', options = {}) {
  const beamHeight = options.source?.beamHeight ?? options.beamHeight ?? 30;
  const rings = options.rings ?? 3;
  const wavelengths = options.wavelengths ?? [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C];
  const source = options.source ?? { x: -22, y: 0, beamHeight };

  // Nominal 20°C reference (can be precomputed and passed in for fast sweeps)
  let ref = options._ref;
  if (!ref) {
    const abcd20 = computeParaxialABCD(elements, FRAUNHOFER.d, beamHeight);
    const spot20 = trace3DSpotDiagram(elements, {
      fieldAngleDeg: 0,
      sensorX,
      rings,
      wavelengths,
      source,
      fNumber: abcd20.fNumber,
    });
    ref = {
      valid: abcd20.valid && Number.isFinite(abcd20.focalX) && Number.isFinite(abcd20.efl),
      eflMm: abcd20.efl,
      bflMm: abcd20.bfl,
      focalX: abcd20.focalX,
      fNumber: abcd20.fNumber,
      lastVertexX: abcd20.lastVertexX,
      sensorX,
      rmsSpotUm: Number.isFinite(spot20.rmsRadiusMm) ? spot20.rmsRadiusMm * 1000 : 0,
      mtf50: Number.isFinite(spot20.mtf50) ? spot20.mtf50 : 0,
    };
  }

  const tempC = Number.isFinite(temperatureC)
    ? Math.max(THERMAL_MIN_C, Math.min(THERMAL_MAX_C, temperatureC))
    : THERMAL_REF_C;

  if (tempC === THERMAL_REF_C) {
    return {
      valid: ref.valid,
      temperatureC: THERMAL_REF_C,
      deltaT: 0,
      barrelId,
      eflMm: ref.eflMm,
      bflMm: ref.bflMm,
      focalX: ref.focalX,
      shiftedSensorX: sensorX,
      deltaEflUm: 0,
      opticalFocusShiftUm: 0,
      barrelShiftUm: 0,
      netDefocusUm: 0,
      rmsSpotUm: ref.rmsSpotUm,
      deltaRmsUm: 0,
      mtf50: ref.mtf50,
    };
  }

  const thermalState = applyThermalState(elements, sensorX, tempC, barrelId);
  const abcdT = computeParaxialABCD(thermalState.elements, FRAUNHOFER.d, beamHeight);
  const spotT = trace3DSpotDiagram(thermalState.elements, {
    fieldAngleDeg: 0,
    sensorX: thermalState.sensorX,
    rings,
    wavelengths,
    source,
    fNumber: abcdT.fNumber,
  });

  const valid = ref.valid && abcdT.valid && Number.isFinite(abcdT.focalX) && Number.isFinite(abcdT.efl);
  const deltaEflUm = valid ? (abcdT.efl - ref.eflMm) * 1000 : 0;
  const opticalFocusShiftUm = valid ? (abcdT.bfl - ref.bflMm) * 1000 : 0;
  const barrelShiftUm = Number.isFinite(thermalState.barrelShiftUm) ? thermalState.barrelShiftUm : 0;
  // Exact net sensor defocus change: (focalX(T) - sensorX(T)) - (focalX(20) - sensorX(20))
  const netDefocusUm = valid
    ? ((abcdT.focalX - thermalState.sensorX) - (ref.focalX - ref.sensorX)) * 1000
    : 0;
  const rmsSpotUm = Number.isFinite(spotT.rmsRadiusMm) ? spotT.rmsRadiusMm * 1000 : ref.rmsSpotUm;

  return {
    valid,
    temperatureC: tempC,
    deltaT: tempC - THERMAL_REF_C,
    barrelId,
    eflMm: valid ? abcdT.efl : NaN,
    bflMm: valid ? abcdT.bfl : NaN,
    focalX: valid ? abcdT.focalX : NaN,
    shiftedSensorX: thermalState.sensorX,
    deltaEflUm,
    opticalFocusShiftUm,
    barrelShiftUm,
    netDefocusUm,
    rmsSpotUm,
    deltaRmsUm: rmsSpotUm - ref.rmsSpotUm,
    mtf50: Number.isFinite(spotT.mtf50) ? spotT.mtf50 : 0,
  };
}

/**
 * Full M20 Thermal Athermalization Analysis across -40°C..+85°C:
 * - Evaluates thermal focus shift curve Δf_opt(T), Δz_net(T), and RMS spot vs T
 * - Computes Rayleigh quarter-wave Depth of Focus (±2λ(f/#)²) and Athermalization Margin
 * - Compares all 4 barrel housings (Aluminum, Titanium, Invar, CFRP) at extreme / active temperature
 */
export function analyzeThermalPerformance(elements, options = {}) {
  const sensorX = Number.isFinite(options.sensorX) ? options.sensorX : 100;
  const barrelId = BARREL_MATERIALS[options.barrelId] ? options.barrelId : 'aluminum';
  const temperatureC = Number.isFinite(options.temperatureC)
    ? Math.max(THERMAL_MIN_C, Math.min(THERMAL_MAX_C, options.temperatureC))
    : THERMAL_REF_C;
  const beamHeight = options.source?.beamHeight ?? options.beamHeight ?? 30;
  const source = options.source ?? { x: -22, y: 0, beamHeight };
  const rings = options.rings ?? 3;
  const wavelengths = options.wavelengths ?? [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C];

  if (!tolHasAxialImagingOptics(elements)) {
    return {
      valid: false,
      reason: 'Active bench has no axial focusing optics (e.g. Prism / Mirage).',
      temperatureC,
      barrelId,
      barrel: tolGetBarrel(barrelId),
      rayleighDofUm: 0,
      nominal: { eflMm: NaN, bflMm: NaN, fNumber: NaN, rmsSpotUm: 0, mtf50: 0 },
      current: {
        valid: false,
        temperatureC,
        deltaT: temperatureC - THERMAL_REF_C,
        deltaEflUm: 0,
        opticalFocusShiftUm: 0,
        barrelShiftUm: 0,
        netDefocusUm: 0,
        rmsSpotUm: 0,
        deltaRmsUm: 0,
      },
      sweep: THERMAL_SWEEP_TEMPS.map((t) => ({
        temperatureC: t,
        opticalFocusShiftUm: 0,
        barrelShiftUm: 0,
        netDefocusUm: 0,
        rmsSpotUm: 0,
      })),
      barrelComparison: BARREL_LIST.map((b) => ({
        barrelId: b.id,
        name: b.shortName,
        symbol: b.symbol,
        ctePpm: b.ctePpm,
        color: b.color,
        netDefocusAtProbeUm: 0,
        maxAbsDefocusUm: 0,
        athermalRatio: 0,
        withinDOF: true,
      })),
      bestBarrelId: barrelId,
      athermalMarginRatio: 0,
      withinDOF: true,
      glassBreakdown: [],
    };
  }

  // Precompute 20°C reference once
  const abcd20 = computeParaxialABCD(elements, FRAUNHOFER.d, beamHeight);
  const spot20 = trace3DSpotDiagram(elements, {
    fieldAngleDeg: 0,
    sensorX,
    rings,
    wavelengths,
    source,
    fNumber: abcd20.fNumber,
  });

  const refValid = abcd20.valid && Number.isFinite(abcd20.focalX) && Number.isFinite(abcd20.efl);
  const fNumSafe = Number.isFinite(abcd20.fNumber) && abcd20.fNumber > 0.3
    ? Math.min(32, abcd20.fNumber)
    : 2.8;
  // Quarter-wave Rayleigh Depth of Focus: ±2 * λ * (f/#)^2 in µm (λ = 0.5876 µm)
  const rayleighDofUm = 2 * (FRAUNHOFER.d * 1e-3) * fNumSafe * fNumSafe;

  const ref = {
    valid: refValid,
    eflMm: abcd20.efl,
    bflMm: abcd20.bfl,
    focalX: abcd20.focalX,
    fNumber: abcd20.fNumber,
    lastVertexX: abcd20.lastVertexX,
    sensorX,
    rmsSpotUm: Number.isFinite(spot20.rmsRadiusMm) ? spot20.rmsRadiusMm * 1000 : 0,
    mtf50: Number.isFinite(spot20.mtf50) ? spot20.mtf50 : 0,
  };

  const sweep = THERMAL_SWEEP_TEMPS.map((t) =>
    evaluateThermalPoint(elements, sensorX, t, barrelId, { source, rings, wavelengths, _ref: ref })
  );

  // Also sweep Invar reference curve (or Aluminum if Invar selected) for direct visual comparison
  const compareBarrelId = barrelId === 'invar' ? 'aluminum' : 'invar';
  const compareSweep = THERMAL_SWEEP_TEMPS.map((t) => {
    const st = applyThermalState(elements, sensorX, t, compareBarrelId);
    if (t === THERMAL_REF_C || !refValid) {
      return { temperatureC: t, netDefocusUm: 0 };
    }
    const ab = computeParaxialABCD(st.elements, FRAUNHOFER.d, beamHeight);
    const net = ab.valid && Number.isFinite(ab.focalX)
      ? ((ab.focalX - st.sensorX) - (ref.focalX - ref.sensorX)) * 1000
      : 0;
    return { temperatureC: t, netDefocusUm: net };
  });

  // Current selected temperature point
  const current = evaluateThermalPoint(elements, sensorX, temperatureC, barrelId, {
    source,
    rings,
    wavelengths,
    _ref: ref,
  });

  // 4-barrel athermalization comparison across the full -40°C..+85°C range & at probe temperature (+70°C if at 20°C)
  const probeTempC = Math.abs(temperatureC - THERMAL_REF_C) >= 5 ? temperatureC : 70;
  const barrelComparison = BARREL_LIST.map((b) => {
    const evalFastNet = (t) => {
      if (t === THERMAL_REF_C || !refValid) return 0;
      const st = applyThermalState(elements, sensorX, t, b.id);
      const ab = computeParaxialABCD(st.elements, FRAUNHOFER.d, beamHeight);
      if (!ab.valid || !Number.isFinite(ab.focalX)) return 0;
      return ((ab.focalX - st.sensorX) - (ref.focalX - ref.sensorX)) * 1000;
    };
    const defCold = evalFastNet(THERMAL_MIN_C);
    const defHot = evalFastNet(THERMAL_MAX_C);
    const defProbe = evalFastNet(probeTempC);
    const maxAbsDefocusUm = Math.max(Math.abs(defCold), Math.abs(defHot));
    const athermalRatio = rayleighDofUm > 1e-6 ? Math.abs(defProbe) / rayleighDofUm : 0;
    return {
      barrelId: b.id,
      name: b.shortName,
      symbol: b.symbol,
      ctePpm: b.ctePpm,
      color: b.color,
      probeTempC,
      netDefocusAtProbeUm: defProbe,
      defocusColdUm: defCold,
      defocusHotUm: defHot,
      maxAbsDefocusUm,
      athermalRatio,
      withinDOF: Math.abs(defProbe) <= rayleighDofUm,
    };
  });

  let bestBarrelId = barrelId;
  let bestMaxDef = Infinity;
  for (const bc of barrelComparison) {
    if (bc.maxAbsDefocusUm < bestMaxDef) {
      bestMaxDef = bc.maxAbsDefocusUm;
      bestBarrelId = bc.barrelId;
    }
  }

  // Unique glasses present on the bench with their dn/dT and CTE
  const seenGlass = new Set();
  const glassBreakdown = [];
  for (const el of elements) {
    if (el.enabled === false) continue;
    const gIds = el.type === 'doublet'
      ? [el.glass1, el.glass2]
      : (el.glass ? [el.glass] : []);
    for (const gid of gIds) {
      if (!gid || gid === 'AIR' || seenGlass.has(gid)) continue;
      seenGlass.add(gid);
      const tc = glassThermalCoeffs(gid);
      glassBreakdown.push({
        glassId: gid,
        ctePpm: tc.ctePpm,
        dndtAbsPpm: tc.dndtAbsPpm,
        dndtRelPpm: tc.dndtRelPpm,
        optothermalPpm: tc.optothermalPpm,
      });
    }
  }

  const maxAbsNetDefocusUm = sweep.reduce((m, p) => Math.max(m, Math.abs(p.netDefocusUm)), 0);
  const athermalMarginRatio = rayleighDofUm > 1e-6 ? Math.abs(current.netDefocusUm) / rayleighDofUm : 0;

  return {
    valid: refValid,
    temperatureC,
    barrelId,
    barrel: tolGetBarrel(barrelId),
    compareBarrelId,
    compareBarrel: tolGetBarrel(compareBarrelId),
    rayleighDofUm,
    nominal: ref,
    current,
    sweep,
    compareSweep,
    barrelComparison,
    bestBarrelId,
    maxAbsNetDefocusUm,
    athermalMarginRatio,
    withinDOF: Math.abs(current.netDefocusUm) <= rayleighDofUm,
    glassBreakdown,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Deterministic Seeded PRNG & Manufacturing Tolerance Monte-Carlo Engine
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Deterministic 32-bit Mulberry32 PRNG.
 */
export function createSeededRng(seed = 20260419) {
  let a = (seed >>> 0) || 1;
  return function nextFloat() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Sample a truncated standard normal N(0, 1) clamped to [-2.5, +2.5] using Box-Muller.
 * Dividing by 2.0 maps the ±tolerance band to ±2σ (95.4% ISO 10110 optical shop norm).
 */
function tolSampleTruncNorm(rng) {
  let u1 = rng();
  let u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return Math.max(-2.5, Math.min(2.5, z)) * 0.5;
}

/**
 * Apply one stochastic manufacturing perturbation draw to a cloned optical system.
 */
function tolBuildPerturbedSystem(elements, sensorX, grade, rng) {
  const cloned = tolCloneElements(elements);
  const rFrac = (grade.radiusPct || 0.15) * 0.01;
  const tMm = (grade.thicknessUm || 50) * 1e-3;
  const dMm = (grade.spacingUm || 40) * 1e-3;
  const decMm = (grade.decenterUm || 25) * 1e-3;
  const wedgeDeg = (grade.wedgeArcmin || 1.5) / 60;
  const dnTol = grade.indexDn || 0.0005;

  // Sort optical elements along rail so air-gap errors accumulate physically downstream
  const activeIndices = [];
  for (let i = 0; i < cloned.length; i++) {
    if (cloned[i].enabled !== false) activeIndices.push(i);
  }
  activeIndices.sort((ia, ib) => cloned[ia].x - cloned[ib].x);

  let cumulativeAxialShiftMm = 0;

  for (let k = 0; k < activeIndices.length; k++) {
    const el = cloned[activeIndices[k]];
    if (k > 0) {
      cumulativeAxialShiftMm += tolSampleTruncNorm(rng) * dMm;
    }
    el.x += cumulativeAxialShiftMm;

    if (el.type === 'lens') {
      if (el.r1 && Math.abs(el.r1) < TOL_PLANO_R) {
        el.r1 *= 1 + tolSampleTruncNorm(rng) * rFrac;
      }
      if (el.r2 && Math.abs(el.r2) < TOL_PLANO_R) {
        el.r2 *= 1 + tolSampleTruncNorm(rng) * rFrac;
      }
      const dt = tolSampleTruncNorm(rng) * tMm;
      el.thickness = Math.max(0.8, (el.thickness ?? 6) + dt);
      el.x += dt * 0.5;
      cumulativeAxialShiftMm += dt;

      el.y = (el.y || 0) + tolSampleTruncNorm(rng) * decMm;
      el.z = (el.z || 0) + tolSampleTruncNorm(rng) * decMm;
      el.tiltY1Deg = (el.tiltY1Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.tiltZ1Deg = (el.tiltZ1Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.tiltY2Deg = (el.tiltY2Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.tiltZ2Deg = (el.tiltZ2Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.dn = (el.dn || 0) + tolSampleTruncNorm(rng) * dnTol;
    } else if (el.type === 'doublet') {
      if (el.r1 && Math.abs(el.r1) < TOL_PLANO_R) {
        el.r1 *= 1 + tolSampleTruncNorm(rng) * rFrac;
      }
      if (el.r2 && Math.abs(el.r2) < TOL_PLANO_R) {
        el.r2 *= 1 + tolSampleTruncNorm(rng) * rFrac;
      }
      if (el.r3 && Math.abs(el.r3) < TOL_PLANO_R) {
        el.r3 *= 1 + tolSampleTruncNorm(rng) * rFrac;
      }
      const dt1 = tolSampleTruncNorm(rng) * tMm;
      const dt2 = tolSampleTruncNorm(rng) * tMm;
      el.t1 = Math.max(0.8, (el.t1 ?? 6) + dt1);
      el.t2 = Math.max(0.8, (el.t2 ?? 3.5) + dt2);
      const dtSum = dt1 + dt2;
      el.x += dtSum * 0.5;
      cumulativeAxialShiftMm += dtSum;

      el.y = (el.y || 0) + tolSampleTruncNorm(rng) * decMm;
      el.z = (el.z || 0) + tolSampleTruncNorm(rng) * decMm;
      el.tiltY1Deg = (el.tiltY1Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.tiltZ1Deg = (el.tiltZ1Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.tiltY3Deg = (el.tiltY3Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.tiltZ3Deg = (el.tiltZ3Deg || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
      el.dn1 = (el.dn1 || 0) + tolSampleTruncNorm(rng) * dnTol;
      el.dn2 = (el.dn2 || 0) + tolSampleTruncNorm(rng) * dnTol;
    } else if (el.type === 'zoneplate') {
      el.y = (el.y || 0) + tolSampleTruncNorm(rng) * decMm;
      el.z = (el.z || 0) + tolSampleTruncNorm(rng) * decMm;
      if (Number.isFinite(el.focalLength0)) {
        el.focalLength0 *= 1 + tolSampleTruncNorm(rng) * rFrac;
      }
    } else if (el.type === 'mirror') {
      if (el.r && Math.abs(el.r) < TOL_PLANO_R) {
        el.r *= 1 + tolSampleTruncNorm(rng) * rFrac;
      }
      el.rotation = (el.rotation || 0) + tolSampleTruncNorm(rng) * wedgeDeg;
    } else if (el.type === 'grin') {
      const dt = tolSampleTruncNorm(rng) * tMm;
      el.length = Math.max(4, (el.length ?? 60) + dt);
      el.x += dt * 0.5;
      cumulativeAxialShiftMm += dt;
      el.y = (el.y || 0) + tolSampleTruncNorm(rng) * decMm;
      el.z = (el.z || 0) + tolSampleTruncNorm(rng) * decMm;
    }
  }

  // Final rear flange mounting tolerance
  const sensorShift = cumulativeAxialShiftMm + tolSampleTruncNorm(rng) * dMm;
  return {
    elements: cloned,
    sensorX: sensorX + sensorShift,
  };
}

/**
 * Evaluate a single perturbed system's 3D RMS spot radius (µm) and MTF50,
 * optionally applying a back-focus shim compensator.
 */
function tolEvaluateSystemRms(elements, sensorX, source, options = {}) {
  const rings = options.rings ?? 3;
  const wavelengths = options.wavelengths ?? [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C];
  const beamHeight = source?.beamHeight ?? 30;
  const compensateFocus = Boolean(options.compensateFocus);

  const abcd = computeParaxialABCD(elements, FRAUNHOFER.d, beamHeight);
  const fNumber = abcd.valid && Number.isFinite(abcd.fNumber) ? abcd.fNumber : 2.8;
  const surfaces = compileOpticalSystem3D(elements, { polygonalIris: false });

  let evalSensorX = sensorX;
  const spot0 = trace3DSpotDiagram(elements, {
    fieldAngleDeg: 0,
    sensorX: evalSensorX,
    rings,
    wavelengths,
    source,
    surfaces,
    fNumber,
  });

  let finalSpot = spot0;
  if (compensateFocus && spot0.hits.length >= 4) {
    // Analytical 3D best-focus shim minimizing Var(y(x)) + Var(z(x))
    let sw = 0, sy = 0, sz = 0, smy = 0, smz = 0;
    for (const h of spot0.hits) {
      if (!Number.isFinite(h.dx) || Math.abs(h.dx) < 1e-6) continue;
      const w = Math.max(0.01, h.intensity);
      const my = h.dyDir / h.dx;
      const mz = h.dzDir / h.dx;
      sw += w;
      sy += w * h.y;
      sz += w * h.z;
      smy += w * my;
      smz += w * mz;
    }
    if (sw > 0) {
      const meanY = sy / sw, meanZ = sz / sw, meanMy = smy / sw, meanMz = smz / sw;
      let num = 0, den = 0;
      for (const h of spot0.hits) {
        if (!Number.isFinite(h.dx) || Math.abs(h.dx) < 1e-6) continue;
        const w = Math.max(0.01, h.intensity);
        const my = h.dyDir / h.dx - meanMy;
        const mz = h.dzDir / h.dx - meanMz;
        num += w * ((h.y - meanY) * my + (h.z - meanZ) * mz);
        den += w * (my * my + mz * mz);
      }
      if (den > 1e-7) {
        const dxShim = Math.max(-5.0, Math.min(5.0, -num / den));
        if (Number.isFinite(dxShim) && Math.abs(dxShim) > 1e-4) {
          evalSensorX = sensorX + dxShim;
          finalSpot = trace3DSpotDiagram(elements, {
            fieldAngleDeg: 0,
            sensorX: evalSensorX,
            rings,
            wavelengths,
            source,
            surfaces,
            fNumber,
          });
        }
      }
    }
  }

  const rmsUm = finalSpot.hits.length >= 2 && Number.isFinite(finalSpot.rmsRadiusMm)
    ? finalSpot.rmsRadiusMm * 1000
    : NaN;
  const mtf50 = Number.isFinite(finalSpot.mtf50) ? finalSpot.mtf50 : 0;

  return {
    rmsUm,
    mtf50,
    passedRays: finalSpot.passedRays,
    sensorX: evalSensorX,
  };
}

/**
 * Deterministic One-At-A-Time (OAT) Manufacturing Sensitivity Ranking.
 * Perturbs each element's optical/mechanical parameter individually by ±1 tolerance band
 * and ranks parameters descending by worst-case +ΔRMS spot impact (µm).
 */
export function computeToleranceSensitivities(elements, sensorX, grade, nominalRmsUm, options = {}) {
  const source = options.source ?? { x: -22, y: 0, beamHeight: 30 };
  const rings = options.rings ?? 3;
  const wavelengths = options.wavelengths ?? [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C];
  const compensateFocus = Boolean(options.compensateFocus);

  const rFrac = (grade.radiusPct || 0.15) * 0.01;
  const tMm = (grade.thicknessUm || 50) * 1e-3;
  const dMm = (grade.spacingUm || 40) * 1e-3;
  const decMm = (grade.decenterUm || 25) * 1e-3;
  const wedgeDeg = (grade.wedgeArcmin || 1.5) / 60;
  const dnTol = grade.indexDn || 0.0005;

  const items = [];

  const testParam = (elementId, elementName, paramLabel, tolLabel, mutateFn) => {
    let maxRms = nominalRmsUm;
    for (const sign of [1, -1]) {
      const cloned = tolCloneElements(elements);
      const target = cloned.find((e) => e.id === elementId);
      if (!target) continue;
      mutateFn(target, sign, cloned);
      const res = tolEvaluateSystemRms(cloned, sensorX, source, { rings, wavelengths, compensateFocus });
      if (Number.isFinite(res.rmsUm) && res.rmsUm > maxRms) {
        maxRms = res.rmsUm;
      }
    }
    const deltaRmsUm = Math.max(0, maxRms - nominalRmsUm);
    items.push({
      elementId,
      elementName,
      param: paramLabel,
      tolerance: tolLabel,
      perturbedRmsUm: maxRms,
      deltaRmsUm,
    });
  };

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el.enabled === false) continue;
    const shortName = (el.name || el.id || `E${i + 1}`).replace(/\s*\(.*?\)\s*/g, '').trim();

    if (el.type === 'lens') {
      if (el.r1 && Math.abs(el.r1) < TOL_PLANO_R) {
        testParam(el.id, shortName, 'R1 Curv', `±${grade.radiusPct.toFixed(2)}%`, (t, s) => {
          t.r1 *= 1 + s * rFrac;
        });
      }
      if (el.r2 && Math.abs(el.r2) < TOL_PLANO_R) {
        testParam(el.id, shortName, 'R2 Curv', `±${grade.radiusPct.toFixed(2)}%`, (t, s) => {
          t.r2 *= 1 + s * rFrac;
        });
      }
      testParam(el.id, shortName, 'Thickness', `±${grade.thicknessUm}µm`, (t, s) => {
        t.thickness = Math.max(0.8, (t.thickness ?? 6) + s * tMm);
      });
      testParam(el.id, shortName, 'Air Gap', `±${grade.spacingUm}µm`, (t, s) => {
        t.x += s * dMm;
      });
      testParam(el.id, shortName, 'Decenter', `±${grade.decenterUm}µm`, (t, s) => {
        t.y = (t.y || 0) + s * decMm;
      });
      testParam(el.id, shortName, 'Wedge', `±${grade.wedgeArcmin}′`, (t, s) => {
        t.tiltY1Deg = (t.tiltY1Deg || 0) + s * wedgeDeg;
      });
      testParam(el.id, shortName, `Index (${el.glass || 'Glass'})`, `±${dnTol.toFixed(4)}`, (t, s) => {
        t.dn = (t.dn || 0) + s * dnTol;
      });
    } else if (el.type === 'doublet') {
      if (el.r1 && Math.abs(el.r1) < TOL_PLANO_R) {
        testParam(el.id, shortName, 'R1 Curv', `±${grade.radiusPct.toFixed(2)}%`, (t, s) => {
          t.r1 *= 1 + s * rFrac;
        });
      }
      if (el.r2 && Math.abs(el.r2) < TOL_PLANO_R) {
        testParam(el.id, shortName, 'R2 Cem', `±${grade.radiusPct.toFixed(2)}%`, (t, s) => {
          t.r2 *= 1 + s * rFrac;
        });
      }
      if (el.r3 && Math.abs(el.r3) < TOL_PLANO_R) {
        testParam(el.id, shortName, 'R3 Curv', `±${grade.radiusPct.toFixed(2)}%`, (t, s) => {
          t.r3 *= 1 + s * rFrac;
        });
      }
      testParam(el.id, shortName, 'Air Gap', `±${grade.spacingUm}µm`, (t, s) => {
        t.x += s * dMm;
      });
      testParam(el.id, shortName, 'Decenter', `±${grade.decenterUm}µm`, (t, s) => {
        t.y = (t.y || 0) + s * decMm;
      });
      testParam(el.id, shortName, 'Wedge', `±${grade.wedgeArcmin}′`, (t, s) => {
        t.tiltY1Deg = (t.tiltY1Deg || 0) + s * wedgeDeg;
      });
      testParam(el.id, shortName, `Index (${el.glass1 || 'G1'})`, `±${dnTol.toFixed(4)}`, (t, s) => {
        t.dn1 = (t.dn1 || 0) + s * dnTol;
      });
      testParam(el.id, shortName, `Index (${el.glass2 || 'G2'})`, `±${dnTol.toFixed(4)}`, (t, s) => {
        t.dn2 = (t.dn2 || 0) + s * dnTol;
      });
    } else if (el.type === 'zoneplate') {
      testParam(el.id, shortName, 'Decenter', `±${grade.decenterUm}µm`, (t, s) => {
        t.y = (t.y || 0) + s * decMm;
      });
      testParam(el.id, shortName, 'Air Gap', `±${grade.spacingUm}µm`, (t, s) => {
        t.x += s * dMm;
      });
    }
  }

  items.sort((a, b) => b.deltaRmsUm - a.deltaRmsUm);
  return items;
}

function tolPercentile(sortedAsc, p) {
  if (!sortedAsc || sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = Math.max(0, Math.min(sortedAsc.length - 1, p * (sortedAsc.length - 1)));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

/**
 * Run a deterministic seeded Mechanical Tolerance Monte-Carlo simulation.
 *
 * @param {Array} elements - Nominal optical bench elements
 * @param {Object} [options]
 * @param {number} [options.sensorX=100] - Nominal sensor plane coordinate (mm)
 * @param {Object} [options.source] - Optical source config
 * @param {string} [options.grade='precision'] - 'commercial' | 'precision' | 'aerospace'
 * @param {number} [options.trials=100] - Number of Monte-Carlo trial lenses (clamped 20..300)
 * @param {number} [options.seed=20260419] - Deterministic PRNG seed
 * @param {number|null} [options.rmsSpecUm=null] - Optional pass/fail RMS threshold (µm); auto-derived if omitted
 * @param {boolean} [options.compensateFocus=false] - Optional back-focus shim compensator
 * @param {boolean} [options.includeSensitivity=true] - Compute OAT sensitivity ranking
 */
export function runToleranceMonteCarlo(elements, options = {}) {
  const sensorX = Number.isFinite(options.sensorX) ? options.sensorX : 100;
  const beamHeight = options.source?.beamHeight ?? options.beamHeight ?? 30;
  const source = options.source ?? { x: -22, y: 0, beamHeight };
  const grade = tolGetGrade(options.grade);
  const trials = Math.max(20, Math.min(300, Math.round(options.trials ?? 100)));
  const seed = Number.isFinite(options.seed) ? (options.seed >>> 0) : 20260419;
  const rings = options.rings ?? 3;
  const wavelengths = options.wavelengths ?? [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C];
  const compensateFocus = Boolean(options.compensateFocus);
  const includeSensitivity = options.includeSensitivity !== false;

  if (!tolHasAxialImagingOptics(elements)) {
    return {
      valid: false,
      reason: 'Active bench has no axial focusing optics for tolerance Monte-Carlo.',
      grade,
      trials: 0,
      seed,
      compensateFocus,
      nominalRmsUm: 0,
      rmsSpecUm: 0,
      minRmsUm: 0,
      meanRmsUm: 0,
      stdRmsUm: 0,
      p50RmsUm: 0,
      p90RmsUm: 0,
      worstRmsUm: 0,
      yieldPct: 0,
      passCount: 0,
      meanMtf50: 0,
      samples: [],
      histogram: [],
      sensitivities: [],
    };
  }

  // Evaluate nominal baseline
  const nomEval = tolEvaluateSystemRms(elements, sensorX, source, {
    rings,
    wavelengths,
    compensateFocus: false,
  });
  if (!Number.isFinite(nomEval.rmsUm)) {
    return {
      valid: false,
      reason: 'No primary rays reached sensor plane on nominal system.',
      grade,
      trials: 0,
      seed,
      compensateFocus,
      nominalRmsUm: 0,
      rmsSpecUm: 0,
      minRmsUm: 0,
      meanRmsUm: 0,
      stdRmsUm: 0,
      p50RmsUm: 0,
      p90RmsUm: 0,
      worstRmsUm: 0,
      yieldPct: 0,
      passCount: 0,
      meanMtf50: 0,
      samples: [],
      histogram: [],
      sensitivities: [],
    };
  }

  const nominalRmsUm = nomEval.rmsUm;
  // Manufacturing pass/fail spec: stay within +35% + 6 µm of nominal spot (min 15 µm) unless overridden
  const rmsSpecUm = Number.isFinite(options.rmsSpecUm) && options.rmsSpecUm > 0
    ? options.rmsSpecUm
    : Math.max(nominalRmsUm * 1.35 + 6.0, 15.0);

  const rng = createSeededRng(seed);
  const rmsSamples = [];
  let sumRms = 0;
  let sumMtf = 0;
  let passCount = 0;

  for (let i = 0; i < trials; i++) {
    const perturbed = tolBuildPerturbedSystem(elements, sensorX, grade, rng);
    const res = tolEvaluateSystemRms(perturbed.elements, perturbed.sensorX, source, {
      rings,
      wavelengths,
      compensateFocus,
    });
    // If extreme commercial perturbation caused severe vignetting/miss, assign conservative fail RMS
    const rmsVal = Number.isFinite(res.rmsUm) ? res.rmsUm : Math.max(rmsSpecUm * 2.5, nominalRmsUm * 4.0);
    rmsSamples.push(rmsVal);
    sumRms += rmsVal;
    sumMtf += Number.isFinite(res.mtf50) ? res.mtf50 : 0;
    if (rmsVal <= rmsSpecUm) passCount++;
  }

  const sorted = [...rmsSamples].sort((a, b) => a - b);
  const minRmsUm = sorted[0];
  const worstRmsUm = sorted[sorted.length - 1];
  const meanRmsUm = sumRms / trials;
  const p50RmsUm = tolPercentile(sorted, 0.50);
  const p90RmsUm = tolPercentile(sorted, 0.90);

  let varSum = 0;
  for (let i = 0; i < rmsSamples.length; i++) {
    const d = rmsSamples[i] - meanRmsUm;
    varSum += d * d;
  }
  const stdRmsUm = Math.sqrt(varSum / trials);
  const yieldPct = (passCount / trials) * 100;
  const meanMtf50 = sumMtf / trials;

  // Build 14-bin RMS histogram
  const binCount = 14;
  const histMin = Math.min(minRmsUm, nominalRmsUm) * 0.96;
  const histMax = Math.max(worstRmsUm, rmsSpecUm * 1.08, histMin + 5.0);
  const binWidth = (histMax - histMin) / binCount;
  const histogram = [];
  for (let b = 0; b < binCount; b++) {
    const startUm = histMin + b * binWidth;
    const endUm = startUm + binWidth;
    histogram.push({
      startUm,
      endUm,
      centerUm: 0.5 * (startUm + endUm),
      count: 0,
      passesSpec: 0.5 * (startUm + endUm) <= rmsSpecUm,
    });
  }
  for (let i = 0; i < rmsSamples.length; i++) {
    let idx = Math.floor((rmsSamples[i] - histMin) / binWidth);
    if (idx < 0) idx = 0;
    if (idx >= binCount) idx = binCount - 1;
    histogram[idx].count++;
  }

  const sensitivities = includeSensitivity
    ? computeToleranceSensitivities(elements, sensorX, grade, nominalRmsUm, {
        source,
        rings,
        wavelengths,
        compensateFocus,
      })
    : [];

  return {
    valid: true,
    grade,
    trials,
    seed,
    compensateFocus,
    nominalRmsUm,
    nominalMtf50: nomEval.mtf50,
    rmsSpecUm,
    minRmsUm,
    meanRmsUm,
    stdRmsUm,
    p50RmsUm,
    p90RmsUm,
    worstRmsUm,
    yieldPct,
    passCount,
    meanMtf50,
    samples: rmsSamples,
    histogram,
    sensitivities,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Dark-Lab Canvas2D Renderers (Thermal Focus Shift Curve & RMS Histogram)
// ═══════════════════════════════════════════════════════════════════════════

function tolSetupCanvas(canvas) {
  if (!canvas) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(120, Math.round(canvas.clientWidth || canvas.width || 300));
  const h = Math.max(80, Math.round(canvas.clientHeight || canvas.height || 140));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

/**
 * Render the dark-lab Thermal Focus Shift Δf(T) & Net Sensor Defocus Curve (-40°C..+85°C).
 */
export function renderThermalFocusChart(canvas, thermalResult) {
  const setup = tolSetupCanvas(canvas);
  if (!setup) return;
  const { ctx, w, h } = setup;

  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  if (!thermalResult || !thermalResult.valid || !thermalResult.sweep || thermalResult.sweep.length < 2) {
    ctx.fillStyle = 'rgba(154, 178, 210, 0.72)';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(
      thermalResult?.reason || 'Load an axial lens preset for thermal focus analysis',
      w * 0.5,
      h * 0.5 + 3
    );
    ctx.textAlign = 'left';
    return;
  }

  const padL = 44;
  const padR = 12;
  const padT = 18;
  const padB = 22;
  const pw = Math.max(40, w - padL - padR);
  const ph = Math.max(30, h - padT - padB);

  const sweep = thermalResult.sweep;
  const compareSweep = thermalResult.compareSweep || [];
  const dofUm = thermalResult.rayleighDofUm || 20;

  let maxAbsY = Math.max(dofUm * 1.35, 15);
  for (const pt of sweep) {
    maxAbsY = Math.max(maxAbsY, Math.abs(pt.opticalFocusShiftUm), Math.abs(pt.netDefocusUm));
  }
  for (const pt of compareSweep) {
    maxAbsY = Math.max(maxAbsY, Math.abs(pt.netDefocusUm));
  }
  maxAbsY *= 1.15;

  const mapX = (t) => padL + ((t - THERMAL_MIN_C) / (THERMAL_MAX_C - THERMAL_MIN_C)) * pw;
  const mapY = (um) => padT + ph * 0.5 - (um / maxAbsY) * (ph * 0.5);

  // Shaded Rayleigh ±DOF band
  const yDofTop = Math.max(padT, mapY(dofUm));
  const yDofBot = Math.min(padT + ph, mapY(-dofUm));
  ctx.fillStyle = 'rgba(94, 242, 200, 0.08)';
  ctx.fillRect(padL, yDofTop, pw, Math.max(1, yDofBot - yDofTop));
  ctx.strokeStyle = 'rgba(94, 242, 200, 0.24)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(padL, yDofTop);
  ctx.lineTo(padL + pw, yDofTop);
  ctx.moveTo(padL, yDofBot);
  ctx.lineTo(padL + pw, yDofBot);
  ctx.stroke();
  ctx.setLineDash([]);

  // Grid & axes
  ctx.strokeStyle = 'rgba(138, 174, 222, 0.14)';
  ctx.lineWidth = 1;
  for (const tickT of [-40, -10, 20, 50, 85]) {
    const gx = mapX(tickT);
    ctx.beginPath();
    ctx.moveTo(gx, padT);
    ctx.lineTo(gx, padT + ph);
    ctx.stroke();
  }
  // Zero horizontal line
  const y0 = mapY(0);
  ctx.strokeStyle = 'rgba(175, 204, 240, 0.32)';
  ctx.beginPath();
  ctx.moveTo(padL, y0);
  ctx.lineTo(padL + pw, y0);
  ctx.stroke();

  // Comparison barrel ghost curve (Invar or Al)
  if (compareSweep.length >= 2) {
    ctx.strokeStyle = 'rgba(180, 140, 255, 0.45)';
    ctx.lineWidth = 1.1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    compareSweep.forEach((p, idx) => {
      const px = mapX(p.temperatureC);
      const py = mapY(p.netDefocusUm);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Pure optical focus shift curve Δf_opt(T) (dashed amber)
  ctx.strokeStyle = 'rgba(255, 190, 102, 0.78)';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  sweep.forEach((p, idx) => {
    const px = mapX(p.temperatureC);
    const py = mapY(p.opticalFocusShiftUm);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.setLineDash([]);

  // Active barrel Net Sensor Defocus curve Δz_net(T) (solid glowing)
  const activeColor = thermalResult.barrel?.color || '#5ef2c8';
  ctx.strokeStyle = activeColor;
  ctx.lineWidth = 2.1;
  ctx.beginPath();
  sweep.forEach((p, idx) => {
    const px = mapX(p.temperatureC);
    const py = mapY(p.netDefocusUm);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  // Active temperature cursor & marker dot
  const curT = thermalResult.temperatureC;
  const curX = mapX(curT);
  const curY = mapY(thermalResult.current.netDefocusUm);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(curX, padT);
  ctx.lineTo(curX, padT + ph);
  ctx.stroke();

  ctx.fillStyle = thermalResult.withinDOF ? '#5ef2c8' : '#ff7b89';
  ctx.beginPath();
  ctx.arc(curX, curY, 4.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Y-axis ticks (µm)
  ctx.fillStyle = 'rgba(175, 200, 232, 0.78)';
  ctx.font = '8.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  const fmtUm = (v) => (Math.abs(v) >= 100 ? `${v >= 0 ? '+' : ''}${Math.round(v)}` : `${v >= 0 ? '+' : ''}${v.toFixed(0)}`);
  ctx.fillText(`${fmtUm(maxAbsY)}µm`, padL - 4, padT + 7);
  ctx.fillText('0', padL - 4, y0 + 3);
  ctx.fillText(`${fmtUm(-maxAbsY)}µm`, padL - 4, padT + ph - 1);

  // X-axis ticks (°C)
  ctx.textAlign = 'center';
  for (const tickT of [-40, -10, 20, 50, 85]) {
    ctx.fillText(`${tickT > 0 ? '+' : ''}${tickT}°`, mapX(tickT), h - 6);
  }

  // Top legend
  ctx.textAlign = 'left';
  ctx.font = '8.2px "JetBrains Mono", monospace';
  ctx.fillStyle = activeColor;
  ctx.fillText(`━ Net (${thermalResult.barrel.symbol})`, padL + 2, 11);
  ctx.fillStyle = 'rgba(255, 190, 102, 0.9)';
  ctx.fillText('╌ Optical Δf', padL + 78, 11);
  ctx.fillStyle = 'rgba(180, 140, 255, 0.85)';
  ctx.fillText(`┈ ${thermalResult.compareBarrel.symbol}`, padL + 150, 11);
  ctx.fillStyle = 'rgba(94, 242, 200, 0.8)';
  ctx.textAlign = 'right';
  ctx.fillText(`±DOF ${dofUm.toFixed(0)}µm`, w - padR, 11);
  ctx.textAlign = 'left';
}

/**
 * Render the dark-lab Monte-Carlo RMS Spot Distribution Histogram with Nom / P50 / P90 / Spec markers.
 */
export function renderToleranceHistogramCanvas(canvas, mcResult) {
  const setup = tolSetupCanvas(canvas);
  if (!setup) return;
  const { ctx, w, h } = setup;

  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, w, h);

  if (!mcResult || !mcResult.valid || !mcResult.histogram || mcResult.histogram.length === 0) {
    ctx.fillStyle = 'rgba(154, 178, 210, 0.72)';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(
      mcResult?.reason || 'Click Run Monte-Carlo to simulate manufacturing yield',
      w * 0.5,
      h * 0.5 + 3
    );
    ctx.textAlign = 'left';
    return;
  }

  const padL = 30;
  const padR = 12;
  const padT = 20;
  const padB = 22;
  const pw = Math.max(40, w - padL - padR);
  const ph = Math.max(30, h - padT - padB);

  const bins = mcResult.histogram;
  const minX = bins[0].startUm;
  const maxX = bins[bins.length - 1].endUm;
  const spanX = Math.max(1e-3, maxX - minX);
  let maxCount = 1;
  for (const b of bins) {
    if (b.count > maxCount) maxCount = b.count;
  }

  const mapX = (val) => padL + Math.max(0, Math.min(1, (val - minX) / spanX)) * pw;
  const mapY = (cnt) => padT + ph - (cnt / maxCount) * ph;

  // Baseline grid
  ctx.strokeStyle = 'rgba(138, 174, 222, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT + ph);
  ctx.lineTo(padL + pw, padT + ph);
  ctx.moveTo(padL, padT + ph * 0.5);
  ctx.lineTo(padL + pw, padT + ph * 0.5);
  ctx.stroke();

  // Histogram bars
  const barSlot = pw / bins.length;
  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    if (b.count <= 0) continue;
    const bx = padL + i * barSlot + 1;
    const bw = Math.max(2, barSlot - 2);
    const by = mapY(b.count);
    const bh = padT + ph - by;
    ctx.fillStyle = b.passesSpec
      ? 'rgba(94, 242, 200, 0.58)'
      : 'rgba(255, 107, 122, 0.62)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = b.passesSpec
      ? 'rgba(135, 255, 224, 0.88)'
      : 'rgba(255, 150, 162, 0.9)';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(bx + 0.4, by + 0.4, Math.max(1, bw - 0.8), Math.max(1, bh - 0.8));
  }

  // Reference vertical lines: Nominal, P90, Spec
  const drawMarker = (val, label, color, topOffset) => {
    const mx = mapX(val);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.moveTo(mx, padT);
    ctx.lineTo(mx, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = color;
    ctx.font = '8px "JetBrains Mono", monospace';
    ctx.textAlign = mx > padL + pw - 36 ? 'right' : (mx < padL + 28 ? 'left' : 'center');
    ctx.fillText(label, mx, topOffset);
  };

  drawMarker(mcResult.nominalRmsUm, 'Nom', '#58b4ff', 10);
  drawMarker(mcResult.p90RmsUm, 'P90', '#ffbe66', 18);
  drawMarker(mcResult.rmsSpecUm, `Spec ${mcResult.rmsSpecUm.toFixed(0)}µm`, '#ff6b8b', 10);

  // Y-axis count label
  ctx.fillStyle = 'rgba(175, 200, 232, 0.72)';
  ctx.font = '8px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${maxCount}`, padL - 4, padT + 7);
  ctx.fillText('0', padL - 4, padT + ph);

  // X-axis µm ticks
  ctx.textAlign = 'center';
  const midX = 0.5 * (minX + maxX);
  ctx.fillText(`${minX.toFixed(0)}µm`, padL + 8, h - 6);
  ctx.fillText(`${midX.toFixed(0)}µm`, padL + pw * 0.5, h - 6);
  ctx.fillText(`${maxX.toFixed(0)}µm`, padL + pw - 8, h - 6);
  ctx.textAlign = 'left';
}
