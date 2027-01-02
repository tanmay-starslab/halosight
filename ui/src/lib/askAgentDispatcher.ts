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
import { drawnCosLsf } from './mapSpectraRules';
import { workspaceRouter, type WorkspaceId } from '../state/workspaceRouter';
import type { AskNavigateAction, AskStudioContext, AskUndoSnapshot } from '../components/AskChatDrawer';
import type { VoInteropTabId } from '../components/VoInteropModal';
import type { SpectraPane } from '../components/SpectraPane';
import type { CameraPreset, Viewport3D } from '../components/Viewport3D';

/**
 * Which arguments of each server tool (CHAT_TOOLS_JSON in crates/cgs-server/src/chat.rs) this view
 * applies. The same schema also serves the hosted portals, so it advertises arguments HaloSight
 * cannot honour. `ignored` arguments are accepted and reported back as not applied; `unsupported`
 * arguments narrow results, so the call fails rather than return unfiltered data as if filtered.
 * Any other key in the input is reported as ignored too.
 */
export interface AskToolArgSpec {
  applied: readonly string[];
  ignored?: readonly string[];
  unsupported?: Readonly<Record<string, string>>;
}

const NEEDS_COMPONENT_FITS =
  'needs per-component Voigt fits (velocity and b per component), which the sightline catalog in this view does not carry';
const NOT_IN_CATALOG = 'is not recorded in the HaloSight object catalog';

export const ASK_TOOL_ARGS: Readonly<Record<string, AskToolArgSpec>> = {
  set_instrument: { applied: ['R', 'snr', 'vhw', 'fit'], ignored: ['layout', 'ions', 'vc'] },
  select_sightline: { applied: ['id'] },
  search_sightlines: { applied: ['query'] },
  'search_sightlines.query': {
    applied: ['ion', 'n_min', 'n_max', 'logN_min', 'logN_max', 'b_kpc', 'orientation', 'sort', 'limit'],
    unsupported: { sep_kms: NEEDS_COMPONENT_FITS, b_min: NEEDS_COMPONENT_FITS, b_max: NEEDS_COMPONENT_FITS },
  },
  request_sightline: { applied: ['orientation', 'b_kpc', 'azimuth_deg'], ignored: ['seed'] },
  show_3d: { applied: ['species', 'emission_line', 'preset', 'mode', 'tf'] },
  get_page_state: { applied: [] },
  list_galaxies: {
    applied: [
      'sim', 'scale', 'sort', 'order', 'central', 'logMstar_min', 'logMstar_max',
      'logM200c_min', 'logM200c_max', 'sfr_min', 'sfr_max', 'query', 'limit',
    ],
    unsupported: { gas_poor: NOT_IN_CATALOG, spectra: NOT_IN_CATALOG },
  },
  select_galaxy: { applied: ['id'] },
  set_view: { applied: ['tab'] },
  open_lab: { applied: ['lab', 'tab'] },
};

/** Server tools this view has no handler for; they return ok:false with this reason. */
export const ASK_UNSUPPORTED_TOOLS: Readonly<Record<string, string>> = {
  request_custom_ray: 'Custom point-to-point rays are not available in HaloSight chat; use request_sightline.',
};

/** Keys of `input` the spec does not apply (ignored), and narrowing keys it cannot apply (unsupported). */
export function auditToolArgs(
  input: Record<string, unknown>,
  spec: AskToolArgSpec,
): { ignored: string[]; unsupported: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ignored: [], unsupported: [] };
  }
  const ignored: string[] = [];
  const unsupported: string[] = [];
  for (const key of Object.keys(input)) {
    // null means "not set" (no filter), so it must not fail the call as an unsupported filter.
    if (input[key] == null || spec.applied.includes(key)) continue;
    if (spec.unsupported && Object.hasOwn(spec.unsupported, key)) unsupported.push(key);
    else ignored.push(key);
  }
  return { ignored, unsupported };
}

