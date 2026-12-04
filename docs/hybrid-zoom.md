# Hybrid zoom: native detail on zoom (pilot, TNG50-1 subhalo 488530)

The hosted L0-L4 cubes are nested on the halo centre (half-widths 400, 100, 25, 6.25, 1.5 kpc, all 256^3),
so an off-centre region such as a satellite or a CGM cloud only gets L0 or L1 voxels (3.125 or 0.78 kpc).
The native cells there can be much smaller (the satellite at disk-frame (94.8, 93.1, 74.7) kpc has p10 cell
radius about 0.1 kpc). Hybrid zoom computes the region the camera is looking at from the raw cells, on demand,
and mixes it over the hosted levels in the 3D view. Nothing is stored: the server keeps memory-only LRUs and the
browser keeps the bound texture plus the last 4 payloads.

Status: pilot for one subhalo. Desktop/local only (needs `cgs-server`); the static website never shows it.

## Data: `cgs-native-pack/1`

Written by `scripts/pack_hybrid_zoom.py` from the per-cell caches tngsight deposits from
(`library_v3/viz_cache/gas/cells_*.npy` plus `cells_vel_disk.npy`), so no yt run.

| file | content |
|---|---|
| `gas.cgsn` | 56-byte little-endian records in Morton (Z) order, no header: `x, y, z, h, m` as f32 (disk-frame kpc relative to the halo centre, kernel support `h = 2 (3V/4pi)^(1/3)` kpc, Msun), then 18 u16: log10 of n_H, 12 ion densities, T, Z (linear over each field's `lo..hi` in pack.json, q = 0 means value <= 0) and vx, vy, vz (linear over +-2000 km/s) |
| `gas.cgs-idx` | the existing CGSI v1 `BrickDirectory` (`crates/cgs-core/src/io/brick_index.rs`), octree bricks of <= 1024 cells. Each brick bbox is the AABB of the cells' kernel supports (`x +- h`), so `query_frustum_aabb(region)` returns every cell whose kernel touches the region |
| `pack.json` | field table (quantisation `lo/hi` and the hosted display `vmin/vmax`), frame, kernel, per-brick p10 cell radius, file sizes and sha256 |

The volume is not stored: `V = (4 pi / 3) (h / 2)^3` (the packer asserts this holds for the input to 1e-6).
The u16 step is <= 3e-4 dex, against 0.026 dex for the hosted u8 display encoding.

Sizes for 488530 (measured):

| file | bytes |
|---|---|
| gas.cgsn | 113,607,536 (2,028,706 cells x 56) |
| gas.cgs-idx | 341,328 (7,110 bricks) |
| pack.json | 82,477 |

Packing took 22 s wall (17 s in `pack`).

## Server

```
CGS_HYBRID_ZOOM_SRC_488530=/path/to/pack        # local directory, or
CGS_HYBRID_ZOOM_SRC_488530=https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-native/resolve/main
```

- `GET /api/hybrid-zoom/{dataset}/meta`: pack.json plus `available`, `source_kind` and `brick_boxes`. 404 when no
  source is configured; the UI then hides the setting.
- `POST /api/hybrid-zoom/{dataset}/brick` with `{field, weight?, center_kpc, half_kpc, n, deposition?, budget_ms?}`.
  Returns `n^3 x 2` bytes, x-fastest, R = field and G = weight, both in the hosted `log10-u8` encoding over the hosted
  vmin/vmax, so the existing decode, LUT and transfer functions apply unchanged. Headers `x-cgs-n`, `x-cgs-center`,
  `x-cgs-half`, `x-cgs-cells`, `x-cgs-bytes-read`, `x-cgs-ranges`, `x-cgs-fetch-ms`, `x-cgs-elapsed-ms`.
  400 for a bad field/region (velocity fields are not composited in v1), 504 over budget, 499 when cancelled.
- The reader fetches only the merged byte ranges of the bricks a region touches. Over HTTP it sends `Range` and requires
  `206` with a matching `Content-Range`; it never falls back to downloading the whole file. The same code path is used
  for a local file and an HF `resolve` URL (tested against a local Range server; not yet against huggingface.co).
- Deposition (`crates/cgs-core/src/native_pack.rs`): extensive fields deposit `n V`, intensive fields (T, Z) deposit
  `m x` over `m`, as the hosted pipeline. Cells with a footprint `2h/dx > 16` voxels go on coarser grids and are
  prolonged back with the conservative minmod rule (a port of `tngsight.deposit.prolong2`). `exact` uses the #1492
  kernel integral `deposit_cube`; `fast` samples the kernel at voxel centres and renormalises each cell (same totals).
  Work is split into chunks of bounded cost; cancellation (client abort drops the request future) and the deadline are
  checked between chunks.
- Caches: raw records 256 MiB / 15 min, built bricks 128 MiB / 10 min, memory only.

## Client

`portals/shared/js/hybrid_zoom.js` (pure functions) and `portals/cgm/js/viewer3d.js`:

- On camera settle (250 ms after the controls' `end`) the region is the camera target, snapped, with half-width
  `1.25 x` the visible half-height (0.5 to 50 kpc). It is requested only where the finest hosted level containing it is
  more than 1.5x coarser than the smallest native p10 cell radius there and the hosted voxel is not already sub-pixel.
  Rebuild hysteresis copies `clipmap.rs` (pan > 30 %, zoom > 1.8x). The halo centre never triggers.
- Ladder: `fast` 64^3, `fast` at the target n (64 or 128), then `exact` at the target n. Later steps replace the texture
  in place (same box, same totals, no fade). A new region aborts the old request.
- Shader: one extra RG8 sampler (16 of the 16 guaranteed texture units; the feature turns itself off on GPUs with fewer).
  Inside the detail box each ray segment is marched at the detail voxel and the hosted value is mixed toward the detail
  value with weight `uDetHave` (300 ms fade in/out) times an edge feather over the outer 15 % of the box. With
  `uDetHave = 0` the shader takes the same single sub-segment with the same step as before.
- Setting "native detail on zoom" in the 3D view's guides row: shown only when the meta endpoint answers, default on
  for 488530. The LOD readout shows `native detail …` while loading and `native detail 128^3 exact` when shown.
- Not composited in v1: stars, velocity views, emission mode, and the weight of weighted integral views when the weight
  field is missing from the pack.

## Timings (measured on Sol sc112, release build)

Region reads from the local file (page cache warm):

| region | range requests | bytes read | cells touching | read + decode |
|---|---|---|---|---|
| satellite +-5 kpc | 6 | 459,592 | 2,898 | 0.8 ms |
| satellite +-20 kpc | 11 | 1,308,832 | 8,202 | 2.1 ms |
| (150, 0, 0) +-25 kpc | 4 | 823,592 | 3,111 | 0.7 ms |
| (60, 0, 30) +-10 kpc | 7 | 488,096 | 821 | 0.4 ms |

Brick builds with `RAYON_NUM_THREADS=2` (exact kernel integral, field nH; T weighted by nH builds two cubes):

| region | 64^3 nH | 64^3 T/nH | 128^3 nH | 128^3 T/nH |
|---|---|---|---|---|
| satellite +-5 kpc | 9.4 s | 26.6 s | 20.8 s | 38.2 s |
| satellite +-20 kpc | 31.1 s | 56.3 s | 32.6 s | 75.8 s |
| (150, 0, 0) +-25 kpc | 19.7 s | 32.9 s | 21.4 s | 37.5 s |
| (60, 0, 30) +-10 kpc | 1.8 s | 4.8 s | 3.6 s | 4.3 s |

Brick builds with the `fast` (centre-sampled, renormalised) deposition, same regions and threads:

| region | 64^3 nH | 64^3 T/nH | 128^3 nH | 128^3 T/nH |
|---|---|---|---|---|
| satellite +-5 kpc | 56 ms | 124 ms | 313 ms | 545 ms |
| satellite +-20 kpc | 80 ms | 165 ms | 313 ms | 999 ms |
| (150, 0, 0) +-25 kpc | 75 ms | 146 ms | 181 ms | 392 ms |
| (60, 0, 30) +-10 kpc | 25 ms | 60 ms | 103 ms | 282 ms |

Cancellation: a 128^3 exact T/nH build (satellite +-20 kpc) stopped 53 ms and 119 ms after the flag was set in two runs (2 threads).

The exact path is far over the design target (64^3 in 1.5 s on 2 cores). That is why the client shows the `fast`
brick first. The server uses all cores by default.

## Tests

- `scripts/tests/test_pack_hybrid_zoom.py`: pack round trip on synthetic cells (Morton order, every field within half a
  u16 step, CGSI header, bricks tile the file, bbox holds `x +- h`).
- `crates/cgs-core/src/native_pack.rs` tests, on the synthetic fixture `crates/cgs-core/tests/data/native_pack/`
  (written by the Python packer, so they also check the Python writer against the Rust reader):
  the range read returns exactly the brute-force set of cells touching a region; the exact brick summed along z matches
  the exact 2D projection (`pixel_fractions`) to 1e-3 per pixel and conserves `sum n V` to 1e-5 (fast to 1e-9);
  prolongation conserves totals; cancellation and the deadline stop the build; the u8 encoding matches the hosted rule.
  `real_pack_timings` (ignored; set `CGS_NATIVE_PACK_DIR`) prints the tables above.
- `crates/cgs-server/src/hybrid_zoom.rs` tests: dataset-name sanitising and source allow-list, the HTTP Range reader
  against a local Range server (and refusal of a server that ignores Range), the brick route on the fixture (200, 400).
- `ui/src/__tests__/hybridZoom.test.ts`: region planning (satellite triggers, centre and wide views do not), clipmap
  hysteresis, helpers, and that the shader patch keeps the old path when the detail cube is off.

Through cgs-server (curl, satellite +-5 kpc, nH, all 32 cores): fast 64^3 0.23 s, fast 128^3 0.32 s, exact 64^3 3.6 s,
exact 128^3 5.1 s; `x-cgs-fetch-ms` 3.1 ms.

## Not done / not verified

- Screenshot QA was not completed: the headless (swiftshader) run never got the 3D viewer to finish loading, so the
  shader patch has not been compiled in a browser yet.

- Parity against the hosted cubes (a native brick at exactly the L2 voxel compared with the hosted L2 cube) was not run,
  so "no popping" rests on using the same per-cell values, kernel support and encoding, not on a measured comparison.
  The hosted manifest's L0 deposit block reports 2,026,865 elements against 2,028,706 cells in the cache; not resolved.
- The upload (`scripts/upload_hybrid_zoom_hf.py`) has not been run: the owner must log in to Hugging Face first. The
  dataset is created private; check the IllustrisTNG terms before making per-cell data public.
- Only a local file source was exercised end to end; the HF path is tested against a local Range server only.
