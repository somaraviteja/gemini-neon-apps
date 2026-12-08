import { AcousticSimulationResult, SyntheticRIR } from './acoustics';
import { RoomConfig } from './geometry';
import { SixBandArray } from './materials';
import { cloneRoomConfig } from './presets';

export type SnapshotSlot = 'A' | 'B';

export interface RoomSnapshot {
  slot: SnapshotSlot;
  label: string;
  timestamp: number;
  config: RoomConfig;
  sim: AcousticSimulationResult;
  rir: SyntheticRIR;
}

export interface SnapshotDelta {
  /** B - A Mid-band Eyring RT60 difference (seconds; negative = tighter/drier) */
  deltaRt60Mid: number;
  /** B - A Clarity C80 difference (dB; positive = clearer) */
  deltaC80: number;
  /** B - A Speech Transmission Index difference (0..1; positive = more intelligible) */
  deltaSti: number;
  /** B - A Speech Definition D50 difference (%) */
  deltaD50: number;
  /** B - A Comb-filter ripple difference (dB; negative = smoother) */
  deltaRippleDb: number;
}

export interface SnapshotOverlayPair {
  snapA: RoomSnapshot;
  snapB: RoomSnapshot;
}

function cloneSixBand(arr: SixBandArray): SixBandArray {
  return [arr[0], arr[1], arr[2], arr[3], arr[4], arr[5]];
}

function cloneRir(rir: SyntheticRIR): SyntheticRIR {
  return {
    sampleRate: rir.sampleRate,
    durationSec: rir.durationSec,
    left: new Float32Array(rir.left),
    right: new Float32Array(rir.right),
    peakAmplitude: rir.peakAmplitude,
  };
}

function cloneSimulationSummary(sim: AcousticSimulationResult): AcousticSimulationResult {
  return {
    ...sim,
    metrics: {
      ...sim.metrics,
      meanAbsorption: cloneSixBand(sim.metrics.meanAbsorption),
      meanScattering: cloneSixBand(sim.metrics.meanScattering),
      equivalentAbsorption: cloneSixBand(sim.metrics.equivalentAbsorption),
      sabineRT60: cloneSixBand(sim.metrics.sabineRT60),
      eyringRT60: cloneSixBand(sim.metrics.eyringRT60),
      bandMti: cloneSixBand(sim.metrics.bandMti),
      directBinauralCues: { ...sim.metrics.directBinauralCues },
      treatments: { ...sim.metrics.treatments },
    },
    activeSources: sim.activeSources.map((s) => ({
      ...s,
      position: { ...s.position },
    })),
    edc: sim.edc.map((pt) => ({ ...pt })),
    transferFunction: {
      ...sim.transferFunction,
      points: sim.transferFunction.points.map((pt) => ({ ...pt })),
    },
    domeCaustic: {
      ...sim.domeCaustic,
      focalPoint: { ...sim.domeCaustic.focalPoint },
      rays: sim.domeCaustic.rays.map((r) => ({
        start: { ...r.start },
        bounce: { ...r.bounce },
        end: { ...r.end },
      })),
    },
    csd: {
      ...sim.csd,
      freqsHz: [...sim.csd.freqsHz],
      timesMs: [...sim.csd.timesMs],
      slicesDb: sim.csd.slicesDb.map((row) => [...row]),
    },
  };
}

/**
 * Capture a completely isolated deep-cloned snapshot of a room configuration,
 * its acoustic simulation diagnostics, and its synthesized stereo RIR.
 */
export function captureRoomSnapshot(
  slot: SnapshotSlot,
  label: string,
  config: RoomConfig,
  sim: AcousticSimulationResult,
  rir: SyntheticRIR
): RoomSnapshot {
  return {
    slot,
    label,
    timestamp: Date.now(),
    config: cloneRoomConfig(config),
    sim: cloneSimulationSummary(sim),
    rir: cloneRir(rir),
  };
}

/**
 * Compute live acoustic metric deltas (Snapshot B minus Snapshot A).
 */
