/**
 * Dual-Engine Pop-Out Astronomy Toolkit Registry.
 *
 * Maps flagship and planned astrophysics toolkits to both:
 *  1. An instant native Rust/WASM interactive engine inside HaloSight, and
 *  2. A canonical external code bridge (install command, deck filename, citation/BibTeX).
 *
 * Pre-populated with the flagship 6 toolkits and cleanly extensible to all 38 planned toolkits.
 */

export type ToolkitDomain =
  | 'sed-sps'
  | 'photoionization'
  | 'synthetic-spectra'
  | 'morphology'
  | 'absorption-lines'
  | 'stellar-kinematics'
  | 'radiative-transfer'
  | 'cosmology'
  | 'high-energy'
  | 'time-domain'
  | 'interferometry'
  | 'exoplanets'
  | 'dynamics'
  | 'astrochemistry'
  | 'general';

export type FlagshipToolkitId =
  | 'prospector'
  | 'cloudy'
  | 'trident'
  | 'galfit'
  | 'vpfit'
  | 'ppxf';

export type ToolkitId = FlagshipToolkitId | (string & {});

export interface ExternalToolkitSpec {
  readonly id: ToolkitId;
  readonly name: string;
  readonly domain: ToolkitDomain;
  readonly domainLabel: string;
  readonly summary: string;
  readonly citation: string;
  readonly bibtex: string;
  readonly nativeEngineLabel: string;
  readonly externalCodeName: string;
  readonly installCmd: string;
  readonly canonicalDeckFilename: string;
  readonly supportsPopout: boolean;
  readonly deepLinkLabId?: string;
  readonly keywords?: readonly string[];
}

export interface ToolkitDeckContext {
  objectName?: string;
  objectId?: string;
  scale?: string;
  redshift?: number;
  impactB?: number;
  azimuthDeg?: number;
  inclinationDeg?: number;
  fitsPath?: string;
}

export const PLANNED_TOOLKIT_CAPACITY = 38;

