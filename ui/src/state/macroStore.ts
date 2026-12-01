/**
 * Wave 46A — Reactive ParaView-Style Python Pipeline Macro Recording Store.
 *
 * Tracks interactive HaloSight observatory operations into a deterministic
 * `MacroPipeline` AST (`schema_version: "1.0"`) compatible with the pure-Rust
 * Python (`.py`), Jupyter Notebook (`.ipynb`, nbformat 4.5), and Batch Sweep compilers.
 */

import { API_BASE } from '../api/client';
import { APP_VERSION } from '../data/catalog';

export type MacroParamKind = 'string' | 'integer' | 'float' | 'boolean';

export interface MacroParam {
  name: string;
  label: string;
  kind: MacroParamKind;
  value: string | number | boolean;
  unit?: string | null;
  description: string;
}

export type MacroStepKind =
  | {
      type: 'load_snapshot';
      path?: string | null;
      object_id?: string | null;
      scale?: string | null;
      suite?: string | null;
      max_cells?: number | null;
      redshift?: number | null;
    }
  | {
      type: 'fetch_tng_subhalo';
      sim: string;
      snapshot: number;
      subhalo_id: number;
      cutout_fields?: string[] | null;
    }
  | {
      type: 'set_camera';
      preset?: string | null;
      projection?: string | null;
      azimuth_deg?: number | null;
      elevation_deg?: number | null;
      distance_kpc?: number | null;
      fov_deg?: number | null;
    }
  | {
      type: 'set_rendering';
      render_mode: string;
      field: string;
      colormap?: string | null;
      density_gain?: number | null;
      gamma?: number | null;
      cloudy_model?: string | null;
      emission_line?: string | null;
    }
  | {
      type: 'cast_sightline';
      object_id?: string | null;
      impact_kpc: number;
      azimuth_deg: number;
      inclination_deg: number;
      ion: string;
      resolving_power: number;
      snr: number;
      redshift?: number | null;
      cloudy_model?: string | null;
      lsf?: 'cos_g130m_lp4' | 'cos_g160m_lp4' | null;
    }
  | {
      type: 'fit_voigt_multiplet';
      ion: string;
      components: number;
      v_min_kms: number;
      v_max_kms: number;
      resolving_power: number;
      snr: number;
      tied_kinematics: boolean;
    }
  | {
      type: 'compute_radial_profiles';
      object_id?: string | null;
      n_bins: number;
      r_min_kpc?: number | null;
      r_max_kpc?: number | null;
      sector?: string | null;
    }
  | {
      type: 'compute_galaxy_props';
      object_id?: string | null;
      h2_model?: string | null;
      compute_ks: boolean;
    }
  | {
      type: 'run_bayesian_absorber';
      ion: string;
      log_n_prior: [number, number];
      log_t_prior: [number, number];
      n_walkers: number;
      n_steps: number;
      cloudy_model?: string | null;
    }
  | {
      type: 'run_outflow_analysis';
      object_id?: string | null;
      r_shell_kpc: number;
      v_cut_kms: number;
      phases: string[];
    }
  | {
      type: 'run_dm_halo_fit';
      object_id?: string | null;
      profile_model: string;
      r_max_kpc: number;
    }
  | {
      type: 'run_igm_p1d';
      redshift: number;
      n_skewers: number;
      k_min_s_km: number;
      k_max_s_km: number;
    }
  | {
      type: 'run_mhd_topology';
      object_id?: string | null;
      field: string;
      grid_size: number;
      compute_rm: boolean;
    }
  | {
      type: 'export_fits';
      kind: string;
      output_path: string;
      field?: string | null;
    }
  | {
      type: 'export_votable';
      kind: string;
      output_path: string;
      broadcast_samp: boolean;
    }
  | {
      type: 'generate_bibtex';
      suite: string;
      scale: string;
      cloudy_model: string;
      active_overlays: string[];
    };

export interface MacroStep {
  id: string;
  label: string;
  enabled: boolean;
  timestamp_iso?: string | null;
  kind: MacroStepKind;
}

export interface MacroPipeline {
  schema_version: string;
  title: string;
  description: string;
  cgs_version: string;
  created_at_iso: string;
  server_url: string;
  active_object_summary?: string | null;
  params: MacroParam[];
  steps: MacroStep[];
  sha256_fingerprint?: string | null;
}

export interface MacroStoreState {
  isRecording: boolean;
  title: string;
  description: string;
  activeObjectSummary: string;
  steps: MacroStep[];
  paramOverrides: Record<string, MacroParam>;
  replayingStepId: string | null;
  lastSha256: string | null;
}

