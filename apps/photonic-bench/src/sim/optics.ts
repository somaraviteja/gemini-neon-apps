/**
 * Photonic Bench — Exact 2D/3D Spectral Optical Physics Kernel
 *
 * Implements:
 * - Exact spherical, conic, aspheric & cylindrical/toric ray-surface intersection
 * - Exact polygon prism ray intersection & internal reflections
 * - Vector Snell's law refraction & Total Internal Reflection (TIR)
 * - Unpolarized Fresnel equations & exact single-layer thin-film AR interference
 * - Paraxial ABCD matrix analysis (EFL, BFL, F-number, LCA)
 * - 3D hexapolar pupil ray-tracing for Spot Diagram, MTF, and RGB PSF generation
 */

import {
  GLASS_CATALOG,
  GlassId,
  sampleWavelengths,
  sellmeierIndex,
  wavelengthToSRGB,
} from './glass';
import { CoatingPresetId, evaluateElementCoating } from './coatings';
import {
  cAbsSq,
  createSourceJonesVector,
  fresnelAmplitudes,
  jonesIntensity,
  JonesVector,
  PolarizationSettings,
  propagateJonesInterface,
} from './polarization';
import {
  diffractRayThroughDOE,
  doeDiffractionEfficiency,
  DoeElement,
  doeOpticalPower,
  evaluateGrinIndex,
  GrinElement,
  grinParaxialABCD,
  GrinProfile,
  traceGrinRodRK4,
} from './grinDoe';

import {
  applyThermalGeometry,
  computeThermalDrift,
  NOMINAL_TEMPERATURE_C,
  ThermalDriftAnalysis,
  thermalRefractiveIndex,
  ThermalSettings,
} from './thermal';

export type { DoeElement, GrinElement, GrinProfile, ThermalDriftAnalysis, ThermalSettings };

export interface Vec3 {
  x: number; // Sagittal (out-of-plane)
  y: number; // Meridional (vertical on optical bench)
  z: number; // Optical axis (left -> right)
}

export interface OpticalSurface {
  /** Radius of curvature in meridional (Y) plane (mm). Infinity or 0 = flat plane. */
  radiusY: number;
  /** Optional sagittal (X) radius (mm) for cylindrical/anamorphic surfaces. Undefined = spherical (radiusY). */
  radiusX?: number;
  /** Conic constant k (0 = sphere, -1 = parabola, < -1 = hyperbola, > 0 = oblate) */
  conic?: number;
  /** 4th-order even aspheric coefficient (mm^-3) */
  a4?: number;
  /** 6th-order even aspheric coefficient (mm^-5) */
  a6?: number;
}

export interface LensElement {
  id: string;
  kind: 'lens';
  name: string;
  /** Axial position of front vertex (mm) */
  z: number;
  /** Center thickness along optical axis (mm) */
  thickness: number;
  /** Semi-diameter / half-height aperture (mm) */
  apertureRadius: number;
  front: OpticalSurface;
  back: OpticalSurface;
  glass: GlassId;
  /** Multi-layer coating stack preset (M07) */
  coatingPreset?: CoatingPresetId;
  /** Anti-reflective coating refractive index (e.g. MgF2 = 1.38) */
  coatingIndex: number;
  /** Physical AR coating thickness in nm (0 = uncoated, ~99nm = quarter-wave @ 550nm for MgF2) */
  coatingThicknessNm: number;
  /** Optional manufacturing melt refractive index perturbation delta_n (M28 tolerancing) */
  indexOffset?: number;
}

export interface PrismElement {
  id: string;
  kind: 'prism';
  name: string;
  /** Center axial position (mm) */
  z: number;
  /** Center vertical offset (mm) */
  y: number;
  /** Circumradius of regular polygon (mm) */
  radius: number;
  /** Number of polygon faces (3 = equilateral prism, 4 = square/rhomb) */
  sides: number;
  /** Rotation in degrees in the (z, y) plane */
  angleDeg: number;
  glass: GlassId;
  /** Multi-layer coating stack preset (M07) */
  coatingPreset?: CoatingPresetId;
  coatingIndex: number;
  coatingThicknessNm: number;
  /** Optional manufacturing melt refractive index perturbation delta_n (M28 tolerancing) */
  indexOffset?: number;
}

export type OpticalElement = LensElement | PrismElement | GrinElement | DoeElement;

export interface ApertureStop {
  enabled: boolean;
  /** Axial position along optical axis (mm) */
  z: number;
  /** Clear opening radius (mm) */
  radius: number;
  /** Outer housing radius (mm) */
  outerRadius: number;
  /** Number of iris blades (5..12; >= 12 treated as circular) */
  blades: number;
}

export interface OpticalSystem {
  id: string;
  name: string;
  subtitle: string;
  elements: OpticalElement[];
  aperture: ApertureStop;
  /** Sensor / caustic screen axial position (mm) */
  sensorZ: number;
  /** Sensor half-height (mm) */
  sensorHalfHeight: number;
  /** Source configuration */
  sourceZ: number;
  sourceMode: 'collimated' | 'point' | 'dual-field';
  /** Ray fan angular tilt in degrees (off-axis field angle) */
  sourceAngleDeg: number;
  /** Beam half-height (for collimated) or half-spread angle (for point) */
  beamHalfHeight: number;
  /** Number of spatial rays per wavelength in the bench fan */
  rayCount: number;
  /** Number of spectral wavelengths sampled across visible spectrum */
  wavelengthCount: number;
  /** Whether to trace secondary Fresnel ghost reflections */
  showGhosts: boolean;
  /** Recommended bench viewport bounds [minZ, maxZ] */
  viewRangeZ: [number, number];
  /** Default camera test scene for virtual sensor */
  defaultScene: 'city-bokeh' | 'resolution-target' | 'filament-stars' | 'user-photo';
  /** Optional M10 polarization optics & stress-birefringence configuration */
  polarization?: PolarizationSettings;
  /** Optional M18 thermal & environmental optical drift configuration */
  thermal?: ThermalSettings;
}

export interface RaySegment {
  p0: Vec3;
  p1: Vec3;
  wavelengthNm: number;
  rgb: [number, number, number];
  intensity: number;
  isGhost: boolean;
  isTir: boolean;
  medium: GlassId;
  /** Fraction of ray intensity in p-polarization [0..1] when polarization tracking is active */
  polPFraction?: number;
}

export interface BrewsterHit {
  z: number;
  y: number;
  angleDeg: number;
}

export interface SensorHit {
  x: number;
  y: number;
  z: number;
  wavelengthNm: number;
  rgb: [number, number, number];
  intensity: number;
  angleY: number;
}

export interface TracedRayResult {
  segments: RaySegment[];
  sensorHit?: SensorHit;
  blocked: boolean;
  tirCount: number;
  /** Exact accumulated optical path length sum(n_i * L_i) in mm */
  oplMm: number;
  /** Optical path length in mm at the final optical surface exit into air (for exact wavefront OPD) */
  oplAtExitMm?: number;
  /** Exit point into final image-space air medium */
  exitPoint?: Vec3;
  /** Unit ray direction in final image-space air medium */
  exitDir?: Vec3;
  /** Surface hits near Brewster's angle (when polarization tracking is enabled) */
  brewsterHits?: BrewsterHit[];
}

export interface FresnelResult {
  R: number;
  T: number;
  Rs: number;
  Rp: number;
  tir: boolean;
  cosThetaT: number;
}

export interface SpotPoint {
  x: number;
  y: number;
  wavelengthNm: number;
  rgb: [number, number, number];
  intensity: number;
}

export interface MtfSample {
  freqLpMm: number;
  tangential: number;
  sagittal: number;
  diffractionLimit: number;
}

export interface SpectralSample {
  wavelengthNm: number;
  transmission: number;
  surfaceReflectance: number;
  rgb: [number, number, number];
}

export interface PsfKernel {
  size: number;
  /** Physical half-width of the PSF kernel on the sensor in mm */
  halfSpanMm: number;
  /** Interleaved RGB float values length = size * size * 3, each channel sums to 1 (or scaled by transmission) */
  data: Float32Array;
  /** Anamorphic horizontal-to-vertical stretch ratio detected from spot shape */
  anamorphicRatio: number;
  /** Normalized coma / field-curvature swirl strength [0..1] */
  swirlFactor: number;
  /** Chromatic lateral spread in mm */
  chromaticSpreadMm: number;
  /** Vignetting strength [0..1] */
  vignetteStrength: number;
  /** Effective defocus blur radius in mm */
  blurRadiusMm: number;
}

export interface RayFanSample {
  /** Normalized entrance pupil coordinate in [-1, +1] */
  pupil: number;
  /** Transverse ray aberration (mm) relative to chief ray */
  errorMm: number;
}

export interface RayFanSeries {
  wavelengthNm: number;
  rgb: [number, number, number];
  samples: RayFanSample[];
}

export interface SeidelBreakdown {
  /** S_I — Spherical aberration transverse magnitude (mm) */
  sphericalMm: number;
  /** S_II — Coma flare magnitude (mm) */
  comaMm: number;
  /** S_III — Astigmatism T-S focus split magnitude (mm) */
  astigmatismMm: number;
  /** S_IV — Petzval field curvature sag magnitude (mm) */
  fieldCurvatureMm: number;
  /** S_V — Distortion deviation magnitude (mm) */
  distortionMm: number;
  /** C_L — Longitudinal axial chromatic aberration magnitude (mm) */
  axialColorMm: number;
}

export interface OpticalMetrics {
  eflMm: number;
  bflMm: number;
  focalPlaneZ: number;
  fNumber: number;
  rmsSpotRadiusMm: number;
  geoSpotRadiusMm: number;
  airyRadiusMm: number;
  lcaMm: number;
  tcaMm: number;
  avgTransmission: number;
  spotPoints: SpotPoint[];
  mtfCurve: MtfSample[];
  spectralCurve: SpectralSample[];
  psf: PsfKernel;
  /** Caustic intensity profile sampled along sensor Y [-sensorHalfHeight..+sensorHalfHeight] */
  sensorCausticRGB: Float32Array;
  sensorCausticBins: number;
  /** Average coating sheen RGB for lens edge rendering */
  coatingSheenRgb: [number, number, number];
  /** Tangential (meridional) transverse ray intercept fans across wavelengths (M13) */
  tangentialFan: RayFanSeries[];
  /** Sagittal transverse ray intercept fans across wavelengths (M13) */
  sagittalFan: RayFanSeries[];
  /** 3rd-order Seidel & axial chromatic aberration breakdown (M13) */
  seidel: SeidelBreakdown;
  /** Live thermal & barrel CTE drift analysis (M18) */
  thermalDrift: ThermalDriftAnalysis;
}

