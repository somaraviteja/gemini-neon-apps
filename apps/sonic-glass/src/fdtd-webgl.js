/**
 * WebGL2 GPU-Accelerated High-Resolution 2D FDTD Acoustic Wave Solver (up to 512x320)
 *
 * Implements ping-pong floating-point FBO wave propagation:
 *   p^{n+1} = (2 p^n - (1 - d) p^{n-1} + S^2 * Laplacian(p^n)) / (1 + d)
 * where:
 *   - State texture (RGBA32F or RGBA16F):
 *       R = current pressure p^n
 *       G = previous pressure p^{n-1}
 *       B = accumulated caustic energy density E^n
 *       A = 1.0
 *   - Boundary texture (RGBA32F or RGBA16F):
 *       R = solid wall mask (0.0 air, 1.0 solid)
 *       G = locally-reacting Robin admittance factor (cfl * beta)
 *       B = cubic outer PML absorbing sponge sigma
 *       A = broadband wall absorption alpha
 *   - GPU visualization fragment shader outputs HDR cyan/indigo/amber interference
 *     rings and copper/amber standing-wave caustics with Split A/B compare.
 *   - Automatic zero-error fallback to CPU FDTDSolver when WebGL2 float FBOs are unsupported.
 */

import { getBroadbandAbsorption, absorptionToAdmittance } from './materials.js';
import { FDTDSolver, SPEED_OF_SOUND } from './fdtd.js';

export const WEBGL2_DEFAULT_NX = 512;
export const WEBGL2_DEFAULT_NY = 320;
export const WEBGL2_MAX_NX = 512;
export const WEBGL2_MAX_NY = 320;
export const WEBGL2_MAX_SPLATS = 8;

/* ── GLSL ES 3.00 Shader Sources ───────────────────────────────────────────── */

export const WEBGL2_VERTEX_SHADER = `#version 300 es
precision highp float;

in vec2 aPosition;
out vec2 vUv;

void main() {
  vUv = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

export const WEBGL2_SPLAT_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uState;
uniform sampler2D uBoundary;
uniform ivec2 uGridSize;
uniform int uSplatCount;
uniform vec4 uSplats[8];

out vec4 fragColor;

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  vec4 st = texelFetch(uState, coord, 0);
  vec4 bnd = texelFetch(uBoundary, coord, 0);

  if (bnd.r > 0.5 || coord.x <= 1 || coord.x >= uGridSize.x - 2 || coord.y <= 1 || coord.y >= uGridSize.y - 2) {
    fragColor = st;
    return;
  }

  vec2 cellPos = vec2(coord) + 0.5;
  float deltaP = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= uSplatCount) break;
    vec4 sp = uSplats[i];
    vec2 diff = cellPos - sp.xy;
    float d2 = dot(diff, diff);
    deltaP += sp.z * exp(-d2 * sp.w);
  }

  float pCurr = clamp(st.r + deltaP, -64.0, 64.0);
  fragColor = vec4(pCurr, st.g, st.b, 1.0);
}
`;

export const WEBGL2_STEP_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uState;
uniform sampler2D uBoundary;
uniform ivec2 uGridSize;
uniform float uCfl2;
uniform float uAirDamping;
uniform float uEnergyDecay;

out vec4 fragColor;

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  vec4 stC = texelFetch(uState, coord, 0);

  if (coord.x <= 0 || coord.x >= uGridSize.x - 1 || coord.y <= 0 || coord.y >= uGridSize.y - 1) {
    fragColor = vec4(0.0, 0.0, stC.b * uEnergyDecay, 1.0);
    return;
  }

  vec4 bC = texelFetch(uBoundary, coord, 0);
  if (bC.r > 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  float pc = stC.r;
  float pp = stC.g;
  float lap = 0.0;
  float lambdaSum = 0.0;

  ivec2 cL = coord + ivec2(-1, 0);
  vec4 bL = texelFetch(uBoundary, cL, 0);
  if (bL.r > 0.5) {
    lambdaSum += bL.g;
  } else {
    lap += texelFetch(uState, cL, 0).r - pc;
  }

  ivec2 cR = coord + ivec2(1, 0);
  vec4 bR = texelFetch(uBoundary, cR, 0);
  if (bR.r > 0.5) {
    lambdaSum += bR.g;
  } else {
    lap += texelFetch(uState, cR, 0).r - pc;
  }

  ivec2 cU = coord + ivec2(0, -1);
  vec4 bU = texelFetch(uBoundary, cU, 0);
  if (bU.r > 0.5) {
    lambdaSum += bU.g;
  } else {
    lap += texelFetch(uState, cU, 0).r - pc;
  }

  ivec2 cD = coord + ivec2(0, 1);
  vec4 bD = texelFetch(uBoundary, cD, 0);
  if (bD.r > 0.5) {
    lambdaSum += bD.g;
  } else {
    lap += texelFetch(uState, cD, 0).r - pc;
  }

  float d = lambdaSum + bC.b + uAirDamping;
  float pn = (2.0 * pc - (1.0 - d) * pp + uCfl2 * lap) / (1.0 + d);
  pn = clamp(pn, -64.0, 64.0);

  // Cap accumulated caustic energy safely below IEEE-754 float16 max (65504)
  float en = clamp(stC.b * uEnergyDecay + pn * pn, 0.0, 60000.0);

  fragColor = vec4(pn, pc, en, 1.0);
}
`;

export const WEBGL2_CLEAR_ENERGY_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uState;

out vec4 fragColor;

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  vec4 st = texelFetch(uState, coord, 0);
  fragColor = vec4(st.r, st.g, 0.0, 1.0);
}
`;

export const WEBGL2_MASK_SOLID_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uState;
uniform sampler2D uBoundary;

