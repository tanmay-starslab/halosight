/**
 * Line selection for the Spectra pane: which lines are shown, search, grouping, presets,
 * favorites, persistence and the grid rule above 16 panels. DOM-free.
 *
 * Lines generated on the fly
 * ----------------------------------------
 * The picker (`components/LinePicker.ts`) only ever sees `PickerLine[]` and emits line ids. A line
 * of the server's list that is not in the current spectra is `'on-the-fly'` (selectable) when the
 * chosen ionization model can give it on this ray, else `'unavailable'` (disabled, with the reason).
 * A stored selection is never pruned against the lines of the current object: ids that are not
 * available are kept and simply draw no panel, so a selection survives object and scale changes.
 */
import type { IonSpectrum, IonTransition, SpectralBand } from '../types';
import { lineNotesText, type LineCatalog } from './lineCatalog';

export type LineAvailability = 'available' | 'on-the-fly' | 'unavailable';

export interface PickerLine {
  /** Canonical line id, e.g. `OVI_1032`. */
  id: string;
  /** Ion key, e.g. `OVI`. */
  ion: string;
  /** Element symbol, e.g. `O` (empty when the ion key cannot be parsed). */
  element: string;
  /** Display label, e.g. `O VI 1032`. */
  label: string;
  wavelengthA: number;
  band: SpectralBand;
  fOsc?: number;
  availability: LineAvailability;
  /** Short provenance tag shown in the row. */
  tag?: string;
  /** Why the line cannot be picked. */
  reason?: string;
  /** Caveats of a line generated on the fly. */
  note?: string;
}

/** What the server can generate on the current ray. */
export interface OnTheFlyLines {
  catalog: LineCatalog;
  model: string;
  /** Why no line can be generated on this ray, or null. */
  blocked: string | null;
  /** The current spectra come from the pre-computed library. */
  fromLibrary: boolean;
}

export const LINE_SELECTION_STORAGE_KEY = 'cgs.spectra.lines.v1';
export const LINE_FAVORITES_STORAGE_KEY = 'cgs.spectra.lineFavorites.v1';
/** Upper bound on stored ids: the full cited line lists hold a few hundred lines. */
export const MAX_STORED_LINE_IDS = 512;

const SAFE_LINE_ID_RE = /^[A-Za-z][A-Za-z0-9_.+-]{0,47}$/;
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const ION_KEY_RE = /^([A-Z][a-z]?)([IVX]+)$/;

/** Atomic number and name for H to Zn, the range of the cited line lists. */
const ELEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['H', 'hydrogen'], ['He', 'helium'], ['Li', 'lithium'], ['Be', 'beryllium'], ['B', 'boron'],
  ['C', 'carbon'], ['N', 'nitrogen'], ['O', 'oxygen'], ['F', 'fluorine'], ['Ne', 'neon'],
  ['Na', 'sodium'], ['Mg', 'magnesium'], ['Al', 'aluminum'], ['Si', 'silicon'], ['P', 'phosphorus'],
  ['S', 'sulfur'], ['Cl', 'chlorine'], ['Ar', 'argon'], ['K', 'potassium'], ['Ca', 'calcium'],
  ['Sc', 'scandium'], ['Ti', 'titanium'], ['V', 'vanadium'], ['Cr', 'chromium'], ['Mn', 'manganese'],
  ['Fe', 'iron'], ['Co', 'cobalt'], ['Ni', 'nickel'], ['Cu', 'copper'], ['Zn', 'zinc'],
];
const ELEMENT_INDEX = new Map(ELEMENTS.map(([sym], i) => [sym, i]));
const ELEMENT_BY_LOWER = new Map(ELEMENTS.map(([sym]) => [sym.toLowerCase(), sym]));

export function elementName(symbol: string): string {
  const i = ELEMENT_INDEX.get(symbol);
  if (i === undefined) return symbol;
  const name = ELEMENTS[i][1];
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function romanValue(roman: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10 };
  let total = 0;
  for (let i = 0; i < roman.length; i++) {
    const cur = v[roman[i]] ?? 0;
    total += cur < (v[roman[i + 1]] ?? 0) ? -cur : cur;
  }
  return total;
}

function ionKeyOf(id: string): string {
  return id.split('_')[0] ?? '';
}

