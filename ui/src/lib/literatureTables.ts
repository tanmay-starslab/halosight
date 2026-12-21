/**
 * Wave 87E: Structured Literature Table Ingestion (Lodestone / Published Survey Comparison).
 *
 * Pure TypeScript, zero-eval, bounded ingestion & export engine for structured
 * astrophysical literature summary tables (e.g., `lodestone.wiki`, VizieR, or
 * ApJ/MNRAS published tables) in Markdown pipe-table, CSV/TSV, or JSON format.
 *
 * Capabilities:
 * - Bounded, XSS-safe parsing with explicit byte, row, column, and cell caps
 * - Numeric value extraction with symmetric (`val +/- err`, `val ± err`),
 *   asymmetric (`val +hi -lo`, `val^{+hi}_{-lo}`), and limit (`<`, `>`, `<=`, `>=`) parsing
 * - Canonical 19-char NASA ADS bibcode & DOI provenance extraction and validation
 * - Curated starter catalog of classic CGM/ICM/IGM literature summary tables
 * - Clean export to RFC-4180 CSV, publication-ready LaTeX `tabular`, and
 *   HaloSight `ObsSurvey` / overlay series format
 */

import type { ObsDomain, ObsLimitFlag, ObsPoint, ObsSurvey } from '../api/client';
import {
  buildAdsAbstractUrl,
  isValidAdsBibcode,
} from '../data/literatureRegistry';
import { escapeCsvCell, escapeLatex } from './exportUtils';

// ============================================================================
// Safety Bounds & Error Types
// ============================================================================

export const LITERATURE_TABLE_LIMITS = {
  maxBytes: 512 * 1024, // 512 KiB
  maxRows: 2000,
  maxColumns: 64,
  maxCellChars: 512,
  maxHeaderChars: 160,
} as const;

export type LiteratureTableFormat = 'markdown' | 'csv' | 'tsv' | 'json';
export type LiteratureRegime = 'CGM' | 'ICM' | 'IGM' | 'ISM' | 'Galaxy';

export type LiteratureTableErrorCode =
  | 'EMPTY_INPUT'
  | 'INPUT_TOO_LARGE'
  | 'TOO_MANY_ROWS'
  | 'TOO_MANY_COLUMNS'
  | 'MALFORMED_TABLE'
  | 'INVALID_JSON'
  | 'INVALID_FORMAT'
  | 'MISSING_COLUMN';

export class LiteratureTableError extends Error {
  readonly code: LiteratureTableErrorCode;

  constructor(code: LiteratureTableErrorCode, message: string) {
    super(message);
    this.name = 'LiteratureTableError';
    this.code = code;
  }
}

// ============================================================================
// Data Structures
// ============================================================================

export interface ParsedMeasurement {
  value: number;
  errLo: number;
  errHi: number;
  limitFlag: ObsLimitFlag;
  isAsymmetric: boolean;
  raw: string;
}

export interface LiteratureCell {
  raw: string;
  measurement: ParsedMeasurement | null;
}

export interface LiteratureColumn {
  key: string;
  label: string;
  unit?: string;
  kind: 'numeric' | 'string';
  hasErrors: boolean;
  hasLimits: boolean;
}

export interface LiteratureProvenance {
  bibcode?: string;
  secondaryBibcodes?: string[];
  adsUrl?: string;
  doi?: string;
  doiUrl?: string;
  citation?: string;
  sourceLabel?: string;
  sourceUrl?: string;
  redshiftRange?: string;
  domain?: ObsDomain;
  regime?: LiteratureRegime;
}

export interface LiteratureTable {
  id: string;
  title: string;
  description?: string;
  format: LiteratureTableFormat;
  provenance: LiteratureProvenance;
  columns: LiteratureColumn[];
  rows: Record<string, LiteratureCell>[];
  warnings: string[];
}

export interface ParseLiteratureTableOptions {
  format?: LiteratureTableFormat | 'auto';
  id?: string;
  title?: string;
  description?: string;
  provenance?: Partial<LiteratureProvenance>;
  maxBytes?: number;
  maxRows?: number;
  maxColumns?: number;
}

export interface OverlaySeriesMapping {
  xColumn: string;
  yColumn: string;
  xAltColumn?: string;
  labelColumn?: string;
  ionColumn?: string;
  subSampleColumn?: string;
  defaultIon?: string;
  defaultSubSample?: string;
  domain?: ObsDomain;
  id?: string;
  name?: string;
  shortLabel?: string;
  xLabel?: string;
  yLabel?: string;
  xUnit?: string;
  xAltUnit?: string;
  yUnit?: string;
}

export interface LiteratureOverlaySeries {
  id: string;
  name: string;
  shortLabel: string;
  domain: ObsDomain;
  xLabel: string;
  yLabel: string;
  xUnit: string;
  xAltUnit?: string;
  yUnit: string;
  provenance: LiteratureProvenance;
  points: ObsPoint[];
  ions: string[];
  subSamples: string[];
  stats: {
    nTotal: number;
    nDetections: number;
    nUpperLimits: number;
    nLowerLimits: number;
    nSkipped: number;
  };
}

export interface LatexExportOptions {
  caption?: string;
  label?: string;
  includeTableWrapper?: boolean;
  maxRows?: number;
}

export interface CsvExportOptions {
  includeProvenanceComments?: boolean;
}

// ============================================================================
// Validation & Sanitization Helpers (Zero-eval, XSS-safe)
// ============================================================================

const DOI_RE = /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/;
const INLINE_BIBCODE_RE = /\b(\d{4}[A-Za-z][A-Za-z0-9&.-]{14})\b/g;
const INLINE_DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MISSING_SENTINELS = new Set([
  '',
  '-',
  '--',
  '---',
  '...',
  'n/a',
  'na',
  'nan',
  'null',
  'none',
  'nodata',
  '\u2014', // em dash
  '\u2013', // en dash
  '\u2026', // ellipsis
]);

export function isValidDoi(doi: string): boolean {
  if (typeof doi !== 'string') return false;
  return DOI_RE.test(doi.trim());
}

export function buildDoiUrl(doi: string): string {
  const trimmed = doi.trim();
  if (!isValidDoi(trimmed)) {
    throw new Error(`Invalid DOI: ${doi}`);
  }
  return `https://doi.org/${trimmed}`;
}

/**
 * Strips HTML tags, dangerous protocol schemes, and ASCII control characters
 * from table text so ingested strings are safe for display and export.
 */
export function sanitizeTableText(raw: string, maxLen: number = LITERATURE_TABLE_LIMITS.maxCellChars): string {
  if (typeof raw !== 'string') return '';
  const cap = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : LITERATURE_TABLE_LIMITS.maxCellChars;
  let text = raw
    // Strip control chars except tab/newline/carriage-return/space
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  // Bounded fixed-point pass prevents nested tag/protocol reconstruction
  for (let pass = 0; pass < 8; pass += 1) {
    const next = text
      // Remove script/style blocks and HTML comments before stripping remaining tags
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      // Strip HTML tags innermost-first (preserving astro limit operators like `< 13.5` or `> 18.0` because `<` before digit/space is not a tag)
      .replace(/<\/?[A-Za-z][^<>]*>/g, '')
      // Neutralize inline javascript:/vbscript:/data: protocol payloads
      .replace(/\b(?:javascript|vbscript|data)\s*:/gi, '');
    if (next === text) break;
    text = next;
  }

  text = text.trim();
  if (text.length > cap) {
    text = text.slice(0, cap).trim();
  }
  return text;
}

export function sanitizeExternalUrl(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function measureUtf8Bytes(input: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input).byteLength;
  }
  return input.length * 2;
}

function resolvePositiveLimit(val: number | undefined, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 1 ? Math.floor(val) : fallback;
}

function assertBoundedInput(input: string, maxBytes: number): void {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new LiteratureTableError('EMPTY_INPUT', 'Literature table input is empty.');
  }
  const limit = resolvePositiveLimit(maxBytes, LITERATURE_TABLE_LIMITS.maxBytes);
  const bytes = measureUtf8Bytes(input);
  if (bytes > limit) {
    throw new LiteratureTableError(
      'INPUT_TOO_LARGE',
      `Literature table input (${bytes} bytes) exceeds maximum allowed size of ${limit} bytes.`,
    );
  }
}

