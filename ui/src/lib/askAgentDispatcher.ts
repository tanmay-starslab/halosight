import { unitToKpcFactor } from '../api/coreClient';
import { CATALOG_OBJECTS, EMISSION_LINE_MAP } from '../data/catalog';
import { store } from '../state/store';
import type {
  EmissionLineId,
  FieldId,
  ScaleId,
  SpectraViewMode,
  TransferPresetId,
} from '../types';
import type { AskNavigateAction, AskStudioContext } from '../components/AskChatDrawer';
import type { VoInteropTabId } from '../components/VoInteropModal';
import type { SpectraPane } from '../components/SpectraPane';
import type { CameraPreset, Viewport3D } from '../components/Viewport3D';

export interface AskAgentDispatcherHost {
  spectra: SpectraPane;
  viewport: Viewport3D;
  getActiveRightTab: (spectraEl: HTMLElement) => SpectraViewMode;
  setActiveRightTab: (spectraEl: HTMLElement, tab: SpectraViewMode) => void;
  jumpToScale: (scale: ScaleId) => void;
  showToast: (message: string, sub?: string) => void;
  openSpectrumExplainer: () => void;
  openDiskIsmLab: () => void;
  openMultiMessenger: () => void;
  openMorphEnv: () => void;
  openIfuViewer: () => void;
  openShocksCavities: () => void;
  openRadioObservatory: () => void;
  openTimeSeries: () => void;
  openFigureComposer: () => void;
  openLensingPhaseSpace: () => void;
  openVoigtLab: () => void;
  openJwstAlma: () => void;
  openCosmicRays: () => void;
  openMultiSimCompare: () => void;
  openRemoteCompute: () => void;
  openUniversalImporter: () => void;
  openVoInterop: (tab: VoInteropTabId) => void;
  openSettingsModal: () => void;
  openScalingExplorer: (mode: 'atlas' | 'supplementary') => void;
  openMergerHistory: () => void;
  toggleNotebookConsole: (tabHint?: string) => void;
  openStarforgeGmc: () => void;
  openMlPhaseSpace: () => void;
}

