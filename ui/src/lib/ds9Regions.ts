/**
 * SAOImage DS9 v4.1 Region (`.reg`) Parser, Serializer, and Frame Blink Controller.
 *
 * Pure TypeScript module with zero `eval`, bounded line/character limits, and graceful
 * handling of comments, unknown directives, and malformed input.
 */

export type Ds9RegionFrame = 'image' | 'fk5' | 'icrs' | 'physical';

export type Ds9LengthUnit = 'px' | 'arcsec' | 'arcmin' | 'deg';

export interface Ds9RegionAttributes {
  color?: string;
  text?: string;
  lineWidth?: number;
  pointShape?: string;
  exclude?: boolean;
  frame?: Ds9RegionFrame;
}

export type Ds9RegionItem =
  | ({
      shape: 'circle';
      x: number;
      y: number;
      radius: number;
      unit?: Ds9LengthUnit;
    } & Ds9RegionAttributes)
  | ({
      shape: 'ellipse';
      x: number;
      y: number;
      rx: number;
      ry: number;
      angleDeg: number;
      unit?: Ds9LengthUnit;
    } & Ds9RegionAttributes)
  | ({
      shape: 'box';
      x: number;
      y: number;
      width: number;
      height: number;
      angleDeg: number;
      unit?: Ds9LengthUnit;
    } & Ds9RegionAttributes)
  | ({
      shape: 'annulus';
      x: number;
      y: number;
      rInner: number;
      rOuter: number;
      unit?: Ds9LengthUnit;
    } & Ds9RegionAttributes)
  | ({
      shape: 'point';
      x: number;
      y: number;
    } & Ds9RegionAttributes)
  | ({
      shape: 'line';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    } & Ds9RegionAttributes)
  | ({
      shape: 'text';
      x: number;
      y: number;
    } & Ds9RegionAttributes)
  | ({
      shape: 'polygon';
      vertices: Array<[number, number]>;
    } & Ds9RegionAttributes);

export interface Ds9ParseOptions {
  /** Maximum lines to process before safely truncating (default 5000, hard cap 20000). */
  maxLines?: number;
  /** Maximum regions to emit before safely truncating (default 2000, hard cap 10000). */
  maxRegions?: number;
  /** Default coordinate frame if none is declared in the file (default `'image'`). */
  defaultFrame?: Ds9RegionFrame;
}

export interface Ds9RegionFileResult {
  version: string;
  frame: Ds9RegionFrame;
  globalAttributes: Record<string, string>;
  regions: Ds9RegionItem[];
  warnings: string[];
  skippedLines: number;
  truncated: boolean;
}

export interface Ds9SerializeOptions {
  frame?: Ds9RegionFrame;
  color?: string;
  includeGlobal?: boolean;
  precision?: number;
}

export const DEFAULT_MAX_DS9_LINES = 5000;
export const HARD_MAX_DS9_LINES = 20000;
export const DEFAULT_MAX_DS9_REGIONS = 2000;
export const HARD_MAX_DS9_REGIONS = 10000;
export const MAX_DS9_INPUT_CHARS = 1_000_000;

const DS9_HEADER_VERSION_RE = /^#\s*Region file format:\s*DS9(?:\s+version\s+([0-9]+(?:\.[0-9]+)?))?/i;
const SAFE_COLOR_RE = /^[a-zA-Z0-9#_-]{1,32}$/;
const SAFE_POINT_SHAPE_RE = /^[a-zA-Z0-9_-]{1,24}$/;
const SHAPE_CALL_RE = /^([+-])?\s*([a-zA-Z]+)\s*\(([^()]*)\)$/;
const STRICT_FINITE_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const UNSIGNED_DECIMAL_RE = /^\d+(?:\.\d+)?$/;
const FORBIDDEN_META_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FRAME_ALIASES: Record<string, Ds9RegionFrame> = {
  image: 'image',
  physical: 'physical',
  fk5: 'fk5',
  j2000: 'fk5',
  icrs: 'icrs',
};

function parseStrictFiniteNumber(raw: string): number | null {
  const s = raw.trim();
  if (!STRICT_FINITE_NUMBER_RE.test(s)) return null;
  const v = Number(s);
  if (!Number.isFinite(v)) return null;
  return v === 0 ? 0 : v;
}

function isSkyFrame(frame: Ds9RegionFrame): boolean {
  return frame === 'fk5' || frame === 'icrs';
}

function parseRaDeg(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (STRICT_FINITE_NUMBER_RE.test(s)) {
    const deg = Number(s);
    if (!Number.isFinite(deg) || deg < -360 || deg > 360) return null;
    return deg === 0 ? 0 : deg;
  }
  const hasHms = /[hH]/.test(s) || s.includes(':');
  if (!hasHms) return null;
  const cleaned = s.replace(/[hHmMsS]/g, ':').replace(/:+$/, '');
  const parts = cleaned.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !UNSIGNED_DECIMAL_RE.test(p))) {
    return null;
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [h, m, sec = 0] = nums;
  if (h < 0 || h >= 24 || m < 0 || m >= 60 || sec < 0 || sec >= 60) return null;
  const deg = (h + m / 60 + sec / 3600) * 15;
  return Number.isFinite(deg) ? deg : null;
}