out vec4 fragColor;

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  vec4 bnd = texelFetch(uBoundary, coord, 0);
  if (bnd.r > 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
  } else {
    fragColor = texelFetch(uState, coord, 0);
  }
}
`;

export const WEBGL2_VISUALIZE_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;

uniform sampler2D uStatePrimary;
uniform sampler2D uBoundaryPrimary;
uniform sampler2D uStateSecondary;
uniform sampler2D uBoundarySecondary;
uniform ivec2 uGridSize;
uniform int uSplitEnabled;
uniform float uSplitRatio;
uniform int uShowWave;
uniform int uShowHeat;
uniform float uWaveGain;
uniform float uHeatGain;

out vec4 fragColor;

float safeTanh(float x) {
  return tanh(clamp(x, -12.0, 12.0));
}

vec3 sampleBilinearAir(sampler2D stateTex, sampler2D bndTex, vec2 gridCoord, out float isSolid) {
  ivec2 maxIdx = uGridSize - ivec2(1, 1);
  ivec2 nearest = clamp(ivec2(floor(gridCoord + 0.5)), ivec2(0, 0), maxIdx);
  if (texelFetch(bndTex, nearest, 0).r > 0.5) {
    isSolid = 1.0;
    return vec3(0.0);
  }
  isSolid = 0.0;

  vec2 fCoord = clamp(gridCoord, vec2(0.0), vec2(maxIdx));
  ivec2 p0 = ivec2(floor(fCoord));
  ivec2 p1 = min(p0 + ivec2(1, 1), maxIdx);
  vec2 frac = fract(fCoord);

  vec4 s00 = texelFetch(stateTex, ivec2(p0.x, p0.y), 0);
  vec4 s10 = texelFetch(stateTex, ivec2(p1.x, p0.y), 0);
  vec4 s01 = texelFetch(stateTex, ivec2(p0.x, p1.y), 0);
  vec4 s11 = texelFetch(stateTex, ivec2(p1.x, p1.y), 0);

  float w00 = (1.0 - frac.x) * (1.0 - frac.y) * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p0.x, p0.y), 0).r));
  float w10 = frac.x * (1.0 - frac.y) * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p1.x, p0.y), 0).r));
  float w01 = (1.0 - frac.x) * frac.y * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p0.x, p1.y), 0).r));
  float w11 = frac.x * frac.y * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p1.x, p1.y), 0).r));

  float wSum = w00 + w10 + w01 + w11;
  if (wSum <= 1e-5) {
    return texelFetch(stateTex, nearest, 0).rgb;
  }
  return (s00.rgb * w00 + s10.rgb * w10 + s01.rgb * w01 + s11.rgb * w11) / wSum;
}

vec4 evalWaveColor(float pressure) {
  float mapped = safeTanh(pressure * uWaveGain);
  float mag = abs(mapped);
  float g = pow(mag, 0.78);

  if (mapped >= 0.0) {
    // Positive compression: deep sapphire -> electric cyan -> pinpoint ice-white crest
    float core = max(0.0, (mag - 0.78) / 0.22);
    float r = (12.0 * g + 210.0 * core * core) / 255.0;
    float gr = (212.0 * g + 43.0 * core) / 255.0;
    float b = pow(mag, 0.62);
    float a = min(240.0, 235.0 * pow(mag, 0.74)) / 255.0;
    return vec4(clamp(vec3(r, gr, b), 0.0, 1.0), a);
  } else {
    // Negative rarefaction: royal indigo -> violet -> luminous amber-gold crest
    float warm = max(0.0, (mag - 0.42) / 0.58);
    float r = (78.0 * g + 172.0 * pow(warm, 0.95)) / 255.0;
    float gr = (36.0 * g + 134.0 * pow(warm, 1.25)) / 255.0;
    float b = (225.0 * g * (1.0 - 0.72 * warm) + 28.0 * warm) / 255.0;
    float a = min(235.0, 228.0 * pow(mag, 0.78)) / 255.0;
    return vec4(clamp(vec3(r, gr, b), 0.0, 1.0), a);
  }
}

vec4 evalHeatColor(float energy) {
  float e = max(0.0, energy) * uHeatGain;
  float t = safeTanh(sqrt(e) * 0.85);
  float g = pow(t, 0.78);
  float r = (245.0 * pow(t, 0.55)) / 255.0;
  float gr = (165.0 * pow(max(0.0, t - 0.22) / 0.78, 0.95)) / 255.0;
  float b = (135.0 * sin(t * 3.14159265) * 0.42 + 120.0 * pow(max(0.0, t - 0.8) / 0.2, 1.5)) / 255.0;
  float a = (185.0 * g) / 255.0;
  return vec4(clamp(vec3(r, gr, b), 0.0, 1.0), a);
}

void main() {
  // Flip Y so texture row gy=0 (worldY=0, top of room) renders at top of WebGL canvas (vUv.y=1)
  vec2 gridCoord = vec2(vUv.x * float(uGridSize.x) - 0.5, (1.0 - vUv.y) * float(uGridSize.y) - 0.5);

  bool useSecondary = (uSplitEnabled == 1) && (vUv.x < uSplitRatio);
  float isSolid = 0.0;
  vec3 sampleVal = useSecondary
    ? sampleBilinearAir(uStateSecondary, uBoundarySecondary, gridCoord, isSolid)
    : sampleBilinearAir(uStatePrimary, uBoundaryPrimary, gridCoord, isSolid);

  if (isSolid > 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec3 heatPremul = vec3(0.0);
  if (uShowHeat == 1) {
    vec4 hc = evalHeatColor(sampleVal.b);
    float heatWeight = (uShowWave == 1) ? 0.30 : 0.90;
    heatPremul = hc.rgb * hc.a * heatWeight;
  }

  vec3 wavePremul = vec3(0.0);
  if (uShowWave == 1) {
    vec4 wc = evalWaveColor(sampleVal.r);
    wavePremul = wc.rgb * wc.a * 0.95;
  }

  // Optical screen blend matching Canvas2D compositing over dark obsidian backdrop
  vec3 combined = 1.0 - (1.0 - heatPremul) * (1.0 - wavePremul);
  fragColor = vec4(clamp(combined, 0.0, 1.0), 1.0);
}
`;

export const WEBGL2_MULTIBAND_VISUALIZE_SHADER = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;

uniform sampler2D uLowPrimary;
uniform sampler2D uMidPrimary;
uniform sampler2D uHighPrimary;
uniform sampler2D uBoundaryPrimary;
uniform sampler2D uLowSecondary;
uniform sampler2D uMidSecondary;
uniform sampler2D uHighSecondary;
uniform sampler2D uBoundarySecondary;
uniform ivec2 uGridSize;
uniform int uSplitEnabled;
uniform float uSplitRatio;
uniform int uShowWave;
uniform int uShowHeat;
uniform int uBandView;
uniform float uWaveGain;
uniform float uHeatGain;

out vec4 fragColor;

float safeTanh(float x) {
  return tanh(clamp(x, -12.0, 12.0));
}

vec3 sampleBilinearAir(sampler2D stateTex, sampler2D bndTex, vec2 gridCoord, out float isSolid) {
  ivec2 maxIdx = uGridSize - ivec2(1, 1);
  ivec2 nearest = clamp(ivec2(floor(gridCoord + 0.5)), ivec2(0, 0), maxIdx);
  if (texelFetch(bndTex, nearest, 0).r > 0.5) {
    isSolid = 1.0;
    return vec3(0.0);
  }
  isSolid = 0.0;

  vec2 fCoord = clamp(gridCoord, vec2(0.0), vec2(maxIdx));
  ivec2 p0 = ivec2(floor(fCoord));
  ivec2 p1 = min(p0 + ivec2(1, 1), maxIdx);
  vec2 frac = fract(fCoord);

  vec4 s00 = texelFetch(stateTex, ivec2(p0.x, p0.y), 0);
  vec4 s10 = texelFetch(stateTex, ivec2(p1.x, p0.y), 0);
  vec4 s01 = texelFetch(stateTex, ivec2(p0.x, p1.y), 0);
  vec4 s11 = texelFetch(stateTex, ivec2(p1.x, p1.y), 0);

  float w00 = (1.0 - frac.x) * (1.0 - frac.y) * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p0.x, p0.y), 0).r));
  float w10 = frac.x * (1.0 - frac.y) * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p1.x, p0.y), 0).r));
  float w01 = (1.0 - frac.x) * frac.y * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p0.x, p1.y), 0).r));
  float w11 = frac.x * frac.y * (1.0 - step(0.5, texelFetch(bndTex, ivec2(p1.x, p1.y), 0).r));

  float wSum = w00 + w10 + w01 + w11;
  if (wSum <= 1e-5) {
    return texelFetch(stateTex, nearest, 0).rgb;
  }
  return (s00.rgb * w00 + s10.rgb * w10 + s01.rgb * w01 + s11.rgb * w11) / wSum;
}

