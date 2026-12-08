/**
 * Real-Time D2Q9 Smagorinsky-LES Lattice-Boltzmann Fluid Dynamics Solver
 * coupled with Semi-Lagrangian Thermal Advection-Diffusion & Urban Microclimate Engine.
 *
 * Pure ES module (zero DOM dependencies) — runs identically in browser and Node tests.
 */

import {
  CANOPY,
  CANOPY_PROPS,
  CELL_SIZE_M,
  GRID_NX,
  GRID_NY,
  GROUND,
  GROUND_PROPS,
  ROOF,
  ROOF_PROPS,
} from './constants.js';
import {
  clamp,
  computeCastShadows,
  computeCellEnergyAndUTCI,
  computeDiurnalAmbientTemp,
  computeSkyViewFactor,
  computeSolarPosition,
  resolveClimateScenario,
} from './solar.js';
import {
  computeHumidityStats,
  initHumidityFields,
  RH_MAX_PCT,
  RH_MIN_PCT,
  specificHumidityFromRH,
  stepHumidity,
  syncPsychrometricFields,
} from './humidity.js';
import {
  ALTITUDE_LAYERS,
  initStratifiedFields,
  stepStratifiedWindAndPlumes,
} from './plumes.js';
import {
  buildArterialTrafficMap,
  computeAirQualityStats,
  initAirQualityFields,
  normalizeTrafficLevel,
  stepAirQuality,
} from './airquality.js';
import {
  createWebGLLBMSolver,
  LBM_GPU_DEFAULT_RES,
  probeWebGL2LbmSupport,
} from './lbm-webgl.js';

// D2Q9 lattice vectors & weights
const EX = new Int8Array([0, 1, 0, -1, 0, 1, -1, -1, 1]);
const EY = new Int8Array([0, 0, 1, 0, -1, 1, 1, -1, -1]);
const OPP = new Uint8Array([0, 3, 4, 1, 2, 7, 8, 5, 6]);
const W = new Float32Array([
  4 / 9,
  1 / 9, 1 / 9, 1 / 9, 1 / 9,
  1 / 36, 1 / 36, 1 / 36, 1 / 36,
]);

const LAT_PER_MS = 0.0088; // maps physical m/s to incompressible lattice Mach range
const MAX_U_LAT = 0.19;    // hard stability guard (< Mach 0.33)
const TAU_0 = 0.57;        // base BGK relaxation time (nu_0 = 0.0233)
const SMAG_CS = 0.15;      // Smagorinsky subgrid eddy-viscosity constant

export class MicroclimateSolver {
  constructor(nx = GRID_NX, ny = GRID_NY, cellSizeM = CELL_SIZE_M) {
    this.nx = nx;
    this.ny = ny;
    this.n = nx * ny;
    this.cellSizeM = cellSizeM;

    // Urban geometry & surface layers
    this.buildingHeight = new Float32Array(this.n); // meters (0 = street/plaza)
    this.roofType = new Uint8Array(this.n);         // ROOF enum
    this.groundType = new Uint8Array(this.n);       // GROUND enum
    this.canopyType = new Uint8Array(this.n);       // CANOPY enum

    // D2Q9 LBM distribution populations (Structure-of-Arrays: f[k * n + idx])
    this.f = new Float32Array(9 * this.n);
    this.fNext = new Float32Array(9 * this.n);

    // Macroscopic fluid fields (Layer 0: Pedestrian 1.5m street-canyon LBM)
    this.rho = new Float32Array(this.n);
    this.uxLat = new Float32Array(this.n);
    this.uyLat = new Float32Array(this.n);
    this.uPhys = new Float32Array(this.n);   // Eastward wind (m/s)
    this.vPhys = new Float32Array(this.n);   // Southward wind (m/s)
    this.speed = new Float32Array(this.n);   // Wind speed magnitude (m/s)
    this.vorticity = new Float32Array(this.n); // Curl dv/dx - du/dy (1/s)

    // Multi-layer 2.5D stratified wind (Layer 1: 15m Mid-Canyon, Layer 2: 35m+ Rooftop Canopy)
    this.uMid = new Float32Array(this.n);
    this.vMid = new Float32Array(this.n);
    this.speedMid = new Float32Array(this.n);
    this._uMidNext = new Float32Array(this.n);
    this._vMidNext = new Float32Array(this.n);

    this.uRoof = new Float32Array(this.n);
    this.vRoof = new Float32Array(this.n);
    this.speedRoof = new Float32Array(this.n);
    this._uRoofNext = new Float32Array(this.n);
    this._vRoofNext = new Float32Array(this.n);

    // Coupled Boussinesq buoyancy thermal plumes & mechanical building downwash
    this.wVel = new Float32Array(this.n);      // Vertical velocity w(x,y) in m/s (>0 updraft, <0 downdraft)
    this.wVelNext = new Float32Array(this.n);
    this.buoyancy = new Float32Array(this.n);  // Boussinesq acceleration g * beta * dT (m/s^2)
    this.downdraft = new Float32Array(this.n); // Mechanical tall-building downwash / lee upwash (m/s)
    this.windProfile = null;                   // Logarithmic ABL profile metadata { uStar, z0, d, u1_5, u15, u35 }

    // Solar, geometric & thermal fields
    this.svf = new Float32Array(this.n);
    this.shadow = new Float32Array(this.n);
    this.airTemp = new Float32Array(this.n);
    this.airTempNext = new Float32Array(this.n);
    this.surfaceTemp = new Float32Array(this.n);
    this.mrt = new Float32Array(this.n);
    this.utci = new Float32Array(this.n);

    // Coupled Atmospheric Moisture, Vapor Pressure & Latent Heat Transport fields (M18)
    this.specificHumidity = new Float32Array(this.n);     // Specific humidity q(x,y) (g/kg)
    this.specificHumidityNext = new Float32Array(this.n);
    this.relHumidity = new Float32Array(this.n);          // Local Relative Humidity RH(x,y) (%)
    this.dewPoint = new Float32Array(this.n);             // Local Dew Point T_d(x,y) (°C)
    this.wetBulb = new Float32Array(this.n);              // Local Wet-Bulb T_w(x,y) (°C)
    this.latentCoolingRate = new Float32Array(this.n);    // Latent cooling rate dT/step from L_v = 2.45 MJ/kg (°C/step)
    this.evapFlux = new Float32Array(this.n);             // Instantaneous evaporation/transpiration flux (g/(kg·step))

    // Coupled Air-Quality & Traffic PM2.5 / NOx dispersion fields (M17)
    this.pm25 = new Float32Array(this.n);            // Street-level PM2.5 (µg/m³)
    this.pm25Next = new Float32Array(this.n);
    this.nox = new Float32Array(this.n);             // Street-level NOx (ppb)
    this.noxNext = new Float32Array(this.n);
    this.aqi = new Float32Array(this.n);             // US EPA AQI (0–500)
    this.trafficEmission = new Float32Array(this.n); // Normalized arterial vehicle emission map [0..1]
    this.trafficLevel = 'rush';                      // 'calm' | 'rush' | 'peak'
    this.presetId = 'phoenix';

    // Environment & atmosphere settings
    this.latitude = 33.45;
    this.dayOfYear = 172;
    this.solarHour = 14.5;
    this.peakAmbientC = 38.0;
    this.diurnalRangeC = 11.5;
    this.humidityPct = 22.0;
    this.windSpeedMs = 4.8;
    this.windDirDeg = 285.0; // WNW wind blowing toward ESE

    // Seasonal & Heatwave scenario state (M11)
    this.climateScenario = 'summer';
    this.thermalStorageC = 0.0;
    this.skyCoolingMul = 1.0;
    this._baseClimate = {
      dayOfYear: this.dayOfYear,
      peakAmbientC: this.peakAmbientC,
      diurnalRangeC: this.diurnalRangeC,
      humidityPct: this.humidityPct,
      windSpeedMs: this.windSpeedMs,
    };

    this.solarPos = computeSolarPosition({
      latitude: this.latitude,
      dayOfYear: this.dayOfYear,
      solarHour: this.solarHour,
    });
    this.ambientTempC = computeDiurnalAmbientTemp(
      this.peakAmbientC,
      this.solarHour,
      this.diurnalRangeC,
      this.thermalStorageC
    );

    this.stepCount = 0;
    this._geometryDirty = true;
    this._solarDirty = true;

    // Optional WebGL2 256×256 MRT Float-Texture LBM backend (M16) with automatic CPU fallback
    this.engineMode = 'cpu';
    this.gpuBackend = null;
    this.gpuResolution = LBM_GPU_DEFAULT_RES;
    this.gpuFallbackReason = null;
    this.hiResField = null;
    this._gpuMaskDirty = true;

    this.resetFields();
  }

