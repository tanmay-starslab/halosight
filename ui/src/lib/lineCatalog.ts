/**
 * The server's cited line list (`GET /api/lines`) as the app uses it, and the provenance text of
 * a line generated on the fly. DOM-free. `coreClient.fetchLineCatalog` fills the registry; until
 * then, or with a server that has no `/api/lines`, every lookup here returns null.
 *
 * Lines are matched by ion and wavelength, never by id: the app calls O VI 1031.93 `OVI_1032`,
 * the server `OVI_1031`; the app's `CII_1335` is 1334.53 and the server's is 1335.66.
 */
import type { IonSpectrum, IonTransition, SpectralBand } from '../types';

export interface LineAvailabilityEntry {
  available: boolean;
  /** Why the model cannot give this line, in the server's words. */
  reason?: string;
}

export interface CatalogLine {
  /** The app's id: the one of the built-in table when it holds this transition. */
  id: string;
  serverId: string;
  ion: string;
  element: string;
  label: string;
  wavelengthA: number;
  band: SpectralBand;
  fOsc: number;
  gamma: number;
  /** The server's caveats that hold on every ray. */
  notes: string[];
  availability: Record<string, LineAvailabilityEntry>;
}

export interface LineCatalog {
  maxLinesPerRequest: number;
  lines: CatalogLine[];
}

/** Where a line generated on the fly comes from, as the server labels it. */
export interface LineProvenance {
  ionModel: string;
  atomicSource: string;
  abundanceSource: string;
  notes: string[];
  /** Share of the ray inside the gas cells, when they do not reach its ends. */
  coverage?: number;
}

/** Same transition in the app's table and the server's list; the nearest one wins inside this. */
const SAME_LINE_A = 0.01;
const BANDS: readonly string[] = ['UV', 'EUV', 'X-ray'];
const SERVER_ID_RE = /^([A-Z][a-z]?[IVX]+)_(\d+(?:\.\d+)?)$/;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function nearest<T extends { ion: string; wavelengthA: number }>(
  lines: readonly T[],
  ion: string,
  wavelengthA: number,
  tolA: number,
): T | null {
  let best: T | null = null;
  let bestD = tolA;
  for (const l of lines) {
    const d = Math.abs(l.wavelengthA - wavelengthA);
    if (l.ion === ion && d <= bestD) {
      best = l;
      bestD = d;
    }
  }
  return best;
}

/** Null when the payload is not a line list. Rows with unusable values are dropped. */
export function parseLineCatalog(json: unknown, builtIn: readonly IonTransition[]): LineCatalog | null {
  const root = json as { lines?: unknown; max_lines_per_request?: unknown } | null;
  if (!root || !Array.isArray(root.lines)) return null;
  const lines: CatalogLine[] = [];
  for (const raw of root.lines as Array<Record<string, unknown> | null>) {
    const m = SERVER_ID_RE.exec(str(raw?.id));
    if (!raw || !m) continue;
    const wavelengthA = Number(raw.lambda_a);
    const fOsc = Number(raw.f_osc);
    const gamma = Number(raw.gamma_s);
    if (!(wavelengthA > 0) || !(fOsc > 0) || !(gamma >= 0) || !BANDS.includes(str(raw.band))) continue;
    const availability: Record<string, LineAvailabilityEntry> = {};
    for (const [model, v] of Object.entries((raw.availability ?? {}) as Record<string, Record<string, unknown>>)) {
      availability[model] = {
        available: v?.available === true,
        ...(str(v?.reason) ? { reason: str(v.reason) } : {}),
      };
    }
    lines.push({
      id: m[0],
      serverId: m[0],
      ion: m[1],
      element: str(raw.element),
      label: `${m[1]} ${m[2]}`,
      wavelengthA,
      band: raw.band as SpectralBand,
      fOsc,
      gamma,
      notes: Array.isArray(raw.notes) ? raw.notes.map(String) : [],
      availability,
    });
  }
  if (lines.length === 0) return null;
  const claimed = new Map<CatalogLine, IonTransition>();
  for (const t of builtIn) {
    const l = nearest(lines, t.ion, t.wavelengthA, SAME_LINE_A);
    if (l) claimed.set(l, t);
  }
  const builtInIds = new Set(builtIn.map((t) => t.id));
  for (const l of lines) {
    const t = claimed.get(l);
    if (t) {
      l.id = t.id;
      l.label = t.label;
    } else if (builtInIds.has(l.id)) {
      l.id = `${l.ion}_${l.wavelengthA.toFixed(2)}`;
      l.label = `${l.ion} ${l.wavelengthA.toFixed(2)}`;
    }
  }
  const max = Number(root.max_lines_per_request);
  return { maxLinesPerRequest: Number.isInteger(max) && max > 0 ? max : 64, lines };
}

