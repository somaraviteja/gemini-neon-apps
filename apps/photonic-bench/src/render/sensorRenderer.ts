/**
 * Photonic Bench — Real-Time Virtual Camera Sensor Preview
 *
 * Procedurally synthesizes high-contrast HDR optical test scenes (zero external image files)
 * and convolves / renders them through the active optical system's physically computed
 * RGB Point Spread Function (PSF), chromatic aberration, coma/Petzval swirl, anamorphic
 * oval bokeh & horizontal flare, and optical vignetting at smooth 60fps.
 */

import { ComparatorDelta, formatSignedDeltaMm } from '../sim/comparator';
import { FlareSynthesisResult, synthesizeLensFlare } from '../sim/flare';
import { FocusPullAnalysis } from '../sim/focusPull';
import { OpticalMetrics, OpticalSystem, passesApertureIris } from '../sim/optics';

export type SensorSceneId = 'city-bokeh' | 'resolution-target' | 'filament-stars' | 'user-photo';

export interface SensorCompareOptions {
  active: boolean;
  refPinnedAtMs: number;
  refLabel: string;
  refSystem: OpticalSystem;
  refMetrics: OpticalMetrics;
  splitRatio: number;
  delta: ComparatorDelta;
}

export interface SensorRenderOptions {
  compare?: SensorCompareOptions | null;
  focusPull?: FocusPullAnalysis | null;
  focusPullActive?: boolean;
}

interface SceneBuffer {
  sceneId: SensorSceneId;
  width: number;
  height: number;
  /** Linear HDR RGB floats (values can exceed 1.0 for realistic specular bokeh highlights!) */
  hdr: Float32Array;
}

export class VirtualSensorRenderer {
  private cachedScene: SceneBuffer | null = null;
  private customPhotoBuffer: SceneBuffer | null = null;
  private customPhotoLabel = 'Studio Sample';
  private webcamBuffer: SceneBuffer | null = null;
  private webcamActive = false;
  private webcamRevision = 0;
  private outImageData: ImageData | null = null;
  private offCanvas: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private refOffCanvas: HTMLCanvasElement;
  private refOffCtx: CanvasRenderingContext2D;
  private refCacheKey = '';
  private ingestCanvas: HTMLCanvasElement;
  private ingestCtx: CanvasRenderingContext2D;

  // Compact working resolution for crisp real-time spatially-varying optical convolution
  private readonly simW = 240;
  private readonly simH = 156;

  constructor() {
    this.offCanvas = document.createElement('canvas');
    this.offCanvas.width = this.simW;
    this.offCanvas.height = this.simH;
    this.offCtx = this.offCanvas.getContext('2d')!;

    this.refOffCanvas = document.createElement('canvas');
    this.refOffCanvas.width = this.simW;
    this.refOffCanvas.height = this.simH;
    this.refOffCtx = this.refOffCanvas.getContext('2d')!;

    this.ingestCanvas = document.createElement('canvas');
    this.ingestCanvas.width = this.simW;
    this.ingestCanvas.height = this.simH;
    this.ingestCtx = this.ingestCanvas.getContext('2d', { willReadFrequently: true })!;
  }

  get photoLabel(): string {
    if (this.webcamActive && this.webcamBuffer) return 'LIVE WEBCAM';
    return this.customPhotoLabel;
  }

  get hasUploadedPhoto(): boolean {
    return this.customPhotoBuffer !== null;
  }

  setWebcamActive(active: boolean): void {
    this.webcamActive = active;
    if (!active) {
      this.webcamBuffer = null;
    }
    this.refCacheKey = '';
  }

