import { SCALE_PHYSICS } from '../api/client';
import { NATIVE_BENCHMARK_GALAXY, TRANSFER_PRESETS } from '../data/catalog';
import type {
  CosmicObject,
  HelpTabId,
  LayerState,
  StudioState,
  ThemeMode,
  TransferPresetId,
  TransferState,
} from '../types';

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
      engineMode: 'hf-cloud',
      layoutMode: 'split',
      theme,
      railCollapsed: false,
      activeScale: NATIVE_BENCHMARK_GALAXY.scale,
      activeObject: NATIVE_BENCHMARK_GALAXY,
      renderMode: 'volume',
      activeField: 'OVI',
      activeEmissionLine: 'Ha_6563',
      layers: {
        gas: true,
        stars: true,
        starMix: 0.85,
        starMu0: 21.5,
        dust: true,
        dustLaw: 'skirt',
        dustOpacity: 0.72,
        virialShell: true,
        sightline: true,
        boundingBox: true,
      },
      transfer: {
        preset: 'ramp',
        densityGain: 1.55,
        floor: 0.04,
        gamma: 1.0,
        shade: 0.0,
        gmax: 0.5,
        colormap: 'inferno',
        sliceEnabled: false,
        slicePos: 0.0,
      },
      autoOrbit: false,
      handsFree: false,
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
      helpModalOpen: false,
      helpTab: 'quickstart',
      updateModalOpen: false,
      searchQuery: '',
      suiteFilter: 'ALL',
      sortBy: 'default',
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
      document.documentElement.classList.add('theme-switching');
      document.documentElement.setAttribute('data-theme', this.state.theme);
      void document.documentElement.offsetWidth;
      requestAnimationFrame(() => document.documentElement.classList.remove('theme-switching'));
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
    const scaleChanged = obj.scale !== this.state.activeScale;
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    const scaleCfg = SCALE_PHYSICS[obj.scale];
    const nextRay = scaleChanged
      ? { ...this.state.ray, impactB: scaleCfg.defaultImpactB }
      : { ...this.state.ray, impactB: Math.max(0, Math.min(0.92, this.state.ray.impactB)) };
    const nextSpectraControls = scaleChanged
      ? { ...this.state.spectraControls, velWindow: scaleCfg.defaultVelWindow }
      : {
          ...this.state.spectraControls,
          velWindow: Math.max(
            scaleCfg.minVelWindow,
            Math.min(scaleCfg.maxVelWindow, this.state.spectraControls.velWindow),
          ),
        };
    this.patch({
      engineMode: isLocal ? 'rust-local' : 'hf-cloud',
      activeScale: obj.scale,
      activeObject: obj,
      suiteFilter: scaleChanged ? 'ALL' : this.state.suiteFilter,
      ray: nextRay,
      spectraControls: nextSpectraControls,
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

  updateLayers(partial: Partial<LayerState>): void {
    this.patch({
      layers: { ...this.state.layers, ...partial },
    });
  }

  updateTransfer(partial: Partial<TransferState>): void {
    this.patch({
      transfer: { ...this.state.transfer, ...partial },
    });
  }

  applyTransferPreset(preset: TransferPresetId): void {
    const cfg = TRANSFER_PRESETS[preset];
    const nextTransfer: TransferState = {
      ...this.state.transfer,
      preset,
      densityGain: cfg.densityGain,
      floor: cfg.floor,
      gamma: cfg.gamma,
      shade: cfg.shade,
      gmax: cfg.gmax,
    };
    if (cfg.forceField && this.state.activeField !== cfg.forceField && this.state.renderMode !== 'emission') {
      this.patch({
        activeField: cfg.forceField,
        renderMode: 'volume',
        transfer: nextTransfer,
      });
    } else {
      this.patch({ transfer: nextTransfer });
    }
  }

  openHelp(tab: HelpTabId = 'quickstart'): void {
    this.patch({
      helpModalOpen: true,
      helpTab: tab,
      paletteOpen: false,
      hdf5ModalOpen: false,
      updateModalOpen: false,
    });
  }

  openUpdateModal(): void {
    this.patch({
      updateModalOpen: true,
      helpModalOpen: false,
      paletteOpen: false,
      hdf5ModalOpen: false,
    });
  }

  closeAllModals(): void {
    this.patch({
      paletteOpen: false,
      hdf5ModalOpen: false,
      helpModalOpen: false,
      updateModalOpen: false,
    });
  }

  updateRay(partial: Partial<StudioState['ray']>): void {
    const merged = { ...this.state.ray, ...partial };
    this.patch({
      ray: {
        impactB: Math.max(0, Math.min(0.92, Number.isFinite(merged.impactB) ? merged.impactB : 0.28)),
        azimuthDeg: ((Number.isFinite(merged.azimuthDeg) ? merged.azimuthDeg : 0) % 360 + 360) % 360,
        inclinationDeg: Math.max(5, Math.min(175, Number.isFinite(merged.inclinationDeg) ? merged.inclinationDeg : 64)),
      },
    });
  }

  updateSpectraControls(partial: Partial<StudioState['spectraControls']>): void {
    const merged = { ...this.state.spectraControls, ...partial };
    const scaleCfg = SCALE_PHYSICS[this.state.activeScale];
    this.patch({
      spectraControls: {
        ...merged,
        rUV: Math.max(300, Math.min(150000, merged.rUV)),
        rEUV: Math.max(300, Math.min(150000, merged.rEUV)),
        rXray: Math.max(300, Math.min(150000, merged.rXray)),
        snr: Math.max(2, Math.min(100, Math.round(merged.snr))),
        velWindow: Math.max(scaleCfg.minVelWindow, Math.min(scaleCfg.maxVelWindow, merged.velWindow)),
      },
    });
  }

  updateTelemetry(partial: Partial<StudioState['telemetry']>): void {
    this.patch({
      telemetry: { ...this.state.telemetry, ...partial },
    });
  }
}

export const store = new StudioStore();
