/**
 * LumenForge — Real Image Upload & GPU Spatially-Varying Lens Convolution Camera (M18)
 *
 * Physical Real-Time Through-Lens Camera Simulator:
 * - Extracts genuine radially varying optical aberrations across field radius r ∈ [0, 1]
 *   (0°, 7°, 14°) directly from the active optical bench via exact 3D skew-ray tracing:
 *     1. Spatially-varying anisotropic PSF blur kernel (tangential vs. sagittal blur radii,
 *        Petzval corner swirl & astigmatic elongation, spherical ring weight, and N-blade
 *        polygonal iris bokeh highlights for 5–13 blades)
 *     2. Real Lateral & Longitudinal Chromatic Aberration (independent R/G/B radial
 *        magnification offsets + per-channel longitudinal blur spread from C/d/F lines)
 *     3. Radial Barrel / Pincushion Distortion computed from real chief-ray image height
 *        vs. paraxial image height at the active CMOS sensor plane
 *     4. Natural cos⁴θ illumination falloff + 3D entrance-pupil mechanical cat's-eye vignetting
 *     5. Fresnel veiling glare, thin-film coating sheen ghosting, and 2× anamorphic streaks
 * - Executes via a fast WebGL2 GLSL ES 3.00 fragment shader with automatic deterministic
 *   CPU pixel-buffer / Canvas2D fallback (works identically in headless Node tests & any browser)
 * - Supports 100% local user photograph upload / drag-and-drop (FileReader / createImageBitmap,
 *   zero network requests) alongside 3 high-contrast procedural test scenes:
 *   Neon Night City, Deep-Field Starfield, and ISO 12233 Resolution & Distortion Chart.
 */

import { FRAUNHOFER } from './sellmeier.js';
import { computeCoatingSheenColor, normalizeCoatingId } from './coatings.js';
import { computeParaxialABCD } from './sensor.js';
import {
  compileOpticalSystem3D,
  findChiefRayAim,
  traceSingleRay3D,
  trace3DSpotDiagram,
  computeFieldCurvatureAstigmatism,
} from './skew-raytracer.js';

export const CAMERA_SCENES = [
  { id: 'night-city', label: 'Night', fullName: 'Neon Night City' },
  { id: 'starfield', label: 'Stars', fullName: 'Deep-Field Starfield' },
  { id: 'iso-chart', label: 'Chart', fullName: 'ISO 12233 Resolution Chart' },
  { id: 'photo', label: 'Photo', fullName: 'Uploaded Photo' },
];

export const CAMERA_FIELD_ANGLES = [0, 7, 14];

/**
 * Normalize legacy scene IDs ('res-chart' -> 'iso-chart').
 */
export function normalizeCameraScene(sceneId) {
  if (sceneId === 'res-chart' || sceneId === 'iso-chart') return 'iso-chart';
  if (sceneId === 'starfield' || sceneId === 'photo' || sceneId === 'night-city') return sceneId;
  return 'night-city';
}

// ── WebGL2 GLSL ES 3.00 Camera Lens Convolution Shaders ────────────────────

/**
 * Full-screen triangle vertex shader for the WebGL2 spatially-varying lens convolution pass.
 */
export const CAMERA_VERT_GLSL = `#version 300 es
precision highp float;

out vec2 v_uv;

void main() {
  vec2 pos = vec2(
    float((gl_VertexID & 1) << 2) - 1.0,
    float((gl_VertexID & 2) << 1) - 1.0
  );
  // Flip Y so top-left of 2D source texture maps to top-left of canvas
  v_uv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

/**
 * WebGL2 Fragment Shader performing real-time spatially-varying physical lens imaging:
 * - Radial barrel / pincushion distortion (k1, k2)
 * - Independent R / G / B lateral chromatic aberration magnification shift
 * - Spatially-varying tangential/sagittal PSF blur kernel with Petzval swirl rotation,
 *   N-blade polygonal aperture shaping, cat's-eye mechanical clipping, spherical aberration
 *   outer bokeh rim highlights, longitudinal RGB chromatic blur scaling, & anamorphic squeeze
 * - Natural cos^4(theta) + mechanical cat's-eye vignetting
 * - Thin-film coating ghost reflection, Fresnel veiling glare & anamorphic horizontal streaks
 * - Live Raw vs. Through-Lens split-screen wipe
 */
export const CAMERA_CONVOLVE_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_sceneTex;
uniform vec2 u_resolution;
uniform float u_aspect;
uniform float u_splitPos;       // [0..1] Left = Raw input, Right = Through-Lens output

// Radial barrel / pincushion distortion coefficients (inverse sensor -> scene mapping)
uniform float u_distK1;
uniform float u_distK2;

// Real field-sampled tangential & sagittal PSF blur radii (normalized to image height) at [0°, 7°, 14°]
uniform vec3 u_blurT;
uniform vec3 u_blurS;

// Combined cos^4(theta) * mechanical transmission vignetting at [0°, 7°, 14°]
uniform vec3 u_vignette;

// Real Lateral Chromatic Aberration radial magnification offsets (Red vs Green, Blue vs Green)
uniform float u_lcaRed;
uniform float u_lcaBlue;

// Longitudinal Chromatic Aberration per-channel blur radius multipliers
uniform vec3 u_rgbBlurScale;

// Aperture & aberration shaping parameters
uniform float u_blades;           // 5..13 polygonal iris blades
uniform float u_ringWeight;       // Spherical aberration outer bokeh ring [0..1]
uniform float u_petzvalSwirl;     // Tangential swirl strength [0..1]
uniform float u_catEye;           // Off-axis mechanical cat's-eye clipping [0..0.75]
uniform float u_anamorphicSqueeze;// 1.0 = spherical, 2.0 = 2x anamorphic cinema oval
uniform float u_veilingGlare;     // Fresnel ghost / glare haze [0..0.65]
uniform vec3 u_flareTint;         // Reflected thin-film sheen RGB tint
uniform float u_isAnamorphicFlare;// > 0.5 enables horizontal cyan/amber cinema streak flare

out vec4 fragColor;

const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;
const float GOLDEN_ANGLE = 2.39996322973;

vec3 srgbToLinear(vec3 c) {
  vec3 v = clamp(c, 0.0, 1.0);
  vec3 lo = v / 12.92;
  vec3 hi = pow((v + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), v));
}

vec3 linearToSrgb(vec3 c) {
  vec3 v = clamp(c, 0.0, 1.0);
  vec3 lo = v * 12.92;
  vec3 hi = 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), v));
}

// Smooth quadratic interpolation across field nodes r = 0.0 (0°), 0.5 (7°), 1.0 (14°)
float interpField3(vec3 v, float r) {
  float t = clamp(r, 0.0, 1.0);
  float w0 = (1.0 - t) * (1.0 - 2.0 * t);
  float w1 = 4.0 * t * (1.0 - t);
  float w2 = t * (2.0 * t - 1.0);
  float q = w0 * v.x + w1 * v.y + w2 * v.z;
  // Guard against quadratic overshoot by blending safely within node envelope
  float lo = min(v.x, min(v.y, v.z));
  float hi = max(v.x, max(v.y, v.z));
  return clamp(q, lo * 0.9, hi * 1.12);
}

// Regular N-blade polygonal iris mask in normalized pupil coordinates (px, py)
float polygonApertureMask(vec2 p, float blades) {
  float rho = length(p);
  if (rho > 1.04) return 0.0;
  float n = clamp(floor(blades + 0.5), 5.0, 13.0);
  float sector = TWO_PI / n;
  float halfSec = sector * 0.5;
  float inradius = cos(halfSec);
  float ang = atan(p.y, p.x);
  float local = mod(ang + halfSec + TWO_PI, sector) - halfSec;
  float apothem = rho * cos(local);
  return 1.0 - smoothstep(inradius - 0.06, inradius + 0.05, apothem);
}

// Sample texture in linear light with soft border frame outside [0, 1]^2
vec3 sampleSceneLinear(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    vec2 over = max(vec2(0.0), max(-uv, uv - 1.0));
    float fade = exp(-dot(over, over) * 900.0);
    vec2 clamped = clamp(uv, vec2(0.001), vec2(0.999));
    return srgbToLinear(texture(u_sceneTex, clamped).rgb) * fade * 0.18;
  }
  return srgbToLinear(texture(u_sceneTex, uv).rgb);
}

void main() {
  // Raw side of live split-screen wipe
  if (u_splitPos > 0.001 && v_uv.x < u_splitPos) {
    vec3 rawCol = texture(u_sceneTex, v_uv).rgb;
    fragColor = vec4(clamp(rawCol, 0.0, 1.0), 1.0);
    return;
  }

  float aspect = max(u_aspect, 0.25);
  vec2 centered = (v_uv - 0.5) * vec2(aspect, 1.0);
  float maxR = length(vec2(aspect * 0.5, 0.5));
  float rNorm = clamp(length(centered) / max(maxR, 1e-4), 0.0, 1.0);
  float r2 = rNorm * rNorm;
  float r4 = r2 * r2;

  // 1. Radial Barrel / Pincushion Distortion (inverse sensor -> scene mapping)
  float distScale = clamp(1.0 + u_distK1 * r2 + u_distK2 * r4, 0.62, 1.48);
  vec2 pDist = centered * distScale;

  // 2. Real Lateral Chromatic Aberration (independent R/G/B radial magnification)
  float lcaProfile = 0.28 + 0.72 * r2;
  vec2 pR = pDist * clamp(1.0 - u_lcaRed * lcaProfile, 0.88, 1.12);
  vec2 pG = pDist;
  vec2 pB = pDist * clamp(1.0 - u_lcaBlue * lcaProfile, 0.88, 1.12);

  vec2 invAspect = vec2(1.0 / aspect, 1.0);
  vec2 uvR = pR * invAspect + 0.5;
  vec2 uvG = pG * invAspect + 0.5;
  vec2 uvB = pB * invAspect + 0.5;

  // 3. Spatially-varying Tangential & Sagittal PSF blur radii across [0°, 7°, 14°]
  float blurT = max(0.0, interpField3(u_blurT, rNorm));
  float blurS = max(0.0, interpField3(u_blurS, rNorm));

  // Local radial (tangential) and azimuthal (sagittal / Petzval swirl) orthonormal basis
  float cLen = length(centered);
  vec2 eRad = cLen > 1e-4 ? (centered / cLen) : vec2(1.0, 0.0);
  vec2 eTan = vec2(-eRad.y, eRad.x);

  // Subtle Petzval tangential stretch toward corners
  float swirlStretch = 1.0 + u_petzvalSwirl * r2 * 0.55;
  float effBlurT = blurT * (1.0 - u_petzvalSwirl * r2 * 0.22);
  float effBlurS = blurS * swirlStretch;

  // Anamorphic squeeze turns bokeh discs into vertical cinema ovals
  float squeeze = max(1.0, u_anamorphicSqueeze);

  float maxBlur = max(effBlurT, effBlurS) * max(u_rgbBlurScale.r, max(u_rgbBlurScale.g, u_rgbBlurScale.b));
  vec3 accum = vec3(0.0);
  vec3 wSum = vec3(0.0);

  if (maxBlur < 0.0012) {
    // Razor-sharp center fast path (still preserves exact distortion & lateral CA!)
    accum.r = sampleSceneLinear(uvR).r;
    accum.g = sampleSceneLinear(uvG).g;
    accum.b = sampleSceneLinear(uvB).b;
    wSum = vec3(1.0);
  } else {
    // 61-tap Vogel-spiral polygonal bokeh kernel with subtle interleaved gradient dither
    // for silky-smooth photographic bokeh & crisp N-blade polygonal silhouettes at Cinema resolution
    const int TAPS = 61;
    float catOffset = clamp(u_catEye * rNorm * 0.72, 0.0, 0.62);
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float jitterAng = (ign - 0.5) * 0.55;
    float jitterRho = (fract(ign * 7.31) - 0.5) * 0.42;

    for (int i = 0; i < TAPS; i++) {
      float fi = float(i);
      float rho = (i == 0) ? 0.0 : clamp(sqrt((fi + 0.45 + jitterRho) / float(TAPS)), 0.0, 1.0);
      float ang = fi * GOLDEN_ANGLE + jitterAng;
      vec2 pupil = vec2(cos(ang), sin(ang)) * rho;

      // Polygonal iris diaphragm transmission (evaluated in unjittered pupil frame so blades stay razor-crisp)
      float polyW = (i == 0) ? 1.0 : polygonApertureMask(pupil, u_blades);
      if (polyW <= 0.002) continue;

      // Mechanical cat's-eye vignetting: offset second pupil circle clips off-axis bokeh
      float catDist = length(pupil - vec2(catOffset, 0.0));
      float catMask = 1.0 - smoothstep(0.84, 1.04, catDist);
      float apMask = polyW * mix(1.0, catMask, smoothstep(0.12, 0.85, rNorm));
      if (apMask <= 0.002) continue;

      // Spherical aberration radial energy profile (brighter outer bokeh rim when SA is high)
      float rimProfile = mix(1.0 - 0.18 * rho * rho, 0.58 + 0.82 * smoothstep(0.55, 0.96, rho), u_ringWeight);
      float baseW = apMask * rimProfile;

      // Orient pupil in local radial/tangential basis (or vertical/horizontal when anamorphic)
      vec2 worldOff;
      if (squeeze > 1.12) {
        worldOff = vec2(pupil.x * (effBlurS / squeeze), pupil.y * effBlurT);
      } else {
        worldOff = eRad * (pupil.x * effBlurT) + eTan * (pupil.y * effBlurS);
      }
      vec2 uvOff = worldOff * invAspect;

      // Independent per-channel longitudinal chromatic bokeh scale (R/G/B)
      vec3 cR = sampleSceneLinear(uvR + uvOff * u_rgbBlurScale.r);
      vec3 cG = sampleSceneLinear(uvG + uvOff * u_rgbBlurScale.g);
      vec3 cB = sampleSceneLinear(uvB + uvOff * u_rgbBlurScale.b);

      // Specular bokeh highlight energy weighting so bright point sources bloom authentically
      float hlR = 1.0 + 1.85 * smoothstep(0.62, 1.0, cR.r);
      float hlG = 1.0 + 1.85 * smoothstep(0.62, 1.0, cG.g);
      float hlB = 1.0 + 1.85 * smoothstep(0.62, 1.0, cB.b);

      accum.r += cR.r * baseW * hlR;
      accum.g += cG.g * baseW * hlG;
      accum.b += cB.b * baseW * hlB;

      wSum.r += baseW * hlR;
      wSum.g += baseW * hlG;
      wSum.b += baseW * hlB;
    }
    accum /= max(wSum, vec3(1e-5));
  }

  // 4. Natural cos^4(theta) + Mechanical Cat's-Eye Vignetting
  float vig = clamp(interpField3(u_vignette, rNorm), 0.06, 1.0);
  vec3 imaged = accum * vig;

  // 5. Internal Fresnel Ghost Reflection + Thin-Film Veiling Glare
  if (u_veilingGlare > 0.015) {
    vec2 ghostUv = vec2(1.0 - v_uv.x, 1.0 - v_uv.y);
    vec3 g0 = sampleSceneLinear(ghostUv);
    vec3 g1 = sampleSceneLinear(ghostUv + vec2(0.018, 0.012));
    vec3 g2 = sampleSceneLinear(ghostUv - vec2(0.018, 0.012));
    vec3 g3 = sampleSceneLinear(ghostUv + vec2(-0.015, 0.016));
    vec3 ghostSample = (g0 + g1 + g2 + g3) * 0.25;
    float ghostBright = smoothstep(0.42, 0.95, max(ghostSample.r, max(ghostSample.g, ghostSample.b)));
    imaged += ghostSample * ghostBright * u_flareTint * (u_veilingGlare * 0.34);

    // Subtle center-weighted Fresnel veiling contrast haze (drops sharply with AR coating!)
    float veil = u_veilingGlare * 0.14 * (1.0 - 0.55 * r2);
    imaged = imaged * (1.0 - veil * 0.35) + u_flareTint * (veil * 0.42);
  }

  // 6. Horizontal Cinema Anamorphic Streak Flare on bright highlights
  if (u_isAnamorphicFlare > 0.5) {
    vec3 streak = vec3(0.0);
    for (int s = -6; s <= 6; s++) {
      float fs = float(s);
      float w = exp(-abs(fs) * 0.38);
      vec2 suv = clamp(uvG + vec2(fs * 0.024, 0.0), vec2(0.0), vec2(1.0));
      vec3 sc = sampleSceneLinear(suv);
      float lum = dot(sc, vec3(0.2126, 0.7152, 0.0722));
      float mask = smoothstep(0.58, 0.98, lum);
      streak += sc * mask * w;
    }
    imaged += (streak / 5.2) * u_flareTint * 0.65;
  }

  vec3 srgb = linearToSrgb(clamp(imaged, 0.0, 1.0));
  fragColor = vec4(srgb, 1.0);
}
`;