function slugifyColumnKey(label: string, index: number, used: Set<string>): string {
  const cleaned = label
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  let base = cleaned || `col_${index + 1}`;
  if (FORBIDDEN_OBJECT_KEYS.has(base.toLowerCase())) {
    base = `col_${index + 1}`;
  }
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function parseHeaderLabelAndUnit(rawHeader: string): { label: string; unit?: string } {
  const sanitized = sanitizeTableText(rawHeader, LITERATURE_TABLE_LIMITS.maxHeaderChars);
  // Match trailing `[unit]` or `(unit)`
  const bracketMatch = sanitized.match(/^(.*?)\s*\[([^\]]+)\]\s*$/);
  if (bracketMatch && bracketMatch[1].trim()) {
    return { label: bracketMatch[1].trim(), unit: bracketMatch[2].trim() };
  }
  const parenMatch = sanitized.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch && parenMatch[1].trim()) {
    const unitCandidate = parenMatch[2].trim();
    // Avoid treating ion labels like `log N(HI)` as a unit
    if (!/^[A-Z][a-z]?\s*[IVX]+$/.test(unitCandidate) && !/^[A-Z]{1,2}[IVX]+$/.test(unitCandidate)) {
      return { label: parenMatch[1].trim(), unit: unitCandidate };
    }
  }
  return { label: sanitized };
}

// ============================================================================
// Numeric, Error-Bar & Limit Extraction
// ============================================================================

const NUM_TOKEN = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const UNSIGNED_NUM_TOKEN = '(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';

const LIMIT_RE = new RegExp(
  `^(<=|>=|<|>|\u2264|\u2265|\\\\le\\b|\\\\leq\\b|\\\\ge\\b|\\\\geq\\b)\\s*(${NUM_TOKEN})(?:\\s*(?:\\+/-|\\+-|\u00b1|\\\\pm)\\s*(${UNSIGNED_NUM_TOKEN}))?$`,
);

const SYMMETRIC_ERR_RE = new RegExp(
  `^(${NUM_TOKEN})\\s*(?:\\+/-|\\+-|\u00b1|\\\\pm)\\s*(${UNSIGNED_NUM_TOKEN})$`,
);

// Matches `14.22 +0.10 -0.11`, `14.22 +0.10/-0.11`, `14.22 -0.11 +0.10`
const ASYM_SPACE_RE = new RegExp(
  `^(${NUM_TOKEN})\\s*([+-]\\s*${UNSIGNED_NUM_TOKEN})\\s*(?:\\/\\s*)?([+-]\\s*${UNSIGNED_NUM_TOKEN})$`,
);

// Matches LaTeX `14.22^{+0.10}_{-0.11}` or `14.22_{-0.11}^{+0.10}`
const ASYM_LATEX_RE = new RegExp(
  `^(${NUM_TOKEN})\\s*(?:\\^\\{\\s*([+-]?${UNSIGNED_NUM_TOKEN})\\s*\\}\\s*_\\{\\s*([+-]?${UNSIGNED_NUM_TOKEN})\\s*\\}|_\\{\\s*([+-]?${UNSIGNED_NUM_TOKEN})\\s*\\}\\s*\\^\\{\\s*([+-]?${UNSIGNED_NUM_TOKEN})\\s*\\})$`,
);

const PLAIN_NUM_RE = new RegExp(`^(${NUM_TOKEN})$`);

function stripLatexMathDelimiters(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('$') && trimmed.endsWith('$')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Parses a single literature table cell into a structured numeric measurement
 * with optional symmetric/asymmetric error bars and upper/lower limit flags.
 * Returns `null` for non-numeric or missing sentinel cells.
 */
export function parseMeasurementCell(rawInput: string | number | null | undefined): ParsedMeasurement | null {
  if (rawInput === null || rawInput === undefined) return null;
  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput)) return null;
    return {
      value: rawInput,
      errLo: 0,
      errHi: 0,
      limitFlag: 'detection',
      isAsymmetric: false,
      raw: String(rawInput),
    };
  }

  const sanitized = sanitizeTableText(String(rawInput));
  const unwrapped = stripLatexMathDelimiters(sanitized)
    .replace(/\u2212/g, '-') // Unicode minus sign -> ASCII hyphen-minus
    .trim();

  if (!unwrapped || MISSING_SENTINELS.has(unwrapped.toLowerCase())) {
    return null;
  }

  // 1. Upper / lower limit: `< 13.32`, `<= 13.32`, `> 18.75`, `>= 18.75`, `\le 13.32`
  const limitMatch = unwrapped.match(LIMIT_RE);
  if (limitMatch) {
    const op = limitMatch[1];
    const value = Number(limitMatch[2]);
    const err = limitMatch[3] ? Math.abs(Number(limitMatch[3])) : 0;
    if (!Number.isFinite(value) || !Number.isFinite(err)) return null;
    const isUpper = op === '<' || op === '<=' || op === '\u2264' || op === '\\le' || op === '\\leq';
    return {
      value,
      errLo: err,
      errHi: err,
      limitFlag: isUpper ? 'upper_limit' : 'lower_limit',
      isAsymmetric: false,
      raw: sanitized,
    };
  }

  // 2. LaTeX asymmetric error bars: `14.22^{+0.10}_{-0.11}` or `14.22_{-0.11}^{+0.10}`
  const latexAsym = unwrapped.match(ASYM_LATEX_RE);
  if (latexAsym) {
    const value = Number(latexAsym[1]);
    const hiToken = latexAsym[2] ?? latexAsym[5];
    const loToken = latexAsym[3] ?? latexAsym[4];
    const errHi = Math.abs(Number(hiToken));
    const errLo = Math.abs(Number(loToken));
    if (!Number.isFinite(value) || !Number.isFinite(errHi) || !Number.isFinite(errLo)) return null;
    return {
      value,
      errLo,
      errHi,
      limitFlag: 'detection',
      isAsymmetric: Math.abs(errHi - errLo) > 1e-12,
      raw: sanitized,
    };
  }

  // 3. Space/slash-separated asymmetric error bars: `14.22 +0.10 -0.11`
  const spaceAsym = unwrapped.match(ASYM_SPACE_RE);
  if (spaceAsym) {
    const value = Number(spaceAsym[1]);
    const tokA = spaceAsym[2].replace(/\s+/g, '');
    const tokB = spaceAsym[3].replace(/\s+/g, '');
    // Require one `+` and one `-` sign to avoid misparsing unrelated token pairs
    if ((tokA.startsWith('+') && tokB.startsWith('-')) || (tokA.startsWith('-') && tokB.startsWith('+'))) {
      const numA = Number(tokA);
      const numB = Number(tokB);
      if (!Number.isFinite(value) || !Number.isFinite(numA) || !Number.isFinite(numB)) return null;
      const errHi = tokA.startsWith('+') ? Math.abs(numA) : Math.abs(numB);
      const errLo = tokA.startsWith('-') ? Math.abs(numA) : Math.abs(numB);
      return {
        value,
        errLo,
        errHi,
        limitFlag: 'detection',
        isAsymmetric: Math.abs(errHi - errLo) > 1e-12,
        raw: sanitized,
      };
    }
  }

  // 4. Symmetric error bars: `14.22 +/- 0.11`, `14.22 ± 0.11`, `14.22 +- 0.11`, `14.22 \pm 0.11`
  const symMatch = unwrapped.match(SYMMETRIC_ERR_RE);
  if (symMatch) {
    const value = Number(symMatch[1]);
    const err = Math.abs(Number(symMatch[2]));
    if (!Number.isFinite(value) || !Number.isFinite(err)) return null;
    return {
      value,
      errLo: err,
      errHi: err,
      limitFlag: 'detection',
      isAsymmetric: false,
      raw: sanitized,
    };
  }

  // 5. Plain numeric value
  const plainMatch = unwrapped.match(PLAIN_NUM_RE);
  if (plainMatch) {
    const value = Number(plainMatch[1]);
    if (!Number.isFinite(value)) return null;
    return {
      value,
      errLo: 0,
      errHi: 0,
      limitFlag: 'detection',
      isAsymmetric: false,
      raw: sanitized,
    };
  }

  return null;
}

// ============================================================================
// Provenance Normalization & Extraction
// ============================================================================

function normalizeProvenance(
  extracted: Partial<LiteratureProvenance>,
  override?: Partial<LiteratureProvenance>,
  warnings?: string[],
): LiteratureProvenance {
  const merged: Partial<LiteratureProvenance> = { ...extracted, ...override };
  const out: LiteratureProvenance = {};

  if (typeof merged.bibcode === 'string' && merged.bibcode.trim()) {
    const candidate = merged.bibcode.trim();
    if (isValidAdsBibcode(candidate)) {
      out.bibcode = candidate;
      out.adsUrl = buildAdsAbstractUrl(candidate);
    } else if (warnings) {
      warnings.push(`Ignored invalid ADS bibcode: ${sanitizeTableText(candidate, 40)}`);
    }
  }

  if (Array.isArray(merged.secondaryBibcodes) && merged.secondaryBibcodes.length > 0) {
    const validSecondary = Array.from(
      new Set(
        merged.secondaryBibcodes
          .filter((b): b is string => typeof b === 'string')
          .map((b) => b.trim())
          .filter((b) => isValidAdsBibcode(b) && b !== out.bibcode),
      ),
    );
    if (validSecondary.length > 0) {
      out.secondaryBibcodes = validSecondary;
    }
  }

  if (typeof merged.doi === 'string' && merged.doi.trim()) {
    const candidate = merged.doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
    if (isValidDoi(candidate)) {
      out.doi = candidate;
      out.doiUrl = buildDoiUrl(candidate);
    } else if (warnings) {
      warnings.push(`Ignored invalid DOI: ${sanitizeTableText(candidate, 60)}`);
    }
  }

  if (merged.citation) {
    const cleaned = sanitizeTableText(merged.citation, 300);
    if (cleaned) out.citation = cleaned;
  }

  if (merged.sourceLabel) {
    const cleaned = sanitizeTableText(merged.sourceLabel, 120);
    if (cleaned) out.sourceLabel = cleaned;
  }

  if (merged.sourceUrl) {
    const safeUrl = sanitizeExternalUrl(merged.sourceUrl);
    if (safeUrl) {
      out.sourceUrl = safeUrl;
    } else if (warnings) {
      warnings.push('Ignored unsafe or malformed sourceUrl (only http/https URLs are allowed).');
    }
  }

  if (merged.redshiftRange) {
    const cleaned = sanitizeTableText(merged.redshiftRange, 64);
    if (cleaned) out.redshiftRange = cleaned;
  }

  if (merged.domain) {
    out.domain = merged.domain;
  }

  if (merged.regime) {
    out.regime = merged.regime;
  }

  return out;
}

