/**
 * Lightweight canonical toolkit IDs & aliases for URL routing (`workspaceRouter.ts`)
 * without pulling the full 58 KB `toolkitRegistry.ts` metadata & Python snippets
 * into the initial entry chunk.
 */

export const BUILTIN_TOOLKIT_IDS: readonly string[] = [
  'prospector',
  'cloudy',
  'trident-yt',
  'galfit',
  'voigtfit',
  'vpfit',
  'ppxf',
  'radex',
  'eazy-sextractor',
  'pyneb',
  'cigale',
  'enzo-grackle',
  'ramses',
  'camb-class',
  'lenstronomy',
  'xspec',
  'skirt',
  'emcee-dynesty',
  'arepo-sublink',
  'bagpipes',
  'rockstar',
  'pynbody-tangos',
  'galpy-gala',
  'galax',
  'colossus',
  'halotools',
  'halox',
  'rebound',
  'athena',
  'phoebe',
  'gizmo-fire',
  'mesa',
  'msaexp',
  'grizli',
  'swift',
  'rbcodes',
  'pyigm',
  'pianistpy',
  'powderday',
  'linetools',
  'rascas',
  'smart',
  'galapy',
  'thor',
  'dsps',
  'agama',
  'yt-workbench',
] as const;

export const TOOLKIT_REGISTRY_COUNT: number = BUILTIN_TOOLKIT_IDS.length;

export const TOOLKIT_ID_ALIASES: Record<string, string> = {
  'prospector-toolkit': 'prospector',
  'cloudy-toolkit': 'cloudy',
  'cloudy-studio': 'cloudy',
  trident: 'trident-yt',
  'trident-toolkit': 'trident-yt',
  tridentyt: 'trident-yt',
  'trident-yt-toolkit': 'trident-yt',
  'galfit-toolkit': 'galfit',
  statmorph: 'galfit',
  'galfit-statmorph': 'galfit',
  'ppxf-toolkit': 'ppxf',
  swiftsimio: 'swift',
  'swift-simio': 'swift',
  'swift-toolkit': 'swift',
  'pyigm-toolkit': 'pyigm',
  pyigm_toolkit: 'pyigm',
  despotic: 'radex',
  'radex-despotic': 'radex',
  'radex-toolkit': 'radex',
  'mesa-toolkit': 'mesa',
  'mesa-studio': 'mesa',
  'msaexp-toolkit': 'msaexp',
  'nirspec-msa': 'msaexp',
  nirspec: 'msaexp',
  'grizli-toolkit': 'grizli',
  'grizli-grism': 'grizli',
  'wfss-grizli': 'grizli',
  wfss: 'grizli',
  'athena-toolkit': 'athena',
  'athena-pluto': 'athena',
  pluto: 'athena',
  'phoebe-toolkit': 'phoebe',
  'rebound-toolkit': 'rebound',
  'rebound-studio': 'rebound',
  halomod: 'halotools',
  'halotools-halomod': 'halotools',
  'halotools-toolkit': 'halotools',
  'halox-toolkit': 'halox',
  'halox-jax': 'halox',
  'dsps-toolkit': 'dsps',
  'dsps-diffstar': 'dsps',
  diffstar: 'dsps',
  'colossus-toolkit': 'colossus',
  'colossus-studio': 'colossus',
  galpy: 'galpy-gala',
  gala: 'galpy-gala',
  'galpy-toolkit': 'galpy-gala',
  'galpy-gala-toolkit': 'galpy-gala',
  'galax-toolkit': 'galax',
  'galax-jax': 'galax',
  pynbody: 'pynbody-tangos',
  tangos: 'pynbody-tangos',
  'pynbody-toolkit': 'pynbody-tangos',
  'pynbody-tangos-toolkit': 'pynbody-tangos',
  'rockstar-trees': 'rockstar',
  'rockstar-toolkit': 'rockstar',
  'consistent-trees': 'rockstar',
  eazy: 'eazy-sextractor',
  sextractor: 'eazy-sextractor',
  sep: 'eazy-sextractor',
  'eazy-sep': 'eazy-sextractor',
  'eazy-sextractor-toolkit': 'eazy-sextractor',
  eazysextractor: 'eazy-sextractor',
  'bagpipes-toolkit': 'bagpipes',
  'pyneb-toolkit': 'pyneb',
  pyneb_toolkit: 'pyneb',
  'cigale-toolkit': 'cigale',
  pcigale: 'cigale',
  'enzo-grackle-toolkit': 'enzo-grackle',
  enzo_grackle: 'enzo-grackle',
  enzo: 'enzo-grackle',
  grackle: 'enzo-grackle',
  'ramses-toolkit': 'ramses',
  pymses: 'ramses',
  'ramses-pymses': 'ramses',
  'ramses-pymses-toolkit': 'ramses',
  'camb-class-toolkit': 'camb-class',
  camb: 'camb-class',
  class: 'camb-class',
  classy: 'camb-class',
  'lenstronomy-toolkit': 'lenstronomy',
  lenstronomy_toolkit: 'lenstronomy',
  arepo: 'arepo-sublink',
  sublink: 'arepo-sublink',
  'arepo-sublink-toolkit': 'arepo-sublink',
  arepo_sublink: 'arepo-sublink',
  'xspec-toolkit': 'xspec',
  xspec_toolkit: 'xspec',
  'xspec-sherpa': 'xspec',
  sherpa: 'xspec',
  'skirt-toolkit': 'skirt',
  'skirt-radmc3d': 'skirt',
  'skirt-radmc3d-toolkit': 'skirt',
  radmc3d: 'skirt',
  'vpfit-toolkit': 'vpfit',
  'voigtfit-toolkit': 'voigtfit',
  'voigtfit-studio': 'voigtfit',
  'jkrogager-voigtfit': 'voigtfit',
  gizmo_fire: 'gizmo-fire',
  'gizmo-fire-toolkit': 'gizmo-fire',
  fire2: 'gizmo-fire',
  gizmo: 'gizmo-fire',
  'emcee-dynesty-toolkit': 'emcee-dynesty',
  emcee_dynesty: 'emcee-dynesty',
  emcee: 'emcee-dynesty',
  dynesty: 'emcee-dynesty',
  'rbcodes-toolkit': 'rbcodes',
  rb_spec: 'rbcodes',
  'pianistpy-toolkit': 'pianistpy',
  'pianistpy-studio': 'pianistpy',
  pianist: 'pianistpy',
  'powderday-toolkit': 'powderday',
  'powderday-firefly': 'powderday',
  firefly: 'powderday',
  'linetools-toolkit': 'linetools',
  'thor-toolkit': 'thor',
  'thor-mcrt': 'thor',
  'pypeit-linetools': 'linetools',
  aodm: 'linetools',
  'rascas-toolkit': 'rascas',
  'rascas-colt': 'rascas',
  colt: 'rascas',
  'agama-toolkit': 'agama',
  'agama-studio': 'agama',
  'action-angle': 'agama',
  'smart-toolkit': 'smart',
  'smart-sed': 'smart',
  'ch-var-smart': 'smart',
  'galapy-toolkit': 'galapy',
  'galapy-sed': 'galapy',
  yt: 'yt-workbench',
  'yt-studio': 'yt-workbench',
  'yt-gui': 'yt-workbench',
  'yt-workbench-toolkit': 'yt-workbench',
};