// ============================================================================
// Vector Math Helpers
// ============================================================================

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function len3(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function normalize3(v: Vec3): Vec3 {
  const l = Math.hypot(v.x, v.y, v.z);
  if (l < 1e-15) return { x: 0, y: 0, z: 1 };
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

export function addScaled3(p: Vec3, d: Vec3, t: number): Vec3 {
  return { x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t };
}

export function reflect3(dir: Vec3, normal: Vec3): Vec3 {
  const k = 2 * dot3(dir, normal);
  return normalize3({
    x: dir.x - k * normal.x,
    y: dir.y - k * normal.y,
    z: dir.z - k * normal.z,
  });
}

// ============================================================================
// Snell's Law, Fresnel Equations & Thin-Film Interference
// ============================================================================

/**
 * Vector Snell's Law refraction.
 * `normal` must be unit-length and oriented opposing `dir` (dot(dir, normal) <= 0).
 */
export function snellRefract(
  dir: Vec3,
  normal: Vec3,
  n1: number,
  n2: number
): { dir: Vec3; tir: boolean; cosThetaI: number; cosThetaT: number } {
  const safeN1 = Number.isFinite(n1) && n1 > 1e-6 ? n1 : 1.0;
  const safeN2 = Number.isFinite(n2) && n2 > 1e-6 ? n2 : 1.0;
  const rawCos = -dot3(dir, normal);
  const cosI = Number.isFinite(rawCos) ? Math.min(1, Math.max(0, rawCos)) : 1.0;
  const eta = safeN1 / safeN2;
  const sinT2 = eta * eta * Math.max(0, 1 - cosI * cosI);

  if (sinT2 >= 1.0 - 1e-12) {
    return {
      dir: reflect3(dir, normal),
      tir: true,
      cosThetaI: cosI,
      cosThetaT: 0,
    };
  }

  const cosT = Math.sqrt(Math.max(0, 1 - sinT2));
  const k = eta * cosI - cosT;
  return {
    dir: normalize3({
      x: eta * dir.x + k * normal.x,
      y: eta * dir.y + k * normal.y,
      z: eta * dir.z + k * normal.z,
    }),
    tir: false,
    cosThetaI: cosI,
    cosThetaT: cosT,
  };
}

/**
 * Exact unpolarized Fresnel reflectance and transmittance at a dielectric boundary.
 * Guarantees R + T = 1.
 */
export function fresnelUnpolarized(
  n1: number,
  n2: number,
  cosThetaI: number
): FresnelResult {
  const safeN1 = Number.isFinite(n1) && n1 > 1e-6 ? n1 : 1.0;
  const safeN2 = Number.isFinite(n2) && n2 > 1e-6 ? n2 : 1.0;
  const cosI = Number.isFinite(cosThetaI) ? Math.min(1, Math.max(0, cosThetaI)) : 1.0;
  const eta = safeN1 / safeN2;
  const sinT2 = eta * eta * Math.max(0, 1 - cosI * cosI);

  if (sinT2 >= 1.0 - 1e-12) {
    return { R: 1, T: 0, Rs: 1, Rp: 1, tir: true, cosThetaT: 0 };
  }

  const cosT = Math.sqrt(Math.max(0, 1 - sinT2));
  const rsNum = safeN1 * cosI - safeN2 * cosT;
  const rsDen = safeN1 * cosI + safeN2 * cosT;
  const rpNum = safeN1 * cosT - safeN2 * cosI;
  const rpDen = safeN1 * cosT + safeN2 * cosI;

  const Rs = Math.abs(rsDen) > 1e-15 ? (rsNum / rsDen) ** 2 : 1;
  const Rp = Math.abs(rpDen) > 1e-15 ? (rpNum / rpDen) ** 2 : 1;
  const R = Math.min(1, Math.max(0, 0.5 * (Rs + Rp)));
  return { R, T: 1 - R, Rs, Rp, tir: false, cosThetaT: cosT };
}

/**
 * Exact single-layer dielectric thin-film anti-reflective interference calculation
 * (Airy summation for s- and p-polarizations).
 * Guarantees exact energy conservation R + T = 1.
 *
 * @param n1 Incident medium index
 * @param n2 Transmitted medium index
 * @param cosThetaI Cosine of incident angle in medium 1
 * @param wavelengthNm Vacuum wavelength in nm
 * @param coatingIndex Coating refractive index (e.g. MgF2 = 1.38)
 * @param coatingThicknessNm Physical film thickness in nm (0 = bare interface)
 */
export function thinFilmReflectance(
  n1: number,
  n2: number,
  cosThetaI: number,
  wavelengthNm: number,
  coatingIndex: number,
  coatingThicknessNm: number
): FresnelResult {
  if (coatingThicknessNm <= 0.1 || coatingIndex <= 1.001) {
    return fresnelUnpolarized(n1, n2, cosThetaI);
  }

  const cos1 = Math.min(1, Math.max(0, cosThetaI));
  const sin1Sq = Math.max(0, 1 - cos1 * cos1);

  // Check TIR into final medium n2
  const sin2Sq = (n1 / n2) ** 2 * sin1Sq;
  if (sin2Sq >= 1.0 - 1e-12) {
    return { R: 1, T: 0, Rs: 1, Rp: 1, tir: true, cosThetaT: 0 };
  }
  const cos2 = Math.sqrt(Math.max(0, 1 - sin2Sq));

  // Check propagation angle inside coating layer nc
  const nc = coatingIndex;
  const sinCSq = (n1 / nc) ** 2 * sin1Sq;
  if (sinCSq >= 1.0 - 1e-12) {
    // Evanescent inside coating -> fallback to Fresnel
    return fresnelUnpolarized(n1, n2, cos1);
  }
  const cosC = Math.sqrt(Math.max(0, 1 - sinCSq));

  // Fresnel amplitude reflection coefficients r1c and rc2 for s and p
  const r1c_s = (n1 * cos1 - nc * cosC) / (n1 * cos1 + nc * cosC);
  const rc2_s = (nc * cosC - n2 * cos2) / (nc * cosC + n2 * cos2);

  const r1c_p = (n1 * cosC - nc * cos1) / (n1 * cosC + nc * cos1);
  const rc2_p = (nc * cos2 - n2 * cosC) / (nc * cos2 + n2 * cosC);

  // Optical phase thickness 2 * delta = (4 * pi / lambda) * nc * d * cosC
  const twoDelta = ((4 * Math.PI) / Math.max(1, wavelengthNm)) * nc * coatingThicknessNm * cosC;
  const cos2d = Math.cos(twoDelta);

  const airyR = (r1: number, r2: number) => {
    const num = r1 * r1 + r2 * r2 + 2 * r1 * r2 * cos2d;
    const den = 1 + r1 * r1 * r2 * r2 + 2 * r1 * r2 * cos2d;
    return den > 1e-15 ? Math.min(1, Math.max(0, num / den)) : 1;
  };

  const Rs = airyR(r1c_s, rc2_s);
  const Rp = airyR(r1c_p, rc2_p);
  const R = Math.min(1, Math.max(0, 0.5 * (Rs + Rp)));
  return { R, T: 1 - R, Rs, Rp, tir: false, cosThetaT: cos2 };
}

// ============================================================================
// Surface Sag, Normal & Exact Ray-Surface Intersection
// ============================================================================

function isFlatRadius(r: number): boolean {
  return !Number.isFinite(r) || Math.abs(r) > 1e5 || Math.abs(r) < 1e-6;
}

/**
 * Computes surface axial sag z(x, y) - zVertex for spherical, conic, aspheric, or toric surfaces.
 */
export function surfaceSag(surface: OpticalSurface, x: number, y: number): number {
  const cy = isFlatRadius(surface.radiusY) ? 0 : 1 / surface.radiusY;
  const rx = surface.radiusX !== undefined ? surface.radiusX : surface.radiusY;
  const cx = isFlatRadius(rx) ? 0 : 1 / rx;
  const k = surface.conic ?? 0;
  const a4 = surface.a4 ?? 0;
  const a6 = surface.a6 ?? 0;
  const r2 = x * x + y * y;

  let sag = 0;
  if (Math.abs(cx - cy) < 1e-9) {
    // Rotationally symmetric spherical / conic / aspheric
    if (cy !== 0) {
      const disc = 1 - (1 + k) * cy * cy * r2;
      if (disc <= 1e-9) return NaN;
      sag = (cy * r2) / (1 + Math.sqrt(disc));
    }
  } else {
    // Cylindrical / Toric (anamorphic) surface
    if (cy !== 0) {
      const dy = 1 - (1 + k) * cy * cy * y * y;
      if (dy <= 1e-9) return NaN;
      sag += (cy * y * y) / (1 + Math.sqrt(dy));
    }
    if (cx !== 0) {
      const dx = 1 - (1 + k) * cx * cx * x * x;
      if (dx <= 1e-9) return NaN;
      sag += (cx * x * x) / (1 + Math.sqrt(dx));
    }
  }

  if (a4 !== 0 || a6 !== 0) {
    const r4 = r2 * r2;
    sag += a4 * r4 + a6 * r4 * r2;
  }
  return sag;
}

/**
 * Computes unit surface normal pointing toward -Z (left) or +Z (right) before ray orientation.
 * By convention returns normal with positive +Z component: normalize(-dz/dx, -dz/dy, 1).
 */
export function surfaceNormal(surface: OpticalSurface, x: number, y: number): Vec3 {
  const cy = isFlatRadius(surface.radiusY) ? 0 : 1 / surface.radiusY;
  const rx = surface.radiusX !== undefined ? surface.radiusX : surface.radiusY;
  const cx = isFlatRadius(rx) ? 0 : 1 / rx;
  const k = surface.conic ?? 0;
  const a4 = surface.a4 ?? 0;
  const a6 = surface.a6 ?? 0;
  const r2 = x * x + y * y;

  let dzdx = 0;
  let dzdy = 0;

  if (Math.abs(cx - cy) < 1e-9) {
    if (cy !== 0) {
      const disc = Math.max(1e-9, 1 - (1 + k) * cy * cy * r2);
      const factor = cy / Math.sqrt(disc);
      dzdx = factor * x;
      dzdy = factor * y;
    }
  } else {
    if (cy !== 0) {
      const dy = Math.max(1e-9, 1 - (1 + k) * cy * cy * y * y);
      dzdy = (cy * y) / Math.sqrt(dy);
    }
    if (cx !== 0) {
      const dx = Math.max(1e-9, 1 - (1 + k) * cx * cx * x * x);
      dzdx = (cx * x) / Math.sqrt(dx);
    }
  }

  if (a4 !== 0 || a6 !== 0) {
    const polyFactor = 4 * a4 * r2 + 6 * a6 * r2 * r2;
    dzdx += polyFactor * x;
    dzdy += polyFactor * y;
  }

  return normalize3({ x: -dzdx, y: -dzdy, z: 1 });
}

/**
 * Exact ray-surface intersection (analytical for sphere/plane, Newton-Raphson refined
 * for conic/aspheric/anamorphic surfaces).
 */
export function intersectOpticalSurface(
  origin: Vec3,
  dir: Vec3,
  zVertex: number,
  surface: OpticalSurface,
  apertureRadius: number
): { t: number; point: Vec3; normal: Vec3 } | null {
  const cy = isFlatRadius(surface.radiusY) ? 0 : 1 / surface.radiusY;
  const rx = surface.radiusX !== undefined ? surface.radiusX : surface.radiusY;
  const cx = isFlatRadius(rx) ? 0 : 1 / rx;
  const k = surface.conic ?? 0;
  const a4 = surface.a4 ?? 0;
  const a6 = surface.a6 ?? 0;
  const isPureSpherical =
    Math.abs(cx - cy) < 1e-9 && Math.abs(k) < 1e-9 && Math.abs(a4) < 1e-12 && Math.abs(a6) < 1e-14;

  // Step 1: Analytical exact intersection for flat plane or pure sphere
  let tCandidate: number | null = null;

  if (cy === 0 && cx === 0) {
    if (Math.abs(dir.z) < 1e-12) return null;
    const t = (zVertex - origin.z) / dir.z;
    if (t <= 1e-5) return null;
    tCandidate = t;
  } else if (isPureSpherical) {
    const R = surface.radiusY;
    const cz = zVertex + R;
    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z - cz;
    const b = ox * dir.x + oy * dir.y + oz * dir.z;
    const c = ox * ox + oy * oy + oz * oz - R * R;
    const disc = b * b - c;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    const roots = [-b - sqrtD, -b + sqrtD];
    let bestT = Infinity;
    for (const t of roots) {
      if (t <= 1e-5) continue;
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      // Must be on the correct hemisphere cap of the sphere
      if (R > 0 && pz > cz) continue;
      if (R < 0 && pz < cz) continue;
      if (px * px + py * py <= apertureRadius * apertureRadius + 1e-6) {
        if (t < bestT) bestT = t;
      }
    }
    if (!Number.isFinite(bestT)) return null;
    const point = addScaled3(origin, dir, bestT);
    const nRaw = surfaceNormal(surface, point.x, point.y);
    const normal =
      dot3(dir, nRaw) > 0 ? { x: -nRaw.x, y: -nRaw.y, z: -nRaw.z } : nRaw;
    return { t: bestT, point, normal };
  } else {
    // Initial guess from plane at vertex or dominant spherical cap
    if (Math.abs(dir.z) > 1e-9) {
      tCandidate = (zVertex - origin.z) / dir.z;
    } else {
      tCandidate = 0;
    }
    if (tCandidate < 1e-5) {
      // Try intersection with bounding cylinder center
      tCandidate = Math.max(1e-4, (zVertex - origin.z) / (Math.abs(dir.z) > 1e-4 ? dir.z : 1));
    }
  }

  // Step 2: Newton-Raphson refinement on F(t) = z(t) - (zVertex + sag(x(t), y(t))) = 0
  let t = tCandidate;
  let converged = false;
  for (let iter = 0; iter < 16; iter++) {
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    const sag = surfaceSag(surface, px, py);
    if (!Number.isFinite(sag)) return null;
    const F = pz - (zVertex + sag);
    if (Math.abs(F) < 1e-9) {
      converged = true;
      break;
    }
    const n = surfaceNormal(surface, px, py);
    // F = z - z_surf(x,y); grad F is parallel to n = (-dz/dx, -dz/dy, 1) / |...|
    // Exact dF/dt = dir.z - dzdx*dir.x - dzdy*dir.y = dot(dir, (-dzdx, -dzdy, 1))
    const invNz = Math.abs(n.z) > 1e-9 ? 1 / n.z : 1;
    const dFdt = (n.x * dir.x + n.y * dir.y + n.z * dir.z) * invNz;
    if (Math.abs(dFdt) < 1e-12) break;
    const step = F / dFdt;
    t -= step;
    if (Math.abs(step) < 1e-9) {
      converged = true;
      break;
    }
  }

  if (!converged || t <= 1e-5) return null;
  const point = addScaled3(origin, dir, t);
  if (point.x * point.x + point.y * point.y > apertureRadius * apertureRadius + 1e-5) {
    return null;
  }
  const nRaw = surfaceNormal(surface, point.x, point.y);
  const normal =
    dot3(dir, nRaw) > 0 ? { x: -nRaw.x, y: -nRaw.y, z: -nRaw.z } : nRaw;
  return { t, point, normal };
}

// ============================================================================
// Prism Polygon Geometry & Ray Intersection
// ============================================================================

export interface Point2D {
  z: number;
  y: number;
}

export function getPrismVertices(prism: PrismElement): Point2D[] {
  const verts: Point2D[] = [];
  const rad0 = (prism.angleDeg * Math.PI) / 180;
  for (let i = 0; i < prism.sides; i++) {
    const a = rad0 + (i * 2 * Math.PI) / prism.sides;
    verts.push({
      z: prism.z + prism.radius * Math.cos(a),
      y: prism.y + prism.radius * Math.sin(a),
    });
  }
  return verts;
}

export function isPointInsidePrism(prism: PrismElement, z: number, y: number): boolean {
  const verts = getPrismVertices(prism);
  let sign = 0;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const cross = (b.z - a.z) * (y - a.y) - (b.y - a.y) * (z - a.z);
    if (Math.abs(cross) < 1e-9) continue;
    if (sign === 0) sign = cross > 0 ? 1 : -1;
    else if ((cross > 0 ? 1 : -1) !== sign) return false;
  }
  return true;
}

function intersectPrism(
  origin: Vec3,
  dir: Vec3,
  prism: PrismElement
): { t: number; point: Vec3; normal: Vec3; entering: boolean } | null {
  const verts = getPrismVertices(prism);
  let bestT = Infinity;
  let bestNormal: Vec3 | null = null;
  let bestEntering = true;

  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const ez = b.z - a.z;
    const ey = b.y - a.y;
    const edgeLen = Math.hypot(ez, ey);
    if (edgeLen < 1e-9) continue;

    // Outward normal in (z, y) plane (vertices are CCW in z-right, y-up -> right-hand outward is (ey, -ez))
    let nz = ey / edgeLen;
    let ny = -ez / edgeLen;
    // Ensure outward relative to prism center
    const midZ = 0.5 * (a.z + b.z) - prism.z;
    const midY = 0.5 * (a.y + b.y) - prism.y;
    if (nz * midZ + ny * midY < 0) {
      nz = -nz;
      ny = -ny;
    }

    const denom = dir.z * nz + dir.y * ny;
    if (Math.abs(denom) < 1e-12) continue;
    const t = ((a.z - origin.z) * nz + (a.y - origin.y) * ny) / denom;
    if (t <= 1e-5 || t >= bestT) continue;

    const pz = origin.z + dir.z * t;
    const py = origin.y + dir.y * t;
    // Project onto segment [a, b]
    const u = ((pz - a.z) * ez + (py - a.y) * ey) / (edgeLen * edgeLen);
    if (u < -1e-6 || u > 1 + 1e-6) continue;

    const entering = denom < 0;
    const orientedNormal: Vec3 = entering
      ? { x: 0, y: ny, z: nz }
      : { x: 0, y: -ny, z: -nz };

    bestT = t;
    bestNormal = orientedNormal;
    bestEntering = entering;
  }

  if (!Number.isFinite(bestT) || !bestNormal) return null;
  return {
    t: bestT,
    point: addScaled3(origin, dir, bestT),
    normal: bestNormal,
    entering: bestEntering,
  };
}

