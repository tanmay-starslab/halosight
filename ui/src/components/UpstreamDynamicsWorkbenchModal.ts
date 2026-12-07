/**
 * Phase B4: Real Upstream Galactic Dynamics & Dark Matter Halo Workbench Wrapper.
 *
 * Interactive step-by-step workbench wrapping Agama, galax, gala, galpy, halox,
 * and colossus via `/api/upstream-dynamics/{status,load-ic,run}`:
 *   - Step 1: Engine & Workflow selector + curated astrophysical presets
 *   - Step 2: Multi-component potential composer (NFW, Miyamoto-Nagai, Hernquist,
 *             Plummer, Isothermal, Jaffe) or Planck18 HMF cosmology controls
 *   - Step 3: Path-confined local CSV/FITS initial-condition loader (Cartesian or ICRS)
 *   - Main Stage: HiDPI Orbit (X-Y / R-Z), Action-Angle (Lz vs Jr/Jz), Rotation Curve
 *                 Vc(R), Halo Mass Function & c200(M), and Reproducible Python Script
 *   - 1-Click Export: Python (.py), CSV (.csv), BibTeX (.bib), and Canvas PNG (.png)
 */

import { API_BASE } from '../api/client';
import { getLabGlassIcon } from '../icons/labGlassIcons';
import { triggerBlobDownload } from '../lib/exportUtils';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { triggerToolkitEnvInstall } from '../lib/toolkitRealTools';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { UI_MONO, UI_SANS } from '../utils/typography';
import { uisfx } from '../utils/uisfx';

export type DynamicsEngineId =
  | 'agama'
  | 'galax'
  | 'gala'
  | 'galpy'
  | 'halox'
  | 'colossus'
  | 'emcee'
  | 'dynesty';
export type DynamicsWorkflowId = 'orbit' | 'actions' | 'stream' | 'potential' | 'hmf' | 'fit';
export type DynamicsCanvasTabId = 'orbit' | 'actions' | 'rotation' | 'hmf' | 'script';
export type PotentialKindId =
  | 'hernquist'
  | 'miyamoto_nagai'
  | 'nfw'
  | 'plummer'
  | 'isothermal'
  | 'jaffe';

export interface DynamicsLibraryStatus {
  name: string;
  installed: boolean;
  version: string | null;
  role: string;
  capabilities: string[];
  install_hint: string;
}

export interface UpstreamDynamicsStatusResponse {
  python_version: string;
  any_upstream_installed: boolean;
  libraries: DynamicsLibraryStatus[];
}

export interface PotentialComponentSpec {
  name: string;
  kind: PotentialKindId;
  mass_msun: number;
  scale_a_kpc: number;
  scale_b_kpc: number;
  concentration?: number;
}

export interface InitialConditionSpec {
  label: string;
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
}

export interface LoadedIcStar extends InitialConditionSpec {
  id: number;
  r_kpc: number;
  v_tot_kms: number;
}

export interface ObservedRotationPoint {
  r_kpc: number;
  v_circ_kms: number;
  v_err_kms: number;
}

export interface LoadIcResponse {
  file_name: string;
  format: string;
  detected_frame: string;
  transform_backend: string;
  count: number;
  r_min_kpc: number;
  r_max_kpc: number;
  median_v_kms: number;
  columns: string[];
  stars: LoadedIcStar[];
  observed_rotation_curve?: ObservedRotationPoint[];
}

export interface CosmologySpec {
  z: number;
  log10_m_min: number;
  log10_m_max: number;
  n_mass_bins: number;
  hmf_model: 'tinker08' | 'sheth99' | 'watson13' | 'press74';
  mdef: '200m' | '200c' | 'vir';
}

export interface UpstreamDynamicsRunRequest {
  engine: DynamicsEngineId;
  workflow: DynamicsWorkflowId;
  potential_components: PotentialComponentSpec[];
  initial_conditions: InitialConditionSpec[];
  t_max_gyr: number;
  n_steps: number;
  n_stream_particles: number;
  progenitor_mass_msun: number;
  seed: number;
  cosmology: CosmologySpec;
  observed_rotation_curve?: ObservedRotationPoint[];
  n_walkers?: number;
  n_live?: number;
}

export interface PotentialProfilePoint {
  r_kpc: number;
  v_circ_total_kms: number;
  v_circ_components: Record<string, number>;
  phi_kms2: number;
  rho_msun_kpc3: number;
}

export interface OrbitTrajectory {
  label: string;
  t_gyr: number[];
  x_kpc: number[];
  y_kpc: number[];
  z_kpc: number[];
  r_kpc: number[];
  v_kms: number[];
  energy_kms2: number;
  lz_kpc_kms: number;
  energy_drift_rel: number;
  r_peri_kpc: number;
  r_apo_kpc: number;
  z_max_kpc: number;
  eccentricity: number;
}

export interface ActionAngleRecord {
  label: string;
  j_r_kpc_kms: number;
  l_z_kpc_kms: number;
  j_z_kpc_kms: number;
  energy_kms2: number;
  omega_r_kms_kpc: number;
  omega_phi_kms_kpc: number;
  omega_z_kms_kpc: number;
  r_peri_kpc: number;
  r_apo_kpc: number;
  eccentricity: number;
}

export interface StreamParticle {
  x_kpc: number;
  y_kpc: number;
  z_kpc: number;
  vx_kms: number;
  vy_kms: number;
  vz_kms: number;
  arm: 'leading' | 'trailing';
  release_t_gyr: number;
}

export interface HmfPoint {
  log10_m_msun: number;
  dn_dlog10m_mpc3: number;
  sigma_m: number;
  c_200: number;
  bias: number;
}

export interface EngineStepProvenance {
  step: string;
  engine_mode: 'upstream' | 'builtin_preview';
  package: string;
  version: string | null;
}

export interface UpstreamDynamicsRunResponse {
  engine_requested: string;
  engine_used: string;
  engine_mode: 'upstream' | 'builtin_preview';
  engine_label?: string;
  engine_steps?: EngineStepProvenance[];
  upstream_version: string | null;
  fallback_reason: string | null;
  workflow: DynamicsWorkflowId;
  potential_components: PotentialComponentSpec[];
  potential_profile: PotentialProfilePoint[];
  orbits: OrbitTrajectory[];
  actions: ActionAngleRecord[];
  stream: StreamParticle[];
  hmf: HmfPoint[];
  fit_result?: Record<string, unknown> | null;
  summary: {
    v_circ_solar_kms: number;
    n_orbits: number;
    n_stream_particles: number;
    n_hmf_bins: number;
    max_energy_drift_rel: number;
    median_lz_kpc_kms: number;
    median_jr_kpc_kms: number;
    stream_span_kpc: number;
  };
  reproducible_script: string;
  bibtex: string;
}

export interface UpstreamDynamicsWorkbenchOptions {
  onNotify?: (message: string, subtitle?: string) => void;
}

export const DYNAMICS_ENGINES: readonly {
  id: DynamicsEngineId;
  label: string;
  tagline: string;
}[] = [
  { id: 'agama', label: 'Agama', tagline: 'Action-angle & multipole dynamics' },
  { id: 'galax', label: 'galax', tagline: 'JAX differentiable orbits' },
  { id: 'gala', label: 'gala', tagline: 'Astropy potentials & streams' },
  { id: 'galpy', label: 'galpy', tagline: 'MWPotential2014 & Staeckel actions' },
  { id: 'halox', label: 'halox', tagline: 'JAX dark matter halo models' },
  { id: 'colossus', label: 'colossus', tagline: 'Cosmology, HMF & concentration' },
  { id: 'emcee', label: 'emcee', tagline: 'Affine-invariant MCMC potential fit' },
  { id: 'dynesty', label: 'dynesty', tagline: 'Nested sampling & Bayesian evidence' },
] as const;

export const DYNAMICS_PRESET_IDS = [
  'mw_solar_actions',
  'gd1_tidal_stream',
  'halo_eccentric_fan',
  'planck18_tinker08_hmf',
] as const;

export type DynamicsPresetId = (typeof DYNAMICS_PRESET_IDS)[number];

export function defaultPotentialComponents(): PotentialComponentSpec[] {
  return [
    {
      name: 'bulge',
      kind: 'hernquist',
      mass_msun: 1.0e10,
      scale_a_kpc: 0.7,
      scale_b_kpc: 0.0,
    },
    {
      name: 'disk',
      kind: 'miyamoto_nagai',
      mass_msun: 6.0e10,
      scale_a_kpc: 3.0,
      scale_b_kpc: 0.28,
    },
    {
      name: 'halo',
      kind: 'nfw',
      mass_msun: 1.1e12,
      scale_a_kpc: 18.0,
      scale_b_kpc: 0.0,
      concentration: 12.0,
    },
  ];
}