export const FLAGSHIP_TOOLKIT_SPECS: readonly ExternalToolkitSpec[] = [
  {
    id: 'prospector',
    name: 'Prospector',
    domain: 'sed-sps',
    domainLabel: 'SED & Stellar Populations',
    summary: 'Bayesian stellar population synthesis and panchromatic SED inference.',
    citation: 'Johnson et al. (2021), ApJS, 254, 22',
    bibtex: `@article{Johnson2021Prospector,
  author  = {Johnson, Benjamin D. and Leja, Joel and Conroy, Charlie and Speagle, Joshua S.},
  title   = {Stellar Population Inference with Prospector},
  journal = {ApJS},
  year    = {2021},
  volume  = {254},
  number  = {2},
  pages   = {22},
  doi     = {10.3847/1538-4365/abef67}
}`,
    nativeEngineLabel: 'Instant Rust SPS Engine',
    externalCodeName: 'Prospector + FSPS',
    installCmd: 'pip install astro-prospector python-fsps',
    canonicalDeckFilename: 'prospector_params.py',
    supportsPopout: true,
    deepLinkLabId: 'mock-sps',
    keywords: ['sed', 'sps', 'fsps', 'photometry', 'dust', 'sfh', 'stellar mass'],
  },
  {
    id: 'cloudy',
    name: 'CLOUDY',
    domain: 'photoionization',
    domainLabel: 'Photoionization & Nebular',
    summary: 'Spectral synthesis and photoionization equilibrium for CGM and nebular gas.',
    citation: 'Chatzikos et al. (2023), RMxAA, 59, 327',
    bibtex: `@article{Chatzikos2023Cloudy,
  author  = {Chatzikos, M. and Bianchi, S. and Camilloni, F. and Chakraborty, P. and Gunasekera, C. M. and Guzman, F. and Milby, J. S. and Sarkar, A. and Shaw, G. and van Hoof, P. A. M. and Ferland, G. J.},
  title   = {The 2023 Release of Cloudy},
  journal = {RMxAA},
  year    = {2023},
  volume  = {59},
  pages   = {327--343},
  doi     = {10.22201/ia.01851101p.2023.59.02.12}
}`,
    nativeEngineLabel: 'Instant Rust CLOUDY Grid',
    externalCodeName: 'CLOUDY C23',
    installCmd: 'conda install -c conda-forge cloudy',
    canonicalDeckFilename: 'cloudy_model.in',
    supportsPopout: true,
    deepLinkLabId: 'cloudy-toolkit',
    keywords: ['photoionization', 'ionization', 'metallicity', 'nebular', 'uvb', 'mcmc'],
  },
  {
    id: 'trident',
    name: 'Trident',
    domain: 'synthetic-spectra',
    domainLabel: 'Synthetic Absorption Spectra',
    summary: 'Multi-ion synthetic absorption-line ray generation through hydrodynamical halos.',
    citation: 'Hummels et al. (2017), ApJ, 847, 59',
    bibtex: `@article{Hummels2017Trident,
  author  = {Hummels, Cameron B. and Smith, Britton D. and Silvia, Devin W.},
  title   = {Trident: A Universal Tool for Generating Synthetic Absorption Spectra},
  journal = {ApJ},
  year    = {2017},
  volume  = {847},
  number  = {1},
  pages   = {59},
  doi     = {10.3847/1538-4357/aa7e2d}
}`,
    nativeEngineLabel: 'Instant Rust Raycaster',
    externalCodeName: 'Trident + yt',
    installCmd: 'pip install trident yt',
    canonicalDeckFilename: 'trident_ray.py',
    supportsPopout: true,
    deepLinkLabId: 'trident-yt',
    keywords: ['cgm', 'sightline', 'ray', 'yt', 'salsa', 'absorption', 'cos', 'synthetic'],
  },
  {
    id: 'galfit',
    name: 'GALFIT',
    domain: 'morphology',
    domainLabel: '2D Galaxy Morphology',
    summary: 'Two-dimensional parametric surface brightness decomposition with Sérsic profiles.',
    citation: 'Peng et al. (2010), AJ, 139, 2097',
    bibtex: `@article{Peng2010Galfit,
  author  = {Peng, Chien Y. and Ho, Luis C. and Impey, Chris D. and Rix, Hans-Walter},
  title   = {Detailed Decomposition of Galaxy Images. II. Beyond Axisymmetric Models},
  journal = {AJ},
  year    = {2010},
  volume  = {139},
  number  = {6},
  pages   = {2097--2129},
  doi     = {10.1088/0004-6256/139/6/2097}
}`,
    nativeEngineLabel: 'Instant Rust Sérsic Profiler',
    externalCodeName: 'GALFIT 3',
    installCmd: 'brew install galfit',
    canonicalDeckFilename: 'galfit.feedme',
    supportsPopout: true,
    deepLinkLabId: 'morph-env',
    keywords: ['sersic', 'morphology', 'fits', 'bulge', 'disk', '2d', 'surface brightness'],
  },
  {
    id: 'vpfit',
    name: 'VPFIT',
    domain: 'absorption-lines',
    domainLabel: 'Voigt Profile Fitting',
    summary: 'Multi-component Voigt absorption line fitting for column density log₁₀ N and Doppler b.',
    citation: 'Carswell & Webb (2014), ASCL, 1408.015',
    bibtex: `@misc{Carswell2014Vpfit,
  author       = {Carswell, Robert F. and Webb, John K.},
  title        = {VPFIT: Voigt profile fitting program},
  howpublished = {Astrophysics Source Code Library, record ascl:1408.015},
  year         = {2014},
  eid          = {ascl:1408.015}
}`,
    nativeEngineLabel: 'Instant Rust Voigt & AOD',
    externalCodeName: 'VPFIT 12',
    installCmd: 'conda install -c conda-forge vpfit',
    canonicalDeckFilename: 'vpfit_fort.26',
    supportsPopout: true,
    deepLinkLabId: 'voigt-lab',
    keywords: ['voigt', 'aod', 'column density', 'doppler', 'quasar', 'absorber', 'hires'],
  },
  {
    id: 'ppxf',
    name: 'pPXF',
    domain: 'stellar-kinematics',
    domainLabel: 'Full-Spectrum Kinematics',
    summary: 'Penalized pixel-fitting for stellar and gas kinematics and population weights.',
    citation: 'Cappellari (2023), MNRAS, 526, 3273',
    bibtex: `@article{Cappellari2023Ppxf,
  author  = {Cappellari, Michele},
  title   = {Full spectrum fitting with photometry in pPXF: non-parametric star formation history, metallicities and the quenching boundary from 3200 LEGA-C galaxies at redshift z ~ 0.8},
  journal = {MNRAS},
  year    = {2023},
  volume  = {526},
  number  = {3},
  pages   = {3273--3300},
  doi     = {10.1093/mnras/stad2597}
}`,
    nativeEngineLabel: 'Instant Rust LOSVD Solver',
    externalCodeName: 'pPXF',
    installCmd: 'pip install ppxf',
    canonicalDeckFilename: 'ppxf_fit.py',
    supportsPopout: true,
    deepLinkLabId: 'galactic-dynamics',
    keywords: ['kinematics', 'losvd', 'dispersion', 'ifu', 'muse', 'stellar', 'emission'],
  },
] as const;