  /**
   * Returns true when the WebGL2 256×256 MRT GPU LBM backend is actively driving flow steps.
   */
  isGpuActive() {
    return Boolean(this.engineMode === 'gpu' && this.gpuBackend && this.gpuBackend.ready);
  }

  /**
   * Describe active LBM engine backend, resolution, float format, and fallback diagnostics.
   */
  getEngineInfo() {
    const gpuActive = this.isGpuActive();
    const caps = this.gpuBackend ? this.gpuBackend.caps : null;
    return {
      mode: this.engineMode,
      activeBackend: gpuActive ? 'webgl2-mrt' : 'cpu',
      width: gpuActive ? this.gpuBackend.width : this.nx,
      height: gpuActive ? this.gpuBackend.height : this.ny,
      resolution: gpuActive ? `${this.gpuBackend.width}×${this.gpuBackend.height}` : `${this.nx}×${this.ny}`,
      cells: gpuActive ? this.gpuBackend.width * this.gpuBackend.height : this.n,
      gpuSupported: Boolean(caps ? caps.supported : this.gpuFallbackReason === null),
      fallbackReason: this.gpuFallbackReason,
      floatFormat: caps ? caps.floatFormat : null,
      rendererName: caps ? caps.rendererName : 'CPU Float32Array',
      isSoftwareRenderer: Boolean(caps && caps.isSoftwareRenderer),
      lastStepMs: gpuActive ? this.gpuBackend.lastStepMs : 0,
    };
  }

  /**
   * Re-seed CPU D2Q9 populations from current macroscopic velocity so switching GPU -> CPU
   * is completely seamless with zero flow discontinuity.
   */
  _reseedCpuPopulationsFromMacro() {
    const n = this.n;
    const bh = this.buildingHeight;
    for (let i = 0; i < n; i++) {
      const solid = bh[i] > 0;
      const r = solid ? 1.0 : clamp(this.rho[i] || 1.0, 0.85, 1.15);
      const ux = solid ? 0 : clamp(this.uxLat[i], -MAX_U_LAT, MAX_U_LAT);
      const uy = solid ? 0 : clamp(this.uyLat[i], -MAX_U_LAT, MAX_U_LAT);
      const u2 = ux * ux + uy * uy;
      for (let k = 0; k < 9; k++) {
        const eu = EX[k] * ux + EY[k] * uy;
        const feq = W[k] * r * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
        this.f[k * n + i] = feq;
        this.fNext[k * n + i] = feq;
      }
    }
  }

  /**
   * Switch between 'cpu' (native 72×56) and 'gpu' (WebGL2 256×256 MRT float-texture) LBM backends.
   * Never throws: gracefully falls back to CPU if WebGL2 float MRT rendering is unavailable.
   */
  setEngineMode(mode, { resolution = this.gpuResolution, warmupSteps = 16 } = {}) {
    if (mode !== 'gpu') {
      const wasGpu = this.isGpuActive();
      this.engineMode = 'cpu';
      this.hiResField = null;
      if (wasGpu) {
        this._reseedCpuPopulationsFromMacro();
      }
      return {
        mode: 'cpu',
        activeBackend: 'cpu',
        resolution: `${this.nx}×${this.ny}`,
        fallback: false,
        reason: null,
        info: this.getEngineInfo(),
      };
    }

    this.gpuResolution = resolution || LBM_GPU_DEFAULT_RES;

    if (!this.gpuBackend || this.gpuBackend.width !== this.gpuResolution || !this.gpuBackend.ready) {
      if (this.gpuBackend) {
        this.gpuBackend.dispose();
        this.gpuBackend = null;
      }
      // Fast pre-probe in headless Node or non-WebGL2 environments
      if (typeof document === 'undefined') {
        const caps = probeWebGL2LbmSupport(null);
        this.gpuFallbackReason = caps.reason;
        this.engineMode = 'cpu';
        this.hiResField = null;
        return {
          mode: 'cpu',
          activeBackend: 'cpu',
          resolution: `${this.nx}×${this.ny}`,
          fallback: true,
          reason: this.gpuFallbackReason,
          info: this.getEngineInfo(),
        };
      }

      this.gpuBackend = createWebGLLBMSolver({
        width: this.gpuResolution,
        height: this.gpuResolution,
        coarseNx: this.nx,
        coarseNy: this.ny,
        cellSizeM: this.cellSizeM,
      });
    }

    if (!this.gpuBackend || !this.gpuBackend.ready) {
      this.gpuFallbackReason =
        (this.gpuBackend && this.gpuBackend.fallbackReason) || 'WebGL2 float MRT unsupported';
      this.engineMode = 'cpu';
      this.hiResField = null;
      return {
        mode: 'cpu',
        activeBackend: 'cpu',
        resolution: `${this.nx}×${this.ny}`,
        fallback: true,
        reason: this.gpuFallbackReason,
        info: this.getEngineInfo(),
      };
    }

    try {
      this.gpuFallbackReason = null;
      this.engineMode = 'gpu';
      this.hiResField = this.gpuBackend.hiResField;
      this.gpuBackend.uploadUrbanMask(this.buildingHeight, this.canopyType, this.nx, this.ny);
      this._gpuMaskDirty = false;
      this.gpuBackend.resetFlow(this.getInletWind());
      const steps = this.gpuBackend.isSoftwareRenderer ? Math.min(warmupSteps, 10) : warmupSteps;
      if (steps > 0) {
        this.gpuBackend.step(this, steps, { syncHiRes: true });
      }
      stepStratifiedWindAndPlumes(this, 0.35);
      return {
        mode: 'gpu',
        activeBackend: 'webgl2-mrt',
        resolution: `${this.gpuBackend.width}×${this.gpuBackend.height}`,
        fallback: false,
        reason: null,
        info: this.getEngineInfo(),
      };
    } catch (err) {
      this.gpuFallbackReason = err && err.message ? err.message : 'WebGL2 runtime error';
      this.engineMode = 'cpu';
      this.hiResField = null;
      if (this.gpuBackend) {
        this.gpuBackend.dispose();
        this.gpuBackend = null;
      }
      this._reseedCpuPopulationsFromMacro();
      return {
        mode: 'cpu',
        activeBackend: 'cpu',
        resolution: `${this.nx}×${this.ny}`,
        fallback: true,
        reason: this.gpuFallbackReason,
        info: this.getEngineInfo(),
      };
    }
  }

  disposeGpu() {
    if (this.gpuBackend) {
      this.gpuBackend.dispose();
      this.gpuBackend = null;
    }
    this.hiResField = null;
    this.engineMode = 'cpu';
  }