function parseDecDeg(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (STRICT_FINITE_NUMBER_RE.test(s)) {
    const deg = Number(s);
    if (!Number.isFinite(deg) || deg < -90 || deg > 90) return null;
    return deg === 0 ? 0 : deg;
  }
  const sign = s.startsWith('-') ? -1 : 1;
  const unsigned = s.replace(/^[+-]/, '');
  const hasDms = /[dD'"]/.test(unsigned) || unsigned.includes(':');
  if (!hasDms) return null;
  const cleaned = unsigned.replace(/[dDmMsS'"]/g, ':').replace(/:+$/, '');
  const parts = cleaned.split(':').map((p) => p.trim());
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !UNSIGNED_DECIMAL_RE.test(p))) {
    return null;
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [d, m, sec = 0] = nums;
  if (d < 0 || m < 0 || m >= 60 || sec < 0 || sec >= 60) return null;
  const val = sign * (d + m / 60 + sec / 3600);
  if (!Number.isFinite(val) || val < -90 || val > 90) return null;
  return val === 0 ? 0 : val;
}

function parseCoordPair(
  xRaw: string,
  yRaw: string,
  frame: Ds9RegionFrame,
): [number, number] | null {
  if (isSkyFrame(frame)) {
    const ra = parseRaDeg(xRaw);
    const dec = parseDecDeg(yRaw);
    return ra !== null && dec !== null ? [ra, dec] : null;
  }
  const x = parseStrictFiniteNumber(xRaw);
  const y = parseStrictFiniteNumber(yRaw);
  return x !== null && y !== null ? [x, y] : null;
}

function parseLengthToken(
  raw: string,
  frame: Ds9RegionFrame,
): { value: number; unit: Ds9LengthUnit } | null {
  const s = raw.trim();
  if (!s) return null;
  if (s.endsWith('"')) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    return v !== null ? { value: v, unit: 'arcsec' } : null;
  }
  if (s.endsWith("'")) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    return v !== null ? { value: v, unit: 'arcmin' } : null;
  }
  if (s.endsWith('d') || s.endsWith('D')) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    return v !== null ? { value: v, unit: 'deg' } : null;
  }
  if (s.endsWith('p') || s.endsWith('P') || s.endsWith('i') || s.endsWith('I')) {
    const v = parseStrictFiniteNumber(s.slice(0, -1));
    return v !== null ? { value: v, unit: 'px' } : null;
  }
  const v = parseStrictFiniteNumber(s);
  if (v === null) return null;
  return { value: v, unit: isSkyFrame(frame) ? 'deg' : 'px' };
}

function parseAngleToken(raw: string | undefined): number | null {
  if (raw === undefined) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const s = trimmed.replace(/[dD°]$/, '');
  return parseStrictFiniteNumber(s);
}