export function computeSnapshotDelta(
  snapA: RoomSnapshot,
  snapB: RoomSnapshot
): SnapshotDelta {
  return {
    deltaRt60Mid: snapB.sim.metrics.eyringMid - snapA.sim.metrics.eyringMid,
    deltaC80: snapB.sim.metrics.clarityC80 - snapA.sim.metrics.clarityC80,
    deltaSti: snapB.sim.metrics.sti - snapA.sim.metrics.sti,
    deltaD50: snapB.sim.metrics.definitionD50 - snapA.sim.metrics.definitionD50,
    deltaRippleDb:
      snapB.sim.transferFunction.rippleDb - snapA.sim.transferFunction.rippleDb,
  };
}

/**
 * M17: Stateful A/B Room Snapshot Comparator supporting instant A <-> B switching
 * and dual-curve overlay on EDC & Octave-Band RT60 diagnostic charts.
 */
export class RoomSnapshotComparator {
  private slotA: RoomSnapshot | null = null;
  private slotB: RoomSnapshot | null = null;
  private activeSlot: SnapshotSlot | null = null;
  private overlayEnabled = false;

  public pin(
    slot: SnapshotSlot,
    label: string,
    config: RoomConfig,
    sim: AcousticSimulationResult,
    rir: SyntheticRIR
  ): RoomSnapshot {
    const snap = captureRoomSnapshot(slot, label, config, sim, rir);
    if (slot === 'A') {
      this.slotA = snap;
    } else {
      this.slotB = snap;
    }
    this.activeSlot = slot;
    // Automatically enable A/B overlay the moment both slots are populated
    if (this.slotA && this.slotB) {
      this.overlayEnabled = true;
    }
    return snap;
  }

  public get(slot: SnapshotSlot): RoomSnapshot | null {
    return slot === 'A' ? this.slotA : this.slotB;
  }

  public getActiveSlot(): SnapshotSlot | null {
    return this.activeSlot;
  }

  public hasBoth(): boolean {
    return this.slotA !== null && this.slotB !== null;
  }

  public hasAny(): boolean {
    return this.slotA !== null || this.slotB !== null;
  }

  public isOverlayEnabled(): boolean {
    return this.overlayEnabled && this.hasBoth();
  }

  public setOverlayEnabled(enabled: boolean): void {
    this.overlayEnabled = enabled && this.hasBoth();
  }

  public toggleOverlay(): boolean {
    if (!this.hasBoth()) {
      this.overlayEnabled = false;
      return false;
    }
    this.overlayEnabled = !this.overlayEnabled;
    return this.overlayEnabled;
  }

  /**
   * Select a specific pinned slot ('A' or 'B') and return a deep-cloned config + its snapshot.
   */
  public selectSlot(
    slot: SnapshotSlot
  ): { snapshot: RoomSnapshot; restoredConfig: RoomConfig } | null {
    const snap = this.get(slot);
    if (!snap) return null;
    this.activeSlot = slot;
    return {
      snapshot: snap,
      restoredConfig: cloneRoomConfig(snap.config),
    };
  }

  /**
   * Toggle between pinned Snapshot A and Snapshot B instantaneously.
   */
  public toggleSlot(): { snapshot: RoomSnapshot; restoredConfig: RoomConfig } | null {
    if (this.slotA && this.slotB) {
      const next: SnapshotSlot = this.activeSlot === 'A' ? 'B' : 'A';
      return this.selectSlot(next);
    }
    if (this.slotA) return this.selectSlot('A');
    if (this.slotB) return this.selectSlot('B');
    return null;
  }

  public getOverlayPair(): SnapshotOverlayPair | null {
    if (!this.isOverlayEnabled() || !this.slotA || !this.slotB) return null;
    return { snapA: this.slotA, snapB: this.slotB };
  }

  public getDelta(): SnapshotDelta | null {
    if (!this.slotA || !this.slotB) return null;
    return computeSnapshotDelta(this.slotA, this.slotB);
  }

  public clear(slot?: SnapshotSlot): void {
    if (!slot || slot === 'A') this.slotA = null;
    if (!slot || slot === 'B') this.slotB = null;
    if (!this.hasBoth()) this.overlayEnabled = false;
    if (this.activeSlot === slot || !slot) {
      this.activeSlot = this.slotA ? 'A' : this.slotB ? 'B' : null;
    }
  }
}
