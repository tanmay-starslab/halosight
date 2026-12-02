/**
 * Lightweight canonical toolkit IDs & aliases for URL routing (`workspaceRouter.ts`)
 * without pulling the full 58 KB `toolkitRegistry.ts` metadata & Python snippets
 * into the initial entry chunk.
 */

export const BUILTIN_TOOLKIT_IDS: readonly string[] = [
  'prospector',
  'cloudy',
  'trident',
  'galfit',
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
  'colossus',
  'halotools',
  'rebound',
  'athena',
  'phoebe',
  'gizmo-fire',
  'mesa',
  'swift',
] as const;

export const TOOLKIT_ID_ALIASES: Record<string, string> = {
  'prospector-toolkit': 'prospector',
  'cloudy-toolkit': 'cloudy',
  'cloudy-studio': 'cloudy',
  'trident-toolkit': 'trident',
  'trident-yt': 'trident',
  tridentyt: 'trident',
  'trident-yt-toolkit': 'trident',
  'galfit-toolkit': 'galfit',
  statmorph: 'galfit',
  'galfit-statmorph': 'galfit',
  'ppxf-toolkit': 'ppxf',
  swiftsimio: 'swift',
  'swift-simio': 'swift',
  'swift-toolkit': 'swift',
  despotic: 'radex',
  'radex-despotic': 'radex',
  'radex-toolkit': 'radex',
  'mesa-toolkit': 'mesa',
  'mesa-studio': 'mesa',
  'athena-toolkit': 'athena',
  'athena-pluto': 'athena',
  pluto: 'athena',
  'phoebe-toolkit': 'phoebe',
  'rebound-toolkit': 'rebound',
  'rebound-studio': 'rebound',
  halomod: 'halotools',
  'halotools-halomod': 'halotools',
  'halotools-toolkit': 'halotools',
  'colossus-toolkit': 'colossus',
  'colossus-studio': 'colossus',
  galpy: 'galpy-gala',
  gala: 'galpy-gala',
  'galpy-toolkit': 'galpy-gala',
  'galpy-gala-toolkit': 'galpy-gala',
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
  voigtfit: 'vpfit',
  gizmo_fire: 'gizmo-fire',
  'gizmo-fire-toolkit': 'gizmo-fire',
  fire2: 'gizmo-fire',
  gizmo: 'gizmo-fire',
  'emcee-dynesty-toolkit': 'emcee-dynesty',
  emcee_dynesty: 'emcee-dynesty',
  emcee: 'emcee-dynesty',
  dynesty: 'emcee-dynesty',
};

const knownToolkitIds = new Set<string>(BUILTIN_TOOLKIT_IDS);

export function registerKnownToolkitId(id: string): void {
  knownToolkitIds.add(id);
}

export function unregisterKnownToolkitId(id: string): void {
  knownToolkitIds.delete(id);
}

export function normalizeToolkitId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '');
  if (!cleaned) return null;
  const canonical = TOOLKIT_ID_ALIASES[cleaned] ?? cleaned;
  return knownToolkitIds.has(canonical) ? canonical : null;
}