type MacroListener = (state: MacroStoreState) => void;

const SESSION_STORAGE_KEY = 'cgs_macro_recorder_v1';
const MAX_STEPS = 500;
const COALESCE_WINDOW_MS = 1400;

const KNOWN_MACRO_STEP_TYPES: ReadonlySet<string> = new Set<MacroStepKind['type']>([
  'load_snapshot',
  'fetch_tng_subhalo',
  'set_camera',
  'set_rendering',
  'cast_sightline',
  'fit_voigt_multiplet',
  'compute_radial_profiles',
  'compute_galaxy_props',
  'run_bayesian_absorber',
  'run_outflow_analysis',
  'run_dm_halo_fit',
  'run_igm_p1d',
  'run_mhd_topology',
  'export_fits',
  'export_votable',
  'generate_bibtex',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function defaultServerUrl(): string {
  if (API_BASE && /^https?:\/\//i.test(API_BASE)) {
    return API_BASE.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin && /^https?:\/\//i.test(window.location.origin)) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:8795';
}

function nowIso(): string {
  return new Date().toISOString();
}

export function describeMacroStep(step: MacroStep): string {
  const k = step.kind;
  switch (k.type) {
    case 'load_snapshot':
      return k.path
        ? `path=${k.path}`
        : `${k.object_id ?? 'active'} (${k.suite ?? 'Atlas'} / ${k.scale ?? 'CGM'})`;
    case 'fetch_tng_subhalo':
      return `${k.sim} snap=${k.snapshot} subhalo=#${k.subhalo_id}`;
    case 'set_camera':
      return k.preset
        ? `preset=${k.preset}${k.projection ? ` / ${k.projection}` : ''}`
        : `az=${Math.round(k.azimuth_deg ?? 0)} deg el=${Math.round(k.elevation_deg ?? 0)} deg`;
    case 'set_rendering':
      return `${k.render_mode} | ${k.field}${k.colormap ? ` | ${k.colormap}` : ''}`;
    case 'cast_sightline':
      return `b=${k.impact_kpc.toFixed(1)} kpc | ${k.ion} | ${k.lsf ? (k.lsf === 'cos_g160m_lp4' ? 'COS G160M' : 'COS G130M') : `R=${Math.round(k.resolving_power)}`} SNR=${Math.round(k.snr)}`;
    case 'fit_voigt_multiplet':
      return `${k.ion} | ${k.components} comp | [${Math.round(k.v_min_kms)}, ${Math.round(k.v_max_kms)}] km/s`;
    case 'compute_radial_profiles':
      return `${k.n_bins} shells${k.r_max_kpc ? ` (r <= ${Math.round(k.r_max_kpc)} kpc)` : ''}`;
    case 'compute_galaxy_props':
      return `H2=${k.h2_model ?? 'BR06'}${k.compute_ks ? ' + KS' : ''}`;
    case 'run_bayesian_absorber':
      return `${k.ion} | ${k.n_walkers} walkers x ${k.n_steps} steps`;
    case 'run_outflow_analysis':
      return `r=${k.r_shell_kpc.toFixed(1)} kpc | v>${Math.round(k.v_cut_kms)} km/s`;
    case 'run_dm_halo_fit':
      return `${k.profile_model} (r <= ${Math.round(k.r_max_kpc)} kpc)`;
    case 'run_igm_p1d':
      return `z=${k.redshift.toFixed(2)} | ${k.n_skewers} skewers`;
    case 'run_mhd_topology':
      return `${k.field} | ${k.grid_size}^3${k.compute_rm ? ' + RM' : ''}`;
    case 'export_fits':
      return `${k.kind} -> ${k.output_path}`;
    case 'export_votable':
      return `${k.kind} -> ${k.output_path}${k.broadcast_samp ? ' (+SAMP)' : ''}`;
    case 'generate_bibtex':
      return `${k.suite} | ${k.cloudy_model}`;
  }
}

export function stepKindBadge(kind: MacroStepKind['type']): string {
  switch (kind) {
    case 'load_snapshot':
      return 'LOAD';
    case 'fetch_tng_subhalo':
      return 'TNG';
    case 'set_camera':
      return 'CAM';
    case 'set_rendering':
      return 'RENDER';
    case 'cast_sightline':
      return 'RAY';
    case 'fit_voigt_multiplet':
      return 'VOIGT';
    case 'compute_radial_profiles':
      return 'RADIAL';
    case 'compute_galaxy_props':
      return 'DISK';
    case 'run_bayesian_absorber':
      return 'MCMC';
    case 'run_outflow_analysis':
      return 'OUTFLOW';
    case 'run_dm_halo_fit':
      return 'DM';
    case 'run_igm_p1d':
      return 'IGM';
    case 'run_mhd_topology':
      return 'MHD';
    case 'export_fits':
      return 'FITS';
    case 'export_votable':
      return 'VOTABLE';
    case 'generate_bibtex':
      return 'BIBTEX';
  }
}

export function buildDemoCgmSteps(): MacroStep[] {
  const ts = nowIso();
  return [
    {
      id: 'step-1',
      label: 'Fetch TNG50-1 Subhalo #472 Cutout',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'fetch_tng_subhalo',
        sim: 'TNG50-1',
        snapshot: 84,
        subhalo_id: 472,
      },
    },
    {
      id: 'step-2',
      label: 'Set 3D Camera (Edge-On View)',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'set_camera',
        preset: 'edge-on',
        projection: 'perspective',
        azimuth_deg: 38,
        elevation_deg: 18,
        distance_kpc: 260,
        fov_deg: 42,
      },
    },
    {
      id: 'step-3',
      label: 'Configure O VI Volume Transfer & FG20 approx. (c23-fg20)',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'set_rendering',
        render_mode: 'volume',
        field: 'OVI',
        colormap: 'inferno',
        density_gain: 1.65,
        gamma: 0.95,
        cloudy_model: 'c23-fg20',
      },
    },
    {
      id: 'step-4',
      label: 'Cast CGM Sightline at b = 45 kpc (HST/COS R=18000)',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'cast_sightline',
        object_id: 'native-tng50-472',
        impact_kpc: 45,
        azimuth_deg: 38,
        inclination_deg: 64,
        ion: 'OVI',
        resolving_power: 18000,
        snr: 25,
        redshift: 0.2,
        cloudy_model: 'c23-fg20',
      },
    },
    {
      id: 'step-5',
      label: 'Fit Joint O VI 1032/1038 Voigt Multiplet',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'fit_voigt_multiplet',
        ion: 'OVI',
        components: 2,
        v_min_kms: -300,
        v_max_kms: 300,
        resolving_power: 18000,
        snr: 25,
        tied_kinematics: true,
      },
    },
    {
      id: 'step-6',
      label: 'Compute 24-Shell Radial Thermodynamic Profiles',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'compute_radial_profiles',
        object_id: 'native-tng50-472',
        n_bins: 24,
        r_min_kpc: 5,
        r_max_kpc: 250,
        sector: 'all',
      },
    },
    {
      id: 'step-7',
      label: 'Export IVOA VOTable 1.4 Absorber Table',
      enabled: true,
      timestamp_iso: ts,
      kind: {
        type: 'export_votable',
        kind: 'components',
        output_path: 'tng50_472_ovi_components.vot',
        broadcast_samp: false,
      },
    },
  ];
}

