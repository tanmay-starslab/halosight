import { triggerBlobDownload } from '../lib/exportUtils';
import { copyTextToClipboard } from '../lib/kinematics';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { escapeHtml } from '../utils/mathFormat';

export type SlurmToolkitId =
  | 'yt'
  | 'cloudy'
  | 'rascas'
  | 'powderday'
  | 'prospector'
  | 'voigtfit'
  | 'agama'
  | 'trident'
  | 'custom_python';

export interface SlurmToolkitPreset {
  id: SlurmToolkitId;
  label: string;
  description: string;
  defaultCpus: number;
  defaultMemGb: number;
  defaultWalltime: string;
  defaultGpus: number;
  defaultInputPath: string;
}

export const SLURM_TOOLKIT_PRESETS: ReadonlyArray<SlurmToolkitPreset> = [
  {
    id: 'yt',
    label: 'yt (Volumetric & AMR Analysis)',
    description: 'Parallel AMR/HDF5 projection, slice, and halo statistics with yt.',
    defaultCpus: 16,
    defaultMemGb: 64,
    defaultWalltime: '02:00:00',
    defaultGpus: 0,
    defaultInputPath: 'snapshot_099.hdf5',
  },
  {
    id: 'cloudy',
    label: 'CLOUDY (Photoionization Grid)',
    description: 'Radiative transfer and ionization balance table generation.',
    defaultCpus: 8,
    defaultMemGb: 32,
    defaultWalltime: '04:00:00',
    defaultGpus: 0,
    defaultInputPath: 'halosight_cloudy_grid',
  },
  {
    id: 'rascas',
    label: 'RASCAS (Lya Monte Carlo RT)',
    description: '3D resonant line Monte Carlo radiative transfer on adaptive meshes.',
    defaultCpus: 32,
    defaultMemGb: 128,
    defaultWalltime: '06:00:00',
    defaultGpus: 0,
    defaultInputPath: 'params_rascas.cfg',
  },
  {
    id: 'powderday',
    label: 'Powderday (Dust Radiative Transfer)',
    description: '3D dust continuum and SED radiative transfer with Hyperion and FSPS.',
    defaultCpus: 16,
    defaultMemGb: 64,
    defaultWalltime: '06:00:00',
    defaultGpus: 0,
    defaultInputPath: 'parameters_master.py',
  },
  {
    id: 'prospector',
    label: 'Prospector (Bayesian SED Inference)',
    description: 'Nested sampling / MCMC stellar population and dust SED fitting.',
    defaultCpus: 16,
    defaultMemGb: 48,
    defaultWalltime: '08:00:00',
    defaultGpus: 0,
    defaultInputPath: 'run_prospector.py',
  },
  {
    id: 'voigtfit',
    label: 'VoigtFit (Multi-Component Absorption)',
    description: 'Batch Voigt profile decomposition across sightline catalogs.',
    defaultCpus: 8,
    defaultMemGb: 24,
    defaultWalltime: '02:00:00',
    defaultGpus: 0,
    defaultInputPath: 'voigtfit.pars',
  },
  {
    id: 'agama',
    label: 'AGAMA (Galaxy Dynamics & Potentials)',
    description: 'Self-consistent multipole potentials, orbit integration, and action-angle grids.',
    defaultCpus: 16,
    defaultMemGb: 64,
    defaultWalltime: '03:00:00',
    defaultGpus: 0,
    defaultInputPath: 'run_agama_potential.py',
  },
  {
    id: 'trident',
    label: 'Trident (Synthetic CGM Sightlines)',
    description: 'Ray casting and synthetic absorption spectra generation.',
    defaultCpus: 16,
    defaultMemGb: 64,
    defaultWalltime: '02:00:00',
    defaultGpus: 0,
    defaultInputPath: 'snapshot_099.hdf5',
  },
  {
    id: 'custom_python',
    label: 'Custom Python Command',
    description: 'Run a validated workspace Python script or module under Slurm.',
    defaultCpus: 8,
    defaultMemGb: 32,
    defaultWalltime: '02:00:00',
    defaultGpus: 0,
    defaultInputPath: '',
  },
];

export interface SlurmBinariesStatus {
  squeue: boolean;
  sinfo: boolean;
  sacct: boolean;
  sbatch: boolean;
  scancel?: boolean;
}

export interface SlurmPartitionInfo {
  name: string;
  is_default?: boolean;
  availability: string;
  timelimit: string;
  nodes: number;
  idle_nodes?: number;
  state: string;
  cpus_per_node: string;
  memory_mb: string;
  gres: string;
}

export interface SlurmJobInfo {
  job_id: string;
  name: string;
  partition: string;
  state: string;
  elapsed: string;
  timelimit: string;
  nodes: number;
  cpus: number;
  nodelist_or_reason: string;
  log_available: boolean;
}

export interface SlurmRecentJobInfo {
  job_id: string;
  name: string;
  partition: string;
  state: string;
  exit_code: string;
  elapsed: string;
  log_available: boolean;
}

export interface ClusterStatusResponse {
  slurm_available: boolean;
  binaries: SlurmBinariesStatus;
  hostname: string;
  cpu_cores: number;
  ram_total_mb: number;
  ram_available_mb: number;
  workspace_jobs_dir: string;
  partitions: SlurmPartitionInfo[];
  active_jobs: SlurmJobInfo[];
  recent_jobs?: SlurmRecentJobInfo[];
  warnings: string[];
}

export interface SbatchFormDraft {
  toolkit: SlurmToolkitId;
  jobName: string;
  partition: string;
  account: string;
  qos: string;
  nodes: number;
  ntasksPerNode: number;
  cpusPerTask: number;
  memGb: number;
  gpus: number;
  gpuType: string;
  walltime: string;
  outputDir: string;
  workingDir: string;
  inputPath: string;
  modules: string;
  condaEnv: string;
  pythonCommand: string;
}

export interface SbatchPreviewPayload {
  toolkit: SlurmToolkitId;
  job_name?: string;
  partition?: string;
  account?: string;
  qos?: string;
  nodes: number;
  ntasks_per_node?: number;
  cpus_per_task: number;
  mem_gb: number;
  gpus: number;
  gpu_type?: string;
  walltime: string;
  output_dir?: string;
  working_dir?: string;
  input_path?: string;
  modules?: string[];
  conda_env?: string;
  python_command?: string;
}

export interface SbatchPreviewResponse {
  toolkit: string;
  job_name: string;
  partition: string;
  nodes: number;
  cpus_per_task: number;
  mem_gb: number;
  gpus: number;
  walltime: string;
  output_dir: string;
  script_filename: string;
  script: string;
  estimated_command: string;
  warnings: string[];
}

export interface SbatchSubmitResponse {
  job_id: string;
  job_name: string;
  toolkit: string;
  script_path: string;
  log_path: string;
  err_path: string;
  script: string;
}

export interface JobLogsResponse {
  job_id: string;
  stdout_path: string | null;
  stderr_path: string | null;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  tail_lines: number;
}

export interface DagSlurmSpecSummary {
  partition: string;
  cpus: number;
  mem_gb: number;
  gpus: number;
  walltime: string;
  toolkit: string;
  nodes?: number | null;
}

export interface SlurmDagNodeEntry {
  dagId: string;
  dagName: string;
  nodeId: string;
  nodeLabel: string;
  tool: string;
  status: string;
  slurmStatus: string;
  slurmJobId: string | null;
  slurmSpec: DagSlurmSpecSummary | null;
  sbatchPreview: string | null;
}

export interface ClusterDagFocusTarget {
  dagId: string;
  dagName: string;
  nodeId: string;
  nodeLabel: string;
  slurmJobId?: string | null;
  slurmSpec?: DagSlurmSpecSummary | null;
}

export interface WorkflowDagSlurmProjection {
  id: string;
  name: string;
  nodes: Array<{
    id: string;
    label: string;
    tool: string;
    status: string;
    execution_target?: string;
    slurm_spec?: DagSlurmSpecSummary | null;
    slurm_job_id?: string | null;
    slurm_status?: string | null;
    output_artifact?: { payload?: Record<string, unknown> } | null;
  }>;
}

export function extractSlurmDagNodes(
  dags: ReadonlyArray<WorkflowDagSlurmProjection>,
): SlurmDagNodeEntry[] {
  if (!Array.isArray(dags)) return [];
  const entries: SlurmDagNodeEntry[] = [];
  for (const dag of dags) {
    if (!dag || typeof dag !== 'object' || !Array.isArray(dag.nodes)) continue;
    for (const node of dag.nodes) {
      if (!node || typeof node !== 'object') continue;
      if (node.execution_target !== 'slurm' && !node.slurm_spec) continue;
      const rawScript = node.output_artifact?.payload?.script;
      entries.push({
        dagId: typeof dag.id === 'string' ? dag.id : '',
        dagName: typeof dag.name === 'string' ? dag.name : '',
        nodeId: typeof node.id === 'string' ? node.id : '',
        nodeLabel: typeof node.label === 'string' ? node.label : '',
        tool: typeof node.tool === 'string' ? node.tool : '',
        status: typeof node.status === 'string' ? node.status : 'pending',
        slurmStatus: typeof node.slurm_status === 'string' ? node.slurm_status : 'pending',
        slurmJobId: typeof node.slurm_job_id === 'string' ? node.slurm_job_id : null,
        slurmSpec: node.slurm_spec && typeof node.slurm_spec === 'object' ? node.slurm_spec : null,
        sbatchPreview: typeof rawScript === 'string' && rawScript.trim() ? rawScript : null,
      });
    }
  }
  return entries;
}

