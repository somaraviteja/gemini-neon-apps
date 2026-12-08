import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  computeMantleConvection,
  computeSurfaceHeatFlow,
  mantleConvectionColor,
  sampleHeatFlowAt,
} from '../sim/convection';
import {
  atmosphericRibbonColor,
  computeAtmosphericRibbons,
  computeSeaLevelMetrics,
  computeSliceSegment,
  copyGeologicalStateInto,
  discoverFossilSites,
  extractBoreholeCore,
  generateSeismicHypocenters,
  mapDioramaToSpherical,
  probeState,
  reinitHydraulicErosionState,
  resetHydraulicErosion,
  sampleBilinear,
  sampleCrossSection,
  sampleDualFenceProfiles,
  sampleSegmentCrossSection,
  sphericalUpNormal,
  stepHydraulicErosion,
  unmapSphericalToDiorama,
} from '../sim/geology';
import { sampleIsostasyAt } from '../sim/isostasy';
import { clamp } from '../sim/noise';
import { analyzeStructureAt } from '../sim/structure';
import {
  BASE_DEPTH_KM,
  MAX_ELEVATION_KM,
  SPHERICAL_MIN_RADIUS,
  type AtmosphericRibbon,
  type BoreholeCore,
  type CameraPose,
  type CameraPresetId,
  type CrossSectionProfile,
  type ErosionTelemetry,
  type FossilSite,
  type GeologicalState,
  type HydraulicErosionState,
  type MantleConvectionField,
  type ProbeReading,
  type SeismicHypocenter,
  type SliceConfig,
  type StructuralReading,
  type ViewMode,
  type WatershedAnalysis,
  type WatershedBasin,
} from '../sim/types';
import { analyzeWatersheds } from '../sim/watershed';
import {
  CAMERA_PRESET_MAP,
  CAMERA_PRESETS,
  clampCameraPose,
  DEFAULT_CAMERA_POSE,
  evaluateCameraSpline,
  resolveCameraPresetPose,
} from './cameraPresets';
import {
  createMantleConvectionMaterial,
  createOceanMaterial,
  createStrataWallMaterial,
  createTerrainMaterial,
  createVolumetricMagmaMaterial,
  createVolumetricSlabMaterial,
  GLSL_SPHERICAL_BEND,
  KM_TO_WORLD_Y,
  WORLD_HALF_SIZE,
} from './shaders';

export { CAMERA_PRESETS, evaluateCameraSpline, resolveCameraPresetPose } from './cameraPresets';

export interface SceneDisplayOptions {
  viewMode: ViewMode;
  verticalExaggeration: number;
  seaLevelMeters: number;
  planetaryCurvature: number;
  showOcean: boolean;
  showRivers: boolean;
  showPlateVectors: boolean;
  showWindStreams: boolean;
  showFaults: boolean;
  showSeismic: boolean;
  showFossils: boolean;
  showMantleFlow: boolean;
  showWatersheds: boolean;
  showIsostasy: boolean;
  rainstormErosion: boolean;
  drillMode: boolean;
  autoOrbit: boolean;
}

export interface FrameRenderStats {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
}

export interface StrataSceneCallbacks {
  onProbe: (reading: ProbeReading | null, structure: StructuralReading | null) => void;
  onSliceDrag: (newSlice: SliceConfig) => void;
  onProfileUpdated: (profile: CrossSectionProfile) => void;
  onCoreDrilled: (core: BoreholeCore | null) => void;
  onSeismicUpdated: (events: SeismicHypocenter[]) => void;
  onSeismicSelected?: (event: SeismicHypocenter | null) => void;
  onFossilsUpdated: (sites: FossilSite[]) => void;
  onFossilSelected: (site: FossilSite | null) => void;
  onWatershedsUpdated?: (analysis: WatershedAnalysis) => void;
  onWatershedSelected?: (basin: WatershedBasin | null) => void;
  onErosionTelemetry: (telemetry: ErosionTelemetry) => void;
  onFrameRendered?: (frameTimeMs: number, stats: FrameRenderStats) => void;
  onCameraPresetChanged?: (presetId: CameraPresetId | null, autoFlyover: boolean) => void;
}

export interface SetGeologicalStateOptions {
  /** When true (during continuous playback), defers hidden overlay rebuilds to keep frame times crisp */
  lightweight?: boolean;
}

const WALL_SAMPLES = 256;
const MAX_SEISMIC_EVENTS = 84;
const RAIN_STREAK_COUNT = 260;
const RUNOFF_PARTICLE_COUNT = 220;

interface WallSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  tex: THREE.DataTexture;
  data: Float32Array;
}

interface FossilPinEntry {
  site: FossilSite;
  group: THREE.Group;
  headMesh: THREE.Mesh;
  haloMesh: THREE.Mesh;
  hitboxMesh: THREE.Mesh;
  baseY: number;
}

