/**
 * Dual-Engine Pop-Out Astronomy Toolkit Registry.
 *
 * Maps flagship and planned astrophysics toolkits to both:
 *  1. An instant native Rust/WASM interactive engine inside HaloSight, and
 *  2. A canonical external code bridge (install command, deck filename, citation/BibTeX).
 *
 * Pre-populated with all 47 built-in Dual-Engine toolkits and cleanly extensible to 48 planned toolkits.
 */

import {
  normalizeToolkitId as normalizeKnownToolkitId,
  registerKnownToolkitId,
  resetKnownToolkitIds,
  unregisterKnownToolkitId,
} from './toolkitIds';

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
  | 'trident-yt'
  | 'yt-workbench'
  | 'galfit'
  | 'voigtfit'
  | 'vpfit'
  | 'ppxf'
  | 'radex'
  | 'eazy-sextractor'
  | 'pyneb'
  | 'cigale'
  | 'enzo-grackle'
  | 'ramses'
  | 'camb-class'
  | 'lenstronomy'
  | 'xspec'
  | 'skirt'
  | 'emcee-dynesty'
  | 'arepo-sublink';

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
  readonly upstreamPackage: string;
  readonly upstreamImportProbe: string;
  readonly minUpstreamVersion: string;
  readonly supportedInputExtensions: readonly string[];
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