/** A valid, deduplicated id list, or null when nothing valid is left (null means "show all"). */
export function sanitizeLineIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== 'string' || !SAFE_LINE_ID_RE.test(v) || UNSAFE_KEYS.has(v) || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= MAX_STORED_LINE_IDS) break;
  }
  return out.length > 0 ? out : null;
}

export function sameLineIds(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  const x = a ?? null;
  const y = b ?? null;
  if (x === null || y === null) return x === y;
  return x.length === y.length && x.every((id, i) => id === y[i]);
}

/**
 * The catalog id of a spectrum. The engine names O I and Fe II without a wavelength (`OI`); the
 * stored selection uses the catalog id (`OI_1302`) so it stays valid when more lines per ion arrive.
 */
export function canonicalLineId(ionId: string, catalog: readonly IonTransition[]): string {
  if (typeof ionId !== 'string') return '';
  if (ionId.includes('_')) return ionId;
  return catalog.find((t) => t.ion === ionId)?.id ?? ionId;
}

function spacedLabel(label: string, ion: string): string {
  const m = ION_KEY_RE.exec(ion);
  if (!m || !label.startsWith(ion)) return label;
  return `${m[1]} ${m[2]}${label.slice(ion.length)}`;
}

type SpectrumLike = Pick<IonSpectrum, 'ionId' | 'label' | 'band' | 'wavelengthA'>;

/**
 * Picker rows: the lines of the current spectra first, then the server's list, then catalog lines
 * this data does not have. Without a server list the rows are the built-in catalog alone.
 */
export function buildPickerLines(
  spectra: readonly SpectrumLike[],
  catalog: readonly IonTransition[],
  onTheFly?: OnTheFlyLines | null,
): PickerLine[] {
  const out: PickerLine[] = [];
  const seen = new Set<string>();
  const push = (id: string, label: string, wavelengthA: number, band: SpectralBand, availability: LineAvailability) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const ion = ionKeyOf(id);
    const meta = catalog.find((t) => t.id === id);
    out.push({
      id,
      ion,
      element: ION_KEY_RE.exec(ion)?.[1] ?? '',
      label: spacedLabel(label, ion),
      wavelengthA,
      band,
      ...(meta ? { fOsc: meta.fOsc } : {}),
      availability,
      ...(availability === 'unavailable'
        ? { tag: 'not in this data' }
        : onTheFly?.fromLibrary
          ? { tag: 'library' }
          : {}),
    });
  };
  for (const s of spectra) {
    const id = canonicalLineId(s.ionId, catalog);
    const meta = catalog.find((t) => t.id === id);
    push(id, meta?.label ?? s.label, s.wavelengthA, s.band, 'available');
  }
  for (const l of onTheFly?.catalog.lines ?? []) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    const { blocked, model } = onTheFly!;
    const entry = l.availability[model];
    const ok = !blocked && entry?.available === true;
    const otherModel = Object.values(l.availability).some((a) => a.available);
    out.push({
      id: l.id,
      ion: l.ion,
      element: l.element,
      label: spacedLabel(l.label, l.ion),
      wavelengthA: l.wavelengthA,
      band: l.band,
      fOsc: l.fOsc,
      availability: ok ? 'on-the-fly' : 'unavailable',
      tag: ok ? 'on the fly' : blocked ? 'not on this ray' : otherModel ? 'not in this model' : 'not available',
      ...(ok ? { note: lineNotesText(l.notes) } : { reason: blocked ?? entry?.reason ?? 'The server cannot generate this line' }),
    });
  }
  for (const t of catalog) push(t.id, t.label, t.wavelengthA, t.band, 'unavailable');
  return out;
}

function compact(s: string): string {
  return s.toLowerCase().replace(/\s+/g, '');
}

/** Matches ion ("O VI", "ovi"), element ("O", "oxygen"), wavelength ("1032") and range ("1200-1300"). */
export function searchLines(lines: readonly PickerLine[], query: string): PickerLine[] {
  const q = typeof query === 'string' ? query.trim() : '';
  if (!q) return [...lines];
  const range = /^(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)$/i.exec(q);
  if (range) {
    const lo = Math.min(Number(range[1]), Number(range[2]));
    const hi = Math.max(Number(range[1]), Number(range[2]));
    return lines.filter((l) => l.wavelengthA >= lo && l.wavelengthA <= hi);
  }
  if (/^\d+(?:\.\d*)?$/.test(q)) {
    const n = Number(q);
    return lines.filter(
      (l) => String(l.wavelengthA).startsWith(q) || Math.abs(l.wavelengthA - n) < 0.5 || Math.round(l.wavelengthA) === n,
    );
  }
  const c = compact(q);
  const symbol = ELEMENT_BY_LOWER.get(c);
  if (symbol) return lines.filter((l) => l.element === symbol);
  return lines.filter((l) => {
    const i = ELEMENT_INDEX.get(l.element);
    const name = i === undefined ? '' : ELEMENTS[i][1];
    return compact(l.label).includes(c) || compact(l.id).includes(c) || (c.length >= 2 && name.startsWith(c));
  });
}