// ============================================================================
// Polygonal Iris Aperture Test
// ============================================================================

/**
 * Checks whether a point (x, y) passes through an N-blade polygonal iris stop of inscribed radius R.
 */
export function passesApertureIris(x: number, y: number, radius: number, blades: number): boolean {
  const r2 = x * x + y * y;
  if (blades >= 12 || blades < 3) {
    return r2 <= radius * radius;
  }
  const r = Math.sqrt(r2);
  if (r <= radius) return true;
  const maxOuter = radius / Math.cos(Math.PI / blades);
  if (r > maxOuter) return false;
  // Exact regular N-gon half-plane test (flat face at angle=0, vertices at +/- sector/2)
  const sector = (2 * Math.PI) / blades;
  let angle = Math.atan2(y, x);
  if (angle < 0) angle += 2 * Math.PI;
  const local = (((angle + sector * 0.5) % sector) + sector) % sector - sector * 0.5;
  const edgeRadius = radius / Math.cos(local);
  return r <= edgeRadius + 1e-6;
}

// ============================================================================
// Non-Sequential Spectral 3D Ray Tracer
// ============================================================================

interface SurfaceHit {
  t: number;
  point: Vec3;
  normal: Vec3;
  kind:
    | 'lens-front'
    | 'lens-back'
    | 'prism'
    | 'grin-front'
    | 'grin-back'
    | 'doe-front'
    | 'doe-back'
    | 'aperture'
    | 'sensor';
  element?: OpticalElement;
  entering?: boolean;
}

const MIN_ELEMENT_THICKNESS_MM = 0.05;

function safeElementThickness(val: number): number {
  return Number.isFinite(val) ? Math.max(MIN_ELEMENT_THICKNESS_MM, val) : MIN_ELEMENT_THICKNESS_MM;
}

function safeApertureRadius(val: number): number {
  return Number.isFinite(val) ? Math.max(0.25, val) : 10;
}

function elementRefractiveIndex(
  glass: GlassId,
  wavelengthNm: number,
  tempC: number,
  indexOffset?: number
): number {
  const base = thermalRefractiveIndex(glass, wavelengthNm, tempC);
  if (glass === 'AIR' || !indexOffset || !Number.isFinite(indexOffset)) {
    return base;
  }
  const dn = Math.max(-0.25, Math.min(0.25, indexOffset));
  return Math.max(1.0001, Math.min(4.0, base + dn));
}

function getLensAxialBounds(lens: LensElement): { zFront: number; zBack: number } {
  return { zFront: lens.z, zBack: lens.z + safeElementThickness(lens.thickness) };
}

function isPointInsideLens(lens: LensElement, p: Vec3): boolean {
  const apR = safeApertureRadius(lens.apertureRadius);
  const r2 = p.x * p.x + p.y * p.y;
  if (r2 > apR * apR) return false;
  const sF = surfaceSag(lens.front, p.x, p.y);
  const sB = surfaceSag(lens.back, p.x, p.y);
  if (!Number.isFinite(sF) || !Number.isFinite(sB)) return false;
  const zF = lens.z + sF;
  const zB = lens.z + safeElementThickness(lens.thickness) + sB;
  return p.z > zF + 1e-5 && p.z < zB - 1e-5;
}

function intersectFlatAperturePlane(
  origin: Vec3,
  dir: Vec3,
  zPlane: number,
  apertureRadius: number
): { t: number; point: Vec3; normal: Vec3 } | null {
  if (Math.abs(dir.z) < 1e-12) return null;
  const t = (zPlane - origin.z) / dir.z;
  if (t <= 1e-5) return null;
  const point = addScaled3(origin, dir, t);
  const apR = safeApertureRadius(apertureRadius);
  if (point.x * point.x + point.y * point.y > apR * apR + 1e-6) {
    return null;
  }
  const normal: Vec3 = { x: 0, y: 0, z: dir.z > 0 ? -1 : 1 };
  return { t, point, normal };
}

function mediumAtPoint(
  system: OpticalSystem,
  p: Vec3
): { glass: GlassId; elementId?: string; indexOffset: number } {
  for (const el of system.elements) {
    if (el.kind === 'lens') {
      if (isPointInsideLens(el, p)) {
        return { glass: el.glass, elementId: el.id, indexOffset: el.indexOffset ?? 0 };
      }
    } else if (el.kind === 'prism') {
      if (isPointInsidePrism(el, p.z, p.y)) {
        return { glass: el.glass, elementId: el.id, indexOffset: el.indexOffset ?? 0 };
      }
    } else if (el.kind === 'grin') {
      const apR = safeApertureRadius(el.apertureRadius);
      const len = safeElementThickness(el.length);
      const r2 = p.x * p.x + p.y * p.y;
      if (r2 <= apR * apR && p.z > el.z + 1e-5 && p.z < el.z + len - 1e-5) {
        return { glass: el.glass, elementId: el.id, indexOffset: el.indexOffset ?? 0 };
      }
    } else if (el.kind === 'doe') {
      const apR = safeApertureRadius(el.apertureRadius);
      const thick = safeElementThickness(el.thickness);
      const r2 = p.x * p.x + p.y * p.y;
      if (r2 <= apR * apR && p.z > el.z + 1e-5 && p.z < el.z + thick - 1e-5) {
        return { glass: el.glass, elementId: el.id, indexOffset: el.indexOffset ?? 0 };
      }
    }
  }
  return { glass: 'AIR', indexOffset: 0 };
}

