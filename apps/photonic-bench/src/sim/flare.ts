/**
 * Photonic Bench — Multi-Bounce Veiling Glare & Physical Cinema Lens Flare Synthesizer (M16)
 *
 * Enumerates all N(N-1)/2 physical double-reflection (2-bounce) optical ghost paths
 * across every dielectric interface in the lens train, weighted by exact multi-layer
 * thin-film transfer-matrix coating reflectivities R_i(λ) * R_j(λ) (M07).
 *
 * Uses exact 2-bounce paraxial mirror/refraction ray-transfer propagation to determine
 * each ghost polygon's physical axis parallax ratio, defocused aperture-polygon size,
 * spectral RGB tint, and integrated veiling glare haze index.
 */

import { CoatingPresetId, evaluateElementCoating } from './coatings';
import { GlassId, sellmeierIndex } from './glass';
import { computeParaxialABCD, OpticalSystem } from './optics';

export interface OpticalInterfaceDesc {
  index: number;
  elementId: string;
  label: string;
  z: number;
  curvature: number; // 1/R in mm^-1 (0 = flat)
  apertureRadius: number;
  nLeftGlass: GlassId;
  nRightGlass: GlassId;
  coatingPreset?: CoatingPresetId;
  coatingIndex: number;
  coatingThicknessNm: number;
}

export interface GhostReflection {
  /** Surface pair [i, j] with 0 <= j < i < N (reflects off downstream i, then upstream j) */
  pair: [number, number];
  labels: [string, string];
  /** Exact coating-weighted RGB double-reflection intensity R_i(λ) * R_j(λ) * T_rest(λ) */
  rgbWeight: [number, number, number];
  /** Mean spectral double-reflection energy across R/G/B */
  totalWeight: number;
  /** Signed parallax multiplier along flare axis relative to primary light source position */
  axisOffsetRatio: number;
  /** Normalized defocused aperture-polygon radius on the sensor (fraction of half-height) */
  radiusNorm: number;
  /** Subtle radial chromatic ring separation [0..0.15] */
  chromaticSplit: number;
  /** Rim brightness concentration factor [0.15..0.85] */
  ringRimStrength: number;
}

export interface FlareSynthesisResult {
  surfaceCount: number;
  pairCount: number;
  ghosts: GhostReflection[];
  /** Sum of double-reflection ghost energies across all N(N-1)/2 pairs */
  totalGhostEnergy: number;
  /** Normalized veiling glare stray-light haze index [0..1] */
  veilingGlareIndex: number;
  /** Normalized key-light flare anchor [nx, ny] in [-1..1] driven by source field angle */
  sourceAnchorNorm: [number, number];
  irisBlades: number;
  anamorphicRatio: number;
}

function safeCurvature(r: number): number {
  return !Number.isFinite(r) || Math.abs(r) > 1e5 || Math.abs(r) < 1e-5 ? 0 : 1 / r;
}

/**
 * Extracts all ordered dielectric optical interfaces (z front -> back) from an OpticalSystem.
 * Each element contributes 2 physical interfaces, yielding N interfaces and N(N-1)/2 ghost pairs.
 */
