/**
 * Concise, publication-accurate 1-sentence physical intuition cards for core
 * astrophysics observables and analysis tools, plus shared "Show Explanations"
 * preference state for the Guided/Advanced and Explorer/Research modes.
 */

export type ExplainerCategory =
  | 'ion'
  | 'imaging'
  | 'spectroscopy'
  | 'cosmology'
  | 'diagnostics'
  | 'statistics';

export interface ScienceExplainerCard {
  readonly id: string;
  readonly observable: string;
  readonly category: ExplainerCategory;
  readonly regime: string;
  readonly intuition: string;
  readonly aliases: readonly string[];
}

export const SCIENCE_EXPLAINER_CARDS: readonly ScienceExplainerCard[] = Object.freeze([
  {
    id: 'hi-1216',
    observable: 'HI 1216',
    category: 'ion',
    regime: 'Cool neutral gas (10⁴ K)',
    intuition:
      'Neutral hydrogen Lyman-alpha at 1215.67 Å traces cool 10⁴ K gas across galaxy halos and the intergalactic medium, saturating quickly when column density exceeds 10¹⁴ cm⁻².',
    aliases: ['hi', 'h i', 'hi 1215', 'hi 1216', 'lya', 'ly-a', 'lyman-alpha', 'lyman alpha', '1216', '1215.67'],
  },
  {
    id: 'mgii-2796',
    observable: 'MgII 2796',
    category: 'ion',
    regime: 'Cool metal clouds (10⁴ K)',
    intuition:
      'Singly ionized magnesium at 2796.35 Å pinpoints cool, metal-enriched clouds around 10⁴ K that trace star-forming disks, galactic outflows, and accreting streams.',
    aliases: ['mgii', 'mg ii', 'mgii 2796', 'mg ii 2796', '2796', '2796.35'],
  },
  {
    id: 'civ-1548',
    observable: 'CIV 1548',
    category: 'ion',
    regime: 'Warm-ionized halo (10⁴˙⁵–10⁵ K)',
    intuition:
      'Triply ionized carbon at 1548.20 Å probes warm 10⁴˙⁵–10⁵ K halo gas where photoionizing radiation and turbulent mixing layers meet.',
    aliases: ['civ', 'c iv', 'civ 1548', 'c iv 1548', '1548', '1548.20'],
  },
  {
    id: 'ovi-1032',
    observable: 'OVI 1032',
    category: 'ion',
    regime: 'Warm-hot cooling gas (3×10⁵ K)',
    intuition:
      'Five-times ionized oxygen at 1031.93 Å highlights warm-hot 3×10⁵ K gas near the peak of radiative cooling between cool clouds and the hot galaxy halo.',
    aliases: ['ovi', 'o vi', 'ovi 1032', 'o vi 1032', '1032', '1031.93'],
  },
  {
    id: 'ovii-21.6',
    observable: 'OVII 21.6',
    category: 'ion',
    regime: 'Hot virial corona (10⁶ K)',
    intuition:
      'Helium-like oxygen at 21.60 Å in soft X-rays traces the volume-filling 10⁶ K virialized corona that holds most of a massive galaxy halo mass in hot gas.',
    aliases: ['ovii', 'o vii', 'ovii 21.6', 'o vii 21.6', 'ovii 21.60', '21.6', '21.60'],
  },
  {
    id: 'wcs-zscale',
    observable: 'WCS / zscale',
    category: 'imaging',
    regime: '2D FITS imaging',
    intuition:
      'World Coordinate System headers map image pixels to sky coordinates (RA, Dec), while zscale clips extreme pixel values so faint galaxy halos and bright cores stay visible together.',
    aliases: ['wcs', 'zscale', 'wcs / zscale', 'fits', 'fits wcs', 'sky coordinates'],
  },
  {
    id: 'voigt-b-logn',
    observable: 'Voigt b-parameter & log N',
    category: 'spectroscopy',
    regime: 'Absorption line fitting',
    intuition:
      'Column density log N counts how many absorbing atoms lie along the sightline, while the Doppler b-parameter measures how thermal motion and turbulence broaden the line.',
    aliases: [
      'voigt',
      'voigt b-parameter & log n',
      'voigt profile',
      'b-parameter',
      'log n',
      'column density',
      'doppler b',
    ],
  },
  {
    id: 'macquart-dm-z',
    observable: 'Macquart DM-z',
    category: 'cosmology',
    regime: 'FRB dispersion cosmology',
    intuition:
      'The Macquart relation links a fast radio burst dispersion measure to its redshift, weighing all free electrons in intergalactic space and intervening galaxy halos.',
    aliases: ['macquart', 'macquart dm-z', 'dm-z', 'frb', 'dispersion measure'],
  },
  {
    id: 'bpt-diagram',
    observable: 'BPT Diagram',
    category: 'diagnostics',
    regime: 'Nebular ionization',
    intuition:
      'The Baldwin-Phillips-Terlevich diagram compares optical emission-line ratios ([O III]/Hβ versus [N II]/Hα) to separate gas lit by young stars from gas ionized by an active black hole.',
    aliases: ['bpt', 'bpt diagram', 'baldwin-phillips-terlevich', 'agn diagnostic', 'emission line ratio'],
  },
  {
    id: 'bayesian-corner-plot',
    observable: 'Bayesian Corner Plot',
    category: 'statistics',
    regime: 'Posterior inference',
    intuition:
      'A corner plot displays 1D marginalized posteriors and 2D parameter contours from MCMC sampling so you can read uncertainties and spot degeneracies like density versus metallicity.',
    aliases: ['corner', 'corner plot', 'bayesian corner plot', 'bayesian', 'mcmc', 'posterior'],
  },
].map((card) =>
  Object.freeze({
    ...card,
    aliases: Object.freeze([...card.aliases]),
  }),
)) as readonly ScienceExplainerCard[];