function parseKeyValueMeta(meta: string): Record<string, string> {
  const result: Record<string, string> = {};
  let i = 0;
  const len = meta.length;
  while (i < len) {
    while (i < len && /\s/.test(meta[i])) i++;
    if (i >= len) break;
    const keyStart = i;
    while (i < len && /[a-zA-Z0-9_-]/.test(meta[i])) i++;
    const key = meta.slice(keyStart, i).toLowerCase();
    const keyEnd = i;
    while (i < len && /\s/.test(meta[i])) i++;
    if (!key || i >= len || meta[i] !== '=') {
      // Only skip the rest of the current non-key=val token if we didn't already advance over whitespace to a new token
      if (i === keyEnd) {
        while (i < len && !/\s/.test(meta[i])) i++;
      }
      continue;
    }
    i++; // consume '='
    while (i < len && /\s/.test(meta[i])) i++;
    if (i >= len) break;

    let value = '';
    const ch = meta[i];
    if (ch === '{') {
      i++;
      const valStart = i;
      while (i < len && meta[i] !== '}') i++;
      value = meta.slice(valStart, i);
      if (i < len && meta[i] === '}') i++;
    } else if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      const valStart = i;
      while (i < len && meta[i] !== quote) i++;
      value = meta.slice(valStart, i);
      if (i < len && meta[i] === quote) i++;
    } else {
      const valStart = i;
      while (i < len && !/\s/.test(meta[i])) i++;
      value = meta.slice(valStart, i);
    }
    if (!FORBIDDEN_META_KEYS.has(key)) {
      result[key] = value;
    }
  }
  return result;
}

function extractInlineComment(line: string): { body: string; meta: string } {
  let parenDepth = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '(') {
      parenDepth++;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth--;
    } else if (
      ch === '#' &&
      parenDepth === 0 &&
      (i === 0 || /\s/.test(line[i - 1]) || line[i - 1] === ')' || line[i - 1] === ';')
    ) {
      return {
        body: line.slice(0, i).trim(),
        meta: line.slice(i + 1).trim(),
      };
    }
  }
  return { body: line.trim(), meta: '' };
}

function buildAttributes(
  metaMap: Record<string, string>,
  frame: Ds9RegionFrame,
  exclude: boolean,
): Ds9RegionAttributes {
  const attrs: Ds9RegionAttributes = { frame };
  if (metaMap.color && SAFE_COLOR_RE.test(metaMap.color)) {
    attrs.color = metaMap.color;
  }
  if (metaMap.text !== undefined) {
    attrs.text = metaMap.text;
  }
  if (metaMap.width !== undefined) {
    const w = parseStrictFiniteNumber(metaMap.width);
    if (w !== null && w > 0) {
      attrs.lineWidth = w;
    }
  }
  if (metaMap.point && SAFE_POINT_SHAPE_RE.test(metaMap.point)) {
    attrs.pointShape = metaMap.point;
  }
  if (exclude) {
    attrs.exclude = true;
  }
  return attrs;
}

/**
 * Safely parse a SAOImage DS9 v4.1 `.reg` file into structured region items.
 * Never throws on malformed input; bounds line and region counts for safety.
 */
