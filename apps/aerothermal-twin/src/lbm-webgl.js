/**
 * WebGL2 Ping-Pong Float-Texture High-Resolution (256×256) D2Q9 Smagorinsky-LES LBM Solver.
 *
 * Architecture:
 *  - Packs the 9 D2Q9 distribution populations (f0..f8) + macroscopic (rho, uxLat, uyLat)
 *    across 3 ping-pong RGBA32F / RGBA16F textures using WebGL2 Multiple Render Targets (drawBuffers):
 *      Attachment 0 (F0): (f0, f1, f2, f3)
 *      Attachment 1 (F1): (f4, f5, f6, f7)
 *      Attachment 2 (F2): (f8, rho, uxLat, uyLat)
 *  - 1 single GPU pull-streaming + half-way bounce-back + porous canopy drag +
 *    Smagorinsky-LES collision + Zou-He/equilibrium inlet & convective outflow MRT fragment pass per step.
 *  - Dedicated GPU macroscopic + vorticity/curl pass writing (uPhys, vPhys, speed, curl)
 *    to a 256×256 macroscopic texture, plus a GPU downsample pass (256×256 -> 72×56)
 *    for low-latency coupling with the thermal, ABL plume, routing & canyon-slice subsystems.
 *  - Automatic zero-error graceful fallback to CPU LBM whenever WebGL2 float MRT rendering
 *    is unavailable (e.g., headless Node or legacy drivers).
 */

import { CANOPY, CANOPY_PROPS, CELL_SIZE_M, GRID_NX, GRID_NY } from './constants.js';
import { clamp } from './solar.js';

export const LBM_GPU_DEFAULT_RES = 256;
export const LBM_GPU_MRT_ATTACHMENTS = 3;

export const D2Q9_EX = new Int8Array([0, 1, 0, -1, 0, 1, -1, -1, 1]);
export const D2Q9_EY = new Int8Array([0, 0, 1, 0, -1, 1, 1, -1, -1]);
export const D2Q9_OPP = new Uint8Array([0, 3, 4, 1, 2, 7, 8, 5, 6]);
export const D2Q9_W = new Float32Array([
  4 / 9,
  1 / 9, 1 / 9, 1 / 9, 1 / 9,
  1 / 36, 1 / 36, 1 / 36, 1 / 36,
]);

export const LBM_GPU_CONSTANTS = Object.freeze({
  TAU_0: 0.57,
  SMAG_CS: 0.15,
  MAX_U_LAT: 0.19,
  LAT_PER_MS: 0.0088,
  PACK_MAX_VEL_MS: 24.0,
  PACK_MAX_SPEED_MS: 24.0,
  PACK_MAX_VORT_INV_S: 2.0,
});

/**
 * Pure reference D2Q9 equilibrium distribution calculator (matches GLSL shader bit-for-bit in float32).
 */
export function computeD2Q9Equilibrium(rho, ux, uy, out = new Float32Array(9)) {
  const u2 = ux * ux + uy * uy;
  for (let k = 0; k < 9; k++) {
    const eu = D2Q9_EX[k] * ux + D2Q9_EY[k] * uy;
    out[k] = D2Q9_W[k] * rho * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
  }
  return out;
}

/**
 * Upsample the urban district geometry & porous canopy layers (srcNx × srcNy)
 * onto a high-resolution dstW × dstH (default 256×256) RGBA8 texture mask:
 *   R: solid building obstacle flag (255 = solid, 0 = fluid)
 *   G: porous canopy drag coefficient [0..255] mapped from CANOPY_PROPS[c].windDrag
 *   B: normalized building height [0..255] (0..140m)
 *   A: 255
 *
 * Uses crisp cell-center nearest sampling so rectangular architectural footprints,
 * sharp building corners, and district solid fraction are strictly preserved.
 */
export function packUrbanMaskRGBA8(
  buildingHeight,
  canopyType,
  srcNx = GRID_NX,
  srcNy = GRID_NY,
  dstW = LBM_GPU_DEFAULT_RES,
  dstH = LBM_GPU_DEFAULT_RES,
  outBuffer = null
) {
  const total = dstW * dstH;
  const data = outBuffer && outBuffer.length === total * 4 ? outBuffer : new Uint8Array(total * 4);

  let srcSolidCount = 0;
  const srcTotal = srcNx * srcNy;
  for (let i = 0; i < srcTotal; i++) {
    if (buildingHeight[i] > 0) srcSolidCount++;
  }

  let solidCount = 0;
  let canopyCount = 0;

  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcNy - 1, Math.floor(((y + 0.5) / dstH) * srcNy));
    const srcRow = sy * srcNx;
    const dstRow = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcNx - 1, Math.floor(((x + 0.5) / dstW) * srcNx));
      const sIdx = srcRow + sx;
      const off = (dstRow + x) * 4;

      const h = buildingHeight[sIdx];
      const isSolid = h > 0;
      if (isSolid) {
        solidCount++;
        data[off] = 255;
        data[off + 1] = 0;
        data[off + 2] = Math.round(clamp(h / 140.0, 0, 1) * 255);
        data[off + 3] = 255;
      } else {
        const cType = canopyType ? canopyType[sIdx] : CANOPY.NONE;
        const cProps = CANOPY_PROPS[cType] || CANOPY_PROPS[CANOPY.NONE];
        const dragByte = Math.round(clamp(cProps.windDrag, 0, 1) * 255);
        if (dragByte > 0) canopyCount++;
        data[off] = 0;
        data[off + 1] = dragByte;
        data[off + 2] = 0;
        data[off + 3] = 255;
      }
    }
  }

  return {
    data,
    width: dstW,
    height: dstH,
    solidCount,
    solidFraction: total > 0 ? solidCount / total : 0,
    srcSolidCount,
    srcSolidFraction: srcTotal > 0 ? srcSolidCount / srcTotal : 0,
    canopyCount,
  };
}

// ============================================================================
// GLSL ES 3.00 SHADER SOURCES (Single-Pass D2Q9 MRT + Macroscopic + Downsample)
// ============================================================================

const LBM_QUAD_VERTEX_SHADER = `#version 300 es
precision highp float;

void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const LBM_INIT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uTexMask;
uniform vec2 uInletVel;

layout(location = 0) out vec4 outF0;
layout(location = 1) out vec4 outF1;
layout(location = 2) out vec4 outF2;

const float W0 = 4.0 / 9.0;
const float WA = 1.0 / 9.0;
const float WD = 1.0 / 36.0;

float feq(float w, float rho, float eu, float u2) {
  return w * rho * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 mask = texelFetch(uTexMask, p, 0);
  bool solid = mask.r > 0.5;

  vec2 u = solid ? vec2(0.0) : uInletVel;
  float u2 = dot(u, u);
  float rho = 1.0;

  float f0 = feq(W0, rho, 0.0, u2);
  float f1 = feq(WA, rho,  u.x, u2);
  float f2 = feq(WA, rho,  u.y, u2);
  float f3 = feq(WA, rho, -u.x, u2);
  float f4 = feq(WA, rho, -u.y, u2);
  float f5 = feq(WD, rho,  u.x + u.y, u2);
  float f6 = feq(WD, rho, -u.x + u.y, u2);
  float f7 = feq(WD, rho, -u.x - u.y, u2);
  float f8 = feq(WD, rho,  u.x - u.y, u2);

  outF0 = vec4(f0, f1, f2, f3);
  outF1 = vec4(f4, f5, f6, f7);
  outF2 = vec4(f8, rho, u.x, u.y);
}
`;