export const PLANNED_TOOLKIT_CAPACITY = 48;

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
    nativeEngineLabel: 'Rust SPS Engine',
    externalCodeName: 'Prospector + FSPS',
    upstreamPackage: 'astro-prospector',
    upstreamImportProbe: 'prospect',
    minUpstreamVersion: '1.3.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: "pip install 'astro-prospector<2' fsps 'dynesty<3' astro-sedpy",
    canonicalDeckFilename: 'prospector_params.py',
    supportsPopout: true,
    deepLinkLabId: 'prospector',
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
    nativeEngineLabel: 'Rust CLOUDY Grid',
    externalCodeName: 'CLOUDY C23',
    upstreamPackage: 'cloudy',
    upstreamImportProbe: 'cloudy',
    minUpstreamVersion: '23.01',
    supportedInputExtensions: ['.dat', '.csv', '.txt'],
    installCmd: 'conda install -c conda-forge cloudy',
    canonicalDeckFilename: 'cloudy_model.in',
    supportsPopout: true,
    deepLinkLabId: 'cloudy-toolkit',
    keywords: ['photoionization', 'ionization', 'metallicity', 'nebular', 'uvb', 'mcmc'],
  },
  {
    id: 'trident-yt',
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
    nativeEngineLabel: 'Rust Raycaster',
    externalCodeName: 'Trident + yt',
    upstreamPackage: 'trident',
    upstreamImportProbe: 'trident',
    minUpstreamVersion: '1.2.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.fits', '.dat', '.csv'],
    installCmd: 'pip install trident yt',
    canonicalDeckFilename: 'trident_ray.py',
    supportsPopout: true,
    deepLinkLabId: 'trident-yt',
    keywords: ['cgm', 'sightline', 'ray', 'yt', 'salsa', 'absorption', 'cos', 'synthetic'],
  },
  {
    id: 'yt-workbench',
    name: 'Native yt Workbench',
    domain: 'cosmology',
    domainLabel: 'Multi-Code Simulation Analysis',
    summary: 'Persistent local yt.load() workbench with visual container and cut_region builder, AST-whitelisted unyt derived fields, 6-mode plotting, and PEP 8 script export.',
    citation: 'Turk et al. (2011), ApJS, 192, 9',
    bibtex: `@article{Turk2011yt,
  author  = {Turk, Matthew J. and Smith, Britton D. and Oishi, Jeffrey S. and Skory, Stephen and Skillman, Samuel W. and Abel, Tom and Norman, Michael L.},
  title   = {yt: A Multi-code Analysis Toolkit for Astrophysical Simulation Data},
  journal = {ApJS},
  year    = {2011},
  volume  = {192},
  number  = {1},
  pages   = {9},
  doi     = {10.1088/0067-0049/192/1/9}
}`,
    nativeEngineLabel: 'Persistent yt + unyt Worker',
    externalCodeName: 'yt + unyt',
    upstreamPackage: 'yt',
    upstreamImportProbe: 'yt',
    minUpstreamVersion: '4.2.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.fits', '.dat', '.csv'],
    installCmd: 'pip install yt unyt',
    canonicalDeckFilename: 'halosight_yt_workbench.py',
    supportsPopout: true,
    deepLinkLabId: 'yt-workbench',
    keywords: ['yt', 'unyt', 'enzo', 'arepo', 'gizmo', 'ramses', 'flash', 'athena', 'gadget', 'nyx', 'slice', 'projection', 'cut_region'],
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
    nativeEngineLabel: 'Rust Sérsic Profiler',
    externalCodeName: 'GALFIT 3',
    upstreamPackage: 'galfit',
    upstreamImportProbe: 'galfit',
    minUpstreamVersion: '3.0.5',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'mamba install -c conda-forge galfit',
    canonicalDeckFilename: 'galfit.feedme',
    supportsPopout: true,
    deepLinkLabId: 'galfit',
    keywords: ['sersic', 'morphology', 'fits', 'bulge', 'disk', '2d', 'surface brightness'],
  },
  {
    id: 'voigtfit',
    name: 'VoigtFit',
    domain: 'absorption-lines',
    domainLabel: 'QSO & DLA Voigt Fitting',
    summary:
      'Multi-component, multi-ion tied-kinematics Voigt synthesis, LM fitting, and thermal/turbulent b decomposition for QSO/CGM/DLA systems.',
    citation: 'Krogager (2018), arXiv:1803.01187 (jkrogager/VoigtFit)',
    bibtex: `@article{Krogager2018VoigtFit,
  author        = {{Krogager}, Jens-Kristian},
  title         = {{VoigtFit: A Python package for Voigt profile fitting}},
  journal       = {arXiv e-prints},
  year          = {2018},
  eprint        = {1803.01187},
  archivePrefix = {arXiv},
  primaryClass  = {astro-ph.IM},
  url           = {https://github.com/jkrogager/VoigtFit}
}`,
    nativeEngineLabel: 'Rust Faddeeva Voigt + LM Fitter',
    externalCodeName: 'VoigtFit',
    upstreamPackage: 'VoigtFit',
    upstreamImportProbe: 'VoigtFit',
    minUpstreamVersion: '3.20.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv', '.hdf5'],
    installCmd: 'pip install VoigtFit',
    canonicalDeckFilename: 'run_voigtfit.py',
    supportsPopout: true,
    deepLinkLabId: 'voigtfit',
    keywords: [
      'voigtfit',
      'jkrogager',
      'dla',
      'sub-dla',
      'cgm',
      'qso',
      'voigt',
      'levenberg-marquardt',
      'thermal',
      'turbulent',
      'cos',
    ],
  },
  {
    id: 'vpfit',
    name: 'VPFIT',
    domain: 'absorption-lines',
    domainLabel: 'Voigt Profile',
    summary:
      'Multi-component Voigt absorber forward evaluator with thermal/turbulent tying and vpfit.f26 / run_voigtfit.py export.',
    citation: 'Carswell & Webb (2014), ASCL, 1408.015',
    bibtex: `@misc{Carswell2014Vpfit,
  author       = {Carswell, Robert F. and Webb, John K.},
  title        = {VPFIT: Voigt profile fitting program},
  howpublished = {Astrophysics Source Code Library, record ascl:1408.015},
  year         = {2014},
  eid          = {ascl:1408.015}
}`,
    nativeEngineLabel: 'Analytical Preview (Rust Voigt)',
    externalCodeName: 'VPFIT 12',
    upstreamPackage: 'vpfit',
    upstreamImportProbe: 'vpfit',
    minUpstreamVersion: '12.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'https://people.ast.cam.ac.uk/~rfc/vpfit.html (or pip install VoigtFit)',
    canonicalDeckFilename: 'vpfit.f26',
    supportsPopout: true,
    deepLinkLabId: 'vpfit-toolkit',
    keywords: ['voigt', 'column density', 'doppler', 'quasar', 'absorber', 'hires', 'vpfit', 'voigtfit'],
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
    nativeEngineLabel: 'Rust LOSVD Solver',
    externalCodeName: 'pPXF',
    upstreamPackage: 'ppxf',
    upstreamImportProbe: 'ppxf',
    minUpstreamVersion: '9.0.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'pip install ppxf',
    canonicalDeckFilename: 'ppxf_fit.py',
    supportsPopout: true,
    deepLinkLabId: 'ppxf',
    keywords: ['kinematics', 'losvd', 'dispersion', 'ifu', 'muse', 'stellar', 'emission'],
  },
  {
    id: 'radex',
    name: 'RADEX / DESPOTIC',
    domain: 'radiative-transfer',
    domainLabel: 'Molecular Line RT',
    summary: 'Non-LTE escape-probability statistical equilibrium solver for CO, HCN, HCO+, and CS.',
    citation: 'van der Tak et al. (2007), A&A, 468, 627; Krumholz (2014), MNRAS, 437, 1662',
    bibtex: `@article{vanderTak2007Radex,
  author  = {van der Tak, F. F. S. and Black, J. H. and Sch{\\"o}ier, F. L. and Jansen, D. J. and van Dishoeck, E. F.},
  title   = {A computer program for fast non-LTE analysis of interstellar line spectra},
  journal = {A\\&A},
  year    = {2007},
  volume  = {468},
  pages   = {627--635},
  doi     = {10.1051/0004-6361:20066820}
}`,
    nativeEngineLabel: 'Analytical Preview (Built-in Rust)',
    externalCodeName: 'RADEX + pythonradex + DESPOTIC',
    upstreamPackage: 'pythonradex',
    upstreamImportProbe: 'pythonradex',
    minUpstreamVersion: '3.0.0',
    supportedInputExtensions: ['.dat', '.csv', '.fits', '.hdf5', '.h5'],
    installCmd: 'pip install pythonradex',
    canonicalDeckFilename: 'radex.inp',
    supportsPopout: true,
    deepLinkLabId: 'radex',
    keywords: ['radex', 'despotic', 'lvg', 'non-lte', 'co', 'sled', 'hcn', 'hco+', 'cs', 'molecular'],
  },
  {
    id: 'eazy-sextractor',
    name: 'EAZY + SExtractor',
    domain: 'sed-sps',
    domainLabel: 'Photo-z & Source Extraction',
    summary: 'NNLS photometric redshifts with IGM attenuation and 2D Kron aperture source extraction.',
    citation: 'Brammer et al. (2008), ApJ, 686, 1503; Bertin & Arnouts (1996), A&AS, 117, 393',
    bibtex: `@article{Brammer2008Eazy,
  author  = {Brammer, Gabriel B. and van Dokkum, Pieter G. and Coppi, Paolo},
  title   = {EAZY: A Fast, Public Photometric Redshift Code},
  journal = {ApJ},
  year    = {2008},
  volume  = {686},
  number  = {2},
  pages   = {1503--1513},
  doi     = {10.1086/591786}
}`,
    nativeEngineLabel: 'Rust EAZY + SEP Engine',
    externalCodeName: 'EAZY + SExtractor / SEP',
    upstreamPackage: 'eazy',
    upstreamImportProbe: 'eazy',
    minUpstreamVersion: '0.6.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'pip install eazy sep',
    canonicalDeckFilename: 'zphot.param',
    supportsPopout: true,
    deepLinkLabId: 'eazy-sextractor',
    keywords: ['eazy', 'photo-z', 'sextractor', 'sep', 'kron', 'photometry', 'segmap', 'jwst'],
  },
  {
    id: 'pyneb',
    name: 'PyNeb',
    domain: 'photoionization',
    domainLabel: 'Photoionization & Nebular',
    summary: '5-level collisionally excited line diagnostics and ionic abundance synthesis.',
    citation: 'Luridiana et al. (2015), A&A, 573, A42',
    bibtex: `@article{Luridiana2015PyNeb,
  author  = {Luridiana, V. and Morisset, C. and Shaw, R. A.},
  title   = {PyNeb: a new tool for analyzing emission lines. I. Code description and validation of results},
  journal = {A&A},
  year    = {2015},
  volume  = {573},
  pages   = {A42},
  doi     = {10.1051/0004-6361/201323152}
}`,
    nativeEngineLabel: 'Rust 5-Level Solver',
    externalCodeName: 'PyNeb',
    upstreamPackage: 'PyNeb',
    upstreamImportProbe: 'pyneb',
    minUpstreamVersion: '1.1.18',
    supportedInputExtensions: ['.dat', '.csv', '.fits'],
    installCmd: 'pip install PyNeb',
    canonicalDeckFilename: 'run_pyneb.py',
    supportsPopout: true,
    deepLinkLabId: 'pyneb-toolkit',
    keywords: ['pyneb', 'nebular', 'oiii', 'nii', 'sii', 'temperature', 'density', 'abundance', 'icf'],
  },
  {
    id: 'cigale',
    name: 'CIGALE',
    domain: 'sed-sps',
    domainLabel: 'SED & Stellar Populations',
    summary: 'UV-to-Radio energy-balance SED modeling with stellar, dust, AGN torus, and radio components.',
    citation: 'Boquien et al. (2019), A&A, 622, A103; Yang et al. (2022), ApJ, 927, 192',
    bibtex: `@article{Boquien2019Cigale,
  author  = {Boquien, M. and Burgarella, D. and Roehlly, Y. and Buat, V. and Ciesla, L. and Corre, D. and Inoue, A. K. and Salas, H.},
  title   = {CIGALE: a python Code Investigating GALaxy Emission},
  journal = {A&A},
  year    = {2019},
  volume  = {622},
  pages   = {A103},
  doi     = {10.1051/0004-6361/201834156}
}`,
    nativeEngineLabel: 'Rust Energy-Balance SED',
    externalCodeName: 'CIGALE (pcigale)',
    upstreamPackage: 'pcigale',
    upstreamImportProbe: 'pcigale',
    minUpstreamVersion: '2022.1',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'pip install git+https://gitlab.lam.fr/cigale/cigale.git',
    canonicalDeckFilename: 'pcigale.ini',
    supportsPopout: true,
    deepLinkLabId: 'cigale-toolkit',
    keywords: ['cigale', 'pcigale', 'sed', 'energy balance', 'dl2014', 'dale2014', 'skirtor', 'radio'],
  },
  {
    id: 'enzo-grackle',
    name: 'Enzo / Grackle',
    domain: 'cosmology',
    domainLabel: 'Cosmological AMR & Primordial Cooling',
    summary: '9-species primordial chemistry, metal-line Grackle cooling, Pop III collapse tracks, and block-AMR diagnostics.',
    citation: 'Bryan et al. (2014), ApJS, 211, 19; Smith et al. (2017), MNRAS, 466, 2217',
    bibtex: `@article{Bryan2014Enzo,
  author  = {Bryan, Greg L. and Norman, Michael L. and O'Shea, Brian W. and Abel, Tom and Wise, John H. and Turk, Matthew J.},
  title   = {ENZO: An Adaptive Mesh Refinement Code for Astrophysics},
  journal = {ApJS},
  year    = {2014},
  volume  = {211},
  pages   = {19},
  doi     = {10.1088/0067-0049/211/2/19}
}`,
    nativeEngineLabel: 'Rust Grackle & AMR Engine',
    externalCodeName: 'Enzo + gracklepy + yt',
    upstreamPackage: 'gracklepy',
    upstreamImportProbe: 'gracklepy',
    minUpstreamVersion: '1.2',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'conda install -c conda-forge grackle yt',
    canonicalDeckFilename: 'enzo.param',
    supportsPopout: true,
    deepLinkLabId: 'enzo-grackle-toolkit',
    keywords: ['enzo', 'grackle', 'pygrackle', 'amr', 'pop3', 'primordial', 'cooling', 'jeans', 'minihalo'],
  },
  {
    id: 'ramses',
    name: 'RAMSES / Pymses',
    domain: 'dynamics',
    domainLabel: 'AMR Octree Hydrodynamics',
    summary: 'Adaptive octree refinement, Truelove Jeans floor, and RT/MHD turbulent star formation.',
    citation: 'Teyssier (2002), A&A, 385, 337; Rosdahl et al. (2013), MNRAS, 436, 2188',
    bibtex: `@article{Teyssier2002Ramses,
  author  = {Teyssier, Romain},
  title   = {Cosmological hydrodynamics with adaptive mesh refinement. A new high resolution code called RAMSES},
  journal = {A&A},
  year    = {2002},
  volume  = {385},
  pages   = {337--364},
  doi     = {10.1051/0004-6361:20011817}
}`,
    nativeEngineLabel: 'Rust AMR Octree Solver',
    externalCodeName: 'RAMSES / Osyris / yt / Pymses',
    upstreamPackage: 'osyris',
    upstreamImportProbe: 'osyris',
    minUpstreamVersion: '3.0.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install osyris yt',
    canonicalDeckFilename: 'ramses.nml',
    supportsPopout: true,
    deepLinkLabId: 'ramses-toolkit',
    keywords: ['ramses', 'pymses', 'amr', 'octree', 'truelove', 'jeans', 'mhd', 'rt', 'mach'],
  },
  {
    id: 'camb-class',
    name: 'CAMB / CLASS',
    domain: 'cosmology',
    domainLabel: 'Cosmology & LSS',
    summary: 'Boltzmann CMB TT/TE/EE/BB, lensing, and matter P(k,z) spectra with massive neutrinos and w0-wa dark energy.',
    citation: 'Lewis, Challinor & Lasenby (2000), ApJ, 538, 473; Blas, Lesgourgues & Tram (2011), JCAP, 07, 034',
    bibtex: `@article{Lewis2000CAMB,
  author  = {Lewis, Antony and Challinor, Anthony and Lasenby, Anthony},
  title   = {Efficient Computation of Cosmic Microwave Background Anisotropies in Closed Friedmann-Robertson-Walker Models},
  journal = {ApJ},
  year    = {2000},
  volume  = {538},
  pages   = {473--476},
  doi     = {10.1086/309179}
}`,
    nativeEngineLabel: 'Rust Boltzmann Solver',
    externalCodeName: 'CAMB / CLASS (camb, classy)',
    upstreamPackage: 'camb',
    upstreamImportProbe: 'camb',
    minUpstreamVersion: '1.5.0',
    supportedInputExtensions: ['.dat', '.csv', '.hdf5'],
    installCmd: 'pip install camb classy',
    canonicalDeckFilename: 'run_camb_class.py',
    supportsPopout: true,
    deepLinkLabId: 'camb-class-toolkit',
    keywords: ['camb', 'class', 'classy', 'boltzmann', 'cmb', 'pk', 'halofit', 'hmcode', 'neutrinos', 'w0wa', 'cosmology'],
  },
  {
    id: 'lenstronomy',
    name: 'lenstronomy',
    domain: 'cosmology',
    domainLabel: 'Strong Gravitational Lensing',
    summary: 'SIE + external shear + NFW subhalo strong lensing maps, critical curves, caustics, and Fermat time-delay H0 cosmography.',
    citation: 'Birrer & Amara (2018), Phys. Dark Univ., 22, 189; Birrer et al. (2021), JOSS, 6(62), 3283',
    bibtex: `@article{Birrer2018Lenstronomy,
  author  = {Birrer, S. and Amara, A.},
  title   = {lenstronomy: Multi-purpose gravitational lens modelling software package},
  journal = {Physics of the Dark Universe},
  year    = {2018},
  volume  = {22},
  pages   = {189-201},
  doi     = {10.1016/j.dark.2018.11.002}
}`,
    nativeEngineLabel: 'Rust SIE + Shear + NFW Lensing',
    externalCodeName: 'lenstronomy (Python)',
    upstreamPackage: 'lenstronomy',
    upstreamImportProbe: 'lenstronomy',
    minUpstreamVersion: '1.11.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install lenstronomy',
    canonicalDeckFilename: 'run_lenstronomy.py',
    supportsPopout: true,
    deepLinkLabId: 'lenstronomy-toolkit',
    keywords: ['lenstronomy', 'strong lensing', 'einstein ring', 'quad quasar', 'sie', 'nfw', 'caustics', 'time delay', 'h0'],
  },
  {
    id: 'xspec',
    name: 'XSPEC / Sherpa',
    domain: 'high-energy',
    domainLabel: 'X-Ray Spectral Fitting',
    summary: 'Composable absorbed thermal, power-law, and disk blackbody X-ray spectral fitting (0.3-10 keV).',
    citation: 'Arnaud (1996), ASPC, 101, 17; Freeman et al. (2001), SPIE, 4477, 76',
    bibtex: `@INPROCEEDINGS{Arnaud1996ASPC..101...17A,
  author    = {{Arnaud}, K. A.},
  title     = "{XSPEC: The First Ten Years}",
  booktitle = {Astronomical Data Analysis Software and Systems V},
  year      = 1996,
  series    = {ASP Conference Series},
  volume    = {101},
  pages     = {17}
}`,
    nativeEngineLabel: 'Rust XSPEC / Sherpa Engine',
    externalCodeName: 'HEASoft XSPEC v12 + CIAO Sherpa',
    upstreamPackage: 'pyxspec',
    upstreamImportProbe: 'xspec',
    minUpstreamVersion: '12.13',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'mamba install -c conda-forge heasoft',
    canonicalDeckFilename: 'xspec_fit.xcm',
    supportsPopout: true,
    deepLinkLabId: 'xspec-toolkit',
    keywords: ['xray', 'x-ray', 'xspec', 'sherpa', 'phabs', 'apec', 'diskbb', 'chandra', 'xmm', 'xrism', 'cstat'],
  },
  {
    id: 'skirt',
    name: 'SKIRT / RADMC-3D',
    domain: 'radiative-transfer',
    domainLabel: '3D Dust Radiative Transfer',
    summary: '3D Monte Carlo dust radiative transfer, attenuation curves, and ALMA continuum maps.',
    citation: 'Camps & Baes (2020), A&C, 31, 100381; Dullemond et al. (2012), ASCL, 1202.015',
    bibtex: `@article{Camps2020A&C....3100381C,
  author  = {Camps, Peter and Baes, Maarten},
  title   = {SKIRT 9: Redesigning an advanced dust radiative transfer code to allow kinematics, line transfer and polarization by aligned dust grains},
  journal = {Astronomy and Computing},
  year    = {2020},
  volume  = {31},
  pages   = {100381},
  doi     = {10.1016/j.ascom.2020.100381}
}`,
    nativeEngineLabel: 'Rust 3D Dust RT Engine',
    externalCodeName: 'SKIRT 9 / RADMC-3D',
    upstreamPackage: 'skirt-pts',
    upstreamImportProbe: 'pts',
    minUpstreamVersion: '9.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'conda install -c conda-forge skirt radmc3d',
    canonicalDeckFilename: 'halosight.ski',
    supportsPopout: true,
    deepLinkLabId: 'skirt-radmc3d-toolkit',
    keywords: ['skirt', 'radmc3d', 'dust', 'radiative transfer', 'sed', 'alma', 'attenuation'],
  },
  {
    id: 'emcee-dynesty',
    name: 'emcee / dynesty',
    domain: 'general',
    domainLabel: 'Bayesian Inference & Statistics',
    summary: 'Affine-invariant ensemble MCMC and dynamic nested sampling for posterior estimation and Bayesian evidence.',
    citation: 'Foreman-Mackey et al. (2013), PASP, 125, 306; Speagle (2020), MNRAS, 493, 3132',
    bibtex: `@article{ForemanMackey2013emcee,
  author  = {Foreman-Mackey, Daniel and Hogg, David W. and Lang, Dustin and Goodman, Jonathan},
  title   = {emcee: The MCMC Hammer},
  journal = {PASP},
  year    = {2013},
  volume  = {125},
  number  = {925},
  pages   = {306},
  doi     = {10.1086/670067}
}`,
    nativeEngineLabel: 'Rust MCMC + Nested Sampler',
    externalCodeName: 'emcee / dynesty',
    upstreamPackage: 'emcee',
    upstreamImportProbe: 'emcee',
    minUpstreamVersion: '3.1.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install emcee dynesty',
    canonicalDeckFilename: 'run_emcee_dynesty.py',
    supportsPopout: true,
    deepLinkLabId: 'emcee-dynesty-toolkit',
    keywords: ['emcee', 'dynesty', 'mcmc', 'nested sampling', 'bayesian', 'evidence', 'corner', 'bayes factor'],
  },
  {
    id: 'arepo-sublink',
    name: 'AREPO / SubLink',
    domain: 'dynamics',
    domainLabel: 'Moving-Mesh Hydro & Merger Trees',
    summary: 'Moving-mesh Voronoi cell distributions, TNG SMBH kinetic vs thermal quenching, and SubLink merger trees with ex-situ assembly.',
    citation: 'Springel (2010), MNRAS, 401, 791; Rodriguez-Gomez et al. (2015), MNRAS, 449, 49; Nelson et al. (2019), ComAC, 6, 2',
    bibtex: `@article{Springel2010Arepo,
  author  = {Springel, V.},
  title   = {E pur si muove: Galilean-invariant cosmological hydrodynamical simulations on a moving mesh},
  journal = {MNRAS},
  year    = {2010},
  volume  = {401},
  pages   = {791},
  doi     = {10.1111/j.1365-2966.2009.15715.x}
}`,
    nativeEngineLabel: 'Rust Voronoi & SubLink Solver',
    externalCodeName: 'AREPO + illustris_python',
    upstreamPackage: 'illustris_python',
    upstreamImportProbe: 'illustris_python',
    minUpstreamVersion: '0.1.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install illustris_python',
    canonicalDeckFilename: 'param_arepo.txt',
    supportsPopout: true,
    deepLinkLabId: 'arepo-sublink-toolkit',
    keywords: ['arepo', 'sublink', 'voronoi', 'moving mesh', 'tng', 'illustris', 'merger tree', 'ex-situ', 'smbh'],
  },
] as const;

