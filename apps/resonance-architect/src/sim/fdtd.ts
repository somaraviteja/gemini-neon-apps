import {
  RoomConfig,
  getActiveSources,
  getFanHalfWidths,
  getHalfWidthAtZ,
  getTreatmentGeometrySpec,
  getTreatments,
} from './geometry';
import { MATERIALS, SPEED_OF_SOUND } from './materials';

export type FdtdWaveformType = 'gaussian' | 'sine' | 'ricker';

export interface FdtdSourcePoint {
  x: number;
  z: number;
  gain?: number;
}

export interface FdtdExcitationOptions {
  waveform: FdtdWaveformType;
  /** Center / harmonic frequency in Hz (used by 'sine' and 'ricker') */
  freqHz?: number;
  /** World-space source coordinates */
  sources?: FdtdSourcePoint[];
  /** Base drive amplitude (default 1.0) */
  amplitude?: number;
}

export interface FdtdProbeSnapshot {
  sampleRateHz: number;
  dtSec: number;
  /** Chronological time-domain probe pressure p(t) at listener position */
  waveform: Float32Array;
  /** Frequency axis bins in Hz */
  freqsHz: Float32Array;
  /** Linear FFT magnitudes */
  magnitudes: Float32Array;
  /** Relative FFT magnitudes in dB [-54, 0] */
  magnitudesDb: Float32Array;
  /** Dominant spectral peak frequency (Hz) via parabolic sub-bin interpolation */
  peakFreqHz: number;
  /** Peak linear FFT magnitude */
  peakMagnitude: number;
  /** RMS probe pressure across window */
  rmsPressure: number;
  /** Active excitation waveform type */
  waveformType: FdtdWaveformType;
  /** Clamped effective excitation frequency (Hz) */
  excitationFreqHz: number;
  /** True when the baffle intersects the direct 2D path from primary source to probe */
  probeInBaffleShadow: boolean;
}

export interface FdtdSolverOptions {
  /** Maximum grid cells along the room's longest horizontal axis (default 96) */
  maxGridDim?: number;
  /** 2D CFL Courant number lambda = c * dt / dx; must satisfy lambda <= 1/sqrt(2) (~0.7071). Default 0.64. */
  courant?: number;
  /** Optional override for pure absorbing (anechoic) outer boundaries (useful for free-field tests) */
  openBoundaries?: boolean;
}

export interface FdtdBaffleFootprint {
  enabled: boolean;
  cx: number;
  cz: number;
  halfWidth: number;
  angleRad: number;
  /** Thickness of rasterized baffle in meters */
  thicknessM: number;
}

const PROBE_FFT_SIZE = 512;

/**
 * In-place zero-dependency Cooley-Tukey Radix-2 FFT (length N must be a power of 2).
 */
export function computeRadix2Fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wStepR = Math.cos(ang);
    const wStepI = Math.sin(ang);

    for (let i = 0; i < n; i += len) {
      let wR = 1;
      let wI = 0;
      for (let j = 0; j < halfLen; j++) {
        const uIdx = i + j;
        const vIdx = uIdx + halfLen;
        const uR = re[uIdx];
        const uI = im[uIdx];
        const vR = re[vIdx] * wR - im[vIdx] * wI;
        const vI = re[vIdx] * wI + im[vIdx] * wR;
        re[uIdx] = uR + vR;
        im[uIdx] = uI + vI;
        re[vIdx] = uR - vR;
        im[vIdx] = uI - vI;
        const nextWR = wR * wStepR - wI * wStepI;
        wI = wR * wStepI + wI * wStepR;
        wR = nextWR;
      }
    }
  }
}

/**
 * M19 & M25: Real-Time 2D Finite-Difference Time-Domain (FDTD) Acoustic Wave Equation Solver.
 *
 * Solves the damped 2D scalar acoustic wave equation on an isotropic Cartesian grid:
 *   ∂²p/∂t² + 2σ ∂p/∂t = c² (∂²p/∂x² + ∂²p/∂z²)
 * using an explicit CFL-stable central-difference leapfrog scheme (λ = c·Δt/Δx < 1/√2)
 * with material-weighted 1st-order Mur/Neumann boundary conditions, solid interior acoustic
 * baffle rasterization, selectable source waveforms (Gaussian Impulse, Eigenmode Sine, Ricker Wavelet),
 * and a virtual probe microphone at the Listener position computing a live Radix-2 FFT spectrum.
 */
