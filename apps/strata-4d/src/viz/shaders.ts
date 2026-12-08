import * as THREE from 'three';
import { BASE_DEPTH_KM, MAX_ELEVATION_KM, SPHERICAL_MIN_RADIUS } from '../sim/types';

export const WORLD_HALF_SIZE = 5.0; // Diorama spans [-5, +5] in X and Z (10 x 10 units)
export const KM_TO_WORLD_Y = 0.24; // Base vertical scale (multiplied by vertical exaggeration)

/**
 * Shared GLSL spherical lithosphere shell projection matching mapDioramaToSpherical() in geology.ts.
 */
export const GLSL_SPHERICAL_BEND = /* glsl */ `
  vec3 applySphericalBend(vec3 p, float curv) {
    if (curv <= 0.0001) return p;
    float R = ${SPHERICAL_MIN_RADIUS.toFixed(2)} / curv;
    float s = length(p.xz);
    float theta = s / R;
    float sinRatio = theta > 0.0001 ? sin(theta) / theta : 1.0 - (theta * theta) / 6.0;
    float r = R + p.y;
    float radialScale = r / R;
    return vec3(radialScale * p.x * sinRatio, r * cos(theta) - R, radialScale * p.z * sinRatio);
  }
`;

/**
 * Custom GLSL shader for the 3D Planetary Terrain Top Surface.
 * Supports 5 museum view modes, exact Cake-Slicer clipping (planar + corner quadrant + M11 dual-slice fence glass shell),
 * M09 live hydraulic erosion golden sediment pulses & alluvial deltas, M15 spherical planetary curvature lighting,
 * animated river glints, glowing volcanic vents, anti-aliased contour lines, and X-Ray translucency.
 */
