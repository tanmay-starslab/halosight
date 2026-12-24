# Bricked real cells (`cgs-bricked/1`)

Real gas cells for objects too big for one in-memory CGS1 bundle (ICM clusters, IGM boxes, the
oversize FIRE-2 and Auriga CGM objects). `POST /api/hosted/raycast` range-reads only the bricks a
sightline can touch from Hugging Face and runs the usual `cast_ray` + CLOUDY + SPICE pipeline on
them. The result equals the full-bundle result.

## Files (one folder per object, next to where `gas.cgs1` would be)

| file | content |
|---|---|
| `gas.cgsb` | one fixed-size record per gas cell, little-endian f32, Morton (Z) order, no header, no quantisation |
| `gas.cgsb-idx` | CGSI `BrickDirectory`: one shard, a brick is a run of consecutive records, bbox = AABB of the cell seeds |
| `gas.cgsb.json` | schema, column list, snapshot meta, the full snapshot's ray-clipping support, per-brick largest cell size |

Columns: `x y z vx vy vz nh temp met hsml mass xhi` always (CGS1 units and frame), then whichever of
`ne`, `bx by bz`, `sfr`, `dust`, element mass fractions `c n o nef mg si fe` and `h` (X_H) the
source had. Stars and black holes are not packed (the ray caster does not use them). Record size
is 4 x columns bytes (84 B for the CGS1 v4 gas set with `ne`; 80 B without).

Write one from a CGS1 file: `cargo run --release -p cgs-core --example brick_pack -- gas.cgs1 out_dir [256]`.
The writer holds the file in RAM and needs at most 2^32 cells. Brick size sets the bytes a ray reads:
on real 400 kpc cutouts (2.0M and 2.2M cells, 40 random chords each) the mean share of the file read was
36% / 28% with 16384 cells per brick, 20% / 13% with 4096, 12% / 7% with 1024, 8.6% / 4.0% with 256 (default).

## Why the corridor is exact

The caster assigns each ray point to the nearest cell seed. After tracing on the bricks loaded so
far, each traced segment gets `r`, the largest distance from a point of the segment to the seed
that owns it (distance is convex along a segment, so the two ends suffice). Every point of that
segment has its loaded nearest seed within `r`, so its true nearest seed is within `r` too. If all
bricks whose seed bbox, grown by `r`, meets the segment are loaded, no closer seed is missing and
the trace is the full trace. Otherwise the missing bricks are fetched and the trace repeats.
Dense gas (small cells) keeps a narrow corridor; the few huge outskirt cells widen it only where
they sit. The first pass loads the bricks within twice the largest cell size of the bricks the ray
crosses. An empty load is never accepted (the radius doubles). The loaded subset's index inherits
the full snapshot's support (`SpatialIndex::set_support`), so clipping is identical.

Particle data with a kernel record (`docs/SIGHTLINE_ESTIMATORS.md`) needs no search: the corridor is every brick whose
seed bbox, grown by the largest kernel support radius in the brick, meets the ray. Recorded grid cells use the same rule
with half the space diagonal of the largest cell.

## Maps

`cgs_core::bricked_map` draws 2D maps from a pack. `BrickedPack::map_bricks(&MapFootprint)` lists the bricks whose seed
bounding box, grown by the brick's largest kernel support `H` (times `hsml_fac`, at least 1.35 pixels in the image
plane, `H` along the line of sight), meets the view slab. No certificate loop is needed: a cell touches a pixel only
through its kernel, so a cell outside the inflated slab cannot change the map. `resolve_map` fetches those bricks
(refusing before any fetch above a byte cap) and `assemble_map` builds the snapshot with the full snapshot's bulk
velocity (`bulk_velocity_kms` in `gas.cgsb.json`; kinematic maps subtract it). `brick_max_map_h_kpc` (per brick, the
largest `H`, rounded up) is new in the metadata; packs without it serve rays but not maps. Sky projections and
`voronoi_slice` need all cells (the nearest seed of a pixel has no kernel bound) and are refused. The server route is
described in [MAPS_API.md](MAPS_API.md). Tests: `cargo test -p cgs-core --lib bricked_map`,
`cargo test -p cgs-server --lib maps_hosted::tests::bricked`; real objects with
`cargo run --release -p cgs-core --example bricked_map_check -- gas.cgs1 pack_dir`.

## Server

`/api/hosted/raycast` first tries the single `gas.cgs1` as before. When that is 404 or over the
size/memory budget (413) it looks for `gas.cgsb.json` in the same folders (same allowed Hugging
Face prefix). 206 with a matching `Content-Range` is required; ranges are merged (gap <= 64 KiB),
fetched 8 at a time, retried on 429/5xx with backoff, and cached per brick in memory (1 GiB LRU).
The response has `cache_status: "BRICKED"` and a `bricked` block (bricks used/total, bytes and
range requests downloaded, fetch ms, corridor radius, passes, cells loaded). `samples[].cell_index`
indexes the loaded corridor cells, not the whole object.

## Tests

- `cgs-core` `bricked::tests`: synthetic halo, five rays (long, oblique, short off-centre,
  entering the support) identical to the full trace.
- `cgs-core/tests/bricked_real.rs` (`CGS_BRICKED_REAL=a.cgs1:b.cgs1`): 40 random chords per real object.
- `cgs-server` `bricked_pack_matches_full_bundle_over_http_ranges`: the same cells as a bundle and
  as a pack through the HTTP route, spectra and samples equal, bytes and cache hits checked.

## Measured (Sol sc103, loopback range server, release build)

TNG-Cluster `tngc_h0` 400 kpc cutout (2.2M cells, 8611 bricks, 185 MB pack), `POST /api/hosted/raycast`
with two-point rays, through the real route and a mock HF that answers `Range` with 206:

| ray | bricks read | bytes | range requests | total ms |
|---|---|---|---|---|
| 600 kpc chord, b = 40 | 365 / 8611 | 10.2 MB (5.5%) | 38 | 43 |
| 500 kpc oblique | 487 | 10.4 MB (5.6%) | 77 | 42 |
| 600 kpc oblique | 330 | 7.1 MB (3.9%) | 49 | 46 |
| 40 kpc short ray near the centre | 147 | 2.3 MB (1.3%) | 13 | 16 |
| first chord again (brick cache) | 365 | 0 | 0 | 37 |

The bundle route answered the same rays with identical column densities (<= 1e-12 relative) and cell
counts. This is loopback: over huggingface.co add the transfer (about 0.2 s for 10 MB at the 47 MB/s
measured from Sol) and the range round trips (8 in flight). A WAN run on huggingface.co was not done.

## Not done

IGM whole boxes and the full TNG-Cluster snapshots need a streaming writer (`write_pack` loads the
whole CGS1). The UI still limits custom rays to CGM kpc frames.