export class Fdtd2DSolver {
  public readonly nx: number;
  public readonly nz: number;
  public readonly dx: number;
  public readonly dt: number;
  public readonly courant: number;
  public readonly width: number;
  public readonly length: number;
  public readonly baffleFootprint: FdtdBaffleFootprint;

  /** Current acoustic pressure field p^n (length nx * nz, row-major [iz * nx + ix]) */
  public pCurr: Float32Array;
  /** Previous acoustic pressure field p^{n-1} */
  private pPrev: Float32Array;
  /** Next acoustic pressure field p^{n+1} */
  private pNext: Float32Array;
  /** Solid obstacle mask: 0 = fluid air, 1 = interior acoustic baffle, 2 = exterior outside fan wall */
  public readonly solid: Uint8Array;
  /** Per-cell dimensionless viscous/absorption damping coefficient (sigma * dt >= 0) */
  private readonly damping: Float32Array;

  private readonly reflectLeft: number;
  private readonly reflectRight: number;
  private readonly reflectFront: number;
  private readonly reflectBack: number;

  private stepCount = 0;
  private elapsedSimSec = 0;

  // M25: Multi-frequency source excitation state
  private waveformType: FdtdWaveformType = 'gaussian';
  private excitationFreqHz = 120;
  private excitationAmp = 1.0;
  private excitationAmpScale = 1.0;
  private excitationActive = false;
  private excitationElapsedSec = 0;
  private excitationSources: FdtdSourcePoint[] = [];
  private sourceKernelCells: Array<{ idx: number; weight: number }> = [];

  // M25: Virtual probe microphone ring buffer & FFT scratch arrays
  private probeX = 0;
  private probeZ = 0;
  private readonly probeRing = new Float32Array(PROBE_FFT_SIZE);
  private probeWriteIdx = 0;
  private probeFilledCount = 0;
  private readonly fftRe = new Float64Array(PROBE_FFT_SIZE);
  private readonly fftIm = new Float64Array(PROBE_FFT_SIZE);
  private readonly hannWindow = new Float64Array(PROBE_FFT_SIZE);