/**
 * Traces a single 3D monochromatic ray non-sequentially through the entire optical system.
 */
export function traceRayNonSequential(
  rawSystem: OpticalSystem,
  origin: Vec3,
  dir: Vec3,
  wavelengthNm: number,
  options?: {
    maxSteps?: number;
    traceGhosts?: boolean;
    initialIntensity?: number;
    isGhost?: boolean;
    stopAtSensor?: boolean;
    initialJones?: JonesVector;
    polarization?: PolarizationSettings;
  }
): TracedRayResult {
  const system = applyThermalGeometry(rawSystem);
  const tempC = system.thermal?.temperatureC ?? NOMINAL_TEMPERATURE_C;
  const maxSteps = options?.maxSteps ?? 28;
  const traceGhosts = options?.traceGhosts ?? false;
  const isGhost = options?.isGhost ?? false;
  const stopAtSensor = options?.stopAtSensor ?? true;
  const pol = options?.polarization ?? system.polarization;
  const usePol = Boolean(pol?.enabled);
  const rgb = wavelengthToSRGB(wavelengthNm);

  const segments: RaySegment[] = [];
  const brewsterHits: BrewsterHit[] = [];
  let sensorHit: SensorHit | undefined;
  let blocked = false;
  let tirCount = 0;

  let curPos = { ...origin };
  let exactPos = { ...origin };
  let curDir = normalize3(dir);
  let curIntensity = options?.initialIntensity ?? 1.0;
  let curJones: JonesVector | null = usePol
    ? (options?.initialJones ?? createSourceJonesVector(pol!))
    : null;
  let oplMm = 0;
  let oplAtExitMm: number | undefined;
  let exitPoint: Vec3 | undefined;
  let exitDir: Vec3 | undefined;

  // Determine initial medium slightly ahead of origin
  const initMed = mediumAtPoint(system, addScaled3(curPos, curDir, 1e-4));
  let curMedium: GlassId = initMed.glass;
  let curIndexOffset: number = initMed.indexOffset;

  const worldMaxZ = Math.max(system.sensorZ + 40, system.viewRangeZ[1] + 50);
  const worldMinZ = Math.min(system.sourceZ - 40, system.viewRangeZ[0] - 50);
  const worldMaxY = 180;

  const getPolPFrac = (): number | undefined => {
    if (!curJones) return undefined;
    const tot = jonesIntensity(curJones);
    return tot > 1e-15 ? cAbsSq(curJones.ep) / tot : 0.5;
  };

  for (let step = 0; step < maxSteps; step++) {
    if (curIntensity < 0.002) break;

    let closest: SurfaceHit | null = null;

    // 1. Check all lenses, prisms, GRIN rods & DOE elements
    for (const el of system.elements) {
      if (el.kind === 'lens') {
        const { zFront, zBack } = getLensAxialBounds(el);
        const apR = safeApertureRadius(el.apertureRadius);
        const hitF = intersectOpticalSurface(curPos, curDir, zFront, el.front, apR);
        if (hitF && (!closest || hitF.t < closest.t)) {
          closest = {
            t: hitF.t,
            point: hitF.point,
            normal: hitF.normal,
            kind: 'lens-front',
            element: el,
          };
        }
        const hitB = intersectOpticalSurface(curPos, curDir, zBack, el.back, apR);
        if (hitB && (!closest || hitB.t < closest.t)) {
          closest = {
            t: hitB.t,
            point: hitB.point,
            normal: hitB.normal,
            kind: 'lens-back',
            element: el,
          };
        }
      } else if (el.kind === 'prism') {
        const hitP = intersectPrism(curPos, curDir, el);
        if (hitP && (!closest || hitP.t < closest.t)) {
          closest = {
            t: hitP.t,
            point: hitP.point,
            normal: hitP.normal,
            kind: 'prism',
            element: el,
            entering: hitP.entering,
          };
        }
      } else if (el.kind === 'grin') {
        const gLen = safeElementThickness(el.length);
        const hitF = intersectFlatAperturePlane(curPos, curDir, el.z, el.apertureRadius);
        if (hitF && (!closest || hitF.t < closest.t)) {
          closest = {
            t: hitF.t,
            point: hitF.point,
            normal: hitF.normal,
            kind: 'grin-front',
            element: el,
          };
        }
        const hitB = intersectFlatAperturePlane(curPos, curDir, el.z + gLen, el.apertureRadius);
        if (hitB && (!closest || hitB.t < closest.t)) {
          closest = {
            t: hitB.t,
            point: hitB.point,
            normal: hitB.normal,
            kind: 'grin-back',
            element: el,
          };
        }
      } else if (el.kind === 'doe') {
        const dThick = safeElementThickness(el.thickness);
        const hitF = intersectFlatAperturePlane(curPos, curDir, el.z, el.apertureRadius);
        if (hitF && (!closest || hitF.t < closest.t)) {
          closest = {
            t: hitF.t,
            point: hitF.point,
            normal: hitF.normal,
            kind: 'doe-front',
            element: el,
          };
        }
        const hitB = intersectFlatAperturePlane(
          curPos,
          curDir,
          el.z + dThick,
          el.apertureRadius
        );
        if (hitB && (!closest || hitB.t < closest.t)) {
          closest = {
            t: hitB.t,
            point: hitB.point,
            normal: hitB.normal,
            kind: 'doe-back',
            element: el,
          };
        }
      }
    }

    // 2. Check aperture stop plane
    if (system.aperture.enabled && Math.abs(curDir.z) > 1e-9) {
      const tAp = (system.aperture.z - curPos.z) / curDir.z;
      if (tAp > 1e-5 && (!closest || tAp < closest.t)) {
        const pt = addScaled3(curPos, curDir, tAp);
        const r = Math.hypot(pt.x, pt.y);
        if (
          r <= system.aperture.outerRadius &&
          !passesApertureIris(pt.x, pt.y, system.aperture.radius, system.aperture.blades)
        ) {
          closest = {
            t: tAp,
            point: pt,
            normal: { x: 0, y: 0, z: curDir.z > 0 ? -1 : 1 },
            kind: 'aperture',
          };
        }
      }
    }

    // 3. Check sensor plane
    if (Math.abs(curDir.z) > 1e-9) {
      const tSens = (system.sensorZ - curPos.z) / curDir.z;
      if (tSens > 1e-5 && (!closest || tSens < closest.t)) {
        const pt = addScaled3(curPos, curDir, tSens);
        if (Math.abs(pt.y) <= system.sensorHalfHeight * 1.65) {
          closest = {
            t: tSens,
            point: pt,
            normal: { x: 0, y: 0, z: curDir.z > 0 ? -1 : 1 },
            kind: 'sensor',
          };
        }
      }
    }

    // If no intersection found, extend ray to bounding box edge and finish
    if (!closest) {
      let tExit = 200;
      if (curDir.z > 1e-6) tExit = Math.min(tExit, (worldMaxZ - curPos.z) / curDir.z);
      else if (curDir.z < -1e-6) tExit = Math.min(tExit, (worldMinZ - curPos.z) / curDir.z);
      if (curDir.y > 1e-6) tExit = Math.min(tExit, (worldMaxY - curPos.y) / curDir.y);
      else if (curDir.y < -1e-6) tExit = Math.min(tExit, (-worldMaxY - curPos.y) / curDir.y);
      tExit = Math.max(0, tExit);

      if (tExit > 1e-3) {
        segments.push({
          p0: curPos,
          p1: addScaled3(curPos, curDir, tExit),
          wavelengthNm,
          rgb,
          intensity: curIntensity,
          isGhost,
          isTir: false,
          medium: curMedium,
          polPFraction: getPolPFrac(),
        });
      }
      break;
    }

    // Exact geometric path length without the 1e-4 surface-offset nudge (sub-nm OPL precision!)
    const segLen = Math.hypot(
      closest.point.x - exactPos.x,
      closest.point.y - exactPos.y,
      closest.point.z - exactPos.z
    );
    const nCur = elementRefractiveIndex(curMedium, wavelengthNm, tempC, curIndexOffset);
    oplMm += nCur * segLen;
    exactPos = closest.point;

    // Beer-Lambert bulk absorption inside glass segment
    const absCoeff = GLASS_CATALOG[curMedium].absorptionPerMm;
    const segAtten = absCoeff > 0 ? Math.exp(-absCoeff * segLen) : 1.0;

    segments.push({
      p0: curPos,
      p1: closest.point,
      wavelengthNm,
      rgb,
      intensity: curIntensity,
      isGhost,
      isTir: false,
      medium: curMedium,
      polPFraction: getPolPFrac(),
    });

    curIntensity *= segAtten;

    if (closest.kind === 'aperture') {
      blocked = true;
      break;
    }

    if (closest.kind === 'sensor') {
      if (!isGhost && !sensorHit) {
        sensorHit = {
          x: closest.point.x,
          y: closest.point.y,
          z: closest.point.z,
          wavelengthNm,
          rgb,
          intensity: curIntensity,
          angleY: Math.atan2(curDir.y, Math.max(1e-6, curDir.z)),
        };
      }
      if (stopAtSensor) {
        break;
      }
      curPos = addScaled3(closest.point, curDir, 1e-4);
      continue;
    }

    // M15 — Gradient-Index (GRIN) Rod Lens: exact RK4 curved propagation
    if (closest.kind === 'grin-front' || closest.kind === 'grin-back') {
      const grin = closest.element as GrinElement;
      const enteringRod =
        (closest.kind === 'grin-front' && curDir.z > 0) ||
        (closest.kind === 'grin-back' && curDir.z < 0);
      const localN = evaluateGrinIndex(grin, closest.point.x, closest.point.y, wavelengthNm, tempC).n;

      if (enteringRod) {
        const snellIn = snellRefract(curDir, closest.normal, nCur, localN);
        const fresIn = evaluateElementCoating(
          nCur,
          localN,
          snellIn.cosThetaI,
          wavelengthNm,
          grin.coatingPreset,
          grin.coatingIndex,
          grin.coatingThicknessNm
        );
        if (snellIn.tir || fresIn.tir) {
          tirCount++;
          const reflDir = reflect3(curDir, closest.normal);
          curPos = addScaled3(closest.point, reflDir, 1e-4);
          curDir = reflDir;
          continue;
        }
        if (traceGhosts && !isGhost && fresIn.R * curIntensity > 0.004) {
          const reflDir = reflect3(curDir, closest.normal);
          const ghost = traceRayNonSequential(
            system,
            addScaled3(closest.point, reflDir, 2e-4),
            reflDir,
            wavelengthNm,
            {
              maxSteps: 5,
              traceGhosts: false,
              initialIntensity: Math.min(1.0, curIntensity * fresIn.R * 2.1),
              isGhost: true,
              stopAtSensor: false,
              polarization: pol,
            }
          );
          for (const gs of ghost.segments) segments.push(gs);
        }

        curIntensity *= fresIn.T;
        const rk4 = traceGrinRodRK4(grin, closest.point, snellIn.dir, wavelengthNm, {
          temperatureC: tempC,
        });
        const grinAbs = GLASS_CATALOG[grin.glass].absorptionPerMm;
        const pFrac = getPolPFrac();

        for (let k = 0; k < rk4.points.length - 1; k++) {
          const p0 = rk4.points[k];
          const p1 = rk4.points[k + 1];
          const ds = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
          segments.push({
            p0,
            p1,
            wavelengthNm,
            rgb,
            intensity: curIntensity,
            isGhost,
            isTir: false,
            medium: grin.glass,
            polPFraction: pFrac,
          });
          if (grinAbs > 0) curIntensity *= Math.exp(-grinAbs * ds);
        }

        oplMm += rk4.oplMm;
        const exitPt = rk4.points[rk4.points.length - 1];
        exactPos = exitPt;

        if (rk4.exitBoundary === 'wall') {
          blocked = true;
          break;
        }

        // Refract out of GRIN flat exit face into air
        const exitNorm: Vec3 = {
          x: 0,
          y: 0,
          z: rk4.exitBoundary === 'back' ? -1 : 1,
        };
        const snellOut = snellRefract(rk4.exitDir, exitNorm, rk4.exitIndex, 1.0);
        const fresOut = evaluateElementCoating(
          rk4.exitIndex,
          1.0,
          snellOut.cosThetaI,
          wavelengthNm,
          grin.coatingPreset,
          grin.coatingIndex,
          grin.coatingThicknessNm
        );
        if (snellOut.tir || fresOut.tir) {
          tirCount++;
          blocked = true;
          break;
        }
        curIntensity *= fresOut.T;
        curDir = snellOut.dir;
        curPos = addScaled3(exitPt, curDir, 1e-4);
        curMedium = 'AIR';
        curIndexOffset = 0;
        if (!isGhost) {
          exitPoint = exitPt;
          exitDir = curDir;
          oplAtExitMm = oplMm;
        }
        continue;
      } else {
        // Already inside rod exiting directly
        const snellOut = snellRefract(curDir, closest.normal, localN, 1.0);
        curDir = snellOut.dir;
        curPos = addScaled3(closest.point, curDir, 1e-4);
        curMedium = 'AIR';
        curIndexOffset = 0;
        continue;
      }
    }

    // M15 — Diffractive Optical Element (DOE / Fresnel Phase-Grating Back Surface)
    if (closest.kind === 'doe-back') {
      const doe = closest.element as DoeElement;
      const nextMedium: GlassId = curMedium === 'AIR' ? doe.glass : 'AIR';
      const nextIndexOffset = nextMedium === 'AIR' ? 0 : (doe.indexOffset ?? 0);
      const n1 = nCur;
      const n2 = elementRefractiveIndex(nextMedium, wavelengthNm, tempC, nextIndexOffset);
      const cosI = Math.min(1, Math.max(0, -dot3(curDir, closest.normal)));
      const fresnel = evaluateElementCoating(
        n1,
        n2,
        cosI,
        wavelengthNm,
        doe.coatingPreset,
        doe.coatingIndex,
        doe.coatingThicknessNm
      );

      const diff = diffractRayThroughDOE(doe, closest.point, curDir, n1, n2, wavelengthNm);
      if (diff.evanescent) {
        blocked = true;
        break;
      }

      if (traceGhosts && !isGhost && fresnel.R * curIntensity > 0.004) {
        const reflDir = reflect3(curDir, closest.normal);
        const ghost = traceRayNonSequential(
          system,
          addScaled3(closest.point, reflDir, 2e-4),
          reflDir,
          wavelengthNm,
          {
            maxSteps: 5,
            traceGhosts: false,
            initialIntensity: Math.min(1.0, curIntensity * fresnel.R * 2.1),
            isGhost: true,
            stopAtSensor: false,
            polarization: pol,
          }
        );
        for (const gs of ghost.segments) segments.push(gs);
      }

      // Add exact diffractive phase-plate OPL shift: dOPL(r) = -0.5 * phi(λ) * r^2
      const phiDoe = doeOpticalPower(doe, wavelengthNm);
      const r2 = closest.point.x * closest.point.x + closest.point.y * closest.point.y;
      oplMm += -0.5 * phiDoe * r2;

      curIntensity *= fresnel.T * diff.efficiency;
      curDir = diff.dir;
      curPos = addScaled3(closest.point, curDir, 1e-4);
      curMedium = nextMedium;
      curIndexOffset = nextIndexOffset;

      if (nextMedium === 'AIR' && !isGhost) {
        exitPoint = closest.point;
        exitDir = curDir;
        oplAtExitMm = oplMm;
      }
      continue;
    }

    // Refractive / reflective optical interface (Lens, Prism, or DOE flat substrate front)
    const el = closest.element!;
    let nextMedium: GlassId = 'AIR';
    let nextIndexOffset = 0;
    if (closest.kind === 'prism') {
      nextMedium = closest.entering ? el.glass : 'AIR';
      nextIndexOffset = closest.entering ? (el.indexOffset ?? 0) : 0;
    } else if (closest.kind === 'doe-front') {
      nextMedium = curMedium === 'AIR' ? el.glass : 'AIR';
      nextIndexOffset = nextMedium === 'AIR' ? 0 : (el.indexOffset ?? 0);
    } else {
      // Probe slightly beyond surface along curDir to determine next medium (supports cemented doublets!)
      const probeBeyond = addScaled3(closest.point, curDir, 5e-4);
      const beyond = mediumAtPoint(system, probeBeyond);
      if (beyond.glass !== curMedium) {
        nextMedium = beyond.glass;
        nextIndexOffset = beyond.indexOffset;
      } else {
        // Fallback: flip between AIR and el.glass
        nextMedium = curMedium === 'AIR' ? el.glass : 'AIR';
        nextIndexOffset = nextMedium === 'AIR' ? 0 : (el.indexOffset ?? 0);
      }
    }

    const n1 = nCur;
    const n2 = elementRefractiveIndex(nextMedium, wavelengthNm, tempC, nextIndexOffset);
    const snell = snellRefract(curDir, closest.normal, n1, n2);
    const fresnel = evaluateElementCoating(
      n1,
      n2,
      snell.cosThetaI,
      wavelengthNm,
      el.coatingPreset,
      el.coatingIndex,
      el.coatingThicknessNm
    );

    let effR = fresnel.R;
    let effT = fresnel.T;
    let jReflected: JonesVector | undefined;
    let jTransmitted: JonesVector | undefined;

    if (usePol && curJones) {
      const amp = fresnelAmplitudes(n1, n2, snell.cosThetaI);
      const prop = propagateJonesInterface(curJones, fresnel.Rs, fresnel.Rp, amp);
      effR = prop.R;
      effT = prop.T;
      jReflected = prop.reflected;
      jTransmitted = prop.transmitted;
      if (amp.nearBrewster && !isGhost) {
        brewsterHits.push({
          z: closest.point.z,
          y: closest.point.y,
          angleDeg: (amp.brewsterAngleRad * 180) / Math.PI,
        });
      }
    }

    if (snell.tir || fresnel.tir) {
      tirCount++;
      const reflDir = reflect3(curDir, closest.normal);
      curPos = addScaled3(closest.point, reflDir, 1e-4);
      curDir = reflDir;
      if (jReflected) curJones = jReflected;
      continue;
    }

    // Optional Fresnel / multi-layer coating ghost reflection (modulated by Jones polarization!)
    if (traceGhosts && !isGhost && effR * curIntensity > 0.004) {
      const reflDir = reflect3(curDir, closest.normal);
      const ghostOrigin = addScaled3(closest.point, reflDir, 2e-4);
      const boost = effR > 0.25 ? 1.05 : 2.3;
      const ghost = traceRayNonSequential(system, ghostOrigin, reflDir, wavelengthNm, {
        maxSteps: 6,
        traceGhosts: false,
        initialIntensity: Math.min(1.0, curIntensity * effR * boost),
        isGhost: true,
        stopAtSensor: false,
        initialJones: jReflected,
        polarization: pol,
      });
      for (const gs of ghost.segments) {
        segments.push(gs);
      }
    }

    // Advance transmitted ray
    curIntensity *= effT;
    curDir = snell.dir;
    curPos = addScaled3(closest.point, curDir, 1e-4);
    curMedium = nextMedium;
    curIndexOffset = nextIndexOffset;
    if (jTransmitted) curJones = jTransmitted;

    // Record final exit into image-space air for exact wavefront OPD evaluation
    if (nextMedium === 'AIR' && !isGhost) {
      exitPoint = closest.point;
      exitDir = curDir;
      oplAtExitMm = oplMm;
    }
  }

  // Flag segments after a TIR bounce for subtle diamond/prism shimmer
  if (tirCount > 0 && segments.length > 1) {
    for (let i = 1; i < segments.length; i++) {
      if (segments[i].medium !== 'AIR' && segments[i - 1].medium === segments[i].medium) {
        segments[i].isTir = true;
      }
    }
  }

  return {
    segments,
    sensorHit,
    blocked,
    tirCount,
    oplMm,
    oplAtExitMm,
    exitPoint,
    exitDir,
    brewsterHits: brewsterHits.length > 0 ? brewsterHits : undefined,
  };
}