export function defaultInitialConditions(): InitialConditionSpec[] {
  return [
    {
      label: 'Solar_Orbit',
      x_kpc: -8.122,
      y_kpc: 0.0,
      z_kpc: 0.021,
      vx_kms: 12.9,
      vy_kms: 245.6,
      vz_kms: 7.78,
    },
    {
      label: 'Thick_Disk_Star',
      x_kpc: -9.5,
      y_kpc: 1.2,
      z_kpc: 1.4,
      vx_kms: -38.0,
      vy_kms: 185.0,
      vz_kms: 44.0,
    },
    {
      label: 'GD1_Progenitor',
      x_kpc: -14.2,
      y_kpc: 2.8,
      z_kpc: 6.8,
      vx_kms: 42.0,
      vy_kms: -205.0,
      vz_kms: -68.0,
    },
  ];
}

export function defaultUpstreamDynamicsRequest(): UpstreamDynamicsRunRequest {
  return {
    engine: 'agama',
    workflow: 'actions',
    potential_components: defaultPotentialComponents(),
    initial_conditions: defaultInitialConditions(),
    t_max_gyr: 1.5,
    n_steps: 360,
    n_stream_particles: 220,
    progenitor_mass_msun: 2.0e4,
    seed: 42,
    cosmology: {
      z: 0.0,
      log10_m_min: 10.0,
      log10_m_max: 15.2,
      n_mass_bins: 40,
      hmf_model: 'tinker08',
      mdef: '200m',
    },
  };
}

export function resolveDynamicsPresetRequest(
  presetId: string,
): UpstreamDynamicsRunRequest | null {
  const base = defaultUpstreamDynamicsRequest();
  switch (presetId) {
    case 'mw_solar_actions':
      return base;
    case 'gd1_tidal_stream':
      return {
        ...base,
        engine: 'gala',
        workflow: 'stream',
        t_max_gyr: 1.8,
        n_steps: 360,
        n_stream_particles: 260,
        progenitor_mass_msun: 2.5e4,
        initial_conditions: [
          {
            label: 'GD1_Progenitor',
            x_kpc: -14.2,
            y_kpc: 2.8,
            z_kpc: 6.8,
            vx_kms: 42.0,
            vy_kms: -205.0,
            vz_kms: -68.0,
          },
        ],
      };
    case 'halo_eccentric_fan':
      return {
        ...base,
        engine: 'galpy',
        workflow: 'orbit',
        t_max_gyr: 2.2,
        n_steps: 420,
        initial_conditions: [
          { label: 'GSE_1', x_kpc: -10.5, y_kpc: 0.5, z_kpc: 2.1, vx_kms: 165.0, vy_kms: 28.0, vz_kms: 55.0 },
          { label: 'GSE_2', x_kpc: -12.0, y_kpc: -1.4, z_kpc: 3.8, vx_kms: -145.0, vy_kms: -18.0, vz_kms: 72.0 },
          { label: 'Sequoia', x_kpc: -15.5, y_kpc: 2.2, z_kpc: 5.0, vx_kms: 55.0, vy_kms: -195.0, vz_kms: -48.0 },
          { label: 'Helmi_Stream', x_kpc: -8.6, y_kpc: 0.2, z_kpc: 1.5, vx_kms: 32.0, vy_kms: 148.0, vz_kms: 168.0 },
        ],
      };
    case 'planck18_tinker08_hmf':
      return {
        ...base,
        engine: 'colossus',
        workflow: 'hmf',
        cosmology: {
          z: 0.0,
          log10_m_min: 10.0,
          log10_m_max: 15.4,
          n_mass_bins: 48,
          hmf_model: 'tinker08',
          mdef: '200m',
        },
      };
    default:
      return null;
  }
}

