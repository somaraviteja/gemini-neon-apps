import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  AcousticSimulationResult,
  DomeCausticResult,
  EigenMode,
  FloorHeatmapGrid,
  FloorHeatmapMetric,
  ReflectionPath,
  StochasticBounce,
} from '../sim/acoustics';
import {
  RoomConfig,
  SOURCE_PALETTE,
  Vec3,
  clampPointInsideRoom,
  getActiveSources,
  getCeilingHeightAt,
  getFanHalfWidths,
  getTreatmentGeometrySpec,
  getWallSplayDeg,
  isCoupledChamberEnabled,
} from '../sim/geometry';
import { MATERIALS, MaterialId, QRD_N7_SEQUENCE } from '../sim/materials';
import { Fdtd2DSolver, FdtdProbeSnapshot, FdtdWaveformType } from '../sim/fdtd';

export type EigenmodeVizMode = 'slices' | 'volumetric';
export type CameraMode = 'orbit' | 'walk';

export interface SoundfieldLayerVisibility {
  wavefronts: boolean;
  rays: boolean;
  rayMaxOrder: 1 | 2 | 3;
  eigenmodeHeatmap: boolean;
  eigenmodeMode: EigenmodeVizMode;
  eigenmodeAnimate: boolean;
  eigenmodeSliceY: number; // 0..1 normalized room height
  eigenmodeSliceX: boolean;
  eigenmodeCutaway: number; // 0.08..1.0 volumetric cutaway Z depth
  baffleHighlight: boolean;
  floorHeatmap: boolean;
  floorHeatmapMetric: FloorHeatmapMetric;
  fdtdWave: boolean;
}

interface SourceActorEntry {
  index: number;
  group: THREE.Group;
  coreMesh: THREE.Mesh;
  haloMesh: THREE.Mesh;
  dropLine: THREE.Line;
  colorHex: string;
}

interface ActiveWavefront {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  origin: THREE.Vector3;
  sourceId: string;
  ageSec: number;
  maxAgeSec: number;
  strength: number;
  speedScale: number;
  spawnedImpacts: Set<number>;
}

interface ActiveBounceRing {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  maxScale: number;
}

interface WallMeshEntry {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  baseOpacity: number;
  inwardNormal: THREE.Vector3;
  center: THREE.Vector3;
  doubleSided: boolean;
}

export interface SceneCallbacks {
  onMoveSource: (sourceIndex: number, pos: Vec3) => void;
  onMoveListener: (pos: Vec3) => void;
  onWalkUpdate?: (pos: Vec3, yawDeg: number) => void;
  onCameraModeChange?: (mode: CameraMode) => void;
}

const ORDER_COLORS = [
  0xfdf3d0, // Order 0: Direct (warm ivory-gold)
  0x38e8ff, // Order 1: First bounce (luminous cyan)
  0xffad42, // Order 2: Second bounce (amber)
  0xc084fc, // Order 3: Third bounce (electric violet)
];

/**
 * Generates crisp procedural architectural surface textures (zero external assets).
 */
function createMaterialTexture(pattern: string, baseHex: string, edgeHex: string): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = edgeHex;

  if (pattern === 'timber') {
    ctx.globalAlpha = 0.22;
    for (let y = 0; y < size; y += 16) {
      ctx.fillStyle = y % 32 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.06)';
      ctx.fillRect(0, y, size, 16);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
  } else if (pattern === 'veined') {
    ctx.globalAlpha = 0.2;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 8; i++) {
      ctx.beginPath();
      let x = (i * 41) % size;
      ctx.moveTo(x, 0);
      for (let y = 0; y <= size; y += 32) {
        x += Math.sin(y * 0.04 + i * 1.7) * 18;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  } else if (pattern === 'poured') {
    ctx.globalAlpha = 0.18;
    ctx.lineWidth = 1;
    for (let y = 0; y < size; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
    for (let x = 32; x < size; x += 64) {
      for (let y = 32; y < size; y += 64) {
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  } else if (pattern === 'pleated') {
    for (let x = 0; x < size; x += 14) {
      const grad = ctx.createLinearGradient(x, 0, x + 14, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0.28)');
      grad.addColorStop(0.5, 'rgba(255,255,255,0.10)');
      grad.addColorStop(1, 'rgba(0,0,0,0.28)');
      ctx.fillStyle = grad;
      ctx.fillRect(x, 0, 14, size);
    }
  } else if (pattern === 'wedges') {
    ctx.globalAlpha = 0.3;
    const step = 16;
    for (let x = 0; x < size; x += step) {
      for (let y = 0; y < size; y += step) {
        ctx.fillStyle = (x + y) % (step * 2) === 0 ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.08)';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + step, y);
        ctx.lineTo(x + step * 0.5, y + step);
        ctx.closePath();
        ctx.fill();
      }
    }
  } else if (pattern === 'glass') {
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 1.5;
    for (let x = 0; x <= size; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, size);
      ctx.stroke();
    }
    for (let y = 0; y <= size; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
    // Subtle diagonal glass specular reflection streak
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, 'rgba(255,255,255,0.0)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.12)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.needsUpdate = true;
  return tex;
}

const EIGENMODE_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const EIGENMODE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uRoomDims;
  uniform vec3 uModeN;
  uniform float uPhase;
  uniform float uOpacity;

  varying vec3 vWorldPos;
  varying vec2 vUv;

  void main() {
    vec3 uvw = vec3(
      clamp((vWorldPos.x + uRoomDims.x * 0.5) / max(0.1, uRoomDims.x), 0.0, 1.0),
      clamp(vWorldPos.y / max(0.1, uRoomDims.y), 0.0, 1.0),
      clamp((vWorldPos.z + uRoomDims.z * 0.5) / max(0.1, uRoomDims.z), 0.0, 1.0)
    );

    float pi = 3.14159265359;
    float spatial = cos(uModeN.x * pi * uvw.x) * cos(uModeN.y * pi * uvw.y) * cos(uModeN.z * pi * uvw.z);
    float val = spatial * uPhase;
    float absVal = abs(val);

    // Acoustic pressure palette:
    // Positive (+1): warm radiant amber/crimson
    // Zero (nodal null): translucent dark slate
    // Negative (-1): deep electric cyan/cobalt
    vec3 posColor = mix(vec3(0.95, 0.52, 0.14), vec3(1.0, 0.24, 0.36), smoothstep(0.4, 1.0, absVal));
    vec3 negColor = mix(vec3(0.08, 0.62, 0.92), vec3(0.32, 0.92, 1.0), smoothstep(0.4, 1.0, absVal));
    vec3 baseCol = val >= 0.0 ? posColor : negColor;

    // Crisp pressure iso-contour rings at |spatial| = 0.0, 0.35, 0.70
    float isoZero = 1.0 - smoothstep(0.0, 0.045, abs(spatial));
    float isoMid = 1.0 - smoothstep(0.0, 0.032, abs(abs(spatial) - 0.5));

    vec3 col = mix(baseCol, vec3(0.95, 0.98, 1.0), isoMid * 0.45);
    col = mix(col, vec3(0.35, 0.45, 0.60), isoZero * 0.65);

    float alpha = (smoothstep(0.04, 0.85, absVal) * 0.72 + isoZero * 0.24 + isoMid * 0.22) * uOpacity;
    gl_FragColor = vec4(col, alpha);
  }
`;

// M14: Real-Time 3D Volumetric Ray-Marched Standing-Wave Pressure Field
const EIGENMODE_VOLUMETRIC_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const EIGENMODE_VOLUMETRIC_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uBoxMin;
  uniform vec3 uBoxMax;
  uniform vec3 uRoomDims;     // (W, springline H, L)
  uniform vec3 uHalfRoom;     // (W*0.5, 0.0, L*0.5)
  uniform vec3 uWaveK;        // Precomputed k = PI * mode / (W, Heff, L)
  uniform float uInvDiag;     // Precomputed 1.0 / length(uBoxMax - uBoxMin)
  uniform float uStepScale;   // Adaptive step budget scale (1.0 GPU, ~0.68 software GL)
  uniform float uCeilingStyle; // 0=flat, 1=sloped, 2=vaulted, 3=dome
  uniform float uCeilingRise;
  uniform float uPhase;
  uniform float uCutDepth;    // 0.08..1.0 cutaway depth along Z (-L/2 -> +L/2)
  uniform float uOpacity;

  varying vec3 vWorldPos;

  float getVolCeilY(float x, float z) {
    float H = uRoomDims.y;
    if (uCeilingStyle < 1.5) {
      float t = clamp((0.5 * uRoomDims.z - z) / max(0.1, uRoomDims.z), 0.0, 1.0);
      return H + uCeilingRise * t;
    }
    if (uCeilingStyle > 2.5) {
      float nx = x / max(0.1, uRoomDims.x * 0.5);
      float nz = z / max(0.1, uRoomDims.z * 0.5);
      return H + uCeilingRise * max(0.0, 1.0 - (nx * nx + nz * nz));
    }
    float absX = abs(clamp(x / max(0.1, uRoomDims.x * 0.5), -1.0, 1.0));
    return absX <= 0.5
      ? H + uCeilingRise * (1.0 - 0.56 * absX)
      : H + uCeilingRise * (1.44 * (1.0 - absX));
  }

  void main() {
    vec3 ro = cameraPosition;
    vec3 rd = normalize(vWorldPos - cameraPosition);

    float cutZ = mix(uBoxMin.z + 0.05, uBoxMax.z, clamp(uCutDepth, 0.08, 1.0));
    vec3 bMin = uBoxMin;
    vec3 bMax = vec3(uBoxMax.x, uBoxMax.y, cutZ);

    vec3 invD = 1.0 / (rd + sign(rd + 1e-7) * 1e-6);
    vec3 t0s = (bMin - ro) * invD;
    vec3 t1s = (bMax - ro) * invD;
    vec3 tSmall = min(t0s, t1s);
    vec3 tBig = max(t0s, t1s);

    float tEnter = max(max(tSmall.x, tSmall.y), tSmall.z);
    float tExit = min(min(tBig.x, tBig.y), tBig.z);
    float tStart = max(0.0, tEnter);
    float marchDist = tExit - tStart;
    if (marchDist <= 1e-4) discard;

    // Adaptive lightweight step budget (10..24 steps) keeps software & integrated WebGL smooth
    const int MAX_STEPS = 24;
    float targetSteps = ceil(marchDist * uInvDiag * 26.0 * uStepScale);
    int stepCount = int(clamp(targetSteps, 10.0, 24.0));
    float stepLen = marchDist / float(stepCount);
    float normStep = stepLen * uInvDiag;

    // Lightweight screen-space dither prevents slicing artifacts
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

    vec3 stepVec = rd * stepLen;
    vec3 p = ro + rd * (tStart + jitter * stepLen);
    vec3 phasePos = (p + uHalfRoom) * uWaveK;
    vec3 phaseStep = stepVec * uWaveK;

    vec3 accumRgb = vec3(0.0);
    float accumA = 0.0;
    bool hasCutPlane = uCutDepth < 0.985;
    bool checkCeil = uCeilingStyle > 0.5 && uCeilingRise > 0.01;
    float cutThresh = stepLen * 1.15;

    for (int i = 0; i < MAX_STEPS; i++) {
      if (i >= stepCount) break;

      if (!checkCeil || p.y <= uRoomDims.y || p.y <= getVolCeilY(p.x, p.z)) {
        vec3 cs = cos(phasePos);
        float spatial = cs.x * cs.y * cs.z;
        float val = spatial * uPhase;
        float absVal = abs(val);
        bool onCut = hasCutPlane && abs(p.z - cutZ) < cutThresh;

        if (absVal > 0.16 || onCut) {
          float hiMix = smoothstep(0.45, 0.98, absVal);
          vec3 lobeCol = val >= 0.0
            ? mix(vec3(1.0, 0.72, 0.26), vec3(1.0, 0.34, 0.24), hiMix)
            : mix(vec3(0.12, 0.80, 1.0), vec3(0.48, 0.96, 1.0), hiMix);

          float coreDensity = smoothstep(0.24, 0.96, absVal);
          float dIso = (absVal - 0.54) * 10.5;
          float isoShell = 1.0 / (1.0 + dIso * dIso * 1.6);
          vec3 sampleCol = mix(lobeCol, vec3(0.98, 0.99, 1.0), isoShell * 0.34);
          float sampleA = (coreDensity * 2.9 + isoShell * 1.85) * normStep * 3.05;

          if (onCut) {
            float cutIso = 1.0 - smoothstep(0.0, 0.055, abs(abs(spatial) - 0.5));
            float cutNode = 1.0 - smoothstep(0.0, 0.045, abs(spatial));
            sampleCol = mix(sampleCol, vec3(1.0, 0.98, 0.92), cutIso * 0.65);
            sampleCol = mix(sampleCol, vec3(0.42, 0.54, 0.72), cutNode * 0.45);
            sampleA = max(sampleA, smoothstep(0.08, 0.85, absVal) * 0.46 + cutIso * 0.32);
          }

          sampleA = min(sampleA, 0.62);
          float remain = 1.0 - accumA;
          accumRgb += remain * sampleCol * sampleA;
          accumA += remain * sampleA;
          if (accumA > 0.92) break;
        }
      }

      p += stepVec;
      phasePos += phaseStep;
    }

    if (accumA < 0.008) discard;
    gl_FragColor = vec4(accumRgb / accumA, min(accumA * uOpacity, 0.92));
  }
`;

const WAVEFRONT_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WAVEFRONT_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uAlpha;
  uniform vec3 uBoundsMin;
  uniform vec3 uBoundsMax;
  uniform vec3 uRoomDims;
  uniform vec2 uFanHalfWidths; // (hwFront, hwBack)
  uniform float uCeilingStyle; // 0=flat, 1=sloped, 2=vaulted, 3=dome
  uniform float uCeilingRise;

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying vec3 vWorldPos;

  float getHalfWidthAtZ(float z) {
    float hl = max(0.1, uRoomDims.z * 0.5);
    float u = clamp((z + hl) / (2.0 * hl), 0.0, 1.0);
    return mix(uFanHalfWidths.x, uFanHalfWidths.y, u);
  }

  float getCeilY(float x, float z) {
    float H = uRoomDims.y;
    if (uCeilingStyle < 0.5 || uCeilingRise < 0.01) return H;
    if (uCeilingStyle < 1.5) {
      float t = clamp((0.5 * uRoomDims.z - z) / max(0.1, uRoomDims.z), 0.0, 1.0);
      return H + uCeilingRise * t;
    }
    if (uCeilingStyle > 2.5) {
      float hw = max(0.1, uFanHalfWidths.x);
      float hl = max(0.1, uRoomDims.z * 0.5);
      float r2 = (x / hw) * (x / hw) + (z / hl) * (z / hl);
      return H + uCeilingRise * max(0.0, 1.0 - r2);
    }
    float absX = abs(clamp(x / max(0.1, getHalfWidthAtZ(z)), -1.0, 1.0));
    if (absX <= 0.5) {
      return H + uCeilingRise * (1.0 - 0.28 * (absX / 0.5));
    }
    return H + uCeilingRise * (0.72 * (1.0 - (absX - 0.5) / 0.5));
  }

  void main() {
    // Clip wavefront shell precisely inside the architectural room envelope (including Fan-Hall splay & sloped/vaulted/dome ceilings)
    float hwZ = getHalfWidthAtZ(vWorldPos.z);
    if (abs(vWorldPos.x) > hwZ + 0.04) discard;
    if (vWorldPos.z < uBoundsMin.z - 0.04 || vWorldPos.z > uBoundsMax.z + 0.04) discard;
    float ceilY = getCeilY(vWorldPos.x, vWorldPos.z);
    if (vWorldPos.y < uBoundsMin.y - 0.04 || vWorldPos.y > ceilY + 0.04) discard;

    float fresnel = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewDir))), 2.2);
    float core = 0.08 + fresnel * 0.92;
    gl_FragColor = vec4(uColor, core * uAlpha);
  }
