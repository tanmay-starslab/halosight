/**
 * The DREAMS Project catalog labels and a Globus transfer command checker.
 *
 * Collection endpoint ID and remote paths are NOT known to HaloSight: they come from the
 * DREAMS Globus collection documentation (access to the snapshots is granted per user)
 * and are always user-supplied. Nothing here hosts or mirrors DREAMS snapshots; the
 * derived products of the 12 DREAMS galaxies in the CGM tab are catalog objects (catalog_901.json).
 *
 * Data access docs: https://dreams-project.readthedocs.io/en/latest/data_access.html
 * Mass-Varied Suite: Garcia, Torrey et al. 2026 (arXiv:2612.02576)
 */

import { API_BASE } from '../api/client';

export const DREAMS_DATA_ACCESS_URL =
  'https://dreams-project.readthedocs.io/en/latest/data_access.html';

export const DREAMS_MASS_VARIED_ARXIV_URL = 'https://arxiv.org/abs/2612.02576';

export const DREAMS_MASS_VARIED_CITATION = 'Garcia, Torrey et al. 2026 (arXiv:2612.02576)';

export type DreamsDmModelId = 'cdm' | 'wdm' | 'hpeak_kpeak' | 'ethos' | 'atomic_dm';

export type DreamsSuiteId = 'mw_zoom' | 'dwarf_zoom' | 'mass_varied' | 'cosmobox';

export type DreamsCodeId = 'illustristng_arepo' | 'ramses' | 'nbody';

export interface DreamsDmModelSpec {
  id: DreamsDmModelId;
  label: string;
  shortLabel: string;
  summary: string;
}

export interface DreamsSuiteSpec {
  id: DreamsSuiteId;
  label: string;
  codes: DreamsCodeId[];
  summary: string;
  reference?: string;
  referenceUrl?: string;
}

export interface DreamsCodeSpec {
  id: DreamsCodeId;
  label: string;
  snapshotPattern: string;
  catalogPattern: string;
  importerNote: string;
}

export const DREAMS_DM_MODELS: readonly DreamsDmModelSpec[] = [
  {
    id: 'cdm',
    label: 'CDM',
    shortLabel: 'CDM',
    summary: 'Cold Dark Matter fiducial and astrophysical/cosmological parameter sweeps',
  },
  {
    id: 'wdm',
    label: 'WDM',
    shortLabel: 'WDM',
    summary: 'Warm Dark Matter thermal-relic mass variations with small-scale power suppression',
  },
  {
    id: 'hpeak_kpeak',
    label: 'h-peak/k-peak',
    shortLabel: 'h-peak/k-peak',
    summary: 'Non-CDM primordial power spectrum bump models parameterized by peak scale and amplitude',
  },
  {
    id: 'ethos',
    label: 'ETHOS',
    shortLabel: 'ETHOS',
    summary: 'Effective Theory of Structure Formation with dark acoustic oscillations and self-interactions',
  },
  {
    id: 'atomic_dm',
    label: 'Atomic DM',
    shortLabel: 'Atomic DM',
    summary: 'Dissipative atomic dark matter suites exploring dark cooling and dark-disk morphology',
  },
] as const;

export const DREAMS_SIMULATION_CODES: readonly DreamsCodeSpec[] = [
  {
    id: 'illustristng_arepo',
    label: 'IllustrisTNG/Arepo',
    snapshotPattern: 'snap_*.hdf5',
    catalogPattern: 'fof_subhalo_tab_*.hdf5',
    importerNote: 'Opens directly in HaloSight Local Files and Supplementary Catalogs',
  },
  {
    id: 'ramses',
    label: 'RAMSES',
    snapshotPattern: 'output_*/info_*.txt',
    catalogPattern: 'halo_catalog_*.hdf5',
    importerNote: 'AMR snapshots supported directly via HaloSight Universal Importer',
  },
  {
    id: 'nbody',
    label: 'N-body',
    snapshotPattern: 'snap_*.hdf5',
    catalogPattern: 'fof_subhalo_tab_*.hdf5',
    importerNote: 'Dark-matter-only counterpart snapshots open directly in HaloSight',
  },
] as const;

