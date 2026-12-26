import type { SpectralBand } from '../types';
import { DEFAULT_B_TURB_KMS } from '../data/catalog';
import '../styles/ion-zoom-export-glass.css';
import '../styles/export-modal.css';
import { API_BASE } from '../api/client';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard, consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import {
  escapeCsvCell,
  escapePythonString,
  escapeShellSingleQuoted,
  sanitizePythonDocstring,
  triggerBlobDownload,
} from '../lib/exportUtils';
import {
  computeRadialEnsembleStats,
  copyTextToClipboard,
  formatRadialEnsembleCsv,
  formatRadialEnsembleLatex,
  type EnsembleSightlineSample,
  type RadialEnsembleStats,
} from '../lib/kinematics';
import { crc32 } from '../utils/binaryExport';
import { uisfx } from '../utils/uisfx';
import { buildContextCitationsBibtex } from '../data/literatureRegistry';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { iconSvg } from './IconSprite';

export type ExportTheme = 'dark' | 'light';
export type ExportResolution = 2 | 3;
export type ExportModalMode = 'figure' | 'ensemble' | 'session' | 'script';

export interface ExportContext {
  scale: string;
  objectId?: string;
  galaxyLabel: string;
  suite: string;
  /** Ion model of the spectra shown. */
  ionModel?: string;
  /** Selected ionization model id, sent by the exported scripts so they cast what the app casts. */
  model?: string;
  /** Sightline estimator, when it is not the default. */
  estimator?: string;
  bKpc: number;
  /** R_200c [kpc]; NaN when the object has none that is known. */
  rVirKpc: number;
  redshift: number;
  activeField?: string;
  activeTab: string;
  theme: 'dark' | 'light';
  /** R of the Gaussian LSF per band; null: no LSF. */
  rUV?: number | null;
  rEUV?: number | null;
  rXray?: number | null;
  /** Bands of the drawn sightline spectra. */
  bands?: SpectralBand[];
  /** Tabulated COS LSF used instead of `rUV`. */
  uvLsf?: string;
  snr?: number;
  bTurbKms?: number;
  velWindow?: number;
  azimuthDeg?: number;
  inclinationDeg?: number;
  /** End points [kpc, gas cell axes] of the drawn ray. */
  rayEnds?: { p0: readonly number[]; p1: readonly number[] };
  /** Set for a hosted object ('' when it has no base URL); absent for a local file. */
  hostedBaseUrl?: string;
  /** Settles when the spectra of the current ray are drawn, or failed. */
  spectraReady?: () => Promise<void>;
  capture3dDataUrl: () => Promise<string | null>;
  /** What the reader must know about the ions of the last 3D capture, drawn under it; '' for none. */
  note3d?: () => string;
  captureRightCanvases: (theme?: ExportTheme) => HTMLCanvasElement[];
  serializeSession: () => Record<string, unknown>;
  getCatalogRows?: () => Array<Record<string, string | number>>;
}

export interface ExportModalOptions {
  getContext: () => ExportContext;
  onImportSession: (session: Record<string, unknown>) => Promise<void> | void;
  onOpenFigureComposer?: () => void;
  onOpenVoInterop?: (tab?: 'votable' | 'samp' | 'session' | 'bibtex') => void;
  onClose?: () => void;
}

const STYLE_ELEMENT_ID = 'cgs-export-modal-styles';
const FIGURE_BASE_W = 1400;
const FIGURE_BASE_H = 820;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function injectPngDpi(pngBytes: Uint8Array, dpi: number): Uint8Array {
  if (
    !(pngBytes instanceof Uint8Array) ||
    !Number.isFinite(dpi) ||
    dpi <= 0 ||
    pngBytes.length < 33 ||
    pngBytes[0] !== 0x89 ||
    pngBytes[1] !== 0x50 ||
    pngBytes[2] !== 0x4e ||
    pngBytes[3] !== 0x47
  ) {
    return pngBytes;
  }
  const ppm = Math.max(1, Math.min(0xffffffff, Math.round(dpi / 0.0254)));
  const phys = new Uint8Array(21);
  const dv = new DataView(phys.buffer);
  dv.setUint32(0, 9, false);
  phys[4] = 0x70;
  phys[5] = 0x48;
  phys[6] = 0x59;
  phys[7] = 0x73;
  dv.setUint32(8, ppm, false);
  dv.setUint32(12, ppm, false);
  phys[16] = 1;
  dv.setUint32(17, crc32(phys, 4, 17), false);

  const out = new Uint8Array(pngBytes.length + 21);
  out.set(pngBytes.subarray(0, 33), 0);
  out.set(phys, 33);
  out.set(pngBytes.subarray(33), 54);
  return out;
}

function dataUrlToPngBytes(dataUrl: string): Uint8Array | null {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix) || typeof atob !== 'function') {
    return null;
  }
  try {
    const bin = atob(dataUrl.slice(prefix.length));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes.length >= 33 ? bytes : null;
  } catch {
    return null;
  }
}

function sanitizeFilenameSlug(raw: string): string {
  if (typeof raw !== 'string') return 'halo';
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 100)
    .replace(/[._-]+$/g, '');
  return slug || 'halo';
}

function formatKpc(val: number): string {
  if (!Number.isFinite(val)) return '—';
  if (Math.abs(val) >= 100) return val.toFixed(0);
  if (Math.abs(val) >= 10) return val.toFixed(1);
  return val.toFixed(2);
}

function formatRedshift(z: number): string {
  if (!Number.isFinite(z)) return '0.00';
  return z === 0 ? '0.0' : z.toFixed(2);
}

/** R of each drawn band and S/N of the spectra panel. */
export function instrumentText(ctx: ExportContext): string {
  if (ctx.activeTab === 'analysis' || !ctx.bands?.length || !ctx.snr) return '';
  const r = { UV: ctx.rUV, EUV: ctx.rEUV, 'X-ray': ctx.rXray };
  const parts = ctx.bands.flatMap((band) =>
    band === 'UV' && ctx.uvLsf
      ? ['tabulated COS LSF in its range (UV)']
      : r[band] ? [`R (${band}) = ${Math.round(r[band]).toLocaleString('en-US')}`] : [],
  );
  return `\u2003${parts.join(', ') || 'no LSF'}\u2003S/N = ${ctx.snr}`;
}

/** R_200c for a caption line; empty when it is not known. */
export function r200cText(ctx: Pick<ExportContext, 'rVirKpc'>): string {
  return Number.isFinite(ctx.rVirKpc) && ctx.rVirKpc > 0 ? `\u2003R200c = ${formatKpc(ctx.rVirKpc)} kpc` : '';
}

function formatActiveTabTitle(activeTab: string): string {
  const norm = (typeof activeTab === 'string' ? activeTab : '').trim().toLowerCase();
  if (norm === 'analysis') return 'Thermodynamic Phase & Radial Profile';
  if (norm === 'detectability') return 'Instrument Detectability Matrix';
  return 'Synthetic Absorption Spectra';
}

function loadImageFromDataUrl(dataUrl: string | null): Promise<HTMLImageElement | null> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

const CATALOG_PRIORITY_COLUMNS = [
  'ray_id',
  'sightline_id',
  'object',
  'scale',
  'suite',
  'redshift',
  'b_kpc',
  'b_over_r200c',
  'b_over_r200',
  'angle_deg',
  'azimuth_deg',
  'inclination_deg',
] as const;

export function buildCatalogCsv(
  rows: Array<Record<string, string | number>>,
): { csv: string; columns: string[] } {
  if (!Array.isArray(rows)) {
    return { csv: '\r\n', columns: [] };
  }
  const priorityPresent = new Set<string>();
  const extraCols: string[] = [];
  const extraSeen = new Set<string>();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const key of Object.keys(row)) {
      if ((CATALOG_PRIORITY_COLUMNS as readonly string[]).includes(key)) {
        priorityPresent.add(key);
      } else if (!extraSeen.has(key)) {
        extraSeen.add(key);
        extraCols.push(key);
      }
    }
  }

  const columns: string[] = [
    ...CATALOG_PRIORITY_COLUMNS.filter((col) => priorityPresent.has(col)),
    ...extraCols,
  ];

  const lines: string[] = [columns.map((col) => escapeCsvCell(col)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((col) => escapeCsvCell(row?.[col])).join(','));
  }

  return {
    csv: `${lines.join('\r\n')}\r\n`,
    columns,
  };
}

export function buildReproducibleScriptsForContext(
  ctx: Pick<
    ExportContext,
    | 'scale'
    | 'objectId'
    | 'galaxyLabel'
    | 'suite' | 'model' | 'estimator'
    | 'bKpc'
    | 'rEUV'
    | 'rXray'
    | 'bands'
    | 'uvLsf'
    | 'rVirKpc'
    | 'redshift'
    | 'azimuthDeg'
    | 'rUV'
    | 'snr'
    | 'bTurbKms'
    | 'velWindow'
    | 'activeTab'
    | 'rayEnds'
    | 'hostedBaseUrl'
  >,
  baseUrlOverride?: string,
): { python: string; cli: string } {
  const isHttpOrigin =
    typeof window !== 'undefined' &&
    (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
    window.location.hostname !== 'tauri.localhost';
  const baseUrl =
    baseUrlOverride ?? (API_BASE || (isHttpOrigin ? window.location.origin : 'http://127.0.0.1:8790'));
  const galaxyLabel = typeof ctx.galaxyLabel === 'string' ? ctx.galaxyLabel : 'halo';
  const scale = typeof ctx.scale === 'string' ? ctx.scale : '';
  const suite = typeof ctx.suite === 'string' ? ctx.suite : '';
  const objectId = typeof ctx.objectId === 'string' && ctx.objectId.trim()
    ? ctx.objectId
    : sanitizeFilenameSlug(galaxyLabel);
  const bNote = Number.isFinite(ctx.bKpc) ? `  # impact parameter b = ${Number(ctx.bKpc.toFixed(2))} kpc` : '';
  const vec = (p: readonly number[]): string => `[${p.map((x) => Number(x.toFixed(4))).join(', ')}]`;
  // null is the server's "no LSF".
  const rOf = (r: number | null | undefined, unset: number | null): number | null =>
    r === null ? null : Number.isFinite(r) && r! > 0 ? Math.round(r!) : unset;
  const rPower = rOf(ctx.rUV, 20000);
  const rByBand = { UV: rPower, EUV: rOf(ctx.rEUV, rPower), 'X-ray': rOf(ctx.rXray, rPower) };
  const snr = Number.isFinite(ctx.snr) && ctx.snr! > 0 ? Math.round(ctx.snr!) : 30;
  const bTurb = Number.isFinite(ctx.bTurbKms) ? ctx.bTurbKms! : DEFAULT_B_TURB_KMS;
  const zVal = Number.isFinite(ctx.redshift) ? Number(ctx.redshift.toFixed(3)) : 0;
  const tabTitle = sanitizePythonDocstring(formatActiveTabTitle(ctx.activeTab));
  const docSummary = sanitizePythonDocstring(`${galaxyLabel} (${suite}, ${scale})`);

  const pyBaseUrl = escapePythonString(baseUrl);
  const pyObjectId = escapePythonString(objectId);
  const pyScale = escapePythonString(scale);
  const pySuite = escapePythonString(suite);

  const hosted = ctx.hostedBaseUrl !== undefined;
  const ends = ctx.rayEnds;
  if (!ends) {
    // Without the drawn ray there is nothing to reproduce, and any other line would be another result.
    const missing = 'Open this sightline in Spectra first, then copy the script again';
    return { python: `# ${missing}\n`, cli: `# ${missing}` };
  }
  const along = ends.p1.map((x, i) => x - ends.p0[i]);
  const length = Math.hypot(...along);
  const direction = along.map((x) => Number((x / length).toFixed(8)));
  // Every field the server requires, with the values Spectra sends.
  const vWin = Number.isFinite(ctx.velWindow) && ctx.velWindow! > 0 ? ctx.velWindow! : 600;
  const synthesis = {
    v_min_kms: -vWin,
    v_max_kms: vWin,
    num_pixels: 241,
    redshift: zVal,
    resolving_power: rPower,
    resolving_power_euv: rByBand.EUV,
    resolving_power_xray: rByBand['X-ray'],
    ...(ctx.uvLsf ? { lsf: ctx.uvLsf } : {}),
    snr,
    b_turb_kms: bTurb,
    noise_seed: 42,
    run_voigt_fit: false,
  };
  const pySynthesis = JSON.stringify(synthesis).replace('false', 'False').replaceAll('null', 'None').replace(/([:,])/g, '$1 ');

  // `cast_ray` takes one Gaussian R for all lines; the curl command sends what the app sent.
  const bands = ctx.bands ?? [];
  const rCast = bands.length === 1 ? rByBand[bands[0]] : rPower;
  const otherLsf = (ctx.uvLsf !== undefined && bands.includes('UV')) || bands.some((b) => rByBand[b] !== rCast);

  const cast = hosted
    ? [
        '    # 1. Cast the sightline shown in the app through the hosted gas cells',
        '    ray = cgs.hosted_raycast(',
        `        object_id=${pyObjectId},`,
        ...(ctx.hostedBaseUrl ? [`        base_url=${escapePythonString(ctx.hostedBaseUrl)},`] : []),
        `        scale=${pyScale},`,
        `        suite=${pySuite},`,
        `        p0=${vec(ends.p0)},${bNote}`,
        `        p1=${vec(ends.p1)},`,
        `        synthesis=${pySynthesis},`,
      ]
    : [
        '    # 1. Cast the sightline shown in the app through the file open on the server',
        '    ray = cgs.cast_ray(',
        `        origin_kpc=${vec(ends.p0)},${bNote}`,
        `        direction=[${direction.join(', ')}],`,
        `        length_kpc=${Number(length.toFixed(4))},`,
        `        redshift=${zVal},`,
        ...(otherLsf ? ['        # The app used another resolution for some of these lines; the curl command sends each'] : []),
        `        resolving_power=${rCast === null ? 'None' : `${rCast}.0`},`,
        `        snr=${snr}.0,`,
        `        b_turb_kms=${bTurb},`,
        `        v_min_kms=${-vWin},`,
        `        v_max_kms=${vWin},`,
        '        num_pixels=241,',
        '        noise_seed=42,',
      ];
  const python = [
    '#!/usr/bin/env python3',
    `"""Reproducible HaloSight script — ${docSummary}."""`,
    'from cgs_client import CgsClient',
    '',
    `with CgsClient(${pyBaseUrl}) as cgs:`,
    ...cast,
    ...(ctx.model ? [`        model=${escapePythonString(ctx.model)},`] : []),
    `        estimator=${escapePythonString(ctx.estimator ?? 'auto')},`,
    '    )',
    '    for spec in ray["spectra"]:',
    '        if spec["log10_n_cm2"] >= 12.5:',
    '            print(f"{spec[\'label\']:12s}  logN={spec[\'log10_n_cm2\']:.2f}  EW={spec[\'ew_angstrom\']:.3f} A")',
    // The server's radial profiles read the file it has open, never a hosted object.
    ...(hosted
      ? []
      : [
          '',
          `    # 2. Active analysis view (${tabTitle}) radial profiles`,
          // `scale` would ask for the server's demo halo.
          '    profiles = cgs.radial_profiles(n_bins=24)',
          '    print(f"Radial profile bins: {len(profiles[\'bins\'])}")',
        ]),
  ].join('\n');

  const payloadJson = JSON.stringify({
    ...(hosted
      ? {
          object_id: objectId,
          ...(ctx.hostedBaseUrl ? { base_url: ctx.hostedBaseUrl } : {}),
          scale,
          suite,
          p0: ends.p0,
          p1: ends.p1,
        }
      : {}),
    ray: { origin_kpc: ends.p0, direction, length_kpc: length },
    ...(ctx.model ? { model: ctx.model } : {}),
    estimator: ctx.estimator ?? 'auto',
    synthesis,
  });
  const escapedEndpoint = escapeShellSingleQuoted(`${baseUrl}${hosted ? '/api/hosted/raycast' : '/api/ray/cast'}`);
  const escapedPayload = escapeShellSingleQuoted(payloadJson);
  const cli = `curl -sS -X POST '${escapedEndpoint}' -H "Content-Type: application/json" -d '${escapedPayload}' | python3 -m json.tool | head -n 40`;
  return { python, cli };
}

export interface PaperPackagePayload {
  object_id: string;
  galaxy_label: string;
  scale: string;
  suite: string;
  redshift: number;
  b_kpc?: number;
  r_vir_kpc?: number;
  active_field?: string;
  active_tab: string;
  theme: ExportTheme;
  figure_png_b64?: string;
  figure_svg?: string;
  figure_filename: string;
  table_title: string;
  table_columns?: string[];
  table_rows?: Array<Record<string, string | number>>;
  latex_table?: string;
  citations_bibtex: string;
  active_toolkits: string[];
  reproduce_script: string;
  session_metadata: Record<string, unknown>;
}

function escapeSvgText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildPaperPackageSummarySvg(
  ctx: Pick<ExportContext, 'galaxyLabel' | 'suite' | 'scale' | 'redshift' | 'bKpc' | 'rVirKpc' | 'activeTab'>,
  theme: ExportTheme = 'light',
): string {
  const isLight = theme === 'light';
  const bg = isLight ? '#ffffff' : '#0b0e14';
  const panel = isLight ? '#f8fafc' : '#131823';
  const border = isLight ? '#cbd5e1' : '#2b3447';
  const ink = isLight ? '#0f172a' : '#f1f5f9';
  const muted = isLight ? '#475569' : '#94a3b8';
  const title = escapeSvgText(typeof ctx.galaxyLabel === 'string' ? ctx.galaxyLabel : 'halo');
  const suiteStr = typeof ctx.suite === 'string' ? ctx.suite : '';
  const scaleStr = typeof ctx.scale === 'string' ? ctx.scale : '';
  const sub = escapeSvgText(
    `${suiteStr}\u2003${scaleStr}\u2003z = ${formatRedshift(ctx.redshift)}\u2003b = ${formatKpc(ctx.bKpc)} kpc${r200cText(ctx)}`,
  );
  const view = escapeSvgText(formatActiveTabTitle(ctx.activeTab));
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">',
    `  <rect width="960" height="540" fill="${bg}"/>`,
    `  <rect x="24" y="24" width="912" height="492" rx="10" fill="${panel}" stroke="${border}" stroke-width="1.5"/>`,
    `  <text x="48" y="76" font-family="Helvetica, Arial, sans-serif" font-size="24" font-weight="700" fill="${ink}">${title}</text>`,
    `  <text x="48" y="106" font-family="monospace" font-size="13.5" fill="${muted}">${sub}</text>`,
    `  <line x1="48" y1="126" x2="912" y2="126" stroke="${border}" stroke-width="1"/>`,
    `  <text x="480" y="276" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="16" fill="${muted}">${view}</text>`,
    `  <text x="48" y="492" font-family="monospace" font-size="12" fill="${muted}">HaloSight Reproducible Paper Package Vector Figure</text>`,
    '</svg>',
  ].join('\n');
}

