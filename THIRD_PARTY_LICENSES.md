# Third-Party Software & Asset Notices

HaloSight's first-party source code, documentation, and vector brand assets are licensed under the MIT License (see [LICENSE](LICENSE)). Scientific datasets, simulation snapshots, and embedded photoionization/emission lookup tables retain their upstream collaboration and citation terms (see [USEOFDATA.md](USEOFDATA.md)).

The third-party software packages, fonts, and bundled tools redistributed or incorporated into HaloSight source builds, Tauri desktop installers, and Docker/Apptainer containers keep their respective licenses and copyright notices below.

---

## 1. Portal JavaScript, CSS & Audio Assets (`portals/`)

### 1.1 Three.js (`0.172.0`)
- **Files:** `portals/learn/how-a-spectrum-is-made/vendor/three/three.core.min.js`, `portals/learn/how-a-spectrum-is-made/vendor/three/three.module.min.js`, `portals/learn/how-a-spectrum-is-made/vendor/three/LICENSE`
- **Upstream:** <https://github.com/mrdoob/three.js>
- **License:** MIT License (`Copyright 2010-2024 Three.js Authors`, `SPDX-License-Identifier: MIT`)

### 1.2 KaTeX (`0.16.47`)
- **Files:** `portals/learn/how-a-spectrum-is-made/vendor/katex/katex.css`, `portals/learn/how-a-spectrum-is-made/vendor/katex/LICENSE`, `portals/learn/how-a-spectrum-is-made/vendor/katex/fonts/*.woff2` (`KaTeX_Caligraphic-Regular`, `KaTeX_Main-Regular`, `KaTeX_Math-Italic`, `KaTeX_Size1-Regular`, `KaTeX_Size3-Regular`)
- **Upstream:** <https://github.com/KaTeX/KaTeX>
- **License:** MIT License (`Copyright (c) 2013-2020 Khan Academy and other contributors`; full text in `portals/learn/how-a-spectrum-is-made/vendor/katex/LICENSE`)

### 1.3 uisfx (`0.4.0`)
- **Files:** `portals/{cgm,icm,igm,ism}/vendor/uisfx/{uisfx.js,LICENSE,LICENSE-AUDIO,README.md}`
- **Upstream:** <https://github.com/romainsimon/uisfx>
- **License:**
  - Code (`uisfx.js`): MIT License (`Copyright (c) 2026 Yuki Capital`; full text in `vendor/uisfx/LICENSE`)
  - Audio recipes / assets: CC0-1.0 Universal Public Domain Dedication (`vendor/uisfx/LICENSE-AUDIO`)

### 1.4 Story Ambient Music (`portals/learn/how-a-spectrum-is-made/`)
- **Files:** `portals/learn/how-a-spectrum-is-made/js/ui/sound.js`, `portals/learn/how-a-spectrum-is-made/media/music.json`, `portals/learn/how-a-spectrum-is-made/media/MUSIC_LICENSE.txt`
- **License:** First-party procedural Web Audio API synthesis (`CC0-1.0` for synthesized audio output; `MIT` for `js/ui/sound.js`). No external or commercial audio recordings are bundled.

---

## 2. Self-Hosted Fonts (`portals/*/fonts/`, SIL Open Font License 1.1)

All webfont subsets are self-hosted with zero external CDN requests under the **SIL Open Font License, Version 1.1** (`OFL.txt` included alongside the font files):