  /**
   * Decodes an sRGB ImageData buffer into a linear-light HDR Float32Array with
   * specular highlight bloom expansion for authentic bokeh discs.
   */
  private encodeImageDataToHdr(rgba: Uint8ClampedArray, targetHdr: Float32Array): void {
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      const r = Math.pow(rgba[i] / 255, 2.2);
      const g = Math.pow(rgba[i + 1] / 255, 2.2);
      const b = Math.pow(rgba[i + 2] / 255, 2.2);
      const peak = r > g ? (r > b ? r : b) : g > b ? g : b;
      const hdrBoost = peak > 0.78 ? 1.0 + Math.pow((peak - 0.78) / 0.22, 2.2) * 4.8 : 1.0;
      targetHdr[j] = r * hdrBoost;
      targetHdr[j + 1] = g * hdrBoost;
      targetHdr[j + 2] = b * hdrBoost;
    }
  }

  /**
   * Cover-crops and ingests a user-uploaded photograph (.png/.jpg/.webp) into the
   * Virtual Camera Sensor's linear HDR convolution buffer (M17).
   */
  setCustomPhoto(
    source: CanvasImageSource,
    sourceW: number,
    sourceH: number,
    label = 'Custom Photo'
  ): void {
    const w = this.simW;
    const h = this.simH;
    const sw = Math.max(1, sourceW);
    const sh = Math.max(1, sourceH);

    // Cover-crop preserving original aspect ratio cleanly
    const scale = Math.max(w / sw, h / sh);
    const drawW = sw * scale;
    const drawH = sh * scale;
    const dx = (w - drawW) * 0.5;
    const dy = (h - drawH) * 0.5;

    this.ingestCtx.fillStyle = '#05070c';
    this.ingestCtx.fillRect(0, 0, w, h);
    this.ingestCtx.drawImage(source, dx, dy, drawW, drawH);

    const img = this.ingestCtx.getImageData(0, 0, w, h).data;
    const hdr = new Float32Array(w * h * 3);
    this.encodeImageDataToHdr(img, hdr);

    this.customPhotoBuffer = { sceneId: 'user-photo', width: w, height: h, hdr };
    this.customPhotoLabel = label;
    this.refCacheKey = '';
  }

  /**
   * Captures a live frame from an active HTMLVideoElement webcam stream into the
   * pre-allocated linear HDR buffer for real-time optical bench convolution (M17).
   */
  updateFromWebcam(video: HTMLVideoElement): boolean {
    if (!this.webcamActive || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return false;
    }
    const w = this.simW;
    const h = this.simH;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.max(w / vw, h / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const dx = (w - drawW) * 0.5;
    const dy = (h - drawH) * 0.5;

    this.ingestCtx.save();
    // Mirror horizontally for natural camera-monitor preview
    this.ingestCtx.translate(w, 0);
    this.ingestCtx.scale(-1, 1);
    this.ingestCtx.drawImage(video, dx, dy, drawW, drawH);
    this.ingestCtx.restore();

    const img = this.ingestCtx.getImageData(0, 0, w, h).data;
    if (!this.webcamBuffer) {
      this.webcamBuffer = {
        sceneId: 'user-photo',
        width: w,
        height: h,
        hdr: new Float32Array(w * h * 3),
      };
    }
    this.encodeImageDataToHdr(img, this.webcamBuffer.hdr);
    this.webcamRevision++;
    return true;
  }

  private ensureScene(sceneId: SensorSceneId): SceneBuffer {
    if (sceneId === 'user-photo') {
      if (this.webcamActive && this.webcamBuffer) {
        return this.webcamBuffer;
      }
      if (this.customPhotoBuffer) {
        return this.customPhotoBuffer;
      }
    }

    if (this.cachedScene && this.cachedScene.sceneId === sceneId) {
      return this.cachedScene;
    }

    const w = this.simW;
    const h = this.simH;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    if (sceneId === 'city-bokeh') {
      drawCityBokehScene(ctx, w, h);
    } else if (sceneId === 'resolution-target') {
      drawResolutionTargetScene(ctx, w, h);
    } else if (sceneId === 'user-photo') {
      drawStudioPhotoScene(ctx, w, h);
    } else {
      drawFilamentStarsScene(ctx, w, h);
    }

    const img = ctx.getImageData(0, 0, w, h).data;
    const hdr = new Float32Array(w * h * 3);
    this.encodeImageDataToHdr(img, hdr);

    this.cachedScene = { sceneId, width: w, height: h, hdr };
    return this.cachedScene;
  }

  /**
   * Executes one spatially-varying optical convolution pass into the given offscreen canvas,
   * incorporating RGB PSF, polygonal iris bokeh, anamorphic oval squeeze, M18 thermal defocus,
   * and M22 focus-pull breathing & cat's-eye mechanical vignetting.
   */
  private convolveSceneToCanvas(
    targetCtx: CanvasRenderingContext2D,
    scene: SceneBuffer,
    system: OpticalSystem,
    metrics: OpticalMetrics,
    focusPull?: FocusPullAnalysis | null,
    focusPullActive = false
  ): { anamorphicStretch: number } {
    const w = scene.width;
    const h = scene.height;
    const hdr = scene.hdr;
    const psf = metrics.psf;

    if (!this.outImageData || this.outImageData.width !== w || this.outImageData.height !== h) {
      this.outImageData = targetCtx.createImageData(w, h);
    }
    const out = this.outImageData.data;

    // Extract active optical blur & aberration parameters directly from traced metrics
    const blades = system.aperture.enabled ? system.aperture.blades : 12;
    const hasAnamorphic = system.elements.some(
      (e) =>
        e.kind === 'lens' &&
        ((e.front.radiusX !== undefined && e.front.radiusX !== e.front.radiusY) ||
          (e.back.radiusX !== undefined && e.back.radiusX !== e.back.radiusY))
    );

    // Map physical RMS spot radius (mm) + M18 thermal defocus smoothly into sensor blur radius [0.35 .. 9.5 px]
    const thermalDefocusPx =
      metrics.thermalDrift.valid && Math.abs(metrics.thermalDrift.netDefocusUm) > 0.5
        ? Math.min(2.8, Math.abs(metrics.thermalDrift.netDefocusUm) / (Math.max(1.2, metrics.fNumber) * 15))
        : 0;
    const baseBlurPx = Math.min(
      9.5,
      Math.max(0.35, Math.pow(metrics.rmsSpotRadiusMm, 0.72) * 2.55 + thermalDefocusPx)
    );
    const chromaPx = Math.min(
      5.5,
      Math.max(0.15, (metrics.tcaMm * 1.45 + Math.abs(metrics.lcaMm) * 0.45) * 1.1)
    );
    const swirl = psf.swirlFactor;
    const squeezeRatio =
      focusPull && focusPull.valid && focusPull.isAnamorphic
        ? focusPull.bokehSqueezeRatio
        : hasAnamorphic
          ? 1.85
          : 1.0;
    const anamorphicStretch = hasAnamorphic ? squeezeRatio : 1.0;
    const vignette = psf.vignetteStrength;
    const exposure = Math.min(1.35, Math.max(0.55, metrics.avgTransmission * 1.18));

    // M22 Focus-Pull Breathing zoom (fovScale >= 1.0 at close focus) & Cat's-Eye corner bokeh clipping
    const useFocusPull = Boolean(focusPullActive && focusPull && focusPull.valid);
    const invFovScale = useFocusPull && focusPull ? 1 / Math.max(0.85, focusPull.fovScale) : 1.0;
    const catsEye = useFocusPull && focusPull ? focusPull.catsEyeVignetting : 0;
    const rackDepth = useFocusPull && focusPull ? focusPull.rackDepthNorm : 1.0;

    // Build compact importance-sampled aperture bokeh tap offsets (N-blade iris polygon + PSF ring weighting)
    const taps: Array<{ dx: number; dy: number; wr: number; wg: number; wb: number }> = [];
    const maxR = Math.max(1, Math.min(8, Math.round(baseBlurPx)));
    const step = maxR > 5 ? 1.45 : maxR > 3 ? 1.15 : 1.0;

    if (baseBlurPx < 0.75) {
      // Nearly diffraction-limited crisp focus -> tight 5-tap subpixel PSF
      taps.push({ dx: 0, dy: 0, wr: 0.56, wg: 0.62, wb: 0.56 });
      taps.push({ dx: 0.7, dy: 0, wr: 0.11, wg: 0.095, wb: 0.11 });
      taps.push({ dx: -0.7, dy: 0, wr: 0.11, wg: 0.095, wb: 0.11 });
      taps.push({ dx: 0, dy: 0.7, wr: 0.11, wg: 0.095, wb: 0.11 });
      taps.push({ dx: 0, dy: -0.7, wr: 0.11, wg: 0.095, wb: 0.11 });
    } else {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      const psfHalf = (psf.size - 1) * 0.5;
      const ovalX = hasAnamorphic ? 0.78 * squeezeRatio : 1.0;
      const ovalY = hasAnamorphic ? 1.2 : 1.0;

      for (let ty = -maxR; ty <= maxR; ty += step) {
        for (let tx = -maxR; tx <= maxR; tx += step) {
          // Sample in polygonal iris coordinates (vertical oval for anamorphic cinema lenses!)
          const irisX = tx * ovalX;
          const irisY = ty / ovalY;
          if (!passesApertureIris(irisX, irisY, baseBlurPx, blades)) continue;

          // Modulate tap weight by the physically traced RGB PSF kernel
          const px = Math.min(
            psf.size - 1,
            Math.max(0, Math.round((tx / Math.max(0.5, baseBlurPx)) * psfHalf * 0.85 + psfHalf))
          );
          const py = Math.min(
            psf.size - 1,
            Math.max(0, Math.round((ty / Math.max(0.5, baseBlurPx)) * psfHalf * 0.85 + psfHalf))
          );
          const pIdx = (py * psf.size + px) * 3;
          // Blend traced PSF structure with clean aperture disc so bokeh edges stay crisp & luminous
          const rNorm = Math.hypot(irisX, irisY) / Math.max(0.5, baseBlurPx);
          const edgeRim = 0.72 + 0.38 * Math.pow(rNorm, 2.0); // slight spherical aberration bright bokeh rim!
          const wr = edgeRim * (0.42 + psf.data[pIdx] * 60);
          const wg = edgeRim * (0.42 + psf.data[pIdx + 1] * 60);
          const wb = edgeRim * (0.42 + psf.data[pIdx + 2] * 60);

          taps.push({ dx: tx, dy: ty, wr, wg, wb });
          sumR += wr;
          sumG += wg;
          sumB += wb;
        }
      }

      if (taps.length === 0) {
        taps.push({ dx: 0, dy: 0, wr: 1, wg: 1, wb: 1 });
      } else {
        const invR = 1 / Math.max(1e-6, sumR);
        const invG = 1 / Math.max(1e-6, sumG);
        const invB = 1 / Math.max(1e-6, sumB);
        for (const t of taps) {
          t.wr *= invR;
          t.wg *= invG;
          t.wb *= invB;
        }
      }
    }

    const halfW = w * 0.5;
    const halfH = h * 0.5;
    const invHalfW = 1 / halfW;
    const invHalfH = 1 / halfH;

    // Main spatially-varying optical convolution pass
    for (let y = 0; y < h; y++) {
      const ny = (y - halfH) * invHalfH; // [-1..1]
      // Smooth cinema scene depth proxy (top sky = far 1.0, bottom foreground boulevard = near 0.0)
      const sceneDepth = Math.min(1, Math.max(0, 1 - y / h));
      const rackDefocusScale = useFocusPull
        ? 0.42 + Math.abs(sceneDepth - rackDepth) * 1.18
        : 1.0;

      // Focus breathing zooms the image slightly around frame center
      const srcYBase = halfH + (y - halfH) * invFovScale;

      for (let x = 0; x < w; x++) {
        const nx = (x - halfW) * invHalfW; // [-1..1]
        const srcXBase = halfW + (x - halfW) * invFovScale;
        const r2 = nx * nx + ny * ny;
        const rField = Math.sqrt(r2);

        // Radial lateral chromatic aberration offsets (red shifted outward, blue inward)
        const caShiftX = nx * chromaPx * 0.68;
        const caShiftY = ny * chromaPx * 0.68;

        // Petzval field curvature & tangential cat's-eye swirl rotation for off-axis bokeh
        const fieldDefocus = (1.0 + swirl * r2 * 0.85) * rackDefocusScale;
        const angle = Math.atan2(ny, nx);
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const tangentialStretch = 1.0 + swirl * r2 * 0.72;
        const radialSquash = 1.0 / (1.0 + swirl * r2 * 0.45);
        // M22 mechanical cat's-eye exit-pupil clipping threshold along radial direction
        const catsEyeClip = catsEye > 0.05 && rField > 0.2 ? catsEye * rField * 0.68 : 0;

        let accR = 0;
        let accG = 0;
        let accB = 0;
        let wNorm = 0;

        for (let k = 0; k < taps.length; k++) {
          const tap = taps[k];
          let ox = tap.dx * fieldDefocus;
          let oy = tap.dy * fieldDefocus;

          // Apply Petzval tangential cat's-eye / swirl bokeh distortion toward frame corners
          if ((swirl > 0.08 || catsEyeClip > 0.08) && rField > 0.12) {
            const radComp = ox * cosA + oy * sinA;
            const tanComp = -ox * sinA + oy * cosA;
            // Mechanical cat's-eye clips outer radial edge of bokeh disc in frame corners
            if (catsEyeClip > 0.08 && Math.abs(radComp) > (1 - catsEyeClip) * baseBlurPx * fieldDefocus) {
              continue;
            }
            const sr = radComp * radialSquash;
            const st = tanComp * tangentialStretch;
            ox = sr * cosA - st * sinA;
            oy = sr * sinA + st * cosA;
          }

          wNorm += tap.wg;

          // Sample G channel at center
          const gx = Math.min(w - 1, Math.max(0, Math.round(srcXBase + ox)));
          const gy = Math.min(h - 1, Math.max(0, Math.round(srcYBase + oy)));
          accG += hdr[(gy * w + gx) * 3 + 1] * tap.wg;

          // Sample R & B channels with physical lateral chromatic dispersion shift
          const rx = Math.min(w - 1, Math.max(0, Math.round(srcXBase + ox + caShiftX)));
          const ry = Math.min(h - 1, Math.max(0, Math.round(srcYBase + oy + caShiftY)));
          accR += hdr[(ry * w + rx) * 3] * tap.wr;

          const bx = Math.min(w - 1, Math.max(0, Math.round(srcXBase + ox - caShiftX)));
          const by = Math.min(h - 1, Math.max(0, Math.round(srcYBase + oy - caShiftY)));
          accB += hdr[(by * w + bx) * 3 + 2] * tap.wb;
        }

        if (catsEyeClip > 0.08 && wNorm > 1e-4 && wNorm < 0.99) {
          // Slight brightness preservation for cat's-eye clipped corners while keeping natural mechanical falloff
          const renorm = 0.45 + 0.55 / Math.max(0.35, wNorm);
          accR *= renorm;
          accG *= renorm;
          accB *= renorm;
        }

        // Signature horizontal blue-cyan anamorphic streak flare on bright highlights
        if (hasAnamorphic) {
          let streak = 0;
          const syClamped = Math.min(h - 1, Math.max(0, Math.round(srcYBase)));
          for (let sx = -14; sx <= 14; sx += 2) {
            const px = Math.min(w - 1, Math.max(0, Math.round(srcXBase) + sx));
            const idx = (syClamped * w + px) * 3;
            const lum = hdr[idx] * 0.25 + hdr[idx + 1] * 0.55 + hdr[idx + 2] * 0.2;
            if (lum > 1.3) {
              const falloff = Math.exp(-Math.abs(sx) * 0.18);
              streak += (lum - 1.3) * falloff * 0.055;
            }
          }
          accR += streak * 0.16;
          accG += streak * 0.65;
          accB += streak * 1.35;
        }

        // Natural cos^4 optical vignetting (+ subtle cat's-eye mechanical edge darkening)
        const vig = Math.max(0.2, 1.0 - (vignette * 0.56 + catsEye * 0.14) * r2);
        const scaleExp = exposure * vig;

        // Filmic ACES-inspired tone mapping + sRGB gamma encode
        const tr = acesToneMap(accR * scaleExp);
        const tg = acesToneMap(accG * scaleExp);
        const tb = acesToneMap(accB * scaleExp);

        const oIdx = (y * w + x) * 4;
        out[oIdx] = Math.round(Math.pow(tr, 1 / 2.2) * 255);
        out[oIdx + 1] = Math.round(Math.pow(tg, 1 / 2.2) * 255);
        out[oIdx + 2] = Math.round(Math.pow(tb, 1 / 2.2) * 255);
        out[oIdx + 3] = 255;
      }
    }

    targetCtx.putImageData(this.outImageData, 0, 0);
    return { anamorphicStretch };
  }

  /**
   * Convolves the active procedural HDR test scene, custom user photo, or live webcam feed
   * through the optical system's physically computed RGB PSF, chromatic aberration,
   * coma swirl, anamorphic squeeze, thermal defocus, flare, and vignette — with optional
   * M21 Live A/B Split-Wipe comparison and M22 Focus-Pull breathing & cat's-eye bokeh.
   */
  render(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    system: OpticalSystem,
    metrics: OpticalMetrics,
    sceneId: SensorSceneId,
    options?: SensorRenderOptions
  ): void {
    const scene = this.ensureScene(sceneId);
    const focusPull = options?.focusPull ?? null;
    const focusPullActive = Boolean(options?.focusPullActive);
    const compare = options?.compare?.active ? options.compare : null;

    // 1. Convolve live Lens B into primary offscreen buffer
    const livePass = this.convolveSceneToCanvas(
      this.offCtx,
      scene,
      system,
      metrics,
      focusPull,
      focusPullActive
    );

    // Draw scaled crisp preview onto target canvas
    ctx.save();
    ctx.fillStyle = '#04060a';
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    let activeFlare: FlareSynthesisResult | null = null;
    if (system.showGhosts && system.elements.length > 0) {
      activeFlare = synthesizeLensFlare(system);
    }

    if (compare) {
      // 2. M21 A/B Split-Wipe Comparator: Left = Reference A (cached!), Right = Live Lens B
      const cacheKey = `${compare.refPinnedAtMs}|${sceneId}|${this.webcamActive ? this.webcamRevision : 0}`;
      if (this.refCacheKey !== cacheKey) {
        this.convolveSceneToCanvas(this.refOffCtx, scene, compare.refSystem, compare.refMetrics);
        this.refCacheKey = cacheKey;
      }

      const splitX = Math.round(canvasW * compare.splitRatio);

      // Left Half: Reference A
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, canvasH);
      ctx.clip();
      ctx.drawImage(this.refOffCanvas, 0, 0, canvasW, canvasH);
      if (compare.refSystem.showGhosts && compare.refSystem.elements.length > 0) {
        drawPhysicalLensFlare(ctx, canvasW, canvasH, synthesizeLensFlare(compare.refSystem));
      }
      ctx.restore();

      // Right Half: Live Lens B
      ctx.save();
      ctx.beginPath();
      ctx.rect(splitX, 0, canvasW - splitX, canvasH);
      ctx.clip();
      ctx.drawImage(this.offCanvas, 0, 0, canvasW, canvasH);
      if (activeFlare) {
        drawPhysicalLensFlare(ctx, canvasW, canvasH, activeFlare);
      }
      ctx.restore();

      // Draggable vertical A | B Split-Wipe Divider + Corner Badges
      drawSplitWipeOverlay(ctx, canvasW, canvasH, splitX, compare, sceneId === 'user-photo');
    } else {
      ctx.drawImage(this.offCanvas, 0, 0, canvasW, canvasH);
      if (activeFlare) {
        drawPhysicalLensFlare(ctx, canvasW, canvasH, activeFlare);
      }
    }

    // Subtle cinema viewfinder frame brackets & live PSF magnifier inset
    drawViewfinderOverlay(
      ctx,
      canvasW,
      canvasH,
      system,
      metrics,
      livePass.anamorphicStretch,
      activeFlare,
      focusPullActive ? focusPull : null,
      compare
    );
    ctx.restore();
  }
}

function drawSplitWipeOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  splitX: number,
  compare: SensorCompareOptions,
  hasPhotoToolbar: boolean
): void {
  ctx.save();

  // Dark contrast shadow behind hairline
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(splitX, 0);
  ctx.lineTo(splitX, h);
  ctx.stroke();

  // Crisp glowing cyan-white split hairline
  const lineGrad = ctx.createLinearGradient(splitX, 0, splitX, h);
  lineGrad.addColorStop(0, 'rgba(92, 230, 255, 0.75)');
  lineGrad.addColorStop(0.5, '#ffffff');
  lineGrad.addColorStop(1, 'rgba(255, 190, 92, 0.75)');
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(splitX, 0);
  ctx.lineTo(splitX, h);
  ctx.stroke();

  // Center circular draggable grip pill (‹ A|B ›)
  const cy = h * 0.5;
  const pillW = 36;
  const pillH = 18;
  const rx = splitX - pillW * 0.5;
  const ry = cy - pillH * 0.5;
  ctx.fillStyle = 'rgba(7, 13, 24, 0.92)';
  ctx.strokeStyle = 'rgba(92, 230, 255, 0.85)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(rx, ry, pillW, pillH, 9);
  ctx.fill();
  ctx.stroke();

  ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#5ce6ff';
  ctx.fillText('‹A', splitX - 7, cy + 3);
  ctx.fillStyle = 'rgba(200, 224, 248, 0.55)';
  ctx.fillText('|', splitX, cy + 3);
  ctx.fillStyle = '#ffbe5c';
  ctx.fillText('B›', splitX + 7.5, cy + 3);

  // Top-left Reference A Badge (cyan)
  const tagA = `A · ${compare.refLabel}`;
  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  const wA = Math.min(Math.max(48, splitX - 18), ctx.measureText(tagA).width + 10);
  if (splitX > 48) {
    ctx.fillStyle = 'rgba(6, 14, 24, 0.84)';
    ctx.strokeStyle = 'rgba(92, 230, 255, 0.55)';
    ctx.lineWidth = 1;
    ctx.fillRect(14, 14, wA, 15);
    ctx.strokeRect(14, 14, wA, 15);
    ctx.fillStyle = '#7ceeff';
    ctx.textAlign = 'left';
    ctx.fillText(tagA, 18, 24.5, wA - 8);
  }

  // Top-right Live Lens B Badge (amber — tucked below photo-toolbar when on Photo tab)
  const topB = hasPhotoToolbar ? 34 : 14;
  const tagB = 'B · LIVE';
  const wB = ctx.measureText(tagB).width + 10;
  if (w - splitX > wB + 18) {
    const bx = w - wB - 14;
    ctx.fillStyle = 'rgba(20, 14, 6, 0.84)';
    ctx.strokeStyle = 'rgba(255, 190, 92, 0.58)';
    ctx.lineWidth = 1;
    ctx.fillRect(bx, topB, wB, 15);
    ctx.strokeRect(bx, topB, wB, 15);
    ctx.fillStyle = '#ffcf78';
    ctx.textAlign = 'right';
    ctx.fillText(tagB, bx + wB - 5, topB + 10.5);
  }

  ctx.restore();
}

function drawPolygonPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  blades: number,
  rotationRad = 0
): void {
  ctx.beginPath();
  if (blades >= 12 || blades < 3) {
    ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
    return;
  }
  for (let i = 0; i < blades; i++) {
    const a = rotationRad + (i / blades) * Math.PI * 2;
    const px = cx + Math.cos(a) * rx;
    const py = cy + Math.sin(a) * ry;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * Composites physically computed N(N-1)/2 double-reflection aperture-polygon ghosts
 * and coating-dependent veiling glare onto the Virtual Camera Sensor.
 */
function drawPhysicalLensFlare(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  flare: FlareSynthesisResult
): void {
  if (flare.pairCount === 0 || flare.totalGhostEnergy < 1e-7) return;

  const cx = w * 0.5;
  const cy = h * 0.5;
  const srcX = cx + flare.sourceAnchorNorm[0] * (w * 0.48);
  const srcY = cy + flare.sourceAnchorNorm[1] * (h * 0.48);
  const halfH = h * 0.5;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // 1. Low-frequency physical veiling glare halo around the key-light direction
  if (flare.veilingGlareIndex > 0.008) {
    const glareR = Math.max(w, h) * (0.46 + flare.veilingGlareIndex * 0.28);
    const veilAlpha = Math.min(0.22, flare.veilingGlareIndex * 0.24);
    // Tint veiling glare by dominant spectral ghost energy
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (const g of flare.ghosts) {
      sumR += g.rgbWeight[0];
      sumG += g.rgbWeight[1];
      sumB += g.rgbWeight[2];
    }
    const peak = Math.max(sumR, sumG, sumB, 1e-9);
    const vr = Math.round(135 + (sumR / peak) * 120);
    const vg = Math.round(135 + (sumG / peak) * 120);
    const vb = Math.round(145 + (sumB / peak) * 110);

    const vGrad = ctx.createRadialGradient(srcX, srcY, 2, srcX, srcY, glareR);
    vGrad.addColorStop(0, `rgba(${vr}, ${vg}, ${vb}, ${(veilAlpha * 1.1).toFixed(4)})`);
    vGrad.addColorStop(0.38, `rgba(${vr}, ${vg}, ${vb}, ${(veilAlpha * 0.36).toFixed(4)})`);
    vGrad.addColorStop(1, `rgba(${vr}, ${vg}, ${vb}, 0)`);
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, w, h);
  }

  // 2. Aperture-polygon-shaped spectral double-reflection ghost elements
  const maxRenderGhosts = Math.min(flare.ghosts.length, 14);
  const isAnamorphic = flare.anamorphicRatio > 1.25;
  const blades = flare.irisBlades;

  for (let idx = 0; idx < maxRenderGhosts; idx++) {
    const g = flare.ghosts[idx];
    if (g.totalWeight < 8e-6) continue;

    // Distribute distinct ghost reflections smoothly along optical flare axis passing through center
    const spreadRatio = g.axisOffsetRatio * 0.72 + ((idx % 2 === 0 ? -1 : 1) * (0.18 + (idx / maxRenderGhosts) * 0.88)) * 0.28;
    const gx = cx + (srcX - cx) * spreadRatio;
    const gy = cy + (srcY - cy) * spreadRatio;
    const baseR = g.radiusNorm * halfH * 0.86;
    const rxBase = isAnamorphic ? baseR * 0.62 : baseR;
    const ryBase = isAnamorphic ? baseR * 1.24 : baseR;

    // Non-linear cinema tone response: BBAR stays crystal clear, Uncoated & Dichroic show crisp translucent rainbow polygons
    const chAlpha = (wCh: number) =>
      Math.min(0.145, Math.pow(Math.max(0, wCh) * 135, 0.72) * 0.088);
    const aR = chAlpha(g.rgbWeight[0]);
    const aG = chAlpha(g.rgbWeight[1]);
    const aB = chAlpha(g.rgbWeight[2]);
    if (aR + aG + aB < 0.01) continue;

    const rot = (g.pair[0] * 0.13 + g.pair[1] * 0.21) % (Math.PI / Math.max(3, blades));

    // Render R, G, B dispersed aperture polygons for authentic translucent spectral ghost rings
    const channels: Array<[number, number, string, string]> = [
      [1 + g.chromaticSplit, aR, `rgba(255, 96, 78, ${(aR * 0.34).toFixed(4)})`, `rgba(255, 138, 102, ${(aR * g.ringRimStrength * 1.15).toFixed(4)})`],
      [1.0, aG, `rgba(98, 255, 180, ${(aG * 0.34).toFixed(4)})`, `rgba(145, 255, 210, ${(aG * g.ringRimStrength * 1.15).toFixed(4)})`],
      [1 - g.chromaticSplit, aB, `rgba(88, 178, 255, ${(aB * 0.34).toFixed(4)})`, `rgba(135, 216, 255, ${(aB * g.ringRimStrength * 1.15).toFixed(4)})`],
    ];

    for (const [radScale, alpha, fillCol, rimCol] of channels) {
      if (alpha < 0.004) continue;
      const rx = rxBase * radScale;
      const ry = ryBase * radScale;
      drawPolygonPath(ctx, gx, gy, rx, ry, blades, rot);
      ctx.fillStyle = fillCol;
      ctx.fill();
      ctx.strokeStyle = rimCol;
      ctx.lineWidth = Math.max(0.8, Math.min(1.8, baseR * 0.085));
      ctx.stroke();
    }
  }

  ctx.restore();
}

function acesToneMap(x: number): number {
  const a = 2.51;
  const b = 0.03;
  const c = 2.43;
  const d = 0.59;
  const e = 0.14;
  return Math.min(1, Math.max(0, (x * (a * x + b)) / (x * (c * x + d) + e)));
}

function drawViewfinderOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  system: OpticalSystem,
  metrics: OpticalMetrics,
  anamorphicStretch: number,
  flare: FlareSynthesisResult | null,
  focusPull: FocusPullAnalysis | null,
  compare: SensorCompareOptions | null
): void {
  // Precision corner viewfinder brackets
  const m = 10;
  const bLen = 12;
  ctx.strokeStyle = 'rgba(210, 232, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(m, m + bLen);
  ctx.lineTo(m, m);
  ctx.lineTo(m + bLen, m);
  // Top-right
  ctx.moveTo(w - m - bLen, m);
  ctx.lineTo(w - m, m);
  ctx.lineTo(w - m, m + bLen);
  // Bottom-left
  ctx.moveTo(m, h - m - bLen);
  ctx.lineTo(m, h - m);
  ctx.lineTo(m + bLen, h - m);
  // Bottom-right
  ctx.moveTo(w - m - bLen, h - m);
  ctx.lineTo(w - m, h - m);
  ctx.lineTo(w - m, h - m - bLen);
  ctx.stroke();

  // Live Magnified RGB PSF Inset in bottom-right corner
  const psfBox = 52;
  const px = w - psfBox - 12;
  const py = h - psfBox - 12;
  ctx.fillStyle = 'rgba(5, 8, 14, 0.84)';
  ctx.strokeStyle = 'rgba(120, 175, 225, 0.42)';
  ctx.lineWidth = 1;
  ctx.fillRect(px, py, psfBox, psfBox);
  ctx.strokeRect(px, py, psfBox, psfBox);

  const psf = metrics.psf;
  let maxVal = 1e-6;
  for (let i = 0; i < psf.data.length; i++) {
    if (psf.data[i] > maxVal) maxVal = psf.data[i];
  }

  const cell = (psfBox - 6) / psf.size;
  for (let iy = 0; iy < psf.size; iy++) {
    for (let ix = 0; ix < psf.size; ix++) {
      const idx = (iy * psf.size + ix) * 3;
      const r = Math.pow(Math.min(1, psf.data[idx] / maxVal), 0.52);
      const g = Math.pow(Math.min(1, psf.data[idx + 1] / maxVal), 0.52);
      const b = Math.pow(Math.min(1, psf.data[idx + 2] / maxVal), 0.52);
      if (r + g + b < 0.04) continue;
      ctx.fillStyle = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
      ctx.fillRect(px + 3 + ix * cell, py + 3 + iy * cell, Math.ceil(cell), Math.ceil(cell));
    }
  }

  ctx.fillStyle = 'rgba(185, 215, 245, 0.78)';
  ctx.font = '600 8px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.fillText('LIVE PSF', px + 4, py + 9);

  // Bottom-left Cinema Camera EXIF HUD
  let exifText: string;
  if (compare) {
    const dR = formatSignedDeltaMm(compare.delta.deltaRmsMm);
    const dC = formatSignedDeltaMm(compare.delta.deltaLcaMm);
    exifText = `A|B · ΔRMS ${dR} · ΔLCA ${dC} · Drag wipe`;
  } else if (focusPull && focusPull.valid) {
    const breathStr = `${focusPull.breathingPct >= 0 ? '+' : ''}${focusPull.breathingPct.toFixed(1)}%`;
    const sqTag = focusPull.isAnamorphic ? ` · ${focusPull.bokehSqueezeRatio.toFixed(2)}×` : '';
    exifText = `FOCUS ${focusPull.distanceLabel} · ΔFOV ${breathStr}${sqTag} · Eye ${Math.round(focusPull.catsEyeVignetting * 100)}%`;
  } else {
    const eflStr = Math.abs(metrics.eflMm) > 1 ? `${Math.round(Math.abs(metrics.eflMm))}mm` : 'PRISM';
    const scopeTag = anamorphicStretch > 1.2 ? ` · ${anamorphicStretch.toFixed(1)}×` : '';
    const glareTag =
      flare && flare.pairCount > 0
        ? ` · ${flare.pairCount}G ${(flare.veilingGlareIndex * 100).toFixed(0)}%`
        : '';
    const th = metrics.thermalDrift;
    const thermalTag =
      th && th.valid && Math.abs(th.deltaTC) >= 0.5
        ? ` · ${Math.round(th.temperatureC)}°C`
        : '';
    exifText = `${eflStr} · f/${metrics.fNumber.toFixed(1)} · ${system.aperture.blades}b · T${Math.round(metrics.avgTransmission * 100)}%${scopeTag}${glareTag}${thermalTag}`;
  }

  ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  const maxBoxW = Math.max(120, w - psfBox - 28);
  const boxW = Math.min(maxBoxW, Math.max(165, ctx.measureText(exifText).width + 10));
  ctx.fillStyle = 'rgba(5, 9, 15, 0.8)';
  ctx.fillRect(12, h - 26, boxW, 16);
  ctx.fillStyle = compare
    ? '#8ceeff'
    : focusPull && focusPull.valid
      ? '#ffd88a'
      : 'rgba(205, 232, 255, 0.88)';
  ctx.fillText(exifText, 16, h - 15, boxW - 8);
}