export const EXTENDED_TOOLKIT_SPECS: readonly ExternalToolkitSpec[] = [
  {
    id: 'bagpipes',
    name: 'Bagpipes',
    domain: 'sed-sps',
    domainLabel: 'SED & Stellar Populations',
    summary: 'Spectro-photometric galaxy SED fitting with double-power-law and delayed-tau SFHs, nebular emission, and dust.',
    citation: 'Carnall et al. (2018), MNRAS, 480, 4379',
    bibtex: `@article{Carnall2018MNRAS.480.4379C,
  author  = {Carnall, A. C. and McLure, R. J. and Dunlop, J. S. and Davé, R.},
  title   = {Inferring the star formation histories of massive quiescent galaxies with BAGPIPES: evidence for multiple quenching mechanisms},
  journal = {MNRAS},
  year    = {2018},
  volume  = {480},
  number  = {4},
  pages   = {4379--4401},
  doi     = {10.1093/mnras/sty2169}
}`,
    nativeEngineLabel: 'Rust Bagpipes Engine',
    externalCodeName: 'Bagpipes',
    upstreamPackage: 'bagpipes',
    upstreamImportProbe: 'bagpipes',
    minUpstreamVersion: '1.0.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv', '.hdf5'],
    installCmd: 'pip install bagpipes',
    canonicalDeckFilename: 'run_bagpipes.py',
    supportsPopout: true,
    deepLinkLabId: 'bagpipes-toolkit',
    keywords: ['bagpipes', 'sfh', 'sed', 'photometry', 'quenching', 'carnall', 'salim', 'calzetti', 'jwst'],
  },
  {
    id: 'rockstar',
    name: 'ROCKSTAR / Consistent-Trees',
    domain: 'cosmology',
    domainLabel: '6D Halo Finding & Merger Trees',
    summary: '6D phase-space FOF halo and subhalo finder with Consistent-Trees merger-tree MAH.',
    citation: 'Behroozi et al. (2013a,b), ApJ, 762, 109; ApJ, 763, 18',
    bibtex: `@article{Behroozi2013Rockstar,
  author  = {Behroozi, Peter S. and Wechsler, Risa H. and Wu, Hao-Yi},
  title   = {The ROCKSTAR Phase-space Temporal Halo Finder and the Velocity Offsets of Cluster Cores},
  journal = {ApJ},
  year    = {2013},
  volume  = {762},
  number  = {2},
  pages   = {109},
  doi     = {10.1088/0004-637X/762/2/109}
}`,
    nativeEngineLabel: 'Rust 6D Phase-Space FOF',
    externalCodeName: 'ROCKSTAR + Consistent-Trees',
    upstreamPackage: 'ytree',
    upstreamImportProbe: 'ytree',
    minUpstreamVersion: '3.0.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install ytree; mamba install -c conda-forge rockstar',
    canonicalDeckFilename: 'rockstar.cfg',
    supportsPopout: true,
    deepLinkLabId: 'rockstar-toolkit',
    keywords: ['rockstar', 'consistent-trees', 'halo', 'subhalo', 'fof', 'phase-space', 'shmf', 'mah', 'spin', 'nbody'],
  },
  {
    id: 'pynbody-tangos',
    name: 'pynbody / Tangos',
    domain: 'dynamics',
    domainLabel: 'Simulation Halo & Disk Profiling',
    summary: 'Angular-momentum alignment, circularity j_z/j_circ decomposition, radial profiles, and Tangos merger-tree tracks.',
    citation: 'Pontzen et al. (2013), ASCL 1305.002; Pontzen & Tremmel (2018), ApJS, 237, 23',
    bibtex: `@misc{Pontzen2013ascl.soft05002P,
  author       = {Pontzen, Andrew and Roskar, Rok and Stinson, Greg and Woods, Rory},
  title        = {pynbody: N-Body/SPH analysis for python},
  howpublished = {Astrophysics Source Code Library, record ascl:1305.002},
  year         = {2013}
}

@article{Pontzen2018ApJS..237...23P,
  author  = {Pontzen, Andrew and Tremmel, Michael},
  title   = {TANGOS: The Agile Numerical Galaxy Organization System},
  journal = {ApJS},
  year    = {2018},
  volume  = {237},
  number  = {2},
  pages   = {23},
  doi     = {10.3847/1538-4365/aac832}
}`,
    nativeEngineLabel: 'Rust Halo & Disk Profiler',
    externalCodeName: 'pynbody + Tangos',
    upstreamPackage: 'pynbody',
    upstreamImportProbe: 'pynbody',
    minUpstreamVersion: '1.6.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv', '.txt'],
    installCmd: 'pip install pynbody tangos',
    canonicalDeckFilename: 'run_pynbody_tangos.py',
    supportsPopout: true,
    deepLinkLabId: 'pynbody-tangos',
    keywords: ['pynbody', 'tangos', 'halo', 'disk', 'circularity', 'rotation curve', 'toomre', 'merger tree'],
  },
  {
    id: 'galpy-gala',
    name: 'galpy / gala',
    domain: 'dynamics',
    domainLabel: 'Galactic Dynamics & Streams',
    summary:
      'MWPotential2014 + rotating bar 3D orbit integration, Staeckel-fudge actions, and Fardal+15 tidal streams.',
    citation: 'Bovy (2015), ApJS, 216, 29; Price-Whelan (2017), JOSS, 2, 388',
    bibtex: `@article{Bovy2015galpy,
  author  = {Bovy, Jo},
  title   = {galpy: A python Library for Galactic Dynamics},
  journal = {ApJS},
  year    = {2015},
  volume  = {216},
  number  = {2},
  pages   = {29},
  doi     = {10.1088/0067-0049/216/2/29}
}

@article{PriceWhelan2017gala,
  author  = {Price-Whelan, Adrian M.},
  title   = {Gala: A Python package for galactic dynamics},
  journal = {JOSS},
  year    = {2017},
  volume  = {2},
  number  = {18},
  pages   = {388},
  doi     = {10.21105/joss.00388}
}`,
    nativeEngineLabel: 'Rust Symplectic Integrator',
    externalCodeName: 'galpy + gala',
    upstreamPackage: 'galpy',
    upstreamImportProbe: 'galpy',
    minUpstreamVersion: '1.9.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install galpy gala astropy',
    canonicalDeckFilename: 'run_galpy_gala.py',
    supportsPopout: true,
    deepLinkLabId: 'galpy-gala',
    keywords: [
      'galpy',
      'gala',
      'orbit',
      'mwpotential2014',
      'staeckel',
      'action',
      'angle',
      'jacobi',
      'tidal stream',
      'fardal',
      'gd-1',
      'pal5',
      'bar',
    ],
  },
  {
    id: 'galax',
    name: 'galax',
    domain: 'dynamics',
    domainLabel: 'Differentiable Galactic Dynamics',
    summary:
      'Composite Milky Way potentials, symplectic Leapfrog/Yoshida4 orbits, Chen+25/Fardal+15 tidal streams, and forward-mode autodiff gradients.',
    citation: 'Starkman et al. (2024), GalacticDynamics/galax; Chen et al. (2025), ApJS, 276, 32',
    bibtex: `@software{Starkman2024galax,
  author    = {Starkman, Nathaniel and Nibauer, Jacob and Price-Whelan, Adrian M. and Brooks, Lucy},
  title     = {galax: Galactic Dynamics in JAX},
  year      = {2024},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.11553485}
}`,
    nativeEngineLabel: 'Rust Symplectic Dual-Number Engine',
    externalCodeName: 'galax + JAX',
    upstreamPackage: 'galax',
    upstreamImportProbe: 'galax',
    minUpstreamVersion: '0.1.0',
    supportedInputExtensions: ['.csv', '.txt', '.dat'],
    installCmd: 'pip install galax jax diffrax unxt',
    canonicalDeckFilename: 'run_galax.py',
    supportsPopout: true,
    deepLinkLabId: 'galax',
    keywords: [
      'galax',
      'jax',
      'autodiff',
      'jacfwd',
      'yoshida4',
      'leapfrog',
      'symplectic',
      'chen25',
      'fardal15',
      'tidal stream',
      'milky way',
      'nfw',
      'gradient',
    ],
  },
  {
    id: 'colossus',
    name: 'COLOSSUS',
    domain: 'cosmology',
    domainLabel: 'Cosmology & Dark Matter Halos',
    summary: 'Linear P(k), halo mass functions, Diemer & Joyce (2019) c(M, z), and DK14 splashback profiles.',
    citation: 'Diemer (2018), ApJS, 239, 35',
    bibtex: `@article{Diemer2018Colossus,
  author  = {Diemer, Benedikt},
  title   = {COLOSSUS: A Python Toolkit for Cosmology, Large-scale Structure, and Dark Matter Halos},
  journal = {ApJS},
  year    = {2018},
  volume  = {239},
  number  = {2},
  pages   = {35},
  doi     = {10.3847/1538-4365/aaee8c}
}`,
    nativeEngineLabel: 'Rust COLOSSUS Engine',
    externalCodeName: 'COLOSSUS',
    upstreamPackage: 'colossus',
    upstreamImportProbe: 'colossus',
    minUpstreamVersion: '1.3.0',
    supportedInputExtensions: ['.dat', '.csv', '.hdf5'],
    installCmd: 'pip install colossus numpy scipy',
    canonicalDeckFilename: 'run_colossus.py',
    supportsPopout: true,
    deepLinkLabId: 'colossus-toolkit',
    keywords: ['cosmology', 'colossus', 'splashback', 'dk14', 'concentration', 'hmf', 'tinker08', 'despali16', 'diemer19', 'nfw', 'einasto'],
  },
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
    nativeEngineLabel: 'Rust Halo Model Engine',
    externalCodeName: 'halotools + halomod',
    upstreamPackage: 'halotools',
    upstreamImportProbe: 'halotools',
    minUpstreamVersion: '0.8.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install halotools halomod',
    canonicalDeckFilename: 'run_halotools.py',
    supportsPopout: true,
    deepLinkLabId: 'halotools',
    keywords: ['halotools', 'halomod', 'hod', 'zheng07', 'clustering', 'power spectrum', 'wp', 'bias', 'satellite'],
  },
  {
    id: 'powderday',
    name: 'Powderday / Firefly',
    domain: 'radiative-transfer',
    domainLabel: '3D Dust-RT & Spectral Inversion',
    summary:
      'Hydro-snapshot (FIRE-2/TNG/GIZMO) FSPS stellar+nebular SED assignment, 3D dust radiative equilibrium T_dust(r), UV/Optical/JWST/ALMA mock imaging, and Firefly full-spectrum chi^2 stellar population inversion.',
    citation: 'Narayanan et al. (2021), ApJS, 252, 12; Wilkinson et al. (2017), MNRAS, 472, 4297',
    bibtex: `@article{Narayanan2021Powderday,
  author  = {{Narayanan}, Desika and {Turk}, Matthew J. and {Robitaille}, Thomas and others},
  title   = {{POWDERDAY: Dust Radiative Transfer for Galaxy Simulations}},
  journal = {ApJS},
  year    = {2021},
  volume  = {252},
  pages   = {12},
  doi     = {10.3847/1538-4365/abc487}
}
@article{Wilkinson2017Firefly,
  author  = {{Wilkinson}, David M. and {Maraston}, Claudia and {Goddard}, Daniel and {Thomas}, Daniel and {Parikh}, Taniya},
  title   = {{FIREFLY (Fitting IteRativEly For Likelihood analYsis): a full spectral fitting code}},
  journal = {MNRAS},
  year    = {2017},
  volume  = {472},
  pages   = {4297--4326},
  doi     = {10.1093/mnras/stx2215}
}`,
    nativeEngineLabel: 'Rust 3D Dust-RT + Firefly NNLS',
    externalCodeName: 'Powderday / Firefly',
    upstreamPackage: 'powderday',
    upstreamImportProbe: 'powderday',
    minUpstreamVersion: '0.2.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.fits', '.dat', '.csv'],
    installCmd: 'pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion',
    canonicalDeckFilename: 'run_powderday_firefly.py',
    supportsPopout: true,
    deepLinkLabId: 'powderday',
    keywords: [
      'powderday',
      'firefly',
      'dust',
      'radiative transfer',
      'fsps',
      'fire2',
      'tng',
      'gizmo',
      'jwst',
      'alma',
      'pah',
      'sed',
      'inversion',
    ],
  },
  {
    id: 'halox',
    name: 'halox (JAX HMF)',
    domain: 'cosmology',
    domainLabel: 'Differentiable Halo Model',
    summary: 'Differentiable Tinker+08/10 HMF dn/dlnM, linear bias b(M, z), Eisenstein-Hu P(k), Diemer-Joyce / Dutton-Maccio c(M, z), and autodiff cosmological sensitivities.',
    citation: 'Tinker et al. (2008), ApJ, 688, 709; Tinker et al. (2010), ApJ, 724, 878; Keruzore (halox)',
    bibtex: `@article{Tinker2008HMF,
  author  = {Tinker, Jeremy and Kravtsov, Andrey V. and Klypin, Anatoly and Abazajian, Kevork and Warren, Michael and Yepes, Gustavo and Gottlober, Stefan and Holz, Daniel E.},
  title   = {Toward a Halo Mass Function for Precision Cosmology: The Limits of Universality},
  journal = {ApJ},
  year    = {2008},
  volume  = {688},
  pages   = {709--728},
  doi     = {10.1086/591439}
}`,
    nativeEngineLabel: 'Rust Forward-Mode Autodiff',
    externalCodeName: 'halox + JAX',
    upstreamPackage: 'halox',
    upstreamImportProbe: 'halox',
    minUpstreamVersion: '0.1.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install jax jaxlib halox',
    canonicalDeckFilename: 'run_halox.py',
    supportsPopout: true,
    deepLinkLabId: 'halox',
    keywords: ['halox', 'jax', 'autodiff', 'hmf', 'tinker08', 'tinker10', 'bias', 'concentration', 'diemer19', 'dutton14', 'sigma8', 'omega_m', 'sensitivity'],
  },
  {
    id: 'dsps',
    name: 'DSPS / Diffstar',
    domain: 'sed-sps',
    domainLabel: 'Differentiable Stellar Population Synthesis',
    summary: 'Differentiable Diffstar SFH(t), SSP convolution across Z(t), Calzetti/Charlot-Fall dust, JWST/HST/SDSS/LSST AB photometry, and analytic gradients.',
    citation: 'Hearin et al. (2023), MNRAS, 521, 1741; Alarcon et al. (2023), MNRAS, 518, 562',
    bibtex: `@article{Hearin2023DSPS,
  author  = {Hearin, Andrew P. and Chaves-Montero, Jon{\\'a}s and Alarcon, Alex and Becker, Matthew R. and Benson, Andrew},
  title   = {Differentiable stellar population synthesis with DSPS},
  journal = {MNRAS},
  year    = {2023},
  volume  = {521},
  number  = {2},
  pages   = {1741-1756},
  doi     = {10.1093/mnras/stad456}
}`,
    nativeEngineLabel: 'Rust DSPS/Diffstar Autodiff Engine',
    externalCodeName: 'DSPS / Diffstar (JAX)',
    upstreamPackage: 'dsps',
    upstreamImportProbe: 'dsps',
    minUpstreamVersion: '0.3.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install dsps diffstar jax jaxlib',
    canonicalDeckFilename: 'run_dsps.py',
    supportsPopout: true,
    deepLinkLabId: 'dsps',
    keywords: ['dsps', 'diffstar', 'sps', 'sed', 'sfh', 'jax', 'autodiff', 'calzetti', 'charlot-fall', 'dust', 'jwst', 'hst', 'sdss', 'lsst', 'photometry', 'quenching'],
  },
  {
    id: 'rebound',
    name: 'REBOUND',
    domain: 'dynamics',
    domainLabel: 'Symplectic N-Body Dynamics',
    summary:
      'WHFast and Velocity-Verlet symplectic N-body integration with energy conservation, orbital elements, and MEGNO chaos diagnostics.',
    citation: 'Rein & Liu (2012), A&A, 537, A128; Rein & Tamayo (2015), MNRAS, 452, 376',
    bibtex: `@article{Rein2012AA...537A.128R,
  author  = {Rein, Hanno and Liu, Shang-Fei},
  title   = {REBOUND: an open-source multi-purpose N-body code for collisional dynamics},
  journal = {A&A},
  year    = {2012},
  volume  = {537},
  pages   = {A128},
  doi     = {10.1051/0004-6361/201118085}
}`,
    nativeEngineLabel: 'Rust WHFast & Verlet',
    externalCodeName: 'REBOUND (C99 / Python)',
    upstreamPackage: 'rebound',
    upstreamImportProbe: 'rebound',
    minUpstreamVersion: '4.0.0',
    supportedInputExtensions: ['.dat', '.csv', '.hdf5', '.h5'],
    installCmd: 'pip install rebound',
    canonicalDeckFilename: 'run_rebound.py',
    supportsPopout: true,
    deepLinkLabId: 'rebound-toolkit',
    keywords: [
      'rebound',
      'n-body',
      'symplectic',
      'whfast',
      'verlet',
      'kozai',
      'lidov',
      'megno',
      'chaos',
      'exoplanet',
      'smbh',
      'orbits',
    ],
  },
  {
    id: 'athena',
    name: 'Athena++ / PLUTO',
    domain: 'dynamics',
    domainLabel: 'Grid MHD Simulations',
    summary: 'Conservative 1D/2D finite-volume HLL and HLLD MHD shock, blast, and shear-layer studio.',
    citation: 'Stone et al. (2020), ApJS, 249, 4; Mignone et al. (2007), ApJS, 170, 228',
    bibtex: `@article{Stone2020AthenaPP,
  author  = {Stone, James M. and Tomida, Kengo and White, Christopher J. and Felker, Kyle G.},
  title   = {The Athena++ Adaptive Mesh Refinement Framework: Design and Magnetohydrodynamic Solvers},
  journal = {ApJS},
  year    = {2020},
  volume  = {249},
  number  = {1},
  pages   = {4},
  doi     = {10.3847/1538-4365/ab929b}
}`,
    nativeEngineLabel: 'Rust FV-MHD Solver',
    externalCodeName: 'Athena++ / PLUTO',
    upstreamPackage: 'athena-read',
    upstreamImportProbe: 'athena_read',
    minUpstreamVersion: '0.1.0',
    supportedInputExtensions: ['.athdf', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'git clone https://github.com/PrincetonUniversity/athena.git',
    canonicalDeckFilename: 'athinput.mhd',
    supportsPopout: true,
    deepLinkLabId: 'athena',
    keywords: ['athena', 'athena++', 'pluto', 'mhd', 'hlld', 'hll', 'sod', 'brio-wu', 'sedov', 'kelvin-helmholtz'],
  },
  {
    id: 'phoebe',
    name: 'PHOEBE',
    domain: 'time-domain',
    domainLabel: 'Eclipsing Binaries & RVs',
    summary: 'Roche-potential eclipsing binary light curves, quadratic limb darkening, and Keplerian RVs.',
    citation: 'Prsa et al. (2016), ApJS, 227, 29; Conroy et al. (2020), ApJS, 250, 34',
    bibtex: `@article{Prsa2016PHOEBE,
  author  = {Prsa, Andrej and Conroy, Kyle E. and Horvat, Martin and Pablo, Herbert and Kochoska, Angela and Bloemen, Steven and Giammarco, Joe and Hambleton, Kelly M. and Degroote, Pieter},
  title   = {Physics of Eclipsing Binaries. II. Toward the Increased Model Fidelity},
  journal = {ApJS},
  year    = {2016},
  volume  = {227},
  number  = {2},
  pages   = {29},
  doi     = {10.3847/1538-4365/227/2/29}
}`,
    nativeEngineLabel: 'Rust Roche & LC/RV Engine',
    externalCodeName: 'PHOEBE 2',
    upstreamPackage: 'phoebe',
    upstreamImportProbe: 'phoebe',
    minUpstreamVersion: '2.4.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'pip install phoebe',
    canonicalDeckFilename: 'run_phoebe.py',
    supportsPopout: true,
    deepLinkLabId: 'phoebe',
    keywords: ['phoebe', 'eclipsing binary', 'roche', 'light curve', 'radial velocity', 'algol', 'w uma'],
  },
  {
    id: 'gizmo-fire',
    name: 'GIZMO / FIRE-2',
    domain: 'dynamics',
    domainLabel: 'Feedback & Outflow',
    summary: 'Bursty SFH, feedback loading, multiphase CGM outflow profiles, and KS depletion diagnostics.',
    citation: 'Hopkins (2015), MNRAS, 450, 53; Wetzel et al. (2023), ApJS, 265, 44',
    bibtex: `@article{Wetzel2023FIRE2DR1,
  author  = {Wetzel, Andrew and Hayward, Christopher C. and Sanderson, Robyn E. and Hopkins, Philip F.},
  title   = {Public Data Release of the FIRE-2 Cosmological Zoom-in Simulations of Galaxy Formation},
  journal = {ApJS},
  year    = {2023},
  volume  = {265},
  number  = {2},
  pages   = {44},
  doi     = {10.3847/1538-4365/acb99a}
}`,
    nativeEngineLabel: 'Rust FIRE-2 Engine',
    externalCodeName: 'gizmo_analysis + fire_studio',
    upstreamPackage: 'gizmo_analysis',
    upstreamImportProbe: 'gizmo_analysis',
    minUpstreamVersion: '0.1.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install gizmo_analysis fire_studio h5py',
    canonicalDeckFilename: 'run_gizmo_analysis.py',
    supportsPopout: true,
    deepLinkLabId: 'gizmo-fire',
    keywords: ['gizmo', 'fire', 'fire-2', 'outflow', 'feedback', 'sfh', 'cgm', 'wetzel', 'hopkins'],
  },
  {
    id: 'mesa',
    name: 'MESA',
    domain: 'sed-sps',
    domainLabel: '1D Stellar Evolution',
    summary: '1D stellar evolution tracks, Kippenhahn interior zones, and core thermodynamics.',
    citation: 'Paxton et al. (2011, 2019), ApJS, 192, 3; 243, 10',
    bibtex: `@article{Paxton2011Mesa,
  author  = {Paxton, Bill and Bildsten, Lars and Dotter, Aaron and Herwig, Falk and Lesaffre, Pierre and Timmes, Frank},
  title   = {Modules for Experiments in Stellar Astrophysics (MESA)},
  journal = {ApJS},
  year    = {2011},
  volume  = {192},
  number  = {1},
  pages   = {3},
  doi     = {10.1088/0067-0049/192/1/3}
}`,
    nativeEngineLabel: 'Rust Stellar Track Solver',
    externalCodeName: 'MESA r24.08 + py_mesa_reader',
    upstreamPackage: 'mesa_reader',
    upstreamImportProbe: 'mesa_reader',
    minUpstreamVersion: '0.3.0',
    supportedInputExtensions: ['.dat', '.csv', '.hdf5'],
    installCmd: 'pip install mesa_reader',
    canonicalDeckFilename: 'inlist_project',
    supportsPopout: true,
    deepLinkLabId: 'mesa',
    keywords: ['mesa', 'stellar evolution', 'kippenhahn', 'hr diagram', 'overshooting', 'wind', 'reimers', 'dutch'],
  },
  {
    id: 'swift',
    name: 'SWIFT / swiftsimio',
    domain: 'cosmology',
    domainLabel: 'Cosmological SPH Simulations',
    summary:
      'EAGLE-XL, COLIBRE, and FLAMINGO halo baryon fractions, GSMF, cosmic SFRD(z), and SPHENIX gas-phase diagnostics.',
    citation: 'Schaller et al. (2024), MNRAS, 530, 2378; Borrow & Borrisov (2020), JOSS, 5, 2430',
    bibtex: `@article{Schaller2024SWIFT,
  author  = {Schaller, Matthieu and Borrow, Josh and Draper, Peter W. and others},
  title   = {SWIFT: A modern highly-parallel gravity and smoothed particle hydrodynamics solver for astrophysical and cosmological applications},
  journal = {MNRAS},
  year    = {2024},
  volume  = {530},
  number  = {2},
  pages   = {2378--2419},
  doi     = {10.1093/mnras/stae922}
}`,
    nativeEngineLabel: 'Rust SWIFT SPH Core',
    externalCodeName: 'SWIFT + swiftsimio',
    upstreamPackage: 'swiftsimio',
    upstreamImportProbe: 'swiftsimio',
    minUpstreamVersion: '9.0.0',
    supportedInputExtensions: ['.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install swiftsimio',
    canonicalDeckFilename: 'run_swiftsimio.py',
    supportsPopout: true,
    deepLinkLabId: 'swift',
    keywords: [
      'swift',
      'swiftsimio',
      'velociraptor',
      'soap',
      'eagle-xl',
      'colibre',
      'flamingo',
      'sph',
      'sphenix',
      'baryon fraction',
      'gsmf',
      'sfrd',
    ],
  },
  {
    id: 'grizli',
    name: 'grizli (JWST/HST Slitless Grism)',
    domain: 'synthetic-spectra',
    domainLabel: 'JWST/HST Slitless Grism Spectroscopy',
    summary:
      'Synthetic forward model (not upstream grizli) for JWST NIRISS (GR150R/C), NIRCam WFSS and HST WFC3 (G102/G141): multi-PA 2D grism beams, contamination subtraction, template p(z) fit and line fluxes measured from the fit, plus a run_grizli.py export for real beams.',
    citation: 'Brammer (2019), ASCL 1905.001 (gbrammer/grizli); Brammer & Matharu (2021), Zenodo',
    bibtex: `@software{Brammer2019grizli,
  author    = {Brammer, Gabriel},
  title     = {Grizli: Grism redshift and line analysis software},
  year      = {2019},
  publisher = {Astrophysics Source Code Library},
  eid       = {ascl:1905.001},
  url       = {https://github.com/gbrammer/grizli}
}`,
    nativeEngineLabel: 'Rust JWST/HST Grism Core',
    externalCodeName: 'grizli (gbrammer/grizli)',
    upstreamPackage: 'grizli',
    upstreamImportProbe: 'grizli',
    minUpstreamVersion: '1.9.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'pip install grizli astropy eazy',
    canonicalDeckFilename: 'run_grizli.py',
    supportsPopout: true,
    deepLinkLabId: 'grizli',
    keywords: [
      'grizli',
      'jwst',
      'hst',
      'niriss',
      'gr150r',
      'gr150c',
      'nircam',
      'wfss',
      'wfc3',
      'g102',
      'g141',
      'grism',
      'slitless',
      'contamination',
      'pz',
      'line-map',
      'brammer',
    ],
  },
  {
    id: 'rbcodes',
    name: 'rbcodes',
    domain: 'absorption-lines',
    domainLabel: 'CGM Absorption Spectroscopy',
    summary:
      'Interactive Legendre/Chebyshev continuum fitting with sigma-clipping, velocity-window equivalent width W_r, AODM log10 N, centroid velocity, and v_90 kinematics.',
    citation: 'Bordoloi et al. (2022), rongmon/rbcodes; Savage & Sembach (1991), ApJ, 379, 245',
    bibtex: `@misc{Bordoloi2022rbcodes,
  author       = {Bordoloi, Rongmon and Clark, Andrew and Tejos, Nicolas},
  title        = {rbcodes: Python tools for absorption line spectroscopy of the CGM and IGM},
  howpublished = {GitHub Repository, \\url{https://github.com/rongmon/rbcodes}},
  year         = {2022}
}`,
    nativeEngineLabel: 'Rust rbcodes Engine',
    externalCodeName: 'rongmon/rbcodes',
    upstreamPackage: 'rbcodes',
    upstreamImportProbe: 'rbcodes',
    minUpstreamVersion: '0.1.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install git+https://github.com/rongmon/rbcodes.git',
    canonicalDeckFilename: 'run_rbcodes.py',
    supportsPopout: true,
    deepLinkLabId: 'rbcodes',
    keywords: [
      'rbcodes',
      'rb_spec',
      'bordoloi',
      'continuum',
      'legendre',
      'chebyshev',
      'aodm',
      'equivalent width',
      'v90',
      'cos',
      'hires',
      'uves',
      'muse',
      'jwst',
      'cgm',
    ],
  },
  {
    id: 'msaexp',
    name: 'msaexp (JWST NIRSpec MSA)',
    domain: 'synthetic-spectra',
    domainLabel: 'JWST NIRSpec MSA Spectroscopy',
    summary:
      'JWST NIRSpec MSA PRISM/G140M/G235M/G395M optimal 1D extraction, wavelength-dependent LSF R(lambda), spline+line redshift fitting (z = 0 to 15), and Balmer decrement E(B-V).',
    citation: 'Brammer (2022), Zenodo (gbrammer/msaexp); Jakobsen et al. (2022), A&A, 661, A80',
    bibtex: `@software{Brammer2022msaexp,
  author    = {Brammer, Gabriel},
  title     = {msaexp: NIRSpec analysis tools},
  year      = {2022},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.7299500},
  url       = {https://github.com/gbrammer/msaexp}
}`,
    nativeEngineLabel: 'Rust JWST NIRSpec MSA Core',
    externalCodeName: 'msaexp (gbrammer/msaexp)',
    upstreamPackage: 'msaexp',
    upstreamImportProbe: 'msaexp',
    minUpstreamVersion: '0.7.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'pip install msaexp astropy',
    canonicalDeckFilename: 'run_msaexp.py',
    supportsPopout: true,
    deepLinkLabId: 'msaexp',
    keywords: [
      'msaexp',
      'jwst',
      'nirspec',
      'msa',
      'prism',
      'g140m',
      'g235m',
      'g395m',
      'redshift',
      'z_spec',
      'balmer',
      'brammer',
      'oiii',
      'lya',
      'pa-alpha',
    ],
  },
  {
    id: 'pyigm',
    name: 'pyigm',
    domain: 'absorption-lines',
    domainLabel: 'IGM & CGM Statistics',
    summary: 'H I column density distribution f(N_HI, X), cosmic incidence l(z) for pLLS/LLS/DLA, Worseck+14 mean free path, and radial CGM covering fraction.',
    citation: 'Prochaska et al. (2017), pyigm/pyigm; Prochaska et al. (2014), MNRAS, 438, 476; Inoue et al. (2014), MNRAS, 442, 1805',
    bibtex: `@misc{Prochaska2017pyigm,
  author  = {Prochaska, J. Xavier and Tejos, Nicolas and Werk, Jessica K. and Burchett, Joseph N. and Fumagalli, Michele},
  title   = {pyigm/pyigm: Software for the Analysis of the Intergalactic and Circumgalactic Medium},
  year    = {2017},
  doi     = {10.5281/zenodo.1045480}
}`,
    nativeEngineLabel: 'Rust IGM/CGM CDDF & Covering Engine',
    externalCodeName: 'pyigm (IGM / CGM)',
    upstreamPackage: 'pyigm',
    upstreamImportProbe: 'pyigm',
    minUpstreamVersion: '0.1.dev0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install git+https://github.com/pyigm/pyigm.git linetools astropy',
    canonicalDeckFilename: 'run_pyigm.py',
    supportsPopout: true,
    deepLinkLabId: 'pyigm',
    keywords: ['pyigm', 'igm', 'cgm', 'cddf', 'lls', 'plls', 'dla', 'mean free path', 'worseck', 'inoue', 'prochaska', 'cos-halos', 'covering fraction'],
  },
  {
    id: 'pianistpy',
    name: 'PIANISTpy',
    domain: 'dynamics',
    domainLabel: 'Anisotropic Halo ICs',
    summary:
      'Spherical velocity-anisotropic equilibrium halos (Osipkov-Merritt & Cuddeford) with a radial density taper, Eddington DF f(E,L), LOS dispersion, and seeded N-body ICs.',
    citation: 'Chiang, van den Bosch & Schive (2026), arXiv:2610.28758; Binney & Tremaine (2008); Cuddeford (1991), MNRAS, 253, 414',
    bibtex: `@article{Chiang2026PIANISTpy,
  author        = {Chiang, Barry T. and van den Bosch, Frank C. and Schive, Hsi-Yu},
  title         = {{PIANISTpy}: A JAX-based Python package for velocity-anisotropic astrophysical equilibrium models},
  journal       = {arXiv e-prints},
  year          = {2026},
  eprint        = {2610.28758},
  archivePrefix = {arXiv},
  doi           = {10.48550/arXiv.2610.28758},
  url           = {https://github.com/barrytchiang/PIANISTpy}
}`,
    nativeEngineLabel: 'Rust Anisotropic DF & IC Solver',
    externalCodeName: 'PIANISTpy + JAX',
    upstreamPackage: 'pianistpy',
    upstreamImportProbe: 'pianistpy',
    minUpstreamVersion: '0.1.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'pip install pianistpy',
    canonicalDeckFilename: 'run_pianistpy.py',
    supportsPopout: true,
    deepLinkLabId: 'pianistpy',
    keywords: [
      'pianistpy',
      'anisotropy',
      'osipkov-merritt',
      'cuddeford',
      'eddington',
      'distribution function',
      'n-body',
      'initial conditions',
      'virial',
      'jeans',
      'nfw',
      'hernquist',
      'dehnen',
      'plummer',
    ],
  },
  {
    id: 'agama',
    name: 'Agama',
    domain: 'dynamics',
    domainLabel: 'Action-Angle Galactic Dynamics',
    summary:
      'Staeckel-fudge action-angle computation (J_r, J_z, J_phi), DoublePowerLaw & QuasiIsothermal f(J), iterative self-consistent bulge+disk+halo models, and seeded mock stars.',
    citation: 'Vasiliev (2019), MNRAS, 482, 1525; Binney (2012), MNRAS, 426, 1324; Posti et al. (2015), MNRAS, 447, 3060',
    bibtex: `@article{Vasiliev2019Agama,
  author  = {Vasiliev, Eugene},
  title   = {AGAMA: Action-based galaxy modelling architecture},
  journal = {MNRAS},
  year    = {2019},
  volume  = {482},
  number  = {2},
  pages   = {1525--1544},
  doi     = {10.1093/mnras/sty2672}
}`,
    nativeEngineLabel: 'Rust Staeckel-Fudge & f(J) Solver',
    externalCodeName: 'Agama (Oxford Galactic Dynamics)',
    upstreamPackage: 'agama',
    upstreamImportProbe: 'agama',
    minUpstreamVersion: '1.0.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install agama numpy scipy',
    canonicalDeckFilename: 'run_agama.py',
    supportsPopout: true,
    deepLinkLabId: 'agama',
    keywords: [
      'agama',
      'vasiliev',
      'action',
      'angle',
      'staeckel',
      'fudge',
      'doublepowerlaw',
      'quasiisothermal',
      'distribution function',
      'self-consistent',
      'rotation curve',
      'velocity ellipsoid',
      'bulge',
      'disk',
      'halo',
    ],
  },
  {
    id: 'linetools',
    name: 'linetools',
    domain: 'absorption-lines',
    domainLabel: 'CGM Absorption Line Analysis',
    summary:
      'Morton 2003 / Cashman+17 UV & optical atomic transition catalog, velocity slicing, AODM column densities, rest-frame equivalent width, and multi-ion CGM AbsSystem builder.',
    citation: 'Prochaska et al. (2017), Zenodo 1036773; Morton (2003), ApJS, 149, 205; Cashman et al. (2017), ApJS, 230, 8',
    bibtex: `@software{Prochaska2017linetools,
  author    = {Prochaska, J. Xavier and Tejos, Nicolas and Crighton, Neil and Burchett, Joseph and Tuo-Ji and Murphy, Michael T. and O'Meara, John M. and Fumagalli, Michele},
  title     = {linetools/linetools: Release v0.3},
  year      = {2017},
  publisher = {Zenodo},
  doi       = {10.5281/zenodo.1036773}
}`,
    nativeEngineLabel: 'Rust AODM & LineList Core',
    externalCodeName: 'pypeit/linetools + Astropy',
    upstreamPackage: 'linetools',
    upstreamImportProbe: 'linetools',
    minUpstreamVersion: '0.3.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install linetools astropy',
    canonicalDeckFilename: 'run_linetools.py',
    supportsPopout: true,
    deepLinkLabId: 'linetools',
    keywords: [
      'linetools',
      'morton',
      'cashman',
      'aodm',
      'equivalent width',
      'velocity stack',
      'abssystem',
      'cgm',
      'igm',
      'dla',
      'doublet',
    ],
  },
  {
    id: 'rascas',
    name: 'RASCAS / COLT',
    domain: 'radiative-transfer',
    domainLabel: 'Resonant-Line MCRT & Mock IFU',
    summary:
      'Cosmological resonant-line Monte Carlo radiative transfer (Lyα, Mg II, C IV) for CGM emission halos, mock MUSE & KCWI 3D IFU cubes, moment maps, blue/red peak asymmetry, and escape fraction f_esc.',
    citation: 'Michel-Dansac et al. (2020), A&A, 635, A154; Smith et al. (2015), MNRAS, 449, 4336',
    bibtex: `@article{MichelDansac2020RASCAS,
  author  = {Michel-Dansac, L{\\'e}o and Blaizot, J{\\'e}r{\\'e}my and Garel, Thibault and Verhamme, Anne and Kimm, Taysun and Trebitsch, Maxime},
  title   = {RASCAS: RAdiation SCattering in Astrophysical Simulations},
  journal = {Astronomy \\& Astrophysics},
  year    = {2020},
  volume  = {635},
  pages   = {A154},
  doi     = {10.1051/0004-6361/201834961}
}`,
    nativeEngineLabel: 'Rust Resonant MCRT & IFU Core',
    externalCodeName: 'RASCAS / COLT + MPDAF',
    upstreamPackage: 'rascas',
    upstreamImportProbe: 'rascas',
    minUpstreamVersion: '1.0.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'git clone https://github.com/rascas-team/rascas && pip install mpdaf astropy',
    canonicalDeckFilename: 'run_rascas_colt.py',
    supportsPopout: true,
    deepLinkLabId: 'rascas',
    keywords: [
      'rascas',
      'colt',
      'mcrt',
      'lya',
      'lyman-alpha',
      'mgii',
      'civ',
      'muse',
      'kcwi',
      'ifu',
      'escape fraction',
      'cgm halo',
    ],
  },
  {
    id: 'smart',
    name: 'SMART',
    domain: 'sed-sps',
    domainLabel: 'SED & Stellar Populations',
    summary:
      'Bayesian MCMC radiative-transfer SED fitter for JWST-era galaxies (z = 0..15): starburst, AGN torus, and cirrus-host decomposition across NIRCam, MIRI, HST, and ALMA bands.',
    citation: 'Varnava & Efstathiou (2024), MNRAS, 531, 2304; Efstathiou et al. (2022), MNRAS, 512, 5183',
    bibtex: `@article{Varnava2024SMART,
  author  = {Varnava, Charalambia and Efstathiou, Andreas},
  title   = {SMART: spectral energy distributions Markov chain analysis with radiative transfer models},
  journal = {MNRAS},
  year    = {2024},
  volume  = {531},
  pages   = {2304--2329},
  doi     = {10.1093/mnras/stae1141}
}`,
    nativeEngineLabel: 'Rust RT-SED + Ensemble MCMC Core',
    externalCodeName: 'ch-var/SMART + emcee',
    upstreamPackage: 'smart',
    upstreamImportProbe: 'smart',
    minUpstreamVersion: '1.0.0',
    supportedInputExtensions: ['.fits', '.dat', '.csv'],
    installCmd: 'No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI)',
    canonicalDeckFilename: 'run_smart.py',
    supportsPopout: true,
    deepLinkLabId: 'smart',
    keywords: [
      'smart',
      'jwst',
      'nircam',
      'miri',
      'alma',
      'radiative transfer',
      'sed',
      'mcmc',
      'agn torus',
      'starburst',
      'cirrus',
      'silicate',
      'cygnus',
    ],
  },
  {
    id: 'galapy',
    name: 'GalaPy',
    domain: 'sed-sps',
    domainLabel: 'Panchromatic UV-to-Radio SED Modeling',
    summary:
      'In-situ, delayed-exponential, and log-normal SFHs with two-component Charlot & Fall (2000) birth-cloud + diffuse ISM dust attenuation, energy-balanced MBB + PAH FIR/sub-mm re-emission, and free-free + synchrotron radio continuum.',
    citation: 'Ronconi et al. (2024), A&A, 685, A161; Charlot & Fall (2000), ApJ, 539, 718; Pantoni et al. (2019), ApJ, 880, 129',
    bibtex: `@article{Ronconi2024galapy,
  author  = {{Ronconi}, T. and {Lapi}, A. and {Torsello}, M. and {Bressan}, A. and {Donevski}, D. and {Pantoni}, L. and {Behiri}, M. and {Boco}, L. and {Cimatti}, A. and {D'Amato}, Q. and {Danese}, L. and {Giulietti}, M. and {Perrotta}, F. and {Silva}, L. and {Talia}, M. and {Massardi}, M.},
  title   = {{GalaPy: A highly optimised C++/Python spectral modelling tool for galaxies}},
  journal = {Astronomy \\& Astrophysics},
  year    = {2024},
  volume  = {685},
  pages   = {A161},
  doi     = {10.1051/0004-6361/202346978}
}`,
    nativeEngineLabel: 'Rust Panchromatic SED & Dust Core',
    externalCodeName: 'TommasoRonconi/galapy + Astropy',
    upstreamPackage: 'galapy-fit',
    upstreamImportProbe: 'galapy',
    minUpstreamVersion: '1.0.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'pip install galapy-fit astropy',
    canonicalDeckFilename: 'run_galapy.py',
    supportsPopout: true,
    deepLinkLabId: 'galapy',
    keywords: [
      'galapy',
      'panchromatic',
      'sed',
      'charlot fall',
      'birth cloud',
      'diffuse ism',
      'energy balance',
      'modified blackbody',
      'pah',
      'synchrotron',
      'free-free',
      'radio',
      'dsfg',
      'sub-mm',
    ],
  },
  {
    id: 'thor',
    name: 'THOR',
    domain: 'radiative-transfer',
    domainLabel: 'Voronoi Resonant-Line MCRT',
    summary:
      'Byrohl & Nelson GPU/MPI Voronoi Monte Carlo radiative transfer for Ly-α, Mg II 2796/2803, and C IV 1548/1551 CGM halos with core-skipping, f_esc, emergent double-peaked spectra, and SB(r).',
    citation: 'Byrohl & Nelson (2026), A&A, arXiv:2507.11603; Byrohl et al. (2021), MNRAS, 506, 5129',
    bibtex: `@ARTICLE{Byrohl2026,
  author  = {{Byrohl}, Chris and {Nelson}, Dylan},
  title   = "{THOR: A GPU-accelerated and MPI-parallel radiative transfer code}",
  journal = {\\aap},
  year    = 2026,
  doi     = {10.1051/0004-6361/202556517},
  eprint  = {2507.11603}
}`,
    nativeEngineLabel: 'Rust Voronoi MCRT Core',
    externalCodeName: 'THOR (Byrohl & Nelson) GPU/MPI MCRT',
    upstreamPackage: 'thor',
    upstreamImportProbe: 'thor',
    minUpstreamVersion: '1.0.0',
    supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
    installCmd: 'git clone https://github.com/cbyrohl/thor && pip install numpy h5py',
    canonicalDeckFilename: 'run_thor_mcrt.py',
    supportsPopout: true,
    deepLinkLabId: 'thor',
    keywords: [
      'thor',
      'byrohl',
      'nelson',
      'voronoi',
      'mcrt',
      'lya',
      'lyman',
      'mgii',
      'civ',
      'resonant',
      'radiative transfer',
      'f_esc',
      'surface brightness',
    ],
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


export function normalizeToolkitId(raw: string | null | undefined): string | null {
  const canonical = normalizeKnownToolkitId(raw);
  return canonical && registryMap.has(canonical) ? canonical : null;
}

export function getToolkitRegistry(): readonly ExternalToolkitSpec[] {
  return Array.from(registryMap.values());
}

export function getToolkitById(id: string | null | undefined): ExternalToolkitSpec | null {
  const normalized = normalizeToolkitId(id);
  if (!normalized) return null;
  return registryMap.get(normalized) ?? null;
}

const MAX_TOOLKIT_ID_LENGTH = 128;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const VALID_TOOLKIT_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
const FORBIDDEN_TOOLKIT_KEYS: ReadonlySet<string> = new Set([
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

export function registerToolkitSpec(spec: ExternalToolkitSpec): ExternalToolkitSpec {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !Object.hasOwn(spec, 'id') ||
    typeof spec.id !== 'string'
  ) {
    throw new Error('Invalid toolkit spec: expected an object with a string id');
  }
  if (CONTROL_CHAR_RE.test(spec.id)) {
    throw new Error(`Invalid toolkit id "${spec.id}": must match /^[a-z0-9][a-z0-9_-]*$/`);
  }
  const cleanedId = spec.id.trim().toLowerCase();
  if (!cleanedId || cleanedId.length > MAX_TOOLKIT_ID_LENGTH || !VALID_TOOLKIT_ID_RE.test(cleanedId)) {
    throw new Error(`Invalid toolkit id "${spec.id}": must match /^[a-z0-9][a-z0-9_-]*$/`);
  }
  if (FORBIDDEN_TOOLKIT_KEYS.has(cleanedId)) {
    throw new Error(`Invalid toolkit id "${spec.id}": reserved prototype key`);
  }
  const normalized: ExternalToolkitSpec = {
    ...spec,
    id: cleanedId,
  };
  registryMap.set(cleanedId, normalized);
  registerKnownToolkitId(cleanedId);
  return normalized;
}

export function unregisterToolkitSpec(id: string): boolean {
  if (typeof id !== 'string' || CONTROL_CHAR_RE.test(id)) return false;
  const cleaned = id.trim().toLowerCase();
  if (!cleaned || cleaned.length > MAX_TOOLKIT_ID_LENGTH || FORBIDDEN_TOOLKIT_KEYS.has(cleaned)) {
    return false;
  }
  unregisterKnownToolkitId(cleaned);
  return registryMap.delete(cleaned);
}

export function resetToolkitRegistry(): void {
  registryMap.clear();
  resetKnownToolkitIds();
  seedFlagshipToolkits();
}

export function filterToolkitSpecs(
  query: string,
  domain?: ToolkitDomain | 'all',
  specs: readonly ExternalToolkitSpec[] = getToolkitRegistry(),
): ExternalToolkitSpec[] {
  const pool = Array.isArray(specs) ? specs : [];
  const normalizedQuery = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const tokens = normalizedQuery.length > 0 ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  const seenIds = new Set<string>();
  const out: ExternalToolkitSpec[] = [];
  for (const spec of pool) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
    const rawId = typeof spec.id === 'string' ? spec.id.trim().toLowerCase() : '';
    if (rawId) {
      if (seenIds.has(rawId)) continue;
      seenIds.add(rawId);
    }
    if (domain && domain !== 'all' && spec.domain !== domain) continue;
    if (tokens.length === 0) {
      out.push(spec);
      continue;
    }
    const keywords = Array.isArray(spec.keywords)
      ? spec.keywords.filter((k: unknown): k is string => typeof k === 'string')
      : [];
    const haystack = [
      typeof spec.id === 'string' ? spec.id : '',
      typeof spec.name === 'string' ? spec.name : '',
      typeof spec.domain === 'string' ? spec.domain : '',
      typeof spec.domainLabel === 'string' ? spec.domainLabel : '',
      typeof spec.summary === 'string' ? spec.summary : '',
      typeof spec.nativeEngineLabel === 'string' ? spec.nativeEngineLabel : '',
      typeof spec.externalCodeName === 'string' ? spec.externalCodeName : '',
      typeof spec.canonicalDeckFilename === 'string' ? spec.canonicalDeckFilename : '',
      ...keywords,
    ]
      .join(' ')
      .toLowerCase();
    if (tokens.every((tok) => haystack.includes(tok))) {
      out.push(spec);
    }
  }
  return out;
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
  // eslint-disable-next-line no-control-regex
  const trimmed = filename.replace(/[\x00-\x1f\x7f]+/g, '').trim();
  if (!trimmed || /[/\\]$/.test(trimmed)) return fallback;
  const stripped = (trimmed.split(/[\\/]+/).pop() ?? '').trim();
  let safe = stripped
    .replace(/\.\.+/g, '.')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (safe.length > 120) {
    const dotIdx = safe.lastIndexOf('.');
    if (dotIdx > 0 && safe.length - dotIdx <= 16 && safe.length - dotIdx < 120) {
      const ext = safe.slice(dotIdx);
      safe = `${safe.slice(0, 120 - ext.length).replace(/[. ]+$/, '')}${ext}`;
    } else {
      safe = safe.slice(0, 120).replace(/[. ]+$/, '');
    }
  }
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(safe)) {
    return fallback;
  }
  return safe.length > 0 && /[a-zA-Z0-9]/.test(safe) ? safe : fallback;
}

export function generateCanonicalDeckPreview(
  spec: ExternalToolkitSpec,
  ctx: ToolkitDeckContext = {},
): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  const safeCtx: ToolkitDeckContext =
    ctx && typeof ctx === 'object' && !Array.isArray(ctx) ? ctx : {};
  const target = sanitizeDeckSingleLine(
    safeCtx.objectName || safeCtx.objectId,
    'TNG50_Subhalo_0',
    MAX_DECK_TOKEN_LEN,
  );
  const targetStem = sanitizeDeckFilenameStem(target, 'tng50_subhalo_0');
  const targetCloudyTitle = sanitizeDeckQuotedText(target, 'TNG50_Subhalo_0');
  const scale = sanitizeDeckQuotedText(sanitizeDeckSingleLine(safeCtx.scale, 'CGM', 32), 'CGM');
  const z = typeof safeCtx.redshift === 'number' && Number.isFinite(safeCtx.redshift) ? safeCtx.redshift : 0.2;
  const b = typeof safeCtx.impactB === 'number' && Number.isFinite(safeCtx.impactB) ? safeCtx.impactB : 0.35;
  const az = typeof safeCtx.azimuthDeg === 'number' && Number.isFinite(safeCtx.azimuthDeg) ? safeCtx.azimuthDeg : 45;
  const inc = typeof safeCtx.inclinationDeg === 'number' && Number.isFinite(safeCtx.inclinationDeg) ? safeCtx.inclinationDeg : 60;
  const rawFits = sanitizeDeckSingleLine(safeCtx.fitsPath, '', MAX_DECK_PATH_LEN).replace(/["'#]/g, '').trim();
  const fitsFile = rawFits || `${targetStem.toLowerCase()}.fits`;
  const deckHeaderName = sanitizeDownloadBasename(spec.canonicalDeckFilename, 'toolkit_deck.txt');

  switch (spec.id) {
    case 'prospector':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}`,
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

    case 'trident-yt':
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

    case 'voigtfit':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import VoigtFit`,
        `# Target: ${target}; z_sys=${z.toFixed(4)}`,
        `dataset = VoigtFit.DataSet(${z.toFixed(4)})`,
        `dataset.add_line('HI_1215', velspan=350.0)`,
        `dataset.add_line('FeII_1608', velspan=220.0)`,
        `dataset.add_component_velocity('HI', 0.0, 14.0, 20.4)`,
        `dataset.prepare_dataset(norm=False, mask=False)`,
        `popt, chi2 = dataset.fit(verbose=True)`,
      ].join('\n');

    case 'vpfit':
      return [
        `! ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `! Target: ${target}; b/Rvir=${b.toFixed(2)}; z=${z.toFixed(4)}`,
        `%% ${targetStem}_cos.asc 1 1210.0 1225.0`,
        `HI    ${z.toFixed(6)}  0.000010  22.50  1.50  14.85  0.10`,
        `CIV   ${z.toFixed(6)}  0.000010  18.00  1.20  13.90  0.10`,
        `OVI   ${z.toFixed(6)}  0.000010  32.00  2.00  14.20  0.10`,
      ].join('\n');

    case 'ppxf':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from ppxf.ppxf import ppxf`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `pp = ppxf(`,
        `    templates, galaxy_flux, noise, velscale,`,
        `    start=[0.0, 180.0],  # [V (km/s), sigma (km/s)]`,
        `    degree=4, mdegree=4, moments=4,`,
        `)`,
      ].join('\n');

    case 'swift':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import swiftsimio as sw`,
        `import unyt`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `data = sw.load(${JSON.stringify(`${targetStem}.hdf5`)})`,
        `n_h = data.gas.densities.to("g/cm**3") / unyt.mh`,
        `temp_k = data.gas.temperatures.to("K")`,
      ].join('\n');

    case 'radex': {
      const tBg = (2.7255 * (1 + Math.max(0, z))).toFixed(4);
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge: ${target})`,
        `co.dat`,
        `${targetStem}_radex.out`,
        `100.0 1400.0`,
        `50.0`,
        `1`,
        `H2`,
        `1.0000e+04`,
        `${tBg}`,
        `1.0000e+18`,
        `5.000`,
        `0`,
      ].join('\n');
    }

    case 'mesa':
      return [
        `! ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `! Target: ${target}; Scale: ${scale}`,
        `&star_job`,
        `  create_pre_main_sequence_model = .true.`,
        `  save_model_filename = '${targetStem}_final.mod'`,
        `/`,
        `&controls`,
        `  initial_mass = 1.0000`,
        `  initial_z = 0.014200`,
        `  overshoot_f(1) = 0.0160`,
        `  cool_wind_RGB_scheme = 'Reimers'`,
        `  Reimers_scaling_factor = 0.500`,
        `/`,
      ].join('\n');

    case 'phoebe':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import numpy as np`,
        `import phoebe`,
        `# Target: ${target}; Inclination: ${inc.toFixed(1)} deg`,
        `b = phoebe.default_binary()`,
        `b.set_value('period@binary', 4.20)`,
        `b.set_value('q@binary', 0.78)`,
        `b.set_value('incl@binary', ${inc.toFixed(1)})`,
        `b.add_dataset('lc', compute_phases=np.linspace(-0.5, 0.5, 201), passband='Kepler:mean')`,
        `b.add_dataset('rv', compute_phases=np.linspace(-0.5, 0.5, 201))`,
        `b.run_compute(model=${JSON.stringify(`${targetStem}_model`)})`,
      ].join('\n');

    case 'athena':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; Reference: Stone+20, Mignone+07`,
        `<job>`,
        `problem_id = ${targetStem}`,
        `<time>`,
        `cfl_number = 0.400`,
        `tlim       = 0.1000`,
        `integrator = vl2`,
        `<mesh>`,
        `nx1        = 200`,
        `x1min      = 0.000`,
        `x1max      = 1.000`,
        `<hydro>`,
        `gamma      = 2.00000`,
      ].join('\n');

    case 'rebound':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}`,
        `import rebound`,
        `sim = rebound.Simulation()`,
        `sim.integrator = "whfast"`,
        `sim.dt = 0.01`,
        `sim.add(m=1.0)`,
        `sim.add(m=1e-3, a=1.0, e=0.05)`,
        `sim.add(m=0.5, a=9.5, e=0.2, inc=1.2566)`,
        `sim.move_to_com()`,
        `sim.init_megno()`,
        `sim.integrate(628.3185)`,
      ].join('\n');

    case 'halotools':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from halotools.empirical_models import PrebuiltHodModelFactory`,
        `from halomod import TracerHaloModel`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `model = PrebuiltHodModelFactory("zheng07", redshift=${z.toFixed(4)})`,
        `model.param_dict.update({`,
        `    "logMmin": 12.78, "sigma_logM": 0.68,`,
        `    "logM0": 12.71, "logM1": 13.76, "alpha": 1.15,`,
        `})`,
        `hm = TracerHaloModel(z=${z.toFixed(4)}, hod_model="Zheng05")`,
      ].join('\n');

    case 'colossus':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from colossus.cosmology import cosmology`,
        `from colossus.halo import concentration, mass_defs, splashback`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `cosmo = cosmology.setCosmology("planck18")`,
        `c200c = concentration.concentration(1e14, "200c", ${z.toFixed(4)}, model="diemer19")`,
        `M200m, R200m, _ = mass_defs.changeMassDefinition(1e14, c200c, ${z.toFixed(4)}, "200c", "200m")`,
        `R_sp_kpc, _ = splashback.splashbackRadius(${z.toFixed(4)}, mdef="200m", R=R200m, Gamma=2.0, model="diemer20")`,
      ].join('\n');

    case 'galpy-gala':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import gala.potential as gp`,
        `from gala.units import galactic`,
        `from galpy.potential import MWPotential2014`,
        `# Target: ${target}; Scale: ${scale}`,
        `pot = gp.MilkyWayPotential()`,
        `ham = gp.Hamiltonian(pot)`,
        `# Integrate orbit & Staeckel actions via galpy.actionAngle.actionAngleStaeckel`,
      ].join('\n');

    case 'galapy':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from galapy.Galaxy import GXY`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `gxy = GXY(age=4.5e8, redshift=${z.toFixed(4)}, sfh={"model": "insitu"}, synchrotron=True)`,
        `wl_obs, fnu_mjy = gxy.wl(obs=True), gxy.get_SED()`,
      ].join('\n');
    case 'galax':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import jax, jax.numpy as jnp, unxt as u`,
        `import galax.potential as gp, galax.dynamics as gd`,
        `# Target: ${target}; Scale: ${scale}`,
        `pot = gp.MilkyWayPotential()`,
        `# Evaluate symplectic orbit & forward-mode jax.jacfwd sensitivities d(orbit)/d(M_vir, R_s)`,
      ].join('\n');

    case 'linetools':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from astropy import units as u`,
        `from linetools.lists.linelist import LineList`,
        `from linetools.spectralline import AbsLine`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `ism = LineList("ISM")`,
        `aline = AbsLine("OVI 1031", z=${z.toFixed(4)}, linelist=ism)`,
        `aline.limits.set([-150.0, 150.0] * u.km / u.s)`,
      ].join('\n');

    case 'rascas':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `from astropy.cosmology import Planck18`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `# Run RASCAS / COLT Ly-alpha resonant-line MCRT & mock MUSE/KCWI IFU synthesis`,
        `REDSHIFT = ${z.toFixed(4)}`,
        `LINE = "HI-1216"`,
        `INSTRUMENT = "VLT/MUSE WFM-AO"`,
      ].join('\n');

    case 'smart':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# ch-var/SMART Radiative-Transfer Bayesian MCMC SED Fit`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `from cgs_client import CgsClient`,
        `client = CgsClient("http://127.0.0.1:8790")`,
        `res = client.run_smart(preset_id="ceers_obscured_agn", redshift=${z.toFixed(4)}, n_walkers=16, n_steps=320, seed=42)`,
        `post = {p["name"]: p["p50"] for p in res["posteriors"]}`,
        `print("logM* =", post["log10_m_star"], "f_AGN =", post["f_agn"])`,
      ].join('\n');

    case 'thor':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `from cgs_client import CgsClient`,
        `client = CgsClient("http://127.0.0.1:8790")`,
        `res = client.run_thor(preset_id="lya_outflow_shell", redshift=${z.toFixed(4)}, v_exp_kms=200.0, n_photons=2500)`,
        `print("f_esc =", res["diagnostics"]["f_esc"], "SB scale (kpc) =", res["diagnostics"]["sb_scale_length_kpc"])`,
      ].join('\n');

    case 'pynbody-tangos':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import pynbody, tangos`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `s = pynbody.load(${JSON.stringify(`${targetStem}.01024`)})`,
        `s.physical_units()`,
        `h = s.halos()[1]`,
        `pynbody.analysis.angmom.faceon(h, cen_size="10 kpc")`,
        `p = pynbody.analysis.profile.Profile(h, ndim=3, type="log", rmin="0.3 kpc", rmax="35 kpc")`,
      ].join('\n');

    case 'rockstar':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `FILE_FORMAT = "GADGET2"`,
        `MASS_DEFINITION = "vir"`,
        `FOF_LINKING_LENGTH = 0.280`,
        `FOF_FRACTION = 0.700`,
        `MIN_HALO_OUTPUT_SIZE = 16`,
        `UNBOUND_THRESHOLD = 0.500`,
        `OUTBASE = "./${targetStem}_rockstar"`,
      ].join('\n');

    case 'eazy-sextractor':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; z_init=${z.toFixed(4)}`,
        `FILTERS_RES          FILTER.RES.latest`,
        `TEMPLATES_FILE       templates/tweak_fsps_QSF_12_v3.param`,
        `CATALOG_FILE         photometry_${targetStem}.cat`,
        `MAIN_OUTPUT_FILE     photz_${targetStem}`,
        `SYS_ERR              0.0300`,
        `APPLY_IGM            Y`,
        `Z_MIN                0.000`,
        `Z_MAX                15.000`,
        `Z_STEP               0.0500`,
        `# SExtractor / SEP source extraction input: ${fitsFile}`,
      ].join('\n');

    case 'bagpipes':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import bagpipes as pipes`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `fit_instructions = {`,
        `    "redshift": ${z.toFixed(4)},`,
        `    "dblplaw": {"tau": (0.1, 10.0), "alpha": (0.2, 100.0), "beta": (0.2, 100.0), "massformed": (7.0, 12.5), "metallicity": (0.02, 2.5)},`,
        `    "dust": {"type": "Salim", "Av": (0.0, 4.0), "delta": (-0.6, 0.4), "B": (0.0, 5.0), "eta": 2.0},`,
        `    "nebular": {"logU": (-4.0, -1.0)},`,
        `}`,
        `galaxy = pipes.galaxy(${JSON.stringify(targetStem)}, load_data, filt_list=filt_list)`,
        `fit = pipes.fit(galaxy, fit_instructions, run=${JSON.stringify(`${targetStem}_bagpipes`)})`,
        `fit.fit(verbose=False)`,
      ].join('\n');

    case 'pyigm':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import numpy as np`,
        `from pyigm.fN.fnmodel import FNModel`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `fN_model = FNModel.default_model(use_mcmc=False)`,
        `log_NHI = np.linspace(12.0, 22.0, 80)`,
        `log_fN = fN_model.evaluate(log_NHI, ${z.toFixed(4)})`,
        `l_lls = fN_model.calculate_lox(${z.toFixed(4)}, 17.2, 20.3)`,
        `l_dla = fN_model.calculate_lox(${z.toFixed(4)}, 20.3, 22.5)`,
        `lambda_mfp_w14 = 37.0 * ((1.0 + ${z.toFixed(4)}) / 5.0) ** (-5.4)`,
      ].join('\n');

    case 'pyneb':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import pyneb as pn`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `diags = pn.Diagnostics()`,
        `tem, den = diags.getCrossTemDen("[OIII] 4363/5007", "[SII] 6731/6716", 0.0046, 1.0 / 0.85)`,
        `O3 = pn.Atom("O", 3)`,
        `ab_O2p = O3.getIonAbundance(int_ratio=350.0, tem=tem, den=den, wave=5007)`,
      ].join('\n');

    case 'cigale':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `data_file = ${targetStem}_photometry.txt`,
        `sed_modules = sfhdelayed, bc03, dustatt_modified_starburst, dl2014, skirtor2016, radio, redshifting`,
        `analysis_method = pdf_analysis`,
        `[sed_modules_params]`,
        `  [[sfhdelayed]]`,
        `    tau_main = 3000`,
        `    age_main = 6500`,
        `    sfr_A = 6.2460e4`,
        `    normalise = False`,
        `  [[redshifting]]`,
        `    redshift = ${z.toFixed(4)}`,
      ].join('\n');

    case 'enzo-grackle':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `ProblemType = 30`,
        `TopGridDimensions = 128 128 128`,
        `CosmologyFinalRedshift = ${z.toFixed(4)}`,
        `MaximumRefinementLevel = 16`,
        `CellFlaggingMethod = 2 4 6`,
        `RefineByJeansLengthSafetyFactor = 16`,
        `use_grackle = 1`,
        `primordial_chemistry = 2`,
        `metal_cooling = 1`,
        `DataDumpName = ${targetStem}_DD`,
      ].join('\n');

    case 'ramses':
      return [
        `! ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `! Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `&RUN_PARAMS`,
        `cosmo=.true.`,
        `hydro=.true.`,
        `rt=.true.`,
        `/`,
        `&AMR_PARAMS`,
        `levelmin=8`,
        `levelmax=18`,
        `boxlen=25.0`,
        `/`,
        `&PHYSICS_PARAMS`,
        `T2_star=100.0`,
        `g_star=2.0`,
        `n_star=10.0`,
        `eps_star=0.02`,
        `/`,
      ].join('\n');

    case 'camb-class':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import camb`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `pars = camb.set_params(H0=67.36, ombh2=0.02237, omch2=0.1200, mnu=0.06, tau=0.0544, As=2.1e-9, ns=0.9649)`,
        `pars.set_matter_power(redshifts=[${z.toFixed(4)}], kmax=10.0)`,
        `results = camb.get_results(pars)`,
        `powers = results.get_cmb_power_spectra(pars, CMB_unit="muK")`,
      ].join('\n');

    case 'lenstronomy':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; z_lens=${z.toFixed(4)}`,
        `from lenstronomy.LensModel.lens_model import LensModel`,
        `from lenstronomy.LensModel.Solver.lens_equation_solver import LensEquationSolver`,
        `lens_model = LensModel(['SIE', 'SHEAR'])`,
        `kwargs_lens = [{'theta_E': 1.63, 'e1': 0.054, 'e2': -0.111, 'center_x': 0.0, 'center_y': 0.0}, {'gamma1': 0.060, 'gamma2': 0.066}]`,
        `solver = LensEquationSolver(lens_model)`,
        `x_img, y_img = solver.image_position_from_source(0.14, -0.06, kwargs_lens)`,
      ].join('\n');

    case 'arepo-sublink':
      return [
        `% ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `% Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `InitCondFile             ics_${targetStem}`,
        `OutputDir                output_${targetStem}`,
        `ReferenceGasPartMass     5.758e-06`,
        `CourantFac               0.300`,
        `BlackHoleThermalFeedbackOn 1`,
        `BlackHoleKineticFeedbackOn 1`,
        `QuasarThreshold          0.00200`,
        `QuasarThresholdPower     2.00`,
      ].join('\n');

    case 'xspec':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `data 1:1 ${targetStem}.pha`,
        `ignore **-0.3 10.0-**`,
        `statistic cstat`,
        `abund angr`,
        `xsect bcmc`,
        `model phabs*(apec + powerlaw)`,
        `0.08000  0.001  0.0  0.0  50.0  50.0`,
        `0.8500   0.01   0.1  0.1  20.0  20.0`,
        `0.6000   0.01   0.0  0.0   5.0   5.0`,
        `${z.toFixed(4)} -1`,
        `4.000000e-3  1e-4  0.0  0.0  10.0  10.0`,
        `1.8500   0.01   0.5  0.5   4.5   4.5`,
        `1.200000e-2  1e-4  0.0  0.0  10.0  10.0`,
        `fit 100`,
        `flux 0.5 2.0`,
        `flux 2.0 10.0`,
      ].join('\n');

    case 'skirt':
      return [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<!-- ${deckHeaderName} (HaloSight Dual-Engine Bridge: SKIRT 9 / RADMC-3D) -->`,
        `<!-- Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)} -->`,
        `<skirt-simulation-hierarchy type="MonteCarloSimulation" format="9">`,
        `  <MonteCarloSimulation numPackets="1000000">`,
        `    <instrumentSystem type="InstrumentSystem">`,
        `      <FullInstrument instrumentName="halosight_sed" inclination="${inc.toFixed(2)} deg" azimuth="${az.toFixed(2)} deg"/>`,
        `    </instrumentSystem>`,
        `  </MonteCarloSimulation>`,
        `</skirt-simulation-hierarchy>`,
      ].join('\n');

    case 'gizmo-fire':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import gizmo_analysis as gizmo`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `part = gizmo.io.Read.read_snapshots(`,
        `    ["gas", "star"], "redshift", ${z.toFixed(4)},`,
        `    simulation_directory=${JSON.stringify(`./${targetStem}`)},`,
        `    assign_hosts=True,`,
        `)`,
      ].join('\n');

    case 'emcee-dynesty':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import emcee`,
        `import dynesty`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `sampler = emcee.EnsembleSampler(24, 3, log_prob, moves=emcee.moves.StretchMove(a=2.0))`,
        `sampler.run_mcmc(p0, 360, progress=False)`,
        `dsampler = dynesty.DynamicNestedSampler(log_likelihood, prior_transform, ndim=3)`,
        `dsampler.run_nested(nlive_init=60, dlogz_init=0.10, print_progress=False)`,
      ].join('\n');

    case 'halox':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge: fkeruzore/halox + JAX)`,
        `import jax`,
        `import jax.numpy as jnp`,
        `import jax_cosmo as jc`,
        `from halox import bias as hx_bias, hmf as hx_hmf`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `masses = jnp.logspace(10.0, 15.5, 64)  # [h^-1 Msun]`,
        `def log_dn_dlnm(s8):`,
        `    cosmo = jc.Cosmology(Omega_c=0.2660, Omega_b=0.0493, Omega_k=0.0, h=0.6736, n_s=0.9649, sigma8=s8, w0=-1.0, wa=0.0)`,
        `    return jnp.log(hx_hmf.tinker08_mass_function(masses, ${z.toFixed(4)}, cosmo, delta_c=200.0))`,
        `jac_s8 = jax.jacfwd(log_dn_dlnm)(0.8111)`,
        `cosmo0 = jc.Cosmology(Omega_c=0.2660, Omega_b=0.0493, Omega_k=0.0, h=0.6736, n_s=0.9649, sigma8=0.8111, w0=-1.0, wa=0.0)`,
        `bias_t10 = hx_bias.tinker10_bias(masses, ${z.toFixed(4)}, cosmo0, delta_c=200.0)`,
      ].join('\n');

    case 'dsps':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge: ArgonneCPAC/dsps + diffstar + JAX)`,
        `import jax`,
        `import jax.numpy as jnp`,
        `from dsps import calc_rest_sed_sfh_table_lognormal_mdf`,
        `from diffstar import sfh_singlegal`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `theta = jnp.array([11.8, 15.0, 0.55])  # [lgm_crit, t_quench_gyr, A_V]`,
      ].join('\n');

    case 'powderday':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge: narayanan/powderday + moustakas/firefly)`,
        `import powderday.front_ends.front_end_controller as pd_fec`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `# Assign FSPS stellar+nebular SEDs, solve 3D dust-RT T_dust(r), and run Firefly chi^2 inversion`,
        `print("Powderday/Firefly bridge ready for ${targetStem} at z=${z.toFixed(4)}")`,
      ].join('\n');

    case 'grizli':
      return [
        `# ${deckHeaderName} (HaloSight grizli Bridge: gbrammer/grizli)`,
        `from grizli import multifit, utils`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `mb = multifit.MultiBeam(${JSON.stringify(`${targetStem}_00001.beams.fits`)}, fcontam=0.2, psf=True)`,
        `t0 = utils.load_templates(fwhm=1200, line_complexes=True)`,
        `fit, fig = mb.fit_redshift(zr=[${Math.max(0.1, z - 0.8).toFixed(2)}, ${(z + 0.8).toFixed(2)}], templates=t0)`,
        `print('Best-fit grism z:', fit['zbest'])`,
      ].join('\n');

    case 'msaexp':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge)`,
        `import msaexp.spectrum`,
        `# Target: ${target}; Scale: ${scale}; z_init=${z.toFixed(4)}`,
        `# msaexp >= 0.9 returns (Figure, astropy Table, dict); the best redshift is data["z"]`,
        `fig, sp, data = msaexp.spectrum.fit_redshift(`,
        `    ${JSON.stringify(`${targetStem}_prism_clear_spec.fits`)},`,
        `    z0=[0.1, 15.0],`,
        `    nspline=6,`,
        `    scale_disp=1.3,`,
        `    is_prism=True,`,
        `)`,
        `print("z =", data["z"])`,
      ].join('\n');

    case 'agama':
      return [
        `# ${deckHeaderName} (HaloSight Dual-Engine Bridge: GalacticDynamics-Oxford/Agama)`,
        `import agama`,
        `agama.setUnits(mass=1.0, length=1.0, velocity=1.0)`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `pot = agama.Potential(`,
        `    dict(type="Hernquist", mass=9.0e9, scaleRadius=0.7),`,
        `    dict(type="MiyamotoNagai", mass=5.5e10, scaleRadius=3.0, scaleHeight=0.35),`,
        `    dict(type="NFW", mass=1.1e12, scaleRadius=18.0),`,
        `)`,
        `af = agama.ActionFinder(pot)`,
        `df = agama.DistributionFunction(type="QuasiIsothermal", potential=pot, Rdisk=3.0, sigmar0=95.0, sigmaz0=55.0)`,
        `posvel, masses = agama.GalaxyModel(pot, df, af).sample(480)`,
      ].join('\n');

    case 'yt-workbench':
      return [
        `# ${deckHeaderName} (HaloSight Native yt Workbench)`,
        `import yt`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `ds = yt.load("DD0010/DD0010")`,
        `sp = ds.sphere("c", (150.0, "kpc"))`,
        `p = yt.ProjectionPlot(ds, "z", ("gas", "density"), data_source=sp)`,
        `p.save("halosight_yt_workbench.png")`,
      ].join('\n');

    default:
      return [
        `# ${deckHeaderName} (${sanitizeDeckSingleLine(spec.externalCodeName, typeof spec.id === 'string' ? spec.id : 'toolkit', 64)})`,
        `# Target: ${target}; Scale: ${scale}; z=${z.toFixed(4)}`,
        `# Install: ${sanitizeDeckSingleLine(spec.installCmd, '', 160)}`,
      ].join('\n');
  }
}
