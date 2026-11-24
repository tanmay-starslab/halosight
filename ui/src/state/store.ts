import { NATIVE_BENCHMARK_GALAXY } from '../data/catalog';
import type { CosmicObject, StudioState, ThemeMode } from '../types';

type Listener = (state: StudioState, changedKeys: Set<keyof StudioState>) => void;

function readInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('cgs-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

export class StudioStore {
  private state: StudioState;
  private listeners = new Set<Listener>();

  constructor() {
    const theme = readInitialTheme();
    document.documentElement.setAttribute('data-theme', theme);

    this.state = {
      engineMode: 'rust-local',
      layoutMode: 'split',
      theme,
      railCollapsed: false,
      activeScale: NATIVE_BENCHMARK_GALAXY.scale,
      activeObject: NATIVE_BENCHMARK_GALAXY,
      renderMode: 'volume',
      activeField: 'OVI',
      activeEmissionLine: 'Ha_6563',
      ray: {
        impactB: 0.28,
        azimuthDeg: 38,
        inclinationDeg: 64,
      },
      spectraControls: {
        rUV: 18000,
        rEUV: 6000,
        rXray: 2500,
        snr: 25,
        velWindow: 600,
        showIntrinsic: true,
        showNoise: true,
        showVoigtFit: true,
        bandFilter: 'ALL',
      },
      zoomCenter: [0, 0, 0],
      zoomHalfExtent: NATIVE_BENCHMARK_GALAXY.boxSize / 2,
      lodLevel: 3,
      telemetry: {
        connected: false,
        cores: navigator.hardwareConcurrency || 16,
        rayLatencyMs: 4.2,
        voxelizeLatencyMs: 14.8,
        memoryMb: 312,
        activeCells: NATIVE_BENCHMARK_GALAXY.cells,
        snapshotLabel: NATIVE_BENCHMARK_GALAXY.name,
        lastError: null,
      },
      paletteOpen: false,
      hdf5ModalOpen: false,
      searchQuery: '',
      nativeSnapshots: [],
    };
  }

  get(): StudioState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  patch(partial: Partial<StudioState>): void {
    const changed = new Set<keyof StudioState>();
    for (const key of Object.keys(partial) as (keyof StudioState)[]) {
      if (this.state[key] !== partial[key]) {
        changed.add(key);
      }
    }
    if (changed.size === 0) return;

    this.state = { ...this.state, ...partial };

    if (changed.has('theme')) {
      document.documentElement.setAttribute('data-theme', this.state.theme);
      try {
        localStorage.setItem('cgs-theme', this.state.theme);
      } catch {
        // ignore
      }
    }

    for (const listener of this.listeners) {
      listener(this.state, changed);
    }
  }

  selectObject(obj: CosmicObject): void {
    this.patch({
      activeScale: obj.scale,
      activeObject: obj,
      zoomCenter: [0, 0, 0],
      zoomHalfExtent: obj.boxSize / 2,
      lodLevel: 3,
      telemetry: {
        ...this.state.telemetry,
        activeCells: obj.cells,
        snapshotLabel: obj.name,
      },
    });
  }

  updateRay(partial: Partial<StudioState['ray']>): void {
    this.patch({
      ray: { ...this.state.ray, ...partial },
    });
  }

  updateSpectraControls(partial: Partial<StudioState['spectraControls']>): void {
    this.patch({
      spectraControls: { ...this.state.spectraControls, ...partial },
    });
  }

  updateTelemetry(partial: Partial<StudioState['telemetry']>): void {
    this.patch({
      telemetry: { ...this.state.telemetry, ...partial },
    });
  }
}

export const store = new StudioStore();