/** Schema ranges of set_instrument (chat.rs); the store applies its own, possibly tighter, bounds after. */
const INSTRUMENT_BOUNDS = {
  rUV: [5000, 150000],
  rEUV: [5000, 150000],
  rXray: [100, 5000],
  snr: [2, 100],
  velWindow: [10, 1500],
} as const;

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
  activateWorkspace: (ws: WorkspaceId) => void;
  openScalingExplorer: (mode: 'atlas' | 'supplementary') => void;
  openMergerHistory: () => void;
  toggleNotebookConsole: (tabHint?: string) => void;
  openStarforgeGmc: () => void;
  openMlPhaseSpace: () => void;
}

function compareNullableFinite(a: unknown, b: unknown, asc: boolean): number {
  const aFin = typeof a === 'number' && Number.isFinite(a);
  const bFin = typeof b === 'number' && Number.isFinite(b);
  if (!aFin && !bFin) return 0;
  if (!aFin) return 1;
  if (!bFin) return -1;
  if (a === b) return 0;
  return asc ? (a < b ? -1 : 1) : a > b ? -1 : 1;
}

function dedupeCatalogEntries<T extends { id?: unknown }>(items: readonly T[]): T[] {
  const seenIds = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (rawId) {
      if (seenIds.has(rawId)) continue;
      seenIds.add(rawId);
    }
    out.push(item);
  }
  return out;
}