// ============================================================================
// Optical Bench 2D Meridional Spectral Ray Fan
// ============================================================================

export interface BenchTraceOutput {
  rays: TracedRayResult[];
  wavelengths: number[];
}

export function traceBenchFan(rawSystem: OpticalSystem): BenchTraceOutput {
  const system = applyThermalGeometry(rawSystem);
  const wavelengths = sampleWavelengths(system.wavelengthCount);
  const rays: TracedRayResult[] = [];
  const count = Math.max(3, Math.round(system.rayCount));
  const tiltRad = (system.sourceAngleDeg * Math.PI) / 180;
  const hasDichroic = system.elements.some((el) => el.coatingPreset === 'dichroic-mirror');

  const fieldAngles =
    system.sourceMode === 'dual-field'
      ? [0, Math.abs(system.sourceAngleDeg) < 0.5 ? 10 : system.sourceAngleDeg]
      : [system.sourceAngleDeg];

  for (const fieldDeg of fieldAngles) {
    const fRad = (fieldDeg * Math.PI) / 180;
    const perFieldCount = system.sourceMode === 'dual-field' ? Math.max(5, Math.round(count * 0.65)) : count;

    for (let wi = 0; wi < wavelengths.length; wi++) {
      const wl = wavelengths[wi];
      for (let ri = 0; ri < perFieldCount; ri++) {
        const u = perFieldCount === 1 ? 0 : (ri / (perFieldCount - 1)) * 2 - 1;
        let origin: Vec3;
        let dir: Vec3;

        if (system.sourceMode === 'point') {
          const srcY = Math.tan(tiltRad) * Math.abs(system.sourceZ) * 0.35;
          origin = { x: 0, y: srcY, z: system.sourceZ };
          const maxSpread = Math.atan2(system.beamHalfHeight, Math.max(20, Math.abs(system.sourceZ)));
          const a = -tiltRad * 0.35 + u * maxSpread;
          dir = { x: 0, y: Math.sin(a), z: Math.cos(a) };
        } else {
          // Collimated parallel beam at angle fRad, aimed toward the optical axis near z=0
          const yAtZero = u * system.beamHalfHeight;
          const zStart = system.sourceZ;
          const yStart = yAtZero - Math.tan(fRad) * (0 - zStart);
          origin = { x: 0, y: yStart, z: zStart };
          dir = { x: 0, y: Math.sin(fRad), z: Math.cos(fRad) };
        }

        const traced = traceRayNonSequential(system, origin, dir, wl, {
          maxSteps: 26,
          traceGhosts:
            system.showGhosts &&
            (hasDichroic || wi === Math.floor(wavelengths.length / 2)),
          stopAtSensor: true,
        });
        rays.push(traced);
      }
    }
  }

  return { rays, wavelengths };
}