vec3 evalBandWavePremul(float pressure, int bandIdx, float weight) {
  float mapped = safeTanh(pressure * uWaveGain);
  float mag = abs(mapped);
  if (mag <= 0.002) return vec3(0.0);

  float g = pow(mag, 0.76);
  float core = max(0.0, (mag - 0.76) / 0.24);
  float a = min(0.95, 0.92 * pow(mag, 0.74)) * weight;

  vec3 baseCol;
  vec3 crestBoost;
  if (bandIdx == 0) {
    // Low Bass 125 Hz: Red / Warm Amber
    baseCol = mapped >= 0.0 ? vec3(1.00, 0.24, 0.08) : vec3(0.96, 0.48, 0.07);
    crestBoost = vec3(0.00, 0.44, 0.28) * core * core;
  } else if (bandIdx == 1) {
    // Mid 1 kHz: Electric Cyan / Ocean Teal
    baseCol = mapped >= 0.0 ? vec3(0.06, 0.92, 1.00) : vec3(0.04, 0.62, 0.86);
    crestBoost = vec3(0.52, 0.08, 0.00) * core * core;
  } else {
    // High 4 kHz: Electric Violet / Cobalt Blue
    baseCol = mapped >= 0.0 ? vec3(0.60, 0.30, 1.00) : vec3(0.26, 0.34, 0.98);
    crestBoost = vec3(0.32, 0.42, 0.00) * core * core;
  }
  return clamp((baseCol * g + crestBoost) * a, 0.0, 1.0);
}

vec3 evalBandHeatPremul(float energy, int bandIdx, float weight) {
  float e = max(0.0, energy) * uHeatGain;
  float t = safeTanh(sqrt(e) * 0.85);
  if (t <= 0.002) return vec3(0.0);
  float g = pow(t, 0.78);
  vec3 tint = bandIdx == 0
    ? vec3(0.98, 0.34, 0.09)
    : (bandIdx == 1 ? vec3(0.08, 0.85, 0.96) : vec3(0.54, 0.30, 0.98));
  return clamp(tint * g * 0.76 * weight, 0.0, 1.0);
}