export class MacroStore {
  private state: MacroStoreState;
  private listeners = new Set<MacroListener>();
  private seq = 1;
  private lastRecordAt = 0;
  private createdAtIso: string = nowIso();

  constructor() {
    this.state = {
      isRecording: false,
      title: 'HaloSight Analysis Pipeline',
      description: 'Reproducible multi-ion CGM/ICM pipeline recorded from HaloSight.',
      activeObjectSummary: 'TNG50-1 #472 (CGM)',
      steps: [],
      paramOverrides: {},
      replayingStepId: null,
      lastSha256: null,
    };
    this.restoreFromSession();
  }

  get(): MacroStoreState {
    return this.state;
  }

  subscribe(listener: MacroListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.persistToSession();
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private persistToSession(): void {
    try {
      if (typeof sessionStorage === 'undefined') return;
      sessionStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({
          title: this.state.title,
          description: this.state.description,
          activeObjectSummary: this.state.activeObjectSummary,
          steps: this.state.steps,
          paramOverrides: this.state.paramOverrides,
        }),
      );
    } catch {
      // ignore storage quota errors
    }
  }

  private restoreFromSession(): void {
    try {
      if (typeof sessionStorage === 'undefined') return;
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<MacroStoreState> | null;
      if (!parsed || typeof parsed !== 'object') return;
      if (typeof parsed.title === 'string' && parsed.title.trim()) {
        this.state.title = parsed.title;
      }
      if (typeof parsed.description === 'string') {
        this.state.description = parsed.description;
      }
      if (typeof parsed.activeObjectSummary === 'string' && parsed.activeObjectSummary.trim()) {
        this.state.activeObjectSummary = parsed.activeObjectSummary;
      }
      if (Array.isArray(parsed.steps)) {
        this.state.steps = parsed.steps.slice(0, MAX_STEPS);
        this.seq = this.state.steps.length + 1;
      }
      if (parsed.paramOverrides && typeof parsed.paramOverrides === 'object') {
        this.state.paramOverrides = parsed.paramOverrides;
      }
    } catch {
      // ignore corrupt session state
    }
  }

