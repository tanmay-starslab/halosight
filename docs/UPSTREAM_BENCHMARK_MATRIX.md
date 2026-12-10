# Live Upstream Toolkit & Hosted Raycast Verification Matrix (`sc021`)

Strictly measured live-server verification and latency benchmark against `cgs-server` on `sc021` (`http://127.0.0.1:8790`), comparing the post-`#2201` Status-Probe TTL Cache build (`97e06427`) against the pre-`#2201` uncached baseline (`38ce582e`).

- **Latest Measurement (UTC):** `2026-12-08T12:58:11.727105+00:00` (commit `97e06427`, with `#2201` Status-Probe TTL Cache)
- **Pre-`#2201` Baseline (UTC):** `2026-12-08T10:28:37.774963+00:00` (commit `38ce582e`, uncached)
- **Server Engine / Version:** `cgs-core-rust` `v0.8.2`
- **Host Python Environment:** `mamba` Python `3.12.9` (`6/56` packages installed; 0/7 managed `uv` env locks installed on host)
- **Harness Command:**
  ```bash
  python3 scripts/verify_live_upstream_matrix.py \
      --base-url http://127.0.0.1:8790 \
      --json-out /tmp/cgs/w169c_live_report.json
  ```
- **Overall Verdict:** `PASS` (`46/46` toolkit `/status` 200 OK, `46/46` cold `MISS` -> `46/46` warm `HIT`, `/api/backends/status` `MISS -> HIT -> MISS` `?refresh=true` bypass verified, `35/35` `uv`-managed 200 OK, `8/8` compiled binary probes 200 OK, `18/18` representative `/run` 200 OK, `1/1` live `real_upstream` execution 200 OK, SSRF prefix confinement `400` verified)

## 1. Post-`#2201` Status-Probe TTL Cache Speedup (`38ce582e` vs `97e06427`)

PR `#2201` added a bounded 60-second TTL cache with `x-cgs-cache` (`MISS` / `HIT`) response headers and `?refresh=true` cache-bypass support on `/api/backends/status` and all 46 `/api/toolkits/<id>/status` endpoints.