void main() {
  vec2 gridCoord = vec2(vUv.x * float(uGridSize.x) - 0.5, (1.0 - vUv.y) * float(uGridSize.y) - 0.5);
  bool useSecondary = (uSplitEnabled == 1) && (vUv.x < uSplitRatio);

  float isSolid = 0.0;
  vec3 sLow = useSecondary
    ? sampleBilinearAir(uLowSecondary, uBoundarySecondary, gridCoord, isSolid)
    : sampleBilinearAir(uLowPrimary, uBoundaryPrimary, gridCoord, isSolid);

  if (isSolid > 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  float dummySolid = 0.0;
  vec3 sMid = useSecondary
    ? sampleBilinearAir(uMidSecondary, uBoundarySecondary, gridCoord, dummySolid)
    : sampleBilinearAir(uMidPrimary, uBoundaryPrimary, gridCoord, dummySolid);
  vec3 sHigh = useSecondary
    ? sampleBilinearAir(uHighSecondary, uBoundarySecondary, gridCoord, dummySolid)
    : sampleBilinearAir(uHighPrimary, uBoundaryPrimary, gridCoord, dummySolid);

  vec3 heatPremul = vec3(0.0);
  if (uShowHeat == 1) {
    float heatWeight = (uShowWave == 1) ? 0.28 : 0.88;
    if (uBandView == 0) {
      vec3 hL = evalBandHeatPremul(sLow.b, 0, heatWeight);
      vec3 hM = evalBandHeatPremul(sMid.b, 1, heatWeight);
      vec3 hH = evalBandHeatPremul(sHigh.b, 2, heatWeight);
      heatPremul = 1.0 - (1.0 - hL) * (1.0 - hM) * (1.0 - hH);
    } else if (uBandView == 1) {
      heatPremul = evalBandHeatPremul(sLow.b, 0, heatWeight * 1.1);
    } else if (uBandView == 2) {
      heatPremul = evalBandHeatPremul(sMid.b, 1, heatWeight * 1.1);
    } else {
      heatPremul = evalBandHeatPremul(sHigh.b, 2, heatWeight * 1.1);
    }
  }

  vec3 wavePremul = vec3(0.0);
  if (uShowWave == 1) {
    if (uBandView == 0) {
      vec3 wL = evalBandWavePremul(sLow.r, 0, 0.88);
      vec3 wM = evalBandWavePremul(sMid.r, 1, 0.88);
      vec3 wH = evalBandWavePremul(sHigh.r, 2, 0.92);
      wavePremul = 1.0 - (1.0 - wL) * (1.0 - wM) * (1.0 - wH);
    } else if (uBandView == 1) {
      wavePremul = evalBandWavePremul(sLow.r, 0, 0.96);
    } else if (uBandView == 2) {
      wavePremul = evalBandWavePremul(sMid.r, 1, 0.96);
    } else {
      wavePremul = evalBandWavePremul(sHigh.r, 2, 0.96);
    }
  }

  vec3 combined = 1.0 - (1.0 - heatPremul) * (1.0 - wavePremul);
  fragColor = vec4(clamp(combined, 0.0, 1.0), 1.0);
}
`;

/**
 * Explicit shader uniform & attribute contract manifest for runtime wiring and unit verification.
 */
export const WEBGL2_SHADER_CONTRACTS = {
  vertex: {
    source: WEBGL2_VERTEX_SHADER,
    attributes: ['aPosition'],
    uniforms: [],
  },
  splat: {
    source: WEBGL2_SPLAT_SHADER,
    attributes: ['aPosition'],
    uniforms: ['uState', 'uBoundary', 'uGridSize', 'uSplatCount', 'uSplats'],
  },
  step: {
    source: WEBGL2_STEP_SHADER,
    attributes: ['aPosition'],
    uniforms: ['uState', 'uBoundary', 'uGridSize', 'uCfl2', 'uAirDamping', 'uEnergyDecay'],
  },
  clearEnergy: {
    source: WEBGL2_CLEAR_ENERGY_SHADER,
    attributes: ['aPosition'],
    uniforms: ['uState'],
  },
  maskSolid: {
    source: WEBGL2_MASK_SOLID_SHADER,
    attributes: ['aPosition'],
    uniforms: ['uState', 'uBoundary'],
  },
  visualize: {
    source: WEBGL2_VISUALIZE_SHADER,
    attributes: ['aPosition'],
    uniforms: [
      'uStatePrimary',
      'uBoundaryPrimary',
      'uStateSecondary',
      'uBoundarySecondary',
      'uGridSize',
      'uSplitEnabled',
      'uSplitRatio',
      'uShowWave',
      'uShowHeat',
      'uWaveGain',
      'uHeatGain',
    ],
  },
  visualizeMultiband: {
    source: WEBGL2_MULTIBAND_VISUALIZE_SHADER,
    attributes: ['aPosition'],
    uniforms: [
      'uLowPrimary',
      'uMidPrimary',
      'uHighPrimary',
      'uBoundaryPrimary',
      'uLowSecondary',
      'uMidSecondary',
      'uHighSecondary',
      'uBoundarySecondary',
      'uGridSize',
      'uSplitEnabled',
      'uSplitRatio',
      'uShowWave',
      'uShowHeat',
      'uBandView',
      'uWaveGain',
      'uHeatGain',
    ],
  },
};

/* ── Pure Math & Boundary Texture Packing Helpers (Browser + Node) ─────────── */

/**
 * Decode an IEEE-754 binary16 half-float integer into a JS Number.
 */
export function decodeFloat16(h) {
  const sign = (h & 0x8000) >> 15;
  const exp = (h & 0x7c00) >> 10;
  const frac = h & 0x03ff;
  if (exp === 0) {
    return (sign ? -1 : 1) * Math.pow(2, -14) * (frac / 1024);
  }
  if (exp === 0x1f) {
    return frac ? NaN : sign ? -Infinity : Infinity;
  }
  return (sign ? -1 : 1) * Math.pow(2, exp - 15) * (1 + frac / 1024);
}

/**
 * Build cubic outer PML absorbing damping profile scaled for arbitrary resolution.
 */
export function buildPMLField(nx, ny, pmlThickness) {
  const sigma = new Float32Array(nx * ny);
  if (pmlThickness <= 0) return sigma;

  const maxSigma = 0.42;
  for (let y = 0; y < ny; y++) {
    const dyEdge = Math.min(y, ny - 1 - y);
    const fy = dyEdge < pmlThickness ? (pmlThickness - dyEdge) / pmlThickness : 0;
    for (let x = 0; x < nx; x++) {
      const dxEdge = Math.min(x, nx - 1 - x);
      const fx = dxEdge < pmlThickness ? (pmlThickness - dxEdge) / pmlThickness : 0;
      const f = Math.max(fx, fy);
      if (f > 0) {
        sigma[y * nx + x] = maxSigma * f * f * f;
      }
    }
  }
  return sigma;
}

/**
 * Rasterize architectural walls + outer PML into an interleaved RGBA float texture buffer.
 * Layout per cell (4 floats):
 *   [0] R: solidMask (0.0 air, 1.0 solid)
 *   [1] G: wallLambda = cfl * beta (locally-reacting Robin admittance in [0, cfl])
 *   [2] B: pmlSigma (cubic PML damping in [0, 0.42])
 *   [3] A: wallAbsorption alpha (broadband ISO 354 absorption in [0, 1])
 */
export function packBoundaryTexture(walls, config = {}) {
  const nx = Math.min(WEBGL2_MAX_NX, Math.max(16, config.nx || WEBGL2_DEFAULT_NX));
  const ny = Math.min(WEBGL2_MAX_NY, Math.max(16, config.ny || WEBGL2_DEFAULT_NY));
  const worldWidth = config.worldWidth || 24.0;
  const worldHeight = config.worldHeight || 15.0;
  const cfl = Math.min(0.68, config.cfl || 0.65);
  const dx = worldWidth / nx;
  const pmlThickness = config.pmlThickness ?? Math.max(10, Math.round((10 * nx) / 240));
  const frequencyHz = config.frequencyHz ?? null;

  const size = nx * ny;
  const data = config.outBuffer && config.outBuffer.length === size * 4
    ? config.outBuffer
    : new Float32Array(size * 4);
  const solidMask = config.outSolidMask && config.outSolidMask.length === size
    ? config.outSolidMask
    : new Uint8Array(size);
  const pmlSigma = config.pmlSigma && config.pmlSigma.length === size
    ? config.pmlSigma
    : buildPMLField(nx, ny, pmlThickness);

  data.fill(0);
  solidMask.fill(0);

  for (let i = 0; i < size; i++) {
    data[i * 4 + 2] = pmlSigma[i];
  }

  const minHalfWidthMeters = dx * 1.15;
  const list = walls || [];

  for (let wIdx = 0; wIdx < list.length; wIdx++) {
    const w = list[wIdx];
    if (w.fdtdIgnore) continue;
    const alpha = getBroadbandAbsorption(w.material, frequencyHz);
    const beta = absorptionToAdmittance(alpha);
    const lambdaVal = Math.max(0, Math.min(cfl, cfl * beta));

    if (w.qrdWellBlock) {
      const blk = w.qrdWellBlock;
      const c0x = blk.ox + blk.tx * blk.u0 + blk.nx * blk.frontOffset;
      const c0y = blk.oy + blk.ty * blk.u0 + blk.ny * blk.frontOffset;
      const c1x = blk.ox + blk.tx * blk.u1 + blk.nx * blk.frontOffset;
      const c1y = blk.oy + blk.ty * blk.u1 + blk.ny * blk.frontOffset;
      const c2x = blk.ox + blk.tx * blk.u0 + blk.nx * blk.backOffset;
      const c2y = blk.oy + blk.ty * blk.u0 + blk.ny * blk.backOffset;
      const c3x = blk.ox + blk.tx * blk.u1 + blk.nx * blk.backOffset;
      const c3y = blk.oy + blk.ty * blk.u1 + blk.ny * blk.backOffset;

      const bMinX = Math.max(1, Math.floor(((Math.min(c0x, c1x, c2x, c3x) - dx) / worldWidth) * nx));
      const bMaxX = Math.min(nx - 2, Math.ceil(((Math.max(c0x, c1x, c2x, c3x) + dx) / worldWidth) * nx));
      const bMinY = Math.max(1, Math.floor(((Math.min(c0y, c1y, c2y, c3y) - dx) / worldHeight) * ny));
      const bMaxY = Math.min(ny - 2, Math.ceil(((Math.max(c0y, c1y, c2y, c3y) + dx) / worldHeight) * ny));

      const uLo = Math.min(blk.u0, blk.u1) - dx * 0.15;
      const uHi = Math.max(blk.u0, blk.u1) + dx * 0.15;
      const vLo = Math.min(blk.frontOffset, blk.backOffset) - dx * 0.15;
      const vHi = Math.max(blk.frontOffset, blk.backOffset);

      for (let gy = bMinY; gy <= bMaxY; gy++) {
        const wy = ((gy + 0.5) / ny) * worldHeight;
        for (let gx = bMinX; gx <= bMaxX; gx++) {
          const wx = ((gx + 0.5) / nx) * worldWidth;
          const relX = wx - blk.ox;
          const relY = wy - blk.oy;
          const u = relX * blk.tx + relY * blk.ty;
          const v = relX * blk.nx + relY * blk.ny;
          if (u >= uLo && u <= uHi && v >= vLo && v <= vHi) {
            const idx = gy * nx + gx;
            const o = idx * 4;
            if (!solidMask[idx] || alpha > data[o + 3]) {
              solidMask[idx] = 1;
              data[o] = 1.0;
              data[o + 1] = lambdaVal;
              data[o + 3] = alpha;
            }
          }
        }
      }
      continue;
    }

    const halfThick = w.isThinFin
      ? Math.max(dx * 0.55, (w.thickness || 0.04) * 0.5)
      : Math.max(minHalfWidthMeters, (w.thickness || 0.22) * 0.52);
    const halfThickSq = halfThick * halfThick;

    const minX = Math.max(1, Math.floor(((Math.min(w.x1, w.x2) - halfThick) / worldWidth) * nx));
    const maxX = Math.min(nx - 2, Math.ceil(((Math.max(w.x1, w.x2) + halfThick) / worldWidth) * nx));
    const minY = Math.max(1, Math.floor(((Math.min(w.y1, w.y2) - halfThick) / worldHeight) * ny));
    const maxY = Math.min(ny - 2, Math.ceil(((Math.max(w.y1, w.y2) + halfThick) / worldHeight) * ny));

    const segDx = w.x2 - w.x1;
    const segDy = w.y2 - w.y1;
    const segLenSq = segDx * segDx + segDy * segDy;

    for (let gy = minY; gy <= maxY; gy++) {
      const wy = ((gy + 0.5) / ny) * worldHeight;
      for (let gx = minX; gx <= maxX; gx++) {
        const wx = ((gx + 0.5) / nx) * worldWidth;

        let t = 0;
        if (segLenSq > 1e-8) {
          t = ((wx - w.x1) * segDx + (wy - w.y1) * segDy) / segLenSq;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
        }
        const px = w.x1 + t * segDx;
        const py = w.y1 + t * segDy;
        const distSq = (wx - px) * (wx - px) + (wy - py) * (wy - py);

        if (distSq <= halfThickSq) {
          const idx = gy * nx + gx;
          const o = idx * 4;
          if (!solidMask[idx] || alpha > data[o + 3]) {
            solidMask[idx] = 1;
            data[o] = 1.0;
            data[o + 1] = lambdaVal;
            data[o + 3] = alpha;
          }
        }
      }
    }
  }

  return { data, solidMask, pmlSigma, nx, ny };
}

/* ── WebGL2 Float FBO Capability Detection & Shared Context ────────────────── */

function testFloatFboFormat(gl, internalFormat, texType) {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) {
    if (tex) gl.deleteTexture(tex);
    if (fbo) gl.deleteFramebuffer(fbo);
    return false;
  }

  let complete = false;
  try {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, gl.RGBA, texType, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    complete = status === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR;
  } catch {
    complete = false;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
  }
  return complete;
}

/**
 * Probe WebGL2 floating-point FBO support (RGBA32F via EXT_color_buffer_float or
 * RGBA16F via EXT_color_buffer_half_float). Safe to call in headless Node environments.
 */
export function detectWebGL2FloatSupport(existingCanvas = null) {
  if (!existingCanvas && typeof document === 'undefined') {
    return {
      supported: false,
      reason: 'no-dom',
      format: null,
      internalFormat: null,
      texType: null,
      extension: null,
    };
  }

  let canvas = existingCanvas;
  let gl = null;
  try {
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.width = 4;
      canvas.height = 4;
    }
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    return {
      supported: false,
      reason: err && err.message ? err.message : 'webgl2-context-error',
      format: null,
      internalFormat: null,
      texType: null,
      extension: null,
    };
  }

  if (!gl) {
    return {
      supported: false,
      reason: 'no-webgl2',
      format: null,
      internalFormat: null,
      texType: null,
      extension: null,
    };
  }

  // Drain any prior GL error state
  while (gl.getError() !== gl.NO_ERROR) { /* clear */ }

  const extFloat = gl.getExtension('EXT_color_buffer_float');
  if (extFloat) {
    if (testFloatFboFormat(gl, gl.RGBA32F, gl.FLOAT)) {
      return {
        supported: true,
        reason: null,
        format: 'RGBA32F',
        internalFormat: gl.RGBA32F,
        texType: gl.FLOAT,
        extension: 'EXT_color_buffer_float',
      };
    }
    if (testFloatFboFormat(gl, gl.RGBA16F, gl.HALF_FLOAT)) {
      return {
        supported: true,
        reason: null,
        format: 'RGBA16F',
        internalFormat: gl.RGBA16F,
        texType: gl.HALF_FLOAT,
        extension: 'EXT_color_buffer_float',
      };
    }
  }

  const extHalf = gl.getExtension('EXT_color_buffer_half_float');
  if (extHalf && testFloatFboFormat(gl, gl.RGBA16F, gl.HALF_FLOAT)) {
    return {
      supported: true,
      reason: null,
      format: 'RGBA16F',
      internalFormat: gl.RGBA16F,
      texType: gl.HALF_FLOAT,
      extension: 'EXT_color_buffer_half_float',
    };
  }

  return {
    supported: false,
    reason: 'no-float-fbo',
    format: null,
    internalFormat: null,
    texType: null,
    extension: null,
  };
}

function compileShader(gl, type, source, label) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(`Failed to allocate WebGL2 shader (${label})`);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'unknown compile error';
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile failed (${label}): ${info}`);
  }
  return shader;
}