  start(activeObjectSummary?: string): void {
    if (activeObjectSummary && activeObjectSummary.trim()) {
      this.state = {
        ...this.state,
        isRecording: true,
        activeObjectSummary: activeObjectSummary.trim(),
      };
    } else {
      this.state = { ...this.state, isRecording: true };
    }
    this.emit();
  }

  stop(): void {
    if (!this.state.isRecording) return;
    this.state = { ...this.state, isRecording: false };
    this.emit();
  }

  toggleRecording(activeObjectSummary?: string): boolean {
    if (this.state.isRecording) {
      this.stop();
      return false;
    }
    this.start(activeObjectSummary);
    return true;
  }

  setTitle(title: string): void {
    this.state = { ...this.state, title };
    this.emit();
  }

  setActiveObjectSummary(summary: string): void {
    if (!summary.trim() || summary === this.state.activeObjectSummary) return;
    this.state = { ...this.state, activeObjectSummary: summary.trim() };
    this.emit();
  }

  setLastSha256(sha: string | null): void {
    if (this.state.lastSha256 === sha) return;
    this.state = { ...this.state, lastSha256: sha };
  }

  setReplayingStepId(stepId: string | null): void {
    if (this.state.replayingStepId === stepId) return;
    this.state = { ...this.state, replayingStepId: stepId };
    this.emit();
  }

  recordStep(label: string, kind: MacroStepKind, opts?: { force?: boolean }): MacroStep | null {
    if (!this.state.isRecording && !opts?.force) {
      return null;
    }
    const now = Date.now();
    const ts = nowIso();
    const steps = [...this.state.steps];
    const last = steps[steps.length - 1];

    // Coalesce rapid camera/rendering/sightline slider drags within 1.4s
    const coalesceable =
      kind.type === 'set_camera' || kind.type === 'set_rendering' || kind.type === 'cast_sightline';
    if (
      coalesceable &&
      last &&
      last.kind.type === kind.type &&
      now - this.lastRecordAt <= COALESCE_WINDOW_MS
    ) {
      const updated: MacroStep = { ...last, label, kind, timestamp_iso: ts };
      steps[steps.length - 1] = updated;
      this.lastRecordAt = now;
      this.state = { ...this.state, steps };
      this.emit();
      return updated;
    }

    if (steps.length >= MAX_STEPS) {
      return null;
    }

    const step: MacroStep = {
      id: `step-${this.seq++}-${now.toString(36).slice(-4)}`,
      label,
      enabled: true,
      timestamp_iso: ts,
      kind,
    };
    steps.push(step);
    this.lastRecordAt = now;
    this.state = { ...this.state, steps };
    this.emit();
    return step;
  }

  toggleStep(stepId: string): void {
    const steps = this.state.steps.map((s) =>
      s.id === stepId ? { ...s, enabled: !s.enabled } : s,
    );
    this.state = { ...this.state, steps };
    this.emit();
  }

  removeStep(stepId: string): void {
    const steps = this.state.steps.filter((s) => s.id !== stepId);
    this.state = { ...this.state, steps };
    this.emit();
  }

  moveStep(stepId: string, direction: 'up' | 'down'): void {
    const idx = this.state.steps.findIndex((s) => s.id === stepId);
    if (idx < 0) return;
    const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (nextIdx < 0 || nextIdx >= this.state.steps.length) return;
    const steps = [...this.state.steps];
    const [moved] = steps.splice(idx, 1);
    steps.splice(nextIdx, 0, moved);
    this.state = { ...this.state, steps };
    this.emit();
  }

  setParamOverride(param: MacroParam): void {
    this.state = {
      ...this.state,
      paramOverrides: {
        ...this.state.paramOverrides,
        [param.name]: param,
      },
    };
    this.emit();
  }