export type LineGrouping = 'element' | 'band';

export interface LineGroup {
  key: string;
  label: string;
  lines: PickerLine[];
}

const BAND_ORDER: readonly SpectralBand[] = ['UV', 'EUV', 'X-ray'];

/** Element groups run in atomic-number order, then ionization stage; band groups by rising wavelength. */
export function groupLines(lines: readonly PickerLine[], by: LineGrouping): LineGroup[] {
  const groups = new Map<string, PickerLine[]>();
  for (const l of lines) {
    const key = by === 'band' ? l.band : l.element || l.ion;
    const g = groups.get(key);
    if (g) g.push(l);
    else groups.set(key, [l]);
  }
  const stage = (l: PickerLine) => romanValue(ION_KEY_RE.exec(l.ion)?.[2] ?? '');
  const rank = (key: string) =>
    by === 'band' ? BAND_ORDER.indexOf(key as SpectralBand) : (ELEMENT_INDEX.get(key) ?? ELEMENTS.length);
  return [...groups.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([key, ls]) => ({
      key,
      label: by === 'band' ? key : elementName(key),
      lines: ls.sort((a, b) =>
        by === 'band' ? a.wavelengthA - b.wavelengthA : stage(a) - stage(b) || a.wavelengthA - b.wavelengthA,
      ),
    }));
}

export type LinePresetId = 'cos-fuv' | 'cos-nuv' | 'optical' | 'euv' | 'xray' | 'library' | 'favorites';

/** The 12 ions of the pre-computed sightline library (`ION_KEYS` in portals/cgm/js/vizdata.js). */
export const LIBRARY_ION_KEYS: readonly string[] = [
  'HI', 'MgII', 'SiII', 'CII', 'SiIII', 'CIII', 'SiIV', 'CIV', 'NV', 'OVI', 'NeVIII', 'OVII',
];

/** Observed-frame windows in Å. COS FUV is G130M plus G160M, COS NUV is G185M to G285M. */
const OBSERVED_WINDOWS_A: Record<'cos-fuv' | 'cos-nuv' | 'optical', readonly [number, number]> = {
  'cos-fuv': [1130, 1800],
  'cos-nuv': [1700, 3200],
  optical: [3200, 10000],
};

export const LINE_PRESETS: ReadonlyArray<{ id: LinePresetId; label: string }> = [
  { id: 'cos-fuv', label: 'COS FUV' },
  { id: 'cos-nuv', label: 'COS NUV' },
  { id: 'optical', label: 'Optical' },
  { id: 'euv', label: 'EUV' },
  { id: 'xray', label: 'X-ray' },
  { id: 'library', label: 'Library 12' },
  { id: 'favorites', label: 'Favorites' },
];

export function linePresetHint(id: LinePresetId, z: number): string {
  const zTxt = `z = ${(Number.isFinite(z) && z > 0 ? z : 0).toFixed(2)}`;
  if (id === 'cos-fuv' || id === 'cos-nuv' || id === 'optical') {
    const [lo, hi] = OBSERVED_WINDOWS_A[id];
    return `Lines observed from ${lo} to ${hi} Å at ${zTxt}`;
  }
  if (id === 'euv') return 'Rest wavelength from 100 to 912 Å';
  if (id === 'xray') return 'Rest wavelength below 100 Å';
  if (id === 'library') return 'The 12 ions of the sightline library';
  return 'Your starred lines';
}

/**
 * Ids a preset selects, computed from wavelength and redshift. Presets pick among the lines the
 * data holds; only Favorites also picks starred lines that have to be generated, because a
 * wavelength window over the whole list would start hundreds of them.
 */
