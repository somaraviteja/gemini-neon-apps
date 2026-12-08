/**
 * LumenForge — WebGL2 Real-Time Photon Density Caustic Accumulator & Tone Mapper (M9)
 *
 * Accumulates dense traced spectral ray segments into a 16-bit/32-bit floating-point
 * HDR irradiance buffer (RGBA16F / RGBA32F with additive gl.ONE, gl.ONE blending)
 * using oriented ray-capsule quads with radial Gaussian beam-width falloff and
 * physically balanced CIE 1931 linear spectral colors.
 *
 * Post-processes the HDR irradiance buffer through a two-scale separable Gaussian
 * optical bloom pipeline and an ACES Filmic / Reinhard exposure tone-mapper with
 * exact IEC 61966-2-1 sRGB encoding.
 *
 * Automatically falls back with zero errors to Canvas2D additive HDR rendering
 * whenever WebGL2 or floating-point color buffer FBOs are unavailable.
 */

import { linearToSRGBChannel } from './sellmeier.js';

export const CAUSTIC_FLOATS_PER_VERTEX = 8;
export const CAUSTIC_VERTICES_PER_SEG = 6;
export const TONE_MAP_MODES = ['aces', 'reinhard'];

/**
 * WebGL2 Vertex Shader: expands world-space ray capsule corners into NDC.
 */
export const CAUSTIC_ACCUM_VERT_GLSL = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_local;
layout(location = 2) in float a_halfLen;
layout(location = 3) in vec3 a_radiance;

uniform vec2 u_viewport;
uniform vec3 u_view; // (offsetX, offsetY, scale)

out vec2 v_local;
out float v_halfLen;
out vec3 v_radiance;

void main() {
  float sx = u_view.x + a_pos.x * u_view.z;
  float sy = u_view.y - a_pos.y * u_view.z;
  float ndcX = (sx / max(u_viewport.x, 1.0)) * 2.0 - 1.0;
  float ndcY = 1.0 - (sy / max(u_viewport.y, 1.0)) * 2.0;

  gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
  v_local = a_local;
  v_halfLen = a_halfLen;
  v_radiance = a_radiance;
}
`;

/**
 * WebGL2 Fragment Shader: exact ray-segment capsule distance with dual-scale
 * radial Gaussian beam-width falloff accumulated additively into HDR float FBO.
 */
export const CAUSTIC_ACCUM_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 v_local;
in float v_halfLen;
in vec3 v_radiance;

out vec4 fragColor;

void main() {
  float alongExcess = max(abs(v_local.x) - v_halfLen, 0.0);
  float d2 = alongExcess * alongExcess + v_local.y * v_local.y;
  if (d2 >= 1.0) discard;

  float edgeTaper = 1.0 - smoothstep(0.68, 1.0, d2);
  float coreGauss = exp(-d2 * 13.5);
  float haloGauss = exp(-d2 * 3.2);
  float profile = (0.78 * coreGauss + 0.22 * haloGauss) * edgeTaper;

  vec3 rad = max(v_radiance, vec3(0.0)) * profile;
  float lum = dot(rad, vec3(0.2126, 0.7152, 0.0722));
  fragColor = vec4(rad, lum);
}
`;

/**
 * Full-screen triangle vertex shader (shared by bloom blur and tone-mapping passes).
 */
export const FULLSCREEN_VERT_GLSL = `#version 300 es
precision highp float;

out vec2 v_uv;

void main() {
  vec2 pos = vec2(
    float((gl_VertexID & 1) << 2) - 1.0,
    float((gl_VertexID & 2) << 1) - 1.0
  );
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

/**
 * Separable 9-tap HDR Gaussian bloom blur pass operating on floating-point textures.
 */
export const BLOOM_BLUR_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_tex;
uniform vec2 u_texelStep;
uniform float u_applyThreshold;

out vec4 fragColor;

vec3 extractBloom(vec3 c) {
  vec3 pos = max(c, vec3(0.0));
  if (u_applyThreshold < 0.5) return pos;
  float peak = max(pos.r, max(pos.g, pos.b));
  float flare = 0.24 + 0.92 * smoothstep(0.28, 2.2, peak);
  return pos * flare;
}

void main() {
  vec3 sum = extractBloom(texture(u_tex, v_uv).rgb) * 0.2270270270;

  sum += extractBloom(texture(u_tex, v_uv + u_texelStep * 1.0).rgb) * 0.1945945946;
  sum += extractBloom(texture(u_tex, v_uv - u_texelStep * 1.0).rgb) * 0.1945945946;

  sum += extractBloom(texture(u_tex, v_uv + u_texelStep * 2.0).rgb) * 0.1216216216;
  sum += extractBloom(texture(u_tex, v_uv - u_texelStep * 2.0).rgb) * 0.1216216216;

  sum += extractBloom(texture(u_tex, v_uv + u_texelStep * 3.0).rgb) * 0.0540540541;
  sum += extractBloom(texture(u_tex, v_uv - u_texelStep * 3.0).rgb) * 0.0540540541;

  sum += extractBloom(texture(u_tex, v_uv + u_texelStep * 4.0).rgb) * 0.0162162162;
  sum += extractBloom(texture(u_tex, v_uv - u_texelStep * 4.0).rgb) * 0.0162162162;

  fragColor = vec4(sum, 1.0);
}
`;

