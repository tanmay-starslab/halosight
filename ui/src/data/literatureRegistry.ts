/**
 * Verified NASA ADS primary-literature registry for HaloSight.
 *
 * Every entry pins a canonical 19-character NASA ADS bibcode, primary DOI
 * (where applicable), and ready-to-paste BibTeX record. Optional `lodestoneRef`
 * links point strictly to external `lodestone.wiki` topic pages as third-party
 * alpha background reading (zero scraped prose).
 */

export const ADS_BIBCODE_RE = /^\d{4}[A-Za-z0-9&.-]{15}$/;
export const ADS_ABSTRACT_BASE_URL = 'https://ui.adsabs.harvard.edu/abs/';
export const LODESTONE_BASE_URL = 'https://lodestone.wiki/';
const SAFE_LODESTONE_SLUG_RE = /^[A-Za-z0-9/_-]+$/;

export interface LodestoneExternalRef {
  slug: string;
  label: string;
  status: 'external-alpha-reference';
}

export interface LiteratureEntry {
  id: string;
  shortLabel: string;
  bibcode: string;
  doi?: string;
  year: number;
  authors: string;
  title: string;
  journal: string;
  bibtexKey: string;
  bibtex: string;
  topics: readonly string[];
  aliases?: readonly string[];
  lodestoneRef?: LodestoneExternalRef;
}

