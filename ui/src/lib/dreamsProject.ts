/**
 * The DREAMS Project (DaRk mattEr and Astrophysics with Machine learning and Simulations)
 * catalog metadata, official references, and sanitized Globus Transfer Command Builder.
 *
 * Official data access docs:
 *   https://dreams-project.readthedocs.io/en/latest/data_access.html
 * Mass-Varied Suite paper:
 *   Garcia, Torrey et al. 2026 (arXiv:2612.02576)
 */

import { API_BASE } from '../api/client';

export const DREAMS_DATA_ACCESS_URL =
  'https://dreams-project.readthedocs.io/en/latest/data_access.html';

export const DREAMS_MASS_VARIED_ARXIV_URL = 'https://arxiv.org/abs/2612.02576';

export const DREAMS_MASS_VARIED_CITATION = 'Garcia, Torrey et al. 2026 (arXiv:2612.02576)';

export const DREAMS_GLOBUS_SOURCE_ENDPOINT = 'DREAMS_GLOBUS_ENDPOINT_ID';
export const DREAMS_GLOBUS_DEST_ENDPOINT = 'YOUR_LOCAL_GLOBUS_ENDPOINT_ID';

export type DreamsDmModelId = 'cdm' | 'wdm' | 'hpeak_kpeak' | 'ethos' | 'atomic_dm';

export type DreamsSuiteId = 'mw_zoom' | 'dwarf_zoom' | 'mass_varied' | 'cosmobox';

export type DreamsCodeId = 'illustristng_arepo' | 'ramses' | 'nbody';

export interface DreamsDmModelSpec {
  id: DreamsDmModelId;
  label: string;
  shortLabel: string;
  remoteDir: string;
  summary: string;
}

export interface DreamsSuiteSpec {
  id: DreamsSuiteId;
  label: string;
  remoteDir: string;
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
    remoteDir: 'CDM',
    summary: 'Cold Dark Matter fiducial and astrophysical/cosmological parameter sweeps',
  },
  {
    id: 'wdm',
    label: 'WDM',
    shortLabel: 'WDM',
    remoteDir: 'WDM',
    summary: 'Warm Dark Matter thermal-relic mass variations with small-scale power suppression',
  },
  {
    id: 'hpeak_kpeak',
    label: 'h-peak/k-peak',
    shortLabel: 'h-peak/k-peak',
    remoteDir: 'h-peak_k-peak',
    summary: 'Non-CDM primordial power spectrum bump models parameterized by peak scale and amplitude',
  },
  {
    id: 'ethos',
    label: 'ETHOS',
    shortLabel: 'ETHOS',
    remoteDir: 'ETHOS',
    summary: 'Effective Theory of Structure Formation with dark acoustic oscillations and self-interactions',
  },
  {
    id: 'atomic_dm',
    label: 'Atomic DM',
    shortLabel: 'Atomic DM',
    remoteDir: 'Atomic_DM',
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
    remoteDir: 'MW_zooms',
    codes: ['illustristng_arepo', 'nbody'],
    summary: 'Milky Way-mass zoom-in suites sampling dark matter physics and baryonic feedback',
  },
  {
    id: 'dwarf_zoom',
    label: 'Dwarf Zoom-in',
    remoteDir: 'Dwarf_zooms',
    codes: ['illustristng_arepo', 'ramses', 'nbody'],
    summary: 'High-resolution dwarf galaxy zoom-ins sensitive to small-scale dark matter structure',
  },
  {
    id: 'mass_varied',
    label: 'Mass-Varied',
    remoteDir: 'Mass_Varied',
    codes: ['illustristng_arepo', 'nbody'],
    summary: 'Mass-Varied Suite spanning dwarf-to-group halos across varied cosmology and feedback',
    reference: DREAMS_MASS_VARIED_CITATION,
    referenceUrl: DREAMS_MASS_VARIED_ARXIV_URL,
  },
  {
    id: 'cosmobox',
    label: 'CosmoBox',
    remoteDir: 'CosmoBox',
    codes: ['illustristng_arepo', 'ramses', 'nbody'],
    summary: 'Uniform cosmological volumes across dark matter models and hydrodynamical codes',
  },
] as const;