  /**
   * Load a preset or custom urban layout cleanly.
   */
  loadLayout(layout) {
    this.buildingHeight.set(layout.buildingHeight);
    this.roofType.set(layout.roofType);
    this.groundType.set(layout.groundType);
    this.canopyType.set(layout.canopyType);

    this.presetId = layout.id || 'custom';
    if (layout.trafficLevel !== undefined) {
      this.trafficLevel = normalizeTrafficLevel(layout.trafficLevel);
    }

    if (layout.latitude !== undefined) this.latitude = layout.latitude;
    if (layout.dayOfYear !== undefined) this.dayOfYear = layout.dayOfYear;
    if (layout.solarHour !== undefined) this.solarHour = layout.solarHour;
    if (layout.peakAmbientC !== undefined) this.peakAmbientC = layout.peakAmbientC;
    if (layout.diurnalRangeC !== undefined) this.diurnalRangeC = layout.diurnalRangeC;
    if (layout.humidityPct !== undefined) this.humidityPct = layout.humidityPct;
    if (layout.windSpeedMs !== undefined) this.windSpeedMs = layout.windSpeedMs;
    if (layout.windDirDeg !== undefined) this.windDirDeg = layout.windDirDeg;

    this.climateScenario = layout.climateScenario || 'summer';
    this.thermalStorageC = layout.thermalStorageC ?? 0.0;
    this.skyCoolingMul = layout.skyCoolingMul ?? 1.0;
    this._baseClimate = layout.baseClimate
      ? { ...layout.baseClimate }
      : {
          dayOfYear: this.dayOfYear,
          peakAmbientC: this.peakAmbientC,
          diurnalRangeC: this.diurnalRangeC,
          humidityPct: this.humidityPct,
          windSpeedMs: this.windSpeedMs,
        };

    this._geometryDirty = true;
    this._solarDirty = true;
    this._gpuMaskDirty = true;
    this.resetFields();
  }

  /**
   * Set arterial traffic intensity ('calm' | 'rush' | 'peak', aliases 'low' | 'gridlock').
   */
  setTrafficLevel(level) {
    this.trafficLevel = normalizeTrafficLevel(level);
    return this.trafficLevel;
  }

  /**
   * Snapshot the current city geometry & material state (for Baseline vs Sculpted or Undo).
   */
  captureGeometrySnapshot() {
    return {
      buildingHeight: new Float32Array(this.buildingHeight),
      roofType: new Uint8Array(this.roofType),
      groundType: new Uint8Array(this.groundType),
      canopyType: new Uint8Array(this.canopyType),
    };
  }

  restoreGeometrySnapshot(snap) {
    this.buildingHeight.set(snap.buildingHeight);
    this.roofType.set(snap.roofType);
    this.groundType.set(snap.groundType);
    this.canopyType.set(snap.canopyType);
    this.markGeometryDirty();
  }

  markGeometryDirty() {
    this._geometryDirty = true;
    this._solarDirty = true;
    this._gpuMaskDirty = true;
  }

  setEnvironment({
    solarHour,
    latitude,
    dayOfYear,
    peakAmbientC,
    diurnalRangeC,
    humidityPct,
    windSpeedMs,
    windDirDeg,
    thermalStorageC,
    skyCoolingMul,
    climateScenario,
  }) {
    let solarChanged = false;
    if (solarHour !== undefined && solarHour !== this.solarHour) {
      this.solarHour = ((solarHour % 24) + 24) % 24;
      solarChanged = true;
    }
    if (latitude !== undefined && latitude !== this.latitude) {
      this.latitude = latitude;
      solarChanged = true;
    }
    if (dayOfYear !== undefined) {
      const clampedDoy = Math.round(clamp(dayOfYear, 1, 365));
      if (clampedDoy !== this.dayOfYear) {
        this.dayOfYear = clampedDoy;
        solarChanged = true;
      }
    }
    if (peakAmbientC !== undefined) this.peakAmbientC = peakAmbientC;
    if (diurnalRangeC !== undefined) this.diurnalRangeC = diurnalRangeC;
    if (humidityPct !== undefined) this.humidityPct = clamp(humidityPct, 5, 100);
    if (windSpeedMs !== undefined) this.windSpeedMs = clamp(windSpeedMs, 0.3, 16.0);
    if (windDirDeg !== undefined) this.windDirDeg = ((windDirDeg % 360) + 360) % 360;
    if (thermalStorageC !== undefined) this.thermalStorageC = clamp(thermalStorageC, 0, 15.0);
    if (skyCoolingMul !== undefined) this.skyCoolingMul = clamp(skyCoolingMul, 0.3, 1.5);
    if (climateScenario !== undefined) this.climateScenario = climateScenario;

    this.ambientTempC = computeDiurnalAmbientTemp(
      this.peakAmbientC,
      this.solarHour,
      this.diurnalRangeC,
      this.thermalStorageC
    );
    if (solarChanged) {
      this._solarDirty = true;
    }
  }

  /**
   * Set ambient district Relative Humidity (%) and re-anchor moisture fields smoothly.
   */
  setAmbientHumidity(rhPct, { updateBaseClimate = false } = {}) {
    const prevRh = this.humidityPct;
    const nextRh = clamp(Number.isFinite(rhPct) ? rhPct : 35.0, RH_MIN_PCT, RH_MAX_PCT);
    this.humidityPct = nextRh;
    if (updateBaseClimate && this._baseClimate) {
      this._baseClimate.humidityPct = nextRh;
    }
    const prevQ = specificHumidityFromRH(this.ambientTempC, prevRh);
    const nextQ = specificHumidityFromRH(this.ambientTempC, nextRh);
    const dq = nextQ - prevQ;
    if (Math.abs(dq) > 1e-4) {
      for (let i = 0; i < this.n; i++) {
        const shifted = Math.max(0.08, this.specificHumidity[i] + dq);
        this.specificHumidity[i] = shifted;
        this.specificHumidityNext[i] = shifted;
      }
      syncPsychrometricFields(this);
    }
    return this.humidityPct;
  }

  /**
   * Apply a named Seasonal / Heatwave Climate Scenario ('summer' | 'heat_dome' | 'equinox' | 'winter')
   * relative to the loaded city's baseline summer climate, cleanly re-anchoring thermal & humidity fields.
   */
  setClimateScenario(scenarioId, { resetFlow = false } = {}) {
    const prevAmb = this.ambientTempC;
    const resolved = resolveClimateScenario(scenarioId, this._baseClimate);
    this.setEnvironment(resolved);

    if (resetFlow) {
      this.resetFields();
      return resolved;
    }

    this.updateGeometryAndSolar();
    const dAmb = this.ambientTempC - prevAmb;
    if (Math.abs(dAmb) > 0.05) {
      for (let i = 0; i < this.n; i++) {
        this.airTemp[i] += dAmb;
        this.airTempNext[i] += dAmb;
      }
    }
    initHumidityFields(this);
    stepHumidity(this, 0.8);
    this._initializeThermalEquilibrium();
    return resolved;
  }

  /**
   * Inlet wind velocity vector in lattice units & physical unit direction.
   * Meteorological convention: 0°=from N (+y), 90°=from E (-x), 180°=from S (-y), 270°=from W (+x).
   */
  getInletWind() {
    const rad = (this.windDirDeg * Math.PI) / 180;
    const dirX = -Math.sin(rad);
    const dirY = Math.cos(rad);
    const uMagLat = clamp(this.windSpeedMs * LAT_PER_MS, 0.003, 0.125);
    const msPerLat = this.windSpeedMs / uMagLat;
    return {
      dirX,
      dirY,
      uInLat: dirX * uMagLat,
      vInLat: dirY * uMagLat,
      uMagLat,
      msPerLat,
    };
  }

