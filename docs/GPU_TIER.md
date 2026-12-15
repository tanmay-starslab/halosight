# 3D device tier and how to override it

The 3D viewer picks a quality tier (`low`, `mid`, `high`) from the device. `mid` and `low` use the constrained profile:
stars off at start, pixel ratio at most 1, a smaller texture budget. `high` matches the CGM Atlas web page.

Safari and WKWebView hide the real GPU name and report exactly `Apple GPU` on iPhone, iPad and Mac. The name cannot
decide, so the device does: a Mac (desktop Mac user agent, no touch; this includes the HaloSight desktop app) with
`Apple GPU` is an M-series chip and gets `high`. Phones and tablets stay on `mid`. An unknown device stays on `mid`.

## See the tier

Help, Copy Diagnostics prints a `3D tier:` line: the tier, why, the GPU name and the pixel ratio. In a portal page,
`document.documentElement.dataset.tier` and `.tierWhy` hold the same.

## Override it

- Desktop app: Settings, 3D Quality Tier (Auto, Low, Mid, High). It applies when the next galaxy loads.
- Web: add `?tier=low`, `?tier=mid` or `?tier=high` to the portal or unified 3D URL.
- Settings, Rendering, Render quality (Auto, Full, Low power): Full is the default on a desktop and is the CGM Atlas profile
  on any GPU that is not software (stars on, pixel ratio up to 2, Atlas samples per voxel, no tier gate, no sticky lite).
  Auto keeps the rules above, Low power forces `low`. A `?tier=` override or 3D Quality Tier choice wins over it.
- `?gpu=lite` and `?gpu=full` still force the constrained or the desktop profile.

## Context loss

One lost WebGL context on the `high` tier is restored with lighter settings in place and is not remembered. A loss on
another tier, or a second loss in the same page load, keeps the page on the constrained profile for the rest of that
load. A second loss also stores a 15 minute marker in `sessionStorage` (`tng50.gpuLite`) so a reload stays light for
a while. It no longer lasts for the whole session. A hand-set `1` still forces it (used by the e2e scripts).

## Portal copies

`portals/{cgm,icm,igm,ism}/index.html` (the inline `tier-gate`), the four `viewer3d.js` and `liquidbg.js` carry this
logic and are listed in `HALOSIGHT_KEEP` in `scripts/sync_portals.sh`. `ui/src/__tests__/gpuTierGate.test.ts` runs the
real inline gate from all four pages.