export function createAskAgentHandlers(host: AskAgentDispatcherHost): {
  getAskContext: () => AskStudioContext;
  handleAskNavigate: (action: AskNavigateAction) => void;
  handleAskToolCall: (name: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  snapshotAskState: () => AskUndoSnapshot;
} {
  const getAskContext = (): AskStudioContext => {
    const st = store.get();
    const obj = st.activeObject;
    const toKpc = unitToKpcFactor(obj.unit);
    const halfBoxPhys = obj.boxSize * 0.5;
    const rawBKpc = st.ray.impactB * halfBoxPhys * toKpc;
    const bKpc = Number.isFinite(rawBKpc) ? Math.max(0, rawBKpc) : 0;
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
      uvLsf: drawnCosLsf(host.spectra.getActiveSpectra()),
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
        // The tabs live in Spectra and in the split 3D View; from anywhere else, go to Spectra.
        const ws = workspaceRouter.getActive();
        if (ws !== 'cgm' && ws !== 'spectra') {
          host.activateWorkspace('spectra');
        } else if (ws === 'cgm' && store.get().layoutMode === '3d') {
          store.patch({ layoutMode: 'split' });
        }
        host.setActiveRightTab(host.spectra.el, lower);
      }
    }
    if (action.openExplainer) {
      host.openSpectrumExplainer();
    }
  };

  const runAskTool = async (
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
          return { ok: true, lab, opened: 'Time-Series Cosmic Evolution' };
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
          return { ok: true, lab, opened: 'Cosmic Ray Transport & Non-Thermal Feedback' };
        case 'multisim_compare':
          host.openMultiSimCompare();
          return { ok: true, lab, opened: 'Multi-Simulation Side-by-Side Comparator' };
        case 'remote_compute':
          host.openRemoteCompute();
          return { ok: true, lab, opened: 'Remote SSH & HPC Cluster Compute' };
        case 'universal_importer':
          host.openUniversalImporter();
          return { ok: true, lab, opened: 'Import Simulation from Other Codes' };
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
          return { ok: true, lab, opened: 'ML Phase-Space & Bayesian Anomaly' };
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
        if (Object.hasOwn(EMISSION_LINE_MAP, lineId)) {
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
        const mapped = Object.hasOwn(presetMap, input.preset) ? presetMap[input.preset] : undefined;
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
      const all = dedupeCatalogEntries([...store.get().nativeSnapshots, ...CATALOG_OBJECTS]);
      let rows = all.slice();
      if (typeof input.sim === 'string' && input.sim.trim()) {
        const simLower = input.sim.trim().toLowerCase();
        rows = rows.filter((o) => {
          const suiteLower = typeof o.suite === 'string' ? o.suite.toLowerCase() : '';
          return (
            suiteLower.includes(simLower) ||
            (simLower === 'fire-2' && suiteLower.includes('fire')) ||
            (simLower === 'tng-cluster' && suiteLower.includes('cluster'))
          );
        });
      }
      if (typeof input.scale === 'string' && input.scale.trim()) {
        const scaleUpper = input.scale.trim().toUpperCase();
        rows = rows.filter((o) => typeof o.scale === 'string' && o.scale.toUpperCase() === scaleUpper);
      }
      if (typeof input.central === 'boolean') {
        rows = rows.filter((o) => o.central === input.central);
      }
      for (const [key, getter] of [
        ['logMstar_min', (o: (typeof all)[number]) => o.mstar],
        ['logMstar_max', (o: (typeof all)[number]) => o.mstar],
        ['logM200c_min', (o: (typeof all)[number]) => o.m200c],
        ['logM200c_max', (o: (typeof all)[number]) => o.m200c],
        ['sfr_min', (o: (typeof all)[number]) => o.sfr],
        ['sfr_max', (o: (typeof all)[number]) => o.sfr],
      ] as const) {
        const raw = input[key];
        if (typeof raw !== 'number') continue;
        if (!Number.isFinite(raw)) {
          return { ok: false, error: `Invalid non-finite numeric filter '${key}'` };
        }
        const isMin = key.endsWith('_min');
        rows = rows.filter((o) => {
          const val = getter(o);
          return typeof val === 'number' && Number.isFinite(val) && (isMin ? val >= raw : val <= raw);
        });
      }
      if (typeof input.query === 'string' && input.query.trim()) {
        const tokens = input.query.trim().slice(0, 200).toLowerCase().split(/\s+/).slice(0, 16);
        rows = rows.filter((o) => {
          const hay = [
            typeof o.id === 'string' ? o.id : '',
            typeof o.rawId === 'string' ? o.rawId : '',
            typeof o.name === 'string' ? o.name : '',
            typeof o.suite === 'string' ? o.suite : '',
            typeof o.scale === 'string' ? o.scale : '',
          ]
            .join(' ')
            .toLowerCase();
          return tokens.every((tok) => hay.includes(tok));
        });
      }
      const sortKey = typeof input.sort === 'string' ? input.sort : 'Mstar';
      const asc = input.order === 'asc';
      rows.sort((a, b) => {
        if (sortKey === 'id') {
          const aid = typeof a.id === 'string' ? a.id : '';
          const bid = typeof b.id === 'string' ? b.id : '';
          return asc ? aid.localeCompare(bid) : bid.localeCompare(aid);
        }
        const av = sortKey === 'M200c' ? a.m200c : sortKey === 'SFR' ? a.sfr : a.mstar;
        const bv = sortKey === 'M200c' ? b.m200c : sortKey === 'SFR' ? b.sfr : b.mstar;
        return compareNullableFinite(av, bv, asc);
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
      if (!needle) return { ok: false, error: 'Missing galaxy id' };
      const needleLower = needle.toLowerCase();
      const all = dedupeCatalogEntries([...store.get().nativeSnapshots, ...CATALOG_OBJECTS]);
      let found =
        all.find((o) => o.id === needle || o.rawId === needle) ??
        all.find(
          (o) =>
            (typeof o.id === 'string' && o.id.toLowerCase() === needleLower) ||
            (typeof o.rawId === 'string' && o.rawId.toLowerCase() === needleLower) ||
            (typeof o.name === 'string' && o.name.toLowerCase() === needleLower),
        ) ??
        null;
      if (!found) {
        const partial = all.filter(
          (o) => typeof o.name === 'string' && o.name.toLowerCase().includes(needleLower),
        );
        if (partial.length > 1) {
          return {
            ok: false,
            error: `'${needle}' matches ${partial.length} objects; give the exact id`,
            candidates: partial.slice(0, 5).map((o) => ({ id: o.rawId ?? o.id, name: o.name })),
          };
        }
        found = partial[0] ?? null;
      }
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
      if (input.query != null && (typeof input.query !== 'object' || Array.isArray(input.query))) {
        return { ok: false, error: 'search_sightlines query must be an object' };
      }
      const q = (input.query ?? {}) as Record<string, unknown>;
      const ion = typeof q.ion === 'string' && q.ion.trim() ? q.ion.trim() : 'OVI';
      const entries = host.spectra.getActiveAnalysisCatalogEntries();
      if (entries.length === 0) {
        return {
          ok: true,
          ion,
          matches: [],
          note: 'No hosted sightline catalog is loaded for the current object yet.',
        };
      }
      for (const key of ['n_min', 'n_max', 'logN_min', 'logN_max'] as const) {
        if (typeof q[key] === 'number' && !Number.isFinite(q[key])) {
          return { ok: false, ion, error: `Invalid non-finite numeric filter 'query.${key}'` };
        }
      }
      let bRange: [number, number] | null = null;
      if (q.b_kpc != null) {
        if (!Array.isArray(q.b_kpc) || q.b_kpc.length !== 2) {
          return { ok: false, ion, error: 'query.b_kpc must be a [min, max] pair' };
        }
        const bLo = q.b_kpc[0];
        const bHi = q.b_kpc[1];
        if (
          typeof bLo !== 'number' ||
          typeof bHi !== 'number' ||
          !Number.isFinite(bLo) ||
          !Number.isFinite(bHi) ||
          bLo > bHi
        ) {
          return { ok: false, ion, error: 'query.b_kpc must contain finite numbers with min <= max' };
        }
        bRange = [bLo, bHi];
      }
      const ownVal = <T>(obj: Record<string, T> | undefined, key: string): T | undefined =>
        obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
      let filtered = entries
        .filter((e): e is (typeof entries)[number] => Boolean(e) && typeof e === 'object')
        .map((e) => {
          const logNVal = ownVal(e.logN, ion);
          const logNAodVal = ownVal(e.logN_aod, ion);
          const logN =
            (typeof logNVal === 'number' && Number.isFinite(logNVal) ? logNVal : undefined) ??
            (typeof logNAodVal === 'number' && Number.isFinite(logNAodVal) ? logNAodVal : undefined);
          const ionEntry = ownVal(e.ions, ion);
          const nRaw =
            (ionEntry && typeof ionEntry === 'object' ? ionEntry.n_comp : undefined) ??
            ownVal(e.n_fit, ion);
          return {
            id: e.id,
            b_kpc: e.b_kpc,
            orientation: typeof e.orientation === 'string' && e.orientation.trim() ? e.orientation : 'random',
            logN: logN ?? null,
            n_comp: typeof nRaw === 'number' && Number.isFinite(nRaw) ? nRaw : null,
          };
        });
      const notes: string[] = [];
      if (typeof q.logN_min === 'number' || typeof q.logN_max === 'number') {
        notes.push('logN filters apply to the total column of the ion on each sightline, not to single components.');
      }
      const wantsN = typeof q.n_min === 'number' || typeof q.n_max === 'number' || q.sort === 'n';
      if (wantsN) {
        if (!filtered.some((r) => r.n_comp !== null)) {
          return {
            ok: false,
            ion,
            error: `Component counts for ${ion} are not in this sightline catalog, so n_min, n_max and sort 'n' cannot be applied.`,
          };
        }
        notes.push('n_comp counts all fitted components of the ion; sightlines without a fit are excluded.');
        filtered = filtered.filter((r) => r.n_comp !== null);
      }
      if (typeof q.n_min === 'number') {
        const nMin = q.n_min;
        filtered = filtered.filter((r) => (r.n_comp as number) >= nMin);
      }
      if (typeof q.n_max === 'number') {
        const nMax = q.n_max;
        filtered = filtered.filter((r) => (r.n_comp as number) <= nMax);
      }
      if (typeof q.logN_min === 'number') {
        filtered = filtered.filter((r) => r.logN !== null && r.logN >= (q.logN_min as number));
      }
      if (typeof q.logN_max === 'number') {
        filtered = filtered.filter((r) => r.logN !== null && r.logN <= (q.logN_max as number));
      }
      if (bRange) {
        const [bLo, bHi] = bRange;
        filtered = filtered.filter(
          (r) => typeof r.b_kpc === 'number' && Number.isFinite(r.b_kpc) && r.b_kpc >= bLo && r.b_kpc <= bHi,
        );
      }
      if (typeof q.orientation === 'string' && q.orientation.trim()) {
        const ori = q.orientation.trim().toLowerCase();
        filtered = filtered.filter((r) => r.orientation.toLowerCase() === ori);
      }
      const sortMode = typeof q.sort === 'string' ? q.sort : 'score';
      let sortApplied: string;
      if (sortMode === 'b_kpc') {
        filtered.sort((a, b) => compareNullableFinite(a.b_kpc, b.b_kpc, true));
        sortApplied = 'b_kpc ascending';
      } else if (sortMode === 'n') {
        filtered.sort(
          (a, b) =>
            compareNullableFinite(a.n_comp, b.n_comp, false) ||
            compareNullableFinite(a.logN, b.logN, false),
        );
        sortApplied = 'n_comp descending';
      } else {
        filtered.sort((a, b) => compareNullableFinite(a.logN, b.logN, false));
        sortApplied = 'logN descending';
      }
      const requested = typeof q.limit === 'number' && Number.isFinite(q.limit) ? Math.trunc(q.limit) : 8;
      const limit = Math.max(1, Math.min(15, requested));
      return {
        ok: true,
        ion,
        total_matched: filtered.length,
        sort_applied: sortApplied,
        ...(limit !== requested ? { limit_applied: limit } : {}),
        ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
        matches: filtered.slice(0, limit),
      };
    }

    if (name === 'select_sightline') {
      const sid = typeof input.id === 'string' ? input.id.trim() : '';
      if (!sid) return { ok: false, error: 'Missing sightline id' };
      if (!host.spectra.hasHostedSightline(sid)) {
        return { ok: false, error: `Sightline '${sid}' is not in the open object's sightline catalog` };
      }
      host.spectra.selectHostedSightline({ sid }, { dispatchEvent: true });
      const selected = store.getSelectedSightlineId();
      return selected === sid
        ? { ok: true, id: sid, selected }
        : { ok: false, id: sid, selected, error: `Sightline '${sid}' could not be opened` };
    }

    if (name === 'set_instrument') {
      type BoundedField = keyof typeof INSTRUMENT_BOUNDS;
      const patch: Partial<ReturnType<typeof store.get>['spectraControls']> = {};
      const requested: Partial<Record<BoundedField, number>> = {};
      const ignored: string[] = [];
      // One value, or the first of a two-case pair (two-case layouts exist only in the portals).
      const take = (v: unknown, path: string): number | undefined => {
        if (Array.isArray(v) && v.length > 1) ignored.push(`${path}[1]`);
        const first: unknown = Array.isArray(v) ? v[0] : v;
        if (typeof first === 'number' && Number.isFinite(first)) return first;
        if (v !== undefined) ignored.push(path);
        return undefined;
      };
      const setBounded = (field: BoundedField, v: number | undefined): void => {
        if (v === undefined) return;
        const [lo, hi] = INSTRUMENT_BOUNDS[field];
        requested[field] = v;
        patch[field] = Math.min(hi, Math.max(lo, v));
      };
      if (input.R && typeof input.R === 'object' && !Array.isArray(input.R)) {
        const rObj = input.R as Record<string, unknown>;
        setBounded('rUV', take(rObj.uv, 'R.uv'));
        setBounded('rEUV', take(rObj.euv, 'R.euv'));
        setBounded('rXray', take(rObj.xray, 'R.xray'));
        for (const k of Object.keys(rObj)) if (!['uv', 'euv', 'xray'].includes(k)) ignored.push(`R.${k}`);
      } else if (input.R != null) {
        ignored.push('R');
      }
      setBounded('snr', take(input.snr, 'snr'));
      setBounded('velWindow', take(input.vhw, 'vhw'));
      if (typeof input.fit === 'boolean') {
        patch.showVoigtFit = input.fit;
      } else if (input.fit != null) {
        ignored.push('fit');
      }
      if (Object.keys(patch).length === 0) {
        if (Object.keys(input).length === 0) return { ok: true, spectraControls: store.get().spectraControls };
        return {
          ok: false,
          error: 'None of the given instrument settings can be applied in this view',
          spectraControls: store.get().spectraControls,
          ...(ignored.length > 0 ? { ignored } : {}),
        };
      }
      store.updateSpectraControls(patch);
      const applied = store.get().spectraControls;
      // Report every value that differs from the request (schema range, store bounds or rounding).
      const clamped: Record<string, [number, number]> = {};
      for (const [field, v] of Object.entries(requested) as Array<[BoundedField, number]>) {
        if (applied[field] !== v) clamped[field] = [v, applied[field]];
      }
      return {
        ok: true,
        spectraControls: applied,
        ...(Object.keys(clamped).length > 0 ? { clamped } : {}),
        ...(ignored.length > 0 ? { ignored } : {}),
      };
    }

    if (name === 'request_sightline') {
      const st = store.get();
      const obj = st.activeObject;
      const toKpc = unitToKpcFactor(obj.unit);
      const rawHalfBox = obj.boxSize * 0.5 * toKpc;
      const halfBoxKpc = Number.isFinite(rawHalfBox) ? Math.max(1e-3, rawHalfBox) : 100;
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
        // Random orientations need the seeded generator of the portals; the inclination is kept.
        ...(input.orientation === 'random' ? { ignored: ['orientation=random'] } : {}),
      };
    }

    return { ok: false, error: `Tool '${name}' is not supported in this HaloSight view.` };
  };

  const handleAskToolCall = async (
    name: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (input != null && (typeof input !== 'object' || Array.isArray(input))) {
      return { ok: false, error: 'Tool input must be an object' };
    }
    const safeInput = input ?? {};
    if (Object.hasOwn(ASK_UNSUPPORTED_TOOLS, name)) {
      return { ok: false, error: ASK_UNSUPPORTED_TOOLS[name] };
    }
    const spec = Object.hasOwn(ASK_TOOL_ARGS, name) ? ASK_TOOL_ARGS[name] : undefined;
    const audit = spec ? auditToolArgs(safeInput, spec) : { ignored: [], unsupported: [] };
    const query = safeInput.query;
    const querySpecKey = `${name}.query`;
    const querySpec = Object.hasOwn(ASK_TOOL_ARGS, querySpecKey) ? ASK_TOOL_ARGS[querySpecKey] : undefined;
    if (querySpec && query && typeof query === 'object' && !Array.isArray(query)) {
      const q = auditToolArgs(query as Record<string, unknown>, querySpec);
      audit.ignored.push(...q.ignored.map((k) => `query.${k}`));
      audit.unsupported.push(...q.unsupported.map((k) => `query.${k}`));
    }
    if (audit.unsupported.length > 0) {
      const reasons = audit.unsupported.map((key) => {
        const leaf = key.replace(/^query\./, '');
        const why = (querySpec?.unsupported?.[leaf] ?? spec?.unsupported?.[leaf]) || 'cannot be applied';
        return `${key} ${why}`;
      });
      return {
        ok: false,
        error: `Not applied, so no results are returned: ${reasons.join('; ')}.`,
        unsupported: audit.unsupported,
      };
    }
    const result = await runAskTool(name, safeInput);
    const branchIgnored = Array.isArray(result.ignored) ? (result.ignored as string[]) : [];
    const ignored = [...audit.ignored, ...branchIgnored];
    if (ignored.length === 0) return result;
    return {
      ...result,
      ignored,
      note: [result.note, `Not applied in this view: ${ignored.join(', ')}.`].filter(Boolean).join(' '),
    };
  };

  /**
   * Captures every store slice the tools above write, for the chat's one-step Undo.
   * Camera presets and opened labs or panels are not captured and stay as they are.
   */
  const snapshotAskState = (): AskUndoSnapshot => {
    const capture = () => {
      const st = store.get();
      return {
        objectId: st.activeObject.id,
        sid: store.getSelectedSightlineId(),
        custom: store.isCustomRayActive(),
        matchNearest: store.shouldMatchNearestSightline(),
        ray: { ...st.ray },
        spectraControls: { ...st.spectraControls },
        transfer: { ...st.transfer },
        layoutMode: st.layoutMode,
        renderMode: st.renderMode,
        activeField: st.activeField,
        activeEmissionLine: st.activeEmissionLine,
        // selectObject resets these on an object switch, so they must come back too.
        suiteFilter: st.suiteFilter,
        searchQuery: st.searchQuery,
        zoomCenter: st.zoomCenter,
        zoomHalfExtent: st.zoomHalfExtent,
        lodLevel: st.lodLevel,
        rightTab: host.getActiveRightTab(host.spectra.el),
      };
    };
    const prev = capture();
    const prevObject = store.get().activeObject;
    const key = JSON.stringify(prev);
    return {
      changed: () => JSON.stringify(capture()) !== key,
      restore: () => {
        // Object first: selectObject resets the sightline flags and clamps the ray and velocity window.
        const objectChanged = store.get().activeObject.id !== prev.objectId;
        if (objectChanged) store.selectObject(prevObject);
        const rest = (): void => {
          if (prev.custom) {
            store.updateRay({ ...prev.ray, custom: true });
          } else {
            // The pane's hosted catalog still belongs to the other object right after a switch; use the store alone then.
            if (!objectChanged && prev.sid && prev.sid !== store.getSelectedSightlineId()) {
              host.spectra.selectHostedSightline({ sid: prev.sid }, { dispatchEvent: true });
            }
            store.selectSightline(prev.sid, prev.ray, { matchNearest: prev.matchNearest });
          }
          store.updateSpectraControls(prev.spectraControls);
          store.patch({
            transfer: prev.transfer,
            layoutMode: prev.layoutMode,
            renderMode: prev.renderMode,
            activeField: prev.activeField,
            activeEmissionLine: prev.activeEmissionLine,
            suiteFilter: prev.suiteFilter,
            searchQuery: prev.searchQuery,
            zoomCenter: prev.zoomCenter,
            zoomHalfExtent: prev.zoomHalfExtent,
            lodLevel: prev.lodLevel,
          });
          if (host.getActiveRightTab(host.spectra.el) !== prev.rightTab) {
            host.setActiveRightTab(host.spectra.el, prev.rightTab);
          }
        };
        if (store.get().activeObject.id === prev.objectId) rest();
        // A local file is loading again; the rest belongs to it, not to what is still on screen.
        else void store.objectReady().then(() => {
          if (store.get().activeObject.id === prev.objectId) rest();
        });
      },
    };
  };

  return { getAskContext, handleAskNavigate, handleAskToolCall, snapshotAskState };
}