export interface DreamsGlobusPlanRequest {
  dm_model: DreamsDmModelId;
  suite: DreamsSuiteId;
  code?: DreamsCodeId;
  local_destination: string;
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
  remote_path: string;
  local_destination: string;
  globus_command: string;
  data_access_url: string;
  warnings: string[];
  source: 'api' | 'offline';
}

const VALID_DM_SET = new Set<string>(DREAMS_DM_MODELS.map((m) => m.id));
const VALID_SUITE_SET = new Set<string>(DREAMS_SUITES.map((s) => s.id));
const VALID_CODE_SET = new Set<string>(DREAMS_SIMULATION_CODES.map((c) => c.id));

// Characters that could break out of quotes or trigger shell expansion/command chaining.
const SHELL_METACHAR_RE = /[;&|$`(){}[\]<>!\\"'*?\r\n\t\0]/g;
// Allowed safe POSIX path characters after sanitization.
const UNSAFE_PATH_CHAR_RE = /[^A-Za-z0-9._/~+-]/g;

export function normalizeDmModel(raw: string): DreamsDmModelId {
  return VALID_DM_SET.has(raw) ? (raw as DreamsDmModelId) : 'cdm';
}

export function normalizeSuite(raw: string): DreamsSuiteId {
  return VALID_SUITE_SET.has(raw) ? (raw as DreamsSuiteId) : 'mass_varied';
}

export function normalizeCode(raw: string | undefined, suite: DreamsSuiteId): DreamsCodeId {
  const suiteSpec = DREAMS_SUITES.find((s) => s.id === suite) ?? DREAMS_SUITES[0];
  if (raw && VALID_CODE_SET.has(raw)) {
    return raw as DreamsCodeId;
  }
  return suiteSpec.codes[0] ?? 'illustristng_arepo';
}

export function defaultLocalDestination(suite: DreamsSuiteId, dmModel: DreamsDmModelId): string {
  return `~/dreams-data/${suite}/${dmModel}/`;
}

/**
 * Strictly sanitizes a user-provided local destination path for safe inclusion in a
 * single-quoted `globus transfer` CLI command. Removes shell metacharacters, command
 * substitution sequences, quotes, control characters, and `..` path traversal segments.
 */
export function sanitizeLocalDestinationPath(
  rawPath: string,
  suite: DreamsSuiteId = 'mass_varied',
  dmModel: DreamsDmModelId = 'cdm',
): SanitizedDestinationResult {
  const warnings: string[] = [];
  const trimmed = (rawPath ?? '').trim();
  const fallback = defaultLocalDestination(suite, dmModel);

  if (!trimmed) {
    return { sanitized: fallback, modified: false, warnings };
  }

  let cleaned = trimmed;

  if (SHELL_METACHAR_RE.test(cleaned)) {
    warnings.push('Removed shell metacharacters from destination path for safety.');
    cleaned = cleaned.replace(SHELL_METACHAR_RE, '');
  }

  if (UNSAFE_PATH_CHAR_RE.test(cleaned)) {
    warnings.push('Stripped unsupported path characters (spaces or special symbols).');
    cleaned = cleaned.replace(UNSAFE_PATH_CHAR_RE, '_');
  }

  // Normalize repeated slashes and reject path traversal segments.
  const isAbsolute = cleaned.startsWith('/');
  const startsTilde = cleaned.startsWith('~/') || cleaned === '~';
  const rawSegments = cleaned.split('/').filter((seg) => seg.length > 0);
  const safeSegments: string[] = [];
  let strippedTraversal = false;

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    if (i === 0 && seg === '~' && startsTilde) {
      safeSegments.push('~');
      continue;
    }
    if (seg === '..' || seg === '.') {
      strippedTraversal = true;
      continue;
    }
    // Strip leading dashes from a segment that could be misread as CLI flags if unquoted.
    const noLeadingDash = seg.replace(/^-+/, '');
    if (noLeadingDash.length > 0) {
      safeSegments.push(noLeadingDash);
    }
  }

  if (strippedTraversal) {
    warnings.push('Removed relative traversal segments (. or ..) from destination path.');
  }

  let rebuilt = safeSegments.join('/');
  if (isAbsolute) {
    rebuilt = `/${rebuilt}`;
  }

  if (!rebuilt || rebuilt === '/' || rebuilt === '~') {
    warnings.push('Reverted to default safe destination path.');
    return { sanitized: fallback, modified: true, warnings };
  }

  if (!rebuilt.endsWith('/')) {
    rebuilt = `${rebuilt}/`;
  }

  const modified = rebuilt !== trimmed && `${trimmed}/` !== rebuilt;
  return { sanitized: rebuilt, modified, warnings };
}

/**
 * Deterministic offline Globus transfer plan builder.
 * Produces the exact same sanitized `globus transfer` command offline as online.
 */
export function buildOfflineGlobusPlan(req: DreamsGlobusPlanRequest): DreamsGlobusPlanResponse {
  const dmModel = normalizeDmModel(req.dm_model);
  const suite = normalizeSuite(req.suite);
  const code = normalizeCode(req.code, suite);

  const dmSpec = DREAMS_DM_MODELS.find((m) => m.id === dmModel) ?? DREAMS_DM_MODELS[0];
  const suiteSpec = DREAMS_SUITES.find((s) => s.id === suite) ?? DREAMS_SUITES[2];
  const destCheck = sanitizeLocalDestinationPath(req.local_destination, suite, dmModel);

  const codeDir =
    code === 'ramses' ? 'RAMSES' : code === 'nbody' ? 'Nbody' : 'TNG';
  const remotePath = `/DREAMS/${suiteSpec.remoteDir}/${codeDir}/${dmSpec.remoteDir}/`;
  const transferLabel = `DREAMS-${suiteSpec.remoteDir}-${dmSpec.remoteDir}`;

  const globusCommand = [
    'globus transfer',
    '--recursive',
    '--sync-level checksum',
    `--label '${transferLabel}'`,
    `'${DREAMS_GLOBUS_SOURCE_ENDPOINT}:${remotePath}'`,
    `'${DREAMS_GLOBUS_DEST_ENDPOINT}:${destCheck.sanitized}'`,
  ].join(' ');

  return {
    dm_model: dmModel,
    suite,
    code,
    remote_path: remotePath,
    local_destination: destCheck.sanitized,
    globus_command: globusCommand,
    data_access_url: DREAMS_DATA_ACCESS_URL,
    warnings: destCheck.warnings,
    source: 'offline',
  };
}

/**
 * Calls `POST /api/dreams/globus-plan` when the HaloSight backend is reachable and supports it,
 * or falls back seamlessly to the deterministic offline command builder.
 */
export async function requestDreamsGlobusPlan(
  req: DreamsGlobusPlanRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<DreamsGlobusPlanResponse> {
  const offlinePlan = buildOfflineGlobusPlan(req);

  try {
    const res = await fetchImpl(`${API_BASE}/api/dreams/globus-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dm_model: offlinePlan.dm_model,
        suite: offlinePlan.suite,
        code: offlinePlan.code,
        local_destination: offlinePlan.local_destination,
      }),
    });

    if (!res.ok) {
      return offlinePlan;
    }

    const payload = (await res.json()) as Partial<DreamsGlobusPlanResponse> | null;
    if (!payload || typeof payload.globus_command !== 'string') {
      return offlinePlan;
    }

    // Validate backend command has no unsafe shell metacharacters outside expected single quotes.
    const cmd = payload.globus_command.trim();
    if (!cmd.startsWith('globus transfer ') || /[;&|$`<>!\r\n\0]/.test(cmd)) {
      return offlinePlan;
    }

    const mergedWarnings = [
      ...offlinePlan.warnings,
      ...(Array.isArray(payload.warnings)
        ? payload.warnings.filter((w): w is string => typeof w === 'string')
        : []),
    ];

    return {
      dm_model: offlinePlan.dm_model,
      suite: offlinePlan.suite,
      code: offlinePlan.code,
      remote_path:
        typeof payload.remote_path === 'string' && payload.remote_path.startsWith('/')
          ? payload.remote_path
          : offlinePlan.remote_path,
      local_destination:
        typeof payload.local_destination === 'string'
          ? sanitizeLocalDestinationPath(
              payload.local_destination,
              offlinePlan.suite,
              offlinePlan.dm_model,
            ).sanitized
          : offlinePlan.local_destination,
      globus_command: cmd,
      data_access_url: DREAMS_DATA_ACCESS_URL,
      warnings: Array.from(new Set(mergedWarnings)),
      source: 'api',
    };
  } catch {
    return offlinePlan;
  }
}
