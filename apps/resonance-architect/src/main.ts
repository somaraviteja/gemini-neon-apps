import './style.css';
import {
  AcousticSimulationResult,
  EigenMode,
  FloorHeatmapMetric,
  computeFloorAcousticHeatmap,
  computeQuartetChannelPans,
  computeStereoCorrelation,
  simulateRoomAcoustics,
} from './sim/acoustics';
import {
  CeilingStyle,
  RoomConfig,
  clampPointInsideRoom,
  getActiveSources,
  getNoiseCriterion,
  getTreatments,
  getWallSplayDeg,
  isCoupledChamberEnabled,
} from './sim/geometry';
import {
  MATERIAL_LIST,
  MATERIALS,
  MaterialId,
  NoiseCriterionId,
  SurfaceId,
} from './sim/materials';
import { ARCHITECTURAL_PRESETS, buildEnsembleSources, cloneRoomConfig } from './sim/presets';
import { RoomSnapshotComparator, SnapshotSlot } from './sim/snapshots';
import {
  decodeRoomConfigFromHash,
  downloadAcousticSpecReport,
  encodeRoomConfigToHash,
} from './sim/blueprintExport';
import { FdtdWaveformType } from './sim/fdtd';
import { ResonanceSoundEngine, SoundSourceId } from './audio/soundEngine';
import { downloadStereoWav24 } from './audio/wavExport';
import { CameraMode, EigenmodeVizMode, ResonanceScene3D } from './viz/scene3d';
import {
  drawCsdWaterfallChart,
  drawEdcChart,
  drawFdtdProbeChart,
  drawRirWaveform,
  drawRt60Chart,
  drawStereoGoniometer,
  drawTransferFunctionChart,
} from './viz/diagnostics';
import { PerformanceTelemetryTracker, drawPerfSparkline } from './viz/telemetry';
import { OptimizerGoalId, runAcousticAutoOptimizer } from './sim/optimizer';
import {
  ACOUSTIC_CHALLENGES,
  ACOUSTIC_TOUR_CHAPTERS,
  ChallengeId,
  buildTourChapterConfig,
  evaluateAcousticChallenge,
} from './sim/acousticTour';

type BoundarySurface = Exclude<SurfaceId, 'baffle'>;
type SpectralViewId = 'comb' | 'csd' | 'fdtd' | 'gonio';

const BOUNDARY_SURFACES: Array<{ id: BoundarySurface; label: string }> = [
  { id: 'floor', label: 'Floor' },
  { id: 'ceiling', label: 'Ceiling' },
  { id: 'front', label: 'Front Stage' },
  { id: 'back', label: 'Rear Wall' },
  { id: 'left', label: 'Left Wall' },
  { id: 'right', label: 'Right Wall' },
];

class ResonanceArchitectApp {
  private activePresetId = ARCHITECTURAL_PRESETS[0].id;
  private config: RoomConfig = cloneRoomConfig(ARCHITECTURAL_PRESETS[0].config);
  private sim!: AcousticSimulationResult;
  private selectedModeKey = '1,0,1';
  private selectedModeFreqHz = 120;
  private floorHeatmapEnabled = false;
  private floorHeatmapMetric: FloorHeatmapMetric = 'c80';
  private comparator = new RoomSnapshotComparator();
  private toastTimer: number | null = null;

  // M21 Auto-Tune Optimizer state
  private optGoal: OptimizerGoalId = 'mastering';
  private optRunning = false;
  private optTimers: number[] = [];

  // M22, M25 & M27 Spectral diagnostics tab ('comb' | 'csd' | 'fdtd' | 'gonio')
  private spectralView: SpectralViewId = 'comb';
  private fdtdWaveform: FdtdWaveformType = 'gaussian';

  // M27 Binaural Head-Tracking Auto-Sweep (-60° <-> +60°)
  private headSweepActive = false;
  private headSweepPhase = 0;
  private headSweepLastSimMs = 0;
  private headSweepLastRirMs = 0;

  // M29 Real-Time WebGL & DSP Performance Telemetry HUD state
  private perfHudOpen = false;
  private perfTracker = new PerformanceTelemetryTracker(60);

  // M26 ISO 3382-1 Metrics Drawer toggle state
  private isoDrawerOpen = false;

  // M23 Guided Acoustic Museum Tour & Challenges state
  private tourOpen = false;
  private tourMode: 'tour' | 'challenges' = 'tour';
  private tourChapterIdx = 0;
  private activeChallengeId: ChallengeId = 'tame-cathedral';
  private solvedChallenges = new Set<ChallengeId>();

  private scene3d: ResonanceScene3D;
  private soundEngine: ResonanceSoundEngine;
  private rirUpdateTimer: number | null = null;
  private idlePulseTimer: number | null = null;
  private idlePulseSourceCursor = 0;

  // DOM references
  private canvasEdc = document.getElementById('canvas-edc') as HTMLCanvasElement;
  private canvasTf = document.getElementById('canvas-tf') as HTMLCanvasElement;
  private canvasRt60 = document.getElementById('canvas-rt60') as HTMLCanvasElement;
  private canvasRir = document.getElementById('canvas-rir') as HTMLCanvasElement;
  private canvasPerfSpark = document.getElementById('canvas-perf-spark') as HTMLCanvasElement;
  private vuFill = document.getElementById('vu-fill') as HTMLDivElement;

  constructor() {
    const viewport = document.getElementById('viewport-3d')!;

    // M20: Restore shared architectural blueprint from #room=... URL hash if present
    let loadedFromHash = false;
    const decodedHash = decodeRoomConfigFromHash(window.location.hash);
    if (decodedHash) {
      this.config = decodedHash.config;
      if (decodedHash.presetId) {
        this.activePresetId = decodedHash.presetId;
      }
      loadedFromHash = true;
    }

    this.soundEngine = new ResonanceSoundEngine({
      onPulse: (strength, _src, sourceIndex = 0) => {
        this.scene3d.emitWavefront(strength, sourceIndex);
      },
      onMicStateChange: (active, msg) => {
        this.syncMicUI(active, msg);
      },
    });

    this.scene3d = new ResonanceScene3D(viewport, {
      onMoveSource: (activeIdx, pos) => {
        const active = getActiveSources(this.config);
        const target = active[activeIdx];
        if (target && this.config.sources) {
          const item = this.config.sources.find((s) => s.id === target.id);
          if (item) {
            item.position = pos;
          }
          if (activeIdx === 0 || target.id === 'src-0') {
            this.config.source = pos;
          }
        } else {
          this.config.source = pos;
        }
        this.renderEnsembleList();
        this.runSimulation(false);
      },
      onMoveListener: (pos) => {
        this.config.listener = pos;
        this.runSimulation(false);
      },
      onWalkUpdate: (pos, yawDeg) => {
        this.config.listener = pos;
        this.config.listenerYawDeg = ((yawDeg % 360) + 360) % 360;
        const inpYaw = document.getElementById('inp-yaw') as HTMLInputElement | null;
        if (inpYaw) inpYaw.value = String(Math.round(this.config.listenerYawDeg));
        this.syncYawSnapButtons();
        this.runSimulation(false);
      },
      onCameraModeChange: (mode) => {
        this.syncCameraModeUI(mode);
      },
    });

    this.buildPresetStrip();
    this.buildSurfaceSelectors();
    this.bindUIEvents();
    this.syncControlsFromConfig();
    this.runSimulation(true);
    this.scene3d.frameRoom(this.config);

    if (loadedFromHash) {
      this.showToast('Loaded shared architectural blueprint');
    }

    // Emit an initial welcoming architectural wavefront so the 3D scene feels alive on first frame
    window.setTimeout(() => this.scene3d.emitWavefront(0.92, 0), 350);
    this.startMeterAndAmbientLoop();
  }

  private buildPresetStrip(): void {
    const strip = document.getElementById('preset-strip')!;
    strip.innerHTML = '';

    for (const preset of ARCHITECTURAL_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'preset-btn' + (preset.id === this.activePresetId ? ' active' : '');
      btn.dataset.presetId = preset.id;
      btn.title = `${preset.name} — ${preset.subtitle}`;
      btn.innerHTML = `<span class="p-dot" style="background:${preset.accentHex}"></span>${preset.shortName}`;
      btn.addEventListener('click', () => this.applyPreset(preset.id));
      strip.appendChild(btn);
    }
  }

  private buildSurfaceSelectors(): void {
    const grid = document.getElementById('surface-material-grid')!;
    const applyAll = document.getElementById('apply-all-mat') as HTMLSelectElement;
    const baffleMat = document.getElementById('inp-baffle-mat') as HTMLSelectElement;

    const makeOptions = (select: HTMLSelectElement, includeBlank = false) => {
      select.innerHTML = '';
      if (includeBlank) {
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = 'All surfaces…';
        select.appendChild(blank);
      }
      for (const m of MATERIAL_LIST) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.name;
        select.appendChild(opt);
      }
    };

    makeOptions(applyAll, true);
    makeOptions(baffleMat, false);

    applyAll.addEventListener('change', () => {
      const matId = applyAll.value as MaterialId;
      if (!matId) return;
      for (const s of BOUNDARY_SURFACES) {
        this.config.materials[s.id] = matId;
      }
      applyAll.value = '';
      this.syncSurfaceSelectors();
      this.runSimulation(true);
    });

    baffleMat.addEventListener('change', () => {
      this.config.baffle.material = baffleMat.value as MaterialId;
      this.runSimulation(true);
    });