const LBM_STEP_MRT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uTexF0;
uniform sampler2D uTexF1;
uniform sampler2D uTexF2;
uniform sampler2D uTexMask;
uniform ivec2 uGridSize;
uniform vec2 uInletVel;
uniform vec2 uWindDir;
uniform float uTau0;
uniform float uSmagCs;
uniform float uMaxULat;

layout(location = 0) out vec4 outF0;
layout(location = 1) out vec4 outF1;
layout(location = 2) out vec4 outF2;

const float W0 = 4.0 / 9.0;
const float WA = 1.0 / 9.0;
const float WD = 1.0 / 36.0;
const float SQRT2 = 1.41421356237;

float feq(float w, float rho, float eu, float u2) {
  return w * rho * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
}

bool isSolidCell(ivec2 coord) {
  ivec2 c = clamp(coord, ivec2(0), uGridSize - ivec2(1));
  return texelFetch(uTexMask, c, 0).r > 0.5;
}

float sanitizePop(float v, float fallbackW) {
  return (isnan(v) || isinf(v) || v < 0.0) ? fallbackW : v;
}

void writeEquilibrium(float rho, vec2 u) {
  float u2 = dot(u, u);
  outF0 = vec4(
    feq(W0, rho, 0.0, u2),
    feq(WA, rho,  u.x, u2),
    feq(WA, rho,  u.y, u2),
    feq(WA, rho, -u.x, u2)
  );
  outF1 = vec4(
    feq(WA, rho, -u.y, u2),
    feq(WD, rho,  u.x + u.y, u2),
    feq(WD, rho, -u.x + u.y, u2),
    feq(WD, rho, -u.x - u.y, u2)
  );
  outF2 = vec4(
    feq(WD, rho,  u.x - u.y, u2),
    rho,
    u.x,
    u.y
  );
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 maxCoord = uGridSize - ivec2(1);
  vec4 mask = texelFetch(uTexMask, p, 0);

  // 1. Solid building interior: strict no-slip zero velocity
  if (mask.r > 0.5) {
    writeEquilibrium(1.0, vec2(0.0));
    return;
  }

  // 2. Perimeter inflow (Zou-He / equilibrium velocity) & open convective outflow boundaries
  bool atLeft   = (p.x == 0);
  bool atRight  = (p.x == maxCoord.x);
  bool atTop    = (p.y == 0);
  bool atBottom = (p.y == maxCoord.y);

  if (atLeft || atRight || atTop || atBottom) {
    bool leftIn   = uWindDir.x > 0.05;
    bool rightIn  = uWindDir.x < -0.05;
    bool topIn    = uWindDir.y > 0.05;
    bool bottomIn = uWindDir.y < -0.05;

    bool isInlet = (atLeft && leftIn) || (atRight && rightIn) || (atTop && topIn) || (atBottom && bottomIn);
    bool isCorner = (atLeft || atRight) && (atTop || atBottom);

    if (isInlet) {
      vec2 uIn = uInletVel;
      float uIn2 = dot(uIn, uIn);
      float eq0 = feq(W0, 1.0, 0.0, uIn2);
      float eq1 = feq(WA, 1.0,  uIn.x, uIn2);
      float eq2 = feq(WA, 1.0,  uIn.y, uIn2);
      float eq3 = feq(WA, 1.0, -uIn.x, uIn2);
      float eq4 = feq(WA, 1.0, -uIn.y, uIn2);
      float eq5 = feq(WD, 1.0,  uIn.x + uIn.y, uIn2);
      float eq6 = feq(WD, 1.0, -uIn.x + uIn.y, uIn2);
      float eq7 = feq(WD, 1.0, -uIn.x - uIn.y, uIn2);
      float eq8 = feq(WD, 1.0,  uIn.x - uIn.y, uIn2);

      if (isCorner) {
        outF0 = vec4(eq0, eq1, eq2, eq3);
        outF1 = vec4(eq4, eq5, eq6, eq7);
        outF2 = vec4(eq8, 1.0, uIn.x, uIn.y);
        return;
      }

      // Zou-He velocity boundary with gentle regularized equilibrium damping for oblique 360° stability
      vec4 self0 = texelFetch(uTexF0, p, 0);
      vec4 self1 = texelFetch(uTexF1, p, 0);
      vec4 self2 = texelFetch(uTexF2, p, 0);

      float f0 = sanitizePop(self0.x, W0);
      float f1 = eq1;
      float f2 = eq2;
      float f3 = eq3;
      float f4 = eq4;
      float f5 = eq5;
      float f6 = eq6;
      float f7 = eq7;
      float f8 = eq8;
      float rhoB = 1.0;

      if (atLeft && leftIn && !isSolidCell(p + ivec2(1, 0))) {
        f2 = sanitizePop(texelFetch(uTexF0, p + ivec2(0, -1), 0).z, WA);
        f4 = sanitizePop(texelFetch(uTexF1, p + ivec2(0,  1), 0).x, WA);
        f3 = sanitizePop(texelFetch(uTexF0, p + ivec2(1,  0), 0).w, WA);
        f6 = sanitizePop(texelFetch(uTexF1, p + ivec2(1, -1), 0).z, WD);
        f7 = sanitizePop(texelFetch(uTexF1, p + ivec2(1,  1), 0).w, WD);
        rhoB = clamp((f0 + f2 + f4 + 2.0 * (f3 + f6 + f7)) / max(0.5, 1.0 - uIn.x), 0.88, 1.12);
        f1 = f3 + (2.0 / 3.0) * rhoB * uIn.x;
        f5 = f7 - 0.5 * (f2 - f4) + (1.0 / 6.0) * rhoB * uIn.x + 0.5 * rhoB * uIn.y;
        f8 = f6 + 0.5 * (f2 - f4) + (1.0 / 6.0) * rhoB * uIn.x - 0.5 * rhoB * uIn.y;
      } else if (atRight && rightIn && !isSolidCell(p + ivec2(-1, 0))) {
        f2 = sanitizePop(texelFetch(uTexF0, p + ivec2( 0, -1), 0).z, WA);
        f4 = sanitizePop(texelFetch(uTexF1, p + ivec2( 0,  1), 0).x, WA);
        f1 = sanitizePop(texelFetch(uTexF0, p + ivec2(-1,  0), 0).y, WA);
        f5 = sanitizePop(texelFetch(uTexF1, p + ivec2(-1, -1), 0).y, WD);
        f8 = sanitizePop(texelFetch(uTexF2, p + ivec2(-1,  1), 0).x, WD);
        rhoB = clamp((f0 + f2 + f4 + 2.0 * (f1 + f5 + f8)) / max(0.5, 1.0 + uIn.x), 0.88, 1.12);
        f3 = f1 - (2.0 / 3.0) * rhoB * uIn.x;
        f7 = f5 + 0.5 * (f2 - f4) - (1.0 / 6.0) * rhoB * uIn.x - 0.5 * rhoB * uIn.y;
        f6 = f8 - 0.5 * (f2 - f4) - (1.0 / 6.0) * rhoB * uIn.x + 0.5 * rhoB * uIn.y;
      } else if (atTop && topIn && !isSolidCell(p + ivec2(0, 1))) {
        f1 = sanitizePop(texelFetch(uTexF0, p + ivec2(-1, 0), 0).y, WA);
        f3 = sanitizePop(texelFetch(uTexF0, p + ivec2( 1, 0), 0).w, WA);
        f4 = sanitizePop(texelFetch(uTexF1, p + ivec2( 0, 1), 0).x, WA);
        f7 = sanitizePop(texelFetch(uTexF1, p + ivec2( 1, 1), 0).w, WD);
        f8 = sanitizePop(texelFetch(uTexF2, p + ivec2(-1, 1), 0).x, WD);
        rhoB = clamp((f0 + f1 + f3 + 2.0 * (f4 + f7 + f8)) / max(0.5, 1.0 - uIn.y), 0.88, 1.12);
        f2 = f4 + (2.0 / 3.0) * rhoB * uIn.y;
        f5 = f7 - 0.5 * (f1 - f3) + (1.0 / 6.0) * rhoB * uIn.y + 0.5 * rhoB * uIn.x;
        f6 = f8 + 0.5 * (f1 - f3) + (1.0 / 6.0) * rhoB * uIn.y - 0.5 * rhoB * uIn.x;
      } else if (atBottom && bottomIn && !isSolidCell(p + ivec2(0, -1))) {
        f1 = sanitizePop(texelFetch(uTexF0, p + ivec2(-1,  0), 0).y, WA);
        f3 = sanitizePop(texelFetch(uTexF0, p + ivec2( 1,  0), 0).w, WA);
        f2 = sanitizePop(texelFetch(uTexF0, p + ivec2( 0, -1), 0).z, WA);
        f5 = sanitizePop(texelFetch(uTexF1, p + ivec2(-1, -1), 0).y, WD);
        f6 = sanitizePop(texelFetch(uTexF1, p + ivec2( 1, -1), 0).z, WD);
        rhoB = clamp((f0 + f1 + f3 + 2.0 * (f2 + f5 + f6)) / max(0.5, 1.0 + uIn.y), 0.88, 1.12);
        f4 = f2 - (2.0 / 3.0) * rhoB * uIn.y;
        f7 = f5 + 0.5 * (f1 - f3) - (1.0 / 6.0) * rhoB * uIn.y - 0.5 * rhoB * uIn.x;
        f8 = f6 - 0.5 * (f1 - f3) - (1.0 / 6.0) * rhoB * uIn.y + 0.5 * rhoB * uIn.x;
      }

      // Blend Zou-He with equilibrium (0.30) to absorb oblique boundary reflections cleanly
      const float blendEq = 0.30;
      outF0 = vec4(mix(f0, eq0, blendEq), mix(f1, eq1, blendEq), mix(f2, eq2, blendEq), mix(f3, eq3, blendEq));
      outF1 = vec4(mix(f4, eq4, blendEq), mix(f5, eq5, blendEq), mix(f6, eq6, blendEq), mix(f7, eq7, blendEq));
      outF2 = vec4(mix(f8, eq8, blendEq), mix(rhoB, 1.0, blendEq), uIn.x, uIn.y);
      return;
    }

    // Open convective outflow: zero-gradient interior pull with gentle density anchor toward rho = 1.0
    ivec2 pInt = p;
    if (atLeft) pInt.x = 1;
    else if (atRight) pInt.x = maxCoord.x - 1;
    if (atTop) pInt.y = 1;
    else if (atBottom) pInt.y = maxCoord.y - 1;

    if (isSolidCell(pInt)) {
      writeEquilibrium(1.0, uInletVel);
      return;
    }

    vec4 int0 = texelFetch(uTexF0, pInt, 0);
    vec4 int1 = texelFetch(uTexF1, pInt, 0);
    vec4 int2 = texelFetch(uTexF2, pInt, 0);

    float i0 = sanitizePop(int0.x, W0);
    float i1 = sanitizePop(int0.y, WA);
    float i2 = sanitizePop(int0.z, WA);
    float i3 = sanitizePop(int0.w, WA);
    float i4 = sanitizePop(int1.x, WA);
    float i5 = sanitizePop(int1.y, WD);
    float i6 = sanitizePop(int1.z, WD);
    float i7 = sanitizePop(int1.w, WD);
    float i8 = sanitizePop(int2.x, WD);

    float rInt = clamp(i0 + i1 + i2 + i3 + i4 + i5 + i6 + i7 + i8, 0.85, 1.15);
    vec2 uInt = vec2(
      (i1 - i3 + i5 - i6 - i7 + i8) / rInt,
      (i2 - i4 + i5 + i6 - i7 - i8) / rInt
    );
    float uIntMag = length(uInt);
    if (uIntMag > uMaxULat) {
      uInt *= (uMaxULat / uIntMag);
    }
    float rTarget = mix(rInt, 1.0, 0.12);
    float uInt2 = dot(uInt, uInt);

    outF0 = mix(
      vec4(i0, i1, i2, i3),
      vec4(feq(W0, rTarget, 0.0, uInt2), feq(WA, rTarget, uInt.x, uInt2), feq(WA, rTarget, uInt.y, uInt2), feq(WA, rTarget, -uInt.x, uInt2)),
      0.28
    );
    outF1 = mix(
      vec4(i4, i5, i6, i7),
      vec4(feq(WA, rTarget, -uInt.y, uInt2), feq(WD, rTarget, uInt.x + uInt.y, uInt2), feq(WD, rTarget, -uInt.x + uInt.y, uInt2), feq(WD, rTarget, -uInt.x - uInt.y, uInt2)),
      0.28
    );
    outF2 = vec4(
      mix(i8, feq(WD, rTarget, uInt.x - uInt.y, uInt2), 0.28),
      rTarget,
      uInt.x,
      uInt.y
    );
    return;
  }

  // 3. Interior fluid cell: Pull-Scheme Streaming + Exact Half-Way Bounce-Back on solid buildings
  vec4 self0 = texelFetch(uTexF0, p, 0);
  vec4 self1 = texelFetch(uTexF1, p, 0);
  vec4 self2 = texelFetch(uTexF2, p, 0);

  float f0 = sanitizePop(self0.x, W0);

  ivec2 q1 = p + ivec2(-1,  0);
  float f1 = isSolidCell(q1) ? sanitizePop(self0.w, WA) : sanitizePop(texelFetch(uTexF0, q1, 0).y, WA);

  ivec2 q2 = p + ivec2( 0, -1);
  float f2 = isSolidCell(q2) ? sanitizePop(self1.x, WA) : sanitizePop(texelFetch(uTexF0, q2, 0).z, WA);

  ivec2 q3 = p + ivec2( 1,  0);
  float f3 = isSolidCell(q3) ? sanitizePop(self0.y, WA) : sanitizePop(texelFetch(uTexF0, q3, 0).w, WA);

  ivec2 q4 = p + ivec2( 0,  1);
  float f4 = isSolidCell(q4) ? sanitizePop(self0.z, WA) : sanitizePop(texelFetch(uTexF1, q4, 0).x, WA);

  ivec2 q5 = p + ivec2(-1, -1);
  float f5 = isSolidCell(q5) ? sanitizePop(self1.w, WD) : sanitizePop(texelFetch(uTexF1, q5, 0).y, WD);

  ivec2 q6 = p + ivec2( 1, -1);
  float f6 = isSolidCell(q6) ? sanitizePop(self2.x, WD) : sanitizePop(texelFetch(uTexF1, q6, 0).z, WD);

  ivec2 q7 = p + ivec2( 1,  1);
  float f7 = isSolidCell(q7) ? sanitizePop(self1.y, WD) : sanitizePop(texelFetch(uTexF1, q7, 0).w, WD);

  ivec2 q8 = p + ivec2(-1,  1);
  float f8 = isSolidCell(q8) ? sanitizePop(self1.z, WD) : sanitizePop(texelFetch(uTexF2, q8, 0).x, WD);

  // 4. Macroscopic density & momentum
  float rho = clamp(f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8, 0.78, 1.25);
  vec2 u = vec2(
    (f1 - f3 + f5 - f6 - f7 + f8) / rho,
    (f2 - f4 + f5 + f6 - f7 - f8) / rho
  );

  float uMag = length(u);
  if (uMag > uMaxULat) {
    u *= (uMaxULat / uMag);
  }

  // 5. Permeable porous tree canopy / shade-sail drag
  float drag = mask.g;
  vec2 uEq = u * (1.0 - drag);
  float u2 = dot(uEq, uEq);

  // 6. Equilibrium populations & non-equilibrium momentum flux tensor Pi^(1)
  float eq0 = feq(W0, rho, 0.0, u2);
  float eq1 = feq(WA, rho,  uEq.x, u2);
  float eq2 = feq(WA, rho,  uEq.y, u2);
  float eq3 = feq(WA, rho, -uEq.x, u2);
  float eq4 = feq(WA, rho, -uEq.y, u2);
  float eq5 = feq(WD, rho,  uEq.x + uEq.y, u2);
  float eq6 = feq(WD, rho, -uEq.x + uEq.y, u2);
  float eq7 = feq(WD, rho, -uEq.x - uEq.y, u2);
  float eq8 = feq(WD, rho,  uEq.x - uEq.y, u2);

  float n1 = f1 - eq1;
  float n2 = f2 - eq2;
  float n3 = f3 - eq3;
  float n4 = f4 - eq4;
  float n5 = f5 - eq5;
  float n6 = f6 - eq6;
  float n7 = f7 - eq7;
  float n8 = f8 - eq8;

  float pxx = n1 + n3 + n5 + n6 + n7 + n8;
  float pyy = n2 + n4 + n5 + n6 + n7 + n8;
  float pxy = n5 - n6 + n7 - n8;

  // 7. Smagorinsky-LES subgrid eddy viscosity relaxation
  float qMag = sqrt(2.0 * (pxx * pxx + 2.0 * pxy * pxy + pyy * pyy));
  float tauEff = 0.5 * (uTau0 + sqrt(uTau0 * uTau0 + 18.0 * SQRT2 * uSmagCs * uSmagCs * qMag / rho));
  float omega = 1.0 / clamp(tauEff, uTau0, 2.5);

  // 8. Post-collision MRT output across all 3 ping-pong attachments
  outF0 = vec4(
    f0 - omega * (f0 - eq0),
    f1 - omega * n1,
    f2 - omega * n2,
    f3 - omega * n3
  );
  outF1 = vec4(
    f4 - omega * n4,
    f5 - omega * n5,
    f6 - omega * n6,
    f7 - omega * n7
  );
  outF2 = vec4(
    f8 - omega * n8,
    rho,
    uEq.x,
    uEq.y
  );
}
`;

const LBM_MACRO_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uTexF2;
uniform sampler2D uTexMask;
uniform ivec2 uGridSize;
uniform float uMsPerLat;
uniform vec2 uCellSizeM;
uniform int uPackRGBA8;

layout(location = 0) out vec4 outMacro;

const float PACK_MAX_VEL = 24.0;
const float PACK_MAX_SPEED = 24.0;
const float PACK_MAX_VORT = 2.0;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 maxCoord = uGridSize - ivec2(1);
  bool solid = texelFetch(uTexMask, p, 0).r > 0.5;

  float uPhys = 0.0;
  float vPhys = 0.0;
  float speed = 0.0;
  float vort = 0.0;

  if (!solid) {
    vec4 f2Self = texelFetch(uTexF2, p, 0);
    uPhys = f2Self.z * uMsPerLat;
    vPhys = f2Self.w * uMsPerLat;
    speed = length(vec2(uPhys, vPhys));

    if (p.x > 0 && p.x < maxCoord.x && p.y > 0 && p.y < maxCoord.y) {
      float vRight = texelFetch(uTexF2, p + ivec2( 1,  0), 0).w * uMsPerLat;
      float vLeft  = texelFetch(uTexF2, p + ivec2(-1,  0), 0).w * uMsPerLat;
      float uDown  = texelFetch(uTexF2, p + ivec2( 0,  1), 0).z * uMsPerLat;
      float uUp    = texelFetch(uTexF2, p + ivec2( 0, -1), 0).z * uMsPerLat;
      float dvdx = (vRight - vLeft) / (2.0 * uCellSizeM.x);
      float dudy = (uDown - uUp) / (2.0 * uCellSizeM.y);
      vort = dvdx - dudy;
    }
  }

  if (uPackRGBA8 != 0) {
    outMacro = vec4(
      clamp(uPhys / PACK_MAX_VEL * 0.5 + 0.5, 0.0, 1.0),
      clamp(vPhys / PACK_MAX_VEL * 0.5 + 0.5, 0.0, 1.0),
      clamp(speed / PACK_MAX_SPEED, 0.0, 1.0),
      clamp(vort / PACK_MAX_VORT * 0.5 + 0.5, 0.0, 1.0)
    );
  } else {
    outMacro = vec4(uPhys, vPhys, speed, vort);
  }
}
`;

