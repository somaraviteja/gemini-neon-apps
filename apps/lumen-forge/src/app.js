/**
 * LumenForge — Main Interactive Application Controller
 *
 * Connects the analytical spectral ray tracer, Schott Sellmeier catalog,
 * virtual camera sensor & bokeh diagnostics, optical bench renderer,
 * direct canvas manipulation, and element foundry inspector.
 */

import { GLASS_LIST, glassSpecs, FRAUNHOFER } from './sellmeier.js';
import {
  COATING_MATERIAL_LIST,
  COATING_RECIPES,
  normalizeCoatingId,
  cloneCoatingLayers,
  resolveCoatingStack,
  layerPhysicalThicknessNm,
  computeCoatingSpectrum,
  renderCoatingSpectrumCanvas,
} from './coatings.js';
import {
  DIFFRACTIVE_ABBE_D,
  zonePlateFocalLength,
  normalizeDiffractionOrders,
} from './diffractive.js';
import {
  grinPitch,
  grinQuarterPitch,
  mirageMaxTurningAngleDeg,
  evaluateGrinField,
  normalizeGrinSurface,
  airRefractiveIndex,
} from './grin.js';
import {
  traceOpticalSystem,
  computeAsphericDeparture,
  optimizeSurfaceAsphereForSA,
  normalizeAsphere,
  safeHalfAperture,
} from './raytracer.js';
import {
  computeParaxialABCD,
  computeOpticalDiagnostics,
  renderVirtualBokehPreview,
  renderSpotDiagram,
  renderMultiFieldSpotDiagram,
  renderFieldCurvatureChart,
  renderLCAChart,
  renderMTFChart,
} from './sensor.js';
import { analyze3DOpticalSystem } from './skew-raytracer.js';
import {
  SEIDEL_TERMS,
  computeSeidelAberrations,
  computeMultiFieldRayFans,
  formatSeidelValue,
  renderSeidelBarChart,
  renderRayFanChart,
} from './seidel.js';
import {
  computePolychromaticWavePSF,
  renderWavePSFCanvas,
  renderPupilOPDCanvas,
  renderWaveMTFCanvas,
} from './diffraction-fft.js';
import { DLS_PRESETS, createDLSOptimizerSession } from './optimizer.js';
import {
  BARREL_MATERIALS,
  TOLERANCE_GRADES,
  analyzeThermalPerformance,
  runToleranceMonteCarlo,
  renderThermalFocusChart,
  renderToleranceHistogramCanvas,
} from './tolerance.js';
import { PRESETS, GRIN_PRESET, getPresetById } from './presets.js';
import {
  exportPrescriptionJSON,
  exportZemaxZMX,
  importOpticalPrescription,
  BUILTIN_ZMX_PRESCRIPTIONS,
} from './prescription-io.js';
import {
  LensCameraSimulator,
  extractLensFieldProfile,
  normalizeCameraScene,
} from './camera-sim.js';
import { OpticalBenchRenderer } from './renderer.js';

let elementCounter = 1;

export class LumenForgeApp {
  constructor(root = document) {
    this.root = root;
    this.benchCanvas = root.getElementById('bench-canvas');
    this.bokehCanvas = root.getElementById('bokeh-canvas');
    this.cameraModalCanvas = root.getElementById('camera-modal-canvas');
    this.spotCanvas = root.getElementById('spot-canvas');
    this.lcaCanvas = root.getElementById('lca-canvas');
    this.mtfCanvas = root.getElementById('mtf-canvas');
    this.spotMultiCanvas = root.getElementById('spot-multi-canvas');
    this.astigCanvas = root.getElementById('astig-canvas');
    this.lcaFullCanvas = root.getElementById('lca-full-canvas');
    this.mtfFullCanvas = root.getElementById('mtf-full-canvas');
    this.wavePsfCanvas = root.getElementById('wave-psf-canvas');
    this.waveOpdCanvas = root.getElementById('wave-opd-canvas');
    this.waveMtfCanvas = root.getElementById('wave-mtf-canvas');
    this.seidelBarCanvas = root.getElementById('seidel-bar-canvas');
    this.rayFanTanCanvas = root.getElementById('rayfan-tan-canvas');
    this.rayFanSagCanvas = root.getElementById('rayfan-sag-canvas');
    this.dlsSparkCanvas = root.getElementById('dls-spark-canvas');
    this.coatSpecCanvas = root.getElementById('coat-spec-canvas');
    this.tolThermalCanvas = root.getElementById('tol-thermal-canvas');
    this.tolHistCanvas = root.getElementById('tol-hist-canvas');

    this.renderer = new OpticalBenchRenderer(this.benchCanvas);
    this.cameraSim = new LensCameraSimulator();
    this.rafPending = false;
    this._skewCacheKey = null;
    this._skewCacheVal = null;
    this._waveCacheKey = null;
    this._waveCacheVal = null;
    this._seidelCacheKey = null;
    this._seidelCacheVal = null;
    this._fieldProfileCacheKey = null;
    this._fieldProfileCacheVal = null;

    this.seidelUI = {
      unitMode: 'seidel', // 'seidel' (mm) | 'waves' (λ)
      isolateTerm: null,  // null | 'S1'..'CT'
      hoverCol: -1,
      pinnedCol: -1,
    };

    this.cameraUI = {
      splitPos: 0,
      modalOpen: false,
    };

    this.coatUI = {
      collapsed: false,
      angleDeg: 0,
    };

    this.zmxUI = {
      open: false,
      tab: 'import',
      exportFormat: 'zmx',
    };

    this.tolUI = {
      open: false,
      temperatureC: 20,
      barrelId: 'aluminum',
      gradeId: 'precision',
      trials: 100,
      compensateFocus: false,
      seed: 20260419,
      lastThermal: null,
      lastMC: null,
    };

    this.dls = {
      collapsed: false,
      preset: 'achromat',
      targetEfl: null,
      optimizeSpacings: true,
      optimizeAspheres: false,
      running: false,
      session: null,
      timerId: null,
      history: [],
      undoSnapshot: null,
      statusMsg: '',
      statusOk: true,
    };

    this.state = {
      presetId: 'double-gauss',
      customName: null,
      customSubtitle: null,
      customViewBounds: null,
      elements: [],
      compareElements: null,
      splitBaselineElements: null,
      hybridBeamHeight: null,
      primaryBeamHeight: null,
      compareMode: 'coating', // 'coating' | 'achromat' | 'doe'
      compareView: 'primary', // 'primary' | 'alt' | 'split'
      splitCompare: false,
      primaryCoatingOverride: null,
      sensorX: 85.5,
      source: {},
      opticsHints: {
        apertureBlades: 9,
        anamorphicSqueeze: 1.0,
        petzvalSwirl: 0.24,
        bokehScene: 'night-city',
      },
      showGhosts: true,
      boostGhosts: false,
      showSkewFan: false,
      diagTab: 'overview',
      skewFieldDeg: 0,
      waveApertureShape: 'polygon', // 'polygon' | 'circle' | 'annular'
      waveStoppedDown: false,
      hdrCaustics: true,
      hdrExposure: 1.0,
      toneMapMode: 'aces',
      selectedElementId: null,
      asphereSurfaceIdx: 1,
      asphereStatusMsg: '',
      hoveredElementId: null,
      draggingKind: null,
      dragStartWorld: null,
      dragStartScreen: null,
      dragInitialPos: null,
    };

    this.lastTrace = null;
    this.lastDiagnostics = null;

    this._initPresetBar();
    this._bindToolbarControls();
    this._bindSeidelControls();
    this._bindCameraControls();
    this._bindDLSControls();
    this._bindCoatingControls();
    this._bindPrescriptionModal();
    this._bindThermalToleranceModal();
    this._syncHDRControls();
    this._syncDiagnosticsUI();
    this._bindCanvasInteractions();
    this._bindResize();

    // Load initial iconic preset straight into an illuminated spectral optical scene!
    this.loadPreset('double-gauss');
  }

  _getEditableElements() {
    if (this.state.compareMode === 'grin') {
      if (this.state.compareView === 'alt' && this.state.compareElements) {
        return this.state.compareElements;
      }
      if (this.state.compareView === 'split' && this.state.splitBaselineElements) {
        return this.state.splitBaselineElements;
      }
      return this.state.elements;
    }
    if (this.state.compareMode === 'doe' && this.state.compareElements && this.state.compareView !== 'primary') {
      return this.state.compareElements;
    }
    return this.state.elements;
  }