export const LITERATURE_REGISTRY: readonly LiteratureEntry[] = [
  {
    id: 'Morton2003',
    shortLabel: 'Morton (2003)',
    bibcode: '2003ApJS..149..205M',
    doi: '10.1086/377639',
    year: 2003,
    authors: 'Morton, D. C.',
    title: 'Atomic Data for Resonance Absorption Lines. III. Wavelengths Longward of the Lyman Limit for the Elements Hydrogen to Gallium',
    journal: 'ApJS, 149, 205',
    bibtexKey: 'Morton2003',
    bibtex: `@ARTICLE{Morton2003,
  author = {{Morton}, Donald C.},
  title = "{Atomic Data for Resonance Absorption Lines. III. Wavelengths Longward of the Lyman Limit for the Elements Hydrogen to Gallium}",
  journal = {\\apjs},
  year = 2003,
  volume = {149},
  number = {1},
  pages = {205-238},
  doi = {10.1086/377639},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2003ApJS..149..205M}
}`,
    topics: ['atomic-data', 'spectroscopy', 'voigt', 'HI', 'MgII', 'CII', 'CIII', 'CIV', 'SiII', 'SiIII', 'SiIV', 'NV', 'OVI', 'NeVIII'],
    aliases: ['Morton (2003)', 'Morton 2003'],
    lodestoneRef: {
      slug: 'Spectroscopy/optical-depth',
      label: 'Optical depth (Lodestone alpha)',
      status: 'external-alpha-reference',
    },
  },
  {
    id: 'Verner1996',
    shortLabel: 'Verner et al. (1996)',
    bibcode: '1996ADNDT..64....1V',
    doi: '10.1006/adnd.1996.0018',
    year: 1996,
    authors: 'Verner, D. A., Verner, E. M., & Ferland, G. J.',
    title: 'Atomic Data for Permitted Resonance Lines of Atoms and Ions from H to Si, and S, Ar, Ca, and Fe',
    journal: 'ADNDT, 64, 1',
    bibtexKey: 'Verner1996',
    bibtex: `@ARTICLE{Verner1996,
  author = {{Verner}, D.~A. and {Verner}, E.~M. and {Ferland}, G.~J.},
  title = "{Atomic Data for Permitted Resonance Lines of Atoms and Ions from H to Si, and S, Ar, Ca, and Fe}",
  journal = {Atomic Data and Nuclear Data Tables},
  year = 1996,
  volume = {64},
  pages = {1-180},
  doi = {10.1006/adnd.1996.0018},
  adsurl = {https://ui.adsabs.harvard.edu/abs/1996ADNDT..64....1V}
}`,
    topics: ['atomic-data', 'spectroscopy', 'xray', 'OVII', 'OVIII'],
    aliases: ['Verner et al. (1996)', 'Verner, Verner & Ferland (1996)'],
  },
  {
    id: 'Tumlinson2017',
    shortLabel: 'Tumlinson et al. (2017)',
    bibcode: '2017ARA&A..55..389T',
    doi: '10.1146/annurev-astro-091916-055240',
    year: 2017,
    authors: 'Tumlinson, J., Peeples, M. S., & Werk, J. K.',
    title: 'The Circumgalactic Medium',
    journal: 'ARA&A, 55, 389',
    bibtexKey: 'Tumlinson2017',
    bibtex: `@ARTICLE{Tumlinson2017,
  author = {{Tumlinson}, Jason and {Peeples}, Molly S. and {Werk}, Jessica K.},
  title = "{The Circumgalactic Medium}",
  journal = {\\araa},
  year = 2017,
  volume = {55},
  number = {1},
  pages = {389-432},
  doi = {10.1146/annurev-astro-091916-055240},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2017ARA%26A..55..389T}
}`,
    topics: ['cgm', 'halo', 'OVI', 'HI', 'MgII', 'CIV', 'observational-review'],
    aliases: ['Tumlinson et al. (2017)', 'Tumlinson+17', 'Tumlinson, Peeples & Werk (2017)'],
    lodestoneRef: {
      slug: 'ISM--and--Gas/circumgalactic-medium',
      label: 'Circumgalactic medium (Lodestone alpha)',
      status: 'external-alpha-reference',
    },
  },
  {
    id: 'Tumlinson2011',
    shortLabel: 'Tumlinson et al. (2011)',
    bibcode: '2011Sci...334..948T',
    doi: '10.1126/science.1209840',
    year: 2011,
    authors: 'Tumlinson, J., et al.',
    title: 'The Large, Oxygen-Rich Halos of Star-Forming Galaxies Are a Major Reservoir of Galactic Metals',
    journal: 'Science, 334, 948',
    bibtexKey: 'Tumlinson2011',
    bibtex: `@ARTICLE{Tumlinson2011,
  author = {{Tumlinson}, Jason and {Thom}, Christopher and {Werk}, Jessica K. and {Prochaska}, J. Xavier and {Tripp}, Todd M. and {Weinberg}, David H. and {Peeples}, Molly S. and {O'Meara}, John M. and {Oppenheimer}, Benjamin D. and {Meiring}, Joseph D. and {Katz}, Neal S. and {Dav{\\'e}}, Romeel and {Ford}, Amanda Brady and {Sembach}, Kenneth R.},
  title = "{The Large, Oxygen-Rich Halos of Star-Forming Galaxies Are a Major Reservoir of Galactic Metals}",
  journal = {Science},
  year = 2011,
  volume = {334},
  number = {6058},
  pages = {948-952},
  doi = {10.1126/science.1209840},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2011Sci...334..948T}
}`,
    topics: ['cgm', 'cos-halos', 'OVI'],
    aliases: ['Tumlinson et al. (2011)', 'Tumlinson+11'],
  },
  {
    id: 'Ferland2017',
    shortLabel: 'Ferland et al. (2017)',
    bibcode: '2017RMxAA..53..385F',
    doi: '10.48550/arXiv.1705.10877',
    year: 2017,
    authors: 'Ferland, G. J., et al.',
    title: 'The 2017 Release Cloudy',
    journal: 'RMxAA, 53, 385',
    bibtexKey: 'Ferland2017',
    bibtex: `@ARTICLE{Ferland2017,
  author = {{Ferland}, G.~J. and {Chatzikos}, M. and {Guzm{\\'a}n}, F. and {Lykins}, M.~L. and {van Hoof}, P.~A.~M. and {Williams}, R.~J.~R. and {Abel}, N.~P. and {Badnell}, N.~R. and {Keenan}, F.~P. and {Porter}, R.~L. and {Stancil}, P.~C.},
  title = "{The 2017 Release Cloudy}",
  journal = {\\rmxaa},
  year = 2017,
  volume = {53},
  pages = {385-438},
  doi = {10.48550/arXiv.1705.10877},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2017RMxAA..53..385F}
}`,
    topics: ['ionization', 'cloudy', 'pie', 'cie', 'emission', 'cgm', 'igm'],
    aliases: ['Ferland et al. (2017)', 'Ferland et al. (2017) CLOUDY c17.03', 'CLOUDY c17.03'],
  },
  {
    id: 'Chatzikos2023',
    shortLabel: 'Chatzikos et al. (2023)',
    bibcode: '2023RMxAA..59..327C',
    doi: '10.22201/ia.01851101p.2023.59.02.12',
    year: 2023,
    authors: 'Chatzikos, M., et al.',
    title: 'The 2023 Release of Cloudy',
    journal: 'RMxAA, 59, 327',
    bibtexKey: 'Chatzikos2023',
    bibtex: `@ARTICLE{Chatzikos2023,
  author = {{Chatzikos}, M. and {Bianchi}, S. and {Camilloni}, F. and {Chakraborty}, P. and {Gunasekera}, C.~M. and {Guzm{\\'a}n}, F. and {Milby}, J.~S. and {Sarkar}, A. and {Shaw}, G. and {van Hoof}, P.~A.~M. and {Ferland}, G.~J.},
  title = "{The 2023 Release of Cloudy}",
  journal = {\\rmxaa},
  year = 2023,
  volume = {59},
  pages = {327-343},
  doi = {10.22201/ia.01851101p.2023.59.02.12},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2023RMxAA..59..327C}
}`,
    topics: ['ionization', 'cloudy', 'pie', 'cie'],
    aliases: ['Chatzikos et al. (2023)', 'CLOUDY c23.01'],
  },
  {
    id: 'Nelson2018',
    shortLabel: 'Nelson et al. (2018)',
    bibcode: '2018MNRAS.477..450N',
    doi: '10.1093/mnras/sty656',
    year: 2018,
    authors: 'Nelson, D., et al.',
    title: 'The abundance, distribution, and physical nature of highly ionized oxygen O VI, O VII, and O VIII in IllustrisTNG',
    journal: 'MNRAS, 477, 450',
    bibtexKey: 'Nelson2018',
    bibtex: `@ARTICLE{Nelson2018,
  author = {{Nelson}, Dylan and {Kauffmann}, Guinevere and {Pillepich}, Annalisa and {Genel}, Shy and {Springel}, Volker and {Pakmor}, R{\\"u}diger and {Hernquist}, Lars and {Weinberger}, Rainer and {Torrey}, Paul and {Vogelsberger}, Mark and {Marinacci}, Federico},
  title = "{The abundance, distribution, and physical nature of highly ionized oxygen O VI, O VII, and O VIII in IllustrisTNG}",
  journal = {\\mnras},
  year = 2018,
  volume = {477},
  number = {1},
  pages = {450-479},
  doi = {10.1093/mnras/sty656},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2018MNRAS.477..450N}
}`,
    topics: ['tng', 'cgm', 'OVI', 'OVII', 'OVIII', 'simulations'],
    aliases: ['Nelson et al. (2018)', 'Nelson+18'],
    lodestoneRef: {
      slug: 'ISM--and--Gas/hot-circumgalactic-medium',
      label: 'Hot circumgalactic medium (Lodestone alpha)',
      status: 'external-alpha-reference',
    },
  },
  {
    id: 'Nelson2019',
    shortLabel: 'Nelson et al. (2019)',
    bibcode: '2019ComAC...6....2N',
    doi: '10.1186/s40668-019-0028-x',
    year: 2019,
    authors: 'Nelson, D., et al.',
    title: 'The IllustrisTNG simulations: public data release',
    journal: 'ComAC, 6, 2',
    bibtexKey: 'Nelson2019',
    bibtex: `@ARTICLE{Nelson2019,
  author = {{Nelson}, Dylan and {Springel}, Volker and {Pillepich}, Annalisa and {Rodriguez-Gomez}, Vicente and {Torrey}, Paul and {Genel}, Shy and {Vogelsberger}, Mark and {Pakmor}, Ruediger and {Marinacci}, Federico and {Weinberger}, Rainer and {Kelley}, Luke and {Lovell}, Mark and {Diemer}, Benedikt and {Hernquist}, Lars},
  title = "{The IllustrisTNG simulations: public data release}",
  journal = {Computational Astrophysics and Cosmology},
  year = 2019,
  volume = {6},
  number = {1},
  eid = {2},
  pages = {2},
  doi = {10.1186/s40668-019-0028-x},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2019ComAC...6....2N}
}`,
    topics: ['tng', 'tng50', 'tng100', 'tng300', 'simulations', 'cgm', 'igm'],
    aliases: ['Nelson et al. (2019)', 'Nelson+19', 'IllustrisTNG'],
    lodestoneRef: {
      slug: 'Simulations/cosmological-hydrodynamic-simulations',
      label: 'Cosmological hydrodynamic simulations (Lodestone alpha)',
      status: 'external-alpha-reference',
    },
  },
  {
    id: 'Nelson2024',
    shortLabel: 'Nelson et al. (2024)',
    bibcode: '2024A&A...686A.157N',
    doi: '10.1051/0004-6361/202348608',
    year: 2024,
    authors: 'Nelson, D., et al.',
    title: 'Introducing the TNG-Cluster simulation: Overview and the physical properties of the gaseous intracluster medium',
    journal: 'A&A, 686, A157',
    bibtexKey: 'Nelson2024',
    bibtex: `@ARTICLE{Nelson2024,
  author = {{Nelson}, Dylan and {Pillepich}, Annalisa and {Ayromlou}, Mohammadreza and {Lee}, Wonki and {Lehle}, Katrin and {Rohr}, Eric and {Truong}, Nhut},
  title = "{Introducing the TNG-Cluster simulation: Overview and the physical properties of the gaseous intracluster medium}",
  journal = {\\aap},
  year = 2024,
  volume = {686},
  eid = {A157},
  pages = {A157},
  doi = {10.1051/0004-6361/202348608},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2024A%26A...686A.157N}
}`,
    topics: ['tng-cluster', 'icm', 'xray', 'simulations'],
    aliases: ['Nelson et al. (2024)', 'Nelson+24', 'TNG-Cluster'],
  },
  {
    id: 'SpringelHernquist2003',
    shortLabel: 'Springel & Hernquist (2003)',
    bibcode: '2003MNRAS.339..289S',
    doi: '10.1046/j.1365-8711.2003.06206.x',
    year: 2003,
    authors: 'Springel, V., & Hernquist, L.',
    title: 'Cosmological smoothed particle hydrodynamics simulations: a hybrid multiphase model for star formation',
    journal: 'MNRAS, 339, 289',
    bibtexKey: 'Springel2003',
    bibtex: `@ARTICLE{Springel2003,
  author = {{Springel}, Volker and {Hernquist}, Lars},
  title = "{Cosmological smoothed particle hydrodynamics simulations: a hybrid multiphase model for star formation}",
  journal = {\\mnras},
  year = 2003,
  volume = {339},
  number = {2},
  pages = {289-311},
  doi = {10.1046/j.1365-8711.2003.06206.x},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2003MNRAS.339..289S}
}`,
    topics: ['simulations', 'ism', 'eos', 'star-formation', 'tng'],
    aliases: ['Springel & Hernquist (2003)', 'SH03'],
  },
  {
    id: 'SavageSembach1991',
    shortLabel: 'Savage & Sembach (1991)',
    bibcode: '1991ApJ...379..245S',
    doi: '10.1086/170498',
    year: 1991,
    authors: 'Savage, B. D., & Sembach, K. R.',
    title: 'The Analysis of Apparent Optical Depth Profiles for Interstellar Absorption Lines',
    journal: 'ApJ, 379, 245',
    bibtexKey: 'Savage1991',
    bibtex: `@ARTICLE{Savage1991,
  author = {{Savage}, Blair D. and {Sembach}, Kenneth R.},
  title = "{The Analysis of Apparent Optical Depth Profiles for Interstellar Absorption Lines}",
  journal = {\\apj},
  year = 1991,
  volume = {379},
  pages = {245-259},
  doi = {10.1086/170498},
  adsurl = {https://ui.adsabs.harvard.edu/abs/1991ApJ...379..245S}
}`,
    topics: ['aod', 'spectroscopy', 'voigt', 'column-density', 'cog'],
    aliases: ['Savage & Sembach (1991)', 'Savage & Sembach (1991) AOD'],
    lodestoneRef: {
      slug: 'Spectroscopy/optical-depth',
      label: 'Optical depth (Lodestone alpha)',
      status: 'external-alpha-reference',
    },
  },
  {
    id: 'FaucherGiguere2020',
    shortLabel: 'Faucher-Giguere (2020)',
    bibcode: '2020MNRAS.493.1614F',
    doi: '10.1093/mnras/staa302',
    year: 2020,
    authors: 'Faucher-Giguere, C.-A.',
    title: 'A cosmic UV/X-ray background model update',
    journal: 'MNRAS, 493, 1614',
    bibtexKey: 'FaucherGiguere2020',
    bibtex: `@ARTICLE{FaucherGiguere2020,
  author = {{Faucher-Gigu{\\\`e}re}, Claude-Andr{\\'e}},
  title = "{A cosmic UV/X-ray background model update}",
  journal = {\\mnras},
  year = 2020,
  volume = {493},
  number = {2},
  pages = {1614-1632},
  doi = {10.1093/mnras/staa302},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2020MNRAS.493.1614F}
}`,
    topics: ['uvb', 'ionization', 'pie', 'cloudy', 'cgm', 'igm'],
    aliases: ['Faucher-Giguère (2020)', 'Faucher-Giguere (2020)', 'FG20'],
  },
  {
    id: 'FaucherGiguere2009',
    shortLabel: 'Faucher-Giguere et al. (2009)',
    bibcode: '2009ApJ...703.1416F',
    doi: '10.1088/0004-637X/703/2/1416',
    year: 2009,
    authors: 'Faucher-Giguere, C.-A., Lidz, A., Zaldarriaga, M., & Hernquist, L.',
    title: 'A New Calculation of the Ionizing Background Spectrum and the Effects of He II Reionization',
    journal: 'ApJ, 703, 1416',
    bibtexKey: 'FaucherGiguere2009',
    bibtex: `@ARTICLE{FaucherGiguere2009,
  author = {{Faucher-Gigu{\\\`e}re}, Claude-Andr{\\'e} and {Lidz}, Adam and {Zaldarriaga}, Matias and {Hernquist}, Lars},
  title = "{A New Calculation of the Ionizing Background Spectrum and the Effects of He II Reionization}",
  journal = {\\apj},
  year = 2009,
  volume = {703},
  number = {2},
  pages = {1416-1443},
  doi = {10.1088/0004-637X/703/2/1416},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2009ApJ...703.1416F}
}`,
    topics: ['uvb', 'ionization', 'pie', 'cloudy'],
    aliases: ['Faucher-Giguère et al. (2011)', 'Faucher-Giguere et al. (2009)', 'FG09', 'FG11'],
  },
  {
    id: 'HaardtMadau2012',
    shortLabel: 'Haardt & Madau (2012)',
    bibcode: '2012ApJ...746..125H',
    doi: '10.1088/0004-637X/746/2/125',
    year: 2012,
    authors: 'Haardt, F., & Madau, P.',
    title: 'Radiative Transfer in a Clumpy Universe. IV. New Synthesis Models of the Cosmic UV/X-Ray Background',
    journal: 'ApJ, 746, 125',
    bibtexKey: 'Haardt2012',
    bibtex: `@ARTICLE{Haardt2012,
  author = {{Haardt}, Francesco and {Madau}, Piero},
  title = "{Radiative Transfer in a Clumpy Universe. IV. New Synthesis Models of the Cosmic UV/X-Ray Background}",
  journal = {\\apj},
  year = 2012,
  volume = {746},
  number = {2},
  eid = {125},
  pages = {125},
  doi = {10.1088/0004-637X/746/2/125},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2012ApJ...746..125H}
}`,
    topics: ['uvb', 'ionization', 'pie', 'igm', 'cgm'],
    aliases: ['Haardt & Madau (2012)', 'HM12'],
  },
  {
    id: 'OppenheimerSchaye2013',
    shortLabel: 'Oppenheimer & Schaye (2013)',
    bibcode: '2013MNRAS.434.1043O',
    doi: '10.1093/mnras/stt1043',
    year: 2013,
    authors: 'Oppenheimer, B. D., & Schaye, J.',
    title: 'Non-equilibrium ionization and cooling of metal-enriched gas in the presence of a photoionization background',
    journal: 'MNRAS, 434, 1043',
    bibtexKey: 'Oppenheimer2013',
    bibtex: `@ARTICLE{Oppenheimer2013,
  author = {{Oppenheimer}, Benjamin D. and {Schaye}, Joop},
  title = "{Non-equilibrium ionization and cooling of metal-enriched gas in the presence of a photoionization background}",
  journal = {\\mnras},
  year = 2013,
  volume = {434},
  number = {2},
  pages = {1043-1062},
  doi = {10.1093/mnras/stt1043},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2013MNRAS.434.1043O}
}`,
    topics: ['ionization', 'non-equilibrium', 'cooling', 'cgm', 'OVI'],
    aliases: ['Oppenheimer & Schaye (2013)', 'OS13'],
  },
  {
    id: 'Werk2014',
    shortLabel: 'Werk et al. (2014)',
    bibcode: '2014ApJ...792....8W',
    doi: '10.1088/0004-637X/792/1/8',
    year: 2014,
    authors: 'Werk, J. K., et al.',
    title: 'The COS-Halos Survey: Physical Conditions and Baryonic Mass in the Low-redshift Circumgalactic Medium',
    journal: 'ApJ, 792, 8',
    bibtexKey: 'Werk2014',
    bibtex: `@ARTICLE{Werk2014,
  author = {{Werk}, Jessica K. and {Prochaska}, J. Xavier and {Tumlinson}, Jason and {Peeples}, Molly S. and {Tripp}, Todd M. and {Fox}, Andrew J. and {Lehner}, Nicolas and {Thom}, Christopher and {O'Meara}, John M. and {Ford}, Amanda Brady and {Bordoloi}, Rongmon and {Katz}, Neal and {Tejos}, Nicolas and {Oppenheimer}, Benjamin D. and {Dav{\\'e}}, Romeel and {Weinberg}, David H.},
  title = "{The COS-Halos Survey: Physical Conditions and Baryonic Mass in the Low-redshift Circumgalactic Medium}",
  journal = {\\apj},
  year = 2014,
  volume = {792},
  number = {1},
  eid = {8},
  pages = {8},
  doi = {10.1088/0004-637X/792/1/8},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2014ApJ...792....8W}
}`,
    topics: ['cgm', 'cos-halos', 'HI', 'SiII', 'SiIII', 'SiIV', 'MgII', 'observational-survey'],
    aliases: ['Werk et al. (2014)', 'Werk+14', 'COS-Halos'],
  },
  {
    id: 'Peeples2014',
    shortLabel: 'Peeples et al. (2014)',
    bibcode: '2014ApJ...786...54P',
    doi: '10.1088/0004-637X/786/1/54',
    year: 2014,
    authors: 'Peeples, M. S., et al.',
    title: 'A Budget and Accounting of Metals at z ~ 0: Results from the COS-Halos Survey',
    journal: 'ApJ, 786, 54',
    bibtexKey: 'Peeples2014',
    bibtex: `@ARTICLE{Peeples2014,
  author = {{Peeples}, Molly S. and {Werk}, Jessica K. and {Tumlinson}, Jason and {Oppenheimer}, Benjamin D. and {Prochaska}, J. Xavier and {Katz}, Neal and {Weinberg}, David H.},
  title = "{A Budget and Accounting of Metals at z \\~{} 0: Results from the COS-Halos Survey}",
  journal = {\\apj},
  year = 2014,
  volume = {786},
  number = {1},
  eid = {54},
  pages = {54},
  doi = {10.1088/0004-637X/786/1/54},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2014ApJ...786...54P}
}`,
    topics: ['cgm', 'cos-halos', 'metals', 'budget', 'observational-survey'],
    aliases: ['Peeples et al. (2014)', 'Peeples+14'],
  },
  {
    id: 'Bordoloi2014',
    shortLabel: 'Bordoloi et al. (2014)',
    bibcode: '2014ApJ...796..136B',
    doi: '10.1088/0004-637X/796/2/136',
    year: 2014,
    authors: 'Bordoloi, R., et al.',
    title: 'The COS-Dwarfs Survey: The Carbon Reservoir around Sub-L* Galaxies',
    journal: 'ApJ, 796, 136',
    bibtexKey: 'Bordoloi2014',
    bibtex: `@ARTICLE{Bordoloi2014,
  author = {{Bordoloi}, Rongmon and {Tumlinson}, Jason and {Werk}, Jessica K. and {Oppenheimer}, Benjamin D. and {Peeples}, Molly S. and {Prochaska}, J. Xavier and {Tripp}, Todd M. and {Katz}, Neal and {Dav{\\'e}}, Romeel and {Fox}, Andrew J. and {Thom}, Christopher and {Ford}, Amanda Brady and {Weinberg}, David H. and {Burchett}, Joseph N. and {Kollmeier}, Juna A.},
  title = "{The COS-Dwarfs Survey: The Carbon Reservoir around Sub-L* Galaxies}",
  journal = {\\apj},
  year = 2014,
  volume = {796},
  number = {2},
  eid = {136},
  pages = {136},
  doi = {10.1088/0004-637X/796/2/136},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2014ApJ...796..136B}
}`,
    topics: ['cgm', 'cos-dwarfs', 'CIV', 'observational-survey'],
    aliases: ['Bordoloi et al. (2014)', 'COS-Dwarfs'],
  },
  {
    id: 'Wilde2021',
    shortLabel: 'Wilde et al. (2021)',
    bibcode: '2021ApJ...912....9W',
    doi: '10.3847/1538-4357/abea14',
    year: 2021,
    authors: 'Wilde, M. C., et al.',
    title: 'CGM² I: The Extent of the Circumgalactic Medium Traced by Neutral Hydrogen',
    journal: 'ApJ, 912, 9',
    bibtexKey: 'Wilde2021',
    bibtex: `@ARTICLE{Wilde2021,
  author = {{Wilde}, Matthew C. and {Werk}, Jessica K. and {Burchett}, Joseph N. and {Prochaska}, J. Xavier and {Tchernyshyov}, Kirill and {Tripp}, Todd M. and {Tejos}, Nicolas and {Lehner}, Nicolas and {Bordoloi}, Rongmon and {O'Meara}, John M. and {Tumlinson}, Jason},
  title = "{CGM$^{2}$ I: The Extent of the Circumgalactic Medium Traced by Neutral Hydrogen}",
  journal = {\\apj},
  year = 2021,
  volume = {912},
  number = {1},
  eid = {9},
  pages = {9},
  doi = {10.3847/1538-4357/abea14},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2021ApJ...912....9W}
}`,
    topics: ['cgm', 'cgm2', 'HI', 'observational-survey'],
    aliases: ['Wilde et al. (2021)', 'CGM2'],
  },
  {
    id: 'Hummels2017',
    shortLabel: 'Hummels et al. (2017)',
    bibcode: '2017ApJ...847...59H',
    doi: '10.3847/1538-4357/aa7e2d',
    year: 2017,
    authors: 'Hummels, C. B., Smith, B. D., & Silvia, D. W.',
    title: 'Trident: A Universal Tool for Generating Synthetic Absorption Spectra from Astrophysical Simulations',
    journal: 'ApJ, 847, 59',
    bibtexKey: 'Hummels2017',
    bibtex: `@ARTICLE{Hummels2017,
  author = {{Hummels}, Cameron B. and {Smith}, Britton D. and {Silvia}, Devin W.},
  title = "{Trident: A Universal Tool for Generating Synthetic Absorption Spectra from Astrophysical Simulations}",
  journal = {\\apj},
  year = 2017,
  volume = {847},
  number = {1},
  eid = {59},
  pages = {59},
  doi = {10.3847/1538-4357/aa7e2d},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2017ApJ...847...59H}
}`,
    topics: ['synthetic-spectra', 'trident', 'spectroscopy', 'voigt', 'cgm', 'igm'],
    aliases: ['Hummels et al. (2017)', 'Hummels et al. (2017) Trident', 'Trident'],
  },
  {
    id: 'Boyd2020',
    shortLabel: 'Boyd et al. (2020)',
    bibcode: '2020JOSS....5.2581B',
    doi: '10.21105/joss.02581',
    year: 2020,
    authors: 'Boyd, B., et al.',
    title: 'SALSA: A Python Package for Constructing Synthetic Quasar Absorption Line Catalogs from Astrophysical Hydrodynamic Simulations',
    journal: 'JOSS, 5, 2581',
    bibtexKey: 'Boyd2020',
    bibtex: `@ARTICLE{Boyd2020,
  author = {{Boyd}, Brendan and {Silvia}, Devin and {O'Shea}, Brian and {Tumlinson}, Jason and {Peeples}, Molly and {Earl}, Nicholas},
  title = "{SALSA: A Python Package for Constructing Synthetic Quasar Absorption Line Catalogs from Astrophysical Hydrodynamic Simulations}",
  journal = {Journal of Open Source Software},
  year = 2020,
  volume = {5},
  number = {52},
  eid = {2581},
  pages = {2581},
  doi = {10.21105/joss.02581},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2020JOSS....5.2581B}
}`,
    topics: ['synthetic-spectra', 'salsa', 'absorber-extraction', 'cgm'],
    aliases: ['Boyd et al. (2020)', 'SALSA (Boyd+20)'],
  },
  {
    id: 'Nelson2026salsa',
    shortLabel: 'Nelson et al. (2026)',
    bibcode: '2025arXiv251019904N',
    doi: '10.33232/001c.175274',
    year: 2026,
    authors: 'Nelson, D., et al.',
    title: 'The Synthetic Absorption Line Spectral Almanac (SALSA)',
    journal: 'The Open Journal of Astrophysics, 9, 175274',
    bibtexKey: 'Nelson2026salsa',
    bibtex: `@ARTICLE{Nelson2026salsa,
  author = {{Nelson}, Dylan and {Peroux}, Celine and {Richter}, Philipp and {Pieri}, Matthew M. and {Lopez}, Sebastian and {Bordoloi}, Rongmon and {Zou}, Siwei and {Burchett}, Joseph N. and {Davies}, Rebecca L. and {Ramesh}, Rahul and {Smith}, Matthew C. and {Borthakur}, Sanchayeeta and {Churchill}, Christopher W.},
  title = "{The Synthetic Absorption Line Spectral Almanac (SALSA)}",
  journal = {The Open Journal of Astrophysics},
  year = 2026,
  volume = {9},
  pages = {175274},
  doi = {10.33232/001c.175274},
  eprint = {2510.19904},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2025arXiv251019904N}
}`,
    topics: ['synthetic-spectra', 'salsa', 'voronoi', 'tng', 'cgm'],
    aliases: ['Nelson et al. (2026)', 'Nelson et al. (2026) SALSA', 'SALSA', 'SALSA-style Voronoi'],
  },
  {
    id: 'Byrohl2026',
    shortLabel: 'Byrohl & Nelson (2026)',
    bibcode: '2025arXiv250711603B',
    doi: '10.1051/0004-6361/202556517',
    year: 2026,
    authors: 'Byrohl, C., & Nelson, D.',
    title: 'THOR: A GPU-accelerated and MPI-parallel radiative transfer code',
    journal: 'A&A (arXiv:2507.11603)',
    bibtexKey: 'Byrohl2026',
    bibtex: `@ARTICLE{Byrohl2026,
  author = {{Byrohl}, Chris and {Nelson}, Dylan},
  title = "{THOR: A GPU-accelerated and MPI-parallel radiative transfer code}",
  journal = {\\aap},
  year = 2026,
  doi = {10.1051/0004-6361/202556517},
  eprint = {2507.11603},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2025arXiv250711603B}
}`,
    topics: ['radiative-transfer', 'thor', 'tng', 'lyman-alpha', 'mcrt'],
    aliases: ['Byrohl & Nelson (2026)', 'Byrohl & Nelson (2026) THOR', 'THOR'],
  },
  {
    id: 'Hopkins2018',
    shortLabel: 'Hopkins et al. (2018)',
    bibcode: '2018MNRAS.480..800H',
    doi: '10.1093/mnras/sty1690',
    year: 2018,
    authors: 'Hopkins, P. F., et al.',
    title: 'FIRE-2 simulations: physics versus numerics in galaxy formation',
    journal: 'MNRAS, 480, 800',
    bibtexKey: 'Hopkins2018',
    bibtex: `@ARTICLE{Hopkins2018,
  author = {{Hopkins}, Philip F. and {Wetzel}, Andrew and {Kere{\\v{s}}}, Du{\\v{s}}an and {Faucher-Gigu{\\\`e}re}, Claude-Andr{\\'e} and {Quataert}, Eliot and {Boylan-Kolchin}, Michael and {Murray}, Norman and {Hayward}, Christopher C. and {Garrison-Kimmel}, Shea and {Hummels}, Cameron and {Feldmann}, Robert and {Torrey}, Paul and {Ma}, Xiangcheng and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Su}, Kung-Yi and {Orr}, Matthew and {Schmitz}, Denise and {Escala}, Ivanna and {Sanderson}, Robyn and {Grudi{\\'c}}, Michael Y. and {Hafen}, Zachary and {Kim}, Ji-hoon and {Fitts}, Alex and {Bullock}, James S. and {Wheeler}, Coral and {Chan}, T.~K. and {Elbert}, Oliver D. and {Narayanan}, Desika},
  title = "{FIRE-2 simulations: physics versus numerics in galaxy formation}",
  journal = {\\mnras},
  year = 2018,
  volume = {480},
  number = {1},
  pages = {800-863},
  doi = {10.1093/mnras/sty1690},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2018MNRAS.480..800H}
}`,
    topics: ['fire-2', 'simulations', 'cgm', 'feedback'],
    aliases: ['Hopkins et al. (2018)', 'Hopkins+18', 'FIRE-2'],
  },
  {
    id: 'Wetzel2023',
    shortLabel: 'Wetzel et al. (2023)',
    bibcode: '2023ApJS..265...44W',
    doi: '10.3847/1538-4365/acb99a',
    year: 2023,
    authors: 'Wetzel, A., et al.',
    title: 'Public Data Release of the FIRE-2 Cosmological Zoom-in Simulations of Galaxy Formation',
    journal: 'ApJS, 265, 44',
    bibtexKey: 'Wetzel2023',
    bibtex: `@ARTICLE{Wetzel2023,
  author = {{Wetzel}, Andrew and {Hayward}, Christopher C. and {Sanderson}, Robyn E. and {Ma}, Xiangcheng and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Feldmann}, Robert and {Chan}, T.~K. and {El-Badry}, Kareem and {Wheeler}, Coral and {Garrison-Kimmel}, Shea and {Nikakhtar}, Farnik and {Panithanpaisal}, Nondh and {Arora}, Arpit and {Gurvich}, Alexander B. and {Samuel}, Jenna and {Sameie}, Omid and {Pandya}, Viraj and {Hafen}, Zachary and {Hummels}, Cameron and {Loebman}, Sarah and {Boylan-Kolchin}, Michael and {Bullock}, James S. and {Faucher-Gigu{\\\`e}re}, Claude-Andr{\\'e} and {Kere{\\v{s}}}, Du{\\v{s}}an and {Quataert}, Eliot and {Hopkins}, Philip F.},
  title = "{Public Data Release of the FIRE-2 Cosmological Zoom-in Simulations of Galaxy Formation}",
  journal = {\\apjs},
  year = 2023,
  volume = {265},
  number = {2},
  eid = {44},
  pages = {44},
  doi = {10.3847/1538-4365/acb99a},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2023ApJS..265...44W}
}`,
    topics: ['fire-2', 'simulations', 'cgm'],
    aliases: ['Wetzel et al. (2023)', 'Wetzel et al. (2023) FIRE-2'],
  },
  {
    id: 'Dave2019',
    shortLabel: 'Dave et al. (2019)',
    bibcode: '2019MNRAS.486.2827D',
    doi: '10.1093/mnras/stz937',
    year: 2019,
    authors: 'Dave, R., et al.',
    title: 'SIMBA: Cosmological simulations with black hole growth and feedback',
    journal: 'MNRAS, 486, 2827',
    bibtexKey: 'Dave2019',
    bibtex: `@ARTICLE{Dave2019,
  author = {{Dav{\\'e}}, Romeel and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Narayanan}, Desika and {Li}, Qi and {Rafieferantsoa}, Mika H. and {Appleby}, Sarah},
  title = "{SIMBA: Cosmological simulations with black hole growth and feedback}",
  journal = {\\mnras},
  year = 2019,
  volume = {486},
  number = {2},
  pages = {2827-2849},
  doi = {10.1093/mnras/stz937},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2019MNRAS.486.2827D}
}`,
    topics: ['simba', 'simulations', 'cgm', 'igm', 'agn-feedback'],
    aliases: ['Davé et al. (2019)', 'Dave et al. (2019)', 'SIMBA'],
  },
  {
    id: 'KimOstriker2017',
    shortLabel: 'Kim & Ostriker (2017)',
    bibcode: '2017ApJ...846..133K',
    doi: '10.3847/1538-4357/aa8599',
    year: 2017,
    authors: 'Kim, C.-G., & Ostriker, E. C.',
    title: 'Three-phase Interstellar Medium in Galaxies Resolving Evolution with Star Formation and Supernova Feedback (TIGRESS)',
    journal: 'ApJ, 846, 133',
    bibtexKey: 'Kim2017',
    bibtex: `@ARTICLE{Kim2017,
  author = {{Kim}, Chang-Goo and {Ostriker}, Eve C.},
  title = "{Three-phase Interstellar Medium in Galaxies Resolving Evolution with Star Formation and Supernova Feedback (TIGRESS): Algorithms, Fiducial Model, and Convergence}",
  journal = {\\apj},
  year = 2017,
  volume = {846},
  number = {2},
  eid = {133},
  pages = {133},
  doi = {10.3847/1538-4357/aa8599},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2017ApJ...846..133K}
}`,
    topics: ['ism', 'tigress', 'simulations', 'feedback'],
    aliases: ['Kim & Ostriker (2017)', 'Kim & Ostriker (2017) TIGRESS', 'TIGRESS'],
  },
  {
    id: 'Grudic2021',
    shortLabel: 'Grudic et al. (2021)',
    bibcode: '2021MNRAS.506.2199G',
    doi: '10.1093/mnras/stab1347',
    year: 2021,
    authors: 'Grudic, M. Y., et al.',
    title: 'STARFORGE: toward a comprehensive numerical model of star cluster formation and feedback',
    journal: 'MNRAS, 506, 2199',
    bibtexKey: 'Grudic2021',
    bibtex: `@ARTICLE{Grudic2021,
  author = {{Grudi{\\'c}}, Michael Y. and {Guszejnov}, D{\\'a}vid and {Hopkins}, Philip F. and {Offner}, Stella S.~R. and {Faucher-Gigu{\\\`e}re}, Claude-Andr{\\'e}},
  title = "{STARFORGE: toward a comprehensive numerical model of star cluster formation and feedback}",
  journal = {\\mnras},
  year = 2021,
  volume = {506},
  number = {2},
  pages = {2199-2231},
  doi = {10.1093/mnras/stab1347},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2021MNRAS.506.2199G}
}`,
    topics: ['ism', 'starforge', 'simulations', 'gmc'],
    aliases: ['Grudić et al. (2021)', 'Grudić et al. (2021) STARFORGE', 'Grudic et al. (2021)', 'STARFORGE'],
  },
  {
    id: 'Draine2011',
    shortLabel: 'Draine (2011)',
    bibcode: '2011piim.book.....D',
    year: 2011,
    authors: 'Draine, B. T.',
    title: 'Physics of the Interstellar and Intergalactic Medium',
    journal: 'Princeton University Press',
    bibtexKey: 'Draine2011',
    bibtex: `@BOOK{Draine2011,
  author = {{Draine}, Bruce T.},
  title = "{Physics of the Interstellar and Intergalactic Medium}",
  publisher = {Princeton University Press},
  year = 2011,
  adsurl = {https://ui.adsabs.harvard.edu/abs/2011piim.book.....D}
}`,
    topics: ['ism', 'igm', 'cog', 'spectroscopy', 'voigt'],
    aliases: ['Draine (2011)', 'Draine (2011) Physics of the ISM and IGM'],
  },
  {
    id: 'Lupton2004',
    shortLabel: 'Lupton et al. (2004)',
    bibcode: '2004PASP..116..133L',
    doi: '10.1086/382245',
    year: 2004,
    authors: 'Lupton, R., et al.',
    title: 'Preparing Red-Green-Blue Images from CCD Data',
    journal: 'PASP, 116, 133',
    bibtexKey: 'Lupton2004',
    bibtex: `@ARTICLE{Lupton2004,
  author = {{Lupton}, Robert and {Blanton}, Michael R. and {Fekete}, George and {Hogg}, David W. and {O'Mullane}, Wil and {Szalay}, Alex and {Wherry}, Nicholas},
  title = "{Preparing Red-Green-Blue Images from CCD Data}",
  journal = {\\pasp},
  year = 2004,
  volume = {116},
  number = {816},
  pages = {133-137},
  doi = {10.1086/382245},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2004PASP..116..133L}
}`,
    topics: ['imaging', 'asinh', 'optical'],
    aliases: ['Lupton et al. (2004)'],
  },
  {
    id: 'Cardelli1989',
    shortLabel: 'Cardelli et al. (1989)',
    bibcode: '1989ApJ...345..245C',
    doi: '10.1086/167900',
    year: 1989,
    authors: 'Cardelli, J. A., Clayton, G. C., & Mathis, J. S.',
    title: 'The Relationship between Infrared, Optical, and Ultraviolet Extinction',
    journal: 'ApJ, 345, 245',
    bibtexKey: 'Cardelli1989',
    bibtex: `@ARTICLE{Cardelli1989,
  author = {{Cardelli}, Jason A. and {Clayton}, Geoffrey C. and {Mathis}, John S.},
  title = "{The Relationship between Infrared, Optical, and Ultraviolet Extinction}",
  journal = {\\apj},
  year = 1989,
  volume = {345},
  pages = {245-256},
  doi = {10.1086/167900},
  adsurl = {https://ui.adsabs.harvard.edu/abs/1989ApJ...345..245C}
}`,
    topics: ['dust', 'extinction', 'imaging', 'ism'],
    aliases: ['Cardelli et al. (1989)', 'CCM89'],
  },
  {
    id: 'Calzetti2000',
    shortLabel: 'Calzetti et al. (2000)',
    bibcode: '2000ApJ...533..682C',
    doi: '10.1086/308692',
    year: 2000,
    authors: 'Calzetti, D., et al.',
    title: 'The Dust Content and Opacity of Actively Star-Forming Galaxies',
    journal: 'ApJ, 533, 682',
    bibtexKey: 'Calzetti2000',
    bibtex: `@ARTICLE{Calzetti2000,
  author = {{Calzetti}, Daniela and {Armus}, Lee and {Bohlin}, Ralph C. and {Kinney}, Anne L. and {Koornneef}, Jan and {Storchi-Bergmann}, Thaisa},
  title = "{The Dust Content and Opacity of Actively Star-Forming Galaxies}",
  journal = {\\apj},
  year = 2000,
  volume = {533},
  number = {2},
  pages = {682-695},
  doi = {10.1086/308692},
  adsurl = {https://ui.adsabs.harvard.edu/abs/2000ApJ...533..682C}
}`,
    topics: ['dust', 'extinction', 'imaging', 'star-formation'],
    aliases: ['Calzetti et al. (2000)'],
  },
];