function createProfileTexture(): { tex: THREE.DataTexture; data: Float32Array } {
  const data = new Float32Array(WALL_SAMPLES * 4 * 4); // width=256, height=4, RGBA
  const tex = new THREE.DataTexture(data, WALL_SAMPLES, 4, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return { tex, data };
}

function writeProfileToTexture(profile: CrossSectionProfile, data: Float32Array, tex: THREE.DataTexture): void {
  const n = Math.min(WALL_SAMPLES, profile.samples.length);
  for (let i = 0; i < n; i++) {
    const s = profile.samples[i];
    const r0 = i * 4;
    data[r0] = s.layerTops[0];
    data[r0 + 1] = s.layerTops[1];
    data[r0 + 2] = s.layerTops[2];
    data[r0 + 3] = s.layerTops[3];

    const r1 = (WALL_SAMPLES + i) * 4;
    data[r1] = s.layerTops[4];
    data[r1 + 1] = s.layerTops[5];
    data[r1 + 2] = s.elevation;
    data[r1 + 3] = s.magmaHeight;

    const r2 = (WALL_SAMPLES * 2 + i) * 4;
    data[r2] = s.magmaTemp;
    data[r2 + 1] = s.slabTop;
    data[r2 + 2] = s.slabThickness;
    data[r2 + 3] = s.faultSlip;

    const r3 = (WALL_SAMPLES * 3 + i) * 4;
    data[r3] = s.strain;
    data[r3 + 1] = s.foldPhase;
    data[r3 + 2] = s.precipitation / 4000;
    data[r3 + 3] = s.volcanism;
  }
  tex.needsUpdate = true;
}

export class StrataScene {
  private readonly container: HTMLElement;
  private readonly callbacks: StrataSceneCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly dioramaGroup = new THREE.Group();
  private readonly terrainMat: THREE.ShaderMaterial;
  private readonly oceanMat: THREE.ShaderMaterial;
  private readonly magmaVolMat: THREE.ShaderMaterial;
  private readonly slabVolMat: THREE.ShaderMaterial;

  private terrainMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private oceanMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private magmaVolumeMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private slabVolumeMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private baseCapMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  // 4 Exterior perimeter walls (N, S, W, E)
  private readonly perimeterWalls: WallSlot[] = [];
  // Active Cake-Slicer cutaway walls (primary + secondary for corner wedge & M11 fence modes)
  private readonly primaryCutWall: WallSlot;
  private readonly secondaryCutWall: WallSlot;
  private readonly allWallSlots: WallSlot[] = [];

  // Interactive 3D Cake-Slicer / Fence laser guide frame & draggable handle
  private readonly sliceGuideGroup = new THREE.Group();
  private readonly sliceFrameLine: THREE.LineSegments;
  private readonly sliceHandleMesh: THREE.Mesh;

  // M08 — 3D Borehole Rig & Drill Shaft Marker
  private readonly drillRigGroup = new THREE.Group();
  private drillShaftMesh: THREE.Mesh;
  private drillCollarGroup = new THREE.Group();
  private activeDrillCoord: { x: number; z: number } | null = null;

  // M12 / M25 — Pulsing 3D Wadati-Benioff Seismic Hypocenter Cloud & Selection
  private readonly seismicGroup = new THREE.Group();
  private readonly seismicCoreInstanced: THREE.InstancedMesh;
  private readonly seismicRingInstanced: THREE.InstancedMesh;
  private readonly seismicTempObj = new THREE.Object3D();
  private seismicEvents: SeismicHypocenter[] = [];
  private selectedSeismicId: number | null = null;
  private isPointerHoveringSeismic = false;

  // M13 — Paleontological Fossil Horizon Explorer Pins
  private readonly fossilGroup = new THREE.Group();
  private fossilEntries: FossilPinEntry[] = [];
  private selectedFossilId: string | null = null;
  private isPointerHoveringFossil = false;

  // M21 — Live Mantle Convection & Subsurface Heat-Flow Vector Field
  private readonly mantleFlowGroup = new THREE.Group();
  private readonly mantleRibbonMat: THREE.ShaderMaterial;
  private readonly mantleGhostMat: THREE.ShaderMaterial;
  private mantleRibbonMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private mantleGhostMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private cachedHeatFlowBuffer: Float32Array | null = null;
  private mantleField: MantleConvectionField | null = null;

  // M23 — Dynamic River Watershed & Strahler Stream-Order Basin Explorer
  private readonly watershedGroup = new THREE.Group();
  private watershedAnalysis: WatershedAnalysis | null = null;
  private selectedWatershedId = 0; // 0 = All Major Basins, 1..6 = Single Catchment

  // Wave 4 Perf — Lazy dirty flags to avoid rebuilding hidden overlays during playback
  private volumetricDirty = true;
  private plateVectorsDirty = true;
  private windRibbonsDirty = true;
  private seismicDirty = true;
  private fossilsDirty = true;
  private mantleFlowDirty = true;
  private watershedDirty = true;
  private playbackWallTick = 0;
  private readonly scratchUpY = new THREE.Vector3(0, 1, 0);
  private readonly scratchVecA = new THREE.Vector3();
  private readonly scratchVecB = new THREE.Vector3();

  // M28 — Cinematic Exhibition Camera Presets & Smooth Cubic-Eased Auto-Flyover State
  private cameraTransition: {
    from: CameraPose;
    to: CameraPose;
    elapsedSec: number;
    durationSec: number;
    arcLift: number;
  } | null = null;
  private activeCameraPreset: CameraPresetId | null = null;
  private autoFlyoverActive = false;
  private autoFlyoverIndex = 0;
  private autoFlyoverHoldSec = 0;

  // M09 — Live Hydraulic Erosion & Animated Rainstorm Runoff Replay
  private erosionState: HydraulicErosionState | null = null;
  private erosionAccumSec = 0;
  private erosionWallRefreshTick = 0;
  private readonly rainstormGroup = new THREE.Group();
  private readonly rainStreaks: {
    lines: THREE.LineSegments;
    positions: Float32Array;
    seeds: Float32Array;
  };
  private readonly runoffParticles: {
    points: THREE.Points;
    positions: Float32Array;
    colors: Float32Array;
    count: number;
  };

  // Overlays: Tectonic Plate Vectors, M16 3D Adiabatic Wind Ribbons, Volcanic Vent Embers
  private readonly vectorsGroup = new THREE.Group();
  private readonly windGroup = new THREE.Group();
  private readonly windRibbonMat: THREE.ShaderMaterial;
  private windRibbonMesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private atmosphericRibbons: AtmosphericRibbon[] = [];
  private readonly windParticles: {
    points: THREE.Points;
    positions: Float32Array;
    colors: Float32Array;
    seeds: Float32Array;
  };
  private readonly volcParticles: {
    points: THREE.Points;
    positions: Float32Array;
    basePos: Float32Array;
    phases: Float32Array;
    count: number;
  };
  private readonly pedestalGroup = new THREE.Group();

  // State & interaction
  private currentState: GeologicalState | null = null;
  private sliceConfig: SliceConfig = {
    mode: 'x',
    position: 0.08,
    azimuthDeg: 0,
    cornerX: 0.1,
    cornerZ: 0.1,
  };
  private displayOptions: SceneDisplayOptions = {
    viewMode: 'biomes',
    verticalExaggeration: 1.35,
    seaLevelMeters: 0,
    planetaryCurvature: 0,
    showOcean: true,
    showRivers: true,
    showPlateVectors: false,
    showWindStreams: false,
    showFaults: true,
    showSeismic: false,
    showFossils: false,
    showMantleFlow: false,
    showWatersheds: false,
    showIsostasy: false,
    rainstormErosion: false,
    drillMode: false,
    autoOrbit: false,
  };

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNDC = new THREE.Vector2();
  private readonly dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private pointerDownPos = { x: 0, y: 0 };
  private isDraggingSlice = false;
  private isPointerHoveringHandle = false;
  private rafId = 0;
  private clock = new THREE.Clock();
  private lastFrameTimestampMs = 0;
  private lastFrameDeltaMs = 16.67;
  private lastRenderTimeMs = 0;
  private lastRenderedAtMs = 0;
  private framesSkippedSinceRender = 0;
  private renderDirty = true;
  private renderUrgent = true;
  private softwareGlDetected = false;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: StrataSceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });

    // Wave 6 Software-WebGL Detection: proactively detect SwiftShader / llvmpipe so UI clicks stay instant
    try {
      const gl = this.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererStr = dbg
        ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '')
        : String(gl.getParameter(gl.RENDERER) ?? '');
      if (/SwiftShader|llvmpipe|Software|Microsoft Basic Render/i.test(rendererStr)) {
        this.softwareGlDetected = true;
        document.documentElement.classList.add('software-webgl');
      }
    } catch {
      // Ignore WebGL debug extension errors
    }

    // Wave 4/6 Perf Optimization: cap pixel ratio (1.0 on software WebGL, <= 1.5 on hardware GPU)
    const maxDpr = this.softwareGlDetected ? 1.0 : 1.5;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    this.renderer.setClearColor(0x060911, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x060911, 0.015);

    const aspect = (container.clientWidth || 800) / Math.max(1, container.clientHeight || 600);
    this.camera = new THREE.PerspectiveCamera(40, aspect, 0.1, 160);
    this.camera.position.set(11.6, 8.6, 12.2);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.minDistance = 5.5;
    this.controls.maxDistance = 32;
    this.controls.maxPolarAngle = Math.PI * 0.58;
    this.controls.target.set(0, -0.7, 0);
    this.controls.update();
    this.controls.addEventListener('change', () => {
      this.renderDirty = true;
      this.renderUrgent = true;
    });

    this.scene.add(this.dioramaGroup);

    this.createStarfield();
    this.createPedestal();

    this.terrainMat = createTerrainMaterial();
    this.oceanMat = createOceanMaterial();
    this.magmaVolMat = createVolumetricMagmaMaterial();
    this.slabVolMat = createVolumetricSlabMaterial();
    this.mantleRibbonMat = createMantleConvectionMaterial(false);
    this.mantleGhostMat = createMantleConvectionMaterial(true);

    this.baseCapMesh = this.createBaseCap();
    this.dioramaGroup.add(this.baseCapMesh);

    for (let i = 0; i < 4; i++) {
      const slot = this.createWallSlot(false);
      this.perimeterWalls.push(slot);
      this.dioramaGroup.add(slot.mesh);
    }

    this.primaryCutWall = this.createWallSlot(true);
    this.secondaryCutWall = this.createWallSlot(true);
    this.dioramaGroup.add(this.primaryCutWall.mesh);
    this.dioramaGroup.add(this.secondaryCutWall.mesh);
    this.allWallSlots.push(...this.perimeterWalls, this.primaryCutWall, this.secondaryCutWall);

    // M21 Mantle Flow & M23 Watershed Groups
    this.mantleFlowGroup.visible = false;
    this.mantleFlowGroup.renderOrder = 6;
    this.dioramaGroup.add(this.mantleFlowGroup);

    this.watershedGroup.visible = false;
    this.watershedGroup.renderOrder = 7;
    this.dioramaGroup.add(this.watershedGroup);

    // Interactive Laser Cut / Dual-Fence Guide Frame (up to 64 line segments for curved frames)
    const frameGeo = new THREE.BufferGeometry();
    frameGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(128 * 3), 3));
    const frameMat = new THREE.LineBasicMaterial({
      color: 0xf5b041,
      transparent: true,
      opacity: 0.78,
    });
    this.sliceFrameLine = new THREE.LineSegments(frameGeo, frameMat);
    this.sliceFrameLine.frustumCulled = false;
    this.sliceGuideGroup.add(this.sliceFrameLine);

    const handleGeo = new THREE.OctahedronGeometry(0.28, 1);
    const handleMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.94,
    });
    this.sliceHandleMesh = new THREE.Mesh(handleGeo, handleMat);
    const ringGeo = new THREE.RingGeometry(0.35, 0.44, 24);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    this.sliceHandleMesh.add(ring);
    this.sliceGuideGroup.add(this.sliceHandleMesh);
    this.dioramaGroup.add(this.sliceGuideGroup);

    // M08 — 3D Borehole Rig Marker
    const shaftGeo = new THREE.CylinderGeometry(0.055, 0.055, 1, 12);
    const shaftMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.88,
    });
    this.drillShaftMesh = new THREE.Mesh(shaftGeo, shaftMat);
    this.drillRigGroup.add(this.drillShaftMesh);

    const collarRing = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.30, 28),
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
      })
    );
    collarRing.rotation.x = -Math.PI / 2;
    const beacon = new THREE.Mesh(
      new THREE.ConeGeometry(0.16, 0.42, 6),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    );
    beacon.rotation.x = Math.PI;
    beacon.position.y = 0.35;
    this.drillCollarGroup.add(collarRing, beacon);
    this.drillRigGroup.add(this.drillCollarGroup);
    this.drillRigGroup.visible = false;
    this.drillRigGroup.renderOrder = 8;
    this.dioramaGroup.add(this.drillRigGroup);

    // M12 — Instanced 3D Seismic Hypocenter Cloud
    const sCoreGeo = new THREE.SphereGeometry(0.11, 10, 8);
    const sCoreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
    });
    this.seismicCoreInstanced = new THREE.InstancedMesh(sCoreGeo, sCoreMat, MAX_SEISMIC_EVENTS);
    this.seismicCoreInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.seismicCoreInstanced.renderOrder = 7;
    this.seismicCoreInstanced.frustumCulled = false;

    const sRingGeo = new THREE.RingGeometry(0.14, 0.21, 18);
    sRingGeo.rotateX(-Math.PI / 2);
    const sRingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    });
    this.seismicRingInstanced = new THREE.InstancedMesh(sRingGeo, sRingMat, MAX_SEISMIC_EVENTS);
    this.seismicRingInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.seismicRingInstanced.renderOrder = 7;
    this.seismicRingInstanced.frustumCulled = false;

    this.seismicGroup.add(this.seismicCoreInstanced, this.seismicRingInstanced);

    // M13 — Fossil Horizon Pins Group
    this.fossilGroup.visible = false;
    this.fossilGroup.renderOrder = 8;
    this.dioramaGroup.add(this.fossilGroup);

    // M09 — Rainstorm & Glowing Runoff Particle Systems
    this.rainStreaks = this.createRainStreaks();
    this.runoffParticles = this.createRunoffParticles();
    this.rainstormGroup.add(this.rainStreaks.lines, this.runoffParticles.points);
    this.rainstormGroup.visible = false;
    this.dioramaGroup.add(this.rainstormGroup);

    // Overlays
    this.dioramaGroup.add(this.seismicGroup);
    this.dioramaGroup.add(this.vectorsGroup);
    this.dioramaGroup.add(this.windGroup);
    this.windRibbonMat = this.createWindRibbonMaterial();
    this.windParticles = this.createWindParticles();
    this.windGroup.add(this.windParticles.points);
    this.volcParticles = this.createVolcParticles();
    this.dioramaGroup.add(this.volcParticles.points);

    this.bindEvents();
    this.animate();
  }

  private getYScale(): number {
    return KM_TO_WORLD_Y * this.displayOptions.verticalExaggeration;
  }

  private getSeaLevelKm(): number {
    return this.displayOptions.seaLevelMeters / 1000;
  }

  private getCurvature(): number {
    return this.displayOptions.planetaryCurvature;
  }

  private toCurved(wx: number, wy: number, wz: number): THREE.Vector3 {
    const p = mapDioramaToSpherical(wx, wy, wz, this.getCurvature());
    return new THREE.Vector3(p.x, p.y, p.z);
  }

  private createWallSlot(isCutFace: boolean): WallSlot {
    // Subdivided wall geometry so M15 spherical planetary curvature bends cleanly with zero cracks
    const geo = new THREE.PlaneGeometry(1, 1, 64, 16);
    const { tex, data } = createProfileTexture();
    const mat = createStrataWallMaterial(tex, isCutFace);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = isCutFace ? 4 : 3;
    mesh.frustumCulled = false;
    return { mesh, tex, data };
  }

  private createBaseCap(): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
    const geo = new THREE.PlaneGeometry(WORLD_HALF_SIZE * 2, WORLD_HALF_SIZE * 2, 32, 32);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uSliceMode: { value: 0 },
        uClipNormal: { value: new THREE.Vector2(1, 0) },
        uClipOffset: { value: 0.0 },
        uCornerCut: { value: new THREE.Vector2(0.1, 0.1) },
        uCurvature: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        uniform float uCurvature;
        varying vec2 vNormXZ;
        ${GLSL_SPHERICAL_BEND}
        void main() {
          vec4 flatWp = modelMatrix * vec4(position, 1.0);
          vNormXZ = flatWp.xz / ${WORLD_HALF_SIZE.toFixed(2)};
          vec3 bentPos = applySphericalBend(flatWp.xyz, uCurvature);
          gl_Position = projectionMatrix * viewMatrix * vec4(bentPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform int uSliceMode;
        uniform vec2 uClipNormal;
        uniform float uClipOffset;
        uniform vec2 uCornerCut;
        varying vec2 vNormXZ;
        void main() {
          if (uSliceMode == 1 && dot(vNormXZ, uClipNormal) - uClipOffset > 0.001) discard;
          if (uSliceMode == 2 && vNormXZ.x > uCornerCut.x + 0.001 && vNormXZ.y > uCornerCut.y + 0.001) discard;
          float rad = length(vNormXZ);
          vec3 col = mix(vec3(0.24, 0.07, 0.07), vec3(0.09, 0.04, 0.06), smoothstep(0.0, 1.35, rad));
          float alpha = uSliceMode == 3 ? 0.20 : 1.0;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  private createStarfield(): void {
    const count = 420;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = 34 + Math.random() * 44;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      pos[i * 3 + 1] = r * Math.cos(phi);
      pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0x94a3b8,
      size: 0.14,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.scene.add(new THREE.Points(geo, mat));
  }

  private createPedestal(): void {
    const hs = WORLD_HALF_SIZE + 0.35;
    const pts: number[] = [];
    pts.push(-hs, 0, -hs, hs, 0, -hs);
    pts.push(hs, 0, -hs, hs, 0, hs);
    pts.push(hs, 0, hs, -hs, 0, hs);
    pts.push(-hs, 0, hs, -hs, 0, -hs);

    for (let i = -4; i <= 4; i++) {
      const p = (i / 4) * WORLD_HALF_SIZE;
      pts.push(p, 0, hs, p, 0, hs + 0.22);
      pts.push(p, 0, -hs, p, 0, -hs - 0.22);
      pts.push(hs, 0, p, hs + 0.22, 0, p);
      pts.push(-hs, 0, p, -hs - 0.22, 0, p);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x334155,
      transparent: true,
      opacity: 0.52,
    });
    this.pedestalGroup.add(new THREE.LineSegments(geo, mat));
    this.dioramaGroup.add(this.pedestalGroup);
  }

  /**
   * M16 — Custom animated GLSL ribbon shader for 3D atmospheric jetstream & orographic trails.
   * Renders flowing directional moisture pulses, misty windward cloud bands, and dry Foehn currents.
   */
  private createWindRibbonMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute vec2 aRibbonUv;
        attribute float aCondensation;
        attribute float aPhase;

        varying vec3 vColor;
        varying vec2 vUv;
        varying float vCond;
        varying float vPhase;

        void main() {
          vColor = aColor;
          vUv = aRibbonUv;
          vCond = aCondensation;
          vPhase = aPhase;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;

        varying vec3 vColor;
        varying vec2 vUv;
        varying float vCond;
        varying float vPhase;

        void main() {
          // Soft cross-ribbon feather + graceful tip taper
          float edge = sin(vUv.y * 3.14159265);
          float crossCore = pow(max(0.0, edge), 0.72);
          float endFade = smoothstep(0.0, 0.09, vUv.x) * smoothstep(1.0, 0.90, vUv.x);

          // Flowing downwind chevron streaks & jetstream velocity pulses
          float chevron = abs(vUv.y - 0.5) * 0.22;
          float streamCoord = fract(vUv.x * 3.8 - uTime * 0.52 + vPhase - chevron);
          float headPulse = smoothstep(0.18, 0.74, streamCoord) * smoothstep(1.0, 0.78, streamCoord);
          float fineStreak = 0.5 + 0.5 * sin((vUv.x * 26.0 - uTime * 4.2 + vPhase * 12.0));

          // Boost luminous cloud sheen over condensing windward ridges
          float cloudBoost = smoothstep(0.32, 0.88, vCond);
          vec3 col = vColor * (0.86 + 0.34 * headPulse + 0.14 * fineStreak);
          col = mix(col, vec3(0.96, 0.99, 1.0), cloudBoost * 0.42 * (0.5 + 0.5 * headPulse));

          float baseAlpha = 0.24 + 0.44 * headPulse + 0.22 * cloudBoost;
          float alpha = clamp(baseAlpha * crossCore * endFade, 0.0, 0.90);
          if (alpha < 0.015) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  /**
   * M16 — Builds smooth, curved 3D atmospheric jetstream & orographic ribbon strips respecting
   * M15 Planetary Curvature and live adiabatic humidity/condensation color coding.
   */
  private rebuildAtmosphericRibbons(state: GeologicalState): void {
    if (this.windRibbonMesh) {
      this.windRibbonMesh.geometry.dispose();
      this.windGroup.remove(this.windRibbonMesh);
      this.windRibbonMesh = null;
    }

    const ribbons = computeAtmosphericRibbons(state, 15, 56, this.getSeaLevelKm());
    this.atmosphericRibbons = ribbons;
    if (ribbons.length === 0) return;

    const yScale = this.getYScale();
    const curv = this.getCurvature();

    const positions: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const conds: number[] = [];
    const phases: number[] = [];
    const indices: number[] = [];

    const pCur = new THREE.Vector3();
    const pPrev = new THREE.Vector3();
    const pNext = new THREE.Vector3();
    const tangent = new THREE.Vector3();
    const upVec = new THREE.Vector3();
    const sideVec = new THREE.Vector3();

    let vertOffset = 0;

    for (const ribbon of ribbons) {
      const pts = ribbon.points;
      const M = pts.length;
      if (M < 2) continue;

      const curvedPts: THREE.Vector3[] = new Array(M);
      for (let i = 0; i < M; i++) {
        const pt = pts[i];
        const c = mapDioramaToSpherical(
          pt.x * WORLD_HALF_SIZE,
          pt.altitudeKm * yScale,
          pt.z * WORLD_HALF_SIZE,
          curv
        );
        curvedPts[i] = new THREE.Vector3(c.x, c.y, c.z);
      }

      for (let i = 0; i < M; i++) {
        const pt = pts[i];
        pCur.copy(curvedPts[i]);
        pPrev.copy(curvedPts[Math.max(0, i - 1)]);
        pNext.copy(curvedPts[Math.min(M - 1, i + 1)]);
        tangent.subVectors(pNext, pPrev);
        if (tangent.lengthSq() < 1e-8) tangent.set(1, 0, 0);
        else tangent.normalize();

        const up = sphericalUpNormal(pt.x * WORLD_HALF_SIZE, pt.z * WORLD_HALF_SIZE, curv);
        upVec.set(up.x, up.y, up.z);
        sideVec.crossVectors(tangent, upVec);
        if (sideVec.lengthSq() < 1e-8) sideVec.set(0, 0, 1);
        else sideVec.normalize();

        const taper = Math.sin(clamp(pt.t, 0, 1) * Math.PI);
        const halfWidth = (0.14 + 0.14 * pt.condensation) * (0.35 + 0.65 * Math.pow(taper, 0.45));
        const [r, g, b] = atmosphericRibbonColor(pt);

        // Left & right wing vertices of the ribbon strip
        positions.push(
          pCur.x - sideVec.x * halfWidth,
          pCur.y - sideVec.y * halfWidth,
          pCur.z - sideVec.z * halfWidth,
          pCur.x + sideVec.x * halfWidth,
          pCur.y + sideVec.y * halfWidth,
          pCur.z + sideVec.z * halfWidth
        );
        colors.push(r, g, b, r, g, b);
        uvs.push(pt.t, 0, pt.t, 1);
        conds.push(pt.condensation, pt.condensation);
        phases.push(ribbon.phase, ribbon.phase);

        if (i < M - 1) {
          const base = vertOffset + i * 2;
          indices.push(base, base + 1, base + 2);
          indices.push(base + 1, base + 3, base + 2);
        }
      }

      vertOffset += M * 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aRibbonUv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aCondensation', new THREE.Float32BufferAttribute(conds, 1));
    geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
    geo.setIndex(indices);

    this.windRibbonMesh = new THREE.Mesh(geo, this.windRibbonMat);
    this.windRibbonMesh.renderOrder = 6;
    this.windRibbonMesh.frustumCulled = false;
    this.windGroup.add(this.windRibbonMesh);
  }

  private createWindParticles(): {
    points: THREE.Points;
    positions: Float32Array;
    colors: Float32Array;
    seeds: Float32Array;
  } {
    const count = 240;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const seeds = new Float32Array(count * 3); // [ribbonFrac, tAlongRibbon, speedScale]
    for (let i = 0; i < count; i++) {
      seeds[i * 3] = i;
      seeds[i * 3 + 1] = Math.random();
      seeds[i * 3 + 2] = 0.22 + Math.random() * 0.16;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.14,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geo, mat);
    points.renderOrder = 7;
    points.frustumCulled = false;
    return { points, positions, colors, seeds };
  }

  private createVolcParticles(): {
    points: THREE.Points;
    positions: Float32Array;
    basePos: Float32Array;
    phases: Float32Array;
    count: number;
  } {
    const maxCount = 160;
    const positions = new Float32Array(maxCount * 3);
    const basePos = new Float32Array(maxCount * 3);
    const phases = new Float32Array(maxCount);
    for (let i = 0; i < maxCount; i++) phases[i] = Math.random();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xff8a2b,
      size: 0.13,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geo, mat);
    points.renderOrder = 7;
    return { points, positions, basePos, phases, count: 0 };
  }

  private createRainStreaks(): {
    lines: THREE.LineSegments;
    positions: Float32Array;
    seeds: Float32Array;
  } {
    const positions = new Float32Array(RAIN_STREAK_COUNT * 2 * 3);
    const seeds = new Float32Array(RAIN_STREAK_COUNT * 4); // xNorm, zNorm, phase, speed
    for (let i = 0; i < RAIN_STREAK_COUNT; i++) {
      seeds[i * 4] = (Math.random() * 2 - 1) * 0.96;
      seeds[i * 4 + 1] = (Math.random() * 2 - 1) * 0.96;
      seeds[i * 4 + 2] = Math.random();
      seeds[i * 4 + 3] = 0.8 + Math.random() * 0.7;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.renderOrder = 8;
    lines.frustumCulled = false;
    return { lines, positions, seeds };
  }

  private createRunoffParticles(): {
    points: THREE.Points;
    positions: Float32Array;
    colors: Float32Array;
    count: number;
  } {
    const positions = new Float32Array(RUNOFF_PARTICLE_COUNT * 3);
    const colors = new Float32Array(RUNOFF_PARTICLE_COUNT * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.21,
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geo, mat);
    points.renderOrder = 8;
    points.frustumCulled = false;
    return { points, positions, colors, count: 0 };
  }

  /**
   * Updates 3D diorama meshes, volumetric magma/slab bodies, seismic cloud, fossil pins,
   * M21 mantle convection, M23 watersheds, and borehole log.
   * Reuses pre-allocated TypedArray buffers to eliminate per-frame GC churn during playback.
   */
  public setGeologicalState(
    state: GeologicalState,
    opts?: SetGeologicalStateOptions
  ): void {
    const lightweight = Boolean(opts?.lightweight);

    // Reuse pre-allocated buffers in-place (zero TypedArray allocation on steady-state ticks)
    const working = copyGeologicalStateInto(state, this.currentState);
    this.currentState = working;
    this.erosionState = reinitHydraulicErosionState(working, this.erosionState);
    this.erosionAccumSec = 0;
    this.erosionWallRefreshTick = 0;
    this.runoffParticles.count = 0;
    this.runoffParticles.points.geometry.setDrawRange(0, 0);
    this.callbacks.onErosionTelemetry({ ...this.erosionState.telemetry });

    // M21 — Always refresh lightweight surface geothermal heat-flow buffer (<0.25 ms) for hover probe
    const hf = computeSurfaceHeatFlow(working, this.cachedHeatFlowBuffer ?? undefined);
    this.cachedHeatFlowBuffer = hf.heatFlowMwM2;

    this.rebuildSurfaceGeometry(working);

    // Mark overlays dirty; rebuild immediately if visible (or if non-lightweight full update)
    this.volumetricDirty = true;
    this.plateVectorsDirty = true;
    this.windRibbonsDirty = true;
    this.seismicDirty = true;
    this.fossilsDirty = true;
    this.mantleFlowDirty = true;
    this.watershedDirty = true;

    const showXray = this.displayOptions.viewMode === 'xray';
    const showQuakes =
      this.displayOptions.showSeismic ||
      this.displayOptions.viewMode === 'tectonics' ||
      showXray;
    const showVec =
      this.displayOptions.showPlateVectors || this.displayOptions.viewMode === 'tectonics';
    const showWind =
      this.displayOptions.showWindStreams || this.displayOptions.viewMode === 'climate';

    if (!lightweight || this.sliceConfig.mode !== 'fence') {
      // During continuous playback, throttle perimeter walls to every 2nd simulation step to halve texture uploads
      if (!lightweight || this.playbackWallTick % 2 === 0) {
        this.updatePerimeterWalls(working);
      }
      this.playbackWallTick++;
    }
    this.updateActiveCutWalls(working);
    this.rebuildVolcanicEmbers(working);

    if (showXray || !lightweight) {
      this.rebuildVolumetricSubsurface(working);
      this.volumetricDirty = false;
    }
    if (showVec) {
      this.rebuildPlateVectors(working);
      this.plateVectorsDirty = false;
    }
    if (showWind) {
      this.rebuildAtmosphericRibbons(working);
      this.windRibbonsDirty = false;
    }
    if (showQuakes || !lightweight) {
      this.rebuildSeismicCloud(working);
      this.seismicDirty = false;
    }
    if (this.displayOptions.showFossils || !lightweight) {
      this.rebuildFossilPins(working);
      this.fossilsDirty = false;
    }
    if (this.displayOptions.showMantleFlow) {
      if (!lightweight || !this.softwareGlDetected || this.playbackWallTick % 3 === 1) {
        this.rebuildMantleConvection(working);
        this.mantleFlowDirty = false;
      }
    }
    if (this.displayOptions.showWatersheds) {
      // On slow software WebGL during continuous playback, throttle heavy Priority-Flood D8 rebuilds
      if (!lightweight || !this.softwareGlDetected || this.playbackWallTick % 4 === 1) {
        this.rebuildWatershedOverlay(working);
        this.watershedDirty = false;
      }
    }

    if (this.activeDrillCoord) {
      this.drillAt(this.activeDrillCoord.x, this.activeDrillCoord.z);
    }
    this.syncShaderUniforms(!lightweight);
  }

  /**
   * M09 — Resets live eroded canyons & alluvial deltas cleanly back to untouched snapshot relief.
   */
  public resetErosion(freshState?: GeologicalState): void {
    if (!this.currentState) return;
    if (freshState) {
      this.setGeologicalState(freshState);
      return;
    }
    if (this.erosionState) {
      resetHydraulicErosion(this.currentState, this.erosionState);
      this.callbacks.onErosionTelemetry({ ...this.erosionState.telemetry });
      this.runoffParticles.count = 0;
      this.runoffParticles.points.geometry.setDrawRange(0, 0);
      this.rebuildSurfaceGeometry(this.currentState);
      this.updatePerimeterWalls(this.currentState);
      this.updateActiveCutWalls(this.currentState);
      if (this.displayOptions.showWindStreams || this.displayOptions.viewMode === 'climate') {
        this.rebuildAtmosphericRibbons(this.currentState);
        this.windRibbonsDirty = false;
      } else {
        this.windRibbonsDirty = true;
      }
      this.rebuildFossilPins(this.currentState);
      this.fossilsDirty = false;
      if (this.displayOptions.showWatersheds) {
        this.rebuildWatershedOverlay(this.currentState);
        this.watershedDirty = false;
      } else {
        this.watershedDirty = true;
      }
      this.syncShaderUniforms();
    }
  }

  public setSliceConfig(slice: SliceConfig): void {
    this.sliceConfig = { ...slice };
    if (this.currentState) {
      this.updateActiveCutWalls(this.currentState);
      if (this.displayOptions.showWatersheds && !this.watershedDirty) {
        this.rebuildWatershedLinesMesh();
      }
    }
    this.syncShaderUniforms();
  }

  public setDisplayOptions(opts: Partial<SceneDisplayOptions>): void {
    const prevExag = this.displayOptions.verticalExaggeration;
    const prevSea = this.displayOptions.seaLevelMeters;
    const prevCurv = this.displayOptions.planetaryCurvature;
    this.displayOptions = { ...this.displayOptions, ...opts };
    this.controls.autoRotate = this.displayOptions.autoOrbit;
    this.controls.autoRotateSpeed = 0.65;

    this.updateCursorStyle();

    if (this.currentState) {
      const exagChanged = Math.abs(prevExag - this.displayOptions.verticalExaggeration) > 1e-4;
      const curvChanged = Math.abs(prevCurv - this.displayOptions.planetaryCurvature) > 1e-4;
      const seaChanged = Math.abs(prevSea - this.displayOptions.seaLevelMeters) > 1e-4;

      if (exagChanged || curvChanged) {
        this.rebuildSurfaceGeometry(this.currentState);
        if (exagChanged) {
          this.volumetricDirty = true;
          this.updatePerimeterWalls(this.currentState);
        }
        this.updateActiveCutWalls(this.currentState);
        this.plateVectorsDirty = true;
        this.windRibbonsDirty = true;
        this.mantleFlowDirty = true;
        this.rebuildVolcanicEmbers(this.currentState);
        this.updateSeismicInstances(this.clock.elapsedTime);
        this.updateFossilPinTransforms(this.clock.elapsedTime);
        if (this.displayOptions.showWatersheds && this.watershedAnalysis) {
          this.rebuildWatershedLinesMesh();
        }
        if (this.activeDrillCoord) {
          this.updateDrillMarkerVisual(this.currentState, this.activeDrillCoord.x, this.activeDrillCoord.z);
        }
      } else if (seaChanged) {
        this.updateOceanSurfaceDepth(this.currentState);
        this.windRibbonsDirty = true;
        this.watershedDirty = true;
        if (this.activeDrillCoord) {
          this.drillAt(this.activeDrillCoord.x, this.activeDrillCoord.z);
        }
      }

      // Materialize any dirty overlays that are now visible
      const showXray = this.displayOptions.viewMode === 'xray';
      const showQuakes =
        this.displayOptions.showSeismic ||
        this.displayOptions.viewMode === 'tectonics' ||
        showXray;
      const showVec =
        this.displayOptions.showPlateVectors || this.displayOptions.viewMode === 'tectonics';
      const showWind =
        this.displayOptions.showWindStreams || this.displayOptions.viewMode === 'climate';

      if (showXray && this.volumetricDirty) {
        this.rebuildVolumetricSubsurface(this.currentState);
        this.volumetricDirty = false;
      }
      if (showVec && this.plateVectorsDirty) {
        this.rebuildPlateVectors(this.currentState);
        this.plateVectorsDirty = false;
      }
      if (showWind && this.windRibbonsDirty) {
        this.rebuildAtmosphericRibbons(this.currentState);
        this.windRibbonsDirty = false;
      }
      if (showQuakes && this.seismicDirty) {
        this.rebuildSeismicCloud(this.currentState);
        this.seismicDirty = false;
      }
      if (this.displayOptions.showFossils && this.fossilsDirty) {
        this.rebuildFossilPins(this.currentState);
        this.fossilsDirty = false;
      }
      if (this.displayOptions.showMantleFlow && this.mantleFlowDirty) {
        this.rebuildMantleConvection(this.currentState);
        this.mantleFlowDirty = false;
      }
      if (this.displayOptions.showWatersheds && this.watershedDirty) {
        this.rebuildWatershedOverlay(this.currentState);
        this.watershedDirty = false;
      }
    }
    this.syncShaderUniforms();
  }

  /**
   * M23 — Selects a single major river watershed (1..6) to illuminate from headwaters to delta,
   * or 0 to highlight all major basins simultaneously.
   */
  public selectWatershed(basinId: number): void {
    const valid =
      basinId > 0 &&
      this.watershedAnalysis != null &&
      this.watershedAnalysis.basins.some((b) => b.id === basinId);
    this.selectedWatershedId = valid ? basinId : 0;
    if (this.displayOptions.showWatersheds && this.watershedAnalysis) {
      this.rebuildWatershedLinesMesh();
    }
    this.syncShaderUniforms();
    const match =
      this.selectedWatershedId > 0
        ? this.watershedAnalysis?.basins.find((b) => b.id === this.selectedWatershedId) ?? null
        : null;
    this.callbacks.onWatershedSelected?.(match);
  }

  public getWatershedAnalysis(): WatershedAnalysis | null {
    return this.watershedAnalysis;
  }

  /**
   * M21 — Samples cached surface geothermal heat flow (mW/m²) at normalized coordinates.
   */
  public sampleHeatFlow(xNorm: number, zNorm: number): number | null {
    if (!this.currentState) return null;
    return sampleHeatFlowAt(this.currentState, xNorm, zNorm, this.cachedHeatFlowBuffer);
  }

  /**
   * M25 — Selects a seismic hypocenter by ID (highlighting it in the 3D Wadati-Benioff cloud),
   * or null to clear selection.
   */
  public selectSeismicEvent(eventId: number | null): void {
    this.selectedSeismicId = eventId;
    this.refreshSeismicColors();
    if (this.seismicGroup.visible && this.seismicEvents.length > 0) {
      this.updateSeismicInstances(this.clock.elapsedTime);
    }
  }

  private updateCursorStyle(): void {
    if (this.isDraggingSlice) {
      this.renderer.domElement.style.cursor = 'grabbing';
    } else if (this.isPointerHoveringHandle) {
      this.renderer.domElement.style.cursor = 'grab';
    } else if (this.isPointerHoveringFossil || this.isPointerHoveringSeismic) {
      this.renderer.domElement.style.cursor = 'pointer';
    } else if (this.displayOptions.drillMode) {
      this.renderer.domElement.style.cursor = 'crosshair';
    } else if (this.displayOptions.showWatersheds) {
      this.renderer.domElement.style.cursor = 'pointer';
    } else {
      this.renderer.domElement.style.cursor = 'default';
    }
  }

  public drillAt(xNorm: number, zNorm: number): void {
    if (!this.currentState) return;
    const cx = clamp(xNorm, -0.96, 0.96);
    const cz = clamp(zNorm, -0.96, 0.96);
    this.activeDrillCoord = { x: cx, z: cz };
    const core = extractBoreholeCore(
      this.currentState,
      cx,
      cz,
      this.displayOptions.seaLevelMeters
    );
    this.updateDrillMarkerVisual(this.currentState, cx, cz);
    this.callbacks.onCoreDrilled(core);
  }

  public clearBorehole(): void {
    this.activeDrillCoord = null;
    this.drillRigGroup.visible = false;
    this.callbacks.onCoreDrilled(null);
  }

  /**
   * M13 — Highlights a selected paleontological fossil pin by id (or clears highlight).
   */
  public selectFossilSite(siteId: string | null): void {
    this.selectedFossilId = siteId;
    this.updateFossilPinTransforms(this.clock.elapsedTime);
  }

  public getFossilSites(): FossilSite[] {
    return this.fossilEntries.map((e) => e.site);
  }

  private updateDrillMarkerVisual(state: GeologicalState, xNorm: number, zNorm: number): void {
    const yScale = this.getYScale();
    const core = extractBoreholeCore(state, xNorm, zNorm, this.displayOptions.seaLevelMeters);
    const wx = xNorm * WORLD_HALF_SIZE;
    const wz = zNorm * WORLD_HALF_SIZE;
    const topY = Math.max(core.surfaceElevationKm, core.seaLevelKm) * yScale + 0.12;
    const botY = BASE_DEPTH_KM * yScale;

    const topPt = this.toCurved(wx, topY, wz);
    const botPt = this.toCurved(wx, botY, wz);
    const dir = new THREE.Vector3().subVectors(topPt, botPt);
    const shaftLen = Math.max(0.5, dir.length());
    const radialUp = dir.clone().normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), radialUp);

    this.drillRigGroup.visible = true;
    this.drillShaftMesh.position.copy(topPt).add(botPt).multiplyScalar(0.5);
    this.drillShaftMesh.quaternion.copy(quat);
    this.drillShaftMesh.scale.set(1, shaftLen, 1);
    this.drillCollarGroup.position.copy(topPt);
    this.drillCollarGroup.quaternion.copy(quat);
  }

  public resetCamera(): void {
    this.cancelCameraTransition(true);
    this.applyCameraPose(DEFAULT_CAMERA_POSE);
    this.renderDirty = true;
    this.renderUrgent = true;
  }

  /**
   * M18 — Smoothly positions camera along spherical orbit coordinates for guided museum tours.
   */
  public setCameraOrbitPose(
    azimuthRad: number,
    polarRad: number,
    distance: number,
    targetY = -0.7,
    targetX = 0,
    targetZ = 0
  ): void {
    this.applyCameraPose({
      azimuthRad,
      polarRad,
      distance,
      targetX,
      targetY,
      targetZ,
    });
  }

  private applyCameraPose(rawPose: CameraPose): void {
    const pose = clampCameraPose(rawPose);
    const sinP = Math.sin(pose.polarRad);
    const x = pose.targetX + pose.distance * sinP * Math.sin(pose.azimuthRad);
    const y = pose.targetY + pose.distance * Math.cos(pose.polarRad);
    const z = pose.targetZ + pose.distance * sinP * Math.cos(pose.azimuthRad);
    this.controls.target.set(pose.targetX, pose.targetY, pose.targetZ);
    this.camera.position.set(x, y, z);
    this.camera.lookAt(pose.targetX, pose.targetY, pose.targetZ);
    this.controls.update();
  }

  public getCameraOrbitPose(): CameraPose {
    const targetX = this.controls.target.x;
    const targetY = this.controls.target.y;
    const targetZ = this.controls.target.z;
    const dx = this.camera.position.x - targetX;
    const dy = this.camera.position.y - targetY;
    const dz = this.camera.position.z - targetZ;
    const distance = Math.max(0.001, Math.hypot(dx, dy, dz));
    const polarRad = Math.acos(clamp(dy / distance, -1, 1));
    const azimuthRad = Math.atan2(dx, dz);
    return { azimuthRad, polarRad, distance, targetX, targetY, targetZ };
  }

  /**
   * M28 — Smoothly flies the camera along a cubic-eased arc spline to the given target pose.
   */
  public flyToCameraPose(targetPose: CameraPose, durationSec = 1.25, arcLift = 1.4): void {
    const from = this.getCameraOrbitPose();
    const to = clampCameraPose(targetPose);
    this.cameraTransition = {
      from,
      to,
      elapsedSec: 0,
      durationSec: Math.max(0.25, durationSec),
      arcLift,
    };
    this.renderDirty = true;
    this.renderUrgent = true;
  }

  /**
   * M28 — Transitions camera smoothly to one of the 4 exhibition camera presets.
   */
  public flyToCameraPreset(
    presetId: CameraPresetId,
    durationSec = 1.25,
    fromFlyover = false
  ): void {
    if (!fromFlyover && this.autoFlyoverActive) {
      this.autoFlyoverActive = false;
    }
    const cfg = CAMERA_PRESET_MAP[presetId] ?? CAMERA_PRESETS[0];
    const target = resolveCameraPresetPose(presetId, this.currentState, this.sliceConfig);
    this.activeCameraPreset = presetId;
    this.flyToCameraPose(target, durationSec, cfg.arcLift);
    this.callbacks.onCameraPresetChanged?.(this.activeCameraPreset, this.autoFlyoverActive);
  }

  /**
   * M28 — Toggles continuous museum-exhibit Auto-Flyover cycling smoothly through all 4 exhibition angles.
   */
  public setAutoFlyover(enabled: boolean): void {
    if (this.autoFlyoverActive === enabled) return;
    this.autoFlyoverActive = enabled;
    if (enabled) {
      const startIdx = this.activeCameraPreset
        ? Math.max(0, CAMERA_PRESETS.findIndex((p) => p.id === this.activeCameraPreset))
        : 0;
      this.autoFlyoverIndex = startIdx;
      this.autoFlyoverHoldSec = 0;
      this.flyToCameraPreset(CAMERA_PRESETS[startIdx].id, 1.5, true);
    } else {
      this.cameraTransition = null;
      this.callbacks.onCameraPresetChanged?.(this.activeCameraPreset, false);
    }
  }

  public isAutoFlyoverActive(): boolean {
    return this.autoFlyoverActive;
  }

  public cancelCameraTransition(clearPreset = false): void {
    const hadAny =
      this.cameraTransition !== null ||
      this.autoFlyoverActive ||
      (clearPreset && this.activeCameraPreset !== null);
    this.cameraTransition = null;
    this.autoFlyoverActive = false;
    if (clearPreset) {
      this.activeCameraPreset = null;
    }
    if (hadAny) {
      this.callbacks.onCameraPresetChanged?.(this.activeCameraPreset, false);
    }
  }

  private stepCameraTransition(dt: number): void {
    if (this.cameraTransition) {
      this.cameraTransition.elapsedSec += dt;
      const t = clamp(this.cameraTransition.elapsedSec / this.cameraTransition.durationSec, 0, 1);
      const pose = evaluateCameraSpline(
        this.cameraTransition.from,
        this.cameraTransition.to,
        t,
        this.cameraTransition.arcLift
      );
      this.applyCameraPose(pose);
      this.renderDirty = true;
      if (t >= 1) {
        this.cameraTransition = null;
        this.autoFlyoverHoldSec = 0;
      }
      return;
    }

    if (this.autoFlyoverActive) {
      this.autoFlyoverHoldSec += dt;
      // Gentle slow drift while holding each exhibition angle before flying to the next
      const cur = this.getCameraOrbitPose();
      cur.azimuthRad += dt * 0.14;
      this.applyCameraPose(cur);
      this.renderDirty = true;

      if (this.autoFlyoverHoldSec >= 3.2) {
        this.autoFlyoverIndex = (this.autoFlyoverIndex + 1) % CAMERA_PRESETS.length;
        this.autoFlyoverHoldSec = 0;
        this.flyToCameraPreset(CAMERA_PRESETS[this.autoFlyoverIndex].id, 1.75, true);
      }
    }
  }

  /**
   * M20 — Returns live WebGLRenderer draw call & geometry triangle counts.
   */
  public getRenderStats(): FrameRenderStats {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  private positionWallMesh(
    mesh: THREE.Mesh,
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    normalX: number,
    normalZ: number
  ): void {
    const yScale = this.getYScale();
    const wx0 = x0 * WORLD_HALF_SIZE;
    const wz0 = z0 * WORLD_HALF_SIZE;
    const wx1 = x1 * WORLD_HALF_SIZE;
    const wz1 = z1 * WORLD_HALF_SIZE;

    const dx = wx1 - wx0;
    const dz = wz1 - wz0;
    const width = Math.hypot(dx, dz);
    const heightKm = MAX_ELEVATION_KM - BASE_DEPTH_KM;
    const heightWorld = heightKm * yScale;

    if (width < 1e-4) {
      mesh.visible = false;
      return;
    }

    mesh.visible = true;
    const midX = (wx0 + wx1) * 0.5;
    const midZ = (wz0 + wz1) * 0.5;
    const midY = ((BASE_DEPTH_KM + MAX_ELEVATION_KM) * 0.5) * yScale;

    mesh.position.set(midX, midY, midZ);
    mesh.scale.set(width, heightWorld, 1);

    const right = new THREE.Vector3(dx / width, 0, dz / width);
    const up = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3(normalX, 0, normalZ).normalize();
    const mat4 = new THREE.Matrix4().makeBasis(right, up, fwd);
    mesh.quaternion.setFromRotationMatrix(mat4);
  }

  private updateOceanSurfaceDepth(state: GeologicalState): void {
    if (!this.oceanMesh) return;
    const yScale = this.getYScale();
    const seaLevelKm = this.getSeaLevelKm();
    this.oceanMesh.position.y = seaLevelKm * yScale;
    const oDepth = this.oceanMesh.geometry.attributes.aDepth as THREE.BufferAttribute;
    const count = state.gridSize * state.gridSize;
    for (let i = 0; i < count; i++) {
      oDepth.setX(i, Math.max(0, seaLevelKm - state.elevation[i]));
    }
    oDepth.needsUpdate = true;
  }

  private rebuildSurfaceGeometry(state: GeologicalState): void {
    const N = state.gridSize;
    const yScale = this.getYScale();
    const seaLevelKm = this.getSeaLevelKm();
    const curv = this.getCurvature();
    const count = N * N;

    const baseY = BASE_DEPTH_KM * yScale;
    this.baseCapMesh.position.y = baseY;
    this.pedestalGroup.position.y = baseY - 0.14;
    this.pedestalGroup.visible = curv < 0.12;

    if (!this.terrainMesh || this.terrainMesh.geometry.attributes.position.count !== count) {
      if (this.terrainMesh) {
        this.terrainMesh.geometry.dispose();
        this.dioramaGroup.remove(this.terrainMesh);
      }
      if (this.oceanMesh) {
        this.oceanMesh.geometry.dispose();
        this.dioramaGroup.remove(this.oceanMesh);
      }

      const tGeo = new THREE.PlaneGeometry(WORLD_HALF_SIZE * 2, WORLD_HALF_SIZE * 2, N - 1, N - 1);
      tGeo.rotateX(-Math.PI / 2);

      // Preserve exact normalized flat XZ coordinates for Cake-Slicer/Fence clipping under M15 curvature
      const normXZ = new Float32Array(count * 2);
      const posAttr = tGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < count; i++) {
        normXZ[i * 2] = posAttr.getX(i) / WORLD_HALF_SIZE;
        normXZ[i * 2 + 1] = posAttr.getZ(i) / WORLD_HALF_SIZE;
      }
      tGeo.setAttribute('aNormXZ', new THREE.BufferAttribute(normXZ, 2));
      tGeo.setAttribute('aElevKm', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aPrecip', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aTemp', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aStrain', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aRiver', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aVolc', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aFault', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aCrust', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aSedimentFlux', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aDeltaDeposit', new THREE.BufferAttribute(new Float32Array(count), 1));
      tGeo.setAttribute('aBasinData', new THREE.BufferAttribute(new Float32Array(count * 3), 3));

      this.terrainMesh = new THREE.Mesh(tGeo, this.terrainMat);
      this.terrainMesh.renderOrder = 2;
      this.terrainMesh.frustumCulled = false;
      this.dioramaGroup.add(this.terrainMesh);

      const oGeo = new THREE.PlaneGeometry(WORLD_HALF_SIZE * 2, WORLD_HALF_SIZE * 2, N - 1, N - 1);
      oGeo.rotateX(-Math.PI / 2);
      oGeo.setAttribute('aDepth', new THREE.BufferAttribute(new Float32Array(count), 1));
      this.oceanMesh = new THREE.Mesh(oGeo, this.oceanMat);
      this.oceanMesh.renderOrder = 5;
      this.oceanMesh.frustumCulled = false;
      this.dioramaGroup.add(this.oceanMesh);
    }

    const tGeo = this.terrainMesh.geometry;
    const pos = tGeo.attributes.position as THREE.BufferAttribute;
    const aNormXZ = tGeo.attributes.aNormXZ as THREE.BufferAttribute;
    const aElev = tGeo.attributes.aElevKm as THREE.BufferAttribute;
    const aPrecip = tGeo.attributes.aPrecip as THREE.BufferAttribute;
    const aTemp = tGeo.attributes.aTemp as THREE.BufferAttribute;
    const aStrain = tGeo.attributes.aStrain as THREE.BufferAttribute;
    const aRiver = tGeo.attributes.aRiver as THREE.BufferAttribute;
    const aVolc = tGeo.attributes.aVolc as THREE.BufferAttribute;
    const aFault = tGeo.attributes.aFault as THREE.BufferAttribute;
    const aCrust = tGeo.attributes.aCrust as THREE.BufferAttribute;
    const aSedFlux = tGeo.attributes.aSedimentFlux as THREE.BufferAttribute;
    const aDeltaDep = tGeo.attributes.aDeltaDeposit as THREE.BufferAttribute;

    const oDepth = this.oceanMesh!.geometry.attributes.aDepth as THREE.BufferAttribute;
    this.oceanMesh!.position.y = seaLevelKm * yScale;

    // Direct Float32Array bulk copies (zero GC churn)
    (aElev.array as Float32Array).set(state.elevation);
    (aPrecip.array as Float32Array).set(state.precipitation);
    (aTemp.array as Float32Array).set(state.temperature);
    (aStrain.array as Float32Array).set(state.strain);
    (aRiver.array as Float32Array).set(state.riverFlow);
    (aVolc.array as Float32Array).set(state.volcanism);
    (aFault.array as Float32Array).set(state.faultSlip);
    (aCrust.array as Float32Array).set(state.crustType);

    const sedDst = aSedFlux.array as Float32Array;
    const deltaDst = aDeltaDep.array as Float32Array;
    if (this.erosionState) {
      sedDst.set(this.erosionState.sedimentFlux);
      deltaDst.set(this.erosionState.deltaDeposit);
    } else {
      sedDst.fill(0);
      deltaDst.fill(0);
    }

    const posArr = pos.array as Float32Array;
    const normXZArr = aNormXZ.array as Float32Array;
    const depthArr = oDepth.array as Float32Array;
    const elevSrc = state.elevation;

    if (curv <= 0.0001) {
      for (let i = 0; i < count; i++) {
        const elev = elevSrc[i];
        const i3 = i * 3;
        const i2 = i * 2;
        posArr[i3] = normXZArr[i2] * WORLD_HALF_SIZE;
        posArr[i3 + 1] = elev * yScale;
        posArr[i3 + 2] = normXZArr[i2 + 1] * WORLD_HALF_SIZE;
        depthArr[i] = seaLevelKm > elev ? seaLevelKm - elev : 0;
      }
    } else {
      const R = SPHERICAL_MIN_RADIUS / curv;
      const invR = 1 / R;
      for (let i = 0; i < count; i++) {
        const elev = elevSrc[i];
        const i3 = i * 3;
        const i2 = i * 2;
        const wx = normXZArr[i2] * WORLD_HALF_SIZE;
        const wz = normXZArr[i2 + 1] * WORLD_HALF_SIZE;
        const wy = elev * yScale;
        const s = Math.hypot(wx, wz);
        const theta = s * invR;
        const sinRatio = theta > 0.0001 ? Math.sin(theta) / theta : 1 - (theta * theta) / 6;
        const r = R + wy;
        const radialScale = r * invR;
        posArr[i3] = radialScale * wx * sinRatio;
        posArr[i3 + 1] = r * Math.cos(theta) - R;
        posArr[i3 + 2] = radialScale * wz * sinRatio;
        depthArr[i] = seaLevelKm > elev ? seaLevelKm - elev : 0;
      }
    }

    pos.needsUpdate = true;
    aElev.needsUpdate = true;
    aPrecip.needsUpdate = true;
    aTemp.needsUpdate = true;
    aStrain.needsUpdate = true;
    aRiver.needsUpdate = true;
    aVolc.needsUpdate = true;
    aFault.needsUpdate = true;
    aCrust.needsUpdate = true;
    aSedFlux.needsUpdate = true;
    aDeltaDep.needsUpdate = true;
    oDepth.needsUpdate = true;

    tGeo.computeVertexNormals();
    tGeo.computeBoundingSphere();
  }

  /**
   * M09 — Fast incremental vertex/attribute refresh during live rainstorm hydraulic erosion.
   */
  private updateTerrainAfterErosionStep(state: GeologicalState): void {
    if (!this.terrainMesh || !this.oceanMesh || !this.erosionState) return;
    const yScale = this.getYScale();
    const seaLevelKm = this.getSeaLevelKm();
    const curv = this.getCurvature();
    const count = state.gridSize * state.gridSize;

    const tGeo = this.terrainMesh.geometry;
    const pos = tGeo.attributes.position as THREE.BufferAttribute;
    const aNormXZ = tGeo.attributes.aNormXZ as THREE.BufferAttribute;
    const aElev = tGeo.attributes.aElevKm as THREE.BufferAttribute;
    const aRiver = tGeo.attributes.aRiver as THREE.BufferAttribute;
    const aSedFlux = tGeo.attributes.aSedimentFlux as THREE.BufferAttribute;
    const aDeltaDep = tGeo.attributes.aDeltaDeposit as THREE.BufferAttribute;
    const oDepth = this.oceanMesh.geometry.attributes.aDepth as THREE.BufferAttribute;

    (aElev.array as Float32Array).set(state.elevation);
    (aRiver.array as Float32Array).set(state.riverFlow);
    (aSedFlux.array as Float32Array).set(this.erosionState.sedimentFlux);
    (aDeltaDep.array as Float32Array).set(this.erosionState.deltaDeposit);

    const posArr = pos.array as Float32Array;
    const normXZArr = aNormXZ.array as Float32Array;
    const depthArr = oDepth.array as Float32Array;
    const elevSrc = state.elevation;

    if (curv <= 0.0001) {
      for (let i = 0; i < count; i++) {
        const elev = elevSrc[i];
        posArr[i * 3 + 1] = elev * yScale;
        depthArr[i] = seaLevelKm > elev ? seaLevelKm - elev : 0;
      }
    } else {
      const R = SPHERICAL_MIN_RADIUS / curv;
      const invR = 1 / R;
      for (let i = 0; i < count; i++) {
        const elev = elevSrc[i];
        const i3 = i * 3;
        const i2 = i * 2;
        const wx = normXZArr[i2] * WORLD_HALF_SIZE;
        const wz = normXZArr[i2 + 1] * WORLD_HALF_SIZE;
        const wy = elev * yScale;
        const s = Math.hypot(wx, wz);
        const theta = s * invR;
        const sinRatio = theta > 0.0001 ? Math.sin(theta) / theta : 1 - (theta * theta) / 6;
        const r = R + wy;
        const radialScale = r * invR;
        posArr[i3] = radialScale * wx * sinRatio;
        posArr[i3 + 1] = r * Math.cos(theta) - R;
        posArr[i3 + 2] = radialScale * wz * sinRatio;
        depthArr[i] = seaLevelKm > elev ? seaLevelKm - elev : 0;
      }
    }

    pos.needsUpdate = true;
    aElev.needsUpdate = true;
    aRiver.needsUpdate = true;
    aSedFlux.needsUpdate = true;
    aDeltaDep.needsUpdate = true;
    oDepth.needsUpdate = true;
    tGeo.computeVertexNormals();
  }

  /**
   * M21 — Builds glowing animated 3D asthenospheric mantle convection ribbon arrows
   * (crimson upwelling plumes -> orange lateral ridge push -> cyan downwelling slab pull)
   * with crossed twin-ribbons so convection loops stay vivid from every orbit & cutaway angle.
   */
  private rebuildMantleConvection(state: GeologicalState): void {
    if (this.mantleRibbonMesh) {
      this.mantleRibbonMesh.geometry.dispose();
      this.mantleFlowGroup.remove(this.mantleRibbonMesh);
      this.mantleRibbonMesh = null;
    }
    if (this.mantleGhostMesh) {
      this.mantleFlowGroup.remove(this.mantleGhostMesh);
      this.mantleGhostMesh = null;
    }

    const field = computeMantleConvection(
      state,
      24,
      30,
      this.cachedHeatFlowBuffer ?? undefined
    );
    this.cachedHeatFlowBuffer = field.heatFlowMwM2;
    this.mantleField = field;

    if (field.streamlines.length === 0) return;

    const yScale = this.getYScale();
    const curv = this.getCurvature();

    const positions: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const normXZs: number[] = [];
    const phases: number[] = [];
    const indices: number[] = [];

    const pCur = new THREE.Vector3();
    const pPrev = new THREE.Vector3();
    const pNext = new THREE.Vector3();
    const tangent = new THREE.Vector3();
    const refUp = new THREE.Vector3(0, 1, 0);
    const altUp = new THREE.Vector3(1, 0, 0);
    const side1 = new THREE.Vector3();
    const side2 = new THREE.Vector3();

    let vertOffset = 0;

    for (const line of field.streamlines) {
      const pts = line.points;
      const M = pts.length;
      if (M < 3) continue;

      const curvedPts: THREE.Vector3[] = new Array(M);
      for (let i = 0; i < M; i++) {
        const pt = pts[i];
        const c = mapDioramaToSpherical(
          pt.x * WORLD_HALF_SIZE,
          pt.elevationKm * yScale,
          pt.z * WORLD_HALF_SIZE,
          curv
        );
        curvedPts[i] = new THREE.Vector3(c.x, c.y, c.z);
      }

      // Emit crossed twin-ribbon (+ profile) so both vertical plumes and lateral limbs stay visible at all angles
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < M; i++) {
          const pt = pts[i];
          pCur.copy(curvedPts[i]);
          pPrev.copy(curvedPts[Math.max(0, i - 1)]);
          pNext.copy(curvedPts[Math.min(M - 1, i + 1)]);
          tangent.subVectors(pNext, pPrev);
          if (tangent.lengthSq() < 1e-8) tangent.set(0, 1, 0);
          else tangent.normalize();

          const up = Math.abs(tangent.dot(refUp)) > 0.9 ? altUp : refUp;
          side1.crossVectors(tangent, up).normalize();
          side2.crossVectors(tangent, side1).normalize();
          const wing = pass === 0 ? side1 : side2;

          const taper = Math.sin(clamp(pt.t, 0, 1) * Math.PI);
          const halfWidth = 0.135 * (0.42 + 0.58 * Math.pow(taper, 0.4));
          const [r, g, b] = mantleConvectionColor(pt.temperatureNorm);

          positions.push(
            pCur.x - wing.x * halfWidth,
            pCur.y - wing.y * halfWidth,
            pCur.z - wing.z * halfWidth,
            pCur.x + wing.x * halfWidth,
            pCur.y + wing.y * halfWidth,
            pCur.z + wing.z * halfWidth
          );
          colors.push(r, g, b, r, g, b);
          uvs.push(pt.t, 0, pt.t, 1);
          normXZs.push(pt.x, pt.z, pt.x, pt.z);
          phases.push(line.phase, line.phase);

          if (i < M - 1) {
            const base = vertOffset + i * 2;
            indices.push(base, base + 1, base + 2);
            indices.push(base + 1, base + 3, base + 2);
          }
        }
        vertOffset += M * 2;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aRibbonUv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aNormXZ', new THREE.Float32BufferAttribute(normXZs, 2));
    geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
    geo.setIndex(indices);

    this.mantleRibbonMesh = new THREE.Mesh(geo, this.mantleRibbonMat);
    this.mantleRibbonMesh.renderOrder = 6;
    this.mantleRibbonMesh.frustumCulled = false;

    // Share geometry for optional faint through-crust glow when viewing opaque terrain
    this.mantleGhostMesh = new THREE.Mesh(geo, this.mantleGhostMat);
    this.mantleGhostMesh.renderOrder = 7;
    this.mantleGhostMesh.frustumCulled = false;

    this.mantleFlowGroup.add(this.mantleRibbonMesh, this.mantleGhostMesh);
  }

  /**
   * M23 — Computes D8 watersheds, Strahler stream orders (1..5), and drainage divides,
   * uploads per-vertex basin metadata to the terrain shader, and builds 3D dendritic river trees.
   */
  private rebuildWatershedOverlay(state: GeologicalState): void {
    const analysis = analyzeWatersheds(state, this.displayOptions.seaLevelMeters, 6);
    this.watershedAnalysis = analysis;

    // Validate active selected watershed ID against new epoch's top basins
    if (
      this.selectedWatershedId > 0 &&
      !analysis.basins.some((b) => b.id === this.selectedWatershedId)
    ) {
      this.selectedWatershedId = analysis.basins[0]?.id ?? 0;
    }

    // Upload per-vertex aBasinData [basinId, strahlerOrder, divideMask] to terrain mesh
    if (this.terrainMesh) {
      const basinAttr = this.terrainMesh.geometry.attributes.aBasinData as THREE.BufferAttribute;
      if (basinAttr) {
        const arr = basinAttr.array as Float32Array;
        const count = analysis.gridSize * analysis.gridSize;
        for (let i = 0; i < count; i++) {
          const i3 = i * 3;
          arr[i3] = analysis.basinId[i];
          arr[i3 + 1] = analysis.strahlerOrder[i];
          arr[i3 + 2] = analysis.divideMask[i];
        }
        basinAttr.needsUpdate = true;
      }
    }

    this.rebuildWatershedLinesMesh();
    this.callbacks.onWatershedsUpdated?.(analysis);
    const activeBasin =
      this.selectedWatershedId > 0
        ? analysis.basins.find((b) => b.id === this.selectedWatershedId) ?? null
        : null;
    this.callbacks.onWatershedSelected?.(activeBasin);
  }

  /**
   * M23 — Renders glowing 3D Strahler stream-order tributary trees + headwater-to-delta beacons
   * respecting active Cake-Slicer clipping and M15 Planetary Curvature.
   */
  private rebuildWatershedLinesMesh(): void {
    while (this.watershedGroup.children.length > 0) {
      const child = this.watershedGroup.children.pop()!;
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
          obj.geometry.dispose();
          if (obj.material instanceof THREE.Material) obj.material.dispose();
        }
      });
    }

    const analysis = this.watershedAnalysis;
    if (!analysis || analysis.basins.length === 0) return;

    const yScale = this.getYScale();
    const curv = this.getCurvature();
    const selId = this.selectedWatershedId;

    const linePos: number[] = [];
    const lineCol: number[] = [];

    for (const basin of analysis.basins) {
      const isSelected = selId === 0 || basin.id === selId;
      if (!isSelected) continue;

      const [br, bg, bb] = basin.colorRgb;
      for (const seg of basin.segments) {
        if (this.isClippedPoint(seg.x0, seg.z0) || this.isClippedPoint(seg.x1, seg.z1)) continue;
        const lift = (0.08 + seg.strahlerOrder * 0.025) * yScale;
        const p0 = mapDioramaToSpherical(
          seg.x0 * WORLD_HALF_SIZE,
          seg.elev0Km * yScale + lift,
          seg.z0 * WORLD_HALF_SIZE,
          curv
        );
        const p1 = mapDioramaToSpherical(
          seg.x1 * WORLD_HALF_SIZE,
          seg.elev1Km * yScale + lift,
          seg.z1 * WORLD_HALF_SIZE,
          curv
        );
        linePos.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);

        const bright = clamp((seg.strahlerOrder - 1) / 4, 0, 1);
        const cr = br + (0.95 - br) * bright * 0.55;
        const cg = bg + (0.99 - bg) * bright * 0.55;
        const cb = bb + (1.0 - bb) * bright * 0.55;
        lineCol.push(cr, cg, cb, cr, cg, cb);
      }

      // When a single watershed is illuminated, draw a bold glowing main-stem ribbon + headwater & delta beacons!
      if (selId === basin.id && basin.mainStem.length >= 2) {
        const stemPts: THREE.Vector3[] = [];
        for (const pt of basin.mainStem) {
          if (this.isClippedPoint(pt.x, pt.z)) continue;
          const p = mapDioramaToSpherical(
            pt.x * WORLD_HALF_SIZE,
            (pt.elevationKm + 0.16) * yScale,
            pt.z * WORLD_HALF_SIZE,
            curv
          );
          stemPts.push(new THREE.Vector3(p.x, p.y, p.z));
        }

        if (stemPts.length >= 2) {
          const curve = new THREE.CatmullRomCurve3(stemPts);
          const tubeGeo = new THREE.TubeGeometry(
            curve,
            Math.min(72, stemPts.length * 2),
            0.055,
            6,
            false
          );
          const tubeMat = new THREE.MeshBasicMaterial({
            color: new THREE.Color(br, bg, bb).lerp(new THREE.Color(0xffffff), 0.35),
            transparent: true,
            opacity: 0.94,
          });
          const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
          tubeMesh.renderOrder = 8;
          this.watershedGroup.add(tubeMesh);

          // Alpine Headwater Beacon (bright ice-white diamond)
          const headPt = stemPts[0];
          const headMesh = new THREE.Mesh(
            new THREE.OctahedronGeometry(0.16, 0),
            new THREE.MeshBasicMaterial({ color: 0xe0f2fe })
          );
          headMesh.position.copy(headPt).add(new THREE.Vector3(0, 0.24, 0));
          this.watershedGroup.add(headMesh);

          // Coastal Delta Mouth Beacon (golden alluvial ring)
          const mouthPt = stemPts[stemPts.length - 1];
          const mouthRingGeo = new THREE.RingGeometry(0.16, 0.26, 20);
          mouthRingGeo.rotateX(-Math.PI / 2);
          const mouthMesh = new THREE.Mesh(
            mouthRingGeo,
            new THREE.MeshBasicMaterial({
              color: 0xfbbf24,
              side: THREE.DoubleSide,
              transparent: true,
              opacity: 0.92,
            })
          );
          mouthMesh.position.copy(mouthPt).add(new THREE.Vector3(0, 0.06, 0));
          this.watershedGroup.add(mouthMesh);
        }
      }
    }

    if (linePos.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(lineCol, 3));
      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: selId > 0 ? 0.95 : 0.82,
        depthWrite: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      lines.renderOrder = 7;
      lines.frustumCulled = false;
      this.watershedGroup.add(lines);
    }
  }

  /**
   * M07 — Builds sculpted 3D Volumetric Magma Diapirs & Plunging Cold Oceanic Slab Ribbons.
   */
  private rebuildVolumetricSubsurface(state: GeologicalState): void {
    const N = state.gridSize;
    const yScale = this.getYScale();

    if (this.magmaVolumeMesh) {
      this.magmaVolumeMesh.geometry.dispose();
      this.dioramaGroup.remove(this.magmaVolumeMesh);
      this.magmaVolumeMesh = null;
    }
    if (this.slabVolumeMesh) {
      this.slabVolumeMesh.geometry.dispose();
      this.dioramaGroup.remove(this.slabVolumeMesh);
      this.slabVolumeMesh = null;
    }

    const mPositions: number[] = [];
    const mTemps: number[] = [];
    const step = 3;
    const cellToWorld = (i: number): number => ((i / (N - 1)) * 2 - 1) * WORLD_HALF_SIZE;

    const getMagmaY = (ix: number, iz: number): { y: number; t: number } => {
      const idx = iz * N + ix;
      const t = state.magmaTemp[idx];
      const h = state.magmaHeight[idx];
      if (t <= 0.14 || h <= BASE_DEPTH_KM + 0.35) {
        return { y: BASE_DEPTH_KM * yScale, t: 0 };
      }
      const capped = Math.min(state.elevation[idx] - 0.15, h);
      return { y: Math.max(BASE_DEPTH_KM + 0.1, capped) * yScale, t };
    };

    for (let iz = 0; iz < N - step; iz += step) {
      const iz1 = Math.min(N - 1, iz + step);
      const z0 = cellToWorld(iz);
      const z1 = cellToWorld(iz1);
      for (let ix = 0; ix < N - step; ix += step) {
        const ix1 = Math.min(N - 1, ix + step);
        const p00 = getMagmaY(ix, iz);
        const p10 = getMagmaY(ix1, iz);
        const p01 = getMagmaY(ix, iz1);
        const p11 = getMagmaY(ix1, iz1);

        if (p00.t < 0.18 && p10.t < 0.18 && p01.t < 0.18 && p11.t < 0.18) continue;

        const x0 = cellToWorld(ix);
        const x1 = cellToWorld(ix1);
        mPositions.push(x0, p00.y, z0, x0, p01.y, z1, x1, p10.y, z0);
        mTemps.push(p00.t, p01.t, p10.t);
        mPositions.push(x1, p10.y, z0, x0, p01.y, z1, x1, p11.y, z1);
        mTemps.push(p10.t, p01.t, p11.t);
      }
    }

    if (mPositions.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(mPositions, 3));
      geo.setAttribute('aTemp', new THREE.Float32BufferAttribute(mTemps, 1));
      geo.computeVertexNormals();
      this.magmaVolumeMesh = new THREE.Mesh(geo, this.magmaVolMat);
      this.magmaVolumeMesh.renderOrder = 3;
      this.magmaVolumeMesh.frustumCulled = false;
      this.dioramaGroup.add(this.magmaVolumeMesh);
    }

    const sPositions: number[] = [];
    const sDepths: number[] = [];

    for (let iz = 0; iz < N - step; iz += step) {
      const iz1 = Math.min(N - 1, iz + step);
      const z0 = cellToWorld(iz);
      const z1 = cellToWorld(iz1);
      for (let ix = 0; ix < N - step; ix += step) {
        const ix1 = Math.min(N - 1, ix + step);
        const i00 = iz * N + ix;
        const i10 = iz * N + ix1;
        const i01 = iz1 * N + ix;
        const i11 = iz1 * N + ix1;

        const th00 = state.slabThickness[i00];
        const th10 = state.slabThickness[i10];
        const th01 = state.slabThickness[i01];
        const th11 = state.slabThickness[i11];
        if (Math.min(th00, th10, th01, th11) < 0.22) continue;

        const x0 = cellToWorld(ix);
        const x1 = cellToWorld(ix1);

        const t00 = clamp(state.slabTop[i00], BASE_DEPTH_KM + 0.2, state.elevation[i00] - 0.1);
        const t10 = clamp(state.slabTop[i10], BASE_DEPTH_KM + 0.2, state.elevation[i10] - 0.1);
        const t01 = clamp(state.slabTop[i01], BASE_DEPTH_KM + 0.2, state.elevation[i01] - 0.1);
        const t11 = clamp(state.slabTop[i11], BASE_DEPTH_KM + 0.2, state.elevation[i11] - 0.1);

        sPositions.push(x0, t00 * yScale, z0, x0, t01 * yScale, z1, x1, t10 * yScale, z0);
        sDepths.push(t00, t01, t10);
        sPositions.push(x1, t10 * yScale, z0, x0, t01 * yScale, z1, x1, t11 * yScale, z1);
        sDepths.push(t10, t01, t11);

        const b00 = Math.max(BASE_DEPTH_KM + 0.05, t00 - th00);
        const b10 = Math.max(BASE_DEPTH_KM + 0.05, t10 - th10);
        const b01 = Math.max(BASE_DEPTH_KM + 0.05, t01 - th01);
        const b11 = Math.max(BASE_DEPTH_KM + 0.05, t11 - th11);

        sPositions.push(x0, b00 * yScale, z0, x1, b10 * yScale, z0, x0, b01 * yScale, z1);
        sDepths.push(b00, b10, b01);
        sPositions.push(x1, b10 * yScale, z0, x1, b11 * yScale, z1, x0, b01 * yScale, z1);
        sDepths.push(b10, b11, b01);
      }
    }

    if (sPositions.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(sPositions, 3));
      geo.setAttribute('aSlabDepth', new THREE.Float32BufferAttribute(sDepths, 1));
      geo.computeVertexNormals();
      this.slabVolumeMesh = new THREE.Mesh(geo, this.slabVolMat);
      this.slabVolumeMesh.renderOrder = 3;
      this.slabVolumeMesh.frustumCulled = false;
      this.dioramaGroup.add(this.slabVolumeMesh);
    }
  }

  /**
   * M13 — Builds glowing golden-amber 3D Paleontological Fossil Horizon Pins along uplifted marine limestone strata.
   */
  private rebuildFossilPins(state: GeologicalState): void {
    while (this.fossilGroup.children.length > 0) {
      const child = this.fossilGroup.children.pop()!;
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (obj.material instanceof THREE.Material) obj.material.dispose();
        }
      });
    }
    this.fossilEntries = [];

    const sites = discoverFossilSites(state, 8);
    this.callbacks.onFossilsUpdated(sites);
    if (this.selectedFossilId && !sites.some((s) => s.id === this.selectedFossilId)) {
      this.selectedFossilId = null;
      this.callbacks.onFossilSelected(null);
    }

    const stemGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.72, 8);
    const headGeo = new THREE.OctahedronGeometry(0.17, 0);
    const haloGeo = new THREE.RingGeometry(0.22, 0.30, 24);
    haloGeo.rotateX(-Math.PI / 2);
    const hitboxGeo = new THREE.SphereGeometry(0.38, 8, 8);

    for (const site of sites) {
      const group = new THREE.Group();

      const stemMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.9,
      });
      const stem = new THREE.Mesh(stemGeo.clone(), stemMat);
      stem.position.y = 0.36;
      group.add(stem);

      const headMat = new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: 0.98,
      });
      const headMesh = new THREE.Mesh(headGeo.clone(), headMat);
      headMesh.position.y = 0.78;
      group.add(headMesh);

      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      });
      const haloMesh = new THREE.Mesh(haloGeo.clone(), haloMat);
      haloMesh.position.y = 0.08;
      group.add(haloMesh);

      const hitboxMat = new THREE.MeshBasicMaterial({
        visible: false,
      });
      const hitboxMesh = new THREE.Mesh(hitboxGeo.clone(), hitboxMat);
      hitboxMesh.position.y = 0.65;
      hitboxMesh.userData = { fossilSite: site };
      group.add(hitboxMesh);

      this.fossilGroup.add(group);
      this.fossilEntries.push({
        site,
        group,
        headMesh,
        haloMesh,
        hitboxMesh,
        baseY: 0.78,
      });
    }

    stemGeo.dispose();
    headGeo.dispose();
    haloGeo.dispose();
    hitboxGeo.dispose();
    this.updateFossilPinTransforms(this.clock.elapsedTime);
  }

  private updateFossilPinTransforms(elapsed: number): void {
    const yScale = this.getYScale();
    const curv = this.getCurvature();
    const upY = this.scratchUpY;
    const tmpUp = this.scratchVecA;

    for (let i = 0; i < this.fossilEntries.length; i++) {
      const entry = this.fossilEntries[i];
      const { site, group, headMesh, haloMesh } = entry;
      const clipped = this.isClippedPoint(site.x, site.z);
      group.visible = !clipped;
      if (clipped) continue;

      const wx = site.x * WORLD_HALF_SIZE;
      const wz = site.z * WORLD_HALF_SIZE;
      const wy = Math.max(site.surfaceElevationKm, this.getSeaLevelKm()) * yScale;
      const pt = mapDioramaToSpherical(wx, wy, wz, curv);
      const upVec = sphericalUpNormal(wx, wz, curv);

      group.position.set(pt.x, pt.y, pt.z);
      tmpUp.set(upVec.x, upVec.y, upVec.z);
      group.quaternion.setFromUnitVectors(upY, tmpUp);

      const isSelected = site.id === this.selectedFossilId;
      const bob = Math.sin(elapsed * 2.8 + i * 1.1) * 0.06;
      headMesh.position.y = entry.baseY + bob;
      headMesh.rotation.y = elapsed * (isSelected ? 2.6 : 1.3) + i;
      headMesh.scale.setScalar(isSelected ? 1.42 : 1.0);
      (headMesh.material as THREE.MeshBasicMaterial).color.setHex(isSelected ? 0xffffff : 0xfde047);

      const pulse = 0.85 + 0.35 * Math.sin(elapsed * 3.4 + i);
      haloMesh.scale.setScalar(isSelected ? 1.75 * pulse : pulse);
    }
  }

  /**
   * M12 / M25 — Populates depth-colored instanced 3D Wadati-Benioff Seismic Hypocenter cloud.
   */
  private rebuildSeismicCloud(state: GeologicalState): void {
    const events = generateSeismicHypocenters(state, MAX_SEISMIC_EVENTS);
    this.seismicEvents = events;
    this.callbacks.onSeismicUpdated(events);

    this.seismicCoreInstanced.count = events.length;
    this.seismicRingInstanced.count = events.length;
    this.refreshSeismicColors();
    this.updateSeismicInstances(this.clock.elapsedTime);
  }

  private refreshSeismicColors(): void {
    const color = new THREE.Color();
    const events = this.seismicEvents;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const isSelected = this.selectedSeismicId !== null && ev.id === this.selectedSeismicId;
      let hex = 0xff4d4f;
      if (isSelected) {
        hex = 0xffffff;
      } else if (ev.zoneType === 'volcanic') {
        hex = 0xff7a18;
      } else if (ev.depthBelowSurfaceKm >= 6.5) {
        hex = 0x38bdf8;
      } else if (ev.depthBelowSurfaceKm >= 3.5) {
        hex = 0xfbbf24;
      }
      color.setHex(hex);
      this.seismicCoreInstanced.setColorAt(i, color);
      this.seismicRingInstanced.setColorAt(i, isSelected ? color.setHex(0xfde047) : color);
    }
    if (this.seismicCoreInstanced.instanceColor) {
      this.seismicCoreInstanced.instanceColor.needsUpdate = true;
    }
    if (this.seismicRingInstanced.instanceColor) {
      this.seismicRingInstanced.instanceColor.needsUpdate = true;
    }
  }

  private updateSeismicInstances(elapsed: number): void {
    const yScale = this.getYScale();
    const curv = this.getCurvature();
    const dummy = this.seismicTempObj;
    const events = this.seismicEvents;
    const upY = this.scratchUpY;
    const tmpUp = this.scratchVecA;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (this.isClippedPoint(ev.x, ev.z)) {
        dummy.position.set(0, -999, 0);
        dummy.scale.setScalar(0.0001);
        dummy.updateMatrix();
        this.seismicCoreInstanced.setMatrixAt(i, dummy.matrix);
        this.seismicRingInstanced.setMatrixAt(i, dummy.matrix);
        continue;
      }

      const wx = ev.x * WORLD_HALF_SIZE;
      const wy = ev.elevationKm * yScale;
      const wz = ev.z * WORLD_HALF_SIZE;
      const pt = mapDioramaToSpherical(wx, wy, wz, curv);
      const up = sphericalUpNormal(wx, wz, curv);
      const magScale = clamp((ev.magnitude - 3.6) / 4.4, 0.35, 1.35);
      const isSelected = this.selectedSeismicId !== null && ev.id === this.selectedSeismicId;
      const selBoost = isSelected ? 1.55 : 1.0;

      const corePulse =
        (0.65 + magScale * 0.72) * selBoost * (0.9 + 0.18 * Math.sin(elapsed * 4.2 + ev.phase * 6.28));
      dummy.position.set(pt.x, pt.y, pt.z);
      tmpUp.set(up.x, up.y, up.z);
      dummy.quaternion.setFromUnitVectors(upY, tmpUp);
      dummy.scale.setScalar(corePulse);
      dummy.updateMatrix();
      this.seismicCoreInstanced.setMatrixAt(i, dummy.matrix);

      const ringPhase = (elapsed * 0.68 + ev.phase) % 1;
      const ringScale = (0.55 + ringPhase * 2.35 * magScale) * (isSelected ? 1.45 : 1.0);
      dummy.scale.set(ringScale, 1, ringScale);
      dummy.updateMatrix();
      this.seismicRingInstanced.setMatrixAt(i, dummy.matrix);
    }
    this.seismicCoreInstanced.instanceMatrix.needsUpdate = true;
    this.seismicRingInstanced.instanceMatrix.needsUpdate = true;
  }

  private updatePerimeterWalls(state: GeologicalState): void {
    const edges: [number, number, number, number, number, number][] = [
      [-1, 1, 1, 1, 0, 1],
      [1, -1, -1, -1, 0, -1],
      [1, 1, 1, -1, 1, 0],
      [-1, -1, -1, 1, -1, 0],
    ];

    for (let i = 0; i < 4; i++) {
      const [x0, z0, x1, z1, nx, nz] = edges[i];
      const profile = sampleSegmentCrossSection(state, x0, z0, x1, z1, nx, nz, WALL_SAMPLES);
      const slot = this.perimeterWalls[i];
      writeProfileToTexture(profile, slot.data, slot.tex);
      this.positionWallMesh(slot.mesh, x0, z0, x1, z1, nx, nz);
    }
  }

  /**
   * Helper to emit a curved polyline segment into sliceFrameLine buffer.
   */
  private pushCurvedLineSegment(
    arr: Float32Array,
    cursor: { idx: number },
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    subdivisions = 8
  ): void {
    const curv = this.getCurvature();
    const steps = curv > 0.001 ? subdivisions : 1;
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps;
      const t1 = (s + 1) / steps;
      const a = mapDioramaToSpherical(x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0, z0 + (z1 - z0) * t0, curv);
      const b = mapDioramaToSpherical(x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1, z0 + (z1 - z0) * t1, curv);
      if (cursor.idx + 6 <= arr.length) {
        arr[cursor.idx++] = a.x;
        arr[cursor.idx++] = a.y;
        arr[cursor.idx++] = a.z;
        arr[cursor.idx++] = b.x;
        arr[cursor.idx++] = b.y;
        arr[cursor.idx++] = b.z;
      }
    }
  }

  private updateActiveCutWalls(state: GeologicalState): void {
    const mode = this.sliceConfig.mode;
    const yScale = this.getYScale();
    const fPos = this.sliceFrameLine.geometry.attributes.position as THREE.BufferAttribute;
    const fArr = fPos.array as Float32Array;
    const cursor = { idx: 0 };

    if (mode === 'none') {
      this.primaryCutWall.mesh.visible = false;
      this.secondaryCutWall.mesh.visible = false;
      this.sliceGuideGroup.visible = false;
      const profile = sampleCrossSection(state, this.sliceConfig, WALL_SAMPLES);
      this.callbacks.onProfileUpdated(profile);
      return;
    }

    if (mode === 'fence') {
      // M11 — Interactive Dual-Slice Structural Geology Fence Diagram Mode!
      const fx = clamp(this.sliceConfig.cornerX, -0.85, 0.85);
      const fz = clamp(this.sliceConfig.cornerZ, -0.85, 0.85);
      const dual = sampleDualFenceProfiles(state, fx, fz, WALL_SAMPLES);

      // Full E–W stratigraphic cross-section wall along z = fz
      writeProfileToTexture(dual.profileZ, this.primaryCutWall.data, this.primaryCutWall.tex);
      this.positionWallMesh(this.primaryCutWall.mesh, -1, fz, 1, fz, 0, 1);

      // Full N–S stratigraphic cross-section wall along x = fx
      writeProfileToTexture(dual.profileX, this.secondaryCutWall.data, this.secondaryCutWall.tex);
      this.positionWallMesh(this.secondaryCutWall.mesh, fx, -1, fx, 1, 1, 0);

      this.sliceGuideGroup.visible = true;
      const topY = (Math.max(4.5, state.stats.maxElevationKm) + 0.9) * yScale;
      const botY = BASE_DEPTH_KM * yScale;
      const wx = fx * WORLD_HALF_SIZE;
      const wz = fz * WORLD_HALF_SIZE;
      const hs = WORLD_HALF_SIZE;

      // Central vertical intersection spine + top/bottom guide rails of both perpendicular fence planes
      this.pushCurvedLineSegment(fArr, cursor, wx, botY, wz, wx, topY, wz, 2);
      this.pushCurvedLineSegment(fArr, cursor, -hs, topY, wz, hs, topY, wz, 10);
      this.pushCurvedLineSegment(fArr, cursor, -hs, botY, wz, hs, botY, wz, 10);
      this.pushCurvedLineSegment(fArr, cursor, wx, topY, -hs, wx, topY, hs, 10);
      this.pushCurvedLineSegment(fArr, cursor, wx, botY, -hs, wx, botY, hs, 10);

      this.sliceFrameLine.geometry.setDrawRange(0, cursor.idx / 3);
      fPos.needsUpdate = true;

      const handlePt = this.toCurved(wx, topY + 0.25, wz);
      this.sliceHandleMesh.position.copy(handlePt);

      this.callbacks.onProfileUpdated(dual.profileZ);
      return;
    }

    if (mode === 'corner') {
      const cx = clamp(this.sliceConfig.cornerX, -0.85, 0.85);
      const cz = clamp(this.sliceConfig.cornerZ, -0.85, 0.85);

      const profZ = sampleSegmentCrossSection(state, cx, cz, 1, cz, 0, 1, WALL_SAMPLES);
      writeProfileToTexture(profZ, this.primaryCutWall.data, this.primaryCutWall.tex);
      this.positionWallMesh(this.primaryCutWall.mesh, cx, cz, 1, cz, 0, 1);

      const profX = sampleSegmentCrossSection(state, cx, 1, cx, cz, 1, 0, WALL_SAMPLES);
      writeProfileToTexture(profX, this.secondaryCutWall.data, this.secondaryCutWall.tex);
      this.positionWallMesh(this.secondaryCutWall.mesh, cx, 1, cx, cz, 1, 0);

      this.sliceGuideGroup.visible = true;
      const topY = 6.2 * yScale;
      const botY = BASE_DEPTH_KM * yScale;
      const wx = cx * WORLD_HALF_SIZE;
      const wz = cz * WORLD_HALF_SIZE;
      const eX = WORLD_HALF_SIZE;
      const eZ = WORLD_HALF_SIZE;

      this.pushCurvedLineSegment(fArr, cursor, wx, botY, wz, wx, topY, wz, 2);
      this.pushCurvedLineSegment(fArr, cursor, wx, topY, wz, eX, topY, wz, 8);
      this.pushCurvedLineSegment(fArr, cursor, wx, topY, wz, wx, topY, eZ, 8);
      this.pushCurvedLineSegment(fArr, cursor, wx, botY, wz, eX, botY, wz, 8);

      this.sliceFrameLine.geometry.setDrawRange(0, cursor.idx / 3);
      fPos.needsUpdate = true;

      this.sliceHandleMesh.position.copy(this.toCurved(wx + 0.55, 2.8 * yScale, wz + 0.55));

      const diagProfile = sampleCrossSection(state, this.sliceConfig, WALL_SAMPLES);
      this.callbacks.onProfileUpdated(diagProfile);
      return;
    }

    this.secondaryCutWall.mesh.visible = false;
    const seg = computeSliceSegment(this.sliceConfig);
    const profile = sampleSegmentCrossSection(
      state,
      seg.startX,
      seg.startZ,
      seg.endX,
      seg.endZ,
      seg.normalX,
      seg.normalZ,
      WALL_SAMPLES
    );
    writeProfileToTexture(profile, this.primaryCutWall.data, this.primaryCutWall.tex);
    this.positionWallMesh(
      this.primaryCutWall.mesh,
      seg.startX,
      seg.startZ,
      seg.endX,
      seg.endZ,
      seg.normalX,
      seg.normalZ
    );

    this.sliceGuideGroup.visible = true;
    const sx = seg.startX * WORLD_HALF_SIZE;
    const sz = seg.startZ * WORLD_HALF_SIZE;
    const ex = seg.endX * WORLD_HALF_SIZE;
    const ez = seg.endZ * WORLD_HALF_SIZE;
    const botY = BASE_DEPTH_KM * yScale;
    const topY = (Math.max(3.5, state.stats.maxElevationKm) + 1.1) * yScale;

    this.pushCurvedLineSegment(fArr, cursor, sx, botY, sz, sx, topY, sz, 2);
    this.pushCurvedLineSegment(fArr, cursor, ex, botY, ez, ex, topY, ez, 2);
    this.pushCurvedLineSegment(fArr, cursor, sx, topY, sz, ex, topY, ez, 10);
    this.pushCurvedLineSegment(fArr, cursor, sx, botY, sz, ex, botY, ez, 10);
    this.sliceFrameLine.geometry.setDrawRange(0, cursor.idx / 3);
    fPos.needsUpdate = true;

    const midX = (sx + ex) * 0.5 + seg.normalX * 0.55;
    const midZ = (sz + ez) * 0.5 + seg.normalZ * 0.55;
    this.sliceHandleMesh.position.copy(this.toCurved(midX, topY * 0.85, midZ));

    this.callbacks.onProfileUpdated(profile);
  }

  private rebuildPlateVectors(state: GeologicalState): void {
    while (this.vectorsGroup.children.length > 0) {
      const child = this.vectorsGroup.children.pop()!;
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (obj.material instanceof THREE.Material) obj.material.dispose();
        }
      });
    }

    const N = state.gridSize;
    const yScale = this.getYScale();
    const curv = this.getCurvature();
    const plateColors = [0x38bdf8, 0xfbbf24, 0xc084fc];
    const step = Math.max(12, Math.floor(N / 6));

    const shaftGeo = new THREE.CylinderGeometry(0.032, 0.032, 1, 8);
    shaftGeo.rotateX(Math.PI / 2);
    const headGeo = new THREE.ConeGeometry(0.11, 0.28, 10);
    headGeo.rotateX(Math.PI / 2);

    for (let iz = Math.floor(step * 0.6); iz < N - 4; iz += step) {
      for (let ix = Math.floor(step * 0.6); ix < N - 4; ix += step) {
        const idx = iz * N + ix;
        const vx = state.velX[idx];
        const vz = state.velZ[idx];
        const speed = Math.hypot(vx, vz);
        if (speed < 0.8) continue;

        const xNorm = (ix / (N - 1)) * 2 - 1;
        const zNorm = (iz / (N - 1)) * 2 - 1;
        const elev = Math.max(0.2, state.elevation[idx]);

        const plate = state.plateId[idx] % plateColors.length;
        const color = plateColors[plate];
        const len = clamp(speed * 0.14, 0.45, 1.25);

        const arrow = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.9,
        });

        const shaft = new THREE.Mesh(shaftGeo.clone(), mat);
        shaft.scale.set(1, 1, len);
        shaft.position.z = len * 0.5;
        arrow.add(shaft);

        const head = new THREE.Mesh(headGeo.clone(), mat);
        head.position.z = len + 0.1;
        arrow.add(head);

        const wx = xNorm * WORLD_HALF_SIZE;
        const wy = (elev + 1.45) * yScale;
        const wz = zNorm * WORLD_HALF_SIZE;
        const p0 = mapDioramaToSpherical(wx, wy, wz, curv);
        const p1 = mapDioramaToSpherical(wx + (vx / speed) * 0.4, wy, wz + (vz / speed) * 0.4, curv);
        arrow.position.set(p0.x, p0.y, p0.z);
        arrow.lookAt(p1.x, p1.y, p1.z);
        arrow.userData = { xNorm, zNorm };
        this.vectorsGroup.add(arrow);
      }
    }
    shaftGeo.dispose();
    headGeo.dispose();
  }

  private rebuildVolcanicEmbers(state: GeologicalState): void {
    const N = state.gridSize;
    const yScale = this.getYScale();
    const vents: [number, number, number][] = [];

    for (let iz = 2; iz < N - 2; iz += 2) {
      for (let ix = 2; ix < N - 2; ix += 2) {
        const idx = iz * N + ix;
        if (state.volcanism[idx] > 0.38) {
          const xNorm = (ix / (N - 1)) * 2 - 1;
          const zNorm = (iz / (N - 1)) * 2 - 1;
          vents.push([xNorm * WORLD_HALF_SIZE, state.elevation[idx] * yScale, zNorm * WORLD_HALF_SIZE]);
        }
      }
    }

    const maxCount = this.volcParticles.phases.length;
    if (vents.length === 0) {
      this.volcParticles.count = 0;
      this.volcParticles.points.visible = false;
      return;
    }

    this.volcParticles.points.visible = true;
    const count = Math.min(maxCount, vents.length * 5);
    this.volcParticles.count = count;

    for (let i = 0; i < maxCount; i++) {
      if (i < count) {
        const v = vents[i % vents.length];
        this.volcParticles.basePos[i * 3] = v[0] + (Math.random() - 0.5) * 0.16;
        this.volcParticles.basePos[i * 3 + 1] = v[1];
        this.volcParticles.basePos[i * 3 + 2] = v[2] + (Math.random() - 0.5) * 0.16;
      } else {
        this.volcParticles.positions[i * 3] = 0;
        this.volcParticles.positions[i * 3 + 1] = -999;
        this.volcParticles.positions[i * 3 + 2] = 0;
      }
    }
    this.volcParticles.points.geometry.setDrawRange(0, count);
  }

  private isClippedPoint(xNorm: number, zNorm: number): boolean {
    if (
      this.sliceConfig.mode === 'x' ||
      this.sliceConfig.mode === 'z' ||
      this.sliceConfig.mode === 'azimuth'
    ) {
      const seg = computeSliceSegment(this.sliceConfig);
      return xNorm * seg.normalX + zNorm * seg.normalZ > seg.offset + 0.005;
    }
    if (this.sliceConfig.mode === 'corner') {
      return xNorm > this.sliceConfig.cornerX + 0.005 && zNorm > this.sliceConfig.cornerZ + 0.005;
    }
    return false;
  }

  private syncShaderUniforms(urgent = true): void {
    const modeMap: Record<ViewMode, number> = {
      biomes: 0,
      hypsometric: 1,
      tectonics: 2,
      climate: 3,
      xray: 4,
    };
    const viewModeInt = modeMap[this.displayOptions.viewMode];
    const isXray = viewModeInt === 4 ? 1.0 : 0.0;
    const seaLevelKm = this.getSeaLevelKm();
    const curv = this.getCurvature();
    const tempDeltaC = this.currentState
      ? computeSeaLevelMetrics(this.currentState, this.displayOptions.seaLevelMeters).globalTempDeltaC
      : 0;

    let sliceModeInt = 0;
    let clipNx = 1;
    let clipNz = 0;
    let clipOffset = 0;
    if (
      this.sliceConfig.mode === 'x' ||
      this.sliceConfig.mode === 'z' ||
      this.sliceConfig.mode === 'azimuth'
    ) {
      sliceModeInt = 1;
      const seg = computeSliceSegment(this.sliceConfig);
      clipNx = seg.normalX;
      clipNz = seg.normalZ;
      clipOffset = seg.offset;
    } else if (this.sliceConfig.mode === 'corner') {
      sliceModeInt = 2;
    } else if (this.sliceConfig.mode === 'fence') {
      sliceModeInt = 3;
    }

    const cx = clamp(this.sliceConfig.cornerX, -0.85, 0.85);
    const cz = clamp(this.sliceConfig.cornerZ, -0.85, 0.85);

    // Terrain shader
    this.terrainMat.uniforms.uViewMode.value = viewModeInt;
    this.terrainMat.uniforms.uSliceMode.value = sliceModeInt;
    this.terrainMat.uniforms.uClipNormal.value.set(clipNx, clipNz);
    this.terrainMat.uniforms.uClipOffset.value = clipOffset;
    this.terrainMat.uniforms.uCornerCut.value.set(cx, cz);
    this.terrainMat.uniforms.uShowRivers.value = this.displayOptions.showRivers ? 1.0 : 0.0;
    this.terrainMat.uniforms.uShowFaults.value = this.displayOptions.showFaults ? 1.0 : 0.0;
    this.terrainMat.uniforms.uShowWatersheds.value = this.displayOptions.showWatersheds ? 1.0 : 0.0;
    this.terrainMat.uniforms.uSelectedBasinId.value = this.selectedWatershedId;
    this.terrainMat.uniforms.uSeaLevelKm.value = seaLevelKm;
    this.terrainMat.uniforms.uTempDeltaC.value = tempDeltaC;
    this.terrainMat.uniforms.uCurvature.value = curv;
    this.terrainMat.depthWrite = viewModeInt !== 4 && sliceModeInt !== 3;
    if (this.terrainMesh) {
      // Draw translucent fence glass shell AFTER opaque intersecting stratigraphic walls
      this.terrainMesh.renderOrder = sliceModeInt === 3 ? 6 : 2;
    }

    // Ocean shader
    if (this.oceanMesh) {
      this.oceanMesh.visible = this.displayOptions.showOcean;
    }
    this.oceanMat.uniforms.uSliceMode.value = sliceModeInt;
    this.oceanMat.uniforms.uClipNormal.value.set(clipNx, clipNz);
    this.oceanMat.uniforms.uClipOffset.value = clipOffset;
    this.oceanMat.uniforms.uCornerCut.value.set(cx, cz);
    this.oceanMat.uniforms.uXrayMode.value = isXray;
    this.oceanMat.uniforms.uCurvature.value = curv;

    // M07 Volumetric Magma & Plunging Slab meshes
    for (const mat of [this.magmaVolMat, this.slabVolMat]) {
      mat.uniforms.uSliceMode.value = sliceModeInt;
      mat.uniforms.uClipNormal.value.set(clipNx, clipNz);
      mat.uniforms.uClipOffset.value = clipOffset;
      mat.uniforms.uCornerCut.value.set(cx, cz);
      mat.uniforms.uCurvature.value = curv;
    }
    if (this.magmaVolumeMesh) {
      this.magmaVolumeMesh.visible = isXray > 0.5;
    }
    if (this.slabVolumeMesh) {
      this.slabVolumeMesh.visible = isXray > 0.5;
    }

    // M21 Live Mantle Convection & Subsurface Heat-Flow Vector Field
    for (const mat of [this.mantleRibbonMat, this.mantleGhostMat]) {
      mat.uniforms.uSliceMode.value = sliceModeInt;
      mat.uniforms.uClipNormal.value.set(clipNx, clipNz);
      mat.uniforms.uClipOffset.value = clipOffset;
      mat.uniforms.uCornerCut.value.set(cx, cz);
    }
    this.mantleFlowGroup.visible = this.displayOptions.showMantleFlow;
    if (this.mantleGhostMesh) {
      // In X-Ray or Fence mode, main depth-tested ribbons blaze cleanly through the translucent shell;
      // in opaque terrain modes, enable subtle subsurface ghost glow so upwelling plumes & slabs shine through
      this.mantleGhostMesh.visible =
        this.displayOptions.showMantleFlow && isXray < 0.5 && sliceModeInt !== 3;
    }

    // M23 Dynamic River Watershed & Strahler Stream-Order Basin Explorer
    this.watershedGroup.visible = this.displayOptions.showWatersheds && isXray < 0.5;

    // Base cap
    const bMat = this.baseCapMesh.material;
    bMat.uniforms.uSliceMode.value = sliceModeInt;
    bMat.uniforms.uClipNormal.value.set(clipNx, clipNz);
    bMat.uniforms.uClipOffset.value = clipOffset;
    bMat.uniforms.uCornerCut.value.set(cx, cz);
    bMat.uniforms.uCurvature.value = curv;
    bMat.depthWrite = sliceModeInt !== 3;

    // Perimeter & Cutaway Walls
    for (let i = 0; i < this.allWallSlots.length; i++) {
      const slot = this.allWallSlots[i];
      const u = slot.mesh.material.uniforms;
      u.uShowOcean.value = this.displayOptions.showOcean ? 1.0 : 0.0;
      u.uShowFaults.value = this.displayOptions.showFaults ? 1.0 : 0.0;
      u.uXrayMode.value = isXray;
      u.uSeaLevelKm.value = seaLevelKm;
      u.uCurvature.value = curv;
      u.uSliceMode.value = sliceModeInt;
      u.uClipNormal.value.set(clipNx, clipNz);
      u.uClipOffset.value = clipOffset;
      u.uCornerCut.value.set(cx, cz);
      slot.mesh.material.depthWrite = isXray < 0.5;
    }
    for (let i = 0; i < this.perimeterWalls.length; i++) {
      this.perimeterWalls[i].mesh.visible = sliceModeInt !== 3;
    }

    // M12 Seismic Hypocenter Cloud
    const showQuakes =
      this.displayOptions.showSeismic ||
      this.displayOptions.viewMode === 'tectonics' ||
      this.displayOptions.viewMode === 'xray';
    this.seismicGroup.visible = showQuakes;
    if (showQuakes) {
      this.updateSeismicInstances(this.clock.elapsedTime);
    }

    // M13 Paleontological Fossil Horizon Pins
    this.fossilGroup.visible = this.displayOptions.showFossils;
    if (this.fossilGroup.visible) {
      this.updateFossilPinTransforms(this.clock.elapsedTime);
    }

    // M09 Animated Rainstorm Erosion Group
    this.rainstormGroup.visible = this.displayOptions.rainstormErosion;

    // Plate velocity vectors
    const showVec = this.displayOptions.showPlateVectors || this.displayOptions.viewMode === 'tectonics';
    this.vectorsGroup.visible = showVec;
    if (showVec) {
      for (const arrow of this.vectorsGroup.children) {
        const { xNorm, zNorm } = arrow.userData as { xNorm: number; zNorm: number };
        arrow.visible = !this.isClippedPoint(xNorm, zNorm);
      }
    }

    // Wind streamlines
    this.windGroup.visible =
      this.displayOptions.showWindStreams || this.displayOptions.viewMode === 'climate';
    this.renderDirty = true;
    if (urgent) {
      this.renderUrgent = true;
    }
  }

  private updateAnimatedParticles(dt: number, elapsed: number): void {
    const state = this.currentState;
    if (!state) return;
    const yScale = this.getYScale();
    const curv = this.getCurvature();
    const N = state.gridSize;

    // 1. M16 Animated Orographic Jetstream Ribbon Tracer Sparks
    if (this.windGroup.visible && this.atmosphericRibbons.length > 0) {
      const ribbons = this.atmosphericRibbons;
      const rCount = ribbons.length;
      const { positions, colors, seeds, points } = this.windParticles;
      const count = seeds.length / 3;

      for (let i = 0; i < count; i++) {
        const ribbon = ribbons[Math.floor(seeds[i * 3]) % rCount];
        const pts = ribbon.points;
        const M = pts.length;
        if (M < 2) continue;

        let t = seeds[i * 3 + 1] + dt * seeds[i * 3 + 2];
        if (t >= 1) t -= 1;
        seeds[i * 3 + 1] = t;

        const fIdx = t * (M - 1);
        const i0 = Math.floor(fIdx);
        const i1 = Math.min(M - 1, i0 + 1);
        const frac = fIdx - i0;
        const p0 = pts[i0];
        const p1 = pts[i1];

        const xNorm = p0.x + (p1.x - p0.x) * frac;
        const zNorm = p0.z + (p1.z - p0.z) * frac;
        const altKm = p0.altitudeKm + (p1.altitudeKm - p0.altitudeKm) * frac + 0.08;

        const curved = mapDioramaToSpherical(
          xNorm * WORLD_HALF_SIZE,
          altKm * yScale,
          zNorm * WORLD_HALF_SIZE,
          curv
        );
        positions[i * 3] = curved.x;
        positions[i * 3 + 1] = curved.y;
        positions[i * 3 + 2] = curved.z;

        const [cr, cg, cb] = atmosphericRibbonColor(frac < 0.5 ? p0 : p1);
        colors[i * 3] = cr;
        colors[i * 3 + 1] = cg;
        colors[i * 3 + 2] = cb;
      }
      (points.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (points.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }

    // 2. Volcanic Vent Rising Embers
    if (this.volcParticles.count > 0) {
      const { count, basePos, positions, phases, points } = this.volcParticles;
      for (let i = 0; i < count; i++) {
        const p = (phases[i] + elapsed * 0.42) % 1;
        const bx = basePos[i * 3];
        const by = basePos[i * 3 + 1];
        const bz = basePos[i * 3 + 2];
        const nx = bx / WORLD_HALF_SIZE;
        const nz = bz / WORLD_HALF_SIZE;

        if (this.isClippedPoint(nx, nz)) {
          positions[i * 3 + 1] = -999;
        } else {
          const pt = mapDioramaToSpherical(
            bx + Math.sin(elapsed * 2.5 + i) * 0.1 * p,
            by + p * 1.45 * yScale + 0.08,
            bz + Math.cos(elapsed * 2.1 + i) * 0.1 * p,
            curv
          );
          positions[i * 3] = pt.x;
          positions[i * 3 + 1] = pt.y;
          positions[i * 3 + 2] = pt.z;
        }
      }
      (points.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }

    // 3. M09 Live Hydraulic Erosion & Animated Rainstorm Runoff Replay
    if (this.displayOptions.rainstormErosion && this.erosionState) {
      // Animate falling atmospheric rain streaks onto mountain slopes
      const { positions: rPos, seeds: rSeeds, lines } = this.rainStreaks;
      for (let i = 0; i < RAIN_STREAK_COUNT; i++) {
        const xNorm = rSeeds[i * 4];
        const zNorm = rSeeds[i * 4 + 1];
        const phase = (rSeeds[i * 4 + 2] + elapsed * 1.65 * rSeeds[i * 4 + 3]) % 1;
        if (this.isClippedPoint(xNorm, zNorm)) {
          rPos[i * 6 + 1] = -999;
          rPos[i * 6 + 4] = -999;
          continue;
        }
        const surfKm = Math.max(this.getSeaLevelKm(), sampleBilinear(state.elevation, N, xNorm, zNorm));
        const topKm = surfKm + (1 - phase) * 5.2 + 0.35;
        const botKm = Math.max(surfKm, topKm - 0.85);
        const wx = xNorm * WORLD_HALF_SIZE;
        const wz = zNorm * WORLD_HALF_SIZE;
        const pTop = mapDioramaToSpherical(wx, topKm * yScale, wz, curv);
        const pBot = mapDioramaToSpherical(wx, botKm * yScale, wz, curv);
        rPos[i * 6] = pTop.x;
        rPos[i * 6 + 1] = pTop.y;
        rPos[i * 6 + 2] = pTop.z;
        rPos[i * 6 + 3] = pBot.x;
        rPos[i * 6 + 4] = pBot.y;
        rPos[i * 6 + 5] = pBot.z;
      }
      (lines.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      // Step physics solver at ~22 Hz
      this.erosionAccumSec += dt;
      if (this.erosionAccumSec >= 0.045) {
        this.erosionAccumSec = 0;
        const stepRes = stepHydraulicErosion(state, this.erosionState, 38, this.getSeaLevelKm());
        this.updateTerrainAfterErosionStep(state);
        this.callbacks.onErosionTelemetry(stepRes.telemetry);

        // Refresh cutaway walls every 4th step so canyons visibly incise into cross-sections
        this.erosionWallRefreshTick++;
        if (this.erosionWallRefreshTick % 4 === 0) {
          this.updateActiveCutWalls(state);
          if (this.sliceConfig.mode !== 'fence') {
            this.updatePerimeterWalls(state);
          }
        }

        // Populate glowing cyan-to-golden sediment runoff & delta fan droplets
        const { positions: dPos, colors: dCol, points: dPts } = this.runoffParticles;
        const nTraces = Math.min(RUNOFF_PARTICLE_COUNT, stepRes.traces.length);
        let written = 0;
        for (let i = 0; i < nTraces; i++) {
          const tr = stepRes.traces[i];
          if (this.isClippedPoint(tr.x, tr.z)) continue;
          const pt = mapDioramaToSpherical(
            tr.x * WORLD_HALF_SIZE,
            (tr.elevationKm + 0.16) * yScale,
            tr.z * WORLD_HALF_SIZE,
            curv
          );
          dPos[written * 3] = pt.x;
          dPos[written * 3 + 1] = pt.y;
          dPos[written * 3 + 2] = pt.z;

          // Clear cyan runoff -> luminous golden amber sediment pulse -> rich ochre delta fan
          const sedT = tr.isDelta ? 1.0 : clamp(tr.sediment * 18.0, 0, 1);
          dCol[written * 3] = 0.22 * (1 - sedT) + 1.0 * sedT;
          dCol[written * 3 + 1] = 0.88 * (1 - sedT) + 0.78 * sedT;
          dCol[written * 3 + 2] = 1.0 * (1 - sedT) + 0.18 * sedT;
          written++;
        }
        this.runoffParticles.count = written;
        dPts.geometry.setDrawRange(0, written);
        (dPts.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
        (dPts.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
      }
    }

    // 4. M12 Pulsing Seismic Hypocenter P-Wave Rings
    if (this.seismicGroup.visible && this.seismicEvents.length > 0) {
      this.updateSeismicInstances(elapsed);
    }

    // 5. M13 Bobbing Golden Amber Paleontological Fossil Pins
    if (this.fossilGroup.visible && this.fossilEntries.length > 0) {
      this.updateFossilPinTransforms(elapsed);
    }

    // 6. Subtle spin on Drill Collar beacon
    if (this.drillRigGroup.visible) {
      this.drillCollarGroup.children[1].rotation.y = elapsed * 1.4;
    }
  }

  private raycastTerrainSurface(): { xNorm: number; zNorm: number } | null {
    if (!this.currentState || !this.terrainMesh) return null;
    const targets: THREE.Object3D[] = [this.terrainMesh];
    if (this.primaryCutWall.mesh.visible) targets.push(this.primaryCutWall.mesh);
    if (this.secondaryCutWall.mesh.visible) targets.push(this.secondaryCutWall.mesh);

    const curv = this.getCurvature();
    const hits = this.raycaster.intersectObjects(targets, false);
    for (const hit of hits) {
      const flat = unmapSphericalToDiorama(hit.point.x, hit.point.y, hit.point.z, curv);
      const xNorm = flat.x / WORLD_HALF_SIZE;
      const zNorm = flat.z / WORLD_HALF_SIZE;
      if (Math.abs(xNorm) > 1.02 || Math.abs(zNorm) > 1.02) continue;
      if (hit.object === this.terrainMesh && this.isClippedPoint(xNorm, zNorm)) continue;
      return { xNorm: clamp(xNorm, -1, 1), zNorm: clamp(zNorm, -1, 1) };
    }
    return null;
  }

  private raycastFossilPin(): FossilSite | null {
    if (!this.fossilGroup.visible || this.fossilEntries.length === 0) return null;
    const hitboxes: THREE.Object3D[] = [];
    for (const e of this.fossilEntries) {
      if (e.group.visible) hitboxes.push(e.hitboxMesh);
    }
    if (hitboxes.length === 0) return null;
    const hits = this.raycaster.intersectObjects(hitboxes, false);
    if (hits.length > 0) {
      return (hits[0].object.userData as { fossilSite?: FossilSite }).fossilSite ?? null;
    }
    return null;
  }

  /**
   * M25 — World-space ray-to-sphere picker for 3D Wadati-Benioff seismic hypocenters
   * (respecting active Cake-Slicer clipping and M15 spherical planetary curvature).
   */
  private raycastSeismicHypocenter(): SeismicHypocenter | null {
    if (!this.seismicGroup.visible || this.seismicEvents.length === 0) return null;
    const yScale = this.getYScale();
    const curv = this.getCurvature();
    const ray = this.raycaster.ray;
    const ptVec = this.scratchVecB;

    let bestEvent: SeismicHypocenter | null = null;
    let bestRayDist = Infinity;

    for (let i = 0; i < this.seismicEvents.length; i++) {
      const ev = this.seismicEvents[i];
      if (this.isClippedPoint(ev.x, ev.z)) continue;
      const p = mapDioramaToSpherical(
        ev.x * WORLD_HALF_SIZE,
        ev.elevationKm * yScale,
        ev.z * WORLD_HALF_SIZE,
        curv
      );
      ptVec.set(p.x, p.y, p.z);
      const magScale = clamp((ev.magnitude - 3.6) / 4.4, 0.35, 1.35);
      const pickRadius = 0.24 + magScale * 0.16;
      const distSqToRay = ray.distanceSqToPoint(ptVec);
      if (distSqToRay <= pickRadius * pickRadius) {
        const camDist = ptVec.distanceTo(ray.origin);
        if (camDist < bestRayDist) {
          bestRayDist = camDist;
          bestEvent = ev;
        }
      }
    }
    return bestEvent;
  }

  private bindEvents(): void {
    const dom = this.renderer.domElement;

    const updateNDC = (e: PointerEvent): void => {
      const rect = dom.getBoundingClientRect();
      this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const onPointerDown = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
      updateNDC(e);
      this.raycaster.setFromCamera(this.pointerNDC, this.camera);

      if (this.sliceGuideGroup.visible) {
        const hits = this.raycaster.intersectObject(this.sliceHandleMesh, true);
        if (hits.length > 0) {
          this.isDraggingSlice = true;
          this.controls.enabled = false;
          this.dragPlane.set(new THREE.Vector3(0, 1, 0), -this.sliceHandleMesh.position.y);
          this.updateCursorStyle();
          dom.setPointerCapture(e.pointerId);
          return;
        }
      }

      if (this.cameraTransition || this.autoFlyoverActive) {
        this.cancelCameraTransition(true);
      }
    };

    const onPointerMove = (e: PointerEvent): void => {
      updateNDC(e);
      this.raycaster.setFromCamera(this.pointerNDC, this.camera);

      if (this.isDraggingSlice) {
        const hitPt = new THREE.Vector3();
        if (this.raycaster.ray.intersectPlane(this.dragPlane, hitPt)) {
          const flat = unmapSphericalToDiorama(hitPt.x, hitPt.y, hitPt.z, this.getCurvature());
          const nx = clamp(flat.x / WORLD_HALF_SIZE, -0.95, 0.95);
          const nz = clamp(flat.z / WORLD_HALF_SIZE, -0.95, 0.95);
          const next = { ...this.sliceConfig };
          if (next.mode === 'corner') {
            next.cornerX = clamp(nx - 0.1, -0.82, 0.82);
            next.cornerZ = clamp(nz - 0.1, -0.82, 0.82);
          } else if (next.mode === 'fence') {
            next.cornerX = clamp(nx, -0.82, 0.82);
            next.cornerZ = clamp(nz, -0.82, 0.82);
          } else {
            const seg = computeSliceSegment(next);
            next.position = clamp(nx * seg.normalX + nz * seg.normalZ - 0.09, -0.92, 0.92);
          }
          this.setSliceConfig(next);
          this.callbacks.onSliceDrag(next);
        }
        return;
      }

      if (this.sliceGuideGroup.visible) {
        const hHits = this.raycaster.intersectObject(this.sliceHandleMesh, true);
        const hovering = hHits.length > 0;
        if (hovering !== this.isPointerHoveringHandle) {
          this.isPointerHoveringHandle = hovering;
          const s = hovering ? 1.25 : 1.0;
          this.sliceHandleMesh.scale.set(s, s, s);
          this.updateCursorStyle();
        }
      }

      const hoveredFossil = this.raycastFossilPin() !== null;
      const hoveredSeismic = this.raycastSeismicHypocenter() !== null;
      if (
        hoveredFossil !== this.isPointerHoveringFossil ||
        hoveredSeismic !== this.isPointerHoveringSeismic
      ) {
        this.isPointerHoveringFossil = hoveredFossil;
        this.isPointerHoveringSeismic = hoveredSeismic;
        this.updateCursorStyle();
      }

      if (this.currentState) {
        const hit = this.raycastTerrainSurface();
        if (hit) {
          const probe = probeState(this.currentState, hit.xNorm, hit.zNorm);
          // M21 — Attach live surface geothermal heat-flow telemetry (mW/m²)
          probe.heatFlowMwM2 = sampleHeatFlowAt(
            this.currentState,
            hit.xNorm,
            hit.zNorm,
            this.cachedHeatFlowBuffer
          );
          // M23 — Attach Strahler order & major watershed ID if watershed analysis is active
          if (this.watershedAnalysis) {
            const N = this.watershedAnalysis.gridSize;
            const gx = Math.round(((hit.xNorm + 1) * 0.5) * (N - 1));
            const gz = Math.round(((hit.zNorm + 1) * 0.5) * (N - 1));
            const idx = gz * N + gx;
            probe.watershedId = this.watershedAnalysis.basinId[idx];
            probe.strahlerOrder = this.watershedAnalysis.strahlerOrder[idx];
          }
          // M24 — Attach Airy isostatic crustal root thickness (km) & glacial rebound (m)
          const iso = sampleIsostasyAt(
            this.currentState,
            hit.xNorm,
            hit.zNorm,
            this.displayOptions.seaLevelMeters
          );
          probe.airyRootKm = iso.airyRootKm;
          probe.mohoDepthKm = iso.mohoDepthKm;
          probe.glacialReboundM = iso.reboundMeters;

          const structure = analyzeStructureAt(this.currentState, hit.xNorm, hit.zNorm);
          this.callbacks.onProbe(probe, structure);
        } else {
          this.callbacks.onProbe(null, null);
        }
      }
    };

    const onPointerUp = (e: PointerEvent): void => {
      if (this.isDraggingSlice) {
        this.isDraggingSlice = false;
        this.controls.enabled = true;
        this.updateCursorStyle();
        if (dom.hasPointerCapture(e.pointerId)) {
          dom.releasePointerCapture(e.pointerId);
        }
        return;
      }

      const dragDist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (e.button === 0 && dragDist < 5) {
        updateNDC(e);
        this.raycaster.setFromCamera(this.pointerNDC, this.camera);

        // M13 — Clicking a glowing golden amber fossil pin opens its specimen card!
        const pickedFossil = this.raycastFossilPin();
        if (pickedFossil) {
          this.selectFossilSite(pickedFossil.id);
          this.callbacks.onFossilSelected(pickedFossil);
          return;
        }

        // M25 — Clicking any 3D Wadati-Benioff seismic hypocenter opens its Focal Mechanism Beachball Inspector!
        const pickedQuake = this.raycastSeismicHypocenter();
        if (pickedQuake) {
          this.selectSeismicEvent(pickedQuake.id);
          this.callbacks.onSeismicSelected?.(pickedQuake);
          return;
        }

        // M08 — Click-to-Drill Borehole Core Sample (when Drill Mode is ON or Alt+Click)
        if (this.displayOptions.drillMode || e.altKey) {
          const hit = this.raycastTerrainSurface();
          if (hit) {
            this.drillAt(hit.xNorm, hit.zNorm);
          }
          return;
        }

        // M23 — Clicking a watershed basin illuminates that river catchment from headwaters to coastal delta!
        if (this.displayOptions.showWatersheds && this.watershedAnalysis) {
          const hit = this.raycastTerrainSurface();
          if (hit) {
            const N = this.watershedAnalysis.gridSize;
            const gx = Math.round(((hit.xNorm + 1) * 0.5) * (N - 1));
            const gz = Math.round(((hit.zNorm + 1) * 0.5) * (N - 1));
            const bid = this.watershedAnalysis.basinId[gz * N + gx];
            if (bid > 0) {
              this.selectWatershed(bid === this.selectedWatershedId ? 0 : bid);
            } else {
              this.selectWatershed(0);
            }
          }
        }
      }
    };

    const onPointerLeave = (): void => {
      if (!this.isDraggingSlice) {
        this.callbacks.onProbe(null, null);
      }
    };

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointerleave', onPointerLeave);

    const onResize = (): void => {
      if (this.disposed) return;
      const w = this.container.clientWidth || 800;
      const h = Math.max(1, this.container.clientHeight || 600);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    this.cleanupListeners = () => {
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('resize', onResize);
    };
  }

  private cleanupListeners: () => void = () => {};

  private animate = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);

    const frameStartMs = performance.now();
    const sinceLastRenderMs = this.lastRenderedAtMs > 0 ? frameStartMs - this.lastRenderedAtMs : 1000;

    // Wave 6 Software-WebGL Responsiveness: when slow software rasterization (>90 ms/frame or SwiftShader)
    // is active, guarantee clean idle rAF frames between ambient/playback WebGL draws so UI clicks and
    // compositor events never starve, while keeping single-frame interactions (renderUrgent) instantaneous!
    if (this.softwareGlDetected && !this.renderUrgent) {
      const hasActiveAnim =
        this.displayOptions.autoOrbit ||
        this.displayOptions.rainstormErosion ||
        this.cameraTransition !== null ||
        this.autoFlyoverActive;
      const minGapMs = this.renderDirty || hasActiveAnim ? 210 : 750;
      const minSkippedFrames = this.renderDirty || hasActiveAnim ? 2 : 6;
      if (sinceLastRenderMs < minGapMs || this.framesSkippedSinceRender < minSkippedFrames) {
        this.framesSkippedSinceRender++;
        return;
      }
    }

    const frameDeltaMs = this.lastFrameTimestampMs > 0 ? frameStartMs - this.lastFrameTimestampMs : 16.67;
    this.lastFrameTimestampMs = frameStartMs;
    this.lastFrameDeltaMs = frameDeltaMs;

    const dt = Math.min(0.05, this.clock.getDelta());
    const cameraDt = Math.min(0.25, Math.max(dt, frameDeltaMs / 1000));
    const elapsed = this.clock.elapsedTime;

    this.terrainMat.uniforms.uTime.value = elapsed;
    this.oceanMat.uniforms.uTime.value = elapsed;
    this.magmaVolMat.uniforms.uTime.value = elapsed;
    this.slabVolMat.uniforms.uTime.value = elapsed;
    this.windRibbonMat.uniforms.uTime.value = elapsed;
    this.mantleRibbonMat.uniforms.uTime.value = elapsed;
    this.mantleGhostMat.uniforms.uTime.value = elapsed;
    for (let i = 0; i < this.allWallSlots.length; i++) {
      this.allWallSlots[i].mesh.material.uniforms.uTime.value = elapsed;
    }

    if (this.sliceGuideGroup.visible) {
      this.sliceHandleMesh.rotation.y = elapsed * 1.1;
    }

    this.stepCameraTransition(cameraDt);
    this.updateAnimatedParticles(dt, elapsed);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);

    this.renderDirty = false;
    this.renderUrgent = false;
    this.framesSkippedSinceRender = 0;
    this.lastRenderedAtMs = performance.now();
    this.lastRenderTimeMs = this.lastRenderedAtMs - frameStartMs;

    if (this.lastRenderTimeMs > 90 || (!this.softwareGlDetected && frameDeltaMs > 90 && frameDeltaMs < 2000)) {
      if (!this.softwareGlDetected) {
        this.softwareGlDetected = true;
        if (this.renderer.getPixelRatio() > 1.0) {
          this.renderer.setPixelRatio(1.0);
        }
      }
    } else if (this.lastRenderTimeMs < 22 && frameDeltaMs < 35) {
      this.softwareGlDetected = false;
    }

    if (this.callbacks.onFrameRendered) {
      this.callbacks.onFrameRendered(frameDeltaMs, this.getRenderStats());
    }
  };

  /**
   * Wave 6 — Returns true when slow software WebGL (e.g. SwiftShader or >90 ms frames) is active.
   */
  public isSlowSoftwareGl(): boolean {
    return this.softwareGlDetected;
  }

  /**
   * Wave 6 — Timestamp (performance.now ms) when the last WebGL render completed.
   */
  public getLastRenderedAtMs(): number {
    return this.lastRenderedAtMs;
  }

  /**
   * Wave 6 — Returns the actual wall-clock render + update duration (ms) of the previous animation frame
   * so playback can adaptively throttle rebuild cadence on slow software WebGL (SwiftShader).
   */
  public getLastRenderTimeMs(): number {
    return this.lastRenderTimeMs;
  }

  /**
   * Wave 6 — Returns the wall-clock inter-frame delta (ms) of the previous animation frame.
   */
  public getLastFrameDeltaMs(): number {
    return this.lastFrameDeltaMs;
  }

  /**
   * M17 — Renders the live 3D WebGL diorama at 2x HiDPI resolution into an offscreen 2D canvas
   * for crisp publication-grade PNG snapshot export without disturbing the interactive viewport.
   */
  public captureSnapshotCanvas(scaleFactor = 2): HTMLCanvasElement {
    const curSize = new THREE.Vector2();
    this.renderer.getSize(curSize);
    const curDpr = this.renderer.getPixelRatio();

    const baseW = Math.max(640, Math.round(curSize.x));
    const baseH = Math.max(360, Math.round(curSize.y));
    const targetW = Math.min(3840, Math.round(baseW * scaleFactor));
    const targetH = Math.min(2160, Math.round(baseH * scaleFactor));

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(targetW, targetH, false);
    this.renderer.render(this.scene, this.camera);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = targetW;
    outCanvas.height = targetH;
    const ctx = outCanvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(this.renderer.domElement, 0, 0, targetW, targetH);
    }

    // Restore interactive viewport cleanly (next animation frame redraws live canvas)
    this.renderer.setPixelRatio(curDpr);
    this.renderer.setSize(baseW, baseH, false);

    return outCanvas;
  }

  public getCurrentState(): GeologicalState | null {
    return this.currentState;
  }

  public getSeismicEvents(): SeismicHypocenter[] {
    return this.seismicEvents;
  }

  public getMantleField(): MantleConvectionField | null {
    return this.mantleField;
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.cleanupListeners();
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