`;

function sampleHeatmapRGB(
  metric: FloorHeatmapMetric,
  tRaw: number
): [number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw));
  const stops: Array<[number, [number, number, number]]> =
    metric === 'c80'
      ? [
          [0.0, [22, 24, 72]],
          [0.28, [20, 92, 148]],
          [0.55, [28, 186, 168]],
          [0.8, [168, 224, 96]],
          [1.0, [255, 208, 86]],
        ]
      : metric === 'strengthG'
      ? [
          [0.0, [20, 14, 56]],
          [0.28, [110, 26, 128]],
          [0.55, [212, 64, 114]],
          [0.8, [252, 148, 66]],
          [1.0, [255, 238, 160]],
        ]
      : metric === 'sti'
      ? [
          // IEC 60268-16 STI palette: Bad (deep crimson) -> Poor (orange-red) -> Fair (amber) -> Good (lime) -> Excellent (vivid emerald)
          [0.0, [175, 26, 44]],
          [0.3, [235, 68, 68]],
          [0.5, [245, 166, 35]],
          [0.72, [120, 214, 74]],
          [1.0, [16, 204, 132]],
        ]
      : [
          [0.0, [14, 46, 112]],
          [0.32, [34, 142, 198]],
          [0.55, [62, 198, 182]],
          [0.78, [248, 168, 56]],
          [1.0, [242, 62, 92]],
        ];

  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t <= t1) {
      const f = (t - t0) / Math.max(1e-5, t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

export class ResonanceScene3D {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;

  private roomGroup = new THREE.Group();
  private rayGroup = new THREE.Group();
  private causticGroup = new THREE.Group();
  private wavefrontGroup = new THREE.Group();
  private eigenmodeGroup = new THREE.Group();
  private floorHeatmapGroup = new THREE.Group();
  private fdtdGroup = new THREE.Group();
  private markerGroup = new THREE.Group();
  private gridGroup = new THREE.Group();

  private wallEntries: WallMeshEntry[] = [];
  private materialTextures = new Map<MaterialId, THREE.CanvasTexture>();

  // Draggable Multi-Source Ensemble (1..4) & Listener actors
  private sourceActors: SourceActorEntry[] = [];
  private listenerActor = new THREE.Group();
  private listenerDropLine!: THREE.Line;

  // Eigenmode shader slices & M14 Volumetric 3D ray-marched cube
  private eigenSliceYMesh!: THREE.Mesh;
  private eigenSliceXMesh!: THREE.Mesh;
  private eigenShaderMat!: THREE.ShaderMaterial;
  private eigenVolMesh!: THREE.Mesh;
  private eigenVolMat!: THREE.ShaderMaterial;

  // M19 & M25 Real-time 2D FDTD Wave Diffraction floor overlay + multi-frequency probe
  private fdtdSolver: Fdtd2DSolver | null = null;
  private fdtdSignature = '';
  private fdtdMesh: THREE.Mesh | null = null;
  private fdtdTex: THREE.DataTexture | null = null;
  private fdtdRgba: Uint8Array | null = null;
  private fdtdAutoPulseAge = 0;
  private fdtdWaveform: FdtdWaveformType = 'gaussian';
  private fdtdFreqHz = 120;

  // M29 Real-Time WebGL & FDTD performance telemetry counters
  private fdtdStepsWindow = 0;
  private fdtdWindowStartMs = performance.now();
  private fdtdStepsPerSec = 0;
  private lastDrawCalls = 0;
  private lastTriangles = 0;

  // M18 First-Person Architectural Walkthrough Camera state
  private cameraMode: CameraMode = 'orbit';
  private savedOrbitPos = new THREE.Vector3(16, 11.5, 19);
  private savedOrbitTarget = new THREE.Vector3(0, 3.2, 0);
  private hasSavedOrbit = false;
  private walkPos = new THREE.Vector3(0, 1.65, 2.0);
  private walkYawDeg = 0;
  private walkPitchRad = 0;
  private walkKeys = new Set<string>();
  private walkDragging = false;
  private walkLastClientX = 0;
  private walkLastClientY = 0;
  private walkLastEmitTime = 0;
  private walkLastEmitPos = new THREE.Vector3();
  private walkLastEmitYaw = 0;
  private boundKeyDown!: (ev: KeyboardEvent) => void;
  private boundKeyUp!: (ev: KeyboardEvent) => void;
  private boundWindowBlur!: () => void;

  // M12 Parabolic Dome Caustic animated nodes
  private causticCoreMesh: THREE.Mesh | null = null;
  private causticRingA: THREE.Mesh | null = null;
  private causticRingB: THREE.Mesh | null = null;

  // M16 Audience Floor-Plane Acoustic Heatmap plane & procedural texture
  private floorHeatmapCanvas: HTMLCanvasElement;
  private floorHeatmapTex: THREE.CanvasTexture;
  private floorHeatmapMesh: THREE.Mesh;

  // Animated photon pulses traveling along reflection paths
  private photonMesh: THREE.Points | null = null;
  private activeStochastic: StochasticBounce[] = [];

  // Wavefront & bounce ring pools
  private wavefronts: ActiveWavefront[] = [];
  private bounceRings: ActiveBounceRing[] = [];
  private sharedSphereGeo = new THREE.SphereGeometry(1, 36, 24);
  private sharedRingGeo = new THREE.RingGeometry(0.18, 0.28, 24);

  // Dragging interaction state
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private dragTarget: 'source' | 'listener' | null = null;
  private dragSourceIndex = 0;
  private dragPlane = new THREE.Plane();
  private dragStartY = 0;
  private dragVertical = false;
  private dragLastClientY = 0;

  private currentConfig: RoomConfig | null = null;
  private currentSim: AcousticSimulationResult | null = null;
  private activeModeN = new THREE.Vector3(1, 0, 1);

  // M23: Smooth guided-tour camera transition tween state
  private camTween: {
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    elapsed: number;
    duration: number;
  } | null = null;

  private layers: SoundfieldLayerVisibility = {
    wavefronts: true,
    rays: true,
    rayMaxOrder: 2,
    eigenmodeHeatmap: true,
    eigenmodeMode: 'slices',
    eigenmodeAnimate: true,
    eigenmodeSliceY: 0.34,
    eigenmodeSliceX: true,
    eigenmodeCutaway: 0.88,
    baffleHighlight: true,
    floorHeatmap: false,
    floorHeatmapMetric: 'c80',
    fdtdWave: false,
  };

  private callbacks: SceneCallbacks;
  private clock = new THREE.Clock();
  private elapsedTime = 0;
  private audioLevel = 0;
  private rafId = 0;
  private frameTimerId: number | null = null;
  private disposed = false;
  private isSoftwareGl = false;
  private emaFrameMs = 12;
  private resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#070a10');
    this.scene.fog = new THREE.FogExp2('#070a10', 0.0115);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(44, w / h, 0.1, 200);
    this.camera.position.set(16, 11.5, 19);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    try {
      const gl = this.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '') : '';
      this.isSoftwareGl = /swiftshader|llvmpipe|software|mesa offscreen/i.test(rName);
    } catch {
      this.isSoftwareGl = false;
    }
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5)
    );
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 68;
    this.controls.target.set(0, 3.2, 0);
    this.controls.addEventListener('start', () => {
      this.camTween = null;
    });

    // M16: Initialize floor acoustic heatmap canvas texture & mesh
    this.floorHeatmapCanvas = document.createElement('canvas');
    this.floorHeatmapCanvas.width = 256;
    this.floorHeatmapCanvas.height = 256;
    this.floorHeatmapTex = new THREE.CanvasTexture(this.floorHeatmapCanvas);
    this.floorHeatmapTex.minFilter = THREE.LinearFilter;
    this.floorHeatmapTex.magFilter = THREE.LinearFilter;
    const hmMat = new THREE.MeshBasicMaterial({
      map: this.floorHeatmapTex,
      transparent: true,
      opacity: 0.84,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.floorHeatmapMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), hmMat);
    this.floorHeatmapMesh.rotation.x = -Math.PI / 2;
    this.floorHeatmapMesh.position.y = 0.032;
    this.floorHeatmapGroup.add(this.floorHeatmapMesh);
    this.floorHeatmapGroup.visible = false;
    this.fdtdGroup.visible = false;

    this.setupLighting();
    this.setupStudioBlueprintFloor();
    this.setupActors();
    this.setupEigenmodeSlices();

    this.scene.add(this.gridGroup);
    this.scene.add(this.roomGroup);
    this.scene.add(this.floorHeatmapGroup);
    this.scene.add(this.fdtdGroup);
    this.scene.add(this.eigenmodeGroup);
    this.scene.add(this.rayGroup);
    this.scene.add(this.causticGroup);
    this.scene.add(this.wavefrontGroup);
    this.scene.add(this.markerGroup);

    this.bindPointerInteraction();
    this.bindWalkthroughKeyboard();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.animate();
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight(0xcbe2ff, 0x181c28, 0.85);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff1dc, 1.15);
    key.position.set(18, 28, 16);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x4fd1ff, 0.55);
    rim.position.set(-20, 14, -18);
    this.scene.add(rim);
  }

  private setupStudioBlueprintFloor(): void {
    // Subtle obsidian drafting deck beneath the room
    const deckGeo = new THREE.CircleGeometry(46, 64);
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0x0b1019,
      roughness: 0.92,
      metalness: 0.08,
    });
    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.y = -0.04;
    this.gridGroup.add(deck);

    // Fine 1-meter architectural blueprint grid
    const fineGrid = new THREE.GridHelper(60, 60, 0x1e2c42, 0x131d2d);
    fineGrid.position.y = -0.02;
    this.gridGroup.add(fineGrid);

    // Major 5-meter drafting lines
    const majorGrid = new THREE.GridHelper(60, 12, 0x2d4363, 0x1e2f48);
    majorGrid.position.y = -0.015;
    this.gridGroup.add(majorGrid);
  }

  private setupActors(): void {
    // 4-Source Spatial Ensemble Pool (M07: Amber, Emerald, Rose, Violet)
    const coreGeo = new THREE.IcosahedronGeometry(0.35, 2);
    const haloGeo = new THREE.TorusGeometry(0.56, 0.026, 12, 48);
    const hitGeo = new THREE.SphereGeometry(0.85, 12, 12);

    this.sourceActors = SOURCE_PALETTE.map((entry, idx) => {
      const col = new THREE.Color(entry.colorHex);
      const group = new THREE.Group();

      const coreMat = new THREE.MeshStandardMaterial({
        color: col.clone().lerp(new THREE.Color(0xffffff), 0.22),
        emissive: col,
        emissiveIntensity: idx === 0 ? 1.45 : 1.2,
        roughness: 0.2,
        metalness: 0.28,
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      coreMesh.name = `drag-source-${idx}`;
      group.add(coreMesh);

      const haloMat = new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.8,
      });
      const haloMesh = new THREE.Mesh(haloGeo, haloMat);
      haloMesh.rotation.x = Math.PI / 2;
      group.add(haloMesh);

      const srcHit = new THREE.Mesh(hitGeo, new THREE.MeshBasicMaterial({ visible: false }));
      srcHit.name = `drag-source-${idx}`;
      group.add(srcHit);

      // Primary and secondary lights add warm architectural bounce illumination
      if (idx < 2) {
        const srcLight = new THREE.PointLight(col, idx === 0 ? 3.0 : 1.6, 14, 1.5);
        group.add(srcLight);
      }

      const dropLine = this.makeDropLine(col.getHex());
      group.visible = idx === 0;
      dropLine.visible = idx === 0;

      this.markerGroup.add(dropLine);
      this.markerGroup.add(group);

      return {
        index: idx,
        group,
        coreMesh,
        haloMesh,
        dropLine,
        colorHex: entry.colorHex,
      };
    });

    // Listener Binaural Head Marker (crisp architectural cyan/silver)
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xcdefff,
      emissive: 0x1ca3d8,
      emissiveIntensity: 0.55,
      roughness: 0.25,
      metalness: 0.45,
    });
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 24, 18), headMat);
    head.scale.set(0.88, 1.06, 0.96);
    head.name = 'drag-listener';
    this.listenerActor.add(head);

    // Left (cyan) / Right (warm amber) acoustic ear capsules so 0-360° head yaw is immediately legible
    const leftEarMat = new THREE.MeshStandardMaterial({
      color: 0x43e5ff,
      emissive: 0x22b8e8,
      emissiveIntensity: 0.95,
      roughness: 0.2,
    });
    const rightEarMat = new THREE.MeshStandardMaterial({
      color: 0xffb84d,
      emissive: 0xe68a1e,
      emissiveIntensity: 0.9,
      roughness: 0.2,
    });
    const earGeo = new THREE.CylinderGeometry(0.095, 0.095, 0.15, 16);
    earGeo.rotateZ(Math.PI / 2);
    const leftEar = new THREE.Mesh(earGeo, leftEarMat);
    leftEar.position.set(-0.31, 0, 0);
    const rightEar = new THREE.Mesh(earGeo, rightEarMat);
    rightEar.position.set(0.31, 0, 0);
    this.listenerActor.add(leftEar, rightEar);

    // Forward listening gaze cone (-Z in local space)
    const coneGeo = new THREE.ConeGeometry(0.18, 0.42, 16);
    coneGeo.rotateX(-Math.PI / 2);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0x5ce8ff,
      transparent: true,
      opacity: 0.55,
      wireframe: false,
    });
    const gaze = new THREE.Mesh(coneGeo, coneMat);
    gaze.position.set(0, 0, -0.46);
    this.listenerActor.add(gaze);

    // Listener base halo ring
    const lstHalo = new THREE.Mesh(
      new THREE.TorusGeometry(0.52, 0.022, 12, 40),
      new THREE.MeshBasicMaterial({ color: 0x38e8ff, transparent: true, opacity: 0.65 })
    );
    lstHalo.rotation.x = Math.PI / 2;
    lstHalo.position.y = -0.25;
    this.listenerActor.add(lstHalo);

    const lstHit = new THREE.Mesh(
      new THREE.SphereGeometry(0.85, 12, 12),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    lstHit.name = 'drag-listener';
    this.listenerActor.add(lstHit);

    this.listenerDropLine = this.makeDropLine(0x38e8ff);
    this.markerGroup.add(this.listenerDropLine);
    this.markerGroup.add(this.listenerActor);
  }

  private makeDropLine(colorHex: number): THREE.Line {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
    ]);
    const mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.45,
    });
    return new THREE.Line(geo, mat);
  }

  private setupEigenmodeSlices(): void {
    this.eigenShaderMat = new THREE.ShaderMaterial({
      vertexShader: EIGENMODE_VERTEX_SHADER,
      fragmentShader: EIGENMODE_FRAGMENT_SHADER,
      uniforms: {
        uRoomDims: { value: new THREE.Vector3(10, 6, 12) },
        uModeN: { value: new THREE.Vector3(1, 0, 1) },
        uPhase: { value: 1.0 },
        uOpacity: { value: 0.85 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });

    this.eigenSliceYMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.eigenShaderMat);
    this.eigenSliceYMesh.rotation.x = -Math.PI / 2;

    this.eigenSliceXMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.eigenShaderMat);
    this.eigenSliceXMesh.rotation.y = Math.PI / 2;

    // M14: Ray-marched 3D Volumetric Standing-Wave Pressure Field Cube (BackSide works outside & inside room!)
    this.eigenVolMat = new THREE.ShaderMaterial({
      vertexShader: EIGENMODE_VOLUMETRIC_VERTEX_SHADER,
      fragmentShader: EIGENMODE_VOLUMETRIC_FRAGMENT_SHADER,
      uniforms: {
        uBoxMin: { value: new THREE.Vector3(-5, 0, -6) },
        uBoxMax: { value: new THREE.Vector3(5, 6, 6) },
        uRoomDims: { value: new THREE.Vector3(10, 6, 12) },
        uHalfRoom: { value: new THREE.Vector3(5, 0, 6) },
        uWaveK: { value: new THREE.Vector3(Math.PI / 10, 0, Math.PI / 12) },
        uInvDiag: { value: 1 / Math.hypot(10, 6, 12) },
        uStepScale: { value: this.isSoftwareGl ? 0.48 : 1.0 },
        uCeilingStyle: { value: 0.0 },
        uCeilingRise: { value: 0.0 },
        uPhase: { value: 1.0 },
        uCutDepth: { value: 0.88 },
        uOpacity: { value: 0.92 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.NormalBlending,
    });
    this.eigenVolMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), this.eigenVolMat);
    this.eigenVolMesh.visible = false;

    this.eigenmodeGroup.add(this.eigenSliceYMesh, this.eigenSliceXMesh, this.eigenVolMesh);
  }

  private getMaterialTexture(matId: MaterialId): THREE.CanvasTexture {
    const cached = this.materialTextures.get(matId);
    if (cached) return cached;
    const mat = MATERIALS[matId];
    const tex = createMaterialTexture(mat.pattern, mat.colorHex, mat.edgeHex);
    this.materialTextures.set(matId, tex);
    return tex;
  }

  public setLayers(partial: Partial<SoundfieldLayerVisibility>): void {
    const wasFdtdOn = this.layers.fdtdWave;
    this.layers = { ...this.layers, ...partial };
    this.eigenmodeGroup.visible = this.layers.eigenmodeHeatmap;
    this.rayGroup.visible = this.layers.rays;
    this.causticGroup.visible = this.layers.rays;
    this.wavefrontGroup.visible = this.layers.wavefronts;
    this.floorHeatmapGroup.visible = this.layers.floorHeatmap;
    this.fdtdGroup.visible = this.layers.fdtdWave;

    if (this.currentConfig && this.currentSim) {
      this.updateEigenmodeSliceGeometry();
      this.rebuildReflectionRays(this.currentSim.reflections);
      if (this.layers.fdtdWave) {
        this.syncFdtdSolver(this.currentConfig);
        if (!wasFdtdOn) {
          this.pulseFdtdWave(1.0);
        }
      }
    }
  }

  private syncVolumetricWaveK(): void {
    const W = Math.max(0.1, this.currentConfig?.width ?? 10);
    const Heff = Math.max(0.1, this.currentSim?.geometry.effectiveHeight ?? 6);
    const L = Math.max(0.1, this.currentConfig?.length ?? 12);
    this.eigenVolMat.uniforms.uWaveK.value.set(
      (Math.PI * this.activeModeN.x) / W,
      (Math.PI * this.activeModeN.y) / Heff,
      (Math.PI * this.activeModeN.z) / L
    );
  }

  public setSelectedEigenmode(mode: EigenMode | null): void {
    if (mode) {
      this.activeModeN.set(mode.nx, mode.ny, mode.nz);
      this.eigenShaderMat.uniforms.uModeN.value.set(mode.nx, mode.ny, mode.nz);
      this.syncVolumetricWaveK();
    }
  }

  public setAudioLevel(level: number): void {
    this.audioLevel = level;
  }

  /**
   * M18: Get active camera navigation mode ('orbit' cutaway vs 'walk' first-person ear-level walkthrough).
   */
  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  /**
   * M18: Switch cleanly between Architectural Cutaway Orbit and First-Person Walkthrough mode.
   */
  public setCameraMode(mode: CameraMode): void {
    if (mode === this.cameraMode) return;
    const dom = this.renderer.domElement;

    if (mode === 'walk') {
      this.savedOrbitPos.copy(this.camera.position);
      this.savedOrbitTarget.copy(this.controls.target);
      this.hasSavedOrbit = true;

      this.cameraMode = 'walk';
      this.controls.enabled = false;
      this.dragTarget = null;
      this.walkKeys.clear();
      this.walkDragging = false;

      if (this.currentConfig) {
        const clamped = clampPointInsideRoom(this.currentConfig, this.currentConfig.listener, 0.55);
        const ceilY = getCeilingHeightAt(this.currentConfig, clamped.x, clamped.z);
        const eyeY = Math.max(1.2, Math.min(ceilY - 0.45, clamped.y));
        this.walkPos.set(clamped.x, eyeY, clamped.z);
        this.walkYawDeg = ((this.currentConfig.listenerYawDeg % 360) + 360) % 360;
        this.walkPitchRad = 0;
        this.walkLastEmitPos.copy(this.walkPos);
        this.walkLastEmitYaw = this.walkYawDeg;
        this.applyWalkCameraTransform();
      }

      // Hide listener avatar while camera is positioned inside the listener's ears
      this.listenerActor.visible = false;
      this.listenerDropLine.visible = false;
      dom.style.cursor = 'grab';
    } else {
      this.cameraMode = 'orbit';
      this.walkKeys.clear();
      this.walkDragging = false;
      this.listenerActor.visible = true;
      this.listenerDropLine.visible = true;

      this.camera.rotation.order = 'XYZ';
      if (this.hasSavedOrbit) {
        this.camera.position.copy(this.savedOrbitPos);
        this.controls.target.copy(this.savedOrbitTarget);
      } else if (this.currentConfig) {
        this.frameRoom(this.currentConfig);
      }
      this.controls.enabled = true;
      this.controls.update();
      dom.style.cursor = 'default';
    }
  }

  private applyWalkCameraTransform(): void {
    this.camera.position.copy(this.walkPos);
    this.camera.rotation.order = 'YXZ';
    const yawRad = (this.walkYawDeg * Math.PI) / 180;
    this.camera.rotation.set(this.walkPitchRad, -yawRad, 0);
  }

  /**
   * M19 & M25: Rebuild or synchronize the 2D FDTD wave solver whenever room envelope, splay,
   * materials, baffle, bass traps, or source/listener positions change.
   */
  private syncFdtdSolver(config: RoomConfig): void {
    const tr = config.treatments;
    const sig = [
      config.width.toFixed(2),
      config.length.toFixed(2),
      getWallSplayDeg(config).toFixed(1),
      config.materials.left,
      config.materials.right,
      config.materials.front,
      config.materials.back,
      config.baffle.enabled ? 1 : 0,
      config.baffle.xNorm.toFixed(3),
      config.baffle.zNorm.toFixed(3),
      config.baffle.widthFrac.toFixed(3),
      config.baffle.angleDeg.toFixed(1),
      config.baffle.material,
      tr?.cornerBassTraps ? 1 : 0,
    ].join('|');

    const activeSources = getActiveSources(config).map((s) => ({
      x: s.position.x,
      z: s.position.z,
      gain: s.gain,
    }));

    if (this.fdtdSolver && sig === this.fdtdSignature) {
      this.fdtdSolver.setProbePosition(config.listener.x, config.listener.z);
      this.fdtdSolver.setExcitation({
        waveform: this.fdtdWaveform,
        freqHz: this.fdtdFreqHz,
        sources: activeSources,
        amplitude: 1.85,
      });
      return;
    }

    this.fdtdSignature = sig;
    this.fdtdSolver = new Fdtd2DSolver(config, { maxGridDim: 80, courant: 0.64 });
    this.fdtdSolver.setProbePosition(config.listener.x, config.listener.z);
    this.fdtdSolver.setExcitation({
      waveform: this.fdtdWaveform,
      freqHz: this.fdtdFreqHz,
      sources: activeSources,
      amplitude: 1.85,
    });
    const { nx, nz } = this.fdtdSolver;

    if (this.fdtdTex) {
      this.fdtdTex.dispose();
      this.fdtdTex = null;
    }
    this.clearGroup(this.fdtdGroup);

    this.fdtdRgba = new Uint8Array(nx * nz * 4);
    this.fdtdTex = new THREE.DataTexture(this.fdtdRgba, nx, nz, THREE.RGBAFormat);
    this.fdtdTex.flipY = true;
    this.fdtdTex.minFilter = THREE.LinearFilter;
    this.fdtdTex.magFilter = THREE.LinearFilter;
    this.fdtdTex.needsUpdate = true;

    const mat = new THREE.MeshBasicMaterial({
      map: this.fdtdTex,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.fdtdMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    this.fdtdMesh.rotation.x = -Math.PI / 2;
    this.fdtdMesh.position.set(0, 0.06, 0);
    this.fdtdMesh.renderOrder = 3;
    this.fdtdMesh.scale.set(this.fdtdSolver.width * 0.992, this.fdtdSolver.length * 0.992, 1);
    this.fdtdGroup.add(this.fdtdMesh);
    this.fdtdGroup.visible = this.layers.fdtdWave;

    if (this.layers.fdtdWave) {
      this.pulseFdtdWave(1.0);
    }
  }

  /**
   * M25: Set FDTD source waveform ('gaussian' | 'sine' | 'ricker') & excitation frequency (Hz).
   */
  public setFdtdExcitation(waveform: FdtdWaveformType, freqHz: number, retrigger = true): void {
    const changedWaveform = waveform !== this.fdtdWaveform;
    this.fdtdWaveform = waveform;
    this.fdtdFreqHz = Math.max(18, freqHz);

    if (!this.currentConfig) return;
    if (!this.fdtdSolver && this.layers.fdtdWave) {
      this.syncFdtdSolver(this.currentConfig);
    }
    if (!this.fdtdSolver) return;

    const activeSources = getActiveSources(this.currentConfig).map((s) => ({
      x: s.position.x,
      z: s.position.z,
      gain: s.gain,
    }));
    this.fdtdSolver.setProbePosition(this.currentConfig.listener.x, this.currentConfig.listener.z);
    this.fdtdSolver.setExcitation({
      waveform: this.fdtdWaveform,
      freqHz: this.fdtdFreqHz,
      sources: activeSources,
      amplitude: 1.85,
    });
    if (changedWaveform) {
      this.fdtdSolver.reset();
    }
    if (retrigger && this.layers.fdtdWave) {
      this.fdtdSolver.triggerExcitation(1.0);
      this.fdtdSolver.step(this.fdtdWaveform === 'gaussian' ? 40 : 120);
      this.fdtdAutoPulseAge = 0;
      this.updateFdtdTexture();
    }
  }

  /** M25: Whether the 2D FDTD wave overlay & virtual probe mic are actively running */
  public isFdtdRunning(): boolean {
    return this.layers.fdtdWave && this.fdtdSolver !== null;
  }

  /** M25: Read live virtual probe microphone waveform p(t) & Radix-2 FFT spectrum */
  public getFdtdProbeSnapshot(): FdtdProbeSnapshot | null {
    return this.fdtdSolver ? this.fdtdSolver.getProbeSpectrum() : null;
  }

  /**
   * M19 & M25: Trigger active FDTD excitation waveform at active source(s).
   */
  public pulseFdtdWave(strength = 1.0, sourceIndex?: number): void {
    if (!this.currentConfig) return;
    if (!this.fdtdSolver) {
      this.syncFdtdSolver(this.currentConfig);
    }
    if (!this.fdtdSolver) return;

    const activeSources = getActiveSources(this.currentConfig).map((s) => ({
      x: s.position.x,
      z: s.position.z,
      gain: s.gain,
    }));
    this.fdtdSolver.setProbePosition(this.currentConfig.listener.x, this.currentConfig.listener.z);
    this.fdtdSolver.setExcitation({
      waveform: this.fdtdWaveform,
      freqHz: this.fdtdFreqHz,
      sources: activeSources,
      amplitude: 1.85,
    });
    const scale = Math.max(0.55, Math.min(1.8, strength));
    this.fdtdSolver.triggerExcitation(scale, sourceIndex);
    this.fdtdSolver.step(this.fdtdWaveform === 'gaussian' ? 18 : 64);
    this.fdtdAutoPulseAge = 0;
    this.updateFdtdTexture();
  }

  private updateFdtdTexture(): void {
    if (!this.fdtdSolver || !this.fdtdRgba || !this.fdtdTex) return;
    const p = this.fdtdSolver.pCurr;
    const solid = this.fdtdSolver.solid;
    const rgba = this.fdtdRgba;
    const len = p.length;

    for (let i = 0; i < len; i++) {
      const o = i * 4;
      if (solid[i] === 2) {
        // Exterior outside splayed Fan-Shaped Hall wall -> completely transparent
        rgba[o] = 0;
        rgba[o + 1] = 0;
        rgba[o + 2] = 0;
        rgba[o + 3] = 0;
        continue;
      }
      if (solid[i] === 1) {
        // Highlight solid acoustic baffle footprint cleanly on the wave plane
        rgba[o] = 255;
        rgba[o + 1] = 196;
        rgba[o + 2] = 92;
        rgba[o + 3] = 220;
        continue;
      }

      // High-contrast perceptual pressure gain so faint diffracted waves behind the baffle stay vivid
      const raw = p[i];
      const absRaw = Math.abs(raw);
      if (absRaw < 0.0025) {
        rgba[o] = 0;
        rgba[o + 1] = 0;
        rgba[o + 2] = 0;
        rgba[o + 3] = 0;
        continue;
      }
      const mag = Math.min(1.0, Math.tanh(absRaw * 9.5));
      const crest = Math.pow(mag, 0.58);
      const hot = Math.max(0, (mag - 0.55) / 0.45);

      if (raw >= 0) {
        // Positive pressure (+P): radiant amber-gold with incandescent crest
        rgba[o] = 255;
        rgba[o + 1] = Math.round(168 + hot * 82);
        rgba[o + 2] = Math.round(48 + hot * 175);
      } else {
        // Negative pressure (-P): luminous electric cyan with crisp crest
        rgba[o] = Math.round(32 + hot * 165);
        rgba[o + 1] = Math.round(216 + hot * 39);
        rgba[o + 2] = 255;
      }
      rgba[o + 3] = Math.round(Math.min(248, crest * 245));
    }

    this.fdtdTex.needsUpdate = true;
  }

  /**
   * M16: Paint the 2D Audience Floor-Plane Acoustic Heatmap directly onto the 3D floor overlay texture
   * with smooth bilinear interpolation and subtle iso-dB contour lines.
   */
  public updateFloorHeatmap(grid: FloorHeatmapGrid | null): void {
    if (!grid || !this.layers.floorHeatmap) {
      this.floorHeatmapGroup.visible = false;
      return;
    }

    this.floorHeatmapGroup.visible = true;
    this.floorHeatmapMesh.scale.set(grid.width * 0.988, grid.length * 0.988, 1);
    this.floorHeatmapMesh.position.set(0, 0.034, 0);

    const cw = this.floorHeatmapCanvas.width;
    const ch = this.floorHeatmapCanvas.height;
    const ctx = this.floorHeatmapCanvas.getContext('2d')!;
    const img = ctx.createImageData(cw, ch);
    const data = img.data;

    const { nx, nz, values, minVal, maxVal, metric } = grid;
    const isSti = metric === 'sti';
    const span = Math.max(isSti ? 0.05 : 0.5, maxVal - minVal);
    const contourStep = isSti ? 0.1 : metric === 'modalBass' ? 3.0 : 2.5;
    const contourTol = isSti ? 0.005 : 0.09;

    for (let py = 0; py < ch; py++) {
      // PlaneGeometry rotated -pi/2 around X maps canvas top (py=0) to -Z (front stage) and bottom (py=ch-1) to +Z (rear)
      const fz = (py / (ch - 1)) * (nz - 1);
      const iz0 = Math.min(nz - 1, Math.floor(fz));
      const iz1 = Math.min(nz - 1, iz0 + 1);
      const tz = fz - iz0;

      for (let px = 0; px < cw; px++) {
        const fx = (px / (cw - 1)) * (nx - 1);
        const ix0 = Math.min(nx - 1, Math.floor(fx));
        const ix1 = Math.min(nx - 1, ix0 + 1);
        const tx = fx - ix0;

        const v00 = values[iz0 * nx + ix0];
        const v10 = values[iz0 * nx + ix1];
        const v01 = values[iz1 * nx + ix0];
        const v11 = values[iz1 * nx + ix1];
        const v0 = v00 * (1 - tx) + v10 * tx;
        const v1 = v01 * (1 - tx) + v11 * tx;
        const val = v0 * (1 - tz) + v1 * tz;

        // For STI, anchor color scale to IEC 60268-16 absolute thresholds [0.15..0.88] so green ALWAYS = clear speech & red ALWAYS = muddy
        const norm = isSti ? (val - 0.15) / 0.73 : (val - minVal) / span;
        const [r, g, b] = sampleHeatmapRGB(metric, norm);

        // Crisp subtle iso-contour bands
        const mod = Math.abs(((val % contourStep) + contourStep) % contourStep);
        const distContour = Math.min(mod, contourStep - mod);
        const isContour = distContour < contourTol;
        const boost = isContour ? 36 : 0;

        // Soft edge vignette so heatmap blends architecturally into floor brass border
        const ex = Math.min(px / 10, (cw - 1 - px) / 10, 1);
        const ey = Math.min(py / 10, (ch - 1 - py) / 10, 1);
        const edgeAlpha = Math.min(ex, ey);

        const idx = (py * cw + px) * 4;
        data[idx] = Math.min(255, r + boost);
        data[idx + 1] = Math.min(255, g + boost);
        data[idx + 2] = Math.min(255, b + boost);
        data[idx + 3] = Math.round((isContour ? 235 : 204) * edgeAlpha);
      }
    }

    ctx.putImageData(img, 0, 0);
    this.floorHeatmapTex.needsUpdate = true;
  }

  public frameRoom(config: RoomConfig): void {
    this.camTween = null;
    if (this.cameraMode === 'walk') {
      this.setCameraMode('orbit');
      this.callbacks.onCameraModeChange?.('orbit');
    }
    const maxDim = Math.max(config.width, config.length, config.height + config.ceilingRise);
    const dist = Math.max(11, maxDim * 1.18);
    this.camera.position.set(dist * 0.72, Math.max(6, config.height * 0.92 + 3.5), dist * 0.78);
    this.controls.target.set(0, (config.height + config.ceilingRise * 0.35) * 0.42, 0);
    this.controls.update();
  }

  /**
   * M23: Smooth cubic ease-in-out architectural camera transition for guided acoustic museum chapters.
   */
  public animateCameraTo(position: Vec3, target: Vec3, durationSec = 0.85): void {
    if (this.cameraMode === 'walk') {
      this.setCameraMode('orbit');
      this.callbacks.onCameraModeChange?.('orbit');
    }
    this.camTween = {
      startPos: this.camera.position.clone(),
      endPos: new THREE.Vector3(position.x, position.y, position.z),
      startTarget: this.controls.target.clone(),
      endTarget: new THREE.Vector3(target.x, target.y, target.z),
      elapsed: 0,
      duration: Math.max(0.15, durationSec),
    };
  }

  /**
   * Synchronize the 3D scene with the latest RoomConfig & AcousticSimulationResult.
   */
  public updateSimulation(config: RoomConfig, sim: AcousticSimulationResult): void {
    this.currentConfig = config;
    this.currentSim = sim;
    this.activeStochastic = sim.stochasticBounces;

    this.rebuildRoomArchitecture(config, sim);
    this.updateActorsTransform(config);
    this.rebuildReflectionRays(sim.reflections);
    this.rebuildDomeCaustic(sim.domeCaustic);
    this.updateEigenmodeSliceGeometry();
    if (this.layers.fdtdWave) {
      this.syncFdtdSolver(config);
    }
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) {
          (obj as THREE.Mesh).geometry.dispose();
        }
        const mat = (obj as THREE.Mesh).material;
        if (mat) {
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      });
    }
  }

  private rebuildRoomArchitecture(config: RoomConfig, sim: AcousticSimulationResult): void {
    this.clearGroup(this.roomGroup);
    this.wallEntries = [];

    for (const plane of sim.geometry.planes) {
      const matDef = MATERIALS[plane.material];
      const tex = this.getMaterialTexture(plane.material);

      // Build triangulated fan geometry from polygon vertices
      const verts = plane.vertices;
      const positions: number[] = [];
      const uvs: number[] = [];

      const scaleUv = 0.25;
      for (let i = 1; i < verts.length - 1; i++) {
        const tri = [verts[0], verts[i], verts[i + 1]];
        for (const v of tri) {
          positions.push(v.x, v.y, v.z);
          // Project onto tangent basis for crisp non-stretched architectural textures
          const relX = v.x - plane.center.x;
          const relY = v.y - plane.center.y;
          const relZ = v.z - plane.center.z;
          const u =
            (relX * plane.tangentU.x + relY * plane.tangentU.y + relZ * plane.tangentU.z) *
            scaleUv;
          const vt =
            (relX * plane.tangentV.x + relY * plane.tangentV.y + relZ * plane.tangentV.z) *
            scaleUv;
          uvs.push(u, vt);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.computeVertexNormals();

      const isFloor = plane.surfaceId === 'floor';
      const isBaffle = plane.surfaceId === 'baffle';

      const baseOpacity = isFloor
        ? Math.min(0.86, matDef.opacity + 0.42)
        : isBaffle
        ? Math.min(0.88, matDef.opacity + 0.48)
        : matDef.opacity;

      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(matDef.colorHex),
        map: tex,
        transparent: true,
        opacity: baseOpacity,
        roughness: matDef.roughness,
        metalness: matDef.metalness,
        side: THREE.DoubleSide,
        depthWrite: isFloor || isBaffle,
      });

      const mesh = new THREE.Mesh(geo, mat);
      this.roomGroup.add(mesh);

      this.wallEntries.push({
        mesh,
        material: mat,
        baseOpacity,
        inwardNormal: new THREE.Vector3(plane.normal.x, plane.normal.y, plane.normal.z),
        center: new THREE.Vector3(plane.center.x, plane.center.y, plane.center.z),
        doubleSided: isFloor || isBaffle,
      });

      // Architectural wireframe perimeter outline
      const edgePts: THREE.Vector3[] = [];
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        edgePts.push(new THREE.Vector3(a.x, a.y, a.z), new THREE.Vector3(b.x, b.y, b.z));
      }
      const edgeGeo = new THREE.BufferGeometry().setFromPoints(edgePts);
      const edgeMat = new THREE.LineBasicMaterial({
        color: isBaffle ? 0xffb84d : new THREE.Color(matDef.edgeHex),
        transparent: true,
        opacity: isBaffle ? 0.92 : isFloor ? 0.55 : 0.42,
      });
      this.roomGroup.add(new THREE.LineSegments(edgeGeo, edgeMat));

      // Add tactile architectural diffuser ribs & mounting posts on the interior baffle
      if (isBaffle && verts.length === 4) {
        const bottomA = new THREE.Vector3(verts[0].x, verts[0].y, verts[0].z);
        const bottomB = new THREE.Vector3(verts[1].x, verts[1].y, verts[1].z);
        const bh = verts[2].y;
        const ribPts: THREE.Vector3[] = [];
        const numRibs = 7;
        for (let r = 1; r < numRibs; r++) {
          const t = r / numRibs;
          const p = new THREE.Vector3().lerpVectors(bottomA, bottomB, t);
          ribPts.push(new THREE.Vector3(p.x, 0.05, p.z), new THREE.Vector3(p.x, bh - 0.05, p.z));
        }
        const ribGeo = new THREE.BufferGeometry().setFromPoints(ribPts);
        const ribMat = new THREE.LineBasicMaterial({
          color: 0xffd280,
          transparent: true,
          opacity: 0.45,
        });
        this.roomGroup.add(new THREE.LineSegments(ribGeo, ribMat));
      }
    }

    // Subtle floor perimeter brass framing strips for architectural polish (tapered when Fan-Shaped Hall is active)
    const { hwFront, hwBack } = getFanHalfWidths(config);
    const hl = config.length * 0.5;
    const framePts = [
      new THREE.Vector3(-hwFront, 0.015, -hl),
      new THREE.Vector3(hwFront, 0.015, -hl),
      new THREE.Vector3(hwBack, 0.015, hl),
      new THREE.Vector3(-hwBack, 0.015, hl),
      new THREE.Vector3(-hwFront, 0.015, -hl),
    ];
    const frameGeo = new THREE.BufferGeometry().setFromPoints(framePts);
    const frameMat = new THREE.LineBasicMaterial({
      color: 0xd9a85b,
      transparent: true,
      opacity: 0.72,
    });
    this.roomGroup.add(new THREE.Line(frameGeo, frameMat));

    // M12: Smooth glowing architectural meridian ribs & latitude rings on Parabolic Dome ceiling
    if (config.ceilingStyle === 'dome' && config.ceilingRise > 0.15) {
      const hwDome = hwFront;
      const ribMat = new THREE.LineBasicMaterial({
        color: 0xf4a2c8,
        transparent: true,
        opacity: 0.42,
      });
      // 4 parabolic arches passing through apex
      for (let a = 0; a < 4; a++) {
        const phi = (a * Math.PI) / 4;
        const pts: THREE.Vector3[] = [];
        for (let s = -16; s <= 16; s++) {
          const r = s / 16;
          const x = hwDome * r * Math.cos(phi);
          const z = hl * r * Math.sin(phi);
          const y = config.height + config.ceilingRise * Math.max(0, 1 - r * r);
          pts.push(new THREE.Vector3(x, y, z));
        }
        this.roomGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ribMat));
      }
      // 2 concentric elliptical latitude rings
      for (const rRing of [0.5, 0.98]) {
        const pts: THREE.Vector3[] = [];
        const yRing = config.height + config.ceilingRise * Math.max(0, 1 - rRing * rRing);
        for (let s = 0; s <= 48; s++) {
          const theta = (s / 48) * Math.PI * 2;
          pts.push(new THREE.Vector3(hwDome * rRing * Math.cos(theta), yRing, hl * rRing * Math.sin(theta)));
        }
        this.roomGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ribMat));
      }
    }

    // M24: Coupled Stone Reverberation Chamber behind rear acoustic coupling aperture
    if (isCoupledChamberEnabled(config)) {
      this.buildCoupledChamber3D(config);
    }

    // M13: Physical 3D Modular Acoustic Treatments
    this.buildAcousticTreatments3D(config);
  }

  /**
   * M24: Render an acoustically coupled translucent marble/stone reverberation chamber
   * attached behind the rear (+Z) wall with a glowing acoustic coupling aperture portal.
   */
  private buildCoupledChamber3D(config: RoomConfig): void {
    const { hwBack } = getFanHalfWidths(config);
    const hl = config.length * 0.5;
    const chW = Math.max(2.6, Math.min(hwBack * 1.45, config.width * 0.78));
    const chH = Math.max(2.2, Math.min(config.height * 0.92, config.height - 0.15));
    const chD = Math.max(2.8, Math.min(8.5, config.length * 0.34));

    const marbleTex = this.getMaterialTexture('marble');
    const chamberGeo = new THREE.BoxGeometry(chW, chH, chD);
    const chamberMat = new THREE.MeshStandardMaterial({
      color: 0xb8c4d6,
      map: marbleTex,
      transparent: true,
      opacity: 0.24,
      roughness: 0.22,
      metalness: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const chamberMesh = new THREE.Mesh(chamberGeo, chamberMat);
    chamberMesh.position.set(0, chH * 0.5, hl + chD * 0.5);
    this.roomGroup.add(chamberMesh);

    // Crisp architectural outline & stone floor perimeter of the coupled chamber
    const edges = new THREE.EdgesGeometry(chamberGeo);
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.62,
    });
    const wire = new THREE.LineSegments(edges, edgeMat);
    wire.position.copy(chamberMesh.position);
    this.roomGroup.add(wire);

    // Luminous acoustic coupling aperture portal framed directly on the rear wall (z = +hl)
    const apW = chW * 0.62;
    const apH = chH * 0.62;
    const apCenterY = Math.max(apH * 0.5 + 0.35, chH * 0.52);
    const apZ = hl + 0.025;

    const apFill = new THREE.Mesh(
      new THREE.PlaneGeometry(apW, apH),
      new THREE.MeshBasicMaterial({
        color: 0x38e8ff,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    apFill.position.set(0, apCenterY, apZ);
    this.roomGroup.add(apFill);

    const apFramePts = [
      new THREE.Vector3(-apW * 0.5, apCenterY - apH * 0.5, apZ),
      new THREE.Vector3(apW * 0.5, apCenterY - apH * 0.5, apZ),
      new THREE.Vector3(apW * 0.5, apCenterY + apH * 0.5, apZ),
      new THREE.Vector3(-apW * 0.5, apCenterY + apH * 0.5, apZ),
      new THREE.Vector3(-apW * 0.5, apCenterY - apH * 0.5, apZ),
    ];
    this.roomGroup.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(apFramePts),
        new THREE.LineBasicMaterial({
          color: 0xffb84d,
          transparent: true,
          opacity: 0.9,
        })
      )
    );
  }

  /**
   * M13: Render physical 3D Corner Bass Traps (4x), Suspended Acoustic Ceiling Cloud + cables,
   * and 7-well Schroeder QRD N=7 Back-Wall Diffuser inside the room.
   */
  private buildAcousticTreatments3D(config: RoomConfig): void {
    const spec = getTreatmentGeometrySpec(config);
    const { hwFront, hwBack } = getFanHalfWidths(config);
    const hl = config.length * 0.5;

    // 1. 4x Tri-Corner Superchunk Porous Bass Traps
    if (spec.bassTraps.enabled) {
      const leg = spec.bassTraps.legWidth;
      const h = spec.bassTraps.height;
      const trapMat = new THREE.MeshStandardMaterial({
        color: 0x262f3e,
        roughness: 0.92,
        metalness: 0.06,
      });
      const trimMat = new THREE.LineBasicMaterial({
        color: 0xe6b566,
        transparent: true,
        opacity: 0.72,
      });

      const corners: Array<{ cx: number; cz: number; sx: number; sz: number }> = [
        { cx: -hwFront, cz: -hl, sx: 1, sz: 1 },
        { cx: hwFront, cz: -hl, sx: -1, sz: 1 },
        { cx: hwBack, cz: hl, sx: -1, sz: -1 },
        { cx: -hwBack, cz: hl, sx: 1, sz: -1 },
      ];

      for (const c of corners) {
        // Right-triangle footprint in (X, Z) inset slightly from room walls
        const p0 = new THREE.Vector3(c.cx + c.sx * 0.02, 0, c.cz + c.sz * 0.02);
        const p1 = new THREE.Vector3(c.cx + c.sx * leg, 0, c.cz + c.sz * 0.02);
        const p2 = new THREE.Vector3(c.cx + c.sx * 0.02, 0, c.cz + c.sz * leg);

        const q0 = new THREE.Vector3(p0.x, h, p0.z);
        const q1 = new THREE.Vector3(p1.x, h, p1.z);
        const q2 = new THREE.Vector3(p2.x, h, p2.z);

        const verts = [
          // Exposed diagonal hypotenuse face (facing into room)
          p1, p2, q2, p1, q2, q1,
          // Wall-side faces + top cap
          p0, p1, q1, p0, q1, q0,
          p0, q0, q2, p0, q2, p2,
          q0, q1, q2,
        ];
        const posArr = new Float32Array(verts.length * 3);
        verts.forEach((v, idx) => {
          posArr[idx * 3] = v.x;
          posArr[idx * 3 + 1] = v.y;
          posArr[idx * 3 + 2] = v.z;
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, trapMat);
        this.roomGroup.add(mesh);

        // Brass vertical corner trim & horizontal acoustic fabric slat ribs on exposed diagonal face
        const ribPts: THREE.Vector3[] = [
          p1, q1, p2, q2, q1, q2, p1, p2,
        ];
        const slatCount = Math.max(4, Math.floor(h / 0.65));
        for (let s = 1; s < slatCount; s++) {
          const sy = (s / slatCount) * h;
          ribPts.push(new THREE.Vector3(p1.x, sy, p1.z), new THREE.Vector3(p2.x, sy, p2.z));
        }
        const ribGeo = new THREE.BufferGeometry().setFromPoints(ribPts);
        this.roomGroup.add(new THREE.LineSegments(ribGeo, trimMat));
      }
    }

    // 2. Suspended Broadband Mineral-Wool Acoustic Ceiling Cloud + 4 steel aircraft cables
    if (spec.ceilingCloud.enabled) {
      const cc = spec.ceilingCloud;
      const thickness = 0.12;
      const cloudGeo = new THREE.BoxGeometry(cc.width, thickness, cc.length);
      const cloudMat = new THREE.MeshStandardMaterial({
        color: 0x2a3444,
        roughness: 0.88,
        metalness: 0.12,
      });
      const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
      cloudMesh.position.set(cc.centerX, cc.y, cc.centerZ);
      this.roomGroup.add(cloudMesh);

      // Luminous anodized perimeter bezel
      const edgesGeo = new THREE.EdgesGeometry(cloudGeo);
      const edgesMat = new THREE.LineBasicMaterial({
        color: 0x52e0ff,
        transparent: true,
        opacity: 0.78,
      });
      const cloudWire = new THREE.LineSegments(edgesGeo, edgesMat);
      cloudWire.position.copy(cloudMesh.position);
      this.roomGroup.add(cloudWire);

      // 4 slender vertical hanger cables up to ceiling/dome surface
      const cablePts: THREE.Vector3[] = [];
      const dx = cc.width * 0.44;
      const dz = cc.length * 0.44;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const cx = cc.centerX + sx * dx;
          const cz = cc.centerZ + sz * dz;
          const ceilY = Math.max(cc.y + 0.15, getCeilingHeightAt(config, cx, cz));
          cablePts.push(new THREE.Vector3(cx, cc.y + thickness * 0.5, cz), new THREE.Vector3(cx, ceilY, cz));
        }
      }
      const cableGeo = new THREE.BufferGeometry().setFromPoints(cablePts);
      const cableMat = new THREE.LineBasicMaterial({
        color: 0x94a8c4,
        transparent: true,
        opacity: 0.55,
      });
      this.roomGroup.add(new THREE.LineSegments(cableGeo, cableMat));
    }

    // 3. 7-Well Schroeder Quadratic-Residue Diffuser (QRD N=7, s_n = [0, 1, 4, 2, 2, 4, 1]) on Rear Wall (+Z)
    if (spec.qrdDiffuser.enabled) {
      const qrd = spec.qrdDiffuser;
      const numWells = QRD_N7_SEQUENCE.length;
      const wellWidth = qrd.width / numWells;
      const maxSeq = 4;

      const woodMat = new THREE.MeshStandardMaterial({
        color: 0xc2854b,
        roughness: 0.48,
        metalness: 0.08,
      });
      const wellBackMat = new THREE.MeshStandardMaterial({
        color: 0x8b5629,
        roughness: 0.58,
        metalness: 0.06,
      });
      const qrdEdgeMat = new THREE.LineBasicMaterial({
        color: 0xffd280,
        transparent: true,
        opacity: 0.72,
      });

      const zBack = qrd.zWall - 0.02;

      // Outer wooden frame (top, bottom, left, right rails)
      const frameThickness = 0.06;
      const topRail = new THREE.Mesh(
        new THREE.BoxGeometry(qrd.width + frameThickness * 2, frameThickness, qrd.maxDepth),
        woodMat
      );
      topRail.position.set(qrd.centerX, qrd.centerY + qrd.height * 0.5 + frameThickness * 0.5, zBack - qrd.maxDepth * 0.5);
      const botRail = new THREE.Mesh(
        new THREE.BoxGeometry(qrd.width + frameThickness * 2, frameThickness, qrd.maxDepth),
        woodMat
      );
      botRail.position.set(qrd.centerX, qrd.centerY - qrd.height * 0.5 - frameThickness * 0.5, zBack - qrd.maxDepth * 0.5);
      this.roomGroup.add(topRail, botRail);

      // 8 thin vertical well divider fins
      for (let i = 0; i <= numWells; i++) {
        const fx = qrd.centerX - qrd.width * 0.5 + i * wellWidth;
        const fin = new THREE.Mesh(
          new THREE.BoxGeometry(0.032, qrd.height, qrd.maxDepth),
          woodMat
        );
        fin.position.set(fx, qrd.centerY, zBack - qrd.maxDepth * 0.5);
        this.roomGroup.add(fin);
      }

      // 7 stepped well blocks matching QRD_N7_SEQUENCE = [0, 1, 4, 2, 2, 4, 1]
      // Higher s_n = deeper acoustic well cavity -> thinner backing block against rear wall
      for (let w = 0; w < numWells; w++) {
        const sVal = QRD_N7_SEQUENCE[w];
        const cavityDepth = (sVal / maxSeq) * (qrd.maxDepth * 0.82);
        const blockThickness = Math.max(0.035, qrd.maxDepth - cavityDepth);
        const wx = qrd.centerX - qrd.width * 0.5 + (w + 0.5) * wellWidth;
        const blockGeo = new THREE.BoxGeometry(wellWidth - 0.035, qrd.height - 0.02, blockThickness);
        const block = new THREE.Mesh(blockGeo, wellBackMat);
        block.position.set(wx, qrd.centerY, zBack - blockThickness * 0.5);
        this.roomGroup.add(block);

        const wire = new THREE.LineSegments(new THREE.EdgesGeometry(blockGeo), qrdEdgeMat);
        wire.position.copy(block.position);
        this.roomGroup.add(wire);
      }
    }
  }

  /**
   * M12: Render converging parabolic dome reflection rays and a pulsing 3D acoustic caustic focal spot.
   */
  private rebuildDomeCaustic(caustic: DomeCausticResult): void {
    this.clearGroup(this.causticGroup);
    this.causticCoreMesh = null;
    this.causticRingA = null;
    this.causticRingB = null;

    if (!caustic.active || caustic.rays.length === 0) return;

    const upPts: THREE.Vector3[] = [];
    const downPts: THREE.Vector3[] = [];
    const bouncePts: number[] = [];

    for (const r of caustic.rays) {
      upPts.push(new THREE.Vector3(r.start.x, r.start.y, r.start.z));
      upPts.push(new THREE.Vector3(r.bounce.x, r.bounce.y, r.bounce.z));
      downPts.push(new THREE.Vector3(r.bounce.x, r.bounce.y, r.bounce.z));
      downPts.push(new THREE.Vector3(r.end.x, r.end.y, r.end.z));
      bouncePts.push(r.bounce.x, r.bounce.y, r.bounce.z);
    }

    // Incident upward rays (soft warm amber)
    const upGeo = new THREE.BufferGeometry().setFromPoints(upPts);
    const upMat = new THREE.LineBasicMaterial({
      color: 0xffc86b,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.causticGroup.add(new THREE.LineSegments(upGeo, upMat));

    // Converging focused caustic rays (luminous rose-magenta)
    const downGeo = new THREE.BufferGeometry().setFromPoints(downPts);
    const downMat = new THREE.LineBasicMaterial({
      color: 0xf472b6,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.causticGroup.add(new THREE.LineSegments(downGeo, downMat));

    // Dome bounce highlights
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute('position', new THREE.Float32BufferAttribute(bouncePts, 3));
    const bMat = new THREE.PointsMaterial({
      color: 0xffa8d5,
      size: 0.24,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.causticGroup.add(new THREE.Points(bGeo, bMat));

    // Pulsing 3D Acoustic Caustic Focal Spot
    const fp = caustic.focalPoint;
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffd6ec,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.causticCoreMesh = new THREE.Mesh(new THREE.SphereGeometry(0.24, 18, 14), coreMat);
    this.causticCoreMesh.position.set(fp.x, fp.y, fp.z);
    this.causticGroup.add(this.causticCoreMesh);

    const ringMatA = new THREE.MeshBasicMaterial({
      color: 0xf472b6,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.causticRingA = new THREE.Mesh(new THREE.TorusGeometry(0.65, 0.025, 10, 40), ringMatA);
    this.causticRingA.position.set(fp.x, fp.y, fp.z);
    this.causticRingA.rotation.x = Math.PI / 2;
    this.causticGroup.add(this.causticRingA);

    const ringMatB = new THREE.MeshBasicMaterial({
      color: 0xffc86b,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.causticRingB = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.02, 10, 36), ringMatB);
    this.causticRingB.position.set(fp.x, fp.y, fp.z);
    this.causticGroup.add(this.causticRingB);

    // Subtle floor projection caustic glow ring right below the focal point
    const floorGlow = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 1.05, 32),
      new THREE.MeshBasicMaterial({
        color: 0xf472b6,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    floorGlow.rotation.x = -Math.PI / 2;
    floorGlow.position.set(fp.x, 0.045, fp.z);
    this.causticGroup.add(floorGlow);
  }

  private updateActorsTransform(config: RoomConfig): void {
    const activeSources = getActiveSources(config);
    const lst = clampPointInsideRoom(config, config.listener, 0.35);

    this.sourceActors.forEach((actor, idx) => {
      const srcNode = activeSources[idx];
      if (!srcNode) {
        actor.group.visible = false;
        actor.dropLine.visible = false;
        return;
      }
      const pos = clampPointInsideRoom(config, srcNode.position, 0.35);
      actor.group.visible = true;
      actor.dropLine.visible = true;
      actor.group.position.set(pos.x, pos.y, pos.z);

      const srcPos = actor.dropLine.geometry.attributes.position as THREE.BufferAttribute;
      srcPos.setXYZ(0, pos.x, 0.02, pos.z);
      srcPos.setXYZ(1, pos.x, pos.y, pos.z);
      srcPos.needsUpdate = true;
    });

    this.listenerActor.position.set(lst.x, lst.y, lst.z);
    this.listenerActor.rotation.y = (-config.listenerYawDeg * Math.PI) / 180;
    this.listenerActor.visible = this.cameraMode !== 'walk';
    this.listenerDropLine.visible = this.cameraMode !== 'walk';

    if (this.cameraMode === 'walk') {
      const clampedWalk = clampPointInsideRoom(config, config.listener, 0.55);
      const ceilY = getCeilingHeightAt(config, clampedWalk.x, clampedWalk.z);
      const eyeY = Math.max(1.2, Math.min(ceilY - 0.45, clampedWalk.y));
      this.walkPos.set(clampedWalk.x, eyeY, clampedWalk.z);
      this.walkYawDeg = ((config.listenerYawDeg % 360) + 360) % 360;
      this.applyWalkCameraTransform();
    }

    const lstPos = this.listenerDropLine.geometry.attributes.position as THREE.BufferAttribute;
    lstPos.setXYZ(0, lst.x, 0.02, lst.z);
    lstPos.setXYZ(1, lst.x, lst.y, lst.z);
    lstPos.needsUpdate = true;
  }

  private rebuildReflectionRays(reflections: ReflectionPath[]): void {
    this.clearGroup(this.rayGroup);
    this.photonMesh = null;

    if (!this.layers.rays) return;

    const maxOrder = this.layers.rayMaxOrder;
    const isMultiSource = (this.currentSim?.metrics.activeSourceCount ?? 1) > 1;
    const filtered = reflections.filter((r) => r.order <= maxOrder);

    // Group by (sourceIndex, order) so every active ensemble source shows crisp, balanced reflections
    const perSourceCaps: Record<number, number> = isMultiSource
      ? { 0: 1, 1: 6, 2: 6, 3: 4 }
      : { 0: 1, 1: 10, 2: 18, 3: 18 };

    const groups = new Map<string, ReflectionPath[]>();
    for (const r of filtered) {
      const k = `${r.sourceIndex}:${r.order}`;
      const list = groups.get(k) ?? [];
      list.push(r);
      groups.set(k, list);
    }

    const visiblePaths: ReflectionPath[] = [];
    for (const [, list] of groups) {
      list.sort((a, b) => b.broadbandGain - a.broadbandGain);
      const cap = perSourceCaps[list[0].order] ?? 6;
      visiblePaths.push(...list.slice(0, cap));
    }

    const bounceNodePositions: number[] = [];
    const bounceNodeColors: number[] = [];

    for (const path of visiblePaths) {
      let color: THREE.Color;
      if (isMultiSource) {
        const srcCol = new THREE.Color(path.sourceColor);
        const ordCol = new THREE.Color(ORDER_COLORS[Math.min(3, path.order)]);
        color = path.order === 0 ? srcCol : srcCol.clone().lerp(ordCol, 0.25);
      } else {
        color = new THREE.Color(ORDER_COLORS[Math.min(3, path.order)]);
      }

      const isOccludedDirect =
        path.order === 0 && path.sourceIndex === 0 && this.currentSim?.metrics.directOccluded;
      if (isOccludedDirect) {
        color.setHex(0xff5268);
      } else if (path.isFocused) {
        color.setHex(0xf472b6);
      }

      const pts = path.points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
      const geo = new THREE.BufferGeometry().setFromPoints(pts);

      const opacity =
        path.order === 0
          ? 0.92
          : path.order === 1
          ? isMultiSource
            ? 0.48
            : 0.62
          : path.order === 2
          ? isMultiSource
            ? 0.24
            : 0.34
          : 0.2;

      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      this.rayGroup.add(new THREE.Line(geo, mat));

      // Collect bounce impact marker points
      for (let i = 1; i < path.points.length - 1; i++) {
        const bp = path.points[i];
        bounceNodePositions.push(bp.x, bp.y, bp.z);
        bounceNodeColors.push(color.r, color.g, color.b);
      }
    }

    // Glowing bounce-point constellation
    if (bounceNodePositions.length > 0) {
      const nodeGeo = new THREE.BufferGeometry();
      nodeGeo.setAttribute('position', new THREE.Float32BufferAttribute(bounceNodePositions, 3));
      nodeGeo.setAttribute('color', new THREE.Float32BufferAttribute(bounceNodeColors, 3));
      const nodeMat = new THREE.PointsMaterial({
        size: 0.22,
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.rayGroup.add(new THREE.Points(nodeGeo, nodeMat));
    }

    // Animated traveling acoustic photon markers along the visible paths
    const photonCount = visiblePaths.length;
    if (photonCount > 0) {
      const pPos = new Float32Array(photonCount * 3);
      const pCol = new Float32Array(photonCount * 3);
      visiblePaths.forEach((path, i) => {
        const c = new THREE.Color(ORDER_COLORS[Math.min(3, path.order)]);
        pCol[i * 3] = c.r;
        pCol[i * 3 + 1] = c.g;
        pCol[i * 3 + 2] = c.b;
      });
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
      pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
      const pMat = new THREE.PointsMaterial({
        size: 0.34,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const pts = new THREE.Points(pGeo, pMat);
      pts.userData.paths = visiblePaths;
      this.photonMesh = pts;
      this.rayGroup.add(pts);
    }
  }

  private updateEigenmodeSliceGeometry(): void {
    if (!this.currentConfig || !this.currentSim) return;
    const W = this.currentConfig.width;
    const H = this.currentConfig.height;
    const L = this.currentConfig.length;
    const Heff = this.currentSim.geometry.effectiveHeight;
    const Hmax = this.currentSim.geometry.maxHeight;
    const isVolumetric = this.layers.eigenmodeMode === 'volumetric';

    this.eigenShaderMat.uniforms.uRoomDims.value.set(W, Heff, L);

    // Orthogonal Slices mode
    this.eigenSliceYMesh.visible = !isVolumetric;
    this.eigenSliceYMesh.scale.set(W * 0.992, L * 0.992, 1);
    const sliceY = Math.max(0.08, Math.min(Hmax - 0.12, this.layers.eigenmodeSliceY * Heff));
    this.eigenSliceYMesh.position.set(0, sliceY, 0);

    this.eigenSliceXMesh.visible = !isVolumetric && this.layers.eigenmodeSliceX;
    this.eigenSliceXMesh.scale.set(L * 0.992, Heff * 0.99, 1);
    this.eigenSliceXMesh.position.set(0, Heff * 0.5, 0);

    // M14: Volumetric 3D Ray-Marched Pressure Field Cube
    const ceilStyleNum =
      this.currentConfig.ceilingStyle === 'flat'
        ? 0
        : this.currentConfig.ceilingStyle === 'sloped'
        ? 1
        : this.currentConfig.ceilingStyle === 'dome'
        ? 3
        : 2;

    this.eigenVolMesh.visible = isVolumetric;
    this.eigenVolMesh.scale.set(W * 0.994, Hmax * 0.994, L * 0.994);
    this.eigenVolMesh.position.set(0, Hmax * 0.5, 0);
    const minX = -W * 0.497;
    const minY = 0.01;
    const minZ = -L * 0.497;
    const maxX = W * 0.497;
    const maxY = Hmax * 0.995;
    const maxZ = L * 0.497;
    this.eigenVolMat.uniforms.uBoxMin.value.set(minX, minY, minZ);
    this.eigenVolMat.uniforms.uBoxMax.value.set(maxX, maxY, maxZ);
    this.eigenVolMat.uniforms.uRoomDims.value.set(W, H, L);
    this.eigenVolMat.uniforms.uHalfRoom.value.set(W * 0.5, 0.0, L * 0.5);
    this.eigenVolMat.uniforms.uInvDiag.value =
      1.0 / Math.max(1.0, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
    this.eigenVolMat.uniforms.uCeilingStyle.value = ceilStyleNum;
    this.eigenVolMat.uniforms.uCeilingRise.value = this.currentConfig.ceilingRise;
    this.eigenVolMat.uniforms.uCutDepth.value = this.layers.eigenmodeCutaway;
    this.syncVolumetricWaveK();
  }

  /**
   * Launch an expanding 3D luminous acoustic wavefront shell from a specific ensemble source orb.
   */
  public emitWavefront(strength = 1.0, sourceIndex = 0): void {
    if (this.layers.fdtdWave && this.currentConfig) {
      this.pulseFdtdWave(strength, sourceIndex);
    }
    if (!this.layers.wavefronts || !this.currentConfig || !this.currentSim) return;

    const activeSources = getActiveSources(this.currentConfig);
    const clampedIdx = sourceIndex % Math.max(1, activeSources.length);
    const actor = this.sourceActors[clampedIdx] ?? this.sourceActors[0];
    const srcNode = activeSources[clampedIdx] ?? activeSources[0];
    if (!actor || !actor.group.visible) return;

    // Limit concurrent shells to keep frame rate silky smooth
    if (this.wavefronts.length >= 8) {
      const oldest = this.wavefronts.shift()!;
      this.wavefrontGroup.remove(oldest.mesh);
      oldest.material.dispose();
    }

    const src = actor.group.position.clone();
    const bounds = this.currentSim.geometry.bounds;
    const rt60 = this.currentSim.metrics.eyringMid;
    const maxAgeSec = Math.max(0.85, Math.min(3.2, 0.7 + rt60 * 0.55));
    const roomSpan = Math.hypot(
      this.currentConfig.width,
      this.currentConfig.height,
      this.currentConfig.length
    );

    const ceilStyleNum =
      this.currentConfig.ceilingStyle === 'flat'
        ? 0
        : this.currentConfig.ceilingStyle === 'sloped'
        ? 1
        : this.currentConfig.ceilingStyle === 'dome'
        ? 3
        : 2;

    const waveColor =
      activeSources.length > 1
        ? srcNode.colorHex
        : strength > 0.8
        ? '#ffbe55'
        : '#4ce4ff';

    const { hwFront, hwBack } = getFanHalfWidths(this.currentConfig);
    const mat = new THREE.ShaderMaterial({
      vertexShader: WAVEFRONT_VERTEX_SHADER,
      fragmentShader: WAVEFRONT_FRAGMENT_SHADER,
      uniforms: {
        uColor: { value: new THREE.Color(waveColor) },
        uAlpha: { value: 0.72 * Math.min(1.1, strength) },
        uBoundsMin: { value: new THREE.Vector3(bounds.minX, bounds.minY, bounds.minZ) },
        uBoundsMax: { value: new THREE.Vector3(bounds.maxX, bounds.maxY, bounds.maxZ) },
        uRoomDims: {
          value: new THREE.Vector3(
            this.currentConfig.width,
            this.currentConfig.height,
            this.currentConfig.length
          ),
        },
        uFanHalfWidths: { value: new THREE.Vector2(hwFront, hwBack) },
        uCeilingStyle: { value: ceilStyleNum },
        uCeilingRise: { value: this.currentConfig.ceilingRise },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    const mesh = new THREE.Mesh(this.sharedSphereGeo, mat);
    mesh.position.copy(src);
    mesh.scale.setScalar(0.35);
    this.wavefrontGroup.add(mesh);

    this.wavefronts.push({
      mesh,
      material: mat,
      origin: src,
      sourceId: srcNode.id,
      ageSec: 0,
      maxAgeSec,
      strength,
      speedScale: Math.max(8, roomSpan / Math.min(1.25, maxAgeSec * 0.72)),
      spawnedImpacts: new Set<number>(),
    });
  }

  private spawnBounceRing(bounce: StochasticBounce): void {
    if (this.bounceRings.length > 52) return;
    const isMulti = (this.currentSim?.metrics.activeSourceCount ?? 1) > 1;
    const color = isMulti
      ? new THREE.Color(bounce.sourceColor).getHex()
      : bounce.order === 1
      ? 0x38e8ff
      : bounce.order === 2
      ? 0xffae42
      : 0xc084fc;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: Math.min(0.85, 0.28 + bounce.energy * 0.65),
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sharedRingGeo, mat);
    mesh.position.set(
      bounce.point.x + bounce.normal.x * 0.03,
      bounce.point.y + bounce.normal.y * 0.03,
      bounce.point.z + bounce.normal.z * 0.03
    );
    const nVec = new THREE.Vector3(bounce.normal.x, bounce.normal.y, bounce.normal.z);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nVec);
    mesh.scale.setScalar(0.3);
    this.wavefrontGroup.add(mesh);

    this.bounceRings.push({
      mesh,
      material: mat,
      age: 0,
      maxAge: 0.65,
      maxScale: 2.2 + bounce.energy * 1.8,
    });
  }

  private getDraggableObjects(): THREE.Object3D[] {
    const objs: THREE.Object3D[] = [this.listenerActor];
    for (const actor of this.sourceActors) {
      if (actor.group.visible) objs.push(actor.group);
    }
    return objs;
  }

  private bindPointerInteraction(): void {
    const dom = this.renderer.domElement;

    const updateNdc = (ev: PointerEvent) => {
      const rect = dom.getBoundingClientRect();
      this.pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    };

    dom.addEventListener('pointerdown', (ev: PointerEvent) => {
      if (ev.button !== 0 || !this.currentConfig) return;

      // M18: First-Person Walkthrough pointer-drag look
      if (this.cameraMode === 'walk') {
        this.walkDragging = true;
        this.walkLastClientX = ev.clientX;
        this.walkLastClientY = ev.clientY;
        dom.style.cursor = 'grabbing';
        ev.stopPropagation();
        return;
      }

      updateNdc(ev);
      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      const hits = this.raycaster.intersectObjects(this.getDraggableObjects(), true);
      if (hits.length > 0) {
        const hitName = hits[0].object.name;
        if (hitName.startsWith('drag-source-') || hitName === 'drag-listener') {
          if (hitName.startsWith('drag-source-')) {
            this.dragTarget = 'source';
            this.dragSourceIndex = parseInt(hitName.replace('drag-source-', ''), 10) || 0;
          } else {
            this.dragTarget = 'listener';
          }
          this.dragVertical = ev.shiftKey;
          this.dragLastClientY = ev.clientY;
          const actorPos =
            this.dragTarget === 'source'
              ? (this.sourceActors[this.dragSourceIndex] ?? this.sourceActors[0]).group.position
              : this.listenerActor.position;
          this.dragStartY = actorPos.y;
          this.dragPlane.setFromNormalAndCoplanarPoint(
            new THREE.Vector3(0, 1, 0),
            actorPos
          );
          this.controls.enabled = false;
          dom.style.cursor = 'grabbing';
          ev.stopPropagation();
        }
      }
    });

    dom.addEventListener('pointermove', (ev: PointerEvent) => {
      if (!this.currentConfig) return;

      // M18: Walkthrough mouse-drag look
      if (this.cameraMode === 'walk') {
        if (!this.walkDragging) {
          dom.style.cursor = 'grab';
          return;
        }
        const dx = ev.clientX - this.walkLastClientX;
        const dy = ev.clientY - this.walkLastClientY;
        this.walkLastClientX = ev.clientX;
        this.walkLastClientY = ev.clientY;

        this.walkYawDeg = (this.walkYawDeg + dx * 0.24 + 360) % 360;
        this.walkPitchRad = Math.max(-1.12, Math.min(1.12, this.walkPitchRad - dy * 0.0042));
        this.applyWalkCameraTransform();
        this.maybeEmitWalkUpdate();
        return;
      }

      updateNdc(ev);

      if (!this.dragTarget) {
        this.raycaster.setFromCamera(this.pointerNdc, this.camera);
        const hits = this.raycaster.intersectObjects(this.getDraggableObjects(), true);
        dom.style.cursor = hits.length > 0 ? 'grab' : 'default';
        return;
      }

      if (this.dragVertical || ev.shiftKey) {
        const dyPx = this.dragLastClientY - ev.clientY;
        this.dragLastClientY = ev.clientY;
        const activeSources = getActiveSources(this.currentConfig);
        const current =
          this.dragTarget === 'source'
            ? (activeSources[this.dragSourceIndex]?.position ?? this.currentConfig.source)
            : this.currentConfig.listener;
        const maxCeil = getCeilingHeightAt(this.currentConfig, current.x, current.z) - 0.4;
        const nextY = Math.max(0.4, Math.min(maxCeil, current.y + dyPx * 0.025));
        const nextPos = { x: current.x, y: nextY, z: current.z };
        if (this.dragTarget === 'source') this.callbacks.onMoveSource(this.dragSourceIndex, nextPos);
        else this.callbacks.onMoveListener(nextPos);
        return;
      }

      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      const hitPt = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(this.dragPlane, hitPt)) {
        const clamped = clampPointInsideRoom(
          this.currentConfig,
          { x: hitPt.x, y: this.dragStartY, z: hitPt.z },
          0.45
        );
        if (this.dragTarget === 'source') this.callbacks.onMoveSource(this.dragSourceIndex, clamped);
        else this.callbacks.onMoveListener(clamped);
      }
    });

    const endDrag = () => {
      if (this.walkDragging) {
        this.walkDragging = false;
        dom.style.cursor = this.cameraMode === 'walk' ? 'grab' : 'default';
      }
      if (this.dragTarget) {
        this.dragTarget = null;
        if (this.cameraMode === 'orbit') {
          this.controls.enabled = true;
        }
        dom.style.cursor = 'default';
      }
    };

    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

  private bindWalkthroughKeyboard(): void {
    const walkCodes = new Set([
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'ShiftLeft',
      'ShiftRight',
    ]);

    this.boundKeyDown = (ev: KeyboardEvent) => {
      if (this.cameraMode !== 'walk') return;
      const tag = (ev.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (ev.code === 'Escape') {
        this.setCameraMode('orbit');
        this.callbacks.onCameraModeChange?.('orbit');
        return;
      }
      if (walkCodes.has(ev.code)) {
        if (ev.code.startsWith('Arrow')) {
          ev.preventDefault();
        }
        const wasHeld = this.walkKeys.has(ev.code);
        this.walkKeys.add(ev.code);
        if (!wasHeld && !ev.repeat) {
          this.stepWalkthroughCamera(0.08, true);
        }
      }
    };

    this.boundKeyUp = (ev: KeyboardEvent) => {
      this.walkKeys.delete(ev.code);
    };

    this.boundWindowBlur = () => {
      this.walkKeys.clear();
      this.walkDragging = false;
    };

    window.addEventListener('keydown', this.boundKeyDown);
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('blur', this.boundWindowBlur);
  }

  private maybeEmitWalkUpdate(force = false): void {
    if (!this.callbacks.onWalkUpdate) return;
    const now = performance.now();
    if (!force && now - this.walkLastEmitTime < 45) return;
    const posDelta = this.walkPos.distanceTo(this.walkLastEmitPos);
    const rawYawDiff = Math.abs(this.walkYawDeg - this.walkLastEmitYaw);
    const yawDelta = Math.min(rawYawDiff, 360 - rawYawDiff);
    if (posDelta > 0.03 || yawDelta > 0.8) {
      this.walkLastEmitTime = now;
      this.walkLastEmitPos.copy(this.walkPos);
      this.walkLastEmitYaw = this.walkYawDeg;
      this.callbacks.onWalkUpdate(
        { x: this.walkPos.x, y: this.walkPos.y, z: this.walkPos.z },
        this.walkYawDeg
      );
    }
  }

  private stepWalkthroughCamera(dt: number, forceEmit = false): void {
    if (this.cameraMode !== 'walk' || !this.currentConfig) return;

    const fwdInput =
      (this.walkKeys.has('KeyW') || this.walkKeys.has('ArrowUp') ? 1 : 0) -
      (this.walkKeys.has('KeyS') || this.walkKeys.has('ArrowDown') ? 1 : 0);
    const rightInput =
      (this.walkKeys.has('KeyD') || this.walkKeys.has('ArrowRight') ? 1 : 0) -
      (this.walkKeys.has('KeyA') || this.walkKeys.has('ArrowLeft') ? 1 : 0);

    if (fwdInput !== 0 || rightInput !== 0) {
      const yawRad = (this.walkYawDeg * Math.PI) / 180;
      const fwdX = Math.sin(yawRad);
      const fwdZ = -Math.cos(yawRad);
      const rightX = Math.cos(yawRad);
      const rightZ = Math.sin(yawRad);

      let moveX = fwdX * fwdInput + rightX * rightInput;
      let moveZ = fwdZ * fwdInput + rightZ * rightInput;
      const mag = Math.hypot(moveX, moveZ);
      if (mag > 1e-5) {
        moveX /= mag;
        moveZ /= mag;
      }

      const speed =
        this.walkKeys.has('ShiftLeft') || this.walkKeys.has('ShiftRight') ? 5.6 : 3.4;
      const nextRaw = {
        x: this.walkPos.x + moveX * speed * dt,
        y: this.walkPos.y,
        z: this.walkPos.z + moveZ * speed * dt,
      };
      const clamped = clampPointInsideRoom(this.currentConfig, nextRaw, 0.55);
      const ceilY = getCeilingHeightAt(this.currentConfig, clamped.x, clamped.z);
      const eyeY = Math.max(1.2, Math.min(ceilY - 0.45, clamped.y));

      this.walkPos.set(clamped.x, eyeY, clamped.z);
      this.applyWalkCameraTransform();
      this.maybeEmitWalkUpdate(forceEmit);
    }
  }

  private handleResize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5)
    );
    this.renderer.setSize(w, h);
  }

  private scheduleNextFrame(renderMs: number): void {
    if (this.disposed) return;
    this.emaFrameMs = this.emaFrameMs * 0.8 + renderMs * 0.2;
    if (this.isSoftwareGl || this.emaFrameMs > 30) {
      // Yield adaptively to browser UI & compositor threads on software/integrated WebGL so clicks and captures never starve
      const minYield = this.isSoftwareGl ? 36 : 16;
      const delayMs = Math.max(minYield, Math.min(140, Math.round(renderMs * 0.65)));
      this.frameTimerId = window.setTimeout(() => {
        this.frameTimerId = null;
        if (!this.disposed) {
          this.rafId = requestAnimationFrame(this.animate);
        }
      }, delayMs);
    } else {
      this.rafId = requestAnimationFrame(this.animate);
    }
  }

  private animate = (): void => {
    if (this.disposed) return;
    const frameStart = performance.now();
    const dt = Math.min(0.05, this.clock.getDelta());
    this.elapsedTime += dt;

    if (this.cameraMode === 'walk') {
      this.stepWalkthroughCamera(dt);
    } else {
      if (this.camTween) {
        this.camTween.elapsed += dt;
        const u = Math.min(1, this.camTween.elapsed / this.camTween.duration);
        // Smooth cubic ease-in-out
        const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        this.camera.position.lerpVectors(this.camTween.startPos, this.camTween.endPos, ease);
        this.controls.target.lerpVectors(
          this.camTween.startTarget,
          this.camTween.endTarget,
          ease
        );
        if (u >= 1) {
          this.camTween = null;
        }
      }
      this.controls.update();
    }

    // 1. Smart architectural cutaway: fade near walls in Orbit mode; keep rich architectural enclosure in Walk mode
    const camPos = this.camera.position;
    for (const w of this.wallEntries) {
      if (w.doubleSided) continue;
      if (this.cameraMode === 'walk') {
        const walkOpacity = Math.min(0.82, w.baseOpacity + 0.24);
        w.material.opacity += (walkOpacity - w.material.opacity) * 0.14;
      } else {
        const toCam = camPos.clone().sub(w.center).normalize();
        const facing = toCam.dot(w.inwardNormal);
        const targetOpacity = facing < -0.08 ? w.baseOpacity * 0.24 : w.baseOpacity;
        w.material.opacity += (targetOpacity - w.material.opacity) * 0.14;
      }
    }

    // 2. Audio-reactive Multi-Source Orbs pulse & rotation
    for (const actor of this.sourceActors) {
      if (!actor.group.visible) continue;
      const phaseOff = actor.index * 1.3;
      const pulse = 1 + this.audioLevel * 0.34 + Math.sin(this.elapsedTime * 3.2 + phaseOff) * 0.04;
      actor.coreMesh.scale.setScalar(pulse);
      actor.coreMesh.rotation.y += dt * (0.7 + actor.index * 0.15);
      actor.haloMesh.rotation.z += dt * (1.1 - actor.index * 0.12);
      actor.haloMesh.scale.setScalar(1 + this.audioLevel * 0.42);
    }

    // 2b. Animate M12 Parabolic Dome Caustic focal spot pulse
    if (this.causticCoreMesh && this.causticRingA && this.causticRingB) {
      const cPulse = 1 + 0.14 * Math.sin(this.elapsedTime * 3.8) + this.audioLevel * 0.45;
      this.causticCoreMesh.scale.setScalar(cPulse);
      this.causticRingA.scale.setScalar(1 + 0.1 * Math.sin(this.elapsedTime * 2.5));
      this.causticRingA.rotation.z += dt * 0.7;
      this.causticRingB.rotation.y += dt * 1.15;
      this.causticRingB.rotation.x += dt * 0.6;
    }

    // 3. Animate standing-wave eigenmode oscillation (both Orthogonal Slices & M14 Volumetric 3D)
    if (this.layers.eigenmodeHeatmap) {
      const phase = this.layers.eigenmodeAnimate
        ? Math.cos(this.elapsedTime * 3.1)
        : 1.0;
      this.eigenShaderMat.uniforms.uPhase.value = phase;
      this.eigenVolMat.uniforms.uPhase.value = phase;
    }

    // 3b. M19 & M25: Step real-time 2D FDTD wave equation solver and refresh floor pressure texture
    if (this.layers.fdtdWave && this.fdtdSolver) {
      const nSteps = this.isSoftwareGl ? 10 : 5;
      this.fdtdSolver.step(nSteps);
      this.fdtdStepsWindow += nSteps;
      this.fdtdAutoPulseAge += dt;
      if (
        this.fdtdWaveform !== 'sine' &&
        !this.fdtdSolver.isExcitationActive() &&
        this.fdtdAutoPulseAge > 2.4 &&
        this.fdtdSolver.getMaxAbsPressure() < 0.045
      ) {
        this.pulseFdtdWave(1.0);
      } else {
        this.updateFdtdTexture();
      }
    }

    const nowTelemetryMs = performance.now();
    const fdtdElapsedMs = nowTelemetryMs - this.fdtdWindowStartMs;
    if (fdtdElapsedMs >= 500) {
      this.fdtdStepsPerSec = this.layers.fdtdWave
        ? Math.round((this.fdtdStepsWindow * 1000) / fdtdElapsedMs)
        : 0;
      this.fdtdStepsWindow = 0;
      this.fdtdWindowStartMs = nowTelemetryMs;
    }

    // 4. Animate traveling acoustic photons along reflection ray paths
    if (this.photonMesh && this.layers.rays) {
      const paths = this.photonMesh.userData.paths as ReflectionPath[];
      const posAttr = this.photonMesh.geometry.attributes.position as THREE.BufferAttribute;
      const cycleSpeed = 0.38;
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i];
        const phase = (this.elapsedTime * cycleSpeed + i * 0.037) % 1.0;
        const targetDist = phase * path.totalDistance;
        let accum = 0;
        let px = path.points[0].x;
        let py = path.points[0].y;
        let pz = path.points[0].z;

        for (let s = 0; s < path.points.length - 1; s++) {
          const a = path.points[s];
          const b = path.points[s + 1];
          const seg = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
          if (accum + seg >= targetDist) {
            const f = (targetDist - accum) / Math.max(1e-5, seg);
            px = a.x + (b.x - a.x) * f;
            py = a.y + (b.y - a.y) * f;
            pz = a.z + (b.z - a.z) * f;
            break;
          }
          accum += seg;
        }
        posAttr.setXYZ(i, px, py, pz);
      }
      posAttr.needsUpdate = true;
    }

    // 5. Update expanding 3D wavefront shells & trigger wall-bounce ripple rings
    for (let i = this.wavefronts.length - 1; i >= 0; i--) {
      const wf = this.wavefronts[i];
      wf.ageSec += dt;
      const progress = wf.ageSec / wf.maxAgeSec;
      if (progress >= 1.0) {
        this.wavefrontGroup.remove(wf.mesh);
        wf.material.dispose();
        this.wavefronts.splice(i, 1);
        continue;
      }

      const radius = 0.35 + wf.ageSec * wf.speedScale;
      wf.mesh.scale.setScalar(radius);
      wf.material.uniforms.uAlpha.value = Math.pow(1 - progress, 1.45) * 0.68 * wf.strength;

      for (let bIdx = 0; bIdx < Math.min(48, this.activeStochastic.length); bIdx++) {
        if (wf.spawnedImpacts.has(bIdx)) continue;
        const b = this.activeStochastic[bIdx];
        if (b.sourceId !== wf.sourceId) continue;
        const distFromSrc = Math.hypot(
          b.point.x - wf.origin.x,
          b.point.y - wf.origin.y,
          b.point.z - wf.origin.z
        );
        if (b.order === 1 && radius >= distFromSrc) {
          wf.spawnedImpacts.add(bIdx);
          this.spawnBounceRing(b);
        }
      }
    }

    // 6. Update bounce impact rings
    for (let i = this.bounceRings.length - 1; i >= 0; i--) {
      const r = this.bounceRings[i];
      r.age += dt;
      const p = r.age / r.maxAge;
      if (p >= 1.0) {
        this.wavefrontGroup.remove(r.mesh);
        r.material.dispose();
        this.bounceRings.splice(i, 1);
        continue;
      }
      r.mesh.scale.setScalar(0.3 + p * r.maxScale);
      r.material.opacity = (1 - p) * (1 - p) * 0.72;
    }

    this.renderer.render(this.scene, this.camera);
    this.lastDrawCalls = this.renderer.info.render.calls;
    this.lastTriangles = this.renderer.info.render.triangles;
    this.scheduleNextFrame(performance.now() - frameStart);
  };

  /** M27: Smoothly rotate 3D listener head yaw without full mesh rebuild (used during Sweep Head). */
  public setListenerYaw(yawDeg: number): void {
    const norm = ((yawDeg % 360) + 360) % 360;
    this.listenerActor.rotation.y = (-norm * Math.PI) / 180;
    if (this.cameraMode !== 'walk') {
      this.walkYawDeg = norm;
    }
  }

  /** M29: Snapshot WebGL renderer draw calls, triangle count, and rolling FDTD steps/sec. */
  public getRenderTelemetry(): {
    drawCalls: number;
    triangles: number;
    fdtdStepsPerSec: number;
  } {
    return {
      drawCalls: this.lastDrawCalls,
      triangles: this.lastTriangles,
      fdtdStepsPerSec: this.layers.fdtdWave ? this.fdtdStepsPerSec : 0,
    };
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    if (this.frameTimerId !== null) {
      window.clearTimeout(this.frameTimerId);
      this.frameTimerId = null;
    }
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('blur', this.boundWindowBlur);
    if (this.fdtdTex) {
      this.fdtdTex.dispose();
    }
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