const ENTRY_BY_ID = new Map<string, LiteratureEntry>(
  LITERATURE_REGISTRY.map((entry) => [entry.id, entry]),
);

const COMPOSITE_CITATIONS: Record<string, readonly string[]> = {
  'nelson et al. (2018, 2019)': ['Nelson2018', 'Nelson2019'],
  'nelson et al. (2019, 2024)': ['Nelson2019', 'Nelson2024'],
  'tumlinson et al. (2011, 2017)': ['Tumlinson2011', 'Tumlinson2017'],
};

function normalizeCiteKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

const ENTRY_BY_ALIAS = new Map<string, LiteratureEntry>();
for (const entry of LITERATURE_REGISTRY) {
  ENTRY_BY_ALIAS.set(normalizeCiteKey(entry.id), entry);
  ENTRY_BY_ALIAS.set(normalizeCiteKey(entry.shortLabel), entry);
  ENTRY_BY_ALIAS.set(normalizeCiteKey(entry.bibtexKey), entry);
  ENTRY_BY_ALIAS.set(normalizeCiteKey(entry.bibcode), entry);
  if (entry.aliases) {
    for (const alias of entry.aliases) {
      ENTRY_BY_ALIAS.set(normalizeCiteKey(alias), entry);
    }
  }
}

export function isValidAdsBibcode(bibcode: string): boolean {
  return typeof bibcode === 'string' && ADS_BIBCODE_RE.test(bibcode);
}

