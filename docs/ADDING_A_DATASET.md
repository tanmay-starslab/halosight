# Adding or changing a dataset

Every hosted simulation or data set, at any scale (ISM, CGM, ICM, IGM, or one that does not exist yet), must pass the same gate before
it is announced, and again after any rebuild. The gate is `scripts/dataset_conformance.py`. The list of what a dataset can have is
`data/dataset_registry.json`. Nothing is exempt: a missing piece is either present, or written down as `no: reason` or `n/a: reason`.

Why: every 0.9.x regression came from a per-dataset gap nobody checked (star cubes without a gzip copy drew a ring, manifests with
unknown fields broke 3D, 2D maps had no route to the real cells).

## What a record declares

One record per catalog (scale, suite) in `data/dataset_registry.json`. Each capability is `yes`, `no: <reason>` or `n/a: <reason>`.

| capability | `yes` means |
|---|---|
| `viz_cubes_gas` | gas WebP parts (and `.u8.gz` where listed) exist for every level of nH and level 0 of every field |
| `viz_cubes_stars` | the star WebP parts exist and decode losslessly to `raw_sha256` |
| `star_gzip_fallback` | every `.rgba.gz` listed in the manifest is hosted and decodes to exactly `raw_sha256` |
| `dust_alpha` | the star cubes carry deposited dust in alpha (values between 0 and 255) |
| `cell_bundles` | `gas.cgs1` is hosted next to the object, size and sha256 match the upload manifest |
| `bricked` | `gas.cgsb`, `gas.cgsb-idx`, `gas.cgsb.json` are hosted (objects too big for one bundle) |
| `native_pack` | `gas.cgsn`, `gas.cgs-idx`, `pack.json` are hosted (hybrid zoom) |
| `maps_hosted_cells` | 2D maps at any resolution can be drawn from the hosted cells (needs the hires-maps route) |
| `sightlines_hosted_raycast` | `POST /api/hosted/raycast` on one object returns `hosted_option_b`, not synthetic |
| `star_dm_particles` | hosted star and dark-matter particle tables exist |

