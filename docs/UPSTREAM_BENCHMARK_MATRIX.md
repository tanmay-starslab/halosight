# Live Upstream Toolkit & Hosted Raycast Verification Matrix (`sc021`)

Strictly measured live-server verification and latency benchmark against `cgs-server` on `sc021` (`http://127.0.0.1:8790`) at commit `38ce582e`.

- **Measured At (UTC):** `2026-12-08T10:28:37.774963+00:00`
- **Server Engine / Version:** `cgs-core-rust` `v0.8.2`
- **Host Python Environment:** `mamba` Python `3.12.9` (`6/56` packages installed; 0/7 managed `uv` env locks installed on host)
- **Harness Command:**
  ```bash
  python3 scripts/verify_live_upstream_matrix.py \
      --base-url http://127.0.0.1:8790 \
      --json-out /tmp/cgs/w165c_live_report.json
  ```
- **Overall Verdict:** `PASS` (`46/46` toolkit `/status` 200 OK, `35/35` `uv`-managed 200 OK, `8/8` compiled binary probes 200 OK, `18/18` representative `/run` 200 OK, `1/1` live `real_upstream` execution 200 OK, SSRF prefix confinement `400` verified)

## 1. Core & Environment Telemetry

| Endpoint | HTTP | Latency (ms) | Encoding | Wire / Decoded (B) | Gzip Savings | Key Telemetry |
| --- | ---: | ---: | --- | --- | ---: | --- |
| `GET /api/health` | 200 | 11.63 | `gzip` | 111 / 115 | 3.48% | `cgs-core-rust` `v0.8.2` |
| `GET /api/backends/status` | 200 | 121.10 | `gzip` | 3,505 / 31,879 | 89.01% | `46` toolkits, `56` pkgs (`6` installed), `8/8` binary toolkits probed |
| `GET /api/envs` | 200 | 8.25 | `gzip` | 1,327 / 6,353 | 79.11% | `7` locked `uv` groups (`401` locked pkgs; `92.6 GiB` free) |

Installed host Python packages detected by `/api/backends/status`: `yt 4.4.0`, `trident 1.4.2`, `illustris_python 1.1.1` (`arepo-sublink`), `astropy 6.1.3`, `scipy 1.14.1`.

Managed `uv` environment groups reported by `/api/envs`: `cgm` (143 locked), `sed` (45), `dyn` (101), `jax` (60), `ppxf` (18), `radex` (11), `cigale` (23).

## 2. Hosted Sightline & `#2172` `POST /api/hosted/raycast` Verification

Target public Hugging Face dataset: `https://huggingface.co/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/342447` (object `cgm-342447`).

| Probe | HTTP | Latency (ms) | Encoding | Wire / Decoded (B) | Gzip Savings | Cache / Provenance / Notes |
| --- | ---: | ---: | --- | --- | ---: | --- |
| `GET /api/hosted/catalog` | 200 | 64.70 | `gzip` | 168,798 / 1,069,309 | 84.21% | `x-cgs-cache: HIT` (1.07 MB catalog compressed to 168.8 KB) |
| `GET /api/hosted/spectrum` (`b=0.25`) | 200 | 131.05 | `gzip` | 52,326 / 422,165 | 87.61% | `x-cgs-cache: HIT` (422.2 KB spectrum compressed to 52.3 KB) |
| `POST /api/hosted/raycast` (live lookup) | 404 | 304.11 | `gzip` | 347 / 806 | 56.95% | `hosted_option_b_unavailable` (`available: false`, checked `4` Option B `.cgs1` URLs; `provenance: analytical_preview`) |
| `POST /api/hosted/raycast` (`prefer_local: true`) | 404 | 1.20 | `gzip` | 342 / 798 | 57.14% | Offline SSD cache-only check (`1.2 ms`, zero network I/O) |
| `POST /api/hosted/raycast` (SSRF test) | 400 | 0.66 | `gzip` | 114 / 105 | -8.57% | Rejects non-`HF_ALLOWED_PREFIX` `bundle_url` (`https://evil.example.com/gas.cgs1`) with HTTP 400 |