let current: LineCatalog | null = null;

export function setLineCatalog(catalog: LineCatalog | null): void {
  current = catalog;
}

export function getLineCatalog(): LineCatalog | null {
  return current;
}

/** A listed line by app id or label (`SII_1259`, `SII 1259`), else by ion and rest wavelength. */
export function findCatalogLine(idOrLabel: string, wavelengthA?: number): CatalogLine | null {
  if (!current || typeof idOrLabel !== 'string') return null;
  const id = idOrLabel.trim().replace(/\s+/g, '_');
  const exact = current.lines.find((l) => l.id === id);
  const byWave = typeof wavelengthA === 'number' && wavelengthA > 0;
  // An id with the wavelength of another multiplet member (hosted Si IV is 1403, not 1394) is that member.
  if (exact && !(byWave && Math.abs(exact.wavelengthA - wavelengthA) > 0.5)) return exact;
  if (!byWave) return null;
  return nearest(current.lines, id.split('_')[0], wavelengthA, SAME_LINE_A);
}

const NOTE_TEXT: Record<string, string> = {
  density_follows_hi_source: 'H I density of the ray',
  no_dust_depletion: 'no dust depletion',
  strongly_depleted: 'real gas columns can be much lower',
  below_chianti_warm_gas: 'warm dense gas 0.7 to 2.2 dex below CHIANTI',
  below_grid_T: 'some gas is colder than the ion table',
  gamma_lower_limit: 'damping constant is a lower limit',
  multiplet_mean: 'multiplet mean',
};

/** The caveats of a line in plain words. */
export function lineNotesText(notes: readonly string[]): string {
  return notes.map((n) => NOTE_TEXT[n] ?? n.replace(/_/g, ' ')).join(', ');
}

const MODEL_TEXT: Record<string, string> = {
  'c23-fg20': 'CLOUDY c23.01 FG20',
  'c17-fg11': 'CLOUDY c17.03 FG11',
};

/** ", 5 km/s turbulence" for a spectrum made with a turbulent term, nothing for thermal widths. */
export function turbulenceText(bTurbKms?: number): string {
  return bTurbKms ? `, ${bTurbKms} km/s turbulence` : '';
}

/** Panel tags, longest first; the panel draws the first that fits. */
export function lineTags(line: LineProvenance, bTurbKms?: number): string[] {
  const turb = turbulenceText(bTurbKms);
  const model = `${MODEL_TEXT[line.ionModel] ?? line.ionModel}${turb}`;
  if (line.coverage !== undefined) {
    const part = `cells on ${Math.round(100 * line.coverage)}% of the ray`;
    const scaled = line.abundanceSource === 'solar_scaled' ? ', solar-scaled' : '';
    return [`on the fly, ${model}${scaled}, ${part}`, `on the fly, ${part}`, `${Math.round(100 * line.coverage)}% of the ray`];
  }
  if (line.abundanceSource === 'solar_scaled') {
    return [`on the fly, ${model}, solar-scaled`, 'on the fly, solar-scaled', 'solar-scaled'];
  }
  return [`on the fly, ${model}`, ...(turb ? [`on the fly${turb}`] : []), 'on the fly'];
}

/** Panel tags of a library line beside generated ones: ion model and line widths can both differ. */
export function libraryTags(ionModel?: string): string[] {
  // The name stops before its self-shielding terms, as in the pane's footer.
  const model = ionModel?.split(' + ')[0];
  return [...(model ? [`library, ${model}, thermal widths`] : []), 'library, thermal widths', 'library'];
}

/** The whole provenance of a generated line in one sentence. */
export function lineProvenanceText(line: LineProvenance, bTurbKms?: number): string {
  return [
    lineTags(line, bTurbKms)[0],
    line.atomicSource,
    lineNotesText(line.notes),
  ]
    .filter(Boolean)
    .join(', ');
}

/** The spectra a cast returned, without the lines generated on the fly. */
export function withoutGeneratedLines(spectra: readonly IonSpectrum[]): IonSpectrum[] {
  return spectra.filter((s) => !s.line);
}