export function parseDs9RegionFile(
  input: string,
  opts: Ds9ParseOptions = {},
): Ds9RegionFileResult {
  const maxLines =
    typeof opts.maxLines === 'number' && Number.isFinite(opts.maxLines)
      ? Math.max(1, Math.min(HARD_MAX_DS9_LINES, Math.floor(opts.maxLines)))
      : DEFAULT_MAX_DS9_LINES;
  const maxRegions =
    typeof opts.maxRegions === 'number' && Number.isFinite(opts.maxRegions)
      ? Math.max(1, Math.min(HARD_MAX_DS9_REGIONS, Math.floor(opts.maxRegions)))
      : DEFAULT_MAX_DS9_REGIONS;

  let version = '4.1';
  const rawDefaultFrame = opts.defaultFrame;
  let frame: Ds9RegionFrame =
    typeof rawDefaultFrame === 'string' &&
    Object.prototype.hasOwnProperty.call(FRAME_ALIASES, rawDefaultFrame)
      ? FRAME_ALIASES[rawDefaultFrame]
      : 'image';
  const globalAttributes: Record<string, string> = {};
  const regions: Ds9RegionItem[] = [];
  const warnings: string[] = [];
  let skippedLines = 0;
  let truncated = false;

  if (typeof input !== 'string' || input.length === 0) {
    return { version, frame, globalAttributes, regions, warnings, skippedLines, truncated };
  }

  let boundedInput = input;
  if (boundedInput.length > MAX_DS9_INPUT_CHARS) {
    boundedInput = boundedInput.slice(0, MAX_DS9_INPUT_CHARS);
    truncated = true;
    warnings.push(`Input exceeded ${MAX_DS9_INPUT_CHARS} characters and was truncated.`);
  }

  const lines = boundedInput.split(/\r?\n/);
  const limit = Math.min(lines.length, maxLines);
  if (lines.length > maxLines) {
    truncated = true;
    warnings.push(`Region file exceeded ${maxLines} lines and was truncated.`);
  }

  for (let lineIdx = 0; lineIdx < limit; lineIdx++) {
    const rawLine = lines[lineIdx].trim();
    if (!rawLine) continue;

    if (rawLine.startsWith('#')) {
      const hdr = rawLine.match(DS9_HEADER_VERSION_RE);
      if (hdr && hdr[1]) {
        version = hdr[1];
      }
      continue;
    }

    const { body, meta } = extractInlineComment(rawLine);
    if (!body) continue;

    const metaMap = meta ? parseKeyValueMeta(meta) : {};
    const statements = body
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);

    for (const stmt of statements) {
      const lower = stmt.toLowerCase();

      if (lower === 'global' || lower.startsWith('global ')) {
        const gAttrs = parseKeyValueMeta(stmt.slice(6).trim());
        Object.assign(globalAttributes, gAttrs);
        continue;
      }

      if (Object.prototype.hasOwnProperty.call(FRAME_ALIASES, lower)) {
        frame = FRAME_ALIASES[lower];
        continue;
      }

      if (regions.length >= maxRegions) {
        truncated = true;
        warnings.push(`Region count exceeded ${maxRegions} and remaining regions were skipped.`);
        return { version, frame, globalAttributes, regions, warnings, skippedLines, truncated };
      }

      const match = stmt.match(SHAPE_CALL_RE);
      if (!match) {
        skippedLines++;
        warnings.push(`Line ${lineIdx + 1}: skipped unrecognized directive "${stmt.slice(0, 64)}"`);
        continue;
      }

      const exclude = match[1] === '-';
      const shape = match[2].toLowerCase();
      const args = match[3].split(',').map((a) => a.trim());
      if (args.some((a) => a.length === 0)) {
        skippedLines++;
        warnings.push(`Line ${lineIdx + 1}: empty argument in DS9 shape "${shape}"`);
        continue;
      }
      const attrs = buildAttributes(metaMap, frame, exclude);

      if (shape === 'circle' && args.length >= 3) {
        const pt = parseCoordPair(args[0], args[1], frame);
        const rad = parseLengthToken(args[2], frame);
        if (!pt || !rad || rad.value <= 0) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid circle arguments`);
          continue;
        }
        regions.push({
          shape: 'circle',
          x: pt[0],
          y: pt[1],
          radius: rad.value,
          unit: rad.unit,
          ...attrs,
        });
      } else if (shape === 'ellipse' && args.length >= 4) {
        const pt = parseCoordPair(args[0], args[1], frame);
        const rx = parseLengthToken(args[2], frame);
        const ry = parseLengthToken(args[3], frame);
        const angle = parseAngleToken(args[4]);
        if (!pt || !rx || !ry || rx.value <= 0 || ry.value <= 0 || angle === null) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid ellipse arguments`);
          continue;
        }
        regions.push({
          shape: 'ellipse',
          x: pt[0],
          y: pt[1],
          rx: rx.value,
          ry: ry.value,
          angleDeg: angle,
          unit: rx.unit,
          ...attrs,
        });
      } else if (shape === 'box' && args.length >= 4) {
        const pt = parseCoordPair(args[0], args[1], frame);
        const w = parseLengthToken(args[2], frame);
        const h = parseLengthToken(args[3], frame);
        const angle = parseAngleToken(args[4]);
        if (!pt || !w || !h || w.value <= 0 || h.value <= 0 || angle === null) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid box arguments`);
          continue;
        }
        regions.push({
          shape: 'box',
          x: pt[0],
          y: pt[1],
          width: w.value,
          height: h.value,
          angleDeg: angle,
          unit: w.unit,
          ...attrs,
        });
      } else if (shape === 'annulus' && args.length >= 4) {
        const pt = parseCoordPair(args[0], args[1], frame);
        const rIn = parseLengthToken(args[2], frame);
        const rOut = parseLengthToken(args[3], frame);
        if (!pt || !rIn || !rOut || rIn.value < 0 || rOut.value <= rIn.value) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid annulus arguments`);
          continue;
        }
        regions.push({
          shape: 'annulus',
          x: pt[0],
          y: pt[1],
          rInner: rIn.value,
          rOuter: rOut.value,
          unit: rIn.unit,
          ...attrs,
        });
      } else if (shape === 'point' && args.length >= 2) {
        const pt = parseCoordPair(args[0], args[1], frame);
        if (!pt) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid point arguments`);
          continue;
        }
        regions.push({
          shape: 'point',
          x: pt[0],
          y: pt[1],
          ...attrs,
        });
      } else if (shape === 'line' && args.length >= 4) {
        const p1 = parseCoordPair(args[0], args[1], frame);
        const p2 = parseCoordPair(args[2], args[3], frame);
        if (!p1 || !p2) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid line arguments`);
          continue;
        }
        regions.push({
          shape: 'line',
          x1: p1[0],
          y1: p1[1],
          x2: p2[0],
          y2: p2[1],
          ...attrs,
        });
      } else if (shape === 'text' && args.length >= 2) {
        const pt = parseCoordPair(args[0], args[1], frame);
        if (!pt) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid text arguments`);
          continue;
        }
        regions.push({
          shape: 'text',
          x: pt[0],
          y: pt[1],
          ...attrs,
        });
      } else if (shape === 'polygon' && args.length >= 6 && args.length % 2 === 0) {
        const vertices: Array<[number, number]> = [];
        let ok = true;
        for (let i = 0; i < args.length; i += 2) {
          const pt = parseCoordPair(args[i], args[i + 1], frame);
          if (!pt) {
            ok = false;
            break;
          }
          vertices.push(pt);
        }
        if (!ok || vertices.length < 3) {
          skippedLines++;
          warnings.push(`Line ${lineIdx + 1}: invalid polygon arguments`);
          continue;
        }
        regions.push({
          shape: 'polygon',
          vertices,
          ...attrs,
        });
      } else {
        skippedLines++;
        warnings.push(`Line ${lineIdx + 1}: unsupported or malformed DS9 shape "${shape}"`);
      }
    }
  }

  return { version, frame, globalAttributes, regions, warnings, skippedLines, truncated };
}

function fmtNum(val: number, precision: number): string {
  if (!Number.isFinite(val)) return '0';
  return Number(val.toFixed(precision)).toString();
}

function fmtLength(val: number, unit: Ds9LengthUnit | undefined, frame: Ds9RegionFrame, precision: number): string {
  const num = fmtNum(val, precision);
  const resolvedUnit = unit ?? (isSkyFrame(frame) ? 'deg' : 'px');
  if (resolvedUnit === 'arcsec') return `${num}"`;
  if (resolvedUnit === 'arcmin') return `${num}'`;
  if (resolvedUnit === 'deg') return isSkyFrame(frame) ? `${num}d` : num;
  return isSkyFrame(frame) ? `${num}p` : num;
}