  constructor(config: RoomConfig, options: FdtdSolverOptions = {}) {
    const { hwBack, deltaHW } = getFanHalfWidths(config);
    this.width = Math.max(2, deltaHW > 1e-4 ? hwBack * 2 : config.width);
    this.length = Math.max(2, config.length);

    const maxDim = Math.max(24, Math.min(160, Math.round(options.maxGridDim ?? 96)));
    const longest = Math.max(this.width, this.length);
    this.dx = longest / (maxDim - 1);
    this.nx = Math.max(24, Math.round(this.width / this.dx) + 1);
    this.nz = Math.max(24, Math.round(this.length / this.dx) + 1);

    // Strictly enforce 2D CFL stability limit: lambda <= 1 / sqrt(2) ≈ 0.7071
    const cflLimit = Math.SQRT1_2 * 0.985;
    this.courant = Math.max(0.1, Math.min(cflLimit, options.courant ?? 0.64));
    this.dt = (this.courant * this.dx) / SPEED_OF_SOUND;

    const total = this.nx * this.nz;
    this.pCurr = new Float32Array(total);
    this.pPrev = new Float32Array(total);
    this.pNext = new Float32Array(total);
    this.solid = new Uint8Array(total);
    this.damping = new Float32Array(total);

    for (let i = 0; i < PROBE_FFT_SIZE; i++) {
      this.hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (PROBE_FFT_SIZE - 1)));
    }

    // Subtle interior atmospheric viscous damping so reverberant energy decays monotonically
    const baseAirDamping = options.openBoundaries ? 0.0002 : 0.0014;
    this.damping.fill(baseAirDamping);

    // Compute physically grounded low-mid wall pressure reflectivity R = sqrt(1 - alpha_lowmid)
    const wallReflectivity = (matId: keyof typeof MATERIALS): number => {
      if (options.openBoundaries) return 0.0;
      const a = MATERIALS[matId].absorption;
      // 250 Hz & 500 Hz average where 2D wave diffraction & room modes dominate
      const alpha = 0.5 * (a[1] + a[2]);
      return Math.max(0.15, Math.min(0.975, Math.sqrt(Math.max(0.02, 1 - alpha))));
    };

    this.reflectLeft = wallReflectivity(config.materials.left);
    this.reflectRight = wallReflectivity(config.materials.right);
    this.reflectFront = wallReflectivity(config.materials.front);
    this.reflectBack = wallReflectivity(config.materials.back);

    // M24: Rasterize Fan-Shaped Hall tapered side walls as reflective exterior mask (solid = 2)
    if (!options.openBoundaries && deltaHW > 1e-4) {
      const sideAlpha =
        0.25 *
        (MATERIALS[config.materials.left].absorption[1] +
          MATERIALS[config.materials.left].absorption[2] +
          MATERIALS[config.materials.right].absorption[1] +
          MATERIALS[config.materials.right].absorption[2]);
      const sideEdgeLoss = 0.006 + sideAlpha * 0.065;
      for (let j = 1; j < this.nz - 1; j++) {
        const wz = this.gridZToWorld(j);
        const allowedHw = getHalfWidthAtZ(config, wz);
        for (let i = 1; i < this.nx - 1; i++) {
          const wx = this.gridXToWorld(i);
          const absX = Math.abs(wx);
          if (absX > allowedHw) {
            this.solid[j * this.nx + i] = 2;
          } else if (absX > allowedHw - this.dx * 1.25) {
            this.damping[j * this.nx + i] += sideEdgeLoss;
          }
        }
      }
    }

    // Rasterize optional M13 Corner Bass Traps as porous low-frequency absorbing corner zones
    const treatments = getTreatments(config);
    if (!options.openBoundaries && treatments.cornerBassTraps) {
      const spec = getTreatmentGeometrySpec(config);
      const leg = spec.bassTraps.legWidth;
      const hl = this.length * 0.5;
      for (let j = 1; j < this.nz - 1; j++) {
        const wz = this.gridZToWorld(j);
        const dzCorner = hl - Math.abs(wz);
        if (dzCorner > leg) continue;
        const hwLocal = getHalfWidthAtZ(config, wz);
        for (let i = 1; i < this.nx - 1; i++) {
          const idx = j * this.nx + i;
          if (this.solid[idx]) continue;
          const wx = this.gridXToWorld(i);
          const dxCorner = hwLocal - Math.abs(wx);
          if (dxCorner + dzCorner <= leg) {
            this.damping[idx] += 0.085;
          }
        }
      }
    }

    // Rasterize interior movable, rotatable solid acoustic baffle obstacle
    if (config.baffle.enabled) {
      const hl = this.length * 0.5;
      const cz = Math.max(-hl + 0.6, Math.min(hl - 0.6, config.baffle.zNorm * this.length));
      const localHw = getHalfWidthAtZ(config, cz);
      const localW = localHw * 2;
      const bw = Math.max(0.8, Math.min(localW * 0.72, config.width * config.baffle.widthFrac));
      const cx = Math.max(-localHw + 0.6, Math.min(localHw - 0.6, config.baffle.xNorm * localW));
      const angleRad = (config.baffle.angleDeg * Math.PI) / 180;
      const halfWidth = bw * 0.5;
      // Ensure at least ~1.15 cells half-thickness so rotated baffles have zero diagonal leakage
      const halfThick = Math.max(0.14, this.dx * 1.15);

      this.baffleFootprint = {
        enabled: true,
        cx,
        cz,
        halfWidth,
        angleRad,
        thicknessM: halfThick * 2,
      };

      const cosA = Math.cos(angleRad);
      const sinA = Math.sin(angleRad);
      const baffleMat = MATERIALS[config.baffle.material];
      const baffleAlpha = 0.5 * (baffleMat.absorption[1] + baffleMat.absorption[2]);
      const baffleEdgeLoss = 0.012 + baffleAlpha * 0.095;

      for (let j = 1; j < this.nz - 1; j++) {
        const wz = this.gridZToWorld(j);
        for (let i = 1; i < this.nx - 1; i++) {
          const idx = j * this.nx + i;
          if (this.solid[idx] === 2) continue;
          const wx = this.gridXToWorld(i);
          const relX = wx - cx;
          const relZ = wz - cz;
          // Project into baffle local frame: u along width, v along normal
          const u = relX * cosA + relZ * sinA;
          const v = -relX * sinA + relZ * cosA;
          if (Math.abs(u) <= halfWidth && Math.abs(v) <= halfThick) {
            this.solid[idx] = 1;
          } else if (
            Math.abs(u) <= halfWidth + this.dx * 1.1 &&
            Math.abs(v) <= halfThick + this.dx * 1.25
          ) {
            // Porous absorption damping along baffle boundary skin
            this.damping[idx] += baffleEdgeLoss;
          }
        }
      }
    } else {
      this.baffleFootprint = {
        enabled: false,
        cx: 0,
        cz: 0,
        halfWidth: 0,
        angleRad: 0,
        thicknessM: 0,
      };
    }

    // Initialize probe microphone at listener position and default excitation sources
    this.probeX = config.listener.x;
    this.probeZ = config.listener.z;
    const active = getActiveSources(config);
    this.setExcitation({
      waveform: 'gaussian',
      freqHz: 120,
      sources: active.map((s) => ({ x: s.position.x, z: s.position.z, gain: s.gain })),
      amplitude: 1.0,
    });
  }

  public gridXToWorld(ix: number): number {
    return -this.width * 0.5 + (ix / (this.nx - 1)) * this.width;
  }

  public gridZToWorld(iz: number): number {
    return -this.length * 0.5 + (iz / (this.nz - 1)) * this.length;
  }

  public worldToGridX(wx: number): number {
    return ((wx + this.width * 0.5) / this.width) * (this.nx - 1);
  }

  public worldToGridZ(wz: number): number {
    return ((wz + this.length * 0.5) / this.length) * (this.nz - 1);
  }

  /** Maximum dispersion-safe excitation frequency (Hz) supported cleanly by this FDTD grid */
  public getMaxSafeFrequencyHz(): number {
    return Math.max(80, Math.floor(0.16 / this.dt));
  }

  public getWaveformType(): FdtdWaveformType {
    return this.waveformType;
  }

  public getExcitationFreqHz(): number {
    return this.excitationFreqHz;
  }

  public isExcitationActive(): boolean {
    return this.excitationActive;
  }

  public setProbePosition(worldX: number, worldZ: number): void {
    this.probeX = worldX;
    this.probeZ = worldZ;
  }

  public reset(): void {
    this.pCurr.fill(0);
    this.pPrev.fill(0);
    this.pNext.fill(0);
    this.probeRing.fill(0);
    this.probeWriteIdx = 0;
    this.probeFilledCount = 0;
    this.stepCount = 0;
    this.elapsedSimSec = 0;
    this.excitationElapsedSec = 0;
    this.excitationActive = this.waveformType === 'sine';
  }

  /**
   * M25: Configure the active excitation waveform ('gaussian' | 'sine' | 'ricker'),
   * center/harmonic frequency (Hz), and spatial source positions.
   */
  public setExcitation(options: FdtdExcitationOptions): void {
    this.waveformType = options.waveform;
    const maxSafe = this.getMaxSafeFrequencyHz();
    if (typeof options.freqHz === 'number' && Number.isFinite(options.freqHz)) {
      this.excitationFreqHz = Math.max(18, Math.min(maxSafe, options.freqHz));
    } else {
      this.excitationFreqHz = Math.max(18, Math.min(maxSafe, this.excitationFreqHz));
    }
    if (typeof options.amplitude === 'number' && Number.isFinite(options.amplitude)) {
      this.excitationAmp = Math.max(0.1, Math.min(4.0, options.amplitude));
    }
    if (options.sources && options.sources.length > 0) {
      this.excitationSources = options.sources.map((s) => ({
        x: s.x,
        z: s.z,
        gain: s.gain ?? 1.0,
      }));
    }

    // Precompute smooth spatial Gaussian soft-source stencil cells for fast per-step injection
    this.sourceKernelCells = [];
    const sigma = 1.65;
    const invTwoSigmaSq = 1 / (2 * sigma * sigma);
    const rad = Math.ceil(sigma * 2.6);

    for (const src of this.excitationSources) {
      const gx = this.worldToGridX(src.x);
      const gz = this.worldToGridZ(src.z);
      const gain = src.gain ?? 1.0;
      const i0 = Math.max(1, Math.floor(gx) - rad);
      const i1 = Math.min(this.nx - 2, Math.ceil(gx) + rad);
      const j0 = Math.max(1, Math.floor(gz) - rad);
      const j1 = Math.min(this.nz - 2, Math.ceil(gz) + rad);

      for (let j = j0; j <= j1; j++) {
        const dz = j - gz;
        const rowOff = j * this.nx;
        for (let i = i0; i <= i1; i++) {
          const idx = rowOff + i;
          if (this.solid[idx]) continue;
          const dx = i - gx;
          const w = gain * Math.exp(-(dx * dx + dz * dz) * invTwoSigmaSq);
          if (w > 0.02) {
            this.sourceKernelCells.push({ idx, weight: w });
          }
        }
      }
    }
  }

  /**
   * M25: Fire or restart the configured excitation waveform ('gaussian', 'sine', or 'ricker').
   */
  public triggerExcitation(amplitudeScale = 1.0, sourceIndex?: number): void {
    this.excitationAmpScale = Math.max(0.25, Math.min(2.5, amplitudeScale));
    this.excitationElapsedSec = 0;

    if (this.waveformType === 'gaussian') {
      this.excitationActive = false;
      const srcs = this.excitationSources;
      const amp = this.excitationAmp * this.excitationAmpScale;
      if (typeof sourceIndex === 'number' && srcs.length > 0) {
        const s = srcs[sourceIndex % srcs.length];
        this.injectPulse(s.x, s.z, amp * (s.gain ?? 1.0), 2.0);
      } else {
        for (const s of srcs) {
          this.injectPulse(s.x, s.z, amp * (s.gain ?? 1.0), 2.0);
        }
      }
      return;
    }

    // For 'sine' and 'ricker', activate continuous / time-envelope soft-source driving in step()
    this.excitationActive = true;
  }

  /**
   * Inject a smooth isotropic Gaussian acoustic pressure pulse at world coordinates (worldX, worldZ).
   * Zero initial velocity (pCurr == pPrev) launches a clean radial wavefront expanding at speed c.
   */
  public injectPulse(
    worldX: number,
    worldZ: number,
    amplitude = 1.0,
    radiusCells = 2.0
  ): void {
    const gx = this.worldToGridX(worldX);
    const gz = this.worldToGridZ(worldZ);
    const sigma = Math.max(1.0, radiusCells);
    const invTwoSigmaSq = 1 / (2 * sigma * sigma);
    const rad = Math.ceil(sigma * 3.0);

    const i0 = Math.max(1, Math.floor(gx) - rad);
    const i1 = Math.min(this.nx - 2, Math.ceil(gx) + rad);
    const j0 = Math.max(1, Math.floor(gz) - rad);
    const j1 = Math.min(this.nz - 2, Math.ceil(gz) + rad);

    for (let j = j0; j <= j1; j++) {
      const dz = j - gz;
      const dz2 = dz * dz;
      const rowOff = j * this.nx;
      for (let i = i0; i <= i1; i++) {
        const idx = rowOff + i;
        if (this.solid[idx]) continue;
        const dx = i - gx;
        const g = amplitude * Math.exp(-(dx * dx + dz2) * invTwoSigmaSq);
        this.pCurr[idx] += g;
        this.pPrev[idx] += g;
      }
    }
  }

  /**
   * Advance the 2D wave equation by `numSteps` explicit CFL-stable FDTD time steps,
   * driving any active M25 time-domain waveform (Sine / Ricker) and recording the virtual probe mic.
   */
  public step(numSteps = 1): void {
    const nx = this.nx;
    const nz = this.nz;
    const lambda = this.courant;
    const lambda2 = lambda * lambda;
    const murCoef = (lambda - 1) / (lambda + 1);
    const solid = this.solid;
    const damping = this.damping;
    const rL = this.reflectLeft;
    const rR = this.reflectRight;
    const rF = this.reflectFront;
    const rB = this.reflectBack;

    for (let s = 0; s < numSteps; s++) {
      const pCurr = this.pCurr;
      const pPrev = this.pPrev;
      const pNext = this.pNext;

      // 1. Interior fluid stencil update with rigid-face Neumann reflection on solid baffle & splayed walls
      for (let j = 1; j < nz - 1; j++) {
        const row = j * nx;
        const rowUp = row - nx;
        const rowDn = row + nx;
        for (let i = 1; i < nx - 1; i++) {
          const idx = row + i;
          if (solid[idx]) {
            pNext[idx] = 0;
            continue;
          }

          const pC = pCurr[idx];
          const pL = solid[idx - 1] ? pC : pCurr[idx - 1];
          const pR = solid[idx + 1] ? pC : pCurr[idx + 1];
          const pU = solid[rowUp + i] ? pC : pCurr[rowUp + i];
          const pD = solid[rowDn + i] ? pC : pCurr[rowDn + i];

          const lap = pL + pR + pU + pD - 4 * pC;
          const d = damping[idx];
          pNext[idx] = (2 * pC - (1 - d) * pPrev[idx] + lambda2 * lap) / (1 + d);
        }
      }

      // 1b. M25: Soft-source waveform injection ('sine' harmonic drive or 'ricker' zero-DC wavelet)
      if (this.excitationActive && this.sourceKernelCells.length > 0) {
        const t = this.excitationElapsedSec;
        const f = this.excitationFreqHz;
        let drive = 0;

        if (this.waveformType === 'sine') {
          const rampSec = Math.max(this.dt * 8, 1.5 / f);
          const env = t < rampSec ? 0.5 * (1 - Math.cos((Math.PI * t) / rampSec)) : 1.0;
          drive =
            this.excitationAmp *
            this.excitationAmpScale *
            env *
            Math.sin(2 * Math.PI * f * t) *
            0.22 *
            lambda2;
        } else if (this.waveformType === 'ricker') {
          const t0 = 1.35 / f;
          const maxDur = 2.85 / f;
          if (t <= maxDur) {
            const u = Math.PI * f * (t - t0);
            const u2 = u * u;
            const wavelet = (1 - 2 * u2) * Math.exp(-u2);
            drive = this.excitationAmp * this.excitationAmpScale * wavelet * 0.42 * lambda2;
          } else {
            this.excitationActive = false;
          }
        }

        if (drive !== 0) {
          const cells = this.sourceKernelCells;
          for (let k = 0; k < cells.length; k++) {
            const c = cells[k];
            pNext[c.idx] += drive * c.weight;
          }
        }
        this.excitationElapsedSec += this.dt;
      }

      // 2. Material-weighted 1st-order Mur Absorbing + Neumann Reflective Outer Boundaries
      const bndDamp = 0.996;
      const lastRow = (nz - 1) * nx;
      const prevRow = (nz - 2) * nx;
      for (let i = 1; i < nx - 1; i++) {
        const innerF = nx + i;
        const murF = pCurr[innerF] + murCoef * (pNext[innerF] - pCurr[i]);
        pNext[i] = solid[innerF] ? 0 : (rF * pNext[innerF] + (1 - rF) * murF) * bndDamp;

        const bndB = lastRow + i;
        const innerB = prevRow + i;
        const murB = pCurr[innerB] + murCoef * (pNext[innerB] - pCurr[bndB]);
        pNext[bndB] = solid[innerB] ? 0 : (rB * pNext[innerB] + (1 - rB) * murB) * bndDamp;
      }

      for (let j = 1; j < nz - 1; j++) {
        const bndL = j * nx;
        const innerL = bndL + 1;
        const murL = pCurr[innerL] + murCoef * (pNext[innerL] - pCurr[bndL]);
        pNext[bndL] = solid[innerL] ? 0 : (rL * pNext[innerL] + (1 - rL) * murL) * bndDamp;

        const bndR = bndL + nx - 1;
        const innerR = bndR - 1;
        const murR = pCurr[innerR] + murCoef * (pNext[innerR] - pCurr[bndR]);
        pNext[bndR] = solid[innerR] ? 0 : (rR * pNext[innerR] + (1 - rR) * murR) * bndDamp;
      }

      // 4 Corners (smooth average of adjacent edges)
      pNext[0] = 0.5 * (pNext[1] + pNext[nx]);
      pNext[nx - 1] = 0.5 * (pNext[nx - 2] + pNext[2 * nx - 1]);
      pNext[lastRow] = 0.5 * (pNext[lastRow + 1] + pNext[prevRow]);
      pNext[lastRow + nx - 1] = 0.5 * (pNext[lastRow + nx - 2] + pNext[prevRow + nx - 1]);

      // 3. Rotate pressure buffers cleanly with zero allocations
      this.pPrev = pCurr;
      this.pCurr = pNext;
      this.pNext = pPrev;

      this.stepCount++;
      this.elapsedSimSec += this.dt;

      // 4. M25: Record live virtual probe microphone pressure p(t) at Listener position
      const pSample = this.samplePressureAt(this.probeX, this.probeZ);
      this.probeRing[this.probeWriteIdx] = pSample;
      this.probeWriteIdx = (this.probeWriteIdx + 1) & (PROBE_FFT_SIZE - 1);
      if (this.probeFilledCount < PROBE_FFT_SIZE) {
        this.probeFilledCount++;
      }
    }
  }

  /** Check whether the 2D direct line from primary source to virtual probe intersects the solid baffle */
  private isProbeBehindBaffle(): boolean {
    if (!this.baffleFootprint.enabled || this.excitationSources.length === 0) return false;
    const src = this.excitationSources[0];
    const steps = 28;
    for (let k = 1; k < steps; k++) {
      const u = k / steps;
      const wx = src.x + (this.probeX - src.x) * u;
      const wz = src.z + (this.probeZ - src.z) * u;
      const ix = Math.round(Math.max(0, Math.min(this.nx - 1, this.worldToGridX(wx))));
      const iz = Math.round(Math.max(0, Math.min(this.nz - 1, this.worldToGridZ(wz))));
      if (this.solid[iz * this.nx + ix] === 1) {
        return true;
      }
    }
    return false;
  }

  /**
   * M25: Compute real-time waveform p(t) and Hann-windowed Radix-2 FFT magnitude spectrum
   * from the virtual probe microphone located at the Listener position.
   */
  public getProbeSpectrum(maxDisplayHz?: number): FdtdProbeSnapshot {
    const N = PROBE_FFT_SIZE;
    const sampleRateHz = 1 / this.dt;
    const waveform = new Float32Array(N);

    let sumSq = 0;
    const startIdx = this.probeFilledCount < N ? 0 : this.probeWriteIdx;
    for (let i = 0; i < N; i++) {
      const v =
        this.probeFilledCount < N
          ? i < this.probeFilledCount
            ? this.probeRing[i]
            : 0
          : this.probeRing[(startIdx + i) & (N - 1)];
      waveform[i] = v;
      sumSq += v * v;
      this.fftRe[i] = v * this.hannWindow[i];
      this.fftIm[i] = 0;
    }

    computeRadix2Fft(this.fftRe, this.fftIm);

    const nyquist = sampleRateHz * 0.5;
    const capHz = Math.min(nyquist, Math.max(120, maxDisplayHz ?? Math.min(nyquist, 750)));
    const binHz = sampleRateHz / N;
    const numBins = Math.max(8, Math.min(N >> 1, Math.floor(capHz / binHz) + 1));

    const freqsHz = new Float32Array(numBins);
    const magnitudes = new Float32Array(numBins);
    const magnitudesDb = new Float32Array(numBins);

    let peakMag = 0;
    let peakBin = 1;

    for (let k = 0; k < numBins; k++) {
      freqsHz[k] = k * binHz;
      const mag = (2 / N) * Math.hypot(this.fftRe[k], this.fftIm[k]);
      magnitudes[k] = mag;
      if (k >= 1 && mag > peakMag) {
        peakMag = mag;
        peakBin = k;
      }
    }

    const refMag = Math.max(1e-7, peakMag);
    for (let k = 0; k < numBins; k++) {
      const db = 20 * Math.log10(Math.max(1e-7, magnitudes[k]) / refMag);
      magnitudesDb[k] = Math.max(-54, Math.min(0, db));
    }

    // Parabolic sub-bin interpolation around dominant peak bin for accurate frequency estimation
    let peakFreqHz = peakBin * binHz;
    if (peakMag > 1e-6 && peakBin > 1 && peakBin < numBins - 1) {
      const yL = Math.log(Math.max(1e-9, magnitudes[peakBin - 1]));
      const yC = Math.log(Math.max(1e-9, magnitudes[peakBin]));
      const yR = Math.log(Math.max(1e-9, magnitudes[peakBin + 1]));
      const denom = yL - 2 * yC + yR;
      if (Math.abs(denom) > 1e-9) {
        const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
        peakFreqHz = (peakBin + delta) * binHz;
      }
    }

    return {
      sampleRateHz,
      dtSec: this.dt,
      waveform,
      freqsHz,
      magnitudes,
      magnitudesDb,
      peakFreqHz: peakMag > 1e-6 ? peakFreqHz : 0,
      peakMagnitude: peakMag,
      rmsPressure: Math.sqrt(sumSq / Math.max(1, this.probeFilledCount)),
      waveformType: this.waveformType,
      excitationFreqHz: this.excitationFreqHz,
      probeInBaffleShadow: this.isProbeBehindBaffle(),
    };
  }

  /** Bilinear pressure sample at arbitrary world (x, z) coordinates */
  public samplePressureAt(worldX: number, worldZ: number): number {
    const fx = Math.max(0, Math.min(this.nx - 1.001, this.worldToGridX(worldX)));
    const fz = Math.max(0, Math.min(this.nz - 1.001, this.worldToGridZ(worldZ)));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const row0 = iz * this.nx;
    const row1 = (iz + 1) * this.nx;
    const v00 = this.pCurr[row0 + ix];
    const v10 = this.pCurr[row0 + ix + 1];
    const v01 = this.pCurr[row1 + ix];
    const v11 = this.pCurr[row1 + ix + 1];
    return (v00 * (1 - tx) + v10 * tx) * (1 - tz) + (v01 * (1 - tx) + v11 * tx) * tz;
  }

  /** Total discrete acoustic potential + kinetic energy proxy across the fluid domain */
  public getFieldEnergy(): number {
    let sumSq = 0;
    const p = this.pCurr;
    const solid = this.solid;
    for (let i = 0; i < p.length; i++) {
      if (solid[i]) continue;
      sumSq += p[i] * p[i];
    }
    return sumSq * this.dx * this.dx;
  }

  /** Maximum absolute pressure amplitude in the field (for stability & visualization normalization) */
  public getMaxAbsPressure(): number {
    let maxA = 0;
    const p = this.pCurr;
    for (let i = 0; i < p.length; i++) {
      const a = Math.abs(p[i]);
      if (a > maxA) maxA = a;
    }
    return maxA;
  }

  public getStepCount(): number {
    return this.stepCount;
  }

  public getElapsedSimSec(): number {
    return this.elapsedSimSec;
  }
}