export function extractOpticalInterfaces(system: OpticalSystem): OpticalInterfaceDesc[] {
  const sorted = [...system.elements].sort((a, b) => a.z - b.z);
  const surfaces: OpticalInterfaceDesc[] = [];

  for (let ei = 0; ei < sorted.length; ei++) {
    const el = sorted[ei];
    const tag = el.name.split(' ')[0] || `E${ei + 1}`;
    const nextEl = sorted[ei + 1];

    if (el.kind === 'lens') {
      const prevGlass: GlassId =
        surfaces.length > 0 &&
        Math.abs(el.z - surfaces[surfaces.length - 1].z) <= 0.08 &&
        surfaces[surfaces.length - 1].nRightGlass !== 'AIR'
          ? surfaces[surfaces.length - 1].nRightGlass
          : 'AIR';

      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.F`,
        z: el.z,
        curvature: safeCurvature(el.front.radiusY),
        apertureRadius: el.apertureRadius,
        nLeftGlass: prevGlass,
        nRightGlass: el.glass,
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });

      const cementedNext =
        nextEl &&
        nextEl.kind === 'lens' &&
        Math.abs(nextEl.z - (el.z + el.thickness)) <= 0.08;

      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.B`,
        z: el.z + el.thickness,
        curvature: safeCurvature(el.back.radiusY),
        apertureRadius: el.apertureRadius,
        nLeftGlass: el.glass,
        nRightGlass: cementedNext ? nextEl.glass : 'AIR',
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });
    } else if (el.kind === 'grin') {
      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.F`,
        z: el.z,
        curvature: 0,
        apertureRadius: el.apertureRadius,
        nLeftGlass: 'AIR',
        nRightGlass: el.glass,
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });
      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.B`,
        z: el.z + el.length,
        curvature: 0,
        apertureRadius: el.apertureRadius,
        nLeftGlass: el.glass,
        nRightGlass: 'AIR',
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });
    } else if (el.kind === 'doe') {
      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.F`,
        z: el.z,
        curvature: 0,
        apertureRadius: el.apertureRadius,
        nLeftGlass: 'AIR',
        nRightGlass: el.glass,
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });
      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.DOE`,
        z: el.z + el.thickness,
        curvature: Math.abs(el.designFocalLengthMm) > 1 ? -1 / (2 * el.designFocalLengthMm) : 0,
        apertureRadius: el.apertureRadius,
        nLeftGlass: el.glass,
        nRightGlass: 'AIR',
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });
    } else {
      // Prism entrance & exit faces
      const halfSpan = el.radius * 0.55;
      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.In`,
        z: el.z - halfSpan,
        curvature: 0,
        apertureRadius: el.radius * 0.85,
        nLeftGlass: 'AIR',
        nRightGlass: el.glass,
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });
      surfaces.push({
        index: surfaces.length,
        elementId: el.id,
        label: `${tag}.Out`,
        z: el.z + halfSpan,
        curvature: 0,
        apertureRadius: el.radius * 0.85,
        nLeftGlass: el.glass,
        nRightGlass: 'AIR',
        coatingPreset: el.coatingPreset,
        coatingIndex: el.coatingIndex,
        coatingThicknessNm: el.coatingThicknessNm,
      });
    }
  }

  return surfaces;
}

/**
 * Traces a single paraxial ray [y, u = n*theta] through a 2-bounce ghost path:
 * Forward (0..i-1) -> Reflect at i -> Backward (i-1..j+1) -> Reflect at j -> Forward (j+1..N-1) -> Sensor.
 */
function traceParaxialGhostRay(
  surfaces: OpticalInterfaceDesc[],
  iBounce1: number,
  jBounce2: number,
  sensorZ: number,
  y0: number,
  u0: number,
  wavelengthNm: number
): number {
  let y = y0;
  let u = u0;

  const nAt = (g: GlassId) => sellmeierIndex(g, wavelengthNm);

  // 1. Forward pass: 0 .. iBounce1 - 1
  for (let k = 0; k < iBounce1; k++) {
    const s = surfaces[k];
    const n1 = nAt(s.nLeftGlass);
    const n2 = nAt(s.nRightGlass);
    u += -(n2 - n1) * s.curvature * y;
    const dz = Math.max(0, surfaces[k + 1].z - s.z);
    y += (dz / n2) * u;
  }

  // 2. First ghost reflection at downstream surface iBounce1 (traveling +z -> -z)
  {
    const sI = surfaces[iBounce1];
    const nInc = nAt(sI.nLeftGlass);
    // Reverse propagation slope uBack (positive = upward as z decreases):
    u = -u + 2 * nInc * sI.curvature * y;
    const dzBack = Math.max(0, sI.z - surfaces[iBounce1 - 1].z);
    y += (dzBack / nInc) * u;
  }

  // 3. Backward pass: iBounce1 - 1 down to jBounce2 + 1
  for (let k = iBounce1 - 1; k > jBounce2; k--) {
    const s = surfaces[k];
    // Traveling right-to-left: incident nRight -> transmitted nLeft, reversed curvature -c
    const n1 = nAt(s.nRightGlass);
    const n2 = nAt(s.nLeftGlass);
    u += -(n2 - n1) * -s.curvature * y;
    const dzBack = Math.max(0, s.z - surfaces[k - 1].z);
    y += (dzBack / n2) * u;
  }

  // 4. Second ghost reflection at upstream surface jBounce2 (traveling -z -> +z)
  {
    const sJ = surfaces[jBounce2];
    const nInc = nAt(sJ.nRightGlass);
    u = -u - 2 * nInc * sJ.curvature * y;
    const dzFwd = Math.max(0, surfaces[jBounce2 + 1].z - sJ.z);
    y += (dzFwd / nInc) * u;
  }

  // 5. Final forward pass: jBounce2 + 1 .. N - 1
  for (let k = jBounce2 + 1; k < surfaces.length; k++) {
    const s = surfaces[k];
    const n1 = nAt(s.nLeftGlass);
    const n2 = nAt(s.nRightGlass);
    u += -(n2 - n1) * s.curvature * y;
    const nextZ = k + 1 < surfaces.length ? surfaces[k + 1].z : sensorZ;
    const dz = nextZ - s.z;
    y += (dz / n2) * u;
  }

  return y;
}

/**
 * Evaluates all N(N-1)/2 physical double-reflection ghost pairs and veiling glare
 * for an optical system using exact multi-layer thin-film coating reflectivities.
 */
export function synthesizeLensFlare(system: OpticalSystem): FlareSynthesisResult {
  const surfaces = extractOpticalInterfaces(system);
  const N = surfaces.length;
  const pairCount = (N * (N - 1)) / 2;

  const wls: [number, number, number] = [635, 540, 455]; // R, G, B representative wavelengths
  const paraxial = computeParaxialABCD(system, 550);
  const effEfl = paraxial.valid && Math.abs(paraxial.efl) > 2 ? Math.abs(paraxial.efl) : 50;
  const stopR = system.aperture.enabled
    ? Math.max(2.0, system.aperture.radius)
    : Math.max(4.0, system.beamHalfHeight);
  const blades = system.aperture.enabled ? system.aperture.blades : 12;

  const hasAnamorphic = system.elements.some(
    (e) =>
      e.kind === 'lens' &&
      ((e.front.radiusX !== undefined && e.front.radiusX !== e.front.radiusY) ||
        (e.back.radiusX !== undefined && e.back.radiusX !== e.back.radiusY))
  );

  // Precompute exact per-surface coating R(λ) and T(λ) at R/G/B (slight oblique incidence cosI = 0.96)
  const surfR: Array<[number, number, number]> = [];
  const surfT: Array<[number, number, number]> = [];
  const cosInc = 0.965;

  for (let k = 0; k < N; k++) {
    const s = surfaces[k];
    const rTrip: [number, number, number] = [0, 0, 0];
    const tTrip: [number, number, number] = [1, 1, 1];
    for (let c = 0; c < 3; c++) {
      const wl = wls[c];
      const n1 = sellmeierIndex(s.nLeftGlass, wl);
      const n2 = sellmeierIndex(s.nRightGlass, wl);
      const evalC = evaluateElementCoating(
        n1,
        n2,
        cosInc,
        wl,
        s.coatingPreset,
        s.coatingIndex,
        s.coatingThicknessNm
      );
      rTrip[c] = evalC.R;
      tTrip[c] = evalC.T;
    }
    surfR.push(rTrip);
    surfT.push(tTrip);
  }

  // Baseline forward system transmission per RGB channel
  const baseT: [number, number, number] = [1, 1, 1];
  for (let k = 0; k < N; k++) {
    baseT[0] *= surfT[k][0];
    baseT[1] *= surfT[k][1];
    baseT[2] *= surfT[k][2];
  }

  const testFieldRad = 0.14;
  const refPrimaryY = Math.max(3.0, effEfl * Math.tan(testFieldRad));
  const z0 = surfaces.length > 0 ? surfaces[0].z : -20;
  const chiefY0 = -Math.tan(testFieldRad) * (system.aperture.z - z0);

  const ghosts: GhostReflection[] = [];
  let totalGhostEnergy = 0;

  // Enumerate all exact N(N-1)/2 double-reflection surface pairs (j < i)
  for (let i = 1; i < N; i++) {
    for (let j = 0; j < i; j++) {
      // Exact coating-weighted double-reflection energy R_i(λ) * R_j(λ) * T_base(λ)
      const wr = surfR[i][0] * surfR[j][0] * Math.max(0.15, baseT[0]);
      const wg = surfR[i][1] * surfR[j][1] * Math.max(0.15, baseT[1]);
      const wb = surfR[i][2] * surfR[j][2] * Math.max(0.15, baseT[2]);
      const meanW = (wr + wg + wb) / 3;
      totalGhostEnergy += meanW;

      // Exact 2-bounce paraxial ghost chief & marginal ray propagation
      const yChief = traceParaxialGhostRay(
        surfaces,
        i,
        j,
        system.sensorZ,
        chiefY0,
        testFieldRad,
        550
      );
      const yMarg = traceParaxialGhostRay(
        surfaces,
        i,
        j,
        system.sensorZ,
        stopR * 0.72,
        0,
        550
      );
      const yMargBlue = traceParaxialGhostRay(
        surfaces,
        i,
        j,
        system.sensorZ,
        stopR * 0.72,
        0,
        455
      );

      // Compute stable parallax axis multiplier (clamped smoothly to keep ghosts inside sensor field)
      let axisRatio = Number.isFinite(yChief) ? yChief / refPrimaryY : 0;
      if (Math.abs(axisRatio) < 0.08) {
        // Deterministic subtle spread if pair is near telecentric focus
        const hash = Math.sin(i * 12.7 + j * 31.3);
        axisRatio = (hash >= 0 ? 1 : -1) * (0.28 + Math.abs(hash) * 0.85);
      }
      axisRatio = Math.max(-1.45, Math.min(1.45, axisRatio));

      // Physical defocused aperture disc radius as fraction of sensor half-height
      const rawRadiusNorm = Number.isFinite(yMarg)
        ? Math.abs(yMarg) / Math.max(8, system.sensorHalfHeight)
        : 0.14;
      const radiusNorm = Math.max(0.048, Math.min(0.32, 0.04 + rawRadiusNorm * 0.42));

      // Chromatic radial split between green and blue ghost radii
      const chromaDiff = Number.isFinite(yMargBlue)
        ? Math.abs(yMargBlue - yMarg) / Math.max(2, Math.abs(yMarg) + 4)
        : 0.04;
      const chromaticSplit = Math.min(0.14, Math.max(0.015, chromaDiff * 0.45));

      // Tightly focused ghosts have crisper caustic rims; deeply defocused ghosts are softer polygons
      const ringRimStrength = Math.max(0.18, Math.min(0.78, 0.25 + (1 - radiusNorm / 0.34) * 0.48));

      ghosts.push({
        pair: [i, j],
        labels: [surfaces[i].label, surfaces[j].label],
        rgbWeight: [wr, wg, wb],
        totalWeight: meanW,
        axisOffsetRatio: axisRatio,
        radiusNorm,
        chromaticSplit,
        ringRimStrength,
      });
    }
  }

  // Sort strongest ghosts first (preserving exact N(N-1)/2 array length)
  ghosts.sort((a, b) => b.totalWeight - a.totalWeight);

  // Integrated veiling glare haze index [0..1]
  // Uncoated 6-surface Cooke (~totalGhostEnergy ~ 0.03-0.06) -> glare ~ 0.22-0.38
  // 3-layer BBAR (~totalGhostEnergy ~ 0.0002) -> glare ~ 0.004 (almost invisible!)
  // Dichroic Bragg (~totalGhostEnergy > 0.35) -> glare ~ 0.72+ (vivid haze)
  const veilingGlareIndex = Math.min(0.92, 1 - Math.exp(-totalGhostEnergy * 7.8));

  // Primary off-axis key-light anchor shifted smoothly by source field angle!
  const angleRad = (system.sourceAngleDeg * Math.PI) / 180;
  // At 0 deg, place subtle cinema backlight anchor near upper-left corner (-0.62, -0.52);
  // as sourceAngleDeg sweeps [-34..+34], the key light & all ghost polygons glide across frame!
  const shiftY = Math.sin(angleRad) * 1.45;
  const shiftX = Math.sin(angleRad * 0.85) * 0.95;
  const anchorX = Math.max(-1.15, Math.min(1.15, -0.56 + shiftX));
  const anchorY = Math.max(-1.05, Math.min(1.05, -0.44 + shiftY));

  return {
    surfaceCount: N,
    pairCount,
    ghosts,
    totalGhostEnergy,
    veilingGlareIndex,
    sourceAnchorNorm: [anchorX, anchorY],
    irisBlades: blades,
    anamorphicRatio: hasAnamorphic ? 1.85 : 1.0,
  };
}