function linkProgram(gl, vs, fsSource, label, uniformNames) {
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource, label);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(fs);
    throw new Error(`Failed to allocate WebGL2 program (${label})`);
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, 'aPosition');
  gl.linkProgram(program);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) || 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`WebGL2 program link failed (${label}): ${info}`);
  }

  const uniforms = {};
  for (let i = 0; i < uniformNames.length; i++) {
    uniforms[uniformNames[i]] = gl.getUniformLocation(program, uniformNames[i]);
  }
  return { program, uniforms };
}

/**
 * Create a single shared WebGL2 context + compiled shader suite + full-screen quad VAO
 * so Primary (Treated) and Secondary (Untreated Split A/B) solvers share one GPU context.
 */
export function createSharedWebGL2Context(options = {}) {
  if (typeof document === 'undefined') {
    return { supported: false, reason: 'no-dom' };
  }

  const canvas = options.canvas || document.createElement('canvas');
  canvas.width = options.initialWidth || WEBGL2_DEFAULT_NX;
  canvas.height = options.initialHeight || WEBGL2_DEFAULT_NY;

  const caps = detectWebGL2FloatSupport(canvas);
  if (!caps.supported) {
    return { supported: false, reason: caps.reason };
  }

  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    return { supported: false, reason: 'no-webgl2' };
  }

  // Ensure the negotiated extension is activated on this context
  if (caps.extension) {
    gl.getExtension(caps.extension);
  }

  try {
    const vs = compileShader(gl, gl.VERTEX_SHADER, WEBGL2_VERTEX_SHADER, 'vertex');
    const programs = {
      splat: linkProgram(gl, vs, WEBGL2_SPLAT_SHADER, 'splat', WEBGL2_SHADER_CONTRACTS.splat.uniforms),
      step: linkProgram(gl, vs, WEBGL2_STEP_SHADER, 'step', WEBGL2_SHADER_CONTRACTS.step.uniforms),
      clearEnergy: linkProgram(gl, vs, WEBGL2_CLEAR_ENERGY_SHADER, 'clearEnergy', WEBGL2_SHADER_CONTRACTS.clearEnergy.uniforms),
      maskSolid: linkProgram(gl, vs, WEBGL2_MASK_SOLID_SHADER, 'maskSolid', WEBGL2_SHADER_CONTRACTS.maskSolid.uniforms),
      visualize: linkProgram(gl, vs, WEBGL2_VISUALIZE_SHADER, 'visualize', WEBGL2_SHADER_CONTRACTS.visualize.uniforms),
      visualizeMultiband: linkProgram(
        gl,
        vs,
        WEBGL2_MULTIBAND_VISUALIZE_SHADER,
        'visualizeMultiband',
        WEBGL2_SHADER_CONTRACTS.visualizeMultiband.uniforms
      ),
    };
    gl.deleteShader(vs);

    // Full-screen quad VAO (location 0 = aPosition)
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    return {
      supported: true,
      canvas,
      gl,
      format: caps.format,
      internalFormat: caps.internalFormat,
      texType: caps.texType,
      extension: caps.extension,
      programs,
      vao,
      vbo,
      contextLost: false,
      dispose() {
        try {
          if (gl.isContextLost && gl.isContextLost()) return;
          for (const key of Object.keys(programs)) {
            if (programs[key] && programs[key].program) {
              gl.deleteProgram(programs[key].program);
            }
          }
          if (vbo) gl.deleteBuffer(vbo);
          if (vao) gl.deleteVertexArray(vao);
        } catch {
          // Ignore teardown errors on already-lost contexts
        }
      },
    };
  } catch (err) {
    return {
      supported: false,
      reason: err && err.message ? err.message : 'shader-init-failed',
    };
  }
}

/* ── WebGL2 GPU FDTD Wave Solver Class ─────────────────────────────────────── */

