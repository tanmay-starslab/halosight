# Third-Party Software & Asset Notices

HaloSight's first-party source code, documentation, and vector brand assets are licensed under the MIT License (see [LICENSE](LICENSE)). Scientific datasets, simulation snapshots, and embedded photoionization/emission lookup tables retain their upstream collaboration and citation terms (see [USEOFDATA.md](USEOFDATA.md)).

The third-party software packages, fonts, and bundled tools redistributed or incorporated into HaloSight source builds, Tauri desktop installers, and Docker/Apptainer containers keep their respective licenses and copyright notices below.

---

## 1. Bundled Portal JavaScript, CSS & Audio Assets (`portals/`)

### 1.1 Three.js (`0.172.0`)
- **Files:** [`three.core.min.js`](portals/learn/how-a-spectrum-is-made/vendor/three/three.core.min.js), [`three.module.min.js`](portals/learn/how-a-spectrum-is-made/vendor/three/three.module.min.js)
- **License file:** [portals/learn/how-a-spectrum-is-made/vendor/three/LICENSE](portals/learn/how-a-spectrum-is-made/vendor/three/LICENSE)
- **Upstream:** <https://github.com/mrdoob/three.js>
- **License:** MIT License (`Copyright © 2010-2024 three.js authors`, `SPDX-License-Identifier: MIT`)
- **Note on non-vendored portal importmaps:** `portals/{cgm,icm,igm,ism}/index.html`, `portals/local3d/index.html`, and `portals/unified3d/index.html` load `three@0.169.0` via a `cdn.jsdelivr.net` importmap pinned with `sha384` Subresource Integrity hashes (not vendored in `vendor/`).

### 1.2 KaTeX (`0.16.47`)
- **Files:** [`katex.css`](portals/learn/how-a-spectrum-is-made/vendor/katex/katex.css) (subset trimmed to the 5 bundled `.woff2` faces under `portals/learn/how-a-spectrum-is-made/vendor/katex/fonts/`: `KaTeX_Caligraphic-Regular.woff2`, `KaTeX_Main-Regular.woff2`, `KaTeX_Math-Italic.woff2`, `KaTeX_Size1-Regular.woff2`, `KaTeX_Size3-Regular.woff2`)
- **License file:** [portals/learn/how-a-spectrum-is-made/vendor/katex/LICENSE](portals/learn/how-a-spectrum-is-made/vendor/katex/LICENSE)
- **Upstream:** <https://github.com/KaTeX/KaTeX>
- **License:** MIT License (`Copyright (c) 2013-2020 Khan Academy and other contributors`)

### 1.3 uisfx (`0.4.0`)
- **Upstream:** <https://github.com/romainsimon/uisfx>
- **License:** Code (`uisfx.js`) is MIT (`Copyright (c) 2026 Yuki Capital`); audio recipes are CC0-1.0 Universal Public Domain Dedication.
- **Bundled copies (`portals/{cgm,icm,igm,ism}/vendor/uisfx/`):**
  - `cgm`: [portals/cgm/vendor/uisfx/LICENSE](portals/cgm/vendor/uisfx/LICENSE), [portals/cgm/vendor/uisfx/LICENSE-AUDIO](portals/cgm/vendor/uisfx/LICENSE-AUDIO), [`README.md`](portals/cgm/vendor/uisfx/README.md)
  - `icm`: [portals/icm/vendor/uisfx/LICENSE](portals/icm/vendor/uisfx/LICENSE), [portals/icm/vendor/uisfx/LICENSE-AUDIO](portals/icm/vendor/uisfx/LICENSE-AUDIO), [`README.md`](portals/icm/vendor/uisfx/README.md)
  - `igm`: [portals/igm/vendor/uisfx/LICENSE](portals/igm/vendor/uisfx/LICENSE), [portals/igm/vendor/uisfx/LICENSE-AUDIO](portals/igm/vendor/uisfx/LICENSE-AUDIO), [`README.md`](portals/igm/vendor/uisfx/README.md)
  - `ism`: [portals/ism/vendor/uisfx/LICENSE](portals/ism/vendor/uisfx/LICENSE), [portals/ism/vendor/uisfx/LICENSE-AUDIO](portals/ism/vendor/uisfx/LICENSE-AUDIO), [`README.md`](portals/ism/vendor/uisfx/README.md)