  /**
   * Initialize LBM populations and thermal fields cleanly to ambient equilibrium.
   */
  resetFields() {
    this.ambientTempC = computeDiurnalAmbientTemp(
      this.peakAmbientC,
      this.solarHour,
      this.diurnalRangeC,
      this.thermalStorageC
    );
    this.solarPos = computeSolarPosition({
      latitude: this.latitude,
      dayOfYear: this.dayOfYear,
      solarHour: this.solarHour,
    });

    const { uInLat, vInLat, msPerLat } = this.getInletWind();
    const n = this.n;
    const bh = this.buildingHeight;

    for (let i = 0; i < n; i++) {
      const solid = bh[i] > 0;
      const ux = solid ? 0 : uInLat;
      const uy = solid ? 0 : vInLat;
      const u2 = ux * ux + uy * uy;

      this.rho[i] = 1.0;
      this.uxLat[i] = ux;
      this.uyLat[i] = uy;
      this.uPhys[i] = solid ? 0 : ux * msPerLat;
      this.vPhys[i] = solid ? 0 : uy * msPerLat;
      this.speed[i] = solid ? 0 : Math.hypot(this.uPhys[i], this.vPhys[i]);
      this.vorticity[i] = 0;

      for (let k = 0; k < 9; k++) {
        const eu = EX[k] * ux + EY[k] * uy;
        const feq = W[k] * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
        this.f[k * n + i] = feq;
        this.fNext[k * n + i] = feq;
      }

      this.airTemp[i] = this.ambientTempC;
      this.airTempNext[i] = this.ambientTempC;
      this.surfaceTemp[i] = this.ambientTempC;
      this.mrt[i] = this.ambientTempC;
      this.utci[i] = this.ambientTempC;
    }

    this.updateGeometryAndSolar();
    initHumidityFields(this);
    this._initializeThermalEquilibrium();
    stepHumidity(this, 0.8);
    initStratifiedFields(this);
    stepStratifiedWindAndPlumes(this, 0.45);
    initAirQualityFields(this);
    stepAirQuality(this, 0.8);
    if (this.isGpuActive()) {
      try {
        this.gpuBackend.uploadUrbanMask(this.buildingHeight, this.canopyType, this.nx, this.ny);
        this._gpuMaskDirty = false;
        this.gpuBackend.resetFlow(this.getInletWind());
      } catch (err) {
        this.gpuFallbackReason = err && err.message ? err.message : 'WebGL2 reset error';
        this.engineMode = 'cpu';
        this.hiResField = null;
      }
    }
    this.stepCount = 0;
  }

  updateGeometryAndSolar() {
    if (this._geometryDirty) {
      computeSkyViewFactor(this.buildingHeight, this.canopyType, this.nx, this.ny, this.cellSizeM, this.svf);
      buildArterialTrafficMap(this, this.presetId, this.trafficEmission);
      this._geometryDirty = false;
      this._solarDirty = true;
    }
    if (this._solarDirty) {
      this.solarPos = computeSolarPosition({
        latitude: this.latitude,
        dayOfYear: this.dayOfYear,
        solarHour: this.solarHour,
      });
      computeCastShadows(
        this.buildingHeight,
        this.canopyType,
        this.nx,
        this.ny,
        this.solarPos,
        this.cellSizeM,
        this.shadow
      );
      this._solarDirty = false;
    }
  }