export class WebGL2FDTDSolver {
  constructor(options = {}) {
    this.nx = Math.min(WEBGL2_MAX_NX, Math.max(16, options.nx || WEBGL2_DEFAULT_NX));
    this.ny = Math.min(WEBGL2_MAX_NY, Math.max(16, options.ny || WEBGL2_DEFAULT_NY));
    this.worldWidth = options.worldWidth || 24.0;
    this.worldHeight = options.worldHeight || 15.0;
    this.dx = this.worldWidth / this.nx;
    this.dy = this.worldHeight / this.ny;
    this.c = options.speedOfSound || SPEED_OF_SOUND;

    // Strictly stable 2D CFL number S < 1/sqrt(2) (~0.7071)
    this.cfl = Math.min(0.68, options.cfl || 0.65);
    this.cfl2 = this.cfl * this.cfl;
    this.dt = (this.cfl * this.dx) / this.c;

    this.size = this.nx * this.ny;
    this.pmlThickness = options.pmlThickness ?? Math.max(10, Math.round((10 * this.nx) / 240));
    this.pmlSigma = buildPMLField(this.nx, this.ny, this.pmlThickness);

    // Scale per-step decay rates proportionally to grid refinement so physical RT feels consistent
    const resScale = 240 / this.nx;
    this.energyDecay = options.energyDecay ?? Math.pow(0.9965, resScale);
    this.airDamping = options.airDamping ?? (0.00018 * resScale);

    // CPU-side mirror of packed boundary RGBA float texture & solid mask
    this.boundaryData = new Float32Array(this.size * 4);
    this.solidMask = new Uint8Array(this.size);
    for (let i = 0; i < this.size; i++) {
      this.boundaryData[i * 4 + 2] = this.pmlSigma[i];
    }

    this.sources = [];
    this.stepCount = 0;
    this.time = 0;
    this.referenceFreqHz = options.referenceFreqHz || null;

    this.backend = 'webgl2';
    this.isGPU = false;
    this.precisionFormat = null;
    this.fallbackReason = null;

    this._ownsSharedGL = false;
    this._sharedGL = options.sharedGL || null;
    this._stateTex = [null, null];
    this._stateFbo = [null, null];
    this._boundaryTex = null;
    this._readIdx = 0;
    this._splatBuf = new Float32Array(WEBGL2_MAX_SPLATS * 4);
    this._pixelFloatBuf = new Float32Array(4);
    this._pixelHalfBuf = new Uint16Array(4);
    this._lastSampledPressure = 0;

    this._initGPU();
  }

  get canvas() {
    return this._sharedGL ? this._sharedGL.canvas : null;
  }

  _initGPU() {
    if (!this._sharedGL) {
      const created = createSharedWebGL2Context({
        initialWidth: this.nx,
        initialHeight: this.ny,
      });
      if (!created.supported) {
        this.isGPU = false;
        this.fallbackReason = created.reason || 'webgl2-unavailable';
        return;
      }
      this._sharedGL = created;
      this._ownsSharedGL = true;
    }

    if (!this._sharedGL.supported || !this._sharedGL.gl) {
      this.isGPU = false;
      this.fallbackReason = this._sharedGL.reason || 'webgl2-unavailable';
      return;
    }

    const { gl, internalFormat, texType, format } = this._sharedGL;
    try {
      for (let i = 0; i < 2; i++) {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, this.nx, this.ny, 0, gl.RGBA, texType, null);

        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(`State FBO[${i}] incomplete for ${format}`);
        }
        this._stateTex[i] = tex;
        this._stateFbo[i] = fbo;
      }