export const EXTENDED_TOOLKIT_SPECS: readonly ExternalToolkitSpec[] = [
  {
    id: 'halotools',
    name: 'halotools / halomod',
    domain: 'cosmology',
    domainLabel: 'HOD & Galaxy Clustering',
    summary: 'Zheng+07 5-parameter HOD, 1-halo + 2-halo P_gg(k), projected w_p(r_p), and galaxy bias.',
    citation: 'Hearin et al. (2017), AJ, 154, 190; Murray et al. (2021), A&C, 36, 100487',
    bibtex: `@article{Hearin2017Halotools,
  author  = {Hearin, Andrew P. and Campbell, Duncan and Tollerud, Erik and Behroozi, Peter and Diemer, Benedikt and Goldbaum, Nathan J. and Jennings, Elise and Leauthaud, Alexie and Mao, Yao-Yuan and More, Surhud and Parejko, John and Sinha, Manodeep and Sip{\\H{o}}cz, Brigitta and Zentner, Andrew},
  title   = {Forward Modeling of Large-scale Structure: An Open-source Approach with Halotools},
  journal = {AJ},
  year    = {2017},
  volume  = {154},
  number  = {5},
  pages   = {190},
  doi     = {10.3847/1538-3881/aa859f}
}`,
    nativeEngineLabel: 'Instant Rust Halo Model Engine',
    externalCodeName: 'halotools + halomod',
    installCmd: 'pip install halotools halomod',
    canonicalDeckFilename: 'run_halotools.py',
    supportsPopout: true,
    deepLinkLabId: 'halotools',
    keywords: ['halotools', 'halomod', 'hod', 'zheng07', 'clustering', 'power spectrum', 'wp', 'bias', 'satellite'],
  },
] as const;

const registryMap = new Map<string, ExternalToolkitSpec>();

function seedFlagshipToolkits(): void {
  for (const spec of FLAGSHIP_TOOLKIT_SPECS) {
    registryMap.set(spec.id, spec);
  }
  for (const spec of EXTENDED_TOOLKIT_SPECS) {
    registryMap.set(spec.id, spec);
  }
}

seedFlagshipToolkits();

const TOOLKIT_ID_ALIASES: Record<string, string> = {
  'trident-yt': 'trident',
  tridentyt: 'trident',
  'trident-yt-toolkit': 'trident',
  halomod: 'halotools',
  'halotools-halomod': 'halotools',
  'halotools-toolkit': 'halotools',
};

export function normalizeToolkitId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '');
  if (!cleaned) return null;
  const canonical = TOOLKIT_ID_ALIASES[cleaned] ?? cleaned;
  return registryMap.has(canonical) ? canonical : null;
}

export function getToolkitRegistry(): readonly ExternalToolkitSpec[] {
  return Array.from(registryMap.values());
}

export function getToolkitById(id: string | null | undefined): ExternalToolkitSpec | null {
  const normalized = normalizeToolkitId(id);
  if (!normalized) return null;
  return registryMap.get(normalized) ?? null;
}

export function registerToolkitSpec(spec: ExternalToolkitSpec): ExternalToolkitSpec {
  const cleanedId = spec.id.trim().toLowerCase();
  if (!cleanedId || !/^[a-z0-9][a-z0-9_-]*$/.test(cleanedId)) {
    throw new Error(`Invalid toolkit id "${spec.id}": must match /^[a-z0-9][a-z0-9_-]*$/`);
  }
  const normalized: ExternalToolkitSpec = {
    ...spec,
    id: cleanedId,
  };
  registryMap.set(cleanedId, normalized);
  return normalized;
}