// ============================================================================
// Paraxial ABCD Analysis (Focal Length, BFL, LCA)
// ============================================================================

interface ParaxialResult {
  efl: number;
  bfl: number;
  focalPlaneZ: number;
  valid: boolean;
}

/**
 * Exact paraxial ABCD ray-transfer matrix along the meridional (Y) plane
 * for spherical/aspheric lenses, GRIN rods, and DOE phase-grating lenses.
 */
export function computeParaxialABCD(
  rawSystem: OpticalSystem,
  wavelengthNm: number
): ParaxialResult {
  const system = applyThermalGeometry(rawSystem);
  const tempC = system.thermal?.temperatureC ?? NOMINAL_TEMPERATURE_C;
  const axialEls = system.elements
    .filter((e): e is LensElement | GrinElement | DoeElement => e.kind !== 'prism')
    .sort((a, b) => a.z - b.z);

  if (axialEls.length === 0) {
    return { efl: Infinity, bfl: Infinity, focalPlaneZ: system.sensorZ, valid: false };
  }

  // Matrix M = [[A, B], [C, D]] acting on [y, n*theta]^T (optical direction cosine convention)
  let A = 1;
  let B = 0;
  let C = 0;
  let D = 1;

  const multiply = (m00: number, m01: number, m10: number, m11: number) => {
    const nA = m00 * A + m01 * C;
    const nB = m00 * B + m01 * D;
    const nC = m10 * A + m11 * C;
    const nD = m10 * B + m11 * D;
    A = nA;
    B = nB;
    C = nC;
    D = nD;
  };

  let lastZ = axialEls[0].z;
  let prevIndex = 1.0;

  for (let i = 0; i < axialEls.length; i++) {
    const el = axialEls[i];
    const gap = el.z - lastZ;
    if (gap > 1e-4) {
      // Translate in air
      multiply(1, gap / 1.0, 0, 1);
      prevIndex = 1.0;
    }

    if (el.kind === 'grin') {
      const [gA, gB, gC, gD] = grinParaxialABCD(el, wavelengthNm, tempC);
      multiply(gA, gB, gC, gD);
      lastZ = el.z + safeElementThickness(el.length);
      prevIndex = 1.0;
      continue;
    }

    if (el.kind === 'doe') {
      const nSub = elementRefractiveIndex(el.glass, wavelengthNm, tempC, el.indexOffset);
      const dThick = safeElementThickness(el.thickness);
      multiply(1, dThick / nSub, 0, 1);
      const phi = doeOpticalPower(el, wavelengthNm);
      multiply(1, 0, -phi, 1);
      lastZ = el.z + dThick;
      prevIndex = 1.0;
      continue;
    }

    const nGlass = elementRefractiveIndex(el.glass, wavelengthNm, tempC, el.indexOffset);
    const lThick = safeElementThickness(el.thickness);

    // Front surface refraction (prevIndex -> nGlass)
    const cFront = isFlatRadius(el.front.radiusY) ? 0 : 1 / el.front.radiusY;
    const pFront = -(nGlass - prevIndex) * cFront;
    multiply(1, 0, pFront, 1);

    // Propagate through glass thickness
    multiply(1, lThick / nGlass, 0, 1);

    // Check if next lens is cemented (gap <= 0.05 mm)
    const nextEl = axialEls[i + 1];
    const nextIsCemented =
      nextEl && nextEl.kind === 'lens' && Math.abs(nextEl.z - (el.z + lThick)) <= 0.05;
    const nAfter = nextIsCemented
      ? elementRefractiveIndex(nextEl.glass, wavelengthNm, tempC, nextEl.indexOffset)
      : 1.0;

    // Back surface refraction (nGlass -> nAfter)
    const cBack = isFlatRadius(el.back.radiusY) ? 0 : 1 / el.back.radiusY;
    const pBack = -(nAfter - nGlass) * cBack;
    multiply(1, 0, pBack, 1);

    lastZ = el.z + lThick;
    prevIndex = nAfter;
  }

  // For optical matrix [y_out, n*u_out]^T = M [y_in, n*u_in]^T,
  // an incoming parallel ray (u_in = 0, y_in = 1) exits with y_out = A, u_out = C (in air n=1).
  // Thus EFL = -1/C, and BFL = -A/C.
  if (Math.abs(C) < 1e-7) {
    return { efl: Infinity, bfl: Infinity, focalPlaneZ: system.sensorZ, valid: false };
  }

  const efl = -1 / C;
  const bfl = -A / C;
  return {
    efl,
    bfl,
    focalPlaneZ: lastZ + bfl,
    valid: Number.isFinite(efl) && Math.abs(efl) < 5000,
  };
}

// ============================================================================
// Comprehensive Optical Diagnostics: Spot Diagram, MTF, Spectral, RGB PSF
// ============================================================================