export const SPECTRA_INTUITION_CARD_IDS: readonly string[] = [
  'hi-1216',
  'mgii-2796',
  'civ-1548',
  'ovi-1032',
  'ovii-21.6',
  'voigt-b-logn',
] as const;

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function compactAlphaNum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9.]+/g, '');
}

const CARD_BY_ID = new Map<string, ScienceExplainerCard>(
  SCIENCE_EXPLAINER_CARDS.map((card) => [card.id, card]),
);

const CARD_BY_KEY = new Map<string, ScienceExplainerCard>();
const CARD_BY_COMPACT = new Map<string, ScienceExplainerCard>();
const CARD_BY_COMPACT_ALIAS = new Map<string, ScienceExplainerCard>();

for (const card of SCIENCE_EXPLAINER_CARDS) {
  const obsNorm = normalizeKey(card.observable);
  if (obsNorm && !CARD_BY_KEY.has(obsNorm)) CARD_BY_KEY.set(obsNorm, card);
  const obsCompact = compactAlphaNum(obsNorm);
  if (obsCompact && !CARD_BY_COMPACT.has(obsCompact)) CARD_BY_COMPACT.set(obsCompact, card);
  for (const alias of card.aliases) {
    const aliasNorm = normalizeKey(alias);
    if (aliasNorm && !CARD_BY_KEY.has(aliasNorm)) CARD_BY_KEY.set(aliasNorm, card);
    const aliasCompact = compactAlphaNum(aliasNorm);
    if (aliasCompact) {
      if (!CARD_BY_COMPACT.has(aliasCompact)) CARD_BY_COMPACT.set(aliasCompact, card);
      if (!CARD_BY_COMPACT_ALIAS.has(aliasCompact)) CARD_BY_COMPACT_ALIAS.set(aliasCompact, card);
    }
  }
}

/**
 * Look up a physical intuition card by id, observable title, or alias
 * (for example, "OVI", "O VI 1032", "HI 1216", "voigt", or "bpt").
 */
export function getScienceExplainer(query: string | null | undefined): ScienceExplainerCard | null {
  if (typeof query !== 'string') return null;
  const norm = normalizeKey(query);
  if (!norm) return null;

  const byId = CARD_BY_ID.get(norm);
  if (byId) return byId;

  const byKey = CARD_BY_KEY.get(norm);
  if (byKey) return byKey;

  const compact = compactAlphaNum(norm);
  if (compact) {
    const byCompact = CARD_BY_COMPACT.get(compact);
    if (byCompact) return byCompact;
  }

  // Handle ion IDs with wavelength suffixes such as "HI_1215" or "MgII_2803"
  const leadingToken = norm.split(/[\s_/-]+/)[0];
  if (leadingToken && leadingToken !== norm) {
    const leadingCompact = compactAlphaNum(leadingToken);
    if (leadingCompact) {
      const byLeading = CARD_BY_COMPACT_ALIAS.get(leadingCompact);
      if (byLeading) return byLeading;
    }
  }

  return null;
}

/**
 * Resolve the most relevant intuition card for a spectra ion selection.
 * Falls back to "Voigt b-parameter & log N" when the ion is outside the 5 flagship ions.
 */
export function getScienceExplainerForIon(ionId: string | null | undefined): ScienceExplainerCard {
  const matched = getScienceExplainer(ionId);
  if (matched) return matched;
  return CARD_BY_ID.get('voigt-b-logn')!;
}

/**
 * Return all physical intuition cards, optionally filtered by category.
 */
export function listScienceExplainers(category?: ExplainerCategory): readonly ScienceExplainerCard[] {
  if (category === undefined || category === null) return SCIENCE_EXPLAINER_CARDS;
  return SCIENCE_EXPLAINER_CARDS.filter((card) => card.category === category);
}

export const SHOW_EXPLANATIONS_STORAGE_KEY = 'cgs.showExplanations';
export const EXPLAINER_COLLAPSED_STORAGE_KEY = 'cgs.explainerStripCollapsed';

export type ShowExplanationsOverride = boolean | null;

type ShowExplanationsListener = (override: ShowExplanationsOverride) => void;
const showExplanationsListeners = new Set<ShowExplanationsListener>();
let showExplanationsMemoryFallback: ShowExplanationsOverride = null;
const EXPLAINER_SCOPES = new Set<'spectra' | 'labs-hub'>(['spectra', 'labs-hub']);
const explainerCollapsedMemoryFallback = new Map<'spectra' | 'labs-hub', boolean>();

