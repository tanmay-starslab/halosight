# Troubleshooting — Symptom-First Guide

---

## macOS says "HaloSight.app is damaged and can't be opened"

**Cause:** Release `.dmg` builds are currently ad-hoc signed rather than Apple-notarized, so macOS Gatekeeper attaches a quarantine attribute on download.

**Fix:** Drag **HaloSight.app** into `/Applications` and run once in Terminal:
```bash
xattr -cr "/Applications/HaloSight.app"
```

---

## Opening a local `.hdf5` / `.h5` file fails with "HDF5 bridge failed"

**Cause:** `cgs-core` intentionally avoids compile-time `libhdf5-dev` linking and streams `.hdf5` snapshots through `scripts/hdf5_mmap_bridge.py`, which requires Python 3 with `numpy` and `h5py`. (FITS 3D cubes, `.npz`, and `.cgs-snap` work purely in Rust with no Python required.)

**Fix:**
1. Verify Python + `h5py`:
   ```bash
   python3 -c "import numpy, h5py; print(h5py.__version__)"
   ```
2. Install missing packages (`pip install numpy h5py scipy`) or activate your conda environment. SciPy is needed for snapshots with more than 10,000 stars and no `StellarHsml` dataset.
3. If using a specific conda/venv interpreter, point `PATH` to that environment before launching `cgs-server`.
4. "Could not locate scripts/hdf5_mmap_bridge.py": `cgs-server` and the `cgs` CLI look in `CGS_HDF5_BRIDGE` (the script), `CGS_SCRIPTS_DIR` (its folder), `scripts/` under the working directory, `scripts/` beside the folder of the binary, and the checkout the binary was built from. Set one of the two variables for a binary moved away from its scripts.

---

## Port `8790` is already in use (`Address already in use`)

**Cause:** Another `cgs-server` instance or local service is bound to `127.0.0.1:8790`.

**Fix:** Choose another port via `PORT` or `CGS_BIND`:
```bash
PORT=8795 make dev
# or
CGS_BIND=127.0.0.1:8795 CGS_UI_DIR=ui/dist ./target/release/cgs-server
```

---

## Browser shows a blank page or missing UI at `http://127.0.0.1:8790`

**Cause:** `ui/dist/` has not been built yet, or `CGS_UI_DIR` points to the wrong path.

**Fix:**
```bash
cd ui && npm ci && npm run build && cd ..
CGS_UI_DIR=ui/dist ./target/release/cgs-server
```

---

## 3D Viewport appears blank or slow in Linux VM / headless browser

**Cause:** WebGL2 requires hardware GPU acceleration or SwiftShader/Mesa software WebGL2.

**Fix:**
- Ensure browser hardware acceleration is enabled (`chrome://gpu` should show `WebGL2: Hardware accelerated`).
- In headless Playwright or remote Linux environments, verify Mesa/SwiftShader is available (`--use-gl=angle --use-angle=swiftshader`).
- Open the **Perf HUD** (`Shift+Click` the StatusBar **Perf** button, or press `⌘K` / `Ctrl+K` → `Toggle GPU/FPS Perf HUD`) to inspect the active WebGL2 renderer string and frame time.

---

## Local SSD Hugging Face cache is stale or using too much disk space

**Cause:** Cached 5-level $256^3$ cubes and TNGS binaries accumulate under `~/.cache/cosmic-gas-studio/hf/` (default cache directory retained for backward compatibility; override with `CGS_CACHE_DIR`).

**Fix:**
- In-app: Open **Help → Data Credits**, inspect live cache usage, and click **Clear Cache**.
- Via API:
  ```bash
  curl -X POST http://127.0.0.1:8790/api/cache/clear
  ```

---

## `/ws/live` Python client returns `401 Unauthorized` or `-32001 Superseded`

- **`401 Unauthorized`:** The server was started with `CGS_LIVE_TOKEN` or `CGS_AUTH_TOKEN`. Pass the matching token as `Authorization: Bearer <token>`, `?token=<token>`, or a `cgs_token` cookie in `HaloSightLiveClient` (`CosmicGasLiveClient`).
- **`-32001 Superseded`:** Expected safety response when an older `sequence` number arrives after a newer command. Increment `sequence` monotonically on each client request.

---

## `cargo check` or `make check` fails on missing `cargo` or `clippy`

**Fix:** Ensure Rust 1.85+ and `clippy` are on `PATH`:
```bash
export PATH="$HOME/.cargo/bin:$PATH"
rustup component add clippy
make check
```

## Reporting a problem or sending feedback

Use Help, Report a Problem or Help, Send Feedback (also in the command palette). HaloSight opens a pre-filled GitHub issue form in your browser, or in the system browser on desktop. Nothing is sent by the app: there is no telemetry and no server-side collection, so the issue exists only if you press Submit on GitHub.

The pre-filled diagnostics are the HaloSight version, build commit when known, engine (desktop, local server or browser), OS name and version, browser name, current scale, suite, object id and view, the 3D tier and WebGPU state (see [GPU_BACKENDS.md](GPU_BACKENDS.md)), and the last error message shown. File paths and user names are removed. If the list is too long for a link it is cut and says so. Help, Copy Diagnostics copies the same text for email or chat.

Security issues go through a private advisory instead, see [SECURITY.md](../SECURITY.md).