### 1.4 Story Ambient Music (`portals/learn/how-a-spectrum-is-made/`)
- **Files:** [`sound.js`](portals/learn/how-a-spectrum-is-made/js/ui/sound.js), [`music.json`](portals/learn/how-a-spectrum-is-made/media/music.json)
- **License file:** [portals/learn/how-a-spectrum-is-made/media/MUSIC_LICENSE.txt](portals/learn/how-a-spectrum-is-made/media/MUSIC_LICENSE.txt)
- **License:** First-party procedural Web Audio API synthesis (`CC0-1.0` for synthesized audio output; `MIT` for `js/ui/sound.js`). No external or pre-recorded audio files are bundled.

---

## 2. Self-Hosted Fonts, Vector Glyphs & Zero-Google-Fonts CSP Privacy Note

All portal and desktop/web UI webfont subsets are self-hosted locally with zero external CDN requests under the **SIL Open Font License, Version 1.1** (`OFL.txt` bundled beside each font set):

1. **Plus Jakarta Sans** & **JetBrains Mono** (desktop/web UI: `ui/src/assets/fonts/{plus-jakarta-sans-*,jetbrains-mono-*}.woff2`, imported by [`ui/src/styles/fonts.css`](ui/src/styles/fonts.css) into `ui/dist/`; the Latin subset of Plus Jakarta Sans is also copied unmodified to `portals/unified3d/fonts/` for the 3D page):
   - `Copyright 2020 The Plus Jakarta Sans Project Authors` (<https://github.com/tokotype/PlusJakartaSans>)
   - `Copyright 2020 The JetBrains Mono Project Authors` (<https://github.com/JetBrains/JetBrainsMono>)
   - License file (SIL OFL 1.1): [ui/src/assets/fonts/OFL.txt](ui/src/assets/fonts/OFL.txt), [portals/unified3d/fonts/OFL.txt](portals/unified3d/fonts/OFL.txt)
2. **Space Grotesk** & **JetBrains Mono** (portals: `portals/{cgm,icm,igm,ism}/fonts/{space-grotesk-*,jetbrains-mono-*}.woff2`; fetched 2026-11-11 from `fonts.gstatic.com` as unmodified Google Fonts variable-weight `.woff2` subsets — see [`portals/cgm/fonts/README.md`](portals/cgm/fonts/README.md)):
   - `Copyright 2020 The Space Grotesk Project Authors` (<https://github.com/floriankarsten/space-grotesk>)
   - `Copyright 2020 The JetBrains Mono Project Authors` (<https://github.com/JetBrains/JetBrainsMono>)
   - License files (SIL OFL 1.1): [portals/cgm/fonts/OFL.txt](portals/cgm/fonts/OFL.txt), [portals/icm/fonts/OFL.txt](portals/icm/fonts/OFL.txt), [portals/igm/fonts/OFL.txt](portals/igm/fonts/OFL.txt), [portals/ism/fonts/OFL.txt](portals/ism/fonts/OFL.txt)
3. **Newsreader** (`portals/{cgm,icm,igm,ism}/fonts/newsreader/newsreader-display-latin*.woff2`; static display instances built with `fontTools` 4.68 from `@fontsource-variable/newsreader` 5.3.0 per OFL §1 — see [`portals/cgm/fonts/newsreader/README.md`](portals/cgm/fonts/newsreader/README.md)):
   - `Copyright 2020 The Newsreader Project Authors` (<http://github.com/productiontype/Newsreader>)
   - License files (SIL OFL 1.1): [portals/cgm/fonts/newsreader/OFL.txt](portals/cgm/fonts/newsreader/OFL.txt), [portals/icm/fonts/newsreader/OFL.txt](portals/icm/fonts/newsreader/OFL.txt), [portals/igm/fonts/newsreader/OFL.txt](portals/igm/fonts/newsreader/OFL.txt), [portals/ism/fonts/newsreader/OFL.txt](portals/ism/fonts/newsreader/OFL.txt)
4. **Computer Modern Vector Glyph Outlines** ([`portals/shared/js/cm_font.js`](portals/shared/js/cm_font.js)):
   - Vector glyph outlines (`cmr10`, `cmmi10`, `cmsy10`, `cmex10`) extracted from Matplotlib's `mpl-data/fonts/ttf/cm*.ttf` for offline PDF/SVG/Canvas figure rendering. No separate font license file is bundled in-repo for these extracted glyph outlines.

### CSP & Zero-Google-Fonts Privacy Note
- Neither the desktop/web UI ([`ui/index.html`](ui/index.html)) nor the Tauri desktop shell ([`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json)) loads fonts from `fonts.googleapis.com` or `fonts.gstatic.com`.
- Both [`ui/index.html`](ui/index.html) (`<meta http-equiv="Content-Security-Policy">`) and [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json) (`app.security.csp`) enforce `default-src 'self' tauri:` and `font-src 'self' data: http://127.0.0.1:*`.
- [`crates/cgs-server/src/routes_hosted.rs`](crates/cgs-server/src/routes_hosted.rs) serves bundled `.woff2` fonts locally from `/portals/fonts/*` and sets `referrer-policy: same-origin` on portal HTML responses, [`crates/cgs-server/src/lib.rs`](crates/cgs-server/src/lib.rs) skips compression for `font/woff2` / `font/woff` and attaches `Referrer-Policy: no-referrer` on auth redirects, and [`crates/cgs-server/src/ai_workspace.rs`](crates/cgs-server/src/ai_workspace.rs) sets `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` on its OAuth callback page.

---

## 3. Bundled Scientific Lookup Tables & Atomic Data (`crates/cgs-core/data/`, `portals/*/data/`)

Full scientific citations, DOIs, quantization details, and upstream data-use terms are documented in [USEOFDATA.md](USEOFDATA.md). Note that no upstream license text files are bundled for CLOUDY or STScI COS LSFs:

- **CLOUDY `c17.03` (FG11 UVB) Lookup Tables:**
  - Ionization fractions: [`crates/cgs-core/data/cloudy_ions_16.bin`](crates/cgs-core/data/cloudy_ions_16.bin), [`crates/cgs-core/data/cloudy_ions_meta.json`](crates/cgs-core/data/cloudy_ions_meta.json)
  - Volume emissivity (`z = 0`): [`crates/cgs-core/data/cloudy_emissivity_z0.bin`](crates/cgs-core/data/cloudy_emissivity_z0.bin), [`crates/cgs-core/data/cloudy_emissivity_meta.json`](crates/cgs-core/data/cloudy_emissivity_meta.json) (also mirrored in `portals/{cgm,icm,igm,ism}/data/cloudy_emissivity_*`)
- **CLOUDY `c23.01` (FG20 UVB) Lookup Tables:**
  - Ionization fractions: [`crates/cgs-core/data/cloudy_ions_16_c23_fg20.bin`](crates/cgs-core/data/cloudy_ions_16_c23_fg20.bin), [`crates/cgs-core/data/cloudy_ions_extra_c23_fg20.bin`](crates/cgs-core/data/cloudy_ions_extra_c23_fg20.bin), [`crates/cgs-core/data/cloudy_ions_c23_fg20_meta.json`](crates/cgs-core/data/cloudy_ions_c23_fg20_meta.json), [`crates/cgs-core/data/cloudy_stages_c23_fg20.bin.gz`](crates/cgs-core/data/cloudy_stages_c23_fg20.bin.gz), [`crates/cgs-core/data/cloudy_stages_c23_fg20_meta.json`](crates/cgs-core/data/cloudy_stages_c23_fg20_meta.json)
  - Solar abundances copied from `data/abundances/solar_GASS10.abn`: [`crates/cgs-core/data/solar_abundances_gass10.tsv`](crates/cgs-core/data/solar_abundances_gass10.tsv)
- **HST/COS Theoretical FUV Line Spread Functions:**
  - [`crates/cgs-core/data/cos_lsf/README.md`](crates/cgs-core/data/cos_lsf/README.md), [`G130M_1291_LP4.txt`](crates/cgs-core/data/cos_lsf/G130M_1291_LP4.txt), [`G160M_1611_LP4.txt`](crates/cgs-core/data/cos_lsf/G160M_1611_LP4.txt) (derived from STScI `aa_LSFTable_{G130M_1291,G160M_1611}_LP4_cn.dat`)
- **Atomic Transition Constants (Morton 2003, Verner et al. 1996, NIST ASD):**
  - Transition wavelengths, oscillator strengths, and damping constants are compiled in [`crates/cgs-core/src/ionization.rs`](crates/cgs-core/src/ionization.rs) (`ION_SPECS`, with `FeXVII` 15.014 Å `f_osc = 2.31` and `gamma_s = 2.28e13` from the NIST Atomic Spectra Database; see [`docs/VALIDATION_THOR_SALSA.md`](docs/VALIDATION_THOR_SALSA.md)), mirrored in [`python/cgs_client/cgs_client/atomic_data.py`](python/cgs_client/cgs_client/atomic_data.py) and [`ui/src/lib/lineListOverlay.ts`](ui/src/lib/lineListOverlay.ts).
- **HaloSight Line List (`halosight-v1`):**
  - [`crates/cgs-core/data/lines_halosight_v1.tsv`](crates/cgs-core/data/lines_halosight_v1.tsv) (320 lines, one source row per line) is generated by [`scripts/build_line_catalog.py`](scripts/build_line_catalog.py) and read by [`crates/cgs-core/src/line_catalog.rs`](crates/cgs-core/src/line_catalog.rs). Its values are copied from Morton (2003, ApJS 149, 205) Table 2, read from the copy distributed with `linetools` 0.3.2 (BSD-3-Clause, [`LINETOOLS_LICENSE.txt`](crates/cgs-core/tests/data/line_catalog/LINETOOLS_LICENSE.txt)); from Verner, Verner & Ferland (1996, ADNDT 64, 1) Table 1 (`atom1.dat` from the authors' site); and from three saved NIST Atomic Spectra Database 5.12 query outputs retrieved 2026-12-22 ([H I](crates/cgs-core/tests/data/line_catalog/nist_asd_H_I_912.3_912.72.tsv), [O I](crates/cgs-core/tests/data/line_catalog/nist_asd_O_I_921.5_922.5.tsv), [Fe XVII](crates/cgs-core/tests/data/line_catalog/nist_asd_Fe_XVII_14.9_15.1.tsv)). Neither the Morton nor the Verner table is bundled.
  - The atomic masses in that file are the `atomic_mass` values of Trident 1.4.2 `trident/ion_balance.py` (the same values `ION_SPECS` uses).
- **Trident and temet Line Lists (comparison fixtures):**
  - [`trident_lines_v1.4.2.txt`](crates/cgs-core/tests/data/line_catalog/trident_lines_v1.4.2.txt) is Trident 1.4.2 `trident/data/line_lists/lines.txt` (commit `3f69ad7`), unmodified. Copyright (c) 2015-, Trident Development Team, Modified BSD License ([`TRIDENT_LICENSE.txt`](crates/cgs-core/tests/data/line_catalog/TRIDENT_LICENSE.txt)):

    > Copyright (c) 2015-, Trident Development Team
    >
    > All rights reserved.
    >
    > Redistribution and use in source and binary forms, with or without
    > modification, are permitted provided that the following conditions are met:
    >
    > Redistributions of source code must retain the above copyright notice, this
    > list of conditions and the following disclaimer.
    >
    > Redistributions in binary form must reproduce the above copyright notice, this
    > list of conditions and the following disclaimer in the documentation and/or
    > other materials provided with the distribution.
    >
    > Neither the name of the Trident Development Team nor the names of its
    > contributors may be used to endorse or promote products derived from this
    > software without specific prior written permission.
    >
    > THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
    > ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
    > WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
    > DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE
    > FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
    > DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
    > SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
    > CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
    > OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
    > OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

  - [`temet_lines_v0.9.3.tsv`](crates/cgs-core/tests/data/line_catalog/temet_lines_v0.9.3.tsv) is extracted from the `lines` dictionary of temet 0.9.3 `temet/spectra/util.py` (commit `d2a32d3`). Copyright (c) 2026 Dylan Nelson, MIT License ([`TEMET_LICENSE.txt`](crates/cgs-core/tests/data/line_catalog/TEMET_LICENSE.txt)).
  - Both files are read only by [`crates/cgs-core/tests/line_catalog.rs`](crates/cgs-core/tests/line_catalog.rs), which lists where they differ from the HaloSight list ([`disagreements_v1.tsv`](crates/cgs-core/tests/data/line_catalog/disagreements_v1.tsv)). No wavelength, oscillator strength or damping constant of the HaloSight list is taken from them. [`crates/cgs-core/src/io/trident.rs`](crates/cgs-core/src/io/trident.rs) is a first-party Rust LightRay importer, and [`crates/cgs-core/src/io/temet_spectra.rs`](crates/cgs-core/src/io/temet_spectra.rs) (`SALSA_LINES`) stores Morton (2003) / `temet/spectra/util.py` constants. Optional `trident` is only fetched on demand into a user-installed `uv` environment via [`toolkits/envs/cgm/pyproject.toml`](toolkits/envs/cgm/pyproject.toml).
---

## 4. Web Frontend Dependencies (`ui/package.json`, `ui/package-lock.json`)

Production runtime dependencies bundled into `ui/dist/` (shipped in Tauri desktop installers, Docker, and Apptainer images):

| Package | Resolved Version | License | Purpose |
| :--- | :--- | :--- | :--- |
| `@xterm/xterm` | `6.0.0` | MIT | Embedded interactive terminal drawer |
| `@xterm/addon-fit` | `0.11.0` | MIT | Terminal viewport auto-resize addon |

Build- and test-time `devDependencies` (not shipped in runtime bundles; exact resolved versions in [`ui/package-lock.json`](ui/package-lock.json)):
- `esbuild` `0.28.2` (MIT)
- `happy-dom` `21.0.4` (MIT)
- `typescript` `7.0.2` (Apache-2.0)
- `vite` `8.4.1` (MIT)

Across all 101 locked packages in [`ui/package-lock.json`](ui/package-lock.json), declared licenses are `MIT`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `Apache-2.0`, and `MPL-2.0` (`lightningcss` dev-only transitive dependency of `vite`). Production packages are verified in CI against the permissive license allow-list.

---

## 5. Bundled `uv` Environment Manager (`toolkits/envs/uv-pins.txt`, `scripts/fetch_uv.sh`)

Desktop releases (`.github/workflows/release.yml`) and Docker/Apptainer container images (`/usr/local/bin/uv`) redistribute the pinned, SHA-256-verified **`uv`** (`0.12.19`) binary archive configured in [`toolkits/envs/uv-pins.txt`](toolkits/envs/uv-pins.txt) and [`scripts/fetch_uv.sh`](scripts/fetch_uv.sh):

- **Project:** `uv` — <https://github.com/astral-sh/uv>
- **Copyright:** Astral Software Inc.
- **License:** Dual-licensed under **Apache-2.0 OR MIT** (`SPDX-License-Identifier: Apache-2.0 OR MIT`). Users redistributing HaloSight desktop installers or container images must preserve this Apache-2.0 / MIT notice for `uv`.

---

## 6. Rust Workspace & Tauri Desktop Dependencies (`Cargo.lock`, `src-tauri/Cargo.lock`, `deny.toml`)

Exact crate versions, registries, and checksums are recorded in the workspace lockfile ([`Cargo.lock`](Cargo.lock)) and desktop shell lockfile ([`src-tauri/Cargo.lock`](src-tauri/Cargo.lock)), audited in CI by `cargo-deny` using [`deny.toml`](deny.toml):

- **Workspace ([`Cargo.toml`](Cargo.toml), [`Cargo.lock`](Cargo.lock)):** 294 packages (3 local workspace crates: `cgs-core`, `cgs-server`, `cgs-cli`, plus 291 external crates.io crates).
- **Tauri Desktop Shell ([`src-tauri/Cargo.toml`](src-tauri/Cargo.toml), [`src-tauri/Cargo.lock`](src-tauri/Cargo.lock)):** 572 packages (`halosight-desktop`, local path crates `cgs-core` and `cgs-server`, plus 569 external crates.io crates).
- **License expressions verified in lockfiles:**
  - **Permissive:** `MIT`, `Apache-2.0`, `Apache-2.0 WITH LLVM-exception`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `Zlib`, `0BSD`, `Unlicense`, `BSL-1.0`, `CC0-1.0`, `MIT-0`, `Unicode-3.0` (`icu_*`, `litemap`, `potential_utf`, `tinystr`, `unicode-ident`, `writeable`, `yoke`, `yoke-derive`, `zerofrom`, `zerofrom-derive`, `zerotrie`, `zerovec`, `zerovec-derive`), and `CDLA-Permissive-2.0` (`webpki-roots`, `webpki-root-certs`).
  - **Weak-copyleft / disjunctive:** `MPL-2.0` in `src-tauri` desktop dependencies (`cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, `selectors`), and `LGPL-2.1-or-later` only as a disjunctive option in `r-efi` (`MIT OR Apache-2.0 OR LGPL-2.1-or-later`, where `MIT` / `Apache-2.0` applies).

---

## 7. Python SDK, Managed `uv` Lockfiles & Container Runtime Packages

- **Python Client SDK ([`python/cgs_client/pyproject.toml`](python/cgs_client/pyproject.toml)):** `cgs-client` `0.9.4`, licensed under `MIT`, with zero mandatory runtime dependencies (`dependencies = []`; optional `numpy>=1.22` extra and `dev` extras `pytest>=7.0`, `numpy>=1.22`, `h5py>=3.8`).
- **Managed `uv` Toolkit Lockfiles (optional, not bundled in source/installers; resolved on demand by `uv` from PyPI/git):**
  - [`toolkits/envs/cgm/pyproject.toml`](toolkits/envs/cgm/pyproject.toml) / [`toolkits/envs/cgm/uv.lock`](toolkits/envs/cgm/uv.lock) (144 locked packages)
  - [`toolkits/envs/cigale/pyproject.toml`](toolkits/envs/cigale/pyproject.toml) / [`toolkits/envs/cigale/uv.lock`](toolkits/envs/cigale/uv.lock) (24 locked packages)
  - [`toolkits/envs/dyn/pyproject.toml`](toolkits/envs/dyn/pyproject.toml) / [`toolkits/envs/dyn/uv.lock`](toolkits/envs/dyn/uv.lock) (102 locked packages)
  - [`toolkits/envs/jax/pyproject.toml`](toolkits/envs/jax/pyproject.toml) / [`toolkits/envs/jax/uv.lock`](toolkits/envs/jax/uv.lock) (61 locked packages)
  - [`toolkits/envs/ppxf/pyproject.toml`](toolkits/envs/ppxf/pyproject.toml) / [`toolkits/envs/ppxf/uv.lock`](toolkits/envs/ppxf/uv.lock) (19 locked packages)
  - [`toolkits/envs/radex/pyproject.toml`](toolkits/envs/radex/pyproject.toml) / [`toolkits/envs/radex/uv.lock`](toolkits/envs/radex/uv.lock) (12 locked packages)
  - [`toolkits/envs/sed/pyproject.toml`](toolkits/envs/sed/pyproject.toml) / [`toolkits/envs/sed/uv.lock`](toolkits/envs/sed/uv.lock) (55 locked packages)
- **Container Runtime Python Packages ([`Dockerfile`](Dockerfile), [`packaging/halosight.def`](packaging/halosight.def)):**
  - Debian Bookworm slim base packages (`ca-certificates`, `curl`, `python3`, `python3-venv`) and pinned scientific Python wheels: `numpy==2.4.6`, `h5py==3.16.0`, `scipy==1.17.1`, and `yt==4.4.4` (all BSD-3-Clause).
- **Optional Browser-Loaded Features (not bundled in this repository):**
  - WebLLM (`@mlc-ai/web-llm`, Apache-2.0) ES module via `cdn.jsdelivr.net` (SRI-verified in [`portals/shared/js/chat.js`](portals/shared/js/chat.js)), `Qwen2.5-1.5B-Instruct` weights (Apache-2.0) via `huggingface.co`, and the MLC WebGPU WASM model library via `raw.githubusercontent.com`, loaded only when explicitly activated by the user.
  - MediaPipe Face Landmarker / Gesture Recognizer (Apache-2.0), loaded only when explicitly activated by the user (and proxied on demand by [`crates/cgs-server/src/routes_hosted.rs`](crates/cgs-server/src/routes_hosted.rs) from `https://galaxies.tanmaysingh.uk/vendor/mediapipe` when not locally cached).

---

## 8. Standard License Texts

### MIT License (`LICENSE`, Three.js, KaTeX, uisfx, `@xterm/*`, `uv` MIT option)

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Apache License, Version 2.0 (`uv` Apache-2.0 option, Rust Apache-2.0 crates, TypeScript)

```text
Licensed under the Apache License, Version 2.0 (the "License");
you may not use these files except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

### SIL Open Font License, Version 1.1 (Plus Jakarta Sans, Space Grotesk, JetBrains Mono, Newsreader)

The full SIL Open Font License 1.1 text and per-font copyright lines are bundled with the font files in [ui/src/assets/fonts/OFL.txt](ui/src/assets/fonts/OFL.txt), [portals/cgm/fonts/OFL.txt](portals/cgm/fonts/OFL.txt), and [portals/cgm/fonts/newsreader/OFL.txt](portals/cgm/fonts/newsreader/OFL.txt) (and mirrored under `portals/{icm,igm,ism}/fonts/`, also available at <https://scripts.sil.org/OFL>).