function isValidExplainerScope(scope: unknown): scope is 'spectra' | 'labs-hub' {
  return typeof scope === 'string' && EXPLAINER_SCOPES.has(scope as 'spectra' | 'labs-hub');
}

/**
 * Read the explicit user override for "Show Explanations":
 * - `true`: explicitly enabled (shown in both Explorer and Research modes)
 * - `false`: explicitly hidden (hidden in both Explorer and Research modes)
 * - `null`: no explicit override yet (follow the mode map at `PHYSICAL_INTUITION_SURFACES`)
 */
export function readShowExplanationsOverride(): ShowExplanationsOverride {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SHOW_EXPLANATIONS_STORAGE_KEY);
      if (raw === '1' || raw === 'true') return true;
      if (raw === '0' || raw === 'false') return false;
      return null;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return showExplanationsMemoryFallback;
}

export function readShowExplanationsPreference(
  uiMode: 'explorer' | 'research' = 'research',
  experienceMode: 'guided' | 'advanced' = 'advanced',
): boolean {
  return shouldDisplayPhysicalIntuition(uiMode, readShowExplanationsOverride(), experienceMode);
}

export function writeShowExplanationsPreference(enabled: ShowExplanationsOverride): void {
  const next: ShowExplanationsOverride = enabled == null ? null : Boolean(enabled);
  showExplanationsMemoryFallback = next;
  try {
    if (typeof localStorage !== 'undefined') {
      if (next === null) {
        localStorage.removeItem(SHOW_EXPLANATIONS_STORAGE_KEY);
      } else {
        localStorage.setItem(SHOW_EXPLANATIONS_STORAGE_KEY, next ? '1' : '0');
      }
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  for (const listener of Array.from(showExplanationsListeners)) {
    try {
      listener(next);
    } catch {
      // Isolate subscriber errors so remaining listeners still receive updates
    }
  }
}

export function toggleShowExplanationsPreference(
  uiMode: 'explorer' | 'research' = 'research',
  experienceMode: 'guided' | 'advanced' = 'advanced',
): boolean {
  const currentVisible = shouldDisplayPhysicalIntuition(
    uiMode,
    readShowExplanationsOverride(),
    experienceMode,
  );
  const next = !currentVisible;
  writeShowExplanationsPreference(next);
  return next;
}

export function subscribeShowExplanations(listener: ShowExplanationsListener): () => void {
  if (typeof listener !== 'function') {
    return () => {};
  }
  showExplanationsListeners.add(listener);
  return () => {
    showExplanationsListeners.delete(listener);
  };
}

export function readExplainerCollapsed(scope: 'spectra' | 'labs-hub'): boolean {
  if (!isValidExplainerScope(scope)) return false;
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(`${EXPLAINER_COLLAPSED_STORAGE_KEY}.${scope}`) === '1';
    }
  } catch {
    // Ignore storage access errors
  }
  return explainerCollapsedMemoryFallback.get(scope) ?? false;
}

export function writeExplainerCollapsed(scope: 'spectra' | 'labs-hub', collapsed: boolean): void {
  if (!isValidExplainerScope(scope)) return;
  const next = Boolean(collapsed);
  explainerCollapsedMemoryFallback.set(scope, next);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`${EXPLAINER_COLLAPSED_STORAGE_KEY}.${scope}`, next ? '1' : '0');
    }
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Mode map: the only surfaces that Guided/Advanced (experienceMode) changes.
 * 3D View, 2D Maps, Studio and the status bar look the same in Guided and
 * Advanced. (Explorer/Research also reshapes the shell; here it only feeds the
 * default below.) Tests read this table, and the Settings and palette copy must
 * not promise more than it lists.
 *
 * Default visibility with no override (`shouldDisplayPhysicalIntuition`):
 *
 *               | Research | Explorer
 *   Advanced    | hidden   | shown
 *   Guided      | shown    | shown
 *
 * The Show/Hide Explanations button sets an override that wins over this table
 * until the next Guided/Advanced change clears it.
 */
export const PHYSICAL_INTUITION_SURFACES = Object.freeze([
  Object.freeze({ id: 'spectra', component: 'SpectraPane.ts', where: 'Spectra workspace, or the spectra half of a split layout' }),
  Object.freeze({ id: 'labs-hub', component: 'LabsHubModal.ts', where: 'Labs Hub, from any workspace' }),
] as const);

/**
 * Whether the Physical Intuition strip is shown: an explicit override wins,
 * otherwise the table above.
 */
export function shouldDisplayPhysicalIntuition(
  uiMode: 'explorer' | 'research',
  showExplanationsOverride: ShowExplanationsOverride = null,
  experienceMode: 'guided' | 'advanced' = 'advanced',
): boolean {
  if (typeof showExplanationsOverride === 'boolean') {
    return showExplanationsOverride;
  }
  // Guided turns every explanation surface on; Explorer always explains.
  return uiMode === 'explorer' || experienceMode === 'guided';
}