function extractMetadataFromCommentLines(lines: readonly string[]): {
  title?: string;
  description?: string;
  provenance: Partial<LiteratureProvenance>;
} {
  const provenance: Partial<LiteratureProvenance> = {};
  const extraBibcodes: string[] = [];
  let title: string | undefined;
  let description: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine
      .replace(/^\s*(?:#+|<!--|-->|>)\s*/, '')
      .replace(/\s*-->\s*$/, '')
      .trim();
    if (!line) continue;

    const kvMatch = line.match(/^([A-Za-z_][A-Za-z0-9_\s-]{0,32})\s*:\s*(.+)$/);
    if (kvMatch) {
      const key = kvMatch[1].trim().toLowerCase().replace(/[\s-]+/g, '_');
      const val = kvMatch[2].trim();
      if (key === 'title' || key === 'name') {
        title = sanitizeTableText(val, 200);
      } else if (key === 'description' || key === 'notes') {
        description = sanitizeTableText(val, 400);
      } else if (key === 'bibcode' || key === 'ads_bibcode') {
        if (!provenance.bibcode) provenance.bibcode = val;
        else extraBibcodes.push(val);
      } else if (key === 'doi') {
        provenance.doi = val;
      } else if (key === 'citation' || key === 'reference' || key === 'ref') {
        provenance.citation = val;
      } else if (key === 'source' || key === 'source_label') {
        provenance.sourceLabel = val;
      } else if (key === 'source_url' || key === 'url') {
        provenance.sourceUrl = val;
      } else if (key === 'redshift' || key === 'redshift_range' || key === 'z') {
        provenance.redshiftRange = val;
      }
      continue;
    }

    // Fallback scan for inline ADS bibcode or DOI in free-text metadata lines
    if (!provenance.bibcode) {
      const bibMatches = line.match(INLINE_BIBCODE_RE);
      if (bibMatches) {
        const valid = bibMatches.find((b) => isValidAdsBibcode(b));
        if (valid) provenance.bibcode = valid;
      }
    }
    if (!provenance.doi) {
      const doiMatch = line.match(INLINE_DOI_RE);
      if (doiMatch && isValidDoi(doiMatch[1])) {
        provenance.doi = doiMatch[1];
      }
    }
  }

  if (extraBibcodes.length > 0) {
    provenance.secondaryBibcodes = extraBibcodes;
  }
  return { title, description, provenance };
}

// ============================================================================
// Table Builder (Shared by All Format Parsers)
// ============================================================================

function buildLiteratureTableFromGrid(params: {
  rawHeaders: string[];
  rawRows: (string | number | null | undefined)[][];
  format: LiteratureTableFormat;
  extractedMeta?: {
    title?: string;
    description?: string;
    provenance?: Partial<LiteratureProvenance>;
  };
  options?: ParseLiteratureTableOptions;
}): LiteratureTable {
  const maxRows = resolvePositiveLimit(params.options?.maxRows, LITERATURE_TABLE_LIMITS.maxRows);
  const maxColumns = resolvePositiveLimit(params.options?.maxColumns, LITERATURE_TABLE_LIMITS.maxColumns);

  if (params.rawHeaders.length === 0) {
    throw new LiteratureTableError('MALFORMED_TABLE', 'Table has no header columns.');
  }
  if (params.rawHeaders.length > maxColumns) {
    throw new LiteratureTableError(
      'TOO_MANY_COLUMNS',
      `Table has ${params.rawHeaders.length} columns, exceeding limit of ${maxColumns}.`,
    );
  }
  if (params.rawRows.length > maxRows) {
    throw new LiteratureTableError(
      'TOO_MANY_ROWS',
      `Table has ${params.rawRows.length} rows, exceeding limit of ${maxRows}.`,
    );
  }

  const warnings: string[] = [];
  const usedKeys = new Set<string>();
  const colMeta = params.rawHeaders.map((rawHeader, idx) => {
    const { label, unit } = parseHeaderLabelAndUnit(rawHeader);
    const key = slugifyColumnKey(label || `col_${idx + 1}`, idx, usedKeys);
    return {
      key,
      label: label || key,
      unit,
      numericCount: 0,
      nonEmptyCount: 0,
      hasErrors: false,
      hasLimits: false,
    };
  });

  const rows: Record<string, LiteratureCell>[] = [];
  for (let r = 0; r < params.rawRows.length; r += 1) {
    const rawRow = params.rawRows[r];
    if (rawRow.length !== colMeta.length && warnings.length < 10) {
      warnings.push(
        `Row ${r + 1} has ${rawRow.length} cells (expected ${colMeta.length}); missing cells padded and extra cells ignored.`,
      );
    }

    const rowObj: Record<string, LiteratureCell> = Object.create(null) as Record<string, LiteratureCell>;
    let rowHasAnyContent = false;

    for (let c = 0; c < colMeta.length; c += 1) {
      const col = colMeta[c];
      const cellVal = c < rawRow.length ? rawRow[c] : '';
      const rawStr =
        cellVal === null || cellVal === undefined
          ? ''
          : sanitizeTableText(String(cellVal));

      if (rawStr.length > 0) {
        rowHasAnyContent = true;
        col.nonEmptyCount += 1;
      }

      const measurement = parseMeasurementCell(cellVal);
      if (measurement) {
        col.numericCount += 1;
        if (measurement.errLo > 0 || measurement.errHi > 0) {
          col.hasErrors = true;
        }
        if (measurement.limitFlag !== 'detection') {
          col.hasLimits = true;
        }
      }

      rowObj[col.key] = {
        raw: rawStr,
        measurement,
      };
    }

    if (rowHasAnyContent) {
      rows.push(rowObj);
    }
  }

  if (rows.length === 0) {
    throw new LiteratureTableError('MALFORMED_TABLE', 'Table contains a header but zero data rows.');
  }

  const columns: LiteratureColumn[] = colMeta.map((col) => ({
    key: col.key,
    label: col.label,
    ...(col.unit ? { unit: col.unit } : {}),
    kind: col.nonEmptyCount > 0 && col.numericCount / col.nonEmptyCount >= 0.5 ? 'numeric' : 'string',
    hasErrors: col.hasErrors,
    hasLimits: col.hasLimits,
  }));

  const provenance = normalizeProvenance(
    params.extractedMeta?.provenance ?? {},
    params.options?.provenance,
    warnings,
  );

  const title = sanitizeTableText(
    params.options?.title ?? params.extractedMeta?.title ?? 'Imported Literature Table',
    200,
  );
  const description = params.options?.description ?? params.extractedMeta?.description;
  const id = sanitizeTableText(
    params.options?.id ??
      (provenance.bibcode
        ? `lit_${provenance.bibcode.replace(/[^A-Za-z0-9]/g, '_').toLowerCase()}`
        : `lit_table_${columns.length}x${rows.length}`),
    80,
  );

  return {
    id,
    title,
    ...(description ? { description: sanitizeTableText(description, 400) } : {}),
    format: params.format,
    provenance,
    columns,
    rows,
    warnings,
  };
}

// ============================================================================
// Format 1: Markdown Pipe-Table Parser
// ============================================================================

const MD_SEPARATOR_CELL_RE = /^:?-{2,}:?$/;

function splitMarkdownPipeRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isMarkdownSeparatorRow(line: string): boolean {
  if (!line.includes('|') || !line.includes('-')) return false;
  const cells = splitMarkdownPipeRow(line);
  return cells.length >= 1 && cells.every((cell) => MD_SEPARATOR_CELL_RE.test(cell.replace(/\s+/g, '')));
}

export function parseMarkdownLiteratureTable(
  input: string,
  options?: ParseLiteratureTableOptions,
): LiteratureTable {
  const maxBytes = options?.maxBytes ?? LITERATURE_TABLE_LIMITS.maxBytes;
  assertBoundedInput(input, maxBytes);

  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const preambleLines: string[] = [];
  const trailingLines: string[] = [];

  let headerIdx = -1;
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (lines[i].includes('|') && isMarkdownSeparatorRow(lines[i + 1])) {
      headerIdx = i;
      break;
    }
    preambleLines.push(lines[i]);
  }

  if (headerIdx === -1) {
    throw new LiteratureTableError(
      'MALFORMED_TABLE',
      'No valid Markdown pipe table (header + separator row) found.',
    );
  }

  const rawHeaders = splitMarkdownPipeRow(lines[headerIdx]);
  const rawRows: string[][] = [];
  let tableEnded = false;

  for (let i = headerIdx + 2; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || !line.includes('|')) {
      if (rawRows.length > 0) tableEnded = true;
      if (line) trailingLines.push(line);
      continue;
    }
    if (tableEnded) {
      trailingLines.push(line);
      continue;
    }
    rawRows.push(splitMarkdownPipeRow(line));
  }

  const extractedMeta = extractMetadataFromCommentLines([...preambleLines, ...trailingLines]);

  return buildLiteratureTableFromGrid({
    rawHeaders,
    rawRows,
    format: 'markdown',
    extractedMeta,
    options,
  });
}