/**
 * Returns a safe NASA ADS abstract URL for a verified 19-char bibcode.
 * Throws if the bibcode is malformed so untrusted URLs can never be emitted.
 */
export function buildAdsAbstractUrl(bibcode: string): string {
  if (!isValidAdsBibcode(bibcode)) {
    throw new Error(`Invalid NASA ADS bibcode: ${bibcode}`);
  }
  return `${ADS_ABSTRACT_BASE_URL}${encodeURIComponent(bibcode)}/abstract`;
}

/**
 * Returns a safe external Lodestone alpha background reading URL.
 * Validates the slug strictly against `[A-Za-z0-9/_-]+` to prevent protocol or
 * path injection.
 */
export function buildLodestoneUrl(slug: string): string {
  if (typeof slug !== 'string') {
    throw new Error(`Invalid Lodestone reference slug: ${String(slug)}`);
  }
  const trimmed = slug.replace(/^\/+/, '');
  if (!trimmed || trimmed.includes('..') || !SAFE_LODESTONE_SLUG_RE.test(trimmed)) {
    throw new Error(`Invalid Lodestone reference slug: ${slug}`);
  }
  return `${LODESTONE_BASE_URL}${trimmed}`;
}

export function getLiteratureById(id: string): LiteratureEntry | undefined {
  if (typeof id !== 'string') return undefined;
  return ENTRY_BY_ID.get(id);
}