export function formatDagSlurmResources(spec: DagSlurmSpecSummary | null): string {
  if (!spec) return 'Slurm default allocation';
  const parts = [
    `partition ${spec.partition}`,
    `${spec.nodes && spec.nodes > 0 ? spec.nodes : 1}N`,
    `${spec.cpus} CPUs`,
    `${spec.mem_gb} GB`,
  ];
  if (spec.gpus > 0) parts.push(`${spec.gpus} GPUs`);
  if (spec.walltime) parts.push(spec.walltime);
  return parts.join(', ');
}

export interface ClusterWorkbenchPanelOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  onJobCountChange?: (count: number) => void;
}

const SHELL_META_RE = /[;|&$`()<>\\'"*?[\]{}!#\r\n\t\0]/;
const WALLTIME_RE = /^(?:(\d{1,2})-)?(\d{1,3}):([0-5]\d):([0-5]\d)$/;
const MAX_CLUSTER_ERROR_CHARS = 400;
const MAX_CLUSTER_LOG_CHARS = 64_000;
const MAX_CLUSTER_PREVIEW_CHARS = 64_000;
const MAX_DAG_SBATCH_PREVIEW_CHARS = 16_000;
const CLUSTER_SECRET_LITERAL_RE =
  /(?:[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{6,}|[Bb][Aa][Ss][Ii][Cc]\s+[A-Za-z0-9._~+/=-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b)/g;
const CLUSTER_SECRET_QUERY_RE =
  /(?:(?<![A-Za-z0-9_-])|(?<=%(?:3[Ff]|26|3[Bb]|20|22|27)))(x-tng-api-key|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|code[_-]?verifier|password|secret|token)(=|%3[Dd])(?:(?!%(?:26|23|3[Bb]|20|22|27))[^\s&;#"'<>])+/gi;
const CLUSTER_SECRET_KV_RE =
  /(\\"|["']?)\b(x-tng-api-key|proxy-authorization|authorization|set-cookie|cookie|passwd|pwd|password|client[_-]?secret|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|code[_-]?verifier|api[_-]?key|secret|token)\1\s*([:=])\s*(?:\\"(?:[^"\\]|\\.)*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:(?:bearer|basic|token|api[_-]?key|key|oauth)\s+)?[^\s&,;}\]"'<>]+)/gi;
const CLUSTER_URL_USERINFO_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@?#]+@/g;

function sanitizeClusterErrorText(raw: string, maxLen = MAX_CLUSTER_ERROR_CHARS): string {
  if (typeof raw !== 'string') return '';
  const bounded = raw.length > 4096 ? raw.slice(0, 4096) : raw;
  let stripped = '';
  for (let i = 0; i < bounded.length; i += 1) {
    const code = bounded.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      stripped += ' ';
    } else if (code >= 0x20 && code !== 0x7f) {
      stripped += bounded[i];
    }
  }
  const redacted = stripped
    .replace(CLUSTER_URL_USERINFO_RE, '$1[redacted]@')
    .replace(CLUSTER_SECRET_LITERAL_RE, '[redacted]')
    .replace(CLUSTER_SECRET_QUERY_RE, '$1$2[redacted]')
    .replace(CLUSTER_SECRET_KV_RE, '$1$2$1$3[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (redacted.length <= maxLen) return redacted;
  return `${redacted.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

function truncateClusterHead(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... (truncated)`;
}

function truncateClusterTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `... (truncated)\n${text.slice(-maxChars)}`;
}

export function createDefaultSbatchDraft(toolkit: SlurmToolkitId = 'yt'): SbatchFormDraft {
  const preset =
    SLURM_TOOLKIT_PRESETS.find((p) => p.id === toolkit) ?? SLURM_TOOLKIT_PRESETS[0];
  return {
    toolkit: preset.id,
    jobName: `halosight_${preset.id}`,
    partition: 'public',
    account: '',
    qos: '',
    nodes: 1,
    ntasksPerNode: preset.id === 'rascas' ? 4 : 1,
    cpusPerTask: preset.defaultCpus,
    memGb: preset.defaultMemGb,
    gpus: preset.defaultGpus,
    gpuType: '',
    walltime: preset.defaultWalltime,
    outputDir: '',
    workingDir: '',
    inputPath: preset.defaultInputPath,
    modules: '',
    condaEnv: '',
    pythonCommand:
      preset.id === 'custom_python' ? 'scripts/run_analysis.py --snapshot snap_099.hdf5' : '',
  };
}

export function formatRamGb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '0 GB';
  const gb = mb / 1024;
  return gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

export function parseWalltimeSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'infinite') return null;
  const m = WALLTIME_RE.exec(trimmed);
  if (!m) return null;
  const days = m[1] ? Number.parseInt(m[1], 10) : 0;
  const hours = Number.parseInt(m[2], 10);
  const mins = Number.parseInt(m[3], 10);
  const secs = Number.parseInt(m[4], 10);
  return ((days * 24 + hours) * 60 + mins) * 60 + secs;
}

export function checkPartitionTimelimitWarning(
  draft: SbatchFormDraft,
  partitions: ReadonlyArray<SlurmPartitionInfo>,
): string | null {
  const partName = draft.partition.trim();
  if (!partName) return null;
  const part = partitions.find((p) => p.name === partName);
  if (!part || !part.timelimit || part.timelimit.toLowerCase() === 'infinite') return null;
  const reqSec = parseWalltimeSeconds(draft.walltime);
  const limSec = parseWalltimeSeconds(part.timelimit);
  if (reqSec !== null && limSec !== null && reqSec > limSec) {
    return `Requested walltime (${draft.walltime.trim()}) exceeds partition '${part.name}' limit (${part.timelimit}).`;
  }
  return null;
}

export function parseModulesInput(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function validateSbatchFormDraft(draft: SbatchFormDraft): string | null {
  if (!SLURM_TOOLKIT_PRESETS.some((p) => p.id === draft.toolkit)) {
    return `Unsupported toolkit: ${draft.toolkit}`;
  }
  const checkIdent = (label: string, raw: string | undefined): string | null => {
    const t = (raw ?? '').trim();
    if (!t) return null;
    if (t.startsWith('-')) return `${label} must not start with '-'.`;
    if (SHELL_META_RE.test(t) || /\s/.test(t)) {
      return `${label} must not contain shell metacharacters or whitespace.`;
    }
    return null;
  };

  for (const [label, val] of [
    ['Job name', draft.jobName],
    ['Partition', draft.partition],
    ['Account', draft.account],
    ['QOS', draft.qos],
    ['GPU type', draft.gpuType],
    ['Conda environment', draft.condaEnv],
  ] as const) {
    const err = checkIdent(label, val);
    if (err) return err;
  }

  if (!Number.isInteger(draft.nodes) || draft.nodes < 1 || draft.nodes > 64) {
    return 'Nodes must be an integer between 1 and 64.';
  }
  const ntasks = draft.ntasksPerNode ?? 1;
  if (!Number.isInteger(ntasks) || ntasks < 1 || ntasks > 256) {
    return 'Tasks per node must be an integer between 1 and 256.';
  }
  if (
    !Number.isInteger(draft.cpusPerTask) ||
    draft.cpusPerTask < 1 ||
    draft.cpusPerTask > 256
  ) {
    return 'CPUs per task must be an integer between 1 and 256.';
  }
  if (!Number.isInteger(draft.memGb) || draft.memGb < 1 || draft.memGb > 2048) {
    return 'Memory (GB) must be an integer between 1 and 2048.';
  }
  if (!Number.isInteger(draft.gpus) || draft.gpus < 0 || draft.gpus > 16) {
    return 'GPUs must be an integer between 0 and 16.';
  }
  if ((draft.gpuType ?? '').trim() && draft.gpus === 0) {
    return 'Set GPUs >= 1 when specifying a GPU type.';
  }

  const wt = draft.walltime.trim();
  const wtMatch = WALLTIME_RE.exec(wt);
  if (!wtMatch) {
    return 'Walltime must match HH:MM:SS or D-HH:MM:SS.';
  }
  const hasDays = Boolean(wtMatch[1]);
  const days = wtMatch[1] ? Number.parseInt(wtMatch[1], 10) : 0;
  const hours = Number.parseInt(wtMatch[2], 10);
  const mins = Number.parseInt(wtMatch[3], 10);
  const secs = Number.parseInt(wtMatch[4], 10);
  if (hasDays && days > 14) {
    return 'Walltime cannot exceed 14 days.';
  }
  if (hasDays && hours >= 24) {
    return 'Walltime hours must be 00..23 when days are specified.';
  }
  if (!hasDays && hours > 336) {
    return 'Walltime cannot exceed 336 hours (14 days).';
  }
  if (days === 0 && hours === 0 && mins === 0 && secs === 0) {
    return 'Walltime duration must be greater than 00:00:00.';
  }

  const checkDir = (label: string, raw: string | undefined): string | null => {
    const t = (raw ?? '').trim();
    if (!t) return null;
    if (t.startsWith('-') || t.startsWith('~')) {
      return `${label} must not start with '-' or '~'.`;
    }
    if (t.includes('%')) {
      return `${label} must not contain '%' tokens.`;
    }
    if (SHELL_META_RE.test(t) || t.includes('..') || /\s/.test(t)) {
      return `${label} cannot contain shell metacharacters, whitespace, or parent traversal.`;
    }
    return null;
  };
  const outErr = checkDir('Output directory', draft.outputDir);
  if (outErr) return outErr;
  const workErr = checkDir('Working directory', draft.workingDir);
  if (workErr) return workErr;

  if (draft.inputPath.trim()) {
    const ip = draft.inputPath.trim();
    if (ip.startsWith('-') || SHELL_META_RE.test(ip) || ip.includes('..') || /\s/.test(ip)) {
      return 'Input path cannot start with \'-\' or contain shell metacharacters, whitespace, or parent traversal.';
    }
  }

  const mods = parseModulesInput(draft.modules ?? '');
  if (mods.length > 16) {
    return 'At most 16 environment modules may be specified.';
  }
  for (const mod of mods) {
    if (mod.startsWith('-') || mod.includes('..') || SHELL_META_RE.test(mod)) {
      return `Invalid module name '${mod}'.`;
    }
  }

  if (draft.toolkit === 'custom_python') {
    const cmd = draft.pythonCommand.trim();
    if (!cmd) {
      return 'Provide a Python script or module command for custom_python.';
    }
    if (SHELL_META_RE.test(cmd) || cmd.includes('..')) {
      return 'Custom Python command cannot contain shell metacharacters or parent traversal.';
    }
  }
  return null;
}

export function buildSbatchPreviewPayload(draft: SbatchFormDraft): SbatchPreviewPayload {
  const payload: SbatchPreviewPayload = {
    toolkit: draft.toolkit,
    nodes: Math.max(1, Math.min(64, Math.round(draft.nodes))),
    ntasks_per_node: Math.max(1, Math.min(256, Math.round(draft.ntasksPerNode ?? 1))),
    cpus_per_task: Math.max(1, Math.min(256, Math.round(draft.cpusPerTask))),
    mem_gb: Math.max(1, Math.min(2048, Math.round(draft.memGb))),
    gpus: Math.max(0, Math.min(16, Math.round(draft.gpus))),
    walltime: draft.walltime.trim() || '02:00:00',
  };
  if (draft.jobName.trim()) payload.job_name = draft.jobName.trim();
  if (draft.partition.trim()) payload.partition = draft.partition.trim();
  if (draft.account.trim()) payload.account = draft.account.trim();
  if ((draft.qos ?? '').trim()) payload.qos = draft.qos.trim();
  if (draft.gpuType.trim()) payload.gpu_type = draft.gpuType.trim();
  if (draft.outputDir.trim()) payload.output_dir = draft.outputDir.trim();
  if ((draft.workingDir ?? '').trim()) payload.working_dir = draft.workingDir.trim();
  const mods = parseModulesInput(draft.modules ?? '');
  if (mods.length > 0) payload.modules = mods;
  if ((draft.condaEnv ?? '').trim()) payload.conda_env = draft.condaEnv.trim();
  if (draft.toolkit === 'custom_python') {
    if (draft.pythonCommand.trim()) payload.python_command = draft.pythonCommand.trim();
  } else if (draft.inputPath.trim()) {
    payload.input_path = draft.inputPath.trim();
  }
  return payload;
}

export function buildSbatchSubmitPayload(
  draft: SbatchFormDraft,
  confirm: boolean,
): SbatchPreviewPayload & { confirm: boolean } {
  return {
    ...buildSbatchPreviewPayload(draft),
    confirm: Boolean(confirm),
  };
}

export class ClusterWorkbenchPanel {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onNotify?: (title: string, subtitle?: string) => void;
  private readonly onJobCountChange?: (count: number) => void;

  private containerEl: HTMLElement | null = null;
  private status: ClusterStatusResponse | null = null;
  private loadingStatus = false;
  private statusError = '';
  private dagSlurmNodes: SlurmDagNodeEntry[] = [];
  private focusedDagTarget: ClusterDagFocusTarget | null = null;

  private draft: SbatchFormDraft = createDefaultSbatchDraft('yt');
  private partitionUserEdited = false;
  private preview: SbatchPreviewResponse | null = null;
  private previewPayloadJson: string | null = null;
  private previewError = '';
  private previewLoading = false;

  private confirmChecked = false;
  private submitting = false;
  private submitResult: SbatchSubmitResponse | null = null;
  private submitError = '';
  private cancellingJobId: string | null = null;

  private selectedLogJobId = '';
  private logData: JobLogsResponse | null = null;
  private logError = '';
  private logLoading = false;

  private statusAbort: AbortController | null = null;
  private previewAbort: AbortController | null = null;
  private submitAbort: AbortController | null = null;
  private cancelAbort: AbortController | null = null;
  private logAbort: AbortController | null = null;
  private destroyed = false;

  constructor(options: ClusterWorkbenchPanelOptions = {}) {
    this.apiBase = (options.apiBase ?? '').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((...args) => window.fetch(...args));
    this.onNotify = options.onNotify;
    this.onJobCountChange = options.onJobCountChange;
  }

  getActiveJobCount(): number {
    return this.status?.active_jobs.length ?? 0;
  }

  getSlurmDagNodes(): SlurmDagNodeEntry[] {
    return this.dagSlurmNodes;
  }

  getFocusedDagTarget(): ClusterDagFocusTarget | null {
    return this.focusedDagTarget;
  }

  /**
   * Focus a Slurm-targeted Astro-Orca DAG node when jumping from the Orchestrator tab.
   */
  focusDagNode(target: ClusterDagFocusTarget): void {
    if (this.destroyed || !target || typeof target !== 'object') return;
    this.focusedDagTarget = { ...target };
    if (target.slurmSpec?.partition?.trim()) {
      this.draft.partition = target.slurmSpec.partition.trim();
      this.invalidatePreview();
    }
    const focusedJobId = target.slurmJobId?.trim() ?? '';
    if (focusedJobId) {
      const switchingJob =
        this.selectedLogJobId !== focusedJobId ||
        (this.logData !== null && this.logData.job_id !== focusedJobId);
      if (switchingJob) {
        this.logAbort?.abort();
        this.logAbort = null;
        this.logLoading = false;
        this.logData = null;
        this.logError = '';
      }
      this.selectedLogJobId = focusedJobId;
      if (this.containerEl) {
        void this.loadJobLogs(this.selectedLogJobId);
      }
    }
    if (this.containerEl) {
      this.render();
    }
  }

  hasCurrentPreview(): boolean {
    if (!this.preview || this.previewPayloadJson === null) return false;
    return this.previewPayloadJson === JSON.stringify(buildSbatchPreviewPayload(this.draft));
  }

  private invalidatePreview(): void {
    this.previewAbort?.abort();
    this.previewAbort = null;
    this.previewLoading = false;
    this.preview = null;
    this.previewPayloadJson = null;
    this.confirmChecked = false;
  }

  mount(container: HTMLElement): void {
    if (this.destroyed) return;
    this.containerEl = container;
    this.render();
    if (!this.status && !this.loadingStatus) {
      void this.refreshStatus();
    }
    const focusedJobId = this.focusedDagTarget?.slurmJobId?.trim() ?? '';
    if (focusedJobId && this.logData?.job_id !== focusedJobId && !this.logLoading) {
      void this.loadJobLogs(focusedJobId);
    }
  }

  unmount(): void {
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.loadingStatus = false;
    this.previewAbort?.abort();
    this.previewAbort = null;
    this.previewLoading = false;
    this.logAbort?.abort();
    this.logAbort = null;
    this.logLoading = false;
    this.containerEl = null;
  }

  isMountedIn(container: HTMLElement): boolean {
    return (
      !this.destroyed &&
      this.containerEl === container &&
      container.querySelector('[data-cluster-workbench]') !== null
    );
  }

  destroy(): void {
    this.destroyed = true;
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.previewAbort?.abort();
    this.previewAbort = null;
    this.submitAbort?.abort();
    this.submitAbort = null;
    this.cancelAbort?.abort();
    this.cancelAbort = null;
    this.logAbort?.abort();
    this.logAbort = null;
    this.loadingStatus = false;
    this.previewLoading = false;
    this.submitting = false;
    this.cancellingJobId = null;
    this.logLoading = false;
    this.containerEl = null;
  }

  private apiUrl(path: string): string {
    return `${this.apiBase}${path}`;
  }

  private async fetchJson<T>(
    path: string,
    init: RequestInit | undefined,
    signal: AbortSignal,
  ): Promise<T> {
    const resp = await this.fetchImpl(this.apiUrl(path), { ...init, signal });
    const text = await resp.text();
    let parsed: unknown = null;
    let parseFailed = false;
    if (text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parseFailed = true;
      }
    } else {
      parseFailed = true;
    }
    const parsedObj =
      !parseFailed && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    if (!resp.ok) {
      const msg =
        parsedObj && typeof parsedObj.error === 'string' && parsedObj.error.trim()
          ? sanitizeClusterErrorText(parsedObj.error)
          : `Request failed with HTTP ${resp.status}`;
      throw new Error(msg || `Request failed with HTTP ${resp.status}`);
    }
    if (!parsedObj) {
      throw new Error('Invalid JSON response from server');
    }
    return parsedObj as T;
  }

  async refreshStatus(): Promise<void> {
    if (this.destroyed) return;
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    this.loadingStatus = true;
    this.statusError = '';
    this.render();
    try {
      const data = await this.fetchJson<ClusterStatusResponse>(
        '/api/cluster/status',
        undefined,
        ctrl.signal,
      );
      if (ctrl.signal.aborted || this.destroyed || this.statusAbort !== ctrl) return;
      if (
        !Array.isArray(data.partitions) ||
        !Array.isArray(data.active_jobs) ||
        !Array.isArray(data.warnings) ||
        !data.binaries ||
        typeof data.binaries !== 'object'
      ) {
        throw new Error('Invalid cluster status payload from server');
      }
      this.status = {
        ...data,
        recent_jobs: Array.isArray(data.recent_jobs) ? data.recent_jobs : [],
      };
      if (data.partitions.length > 0 && (!this.partitionUserEdited || !this.draft.partition.trim())) {
        const defaultPart = data.partitions.find((p) => p.is_default) ?? data.partitions[0];
        if (defaultPart && defaultPart.name !== this.draft.partition) {
          this.draft.partition = defaultPart.name;
          this.invalidatePreview();
        }
      }
      this.onJobCountChange?.(data.active_jobs.length);
      try {
        const dagData = await this.fetchJson<{ dags?: WorkflowDagSlurmProjection[] }>(
          '/api/orchestrator/dags',
          undefined,
          ctrl.signal,
        );
        if (!ctrl.signal.aborted && !this.destroyed && this.statusAbort === ctrl) {
          this.dagSlurmNodes = Array.isArray(dagData.dags)
            ? extractSlurmDagNodes(dagData.dags)
            : [];
        }
      } catch {
        // Non-fatal: Cluster Workbench remains fully functional even if orchestrator DAGs are empty/unavailable.
      }
    } catch (err) {
      if (ctrl.signal.aborted || this.destroyed || this.statusAbort !== ctrl) return;
      this.statusError = sanitizeClusterErrorText(
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      if (this.statusAbort === ctrl) {
        this.statusAbort = null;
        this.loadingStatus = false;
        if (!ctrl.signal.aborted && !this.destroyed) {
          this.render();
        }
      }
    }
  }

  async requestPreview(): Promise<void> {
    if (this.destroyed) return;
    const validationErr = validateSbatchFormDraft(this.draft);
    if (validationErr) {
      this.previewError = validationErr;
      this.render();
      return;
    }

    this.previewAbort?.abort();
    const ctrl = new AbortController();
    this.previewAbort = ctrl;
    this.previewLoading = true;
    this.previewError = '';
    this.confirmChecked = false;
    this.submitError = '';
    this.render();

    try {
      const payload = buildSbatchPreviewPayload(this.draft);
      const data = await this.fetchJson<SbatchPreviewResponse>(
        '/api/cluster/sbatch/preview',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        ctrl.signal,
      );
      if (ctrl.signal.aborted || this.destroyed || this.previewAbort !== ctrl) return;
      if (typeof data.script !== 'string') {
        throw new Error('Invalid sbatch preview payload from server');
      }
      this.preview = {
        ...data,
        script_filename:
          typeof data.script_filename === 'string' && data.script_filename.trim()
            ? data.script_filename
            : 'job.sbatch',
        warnings: Array.isArray(data.warnings)
          ? data.warnings.filter((w): w is string => typeof w === 'string')
          : [],
      };
      this.previewPayloadJson = JSON.stringify(payload);
    } catch (err) {
      if (ctrl.signal.aborted || this.destroyed || this.previewAbort !== ctrl) return;
      this.previewError = sanitizeClusterErrorText(
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      if (this.previewAbort === ctrl) {
        this.previewAbort = null;
        this.previewLoading = false;
        if (!ctrl.signal.aborted && !this.destroyed) {
          this.render();
        }
      }
    }
  }

  async submitBatchJob(): Promise<void> {
    if (this.destroyed || this.submitting) return;
    if (!this.hasCurrentPreview()) {
      this.confirmChecked = false;
      this.submitError = 'Generate and review a current sbatch preview before submitting to Slurm.';
      this.render();
      return;
    }
    if (!this.confirmChecked) {
      this.submitError = 'Confirm script review before submitting to Slurm.';
      this.render();
      return;
    }
    const validationErr = validateSbatchFormDraft(this.draft);
    if (validationErr) {
      this.submitError = validationErr;
      this.render();
      return;
    }

    const ctrl = new AbortController();
    this.submitAbort = ctrl;
    this.submitting = true;
    this.submitError = '';
    this.submitResult = null;
    this.render();

    try {
      const payload = buildSbatchSubmitPayload(this.draft, true);
      const data = await this.fetchJson<SbatchSubmitResponse>(
        '/api/cluster/sbatch/submit',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        ctrl.signal,
      );
      if (ctrl.signal.aborted || this.destroyed || this.submitAbort !== ctrl) return;
      if (typeof data.job_id !== 'string' || !data.job_id.trim()) {
        throw new Error('Invalid sbatch submit payload from server');
      }
      this.submitResult = data;
      if (this.selectedLogJobId !== data.job_id) {
        this.logData = null;
        this.logError = '';
      }
      this.selectedLogJobId = data.job_id;
      this.confirmChecked = false;
      this.onNotify?.('Slurm job submitted', `Job ${data.job_id} (${data.job_name})`);
      if (this.containerEl && !this.destroyed) {
        void this.refreshStatus();
      }
    } catch (err) {
      if (ctrl.signal.aborted || this.destroyed || this.submitAbort !== ctrl) return;
      this.submitError = sanitizeClusterErrorText(
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      if (this.submitAbort === ctrl) {
        this.submitAbort = null;
        this.submitting = false;
        if (!ctrl.signal.aborted && !this.destroyed) {
          this.render();
        }
      }
    }
  }

  async cancelJob(jobId: string): Promise<void> {
    if (this.destroyed) return;
    const trimmed = jobId.trim();
    if (!trimmed || this.cancellingJobId) return;
    this.cancelAbort?.abort();
    const ctrl = new AbortController();
    this.cancelAbort = ctrl;
    this.cancellingJobId = trimmed;
    this.statusError = '';
    this.render();
    try {
      await this.fetchJson<{ job_id: string; cancelled: boolean; message?: string }>(
        `/api/cluster/jobs/${encodeURIComponent(trimmed)}/cancel`,
        { method: 'POST' },
        ctrl.signal,
      );
      if (ctrl.signal.aborted || this.destroyed || this.cancelAbort !== ctrl) return;
      this.onNotify?.('Slurm job cancelled', `Cancellation requested for job ${trimmed}`);
      if (this.containerEl && !this.destroyed) {
        void this.refreshStatus();
      }
    } catch (err) {
      if (ctrl.signal.aborted || this.destroyed || this.cancelAbort !== ctrl) return;
      this.statusError = sanitizeClusterErrorText(
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      if (this.cancelAbort === ctrl) {
        this.cancelAbort = null;
        this.cancellingJobId = null;
        if (!ctrl.signal.aborted && !this.destroyed) {
          this.render();
        }
      }
    }
  }

  async loadJobLogs(jobId: string): Promise<void> {
    if (this.destroyed) return;
    const trimmed = jobId.trim();
    if (!trimmed) {
      this.logError = 'Enter a Slurm Job ID to inspect logs.';
      this.render();
      return;
    }
    this.selectedLogJobId = trimmed;
    this.logAbort?.abort();
    const ctrl = new AbortController();
    this.logAbort = ctrl;
    this.logLoading = true;
    this.logError = '';
    this.render();

    try {
      const data = await this.fetchJson<JobLogsResponse>(
        `/api/cluster/jobs/${encodeURIComponent(trimmed)}/logs?tail_lines=200`,
        undefined,
        ctrl.signal,
      );
      if (ctrl.signal.aborted || this.destroyed || this.logAbort !== ctrl) return;
      this.logData = {
        ...data,
        job_id: typeof data.job_id === 'string' && data.job_id ? data.job_id : trimmed,
        stdout_path: typeof data.stdout_path === 'string' ? data.stdout_path : null,
        stderr_path: typeof data.stderr_path === 'string' ? data.stderr_path : null,
        stdout: truncateClusterTail(
          typeof data.stdout === 'string' ? data.stdout : '',
          MAX_CLUSTER_LOG_CHARS,
        ),
        stderr: truncateClusterTail(
          typeof data.stderr === 'string' ? data.stderr : '',
          MAX_CLUSTER_LOG_CHARS,
        ),
        stdout_truncated: Boolean(data.stdout_truncated),
        stderr_truncated: Boolean(data.stderr_truncated),
      };
    } catch (err) {
      if (ctrl.signal.aborted || this.destroyed || this.logAbort !== ctrl) return;
      this.logData = null;
      this.logError = sanitizeClusterErrorText(
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      if (this.logAbort === ctrl) {
        this.logAbort = null;
        this.logLoading = false;
        if (!ctrl.signal.aborted && !this.destroyed) {
          this.render();
        }
      }
    }
  }

  private captureFocusSelector(root: HTMLElement): { selector: string; selectionStart: number | null; selectionEnd: number | null } | null {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || typeof root.contains !== 'function' || !root.contains(active)) {
      return null;
    }
    const esc = (v: string) =>
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(v)
        : v.replace(/["\\]/g, '\\$&');
    const field = active.getAttribute('data-cluster-field');
    const pickPart = active.getAttribute('data-cluster-pick-part');
    const tailJob = active.getAttribute('data-cluster-tail-job');
    const cancelJob = active.getAttribute('data-cluster-cancel-job');
    const tailDagJob = active.getAttribute('data-cluster-tail-dag-job');
    let selector: string | null = null;
    if (field) selector = `[data-cluster-field="${esc(field)}"]`;
    else if (pickPart) selector = `[data-cluster-pick-part="${esc(pickPart)}"]`;
    else if (tailJob) selector = `[data-cluster-tail-job="${esc(tailJob)}"]`;
    else if (cancelJob) selector = `[data-cluster-cancel-job="${esc(cancelJob)}"]`;
    else if (tailDagJob) selector = `[data-cluster-tail-dag-job="${esc(tailDagJob)}"]`;
    else if (active.hasAttribute('data-cluster-handoff-dismiss')) selector = '[data-cluster-handoff-dismiss]';
    else if (active.hasAttribute('data-cluster-confirm-check')) selector = '[data-cluster-confirm-check]';
    else if (active.hasAttribute('data-cluster-refresh')) selector = '[data-cluster-refresh]';
    else if (active.hasAttribute('data-cluster-preview-btn')) selector = '[data-cluster-preview-btn]';
    else if (active.hasAttribute('data-cluster-submit-btn')) selector = '[data-cluster-submit-btn]';
    else if (active.hasAttribute('data-cluster-log-job-id')) selector = '[data-cluster-log-job-id]';
    else if (active.hasAttribute('data-cluster-load-logs')) selector = '[data-cluster-load-logs]';
    if (!selector) return null;
    const input = active instanceof HTMLInputElement ? active : null;
    return {
      selector,
      selectionStart: input && input.type === 'text' ? input.selectionStart : null,
      selectionEnd: input && input.type === 'text' ? input.selectionEnd : null,
    };
  }

  private render(): void {
    if (!this.containerEl || this.destroyed) return;
    const root = this.containerEl;
    const focusState = this.captureFocusSelector(root);
    root.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.className = 'cluster-wb-root';
    wrap.setAttribute('data-cluster-workbench', '');

    wrap.append(
      this.buildStatusSection(),
      this.buildQueueAndPartitionsSection(),
      this.buildDagSlurmJobsSection(),
      this.buildSbatchBuilderSection(),
      this.buildLogViewerSection(),
    );

    root.append(wrap);

    if (focusState) {
      const target = root.querySelector<HTMLElement>(focusState.selector);
      if (target && typeof target.focus === 'function' && !(target as HTMLButtonElement).disabled) {
        try {
          target.focus({ preventScroll: true });
          if (
            target instanceof HTMLInputElement &&
            target.type === 'text' &&
            focusState.selectionStart !== null &&
            focusState.selectionEnd !== null
          ) {
            target.setSelectionRange(focusState.selectionStart, focusState.selectionEnd);
          }
        } catch {
          // Ignore focus errors in non-interactive environments
        }
      }
    }
  }

  private buildStatusSection(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-card cluster-wb-card';
    card.setAttribute('aria-label', 'Cluster and Host Status');

    const st = this.status;
    const availBadge = st
      ? st.slurm_available
        ? '<span class="cluster-wb-pill is-online">Slurm Online</span>'
        : '<span class="cluster-wb-pill is-offline">Local Mode (Slurm Unavailable)</span>'
      : '<span class="cluster-wb-pill">Probing Host</span>';

    const bins = st?.binaries;
    const binSummary = bins
      ? (['squeue', 'sinfo', 'sacct', 'sbatch', 'scancel'] as const)
          .map(
            (name) =>
              `<span class="cluster-wb-bin-tag ${bins[name] ? 'is-ok' : 'is-miss'}">${name}</span>`,
          )
          .join('')
      : '';

    const warningsHtml =
      st && st.warnings.length > 0
        ? `<div class="cluster-wb-notice" role="status">${st.warnings.map((w) => `<div>${escapeHtml(w)}</div>`).join('')}</div>`
        : '';

    const errorHtml = this.statusError
      ? `<div class="agent-ws-status is-error" role="alert">${escapeHtml(this.statusError)}</div>`
      : '';

    const isColdStatusLoad = !st && this.loadingStatus;
    const statusBodyHtml = isColdStatusLoad
      ? renderSkeletonLines({
          label: 'Probing cluster status and host telemetry',
          widths: [42, 78, 64, 52],
          includeTitle: true,
          compact: true,
        })
      : `
      <div class="cluster-wb-metrics-grid">
        <div class="cluster-wb-metric">
          <span class="cluster-wb-metric-label">Hostname</span>
          <strong class="cluster-wb-metric-value">${escapeHtml(st?.hostname ?? 'Pending')}</strong>
        </div>
        <div class="cluster-wb-metric">
          <span class="cluster-wb-metric-label">Host CPU Cores</span>
          <strong class="cluster-wb-metric-value">${st ? String(st.cpu_cores) : '--'}</strong>
        </div>
        <div class="cluster-wb-metric">
          <span class="cluster-wb-metric-label">Host RAM (Avail / Total)</span>
          <strong class="cluster-wb-metric-value">${st ? `${formatRamGb(st.ram_available_mb)} / ${formatRamGb(st.ram_total_mb)}` : '--'}</strong>
        </div>
        <div class="cluster-wb-metric">
          <span class="cluster-wb-metric-label">Active Slurm Jobs</span>
          <strong class="cluster-wb-metric-value">${st ? String(st.active_jobs.length) : '--'}</strong>
        </div>
      </div>
      <div class="cluster-wb-bin-row">
        <span class="cluster-wb-metric-label">Slurm Binaries</span>
        <div class="cluster-wb-bin-list">${binSummary || '<span class="cluster-wb-muted">Unavailable</span>'}</div>
      </div>
      ${st ? `<div class="cluster-wb-path-line"><span class="cluster-wb-metric-label">Workspace Jobs Dir</span><code>${escapeHtml(st.workspace_jobs_dir)}</code></div>` : ''}
      ${warningsHtml}
    `;

    card.innerHTML = `
      <div class="agent-ws-section-head">
        <div class="cluster-wb-head-group">
          <h4>Cluster Status and Host Telemetry</h4>
          ${availBadge}
        </div>
        <div class="agent-ws-form-actions">
          <button type="button" class="agent-ws-btn" data-cluster-refresh data-cursor="${this.loadingStatus ? 'not-allowed' : 'pointer'}" data-tooltip="Re-probe Slurm binaries, partitions, and active queue" ${this.loadingStatus ? 'disabled' : ''}>
            ${this.loadingStatus ? 'Probing...' : 'Refresh Status'}
          </button>
        </div>
      </div>
      ${errorHtml}
      ${statusBodyHtml}
    `;

    card.querySelector<HTMLButtonElement>('[data-cluster-refresh]')?.addEventListener('click', () => {
      void this.refreshStatus();
    });

    return card;
  }

  private buildQueueAndPartitionsSection(): HTMLElement {
    const grid = document.createElement('div');
    grid.className = 'cluster-wb-two-col';

    // Active Queue card
    const queueCard = document.createElement('section');
    queueCard.className = 'agent-ws-card cluster-wb-card';
    queueCard.setAttribute('aria-label', 'Active Slurm Queue');
    const jobs = Array.isArray(this.status?.active_jobs) ? this.status.active_jobs : [];
    const canCancel = this.status?.binaries?.scancel !== false;

    const isColdQueueLoad = !this.status && this.loadingStatus;
    const jobsBody = isColdQueueLoad
      ? renderSkeletonCardStack({
          label: 'Loading active Slurm queue',
          cards: [
            { titleWidth: 46, lineWidths: [82, 58], compact: true },
            { titleWidth: 38, lineWidths: [74, 48], compact: true },
          ],
        })
      : jobs.length === 0
        ? `<div class="cluster-wb-empty">${
            this.status?.slurm_available
              ? 'No active Slurm jobs for the current user.'
              : 'Slurm queue is unavailable on this host. You can still build and download reproducible sbatch scripts below.'
          }</div>`
        : `<div class="cluster-wb-table-wrap"><table class="cluster-wb-table">
            <thead>
              <tr>
                <th scope="col">Job ID</th>
                <th scope="col">Name</th>
                <th scope="col">Partition</th>
                <th scope="col">State</th>
                <th scope="col">Elapsed / Limit</th>
                <th scope="col">Res</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${jobs
                .map(
                  (j) => `<tr>
                    <td><code>${escapeHtml(j.job_id)}</code></td>
                    <td>${escapeHtml(j.name)}</td>
                    <td>${escapeHtml(j.partition)}</td>
                    <td><span class="cluster-wb-state-badge">${escapeHtml(j.state)}</span></td>
                    <td>${escapeHtml(j.elapsed)} / ${escapeHtml(j.timelimit)}</td>
                    <td>${Number.isFinite(j.nodes) ? j.nodes : 0}N ${Number.isFinite(j.cpus) ? j.cpus : 0}C</td>
                    <td>
                      <div class="agent-ws-form-actions">
                        <button type="button" class="agent-ws-btn cluster-wb-btn-sm" data-cluster-tail-job="${escapeHtml(j.job_id)}" data-cursor="${j.log_available ? 'pointer' : 'not-allowed'}" data-tooltip="${
                          j.log_available
                            ? `Load bounded stdout and stderr tail for job ${escapeHtml(j.job_id)}`
                            : `No workspace log files found yet for job ${escapeHtml(j.job_id)}`
                        }" ${j.log_available ? '' : 'disabled'}>
                          ${j.log_available ? 'Tail Logs' : 'No Logs'}
                        </button>
                        <button type="button" class="agent-ws-btn is-danger cluster-wb-btn-sm" data-cluster-cancel-job="${escapeHtml(j.job_id)}" data-cursor="${!canCancel || this.cancellingJobId === j.job_id ? 'not-allowed' : 'pointer'}" data-tooltip="${
                          canCancel
                            ? `Cancel Slurm job ${escapeHtml(j.job_id)} via scancel`
                            : 'scancel binary is unavailable on this host'
                        }" ${!canCancel || this.cancellingJobId === j.job_id ? 'disabled' : ''}>
                          ${this.cancellingJobId === j.job_id ? 'Cancelling...' : 'Cancel'}
                        </button>
                      </div>
                    </td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table></div>`;

    const recentJobs = Array.isArray(this.status?.recent_jobs) ? this.status.recent_jobs : [];
    const recentHtml =
      recentJobs.length > 0
        ? `<div class="cluster-wb-recent-block" data-cluster-recent-jobs>
            <div class="agent-ws-section-head">
              <h5>Recent Completed / Failed Jobs (24h sacct: ${recentJobs.length})</h5>
            </div>
            <div class="cluster-wb-table-wrap"><table class="cluster-wb-table">
              <thead>
                <tr>
                  <th scope="col">Job ID</th>
                  <th scope="col">Name</th>
                  <th scope="col">Partition</th>
                  <th scope="col">State</th>
                  <th scope="col">Exit</th>
                  <th scope="col">Elapsed</th>
                  <th scope="col">Logs</th>
                </tr>
              </thead>
              <tbody>
                ${recentJobs
                  .slice(0, 20)
                  .map(
                    (rj) => `<tr>
                      <td><code>${escapeHtml(rj.job_id)}</code></td>
                      <td>${escapeHtml(rj.name)}</td>
                      <td>${escapeHtml(rj.partition)}</td>
                      <td><span class="cluster-wb-state-badge">${escapeHtml(rj.state)}</span></td>
                      <td><code>${escapeHtml(rj.exit_code)}</code></td>
                      <td>${escapeHtml(rj.elapsed)}</td>
                      <td>
                        <button type="button" class="agent-ws-btn cluster-wb-btn-sm" data-cluster-tail-job="${escapeHtml(rj.job_id)}" data-cursor="${rj.log_available ? 'pointer' : 'not-allowed'}" data-tooltip="${
                          rj.log_available
                            ? `Load stdout and stderr tail for completed job ${escapeHtml(rj.job_id)}`
                            : `No workspace log files found for job ${escapeHtml(rj.job_id)}`
                        }" ${rj.log_available ? '' : 'disabled'}>
                          ${rj.log_available ? 'Tail Logs' : 'No Logs'}
                        </button>
                      </td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table></div>
          </div>`
        : '';

    queueCard.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Active User Queue (${jobs.length})</h4>
      </div>
      ${jobsBody}
      ${recentHtml}
    `;

    queueCard.querySelectorAll<HTMLButtonElement>('[data-cluster-tail-job]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const jid = btn.getAttribute('data-cluster-tail-job') ?? '';
        void this.loadJobLogs(jid);
      });
    });

    queueCard.querySelectorAll<HTMLButtonElement>('[data-cluster-cancel-job]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const jid = btn.getAttribute('data-cluster-cancel-job') ?? '';
        void this.cancelJob(jid);
      });
    });

    // Partitions card
    const partCard = document.createElement('section');
    partCard.className = 'agent-ws-card cluster-wb-card';
    partCard.setAttribute('aria-label', 'Slurm Partitions');
    const parts = this.status?.partitions ?? [];

    const partsBody = isColdQueueLoad
      ? renderSkeletonCardStack({
          label: 'Loading Slurm partitions',
          cards: [
            { titleWidth: 42, lineWidths: [76, 54], compact: true },
            { titleWidth: 50, lineWidths: [68, 46], compact: true },
          ],
        })
      : parts.length === 0
        ? `<div class="cluster-wb-empty">${
            this.status?.slurm_available
              ? 'No partition rows returned by sinfo.'
              : 'Partition discovery requires a Slurm login or compute node.'
          }</div>`
        : `<div class="cluster-wb-table-wrap"><table class="cluster-wb-table">
            <thead>
              <tr>
                <th scope="col">Partition</th>
                <th scope="col">Avail</th>
                <th scope="col">State</th>
                <th scope="col">Nodes (Idle/Tot)</th>
                <th scope="col">CPUs</th>
                <th scope="col">GRES</th>
                <th scope="col">Limit</th>
              </tr>
            </thead>
            <tbody>
              ${parts
                .map(
                  (p) => `<tr class="cluster-wb-part-row" tabindex="0" role="button" aria-pressed="${p.name === this.draft.partition ? 'true' : 'false'}" data-cursor="pointer" aria-label="Use partition ${escapeHtml(p.name)} in sbatch builder" data-cluster-pick-part="${escapeHtml(p.name)}" data-tooltip="Click or press Enter to use partition ${escapeHtml(p.name)} in sbatch builder">
                    <td><strong>${escapeHtml(p.name)}</strong>${p.is_default ? ' <span class="cluster-wb-state-badge" data-cluster-default-part>default</span>' : ''}</td>
                    <td>${escapeHtml(p.availability)}</td>
                    <td>${escapeHtml(p.state)}</td>
                    <td>${typeof p.idle_nodes === 'number' && Number.isFinite(p.idle_nodes) ? `${p.idle_nodes} / ${Number.isFinite(p.nodes) ? p.nodes : 0}` : escapeHtml(String(p.nodes ?? ''))}</td>
                    <td>${escapeHtml(p.cpus_per_node)}</td>
                    <td><code>${escapeHtml(p.gres)}</code></td>
                    <td>${escapeHtml(p.timelimit)}</td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table></div>`;

    partCard.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Cluster Partitions (${parts.length})</h4>
      </div>
      ${partsBody}
    `;

    partCard.querySelectorAll<HTMLTableRowElement>('[data-cluster-pick-part]').forEach((row) => {
      const selectPartition = () => {
        const name = row.getAttribute('data-cluster-pick-part') ?? '';
        if (name && name !== this.draft.partition) {
          this.draft.partition = name;
          this.partitionUserEdited = true;
          this.invalidatePreview();
          this.render();
        }
      };
      row.addEventListener('click', selectPartition);
      row.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectPartition();
        }
      });
    });

    grid.append(queueCard, partCard);
    return grid;
  }

  private buildDagSlurmJobsSection(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-card cluster-wb-card';
    card.setAttribute('aria-label', 'Cluster-Targeted Orchestrator DAG Nodes');
    card.setAttribute('data-cluster-dag-nodes', '');

    const items = this.dagSlurmNodes;
    const focused = this.focusedDagTarget;
    const focusedKey = focused ? `${focused.dagId}:${focused.nodeId}` : null;
    const focusBannerHtml = focused
      ? `<div class="cluster-wb-handoff-banner" role="status" data-cluster-handoff-banner="${escapeHtml(focused.dagId)}:${escapeHtml(focused.nodeId)}">
          <div>
            <strong>Focused DAG Node: ${escapeHtml(focused.nodeLabel)}</strong>
            <span class="cluster-wb-muted"> (${escapeHtml(focused.dagName)}${focused.slurmJobId ? `, Job ${escapeHtml(focused.slurmJobId)}` : ''})</span>
          </div>
          <button type="button" class="agent-ws-btn cluster-wb-btn-sm" data-cluster-handoff-dismiss data-cursor="pointer" data-tooltip="Dismiss focused DAG node highlight">Dismiss</button>
        </div>`
      : '';
    const bodyHtml =
      items.length === 0
        ? '<div class="cluster-wb-empty">No Slurm-targeted Astro-Orca DAG nodes instantiated yet. Instantiate a pipeline with Slurm nodes in the Orchestrator DAG tab to inspect its sbatch preview and cluster status here.</div>'
        : `<div class="cluster-wb-dag-list">
            ${items
              .map((item) => {
                const key = `${item.dagId}:${item.nodeId}`;
                const isFocused = focusedKey === key;
                return `
                  <div class="cluster-wb-dag-item${isFocused ? ' is-focused' : ''}" data-cluster-dag-node="${escapeHtml(item.dagId)}:${escapeHtml(item.nodeId)}"${isFocused ? ' data-cluster-dag-focused="true"' : ''}>
                    <div class="agent-ws-section-head">
                      <div class="cluster-wb-head-group">
                        <span class="cluster-wb-pill is-slurm" data-cluster-target-badge="slurm">Slurm</span>
                        <strong>${escapeHtml(item.nodeLabel)}</strong>
                        <span class="cluster-wb-muted">(${escapeHtml(item.dagName)})</span>
                      </div>
                      <div class="cluster-wb-head-group">
                        <span class="cluster-wb-state-badge">${escapeHtml(item.slurmStatus)}</span>
                        ${
                          item.slurmJobId
                            ? `<button type="button" class="agent-ws-btn cluster-wb-btn-sm" data-cluster-tail-dag-job="${escapeHtml(item.slurmJobId)}" data-cursor="pointer" data-tooltip="Tail stdout and stderr logs for DAG Slurm job ${escapeHtml(item.slurmJobId)}">Tail Job ${escapeHtml(item.slurmJobId)}</button>`
                            : ''
                        }
                      </div>
                    </div>
                    <div class="cluster-wb-muted" data-cluster-dag-resources>${escapeHtml(formatDagSlurmResources(item.slurmSpec))}</div>
                    ${
                      item.sbatchPreview && item.status === 'pending_approval'
                        ? `<details class="cluster-wb-dag-preview" open>
                            <summary data-cursor="pointer">Pending Approval Gate: sbatch Script Preview</summary>
                            <pre class="cluster-wb-code" tabindex="0" aria-label="Pending sbatch script preview" data-cluster-dag-sbatch-preview><code>${escapeHtml(truncateClusterHead(item.sbatchPreview, MAX_DAG_SBATCH_PREVIEW_CHARS))}</code></pre>
                          </details>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('')}
          </div>`;

    card.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Orchestrator DAG Slurm Pipelines (${items.length})</h4>
      </div>
      ${focusBannerHtml}
      ${bodyHtml}
    `;

    card.querySelector<HTMLButtonElement>('[data-cluster-handoff-dismiss]')?.addEventListener('click', () => {
      this.focusedDagTarget = null;
      this.render();
    });

    card.querySelectorAll<HTMLButtonElement>('[data-cluster-tail-dag-job]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jid = btn.getAttribute('data-cluster-tail-dag-job') ?? '';
        void this.loadJobLogs(jid);
      });
    });

    return card;
  }

  private buildSbatchBuilderSection(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-form-card cluster-wb-card';
    card.setAttribute('aria-label', 'Slurm sbatch Script Builder');

    const toolkitOptions = SLURM_TOOLKIT_PRESETS.map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" ${p.id === this.draft.toolkit ? 'selected' : ''}>${escapeHtml(p.label)}</option>`,
    ).join('');

    const activePreset =
      SLURM_TOOLKIT_PRESETS.find((p) => p.id === this.draft.toolkit) ?? SLURM_TOOLKIT_PRESETS[0];

    const isCustomPy = this.draft.toolkit === 'custom_python';
    const previewCurrent = this.hasCurrentPreview();
    const slurmCanSubmit = Boolean(this.status?.binaries.sbatch);
    const canSubmit = slurmCanSubmit && previewCurrent && this.confirmChecked && !this.submitting;

    const previewBlock = this.previewLoading && !this.preview
      ? `<div class="cluster-wb-preview-box" data-cluster-preview-box>
          ${renderSkeletonLines({
            label: 'Generating sbatch script preview',
            widths: [48, 86, 72, 64],
            includeTitle: true,
            compact: true,
          })}
        </div>`
      : this.preview
        ? `
        <div class="cluster-wb-preview-box" data-cluster-preview-box>
          <div class="agent-ws-section-head">
            <h4>Generated Script Preview (${escapeHtml(this.preview.script_filename)})</h4>
            <div class="agent-ws-form-actions">
              <button type="button" class="agent-ws-btn" data-cluster-copy-script data-cursor="pointer" data-tooltip="Copy generated sbatch script to clipboard">Copy Script</button>
              <button type="button" class="agent-ws-btn" data-cluster-download-script data-cursor="pointer" data-tooltip="Download reproducible .sbatch file">Download .sbatch</button>
            </div>
          </div>
          ${
            this.preview.warnings.length > 0
              ? `<div class="cluster-wb-notice" role="status">${this.preview.warnings.map((w) => `<div>${escapeHtml(w)}</div>`).join('')}</div>`
              : ''
          }
          <pre class="cluster-wb-code" tabindex="0" aria-label="Generated sbatch script preview"><code>${escapeHtml(truncateClusterHead(this.preview.script, MAX_CLUSTER_PREVIEW_CHARS))}</code></pre>
        </div>
      `
        : '';

    const submitSuccessHtml = this.submitResult
      ? `<div class="cluster-wb-success" role="status" data-cluster-submit-result>
          <div><strong>Submitted Slurm Job ${escapeHtml(this.submitResult.job_id)}</strong> (${escapeHtml(this.submitResult.job_name)})</div>
          <div>Script: <code>${escapeHtml(this.submitResult.script_path)}</code></div>
          <div>Stdout: <code>${escapeHtml(this.submitResult.log_path)}</code></div>
        </div>`
      : '';

    const timelimitWarn = checkPartitionTimelimitWarning(
      this.draft,
      this.status?.partitions ?? [],
    );

    const numVal = (n: number): string => (Number.isFinite(n) ? String(n) : '');

    card.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Reproducible sbatch Script Builder</h4>
        <span class="cluster-wb-muted">${escapeHtml(activePreset.description)}</span>
      </div>

      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Astrophysics Toolkit</span>
          <select data-cluster-field="toolkit" data-cursor="pointer">${toolkitOptions}</select>
        </label>
        <label class="agent-ws-field agent-ws-grow">
          <span>Job Name</span>
          <input type="text" data-cluster-field="jobName" value="${escapeHtml(this.draft.jobName)}" placeholder="halosight_yt" />
        </label>
        <label class="agent-ws-field">
          <span>Partition</span>
          <input type="text" data-cluster-field="partition" value="${escapeHtml(this.draft.partition)}" placeholder="htc" />
        </label>
        <label class="agent-ws-field">
          <span>QOS (optional)</span>
          <input type="text" data-cluster-field="qos" value="${escapeHtml(this.draft.qos)}" placeholder="public / debug" />
        </label>
        <label class="agent-ws-field">
          <span>Account (optional)</span>
          <input type="text" data-cluster-field="account" value="${escapeHtml(this.draft.account)}" placeholder="grp_astro" />
        </label>
      </div>

      <div class="agent-ws-form-row">
        <label class="agent-ws-field">
          <span>Nodes</span>
          <input type="number" min="1" max="64" data-cluster-field="nodes" value="${numVal(this.draft.nodes)}" />
        </label>
        <label class="agent-ws-field">
          <span>Tasks / Node</span>
          <input type="number" min="1" max="256" data-cluster-field="ntasksPerNode" value="${numVal(this.draft.ntasksPerNode)}" />
        </label>
        <label class="agent-ws-field">
          <span>CPUs per Task</span>
          <input type="number" min="1" max="256" data-cluster-field="cpusPerTask" value="${numVal(this.draft.cpusPerTask)}" />
        </label>
        <label class="agent-ws-field">
          <span>Memory (GB)</span>
          <input type="number" min="1" max="2048" data-cluster-field="memGb" value="${numVal(this.draft.memGb)}" />
        </label>
        <label class="agent-ws-field">
          <span>GPUs</span>
          <input type="number" min="0" max="16" data-cluster-field="gpus" value="${numVal(this.draft.gpus)}" />
        </label>
        <label class="agent-ws-field">
          <span>GPU Type (optional)</span>
          <input type="text" data-cluster-field="gpuType" value="${escapeHtml(this.draft.gpuType)}" placeholder="a100" />
        </label>
        <label class="agent-ws-field">
          <span>Walltime (HH:MM:SS)</span>
          <input type="text" data-cluster-field="walltime" value="${escapeHtml(this.draft.walltime)}" placeholder="02:00:00" />
        </label>
      </div>

      <div class="agent-ws-form-row">
        ${
          isCustomPy
            ? `<label class="agent-ws-field agent-ws-grow">
                <span>Python Command (argv tokens, no shell operators)</span>
                <input type="text" data-cluster-field="pythonCommand" value="${escapeHtml(this.draft.pythonCommand)}" placeholder="scripts/run_analysis.py --snapshot snap_099.hdf5" />
              </label>`
            : `<label class="agent-ws-field agent-ws-grow">
                <span>Input Snapshot / Parameter File</span>
                <input type="text" data-cluster-field="inputPath" value="${escapeHtml(this.draft.inputPath)}" placeholder="${escapeHtml(activePreset.defaultInputPath)}" />
              </label>`
        }
        <label class="agent-ws-field agent-ws-grow">
          <span>Output Subdirectory (optional)</span>
          <input type="text" data-cluster-field="outputDir" value="${escapeHtml(this.draft.outputDir)}" placeholder="defaults to workspace slurm_jobs" />
        </label>
        <label class="agent-ws-field agent-ws-grow">
          <span>Working Dir --chdir (optional)</span>
          <input type="text" data-cluster-field="workingDir" value="${escapeHtml(this.draft.workingDir)}" placeholder="defaults to output dir" />
        </label>
      </div>

      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Environment Modules (optional, space/comma separated)</span>
          <input type="text" data-cluster-field="modules" value="${escapeHtml(this.draft.modules)}" placeholder="mamba/latest openmpi/4.1.5" />
        </label>
        <label class="agent-ws-field agent-ws-grow">
          <span>Conda / Mamba Env (optional)</span>
          <input type="text" data-cluster-field="condaEnv" value="${escapeHtml(this.draft.condaEnv)}" placeholder="astro-sol" />
        </label>
      </div>

      ${timelimitWarn ? `<div class="cluster-wb-notice" role="status" data-cluster-timelimit-warn>${escapeHtml(timelimitWarn)}</div>` : ''}
      ${this.previewError ? `<div class="agent-ws-status is-error" role="alert">${escapeHtml(this.previewError)}</div>` : ''}

      <div class="agent-ws-form-actions">
        <button type="button" class="agent-ws-btn agent-ws-btn-primary" data-cluster-preview-btn data-cursor="${this.previewLoading ? 'not-allowed' : 'pointer'}" data-tooltip="Validate parameters and render reproducible sbatch script" ${this.previewLoading ? 'disabled' : ''}>
          ${this.previewLoading ? 'Generating...' : 'Generate sbatch Preview'}
        </button>
      </div>

      ${previewBlock}

      <div class="cluster-wb-confirm-gate">
        <label class="agent-ws-check" data-cursor="${previewCurrent ? 'pointer' : 'not-allowed'}">
          <input type="checkbox" data-cluster-confirm-check data-cursor="${previewCurrent ? 'pointer' : 'not-allowed'}" ${previewCurrent && this.confirmChecked ? 'checked' : ''} ${previewCurrent ? '' : 'disabled'} />
          <span>I have reviewed the generated sbatch script and resource limits and confirm Slurm submission.</span>
        </label>
        <button type="button" class="agent-ws-btn agent-ws-btn-primary" data-cluster-submit-btn data-cursor="${canSubmit ? 'pointer' : 'not-allowed'}" data-tooltip="${
          !previewCurrent
            ? 'Generate a current sbatch preview for these settings before confirming submission'
            : slurmCanSubmit
              ? 'Write validated script to workspace and submit via argv-only sbatch'
              : 'Slurm sbatch is unavailable on this host; download the preview script instead'
        }" ${canSubmit ? '' : 'disabled'}>
          ${this.submitting ? 'Submitting...' : 'Submit to Slurm'}
        </button>
      </div>

      ${this.submitError ? `<div class="agent-ws-status is-error" role="alert">${escapeHtml(this.submitError)}</div>` : ''}
      ${submitSuccessHtml}
    `;

    // Wire form inputs
    card.querySelector<HTMLSelectElement>('[data-cluster-field="toolkit"]')?.addEventListener('change', (ev) => {
      const next = (ev.target as HTMLSelectElement).value as SlurmToolkitId;
      const prevPartition = this.draft.partition;
      const prevAccount = this.draft.account;
      const prevQos = this.draft.qos;
      const prevModules = this.draft.modules;
      const prevConda = this.draft.condaEnv;
      this.draft = createDefaultSbatchDraft(next);
      if (prevPartition) this.draft.partition = prevPartition;
      if (prevAccount) this.draft.account = prevAccount;
      if (prevQos) this.draft.qos = prevQos;
      if (prevModules) this.draft.modules = prevModules;
      if (prevConda) this.draft.condaEnv = prevConda;
      this.invalidatePreview();
      this.render();
    });

    const syncDraftEditedState = () => {
      this.invalidatePreview();
      const previewBtn = card.querySelector<HTMLButtonElement>('[data-cluster-preview-btn]');
      if (previewBtn) {
        previewBtn.disabled = false;
        previewBtn.dataset.cursor = 'pointer';
        previewBtn.textContent = 'Generate sbatch Preview';
      }
      const previewBox = card.querySelector<HTMLElement>('[data-cluster-preview-box]');
      if (previewBox) previewBox.remove();
      const confirmEl = card.querySelector<HTMLInputElement>('[data-cluster-confirm-check]');
      if (confirmEl) {
        confirmEl.checked = false;
        confirmEl.disabled = true;
        confirmEl.dataset.cursor = 'not-allowed';
        const confirmLabel = confirmEl.closest<HTMLElement>('.agent-ws-check');
        if (confirmLabel) confirmLabel.dataset.cursor = 'not-allowed';
      }
      const submitEl = card.querySelector<HTMLButtonElement>('[data-cluster-submit-btn]');
      if (submitEl) {
        submitEl.disabled = true;
        submitEl.dataset.cursor = 'not-allowed';
        submitEl.setAttribute(
          'data-tooltip',
          'Generate a current sbatch preview for these settings before confirming submission',
        );
      }
    };

    const bindText = (field: keyof SbatchFormDraft, attr: string) => {
      card.querySelector<HTMLInputElement>(`[data-cluster-field="${attr}"]`)?.addEventListener('input', (ev) => {
        (this.draft as unknown as Record<string, string>)[field] = (ev.target as HTMLInputElement).value;
        if (field === 'partition') {
          this.partitionUserEdited = true;
        }
        syncDraftEditedState();
      });
    };
    const bindNum = (field: keyof SbatchFormDraft, attr: string) => {
      card.querySelector<HTMLInputElement>(`[data-cluster-field="${attr}"]`)?.addEventListener('input', (ev) => {
        const raw = (ev.target as HTMLInputElement).value.trim();
        if (!raw) {
          (this.draft as unknown as Record<string, number>)[field] = Number.NaN;
        } else {
          const parsed = Number(raw);
          (this.draft as unknown as Record<string, number>)[field] = Number.isInteger(parsed)
            ? parsed
            : Number.NaN;
        }
        syncDraftEditedState();
      });
    };

    bindText('jobName', 'jobName');
    bindText('partition', 'partition');
    bindText('qos', 'qos');
    bindText('account', 'account');
    bindText('gpuType', 'gpuType');
    bindText('walltime', 'walltime');
    bindText('outputDir', 'outputDir');
    bindText('workingDir', 'workingDir');
    bindText('modules', 'modules');
    bindText('condaEnv', 'condaEnv');
    bindText('inputPath', 'inputPath');
    bindText('pythonCommand', 'pythonCommand');
    bindNum('nodes', 'nodes');
    bindNum('ntasksPerNode', 'ntasksPerNode');
    bindNum('cpusPerTask', 'cpusPerTask');
    bindNum('memGb', 'memGb');
    bindNum('gpus', 'gpus');

    card.querySelector<HTMLButtonElement>('[data-cluster-preview-btn]')?.addEventListener('click', () => {
      void this.requestPreview();
    });

    card.querySelector<HTMLButtonElement>('[data-cluster-copy-script]')?.addEventListener('click', () => {
      if (this.preview?.script) {
        const filename = this.preview.script_filename;
        void copyTextToClipboard(this.preview.script)
          .then((ok) => {
            if (!this.destroyed && ok) {
              this.onNotify?.('Copied sbatch script', filename);
            }
          })
          .catch(() => {
            // Clipboard unavailable in this context
          });
      }
    });

    card.querySelector<HTMLButtonElement>('[data-cluster-download-script]')?.addEventListener('click', () => {
      if (this.preview?.script) {
        triggerBlobDownload(
          new Blob([this.preview.script], { type: 'text/x-shellscript;charset=utf-8' }),
          this.preview.script_filename,
        );
      }
    });

    card.querySelector<HTMLInputElement>('[data-cluster-confirm-check]')?.addEventListener('change', (ev) => {
      this.confirmChecked = (ev.target as HTMLInputElement).checked;
      // Update submit button state in-place without rebuilding DOM so keyboard focus remains on the checkbox.
      const submitEl = card.querySelector<HTMLButtonElement>('[data-cluster-submit-btn]');
      if (submitEl) {
        const currentPreview = this.hasCurrentPreview();
        const sbatchAvail = Boolean(this.status?.binaries?.sbatch);
        const canSub = sbatchAvail && currentPreview && this.confirmChecked && !this.submitting;
        submitEl.disabled = !canSub;
        submitEl.dataset.cursor = canSub ? 'pointer' : 'not-allowed';
        submitEl.setAttribute(
          'data-tooltip',
          !currentPreview
            ? 'Generate a current sbatch preview for these settings before confirming submission'
            : !sbatchAvail
              ? 'Slurm sbatch is unavailable on this host; download the preview script instead'
              : this.confirmChecked
                ? 'Write validated script to workspace and submit via argv-only sbatch'
                : 'Confirm script review before submitting to Slurm',
        );
      }
    });

    card.querySelector<HTMLButtonElement>('[data-cluster-submit-btn]')?.addEventListener('click', () => {
      void this.submitBatchJob();
    });

    return card;
  }

  private buildLogViewerSection(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-card cluster-wb-card';
    card.setAttribute('aria-label', 'Slurm Job Log Viewer');

    const logsHtml = this.logLoading
      ? renderSkeletonLines({
          label: 'Loading Slurm job logs',
          widths: [40, 88, 76, 62],
          includeTitle: true,
          compact: true,
        })
      : this.logData
        ? `
        <div class="cluster-wb-logs-grid">
          <div class="cluster-wb-log-pane">
            <div class="cluster-wb-log-head">
              <span>stdout ${this.logData.stdout_truncated ? '(truncated tail)' : ''}</span>
              <code>${escapeHtml(this.logData.stdout_path ?? 'none')}</code>
            </div>
            <pre class="cluster-wb-code cluster-wb-log-pre" tabindex="0" role="log" aria-label="Job stdout log">${escapeHtml(this.logData.stdout || '(empty stdout)')}</pre>
          </div>
          <div class="cluster-wb-log-pane">
            <div class="cluster-wb-log-head">
              <span>stderr ${this.logData.stderr_truncated ? '(truncated tail)' : ''}</span>
              <code>${escapeHtml(this.logData.stderr_path ?? 'none')}</code>
            </div>
            <pre class="cluster-wb-code cluster-wb-log-pre" tabindex="0" role="log" aria-label="Job stderr log">${escapeHtml(this.logData.stderr || '(empty stderr)')}</pre>
          </div>
        </div>
      `
        : '<div class="cluster-wb-empty">Select a job from the queue or enter a Slurm Job ID to tail bounded stdout and stderr logs.</div>';

    card.innerHTML = `
      <div class="agent-ws-section-head">
        <h4>Live Job Log Viewer</h4>
      </div>
      <div class="agent-ws-form-row">
        <label class="agent-ws-field agent-ws-grow">
          <span>Slurm Job ID</span>
          <input type="text" data-cluster-log-job-id value="${escapeHtml(this.selectedLogJobId)}" placeholder="e.g. 3004123" />
        </label>
        <div class="agent-ws-form-actions">
          <button type="button" class="agent-ws-btn" data-cluster-load-logs data-cursor="${this.logLoading ? 'not-allowed' : 'pointer'}" data-tooltip="Fetch bounded tail of stdout and stderr logs for this job" ${this.logLoading ? 'disabled' : ''}>
            ${this.logLoading ? 'Tailing...' : 'Tail Logs'}
          </button>
        </div>
      </div>
      ${this.logError ? `<div class="agent-ws-status is-error" role="alert">${escapeHtml(this.logError)}</div>` : ''}
      ${logsHtml}
    `;

    const inputEl = card.querySelector<HTMLInputElement>('[data-cluster-log-job-id]');
    inputEl?.addEventListener('input', () => {
      this.selectedLogJobId = inputEl.value;
    });
    inputEl?.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void this.loadJobLogs(this.selectedLogJobId);
      }
    });
    card.querySelector<HTMLButtonElement>('[data-cluster-load-logs]')?.addEventListener('click', () => {
      void this.loadJobLogs(this.selectedLogJobId);
    });

    return card;
  }
}