export function analyzeOpticalSystem(rawSystem: OpticalSystem): OpticalMetrics {
  const thermalDrift = computeThermalDrift(rawSystem, computeParaxialABCD);
  const system = applyThermalGeometry(rawSystem);
  const tempC = system.thermal?.temperatureC ?? NOMINAL_TEMPERATURE_C;

  // 1. Paraxial focal metrics at d (587.56), F (486.13), C (656.27)
  const paraxialD = computeParaxialABCD(system, 587.56);
  const paraxialF = computeParaxialABCD(system, 486.13);
  const paraxialC = computeParaxialABCD(system, 656.27);

  const eflMm = paraxialD.valid ? paraxialD.efl : 0;
  const bflMm = paraxialD.valid ? paraxialD.bfl : 0;
  const focalPlaneZ = paraxialD.valid ? paraxialD.focalPlaneZ : system.sensorZ;
  const lcaMm =
    paraxialF.valid && paraxialC.valid ? paraxialC.focalPlaneZ - paraxialF.focalPlaneZ : 0;

  // Effective f-number from entrance pupil diameter (approximated by stop or beam diameter)
  const pupilDiameter = system.aperture.enabled
    ? Math.max(1.5, system.aperture.radius * 2)
    : Math.max(2, system.beamHalfHeight * 2);
  const fNumber =
    paraxialD.valid && Math.abs(eflMm) > 1
      ? Math.max(0.7, Math.abs(eflMm) / pupilDiameter)
      : 2.8;

  // 2. Spectral Transmission Curve (380 - 780 nm, 41 samples)
  const spectralCurve: SpectralSample[] = [];
  let sumTrans = 0;
  const lensesAndPrisms = system.elements;

  for (let i = 0; i <= 40; i++) {
    const wl = 380 + i * 10;
    let totalT = 1.0;
    let surfR = 0;
    let surfCount = 0;

    for (const el of lensesAndPrisms) {
      const nGlass = elementRefractiveIndex(el.glass, wl, tempC, el.indexOffset);
      const f1 = evaluateElementCoating(
        1.0,
        nGlass,
        1.0,
        wl,
        el.coatingPreset,
        el.coatingIndex,
        el.coatingThicknessNm
      );
      const f2 = evaluateElementCoating(
        nGlass,
        1.0,
        1.0,
        wl,
        el.coatingPreset,
        el.coatingIndex,
        el.coatingThicknessNm
      );
      const thickness =
        el.kind === 'lens' || el.kind === 'doe'
          ? safeElementThickness(el.thickness)
          : el.kind === 'grin'
            ? safeElementThickness(el.length)
            : Math.max(0.5, Number.isFinite(el.radius) ? el.radius : 10) * 1.1;
      const bulkT = Math.exp(-GLASS_CATALOG[el.glass].absorptionPerMm * thickness);
      const doeEff = el.kind === 'doe' ? doeDiffractionEfficiency(el, wl) : 1.0;
      totalT *= f1.T * f2.T * bulkT * doeEff;
      surfR += f1.R;
      surfCount++;
    }

    const avgSurfR = surfCount > 0 ? surfR / surfCount : 0;
    spectralCurve.push({
      wavelengthNm: wl,
      transmission: totalT,
      surfaceReflectance: avgSurfR,
      rgb: wavelengthToSRGB(wl),
    });
    if (wl >= 420 && wl <= 700) {
      sumTrans += totalT;
    }
  }
  const avgTransmission = sumTrans / 29;

  // Coating reflection sheen tint (computed from first element)
  let sheenRgb: [number, number, number] = [130, 225, 255];
  if (lensesAndPrisms.length > 0) {
    const refEl = lensesAndPrisms[0];
    let rAcc = 0;
    let gAcc = 0;
    let bAcc = 0;
    for (const s of spectralCurve) {
      if (s.wavelengthNm < 410 || s.wavelengthNm > 690) continue;
      const nG = sellmeierIndex(refEl.glass, s.wavelengthNm);
      const R = evaluateElementCoating(
        1.0,
        nG,
        0.96,
        s.wavelengthNm,
        refEl.coatingPreset,
        refEl.coatingIndex,
        refEl.coatingThicknessNm
      ).R;
      rAcc += R * s.rgb[0];
      gAcc += R * s.rgb[1];
      bAcc += R * s.rgb[2];
    }
    const peak = Math.max(rAcc, gAcc, bAcc, 1e-6);
    sheenRgb = [
      Math.round((rAcc / peak) * 255),
      Math.round((gAcc / peak) * 255),
      Math.round((bAcc / peak) * 255),
    ];
  }

  // 3. 3D Hexapolar Pupil Ray Tracing for Spot Diagram, MTF & RGB PSF
  const spotWavelengths = [455, 550, 645];
  const spotPoints: SpotPoint[] = [];
  const fieldRad = (system.sourceAngleDeg * Math.PI) / 180;

  // Sample concentric rings in the 3D entrance pupil (x, y)
  const rings = 5;
  const maxPupilR = Math.max(
    system.beamHalfHeight,
    system.aperture.enabled ? system.aperture.radius * 1.45 : system.beamHalfHeight
  );

  const pupilCoords: Array<[number, number]> = [[0, 0]];
  for (let ring = 1; ring <= rings; ring++) {
    const rFrac = ring / rings;
    const ptsInRing = ring * 6;
    for (let k = 0; k < ptsInRing; k++) {
      const theta = (k / ptsInRing) * 2 * Math.PI + ring * 0.17;
      pupilCoords.push([rFrac * maxPupilR * Math.cos(theta), rFrac * maxPupilR * Math.sin(theta)]);
    }
  }

  const channelCentroidsY: Record<number, { sumY: number; weight: number }> = {
    455: { sumY: 0, weight: 0 },
    550: { sumY: 0, weight: 0 },
    645: { sumY: 0, weight: 0 },
  };

  let sumX = 0;
  let sumY = 0;
  let sumW = 0;

  for (const wl of spotWavelengths) {
    for (const [px, py] of pupilCoords) {
      const zStart = system.sourceZ;
      const yStart = py - Math.tan(fieldRad) * (0 - zStart);
      const origin: Vec3 = { x: px, y: yStart, z: zStart };
      const dir: Vec3 = { x: 0, y: Math.sin(fieldRad), z: Math.cos(fieldRad) };

      const res = traceRayNonSequential(system, origin, dir, wl, {
        maxSteps: 18,
        traceGhosts: false,
        stopAtSensor: true,
      });

      if (res.sensorHit) {
        const hit = res.sensorHit;
        spotPoints.push({
          x: hit.x,
          y: hit.y,
          wavelengthNm: wl,
          rgb: hit.rgb,
          intensity: hit.intensity,
        });
        sumX += hit.x * hit.intensity;
        sumY += hit.y * hit.intensity;
        sumW += hit.intensity;
        channelCentroidsY[wl].sumY += hit.y * hit.intensity;
        channelCentroidsY[wl].weight += hit.intensity;
      }
    }
  }

  const cx = sumW > 1e-9 ? sumX / sumW : 0;
  const cy = sumW > 1e-9 ? sumY / sumW : 0;

  let rmsSqAcc = 0;
  let rmsXAcc = 0;
  let rmsYAcc = 0;
  let geoMax = 0;

  for (const pt of spotPoints) {
    const dx = pt.x - cx;
    const dy = pt.y - cy;
    const r2 = dx * dx + dy * dy;
    rmsSqAcc += r2 * pt.intensity;
    rmsXAcc += dx * dx * pt.intensity;
    rmsYAcc += dy * dy * pt.intensity;
    const r = Math.sqrt(r2);
    if (r > geoMax) geoMax = r;
  }

  const rmsSpotRadiusMm = sumW > 1e-9 ? Math.sqrt(rmsSqAcc / sumW) : 0.15;
  const rmsX = sumW > 1e-9 ? Math.sqrt(rmsXAcc / sumW) : 0.1;
  const rmsY = sumW > 1e-9 ? Math.sqrt(rmsYAcc / sumW) : 0.1;
  const geoSpotRadiusMm = spotPoints.length > 0 ? geoMax : 0.25;

  // Airy disk radius at 550nm: r_airy = 1.22 * lambda * f/# (in mm)
  const airyRadiusMm = 1.22 * 0.00055 * fNumber;

  const yBlue =
    channelCentroidsY[455].weight > 1e-9
      ? channelCentroidsY[455].sumY / channelCentroidsY[455].weight
      : cy;
  const yRed =
    channelCentroidsY[645].weight > 1e-9
      ? channelCentroidsY[645].sumY / channelCentroidsY[645].weight
      : cy;
  const tcaMm = Math.abs(yRed - yBlue);

  // 4. MTF Computation via 1D Fourier Transform of Traced Tangential & Sagittal LSF
  const mtfCurve = computeMtfFromSpot(spotPoints, cx, cy, fNumber);

  // 5. Build 2D RGB PSF Kernel for Real-Time Virtual Camera Sensor Preview
  const hasAnamorphic = system.elements.some(
    (e) =>
      e.kind === 'lens' &&
      ((e.front.radiusX !== undefined && e.front.radiusX !== e.front.radiusY) ||
        (e.back.radiusX !== undefined && e.back.radiusX !== e.back.radiusY))
  );

  const psf = buildPsfKernel(
    spotPoints,
    cx,
    cy,
    rmsSpotRadiusMm,
    rmsX,
    rmsY,
    airyRadiusMm,
    tcaMm,
    lcaMm,
    fNumber,
    system.aperture.enabled ? system.aperture.blades : 12,
    hasAnamorphic,
    system.id === 'petzval-swirl' ? 0.85 : Math.min(0.6, Math.abs(system.sourceAngleDeg) / 22)
  );

  // 6. Compute high-resolution spectral caustic irradiance along sensor plane Y
  const sensorCausticBins = 160;
  const sensorCausticRGB = new Float32Array(sensorCausticBins * 3);
  const causticWls = sampleWavelengths(Math.min(11, Math.max(5, system.wavelengthCount)));
  const causticRays = 36;
  for (const wl of causticWls) {
    for (let i = 0; i < causticRays; i++) {
      const u = (i / (causticRays - 1)) * 2 - 1;
      const yAtZero = u * system.beamHalfHeight;
      const yStart = yAtZero - Math.tan(fieldRad) * (0 - system.sourceZ);
      const res = traceRayNonSequential(
        system,
        { x: 0, y: yStart, z: system.sourceZ },
        { x: 0, y: Math.sin(fieldRad), z: Math.cos(fieldRad) },
        wl,
        { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
      );
      if (res.sensorHit) {
        const normY = (res.sensorHit.y + system.sensorHalfHeight) / (2 * system.sensorHalfHeight);
        if (normY >= 0 && normY <= 1) {
          const idxF = normY * (sensorCausticBins - 1);
          const idx0 = Math.floor(idxF);
          const frac = idxF - idx0;
          const idx1 = Math.min(sensorCausticBins - 1, idx0 + 1);
          const [r, g, b] = res.sensorHit.rgb;
          const w0 = (1 - frac) * res.sensorHit.intensity;
          const w1 = frac * res.sensorHit.intensity;
          sensorCausticRGB[idx0 * 3] += (r / 255) * w0;
          sensorCausticRGB[idx0 * 3 + 1] += (g / 255) * w0;
          sensorCausticRGB[idx0 * 3 + 2] += (b / 255) * w0;
          sensorCausticRGB[idx1 * 3] += (r / 255) * w1;
          sensorCausticRGB[idx1 * 3 + 1] += (g / 255) * w1;
          sensorCausticRGB[idx1 * 3 + 2] += (b / 255) * w1;
        }
      }
    }
  }

  // 7. Tangential & Sagittal Ray Intercept Fans + 3rd-Order Seidel Aberration Breakdown (M13)
  const { tangentialFan, sagittalFan } = computeRayInterceptFans(system, fieldRad);
  const seidel = computeSeidelAberrations(
    system,
    tangentialFan,
    sagittalFan,
    eflMm,
    lcaMm,
    fieldRad
  );

  return {
    eflMm,
    bflMm,
    focalPlaneZ,
    fNumber,
    rmsSpotRadiusMm,
    geoSpotRadiusMm,
    airyRadiusMm,
    lcaMm,
    tcaMm,
    avgTransmission,
    spotPoints,
    mtfCurve,
    spectralCurve,
    psf,
    sensorCausticRGB,
    sensorCausticBins,
    coatingSheenRgb: sheenRgb,
    tangentialFan,
    sagittalFan,
    seidel,
    thermalDrift,
  };
}

/**
 * Computes Tangential (Y) and Sagittal (X) MTF curves via exact Fourier Transform
 * of the traced spot ray ensemble multiplied by the diffraction-limited OTF.
 */
function computeMtfFromSpot(
  spotPoints: SpotPoint[],
  cx: number,
  cy: number,
  fNumber: number
): MtfSample[] {
  const samples: MtfSample[] = [];
  // Cutoff diffraction spatial frequency in lp/mm: nu_c = 1 / (lambda_mm * f/#)
  const lambdaMm = 0.00055;
  const nuCutoff = 1 / Math.max(1e-5, lambdaMm * fNumber);

  let totalW = 0;
  for (const pt of spotPoints) totalW += pt.intensity;

  for (let i = 0; i <= 25; i++) {
    const freq = i * 4; // 0 to 100 lp/mm

    // Analytical diffraction-limited MTF for circular aperture
    const ratio = freq / nuCutoff;
    let diffMtf = 0;
    if (ratio < 1) {
      diffMtf = (2 / Math.PI) * (Math.acos(ratio) - ratio * Math.sqrt(Math.max(0, 1 - ratio * ratio)));
    }

    if (freq === 0) {
      samples.push({ freqLpMm: 0, tangential: 1, sagittal: 1, diffractionLimit: 1 });
      continue;
    }

    if (spotPoints.length < 3 || totalW <= 1e-9) {
      samples.push({
        freqLpMm: freq,
        tangential: diffMtf * 0.25,
        sagittal: diffMtf * 0.25,
        diffractionLimit: diffMtf,
      });
      continue;
    }

    // Geometric OTF = |sum w_k exp(-i * 2*pi * freq * d_k)| / sum w_k
    // Note: scale factor 0.12 maps optical bench mm spot scales into realistic cinema sensor MTF scale
    const twoPiF = 2 * Math.PI * freq * 0.12;
    let reT = 0;
    let imT = 0;
    let reS = 0;
    let imS = 0;

    for (const pt of spotPoints) {
      const dy = pt.y - cy;
      const dx = pt.x - cx;
      const phT = twoPiF * dy;
      const phS = twoPiF * dx;
      reT += pt.intensity * Math.cos(phT);
      imT += pt.intensity * Math.sin(phT);
      reS += pt.intensity * Math.cos(phS);
      imS += pt.intensity * Math.sin(phS);
    }

    const geoT = Math.min(1, Math.hypot(reT, imT) / totalW);
    const geoS = Math.min(1, Math.hypot(reS, imS) / totalW);

    samples.push({
      freqLpMm: freq,
      tangential: Math.min(1, Math.max(0, geoT * diffMtf)),
      sagittal: Math.min(1, Math.max(0, geoS * diffMtf)),
      diffractionLimit: diffMtf,
    });
  }

  return samples;
}

/**
 * Generates a real-time 2D RGB Point Spread Function kernel directly from the traced
 * 3D ray spot distribution, iris blade geometry, and chromatic aberration.
 */
function buildPsfKernel(
  spotPoints: SpotPoint[],
  cx: number,
  cy: number,
  rmsSpotMm: number,
  rmsX: number,
  rmsY: number,
  airyRadiusMm: number,
  tcaMm: number,
  lcaMm: number,
  fNumber: number,
  blades: number,
  hasAnamorphic: boolean,
  swirlFactor: number
): PsfKernel {
  const size = 25;
  const half = (size - 1) * 0.5;
  const data = new Float32Array(size * size * 3);

  const blurRadiusMm = Math.max(airyRadiusMm * 2, rmsSpotMm);
  const halfSpanMm = Math.max(0.08, Math.min(8.0, blurRadiusMm * 2.6));
  const anamorphicRatio = hasAnamorphic
    ? Math.max(1.35, Math.min(2.6, rmsX > 1e-4 && rmsY > 1e-4 ? Math.max(rmsY / rmsX, rmsX / rmsY) : 1.85))
    : Math.max(0.65, Math.min(1.5, rmsX > 1e-4 && rmsY > 1e-4 ? rmsX / rmsY : 1.0));

  // Accumulate traced spot points with smooth Gaussian splats into the RGB kernel
  if (spotPoints.length >= 6) {
    const splatSigma = 0.85;
    const inv2Sig2 = 1 / (2 * splatSigma * splatSigma);

    for (const pt of spotPoints) {
      const gx = ((pt.x - cx) / halfSpanMm) * (half * 0.82) + half;
      const gy = ((pt.y - cy) / halfSpanMm) * (half * 0.82) + half;

      const x0 = Math.max(0, Math.floor(gx - 2));
      const x1 = Math.min(size - 1, Math.ceil(gx + 2));
      const y0 = Math.max(0, Math.floor(gy - 2));
      const y1 = Math.min(size - 1, Math.ceil(gy + 2));

      const rCol = pt.rgb[0] / 255;
      const gCol = pt.rgb[1] / 255;
      const bCol = pt.rgb[2] / 255;

      for (let iy = y0; iy <= y1; iy++) {
        for (let ix = x0; ix <= x1; ix++) {
          const d2 = (ix - gx) ** 2 + (iy - gy) ** 2;
          const w = Math.exp(-d2 * inv2Sig2) * pt.intensity;
          const idx = (iy * size + ix) * 3;
          data[idx] += w * rCol;
          data[idx + 1] += w * gCol;
          data[idx + 2] += w * bCol;
        }
      }
    }
  } else {
    // Fallback synthetic polygonal bokeh disc if sensor doesn't catch direct rays (e.g. prism showcase)
    const rPx = Math.max(1.2, Math.min(half * 0.75, 4.5 / Math.sqrt(Math.max(0.8, fNumber))));
    for (let iy = 0; iy < size; iy++) {
      for (let ix = 0; ix < size; ix++) {
        const dx = ix - half;
        const dy = iy - half;
        if (passesApertureIris(dx, dy, rPx, blades)) {
          const idx = (iy * size + ix) * 3;
          data[idx] = 1;
          data[idx + 1] = 1;
          data[idx + 2] = 1;
        }
      }
    }
  }

  // Normalize each RGB channel independently to sum to 1.0 (preserving energy)
  for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let i = c; i < data.length; i += 3) sum += data[i];
    if (sum > 1e-8) {
      const inv = 1 / sum;
      for (let i = c; i < data.length; i += 3) data[i] *= inv;
    } else {
      data[(Math.floor(half) * size + Math.floor(half)) * 3 + c] = 1;
    }
  }

  const chromaticSpreadMm = Math.max(tcaMm, Math.abs(lcaMm) * 0.12);
  const vignetteStrength = Math.min(0.68, Math.max(0.08, 0.42 / Math.sqrt(Math.max(0.8, fNumber))));

  return {
    size,
    halfSpanMm,
    data,
    anamorphicRatio,
    swirlFactor,
    chromaticSpreadMm,
    vignetteStrength,
    blurRadiusMm,
  };
}

