# Which GPU API draws the 3D view

WebGL2 draws the 3D view on every platform. WebGPU is optional: it adds an overlay of refined bricks on top of the
WebGL2 picture. It never replaces that picture, and it never turns on by itself.

## What runs where

| Part of the 3D view | API | Code |
|---|---|---|
| Nested cubes in integral, emission and volume mode, stars, dust, velocity fields, perspective and orthographic cameras | WebGL2 | `portals/*/js/viewer3d.js`, `portals/shared/js/raymarch.js` |
| Refined-brick overlay: at most 32 bricks of the active field per request, from `POST /api/volume/svo-bricks` | WebGPU | `portals/cgm/js/webgpu_engine.js` |
| 64-bin histogram shown with the overlay | WebGPU | `portals/cgm/js/webgpu_engine.js` |
| Gaussian splat engines, only when a splat pack exists and the user picks one | WebGPU when an adapter is found, otherwise WebGL2 | `portals/shared/js/gaussianSplatWebGPU.js` |

The overlay is a second canvas, blended over the first. It starts from an empty volume and stays hidden until real
bricks arrive, so it never shows made-up gas.

The rules below are for the overlay. The splat engines pick their own backend and do not use them.

## When the overlay turns on

All of these must hold. The text in quotes is the tooltip of the disabled switch.

1. The page has `navigator.gpu` and the browser gives an adapter. "WebGPU is not available here"
2. The adapter is a hardware one. The page asks for it when the 3D view loads and refuses the browser's software
   (fallback) adapter before a device is requested. "WebGPU needs a hardware GPU"
3. The render mode is integral. "Switch to integral mode first"
4. The field is not a velocity field. "Not available for velocity fields"
5. The camera is perspective. "Switch to the perspective camera first"
6. Bricks are on: 3D Brick Wireframe in the Adaptive Spatial LOD window (command palette), or bricks already
   delivered. "Turn on 3D Brick Wireframe in Adaptive Spatial LOD first"
7. The user turns on "Refined-brick overlay (WebGPU)" in the 3D view, under Render, Advanced.
8. The device, the canvas context and every shader and pipeline are created without an error.

Rules 1 to 6 are in `portals/shared/js/view3d_rules.js` and `probeWebGpu()`; rule 8 is `WebGpuRaymarchEngine.create()`.

The overlay turns off again when a rule stops holding, when the device is lost or reports an error, and when the
frame-rate governor (`ui/src/lib/adaptiveFpsGovernor.ts`) sends a quality update that asks for WebGL2. The governor asks
for WebGL2 when the Settings renderer preference is WebGL2, after a device loss, with no hardware adapter, in power-save
mode, on a software GPU, and on constrained hardware (2 cores or fewer, 2 GB or less, small phones). The WebGL2 picture
stays as it is.

In Settings, the renderer preferences "Auto WebGPU" and "WebGPU" only allow the overlay. Neither one starts it.

## See what this machine does

Help, Copy Diagnostics prints one line once a 3D view has loaded:

```text
WebGPU: api yes; adapter apple metal-3; fallback adapter no; overlay off; governor webgpu-high/webgpu
```

That example is what a Mac with a hardware GPU should print; it is not measured. The line we measured, in headless
Chrome with a software adapter, is
`WebGPU: api yes; adapter google swiftshader; fallback adapter yes; overlay off; governor low-power/webgl2`.

- `api`: whether the 3D frame has `navigator.gpu`. `api no (not a secure context)` means the page is not a secure
  context, which WebGPU needs [3].
- `adapter`: vendor and architecture as the browser names them, or `none`.
- `fallback adapter`: `yes` is a software adapter, which the overlay refuses.
- `overlay`: `on`, `off`, or `lost` after a device loss or GPU error. `on` means it is running; it draws once bricks
  arrive.
- `governor`: device tier, then the API the governor allows. `webgpu` there means allowed, not running.

The `OS:` line gives the true version in the desktop app, and in Chrome and Edge. Safari and Firefox report macOS 10.15
on every later version, so there the line says `macOS (version not reported)`.

## Platforms

"Measured" was run by us. "Inferred" follows from browser documentation and the code, and nobody has checked it on that
machine. No hardware GPU and no Mac has been measured yet.

| Platform | `navigator.gpu` | Overlay | Basis |
|---|---|---|---|
| Chrome or Edge, Windows x64 | yes, since 113 [1] | can turn on | inferred |
| Chrome or Edge, Windows on ARM64 | behind a flag [1] | off unless the flag is set | inferred |
| Desktop app, Windows (WebView2) | as Edge | as Edge | inferred: WebView2 is Chromium, not listed in [1] |
| Chrome, macOS | yes, since 113 [1] | can turn on | inferred |
| Safari, macOS 26 or later | yes [1][2] | can turn on | inferred |
| Safari, macOS 15 or older | no | off | inferred: [1] lists macOS 26 only |
| Desktop app, macOS 26 or later (WKWebView) | expected yes [4] | can turn on if the 3D frame counts as a secure context [3] | inferred, open |
| Desktop app, macOS 15 or older | no | off | inferred |
| Desktop app, Linux (WebKitGTK) | no [4] | off | inferred |
| Chrome, Linux | Intel Gen 12 or later since 144, NVIDIA on Wayland since 147, others behind flags [1] | can turn on there | inferred |
| Firefox, Windows | yes, since 141 [1] | can turn on | inferred |
| Firefox, macOS on Apple silicon | since 145 on macOS 26, since 147 on all versions [1] | can turn on | inferred |
| Firefox, Intel Mac and Linux | Nightly only [1] | off in release builds | inferred |
| Headless Chrome 156, Linux, no GPU | yes, but no adapter | off, switch disabled: "WebGPU is not available here" | measured |
| The same, started with `--enable-unsafe-webgpu` | yes, software adapter `google swiftshader` | refused when the view loads, switch disabled: "WebGPU needs a hardware GPU" | measured |

Sources, read 2026-12-21:

1. gpuweb wiki, [Implementation Status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)
2. WebKit blog, [Safari 26 beta](https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/)
3. MDN, [WebGPU API](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API), secure contexts only
4. Tauri issue 6381, [WebGPU support](https://github.com/tauri-apps/tauri/issues/6381), maintainer comments

The 3D quality tier (`low`, `mid`, `high`) is a separate choice, see [GPU_TIER.md](GPU_TIER.md).