/**
 * Resolves a human citation label (including composite labels such as
 * `"Nelson et al. (2018, 2019)"`) into verified registry entries.
 */
export function resolveCitation(rawLabel: string): LiteratureEntry[] {
  if (typeof rawLabel !== 'string') return [];
  const norm = normalizeCiteKey(rawLabel);
  if (!norm) return [];

  const compositeIds = Object.hasOwn(COMPOSITE_CITATIONS, norm) ? COMPOSITE_CITATIONS[norm] : undefined;
  if (compositeIds) {
    return compositeIds
      .map((id) => ENTRY_BY_ID.get(id))
      .filter((entry): entry is LiteratureEntry => Boolean(entry));
  }

  const exact = ENTRY_BY_ALIAS.get(norm);
  if (exact) return [exact];

  // Fallback: match by first author surname + 4-digit year if present
  const yearMatch = norm.match(/\b(19|20)\d{2}\b/);
  if (yearMatch) {
    const year = Number(yearMatch[0]);
    const firstWord = norm.split(/[^a-z]+/).find((w) => w.length >= 3);
    if (firstWord) {
      const hit = LITERATURE_REGISTRY.find(
        (entry) =>
          entry.year === year && normalizeCiteKey(entry.authors).startsWith(firstWord),
      );
      if (hit) return [hit];
    }
  }

  return [];
}