Also required per record: `hf_repos`, `object_count` (must equal the catalog), `licence_key` (named in `USEOFDATA.md` Section 7 with the publisher's own terms and the date read, or "terms not found"),
`atlas_parity` (`fixture:<dir under scripts/tests/fixtures>` or `none: reason`), `decisions` (owner decision or issue links).

Every dataset with hosted cells needs `sf_gas`: `model` (`SpringelHernquist03`, `EaglePolytrope`, `SimbaPressurizedIsm`, `None` for codes without an effective equation of state, or `null` when the suite has one but does not say which cells are on it), `source` with the reference, and `nh_threshold_cm3` when the suite states a threshold other than 0.10 cm^-3 and its files carry no star formation rate. It decides the cold-phase rule (`docs/IONS_AND_LINES.md`, section 3) for hosted rays, maps and packs; the format number inside a bundle does not say which code ran. A run that differs from its suite gets its own `sf_gas` under `object_overrides`; `scripts/cold_phase_by_suite.py --below-cut` finds runs whose gas joins the equation of state below the cut. A threshold below 0.10 cm^-3 has no effect: use `null`.

A dataset with ion cubes needs `ion_cubes`: the model id of its `metals` and of its `h_i`, and the `source` of both. The cubes' `viz/manifest_v2.json` must name the same model in `ionization_model` (`c23-fg20`); a pack that names none is shown with a line that its ions use an older model.

A dataset of SPH or meshless particles also needs `gas_kernel`: `code`, `kernel`, `radius` (`stored`, `from_volume` or `unknown`), `neighbour_number` and `source` with the reference.
It decides how sightlines are integrated (`docs/SIGHTLINE_ESTIMATORS.md`). Check the kernel and the radius with `scripts/validate_sightline_estimator.py density <object id>`, which recomputes the stored densities; when the support radius cannot be recovered, write `unknown` and say why in `source`. Cubic grid cells take `kernel: "cube"`, `radius: "cell_side"` and a `lattice` (`centred_box` when the cells fill the box): sightlines and 2D maps then use the box of every cell (`scripts/validate_grid_cells.py`, `scripts/validate_grid_maps.py`).

A capability declared `yes` that fails is an error. A `no` that turns out to be present is a warning: update the record.
`SKIP` (needs `--server`) is never counted as a pass.

## Checklist

1. Build the cubes with the pipeline for the simulation. Write the exact star gzip copy for every star level:
   `python scripts/make_star_gz.py MANIFEST.json DATA_ROOT OUT`. It refuses to write bytes that differ from `raw_sha256`.
2. Validate the manifest with the viewer's own validator (it is what users run):
   `node scripts/_validate_manifest.mjs < OBJECT/viz/manifest_v2.json` prints `ok`. Unknown gas fields are skipped, not fatal.
3. Build cell bundles (`scripts/build_hosted_cells_batch.py`) and, for objects too big for one bundle, bricked packs
   (`docs/bricked-cells.md`). Hybrid zoom packs: `docs/hybrid-zoom.md`.
4. Add the catalog entries (`ui/src/data/catalog_901.json`, and the portal `catalog.json` where the scale has a portal).
5. Add the registry record. Copy a similar record, then change every field. Count the catalog objects.
6. Add the licence and citation entry to `USEOFDATA.md` (Section 7: read the simulation's own data-release terms, quote or paraphrase them, give URL and date, never invent a licence; also a card in `docs/dataset_cards/`) and put its name in `licence_key`. Owner decision of 2026-12-21: derived products of DREAMS, and of ISM simulations whose publisher states no redistribution terms, may be hosted publicly; the owner handles permission with the upstream teams. The card quotes the upstream terms as found, credits the team, names the paper and DOI, says the files are derived products hosted for HaloSight and removed on request, and makes no statement about permission. Original snapshots are not redistributed.
7. Atlas parity: if the dataset renders with its own look, add a fixture under `scripts/tests/fixtures/` and run
   `python scripts/e2e_atlas_parity.py` (synthetic cubes, offline). For a CGM simulation also add one real galaxy to
   `scripts/tests/fixtures/atlas_parity_live/galaxies.json` and set `atlas_parity` to `live:atlas_parity_live`: after the upload,
   `python scripts/e2e_atlas_parity_live.py --out DIR --only LABEL` must pass (it renders the hosted galaxy in the CGM Atlas and in HaloSight,
   software GL, same camera; mean abs difference under 2 on 0 to 255, a gzip copy for every star cube, no INEXACT decode).
   It covers the coarse star level only (software GL binds nothing finer), not the LOD cross-fade.
   The weekly workflow `atlas-parity-live.yml` repeats it for every listed galaxy and opens one tracking issue when one fails.
   Otherwise write `none: reason`.
8. Check the staged object before anything is sent:
   `python scripts/dataset_conformance.py DATASET_ID --local STAGED_OBJECT_DIR` (STAGED_OBJECT_DIR holds `viz/` and optionally `cells/`).
9. Upload, files first and the manifest last:
   `python scripts/upload_viz_object.py STAGED --repo tanmay-starslab/R --object OBJ --dataset DATASET_ID`.
   It runs step 8 itself and refuses to send on failure, saves the manifest that is on the host to `originals/`, uploads every other file,
   then the manifest. Bundles: `scripts/upload_hosted_cells.py`, native packs: `scripts/upload_hybrid_zoom_hf.py`. Both refuse a repo
   that is in no record. `--skip-conformance` exists, prints a loud warning, and must not be used for a release.
10. Check the real host: `python scripts/dataset_conformance.py DATASET_ID --live --sample 3`. With a server on your own port, add
    `--server http://127.0.0.1:PORT` for the raycast and maps checks.
11. Offline gate (also runs in CI): `python scripts/dataset_conformance.py --all` and `python -m pytest scripts/tests/test_dataset_conformance.py`.
12. Update `CHANGELOG.md` and the counts in the docs if the object total changed.

## When it fails

| matrix says | do |
|---|---|
| `manifest FAIL` | the message is the viewer validator's first problem. Fix the manifest at the source, never edit the viewer to accept it |
| `star_gzip_fallback FAIL` | run `make_star_gz.py` again and upload the `.rgba.gz` files; a hash mismatch means the WebP parts or the manifest are wrong |
| `dust_alpha FAIL` | the cubes were built without dust: rebuild, or declare `no: reason` |
| `cell_bundles FAIL`, `bricked FAIL` | upload the missing file, or declare `no: reason` |
| `undeclared` capability or missing record | fix `data/dataset_registry.json` |
| nightly issue "Dataset conformance failing on the live data" | the live data changed or a host file vanished; fix the data or the record, the issue closes itself when the next run passes |

## ISM objects

ISM picker objects are real gas cell bundles: one hosted directory per object with `gas.cgs1`, `manifest.json` and `viz/manifest_v2.json`
(gzip-only cubes), and no precomputed sightline library (`n` and `nRays` are 0; sightlines and 2D maps come from the hosted cells).
A new family is one entry per object in `portals/ism/data/galaxies.json` (`list`, mirrored in `DATA.galaxies` of `portals/ism/index.html`)
and in `ui/src/data/catalog_901.json` (with `cells` and `provenance`: family, code, physics, time, paper, licence), plus the registry record
with its `bundles`. `scripts/tests/test_ism_portal_the_well.py` and the atlas parity tests in `crates/cgs-core/src/atlas.rs` check that they agree.

## Retiring a dataset

Move its record from `datasets` to `retired_datasets` (keep `id`, `scale`, `suite`, `hf_repos`; add `retired`, `reason`, `decisions`), remove its
catalog and portal entries, and say so in `USEOFDATA.md` and on its card. The gate fails while a retired record still has catalog objects.
The hosted files are not deleted. The six `ism-atlas-3d` presets were retired this way on 2026-12-21.

## Rollback

`upload_viz_object.py` saved the manifest that was live before the upload in `originals/<repo>/<object>/manifest_v2.json`.
Put it back with `python scripts/upload_viz_object.py --restore --repo tanmay-starslab/R --object OBJ --originals originals`.
Keep the originals directory until the new manifest has passed step 10. New files are named by content hash, so the old
manifest keeps working against the files it names.

## Tests

`scripts/tests/test_dataset_conformance.py` breaks a manifest, drops a gzip, flips a sha256, removes a registry record and more;
each must fail. The tiny fixture is rebuilt with `scripts/tests/fixtures/conformance/build_fixture.py`.