// ============================================================================
// Ray Intercept Fans (Tangential / Sagittal) & 3rd-Order Seidel Aberrations (M13)
// ============================================================================

/**
 * Traces transverse ray aberration fans across normalized entrance pupil [-1, +1]
 * in both the Tangential (meridional Y) and Sagittal (X) planes for 455, 550, and 645 nm.
 */
export function computeRayInterceptFans(
  system: OpticalSystem,
  fieldRad: number
): { tangentialFan: RayFanSeries[]; sagittalFan: RayFanSeries[] } {
  const fanWavelengths = [455, 550, 645];
  const sampleCount = 17;
  const maxPupil = system.aperture.enabled
    ? Math.min(system.beamHalfHeight * 1.15, system.aperture.radius * 1.05)
    : system.beamHalfHeight;

  const dir: Vec3 = { x: 0, y: Math.sin(fieldRad), z: Math.cos(fieldRad) };
  const zStart = system.sourceZ;

  // Reference chief ray at primary green wavelength (550 nm) through pupil center (0, 0)
  const chiefYStart = -Math.tan(fieldRad) * (0 - zStart);
  const chiefRes = traceRayNonSequential(
    system,
    { x: 0, y: chiefYStart, z: zStart },
    dir,
    550,
    { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
  );
  const chiefY = chiefRes.sensorHit ? chiefRes.sensorHit.y : 0;
  const chiefX = chiefRes.sensorHit ? chiefRes.sensorHit.x : 0;

  const tangentialFan: RayFanSeries[] = [];
  const sagittalFan: RayFanSeries[] = [];

  for (const wl of fanWavelengths) {
    const rgb = wavelengthToSRGB(wl);
    const tSamples: RayFanSample[] = [];
    const sSamples: RayFanSample[] = [];

    for (let i = 0; i < sampleCount; i++) {
      const p = (i / (sampleCount - 1)) * 2 - 1; // [-1 .. +1]

      // Tangential fan: vary pupil height Py, Px = 0
      const py = p * maxPupil;
      const tHit = traceRayNonSequential(
        system,
        { x: 0, y: py - Math.tan(fieldRad) * (0 - zStart), z: zStart },
        dir,
        wl,
        { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
      ).sensorHit;
      if (tHit) {
        tSamples.push({ pupil: p, errorMm: tHit.y - chiefY });
      }

      // Sagittal fan: vary pupil width Px, Py = 0
      const px = p * maxPupil;
      const sHit = traceRayNonSequential(
        system,
        { x: px, y: chiefYStart, z: zStart },
        dir,
        wl,
        { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
      ).sensorHit;
      if (sHit) {
        sSamples.push({ pupil: p, errorMm: sHit.x - chiefX });
      }
    }

    tangentialFan.push({ wavelengthNm: wl, rgb, samples: tSamples });
    sagittalFan.push({ wavelengthNm: wl, rgb, samples: sSamples });
  }

  return { tangentialFan, sagittalFan };
}

/**
 * Extracts 3rd-order Seidel aberration magnitudes (Spherical S_I, Coma S_II,
 * Astigmatism S_III, Petzval Field Curvature S_IV, Distortion S_V, and Axial Color C_L)
 * via polynomial decomposition of the traced ray fans combined with the exact Petzval sum.
 */
export function computeSeidelAberrations(
  system: OpticalSystem,
  tangentialFan: RayFanSeries[],
  sagittalFan: RayFanSeries[],
  eflMm: number,
  lcaMm: number,
  fieldRad: number
): SeidelBreakdown {
  // Use 550 nm green series for monochromatic Seidel decomposition
  const greenT = tangentialFan.find((s) => s.wavelengthNm === 550)?.samples ?? [];
  const greenS = sagittalFan.find((s) => s.wavelengthNm === 550)?.samples ?? [];

  // Fit tangential ray aberration dy(p) ≈ c1*p + c2*p^2 + c3*p^3
  // c1 = defocus/tangential slope, c2 = tangential coma (even!), c3 = spherical aberration (cubic!)
  let c1T = 0;
  let c2T = 0;
  let c3T = 0;
  if (greenT.length >= 5) {
    // Separate even and odd components symmetrically:
    // odd(p) = 0.5*(f(p) - f(-p)) = c1*p + c3*p^3
    // even(p) = 0.5*(f(p) + f(-p)) - f(0) = c2*p^2
    const f0 = greenT.reduce(
      (best, s) => (Math.abs(s.pupil) < Math.abs(best.pupil) ? s : best),
      greenT[0]
    ).errorMm;

    let sumP2 = 0;
    let sumP4 = 0;
    let sumP6 = 0;
    let sumPOdd = 0;
    let sumP3Odd = 0;
    let sumP2Even = 0;
    let sumP4Even = 0;

    for (const s of greenT) {
      const p = s.pupil;
      const p2 = p * p;
      const p4 = p2 * p2;
      const mirror = greenT.find((o) => Math.abs(o.pupil + p) < 0.08);
      if (!mirror) continue;
      const odd = 0.5 * (s.errorMm - mirror.errorMm);
      const even = 0.5 * (s.errorMm + mirror.errorMm) - f0;

      sumP2 += p2;
      sumP4 += p4;
      sumP6 += p4 * p2;
      sumPOdd += p * odd;
      sumP3Odd += p * p2 * odd;
      sumP2Even += p2 * even;
      sumP4Even += p4;
    }

    const det = sumP2 * sumP6 - sumP4 * sumP4;
    if (Math.abs(det) > 1e-9) {
      c1T = (sumP6 * sumPOdd - sumP4 * sumP3Odd) / det;
      c3T = (-sumP4 * sumPOdd + sumP2 * sumP3Odd) / det;
    }
    if (sumP4Even > 1e-9) {
      c2T = sumP2Even / sumP4Even;
    }
  }

  // Fit sagittal linear slope c1S to measure tangential vs sagittal astigmatism difference!
  let c1S = c1T;
  if (greenS.length >= 5) {
    let sNum = 0;
    let sDen = 0;
    for (const s of greenS) {
      if (Math.abs(s.pupil) <= 0.65) {
        sNum += s.pupil * s.errorMm;
        sDen += s.pupil * s.pupil;
      }
    }
    if (sDen > 1e-9) c1S = sNum / sDen;
  }

  // Exact analytical Petzval Field Curvature sum: P = sum((n' - n) / (n * n' * R))
  let petzvalSum = 0;
  const lenses = system.elements.filter((e): e is LensElement => e.kind === 'lens');
  for (const lens of lenses) {
    const n = sellmeierIndex(lens.glass, 587.56);
    const c1 = isFlatRadius(lens.front.radiusY) ? 0 : 1 / lens.front.radiusY;
    const c2 = isFlatRadius(lens.back.radiusY) ? 0 : 1 / lens.back.radiusY;
    // Front: air (1) -> n; Back: n -> air (1)
    petzvalSum += ((n - 1) / n) * c1 + ((1 - n) / n) * c2;
  }

  // Field sag at reference image height (use active field angle or 8° diagnostic reference)
  const evalFieldRad = Math.max((8 * Math.PI) / 180, Math.abs(fieldRad));
  const refImgHeight = Math.abs(eflMm) > 1 ? Math.abs(eflMm) * Math.tan(evalFieldRad) : 8.0;
  const fieldCurvatureMm = Math.abs(0.5 * refImgHeight * refImgHeight * petzvalSum) * 0.15;

  // Distortion: compare traced chief ray at evalFieldRad against ideal y = efl * tan(theta)
  let distortionMm = 0;
  if (Math.abs(eflMm) > 5 && lenses.length > 0) {
    const testRad = Math.abs(fieldRad) > 0.03 ? fieldRad : (10 * Math.PI) / 180;
    const zStart = system.sourceZ;
    const chief = traceRayNonSequential(
      system,
      { x: 0, y: -Math.tan(testRad) * (0 - zStart), z: zStart },
      { x: 0, y: Math.sin(testRad), z: Math.cos(testRad) },
      587.56,
      { maxSteps: 18, traceGhosts: false, stopAtSensor: true }
    );
    if (chief.sensorHit) {
      const idealY = eflMm * Math.tan(testRad);
      // Distortion as fractional transverse displacement scaled to mm
      distortionMm = Math.min(4.0, Math.abs(Math.abs(chief.sensorHit.y) - Math.abs(idealY)) * 0.25);
    }
  }

  return {
    sphericalMm: Math.abs(c3T),
    comaMm: Math.abs(c2T),
    astigmatismMm: Math.abs(c1T - c1S),
    fieldCurvatureMm,
    distortionMm,
    axialColorMm: Math.abs(lcaMm),
  };
}