  _initializeThermalEquilibrium() {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const localRh = this.relHumidity && Number.isFinite(this.relHumidity[i])
        ? this.relHumidity[i]
        : this.humidityPct;
      const res = computeCellEnergyAndUTCI({
        airTempC: this.ambientTempC,
        windSpeedMs: this.buildingHeight[i] > 0 ? this.windSpeedMs : Math.max(this.speed[i], 0.6),
        humidityPct: localRh,
        solarPos: this.solarPos,
        shadow: this.shadow[i],
        svf: this.svf[i],
        groundType: this.groundType[i],
        canopyType: this.canopyType[i],
        buildingHeightM: this.buildingHeight[i],
        roofType: this.roofType[i],
        thermalStorageC: this.thermalStorageC,
        skyCoolingMul: this.skyCoolingMul,
      });
      this.surfaceTemp[i] = res.surfaceTempC;
      this.mrt[i] = res.mrtC;
      this.utci[i] = res.utciC;
    }
  }

  /**
   * Advance fluid dynamics (D2Q9 Smagorinsky LES LBM on CPU or WebGL2 256×256 MRT GPU),
   * coupled moisture/latent-heat transport, thermal advection-diffusion, 2.5D vertical wind
   * stratification + Boussinesq buoyancy plumes, and street-level PM2.5 / NOx air quality transport.
   */
  step(fluidSteps = 2) {
    this.updateGeometryAndSolar();
    let ranOnGpu = false;
    if (this.isGpuActive()) {
      try {
        if (this._gpuMaskDirty) {
          this.gpuBackend.uploadUrbanMask(this.buildingHeight, this.canopyType, this.nx, this.ny);
          this._gpuMaskDirty = false;
        }
        ranOnGpu = this.gpuBackend.step(this, fluidSteps, { syncHiRes: true });
      } catch (err) {
        this.gpuFallbackReason = err && err.message ? err.message : 'WebGL2 step error';
        this.engineMode = 'cpu';
        this.hiResField = null;
        this._reseedCpuPopulationsFromMacro();
        ranOnGpu = false;
      }
    }
    if (!ranOnGpu) {
      for (let s = 0; s < fluidSteps; s++) {
        this._stepLBM();
      }
      this._computeVorticity();
    }
    stepHumidity(this, 1.0, false);
    this._stepThermal();
    stepStratifiedWindAndPlumes(this, 0.24);
    stepAirQuality(this, 1.0);
    this.stepCount += fluidSteps;
  }

  /**
   * Warm up flow, humidity/latent-heat, thermal, 2.5D stratified plume, and coupled air quality fields to near-steady state.
   */
  warmup(steps = 90) {
    this.updateGeometryAndSolar();
    if (this.isGpuActive()) {
      try {
        if (this._gpuMaskDirty) {
          this.gpuBackend.uploadUrbanMask(this.buildingHeight, this.canopyType, this.nx, this.ny);
          this._gpuMaskDirty = false;
        }
        const totalGpuSteps = this.gpuBackend.isSoftwareRenderer ? Math.min(steps, 16) : Math.min(steps, 64);
        const thermalBatches = Math.max(4, Math.min(18, Math.floor(steps / 5)));
        const fluidPerBatch = Math.max(1, Math.round(totalGpuSteps / thermalBatches));
        for (let b = 0; b < thermalBatches; b++) {
          this.gpuBackend.step(this, fluidPerBatch, { syncHiRes: b === thermalBatches - 1 });
          stepHumidity(this, 1.1, false);
          this._stepThermal(0.34);
          stepStratifiedWindAndPlumes(this, 0.34);
          stepAirQuality(this, 1.15);
        }
        this.stepCount += thermalBatches * fluidPerBatch;
        return;
      } catch (err) {
        this.gpuFallbackReason = err && err.message ? err.message : 'WebGL2 warmup error';
        this.engineMode = 'cpu';
        this.hiResField = null;
        this._reseedCpuPopulationsFromMacro();
      }
    }

    const batches = Math.max(1, Math.floor(steps / 2));
    for (let b = 0; b < batches; b++) {
      this._stepLBM();
      this._stepLBM();
      stepHumidity(this, 1.05, false);
      this._stepThermal(0.32);
      stepStratifiedWindAndPlumes(this, 0.34);
      stepAirQuality(this, 1.05);
    }
    this._computeVorticity();
    this.stepCount += batches * 2;
  }

  /**
   * One D2Q9 Smagorinsky-LES Lattice-Boltzmann collision + streaming + bounce-back step.
   */
  _stepLBM() {
    const nx = this.nx;
    const ny = this.ny;
    const n = this.n;
    const f = this.f;
    const fNext = this.fNext;
    const bh = this.buildingHeight;
    const canopy = this.canopyType;
    const { dirX, dirY, uInLat, vInLat, msPerLat } = this.getInletWind();

    // Local temporary array for 9 populations of current cell
    const fLoc = new Float32Array(9);
    const fEq = new Float32Array(9);

    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      for (let x = 0; x < nx; x++) {
        const idx = row + x;

        // Solid buildings: strict zero velocity, no streaming from interior
        if (bh[idx] > 0) {
          this.rho[idx] = 1.0;
          this.uxLat[idx] = 0.0;
          this.uyLat[idx] = 0.0;
          this.uPhys[idx] = 0.0;
          this.vPhys[idx] = 0.0;
          this.speed[idx] = 0.0;
          continue;
        }

        // Gather populations and macroscopic density & momentum
        let r = 0;
        let mx = 0;
        let my = 0;
        for (let k = 0; k < 9; k++) {
          let fk = f[k * n + idx];
          if (!Number.isFinite(fk) || fk < 0) fk = W[k];
          fLoc[k] = fk;
          r += fk;
          mx += EX[k] * fk;
          my += EY[k] * fk;
        }

        // Clamp density & velocity for unconditional numerical stability
        r = clamp(r, 0.78, 1.25);
        let ux = mx / r;
        let uy = my / r;

        const uMag = Math.sqrt(ux * ux + uy * uy);
        if (uMag > MAX_U_LAT) {
          const scale = MAX_U_LAT / uMag;
          ux *= scale;
          uy *= scale;
        }

        // Permeable porous canopy drag (trees & shade sails)
        const cType = canopy[idx];
        let uEqX = ux;
        let uEqY = uy;
        if (cType !== CANOPY.NONE) {
          const drag = CANOPY_PROPS[cType].windDrag;
          const keep = 1.0 - drag;
          uEqX *= keep;
          uEqY *= keep;
        }

        const u2 = uEqX * uEqX + uEqY * uEqY;

        // Compute equilibrium populations and non-equilibrium stress tensor Pi^(1)
        let pxx = 0;
        let pxy = 0;
        let pyy = 0;
        for (let k = 0; k < 9; k++) {
          const eu = EX[k] * uEqX + EY[k] * uEqY;
          const eq = W[k] * r * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
          fEq[k] = eq;
          const fNeq = fLoc[k] - eq;
          pxx += EX[k] * EX[k] * fNeq;
          pxy += EX[k] * EY[k] * fNeq;
          pyy += EY[k] * EY[k] * fNeq;
        }

        // Smagorinsky LES subgrid eddy viscosity (prevents corner blowup, keeps crisp eddies)
        const qMag = Math.sqrt(2.0 * (pxx * pxx + 2.0 * pxy * pxy + pyy * pyy));
        const tauEff = 0.5 * (TAU_0 + Math.sqrt(TAU_0 * TAU_0 + 18.0 * Math.SQRT2 * SMAG_CS * SMAG_CS * qMag / r));
        const omega = 1.0 / clamp(tauEff, TAU_0, 2.5);

        // Store macroscopic quantities
        this.rho[idx] = r;
        this.uxLat[idx] = uEqX;
        this.uyLat[idx] = uEqY;
        const up = uEqX * msPerLat;
        const vp = uEqY * msPerLat;
        this.uPhys[idx] = up;
        this.vPhys[idx] = vp;
        this.speed[idx] = Math.sqrt(up * up + vp * vp);

        // Collision + Streaming with Half-Way Bounce-Back on solid obstacles
        for (let k = 0; k < 9; k++) {
          const fPost = fLoc[k] - omega * (fLoc[k] - fEq[k]);
          const tx = x + EX[k];
          const ty = y + EY[k];

          if (tx >= 0 && tx < nx && ty >= 0 && ty < ny) {
            const tIdx = ty * nx + tx;
            if (bh[tIdx] > 0) {
              // No-slip bounce-back off solid building facade
              fNext[OPP[k] * n + idx] = fPost;
            } else {
              fNext[k * n + tIdx] = fPost;
            }
          }
        }
      }
    }

    // Apply open inflow / convective outflow perimeter boundaries for arbitrary 360° compass wind
    const uIn2 = uInLat * uInLat + vInLat * vInLat;
    const setInlet = (idx) => {
      if (bh[idx] > 0) return;
      for (let k = 0; k < 9; k++) {
        const eu = EX[k] * uInLat + EY[k] * vInLat;
        fNext[k * n + idx] = W[k] * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * uIn2);
      }
    };
    const setOutlet = (idx, intIdx) => {
      if (bh[idx] > 0) return;
      if (bh[intIdx] > 0) {
        setInlet(idx);
        return;
      }
      // Zero-gradient convective outflow with gentle density anchor toward rho = 1.0
      let rInt = 0;
      let mxInt = 0;
      let myInt = 0;
      for (let k = 0; k < 9; k++) {
        const val = fNext[k * n + intIdx];
        rInt += val;
        mxInt += EX[k] * val;
        myInt += EY[k] * val;
      }
      rInt = clamp(rInt, 0.85, 1.15);
      const ux = clamp(mxInt / rInt, -MAX_U_LAT, MAX_U_LAT);
      const uy = clamp(myInt / rInt, -MAX_U_LAT, MAX_U_LAT);
      const u2 = ux * ux + uy * uy;
      const rTarget = 0.88 * rInt + 0.12 * 1.0;
      for (let k = 0; k < 9; k++) {
        const eu = EX[k] * ux + EY[k] * uy;
        const eq = W[k] * rTarget * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * u2);
        fNext[k * n + idx] = 0.72 * fNext[k * n + intIdx] + 0.28 * eq;
      }
    };

    // Left edge (x = 0, outward normal = (-1, 0)): inflow if dirX > 0
    const leftInflow = dirX > 0.05;
    // Right edge (x = nx - 1, outward normal = (+1, 0)): inflow if dirX < 0
    const rightInflow = dirX < -0.05;
    // Top edge (y = 0, outward normal = (0, -1)): inflow if dirY > 0
    const topInflow = dirY > 0.05;
    // Bottom edge (y = ny - 1, outward normal = (0, +1)): inflow if dirY < 0
    const bottomInflow = dirY < -0.05;

    for (let y = 0; y < ny; y++) {
      const lIdx = y * nx;
      const rIdx = y * nx + (nx - 1);
      if (leftInflow) setInlet(lIdx);
      else setOutlet(lIdx, lIdx + 1);

      if (rightInflow) setInlet(rIdx);
      else setOutlet(rIdx, rIdx - 1);
    }

    for (let x = 0; x < nx; x++) {
      const tIdx = x;
      const bIdx = (ny - 1) * nx + x;
      if (topInflow) setInlet(tIdx);
      else setOutlet(tIdx, tIdx + nx);

      if (bottomInflow) setInlet(bIdx);
      else setOutlet(bIdx, bIdx - nx);
    }

    // Swap distribution buffers
    this.f = fNext;
    this.fNext = f;
  }

  /**
   * Compute fluid vorticity (curl = dv/dx - du/dy in 1/s) using centered differences.
   */
  _computeVorticity() {
    const nx = this.nx;
    const ny = this.ny;
    const bh = this.buildingHeight;
    const u = this.uPhys;
    const v = this.vPhys;
    const vort = this.vorticity;
    const inv2dx = 1.0 / (2.0 * this.cellSizeM);

    for (let y = 1; y < ny - 1; y++) {
      const row = y * nx;
      for (let x = 1; x < nx - 1; x++) {
        const idx = row + x;
        if (bh[idx] > 0) {
          vort[idx] = 0;
          continue;
        }
        const dvdx = (v[idx + 1] - v[idx - 1]) * inv2dx;
        const dudy = (u[idx + nx] - u[idx - nx]) * inv2dx;
        vort[idx] = dvdx - dudy;
      }
    }
  }

  /**
   * Coupled semi-Lagrangian thermal advection-diffusion + surface energy balance + UTCI.
   */
  _stepThermal(relaxRate = 0.22) {
    const nx = this.nx;
    const ny = this.ny;
    const bh = this.buildingHeight;
    const u = this.uPhys;
    const v = this.vPhys;
    const T = this.airTemp;
    const Tnext = this.airTempNext;
    const amb = this.ambientTempC;

    // Effective advection timestep scaled to cell size (semi-Lagrangian is unconditionally stable)
    const dtAdv = 0.65; // seconds per thermal step -> moves ~1 cell at 6 m/s
    const invCell = 1.0 / this.cellSizeM;
    const diffAlpha = 0.10;
    const solarScale = clamp(this.solarPos.ghi / 920.0, 0, 1.15);

    // 1. Semi-Lagrangian advection + diffusion + sensible/evaporative sources
    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      for (let x = 0; x < nx; x++) {
        const idx = row + x;

        if (bh[idx] > 0) {
          // Building rooftop local air temperature (influenced by green vs bitumen roof)
          const rProps = ROOF_PROPS[this.roofType[idx]] || ROOF_PROPS[ROOF.STANDARD];
          const roofTarget = amb + rProps.plumeHeatC * (0.25 + 0.85 * solarScale) / (1.0 + 0.08 * this.windSpeedMs);
          Tnext[idx] = T[idx] + 0.18 * (roofTarget - T[idx]);
          continue;
        }

        // Back-trace along local wind vector
        const bx = x - u[idx] * dtAdv * invCell;
        const by = y - v[idx] * dtAdv * invCell;

        let tAdv;
        if (bx < 0.0 || bx > nx - 1.0 || by < 0.0 || by > ny - 1.0) {
          // Upwind boundary brings fresh ambient air (drives thermal flushing!)
          tAdv = amb;
        } else {
          const x0 = Math.floor(bx);
          const y0 = Math.floor(by);
          const x1 = Math.min(x0 + 1, nx - 1);
          const y1 = Math.min(y0 + 1, ny - 1);
          const fx = bx - x0;
          const fy = by - y0;

          const i00 = y0 * nx + x0;
          const i10 = y0 * nx + x1;
          const i01 = y1 * nx + x0;
          const i11 = y1 * nx + x1;

          // Adiabatic solid wall handling during interpolation
          const t00 = bh[i00] > 0 ? T[idx] : T[i00];
          const t10 = bh[i10] > 0 ? T[idx] : T[i10];
          const t01 = bh[i01] > 0 ? T[idx] : T[i01];
          const t11 = bh[i11] > 0 ? T[idx] : T[i11];

          tAdv =
            (t00 * (1 - fx) + t10 * fx) * (1 - fy) +
            (t01 * (1 - fx) + t11 * fx) * fy;
        }

        // Laplacian diffusion across open fluid neighbors + gentle rooftop spillover from adjacent buildings
        let sumN = 0;
        let countN = 0;
        let roofSpill = 0;
        let roofCount = 0;

        if (x > 0) {
          const ni = idx - 1;
          if (bh[ni] > 0) { roofSpill += T[ni] - amb; roofCount++; }
          else { sumN += T[ni]; countN++; }
        }
        if (x < nx - 1) {
          const ni = idx + 1;
          if (bh[ni] > 0) { roofSpill += T[ni] - amb; roofCount++; }
          else { sumN += T[ni]; countN++; }
        }
        if (y > 0) {
          const ni = idx - nx;
          if (bh[ni] > 0) { roofSpill += T[ni] - amb; roofCount++; }
          else { sumN += T[ni]; countN++; }
        }
        if (y < ny - 1) {
          const ni = idx + nx;
          if (bh[ni] > 0) { roofSpill += T[ni] - amb; roofCount++; }
          else { sumN += T[ni]; countN++; }
        }

        let tNew = tAdv;
        if (countN > 0) {
          const lap = sumN / countN - T[idx];
          tNew += diffAlpha * lap;
        }

        // Surface-to-air sensible heat exchange (hot asphalt warms canyon air; cool ground cools it)
        const gProps = GROUND_PROPS[this.groundType[idx]] || GROUND_PROPS[GROUND.ASPHALT];
        const cProps = CANOPY_PROPS[this.canopyType[idx]] || CANOPY_PROPS[CANOPY.NONE];
        const dSurfAir = this.surfaceTemp[idx] - tNew;
        // Street air heating scales with surface excess and urban canyon trapping (1 - 0.35*SVF)
        const canyonTrap = 1.0 + 0.35 * (1.0 - this.svf[idx]);
        const sensibleDelta = 0.014 * dSurfAir * canyonTrap;

        // Coupled latent heat cooling from L_v = 2.45 MJ/kg evaporation & stomatal transpiration
        // (wet-bulb depression limited: strong in arid desert air, sharply damped near saturation in humid air)
        const evapTempScale = clamp(tNew / 14.0, 0.08, 1.0);
        const evapStrength = (0.45 + 0.75 * solarScale) * evapTempScale;
        let nonEvapSink = 0.0;
        if (this.groundType[idx] === GROUND.COOL_LIMESTONE) {
          nonEvapSink -= gProps.airSinkC * 0.056 * evapStrength;
        }
        if (this.canopyType[idx] === CANOPY.SHADE_SAIL) {
          nonEvapSink -= cProps.airSinkC * 0.056 * evapStrength;
        }
        const latentSink = (this.latentCoolingRate ? this.latentCoolingRate[idx] : 0.0) + nonEvapSink;

        // Multi-day heatwave thermal-mass canyon heat release (zero outside heat dome)
        const heatDomeCarry = this.thermalStorageC > 0
          ? this.thermalStorageC * 0.008 * (1.0 - 0.35 * this.svf[idx])
          : 0.0;

        // Ambient vertical mixing / entrainment (faster wind + tall-building downwash + buoyancy vent heat faster!)
        const vertEntrain = 0.008 * Math.abs(this.downdraft[idx]) + 0.004 * Math.max(0, this.wVel[idx]);
        const vMix = 0.022 + 0.016 * this.speed[idx] + vertEntrain;
        const vertFlush = vMix * (amb - tNew);

        // Adjacent building rooftop thermal plume spillover (green roofs cool adjacent alleys!)
        const spillDelta = roofCount > 0 ? 0.015 * (roofSpill / roofCount) : 0;

        tNew += sensibleDelta + latentSink + heatDomeCarry + vertFlush + spillDelta;
        const maxAirExcess = this.thermalStorageC > 0 ? 6.4 : 5.8;
        Tnext[idx] = clamp(tNew, amb - 7.5, amb + maxAirExcess);
      }
    }

    // Swap air temp buffers and update local RH(x,y), Dew Point & Wet-Bulb for exact UTCI coupling
    this.airTemp = Tnext;
    this.airTempNext = T;
    syncPsychrometricFields(this);

    // 2. Update surface temperature, Mean Radiant Temperature, and pedestrian UTCI using exact local RH(x,y)
    const n = this.n;
    const cellOpts = {
      airTempC: 0,
      windSpeedMs: 0,
      humidityPct: this.humidityPct,
      solarPos: this.solarPos,
      shadow: 0,
      svf: 1,
      groundType: 0,
      canopyType: 0,
      buildingHeightM: 0,
      roofType: 0,
      thermalStorageC: this.thermalStorageC,
      skyCoolingMul: this.skyCoolingMul,
    };
    const cellOut = { surfaceTempC: 0, mrtC: 0, utciC: 0 };
    const rhArr = this.relHumidity;
    for (let i = 0; i < n; i++) {
      const bH = bh[i];
      cellOpts.airTempC = this.airTemp[i];
      cellOpts.windSpeedMs = bH > 0 ? this.windSpeedMs : (this.speed[i] > 0.25 ? this.speed[i] : 0.25);
      cellOpts.humidityPct = rhArr ? rhArr[i] : this.humidityPct;
      cellOpts.shadow = this.shadow[i];
      cellOpts.svf = this.svf[i];
      cellOpts.groundType = this.groundType[i];
      cellOpts.canopyType = this.canopyType[i];
      cellOpts.buildingHeightM = bH;
      cellOpts.roofType = this.roofType[i];
      computeCellEnergyAndUTCI(cellOpts, cellOut);

      this.surfaceTemp[i] += relaxRate * (cellOut.surfaceTempC - this.surfaceTemp[i]);
      this.mrt[i] = cellOut.mrtC;
      this.utci[i] = cellOut.utciC;
    }
  }

  /**
   * Bilinearly sample velocity (uPhys, vPhys) at fractional grid coordinates (gx, gy)
   * for smooth wind streamline ribbon advection at Pedestrian 1.5m height.
   */
  sampleVelocity(gx, gy) {
    return this.sampleVelocityAtAltitude(gx, gy, 'street');
  }

  /**
   * Bilinearly sample horizontal velocity at a specific stratified vertical slice:
   * 'street' (1.5m), 'mid' (15m), or 'roof' (35m+).
   */
  sampleVelocityAtAltitude(gx, gy, altitude = 'street') {
    const nx = this.nx;
    const ny = this.ny;
    if (gx < 0 || gx >= nx - 1 || gy < 0 || gy >= ny - 1) {
      return { u: 0, v: 0, speed: 0, utci: this.ambientTempC, vort: 0, w: 0, solid: true };
    }
    const spec = ALTITUDE_LAYERS[altitude] || ALTITUDE_LAYERS.street;
    const cutoff = spec.obstacleCutoffM;

    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;

    const i00 = y0 * nx + x0;
    if (this.buildingHeight[i00] > cutoff && fx < 0.5 && fy < 0.5) {
      return { u: 0, v: 0, speed: 0, utci: this.ambientTempC, vort: 0, w: 0, solid: true };
    }
    const i10 = i00 + 1;
    const i01 = i00 + nx;
    const i11 = i01 + 1;

    // Check closest cell for solid obstacle collision at this altitude slice
    const cx = Math.round(gx);
    const cy = Math.round(gy);
    if (this.buildingHeight[cy * nx + cx] > cutoff) {
      return { u: 0, v: 0, speed: 0, utci: this.ambientTempC, vort: 0, w: 0, solid: true };
    }

    const uArr = altitude === 'roof' ? this.uRoof : altitude === 'mid' ? this.uMid : this.uPhys;
    const vArr = altitude === 'roof' ? this.vRoof : altitude === 'mid' ? this.vMid : this.vPhys;

    let u;
    let v;
    let vort;
    const hi = altitude === 'street' && this.isGpuActive() ? this.hiResField : null;
    if (hi && hi.valid) {
      const hx = clamp((gx / nx) * hi.width - 0.5, 0, hi.width - 1.001);
      const hy = clamp((gy / ny) * hi.height - 0.5, 0, hi.height - 1.001);
      const hx0 = Math.floor(hx);
      const hy0 = Math.floor(hy);
      const hfx = hx - hx0;
      const hfy = hy - hy0;
      const hi00 = hy0 * hi.width + hx0;
      const hi10 = hi00 + 1;
      const hi01 = hi00 + hi.width;
      const hi11 = hi01 + 1;

      u =
        (hi.uPhys[hi00] * (1 - hfx) + hi.uPhys[hi10] * hfx) * (1 - hfy) +
        (hi.uPhys[hi01] * (1 - hfx) + hi.uPhys[hi11] * hfx) * hfy;
      v =
        (hi.vPhys[hi00] * (1 - hfx) + hi.vPhys[hi10] * hfx) * (1 - hfy) +
        (hi.vPhys[hi01] * (1 - hfx) + hi.vPhys[hi11] * hfx) * hfy;
      vort =
        (hi.vorticity[hi00] * (1 - hfx) + hi.vorticity[hi10] * hfx) * (1 - hfy) +
        (hi.vorticity[hi01] * (1 - hfx) + hi.vorticity[hi11] * hfx) * hfy;
    } else {
      u =
        (uArr[i00] * (1 - fx) + uArr[i10] * fx) * (1 - fy) +
        (uArr[i01] * (1 - fx) + uArr[i11] * fx) * fy;
      v =
        (vArr[i00] * (1 - fx) + vArr[i10] * fx) * (1 - fy) +
        (vArr[i01] * (1 - fx) + vArr[i11] * fx) * fy;
      vort =
        (this.vorticity[i00] * (1 - fx) + this.vorticity[i10] * fx) * (1 - fy) +
        (this.vorticity[i01] * (1 - fx) + this.vorticity[i11] * fx) * fy;
    }

    const t =
      (this.utci[i00] * (1 - fx) + this.utci[i10] * fx) * (1 - fy) +
      (this.utci[i01] * (1 - fx) + this.utci[i11] * fx) * fy;
    const w =
      (this.wVel[i00] * (1 - fx) + this.wVel[i10] * fx) * (1 - fy) +
      (this.wVel[i01] * (1 - fx) + this.wVel[i11] * fx) * fy;

    return { u, v, speed: Math.hypot(u, v), utci: t, vort, w, solid: false };
  }

  /**
   * Sample continuous 3D velocity (u, v, w) at world position (gx, gy, zMeters)
   * by interpolating horizontally across the grid and vertically across the 3 stratified ABL layers.
   * Used by 3D volumetric thermal plume filaments so rising heat wisps bend downwind with upper shear.
   */
  sampleVelocity3D(gx, gy, zMeters) {
    const nx = this.nx;
    const ny = this.ny;
    if (gx < 0 || gx >= nx - 1 || gy < 0 || gy >= ny - 1) {
      return { u: 0, v: 0, w: 0, speed: 0, solid: true };
    }
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const i00 = y0 * nx + x0;
    const i10 = i00 + 1;
    const i01 = i00 + nx;
    const i11 = i01 + 1;

    const cx = clamp(Math.round(gx), 0, nx - 1);
    const cy = clamp(Math.round(gy), 0, ny - 1);
    const cellH = this.buildingHeight[cy * nx + cx];
    if (cellH > 0 && zMeters < cellH - 0.5) {
      return { u: 0, v: 0, w: 0, speed: 0, solid: true };
    }

    const bilerp = (arr) =>
      (arr[i00] * (1 - fx) + arr[i10] * fx) * (1 - fy) +
      (arr[i01] * (1 - fx) + arr[i11] * fx) * fy;

    let u;
    let v;
    if (zMeters <= 15.0) {
      const t = clamp((zMeters - 1.5) / (15.0 - 1.5), 0, 1);
      const u0 = bilerp(this.uPhys);
      const v0 = bilerp(this.vPhys);
      const u1 = bilerp(this.uMid);
      const v1 = bilerp(this.vMid);
      u = u0 + (u1 - u0) * t;
      v = v0 + (v1 - v0) * t;
    } else if (zMeters <= 35.0) {
      const t = clamp((zMeters - 15.0) / (35.0 - 15.0), 0, 1);
      const u1 = bilerp(this.uMid);
      const v1 = bilerp(this.vMid);
      const u2 = bilerp(this.uRoof);
      const v2 = bilerp(this.vRoof);
      u = u1 + (u2 - u1) * t;
      v = v1 + (v2 - v1) * t;
    } else {
      // Above 35m: gentle logarithmic continuation of rooftop shear layer
      const extraShear = 1.0 + 0.08 * Math.log(1.0 + (zMeters - 35.0) / 18.0);
      u = bilerp(this.uRoof) * extraShear;
      v = bilerp(this.vRoof) * extraShear;
    }

    // Vertical velocity decays smoothly at high altitude above the urban canopy
    const altDecay = zMeters > 26.0 ? clamp(1.0 - (zMeters - 26.0) / 52.0, 0.22, 1.0) : 1.0;
    const w = bilerp(this.wVel) * altDecay;
    return { u, v, w, speed: Math.hypot(u, v), solid: false };
  }

  /**
   * Compute city-wide street-level & stratified 2.5D microclimate KPIs.
   */
  computeStats() {
    const n = this.n;
    const bh = this.buildingHeight;
    let streetCount = 0;
    let midOpenCount = 0;
    let roofOpenCount = 0;
    let bldCount = 0;
    let sumUtci = 0;
    let maxUtci = -Infinity;
    let minUtci = Infinity;
    let sumAir = 0;
    let sumSpeed = 0;
    let sumSpeedMid = 0;
    let sumSpeedRoof = 0;
    let maxSpeed = 0;
    let sumVortAbs = 0;
    let canopyAndCool = 0;
    let greenRoofCount = 0;
    let shadedCount = 0;

    let sumUpdraft = 0;
    let updraftCount = 0;
    let maxUpdraft = -Infinity;
    let minDowndraft = Infinity;

    for (let i = 0; i < n; i++) {
      const h = bh[i];
      const w = this.wVel[i];
      if (w > maxUpdraft) maxUpdraft = w;
      if (w < minDowndraft) minDowndraft = w;
      if (w > 0.05) {
        sumUpdraft += w;
        updraftCount++;
      }

      if (h <= ALTITUDE_LAYERS.mid.obstacleCutoffM) {
        midOpenCount++;
        sumSpeedMid += this.speedMid[i];
      }
      if (h <= ALTITUDE_LAYERS.roof.obstacleCutoffM) {
        roofOpenCount++;
        sumSpeedRoof += this.speedRoof[i];
      }

      if (h > 0) {
        bldCount++;
        if (this.roofType[i] === ROOF.GREEN_ROOF) greenRoofCount++;
        continue;
      }
      streetCount++;
      const u = this.utci[i];
      sumUtci += u;
      if (u > maxUtci) maxUtci = u;
      if (u < minUtci) minUtci = u;
      sumAir += this.airTemp[i];

      const sp = this.speed[i];
      sumSpeed += sp;
      if (sp > maxSpeed) maxSpeed = sp;
      sumVortAbs += Math.abs(this.vorticity[i]);

      if (this.shadow[i] > 0.5) shadedCount++;
      if (
        this.canopyType[i] !== CANOPY.NONE ||
        this.groundType[i] === GROUND.WATER_PLAZA ||
        this.groundType[i] === GROUND.GRASS_PARK
      ) {
        canopyAndCool++;
      }
    }

    const denom = Math.max(streetCount, 1);
    const meanUtci = sumUtci / denom;
    const meanAirTemp = sumAir / denom;
    const meanWindSpeed = sumSpeed / denom;
    const meanWindMid = sumSpeedMid / Math.max(midOpenCount, 1);
    const meanWindRoof = sumSpeedRoof / Math.max(roofOpenCount, 1);
    const canopyCoverPct = ((canopyAndCool + greenRoofCount * 0.65) / n) * 100;
    const shadedPct = (shadedCount / denom) * 100;
    const ventRatio = this.windSpeedMs > 0.05 ? meanWindSpeed / this.windSpeedMs : 0;
    const ventilationIndex = clamp(ventRatio * 100, 0, 140);

    const aqStats = computeAirQualityStats(this);
    const humStats = computeHumidityStats(this);

    return {
      streetCount,
      bldCount,
      meanUtci,
      maxUtci: streetCount > 0 ? maxUtci : this.ambientTempC,
      minUtci: streetCount > 0 ? minUtci : this.ambientTempC,
      meanAirTemp,
      meanWindSpeed,
      meanWindStreet: meanWindSpeed,
      meanWindMid,
      meanWindRoof,
      maxWindSpeed: maxSpeed,
      venturiRatio: this.windSpeedMs > 0.05 ? maxSpeed / this.windSpeedMs : 0,
      meanAbsVorticity: sumVortAbs / denom,
      canopyCoverPct,
      shadedPct,
      greenRoofPct: bldCount > 0 ? (greenRoofCount / bldCount) * 100 : 0,
      ventilationIndex,
      meanUpdraft: updraftCount > 0 ? sumUpdraft / updraftCount : 0,
      maxUpdraft: Number.isFinite(maxUpdraft) ? maxUpdraft : 0,
      minDowndraft: Number.isFinite(minDowndraft) ? minDowndraft : 0,
      windProfile: this.windProfile,
      ...aqStats,
      ...humStats,
    };
  }

  /**
   * Paint an Urban Sculptor brush at grid coordinate (cx, cy) with given radius.
   * Returns true if any cell changed.
   */
  applyBrush(brushId, cx, cy, radius = 1) {
    const nx = this.nx;
    const ny = this.ny;
    let changed = false;

    const rSq = (radius + 0.35) * (radius + 0.35);
    const minX = Math.max(1, Math.floor(cx - radius));
    const maxX = Math.min(nx - 2, Math.ceil(cx + radius));
    const minY = Math.max(1, Math.floor(cy - radius));
    const maxY = Math.min(ny - 2, Math.ceil(cy + radius));

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > rSq) continue;
        const idx = y * nx + x;

        if (brushId === 'tree') {
          if (this.buildingHeight[idx] <= 0) {
            if (this.canopyType[idx] !== CANOPY.OAK_TREE) {
              this.canopyType[idx] = CANOPY.OAK_TREE;
              if (this.groundType[idx] === GROUND.ASPHALT) {
                this.groundType[idx] = GROUND.GRASS_PARK;
              }
              changed = true;
            }
          }
        } else if (brushId === 'green_roof') {
          if (this.buildingHeight[idx] > 0 && this.roofType[idx] !== ROOF.GREEN_ROOF) {
            this.roofType[idx] = ROOF.GREEN_ROOF;
            changed = true;
          }
        } else if (brushId === 'limestone') {
          if (this.buildingHeight[idx] <= 0 && this.groundType[idx] !== GROUND.COOL_LIMESTONE) {
            this.groundType[idx] = GROUND.COOL_LIMESTONE;
            changed = true;
          }
        } else if (brushId === 'water') {
          if (this.buildingHeight[idx] <= 0) {
            if (this.groundType[idx] !== GROUND.WATER_PLAZA || this.canopyType[idx] !== CANOPY.NONE) {
              this.groundType[idx] = GROUND.WATER_PLAZA;
              this.canopyType[idx] = CANOPY.NONE;
              changed = true;
            }
          }
        } else if (brushId === 'shade_sail') {
          if (this.buildingHeight[idx] <= 0 && this.canopyType[idx] !== CANOPY.SHADE_SAIL) {
            this.canopyType[idx] = CANOPY.SHADE_SAIL;
            changed = true;
          }
        } else if (brushId === 'tower') {
          const cur = this.buildingHeight[idx];
          const nextH = cur <= 0 ? 28 : Math.min(140, cur + 14);
          if (nextH !== cur) {
            this.buildingHeight[idx] = nextH;
            this.canopyType[idx] = CANOPY.NONE;
            changed = true;
          }
        } else if (brushId === 'demolish') {
          if (
            this.buildingHeight[idx] > 0 ||
            this.canopyType[idx] !== CANOPY.NONE ||
            this.groundType[idx] !== GROUND.ASPHALT
          ) {
            this.buildingHeight[idx] = 0;
            this.roofType[idx] = ROOF.STANDARD;
            this.canopyType[idx] = CANOPY.NONE;
            this.groundType[idx] = GROUND.ASPHALT;
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.markGeometryDirty();
    }
    return changed;
  }
}