export const DREAMS_SUITES: readonly DreamsSuiteSpec[] = [
  {
    id: 'mw_zoom',
    label: 'MW Zoom-in',
    codes: ['illustristng_arepo', 'nbody'],
    summary: 'Milky Way-mass zoom-in suites sampling dark matter physics and baryonic feedback',
  },
  {
    id: 'dwarf_zoom',
    label: 'Dwarf Zoom-in',
    codes: ['illustristng_arepo', 'ramses', 'nbody'],
    summary: 'High-resolution dwarf galaxy zoom-ins sensitive to small-scale dark matter structure',
  },
  {
    id: 'mass_varied',
    label: 'Mass-Varied',
    codes: ['illustristng_arepo', 'nbody'],
    summary: 'Mass-Varied Suite spanning dwarf-to-group halos across varied cosmology and feedback',
    reference: DREAMS_MASS_VARIED_CITATION,
    referenceUrl: DREAMS_MASS_VARIED_ARXIV_URL,
  },
  {
    id: 'cosmobox',
    label: 'CosmoBox',
    codes: ['illustristng_arepo', 'ramses', 'nbody'],
    summary: 'Uniform cosmological volumes across dark matter models and hydrodynamical codes',
  },
] as const;

/** Names the server's `POST /api/dreams/globus-plan` accepts (crates/cgs-server/src/dreams_api.rs). */
const API_SIM_TYPE: Record<DreamsSuiteId, string> = {
  mw_zoom: 'MW_ZoomIn',
  dwarf_zoom: 'Dwarf_ZoomIn',
  mass_varied: 'MassVaried_ZoomIn',
  cosmobox: 'CosmoBox',
};
const API_DM_MODEL: Record<DreamsDmModelId, string> = {
  cdm: 'CDM',
  wdm: 'WDM',
  hpeak_kpeak: 'h-peak/k-peak',
  ethos: 'ETHOS',
  atomic_dm: 'AtomicDM',
};
const API_CODE: Record<DreamsCodeId, string> = {
  illustristng_arepo: 'IllustrisTNG (Arepo)',
  ramses: 'RAMSES',
  nbody: 'N-body',
};

export interface DreamsGlobusPlanRequest {
  dm_model: DreamsDmModelId;
  suite: DreamsSuiteId;
  code?: DreamsCodeId;
  /** Absolute folder on the user's machine. */
  local_destination: string;
  /** From the DREAMS Globus collection documentation. */
  source_endpoint: string;
  /** From the DREAMS Globus collection documentation. */
  source_path: string;
  /** The user's own Globus endpoint ID. */
  local_endpoint: string;
}

export interface SanitizedDestinationResult {
  sanitized: string;
  modified: boolean;
  warnings: string[];
}

export interface DreamsGlobusPlanResponse {
  dm_model: DreamsDmModelId;
  suite: DreamsSuiteId;
  code: DreamsCodeId;
  local_destination: string;
  /** Empty until every user-supplied field is valid. */
  globus_command: string;
  /** Names of user-supplied fields that are empty or invalid. */
  missing: string[];
  expected_files: string[];
  data_access_url: string;
  warnings: string[];
  /** 'api': server validated the request. 'offline': checked in the browser only. */
  source: 'api' | 'offline';
  /** Why the server was not used, when it was asked. */
  notice?: string;
}

const VALID_DM_SET = new Set<string>(DREAMS_DM_MODELS.map((m) => m.id));
const VALID_SUITE_SET = new Set<string>(DREAMS_SUITES.map((s) => s.id));
const VALID_CODE_SET = new Set<string>(DREAMS_SIMULATION_CODES.map((c) => c.id));