/**
 * HDR Composite + Exposure + ACES Filmic / Reinhard Tone Mapper + sRGB OETF.
 */
export const TONEMAP_FRAG_GLSL = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_hdrTex;
uniform sampler2D u_bloomTex;
uniform float u_exposure;
uniform int u_toneMapMode; // 0 = ACES Filmic, 1 = Reinhard
uniform float u_bloomStrength;

out vec4 fragColor;

vec3 toneMapACES(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  vec3 v = max(x, vec3(0.0));
  return clamp((v * (a * v + b)) / (v * (c * v + d) + e), 0.0, 1.0);
}

vec3 toneMapReinhard(vec3 x) {
  vec3 v = max(x, vec3(0.0));
  return clamp(v / (vec3(1.0) + v), 0.0, 1.0);
}

vec3 linearToSRGBVec(vec3 c) {
  vec3 v = clamp(c, 0.0, 1.0);
  vec3 lo = v * 12.92;
  vec3 hi = 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), v));
}

void main() {
  vec3 core = max(texture(u_hdrTex, v_uv).rgb, vec3(0.0));
  vec3 bloom = max(texture(u_bloomTex, v_uv).rgb, vec3(0.0));

  vec3 hdr = core + bloom * u_bloomStrength;
  vec3 exposed = max(hdr * max(u_exposure, 0.0), vec3(0.0));

  vec3 mapped = (u_toneMapMode == 0)
    ? toneMapACES(exposed)
    : toneMapReinhard(exposed);

  vec3 srgb = linearToSRGBVec(mapped);
  fragColor = vec4(srgb, 1.0);
}
`;

/**
 * Narkowicz (2015) analytic ACES Filmic tone-mapping curve for a single linear channel.
 * Monotonically non-decreasing on [0, +Inf) and strictly bounded in [0, 1].
 */
export function toneMapACESChannel(x) {
  if (!Number.isFinite(x)) return x > 0 ? 1.0 : 0.0;
  const v = Math.max(0, x);
  const num = v * (2.51 * v + 0.03);
  const den = v * (2.43 * v + 0.59) + 0.14;
  return Math.max(0, Math.min(1, num / den));
}

/**
 * Photographic Reinhard tone-mapping curve x / (1 + x) for a single linear channel.
 * Strictly increasing on [0, +Inf) and strictly bounded in [0, 1].
 */
export function toneMapReinhardChannel(x) {
  if (!Number.isFinite(x)) return x > 0 ? 1.0 : 0.0;
  const v = Math.max(0, x);
  return Math.max(0, Math.min(1, v / (1.0 + v)));
}

/**
 * CPU reference tone-mapper matching TONEMAP_FRAG_GLSL identically.
 *
 * @param {number} r - Linear HDR red radiance
 * @param {number} g - Linear HDR green radiance
 * @param {number} b - Linear HDR blue radiance
 * @param {number} exposure - Linear exposure multiplier (>= 0)
 * @param {'aces'|'reinhard'} mode - Tone mapping operator
 * @param {boolean} applySRGB - Whether to apply IEC 61966-2-1 linear->sRGB OETF
 * @returns {[number, number, number]} Display RGB in [0, 1]
 */
export function toneMapRGB(r, g, b, exposure = 1.0, mode = 'aces', applySRGB = true) {
  const exp = Number.isFinite(exposure) ? Math.max(0, exposure) : 1.0;
  const fn = mode === 'reinhard' ? toneMapReinhardChannel : toneMapACESChannel;

  const er = Number.isFinite(r) ? Math.max(0, r) * exp : (r > 0 ? Infinity : 0);
  const eg = Number.isFinite(g) ? Math.max(0, g) * exp : (g > 0 ? Infinity : 0);
  const eb = Number.isFinite(b) ? Math.max(0, b) * exp : (b > 0 ? Infinity : 0);

  let mr = fn(er);
  let mg = fn(eg);
  let mb = fn(eb);

  if (applySRGB) {
    mr = linearToSRGBChannel(mr);
    mg = linearToSRGBChannel(mg);
    mb = linearToSRGBChannel(mb);
  }
  return [mr, mg, mb];
}

/**
 * Dual-scale radial Gaussian beam-width profile matching CAUSTIC_ACCUM_FRAG_GLSL.
 * @param {number} d2 - Squared normalized radial distance from ray capsule centerline
 * @returns {number} Profile weight in [0, 1]
 */
export function radialGaussianProfile(d2) {
  if (!Number.isFinite(d2) || d2 < 0 || d2 >= 1.0) return 0.0;
  const t = Math.max(0, Math.min(1, (d2 - 0.68) / (1.0 - 0.68)));
  const smooth = t * t * (3.0 - 2.0 * t);
  const edgeTaper = 1.0 - smooth;
  const coreGauss = Math.exp(-d2 * 13.5);
  const haloGauss = Math.exp(-d2 * 3.2);
  return (0.78 * coreGauss + 0.22 * haloGauss) * edgeTaper;
}

/**
 * Pack traced spectral ray segments into an interleaved Float32Array of oriented
 * world-space capsule quads (6 vertices × 8 floats per segment) for additive WebGL2 HDR accumulation.
 *
 * Vertex layout (8 floats = 32 bytes):
 *   [wx, wy, localU, localV, halfLen, radR, radG, radB]
 */
export function packSpectralRaySegments(segments, spectrum, options = {}) {
  const scale = Math.max(0.5, Number.isFinite(options.scale) ? options.scale : 5.0);
  const beamWidthPx = Math.max(1.2, Number.isFinite(options.beamWidthPx) ? options.beamWidthPx : 4.2);
  const rayCount = Math.max(1, Number.isFinite(options.rayCount) ? options.rayCount : 21);
  const showGhosts = options.showGhosts !== false;
  const boostGhosts = Boolean(options.boostGhosts);
  const gain = Number.isFinite(options.gain) ? Math.max(0, options.gain) : 1.0;

  const halfWidthWorld = Math.max(0.08, Math.min(3.5, beamWidthPx / scale));

  if (!Array.isArray(segments) || segments.length === 0 || !Array.isArray(spectrum) || spectrum.length === 0) {
    return {
      vertices: new Float32Array(0),
      vertexCount: 0,
      segmentCount: 0,
      skippedCount: Array.isArray(segments) ? segments.length : 0,
      totalRadianceRGB: [0, 0, 0],
      totalEnergy: 0,
      halfWidthWorld,
    };
  }

  // Density-calibrated base linear radiance gain so overlapping full-spectrum rays
  // sum to crisp D65 white while focal caustics & dispersion fans glow deep in HDR.
  const densityNorm = 1.0 / Math.pow(Math.max(8, rayCount) / 18.0, 0.42);
  const baseGain = 1.95 * densityNorm * gain;
  const ghostMult = boostGhosts ? 4.8 : 2.4;

  const floatsPerSeg = CAUSTIC_VERTICES_PER_SEG * CAUSTIC_FLOATS_PER_VERTEX;
  const requiredFloats = segments.length * floatsPerSeg;
  let buf = options.outBuffer;
  if (!(buf instanceof Float32Array) || buf.length < requiredFloats) {
    buf = new Float32Array(requiredFloats);
  }

  let writeIdx = 0;
  let packedCount = 0;
  let skippedCount = 0;
  let totalRadR = 0;
  let totalRadG = 0;
  let totalRadB = 0;
  let totalEnergy = 0;

  const specLen = spectrum.length;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) {
      skippedCount++;
      continue;
    }
    if (seg.isGhost && !showGhosts) {
      skippedCount++;
      continue;
    }

    const x1 = seg.x1;
    const y1 = seg.y1;
    const x2 = seg.x2;
    const y2 = seg.y2;
    const intensity = seg.intensity;

    if (
      !Number.isFinite(x1) || !Number.isFinite(y1) ||
      !Number.isFinite(x2) || !Number.isFinite(y2) ||
      !Number.isFinite(intensity) || intensity <= 1e-6
    ) {
      skippedCount++;
      continue;
    }

    const dx = x2 - x1;
    const dy = y2 - y1;
    const segLen = Math.hypot(dx, dy);
    if (!Number.isFinite(segLen) || segLen < 1e-6) {
      skippedCount++;
      continue;
    }

    const bi = Math.max(0, Math.min(specLen - 1, seg.bandIndex ?? 0));
    const band = spectrum[bi];
    if (!band) {
      skippedCount++;
      continue;
    }

    const weight = band.additiveWeight || band.normalizedLinear || [1, 1, 1];
    const effGain = baseGain * intensity * (seg.isGhost ? ghostMult : 1.0);
    const radR = Math.max(0, (weight[0] || 0) * effGain);
    const radG = Math.max(0, (weight[1] || 0) * effGain);
    const radB = Math.max(0, (weight[2] || 0) * effGain);

    if (radR + radG + radB <= 1e-8) {
      skippedCount++;
      continue;
    }

    const tx = dx / segLen;
    const ty = dy / segLen;
    const nx = -ty;
    const ny = tx;

    const w = halfWidthWorld;
    const capX = tx * w;
    const capY = ty * w;
    const perpX = nx * w;
    const perpY = ny * w;

    // 4 oriented capsule corners extended by w along tangent for round end caps
    const p0x = x1 - capX - perpX;
    const p0y = y1 - capY - perpY;
    const p1x = x1 - capX + perpX;
    const p1y = y1 - capY + perpY;
    const p2x = x2 + capX + perpX;
    const p2y = y2 + capY + perpY;
    const p3x = x2 + capX - perpX;
    const p3y = y2 + capY - perpY;

    const halfLen = (segLen * 0.5) / w;
    const uMax = halfLen + 1.0;

    // Triangle 1: p0 (-uMax, -1), p1 (-uMax, +1), p2 (+uMax, +1)
    buf[writeIdx++] = p0x; buf[writeIdx++] = p0y;
    buf[writeIdx++] = -uMax; buf[writeIdx++] = -1.0;
    buf[writeIdx++] = halfLen;
    buf[writeIdx++] = radR; buf[writeIdx++] = radG; buf[writeIdx++] = radB;

    buf[writeIdx++] = p1x; buf[writeIdx++] = p1y;
    buf[writeIdx++] = -uMax; buf[writeIdx++] = 1.0;
    buf[writeIdx++] = halfLen;
    buf[writeIdx++] = radR; buf[writeIdx++] = radG; buf[writeIdx++] = radB;

    buf[writeIdx++] = p2x; buf[writeIdx++] = p2y;
    buf[writeIdx++] = uMax; buf[writeIdx++] = 1.0;
    buf[writeIdx++] = halfLen;
    buf[writeIdx++] = radR; buf[writeIdx++] = radG; buf[writeIdx++] = radB;

    // Triangle 2: p0 (-uMax, -1), p2 (+uMax, +1), p3 (+uMax, -1)
    buf[writeIdx++] = p0x; buf[writeIdx++] = p0y;
    buf[writeIdx++] = -uMax; buf[writeIdx++] = -1.0;
    buf[writeIdx++] = halfLen;
    buf[writeIdx++] = radR; buf[writeIdx++] = radG; buf[writeIdx++] = radB;

    buf[writeIdx++] = p2x; buf[writeIdx++] = p2y;
    buf[writeIdx++] = uMax; buf[writeIdx++] = 1.0;
    buf[writeIdx++] = halfLen;
    buf[writeIdx++] = radR; buf[writeIdx++] = radG; buf[writeIdx++] = radB;

    buf[writeIdx++] = p3x; buf[writeIdx++] = p3y;
    buf[writeIdx++] = uMax; buf[writeIdx++] = -1.0;
    buf[writeIdx++] = halfLen;
    buf[writeIdx++] = radR; buf[writeIdx++] = radG; buf[writeIdx++] = radB;

    packedCount++;
    totalRadR += radR * segLen;
    totalRadG += radG * segLen;
    totalRadB += radB * segLen;
    totalEnergy += intensity * segLen;
  }

  return {
    vertices: buf.subarray(0, writeIdx),
    backingBuffer: buf,
    vertexCount: packedCount * CAUSTIC_VERTICES_PER_SEG,
    segmentCount: packedCount,
    skippedCount,
    totalRadianceRGB: [totalRadR, totalRadG, totalRadB],
    totalEnergy,
    halfWidthWorld,
  };
}

/**
 * Real-time WebGL2 Floating-Point HDR Photon Density Caustic Accumulator & Tone Mapper.
 * Owns an offscreen WebGL2 canvas that composites seamlessly onto the 2D optical bench,
 * with automatic zero-error fallback to Canvas2D additive HDR rendering.
 */
export class WebGLCausticAccumulator {
  constructor(options = {}) {
    this.canvas = options.canvas || (typeof document !== 'undefined' ? document.createElement('canvas') : null);
    this.gl = null;
    this.supported = false;
    this.contextLost = false;
    this.mode = 'canvas2d-fallback';
    this.floatFormat = null;
    this.fallbackReason = null;

    this.width = 0;
    this.height = 0;
    this.cssWidth = 0;
    this.cssHeight = 0;
    this.bloomW = 0;
    this.bloomH = 0;

    this.accumProgram = null;
    this.bloomProgram = null;
    this.tonemapProgram = null;
    this.accumLocs = null;
    this.bloomLocs = null;
    this.tonemapLocs = null;

    this.rayVao = null;
    this.rayVbo = null;
    this.vboCapacityBytes = 0;
    this.emptyVao = null;
    this._cpuBuffer = null;

    this.hdrFbo = null;
    this.hdrTex = null;
    this.bloomFboA = null;
    this.bloomTexA = null;
    this.bloomFboB = null;
    this.bloomTexB = null;

    this.lastVertexCount = 0;
    this.lastSegmentCount = 0;

    this._init();
  }

  _fail(reason) {
    this.supported = false;
    this.mode = 'canvas2d-fallback';
    this.fallbackReason = reason;
    this._releaseGLResources();
  }

  _init() {
    if (!this.canvas || typeof this.canvas.getContext !== 'function') {
      this._fail('No canvas available for WebGL2 context');
      return;
    }

    let gl = null;
    try {
      gl = this.canvas.getContext('webgl2', {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
    } catch (_err) {
      this._fail('WebGL2 context creation threw');
      return;
    }

    if (!gl) {
      this._fail('WebGL2 unsupported by browser');
      return;
    }

    // Require floating-point color buffer rendering extension for HDR accumulation
    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalfFloat = extFloat ? null : gl.getExtension('EXT_color_buffer_half_float');
    if (!extFloat && !extHalfFloat) {
      this._fail('Floating-point color buffer FBO extensions unavailable');
      return;
    }

    const extFloatLinear = gl.getExtension('OES_texture_float_linear');
    this.gl = gl;

    // Prefer RGBA16F (guaranteed linear-filterable in WebGL2 core, 65504 max range);
    // fall back to RGBA32F if needed.
    this._candidateFormats = [
      {
        name: 'RGBA16F',
        internalFormat: gl.RGBA16F,
        type: gl.HALF_FLOAT,
        filter: gl.LINEAR,
      },
    ];
    if (extFloat) {
      this._candidateFormats.push({
        name: 'RGBA32F',
        internalFormat: gl.RGBA32F,
        type: gl.FLOAT,
        filter: extFloatLinear ? gl.LINEAR : gl.NEAREST,
      });
    }

    // Compile shader programs
    this.accumProgram = this._createProgram(CAUSTIC_ACCUM_VERT_GLSL, CAUSTIC_ACCUM_FRAG_GLSL);
    this.bloomProgram = this._createProgram(FULLSCREEN_VERT_GLSL, BLOOM_BLUR_FRAG_GLSL);
    this.tonemapProgram = this._createProgram(FULLSCREEN_VERT_GLSL, TONEMAP_FRAG_GLSL);

    if (!this.accumProgram || !this.bloomProgram || !this.tonemapProgram) {
      this._fail('WebGL2 shader compilation or link failed');
      return;
    }

    this.accumLocs = {
      viewport: gl.getUniformLocation(this.accumProgram, 'u_viewport'),
      view: gl.getUniformLocation(this.accumProgram, 'u_view'),
    };
    this.bloomLocs = {
      tex: gl.getUniformLocation(this.bloomProgram, 'u_tex'),
      texelStep: gl.getUniformLocation(this.bloomProgram, 'u_texelStep'),
      applyThreshold: gl.getUniformLocation(this.bloomProgram, 'u_applyThreshold'),
    };
    this.tonemapLocs = {
      hdrTex: gl.getUniformLocation(this.tonemapProgram, 'u_hdrTex'),
      bloomTex: gl.getUniformLocation(this.tonemapProgram, 'u_bloomTex'),
      exposure: gl.getUniformLocation(this.tonemapProgram, 'u_exposure'),
      toneMapMode: gl.getUniformLocation(this.tonemapProgram, 'u_toneMapMode'),
      bloomStrength: gl.getUniformLocation(this.tonemapProgram, 'u_bloomStrength'),
    };

    // Create ray VAO & VBO
    this.rayVao = gl.createVertexArray();
    this.rayVbo = gl.createBuffer();
    this.emptyVao = gl.createVertexArray();

    if (!this.rayVao || !this.rayVbo || !this.emptyVao) {
      this._fail('WebGL2 buffer allocation failed');
      return;
    }

    const stride = CAUSTIC_FLOATS_PER_VERTEX * 4;
    gl.bindVertexArray(this.rayVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rayVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 20);
    gl.bindVertexArray(null);

    // Probe float FBO support immediately with a tiny 16x16 allocation
    const chosen = this._selectWorkingFloatFormat(16, 16);
    if (!chosen) {
      this._fail('Floating-point FBO completeness check failed');
      return;
    }

    this._activeFormat = chosen;
    this.floatFormat = chosen.name;
    this.supported = true;
    this.mode = 'webgl2-hdr';
    this.fallbackReason = null;

    // Listen for context loss gracefully if running in a real DOM canvas
    if (typeof this.canvas.addEventListener === 'function') {
      this.canvas.addEventListener('webglcontextlost', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        this.contextLost = true;
        this.mode = 'canvas2d-fallback';
      });
      this.canvas.addEventListener('webglcontextrestored', () => {
        this.contextLost = false;
        this.width = 0;
        this.height = 0;
        this._init();
      });
    }
  }

  _compileShader(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  _createProgram(vertSrc, fragSrc) {
    const gl = this.gl;
    const vs = this._compileShader(gl.VERTEX_SHADER, vertSrc);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  _createFloatFbo(w, h, fmt) {
    const gl = this.gl;
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) {
      if (tex) gl.deleteTexture(tex);
      if (fbo) gl.deleteFramebuffer(fbo);
      return null;
    }

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fmt.filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fmt.filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt.internalFormat, w, h, 0, gl.RGBA, fmt.type, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      return null;
    }
    return { fbo, tex };
  }

  _selectWorkingFloatFormat(w, h) {
    for (const fmt of this._candidateFormats) {
      const probe = this._createFloatFbo(w, h, fmt);
      if (probe) {
        this.gl.deleteTexture(probe.tex);
        this.gl.deleteFramebuffer(probe.fbo);
        return fmt;
      }
    }
    return null;
  }

  _deleteFbos() {
    const gl = this.gl;
    if (!gl) return;
    if (this.hdrFbo) gl.deleteFramebuffer(this.hdrFbo);
    if (this.hdrTex) gl.deleteTexture(this.hdrTex);
    if (this.bloomFboA) gl.deleteFramebuffer(this.bloomFboA);
    if (this.bloomTexA) gl.deleteTexture(this.bloomTexA);
    if (this.bloomFboB) gl.deleteFramebuffer(this.bloomFboB);
    if (this.bloomTexB) gl.deleteTexture(this.bloomTexB);
    this.hdrFbo = this.hdrTex = null;
    this.bloomFboA = this.bloomTexA = null;
    this.bloomFboB = this.bloomTexB = null;
  }

  _releaseGLResources() {
    const gl = this.gl;
    if (!gl) return;
    this._deleteFbos();
    if (this.rayVbo) gl.deleteBuffer(this.rayVbo);
    if (this.rayVao) gl.deleteVertexArray(this.rayVao);
    if (this.emptyVao) gl.deleteVertexArray(this.emptyVao);
    if (this.accumProgram) gl.deleteProgram(this.accumProgram);
    if (this.bloomProgram) gl.deleteProgram(this.bloomProgram);
    if (this.tonemapProgram) gl.deleteProgram(this.tonemapProgram);
    this.rayVbo = this.rayVao = this.emptyVao = null;
    this.accumProgram = this.bloomProgram = this.tonemapProgram = null;
    this.vboCapacityBytes = 0;
  }

  isAvailable() {
    return Boolean(this.supported && this.gl && !this.contextLost);
  }

  getStatus() {
    return {
      supported: this.isAvailable(),
      mode: this.isAvailable() ? 'webgl2-hdr' : 'canvas2d-fallback',
      floatFormat: this.isAvailable() ? this.floatFormat : null,
      fallbackReason: this.fallbackReason,
      lastVertexCount: this.lastVertexCount,
      lastSegmentCount: this.lastSegmentCount,
    };
  }

  resize(cssWidth, cssHeight, dpr = 1) {
    if (!this.isAvailable()) return false;
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);

    if (w === this.width && h === this.height && this.hdrFbo) {
      return true;
    }

    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;

    this._deleteFbos();
    const bw = Math.max(1, Math.floor(w * 0.5));
    const bh = Math.max(1, Math.floor(h * 0.5));
    this.bloomW = bw;
    this.bloomH = bh;

    const hdr = this._createFloatFbo(w, h, this._activeFormat);
    const bA = this._createFloatFbo(bw, bh, this._activeFormat);
    const bB = this._createFloatFbo(bw, bh, this._activeFormat);

    if (!hdr || !bA || !bB) {
      if (hdr) { this.gl.deleteTexture(hdr.tex); this.gl.deleteFramebuffer(hdr.fbo); }
      if (bA) { this.gl.deleteTexture(bA.tex); this.gl.deleteFramebuffer(bA.fbo); }
      if (bB) { this.gl.deleteTexture(bB.tex); this.gl.deleteFramebuffer(bB.fbo); }
      this._fail('Float FBO resize allocation failed');
      return false;
    }

    this.hdrFbo = hdr.fbo;
    this.hdrTex = hdr.tex;
    this.bloomFboA = bA.fbo;
    this.bloomTexA = bA.tex;
    this.bloomFboB = bB.fbo;
    this.bloomTexB = bB.tex;
    return true;
  }

  /**
   * Accumulate spectral rays into floating-point HDR FBO, compute separable optical bloom,
   * and tone-map to the offscreen WebGL2 canvas.
   *
   * @returns {boolean} true if rendered by WebGL2; false if caller should run Canvas2D fallback.
   */
  render(traceResult, viewParams, options = {}) {
    if (!this.isAvailable()) return false;
    if (!traceResult || !traceResult.segments) return false;

    const cssW = viewParams.width || 900;
    const cssH = viewParams.height || 560;
    const dpr = viewParams.dpr || 1;
    if (!this.resize(cssW, cssH, dpr)) return false;

    const gl = this.gl;
    const exposure = Number.isFinite(options.exposure) ? Math.max(0.05, options.exposure) : 1.0;
    const toneMapMode = options.toneMapMode === 'reinhard' ? 1 : 0;
    const bloomStrength = Number.isFinite(options.bloomStrength) ? Math.max(0, options.bloomStrength) : 0.62;

    const packed = packSpectralRaySegments(traceResult.segments, traceResult.spectrum, {
      scale: viewParams.scale,
      beamWidthPx: options.beamWidthPx ?? 4.2,
      rayCount: options.rayCount ?? 21,
      showGhosts: options.showGhosts !== false,
      boostGhosts: Boolean(options.boostGhosts),
      outBuffer: this._cpuBuffer,
    });
    this._cpuBuffer = packed.backingBuffer || this._cpuBuffer;
    this.lastVertexCount = packed.vertexCount;
    this.lastSegmentCount = packed.segmentCount;

    // ── PASS 1: Additive HDR Photon Density Accumulation (RGBA16F / RGBA32F) ──
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrFbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0.0, 0.0, 0.0, 0.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (packed.vertexCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE);

      gl.useProgram(this.accumProgram);
      gl.uniform2f(this.accumLocs.viewport, this.cssWidth, this.cssHeight);
      gl.uniform3f(this.accumLocs.view, viewParams.offsetX, viewParams.offsetY, viewParams.scale);

      gl.bindVertexArray(this.rayVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.rayVbo);
      const byteLen = packed.vertices.byteLength;
      if (byteLen > this.vboCapacityBytes) {
        gl.bufferData(gl.ARRAY_BUFFER, packed.vertices, gl.STREAM_DRAW);
        this.vboCapacityBytes = byteLen;
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, packed.vertices);
      }

      gl.drawArrays(gl.TRIANGLES, 0, packed.vertexCount);
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    // ── PASS 2: Two-Scale Separable HDR Gaussian Bloom (Half-Res Float FBOs) ──
    gl.useProgram(this.bloomProgram);
    gl.bindVertexArray(this.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.bloomLocs.tex, 0);
    gl.viewport(0, 0, this.bloomW, this.bloomH);

    // 2a: Threshold + tight horizontal blur (hdrTex -> bloomFboA)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrTex);
    gl.uniform2f(this.bloomLocs.texelStep, 1.5 / this.bloomW, 0.0);
    gl.uniform1f(this.bloomLocs.applyThreshold, 1.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2b: Tight vertical blur (bloomTexA -> bloomFboB)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboB);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomTexA);
    gl.uniform2f(this.bloomLocs.texelStep, 0.0, 1.5 / this.bloomH);
    gl.uniform1f(this.bloomLocs.applyThreshold, 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2c: Wide optical halo horizontal blur (bloomTexB -> bloomFboA)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomTexB);
    gl.uniform2f(this.bloomLocs.texelStep, 3.2 / this.bloomW, 0.0);
    gl.uniform1f(this.bloomLocs.applyThreshold, 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2d: Wide optical halo vertical blur (bloomTexA -> bloomFboB)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboB);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomTexA);
    gl.uniform2f(this.bloomLocs.texelStep, 0.0, 3.2 / this.bloomH);
    gl.uniform1f(this.bloomLocs.applyThreshold, 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ── PASS 3: Exposure + ACES Filmic / Reinhard Tone Mapping + sRGB OETF ──
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0.0, 0.0, 0.0, 0.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.tonemapProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrTex);
    gl.uniform1i(this.tonemapLocs.hdrTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomTexB);
    gl.uniform1i(this.tonemapLocs.bloomTex, 1);

    gl.uniform1f(this.tonemapLocs.exposure, exposure);
    gl.uniform1i(this.tonemapLocs.toneMapMode, toneMapMode);
    gl.uniform1f(this.tonemapLocs.bloomStrength, bloomStrength);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    return true;
  }

  /**
   * Automatic zero-error Canvas2D additive HDR fallback renderer with
   * exposure and ACES/Reinhard tone-mapped spectral color calibration.
   */
  renderFallbackCanvas2D(ctx, traceResult, viewParams, options = {}) {
    if (!ctx || !traceResult || !traceResult.segments || !traceResult.segments.length) {
      return false;
    }

    const { segments, spectrum } = traceResult;
    const rayCount = Math.max(1, options.rayCount || 21);
    const wlCount = Math.max(1, spectrum.length || 11);
    const exposure = Number.isFinite(options.exposure) ? Math.max(0.1, options.exposure) : 1.0;
    const toneMapMode = options.toneMapMode === 'reinhard' ? 'reinhard' : 'aces';
    const offsetX = viewParams.offsetX || 0;
    const offsetY = viewParams.offsetY || 0;
    const scale = viewParams.scale || 1;

    // Shape fallback luminance with the selected tone-mapping curve so Exposure & ACES/Reinhard
    // controls stay visibly responsive even without WebGL2 float FBOs.
    const expScale = toneMapMode === 'reinhard'
      ? (exposure / (0.5 + 0.5 * exposure))
      : toneMapACESChannel(exposure * 0.9) / Math.max(0.05, toneMapACESChannel(0.9));

    const normFactor = 1.0 / (Math.pow(wlCount, 0.72) * Math.pow(rayCount / 18, 0.35));
    const coreGain = Math.min(0.85, Math.max(0.06, normFactor * 1.45 * expScale));
    const bloomGain = Math.min(0.45, coreGain * 0.26);
    const ghostBoost = options.boostGhosts ? 4.2 : 2.1;

    const primaryByBand = Array.from({ length: wlCount }, () => []);
    const ghostByBand = Array.from({ length: wlCount }, () => []);

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const bi = Math.max(0, Math.min(wlCount - 1, seg.bandIndex ?? 0));
      if (seg.isGhost) ghostByBand[bi].push(seg);
      else primaryByBand[bi].push(seg);
    }

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // Pass 1: Soft HDR caustic aura bloom
    ctx.lineWidth = 5.4;
    for (let bi = 0; bi < wlCount; bi++) {
      const list = primaryByBand[bi];
      if (!list.length) continue;
      const [r, g, b] = spectrum[bi].additiveRGB;
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${bloomGain.toFixed(3)})`;
      ctx.beginPath();
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        ctx.moveTo(offsetX + s.x1 * scale, offsetY - s.y1 * scale);
        ctx.lineTo(offsetX + s.x2 * scale, offsetY - s.y2 * scale);
      }
      ctx.stroke();
    }

    // Pass 2: Crisp spectral core rays
    ctx.lineWidth = 1.35;
    for (let bi = 0; bi < wlCount; bi++) {
      const list = primaryByBand[bi];
      if (!list.length) continue;
      const [r, g, b] = spectrum[bi].additiveRGB;
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${coreGain.toFixed(3)})`;
      ctx.beginPath();
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        ctx.moveTo(offsetX + s.x1 * scale, offsetY - s.y1 * scale);
        ctx.lineTo(offsetX + s.x2 * scale, offsetY - s.y2 * scale);
      }
      ctx.stroke();
    }

    // Pass 3: Fresnel / thin-film ghost reflections
    if (options.showGhosts !== false) {
      ctx.lineWidth = 1.15;
      for (let bi = 0; bi < wlCount; bi++) {
        const list = ghostByBand[bi];
        if (!list.length) continue;
        const [r, g, b] = spectrum[bi].additiveRGB;
        let avgI = 0;
        for (let i = 0; i < list.length; i++) avgI += list[i].intensity;
        avgI /= list.length;
        const alpha = Math.min(0.68, avgI * ghostBoost * coreGain * 2.2);
        if (alpha < 0.008) continue;

        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          ctx.moveTo(offsetX + s.x1 * scale, offsetY - s.y1 * scale);
          ctx.lineTo(offsetX + s.x2 * scale, offsetY - s.y2 * scale);
        }
        ctx.stroke();
      }
    }

    // Pass 4: Incandescent caustic waist bloom at real focus
    const diagnostics = options.diagnostics;
    if (diagnostics && diagnostics.primaryHits && diagnostics.primaryHits.length >= 6 && Number.isFinite(diagnostics.bestFocusX)) {
      const fx = diagnostics.bestFocusX;
      if (fx > viewParams.minX && fx < viewParams.maxX) {
        const focusX = offsetX + fx * scale;
        const focusY = offsetY - (diagnostics.centroidY || 0) * scale;
        const tightness = Math.max(0.25, Math.min(1.0, 2.2 / (diagnostics.rmsRadiusMm + 0.6)));
        const rad = 26 * tightness + 10;
        const glow = ctx.createRadialGradient(focusX, focusY, 1, focusX, focusY, rad);
        glow.addColorStop(0, `rgba(255, 250, 235, ${Math.min(0.85, 0.55 * tightness * expScale).toFixed(3)})`);
        glow.addColorStop(0.32, `rgba(170, 220, 255, ${Math.min(0.55, 0.22 * tightness * expScale).toFixed(3)})`);
        glow.addColorStop(1, 'rgba(80, 140, 255, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(focusX, focusY, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
    this.lastSegmentCount = segments.length;
    this.lastVertexCount = 0;
    return true;
  }

  dispose() {
    this._releaseGLResources();
    this.supported = false;
    this.gl = null;
    this._cpuBuffer = null;
  }
}