> **Option B Bundle Status:** No `.cgs1` Option B gas bundle is published on Hugging Face yet for `cgm-342447`, so `POST /api/hosted/raycast` returns its structured HTTP `404` `HostedRayCastUnavailable` fallback payload (`source: "hosted_option_b_unavailable"`) with the 4 checked HF candidate URLs. Gated datasets (e.g., `cgm-atlas`) cleanly return HTTP `502` with an explicit `HF_TOKEN` configuration hint.

## 3. Representative `/api/toolkits/<id>/run` & Live `/upstream` Execution Benchmarks

- **Default `/run` Latency (18 toolkits — all 8 compiled binary + 10 `uv`-managed):** min `1.94 ms`, median `10.13 ms`, p95 `28.31 ms`, max `154.59 ms`.
- **Gzip Compression:** `18/18` responses gzip-compressed (`52.3%`–`78.0%` wire reduction).
- **Live `real_upstream` Execution:** `POST /api/toolkits/trident-yt/upstream` executed real upstream `yt 4.4.0` + `trident 1.4.2` end-to-end in `6,330.02 ms` (`200 OK`, `60.42%` gzip savings).

| Endpoint | Class | HTTP | Latency (ms) | Wire / Decoded (B) | Gzip Savings | Provenance | Reported Engine |
| --- | --- | ---: | ---: | --- | ---: | --- | --- |
| `POST /api/toolkits/trident-yt/run` | `uv` | 200 | 12.18 | 47,628 / 119,502 | 60.14% | `analytical_preview` | `Analytical Preview (cgs-core::trident_yt_toolkit)` |
| `POST /api/toolkits/ramses/run` | `uv` | 200 | 2.92 | 13,573 / 38,095 | 64.37% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/arepo-sublink/run` | `uv` | 200 | 2.92 | 14,256 / 44,936 | 68.27% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/cloudy/run` | `binary` | 200 | 1.94 | 10,394 / 28,983 | 64.14% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/vpfit/run` | `binary` | 200 | 7.04 | 38,002 / 94,304 | 59.70% | `analytical_preview` | `Analytical Preview (cgs-core::vpfit_toolkit)` |
| `POST /api/toolkits/skirt/run` | `binary` | 200 | 13.64 | 74,497 / 192,235 | 61.25% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/galfit/run` | `uv+binary` | 200 | 28.31 | 116,380 / 243,769 | 52.26% | `analytical_preview` | `Analytical Preview (cgs-core::galfit_toolkit)` |
| `POST /api/toolkits/rascas/run` | `binary` | 200 | 9.01 | 25,775 / 58,750 | 56.13% | `analytical_preview` | `rust_native_rascas_colt_mcrt` |
| `POST /api/toolkits/rockstar/run` | `uv+binary` | 200 | 22.30 | 95,488 / 274,265 | 65.18% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/thor/run` | `binary` | 200 | 11.26 | 6,653 / 30,206 | 77.97% | `analytical_preview` | `halosight-rust-thor-mcrt` |
| `POST /api/toolkits/xspec/run` | `binary` | 200 | 11.93 | 20,792 / 61,734 | 66.32% | `analytical_preview` | `Analytical Preview (cgs-core::xspec_toolkit)` |
| `POST /api/toolkits/camb-class/run` | `uv` | 200 | 6.21 | 29,736 / 97,491 | 69.50% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/cigale/run` | `uv` | 200 | 7.08 | 38,391 / 145,654 | 73.64% | `analytical_preview` | `Analytical Preview (cgs-core::cigale_toolkit)` |
| `POST /api/toolkits/colossus/run` | `uv` | 200 | 6.21 | 26,815 / 80,948 | 66.87% | `analytical_preview` | `cgs-core::colossus_toolkit (Rust Analytical Preview)` |
| `POST /api/toolkits/emcee-dynesty/run` | `uv` | 200 | 16.74 | 39,631 / 97,926 | 59.53% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/linetools/run` | `uv` | 200 | 13.87 | 72,467 / 257,349 | 71.84% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/pyigm/run` | `uv` | 200 | 3.41 | 14,656 / 46,720 | 68.63% | `analytical_preview` | `native_rust` |
| `POST /api/toolkits/radex/run` | `uv` | 200 | 154.59 | 4,498 / 10,603 | 57.58% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/trident-yt/upstream` | `uv+upstream` | 200 | 6330.02 | 54,872 / 138,648 | 60.42% | `real_upstream` | `upstream_yt+trident (yt 4.4.0, trident 1.4.2)` |

## 4. Full 46-Toolkit `/api/toolkits/<id>/status` Matrix (35 `uv`-Managed + 8 Compiled Binary Probes)

- **HTTP 200 OK:** `46/46` (`100%`), **Gzip:** `46/46` (`100%`).
- **`uv`-Managed Upstream Toolkits:** `35/35` HTTP 200 OK.
- **Compiled Binary Probes (`cloudy`, `galfit`, `rascas`, `rockstar`, `skirt`, `thor`, `vpfit`, `xspec`):** `8/8` HTTP 200 OK (all 8 binaries absent on `sc021`, falling back cleanly to native Rust `analytical_preview`).
- **Provenance Split:** `4/46` `real_upstream` ready (`arepo-sublink`, `powderday`, `ramses`, `trident-yt`), `42/46` `analytical_preview`.
- **Status Latency:** min `0.55 ms`, median `97.90 ms`, p95 `578.48 ms`, max `1152.44 ms`.

| Toolkit | `uv`-Managed | Compiled Binary | `env_group` | HTTP | Latency (ms) | Wire / Decoded (B) | Gzip Savings | Provenance |
| --- | :---: | :---: | --- | ---: | ---: | --- | ---: | --- |
| `agama` | yes | no | — | 200 | 243.34 | 242 / 373 | 35.12% | `analytical_preview` |
| `arepo-sublink` | yes | no | — | 200 | 578.48 | 273 / 451 | 39.47% | `real_upstream` |
| `athena` | no | no | — | 200 | 0.90 | 302 / 565 | 46.55% | `analytical_preview` |
| `bagpipes` | yes | no | — | 200 | 91.80 | 166 / 219 | 24.20% | `analytical_preview` |
| `camb-class` | yes | no | `dyn` | 200 | 93.93 | 217 / 365 | 40.55% | `analytical_preview` |
| `cigale` | yes | no | `cigale` | 200 | 86.79 | 153 / 261 | 41.38% | `analytical_preview` |
| `cloudy` | no | yes | — | 200 | 1.14 | 227 / 305 | 25.57% | `analytical_preview` |
| `colossus` | yes | no | `cgm` | 200 | 96.55 | 223 / 355 | 37.18% | `analytical_preview` |
| `dsps` | yes | no | — | 200 | 46.93 | 233 / 373 | 37.53% | `analytical_preview` |
| `eazy-sextractor` | yes | no | — | 200 | 94.33 | 200 / 451 | 55.65% | `analytical_preview` |
| `emcee-dynesty` | yes | no | — | 200 | 847.34 | 259 / 468 | 44.66% | `analytical_preview` |
| `enzo-grackle` | no | no | — | 200 | 0.83 | 202 / 344 | 41.28% | `analytical_preview` |
| `galapy` | yes | no | — | 200 | 0.55 | 292 / 511 | 42.86% | `analytical_preview` |
| `galax` | yes | no | — | 200 | 243.54 | 252 / 505 | 50.10% | `analytical_preview` |
| `galfit` | yes | yes | — | 200 | 62.97 | 228 / 322 | 29.19% | `analytical_preview` |
| `galpy-gala` | yes | no | — | 200 | 462.61 | 194 / 320 | 39.38% | `analytical_preview` |
| `gizmo-fire` | yes | no | `cgm` | 200 | 93.08 | 249 / 540 | 53.89% | `analytical_preview` |
| `grizli` | yes | no | — | 200 | 169.58 | 234 / 371 | 36.93% | `analytical_preview` |
| `halotools` | yes | no | `dyn` | 200 | 96.78 | 211 / 356 | 40.73% | `analytical_preview` |
| `halox` | yes | no | — | 200 | 92.24 | 282 / 508 | 44.49% | `analytical_preview` |
| `lenstronomy` | yes | no | — | 200 | 108.54 | 248 / 431 | 42.46% | `analytical_preview` |
| `linetools` | yes | no | — | 200 | 92.94 | 253 / 418 | 39.47% | `analytical_preview` |
| `mesa` | no | no | `dyn` | 200 | 91.80 | 278 / 453 | 38.63% | `analytical_preview` |
| `msaexp` | yes | no | — | 200 | 196.68 | 228 / 331 | 31.12% | `analytical_preview` |
| `phoebe` | yes | no | — | 200 | 91.59 | 274 / 473 | 42.07% | `analytical_preview` |
| `pianistpy` | yes | no | — | 200 | 552.50 | 267 / 405 | 34.07% | `analytical_preview` |
| `powderday` | no | no | — | 200 | 107.69 | 267 / 463 | 42.33% | `real_upstream` |
| `ppxf` | yes | no | — | 200 | 123.45 | 218 / 279 | 21.86% | `analytical_preview` |
| `prospector` | yes | no | — | 200 | 184.27 | 194 / 318 | 38.99% | `analytical_preview` |
| `pyigm` | yes | no | `cgm` | 200 | 99.52 | 274 / 443 | 38.15% | `analytical_preview` |
| `pynbody-tangos` | yes | no | — | 200 | 380.38 | 168 / 273 | 38.46% | `analytical_preview` |
| `pyneb` | yes | no | — | 200 | 54.39 | 160 / 192 | 16.67% | `analytical_preview` |
| `radex` | yes | no | — | 200 | 47.04 | 245 / 480 | 48.96% | `analytical_preview` |
| `ramses` | yes | no | — | 200 | 107.99 | 284 / 531 | 46.52% | `real_upstream` |
| `rascas` | no | yes | — | 200 | 48.27 | 271 / 435 | 37.70% | `analytical_preview` |
| `rbcodes` | yes | no | — | 200 | 61.79 | 288 / 494 | 41.70% | `analytical_preview` |
| `rebound` | yes | no | `dyn` | 200 | 122.90 | 206 / 263 | 21.67% | `analytical_preview` |
| `rockstar` | yes | yes | `cgm` | 200 | 99.01 | 258 / 478 | 46.03% | `analytical_preview` |
| `skirt` | no | yes | — | 200 | 1.51 | 188 / 314 | 40.13% | `analytical_preview` |
| `smart` | no | no | — | 200 | 574.37 | 309 / 483 | 36.02% | `analytical_preview` |
| `swift` | yes | no | — | 200 | 123.44 | 192 / 384 | 50.00% | `analytical_preview` |
| `thor` | no | yes | — | 200 | 413.07 | 301 / 422 | 28.67% | `analytical_preview` |
| `trident-yt` | yes | no | — | 200 | 1152.44 | 201 / 330 | 39.09% | `real_upstream` |
| `voigtfit` | yes | no | — | 200 | 531.43 | 234 / 367 | 36.24% | `analytical_preview` |
| `vpfit` | no | yes | — | 200 | 1.17 | 402 / 690 | 41.74% | `analytical_preview` |
| `xspec` | no | yes | — | 200 | 389.56 | 162 / 241 | 32.78% | `analytical_preview` |