export function createTerrainMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uViewMode: { value: 0 }, // 0=biomes, 1=hypsometric, 2=tectonics, 3=climate, 4=xray
      uSliceMode: { value: 0 }, // 0=none, 1=plane, 2=corner, 3=fence
      uClipNormal: { value: new THREE.Vector2(1, 0) },
      uClipOffset: { value: 0.0 }, // in normalized [-1, 1] coords
      uCornerCut: { value: new THREE.Vector2(0.1, 0.1) },
      uShowRivers: { value: 1.0 },
      uShowFaults: { value: 1.0 },
      uShowWatersheds: { value: 0.0 },
      uSelectedBasinId: { value: 0.0 },
      uSeaLevelKm: { value: 0.0 },
      uTempDeltaC: { value: 0.0 },
      uCurvature: { value: 0.0 },
      uLightDir: { value: new THREE.Vector3(0.58, 0.74, 0.35).normalize() },
      uRimDir: { value: new THREE.Vector3(-0.65, 0.45, -0.6).normalize() },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aNormXZ;
      attribute float aElevKm;
      attribute float aPrecip;
      attribute float aTemp;
      attribute float aStrain;
      attribute float aRiver;
      attribute float aVolc;
      attribute float aFault;
      attribute float aCrust;
      attribute float aSedimentFlux;
      attribute float aDeltaDeposit;
      attribute vec3 aBasinData;

      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying vec2 vNormXZ;
      varying float vElevKm;
      varying float vPrecip;
      varying float vTemp;
      varying float vStrain;
      varying float vRiver;
      varying float vVolc;
      varying float vFault;
      varying float vCrust;
      varying float vSedFlux;
      varying float vDeltaDep;
      varying vec3 vBasinData;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalDir = normalize(mat3(modelMatrix) * normal);
        vNormXZ = aNormXZ;
        vElevKm = aElevKm;
        vPrecip = aPrecip;
        vTemp = aTemp;
        vStrain = aStrain;
        vRiver = aRiver;
        vVolc = aVolc;
        vFault = aFault;
        vCrust = aCrust;
        vSedFlux = aSedimentFlux;
        vDeltaDep = aDeltaDeposit;
        vBasinData = aBasinData;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uViewMode;
      uniform int uSliceMode;
      uniform vec2 uClipNormal;
      uniform float uClipOffset;
      uniform vec2 uCornerCut;
      uniform float uShowRivers;
      uniform float uShowFaults;
      uniform float uShowWatersheds;
      uniform float uSelectedBasinId;
      uniform float uSeaLevelKm;
      uniform float uTempDeltaC;
      uniform float uCurvature;
      uniform vec3 uLightDir;
      uniform vec3 uRimDir;

      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying vec2 vNormXZ;
      varying float vElevKm;
      varying float vPrecip;
      varying float vTemp;
      varying float vStrain;
      varying float vRiver;
      varying float vVolc;
      varying float vFault;
      varying float vCrust;
      varying float vSedFlux;
      varying float vDeltaDep;
      varying vec3 vBasinData;

      vec3 watershedPaletteColor(float bid) {
        if (bid < 1.5) return vec3(0.22, 0.74, 0.97);
        if (bid < 2.5) return vec3(0.20, 0.83, 0.60);
        if (bid < 3.5) return vec3(0.98, 0.75, 0.14);
        if (bid < 4.5) return vec3(0.75, 0.52, 0.99);
        if (bid < 5.5) return vec3(0.98, 0.44, 0.52);
        return vec3(0.18, 0.83, 0.75);
      }

      vec3 hypsometricColor(float h) {
        if (h < -4.0) return mix(vec3(0.03, 0.08, 0.22), vec3(0.05, 0.16, 0.36), clamp((h + 7.0) / 3.0, 0.0, 1.0));
        if (h < -1.0) return mix(vec3(0.05, 0.16, 0.36), vec3(0.09, 0.34, 0.50), clamp((h + 4.0) / 3.0, 0.0, 1.0));
        if (h < 0.0)  return mix(vec3(0.09, 0.34, 0.50), vec3(0.18, 0.56, 0.62), clamp(h + 1.0, 0.0, 1.0));
        if (h < 1.0)  return mix(vec3(0.16, 0.45, 0.30), vec3(0.45, 0.63, 0.33), clamp(h, 0.0, 1.0));
        if (h < 2.6)  return mix(vec3(0.45, 0.63, 0.33), vec3(0.80, 0.66, 0.35), clamp((h - 1.0) / 1.6, 0.0, 1.0));
        if (h < 4.8)  return mix(vec3(0.80, 0.66, 0.35), vec3(0.64, 0.34, 0.24), clamp((h - 2.6) / 2.2, 0.0, 1.0));
        if (h < 6.8)  return mix(vec3(0.64, 0.34, 0.24), vec3(0.76, 0.72, 0.70), clamp((h - 4.8) / 2.0, 0.0, 1.0));
        return mix(vec3(0.76, 0.72, 0.70), vec3(0.96, 0.98, 1.00), clamp((h - 6.8) / 2.2, 0.0, 1.0));
      }

      vec3 biomeColor(float h, float precip, float temp, float volc, float slope) {
        if (h <= 0.0) {
          float depthT = clamp(-h / 5.5, 0.0, 1.0);
          vec3 shelf = vec3(0.14, 0.44, 0.48);
          vec3 deep = vec3(0.04, 0.11, 0.24);
          vec3 abyss = vec3(0.02, 0.05, 0.13);
          vec3 bed = mix(shelf, deep, smoothstep(0.0, 0.38, depthT));
          bed = mix(bed, abyss, smoothstep(0.38, 1.0, depthT));
          bed = mix(bed, vec3(0.32, 0.18, 0.14), smoothstep(0.15, 0.8, volc) * 0.65);
          return bed;
        }

        float arid = 1.0 - smoothstep(260.0, 820.0, precip);
        float lush = smoothstep(780.0, 1950.0, precip);

        vec3 desert = mix(vec3(0.79, 0.58, 0.34), vec3(0.64, 0.40, 0.24), smoothstep(0.4, 2.8, h));
        vec3 steppe = vec3(0.45, 0.56, 0.33);
        vec3 forest = mix(vec3(0.14, 0.48, 0.26), vec3(0.06, 0.38, 0.21), lush);

        vec3 lowland = mix(steppe, forest, smoothstep(0.15, 0.9, lush));
        lowland = mix(lowland, desert, arid);

        float beach = 1.0 - smoothstep(0.0, 0.18, h);
        lowland = mix(lowland, vec3(0.74, 0.68, 0.52), beach * 0.55);

        float alpine = smoothstep(2.6, 4.2, h) * (1.0 - 0.35 * arid) + smoothstep(3.5, 5.0, h) * 0.35 * arid;
        vec3 rock = mix(vec3(0.38, 0.36, 0.35), vec3(0.55, 0.51, 0.47), smoothstep(0.2, 0.8, slope));
        vec3 col = mix(lowland, rock, clamp(alpine, 0.0, 1.0));

        float cliff = smoothstep(0.42, 0.78, slope);
        col = mix(col, vec3(0.45, 0.39, 0.34), cliff * 0.62);

        float glacialShift = uTempDeltaC * 0.24;
        float snowLine = mix(3.9, 5.0, arid) + glacialShift;
        float snow = smoothstep(snowLine, snowLine + 1.05, h) * (1.0 - cliff * 0.62);
        snow = max(snow, smoothstep(0.5, -6.5, temp + uTempDeltaC) * smoothstep(1.5, 3.3, h) * (1.0 - cliff * 0.72));
        vec3 iceCol = mix(vec3(0.84, 0.93, 1.0), vec3(0.95, 0.98, 1.0), smoothstep(0.3, 0.9, snow));
        col = mix(col, iceCol, clamp(snow, 0.0, 1.0));

        float volcRock = smoothstep(0.16, 0.55, volc);
        col = mix(col, vec3(0.18, 0.15, 0.17), volcRock * 0.85);
        return col;
      }

      void main() {
        // Exact Cake-Slicer clipping
        float cutEdgeDist = 10.0;
        if (uSliceMode == 1) {
          float planeVal = dot(vNormXZ, uClipNormal) - uClipOffset;
          if (planeVal > 0.0) discard;
          cutEdgeDist = -planeVal;
        } else if (uSliceMode == 2) {
          if (vNormXZ.x > uCornerCut.x && vNormXZ.y > uCornerCut.y) discard;
          if (vNormXZ.x > uCornerCut.x - 0.03 && vNormXZ.y > uCornerCut.y - 0.03) {
            float dx = max(0.0, uCornerCut.x - vNormXZ.x);
            float dz = max(0.0, uCornerCut.y - vNormXZ.y);
            cutEdgeDist = max(dx, dz);
          }
        } else if (uSliceMode == 3) {
          // M11 Dual-Slice Fence Mode: highlight both intersecting fence plane traces on the translucent shell
          float dx = abs(vNormXZ.x - uCornerCut.x);
          float dz = abs(vNormXZ.y - uCornerCut.y);
          cutEdgeDist = min(dx, dz);
        }

        vec3 N = normalize(vNormalDir);
        vec3 localUp = uCurvature > 0.0005
          ? normalize(vec3(vWorldPos.x, vWorldPos.y + ${SPHERICAL_MIN_RADIUS.toFixed(2)} / uCurvature, vWorldPos.z))
          : vec3(0.0, 1.0, 0.0);
        float slope = 1.0 - clamp(dot(N, localUp), 0.0, 1.0);
        vec3 V = normalize(cameraPosition - vWorldPos);

        // 3-point museum lighting
        float diff = max(dot(N, uLightDir), 0.0);
        float fill = max(dot(N, normalize(vec3(-0.5, 0.55, 0.65))), 0.0) * 0.28;
        float rim = pow(1.0 - abs(dot(N, V)), 3.0) * max(dot(N, uRimDir) * 0.5 + 0.5, 0.0);
        float hemi = dot(N, localUp) * 0.5 + 0.5;
        vec3 ambient = mix(vec3(0.11, 0.13, 0.19), vec3(0.26, 0.30, 0.38), hemi);

        vec3 baseCol = vec3(0.5);
        vec3 emissive = vec3(0.0);
        float alpha = 1.0;
        float hRel = vElevKm - uSeaLevelKm;

        if (uViewMode == 0) {
          baseCol = biomeColor(hRel, vPrecip, vTemp, vVolc, slope);

          // M09 Braided alluvial delta silt fans along coastlines & valley floors
          if (vDeltaDep > 0.008) {
            float dMask = smoothstep(0.008, 0.24, vDeltaDep);
            float braid = 0.5 + 0.5 * sin(vNormXZ.x * 75.0 + vNormXZ.y * 68.0 + hRel * 14.0);
            vec3 deltaCol = mix(vec3(0.84, 0.67, 0.36), vec3(0.96, 0.80, 0.44), braid);
            baseCol = mix(baseCol, deltaCol, dMask * 0.84);
            emissive += vec3(0.24, 0.17, 0.04) * dMask * 0.42;
          }

          // Animated river runoff channels & specular glints
          if (uShowRivers > 0.5 && hRel > 0.02 && vRiver > 0.14) {
            float rMask = smoothstep(0.14, 0.45, vRiver);
            float glint = 0.5 + 0.5 * sin(hRel * 18.0 - uTime * 3.8 + vNormXZ.x * 24.0);
            vec3 riverCol = mix(vec3(0.10, 0.56, 0.72), vec3(0.55, 0.92, 1.0), glint * 0.55 * rMask);
            baseCol = mix(baseCol, riverCol, rMask * 0.82);
            emissive += vec3(0.05, 0.26, 0.34) * rMask * (0.4 + 0.6 * glint);
          }

          // Glowing volcanic caldera fissures
          if (vVolc > 0.35) {
            float pulse = 0.75 + 0.25 * sin(uTime * 3.4 + vNormXZ.x * 19.0 + vNormXZ.y * 17.0);
            float vent = smoothstep(0.35, 0.88, vVolc);
            emissive += mix(vec3(0.95, 0.22, 0.03), vec3(1.0, 0.82, 0.25), vent) * vent * 1.15 * pulse;
          }
        } else if (uViewMode == 1) {
          baseCol = hypsometricColor(hRel);
          float minorStep = 0.35;
          float majorStep = 1.4;
          float fw = max(fwidth(hRel), 0.008);
          float minorDist = abs(fract(hRel / minorStep + 0.5) - 0.5) * minorStep;
          float majorDist = abs(fract(hRel / majorStep + 0.5) - 0.5) * majorStep;
          float coastDist = abs(hRel);

          float minorLine = 1.0 - smoothstep(0.0, fw * 1.15, minorDist);
          float majorLine = 1.0 - smoothstep(0.0, fw * 1.8, majorDist);
          float coastLine = 1.0 - smoothstep(0.0, fw * 2.4, coastDist);

          baseCol = mix(baseCol, baseCol * 0.58, minorLine * 0.38);
          baseCol = mix(baseCol, vec3(0.06, 0.08, 0.12), majorLine * 0.68);
          baseCol = mix(baseCol, vec3(0.88, 0.96, 1.0), coastLine * 0.85);
        } else if (uViewMode == 2) {
          vec3 oceanicBase = vec3(0.09, 0.15, 0.24);
          vec3 contBase = vec3(0.22, 0.24, 0.30);
          baseCol = mix(oceanicBase, contBase, vCrust);

          float comp = smoothstep(0.08, 1.15, vStrain);
          float ext = smoothstep(0.08, 1.15, -vStrain);
          vec3 compCol = mix(vec3(0.75, 0.16, 0.36), vec3(1.0, 0.66, 0.12), comp);
          vec3 extCol = mix(vec3(0.05, 0.52, 0.78), vec3(0.32, 0.95, 1.0), ext);
          baseCol = mix(baseCol, compCol, comp * 0.92);
          baseCol = mix(baseCol, extCol, ext * 0.92);
          emissive += compCol * comp * 0.28 + extCol * ext * 0.28;

          if (uShowFaults > 0.5) {
            float faultGrad = length(vec2(dFdx(vFault), dFdy(vFault)));
            float faultLine = smoothstep(0.012, 0.05, faultGrad);
            emissive += vec3(1.0, 0.92, 0.55) * faultLine * 0.65;
          }
        } else if (uViewMode == 3) {
          float pNorm = clamp(vPrecip / 2800.0, 0.0, 1.0);
          vec3 aridCol = vec3(0.74, 0.31, 0.14);
          vec3 semiArid = vec3(0.86, 0.67, 0.30);
          vec3 moist = vec3(0.14, 0.66, 0.52);
          vec3 monsoon = vec3(0.08, 0.36, 0.88);
          vec3 extreme = vec3(0.38, 0.92, 1.0);

          if (hRel <= 0.0) {
            baseCol = vec3(0.06, 0.14, 0.26);
          } else {
            if (pNorm < 0.22) baseCol = mix(aridCol, semiArid, pNorm / 0.22);
            else if (pNorm < 0.52) baseCol = mix(semiArid, moist, (pNorm - 0.22) / 0.30);
            else if (pNorm < 0.82) baseCol = mix(moist, monsoon, (pNorm - 0.52) / 0.30);
            else baseCol = mix(monsoon, extreme, (pNorm - 0.82) / 0.18);
          }

          float fw = max(fwidth(vPrecip), 12.0);
          float isoDist = abs(fract(vPrecip / 500.0 + 0.5) - 0.5) * 500.0;
          float isoLine = 1.0 - smoothstep(0.0, fw * 1.4, isoDist);
          baseCol = mix(baseCol, vec3(0.95, 0.98, 1.0), isoLine * 0.32);
        } else {
          float fw = max(fwidth(hRel), 0.015);
          float lineDist = abs(fract(hRel / 0.85 + 0.5) - 0.5) * 0.85;
          float contour = 1.0 - smoothstep(0.0, fw * 1.8, lineDist);
          baseCol = vec3(0.08, 0.24, 0.34);
          emissive = vec3(0.18, 0.72, 0.92) * (contour * 0.55 + rim * 0.45);
          if (vVolc > 0.25) {
            emissive += vec3(1.0, 0.48, 0.12) * vVolc * 0.85;
          }
          alpha = clamp(0.12 + contour * 0.28 + rim * 0.22 + vVolc * 0.22, 0.10, 0.65);
        }

        // M09 Live Glowing Golden Sediment Transport Pulses streaming down active canyons!
        if (vSedFlux > 0.03 && uViewMode != 4) {
          float pulse = 0.58 + 0.42 * sin(hRel * 16.0 + uTime * 7.5 + (vNormXZ.x + vNormXZ.y) * 18.0);
          float sMask = smoothstep(0.03, 0.65, vSedFlux);
          vec3 goldPulse = mix(vec3(0.95, 0.62, 0.10), vec3(1.0, 0.90, 0.42), pulse);
          baseCol = mix(baseCol, goldPulse, sMask * 0.65);
          emissive += goldPulse * sMask * (0.48 + 0.45 * pulse);
        }

        // Subtle surface fault traces in Biome/Hypsometric modes
        if ((uViewMode == 0 || uViewMode == 1) && uShowFaults > 0.5 && vElevKm > 0.0) {
          float fGrad = length(vec2(dFdx(vFault), dFdy(vFault)));
          float fMask = smoothstep(0.018, 0.06, fGrad);
          baseCol = mix(baseCol, vec3(0.20, 0.12, 0.10), fMask * 0.42);
        }

        // M23 Dynamic River Watershed & Strahler Stream-Order Basin Highlight Overlay
        if (uShowWatersheds > 0.5 && uViewMode != 4 && hRel > 0.0) {
          float bid = floor(vBasinData.x + 0.5);
          float order = vBasinData.y;
          float divide = vBasinData.z;
          bool hasBasin = bid >= 0.5;
          bool hasSelection = uSelectedBasinId >= 0.5;
          bool isSelected = hasBasin && abs(bid - uSelectedBasinId) < 0.45;

          if (hasSelection) {
            if (isSelected) {
              vec3 bCol = watershedPaletteColor(bid);
              baseCol = mix(baseCol, bCol, 0.46);
              emissive += bCol * 0.14;
              if (divide > 0.35) {
                float divGlow = smoothstep(0.35, 0.9, divide);
                baseCol = mix(baseCol, vec3(0.98, 0.96, 0.85), divGlow * 0.65);
                emissive += bCol * divGlow * 0.45;
              }
              if (order >= 1.2) {
                float ordNorm = clamp((order - 1.0) / 4.0, 0.0, 1.0);
                float flowPulse = 0.6 + 0.4 * sin(hRel * 18.0 + uTime * 4.5);
                vec3 streamCol = mix(bCol, vec3(0.88, 0.98, 1.0), 0.45 + 0.45 * ordNorm);
                baseCol = mix(baseCol, streamCol, 0.55 + 0.35 * ordNorm);
                emissive += streamCol * (0.28 + 0.55 * ordNorm) * flowPulse;
              }
            } else {
              float luma = dot(baseCol, vec3(0.299, 0.587, 0.114));
              baseCol = mix(baseCol, vec3(luma) * 0.52, 0.68);
            }
          } else if (hasBasin) {
            vec3 bCol = watershedPaletteColor(bid);
            baseCol = mix(baseCol, bCol, 0.36);
            if (divide > 0.45) {
              float divMask = smoothstep(0.45, 0.95, divide);
              baseCol = mix(baseCol, vec3(0.96, 0.94, 0.84), divMask * 0.55);
              emissive += vec3(0.28, 0.32, 0.40) * divMask * 0.35;
            }
            if (order >= 1.5) {
              float ordNorm = clamp((order - 1.5) / 3.5, 0.0, 1.0);
              float flowPulse = 0.68 + 0.32 * sin(hRel * 16.0 + uTime * 3.8);
              vec3 streamCol = mix(bCol, vec3(0.84, 0.97, 1.0), 0.52);
              baseCol = mix(baseCol, streamCol, 0.45 + 0.38 * ordNorm);
              emissive += streamCol * (0.20 + 0.42 * ordNorm) * flowPulse;
            }
          }
        }

        // Crisp subtle slice laser hairline along active cut edge
        float edgeGlow = 1.0 - smoothstep(0.0, uSliceMode == 3 ? 0.018 : 0.014, cutEdgeDist);
        emissive += vec3(0.98, 0.72, 0.28) * edgeGlow * (uSliceMode == 3 ? 0.95 : 0.55);

        vec3 lit = baseCol * (ambient + vec3(0.92, 0.90, 0.86) * diff * 0.88 + vec3(0.55, 0.68, 0.88) * fill)
                 + vec3(0.32, 0.50, 0.72) * rim * 0.28
                 + emissive;

        // M11 Dual-Slice Fence Diagram Mode: render terrain as a crisp translucent museum glass shell!
        if (uSliceMode == 3) {
          float fw = max(fwidth(hRel), 0.014);
          float cDist = abs(fract(hRel / 0.75 + 0.5) - 0.5) * 0.75;
          float contour = 1.0 - smoothstep(0.0, fw * 1.6, cDist);
          vec3 glassCol = mix(lit * 0.72, vec3(0.38, 0.82, 0.98), 0.34 + contour * 0.35 + rim * 0.35);
          glassCol += vec3(1.0, 0.78, 0.30) * edgeGlow * 0.85;
          float glassAlpha = clamp(0.16 + contour * 0.22 + rim * 0.24 + edgeGlow * 0.62, 0.14, 0.84);
          gl_FragColor = vec4(glassCol, glassAlpha);
          return;
        }

        gl_FragColor = vec4(lit, alpha);
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: true,
  });
}

