/** Scheduler states (Slurm, PBS, LSF) where the job already has a node and cgs-server is starting. */
const STARTING_STATES = new Set(['RUNNING', 'CONFIGURING', 'COMPLETING', 'R', 'RUN', 'B']);

/** Button label for a batch job that is submitted but not yet running, or null. */
export function queuedJobLabel(
  st: { state: string; job_id?: string | null; job_state?: string | null } | null,
): string | null {
  if (st?.state !== 'connecting' || !st.job_id) return null;
  const js = st.job_state?.toUpperCase();
  return `Job ${st.job_id} ${!js ? 'submitted' : STARTING_STATES.has(js) ? 'starting' : 'queued'}`;
}

export interface RemoteResourceInput {
  cpus: number;
  ram_gb: number;
  gpus?: number;
  partition?: string | null;
  walltime: string;
  remote_snapshot?: string | null;
}

const SHELL_META_RE = /[;|&$`<>(){}\\'"*?~!\r\n\0]/;
const PARTITION_RE = /^[A-Za-z0-9._,-]{1,64}$/;
const REMOTE_PATH_RE = /^[A-Za-z0-9._/-]{1,256}$/;
const WALLTIME_RE = /^(\d{1,3}):(\d{2}):(\d{2})$/;

/** Client-side pre-flight validation matching cgs-server remote_ssh C5 allowlists. */
export function validateRemoteResources(input: RemoteResourceInput): string | null {
  if (!Number.isInteger(input.cpus) || input.cpus < 1 || input.cpus > 1024) {
    return 'CPU cores must be between 1 and 1024.';
  }
  if (!Number.isInteger(input.ram_gb) || input.ram_gb < 1 || input.ram_gb > 8192) {
    return 'Memory must be between 1 and 8192 GB.';
  }
  const gpus = input.gpus ?? 0;
  if (!Number.isInteger(gpus) || gpus < 0 || gpus > 16) {
    return 'GPUs must be between 0 and 16.';
  }

  const wt = input.walltime.trim();
  const wtMatch = WALLTIME_RE.exec(wt);
  if (!wtMatch || SHELL_META_RE.test(wt)) {
    return 'Walltime must use HH:MM:SS format (e.g. 02:00:00).';
  }
  const hours = Number(wtMatch[1]);
  const mins = Number(wtMatch[2]);
  const secs = Number(wtMatch[3]);
  if (hours > 720 || mins >= 60 || secs >= 60 || (hours === 0 && mins === 0 && secs === 0)) {
    return 'Walltime must be between 00:00:01 and 720:59:59.';
  }

  const part = input.partition?.trim() ?? '';
  if (part) {
    if (part.startsWith('-') || part.includes('..') || SHELL_META_RE.test(part) || !PARTITION_RE.test(part)) {
      return 'Partition contains invalid characters.';
    }
  }

  const snap = input.remote_snapshot?.trim() ?? '';
  if (snap) {
    if (snap.startsWith('-') || snap.includes('..') || SHELL_META_RE.test(snap) || !REMOTE_PATH_RE.test(snap)) {
      return 'Remote snapshot path contains invalid characters.';
    }
  }

  return null;
}

/** Resolve TopHeader / StatusBar display target from a `/api/remote/status` payload. */
export function resolveRemoteDisplayTarget(
  st: {
    mode?: 'local' | 'remote';
    state?: string;
    remote_node?: string | null;
    profile?: { ssh_host?: string | null } | null;
  } | null,
): { mode: 'local' | 'remote'; host: string | null } {
  if (!st || st.mode !== 'remote' || (st.state && st.state !== 'connected')) {
    return { mode: 'local', host: null };
  }
  const host = (st.remote_node || st.profile?.ssh_host || '').trim() || null;
  return host ? { mode: 'remote', host } : { mode: 'local', host: null };
}

const GPU_TYPE_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,47}$/;

/**
 * Extract a validated Slurm GPU model name from a GRES specification such as
 * `gpu:a100:4(S:0-1)` or `gpu:2(S:0-1)`. Returns `null` when no model is specified
 * or the token fails the C5 allowlist (`validate_optional_gpu_type`).
 */
export function parseSlurmGpuTypeFromGres(gres: string): string | null {
  for (const rawEntry of gres.split(',')) {
    // Strip Slurm topology/socket suffixes like `(S:0-1)` before splitting on `:`.
    const cleaned = rawEntry.trim().replace(/\([^)]*\)/g, '').trim();
    if (!cleaned.toLowerCase().startsWith('gpu:')) continue;
    const parts = cleaned.split(':');
    if (parts.length < 2) continue;
    const candidate = parts[1].trim();
    if (!candidate || /^\d+$/.test(candidate)) continue;
    if (candidate.startsWith('-') || candidate.includes('..') || SHELL_META_RE.test(candidate)) {
      continue;
    }
    if (GPU_TYPE_RE.test(candidate)) {
      return candidate.toLowerCase();
    }
  }
  return null;
}