/**
 * Returns deduplicated registry entries matching any of the supplied topic tags.
 */
export function getCitationsForTopics(topics: readonly string[]): LiteratureEntry[] {
  if (!Array.isArray(topics)) return [];
  const wanted = new Set(
    topics
      .filter((t): t is string => typeof t === 'string')
      .map((t) => normalizeCiteKey(t))
      .filter(Boolean),
  );
  if (wanted.size === 0) return [];
  const seen = new Set<string>();
  const out: LiteratureEntry[] = [];
  for (const entry of LITERATURE_REGISTRY) {
    if (seen.has(entry.id)) continue;
    if (entry.topics.some((topic) => wanted.has(normalizeCiteKey(topic)))) {
      seen.add(entry.id);
      out.push(entry);
    }
  }
  return out;
}

/**
 * Builds a clean, deduplicated `.bib` text bundle for the provided entries.
 */
export function formatBibtexBundle(entries: readonly LiteratureEntry[]): string {
  if (!Array.isArray(entries)) return '';
  const seen = new Set<string>();
  const blocks: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.bibtexKey !== 'string' || !entry.bibtexKey.trim()) continue;
    if (typeof entry.bibtex !== 'string' || !entry.bibtex.trim()) continue;
    if (seen.has(entry.bibtexKey)) continue;
    seen.add(entry.bibtexKey);
    blocks.push(entry.bibtex.trim());
  }
  if (blocks.length === 0) return '';
  return `% HaloSight verified NASA ADS citations (${blocks.length} entries)\n\n${blocks.join('\n\n')}\n`;
}