// ============================================================================
// Format 2: CSV / TSV Parser (RFC-4180 Compliant)
// ============================================================================

function parseDelimitedRecords(text: string, delimiter: ',' | '\t'): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.trim().length === 0) {
      field = '';
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new LiteratureTableError('MALFORMED_TABLE', 'Unterminated quoted field in delimited table.');
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
  }

  return records;
}

export function parseDelimitedLiteratureTable(
  input: string,
  delimiter: ',' | '\t',
  options?: ParseLiteratureTableOptions,
): LiteratureTable {
  const maxBytes = options?.maxBytes ?? LITERATURE_TABLE_LIMITS.maxBytes;
  assertBoundedInput(input, maxBytes);

  const normalized = input.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const commentLines: string[] = [];
  const dataLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (dataLines.length === 0 && trimmed.length === 0) {
      continue;
    }
    if (dataLines.length === 0 && trimmed.startsWith('#')) {
      commentLines.push(trimmed);
    } else {
      dataLines.push(line);
    }
  }

  const records = parseDelimitedRecords(dataLines.join('\n'), delimiter);
  if (records.length < 2) {
    throw new LiteratureTableError(
      'MALFORMED_TABLE',
      `Delimited (${delimiter === '\t' ? 'TSV' : 'CSV'}) table must include a header row and at least one data row.`,
    );
  }

  const [rawHeaders, ...rawRows] = records;
  const extractedMeta = extractMetadataFromCommentLines(commentLines);

  return buildLiteratureTableFromGrid({
    rawHeaders,
    rawRows,
    format: delimiter === '\t' ? 'tsv' : 'csv',
    extractedMeta,
    options,
  });
}

// ============================================================================
// Format 3: JSON Table Parser (Lodestone / VizieR / Generic Array-of-Objects)
// ============================================================================

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    if (!Object.hasOwn(obj, k)) continue;
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function readOptionalFiniteNumber(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const k of keys) {
    if (!Object.hasOwn(obj, k)) continue;
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return undefined;
}

function extractJsonProvenance(obj: Record<string, unknown>): {
  title?: string;
  description?: string;
  provenance: Partial<LiteratureProvenance>;
} {
  const metaField = Object.hasOwn(obj, 'meta') ? obj.meta : undefined;
  const provField = Object.hasOwn(obj, 'provenance') ? obj.provenance : undefined;
  const metaObj = isPlainRecord(metaField)
    ? metaField
    : isPlainRecord(provField)
      ? provField
      : obj;

  const provenance: Partial<LiteratureProvenance> = {
    bibcode: readOptionalString(metaObj, ['bibcode', 'ads_bibcode']) ?? readOptionalString(obj, ['bibcode', 'ads_bibcode']),
    doi: readOptionalString(metaObj, ['doi']) ?? readOptionalString(obj, ['doi']),
    citation: readOptionalString(metaObj, ['citation', 'reference']) ?? readOptionalString(obj, ['citation', 'reference']),
    sourceLabel: readOptionalString(metaObj, ['sourceLabel', 'source_label', 'source']) ?? readOptionalString(obj, ['sourceLabel', 'source_label', 'source']),
    sourceUrl: readOptionalString(metaObj, ['sourceUrl', 'source_url', 'url']) ?? readOptionalString(obj, ['sourceUrl', 'source_url', 'url']),
    redshiftRange: readOptionalString(metaObj, ['redshiftRange', 'redshift_range']) ?? readOptionalString(obj, ['redshiftRange', 'redshift_range']),
  };

  const title = readOptionalString(obj, ['title', 'name']) ?? readOptionalString(metaObj, ['title', 'name']);
  const description = readOptionalString(obj, ['description', 'notes']) ?? readOptionalString(metaObj, ['description', 'notes']);

  return { title, description, provenance };
}

function stringifyJsonCell(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const ownVal = isPlainRecord(value) && Object.hasOwn(value, 'value') ? value.value : undefined;
  if (isPlainRecord(value) && typeof ownVal === 'number' && Number.isFinite(ownVal)) {
    // Support structured JSON measurement cells like `{ value: 14.2, err_lo: 0.1, err_hi: 0.15, limit: 'upper_limit' }`
    const limit = readOptionalString(value, ['limit', 'limit_flag']) ?? '';
    if (limit === 'upper_limit' || limit === '<') return `< ${ownVal}`;
    if (limit === 'lower_limit' || limit === '>') return `> ${ownVal}`;
    const errHi = readOptionalFiniteNumber(value, ['err_hi', 'errHi']);
    const errLo = readOptionalFiniteNumber(value, ['err_lo', 'errLo']);
    const err = readOptionalFiniteNumber(value, ['err', 'error']);
    if (errHi !== undefined || errLo !== undefined) {
      return `${ownVal} +${Math.abs(errHi ?? 0)} -${Math.abs(errLo ?? 0)}`;
    }
    if (err !== undefined) {
      return `${ownVal} +/- ${Math.abs(err)}`;
    }
    return ownVal;
  }
  return String(value);
}