// ============================================================================
// Procedural High-Contrast Optical Test Scenes (Zero External Assets)
// ============================================================================

function drawCityBokehScene(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Twilight cinematic skyline backdrop
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#040711');
  sky.addColorStop(0.55, '#0b1428');
  sky.addColorStop(0.82, '#171f36');
  sky.addColorStop(1, '#090d16');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Silhouetted dark skyscrapers
  const buildings = [
    [6, 56, 26], [30, 38, 22], [50, 62, 28], [76, 30, 26],
    [100, 48, 30], [128, 26, 24], [150, 44, 28], [176, 34, 24], [198, 52, 34],
  ];
  for (const [bx, by, bw] of buildings) {
    ctx.fillStyle = '#070a12';
    ctx.fillRect(bx, by, bw, h - by);
    // Warm lit office window grid
    for (let wy = by + 6; wy < h - 34; wy += 6) {
      for (let wx = bx + 3; wx < bx + bw - 4; wx += 5) {
        const hash = Math.sin(wx * 12.9898 + wy * 78.233) * 43758.5453;
        const frac = hash - Math.floor(hash);
        if (frac > 0.72) {
          ctx.fillStyle = frac > 0.9 ? '#ffefc4' : frac > 0.82 ? '#ffbd68' : '#78d5ff';
          ctx.fillRect(wx, wy, 2.2, 2.6);
        }
      }
    }
  }

  // Wet street reflection horizon
  const roadGrad = ctx.createLinearGradient(0, h - 34, 0, h);
  roadGrad.addColorStop(0, '#0c111d');
  roadGrad.addColorStop(1, '#05070c');
  ctx.fillStyle = roadGrad;
  ctx.fillRect(0, h - 34, w, 34);

  // High-contrast HDR point-light bokeh emitters (streetlamps, neon accents, tail lights, stars)
  const lights: Array<[number, number, number, string]> = [
    [22, 40, 2.2, '#ff68a8'],
    [42, 72, 2.8, '#ffcf6b'],
    [64, 54, 2.0, '#62e5ff'],
    [88, 36, 2.5, '#ffffff'],
    [114, 66, 3.0, '#ffb44a'],
    [138, 34, 2.4, '#7bf5ff'],
    [162, 58, 2.7, '#ff7358'],
    [186, 44, 2.3, '#fff2c4'],
    [212, 68, 2.6, '#ff62b8'],
    // Foreground boulevard bokeh lights
    [18, 108, 3.2, '#ffd980'],
    [52, 118, 2.6, '#ff4848'],
    [82, 114, 3.0, '#fff7dc'],
    [120, 122, 3.4, '#5ceeff'],
    [154, 112, 2.8, '#ff9838'],
    [188, 120, 3.1, '#ff5468'],
    [222, 110, 2.8, '#8affd4'],
    // Sharp center subject neon emblem (ideal for checking center focus vs Petzval corner swirl!)
    [120, 78, 1.8, '#ffffff'],
    [104, 78, 1.5, '#68e8ff'],
    [136, 78, 1.5, '#ffd872'],
    // Upper night sky point stars
    [16, 16, 1.4, '#dff4ff'],
    [72, 14, 1.5, '#fff6d8'],
    [122, 12, 1.6, '#ffffff'],
    [172, 18, 1.4, '#b8e8ff'],
    [224, 15, 1.5, '#ffe8b8'],
  ];

  for (const [lx, ly, lr, col] of lights) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, Math.PI * 2);
    ctx.fill();
    // Bright specular core
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(lx, ly, lr * 0.48, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp center reticle rings (checks on-axis sharpness)
  ctx.strokeStyle = 'rgba(235, 245, 255, 0.82)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, 13, 0, Math.PI * 2);
  ctx.stroke();
}