/**
 * Returns a core CGM/IGM/spectroscopy BibTeX bundle for the active workspace context.
 */
export function buildContextCitationsBibtex(opts?: {
  suite?: string;
  scale?: string;
  ions?: readonly string[];
}): string {
  const coreIds = [
    'Morton2003',
    'Ferland2017',
    'FaucherGiguere2020',
    'SavageSembach1991',
    'Hummels2017',
    'Tumlinson2017',
  ];
  const entries: LiteratureEntry[] = [];
  const seen = new Set<string>();
  const push = (entry?: LiteratureEntry) => {
    if (!entry || seen.has(entry.id)) return;
    seen.add(entry.id);
    entries.push(entry);
  };

  for (const id of coreIds) {
    push(ENTRY_BY_ID.get(id));
  }

  const topics: string[] = [];
  if (typeof opts?.suite === 'string') {
    const s = opts.suite.toLowerCase();
    if (s.includes('tng-cluster')) topics.push('tng-cluster', 'icm');
    else if (s.includes('tng')) topics.push('tng');
    if (s.includes('fire')) topics.push('fire-2');
    if (s.includes('simba')) topics.push('simba');
    if (s.includes('tigress')) topics.push('tigress');
    if (s.includes('starforge')) topics.push('starforge');
  }
  if (typeof opts?.scale === 'string') {
    topics.push(opts.scale.toLowerCase());
  }
  if (Array.isArray(opts?.ions)) {
    for (const ion of opts.ions) {
      if (typeof ion === 'string') topics.push(ion);
    }
  }

  for (const entry of getCitationsForTopics(topics)) {
    push(entry);
  }

  return formatBibtexBundle(entries);
}