function sanitizeText(raw: string): string {
  return raw.replace(/[\r\n{}]/g, ' ').trim();
}

function formatMeta(reg: Ds9RegionItem, defaultColor: string): string {
  const parts: string[] = [];
  if (reg.pointShape && SAFE_POINT_SHAPE_RE.test(reg.pointShape)) {
    parts.push(`point=${reg.pointShape}`);
  }
  if (reg.color && SAFE_COLOR_RE.test(reg.color) && reg.color !== defaultColor) {
    parts.push(`color=${reg.color}`);
  }
  if (reg.lineWidth !== undefined && Number.isFinite(reg.lineWidth) && reg.lineWidth > 0) {
    parts.push(`width=${fmtNum(reg.lineWidth, 2)}`);
  }
  if (reg.text !== undefined && reg.text.length > 0) {
    parts.push(`text={${sanitizeText(reg.text)}}`);
  }
  return parts.length > 0 ? ` # ${parts.join(' ')}` : '';
}

/**
 * Serialize structured `Ds9RegionItem[]` into a standards-compliant SAOImage DS9 v4.1 `.reg` file.
 */
export function serializeDs9RegionFile(
  regions: ReadonlyArray<Ds9RegionItem>,
  opts: Ds9SerializeOptions = {},
): string {
  const rawFrame = opts.frame;
  const frame: Ds9RegionFrame =
    typeof rawFrame === 'string' && Object.prototype.hasOwnProperty.call(FRAME_ALIASES, rawFrame)
      ? FRAME_ALIASES[rawFrame]
      : 'image';
  const defaultColor = opts.color && SAFE_COLOR_RE.test(opts.color) ? opts.color : 'green';
  const precision =
    typeof opts.precision === 'number' && Number.isFinite(opts.precision)
      ? Math.max(0, Math.min(8, Math.floor(opts.precision)))
      : 4;
  const includeGlobal = opts.includeGlobal !== false;

  const lines: string[] = ['# Region file format: DS9 version 4.1'];
  if (includeGlobal) {
    lines.push(
      `global color=${defaultColor} dashlist=8 3 width=1 font="helvetica 10 normal roman" select=1 highlite=1 dash=0 fixed=0 edit=1 move=1 delete=1 include=1 source=1`,
    );
  }
  lines.push(frame);

  for (const reg of regions) {
    const prefix = reg.exclude ? '-' : '';
    const meta = formatMeta(reg, defaultColor);

    if (reg.shape === 'circle') {
      if (!Number.isFinite(reg.x) || !Number.isFinite(reg.y) || !Number.isFinite(reg.radius) || reg.radius <= 0) {
        continue;
      }
      lines.push(
        `${prefix}circle(${fmtNum(reg.x, precision)},${fmtNum(reg.y, precision)},${fmtLength(reg.radius, reg.unit, frame, precision)})${meta}`,
      );
    } else if (reg.shape === 'ellipse') {
      if (
        !Number.isFinite(reg.x) ||
        !Number.isFinite(reg.y) ||
        !Number.isFinite(reg.rx) ||
        !Number.isFinite(reg.ry) ||
        !Number.isFinite(reg.angleDeg) ||
        reg.rx <= 0 ||
        reg.ry <= 0
      ) {
        continue;
      }
      lines.push(
        `${prefix}ellipse(${fmtNum(reg.x, precision)},${fmtNum(reg.y, precision)},${fmtLength(reg.rx, reg.unit, frame, precision)},${fmtLength(reg.ry, reg.unit, frame, precision)},${fmtNum(reg.angleDeg, 2)})${meta}`,
      );
    } else if (reg.shape === 'box') {
      if (
        !Number.isFinite(reg.x) ||
        !Number.isFinite(reg.y) ||
        !Number.isFinite(reg.width) ||
        !Number.isFinite(reg.height) ||
        !Number.isFinite(reg.angleDeg) ||
        reg.width <= 0 ||
        reg.height <= 0
      ) {
        continue;
      }
      lines.push(
        `${prefix}box(${fmtNum(reg.x, precision)},${fmtNum(reg.y, precision)},${fmtLength(reg.width, reg.unit, frame, precision)},${fmtLength(reg.height, reg.unit, frame, precision)},${fmtNum(reg.angleDeg, 2)})${meta}`,
      );
    } else if (reg.shape === 'annulus') {
      if (
        !Number.isFinite(reg.x) ||
        !Number.isFinite(reg.y) ||
        !Number.isFinite(reg.rInner) ||
        !Number.isFinite(reg.rOuter) ||
        reg.rInner < 0 ||
        reg.rOuter <= reg.rInner
      ) {
        continue;
      }
      lines.push(
        `${prefix}annulus(${fmtNum(reg.x, precision)},${fmtNum(reg.y, precision)},${fmtLength(reg.rInner, reg.unit, frame, precision)},${fmtLength(reg.rOuter, reg.unit, frame, precision)})${meta}`,
      );
    } else if (reg.shape === 'point') {
      if (!Number.isFinite(reg.x) || !Number.isFinite(reg.y)) continue;
      lines.push(
        `${prefix}point(${fmtNum(reg.x, precision)},${fmtNum(reg.y, precision)})${meta}`,
      );
    } else if (reg.shape === 'line') {
      if (
        !Number.isFinite(reg.x1) ||
        !Number.isFinite(reg.y1) ||
        !Number.isFinite(reg.x2) ||
        !Number.isFinite(reg.y2)
      ) {
        continue;
      }
      lines.push(
        `${prefix}line(${fmtNum(reg.x1, precision)},${fmtNum(reg.y1, precision)},${fmtNum(reg.x2, precision)},${fmtNum(reg.y2, precision)})${meta}`,
      );
    } else if (reg.shape === 'text') {
      if (!Number.isFinite(reg.x) || !Number.isFinite(reg.y)) continue;
      lines.push(
        `${prefix}text(${fmtNum(reg.x, precision)},${fmtNum(reg.y, precision)})${meta}`,
      );
    } else if (reg.shape === 'polygon' && reg.vertices.length >= 3) {
      if (reg.vertices.some(([vx, vy]) => !Number.isFinite(vx) || !Number.isFinite(vy))) {
        continue;
      }
      const coords = reg.vertices
        .map(([vx, vy]) => `${fmtNum(vx, precision)},${fmtNum(vy, precision)}`)
        .join(',');
      lines.push(`${prefix}polygon(${coords})${meta}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export interface BlinkTimerApi {
  setInterval: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval: (id: ReturnType<typeof setInterval>) => void;
}

export interface FrameBlinkOptions {
  /** Cadence in milliseconds (clamped to [150, 10000], default 800). */
  intervalMs?: number;
  /** Number of frames to cycle through (minimum 2, default 2). */
  frameCount?: number;
  /** Called each time the active blink frame advances. */
  onStep: (frameIndex: number) => void;
  /** Optional timer implementation for deterministic testing. */
  timers?: BlinkTimerApi;
}

/**
 * SAOImage DS9 Frame Blink timer controller with guaranteed cleanup on stop/dispose.
 */
export class FrameBlinkController {
  private active = false;
  private disposed = false;
  private frameIndex = 0;
  private intervalMs: number;
  private frameCount: number;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private readonly onStep: (frameIndex: number) => void;
  private readonly timers: BlinkTimerApi;

  constructor(opts: FrameBlinkOptions) {
    this.intervalMs = FrameBlinkController.clampInterval(opts.intervalMs ?? 800);
    this.frameCount = FrameBlinkController.clampFrameCount(opts.frameCount ?? 2);
    this.onStep = opts.onStep;
    this.timers = opts.timers ?? {
      setInterval: (cb, ms) => globalThis.setInterval(cb, ms),
      clearInterval: (id) => globalThis.clearInterval(id),
    };
  }

  private static clampInterval(ms: number): number {
    if (!Number.isFinite(ms)) return 800;
    return Math.max(150, Math.min(10000, Math.round(ms)));
  }

  private static clampFrameCount(count: number): number {
    if (!Number.isFinite(count)) return 2;
    return Math.max(2, Math.floor(count));
  }

  isActive(): boolean {
    return this.active;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getFrameIndex(): number {
    return this.frameIndex;
  }

  getIntervalMs(): number {
    return this.intervalMs;
  }

  start(): boolean {
    if (this.disposed) return false;
    if (this.active && this.timerId !== null) return true;
    this.clearTimer();
    this.active = true;
    this.timerId = this.timers.setInterval(() => {
      if (!this.active || this.disposed) {
        this.clearTimer();
        return;
      }
      this.frameIndex = (this.frameIndex + 1) % this.frameCount;
      this.onStep(this.frameIndex);
    }, this.intervalMs);
    return true;
  }

  stop(): void {
    this.clearTimer();
    this.active = false;
    this.frameIndex = 0;
  }

  toggle(): boolean {
    if (this.active) {
      this.stop();
      return false;
    }
    return this.start();
  }

  setIntervalMs(ms: number): void {
    const next = FrameBlinkController.clampInterval(ms);
    if (next === this.intervalMs) return;
    this.intervalMs = next;
    if (this.active && !this.disposed) {
      this.clearTimer();
      this.timerId = this.timers.setInterval(() => {
        if (!this.active || this.disposed) {
          this.clearTimer();
          return;
        }
        this.frameIndex = (this.frameIndex + 1) % this.frameCount;
        this.onStep(this.frameIndex);
      }, this.intervalMs);
    }
  }

  setFrameCount(count: number): void {
    this.frameCount = FrameBlinkController.clampFrameCount(count);
    if (this.frameIndex >= this.frameCount) {
      this.frameIndex = 0;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      this.timers.clearInterval(this.timerId);
      this.timerId = null;
    }
  }
}