export function createAskAgentHandlers(host: AskAgentDispatcherHost): {
  getAskContext: () => AskStudioContext;
  handleAskNavigate: (action: AskNavigateAction) => void;
  handleAskToolCall: (name: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
} {
  const getAskContext = (): AskStudioContext => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const bKpc = Math.max(0, st.ray.impactB * halfBoxPhys * toKpc);
    const activeTab = host.getActiveRightTab(host.spectra.el);
    const topIons = host.spectra
      .getActiveSpectra()
      .filter((s) => Number.isFinite(s.logNTotal) && s.logNTotal > 0)
      .sort((a, b) => b.logNTotal - a.logNTotal)
      .slice(0, 8)
      .map((s) => ({
        name:
          (s.label || s.ionId)
            .replace(/\s+\d+(?:\.\d+)?(?:\s*Å)?$/u, '')
            .replace(/_.*$/, '')
            .trim() || s.ionId,
        logN: s.logNTotal,
      }));

    return {
      scale: st.activeScale,
      galaxyName: obj.name,
      suite: obj.suite,
      redshift: obj.redshift,
      bKpc,
      activeTab,
      topIons,
      sightlineId: store.getSelectedSightlineId(),
      azimuthDeg: st.ray.azimuthDeg,
      inclinationDeg: st.ray.inclinationDeg,
      activeField: st.activeField,
      renderMode: st.renderMode,
      mstar: obj.mstar,
      m200c: obj.m200c,
      r200c: obj.r200c,
      sfr: obj.sfr,
      nSightlines: obj.nRays,
      rUV: st.spectraControls.rUV,
      rEUV: st.spectraControls.rEUV,
      rXray: st.spectraControls.rXray,
      snr: st.spectraControls.snr,
      velWindow: st.spectraControls.velWindow,
    };
  };

  const handleAskNavigate = (action: AskNavigateAction): void => {
    if (action.scale) {
      const upper = action.scale.trim().toUpperCase();
      if (upper === 'ISM' || upper === 'CGM' || upper === 'ICM' || upper === 'IGM') {
        host.jumpToScale(upper);
      }
    }
    if (action.tab) {
      const lower = action.tab.trim().toLowerCase();
      if (lower === 'spectra' || lower === 'analysis' || lower === 'detectability') {
        if (store.get().layoutMode === '3d') {
          store.patch({ layoutMode: 'split' });
        }
        host.setActiveRightTab(host.spectra.el, lower);
      }
    }
    if (action.openExplainer) {
      host.openSpectrumExplainer();
    }
  };

  const handleAskToolCall = async (
    name: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const VALID_3D_FIELDS: ReadonlySet<string> = new Set([
      'nH',
      'T',
      'Z',
      'Pth',
      'K',
      'EM',
      'tcool',
      'Mach',
      'HI',
      'MgII',
      'CIV',
      'OVI',
      'NeVIII',
      'OVII',
      'OVIII',
    ]);
    const VORONOI_MULTIPHYSICS_FIELDS: ReadonlySet<string> = new Set([
      'Bmag',
      'PlasmaBeta',
      'ComptonY',
      'Ksz',
      'H2',
      'SFR',
      'ShockMach',
      'ShockDissipation',
      'RamPressureRatio',
    ]);
    const VALID_TF_PRESETS: ReadonlySet<string> = new Set([
      'ramp',
      'thor',
      'nelson16',
      'iso',
      'clouds',
    ]);

    if (name === 'open_lab') {
      const lab = typeof input.lab === 'string' ? input.lab.trim().toLowerCase() : '';
      const tabHint = typeof input.tab === 'string' ? input.tab.trim().toLowerCase() : undefined;
      switch (lab) {
        case 'disk_ism':
          host.openDiskIsmLab();
          return { ok: true, lab, opened: 'Disk & ISM HI/H2 Lab' };
        case 'multi_messenger':
          host.openMultiMessenger();
          return { ok: true, lab, opened: 'Multi-Messenger X-ray / SZ / FRB Lab' };
        case 'morph_env':
          host.openMorphEnv();
          return { ok: true, lab, opened: 'Optical Morphology & Cosmic Web Lab' };
        case 'ifu':
          host.openIfuViewer();
          return { ok: true, lab, opened: '3D FITS IFU Moment-Map Viewer' };
        case 'shocks_cavities':
          host.openShocksCavities();
          return { ok: true, lab, opened: 'Shocks, AGN Cavities & RPS Lab' };
        case 'radio':
          host.openRadioObservatory();
          return { ok: true, lab, opened: 'Radio / HI 21cm & Synchrotron Observatory' };
        case 'timeseries':
          host.openTimeSeries();
          return { ok: true, lab, opened: 'Time-Series Cosmic Evolution Studio' };
        case 'composer':
          host.openFigureComposer();
          return { ok: true, lab, opened: 'Publication Figure Composer' };
        case 'lensing':
          host.openLensingPhaseSpace();
          return { ok: true, lab, opened: 'Gravitational Lensing & Cluster Phase-Space Lab' };
        case 'voigt_lab':
          host.openVoigtLab();
          return { ok: true, lab, opened: 'Interactive Voigt Lab' };
        case 'jwst_alma':
          host.openJwstAlma();
          return { ok: true, lab, opened: 'JWST & ALMA Nebular / SED Observatory' };
        case 'cosmic_rays':
          host.openCosmicRays();
          return { ok: true, lab, opened: 'Cosmic Ray Transport & Non-Thermal Feedback Studio' };
        case 'multisim_compare':
          host.openMultiSimCompare();
          return { ok: true, lab, opened: 'Multi-Simulation Side-by-Side Comparator' };
        case 'remote_compute':
          host.openRemoteCompute();
          return { ok: true, lab, opened: 'Remote SSH & HPC Cluster Compute' };
        case 'universal_importer':
          host.openUniversalImporter();
          return { ok: true, lab, opened: 'Universal Multi-Code Simulation Importer' };
        case 'vo_interop': {
          const validVoTabs: ReadonlySet<VoInteropTabId> = new Set([
            'votable',
            'samp',
            'session',
            'bibtex',
          ]);
          const voTab: VoInteropTabId =
            tabHint && validVoTabs.has(tabHint as VoInteropTabId)
              ? (tabHint as VoInteropTabId)
              : 'votable';
          host.openVoInterop(voTab);
          return { ok: true, lab, tab: voTab, opened: 'Virtual Observatory Interoperability' };
        }
        case 'settings':
          host.openSettingsModal();
          return { ok: true, lab, opened: 'Studio Settings' };
        case 'scaling_explorer': {
          const mode = tabHint === 'supplementary' ? 'supplementary' : 'atlas';
          host.openScalingExplorer(mode);
          return { ok: true, lab, mode, opened: 'Catalog Scaling Explorer' };
        }
        case 'merger_history':
          host.openMergerHistory();
          return { ok: true, lab, opened: 'Cosmic History & Merger Tree' };
        case 'notebook_console':
        case 'python_console':
        case 'jupyter':
          host.toggleNotebookConsole(tabHint);
          return { ok: true, lab, opened: 'Live Python & Jupyter Console' };
        case 'starforge':
        case 'starforge_gmc':
          host.openStarforgeGmc();
          return { ok: true, lab, opened: 'STARFORGE Sub-pc GMC & Star Formation Lab' };
        case 'ml_phase_space':
          host.openMlPhaseSpace();
          return { ok: true, lab, opened: 'ML Phase-Space & Bayesian Anomaly Studio' };
        default:
          return { ok: false, error: `Unknown studio lab '${lab}'` };
      }
    }

    if (name === 'get_page_state') {
      const ctx = getAskContext();
      return { ok: true, state: ctx };
    }

    if (name === 'set_view') {
      const tab = typeof input.tab === 'string' ? input.tab.trim().toLowerCase() : 'spectra';
      if (tab === '3d') {
        store.patch({ layoutMode: '3d' });
        return { ok: true, tab: '3d', layoutMode: '3d' };
      }
      if (store.get().layoutMode === '3d') {
        store.patch({ layoutMode: 'split' });
      }
      if (tab === 'analysis' || tab === 'detectability' || tab === 'spectra') {
        host.setActiveRightTab(host.spectra.el, tab);
      } else {
        host.setActiveRightTab(host.spectra.el, 'spectra');
      }
      return { ok: true, tab: host.getActiveRightTab(host.spectra.el), layoutMode: store.get().layoutMode };
    }

    if (name === 'show_3d') {
      if (store.get().layoutMode === 'spectra') {
        store.patch({ layoutMode: 'split' });
      }
      const applied: Record<string, unknown> = {};
      if (typeof input.emission_line === 'string') {
        const lineId = input.emission_line.trim() as EmissionLineId;
        if (lineId in EMISSION_LINE_MAP) {
          store.patch({ renderMode: 'emission', activeEmissionLine: lineId });
          applied.emission_line = lineId;
          applied.mode = 'emission';
        } else {
          applied.emission_line_note = `Unknown emission line '${lineId}'`;
        }
      }
      if (typeof input.species === 'string') {
        const sp = input.species.trim();
        if (VALID_3D_FIELDS.has(sp)) {
          store.patch({ activeField: sp as FieldId });
          applied.species = sp;
        } else if (VORONOI_MULTIPHYSICS_FIELDS.has(sp)) {
          applied.species = sp;
          applied.species_scope = 'voronoi-multiphysics';
          applied.species_note =
            `${sp} is supported in local Voronoi 3D snapshots and dedicated multi-messenger/shocks/disk labs; keeping clipmap field ${store.get().activeField}.`;
        } else {
          applied.species_note = `${sp} is not a native 3D volume field; keeping ${store.get().activeField}`;
        }
      }
      if (typeof input.tf === 'string' && VALID_TF_PRESETS.has(input.tf)) {
        store.applyTransferPreset(input.tf as TransferPresetId);
        store.patch({ renderMode: 'volume' });
        applied.tf = input.tf;
        applied.mode = 'volume';
      } else if (input.mode === 'volume') {
        store.patch({ renderMode: 'volume' });
        applied.mode = 'volume';
      } else if (input.mode === 'integral') {
        store.patch({ renderMode: 'absorption' });
        applied.mode = 'absorption';
      } else if (input.mode === 'emission') {
        store.patch({ renderMode: 'emission' });
        applied.mode = 'emission';
      } else if (input.mode === 'slice') {
        store.patch({ renderMode: 'slice' });
        applied.mode = 'slice';
      }
      if (typeof input.preset === 'string') {
        const presetMap: Record<string, CameraPreset> = {
          'face-on': 'face-on',
          'edge-on': 'edge-on',
          sightline: 'iso',
        };
        const mapped = presetMap[input.preset];
        if (mapped) {
          host.viewport.setCameraPreset(mapped);
          applied.preset = input.preset;
        }
      }
      return {
        ok: true,
        ...applied,
        activeField: store.get().activeField,
        renderMode: store.get().renderMode,
        activeEmissionLine: store.get().activeEmissionLine,
      };
    }

    if (name === 'list_galaxies') {
      const all = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
      let rows = all.slice();
      if (typeof input.sim === 'string' && input.sim.trim()) {
        const simLower = input.sim.trim().toLowerCase();
        rows = rows.filter((o) => {
          const suiteLower = o.suite.toLowerCase();
          return (
            suiteLower.includes(simLower) ||
            (simLower === 'fire-2' && suiteLower.includes('fire')) ||
            (simLower === 'tng-cluster' && suiteLower.includes('cluster'))
          );
        });
      }
      if (typeof input.scale === 'string' && input.scale.trim()) {
        const scaleUpper = input.scale.trim().toUpperCase();
        rows = rows.filter((o) => o.scale.toUpperCase() === scaleUpper);
      }
      if (typeof input.central === 'boolean') {
        rows = rows.filter((o) => o.central === input.central);
      }
      if (typeof input.logMstar_min === 'number') {
        rows = rows.filter((o) => typeof o.mstar === 'number' && o.mstar >= (input.logMstar_min as number));
      }
      if (typeof input.logMstar_max === 'number') {
        rows = rows.filter((o) => typeof o.mstar === 'number' && o.mstar <= (input.logMstar_max as number));
      }
      if (typeof input.logM200c_min === 'number') {
        rows = rows.filter((o) => typeof o.m200c === 'number' && o.m200c >= (input.logM200c_min as number));
      }
      if (typeof input.logM200c_max === 'number') {
        rows = rows.filter((o) => typeof o.m200c === 'number' && o.m200c <= (input.logM200c_max as number));
      }
      if (typeof input.sfr_min === 'number') {
        rows = rows.filter((o) => typeof o.sfr === 'number' && o.sfr >= (input.sfr_min as number));
      }
      if (typeof input.sfr_max === 'number') {
        rows = rows.filter((o) => typeof o.sfr === 'number' && o.sfr <= (input.sfr_max as number));
      }
      if (typeof input.query === 'string' && input.query.trim()) {
        const tokens = input.query.trim().toLowerCase().split(/\s+/);
        rows = rows.filter((o) => {
          const hay = `${o.id} ${o.rawId ?? ''} ${o.name} ${o.suite} ${o.scale}`.toLowerCase();
          return tokens.every((tok) => hay.includes(tok));
        });
      }
      const sortKey = typeof input.sort === 'string' ? input.sort : 'Mstar';
      const asc = input.order === 'asc';
      rows.sort((a, b) => {
        if (sortKey === 'id') {
          return asc ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id);
        }
        const av =
          sortKey === 'M200c'
            ? (a.m200c ?? -Infinity)
            : sortKey === 'SFR'
              ? (a.sfr ?? -Infinity)
              : (a.mstar ?? -Infinity);
        const bv =
          sortKey === 'M200c'
            ? (b.m200c ?? -Infinity)
            : sortKey === 'SFR'
              ? (b.sfr ?? -Infinity)
              : (b.mstar ?? -Infinity);
        return asc ? av - bv : bv - av;
      });
      const limit =
        typeof input.limit === 'number' && Number.isFinite(input.limit)
          ? Math.max(1, Math.min(20, Math.trunc(input.limit)))
          : 10;
      return {
        ok: true,
        total_matched: rows.length,
        galaxies: rows.slice(0, limit).map((o) => ({
          id: o.rawId ?? o.id,
          name: o.name,
          scale: o.scale,
          suite: o.suite,
          logMstar: o.mstar ?? null,
          logM200c: o.m200c ?? null,
          R200c_kpc: o.r200c ?? null,
          SFR: o.sfr ?? null,
          n_sightlines: o.nRays ?? null,
        })),
      };
    }

    if (name === 'select_galaxy') {
      const needle = String(input.id ?? '').trim();
      const needleLower = needle.toLowerCase();
      const all = [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
      const found =
        all.find((o) => o.id === needle || o.rawId === needle) ??
        all.find(
          (o) =>
            o.id.toLowerCase() === needleLower ||
            o.rawId?.toLowerCase() === needleLower ||
            o.name.toLowerCase() === needleLower ||
            o.name.toLowerCase().includes(needleLower),
        ) ??
        null;
      if (!found) {
        return { ok: false, error: `Galaxy or object '${needle}' not found in studio catalog` };
      }
      store.selectObject(found);
      host.showToast('Assistant selected target', `${found.name} (${found.suite})`);
      return {
        ok: true,
        galaxy: {
          id: found.rawId ?? found.id,
          name: found.name,
          scale: found.scale,
          suite: found.suite,
          redshift: found.redshift,
          logMstar: found.mstar ?? null,
          logM200c: found.m200c ?? null,
          R200c_kpc: found.r200c ?? null,
          SFR: found.sfr ?? null,
          n_sightlines: found.nRays ?? null,
        },
        sightline: store.getSelectedSightlineId(),
      };
    }

    if (name === 'search_sightlines') {
      const q = (input.query ?? {}) as Record<string, unknown>;
      const ion = typeof q.ion === 'string' ? q.ion.trim() : 'OVI';
      const entries = host.spectra.getActiveAnalysisCatalogEntries();
      if (entries.length === 0) {
        return {
          ok: true,
          ion,
          matches: [],
          note: 'No hosted sightline catalog is loaded for the current object yet.',
        };
      }
      let filtered = entries.map((e) => {
        const logN =
          (typeof e.logN?.[ion] === 'number' && Number.isFinite(e.logN[ion])
            ? e.logN[ion]
            : undefined) ??
          (typeof e.logN_aod?.[ion] === 'number' && Number.isFinite(e.logN_aod[ion])
            ? e.logN_aod[ion]
            : undefined);
        return {
          id: e.id,
          b_kpc: e.b_kpc,
          orientation: e.orientation ?? 'random',
          logN: logN ?? null,
        };
      });
      if (typeof q.logN_min === 'number') {
        filtered = filtered.filter((r) => r.logN !== null && r.logN >= (q.logN_min as number));
      }
      if (typeof q.logN_max === 'number') {
        filtered = filtered.filter((r) => r.logN !== null && r.logN <= (q.logN_max as number));
      }
      if (Array.isArray(q.b_kpc) && q.b_kpc.length === 2) {
        const [bLo, bHi] = q.b_kpc.map(Number);
        filtered = filtered.filter((r) => r.b_kpc >= bLo && r.b_kpc <= bHi);
      }
      if (typeof q.orientation === 'string' && q.orientation.trim()) {
        const ori = q.orientation.trim().toLowerCase();
        filtered = filtered.filter((r) => r.orientation.toLowerCase() === ori);
      }
      const sortMode = typeof q.sort === 'string' ? q.sort : 'score';
      if (sortMode === 'b_kpc') {
        filtered.sort((a, b) => a.b_kpc - b.b_kpc);
      } else {
        filtered.sort((a, b) => (b.logN ?? -Infinity) - (a.logN ?? -Infinity));
      }
      const limit =
        typeof q.limit === 'number' && Number.isFinite(q.limit)
          ? Math.max(1, Math.min(15, Math.trunc(q.limit)))
          : 8;
      return {
        ok: true,
        ion,
        total_matched: filtered.length,
        matches: filtered.slice(0, limit),
      };
    }

    if (name === 'select_sightline') {
      const sid = typeof input.id === 'string' ? input.id.trim() : '';
      if (!sid) return { ok: false, error: 'Missing sightline id' };
      host.spectra.selectHostedSightline({ sid }, { dispatchEvent: true });
      return { ok: true, id: sid, selected: store.getSelectedSightlineId() };
    }

    if (name === 'set_instrument') {
      const patch: Partial<ReturnType<typeof store.get>['spectraControls']> = {};
      if (input.R && typeof input.R === 'object') {
        const rObj = input.R as Record<string, unknown>;
        const firstNum = (v: unknown): number | undefined => {
          if (typeof v === 'number' && Number.isFinite(v)) return v;
          if (Array.isArray(v) && typeof v[0] === 'number' && Number.isFinite(v[0])) return v[0];
          return undefined;
        };
        const uv = firstNum(rObj.uv);
        const euv = firstNum(rObj.euv);
        const xray = firstNum(rObj.xray);
        if (uv !== undefined) patch.rUV = uv;
        if (euv !== undefined) patch.rEUV = euv;
        if (xray !== undefined) patch.rXray = xray;
      }
      if (typeof input.snr === 'number' && Number.isFinite(input.snr)) {
        patch.snr = input.snr;
      } else if (Array.isArray(input.snr) && typeof input.snr[0] === 'number') {
        patch.snr = input.snr[0];
      }
      if (typeof input.vhw === 'number' && Number.isFinite(input.vhw)) {
        patch.velWindow = input.vhw;
      }
      if (typeof input.fit === 'boolean') {
        patch.showVoigtFit = input.fit;
      }
      if (Object.keys(patch).length > 0) {
        store.updateSpectraControls(patch);
      }
      return { ok: true, spectraControls: store.get().spectraControls };
    }

    if (name === 'request_sightline') {
      const st = store.get();
      const obj = st.activeObject;
      const toKpc = unitToKpcFactor(obj.unit);
      const halfBoxKpc = Math.max(1e-3, obj.boxSize * 0.5 * toKpc);
      const bKpc = typeof input.b_kpc === 'number' && Number.isFinite(input.b_kpc) ? input.b_kpc : 50;
      const az =
        typeof input.azimuth_deg === 'number' && Number.isFinite(input.azimuth_deg)
          ? input.azimuth_deg
          : st.ray.azimuthDeg;
      const inc =
        input.orientation === 'face-on' ? 10 : input.orientation === 'edge-on' ? 88 : st.ray.inclinationDeg;
      const impactB = Math.max(0, Math.min(0.95, bKpc / halfBoxKpc));
      store.updateRay({ impactB, azimuthDeg: az, inclinationDeg: inc });
      return {
        ok: true,
        b_kpc: Number((impactB * halfBoxKpc).toFixed(2)),
        azimuth_deg: az,
        inclination_deg: inc,
      };
    }

    return { ok: false, error: `Tool '${name}' is not supported in this HaloSight view.` };
  };

  return { getAskContext, handleAskNavigate, handleAskToolCall };
}