/**
 * Custom GLSL Stratigraphic Cross-Section Shader used for BOTH the active interactive
 * Cake-Slicer / Dual-Fence cutaway wall(s) AND the 4 clipped perimeter diorama walls!
 * Supports M15 spherical planetary shell bending.
 */
export function createStrataWallMaterial(
  profileTex: THREE.DataTexture,
  isActiveCutFace: boolean
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uProfileTex: { value: profileTex },
      uTexWidth: { value: profileTex.image.width },
      uTime: { value: 0 },
      uShowOcean: { value: 1.0 },
      uShowFaults: { value: 1.0 },
      uXrayMode: { value: 0.0 },
      uSeaLevelKm: { value: 0.0 },
      uCurvature: { value: 0.0 },
      uSliceMode: { value: 0 }, // 0=none, 1=plane, 2=corner, 3=fence
      uClipNormal: { value: new THREE.Vector2(1, 0) },
      uClipOffset: { value: 0.0 },
      uCornerCut: { value: new THREE.Vector2(0.1, 0.1) },
      uIsCutFace: { value: isActiveCutFace ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uCurvature;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vNormXZ;
      varying float vElevKm;

      ${GLSL_SPHERICAL_BEND}

      void main() {
        vUv = uv;
        vec4 flatWp = modelMatrix * vec4(position, 1.0);
        vNormXZ = flatWp.xz / ${WORLD_HALF_SIZE.toFixed(2)};
        vec3 bentPos = applySphericalBend(flatWp.xyz, uCurvature);
        vWorldPos = bentPos;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vElevKm = mix(${BASE_DEPTH_KM.toFixed(2)}, ${MAX_ELEVATION_KM.toFixed(2)}, uv.y);
        gl_Position = projectionMatrix * viewMatrix * vec4(bentPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uProfileTex;
      uniform float uTexWidth;
      uniform float uTime;
      uniform float uShowOcean;
      uniform float uShowFaults;
      uniform float uXrayMode;
      uniform float uSeaLevelKm;
      uniform int uSliceMode;
      uniform vec2 uClipNormal;
      uniform float uClipOffset;
      uniform vec2 uCornerCut;
      uniform float uIsCutFace;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vNormXZ;
      varying float vElevKm;

      vec4 sampleRow(float u, float rowIdx) {
        float x = clamp(u, 0.0, 1.0) * (uTexWidth - 1.0);
        float i0 = floor(x);
        float i1 = min(uTexWidth - 1.0, i0 + 1.0);
        float f = x - i0;
        float v = (rowIdx + 0.5) / 4.0;
        vec4 c0 = texture2D(uProfileTex, vec2((i0 + 0.5) / uTexWidth, v));
        vec4 c1 = texture2D(uProfileTex, vec2((i1 + 0.5) / uTexWidth, v));
        return mix(c0, c1, f);
      }

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      void main() {
        // Clip exterior perimeter walls cleanly against active Cake-Slicer plane / corner wedge
        if (uIsCutFace < 0.5) {
          if (uSliceMode == 3) discard;
          if (uSliceMode == 1) {
            if (dot(vNormXZ, uClipNormal) - uClipOffset > 0.002) discard;
          } else if (uSliceMode == 2) {
            if (vNormXZ.x > uCornerCut.x + 0.002 && vNormXZ.y > uCornerCut.y + 0.002) discard;
          }
        }

        vec4 r0 = sampleRow(vUv.x, 0.0);
        vec4 r1 = sampleRow(vUv.x, 1.0);
        vec4 r2 = sampleRow(vUv.x, 2.0);
        vec4 r3 = sampleRow(vUv.x, 3.0);

        float tMantle    = r0.x;
        float tBasalt    = r0.y;
        float tGranite   = r0.z;
        float tSandstone = r0.w;
        float tLimestone = r1.x;
        float tShale     = r1.y;
        float tSurface   = r1.z;
        float magmaH     = r1.w;

        float magmaTemp  = r2.x;
        float slabTop    = r2.y;
        float slabThick  = r2.z;
        float faultSlip  = r2.w;

        float strain     = r3.x;
        float foldPhase  = r3.y;

        float y = vElevKm;

        // Above rock surface: translucent ocean water cross-section up to uSeaLevelKm, discard above
        if (y > tSurface) {
          if (uShowOcean > 0.5 && y <= uSeaLevelKm && tSurface < uSeaLevelKm - 0.015) {
            float depthBelowSea = max(0.0, uSeaLevelKm - y);
            float depthFrac = clamp(depthBelowSea / 5.5, 0.0, 1.0);
            vec3 shallow = vec3(0.14, 0.66, 0.78);
            vec3 abyss = vec3(0.03, 0.14, 0.34);
            vec3 waterCol = mix(shallow, abyss, smoothstep(0.0, 0.85, depthFrac));
            float caustic = 0.5 + 0.5 * sin(vUv.x * 42.0 + uTime * 2.2 + y * 5.0);
            waterCol += vec3(0.08, 0.22, 0.28) * caustic * (1.0 - depthFrac) * 0.45;
            float surfRim = 1.0 - smoothstep(0.0, 0.16, depthBelowSea);
            waterCol = mix(waterCol, vec3(0.70, 0.96, 1.0), surfRim * 0.75);
            gl_FragColor = vec4(waterCol, mix(0.62, 0.82, depthFrac));
            return;
          }
          discard;
        }

        vec2 rockCoord = vec2(vUv.x * 26.0, y * 1.45);
        float grain = valueNoise(rockCoord * 3.8);
        float fineGrain = valueNoise(rockCoord * 11.5);

        vec3 col = vec3(0.3);
        float contactDist = 10.0;
        bool isMantle = false;

        if (y <= tMantle) {
          isMantle = true;
          float depthGlow = smoothstep(tMantle, ${BASE_DEPTH_KM.toFixed(2)}, y);
          float conv = valueNoise(vec2(vUv.x * 7.5 + sin(uTime * 0.25) * 0.4, y * 0.48 - uTime * 0.18));
          vec3 coolPeridotite = vec3(0.20, 0.09, 0.12);
          vec3 hotMantle = vec3(0.56, 0.14, 0.10);
          col = mix(coolPeridotite, hotMantle, clamp(depthGlow * 0.65 + conv * 0.38 + magmaTemp * 0.45, 0.0, 1.0));
          contactDist = abs(y - tMantle);
        } else if (y <= tBasalt) {
          float colJoint = 0.5 + 0.5 * sin(vUv.x * 165.0 + grain * 2.2);
          col = vec3(0.16, 0.22, 0.32) * (0.86 + 0.24 * grain) + vec3(0.02, 0.04, 0.06) * colJoint;
          contactDist = min(abs(y - tMantle), abs(y - tBasalt));
        } else if (y <= tGranite) {
          float speckle = smoothstep(0.62, 0.82, fineGrain) * 0.16 - smoothstep(0.18, 0.38, 1.0 - fineGrain) * 0.10;
          col = vec3(0.59, 0.44, 0.43) * (0.90 + 0.16 * grain) + vec3(speckle);
          contactDist = min(abs(y - tBasalt), abs(y - tGranite));
        } else if (y <= tSandstone) {
          float relY = (y - tGranite) / max(0.12, tSandstone - tGranite);
          float bed = 0.5 + 0.5 * sin((relY * 18.0 + sin(foldPhase) * 1.4) * 3.14159);
          vec3 ochre = vec3(0.84, 0.50, 0.24);
          vec3 rust = vec3(0.64, 0.33, 0.16);
          col = mix(rust, ochre, bed * 0.72 + grain * 0.28);
          contactDist = min(abs(y - tGranite), abs(y - tSandstone));
        } else if (y <= tLimestone) {
          float relY = (y - tSandstone) / max(0.12, tLimestone - tSandstone);
          float chalkBed = 0.5 + 0.5 * sin(relY * 22.0 + sin(foldPhase) * 1.1);
          float fossilBand = exp(-pow((relY - 0.52) / 0.12, 2.0)) * (0.55 + 0.45 * smoothstep(0.45, 0.75, fineGrain));
          col = mix(vec3(0.76, 0.72, 0.60), vec3(0.92, 0.88, 0.76), chalkBed * 0.7 + grain * 0.3);
          col = mix(col, vec3(0.88, 0.64, 0.26), fossilBand * 0.72);
          contactDist = min(abs(y - tSandstone), abs(y - tLimestone));
        } else if (y <= tShale) {
          float relY = (y - tLimestone) / max(0.12, tShale - tLimestone);
          float lam = 0.5 + 0.5 * sin(relY * 32.0 + grain * 2.5);
          col = mix(vec3(0.28, 0.34, 0.32), vec3(0.42, 0.48, 0.44), lam * 0.65 + grain * 0.35);
          contactDist = min(abs(y - tLimestone), abs(y - tShale));
        } else {
          float topFrac = clamp((tSurface - y) / max(0.15, tSurface - tShale), 0.0, 1.0);
          col = mix(vec3(0.44, 0.48, 0.28), vec3(0.62, 0.53, 0.35), smoothstep(0.0, 0.38, topFrac));
          col *= (0.9 + 0.2 * fineGrain);
          contactDist = abs(y - tShale);
        }

        float fwY = max(fwidth(y), 0.04);
        float contactLine = 1.0 - smoothstep(0.0, fwY * 1.5, contactDist);
        col = mix(col, vec3(0.08, 0.07, 0.09), contactLine * 0.68);

        float isSubSlab = 0.0;
        if (slabThick > 0.25 && y <= slabTop && y >= slabTop - slabThick && y < tBasalt + 0.35) {
          float slabMid = 1.0 - abs((y - (slabTop - slabThick * 0.5)) / (slabThick * 0.5));
          float slabEdge = 1.0 - smoothstep(0.0, 0.16, slabMid);
          vec3 coldBasalt = mix(vec3(0.12, 0.20, 0.34), vec3(0.22, 0.42, 0.64), slabEdge);
          col = mix(col, coldBasalt * (0.88 + 0.22 * grain), 0.94);
          isSubSlab = 1.0;
        }

        float isMagma = 0.0;
        if (magmaTemp > 0.12 && magmaH > ${BASE_DEPTH_KM.toFixed(2)} + 0.4) {
          float plumeWarp = (valueNoise(vec2(vUv.x * 16.0, y * 0.55 - uTime * 0.65)) - 0.5) * 1.35;
          float effTop = magmaH + plumeWarp * 0.7;
          if (y < effTop) {
            float depthInMagma = clamp((effTop - y) / 2.6, 0.0, 1.0);
            float heatCore = clamp(magmaTemp * (0.72 + 0.35 * valueNoise(vec2(vUv.x * 14.0, y * 0.9 - uTime * 1.4))), 0.0, 1.0);
            vec3 deepMagma = vec3(0.88, 0.16, 0.04);
            vec3 brightMagma = vec3(1.0, 0.58, 0.08);
            vec3 whiteHot = vec3(1.0, 0.93, 0.58);
            vec3 mCol = mix(deepMagma, brightMagma, smoothstep(0.15, 0.72, heatCore));
            mCol = mix(mCol, whiteHot, smoothstep(0.68, 1.0, heatCore) * (0.5 + 0.5 * depthInMagma));
            float blend = smoothstep(0.0, 0.38, effTop - y);
            col = mix(col, mCol, blend * 0.95);
            isMagma = blend;
          } else if (y < effTop + 0.65) {
            float halo = 1.0 - smoothstep(0.0, 0.65, y - effTop);
            col = mix(col, vec3(0.75, 0.22, 0.08), halo * magmaTemp * 0.42);
          }
        }

        if (uShowFaults > 0.5 && y > tMantle - 0.5 && isMagma < 0.25) {
          float du = 1.0 / uTexWidth;
          float shearOffset = (tSurface - y) * 0.011 * sign(strain + 0.001);
          float uShifted = vUv.x + shearOffset;
          float fL = sampleRow(uShifted - du, 2.0).w;
          float fC = sampleRow(uShifted, 2.0).w;
          float fR = sampleRow(uShifted + du, 2.0).w;
          float grad = abs(fR - fL) / (2.0 * du);
          float curv = abs(fR - 2.0 * fC + fL) / (du * du);
          float isRidge = 1.0 - smoothstep(18.0, 85.0, curv);
          float dash = step(0.28, fract((tSurface - y) * 1.15));
          float faultMask = smoothstep(3.4, 6.2, grad) * isRidge * (0.45 + 0.55 * dash);
          vec3 faultCol = strain >= 0.0 ? vec3(1.0, 0.84, 0.42) : vec3(0.42, 0.92, 1.0);
          col = mix(col, faultCol, faultMask * 0.72);
        }

        vec3 N = normalize(vWorldNormal);
        float faceShade = 0.74 + 0.26 * max(abs(dot(N, normalize(vec3(0.45, 0.5, 0.72)))), 0.0);
        float cutBoost = mix(0.86, 1.08, uIsCutFace);
        float bottomAO = mix(0.62, 1.0, smoothstep(${BASE_DEPTH_KM.toFixed(2)}, ${BASE_DEPTH_KM.toFixed(2)} + 3.2, y));
        float topRim = 1.0 - smoothstep(0.0, 0.22, tSurface - y);

        vec3 finalCol = col * mix(faceShade * cutBoost * bottomAO, 1.25, isMagma);
        finalCol += vec3(0.95, 0.76, 0.42) * topRim * 0.14 * uIsCutFace;

        // M11 Fence mode: crisp vertical golden-amber spine glow where X and Z walls intersect!
        if (uSliceMode == 3 && uIsCutFace > 0.5) {
          float spineDist = length(vNormXZ - uCornerCut);
          float spineGlow = 1.0 - smoothstep(0.0, 0.022, spineDist);
          finalCol += vec3(1.0, 0.82, 0.34) * spineGlow * 0.55;
        }

        float alpha = 1.0;
        if (uXrayMode > 0.5) {
          float keepSolid = max(isMagma, isSubSlab * 0.92);
          alpha = mix(isMantle ? 0.20 : 0.16, 0.98, keepSolid);
          finalCol = mix(finalCol * vec3(0.55, 0.85, 1.0), finalCol * 1.18, keepSolid);
        }

        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: true,
  });
}

/**
 * Custom GLSL Translucent Bathymetric Ocean Surface Shader clipped identically to the terrain
 * and bent seamlessly onto the M15 curved planetary shell.
 */
export function createOceanMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSliceMode: { value: 0 },
      uClipNormal: { value: new THREE.Vector2(1, 0) },
      uClipOffset: { value: 0.0 },
      uCornerCut: { value: new THREE.Vector2(0.1, 0.1) },
      uXrayMode: { value: 0.0 },
      uCurvature: { value: 0.0 },
      uLightDir: { value: new THREE.Vector3(0.58, 0.74, 0.35).normalize() },
    },
    vertexShader: /* glsl */ `
      uniform float uCurvature;
      attribute float aDepth;
      varying vec3 vWorldPos;
      varying vec2 vNormXZ;
      varying float vDepth;

      ${GLSL_SPHERICAL_BEND}

      void main() {
        vec4 flatWp = modelMatrix * vec4(position, 1.0);
        vNormXZ = flatWp.xz / ${WORLD_HALF_SIZE.toFixed(2)};
        vec3 bentPos = applySphericalBend(flatWp.xyz, uCurvature);
        vWorldPos = bentPos;
        vDepth = aDepth;
        gl_Position = projectionMatrix * viewMatrix * vec4(bentPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uSliceMode;
      uniform vec2 uClipNormal;
      uniform float uClipOffset;
      uniform vec2 uCornerCut;
      uniform float uXrayMode;
      uniform float uCurvature;
      uniform vec3 uLightDir;

      varying vec3 vWorldPos;
      varying vec2 vNormXZ;
      varying float vDepth;

      void main() {
        if (vDepth <= 0.01) discard;

        if (uSliceMode == 1) {
          if (dot(vNormXZ, uClipNormal) - uClipOffset > 0.0) discard;
        } else if (uSliceMode == 2) {
          if (vNormXZ.x > uCornerCut.x && vNormXZ.y > uCornerCut.y) discard;
        }

        float w1 = sin(vNormXZ.x * 34.0 + uTime * 1.45 + vNormXZ.y * 14.0);
        float w2 = cos(vNormXZ.y * 28.0 - uTime * 1.15 - vNormXZ.x * 19.0);
        vec3 localUp = uCurvature > 0.0005
          ? normalize(vec3(vWorldPos.x, vWorldPos.y + ${SPHERICAL_MIN_RADIUS.toFixed(2)} / uCurvature, vWorldPos.z))
          : vec3(0.0, 1.0, 0.0);
        vec3 N = normalize(localUp + vec3((w1 + w2) * 0.025, 0.0, (w1 - w2) * 0.025));
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 H = normalize(uLightDir + V);
        float spec = pow(max(dot(N, H), 0.0), 64.0);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

        float dT = clamp(vDepth / 4.8, 0.0, 1.0);
        vec3 shelf = vec3(0.11, 0.62, 0.72);
        vec3 pelagic = vec3(0.04, 0.24, 0.46);
        vec3 abyss = vec3(0.02, 0.09, 0.24);

        vec3 col = mix(shelf, pelagic, smoothstep(0.0, 0.35, dT));
        col = mix(col, abyss, smoothstep(0.35, 1.0, dT));

        float foam = 1.0 - smoothstep(0.01, 0.18, vDepth);
        col = mix(col, vec3(0.75, 0.95, 1.0), foam * 0.55);
        col += vec3(0.55, 0.82, 0.98) * fresnel * 0.32 + vec3(0.95, 0.98, 1.0) * spec * 0.42;

        float baseAlpha = mix(0.54, 0.84, smoothstep(0.0, 0.55, dT));
        float alpha = mix(baseAlpha, 0.14, uXrayMode);
        if (uSliceMode == 3) alpha *= 0.28;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * M07 — True 3D Volumetric Magma Chamber & Rising Diapir Shader (with M15 spherical curvature).
 */
export function createVolumetricMagmaMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.92 },
      uCurvature: { value: 0.0 },
      uSliceMode: { value: 0 },
      uClipNormal: { value: new THREE.Vector2(1, 0) },
      uClipOffset: { value: 0.0 },
      uCornerCut: { value: new THREE.Vector2(0.1, 0.1) },
    },
    vertexShader: /* glsl */ `
      uniform float uCurvature;
      attribute float aTemp;
      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying vec2 vNormXZ;
      varying float vTemp;

      ${GLSL_SPHERICAL_BEND}

      void main() {
        vec4 flatWp = modelMatrix * vec4(position, 1.0);
        vNormXZ = flatWp.xz / ${WORLD_HALF_SIZE.toFixed(2)};
        vec3 bentPos = applySphericalBend(flatWp.xyz, uCurvature);
        vWorldPos = bentPos;
        vNormalDir = normalize(mat3(modelMatrix) * normal);
        vTemp = aTemp;
        gl_Position = projectionMatrix * viewMatrix * vec4(bentPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform int uSliceMode;
      uniform vec2 uClipNormal;
      uniform float uClipOffset;
      uniform vec2 uCornerCut;

      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying vec2 vNormXZ;
      varying float vTemp;

      void main() {
        if (uSliceMode == 1 && dot(vNormXZ, uClipNormal) - uClipOffset > 0.002) discard;
        if (uSliceMode == 2 && vNormXZ.x > uCornerCut.x + 0.002 && vNormXZ.y > uCornerCut.y + 0.002) discard;

        vec3 N = normalize(vNormalDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - abs(dot(N, V)), 2.2);

        float conv = 0.5 + 0.5 * sin(vWorldPos.y * 5.2 - uTime * 2.4 + sin(vWorldPos.x * 2.5 + vWorldPos.z * 2.5));
        float pulse = 0.88 + 0.12 * sin(uTime * 3.1 + vWorldPos.x * 1.9);
        float heat = clamp(vTemp * (0.78 + 0.35 * conv) * pulse, 0.0, 1.0);

        vec3 deepRed = vec3(0.84, 0.12, 0.03);
        vec3 moltenOrange = vec3(1.0, 0.48, 0.06);
        vec3 whiteGold = vec3(1.0, 0.94, 0.62);

        vec3 col = mix(deepRed, moltenOrange, smoothstep(0.15, 0.68, heat));
        col = mix(col, whiteGold, smoothstep(0.62, 1.0, heat) * 0.85 + fresnel * 0.45);

        float alpha = clamp((0.68 + 0.30 * heat + fresnel * 0.24) * uOpacity, 0.0, 0.96);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * M07 — True 3D Volumetric Plunging Cold Oceanic Slab Ribbon Shader (with M15 spherical curvature).
 */
export function createVolumetricSlabMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.85 },
      uCurvature: { value: 0.0 },
      uSliceMode: { value: 0 },
      uClipNormal: { value: new THREE.Vector2(1, 0) },
      uClipOffset: { value: 0.0 },
      uCornerCut: { value: new THREE.Vector2(0.1, 0.1) },
    },
    vertexShader: /* glsl */ `
      uniform float uCurvature;
      attribute float aSlabDepth;
      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying vec2 vNormXZ;
      varying float vSlabDepth;

      ${GLSL_SPHERICAL_BEND}

      void main() {
        vec4 flatWp = modelMatrix * vec4(position, 1.0);
        vNormXZ = flatWp.xz / ${WORLD_HALF_SIZE.toFixed(2)};
        vec3 bentPos = applySphericalBend(flatWp.xyz, uCurvature);
        vWorldPos = bentPos;
        vNormalDir = normalize(mat3(modelMatrix) * normal);
        vSlabDepth = aSlabDepth;
        gl_Position = projectionMatrix * viewMatrix * vec4(bentPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      uniform int uSliceMode;
      uniform vec2 uClipNormal;
      uniform float uClipOffset;
      uniform vec2 uCornerCut;

      varying vec3 vWorldPos;
      varying vec3 vNormalDir;
      varying vec2 vNormXZ;
      varying float vSlabDepth;

      void main() {
        if (uSliceMode == 1 && dot(vNormXZ, uClipNormal) - uClipOffset > 0.002) discard;
        if (uSliceMode == 2 && vNormXZ.x > uCornerCut.x + 0.002 && vNormXZ.y > uCornerCut.y + 0.002) discard;

        vec3 N = normalize(vNormalDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - abs(dot(N, V)), 2.0);

        float depthNorm = clamp((-vSlabDepth - 3.0) / 10.5, 0.0, 1.0);
        float flowBand = 0.5 + 0.5 * sin(vSlabDepth * 3.8 + uTime * 1.4);

        vec3 shallowSlate = vec3(0.12, 0.36, 0.62);
        vec3 deepIndigo = vec3(0.24, 0.22, 0.68);
        vec3 rimCyan = vec3(0.36, 0.88, 1.0);

        vec3 col = mix(shallowSlate, deepIndigo, depthNorm);
        col += vec3(0.06, 0.16, 0.24) * flowBand;
        col = mix(col, rimCyan, fresnel * 0.72);

        float alpha = clamp((0.55 + 0.35 * fresnel) * uOpacity, 0.0, 0.92);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * M21 — Custom animated GLSL shader for 3D Asthenospheric Mantle Convection Ribbon Arrows.
 * Visualizes crimson upwelling plumes -> amber-orange lateral ridge push -> cyan cold slab pull
 * with flowing directional chevron arrowheads, Cake-Slicer clipping, and M15 spherical curvature.
 */
export function createMantleConvectionMaterial(ghostPass = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacityScale: { value: ghostPass ? 0.24 : 0.95 },
      uSliceMode: { value: 0 },
      uClipNormal: { value: new THREE.Vector2(1, 0) },
      uClipOffset: { value: 0.0 },
      uCornerCut: { value: new THREE.Vector2(0.1, 0.1) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec2 aRibbonUv;
      attribute vec2 aNormXZ;
      attribute float aPhase;

      varying vec3 vColor;
      varying vec2 vUv;
      varying vec2 vNormXZ;
      varying float vPhase;

      void main() {
        vColor = aColor;
        vUv = aRibbonUv;
        vNormXZ = aNormXZ;
        vPhase = aPhase;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacityScale;
      uniform int uSliceMode;
      uniform vec2 uClipNormal;
      uniform float uClipOffset;
      uniform vec2 uCornerCut;

      varying vec3 vColor;
      varying vec2 vUv;
      varying vec2 vNormXZ;
      varying float vPhase;

      void main() {
        if (uSliceMode == 1 && dot(vNormXZ, uClipNormal) - uClipOffset > 0.015) discard;
        if (uSliceMode == 2 && vNormXZ.x > uCornerCut.x + 0.015 && vNormXZ.y > uCornerCut.y + 0.015) discard;

        // Taper smoothly at streamline endpoints and feather edges across ribbon width
        float crossDist = abs(vUv.y - 0.5) * 2.0; // 0 at centerline, 1 at edge
        float coreBody = 1.0 - smoothstep(0.18, 1.0, crossDist);
        float endFade = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.90, vUv.x);

        // Animated directional chevron arrow pulses flowing along convection streamline (vUv.x increasing)
        float chevronOffset = crossDist * 0.34;
        float flowCoord = fract(vUv.x * 3.4 - uTime * 0.42 + vPhase - chevronOffset);
        float arrowHead = smoothstep(0.28, 0.72, flowCoord) * smoothstep(0.98, 0.76, flowCoord);
        float spineGlow = (1.0 - smoothstep(0.0, 0.36, crossDist)) * 0.45;

        vec3 hotHighlight = mix(vColor, vec3(1.0, 0.96, 0.88), arrowHead * 0.42);
        vec3 col = hotHighlight * (0.82 + 0.52 * arrowHead + spineGlow * 0.35);

        float alpha = (0.24 + 0.68 * arrowHead + spineGlow * 0.25) * coreBody * endFade * uOpacityScale;
        alpha = clamp(alpha, 0.0, 0.96);
        if (alpha < 0.015) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthTest: !ghostPass,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}