      // Boundary RGBA float texture (uploaded with gl.FLOAT -> RGBA32F or RGBA16F)
      this._boundaryTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this._boundaryTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        internalFormat,
        this.nx,
        this.ny,
        0,
        gl.RGBA,
        gl.FLOAT,
        this.boundaryData
      );

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);

      this.isGPU = true;
      this.precisionFormat = format;
      this.resetFields();
    } catch (err) {
      this.fallbackReason = err && err.message ? err.message : 'fbo-init-error';
      this.isGPU = false;
      this.dispose();
    }
  }

  worldToGridX(wx) {
    return (wx / this.worldWidth) * this.nx;
  }

  worldToGridY(wy) {
    return (wy / this.worldHeight) * this.ny;
  }

  gridToWorldX(gx) {
    return ((gx + 0.5) / this.nx) * this.worldWidth;
  }

  gridToWorldY(gy) {
    return ((gy + 0.5) / this.ny) * this.worldHeight;
  }

  resetFields() {
    this.stepCount = 0;
    this.time = 0;
    this.sources = [];
    this._lastSampledPressure = 0;
    this._readIdx = 0;

    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) return;
    const { gl } = this._sharedGL;
    gl.viewport(0, 0, this.nx, this.ny);
    gl.clearColor(0, 0, 0, 1);
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._stateFbo[i]);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  clearEnergy() {
    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) return;
    const { gl, programs, vao } = this._sharedGL;
    const writeIdx = 1 - this._readIdx;

    gl.viewport(0, 0, this.nx, this.ny);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._stateFbo[writeIdx]);
    gl.useProgram(programs.clearEnergy.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._stateTex[this._readIdx]);
    gl.uniform1i(programs.clearEnergy.uniforms.uState, 0);

    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this._readIdx = writeIdx;
  }

  rasterizeWalls(walls, frequencyHz = null) {
    this.referenceFreqHz = frequencyHz;
    packBoundaryTexture(walls, {
      nx: this.nx,
      ny: this.ny,
      worldWidth: this.worldWidth,
      worldHeight: this.worldHeight,
      cfl: this.cfl,
      pmlThickness: this.pmlThickness,
      pmlSigma: this.pmlSigma,
      frequencyHz,
      outBuffer: this.boundaryData,
      outSolidMask: this.solidMask,
    });

    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) return;
    const { gl, programs, vao } = this._sharedGL;

    gl.bindTexture(gl.TEXTURE_2D, this._boundaryTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      this.nx,
      this.ny,
      gl.RGBA,
      gl.FLOAT,
      this.boundaryData
    );
    gl.bindTexture(gl.TEXTURE_2D, null);

    // Zero pressure inside newly rasterized solid cells immediately
    const writeIdx = 1 - this._readIdx;
    gl.viewport(0, 0, this.nx, this.ny);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._stateFbo[writeIdx]);
    gl.useProgram(programs.maskSolid.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._stateTex[this._readIdx]);
    gl.uniform1i(programs.maskSolid.uniforms.uState, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._boundaryTex);
    gl.uniform1i(programs.maskSolid.uniforms.uBoundary, 1);

    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this._readIdx = writeIdx;
  }

  addSource(sourceConfig) {
    const resScale = this.nx / 240;
    const defaultDur = sourceConfig.type === 'sine' ? Infinity : Math.round(28 * resScale);
    const defaultRad = Math.max(1.5, 1.5 * Math.sqrt(resScale));
    const delaySteps =
      sourceConfig.delaySteps != null
        ? Math.max(0, Math.round(sourceConfig.delaySteps))
        : sourceConfig.delaySec
          ? Math.max(0, Math.round(sourceConfig.delaySec / this.dt))
          : 0;
    const src = {
      x: sourceConfig.x,
      y: sourceConfig.y,
      type: sourceConfig.type || 'ricker',
      amplitude: sourceConfig.amplitude ?? 1.8,
      frequency: sourceConfig.frequency ?? 420,
      startStep: this.stepCount,
      delaySteps,
      phaseRad: sourceConfig.phaseRad || 0,
      durationSteps: sourceConfig.durationSteps ?? defaultDur,
      radiusCells: sourceConfig.radiusCells ?? defaultRad,
      peakTimeSec: sourceConfig.peakTimeSec ?? null,
      bypassResAmpScale: Boolean(sourceConfig.bypassResAmpScale),
    };
    this.sources.push(src);
    return src;
  }

  injectPulse(wx, wy, amplitude = 2.6, type = 'ricker', frequency = 460, extra = null) {
    const resScale = this.nx / 240;
    const rad = (extra && extra.radiusCells) ?? Math.max(1.5, 1.45 * Math.sqrt(resScale));
    const delaySec = (extra && extra.delaySec) || 0;
    const delaySteps =
      extra && extra.delaySteps != null
        ? Math.max(0, Math.round(extra.delaySteps))
        : delaySec > 0
          ? Math.max(0, Math.round(delaySec / this.dt))
          : 0;
    const phaseRad = (extra && extra.phaseRad) || 0;

    if (type === 'impulse') {
      if (delaySteps > 0) {
        this.addSource({
          x: wx,
          y: wy,
          type: 'impulse',
          amplitude,
          frequency,
          durationSteps: 1,
          radiusCells: rad,
          delaySteps,
          phaseRad,
          bypassResAmpScale: Boolean(extra && extra.bypassResAmpScale),
        });
      } else {
        const polarity = phaseRad ? Math.cos(phaseRad) : 1;
        this._runSplats([[this.worldToGridX(wx), this.worldToGridY(wy), amplitude * 1.4 * polarity, 1 / (2 * rad * rad)]]);
      }
      return;
    }
    const maxF = 0.45 * (this.c / this.dx);
    const f0 = Math.min(maxF, Math.max(60, frequency));
    const peakTimeSec = (extra && extra.peakTimeSec != null) ? extra.peakTimeSec : null;
    const defaultDur = peakTimeSec != null
      ? Math.ceil((peakTimeSec + 1.35 / f0) / this.dt) + 2
      : Math.max(Math.round((type === 'gaussian' ? 22 : 32) * resScale), Math.ceil((2.45 / f0) / this.dt) + 2);
    this.addSource({
      x: wx,
      y: wy,
      type,
      amplitude,
      frequency: f0,
      durationSteps: (extra && extra.durationSteps) ?? defaultDur,
      radiusCells: rad,
      peakTimeSec,
      delaySteps,
      phaseRad,
      bypassResAmpScale: Boolean(extra && extra.bypassResAmpScale),
    });
  }

  _collectStepSplats() {
    if (this.sources.length === 0) return null;

    const splats = [];
    const remaining = [];
    const maxF = 0.45 * (this.c / this.dx);
    const defaultAmpScale = 240 / this.nx; // Compensate for finer dt when integrating continuous sources

    for (let s = 0; s < this.sources.length; s++) {
      const src = this.sources[s];
      const age = this.stepCount - (src.startStep + (src.delaySteps || 0));
      if (age < 0) {
        remaining.push(src);
        continue;
      }
      if (age >= src.durationSteps) continue;

      const ampScale = src.bypassResAmpScale ? 1.0 : defaultAmpScale;
      let val = 0;
      const t = age * this.dt;
      const phaseRad = src.phaseRad || 0;

      if (src.type === 'gaussian') {
        const t0 = src.peakTimeSec != null ? src.peakTimeSec : src.durationSteps * 0.42 * this.dt;
        const sigma = src.durationSteps * 0.14 * this.dt;
        const u = (t - t0) / sigma;
        const polarity = phaseRad ? Math.cos(phaseRad) : 1;
        val = src.amplitude * ampScale * polarity * Math.exp(-0.5 * u * u);
      } else if (src.type === 'ricker') {
        const f0 = Math.min(maxF, Math.max(60, src.frequency));
        const t0 = src.peakTimeSec != null ? src.peakTimeSec : 1.15 / f0;
        const a = Math.PI * f0 * (t - t0);
        const a2 = a * a;
        if (phaseRad) {
          const even = 1 - 2 * a2;
          const odd = -2.33164398 * a;
          val = src.amplitude * ampScale * (Math.cos(phaseRad) * even + Math.sin(phaseRad) * odd) * Math.exp(-a2);
        } else {
          val = src.amplitude * ampScale * (1 - 2 * a2) * Math.exp(-a2);
        }
        if (t > t0 + 1.25 / f0) continue;
      } else if (src.type === 'sine') {
        const ramp = Math.min(1, age / Math.round(18 * (this.nx / 240)));
        const f0 = Math.min(maxF, Math.max(12, src.frequency));
        val = src.amplitude * 0.42 * ampScale * ramp * Math.sin(2 * Math.PI * f0 * t + phaseRad);
      } else {
        const polarity = phaseRad ? Math.cos(phaseRad) : 1;
        val = age === 0 ? src.amplitude * 1.4 * polarity : 0;
      }

      if (Math.abs(val) > 1e-6) {
        const invTwoSigma2 = 1 / (2 * src.radiusCells * src.radiusCells);
        splats.push([this.worldToGridX(src.x), this.worldToGridY(src.y), val, invTwoSigma2]);
      }
      remaining.push(src);
    }

    this.sources = remaining;
    return splats.length > 0 ? splats : null;
  }

  _runSplats(splats) {
    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost || !splats || splats.length === 0) {
      return;
    }
    const { gl, programs, vao } = this._sharedGL;
    const buf = this._splatBuf;

    for (let offset = 0; offset < splats.length; offset += WEBGL2_MAX_SPLATS) {
      const count = Math.min(WEBGL2_MAX_SPLATS, splats.length - offset);
      buf.fill(0);
      for (let i = 0; i < count; i++) {
        const sp = splats[offset + i];
        buf[i * 4] = sp[0];
        buf[i * 4 + 1] = sp[1];
        buf[i * 4 + 2] = sp[2];
        buf[i * 4 + 3] = sp[3];
      }

      const writeIdx = 1 - this._readIdx;
      gl.viewport(0, 0, this.nx, this.ny);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._stateFbo[writeIdx]);
      gl.useProgram(programs.splat.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._stateTex[this._readIdx]);
      gl.uniform1i(programs.splat.uniforms.uState, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this._boundaryTex);
      gl.uniform1i(programs.splat.uniforms.uBoundary, 1);

      gl.uniform2i(programs.splat.uniforms.uGridSize, this.nx, this.ny);
      gl.uniform1i(programs.splat.uniforms.uSplatCount, count);
      gl.uniform4fv(programs.splat.uniforms.uSplats, buf);

      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      this._readIdx = writeIdx;
    }
  }

  step(numSteps = 1) {
    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) return;

    const { gl, programs, vao } = this._sharedGL;
    const stepProg = programs.step;

    gl.viewport(0, 0, this.nx, this.ny);
    gl.bindVertexArray(vao);

    for (let iter = 0; iter < numSteps; iter++) {
      const splats = this._collectStepSplats();
      if (splats) {
        this._runSplats(splats);
        gl.viewport(0, 0, this.nx, this.ny);
        gl.bindVertexArray(vao);
      }

      const writeIdx = 1 - this._readIdx;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._stateFbo[writeIdx]);
      gl.useProgram(stepProg.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._stateTex[this._readIdx]);
      gl.uniform1i(stepProg.uniforms.uState, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this._boundaryTex);
      gl.uniform1i(stepProg.uniforms.uBoundary, 1);

      gl.uniform2i(stepProg.uniforms.uGridSize, this.nx, this.ny);
      gl.uniform1f(stepProg.uniforms.uCfl2, this.cfl2);
      gl.uniform1f(stepProg.uniforms.uAirDamping, this.airDamping);
      gl.uniform1f(stepProg.uniforms.uEnergyDecay, this.energyDecay);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      this._readIdx = writeIdx;
      this.stepCount++;
      this.time += this.dt;
    }

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /**
   * Read instantaneous acoustic pressure at world coordinate (wx, wy) from GPU FBO.
   */
  samplePressure(wx, wy) {
    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) {
      return this._lastSampledPressure;
    }

    const gx = Math.max(1, Math.min(this.nx - 2, Math.floor(this.worldToGridX(wx))));
    const gy = Math.max(1, Math.min(this.ny - 2, Math.floor(this.worldToGridY(wy))));
    if (this.solidMask[gy * this.nx + gx]) return 0;

    const { gl, format } = this._sharedGL;
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._stateFbo[this._readIdx]);
      if (format === 'RGBA32F') {
        gl.readPixels(gx, gy, 1, 1, gl.RGBA, gl.FLOAT, this._pixelFloatBuf);
        const val = this._pixelFloatBuf[0];
        this._lastSampledPressure = Number.isFinite(val) ? val : 0;
      } else {
        const readType = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE);
        if (readType === gl.FLOAT) {
          gl.readPixels(gx, gy, 1, 1, gl.RGBA, gl.FLOAT, this._pixelFloatBuf);
          const val = this._pixelFloatBuf[0];
          this._lastSampledPressure = Number.isFinite(val) ? val : 0;
        } else {
          gl.readPixels(gx, gy, 1, 1, gl.RGBA, gl.HALF_FLOAT, this._pixelHalfBuf);
          const val = decodeFloat16(this._pixelHalfBuf[0]);
          this._lastSampledPressure = Number.isFinite(val) ? val : 0;
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } catch {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    return this._lastSampledPressure;
  }

  /**
   * Render GPU wavefield & caustic energy density onto the shared WebGL2 canvas
   * (supports Split-Screen Untreated vs. Treated A/B in a single shader pass).
   */
  renderVisualization(options = {}) {
    if (!this.isGPU || !this._sharedGL || this._sharedGL.contextLost) return null;

    const { gl, canvas, programs, vao } = this._sharedGL;
    const vis = programs.visualize;
    const outW = Math.min(1024, Math.max(this.nx, Math.round(options.outputWidth || this.nx)));
    const outH = Math.min(640, Math.max(this.ny, Math.round(options.outputHeight || this.ny)));

    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW;
      canvas.height = outH;
    }

    const secondary = options.secondarySolver && options.secondarySolver.isGPU
      ? options.secondarySolver
      : this;
    const splitEnabled = Boolean(options.splitEnabled && options.secondarySolver && options.secondarySolver.isGPU);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, outW, outH);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(vis.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._stateTex[this._readIdx]);
    gl.uniform1i(vis.uniforms.uStatePrimary, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._boundaryTex);
    gl.uniform1i(vis.uniforms.uBoundaryPrimary, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, secondary._stateTex[secondary._readIdx]);
    gl.uniform1i(vis.uniforms.uStateSecondary, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, secondary._boundaryTex);
    gl.uniform1i(vis.uniforms.uBoundarySecondary, 3);

    const resHeatScale = 240 / this.nx;
    gl.uniform2i(vis.uniforms.uGridSize, this.nx, this.ny);
    gl.uniform1i(vis.uniforms.uSplitEnabled, splitEnabled ? 1 : 0);
    gl.uniform1f(vis.uniforms.uSplitRatio, options.splitRatio ?? 0.5);
    gl.uniform1i(vis.uniforms.uShowWave, options.showWave ? 1 : 0);
    gl.uniform1i(vis.uniforms.uShowHeat, options.showHeat ? 1 : 0);
    gl.uniform1f(vis.uniforms.uWaveGain, options.waveGain ?? 1.08);
    gl.uniform1f(vis.uniforms.uHeatGain, options.heatGain ?? (0.22 * resHeatScale));

    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);

    return canvas;
  }

  dispose() {
    if (this._sharedGL && this._sharedGL.gl) {
      const gl = this._sharedGL.gl;
      try {
        if (!gl.isContextLost || !gl.isContextLost()) {
          for (let i = 0; i < 2; i++) {
            if (this._stateFbo[i]) gl.deleteFramebuffer(this._stateFbo[i]);
            if (this._stateTex[i]) gl.deleteTexture(this._stateTex[i]);
          }
          if (this._boundaryTex) gl.deleteTexture(this._boundaryTex);
        }
      } catch {
        // Ignore cleanup errors
      }
    }
    this._stateFbo = [null, null];
    this._stateTex = [null, null];
    this._boundaryTex = null;
    this.isGPU = false;

    if (this._ownsSharedGL && this._sharedGL && this._sharedGL.dispose) {
      this._sharedGL.dispose();
    }
    this._ownsSharedGL = false;
  }
}