// ── Physical Field Profile Extraction (0° / 7° / 14°) ──────────────────────

function _camClamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : (v > hi ? hi : v);
}

function _camComputeBandCentroidAndRms(hits, minWl, maxWl, fallbackY, fallbackRms) {
  let sw = 0;
  let sy = 0;
  let count = 0;
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.wavelength >= minWl && h.wavelength <= maxWl) {
      const w = Math.max(0.01, h.intensity || 1);
      sw += w;
      sy += w * h.y;
      count++;
    }
  }
  if (count === 0 || sw <= 1e-9) {
    return { valid: false, y: fallbackY, rms: fallbackRms };
  }
  const meanY = sy / sw;
  let s2 = 0;
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.wavelength >= minWl && h.wavelength <= maxWl) {
      const w = Math.max(0.01, h.intensity || 1);
      const dy = h.y - meanY;
      s2 += w * dy * dy;
    }
  }
  return { valid: true, y: meanY, rms: Math.sqrt(s2 / sw) };
}

/**
 * Extract the active optical system's real radially varying field aberration profile
 * across field angles 0°, 7°, 14° (field radius r ∈ [0, 1]):
 * - Tangential & Sagittal PSF blur radii (mm and normalized sensor fraction)
 * - Radial Barrel / Pincushion Distortion (%) and inverse radial polynomial (k1, k2)
 * - Real Lateral Chromatic Aberration (R/G/B radial magnification shift & μm span)
 * - Longitudinal Chromatic Aberration per-channel blur scales (R/G/B)
 * - Combined natural cos⁴θ + 3D entrance-pupil mechanical cat's-eye vignetting ∈ [0, 1]
 * - Aperture blades, spherical ring weight, Petzval swirl, anamorphic squeeze, veiling glare
 *
 * @param {Array} elements - Active LumenForge optical elements
 * @param {Object|null} diagnostics - Optional diagnostics bundle (reuses diagnostics.skew3d if present)
 * @param {Object} options - Optional overrides (sensorX, source, coatingOverride, blades, anamorphicSqueeze, etc.)
 */