1. **Space Grotesk** (`portals/{cgm,icm,igm,ism}/fonts/space-grotesk-*.woff2`)
   - Copyright 2020 The Space Grotesk Project Authors (<https://github.com/floriankarsten/space-grotesk>)
   - License: SIL OFL 1.1 (`portals/*/fonts/OFL.txt`)
2. **JetBrains Mono** (`portals/{cgm,icm,igm,ism}/fonts/jetbrains-mono-*.woff2`)
   - Copyright 2020 The JetBrains Mono Project Authors (<https://github.com/JetBrains/JetBrainsMono>)
   - License: SIL OFL 1.1 (`portals/*/fonts/OFL.txt`)
3. **Newsreader** (`portals/{cgm,icm,igm,ism}/fonts/newsreader/newsreader-display-latin*.woff2`)
   - Copyright 2020 The Newsreader Project Authors (<http://github.com/productiontype/Newsreader>), sourced from `@fontsource-variable/newsreader` 5.3.0 (Modified Version per OFL §1 static instancing/subsetting via `fontTools`)
   - License: SIL OFL 1.1 (`portals/*/fonts/newsreader/OFL.txt`)

---

## 3. Web Frontend Dependencies (`ui/package.json`, `ui/package-lock.json`, bundled into `ui/dist/`)

Production runtime packages bundled into `ui/dist/` (shipped in Tauri desktop installers, Docker, and Apptainer images):

| Package | Version | License | Purpose |
| :--- | :--- | :--- | :--- |
| `@xterm/xterm` | `6.0.0` | MIT | Embedded interactive terminal drawer |
| `@xterm/addon-fit` | `0.11.0` | MIT | Terminal viewport auto-resize addon |

CI checks the production tree against an allow list of permissive licences (`security-audit` job); the Rust tree is checked by `cargo deny` (`deny.toml`).

Build-time `devDependencies` (not shipped in runtime bundles): `vite` (`6.4.6`, MIT), `esbuild` (`0.25.12`, MIT), `typescript` (`5.9.3`, Apache-2.0), and their transitive `ui/package-lock.json` tree (`MIT`, `ISC`, `BSD-3-Clause`, `Apache-2.0`).

---

## 4. Bundled `uv` Environment Manager (`scripts/fetch_uv.sh`, `toolkits/envs/uv-pins.txt`)

Desktop releases (`.github/workflows/release.yml`, bundled inside `toolkits/envs/`) and Docker/Apptainer container images (`/usr/local/bin/uv`) redistribute the pinned, SHA-256-verified **`uv`** (`0.12.19`) binary archive:

- **Project:** `uv` — <https://github.com/astral-sh/uv>
- **Copyright:** Astral Software Inc.
- **License:** Dual-licensed under **Apache-2.0 OR MIT** (`SPDX-License-Identifier: Apache-2.0 OR MIT`). Users redistributing HaloSight desktop installers or container images must preserve this Apache-2.0 / MIT notice for `uv`.

---

## 5. Rust Workspace & Tauri Desktop Dependencies (`Cargo.toml`, `crates/*/Cargo.toml`, `src-tauri/Cargo.toml`)

HaloSight's Rust engine (`cgs-core`, `cgs-server`, `cgs-cli`, 274 external workspace crates) and Tauri desktop shell (`halosight-desktop` in `src-tauri/`, 591 external crates) link against crates.io dependencies under the following licenses (verified via `cargo metadata`):

- **Permissive licenses:** `MIT`, `Apache-2.0`, `MIT OR Apache-2.0` (including `WITH LLVM-exception`), `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `Zlib`, `Unlicense`, `0BSD`, `BSL-1.0`, `CC0-1.0`, `MIT-0`, `Unicode-3.0` (`icu_*`), `CDLA-Permissive-2.0` (`webpki-roots`).
- **Weak-copyleft / dual-licensed crates:** `MPL-2.0` (Tauri Linux GTK/WebKit/tray bindings and transitive helpers; also `lightningcss`, a dev-only npm build dependency of vite 8 that is not shipped), and `LGPL-2.1-or-later` only as a disjunctive alternative in dual/triple-licensed crates (`MIT OR Apache-2.0 OR LGPL-2.1-or-later`, where the permissive `MIT` / `Apache-2.0` option applies).
- **Direct workspace dependencies:** `axum`, `tokio`, `tokio-util`, `tower`, `tower-http`, `http-body-util`, `reqwest`, `rayon`, `kiddo`, `serde`, `serde_json`, `thiserror`, `byteorder`, `bytes`, `flate2`, `zip`, `clap`, `sysinfo`, `tracing`, `tracing-subscriber`, `portable-pty`, `toml`, `libc`, and `tauri` / `tauri-build` / `tauri-plugin-updater` / `tauri-plugin-opener` / `getrandom` / `webkit2gtk` in `src-tauri`.

---

## 6. Container Runtime Python & System Packages (`Dockerfile`, `packaging/halosight.def`)

The Docker and Apptainer container images install Python 3 (`PSF-2.0`), Debian Bookworm base packages (`ca-certificates`, `curl`), and scientific Python libraries:

- `numpy` (BSD-3-Clause)
- `h5py` (BSD-3-Clause)
- `scipy` (BSD-3-Clause)
- `yt` (`>=4.3,<5`, BSD-3-Clause)

Optional browser-loaded features (not vendored in HaloSight): WebLLM / Qwen2.5-1.5B-Instruct weights (Apache-2.0) and MediaPipe Face Landmarker / Gesture Recognizer (Apache-2.0), downloaded directly by the user's browser only when explicitly enabled.

---

The UI loads no web fonts from Google or any other CDN: fonts are self-hosted (Section 2) and the Content Security Policy in `ui/index.html` and `src-tauri/tauri.conf.json` names no Google Fonts host.

## 7. Standard License Texts

### MIT License (Three.js, KaTeX, uisfx, @xterm/*, uv MIT option)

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

### Apache License, Version 2.0 (uv Apache-2.0 option, Rust Apache-2.0 crates, TypeScript)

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

### SIL Open Font License, Version 1.1 (Space Grotesk, JetBrains Mono, Newsreader)

The full SIL Open Font License 1.1 text and per-font copyright lines are bundled with the font files in `portals/{cgm,icm,igm,ism}/fonts/OFL.txt` and `portals/{cgm,icm,igm,ism}/fonts/newsreader/OFL.txt` (also available at <https://scripts.sil.org/OFL>).