  _defaultSurfaceIdxForElement(el) {
    if (!el) return 1;
    if (el.type === 'lens') {
      const hasS1 = Math.abs(el.k1 || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph1));
      const hasS2 = Math.abs(el.k2 || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph2));
      if (!hasS1 && hasS2) return 2;
      return 1;
    }
    if (el.type === 'doublet') {
      const hasS1 = Math.abs(el.k1 || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph1));
      const hasS3 = Math.abs(el.k3 || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph3));
      if (!hasS1 && hasS3) return 3;
      return 1;
    }
    return 1;
  }

  loadPreset(presetId) {
    this.stopDLSOptimization();
    const preset = getPresetById(presetId);
    this.state.presetId = preset.id;
    this.state.customName = null;
    this.state.customSubtitle = null;
    this.state.customViewBounds = null;
    this.state.elements = preset.elements;
    this.state.compareElements = preset.compareElements || null;
    this.state.splitBaselineElements = preset.splitBaselineElements || null;
    this.state.hybridBeamHeight = preset.hybridBeamHeight || null;
    this.state.primaryBeamHeight = preset.source?.beamHeight ?? 30;
    this.state.grinModeConfigs = preset.compareMode === 'grin'
      ? {
          primary: { source: { ...preset.source }, sensorX: preset.sensorX },
          alt: { source: { ...(preset.desertSource || preset.source) }, sensorX: preset.desertSensorX ?? 136 },
          split: { source: { ...(preset.arcticSource || preset.source) }, sensorX: preset.arcticSensorX ?? 136 },
        }
      : null;
    this.state.compareMode = preset.compareMode || 'coating';
    this.state.compareView = 'primary';
    this.state.splitCompare = false;
    this.state.primaryCoatingOverride = null;
    const keepUploadedPhoto = this.state.opticsHints?.bokehScene === 'photo' && this.cameraSim?.hasUploadedPhoto();
    this.state.sensorX = preset.sensorX;
    this.state.source = { ...preset.source };
    this.state.opticsHints = {
      ...preset.opticsHints,
      bokehScene: keepUploadedPhoto ? 'photo' : normalizeCameraScene(preset.opticsHints?.bokehScene),
    };
    this.state.selectedElementId = preset.elements[0]?.id || null;
    this.state.asphereSurfaceIdx = this._defaultSurfaceIdxForElement(preset.elements[0]);
    this.state.asphereStatusMsg = '';
    this.state.hoveredElementId = null;

    this.renderer.setViewBounds(preset.viewBounds);

    this._syncPresetButtons();
    this._syncCompareToggleUI();
    this._syncSourceControls();
    this._syncBokehControls();
    this._syncDiagnosticsUI();
    this._resetDLSStateForPreset();
    this._resetToleranceStateForPreset();
    this._renderElementChips();
    this._renderInspector();
    this._syncCoatingPanel();
    this.scheduleRender();
  }

  loadPrescription(prescription) {
    if (!prescription || !Array.isArray(prescription.elements) || prescription.elements.length === 0) return;
    this.stopDLSOptimization();
    const clonedElements = JSON.parse(JSON.stringify(prescription.elements));
    const keepUploadedPhoto = this.state.opticsHints?.bokehScene === 'photo' && this.cameraSim?.hasUploadedPhoto();
    this.state.presetId = prescription.presetId || 'custom-import';
    this.state.customName = prescription.name || 'Imported Optical System';
    this.state.customSubtitle = prescription.subtitle || this.state.customName;
    this.state.customViewBounds = prescription.viewBounds ? { ...prescription.viewBounds } : null;
    this.state.elements = clonedElements;
    this.state.compareElements = null;
    this.state.splitBaselineElements = null;
    this.state.hybridBeamHeight = null;
    this.state.grinModeConfigs = null;
    this.state.primaryBeamHeight = prescription.source?.beamHeight ?? 30;
    this.state.compareMode = 'coating';
    this.state.compareView = 'primary';
    this.state.splitCompare = false;
    this.state.primaryCoatingOverride = null;
    this.state.sensorX = Number.isFinite(prescription.sensorX) ? prescription.sensorX : 100;
    this.state.source = { ...prescription.source };
    this.state.opticsHints = {
      ...prescription.opticsHints,
      bokehScene: keepUploadedPhoto ? 'photo' : normalizeCameraScene(prescription.opticsHints?.bokehScene),
    };
    if (prescription.rendering) {
      this.state.hdrCaustics = prescription.rendering.hdrCaustics !== false;
      this.state.hdrExposure = prescription.rendering.hdrExposure ?? 1.0;
      this.state.toneMapMode = prescription.rendering.toneMapMode === 'reinhard' ? 'reinhard' : 'aces';
      this.state.showGhosts = prescription.rendering.showGhosts !== false;
      this.state.boostGhosts = Boolean(prescription.rendering.boostGhosts);
      this.state.showSkewFan = Boolean(prescription.rendering.showSkewFan);
      const ghostsEl = this.root.getElementById('ctrl-ghosts');
      if (ghostsEl) ghostsEl.checked = this.state.showGhosts;
      const boostEl = this.root.getElementById('ctrl-ghost-boost');
      if (boostEl) boostEl.checked = this.state.boostGhosts;
    }
    this.state.selectedElementId = clonedElements[0]?.id || null;
    this.state.asphereSurfaceIdx = this._defaultSurfaceIdxForElement(clonedElements[0]);
    this.state.asphereStatusMsg = '';
    this.state.hoveredElementId = null;

    if (prescription.viewBounds) {
      this.renderer.setViewBounds(prescription.viewBounds);
    }

    this._syncPresetButtons();
    this._syncCompareToggleUI();
    this._syncSourceControls();
    this._syncBokehControls();
    this._syncHDRControls();
    this._syncDiagnosticsUI();
    this._resetDLSStateForPreset();
    this._resetToleranceStateForPreset();
    this._renderElementChips();
    this._renderInspector();
    this._syncCoatingPanel();
    this.scheduleRender();
  }

  scheduleRender() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.updateAndRender();
    });
  }

  updateAndRender() {
    const t0 = performance.now();
    const st = this.state;

    // Determine active elements & coating overrides for primary vs comparison view
    let activeElements = st.elements;
    let activeCoatingOverride = st.primaryCoatingOverride;
    let compareBundle = null;

    if (st.compareMode === 'grin') {
      if (st.compareView === 'alt' && st.compareElements) {
        activeElements = st.compareElements;
      } else if (st.compareView === 'split' && st.splitBaselineElements) {
        activeElements = st.splitBaselineElements;
      } else {
        activeElements = st.elements;
      }
      activeCoatingOverride = null;
    } else if (st.compareMode === 'doe' && st.compareElements) {
      if (st.compareView === 'alt') {
        activeElements = st.compareElements;
      } else if (st.compareView === 'split') {
        activeElements = st.compareElements;
        const baseEls = st.splitBaselineElements || st.elements;
        const cmpTrace = traceOpticalSystem(baseEls, st.source, {
          sensorX: st.sensorX,
          traceGhosts: st.showGhosts,
        });
        const cmpDiag = computeOpticalDiagnostics(baseEls, cmpTrace, st.sensorX, {
          beamHeight: st.source.beamHeight,
          ...st.opticsHints,
        });
        compareBundle = {
          elements: baseEls,
          coatingOverride: null,
          traceResult: cmpTrace,
          diagnostics: cmpDiag,
          topLabel: 'HYBRID DO ACHROMAT (N-BK7 + ZONE PLATE · Vd −3.45)',
          bottomLabel: 'BARE N-BK7 SINGLET (NO DOE)',
        };
      }
    } else if (st.compareMode === 'achromat' && st.compareElements) {
      if (st.compareView === 'alt') {
        activeElements = st.compareElements;
      } else if (st.compareView === 'split') {
        const cmpTrace = traceOpticalSystem(st.compareElements, st.source, {
          sensorX: st.sensorX,
          traceGhosts: st.showGhosts,
        });
        const cmpDiag = computeOpticalDiagnostics(st.compareElements, cmpTrace, st.sensorX, {
          beamHeight: st.source.beamHeight,
          ...st.opticsHints,
        });
        compareBundle = {
          elements: st.compareElements,
          coatingOverride: null,
          traceResult: cmpTrace,
          diagnostics: cmpDiag,
          topLabel: 'ACHROMATIC DOUBLET (N-BK7 + N-SF11)',
          bottomLabel: 'UNCORRECTED SINGLE LENS (N-SF11)',
        };
      }
    } else {
      // Coating compare mode (Active Thin-Film Stack vs Uncoated Glass)
      if (st.compareView === 'split') {
        const hasCoated = st.elements.some(
          (e) => e.enabled !== false && (e.type === 'lens' || e.type === 'doublet' || e.type === 'prism' || (e.type === 'grin' && e.profile !== 'mirage')) && e.coating && e.coating !== 'none'
        );
        activeCoatingOverride = hasCoated ? null : 'bbar4';
        const targetEl = this._getCoatingTargetElement();
        const topId = activeCoatingOverride || (targetEl ? normalizeCoatingId(targetEl.coating) : 'mgf2');
        const topRecipeName = (COATING_RECIPES[topId]?.shortName || 'AR COATED').toUpperCase();
        const uncoatedTrace = traceOpticalSystem(st.elements, st.source, {
          sensorX: st.sensorX,
          traceGhosts: true,
          coatingOverride: 'none',
          minGhostEnergy: 0.002,
        });
        const uncoatedDiag = computeOpticalDiagnostics(st.elements, uncoatedTrace, st.sensorX, {
          beamHeight: st.source.beamHeight,
          ...st.opticsHints,
        });
        compareBundle = {
          elements: st.elements,
          coatingOverride: 'none',
          traceResult: uncoatedTrace,
          diagnostics: uncoatedDiag,
          topLabel: `${topRecipeName} THIN-FILM`,
          bottomLabel: 'UNCOATED GLASS (FRESNEL GHOSTING)',
        };
      }
    }

    const traceResult = traceOpticalSystem(activeElements, st.source, {
      sensorX: st.sensorX,
      traceGhosts: st.showGhosts || (st.compareView === 'split' && st.compareMode !== 'grin'),
      coatingOverride: activeCoatingOverride,
      minGhostEnergy: st.boostGhosts || (st.compareView === 'split' && st.compareMode !== 'grin') ? 0.002 : 0.004,
    });

    const diagnostics = computeOpticalDiagnostics(activeElements, traceResult, st.sensorX, {
      beamHeight: st.source.beamHeight,
      ...st.opticsHints,
    });

    // Attach true 3D skew-ray spot diagram, field curvature/astigmatism, T/S MTF, and optional 3D skew fan
    diagnostics.skew3d = this._computeCached3D(activeElements, st, activeCoatingOverride, diagnostics.ghostEnergyRatio);

    this.lastTrace = traceResult;
    this.lastDiagnostics = diagnostics;

    // Render Optical Bench Canvas
    const renderState = {
      ...st,
      elements: activeElements,
      primaryCoatingOverride: activeCoatingOverride,
      splitCompare: st.compareView === 'split' && st.compareMode !== 'grin',
    };
    this.renderer.render(renderState, traceResult, diagnostics, compareBundle);

    // Render Virtual Camera Sensor via M18 WebGL2 Spatially-Varying Lens Convolution (with CPU fallback)
    const fieldProfile = this._computeCachedFieldProfile(activeElements, st, activeCoatingOverride, diagnostics);
    diagnostics.fieldProfile = fieldProfile;
    this.cameraSim.renderToCanvas(this.bokehCanvas, fieldProfile, {
      scene: st.opticsHints.bokehScene,
      splitPos: this.cameraUI.splitPos,
    });
    if (this.cameraUI.modalOpen && this.cameraModalCanvas) {
      this.cameraSim.renderToCanvas(this.cameraModalCanvas, fieldProfile, {
        scene: st.opticsHints.bokehScene,
        splitPos: this.cameraUI.splitPos,
        large: true,
      });
    }
    this._updateCameraTelemetryDOM(fieldProfile);

    const tab = st.diagTab || 'overview';
    if (tab === 'overview') {
      renderSpotDiagram(this.spotCanvas, diagnostics);
      renderLCAChart(this.lcaCanvas, diagnostics);
      renderMTFChart(this.mtfCanvas, diagnostics);
    } else if (tab === 'spot') {
      renderMultiFieldSpotDiagram(this.spotMultiCanvas, diagnostics);
    } else if (tab === 'astig') {
      renderFieldCurvatureChart(this.astigCanvas, diagnostics);
    } else if (tab === 'lca') {
      renderLCAChart(this.lcaFullCanvas, diagnostics);
    } else if (tab === 'mtf') {
      renderMTFChart(this.mtfFullCanvas, diagnostics);
    } else if (tab === 'wave-psf') {
      const waveResult = this._computeCachedWavePSF(activeElements, st, activeCoatingOverride);
      diagnostics.wavePsf = waveResult;
      renderWavePSFCanvas(this.wavePsfCanvas, waveResult);
      renderPupilOPDCanvas(this.waveOpdCanvas, waveResult);
      renderWaveMTFCanvas(this.waveMtfCanvas, waveResult);
      this._updateWaveTelemetryDOM(waveResult);
    } else if (tab === 'seidel') {
      const seidelBundle = this._computeCachedSeidelAndRayFans(activeElements, st, activeCoatingOverride);
      diagnostics.seidel = seidelBundle.seidel;
      diagnostics.rayFans = seidelBundle.rayFans;
      this._renderSeidelOnly(seidelBundle);
    }

    const elapsedMs = performance.now() - t0;
    this._updateTelemetryDOM(diagnostics, traceResult, elapsedMs);
  }

  _bindSeidelControls() {
    // Term isolation legend chips (All, S1..S5, CL, CT)
    this.root.querySelectorAll('[data-seidel-term]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const term = btn.dataset.seidelTerm;
        if (!term || term === 'all' || this.seidelUI.isolateTerm === term) {
          this.seidelUI.isolateTerm = null;
        } else {
          this.seidelUI.isolateTerm = term;
        }
        this._syncDiagnosticsUI();
        this._renderSeidelOnly();
      });
    });

    // Unit switcher (Seidel mm vs Wavefront λ)
    this.root.querySelectorAll('[data-seidel-unit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.seidelUI.unitMode = btn.dataset.seidelUnit === 'waves' ? 'waves' : 'seidel';
        this._syncDiagnosticsUI();
        this._renderSeidelOnly();
      });
    });

    // Interactive column hover & click-pin inspection on Seidel stacked bar chart
    const barCanvas = this.seidelBarCanvas;
    if (barCanvas) {
      const hitColFromEvent = (e) => {
        const layout = barCanvas._seidelHitLayout;
        if (!layout || !layout.hitBoxes) return -1;
        const rect = barCanvas.getBoundingClientRect();
        const lx = e.clientX - rect.left;
        const ly = e.clientY - rect.top;
        if (ly < layout.padT - 4 || ly > layout.padT + layout.ph + 18) return -1;
        for (const hb of layout.hitBoxes) {
          if (lx >= hb.x1 && lx <= hb.x2) return hb.colIdx;
        }
        return -1;
      };

      barCanvas.addEventListener('pointermove', (e) => {
        const col = hitColFromEvent(e);
        if (col !== this.seidelUI.hoverCol) {
          this.seidelUI.hoverCol = col;
          this._renderSeidelOnly();
        }
      });

      barCanvas.addEventListener('pointerleave', () => {
        if (this.seidelUI.hoverCol !== -1) {
          this.seidelUI.hoverCol = -1;
          this._renderSeidelOnly();
        }
      });

      barCanvas.addEventListener('click', (e) => {
        const col = hitColFromEvent(e);
        this.seidelUI.pinnedCol = (col >= 0 && col !== this.seidelUI.pinnedCol) ? col : -1;
        this._renderSeidelOnly();
      });
    }
  }

  _computeCachedSeidelAndRayFans(activeElements, st, activeCoatingOverride) {
    const activeFieldDeg = st.skewFieldDeg ?? 0;
    const key = JSON.stringify({
      el: activeElements,
      sx: Number(st.sensorX.toFixed(3)),
      bh: st.source.beamHeight,
      srcX: st.source.x,
      srcY: st.source.y,
      fld: activeFieldDeg,
      coat: activeCoatingOverride,
    });

    if (this._seidelCacheKey === key && this._seidelCacheVal) {
      return this._seidelCacheVal;
    }

    const seidel = computeSeidelAberrations(activeElements, {
      fieldAngleDeg: activeFieldDeg,
      refFieldAngleDeg: 14,
      source: st.source,
    });

    const rayFans = computeMultiFieldRayFans(activeElements, {
      fieldAngles: [0, 7, 14],
      sensorX: st.sensorX,
      source: st.source,
      samples: 41,
      coatingOverride: activeCoatingOverride,
    });

    const bundle = { seidel, rayFans, activeFieldDeg };
    this._seidelCacheKey = key;
    this._seidelCacheVal = bundle;
    return bundle;
  }

  _renderSeidelOnly(bundleOverride = null) {
    const bundle = bundleOverride || this._seidelCacheVal;
    if (!bundle) return;
    const { seidel, rayFans } = bundle;
    const activeFieldDeg = this.state.skewFieldDeg ?? 0;

    // Clamp hover/pinned indices when surface count changes (e.g., preset switch)
    const maxCol = seidel && seidel.valid ? seidel.surfaces.length : -1;
    if (this.seidelUI.hoverCol > maxCol) this.seidelUI.hoverCol = -1;
    if (this.seidelUI.pinnedCol > maxCol) this.seidelUI.pinnedCol = -1;
    const focusCol = this.seidelUI.hoverCol >= 0 ? this.seidelUI.hoverCol : this.seidelUI.pinnedCol;

    renderSeidelBarChart(this.seidelBarCanvas, seidel, {
      unitMode: this.seidelUI.unitMode,
      isolateTerm: this.seidelUI.isolateTerm,
      hoverCol: focusCol,
    });

    const fan = rayFans?.byField?.[activeFieldDeg] || rayFans?.byField?.[0] || null;
    const sharedScaleMm = fan ? Math.max(0.05, fan.maxAbsDeltaMm * 1.18) : 0.25;
    renderRayFanChart(this.rayFanTanCanvas, fan, 'tangential', { scaleMm: sharedScaleMm });
    renderRayFanChart(this.rayFanSagCanvas, fan, 'sagittal', { scaleMm: sharedScaleMm });

    this._updateSeidelSummaryDOM(seidel, focusCol);
  }

  _updateSeidelSummaryDOM(seidel, focusCol = -1) {
    const whoEl = this.root.getElementById('seidel-summary-who');
    const metaEl = this.root.getElementById('seidel-summary-meta');
    const unit = this.seidelUI.unitMode === 'waves' ? 'waves' : 'mm';

    if (!seidel || !seidel.valid) {
      if (whoEl) whoEl.textContent = 'No Axial Seidel Surfaces';
      if (metaEl) metaEl.textContent = 'Ray Fan Active';
      for (const term of SEIDEL_TERMS) {
        const valEl = this.root.getElementById(`sd-val-${term.key}`);
        if (valEl) valEl.textContent = '—';
      }
      return;
    }

    const isSurface = focusCol >= 0 && focusCol < seidel.surfaces.length;
    const surf = isSurface ? seidel.surfaces[focusCol] : null;

    if (whoEl) {
      if (surf) {
        const rStr = Math.abs(surf.c) > 1e-6 ? `R=${surf.r.toFixed(1)}` : 'Plano';
        whoEl.textContent = `${surf.code} · ${surf.tag} (${rStr})`;
      } else {
        whoEl.textContent = `Σ System Total (${seidel.surfaces.length} surf · θ=${seidel.fieldAngleDeg.toFixed(0)}°)`;
      }
    }

    if (metaEl) {
      if (surf) {
        metaEl.textContent = `y=${surf.y.toFixed(1)} · ȳ=${surf.yBar.toFixed(1)}`;
      } else {
        const dPct = seidel.transverseTotals?.distortionPct ?? 0;
        const dSign = dPct > 0.05 ? '+' : '';
        metaEl.textContent = `Dist ${dSign}${dPct.toFixed(1)}% · Pz ${seidel.petzvalSum.toFixed(4)}`;
      }
    }

    for (const term of SEIDEL_TERMS) {
      const valEl = this.root.getElementById(`sd-val-${term.key}`);
      if (!valEl) continue;
      let v = 0;
      if (surf) {
        v = unit === 'waves' ? (surf.waves?.[term.key] ?? 0) : (surf[term.key] ?? 0);
      } else {
        v = unit === 'waves' ? (seidel.wavefrontTotals?.[term.key] ?? 0) : (seidel.totals?.[term.key] ?? 0);
      }
      valEl.textContent = formatSeidelValue(v, unit);
    }
  }

  _computeCachedWavePSF(activeElements, st, activeCoatingOverride) {
    const gridSize = st.draggingKind ? 64 : 128;
    const irisEl = activeElements.find((e) => e.type === 'aperture' && e.enabled !== false);
    const blades = st.opticsHints.apertureBlades ?? irisEl?.blades ?? 9;
    const key = JSON.stringify({
      el: activeElements,
      sx: Number(st.sensorX.toFixed(3)),
      bh: st.source.beamHeight,
      srcX: st.source.x,
      srcY: st.source.y,
      ang: st.source.angleDeg,
      fld: st.skewFieldDeg ?? 0,
      coat: activeCoatingOverride,
      blades,
      shape: st.waveApertureShape || 'polygon',
      stop: Boolean(st.waveStoppedDown),
      gs: gridSize,
    });

    if (this._waveCacheKey === key && this._waveCacheVal) {
      return this._waveCacheVal;
    }

    const result = computePolychromaticWavePSF(activeElements, {
      gridSize,
      sensorX: st.sensorX,
      source: st.source,
      fieldAngleDeg: st.skewFieldDeg ?? 0,
      blades,
      apertureShape: st.waveApertureShape || 'polygon',
      stoppedDownMode: Boolean(st.waveStoppedDown),
      coatingOverride: activeCoatingOverride,
    });

    this._waveCacheKey = key;
    this._waveCacheVal = result;
    return result;
  }

  _updateWaveTelemetryDOM(wave) {
    if (!wave) return;
    const strehlEl = this.root.getElementById('wave-val-strehl');
    const airyEl = this.root.getElementById('wave-val-airy');
    const rmsEl = this.root.getElementById('wave-val-rms');
    const stopLbl = this.root.getElementById('wave-lbl-stop');
    const stopEl = this.root.getElementById('wave-val-stop');

    if (strehlEl) {
      const s = wave.strehlRatio;
      strehlEl.textContent = `${s.toFixed(3)} ${s >= 0.8 ? '(Dif-Lim)' : ''}`.trim();
      strehlEl.classList.remove('accent', 'warn', 'low');
      strehlEl.classList.add(s >= 0.8 ? 'accent' : (s >= 0.35 ? 'warn' : 'low'));
    }
    if (airyEl) {
      airyEl.textContent = `${wave.airyRadiusUm.toFixed(2)} μm (f/${wave.activeFNumber.toFixed(1)})`;
    }
    if (rmsEl) {
      const r = wave.rmsWavefrontWaves;
      rmsEl.textContent = r < 10 ? `${r.toFixed(3)} λ` : `${r.toFixed(1)} λ`;
      rmsEl.classList.remove('accent', 'warn', 'low');
      rmsEl.classList.add(r <= 0.075 ? 'accent' : (r <= 0.25 ? 'warn' : 'low'));
    }
    if (stopLbl) {
      stopLbl.textContent = `Stop f/${wave.compareStopFNumber.toFixed(0)} Limit`;
    }
    if (stopEl && wave.stoppedDown) {
      stopEl.textContent = `${wave.stoppedDown.airyRadiusUm.toFixed(2)}μm · S=${wave.stoppedDown.strehlRatio.toFixed(2)}`;
    }
  }

  _computeCached3D(activeElements, st, activeCoatingOverride, ghostEnergyRatio) {
    const key = JSON.stringify({
      el: activeElements,
      sx: Number(st.sensorX.toFixed(3)),
      bh: st.source.beamHeight,
      srcX: st.source.x,
      srcY: st.source.y,
      ang: st.source.angleDeg,
      aimX: st.source.aimX,
      fld: st.skewFieldDeg,
      fan: Boolean(st.showSkewFan),
      coat: activeCoatingOverride,
      blades: st.opticsHints.apertureBlades,
    });

    if (this._skewCacheKey === key && this._skewCacheVal) {
      return this._skewCacheVal;
    }

    const result = analyze3DOpticalSystem(activeElements, {
      sensorX: st.sensorX,
      source: st.source,
      fieldAngles: [0, 7, 14],
      activeFieldDeg: st.skewFieldDeg ?? 0,
      rings: 4,
      coatingOverride: activeCoatingOverride,
      ghostEnergyRatio: ghostEnergyRatio || 0,
      includeSkewFan: Boolean(st.showSkewFan),
    });

    this._skewCacheKey = key;
    this._skewCacheVal = result;
    return result;
  }

  _updateTelemetryDOM(diag, trace, elapsedMs) {
    const set = (id, val) => {
      const el = this.root.getElementById(id);
      if (el) el.textContent = val;
    };

    const eflStr = diag.paraxial.valid && Number.isFinite(diag.paraxial.efl)
      ? `${diag.paraxial.efl.toFixed(1)} mm`
      : diag.paraxial.hasGrinMirage
      ? 'Mirage Slab'
      : diag.paraxial.hasGrating
      ? 'Grating Spec'
      : 'Afocal / Prism';
    const fNumStr = diag.paraxial.valid && Number.isFinite(diag.paraxial.fNumber)
      ? `f/${diag.paraxial.fNumber.toFixed(2)}`
      : '—';

    const spot3d = diag.skew3d?.activeSpot;
    const spotMm = spot3d && spot3d.hits.length > 0 ? spot3d.rmsRadiusMm : diag.rmsRadiusMm;
    const spotStr = spotMm < 1.0
      ? `${(spotMm * 1000).toFixed(0)} μm`
      : `${spotMm.toFixed(2)} mm`;
    const lcaStr = `${diag.lcaSpanMm >= 0 ? '+' : ''}${diag.lcaSpanMm.toFixed(2)} mm`;
    const mtfVal = spot3d && spot3d.hits.length >= 2 ? spot3d.mtf50 : diag.mtf50;
    const mtfStr = `${mtfVal.toFixed(0)} lp/mm`;
    const transStr = `${diag.transmissionPct.toFixed(1)}%`;

    set('tel-efl', eflStr);
    set('tel-fnum', fNumStr);
    set('tel-spot', spotStr);
    set('tel-lca', lcaStr);
    set('tel-mtf', mtfStr);
    set('tel-trans', transStr);

    // Update 3D field vignetting & astigmatism meta badge
    if (diag.skew3d) {
      const vigPct = spot3d ? Math.round(spot3d.vignettingFraction * 100) : 0;
      const fc = diag.skew3d.fieldCurvature;
      const astigStr = fc && fc.valid ? `ΔTS ${fc.maxAstigmatismMm.toFixed(2)}mm` : 'Afocal';
      set('diag-field-meta', `Vig ${vigPct}% · ${astigStr}`);
    }

    const cStatus = this.renderer.getCausticsStatus ? this.renderer.getCausticsStatus() : null;
    const hdrBadge = cStatus && cStatus.activeMode === 'webgl2-hdr'
      ? `GL2 ${cStatus.floatFormat || 'HDR'}`
      : '2D HDR';
    const skewTag = this.state.showSkewFan ? ' · 3D' : '';
    set('bench-hud-stats', `${trace.stats.rayCount} rays · ${trace.stats.segmentCount} segs · ${hdrBadge}${skewTag} · ${elapsedMs.toFixed(1)} ms`);
  }

  _initPresetBar() {
    const container = this.root.getElementById('preset-pills');
    if (!container) return;
    container.innerHTML = '';
    for (const p of PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'preset-pill';
      btn.dataset.presetId = p.id;
      btn.title = `${p.name} — ${p.subtitle}`;
      btn.innerHTML = `<span class="pill-name">${p.shortName}</span><span class="pill-badge">${p.badge}</span>`;
      btn.addEventListener('click', () => this.loadPreset(p.id));
      container.appendChild(btn);
    }
  }

  _syncPresetButtons() {
    const pills = this.root.querySelectorAll('.preset-pill');
    pills.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.presetId === this.state.presetId);
    });
    const grinBtn = this.root.getElementById('btn-grin-preset');
    if (grinBtn) {
      grinBtn.classList.toggle('active', this.state.presetId === 'grin-mirage');
    }
    const preset = this.state.presetId === 'grin-mirage'
      ? GRIN_PRESET
      : PRESETS.find((p) => p.id === this.state.presetId);
    const subEl = this.root.getElementById('preset-subtitle');
    if (subEl) {
      if (this.state.customSubtitle) {
        subEl.textContent = this.state.customSubtitle;
      } else if (preset) {
        subEl.textContent = preset.subtitle;
      }
    }
  }

  _syncCompareToggleUI() {
    const b1 = this.root.getElementById('cmp-primary');
    const b2 = this.root.getElementById('cmp-alt');
    const b3 = this.root.getElementById('cmp-split');
    if (!b1 || !b2 || !b3) return;

    if (this.state.compareMode === 'grin') {
      b1.textContent = 'SELFOC Rod';
      b2.textContent = 'Desert';
      b3.textContent = 'Arctic';
    } else if (this.state.compareMode === 'doe') {
      b1.textContent = 'Grating Spec';
      b2.textContent = 'Hybrid DO';
      b3.textContent = 'Split DO';
    } else if (this.state.compareMode === 'achromat') {
      b1.textContent = 'Achromat';
      b2.textContent = 'Singlet';
      b3.textContent = 'Split Compare';
    } else {
      b1.textContent = 'Coated / Preset';
      b2.textContent = 'Uncoated';
      b3.textContent = 'Split AR';
    }

    b1.classList.toggle('active', this.state.compareView === 'primary');
    b2.classList.toggle('active', this.state.compareView === 'alt');
    b3.classList.toggle('active', this.state.compareView === 'split');
  }

  _bindToolbarControls() {
    // Compare / Coating segmented control
    const setCompare = (mode) => {
      this.state.compareView = mode;
      if (this.state.compareMode === 'grin') {
        this.state.primaryCoatingOverride = null;
        const cfg = this.state.grinModeConfigs?.[mode];
        if (cfg) {
          this.state.source = { ...cfg.source };
          this.state.sensorX = cfg.sensorX;
        }
        const editable = this._getEditableElements();
        const preferGrin = editable.find((e) => e.type === 'grin') || editable[0];
        this.state.selectedElementId = preferGrin?.id || null;
        this.state.asphereSurfaceIdx = 1;
        this._syncSourceControls();
        this._renderElementChips();
        this._renderInspector();
      } else if (this.state.compareMode === 'doe') {
        this.state.primaryCoatingOverride = null;
        if (mode === 'primary' && Number.isFinite(this.state.primaryBeamHeight)) {
          this.state.source.beamHeight = this.state.primaryBeamHeight;
        } else if (mode !== 'primary' && Number.isFinite(this.state.hybridBeamHeight)) {
          this.state.source.beamHeight = this.state.hybridBeamHeight;
        }
        const editable = this._getEditableElements();
        const preferDoe = mode !== 'primary'
          ? (editable.find((e) => e.type === 'zoneplate') || editable[0])
          : editable[0];
        this.state.selectedElementId = preferDoe?.id || null;
        this.state.asphereSurfaceIdx = this._defaultSurfaceIdxForElement(preferDoe);
        this._syncSourceControls();
        this._renderElementChips();
        this._renderInspector();
      } else if (this.state.compareMode !== 'achromat') {
        if (mode === 'primary') this.state.primaryCoatingOverride = null;
        else if (mode === 'alt') this.state.primaryCoatingOverride = 'none';
        else this.state.primaryCoatingOverride = null;
      } else {
        this.state.primaryCoatingOverride = null;
      }
      this._syncCompareToggleUI();
      this._syncCoatingPanel();
      this.scheduleRender();
    };

    this.root.getElementById('cmp-primary')?.addEventListener('click', () => setCompare('primary'));
    this.root.getElementById('cmp-alt')?.addEventListener('click', () => setCompare('alt'));
    this.root.getElementById('cmp-split')?.addEventListener('click', () => setCompare('split'));

    // M17: Quick GRIN / Atmospheric Mirage showcase trigger in subbar
    this.root.getElementById('btn-grin-preset')?.addEventListener('click', () => {
      this.loadPreset('grin-mirage');
    });

    // Auto-Focus button
    const doAutoFocus = () => {
      if (this.lastDiagnostics && Number.isFinite(this.lastDiagnostics.bestFocusX)) {
        this.state.sensorX = Math.max(10, Math.min(260, this.lastDiagnostics.bestFocusX));
        this.scheduleRender();
      }
    };
    this.root.getElementById('btn-autofocus')?.addEventListener('click', doAutoFocus);
    this.root.getElementById('btn-bokeh-focus')?.addEventListener('click', doAutoFocus);

    // Reset View button
    this.root.getElementById('btn-reset-view')?.addEventListener('click', () => {
      if (this.state.customViewBounds) {
        this.renderer.setViewBounds(this.state.customViewBounds);
      } else {
        const preset = getPresetById(this.state.presetId);
        this.renderer.setViewBounds(preset.viewBounds);
      }
      this.scheduleRender();
    });

    // Source type buttons
    this.root.querySelectorAll('[data-source-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.source.type = btn.dataset.sourceType;
        if (this.state.source.type === 'off-axis' && Math.abs(this.state.source.angleDeg) < 1) {
          this.state.source.angleDeg = 7.5;
        }
        this._syncSourceControls();
        this.scheduleRender();
      });
    });

    // Beam Angle slider
    const angleEl = this.root.getElementById('ctrl-angle');
    angleEl?.addEventListener('input', () => {
      this.state.source.angleDeg = parseFloat(angleEl.value);
      this.root.getElementById('val-angle').textContent = `${this.state.source.angleDeg.toFixed(1)}°`;
      this.scheduleRender();
    });

    // Beam Height / Spread slider
    const heightEl = this.root.getElementById('ctrl-beam');
    heightEl?.addEventListener('input', () => {
      const v = parseFloat(heightEl.value);
      this.state.source.beamHeight = v;
      this.state.source.spreadDeg = Math.max(6, v * 0.65);
      this.root.getElementById('val-beam').textContent = `${v.toFixed(0)}mm`;
      this.scheduleRender();
    });

    // Ray count slider
    const raysEl = this.root.getElementById('ctrl-rays');
    raysEl?.addEventListener('input', () => {
      this.state.source.rayCount = parseInt(raysEl.value, 10);
      this.root.getElementById('val-rays').textContent = `${this.state.source.rayCount}`;
      this.scheduleRender();
    });

    // Wavelengths count slider (9-15)
    const wlEl = this.root.getElementById('ctrl-wavelengths');
    wlEl?.addEventListener('input', () => {
      this.state.source.wavelengthCount = parseInt(wlEl.value, 10);
      this.root.getElementById('val-wavelengths').textContent = `${this.state.source.wavelengthCount}λ`;
      this.scheduleRender();
    });

    // WebGL2 HDR Caustics toggle, Exposure slider, and ACES/Reinhard Tone Map selector
    const hdrEl = this.root.getElementById('ctrl-hdr-caustics');
    hdrEl?.addEventListener('change', () => {
      this.state.hdrCaustics = hdrEl.checked;
      this._syncHDRControls();
      this.scheduleRender();
    });

    const expEl = this.root.getElementById('ctrl-exposure');
    expEl?.addEventListener('input', () => {
      const v = parseFloat(expEl.value);
      this.state.hdrExposure = Number.isFinite(v) ? v : 1.0;
      const valExp = this.root.getElementById('val-exposure');
      if (valExp) valExp.textContent = `${this.state.hdrExposure.toFixed(2)}×`;
      this.scheduleRender();
    });

    this.root.querySelectorAll('[data-tonemap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.tonemap === 'reinhard' ? 'reinhard' : 'aces';
        this.state.toneMapMode = mode;
        this._syncHDRControls();
        this.scheduleRender();
      });
    });

    // Ghost reflections, boost & 3D skew fan checkboxes
    const ghostsEl = this.root.getElementById('ctrl-ghosts');
    ghostsEl?.addEventListener('change', () => {
      this.state.showGhosts = ghostsEl.checked;
      this.scheduleRender();
    });
    const boostEl = this.root.getElementById('ctrl-ghost-boost');
    boostEl?.addEventListener('change', () => {
      this.state.boostGhosts = boostEl.checked;
      this.scheduleRender();
    });
    const skewFanEl = this.root.getElementById('ctrl-skew-fan');
    skewFanEl?.addEventListener('change', () => {
      this.state.showSkewFan = skewFanEl.checked;
      this.scheduleRender();
    });

    // Diagnostics tab switcher (All / Spot / Astig / LCA / MTF / Wave PSF)
    this.root.querySelectorAll('[data-diag-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.diagTab = btn.dataset.diagTab || 'overview';
        this._syncDiagnosticsUI();
        this.scheduleRender();
      });
    });

    // M13: Wave PSF Aperture Shape (Iris N / Circle / Annular) & Stop-Down (Live f/# / f/8 Limit)
    this.root.querySelectorAll('[data-wave-shape]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shape = btn.dataset.waveShape;
        this.state.waveApertureShape = (shape === 'circle' || shape === 'annular') ? shape : 'polygon';
        this._syncDiagnosticsUI();
        this.scheduleRender();
      });
    });

    this.root.querySelectorAll('[data-wave-stop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.state.waveStoppedDown = btn.dataset.waveStop === 'stopped';
        this._syncDiagnosticsUI();
        this.scheduleRender();
      });
    });

    // 3D Skew field angle selector (0° / 7° / 14°)
    this.root.querySelectorAll('[data-field-deg]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deg = parseFloat(btn.dataset.fieldDeg);
        this.state.skewFieldDeg = Number.isFinite(deg) ? deg : 0;
        this._syncDiagnosticsUI();
        this.scheduleRender();
      });
    });

    // Bokeh scene selector buttons (shared across dock & expandable Cinema Preview modal)
    this.root.querySelectorAll('[data-bokeh-scene]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetScene = normalizeCameraScene(btn.dataset.bokehScene);
        this.state.opticsHints.bokehScene = targetScene;
        this._syncBokehControls();
        this._renderCameraOnly();
      });
    });

    // Aperture blade polygon slider (5..13)
    const setApertureBlades = (b) => {
      const clamped = Math.max(5, Math.min(13, Math.round(b)));
      this.state.opticsHints.apertureBlades = clamped;
      const iris = this.state.elements.find((e) => e.type === 'aperture');
      if (iris) iris.blades = clamped;
      this._syncBokehControls();
      this._syncDiagnosticsUI();
      this.scheduleRender();
    };
    const bladesEl = this.root.getElementById('ctrl-blades');
    bladesEl?.addEventListener('input', () => setApertureBlades(parseInt(bladesEl.value, 10)));
    const modalBladesEl = this.root.getElementById('ctrl-cam-modal-blades');
    modalBladesEl?.addEventListener('input', () => setApertureBlades(parseInt(modalBladesEl.value, 10)));

    // Add Element Foundry buttons
    this.root.querySelectorAll('[data-add-element]').forEach((btn) => {
      btn.addEventListener('click', () => this.addElement(btn.dataset.addElement));
    });
  }

  _bindCameraControls() {
    const fileInput = this.root.getElementById('camera-photo-input');
    const triggerUpload = () => {
      if (fileInput) {
        fileInput.value = '';
        fileInput.click();
      }
    };

    this.root.getElementById('btn-photo-upload')?.addEventListener('click', triggerUpload);
    this.root.getElementById('btn-camera-modal-upload')?.addEventListener('click', triggerUpload);

    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) this._handleCameraPhotoFile(file);
    });

    // Local drag-and-drop image upload onto dock preview or Cinema modal stage
    const bindDropZone = (zoneEl) => {
      if (!zoneEl) return;
      zoneEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        zoneEl.classList.add('drag-over');
      });
      zoneEl.addEventListener('dragleave', (e) => {
        if (!zoneEl.contains(e.relatedTarget)) zoneEl.classList.remove('drag-over');
      });
      zoneEl.addEventListener('drop', (e) => {
        e.preventDefault();
        zoneEl.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file && (!file.type || file.type.startsWith('image/'))) {
          this._handleCameraPhotoFile(file);
        }
      });
    };
    bindDropZone(this.root.getElementById('bokeh-drop-zone'));
    bindDropZone(this.root.getElementById('camera-modal-drop-zone'));

    // Live Split-Screen Raw vs. Through-Lens sliders & 50/50 toggle
    const setSplit = (frac) => {
      this.cameraUI.splitPos = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
      this._syncBokehControls();
      this._renderCameraOnly();
    };
    const dockSplitEl = this.root.getElementById('ctrl-cam-split');
    dockSplitEl?.addEventListener('input', () => setSplit(parseFloat(dockSplitEl.value) / 100));
    const modalSplitEl = this.root.getElementById('ctrl-cam-modal-split');
    modalSplitEl?.addEventListener('input', () => setSplit(parseFloat(modalSplitEl.value) / 100));

    const toggleSplit50 = () => {
      setSplit(this.cameraUI.splitPos > 0.05 && this.cameraUI.splitPos < 0.95 ? 0 : 0.5);
    };
    this.root.getElementById('btn-cam-split-toggle')?.addEventListener('click', toggleSplit50);
    this.root.getElementById('btn-cam-modal-split-50')?.addEventListener('click', toggleSplit50);

    // Direct pointer horizontal drag scrubbing for Raw/Lens split divider on both canvases
    const bindSplitScrub = (canvasEl) => {
      if (!canvasEl) return;
      let scrubbing = false;
      const updateFromClientX = (clientX) => {
        const rect = canvasEl.getBoundingClientRect();
        if (rect.width <= 0) return;
        const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        setSplit(frac < 0.025 ? 0 : (frac > 0.975 ? 1 : frac));
      };
      canvasEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        scrubbing = true;
        if (canvasEl.setPointerCapture) {
          try { canvasEl.setPointerCapture(e.pointerId); } catch (_) {}
        }
        updateFromClientX(e.clientX);
      });
      canvasEl.addEventListener('pointermove', (e) => {
        if (!scrubbing) return;
        updateFromClientX(e.clientX);
      });
      const stopScrub = () => { scrubbing = false; };
      canvasEl.addEventListener('pointerup', stopScrub);
      canvasEl.addEventListener('pointercancel', stopScrub);
    };
    bindSplitScrub(this.bokehCanvas);
    bindSplitScrub(this.cameraModalCanvas);

    // Expandable Cinema Lens Preview modal controls
    this.root.getElementById('btn-camera-expand')?.addEventListener('click', () => this.openCameraModal());
    this.root.getElementById('btn-camera-close')?.addEventListener('click', () => this.closeCameraModal());

    const modalBackdrop = this.root.getElementById('camera-modal');
    modalBackdrop?.addEventListener('click', (e) => {
      if (e.target === modalBackdrop) this.closeCameraModal();
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.cameraUI.modalOpen) {
          this.closeCameraModal();
        }
      });
    }

    // Live sensor focus slider & autofocus inside Cinema Preview modal
    const modalFocusEl = this.root.getElementById('ctrl-cam-modal-focus');
    modalFocusEl?.addEventListener('input', () => {
      const v = parseFloat(modalFocusEl.value);
      if (Number.isFinite(v)) {
        this.state.sensorX = Math.max(10, Math.min(260, v));
        const lbl = this.root.getElementById('val-cam-modal-focus');
        if (lbl) lbl.textContent = `${this.state.sensorX.toFixed(1)}mm`;
        this.scheduleRender();
      }
    });
    this.root.getElementById('btn-cam-modal-autofocus')?.addEventListener('click', () => {
      if (this.lastDiagnostics && Number.isFinite(this.lastDiagnostics.bestFocusX)) {
        this.state.sensorX = Math.max(10, Math.min(260, this.lastDiagnostics.bestFocusX));
        this._syncBokehControls();
        this.scheduleRender();
      }
    });
  }

  async _handleCameraPhotoFile(file) {
    const res = await this.cameraSim.loadImageFile(file);
    if (!res.ok) {
      const metaEl = this.root.getElementById('cam-scene-meta');
      if (metaEl) metaEl.textContent = `Err: ${res.error || 'invalid image'}`;
      return res;
    }
    this.state.opticsHints.bokehScene = 'photo';
    // Automatically open a 50/50 Raw vs. Through-Lens split when uploading a real photo
    if (this.cameraUI.splitPos <= 0.01) {
      this.cameraUI.splitPos = 0.5;
    }
    this._syncBokehControls();
    this._renderCameraOnly();
    return res;
  }

  openCameraModal() {
    const modal = this.root.getElementById('camera-modal');
    if (!modal) return;
    this.cameraUI.modalOpen = true;
    modal.classList.remove('hidden');
    this._syncBokehControls();
    requestAnimationFrame(() => this._renderCameraOnly());
  }

  closeCameraModal() {
    const modal = this.root.getElementById('camera-modal');
    if (!modal) return;
    this.cameraUI.modalOpen = false;
    modal.classList.add('hidden');
  }

  _computeCachedFieldProfile(activeElements, st, activeCoatingOverride, diagnostics) {
    const key = JSON.stringify({
      el: activeElements,
      sx: Number(st.sensorX.toFixed(3)),
      bh: st.source.beamHeight,
      srcX: st.source.x,
      srcY: st.source.y,
      coat: activeCoatingOverride,
      blades: st.opticsHints.apertureBlades,
      sq: st.opticsHints.anamorphicSqueeze,
      swirl: st.opticsHints.petzvalSwirl,
    });
    if (this._fieldProfileCacheKey === key && this._fieldProfileCacheVal) {
      return this._fieldProfileCacheVal;
    }
    const profile = extractLensFieldProfile(activeElements, diagnostics, {
      sensorX: st.sensorX,
      source: st.source,
      coatingOverride: activeCoatingOverride,
      blades: st.opticsHints.apertureBlades,
      anamorphicSqueeze: st.opticsHints.anamorphicSqueeze,
    });
    this._fieldProfileCacheKey = key;
    this._fieldProfileCacheVal = profile;
    return profile;
  }

  _renderCameraOnly() {
    const fp = this.lastDiagnostics?.fieldProfile || this._fieldProfileCacheVal;
    if (!fp) {
      this.scheduleRender();
      return;
    }
    this.cameraSim.renderToCanvas(this.bokehCanvas, fp, {
      scene: this.state.opticsHints.bokehScene,
      splitPos: this.cameraUI.splitPos,
    });
    if (this.cameraUI.modalOpen && this.cameraModalCanvas) {
      this.cameraSim.renderToCanvas(this.cameraModalCanvas, fp, {
        scene: this.state.opticsHints.bokehScene,
        splitPos: this.cameraUI.splitPos,
        large: true,
      });
    }
    this._updateCameraTelemetryDOM(fp);
  }

  _updateCameraTelemetryDOM(fp) {
    if (!fp) return;
    const set = (id, text) => {
      const el = this.root.getElementById(id);
      if (el) el.textContent = text;
    };

    const dist = fp.distortionPct14 || 0;
    const distTag = Math.abs(dist) < 0.08
      ? '0.0% Rect'
      : `${dist > 0 ? '+' : ''}${dist.toFixed(1)}% ${dist < 0 ? 'Brl' : 'Pin'}`;
    const cornerVigPct = Math.round((fp.vignette?.[2] ?? 1) * 100);
    const lcaUm = fp.lateralCaUm || 0;
    const lcaStr = lcaUm >= 1000 ? `${(lcaUm / 1000).toFixed(2)} mm` : `${lcaUm.toFixed(0)} μm`;

    set('cam-val-dist', distTag);
    set('cam-val-vig', `${cornerVigPct}% · cos⁴`);
    set('cam-val-lca', lcaStr);

    const status = this.cameraSim.getStatus();
    const metaEl = this.root.getElementById('cam-scene-meta');
    if (metaEl) {
      if (this.state.opticsHints.bokehScene === 'photo' && status.uploadedFileName) {
        const shortName = status.uploadedFileName.length > 16
          ? `${status.uploadedFileName.slice(0, 14)}…`
          : status.uploadedFileName;
        metaEl.textContent = `${status.label} · ${shortName}`;
      } else {
        metaEl.textContent = `${status.label} · 0°–14°`;
      }
    }

    // Update Cinema Preview modal telemetry when present
    const f0 = fp.fields?.[0];
    const f14 = fp.fields?.[2];
    const fmtUm = (mm) => (mm < 1 ? `${(mm * 1000).toFixed(0)}μm` : `${mm.toFixed(2)}mm`);
    if (f0) set('cam-modal-t0', `T ${fmtUm(f0.rmsT)} · S ${fmtUm(f0.rmsS)}`);
    if (f14) set('cam-modal-t14', `T ${fmtUm(f14.rmsT)} · S ${fmtUm(f14.rmsS)}`);
    set('cam-modal-distvig', `${distTag} · Vig ${cornerVigPct}%`);
    set('cam-modal-ca', `${lcaStr} · ${status.backend === 'webgl2' ? 'WebGL2 GPU' : 'CPU Fallback'}`);

    const focusSlider = this.root.getElementById('ctrl-cam-modal-focus');
    if (focusSlider && !focusSlider.matches(':active')) {
      focusSlider.value = String(this.state.sensorX.toFixed(1));
    }
    set('val-cam-modal-focus', `${this.state.sensorX.toFixed(1)}mm`);
  }

  _syncDiagnosticsUI() {
    const tab = this.state.diagTab || 'overview';
    this.root.querySelectorAll('[data-diag-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.diagTab === tab);
    });
    this.root.querySelectorAll('[data-diag-panel]').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.diagPanel !== tab);
    });
    const fieldDeg = this.state.skewFieldDeg ?? 0;
    this.root.querySelectorAll('[data-field-deg]').forEach((btn) => {
      btn.classList.toggle('active', parseFloat(btn.dataset.fieldDeg) === fieldDeg);
    });
    const waveShape = this.state.waveApertureShape || 'polygon';
    const blades = this.state.opticsHints?.apertureBlades ?? 9;
    this.root.querySelectorAll('[data-wave-shape]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.waveShape === waveShape);
      if (btn.dataset.waveShape === 'polygon') {
        btn.textContent = `${blades}-Blade`;
      }
    });
    const stopKey = this.state.waveStoppedDown ? 'stopped' : 'live';
    this.root.querySelectorAll('[data-wave-stop]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.waveStop === stopKey);
    });
    const isoTerm = this.seidelUI?.isolateTerm || 'all';
    this.root.querySelectorAll('[data-seidel-term]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.seidelTerm === isoTerm);
    });
    const seidelUnit = this.seidelUI?.unitMode || 'seidel';
    this.root.querySelectorAll('[data-seidel-unit]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.seidelUnit === seidelUnit);
    });
    const skewFanEl = this.root.getElementById('ctrl-skew-fan');
    if (skewFanEl) skewFanEl.checked = Boolean(this.state.showSkewFan);
  }

  _syncHDRControls() {
    const hdrEl = this.root.getElementById('ctrl-hdr-caustics');
    if (hdrEl) hdrEl.checked = this.state.hdrCaustics !== false;

    const lbl = this.root.getElementById('label-hdr-caustics');
    if (lbl && this.renderer.getCausticsStatus) {
      const st = this.renderer.getCausticsStatus();
      lbl.textContent = st.supported ? 'HDR Caustics' : 'HDR 2D';
      lbl.title = st.supported
        ? `WebGL2 ${st.floatFormat} floating-point HDR caustic accumulator`
        : `Canvas2D HDR fallback (${st.fallbackReason || 'WebGL2 unavailable'})`;
    }

    const expEl = this.root.getElementById('ctrl-exposure');
    if (expEl) expEl.value = this.state.hdrExposure ?? 1.0;
    const valExp = this.root.getElementById('val-exposure');
    if (valExp) valExp.textContent = `${(this.state.hdrExposure ?? 1.0).toFixed(2)}×`;

    this.root.querySelectorAll('[data-tonemap]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tonemap === (this.state.toneMapMode || 'aces'));
    });
  }

  _syncSourceControls() {
    const src = this.state.source;
    this.root.querySelectorAll('[data-source-type]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.sourceType === src.type);
    });
    const setVal = (id, val, labelId, text) => {
      const el = this.root.getElementById(id);
      if (el) el.value = val;
      const lbl = this.root.getElementById(labelId);
      if (lbl) lbl.textContent = text;
    };
    setVal('ctrl-angle', src.angleDeg ?? 0, 'val-angle', `${(src.angleDeg ?? 0).toFixed(1)}°`);
    setVal('ctrl-beam', src.beamHeight ?? 32, 'val-beam', `${(src.beamHeight ?? 32).toFixed(0)}mm`);
    setVal('ctrl-rays', src.rayCount ?? 21, 'val-rays', `${src.rayCount ?? 21}`);
    setVal('ctrl-wavelengths', src.wavelengthCount ?? 11, 'val-wavelengths', `${src.wavelengthCount ?? 11}λ`);
  }

  _syncBokehControls() {
    const activeScene = normalizeCameraScene(this.state.opticsHints.bokehScene);
    this.state.opticsHints.bokehScene = activeScene;
    this.root.querySelectorAll('[data-bokeh-scene]').forEach((btn) => {
      btn.classList.toggle('active', normalizeCameraScene(btn.dataset.bokehScene) === activeScene);
    });
    const blades = this.state.opticsHints.apertureBlades ?? 9;
    const bladesEl = this.root.getElementById('ctrl-blades');
    if (bladesEl) bladesEl.value = blades;
    const valEl = this.root.getElementById('val-blades');
    if (valEl) valEl.textContent = `${blades}`;
    const modalBladesEl = this.root.getElementById('ctrl-cam-modal-blades');
    if (modalBladesEl) modalBladesEl.value = blades;
    const modalValBlades = this.root.getElementById('val-cam-modal-blades');
    if (modalValBlades) modalValBlades.textContent = `${blades}`;

    const splitPct = Math.round((this.cameraUI.splitPos || 0) * 100);
    const splitLabel = splitPct <= 0 ? 'Lens' : (splitPct >= 100 ? 'Raw' : `${splitPct}%`);
    const dockSplitEl = this.root.getElementById('ctrl-cam-split');
    if (dockSplitEl) dockSplitEl.value = splitPct;
    const dockSplitVal = this.root.getElementById('val-cam-split');
    if (dockSplitVal) dockSplitVal.textContent = splitLabel;
    const modalSplitEl = this.root.getElementById('ctrl-cam-modal-split');
    if (modalSplitEl) modalSplitEl.value = splitPct;
    const modalSplitVal = this.root.getElementById('val-cam-modal-split');
    if (modalSplitVal) modalSplitVal.textContent = splitLabel;

    const splitBtn = this.root.getElementById('btn-cam-split-toggle');
    if (splitBtn) splitBtn.classList.toggle('active', splitPct > 2 && splitPct < 98);

    const modalFocusEl = this.root.getElementById('ctrl-cam-modal-focus');
    if (modalFocusEl) modalFocusEl.value = String((this.state.sensorX ?? 85.5).toFixed(1));
    const modalFocusVal = this.root.getElementById('val-cam-modal-focus');
    if (modalFocusVal) modalFocusVal.textContent = `${(this.state.sensorX ?? 85.5).toFixed(1)}mm`;
  }

  addElement(type) {
    const targetList = this._getEditableElements();
    const id = `custom-${type}-${elementCounter++}`;
    const maxElX = targetList.reduce((m, e) => Math.max(m, e.x || 0), 20);
    const x = Math.min(this.state.sensorX - 18, maxElX + 18);

    let newEl;
    if (type === 'lens') {
      newEl = {
        id,
        type: 'lens',
        name: `Singlet Lens #${elementCounter - 1}`,
        x,
        r1: 68,
        r2: -68,
        k1: 0,
        k2: 0,
        thickness: 7.0,
        diameter: 40,
        glass: 'N-BK7',
        coating: 'mgf2',
        coatingLambdaNm: 550,
      };
    } else if (type === 'doublet') {
      newEl = {
        id,
        type: 'doublet',
        name: `Achromat Doublet #${elementCounter - 1}`,
        x,
        r1: 56,
        r2: -62,
        r3: -145,
        t1: 8.5,
        t2: 3.8,
        diameter: 40,
        glass1: 'N-BK7',
        glass2: 'N-SF11',
        coating: 'mgf2',
        coatingLambdaNm: 550,
      };
    } else if (type === 'prism') {
      newEl = {
        id,
        type: 'prism',
        name: `Crystal Prism #${elementCounter - 1}`,
        x,
        y: 0,
        size: 38,
        rotation: 0,
        shape: 'equilateral',
        glass: 'N-SF11',
        coating: 'none',
        coatingLambdaNm: 550,
      };
    } else if (type === 'aperture') {
      newEl = {
        id,
        type: 'aperture',
        name: `Iris Stop #${elementCounter - 1}`,
        x,
        diameter: 26,
        outerDiameter: 54,
        blades: this.state.opticsHints.apertureBlades || 9,
      };
    } else if (type === 'grating') {
      newEl = {
        id,
        type: 'grating',
        name: `Diffraction Grating #${elementCounter - 1}`,
        x,
        y: 0,
        rotation: 0,
        diameter: 42,
        mode: 'transmission',
        linesPerMm: 600,
        orders: [-1, 0, 1, 2],
        blazeAngleDeg: 20,
        blazeIndex: 1.52,
        efficiency: 0.96,
      };
    } else if (type === 'zoneplate') {
      newEl = {
        id,
        type: 'zoneplate',
        name: `Fresnel Zone Plate #${elementCounter - 1}`,
        x,
        y: 0,
        diameter: 40,
        focalLength0: 120,
        designWavelengthNm: FRAUNHOFER.d,
        order: 1,
        doeProfile: 'kinoform',
        efficiency: 0.98,
      };
    } else if (type === 'grin') {
      newEl = {
        id,
        type: 'grin',
        name: `SELFOC GRIN Rod #${elementCounter - 1}`,
        profile: 'radial',
        x: Math.min(this.state.sensorX - 24, Math.max(46, x)),
        y: 0,
        length: 62,
        diameter: 28,
        n0: 1.62,
        g: 0.04,
        glass: 'F2',
        coating: 'mgf2',
        coatingLambdaNm: 550,
      };
    } else {
      newEl = {
        id,
        type: 'mirror',
        name: `Precision Mirror #${elementCounter - 1}`,
        x,
        y: 0,
        r: -160,
        k: 0,
        rotation: 0,
        diameter: 38,
        reflectivity: 0.97,
      };
    }

    targetList.push(newEl);
    this.state.selectedElementId = newEl.id;
    this.state.asphereSurfaceIdx = this._defaultSurfaceIdxForElement(newEl);
    this.state.asphereStatusMsg = '';
    this._renderElementChips();
    this._renderInspector();
    this._syncCoatingPanel();
    this.scheduleRender();
  }

  removeSelectedElement() {
    if (!this.state.selectedElementId) return;
    const targetList = this._getEditableElements();
    const idx = targetList.findIndex((e) => e.id === this.state.selectedElementId);
    if (idx >= 0) targetList.splice(idx, 1);
    const nextEl = targetList[0] || null;
    this.state.selectedElementId = nextEl?.id || null;
    this.state.asphereSurfaceIdx = this._defaultSurfaceIdxForElement(nextEl);
    this.state.asphereStatusMsg = '';
    this._renderElementChips();
    this._renderInspector();
    this._syncCoatingPanel();
    this.scheduleRender();
  }

  _elementHasAsphere(el) {
    if (!el) return false;
    if (el.type === 'lens') {
      return Math.abs(el.k1 || 0) > 1e-6 || Math.abs(el.k2 || 0) > 1e-6 ||
        Boolean(normalizeAsphere(el.asph1)) || Boolean(normalizeAsphere(el.asph2));
    }
    if (el.type === 'doublet') {
      return Math.abs(el.k1 || 0) > 1e-6 || Math.abs(el.k2 || 0) > 1e-6 || Math.abs(el.k3 || 0) > 1e-6 ||
        Boolean(normalizeAsphere(el.asph1)) || Boolean(normalizeAsphere(el.asph2)) || Boolean(normalizeAsphere(el.asph3));
    }
    if (el.type === 'mirror') {
      return Math.abs(el.k || 0) > 1e-6 || Boolean(normalizeAsphere(el.asph));
    }
    return false;
  }

  _renderElementChips() {
    const container = this.root.getElementById('element-chips');
    if (!container) return;
    container.innerHTML = '';
    const list = this._getEditableElements();

    for (const el of list) {
      const chip = document.createElement('button');
      chip.className = 'el-chip';
      if (el.id === this.state.selectedElementId) chip.classList.add('active');
      if (el.enabled === false) chip.classList.add('disabled');
      const shortTag = el.type === 'aperture'
        ? `Iris Ø${Math.round(el.diameter)}`
        : el.type === 'doublet'
        ? `${el.glass1}+${el.glass2}`
        : el.type === 'mirror'
        ? 'Mirror'
        : el.type === 'grating'
        ? `${Math.round(el.linesPerMm || 600)} l/mm`
        : el.type === 'zoneplate'
        ? `DOE f₀=${Math.round(el.focalLength0 || 120)}`
        : el.type === 'grin'
        ? (el.profile === 'mirage'
            ? ((el.deltaN ?? -0.055) < 0 ? 'Desert Mirage' : 'Arctic Mirage')
            : `GRIN g=${(el.g ?? 0.04).toFixed(3)}`)
        : el.glass || el.type;
      const asphDot = this._elementHasAsphere(el) ? '<span class="el-chip-asph">ASPH</span>' : '';
      chip.innerHTML = `<span class="el-chip-name">${el.name}</span><span class="el-chip-tag">${shortTag}</span>${asphDot}`;
      chip.addEventListener('click', () => {
        this.state.selectedElementId = el.id;
        this.state.asphereSurfaceIdx = this._defaultSurfaceIdxForElement(el);
        this.state.asphereStatusMsg = '';
        this._renderElementChips();
        this._renderInspector();
        this._syncCoatingPanel();
        this.scheduleRender();
      });
      container.appendChild(chip);
    }
  }

  _getActiveSurfaceProps(el, surfIdx) {
    if (el.type === 'mirror') {
      return {
        idx: 1,
        label: 'Mirror S₁',
        r: el.r || 0,
        kKey: 'k',
        asphKey: 'asph',
      };
    }
    if (el.type === 'doublet') {
      const idx = surfIdx === 2 ? 2 : surfIdx === 3 ? 3 : 1;
      return {
        idx,
        label: idx === 1 ? 'Front S₁' : idx === 2 ? 'Cement S₂' : 'Rear S₃',
        r: idx === 1 ? (el.r1 || 0) : idx === 2 ? (el.r2 || 0) : (el.r3 || 0),
        kKey: idx === 1 ? 'k1' : idx === 2 ? 'k2' : 'k3',
        asphKey: idx === 1 ? 'asph1' : idx === 2 ? 'asph2' : 'asph3',
      };
    }
    const idx = surfIdx === 2 ? 2 : 1;
    return {
      idx,
      label: idx === 1 ? 'Front S₁' : 'Rear S₂',
      r: idx === 1 ? (el.r1 || 0) : (el.r2 || 0),
      kKey: idx === 1 ? 'k1' : 'k2',
      asphKey: idx === 1 ? 'asph1' : 'asph2',
    };
  }

  _formatAsphereNumber(val, isConic = false) {
    if (!Number.isFinite(val) || Math.abs(val) < (isConic ? 1e-6 : 1e-20)) return '0';
    if (isConic) return Number(val.toFixed(3)).toString();
    return val.toExponential(2);
  }

  _renderAsphericDepartureSparkline(el, surfIdx) {
    const canvas = this.root.getElementById('asph-departure-canvas');
    if (!canvas || !el) return;

    const sp = this._getActiveSurfaceProps(el, surfIdx);
    const kVal = el[sp.kKey] || 0;
    const asphVal = el[sp.asphKey] || null;
    const reqH = (el.diameter || 36) * 0.5;
    const halfAp = safeHalfAperture(sp.r, reqH, kVal);
    const dep = computeAsphericDeparture(sp.r, kVal, asphVal, halfAp, 56);

    // Update numeric telemetry micro-readouts
    const dzEl = this.root.getElementById('asph-meta-dz');
    const bfsEl = this.root.getElementById('asph-meta-bfs');
    const slopeEl = this.root.getElementById('asph-meta-slope');
    if (dzEl) {
      const peakVal = Math.abs(dep.maxDepartureUm) >= Math.abs(dep.minDepartureUm)
        ? dep.maxDepartureUm
        : dep.minDepartureUm;
      const sign = peakVal > 0.05 ? '+' : '';
      dzEl.textContent = dep.maxAbsDepartureUm < 0.05
        ? '0.0 μm'
        : dep.maxAbsDepartureUm >= 1000
        ? `${sign}${(peakVal / 1000).toFixed(2)} mm`
        : `${sign}${peakVal.toFixed(1)} μm`;
    }
    if (bfsEl) {
      bfsEl.textContent = Number.isFinite(dep.bfsRadius) && Math.abs(dep.bfsRadius) < 1e4
        ? `${dep.bfsRadius.toFixed(1)}mm`
        : 'Plano ∞';
    }
    if (slopeEl) {
      slopeEl.textContent = `${dep.maxSlopeDiffMrad.toFixed(1)} mrad`;
    }

    const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 66;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Dark-lab metrology canvas
    ctx.fillStyle = '#060a12';
    ctx.fillRect(0, 0, w, h);

    const padL = 8;
    const padR = 8;
    const padT = 13;
    const padB = 14;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(16, h - padT - padB);
    const zeroY = padT + plotH * 0.5;

    // Subtle vertical radial ticks (0, 0.5R, 1.0R)
    ctx.strokeStyle = 'rgba(130, 168, 220, 0.12)';
    ctx.lineWidth = 1;
    for (const frac of [0, 0.5, 1]) {
      const gx = padL + frac * plotW;
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + plotH);
      ctx.stroke();
    }

    // Zero best-fit-sphere reference line
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = 'rgba(148, 184, 232, 0.28)';
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(padL + plotW, zeroY);
    ctx.stroke();
    ctx.restore();

    const maxAbs = dep.maxAbsDepartureUm;
    if (maxAbs < 1e-3) {
      // Pure spherical / flat surface
      ctx.strokeStyle = 'rgba(94, 242, 200, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(padL, zeroY);
      ctx.lineTo(padL + plotW, zeroY);
      ctx.stroke();

      ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = 'rgba(142, 166, 197, 0.72)';
      ctx.textAlign = 'center';
      ctx.fillText('PURE SPHERE · Δz(r) = 0.0 μm', padL + plotW * 0.5, zeroY - 6);
    } else {
      const yScale = (plotH * 0.44) / maxAbs;
      const toX = (rNorm) => padL + rNorm * plotW;
      const toY = (um) => zeroY - um * yScale;

      // Soft filled area between Δz curve and BFS zero baseline
      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, 'rgba(94, 242, 200, 0.28)');
      grad.addColorStop(0.5, 'rgba(94, 242, 200, 0.04)');
      grad.addColorStop(1, 'rgba(255, 190, 102, 0.26)');

      ctx.beginPath();
      ctx.moveTo(toX(0), zeroY);
      for (let i = 0; i < dep.points.length; i++) {
        const pt = dep.points[i];
        ctx.lineTo(toX(pt.rNorm), toY(pt.deltaBfsUm));
      }
      ctx.lineTo(toX(1), zeroY);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Glowing departure curve stroke
      ctx.save();
      ctx.shadowColor = 'rgba(94, 242, 200, 0.45)';
      ctx.shadowBlur = 5;
      ctx.strokeStyle = '#5ef2c8';
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      let peakPt = dep.points[0];
      for (let i = 0; i < dep.points.length; i++) {
        const pt = dep.points[i];
        const px = toX(pt.rNorm);
        const py = toY(pt.deltaBfsUm);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        if (Math.abs(pt.deltaBfsUm) > Math.abs(peakPt.deltaBfsUm)) {
          peakPt = pt;
        }
      }
      ctx.stroke();
      ctx.restore();

      // Peak departure callout dot
      const pkX = toX(peakPt.rNorm);
      const pkY = toY(peakPt.deltaBfsUm);
      ctx.fillStyle = peakPt.deltaBfsUm >= 0 ? '#5ef2c8' : '#ffbe66';
      ctx.beginPath();
      ctx.arc(pkX, pkY, 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = 'rgba(220, 240, 255, 0.85)';
      ctx.textAlign = pkX > w * 0.65 ? 'right' : 'left';
      const pkStr = Math.abs(peakPt.deltaBfsUm) >= 1000
        ? `${peakPt.deltaBfsUm >= 0 ? '+' : ''}${(peakPt.deltaBfsUm / 1000).toFixed(2)}mm`
        : `${peakPt.deltaBfsUm >= 0 ? '+' : ''}${peakPt.deltaBfsUm.toFixed(1)}μm`;
      const lblX = pkX > w * 0.65 ? pkX - 5 : pkX + 5;
      const lblY = pkY < padT + 10 ? pkY + 10 : pkY - 4;
      ctx.fillText(pkStr, lblX, lblY);
    }

    // Footer axis labels
    ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(126, 154, 190, 0.72)';
    ctx.textAlign = 'left';
    ctx.fillText('r=0', padL, h - 3);
    ctx.textAlign = 'center';
    ctx.fillText('Δz vs BFS (μm)', padL + plotW * 0.5, 9);
    ctx.textAlign = 'right';
    ctx.fillText(`R=${dep.halfAperture.toFixed(1)}mm`, padL + plotW, h - 3);

    ctx.restore();
  }

  _renderInspector() {
    const body = this.root.getElementById('inspector-body');
    if (!body) return;
    const el = this._getEditableElements().find((e) => e.id === this.state.selectedElementId);

    if (!el) {
      body.innerHTML = '<div class="inspector-empty">Click any glass element on the optical rail to edit curvature, Schott glass, or AR coating.</div>';
      return;
    }

    const glassOptionsHtml = (selectedId) => GLASS_LIST.map((g) => {
      const spec = glassSpecs(g.id);
      return `<option value="${g.id}" ${g.id === selectedId ? 'selected' : ''}>${g.name} (n=${spec.nd.toFixed(3)}, Vd=${spec.vd.toFixed(1)})</option>`;
    }).join('');

    const coatingOptionsHtml = (selected) => {
      const normSel = normalizeCoatingId(selected || 'none');
      const opts = [
        ['none', 'Uncoated Glass (Bare Fresnel)'],
        ['mgf2', 'Single-Layer λ/4 MgF₂ AR'],
        ['vcoat', 'V-Coat 550nm Laser (MgF₂/TiO₂)'],
        ['bbar4', 'Broadband AR (BBAR-4 · Zeiss T*)'],
        ['bragg', 'Dielectric Cold Mirror (Bragg)'],
        ['anamorphic_cyan', 'Cinema Cyan Flare Coat'],
        ['anamorphic_amber', 'Cinema Amber Flare Coat'],
        ['custom', 'Custom Thin-Film Stack'],
      ];
      return opts.map(([v, label]) => `<option value="${v}" ${v === normSel ? 'selected' : ''}>${label}</option>`).join('');
    };

    let html = `
      <div class="insp-header-row">
        <div class="insp-title">${el.name}</div>
        <div class="insp-actions">
          <button class="mini-btn" id="insp-toggle-en">${el.enabled === false ? 'Enable' : 'Bypass'}</button>
          <button class="mini-btn danger" id="insp-delete">Remove</button>
        </div>
      </div>
    `;

    const sliderRow = (id, label, min, max, step, val, unit = '') => {
      const display = (id === 'insp-r1' || id === 'insp-r2' || id === 'insp-r3' || id === 'insp-r') && (!val || Math.abs(val) < 10)
        ? 'Plano ∞'
        : `${Number(val).toFixed(step < 1 ? 1 : 0)}${unit}`;
      return `
        <div class="insp-row">
          <label for="${id}">${label}</label>
          <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">
          <span class="insp-val" id="${id}-val">${display}</span>
        </div>
      `;
    };

    // Position X (common to all)
    html += sliderRow('insp-x', 'Rail X', -10, 220, 0.5, el.x ?? 30, 'mm');

    if (el.type === 'lens') {
      html += `
        <div class="insp-select-row">
          <label for="insp-glass">Glass</label>
          <select id="insp-glass">${glassOptionsHtml(el.glass)}</select>
        </div>
        <div class="insp-select-row">
          <label for="insp-coating">Coating</label>
          <select id="insp-coating">${coatingOptionsHtml(el.coating)}</select>
        </div>
      `;
      html += sliderRow('insp-r1', 'Front R₁', -250, 250, 1, el.r1 ?? 50, 'mm');
      html += sliderRow('insp-r2', 'Back R₂', -250, 250, 1, el.r2 ?? -50, 'mm');
      html += sliderRow('insp-thick', 'Thick', 1.5, 22, 0.5, el.thickness ?? 6, 'mm');
      html += sliderRow('insp-diam', 'Diam Ø', 10, 72, 1, el.diameter ?? 40, 'mm');
    } else if (el.type === 'doublet') {
      html += `
        <div class="insp-select-row">
          <label for="insp-glass1">Front Glass</label>
          <select id="insp-glass1">${glassOptionsHtml(el.glass1)}</select>
        </div>
        <div class="insp-select-row">
          <label for="insp-glass2">Rear Glass</label>
          <select id="insp-glass2">${glassOptionsHtml(el.glass2)}</select>
        </div>
        <div class="insp-select-row">
          <label for="insp-coating">Coating</label>
          <select id="insp-coating">${coatingOptionsHtml(el.coating)}</select>
        </div>
      `;
      html += sliderRow('insp-r1', 'Front R₁', -250, 250, 1, el.r1 ?? 56, 'mm');
      html += sliderRow('insp-r2', 'Cement R₂', -250, 250, 1, el.r2 ?? -62, 'mm');
      html += sliderRow('insp-r3', 'Back R₃', -250, 250, 1, el.r3 ?? -145, 'mm');
      html += sliderRow('insp-t1', 'Thick t₁', 1.5, 16, 0.5, el.t1 ?? 8, 'mm');
      html += sliderRow('insp-t2', 'Thick t₂', 1.5, 12, 0.5, el.t2 ?? 3.5, 'mm');
      html += sliderRow('insp-diam', 'Diam Ø', 10, 72, 1, el.diameter ?? 42, 'mm');
    } else if (el.type === 'prism') {
      html += `
        <div class="insp-select-row">
          <label for="insp-glass">Crystal</label>
          <select id="insp-glass">${glassOptionsHtml(el.glass)}</select>
        </div>
        <div class="insp-select-row">
          <label for="insp-coating">Coating</label>
          <select id="insp-coating">${coatingOptionsHtml(el.coating)}</select>
        </div>
      `;
      html += sliderRow('insp-y', 'Offset Y', -45, 45, 0.5, el.y ?? 0, 'mm');
      html += sliderRow('insp-rot', 'Rotation', -180, 180, 1, el.rotation ?? 0, '°');
      if (!el.vertices) {
        html += sliderRow('insp-size', 'Size', 16, 70, 1, el.size ?? 40, 'mm');
      }
    } else if (el.type === 'aperture') {
      html += sliderRow('insp-diam', 'Iris Ø', 4, 52, 0.5, el.diameter ?? 28, 'mm');
      html += sliderRow('insp-blades', 'Blades', 5, 13, 1, el.blades ?? 9, '');
    } else if (el.type === 'mirror') {
      html += sliderRow('insp-y', 'Offset Y', -45, 45, 0.5, el.y ?? 0, 'mm');
      html += sliderRow('insp-r', 'Radius R', -300, 300, 2, el.r ?? 0, 'mm');
      html += sliderRow('insp-rot', 'Rotation', -180, 180, 1, el.rotation ?? 0, '°');
      html += sliderRow('insp-diam', 'Diam Ø', 12, 70, 1, el.diameter ?? 36, 'mm');
    } else if (el.type === 'grating') {
      const mode = el.mode === 'reflection' ? 'reflection' : 'transmission';
      const lpmm = Math.max(10, Number(el.linesPerMm) || 600);
      const pitchUm = 1000 / lpmm;
      const sin1 = (550 * 1e-6) * lpmm;
      const theta1Str = sin1 < 1 ? `${((Math.asin(sin1) * 180) / Math.PI).toFixed(1)}°` : 'Cutoff';
      const activeOrders = new Set(normalizeDiffractionOrders(el.orders, [-1, 0, 1, 2]));
      const orderBtns = [-2, -1, 0, 1, 2].map((m) => (
        `<button type="button" class="doe-order-chip ${activeOrders.has(m) ? 'active' : ''}" data-grating-order="${m}">${m > 0 ? `+${m}` : `${m}`}</button>`
      )).join('');

      html += `
        <div class="insp-select-row">
          <label for="insp-grating-mode">Mode</label>
          <select id="insp-grating-mode">
            <option value="transmission" ${mode === 'transmission' ? 'selected' : ''}>Transmission Grating</option>
            <option value="reflection" ${mode === 'reflection' ? 'selected' : ''}>Reflection Grating</option>
          </select>
        </div>
        <div class="doe-orders-row">
          <label>Orders m</label>
          <div class="doe-orders-group" id="insp-grating-orders">${orderBtns}</div>
        </div>
      `;
      html += sliderRow('insp-lpmm', 'Grooves', 100, 1500, 10, lpmm, ' l/mm');
      html += sliderRow('insp-blaze', 'Blaze θ_B', 0, 35, 1, el.blazeAngleDeg ?? 20, '°');
      html += sliderRow('insp-rot', 'Rotation', -60, 60, 1, el.rotation ?? 0, '°');
      html += sliderRow('insp-y', 'Offset Y', -45, 45, 0.5, el.y ?? 0, 'mm');
      html += sliderRow('insp-diam', 'Diam Ø', 12, 68, 1, el.diameter ?? 42, 'mm');
      html += `
        <div class="doe-meta-strip" id="doe-grating-meta">
          <div class="doe-meta-cell"><span class="doe-meta-lbl">Pitch d</span><span class="doe-meta-val" id="doe-val-pitch">${pitchUm.toFixed(2)} μm</span></div>
          <div class="doe-meta-cell"><span class="doe-meta-lbl">θ₊₁ (550nm)</span><span class="doe-meta-val" id="doe-val-t1">${theta1Str}</span></div>
          <div class="doe-meta-cell"><span class="doe-meta-lbl">Blaze Envelope</span><span class="doe-meta-val">sinc²</span></div>
        </div>
      `;
    } else if (el.type === 'zoneplate') {
      const f0 = Number.isFinite(el.focalLength0) ? el.focalLength0 : 120;
      const wl0 = Number.isFinite(el.designWavelengthNm) ? el.designWavelengthNm : FRAUNHOFER.d;
      const order = Number.isFinite(el.order) ? Math.round(el.order) : 1;
      const profile = el.doeProfile === 'binary' ? 'binary' : 'kinoform';
      const fRed = zonePlateFocalLength(f0, FRAUNHOFER.C, wl0, order);
      const fBlue = zonePlateFocalLength(f0, FRAUNHOFER.F, wl0, order);
      const fmtF = (val) => (!Number.isFinite(val) ? '∞' : Math.abs(val) >= 1000 ? `${(val / 1000).toFixed(2)}m` : `${val.toFixed(1)}mm`);

      html += `
        <div class="insp-select-row">
          <label for="insp-zp-profile">DOE Type</label>
          <select id="insp-zp-profile">
            <option value="kinoform" ${profile === 'kinoform' ? 'selected' : ''}>Kinoform Phase Lens (Blazed)</option>
            <option value="binary" ${profile === 'binary' ? 'selected' : ''}>Binary Fresnel Zone Plate</option>
          </select>
        </div>
        <div class="insp-select-row">
          <label for="insp-zp-order">Order m</label>
          <select id="insp-zp-order">
            ${[-2, -1, 0, 1, 2].map((m) => `<option value="${m}" ${m === order ? 'selected' : ''}>m = ${m > 0 ? `+${m}` : m}</option>`).join('')}
          </select>
        </div>
      `;
      html += sliderRow('insp-f0', 'Design f₀', -2200, 2200, 10, f0, 'mm');
      html += sliderRow('insp-wl0', 'Design λ₀', 440, 680, 5, Math.round(wl0), 'nm');
      html += sliderRow('insp-diam', 'Diam Ø', 12, 68, 1, el.diameter ?? 40, 'mm');
      html += `
        <div class="doe-quick-row">
          <button type="button" class="mini-btn mini-btn-doe" data-zp-preset="90">f₀=90mm (Solo ZP)</button>
          <button type="button" class="mini-btn mini-btn-doe" data-zp-preset="1440">f₀=1440mm (Hybrid DO)</button>
        </div>
        <div class="doe-meta-strip" id="doe-zp-meta">
          <div class="doe-meta-cell"><span class="doe-meta-lbl">Abbe V_d</span><span class="doe-meta-val neg">${DIFFRACTIVE_ABBE_D.toFixed(2)}</span></div>
          <div class="doe-meta-cell"><span class="doe-meta-lbl">f(Red 656)</span><span class="doe-meta-val" id="doe-val-fred">${fmtF(fRed)}</span></div>
          <div class="doe-meta-cell"><span class="doe-meta-lbl">f(Blue 486)</span><span class="doe-meta-val" id="doe-val-fblue">${fmtF(fBlue)}</span></div>
        </div>
      `;
    } else if (el.type === 'grin') {
      const s = normalizeGrinSurface(el);
      const modeVal = s.profile === 'radial'
        ? 'radial'
        : (s.deltaN < 0 ? 'mirage-inferior' : 'mirage-superior');

      html += `
        <div class="insp-select-row">
          <label for="insp-grin-profile">GRIN Profile</label>
          <select id="insp-grin-profile">
            <option value="radial" ${modeVal === 'radial' ? 'selected' : ''}>Radial SELFOC Rod (Parabolic)</option>
            <option value="mirage-inferior" ${modeVal === 'mirage-inferior' ? 'selected' : ''}>Desert Mirage (Hot Inferior)</option>
            <option value="mirage-superior" ${modeVal === 'mirage-superior' ? 'selected' : ''}>Arctic Superior (Fata Morgana)</option>
          </select>
        </div>
      `;

      const preciseSlider = (id, label, min, max, step, val, decimals, unit = '') => `
        <div class="insp-row">
          <label for="${id}">${label}</label>
          <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">
          <span class="insp-val" id="${id}-val">${Number(val).toFixed(decimals)}${unit}</span>
        </div>
      `;

      if (s.profile === 'radial') {
        const pitchMm = grinPitch(s.g);
        const qPitchMm = grinQuarterPitch(s.g);
        const pitchFrac = Number.isFinite(pitchMm) && pitchMm > 0 ? s.length / pitchMm : 0;
        const nEdge = evaluateGrinField(s, s.x, s.y0 + s.halfAperture, 0, FRAUNHOFER.d).n;

        html += `
          <div class="insp-select-row">
            <label for="insp-glass">Dispersion</label>
            <select id="insp-glass">${glassOptionsHtml(s.glass)}</select>
          </div>
          <div class="insp-select-row">
            <label for="insp-coating">Coating</label>
            <select id="insp-coating">${coatingOptionsHtml(el.coating)}</select>
          </div>
        `;
        html += preciseSlider('insp-grin-g', 'Grad g', 0.005, 0.085, 0.001, s.g, 3, '/mm');
        html += preciseSlider('insp-grin-n0', 'Base n₀', 1.35, 2.00, 0.01, s.n0, 2, '');
        html += sliderRow('insp-grin-len', 'Length L', 12, 160, 1, s.length, 'mm');
        html += sliderRow('insp-diam', 'Diam Ø', 10, 56, 1, el.diameter ?? 30, 'mm');
        html += sliderRow('insp-y', 'Offset Y', -35, 35, 0.5, el.y ?? 0, 'mm');
        html += `
          <div class="doe-quick-row">
            <button type="button" class="mini-btn mini-btn-grin" data-grin-pitch="0.25" title="Set rod length to exact quarter-pitch P/4 = π/(2g)">¼P Focus</button>
            <button type="button" class="mini-btn mini-btn-grin" data-grin-pitch="0.5" title="Set rod length to exact half-pitch P/2 = π/g">½P Relay</button>
            <button type="button" class="mini-btn mini-btn-grin" data-grin-pitch="0.75" title="Set rod length to exact 3/4-pitch 3π/(2g)">¾P Wave</button>
          </div>
          <div class="grin-meta-strip" id="grin-meta-strip">
            <div class="doe-meta-cell"><span class="doe-meta-lbl">Pitch P</span><span class="doe-meta-val" id="grin-val-pitch">${pitchMm.toFixed(1)}mm</span></div>
            <div class="doe-meta-cell"><span class="doe-meta-lbl">¼P Focus</span><span class="doe-meta-val" id="grin-val-qpitch">${qPitchMm.toFixed(1)}mm</span></div>
            <div class="doe-meta-cell"><span class="doe-meta-lbl">L/P · n_edge</span><span class="doe-meta-val" id="grin-val-edge">${pitchFrac.toFixed(2)}P · ${nEdge.toFixed(2)}</span></div>
          </div>
        `;
      } else {
        const isInf = s.deltaN < 0;
        const maxTurn = mirageMaxTurningAngleDeg(s, FRAUNHOFER.d);
        const nGround = evaluateGrinField(s, s.x, s.yGround, 0, FRAUNHOFER.d).n;

        html += preciseSlider('insp-grin-dn', '|Δn| Grad', 0.005, 0.140, 0.002, Math.abs(s.deltaN), 3, '');
        html += sliderRow('insp-grin-h', 'Scale H', 3, 28, 0.5, s.scaleHeight, 'mm');
        html += preciseSlider('insp-grin-n0', 'Base n₀', 1.000, 1.150, 0.005, s.n0, 3, '');
        html += sliderRow('insp-grin-len', 'Length L', 30, 180, 2, s.length, 'mm');
        html += sliderRow('insp-diam', 'Height Ø', 18, 70, 2, el.diameter ?? 46, 'mm');
        html += sliderRow('insp-y', 'Offset Y', -30, 30, 0.5, el.y ?? 0, 'mm');
        html += `
          <div class="grin-meta-strip ${isInf ? 'mirage-inferior' : 'mirage-superior'}" id="grin-meta-strip">
            <div class="doe-meta-cell"><span class="doe-meta-lbl">Max Turn θ</span><span class="doe-meta-val ${isInf ? 'warm' : ''}" id="grin-val-turn">${maxTurn.toFixed(1)}°</span></div>
            <div class="doe-meta-cell"><span class="doe-meta-lbl">Ground n</span><span class="doe-meta-val" id="grin-val-ngnd">${nGround.toFixed(4)}</span></div>
            <div class="doe-meta-cell"><span class="doe-meta-lbl">Mirage Bend</span><span class="doe-meta-val ${isInf ? 'warm' : ''}" id="grin-val-dir">${isInf ? 'Upward ↑' : 'Downward ↓'}</span></div>
          </div>
        `;
      }
    }

    // M11: Even-Order Polynomial Asphere Section (ISO 10110: k, A4, A6, A8, A10 + BFS Departure Sparkline + Auto-k/A4)
    const supportsAsphere = el.type === 'lens' || el.type === 'doublet' || el.type === 'mirror';
    let surfProps = null;
    if (supportsAsphere) {
      surfProps = this._getActiveSurfaceProps(el, this.state.asphereSurfaceIdx);
      this.state.asphereSurfaceIdx = surfProps.idx;

      const kCur = el[surfProps.kKey] || 0;
      const aCur = el[surfProps.asphKey] || {};
      const a4Cur = aCur.a4 || 0;
      const a6Cur = aCur.a6 || 0;
      const a8Cur = aCur.a8 || 0;
      const a10Cur = aCur.a10 || 0;

      const surfTabsHtml = el.type === 'lens'
        ? `
          <div class="segmented asph-surf-tabs" role="group" aria-label="Asphere Surface">
            <button class="seg-btn ${surfProps.idx === 1 ? 'active' : ''}" data-asph-surf="1">Front S₁</button>
            <button class="seg-btn ${surfProps.idx === 2 ? 'active' : ''}" data-asph-surf="2">Rear S₂</button>
          </div>
        `
        : el.type === 'doublet'
        ? `
          <div class="segmented asph-surf-tabs" role="group" aria-label="Asphere Surface">
            <button class="seg-btn ${surfProps.idx === 1 ? 'active' : ''}" data-asph-surf="1">S₁</button>
            <button class="seg-btn ${surfProps.idx === 2 ? 'active' : ''}" data-asph-surf="2">S₂</button>
            <button class="seg-btn ${surfProps.idx === 3 ? 'active' : ''}" data-asph-surf="3">S₃</button>
          </div>
        `
        : `<span class="asph-surf-pill">Mirror S₁</span>`;

      const asphParamRow = (key, label, val, minScaled, maxScaled, stepScaled, scale, isConic = false) => {
        const scaled = val / scale;
        const effMin = Math.min(minScaled, Math.floor(scaled * 1.15));
        const effMax = Math.max(maxScaled, Math.ceil(scaled * 1.15));
        return `
          <div class="asph-row">
            <label for="asph-${key}">${label}</label>
            <input type="range" id="asph-${key}" min="${effMin}" max="${effMax}" step="${stepScaled}" value="${scaled}">
            <input type="text" class="asph-num" id="asph-${key}-num" value="${this._formatAsphereNumber(val, isConic)}" spellcheck="false" aria-label="${label} coefficient">
          </div>
        `;
      };

      html += `
        <div class="asph-section" id="asph-section">
          <div class="asph-head">
            <span class="asph-title">Even Asphere · ISO 10110</span>
            ${surfTabsHtml}
          </div>
          <div class="asph-spark-wrap">
            <canvas id="asph-departure-canvas" class="asph-spark-canvas"></canvas>
          </div>
          <div class="asph-meta-row">
            <span>Δz <strong id="asph-meta-dz">0.0 μm</strong></span>
            <span>BFS <strong id="asph-meta-bfs">—</strong></span>
            <span>Slope <strong id="asph-meta-slope">0.0 mrad</strong></span>
          </div>
          <div class="asph-controls">
            ${asphParamRow('k', 'k', kCur, -4, 2, 0.01, 1, true)}
            ${asphParamRow('a4', 'A₄', a4Cur, -50, 50, 0.05, 1e-6, false)}
            ${asphParamRow('a6', 'A₆', a6Cur, -50, 50, 0.05, 1e-9, false)}
            ${asphParamRow('a8', 'A₈', a8Cur, -50, 50, 0.05, 1e-12, false)}
            ${asphParamRow('a10', 'A₁₀', a10Cur, -50, 50, 0.05, 1e-15, false)}
          </div>
          <div class="asph-actions">
            <button class="asph-auto-btn" id="btn-auto-asphere" title="Solve conic k & A4 on this surface to collapse marginal spherical aberration caustics to a diffraction-limited focus">Zero Spherical Aberration (Auto-k/A4)</button>
            <button class="mini-btn" id="btn-reset-asphere" title="Reset k and A4–A10 on this surface to pure sphere">Reset</button>
          </div>
          ${this.state.asphereStatusMsg ? `<div class="asph-status" id="asph-status">${this.state.asphereStatusMsg}</div>` : ''}
        </div>
      `;
    }

    body.innerHTML = html;

    // Bind inspector events
    body.querySelector('#insp-toggle-en')?.addEventListener('click', () => {
      el.enabled = el.enabled === false ? true : false;
      this._renderElementChips();
      this._renderInspector();
      this.scheduleRender();
    });
    body.querySelector('#insp-delete')?.addEventListener('click', () => this.removeSelectedElement());

    const refreshSparkline = () => {
      if (supportsAsphere) {
        this._renderAsphericDepartureSparkline(el, this.state.asphereSurfaceIdx);
      }
    };

    const bindNum = (id, prop, unit = '', decimals = 1, onExtra = null) => {
      const inp = body.querySelector(`#${id}`);
      const valSpan = body.querySelector(`#${id}-val`);
      inp?.addEventListener('input', () => {
        const v = parseFloat(inp.value);
        // Treat tiny curvature near 0 as plano (0) to avoid unstable tiny sphere radius
        if ((prop === 'r1' || prop === 'r2' || prop === 'r3' || prop === 'r') && Math.abs(v) < 10) {
          el[prop] = 0;
          if (valSpan) valSpan.textContent = 'Plano ∞';
        } else {
          el[prop] = v;
          if (valSpan) valSpan.textContent = `${v.toFixed(decimals)}${unit}`;
        }
        if (onExtra) onExtra(v);
        this.scheduleRender();
      });
    };

    bindNum('insp-x', 'x', 'mm', 1);
    bindNum('insp-y', 'y', 'mm', 1);
    bindNum('insp-r1', 'r1', 'mm', 0, refreshSparkline);
    bindNum('insp-r2', 'r2', 'mm', 0, refreshSparkline);
    bindNum('insp-r3', 'r3', 'mm', 0, refreshSparkline);
    bindNum('insp-r', 'r', 'mm', 0, refreshSparkline);
    bindNum('insp-thick', 'thickness', 'mm', 1);
    bindNum('insp-t1', 't1', 'mm', 1);
    bindNum('insp-t2', 't2', 'mm', 1);
    bindNum('insp-diam', 'diameter', 'mm', 0, () => {
      this._renderElementChips();
      refreshSparkline();
    });
    bindNum('insp-rot', 'rotation', '°', 0);
    bindNum('insp-size', 'size', 'mm', 0);
    bindNum('insp-blades', 'blades', '', 0, (v) => {
      this.state.opticsHints.apertureBlades = Math.round(v);
      this._syncBokehControls();
    });

    // M16: Grating & Fresnel Zone Plate (DOE) Inspector Bindings
    const updateGratingMeta = () => {
      const lpmm = Math.max(10, Number(el.linesPerMm) || 600);
      const pitchEl = body.querySelector('#doe-val-pitch');
      const t1El = body.querySelector('#doe-val-t1');
      if (pitchEl) pitchEl.textContent = `${(1000 / lpmm).toFixed(2)} μm`;
      if (t1El) {
        const s1 = (550 * 1e-6) * lpmm;
        t1El.textContent = s1 < 1 ? `${((Math.asin(s1) * 180) / Math.PI).toFixed(1)}°` : 'Cutoff';
      }
    };

    const updateZonePlateMeta = () => {
      const f0 = Number.isFinite(el.focalLength0) ? el.focalLength0 : 120;
      const wl0 = Number.isFinite(el.designWavelengthNm) ? el.designWavelengthNm : FRAUNHOFER.d;
      const order = Number.isFinite(el.order) ? Math.round(el.order) : 1;
      const fmtF = (val) => (!Number.isFinite(val) ? '∞' : Math.abs(val) >= 1000 ? `${(val / 1000).toFixed(2)}m` : `${val.toFixed(1)}mm`);
      const redEl = body.querySelector('#doe-val-fred');
      const blueEl = body.querySelector('#doe-val-fblue');
      if (redEl) redEl.textContent = fmtF(zonePlateFocalLength(f0, FRAUNHOFER.C, wl0, order));
      if (blueEl) blueEl.textContent = fmtF(zonePlateFocalLength(f0, FRAUNHOFER.F, wl0, order));
    };

    bindNum('insp-lpmm', 'linesPerMm', ' l/mm', 0, () => {
      updateGratingMeta();
      this._renderElementChips();
    });
    bindNum('insp-blaze', 'blazeAngleDeg', '°', 0);
    bindNum('insp-f0', 'focalLength0', 'mm', 0, (v) => {
      if (Math.abs(v) < 20) el.focalLength0 = v < 0 ? -20 : 20;
      updateZonePlateMeta();
      this._renderElementChips();
    });
    bindNum('insp-wl0', 'designWavelengthNm', 'nm', 0, updateZonePlateMeta);

    body.querySelector('#insp-grating-mode')?.addEventListener('change', (e) => {
      el.mode = e.target.value === 'reflection' ? 'reflection' : 'transmission';
      el.blazeAngleDeg = el.mode === 'reflection' ? 12 : 20;
      this._renderInspector();
      this.scheduleRender();
    });

    body.querySelectorAll('[data-grating-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = parseInt(btn.dataset.gratingOrder, 10);
        const cur = new Set(normalizeDiffractionOrders(el.orders, [-1, 0, 1, 2]));
        if (cur.has(m)) {
          if (cur.size > 1) cur.delete(m);
        } else {
          cur.add(m);
        }
        el.orders = [...cur].sort((a, b) => a - b);
        btn.classList.toggle('active', cur.has(m));
        this.scheduleRender();
      });
    });

    body.querySelector('#insp-zp-profile')?.addEventListener('change', (e) => {
      el.doeProfile = e.target.value === 'binary' ? 'binary' : 'kinoform';
      this.scheduleRender();
    });

    body.querySelector('#insp-zp-order')?.addEventListener('change', (e) => {
      el.order = parseInt(e.target.value, 10) || 0;
      updateZonePlateMeta();
      this.scheduleRender();
    });

    body.querySelectorAll('[data-zp-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = parseFloat(btn.dataset.zpPreset);
        if (Number.isFinite(val)) {
          el.focalLength0 = val;
          this._renderElementChips();
          this._renderInspector();
          this.scheduleRender();
        }
      });
    });

    // M17: GRIN Media & Atmospheric Mirage Inspector Bindings
    const updateGrinMeta = () => {
      if (el.type !== 'grin') return;
      const s = normalizeGrinSurface(el);
      if (s.profile === 'radial') {
        const pMm = grinPitch(s.g);
        const qMm = grinQuarterPitch(s.g);
        const pFrac = Number.isFinite(pMm) && pMm > 0 ? s.length / pMm : 0;
        const nEdge = evaluateGrinField(s, s.x, s.y0 + s.halfAperture, 0, FRAUNHOFER.d).n;
        const pEl = body.querySelector('#grin-val-pitch');
        const qEl = body.querySelector('#grin-val-qpitch');
        const eEl = body.querySelector('#grin-val-edge');
        if (pEl) pEl.textContent = `${pMm.toFixed(1)}mm`;
        if (qEl) qEl.textContent = `${qMm.toFixed(1)}mm`;
        if (eEl) eEl.textContent = `${pFrac.toFixed(2)}P · ${nEdge.toFixed(2)}`;
      } else {
        const maxT = mirageMaxTurningAngleDeg(s, FRAUNHOFER.d);
        const nGnd = evaluateGrinField(s, s.x, s.yGround, 0, FRAUNHOFER.d).n;
        const tEl = body.querySelector('#grin-val-turn');
        const gEl = body.querySelector('#grin-val-ngnd');
        if (tEl) tEl.textContent = `${maxT.toFixed(1)}°`;
        if (gEl) gEl.textContent = nGnd.toFixed(4);
      }
    };

    if (el.type === 'grin') {
      // Keep yGround synced when y or diameter changes on a mirage slab
      const syncMirageGround = () => {
        if (el.profile === 'mirage') {
          el.yGround = (el.y || 0) - ((el.diameter || 46) * 0.5);
        }
        updateGrinMeta();
      };
      body.querySelector('#insp-y')?.addEventListener('input', syncMirageGround);
      body.querySelector('#insp-diam')?.addEventListener('input', syncMirageGround);

      bindNum('insp-grin-g', 'g', '/mm', 3, () => {
        updateGrinMeta();
        this._renderElementChips();
      });
      bindNum('insp-grin-n0', 'n0', '', el.profile === 'mirage' ? 3 : 2, updateGrinMeta);
      bindNum('insp-grin-len', 'length', 'mm', 0, updateGrinMeta);
      bindNum('insp-grin-h', 'scaleHeight', 'mm', 1, updateGrinMeta);

      const dnInp = body.querySelector('#insp-grin-dn');
      const dnVal = body.querySelector('#insp-grin-dn-val');
      dnInp?.addEventListener('input', () => {
        const mag = Math.abs(parseFloat(dnInp.value) || 0.055);
        const sign = el.mirageMode === 'superior' ? 1 : -1;
        el.deltaN = sign * mag;
        if (dnVal) dnVal.textContent = mag.toFixed(3);
        updateGrinMeta();
        this.scheduleRender();
      });

      body.querySelector('#insp-grin-profile')?.addEventListener('change', (e) => {
        const v = e.target.value;
        if (v === 'radial') {
          el.profile = 'radial';
          el.name = 'SELFOC Parabolic GRIN Rod';
          el.n0 = Number.isFinite(el.n0) && el.n0 >= 1.3 ? el.n0 : 1.62;
          el.g = Number.isFinite(el.g) && el.g > 0.001 ? el.g : 0.042;
          el.length = Math.min(120, Math.max(24, el.length || 92));
          el.diameter = Math.min(42, Math.max(16, el.diameter || 30));
          el.glass = el.glass || 'F2';
          el.coating = el.coating || 'mgf2';
        } else if (v === 'mirage-inferior') {
          el.profile = 'mirage';
          el.mirageMode = 'inferior';
          el.name = 'Desert Inferior Mirage Layer';
          el.n0 = airRefractiveIndex(FRAUNHOFER.d);
          el.deltaN = -Math.max(0.015, Math.abs(el.deltaN || 0.058));
          el.scaleHeight = el.scaleHeight || 11.5;
          el.length = Math.max(80, el.length || 118);
          el.diameter = Math.max(36, el.diameter || 46);
          el.yGround = (el.y || 0) - el.diameter * 0.5;
        } else {
          el.profile = 'mirage';
          el.mirageMode = 'superior';
          el.name = 'Arctic Superior Fata Morgana';
          el.n0 = airRefractiveIndex(FRAUNHOFER.d);
          el.deltaN = Math.max(0.015, Math.abs(el.deltaN || 0.058));
          el.scaleHeight = el.scaleHeight || 11.5;
          el.length = Math.max(80, el.length || 118);
          el.diameter = Math.max(36, el.diameter || 46);
          el.yGround = (el.y || 0) - el.diameter * 0.5;
        }
        this._renderElementChips();
        this._renderInspector();
        this._syncCoatingPanel();
        this.scheduleRender();
      });

      body.querySelectorAll('[data-grin-pitch]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const frac = parseFloat(btn.dataset.grinPitch);
          const p = grinPitch(el.g ?? 0.042);
          if (Number.isFinite(frac) && Number.isFinite(p)) {
            el.length = Math.max(10, Math.min(180, Number((p * frac).toFixed(1))));
            this._renderInspector();
            this.scheduleRender();
          }
        });
      });
    }

    body.querySelector('#insp-glass')?.addEventListener('change', (e) => {
      el.glass = e.target.value;
      this._renderElementChips();
      this._syncCoatingPanel();
      this.scheduleRender();
    });
    body.querySelector('#insp-glass1')?.addEventListener('change', (e) => {
      el.glass1 = e.target.value;
      this._renderElementChips();
      this._syncCoatingPanel();
      this.scheduleRender();
    });
    body.querySelector('#insp-glass2')?.addEventListener('change', (e) => {
      el.glass2 = e.target.value;
      this._renderElementChips();
      this._syncCoatingPanel();
      this.scheduleRender();
    });
    body.querySelector('#insp-coating')?.addEventListener('change', (e) => {
      const nextCoat = e.target.value;
      if (nextCoat === 'custom' && (!Array.isArray(el.coatingStack) || el.coatingStack.length === 0)) {
        const cur = resolveCoatingStack(el.coating, el.coatingStack, el.coatingLambdaNm);
        el.coatingStack = cur.layers.length > 0
          ? cloneCoatingLayers(cur.layers)
          : cloneCoatingLayers(COATING_RECIPES.custom.layers);
      }
      el.coating = nextCoat;
      this.state.primaryCoatingOverride = null;
      this._syncCoatingPanel();
      this.scheduleRender();
    });

    // Bind Even-Asphere Section controls
    if (supportsAsphere && surfProps) {
      // Surface switcher (Front S1 / Rear S2 / S3)
      body.querySelectorAll('[data-asph-surf]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.state.asphereSurfaceIdx = parseInt(btn.dataset.asphSurf, 10) || 1;
          this.state.asphereStatusMsg = '';
          this._renderInspector();
        });
      });

      const ensureAsphObj = () => {
        if (!el[surfProps.asphKey] || typeof el[surfProps.asphKey] !== 'object') {
          el[surfProps.asphKey] = { a4: 0, a6: 0, a8: 0, a10: 0 };
        }
        return el[surfProps.asphKey];
      };

      const bindAsphCoeff = (key, scale, isConic = false) => {
        const rangeEl = body.querySelector(`#asph-${key}`);
        const numEl = body.querySelector(`#asph-${key}-num`);
        if (!rangeEl || !numEl) return;

        const applyValue = (rawVal, syncSlider, syncText) => {
          const cleanVal = !Number.isFinite(rawVal) || Math.abs(rawVal) < (isConic ? 1e-6 : 1e-20) ? 0 : rawVal;
          if (isConic) {
            el[surfProps.kKey] = cleanVal;
          } else {
            const obj = ensureAsphObj();
            obj[key] = cleanVal;
          }
          if (syncSlider) {
            const scaled = cleanVal / scale;
            if (scaled < parseFloat(rangeEl.min)) rangeEl.min = String(Math.floor(scaled * 1.15));
            if (scaled > parseFloat(rangeEl.max)) rangeEl.max = String(Math.ceil(scaled * 1.15));
            rangeEl.value = String(scaled);
          }
          if (syncText) {
            numEl.value = this._formatAsphereNumber(cleanVal, isConic);
          }
          this._renderElementChips();
          this._renderAsphericDepartureSparkline(el, surfProps.idx);
          this.scheduleRender();
        };

        rangeEl.addEventListener('input', () => {
          const val = parseFloat(rangeEl.value) * scale;
          applyValue(val, false, true);
        });

        numEl.addEventListener('change', () => {
          const parsed = parseFloat(numEl.value.trim());
          if (Number.isFinite(parsed)) {
            applyValue(parsed, true, true);
          } else {
            const cur = isConic ? (el[surfProps.kKey] || 0) : ((el[surfProps.asphKey] || {})[key] || 0);
            numEl.value = this._formatAsphereNumber(cur, isConic);
          }
        });
      };

      bindAsphCoeff('k', 1, true);
      bindAsphCoeff('a4', 1e-6, false);
      bindAsphCoeff('a6', 1e-9, false);
      bindAsphCoeff('a8', 1e-12, false);
      bindAsphCoeff('a10', 1e-15, false);

      // 1-click "Zero Spherical Aberration (Auto-k/A4)" helper
      body.querySelector('#btn-auto-asphere')?.addEventListener('click', () => {
        const res = optimizeSurfaceAsphereForSA(
          this.state.elements,
          el.id,
          surfProps.idx,
          {
            beamHeight: this.state.source.beamHeight ?? 32,
            sourceX: this.state.source.x ?? -22,
          }
        );
        if (!res.ok) {
          this.state.asphereStatusMsg = res.reason || 'Unable to optimize this surface.';
          this._renderInspector();
          return;
        }
        el[surfProps.kKey] = res.k;
        el[surfProps.asphKey] = {
          a4: res.a4,
          a6: res.a6,
          a8: res.a8,
          a10: res.a10,
        };
        if (Number.isFinite(res.focusX) && res.focusX >= 10 && res.focusX <= 260) {
          this.state.sensorX = res.focusX;
        }
        const fmtSpot = (mm) => (mm < 0.1 ? `${(mm * 1000).toFixed(1)} μm` : `${mm.toFixed(3)} mm`);
        this.state.asphereStatusMsg = `SA RMS: ${fmtSpot(res.rmsBeforeMm)} → ${fmtSpot(res.rmsAfterMm)} (−${res.reductionPct.toFixed(1)}%)`;
        this._renderElementChips();
        this._renderInspector();
        this.scheduleRender();
      });

      // Reset active surface asphere to pure sphere
      body.querySelector('#btn-reset-asphere')?.addEventListener('click', () => {
        el[surfProps.kKey] = 0;
        el[surfProps.asphKey] = { a4: 0, a6: 0, a8: 0, a10: 0 };
        this.state.asphereStatusMsg = `${surfProps.label} reset to pure sphere`;
        this._renderElementChips();
        this._renderInspector();
        this.scheduleRender();
      });

      // Render live Aspheric Departure sparkline immediately
      this._renderAsphericDepartureSparkline(el, surfProps.idx);
    }
  }

  _bindCanvasInteractions() {
    const canvas = this.benchCanvas;
    if (!canvas) return;

    const getPos = (evt) => {
      const rect = canvas.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    canvas.addEventListener('pointerdown', (evt) => {
      const pos = getPos(evt);
      const hitState = { ...this.state, elements: this._getEditableElements() };
      const hit = this.renderer.hitTest(pos.x, pos.y, hitState);
      canvas.setPointerCapture(evt.pointerId);

      if (hit && hit.kind === 'sensor') {
        this.state.draggingKind = 'sensor';
        this.state.dragStartWorld = this.renderer.screenToWorld(pos.x, pos.y);
        this.state.dragInitialPos = { x: this.state.sensorX };
      } else if (hit && hit.kind === 'element') {
        const changed = this.state.selectedElementId !== hit.element.id;
        this.state.selectedElementId = hit.element.id;
        if (changed) {
          this.state.asphereSurfaceIdx = this._defaultSurfaceIdxForElement(hit.element);
          this.state.asphereStatusMsg = '';
        }
        this.state.draggingKind = 'element';
        this.state.dragStartWorld = this.renderer.screenToWorld(pos.x, pos.y);
        this.state.dragInitialPos = { x: hit.element.x, y: hit.element.y || 0 };
        this._renderElementChips();
        this._renderInspector();
        this._syncCoatingPanel();
      } else if (hit && hit.kind === 'source') {
        this.state.draggingKind = 'source';
        this.state.dragStartWorld = this.renderer.screenToWorld(pos.x, pos.y);
        this.state.dragInitialPos = { x: this.state.source.x, y: this.state.source.y };
      } else {
        this.state.draggingKind = 'pan';
        this.state.dragStartScreen = pos;
      }
      this.scheduleRender();
    });

    canvas.addEventListener('pointermove', (evt) => {
      const pos = getPos(evt);
      if (this.state.draggingKind) {
        if (this.state.draggingKind === 'pan') {
          const dx = pos.x - this.state.dragStartScreen.x;
          const dy = pos.y - this.state.dragStartScreen.y;
          this.state.dragStartScreen = pos;
          this.renderer.panByPixels(dx, dy);
        } else {
          const wpt = this.renderer.screenToWorld(pos.x, pos.y);
          const dx = wpt.x - this.state.dragStartWorld.x;
          const dy = wpt.y - this.state.dragStartWorld.y;

          if (this.state.draggingKind === 'sensor') {
            this.state.sensorX = Math.max(-10, Math.min(280, this.state.dragInitialPos.x + dx));
          } else if (this.state.draggingKind === 'element') {
            const el = this._getEditableElements().find((e) => e.id === this.state.selectedElementId);
            if (el) {
              el.x = Math.max(-15, Math.min(240, this.state.dragInitialPos.x + dx));
              if (el.type === 'prism' || el.type === 'mirror' || el.type === 'grating' || el.type === 'grin') {
                const nextY = Math.max(-55, Math.min(55, this.state.dragInitialPos.y + dy));
                el.y = nextY;
                if (el.type === 'grin' && el.profile === 'mirage') {
                  el.yGround = nextY - ((el.diameter || 46) * 0.5);
                }
              }
              const xInp = this.root.getElementById('insp-x');
              const xVal = this.root.getElementById('insp-x-val');
              if (xInp) xInp.value = el.x;
              if (xVal) xVal.textContent = `${el.x.toFixed(1)}mm`;
              const yInp = this.root.getElementById('insp-y');
              const yVal = this.root.getElementById('insp-y-val');
              if (yInp && el.y !== undefined) yInp.value = el.y;
              if (yVal && el.y !== undefined) yVal.textContent = `${el.y.toFixed(1)}mm`;
            }
          } else if (this.state.draggingKind === 'source') {
            this.state.source.x = Math.max(-60, Math.min(20, this.state.dragInitialPos.x + dx));
            this.state.source.y = Math.max(-45, Math.min(45, this.state.dragInitialPos.y + dy));
          }
        }
        this.scheduleRender();
      } else {
        // Hover feedback
        const hitState = { ...this.state, elements: this._getEditableElements() };
        const hit = this.renderer.hitTest(pos.x, pos.y, hitState);
        const newHover = hit && hit.kind === 'element' ? hit.element.id : null;
        canvas.style.cursor = hit
          ? (hit.kind === 'sensor' ? 'ew-resize' : 'grab')
          : 'default';
        if (newHover !== this.state.hoveredElementId) {
          this.state.hoveredElementId = newHover;
          this.scheduleRender();
        }
      }
    });

    const endDrag = () => {
      if (this.state.draggingKind) {
        this.state.draggingKind = null;
        this.scheduleRender();
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // Wheel zoom centered at cursor
    canvas.addEventListener('wheel', (evt) => {
      evt.preventDefault();
      const pos = getPos(evt);
      const factor = evt.deltaY > 0 ? 1.12 : 0.89;
      this.renderer.zoomAt(pos.x, pos.y, factor);
      this.scheduleRender();
    }, { passive: false });

    // Double-click resets bench framing
    canvas.addEventListener('dblclick', () => {
      const preset = getPresetById(this.state.presetId);
      this.renderer.setViewBounds(preset.viewBounds);
      this.scheduleRender();
    });
  }

  _bindDLSControls() {
    const toggleBtn = this.root.getElementById('btn-dls-toggle');
    toggleBtn?.addEventListener('click', () => {
      this.dls.collapsed = !this.dls.collapsed;
      this._syncDLSUI();
      if (!this.dls.collapsed) this._renderDLSSparkline();
    });

    const toggleRun = () => {
      if (this.dls.running) {
        this.stopDLSOptimization();
      } else {
        if (this.dls.collapsed) {
          this.dls.collapsed = false;
        }
        this.startDLSOptimization();
      }
    };

    this.root.getElementById('btn-dls-quick')?.addEventListener('click', toggleRun);
    this.root.getElementById('btn-dls-run')?.addEventListener('click', toggleRun);
    this.root.getElementById('btn-dls-undo')?.addEventListener('click', () => this.undoDLSOptimization());

    this.root.querySelectorAll('[data-dls-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.dlsPreset;
        if (DLS_PRESETS[id]) {
          this.dls.preset = id;
          this._syncDLSUI();
          this._renderDLSSparkline();
        }
      });
    });

    const eflInput = this.root.getElementById('dls-target-efl');
    eflInput?.addEventListener('change', () => {
      const v = parseFloat(eflInput.value);
      if (Number.isFinite(v) && v >= 5 && v <= 600) {
        this.dls.targetEfl = v;
      } else {
        this._syncTargetEflFromSystem();
      }
    });

    const gapCheck = this.root.getElementById('dls-opt-spacings');
    gapCheck?.addEventListener('change', () => {
      this.dls.optimizeSpacings = gapCheck.checked;
    });

    const asphCheck = this.root.getElementById('dls-opt-asph');
    asphCheck?.addEventListener('change', () => {
      this.dls.optimizeAspheres = asphCheck.checked;
    });
  }

  _syncTargetEflFromSystem() {
    const pD = computeParaxialABCD(this.state.elements, FRAUNHOFER.d, this.state.source.beamHeight ?? 34);
    const eflInput = this.root.getElementById('dls-target-efl');
    if (pD.valid && Number.isFinite(pD.efl) && Math.abs(pD.efl) < 600) {
      this.dls.targetEfl = Number(pD.efl.toFixed(1));
      if (eflInput) {
        eflInput.value = this.dls.targetEfl.toFixed(1);
        eflInput.disabled = false;
      }
    } else {
      this.dls.targetEfl = null;
      if (eflInput) {
        eflInput.value = '';
        eflInput.placeholder = 'N/A';
        eflInput.disabled = true;
      }
    }
  }

  _resetDLSStateForPreset() {
    this.stopDLSOptimization();
    this.dls.session = null;
    this.dls.history = [];
    this.dls.undoSnapshot = null;
    this.dls.statusMsg = '';
    this.dls.statusOk = true;
    this._syncTargetEflFromSystem();
    this._syncDLSUI();
    this._renderDLSSparkline();
  }

  _syncDLSUI() {
    const card = this.root.getElementById('dls-card');
    if (card) {
      card.classList.toggle('collapsed', Boolean(this.dls.collapsed));
      card.classList.toggle('running', Boolean(this.dls.running));
    }

    const toggleBtn = this.root.getElementById('btn-dls-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(!this.dls.collapsed));

    this.root.querySelectorAll('[data-dls-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dlsPreset === this.dls.preset);
    });

    const gapCheck = this.root.getElementById('dls-opt-spacings');
    if (gapCheck) gapCheck.checked = Boolean(this.dls.optimizeSpacings);
    const asphCheck = this.root.getElementById('dls-opt-asph');
    if (asphCheck) asphCheck.checked = Boolean(this.dls.optimizeAspheres);

    const runBtn = this.root.getElementById('btn-dls-run');
    const quickBtn = this.root.getElementById('btn-dls-quick');
    if (runBtn) {
      runBtn.textContent = this.dls.running ? 'Stop Optimization' : 'Run DLS Optimize';
      runBtn.classList.toggle('stopping', this.dls.running);
    }
    if (quickBtn) {
      quickBtn.textContent = this.dls.running ? 'Stop' : 'DLS Optimize';
      quickBtn.classList.toggle('stopping', this.dls.running);
    }

    const undoBtn = this.root.getElementById('btn-dls-undo');
    if (undoBtn) {
      undoBtn.disabled = !this.dls.undoSnapshot;
    }

    const badge = this.root.getElementById('dls-iter-badge');
    const hist = this.dls.history;
    if (badge) {
      if (this.dls.running && this.dls.session) {
        badge.textContent = `Iter ${this.dls.session.iteration}/${this.dls.session.maxIterations}`;
      } else if (hist.length > 1) {
        const last = hist[hist.length - 1];
        badge.textContent = `${last.iter} iters · OK`;
      } else {
        badge.textContent = 'LM · Ready';
      }
    }

    // Update initial vs optimized metric cells
    const spotEl = this.root.getElementById('dls-val-spot');
    const lcaEl = this.root.getElementById('dls-val-lca');
    const meritEl = this.root.getElementById('dls-val-merit');

    const fmtUm = (mm) => (mm < 1.0 ? `${(mm * 1000).toFixed(0)}μm` : `${mm.toFixed(2)}mm`);
    if (hist.length >= 2) {
      const first = hist[0];
      const last = hist[hist.length - 1];
      const dropPct = first.merit > 1e-12
        ? Math.max(0, ((first.merit - last.merit) / first.merit) * 100)
        : 0;
      if (spotEl) spotEl.textContent = `${fmtUm(first.rmsCombinedMm)}→${fmtUm(last.rmsCombinedMm)}`;
      if (lcaEl) lcaEl.textContent = `${first.lcaMm.toFixed(2)}→${last.lcaMm.toFixed(2)}mm`;
      if (meritEl) meritEl.textContent = `−${dropPct.toFixed(1)}%`;
    } else if (hist.length === 1) {
      const first = hist[0];
      if (spotEl) spotEl.textContent = fmtUm(first.rmsCombinedMm);
      if (lcaEl) lcaEl.textContent = `${first.lcaMm.toFixed(2)}mm`;
      if (meritEl) meritEl.textContent = '0.0%';
    } else {
      if (spotEl) spotEl.textContent = '—';
      if (lcaEl) lcaEl.textContent = '—';
      if (meritEl) meritEl.textContent = '—';
    }

    const statusEl = this.root.getElementById('dls-status');
    if (statusEl) {
      if (this.dls.statusMsg) {
        statusEl.textContent = this.dls.statusMsg;
        statusEl.classList.remove('hidden');
        statusEl.classList.toggle('ok', Boolean(this.dls.statusOk));
      } else {
        statusEl.classList.add('hidden');
      }
    }
  }

  startDLSOptimization(optionsOverride = {}) {
    this.stopDLSOptimization();

    // Ensure primary view so user sees the live optimized elements directly
    if (this.state.compareView === 'alt' && this.state.compareMode === 'achromat') {
      this.state.compareView = 'primary';
      this._syncCompareToggleUI();
    }

    const eflInput = this.root.getElementById('dls-target-efl');
    const parsedEfl = eflInput ? parseFloat(eflInput.value) : NaN;
    const targetEfl =
      Number.isFinite(optionsOverride.targetEfl)
        ? optionsOverride.targetEfl
        : (Number.isFinite(parsedEfl) && parsedEfl >= 5 ? parsedEfl : undefined);

    const session = createDLSOptimizerSession(this.state.elements, {
      preset: optionsOverride.preset || this.dls.preset,
      sensorX: this.state.sensorX,
      source: this.state.source,
      targetEfl,
      optimizeSpacings: optionsOverride.optimizeSpacings ?? this.dls.optimizeSpacings,
      optimizeAspheres: optionsOverride.optimizeAspheres ?? this.dls.optimizeAspheres,
      maxIterations: optionsOverride.maxIterations ?? 24,
    });

    if (!session.ok) {
      this.dls.statusMsg = session.reason || 'Unable to optimize current optical layout.';
      this.dls.statusOk = false;
      this.dls.running = false;
      this._syncDLSUI();
      this._renderDLSSparkline();
      return false;
    }

    // Snapshot pre-optimization state for 1-click Undo / Revert
    this.dls.undoSnapshot = {
      elements: JSON.parse(JSON.stringify(this.state.elements)),
      sensorX: this.state.sensorX,
    };

    this.dls.session = session;
    this.dls.history = [session.initial];
    this.dls.running = true;
    this.dls.statusMsg = `Optimizing ${session.variableCount} vars (${session.presetName})…`;
    this.dls.statusOk = true;
    this._syncDLSUI();
    this._renderDLSSparkline();

    this._scheduleNextDLSStep(optionsOverride.stepDelayMs ?? 60);
    return true;
  }

  _scheduleNextDLSStep(stepDelayMs = 60) {
    if (!this.dls.running || !this.dls.session) return;

    this.dls.timerId = setTimeout(() => {
      if (!this.dls.running || !this.dls.session) return;
      const stepRes = this.dls.session.step();
      if (!stepRes.ok) {
        this.dls.running = false;
        this.dls.statusMsg = stepRes.reason || 'Optimization stopped.';
        this.dls.statusOk = false;
        this._syncDLSUI();
        return;
      }

      const snap = stepRes.snapshot;
      this.dls.history = this.dls.session.history;
      this.state.elements = JSON.parse(JSON.stringify(snap.elements));
      this.state.sensorX = snap.sensorX;

      // Live visual morphing on the optical bench + inspector sliders + convergence sparkline
      this._renderElementChips();
      this._renderInspector();
      this.updateAndRender();
      this._syncDLSUI();
      this._renderDLSSparkline();

      if (stepRes.done) {
        const sum = this.dls.session.getSummary();
        this.dls.running = false;
        this.dls.timerId = null;
        const fmtUm = (mm) => (mm < 1.0 ? `${(mm * 1000).toFixed(0)} μm` : `${mm.toFixed(2)} mm`);
        const ttlNote = sum.presetId === 'ultra-compact'
          ? ` · TTL ${sum.initial.totalTrackMm.toFixed(0)}→${sum.final.totalTrackMm.toFixed(0)}mm`
          : '';
        this.dls.statusMsg = `Done (${sum.iterations} iters) · Spot ${fmtUm(sum.initial.rmsCombinedMm)}→${fmtUm(sum.final.rmsCombinedMm)} · EFL ${sum.final.eflMm.toFixed(1)}mm${ttlNote}`;
        this.dls.statusOk = true;
        this._syncDLSUI();
        this._renderDLSSparkline();
      } else {
        this._scheduleNextDLSStep(stepDelayMs);
      }
    }, stepDelayMs);
  }

  stopDLSOptimization() {
    if (this.dls && this.dls.timerId) {
      clearTimeout(this.dls.timerId);
      this.dls.timerId = null;
    }
    if (this.dls && this.dls.running) {
      this.dls.running = false;
      this.dls.statusMsg = `Paused at iter ${this.dls.session ? this.dls.session.iteration : 0}`;
      this.dls.statusOk = true;
      this._syncDLSUI();
      this._renderDLSSparkline();
    }
  }

  undoDLSOptimization() {
    this.stopDLSOptimization();
    const snap = this.dls.undoSnapshot;
    if (!snap) return;

    this.state.elements = JSON.parse(JSON.stringify(snap.elements));
    this.state.sensorX = snap.sensorX;
    this.dls.undoSnapshot = null;
    this.dls.history = [];
    this.dls.session = null;
    this.dls.statusMsg = 'Reverted lens surfaces & sensor to pre-optimization state.';
    this.dls.statusOk = true;

    this._syncTargetEflFromSystem();
    this._renderElementChips();
    this._renderInspector();
    this._syncDLSUI();
    this._renderDLSSparkline();
    this.scheduleRender();
  }

  _renderDLSSparkline() {
    const canvas = this.dlsSparkCanvas;
    if (!canvas || this.dls.collapsed) return;

    const dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
    const w = canvas.clientWidth || 300;
    const h = canvas.clientHeight || 62;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Dark-lab instrument background
    ctx.fillStyle = '#060a12';
    ctx.fillRect(0, 0, w, h);

    const padL = 8;
    const padR = 8;
    const padT = 13;
    const padB = 13;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(16, h - padT - padB);

    // Subtle metrology grid
    ctx.strokeStyle = 'rgba(130, 168, 220, 0.11)';
    ctx.lineWidth = 1;
    for (const frac of [0, 0.5, 1]) {
      const gy = padT + frac * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
    }

    const hist = this.dls.history || [];
    const presetCfg = DLS_PRESETS[this.dls.preset] || DLS_PRESETS.achromat;

    if (hist.length < 2) {
      ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = 'rgba(142, 166, 197, 0.72)';
      ctx.textAlign = 'center';
      ctx.fillText(
        `MERIT CONVERGENCE · ${presetCfg.shortName.toUpperCase()}`,
        padL + plotW * 0.5,
        padT + plotH * 0.5 + 3
      );
      ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = 'rgba(110, 142, 180, 0.65)';
      ctx.textAlign = 'left';
      ctx.fillText('Iter 0', padL, h - 3);
      ctx.textAlign = 'right';
      ctx.fillText('Cholesky LM', padL + plotW, h - 3);
      ctx.restore();
      return;
    }

    // Use smooth log-compressed scale when merit drops orders of magnitude so tail stays legible
    const vals = hist.map((s) => Math.max(1e-7, s.merit));
    const maxV = Math.max(...vals);
    const minV = Math.min(...vals);
    const useLog = maxV / Math.max(1e-7, minV) > 8;
    const tx = vals.map((v) => (useLog ? Math.log10(v) : v));
    const hi = Math.max(...tx);
    const lo = Math.min(...tx);
    const span = Math.max(1e-6, hi - lo);

    const maxIters = Math.max(hist.length - 1, this.dls.session ? this.dls.session.maxIterations : hist.length - 1);
    const toX = (idx) => padL + (idx / Math.max(1, maxIters)) * plotW;
    const toY = (v) => padT + (1 - (v - lo) / span) * (plotH - 2) + 1;

    // Gradient fill under convergence curve
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, 'rgba(88, 180, 255, 0.28)');
    grad.addColorStop(1, 'rgba(94, 242, 200, 0.03)');

    ctx.beginPath();
    ctx.moveTo(toX(0), padT + plotH);
    for (let i = 0; i < tx.length; i++) {
      ctx.lineTo(toX(i), toY(tx[i]));
    }
    ctx.lineTo(toX(tx.length - 1), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Glowing convergence curve
    ctx.save();
    ctx.shadowColor = 'rgba(94, 242, 200, 0.45)';
    ctx.shadowBlur = 5;
    ctx.strokeStyle = '#5ef2c8';
    ctx.lineWidth = 1.65;
    ctx.beginPath();
    for (let i = 0; i < tx.length; i++) {
      const px = toX(i);
      const py = toY(tx[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();

    // Start (amber) & latest (cyan) endpoint dots
    ctx.fillStyle = '#ffbe66';
    ctx.beginPath();
    ctx.arc(toX(0), toY(tx[0]), 2.4, 0, Math.PI * 2);
    ctx.fill();

    const lastIdx = tx.length - 1;
    ctx.fillStyle = '#5ef2c8';
    ctx.beginPath();
    ctx.arc(toX(lastIdx), toY(tx[lastIdx]), 2.6, 0, Math.PI * 2);
    ctx.fill();

    // Top telemetry strip: Merit initial -> current & % drop
    const first = hist[0];
    const last = hist[lastIdx];
    const fmtM = (m) => (m >= 10 ? m.toFixed(1) : m >= 0.1 ? m.toFixed(2) : m.toExponential(1));
    const dropPct = first.merit > 1e-12 ? Math.max(0, ((first.merit - last.merit) / first.merit) * 100) : 0;

    ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(182, 212, 245, 0.85)';
    ctx.textAlign = 'left';
    ctx.fillText(`M: ${fmtM(first.merit)}→${fmtM(last.merit)}${useLog ? ' (log)' : ''}`, padL, 9);
    ctx.fillStyle = '#5ef2c8';
    ctx.textAlign = 'right';
    ctx.fillText(`−${dropPct.toFixed(1)}%`, padL + plotW, 9);

    // Bottom axis labels: iteration & adaptive LM damping lambda
    ctx.fillStyle = 'rgba(126, 154, 190, 0.78)';
    ctx.textAlign = 'left';
    ctx.fillText(`Iter ${last.iter}/${maxIters}`, padL, h - 3);
    ctx.textAlign = 'right';
    ctx.fillText(`λ=${last.lambda.toExponential(1)}`, padL + plotW, h - 3);

    ctx.restore();
  }

  // ── M14: Multi-Layer Thin-Film Coating Stack Designer Controller ─────────

  _getCoatingTargetElement() {
    const isCoatable = (e) => e && (
      e.type === 'lens' || e.type === 'doublet' || e.type === 'prism' || (e.type === 'grin' && e.profile !== 'mirage')
    );
    const list = this._getEditableElements();
    const selected = list.find((e) => e.id === this.state.selectedElementId);
    if (isCoatable(selected)) return selected;
    const firstEnabled = list.find((e) => e.enabled !== false && isCoatable(e));
    return firstEnabled || list.find(isCoatable) || null;
  }

  _getTargetSubstrateGlass(el) {
    if (!el) return 'N-BK7';
    if (el.type === 'doublet') return el.glass1 || 'N-BK7';
    return el.glass || 'N-BK7';
  }

  _bindCoatingControls() {
    const toggleBtn = this.root.getElementById('btn-coat-toggle');
    toggleBtn?.addEventListener('click', () => {
      this.coatUI.collapsed = !this.coatUI.collapsed;
      this._syncCoatingPanel();
    });

    // Recipe preset buttons (Uncoated, MgF2, V-Coat, BBAR-4, Cold Mirror, Custom)
    this.root.querySelectorAll('[data-coat-recipe]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const recipeId = btn.dataset.coatRecipe;
        this._applyCoatingRecipe(recipeId, false);
      });
    });

    // Apply active coating stack to ALL glass elements on the bench
    this.root.getElementById('btn-coat-apply-all')?.addEventListener('click', () => {
      const target = this._getCoatingTargetElement();
      if (!target) return;
      const coatId = normalizeCoatingId(target.coating || 'none');
      const lam0 = target.coatingLambdaNm || (COATING_RECIPES[coatId]?.lambda0 || 550);
      const customCopy = coatId === 'custom' && Array.isArray(target.coatingStack)
        ? cloneCoatingLayers(target.coatingStack)
        : null;

      for (const el of this.state.elements) {
        if (el.type === 'lens' || el.type === 'doublet' || el.type === 'prism') {
          el.coating = coatId;
          el.coatingLambdaNm = lam0;
          if (coatId === 'custom') {
            el.coatingStack = cloneCoatingLayers(customCopy || COATING_RECIPES.custom.layers);
          }
        }
      }
      this.state.primaryCoatingOverride = null;
      if (this.state.compareMode !== 'achromat' && this.state.compareView === 'alt') {
        this.state.compareView = 'primary';
        this._syncCompareToggleUI();
      }
      this._renderInspector();
      this._syncCoatingPanel();
      this.scheduleRender();
    });

    // Oblique incidence angle switcher (0° / 30° / 45°)
    this.root.querySelectorAll('[data-coat-angle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const deg = parseFloat(btn.dataset.coatAngle);
        this.coatUI.angleDeg = Number.isFinite(deg) ? deg : 0;
        this._syncCoatingPanel();
      });
    });

    // Design reference wavelength λ0 (nm)
    const wlInp = this.root.getElementById('coat-lambda0');
    wlInp?.addEventListener('change', () => {
      const v = parseFloat(wlInp.value);
      const clamped = Number.isFinite(v) ? Math.max(400, Math.min(720, Math.round(v))) : 550;
      wlInp.value = String(clamped);
      const target = this._getCoatingTargetElement();
      if (target) {
        target.coatingLambdaNm = clamped;
        this._syncCoatingPanel();
        this.scheduleRender();
      }
    });

    // Append new dielectric layer to custom stack
    this.root.getElementById('btn-coat-add-layer')?.addEventListener('click', () => {
      const target = this._getCoatingTargetElement();
      if (!target) return;
      const stack = this._ensureCustomStack(target);
      if (stack.length >= 16) return;
      // Alternate low/high index sensibly when adding layers
      const lastMat = stack.length > 0 ? stack[stack.length - 1].material : null;
      const nextMat = lastMat === 'MGF2' || lastMat === 'SIO2' ? 'TA2O5' : 'MGF2';
      stack.push({ material: nextMat, qwot: 1.0 });
      this.state.primaryCoatingOverride = null;
      this._renderInspector();
      this._syncCoatingPanel();
      this.scheduleRender();
    });
  }

  _ensureCustomStack(el) {
    const resolved = resolveCoatingStack(el.coating, el.coatingStack, el.coatingLambdaNm);
    if (el.coating !== 'custom' || !Array.isArray(el.coatingStack)) {
      el.coating = 'custom';
      el.coatingStack = cloneCoatingLayers(resolved.layers);
      el.coatingLambdaNm = resolved.lambda0 || 550;
    }
    return el.coatingStack;
  }

  _applyCoatingRecipe(recipeId, applyAll = false) {
    const normId = normalizeCoatingId(recipeId);
    const target = this._getCoatingTargetElement();
    if (!target) return;

    const assignTo = (el) => {
      if (normId === 'custom') {
        const cur = resolveCoatingStack(el.coating, el.coatingStack, el.coatingLambdaNm);
        if (!Array.isArray(el.coatingStack) || el.coatingStack.length === 0) {
          el.coatingStack = cur.layers.length > 0
            ? cloneCoatingLayers(cur.layers)
            : cloneCoatingLayers(COATING_RECIPES.custom.layers);
        }
        el.coating = 'custom';
        el.coatingLambdaNm = el.coatingLambdaNm || 550;
      } else {
        el.coating = normId;
        el.coatingLambdaNm = COATING_RECIPES[normId]?.lambda0 || 550;
      }
    };

    if (applyAll) {
      for (const el of this.state.elements) {
        if (el.type === 'lens' || el.type === 'doublet' || el.type === 'prism') assignTo(el);
      }
    } else {
      assignTo(target);
    }

    this.state.primaryCoatingOverride = null;
    if (this.state.compareMode !== 'achromat' && this.state.compareView === 'alt') {
      this.state.compareView = 'primary';
      this._syncCompareToggleUI();
    }
    this._renderInspector();
    this._syncCoatingPanel();
    this.scheduleRender();
  }

  _syncCoatingPanel() {
    const card = this.root.getElementById('coat-card');
    if (!card) return;
    card.classList.toggle('collapsed', Boolean(this.coatUI.collapsed));
    const toggleBtn = this.root.getElementById('btn-coat-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(!this.coatUI.collapsed));

    const target = this._getCoatingTargetElement();
    const substrateGlass = this._getTargetSubstrateGlass(target);
    const activeCoat = this.state.primaryCoatingOverride !== null
      ? this.state.primaryCoatingOverride
      : (target?.coating || 'none');
    const customStack = this.state.primaryCoatingOverride !== null
      ? null
      : (target?.coatingStack || null);
    const lambda0 = target?.coatingLambdaNm || (COATING_RECIPES[normalizeCoatingId(activeCoat)]?.lambda0 || 550);

    const resolved = resolveCoatingStack(activeCoat, customStack, lambda0);
    const spec = computeCoatingSpectrum(resolved.id, substrateGlass, {
      angleDeg: this.coatUI.angleDeg,
      customStack: resolved.layers,
      coatingLambdaNm: resolved.lambda0,
      stepNm: 5,
    });

    // Update header badge & reflected CIE sheen dot
    const recipeObj = COATING_RECIPES[resolved.id] || COATING_RECIPES.none;
    const badge = this.root.getElementById('coat-badge');
    if (badge) {
      const avgPct = spec.avgRVis * 100;
      const avgFmt = avgPct < 1.0 ? `${avgPct.toFixed(2)}%` : `${avgPct.toFixed(1)}%`;
      badge.textContent = `${recipeObj.shortName} · ${avgFmt}`;
    }

    const [sr, sg, sb] = spec.sheen.rgb255;
    const headSwatch = this.root.getElementById('coat-head-swatch');
    if (headSwatch) {
      headSwatch.style.background = spec.sheen.css;
      headSwatch.style.boxShadow = `0 0 6px rgba(${sr}, ${sg}, ${sb}, 0.7)`;
      headSwatch.title = `Reflected CIE Sheen: ${spec.sheen.label} (${spec.sheen.hex})`;
    }

    // Highlight active recipe button
    this.root.querySelectorAll('[data-coat-recipe]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.coatRecipe === resolved.id);
    });

    // Highlight incident angle button
    this.root.querySelectorAll('[data-coat-angle]').forEach((btn) => {
      btn.classList.toggle('active', parseFloat(btn.dataset.coatAngle) === this.coatUI.angleDeg);
    });

    const wlInp = this.root.getElementById('coat-lambda0');
    if (wlInp && document.activeElement !== wlInp) {
      wlInp.value = String(Math.round(resolved.lambda0));
    }

    // Telemetry metrics & CIE Sheen swatch orb
    const fmtR = (val) => {
      const pct = val * 100;
      if (pct < 0.1) return `${pct.toFixed(3)}%`;
      if (pct < 10) return `${pct.toFixed(2)}%`;
      return `${pct.toFixed(1)}%`;
    };
    const r550El = this.root.getElementById('coat-val-r550');
    const avgEl = this.root.getElementById('coat-val-avg');
    const sheenEl = this.root.getElementById('coat-val-sheen');
    const sheenOrb = this.root.getElementById('coat-sheen-orb');
    if (r550El) r550El.textContent = fmtR(spec.r550);
    if (avgEl) avgEl.textContent = fmtR(spec.avgRVis);
    if (sheenEl) sheenEl.textContent = spec.sheen.label;
    if (sheenOrb) {
      sheenOrb.style.background = `radial-gradient(circle at 30% 30%, #ffffff 0%, ${spec.sheen.css} 48%, rgba(${Math.round(sr * 0.25)}, ${Math.round(sg * 0.25)}, ${Math.round(sb * 0.25)}, 0.95) 100%)`;
      sheenOrb.style.boxShadow = `0 0 7px rgba(${sr}, ${sg}, ${sb}, 0.65)`;
      sheenOrb.title = `CIE D65 Reflected Sheen: ${spec.sheen.label} (${spec.sheen.hex})`;
    }

    if (!this.coatUI.collapsed) {
      renderCoatingSpectrumCanvas(this.coatSpecCanvas, spec);
      this._renderCoatingLayerEditor(target, resolved, substrateGlass);
    }
  }

  _renderCoatingLayerEditor(targetEl, resolved, substrateGlass) {
    const lbl = this.root.getElementById('coat-layers-lbl');
    const list = this.root.getElementById('coat-layers-list');
    if (!list) return;

    const layers = resolved.layers || [];
    if (lbl) {
      lbl.textContent = `Stack (${layers.length}L · Air → ${substrateGlass})`;
    }

    if (layers.length === 0) {
      list.innerHTML = '<div class="coat-layers-empty">Bare uncoated glass · Click + Layer to build a stack</div>';
      return;
    }

    const matOptions = (selMat) => COATING_MATERIAL_LIST.map((m) => (
      `<option value="${m.id}" ${m.id === selMat ? 'selected' : ''}>${m.formula} (${m.n550.toFixed(2)})</option>`
    )).join('');

    list.innerHTML = layers.map((lay, idx) => {
      const qwot = Number.isFinite(lay.qwot) ? lay.qwot : 1.0;
      const physNm = Math.round(layerPhysicalThicknessNm(lay, resolved.lambda0));
      return `
        <div class="coat-layer-row" data-layer-idx="${idx}">
          <span class="coat-layer-idx">L${idx + 1}</span>
          <select class="coat-layer-mat" data-layer-mat="${idx}" aria-label="Layer ${idx + 1} material">${matOptions(lay.material)}</select>
          <input type="number" class="coat-layer-qwot" data-layer-qwot="${idx}" min="0" max="6" step="0.05" value="${Number(qwot.toFixed(3))}" title="Optical thickness in λ/4 (QWOT) units" aria-label="Layer ${idx + 1} thickness in quarter-waves" />
          <span class="coat-layer-nm">${physNm}nm</span>
          <button type="button" class="coat-layer-del" data-layer-del="${idx}" title="Remove layer">×</button>
        </div>
      `;
    }).join('');

    if (!targetEl) return;

    list.querySelectorAll('[data-layer-mat]').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const idx = parseInt(sel.dataset.layerMat, 10);
        const stack = this._ensureCustomStack(targetEl);
        if (stack[idx]) {
          stack[idx].material = e.target.value;
          this.state.primaryCoatingOverride = null;
          this._renderInspector();
          this._syncCoatingPanel();
          this.scheduleRender();
        }
      });
    });

    list.querySelectorAll('[data-layer-qwot]').forEach((inp) => {
      inp.addEventListener('change', (e) => {
        const idx = parseInt(inp.dataset.layerQwot, 10);
        const v = parseFloat(e.target.value);
        const stack = this._ensureCustomStack(targetEl);
        if (stack[idx]) {
          stack[idx].qwot = Number.isFinite(v) ? Math.max(0, Math.min(8, v)) : 1.0;
          this.state.primaryCoatingOverride = null;
          this._renderInspector();
          this._syncCoatingPanel();
          this.scheduleRender();
        }
      });
    });

    list.querySelectorAll('[data-layer-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.layerDel, 10);
        const stack = this._ensureCustomStack(targetEl);
        if (idx >= 0 && idx < stack.length) {
          stack.splice(idx, 1);
          if (stack.length === 0) {
            targetEl.coating = 'none';
          }
          this.state.primaryCoatingOverride = null;
          this._renderInspector();
          this._syncCoatingPanel();
          this.scheduleRender();
        }
      });
    });
  }

  /* ── M15: Zemax (.ZMX) & Optical Prescription JSON Import / Export Modal ── */

  _bindPrescriptionModal() {
    const modal = this.root.getElementById('zmx-modal');
    if (!modal) return;

    // Render 1-click built-in classic .zmx prescription cards
    const grid = this.root.getElementById('zmx-builtins-grid');
    if (grid) {
      grid.innerHTML = '';
      for (const item of BUILTIN_ZMX_PRESCRIPTIONS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'zmx-builtin-card';
        btn.dataset.builtinZmx = item.id;
        btn.title = `${item.name} — ${item.description}`;
        btn.innerHTML = `
          <span class="zmx-builtin-title">${item.shortName}</span>
          <span class="zmx-builtin-badge">${item.badge}</span>
          <span class="zmx-builtin-desc">${item.description}</span>
        `;
        btn.addEventListener('click', () => {
          const importBox = this.root.getElementById('zmx-import-text');
          if (importBox) importBox.value = item.zmx;
          this._handleImportText(item.zmx, { closeOnSuccess: true });
        });
        grid.appendChild(btn);
      }
    }

    // Open triggers (Topbar + Lens Foundry)
    this.root.getElementById('btn-zmx-io')?.addEventListener('click', () => {
      if (this.zmxUI.open) this.closePrescriptionModal();
      else this.openPrescriptionModal('import');
    });
    this.root.getElementById('btn-zmx-foundry-import')?.addEventListener('click', () => {
      this.openPrescriptionModal('import');
    });
    this.root.getElementById('btn-zmx-foundry-export')?.addEventListener('click', () => {
      this.openPrescriptionModal('export');
    });

    // Close triggers (Close button, backdrop click, Escape key)
    this.root.getElementById('btn-zmx-close')?.addEventListener('click', () => this.closePrescriptionModal());
    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.closePrescriptionModal();
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.zmxUI.open) {
          this.closePrescriptionModal();
        }
      });
    }

    // Import / Export tab switch
    this.root.querySelectorAll('[data-zmx-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._setZmxTab(btn.dataset.zmxTab === 'export' ? 'export' : 'import');
      });
    });

    // File picker & drag-and-drop import
    const fileInput = this.root.getElementById('zmx-file-input');
    const importBox = this.root.getElementById('zmx-import-text');
    this.root.getElementById('btn-zmx-file')?.addEventListener('click', () => {
      if (fileInput) {
        fileInput.value = '';
        fileInput.click();
      }
    });
    const readFileBlob = (file) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === 'string' ? reader.result : '';
        if (importBox) importBox.value = text;
        this._handleImportText(text, { closeOnSuccess: false, sourceLabel: file.name });
      };
      reader.onerror = () => {
        this._setZmxStatus('zmx-import-status', `Failed to read file "${file.name}".`, 'error');
      };
      reader.readAsText(file);
    };
    fileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      readFileBlob(file);
    });
    if (importBox) {
      importBox.addEventListener('dragover', (e) => {
        e.preventDefault();
        importBox.classList.add('drag-over');
      });
      importBox.addEventListener('dragleave', () => importBox.classList.remove('drag-over'));
      importBox.addEventListener('drop', (e) => {
        e.preventDefault();
        importBox.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file) readFileBlob(file);
      });
    }

    // Clear & Load buttons
    this.root.getElementById('btn-zmx-clear')?.addEventListener('click', () => {
      if (importBox) importBox.value = '';
      this._setZmxStatus('zmx-import-status', '', 'hidden');
    });
    this.root.getElementById('btn-zmx-load')?.addEventListener('click', () => {
      const text = importBox ? importBox.value : '';
      this._handleImportText(text, { closeOnSuccess: true });
    });

    // Export format toggle (.zmx vs .json)
    this.root.querySelectorAll('[data-zmx-export-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.zmxUI.exportFormat = btn.dataset.zmxExportFmt === 'json' ? 'json' : 'zmx';
        this._refreshExportPreview();
      });
    });

    // Offline Blob download
    this.root.getElementById('btn-zmx-download')?.addEventListener('click', () => {
      const payload = this._refreshExportPreview();
      const isJson = this.zmxUI.exportFormat === 'json';
      const baseSlug = String(this.state.customName || this.state.presetId || 'lumenforge-lens')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'lumenforge-lens';
      const filename = `${baseSlug}.${isJson ? 'json' : 'zmx'}`;
      try {
        const blob = new Blob([payload], { type: isJson ? 'application/json' : 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this._setZmxStatus('zmx-export-status', `Downloaded ${filename} (${(payload.length / 1024).toFixed(1)} KB).`, 'ok');
      } catch (err) {
        this._setZmxStatus('zmx-export-status', `Download unavailable: ${err?.message || 'copy text manually.'}`, 'warn');
      }
    });

    // Copy to clipboard
    this.root.getElementById('btn-zmx-copy')?.addEventListener('click', async () => {
      const exportBox = this.root.getElementById('zmx-export-text');
      const payload = exportBox ? exportBox.value : this._refreshExportPreview();
      let copied = false;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(payload);
          copied = true;
        }
      } catch (_) {
        copied = false;
      }
      if (!copied && exportBox) {
        exportBox.focus();
        exportBox.select();
        try {
          copied = document.execCommand('copy');
        } catch (_) {
          copied = false;
        }
      }
      this._setZmxStatus(
        'zmx-export-status',
        copied ? 'Prescription copied to clipboard.' : 'Selected export text — press Ctrl/Cmd+C to copy.',
        copied ? 'ok' : 'warn'
      );
    });
  }

  openPrescriptionModal(tab = 'import') {
    const modal = this.root.getElementById('zmx-modal');
    if (!modal) return;
    this.zmxUI.open = true;
    modal.classList.remove('hidden');
    this._setZmxStatus('zmx-export-status', '', 'hidden');
    this._setZmxTab(tab === 'export' ? 'export' : 'import');
  }

  closePrescriptionModal() {
    const modal = this.root.getElementById('zmx-modal');
    if (!modal) return;
    this.zmxUI.open = false;
    modal.classList.add('hidden');
  }

  _setZmxTab(tab) {
    this.zmxUI.tab = tab;
    this.root.querySelectorAll('[data-zmx-tab]').forEach((btn) => {
      const active = btn.dataset.zmxTab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    this.root.querySelectorAll('[data-zmx-panel]').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.zmxPanel !== tab);
    });
    if (tab === 'export') {
      this._refreshExportPreview();
    }
  }

  _setZmxStatus(elId, msg, kind = 'ok') {
    const el = this.root.getElementById(elId);
    if (!el) return;
    el.classList.remove('hidden', 'error', 'warn');
    if (!msg || kind === 'hidden') {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    if (kind === 'error') el.classList.add('error');
    else if (kind === 'warn') el.classList.add('warn');
    el.textContent = msg;
  }

  _handleImportText(rawText, options = {}) {
    const res = importOpticalPrescription(rawText);
    if (!res.ok) {
      this._setZmxStatus('zmx-import-status', `Import error (${res.code || 'INVALID'}): ${res.error}`, 'error');
      return res;
    }

    this.loadPrescription(res.prescription);
    const p = computeParaxialABCD(res.prescription.elements, FRAUNHOFER.d, res.prescription.source?.beamHeight || 24);
    const eflInfo = p.valid && Number.isFinite(p.efl)
      ? ` · EFL ${p.efl.toFixed(1)} mm (f/${p.fNumber.toFixed(2)})`
      : '';
    const warnSuffix = res.warnings && res.warnings.length > 0
      ? ` · Note: ${res.warnings[0]}`
      : '';
    const srcTag = options.sourceLabel ? ` [${options.sourceLabel}]` : '';
    this._setZmxStatus(
      'zmx-import-status',
      `Loaded ${res.format.toUpperCase()}${srcTag}: "${res.prescription.name}" (${res.prescription.elements.length} elements${eflInfo})${warnSuffix}`,
      res.warnings && res.warnings.length > 0 ? 'warn' : 'ok'
    );

    if (options.closeOnSuccess) {
      this.closePrescriptionModal();
    }
    return res;
  }

  _refreshExportPreview() {
    const fmt = this.zmxUI.exportFormat === 'json' ? 'json' : 'zmx';
    this.root.querySelectorAll('[data-zmx-export-fmt]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.zmxExportFmt === fmt);
    });

    const presetObj = this.state.presetId === 'grin-mirage'
      ? GRIN_PRESET
      : PRESETS.find((p) => p.id === this.state.presetId);
    const activeEls = this._getEditableElements();
    const exportState = { ...this.state, elements: activeEls };
    const exportName = this.state.customName || presetObj?.name || this.state.presetId || 'LumenForge Optical System';
    const exportSubtitle = this.state.customSubtitle || presetObj?.subtitle || 'Exported from LumenForge';

    const payload = fmt === 'json'
      ? exportPrescriptionJSON(exportState, {
          name: exportName,
          subtitle: exportSubtitle,
          viewBounds: this.renderer?.view,
        })
      : exportZemaxZMX(exportState, { name: exportName });

    const exportBox = this.root.getElementById('zmx-export-text');
    if (exportBox) exportBox.value = payload;

    const dlBtn = this.root.getElementById('btn-zmx-download');
    if (dlBtn) dlBtn.textContent = fmt === 'json' ? 'Download .json File' : 'Download .zmx File';

    const metaEl = this.root.getElementById('zmx-export-meta');
    if (metaEl) {
      const p = computeParaxialABCD(activeEls, FRAUNHOFER.d, this.state.source?.beamHeight || 30);
      const eflStr = p.valid && Number.isFinite(p.efl)
        ? `EFL ${p.efl.toFixed(1)}mm`
        : p.hasGrinMirage
        ? 'Mirage Slab'
        : 'Afocal/Prism';
      const surfCount = fmt === 'zmx' ? (payload.match(/^SURF\s+\d+/gm) || []).length : null;
      const surfTag = surfCount !== null ? ` · ${surfCount} surfs` : '';
      metaEl.textContent = `${activeEls.length} el${surfTag} · ${eflStr} · Sensor ${this.state.sensorX.toFixed(1)}mm`;
    }

    return payload;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // M20: Thermal Focus Shift (dn/dT + CTE) & Mechanical Tolerance Monte-Carlo
  // ═══════════════════════════════════════════════════════════════════════════

  _bindThermalToleranceModal() {
    const modal = this.root.getElementById('tol-modal');
    if (!modal) return;

    this.root.getElementById('btn-thermal-tol')?.addEventListener('click', () => {
      this.openThermalToleranceModal();
    });

    this.root.getElementById('btn-tol-close')?.addEventListener('click', () => {
      this.closeThermalToleranceModal();
    });

    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.closeThermalToleranceModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.tolUI.open) {
        this.closeThermalToleranceModal();
      }
    });

    // Temperature slider (-40°C..+85°C)
    const tempSlider = this.root.getElementById('ctrl-tol-temp');
    tempSlider?.addEventListener('input', () => {
      this.tolUI.temperatureC = parseFloat(tempSlider.value);
      this._refreshThermalAnalysis();
    });

    // Quick temperature presets (-40°C, 20°C, +70°C)
    this.root.querySelectorAll('[data-tol-temp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = parseFloat(btn.dataset.tolTemp);
        if (Number.isFinite(t)) {
          this.tolUI.temperatureC = t;
          if (tempSlider) tempSlider.value = String(t);
          this._refreshThermalAnalysis();
        }
      });
    });

    // Barrel housing material buttons
    this.root.querySelectorAll('[data-tol-barrel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = btn.dataset.tolBarrel;
        if (BARREL_MATERIALS[b]) {
          this.tolUI.barrelId = b;
          this._refreshThermalAnalysis();
        }
      });
    });

    // Tolerance grade buttons
    this.root.querySelectorAll('[data-tol-grade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const g = btn.dataset.tolGrade;
        if (TOLERANCE_GRADES[g]) {
          this.tolUI.gradeId = g;
          this._syncToleranceControlsUI();
          this.runToleranceMonteCarloUI();
        }
      });
    });

    // Trial count & focus shim toggle
    const trialsEl = this.root.getElementById('ctrl-tol-trials');
    trialsEl?.addEventListener('change', () => {
      this.tolUI.trials = parseInt(trialsEl.value, 10) || 100;
      this.runToleranceMonteCarloUI();
    });

    const shimEl = this.root.getElementById('ctrl-tol-shim');
    shimEl?.addEventListener('change', () => {
      this.tolUI.compensateFocus = Boolean(shimEl.checked);
      this.runToleranceMonteCarloUI();
    });

    // 1-click Run Monte-Carlo button
    this.root.getElementById('btn-tol-run-mc')?.addEventListener('click', () => {
      this.runToleranceMonteCarloUI();
    });
  }

  _resetToleranceStateForPreset() {
    this.tolUI.lastThermal = null;
    this.tolUI.lastMC = null;
    this._updateToleranceFoundryBadge();
    if (this.tolUI.open) {
      this._refreshThermalAnalysis();
      this.runToleranceMonteCarloUI();
    }
  }

  openThermalToleranceModal() {
    const modal = this.root.getElementById('tol-modal');
    if (!modal) return;
    this.tolUI.open = true;
    modal.classList.remove('hidden');
    this._syncToleranceControlsUI();
    // Wait one frame so canvas clientWidth/clientHeight resolve cleanly
    requestAnimationFrame(() => {
      this._refreshThermalAnalysis();
      this.runToleranceMonteCarloUI();
    });
  }

  closeThermalToleranceModal() {
    const modal = this.root.getElementById('tol-modal');
    if (!modal) return;
    this.tolUI.open = false;
    modal.classList.add('hidden');
  }

  _syncToleranceControlsUI() {
    const t = this.tolUI.temperatureC;
    const tempSlider = this.root.getElementById('ctrl-tol-temp');
    if (tempSlider) tempSlider.value = String(t);
    const tempVal = this.root.getElementById('val-tol-temp');
    if (tempVal) tempVal.textContent = `${t > 0 ? '+' : ''}${t.toFixed(0)}°C`;

    this.root.querySelectorAll('[data-tol-barrel]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tolBarrel === this.tolUI.barrelId);
    });
    this.root.querySelectorAll('[data-tol-grade]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tolGrade === this.tolUI.gradeId);
    });

    const gradeObj = TOLERANCE_GRADES[this.tolUI.gradeId] || TOLERANCE_GRADES.precision;
    const specEl = this.root.getElementById('tol-grade-spec');
    if (specEl) specEl.textContent = gradeObj.summary;

    const trialsEl = this.root.getElementById('ctrl-tol-trials');
    if (trialsEl) trialsEl.value = String(this.tolUI.trials);
    const shimEl = this.root.getElementById('ctrl-tol-shim');
    if (shimEl) shimEl.checked = Boolean(this.tolUI.compensateFocus);
  }

  _updateToleranceFoundryBadge() {
    const badge = this.root.getElementById('tol-foundry-badge');
    if (!badge) return;
    const barrel = BARREL_MATERIALS[this.tolUI.barrelId] || BARREL_MATERIALS.aluminum;
    const t = this.tolUI.temperatureC;
    const mc = this.tolUI.lastMC;
    if (mc && mc.valid) {
      badge.textContent = `${t > 0 ? '+' : ''}${t}°C · ${barrel.symbol} · ${mc.yieldPct.toFixed(0)}% Yield`;
    } else {
      badge.textContent = `${t > 0 ? '+' : ''}${t}°C · ${barrel.symbol} · Ready`;
    }
  }

  _refreshThermalAnalysis() {
    this._syncToleranceControlsUI();
    const activeEls = this._getEditableElements();
    const thermal = analyzeThermalPerformance(activeEls, {
      sensorX: this.state.sensorX,
      source: this.state.source,
      temperatureC: this.tolUI.temperatureC,
      barrelId: this.tolUI.barrelId,
    });
    this.tolUI.lastThermal = thermal;

    renderThermalFocusChart(this.tolThermalCanvas, thermal);

    const fmtSignedUm = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} µm`;
    const optEl = this.root.getElementById('tol-val-opt-shift');
    const barEl = this.root.getElementById('tol-val-barrel-shift');
    const netEl = this.root.getElementById('tol-val-net-defocus');
    const rmsEl = this.root.getElementById('tol-val-rms-t');
    const pillEl = this.root.getElementById('tol-athermal-pill');

    if (!thermal.valid) {
      if (optEl) optEl.textContent = '—';
      if (barEl) barEl.textContent = '—';
      if (netEl) netEl.textContent = '—';
      if (rmsEl) rmsEl.textContent = '—';
      if (pillEl) {
        pillEl.textContent = 'Non-Axial Optical Bench';
        pillEl.classList.remove('warn');
      }
    } else {
      const cur = thermal.current;
      if (optEl) optEl.textContent = fmtSignedUm(cur.opticalFocusShiftUm);
      if (barEl) barEl.textContent = fmtSignedUm(cur.barrelShiftUm);
      if (netEl) {
        netEl.textContent = fmtSignedUm(cur.netDefocusUm);
        netEl.classList.toggle('accent', thermal.withinDOF);
        netEl.classList.toggle('danger', !thermal.withinDOF);
      }
      if (rmsEl) rmsEl.textContent = `${cur.rmsSpotUm.toFixed(1)} µm`;
      if (pillEl) {
        const marginText = thermal.withinDOF
          ? `PASS · ${thermal.athermalMarginRatio.toFixed(2)}× DOF`
          : `DEFOCUS · ${thermal.athermalMarginRatio.toFixed(1)}× DOF`;
        pillEl.textContent = `${thermal.temperatureC > 0 ? '+' : ''}${thermal.temperatureC}°C · ${marginText}`;
        pillEl.classList.toggle('warn', !thermal.withinDOF);
      }
    }

    // 4-Barrel Athermalization Comparison strip (clickable to switch barrel)
    const cmpHost = this.root.getElementById('tol-barrel-cmp');
    if (cmpHost) {
      cmpHost.innerHTML = '';
      for (const bc of thermal.barrelComparison) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `tol-barrel-chip${bc.barrelId === thermal.barrelId ? ' active' : ''}${bc.barrelId === thermal.bestBarrelId && thermal.valid ? ' best' : ''}`;
        const bestTag = bc.barrelId === thermal.bestBarrelId && thermal.valid
          ? '<span class="tol-bc-best">Best</span>'
          : '';
        const valColor = bc.withinDOF ? '#5ef2c8' : '#ffbe66';
        const valText = thermal.valid
          ? `${bc.netDefocusAtProbeUm >= 0 ? '+' : ''}${bc.netDefocusAtProbeUm.toFixed(0)} µm @${bc.probeTempC > 0 ? '+' : ''}${bc.probeTempC}°`
          : '—';
        btn.innerHTML =
          `<span class="tol-bc-top"><span>${bc.symbol}</span>${bestTag}</span>` +
          `<span class="tol-bc-val" style="color:${valColor}">${valText}</span>` +
          `<span class="tol-bc-cte">α ${bc.ctePpm > 0 ? '+' : ''}${bc.ctePpm} ppm/K</span>`;
        btn.addEventListener('click', () => {
          this.tolUI.barrelId = bc.barrelId;
          this._refreshThermalAnalysis();
        });
        cmpHost.appendChild(btn);
      }
    }

    // Glass dn/dT & CTE readout tags
    const glassHost = this.root.getElementById('tol-glass-strip');
    if (glassHost) {
      glassHost.innerHTML = '';
      for (const g of thermal.glassBreakdown.slice(0, 5)) {
        const tag = document.createElement('span');
        tag.className = 'tol-glass-tag';
        tag.textContent = `${g.glassId}: dn/dT ${g.dndtRelPpm >= 0 ? '+' : ''}${g.dndtRelPpm.toFixed(1)} · α ${g.ctePpm.toFixed(1)} ppm/K`;
        glassHost.appendChild(tag);
      }
    }

    this._updateToleranceFoundryBadge();
    return thermal;
  }

  runToleranceMonteCarloUI() {
    this._syncToleranceControlsUI();
    const activeEls = this._getEditableElements();
    const mc = runToleranceMonteCarlo(activeEls, {
      sensorX: this.state.sensorX,
      source: this.state.source,
      grade: this.tolUI.gradeId,
      trials: this.tolUI.trials,
      seed: this.tolUI.seed,
      compensateFocus: this.tolUI.compensateFocus,
      includeSensitivity: true,
    });
    this.tolUI.lastMC = mc;

    renderToleranceHistogramCanvas(this.tolHistCanvas, mc);

    const yieldBadge = this.root.getElementById('tol-yield-badge');
    const nomEl = this.root.getElementById('tol-mc-nom');
    const meanEl = this.root.getElementById('tol-mc-mean');
    const p90El = this.root.getElementById('tol-mc-p90');
    const worstEl = this.root.getElementById('tol-mc-worst');
    const sensHost = this.root.getElementById('tol-sens-list');

    if (!mc.valid) {
      if (yieldBadge) {
        yieldBadge.textContent = 'Yield —';
        yieldBadge.className = 'tol-yield-badge';
      }
      if (nomEl) nomEl.textContent = '—';
      if (meanEl) meanEl.textContent = '—';
      if (p90El) p90El.textContent = '—';
      if (worstEl) worstEl.textContent = '—';
      if (sensHost) {
        sensHost.innerHTML = '<div class="tol-sens-row"><span class="tol-sens-rank">—</span><span class="tol-sens-name">Load an axial lens system</span><span class="tol-sens-tol"></span><span class="tol-sens-impact">—</span></div>';
      }
    } else {
      if (yieldBadge) {
        yieldBadge.textContent = `Yield ${mc.yieldPct.toFixed(0)}% (${mc.passCount}/${mc.trials})`;
        yieldBadge.className = 'tol-yield-badge' + (mc.yieldPct >= 85 ? '' : mc.yieldPct >= 50 ? ' mid' : ' low');
      }
      if (nomEl) nomEl.textContent = `${mc.nominalRmsUm.toFixed(1)} µm`;
      if (meanEl) meanEl.textContent = `${mc.meanRmsUm.toFixed(1)} / ${mc.p50RmsUm.toFixed(1)}`;
      if (p90El) p90El.textContent = `${mc.p90RmsUm.toFixed(1)} µm`;
      if (worstEl) worstEl.textContent = `${mc.worstRmsUm.toFixed(1)} µm`;

      if (sensHost) {
        sensHost.innerHTML = '';
        const topSens = mc.sensitivities.slice(0, 5);
        for (let i = 0; i < topSens.length; i++) {
          const s = topSens[i];
          const row = document.createElement('div');
          row.className = 'tol-sens-row';
          row.innerHTML =
            `<span class="tol-sens-rank">#${i + 1}</span>` +
            `<span class="tol-sens-name" title="${s.elementName} · ${s.param}">${s.elementName} · ${s.param}</span>` +
            `<span class="tol-sens-tol">${s.tolerance}</span>` +
            `<span class="tol-sens-impact">+${s.deltaRmsUm.toFixed(1)} µm</span>`;
          sensHost.appendChild(row);
        }
      }
    }

    this._updateToleranceFoundryBadge();
    return mc;
  }

  _bindResize() {
    window.addEventListener('resize', () => {
      const el = this.state.elements.find((e) => e.id === this.state.selectedElementId);
      if (el) this._renderAsphericDepartureSparkline(el, this.state.asphereSurfaceIdx);
      this._renderDLSSparkline();
      this._syncCoatingPanel();
      if (this.tolUI.open) {
        if (this.tolUI.lastThermal) renderThermalFocusChart(this.tolThermalCanvas, this.tolUI.lastThermal);
        if (this.tolUI.lastMC) renderToleranceHistogramCanvas(this.tolHistCanvas, this.tolUI.lastMC);
      }
      this.scheduleRender();
    });
  }
}

// Auto-boot in browser environment
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const boot = () => {
    if (document.getElementById('bench-canvas')) {
      window.__lumenForge = new LumenForgeApp(document);
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
}