export function unregisterToolkitSpec(id: string): boolean {
  const cleaned = id.trim().toLowerCase();
  return registryMap.delete(cleaned);
}

export function resetToolkitRegistry(): void {
  registryMap.clear();
  seedFlagshipToolkits();
}

export function filterToolkitSpecs(
  query: string,
  domain?: ToolkitDomain | 'all',
  specs: readonly ExternalToolkitSpec[] = getToolkitRegistry(),
): ExternalToolkitSpec[] {
  const normalizedQuery = query.trim().toLowerCase();
  const tokens = normalizedQuery.length > 0 ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  return specs.filter((spec) => {
    if (domain && domain !== 'all' && spec.domain !== domain) return false;
    if (tokens.length === 0) return true;
    const haystack = [
      spec.id,
      spec.name,
      spec.domain,
      spec.domainLabel,
      spec.summary,
      spec.nativeEngineLabel,
      spec.externalCodeName,
      spec.canonicalDeckFilename,
      ...(spec.keywords ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

const MAX_DECK_TOKEN_LEN = 128;
const MAX_DECK_PATH_LEN = 256;

function sanitizeDeckSingleLine(raw: string | undefined, fallback: string, maxLen = MAX_DECK_TOKEN_LEN): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]+/g, '')
    .trim()
    .slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeDeckQuotedText(raw: string, fallback: string): string {
  const cleaned = raw.replace(/["'\\#]/g, '').trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

function sanitizeDeckFilenameStem(raw: string, fallback = 'target'): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeDownloadBasename(
  filename: string | null | undefined,
  fallback = 'toolkit_deck.txt',
): string {
  if (typeof filename !== 'string') return fallback;
  const stripped = (
    filename
      .replace(/[\x00-\x1f\x7f]+/g, '')
      .split(/[\\/]+/)
      .pop() ?? ''
  ).trim();
  const safe = stripped
    .replace(/\.\.+/g, '.')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return safe.length > 0 && /[a-zA-Z0-9]/.test(safe) ? safe : fallback;
}

export function generateCanonicalDeckPreview(
  spec: ExternalToolkitSpec,
  ctx: ToolkitDeckContext = {},
): string {
  const target = sanitizeDeckSingleLine(ctx.objectName || ctx.objectId, 'TNG50_Subhalo_0', MAX_DECK_TOKEN_LEN);
  const targetStem = sanitizeDeckFilenameStem(target, 'tng50_subhalo_0');
  const targetCloudyTitle = sanitizeDeckQuotedText(target, 'TNG50_Subhalo_0');
  const scale = sanitizeDeckQuotedText(sanitizeDeckSingleLine(ctx.scale, 'CGM', 32), 'CGM');
  const z = typeof ctx.redshift === 'number' && Number.isFinite(ctx.redshift) ? ctx.redshift : 0.2;
  const b = typeof ctx.impactB === 'number' && Number.isFinite(ctx.impactB) ? ctx.impactB : 0.35;
  const az = typeof ctx.azimuthDeg === 'number' && Number.isFinite(ctx.azimuthDeg) ? ctx.azimuthDeg : 45;
  const inc = typeof ctx.inclinationDeg === 'number' && Number.isFinite(ctx.inclinationDeg) ? ctx.inclinationDeg : 60;
  const rawFits = sanitizeDeckSingleLine(ctx.fitsPath, '', MAX_DECK_PATH_LEN).replace(/["'#]/g, '').trim();
  const fitsFile = rawFits || `${targetStem.toLowerCase()}.fits`;
  const deckHeaderName = sanitizeDownloadBasename(spec.canonicalDeckFilename, 'toolkit_deck.txt');

  switch (spec.id) {
    case 'prospector':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target} | Scale: ${scale}`,
        `run_params = {`,
        `    "object_name": ${JSON.stringify(target)},`,
        `    "zred": ${z.toFixed(4)},`,
        `    "nested_sampler": "dynesty",`,
        `    "add_nebular": True,`,
        `}`,
        `model_params = [`,
        `    {"name": "logmass", "init": 10.5, "prior": ("TopHat", 8.0, 12.5)},`,
        `    {"name": "logzsol", "init": -0.3, "prior": ("TopHat", -2.0, 0.2)},`,
        `    {"name": "dust2", "init": 0.4, "prior": ("TopHat", 0.0, 2.0)},`,
        `]`,
      ].join('\n');

    case 'cloudy':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `title "${targetCloudyTitle} (${scale}, b/Rvir=${b.toFixed(2)})"`,
        `HM12 redshift ${z.toFixed(4)}`,
        `hden -3.50 log`,
        `metals -0.50 log`,
        `stop column density 17.50 neutral H`,
        `iterate to convergence`,
        `save overview "${targetStem}.ovr" last`,
        `save ionization means "${targetStem}.ion" last`,
      ].join('\n');

    case 'trident':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import trident`,
        `# Synced sightline: ${target} (b/Rvir=${b.toFixed(2)}, az=${az.toFixed(1)} deg, inc=${inc.toFixed(1)} deg)`,
        `ray = trident.make_simple_ray(`,
        `    ${JSON.stringify(`${target}.hdf5`)},`,
        `    start_position=[0.0, ${b.toFixed(3)}, 0.0],`,
        `    end_position=[1.0, ${b.toFixed(3)}, 0.0],`,
        `    lines=["H I", "C IV", "O VI", "Mg II"],`,
        `    redshift=${z.toFixed(4)},`,
        `)`,
        `sg = trident.SpectrumGenerator("COS-G130M")`,
        `sg.make_spectrum(ray, lines=["H I", "C IV", "O VI"])`,
      ].join('\n');

    case 'galfit':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `A) ${fitsFile}            # Input data image (FITS)`,
        `B) ${targetStem}_galfit.fits  # Output data image block`,
        `H) 1 256 1 256             # Image region to fit`,
        `# Component 1: Sersic profile`,
        ` 0) sersic                 # Object type`,
        ` 1) 128.0 128.0 1 1        # Position x, y`,
        ` 3) 18.50 1                # Integrated magnitude`,
        ` 4) 12.40 1                # R_e (pixels)`,
        ` 5) 2.20 1                 # Sersic index n`,
        ` 9) 0.72 1                 # Axis ratio (b/a)`,
        `10) ${az.toFixed(1)} 1              # Position angle (deg)`,
      ].join('\n');

    case 'vpfit':
      return [
        `! ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `! Target: ${target} | b/Rvir=${b.toFixed(2)} | z=${z.toFixed(4)}`,
        `%% ${targetStem}_cos.asc 1 1210.0 1225.0`,
        `HI    ${z.toFixed(6)}  0.000010  22.50  1.50  14.85  0.10`,
        `CIV   ${z.toFixed(6)}  0.000010  18.00  1.20  13.90  0.10`,
        `OVI   ${z.toFixed(6)}  0.000010  32.00  2.00  14.20  0.10`,
      ].join('\n');

    case 'ppxf':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from ppxf.ppxf import ppxf`,
        `# Target: ${target} | Scale: ${scale} | z=${z.toFixed(4)}`,
        `pp = ppxf(`,
        `    templates, galaxy_flux, noise, velscale,`,
        `    start=[0.0, 180.0],  # [V (km/s), sigma (km/s)]`,
        `    degree=4, mdegree=4, moments=4,`,
        `)`,
      ].join('\n');

    case 'halotools':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from halotools.empirical_models import PrebuiltHodModelFactory`,
        `from halomod import TracerHaloModel`,
        `# Target: ${target} | Scale: ${scale} | z=${z.toFixed(4)}`,
        `model = PrebuiltHodModelFactory("zheng07", redshift=${z.toFixed(4)})`,
        `model.param_dict.update({`,
        `    "logMmin": 12.78, "sigma_logM": 0.68,`,
        `    "logM0": 12.71, "logM1": 13.76, "alpha": 1.15,`,
        `})`,
        `hm = TracerHaloModel(z=${z.toFixed(4)}, hod_model="Zheng07")`,
      ].join('\n');

    default:
      return [
        `# ${deckHeaderName} (${sanitizeDeckSingleLine(spec.externalCodeName, spec.id, 64)})`,
        `# Target: ${target} | Scale: ${scale} | z=${z.toFixed(4)}`,
        `# Install: ${sanitizeDeckSingleLine(spec.installCmd, '', 160)}`,
      ].join('\n');
  }
}