function drawResolutionTargetScene(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // High-contrast laboratory USAF-1951 & Siemens Star optical test chart
  ctx.fillStyle = '#090c12';
  ctx.fillRect(0, 0, w, h);

  // Clean white border frame
  ctx.strokeStyle = '#d8e4f2';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(10, 10, w - 20, h - 20);

  // Center Siemens Star (exposes astigmatism, anamorphic squeeze, and focus sharpness instantly!)
  const cx = w * 0.5;
  const cy = h * 0.5;
  const spokes = 24;
  const rStar = 36;
  for (let i = 0; i < spokes; i++) {
    if (i % 2 === 1) continue;
    const a0 = (i / spokes) * Math.PI * 2;
    const a1 = ((i + 1) / spokes) * Math.PI * 2;
    ctx.fillStyle = '#f8fbff';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rStar, a0, a1);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = '#090c12';
  ctx.beginPath();
  ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
  ctx.fill();

  // Left & Right Horizontal/Vertical USAF 3-bar resolution triplets of decreasing pitch
  const pitches = [4.5, 3.2, 2.2, 1.5];
  pitches.forEach((p, idx) => {
    const y0 = 22 + idx * 28;
    ctx.fillStyle = '#ffffff';
    // Horizontal bars (left)
    for (let b = 0; b < 3; b++) {
      ctx.fillRect(20, y0 + b * p * 2, 22, p);
    }
    // Vertical bars (right)
    for (let b = 0; b < 3; b++) {
      ctx.fillRect(w - 44 + b * p * 2, y0, p, 20);
    }
  });

  // High-contrast chromatic fringe test bars (pure white bars against black corners)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(54, 18, 132, 3);
  ctx.fillRect(54, h - 21, 132, 3);

  // Corner pin-point fiducials
  const corners = [
    [22, 18], [w - 22, 18], [22, h - 18], [w - 22, h - 18],
  ];
  for (const [fx, fy] of corners) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(fx, fy, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawFilamentStarsScene(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Deep obsidian dark-room chamber
  ctx.fillStyle = '#03050a';
  ctx.fillRect(0, 0, w, h);

  // Glowing incandescent tungsten coiled filament at center
  ctx.save();
  ctx.strokeStyle = '#ffbe55';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  for (let i = 0; i <= 64; i++) {
    const t = i / 64;
    const x = w * 0.28 + t * w * 0.44;
    const y = h * 0.5 + Math.sin(t * Math.PI * 10) * 10;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // White-hot filament core
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();

  // Precision calibration point-light star array (reveals coma, spherical rings, and anamorphic flares)
  const stars: Array<[number, number, number, string]> = [
    [34, 30, 2.4, '#ffffff'],
    [120, 22, 2.6, '#b4e8ff'],
    [206, 30, 2.4, '#ffe4a8'],
    [26, 78, 2.5, '#ff8e66'],
    [214, 78, 2.5, '#72e8ff'],
    [34, 126, 2.4, '#d8b4ff'],
    [120, 134, 2.6, '#ffffff'],
    [206, 126, 2.4, '#92ffd6'],
    [76, 46, 1.8, '#fff2c8'],
    [164, 46, 1.8, '#a6ecff'],
    [76, 110, 1.8, '#ffd2a0'],
    [164, 110, 1.8, '#c2f0ff'],
  ];

  for (const [sx, sy, sr, col] of stars) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(sx, sy, sr * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Default HDR Studio Calibration Photo (cinema tabletop glass sphere, Macbeth ColorChecker
 * patches, and warm/cool studio key lights) shown in the M17 Photo tab prior to user upload.
 */
function drawStudioPhotoScene(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Warm-to-cool studio cyclorama backdrop
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#141928');
  bg.addColorStop(0.55, '#1d2233');
  bg.addColorStop(1, '#12131b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Studio tabletop horizon
  const table = ctx.createLinearGradient(0, h * 0.66, 0, h);
  table.addColorStop(0, '#2a2420');
  table.addColorStop(1, '#0d0c0e');
  ctx.fillStyle = table;
  ctx.fillRect(0, h * 0.66, w, h * 0.34);

  // Background practical studio bokeh bulbs
  const bulbs: Array<[number, number, number, string]> = [
    [28, 28, 3.0, '#ffca6c'],
    [62, 46, 2.2, '#6ae5ff'],
    [186, 30, 3.2, '#ff8e6b'],
    [214, 52, 2.5, '#ffe7a6'],
    [152, 22, 2.0, '#96f0ff'],
  ];
  for (const [bx, by, br, col] of bulbs) {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(bx, by, br * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Left: Classic 4x3 Macbeth ColorChecker calibration card
  const cx0 = 22;
  const cy0 = 68;
  const cols = [
    '#735244', '#c29682', '#627a9d', '#576c43',
    '#8580b1', '#67bdaa', '#d67e2c', '#505ba6',
    '#c15a63', '#5e3c6c', '#9dbc40', '#e0a32e',
  ];
  ctx.fillStyle = '#111419';
  ctx.fillRect(cx0 - 3, cy0 - 3, 62, 47);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      ctx.fillStyle = cols[r * 4 + c];
      ctx.fillRect(cx0 + c * 14.5, cy0 + r * 14.5, 12.5, 12.5);
    }
  }

  // Center-right: Glossy cinema glass lens-ball sculpture with crisp specular catchlight
  const sx = w * 0.61;
  const sy = h * 0.54;
  const sr = 30;
  const sphereGrad = ctx.createRadialGradient(sx - 10, sy - 11, 3, sx, sy, sr);
  sphereGrad.addColorStop(0, '#eef7ff');
  sphereGrad.addColorStop(0.28, '#7cc6e8');
  sphereGrad.addColorStop(0.68, '#294869');
  sphereGrad.addColorStop(1, '#0b1220');
  ctx.fillStyle = sphereGrad;
  ctx.beginPath();
  ctx.arc(sx, sy, sr, 0, Math.PI * 2);
  ctx.fill();

  // Warm rim reflection & white-hot specular catchlight
  ctx.strokeStyle = 'rgba(255, 206, 130, 0.85)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(sx, sy, sr - 1, -0.4, 1.15);
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(sx - 9, sy - 11, 5.2, 3.2, -0.45, 0, Math.PI * 2);
  ctx.fill();

  // Fine high-contrast studio hairlines (checks sharpness & chromatic fringing)
  ctx.strokeStyle = '#edf5ff';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w - 36, 72);
  ctx.lineTo(w - 14, 72);
  ctx.moveTo(w - 36, 78);
  ctx.lineTo(w - 14, 78);
  ctx.moveTo(w - 36, 84);
  ctx.lineTo(w - 14, 84);
  ctx.stroke();
}