export function extractLensFieldProfile(elements, diagnostics = null, options = {}) {
  const safeElements = Array.isArray(elements) ? elements : [];
  const source = options.source ?? {};
  const sensorX = Number.isFinite(options.sensorX)
    ? options.sensorX
    : (Number.isFinite(diagnostics?.sensorX) ? diagnostics.sensorX : 100);
  const coatingOverride = options.coatingOverride ?? null;

  const paraxial = diagnostics?.paraxial ?? computeParaxialABCD(safeElements, FRAUNHOFER.d, source.beamHeight ?? 30);
  const existingSpots = diagnostics?.skew3d?.spotsByField || null;

  // Compile 3D system once if we need chief rays or missing field spots
  const surfaces = compileOpticalSystem3D(safeElements, {
    coatingOverride,
    polygonalIris: false,
  });

  const angles = CAMERA_FIELD_ANGLES;
  const spots = {};
  for (const ang of angles) {
    if (existingSpots && existingSpots[ang]) {
      spots[ang] = existingSpots[ang];
    } else {
      spots[ang] = trace3DSpotDiagram(safeElements, {
        fieldAngleDeg: ang,
        sensorX,
        rings: options.rings ?? 4,
        wavelengths: [FRAUNHOFER.F, FRAUNHOFER.d, FRAUNHOFER.C],
        source,
        surfaces,
        fNumber: paraxial.fNumber,
        ghostEnergyRatio: diagnostics?.ghostEnergyRatio ?? 0,
      });
    }
  }

  // Trace exact chief rays at 1° (paraxial reference height), 7°, and 14° across C/d/F lines
  const traceChiefHeight = (angleDeg, wl) => {
    const aim = findChiefRayAim(safeElements, surfaces, angleDeg, source, wl);
    if (!aim.hasAxialOptics) return null;
    const rad = (angleDeg * Math.PI) / 180;
    const res = traceSingleRay3D(
      {
        ox: aim.startX,
        oy: aim.chiefY0,
        oz: 0,
        dx: Math.cos(rad),
        dy: Math.sin(rad),
        dz: 0,
        wavelength: wl,
        intensity: 1.0,
      },
      surfaces,
      { sensorX, sensorHalfHeight: 320, ignoreStops: true, maxBounces: 18 }
    );
    if (!res.sensorHit || !Number.isFinite(res.sensorHit.y)) return null;
    return res.sensorHit.y;
  };

  // Paraxial linear image scale H0 = y_chief(1°) / tan(1°) at active sensorX
  const yParax1 = paraxial.valid ? traceChiefHeight(1.0, FRAUNHOFER.d) : null;
  const tan1 = Math.tan(Math.PI / 180);
  let paraxialScaleMm = (yParax1 !== null && Math.abs(yParax1) > 1e-4)
    ? (yParax1 / tan1)
    : (paraxial.valid && Number.isFinite(paraxial.efl) ? -paraxial.efl : 0);

  const hasImagingProjection = Boolean(paraxial.valid && Number.isFinite(paraxialScaleMm) && Math.abs(paraxialScaleMm) > 2.0);
  const fullFieldTan = Math.tan((14 * Math.PI) / 180);
  const refSensorHalfHeightMm = hasImagingProjection
    ? Math.max(6.0, Math.min(85.0, Math.abs(paraxialScaleMm * fullFieldTan)))
    : 18.0;

  // Build per-field physical metrics at 0°, 7°, 14°
  const fields = [];
  for (let i = 0; i < angles.length; i++) {
    const ang = angles[i];
    const rField = i / (angles.length - 1); // 0.0, 0.5, 1.0
    const rad = (ang * Math.PI) / 180;
    const spot = spots[ang];
    const hits = spot?.hits || [];

    const chiefD = ang === 0 ? 0 : (traceChiefHeight(ang, FRAUNHOFER.d) ?? spot?.centroidY ?? 0);
    const chiefR = ang === 0 ? 0 : traceChiefHeight(ang, FRAUNHOFER.C);
    const chiefB = ang === 0 ? 0 : traceChiefHeight(ang, FRAUNHOFER.F);

    const paraxY = hasImagingProjection ? paraxialScaleMm * Math.tan(rad) : 0;

    // Real radial distortion % = (y_chief - y_paraxial) / y_paraxial * 100
    let distortionPct = 0;
    if (ang > 0 && hasImagingProjection && Math.abs(paraxY) > 0.25 && Number.isFinite(chiefD)) {
      const rawPct = ((chiefD - paraxY) / paraxY) * 100;
      distortionPct = Number.isFinite(rawPct) ? _camClamp(rawPct, -30, 30) : 0;
    }

    // Real Lateral Chromatic Aberration (C-line Red vs d-line Green vs F-line Blue)
    const bandR = _camComputeBandCentroidAndRms(hits, 610, 720, chiefR ?? chiefD, spot?.rmsRadiusMm ?? 0);
    const bandG = _camComputeBandCentroidAndRms(hits, 540, 610, chiefD, spot?.rmsRadiusMm ?? 0);
    const bandB = _camComputeBandCentroidAndRms(hits, 400, 520, chiefB ?? chiefD, spot?.rmsRadiusMm ?? 0);

    const yR = chiefR !== null ? chiefR : bandR.y;
    const yG = Number.isFinite(chiefD) && ang > 0 ? chiefD : bandG.y;
    const yB = chiefB !== null ? chiefB : bandB.y;

    let lcaRedFrac = 0;
    let lcaBlueFrac = 0;
    let lateralCaMm = 0;
    if (ang > 0 && hasImagingProjection && Math.abs(yG) > 0.25) {
      lcaRedFrac = _camClamp((yR - yG) / yG, -0.06, 0.06);
      lcaBlueFrac = _camClamp((yB - yG) / yG, -0.06, 0.06);
      lateralCaMm = Math.abs(yR - yB);
    }

    // Natural cos^4(theta) illumination law + real 3D mechanical cat's-eye pupil transmission
    const cos4 = Math.pow(Math.cos(rad), 4);
    const mechTransmission = (spot && spot.totalRays > 0)
      ? _camClamp(spot.transmissionFraction, 0.12, 1.0)
      : 1.0;
    // Normalize mechanical transmission relative to on-axis opening so stopped-down irises
    // still peak at 1.0 on-axis while off-axis cat's-eye clipping darkens corners naturally
    const rawVignette = _camClamp(cos4 * mechTransmission, 0.08, 1.0);

    const rmsT = Number.isFinite(spot?.rmsT) && hits.length > 0
      ? spot.rmsT
      : (diagnostics?.rmsRadiusMm ?? 0.25);
    const rmsS = Number.isFinite(spot?.rmsS) && hits.length > 0
      ? spot.rmsS
      : (diagnostics?.rmsRadiusMm ?? 0.25);

    // Map physical spot RMS (mm) into normalized sensor blur radius (fraction of frame height)
    const blurTNorm = _camClamp((rmsT / refSensorHalfHeightMm) * 1.18, 0.0, 0.072);
    const blurSNorm = _camClamp((rmsS / refSensorHalfHeightMm) * 1.18, 0.0, 0.072);

    fields.push({
      angleDeg: ang,
      rField,
      chiefHeightMm: Number.isFinite(chiefD) ? chiefD : 0,
      paraxialHeightMm: paraxY,
      distortionPct,
      cos4,
      mechTransmission,
      rawVignette,
      vignette: rawVignette, // normalized below relative to on-axis mechanical opening
      rmsT,
      rmsS,
      rmsRadiusMm: Number.isFinite(spot?.rmsRadiusMm) ? spot.rmsRadiusMm : Math.hypot(rmsT, rmsS),
      blurTNorm,
      blurSNorm,
      lcaRedFrac,
      lcaBlueFrac,
      lateralCaMm,
      rmsR: bandR.rms,
      rmsG: bandG.rms,
      rmsB: bandB.rms,
    });
  }

  // Normalize vignetting by on-axis mechanical transmission (keeping exact cos^4(theta) rolloff!)
  const onAxisMech = Math.max(0.15, fields[0].mechTransmission);
  for (let i = 0; i < fields.length; i++) {
    const relMech = _camClamp(fields[i].mechTransmission / onAxisMech, 0.12, 1.0);
    fields[i].relMechTransmission = relMech;
    fields[i].vignette = _camClamp(fields[i].cos4 * relMech, 0.08, 1.0);
  }
  // Enforce monotonic physical corner vignetting cap (on-axis <= 1.0)
  fields[0].vignette = 1.0;

  // Fit smooth radial distortion polynomial D(r) = d1*r^2 + d2*r^4 -> inverse k1, k2
  const d7 = fields[1].distortionPct / 100;
  const d14 = fields[2].distortionPct / 100;
  const d1 = (16 * d7 - d14) / 3;
  const d2 = d14 - d1;
  // Clamp visual inverse warp safely so extreme lenses remain smooth and invertible
  const distK1 = _camClamp(-d1, -0.26, 0.26);
  const distK2 = _camClamp(d1 * d1 - d2, -0.18, 0.18);

  // Lateral CA edge shifts (amplified gracefully only within physical bounds when non-zero)
  const lcaRed = _camClamp(fields[2].lcaRedFrac, -0.045, 0.045);
  const lcaBlue = _camClamp(fields[2].lcaBlueFrac, -0.045, 0.045);
  const lateralCaUm = fields[2].lateralCaMm * 1000;

  // Longitudinal Chromatic Aberration per-channel blur radius multipliers
  const psf = diagnostics?.psf || null;
  const rMm = Math.max(0.02, psf?.rRadMm ?? fields[0].rmsR ?? fields[0].rmsRadiusMm ?? 0.2);
  const gMm = Math.max(0.02, psf?.gRadMm ?? fields[0].rmsG ?? fields[0].rmsRadiusMm ?? 0.2);
  const bMm = Math.max(0.02, psf?.bRadMm ?? fields[0].rmsB ?? fields[0].rmsRadiusMm ?? 0.2);
  const meanCh = Math.max(0.02, (rMm + gMm + bMm) / 3);
  const rgbBlurScale = [
    _camClamp(rMm / meanCh, 0.65, 1.55),
    _camClamp(gMm / meanCh, 0.65, 1.55),
    _camClamp(bMm / meanCh, 0.65, 1.55),
  ];

  // Field curvature / astigmatism & Petzval swirl metric
  const fc = diagnostics?.skew3d?.fieldCurvature
    ?? (hasImagingProjection
      ? computeFieldCurvatureAstigmatism(safeElements, { maxFieldDeg: 14, steps: 5, source, surfaces })
      : { valid: false, maxAstigmatismMm: 0 });
  const astigRatio = fields[2].rmsT + fields[2].rmsS > 1e-4
    ? Math.abs(fields[2].rmsS - fields[2].rmsT) / (fields[2].rmsS + fields[2].rmsT)
    : 0;
  const petzvalSwirl = _camClamp(
    (psf?.petzvalSwirl ?? 0.22) * 0.65 + astigRatio * 0.55 + Math.min(0.35, (fc?.maxAstigmatismMm || 0) * 0.04),
    0,
    1
  );

  // Off-axis mechanical cat's-eye clipping factor
  const catEye = _camClamp((1 - fields[2].relMechTransmission) * 1.15 + petzvalSwirl * 0.22, 0, 0.72);

  // Aperture diaphragm blades, spherical aberration bokeh rim, anamorphic squeeze & coating tint
  const apertureEl = safeElements.find((e) => e.type === 'aperture' && e.enabled !== false);
  const blades = Math.max(5, Math.min(13, Math.round(options.blades ?? psf?.blades ?? apertureEl?.blades ?? 9)));
  const ringWeight = _camClamp(psf?.ringWeight ?? 0.42, 0.08, 0.95);
  const anamorphicSqueeze = _camClamp(options.anamorphicSqueeze ?? psf?.anamorphicSqueeze ?? 1.0, 1.0, 2.4);
  const veilingGlare = _camClamp(psf?.veilingGlare ?? ((diagnostics?.ghostEnergyRatio || 0) * 1.45), 0, 0.65);

  // Determine reflected thin-film flare tint from active glass coating
  let flareTint = [0.68, 0.84, 1.0];
  if (psf?.hasAmberCoating && !psf?.hasCyanCoating) {
    flareTint = [1.0, 0.72, 0.34];
  } else if (psf?.hasCyanCoating) {
    flareTint = [0.34, 0.86, 1.0];
  } else {
    const coatedEl = safeElements.find(
      (e) => e.enabled !== false && (e.type === 'lens' || e.type === 'doublet')
    );
    if (coatedEl) {
      const coatId = coatingOverride !== null ? coatingOverride : normalizeCoatingId(coatedEl.coating);
      if (coatId !== 'none') {
        const sheen = computeCoatingSheenColor(
          coatId,
          coatedEl.glass || coatedEl.glass1 || 'N-BK7',
          coatedEl.coatingLambdaNm || 550,
          0,
          coatingOverride !== null ? null : coatedEl.coatingStack
        );
        if (sheen && sheen.rgb255) {
          flareTint = [
            _camClamp(sheen.rgb255[0] / 255, 0.25, 1.0),
            _camClamp(sheen.rgb255[1] / 255, 0.25, 1.0),
            _camClamp(sheen.rgb255[2] / 255, 0.25, 1.0),
          ];
        }
      }
    }
  }

  return {
    valid: hasImagingProjection,
    sensorX,
    fNumber: Number.isFinite(paraxial.fNumber) ? paraxial.fNumber : 2.8,
    eflMm: Number.isFinite(paraxial.efl) ? paraxial.efl : NaN,
    defocusMm: Number.isFinite(diagnostics?.defocusMm) ? diagnostics.defocusMm : 0,
    refSensorHalfHeightMm,
    fields,
    // Compact shader-ready vectors across [0°, 7°, 14°]
    blurT: [fields[0].blurTNorm, fields[1].blurTNorm, fields[2].blurTNorm],
    blurS: [fields[0].blurSNorm, fields[1].blurSNorm, fields[2].blurSNorm],
    vignette: [fields[0].vignette, fields[1].vignette, fields[2].vignette],
    distortionPct7: fields[1].distortionPct,
    distortionPct14: fields[2].distortionPct,
    distK1,
    distK2,
    lcaRed,
    lcaBlue,
    lateralCaUm,
    lcaSpanMm: Number.isFinite(diagnostics?.lcaSpanMm) ? diagnostics.lcaSpanMm : 0,
    rgbBlurScale,
    blades,
    ringWeight,
    petzvalSwirl,
    catEye,
    anamorphicSqueeze,
    veilingGlare,
    flareTint,
    isAnamorphicFlare: anamorphicSqueeze > 1.15,
  };
}

