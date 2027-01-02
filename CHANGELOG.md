# Changelog

All notable changes to **HaloSight** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.9.6] - 2027-01-02

### Highlights

- Ion columns and spectra of rays cast in the browser through 3D cubes were wrong in 0.9.5 and earlier. They now match the cubes.
- Old rays from 3D cubes, saved in your browser with wrong numbers, are removed. Rays computed from gas cells are right and stay.
- The H I width column of the catalogue CSV is gone. It was not a line width, so do not use its old values.
- The page and the CSV name the line shape that each spectrum used. After a ray set by two points the name could be wrong.
- Region statistics work on maps of every size, up to 4096 pixels.
- The color bar in 3D says when the ion on screen comes from the older ion model.

### Changed

- **README**: it is half as long, has clips of a cluster and an ISM patch and clips made for phones, and gives a BibTeX entry for the release. The lists of data and limits are now in `docs/DATA_AND_LIMITS.md` ([#3327](https://github.com/tanmay-starslab/halosight/pull/3327), [#3333](https://github.com/tanmay-starslab/halosight/pull/3333)).

### Fixed

- **Columns of rays cast through the 3D cubes**: these log N were wrong in 0.9.5 and earlier, and are now the sum over the cube voxels that the ray crosses, rounded to 0.01 dex. They could be far too high or too low: the page averaged logarithms, took 512 points, and filled voxels without the ion from a coarser cube. With today's public cubes, over 240 rays in each of four objects, log N changes by 0.07 dex in the median and 0.59 dex at the 95th percentile. The largest change is a drop of 7.2 dex, in Si III. Rays stored before this release: see the entry on stored rays. This release repairs the pages that come with it; the web atlas is updated separately. Rays computed from gas cells, as in the main app window, the command line and Python, did not have this fault ([#3340](https://github.com/tanmay-starslab/halosight/pull/3340)).
- **Spectra of rays cast through the 3D cubes**: these were wrong too, most of all in clusters, and are now right for the gas on the ray. They agree with a direct Voigt sum over the 512 steps of the ray to 0.1 percent in equivalent width, for lines above 1 mÅ. Each step still has one velocity and one temperature, so a line can differ by several percent from a sum over every voxel. Before, in two TNG50-1 galaxies, log N was up to 0.05 dex off above log N 11, more for fainter ions, and equivalent widths were 0.5 to 1 percent off in the median and far more for some weak lines. In a TNG-Cluster object H I lines were about 40 percent too strong, because line widths stopped at b = 180 km/s and gas faster than 1480 km/s was drawn at the edge of the spectrum. The ICM, IGM and ISM pages now read every cube level that the ray crosses, as the CGM page did. In the cluster this changes 14 of 120 test rays, a few of them by several dex for low ions. If the code that casts rays does not load, the page says so and no longer uses a coarser method. The spectrum takes about 0.2 s instead of 0.005 s.([#3341](https://github.com/tanmay-starslab/halosight/pull/3341)).
- **Stored rays with wrong numbers**: rays cast through the 3D cubes before 0.9.6 are deleted from the browser's storage when a portal page opens, and the page says how many. Cast them again. A stored ray that may be one of them, but not surely, stays with the line "Cast before version 0.9.6, cast again for correct numbers." Rays from a server and settings are not touched ([#3343](https://github.com/tanmay-starslab/halosight/pull/3343)).
- **H I widths in the catalogue CSV**: the column `W_kms_HI` is gone, because it was not the width of the line. It was half of the velocity range over which the spectrum is stored, 1.4 to 3.7 times the real width in TNG50-1 488530. All releases since 0.7.0 have it in the catalogue CSV, in `tables/data.csv` of the Paper Package and in the VO table. Do not use it as a width ([#3345](https://github.com/tanmay-starslab/halosight/pull/3345)).
- **Line shape named with a spectrum**: after a ray set by two points, the page and the CSV could name the wrong line shape. Each spectrum now carries the one it was made with, and the page, the CSV, Ion Zoom, saved figures, scripts, the Paper Package, FITS and ASCII files and the chat read it from there. Before, a ray set by two points on a hosted galaxy was labelled "R 18k" in the page and the CSV, although lines such as Si III used the HST/COS G130M table. The CSV now says which lines used the table and which a Gaussian. The fluxes do not change ([#3344](https://github.com/tanmay-starslab/halosight/pull/3344)).
- **Older ion model in 3D**: the colour bar legend says "Older ion model" whenever the ion on screen has cubes from the older table, not only while 3D Controls is open. Figures saved without a caption say it too ([#3337](https://github.com/tanmay-starslab/halosight/pull/3337)).
- **Ion model of rays cast through the 3D cubes**: a new ray names the ion model that the cubes of its object really have, in the spectra, the gallery, the chat, the CSV and the saved figure. Before, every such ray was called Trident HM2012. The pages and docs no longer give all hosted cubes one model ([#3339](https://github.com/tanmay-starslab/halosight/pull/3339)).
- **Voigt fits in the portals**: they work again. The noise level did not reach the fit, so every fit failed, and only the red colour of "fits 5 of 5" showed it ([#3344](https://github.com/tanmay-starslab/halosight/pull/3344)).
- **FITS files of hosted galaxies**: "Download 2D FITS" and "Download 3D FITS Cube" work for galaxies with hosted gas cells, such as the default one. They gave error 404 ([#3344](https://github.com/tanmay-starslab/halosight/pull/3344)).
- **Star source in spectra**: Ion Zoom and the Spectra tab say "Provenance" where "Gas-Proxy" or "PartType4" stood. Those named the source of the stars, but the spectrum is computed from gas ([#3337](https://github.com/tanmay-starslab/halosight/pull/3337)).
- **Very short cell crossings on sightlines**: a ray through a moving mesh could miss a cell it crosses for a very short distance (0.2 to 0.3 pc in three of 70,027 crossings of ten TNG50 haloes, at most 0.97 pc in 4.3 million), or put a face up to 0.3 pc out of place. The path went to the neighbours, so its length was right, and total H changed by at most 0.00004 dex on more than 300,000 test rays. On such a ray an absorber of the SPICE list, or a Voigt fit of a saturated line, can change by much more than the column, in one test fit by 0.9 dex. The ray now looks for the next cell on the face itself, which finds about 19 of 20 of these cells and makes a ray 15 to 20 percent faster ([#3331](https://github.com/tanmay-starslab/halosight/pull/3331)).
- **First download of a galaxy when Hugging Face limits requests**: a ray through hosted gas no longer stops with HTTP 503 after three refused requests in half a second. The server now reads the wait time that Hugging Face sends, asks for one file only, and tries again after short failures. For a longer wait it says how many seconds are left, and the Python client waits that long if `timeout` allows it, at most 330 s in total. No computed number changes ([#3330](https://github.com/tanmay-starslab/halosight/pull/3330)).
- **Line choice**: a click on a line in the Spectra grid selects that line, not the first line of its ion ([#3329](https://github.com/tanmay-starslab/halosight/pull/3329)).
- **Sightline sliders in 3D**: while a slider moves, 3D and the 2D map draw the ray that is cast, so the line no longer jumps when the spectra arrive. A slider of the 3D page changes only its own value, and rays through local files are drawn on the cells they cross ([#3329](https://github.com/tanmay-starslab/halosight/pull/3329)).
- **Two-point rays**: the card says before the first ray whether the object has hosted gas cells. Where none are published, as for the DREAMS halos, it refuses the ray at once ([#3329](https://github.com/tanmay-starslab/halosight/pull/3329)).
- **Toolkit reasons**: when a toolkit falls back to the built-in version, the reason is the error of the original code and is cut only between words ([#3329](https://github.com/tanmay-starslab/halosight/pull/3329)).
- **Names of data sources**: "Hosted simulation cells" replaces "Hosted Option B (HF)" and is written once, and "stored spectra" replaces "HF SSD" ([#3329](https://github.com/tanmay-starslab/halosight/pull/3329)).
- **Small display errors**: the Session panel names the source of the spectra on screen, the Voigt lab says "No spectrum" when it has none, the blue part of the Pick Ray sliders follows the value, and "Show Explanations" stays in its box ([#3344](https://github.com/tanmay-starslab/halosight/pull/3344)).
- **Field changes in 3D**: a new field appears whole at its coarse level, without a box edge while finer levels fade in ([#3329](https://github.com/tanmay-starslab/halosight/pull/3329)).
- **Region statistics on large maps**: they work on maps of every size, up to 4096 pixels. From 512 pixels on they failed with error 413, because the page sent the whole map as text. It now sends only the pixels around the region, and the numbers are the same. The server handles two such requests at a time and the others wait. A polygon with hundreds of corners over a whole 4096 pixel map is refused. The contour tool had the same fault and now works up to 1024 pixels; on larger maps it says why it draws nothing. Saving a 4096 pixel map as FITS could fail in the same way and now works ([#3328](https://github.com/tanmay-starslab/halosight/pull/3328)).
- **Paper Package without a figure**: the server and the page no longer add an empty drawing as `figure1.svg`. The package holds the figure that the page made, or says that none was sent ([#3344](https://github.com/tanmay-starslab/halosight/pull/3344)).
- **Small screens**: on a phone you can reach the ray sliders, the close button of the Export window and all buttons of Explorer mode. At 1280 pixels the Analysis buttons wrap instead of leaving the screen ([#3344](https://github.com/tanmay-starslab/halosight/pull/3344)).
- **Command line help**: `cgs-server --help` and `--version` print the help and the version, and an unknown option is an error. Before, each of them started a server. `halosight-mcp` had the same fault and waited for input ([#3328](https://github.com/tanmay-starslab/halosight/pull/3328)).
- **Real-data check of TNG50 against FIRE-2 and SIMBA**: the test failed because its stored map differences were from before Compare stopped scoring pixels without gas. They are now 0.738 and 0.635 dex, not 1.319 and 1.292. Results of the app do not change ([#3332](https://github.com/tanmay-starslab/halosight/pull/3332)).
- **Desktop app on Linux**: `zbus` is now 5.19.3 and `zvariant` 5.15.3, which close three published security advisories (RUSTSEC-2026-0724, 0740 and 0741). The exception for the first one is gone. `ws`, used only by the page tests, is now 8.23.4 for the same reason ([#3338](https://github.com/tanmay-starslab/halosight/pull/3338)).
- **Release builds**: the last job collects the installers in a folder of its own. For 0.9.5 it stopped on a folder with the same name, and the release was finished by hand ([#3326](https://github.com/tanmay-starslab/halosight/pull/3326)).

## [0.9.5] - 2026-12-27

### Highlights

- Results differ from 0.9.4: new ion table, thermal line widths, and sightlines that follow each particle or cell. The changelog has sizes.
- Low ions through the disks of hosted galaxies change by factors of a few, because star-forming gas now counts as cold gas.
- Spectra, maps, 3D views and Compare show real gas or say why they cannot. They no longer draw stand-ins.
- Generate any of 272 absorption lines on a sightline. Voigt fits say when a line gives only a lower limit.
- Local files open on the main galaxy, keep their full mass when thinned, and show progress with a Cancel button.
- The catalog has 945 objects, now with DREAMS halos, 38 real ISM volumes and gas cells for 362 clusters.

### Added

- **Lines on the current ray**: 272 of the 320 lines of the cited `halosight-v1` list can be generated on any ray through real gas cells. Each spectrum names its ion model, atomic data source and abundance source. Use the line picker, `lines` in a request, `GET /api/lines`, `cgs raycast --lines` or `CgsClient.lines()`. Sulfur and nine rarer elements are scaled from solar ratios, without dust depletion. Ni II is refused because its ion fraction rests on one uncertain rate. Under c17.03 / FG11, 114 lines are available ([#3271](https://github.com/tanmay-starslab/halosight/pull/3271), [#3282](https://github.com/tanmay-starslab/halosight/pull/3282), [#3285](https://github.com/tanmay-starslab/halosight/pull/3285), [#3295](https://github.com/tanmay-starslab/halosight/pull/3295)).
- **Line picker**: choose which lines the Spectra tab shows, with search, grouping, presets that follow the redshift, and favorites ([#3272](https://github.com/tanmay-starslab/halosight/pull/3272)).
- **All-stage ion table**: CLOUDY c23.01 / FG20 fractions for all 30 elements from H to Zn, 495 stages and H2. The table takes about 55 MB of memory after first use ([#3273](https://github.com/tanmay-starslab/halosight/pull/3273), [#3290](https://github.com/tanmay-starslab/halosight/pull/3290)).
- **2D map options**: gas mass surface density, FoF halo and subhalo cell sets for local snapshots, temet smoothing, and nearest bin maximum and minimum ([#3291](https://github.com/tanmay-starslab/halosight/pull/3291)).
- **More hosted objects**: 12 DREAMS halos in the CGM tab, and TIGRESS, STARFORGE, SILCC and FIRE-2 patches in the ISM tab. The catalog now has 945 objects ([#3281](https://github.com/tanmay-starslab/halosight/pull/3281)).
- **Real ISM simulations**: ten openly licensed volumes from The Well, Wibking and Krumholz, CosmicGrain II and Dhandha et al. replace the synthetic presets. They open in 3D, with a sharper inner zoom for four of them ([#2962](https://github.com/tanmay-starslab/halosight/pull/2962), [#2969](https://github.com/tanmay-starslab/halosight/pull/2969), [#2973](https://github.com/tanmay-starslab/halosight/pull/2973), [#2979](https://github.com/tanmay-starslab/halosight/pull/2979), [#2984](https://github.com/tanmay-starslab/halosight/pull/2984), [#2988](https://github.com/tanmay-starslab/halosight/pull/2988), [#3002](https://github.com/tanmay-starslab/halosight/pull/3002), [#3009](https://github.com/tanmay-starslab/halosight/pull/3009), [#3017](https://github.com/tanmay-starslab/halosight/pull/3017), [#3020](https://github.com/tanmay-starslab/halosight/pull/3020), [#3024](https://github.com/tanmay-starslab/halosight/pull/3024), [#3027](https://github.com/tanmay-starslab/halosight/pull/3027), [#3033](https://github.com/tanmay-starslab/halosight/pull/3033), [#3034](https://github.com/tanmay-starslab/halosight/pull/3034), [#3035](https://github.com/tanmay-starslab/halosight/pull/3035), [#3037](https://github.com/tanmay-starslab/halosight/pull/3037), [#3270](https://github.com/tanmay-starslab/halosight/pull/3270)).
- **Gas cells for clusters**: 362 clusters from TNG-Cluster and SIMBA open with their real gas cells, and so do 20 more TNG300-1 clusters ([#2968](https://github.com/tanmay-starslab/halosight/pull/2968), [#2976](https://github.com/tanmay-starslab/halosight/pull/2976)).
- **Your data in the labs**: each of the 46 toolkits has a Your data tab that takes your own files or the selected object. Some need the original code installed first ([#2972](https://github.com/tanmay-starslab/halosight/pull/2972), [#2977](https://github.com/tanmay-starslab/halosight/pull/2977), [#2985](https://github.com/tanmay-starslab/halosight/pull/2985), [#2986](https://github.com/tanmay-starslab/halosight/pull/2986), [#2990](https://github.com/tanmay-starslab/halosight/pull/2990), [#2993](https://github.com/tanmay-starslab/halosight/pull/2993), [#2994](https://github.com/tanmay-starslab/halosight/pull/2994), [#2997](https://github.com/tanmay-starslab/halosight/pull/2997), [#3000](https://github.com/tanmay-starslab/halosight/pull/3000), [#3001](https://github.com/tanmay-starslab/halosight/pull/3001), [#3003](https://github.com/tanmay-starslab/halosight/pull/3003), [#3005](https://github.com/tanmay-starslab/halosight/pull/3005), [#3008](https://github.com/tanmay-starslab/halosight/pull/3008), [#3010](https://github.com/tanmay-starslab/halosight/pull/3010), [#3011](https://github.com/tanmay-starslab/halosight/pull/3011), [#3012](https://github.com/tanmay-starslab/halosight/pull/3012), [#3014](https://github.com/tanmay-starslab/halosight/pull/3014), [#3015](https://github.com/tanmay-starslab/halosight/pull/3015), [#3016](https://github.com/tanmay-starslab/halosight/pull/3016), [#3018](https://github.com/tanmay-starslab/halosight/pull/3018), [#3019](https://github.com/tanmay-starslab/halosight/pull/3019), [#3023](https://github.com/tanmay-starslab/halosight/pull/3023)).
- **DREAMS from a local folder**: direct entries in the rail, the File menu and the command palette ([#2960](https://github.com/tanmay-starslab/halosight/pull/2960)).
- **Athena++ units**: cited unit presets and a calibration helper for snapshots without units in the file ([#3006](https://github.com/tanmay-starslab/halosight/pull/3006)).
- **Loading local files**: a load shows its progress and can be cancelled, which frees its memory. Where the server allows installs, one button installs a missing HDF5 reader. Enzo and Athena++ outputs appear in the file list ([#3306](https://github.com/tanmay-starslab/halosight/pull/3306)).
- **Ion and line validation**: 20 lines on 3 real sightlines compared with yt and Trident, and the reasons for each model choice, in `docs/IONS_AND_LINES.md` ([#3286](https://github.com/tanmay-starslab/halosight/pull/3286)).

### Changed

#### Results that differ from 0.9.4

The same input gives different numbers for the reasons below. Compare new results with old ones only after you read them.

- **Results change, ion model**: CLOUDY c23.01 / FG20 is now the default ionization table, in place of c17.03 / FG11. On three sightlines through one TNG50 halo the metal columns move by 0.04 dex in the median and by at most 0.19 dex. Thin photoionized gas moves more: O VI fell by 0.38 dex on one of three other TNG50 sightlines, and C III by 0.9 dex on one IGM ray. Pre-computed library spectra keep the model they were made with, named under the spectra. Old behavior: `--model c17-fg11`, `model: "c17-fg11"` in a request, or Ionization Table Default in Settings. Saved app settings that name c17.03 / FG11 move to the new table once, with a notice. If you had chosen the old table on purpose, choose it again; it then stays ([#3282](https://github.com/tanmay-starslab/halosight/pull/3282), [#3317](https://github.com/tanmay-starslab/halosight/pull/3317)).
- **Results change, line widths**: no turbulent broadening is added by default, where 5 km/s was added before. Columns of the gas do not change. Low-ion lines in cold gas get weaker: on 19 real rays Fe II 2600 keeps 0.77 and Mg II 2796 keeps 0.87 of its equivalent width in the median, and Fe II falls by 36 percent on the CGM preset ray, where O VI falls by 0.8 percent. Saturated low-ion widths now depend on the cell size, so read them as low estimates. The 3D selection overlay and the blind line finder no longer add 10 and 12 km/s of their own. The app now sums the equivalent widths of library spectra on their own grid: with a 1,500 km/s window the old values were off by up to 23 percent, and by 1 to 2 percent in the median. Old behavior: Turbulence at 5 in the app, `--b-turb 5`, or `b_turb_kms: 5` ([#3294](https://github.com/tanmay-starslab/halosight/pull/3294)).
- **Results change, particle sightlines**: sightlines through particle codes integrate the smoothing kernel instead of taking the nearest particle. The old median hydrogen columns were 1.3 to 2.6 times too high through FIRE-2 disk and center patches, 1.9 times through a CAMELS-SIMBA halo, 1.2 times through a SIMBA-100 object, and 1 to 8 percent too high through STARFORGE clouds and FIRE-2 halos. CAMELS-Swift-EAGLE halos were 1.3 to 1.6 times and CAMELS-Astrid halos 1.05 to 1.08 times too high. Metal lines can move either way: C IV 1548 gets 1.5 times stronger in the median through one FIRE-2 center patch. Moving-mesh data do not change. Old behavior: `--estimator nearest_cell`, `estimator: nearest_cell`, or the estimator menu of the Spectra tab ([#3293](https://github.com/tanmay-starslab/halosight/pull/3293)).
- **Results change, grid sightlines**: sightlines through RAMSES, Enzo, FLASH and Athena++ grids, and through the hosted TIGRESS and SILCC patches, follow each cell's own box. Before, each point took the nearest cell center, which is wrong where the cell size changes. On the RAMSES test halo the hydrogen column was off by up to 0.027 dex and single ions by up to 0.30 dex. Rays that leave a small patch no longer count gas beyond its edge, which changes them by up to 2.9 dex on one TIGRESS patch. The five objects from The Well and one SILCC patch keep the nearest cell. Old behavior: `--estimator nearest_cell`, `estimator: nearest_cell`, or the estimator menu of the Spectra tab ([#3307](https://github.com/tanmay-starslab/halosight/pull/3307)).
- **Results change, grid maps**: 2D maps of RAMSES, Enzo, FLASH, Athena++, TIGRESS, SILCC and The Well data draw each cell as its own box, not as a round blob. This removes a dot pattern of up to 0.25 dex that is not in the data. On seven test sets single pixels were off by 0.002 to 0.07 dex in the median and by 0.10 to 0.92 dex at worst. Maps with a depth window now cut cells at its edge, so their totals fall to 0.69 to 0.94 of the old ones. TIGRESS columns are 0.036 dex lower and SILCC columns 0.027 dex. Moving-mesh and particle maps do not change. Old behavior: `smoothing_preset: halosight` ([#3314](https://github.com/tanmay-starslab/halosight/pull/3314)).
- **Results change, star-forming gas in hosted objects**: dense star-forming gas in TNG, Illustris, SIMBA, Auriga, Astrid, Swift-EAGLE and CosmicGrain II objects is now treated as cold gas, as in local files. Its stored temperature stands for pressure and is not a real temperature. Low ions through disks change by factors of a few. On 20 sightlines through the disk of TNG50 488530 the medians change by +0.53 dex in H I, +0.47 dex in Mg II and -1.69 dex in Si III, and single rays by up to 1.16, 1.08 and 3.14 dex. N V, O VI and higher ions do not change there. The H I map total of that galaxy was 60 percent of what it is now. Its H-alpha and Mg II 2798 emission maps lose the light of this gas: their totals were 191 and 63 times higher. 22 Auriga dwarf and low-mass runs and the CAMELS-GZ28 objects are not corrected, because their files do not say which gas forms stars, and the app and the exports say so. AGORA, CROCODILE and GZ28 use the recorded neutral fraction in dense gas, which changes total H I by -0.3, -7 and +3 percent. FIRE-2, STARFORGE, SILCC and TIGRESS do not change. In all files without a star formation rate, gas above 500,000 K is no longer cooled. There is no option for the old behavior ([#3310](https://github.com/tanmay-starslab/halosight/pull/3310)).
- **Results change, ion table interpolation**: ion fractions between the redshifts of the table (0, 0.5, 1, 2 and 3) now follow the ionizing background, and between its densities and temperatures a smooth curve. Most metal columns at z = 0.1 were about 0.03 dex too low. There the median column of a metal ion rises by up to 0.07 dex and single rays by up to 0.11 dex. At z = 0 and 0.5 the medians rise by 0.02 dex or less, and Fe XVII by up to 0.06 dex. Against 4,781 direct CLOUDY runs, 95 percent of the columns at z = 0.1 are now within 0.026 dex, where it was 0.096 dex. Gas thinner than log n_H = -6.75 between z = 0 and 1 is still less certain: 95 percent of the values are within 0.27 dex. Library spectra and other products made earlier keep the old values. There is no option for the old behavior ([#3319](https://github.com/tanmay-starslab/halosight/pull/3319)).
- **Results change, local files**: local files open on their main galaxy, and their maps are centered on it. The center is the one you type, else the one stored in a cutout, else the most massive halo of a group catalog beside the file, else the galaxy with the most stars, else the densest gas. So impact parameters, columns and default maps of the same file differ from 0.9.4. Default maps were wrong for 9 of 14 public test snapshots. The virial radius of a whole box is now that of the halo in view, not half the box: 231 kpc for a SWIFT box and 132 kpc for a RAMSES box. Thinned snapshots keep their full mass in maps. Snapshots above 5 million gas cells are thinned to 1 million by default, and their maps were low by the thinning factor, up to 15 times. Files that can only be thinned in blocks are not rescaled, and the map says so. Full cosmological boxes now wrap when the view is shifted. To get an old center back, type it in the open dialog. There is no option for the rest ([#3289](https://github.com/tanmay-starslab/halosight/pull/3289), [#3306](https://github.com/tanmay-starslab/halosight/pull/3306)).
- **Results change, hydrogen maps**: 2D maps use the hydrogen fraction stored in the data instead of 0.76. Total hydrogen columns of hosted moving-mesh objects fall by 0.5 to 5.5 percent. Maps of particle data also use the kernel of the simulation, so a small pixel agrees with the sightline through it, where they differed by up to 0.34 dex. Totals of the hosted particle objects tested fall by 0.1 to 11 percent. Neutral hydrogen maps move more: from this change alone, totals fall by up to 8 percent on moving meshes, and single pixels of SIMBA objects move by 0.1 to 0.3 dex in the median. 3D cubes, X-ray and SZ maps still use the old radius and 0.76. This does not touch data without a stored fraction, such as TIGRESS and SILCC. Old behavior: `smoothing_preset: halosight` brings back the old smoothing radius; nothing brings back 0.76 ([#3297](https://github.com/tanmay-starslab/halosight/pull/3297)).
- **Results change, fitted columns**: a Voigt fit that cannot measure a column now reports a lower limit, with the reason. The check uses the spectra alone. In 3,436 test fits at R = 20,000 and S/N 30, every fit that is off by more than 1 dex is flagged (599 of 599). With the older checks, 294 of 682 were. The check is strict: more than half of the good fits, those within 0.3 dex of the gas, are flagged too. At R = 5,000 a few bad fits still pass. The fitted value stays in the exports beside the limit. There is no option for the old verdict ([#3297](https://github.com/tanmay-starslab/halosight/pull/3297), [#3313](https://github.com/tanmay-starslab/halosight/pull/3313)).
- **Results change, stricter fit verdicts**: a column is called measured only where the spectra fix it to 0.3 dex. In mock spectra the wrong ones among the measured columns fall from 6.5 to 0.2 percent, and from 39 to 1.2 percent at R = 2,000. Below R = 7,500 most columns become lower limits, also many that are right. Gas hidden in narrow cold lines can still pass as measured: on real sightlines through 22 other objects, 21 of 1,079 measured columns were more than 0.3 dex off. There is no option for the old verdict ([#3313](https://github.com/tanmay-starslab/halosight/pull/3313)).
- **Results change, damped lines**: H I lines with damping wings (log N 19 to 21) are fitted from the wings. In 9,598 of 9,600 mock spectra with R of at least 5,000 and S/N of at least 10 the column is within 0.1 dex. In damped test spectra the Spectra tab was more than 1 dex too low in 42 percent of the fits; now it is in 0.1 percent. There is no option for the old fit ([#3313](https://github.com/tanmay-starslab/halosight/pull/3313)).
- **Results change, small corrections**: spectra, fits and maps no longer depend on the number of processor threads. Sightlines through local TNG files start where you ask. They were 6 to 9 pc off, and columns through TNG50 488530 move by 0.0005 dex in the median and 0.019 dex at most. Hosted TNG files still carry the shift. Line shapes far from the center follow frequency, as in Trident and temet. The flux of damped H I changes by up to 0.0005 at log N = 19 and 0.008 at 21.5, and of metal lines by up to 0.006. There is no option for the old behavior ([#3320](https://github.com/tanmay-starslab/halosight/pull/3320)).
- **Results change, length unit of local files** (correction added on 2026-12-28, the rule was missing here): this is the cause of the 6 to 9 pc in the item above. A length unit in a file that is within 0.02 percent of a parsec, kiloparsec or megaparsec is read as exactly that unit, because files store it rounded. TNG files write 3.085678e21 cm for a kiloparsec, 1.4e-7 too long. Against 0.9.4, sightlines in TNG files move through the gas by 1.4e-7 of the distance between the galaxy and the corner of the box where coordinates start. That is 6 to 9 pc in the TNG50 halos checked. From the size of the box it is at most about 12 pc in TNG50, and it would be 26 pc in TNG100 and 71 pc in TNG300 if their files give the same kiloparsec. A file that writes 3.086e21 cm moves by 1.0e-4 of that distance. This applies where the center is typed or stored in the file, not where it is found from the gas. RAMSES files are read as before ([#3320](https://github.com/tanmay-starslab/halosight/pull/3320)).
- **Results change, labs**: 23 of the 46 toolkits now run the original package by default and show its numbers. This was 18 before, and it needs the managed Python environments. In the default examples the CAMB first peak moves from 230 to 220, the Colossus splashback radius from 1191 to 1029 kpc/h, and the ROCKSTAR virial radius from 141 to 310 kpc, where the old value was wrong. Values that are still built-in are marked. A run that asks for a package it cannot use is now an error. To run the built-in model, send `prefer_upstream: false`. The CAMB / CLASS window opens at its normal height again ([#3292](https://github.com/tanmay-starslab/halosight/pull/3292)).

#### What no longer happens

- **Made-up gas in the app**: Spectra, Analysis, 2D Maps, the 3D view and Compare no longer draw a stand-in while they load or after a failure. They stay empty, say why, and load the real data when the server is back. Compare offers only galaxies with usable real cells, so FIRE-2 m12 galaxies, DREAMS, clusters and ISM volumes are not in its list ([#3301](https://github.com/tanmay-starslab/halosight/pull/3301), [#3303](https://github.com/tanmay-starslab/halosight/pull/3303), [#3304](https://github.com/tanmay-starslab/halosight/pull/3304), [#3308](https://github.com/tanmay-starslab/halosight/pull/3308)).
- **Moved sightlines without gas cells**: in the app a sightline cannot be moved in DREAMS halos, in cosmic web boxes, or outside the hosted cells of a cluster. The app says so. It showed made-up gas there before ([#3304](https://github.com/tanmay-starslab/halosight/pull/3304)).
- **A demo galaxy in place of your file**: after a server restart the app loads your open file again or asks you to open it. The desktop app no longer starts with a demo loaded ([#3301](https://github.com/tanmay-starslab/halosight/pull/3301), [#3308](https://github.com/tanmay-starslab/halosight/pull/3308)).
- **Tabs that follow each other**: each browser tab keeps its own object, sightline, layout and spectra settings. A pop-out follows the window it came from. A notebook or script drives the tab used last, and that tab says so ([#3317](https://github.com/tanmay-starslab/halosight/pull/3317)).
- **Loads that cannot fit in memory**: a file too large to load in full is refused at once, with the number of cells that fits, unless a cell budget thins it ([#3306](https://github.com/tanmay-starslab/halosight/pull/3306)).
- **Demo answers nobody asked for**: the server, its API and the command line return an error that says what is missing and what to do next. Before, they answered with made-up gas, spectra, archive rows or models. Demo data come only when you name them, and files and labels then say demo. Scripts that expect an answer without data get an error code instead, listed in `docs/API.md` ([#3315](https://github.com/tanmay-starslab/halosight/pull/3315)).
- **Files with missing gas fields**: a snapshot without gas density or mass, or without anything that gives the temperature, is refused, and the message names the missing field. Before, the gap was filled with one constant ([#3315](https://github.com/tanmay-starslab/halosight/pull/3315)).
- **Commands without a file**: `cgs raycast`, `radial-stats`, `maps`, `voxelize` and `survey` need `--snapshot`. For demo gas, pass `--snapshot demo-cgm` ([#3315](https://github.com/tanmay-starslab/halosight/pull/3315)).
- **Assumed stars and magnetic fields in labs**: a lab that needs stars, a magnetic field, star formation or hot gas says so when the open file has none. It no longer keeps the figures of an earlier run on screen ([#3315](https://github.com/tanmay-starslab/halosight/pull/3315)).
- **Star formation rates and star ages the file does not record**: a rate worked out from dense, cool gas is now named "Star formation rate estimated from gas density" on maps, in 3D, in replies and in exported files. The nebular spectrum and the metal budget are refused when a file has no star ages; before, every star counted as 5 billion years old ([#3315](https://github.com/tanmay-starslab/halosight/pull/3315)).
- **Star age map and mock image without star ages**: the star age map is refused when the file records no star ages. The mock image and the galaxy colors still work and say "Star ages not recorded, 5 billion years assumed"; the mean ages are left out. A file whose stars have no age column gets no mock image ([#3322](https://github.com/tanmay-starslab/halosight/pull/3322)).
- **Cosmic ray lab**: very low and very high star formation rates are used as given. Before, a rate sent through the API was raised to at least 0.005 Msun/yr, and the gamma-ray part stopped at 1,000 Msun/yr ([#3315](https://github.com/tanmay-starslab/halosight/pull/3315)).
- **Figure composer shows only real panels**: without a 3D view, a spectrum or an analysis plot, the panel says what is missing. Before, it drew a made-up halo, made-up absorption lines with column densities, or a made-up profile. **Check figures made with earlier versions.** The scale bar follows the camera, and the color bar is the one of the 3D view; before, both could be wrong ([#3323](https://github.com/tanmay-starslab/halosight/pull/3323)).
- **Velocity-colored sightline**: the ribbon in 3D uses only velocities of gas cells on the sightline and lies where that gas is. Before, it could come from a formula, or be stretched over the whole sightline. Without gas cells there is no ribbon, and a note says so. A stored sightline has none until you move it ([#3323](https://github.com/tanmay-starslab/halosight/pull/3323)).
- **Velocity Vectors in Render Studio are removed**: they were ten fixed arrows, the same for every galaxy ([#3323](https://github.com/tanmay-starslab/halosight/pull/3323)).
- **R200c only where it is known**: 3D views no longer take half the box as R200c. In 3D, local files show no R200c for now ([#3323](https://github.com/tanmay-starslab/halosight/pull/3323)).
- **Examples are named as examples**: computed or typed-in presets in the mock galaxy, SED, O VI spectrum, merger tree and absorber labs no longer carry the names of real galaxies, surveys or papers ([#3324](https://github.com/tanmay-starslab/halosight/pull/3324)).
- **R200c and R in exports**: exported figure text, paper packages and scripts, and sessions sent from the VO window, no longer give a halo radius that is 1,000 times too large for clusters, or half the box where the object has no halo. The resolving power is the one of the line's band ([#3324](https://github.com/tanmay-starslab/halosight/pull/3324)).

#### Known limits

- **Limit, 3D ion views**: these views, and 2D maps drawn from the 3D cubes, still use an older ion model without the correction for star-forming gas, until the cubes are rebuilt. The Trident library spectra of 173 objects, the default galaxy among them, lack that correction too. Use new sightlines and maps from real cells for numbers ([#3310](https://github.com/tanmay-starslab/halosight/pull/3310)).
- **Limit, downloaded objects**: a hosted AGORA, CROCODILE, GZ28 or uncorrected Auriga file that you download and open as a local file is treated like TNG. Single ions can then differ from the hosted object by up to 6 dex ([#3310](https://github.com/tanmay-starslab/halosight/pull/3310)).
- **Limit, thinned grid files**: local grid files that are thinned on opening, above 5 million cells by default, keep round kernels in maps and can still show dots. The map says Round kernels. Choose Unlimited to avoid it ([#3314](https://github.com/tanmay-starslab/halosight/pull/3314)).
- **Limit, tilted grid maps**: tilted, zoomed maps of grid data can take longer. At 4096 pixels it is up to 2.7 times for column maps, up to 3.6 times for velocity dispersion, and 15 to 19 times when the tilt is below 0.0006 degrees. Most other grid maps are faster ([#3314](https://github.com/tanmay-starslab/halosight/pull/3314)).
- **Limit, 3D view**: the first change of scale can freeze the page for a few seconds ([#3312](https://github.com/tanmay-starslab/halosight/pull/3312)).
- **Limit, testing**: this version was not tried by hand on a real Mac or Windows desktop, or in Safari or Firefox. The automated tests run on macOS and Windows.
- **Limit, installers**: they are not signed, so macOS and Windows warn before the first start.

#### Other changes

- **Speed, 3D view**: the first image of a hosted galaxy appears sooner, by 0.3 to 1.9 s from faster unpacking and by 0.4 to 1.5 s more from earlier downloads. This was measured without a graphics card on 50 and 100 Mbit/s lines. On one test machine the sightline list reopens in 83 ms instead of 577 ms, and the Labs Hub in 266 ms instead of 389 ms ([#3309](https://github.com/tanmay-starslab/halosight/pull/3309), [#3312](https://github.com/tanmay-starslab/halosight/pull/3312)).
- **Speed, saving maps**: saving the large map on screen no longer renders it again. A 2048 pixel FITS file takes 0.3 to 0.4 s instead of 1.8 to 3.4 s. The files are the same ([#3311](https://github.com/tanmay-starslab/halosight/pull/3311)).
- **Speed, surveys**: `cgs survey run` without fits is 7 to 25 times faster, with the same results. 1,000 sightlines took 9 s instead of 218 s on 4 workers ([#3300](https://github.com/tanmay-starslab/halosight/pull/3300)).
- **Speed, Voigt fits**: against 0.9.4, automatic fits take 0.7 to 1.7 times as long at 601 pixels, 0.4 to 1.0 times at 1024, and about a seventh at 4096. This was measured before the stricter fit verdicts, which add about 6 percent on average, and more for damped lines ([#3305](https://github.com/tanmay-starslab/halosight/pull/3305), [#3313](https://github.com/tanmay-starslab/halosight/pull/3313)).
- **Links, reloads and sessions** keep the sightline, R, S/N and observed redshift. Choosing an earlier local file loads it again ([#3301](https://github.com/tanmay-starslab/halosight/pull/3301)).
- **Spectra**: Refit Voigt gives limits and warnings beside the true gas column and can be undone. Ray sliders move the stored sightline itself, and moving back restores it. The publication figure, CSV and scripts use the sightline on screen ([#3304](https://github.com/tanmay-starslab/halosight/pull/3304)).
- **Render Studio and Explorer**: Render Studio says before a render when no video can be made, and downloads the frames as one ZIP. Each Explorer beam follows another real sightline ([#3308](https://github.com/tanmay-starslab/halosight/pull/3308)).
- `POST /api/compare/multisim` returns an error where it made up a galaxy, and `POST /api/movie/finish` no longer returns the server folder ([#3308](https://github.com/tanmay-starslab/halosight/pull/3308)).
- Exported methods text and citations read "Singh et al., in prep."; the JOSS draft is withdrawn ([#3316](https://github.com/tanmay-starslab/halosight/pull/3316)).

- Nearest bin maps with a depth select cells by their center, as temet does. The total mass of one test map was 0.9 percent too high before ([#3291](https://github.com/tanmay-starslab/halosight/pull/3291)).
- CSV and survey tables have new columns for the sightline estimator, the turbulent broadening, the fit verdict and the star-forming gas rule, so read columns by name. A `cgs survey run` folder from an older version cannot be continued; use a new `--out` ([#3293](https://github.com/tanmay-starslab/halosight/pull/3293), [#3294](https://github.com/tanmay-starslab/halosight/pull/3294), [#3297](https://github.com/tanmay-starslab/halosight/pull/3297), [#3310](https://github.com/tanmay-starslab/halosight/pull/3310)).
- **3D panel**: five tabs, five rail buttons and one control style in the accent color of the app ([#3280](https://github.com/tanmay-starslab/halosight/pull/3280), [#3284](https://github.com/tanmay-starslab/halosight/pull/3284)).
- **Render Studio** no longer repeats the settings of the 3D panel, and its sliders no longer reset the star mix, brightness or density window there ([#3283](https://github.com/tanmay-starslab/halosight/pull/3283)).
- **Settings**: nine categories, a filter for changed settings and a reset button on each changed row. Saved settings carry over. The 3D quality tier now sets the grid of local snapshots ([#3279](https://github.com/tanmay-starslab/halosight/pull/3279)).
- **WebGPU**: the overlay is no longer offered on software adapters, and a disabled button says what to do. Copy Diagnostics reports the WebGPU state ([#3276](https://github.com/tanmay-starslab/halosight/pull/3276)).
- **Updates**: the update window shows formatted release notes and starts on the main action, and the app says once that it was updated ([#3277](https://github.com/tanmay-starslab/halosight/pull/3277)).
- Release notes come from the highlights in this file, and a release publishes itself when its checks pass ([#3278](https://github.com/tanmay-starslab/halosight/pull/3278)).
- **Labs Hub and Studio**: one compact list that says which labs run the original code, and no repeated launch buttons ([#2992](https://github.com/tanmay-starslab/halosight/pull/2992), [#2998](https://github.com/tanmay-starslab/halosight/pull/2998)).
- The 3D view explains what to do when WebGL2 or data are missing, and File, Studio and Labs names are clearer ([#2978](https://github.com/tanmay-starslab/halosight/pull/2978)).
- The 3D viewer uses one tooltip style and sentence-case labels, and keeps local mode in the address ([#3274](https://github.com/tanmay-starslab/halosight/pull/3274)).
- Managed Python environments need Python 3.10 or newer, and an install checks this first ([#2966](https://github.com/tanmay-starslab/halosight/pull/2966)).
- The README shows the app first and lists its limits ([#3275](https://github.com/tanmay-starslab/halosight/pull/3275)).
- Documentation of datasets, licenses and toolkit engines matches what is shipped ([#2965](https://github.com/tanmay-starslab/halosight/pull/2965), [#2971](https://github.com/tanmay-starslab/halosight/pull/2971), [#2982](https://github.com/tanmay-starslab/halosight/pull/2982), [#2989](https://github.com/tanmay-starslab/halosight/pull/2989), [#3004](https://github.com/tanmay-starslab/halosight/pull/3004), [#3022](https://github.com/tanmay-starslab/halosight/pull/3022), [#3039](https://github.com/tanmay-starslab/halosight/pull/3039)).

### Fixed

- **2D Maps** never shows one object's map under another name. The map stays visible at 110 and 125 percent browser zoom, regions keep their size in kpc, and saved FITS and PNG files state the object, field and settings ([#3303](https://github.com/tanmay-starslab/halosight/pull/3303)).
- **3D view**: the picture always matches the name above it, a lost connection is reported and recovers, the browser's Back button no longer changes the picture, and data warnings can be read in full ([#3308](https://github.com/tanmay-starslab/halosight/pull/3308)).
- Two open tabs no longer flip between galaxies, the guided tour moves the camera, and a link to a missing object says so ([#3301](https://github.com/tanmay-starslab/halosight/pull/3301)).
- **Search and labs**: the best match comes first in the Labs Hub and the command palette. Labs fit a 1024 pixel laptop and refuse impossible numbers in plain words. After a failed run the old result is dimmed and cannot be saved under the new settings ([#3302](https://github.com/tanmay-starslab/halosight/pull/3302)).
- The documentation opens with first steps and a word list ([#3302](https://github.com/tanmay-starslab/halosight/pull/3302)).
- The Trident lab no longer reports zero absorption for Mg II 2796, Si III 1206 and Si IV 1394 ([#3299](https://github.com/tanmay-starslab/halosight/pull/3299)).
- 3D ion views, and maps drawn from them, name the ion model of their cube (Trident HM2012) and say that it is an older one. Before, the label said c17.03 / FG11. No value changes ([#3318](https://github.com/tanmay-starslab/halosight/pull/3318)).
- Copy Shareable Deep-Link URL keeps the sightline, R, S/N and redshift, and a missing file is reported in plain words ([#3315](https://github.com/tanmay-starslab/halosight/pull/3315)).
- Fitted b of isolated, unsaturated lines narrower than about three pixels is no longer too high. Equivalent widths of very narrow lines are right on wide grids, and fits warn when the data do not constrain b ([#3294](https://github.com/tanmay-starslab/halosight/pull/3294)).
- Ca II H and K use one oscillator strength everywhere, 0.322 and 0.650 ([#3295](https://github.com/tanmay-starslab/halosight/pull/3295)).
- Hosted maps no longer fail with error 502 or download a bundle again after 30 idle minutes or a restart ([#3288](https://github.com/tanmay-starslab/halosight/pull/3288)).
- Hosted map downloads stop only when no data arrives, so slow connections finish, and size errors give the exact budget ([#2964](https://github.com/tanmay-starslab/halosight/pull/2964)).
- `cgs raycast -s` and `cgs maps -s` open HDF5 files from any directory ([#3289](https://github.com/tanmay-starslab/halosight/pull/3289)).
- Hosted maps record capped cells, and fast maximum and minimum maps cover wide cells ([#2967](https://github.com/tanmay-starslab/halosight/pull/2967)).
- Hosted sightlines find their files when no address is given, and accept a cache folder that is a symbolic link ([#2970](https://github.com/tanmay-starslab/halosight/pull/2970), [#2981](https://github.com/tanmay-starslab/halosight/pull/2981)).
- Boxes smaller than 1 kpc keep their real size, and sightlines resolve cells smaller than 1 pc ([#2974](https://github.com/tanmay-starslab/halosight/pull/2974), [#3030](https://github.com/tanmay-starslab/halosight/pull/3030)).
- Hosted objects say that star and dark matter maps are not available, and the 2D Maps tab hides its empty status area ([#2963](https://github.com/tanmay-starslab/halosight/pull/2963), [#2991](https://github.com/tanmay-starslab/halosight/pull/2991), [#2996](https://github.com/tanmay-starslab/halosight/pull/2996)).
- Labs say which engine ran and why another was not used, and close cleanly ([#2999](https://github.com/tanmay-starslab/halosight/pull/2999), [#3021](https://github.com/tanmay-starslab/halosight/pull/3021), [#3028](https://github.com/tanmay-starslab/halosight/pull/3028), [#3029](https://github.com/tanmay-starslab/halosight/pull/3029), [#3045](https://github.com/tanmay-starslab/halosight/pull/3045)).
- Toolkits no longer time out while a slow machine is still starting Python ([#3296](https://github.com/tanmay-starslab/halosight/pull/3296)).
- Hosted map validation follows the current map rules, and survey covering fractions are written with 6 decimals ([#3287](https://github.com/tanmay-starslab/halosight/pull/3287)).
- **Dialogs**: bad input, keyboard focus and closing during a request are handled in the lab, object and settings dialogs ([#3044](https://github.com/tanmay-starslab/halosight/pull/3044), [#3047](https://github.com/tanmay-starslab/halosight/pull/3047), [#3075](https://github.com/tanmay-starslab/halosight/pull/3075), [#3076](https://github.com/tanmay-starslab/halosight/pull/3076), [#3085](https://github.com/tanmay-starslab/halosight/pull/3085), [#3087](https://github.com/tanmay-starslab/halosight/pull/3087), [#3090](https://github.com/tanmay-starslab/halosight/pull/3090), [#3091](https://github.com/tanmay-starslab/halosight/pull/3091), [#3116](https://github.com/tanmay-starslab/halosight/pull/3116), [#3125](https://github.com/tanmay-starslab/halosight/pull/3125), [#3216](https://github.com/tanmay-starslab/halosight/pull/3216), [#3222](https://github.com/tanmay-starslab/halosight/pull/3222), [#3224](https://github.com/tanmay-starslab/halosight/pull/3224), [#3226](https://github.com/tanmay-starslab/halosight/pull/3226), [#3228](https://github.com/tanmay-starslab/halosight/pull/3228), [#3232](https://github.com/tanmay-starslab/halosight/pull/3232), [#3234](https://github.com/tanmay-starslab/halosight/pull/3234), [#3235](https://github.com/tanmay-starslab/halosight/pull/3235), [#3236](https://github.com/tanmay-starslab/halosight/pull/3236), [#3237](https://github.com/tanmay-starslab/halosight/pull/3237), [#3238](https://github.com/tanmay-starslab/halosight/pull/3238), [#3239](https://github.com/tanmay-starslab/halosight/pull/3239), [#3240](https://github.com/tanmay-starslab/halosight/pull/3240), [#3241](https://github.com/tanmay-starslab/halosight/pull/3241), [#3243](https://github.com/tanmay-starslab/halosight/pull/3243), [#3245](https://github.com/tanmay-starslab/halosight/pull/3245), [#3246](https://github.com/tanmay-starslab/halosight/pull/3246), [#3247](https://github.com/tanmay-starslab/halosight/pull/3247), [#3248](https://github.com/tanmay-starslab/halosight/pull/3248), [#3249](https://github.com/tanmay-starslab/halosight/pull/3249), [#3250](https://github.com/tanmay-starslab/halosight/pull/3250), [#3252](https://github.com/tanmay-starslab/halosight/pull/3252), [#3254](https://github.com/tanmay-starslab/halosight/pull/3254), [#3256](https://github.com/tanmay-starslab/halosight/pull/3256), [#3257](https://github.com/tanmay-starslab/halosight/pull/3257), [#3258](https://github.com/tanmay-starslab/halosight/pull/3258), [#3259](https://github.com/tanmay-starslab/halosight/pull/3259), [#3260](https://github.com/tanmay-starslab/halosight/pull/3260), [#3261](https://github.com/tanmay-starslab/halosight/pull/3261), [#3262](https://github.com/tanmay-starslab/halosight/pull/3262), [#3263](https://github.com/tanmay-starslab/halosight/pull/3263), [#3264](https://github.com/tanmay-starslab/halosight/pull/3264), [#3265](https://github.com/tanmay-starslab/halosight/pull/3265), [#3266](https://github.com/tanmay-starslab/halosight/pull/3266), [#3267](https://github.com/tanmay-starslab/halosight/pull/3267), [#3268](https://github.com/tanmay-starslab/halosight/pull/3268)).
- **App**: menus, drawers, floating windows, saved sessions and the drawing code recover from bad input and clean up when closed ([#3040](https://github.com/tanmay-starslab/halosight/pull/3040), [#3049](https://github.com/tanmay-starslab/halosight/pull/3049), [#3053](https://github.com/tanmay-starslab/halosight/pull/3053), [#3055](https://github.com/tanmay-starslab/halosight/pull/3055), [#3056](https://github.com/tanmay-starslab/halosight/pull/3056), [#3058](https://github.com/tanmay-starslab/halosight/pull/3058), [#3060](https://github.com/tanmay-starslab/halosight/pull/3060), [#3064](https://github.com/tanmay-starslab/halosight/pull/3064), [#3065](https://github.com/tanmay-starslab/halosight/pull/3065), [#3066](https://github.com/tanmay-starslab/halosight/pull/3066), [#3067](https://github.com/tanmay-starslab/halosight/pull/3067), [#3074](https://github.com/tanmay-starslab/halosight/pull/3074), [#3078](https://github.com/tanmay-starslab/halosight/pull/3078), [#3079](https://github.com/tanmay-starslab/halosight/pull/3079), [#3080](https://github.com/tanmay-starslab/halosight/pull/3080), [#3084](https://github.com/tanmay-starslab/halosight/pull/3084), [#3089](https://github.com/tanmay-starslab/halosight/pull/3089), [#3094](https://github.com/tanmay-starslab/halosight/pull/3094), [#3095](https://github.com/tanmay-starslab/halosight/pull/3095), [#3099](https://github.com/tanmay-starslab/halosight/pull/3099), [#3100](https://github.com/tanmay-starslab/halosight/pull/3100), [#3102](https://github.com/tanmay-starslab/halosight/pull/3102), [#3103](https://github.com/tanmay-starslab/halosight/pull/3103), [#3104](https://github.com/tanmay-starslab/halosight/pull/3104), [#3108](https://github.com/tanmay-starslab/halosight/pull/3108), [#3112](https://github.com/tanmay-starslab/halosight/pull/3112), [#3113](https://github.com/tanmay-starslab/halosight/pull/3113), [#3114](https://github.com/tanmay-starslab/halosight/pull/3114), [#3115](https://github.com/tanmay-starslab/halosight/pull/3115), [#3118](https://github.com/tanmay-starslab/halosight/pull/3118), [#3119](https://github.com/tanmay-starslab/halosight/pull/3119), [#3120](https://github.com/tanmay-starslab/halosight/pull/3120), [#3123](https://github.com/tanmay-starslab/halosight/pull/3123), [#3126](https://github.com/tanmay-starslab/halosight/pull/3126), [#3127](https://github.com/tanmay-starslab/halosight/pull/3127), [#3129](https://github.com/tanmay-starslab/halosight/pull/3129), [#3131](https://github.com/tanmay-starslab/halosight/pull/3131), [#3133](https://github.com/tanmay-starslab/halosight/pull/3133), [#3134](https://github.com/tanmay-starslab/halosight/pull/3134), [#3135](https://github.com/tanmay-starslab/halosight/pull/3135), [#3136](https://github.com/tanmay-starslab/halosight/pull/3136), [#3138](https://github.com/tanmay-starslab/halosight/pull/3138), [#3140](https://github.com/tanmay-starslab/halosight/pull/3140), [#3141](https://github.com/tanmay-starslab/halosight/pull/3141), [#3144](https://github.com/tanmay-starslab/halosight/pull/3144), [#3145](https://github.com/tanmay-starslab/halosight/pull/3145), [#3146](https://github.com/tanmay-starslab/halosight/pull/3146), [#3147](https://github.com/tanmay-starslab/halosight/pull/3147), [#3148](https://github.com/tanmay-starslab/halosight/pull/3148), [#3151](https://github.com/tanmay-starslab/halosight/pull/3151), [#3152](https://github.com/tanmay-starslab/halosight/pull/3152), [#3153](https://github.com/tanmay-starslab/halosight/pull/3153), [#3154](https://github.com/tanmay-starslab/halosight/pull/3154), [#3155](https://github.com/tanmay-starslab/halosight/pull/3155), [#3157](https://github.com/tanmay-starslab/halosight/pull/3157), [#3159](https://github.com/tanmay-starslab/halosight/pull/3159), [#3160](https://github.com/tanmay-starslab/halosight/pull/3160), [#3162](https://github.com/tanmay-starslab/halosight/pull/3162), [#3166](https://github.com/tanmay-starslab/halosight/pull/3166), [#3169](https://github.com/tanmay-starslab/halosight/pull/3169), [#3171](https://github.com/tanmay-starslab/halosight/pull/3171), [#3173](https://github.com/tanmay-starslab/halosight/pull/3173), [#3179](https://github.com/tanmay-starslab/halosight/pull/3179), [#3180](https://github.com/tanmay-starslab/halosight/pull/3180), [#3203](https://github.com/tanmay-starslab/halosight/pull/3203), [#3214](https://github.com/tanmay-starslab/halosight/pull/3214)).
- **3D and Explorer views**: rendering, color, fitting and data loading handle empty, broken and extreme input ([#3062](https://github.com/tanmay-starslab/halosight/pull/3062), [#3110](https://github.com/tanmay-starslab/halosight/pull/3110), [#3170](https://github.com/tanmay-starslab/halosight/pull/3170), [#3176](https://github.com/tanmay-starslab/halosight/pull/3176), [#3182](https://github.com/tanmay-starslab/halosight/pull/3182), [#3183](https://github.com/tanmay-starslab/halosight/pull/3183), [#3202](https://github.com/tanmay-starslab/halosight/pull/3202), [#3205](https://github.com/tanmay-starslab/halosight/pull/3205), [#3207](https://github.com/tanmay-starslab/halosight/pull/3207), [#3208](https://github.com/tanmay-starslab/halosight/pull/3208), [#3211](https://github.com/tanmay-starslab/halosight/pull/3211), [#3217](https://github.com/tanmay-starslab/halosight/pull/3217), [#3218](https://github.com/tanmay-starslab/halosight/pull/3218), [#3223](https://github.com/tanmay-starslab/halosight/pull/3223), [#3227](https://github.com/tanmay-starslab/halosight/pull/3227)).
- **Server**: requests, file paths, sign-in, downloads and remote jobs are checked more strictly, and error replies do not repeat long input ([#3041](https://github.com/tanmay-starslab/halosight/pull/3041), [#3042](https://github.com/tanmay-starslab/halosight/pull/3042), [#3048](https://github.com/tanmay-starslab/halosight/pull/3048), [#3050](https://github.com/tanmay-starslab/halosight/pull/3050), [#3051](https://github.com/tanmay-starslab/halosight/pull/3051), [#3054](https://github.com/tanmay-starslab/halosight/pull/3054), [#3057](https://github.com/tanmay-starslab/halosight/pull/3057), [#3068](https://github.com/tanmay-starslab/halosight/pull/3068), [#3082](https://github.com/tanmay-starslab/halosight/pull/3082), [#3097](https://github.com/tanmay-starslab/halosight/pull/3097), [#3111](https://github.com/tanmay-starslab/halosight/pull/3111), [#3137](https://github.com/tanmay-starslab/halosight/pull/3137), [#3150](https://github.com/tanmay-starslab/halosight/pull/3150), [#3165](https://github.com/tanmay-starslab/halosight/pull/3165), [#3181](https://github.com/tanmay-starslab/halosight/pull/3181), [#3229](https://github.com/tanmay-starslab/halosight/pull/3229), [#3233](https://github.com/tanmay-starslab/halosight/pull/3233), [#3244](https://github.com/tanmay-starslab/halosight/pull/3244), [#3253](https://github.com/tanmay-starslab/halosight/pull/3253)).
- **Engine**: file readers, sightlines, maps, fits and statistics handle empty, non-finite and extreme values ([#3043](https://github.com/tanmay-starslab/halosight/pull/3043), [#3061](https://github.com/tanmay-starslab/halosight/pull/3061), [#3063](https://github.com/tanmay-starslab/halosight/pull/3063), [#3070](https://github.com/tanmay-starslab/halosight/pull/3070), [#3072](https://github.com/tanmay-starslab/halosight/pull/3072), [#3081](https://github.com/tanmay-starslab/halosight/pull/3081), [#3088](https://github.com/tanmay-starslab/halosight/pull/3088), [#3093](https://github.com/tanmay-starslab/halosight/pull/3093), [#3105](https://github.com/tanmay-starslab/halosight/pull/3105), [#3106](https://github.com/tanmay-starslab/halosight/pull/3106), [#3121](https://github.com/tanmay-starslab/halosight/pull/3121), [#3124](https://github.com/tanmay-starslab/halosight/pull/3124), [#3139](https://github.com/tanmay-starslab/halosight/pull/3139), [#3142](https://github.com/tanmay-starslab/halosight/pull/3142), [#3156](https://github.com/tanmay-starslab/halosight/pull/3156), [#3158](https://github.com/tanmay-starslab/halosight/pull/3158), [#3172](https://github.com/tanmay-starslab/halosight/pull/3172), [#3175](https://github.com/tanmay-starslab/halosight/pull/3175), [#3204](https://github.com/tanmay-starslab/halosight/pull/3204), [#3206](https://github.com/tanmay-starslab/halosight/pull/3206), [#3213](https://github.com/tanmay-starslab/halosight/pull/3213), [#3219](https://github.com/tanmay-starslab/halosight/pull/3219), [#3230](https://github.com/tanmay-starslab/halosight/pull/3230), [#3242](https://github.com/tanmay-starslab/halosight/pull/3242)).
- **Scripts and toolkit workers**: bad input and failed steps give a clear error instead of a crash ([#3069](https://github.com/tanmay-starslab/halosight/pull/3069), [#3077](https://github.com/tanmay-starslab/halosight/pull/3077), [#3086](https://github.com/tanmay-starslab/halosight/pull/3086), [#3177](https://github.com/tanmay-starslab/halosight/pull/3177), [#3184](https://github.com/tanmay-starslab/halosight/pull/3184), [#3210](https://github.com/tanmay-starslab/halosight/pull/3210), [#3212](https://github.com/tanmay-starslab/halosight/pull/3212), [#3215](https://github.com/tanmay-starslab/halosight/pull/3215), [#3220](https://github.com/tanmay-starslab/halosight/pull/3220), [#3225](https://github.com/tanmay-starslab/halosight/pull/3225)).
- **Tests**: more offline checks of the server, labs, scripts, page styles and catalogs, and one security notice with no fix yet is ignored ([#2975](https://github.com/tanmay-starslab/halosight/pull/2975), [#2983](https://github.com/tanmay-starslab/halosight/pull/2983), [#2987](https://github.com/tanmay-starslab/halosight/pull/2987), [#3025](https://github.com/tanmay-starslab/halosight/pull/3025), [#3031](https://github.com/tanmay-starslab/halosight/pull/3031), [#3046](https://github.com/tanmay-starslab/halosight/pull/3046), [#3059](https://github.com/tanmay-starslab/halosight/pull/3059), [#3071](https://github.com/tanmay-starslab/halosight/pull/3071), [#3083](https://github.com/tanmay-starslab/halosight/pull/3083), [#3092](https://github.com/tanmay-starslab/halosight/pull/3092), [#3098](https://github.com/tanmay-starslab/halosight/pull/3098), [#3101](https://github.com/tanmay-starslab/halosight/pull/3101), [#3107](https://github.com/tanmay-starslab/halosight/pull/3107), [#3109](https://github.com/tanmay-starslab/halosight/pull/3109), [#3117](https://github.com/tanmay-starslab/halosight/pull/3117), [#3122](https://github.com/tanmay-starslab/halosight/pull/3122), [#3130](https://github.com/tanmay-starslab/halosight/pull/3130), [#3132](https://github.com/tanmay-starslab/halosight/pull/3132), [#3143](https://github.com/tanmay-starslab/halosight/pull/3143), [#3149](https://github.com/tanmay-starslab/halosight/pull/3149), [#3161](https://github.com/tanmay-starslab/halosight/pull/3161), [#3163](https://github.com/tanmay-starslab/halosight/pull/3163), [#3167](https://github.com/tanmay-starslab/halosight/pull/3167), [#3168](https://github.com/tanmay-starslab/halosight/pull/3168), [#3174](https://github.com/tanmay-starslab/halosight/pull/3174), [#3251](https://github.com/tanmay-starslab/halosight/pull/3251)).

## [0.9.4] - 2026-12-17

### Added

- 2D Maps from the real hosted gas cells (server side, #2925): up to 4096 pixels, provenance and cell-size notes in every answer, and exact deposition that is fast and bounded by a time budget (`CGS_MAP_EXACT_BUDGET`, default 30 s) instead of a fixed pixel-cell refusal.
- Bricked 2D maps for objects over 512 MiB (FIRE-2, Auriga) and ICM/IGM with a `cgs-bricked/1` pack, read from the real cells when a pack exists.
- 2D Maps: star particle maps (stellar mass, age, metallicity, luminosity). Gas weights are refused for stars.
- `cgs survey run spec.toml`: batch sightline surveys from one spec file, with resume, `--workers`, `--shard I/N`, `--slurm`, CSV and Parquet tables, spectra, a covering-fraction table, a methods paragraph and a provenance manifest. Python SDK `run_survey`; see `docs/BATCH_SURVEY.md`.
- The desktop window opens maximised on first launch and remembers its size and position; pop-out windows are sized from the monitor.
- Left rail Recent, Activity and Session sections.
- Labs Hub is one compact list in a near full window with plain-word status (Real upstream, Preview, Needs setup).
- Every lab result shows one provenance line saying whether real upstream code or the built-in preview ran.
- Dataset registry and conformance gate for every hosted dataset (`data/dataset_registry.json`, `scripts/dataset_conformance.py`), with a nightly live check.
- Weekly real-data Atlas parity check on 12 hosted galaxies (`atlas-parity-live.yml`, not required).
- Upstream data licence terms (`USEOFDATA.md`) and dataset cards.

### Changed

- 18 of 46 labs (17 labs plus pPXF) run real upstream code by default. With the managed environments installed, 25 of 46 ran upstream when measured. The docs state the measured numbers (`docs/TOOLKIT_ENGINE_STATUS.md`).
- Macs with an Apple GPU get the 3D quality tier by device class.
- Menus use plain names.
- Plain menu and palette names: File menu entries for the importer, VOTable and SAMP, and project bundle; one Documentation entry in Help (the duplicate guide entries are removed); the Spectra absorber strip reads Absorbers instead of SPICE with a tooltip; Settings accent text no longer cites WCAG. The Help catalog page shows a star icon instead of a text glyph. Four studio.css source-grep tests now check computed styles in happy-dom, and `ui/scripts/qa_contrast_targets.mjs` measures 4.5:1 text contrast and 24 px targets in a headless browser (refs #2940, #2941, #2876).
- Browse in the left rail draws only the rows near the scroll view (windowed list): opening it takes about 40 ms instead of about 590 ms in headless Chrome with 507 objects; keyboard, search, counts and roles are unchanged.
- First run shows a small Get started card over the 3D View (Open a galaxy, Load a file, Try an example), remembered once dismissed and never shown when Recent already has objects. The 2D Maps empty state offers Try an example.
- The desktop window opens maximised on first launch, then restores its last size and position (written to `window-state.json` in the app config folder); a saved rectangle that is off every monitor falls back to maximised.
- Pop-out windows (labs, workspaces, docs) open at 70% x 80% of the monitor work area, at least 1100x760 and never larger than the work area, centred over the opener, wider for spectra labs. A resized pop-out is remembered per lab. One policy for the browser and the desktop shell (`ui/src/lib/popoutWindow.ts`, `src-tauri/src/window_state.rs`).
- Updates: one pill at the right end of the header replaces the corner card and the Software Update dialog. Hidden while up to date; Update available (Download, Skip this version) on builds that cannot install themselves; on signed builds the update downloads in the background (Downloading 42%) and the pill turns blue as Restart to update, with Later. Help, Check for Updates opens the same popover and ignores Skip. New shell command `desktop_update_download` stages the verified package in memory; `desktop_update_install` installs it and restarts.
- 2D `exact` deposition is fast and bounded. Pixel mass fractions come from a tabulated cumulative projected kernel (a four-corner difference per pixel, validated against direct integration to 1e-6 relative), about 100 times faster than the adaptive quadrature, and the fixed 40 million pixel-cell refusal is replaced by a time budget from a once-per-process cost calibration (`CGS_MAP_EXACT_BUDGET` seconds, default 30). Same error text when exceeded. On the 2.03 M cell 488530 bundle a 2048 by 2048 exact map takes 4.8 s on 32 threads. Mass is conserved for every cell inside the view.
- Toolkit Run tries the real upstream package by default for the 17 labs measured to run it; every run answer carries `engine_provenance` and every lab modal shows one line, `Ran PyNeb 1.1.32, upstream code, 2.6 s` or `Preview: built-in approximation, not the upstream package. Reason: ...`, with an install button when the env is missing (`prefer_upstream` still accepted). The `detected` badge text is now `installed`.
- Labs Hub is one compact list in a near full window: one 36 px row per lab, plain-word status (Real upstream, Preview, Needs setup) instead of pills, arrow keys walk the rows.
- `docs/TOOLKIT_ENGINE_STATUS.md` is generated by `scripts/gen_toolkit_matrix.py` from the server's engine route and measured runs, with default and requested engines side by side, and a test fails when it differs from the committed file. `docs/API.md` and the upstream matrix say that 35 is a count of upstream code paths, not of toolkits that ran upstream.

### Fixed

- Fast 2D maps no longer cut cells off at 24 pixels (#2928); block-averaging a 4096 px map to 512 px now changes it by a median 0.0006 dex (was 0.155).
- 3D stars and dust match the CGM Atlas again: star LOD cross-fade, dust gating, and a lossless retry when a star cube fails its checksum.
- 2D Maps star maps keep the chosen weight and offer no PV slit or velocity arrows.
- Real upstream paths for Colossus, Halotools, PyIGM, Prospector and emcee/dynesty.
- Lab status can no longer disagree with Run.
- Numbers sent to any lab are validated by name; out-of-range values return 400 instead of 200.
- UI audit at 1024 px (contrast, hover names, pointer targets, rail width).
- README citation and a flaky terminal test.
- 2D Maps: hosted objects are no longer locked to the 256 cube. The cube map still appears at once, labelled `Preview from 256 cube, voxel X kpc`; when the server advertises `capabilities.hosted_cells` the real gas cells are then rendered at any pixel size up to the advertised cap (4096), with stage progress (downloading, parsing, drawing), Cancel, Start for downloads over 100 MB, Retry and Use Fast buttons for the errors that allow them, and one line under the map from the server's provenance: cell size and pixel size, with an amber note when pixels are finer than the cells. Every option and the export now go through the server for hosted objects. Older servers and the static site keep today's behaviour. Tests run against a mock of the contract (`ui/src/test/mockHostedCells.ts`).
- `scripts/e2e_atlas_parity_live.py` and the weekly, non-required workflow `atlas-parity-live.yml`: 12 real hosted galaxies (TNG50 default and sets 0 to 3, Auriga, FIRE-2, SIMBA, Illustris, TNG100, TNG300, CAMELS) rendered in the CGM Atlas (HEAD) and in HaloSight with the same camera and software GL; fails on a mean abs difference over 2, a star cube without a hosted gzip copy, or an INEXACT decode, uploads montages and keeps one tracking issue (#2918).
- 2D Maps from bricked real cells: objects over 512 MiB (FIRE-2, Auriga) and ICM/IGM with a `cgs-bricked/1` pack are drawn from the real cells by range-reading only the bricks the view can touch, with the same pixels as the full snapshot. New packs carry a per-brick kernel bound and the full-snapshot bulk velocity; packs written before need `brick_pack` again. Provenance reports bricks, bytes and range requests.
- Left panel: Recent, Activity and Session sections under Quick Shortcuts replace the empty space at the bottom. Open sections share the leftover height and scroll inside, a collapsed one is a thin header, and the open state is remembered. Recent lists the last 10 objects and reopens one on click; Activity shows downloads and tasks from the background activity state with progress, and Cancel for tasks; Session shows the object, its source, the 3D tier and whether the server answers.
- `cgs survey run`: `manifest.json` records the SHA-256 and size of each cached gas bundle (`data.bundles`; null with a reason when the server holds it), and `--dry-run` counts planned, done and remaining rays without writing. Tests: SIGKILL-and-resume gives byte-identical outputs; remote runs say why the hash is null.
- Dataset registry and conformance gate for every hosted dataset at every scale: `data/dataset_registry.json` (one record per catalog suite, each capability `yes`, `no: reason` or `n/a: reason`), `scripts/dataset_conformance.py` (real viewer manifest validator, star gzip decode against `raw_sha256`, dust alpha, bundle and brick presence, raycast and maps smoke with a server), a fast offline CI job (`dataset-conformance`, in the required gate) and a nightly non-required live check that keeps one tracking issue. `docs/ADDING_A_DATASET.md` is the onboarding checklist; the upload scripts refuse to send a manifest, bundle or pack that has not passed (`--skip-conformance` warns loudly); `scripts/upload_viz_object.py` uploads files first and the manifest last and saves the old manifest for rollback.
- 2D Maps: Stars in the particle menu. Stellar mass, age, metallicity and luminosity maps from the snapshot's star particles, with the same kernels, projections, exports and jobs as gas. Dark matter stays off, with the reason, because no loader keeps PartType1.
- `cgs survey run spec.toml`: batch sightline surveys from one spec file (objects or suites, impact-parameter and azimuth rules or a seeded random draw, ions, instrument R and S/N, ionization model, velocity window). Casts on hosted real-cell bundles, fits Voigt components per ray and ion, optional per-cell attribution, and writes CSV and Parquet tables, NPZ spectra, a covering-fraction table (CSV and LaTeX), a methods paragraph with citations, a quick-look figure and a provenance manifest.
- Every ray is marked real cells or stand-in from the server's reply; stand-in rays are refused unless `--allow-standin` and are never pooled with real-cell rays.
- Resume after interruption, `--workers`, `--shard I/N`, and `--slurm` to write an sbatch array script (not submitted).
- Python SDK: `run_survey`, `survey_spec_to_toml`, `read_survey_table`.
- `docs/BATCH_SURVEY.md` and `examples/survey_cgm_hosted.toml`.
- Fast 2D maps no longer cut cells off at 24 pixels (issue 2928). A cell wider than 48 pixels is deposited on a coarse grid and upsampled bilinearly, so mass and shape are kept at any pixel count: 20 kpc at 4096 px on TNG50-1 488530 had 5.0 percent empty pixels, now none; block-averaging 4096 px to 512 px changes the map by a median 0.0006 dex (was 0.155); against `exact_cubic` the median difference is 0.0001 dex (was 0.166). Cost is 1.2x to 1.7x of the old Fast. `FieldMap` reports `coarse_cells` and `support_capped_cells` (extremum and sigma maps keep the cap and count the cells it cuts).
- 2D Maps star maps: a gas field as weight is refused (it read the star's age as a temperature), the chosen weight is kept when the field switches the method, and a star map offers no PV slit or velocity arrows because those cut the gas.
- 3D stars and dust match the CGM Atlas again: the star LOD cross-fade keeps at least 88.5% of the finer level, dustT is the plain transmitted ratio (no faint-light gate), and settled frames are no longer capped by the desktop quality directive (low-power tier excepted).
- A star cube whose WebP decode fails the sha256 check is retried on the main thread (WebGL there) before the inexact bytes are used; when they are used the HUD now shows `INEXACT decode: ...` and the console logs an error.
- Guard: `scripts/e2e_atlas_parity.py` (pixel parity with the Atlas shader on synthetic cubes, software GL, in the ui-e2e job) and `starDustAtlasParity.test.ts`. `scripts/make_star_gz.py` writes the missing `.rgba.gz` star copies from the lossless WebPs (not uploaded).
- UI audit of v0.9.3: the Command Palette hint text meets 4.5:1 contrast, Labs Hub card titles show their full name on hover, Spectra absorber chips have a 24 px pointer target, the rail fits its selects and Customize at 1024 px (264 px wide up to 1180 px), accent theme names are no longer cut off in Settings, and the Help menu says "Search Documentation".
- Labs on real upstream code with the request the modal sends: Colossus (Rsp/Msp definition `sp-apr-mn`, now returned in the summary; colossus 1.4 profile API), Halotools (explicit `Tcmb0` and neutrino cosmology for hmf/CAMB), PyIGM (Python 3.12 `imp` shim inside the worker, fit range 0.5 to 3.0 held at the edge and reported instead of stopping in `pdb`), Prospector (no more "SpecModel failed: 0"; missing FSPS data is stated in the provenance note and on the Run Upstream result), emcee/dynesty (the upstream worker now reads the server's `y_obs` and samples the same three-parameter models as the preview), pPXF (a real pPXF run reports `upstream_ppxf (version)` instead of `builtin_rust`). Tests: `scripts/tests/test_labs_lane_b_modal_bodies.py` (modal body fixture kept in step with the TypeScript defaults; managed-env runs with `CGS_TEST_ENVS_ROOT`), worker unit tests.
- Toolkit status can no longer disagree with Run. Every `GET /api/toolkits/<slug>/status` now carries an `engine` block (module, env, importable, version, backend mode, default engine) derived by the same code as the new `GET /api/toolkit-engines` (all 46). The radex and linetools probes imported the package inside a 3 s limit and read as absent when the import was slow; they now use `find_spec` and package metadata.
- Toolkit numbers are validated by name. A number a toolkit would silently clamp far outside its range (camb-class `h0` = -5 returned 200) is a 400 `{"error", "field"}`; a 400 or 422 about a single sent number now names it; a body that is not valid JSON (1e999) never returns 200. Generic fuzz over every numeric parameter of all 46 toolkits: 189 of 516 cases failed before, 0 after.
- The PyNeb lab refuses an upload with no numeric rows at upload time, with a message, instead of failing later with a raw `ValueError`.
- Managed env installs: the failure reason is the last error line of the failing step (and is saved in `GET /api/envs` as `last_error`, shown under the group after a reload); the cigale group is refused at once with a plain message when git or git-lfs is missing.
- Status and Run take their engine decision from one place. Every Run handler reads the saved backend mode through `toolkit_guard::backend_mode` (one alias table, so `ytree` set to preview now reaches rockstar's Run as it does its status), and the decision from mode, request (`engine_mode`, `prefer_upstream`) and toolkit default is `toolkit_guard::choose_engine`, used by radex, lenstronomy, phoebe (which ignored the saved mode, so preview mode still ran upstream), every handler that called `prefer_upstream_from_request`, and xspec, vpfit, mesa, cloudy, skirt, thor, rascas (rascas tried upstream by default while status said built-in). ppxf, rebound, powderday, rbcodes and the upload rules of galfit and swift keep their own request handling. The status route sits outside the 60 s status cache, so a mode change shows at once (it was served stale), takes `engine_mode` and `prefer_upstream` as query parameters, and `/api/toolkit-engines?slug=` answers one toolkit; an upstream-only mode with no importable package reads `unavailable`. New test binary `labs_engine_agreement` compares what Run reports with what status predicts for all 46 toolkits in the three modes (no envs), for radex against a stub env across request variants, and, on Slurm, against the real managed envs of six labs.
- A first Run that falls back because the upstream worker timed out says so: `fallback_reason` starts "Preview: the upstream package was still starting, run again" and the answer carries `"retryable": true`. The worker limit for radex, lenstronomy and phoebe is 180 s (a cold import from a network filesystem takes over 60 s); `CGS_UPSTREAM_WORKER_TIMEOUT_SECS` overrides it.
- A number clamped with a warning is still a 400 with the field name when it is grossly out of range (`rebound` `t_end` = 1e30 or `dt` = -5 returned 200); only a change of up to 10^4 in the same sign passes with its warning (a `dt` coarsened to fit the step budget).

## [0.9.3] - 2026-12-14

2D Maps get the full set of controls from TNG Viz, plus a fix for the stars and dust look.

### Added

- 2D Maps: pixel counts up to the server cap, rectangular maps, projections (orthographic, the sky projections and a Voronoi slice), kernels and smoothing, weights, field of view in several units, depth, tilt and turn with face-on, edge-on and oblique presets, auto range modes, contours, velocity arrows, a histogram inspector, and export as PNG, FITS or NPY with the settings written into the header.
- Big maps run as background jobs with a progress bar.
- The left panel can be dragged to any width.
- Display settings now stay as set across object, scale and reload, with a Reset button.
- The desktop app checks for a new version at launch and shows a corner card, with a Download button for unsigned builds.
- CI opens hosted galaxies in a browser and fails on console errors or a frozen page.
- A dataset of derived cubes for the ICM.

### Fixed

- Stars and dust look as before 0.9.0: the luma lift is off by default, and stars decode losslessly so galaxies without a gzip copy no longer draw as a ring.
- The default 3D field is nH again.
- The README citation.
- A flaky terminal test.
- The bibliography check no longer fails on HTTP 405.

## [0.9.2] - 2026-12-12

Patch release: hosted galaxies load their 3D view again.

### Fixed

- The 3D view of hosted galaxies refused manifests that list newer gas fields; the viewers now skip fields they do not know and load the rest (#2881).
- The default 3D field is nH again (#2881).
- Test setup limits for software GL: the browser smoke job and the HUD layout test now allow the time software-rendered runners need (#2881).

## [0.9.1] - 2026-12-11

Patch release for the 0.9.0 desktop lag: the app could sit at 100% CPU, the ISM/CGM/ICM/IGM buttons did nothing, Render Studio would not open and the HUD stuck at "Refining 98%".

### Fixed

- Projection/depth echo loop (the main cause of the 0.9.0 lag): the viewers announced every field-of-view, projection and depth change back to the host even when nothing changed, so the host and the viewer kept echoing each other thousands of times a second. They now report only real changes (#2879).
- IGM viewer crash on open: it referenced an emission-line setter that was never defined, so the IGM view failed to mount (#2879).
- LOD fetch queue spin: a tile that finished loading (or was cancelled) without becoming ready was re-requested in a tight loop; it now waits 250 ms after two quick retries (#2879).
- Stale "Refining N%" pill: the pill of the previous object stayed up while the next scale or galaxy loaded; it is now hidden when the stage reloads (#2879).

## [0.9.0] - 2026-12-09

One line per change. Full unabridged entries: [docs/releases/0.9.0-detailed-notes.md](docs/releases/0.9.0-detailed-notes.md).

### Added
- Bricked real cells over HTTP range reads (`cgs-bricked/1`)
- Real upstream dsps and galapy-fit run end to end (r4-dsps-galapy)
- Hosted real-cell bundles above 512 MiB
- Batch builder and uploader for the real gas cells of every hosted CGM object
- Real gas cells for hosted custom rays on TNG50-1 subhalo 488530
- `cgs-cli` 2D/3D hosted CGM sightline grid sweeps and JSON summary export (#2395, #2498)
- Pure-Python SDK astrophysics library integrity auditor and 6-domain catalog (#2532, #2559)
- Remote/SSH anti-lag, TTL status caching, and transport verification (#2201, #2209, #2217, #2221, #2231, #2236)
- 4-way Hosted Option B parity across MCP and Python SDK workflow examples (#2213, #2220)
- Core physics hardening and cross-language/catalog/lockfile/route parity auditors (#2219, #2250, #2267, #2287, #2308)
- Python SDK pure-Python astrophysics modules (`mypy --strict`) (#2237, #2248, #2254, #2262, #2269, #2279, ...)
- UI Pro-Studio shimmer skeletons and semantic cursors across modals and panels (#2225, #2238, #2240, #2242, #2247, #2251, ...)
- Pro-Studio & remote performance guide and docs-site sync (#2224, #2235)
- Pro-Studio UX parity across 3D Viewport, Spectra, Analysis, and Shortcut Discovery (#2194, #2195, #2197, #2206)
- Python SDK & CLI Hosted Option B raycast, gzip, and refresh parity (#2200, #2203)
- Live upstream toolkit matrix & hosted raycast benchmark harness (#2193)
- Hosted Option B HF CGS1 custom raycasting (#2172)
- External local-binary execution bridges for RT, Spec/Morph, and Sim codes (#2161, #2163, #2165)
- 2D Maps full-width canvas, aperture Undo/Redo/Clear, and 14-colormap colorbar studio (#2174, #2176, #2182)
- Contextual action cursors and non-blocking loading UX (#2178, #2180)
- CLI cookbook, MCP real-upstream parity for the same 35 of 46 toolkits, and Python SDK parity (#2146, #2153, #2166)
- Physics & atomic accuracy regression suites (#2142, #2149, #2158, #2159)
- Direct real `uv`-managed upstream execution for 35 of 46 toolkits; the other 11 stay on the analytical preview (#2109, #2115, #2118, #2120, #2122, #2127, ...)
- 2D Maps L1–L4 untruncated hosted zoom and expanded `tng50-viz/2` cubes + hosted PV (#2074, #2098)
- SPICE `salsa_compat` mode, explicit `--hi-model` provenance, and opt-in FG20 self-shielding (#2101, #2104, #2105)
- Real-tools Wave 3g for Agama, Athena++/PLUTO, halox, RAMSES, and ROCKSTAR (#1792)
- Real-tools Wave 3d for galpy/gala, PyNeb, linetools, pynbody/tangos, and Trident/yt (#1779)
- Real-tools Wave 3f for rbcodes, VPFIT/VoigtFit, THOR, SMART, XSPEC/Sherpa, and Powderday/Firefly (#1793)
- Real-tools Wave 3E for Bagpipes, Prospector, DSPS, GalaPy, grizli, and PIANISTpy (#1794)
- RT & simulation toolkit real-data upload, honest provenance, and hand-off (#1728)
- Real-tools Wave 3a for COLOSSUS, halotools/halomod, pyigm, CAMB/CLASS, and CIGALE (#1727)
- CLI, MCP, and agentic tool bus parity for managed-env labs, 2-point sightlines, and FITS exports (#1712)
- uv without a separate install (#1633)
- Spectra: Fitted components (#1623)
- Shared lab framework, PyNeb first (#1546)
- Shell in the Terminal workbench
- Install from Settings > Backends
- Lossless binary responses for `/api/ray/cast`, `/api/spectrum`, `/api/ray/bundle`, `/api/maps/render` and `/api/projections/map` via `Accept
- **3D Cartesian formats read through yt (FLASH, Gadget binary, AMReX, Tipsy, ytdata and others) now open in the 3D view, maps and spectra**, not only RAMSES and Enzo; ray parity against yt is tested on offline fixtures for FLASH, AMReX/BoxLib, Cholla, multi-file Gadget binary and ytdata only
- `GET /api/splats/range?pack=&start=&count=` returns the pack header plus one record slice (at most 1,048,575 records, under the 64 MiB response cap)
- `ScaleLinePreset::sightline_length_kpc` scale default sightline lengths and the THOR/SALSA validation note `docs/VALIDATION_THOR_SALSA.md` (also in the `/docs` portal)
- Spectrum-by-spectrum comparison against published SALSA TNG50-1 spectra
- Voigt fit sensitivities: `POST /api/voigt/sensitivity` returns the analytic Jacobian of the model flux with respect to each component's (v, log N, b) with the Gauss-Newton and full Hessians, and `POST /api/voigt/influence` predicts by implicit differentiation how the fitted components respond to removing or rescaling (T, Z, n_H) ray cells, with the component count held fixed and an `unstable` flag; `verify` adds the brute-force refit (core: `voigt_fit::{fit_sensitivity, fit_influence, InfluenceSession}`)
- Opt-in `hi_model: eeos` (`--hi-model eeos`): atomic H I of eEOS star-forming cells from the SH03 cold fraction times `1 - f_H2` (BR06); default unchanged (#1517)
- Help menu and command palette: Report a Problem, Send Feedback and Copy Diagnostics, with GitHub issue forms

### Changed
- Default TNG cutouts carry tracked metals (#1628, #2104)
- `cgs-server` RFC 9110 `ETag`/`304 Not Modified` caching and health uptime telemetry (#2396)
- Path-Filtered Tiered CI and `cargo-nextest` (#2184)
- `cgs-core` hot-path and UI bundle/rAF performance optimizations (#2152, #2171)
- Binary payload streaming encoder, remaining endpoints, and zero-copy typed arrays (#1522)
- Persistent Python HDF5 bridge worker (#1547)
- `scripts/sync_portals.sh` cannot destroy HaloSight portal work
- Re-opening a native HDF5 snapshot with the same file, selection and bridge reuses the cached bridge output (`<cache_dir>/snapcache`, own LRU budget `CGS_SNAP_CACHE_MAX_MB`, default 8192, `0` disables)
- `c23-fg20` now evaluates an embedded CLOUDY c23.01 / FG20 ionization table (102,480 single-zone models, same temet deck and axes as the c17.03 table, generated by `scripts/cloudy_c23_fg20_grid.py`) instead of hand-set offsets applied to the c17.03 table
- The default server ray (`/api/spectrum` without `ray`), the UI live ray and the 3D View sightline overlay use the per-scale sightline length (2 R for CGM/ICM, one box crossing for ISM/IGM) instead of 1.1 x box

### Fixed
- Exact CLOUDY c23.01 O II/O III/N II fractions replace the uncited O II/O III proxy (#2780)
- CI gate fails on wrongly skipped jobs, Python tests run for UI and Tauri changes (#2773)
- `cgs-core` numerical and physics invariant hardening across lensing, dust/SED, nebular, cooling, halo, outflow, Grackle, and absorber modules (#2368, #2522)
- Release-readiness `title=` scanner and `FitsWorkspace` duplicate declaration fixes (#2187, #2189)
- Morton (2003) atomic damping audit (#2158)
- Python SDK WebSocket thread safety and retry/timeout hardening (#2145)
- FITS, HDF5, CSV, JSON, LaTeX, and BibTeX upload validation and export escaping (#2156, #2170)
- UI `ErrorBoundary` and actionable empty/offline recovery states (#2155)
- 46/46 honest header provenance pills and 8 external binary env-var probes (#2125, #2131)
- Feature-tree audit follow-ups and CLI/MCP/Python SDK parity fixes (#2073, #2081, #2083, #2085, #2086, #2089, ...)
- Cross-platform macOS/Windows CI hardening and `DiskCache` APFS race fix (#2107, #2113)
- Two 390 px phone fixes: `Pin Ref` button `aria-label` and StatusBar centre-button overlap in 2D Maps (#2111, #2116)
- SIMBA pressurized-ISM separation, non-finite SPICE cell bridging, periodic full-box detection, and LUT clamp reporting (#2049, #2050, #2102, #2103)
- CI `yt` ray-parity gating, cross-platform Rust/Tauri checks, MCP/sdist verification, and pinned CI dependencies (#1918)
- Arepo/TNG HDF5 importer, zoom `R200c`, `GFM_Metals`, periodic wrapping, and TNG API retry resilience (#1862)
- Reference docs, `GET /?token=` cookie login, Docker/HPC CORS defaults, and parity tests (#1993)
- Toolkits & Labs Hub upload-inspect UTF-8 panics, starred sync, and modal lifecycle (#2025)
- PV slit rendering, IFU spatial units, PA parity, async canvas races, and DS9 round-trip (#1984)
- Python upstream worker stdout isolation, strict JSON (`allow_nan=False`), and PyPI package probe integrity (#2011)
- Multi-file HDF5 shard discovery, `.cgs-idx` culling, cross-shard header checks, and bbox streaming (#2022)
- Release pipeline guards, readiness checks, supply-chain pinning, and deployment docs (#1992)
- Toolkit pop-out popup-blocker detection, URL sanitization, window routing, and companion sync/provenance (#2019)
- Parity test suite, architecture/citation counts, and A&C manuscript version alignment (#1990)
- Contributor docs, architecture diagrams, `DEMO.md` shortcuts, `SECURITY.md`, and parity tests (#1989)
- AI Agent Dashboard, Astro-Orca DAG Studio, and Worker Supervisor fixes (#1902)
- RAMSES import, volume deposition, cosmology, yt bridge, and confinement fixes (#1894)
- Gadget-2/4 HDF5 classification, binary header decoding, API path support, and unit parity (#1864)
- QA, E2E, a11y, UI invariant, and release-check script hardening (#1921)
- PyNeb Wave 3d `[O II]`/`[Ar IV]` upstream diagnostics, `PROBE_CACHE` invalidation, preset deserialization, and modal UX/a11y (#1926)
- 3D scene camera deep-zoom, orthographic export/restore, spherical transitions, keyboard a11y, and session round-trip (#1868)
- PHOEBE toolkit managed env, upstream execution, LC/RV upload/export, outer Roche lobe, and UI sync (#1762)
- Zero-friction AI auth, OpenRouter OAuth PKCE with desktop loopback callback, and `server_env_allowed` parity (#1889)
- CGSPACK1 3D/2D packfile wiring, `SB_*`/`NaN` scaling, truncated LOD discovery, and validator/TOC parity (#1904)
- Cosmology propagation, CGS1 trailer parity, and high-z/degenerate kernel guards (#1893)
- ScaleRail focus preservation, filter state sync, ScaleLadderModal ARIA tablist, and catalog/unit polish (#1816)
- `emcee`/`dynesty` real-upstream UI wiring, worker column/model/evidence fixes, and managed `cgm` status probing (#1865)
- Desktop updater status honesty, async/install concurrency guards, and release verification (#1861)
- Emission-line `c23-fg20` physics, `coreClient` ion density routing, LUT extrapolation/f32 underflow, and `SpectraPane`/portal parity (#1860)
- UI theme & CSS cascade fixes (#1870)
- MCP server protocol negotiation, HTTP resilience, JSON-RPC validation, schema parity, and packaging (#1798)
- CGSPACK1 offline LOD packfiles, validation parity, and UI decoding (#1797)
- Data pipeline schema parity, simulation inspect/open fixes, and cache concurrency (#1769)
- UI shell lazy-import resilience and 3D pause/lifecycle cleanup (#1773)
- Science core COS LSF observed-frame gating, `z=0` UVB warnings, `phase_space` virial scaling/dwarf quenching, and constant/kinematics parity (#1771)
- Floating window z-order, Escape precedence, dblclick restore, pop-out lifecycle, and BroadcastChannel sync (#1801)
- Portal JS consolidation, hosted viewer parity, and `local3d` bridges (#1748)
- Spectra mobile context bar wrapping & WCAG 2.2 range slider targets (#1742)
- `/docs` portal mobile layout, off-screen sidebar accessibility, WCAG AA contrast, and target sizes (#1741)
- Real-data detection fixtures, `strided_by_budget` fallback, and inspect provenance (#1614)
- VoigtFit toolkit observed fitting, upstream run, saturated errors, atomic data, and export (#1551)
- CLOUDY grid parity in 2D Maps and 3D View (#1516, #1503)
- Render audit follow-ups (#1509)
- Generic yt formats follow-ups (#1505)
- Notebook console bridge, drawer UX, and macro validation/replay (#1654)
- Packaging follow-ups (#1552)
- `cgs` CLI audit follow-ups (#1550)
- Spectra noise and reported errors (#1639)
- PIANISTpy toolkit (#1622)
- Tracked element abundances in sightlines (#1448)
- 3D integral columns no longer depend on zoom (#1624)
- Snapshot import warnings reach the app; SWIFT smoothing lengths
- 3D View layers (#1593)
- FIRE-2 temperatures and slimmed cutouts
- Radius crops with no centre
- SIMBA / full-box HDF5 loads
- `cgs` CLI output and exit codes
- Athena++ `.athdf` loads in physical units
- One H I rule and one ionization model across sightlines, maps and volumes (#1517)
- UVB photon flux for log U (Bayesian absorber lab)
- Ionization model names
- 3D render artifacts (#1436)
- UI owner rules and WCAG 2.2 AA
- Guided mode has one explanation surface (#1527)
- Command palette search and keys (#472)
- Fe XVII 15.01 atomic data
- CLOUDY c17.03 / FG11 provenance, model-aware sightline diagnostics, FG11/HM12 separation, and multi-redshift validation (#1802)
- Slurm fresh `jobs_dir`, `sacct`/`sinfo` parsing, and bounded `.meta.json` I/O (#1979)
- c23-fg20 ion table rebuilt with CLOUDY `set trim -20`: high-ion cliffs at f < 1e-6 are gone (O VI, Ne VIII, C IV, N V, Si IV, O VII, O VIII, Fe XVII revived at the old floor), Si III at logT 3.0-3.6 is 0.1-1 dex lower (default trim overestimated it), and O II / N II / H II move down by up to 0.11 dex at nH >= 10^3.2, logT 3.8-3.9; f > 1e-6 elsewhere moves by at most one u8 step (#1540)
- c23-fg20 line emissivities use CLOUDY's own electron density (new packed row), closing the 0.4-0.6 dex dense cool gas [O II] deficit (#2783)
- [O II] 3727 and [O III] 5007 in c23-fg20 add CLOUDY's 1.7e-4 n(H0) collider term (Drawin 1969), closing the remaining 0.2 dex [O II] deficit at log n_H = 3, log T = 3.8; the other lines in this mode do not carry the term yet (#2783)
- Synthetic IFU presets now match instrument handbooks: KCWI BM 3500-5500 A, NIRSpec IFU high-res gratings 0.81-5.27 um, XRISM Resolve 1.7-12 keV with the gate valve closed (#1455)

### Security
- `cgs-server` router: auth now also covers unmatched `/api/*`, `/ws*` and `/live*` paths (401, no SPA fallback); `/auth/embed` issues expiring, scoped session cookies that are refused on host, filesystem, cluster, exec and admin routes (and, since #2154, on upstream, upload, `mcmc-sim` and `wave3d` routes); `/portals/*` remote fallback needs auth when `CGS_AUTH_TOKEN` is set; `X-Forwarded-Proto` is honoured only from `CGS_TRUSTED_PROXIES`; non-loopback binds no longer allow localhost CORS origins by default; `serve()` refuses a non-loopback bind without `CGS_AUTH_TOKEN` unless `CGS_ALLOW_UNAUTHENTICATED_REMOTE=1`; request timeout, per-peer rate limit and bounded response buffering (#1770, #2154)
- `GET /?token=` login sets an `HttpOnly; SameSite=Lax` cookie and redirects without the token in the URL; invalid tokens get 401 (#1993)
- Path confinement: sensitive `$HOME` directories (`~/.ssh`, `~/.aws`, ...) are rejected by confined-path checks; Slurm submit confines flag values, working directory and symlinks and refuses DAG-node approval when the execution policy is off; local-binary bridges (CLOUDY, SKIRT, RASCAS, THOR, Enzo/Grackle, SWIFT, GALFIT) confine uploads and output reads, bound subprocesses and strip host paths from errors; CIGALE INI input can no longer redirect file paths (#1979, #2154, #2163, #2165)
- Desktop shell: the CSP no longer trusts scripts from any loopback port, the launch token comes from the OS CSPRNG, external links and pop-outs are limited to an allowlist, capabilities are least-privilege and updater commands are restricted to the main window; cross-frame `postMessage` handlers check origin and source and `ui/index.html` gains a baseline CSP and referrer policy (#1568, #1773, #1861)
- OpenRouter OAuth binds a random `state` value to the sign-in (#1889)
- Managed environments: `CGS_ENVS_DIR` stays `0700` by default and world-writable roots are refused; group sharing is opt-in via `CGS_ENVS_SHARED=1`, which also refuses group-writable roots; the `uv` bootstrap is pinned and sha256-checked (#1587, #1633)
- Packaging and CI: startup warning for off-loopback binds without a token, `0600` HPC session URL files, pinned toolchains and lockfiles, CI actions pinned to commit SHAs, Dependabot, and `cargo-deny`, `npm audit` and `pip-audit` jobs (#1552, #1918)
- `POST /api/hosted/raycast` only downloads bundles under the project's Hugging Face dataset prefix (#2172)
- Prevent reachable HTTP/upload panic paths (UTF-8 slice and `f64::clamp` panics) in `cgs-server` FITS/text inspection, Labs Hub upload-inspect and snapshot PV-slice (#2013, #2025)

## [0.8.2] - 2026-12-03

### Fixed
- **Desktop `/docs` Documentation Portal End-to-End:** Resolved bundled `docs-site` directory lookup across all Tauri v2 `.app`/`.dmg`/Linux/Windows layouts (`resolve_docs_dir` + `.with_docs_dir(...)` on the embedded `cgs-server`), routed `openDocsPortal` and all fallback `/docs/` openers through `toServerAssetUrl` without appending bearer tokens to public `/docs` routes, wired `HaloSight Documentation` in the native macOS/desktop `Help` menu and `TopHeader` `Help` dropdown, allowed embedded sidecar origins in `FloatingWindowManager.buildPopOutUrl`, and wired `Back to HaloSight Workbench` inside floating `/docs` windows to close the floating window cleanly instead of hitting loopback root.

### Added
- **Live 3D Exposure & UI Brightness Controls:** Added a quick-access Brightness & Exposure popover on the 3D Viewport camera preset rail (`Viewport3D.ts`) and matching sliders in `Settings -> Appearance`, backed by persisted `viewportExposure` and `uiBrightness` preferences in `settingsStore` and expanded `[0.3, 4.0]` GPU post-FX exposure range across all 3D scale portals.

## [0.8.1] - 2026-12-03

### Fixed
- **macOS Desktop `.dmg` 3D Viewport & WKWebView Auth/CSP (#1382):** Unblocked the embedded 3D WebGL2/WebGPU viewport iframe on macOS Apple Silicon and Intel `.dmg` builds by passing the session auth token cleanly across the WKWebView iframe boundary and updating Tauri's Content Security Policy (`frame-src` / `connect-src`) for local sidecar communication.

### Changed
- **Core Physics Performance Batches 70–71 (#1378, #1380):** Optimized `halotools_toolkit`, `pyigm_toolkit`, `swift_toolkit`, `mock_sps`, `eazy_sextractor_toolkit`, `chem_evo`, `habitability_ebm`, `gizmo_fire_toolkit`, `arepo_sublink_toolkit`, and `multisim_compare` in `cgs-core` while preserving strict numerical parity.

## [0.8.0] - 2026-12-03

See [docs/V0_8_0_RELEASE_NOTES.md](docs/V0_8_0_RELEASE_NOTES.md) for the full narrative release notes, benchmark summaries, and PR index covering all 114 pull requests merged since `v0.7.0`.

### Added
- **Calm Graphite Workbench UX & Zero-CDN `/docs` Portal:** Introduced Calm Graphite surfaces, quiet chrome, and surface-integrated default icons (#1117), predictable workspace navigation with an explicit Split View toggle (#1121), modal/floating-window cohesion (#1119), Home/Overview and left-rail declutter (#1139), remaining view polish (#1161), global Guided/Advanced experience mode with a dynamic status bar (#1155), desktop Hands-Free head/hand tracking parity with sensitivity control (#1154), and zero-friction AI auth discovery (#1176). Shipped the full searchable zero-CDN documentation website and in-app `/docs` portal (#1124), expanded with macOS & Offline-Pack guides (#1161), Astro-3DGS / 2D Maps / DS9 / Literature / CLOUDY `c23.01` / IFU documentation (#1202), community tone refresh & 1-command macOS DMG builder (#1143), public `README.md` release polish (#1314), `v0.8.0` version/packaging alignment & release notes (#1273, #1316), and JOSS/Zenodo archival metadata (#1172).
- **Google-Earth Progressive 3D LOD (`CGSPACK1`) & Offline Data Packs:** Added the `CGSPACK1` offline volume packfile engine in `cgs-core` (#1133), Python `64^3` preview pack builder (#1134), self-hosting simulation pack validator (#1189), server lookup endpoints (`/api/packfile/status`, `/api/packfile/entry`) (#1153), and Offline Data Packs & Local Cache Manager Settings UI (#1136). Added progressive multi-resolution 3D LOD streaming (#1141), non-center-fixed SVO refinement with an IGM-to-galaxy zoom-in LOD planner (#1178), and an adaptive 60/30/24 FPS device-tier governor with WebGPU fallback (#1174).
- **Training-Free Moment-Conserving Hierarchical Astro-3DGS (`CGSSPLT1` — Strict `3D / 2D Only` Boundary):** Added the pure-Rust Astro-3DGS core engine and 64-byte `CGSSPLT1` binary format (#1191), training-free hierarchical moment-conserving merger (exact 0th mass, 1st center-of-mass, and 2nd anisotropic covariance conservation `< 1e-12` in `f64`) with prefix-streaming API (#1222), WebGPU WGSL compute EWA splatting pipeline with automatic WebGL2 hardware-accelerated instanced fallback (#1223, #1183), Render Engine Mode & Radiative Transfer selector UI (#1205), live viewport stage controller integration with dataset-bound pack selection & live reload (#1251), Python `CGSSPLT1` pack builder & exact analytical 1D sightline extractor (#1201), the reproducible Astro-3DGS vs. Grid/SPH benchmark harness (`scripts/benchmark_astro_3dgs.py`, #1214) with real FIRE-2 / TNG50 / EAGLE `--hdf5` snapshot mode (#1234), `/api/splats/benchmark-summary` live server endpoint (#1266), automated scientific boundary tests (#1283), and the *Astronomy & Computing* `elsarticle` methods manuscript (`paper/ac_astro3dgs/`, #1267) with its reproducible figure & LaTeX table generator (#1274). Astro-3DGS is 100% training-free and strictly scoped to real-time 3D & 2D rendering only; 1D QSO absorption spectroscopy remains 100% on native simulation particles and Voronoi cells.
- **Crisp `yt`-Grade 2D Maps & SAOImage DS9 Parity:** Added real `256^3` simulation volume cube 2D `ProjectionPlot` & `SlicePlot` rendering (#1187) with Calm Graphite colorbar/scalebar contrast polish (#1236), plus SAOImage DS9 `.reg` region parser/exporter and multi-frame Blink comparator (#1157).
- **Multi-Instrument Synthetic IFU, CLOUDY `c23.01`, Drishti 2D TF & 46-Toolkit Contracts:** Added the multi-instrument synthetic IFU spectroscopy data-cube engine (`MUSE`, `KCWI`, `JWST/NIRSpec`, `XRISM`) (#1163), CLOUDY `c23.01` / FG20 external HDF5 ionization grid loader and line-specific emissivity (#1175), Drishti-inspired 2D gradient-magnitude transfer function & scientific shading presets (#1181) wired into Render Studio (#1200), 3D TF histogram range drag & 20/45 deg/s orbit speed parity (#1160), X-ray/Cold-ISM scale presets & THOR/SALSA 2025 validation benchmarks (#1179), TNG API key persistence & SALSA catalog hardening (#1159), structured literature table ingestion (#1180), and 46-toolkit upstream scientific provenance & contract verification (#1188).
- **Public GitHub Actions CI Parity & `v0.8.0` Smoke Suite:** Unlocked full 4/4 green GitHub Actions CI matrix parity (#1294) and added the automated `v0.8.0` end-to-end smoke test suite (#1300).

### Changed
- **Frontend Bundle & Modular CSS Diet:** Reduced entry JS bundle below 750 kB (#1120) and below 700 kB to `663.8 kB` with zero Vite chunk warnings (#1192). Reduced entry CSS from `> 600 kB` down to **`162.30 kB`** (`24.95 kB` gzip, 0 Vite warnings) via lazy-loaded modular CSS extraction across Parts 4–16 (#1216, #1229, #1238, #1249, #1253, #1269, #1278, #1292, #1302, #1307, #1320, #1326), splitting Studio styles across 85 CSS files.
- **50+ `cgs-core` Performance Optimization Batches:** Completed 33 additional Core Perf batches since `v0.7.0` — Batches 26–55 & 57–59 (#1115, #1137, #1144, #1198, #1203, #1211, #1218, #1221, #1233, #1226, #1241, #1237, #1239, #1261, #1260, #1254, #1263, #1262, #1282, #1281, #1289, #1291, #1296, #1298, #1310, #1312, #1318, #1322, #1324, #1330, #1334, #1338, #1345) across `cgs-core` physics engines and toolkits while preserving `<= 1e-12` numerical parity.

### Fixed
- **P0 3D & UI/UX Clearance Fixes:** Set **3D View** as the default workspace mode (#1284), compacted the StatusBar GPU label with hover hardware specifications (#1276), eliminated 3D viewport HUD scalebar and LOD loading indicator overlap with a single unified LOD status pill (#1220), initialized and guarded `uBoxHalf` uniforms across the ICM, IGM, and ISM 3D portals (#1248), cleared IGM sub-halo popover (`.v3d-halo-hud`) and `.v3d-back-cosmic` layout/z-index collisions (#1259), completed **Audit 64A** resolving all 14 cross-portal overlap, z-index, and WCAG AA contrast findings (#1308), and resolved Render Studio defaults, sticky user settings, and continuous orbit behavior (#1138).
- **Astro-3DGS Hardening (Audit 63A):** Enforced byte-exact cross-language `CGSSPLT1` wire alignment, GPU Beer-Lambert `opacity_kappa` radiative transfer parity, and DoS/NaN/WebGPU leak fixes (#1286).
- **GPU Leaks, Concurrency, Security & Hygiene Audits:** Fixed 3D viewer GPU leaks, stale `requestAnimationFrame` callbacks, and async/camera races (#1156, Audit 59A); hardened server/UI concurrency, SSE caps/cleanup, `AbortController`, and timer/listener lifecycles (#1151, Audit 58A); completed security, memory & physics hardening (#1206, Audit 60A), UI/UX overlap, WCAG contrast, state consistency & raw `title` cleanup (#1243, Audit 62A), and public-repo path hygiene cleanup (#1332, Audit 65A).
- **Astrophysics Physics & Numerical Precision Audits:** Resolved physics and conservation-law findings across Toolkits 1–15 (#1116), core science labs (#1130), profiles & ionization (#1142, Audit 56C), and Audit 61A's 9-finding precision pass including `synthetic_ifu` joint absorption quadrature, uncapped narrow-line support partitioning, native throughput calibration, and dilated moment masking (#1240).

## [0.7.0] - 2026-12-02

### Added
- **Dual-Engine Upstream Workbenches (Phases B3-B6):** Added integrated upstream workers and studio modals for photoionization and radiative transfer (`UpstreamRtWorkbenchModal`), galactic dynamics and dark matter halos (`UpstreamDynamicsWorkbenchModal`), JWST/SED/cosmology pipelines (`UpstreamSedWorkbenchModal`), and universal float/backend provenance wiring.
- **Multi-Agent Orchestration & Cluster Pipelines (Phases C2-C4):** Added the Astro-Orca worker supervisor runtime (`WorkerSupervisorPanel`) with live streaming terminal attach, Visual Science DAG Studio, and Slurm/PBS cluster-native DAG orchestration.
- **Universal Data & Export Workflows:** Added the Universal Local Data Browser (`LocalDataBrowserModal`), one-click Paper Package ZIP export, and full Python SDK (`cgs_client`), headless CLI (`cgs`), and MCP server (`scripts/cgs_mcp_server.py`) parity across Phase A/B/C endpoints.
- **Container, HPC & PyPI Packaging:** Added multi-stage non-root `Dockerfile` and `.dockerignore`, Apptainer definition (`packaging/halosight.def`) targeting ASU Sol, NERSC Perlmutter, and TACC Frontera, `scripts/halosight-hpc` launcher, `python/cgs_client/pyproject.toml`, and `docs/DEPLOYMENT.md`.
- **Release Readiness Verification:** Added `CHANGELOG.md` and the automated `scripts/verify_release_readiness.py` CLI gate with unit tests in `scripts/tests/test_verify_release_readiness.py`.

### Changed
- Modularized `AnalysisView` into dedicated `ui/src/components/analysis/` modules (`analysisCanvasPrimitives`, `analysisExport`, `analysisHitTest`, `analysisLosFormat`, `analysisPlotLayout`, `analysisPlotLegend`, `analysisSeriesBuilder`, `analysisStats`, `analysisTypes`).
- Enabled frontend bundle code-splitting and slimmed Studio CSS to reduce initial payload size.
- Optimized `cgs-core` dual-engine toolkits and `cgs-server` hot paths.

### Fixed
- Hardened Phase A/B/C backend security boundaries (working-directory confinement, bearer auth token propagation in `cgs-cli`, input validation) and frontend UX (accessible `data-tip` tooltips, abort-safe data loading, `noopener` pop-out handling).
- Resolved live Slurm orchestrator edge cases and eliminated timing flake in the Jupyter timeout test.

## [0.6.0] - 2026-04-01

### Added
- **Pure-Rust Scientific Engine (`cgs-core`):** Adaptive sparse voxel octree (SVO) LOD streaming, exact SALSA Voronoi sightline ray-stepping, embedded CLOUDY c17.03/FG11 4D ionization tables (with approximate FG20 option), FP64 Weideman Voigt synthesis and Levenberg-Marquardt fitting, Bayesian MCMC and Skilling nested-sampling absorber inference, IGM Lyman-alpha forest and 21 cm EoR power spectra, FRB Macquart tomography, Lyman-alpha resonant MCRT, 3D MHD Fast-LIC, dust polarization and Zeeman diagnostics, spatially resolved SPS and mock JWST/HST/Rubin/Roman imaging, ALMA protoplanetary disk kinematics, supernova/kilonova/TDE/GRB multi-messenger modeling, and Arrow IPC columnar streaming.
- **Workstation Server, CLI, SDK & MCP (`cgs-server`, `cgs-cli`, `cgs_client`, `cgs_mcp_server.py`):** Modular Tokio/Axum HTTP and WebSocket server with live sightline sync, headless CLI, Python/Jupyter SDK, and Model Context Protocol server.
- **Interactive 3D Observatory & Desktop App (`ui/`, `src-tauri/`):** Zero-framework TypeScript/WebGL2/WebGPU plus Tauri 2.0 application featuring the 6-Tab Pro 3D Render Studio (`Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`), 4-tab workspace (`3D View`, `2D Maps`, `Spectra`, `Studio`), Labs Hub, 46 Dual-Engine Astronomy Toolkits, Tactile Elevated Design System (Atomic Obsidian Dark / Alabaster Light), 6-Style live-switchable Icon System, and Guided Science Workflows.
- **Reproducibility & Interoperability:** Tamper-evident `.cgsproj.json` project bundles, IVOA VOTable/SAMP/TAP integration, FITS/CSV/LaTeX/PNG exports, and automated static UI and documentation invariant checks (`scripts/audit_ui_invariants.py`, `scripts/tests/test_docs_accuracy.py`).

### Changed
- Unified the local HDF5 (Rust) 3D viewport on the exact `viewer3d.js` + `raymarch.js` engine with live sightline synchronization.
- Completed HaloSight branding and canonical repository metadata parity across `Cargo.toml`, `ui/package.json`, `src-tauri/tauri.conf.json`, `python/cgs_client/pyproject.toml`, and `CITATION.cff`.

## [0.5.0] - 2026-03-15

### Added
- Expanded multi-scale astrophysical toolkits, 2D projected field maps, sightline `T-n_H` phase diagrams with CLOUDY contours, and radial `N(b)` / covering-fraction diagnostics.
- Added hosted simulation suite browsing across TNG50-1, FIRE-2, EAGLE/SWIFT, SIMBA, RAMSES, and Enzo/FOGGIE cutouts alongside local HDF5 streaming.

## [0.4.0] - 2026-02-20

### Added
- Introduced 16-ion UV/EUV/X-ray synthetic absorption spectra grid with instrumental LSF convolution (HST/COS, Keck/HIRES, XRISM), per-ion Voigt component decomposition, apparent optical depth (AOD), and `Delta v_90` kinematics.
- Added initial Python live client and batch headless CLI workflows.

## [0.3.0] - 2026-01-25

### Added
- Added WebGL2 3D volumetric raymarching viewport linked to interactive quasar sightline placement and real-time column density readouts.

## [0.2.0] - 2026-01-10

### Fixed
- Fixed Tauri `beforeBuildCommand` working directory resolution and Linux desktop release packaging dependencies.

## [0.1.0] - 2026-01-01

### Added
- Initial public prototype of the Rust (`cgs-core`, `cgs-server`, `cgs-cli`), TypeScript/WebGL2 (`ui/`), and Tauri 2.0 circumgalactic medium visualization and synthetic spectroscopy workbench.

[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v0.9.6...HEAD
[0.9.6]: https://github.com/tanmay-starslab/halosight/compare/v0.9.5...v0.9.6
[0.9.5]: https://github.com/tanmay-starslab/halosight/compare/v0.9.4...v0.9.5
[0.9.4]: https://github.com/tanmay-starslab/halosight/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/tanmay-starslab/halosight/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/tanmay-starslab/halosight/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/tanmay-starslab/halosight/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/tanmay-starslab/halosight/compare/v0.8.2...v0.9.0
[0.8.2]: https://github.com/tanmay-starslab/halosight/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/tanmay-starslab/halosight/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/tanmay-starslab/halosight/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/tanmay-starslab/halosight/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/tanmay-starslab/halosight/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/tanmay-starslab/halosight/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tanmay-starslab/halosight/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tanmay-starslab/halosight/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/tanmay-starslab/halosight/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tanmay-starslab/halosight/releases/tag/v0.1.0