export function presetLineIds(
  id: LinePresetId,
  lines: readonly PickerLine[],
  z: number,
  favorites: readonly string[] = [],
): string[] {
  const zz = Number.isFinite(z) && z > 0 ? z : 0;
  const test = (l: PickerLine): boolean => {
    if (id === 'cos-fuv' || id === 'cos-nuv' || id === 'optical') {
      const [lo, hi] = OBSERVED_WINDOWS_A[id];
      const obs = l.wavelengthA * (1 + zz);
      return obs >= lo && obs <= hi;
    }
    if (id === 'euv') return l.wavelengthA >= 100 && l.wavelengthA < 912;
    if (id === 'xray') return l.wavelengthA < 100;
    if (id === 'library') return LIBRARY_ION_KEYS.includes(l.ion);
    return favorites.includes(l.id);
  };
  return lines
    .filter((l) => (l.availability === 'available' || (id === 'favorites' && l.availability === 'on-the-fly')) && test(l))
    .map((l) => l.id);
}

/**
 * The spectra a selection shows, in their original order. No selection shows everything. A
 * selection with no line in this data also shows everything, so the pane is never blank.
 */
export function filterBySelection<T extends { ionId: string }>(
  spectra: readonly T[],
  selected: readonly string[] | null | undefined,
  catalog: readonly IonTransition[],
): T[] {
  if (!selected || selected.length === 0) return spectra as T[];
  const want = new Set(selected);
  const picked = spectra.filter((s) => want.has(canonicalLineId(s.ionId, catalog)));
  return picked.length > 0 ? picked : (spectra as T[]);
}

/**
 * The band filter that applies. A band that holds none of the picked lines falls back to all
 * bands, so a selection never blanks the pane (for example after a change to an object that
 * lacks the picked line of that band).
 */
export function effectiveBandFilter<B extends string>(
  band: B,
  picked: readonly { band: string }[],
  linesPicked: boolean,
): B | 'ALL' {
  return band !== 'ALL' && linesPicked && !picked.some((s) => s.band === band) ? 'ALL' : band;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readIds(key: string, storage: StorageLike | null): string[] | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw ? sanitizeLineIds(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeIds(key: string, ids: readonly string[] | null, storage: StorageLike | null): void {
  if (!storage) return;
  try {
    const clean = sanitizeLineIds(ids);
    if (clean) storage.setItem(key, JSON.stringify(clean));
    else storage.removeItem(key);
  } catch {
    // Storage full or blocked: the selection still applies for this session.
  }
}

export function loadLineSelection(storage: StorageLike | null = defaultStorage()): string[] | null {
  return readIds(LINE_SELECTION_STORAGE_KEY, storage);
}

export function saveLineSelection(ids: readonly string[] | null, storage: StorageLike | null = defaultStorage()): void {
  writeIds(LINE_SELECTION_STORAGE_KEY, ids, storage);
}

export function loadLineFavorites(storage: StorageLike | null = defaultStorage()): string[] {
  return readIds(LINE_FAVORITES_STORAGE_KEY, storage) ?? [];
}

export function saveLineFavorites(ids: readonly string[], storage: StorageLike | null = defaultStorage()): void {
  writeIds(LINE_FAVORITES_STORAGE_KEY, ids, storage);
}

/** A grid of up to this many panels fits the pane; more than this scrolls. */
export const GRID_FIT_MAX_PANELS = 16;
export const GRID_MAX_COLUMNS = 4;
const GRID_MIN_ROW_PX = 96;
/** Top plus bottom padding of the spectra grid (`computeGridLayout` in SpectraPane). */
const GRID_PAD_Y_PX = 38;

export function gridColumns(count: number, widthPx: number): number {
  return count <= 4 ? 1 : count <= 8 ? 2 : widthPx < 460 ? 2 : widthPx < 680 ? 3 : GRID_MAX_COLUMNS;
}

/**
 * Canvas height for `count` grid panels. Up to 16 panels share the pane. Above 16 the grid keeps
 * its columns (at most 4), each row keeps the height it has in a full 16-panel grid, and the pane
 * scrolls.
 */
export function gridCanvasHeight(count: number, widthPx: number, paneHeightPx: number): number {
  if (!(count > GRID_FIT_MAX_PANELS) || !(paneHeightPx > 0)) return paneHeightPx;
  const cols = gridColumns(count, widthPx);
  const fitRows = Math.ceil(GRID_FIT_MAX_PANELS / cols);
  const rowH = Math.max(GRID_MIN_ROW_PX, (paneHeightPx - GRID_PAD_Y_PX) / fitRows);
  return Math.round(GRID_PAD_Y_PX + Math.ceil(count / cols) * rowH);
}
