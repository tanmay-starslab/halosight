Reference from the CGM Atlas (tanmay-starslab/cgm-atlas e8f7ccd, `docs/tng50/js`): `atlas_final.frag` is the final raymarch fragment
shader of its viewer (made with `dump_shader.mjs`), `atlas_defaults.json` its makeMaterial uniform defaults, `atlas_constants.txt` its
star / LOD constants, `ref_*.png` the frames that shader draws for the synthetic cubes of `scripts/e2e_atlas_parity.py`
(`--update-reference` rebuilds them). Refresh only when the Atlas viewer changes on purpose.
