# Field maps: pixel limits and options

`POST /api/maps/render` (and `/api/maps/fits`). All new fields are optional; omitting them gives the previous output.

| Field | Meaning | Default |
|---|---|---|
| `n_pix` | square side length, 16 up to the server limit | 256 |
| `method` | adds `histo`: nearest-bin deposition (temet `histo`) | `column` |
| `hsml_fac` | multiplier on every cell's smoothing support (temet `hsmlFac`), must be above 0 | 1 |
| `smooth_fwhm_kpc` | Gaussian post-smoothing FWHM in kpc (temet `smoothFWHM`), 0 is off | 0 |

`histo` treats extensive fields (column density, SFR, X-ray) as a column and everything else as a weighted mean. `smooth_fwhm_kpc` works on column, weighted, slice and histo maps; it is refused (400) when sigma exceeds 256 pixels at the chosen resolution, and for maxip, minip and velocity dispersion.

## Errors, never a silent clamp

| Status | When |
|---|---|
| 422 | `n_pix` below 16 or not a non-negative integer; `hsml_fac` not above 0; negative `smooth_fwhm_kpc` |
| 413 | `n_pix` above the limit (body has `requested`, `max`); or the map cannot fit the memory budget (`budget_mb`) |
| 503 with `Retry-After` | other large maps hold the memory budget; retry |

The response echoes `width` and `height` actually produced.

## Server settings

| Variable | Default | Meaning |
|---|---|---|
| `CGS_MAX_MAP_PIX` | 2048 | side-length limit, between 512 and 16384 |
| `CGS_MAP_MEM_MB` | 2048 | peak memory budget for field maps; the number of parallel accumulators is reduced to fit it |

`GET /api/maps/limits` returns `min_pix`, `max_pix`, `mem_budget_mb`, `in_flight_mb`.

The live projection RPC, the panel grid and the stellar composite keep their 512 limit.