function safeSerializeSession(ctx: ExportContext): Record<string, unknown> {
  try {
    const raw = ctx.serializeSession();
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function buildPaperPackageRequestPayload(
  ctx: ExportContext,
  opts: {
    figurePngB64?: string | null;
    figureSvg?: string | null;
    figureTheme?: ExportTheme;
    activeToolkits?: string[];
    baseUrlOverride?: string;
  } = {},
): PaperPackagePayload {
  const theme: ExportTheme = opts.figureTheme ?? (ctx.theme === 'light' ? 'light' : 'dark');
  const galaxyLabel = typeof ctx.galaxyLabel === 'string' ? ctx.galaxyLabel : 'halo';
  const objectId = typeof ctx.objectId === 'string' && ctx.objectId.trim()
    ? ctx.objectId
    : sanitizeFilenameSlug(galaxyLabel);
  let rows: Array<Record<string, string | number>> = [];
  if (typeof ctx.getCatalogRows === 'function') {
    try {
      const rawRows = ctx.getCatalogRows();
      rows = Array.isArray(rawRows) ? rawRows : [];
    } catch {
      rows = [];
    }
  }
  const { columns } = buildCatalogCsv(rows);
  const citationsBibtex = buildContextCitationsBibtex({
    suite: ctx.suite,
    scale: ctx.scale,
  });
  const { python } = buildReproducibleScriptsForContext(ctx, opts.baseUrlOverride);
  const sessionMetadata = safeSerializeSession(ctx);

  const toolkitSet = new Set<string>(
    (opts.activeToolkits ?? [ctx.ionModel ?? 'CLOUDY', ctx.suite]).filter(
      (t): t is string => typeof t === 'string' && t.trim().length > 0,
    ),
  );

  const payload: PaperPackagePayload = {
    object_id: objectId,
    galaxy_label: ctx.galaxyLabel,
    scale: ctx.scale,
    suite: ctx.suite,
    redshift: Number.isFinite(ctx.redshift) ? ctx.redshift : 0,
    active_tab: ctx.activeTab,
    theme,
    figure_filename: 'figure1',
    figure_svg:
      opts.figureSvg && opts.figureSvg.includes('<svg')
        ? opts.figureSvg
        : buildPaperPackageSummarySvg(ctx, theme),
    table_title: `HaloSight Measurements for ${ctx.galaxyLabel}`,
    citations_bibtex: citationsBibtex,
    active_toolkits: Array.from(toolkitSet).sort(),
    reproduce_script: `${python}\n`,
    session_metadata: sessionMetadata,
  };

  if (Number.isFinite(ctx.bKpc)) payload.b_kpc = ctx.bKpc;
  if (Number.isFinite(ctx.rVirKpc)) payload.r_vir_kpc = ctx.rVirKpc;
  if (ctx.activeField && ctx.activeField.trim()) payload.active_field = ctx.activeField.trim();
  if (opts.figurePngB64 && opts.figurePngB64.trim().length > 0) {
    payload.figure_png_b64 = opts.figurePngB64.trim();
  }
  if (rows.length > 0) {
    payload.table_columns = columns;
    payload.table_rows = rows;
  }

  return payload;
}

function parseSchemaMajorVersion(raw: Record<string, unknown>): number | null {
  const candidate = raw.schemaVersion ?? raw.version;
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    return Math.floor(candidate);
  }
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    const match = /^v?(\d+)(?:\.\d+)*$/i.exec(candidate.trim());
    if (match) return Number(match[1]);
  }
  return null;
}

function validateSessionPayload(raw: unknown): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Session file must contain a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.schema === 'string' && !obj.schema.toLowerCase().includes('cgs')) {
    return { ok: false, error: `Unrecognized session schema "${obj.schema}".` };
  }
  const major = parseSchemaMajorVersion(obj);
  if (major === null) {
    return { ok: false, error: 'Missing session schemaVersion (expected version 1).' };
  }
  if (major !== 1) {
    return { ok: false, error: `Unsupported session schemaVersion v${major} (expected v1).` };
  }
  return { ok: true, data: obj };
}

function ensureExportModalStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .export-modal-backdrop {
      align-items: center;
      padding: 18px;
    }
    .export-card {
      position: relative;
      width: min(880px, calc(100vw - 32px));
      max-height: calc(var(--vh, 100vh) - 36px);
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .export-card[data-cursor='progress'],
    .export-card [data-cursor='progress'] {
      cursor: progress;
    }
    .export-card[data-cursor='wait'],
    .export-card [data-cursor='wait'] {
      cursor: wait;
    }
    .export-card button,
    .export-card select {
      min-width: 24px;
      min-height: 24px;
    }
    .export-computing-pill {
      max-width: 210px;
    }
    .modal-backdrop.open .export-card {
      animation: modal-glass-in 210ms var(--ease-flow) both;
    }
    .export-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .export-header-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .export-header-icon {
      width: 24px;
      height: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .export-title-wrap {
      min-width: 0;
    }
    .export-title {
      font-size: 14.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.25;
    }
    .export-subtitle {
      font-size: 12.5px;
      color: var(--text-muted);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .export-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .export-mode-seg {
      display: inline-flex;
      align-items: center;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
    }
    .export-mode-btn {
      height: 28px;
      padding: 0 12px;
      border-radius: 5px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-muted);
      white-space: nowrap;
    }
    .export-mode-btn:hover {
      color: var(--text-primary);
    }
    .export-mode-btn.active {
      background: var(--bg-surface-2);
      color: var(--text-primary);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22), var(--glass-specular);
    }
    [data-theme='light'] .export-mode-btn.active {
      background: #ffffff;
      box-shadow: 0 1px 3px rgba(15, 18, 26, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.98);
    }
    .export-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .export-panel {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .export-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .export-control-group {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .export-field {
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .export-field-label {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text-secondary);
    }
    .export-preview-frame {
      position: relative;
      width: 100%;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 220px;
    }
    .export-preview-canvas {
      display: block;
      width: 100%;
      height: auto;
      aspect-ratio: 1400 / 820;
    }
    .export-preview-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 18px;
      background: color-mix(in srgb, var(--bg-canvas) 72%, transparent);
      backdrop-filter: blur(4px);
      font-size: 11.5px;
      color: var(--text-secondary);
      opacity: 0;
      pointer-events: none;
      transition: opacity 150ms ease;
    }
    .export-preview-overlay.visible {
      opacity: 1;
    }
    .export-preview-skeleton {
      width: min(360px, 86%);
      pointer-events: none;
    }
    .export-preview-skeleton-label {
      margin-top: 2px;
      font-size: 11px;
      color: var(--text-secondary);
    }
    [data-theme='light'] .export-preview-overlay {
      background: rgba(247, 247, 242, 0.78);
    }
    [data-theme='light'] .export-preview-skeleton-label {
      color: #3f4450;
    }
    .export-footer-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 16px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 75%, transparent);
      flex-shrink: 0;
    }
    .export-footer-left {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .export-meta-line {
      font-size: 12px;
      color: var(--text-muted);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .export-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .export-session-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--bg-canvas);
      overflow: hidden;
    }
    @media (max-width: 560px) {
      .export-session-grid {
        grid-template-columns: 1fr;
      }
    }
    .export-summary-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      border-bottom: 1px solid var(--border-hairline);
      border-right: 1px solid var(--border-hairline);
      min-width: 0;
    }
    .export-summary-row:nth-child(2n) {
      border-right: none;
    }
    .export-summary-row:nth-last-child(-n + 2) {
      border-bottom: none;
    }
    .export-summary-key {
      font-size: 12px;
      font-weight: 500;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    .export-summary-val {
      font-size: 12.5px;
      color: var(--text-primary);
      text-align: right;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .export-session-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding-top: 4px;
    }
    .export-session-note {
      font-size: 12.5px;
      color: var(--text-muted);
      line-height: 1.5;
    }
    .export-status {
      font-size: 12px;
      min-height: 16px;
      color: var(--text-secondary);
    }
    .export-status.is-ok {
      color: var(--emerald);
    }
    .export-status.is-error {
      color: #f87171;
    }
    .export-catalog-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 12px;
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--bg-canvas);
    }
    .export-catalog-info {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
      flex: 1 1 260px;
    }
    .export-catalog-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      letter-spacing: -0.01em;
    }
    .export-catalog-meta {
      font-size: 12px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .export-ensemble-card {
      display: flex;
      flex-direction: column;
      gap: 11px;
      padding: 13px 14px;
      border: 1px solid var(--border-hairline);
      border-radius: 11px;
      background: var(--bg-canvas);
    }
    .export-ensemble-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .export-ensemble-title {
      font-size: 13.5px;
      font-weight: 650;
      color: var(--text-primary);
      letter-spacing: -0.01em;
    }
    .export-ensemble-badge {
      font-size: 11.5px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 6px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      white-space: nowrap;
    }
    .export-ensemble-controls {
      display: flex;
      align-items: center;
      gap: 10px 14px;
      flex-wrap: wrap;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
    }
    .export-ensemble-field {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .export-ensemble-field-label {
      font-weight: 600;
      color: var(--text-muted);
    }
    .export-ensemble-select,
    .export-ensemble-input {
      height: 26px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 12px;
      font-weight: 600;
      outline: none;
    }
    .export-ensemble-select:focus,
    .export-ensemble-input:focus {
      border-color: var(--gold);
      box-shadow: 0 0 0 2px var(--focus-ring-soft);
    }
    .export-ensemble-input {
      width: 78px;
    }
    .export-ensemble-table-wrap {
      border: 1px solid var(--border-hairline);
      border-radius: 8px;
      overflow-x: auto;
      background: var(--bg-surface-solid);
    }
    .export-ensemble-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .export-ensemble-table th,
    .export-ensemble-table td {
      padding: 6px 10px;
      text-align: right;
      border-bottom: 1px solid var(--border-hairline);
      white-space: nowrap;
    }
    .export-ensemble-table th:first-child,
    .export-ensemble-table td:first-child {
      text-align: left;
    }
    .export-ensemble-table thead th {
      font-size: 11px;
      font-weight: 650;
      color: var(--text-muted);
      background: var(--bg-surface-2);
    }
    .export-ensemble-table tbody tr:last-child td {
      border-bottom: none;
    }
    .export-ensemble-table tfoot td {
      font-weight: 650;
      color: var(--text-primary);
      border-top: 1px solid var(--border-strong);
      border-bottom: none;
      background: var(--bg-surface-2);
    }
    .export-ensemble-latex-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .export-ensemble-latex-cap {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-muted);
    }
    .export-ensemble-latex {
      margin: 0;
      padding: 9px 11px;
      max-height: 146px;
      overflow: auto;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 11px;
      line-height: 1.45;
      white-space: pre;
      user-select: text;
    }
    .export-ensemble-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .export-ensemble-btn-row {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }
    .export-fits-strip {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 8px 16px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface-2) 78%, transparent);
      flex-shrink: 0;
    }
    [data-theme='light'] .export-fits-strip {
      background: #f4f2ec;
    }
    .export-fits-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .export-fits-left {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .export-fits-badge {
      display: inline-flex;
      align-items: center;
      height: 24px;
      padding: 0 8px;
      border-radius: 5px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.01em;
      white-space: nowrap;
    }
    .export-fits-select {
      height: 26px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 600;
      outline: none;
    }
    .export-fits-select:focus {
      border-color: var(--gold);
      box-shadow: 0 0 0 2px var(--focus-ring-soft);
    }
    .export-fits-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .export-fits-btn {
      height: 26px;
      padding: 0 10px;
      font-size: 11.5px;
      font-weight: 600;
      border-color: var(--accent-border);
      color: var(--text-primary);
      white-space: nowrap;
    }
    .export-fits-btn:hover:not(:disabled) {
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .export-fits-btn:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    .export-fits-status {
      font-size: 11px;
      min-height: 15px;
      line-height: 1.35;
      color: var(--text-muted);
    }
    .export-paper-package-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 32px;
      padding: 0 13px;
      border-radius: 8px;
      border: 1px solid var(--accent-border);
      background: linear-gradient(
        180deg,
        color-mix(in srgb, var(--bg-surface-2) 92%, #ffffff 8%),
        var(--bg-surface)
      );
      color: var(--text-primary);
      font-size: 12.5px;
      font-weight: 600;
      letter-spacing: -0.01em;
      white-space: nowrap;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.14);
      transition: transform 120ms ease, box-shadow 140ms ease, background 140ms ease, border-color 140ms ease;
    }
    .export-paper-package-btn:hover:not(:disabled) {
      background: linear-gradient(
        180deg,
        color-mix(in srgb, var(--accent-soft) 72%, var(--bg-surface-2)),
        color-mix(in srgb, var(--accent-soft) 45%, var(--bg-surface))
      );
      border-color: var(--gold);
      color: var(--text-primary);
      transform: translateY(-1px);
      box-shadow: 0 4px 10px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.22);
    }
    .export-paper-package-btn:active:not(:disabled) {
      transform: translateY(0);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22), inset 0 1px 2px rgba(0, 0, 0, 0.2);
    }
    .export-paper-package-btn:focus-visible {
      outline: none;
      border-color: var(--gold);
      box-shadow: 0 0 0 2px var(--focus-ring-soft), 0 2px 6px rgba(0, 0, 0, 0.24);
    }
    .export-paper-package-btn:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    [data-theme='light'] .export-paper-package-btn {
      background: linear-gradient(180deg, #ffffff, #f3f1ea);
      color: #111318;
      border-color: rgba(140, 90, 8, 0.36);
      box-shadow: 0 2px 5px rgba(15, 18, 26, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.96);
    }
    [data-theme='light'] .export-paper-package-btn:hover:not(:disabled) {
      background: linear-gradient(180deg, #fffdf7, #efe6d2);
      border-color: #8c5a08;
      color: #111318;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .modal-backdrop.open .export-card,
      .export-preview-overlay,
      .export-paper-package-btn,
      .export-card .cgs-loading-hairline::after,
      .export-card .cgs-computing-pill::before,
      .export-card .cgs-computing-dot,
      .export-card .cgs-skeleton-line::after {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

const MAX_SESSION_FILE_BYTES = 2 * 1024 * 1024;

export class ExportModal {
  readonly el: HTMLElement;

  private readonly opts: ExportModalOptions;
  private cardEl!: HTMLElement;
  private loadingHairlineEl!: HTMLElement;
  private computingPillEl!: HTMLElement;
  private computingTextEl!: HTMLElement;
  private subtitleEl!: HTMLElement;
  private figurePanelEl!: HTMLElement;
  private ensemblePanelEl!: HTMLElement;
  private sessionPanelEl!: HTMLElement;
  private scriptPanelEl!: HTMLElement;
  private scriptPyPreEl!: HTMLElement;
  private scriptCliPreEl!: HTMLElement;
  private scriptStatusEl!: HTMLElement;
  private copyPythonBtn!: HTMLButtonElement;
  private previewCanvas!: HTMLCanvasElement;
  private previewOverlayEl!: HTMLElement;
  private figureMetaEl!: HTMLElement;
  private figureStatusEl!: HTMLElement;
  private downloadPngBtn!: HTMLButtonElement;
  private paperPackageBtn!: HTMLButtonElement;
  private exportCatalogBtn!: HTMLButtonElement;
  private catalogStatusEl!: HTMLElement;
  private catalogMetaEl!: HTMLElement;
  private ensembleBadgeEl!: HTMLElement;
  private ensembleIonSelectEl!: HTMLSelectElement;
  private ensembleThreshInputEl!: HTMLInputElement;
  private ensembleMaxBInputEl!: HTMLInputElement;
  private ensembleBinsSelectEl!: HTMLSelectElement;
  private ensembleTableBodyEl!: HTMLElement;
  private ensembleTableFootEl!: HTMLElement;
  private ensembleLatexPreEl!: HTMLElement;
  private ensembleStatusEl!: HTMLElement;
  private ensembleCopyLatexBtn!: HTMLButtonElement;
  private sessionSummaryEl!: HTMLElement;
  private sessionStatusEl!: HTMLElement;
  private fileInputEl!: HTMLInputElement;
  private fitsFieldSelectEl!: HTMLSelectElement;
  private fitsAxisSelectEl!: HTMLSelectElement;
  private fits2dBtn!: HTMLButtonElement;
  private fitsCubeBtn!: HTMLButtonElement;
  private fitsStatusEl!: HTMLElement;

  private openState = false;
  private activeMode: ExportModalMode = 'figure';
  private figureTheme: ExportTheme = 'dark';
  private resolution: ExportResolution = 2;
  private ensembleIon = 'OVI';
  private ensembleThreshold = 13.5;
  private ensembleMaxBKpc: number | null = null;
  private ensembleBinCount = 5;
  private ensembleCopyTimer: number | null = null;
  private previewReqId = 0;
  private cached3dDataUrl: string | null = null;
  private cached3dImg: HTMLImageElement | null = null;
  private cachedRightCanvases: HTMLCanvasElement[] = [];
  private previousFocus: HTMLElement | null = null;
  private onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(opts: ExportModalOptions) {
    this.opts = opts;
    ensureExportModalStyles();

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop export-modal-backdrop';
    this.el.dataset.exportModal = 'true';
    this.el.setAttribute('aria-hidden', 'true');

    this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);

    this.renderShell();
    this.bindEvents();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div
        class="export-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-export-modal-title"
        tabindex="-1"
      >
        <div
          class="cgs-loading-hairline"
          data-slot="export-loading-hairline"
          hidden
          aria-hidden="true"
        ></div>
        <div class="export-header">
          <div class="export-header-left">
            <span class="export-header-icon" aria-hidden="true">${renderShellGlassIcon('status-png', 22)}</span>
            <div class="export-title-wrap">
              <div id="cgs-export-modal-title" class="export-title">Export</div>
              <div class="export-subtitle mono" data-slot="subtitle">Publication Figure &amp; Research Session</div>
            </div>
          </div>
          <div class="export-header-right">
            <div
              class="cgs-computing-pill cgs-computing-pill--inline export-computing-pill"
              data-slot="export-computing-pill"
              role="status"
              aria-live="polite"
              hidden
            >
              <span class="cgs-computing-dot" aria-hidden="true"></span>
              <span data-slot="export-computing-text">Working…</span>
            </div>
            <div class="export-mode-seg" role="tablist" aria-label="Export mode">
              <button
                type="button"
                id="cgs-export-tab-figure"
                class="export-mode-btn active"
                role="tab" tabindex="0"
                aria-selected="true"
                aria-controls="cgs-export-panel-figure"
                data-cursor="pointer"
                data-export-mode="figure"
              >Publication Figure</button>
              <button
                type="button"
                id="cgs-export-tab-ensemble"
                class="export-mode-btn"
                role="tab" tabindex="-1"
                aria-selected="false"
                aria-controls="cgs-export-panel-ensemble"
                data-cursor="pointer"
                data-export-mode="ensemble"
              >Halo Ensemble</button>
              <button
                type="button"
                id="cgs-export-tab-session"
                class="export-mode-btn"
                role="tab" tabindex="-1"
                aria-selected="false"
                aria-controls="cgs-export-panel-session"
                data-cursor="pointer"
                data-export-mode="session"
              >Research Session</button>
              <button
                type="button"
                id="cgs-export-tab-script"
                class="export-mode-btn"
                role="tab" tabindex="-1"
                aria-selected="false"
                aria-controls="cgs-export-panel-script"
                data-cursor="pointer"
                data-export-mode="script"
              >Python / CLI</button>
            </div>
            <button
              type="button"
              class="icon-btn"
              data-export-close
              data-cursor="pointer"
              aria-label="Close Export"
              data-tooltip="Close (Esc)"
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="export-body">
          <section
            id="cgs-export-panel-figure"
            class="export-panel"
            role="tabpanel"
            aria-labelledby="cgs-export-tab-figure"
            data-export-panel="figure"
          >
            <div class="export-toolbar">
              <div class="export-control-group">
                <div class="export-field">
                  <span class="export-field-label">Style</span>
                  <div class="segmented" role="group" aria-label="Figure theme">
                    <button
                      type="button"
                      class="segmented-btn active"
                      data-export-theme="dark"
                      data-cursor="pointer"
                      aria-pressed="true"
                    >Dark Observatory</button>
                    <button
                      type="button"
                      class="segmented-btn"
                      data-export-theme="light"
                      data-cursor="pointer"
                      aria-pressed="false"
                    >Light Journal Paper</button>
                  </div>
                </div>

                <div class="export-field">
                  <span class="export-field-label">Resolution</span>
                  <div class="segmented" role="group" aria-label="Export resolution">
                    <button
                      type="button"
                      class="segmented-btn active"
                      data-export-resolution="2"
                      data-cursor="pointer"
                      aria-pressed="true"
                    >2× Publication</button>
                    <button
                      type="button"
                      class="segmented-btn"
                      data-export-resolution="3"
                      data-cursor="pointer"
                      aria-pressed="false"
                    >3× Print</button>
                  </div>
                </div>
              </div>

              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button
                  type="button"
                  class="mini-pill-btn"
                  data-open-figure-composer
                  data-cursor="pointer"
                  data-tooltip="Open 2×2 / 1+2 / 3-Column ApJ &amp; MNRAS Multi-Panel Figure Composer (300 DPI PNG, Vector SVG, LaTeX)"
                >Compose Multi-Panel Figure</button>
                <button
                  type="button"
                  class="mini-pill-btn"
                  data-export-refresh
                  data-cursor="pointer"
                  data-tooltip="Re-capture active 3D stage and spectral plots"
                >${renderShellGlassIcon('status-sync', 14)}<span>Refresh Capture</span></button>
              </div>
            </div>

            <div class="export-preview-frame">
              <canvas role="img"
                class="export-preview-canvas"
                width="${FIGURE_BASE_W}"
                height="${FIGURE_BASE_H}"
                data-export-preview
                aria-label="Publication figure live preview"
              ></canvas>
              <div
                class="export-preview-overlay mono"
                data-slot="preview-overlay"
                role="status"
                aria-live="polite"
                aria-busy="false"
                aria-label="Capturing publication figure preview"
              >
                <div class="cgs-skeleton-card export-preview-skeleton">
                  <div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:46%"></div>
                  <div class="cgs-skeleton-line" style="width:82%"></div>
                  <div class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:64%"></div>
                  <div class="export-preview-skeleton-label">Capturing WebGL2 stage &amp; plots…</div>
                </div>
              </div>
            </div>

            <div class="export-meta-line mono" data-slot="figure-meta">
              2800 × 1640 px, 300 DPI, Dark Observatory
            </div>
          </section>

          <section
            id="cgs-export-panel-ensemble"
            class="export-panel"
            role="tabpanel"
            aria-labelledby="cgs-export-tab-ensemble"
            data-export-panel="ensemble"
            hidden
          >
            <div class="export-ensemble-card" data-halo-ensemble-card>
              <div class="export-ensemble-head">
                <div class="export-ensemble-title">Halo Ensemble Table</div>
                <span class="export-ensemble-badge mono" data-ensemble-badge>0 sightlines</span>
              </div>

              <div class="export-ensemble-controls">
                <label class="export-ensemble-field">
                  <span class="export-ensemble-field-label">Ion</span>
                  <select class="export-ensemble-select mono" data-ensemble-ion data-cursor="pointer" aria-label="Ensemble ion">
                    <option value="OVI">OVI</option>
                  </select>
                </label>

                <label class="export-ensemble-field">
                  <span class="export-ensemble-field-label">log N &ge;</span>
                  <input
                    type="number"
                    class="export-ensemble-input mono"
                    data-ensemble-thresh
                    value="13.5"
                    step="0.25"
                    min="8"
                    max="22"
                    aria-label="Covering fraction column density threshold"
                  />
                </label>

                <label class="export-ensemble-field">
                  <span class="export-ensemble-field-label">Max b [kpc]</span>
                  <input
                    type="number"
                    class="export-ensemble-input mono"
                    data-ensemble-max-b
                    placeholder="All"
                    step="10"
                    min="0"
                    aria-label="Optional maximum impact parameter in kpc"
                  />
                </label>

                <label class="export-ensemble-field">
                  <span class="export-ensemble-field-label">Bins</span>
                  <select class="export-ensemble-select mono" data-ensemble-bins data-cursor="pointer" aria-label="Radial bin count">
                    <option value="4">4 bins</option>
                    <option value="5" selected>5 bins</option>
                    <option value="6">6 bins</option>
                  </select>
                </label>
              </div>

              <div class="export-ensemble-table-wrap">
                <table class="export-ensemble-table mono" data-ensemble-table>
                  <thead>
                    <tr>
                      <th>b [kpc]</th>
                      <th>N<sub>rays</sub></th>
                      <th>Median log N</th>
                      <th>IQR [p<sub>25</sub>, p<sub>75</sub>]</th>
                      <th>f<sub>c</sub> (68% Wilson CI)</th>
                    </tr>
                  </thead>
                  <tbody data-ensemble-tbody></tbody>
                  <tfoot data-ensemble-tfoot></tfoot>
                </table>
              </div>

              <div class="export-ensemble-latex-wrap">
                <div class="export-ensemble-latex-cap">
                  <span>ApJ AASTeX deluxetable Preview</span>
                  <span class="mono">68% Wilson CI</span>
                </div>
                <pre class="export-ensemble-latex" data-ensemble-latex-preview></pre>
              </div>

              <div class="export-ensemble-actions">
                <div class="export-ensemble-btn-row">
                  <button
                    type="button"
                    class="primary-btn"
                    style="height:29px;padding:0 12px;font-size:12px;"
                    data-ensemble-copy-latex
                    data-cursor="pointer"
                    data-tooltip="Copy ready-to-paste ApJ deluxetable LaTeX to clipboard"
                  >Copy ApJ LaTeX</button>
                  <button
                    type="button"
                    class="mini-pill-btn"
                    style="height:29px;padding:0 11px;font-size:12px;"
                    data-ensemble-download-tex
                    data-cursor="pointer"
                    data-tooltip="Download ApJ deluxetable .tex file"
                  >Download .tex</button>
                  <button
                    type="button"
                    class="mini-pill-btn"
                    style="height:29px;padding:0 11px;font-size:12px;"
                    data-ensemble-download-radial-csv
                    data-cursor="pointer"
                    data-tooltip="Download binned radial summary table as CSV"
                  >Radial Stats CSV</button>
                  <button
                    type="button"
                    class="mini-pill-btn"
                    style="height:29px;padding:0 11px;font-size:12px;"
                    data-ensemble-download-catalog-csv
                    data-cursor="pointer"
                    data-tooltip="Download filtered full sightline catalog CSV"
                  >Full Sightline Catalog CSV</button>
                </div>
                <span class="export-status mono" data-ensemble-status role="status" aria-live="polite"></span>
              </div>
            </div>
          </section>

          <section
            id="cgs-export-panel-session"
            class="export-panel"
            role="tabpanel"
            aria-labelledby="cgs-export-tab-session"
            data-export-panel="session"
            hidden
          >
            <div class="export-session-note">
              Saves your complete reproducible research workspace as a portable
              <span class="mono">.cgs-session.json</span> file (schema v1). Load a saved session to restore scale, halo, sightline geometry, reference overlay, favorites, and layout.
            </div>

            <div class="export-session-grid" data-session-summary></div>

            <div class="export-catalog-card" data-catalog-export-panel>
              <div class="export-catalog-info">
                <div class="export-catalog-title">Full Halo Sightline Catalog (RFC-4180 CSV)</div>
                <div class="export-catalog-meta mono" data-catalog-export-meta>
                  ray_id, b_kpc, b_over_r200c, angle_deg, ion logN columns
                </div>
              </div>
            </div>
          </section>

          <section
            id="cgs-export-panel-script"
            class="export-panel"
            role="tabpanel"
            aria-labelledby="cgs-export-tab-script"
            data-export-panel="script"
            hidden
          >
            <div class="export-session-note">
              Self-contained <span class="mono">cgs_client</span> Python SDK script and matching <span class="mono">curl</span> CLI call reproducing your exact active galaxy/subhalo, scale, impact parameter <span class="mono">b</span>, resolving power <span class="mono">R</span>, S/N, and analysis view.
            </div>

            <div class="export-ensemble-latex-wrap">
              <div class="export-ensemble-latex-cap">
                <span>Reproducible Python SDK Script (cgs_client)</span>
                <span class="mono">Zero-Dependency Stdlib + Optional NumPy</span>
              </div>
              <pre class="export-ensemble-latex" style="max-height:260px;" data-export-python-preview></pre>
            </div>

            <div class="export-ensemble-latex-wrap">
              <div class="export-ensemble-latex-cap">
                <span>Equivalent REST CLI (curl)</span>
                <span class="mono">POST /api/ray/cast</span>
              </div>
              <pre class="export-ensemble-latex" style="max-height:110px;" data-export-cli-preview></pre>
            </div>

            <div class="export-ensemble-actions">
              <div class="export-ensemble-btn-row">
                <button
                  type="button"
                  class="primary-btn"
                  style="height:30px;padding:0 13px;font-size:12px;"
                  data-export-copy-python
                  data-cursor="pointer"
                  data-tooltip="Copy self-contained cgs_client Python script to clipboard"
                >Copy Reproducible Python Script</button>
                <button
                  type="button"
                  class="mini-pill-btn"
                  style="height:30px;padding:0 11px;font-size:12px;"
                  data-export-copy-cli
                  data-cursor="pointer"
                  data-tooltip="Copy equivalent curl CLI command to clipboard"
                >Copy CLI curl</button>
                <button
                  type="button"
                  class="mini-pill-btn"
                  style="height:30px;padding:0 11px;font-size:12px;"
                  data-export-download-py
                  data-cursor="pointer"
                  data-tooltip="Download reproducible Python script (.py)"
                >Download .py</button>
              </div>
              <span class="export-status mono" data-export-script-status role="status" aria-live="polite"></span>
            </div>
          </section>
        </div>

        <div class="export-fits-strip" data-export-fits-strip>
          <div class="export-fits-row">
            <div class="export-fits-left">
              <span
                class="export-fits-badge mono"
                data-tooltip="Standards-compliant NASA/GSFC FITS 4.0 Primary HDU with physical kpc WCS headers (DS9, CARTA, Astropy)"
              >FITS 4.0 WCS</span>
              <select
                class="export-fits-select mono"
                data-export-fits-field
                data-cursor="pointer"
                aria-label="FITS physical field layer"
                data-tooltip="Physical field or ion layer to export in FITS 4.0 WCS format"
              >
                <option value="nH">nH Density</option>
                <option value="T">Temperature (T)</option>
                <option value="Z">Metallicity (Z)</option>
                <option value="OVI">O VI</option>
                <option value="MgII">Mg II</option>
                <option value="HI">H I</option>
                <option value="CIV">C IV</option>
                <option value="Xray">X-Ray SB</option>
              </select>
              <select
                class="export-fits-select mono"
                data-export-fits-axis
                data-cursor="pointer"
                aria-label="2D FITS projection axis"
                data-tooltip="Line-of-sight projection axis for 2D FITS map"
              >
                <option value="z">Z Axis (XY)</option>
                <option value="y">Y Axis (XZ)</option>
                <option value="x">X Axis (YZ)</option>
              </select>
            </div>
            <div class="export-fits-actions">
              <button
                type="button"
                class="mini-pill-btn export-fits-btn"
                data-export-fits-2d
                data-cursor="pointer"
                data-tooltip="Export 128×128 2D projected physical map as standard FITS 4.0 with kpc WCS headers"
              >Download 2D FITS (WCS)</button>
              <button
                type="button"
                class="mini-pill-btn export-fits-btn"
                data-export-fits-cube
                data-cursor="pointer"
                data-tooltip="Export 48×48×48 3D voxelized datacube as standard FITS 4.0 (NAXIS=3) with kpc WCS headers"
              >Download 3D FITS Cube (WCS)</button>
            </div>
          </div>
          <span class="export-status export-fits-status mono" data-export-fits-status role="status" aria-live="polite">DS9 / CARTA / Astropy compatible</span>
        </div>

        <div class="export-footer-bar">
          <div class="export-footer-left">
            <input
              type="file"
              accept=".json,.cgs-session.json"
              data-session-load-input
              hidden
            />
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-session-load-btn
              data-cursor="pointer"
              data-tooltip="Restore workspace from a saved .cgs-session.json file"
            >Load Session</button>
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-session-save
              data-cursor="pointer"
              data-tooltip="Download reproducible .cgs-session.json workspace snapshot"
            >Save Session (.json)</button>
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-export-catalog-csv
              data-cursor="pointer"
              data-tooltip="Download RFC-4180 CSV catalog of all sightlines in the active halo"
            >Export Catalog CSV</button>
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-export-copy-citations
              data-cursor="pointer"
              data-tooltip="Copy verified NASA ADS BibTeX entries for the active galaxy, scale, and atomic data"
            >Copy Citations (BibTeX)</button>
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-open-vo-interop
              data-cursor="pointer"
              data-tooltip="Open IVOA VOTable 1.4, SAMP Hub Bridge (TOPCAT/Aladin/DS9), .cgs.json Session Bundles & Auto-BibTeX"
            >VO / SAMP / BibTeX</button>
            <span class="export-status mono" data-export-status role="status" aria-live="polite"></span>
            <span class="export-status mono" data-session-status role="status" aria-live="polite" hidden></span>
            <span class="export-status mono" data-export-catalog-status role="status" aria-live="polite" hidden></span>
          </div>
          <div class="export-actions">
            <button
              type="button"
              class="export-paper-package-btn"
              data-export-paper-package
              data-cursor="pointer"
              data-tooltip="Download reproducible publication bundle (.zip): figure, ApJ deluxetable*, CSV data, reproduce.py, BibTeX, and provenance.json"
            >Paper Package (.zip)</button>
            <button
              type="button"
              class="primary-btn"
              data-export-download-png
              data-cursor="pointer"
            >Download PNG</button>
          </div>
        </div>
      </div>
    `;

    this.cardEl = this.el.querySelector('.export-card')!;
    this.loadingHairlineEl = this.el.querySelector('[data-slot="export-loading-hairline"]')!;
    this.computingPillEl = this.el.querySelector('[data-slot="export-computing-pill"]')!;
    this.computingTextEl = this.el.querySelector('[data-slot="export-computing-text"]')!;
    this.subtitleEl = this.el.querySelector('[data-slot="subtitle"]')!;
    this.figurePanelEl = this.el.querySelector('[data-export-panel="figure"]')!;
    this.ensemblePanelEl = this.el.querySelector('[data-export-panel="ensemble"]')!;
    this.sessionPanelEl = this.el.querySelector('[data-export-panel="session"]')!;
    this.scriptPanelEl = this.el.querySelector('[data-export-panel="script"]')!;
    this.scriptPyPreEl = this.el.querySelector('[data-export-python-preview]')!;
    this.scriptCliPreEl = this.el.querySelector('[data-export-cli-preview]')!;
    this.scriptStatusEl = this.el.querySelector('[data-export-script-status]')!;
    this.copyPythonBtn = this.el.querySelector('[data-export-copy-python]')!;
    this.previewCanvas = this.el.querySelector('[data-export-preview]')!;
    this.previewOverlayEl = this.el.querySelector('[data-slot="preview-overlay"]')!;
    this.figureMetaEl = this.el.querySelector('[data-slot="figure-meta"]')!;
    this.figureStatusEl = this.el.querySelector('[data-export-status]')!;
    this.downloadPngBtn = this.el.querySelector('[data-export-download-png]')!;
    this.paperPackageBtn = this.el.querySelector('[data-export-paper-package]')!;
    this.exportCatalogBtn = this.el.querySelector('[data-export-catalog-csv]')!;
    this.catalogStatusEl = this.el.querySelector('[data-export-catalog-status]')!;
    this.catalogMetaEl = this.el.querySelector('[data-catalog-export-meta]')!;
    this.ensembleBadgeEl = this.el.querySelector('[data-ensemble-badge]')!;
    this.ensembleIonSelectEl = this.el.querySelector('[data-ensemble-ion]')!;
    this.ensembleThreshInputEl = this.el.querySelector('[data-ensemble-thresh]')!;
    this.ensembleMaxBInputEl = this.el.querySelector('[data-ensemble-max-b]')!;
    this.ensembleBinsSelectEl = this.el.querySelector('[data-ensemble-bins]')!;
    this.ensembleTableBodyEl = this.el.querySelector('[data-ensemble-tbody]')!;
    this.ensembleTableFootEl = this.el.querySelector('[data-ensemble-tfoot]')!;
    this.ensembleLatexPreEl = this.el.querySelector('[data-ensemble-latex-preview]')!;
    this.ensembleStatusEl = this.el.querySelector('[data-ensemble-status]')!;
    this.ensembleCopyLatexBtn = this.el.querySelector('[data-ensemble-copy-latex]')!;
    this.sessionSummaryEl = this.el.querySelector('[data-session-summary]')!;
    this.sessionStatusEl = this.el.querySelector('[data-session-status]')!;
    this.fileInputEl = this.el.querySelector('[data-session-load-input]')!;
    this.fitsFieldSelectEl = this.el.querySelector('[data-export-fits-field]')!;
    this.fitsAxisSelectEl = this.el.querySelector('[data-export-fits-axis]')!;
    this.fits2dBtn = this.el.querySelector('[data-export-fits-2d]')!;
    this.fitsCubeBtn = this.el.querySelector('[data-export-fits-cube]')!;
    this.fitsStatusEl = this.el.querySelector('[data-export-fits-status]')!;
  }

  private bindEvents(): void {
    const signal = this.listenerAbort.signal;
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => {
      this.close();
    });

    this.el.querySelector('[data-export-close]')?.addEventListener('click', () => {
      this.close();
    }, { signal });

    this.el.querySelector('[data-open-figure-composer]')?.addEventListener('click', () => {
      this.close({ silent: true });
      this.opts.onOpenFigureComposer?.();
    }, { signal });

    this.el.querySelector('[data-open-vo-interop]')?.addEventListener('click', () => {
      this.close({ silent: true });
      this.opts.onOpenVoInterop?.('votable');
    }, { signal });

    this.unbindRovingTablist = bindRovingTablist(
      this.el.querySelector<HTMLElement>('.export-mode-seg[role="tablist"]'),
    );
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.exportMode;
        const mode: ExportModalMode =
          raw === 'script'
            ? 'script'
            : raw === 'session'
              ? 'session'
              : raw === 'ensemble'
                ? 'ensemble'
                : 'figure';
        if (mode !== this.activeMode) {
          uisfx.play('select');
          this.setMode(mode);
        }
      }, { signal });
    });

    this.copyPythonBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.copyPythonScript();
    }, { signal });

    this.el.querySelector('[data-export-copy-cli]')?.addEventListener('click', () => {
      uisfx.play('select');
      void this.copyCliScript();
    }, { signal });

    this.el.querySelector('[data-export-download-py]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.downloadPythonScript();
    }, { signal });

    this.ensembleIonSelectEl.addEventListener('change', () => {
      this.ensembleIon = this.ensembleIonSelectEl.value || 'OVI';
      uisfx.play('select');
      this.renderEnsemblePanel(this.opts.getContext());
    }, { signal });

    this.ensembleThreshInputEl.addEventListener('input', () => {
      const val = Number(this.ensembleThreshInputEl.value);
      if (Number.isFinite(val)) {
        this.ensembleThreshold = val;
        this.renderEnsemblePanel(this.opts.getContext());
      }
    }, { signal });

    this.ensembleMaxBInputEl.addEventListener('input', () => {
      const raw = this.ensembleMaxBInputEl.value.trim();
      if (!raw) {
        this.ensembleMaxBKpc = null;
      } else {
        const val = Number(raw);
        this.ensembleMaxBKpc = Number.isFinite(val) && val > 0 ? val : null;
      }
      this.renderEnsemblePanel(this.opts.getContext());
    }, { signal });

    this.ensembleBinsSelectEl.addEventListener('change', () => {
      const n = Number(this.ensembleBinsSelectEl.value);
      if (Number.isFinite(n) && n >= 2 && n <= 12) {
        this.ensembleBinCount = Math.round(n);
        uisfx.play('select');
        this.renderEnsemblePanel(this.opts.getContext());
      }
    }, { signal });

    this.ensembleCopyLatexBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.copyEnsembleLatex();
    }, { signal });

    this.el.querySelector('[data-ensemble-download-tex]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.downloadEnsembleTex();
    }, { signal });

    this.el.querySelector('[data-ensemble-download-radial-csv]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.downloadEnsembleRadialCsv();
    }, { signal });

    this.el.querySelector('[data-ensemble-download-catalog-csv]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.downloadEnsembleCatalogCsv();
    }, { signal });

    this.el.querySelectorAll<HTMLButtonElement>('[data-export-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next: ExportTheme = btn.dataset.exportTheme === 'light' ? 'light' : 'dark';
        if (next === this.figureTheme) return;
        uisfx.play('select');
        this.figureTheme = next;
        this.syncThemeButtons();
        this.updateFigureMetaLine();
        const ctx = this.opts.getContext();
        try {
          const raw = ctx.captureRightCanvases(this.figureTheme);
          this.cachedRightCanvases = Array.isArray(raw)
            ? raw.filter((c): c is HTMLCanvasElement => Boolean(c && c.width > 0 && c.height > 0))
            : [];
        } catch {
          this.cachedRightCanvases = [];
        }
        this.drawPreviewFromCache();
      }, { signal });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-export-resolution]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next: ExportResolution = btn.dataset.exportResolution === '3' ? 3 : 2;
        if (next === this.resolution) return;
        uisfx.play('select');
        this.resolution = next;
        this.syncResolutionButtons();
        this.updateFigureMetaLine();
        this.drawPreviewFromCache();
      }, { signal });
    });

    this.el.querySelector('[data-export-refresh]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.refreshPreview();
    }, { signal });

    this.downloadPngBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.downloadPublicationPng();
    }, { signal });

    this.paperPackageBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.downloadPaperPackage();
    }, { signal });

    this.fits2dBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.downloadFitsWcs('2d');
    }, { signal });

    this.fitsCubeBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.downloadFitsWcs('cube');
    }, { signal });

    this.el.querySelector('[data-session-save]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.saveSessionJson();
    }, { signal });

    this.exportCatalogBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.exportCatalogCsv();
    }, { signal });

    const copyCitationsBtn = this.el.querySelector<HTMLButtonElement>('[data-export-copy-citations]');
    copyCitationsBtn?.addEventListener('click', () => {
      uisfx.play('select');
      const ctx = this.opts.getContext();
      const bibtex = buildContextCitationsBibtex({
        suite: ctx.suite,
        scale: ctx.scale,
      });
      void copyTextToClipboard(bibtex).then((ok) => {
        if (this.destroyed) return;
        if (ok) {
          this.setFigureStatus('Copied verified NASA ADS BibTeX ✓', 'ok');
          copyCitationsBtn.textContent = 'Copied BibTeX';
          if (this.copyCitationsTimer !== null) {
            window.clearTimeout(this.copyCitationsTimer);
          }
          this.copyCitationsTimer = window.setTimeout(() => {
            this.copyCitationsTimer = null;
            if (this.destroyed) return;
            copyCitationsBtn.textContent = 'Copy Citations (BibTeX)';
          }, 1600);
        } else {
          this.setFigureStatus('Clipboard unavailable for BibTeX', 'error');
        }
      });
    }, { signal });

    this.el.querySelector('[data-session-load-btn]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.fileInputEl.click();
    }, { signal });

    this.fileInputEl.addEventListener('change', () => {
      if (this.destroyed) return;
      const file = this.fileInputEl.files?.[0];
      if (!file) return;
      void this.handleSessionFileSelected(file).finally(() => {
        if (this.fileInputEl) this.fileInputEl.value = '';
      });
    }, { signal });
  }

  isOpen(): boolean {
    return this.openState;
  }

  private focusTrap: ModalFocusTrap | null = null;

  open(initialMode?: ExportModalMode): void {
    if (this.destroyed) return;
    const wasOpen = this.openState;
    if (!wasOpen) {
      this.previousFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }

    // Invalidate any stale 3D/spectra capture from prior modal sessions so switching
    // back to 'figure' or clicking Download PNG always captures the current scene.
    this.previewReqId++;
    this.cached3dDataUrl = null;
    this.cached3dImg = null;
    this.cachedRightCanvases = [];

    const ctx = this.opts.getContext();
    this.figureTheme = ctx.theme === 'light' ? 'light' : 'dark';
    this.syncThemeButtons();
    this.syncResolutionButtons();

    if (initialMode) {
      this.activeMode = initialMode;
    }
    this.updateHeaderSubtitle(ctx);
    this.updateFigureMetaLine();
    this.renderSessionSummary(ctx);
    this.renderEnsemblePanel(ctx);
    this.renderScriptPanel(ctx);
    this.setFigureStatus('');
    this.setSessionStatus('');
    this.setCatalogStatus('');
    this.setEnsembleStatus('');
    this.syncFitsFieldFromContext(ctx);
    this.setFitsStatus('DS9 / CARTA / Astropy compatible');
    this.scriptStatusEl.textContent = '';

    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    // Sync roving tablist attributes after revealing the dialog (`aria-hidden="false"`)
    // so `isRovingTabAvailable` does not treat every tab as hidden.
    this.syncModeUI();
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });

    if (!wasOpen) {
      uisfx.play('popover-open');
      document.addEventListener('keydown', this.onKeyDownBound, true);
    }

    if (this.activeMode === 'figure') {
      void this.refreshPreview();
    }

    if (this.focusRafId !== null) {
      cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
    this.focusRafId = requestAnimationFrame(() => {
      this.focusRafId = null;
      if (this.destroyed || !this.openState) return;
      const activeModeBtn = this.el.querySelector<HTMLButtonElement>(
        `[data-export-mode="${this.activeMode}"]`,
      );
      (activeModeBtn ?? this.cardEl).focus({ preventScroll: true });
    });
  }

  private destroyed = false;
  private listenerAbort = new AbortController();
  private unbindBackdropClick: (() => void) | null = null;
  private unbindRovingTablist: (() => void) | null = null;
  private pngExportGen = 0;
  private fitsAbortController: AbortController | null = null;
  private packageAbortController: AbortController | null = null;
  private copyCitationsTimer: number | null = null;
  private focusRafId: number | null = null;
  private activeExports = new Map<string, string>();

  private setExportActivity(key: string, label: string | null): void {
    const active = (this.activeExports ??= new Map<string, string>());
    if (label && label.trim().length > 0) {
      active.set(key, label);
    } else {
      active.delete(key);
    }
    const busy = active.size > 0;
    if (this.loadingHairlineEl) {
      this.loadingHairlineEl.hidden = !busy;
    }
    if (this.computingPillEl && this.computingTextEl) {
      this.computingPillEl.hidden = !busy;
      if (busy) {
        const latest = Array.from(active.values())[active.size - 1];
        this.computingTextEl.textContent = latest;
      }
    }
    if (this.cardEl) {
      if (busy) {
        if (this.cardEl.dataset) this.cardEl.dataset.cursor = 'progress';
      } else {
        if (this.cardEl.dataset) delete this.cardEl.dataset.cursor;
      }
    }
  }

  private setButtonBusy(btn: HTMLButtonElement | null | undefined, busy: boolean): void {
    if (!btn) return;
    btn.disabled = busy;
    if (btn.dataset) {
      btn.dataset.cursor = busy ? 'wait' : 'pointer';
    } else {
      btn.setAttribute?.('data-cursor', busy ? 'wait' : 'pointer');
    }
    if (busy) {
      btn.setAttribute?.('aria-busy', 'true');
    } else {
      btn.removeAttribute?.('aria-busy');
    }
  }

  private abortPendingExports(): void {
    this.pngExportGen++;
    this.fitsAbortController?.abort();
    this.fitsAbortController = null;
    this.packageAbortController?.abort();
    this.packageAbortController = null;
    this.activeExports?.clear();
    this.setExportActivity('__reset__', null);
    this.setButtonBusy(this.downloadPngBtn, false);
    this.setButtonBusy(this.paperPackageBtn, false);
    this.setButtonBusy(this.fits2dBtn, false);
    this.setButtonBusy(this.fitsCubeBtn, false);
    if (this.previewOverlayEl) {
      this.previewOverlayEl.classList.remove('visible');
      this.previewOverlayEl.setAttribute('aria-busy', 'false');
    }
  }

  private clearPreviewCache(): void {
    this.previewReqId++;
    this.cached3dDataUrl = null;
    this.cached3dImg = null;
    this.cachedRightCanvases = [];
  }

  close(opts: { silent?: boolean } = {}): void {
    this.abortPendingExports();
    this.clearPreviewCache();
    if (this.focusRafId !== null) {
      cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
    if (!this.openState) return;
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    if (!opts.silent) {
      uisfx.play('popover-close');
    }
    const target = this.previousFocus;
    this.previousFocus = null;
    if (target && target.isConnected) {
      this.focusRafId = requestAnimationFrame(() => {
        this.focusRafId = null;
        if (!this.destroyed && !this.openState && target.isConnected) {
          target.focus({ preventScroll: true });
        }
      });
    }
    this.opts.onClose?.();
  }

  setMode(mode: ExportModalMode): void {
    if (this.destroyed) return;
    this.activeMode = mode;
    this.syncModeUI();
    const ctx = this.opts.getContext();
    this.updateHeaderSubtitle(ctx);
    if (mode === 'figure') {
      if (!this.cached3dImg && this.cachedRightCanvases.length === 0) {
        void this.refreshPreview();
      } else {
        this.drawPreviewFromCache();
      }
    } else if (mode === 'ensemble') {
      this.renderEnsemblePanel(ctx);
    } else if (mode === 'script') {
      this.renderScriptPanel(ctx);
    } else {
      this.renderSessionSummary(ctx);
    }
  }

  dispose(): void {
    this.destroyed = true;
    this.abortPendingExports();
    this.clearPreviewCache();
    if (this.focusRafId !== null) {
      cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
    this.listenerAbort.abort();
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this.unbindRovingTablist?.();
    this.unbindRovingTablist = null;
    this.focusTrap?.destroy();
    this.focusTrap = null;
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    if (this.ensembleCopyTimer !== null) {
      window.clearTimeout(this.ensembleCopyTimer);
      this.ensembleCopyTimer = null;
    }
    if (this.copyCitationsTimer !== null) {
      window.clearTimeout(this.copyCitationsTimer);
      this.copyCitationsTimer = null;
    }
    this.el.remove();
  }

  destroy(): void {
    this.dispose();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.destroyed || !this.openState) return;

    if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229) {
      consumeEscapeEvent(e);
      this.close();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = this.getFocusableElements();
      if (focusables.length === 0) {
        e.preventDefault();
        this.cardEl.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!active || !this.cardEl.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  private getFocusableElements(): HTMLElement[] {
    return Array.from(this.cardEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
      if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return el.getClientRects().length > 0;
    });
  }

  private syncModeUI(): void {
    const isFigure = this.activeMode === 'figure';
    const isEnsemble = this.activeMode === 'ensemble';
    const isSession = this.activeMode === 'session';
    const isScript = this.activeMode === 'script';
    this.figurePanelEl.hidden = !isFigure;
    this.ensemblePanelEl.hidden = !isEnsemble;
    this.sessionPanelEl.hidden = !isSession;
    this.scriptPanelEl.hidden = !isScript;
    const saveBtn = this.el.querySelector<HTMLButtonElement>('[data-session-save]');
    if (saveBtn) {
      saveBtn.className = isSession ? 'primary-btn' : 'mini-pill-btn';
      saveBtn.style.height = isSession ? '' : '28px';
      saveBtn.style.padding = isSession ? '' : '0 11px';
    }
    this.downloadPngBtn.className = isFigure ? 'primary-btn' : 'mini-pill-btn';
    this.downloadPngBtn.style.height = isFigure ? '' : '28px';
    this.downloadPngBtn.style.padding = isFigure ? '' : '0 11px';
    const modeBtns = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-export-mode]'));
    modeBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.exportMode === this.activeMode);
    });
    syncRovingTablistState(modeBtns, (btn) => btn.dataset.exportMode === this.activeMode);
  }

  private syncThemeButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-theme]').forEach((btn) => {
      const active = btn.dataset.exportTheme === this.figureTheme;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private syncResolutionButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-resolution]').forEach((btn) => {
      const active = Number(btn.dataset.exportResolution) === this.resolution;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private updateHeaderSubtitle(ctx: ExportContext): void {
    this.subtitleEl.textContent = `${ctx.scale} › ${ctx.galaxyLabel}`;
  }

  private updateFigureMetaLine(): void {
    const outW = FIGURE_BASE_W * this.resolution;
    const outH = FIGURE_BASE_H * this.resolution;
    const dpi = this.resolution === 3 ? 450 : 300;
    const themeLabel = this.figureTheme === 'light' ? 'Light Journal Paper' : 'Dark Observatory';
    this.figureMetaEl.textContent = `${outW} × ${outH} px\u2003${dpi} DPI\u2003${themeLabel}`;
  }

  private setFigureStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    if (text) {
      this.sessionStatusEl.textContent = '';
      this.sessionStatusEl.hidden = true;
      this.catalogStatusEl.textContent = '';
      this.catalogStatusEl.hidden = true;
    }
    this.figureStatusEl.textContent = text;
    this.figureStatusEl.hidden = text.length === 0;
    this.figureStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.figureStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private setSessionStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    if (text) {
      this.figureStatusEl.textContent = '';
      this.figureStatusEl.hidden = true;
      this.catalogStatusEl.textContent = '';
      this.catalogStatusEl.hidden = true;
    }
    this.sessionStatusEl.textContent = text;
    this.sessionStatusEl.hidden = text.length === 0;
    this.sessionStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.sessionStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private setCatalogStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    if (text) {
      this.figureStatusEl.textContent = '';
      this.figureStatusEl.hidden = true;
      this.sessionStatusEl.textContent = '';
      this.sessionStatusEl.hidden = true;
    }
    this.catalogStatusEl.textContent = text;
    this.catalogStatusEl.hidden = text.length === 0;
    this.catalogStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.catalogStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private setEnsembleStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    this.ensembleStatusEl.textContent = text;
    this.ensembleStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.ensembleStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private setFitsStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    this.fitsStatusEl.textContent = text;
    this.fitsStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.fitsStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private syncFitsFieldFromContext(ctx: ExportContext): void {
    const raw = (ctx.activeField ?? '').trim();
    if (!raw) return;
    const exists = Array.from(this.fitsFieldSelectEl.options).some((opt) => opt.value === raw);
    if (exists) {
      this.fitsFieldSelectEl.value = raw;
    }
  }

  private async downloadFitsWcs(kind: '2d' | 'cube'): Promise<void> {
    if (this.destroyed) return;
    const ctx = this.opts.getContext();
    const field = this.fitsFieldSelectEl.value || ctx.activeField || 'nH';
    const axis = this.fitsAxisSelectEl.value || 'z';
    const redshift = Number.isFinite(ctx.redshift) ? ctx.redshift : 0;
    const endpoint = kind === '2d' ? `${API_BASE}/api/export/fits-2d` : `${API_BASE}/api/export/fits-cube`;
    // an opened file is the server's own snapshot, not an object it can look up
    const object_id = ctx.objectId?.startsWith('native-') ? undefined : ctx.objectId;
    const body =
      kind === '2d'
        ? {
            field,
            axis,
            nx: 128,
            ny: 128,
            object_id,
            scale: ctx.scale,
            suite: ctx.suite,
            redshift,
          }
        : {
            field,
            grid_n: 48,
            object_id,
            scale: ctx.scale,
            suite: ctx.suite,
            redshift,
          };

    this.setButtonBusy(this.fits2dBtn, true);
    this.setButtonBusy(this.fitsCubeBtn, true);
    const fitsLabel = kind === '2d' ? `Writing ${field} 2D FITS…` : `Voxelizing ${field} 3D FITS…`;
    this.setExportActivity('fits', fitsLabel);
    this.setFitsStatus(fitsLabel);

    this.fitsAbortController?.abort();
    const controller = new AbortController();
    this.fitsAbortController = controller;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!res.ok) {
        let errDetail = `HTTP ${res.status}`;
        try {
          const j = (await res.json()) as { error?: string };
          if (j.error) errDetail = j.error;
        } catch {
          // ignore JSON parse failure
        }
        throw new Error(errDetail);
      }

      const blob = await res.blob();
      if (this.destroyed || controller.signal.aborted) return;
      const shape = res.headers.get('x-cgs-fits-shape') || (kind === '2d' ? '128x128' : '48x48x48');
      const blocks = res.headers.get('x-cgs-fits-blocks');
      const slug = sanitizeFilenameSlug(field).replace(/-/g, '');
      const filename = kind === '2d' ? `halosight_${slug}_2d.fits` : `halosight_${slug}_3d.fits`;
      triggerBlobDownload(new Blob([blob], { type: 'application/fits' }), filename);
      const blkTag = blocks ? `, ${blocks} blocks` : '';
      this.setFitsStatus(`Saved ${filename} (${shape}${blkTag})`, 'ok');
    } catch (err) {
      if (this.destroyed || controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setFitsStatus(`FITS export failed: ${msg}`, 'error');
    } finally {
      if (this.fitsAbortController === controller) {
        this.fitsAbortController = null;
        if (!this.destroyed) {
          this.setExportActivity('fits', null);
          this.setButtonBusy(this.fits2dBtn, false);
          this.setButtonBusy(this.fitsCubeBtn, false);
        }
      }
    }
  }

  private extractEnsembleIons(rows: Array<Record<string, string | number>>): string[] {
    const preferredOrder = [
      'HI',
      'MgII',
      'SiII',
      'CII',
      'SiIII',
      'CIII',
      'SiIV',
      'CIV',
      'NV',
      'OVI',
      'NeVIII',
      'MgX',
      'OVII',
      'OVIII',
      'NeIX',
      'FeXVII',
      'FeXXV',
    ];
    const found = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      for (const key of Object.keys(row)) {
        if (key.startsWith('logN_') && key.length > 5) {
          found.add(key.slice(5));
        }
      }
    }
    const ordered: string[] = [];
    for (const ion of preferredOrder) {
      if (found.has(ion)) {
        ordered.push(ion);
        found.delete(ion);
      }
    }
    for (const rest of Array.from(found).sort()) {
      ordered.push(rest);
    }
    return ordered.length > 0 ? ordered : ['OVI'];
  }

  private computeEnsembleExport(ctx: ExportContext): {
    totalRows: number;
    filteredRows: Array<Record<string, string | number>>;
    availableIons: string[];
    ion: string;
    stats: RadialEnsembleStats;
    latex: string;
    radialCsv: string;
  } {
    let allRows: Array<Record<string, string | number>> = [];
    if (typeof ctx.getCatalogRows === 'function') {
      try {
        const rawRows = ctx.getCatalogRows();
        allRows = Array.isArray(rawRows) ? rawRows : [];
      } catch {
        allRows = [];
      }
    }
    const availableIons = this.extractEnsembleIons(allRows);
    if (!availableIons.includes(this.ensembleIon)) {
      this.ensembleIon = availableIons.includes('OVI') ? 'OVI' : availableIons[0];
    }
    const ion = this.ensembleIon;
    const maxB = this.ensembleMaxBKpc;

    const filteredRows = allRows.filter((row) => {
      if (!row || typeof row !== 'object') return false;
      const bVal = Number(row.b_kpc);
      if (!Number.isFinite(bVal) || bVal < 0) return false;
      if (maxB !== null && bVal > maxB) return false;
      return true;
    });

    const colKey = `logN_${ion}`;
    const samples: EnsembleSightlineSample[] = filteredRows.map((row) => {
      const bKpc = Number(row.b_kpc);
      const rawLogN = row[colKey];
      const logN =
        rawLogN !== '' && rawLogN !== null && rawLogN !== undefined && Number.isFinite(Number(rawLogN))
          ? Number(rawLogN)
          : 0;
      return { bKpc, logN };
    });

    const maxSampleB = samples.reduce((acc, s) => Math.max(acc, s.bKpc), 0);
    const upperB =
      maxB !== null && maxB > 0
        ? maxB
        : maxSampleB > 0
          ? Math.ceil(maxSampleB / 10) * 10
          : Math.max(50, Math.round(ctx.rVirKpc || 200));
    const nBins = Math.max(2, Math.min(12, this.ensembleBinCount));
    const edges = Array.from({ length: nBins + 1 }, (_, i) => (i * upperB) / nBins);

    const stats = computeRadialEnsembleStats(
      ctx.galaxyLabel,
      ion,
      samples,
      edges,
      this.ensembleThreshold,
    );
    const latex = formatRadialEnsembleLatex(stats);
    const radialCsv = formatRadialEnsembleCsv(stats);

    return {
      totalRows: allRows.length,
      filteredRows,
      availableIons,
      ion,
      stats,
      latex,
      radialCsv,
    };
  }

  private renderEnsemblePanel(ctx: ExportContext): void {
    const data = this.computeEnsembleExport(ctx);

    // Sync Ion dropdown options without resetting focus unnecessarily
    const prevOpts = Array.from(this.ensembleIonSelectEl.options).map((o) => o.value);
    const optsChanged =
      prevOpts.length !== data.availableIons.length ||
      prevOpts.some((v, idx) => v !== data.availableIons[idx]);
    if (optsChanged) {
      this.ensembleIonSelectEl.replaceChildren(
        ...data.availableIons.map((ion) => {
          const opt = document.createElement('option');
          opt.value = ion;
          opt.textContent = ion;
          return opt;
        }),
      );
    }
    if (this.ensembleIonSelectEl.value !== data.ion) {
      this.ensembleIonSelectEl.value = data.ion;
    }

    const filterTag =
      this.ensembleMaxBKpc !== null ? `b <= ${formatKpc(this.ensembleMaxBKpc)} kpc` : 'All impact radii';
    this.ensembleBadgeEl.textContent = `${data.filteredRows.length} / ${data.totalRows} sightlines\u2003${filterTag}`;

    const fmtBinEdge = (v: number) => {
      if (!Number.isFinite(v)) return '—';
      return Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1);
    };
    const fmtFcCell = (fc: number, lo: number, hi: number) => {
      if (!Number.isFinite(fc) || !Number.isFinite(lo) || !Number.isFinite(hi)) return '—';
      const hiErr = Math.max(0, hi - fc);
      const loErr = Math.max(0, fc - lo);
      return `${fc.toFixed(2)} (+${hiErr.toFixed(2)} / -${loErr.toFixed(2)})`;
    };

    if (data.stats.bins.length === 0) {
      this.ensembleTableBodyEl.innerHTML =
        '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:12px;">No sightlines available for this halo</td></tr>';
    } else {
      this.ensembleTableBodyEl.innerHTML = data.stats.bins
        .map((bin) => {
          const bStr = `${fmtBinEdge(bin.bMinKpc)}–${fmtBinEdge(bin.bMaxKpc)}`;
          if (bin.nRays === 0 || bin.medianLogN === null || bin.p25LogN === null || bin.p75LogN === null) {
            return `<tr><td>${bStr}</td><td>0</td><td>—</td><td>—</td><td>—</td></tr>`;
          }
          return `<tr><td>${bStr}</td><td>${bin.nRays}</td><td>${bin.medianLogN.toFixed(2)}</td><td>[${bin.p25LogN.toFixed(2)}, ${bin.p75LogN.toFixed(2)}]</td><td>${fmtFcCell(bin.coveringFraction, bin.fcCi68Lo, bin.fcCi68Hi)}</td></tr>`;
        })
        .join('');
    }

    if (
      data.stats.totalRays === 0 ||
      data.stats.overallMedianLogN === null ||
      data.stats.overallP25LogN === null ||
      data.stats.overallP75LogN === null
    ) {
      this.ensembleTableFootEl.innerHTML = '<tr><td>All</td><td>0</td><td>—</td><td>—</td><td>—</td></tr>';
    } else {
      this.ensembleTableFootEl.innerHTML = `<tr><td>All</td><td>${data.stats.totalRays}</td><td>${data.stats.overallMedianLogN.toFixed(2)}</td><td>[${data.stats.overallP25LogN.toFixed(2)}, ${data.stats.overallP75LogN.toFixed(2)}]</td><td>${fmtFcCell(data.stats.overallCoveringFraction, data.stats.overallFcCi68Lo, data.stats.overallFcCi68Hi)}</td></tr>`;
    }

    this.ensembleLatexPreEl.textContent = data.latex;
  }

  private async copyEnsembleLatex(): Promise<void> {
    if (this.destroyed) return;
    const ctx = this.opts.getContext();
    const data = this.computeEnsembleExport(ctx);
    const ok = await copyTextToClipboard(data.latex);
    if (this.destroyed) return;
    if (ok) {
      this.setEnsembleStatus(`Copied ApJ deluxetable (${data.ion}) ✓`, 'ok');
      this.ensembleCopyLatexBtn.textContent = 'Copied ✓';
      if (this.ensembleCopyTimer !== null) window.clearTimeout(this.ensembleCopyTimer);
      this.ensembleCopyTimer = window.setTimeout(() => {
        this.ensembleCopyTimer = null;
        if (this.destroyed) return;
        this.ensembleCopyLatexBtn.textContent = 'Copy ApJ LaTeX';
      }, 1800);
    } else {
      this.setEnsembleStatus('Clipboard unavailable — use Download .tex', 'error');
    }
  }

  private downloadEnsembleTex(): void {
    const ctx = this.opts.getContext();
    const data = this.computeEnsembleExport(ctx);
    if (data.filteredRows.length === 0) {
      this.setEnsembleStatus('No sightlines match the current max b filter', 'error');
      return;
    }
    const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
    const ionSlug = sanitizeFilenameSlug(data.ion);
    const filename = `halosight-ensemble-${slug}-${ionSlug}.tex`;
    triggerBlobDownload(new Blob([`${data.latex}\n`], { type: 'application/x-tex;charset=utf-8' }), filename);
    this.setEnsembleStatus(`Saved ${filename} ✓`, 'ok');
  }

  private downloadEnsembleRadialCsv(): void {
    const ctx = this.opts.getContext();
    const data = this.computeEnsembleExport(ctx);
    if (data.filteredRows.length === 0) {
      this.setEnsembleStatus('No sightlines match the current max b filter', 'error');
      return;
    }
    const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
    const ionSlug = sanitizeFilenameSlug(data.ion);
    const filename = `halosight-radial-stats-${slug}-${ionSlug}.csv`;
    triggerBlobDownload(new Blob([data.radialCsv], { type: 'text/csv;charset=utf-8' }), filename);
    this.setEnsembleStatus(`Saved ${filename} ✓`, 'ok');
  }

  private downloadEnsembleCatalogCsv(): void {
    const ctx = this.opts.getContext();
    const data = this.computeEnsembleExport(ctx);
    if (data.filteredRows.length === 0) {
      this.setEnsembleStatus('No sightlines match the current max b filter', 'error');
      return;
    }
    const { csv } = buildCatalogCsv(data.filteredRows);
    const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
    const bTag = this.ensembleMaxBKpc !== null ? `-b${Math.round(this.ensembleMaxBKpc)}kpc` : '';
    const filename = `halosight-catalog-${slug}${bTag}.csv`;
    triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
    this.setEnsembleStatus(`Exported ${data.filteredRows.length} sightlines CSV ✓`, 'ok');
  }

  private updateCatalogMeta(ctx: ExportContext): void {
    if (!ctx.getCatalogRows) {
      this.catalogMetaEl.textContent = 'No sightline catalog provider attached for this view';
      return;
    }
    try {
      const rows = ctx.getCatalogRows() ?? [];
      if (!Array.isArray(rows) || rows.length === 0) {
        this.catalogMetaEl.textContent = `0 sightlines loaded for ${ctx.galaxyLabel}`;
        return;
      }
      const keySet = new Set<string>();
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        for (const key of Object.keys(row)) keySet.add(key);
      }
      const logNCols = Array.from(keySet).filter((k) => k.startsWith('logN_'));
      const colSummary =
        logNCols.length > 0
          ? `${keySet.size} columns (${logNCols.length} ion logN columns)`
          : `${keySet.size} columns (${Array.from(keySet).slice(0, 6).join(', ')})`;
      this.catalogMetaEl.textContent = `${rows.length} sightlines ready — ${colSummary}`;
    } catch {
      this.catalogMetaEl.textContent = 'ray_id, b_kpc, b_over_r200c, angle_deg, ion logN columns';
    }
  }

  private exportCatalogCsv(): void {
    const ctx = this.opts.getContext();
    this.figureStatusEl.textContent = '';
    this.sessionStatusEl.textContent = '';

    if (typeof ctx.getCatalogRows !== 'function') {
      this.setCatalogStatus('Sightline catalog unavailable', 'error');
      return;
    }

    try {
      const rows = ctx.getCatalogRows();
      if (!Array.isArray(rows) || rows.length === 0) {
        this.setCatalogStatus(`No sightlines available for ${ctx.galaxyLabel}`, 'error');
        return;
      }

      const { csv } = buildCatalogCsv(rows);
      const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
      const filename = `halosight-catalog-${slug}.csv`;
      triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
      this.updateCatalogMeta(ctx);
      this.setCatalogStatus(`Exported ${rows.length} sightlines ✓`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setCatalogStatus(`CSV export failed: ${msg}`, 'error');
    }
  }

  async refreshPreview(): Promise<void> {
    if (this.destroyed) return;
    const reqId = ++this.previewReqId;
    let ctx = this.opts.getContext();
    this.updateHeaderSubtitle(ctx);
    this.previewOverlayEl.classList.add('visible');
    this.previewOverlayEl.setAttribute('aria-busy', 'true');
    this.setExportActivity('preview', 'Capturing preview…');

    let dataUrl: string | null = null;
    try {
      dataUrl = await ctx.capture3dDataUrl();
    } catch {
      dataUrl = null;
    }
    // Spectra that were never opened are cast now; the ray and its b are known only then.
    await ctx.spectraReady?.().catch(() => {});
    if (this.destroyed || reqId !== this.previewReqId) return;
    ctx = this.opts.getContext();
    this.updateHeaderSubtitle(ctx);
    this.renderScriptPanel(ctx);

    const img3d = await loadImageFromDataUrl(dataUrl);
    if (this.destroyed || reqId !== this.previewReqId) return;

    let rightCanvases: HTMLCanvasElement[] = [];
    try {
      const raw = ctx.captureRightCanvases(this.figureTheme);
      rightCanvases = Array.isArray(raw)
        ? raw.filter((c): c is HTMLCanvasElement => Boolean(c && c.width > 0 && c.height > 0))
        : [];
    } catch {
      rightCanvases = [];
    }

    this.cached3dDataUrl = dataUrl;
    this.cached3dImg = img3d;
    this.cachedRightCanvases = rightCanvases;
    this.previewOverlayEl.classList.remove('visible');
    this.previewOverlayEl.setAttribute('aria-busy', 'false');
    this.setExportActivity('preview', null);
    this.drawPreviewFromCache(ctx);
  }

  private drawPreviewFromCache(existingCtx?: ExportContext): void {
    const ctx = existingCtx ?? this.opts.getContext();
    this.compositeFigure(
      this.previewCanvas,
      1,
      this.figureTheme,
      ctx,
      this.cached3dImg,
      this.cachedRightCanvases,
    );
  }

  private async downloadPublicationPng(): Promise<void> {
    if (this.destroyed) return;
    const exportGen = ++this.pngExportGen;
    const isStale = () => this.destroyed || exportGen !== this.pngExportGen;
    this.setButtonBusy(this.downloadPngBtn, true);
    this.setExportActivity('png', 'Rendering PNG…');
    this.setFigureStatus('Rendering PNG…');

    try {
      if (!this.cached3dDataUrl && !this.cached3dImg) {
        await this.refreshPreview();
        if (isStale()) return;
      }

      const ctx = this.opts.getContext();
      const outCanvas = document.createElement('canvas');
      this.compositeFigure(
        outCanvas,
        this.resolution,
        this.figureTheme,
        ctx,
        this.cached3dImg,
        this.cachedRightCanvases,
      );

      const dpi = this.resolution === 3 ? 450 : 300;
      const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
      const filename = `halosight-${slug}-${this.figureTheme}-${this.resolution}x.png`;

      if (outCanvas.width <= 0 || outCanvas.height <= 0) {
        throw new Error('Export canvas is empty');
      }

      const blob = await new Promise<Blob | null>((resolve) => {
        outCanvas.toBlob((b) => resolve(b), 'image/png');
      });
      if (isStale()) return;

      if (blob && blob.size > 0) {
        const rawBytes = new Uint8Array(await blob.arrayBuffer());
        if (isStale()) return;
        const withDpi = injectPngDpi(rawBytes, dpi);
        const dpiCopy = new Uint8Array(withDpi.byteLength);
        dpiCopy.set(withDpi);
        triggerBlobDownload(new Blob([dpiCopy], { type: 'image/png' }), filename);
      } else {
        const dataUrl = outCanvas.toDataURL('image/png');
        const rawFromUrl = dataUrlToPngBytes(dataUrl);
        if (rawFromUrl) {
          const withDpi = injectPngDpi(rawFromUrl, dpi);
          const dpiCopy = new Uint8Array(withDpi.byteLength);
          dpiCopy.set(withDpi);
          triggerBlobDownload(new Blob([dpiCopy], { type: 'image/png' }), filename);
        } else if (dataUrl && dataUrl.startsWith('data:image/')) {
          const a = document.createElement('a');
          try {
            a.href = dataUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
          } finally {
            a.remove();
          }
        } else {
          throw new Error('Canvas PNG encoding returned empty output');
        }
      }

      if (isStale()) return;
      this.setFigureStatus(`Saved ${filename}`, 'ok');
    } catch (err) {
      if (isStale()) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setFigureStatus(`PNG export failed: ${msg}`, 'error');
    } finally {
      if (!this.destroyed && exportGen === this.pngExportGen) {
        this.setExportActivity('png', null);
        this.setButtonBusy(this.downloadPngBtn, false);
      }
    }
  }

  private async downloadPaperPackage(): Promise<void> {
    if (this.destroyed) return;
    this.setButtonBusy(this.paperPackageBtn, true);
    this.setExportActivity('paper-package', 'Building Paper Package…');
    this.setFigureStatus('Building Paper Package (.zip)...');

    this.packageAbortController?.abort();
    const controller = new AbortController();
    this.packageAbortController = controller;
    try {
      let figurePngB64: string | null = null;
      try {
        if (!this.cached3dDataUrl && !this.cached3dImg) {
          await this.refreshPreview();
          if (this.destroyed || controller.signal.aborted) return;
        }
        const outCanvas = document.createElement('canvas');
        this.compositeFigure(
          outCanvas,
          this.resolution,
          this.figureTheme,
          this.opts.getContext(),
          this.cached3dImg,
          this.cachedRightCanvases,
        );
        const dataUrl = outCanvas.toDataURL('image/png');
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')) {
          figurePngB64 = dataUrl;
        }
      } catch {
        figurePngB64 = null;
      }

      const ctx = this.opts.getContext();
      const payload = buildPaperPackageRequestPayload(ctx, {
        figurePngB64,
        figureTheme: this.figureTheme,
      });

      if (this.destroyed || controller.signal.aborted) return;
      const res = await fetch(`${API_BASE}/api/export/paper-package`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!res.ok) {
        let errDetail = `HTTP ${res.status}`;
        try {
          const j = (await res.json()) as { error?: string };
          if (j.error) errDetail = j.error;
        } catch {
          // ignore JSON parse failure
        }
        throw new Error(errDetail);
      }

      const blob = await res.blob();
      if (this.destroyed || controller.signal.aborted) return;
      const fileCount = res.headers.get('x-cgs-package-files');
      const slug = sanitizeFilenameSlug(ctx.objectId || ctx.galaxyLabel);
      const filename = `halosight-paper-package-${slug}.zip`;
      triggerBlobDownload(new Blob([blob], { type: 'application/zip' }), filename);
      const countTag = fileCount ? ` (${fileCount} files)` : '';
      this.setFigureStatus(`Saved ${filename}${countTag}`, 'ok');
    } catch (err) {
      if (this.destroyed || controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setFigureStatus(`Paper Package export failed: ${msg}`, 'error');
    } finally {
      if (this.packageAbortController === controller) {
        this.packageAbortController = null;
        if (!this.destroyed) {
          this.setExportActivity('paper-package', null);
          this.setButtonBusy(this.paperPackageBtn, false);
        }
      }
    }
  }

  private compositeFigure(
    canvas: HTMLCanvasElement,
    scaleFactor: number,
    theme: ExportTheme,
    ctx: ExportContext,
    img3d: HTMLImageElement | null,
    rightCanvases: HTMLCanvasElement[],
  ): void {
    if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return;
    const W = FIGURE_BASE_W;
    const H = FIGURE_BASE_H;
    const pxW = Math.round(W * scaleFactor);
    const pxH = Math.round(H * scaleFactor);
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;

    const g = canvas.getContext('2d');
    if (!g) return;

    g.save();
    g.scale(scaleFactor, scaleFactor);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';

    const isLight = theme === 'light';
    const pal = isLight
      ? {
          pageBg: '#ffffff',
          panelBg: '#ffffff',
          stageBg: '#06080d',
          border: 'rgba(17, 19, 24, 0.20)',
          rule: 'rgba(17, 19, 24, 0.14)',
          ink: '#111318',
          inkMuted: '#4b505d',
          accent: '#8c5a08',
          badgeBg: 'rgba(154, 101, 8, 0.08)',
          badgeBorder: 'rgba(154, 101, 8, 0.34)',
        }
      : {
          pageBg: '#07090e',
          panelBg: '#0b0e16',
          stageBg: '#05070b',
          border: 'rgba(255, 255, 255, 0.14)',
          rule: 'rgba(255, 255, 255, 0.10)',
          ink: '#f4f5f7',
          inkMuted: '#9aa1b0',
          accent: '#e8c373',
          badgeBg: 'rgba(217, 164, 65, 0.14)',
          badgeBorder: 'rgba(217, 164, 65, 0.40)',
        };

    // Full page backdrop
    g.fillStyle = pal.pageBg;
    g.fillRect(0, 0, W, H);

    const padX = 24;
    const headerH = 66;
    const footerH = 44;
    const bodyTop = headerH + 10;
    const bodyBottom = H - footerH - 10;
    const bodyH = bodyBottom - bodyTop;
    const gap = 16;

    const bStr = formatKpc(ctx.bKpc);
    const bFrac =
      Number.isFinite(ctx.bKpc) && Number.isFinite(ctx.rVirKpc) && ctx.rVirKpc > 0
        ? ` (${(ctx.bKpc / ctx.rVirKpc).toFixed(2)} R200c)`
        : '';
    const zStr = formatRedshift(ctx.redshift);

    const SANS_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable", system-ui, sans-serif';
    const MONO_FONT = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

    // ===== Header Banner =====
    g.fillStyle = pal.ink;
    g.font = `600 18px ${SANS_FONT}`;
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    const headline = `HaloSight\u2003${ctx.scale}\u2003${ctx.galaxyLabel}`;
    g.fillText(headline, padX, 29);

    g.fillStyle = pal.inkMuted;
    g.font = `500 11.5px ${MONO_FONT}`;
    const subline = `${ctx.suite}\u2003z = ${zStr}\u2003b = ${bStr} kpc${bFrac}${r200cText(ctx)}${instrumentText(ctx)}`;
    g.fillText(subline, padX, 50);

    // Header right publication tag
    const rightTag = ctx.ionModel ?? 'CLOUDY';
    g.font = `600 10.5px ${MONO_FONT}`;
    const tagW = g.measureText(rightTag).width + 18;
    const tagX = W - padX - tagW;
    const tagY = 14;
    g.fillStyle = pal.badgeBg;
    g.strokeStyle = pal.badgeBorder;
    g.lineWidth = 1;
    this.roundRectPath(g, tagX, tagY, tagW, 22, 5);
    g.fill();
    g.stroke();
    g.fillStyle = pal.accent;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(rightTag, tagX + tagW / 2, tagY + 11.5);

    g.fillStyle = pal.inkMuted;
    g.font = `500 11px ${SANS_FONT}`;
    g.textAlign = 'right';
    g.textBaseline = 'alphabetic';
    g.fillText(formatActiveTabTitle(ctx.activeTab), W - padX, 50);

    // Header hairline rule
    g.strokeStyle = pal.rule;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(padX, headerH);
    g.lineTo(W - padX, headerH);
    g.stroke();

    // ===== Main Two-Column Composite =====
    const innerW = W - padX * 2;
    const leftW = Math.round((innerW - gap) * 0.465);
    const rightW = innerW - gap - leftW;
    const leftX = padX;
    const rightX = leftX + leftW + gap;
    const labelStripH = 26;

    // Panel (a): 3D Render
    this.drawPanelFrame(g, leftX, bodyTop, leftW, bodyH, pal.panelBg, pal.border);
    this.drawPanelHeader(
      g,
      leftX,
      bodyTop,
      leftW,
      labelStripH,
      `(a) 3D Volumetric Stage (${ctx.scale})`,
      `b = ${bStr} kpc`,
      pal,
    );

    const stagePad = 8;
    const stageX = leftX + stagePad;
    const stageY = bodyTop + labelStripH + stagePad;
    const stageW = leftW - stagePad * 2;
    const note3d = ctx.note3d?.();
    const stageH = bodyH - labelStripH - stagePad * 2 - (note3d ? 18 : 0);

    g.fillStyle = pal.stageBg;
    g.fillRect(stageX, stageY, stageW, stageH);

    if (img3d && img3d.naturalWidth > 0 && img3d.naturalHeight > 0) {
      this.drawImageContain(g, img3d, stageX, stageY, stageW, stageH);
    } else {
      g.fillStyle = '#9aa1b0';
      g.font = `500 12px ${MONO_FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('The 3D view has not loaded. Press Refresh Capture', stageX + stageW / 2, stageY + stageH / 2);
    }
    g.strokeStyle = pal.border;
    g.lineWidth = 1;
    g.strokeRect(stageX + 0.5, stageY + 0.5, stageW - 1, stageH - 1);
    if (note3d) {
      g.fillStyle = pal.inkMuted;
      g.font = `500 11px ${SANS_FONT}`;
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillText(note3d, stageX, stageY + stageH + 13, stageW);
    }

    // Panel (b): Right-panel Canvases (Spectra or Analysis)
    this.drawPanelFrame(g, rightX, bodyTop, rightW, bodyH, pal.panelBg, pal.border);
    this.drawPanelHeader(
      g,
      rightX,
      bodyTop,
      rightW,
      labelStripH,
      `(b) ${formatActiveTabTitle(ctx.activeTab)}`,
      ctx.suite,
      pal,
    );

    const plotPad = 8;
    const plotX = rightX + plotPad;
    const plotY = bodyTop + labelStripH + plotPad;
    const plotW = rightW - plotPad * 2;
    const plotH = bodyH - labelStripH - plotPad * 2;

    const validRight = rightCanvases.filter((c) => c.width > 0 && c.height > 0);

    if (validRight.length === 0) {
      g.fillStyle = pal.inkMuted;
      g.font = `500 12px ${MONO_FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('No spectrum to show. Open Spectra and check the sightline', plotX + plotW / 2, plotY + plotH / 2);
    } else if (validRight.length === 1) {
      this.drawRightCanvasFitted(
        g,
        validRight[0],
        plotX,
        plotY,
        plotW,
        plotH,
        isLight ? '#ffffff' : '#07080b',
      );
      g.strokeStyle = pal.border;
      g.lineWidth = 1;
      g.strokeRect(plotX + 0.5, plotY + 0.5, plotW - 1, plotH - 1);
    } else {
      const subGap = 10;
      const count = validRight.length;
      const cellH = (plotH - subGap * (count - 1)) / count;
      for (let i = 0; i < count; i++) {
        const cy = plotY + i * (cellH + subGap);
        this.drawRightCanvasFitted(
          g,
          validRight[i],
          plotX,
          cy,
          plotW,
          cellH,
          isLight ? '#ffffff' : '#07080b',
        );
        g.strokeStyle = pal.border;
        g.lineWidth = 1;
        g.strokeRect(plotX + 0.5, cy + 0.5, plotW - 1, cellH - 1);
      }
    }

    // ===== Footer Banner =====
    const footerTop = H - footerH;
    g.strokeStyle = pal.rule;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(padX, footerTop);
    g.lineTo(W - padX, footerTop);
    g.stroke();

    const bannerText = `HaloSight\u2003${ctx.scale}\u2003${ctx.galaxyLabel}\u2003b = ${bStr} kpc`;
    g.fillStyle = pal.ink;
    g.font = `500 11.5px ${MONO_FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(bannerText, padX, footerTop + footerH / 2 + 1);

    const outW = FIGURE_BASE_W * this.resolution;
    const outH = FIGURE_BASE_H * this.resolution;
    const today = new Date().toISOString().slice(0, 10);
    const metaRight = `${this.resolution}× (${outW}×${outH})\u2003${isLight ? 'Journal Light' : 'Observatory Dark'}\u2003${today}`;
    g.fillStyle = pal.inkMuted;
    g.font = `500 10.5px ${MONO_FONT}`;
    g.textAlign = 'right';
    g.fillText(metaRight, W - padX, footerTop + footerH / 2 + 1);

    g.restore();
  }

  private roundRectPath(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    if (w <= 0 || h <= 0) return;
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    g.beginPath();
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }

  private drawPanelFrame(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    stroke: string,
  ): void {
    g.fillStyle = fill;
    g.strokeStyle = stroke;
    g.lineWidth = 1;
    this.roundRectPath(g, x + 0.5, y + 0.5, w - 1, h - 1, 6);
    g.fill();
    g.stroke();
  }

  private drawPanelHeader(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    leftLabel: string,
    rightLabel: string,
    pal: { rule: string; ink: string; inkMuted: string },
  ): void {
    g.strokeStyle = pal.rule;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x + 1, y + h + 0.5);
    g.lineTo(x + w - 1, y + h + 0.5);
    g.stroke();

    g.fillStyle = pal.ink;
    g.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable", system-ui, sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(leftLabel, x + 10, y + h / 2 + 0.5);

    g.fillStyle = pal.inkMuted;
    g.font = '500 10.5px ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';
    g.textAlign = 'right';
    g.fillText(rightLabel, x + w - 10, y + h / 2 + 0.5);
  }

  private drawImageContain(
    g: CanvasRenderingContext2D,
    source: HTMLImageElement | HTMLCanvasElement,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    const sw = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
    const sh = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
    if (!Number.isFinite(sw) || !Number.isFinite(sh) || !Number.isFinite(w) || !Number.isFinite(h) || sw <= 0 || sh <= 0 || w <= 0 || h <= 0) return;
    const ratio = Math.min(w / sw, h / sh);
    const dw = sw * ratio;
    const dh = sh * ratio;
    const dx = x + (w - dw) / 2;
    const dy = y + (h - dh) / 2;
    g.drawImage(source, dx, dy, dw, dh);
  }

  private drawRightCanvasFitted(
    g: CanvasRenderingContext2D,
    source: HTMLCanvasElement,
    x: number,
    y: number,
    w: number,
    h: number,
    slotBg: string,
  ): void {
    g.fillStyle = slotBg;
    g.fillRect(x, y, w, h);

    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    this.drawImageContain(g, source, x, y, w, h);
    g.restore();
  }

  private renderSessionSummary(ctx: ExportContext): void {
    const serialized = safeSerializeSession(ctx);

    const scaleStr =
      typeof serialized.scale === 'string' && serialized.scale.trim()
        ? serialized.scale
        : ctx.scale;

    const haloStr =
      typeof serialized.galaxyLabel === 'string' && serialized.galaxyLabel.trim()
        ? serialized.galaxyLabel
        : typeof serialized.objectName === 'string' && serialized.objectName.trim()
          ? serialized.objectName
          : ctx.galaxyLabel;

    const ray = serialized.ray as
      | { impactB?: unknown; azimuthDeg?: unknown; inclinationDeg?: unknown }
      | undefined;
    let sightlineStr = `b = ${formatKpc(ctx.bKpc)} kpc`;
    if (ray && typeof ray === 'object') {
      const isFiniteAngle = (val: unknown): val is number | string =>
        (typeof val === 'number' || (typeof val === 'string' && val.trim() !== '')) &&
        Number.isFinite(Number(val));
      const parts: string[] = [`b = ${formatKpc(ctx.bKpc)} kpc`];
      if (isFiniteAngle(ray.azimuthDeg)) {
        parts.push(`φ ${Math.round(Number(ray.azimuthDeg))}°`);
      }
      if (isFiniteAngle(ray.inclinationDeg)) {
        parts.push(`i ${Math.round(Number(ray.inclinationDeg))}°`);
      }
      sightlineStr = parts.join(', ');
    }

    const pinnedRaw =
      serialized.pinnedReference ??
      serialized.pinnedSightline ??
      serialized.pinned ??
      serialized.compareReference;
    let pinnedStr = 'None';
    if (typeof pinnedRaw === 'string' && pinnedRaw.trim()) {
      pinnedStr = pinnedRaw.trim();
    } else if (pinnedRaw && typeof pinnedRaw === 'object') {
      const pObj = pinnedRaw as Record<string, unknown>;
      const label = pObj.label ?? pObj.galaxyLabel ?? pObj.name ?? pObj.id;
      pinnedStr = typeof label === 'string' && label.trim() ? label.trim() : 'Active';
    }

    let favCount = 0;
    if (Array.isArray(serialized.favorites)) {
      favCount = serialized.favorites.length;
    } else if (typeof serialized.favoritesCount === 'number' && Number.isFinite(serialized.favoritesCount)) {
      favCount = Math.max(0, Math.floor(serialized.favoritesCount));
    }
    const favoritesStr = `${favCount} ${favCount === 1 ? 'object' : 'objects'}`;

    const themeRaw = typeof serialized.theme === 'string' ? serialized.theme : ctx.theme;
    const themeStr = themeRaw === 'light' ? 'Light' : 'Dark';

    let splitStr = '50% / 50%';
    const splitRaw = Number(serialized.splitRatio);
    if (Number.isFinite(splitRaw) && splitRaw > 0) {
      const pct = splitRaw <= 1 ? Math.round(splitRaw * 100) : Math.round(splitRaw);
      const clamped = Math.max(10, Math.min(90, pct));
      splitStr = `${clamped}% / ${100 - clamped}%`;
    }

    const rows: Array<{ key: string; val: string }> = [
      { key: 'Scale', val: scaleStr },
      { key: 'Halo / Object', val: haloStr },
      { key: 'Sightline', val: sightlineStr },
      { key: 'Pinned Ref', val: pinnedStr },
      { key: 'Favorites', val: favoritesStr },
      { key: 'Theme', val: themeStr },
      { key: 'Split Ratio', val: splitStr },
      { key: 'Schema', val: 'cgs-session v1' },
    ];

    this.sessionSummaryEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const row of rows) {
      const el = document.createElement('div');
      el.className = 'export-summary-row';
      const k = document.createElement('span');
      k.className = 'export-summary-key';
      k.textContent = row.key;
      const v = document.createElement('span');
      v.className = 'export-summary-val mono';
      v.textContent = row.val;
      v.dataset.tooltip = row.val;
      el.append(k, v);
      frag.appendChild(el);
    }
    this.sessionSummaryEl.appendChild(frag);
    this.updateCatalogMeta(ctx);
  }

  private buildReproducibleScripts(ctx: ExportContext): { python: string; cli: string } {
    return buildReproducibleScriptsForContext(ctx);
  }

  private renderScriptPanel(ctx: ExportContext): void {
    const scripts = this.buildReproducibleScripts(ctx);
    this.scriptPyPreEl.textContent = scripts.python;
    this.scriptCliPreEl.textContent = scripts.cli;
  }

  private async copyPythonScript(): Promise<void> {
    if (this.destroyed) return;
    const scripts = this.buildReproducibleScripts(this.opts.getContext());
    const ok = await copyTextToClipboard(scripts.python);
    if (this.destroyed) return;
    this.scriptStatusEl.classList.remove('ok', 'error', 'is-ok', 'is-error');
    if (ok) {
      this.scriptStatusEl.classList.add('ok', 'is-ok');
      this.scriptStatusEl.textContent = 'Copied Python SDK script to clipboard ✓';
    } else {
      this.scriptStatusEl.classList.add('error', 'is-error');
      this.scriptStatusEl.textContent = 'Clipboard unavailable — use Download .py';
    }
  }

  private async copyCliScript(): Promise<void> {
    if (this.destroyed) return;
    const scripts = this.buildReproducibleScripts(this.opts.getContext());
    const ok = await copyTextToClipboard(scripts.cli);
    if (this.destroyed) return;
    this.scriptStatusEl.classList.remove('ok', 'error', 'is-ok', 'is-error');
    if (ok) {
      this.scriptStatusEl.classList.add('ok', 'is-ok');
      this.scriptStatusEl.textContent = 'Copied curl CLI snippet to clipboard ✓';
    } else {
      this.scriptStatusEl.classList.add('error', 'is-error');
      this.scriptStatusEl.textContent = 'Clipboard unavailable';
    }
  }

  private downloadPythonScript(): void {
    const ctx = this.opts.getContext();
    const scripts = this.buildReproducibleScripts(ctx);
    const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
    const filename = `halosight-reproduce-${slug}.py`;
    triggerBlobDownload(new Blob([`${scripts.python}\n`], { type: 'text/x-python;charset=utf-8' }), filename);
    this.scriptStatusEl.classList.remove('error', 'is-error');
    this.scriptStatusEl.classList.add('ok', 'is-ok');
    this.scriptStatusEl.textContent = `Saved ${filename} ✓`;
  }

  private saveSessionJson(): void {
    const ctx = this.opts.getContext();
    try {
      const raw = safeSerializeSession(ctx);
      const payload: Record<string, unknown> = {
        schema: 'cgs-session',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        ...raw,
      };
      const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
      const filename = `halosight-session-${slug}.cgs-session.json`;
      const json = JSON.stringify(payload, null, 2);
      triggerBlobDownload(new Blob([json], { type: 'application/json' }), filename);
      this.setSessionStatus(`Saved ${filename}`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setSessionStatus(`Save failed: ${msg}`, 'error');
    }
  }

  private async handleSessionFileSelected(file: File): Promise<void> {
    if (this.destroyed || !file || typeof file !== 'object') return;
    if (!Number.isFinite(file.size) || file.size < 0) {
      this.setSessionStatus(`Invalid size for session file "${file.name}".`, 'error');
      return;
    }
    if (file.size > MAX_SESSION_FILE_BYTES) {
      this.setSessionStatus(
        `Session file "${file.name}" exceeds maximum allowed size of ${Math.round(MAX_SESSION_FILE_BYTES / (1024 * 1024))} MiB (${file.size} bytes).`,
        'error',
      );
      return;
    }
    this.setExportActivity('session-load', `Reading ${file.name}…`);
    this.setSessionStatus(`Reading ${file.name}…`);
    try {
      let text = '';
      try {
        text = await file.text();
      } catch (err) {
        if (this.destroyed) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.setSessionStatus(`Could not read file: ${msg}`, 'error');
        return;
      }
      if (this.destroyed) return;
      const textBytes = new TextEncoder().encode(text).byteLength;
      if (textBytes > MAX_SESSION_FILE_BYTES) {
        this.setSessionStatus(
          `Session file "${file.name}" exceeds maximum allowed size of ${Math.round(MAX_SESSION_FILE_BYTES / (1024 * 1024))} MiB (${textBytes} bytes).`,
          'error',
        );
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        this.setSessionStatus(`Invalid JSON in "${file.name}".`, 'error');
        return;
      }

      const validated = validateSessionPayload(parsed);
      if (!validated.ok) {
        this.setSessionStatus(validated.error, 'error');
        return;
      }

      try {
        await this.opts.onImportSession(validated.data);
        if (this.destroyed) return;
        uisfx.play('select');
        const nextCtx = this.opts.getContext();
        this.updateHeaderSubtitle(nextCtx);
        this.renderSessionSummary(nextCtx);
        this.setSessionStatus(`Loaded session from ${file.name}`, 'ok');
      } catch (err) {
        if (this.destroyed) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.setSessionStatus(`Failed to apply session: ${msg}`, 'error');
      }
    } finally {
      if (!this.destroyed) {
        this.setExportActivity('session-load', null);
      }
    }
  }
}