    grid.innerHTML = '';
    for (const surface of BOUNDARY_SURFACES) {
      const row = document.createElement('div');
      row.className = 'surface-row';

      const label = document.createElement('span');
      label.className = 'surface-label';
      const swatch = document.createElement('span');
      swatch.className = 'mat-swatch';
      swatch.id = `swatch-${surface.id}`;
      label.appendChild(swatch);
      label.appendChild(document.createTextNode(surface.label));

      const select = document.createElement('select');
      select.className = 'mat-select';
      select.id = `mat-${surface.id}`;
      makeOptions(select, false);
      select.addEventListener('change', () => {
        this.config.materials[surface.id] = select.value as MaterialId;
        swatch.style.background = MATERIALS[select.value as MaterialId].colorHex;
        this.runSimulation(true);
      });

      row.appendChild(label);
      row.appendChild(select);
      grid.appendChild(row);
    }
  }

  private bindUIEvents(): void {
    // Transport buttons
    document.getElementById('btn-clap')!.addEventListener('click', () => {
      void this.soundEngine.triggerClapImpulse();
    });

    const btnPlay = document.getElementById('btn-play')!;
    const playIcon = document.getElementById('play-icon')!;
    const playLabel = document.getElementById('play-label')!;

    const updatePlayButton = (playing: boolean) => {
      btnPlay.classList.toggle('playing', playing);
      playIcon.textContent = playing ? '■' : '▶';
      playLabel.textContent = playing ? 'Stop' : 'Play';
    };

    btnPlay.addEventListener('click', async () => {
      const playing = await this.soundEngine.togglePlayback();
      updatePlayButton(playing);
    });

    // M18: First-Person Architectural Walkthrough Camera toggle (Orbit | Walk)
    document.querySelectorAll<HTMLButtonElement>('#cam-mode-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as CameraMode;
        if (mode === 'walk' && this.headSweepActive) {
          this.setHeadSweepActive(false);
        }
        this.scene3d.setCameraMode(mode);
        this.syncCameraModeUI(mode);
      });
    });

    // M29: Real-Time WebGL & DSP Performance Telemetry HUD toggle
    document.getElementById('btn-perf')!.addEventListener('click', () => {
      this.perfHudOpen = !this.perfHudOpen;
      const hud = document.getElementById('perf-hud')!;
      const btn = document.getElementById('btn-perf')!;
      hud.style.display = this.perfHudOpen ? 'block' : 'none';
      btn.classList.toggle('active', this.perfHudOpen);
      if (this.perfHudOpen) {
        this.updatePerfHud();
      }
    });

    document.getElementById('btn-frame')!.addEventListener('click', () => {
      this.scene3d.frameRoom(this.config);
      this.syncCameraModeUI('orbit');
    });

    // 24-bit WAV Stereo RIR Export (M10)
    document.getElementById('btn-export-wav')!.addEventListener('click', () => {
      const rir = this.soundEngine.latestRIR ?? this.soundEngine.updateRoomImpulse(this.sim);
      downloadStereoWav24(rir, this.activePresetId);
      this.showToast('Downloaded 24-bit Stereo WAV RIR');
    });

    // M20: Shareable Architectural Blueprint URL (#room=...)
    document.getElementById('btn-share-url')!.addEventListener('click', async () => {
      const hash = encodeRoomConfigToHash(this.config, this.activePresetId);
      window.history.replaceState(null, '', hash);
      const fullUrl = window.location.href;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(fullUrl);
          this.showToast('Blueprint URL copied to clipboard!');
        } else {
          this.showToast('Blueprint URL updated in address bar');
        }
      } catch {
        this.showToast('Blueprint URL updated in address bar');
      }
    });

    // M20: Printable SVG/HTML Architectural Acoustic Spec Report Export
    document.getElementById('btn-spec-report')!.addEventListener('click', () => {
      const preset = ARCHITECTURAL_PRESETS.find((p) => p.id === this.activePresetId);
      const title = preset ? `${preset.name} — Acoustic Spec` : 'Custom Architectural Room Spec';
      downloadAcousticSpecReport(this.config, this.sim, this.activePresetId, title);
      this.showToast('Exported printable Acoustic Spec Report');
    });

    // M20: Live restore if user pastes or navigates to a #room=... URL hash
    window.addEventListener('hashchange', () => {
      const decoded = decodeRoomConfigFromHash(window.location.hash);
      if (!decoded) return;
      this.config = decoded.config;
      if (decoded.presetId) {
        this.activePresetId = decoded.presetId;
        document.querySelectorAll<HTMLButtonElement>('.preset-btn').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.presetId === this.activePresetId);
        });
      }
      this.syncControlsFromConfig();
      this.runSimulation(true);
      this.scene3d.frameRoom(this.config);
      this.showToast('Restored room blueprint from URL');
    });

    // Keyboard shortcuts (Space = Clap, P = Play/Stop)
    window.addEventListener('keydown', (ev) => {
      const tag = (ev.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (ev.code === 'Space') {
        ev.preventDefault();
        void this.soundEngine.triggerClapImpulse();
      } else if (ev.key.toLowerCase() === 'p') {
        ev.preventDefault();
        void this.soundEngine.togglePlayback().then(updatePlayButton);
      }
    });

    // Tabs & collapsible docks
    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab!;
        document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        document.getElementById(`tab-${target}`)!.classList.add('active');
      });
    });

    document.querySelectorAll<HTMLButtonElement>('.dock-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dock = document.getElementById(btn.dataset.target!)!;
        const isCollapsed = dock.classList.toggle('collapsed');
        const isLeft = dock.classList.contains('dock-left');
        btn.textContent = isLeft ? (isCollapsed ? '›' : '‹') : isCollapsed ? '‹' : '›';
      });
    });

    // Multi-Source Ensemble Quick Count Selector (M07: Solo 1× / Duo 2× / Trio 3× / Quartet 4×)
    document
      .querySelectorAll<HTMLButtonElement>('#ensemble-preset-seg button')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const count = parseInt(btn.dataset.count!, 10);
          if (!this.config.sources || this.config.sources.length < 4) {
            this.config.sources = buildEnsembleSources(this.config, count);
          } else {
            this.config.sources.forEach((s, idx) => {
              s.enabled = idx < count;
            });
          }
          this.renderEnsembleList();
          this.runSimulation(true);
          // Emit staggered colored wavefronts for immediate visual feedback
          for (let i = 0; i < count; i++) {
            window.setTimeout(() => this.scene3d.emitWavefront(0.85, i), i * 80);
          }
        });
      });

    // Room geometry sliders
    const bindRange = (id: string, onChange: (val: number) => void) => {
      const el = document.getElementById(id) as HTMLInputElement;
      el.addEventListener('input', () => {
        onChange(parseFloat(el.value));
        this.clampActorsToRoom();
        this.syncReadoutsFromConfig();
        this.renderEnsembleList();
        this.runSimulation(false);
      });
      el.addEventListener('change', () => this.runSimulation(true));
    };

    bindRange('inp-width', (v) => (this.config.width = v));
    bindRange('inp-height', (v) => (this.config.height = v));
    bindRange('inp-length', (v) => (this.config.length = v));
    bindRange('inp-rise', (v) => (this.config.ceilingRise = v));
    bindRange('inp-splay', (v) => (this.config.wallSplayDeg = v));

    // M24: Coupled Stone Reverberation Chamber toggle (double-slope EDC)
    const coupledCheck = document.getElementById('inp-coupled-chamber') as HTMLInputElement;
    coupledCheck.addEventListener('change', () => {
      this.config.coupledChamber = coupledCheck.checked;
      this.runSimulation(true);
    });

    // Ceiling style segmented control (Flat / Sloped / Vaulted / Parabolic Dome)
    document.querySelectorAll<HTMLButtonElement>('#ceiling-style-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const style = btn.dataset.style as CeilingStyle;
        this.config.ceilingStyle = style;
        if (style === 'dome' && this.config.ceilingRise < 1.5) {
          this.config.ceilingRise = 3.2;
        } else if (style !== 'flat' && this.config.ceilingRise < 0.8) {
          this.config.ceilingRise = 2.4;
        }
        this.syncControlsFromConfig();
        this.runSimulation(true);
      });
    });

    // M13: Modular Acoustic Treatments (Corner Bass Traps, Ceiling Cloud, QRD N=7 Diffuser)
    const bindTreatment = (
      id: string,
      key: 'cornerBassTraps' | 'ceilingCloud' | 'qrdDiffuser'
    ) => {
      const el = document.getElementById(id) as HTMLInputElement;
      el.addEventListener('change', () => {
        const curr = getTreatments(this.config);
        this.config.treatments = { ...curr, [key]: el.checked };
        this.runSimulation(true);
      });
    };
    bindTreatment('inp-treat-basstraps', 'cornerBassTraps');
    bindTreatment('inp-treat-cloud', 'ceilingCloud');
    bindTreatment('inp-treat-qrd', 'qrdDiffuser');

    // Baffle controls
    const baffleCheck = document.getElementById('inp-baffle-enabled') as HTMLInputElement;
    baffleCheck.addEventListener('change', () => {
      this.config.baffle.enabled = baffleCheck.checked;
      document
        .getElementById('baffle-controls')!
        .classList.toggle('disabled', !this.config.baffle.enabled);
      this.runSimulation(true);
    });

    bindRange('inp-baffle-x', (v) => (this.config.baffle.xNorm = v / 100));
    bindRange('inp-baffle-z', (v) => (this.config.baffle.zNorm = v / 100));
    bindRange('inp-baffle-angle', (v) => (this.config.baffle.angleDeg = v));
    bindRange('inp-baffle-w', (v) => (this.config.baffle.widthFrac = v / 100));

    // Sound Source selection (including M09 Sine Sweep/Speech & M28 Spatial Quartet 4-Part Mix)
    document.querySelectorAll<HTMLButtonElement>('.source-card').forEach((card) => {
      card.addEventListener('click', () => {
        const src = card.dataset.source as SoundSourceId;
        document.querySelectorAll('.source-card').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        document.getElementById('audio-dropzone')?.classList.remove('active-source');

        if (src === 'quartet') {
          if (!this.config.sources || this.config.sources.length < 4) {
            this.config.sources = buildEnsembleSources(this.config, 4);
          } else {
            this.config.sources.forEach((s) => {
              s.enabled = true;
            });
          }
          this.renderEnsembleList();
          this.runSimulation(true);
          for (let i = 0; i < 4; i++) {
            window.setTimeout(() => this.scene3d.emitWavefront(0.85, i), i * 75);
          }
        }

        this.soundEngine.setSource(src);
        if (!this.soundEngine.playing && src === 'clap') {
          void this.soundEngine.triggerClapImpulse();
        }
      });
    });

    // M09: Custom Dry Audio Dropzone & File Picker (.wav / .mp3 / .ogg)
    const dropzone = document.getElementById('audio-dropzone')!;
    const fileInput = document.getElementById('inp-custom-audio') as HTMLInputElement;
    const handleCustomAudioFile = async (file: File) => {
      const statusEl = document.getElementById('custom-audio-status')!;
      const labelEl = document.getElementById('custom-audio-label')!;
      try {
        statusEl.style.display = 'block';
        statusEl.classList.remove('error');
        statusEl.textContent = `Decoding ${file.name}…`;
        const info = await this.soundEngine.loadCustomAudioFile(file);
        labelEl.textContent = info.name;
        dropzone.classList.add('loaded', 'active-source');
        document.querySelectorAll('.source-card').forEach((c) => c.classList.remove('active'));
        statusEl.textContent = `Loaded ${info.name} (${info.durationSec.toFixed(1)}s)`;
        this.syncPlayButtonUI(this.soundEngine.playing);
      } catch {
        statusEl.style.display = 'block';
        statusEl.classList.add('error');
        statusEl.textContent = `Could not decode "${file.name}" (use WAV/MP3/OGG)`;
      }
    };

    dropzone.addEventListener('click', () => {
      if (this.soundEngine.hasCustomAudio() && this.soundEngine.currentSource !== 'custom') {
        document.querySelectorAll('.source-card').forEach((c) => c.classList.remove('active'));
        dropzone.classList.add('active-source');
        this.soundEngine.setSource('custom');
      } else {
        fileInput.click();
      }
    });
    dropzone.addEventListener('dblclick', () => fileInput.click());
    dropzone.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        fileInput.click();
      }
    });

    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        void handleCustomAudioFile(file);
        fileInput.value = '';
      }
    });

    const bindDragDrop = (target: HTMLElement) => {
      target.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        dropzone.classList.add('drag-over');
      });
      target.addEventListener('dragleave', () => {
        dropzone.classList.remove('drag-over');
      });
      target.addEventListener('drop', (ev) => {
        ev.preventDefault();
        dropzone.classList.remove('drag-over');
        const file = ev.dataTransfer?.files?.[0];
        if (file) {
          void handleCustomAudioFile(file);
        }
      });
    };
    bindDragDrop(dropzone);
    bindDragDrop(document.getElementById('viewport-3d')!);

    // M09: Guarded Live Microphone Toggle (with feedback-protection limiter)
    document.getElementById('btn-live-mic')!.addEventListener('click', async () => {
      const res = await this.soundEngine.toggleLiveMic();
      this.syncMicUI(res.active, res.error);
      this.syncPlayButtonUI(this.soundEngine.playing);
    });

    // M15: Ambient HVAC Noise Floor Selector (NC-15..NC-45)
    document.querySelectorAll<HTMLButtonElement>('#hvac-nc-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nc = btn.dataset.nc as NoiseCriterionId;
        this.config.noiseCriterion = nc;
        document.querySelectorAll('#hvac-nc-seg button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.runSimulation(false);
      });
    });

    // M17: A/B Room Snapshot Comparator controls
    document.getElementById('btn-pin-a')!.addEventListener('click', () => this.pinSnapshot('A'));
    document.getElementById('btn-pin-b')!.addEventListener('click', () => this.pinSnapshot('B'));
    document.getElementById('btn-ab-toggle')!.addEventListener('click', () => this.toggleSnapshotAB());
    document.getElementById('btn-ab-overlay')!.addEventListener('click', () => {
      this.comparator.toggleOverlay();
      this.syncComparatorUI();
      this.redrawCharts();
    });

    // M21: Acoustic Treatment Auto-Optimizer target pills & animated convergence trigger
    document.querySelectorAll<HTMLButtonElement>('#opt-goal-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.optGoal = btn.dataset.goal as OptimizerGoalId;
        document.querySelectorAll('#opt-goal-seg button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });
    document.getElementById('btn-autotune')!.addEventListener('click', () => {
      this.runAutoTune();
    });

    // M22, M25 & M27: Spectral Diagnostics View Toggle (Comb | CSD | FDTD | Gonio)
    document.querySelectorAll<HTMLButtonElement>('#spec-view-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.view as SpectralViewId;
        this.setSpectralView(view);
      });
    });

    // M26: ISO 3382-1 Concert Hall Metrics Drawer toggle
    document.getElementById('btn-iso-toggle')!.addEventListener('click', () => {
      this.isoDrawerOpen = !this.isoDrawerOpen;
      const drawer = document.getElementById('iso-drawer')!;
      const btn = document.getElementById('btn-iso-toggle')!;
      drawer.style.display = this.isoDrawerOpen ? 'block' : 'none';
      btn.classList.toggle('active', this.isoDrawerOpen);
    });

    // M23: Guided Acoustic Museum Tour & Live-Scored Challenges
    this.buildTourControls();
    document.getElementById('btn-tour')!.addEventListener('click', () => {
      this.setTourOpen(!this.tourOpen);
    });
    document.getElementById('btn-tour-close')!.addEventListener('click', () => {
      this.setTourOpen(false);
    });
    document.querySelectorAll<HTMLButtonElement>('#tour-mode-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as 'tour' | 'challenges';
        this.setTourMode(mode);
      });
    });
    document.getElementById('btn-tour-prev')!.addEventListener('click', () => {
      const next =
        (this.tourChapterIdx - 1 + ACOUSTIC_TOUR_CHAPTERS.length) % ACOUSTIC_TOUR_CHAPTERS.length;
      this.goToTourChapter(next);
    });
    document.getElementById('btn-tour-next')!.addEventListener('click', () => {
      const next = (this.tourChapterIdx + 1) % ACOUSTIC_TOUR_CHAPTERS.length;
      this.goToTourChapter(next);
    });
    document.getElementById('btn-tour-clap')!.addEventListener('click', () => {
      void this.soundEngine.triggerClapImpulse();
    });
    document.getElementById('btn-challenge-reset')!.addEventListener('click', () => {
      this.startChallenge(this.activeChallengeId);
    });

    // Wet/Dry Mix & Master Volume
    const inpWet = document.getElementById('inp-wet') as HTMLInputElement;
    inpWet.addEventListener('input', () => {
      const pct = parseInt(inpWet.value, 10);
      document.getElementById('val-wet')!.textContent = `${pct}%`;
      this.soundEngine.setWetMix(pct / 100);
    });

    const inpVol = document.getElementById('inp-vol') as HTMLInputElement;
    inpVol.addEventListener('input', () => {
      const pct = parseInt(inpVol.value, 10);
      document.getElementById('val-vol')!.textContent = `${pct}%`;
      this.soundEngine.setMasterVolume(pct / 100);
    });

    // M08 & M27: Listener head yaw (0°–360°), quick 90° compass snaps & Sweep Head (-60° ↔ +60°)
    const inpYaw = document.getElementById('inp-yaw') as HTMLInputElement;
    inpYaw.addEventListener('input', () => {
      if (this.headSweepActive) this.setHeadSweepActive(false);
      this.config.listenerYawDeg = ((parseFloat(inpYaw.value) % 360) + 360) % 360;
      this.syncYawSnapButtons();
      document.getElementById('val-yaw')!.textContent = `${Math.round(this.config.listenerYawDeg)}°`;
      this.runSimulation(false);
    });
    inpYaw.addEventListener('change', () => this.runSimulation(true));

    document.getElementById('btn-sweep-head')!.addEventListener('click', () => {
      this.setHeadSweepActive(!this.headSweepActive);
    });

    document.querySelectorAll<HTMLButtonElement>('#yaw-snap-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.headSweepActive) this.setHeadSweepActive(false);
        const yaw = parseFloat(btn.dataset.yaw!);
        this.config.listenerYawDeg = yaw;
        inpYaw.value = String(yaw);
        this.syncYawSnapButtons();
        document.getElementById('val-yaw')!.textContent = `${Math.round(yaw)}°`;
        this.runSimulation(true);
      });
    });

    // Soundfield layer toggles
    const bindLayerCheck = (id: string, apply: (checked: boolean) => void) => {
      const el = document.getElementById(id) as HTMLInputElement;
      el.addEventListener('change', () => apply(el.checked));
    };

    bindLayerCheck('lyr-wavefronts', (v) => this.scene3d.setLayers({ wavefronts: v }));
    bindLayerCheck('lyr-rays', (v) => this.scene3d.setLayers({ rays: v }));
    bindLayerCheck('lyr-eigen', (v) => this.scene3d.setLayers({ eigenmodeHeatmap: v }));
    bindLayerCheck('lyr-eigen-anim', (v) => this.scene3d.setLayers({ eigenmodeAnimate: v }));
    bindLayerCheck('lyr-eigen-x', (v) => this.scene3d.setLayers({ eigenmodeSliceX: v }));

    // M19 & M25: Real-Time 2D FDTD Acoustic Wave Equation Floor Overlay, Waveforms & Manual Pulse
    bindLayerCheck('lyr-fdtd-wave', (v) => {
      this.scene3d.setLayers({ fdtdWave: v });
      if (v) {
        this.scene3d.setFdtdExcitation(this.fdtdWaveform, this.selectedModeFreqHz, true);
      }
    });
    document.getElementById('btn-fdtd-pulse')!.addEventListener('click', () => {
      const fdtdCheck = document.getElementById('lyr-fdtd-wave') as HTMLInputElement;
      if (!fdtdCheck.checked) {
        fdtdCheck.checked = true;
        this.scene3d.setLayers({ fdtdWave: true });
      }
      this.scene3d.pulseFdtdWave(1.1);
    });
    document.querySelectorAll<HTMLButtonElement>('#fdtd-waveform-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const wf = btn.dataset.wf as FdtdWaveformType;
        this.fdtdWaveform = wf;
        document
          .querySelectorAll('#fdtd-waveform-seg button')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const fdtdCheck = document.getElementById('lyr-fdtd-wave') as HTMLInputElement;
        if (!fdtdCheck.checked) {
          fdtdCheck.checked = true;
          this.scene3d.setLayers({ fdtdWave: true });
        }
        this.scene3d.setFdtdExcitation(wf, this.selectedModeFreqHz, true);
        if (this.spectralView === 'fdtd') {
          this.redrawCharts();
        }
      });
    });

    // M14: Standing-Wave Eigenmode Mode (Slices | Volumetric 3D) & Interactive Cutaway Depth
    document.querySelectorAll<HTMLButtonElement>('#eigen-mode-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as EigenmodeVizMode;
        document
          .querySelectorAll('#eigen-mode-seg button')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');

        const eigenCheck = document.getElementById('lyr-eigen') as HTMLInputElement;
        if (!eigenCheck.checked) {
          eigenCheck.checked = true;
        }
        const isVol = mode === 'volumetric';
        document.getElementById('row-eigen-x')!.style.display = isVol ? 'none' : 'flex';
        document.getElementById('row-slice-y')!.style.display = isVol ? 'none' : 'block';
        document.getElementById('row-eigen-cutaway')!.style.display = isVol ? 'block' : 'none';

        this.scene3d.setLayers({ eigenmodeHeatmap: true, eigenmodeMode: mode });
      });
    });

    const inpCutaway = document.getElementById('inp-eigen-cutaway') as HTMLInputElement;
    inpCutaway.addEventListener('input', () => {
      const pct = parseInt(inpCutaway.value, 10);
      document.getElementById('val-eigen-cutaway')!.textContent = `${pct}%`;
      this.scene3d.setLayers({ eigenmodeCutaway: pct / 100 });
    });

    // M16/M15: Audience Floor-Plane Acoustic Heatmap toggle & metric selector (C80 / G / Modal / STI)
    bindLayerCheck('lyr-floor-heatmap', (v) => {
      this.floorHeatmapEnabled = v;
      this.scene3d.setLayers({ floorHeatmap: v, floorHeatmapMetric: this.floorHeatmapMetric });
      this.refreshFloorHeatmap();
    });

    document
      .querySelectorAll<HTMLButtonElement>('#floor-heatmap-metric-seg button')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const metric = btn.dataset.metric as FloorHeatmapMetric;
          this.floorHeatmapMetric = metric;
          document
            .querySelectorAll('#floor-heatmap-metric-seg button')
            .forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          // Auto-enable floor heatmap when user explicitly clicks a metric pill
          if (!this.floorHeatmapEnabled) {
            this.floorHeatmapEnabled = true;
            (document.getElementById('lyr-floor-heatmap') as HTMLInputElement).checked = true;
          }
          this.scene3d.setLayers({
            floorHeatmap: this.floorHeatmapEnabled,
            floorHeatmapMetric: metric,
          });
          this.refreshFloorHeatmap();
        });
      });

    document.querySelectorAll<HTMLButtonElement>('#ray-order-seg button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const order = parseInt(btn.dataset.order!, 10) as 1 | 2 | 3;
        document.querySelectorAll('#ray-order-seg button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.scene3d.setLayers({ rayMaxOrder: order });
      });
    });

    const inpSliceY = document.getElementById('inp-slice-y') as HTMLInputElement;
    inpSliceY.addEventListener('input', () => {
      const pct = parseInt(inpSliceY.value, 10);
      document.getElementById('val-slice-y')!.textContent = `${pct}%`;
      this.scene3d.setLayers({ eigenmodeSliceY: pct / 100 });
    });

    window.addEventListener('resize', () => {
      if (this.sim) {
        this.redrawCharts();
        drawRirWaveform(this.canvasRir, this.soundEngine.latestRIR);
      }
    });
  }

  private syncCameraModeUI(mode: CameraMode): void {
    document.querySelectorAll<HTMLButtonElement>('#cam-mode-seg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    const walkHud = document.getElementById('walk-hud');
    if (walkHud) {
      walkHud.style.display = mode === 'walk' ? 'inline-flex' : 'none';
    }
  }

  private showToast(message: string): void {
    const el = document.getElementById('toast-banner');
    if (!el) return;
    el.textContent = message;
    el.classList.add('visible');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      el.classList.remove('visible');
      this.toastTimer = null;
    }, 2400);
  }

  private renderEnsembleList(): void {
    const list = document.getElementById('ensemble-list');
    if (!list) return;
    if (!this.config.sources || this.config.sources.length === 0) {
      this.config.sources = buildEnsembleSources(this.config, 1);
    }

    const sources = this.config.sources;
    const enabledCount = sources.filter((s) => s.enabled).length;

    const badge = document.getElementById('ensemble-count-badge');
    if (badge) badge.textContent = `${enabledCount} Active`;

    document.querySelectorAll<HTMLButtonElement>('#ensemble-preset-seg button').forEach((btn) => {
      btn.classList.toggle('active', parseInt(btn.dataset.count!, 10) === enabledCount);
    });

    list.innerHTML = '';
    sources.forEach((src, idx) => {
      const row = document.createElement('div');
      row.className = 'ensemble-row' + (src.enabled ? '' : ' inactive');

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = src.enabled;
      checkbox.disabled = idx === 0 && enabledCount <= 1;
      checkbox.title = `Toggle ${src.name}`;
      checkbox.addEventListener('change', () => {
        src.enabled = checkbox.checked;
        // Keep at least one active source
        if (sources.every((s) => !s.enabled)) {
          sources[0].enabled = true;
        }
        this.renderEnsembleList();
        this.runSimulation(true);
      });

      const nameWrap = document.createElement('span');
      nameWrap.className = 'ensemble-name';
      nameWrap.innerHTML = `<span class="ensemble-dot" style="background:${src.colorHex};color:${src.colorHex}"></span>${src.name}`;

      const coord = document.createElement('span');
      coord.className = 'ensemble-coord';
      coord.textContent = `${src.position.x.toFixed(1)},${src.position.z.toFixed(1)}`;

      const pulseBtn = document.createElement('button');
      pulseBtn.className = 'pulse-mini-btn';
      pulseBtn.textContent = '✦';
      pulseBtn.title = `Emit wavefront from ${src.name}`;
      pulseBtn.addEventListener('click', () => {
        if (!src.enabled) {
          src.enabled = true;
          this.renderEnsembleList();
          this.runSimulation(true);
        }
        const activeIdx = getActiveSources(this.config).findIndex((a) => a.id === src.id);
        this.scene3d.emitWavefront(0.95, Math.max(0, activeIdx));
      });

      row.append(checkbox, nameWrap, coord, pulseBtn);
      list.appendChild(row);
    });
  }

  private applyPreset(presetId: string): void {
    this.cancelAutoTune();
    const preset = ARCHITECTURAL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const prevCount = Math.max(1, getActiveSources(this.config).length);
    this.activePresetId = preset.id;
    this.config = cloneRoomConfig(preset.config);
    // Preserve user's chosen ensemble size across presets while adapting positions cleanly to the new room
    this.config.sources = buildEnsembleSources(this.config, prevCount);

    document.querySelectorAll<HTMLButtonElement>('.preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.presetId === presetId);
    });

    document.querySelectorAll<HTMLButtonElement>('.source-card').forEach((c) => {
      c.classList.toggle('active', c.dataset.source === preset.recommendedSource);
    });
    this.soundEngine.setSource(preset.recommendedSource);

    this.syncControlsFromConfig();
    this.runSimulation(true);
    this.scene3d.frameRoom(this.config);
    this.scene3d.emitWavefront(0.95, 0);
  }

  // ==================== M21: AUTO-TUNE ACOUSTIC OPTIMIZER ====================

  private cancelAutoTune(): void {
    for (const id of this.optTimers) {
      window.clearTimeout(id);
    }
    this.optTimers = [];
    this.optRunning = false;
    const btn = document.getElementById('btn-autotune') as HTMLButtonElement | null;
    const lbl = document.getElementById('opt-btn-label');
    if (btn) btn.disabled = false;
    if (lbl) lbl.textContent = '✦ Auto-Tune Room';
  }

  private runAutoTune(): void {
    if (this.optRunning) return;
    this.cancelAutoTune();
    this.optRunning = true;

    const btn = document.getElementById('btn-autotune') as HTMLButtonElement;
    const btnLbl = document.getElementById('opt-btn-label')!;
    const badge = document.getElementById('opt-status-badge')!;
    const progWrap = document.getElementById('opt-progress-wrap')!;
    const progFill = document.getElementById('opt-progress-fill')!;
    const stepAction = document.getElementById('opt-step-action')!;
    const stepRt = document.getElementById('opt-step-rt')!;

    btn.disabled = true;
    btnLbl.textContent = 'Optimizing…';
    badge.textContent = 'Searching…';
    progWrap.style.display = 'block';
    progFill.style.width = '8%';
    stepAction.textContent = 'Searching treatments…';
    stepRt.textContent = '';

    const result = runAcousticAutoOptimizer(this.config, this.optGoal);
    const animSteps = result.steps.length > 1 ? result.steps.slice(1) : result.steps;
    const total = Math.max(1, animSteps.length);

    animSteps.forEach((step, idx) => {
      const timerId = window.setTimeout(() => {
        this.config = cloneRoomConfig(step.config);
        this.syncControlsFromConfig();
        const isLast = idx === animSteps.length - 1;
        this.runSimulation(isLast);

        const pct = Math.round(((idx + 1) / total) * 100);
        progFill.style.width = `${pct}%`;
        badge.textContent = isLast ? 'Tuned ✓' : `Step ${idx + 1}/${total}`;
        // Wave 6 Micro-Polish: concise tuned summary alongside fixed non-truncating RT60 chip
        stepAction.textContent = isLast ? `${result.goal.shortName}` : step.actionLabel;
        stepRt.textContent = `RT60 ${step.rt60Mid.toFixed(2)}s`;

        if (isLast) {
          this.optRunning = false;
          this.optTimers = [];
          btn.disabled = false;
          btnLbl.textContent = '✦ Auto-Tune Room';
          this.scene3d.emitWavefront(0.92, 0);

          const b = result.baseline;
          const f = result.best;
          const dSti = result.deltas.deltaSti;
          const dC80 = result.deltas.deltaC80;
          this.showToast(
            `${result.goal.shortName}: RT60 ${b.rt60Mid.toFixed(2)}→${f.rt60Mid.toFixed(2)}s · STI ${dSti >= 0 ? '+' : ''}${dSti.toFixed(2)} · C80 ${dC80 >= 0 ? '+' : ''}${dC80.toFixed(1)}dB`
          );
        }
      }, (idx + 1) * 130);
      this.optTimers.push(timerId);
    });
  }

  // ==================== M22, M25 & M27: SPECTRAL VIEW TOGGLE (COMB / CSD / FDTD / GONIO) ====================

  private setSpectralView(view: SpectralViewId): void {
    this.spectralView = view;
    document.querySelectorAll<HTMLButtonElement>('#spec-view-seg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    if (view === 'fdtd') {
      const fdtdCheck = document.getElementById('lyr-fdtd-wave') as HTMLInputElement | null;
      if (fdtdCheck && !fdtdCheck.checked) {
        fdtdCheck.checked = true;
        this.scene3d.setLayers({ fdtdWave: true });
        this.scene3d.setFdtdExcitation(this.fdtdWaveform, this.selectedModeFreqHz, true);
      }
    }
    if (this.sim) {
      this.syncSpectralBadge();
      this.redrawCharts();
    }
  }

  private syncSpectralBadge(): void {
    const badge = document.getElementById('comb-ripple-badge');
    if (!badge || !this.sim) return;
    if (this.spectralView === 'csd') {
      const csd = this.sim.csd;
      badge.textContent = csd.bassTrapsActive
        ? `30–4k · Damped`
        : `30–4k · +${csd.modalRidgeProminenceDb.toFixed(1)} dB`;
    } else if (this.spectralView === 'fdtd') {
      const probe = this.scene3d.getFdtdProbeSnapshot();
      badge.textContent =
        probe && probe.peakFreqHz > 0
          ? `Peak ${Math.round(probe.peakFreqHz)} Hz`
          : `Probe Live`;
    } else if (this.spectralView === 'gonio') {
      const live = this.soundEngine.getStereoTimeDomainData();
      const rir = this.soundEngine.latestRIR;
      const stats = live
        ? computeStereoCorrelation(live.left, live.right)
        : rir
        ? computeStereoCorrelation(rir.left, rir.right, Math.floor(rir.sampleRate * 0.28))
        : { correlation: 0 };
      const aswPct = Math.round(this.sim.metrics.iso3382.apparentSourceWidth * 100);
      badge.textContent = `r ${stats.correlation >= 0 ? '+' : ''}${stats.correlation.toFixed(2)} · W ${aswPct}%`;
    } else {
      badge.textContent = `Ripple ${this.sim.transferFunction.rippleDb.toFixed(1)} dB`;
    }
  }

  // ==================== M23: GUIDED ACOUSTIC MUSEUM TOUR & CHALLENGES ====================

  private buildTourControls(): void {
    const dotsWrap = document.getElementById('tour-chapter-dots');
    if (dotsWrap) {
      dotsWrap.innerHTML = '';
      ACOUSTIC_TOUR_CHAPTERS.forEach((ch, idx) => {
        const dot = document.createElement('button');
        dot.className = 'tour-dot-btn' + (idx === 0 ? ' active' : '');
        dot.title = `${idx + 1}. ${ch.title}`;
        dot.dataset.idx = String(idx);
        dot.addEventListener('click', () => this.goToTourChapter(idx));
        dotsWrap.appendChild(dot);
      });
    }

    const chPills = document.getElementById('challenge-pills');
    if (chPills) {
      chPills.innerHTML = '';
      ACOUSTIC_CHALLENGES.forEach((ch) => {
        const btn = document.createElement('button');
        btn.className = 'challenge-pill-btn' + (ch.id === this.activeChallengeId ? ' active' : '');
        btn.dataset.challengeId = ch.id;
        btn.title = ch.title;
        btn.textContent = ch.shortTitle;
        btn.addEventListener('click', () => this.startChallenge(ch.id));
        chPills.appendChild(btn);
      });
    }
  }

  private setTourOpen(open: boolean): void {
    this.tourOpen = open;
    const panel = document.getElementById('tour-panel');
    const btn = document.getElementById('btn-tour');
    if (panel) panel.style.display = open ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', open);

    if (open) {
      if (this.tourMode === 'tour') {
        this.goToTourChapter(this.tourChapterIdx);
      } else {
        this.startChallenge(this.activeChallengeId);
      }
    }
  }

  private setTourMode(mode: 'tour' | 'challenges'): void {
    this.tourMode = mode;
    document.querySelectorAll<HTMLButtonElement>('#tour-mode-seg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    const guidedEl = document.getElementById('tour-view-guided');
    const chalEl = document.getElementById('tour-view-challenges');
    if (guidedEl) guidedEl.style.display = mode === 'tour' ? 'block' : 'none';
    if (chalEl) chalEl.style.display = mode === 'challenges' ? 'block' : 'none';

    if (this.tourOpen) {
      if (mode === 'tour') {
        this.goToTourChapter(this.tourChapterIdx);
      } else {
        this.startChallenge(this.activeChallengeId);
      }
    }
  }

  private goToTourChapter(index: number): void {
    this.cancelAutoTune();
    const clamped = ((index % ACOUSTIC_TOUR_CHAPTERS.length) + ACOUSTIC_TOUR_CHAPTERS.length) % ACOUSTIC_TOUR_CHAPTERS.length;
    this.tourChapterIdx = clamped;
    const ch = ACOUSTIC_TOUR_CHAPTERS[clamped];

    this.activePresetId = ch.presetId;
    this.config = buildTourChapterConfig(ch);

    document.querySelectorAll<HTMLButtonElement>('.preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.presetId === ch.presetId);
    });
    document.querySelectorAll<HTMLButtonElement>('.source-card').forEach((c) => {
      c.classList.toggle('active', c.dataset.source === ch.recommendedSource);
    });
    this.soundEngine.setSource(ch.recommendedSource);

    // Sync visualization layers curated for this exhibit chapter
    this.floorHeatmapEnabled = ch.viz.floorHeatmap;
    if (ch.viz.floorHeatmapMetric) {
      this.floorHeatmapMetric = ch.viz.floorHeatmapMetric;
    }
    (document.getElementById('lyr-floor-heatmap') as HTMLInputElement).checked = ch.viz.floorHeatmap;
    (document.getElementById('lyr-eigen') as HTMLInputElement).checked = ch.viz.eigenmodeHeatmap;
    (document.getElementById('lyr-rays') as HTMLInputElement).checked = ch.viz.rays;
    (document.getElementById('lyr-fdtd-wave') as HTMLInputElement).checked = ch.viz.fdtdWave;

    document
      .querySelectorAll<HTMLButtonElement>('#floor-heatmap-metric-seg button')
      .forEach((b) => b.classList.toggle('active', b.dataset.metric === this.floorHeatmapMetric));

    this.scene3d.setLayers({
      floorHeatmap: this.floorHeatmapEnabled,
      floorHeatmapMetric: this.floorHeatmapMetric,
      eigenmodeHeatmap: ch.viz.eigenmodeHeatmap,
      rays: ch.viz.rays,
      fdtdWave: ch.viz.fdtdWave,
    });

    this.setSpectralView(ch.viz.diagTab);
    this.syncControlsFromConfig();
    this.runSimulation(true);
    this.scene3d.animateCameraTo(ch.camera.position, ch.camera.target, 0.85);
    this.scene3d.emitWavefront(0.95, 0);

    // Update chapter card copy & dots
    document.getElementById('tour-chapter-counter')!.textContent = `Chapter ${clamped + 1} / ${ACOUSTIC_TOUR_CHAPTERS.length}`;
    document.getElementById('tour-concept-badge')!.textContent = ch.keyConcept;
    document.getElementById('tour-chapter-title')!.textContent = ch.title;
    document.getElementById('tour-chapter-narration')!.textContent = ch.narration;
    document.querySelectorAll<HTMLButtonElement>('#tour-chapter-dots .tour-dot-btn').forEach((d) => {
      d.classList.toggle('active', parseInt(d.dataset.idx!, 10) === clamped);
    });
  }

  private startChallenge(challengeId: ChallengeId): void {
    this.cancelAutoTune();
    const spec = ACOUSTIC_CHALLENGES.find((c) => c.id === challengeId) ?? ACOUSTIC_CHALLENGES[0];
    this.activeChallengeId = spec.id;
    this.activePresetId = spec.presetId;
    this.config = spec.buildInitialConfig();

    document.querySelectorAll<HTMLButtonElement>('.preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.presetId === spec.presetId);
    });

    // Clear floor heatmap distraction unless user turns it on
    this.floorHeatmapEnabled = false;
    (document.getElementById('lyr-floor-heatmap') as HTMLInputElement).checked = false;
    (document.getElementById('lyr-rays') as HTMLInputElement).checked = true;
    this.scene3d.setLayers({ floorHeatmap: false, rays: true });

    document.getElementById('challenge-title')!.textContent = spec.title;
    document.getElementById('challenge-objective')!.textContent = spec.objectiveText;
    this.syncChallengePillsUI();

    this.syncControlsFromConfig();
    this.runSimulation(true);
    this.scene3d.animateCameraTo(spec.camera.position, spec.camera.target, 0.75);
    this.scene3d.emitWavefront(0.9, 0);
  }

  private syncChallengePillsUI(): void {
    document
      .querySelectorAll<HTMLButtonElement>('#challenge-pills .challenge-pill-btn')
      .forEach((btn) => {
        const cid = btn.dataset.challengeId as ChallengeId;
        const spec = ACOUSTIC_CHALLENGES.find((c) => c.id === cid)!;
        const solved = this.solvedChallenges.has(cid);
        btn.classList.toggle('active', cid === this.activeChallengeId);
        btn.classList.toggle('passed', solved);
        btn.textContent = solved ? `✓ ${spec.shortTitle}` : spec.shortTitle;
      });
  }

  private updateChallengeLiveEvaluation(): void {
    if (!this.tourOpen || this.tourMode !== 'challenges' || !this.sim) return;
    const ev = evaluateAcousticChallenge(this.activeChallengeId, this.config, this.sim);
    const wasSolved = this.solvedChallenges.has(this.activeChallengeId);

    const scorePill = document.getElementById('challenge-score-pill')!;
    const fill = document.getElementById('challenge-meter-fill')!;
    const readout = document.getElementById('challenge-metric-readout')!;
    const feedback = document.getElementById('challenge-feedback')!;

    scorePill.textContent = ev.passed ? `✓ ${ev.score} / 100` : `${ev.score} / 100`;
    scorePill.classList.toggle('passed', ev.passed);
    fill.style.width = `${ev.score}%`;
    readout.textContent = ev.metricReadout;
    feedback.textContent = ev.feedback;

    if (ev.passed && !wasSolved) {
      this.solvedChallenges.add(this.activeChallengeId);
      this.syncChallengePillsUI();
      const spec = ACOUSTIC_CHALLENGES.find((c) => c.id === this.activeChallengeId);
      this.showToast(`Challenge Solved (100/100): ${spec?.title ?? ''}`);
    }
  }

  private clampActorsToRoom(): void {
    this.config.source = clampPointInsideRoom(this.config, this.config.source, 0.45);
    this.config.listener = clampPointInsideRoom(this.config, this.config.listener, 0.45);
    if (this.config.sources) {
      for (const s of this.config.sources) {
        s.position = clampPointInsideRoom(this.config, s.position, 0.45);
      }
      if (this.config.sources[0]) {
        this.config.source = { ...this.config.sources[0].position };
      }
    }
  }

  private syncSurfaceSelectors(): void {
    for (const s of BOUNDARY_SURFACES) {
      const matId = this.config.materials[s.id];
      const select = document.getElementById(`mat-${s.id}`) as HTMLSelectElement;
      const swatch = document.getElementById(`swatch-${s.id}`)!;
      if (select) select.value = matId;
      if (swatch) swatch.style.background = MATERIALS[matId].colorHex;
    }
    const baffleMat = document.getElementById('inp-baffle-mat') as HTMLSelectElement;
    if (baffleMat) baffleMat.value = this.config.baffle.material;
  }

  private syncYawSnapButtons(): void {
    const yawNorm = ((Math.round(this.config.listenerYawDeg) % 360) + 360) % 360;
    document.querySelectorAll<HTMLButtonElement>('#yaw-snap-seg button').forEach((btn) => {
      const target = parseInt(btn.dataset.yaw!, 10);
      const diff = Math.min(Math.abs(yawNorm - target), 360 - Math.abs(yawNorm - target));
      btn.classList.toggle('active', diff <= 8);
    });
  }

  private refreshFloorHeatmap(): void {
    const legend = document.getElementById('floor-heatmap-legend')!;
    if (!this.floorHeatmapEnabled || !this.sim) {
      this.scene3d.updateFloorHeatmap(null);
      legend.style.display = 'none';
      return;
    }

    const grid = computeFloorAcousticHeatmap(
      this.config,
      this.sim,
      this.floorHeatmapMetric,
      22,
      26
    );
    this.scene3d.updateFloorHeatmap(grid);

    legend.style.display = 'inline-flex';
    document.getElementById('hm-title')!.textContent = grid.label;
    if (grid.metric === 'sti') {
      document.getElementById('hm-min')!.textContent = grid.minVal.toFixed(2);
      document.getElementById('hm-max')!.textContent = `${grid.maxVal.toFixed(2)} STI`;
    } else {
      const fmt = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
      document.getElementById('hm-min')!.textContent = fmt(grid.minVal);
      document.getElementById('hm-max')!.textContent = `${fmt(grid.maxVal)} ${grid.unit}`;
    }
    const bar = document.getElementById('hm-bar')!;
    bar.className = `hm-bar ${grid.metric}`;
  }

  private syncPlayButtonUI(playing: boolean): void {
    const btnPlay = document.getElementById('btn-play');
    const playIcon = document.getElementById('play-icon');
    const playLabel = document.getElementById('play-label');
    if (btnPlay) btnPlay.classList.toggle('playing', playing);
    if (playIcon) playIcon.textContent = playing ? '■' : '▶';
    if (playLabel) playLabel.textContent = playing ? 'Stop' : 'Play';
  }

  private syncMicUI(active: boolean, statusMsg?: string): void {
    const btn = document.getElementById('btn-live-mic');
    const label = document.getElementById('mic-label');
    const statusEl = document.getElementById('custom-audio-status');
    if (btn) btn.classList.toggle('active', active);
    if (label) label.textContent = active ? 'Live' : 'Mic';
    if (statusEl) {
      if (statusMsg) {
        statusEl.style.display = 'block';
        statusEl.classList.toggle('error', !active);
        statusEl.textContent = statusMsg;
      } else if (!active && !this.soundEngine.hasCustomAudio()) {
        statusEl.style.display = 'none';
      }
    }
  }

  private pinSnapshot(slot: SnapshotSlot): void {
    const rir = this.soundEngine.latestRIR ?? this.soundEngine.updateRoomImpulse(this.sim);
    const preset = ARCHITECTURAL_PRESETS.find((p) => p.id === this.activePresetId);
    const label = preset?.shortName ?? 'Custom';
    this.comparator.pin(slot, label, this.config, this.sim, rir);
    this.syncComparatorUI();
    this.redrawCharts();
  }

  private toggleSnapshotAB(): void {
    const swapped = this.comparator.toggleSlot();
    if (!swapped) return;
    this.config = swapped.restoredConfig;
    this.sim = swapped.snapshot.sim;

    // Instant click-free 65ms crossfade to the pinned snapshot's precomputed stereo RIR
    this.soundEngine.loadPrecomputedRIR(swapped.snapshot.rir);
    drawRirWaveform(this.canvasRir, swapped.snapshot.rir);

    this.syncControlsFromConfig();
    this.scene3d.updateSimulation(this.config, this.sim);
    this.refreshFloorHeatmap();
    this.updateSelectedEigenmode();
    this.updateDiagnosticsUI();
    this.syncComparatorUI();
  }

  private syncComparatorUI(): void {
    const snapA = this.comparator.get('A');
    const snapB = this.comparator.get('B');
    const active = this.comparator.getActiveSlot();
    const hasBoth = this.comparator.hasBoth();
    const overlayOn = this.comparator.isOverlayEnabled();

    const btnA = document.getElementById('btn-pin-a') as HTMLButtonElement;
    const btnB = document.getElementById('btn-pin-b') as HTMLButtonElement;
    const btnSwitch = document.getElementById('btn-ab-toggle') as HTMLButtonElement;
    const btnOverlay = document.getElementById('btn-ab-overlay') as HTMLButtonElement;
    const badge = document.getElementById('ab-status-badge')!;
    const deltaStrip = document.getElementById('ab-delta-strip')!;

    btnA.classList.toggle('pinned', snapA !== null);
    btnA.textContent = snapA ? 'A ✓' : 'Pin A';
    btnB.classList.toggle('pinned', snapB !== null);
    btnB.textContent = snapB ? 'B ✓' : 'Pin B';

    btnSwitch.disabled = !this.comparator.hasAny();
    btnSwitch.classList.toggle('slot-a', active === 'A' && snapA !== null);
    btnSwitch.classList.toggle('slot-b', active === 'B' && snapB !== null);
    btnSwitch.textContent = hasBoth ? (active === 'A' ? 'A → B' : 'B → A') : 'A ↔ B';

    btnOverlay.disabled = !hasBoth;
    btnOverlay.classList.toggle('active', overlayOn);

    if (hasBoth && snapA && snapB) {
      badge.textContent = active ? `Active ${active} · A vs B` : 'A vs B Ready';
      const delta = this.comparator.getDelta()!;
      deltaStrip.style.display = 'grid';

      const dRt = document.getElementById('delta-rt60')!;
      dRt.textContent = `ΔRT ${delta.deltaRt60Mid >= 0 ? '+' : ''}${delta.deltaRt60Mid.toFixed(2)}s`;
      dRt.className = 'ab-delta-chip ' + (delta.deltaRt60Mid < -0.05 ? 'pos' : delta.deltaRt60Mid > 0.05 ? 'neg' : '');

      const dC80 = document.getElementById('delta-c80')!;
      dC80.textContent = `ΔC80 ${delta.deltaC80 >= 0 ? '+' : ''}${delta.deltaC80.toFixed(1)}`;
      dC80.className = 'ab-delta-chip ' + (delta.deltaC80 > 0.2 ? 'pos' : delta.deltaC80 < -0.2 ? 'neg' : '');

      const dSti = document.getElementById('delta-sti')!;
      dSti.textContent = `ΔSTI ${delta.deltaSti >= 0 ? '+' : ''}${delta.deltaSti.toFixed(2)}`;
      dSti.className = 'ab-delta-chip ' + (delta.deltaSti > 0.01 ? 'pos' : delta.deltaSti < -0.01 ? 'neg' : '');
    } else if (snapA || snapB) {
      badge.textContent = snapA ? 'A pinned · Pin B' : 'B pinned · Pin A';
      deltaStrip.style.display = 'none';
    } else {
      badge.textContent = 'Pin A & B';
      deltaStrip.style.display = 'none';
    }
  }

  private redrawCharts(): void {
    const overlay = this.comparator.getOverlayPair();
    const edcLegend = document.getElementById('edc-legend');
    const rt60Legend = document.getElementById('rt60-legend');

    if (overlay) {
      if (edcLegend) {
        edcLegend.innerHTML =
          '<span class="lg-ab-a">┄ A</span><span class="lg-ab-b">━ B</span>';
      }
      if (rt60Legend) {
        rt60Legend.innerHTML =
          '<span class="lg-ab-a">┄ A</span> · <span class="lg-ab-b">■ B</span>';
      }
    } else {
      if (edcLegend) {
        edcLegend.innerHTML =
          '<span class="lg-dot low">Low</span><span class="lg-dot mid">Mid</span><span class="lg-dot high">High</span>';
      }
      if (rt60Legend) {
        rt60Legend.textContent = '■ Eyring · ◆ Sabine';
      }
    }

    drawEdcChart(this.canvasEdc, this.sim, overlay);
    if (this.spectralView === 'csd') {
      drawCsdWaterfallChart(this.canvasTf, this.sim);
    } else if (this.spectralView === 'fdtd') {
      drawFdtdProbeChart(this.canvasTf, this.scene3d.getFdtdProbeSnapshot());
    } else if (this.spectralView === 'gonio') {
      drawStereoGoniometer(this.canvasTf, {
        sim: this.sim,
        rir: this.soundEngine.latestRIR,
        liveStereo: this.soundEngine.getStereoTimeDomainData(),
      });
    } else {
      drawTransferFunctionChart(this.canvasTf, this.sim);
    }
    drawRt60Chart(this.canvasRt60, this.sim, overlay);
  }

  private syncReadoutsFromConfig(): void {
    const c = this.config;
    const yawNorm = ((Math.round(c.listenerYawDeg) % 360) + 360) % 360;
    const splayDeg = Math.round(getWallSplayDeg(c));
    document.getElementById('val-width')!.textContent = `${c.width.toFixed(1)} m`;
    document.getElementById('val-height')!.textContent = `${c.height.toFixed(1)} m`;
    document.getElementById('val-length')!.textContent = `${c.length.toFixed(1)} m`;
    document.getElementById('val-rise')!.textContent = `${c.ceilingRise.toFixed(1)} m`;
    document.getElementById('val-splay')!.textContent = splayDeg > 0 ? `${splayDeg}° Fan` : '0°';
    document.getElementById('dim-summary')!.textContent = `${c.width.toFixed(0)} × ${c.height.toFixed(0)} × ${c.length.toFixed(0)} m`;

    document.getElementById('val-baffle-x')!.textContent = `${Math.round(c.baffle.xNorm * 100)}%`;
    document.getElementById('val-baffle-z')!.textContent = `${Math.round(c.baffle.zNorm * 100)}%`;
    document.getElementById('val-baffle-angle')!.textContent = `${Math.round(c.baffle.angleDeg)}°`;
    document.getElementById('val-baffle-w')!.textContent = `${Math.round(c.baffle.widthFrac * 100)}%`;
    if (this.headSweepActive) {
      const signed = yawNorm > 180 ? yawNorm - 360 : yawNorm;
      document.getElementById('val-yaw')!.textContent = `${signed >= 0 ? '+' : ''}${signed}°`;
    } else {
      document.getElementById('val-yaw')!.textContent = `${yawNorm}°`;
    }

    document.getElementById('coord-lst')!.textContent = `${c.listener.x.toFixed(1)}, ${c.listener.y.toFixed(1)}, ${c.listener.z.toFixed(1)}`;
  }

  private syncControlsFromConfig(): void {
    const c = this.config;
    const yawNorm = ((Math.round(c.listenerYawDeg) % 360) + 360) % 360;
    (document.getElementById('inp-width') as HTMLInputElement).value = String(c.width);
    (document.getElementById('inp-height') as HTMLInputElement).value = String(c.height);
    (document.getElementById('inp-length') as HTMLInputElement).value = String(c.length);
    (document.getElementById('inp-rise') as HTMLInputElement).value = String(c.ceilingRise);
    (document.getElementById('inp-splay') as HTMLInputElement).value = String(
      Math.round(getWallSplayDeg(c))
    );
    (document.getElementById('inp-coupled-chamber') as HTMLInputElement).checked =
      isCoupledChamberEnabled(c);
    (document.getElementById('inp-yaw') as HTMLInputElement).value = String(yawNorm);
    this.syncYawSnapButtons();

    document.querySelectorAll<HTMLButtonElement>('#ceiling-style-seg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.style === c.ceilingStyle);
    });
    document.getElementById('row-ceiling-rise')!.style.display =
      c.ceilingStyle === 'flat' ? 'none' : 'block';

    // Sync M13 Modular Treatments
    const tr = getTreatments(c);
    (document.getElementById('inp-treat-basstraps') as HTMLInputElement).checked = tr.cornerBassTraps;
    (document.getElementById('inp-treat-cloud') as HTMLInputElement).checked = tr.ceilingCloud;
    (document.getElementById('inp-treat-qrd') as HTMLInputElement).checked = tr.qrdDiffuser;

    // Sync M15 Ambient HVAC Noise Criterion
    const activeNc = getNoiseCriterion(c);
    document.querySelectorAll<HTMLButtonElement>('#hvac-nc-seg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nc === activeNc);
    });

    const baffleCheck = document.getElementById('inp-baffle-enabled') as HTMLInputElement;
    baffleCheck.checked = c.baffle.enabled;
    document
      .getElementById('baffle-controls')!
      .classList.toggle('disabled', !c.baffle.enabled);
    (document.getElementById('inp-baffle-x') as HTMLInputElement).value = String(
      Math.round(c.baffle.xNorm * 100)
    );
    (document.getElementById('inp-baffle-z') as HTMLInputElement).value = String(
      Math.round(c.baffle.zNorm * 100)
    );
    (document.getElementById('inp-baffle-angle') as HTMLInputElement).value = String(
      Math.round(c.baffle.angleDeg)
    );
    (document.getElementById('inp-baffle-w') as HTMLInputElement).value = String(
      Math.round(c.baffle.widthFrac * 100)
    );

    this.syncSurfaceSelectors();
    this.syncReadoutsFromConfig();
    this.renderEnsembleList();
  }

  private runSimulation(immediateRir: boolean): void {
    const simStartMs = performance.now();
    this.sim = simulateRoomAcoustics(this.config, {
      maxImageOrder: 3,
      stochasticRays: 76,
      includeAirAbsorption: true,
    });
    this.perfTracker.recordRayTraceMs(performance.now() - simStartMs);

    // M28: Continuously sync 4-instrument Spatial Quartet stereo panning & distance gains
    this.soundEngine.updateSpatialPositions(computeQuartetChannelPans(this.config, this.sim));

    this.scene3d.updateSimulation(this.config, this.sim);
    this.refreshFloorHeatmap();
    this.updateSelectedEigenmode();
    this.updateDiagnosticsUI();

    if (this.rirUpdateTimer !== null) {
      window.clearTimeout(this.rirUpdateTimer);
      this.rirUpdateTimer = null;
    }

    const rebuildRir = () => {
      const rir = this.soundEngine.updateRoomImpulse(this.sim);
      drawRirWaveform(this.canvasRir, rir);
      if (this.spectralView === 'gonio') {
        drawStereoGoniometer(this.canvasTf, {
          sim: this.sim,
          rir,
          liveStereo: this.soundEngine.getStereoTimeDomainData(),
        });
        this.syncSpectralBadge();
      }
      if (this.perfHudOpen) {
        this.updatePerfHud();
      }
    };

    if (immediateRir) {
      rebuildRir();
    } else {
      this.rirUpdateTimer = window.setTimeout(rebuildRir, 75);
    }
  }

  private syncSelectedModeToFdtd(mode: EigenMode): void {
    let freq = Math.max(18, mode.frequency);
    // For huge halls with sub-55 Hz fundamentals, drive the octave harmonic so FDTD ripples & probe FFT resolve briskly
    while (freq < 55) freq *= 2;
    this.selectedModeFreqHz = freq;
    const freqBadge = document.getElementById('fdtd-freq-badge');
    if (freqBadge) {
      freqBadge.textContent = `${Math.round(this.selectedModeFreqHz)} Hz`;
    }
    this.scene3d.setFdtdExcitation(
      this.fdtdWaveform,
      this.selectedModeFreqHz,
      this.fdtdWaveform !== 'gaussian'
    );
  }

  private updateSelectedEigenmode(): void {
    const modes = this.sim.eigenmodes;
    if (modes.length === 0) return;

    let selected: EigenMode | undefined = modes.find(
      (m) => `${m.nx},${m.ny},${m.nz}` === this.selectedModeKey
    );
    if (!selected) {
      selected = modes[Math.min(3, modes.length - 1)];
      this.selectedModeKey = `${selected.nx},${selected.ny},${selected.nz}`;
    }

    this.scene3d.setSelectedEigenmode(selected);
    this.syncSelectedModeToFdtd(selected);
    document.getElementById('active-mode-badge')!.textContent = `${selected.label} · ${selected.frequency.toFixed(1)} Hz`;
    this.renderEigenmodeList(modes);
  }

  private renderEigenmodeList(modes: EigenMode[]): void {
    const list = document.getElementById('eigen-list')!;
    list.innerHTML = '';

    for (const mode of modes.slice(0, 18)) {
      const key = `${mode.nx},${mode.ny},${mode.nz}`;
      const row = document.createElement('div');
      row.className = 'eigen-row' + (key === this.selectedModeKey ? ' active' : '');
      const shortBadge =
        mode.type === 'axial' ? 'AXIAL' : mode.type === 'tangential' ? 'TANG' : 'OBLIQ';

      row.innerHTML = `
        <span class="eigen-idx">${mode.label}</span>
        <span class="eigen-freq">${mode.frequency.toFixed(1)} Hz</span>
        <span class="eigen-badge ${mode.type}" title="${mode.type} mode">${shortBadge}</span>
        <div class="coupling-bar" title="Source-Listener Modal Coupling ${Math.round(mode.coupling * 100)}%">
          <div class="coupling-fill" style="width:${Math.max(8, Math.round(mode.coupling * 100))}%"></div>
        </div>
        <button class="audition-btn" title="Audition ${mode.frequency.toFixed(1)} Hz standing-wave mode">♪</button>
      `;

      row.addEventListener('click', () => {
        this.selectedModeKey = key;
        this.scene3d.setSelectedEigenmode(mode);
        this.syncSelectedModeToFdtd(mode);
        document.getElementById('active-mode-badge')!.textContent = `${mode.label} · ${mode.frequency.toFixed(1)} Hz`;
        list.querySelectorAll('.eigen-row').forEach((r) => r.classList.remove('active'));
        row.classList.add('active');
      });

      const audBtn = row.querySelector('.audition-btn')!;
      audBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.selectedModeKey = key;
        this.scene3d.setSelectedEigenmode(mode);
        this.syncSelectedModeToFdtd(mode);
        document.getElementById('active-mode-badge')!.textContent = `${mode.label} · ${mode.frequency.toFixed(1)} Hz`;
        list.querySelectorAll('.eigen-row').forEach((r) => r.classList.remove('active'));
        row.classList.add('active');
        void this.soundEngine.auditionEigenmode(mode.frequency);
      });

      list.appendChild(row);
    }
  }

  private updateDiagnosticsUI(): void {
    const m = this.sim.metrics;
    const iso = m.iso3382;
    document.getElementById('kpi-eyring')!.textContent = `${m.eyringMid.toFixed(2)} s`;
    document.getElementById('kpi-sabine')!.textContent = `Sabine ${m.sabineMid.toFixed(2)} s`;
    document.getElementById('kpi-c80')!.textContent = `${m.clarityC80 >= 0 ? '+' : ''}${m.clarityC80.toFixed(1)} dB`;
    document.getElementById('kpi-d50')!.textContent = `D50 ${Math.round(m.definitionD50)}%`;
    document.getElementById('kpi-vol')!.textContent = `${Math.round(m.volume).toLocaleString()} m³`;
    document.getElementById('kpi-schroeder')!.innerHTML = `f<sub>s</sub> ${Math.round(m.schroederFreq)} Hz`;
    document.getElementById('kpi-direct')!.textContent = `${m.directDistance.toFixed(1)} m`;
    document.getElementById('kpi-edt')!.textContent = m.coupledChamber
      ? `EDT ${m.edt.toFixed(1)} · T30 ${m.t30.toFixed(1)}s`
      : `EDT ${m.edt.toFixed(2)} s`;

    // M26: Full ISO 3382-1 Concert Hall Metrics Drawer
    const slopeBadge = document.getElementById('iso-slope-badge')!;
    slopeBadge.textContent = m.coupledChamber
      ? `2-Slope ${iso.t30ToEdtRatio.toFixed(1)}×`
      : `T30/EDT ${iso.t30ToEdtRatio.toFixed(2)}×`;
    slopeBadge.classList.toggle('coupled', m.coupledChamber || iso.t30ToEdtRatio > 1.25);

    document.getElementById('iso-edt-t30')!.textContent = `${iso.edt.toFixed(1)} / ${iso.t30.toFixed(1)}s`;
    document.getElementById('iso-slope-sub')!.textContent = m.coupledChamber
      ? 'Double-slope'
      : 'Single slope';
    document.getElementById('iso-br')!.textContent = iso.bassRatio.toFixed(2);
    document.getElementById('iso-br-sub')!.textContent =
      iso.bassRatio >= 1.15 ? 'Warm bass' : iso.bassRatio >= 0.92 ? 'Balanced' : 'Lean bass';
    document.getElementById('iso-bril')!.textContent = iso.brilliance.toFixed(2);
    document.getElementById('iso-st1')!.textContent = `${iso.stageSupportST1.toFixed(1)} dB`;
    document.getElementById('iso-lf80')!.textContent = iso.lateralEnergyFractionLF80.toFixed(2);
    document.getElementById('iso-iacc')!.textContent = iso.iaccEarly.toFixed(2);
    document.getElementById('iso-asw-sub')!.textContent = `ASW ${iso.apparentSourceWidth.toFixed(2)}`;

    // M15: Live Speech Transmission Index (STI / RASTI) & HVAC Ambient Noise readout
    document.getElementById('kpi-sti')!.textContent = m.sti.toFixed(2);
    const stiBadge = document.getElementById('kpi-sti-rating')!;
    stiBadge.textContent = m.stiRating;
    stiBadge.className = `sti-badge ${m.stiRating.toLowerCase()}`;
    document.getElementById('kpi-rasti')!.textContent = `RASTI ${m.rasti.toFixed(2)} · ${m.ambientNoiseDba} dBA`;

    this.syncSpectralBadge();

    // M08: Live Binaural HRTF Telemetry
    const hrtf = m.directBinauralCues;
    const itdMs = hrtf.itdSec * 1000;
    const azDeg = Math.round((hrtf.azimuthRad * 180) / Math.PI);
    const elDeg = Math.round((hrtf.elevationRad * 180) / Math.PI);
    document.getElementById('hrtf-itd')!.textContent = `${itdMs >= 0 ? '+' : ''}${itdMs.toFixed(2)} ms`;
    document.getElementById('hrtf-pinna')!.textContent = `${(hrtf.pinnaNotchHz / 1000).toFixed(1)} kHz`;
    document.getElementById('hrtf-angles')!.textContent = `${azDeg}° / ${elDeg >= 0 ? '+' : ''}${elDeg}°`;

    // M12: Dome Caustic Focus Badge
    const causticBadge = document.getElementById('dome-caustic-badge')!;
    if (this.sim.domeCaustic.active) {
      causticBadge.style.display = 'inline-block';
      causticBadge.textContent = `Focus +${this.sim.domeCaustic.focusingGainDb.toFixed(1)} dB`;
    } else {
      causticBadge.style.display = 'none';
    }

    // Visual QA Polish #2 / M13: Dynamic Mid/High Effective Scattering Badge
    const scatBadge = document.getElementById('treat-scatter-badge')!;
    const scatPct = Math.round(m.midHighScattering * 100);
    const hasActiveTreatments =
      m.treatments.qrdDiffuser || m.treatments.ceilingCloud || m.treatments.cornerBassTraps || m.wallSplayDeg > 0;
    scatBadge.textContent = `Scat ${scatPct}%`;
    scatBadge.classList.toggle('boosted', hasActiveTreatments);

    this.syncReadoutsFromConfig();

    const preset = ARCHITECTURAL_PRESETS.find((p) => p.id === this.activePresetId);
    const losLabel = m.directOccluded ? 'Baffle occluded' : 'Direct LOS clear';
    const srcLabel = m.activeSourceCount > 1 ? ` · ${m.activeSourceCount}× Ensemble` : '';
    const fanLabel = m.wallSplayDeg > 0 ? ` · ${Math.round(m.wallSplayDeg)}° Fan` : '';
    const coupledLabel = m.coupledChamber ? ` · Coupled 2-Slope` : '';
    const focusLabel = this.sim.domeCaustic.active
      ? ` · Caustic +${this.sim.domeCaustic.focusingGainDb.toFixed(1)} dB`
      : '';
    document.getElementById('status-line')!.textContent = `${preset?.shortName ?? 'Custom'}${fanLabel}${coupledLabel}${srcLabel}${focusLabel} · STI ${m.sti.toFixed(2)} (${m.stiRating}) · ${losLabel}`;

    this.redrawCharts();
    this.updateChallengeLiveEvaluation();
  }

  private fdtdChartTimer: number | null = null;
  private gonioLiveTimer: number | null = null;

  /** M27: Toggle animated Binaural Head-Tracking Auto-Sweep (-60° ↔ +60°) */
  private setHeadSweepActive(active: boolean): void {
    this.headSweepActive = active;
    const btn = document.getElementById('btn-sweep-head');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.textContent = active ? '■ Sweeping' : '⇄ Sweep Head';
    }
    if (active) {
      this.headSweepPhase = 0;
      this.headSweepLastSimMs = 0;
      this.headSweepLastRirMs = 0;
      // Ensure orbit mode so 3D head turn is clearly visible
      this.scene3d.setCameraMode('orbit');
      this.syncCameraModeUI('orbit');
    } else {
      // Finalize cleanly at current yaw
      this.syncReadoutsFromConfig();
      this.runSimulation(true);
    }
  }

  /** M29: Refresh Real-Time WebGL & DSP Performance Telemetry HUD */
  private updatePerfHud(): void {
    if (!this.perfHudOpen) return;
    const gl = this.scene3d.getRenderTelemetry();
    const dsp = this.soundEngine.getAudioTelemetry();
    const snap = this.perfTracker.getSnapshot({
      drawCalls: gl.drawCalls,
      triangles: gl.triangles,
      fdtdStepsPerSec: gl.fdtdStepsPerSec,
      rirDurationSec: dsp.rirDurationSec,
      rirSamples: dsp.rirSamples,
      sampleRate: dsp.sampleRate,
      audioLatencyMs: dsp.audioLatencyMs,
    });

    const fpsEl = document.getElementById('perf-fps');
    if (fpsEl) fpsEl.textContent = `${Math.round(snap.fps)} FPS`;
    const frameEl = document.getElementById('perf-frame');
    if (frameEl) frameEl.textContent = `${snap.avgFrameMs.toFixed(1)} ms`;
    const drawsEl = document.getElementById('perf-draws');
    if (drawsEl) {
      const kTri = snap.triangles >= 1000 ? `${(snap.triangles / 1000).toFixed(1)}kΔ` : `${snap.triangles}Δ`;
      drawsEl.textContent = `${snap.drawCalls} · ${kTri}`;
    }
    const rayEl = document.getElementById('perf-ray');
    if (rayEl) rayEl.textContent = `${snap.rayTraceMs.toFixed(1)} ms`;
    const fdtdEl = document.getElementById('perf-fdtd');
    if (fdtdEl) fdtdEl.textContent = snap.fdtdStepsPerSec > 0 ? `${snap.fdtdStepsPerSec} /s` : 'Idle';
    const rirEl = document.getElementById('perf-rir');
    if (rirEl) {
      const kSmp = snap.rirSamples >= 1000 ? `${Math.round(snap.rirSamples / 1000)}k` : `${snap.rirSamples}`;
      const latPart = snap.audioLatencyMs > 0.1 ? ` · ${snap.audioLatencyMs.toFixed(0)}ms` : '';
      rirEl.textContent = `${snap.rirDurationSec.toFixed(2)}s · ${kSmp} smp${latPart}`;
    }

    drawPerfSparkline(this.canvasPerfSpark, snap.frameTimesMs);
  }

  private startMeterAndAmbientLoop(): void {
    let lastVuPct = -1;
    let lastTickMs = performance.now();
    const tick = (nowMs: number) => {
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - lastTickMs) / 1000));
      lastTickMs = nowMs;

      // M29: Record live frame interval for FPS & sparkline telemetry
      this.perfTracker.recordFrame(nowMs);

      // M27: Animated Binaural Head-Tracking Auto-Sweep (-60° ↔ +60° smooth sinusoidal cycle)
      if (this.headSweepActive) {
        this.headSweepPhase += dtSec * ((Math.PI * 2) / 6.0);
        const yawSigned = 60 * Math.sin(this.headSweepPhase);
        const yawNorm = ((yawSigned % 360) + 360) % 360;
        this.config.listenerYawDeg = yawNorm;
        this.scene3d.setListenerYaw(yawNorm);

        const inpYaw = document.getElementById('inp-yaw') as HTMLInputElement | null;
        if (inpYaw) inpYaw.value = String(Math.round(yawNorm));
        const valYaw = document.getElementById('val-yaw');
        if (valYaw) valYaw.textContent = `${yawSigned >= 0 ? '+' : ''}${Math.round(yawSigned)}°`;
        this.syncYawSnapButtons();

        // Update acoustics, HRTF telemetry, Quartet panning & goniometer cleanly without starving WebGL
        if (nowMs - this.headSweepLastSimMs >= 220) {
          this.headSweepLastSimMs = nowMs;
          const doImmediateRir = nowMs - this.headSweepLastRirMs >= 440;
          if (doImmediateRir) this.headSweepLastRirMs = nowMs;
          this.runSimulation(doImmediateRir);
        }
      }

      const level = this.soundEngine.getOutputLevel();
      this.scene3d.setAudioLevel(level);
      const pct = Math.min(100, Math.round(level * 100));
      if (pct !== lastVuPct) {
        lastVuPct = pct;
        this.vuFill.style.width = `${pct}%`;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    // M25 & M29: Refresh live FDTD virtual probe FFT and Perf Telemetry HUD at ~4 Hz without starving WebGL
    this.fdtdChartTimer = window.setInterval(() => {
      if (this.spectralView === 'fdtd' && this.scene3d.isFdtdRunning()) {
        const probe = this.scene3d.getFdtdProbeSnapshot();
        drawFdtdProbeChart(this.canvasTf, probe);
        this.syncSpectralBadge();
      }
      if (this.perfHudOpen) {
        this.updatePerfHud();
      }
    }, 240);

    // M27: Refresh Stereo Lissajous Goniometer smoothly at ~10 Hz when live audio is playing
    this.gonioLiveTimer = window.setInterval(() => {
      if (this.spectralView === 'gonio' && this.sim && (this.soundEngine.playing || this.headSweepActive)) {
        drawStereoGoniometer(this.canvasTf, {
          sim: this.sim,
          rir: this.soundEngine.latestRIR,
          liveStereo: this.soundEngine.getStereoTimeDomainData(),
        });
        this.syncSpectralBadge();
      }
    }, 95);

    // Subtle ambient wavefront pulse rotating through active ensemble sources when audio is stopped
    this.idlePulseTimer = window.setInterval(() => {
      if (!this.soundEngine.playing) {
        const count = Math.max(1, this.sim?.metrics.activeSourceCount ?? 1);
        this.scene3d.emitWavefront(0.55, this.idlePulseSourceCursor++ % count);
      }
    }, 3600);
  }

  public dispose(): void {
    this.cancelAutoTune();
    this.headSweepActive = false;
    if (this.fdtdChartTimer !== null) window.clearInterval(this.fdtdChartTimer);
    if (this.gonioLiveTimer !== null) window.clearInterval(this.gonioLiveTimer);
    if (this.idlePulseTimer !== null) window.clearInterval(this.idlePulseTimer);
    this.soundEngine.stopLoop();
    this.soundEngine.stopLiveMic();
    this.scene3d.dispose();
  }
}

new ResonanceArchitectApp();