export const MAX_TOOLKIT_ID_LENGTH = 128;
export const VALID_TOOLKIT_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
export const FORBIDDEN_TOOLKIT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'tolocalestring',
  'propertyisenumerable',
]);

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isValidToolkitKey(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= MAX_TOOLKIT_ID_LENGTH &&
    VALID_TOOLKIT_ID_RE.test(id) &&
    !FORBIDDEN_TOOLKIT_KEYS.has(id)
  );
}

const knownToolkitIds = new Set<string>(BUILTIN_TOOLKIT_IDS);

export function registerKnownToolkitId(id: string): void {
  if (typeof id !== 'string' || hasControlChars(id)) return;
  const cleaned = id.trim().toLowerCase();
  if (!isValidToolkitKey(cleaned)) return;
  knownToolkitIds.add(cleaned);
}

export function unregisterKnownToolkitId(id: string): void {
  if (typeof id !== 'string' || hasControlChars(id)) return;
  const cleaned = id.trim().toLowerCase();
  if (!cleaned || cleaned.length > MAX_TOOLKIT_ID_LENGTH || FORBIDDEN_TOOLKIT_KEYS.has(cleaned)) {
    return;
  }
  knownToolkitIds.delete(cleaned);
}

export function resetKnownToolkitIds(): void {
  knownToolkitIds.clear();
  for (const id of BUILTIN_TOOLKIT_IDS) {
    knownToolkitIds.add(id);
  }
}

export function normalizeToolkitId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || hasControlChars(raw)) return null;
  const cleaned = raw.trim().toLowerCase();
  if (!isValidToolkitKey(cleaned)) return null;
  let canonical = cleaned;
  if (Object.hasOwn(TOOLKIT_ID_ALIASES, cleaned)) {
    const mapped = TOOLKIT_ID_ALIASES[cleaned];
    if (typeof mapped !== 'string' || hasControlChars(mapped)) return null;
    const normalizedTarget = mapped.trim().toLowerCase();
    if (!isValidToolkitKey(normalizedTarget)) return null;
    canonical = normalizedTarget;
  }
  return knownToolkitIds.has(canonical) ? canonical : null;
}