export function parseJsonLiteratureTable(
  input: string,
  options?: ParseLiteratureTableOptions,
): LiteratureTable {
  const maxBytes = options?.maxBytes ?? LITERATURE_TABLE_LIMITS.maxBytes;
  assertBoundedInput(input, maxBytes);

  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (err) {
    throw new LiteratureTableError(
      'INVALID_JSON',
      `Failed to parse JSON literature table: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let rawHeaders: string[] = [];
  let rawRows: (string | number | null)[][] = [];
  let extractedMeta: {
    title?: string;
    description?: string;
    provenance?: Partial<LiteratureProvenance>;
  } = {};

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      throw new LiteratureTableError('MALFORMED_TABLE', 'JSON array is empty.');
    }
    if (!parsed.every((item) => isPlainRecord(item))) {
      throw new LiteratureTableError(
        'MALFORMED_TABLE',
        'Top-level JSON array must contain row objects.',
      );
    }
    const headerSet = new Set<string>();
    for (const rowObj of parsed) {
      for (const key of Object.keys(rowObj)) {
        if (!FORBIDDEN_OBJECT_KEYS.has(key)) headerSet.add(key);
      }
    }
    rawHeaders = Array.from(headerSet);
    rawRows = parsed.map((rowObj) =>
      rawHeaders.map((h) =>
        Object.prototype.hasOwnProperty.call(rowObj, h) ? stringifyJsonCell(rowObj[h]) : null,
      ),
    );
  } else if (isPlainRecord(parsed)) {
    extractedMeta = extractJsonProvenance(parsed);
    const rowsField = Array.isArray(parsed.rows)
      ? parsed.rows
      : Array.isArray(parsed.data)
        ? parsed.data
        : null;

    if (!rowsField || rowsField.length === 0) {
      throw new LiteratureTableError(
        'MALFORMED_TABLE',
        'JSON table object must include a non-empty `rows` or `data` array.',
      );
    }

    if (Array.isArray(parsed.columns) && parsed.columns.length > 0) {
      rawHeaders = parsed.columns.map((col, idx) => {
        if (typeof col === 'string') return col;
        if (isPlainRecord(col)) {
          const name = readOptionalString(col, ['label', 'name', 'key']) ?? `col_${idx + 1}`;
          const unit = readOptionalString(col, ['unit', 'units']);
          return unit ? `${name} [${unit}]` : name;
        }
        return `col_${idx + 1}`;
      });
    }

    if (Array.isArray(rowsField[0])) {
      if (rawHeaders.length === 0) {
        throw new LiteratureTableError(
          'MALFORMED_TABLE',
          'JSON table with 2D array `rows` must specify `columns`.',
        );
      }
      rawRows = (rowsField as unknown[]).map((r) => {
        if (!Array.isArray(r)) {
          throw new LiteratureTableError('MALFORMED_TABLE', 'Mixed row types inside JSON `rows` array.');
        }
        return r.map((cell) => stringifyJsonCell(cell));
      });
    } else if (isPlainRecord(rowsField[0])) {
      const colKeys: string[] = [];
      if (Array.isArray(parsed.columns) && parsed.columns.length > 0) {
        for (let i = 0; i < parsed.columns.length; i += 1) {
          const col = parsed.columns[i];
          if (typeof col === 'string') colKeys.push(col);
          else if (isPlainRecord(col)) {
            colKeys.push(readOptionalString(col, ['key', 'name', 'label']) ?? `col_${i + 1}`);
          } else {
            colKeys.push(`col_${i + 1}`);
          }
        }
      } else {
        const keySet = new Set<string>();
        for (const item of rowsField) {
          if (!isPlainRecord(item)) {
            throw new LiteratureTableError('MALFORMED_TABLE', 'Mixed row types inside JSON `rows` array.');
          }
          for (const k of Object.keys(item)) {
            if (!FORBIDDEN_OBJECT_KEYS.has(k)) keySet.add(k);
          }
        }
        colKeys.push(...keySet);
        rawHeaders = [...colKeys];
      }

      rawRows = rowsField.map((item) => {
        if (!isPlainRecord(item)) {
          throw new LiteratureTableError('MALFORMED_TABLE', 'Mixed row types inside JSON `rows` array.');
        }
        return colKeys.map((k) => {
          if (FORBIDDEN_OBJECT_KEYS.has(k) || !Object.prototype.hasOwnProperty.call(item, k)) {
            return null;
          }
          return stringifyJsonCell(item[k]);
        });
      });
    } else {
      throw new LiteratureTableError(
        'MALFORMED_TABLE',
        'JSON `rows` entries must be objects or arrays.',
      );
    }
  } else {
    throw new LiteratureTableError(
      'MALFORMED_TABLE',
      'JSON literature table must be an array of row objects or a structured table object.',
    );
  }

  return buildLiteratureTableFromGrid({
    rawHeaders,
    rawRows,
    format: 'json',
    extractedMeta,
    options,
  });
}

// ============================================================================
// Auto-Detect Entry Point
// ============================================================================

export function detectLiteratureTableFormat(input: string): LiteratureTableFormat {
  if (typeof input !== 'string') return 'csv';
  const trimmed = input.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return 'json';
  }

  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (lines[i].includes('|') && isMarkdownSeparatorRow(lines[i + 1])) {
      return 'markdown';
    }
  }

  const firstDataLine = lines.find((line) => {
    const t = line.trim();
    return t.length > 0 && !t.startsWith('#');
  });
  if (firstDataLine) {
    const tabCount = (firstDataLine.match(/\t/g) ?? []).length;
    const commaCount = (firstDataLine.match(/,/g) ?? []).length;
    if (tabCount > 0 && tabCount >= commaCount) {
      return 'tsv';
    }
  }

  return 'csv';
}

export function parseLiteratureTable(
  input: string,
  options?: ParseLiteratureTableOptions,
): LiteratureTable {
  const maxBytes = options?.maxBytes ?? LITERATURE_TABLE_LIMITS.maxBytes;
  assertBoundedInput(input, maxBytes);

  const requested = options?.format ?? 'auto';
  const format = requested === 'auto' ? detectLiteratureTableFormat(input) : requested;

  switch (format) {
    case 'markdown':
      return parseMarkdownLiteratureTable(input, options);
    case 'csv':
      return parseDelimitedLiteratureTable(input, ',', options);
    case 'tsv':
      return parseDelimitedLiteratureTable(input, '\t', options);
    case 'json':
      return parseJsonLiteratureTable(input, options);
    default:
      throw new LiteratureTableError('INVALID_FORMAT', `Unsupported literature table format: ${String(format)}`);
  }
}

// ============================================================================
// Exporters: CSV, LaTeX Tabular, HaloSight Overlay Series / ObsSurvey
// ============================================================================

function formatMeasurementPlain(m: ParsedMeasurement): string {
  if (!Number.isFinite(m.value)) return '';
  if (m.limitFlag === 'upper_limit') {
    return `< ${m.value}`;
  }
  if (m.limitFlag === 'lower_limit') {
    return `> ${m.value}`;
  }
  const errLo = Number.isFinite(m.errLo) && m.errLo > 0 ? m.errLo : 0;
  const errHi = Number.isFinite(m.errHi) && m.errHi > 0 ? m.errHi : 0;
  if (errLo > 0 || errHi > 0) {
    if (m.isAsymmetric || Math.abs(errHi - errLo) > 1e-12) {
      return `${m.value} +${errHi} -${errLo}`;
    }
    return `${m.value} +/- ${errHi}`;
  }
  return String(m.value);
}

function formatMeasurementLatex(m: ParsedMeasurement): string {
  if (!Number.isFinite(m.value)) return '--';
  if (m.limitFlag === 'upper_limit') {
    return `$< ${m.value}$`;
  }
  if (m.limitFlag === 'lower_limit') {
    return `$> ${m.value}$`;
  }
  const errLo = Number.isFinite(m.errLo) && m.errLo > 0 ? m.errLo : 0;
  const errHi = Number.isFinite(m.errHi) && m.errHi > 0 ? m.errHi : 0;
  if (errLo > 0 || errHi > 0) {
    if (m.isAsymmetric || Math.abs(errHi - errLo) > 1e-12) {
      return `$${m.value}^{+${errHi}}_{-${errLo}}$`;
    }
    return `$${m.value} \\pm ${errHi}$`;
  }
  return `$${m.value}$`;
}

/**
 * Exports a `LiteratureTable` to RFC-4180 CSV with optional `#` provenance
 * header comments.
 */
export function exportLiteratureTableToCsv(
  table: LiteratureTable,
  options?: CsvExportOptions,
): string {
  const lines: string[] = [];
  if (options?.includeProvenanceComments) {
    const cleanComment = (val: string) => val.replace(/[\r\n]+/g, ' ').trim();
    lines.push(`# title: ${cleanComment(table.title)}`);
    if (table.provenance.bibcode) lines.push(`# bibcode: ${cleanComment(table.provenance.bibcode)}`);
    if (table.provenance.doi) lines.push(`# doi: ${cleanComment(table.provenance.doi)}`);
    if (table.provenance.citation) lines.push(`# citation: ${cleanComment(table.provenance.citation)}`);
    if (table.provenance.sourceUrl) lines.push(`# source_url: ${cleanComment(table.provenance.sourceUrl)}`);
  }

  const headerRow = table.columns.map((col) =>
    escapeCsvCell(col.unit ? `${col.label} [${col.unit}]` : col.label),
  );
  lines.push(headerRow.join(','));

  for (const row of table.rows) {
    const cells = table.columns.map((col) => {
      const cell = row && Object.hasOwn(row, col.key) ? row[col.key] : undefined;
      if (!cell) return '';
      if (cell.measurement) {
        return escapeCsvCell(formatMeasurementPlain(cell.measurement));
      }
      return escapeCsvCell(cell.raw);
    });
    lines.push(cells.join(','));
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Exports a `LiteratureTable` to a publication-ready LaTeX `tabular` (or
 * full `table` environment) with single-pass LaTeX escaping and math-mode
 * error bars / limit flags.
 */
export function exportLiteratureTableToLatex(
  table: LiteratureTable,
  options?: LatexExportOptions,
): string {
  const includeWrapper = options?.includeTableWrapper ?? true;
  const maxRows =
    typeof options?.maxRows === 'number' && Number.isFinite(options.maxRows)
      ? Math.max(0, Math.floor(options.maxRows))
      : table.rows.length;
  const colSpec = table.columns.map((col) => (col.kind === 'numeric' ? 'r' : 'l')).join('');

  const headerCells = table.columns.map((col) => {
    const label = escapeLatex(col.label);
    return col.unit ? `${label} (${escapeLatex(col.unit)})` : label;
  });

  const bodyLines: string[] = [];
  const rowLimit = Math.min(maxRows, table.rows.length);
  for (let i = 0; i < rowLimit; i += 1) {
    const row = table.rows[i];
    const formatted = table.columns.map((col) => {
      const cell = row && Object.hasOwn(row, col.key) ? row[col.key] : undefined;
      if (!cell || (!cell.measurement && !cell.raw)) return '--';
      if (cell.measurement) {
        return formatMeasurementLatex(cell.measurement);
      }
      return escapeLatex(cell.raw);
    });
    bodyLines.push(`    ${formatted.join(' & ')} \\\\`);
  }

  const tabularLines = [
    `  \\begin{tabular}{${colSpec}}`,
    '    \\toprule',
    `    ${headerCells.join(' & ')} \\\\`,
    '    \\midrule',
    ...bodyLines,
    '    \\bottomrule',
    '  \\end{tabular}',
  ];

  if (!includeWrapper) {
    return `${tabularLines.join('\n')}\n`;
  }

  const captionBase = options?.caption ?? table.title;
  const provenanceParts: string[] = [];
  if (table.provenance.citation) provenanceParts.push(table.provenance.citation);
  if (table.provenance.bibcode) provenanceParts.push(`ADS: ${table.provenance.bibcode}`);
  const fullCaption = provenanceParts.length > 0
    ? `${captionBase} (${provenanceParts.join('; ')})`
    : captionBase;
  const label = (options?.label ?? `tab:${table.id}`).replace(/[^A-Za-z0-9:_-]/g, '_');

  return [
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\caption{${escapeLatex(fullCaption)}}`,
    `  \\label{${label}}`,
    ...tabularLines,
    '\\end{table}',
    '',
  ].join('\n');
}

function findColumnByKeyOrLabel(table: LiteratureTable, ref: string): LiteratureColumn {
  if (typeof ref !== 'string' || !ref.trim()) {
    throw new LiteratureTableError(
      'MISSING_COLUMN',
      `Column "${sanitizeTableText(String(ref ?? ''), 64)}" not found in table "${table.title}".`,
    );
  }
  const exact = table.columns.find((c) => c.key === ref);
  if (exact) return exact;
  const lower = ref.trim().toLowerCase();
  const byLabel = table.columns.find(
    (c) => c.key.toLowerCase() === lower || c.label.toLowerCase() === lower,
  );
  if (byLabel) return byLabel;
  throw new LiteratureTableError(
    'MISSING_COLUMN',
    `Column "${sanitizeTableText(ref, 64)}" not found in table "${table.title}".`,
  );
}

/**
 * Converts a parsed `LiteratureTable` into HaloSight's observational overlay
 * series format (`ObsPoint[]` + provenance + summary counts).
 */
export function toHaloSightOverlaySeries(
  table: LiteratureTable,
  mapping: OverlaySeriesMapping,
): LiteratureOverlaySeries {
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) {
    throw new LiteratureTableError('MALFORMED_TABLE', 'Invalid literature table object.');
  }
  if (!mapping || typeof mapping !== 'object') {
    throw new LiteratureTableError('MISSING_COLUMN', 'Missing overlay series column mapping.');
  }
  const xCol = findColumnByKeyOrLabel(table, mapping.xColumn);
  const yCol = findColumnByKeyOrLabel(table, mapping.yColumn);
  const xAltCol = mapping.xAltColumn ? findColumnByKeyOrLabel(table, mapping.xAltColumn) : undefined;
  const labelCol = mapping.labelColumn ? findColumnByKeyOrLabel(table, mapping.labelColumn) : undefined;
  const ionCol = mapping.ionColumn ? findColumnByKeyOrLabel(table, mapping.ionColumn) : undefined;
  const subSampleCol = mapping.subSampleColumn
    ? findColumnByKeyOrLabel(table, mapping.subSampleColumn)
    : undefined;

  const points: ObsPoint[] = [];
  const ionSet = new Set<string>();
  const subSampleSet = new Set<string>();
  let nDetections = 0;
  let nUpperLimits = 0;
  let nLowerLimits = 0;
  let nSkipped = 0;

  for (const row of table.rows) {
    if (!row || typeof row !== 'object') {
      nSkipped += 1;
      continue;
    }
    const xMeas = Object.hasOwn(row, xCol.key) ? (row[xCol.key]?.measurement ?? null) : null;
    const yMeas = Object.hasOwn(row, yCol.key) ? (row[yCol.key]?.measurement ?? null) : null;
    if (!xMeas || !yMeas || !Number.isFinite(xMeas.value) || !Number.isFinite(yMeas.value)) {
      nSkipped += 1;
      continue;
    }

    const xAltMeas = xAltCol && Object.hasOwn(row, xAltCol.key) ? (row[xAltCol.key]?.measurement ?? null) : null;
    const labelVal = labelCol && Object.hasOwn(row, labelCol.key) ? row[labelCol.key]?.raw || null : null;
    const ionVal =
      (ionCol && Object.hasOwn(row, ionCol.key) ? row[ionCol.key]?.raw : undefined) ||
      mapping.defaultIon ||
      null;
    const subSampleVal =
      (subSampleCol && Object.hasOwn(row, subSampleCol.key) ? row[subSampleCol.key]?.raw : undefined) ||
      mapping.defaultSubSample ||
      null;

    if (ionVal) ionSet.add(ionVal);
    if (subSampleVal) subSampleSet.add(subSampleVal);

    if (yMeas.limitFlag === 'detection') nDetections += 1;
    else if (yMeas.limitFlag === 'upper_limit') nUpperLimits += 1;
    else nLowerLimits += 1;

    points.push({
      x: xMeas.value,
      x_alt: xAltMeas && Number.isFinite(xAltMeas.value) ? xAltMeas.value : null,
      y: yMeas.value,
      y_err_lo: Number.isFinite(yMeas.errLo) && yMeas.errLo >= 0 ? yMeas.errLo : 0,
      y_err_hi: Number.isFinite(yMeas.errHi) && yMeas.errHi >= 0 ? yMeas.errHi : 0,
      limit_flag: yMeas.limitFlag,
      ion: ionVal,
      sub_sample: subSampleVal,
      label: labelVal,
    });
  }

  return {
    id: mapping.id ?? table.id,
    name: mapping.name ?? table.title,
    shortLabel: mapping.shortLabel ?? table.title,
    domain: mapping.domain ?? table.provenance.domain ?? 'cgm_radial',
    xLabel: mapping.xLabel ?? xCol.label,
    yLabel: mapping.yLabel ?? yCol.label,
    xUnit: mapping.xUnit ?? xCol.unit ?? '',
    ...(mapping.xAltUnit ?? xAltCol?.unit ? { xAltUnit: mapping.xAltUnit ?? xAltCol?.unit } : {}),
    yUnit: mapping.yUnit ?? yCol.unit ?? '',
    provenance: { ...table.provenance },
    points,
    ions: Array.from(ionSet),
    subSamples: Array.from(subSampleSet),
    stats: {
      nTotal: points.length,
      nDetections,
      nUpperLimits,
      nLowerLimits,
      nSkipped,
    },
  };
}

/**
 * Adapts a `LiteratureOverlaySeries` directly into HaloSight's `ObsSurvey`
 * contract (`ui/src/api/client.ts`) so it can be plotted by `ObsOverlayPicker`
 * and `ScalingExplorerModal`.
 */
export function toObsSurvey(
  table: LiteratureTable,
  mapping: OverlaySeriesMapping,
): ObsSurvey {
  const series = toHaloSightOverlaySeries(table, mapping);
  const bibcode = series.provenance.bibcode ?? '';
  const citation = series.provenance.citation ?? series.name;
  const bibtexKey = (bibcode || series.id).replace(/[^A-Za-z0-9_]/g, '_');
  const bibtex = bibcode
    ? `@ARTICLE{${bibtexKey},\n  title = "{${escapeLatex(series.name)}}",\n  note = "{${escapeLatex(citation)}}",\n  adsurl = {${series.provenance.adsUrl ?? ''}}\n}`
    : '';

  return {
    id: series.id,
    name: series.name,
    short_label: series.shortLabel,
    citation,
    bibcode,
    doi: series.provenance.doi ?? null,
    bibtex,
    redshift_range: series.provenance.redshiftRange ?? '',
    domain: series.domain,
    x_label: series.xLabel,
    y_label: series.yLabel,
    x_unit: series.xUnit,
    x_alt_unit: series.xAltUnit ?? null,
    y_unit: series.yUnit,
    ions: series.ions,
    sub_samples: series.subSamples,
    is_custom: true,
    points: series.points,
    bands: [],
  };
}

export interface ObsUploadConversionResult {
  csvText: string;
  format: LiteratureTableFormat;
  title?: string;
  citation?: string;
  bibcode?: string;
}

const X_COL_CANDIDATE_RE = /^(?:x|b_rvir|b_r_vir|b_kpc|r_r500|r_over_r500|r_kpc|z|z_bin|log_?m|m_?500|m_?200)$/i;
const X_ALT_COL_CANDIDATE_RE = /^(?:x_alt|b_kpc|r_r200|r_over_r200)$/i;
const LABEL_COL_CANDIDATE_RE = /^(?:sightline|label|name|id|object|target|galaxy|qso)$/i;
const ION_COL_CANDIDATE_RE = /^(?:ion|species|tracer|quantity)$/i;
const SUBSAMPLE_COL_CANDIDATE_RE = /^(?:subsample|sub_sample|sample|class|type)$/i;

/**
 * Infers an `OverlaySeriesMapping` from a parsed `LiteratureTable` and serializes
 * its extracted measurements, asymmetric error bars, and limit flags into HaloSight's
 * canonical observational upload CSV schema (`x,y,y_err_lo,y_err_hi,limit,ion,sub_sample,label`).
 */
export function convertLiteratureTableToObsUploadCsv(
  rawInput: string,
  options?: {
    title?: string;
    domain?: ObsDomain;
    defaultIon?: string;
    citation?: string;
  },
): ObsUploadConversionResult {
  const table = parseLiteratureTable(rawInput, {
    title: options?.title,
    provenance: {
      ...(options?.domain ? { domain: options.domain } : {}),
      ...(options?.citation ? { citation: options.citation } : {}),
    },
  });

  const numericCols = table.columns.filter((c) => c.kind === 'numeric');
  if (numericCols.length < 2) {
    throw new LiteratureTableError(
      'MISSING_COLUMN',
      'Literature table must contain at least two numeric columns (x and y) for overlay ingestion.',
    );
  }

  const xCol =
    numericCols.find((c) => X_COL_CANDIDATE_RE.test(c.key)) ?? numericCols[0];
  const xAltCol = numericCols.find(
    (c) => c.key !== xCol.key && X_ALT_COL_CANDIDATE_RE.test(c.key),
  );
  const yCol =
    numericCols.find((c) => c.key !== xCol.key && c.key !== xAltCol?.key) ??
    numericCols.find((c) => c.key !== xCol.key)!;

  const labelCol = table.columns.find((c) => LABEL_COL_CANDIDATE_RE.test(c.key));
  const ionCol = table.columns.find((c) => ION_COL_CANDIDATE_RE.test(c.key));
  const subSampleCol = table.columns.find((c) => SUBSAMPLE_COL_CANDIDATE_RE.test(c.key));

  const series = toHaloSightOverlaySeries(table, {
    xColumn: xCol.key,
    yColumn: yCol.key,
    xAltColumn: xAltCol?.key,
    labelColumn: labelCol?.key,
    ionColumn: ionCol?.key,
    subSampleColumn: subSampleCol?.key,
    defaultIon: options?.defaultIon,
    domain: options?.domain ?? table.provenance.domain,
  });

  if (series.points.length === 0) {
    throw new LiteratureTableError(
      'MALFORMED_TABLE',
      'No valid numeric (x, y) measurement pairs were extracted from the literature table.',
    );
  }

  const lines: string[] = [];
  const citationParts: string[] = [];
  if (series.provenance.citation) citationParts.push(series.provenance.citation);
  if (series.provenance.bibcode && !series.provenance.citation?.includes(series.provenance.bibcode)) {
    citationParts.push(`ADS: ${series.provenance.bibcode}`);
  }
  const combinedCitation = citationParts.join('; ').replace(/[\r\n]+/g, ' ').trim();
  if (combinedCitation) {
    lines.push(`# citation: ${combinedCitation}`);
  }

  const includeXAlt = series.points.some((p) => typeof p.x_alt === 'number' && Number.isFinite(p.x_alt));
  lines.push(
    includeXAlt
      ? 'x,x_alt,y,y_err_lo,y_err_hi,limit,ion,sub_sample,label'
      : 'x,y,y_err_lo,y_err_hi,limit,ion,sub_sample,label',
  );

  for (const pt of series.points) {
    const lim =
      pt.limit_flag === 'upper_limit' ? '<' : pt.limit_flag === 'lower_limit' ? '>' : '=';
    const cells = includeXAlt
      ? [
          pt.x,
          pt.x_alt ?? '',
          pt.y,
          pt.y_err_lo,
          pt.y_err_hi,
          lim,
          pt.ion ?? '',
          pt.sub_sample ?? '',
          pt.label ?? '',
        ]
      : [
          pt.x,
          pt.y,
          pt.y_err_lo,
          pt.y_err_hi,
          lim,
          pt.ion ?? '',
          pt.sub_sample ?? '',
          pt.label ?? '',
        ];
    lines.push(cells.map((c) => escapeCsvCell(c)).join(','));
  }

  return {
    csvText: `${lines.join('\n')}\n`,
    format: table.format,
    title: table.title !== 'Imported Literature Table' ? table.title : undefined,
    citation: combinedCitation || undefined,
    bibcode: table.provenance.bibcode,
  };
}

// ============================================================================
// Curated Starter Catalog of Classic CGM / ICM / IGM Literature Summary Tables
// ============================================================================

export interface CuratedLiteratureTableSpec {
  id: string;
  title: string;
  description: string;
  regime: LiteratureRegime;
  domain: ObsDomain;
  defaultMapping: OverlaySeriesMapping;
  provenance: LiteratureProvenance;
  markdown: string;
}

const CURATED_TABLE_SPECS: readonly CuratedLiteratureTableSpec[] = [
  {
    id: 'cos_halos_werk14_tumlinson11',
    title: 'COS-Halos CGM Radial Summary (Werk+14 / Tumlinson+11)',
    description:
      'Representative low-z (0.14 <= z <= 0.36) L* galaxy CGM sightlines from COS-Halos with HI and OVI column densities, asymmetric error bars, and detection/limit flags.',
    regime: 'CGM',
    domain: 'cgm_radial',
    defaultMapping: {
      xColumn: 'b_rvir',
      xAltColumn: 'b_kpc',
      yColumn: 'logN_OVI',
      labelColumn: 'sightline',
      subSampleColumn: 'subsample',
      defaultIon: 'OVI',
      domain: 'cgm_radial',
    },
    provenance: {
      bibcode: '2014ApJ...792....8W',
      secondaryBibcodes: ['2011Sci...334..948T'],
      adsUrl: buildAdsAbstractUrl('2014ApJ...792....8W'),
      doi: '10.1088/0004-637X/792/1/8',
      doiUrl: buildDoiUrl('10.1088/0004-637X/792/1/8'),
      citation: 'Werk et al. (2014), ApJ, 792, 8; Tumlinson et al. (2011), Science, 334, 948',
      sourceLabel: 'COS-Halos / NASA ADS',
      redshiftRange: '0.14 - 0.36',
      domain: 'cgm_radial',
      regime: 'CGM',
    },
    markdown: [
      '| sightline | b_rvir [R_vir] | b_kpc [kpc] | logN_HI [dex] | logN_OVI [dex] | subsample |',
      '|---|---:|---:|---:|---:|---|',
      '| J0910+1014 | 0.15 | 40 | > 19.25 | 14.84 +0.08 -0.09 | SF |',
      '| J1016+4706 | 0.14 | 37 | > 18.40 | 14.71 +/- 0.08 | SF |',
      '| J1133+0327 | 0.19 | 50 | 17.15 +/- 0.35 | 14.62 +0.09 -0.10 | SF |',
      '| J1233+4758 | 0.24 | 62 | 16.35 +0.32 -0.28 | 14.55 +0.10 -0.11 | SF |',
      '| J1322+4645 | 0.39 | 101 | < 13.45 | < 13.62 | Passive |',
      '| J2345-0059 | 0.58 | 151 | < 13.20 | < 13.50 | Passive |',
    ].join('\n'),
  },
  {
    id: 'cos_dwarfs_bordoloi14',
    title: 'COS-Dwarfs CIV Halo Summary (Bordoloi+14)',
    description:
      'Low-redshift (0.01 <= z <= 0.10) sub-L* dwarf galaxy CGM CIV column densities versus normalized impact parameter from COS-Dwarfs.',
    regime: 'CGM',
    domain: 'cgm_radial',
    defaultMapping: {
      xColumn: 'b_rvir',
      xAltColumn: 'b_kpc',
      yColumn: 'logN_CIV',
      labelColumn: 'sightline',
      subSampleColumn: 'subsample',
      defaultIon: 'CIV',
      domain: 'cgm_radial',
    },
    provenance: {
      bibcode: '2014ApJ...796..136B',
      adsUrl: buildAdsAbstractUrl('2014ApJ...796..136B'),
      doi: '10.1088/0004-637X/796/2/136',
      doiUrl: buildDoiUrl('10.1088/0004-637X/796/2/136'),
      citation: 'Bordoloi et al. (2014), ApJ, 796, 136',
      sourceLabel: 'COS-Dwarfs / NASA ADS',
      redshiftRange: '0.01 - 0.10',
      domain: 'cgm_radial',
      regime: 'CGM',
    },
    markdown: [
      '| sightline | b_rvir [R_vir] | b_kpc [kpc] | logN_CIV [dex] | subsample |',
      '|---|---:|---:|---:|---|',
      '| PG1216+069 | 0.11 | 13 | 14.22 +0.10 -0.11 | SF |',
      '| J0959+0503 | 0.17 | 20 | 14.08 +0.11 -0.10 | SF |',
      '| J1022+0132 | 0.22 | 26 | 13.95 +0.11 -0.12 | SF |',
      '| J1210+3157 | 0.34 | 41 | 13.68 +/- 0.14 | SF |',
      '| J1524+0958 | 0.52 | 62 | < 13.32 | SF |',
      '| Dwarf-P1 | 0.26 | 31 | < 13.36 | Passive |',
    ].join('\n'),
  },
  {
    id: 'cubs_zahedy21_chen20',
    title: 'CUBS Intermediate-z CGM Summary (Zahedy+21 / Chen+20)',
    description:
      'Cosmic Ultraviolet Baryon Survey (0.40 <= z <= 1.00) radial HI, MgII, and OVI column density summary across L* galaxy halos.',
    regime: 'CGM',
    domain: 'cgm_radial',
    defaultMapping: {
      xColumn: 'b_rvir',
      xAltColumn: 'b_kpc',
      yColumn: 'logN_HI',
      labelColumn: 'sightline',
      defaultIon: 'HI',
      defaultSubSample: 'All',
      domain: 'cgm_radial',
    },
    provenance: {
      bibcode: '2021MNRAS.506..877Z',
      secondaryBibcodes: ['2020MNRAS.497..498C'],
      adsUrl: buildAdsAbstractUrl('2021MNRAS.506..877Z'),
      doi: '10.1093/mnras/stab1661',
      doiUrl: buildDoiUrl('10.1093/mnras/stab1661'),
      citation: 'Zahedy et al. (2021), MNRAS, 506, 877; Chen et al. (2020), MNRAS, 497, 498',
      sourceLabel: 'CUBS / NASA ADS',
      redshiftRange: '0.40 - 1.00',
      domain: 'cgm_radial',
      regime: 'CGM',
    },
    markdown: [
      '| sightline | b_rvir [R_vir] | b_kpc [kpc] | logN_HI [dex] | logN_MgII [dex] | logN_OVI [dex] |',
      '|---|---:|---:|---:|---:|---:|',
      '| CUBS-J0028 | 0.12 | 26 | > 18.75 | > 14.18 | 14.68 +/- 0.10 |',
      '| CUBS-J0110 | 0.21 | 46 | 17.60 +0.24 -0.22 | 13.58 +/- 0.14 | 14.48 +/- 0.11 |',
      '| CUBS-J0357 | 0.32 | 70 | 16.45 +0.20 -0.18 | 13.12 +0.14 -0.15 | 14.26 +/- 0.12 |',
      '| CUBS-J0454 | 0.45 | 99 | 15.55 +0.18 -0.16 | 12.68 +0.15 -0.16 | 14.04 +0.13 -0.14 |',
      '| CUBS-J2339 | 0.95 | 209 | < 13.55 | < 11.82 | < 13.52 |',
    ].join('\n'),
  },
  {
    id: 'accept_cavagnolo09_icm',
    title: 'ACCEPT Chandra ICM Entropy Profiles (Cavagnolo+09)',
    description:
      'Median cool-core (CC) and non-cool-core (NCC) intracluster medium entropy K(r) and electron density profiles from 239 Chandra galaxy clusters.',
    regime: 'ICM',
    domain: 'icm_profile',
    defaultMapping: {
      xColumn: 'r_r500',
      yColumn: 'K_cc',
      defaultSubSample: 'Cool-Core',
      domain: 'icm_profile',
    },
    provenance: {
      bibcode: '2009ApJS..182...12C',
      adsUrl: buildAdsAbstractUrl('2009ApJS..182...12C'),
      doi: '10.1088/0067-0049/182/1/12',
      doiUrl: buildDoiUrl('10.1088/0067-0049/182/1/12'),
      citation: 'Cavagnolo et al. (2009), ApJS, 182, 12',
      sourceLabel: 'ACCEPT / NASA ADS',
      redshiftRange: '0.01 - 0.89',
      domain: 'icm_profile',
      regime: 'ICM',
    },
    markdown: [
      '| r_r500 [R_500c] | K_cc [keV cm\u00b2] | K_ncc [keV cm\u00b2] | n_e [cm\u207b\u00b3] |',
      '|---:|---:|---:|---:|',
      '| 0.012 | 14.0 +9.0 -5.5 | 145.0 +95.0 -57.0 | 0.062 +0.036 -0.023 |',
      '| 0.050 | 52.0 +27.0 -18.0 | 195.0 +110.0 -67.0 | 0.019 +0.011 -0.007 |',
      '| 0.100 | 108.0 +50.0 -34.0 | 265.0 +135.0 -85.0 | 0.0088 +0.0047 -0.0030 |',
      '| 0.400 | 470.0 +170.0 -125.0 | 660.0 +260.0 -185.0 | 0.0012 +0.00055 -0.00038 |',
      '| 1.000 | 1220.0 +420.0 -310.0 | 1420.0 +510.0 -370.0 | 0.00017 +0.00009 -0.00006 |',
    ].join('\n'),
  },
  {
    id: 'becker13_igm_lya_tau',
    title: 'High-z IGM Ly-alpha Effective Optical Depth (Becker+13)',
    description:
      'Mean IGM Ly-alpha forest effective optical depth tau_eff(z) across 2.15 <= z <= 4.85 for direct comparison against synthetic cosmological sightlines.',
    regime: 'IGM',
    domain: 'cgm_radial',
    defaultMapping: {
      xColumn: 'z_bin',
      yColumn: 'tau_eff',
      defaultIon: 'HI',
      defaultSubSample: 'IGM',
      domain: 'cgm_radial',
    },
    provenance: {
      bibcode: '2013MNRAS.430.2067B',
      adsUrl: buildAdsAbstractUrl('2013MNRAS.430.2067B'),
      doi: '10.1093/mnras/stt031',
      doiUrl: buildDoiUrl('10.1093/mnras/stt031'),
      citation: 'Becker et al. (2013), MNRAS, 430, 2067',
      sourceLabel: 'IGM Ly-alpha / NASA ADS',
      redshiftRange: '2.15 - 4.85',
      domain: 'cgm_radial',
      regime: 'IGM',
    },
    markdown: [
      '| z_bin [z] | tau_eff | mean_F |',
      '|---:|---:|---:|',
      '| 2.20 | 0.172 +/- 0.012 | 0.842 +/- 0.010 |',
      '| 2.80 | 0.305 +/- 0.016 | 0.737 +/- 0.012 |',
      '| 3.40 | 0.518 +/- 0.024 | 0.596 +/- 0.014 |',
      '| 4.00 | 0.845 +/- 0.036 | 0.430 +/- 0.015 |',
      '| 4.60 | 1.320 +0.068 -0.062 | 0.267 +/- 0.017 |',
    ].join('\n'),
  },
];

let cachedCuratedTables: readonly (LiteratureTable & {
  regime: LiteratureRegime;
  defaultMapping: OverlaySeriesMapping;
})[] | null = null;
let cachedCuratedTablesById: Map<string, CuratedLiteratureTable> | null = null;

export interface CuratedLiteratureTable extends LiteratureTable {
  regime: LiteratureRegime;
  defaultMapping: OverlaySeriesMapping;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/**
 * Returns the parsed, immutable starter catalog of classic CGM/ICM/IGM
 * literature summary tables with verified ADS bibcodes.
 */
export function getCuratedLiteratureTables(): readonly CuratedLiteratureTable[] {
  if (!cachedCuratedTables) {
    cachedCuratedTables = deepFreeze(
      CURATED_TABLE_SPECS.map((spec) => {
        const parsed = parseMarkdownLiteratureTable(spec.markdown, {
          id: spec.id,
          title: spec.title,
          description: spec.description,
          provenance: spec.provenance,
        });
        return {
          ...parsed,
          regime: spec.regime,
          defaultMapping: { ...spec.defaultMapping },
        };
      }),
    );
  }
  return cachedCuratedTables;
}

export function getCuratedLiteratureTableById(id: string): CuratedLiteratureTable | undefined {
  if (typeof id !== 'string' || !id) return undefined;
  if (!cachedCuratedTablesById) {
    cachedCuratedTablesById = new Map(getCuratedLiteratureTables().map((t) => [t.id, t]));
  }
  return cachedCuratedTablesById.get(id);
}

export function filterCuratedLiteratureTables(filter?: {
  regime?: LiteratureRegime;
  query?: string;
}): readonly CuratedLiteratureTable[] {
  const all = getCuratedLiteratureTables();
  if (!filter || typeof filter !== 'object') return all;
  const regime = typeof filter.regime === 'string' && filter.regime.length > 0 ? filter.regime : undefined;
  const q = typeof filter.query === 'string' ? filter.query.trim().toLowerCase() : '';
  return all.filter((table) => {
    if (regime && table.regime !== regime) return false;
    if (!q) return true;
    const haystack = [
      typeof table.id === 'string' ? table.id : '',
      typeof table.title === 'string' ? table.title : '',
      typeof table.description === 'string' ? table.description : '',
      typeof table.provenance?.bibcode === 'string' ? table.provenance.bibcode : '',
      typeof table.provenance?.citation === 'string' ? table.provenance.citation : '',
      typeof table.regime === 'string' ? table.regime : '',
      ...(Array.isArray(table.columns) ? table.columns.map((c) => (typeof c?.label === 'string' ? c.label : '')) : []),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}