  clear(): void {
    this.createdAtIso = nowIso();
    this.state = {
      ...this.state,
      steps: [],
      paramOverrides: {},
      replayingStepId: null,
      lastSha256: null,
    };
    this.seq = 1;
    this.emit();
  }

  loadDemoPipeline(): void {
    const demoSteps = buildDemoCgmSteps();
    this.seq = demoSteps.length + 1;
    this.createdAtIso = nowIso();
    this.state = {
      ...this.state,
      title: 'TNG50-1 CGM O VI Sightline & Radial Profile Pipeline',
      description:
        'End-to-end reproducible circumgalactic absorption spectroscopy and thermodynamic shell analysis.',
      activeObjectSummary: 'TNG50-1 Subhalo #472 (CGM, z = 0.20)',
      steps: demoSteps,
      paramOverrides: {},
      replayingStepId: null,
    };
    this.emit();
  }

  buildPipelinePayload(): MacroPipeline {
    return {
      schema_version: '1.0',
      title: this.state.title.trim() || 'HaloSight Pipeline',
      description: this.state.description,
      cgs_version: APP_VERSION,
      created_at_iso: this.createdAtIso,
      server_url: defaultServerUrl(),
      active_object_summary: this.state.activeObjectSummary,
      params: Object.values(this.state.paramOverrides),
      steps: this.state.steps,
      sha256_fingerprint: this.state.lastSha256,
    };
  }

  exportBundle(): string {
    return JSON.stringify(this.buildPipelinePayload(), null, 2);
  }

  importBundle(rawJson: string): { ok: boolean; error?: string; stepCount?: number } {
    try {
      const parsed = JSON.parse(rawJson) as Partial<MacroPipeline> | null;
      if (!isPlainObject(parsed)) {
        return { ok: false, error: 'JSON root must be an object' };
      }
      if (parsed.schema_version && parsed.schema_version !== '1.0') {
        return {
          ok: false,
          error: `Unsupported schema_version "${String(parsed.schema_version)}" (expected "1.0")`,
        };
      }
      if (!Array.isArray(parsed.steps)) {
        return { ok: false, error: 'Missing "steps" array in .cgs-macro.json bundle' };
      }
      const cleanSteps: MacroStep[] = [];
      const rawSteps = parsed.steps.slice(0, MAX_STEPS);
      for (let idx = 0; idx < rawSteps.length; idx++) {
        const s: unknown = rawSteps[idx];
        if (!isPlainObject(s)) {
          return {
            ok: false,
            error: `Malformed step at index ${idx}: expected a plain object`,
          };
        }
        const kind = s.kind;
        if (!isPlainObject(kind)) {
          return {
            ok: false,
            error: `Malformed step at index ${idx}: missing or invalid "kind" object`,
          };
        }
        if (typeof kind.type !== 'string' || !KNOWN_MACRO_STEP_TYPES.has(kind.type)) {
          return {
            ok: false,
            error: `Malformed step at index ${idx}: unknown step kind "${String(kind.type)}"`,
          };
        }
        cleanSteps.push({
          id: typeof s.id === 'string' && s.id.trim() ? s.id : `step-${idx + 1}`,
          label: typeof s.label === 'string' && s.label.trim() ? s.label : `Step ${idx + 1}`,
          enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
          timestamp_iso: typeof s.timestamp_iso === 'string' ? s.timestamp_iso : null,
          kind: kind as unknown as MacroStepKind,
        });
      }
      const overrides: Record<string, MacroParam> = {};
      if (Array.isArray(parsed.params)) {
        for (const p of parsed.params) {
          if (p && typeof p.name === 'string' && p.name.trim()) {
            overrides[p.name.trim()] = p;
          }
        }
      }
      this.seq = cleanSteps.length + 1;
      this.state = {
        ...this.state,
        title:
          typeof parsed.title === 'string' && parsed.title.trim()
            ? parsed.title.trim()
            : 'Imported CGS Macro Pipeline',
        description: typeof parsed.description === 'string' ? parsed.description : '',
        activeObjectSummary:
          typeof parsed.active_object_summary === 'string' && parsed.active_object_summary.trim()
            ? parsed.active_object_summary.trim()
            : this.state.activeObjectSummary,
        steps: cleanSteps,
        paramOverrides: overrides,
        replayingStepId: null,
        lastSha256:
          typeof parsed.sha256_fingerprint === 'string' ? parsed.sha256_fingerprint : null,
      };
      this.emit();
      return { ok: true, stepCount: cleanSteps.length };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid JSON syntax',
      };
    }
  }
}

export const macroStore = new MacroStore();