| Benchmark Metric | Pre-`#2201` (`38ce582e`, uncached) | Post-`#2201` Cold (`97e06427`, `MISS`) | Post-`#2201` Warm (`97e06427`, `HIT`) | Warm Speedup vs Cold (`97e06427`) | Warm Speedup vs Pre-`#2201` (`38ce582e`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `GET /api/backends/status` | 121.10 ms | 127.13 ms (`?refresh=true`) | 1.65 ms | **77.05x** | **73.39x** |
| `GET /api/backends/status?refresh=true` (post-warm bypass) | — | 116.26 ms (`MISS`) | — | — | Bypass verified (`HIT` -> `MISS`) |
| 46x `/api/toolkits/<id>/status` — **median** | 97.90 ms | 93.09 ms | 0.94 ms | **99.03x** | **104.15x** |
| 46x `/api/toolkits/<id>/status` — **p95** | 578.48 ms | 366.47 ms | 1.00 ms | **366.47x** | **578.48x** |
| 46x `/api/toolkits/<id>/status` — **max** | 1,152.44 ms | 488.16 ms | 1.21 ms | **403.44x** | **952.43x** |
| 46x `/api/toolkits/<id>/status` — **total sweep (sum)** | 9,161.45 ms | 6,238.58 ms | 44.06 ms | **141.59x** | **207.93x** |

## 2. Core & Environment Telemetry (`97e06427`)

| Endpoint | HTTP | Latency (ms) | `x-cgs-cache` | Encoding | Wire / Decoded (B) | Gzip Savings | Key Telemetry |
| --- | ---: | ---: | :---: | --- | --- | ---: | --- |
| `GET /api/health` | 200 | 11.15 | — | `gzip` | 111 / 115 | 3.48% | `cgs-core-rust` `v0.8.2` |
| `GET /api/backends/status?refresh=true` (cold) | 200 | 127.13 | `MISS` | `gzip` | 3,504 / 31,879 | 89.01% | `46` toolkits, `56` pkgs (`6` installed), `8/8` binary toolkits probed |
| `GET /api/backends/status` (warm) | 200 | 1.65 | `HIT` | `gzip` | 3,502 / 31,878 | 89.01% | **77.05x** warm-cache speedup vs cold `MISS` |
| `GET /api/backends/status?refresh=true` (bypass) | 200 | 116.26 | `MISS` | `gzip` | 3,503 / 31,879 | 89.01% | Confirms `?refresh=true` bypasses populated TTL cache |
| `GET /api/envs` | 200 | 8.43 | — | `gzip` | 1,328 / 6,353 | 79.10% | `7` locked `uv` groups (`401` locked pkgs; `92.6 GiB` free) |

Installed host Python packages detected by `/api/backends/status`: `yt 4.4.0`, `trident 1.4.2`, `illustris_python 1.1.1` (`arepo-sublink`), `ramses` (`yt 4.4.0`), `astropy 6.1.3`, `scipy 1.14.1`.

Managed `uv` environment groups reported by `/api/envs`: `cgm` (143 locked), `sed` (45), `dyn` (101), `jax` (60), `ppxf` (18), `radex` (11), `cigale` (23).

## 3. Hosted Sightline & `#2172` `POST /api/hosted/raycast` Verification (`97e06427`)

Target public Hugging Face dataset: `https://huggingface.co/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/342447` (object `cgm-342447`).

| Probe | HTTP | Latency (ms) | Encoding | Wire / Decoded (B) | Gzip Savings | Cache / Provenance / Notes |
| --- | ---: | ---: | --- | --- | ---: | --- |
| `GET /api/hosted/catalog` | 200 | 179.64 | `gzip` | 168,635 / 1,069,309 | 84.23% | `x-cgs-cache: MISS` (1.07 MB catalog compressed to 168.6 KB) |
| `GET /api/hosted/spectrum` (`b=0.25`) | 200 | 781.52 | `gzip` | 51,278 / 422,165 | 87.85% | `x-cgs-cache: HIT` (422.2 KB spectrum compressed to 51.3 KB) |
| `POST /api/hosted/raycast` (live lookup) | 404 | 271.96 | `gzip` | 347 / 806 | 56.95% | `hosted_option_b_unavailable` (`available: false`, checked `4` Option B `.cgs1` URLs; `provenance: analytical_preview`) |
| `POST /api/hosted/raycast` (`prefer_local: true`) | 404 | 0.99 | `gzip` | 342 / 798 | 57.14% | Offline SSD cache-only check (`0.99 ms`, zero network I/O) |
| `POST /api/hosted/raycast` (SSRF test) | 400 | 0.64 | `gzip` | 114 / 105 | -8.57% | Rejects non-`HF_ALLOWED_PREFIX` `bundle_url` (`https://evil.example.com/gas.cgs1`) with HTTP 400 |

> **Option B Bundle Status:** No `.cgs1` Option B gas bundle is published on Hugging Face yet for `cgm-342447`, so `POST /api/hosted/raycast` returns its structured HTTP `404` `HostedRayCastUnavailable` fallback payload (`source: "hosted_option_b_unavailable"`) with the 4 checked HF candidate URLs. Gated datasets (e.g., `cgm-atlas`) cleanly return HTTP `502` with an explicit `HF_TOKEN` configuration hint.

## 4. Representative `/api/toolkits/<id>/run` & Live `/upstream` Execution Benchmarks (`97e06427`)

- **Default `/run` Latency (18 toolkits — all 8 compiled binary + 10 `uv`-managed):** min `2.00 ms`, median `10.23 ms`, p95 `30.79 ms`, max `68.61 ms` (pre-`#2201` `38ce582e`: min `1.94 ms`, median `10.13 ms`, p95 `28.31 ms`, max `154.59 ms`).
- **Gzip Compression:** `18/18` responses gzip-compressed (`52.3%`–`78.0%` wire reduction).
- **Live `real_upstream` Execution:** `POST /api/toolkits/trident-yt/upstream` executed real upstream `yt 4.4.0` + `trident 1.4.2` end-to-end in `4,247.30 ms` (`200 OK`, `60.40%` gzip savings; `38ce582e` baseline: `6,330.02 ms`).

| Endpoint | Class | HTTP | Latency (ms) | Wire / Decoded (B) | Gzip Savings | Provenance | Reported Engine |
| --- | --- | ---: | ---: | --- | ---: | --- | --- |
| `POST /api/toolkits/trident-yt/run` | `uv` | 200 | 11.6 | 47,628 / 119,502 | 60.1% | `analytical_preview` | `Analytical Preview (cgs-core::trident_yt_toolkit)` |
| `POST /api/toolkits/ramses/run` | `uv` | 200 | 2.4 | 13,573 / 38,095 | 64.4% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/arepo-sublink/run` | `uv` | 200 | 2.2 | 14,256 / 44,936 | 68.3% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/cloudy/run` | `binary` | 200 | 2.0 | 10,391 / 28,972 | 64.1% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/vpfit/run` | `binary` | 200 | 7.0 | 38,002 / 94,304 | 59.7% | `analytical_preview` | `Analytical Preview (cgs-core::vpfit_toolkit)` |
| `POST /api/toolkits/skirt/run` | `binary` | 200 | 19.0 | 74,497 / 192,235 | 61.2% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/galfit/run` | `uv+binary` | 200 | 30.8 | 116,380 / 243,769 | 52.3% | `analytical_preview` | `Analytical Preview (cgs-core::galfit_toolkit)` |
| `POST /api/toolkits/rascas/run` | `binary` | 200 | 8.8 | 25,775 / 58,750 | 56.1% | `analytical_preview` | `rust_native_rascas_colt_mcrt` |
| `POST /api/toolkits/rockstar/run` | `uv+binary` | 200 | 22.6 | 95,480 / 274,274 | 65.2% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/thor/run` | `binary` | 200 | 21.8 | 6,652 / 30,207 | 78.0% | `analytical_preview` | `halosight-rust-thor-mcrt` |
| `POST /api/toolkits/xspec/run` | `binary` | 200 | 11.7 | 20,796 / 61,743 | 66.3% | `analytical_preview` | `Analytical Preview (cgs-core::xspec_toolkit)` |
| `POST /api/toolkits/camb-class/run` | `uv` | 200 | 5.9 | 29,736 / 97,491 | 69.5% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/cigale/run` | `uv` | 200 | 6.2 | 38,391 / 145,654 | 73.6% | `analytical_preview` | `Analytical Preview (cgs-core::cigale_toolkit)` |
| `POST /api/toolkits/colossus/run` | `uv` | 200 | 6.1 | 26,811 / 80,938 | 66.9% | `analytical_preview` | `cgs-core::colossus_toolkit (Rust Analytical Preview)` |
| `POST /api/toolkits/emcee-dynesty/run` | `uv` | 200 | 16.1 | 39,631 / 97,926 | 59.5% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/linetools/run` | `uv` | 200 | 13.3 | 72,467 / 257,349 | 71.8% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/pyigm/run` | `uv` | 200 | 3.2 | 14,656 / 46,720 | 68.6% | `analytical_preview` | `native_rust` |
| `POST /api/toolkits/radex/run` | `uv` | 200 | 68.6 | 4,498 / 10,603 | 57.6% | `analytical_preview` | `builtin_rust` |
| `POST /api/toolkits/trident-yt/upstream` | `uv+upstream` | 200 | 4247.3 | 54,887 / 138,606 | 60.4% | `real_upstream` | `upstream_yt+trident (yt 4.4.0, trident 1.4.2)` |

## 5. Full 46-Toolkit `/api/toolkits/<id>/status` Cold vs Warm Cache Matrix (`97e06427`)

- **HTTP 200 OK:** `46/46` (`100%`) cold (`?refresh=true`, `x-cgs-cache: MISS`) and `46/46` (`100%`) warm (`x-cgs-cache: HIT`); **Gzip:** `46/46` (`100%`).
- **`uv`-Managed Upstream Toolkits:** `35/35` HTTP 200 OK.
- **Compiled Binary Probes (`cloudy`, `galfit`, `rascas`, `rockstar`, `skirt`, `thor`, `vpfit`, `xspec`):** `8/8` HTTP 200 OK (all 8 binaries absent on `sc021`, falling back cleanly to native Rust `analytical_preview`).
- **Provenance Split:** `3/46` `real_upstream` ready (`arepo-sublink`, `ramses`, `trident-yt`), `43/46` `analytical_preview`.
- **Cold (`MISS`) Latency (`97e06427`):** min `1.58 ms`, median `93.09 ms`, p95 `366.47 ms`, max `488.16 ms` (total sweep `6,238.58 ms`).
- **Warm (`HIT`) Latency (`97e06427`):** min `0.92 ms`, median `0.94 ms`, p95 `1.00 ms`, max `1.21 ms` (total sweep `44.06 ms`, **`141.59x`** total sweep speedup).
- **Pre-`#2201` Baseline (`38ce582e`, uncached):** min `0.55 ms`, median `97.90 ms`, p95 `578.48 ms`, max `1,152.44 ms` (total sweep `9,161.45 ms`).

| Toolkit | `uv`-Managed | Compiled Binary | `env_group` | HTTP | Cold Latency (`MISS`, ms) | Warm Latency (`HIT`, ms) | Speedup | Wire / Decoded (B) | Gzip Savings | Provenance |
| --- | :---: | :---: | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |
| `agama` | yes | no | — | 200 | 290.19 (`MISS`) | 1.21 (`HIT`) | 239.83x | 242 / 373 | 35.12% | `analytical_preview` |
| `arepo-sublink` | yes | no | — | 200 | 300.69 (`MISS`) | 1.00 (`HIT`) | 300.69x | 273 / 451 | 39.47% | `real_upstream` |
| `athena` | no | no | — | 200 | 108.17 (`MISS`) | 0.98 (`HIT`) | 110.38x | 302 / 565 | 46.55% | `analytical_preview` |
| `bagpipes` | yes | no | — | 200 | 92.44 (`MISS`) | 0.96 (`HIT`) | 96.29x | 166 / 219 | 24.20% | `analytical_preview` |
| `camb-class` | yes | no | `dyn` | 200 | 88.64 (`MISS`) | 0.98 (`HIT`) | 90.45x | 217 / 365 | 40.55% | `analytical_preview` |
| `cigale` | yes | no | `cigale` | 200 | 88.20 (`MISS`) | 0.94 (`HIT`) | 93.83x | 153 / 261 | 41.38% | `analytical_preview` |
| `cloudy` | no | yes | — | 200 | 1.58 (`MISS`) | 0.97 (`HIT`) | 1.63x | 227 / 305 | 25.57% | `analytical_preview` |
| `colossus` | yes | no | `cgm` | 200 | 97.34 (`MISS`) | 0.94 (`HIT`) | 103.55x | 223 / 355 | 37.18% | `analytical_preview` |
| `dsps` | yes | no | — | 200 | 47.49 (`MISS`) | 0.94 (`HIT`) | 50.52x | 233 / 373 | 37.53% | `analytical_preview` |
| `eazy-sextractor` | yes | no | — | 200 | 94.94 (`MISS`) | 0.95 (`HIT`) | 99.94x | 200 / 451 | 55.65% | `analytical_preview` |
| `emcee-dynesty` | yes | no | — | 200 | 275.55 (`MISS`) | 0.95 (`HIT`) | 290.05x | 259 / 468 | 44.66% | `analytical_preview` |
| `enzo-grackle` | no | no | — | 200 | 305.58 (`MISS`) | 1.01 (`HIT`) | 302.55x | 202 / 344 | 41.28% | `analytical_preview` |
| `galapy` | yes | no | — | 200 | 379.85 (`MISS`) | 0.94 (`HIT`) | 404.10x | 292 / 511 | 42.86% | `analytical_preview` |
| `galax` | yes | no | — | 200 | 93.84 (`MISS`) | 0.94 (`HIT`) | 99.83x | 252 / 505 | 50.10% | `analytical_preview` |
| `galfit` | yes | yes | — | 200 | 47.47 (`MISS`) | 0.94 (`HIT`) | 50.50x | 228 / 322 | 29.19% | `analytical_preview` |
| `galpy-gala` | yes | no | — | 200 | 320.66 (`MISS`) | 0.98 (`HIT`) | 327.20x | 194 / 320 | 39.38% | `analytical_preview` |
| `gizmo-fire` | yes | no | `cgm` | 200 | 92.88 (`MISS`) | 0.95 (`HIT`) | 97.77x | 249 / 540 | 53.89% | `analytical_preview` |
| `grizli` | yes | no | — | 200 | 139.97 (`MISS`) | 0.95 (`HIT`) | 147.34x | 234 / 371 | 36.93% | `analytical_preview` |
| `halotools` | yes | no | `dyn` | 200 | 85.37 (`MISS`) | 0.94 (`HIT`) | 90.82x | 211 / 356 | 40.73% | `analytical_preview` |
| `halox` | yes | no | — | 200 | 92.71 (`MISS`) | 0.99 (`HIT`) | 93.65x | 282 / 508 | 44.49% | `analytical_preview` |
| `lenstronomy` | yes | no | — | 200 | 93.78 (`MISS`) | 0.95 (`HIT`) | 98.72x | 248 / 431 | 42.46% | `analytical_preview` |
| `linetools` | yes | no | — | 200 | 94.08 (`MISS`) | 0.96 (`HIT`) | 98.00x | 253 / 418 | 39.47% | `analytical_preview` |
| `mesa` | no | no | `dyn` | 200 | 92.41 (`MISS`) | 0.94 (`HIT`) | 98.31x | 278 / 453 | 38.63% | `analytical_preview` |
| `msaexp` | yes | no | — | 200 | 182.95 (`MISS`) | 0.99 (`HIT`) | 184.80x | 228 / 331 | 31.12% | `analytical_preview` |
| `phoebe` | yes | no | — | 200 | 92.45 (`MISS`) | 0.94 (`HIT`) | 98.35x | 274 / 473 | 42.07% | `analytical_preview` |
| `pianistpy` | yes | no | — | 200 | 488.16 (`MISS`) | 0.98 (`HIT`) | 498.12x | 267 / 405 | 34.07% | `analytical_preview` |
| `powderday` | no | no | — | 200 | 92.84 (`MISS`) | 0.94 (`HIT`) | 98.77x | 267 / 463 | 42.33% | `analytical_preview` |
| `ppxf` | yes | no | — | 200 | 93.28 (`MISS`) | 0.94 (`HIT`) | 99.23x | 218 / 279 | 21.86% | `analytical_preview` |
| `prospector` | yes | no | — | 200 | 139.50 (`MISS`) | 0.93 (`HIT`) | 150.00x | 194 / 318 | 38.99% | `analytical_preview` |
| `pyigm` | yes | no | `cgm` | 200 | 89.99 (`MISS`) | 0.94 (`HIT`) | 95.73x | 274 / 443 | 38.15% | `analytical_preview` |
| `pynbody-tangos` | yes | no | — | 200 | 275.71 (`MISS`) | 0.94 (`HIT`) | 293.31x | 168 / 273 | 38.46% | `analytical_preview` |
| `pyneb` | yes | no | — | 200 | 43.41 (`MISS`) | 0.97 (`HIT`) | 44.75x | 160 / 192 | 16.67% | `analytical_preview` |
| `radex` | yes | no | — | 200 | 47.79 (`MISS`) | 0.95 (`HIT`) | 50.31x | 245 / 480 | 48.96% | `analytical_preview` |
| `ramses` | yes | no | — | 200 | 92.75 (`MISS`) | 0.94 (`HIT`) | 98.67x | 284 / 531 | 46.52% | `real_upstream` |
| `rascas` | no | yes | — | 200 | 48.40 (`MISS`) | 0.95 (`HIT`) | 50.95x | 271 / 435 | 37.70% | `analytical_preview` |
| `rbcodes` | yes | no | — | 200 | 47.71 (`MISS`) | 0.94 (`HIT`) | 50.76x | 288 / 494 | 41.70% | `analytical_preview` |
| `rebound` | yes | no | `dyn` | 200 | 93.92 (`MISS`) | 0.92 (`HIT`) | 102.09x | 206 / 263 | 21.67% | `analytical_preview` |
| `rockstar` | yes | yes | `cgm` | 200 | 91.84 (`MISS`) | 0.93 (`HIT`) | 98.75x | 258 / 478 | 46.03% | `analytical_preview` |
| `skirt` | no | yes | — | 200 | 2.09 (`MISS`) | 0.94 (`HIT`) | 2.22x | 188 / 314 | 40.13% | `analytical_preview` |
| `smart` | no | no | — | 200 | 249.31 (`MISS`) | 0.97 (`HIT`) | 257.02x | 309 / 483 | 36.02% | `analytical_preview` |
| `swift` | yes | no | — | 200 | 93.55 (`MISS`) | 0.94 (`HIT`) | 99.52x | 192 / 384 | 50.00% | `analytical_preview` |
| `thor` | no | yes | — | 200 | 48.18 (`MISS`) | 0.94 (`HIT`) | 51.26x | 301 / 422 | 28.67% | `analytical_preview` |
| `trident-yt` | yes | no | — | 200 | 92.89 (`MISS`) | 0.94 (`HIT`) | 98.82x | 201 / 330 | 39.09% | `real_upstream` |
| `voigtfit` | yes | no | — | 200 | 139.89 (`MISS`) | 0.94 (`HIT`) | 148.82x | 234 / 367 | 36.24% | `analytical_preview` |
| `vpfit` | no | yes | — | 200 | 1.67 (`MISS`) | 0.95 (`HIT`) | 1.76x | 402 / 690 | 41.74% | `analytical_preview` |
| `xspec` | no | yes | — | 200 | 366.47 (`MISS`) | 0.93 (`HIT`) | 394.05x | 162 / 241 | 32.78% | `analytical_preview` |