// ── Deterministic Procedural Test Scene Generators (0 External Assets) ─────

const _CAM_NIGHT_BOKEH_LIGHTS = [
  // Skyline tower beacons & rooftop signs
  { x: 0.08, y: 0.22, r: 0.011, c: [255, 180, 90] },
  { x: 0.16, y: 0.30, r: 0.010, c: [80, 235, 255] },
  { x: 0.24, y: 0.16, r: 0.013, c: [255, 95, 145] },
  { x: 0.34, y: 0.24, r: 0.012, c: [255, 225, 130] },
  { x: 0.45, y: 0.19, r: 0.014, c: [105, 245, 255] },
  { x: 0.56, y: 0.26, r: 0.011, c: [255, 135, 80] },
  { x: 0.67, y: 0.17, r: 0.013, c: [195, 135, 255] },
  { x: 0.78, y: 0.23, r: 0.012, c: [255, 210, 115] },
  { x: 0.89, y: 0.29, r: 0.011, c: [75, 245, 215] },
  { x: 0.94, y: 0.18, r: 0.010, c: [255, 115, 155] },
  // Midground neon street lights & bokeh point speculars
  { x: 0.06, y: 0.54, r: 0.014, c: [255, 125, 75] },
  { x: 0.15, y: 0.61, r: 0.015, c: [255, 220, 125] },
  { x: 0.26, y: 0.50, r: 0.012, c: [90, 220, 255] },
  { x: 0.36, y: 0.63, r: 0.016, c: [255, 85, 130] },
  { x: 0.48, y: 0.53, r: 0.014, c: [255, 242, 185] },
  { x: 0.58, y: 0.62, r: 0.015, c: [80, 240, 255] },
  { x: 0.68, y: 0.49, r: 0.013, c: [255, 175, 95] },
  { x: 0.79, y: 0.63, r: 0.016, c: [255, 100, 155] },
  { x: 0.88, y: 0.55, r: 0.014, c: [115, 250, 220] },
  { x: 0.94, y: 0.67, r: 0.012, c: [255, 200, 110] },
  // Foreground headlights & wet-asphalt speculars
  { x: 0.12, y: 0.83, r: 0.015, c: [255, 244, 210] },
  { x: 0.28, y: 0.86, r: 0.016, c: [255, 85, 75] },
  { x: 0.46, y: 0.81, r: 0.017, c: [115, 238, 255] },
  { x: 0.64, y: 0.85, r: 0.016, c: [255, 208, 120] },
  { x: 0.83, y: 0.83, r: 0.015, c: [255, 105, 150] },
];

const _CAM_DEEP_STARS = [
  { x: 0.50, y: 0.48, r: 0.015, c: [235, 245, 255] }, // Vega A0
  { x: 0.22, y: 0.28, r: 0.013, c: [255, 180, 110] }, // Betelgeuse M2
  { x: 0.78, y: 0.30, r: 0.014, c: [155, 215, 255] }, // Rigel B8
  { x: 0.32, y: 0.72, r: 0.012, c: [255, 238, 175] }, // Capella G8
  { x: 0.72, y: 0.74, r: 0.013, c: [200, 230, 255] },
  { x: 0.10, y: 0.16, r: 0.011, c: [255, 225, 165] }, // Corner swirl probes
  { x: 0.90, y: 0.16, r: 0.011, c: [150, 215, 255] },
  { x: 0.10, y: 0.84, r: 0.011, c: [175, 225, 255] },
  { x: 0.90, y: 0.84, r: 0.011, c: [255, 170, 125] },
  { x: 0.14, y: 0.52, r: 0.010, c: [185, 225, 255] },
  { x: 0.86, y: 0.54, r: 0.010, c: [255, 200, 145] },
  { x: 0.38, y: 0.18, r: 0.009, c: [255, 245, 220] },
  { x: 0.62, y: 0.18, r: 0.010, c: [160, 215, 255] },
  { x: 0.42, y: 0.85, r: 0.009, c: [255, 220, 170] },
  { x: 0.60, y: 0.84, r: 0.010, c: [175, 220, 255] },
  { x: 0.28, y: 0.47, r: 0.008, c: [235, 242, 255] },
  { x: 0.66, y: 0.52, r: 0.009, c: [255, 215, 180] },
  { x: 0.06, y: 0.34, r: 0.008, c: [255, 240, 215] },
  { x: 0.94, y: 0.38, r: 0.008, c: [180, 225, 255] },
  { x: 0.06, y: 0.70, r: 0.008, c: [255, 195, 140] },
  { x: 0.94, y: 0.68, r: 0.008, c: [220, 238, 255] },
];

/**
 * Render one of the 3 crisp built-in high-contrast procedural scenes directly onto a 2D canvas.
 */