/* ── Adaptive Factory with Automatic Zero-Error CPU Fallback ───────────────── */

/**
 * Create a matched pair of primary (Treated) + secondary (Untreated Split A/B) FDTD solvers.
 * Automatically falls back to the 240x150 CPU FDTDSolver if WebGL2 float FBO rendering is
 * unavailable or if preferredMode === 'cpu'.
 */
export function createFDTDSolverPair(options = {}) {
  const preferredMode = options.preferredMode || 'webgl2';
  const worldWidth = options.worldWidth || 24.0;
  const worldHeight = options.worldHeight || 15.0;
  const gpuNx = Math.min(WEBGL2_MAX_NX, options.gpuNx || WEBGL2_DEFAULT_NX);
  const gpuNy = Math.min(WEBGL2_MAX_NY, options.gpuNy || WEBGL2_DEFAULT_NY);
  const cpuNx = options.cpuNx || 240;
  const cpuNy = options.cpuNy || 150;

  let fallbackReason = null;

  if (preferredMode === 'webgl2') {
    const sharedGL = createSharedWebGL2Context({ initialWidth: gpuNx, initialHeight: gpuNy });
    if (sharedGL.supported) {
      const primary = new WebGL2FDTDSolver({
        nx: gpuNx,
        ny: gpuNy,
        worldWidth,
        worldHeight,
        sharedGL,
      });
      const untreated = new WebGL2FDTDSolver({
        nx: gpuNx,
        ny: gpuNy,
        worldWidth,
        worldHeight,
        sharedGL,
      });
      if (primary.isGPU && untreated.isGPU) {
        return {
          mode: 'webgl2',
          gpuSupported: true,
          precision: sharedGL.format,
          fallbackReason: null,
          sharedGL,
          primary,
          untreated,
          dispose() {
            primary.dispose();
            untreated.dispose();
            sharedGL.dispose();
          },
        };
      }
      fallbackReason = primary.fallbackReason || untreated.fallbackReason || 'fbo-init-failed';
      primary.dispose();
      untreated.dispose();
      sharedGL.dispose();
    } else {
      fallbackReason = sharedGL.reason || 'webgl2-unsupported';
    }
  }

  const primary = new FDTDSolver({ nx: cpuNx, ny: cpuNy, worldWidth, worldHeight });
  const untreated = new FDTDSolver({ nx: cpuNx, ny: cpuNy, worldWidth, worldHeight });
  primary.backend = 'cpu';
  untreated.backend = 'cpu';

  // Probe whether GPU is supported when user explicitly selected CPU mode
  const gpuSupported = preferredMode === 'cpu'
    ? detectWebGL2FloatSupport().supported
    : false;

  return {
    mode: 'cpu',
    gpuSupported,
    precision: 'Float32',
    fallbackReason,
    sharedGL: null,
    primary,
    untreated,
    dispose() {},
  };
}