const LBM_DOWNSAMPLE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uTexMacro;
uniform sampler2D uTexMask;
uniform ivec2 uHiResSize;
uniform ivec2 uCoarseSize;
uniform int uPackRGBA8;

layout(location = 0) out vec4 outCoarse;

const float PACK_MAX_VEL = 24.0;
const float PACK_MAX_SPEED = 24.0;
const float PACK_MAX_VORT = 2.0;

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 span = vec2(uHiResSize) / vec2(uCoarseSize);
  vec2 base = vec2(c) * span;

  vec4 sum = vec4(0.0);
  float count = 0.0;

  // 3x3 sub-cell quadrature over the high-resolution LBM footprint of coarse cell c
  for (int oy = 0; oy < 3; oy++) {
    for (int ox = 0; ox < 3; ox++) {
      vec2 frac = (vec2(float(ox), float(oy)) + vec2(0.5)) / 3.0;
      ivec2 hi = clamp(ivec2(floor(base + frac * span)), ivec2(0), uHiResSize - ivec2(1));
      if (texelFetch(uTexMask, hi, 0).r <= 0.5) {
        sum += texelFetch(uTexMacro, hi, 0);
        count += 1.0;
      }
    }
  }

  vec4 avg = count > 0.5 ? (sum / count) : vec4(0.0);
  if (uPackRGBA8 != 0) {
    outCoarse = vec4(
      clamp(avg.x / PACK_MAX_VEL * 0.5 + 0.5, 0.0, 1.0),
      clamp(avg.y / PACK_MAX_VEL * 0.5 + 0.5, 0.0, 1.0),
      clamp(avg.z / PACK_MAX_SPEED, 0.0, 1.0),
      clamp(avg.w / PACK_MAX_VORT * 0.5 + 0.5, 0.0, 1.0)
    );
  } else {
    outCoarse = avg;
  }
}
`;

export const LBM_SHADERS = Object.freeze({
  vertex: LBM_QUAD_VERTEX_SHADER,
  init: LBM_INIT_FRAGMENT_SHADER,
  step: LBM_STEP_MRT_FRAGMENT_SHADER,
  macroscopic: LBM_MACRO_FRAGMENT_SHADER,
  downsample: LBM_DOWNSAMPLE_FRAGMENT_SHADER,
});

export const LBM_UNIFORM_CONTRACTS = Object.freeze({
  init: {
    uniforms: ['uTexMask', 'uInletVel'],
    samplers: ['uTexMask'],
    outputs: ['outF0', 'outF1', 'outF2'],
  },
  step: {
    uniforms: [
      'uTexF0',
      'uTexF1',
      'uTexF2',
      'uTexMask',
      'uGridSize',
      'uInletVel',
      'uWindDir',
      'uTau0',
      'uSmagCs',
      'uMaxULat',
    ],
    samplers: ['uTexF0', 'uTexF1', 'uTexF2', 'uTexMask'],
    outputs: ['outF0', 'outF1', 'outF2'],
  },
  macroscopic: {
    uniforms: ['uTexF2', 'uTexMask', 'uGridSize', 'uMsPerLat', 'uCellSizeM', 'uPackRGBA8'],
    samplers: ['uTexF2', 'uTexMask'],
    outputs: ['outMacro'],
  },
  downsample: {
    uniforms: ['uTexMacro', 'uTexMask', 'uHiResSize', 'uCoarseSize', 'uPackRGBA8'],
    samplers: ['uTexMacro', 'uTexMask'],
    outputs: ['outCoarse'],
  },
});

/**
 * Deterministic structural validator for the GLSL ES 3.00 shader suite & uniform/MRT contracts.
 * Runs cleanly in Node tests without requiring a live GPU driver.
 */
export function validateLbmShaderSources(shaders = LBM_SHADERS, contracts = LBM_UNIFORM_CONTRACTS) {
  const errors = [];
  for (const [name, src] of Object.entries(shaders)) {
    if (typeof src !== 'string' || !src.startsWith('#version 300 es')) {
      errors.push(`${name}: missing leading '#version 300 es' directive`);
    }
    if (!/\bvoid\s+main\s*\(\s*\)/.test(src)) {
      errors.push(`${name}: missing void main() entry point`);
    }
    if (name !== 'vertex' && !/precision\s+highp\s+float\s*;/.test(src)) {
      errors.push(`${name}: missing 'precision highp float;'`);
    }
    const contract = contracts[name];
    if (contract) {
      for (const u of contract.uniforms) {
        const re = new RegExp(`\\buniform\\s+\\w+\\s+${u}\\s*;`);
        if (!re.test(src)) {
          errors.push(`${name}: missing uniform declaration '${u}'`);
        }
      }
      for (let loc = 0; loc < contract.outputs.length; loc++) {
        const outName = contract.outputs[loc];
        const re = new RegExp(`layout\\s*\\(\\s*location\\s*=\\s*${loc}\\s*\\)\\s*out\\s+vec4\\s+${outName}\\s*;`);
        if (!re.test(src)) {
          errors.push(`${name}: missing MRT output 'layout(location = ${loc}) out vec4 ${outName};'`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Probe WebGL2 + Float MRT render-target capability with zero console errors or throws.
 */
export function probeWebGL2LbmSupport(existingGl = null) {
  const unsupported = (reason) => ({
    supported: false,
    reason,
    floatFormat: null,
    floatInternalFormat: null,
    floatType: null,
    canReadFloat: false,
    maxDrawBuffers: 0,
    maxColorAttachments: 0,
    rendererName: 'none',
    isSoftwareRenderer: false,
  });

  let gl = existingGl;
  let ownedCanvas = null;

  if (!gl) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return unsupported('No DOM / WebGL2 context available in headless environment');
    }
    try {
      ownedCanvas = document.createElement('canvas');
      ownedCanvas.width = 4;
      ownedCanvas.height = 4;
      gl = ownedCanvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      return unsupported(`WebGL2 creation failed: ${err && err.message ? err.message : 'unknown'}`);
    }
  }

  if (!gl) {
    return unsupported('WebGL2 context unavailable');
  }

  const maxDrawBuffers = gl.getParameter(gl.MAX_DRAW_BUFFERS) || 0;
  const maxColorAttachments = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) || 0;
  if (maxDrawBuffers < LBM_GPU_MRT_ATTACHMENTS || maxColorAttachments < LBM_GPU_MRT_ATTACHMENTS) {
    return unsupported(
      `Insufficient WebGL2 MRT attachments (${maxDrawBuffers}/${maxColorAttachments}, need ${LBM_GPU_MRT_ATTACHMENTS})`
    );
  }

  const extFloat = gl.getExtension('EXT_color_buffer_float');
  const extHalf = gl.getExtension('EXT_color_buffer_half_float');
  if (!extFloat && !extHalf) {
    return unsupported('Neither EXT_color_buffer_float nor EXT_color_buffer_half_float is supported');
  }

  // Detect GPU / software renderer name safely
  let rendererName = 'WebGL2 GPU';
  try {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      rendererName = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || rendererName);
    } else {
      rendererName = String(gl.getParameter(gl.RENDERER) || rendererName);
    }
  } catch {
    // ignore debug extension errors
  }
  const isSoftwareRenderer = /swiftshader|llvmpipe|softpipe|software|mesa offscreen|basic render/i.test(rendererName);

  // Verify 3-attachment MRT FBO completeness + float readPixels probe
  const candidates = [];
  if (extFloat) {
    candidates.push({ label: 'RGBA32F', internalFormat: gl.RGBA32F, type: gl.FLOAT });
  }
  if (extHalf) {
    candidates.push({ label: 'RGBA16F', internalFormat: gl.RGBA16F, type: gl.HALF_FLOAT });
  }

  let chosen = null;
  let canReadFloat = false;

  for (const cand of candidates) {
    const fbo = gl.createFramebuffer();
    const texs = [];
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (let i = 0; i < LBM_GPU_MRT_ATTACHMENTS; i++) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, cand.internalFormat, 4, 4, 0, gl.RGBA, cand.type, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0);
      texs.push(tex);
    }
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

    if (status === gl.FRAMEBUFFER_COMPLETE) {
      chosen = cand;
      // Check whether RGBA + FLOAT readPixels works cleanly on single-attachment RGBA32F
      if (cand.label === 'RGBA32F') {
        try {
          gl.readBuffer(gl.COLOR_ATTACHMENT0);
          while (gl.getError() !== gl.NO_ERROR) {
            // drain prior error state
          }
          const probeBuf = new Float32Array(4);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, probeBuf);
          canReadFloat = gl.getError() === gl.NO_ERROR;
        } catch {
          canReadFloat = false;
        }
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (const tex of texs) gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    if (chosen) break;
  }

  if (ownedCanvas && !existingGl) {
    try {
      const loseExt = gl.getExtension('WEBGL_lose_context');
      if (loseExt) loseExt.loseContext();
    } catch {
      // ignore
    }
  }

  if (!chosen) {
    return unsupported('WebGL2 3-attachment float MRT framebuffer incomplete');
  }

  return {
    supported: true,
    reason: null,
    floatFormat: chosen.label,
    floatInternalFormat: chosen.internalFormat,
    floatType: chosen.type,
    canReadFloat,
    maxDrawBuffers,
    maxColorAttachments,
    rendererName,
    isSoftwareRenderer,
  };
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Shader compile error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc, uniformNames) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'Program link error';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  const uniforms = {};
  for (const name of uniformNames) {
    uniforms[name] = gl.getUniformLocation(prog, name);
  }
  return { prog, uniforms };
}

function createTexture2D(gl, width, height, internalFormat, format, type, data = null) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, data);
  return tex;
}

/**
 * Unpack RGBA8 normalized macroscopic readback buffer into physical float arrays.
 */
export function unpackMacroRGBA8(bytes, count, uOut, vOut, speedOut, vortOut) {
  const maxVel = LBM_GPU_CONSTANTS.PACK_MAX_VEL_MS;
  const maxSpeed = LBM_GPU_CONSTANTS.PACK_MAX_SPEED_MS;
  const maxVort = LBM_GPU_CONSTANTS.PACK_MAX_VORT_INV_S;
  const inv255 = 1.0 / 255.0;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    uOut[i] = (bytes[o] * inv255 * 2.0 - 1.0) * maxVel;
    vOut[i] = (bytes[o + 1] * inv255 * 2.0 - 1.0) * maxVel;
    speedOut[i] = bytes[o + 2] * inv255 * maxSpeed;
    vortOut[i] = (bytes[o + 3] * inv255 * 2.0 - 1.0) * maxVort;
  }
}

export class WebGLLBMSolver {
  constructor({
    width = LBM_GPU_DEFAULT_RES,
    height = LBM_GPU_DEFAULT_RES,
    coarseNx = GRID_NX,
    coarseNy = GRID_NY,
    cellSizeM = CELL_SIZE_M,
  } = {}) {
    this.width = width;
    this.height = height;
    this.coarseNx = coarseNx;
    this.coarseNy = coarseNy;
    this.cellSizeM = cellSizeM;

    this.ready = false;
    this.contextLost = false;
    this.fallbackReason = null;
    this.caps = null;

    this.canvas = null;
    this.gl = null;
    this.vao = null;
    this.programs = null;

    // Ping-pong MRT state (index 0 and 1, each holds 3 float attachments)
    this.ping = 0;
    this.stateTex = [null, null];
    this.stateFbo = [null, null];

    // Mask texture (RGBA8: solid, canopyDrag, height, 255)
    this.maskTex = null;
    this.maskRGBA = new Uint8Array(width * height * 4);
    this.solidMask = new Uint8Array(width * height);

    // Macroscopic 256×256 float texture + optional packed RGBA8 hi-res readback
    this.macroTex = null;
    this.macroFbo = null;
    this.macroPackTex = null;
    this.macroPackFbo = null;

    // Downsampled coarse (72×56) sync target
    this.coarseTex = null;
    this.coarseFbo = null;
    this._coarseFloatBuf = new Float32Array(coarseNx * coarseNy * 4);
    this._coarseByteBuf = new Uint8Array(coarseNx * coarseNy * 4);

    // High-resolution 256×256 macroscopic buffers exposed to renderer & streamlines
    const hiCount = width * height;
    this._hiResByteBuf = new Uint8Array(hiCount * 4);
    this.hiResField = {
      width,
      height,
      uPhys: new Float32Array(hiCount),
      vPhys: new Float32Array(hiCount),
      speed: new Float32Array(hiCount),
      vorticity: new Float32Array(hiCount),
      solidMask: this.solidMask,
      stepCount: 0,
      valid: false,
    };

    this.stepCount = 0;
    this.lastStepMs = 0;
    this._hiResSyncCounter = 0;

    this._init();
  }

  _init() {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      this.fallbackReason = 'No DOM / WebGL2 context available in headless environment';
      this.caps = probeWebGL2LbmSupport(null);
      return;
    }

    try {
      this.canvas = document.createElement('canvas');
      this.canvas.width = this.width;
      this.canvas.height = this.height;
      const gl = this.canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
      if (!gl) {
        this.fallbackReason = 'WebGL2 context unavailable';
        this.caps = probeWebGL2LbmSupport(null);
        return;
      }

      const caps = probeWebGL2LbmSupport(gl);
      this.caps = caps;
      if (!caps.supported) {
        this.fallbackReason = caps.reason || 'WebGL2 float MRT unsupported';
        return;
      }

      this.gl = gl;
      this.canvas.addEventListener(
        'webglcontextlost',
        (ev) => {
          ev.preventDefault();
          this.contextLost = true;
          this.ready = false;
          this.fallbackReason = 'WebGL2 context lost';
        },
        false
      );

      // Enable required float color-buffer extensions on this context
      gl.getExtension('EXT_color_buffer_float');
      gl.getExtension('EXT_color_buffer_half_float');
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);

      this.vao = gl.createVertexArray();
      gl.bindVertexArray(this.vao);

      this.programs = {
        init: createProgram(gl, LBM_SHADERS.vertex, LBM_SHADERS.init, LBM_UNIFORM_CONTRACTS.init.uniforms),
        step: createProgram(gl, LBM_SHADERS.vertex, LBM_SHADERS.step, LBM_UNIFORM_CONTRACTS.step.uniforms),
        macro: createProgram(
          gl,
          LBM_SHADERS.vertex,
          LBM_SHADERS.macroscopic,
          LBM_UNIFORM_CONTRACTS.macroscopic.uniforms
        ),
        downsample: createProgram(
          gl,
          LBM_SHADERS.vertex,
          LBM_SHADERS.downsample,
          LBM_UNIFORM_CONTRACTS.downsample.uniforms
        ),
      };

      const { floatInternalFormat, floatType } = caps;

      // 1. Mask texture (256×256 RGBA8)
      this.maskTex = createTexture2D(gl, this.width, this.height, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.maskRGBA);

      // 2. Two ping-pong MRT framebuffers, each with 3 RGBA32F/RGBA16F attachments
      for (let b = 0; b < 2; b++) {
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        const texs = [];
        for (let a = 0; a < LBM_GPU_MRT_ATTACHMENTS; a++) {
          const tex = createTexture2D(gl, this.width, this.height, floatInternalFormat, gl.RGBA, floatType, null);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + a, gl.TEXTURE_2D, tex, 0);
          texs.push(tex);
        }
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(`Ping-pong MRT FBO ${b} incomplete`);
        }
        this.stateTex[b] = texs;
        this.stateFbo[b] = fbo;
      }

      // 3. Macroscopic 256×256 float texture + FBO (uPhys, vPhys, speed, vort)
      this.macroTex = createTexture2D(gl, this.width, this.height, floatInternalFormat, gl.RGBA, floatType, null);
      this.macroFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.macroFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.macroTex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('Macroscopic float FBO incomplete');
      }

      // 4. Packed RGBA8 256×256 macroscopic readback FBO (fast 256KB hi-res transfer for renderer)
      this.macroPackTex = createTexture2D(gl, this.width, this.height, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.macroPackFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.macroPackFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.macroPackTex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

      // 5. Coarse 72×56 downsample sync FBO (RGBA32F when float readback is supported, else RGBA8)
      const useFloatCoarse = caps.canReadFloat;
      this.coarseTex = createTexture2D(
        gl,
        this.coarseNx,
        this.coarseNy,
        useFloatCoarse ? gl.RGBA32F : gl.RGBA8,
        gl.RGBA,
        useFloatCoarse ? gl.FLOAT : gl.UNSIGNED_BYTE,
        null
      );
      this.coarseFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.coarseFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.coarseTex, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('Coarse downsample FBO incomplete');
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.ready = true;
    } catch (err) {
      this.fallbackReason = err && err.message ? err.message : 'WebGL2 LBM initialization error';
      this.dispose();
    }
  }

  get isSoftwareRenderer() {
    return Boolean(this.caps && this.caps.isSoftwareRenderer);
  }

  /**
   * Upload upsampled 256×256 building obstacle & porous canopy mask to GPU.
   */
  uploadUrbanMask(buildingHeight, canopyType, srcNx = this.coarseNx, srcNy = this.coarseNy) {
    if (!this.ready || !this.gl) return null;
    const packed = packUrbanMaskRGBA8(
      buildingHeight,
      canopyType,
      srcNx,
      srcNy,
      this.width,
      this.height,
      this.maskRGBA
    );
    const total = this.width * this.height;
    for (let i = 0; i < total; i++) {
      this.solidMask[i] = this.maskRGBA[i * 4] > 127 ? 1 : 0;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, this.maskRGBA);
    return packed;
  }

  /**
   * Initialize both ping-pong MRT buffers to uniform ambient equilibrium for the current wind vector.
   */
  resetFlow(inletWind) {
    if (!this.ready || !this.gl) return;
    const gl = this.gl;
    const { prog, uniforms } = this.programs.init;

    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(prog);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(uniforms.uTexMask, 0);
    gl.uniform2f(uniforms.uInletVel, inletWind.uInLat, inletWind.vInLat);

    for (let b = 0; b < 2; b++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.stateFbo[b]);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.ping = 0;
    this.stepCount = 0;
    this.hiResField.stepCount = 0;
    this.hiResField.valid = false;
  }

  /**
   * Run `fluidSteps` GPU D2Q9 Smagorinsky-LES MRT passes + macroscopic/vorticity pass +
   * coarse 72×56 sync (+ optional 256×256 hi-res visual sync).
   */
  step(solver, fluidSteps = 2, { syncHiRes = true } = {}) {
    if (!this.ready || !this.gl) return false;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;

    const gl = this.gl;
    const inlet = solver.getInletWind();
    const stepProg = this.programs.step;

    // On software renderers (e.g. headless SwiftShader), keep per-frame GPU steps lean so FPS stays silky
    const effectiveSteps = this.isSoftwareRenderer ? Math.min(fluidSteps, 2) : Math.max(1, fluidSteps);

    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(stepProg.prog);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(stepProg.uniforms.uTexMask, 3);
    gl.uniform1i(stepProg.uniforms.uTexF0, 0);
    gl.uniform1i(stepProg.uniforms.uTexF1, 1);
    gl.uniform1i(stepProg.uniforms.uTexF2, 2);
    gl.uniform2i(stepProg.uniforms.uGridSize, this.width, this.height);
    gl.uniform2f(stepProg.uniforms.uInletVel, inlet.uInLat, inlet.vInLat);
    gl.uniform2f(stepProg.uniforms.uWindDir, inlet.dirX, inlet.dirY);
    gl.uniform1f(stepProg.uniforms.uTau0, LBM_GPU_CONSTANTS.TAU_0);
    gl.uniform1f(stepProg.uniforms.uSmagCs, LBM_GPU_CONSTANTS.SMAG_CS);
    gl.uniform1f(stepProg.uniforms.uMaxULat, LBM_GPU_CONSTANTS.MAX_U_LAT);

    for (let s = 0; s < effectiveSteps; s++) {
      const src = this.ping;
      const dst = 1 - src;
      const srcTex = this.stateTex[src];

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, srcTex[0]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, srcTex[1]);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, srcTex[2]);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.stateFbo[dst]);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      this.ping = dst;
    }

    // Macroscopic velocity (u, v), speed magnitude & vorticity/curl pass at full 256×256
    const dxM = (solver.nx * solver.cellSizeM) / this.width;
    const dyM = (solver.ny * solver.cellSizeM) / this.height;
    const macroProg = this.programs.macro;
    const activeF2 = this.stateTex[this.ping][2];

    gl.useProgram(macroProg.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, activeF2);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(macroProg.uniforms.uTexF2, 0);
    gl.uniform1i(macroProg.uniforms.uTexMask, 1);
    gl.uniform2i(macroProg.uniforms.uGridSize, this.width, this.height);
    gl.uniform1f(macroProg.uniforms.uMsPerLat, inlet.msPerLat);
    gl.uniform2f(macroProg.uniforms.uCellSizeM, dxM, dyM);
    gl.uniform1i(macroProg.uniforms.uPackRGBA8, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.macroFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Sync coarse 72×56 macroscopic arrays back into MicroclimateSolver
    this._syncCoarseToSolver(solver, inlet.msPerLat);

    // Sync 256×256 hi-res macroscopic field for crisp wind/curl heatmaps & streamline ribbons
    this._hiResSyncCounter++;
    const hiResStride = this.isSoftwareRenderer ? 3 : 1;
    if (syncHiRes && (!this.hiResField.valid || this._hiResSyncCounter >= hiResStride)) {
      this._hiResSyncCounter = 0;
      this._syncHiResField(activeF2, inlet.msPerLat, dxM, dyM);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.stepCount += effectiveSteps;
    this.hiResField.stepCount = this.stepCount;
    if (typeof performance !== 'undefined') {
      this.lastStepMs = performance.now() - t0;
    }
    return true;
  }

  _syncCoarseToSolver(solver, msPerLat) {
    const gl = this.gl;
    const dsProg = this.programs.downsample;
    const useFloat = Boolean(this.caps && this.caps.canReadFloat);

    gl.viewport(0, 0, this.coarseNx, this.coarseNy);
    gl.useProgram(dsProg.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.macroTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(dsProg.uniforms.uTexMacro, 0);
    gl.uniform1i(dsProg.uniforms.uTexMask, 1);
    gl.uniform2i(dsProg.uniforms.uHiResSize, this.width, this.height);
    gl.uniform2i(dsProg.uniforms.uCoarseSize, this.coarseNx, this.coarseNy);
    gl.uniform1i(dsProg.uniforms.uPackRGBA8, useFloat ? 0 : 1);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.coarseFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const n = this.coarseNx * this.coarseNy;
    const bh = solver.buildingHeight;
    const invMs = msPerLat > 1e-6 ? 1.0 / msPerLat : 0;

    if (useFloat) {
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.readPixels(0, 0, this.coarseNx, this.coarseNy, gl.RGBA, gl.FLOAT, this._coarseFloatBuf);
      const buf = this._coarseFloatBuf;
      for (let i = 0; i < n; i++) {
        if (bh[i] > 0) {
          solver.rho[i] = 1.0;
          solver.uxLat[i] = 0;
          solver.uyLat[i] = 0;
          solver.uPhys[i] = 0;
          solver.vPhys[i] = 0;
          solver.speed[i] = 0;
          solver.vorticity[i] = 0;
          continue;
        }
        const o = i * 4;
        const u = Number.isFinite(buf[o]) ? buf[o] : 0;
        const v = Number.isFinite(buf[o + 1]) ? buf[o + 1] : 0;
        const sp = Number.isFinite(buf[o + 2]) ? buf[o + 2] : Math.hypot(u, v);
        const vt = Number.isFinite(buf[o + 3]) ? buf[o + 3] : 0;
        solver.rho[i] = 1.0;
        solver.uPhys[i] = u;
        solver.vPhys[i] = v;
        solver.uxLat[i] = u * invMs;
        solver.uyLat[i] = v * invMs;
        solver.speed[i] = sp;
        solver.vorticity[i] = vt;
      }
    } else {
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.readPixels(0, 0, this.coarseNx, this.coarseNy, gl.RGBA, gl.UNSIGNED_BYTE, this._coarseByteBuf);
      unpackMacroRGBA8(this._coarseByteBuf, n, solver.uPhys, solver.vPhys, solver.speed, solver.vorticity);
      for (let i = 0; i < n; i++) {
        if (bh[i] > 0) {
          solver.rho[i] = 1.0;
          solver.uxLat[i] = 0;
          solver.uyLat[i] = 0;
          solver.uPhys[i] = 0;
          solver.vPhys[i] = 0;
          solver.speed[i] = 0;
          solver.vorticity[i] = 0;
        } else {
          solver.rho[i] = 1.0;
          solver.uxLat[i] = solver.uPhys[i] * invMs;
          solver.uyLat[i] = solver.vPhys[i] * invMs;
        }
      }
    }
  }

  _syncHiResField(activeF2, msPerLat, dxM, dyM) {
    const gl = this.gl;
    const macroProg = this.programs.macro;

    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(macroProg.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, activeF2);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(macroProg.uniforms.uTexF2, 0);
    gl.uniform1i(macroProg.uniforms.uTexMask, 1);
    gl.uniform2i(macroProg.uniforms.uGridSize, this.width, this.height);
    gl.uniform1f(macroProg.uniforms.uMsPerLat, msPerLat);
    gl.uniform2f(macroProg.uniforms.uCellSizeM, dxM, dyM);
    gl.uniform1i(macroProg.uniforms.uPackRGBA8, 1);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.macroPackFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, this._hiResByteBuf);

    const hi = this.hiResField;
    const count = this.width * this.height;
    unpackMacroRGBA8(this._hiResByteBuf, count, hi.uPhys, hi.vPhys, hi.speed, hi.vorticity);
    // Guarantee strict zero velocity on solid building cells
    for (let i = 0; i < count; i++) {
      if (this.solidMask[i]) {
        hi.uPhys[i] = 0;
        hi.vPhys[i] = 0;
        hi.speed[i] = 0;
        hi.vorticity[i] = 0;
      }
    }
    hi.valid = true;
  }

  dispose() {
    const gl = this.gl;
    if (gl) {
      for (let b = 0; b < 2; b++) {
        if (this.stateTex[b]) {
          for (const tex of this.stateTex[b]) gl.deleteTexture(tex);
        }
        if (this.stateFbo[b]) gl.deleteFramebuffer(this.stateFbo[b]);
      }
      if (this.maskTex) gl.deleteTexture(this.maskTex);
      if (this.macroTex) gl.deleteTexture(this.macroTex);
      if (this.macroFbo) gl.deleteFramebuffer(this.macroFbo);
      if (this.macroPackTex) gl.deleteTexture(this.macroPackTex);
      if (this.macroPackFbo) gl.deleteFramebuffer(this.macroPackFbo);
      if (this.coarseTex) gl.deleteTexture(this.coarseTex);
      if (this.coarseFbo) gl.deleteFramebuffer(this.coarseFbo);
      if (this.programs) {
        for (const entry of Object.values(this.programs)) {
          if (entry && entry.prog) gl.deleteProgram(entry.prog);
        }
      }
      if (this.vao) gl.deleteVertexArray(this.vao);
      try {
        const loseExt = gl.getExtension('WEBGL_lose_context');
        if (loseExt) loseExt.loseContext();
      } catch {
        // ignore
      }
    }
    this.gl = null;
    this.canvas = null;
    this.programs = null;
    this.stateTex = [null, null];
    this.stateFbo = [null, null];
    this.ready = false;
    this.hiResField.valid = false;
  }
}

export function createWebGLLBMSolver(options = {}) {
  return new WebGLLBMSolver(options);
}