export function renderProceduralSceneCanvas(canvas, sceneId = 'night-city', width = 512, height = 320) {
  if (!canvas) return null;
  const w = Math.max(64, Math.round(width));
  const h = Math.max(40, Math.round(height));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const scene = normalizeCameraScene(sceneId);
  ctx.save();

  if (scene === 'iso-chart') {
    // High-contrast ISO 12233 Resolution, Distortion Grid & Lateral CA Test Chart
    ctx.fillStyle = '#0d1320';
    ctx.fillRect(0, 0, w, h);

    // Subtle rectilinear calibration grid (reveals barrel / pincushion distortion immediately!)
    ctx.strokeStyle = 'rgba(175, 206, 245, 0.36)';
    ctx.lineWidth = Math.max(1, w / 360);
    const cols = 10;
    const rows = 6;
    for (let c = 1; c < cols; c++) {
      const gx = (c / cols) * w;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let r = 1; r < rows; r++) {
      const gy = (r / rows) * h;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    // Crisp outer frame border (highlights barrel bowing & corner vignetting)
    const pad = Math.max(6, Math.round(Math.min(w, h) * 0.045));
    ctx.strokeStyle = '#eef5ff';
    ctx.lineWidth = Math.max(1.5, w / 240);
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    // Center high-contrast Siemens Star (resolution & astigmatism probe)
    const cx = w * 0.5;
    const cy = h * 0.5;
    const starR = Math.min(w, h) * 0.30;
    const spokes = 24;
    ctx.fillStyle = '#f4f8ff';
    for (let i = 0; i < spokes; i++) {
      const a0 = (i / spokes) * Math.PI * 2;
      const a1 = ((i + 0.5) / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, starR, a0, a1);
      ctx.closePath();
      ctx.fill();
    }
    // Inner reference bullseye
    ctx.fillStyle = '#0d1320';
    ctx.beginPath();
    ctx.arc(cx, cy, starR * 0.14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6cf7d2';
    ctx.lineWidth = Math.max(1.2, w / 320);
    ctx.beginPath();
    ctx.arc(cx, cy, starR, 0, Math.PI * 2);
    ctx.stroke();

    // Four high-contrast corner slanted-edge MTF & Lateral CA blocks
    const sqSize = Math.min(w, h) * 0.16;
    const corners = [
      [pad + sqSize * 0.72, pad + sqSize * 0.68, 0.09],
      [w - pad - sqSize * 0.72, pad + sqSize * 0.68, -0.09],
      [pad + sqSize * 0.72, h - pad - sqSize * 0.68, -0.09],
      [w - pad - sqSize * 0.72, h - pad - sqSize * 0.68, 0.09],
    ];
    for (const [bx, by, rot] of corners) {
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(rot);
      ctx.fillStyle = '#f8fbff';
      ctx.fillRect(-sqSize * 0.5, -sqSize * 0.5, sqSize, sqSize);
      ctx.fillStyle = '#090d16';
      ctx.fillRect(-sqSize * 0.28, -sqSize * 0.28, sqSize * 0.56, sqSize * 0.56);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-sqSize * 0.1, -sqSize * 0.1, sqSize * 0.2, sqSize * 0.2);
      ctx.restore();
    }

    // Left & right USAF / ISO 12233 bar triplets across spatial frequencies
    const barGroups = [
      { yFrac: 0.30, bw: w * 0.011, bh: h * 0.12 },
      { yFrac: 0.47, bw: w * 0.007, bh: h * 0.10 },
      { yFrac: 0.62, bw: w * 0.0045, bh: h * 0.085 },
      { yFrac: 0.74, bw: w * 0.0028, bh: h * 0.07 },
    ];
    ctx.fillStyle = '#f4f8ff';
    for (const g of barGroups) {
      const gx = pad + w * 0.035;
      const gy = g.yFrac * h;
      for (let b = 0; b < 4; b++) {
        ctx.fillRect(gx + b * g.bw * 2, gy, g.bw, g.bh);
        ctx.fillRect(w - gx - g.bh, gy + b * g.bw * 2, g.bh, g.bw);
      }
    }

    // Top & bottom calibrated color checker patches (reveals color transmission & glare)
    const swatches = ['#ff595e', '#ffca3a', '#5ef2c8', '#4ea8de', '#b388ff', '#ffffff'];
    const swW = w * 0.038;
    const swH = h * 0.042;
    const startX = cx - (swatches.length * swW * 1.15) * 0.5;
    for (let i = 0; i < swatches.length; i++) {
      ctx.fillStyle = swatches[i];
      ctx.fillRect(startX + i * swW * 1.15, pad + h * 0.025, swW, swH);
    }

    // Crisp corner fiducial crosses
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.2, w / 340);
    const crossPts = [
      [w * 0.25, h * 0.5],
      [w * 0.75, h * 0.5],
      [w * 0.5, h * 0.13],
      [w * 0.5, h * 0.87],
    ];
    for (const [kx, ky] of crossPts) {
      const arm = Math.min(w, h) * 0.032;
      ctx.beginPath();
      ctx.moveTo(kx - arm, ky); ctx.lineTo(kx + arm, ky);
      ctx.moveTo(kx, ky - arm); ctx.lineTo(kx, ky + arm);
      ctx.stroke();
    }
  } else if (scene === 'starfield') {
    // Deep-Field Starfield with subtle emission nebula & crisp spectral point stars
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.04, w * 0.5, h * 0.5, w * 0.72);
    bg.addColorStop(0, '#0f1830');
    bg.addColorStop(0.55, '#060a16');
    bg.addColorStop(1, '#02040a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Dual emission nebula wash
    const neb1 = ctx.createRadialGradient(w * 0.34, h * 0.42, 4, w * 0.34, h * 0.42, w * 0.34);
    neb1.addColorStop(0, 'rgba(72, 132, 255, 0.22)');
    neb1.addColorStop(0.5, 'rgba(170, 68, 175, 0.10)');
    neb1.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = neb1;
    ctx.fillRect(0, 0, w, h);

    const neb2 = ctx.createRadialGradient(w * 0.68, h * 0.58, 4, w * 0.68, h * 0.58, w * 0.28);
    neb2.addColorStop(0, 'rgba(48, 200, 190, 0.15)');
    neb2.addColorStop(0.6, 'rgba(35, 95, 195, 0.06)');
    neb2.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = neb2;
    ctx.fillRect(0, 0, w, h);

    // Deterministic background star dust (LCG so never flickers)
    let seed = 133791;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 140; i++) {
      const sx = rand() * w;
      const sy = rand() * h;
      const sr = 0.6 + rand() * 1.1;
      const alpha = 0.25 + rand() * 0.55;
      ctx.fillStyle = `rgba(210, 228, 255, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }

    // Bright catalog stars (become crisp Airy points in focus, N-blade bokeh orbs out of focus)
    ctx.globalCompositeOperation = 'lighter';
    for (const st of _CAM_DEEP_STARS) {
      const px = st.x * w;
      const py = st.y * h;
      const r = Math.max(2.0, st.r * Math.min(w, h) * 1.15);
      const [cr, cg, cb] = st.c;
      const g = ctx.createRadialGradient(px, py, 0, px, py, r * 1.8);
      g.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
      g.addColorStop(0.32, `rgba(${cr}, ${cg}, ${cb}, 0.96)`);
      g.addColorStop(0.7, `rgba(${cr}, ${cg}, ${cb}, 0.28)`);
      g.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r * 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  } else {
    // Neon Night City: architectural skyline silhouettes + glowing window grids + neon speculars
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#050915');
    sky.addColorStop(0.55, '#0e1933');
    sky.addColorStop(0.74, '#182442');
    sky.addColorStop(1, '#070a13');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Skyline skyscrapers with illuminated architectural window grids
    const towers = [
      [0.02, 0.30, 0.11],
      [0.14, 0.21, 0.10],
      [0.25, 0.13, 0.12],
      [0.39, 0.18, 0.13],
      [0.54, 0.24, 0.11],
      [0.67, 0.15, 0.13],
      [0.82, 0.25, 0.15],
    ];
    for (let ti = 0; ti < towers.length; ti++) {
      const [bx, by, bw] = towers[ti];
      const rx = bx * w;
      const ry = by * h;
      const rw = bw * w;
      const rh = h * (0.74 - by);
      ctx.fillStyle = '#0c1528';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = 'rgba(95, 145, 215, 0.24)';
      ctx.lineWidth = 1;
      ctx.strokeRect(rx, ry, rw, rh);

      // Crisp geometric window rows (reveals sharpness & barrel distortion!)
      const cols = 4;
      const rows = Math.max(4, Math.floor(rh / (h * 0.042)));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const hash = ((ti * 37 + r * 17 + c * 13) % 11);
          if (hash < 4) continue;
          const wx = rx + (c + 0.22) * (rw / cols);
          const wy = ry + (r + 0.3) * (rh / rows);
          const ww = (rw / cols) * 0.56;
          const wh = Math.max(1.5, (rh / rows) * 0.42);
          ctx.fillStyle = hash > 8
            ? 'rgba(110, 232, 255, 0.78)'
            : (hash > 6 ? 'rgba(255, 205, 118, 0.75)' : 'rgba(255, 130, 165, 0.58)');
          ctx.fillRect(wx, wy, ww, wh);
        }
      }
    }

    // Wet avenue reflection plane with lane markings
    const roadGrad = ctx.createLinearGradient(0, h * 0.73, 0, h);
    roadGrad.addColorStop(0, '#162544');
    roadGrad.addColorStop(0.35, '#0b1222');
    roadGrad.addColorStop(1, '#050810');
    ctx.fillStyle = roadGrad;
    ctx.fillRect(0, h * 0.73, w, h * 0.27);

    // Perspective street lane stripes
    ctx.strokeStyle = 'rgba(255, 215, 135, 0.55)';
    ctx.lineWidth = Math.max(1.5, w / 280);
    ctx.beginPath();
    ctx.moveTo(w * 0.47, h * 0.73); ctx.lineTo(w * 0.30, h);
    ctx.moveTo(w * 0.53, h * 0.73); ctx.lineTo(w * 0.70, h);
    ctx.stroke();

    // Neon signage bars
    const neonBars = [
      { x: 0.16, y: 0.44, w: 0.08, h: 0.025, col: '#ff4d8d' },
      { x: 0.42, y: 0.39, w: 0.11, h: 0.026, col: '#3df5ff' },
      { x: 0.70, y: 0.41, w: 0.09, h: 0.025, col: '#ffb84d' },
    ];
    for (const nb of neonBars) {
      ctx.fillStyle = nb.col;
      ctx.fillRect(nb.x * w, nb.y * h, nb.w * w, nb.h * h);
    }

    // High-intensity point light sources (bloom into polygonal N-blade bokeh discs!)
    ctx.globalCompositeOperation = 'lighter';
    for (const pt of _CAM_NIGHT_BOKEH_LIGHTS) {
      const px = pt.x * w;
      const py = pt.y * h;
      const r = Math.max(2.2, pt.r * Math.min(w, h) * 1.4);
      const [cr, cg, cb] = pt.c;
      const g = ctx.createRadialGradient(px, py, 0, px, py, r * 1.7);
      g.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
      g.addColorStop(0.36, `rgba(${cr}, ${cg}, ${cb}, 0.96)`);
      g.addColorStop(0.75, `rgba(${cr}, ${cg}, ${cb}, 0.26)`);
      g.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r * 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  ctx.restore();
  return canvas;
}

/**
 * Pure-JS RGBA procedural test scene buffer generator (zero DOM/Canvas required,
 * ideal for headless Node tests & CPU fallback environments).
 *
 * Supported types: 'impulse', 'grid', 'iso-chart', 'night-city', 'starfield'
 */
export function generateProceduralScenePixels(sceneId = 'grid', width = 64, height = 40) {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const data = new Uint8ClampedArray(w * h * 4);

  // Fill opaque dark neutral studio background
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    data[o] = 14;
    data[o + 1] = 14;
    data[o + 2] = 14;
    data[o + 3] = 255;
  }

  const setPx = (x, y, r, g, b) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const o = (y * w + x) * 4;
    data[o] = Math.max(0, Math.min(255, Math.round(r)));
    data[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
    data[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
    data[o + 3] = 255;
  };

  if (sceneId === 'impulse') {
    // Crisp white impulse points at center and 4 corners for PSF & vignetting testing
    const pts = [
      [Math.floor(w * 0.5), Math.floor(h * 0.5)],
      [Math.floor(w * 0.12), Math.floor(h * 0.15)],
      [Math.floor(w * 0.88), Math.floor(h * 0.15)],
      [Math.floor(w * 0.12), Math.floor(h * 0.85)],
      [Math.floor(w * 0.88), Math.floor(h * 0.85)],
    ];
    for (const [cx, cy] of pts) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          setPx(cx + dx, cy + dy, 255, 255, 255);
        }
      }
    }
    return { width: w, height: h, data };
  }

  if (sceneId === 'uniform') {
    // Uniform white target for direct vignetting center-vs-corner verification
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      data[o] = 230;
      data[o + 1] = 230;
      data[o + 2] = 230;
      data[o + 3] = 255;
    }
    return { width: w, height: h, data };
  }

  // Default: crisp white high-contrast grid + corner target blocks (ideal for distortion, vignetting & lateral CA)
  const stepX = Math.max(4, Math.round(w / 8));
  const stepY = Math.max(4, Math.round(h / 6));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const onLine = (x % stepX === 0) || (y % stepY === 0) || x === w - 1 || y === h - 1;
      if (onLine) {
        setPx(x, y, 255, 255, 255);
      }
    }
  }
  // High-contrast vertical white bar near right edge (x = 0.84*w) for sharp lateral CA probe
  const barX = Math.floor(w * 0.84);
  for (let y = Math.floor(h * 0.2); y <= Math.floor(h * 0.8); y++) {
    for (let dx = -1; dx <= 1; dx++) {
      setPx(barX + dx, y, 255, 255, 255);
    }
  }
  return { width: w, height: h, data };
}

// ── Deterministic CPU Pixel-Buffer Lens Convolution Fallback ───────────────

// Fast exact sRGB <-> Linear LUTs for CPU convolution
const _CAM_SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  _CAM_SRGB_TO_LIN[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function _camLinearToSRGBByte(v) {
  const c = v <= 0 ? 0 : (v >= 1 ? 1 : v);
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

function _camInterpField3(arr, r) {
  const t = r < 0 ? 0 : (r > 1 ? 1 : r);
  const v0 = arr[0] ?? 0;
  const v1 = arr[1] ?? v0;
  const v2 = arr[2] ?? v1;
  const w0 = (1 - t) * (1 - 2 * t);
  const w1 = 4 * t * (1 - t);
  const w2 = t * (2 * t - 1);
  const q = w0 * v0 + w1 * v1 + w2 * v2;
  const lo = Math.min(v0, v1, v2);
  const hi = Math.max(v0, v1, v2);
  return Math.max(lo * 0.9, Math.min(hi * 1.12, q));
}

function _camPolygonMask(px, py, blades) {
  const rho = Math.hypot(px, py);
  if (rho > 1.04) return 0;
  const n = Math.max(5, Math.min(13, Math.round(blades || 9)));
  const sector = (Math.PI * 2) / n;
  const halfSec = sector * 0.5;
  const inradius = Math.cos(halfSec);
  const ang = Math.atan2(py, px);
  const local = (((ang + halfSec) % sector) + sector) % sector - halfSec;
  const apothem = rho * Math.cos(local);
  if (apothem <= inradius - 0.06) return 1;
  if (apothem >= inradius + 0.05) return 0;
  const u = (apothem - (inradius - 0.06)) / 0.11;
  return 1 - u * u * (3 - 2 * u);
}

// Precomputed 19-tap golden-angle Vogel spiral pupil offsets for fast deterministic CPU convolution
const _CAM_CPU_TAPS = (() => {
  const N = 19;
  const golden = 2.399963229728653;
  const taps = [];
  for (let i = 0; i < N; i++) {
    const rho = i === 0 ? 0 : Math.sqrt((i + 0.35) / N);
    const ang = i * golden;
    taps.push({ x: Math.cos(ang) * rho, y: Math.sin(ang) * rho, rho });
  }
  return taps;
})();

/**
 * Deterministic CPU pixel-buffer implementation of the spatially-varying physical lens
 * convolution pipeline (identical physics to CAMERA_CONVOLVE_FRAG_GLSL):
 * - Radial barrel/pincushion distortion (distK1, distK2)
 * - Independent R/G/B lateral chromatic aberration magnification (lcaRed, lcaBlue)
 * - Spatially-varying tangential/sagittal PSF kernel with N-blade polygonal bokeh,
 *   Petzval swirl, cat's-eye clipping, spherical ring highlights & RGB longitudinal blur scale
 * - Natural cos^4(theta) + mechanical cat's-eye vignetting
 * - Thin-film ghost reflection & Fresnel veiling glare
 * - Live Split-Screen Raw vs. Through-Lens wipe (`splitPos` in [0, 1])
 *
 * @param {Uint8ClampedArray|Uint8Array} srcPixels - Input RGBA buffer (length = width * height * 4)
 * @param {number} width
 * @param {number} height
 * @param {Object} fieldProfile - Output of `extractLensFieldProfile`
 * @param {Object} options - { splitPos: 0..1, dofBoost: 0..0.03 }
 * @returns {Uint8ClampedArray} Output RGBA buffer strictly bounded in [0, 255]
 */
export function convolveImageCPU(srcPixels, width, height, fieldProfile, options = {}) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const out = new Uint8ClampedArray(w * h * 4);
  if (!srcPixels || srcPixels.length < w * h * 4) return out;

  const fp = fieldProfile || {};
  const splitPos = _camClamp(options.splitPos ?? 0, 0, 1);
  const dofBoost = Math.max(0, options.dofBoost ?? 0);
  const aspect = w / Math.max(1, h);
  const invAspectX = 1 / aspect;
  const maxR = Math.hypot(aspect * 0.5, 0.5);

  const distK1 = Number.isFinite(fp.distK1) ? fp.distK1 : 0;
  const distK2 = Number.isFinite(fp.distK2) ? fp.distK2 : 0;
  const blurTArr = Array.isArray(fp.blurT) ? fp.blurT : [0.004, 0.008, 0.015];
  const blurSArr = Array.isArray(fp.blurS) ? fp.blurS : [0.004, 0.008, 0.015];
  const vigArr = Array.isArray(fp.vignette) ? fp.vignette : [1.0, 0.9, 0.72];
  const lcaRed = Number.isFinite(fp.lcaRed) ? fp.lcaRed : 0;
  const lcaBlue = Number.isFinite(fp.lcaBlue) ? fp.lcaBlue : 0;
  const rgbScale = Array.isArray(fp.rgbBlurScale) ? fp.rgbBlurScale : [1, 1, 1];
  const blades = Math.max(5, Math.min(13, Math.round(fp.blades ?? 9)));
  const ringWeight = _camClamp(fp.ringWeight ?? 0.4, 0, 1);
  const petzvalSwirl = _camClamp(fp.petzvalSwirl ?? 0.2, 0, 1);
  const catEye = _camClamp(fp.catEye ?? 0.25, 0, 0.75);
  const squeeze = Math.max(1.0, fp.anamorphicSqueeze ?? 1.0);
  const glare = _camClamp(fp.veilingGlare ?? 0, 0, 0.65);
  const flareTint = Array.isArray(fp.flareTint) ? fp.flareTint : [0.68, 0.84, 1.0];

  // Bilinear sample a single linear RGB channel from srcPixels
  const sampleChanLinear = (u, v, chan) => {
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      const ox = u < 0 ? -u : (u > 1 ? u - 1 : 0);
      const oy = v < 0 ? -v : (v > 1 ? v - 1 : 0);
      const fade = Math.exp(-(ox * ox + oy * oy) * 900) * 0.18;
      const cu = u < 0 ? 0 : (u > 1 ? 1 : u);
      const cv = v < 0 ? 0 : (v > 1 ? 1 : v);
      const px = Math.min(w - 1, Math.max(0, Math.round(cu * (w - 1))));
      const py = Math.min(h - 1, Math.max(0, Math.round(cv * (h - 1))));
      return _CAM_SRGB_TO_LIN[srcPixels[(py * w + px) * 4 + chan]] * fade;
    }
    const fx = u * (w - 1);
    const fy = v * (h - 1);
    const x0 = fx | 0;
    const y0 = fy | 0;
    const x1 = x0 + 1 < w ? x0 + 1 : x0;
    const y1 = y0 + 1 < h ? y0 + 1 : y0;
    const tx = fx - x0;
    const ty = fy - y0;

    const i00 = (y0 * w + x0) * 4 + chan;
    const i10 = (y0 * w + x1) * 4 + chan;
    const i01 = (y1 * w + x0) * 4 + chan;
    const i11 = (y1 * w + x1) * 4 + chan;

    const c00 = _CAM_SRGB_TO_LIN[srcPixels[i00]];
    const c10 = _CAM_SRGB_TO_LIN[srcPixels[i10]];
    const c01 = _CAM_SRGB_TO_LIN[srcPixels[i01]];
    const c11 = _CAM_SRGB_TO_LIN[srcPixels[i11]];

    const top = c00 + (c10 - c00) * tx;
    const bot = c01 + (c11 - c01) * tx;
    return top + (bot - top) * ty;
  };

  // Precompute polygonal mask and ring profile per tap
  const tapMeta = _CAM_CPU_TAPS.map((t, idx) => {
    const polyW = idx === 0 ? 1.0 : _camPolygonMask(t.x, t.y, blades);
    const rimS = t.rho <= 0.55 ? 0 : (t.rho >= 0.96 ? 1 : ((t.rho - 0.55) / 0.41));
    const smoothRim = rimS * rimS * (3 - 2 * rimS);
    const rimProfile = (1 - 0.18 * t.rho * t.rho) * (1 - ringWeight) + (0.58 + 0.82 * smoothRim) * ringWeight;
    return { x: t.x, y: t.y, polyW, baseW: polyW * rimProfile };
  });

  const maxRgbScale = Math.max(rgbScale[0], rgbScale[1], rgbScale[2]);

  for (let py = 0; py < h; py++) {
    const uvY = (py + 0.5) / h;
    const cy = uvY - 0.5;

    for (let px = 0; px < w; px++) {
      const uvX = (px + 0.5) / w;
      const dstOff = (py * w + px) * 4;

      // Raw side of split-screen wipe
      if (splitPos > 0.001 && uvX < splitPos) {
        out[dstOff] = srcPixels[dstOff];
        out[dstOff + 1] = srcPixels[dstOff + 1];
        out[dstOff + 2] = srcPixels[dstOff + 2];
        out[dstOff + 3] = 255;
        continue;
      }

      const cx = (uvX - 0.5) * aspect;
      const cLen = Math.hypot(cx, cy);
      const rNorm = Math.min(1, cLen / Math.max(maxR, 1e-4));
      const r2 = rNorm * rNorm;
      const r4 = r2 * r2;

      // 1. Radial Barrel / Pincushion Distortion
      const distScale = _camClamp(1 + distK1 * r2 + distK2 * r4, 0.62, 1.48);
      const dx = cx * distScale;
      const dy = cy * distScale;

      // 2. Lateral Chromatic Aberration (R/G/B radial magnification offsets)
      const lcaProf = 0.28 + 0.72 * r2;
      const scaleR = _camClamp(1 - lcaRed * lcaProf, 0.88, 1.12);
      const scaleB = _camClamp(1 - lcaBlue * lcaProf, 0.88, 1.12);

      const uR = dx * scaleR * invAspectX + 0.5;
      const vR = dy * scaleR + 0.5;
      const uG = dx * invAspectX + 0.5;
      const vG = dy + 0.5;
      const uB = dx * scaleB * invAspectX + 0.5;
      const vB = dy * scaleB + 0.5;

      // 3. Spatially-varying PSF blur radii across [0°, 7°, 14°]
      const rawBT = Math.max(0, _camInterpField3(blurTArr, rNorm) + dofBoost);
      const rawBS = Math.max(0, _camInterpField3(blurSArr, rNorm) + dofBoost);
      const effBT = rawBT * (1 - petzvalSwirl * r2 * 0.22);
      const effBS = rawBS * (1 + petzvalSwirl * r2 * 0.55);

      const eRadX = cLen > 1e-4 ? cx / cLen : 1;
      const eRadY = cLen > 1e-4 ? cy / cLen : 0;
      const eTanX = -eRadY;
      const eTanY = eRadX;

      let linR = 0;
      let linG = 0;
      let linB = 0;

      if (Math.max(effBT, effBS) * maxRgbScale < 0.002) {
        linR = sampleChanLinear(uR, vR, 0);
        linG = sampleChanLinear(uG, vG, 1);
        linB = sampleChanLinear(uB, vB, 2);
      } else {
        const catOff = Math.min(0.62, catEye * rNorm * 0.72);
        const catBlend = rNorm <= 0.12 ? 0 : (rNorm >= 0.85 ? 1 : (rNorm - 0.12) / 0.73);
        let sumR = 0, sumG = 0, sumB = 0;
        let wR = 0, wG = 0, wB = 0;

        for (let t = 0; t < tapMeta.length; t++) {
          const tp = tapMeta[t];
          if (tp.baseW <= 0.002) continue;

          const catD = Math.hypot(tp.x - catOff, tp.y);
          const catM = catD <= 0.84 ? 1 : (catD >= 1.04 ? 0 : 1 - (catD - 0.84) / 0.20);
          const wt = tp.baseW * (1 + (catM - 1) * catBlend);
          if (wt <= 0.002) continue;

          let offX;
          let offY;
          if (squeeze > 1.12) {
            offX = (tp.x * (effBS / squeeze)) * invAspectX;
            offY = tp.y * effBT;
          } else {
            offX = (eRadX * (tp.x * effBT) + eTanX * (tp.y * effBS)) * invAspectX;
            offY = eRadY * (tp.x * effBT) + eTanY * (tp.y * effBS);
          }

          const cR = sampleChanLinear(uR + offX * rgbScale[0], vR + offY * rgbScale[0], 0);
          const cG = sampleChanLinear(uG + offX * rgbScale[1], vG + offY * rgbScale[1], 1);
          const cB = sampleChanLinear(uB + offX * rgbScale[2], vB + offY * rgbScale[2], 2);

          const hlR = 1 + (cR > 0.62 ? 1.85 * Math.min(1, (cR - 0.62) / 0.38) : 0);
          const hlG = 1 + (cG > 0.62 ? 1.85 * Math.min(1, (cG - 0.62) / 0.38) : 0);
          const hlB = 1 + (cB > 0.62 ? 1.85 * Math.min(1, (cB - 0.62) / 0.38) : 0);

          sumR += cR * wt * hlR;
          sumG += cG * wt * hlG;
          sumB += cB * wt * hlB;
          wR += wt * hlR;
          wG += wt * hlG;
          wB += wt * hlB;
        }
        linR = wR > 1e-6 ? sumR / wR : 0;
        linG = wG > 1e-6 ? sumG / wG : 0;
        linB = wB > 1e-6 ? sumB / wB : 0;
      }

      // 4. Natural cos^4(theta) + mechanical cat's-eye vignetting
      const vig = _camClamp(_camInterpField3(vigArr, rNorm), 0.06, 1.0);
      linR *= vig;
      linG *= vig;
      linB *= vig;

      // 5. Fresnel ghost reflection + veiling glare
      if (glare > 0.015) {
        const gu = 1 - uvX;
        const gv = 1 - uvY;
        const gR = sampleChanLinear(gu, gv, 0);
        const gG = sampleChanLinear(gu, gv, 1);
        const gB = sampleChanLinear(gu, gv, 2);
        const peak = Math.max(gR, gG, gB);
        if (peak > 0.42) {
          const gm = Math.min(1, (peak - 0.42) / 0.53) * glare * 0.34;
          linR += gR * gm * flareTint[0];
          linG += gG * gm * flareTint[1];
          linB += gB * gm * flareTint[2];
        }
        const veil = glare * 0.14 * (1 - 0.55 * r2);
        linR = linR * (1 - veil * 0.35) + flareTint[0] * (veil * 0.42);
        linG = linG * (1 - veil * 0.35) + flareTint[1] * (veil * 0.42);
        linB = linB * (1 - veil * 0.35) + flareTint[2] * (veil * 0.42);
      }

      out[dstOff] = _camLinearToSRGBByte(linR);
      out[dstOff + 1] = _camLinearToSRGBByte(linG);
      out[dstOff + 2] = _camLinearToSRGBByte(linB);
      out[dstOff + 3] = 255;
    }
  }

  return out;
}

// ── WebGL2 Hardware-Accelerated Lens Camera Simulator Class ────────────────

export class LensCameraSimulator {
  constructor(options = {}) {
    this._glCanvas = null;
    this._gl = null;
    this._program = null;
    this._vao = null;
    this._sceneTex = null;
    this._uniforms = null;
    this._webglAvailable = false;
    this._fallbackReason = null;

    this._sourceCanvas = null;
    this._sourceSceneKey = null;
    this._sourceDirty = true;
    this._uploadedImageCanvas = null;
    this._uploadedFileName = null;
    this._uploadedSize = null;
    this._cpuCanvas = null;

    if (options.disableWebGL) {
      this._fallbackReason = 'WebGL2 disabled by options';
    } else {
      this._initWebGL2(options.canvas);
    }
  }

  isWebGLAvailable() {
    return this._webglAvailable;
  }

  getStatus() {
    return {
      backend: this._webglAvailable ? 'webgl2' : 'cpu-fallback',
      label: this._webglAvailable ? 'GL2' : 'CPU',
      fallbackReason: this._fallbackReason,
      hasUploadedPhoto: Boolean(this._uploadedImageCanvas),
      uploadedFileName: this._uploadedFileName,
      uploadedSize: this._uploadedSize,
    };
  }

  hasUploadedPhoto() {
    return Boolean(this._uploadedImageCanvas);
  }

  getUploadedPhotoLabel() {
    return this._uploadedFileName;
  }

  _initWebGL2(providedCanvas = null) {
    try {
      const canvas = providedCanvas
        || (typeof document !== 'undefined' ? document.createElement('canvas') : null);
      if (!canvas || typeof canvas.getContext !== 'function') {
        this._fallbackReason = 'No DOM canvas available';
        return;
      }
      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      if (!gl) {
        this._fallbackReason = 'WebGL2 unsupported';
        return;
      }

      const compileShader = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          const info = gl.getShaderInfoLog ? gl.getShaderInfoLog(sh) : 'compile failed';
          gl.deleteShader(sh);
          throw new Error(info || 'Shader compile error');
        }
        return sh;
      };

      const vs = compileShader(gl.VERTEX_SHADER, CAMERA_VERT_GLSL);
      const fs = compileShader(gl.FRAGMENT_SHADER, CAMERA_CONVOLVE_FRAG_GLSL);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);

      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        const info = gl.getProgramInfoLog ? gl.getProgramInfoLog(prog) : 'link failed';
        gl.deleteProgram(prog);
        throw new Error(info || 'Program link error');
      }

      const vao = gl.createVertexArray();
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      const uNames = [
        'u_sceneTex', 'u_resolution', 'u_aspect', 'u_splitPos',
        'u_distK1', 'u_distK2', 'u_blurT', 'u_blurS', 'u_vignette',
        'u_lcaRed', 'u_lcaBlue', 'u_rgbBlurScale',
        'u_blades', 'u_ringWeight', 'u_petzvalSwirl', 'u_catEye',
        'u_anamorphicSqueeze', 'u_veilingGlare', 'u_flareTint', 'u_isAnamorphicFlare',
      ];
      const uniforms = {};
      for (const name of uNames) {
        uniforms[name] = gl.getUniformLocation(prog, name);
      }

      this._glCanvas = canvas;
      this._gl = gl;
      this._program = prog;
      this._vao = vao;
      this._sceneTex = tex;
      this._uniforms = uniforms;
      this._webglAvailable = true;
      this._fallbackReason = null;
    } catch (err) {
      this._webglAvailable = false;
      this._fallbackReason = err?.message || 'WebGL2 init error';
    }
  }

  /**
   * Load any local user photograph (JPEG, PNG, WebP, etc.) via FileReader / createImageBitmap.
   * 100% local in-browser processing — ZERO network upload.
   *
   * @param {File|Blob} file
   * @returns {Promise<{ ok: boolean, name?: string, width?: number, height?: number, error?: string }>}
   */
  async loadImageFile(file) {
    if (!file) return { ok: false, error: 'No file selected' };
    const name = file.name || 'Uploaded Photo';

    try {
      let sourceImg = null;
      let natW = 0;
      let natH = 0;

      if (typeof createImageBitmap === 'function') {
        sourceImg = await createImageBitmap(file);
        natW = sourceImg.width;
        natH = sourceImg.height;
      } else if (typeof FileReader !== 'undefined' && typeof Image !== 'undefined') {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read local image file'));
          reader.readAsDataURL(file);
        });
        sourceImg = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('Unsupported or corrupted image file'));
          img.src = dataUrl;
        });
        natW = sourceImg.naturalWidth || sourceImg.width;
        natH = sourceImg.naturalHeight || sourceImg.height;
      } else {
        return { ok: false, error: 'Browser image decoding unavailable' };
      }

      if (!natW || !natH) {
        if (sourceImg && typeof sourceImg.close === 'function') sourceImg.close();
        return { ok: false, error: 'Image has zero dimensions' };
      }

      // Fit cleanly into a GPU-optimal max 960×600 working texture preserving aspect ratio
      const maxW = 960;
      const maxH = 600;
      const scale = Math.min(1, maxW / natW, maxH / natH);
      const dstW = Math.max(64, Math.round(natW * scale));
      const dstH = Math.max(40, Math.round(natH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(sourceImg, 0, 0, dstW, dstH);
      if (sourceImg && typeof sourceImg.close === 'function') {
        sourceImg.close();
      }

      this._uploadedImageCanvas = canvas;
      this._uploadedFileName = name;
      this._uploadedSize = { width: natW, height: natH };
      this._sourceSceneKey = null;
      this._sourceDirty = true;
      return { ok: true, name, width: natW, height: natH };
    } catch (err) {
      return { ok: false, error: err?.message || 'Failed to decode image' };
    }
  }

  /**
   * Set an already-decoded HTMLImageElement or HTMLCanvasElement directly as the uploaded photo.
   */
  setUploadedCanvas(canvasOrImg, label = 'Uploaded Photo') {
    if (!canvasOrImg) return false;
    const w = canvasOrImg.naturalWidth || canvasOrImg.width || 0;
    const h = canvasOrImg.naturalHeight || canvasOrImg.height || 0;
    if (!w || !h) return false;

    const dst = document.createElement('canvas');
    const scale = Math.min(1, 960 / w, 600 / h);
    dst.width = Math.max(64, Math.round(w * scale));
    dst.height = Math.max(40, Math.round(h * scale));
    const ctx = dst.getContext('2d');
    ctx.drawImage(canvasOrImg, 0, 0, dst.width, dst.height);

    this._uploadedImageCanvas = dst;
    this._uploadedFileName = label;
    this._uploadedSize = { width: w, height: h };
    this._sourceSceneKey = null;
    this._sourceDirty = true;
    return true;
  }

  /**
   * Ensure the active source scene canvas (procedural or uploaded photo) is ready & uploaded to GPU.
   */
  _prepareSourceCanvas(sceneId, targetW, targetH) {
    const scene = normalizeCameraScene(sceneId);

    if (scene === 'photo' && this._uploadedImageCanvas) {
      const key = `photo:${this._uploadedFileName}:${this._uploadedImageCanvas.width}x${this._uploadedImageCanvas.height}`;
      if (this._sourceSceneKey !== key) {
        this._sourceCanvas = this._uploadedImageCanvas;
        this._sourceSceneKey = key;
        this._sourceDirty = true;
      }
      return this._sourceCanvas;
    }

    // Fallback gracefully to ISO chart if user selected 'photo' before uploading an image
    const effScene = scene === 'photo' ? 'iso-chart' : scene;
    const texW = targetW > 460 ? 768 : 512;
    const texH = Math.max(128, Math.round(texW * (targetH / Math.max(1, targetW))));
    const key = `${effScene}:${texW}x${texH}`;

    if (!this._sourceCanvas || this._sourceCanvas === this._uploadedImageCanvas) {
      this._sourceCanvas = document.createElement('canvas');
    }
    if (this._sourceSceneKey !== key) {
      renderProceduralSceneCanvas(this._sourceCanvas, effScene, texW, texH);
      this._sourceSceneKey = key;
      this._sourceDirty = true;
    }
    return this._sourceCanvas;
  }

  /**
   * Render the live through-lens camera preview onto a target 2D canvas, with WebGL2 GPU
   * convolution + automatic Canvas2D CPU pixel-buffer fallback + precision optical HUD overlay.
   */
  renderToCanvas(targetCanvas, fieldProfile, options = {}) {
    if (!targetCanvas) return { ok: false, backend: 'none' };
    const ctx = targetCanvas.getContext('2d');
    if (!ctx) return { ok: false, backend: 'none' };

    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const cssW = Math.max(120, Math.round(targetCanvas.clientWidth || options.width || 320));
    const cssH = Math.max(90, Math.round(targetCanvas.clientHeight || options.height || 160));
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);

    if (targetCanvas.width !== pxW || targetCanvas.height !== pxH) {
      targetCanvas.width = pxW;
      targetCanvas.height = pxH;
    }

    const scene = normalizeCameraScene(options.scene || 'night-city');
    const splitPos = _camClamp(options.splitPos ?? 0, 0, 1);
    const fp = fieldProfile || extractLensFieldProfile([], null);

    // Subtle background shallow-DOF boost only for Neon Night City so fast f/1.2 cinema
    // lenses showcase lush polygonal background bokeh discs even at best focus
    const dofBoost = scene === 'night-city'
      ? _camClamp(0.014 / Math.max(0.85, fp.fNumber || 2.0), 0.002, 0.015)
      : 0;

    const srcCanvas = this._prepareSourceCanvas(scene, cssW, cssH);
    let usedBackend = 'cpu-fallback';

    if (this._webglAvailable && this._gl && srcCanvas) {
      const gl = this._gl;
      const glCanvas = this._glCanvas;
      if (glCanvas.width !== pxW || glCanvas.height !== pxH) {
        glCanvas.width = pxW;
        glCanvas.height = pxH;
      }

      if (this._sourceDirty) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._sceneTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, srcCanvas);
        this._sourceDirty = false;
      }

      gl.viewport(0, 0, pxW, pxH);
      gl.useProgram(this._program);
      gl.bindVertexArray(this._vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._sceneTex);

      const u = this._uniforms;
      gl.uniform1i(u.u_sceneTex, 0);
      gl.uniform2f(u.u_resolution, pxW, pxH);
      gl.uniform1f(u.u_aspect, pxW / Math.max(1, pxH));
      gl.uniform1f(u.u_splitPos, splitPos);
      gl.uniform1f(u.u_distK1, fp.distK1 || 0);
      gl.uniform1f(u.u_distK2, fp.distK2 || 0);
      gl.uniform3f(u.u_blurT, fp.blurT[0] + dofBoost, fp.blurT[1] + dofBoost, fp.blurT[2] + dofBoost);
      gl.uniform3f(u.u_blurS, fp.blurS[0] + dofBoost, fp.blurS[1] + dofBoost, fp.blurS[2] + dofBoost);
      gl.uniform3f(u.u_vignette, fp.vignette[0], fp.vignette[1], fp.vignette[2]);
      gl.uniform1f(u.u_lcaRed, fp.lcaRed || 0);
      gl.uniform1f(u.u_lcaBlue, fp.lcaBlue || 0);
      gl.uniform3f(u.u_rgbBlurScale, fp.rgbBlurScale[0], fp.rgbBlurScale[1], fp.rgbBlurScale[2]);
      gl.uniform1f(u.u_blades, fp.blades || 9);
      gl.uniform1f(u.u_ringWeight, fp.ringWeight || 0.4);
      gl.uniform1f(u.u_petzvalSwirl, fp.petzvalSwirl || 0.2);
      gl.uniform1f(u.u_catEye, fp.catEye || 0.25);
      gl.uniform1f(u.u_anamorphicSqueeze, fp.anamorphicSqueeze || 1.0);
      gl.uniform1f(u.u_veilingGlare, fp.veilingGlare || 0);
      gl.uniform3f(u.u_flareTint, fp.flareTint[0], fp.flareTint[1], fp.flareTint[2]);
      gl.uniform1f(u.u_isAnamorphicFlare, fp.isAnamorphicFlare ? 1.0 : 0.0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(glCanvas, 0, 0, pxW, pxH);
      ctx.restore();
      usedBackend = 'webgl2';
    } else if (srcCanvas) {
      // Deterministic CPU Pixel-Buffer Fallback (scaled smoothly to keep interactive speed)
      const cpuW = Math.min(260, Math.max(120, Math.round(cssW * 0.75)));
      const cpuH = Math.max(72, Math.round(cpuW * (cssH / Math.max(1, cssW))));
      if (!this._cpuCanvas) this._cpuCanvas = document.createElement('canvas');
      if (this._cpuCanvas.width !== cpuW || this._cpuCanvas.height !== cpuH) {
        this._cpuCanvas.width = cpuW;
        this._cpuCanvas.height = cpuH;
      }
      const cctx = this._cpuCanvas.getContext('2d', { willReadFrequently: true });
      cctx.drawImage(srcCanvas, 0, 0, cpuW, cpuH);
      const srcData = cctx.getImageData(0, 0, cpuW, cpuH);
      const outPixels = convolveImageCPU(srcData.data, cpuW, cpuH, fp, { splitPos, dofBoost });
      const outImg = cctx.createImageData(cpuW, cpuH);
      outImg.data.set(outPixels);
      cctx.putImageData(outImg, 0, 0);

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this._cpuCanvas, 0, 0, pxW, pxH);
      ctx.restore();
      usedBackend = 'cpu-fallback';
    }

    // Draw precision viewfinder brackets, Split-Screen wipe line & HUD telemetry overlay
    this._drawViewfinderOverlay(ctx, cssW, cssH, dpr, fp, {
      scene,
      splitPos,
      backend: usedBackend,
      large: Boolean(options.large),
      showPhotoHint: scene === 'photo' && !this._uploadedImageCanvas,
    });

    return { ok: true, backend: usedBackend };
  }

  _drawViewfinderOverlay(ctx, w, h, dpr, fp, meta) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Optional prompt if user switched to 'Photo' tab before uploading an image
    if (meta.showPhotoHint) {
      ctx.fillStyle = 'rgba(6, 10, 20, 0.56)';
      ctx.fillRect(0, 0, w, h - 20);
      ctx.textAlign = 'center';
      ctx.font = `600 ${meta.large ? 13 : 10.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = '#7effdc';
      ctx.fillText('DROP ANY PHOTO HERE OR CLICK UPLOAD PHOTO', w * 0.5, h * 0.45);
      ctx.font = `${meta.large ? 11 : 9}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = '#a4bddb';
      ctx.fillText('100% local GPU lens convolution · Zero network upload', w * 0.5, h * 0.45 + (meta.large ? 18 : 14));
      ctx.textAlign = 'left';
    }

    // Interactive Split-Screen Raw vs. Through-Lens Divider
    if (meta.splitPos > 0.01 && meta.splitPos < 0.99) {
      const sx = meta.splitPos * w;
      ctx.strokeStyle = 'rgba(94, 242, 200, 0.92)';
      ctx.lineWidth = meta.large ? 1.8 : 1.3;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h - 20);
      ctx.stroke();

      // Center grab handle pill
      const hy = (h - 20) * 0.5;
      const hr = meta.large ? 11 : 8;
      ctx.fillStyle = 'rgba(7, 13, 24, 0.92)';
      ctx.strokeStyle = '#5ef2c8';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(sx, hy, hr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#d6fff4';
      ctx.font = `700 ${meta.large ? 10 : 8.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('↔', sx, hy + 0.5);
      ctx.textBaseline = 'alphabetic';

      // RAW / LENS corner pills
      ctx.font = `700 ${meta.large ? 10 : 8.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      if (sx > 44) {
        ctx.fillStyle = 'rgba(7, 11, 20, 0.78)';
        ctx.fillRect(8, 8, 34, 15);
        ctx.fillStyle = '#c8d8ee';
        ctx.textAlign = 'center';
        ctx.fillText('RAW', 25, 18.5);
      }
      if (w - sx > 52) {
        ctx.fillStyle = 'rgba(7, 18, 28, 0.84)';
        ctx.fillRect(w - 46, 8, 38, 15);
        ctx.fillStyle = '#5ef2c8';
        ctx.textAlign = 'center';
        ctx.fillText('LENS', w - 27, 18.5);
      }
      ctx.textAlign = 'left';
    }

    // Subtle viewfinder corner brackets
    ctx.strokeStyle = 'rgba(180, 208, 245, 0.34)';
    ctx.lineWidth = 1;
    const m = 7;
    const len = meta.large ? 14 : 9;
    ctx.beginPath();
    ctx.moveTo(m, m + len); ctx.lineTo(m, m); ctx.lineTo(m + len, m);
    ctx.moveTo(w - m - len, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + len);
    ctx.moveTo(m, h - 20 - m - len); ctx.lineTo(m, h - 20 - m); ctx.lineTo(m + len, h - 20 - m);
    ctx.moveTo(w - m - len, h - 20 - m); ctx.lineTo(w - m, h - 20 - m); ctx.lineTo(w - m, h - 20 - m - len);
    ctx.stroke();

    // Bottom camera sensor HUD strip
    ctx.fillStyle = 'rgba(7, 10, 18, 0.78)';
    ctx.fillRect(0, h - 20, w, 20);
    ctx.font = `${meta.large ? 10.5 : 9.5}px ui-monospace, SFMono-Regular, Menlo, monospace`;

    const backendTag = meta.backend === 'webgl2' ? 'GL2' : 'CPU';
    const bladeStr = `${fp.blades}-BLD · ${backendTag}${fp.anamorphicSqueeze > 1.1 ? ' · 2×' : ''}`;
    ctx.fillStyle = '#a8c2e0';
    ctx.textAlign = 'left';
    ctx.fillText(bladeStr, 8, h - 6);

    // Center distortion readout when space permits
    if (w >= 260) {
      const dist = fp.distortionPct14 || 0;
      const distStr = Math.abs(dist) < 0.08
        ? '0.0% DIST'
        : `${dist > 0 ? '+' : ''}${dist.toFixed(1)}% ${dist < 0 ? 'BRL' : 'PIN'}`;
      ctx.fillStyle = '#8aa8cc';
      ctx.textAlign = 'center';
      ctx.fillText(distStr, w * 0.52, h - 6);
    }

    const focusLabel = Math.abs(fp.defocusMm) < 0.8
      ? 'IN FOCUS'
      : `Δf ${fp.defocusMm >= 0 ? '+' : ''}${fp.defocusMm.toFixed(1)}mm`;
    ctx.textAlign = 'right';
    ctx.fillStyle = Math.abs(fp.defocusMm) < 0.8 ? '#5ef2b6' : '#f7c56e';
    ctx.fillText(focusLabel, w - 8, h - 6);

    ctx.restore();
  }
}