const SHELL_METACHAR_RE = /[;&|$`(){}[\]<>!\\"'*?]/;
const SHELL_METACHAR_GLOBAL_RE = /[;&|$`(){}[\]<>!\\"'*?]/g;
// Same alphabet as the server's validate_safe_local_path.
const UNSAFE_PATH_CHAR_GLOBAL_RE = /[^A-Za-z0-9._/-]/g;
const ENDPOINT_RE = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
const MAX_LOCAL_PATH_LEN = 256;
const MAX_REMOTE_PATH_LEN = 512;
const REDACT_SECRET_RE =
  /\b((?:Bearer|Basic)\s+)\S+|\b(hf_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b|(?<![A-Za-z0-9])((?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|secret|password)\s*[=:]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)/gi;

const hasControlChar = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};
const removeControlChars = (s: string): string => {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) out += s[i];
  }
  return out;
};
const replaceControlCharsWithSpace = (s: string): string => {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : s[i];
  }
  return out;
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (obj: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const own = (obj: Record<string, unknown>, key: string): unknown => (hasOwn(obj, key) ? obj[key] : undefined);

function sanitizeErrorDetail(raw: string): string {
  const collapsed = replaceControlCharsWithSpace(raw).replace(/\s+/g, ' ').trim();
  const redacted = collapsed.replace(REDACT_SECRET_RE, (_m, bearer?: string, _tok?: string, kv?: string) => {
    if (bearer) return `${bearer}[redacted]`;
    if (kv) return `${kv}[redacted]`;
    return '[redacted]';
  });
  return redacted.length > 240 ? `${redacted.slice(0, 237)}...` : redacted;
}

export function normalizeDmModel(raw: string): DreamsDmModelId {
  return typeof raw === 'string' && VALID_DM_SET.has(raw) ? (raw as DreamsDmModelId) : 'cdm';
}

export function normalizeSuite(raw: string): DreamsSuiteId {
  return typeof raw === 'string' && VALID_SUITE_SET.has(raw) ? (raw as DreamsSuiteId) : 'mass_varied';
}

export function normalizeCode(raw: string | undefined, suite: DreamsSuiteId): DreamsCodeId {
  const suiteSpec = DREAMS_SUITES.find((s) => s.id === suite) ?? DREAMS_SUITES[0];
  if (typeof raw === 'string' && VALID_CODE_SET.has(raw)) {
    return raw as DreamsCodeId;
  }
  return suiteSpec.codes[0] ?? 'illustristng_arepo';
}

/**
 * Sanitizes a user-provided absolute local folder for use in a `globus transfer` command.
 * Empty input stays empty (the user must choose a folder); the server rejects relative paths
 * by making them absolute, so only absolute paths are accepted.
 */
export function sanitizeLocalDestinationPath(rawPath: string): SanitizedDestinationResult {
  const warnings: string[] = [];
  if (rawPath === null || rawPath === undefined) {
    return { sanitized: '', modified: false, warnings };
  }
  if (typeof rawPath !== 'string') {
    warnings.push('Use an absolute folder such as /scratch/you/dreams.');
    return { sanitized: '', modified: true, warnings };
  }
  const trimmed = rawPath.trim();
  if (!trimmed) return { sanitized: '', modified: false, warnings };

  let cleaned = trimmed;
  if (SHELL_METACHAR_RE.test(cleaned) || hasControlChar(cleaned)) {
    warnings.push('Removed shell characters from the folder.');
    cleaned = removeControlChars(cleaned).replace(SHELL_METACHAR_GLOBAL_RE, '');
  }
  const safeChars = cleaned.replace(UNSAFE_PATH_CHAR_GLOBAL_RE, '_');
  if (safeChars !== cleaned) {
    warnings.push('Replaced unsupported characters in the folder.');
    cleaned = safeChars;
  }

  const segments: string[] = [];
  let strippedTraversal = false;
  let strippedLeadingDash = false;
  for (const seg of cleaned.split('/').filter((x) => x.length > 0)) {
    const noDash = seg.replace(/^-+/, '');
    if (noDash !== seg) strippedLeadingDash = true;
    if (!noDash) continue;
    if (noDash === '..' || noDash === '.') {
      strippedTraversal = true;
      continue;
    }
    segments.push(noDash);
  }
  if (strippedLeadingDash) warnings.push('Removed leading dashes from folder segments.');
  if (strippedTraversal) warnings.push('Removed . and .. from the folder.');

  if (!cleaned.startsWith('/') || segments.length === 0) {
    warnings.push('Use an absolute folder such as /scratch/you/dreams.');
    return { sanitized: '', modified: true, warnings };
  }
  const rebuilt = `/${segments.join('/')}/`;
  if (rebuilt.length > MAX_LOCAL_PATH_LEN) {
    warnings.push(`Local folder exceeds ${MAX_LOCAL_PATH_LEN} characters.`);
    return { sanitized: '', modified: true, warnings };
  }
  return { sanitized: rebuilt, modified: rebuilt !== trimmed && `${trimmed}/` !== rebuilt, warnings };
}

function expectedFilesFor(code: DreamsCodeId): string[] {
  const spec = DREAMS_SIMULATION_CODES.find((c) => c.id === code);
  return spec ? [spec.snapshotPattern, spec.catalogPattern] : [];
}

function cleanRemotePath(raw: string): string {
  if (typeof raw !== 'string') return '';
  const t = raw.trim();
  if (!t.startsWith('/') || t.length > MAX_REMOTE_PATH_LEN || /[^A-Za-z0-9._/-]/.test(t)) return '';
  const segs = t.split('/').filter((s) => s.length > 0);
  if (segs.length === 0 || segs.some((s) => s === '..' || s === '.' || s.startsWith('-'))) return '';
  return t;
}

/**
 * Builds the plan from user-supplied fields only. The command is emitted only when the
 * collection endpoint, remote path, own endpoint and local folder are all present and valid.
 */
export function buildOfflineGlobusPlan(req: DreamsGlobusPlanRequest): DreamsGlobusPlanResponse {
  const r = isRecord(req) ? req : {};
  const dmModel = normalizeDmModel(own(r, 'dm_model') as string);
  const suite = normalizeSuite(own(r, 'suite') as string);
  const code = normalizeCode(own(r, 'code') as string | undefined, suite);
  const dest = sanitizeLocalDestinationPath(own(r, 'local_destination') as string);
  const rawSrcEp = own(r, 'source_endpoint');
  const rawDstEp = own(r, 'local_endpoint');
  const rawSrcPath = own(r, 'source_path');
  const srcEp = typeof rawSrcEp === 'string' ? rawSrcEp.trim() : '';
  const dstEp = typeof rawDstEp === 'string' ? rawDstEp.trim() : '';
  const srcPath = cleanRemotePath(rawSrcPath as string);

  const missing: string[] = [];
  if (!ENDPOINT_RE.test(srcEp)) missing.push('Collection endpoint ID');
  if (!srcPath) missing.push('Collection path');
  if (!ENDPOINT_RE.test(dstEp)) missing.push('Your endpoint ID');
  if (!dest.sanitized) missing.push('Local folder');

  const globusCommand = missing.length
    ? ''
    : `globus transfer ${srcEp}:${srcPath} ${dstEp}:${dest.sanitized} --recursive --label "HaloSight DREAMS"`;

  return {
    dm_model: dmModel,
    suite,
    code,
    local_destination: dest.sanitized,
    globus_command: globusCommand,
    missing,
    expected_files: expectedFilesFor(code),
    data_access_url: DREAMS_DATA_ACCESS_URL,
    warnings: dest.warnings,
    source: 'offline',
  };
}

/**
 * Asks `POST /api/dreams/globus-plan` to validate the request. The server's `remote_path` and
 * `commands.transfer` are templates built from an unsourced layout, so they are not shown;
 * only its normalised `local_path`, `expected_files` and error text are used. On any failure
 * the browser-checked plan is returned with `notice` saying why.
 */
export async function requestDreamsGlobusPlan(
  req: DreamsGlobusPlanRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<DreamsGlobusPlanResponse> {
  const local = buildOfflineGlobusPlan(req);
  const fail = (notice: string): DreamsGlobusPlanResponse => ({ ...local, notice });
  if (!local.local_destination) return fail('Enter a local folder to check with the server.');

  try {
    const body: Record<string, string> = {
      sim_type: API_SIM_TYPE[local.suite],
      dm_model: API_DM_MODEL[local.dm_model],
      code: API_CODE[local.code],
      local_path: local.local_destination,
    };
    const rawDstEp = isRecord(req) ? own(req, 'local_endpoint') : undefined;
    const dstEp = typeof rawDstEp === 'string' ? rawDstEp.trim() : '';
    if (ENDPOINT_RE.test(dstEp)) {
      body.local_endpoint_id = dstEp;
    }
    const res = await fetchImpl(`${API_BASE}/api/dreams/globus-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res || typeof res !== 'object') {
      return fail('Server reply was not a DREAMS plan.');
    }
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const err = await res.json();
        if (isRecord(err)) {
          const errText = own(err, 'error');
          if (typeof errText === 'string') {
            const cleanedErr = sanitizeErrorDetail(errText);
            if (cleanedErr) detail = cleanedErr;
          }
        }
      } catch {
        /* keep status text */
      }
      return fail(`Server rejected the request: ${detail}`);
    }
    const p = await res.json();
    if (!isRecord(p)) {
      return fail('Server reply was not a DREAMS plan.');
    }
    const localPath = own(p, 'local_path');
    const commands = own(p, 'commands');
    const transfer = isRecord(commands) ? own(commands, 'transfer') : undefined;
    if (typeof localPath !== 'string' || typeof transfer !== 'string') {
      return fail('Server reply was not a DREAMS plan.');
    }
    const normalised = sanitizeLocalDestinationPath(localPath);
    if (!normalised.sanitized) {
      return fail('Server returned an invalid local folder.');
    }
    const rawExpected = own(p, 'expected_files');
    const expectedFiles = Array.isArray(rawExpected)
      ? rawExpected
          .filter((f): f is string => typeof f === 'string')
          .map((f) => f.trim())
          .filter((f) => f.length > 0 && f.length <= 256 && !hasControlChar(f))
      : local.expected_files;
    const synced = buildOfflineGlobusPlan({
      ...(isRecord(req)
        ? req
        : {
            dm_model: local.dm_model,
            suite: local.suite,
            code: local.code,
            source_endpoint: '',
            source_path: '',
            local_endpoint: '',
          }),
      local_destination: normalised.sanitized,
    });
    return {
      ...local,
      local_destination: normalised.sanitized,
      globus_command: synced.globus_command,
      expected_files: expectedFiles,
      warnings: Array.from(new Set([...local.warnings, ...normalised.warnings])),
      source: 'api',
    };
  } catch {
    return fail('Server not reachable.');
  }
}