function escapeCsvField(raw: string): string {
  const str = String(raw ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(neutralized) || neutralized !== str) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function formatDynamicsResultsCsv(resp: UpstreamDynamicsRunResponse): string {
  if (resp.workflow === 'hmf' && resp.hmf.length > 0) {
    const header = 'log10_m_msun,dn_dlog10m_mpc3,sigma_m,c_200,bias';
    const lines = resp.hmf.map(
      (pt) =>
        `${pt.log10_m_msun.toFixed(4)},${pt.dn_dlog10m_mpc3.toExponential(4)},${pt.sigma_m.toFixed(5)},${pt.c_200.toFixed(3)},${pt.bias.toFixed(3)}`,
    );
    return [header, ...lines].join('\n');
  }
  if (resp.workflow === 'stream' && resp.stream.length > 0) {
    const header = 'arm,release_t_gyr,x_kpc,y_kpc,z_kpc,vx_kms,vy_kms,vz_kms';
    const lines = resp.stream.map(
      (p) =>
        `${escapeCsvField(p.arm)},${p.release_t_gyr.toFixed(4)},${p.x_kpc.toFixed(4)},${p.y_kpc.toFixed(4)},${p.z_kpc.toFixed(4)},${p.vx_kms.toFixed(3)},${p.vy_kms.toFixed(3)},${p.vz_kms.toFixed(3)}`,
    );
    return [header, ...lines].join('\n');
  }
  if (resp.actions.length > 0) {
    const header =
      'label,j_r_kpc_kms,l_z_kpc_kms,j_z_kpc_kms,energy_kms2,omega_r_kms_kpc,omega_phi_kms_kpc,omega_z_kms_kpc,r_peri_kpc,r_apo_kpc,eccentricity';
    const lines = resp.actions.map(
      (a) =>
        `${escapeCsvField(a.label)},${a.j_r_kpc_kms.toFixed(3)},${a.l_z_kpc_kms.toFixed(3)},${a.j_z_kpc_kms.toFixed(3)},${a.energy_kms2.toFixed(2)},${a.omega_r_kms_kpc.toFixed(3)},${a.omega_phi_kms_kpc.toFixed(3)},${a.omega_z_kms_kpc.toFixed(3)},${a.r_peri_kpc.toFixed(4)},${a.r_apo_kpc.toFixed(4)},${a.eccentricity.toFixed(4)}`,
    );
    return [header, ...lines].join('\n');
  }
  const header = 'r_kpc,v_circ_total_kms,phi_kms2,rho_msun_kpc3';
  const lines = resp.potential_profile.map(
    (p) =>
      `${p.r_kpc.toFixed(4)},${p.v_circ_total_kms.toFixed(3)},${p.phi_kms2.toFixed(2)},${p.rho_msun_kpc3.toExponential(4)}`,
  );
  return [header, ...lines].join('\n');
}

const ORBIT_PALETTE = [
  '#38bdf8',
  '#f59e0b',
  '#34d399',
  '#f472b6',
  '#a78bfa',
  '#fb7185',
  '#22d3ee',
  '#facc15',
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function dynamicsEnvGroupForEngine(engine: DynamicsEngineId): string | null {
  switch (engine) {
    case 'galpy':
    case 'gala':
      return 'dyn';
    case 'emcee':
    case 'dynesty':
    case 'colossus':
      return 'cgm';
    case 'galax':
    case 'halox':
      return 'jax';
    case 'agama':
    default:
      return null;
  }
}

export class UpstreamDynamicsWorkbenchModal {
  public readonly el: HTMLDivElement;
  private readonly opts: UpstreamDynamicsWorkbenchOptions;
  private overlay: HTMLDivElement | null = null;
  private statusData: UpstreamDynamicsStatusResponse | null = null;
  private requestState: UpstreamDynamicsRunRequest = defaultUpstreamDynamicsRequest();
  private resultData: UpstreamDynamicsRunResponse | null = null;
  private activeTab: DynamicsCanvasTabId = 'orbit';
  private orbitProjection: 'xy' | 'rz' = 'xy';
  private icPathInputValue = '';
  private icFrameValue: 'auto' | 'cartesian' | 'icrs' | 'rotation_curve' = 'auto';
  private icLoadSummary = 'Using 3 built-in Milky Way benchmark orbits';
  private isRunning = false;
  private isLoadingIc = false;
  private isInstallingEnv = false;
  private installProgressNote: string | null = null;
  private runAbort: AbortController | null = null;
  private runReqId = 0;
  private icAbort: AbortController | null = null;
  private icReqId = 0;
  private statusAbort: AbortController | null = null;
  private statusReqId = 0;
  private errorBanner: string | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor(opts: UpstreamDynamicsWorkbenchOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'upstream-dynamics-workbench-modal';
  }

  private focusTrap: ModalFocusTrap | null = null;

  public isOpen(): boolean {
    return this.overlay !== null && this.overlay.style.display !== 'none';
  }

  public open(options?: { skipAutoRun?: boolean }): void {
    if (!this.overlay) {
      this.mount();
    }
    if (this.overlay) {
      this.overlay.style.display = 'flex';
      this.overlay.setAttribute('aria-hidden', 'false');
      (this.focusTrap ??= new ModalFocusTrap(this.overlay, { onEscape: () => this.close() })).activate();
      uisfx.play('popover-open');
    }
    if (!this.statusData) {
      void this.fetchStatus();
    }
    if (!options?.skipAutoRun && !this.resultData && !this.isRunning) {
      void this.runDynamics();
    } else {
      this.renderShell();
      this.renderCanvas();
    }
  }

  public openWithPath(path: string): void {
    const trimmed = path.trim();
    if (!trimmed) {
      this.open();
      return;
    }
    this.icPathInputValue = trimmed;
    this.resultData = null;
    this.open({ skipAutoRun: true });
    void this.loadInitialConditions().then((loaded) => {
      if (loaded && !this.isRunning) {
        void this.runDynamics();
      }
    });
  }

  public close(opts?: { silent?: boolean }): void {
    this.runReqId += 1;
    this.runAbort?.abort();
    this.runAbort = null;
    this.icReqId += 1;
    this.icAbort?.abort();
    this.icAbort = null;
    this.statusReqId += 1;
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.isRunning = false;
    this.isLoadingIc = false;
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (this.overlay) {
      this.overlay.style.display = 'none';
      this.overlay.setAttribute('aria-hidden', 'true');
    }
  }

  public toggle(): void {
    if (this.isOpen()) {
      this.close();
    } else {
      this.open();
    }
  }

  public destroy(): void {
    this.focusTrap?.destroy();
    this.runAbort?.abort();
    this.runAbort = null;
    this.icAbort?.abort();
    this.icAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.overlay) {
      this.overlay.remove();
      this.overlay = null;
    }
  }

  private mount(): void {
    const overlay = this.el;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('aria-label', 'Upstream Galactic Dynamics & Dark Matter Halo Workbench');
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:2600',
      'display:none',
      'align-items:center',
      'justify-content:center',
      'background:rgba(4,8,16,0.74)',
      'backdrop-filter:blur(8px)',
      'padding:18px',
      `font-family:${UI_SANS}`,
    ].join(';');

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        this.close();
      }
    });

    const panel = document.createElement('div');
    panel.className = 'udw-panel';
    panel.style.cssText = [
      'width:min(1320px,96vw)',
      'height:min(860px,92vh)',
      'display:flex',
      'flex-direction:column',
      'background:var(--bg-surface,#0d1320)',
      'color:var(--text-primary,#f1f5f9)',
      'border:1px solid var(--border-subtle,rgba(148,163,184,0.22))',
      'border-radius:16px',
      'box-shadow:0 28px 80px rgba(0,0,0,0.58),inset 0 1px 0 rgba(255,255,255,0.06)',
      'overflow:hidden',
    ].join(';');

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    this.overlay = overlay;

    this.renderShell();
  }

  private async fetchStatus(forceRefresh = false): Promise<void> {
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    const reqId = ++this.statusReqId;
    try {
      const url = forceRefresh
        ? `${API_BASE}/api/upstream-dynamics/status?refresh=1`
        : `${API_BASE}/api/upstream-dynamics/status`;
      const resp = await fetch(url, { signal: ctrl.signal });
      if (ctrl.signal.aborted || reqId !== this.statusReqId || !this.isOpen()) return;
      if (!resp.ok) return;
      const data = (await resp.json()) as UpstreamDynamicsStatusResponse;
      if (ctrl.signal.aborted || reqId !== this.statusReqId || !this.isOpen()) return;
      this.statusData = data;
      this.renderShell();
    } catch {
      // Non-fatal: status strip shows unavailable state
    } finally {
      if (this.statusAbort === ctrl) this.statusAbort = null;
    }
  }

  private async loadInitialConditions(): Promise<boolean> {
    const trimmed = this.icPathInputValue.trim();
    if (!trimmed) {
      this.errorBanner = 'Enter a local CSV or FITS path inside an allowed data root.';
      this.renderShell();
      return false;
    }
    this.icAbort?.abort();
    const ctrl = new AbortController();
    this.icAbort = ctrl;
    const reqId = ++this.icReqId;

    this.isLoadingIc = true;
    this.errorBanner = null;
    this.renderShell();
    let ok = false;
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-dynamics/load-ic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: trimmed, frame: this.icFrameValue }),
        signal: ctrl.signal,
      });
      const data = await resp.json();
      if (ctrl.signal.aborted || reqId !== this.icReqId || !this.isOpen()) return false;
      if (!resp.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      const loaded = data as LoadIcResponse;
      this.requestState.initial_conditions = loaded.stars.slice(0, 64).map((s) => ({
        label: s.label,
        x_kpc: s.x_kpc,
        y_kpc: s.y_kpc,
        z_kpc: s.z_kpc,
        vx_kms: s.vx_kms,
        vy_kms: s.vy_kms,
        vz_kms: s.vz_kms,
      }));
      this.icLoadSummary =
        loaded.detected_frame === 'rotation_curve' && loaded.observed_rotation_curve?.length
          ? `Loaded ${loaded.count} rotation-curve points from ${loaded.file_name}`
          : `Loaded ${loaded.count} stars from ${loaded.file_name} (${loaded.detected_frame})`;
      if (loaded.detected_frame === 'rotation_curve' && loaded.observed_rotation_curve?.length) {
        this.requestState.observed_rotation_curve = loaded.observed_rotation_curve;
      }
      this.opts.onNotify?.('Initial conditions loaded', this.icLoadSummary);
      ok = true;
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return false;
      if (reqId !== this.icReqId || !this.isOpen()) return false;
      this.errorBanner = err instanceof Error ? err.message : String(err);
    } finally {
      if (reqId === this.icReqId) {
        if (this.icAbort === ctrl) this.icAbort = null;
        this.isLoadingIc = false;
        if (this.isOpen()) this.renderShell();
      }
    }
    return ok;
  }

  private async uploadInitialConditionsFile(file: File): Promise<boolean> {
    this.icAbort?.abort();
    const ctrl = new AbortController();
    this.icAbort = ctrl;
    const reqId = ++this.icReqId;
    this.isLoadingIc = true;
    this.errorBanner = null;
    this.renderShell();
    let ok = false;
    try {
      const content = await file.text();
      const resp = await fetch(`${API_BASE}/api/upstream-dynamics/upload-ic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_name: file.name,
          content,
          frame: this.icFrameValue,
        }),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        throw new Error(errBody.error || `Upload IC failed (${resp.status})`);
      }
      const loaded = (await resp.json()) as LoadIcResponse;
      if (reqId !== this.icReqId) return false;
      if (loaded.detected_frame === 'rotation_curve' && loaded.observed_rotation_curve?.length) {
        this.requestState.observed_rotation_curve = loaded.observed_rotation_curve;
        this.icLoadSummary = `Uploaded ${loaded.count} rotation-curve points from ${loaded.file_name}`;
      } else {
        this.requestState.initial_conditions = loaded.stars.map((s) => ({
          label: s.label,
          x_kpc: s.x_kpc,
          y_kpc: s.y_kpc,
          z_kpc: s.z_kpc,
          vx_kms: s.vx_kms,
          vy_kms: s.vy_kms,
          vz_kms: s.vz_kms,
        }));
        this.icLoadSummary = `Uploaded ${loaded.count} stars from ${loaded.file_name} (${loaded.detected_frame})`;
      }
      this.opts.onNotify?.('Uploaded table', this.icLoadSummary);
      ok = true;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      if (reqId !== this.icReqId) return false;
      this.errorBanner = err instanceof Error ? err.message : String(err);
    } finally {
      if (reqId === this.icReqId) {
        if (this.icAbort === ctrl) this.icAbort = null;
        this.isLoadingIc = false;
        this.renderShell();
      }
    }
    return ok;
  }

  private async runDynamics(): Promise<void> {
    this.runAbort?.abort();
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    const reqId = ++this.runReqId;
    const requestedWorkflow = this.requestState.workflow;

    this.isRunning = true;
    this.errorBanner = null;
    this.renderShell();
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-dynamics/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.requestState),
        signal: ctrl.signal,
      });
      const data = await resp.json();
      if (ctrl.signal.aborted || reqId !== this.runReqId || !this.isOpen()) return;
      if (!resp.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      this.resultData = data as UpstreamDynamicsRunResponse;
      if (requestedWorkflow === 'hmf') {
        this.activeTab = 'hmf';
      } else if (requestedWorkflow === 'potential') {
        this.activeTab = 'rotation';
      } else if (requestedWorkflow === 'actions') {
        this.activeTab = 'actions';
      } else {
        this.activeTab = 'orbit';
      }
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
      if (reqId !== this.runReqId || !this.isOpen()) return;
      this.errorBanner = err instanceof Error ? err.message : String(err);
    } finally {
      if (reqId === this.runReqId) {
        if (this.runAbort === ctrl) this.runAbort = null;
        this.isRunning = false;
        if (this.isOpen()) {
          this.renderShell();
          this.renderCanvas();
        }
      }
    }
  }

  private async installActiveEngineEnv(): Promise<void> {
    if (this.isInstallingEnv) return;
    const eng = this.requestState.engine;
    const envGroup = dynamicsEnvGroupForEngine(eng);
    this.isInstallingEnv = true;
    this.errorBanner = null;
    this.installProgressNote = envGroup
      ? `Installing managed uv env (${envGroup}) for ${eng}...`
      : `Installing ${eng}...`;
    this.renderShell();
    try {
      const res = await triggerToolkitEnvInstall({
        envGroup,
        backendId: eng,
        onProgress: (line: string) => {
          const note = line.slice(0, 96);
          this.installProgressNote = note;
          const btn = this.overlay?.querySelector<HTMLButtonElement>('#udw-install-env');
          if (btn) btn.dataset.tooltip = note;
        },
      });
      if (res.ok) {
        this.opts.onNotify?.(
          envGroup ? `Installed managed env (${envGroup})` : `Installed ${eng}`,
          'Re-probing upstream dynamics libraries...',
        );
        await this.fetchStatus(true);
      } else {
        this.errorBanner = `Install failed for ${eng}: ${res.error ?? 'Unknown error'}`;
      }
    } finally {
      this.isInstallingEnv = false;
      this.installProgressNote = null;
      this.renderShell();
      this.renderCanvas();
    }
  }

  private renderShell(): void {
    const panel = this.overlay?.querySelector('.udw-panel') as HTMLDivElement | null;
    if (!panel) return;

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    const modeBadge = this.resultData
      ? this.resultData.engine_mode === 'upstream'
        ? `<span data-tooltip="Executed natively via installed upstream Python package" style="padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:0.04em;background:rgba(16,185,129,0.18);color:#34d399;border:1px solid rgba(52,211,153,0.42);">UPSTREAM ${escapeHtml(this.resultData.engine_requested.toUpperCase())} ${escapeHtml(this.resultData.upstream_version ?? '')}</span>`
        : `<span data-tooltip="${escapeHtml(this.resultData.fallback_reason ?? 'Built-in symplectic Analytical Preview engine')}" style="padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:0.04em;background:rgba(245,158,11,0.16);color:#fbbf24;border:1px solid rgba(251,191,36,0.42);">Analytical Preview (${escapeHtml(this.resultData.engine_requested)})</span>`
      : `<span data-tooltip="Ready to execute" style="padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(148,163,184,0.14);color:#cbd5e1;border:1px solid rgba(148,163,184,0.28);">STANDBY</span>`;

    const libStrip = (this.statusData?.libraries ?? [])
      .map((lib) => {
        const dotColor = lib.installed ? '#34d399' : '#64748b';
        const tip = lib.installed
          ? `${lib.name} ${lib.version ?? ''} installed: ${lib.role}`
          : `${lib.name} not installed (${lib.install_hint})`;
        return `<span data-tooltip="${escapeHtml(tip)}" style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:7px;font-size:11px;font-family:${UI_MONO};background:rgba(15,23,42,0.68);border:1px solid rgba(148,163,184,0.18);color:${lib.installed ? '#e2e8f0' : '#94a3b8'};"><span style="width:7px;height:7px;border-radius:50%;background:${dotColor};display:inline-block;"></span>${escapeHtml(lib.name)}${lib.version ? ` ${escapeHtml(lib.version)}` : ''}</span>`;
      })
      .join('');

    const engineButtons = DYNAMICS_ENGINES.map((eng) => {
      const active = this.requestState.engine === eng.id;
      return `<button type="button" data-udw-engine="${eng.id}" data-tooltip="${escapeHtml(eng.tagline)}" style="padding:6px 9px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid ${active ? 'rgba(56,189,248,0.65)' : 'rgba(148,163,184,0.2)'};background:${active ? 'rgba(56,189,248,0.18)' : 'rgba(15,23,42,0.55)'};color:${active ? '#e0f2fe' : '#cbd5e1'};">${escapeHtml(eng.label)}</button>`;
    }).join('');

    const workflows: { id: DynamicsWorkflowId; label: string; tip: string }[] = [
      { id: 'orbit', label: 'Orbits', tip: 'Integrate 6D Galactocentric orbits' },
      { id: 'actions', label: 'Actions', tip: 'Compute (Jr, Lz, Jz) action-angle coordinates' },
      { id: 'stream', label: 'Tidal Stream', tip: 'Generate leading/trailing Lagrange-point stream' },
      { id: 'potential', label: 'Potential', tip: 'Decompose multi-component rotation curve Vc(R)' },
      { id: 'hmf', label: 'HMF / c(M)', tip: 'Compute Halo Mass Function & concentration-mass relation' },
      { id: 'fit', label: 'Fit Vc(R)', tip: 'Fit halo potential parameters to rotation curve via emcee / dynesty' },
    ];
    const workflowButtons = workflows
      .map((wf) => {
        const active = this.requestState.workflow === wf.id;
        return `<button type="button" data-udw-wf="${wf.id}" data-tooltip="${escapeHtml(wf.tip)}" style="padding:6px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid ${active ? 'rgba(52,211,153,0.65)' : 'rgba(148,163,184,0.2)'};background:${active ? 'rgba(16,185,129,0.18)' : 'rgba(15,23,42,0.55)'};color:${active ? '#d1fae5' : '#cbd5e1'};">${escapeHtml(wf.label)}</button>`;
      })
      .join('');

    const componentCards = this.requestState.potential_components
      .map(
        (comp, idx) => `
      <div style="padding:8px 10px;border-radius:10px;background:rgba(15,23,42,0.62);border:1px solid rgba(148,163,184,0.18);display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span style="font-size:12px;font-weight:700;color:#e2e8f0;text-transform:uppercase;letter-spacing:0.04em;">${escapeHtml(comp.name || comp.kind)}</span>
          <span style="font-size:11px;font-family:${UI_MONO};color:#94a3b8;">${escapeHtml(comp.kind)}</span>
          ${
            this.requestState.potential_components.length > 1
              ? `<button type="button" data-udw-remove-comp="${idx}" data-tooltip="Remove potential component" style="background:transparent;border:none;color:#f87171;cursor:pointer;font-size:12px;font-weight:700;">Remove</button>`
              : ''
          }
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">
          <label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Mass (10¹⁰ M☉)
            <input type="number" step="0.1" min="0.01" data-udw-comp-mass="${idx}" value="${(comp.mass_msun / 1e10).toFixed(2)}" style="padding:4px 6px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};font-size:11px;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Scale a (kpc)
            <input type="number" step="0.1" min="0.05" data-udw-comp-a="${idx}" value="${comp.scale_a_kpc}" style="padding:4px 6px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};font-size:11px;" />
          </label>
          ${
            comp.kind === 'miyamoto_nagai'
              ? `<label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Scale b (kpc)
                  <input type="number" step="0.05" min="0.01" max="100" data-udw-comp-b="${idx}" value="${comp.scale_b_kpc}" style="padding:4px 6px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};font-size:11px;" />
                </label>`
              : ''
          }
          ${
            comp.kind === 'nfw'
              ? `<label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Concentration c
                  <input type="number" step="0.5" min="1" max="100" data-udw-comp-conc="${idx}" value="${comp.concentration ?? 12}" style="padding:4px 6px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};font-size:11px;" />
                </label>`
              : ''
          }
        </div>
      </div>`,
      )
      .join('');

    const step2Body =
      this.requestState.workflow === 'hmf'
        ? `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;">
        <label style="display:flex;flex-direction:column;gap:3px;color:#cbd5e1;">Redshift z
          <input type="number" step="0.1" min="0" max="15" id="udw-cosmo-z" value="${this.requestState.cosmology.z}" style="padding:5px 8px;border-radius:7px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
        </label>
        <label style="display:flex;flex-direction:column;gap:3px;color:#cbd5e1;">HMF Model
          <select id="udw-cosmo-model" style="padding:5px 8px;border-radius:7px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);">
            <option value="tinker08" ${this.requestState.cosmology.hmf_model === 'tinker08' ? 'selected' : ''}>Tinker et al. (2008)</option>
            <option value="sheth99" ${this.requestState.cosmology.hmf_model === 'sheth99' ? 'selected' : ''}>Sheth &amp; Tormen (1999)</option>
            <option value="watson13" ${this.requestState.cosmology.hmf_model === 'watson13' ? 'selected' : ''}>Watson et al. (2013)</option>
            <option value="press74" ${this.requestState.cosmology.hmf_model === 'press74' ? 'selected' : ''}>Press &amp; Schechter (1974)</option>
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:3px;color:#cbd5e1;">Mass Definition (mdef)
          <select id="udw-cosmo-mdef" style="padding:5px 8px;border-radius:7px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);">
            <option value="200m" ${this.requestState.cosmology.mdef === '200m' ? 'selected' : ''}>200m (Mean)</option>
            <option value="200c" ${this.requestState.cosmology.mdef === '200c' ? 'selected' : ''}>200c (Critical)</option>
            <option value="vir" ${this.requestState.cosmology.mdef === 'vir' ? 'selected' : ''}>vir (Virial)</option>
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:3px;color:#cbd5e1;">log₁₀(M_min / M☉)
          <input type="number" step="0.2" min="6" max="15" id="udw-cosmo-mmin" value="${this.requestState.cosmology.log10_m_min}" style="padding:5px 8px;border-radius:7px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
        </label>
        <label style="display:flex;flex-direction:column;gap:3px;color:#cbd5e1;">log₁₀(M_max / M☉)
          <input type="number" step="0.2" min="9" max="17" id="udw-cosmo-mmax" value="${this.requestState.cosmology.log10_m_max}" style="padding:5px 8px;border-radius:7px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
        </label>
      </div>`
        : `
      <div style="display:flex;flex-direction:column;gap:7px;">
        ${componentCards}
        <button type="button" id="udw-add-comp" data-tooltip="Append an additional Plummer or NFW potential component" style="padding:6px 10px;border-radius:8px;font-size:12px;font-weight:600;background:rgba(56,189,248,0.12);color:#7dd3fc;border:1px dashed rgba(56,189,248,0.45);cursor:pointer;">Add Potential Component</button>
      </div>`;

    const tabs: { id: DynamicsCanvasTabId; label: string }[] = [
      { id: 'orbit', label: 'Orbit / Stream' },
      { id: 'actions', label: 'Action Space (Lz, Jr)' },
      { id: 'rotation', label: 'Rotation Curve Vc(R)' },
      { id: 'hmf', label: 'HMF & c200(M)' },
      { id: 'script', label: 'Reproducible Python' },
    ];
    const tabHtml = tabs
      .map((t) => {
        const active = this.activeTab === t.id;
        return `<button type="button" data-udw-tab="${t.id}" style="padding:7px 12px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid ${active ? 'rgba(56,189,248,0.6)' : 'transparent'};background:${active ? 'rgba(56,189,248,0.16)' : 'transparent'};color:${active ? '#f0f9ff' : '#94a3b8'};">${escapeHtml(t.label)}</button>`;
      })
      .join('');

    const sum = this.resultData?.summary;
    const kpiHtml = sum
      ? `
      <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;">
        <div style="padding:9px 12px;border-radius:10px;background:rgba(15,23,42,0.72);border:1px solid rgba(148,163,184,0.18);">
          <div style="font-size:11px;color:#94a3b8;">Vc(8.1 kpc)</div>
          <div style="font-size:16px;font-weight:700;font-family:${UI_MONO};color:#f8fafc;">${sum.v_circ_solar_kms.toFixed(1)} km/s</div>
        </div>
        <div style="padding:9px 12px;border-radius:10px;background:rgba(15,23,42,0.72);border:1px solid rgba(148,163,184,0.18);">
          <div style="font-size:11px;color:#94a3b8;">Max Energy Drift</div>
          <div style="font-size:16px;font-weight:700;font-family:${UI_MONO};color:#34d399;">${sum.max_energy_drift_rel.toExponential(1)}</div>
        </div>
        <div style="padding:9px 12px;border-radius:10px;background:rgba(15,23,42,0.72);border:1px solid rgba(148,163,184,0.18);">
          <div style="font-size:11px;color:#94a3b8;">Median Lz / Jr</div>
          <div style="font-size:15px;font-weight:700;font-family:${UI_MONO};color:#38bdf8;">${sum.median_lz_kpc_kms.toFixed(0)} / ${sum.median_jr_kpc_kms.toFixed(1)}</div>
        </div>
        <div style="padding:9px 12px;border-radius:10px;background:rgba(15,23,42,0.72);border:1px solid rgba(148,163,184,0.18);">
          <div style="font-size:11px;color:#94a3b8;">${this.requestState.workflow === 'hmf' ? 'HMF Mass Bins' : this.requestState.workflow === 'stream' ? 'Stream Span' : 'Integrated Orbits'}</div>
          <div style="font-size:16px;font-weight:700;font-family:${UI_MONO};color:#fbbf24;">${this.requestState.workflow === 'hmf' ? `${sum.n_hmf_bins} bins` : this.requestState.workflow === 'stream' ? `${sum.stream_span_kpc.toFixed(1)} kpc` : `${sum.n_orbits} orbits`}</div>
        </div>
      </div>`
      : '';

    const stageContent =
      this.activeTab === 'script'
        ? `<pre style="flex:1;margin:0;padding:14px;border-radius:12px;background:#070c16;border:1px solid rgba(148,163,184,0.2);color:#e2e8f0;font-family:${UI_MONO};font-size:12px;line-height:1.55;overflow:auto;white-space:pre-wrap;">${escapeHtml(this.resultData?.reproducible_script ?? '# Run a workflow to generate the reproducible upstream Python script.')}</pre>`
        : `
      <div id="udw-canvas-wrap" style="position:relative;flex:1;min-height:320px;border-radius:12px;background:#070c16;border:1px solid rgba(148,163,184,0.2);overflow:hidden;">
        <canvas role="img" id="udw-canvas" style="width:100%;height:100%;display:block;" aria-label="Upstream Dynamics Workbench udw plot"></canvas>
        ${
          this.activeTab === 'orbit'
            ? `<div style="position:absolute;top:10px;right:10px;display:flex;gap:6px;">
                <button type="button" data-udw-proj="xy" style="padding:4px 9px;border-radius:6px;font-size:11px;font-weight:600;cursor:pointer;border:1px solid ${this.orbitProjection === 'xy' ? '#38bdf8' : 'rgba(148,163,184,0.3)'};background:${this.orbitProjection === 'xy' ? 'rgba(56,189,248,0.22)' : 'rgba(15,23,42,0.82)'};color:#f8fafc;">X-Y Plane</button>
                <button type="button" data-udw-proj="rz" style="padding:4px 9px;border-radius:6px;font-size:11px;font-weight:600;cursor:pointer;border:1px solid ${this.orbitProjection === 'rz' ? '#38bdf8' : 'rgba(148,163,184,0.3)'};background:${this.orbitProjection === 'rz' ? 'rgba(56,189,248,0.22)' : 'rgba(15,23,42,0.82)'};color:#f8fafc;">R-Z Meridional</button>
              </div>`
            : ''
        }
      </div>`;

    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid rgba(148,163,184,0.18);background:rgba(15,23,42,0.6);">
        <div style="display:flex;align-items:center;gap:12px;min-width:0;">
          <span style="display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;flex-shrink:0;">${getLabGlassIcon('upstream-dynamics-workbench', 28)}</span>
          <div style="min-width:0;">
            <div style="font-size:15px;font-weight:700;color:#f8fafc;">Upstream Galactic Dynamics &amp; Dark Matter Halo Workbench</div>
            <div style="font-size:12px;color:#94a3b8;">Agama | galax | gala | galpy | halox | colossus</div>
          </div>
          ${modeBadge}
        </div>
        <button type="button" id="udw-close" data-tooltip="Close workbench (Esc)" aria-label="Close workbench" style="padding:6px 12px;border-radius:8px;background:rgba(148,163,184,0.14);color:#f1f5f9;border:1px solid rgba(148,163,184,0.25);cursor:pointer;font-size:12px;font-weight:600;">Close</button>
      </div>

      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 18px;border-bottom:1px solid rgba(148,163,184,0.14);background:rgba(9,15,26,0.6);">
        <span style="font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:0.05em;margin-right:4px;">Probed Environment</span>
        ${libStrip || '<span style="font-size:11px;color:#94a3b8;">Probing Python packages...</span>'}
        ${(() => {
          const activeLib = this.statusData?.libraries.find((l) => l.name === this.requestState.engine);
          if (activeLib?.installed) return '';
          const grp = dynamicsEnvGroupForEngine(this.requestState.engine);
          const label = this.isInstallingEnv
            ? (this.installProgressNote ?? 'Installing...')
            : grp
              ? `Install ${this.requestState.engine} (uv ${grp})`
              : `Install ${this.requestState.engine}`;
          const tip = grp
            ? `One-click uv install of managed '${grp}' environment containing ${this.requestState.engine}`
            : `Install optional upstream Python package '${this.requestState.engine}'`;
          return `<button type="button" id="udw-install-env" ${this.isInstallingEnv ? 'disabled' : ''} data-tooltip="${escapeHtml(tip)}" style="margin-left:auto;padding:4px 10px;border-radius:7px;font-size:11px;font-weight:700;cursor:pointer;background:rgba(14,165,233,0.18);color:#bae6fd;border:1px solid rgba(56,189,248,0.45);">${escapeHtml(label)}</button>`;
        })()}
      </div>

      ${
        this.errorBanner
          ? `<div role="alert" style="margin:10px 18px 0;padding:8px 12px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid rgba(248,113,113,0.45);color:#fecaca;font-size:12px;">${escapeHtml(this.errorBanner)}</div>`
          : ''
      }

      <div style="flex:1;display:grid;grid-template-columns:360px minmax(0,1fr);min-height:0;overflow:hidden;">
        <aside style="padding:14px 16px;border-right:1px solid rgba(148,163,184,0.16);overflow-y:auto;display:flex;flex-direction:column;gap:14px;background:rgba(9,15,26,0.42);">
          <section style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:11px;font-weight:700;color:#7dd3fc;text-transform:uppercase;letter-spacing:0.06em;">Step 1: Engine &amp; Workflow</div>
            <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;">${engineButtons}</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">${workflowButtons}</div>
            <div style="display:flex;flex-wrap:wrap;gap:5px;">
              <button type="button" data-udw-preset="mw_solar_actions" style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(148,163,184,0.12);color:#e2e8f0;border:1px solid rgba(148,163,184,0.22);cursor:pointer;">MW Actions</button>
              <button type="button" data-udw-preset="gd1_tidal_stream" style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(148,163,184,0.12);color:#e2e8f0;border:1px solid rgba(148,163,184,0.22);cursor:pointer;">GD-1 Stream</button>
              <button type="button" data-udw-preset="halo_eccentric_fan" style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(148,163,184,0.12);color:#e2e8f0;border:1px solid rgba(148,163,184,0.22);cursor:pointer;">Halo Fan</button>
              <button type="button" data-udw-preset="planck18_tinker08_hmf" style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(148,163,184,0.12);color:#e2e8f0;border:1px solid rgba(148,163,184,0.22);cursor:pointer;">Planck18 HMF</button>
            </div>
          </section>

          <section style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:11px;font-weight:700;color:#7dd3fc;text-transform:uppercase;letter-spacing:0.06em;">Step 2: ${this.requestState.workflow === 'hmf' ? 'Cosmology &amp; HMF Grid' : 'Multi-Component Potential'}</div>
            ${step2Body}
          </section>

          <section style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:11px;font-weight:700;color:#7dd3fc;text-transform:uppercase;letter-spacing:0.06em;">Step 3: Initial Conditions &amp; Run</div>
            <div style="display:flex;gap:6px;">
              <input type="text" id="udw-ic-path" aria-label="Initial conditions CSV or FITS file path" placeholder="/path/to/stars.csv or .fits" value="${escapeHtml(this.icPathInputValue)}" style="flex:1;min-width:0;padding:6px 8px;border-radius:7px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};font-size:11px;" />
              <select id="udw-ic-frame" aria-label="Initial conditions coordinate frame" data-tooltip="Coordinate convention for IC table" style="padding:6px 6px;border-radius:7px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-size:11px;">
                <option value="auto" ${this.icFrameValue === 'auto' ? 'selected' : ''}>Auto</option>
                <option value="cartesian" ${this.icFrameValue === 'cartesian' ? 'selected' : ''}>Cartesian</option>
                <option value="icrs" ${this.icFrameValue === 'icrs' ? 'selected' : ''}>ICRS</option>
                <option value="rotation_curve" ${this.icFrameValue === 'rotation_curve' ? 'selected' : ''}>Rotation Curve</option>
              </select>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" id="udw-load-ic" ${this.isLoadingIc ? 'disabled' : ''} data-tooltip="Load path-confined local CSV or FITS initial conditions" style="flex:1;padding:7px 10px;border-radius:8px;font-size:12px;font-weight:600;background:rgba(148,163,184,0.16);color:#f1f5f9;border:1px solid rgba(148,163,184,0.28);cursor:pointer;">${this.isLoadingIc ? 'Loading IC...' : 'Load Local Path'}</button>
              <label for="udw-upload-ic-file" data-tooltip="Upload CSV, TSV, or DAT initial conditions or rotation-curve observations from your computer" style="padding:7px 10px;border-radius:8px;font-size:12px;font-weight:600;background:rgba(14,165,233,0.18);color:#bae6fd;border:1px solid rgba(56,189,248,0.35);cursor:pointer;">Upload CSV</label>
              <input type="file" id="udw-upload-ic-file" accept=".csv,.tsv,.dat,.txt" style="display:none;" />
            </div>
            <div style="font-size:11px;color:#94a3b8;">${escapeHtml(this.icLoadSummary)}</div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">
              <label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Integration (Gyr)
                <input type="number" id="udw-tmax" step="0.1" min="0.05" max="10" value="${this.requestState.t_max_gyr}" style="padding:5px 7px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
              </label>
              <label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Steps
                <input type="number" id="udw-nsteps" step="20" min="32" max="2000" value="${this.requestState.n_steps}" style="padding:5px 7px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
              </label>
              ${
                this.requestState.workflow === 'stream'
                  ? `<label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Stream Particles
                      <input type="number" id="udw-stream-particles" step="20" min="20" max="1000" value="${this.requestState.n_stream_particles}" style="padding:5px 7px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
                    </label>
                    <label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Progenitor Mass (M☉)
                      <input type="number" id="udw-prog-mass" step="1000" min="100" max="100000000000" value="${this.requestState.progenitor_mass_msun}" style="padding:5px 7px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
                    </label>`
                  : ''
              }
              ${
                this.requestState.workflow === 'fit'
                  ? `<label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">MCMC Walkers (emcee)
                      <input type="number" id="udw-nwalkers" step="4" min="8" max="128" value="${this.requestState.n_walkers ?? 24}" style="padding:5px 7px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
                    </label>
                    <label style="display:flex;flex-direction:column;gap:2px;color:#cbd5e1;">Live Points (dynesty)
                      <input type="number" id="udw-nlive" step="10" min="40" max="250" value="${this.requestState.n_live ?? 80}" style="padding:5px 7px;border-radius:6px;background:#090f1a;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);font-family:${UI_MONO};" />
                    </label>`
                  : ''
              }
            </div>

            <button type="button" id="udw-run" ${this.isRunning ? 'disabled' : ''} style="padding:10px 14px;border-radius:10px;font-size:13px;font-weight:700;background:linear-gradient(135deg,#0284c7,#2563eb);color:#ffffff;border:1px solid rgba(125,211,252,0.5);cursor:pointer;box-shadow:0 8px 22px rgba(2,132,199,0.34);">${this.isRunning ? 'Computing Dynamics...' : 'Run Dynamics Workbench'}</button>
          </section>
        </aside>

        <main style="padding:14px 16px;display:flex;flex-direction:column;gap:12px;min-width:0;min-height:0;overflow:hidden;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">${tabHtml}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" id="udw-export-py" data-tooltip="Download reproducible upstream Python script" style="padding:6px 10px;border-radius:8px;font-size:11px;font-weight:600;background:rgba(15,23,42,0.75);color:#e2e8f0;border:1px solid rgba(148,163,184,0.26);cursor:pointer;">Export .py</button>
              <button type="button" id="udw-export-csv" data-tooltip="Download computed orbits, actions, stream, or HMF as CSV" style="padding:6px 10px;border-radius:8px;font-size:11px;font-weight:600;background:rgba(15,23,42,0.75);color:#e2e8f0;border:1px solid rgba(148,163,184,0.26);cursor:pointer;">Export .csv</button>
              <button type="button" id="udw-export-bib" data-tooltip="Download BibTeX citation for selected upstream library" style="padding:6px 10px;border-radius:8px;font-size:11px;font-weight:600;background:rgba(15,23,42,0.75);color:#e2e8f0;border:1px solid rgba(148,163,184,0.26);cursor:pointer;">Export .bib</button>
              <button type="button" id="udw-export-prov" data-tooltip="Download execution provenance JSON with engine mode and step attribution" style="padding:6px 10px;border-radius:8px;font-size:11px;font-weight:600;background:rgba(15,23,42,0.75);color:#e2e8f0;border:1px solid rgba(148,163,184,0.26);cursor:pointer;">Export provenance.json</button>
              <button type="button" id="udw-export-png" data-tooltip="Download current canvas figure as PNG" style="padding:6px 10px;border-radius:8px;font-size:11px;font-weight:600;background:rgba(15,23,42,0.75);color:#e2e8f0;border:1px solid rgba(148,163,184,0.26);cursor:pointer;">Export .png</button>
            </div>
          </div>

          ${kpiHtml}
          ${
            this.resultData?.fit_result
              ? `<div id="udw-fit-summary" style="padding:8px 12px;border-radius:10px;background:rgba(16,185,129,0.12);border:1px solid rgba(52,211,153,0.35);color:#d1fae5;font-size:12px;font-family:${UI_MONO};">
                  <strong>Posterior Fit (${escapeHtml(String(this.resultData.fit_result.sampler ?? this.resultData.engine_used))}):</strong>
                  ${Object.entries(this.resultData.fit_result)
                    .filter(([k, v]) => k !== 'sampler' && (typeof v === 'number' || typeof v === 'string'))
                    .slice(0, 6)
                    .map(([k, v]) => `${escapeHtml(k)}=${typeof v === 'number' ? Number(v).toPrecision(4) : escapeHtml(String(v))}`)
                    .join(' | ')}
                </div>`
              : ''
          }
          ${stageContent}
        </main>
      </div>
    `;

    this.bindEvents(panel);
  }

  private bindEvents(panel: HTMLDivElement): void {
    panel.querySelector('#udw-close')?.addEventListener('click', () => this.close());
    panel.querySelector('#udw-install-env')?.addEventListener('click', () => {
      void this.installActiveEngineEnv();
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-udw-engine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.requestState.engine = btn.dataset.udwEngine as DynamicsEngineId;
        this.renderShell();
        this.renderCanvas();
      });
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-udw-wf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.requestState.workflow = btn.dataset.udwWf as DynamicsWorkflowId;
        this.renderShell();
        this.renderCanvas();
      });
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-udw-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = resolveDynamicsPresetRequest(btn.dataset.udwPreset ?? '');
        if (preset) {
          this.requestState = preset;
          this.icLoadSummary = `Loaded preset (${preset.initial_conditions.length} orbits)`;
          void this.runDynamics();
        }
      });
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-udw-remove-comp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.udwRemoveComp);
        if (Number.isInteger(idx) && this.requestState.potential_components.length > 1) {
          this.requestState.potential_components.splice(idx, 1);
          this.renderShell();
          this.renderCanvas();
        }
      });
    });

    panel.querySelectorAll<HTMLInputElement>('[data-udw-comp-mass]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.udwCompMass);
        const val = Number(inp.value);
        if (Number.isFinite(val) && val > 0 && this.requestState.potential_components[idx]) {
          this.requestState.potential_components[idx].mass_msun = val * 1e10;
        }
      });
    });

    panel.querySelectorAll<HTMLInputElement>('[data-udw-comp-a]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.udwCompA);
        const val = Number(inp.value);
        if (Number.isFinite(val) && val > 0 && this.requestState.potential_components[idx]) {
          this.requestState.potential_components[idx].scale_a_kpc = val;
        }
      });
    });

    panel.querySelectorAll<HTMLInputElement>('[data-udw-comp-b]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.udwCompB);
        const val = Number(inp.value);
        if (Number.isFinite(val) && val >= 0 && this.requestState.potential_components[idx]) {
          this.requestState.potential_components[idx].scale_b_kpc = val;
        }
      });
    });

    panel.querySelectorAll<HTMLInputElement>('[data-udw-comp-conc]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.udwCompConc);
        const val = Number(inp.value);
        if (
          Number.isFinite(val) &&
          val >= 1 &&
          val <= 100 &&
          this.requestState.potential_components[idx]
        ) {
          this.requestState.potential_components[idx].concentration = val;
        }
      });
    });

    panel.querySelector('#udw-add-comp')?.addEventListener('click', () => {
      if (this.requestState.potential_components.length < 8) {
        this.requestState.potential_components.push({
          name: `plummer_${this.requestState.potential_components.length + 1}`,
          kind: 'plummer',
          mass_msun: 5.0e9,
          scale_a_kpc: 1.5,
          scale_b_kpc: 0.0,
        });
        this.renderShell();
        this.renderCanvas();
      }
    });

    const cosmoZ = panel.querySelector('#udw-cosmo-z') as HTMLInputElement | null;
    cosmoZ?.addEventListener('change', () => {
      const v = Number(cosmoZ.value);
      if (Number.isFinite(v) && v >= 0 && v <= 15) this.requestState.cosmology.z = v;
    });
    const cosmoModel = panel.querySelector('#udw-cosmo-model') as HTMLSelectElement | null;
    cosmoModel?.addEventListener('change', () => {
      this.requestState.cosmology.hmf_model = cosmoModel.value as CosmologySpec['hmf_model'];
    });
    const cosmoMdef = panel.querySelector('#udw-cosmo-mdef') as HTMLSelectElement | null;
    cosmoMdef?.addEventListener('change', () => {
      this.requestState.cosmology.mdef = cosmoMdef.value as CosmologySpec['mdef'];
    });
    const cosmoMin = panel.querySelector('#udw-cosmo-mmin') as HTMLInputElement | null;
    cosmoMin?.addEventListener('change', () => {
      const v = Number(cosmoMin.value);
      if (Number.isFinite(v)) this.requestState.cosmology.log10_m_min = v;
    });
    const cosmoMax = panel.querySelector('#udw-cosmo-mmax') as HTMLInputElement | null;
    cosmoMax?.addEventListener('change', () => {
      const v = Number(cosmoMax.value);
      if (Number.isFinite(v)) this.requestState.cosmology.log10_m_max = v;
    });

    const icPath = panel.querySelector('#udw-ic-path') as HTMLInputElement | null;
    icPath?.addEventListener('input', () => {
      this.icPathInputValue = icPath.value;
    });
    const icFrame = panel.querySelector('#udw-ic-frame') as HTMLSelectElement | null;
    icFrame?.addEventListener('change', () => {
      this.icFrameValue = icFrame.value as 'auto' | 'cartesian' | 'icrs' | 'rotation_curve';
    });

    panel.querySelector('#udw-load-ic')?.addEventListener('click', () => {
      void this.loadInitialConditions();
    });

    const uploadInput = panel.querySelector('#udw-upload-ic-file') as HTMLInputElement | null;
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) {
        void this.uploadInitialConditionsFile(file);
        uploadInput.value = '';
      }
    });

    const tmax = panel.querySelector('#udw-tmax') as HTMLInputElement | null;
    tmax?.addEventListener('change', () => {
      const v = Number(tmax.value);
      if (Number.isFinite(v) && v >= 0.05 && v <= 10) this.requestState.t_max_gyr = v;
    });
    const nsteps = panel.querySelector('#udw-nsteps') as HTMLInputElement | null;
    nsteps?.addEventListener('change', () => {
      const v = Math.round(Number(nsteps.value));
      if (Number.isFinite(v) && v >= 32 && v <= 2000) this.requestState.n_steps = v;
    });
    const streamParticles = panel.querySelector('#udw-stream-particles') as HTMLInputElement | null;
    streamParticles?.addEventListener('change', () => {
      const v = Math.round(Number(streamParticles.value));
      if (Number.isFinite(v) && v >= 20 && v <= 1000) {
        this.requestState.n_stream_particles = v;
      }
    });
    const progMass = panel.querySelector('#udw-prog-mass') as HTMLInputElement | null;
    progMass?.addEventListener('change', () => {
      const v = Number(progMass.value);
      if (Number.isFinite(v) && v >= 1e2 && v <= 1e11) {
        this.requestState.progenitor_mass_msun = v;
      }
    });
    const nWalkers = panel.querySelector('#udw-nwalkers') as HTMLInputElement | null;
    nWalkers?.addEventListener('change', () => {
      const v = Math.round(Number(nWalkers.value));
      if (Number.isFinite(v) && v >= 8 && v <= 128) {
        this.requestState.n_walkers = v;
      }
    });
    const nLive = panel.querySelector('#udw-nlive') as HTMLInputElement | null;
    nLive?.addEventListener('change', () => {
      const v = Math.round(Number(nLive.value));
      if (Number.isFinite(v) && v >= 40 && v <= 250) {
        this.requestState.n_live = v;
      }
    });

    panel.querySelector('#udw-run')?.addEventListener('click', () => {
      void this.runDynamics();
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-udw-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.udwTab as DynamicsCanvasTabId;
        this.renderShell();
        this.renderCanvas();
      });
    });

    panel.querySelectorAll<HTMLButtonElement>('[data-udw-proj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.orbitProjection = btn.dataset.udwProj as 'xy' | 'rz';
        this.renderShell();
        this.renderCanvas();
      });
    });

    panel.querySelector('#udw-export-py')?.addEventListener('click', () => {
      if (!this.resultData) return;
      triggerBlobDownload(
        new Blob([this.resultData.reproducible_script], { type: 'text/x-python' }),
        `halosight_${this.resultData.engine_requested}_${this.resultData.workflow}.py`,
      );
      this.opts.onNotify?.('Exported Python script');
    });

    panel.querySelector('#udw-export-csv')?.addEventListener('click', () => {
      if (!this.resultData) return;
      triggerBlobDownload(
        new Blob([formatDynamicsResultsCsv(this.resultData)], { type: 'text/csv' }),
        `halosight_${this.resultData.engine_requested}_${this.resultData.workflow}.csv`,
      );
      this.opts.onNotify?.('Exported CSV table');
    });

    panel.querySelector('#udw-export-bib')?.addEventListener('click', () => {
      if (!this.resultData) return;
      triggerBlobDownload(
        new Blob([this.resultData.bibtex], { type: 'application/x-bibtex' }),
        `halosight_${this.resultData.engine_requested}.bib`,
      );
      this.opts.onNotify?.('Exported BibTeX citation');
    });

    panel.querySelector('#udw-export-prov')?.addEventListener('click', () => {
      if (!this.resultData) return;
      const prov = {
        engine_requested: this.resultData.engine_requested,
        engine_used: this.resultData.engine_used,
        engine_mode: this.resultData.engine_mode,
        engine_label:
          this.resultData.engine_label ??
          (this.resultData.engine_mode === 'upstream'
            ? `${this.resultData.engine_requested} ${this.resultData.upstream_version ?? ''}`.trim()
            : 'Analytical Preview (HaloSight built-in)'),
        engine_steps: this.resultData.engine_steps ?? [],
        upstream_version: this.resultData.upstream_version,
        fallback_reason: this.resultData.fallback_reason,
        workflow: this.resultData.workflow,
        summary: this.resultData.summary,
      };
      triggerBlobDownload(
        new Blob([JSON.stringify(prov, null, 2)], { type: 'application/json' }),
        `halosight_${this.resultData.engine_requested}_${this.resultData.workflow}_provenance.json`,
      );
      this.opts.onNotify?.('Exported provenance.json');
    });

    panel.querySelector('#udw-export-png')?.addEventListener('click', () => {
      const canvas = panel.querySelector('#udw-canvas') as HTMLCanvasElement | null;
      if (!canvas) return;
      canvas.toBlob((blob) => {
        if (blob) {
          triggerBlobDownload(blob, `halosight_dynamics_${this.activeTab}.png`);
          this.opts.onNotify?.('Exported PNG figure');
        }
      });
    });

    const wrap = panel.querySelector('#udw-canvas-wrap') as HTMLDivElement | null;
    if (wrap) {
      this.resizeObserver = observeElementResize(wrap, () => this.renderCanvas());
    }
  }

  private renderCanvas(): void {
    if (this.activeTab === 'script') return;
    const canvas = this.overlay?.querySelector('#udw-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    const setup = prepareHiDpiCanvas(canvas, { fallbackW: 640, fallbackH: 360 });
    if (!setup) return;
    const { ctx, w, h } = setup;

    ctx.fillStyle = '#070c16';
    ctx.fillRect(0, 0, w, h);

    if (!this.resultData) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Click Run Dynamics Workbench to compute orbits, actions, or HMF', w / 2, h / 2);
      return;
    }

    if (this.activeTab === 'orbit') {
      this.drawOrbitCanvas(ctx, w, h, this.resultData);
    } else if (this.activeTab === 'actions') {
      this.drawActionsCanvas(ctx, w, h, this.resultData);
    } else if (this.activeTab === 'rotation') {
      this.drawRotationCanvas(ctx, w, h, this.resultData);
    } else if (this.activeTab === 'hmf') {
      this.drawHmfCanvas(ctx, w, h, this.resultData);
    }
  }

  private drawOrbitCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    data: UpstreamDynamicsRunResponse,
  ): void {
    const pad = { l: 58, r: 24, t: 34, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xs: number[] = [];
    const ys: number[] = [];
    for (const orb of data.orbits) {
      for (let i = 0; i < orb.x_kpc.length; i++) {
        if (this.orbitProjection === 'xy') {
          xs.push(orb.x_kpc[i]);
          ys.push(orb.y_kpc[i]);
        } else {
          xs.push(Math.hypot(orb.x_kpc[i], orb.y_kpc[i]));
          ys.push(orb.z_kpc[i]);
        }
      }
    }
    for (const p of data.stream) {
      if (this.orbitProjection === 'xy') {
        xs.push(p.x_kpc);
        ys.push(p.y_kpc);
      } else {
        xs.push(Math.hypot(p.x_kpc, p.y_kpc));
        ys.push(p.z_kpc);
      }
    }
    if (xs.length === 0) return;

    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = Math.max(maxX - minX, 2.0);
    const spanY = Math.max(maxY - minY, 2.0);
    const x0 = minX - spanX * 0.08;
    const x1 = maxX + spanX * 0.08;
    const y0 = minY - spanY * 0.08;
    const y1 = maxY + spanY * 0.08;

    const toPx = (vx: number) => pad.l + ((vx - x0) / (x1 - x0)) * pw;
    const toPy = (vy: number) => pad.t + (1 - (vy - y0) / (y1 - y0)) * ph;

    this.drawAxesGrid(
      ctx,
      pad,
      pw,
      ph,
      x0,
      x1,
      y0,
      y1,
      this.orbitProjection === 'xy' ? 'X (kpc)' : 'R_cyl (kpc)',
      this.orbitProjection === 'xy' ? 'Y (kpc)' : 'Z (kpc)',
      this.orbitProjection === 'xy' ? 'Galactocentric X-Y Trajectory' : 'Meridional R-Z Trajectory',
    );

    // Galactic center marker
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(toPx(0), toPy(0), 3.5, 0, Math.PI * 2);
    ctx.fill();

    data.orbits.forEach((orb, idx) => {
      ctx.strokeStyle = ORBIT_PALETTE[idx % ORBIT_PALETTE.length];
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let i = 0; i < orb.x_kpc.length; i++) {
        const px = toPx(
          this.orbitProjection === 'xy' ? orb.x_kpc[i] : Math.hypot(orb.x_kpc[i], orb.y_kpc[i]),
        );
        const py = toPy(this.orbitProjection === 'xy' ? orb.y_kpc[i] : orb.z_kpc[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    });

    for (const p of data.stream) {
      const px = toPx(this.orbitProjection === 'xy' ? p.x_kpc : Math.hypot(p.x_kpc, p.y_kpc));
      const py = toPy(this.orbitProjection === 'xy' ? p.y_kpc : p.z_kpc);
      ctx.fillStyle = p.arm === 'leading' ? '#38bdf8' : '#f472b6';
      ctx.beginPath();
      ctx.arc(px, py, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawActionsCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    data: UpstreamDynamicsRunResponse,
  ): void {
    const pad = { l: 64, r: 24, t: 34, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (data.actions.length === 0) return;

    const lzs = data.actions.map((a) => a.l_z_kpc_kms);
    const jrs = data.actions.map((a) => a.j_r_kpc_kms);
    const x0 = Math.min(...lzs) - 300;
    const x1 = Math.max(...lzs) + 300;
    const y0 = 0;
    const y1 = Math.max(...jrs, 50) * 1.2;

    this.drawAxesGrid(
      ctx,
      pad,
      pw,
      ph,
      x0,
      x1,
      y0,
      y1,
      'Lz (kpc km/s)',
      'Jr (kpc km/s)',
      'Action-Angle Space (Lz vs Jr)',
    );

    const toPx = (vx: number) => pad.l + ((vx - x0) / Math.max(x1 - x0, 1)) * pw;
    const toPy = (vy: number) => pad.t + (1 - (vy - y0) / Math.max(y1 - y0, 1)) * ph;

    data.actions.forEach((a, idx) => {
      const px = toPx(a.l_z_kpc_kms);
      const py = toPy(a.j_r_kpc_kms);
      const radius = Math.min(11, Math.max(5, 4 + Math.sqrt(Math.max(a.j_z_kpc_kms, 0)) * 0.4));
      ctx.fillStyle = ORBIT_PALETTE[idx % ORBIT_PALETTE.length];
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(a.label, px + radius + 5, py + 4);
    });
  }

  private drawRotationCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    data: UpstreamDynamicsRunResponse,
  ): void {
    const pad = { l: 58, r: 24, t: 34, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const prof = data.potential_profile;
    if (prof.length === 0) return;

    const x0 = 0;
    const x1 = Math.max(...prof.map((p) => p.r_kpc));
    const y0 = 0;
    const y1 = Math.max(...prof.map((p) => p.v_circ_total_kms), 100) * 1.15;

    this.drawAxesGrid(
      ctx,
      pad,
      pw,
      ph,
      x0,
      x1,
      y0,
      y1,
      'Radius R (kpc)',
      'Circular Velocity Vc (km/s)',
      'Composite Rotation Curve Decomposition',
    );

    const toPx = (vx: number) => pad.l + ((vx - x0) / Math.max(x1 - x0, 1)) * pw;
    const toPy = (vy: number) => pad.t + (1 - (vy - y0) / Math.max(y1 - y0, 1)) * ph;

    // Total Vc
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    prof.forEach((p, i) => {
      const px = toPx(p.r_kpc);
      const py = toPy(p.v_circ_total_kms);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Per-component curves
    const compNames = Object.keys(prof[0].v_circ_components);
    compNames.forEach((cname, cidx) => {
      ctx.strokeStyle = ORBIT_PALETTE[cidx % ORBIT_PALETTE.length];
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      prof.forEach((p, i) => {
        const px = toPx(p.r_kpc);
        const py = toPy(p.v_circ_components[cname] ?? 0);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    });
  }

  private drawHmfCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    data: UpstreamDynamicsRunResponse,
  ): void {
    const pad = { l: 64, r: 24, t: 34, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (data.hmf.length === 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = `13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Switch workflow to HMF / c(M) and click Run to plot Halo Mass Function', w / 2, h / 2);
      return;
    }

    const xs = data.hmf.map((p) => p.log10_m_msun);
    const ys = data.hmf.map((p) => Math.log10(Math.max(p.dn_dlog10m_mpc3, 1e-12)));
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys) - 0.3;
    const y1 = Math.max(...ys) + 0.3;

    this.drawAxesGrid(
      ctx,
      pad,
      pw,
      ph,
      x0,
      x1,
      y0,
      y1,
      'log₁₀(M_halo / M☉)',
      'log₁₀(dn / dlog₁₀M [Mpc⁻³])',
      'Dark Matter Halo Mass Function',
    );

    const toPx = (vx: number) => pad.l + ((vx - x0) / Math.max(x1 - x0, 0.1)) * pw;
    const toPy = (vy: number) => pad.t + (1 - (vy - y0) / Math.max(y1 - y0, 0.1)) * ph;

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    data.hmf.forEach((p, i) => {
      const px = toPx(p.log10_m_msun);
      const py = toPy(Math.log10(Math.max(p.dn_dlog10m_mpc3, 1e-12)));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
  }

  private drawAxesGrid(
    ctx: CanvasRenderingContext2D,
    pad: { l: number; r: number; t: number; b: number },
    pw: number,
    ph: number,
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    xLabel: string,
    yLabel: string,
    title: string,
  ): void {
    ctx.strokeStyle = 'rgba(148,163,184,0.16)';
    ctx.lineWidth = 1;
    const nTicks = 5;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = '#94a3b8';

    for (let i = 0; i <= nTicks; i++) {
      const f = i / nTicks;
      const gx = pad.l + f * pw;
      const gy = pad.t + f * ph;
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();

      const xv = x0 + f * (x1 - x0);
      const yv = y1 - f * (y1 - y0);
      ctx.textAlign = 'center';
      ctx.fillText(xv.toFixed(1), gx, pad.t + ph + 16);
      ctx.textAlign = 'right';
      ctx.fillText(yv.toFixed(1), pad.l - 8, gy + 4);
    }

    ctx.strokeStyle = 'rgba(148,163,184,0.45)';
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(title, pad.l + pw / 2, 20);
    ctx.fillText(xLabel, pad.l + pw / 2, pad.t + ph + 34);

    ctx.save();
    ctx.translate(15, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();
  }
}
