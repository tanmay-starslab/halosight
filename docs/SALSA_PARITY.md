# SALSA catalog parity

This file checks what HaloSight lists against the live SALSA almanac (Nelson et al. 2026, arXiv:2510.19904) at
<https://www.tng-project.org/data/spectra/>. Checked 2026-12-04.

The live index is the union of the file links in that page and the `/api/{sim}/files/abs_spectra/` and
`/api/{sim}/files/abs_integrals/` listings. It is recorded in
`crates/cgs-core/tests/fixtures/salsa_live_index_2026-12-04.txt` (615 files). To regenerate it, run
`TNG_API_KEY=... python3 scripts/salsa_live_index.py`.

`registry_covers_live_salsa_index` (in `crates/cgs-core/src/io/temet_spectra.rs`) checks that every file in the index
parses and maps to a registry simulation, epoch, sightline config, instrument and ion (or integral field). It also checks
that the per-simulation file counts match the index. HaloSight serves spectra from these files only. It never
re-synthesises them.

## Spectra and integrals

| Simulation | Spectra files | Integral files | Redshifts | Configs | Instruments (files) | Ions | API access with a standard key |
|---|---|---|---|---|---|---|---|
| TNG50-1 | 283 | 26 (dm at z 0 to 6, frm at z 0 to 2) | 0.0 to 7.0 (15) | n1000d2-fullbox, n2000d2-rndfullbox | idealized (166), DESI (37), KECK-HIRES-B14 (30), SDSS-BOSS (21), COS-G130M (11), 4MOST-HRS (5), COS-G160M (5), XSHOOTER-NIR-04 (5), COS-G185M (3) | 20 (no OVII, OVIII) | listing and files: yes |
| Eagle100-1 | 124 | 14 (dm) | 0.0 to 6.0 (14) | n1000d2-fullbox | idealized (74), DESI (26), COS-G130M (11), KECK-HIRES-B14 (10), COS-G185M (3) | 15 | listing and files: HTTP 403 |
| Simba100-1 | 105 | 14 (dm) | 0.0 to 6.0 (14) | n1000d2-fullbox | idealized (64), DESI (20), COS-G130M (11), KECK-HIRES-B14 (10) | 12 | listing and files: HTTP 403 |
| TNG-Cluster | 49 | 0 | 0.0 to 0.5 (6) | n50d2-rndzoomhalos | idealized (49) | 9 (CIV, MgII, NeVIII, OVI, OVII, OVIII, SiII, SiIII, SiIV) | listing and files: yes |
| TNG100-1, TNG300-1 | 0 | 0 | | | | | listing: HTTP 404 (no SALSA spectra published) |

Totals: 561 spectra files and 54 integral files. The page states 547,122,500 spectra across 561 files.

## Gaps found and closed

| Gap | Fix |
|---|---|
| `z = 7.0` (TNG snapshot 11, z = 7.0054 from `/api/TNG50-1/snapshots/11/`) was missing from the registry. Its one file, `abs_spectra_TNG50-1_z7.0_n1000d2-fullbox_XSHOOTER-NIR-04_MgII.hdf5`, appears in the API listing but not in the web table, which stops at z = 6.0. | Added the epoch to `SALSA_REDSHIFTS` and the UI fallback. TNG50-1 now lists 283 spectra files with a maximum redshift of 7.0. |
| `GET /api/tng/spectra/files?include_integrals=true` read only `/files/abs_spectra/`, but the live API lists integrals under `/files/abs_integrals/`, so remote dm/frm files never appeared. | The handler also reads `/files/abs_integrals/` when integrals are requested. If that second listing fails, the spectra list is still returned. |

## Not reachable with a standard key

The SALSA page links the Eagle100-1 and Simba100-1 files, but `/api/Eagle100-1/...` and `/api/Simba100-1/...` return
HTTP 403 ("You do not have permission to perform this action") for both the listings and direct file URLs. These
simulations are not in the `/api/` simulation list for a standard account. HaloSight lists them from the static
registry and reports the 403 through `classifyTngHttpError`. Downloading their files needs access granted by the TNG
team.

## Subhalo search fields

The tng-project.org search form is behind a login, so this parity check uses the Web API instead. The Web API silently
ignores unknown filter and `order_by` keys and returns the whole catalog (5,688,113 subhalos for TNG50-1 at snapshot 99).

| Finding | Fix |
|---|---|
| `gasmetallicityhalf` and `starmetallicityhalf` were ignored. The API names are `gasmetallicityhalfrad` and `starmetallicityhalfrad`. | Renamed. The old keys are still accepted as aliases. |
| `bhmass` was ignored. `SubhaloBHMass` is in the group catalogs but is not exposed by the Web API. | Removed. The server rejects it and points to `mass_bhs` (`SubhaloMassType[5]`). |
| 31 scalar API fields had no control: masses within R_max and within R_1/2,* or 2 R_1/2,* by type, gas and stellar metallicity within R_max, SFR-weighted gas metallicity, SFR within R_max, photometric radius and the stellar mass inside it, BH half-mass radius, position, velocity, centre of mass, and the SubLink progenitor and descendant. | Added to the existing category and field dropdowns in the TNG panel. Units and descriptions follow <https://www.tng-project.org/data/docs/specifications/>. Integer filters accept the `-1` "none" sentinel. |

Each new key was checked against the live API, both as a `__gt` filter and as an `order_by` field. Two of them gave
empty results on TNG50-1 at snapshot 99:

- `halfmassrad_bhs` is 0 for every subhalo.
- `desc_snap` and `desc_sfid` are -1 for every subhalo, because z = 0 has no descendants.

`search_fields_map_to_real_tng_api_keys` (in `crates/cgs-server/src/tng_api.rs`) pins every server key to the recorded
API field list. A UI test keeps the fallback list in `TngApiTab.ts` identical to the server's.

The field list was recorded on TNG50-1. TNG-Cluster, TNG100-1 and Illustris-1 expose the same keys. Dark-matter-only runs
(for example TNG50-1-Dark) do not expose the baryonic fields (stellar, gas and BH masses, SFR, metallicities,
photometry), so filtering on those fields there is silently ignored by the API. This was already true before this change.
`prog_snap` and `desc_snap` accept snapshots up to 135 because Illustris-1 runs to snapshot 135.
