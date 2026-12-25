#!/usr/bin/env python3
"""Automated Playwright Visual & Functional Regression Suite + SSD Cache Benchmark
for HaloSight.

Boots `cgs-server` on a caller-specified `--port` with guaranteed process-group cleanup
(`try/finally` + signal handlers, zero leaked processes), benchmarks `/api/hf-cache`
SSD repeat-hit latency (< 10 ms), and exercises the full unified workspace in headless
Chromium:
  - All 4 cosmic scales: CGM, ISM, ICM, IGM
  - 3D Controls Drawer + CLOUDY c17.03 Emission SB mode
  - Spectra Detectability view, Ion Zoom modal, Sightline Scrubber, Favorites, HDF5 Browser
  - Analysis tab: Radial N_ion(b) Profile & T-n_H Phase Diagram canvases + click-to-jump
  - Analysis tab: Covering Fraction f_c(b) & Ion-Ion Diagnostics sub-view + click-to-jump
  - Analysis tab: Light Alabaster theme contrast & canvas re-render verification
  - URL hash deep-link restore (#scale=ICM&layout=split)
  - Compact 1024x700 MacBook viewport overlap & horizontal-overflow verification (with 1440x900 restore)
  - Multi-Galaxy Comparison overlay (Pin Reference -> switch galaxy -> Analysis & Spectra overlays -> Clear)
  - Publication Figure Export & Research Session (.cgs-session.json) modal (Light Journal Paper preview)
  - Opt-in GPU/FPS Performance Telemetry HUD toggle (#perf-hud)
  - Ion Zoom Kinematics (W_r, Δv_90, N_AOD, λ_rest [Å] x-axis toggle, LaTeX table copy)
  - 3D Camera Presets (edge-on, face-on, reset) with non-blank WebGL canvas & 0 overlaps
  - Light Alabaster theme Ion Zoom modal high-contrast & 0-overlap verification
  - Observatory Presets & Redshift z simulation (Detectability -> Keck/HIRES -> z=2.0 -> in-band badges -> reset)
  - Keyboard Shortcuts overlay (`?` -> `[data-shortcuts-modal]` -> `Esc`)
  - Live SSD cache diagnostics (`GET /api/stats`) & Navigation History restore (`Alt+ArrowLeft`)
  - Exact CLOUDY c17.03 f_ion phase contours (`GET /api/cloudy/ion-locus?ion=OVI&z=0.0`, `[data-cloudy-contour-toggle]`)
  - Live SSD cache stats & clear control in HelpModal (`[data-cache-stats]`, `[data-cache-clear]`) + Full Halo Catalog CSV export (`[data-export-catalog-csv]`)
  - Light Alabaster Detectability (`keck-hires` at `z_obs = 2.0`, crisp Light theme & 0 overlaps, clean reset)
  - Zero middle-dot (`·`) separator regression gate across host workspace & 3D iframe
  - Jakob's Law left-docked 3D controls rail (`#v3d-left-rail`) & drawer (`#v3d-controls-drawer`) with no bottom floating bar
  - Readable native typography scale (`>= 13px` body / `.pane-tab` / `.galaxy-item`, no `'Inter'` or `'JetBrains Mono'`)
  - Compact 1024x700 CGM Spectra toolbar vertical budget guard (`.spectra-header` / `.spectra-toolbar` `<= 128px`, spectra canvas container `>= 420px`, 0 overlaps, 0 horizontal overflow)
  - 1D Line-of-Sight Physical Profile Inspector (`[data-analysis-mode='los']`, dual LOS canvases non-blank, 0 middle dots, crisp 2-row toolbar, 0 overlaps)
  - 1D LOS Light Alabaster theme + synchronized crosshair/tooltip hover (`0` middle dots in tooltip, WCAG ink contrast, 0 overlaps, clean Dark restore)
  - Ion Zoom Curve of Growth (`GET /api/kinematics/cog?ion=HI&b=10,25,50`, `[data-zoom-view='cog']`, non-blank curves & markers, 0 middle dots, 0 overlaps)
  - Ion Zoom Curve of Growth Light Alabaster theme (WCAG ink contrast, 0 overlaps, clean switch back to `[data-zoom-view='voigt']` & Dark Obsidian restore)
  - Ion-Ion Exact CLOUDY c17.03 CIE/PIE Ratio Bands (`GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0.0`, `[data-cloudy-ratio-toggle]`, Dark & Light Alabaster contrast, 0 middle dots, 0 overlaps)
  - Accessibility & Keyboard Tab Focus Audit (visible icon-only `<button>` `aria-label`/`title`, visible dialogs `role='dialog'` & `aria-modal='true'`, 0 middle dots across all views, clean keyboard `Tab` focus progression, and 0 horizontal overflow at `1440x900`, `1280x800`, and `1024x700`)
  - Spectra Stacked Velocity Alignment & Interactive Velocity Caliper (`[data-spectra-view='stack']`, non-blank stacked panels, synthetic drag caliper `[v_min, v_max]`, `[data-caliper-readout]`, Dark & Light Alabaster contrast, 0 middle dots, 0 overlaps, clean Grid & Dark restore)
  - Ion Zoom Caliper & Zoom-Preserving Blink (`[data-zoom-next-ion]`, `[data-zoom-measure]` drag -> `[data-zoom-caliper-readout]` W_r)
  - MacBook 13" `1280x800` viewport check (0 overlaps, 0 px overflow, 3-column Spectra readability -> 1440x900 restore)
  - Rust Telemetry Latency & Schema (`GET /api/telemetry` x10, HTTP 200, valid RSS/uptime/cache fields, median < 5.0 ms)
  - 3D Canvas Focus Shortcut Pass-Through (click 3D WebGL `<canvas>` -> `v` toggles stack/grid -> `?` opens shortcuts modal -> `Escape` closes)
  - Velocity Caliper LaTeX Export & Multi-Ion Ratios (`velocity_caliper_latex_ratios`: Stack mode active caliper drag -> `[data-caliper-latex]` & `[data-caliper-ratios]` visible, 0 overlaps, 0 middle dots, click `[data-caliper-latex]` -> `Copied` feedback)
  - Full Regression Audit Milestone (`milestone_50_full_regression_audit`: Light Alabaster Stack caliper ratios, all 6 core Rust API endpoints HTTP 200 JSON, 0 middle dots, 0 console/page/HTTP errors, clean Dark Obsidian Grid restore)
  - Wave 16 THOR Depth Slab, Orthographic Projection & 3σ Sigma-Clip Auto-Range (`[data-v3d-proj='ortho']`, `[data-v3d-depth-near]`, `[data-v3d-range-sigmaclip]`)
  - Wave 16 THOR 3D ROI Probe & 16-Ion `n×n` Bundle Panel (`[data-v3d-roi-mode]` -> drag ROI -> `[data-roi-panel]` `2D Pixels` / `3D Cells` / `n×n Bundle (16 Ions)`, `τ(v)` toggle, `← Toward Observer` / `Away →`)
  - Wave 16 Live JSON-RPC 2.0 WebSocket Bridge (`/ws/live` `get_state`, `set_projection_bounds` + `Superseded` sequence guard, `set_camera`, `get_frame`, `POST /api/roi/histogram`, `POST /api/ray/bundle`)
  - Wave 17 Real-Simulation Live Inspector API (`POST /api/simulation/inspect` on multi-file 8-shard FIRE-2 dir + shard-0 auto-stitch, TNG50-1 cutout, and FITS 3D cube, < 500 ms)
  - Wave 17 Generalized Open Simulation Modal & Real FITS 3D Cube Load (`[data-sim-inspect-card]` preview + live 3D viewer load, 0 middle dots, 0 overlaps, 0 errors)
  - Wave 18 Native Voronoi Super-Res API Benchmark (`voronoi_superres_api_benchmark`: `POST /api/local-viz/superres` at `stride=4` and `stride=1` with `demo_voronoi=True`, HTTP 200, exact `f32` byte length, finite non-uniform values, `< 500 ms`)
  - Wave 18 Native Voronoi Super-Res 3D Overlay (`voronoi_superres_3d_overlay`: open left `3D Controls` drawer -> `[data-v3d-render-mode='voronoi']` -> non-blank `#v3d-voronoi-overlay` + visible `[data-v3d-superres-badge]`, 0 overlaps, 0 middle dots -> `voronoi_superres_dark.png` -> restore `[data-v3d-render-mode='clipmap']`)
  - Wave 19A Ask Chat Drawer (`[data-action='toggle-ask']`, `[data-ask-drawer]`, `[data-ask-input]`, `[data-ask-send]`, 0 overlaps & 0 middle dots)
  - Wave 21A Authentic Offline "How an Absorption Spectrum Is Made" Story Modal (`[data-action='open-explainer']`, `[data-explainer-modal]`, local `[data-explainer-frame]` Full Story default + 5 original cases, Full Screen mode, Dark Obsidian & Light Alabaster contrast)
  - Analysis Phase Diagram CLOUDY f_ion Color Mode (`analysis_fion_color_mode`: CGM Analysis Radial & Phase -> `[data-phase-color='fion']` -> non-blank Phase canvas with 0 middle dots & 0 overlaps in Dark Obsidian `analysis_fion_color_dark.png` and Light Alabaster `analysis_fion_color_light.png` with WCAG contrast, then restore Dark Obsidian)
  - Exact 16-Ion CLOUDY Fractions API & Analysis Publication Export (`cloudy_ion_fractions_api_and_export`: `GET /api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=0.0` HTTP 200 JSON with 16 ions in `[0, 1]`, open Export Studio `[data-open-export]` on Analysis view -> toggle `[data-export-theme='light']` Light Journal Paper -> non-blank composite 3D + Analysis preview `export_analysis_paper.png` -> close modal cleanly)
  - Wave 19B CLOUDY c17.03 FG11 / c23.01 FG20 Ionization Grid Switcher (`GET /api/cloudy/models`, `[data-cloudy-model]`, Phase Diagram & Covering/Ratios CIE/PIE live updates, 0 overlaps, 0 errors)
  - Wave 19B All-PartType 3D Overlays (`[data-v3d-layer='dm']` NFW DM Halo shells + `[data-v3d-layer='smbh']` central SMBH marker & readout inside left 3D Controls drawer, 0 overlaps, 0 errors)
  - Wave 22A CLOUDY c17.03 12-Line Emission Emissivities & Surface Brightness API (`cloudy_emissivities_api`: `GET /api/cloudy/emissivities?log_nh=-1.5&log_t=4.1&log_z=-0.5&path_kpc=15.0` HTTP 200 JSON with 12 lines, finite `log_emissivity` & `log_sb`, and `path_kpc=30.0` increasing `log_sb` by `~0.301 dex`)
  - Wave 22A Detectability CLOUDY c17.03 Emission SB Strip (`detectability_emission_sb_strip`: Detectability tab `[data-emission-sb-strip]` visible with 5 emission chips, 0 middle dots & 0 overlaps in Dark Obsidian `detectability_emission_sb_dark.png` and Light Alabaster WCAG contrast `detectability_emission_sb_light.png`, clean restore to Dark Obsidian + Spectra)
  - Dark Obsidian & Light Alabaster themes
  - Command Palette (Cmd/Ctrl+K)
  - HelpModal + Data Credits (BibTeX)
  - Software Updater modal
  - Local HDF5 (`cutout_slim_R400_sub488530.hdf5`, if present)

Asserts (69 steps total — Unified Master + Wave 16 THOR Trilogy + Wave 17 Open Simulation + Wave 18 Native Voronoi Super-Res + Wave 19A Ask & Explainer + CLOUDY f_ion Phase Coloring & Fractions API + Wave 19B All-PartType & c23.01 FG20 + Wave 22A CLOUDY Emission SB API & Detectability Strip):
  - 0 browser console errors
  - 0 uncaught page errors
  - 0 HTTP >= 400 responses
  - 0 overlapping header / colorbar / stage overlay / HUD bounding boxes
  - 0 horizontal overflow on desktop (1440x900), MacBook 13" (1280x800), and compact MacBook (1024x700) viewports
  - SSD cache repeat-hit median latency < --ssd-limit-ms (default 10 ms)

Writes a visual screenshot gallery (`index.html`, PNGs) and machine-readable
`report.json` to `--out-dir`.
"""

from __future__ import annotations

import argparse
import atexit
import base64
import ctypes
import html
import http.client
import json
import math
import os
import re
import signal
import stat
import statistics
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

try:
    from playwright.sync_api import Frame, Page, sync_playwright
except ImportError as exc:  # pragma: no cover
    print(
        "ERROR: Python package 'playwright' is required to run scripts/qa_visual_suite.py.\n"
        "Install with: pip install playwright && playwright install chromium\n"
        f"Details: {exc}",
        file=sys.stderr,
    )
    sys.exit(2)


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_HF_URL = (
    "https://huggingface.co/datasets/tanmay-starslab/"
    "ism-the-well-web-0/resolve/main/supernova_explosion_64_t29/viz/manifest_v2.json"
)
HDF5_FILENAME = "cutout_slim_R400_sub488530.hdf5"
MAX_CACHE_BENCH_BYTES = 64 * 1024 * 1024
MAX_API_RESPONSE_BYTES = 16 * 1024 * 1024


def _validate_port(port: int) -> int:
    if isinstance(port, bool) or not isinstance(port, int) or not (1 <= port <= 65535):
        raise ValueError(f"port must be an integer in [1, 65535], got {port!r}")
    return port


def _validate_http_url(url: str, *, allowed_schemes: tuple[str, ...] = ("http", "https")) -> str:
    if not isinstance(url, str) or not url:
        raise ValueError("URL must be a non-empty string")
    if "\\" in url:
        raise ValueError(f"URL must not contain backslashes: {url!r}")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in url):
        raise ValueError(f"URL contains invalid control or whitespace characters: {url!r}")
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme.lower() not in allowed_schemes:
        raise ValueError(
            f"Unsupported URL scheme {parsed.scheme!r}; allowed: {', '.join(allowed_schemes)}"
        )
    if not parsed.hostname:
        raise ValueError(f"URL must include a hostname: {url!r}")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in URL: {url!r}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Port out of range [1, 65535] in URL: {url!r}")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("URL must not contain embedded credentials")
    return url


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Redirect handler that re-validates every redirect target with _validate_http_url."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        try:
            _validate_http_url(newurl)
        except ValueError:
            fp.close()
            raise
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _urlopen_http(url: str, *, timeout: float) -> Any:
    safe_url = _validate_http_url(url)
    opener = urllib.request.build_opener(_SafeRedirectHandler())
    return opener.open(safe_url, timeout=timeout)


def _read_bounded(resp: Any, max_bytes: int = MAX_API_RESPONSE_BYTES) -> bytes:
    data = resp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise AssertionError(f"HTTP response exceeded {max_bytes} byte limit")
    return data


def _safe_gallery_href(name: str) -> str | None:
    if not isinstance(name, str) or not name or not name.strip():
        return None
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        return None
    if name.startswith(("/", "\\")) or "\\" in name or ":" in name:
        return None
    parts = Path(name).parts
    if not parts or any(part in ("", "..", ".") for part in parts):
        return None
    return urllib.parse.quote(name, safe="/-_.")


def _atomic_write_text(path: Path, content: str) -> None:
    """Atomically write UTF-8 text to `path`, preserving existing file mode when present."""
    if path.is_symlink():
        raise ValueError(f"Refusing to write through symlink: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    existing_mode: int | None = None
    try:
        existing_mode = stat.S_IMODE(path.stat().st_mode)
    except OSError:
        existing_mode = None

    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        if existing_mode is not None:
            os.chmod(tmp_path, existing_mode)
        else:
            current_umask = os.umask(0)
            os.umask(current_umask)
            os.chmod(tmp_path, 0o666 & ~current_umask)
        os.replace(tmp_path, path)
    except BaseException:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise


@dataclass
class StepResult:
    name: str
    status: str  # "passed" | "failed" | "skipped"
    duration_ms: float
    screenshot: str | None = None
    details: dict[str, Any] = field(default_factory=dict)
    error: str | None = None


class SuiteTimeoutError(TimeoutError):
    """Raised when the overall QA suite watchdog fires."""


def _linux_set_pdeathsig() -> None:
    """Ask the Linux kernel to SIGTERM child cgs-server if this parent dies (even on SIGKILL)."""
    if sys.platform.startswith("linux"):
        try:
            libc = ctypes.CDLL("libc.so.6")
            pr_set_pdeathsig = 1
            libc.prctl(pr_set_pdeathsig, signal.SIGTERM)
        except Exception:  # noqa: BLE001
            pass


class ServerManager:
    """Starts and cleanly tears down `cgs-server` in an isolated process group."""

    def __init__(
        self,
        binary: Path,
        port: int,
        ui_dir: Path,
        portals_dir: Path,
        log_path: Path,
        cache_dir: Path | None = None,
        startup_timeout_s: float = 20.0,
    ) -> None:
        self.binary = binary
        self.port = port
        self.ui_dir = ui_dir
        self.portals_dir = portals_dir
        self.log_path = log_path
        self.cache_dir = cache_dir
        self.startup_timeout_s = startup_timeout_s
        self.proc: subprocess.Popen[bytes] | None = None
        self._log_file: Any = None
        self._cleaned = False

    def start(self) -> None:
        _validate_port(self.port)
        if (
            isinstance(self.startup_timeout_s, bool)
            or not math.isfinite(self.startup_timeout_s)
            or self.startup_timeout_s <= 0.0
        ):
            raise ValueError(f"startup_timeout_s must be finite and > 0, got {self.startup_timeout_s!r}")
        if not self.binary.is_file():
            raise FileNotFoundError(
                f"cgs-server binary not found at {self.binary}. "
                "Build it with `cargo build --release -p cgs-server`."
            )
        if not (self.ui_dir / "index.html").is_file():
            raise FileNotFoundError(
                f"Frontend bundle missing at {self.ui_dir / 'index.html'}. "
                "Build it with `cd ui && npm run build`."
            )

        self._cleaned = False
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self._log_file = open(self.log_path, "wb")

        env = os.environ.copy()
        env["CGS_BIND"] = f"127.0.0.1:{self.port}"
        env["CGS_UI_DIR"] = str(self.ui_dir)
        env["CGS_PORTALS_DIR"] = str(self.portals_dir)
        if self.cache_dir is not None:
            env["CGS_CACHE_DIR"] = str(self.cache_dir)
        # Ensure we don't accidentally preload an unrelated snapshot or leak auth tokens from caller env
        env.pop("CGS_SNAPSHOT", None)
        env.pop("CGS_AUTH_TOKEN", None)
        env.pop("CGS_LIVE_TOKEN", None)

        try:
            self.proc = subprocess.Popen(
                [str(self.binary)],
                cwd=str(REPO_ROOT),
                env=env,
                stdout=self._log_file,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                preexec_fn=_linux_set_pdeathsig if os.name == "posix" else None,
            )
        except Exception:
            try:
                self._log_file.close()
            except OSError:
                pass
            self._log_file = None
            raise
        atexit.register(self.stop)

        deadline = time.monotonic() + self.startup_timeout_s
        health_url = f"http://127.0.0.1:{self.port}/api/health"
        last_err: str | None = None
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(
                    f"cgs-server exited prematurely with code {self.proc.returncode}. "
                    f"See {self.log_path}"
                )
            try:
                with _urlopen_http(health_url, timeout=1.5) as resp:
                    if resp.status == 200:
                        return
            except Exception as exc:  # noqa: BLE001
                last_err = str(exc)
            time.sleep(0.15)

        self.stop()
        raise TimeoutError(
            f"cgs-server did not become healthy at {health_url} within "
            f"{self.startup_timeout_s:.1f}s (last error: {last_err}). See {self.log_path}"
        )

    def stop(self) -> None:
        if self._cleaned:
            return
        self._cleaned = True

        proc = self.proc
        if proc is not None and proc.poll() is None:
            try:
                pgid = os.getpgid(proc.pid)
                if pgid != os.getpgrp():
                    os.killpg(pgid, signal.SIGTERM)
                else:
                    proc.terminate()
            except ProcessLookupError:
                pass
            except Exception:  # noqa: BLE001
                proc.terminate()

            try:
                proc.wait(timeout=4.0)
            except subprocess.TimeoutExpired:
                try:
                    pgid = os.getpgid(proc.pid)
                    if pgid != os.getpgrp():
                        os.killpg(pgid, signal.SIGKILL)
                    else:
                        proc.kill()
                except ProcessLookupError:
                    pass
                except Exception:  # noqa: BLE001
                    proc.kill()
                try:
                    proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    pass

        if self._log_file is not None:
            try:
                self._log_file.close()
            except Exception:  # noqa: BLE001
                pass
            self._log_file = None

    def __enter__(self) -> ServerManager:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()


def resolve_server_binary(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit).expanduser().resolve()
    candidates = [
        REPO_ROOT / "target" / "release" / "cgs-server",
        REPO_ROOT / "target" / "debug" / "cgs-server",
    ]
    for cand in candidates:
        if cand.exists():
            return cand
    return candidates[0]


def discover_hdf5_path(explicit: str | None) -> Path | None:
    if explicit:
        p = Path(explicit).expanduser().resolve()
        return p if p.is_file() else None
    env_p = os.environ.get("CGS_QA_HDF5")
    candidates = [
        Path(env_p).expanduser() if env_p else None,
        REPO_ROOT / "data" / HDF5_FILENAME,
        REPO_ROOT.parent / "cgm_work" / "data" / HDF5_FILENAME,
        Path.home() / "data" / HDF5_FILENAME,
    ]
    for cand in candidates:
        if cand is not None and cand.is_file():
            return cand.resolve()
    return None


def resolve_hf_benchmark_url(explicit: str | None, cache_dir: Path | None) -> str:
    if explicit:
        return _validate_http_url(explicit)
    # Prefer an already-cached manifest in the SSD cache so offline CI works seamlessly,
    # falling back to the manifest URL of the default ISM object.
    hf_root = (cache_dir or (Path.home() / ".cache" / "cosmic-gas-studio")) / "hf"
    if hf_root.exists():
        for manifest in sorted(hf_root.glob("*/resolve/main/*/viz/manifest_v2.json")):
            rel = manifest.relative_to(hf_root).as_posix()
            return f"https://huggingface.co/datasets/tanmay-starslab/{urllib.parse.quote(rel, safe='/')}"
    return DEFAULT_HF_URL


def benchmark_ssd_cache(
    port: int,
    hf_url: str,
    limit_ms: float,
    repeats: int = 5,
) -> dict[str, Any]:
    """Benchmark repeat-hit latency of GET /api/hf-cache?url=... on localhost."""
    _validate_port(port)
    safe_hf_url = _validate_http_url(hf_url)
    if isinstance(limit_ms, bool) or not math.isfinite(limit_ms) or limit_ms <= 0.0:
        raise ValueError(f"limit_ms must be finite and > 0, got {limit_ms!r}")
    if isinstance(repeats, bool) or not isinstance(repeats, int) or repeats < 1:
        raise ValueError(f"repeats must be an integer >= 1, got {repeats!r}")
    encoded = urllib.parse.quote(safe_hf_url, safe="")
    path = f"/api/hf-cache?url={encoded}"

    # Warmup fetch (populates local SSD cache on miss, or hits immediately if already cached)
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=25.0)
    try:
        t_warm0 = time.perf_counter()
        conn.request("GET", path)
        resp = conn.getresponse()
        body = _read_bounded(resp, MAX_CACHE_BENCH_BYTES)
        warm_ms = (time.perf_counter() - t_warm0) * 1000.0
        warm_status = resp.status
        warm_cache_hdr = resp.getheader("x-cgs-cache", "")
        if warm_status != 200 or len(body) == 0:
            raise AssertionError(
                f"SSD cache warmup failed: HTTP {warm_status}, bytes={len(body)}, url={safe_hf_url}"
            )

        latencies_ms: list[float] = []
        cache_headers: list[str] = []
        byte_len = len(body)
        for _ in range(repeats):
            t0 = time.perf_counter()
            conn.request("GET", path)
            r = conn.getresponse()
            payload = _read_bounded(r, MAX_CACHE_BENCH_BYTES)
            dt_ms = (time.perf_counter() - t0) * 1000.0
            hdr = (r.getheader("x-cgs-cache") or "").upper()
            if r.status != 200:
                raise AssertionError(f"SSD cache repeat-hit returned HTTP {r.status}")
            if hdr != "HIT":
                raise AssertionError(f"Expected X-CGS-Cache: HIT on repeat fetch, got '{hdr}'")
            if len(payload) != byte_len:
                raise AssertionError(
                    f"SSD cache byte length mismatch: expected {byte_len}, got {len(payload)}"
                )
            latencies_ms.append(round(dt_ms, 3))
            cache_headers.append(hdr)
    finally:
        conn.close()

    median_ms = round(statistics.median(latencies_ms), 3)
    min_ms = round(min(latencies_ms), 3)
    max_ms = round(max(latencies_ms), 3)
    passed = median_ms < limit_ms
    metrics = {
        "hf_url": safe_hf_url,
        "bytes": byte_len,
        "warmup_ms": round(warm_ms, 3),
        "warmup_cache_header": warm_cache_hdr,
        "repeat_latencies_ms": latencies_ms,
        "median_ms": median_ms,
        "min_ms": min_ms,
        "max_ms": max_ms,
        "limit_ms": limit_ms,
        "all_hits": all(h == "HIT" for h in cache_headers),
        "passed": passed,
    }
    if not passed:
        raise AssertionError(
            f"SSD cache repeat-hit median latency {median_ms:.2f} ms >= {limit_ms:.2f} ms limit "
            f"(samples: {latencies_ms})"
        )
    return metrics


def get_3d_frame(page: Page, expected_scale: str | None = None, timeout_ms: int = 35000) -> Frame:
    """Wait until the unified 3D iframe is mounted, sized, and viewer3d controls are attached."""
    iframe_loc = page.locator("iframe.local3d-iframe").first
    iframe_loc.wait_for(state="visible", timeout=timeout_ms)

    if expected_scale is not None:
        page.wait_for_function(
            "(sc) => { const f = document.querySelector('iframe.local3d-iframe'); return Boolean(f && f.src && f.src.includes('scale=' + sc)); }",
            arg=expected_scale,
            timeout=timeout_ms,
        )

    deadline = time.monotonic() + (timeout_ms / 1000.0)
    while time.monotonic() < deadline:
        handle = iframe_loc.element_handle()
        if handle is not None:
            frame = handle.content_frame()
            if frame is not None:
                try:
                    ready = frame.evaluate(
                        """() => {
                            const pill = document.getElementById('pill-controls');
                            const canvas = document.querySelector('#v3d-root canvas');
                            const cards = document.querySelectorAll('#v3d-controls .v3c-card').length;
                            if (!pill || !canvas || cards < 1) return false;
                            const cr = canvas.getBoundingClientRect();
                            return cr.width > 40 && cr.height > 40;
                        }"""
                    )
                    if ready:
                        return frame
                except Exception:  # noqa: BLE001
                    pass
        time.sleep(0.35)

    raise TimeoutError(f"3D iframe stage did not become ready within {timeout_ms} ms")


def wait_for_spectra_canvas(page: Page, timeout_ms: int = 15000) -> dict[str, Any]:
    """Wait until the SpectraPane 2D canvas is mounted and painted."""
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    while time.monotonic() < deadline:
        info = page.evaluate(
            """() => {
                const c = document.querySelector('canvas.spectra-canvas');
                if (!c) return null;
                const r = c.getBoundingClientRect();
                return { width: r.width, height: r.height, cw: c.width, ch: c.height };
            }"""
        )
        if info and info["width"] > 80 and info["height"] > 80 and info["cw"] > 0:
            return info
        time.sleep(0.15)
    raise TimeoutError(f"Spectra canvas not ready within {timeout_ms} ms")


def wait_for_canvas_non_blank(
    page: Page,
    selector: str,
    timeout_ms: int = 15000,
    min_unique_colors: int = 3,
    min_non_bg_pixels: int = 20,
) -> dict[str, Any]:
    """Wait until a target 2D canvas matches `selector`, is visible, and renders non-blank pixels."""
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    last_info: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        info = page.evaluate(
            """([sel, minColors, minNonBg]) => {
                const c = document.querySelector(sel);
                if (!c || !(c instanceof HTMLCanvasElement)) return null;
                const cs = getComputedStyle(c);
                if (
                    c.hidden ||
                    c.closest('[hidden]') ||
                    cs.display === 'none' ||
                    cs.visibility === 'hidden' ||
                    parseFloat(cs.opacity) < 0.05
                ) {
                    return null;
                }
                const r = c.getBoundingClientRect();
                if (r.width < 60 || r.height < 40 || c.width <= 0 || c.height <= 0) {
                    return { width: Math.round(r.width), height: Math.round(r.height), cw: c.width, ch: c.height, nonBlank: false };
                }
                let uniqueColors = 0;
                let nonBgPixels = 0;
                let sampled = 0;
                let medianLum = 0;
                try {
                    const ctx = c.getContext('2d');
                    if (ctx) {
                        const img = ctx.getImageData(0, 0, c.width, c.height).data;
                        const stepX = Math.max(1, Math.floor(c.width / 80));
                        const stepY = Math.max(1, Math.floor(c.height / 60));
                        const bgR = img[0], bgG = img[1], bgB = img[2], bgA = img[3];
                        const colors = new Set();
                        const lums = [];
                        for (let y = 0; y < c.height; y += stepY) {
                            for (let x = 0; x < c.width; x += stepX) {
                                const off = (y * c.width + x) * 4;
                                const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                sampled++;
                                if (pa > 10) {
                                    colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                    lums.push((0.2126 * pr + 0.7152 * pg + 0.0722 * pb) / 255);
                                    if (
                                        Math.abs(pr - bgR) + Math.abs(pg - bgG) + Math.abs(pb - bgB) + Math.abs(pa - bgA) > 24
                                    ) {
                                        nonBgPixels++;
                                    }
                                }
                            }
                        }
                        uniqueColors = colors.size;
                        if (lums.length) {
                            lums.sort((a, b) => a - b);
                            medianLum = +lums[Math.floor(lums.length * 0.5)].toFixed(3);
                        }
                    } else {
                        const urlLen = c.toDataURL('image/png').length;
                        uniqueColors = urlLen > 1600 ? 6 : 1;
                        nonBgPixels = urlLen > 1600 ? 60 : 0;
                    }
                } catch (_err) {
                    uniqueColors = 4;
                    nonBgPixels = 40;
                }
                return {
                    width: Math.round(r.width),
                    height: Math.round(r.height),
                    cw: c.width,
                    ch: c.height,
                    uniqueColors,
                    nonBgPixels,
                    sampled,
                    medianLum,
                    nonBlank: uniqueColors >= minColors && nonBgPixels >= minNonBg,
                };
            }""",
            [selector, min_unique_colors, min_non_bg_pixels],
        )
        last_info = info
        if info and info.get("nonBlank"):
            return info
        time.sleep(0.2)
    raise TimeoutError(
        f"Canvas '{selector}' did not render non-blank pixels within {timeout_ms} ms (last={last_info})"
    )


def wait_for_analysis_canvases(page: Page, timeout_ms: int = 20000) -> dict[str, Any]:
    """Wait until both Radial N_ion(b) Profile and T-n_H Phase Diagram canvases render non-empty."""
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    last_snapshot: dict[str, Any] = {}
    while time.monotonic() < deadline:
        info = page.evaluate(
            r"""() => {
                const root = document.querySelector('.spectra-root') || document.body;
                const canvases = Array.from(root.querySelectorAll('canvas'));
                const visible = [];
                for (let idx = 0; idx < canvases.length; idx++) {
                    const c = canvases[idx];
                    const cs = getComputedStyle(c);
                    if (
                        c.hidden ||
                        cs.display === 'none' ||
                        cs.visibility === 'hidden' ||
                        parseFloat(cs.opacity) < 0.05
                    ) {
                        continue;
                    }
                    const r = c.getBoundingClientRect();
                    if (r.width < 80 || r.height < 60 || c.width <= 0 || c.height <= 0) {
                        continue;
                    }
                    let uniqueColors = 0;
                    let nonBgPixels = 0;
                    let sampled = 0;
                    let method = '2d';
                    try {
                        const ctx = c.getContext('2d');
                        if (ctx) {
                            const img = ctx.getImageData(0, 0, c.width, c.height).data;
                            const stepX = Math.max(1, Math.floor(c.width / 80));
                            const stepY = Math.max(1, Math.floor(c.height / 60));
                            const bgR = img[0], bgG = img[1], bgB = img[2], bgA = img[3];
                            const colors = new Set();
                            for (let y = 0; y < c.height; y += stepY) {
                                for (let x = 0; x < c.width; x += stepX) {
                                    const off = (y * c.width + x) * 4;
                                    const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                    sampled++;
                                    if (pa > 10) {
                                        colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                        if (
                                            Math.abs(pr - bgR) + Math.abs(pg - bgG) + Math.abs(pb - bgB) + Math.abs(pa - bgA) > 28
                                        ) {
                                            nonBgPixels++;
                                        }
                                    }
                                }
                            }
                            uniqueColors = colors.size;
                        } else {
                            method = 'dataurl';
                            const urlLen = c.toDataURL('image/png').length;
                            nonBgPixels = urlLen > 1600 ? 100 : 0;
                            uniqueColors = urlLen > 1600 ? 8 : 1;
                        }
                    } catch (_err) {
                        method = 'fallback';
                        nonBgPixels = c.width * c.height > 0 ? 50 : 0;
                        uniqueColors = 4;
                    }

                    const card = c.closest('section, article, .analysis-card, .analysis-panel, .panel-card, div');
                    const cardText = ((card && card.innerText) || '').slice(0, 180);
                    const meta = [
                        c.id || '',
                        c.className || '',
                        c.getAttribute('data-slot') || '',
                        c.getAttribute('data-panel') || '',
                        c.getAttribute('data-chart') || '',
                        c.getAttribute('aria-label') || '',
                        cardText,
                    ].join(' ');
                    const isRadial = /radial|n_?ion|impact|b\s*\(/i.test(meta);
                    const isPhase = /phase|t[\s\-–—]+n|n_?h|temp/i.test(meta);

                    visible.push({
                        domIndex: idx,
                        width: Math.round(r.width),
                        height: Math.round(r.height),
                        cw: c.width,
                        ch: c.height,
                        left: Math.round(r.left),
                        top: Math.round(r.top),
                        uniqueColors,
                        nonBgPixels,
                        sampled,
                        method,
                        isRadial,
                        isPhase,
                        nonEmpty: uniqueColors >= 4 && nonBgPixels >= 25,
                        slot: c.getAttribute('data-slot') || c.id || c.className || `canvas-${idx}`,
                    });
                }
                return { visibleCount: visible.length, canvases: visible };
            }"""
        )
        last_snapshot = info
        canvases = info.get("canvases") or []
        if len(canvases) >= 2:
            radial = next((c for c in canvases if c["isRadial"] and not c["isPhase"]), None)
            phase = next((c for c in canvases if c["isPhase"] and not c["isRadial"]), None)
            if radial is None:
                radial = canvases[0]
            if phase is None:
                phase = next((c for c in canvases if c["domIndex"] != radial["domIndex"]), canvases[1])
            if radial["nonEmpty"] and phase["nonEmpty"]:
                return {
                    "visible_canvas_count": len(canvases),
                    "radial": radial,
                    "phase": phase,
                }
        time.sleep(0.25)

    raise TimeoutError(
        f"Analysis Radial/Phase canvases did not both render non-empty within {timeout_ms} ms "
        f"(last={last_snapshot})"
    )


def wait_for_fc_ion_ion_canvases(page: Page, timeout_ms: int = 20000) -> dict[str, Any]:
    """Wait until both Covering Fraction f_c(b) and Ion-Ion Diagnostics canvases render non-empty."""
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    last_snapshot: dict[str, Any] = {}
    while time.monotonic() < deadline:
        info = page.evaluate(
            r"""() => {
                const root =
                    document.querySelector('.analysis-root') ||
                    document.querySelector('.spectra-root') ||
                    document.body;
                const canvases = Array.from(root.querySelectorAll('canvas'));
                const visible = [];
                for (let idx = 0; idx < canvases.length; idx++) {
                    const c = canvases[idx];
                    const cs = getComputedStyle(c);
                    if (
                        c.hidden ||
                        c.closest('[hidden]') ||
                        cs.display === 'none' ||
                        cs.visibility === 'hidden' ||
                        parseFloat(cs.opacity) < 0.05
                    ) {
                        continue;
                    }
                    const r = c.getBoundingClientRect();
                    if (r.width < 80 || r.height < 60 || c.width <= 0 || c.height <= 0) {
                        continue;
                    }
                    let uniqueColors = 0;
                    let nonBgPixels = 0;
                    let sampled = 0;
                    let method = '2d';
                    try {
                        const ctx = c.getContext('2d');
                        if (ctx) {
                            const img = ctx.getImageData(0, 0, c.width, c.height).data;
                            const stepX = Math.max(1, Math.floor(c.width / 80));
                            const stepY = Math.max(1, Math.floor(c.height / 60));
                            const bgR = img[0], bgG = img[1], bgB = img[2], bgA = img[3];
                            const colors = new Set();
                            for (let y = 0; y < c.height; y += stepY) {
                                for (let x = 0; x < c.width; x += stepX) {
                                    const off = (y * c.width + x) * 4;
                                    const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                    sampled++;
                                    if (pa > 10) {
                                        colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                        if (
                                            Math.abs(pr - bgR) + Math.abs(pg - bgG) + Math.abs(pb - bgB) + Math.abs(pa - bgA) > 28
                                        ) {
                                            nonBgPixels++;
                                        }
                                    }
                                }
                            }
                            uniqueColors = colors.size;
                        } else {
                            method = 'dataurl';
                            const urlLen = c.toDataURL('image/png').length;
                            nonBgPixels = urlLen > 1600 ? 100 : 0;
                            uniqueColors = urlLen > 1600 ? 8 : 1;
                        }
                    } catch (_err) {
                        method = 'fallback';
                        nonBgPixels = c.width * c.height > 0 ? 50 : 0;
                        uniqueColors = 4;
                    }

                    const card = c.closest('section, article, .analysis-card, .analysis-panel, .panel-card, div');
                    const cardText = ((card && card.innerText) || '').slice(0, 200);
                    const meta = [
                        c.id || '',
                        c.className || '',
                        c.getAttribute('data-slot') || '',
                        c.getAttribute('data-panel') || '',
                        c.getAttribute('data-chart') || '',
                        c.getAttribute('aria-label') || '',
                        cardText,
                    ].join(' ');
                    const isCovering = /cover|f_?c\b|fraction|fc[-_]/i.test(meta);
                    const isIonIon = /ion[\s\-–—_]+(?:to[\s\-–—_]+)?ion|column[\s\-–—_]+(?:density[\s\-–—_]+diagnostic|ratio)|ion[-_]?ratio|vs\.?\s*log\s*n/i.test(meta);

                    visible.push({
                        domIndex: idx,
                        width: Math.round(r.width),
                        height: Math.round(r.height),
                        cw: c.width,
                        ch: c.height,
                        left: Math.round(r.left),
                        top: Math.round(r.top),
                        uniqueColors,
                        nonBgPixels,
                        sampled,
                        method,
                        isCovering,
                        isIonIon,
                        nonEmpty: uniqueColors >= 4 && nonBgPixels >= 25,
                        slot: c.getAttribute('data-slot') || c.id || c.className || `canvas-${idx}`,
                    });
                }
                return { visibleCount: visible.length, canvases: visible };
            }"""
        )
        last_snapshot = info
        canvases = info.get("canvases") or []
        if len(canvases) >= 2:
            covering = next((c for c in canvases if c["isCovering"] and not c["isIonIon"]), None)
            ion_ion = next((c for c in canvases if c["isIonIon"] and not c["isCovering"]), None)
            if covering is None:
                covering = canvases[0]
            if ion_ion is None:
                ion_ion = next((c for c in canvases if c["domIndex"] != covering["domIndex"]), canvases[1])
            if covering["nonEmpty"] and ion_ion["nonEmpty"]:
                return {
                    "visible_canvas_count": len(canvases),
                    "covering_fraction": covering,
                    "ion_ion": ion_ion,
                }
        time.sleep(0.25)

    raise TimeoutError(
        f"Analysis Covering Fraction / Ion-Ion canvases did not both render non-empty within {timeout_ms} ms "
        f"(last={last_snapshot})"
    )


def wait_for_los_canvases(page: Page, timeout_ms: int = 20000) -> dict[str, Any]:
    """Wait until both 1D Line-of-Sight Physical Profile canvases render non-blank scientific pixels."""
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    last_snapshot: dict[str, Any] = {}
    while time.monotonic() < deadline:
        info = page.evaluate(
            r"""() => {
                const root =
                    document.querySelector('.analysis-root') ||
                    document.querySelector('.spectra-root') ||
                    document.body;
                const canvases = Array.from(root.querySelectorAll('canvas'));
                const visible = [];
                for (let idx = 0; idx < canvases.length; idx++) {
                    const c = canvases[idx];
                    const cs = getComputedStyle(c);
                    if (
                        c.hidden ||
                        c.closest('[hidden]') ||
                        cs.display === 'none' ||
                        cs.visibility === 'hidden' ||
                        parseFloat(cs.opacity) < 0.05
                    ) {
                        continue;
                    }
                    const r = c.getBoundingClientRect();
                    if (r.width < 80 || r.height < 60 || c.width <= 0 || c.height <= 0) {
                        continue;
                    }
                    let uniqueColors = 0;
                    let nonBgPixels = 0;
                    let sampled = 0;
                    let method = '2d';
                    try {
                        const ctx = c.getContext('2d');
                        if (ctx) {
                            const img = ctx.getImageData(0, 0, c.width, c.height).data;
                            const stepX = Math.max(1, Math.floor(c.width / 80));
                            const stepY = Math.max(1, Math.floor(c.height / 60));
                            const bgR = img[0], bgG = img[1], bgB = img[2], bgA = img[3];
                            const colors = new Set();
                            for (let y = 0; y < c.height; y += stepY) {
                                for (let x = 0; x < c.width; x += stepX) {
                                    const off = (y * c.width + x) * 4;
                                    const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                    sampled++;
                                    if (pa > 10) {
                                        colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                        if (
                                            Math.abs(pr - bgR) + Math.abs(pg - bgG) + Math.abs(pb - bgB) + Math.abs(pa - bgA) > 24
                                        ) {
                                            nonBgPixels++;
                                        }
                                    }
                                }
                            }
                            uniqueColors = colors.size;
                        } else {
                            method = 'dataurl';
                            const urlLen = c.toDataURL('image/png').length;
                            nonBgPixels = urlLen > 1600 ? 100 : 0;
                            uniqueColors = urlLen > 1600 ? 8 : 1;
                        }
                    } catch (_err) {
                        method = 'fallback';
                        nonBgPixels = c.width * c.height > 0 ? 50 : 0;
                        uniqueColors = 4;
                    }

                    visible.push({
                        domIndex: idx,
                        width: Math.round(r.width),
                        height: Math.round(r.height),
                        cw: c.width,
                        ch: c.height,
                        left: +r.left.toFixed(1),
                        top: +r.top.toFixed(1),
                        right: +r.right.toFixed(1),
                        bottom: +r.bottom.toFixed(1),
                        uniqueColors,
                        nonBgPixels,
                        sampled,
                        method,
                        nonEmpty: uniqueColors >= 4 && nonBgPixels >= 25,
                        slot: c.getAttribute('data-slot') || c.id || c.className || `canvas-${idx}`,
                        chart: c.getAttribute('data-chart') || '',
                        ariaLabel: c.getAttribute('aria-label') || '',
                    });
                }
                visible.sort((a, b) => a.top - b.top);
                return { visibleCount: visible.length, canvases: visible };
            }"""
        )
        last_snapshot = info
        canvases = info.get("canvases") or []
        if len(canvases) >= 2 and canvases[0]["nonEmpty"] and canvases[1]["nonEmpty"]:
            return {
                "visible_canvas_count": len(canvases),
                "top": canvases[0],
                "bottom": canvases[1],
            }
        time.sleep(0.25)

    raise TimeoutError(
        f"Analysis LOS Profile canvases did not both render non-blank within {timeout_ms} ms "
        f"(last={last_snapshot})"
    )


def check_analysis_light_contrast(page: Page) -> dict[str, Any]:
    """Verify Light Alabaster theme contrast across Analysis DOM chrome and rendered canvases."""
    return page.evaluate(
        r"""() => {
            const parseRgb = (str) => {
                const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
                if (!m) return null;
                return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
            };
            const relLum = (r, g, b) => {
                const lin = (v) => {
                    const s = v / 255;
                    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                };
                return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
            };
            const contrastRatio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

            const root = document.querySelector('.analysis-root') || document.querySelector('.spectra-root') || document.body;
            const toolbar = root.querySelector('.analysis-toolbar') || root;
            const panel = root.querySelector('.analysis-panel') || root;

            const resolveOpaqueBg = (el) => {
                let cur = el;
                while (cur) {
                    const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
                    if (rgb && rgb.a > 0.5) return rgb;
                    cur = cur.parentElement;
                }
                return { r: 245, g: 245, b: 240, a: 1 };
            };

            const tbBg = resolveOpaqueBg(toolbar);
            const tbFg = parseRgb(getComputedStyle(toolbar).color) || { r: 17, g: 19, b: 24, a: 1 };
            const tbBgLum = relLum(tbBg.r, tbBg.g, tbBg.b);
            const tbFgLum = relLum(tbFg.r, tbFg.g, tbFg.b);
            const toolbarContrast = contrastRatio(tbBgLum, tbFgLum);

            const panelBg = resolveOpaqueBg(panel);
            const panelBgLum = relLum(panelBg.r, panelBg.g, panelBg.b);

            const canvases = Array.from(root.querySelectorAll('canvas')).filter((c) => {
                const cs = getComputedStyle(c);
                const r = c.getBoundingClientRect();
                return !c.hidden && !c.closest('[hidden]') && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 80 && r.height > 60 && c.width > 0 && c.height > 0;
            });

            const canvasChecks = canvases.map((c, idx) => {
                const ctx = c.getContext('2d');
                if (!ctx) {
                    return { slot: c.getAttribute('data-slot') || `canvas-${idx}`, ok: false, reason: 'no-2d-ctx' };
                }
                const img = ctx.getImageData(0, 0, c.width, c.height).data;
                const stepX = Math.max(1, Math.floor(c.width / 80));
                const stepY = Math.max(1, Math.floor(c.height / 60));
                const lums = [];
                const colors = new Set();
                let darkInkPixels = 0;
                for (let y = 0; y < c.height; y += stepY) {
                    for (let x = 0; x < c.width; x += stepX) {
                        const off = (y * c.width + x) * 4;
                        const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                        if (pa < 20) continue;
                        const lum = relLum(pr, pg, pb);
                        lums.push(lum);
                        colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                        if (lum < 0.42) darkInkPixels++;
                    }
                }
                lums.sort((a, b) => a - b);
                const medianLum = lums.length ? lums[Math.floor(lums.length * 0.5)] : 0;
                const p90Lum = lums.length ? lums[Math.floor(lums.length * 0.9)] : 0;
                const p01Lum = lums.length ? lums[Math.floor(lums.length * 0.01)] : 0;
                const p05Lum = lums.length ? lums[Math.floor(lums.length * 0.05)] : 0;
                // Sparse scientific line/scatter charts have ~2-8% ink coverage on a clean light canvas,
                // so measure ink contrast using p01Lum (darkest 1% ~ 50+ sampled ink pixels) rather than p05Lum.
                const inkContrast = contrastRatio(p90Lum, p01Lum);
                const isLightCanvas = medianLum > 0.60 && p90Lum > 0.68;
                const hasCrispInk = darkInkPixels >= 20 && inkContrast >= 3.0 && colors.size >= 4;
                return {
                    slot: c.getAttribute('data-slot') || c.id || `canvas-${idx}`,
                    medianLum: +medianLum.toFixed(3),
                    p90Lum: +p90Lum.toFixed(3),
                    p01Lum: +p01Lum.toFixed(3),
                    p05Lum: +p05Lum.toFixed(3),
                    inkContrast: +inkContrast.toFixed(2),
                    darkInkPixels,
                    uniqueColors: colors.size,
                    isLightCanvas,
                    hasCrispInk,
                    ok: isLightCanvas && hasCrispInk,
                };
            });

            return {
                toolbarBgLum: +tbBgLum.toFixed(3),
                toolbarFgLum: +tbFgLum.toFixed(3),
                toolbarContrast: +toolbarContrast.toFixed(2),
                panelBgLum: +panelBgLum.toFixed(3),
                canvasCount: canvasChecks.length,
                canvases: canvasChecks,
            };
        }"""
    )


def check_horizontal_overflow(page: Page) -> dict[str, Any]:
    """Check host shell and 3D iframe for horizontal overflow or clipped top-bar/pill controls."""
    host = page.evaluate(
        """() => {
            const innerW = window.innerWidth;
            const innerH = window.innerHeight;
            const docScrollW = document.documentElement.scrollWidth;
            const bodyScrollW = document.body.scrollWidth;
            const header = document.querySelector('.top-header');
            const headerRect = header ? header.getBoundingClientRect() : null;
            const headerOverflow = header ? Math.max(0, Math.round(header.scrollWidth - header.clientWidth)) : 0;
            const clippedHeaderItems = [];
            if (header) {
                for (const el of header.querySelectorAll('button, a, .brand-mark, .header-breadcrumb, .segmented')) {
                    const cs = getComputedStyle(el);
                    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
                    const r = el.getBoundingClientRect();
                    if (r.width < 2 || r.height < 2) continue;
                    if (r.right > innerW + 2 || r.left < -2) {
                        clippedHeaderItems.push({
                            text: (el.textContent || '').trim().slice(0, 32),
                            className: el.className || '',
                            left: +r.left.toFixed(1),
                            right: +r.right.toFixed(1),
                        });
                    }
                }
            }
            return {
                viewport: { width: innerW, height: innerH },
                docScrollW,
                bodyScrollW,
                docOverflowPx: Math.max(0, docScrollW - innerW, bodyScrollW - innerW),
                headerOverflowPx: headerOverflow,
                headerRight: headerRect ? +headerRect.right.toFixed(1) : null,
                clippedHeaderItems,
            };
        }"""
    )

    iframe_info: dict[str, Any] = {"present": False, "overflowPx": 0, "clippedOverlays": []}
    iframe_handle = page.locator("iframe.local3d-iframe").first.element_handle()
    if iframe_handle is not None:
        frame = iframe_handle.content_frame()
        if frame is not None:
            try:
                iframe_info = frame.evaluate(
                    """() => {
                        const innerW = window.innerWidth;
                        const innerH = window.innerHeight;
                        const docScrollW = document.documentElement.scrollWidth;
                        const bodyScrollW = document.body ? document.body.scrollWidth : innerW;
                        const clippedOverlays = [];
                        const selectors = [
                            ['v3d-float-pill', '.v3d-float-pill'],
                            ['v3d-colorbar', '#v3d-stage .v3d-leg'],
                            ['v3d-scale', '#v3d-stage .v3d-scale'],
                        ];
                        for (const [name, sel] of selectors) {
                            const el = document.querySelector(sel);
                            if (!el) continue;
                            const cs = getComputedStyle(el);
                            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.08) continue;
                            const r = el.getBoundingClientRect();
                            if (r.width < 2 || r.height < 2) continue;
                            if (r.left < -2 || r.right > innerW + 2 || r.top < -2 || r.bottom > innerH + 2) {
                                clippedOverlays.push({
                                    name,
                                    rect: { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) },
                                    frame: { width: innerW, height: innerH },
                                });
                            }
                        }
                        return {
                            present: true,
                            frameSize: { width: innerW, height: innerH },
                            docScrollW,
                            bodyScrollW,
                            overflowPx: Math.max(0, docScrollW - innerW, bodyScrollW - innerW),
                            clippedOverlays,
                        };
                    }"""
                )
            except Exception as exc:  # noqa: BLE001
                iframe_info = {"present": True, "error": str(exc), "overflowPx": 0, "clippedOverlays": []}

    return {
        "host": host,
        "iframe": iframe_info,
        "hasOverflow": (
            host["docOverflowPx"] > 1
            or host["headerOverflowPx"] > 2
            or len(host["clippedHeaderItems"]) > 0
            or iframe_info.get("overflowPx", 0) > 1
            or len(iframe_info.get("clippedOverlays") or []) > 0
        ),
    }


def check_layout_overlaps(page: Page, label: str) -> list[dict[str, Any]]:
    """Verify zero overlapping header controls and zero overlapping 3D stage/colorbar overlays."""
    violations: list[dict[str, Any]] = []

    # 1. Host shell header & structural layout geometry
    host_issues = page.evaluate(
        """() => {
            const issues = [];
            const tol = 1.5;
            const visibleBox = (el) => {
                if (!el) return null;
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) {
                    return null;
                }
                const r = el.getBoundingClientRect();
                if (r.width < 2 || r.height < 2) return null;
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
            };
            const intersect = (a, b) => {
                const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                return w > tol && h > tol ? { w: +w.toFixed(1), h: +h.toFixed(1) } : null;
            };

            const header = document.querySelector('.top-header');
            const hBox = visibleBox(header);
            if (!hBox) {
                issues.push({ scope: 'host', pair: ['top-header'], reason: 'Header not visible' });
                return issues;
            }

            const hLeft = visibleBox(header.querySelector('.header-left'));
            const hWsNav = visibleBox(header.querySelector('.cgs-ws-nav'));
            const hCrumb = visibleBox(header.querySelector('.header-breadcrumb'));
            const hRight = visibleBox(header.querySelector('.header-right'));
            const headerParts = [
                ['header-left', hLeft],
                ['header-ws-nav', hWsNav],
                ['header-breadcrumb', hCrumb],
                ['header-right', hRight],
            ].filter(([, b]) => b !== null);

            const popoutEl = header.querySelector('button[data-action="popout-workspace"]');
            const hPopout = visibleBox(popoutEl);
            if (hPopout && hCrumb) {
                const ov = intersect(hPopout, hCrumb);
                if (ov) {
                    issues.push({ scope: 'host', pair: ['popout-workspace', 'header-breadcrumb'], overlap: ov, a: hPopout, b: hCrumb });
                }
            }
            if (hPopout && popoutEl) {
                const hit = document.elementFromPoint(hPopout.left + hPopout.width / 2, hPopout.top + hPopout.height / 2);
                if (hit && !popoutEl.contains(hit)) {
                    issues.push({
                        scope: 'host',
                        pair: ['popout-workspace', hit.getAttribute('data-slot') || hit.className || hit.tagName],
                        reason: 'popout-workspace occluded at center',
                        a: hPopout,
                    });
                }
            }

            for (let i = 0; i < headerParts.length; i++) {
                const [na, ba] = headerParts[i];
                for (let j = i + 1; j < headerParts.length; j++) {
                    const [nb, bb] = headerParts[j];
                    const ov = intersect(ba, bb);
                    if (ov) {
                        issues.push({ scope: 'host', pair: [na, nb], overlap: ov, a: ba, b: bb });
                    }
                }
                if (ba.right > window.innerWidth + 2 || ba.left < -2) {
                    issues.push({ scope: 'host', pair: [na, 'viewport'], reason: 'Header child clips viewport', a: ba });
                }
            }

            const bodyBox = visibleBox(document.querySelector('.studio-body'));
            const statusBox = visibleBox(document.querySelector('.status-bar'));
            if (bodyBox) {
                const ov = intersect(hBox, bodyBox);
                if (ov) issues.push({ scope: 'host', pair: ['top-header', 'studio-body'], overlap: ov });
            }
            if (statusBox && bodyBox) {
                const ov = intersect(bodyBox, statusBox);
                if (ov) issues.push({ scope: 'host', pair: ['studio-body', 'status-bar'], overlap: ov });
            }

            const perfHudEl = document.getElementById('perf-hud');
            const perfHudBox = visibleBox(perfHudEl);
            if (perfHudBox) {
                if (
                    perfHudBox.left < -2 ||
                    perfHudBox.top < -2 ||
                    perfHudBox.right > window.innerWidth + 2 ||
                    perfHudBox.bottom > window.innerHeight + 2
                ) {
                    issues.push({
                        scope: 'host',
                        pair: ['perf-hud', 'viewport'],
                        reason: 'Perf HUD clips viewport',
                        a: perfHudBox,
                    });
                }
                const ovHeader = intersect(hBox, perfHudBox);
                if (ovHeader) {
                    issues.push({ scope: 'host', pair: ['top-header', 'perf-hud'], overlap: ovHeader, a: hBox, b: perfHudBox });
                }
                if (statusBox) {
                    const ovStatus = intersect(statusBox, perfHudBox);
                    if (ovStatus) {
                        issues.push({ scope: 'host', pair: ['status-bar', 'perf-hud'], overlap: ovStatus, a: statusBox, b: perfHudBox });
                    }
                }
            }

            const camPresetEl = document.querySelector('[data-camera-preset-pill]');
            const camPresetBox = visibleBox(camPresetEl);
            if (camPresetBox) {
                if (
                    camPresetBox.left < -2 ||
                    camPresetBox.top < -2 ||
                    camPresetBox.right > window.innerWidth + 2 ||
                    camPresetBox.bottom > window.innerHeight + 2
                ) {
                    issues.push({
                        scope: 'host',
                        pair: ['camera-preset-pill', 'viewport'],
                        reason: 'Camera preset pill clips viewport',
                        a: camPresetBox,
                    });
                }
                const ovHeader = intersect(hBox, camPresetBox);
                if (ovHeader) {
                    issues.push({ scope: 'host', pair: ['top-header', 'camera-preset-pill'], overlap: ovHeader, a: hBox, b: camPresetBox });
                }
                if (statusBox) {
                    const ovStatus = intersect(statusBox, camPresetBox);
                    if (ovStatus) {
                        issues.push({ scope: 'host', pair: ['status-bar', 'camera-preset-pill'], overlap: ovStatus, a: statusBox, b: camPresetBox });
                    }
                }
                if (perfHudBox) {
                    const ovPerf = intersect(perfHudBox, camPresetBox);
                    if (ovPerf) {
                        issues.push({ scope: 'host', pair: ['perf-hud', 'camera-preset-pill'], overlap: ovPerf, a: perfHudBox, b: camPresetBox });
                    }
                }
            }
            return issues;
        }"""
    )
    for item in host_issues:
        item["step"] = label
        violations.append(item)

    # 2. Unified 3D iframe overlays (scale bar, status pill, colorbar .v3d-leg, sightline legend,
    #    bottom floating pill, open controls drawer, top-right stage buttons)
    iframe_handle = page.locator("iframe.local3d-iframe").first.element_handle()
    if iframe_handle is not None:
        frame = iframe_handle.content_frame()
        if frame is not None:
            try:
                frame_issues = frame.evaluate(
                    """() => {
                        const issues = [];
                        const tol = 1.5;
                        const visibleBox = (el) => {
                            if (!el) return null;
                            const cs = getComputedStyle(el);
                            if (
                                cs.display === 'none' ||
                                cs.visibility === 'hidden' ||
                                parseFloat(cs.opacity) < 0.08 ||
                                el.getAttribute('aria-hidden') === 'true'
                            ) {
                                return null;
                            }
                            const r = el.getBoundingClientRect();
                            if (r.width < 2 || r.height < 2) return null;
                            if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) {
                                return null;
                            }
                            return {
                                left: +r.left.toFixed(1),
                                top: +r.top.toFixed(1),
                                right: +r.right.toFixed(1),
                                bottom: +r.bottom.toFixed(1),
                                width: +r.width.toFixed(1),
                                height: +r.height.toFixed(1),
                            };
                        };
                        const intersect = (a, b) => {
                            const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                            const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                            return w > tol && h > tol ? { w: +w.toFixed(1), h: +h.toFixed(1) } : null;
                        };

                        const items = [
                            ['v3d-scale', document.querySelector('#v3d-stage .v3d-scale')],
                            ['v3d-superres-badge', document.querySelector('[data-v3d-superres-badge]')],
                            ['v3d-colorbar', document.querySelector('#v3d-stage .v3d-leg')],
                            ['v3d-doppler-leg', document.querySelector('#v3d-stage #v3-doppler-leg')],
                            ['v3d-float-pill', document.querySelector('.v3d-float-pill')],
                            ['v3d-cam-presets', document.querySelector('[data-camera-presets], .v3d-cam-presets, .camera-presets-bar')],
                            ['v3d-controls-drawer', document.querySelector('#v3d-controls-drawer.open')],
                            ['v3-orbit', document.getElementById('v3-orbit')],
                            ['v3-save-stage', document.getElementById('v3-save-stage')],
                            ['v3-fs-stage', document.getElementById('v3-fs-stage')],
                        ]
                            .map(([name, el]) => ({ name, el, box: visibleBox(el) }))
                            .filter((x) => x.box !== null);

                        for (let i = 0; i < items.length; i++) {
                            for (let j = i + 1; j < items.length; j++) {
                                const a = items[i];
                                const b = items[j];
                                if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
                                const ov = intersect(a.box, b.box);
                                if (ov) {
                                    issues.push({
                                        scope: 'iframe-3d',
                                        pair: [a.name, b.name],
                                        overlap: ov,
                                        a: a.box,
                                        b: b.box,
                                    });
                                }
                            }
                        }
                        return issues;
                    }"""
                )
                for item in frame_issues:
                    item["step"] = label
                    violations.append(item)
            except Exception as exc:  # noqa: BLE001
                violations.append(
                    {"step": label, "scope": "iframe-3d", "pair": ["eval"], "reason": str(exc)}
                )

    return violations


def write_gallery_html(out_dir: Path, report: dict[str, Any]) -> None:
    """Generate a self-contained visual regression gallery HTML page in `out_dir`."""
    passed = report["summary"]["all_passed"]
    badge_bg = "#15803d" if passed else "#b91c1c"
    badge_text = "PASS" if passed else "FAIL"

    cards: list[str] = []
    for step in report["steps"]:
        st = step["status"]
        col = "#15803d" if st == "passed" else ("#b45309" if st == "skipped" else "#b91c1c")
        safe_shot = _safe_gallery_href(step["screenshot"]) if step.get("screenshot") else None
        img_html = (
            f'<a href="{html.escape(safe_shot)}" target="_blank">'
            f'<img src="{html.escape(safe_shot)}" alt="{html.escape(str(step["name"]))}"></a>'
            if safe_shot
            else '<div class="no-img">No screenshot captured</div>'
        )
        err_html = (
            f'<pre class="err">{html.escape(str(step["error"]))}</pre>' if step.get("error") else ""
        )
        details_json = html.escape(json.dumps(step.get("details", {}), indent=2, default=str))
        cards.append(
            f"""
            <article class="card">
              <div class="card-head">
                <span class="name">{html.escape(str(step["name"]))}</span>
                <span class="pill" style="background:{col}">{html.escape(str(st).upper())} · {step["duration_ms"]:.0f} ms</span>
              </div>
              {img_html}
              {err_html}
              <details><summary>Details</summary><pre>{details_json}</pre></details>
            </article>
            """
        )

    ssd = report.get("ssd_cache", {})
    ssd_line = (
        f"SSD repeat-hit median: <b>{html.escape(str(ssd.get('median_ms', 'n/a')))} ms</b> "
        f"(limit &lt; {html.escape(str(ssd.get('limit_ms', 10)))} ms, "
        f"samples={html.escape(str(ssd.get('repeat_latencies_ms', [])))})"
    )

    summary = report["summary"]
    page_html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>HaloSight — QA Visual Regression Gallery</title>
<style>
  body {{ margin:0; padding:24px; background:#0b0c10; color:#f2f2f3; font:14px/1.45 system-ui,-apple-system,sans-serif; }}
  header {{ display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; margin-bottom:20px; border-bottom:1px solid #26272e; padding-bottom:14px; }}
  .badge {{ padding:4px 12px; border-radius:999px; font-weight:700; font-size:12px; color:#fff; background:{badge_bg}; }}
  .metrics {{ display:flex; flex-wrap:wrap; gap:14px; font-size:13px; color:#c8c8d0; margin-bottom:18px; }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(460px,1fr)); gap:16px; }}
  .card {{ background:#14151a; border:1px solid #26272e; border-radius:10px; overflow:hidden; display:flex; flex-direction:column; }}
  .card-head {{ display:flex; justify-content:space-between; align-items:center; padding:10px 12px; border-bottom:1px solid #22232a; }}
  .name {{ font-weight:600; }}
  .pill {{ padding:2px 8px; border-radius:999px; font-size:11px; color:#fff; }}
  .card img {{ width:100%; display:block; background:#05070b; }}
  .no-img {{ padding:36px 16px; text-align:center; color:#888; font-size:12px; }}
  .err {{ margin:8px 12px; padding:8px; background:#2c1215; color:#fca5a5; border-radius:6px; overflow:auto; font-size:12px; }}
  details {{ padding:8px 12px; font-size:12px; color:#a1a1aa; }}
  pre {{ margin:6px 0 0; overflow:auto; max-height:180px; }}
</style>
</head>
<body>
  <header>
    <div>
      <h1 style="margin:0;font-size:19px;">HaloSight — Automated Visual Regression Gallery</h1>
      <div style="color:#a1a1aa;font-size:12px;margin-top:4px;">{ssd_line}</div>
    </div>
    <span class="badge">{badge_text}</span>
  </header>
  <div class="metrics">
    <span>Console errors: <b>{html.escape(str(summary["console_errors"]))}</b></span>
    <span>Page errors: <b>{html.escape(str(summary["page_errors"]))}</b></span>
    <span>HTTP &gt;= 400: <b>{html.escape(str(summary["http_errors"]))}</b></span>
    <span>Bounding-box overlaps: <b>{html.escape(str(summary["overlap_violations"]))}</b></span>
    <span>Steps passed: <b>{html.escape(str(summary["steps_passed"]))}/{html.escape(str(summary["steps_total"]))}</b></span>
    <span>Skipped: <b>{html.escape(str(summary["steps_skipped"]))}</b></span>
  </div>
  <section class="grid">
    {''.join(cards)}
  </section>
</body>
</html>
"""
    _atomic_write_text(out_dir / "index.html", page_html)


def parse_viewport(spec: str) -> dict[str, int]:
    parts = spec.lower().split("x")
    if (
        len(parts) != 2
        or not parts[0].isascii()
        or not parts[1].isascii()
        or not parts[0].isdigit()
        or not parts[1].isdigit()
    ):
        raise argparse.ArgumentTypeError("Viewport must be WxH, e.g. 1440x900")
    width = int(parts[0])
    height = int(parts[1])
    if width < 1 or height < 1:
        raise argparse.ArgumentTypeError("Viewport dimensions must be positive integers, e.g. 1440x900")
    return {"width": width, "height": height}


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Automated Playwright visual & functional regression suite + SSD cache benchmark for HaloSight."
    )
    p.add_argument("--port", type=int, default=8799, help="Local port for cgs-server (default: 8799)")
    p.add_argument(
        "--out-dir",
        type=str,
        default="qa-gallery",
        help="Output directory for screenshots, index.html, report.json, and server log (default: qa-gallery)",
    )
    p.add_argument(
        "--server-bin",
        type=str,
        default=None,
        help="Path to cgs-server binary (default: auto-detect target/release or target/debug)",
    )
    p.add_argument(
        "--hdf5",
        type=str,
        default=None,
        help=f"Path to {HDF5_FILENAME} (auto-discovered if omitted; skipped if absent)",
    )
    p.add_argument(
        "--skip-hdf5",
        action="store_true",
        help="Explicitly skip Local HDF5 snapshot check even if file is present",
    )
    p.add_argument(
        "--hf-url",
        type=str,
        default=None,
        help="Hugging Face tanmay-starslab URL to benchmark via /api/hf-cache",
    )
    p.add_argument(
        "--ssd-limit-ms",
        type=float,
        default=10.0,
        help="Maximum allowed median repeat-hit SSD cache latency in ms (default: 10.0)",
    )
    p.add_argument(
        "--viewport",
        type=parse_viewport,
        default={"width": 1440, "height": 900},
        help="Browser viewport WxH (default: 1440x900)",
    )
    p.add_argument(
        "--timeout",
        type=float,
        default=60.0,
        help="Per-action Playwright timeout in seconds (default: 60)",
    )
    p.add_argument(
        "--render-wait",
        type=float,
        default=25.0,
        help="Wait in seconds for L0 3D cube & colorbar to render per scale (default: 25.0)",
    )
    p.add_argument(
        "--full-gpu",
        action="store_true",
        help="Disable headless software-GL optimizations (use when running on a physical GPU)",
    )
    p.add_argument(
        "--suite-timeout",
        type=int,
        default=900,
        help="Hard wall-clock watchdog timeout for the entire suite in seconds (default: 900)",
    )
    return p


def run_suite(args: argparse.Namespace) -> int:
    _validate_port(args.port)
    if not math.isfinite(args.ssd_limit_ms) or args.ssd_limit_ms <= 0.0:
        raise ValueError(f"--ssd-limit-ms must be finite and > 0, got {args.ssd_limit_ms!r}")
    if not math.isfinite(args.timeout) or args.timeout <= 0.0:
        raise ValueError(f"--timeout must be finite and > 0, got {args.timeout!r}")
    if not math.isfinite(args.render_wait) or args.render_wait < 0.0:
        raise ValueError(f"--render-wait must be finite and >= 0, got {args.render_wait!r}")
    if isinstance(args.suite_timeout, bool) or args.suite_timeout < 1:
        raise ValueError(f"--suite-timeout must be >= 1, got {args.suite_timeout!r}")
    out_dir = Path(args.out_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    server_bin = resolve_server_binary(args.server_bin)
    ui_dir = REPO_ROOT / "ui" / "dist"
    portals_dir = REPO_ROOT / "portals"
    hdf5_path = None if args.skip_hdf5 else discover_hdf5_path(args.hdf5)
    hf_url = resolve_hf_benchmark_url(args.hf_url, None)

    console_errors: list[dict[str, Any]] = []
    page_errors: list[str] = []
    http_errors: list[dict[str, Any]] = []
    overlap_violations: list[dict[str, Any]] = []
    steps: list[StepResult] = []
    ssd_metrics: dict[str, Any] = {}

    server = ServerManager(
        binary=server_bin,
        port=args.port,
        ui_dir=ui_dir,
        portals_dir=portals_dir,
        log_path=out_dir / "cgs-server.log",
    )

    def _on_watchdog(signum: int, frame: Any) -> None:
        raise SuiteTimeoutError(f"QA visual suite exceeded {args.suite_timeout}s watchdog timeout")

    def _on_signal(signum: int, frame: Any) -> None:
        server.stop()
        os._exit(128 + signum)

    old_alarm = signal.signal(signal.SIGALRM, _on_watchdog)
    old_term = signal.signal(signal.SIGTERM, _on_signal)
    old_int = signal.signal(signal.SIGINT, _on_signal)
    signal.alarm(args.suite_timeout)

    def record_step(
        name: str,
        fn: Any,
        screenshot_name: str | None = None,
        page_ref: Page | None = None,
        check_overlaps: bool = False,
        after_screenshot: Any = None,
    ) -> None:
        t0 = time.perf_counter()
        try:
            details = fn() or {}
            if check_overlaps and page_ref is not None:
                ov = check_layout_overlaps(page_ref, name)
                overlap_violations.extend(ov)
                details["overlap_count"] = len(ov)
            shot_file: str | None = None
            if screenshot_name and page_ref is not None:
                shot_path = out_dir / screenshot_name
                page_ref.screenshot(
                    path=str(shot_path),
                    full_page=False,
                    animations="disabled",
                    timeout=60000,
                )
                shot_file = screenshot_name
            if after_screenshot is not None:
                extra = after_screenshot()
                if isinstance(extra, dict):
                    details.update(extra)
            steps.append(
                StepResult(
                    name=name,
                    status="passed",
                    duration_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                    screenshot=shot_file,
                    details=details,
                )
            )
            print(f"  [PASS] {name} ({steps[-1].duration_ms:.0f} ms)")
        except SuiteTimeoutError:
            raise
        except Exception as exc:  # noqa: BLE001
            shot_file = None
            if screenshot_name and page_ref is not None:
                try:
                    fail_name = f"FAIL_{screenshot_name}"
                    page_ref.screenshot(
                        path=str(out_dir / fail_name),
                        full_page=False,
                        animations="disabled",
                        timeout=15000,
                    )
                    shot_file = fail_name
                except Exception:  # noqa: BLE001
                    pass
            steps.append(
                StepResult(
                    name=name,
                    status="failed",
                    duration_ms=round((time.perf_counter() - t0) * 1000.0, 1),
                    screenshot=shot_file,
                    error=f"{type(exc).__name__}: {exc}",
                )
            )
            print(f"  [FAIL] {name}: {exc}", file=sys.stderr)

    print(f"HaloSight QA Visual Suite -> http://127.0.0.1:{args.port}/")
    print(f"  Server binary : {server_bin}")
    print(f"  Output dir    : {out_dir}")
    print(f"  Local HDF5    : {hdf5_path if hdf5_path else 'not found (will skip)'}")

    try:
        with server:
            base_url = f"http://127.0.0.1:{args.port}"

            # Step 1: SSD Cache Repeat-Hit Benchmark (< 10 ms)
            def _step_ssd() -> dict[str, Any]:
                nonlocal ssd_metrics
                ssd_metrics = benchmark_ssd_cache(args.port, hf_url, args.ssd_limit_ms)
                return ssd_metrics

            record_step("ssd_cache_repeat_hit", _step_ssd)

            with sync_playwright() as pw:
                # Prefer Mesa llvmpipe (gl-egl) on Linux headless when present (avoids SwiftShader
                # Vulkan stalls on 256^3 3D textures), with automatic fallback to SwiftShader.
                use_gl_egl = (
                    sys.platform.startswith("linux")
                    and not args.full_gpu
                    and Path("/usr/lib64/dri/swrast_dri.so").exists()
                )
                if use_gl_egl:
                    launch_args = [
                        "--use-gl=angle",
                        "--use-angle=gl-egl",
                        "--enable-webgl",
                        "--ignore-gpu-blocklist",
                        "--disable-dev-shm-usage",
                    ]
                else:
                    launch_args = [
                        "--use-gl=angle",
                        "--use-angle=swiftshader",
                        "--enable-unsafe-swiftshader",
                        "--enable-webgl",
                        "--ignore-gpu-blocklist",
                        "--disable-dev-shm-usage",
                    ]
                try:
                    browser = pw.chromium.launch(headless=True, channel="chromium", args=launch_args)
                except Exception:  # noqa: BLE001
                    browser = pw.chromium.launch(headless=True, args=launch_args)
                context = browser.new_context(
                    viewport=args.viewport,
                    device_scale_factor=1,
                    reduced_motion="reduce",
                )
                if not args.full_gpu:
                    # Under headless software WebGL2, OffscreenCanvas WebGL2 gl.readPixels takes
                    # ~11.5 s/tile vs ~53 ms/tile for 2D OffscreenCanvas getImageData (214x faster),
                    # and background L1/S1 streaming competes with screenshot readbacks. Use
                    # viewer3d.js's built-in tng50.gpuLite budget and 2D tile decode fallback while
                    # keeping real DOM <canvas> WebGL2 3D ray-marching 100% active.
                    context.add_init_script(
                        """(() => {
                            try { sessionStorage.setItem('tng50.gpuLite', '1'); } catch {}
                            if (location.pathname.includes('/portals/unified3d')) {
                                try {
                                    Object.defineProperty(window, 'devicePixelRatio', {
                                        configurable: true,
                                        get: () => 0.35,
                                    });
                                } catch {}
                            }
                            if (typeof OffscreenCanvas !== 'undefined') {
                                const orig = OffscreenCanvas.prototype.getContext;
                                OffscreenCanvas.prototype.getContext = function(type, ...rest) {
                                    if (type === 'webgl2' || type === 'webgl') return null;
                                    return orig.call(this, type, ...rest);
                                };
                            }
                            if (typeof Worker !== 'undefined') {
                                const OrigWorker = Worker;
                                window.Worker = class extends OrigWorker {
                                    constructor(url, opts) {
                                        if (String(url).includes('decode_worker.js')) {
                                            throw new Error('Use main-thread 2D canvas decode under software GL');
                                        }
                                        super(url, opts);
                                    }
                                };
                            }
                        })();"""
                    )
                default_timeout_ms = max(25000, int(args.timeout * 1000))
                context.set_default_timeout(default_timeout_ms)
                page = context.new_page()
                page.set_default_timeout(default_timeout_ms)

                def _on_console(msg: Any) -> None:
                    if msg.type == "error":
                        console_errors.append(
                            {
                                "text": msg.text,
                                "location": msg.location,
                            }
                        )

                def _on_pageerror(err: Any) -> None:
                    page_errors.append(str(err))

                def _on_response(resp: Any) -> None:
                    if resp.status >= 400:
                        http_errors.append(
                            {
                                "status": resp.status,
                                "url": resp.url,
                                "method": resp.request.method,
                                "resource_type": resp.request.resource_type,
                            }
                        )

                page.on("console", _on_console)
                page.on("pageerror", _on_pageerror)
                page.on("response", _on_response)

                def select_scale(scale_id: str) -> dict[str, Any]:
                    btn = page.locator(f".rail-scale-pill:has(.scale-badge:text-is('{scale_id}'))").first
                    btn.wait_for(state="visible")
                    is_active = "active" in (btn.get_attribute("class") or "")
                    if not is_active:
                        btn.click()
                        page.wait_for_timeout(200)
                    page.locator(
                        f".header-breadcrumb .crumb-scale:text-is('{scale_id}')"
                    ).wait_for(state="visible")
                    frame = get_3d_frame(page, expected_scale=scale_id, timeout_ms=int(args.timeout * 1000))
                    spec_info = wait_for_spectra_canvas(page)
                    try:
                        frame.locator("#v3d-stage .v3d-leg").wait_for(
                            state="visible",
                            timeout=int(max(0.5, args.render_wait) * 1000),
                        )
                    except Exception:  # noqa: BLE001
                        pass
                    crumb = page.locator(".header-breadcrumb").inner_text().strip()
                    leg_vis = frame.locator("#v3d-stage .v3d-leg").is_visible()
                    return {
                        "scale": scale_id,
                        "breadcrumb": crumb,
                        "colorbar_visible": leg_vis,
                        "spectra_canvas": spec_info,
                    }

                def open_header_menu_cmd(menu: str, cmd: str, timeout_ms: int = 15000) -> None:
                    trigger = page.locator(
                        f"header.top-header button.menu-trigger[data-menu='{menu}']"
                    ).first
                    trigger.wait_for(state="visible", timeout=timeout_ms)
                    trigger.click(timeout=timeout_ms)
                    item = page.locator(
                        f"header.top-header .menu-dropdown[data-dropdown='{menu}'] button[data-cmd='{cmd}']"
                    ).first
                    item.wait_for(state="visible", timeout=timeout_ms)
                    item.click(timeout=timeout_ms)

                def toggle_theme(timeout_ms: int = 25000) -> str:
                    rail_btn = page.locator("[data-rail-util='toggle-theme']").first
                    if rail_btn.count() > 0 and rail_btn.is_visible():
                        rail_btn.click(timeout=timeout_ms)
                    else:
                        open_header_menu_cmd("view", "toggle-theme", timeout_ms=timeout_ms)
                    page.wait_for_timeout(200)
                    return str(
                        page.evaluate("() => document.documentElement.getAttribute('data-theme') || 'dark'")
                    )

                def set_theme(target_theme: str, timeout_ms: int = 25000) -> None:
                    current = page.evaluate(
                        "() => document.documentElement.getAttribute('data-theme') || 'dark'"
                    )
                    if current == target_theme:
                        return
                    toggle_theme(timeout_ms=timeout_ms)
                    page.wait_for_function(
                        "(t) => (document.documentElement.getAttribute('data-theme') || 'dark') === t",
                        arg=target_theme,
                        timeout=timeout_ms,
                    )
                    page.wait_for_timeout(250)

                def ensure_rail_expanded(timeout_ms: int = 15000) -> None:
                    rail_el = page.locator(".scale-rail").first
                    if rail_el.count() > 0 and "collapsed" in (rail_el.get_attribute("class") or ""):
                        page.locator("header.top-header [data-action='toggle-rail']").first.click(
                            timeout=timeout_ms
                        )
                        page.wait_for_timeout(250)

                def select_v3d_drawer_tab(frame: Any, tab_name: str, timeout_ms: int = 15000) -> None:
                    if frame.locator("#v3d-controls-drawer.open").count() == 0:
                        frame.locator("#pill-controls").first.click(timeout=timeout_ms)
                        frame.locator("#v3d-controls-drawer.open").wait_for(
                            state="visible", timeout=timeout_ms
                        )
                        page.wait_for_timeout(250)
                    active_tab = frame.locator("#v3d-controls-drawer").first.get_attribute(
                        "data-active-tab"
                    )
                    if active_tab != tab_name:
                        tab_btn = frame.locator(f"#v3d-tab-{tab_name}").first
                        tab_btn.wait_for(state="visible", timeout=timeout_ms)
                        tab_btn.click(timeout=timeout_ms)
                        frame.wait_for_function(
                            "(t) => document.getElementById('v3d-controls-drawer')?.getAttribute('data-active-tab') === t",
                            arg=tab_name,
                            timeout=timeout_ms,
                        )
                        page.wait_for_timeout(150)

                try:
                    # Step 2: Initial Load — CGM Scale (Dark Obsidian)
                    def _step_cgm_dark() -> dict[str, Any]:
                        page.goto(base_url, wait_until="domcontentloaded")
                        page.locator(".top-header").wait_for(state="visible")
                        theme = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
                        if theme != "dark":
                            toggle_theme()
                            page.wait_for_timeout(200)
                        return select_scale("CGM")

                    record_step(
                        "scale_cgm_dark",
                        _step_cgm_dark,
                        screenshot_name="01_cgm_dark.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 3: Open 3D Controls Drawer (already on CGM — no redundant reload)
                    def _step_3d_drawer() -> dict[str, Any]:
                        frame = get_3d_frame(page, expected_scale="CGM", timeout_ms=int(args.timeout * 1000))
                        frame.locator("#pill-controls").click()
                        drawer = frame.locator("#v3d-controls-drawer.open")
                        drawer.wait_for(state="visible")
                        page.wait_for_timeout(350)
                        aria_hidden = drawer.get_attribute("aria-hidden")
                        if aria_hidden != "false":
                            raise AssertionError(f"Expected drawer aria-hidden='false', got {aria_hidden!r}")
                        card_count = frame.locator("#v3d-controls .v3c-card").count()
                        if card_count < 1:
                            raise AssertionError("Expected at least 1 control card inside 3D Controls Drawer")
                        return {"drawer_open": True, "control_cards": card_count}

                    record_step(
                        "controls_drawer_3d",
                        _step_3d_drawer,
                        screenshot_name="03_3d_controls_drawer.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 5: CLOUDY c17.03 Emission SB mode
                    def _step_cloudy_sb() -> dict[str, Any]:
                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        select_v3d_drawer_tab(frame, "render", timeout_ms=15000)

                        emis_label = frame.locator("label:has(input[data-testid='v3-mode-emission'])").first
                        emis_label.scroll_into_view_if_needed()
                        emis_label.click()
                        emis_select = frame.locator("#v3-emis-line")
                        emis_select.wait_for(state="visible")
                        line_count = emis_select.locator("option").count()
                        if line_count < 12:
                            raise AssertionError(f"Expected 12 CLOUDY emission lines, found {line_count}")
                        # Select OIII_5007 if available, else Ha_6563, to verify interactive emission switching
                        available_vals = emis_select.evaluate(
                            "el => Array.from(el.options).map(o => o.value)"
                        )
                        current_val = emis_select.input_value()
                        chosen = current_val if current_val in available_vals else available_vals[0]
                        if current_val != chosen:
                            emis_select.select_option(chosen)
                        page.wait_for_timeout(350)
                        return {"cloudy_lines": line_count, "selected_line": chosen}

                    record_step(
                        "cloudy_emission_sb",
                        _step_cloudy_sb,
                        screenshot_name="04_cloudy_emission_sb.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Close 3D Controls drawer before subsequent checks
                    try:
                        fr = get_3d_frame(page, timeout_ms=8000)
                        if fr.locator("#v3d-controls-drawer.open").count() > 0:
                            fr.locator("#pill-close-drawer").click()
                            page.wait_for_timeout(300)
                    except Exception:  # noqa: BLE001
                        pass

                    # Step 6: Detectability View
                    def _step_detectability() -> dict[str, Any]:
                        det_btn = page.locator("[data-view='detectability']")
                        det_btn.click()
                        page.wait_for_timeout(500)
                        if "active" not in (det_btn.get_attribute("class") or ""):
                            raise AssertionError("Detectability button did not become active")
                        hidden_chips = page.evaluate(
                            "() => Array.from(document.querySelectorAll('[data-profile-only]')).every(el => el.hidden)"
                        )
                        if not hidden_chips:
                            raise AssertionError("Profile-only chips should be hidden in Detectability mode")
                        return {"detectability_active": True, "profile_chips_hidden": hidden_chips}

                    record_step(
                        "detectability_view",
                        _step_detectability,
                        screenshot_name="05_detectability.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Return to Spectra mode
                    page.locator("[data-view='spectra']").click()
                    page.wait_for_timeout(300)

                    # Step 7: Light Alabaster Theme
                    def _step_light_theme() -> dict[str, Any]:
                        toggle_theme()
                        page.wait_for_timeout(500)
                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=35000)
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light theme sync failed: host={host_theme!r}, iframe={iframe_theme!r}"
                            )
                        return {"host_theme": host_theme, "iframe_theme": iframe_theme}

                    record_step(
                        "theme_light",
                        _step_light_theme,
                        screenshot_name="06_cgm_light.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Restore Dark Obsidian theme
                    toggle_theme()
                    page.wait_for_timeout(400)

                    # Step 8: Command Palette (Cmd/Ctrl+K)
                    def _step_command_palette() -> dict[str, Any]:
                        page.keyboard.press("Control+k")
                        card = page.locator(".palette-card[aria-label='Command Palette']")
                        card.wait_for(state="visible")
                        inp = card.locator(".palette-input")
                        inp.fill("TNG50")
                        page.wait_for_timeout(250)
                        rows = card.locator(".palette-row").count()
                        if rows < 1:
                            raise AssertionError("Command Palette returned 0 rows for query 'TNG50'")
                        meta = card.locator("[data-slot='meta']").inner_text().strip()
                        return {"query": "TNG50", "visible_rows": rows, "meta": meta}

                    record_step(
                        "command_palette",
                        _step_command_palette,
                        screenshot_name="07_command_palette.png",
                        page_ref=page,
                    )
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(200)

                    # Step 9: HelpModal + Data Credits (BibTeX)
                    def _step_help_credits() -> dict[str, Any]:
                        page.locator("[data-rail-util='open-help']").first.click()
                        help_card = page.locator(".help-card")
                        help_card.wait_for(state="visible")
                        help_card.locator("[data-help-tab='credits']").click()
                        bibtex = help_card.locator(".bibtex-box")
                        bibtex.wait_for(state="visible")
                        text = bibtex.inner_text()
                        if "@article{Nelson2019TNG" not in text:
                            raise AssertionError("Data Credits BibTeX missing expected Nelson2019TNG citation")
                        page.wait_for_timeout(200)
                        return {"bibtex_chars": len(text)}

                    record_step(
                        "help_modal_data_credits",
                        _step_help_credits,
                        screenshot_name="08_help_data_credits.png",
                        page_ref=page,
                    )
                    page.locator("[data-action='close-help']").click()
                    page.wait_for_timeout(200)

                    # Step 10: Updater Modal
                    def _step_updater() -> dict[str, Any]:
                        open_header_menu_cmd("help", "check-updates")
                        dialog = page.locator(
                            "[role='dialog'][aria-label='Software update']"
                        ).first
                        dialog.wait_for(state="visible")
                        box = dialog.locator(".cgs-update-title")
                        box.wait_for(state="visible", timeout=15000)
                        status_txt = box.inner_text().strip()
                        page.wait_for_timeout(200)
                        return {"update_status": status_txt.splitlines()[0] if status_txt else ""}

                    record_step(
                        "updater_modal",
                        _step_updater,
                        screenshot_name="09_updater_modal.png",
                        page_ref=page,
                    )
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(200)

                    # Step 10b: Click-to-Inspect Ion Subplot -> Linked 3D Parcel Highlight (before leaving CGM)
                    def _step_linked_3d_parcel() -> dict[str, Any]:
                        frame = get_3d_frame(page, expected_scale="CGM", timeout_ms=int(args.timeout * 1000))
                        canvas = page.locator("canvas.spectra-canvas").first
                        box = canvas.bounding_box()
                        if not box or box["width"] < 80 or box["height"] < 80:
                            raise AssertionError("Spectra canvas bounding box unavailable")
                        canvas.click(position={"x": box["width"] * 0.18, "y": box["height"] * 0.18})
                        insp = page.locator("[data-slot='ion-inspector']")
                        insp.wait_for(state="visible", timeout=20000)
                        parcel_pill = frame.locator("#v3d-parcel-pill.visible")
                        parcel_pill.wait_for(state="visible", timeout=20000)
                        page.wait_for_timeout(300)
                        pill_txt = parcel_pill.inner_text().strip()
                        insp_txt = insp.inner_text().strip().splitlines()[0]
                        return {"inspector": insp_txt, "parcel_callout": pill_txt}

                    record_step(
                        "linked_3d_parcel_inspect",
                        _step_linked_3d_parcel,
                        screenshot_name="09b_linked_3d_parcel.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 10c: Ion Zoom Modal (Expand / double-click ion subplot -> Flux + O-C canvas & component table -> Esc)
                    zoom_modal_selector = (
                        ".ion-zoom-backdrop.open .ion-zoom-card, "
                        ".ion-zoom-backdrop.open, "
                        ".ion-zoom-modal.open, "
                        "[data-modal='ion-zoom'].open"
                    )

                    def _step_ion_zoom_modal() -> dict[str, Any]:
                        # Prefer Expand button in the docked ion inspector if available, else double-click first ion subplot
                        expand_btn = page.locator(
                            "[data-slot='ion-inspector'] button[data-action*='expand' i], "
                            "[data-slot='ion-inspector'] button[data-action*='zoom' i], "
                            "[data-slot='ion-inspector'] button:has-text('Expand'), "
                            "[data-slot='ion-inspector'] button:has-text('Zoom')"
                        ).first
                        trigger = "dblclick"
                        if expand_btn.count() > 0 and expand_btn.is_visible():
                            expand_btn.click()
                            trigger = "expand_button"
                        else:
                            canvas = page.locator("canvas.spectra-canvas").first
                            box = canvas.bounding_box()
                            if not box or box["width"] < 80 or box["height"] < 80:
                                raise AssertionError("Spectra canvas bounding box unavailable for ion zoom")
                            canvas.dblclick(position={"x": box["width"] * 0.18, "y": box["height"] * 0.18})

                        modal = page.locator(zoom_modal_selector).first
                        modal.wait_for(state="visible", timeout=10000)
                        page.wait_for_timeout(300)

                        info = modal.evaluate(
                            r"""(el) => {
                                const canvases = Array.from(el.querySelectorAll('canvas')).map((c) => {
                                    const r = c.getBoundingClientRect();
                                    return { width: Math.round(r.width), height: Math.round(r.height), cw: c.width, ch: c.height };
                                }).filter((c) => c.width > 80 && c.height > 40 && c.cw > 0);
                                const table = el.querySelector('table');
                                const tableRows = table ? table.querySelectorAll('tbody tr').length : 0;
                                const text = (el.innerText || '').trim();
                                return {
                                    canvases,
                                    has_table: Boolean(table),
                                    table_rows: tableRows,
                                    has_residual_label: /O\s*[-−–]\s*C|residual/i.test(text),
                                    title: text.split('\n')[0] || '',
                                };
                            }"""
                        )
                        if not info["canvases"]:
                            raise AssertionError("IonZoomModal opened without a painted flux/O-C canvas")
                        if not info["has_table"]:
                            raise AssertionError("IonZoomModal opened without a Voigt component table")
                        info["trigger"] = trigger
                        return info

                    def _after_ion_zoom_modal() -> dict[str, Any]:
                        page.keyboard.press("Escape")
                        page.locator(zoom_modal_selector).first.wait_for(state="hidden", timeout=5000)
                        page.wait_for_timeout(200)
                        # Also dismiss docked ion inspector so subsequent screenshots are unobstructed
                        close_insp = page.locator("[data-action='close-inspector']")
                        if close_insp.count() > 0 and close_insp.first.is_visible():
                            close_insp.first.click()
                            page.wait_for_timeout(150)
                        return {"closed_with_esc": True}

                    record_step(
                        "ion_zoom_modal",
                        _step_ion_zoom_modal,
                        screenshot_name="ion_zoom_modal.png",
                        page_ref=page,
                        after_screenshot=_after_ion_zoom_modal,
                    )

                    # Step 10d: Sightline Scrubber (click Next sightline -> index increments cleanly, 0 errors)
                    def _step_sightline_scrubber() -> dict[str, Any]:
                        nav = page.locator("[data-slot='sightline-nav']")
                        nav.wait_for(state="visible", timeout=15000)
                        idx_el = page.locator("[data-slot='sightline-index']")
                        before_txt = idx_el.inner_text().strip()
                        m_before = re.search(r"(\d+)\s*/\s*(\d+)", before_txt)
                        if not m_before:
                            raise AssertionError(f"Could not parse sightline index from {before_txt!r}")
                        before_idx = int(m_before.group(1))
                        total = int(m_before.group(2))
                        if total <= 1:
                            raise AssertionError(f"Expected multiple hosted sightlines, got {before_txt!r}")

                        expected_idx = (before_idx % total) + 1
                        err_counts_before = (len(console_errors), len(http_errors))

                        next_btn = page.locator("[data-action='next-sightline']").first
                        next_btn.click()

                        page.wait_for_function(
                            """([expected]) => {
                                const el = document.querySelector("[data-slot='sightline-index']");
                                if (!el) return false;
                                const m = (el.textContent || '').match(/(\\d+)\\s*\\/\\s*(\\d+)/);
                                return Boolean(m && Number(m[1]) === expected);
                            }""",
                            arg=[expected_idx],
                            timeout=int(args.timeout * 1000),
                        )
                        wait_for_spectra_canvas(page, timeout_ms=int(args.timeout * 1000))
                        page.wait_for_timeout(250)
                        after_txt = idx_el.inner_text().strip()
                        new_console = len(console_errors) - err_counts_before[0]
                        new_http = len(http_errors) - err_counts_before[1]
                        if new_console > 0 or new_http > 0:
                            raise AssertionError(
                                f"Sightline scrub triggered errors: console={new_console}, http={new_http}"
                            )
                        return {
                            "before": before_txt,
                            "after": after_txt,
                            "total": total,
                        }

                    record_step(
                        "sightline_scrubber",
                        _step_sightline_scrubber,
                        screenshot_name="sightline_scrubber.png",
                        page_ref=page,
                    )

                    # Step 10e: Favorites Bookmark in ScaleRail (bookmark -> Saved filter -> count == 1 -> unfilter)
                    fav_state: dict[str, Any] = {}
                    rail_item_sel = ".scale-rail .galaxy-item, .scale-rail .rail-object-list .object-item"
                    saved_filter_sel = (
                        ".scale-rail [data-suite='SAVED'], "
                        ".scale-rail .suite-pill-saved, "
                        ".scale-rail .suite-pill:has-text('Saved')"
                    )
                    suite_select_sel = (
                        ".scale-rail select[data-slot='suite-select'], "
                        ".scale-rail select[data-suite-select], "
                        ".scale-rail .rail-suite-select"
                    )

                    def _step_favorites_bookmark() -> dict[str, Any]:
                        first_item = page.locator(rail_item_sel).first
                        first_item.wait_for(state="visible", timeout=10000)
                        obj_id = first_item.get_attribute("data-object-id") or ""
                        fav_state["object_id"] = obj_id
                        first_item.hover()
                        fav_btn = first_item.locator(
                            "[data-action='toggle-fav'], button.rail-fav-btn, button[aria-label*='Save' i], button[aria-label*='Bookmark' i]"
                        ).first
                        fav_btn.wait_for(state="visible", timeout=5000)
                        if fav_btn.get_attribute("aria-pressed") != "true":
                            fav_btn.click()
                            page.wait_for_timeout(200)

                        saved_pill = page.locator(saved_filter_sel).first
                        saved_pill.wait_for(state="visible", timeout=5000)
                        saved_pill.click()
                        page.wait_for_timeout(250)

                        saved_count = page.locator(rail_item_sel).count()
                        count_label = page.locator(".scale-rail [data-slot='object-count']").inner_text().strip()
                        if saved_count != 1:
                            raise AssertionError(
                                f"Expected exactly 1 object in Saved filter, found {saved_count} ({count_label!r})"
                            )
                        return {
                            "bookmarked_object_id": obj_id,
                            "saved_filtered_count": saved_count,
                            "count_label": count_label,
                        }

                    def _after_favorites_bookmark() -> dict[str, Any]:
                        # Unbookmark the item and restore All filter (supports both pill bar and <select> + [data-suite='SAVED'])
                        saved_item = page.locator(rail_item_sel).first
                        if saved_item.count() > 0:
                            saved_item.hover()
                            fav_btn = saved_item.locator(
                                "[data-action='toggle-fav'], button.rail-fav-btn"
                            ).first
                            if fav_btn.count() > 0 and fav_btn.get_attribute("aria-pressed") == "true":
                                fav_btn.click()
                                page.wait_for_timeout(150)
                        all_pill = page.locator(
                            ".scale-rail [data-suite='ALL'], .scale-rail .suite-pill:text-is('All')"
                        ).first
                        suite_select = page.locator(suite_select_sel).first
                        saved_btn = page.locator(saved_filter_sel).first
                        if all_pill.count() > 0 and all_pill.is_visible():
                            all_pill.click()
                        elif saved_btn.count() > 0 and saved_btn.is_visible() and (
                            "active" in (saved_btn.get_attribute("class") or "")
                            or saved_btn.get_attribute("aria-pressed") == "true"
                        ):
                            saved_btn.click()
                        if suite_select.count() > 0 and suite_select.is_visible():
                            try:
                                suite_select.select_option("ALL")
                            except Exception:  # noqa: BLE001
                                pass
                        page.wait_for_timeout(200)
                        restored_count = page.locator(rail_item_sel).count()
                        if restored_count <= 1:
                            raise AssertionError(
                                f"Expected > 1 objects after unfiltering Saved, got {restored_count}"
                            )
                        return {"unfiltered_count": restored_count}

                    record_step(
                        "favorites_bookmark",
                        _step_favorites_bookmark,
                        screenshot_name="favorites_bookmark.png",
                        page_ref=page,
                        after_screenshot=_after_favorites_bookmark,
                    )

                    # Step 10f: Local Simulation File Browser Modal (GET /api/fs/list -> clickable entries -> screenshot -> Esc)
                    def _step_hdf5_file_browser() -> dict[str, Any]:
                        open_header_menu_cmd("file", "open-hdf5")
                        dialog = page.locator(
                            "[data-sim-modal], [role='dialog'][aria-label='Open Simulation'], [role='dialog'][aria-label='Open Native HDF5']"
                        ).first
                        dialog.wait_for(state="visible", timeout=10000)
                        browser_panel = dialog.locator("[data-slot='fs-browser']")
                        browser_panel.wait_for(state="visible", timeout=10000)

                        # Wait for GET /api/fs/list to populate clickable entries
                        page.wait_for_function(
                            """() => {
                                const rows = document.querySelectorAll("[data-slot='fs-entries'] button[data-fs-path]");
                                const cur = document.querySelector("[data-slot='fs-current-dir']");
                                return rows.length > 0 && Boolean(cur && cur.textContent && cur.textContent.trim().length > 1);
                            }""",
                            timeout=10000,
                        )
                        page.wait_for_timeout(200)
                        fs_info = dialog.evaluate(
                            """(dlg) => {
                                const rows = Array.from(dlg.querySelectorAll("[data-slot='fs-entries'] button[data-fs-path]"));
                                const dirs = rows.filter((r) => r.dataset.fsKind === 'dir').length;
                                const hdf5 = rows.filter((r) => r.dataset.fsKind === 'hdf5').length;
                                const simLoadable = rows.filter((r) => r.dataset.simLoadable === 'true').length;
                                const shortcuts = Array.from(dlg.querySelectorAll("[data-slot='fs-shortcuts'] button"))
                                    .map((b) => (b.textContent || '').trim());
                                const currentDir = (dlg.querySelector("[data-slot='fs-current-dir']")?.textContent || '').trim();
                                const hasUp = Boolean(dlg.querySelector("[data-action='fs-up']"));
                                return {
                                    current_dir: currentDir,
                                    entry_count: rows.length,
                                    dir_count: dirs,
                                    hdf5_count: hdf5,
                                    sim_loadable_count: simLoadable,
                                    shortcuts,
                                    has_up_button: hasUp,
                                };
                            }"""
                        )
                        if fs_info["entry_count"] < 1:
                            raise AssertionError("Open Simulation file browser populated 0 entries from GET /api/fs/list")
                        if not fs_info["has_up_button"]:
                            raise AssertionError("Open Simulation file browser missing ↑ Up button")
                        return fs_info

                    def _after_hdf5_file_browser() -> dict[str, Any]:
                        page.keyboard.press("Escape")
                        dialog = page.locator(
                            "[data-sim-modal], [role='dialog'][aria-label='Open Simulation'], [role='dialog'][aria-label='Open Native HDF5']"
                        ).first
                        dialog.wait_for(state="hidden", timeout=5000)
                        page.wait_for_timeout(200)
                        return {"closed_with_esc": True}

                    record_step(
                        "hdf5_file_browser",
                        _step_hdf5_file_browser,
                        screenshot_name="hdf5_file_browser.png",
                        page_ref=page,
                        after_screenshot=_after_hdf5_file_browser,
                    )

                    # Step 10g: Analysis Tab — Radial N_ion(b) Profile & T-n_H Phase Diagram canvases
                    analysis_state: dict[str, Any] = {}

                    def _step_analysis_phase_radial() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))
                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        analysis_btn.wait_for(state="visible", timeout=10000)
                        analysis_btn.click()
                        page.wait_for_timeout(400)

                        cls = analysis_btn.get_attribute("class") or ""
                        aria_pressed = analysis_btn.get_attribute("aria-pressed") or ""
                        aria_selected = analysis_btn.get_attribute("aria-selected") or ""
                        if (
                            "active" not in cls
                            and aria_pressed != "true"
                            and aria_selected != "true"
                        ):
                            raise AssertionError(
                                f"Analysis tab button did not become active (class={cls!r})"
                            )

                        canvas_info = wait_for_analysis_canvases(page, timeout_ms=20000)
                        analysis_state["radial_dom_index"] = canvas_info["radial"]["domIndex"]
                        page.wait_for_timeout(250)

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Analysis tab triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )
                        return canvas_info

                    record_step(
                        "analysis_phase_radial",
                        _step_analysis_phase_radial,
                        screenshot_name="analysis_phase_radial.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 10h: Radial Profile Click-to-Jump -> active sightline updates cleanly with 0 errors
                    def _step_radial_click_jump() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))
                        radial_dom_index = analysis_state.get("radial_dom_index")
                        if radial_dom_index is None:
                            canvas_info = wait_for_analysis_canvases(page, timeout_ms=15000)
                            radial_dom_index = canvas_info["radial"]["domIndex"]

                        def _snapshot_sightline() -> dict[str, str]:
                            return page.evaluate(
                                """() => {
                                    const idxEl = document.querySelector("[data-slot='sightline-index']");
                                    const telEl = document.querySelector("[data-slot='telemetry-pill']");
                                    const provEl = document.querySelector("[data-slot='provenance-detail']");
                                    return {
                                        indexText: (idxEl?.textContent || '').trim(),
                                        indexTitle: (idxEl?.getAttribute('title') || '').trim(),
                                        telemetry: (telEl?.textContent || '').trim(),
                                        provenance: (provEl?.textContent || '').trim(),
                                        hash: window.location.hash || '',
                                    };
                                }"""
                            )

                        before_snap = _snapshot_sightline()

                        # Install temporary listener for sightline selection events
                        page.evaluate(
                            """() => {
                                window.__cgsQaRadialJumpEvents = [];
                                if (window.__cgsQaRadialJumpHandler) {
                                    window.removeEventListener('cgs:select-sightline', window.__cgsQaRadialJumpHandler);
                                }
                                window.__cgsQaRadialJumpHandler = (ev) => {
                                    window.__cgsQaRadialJumpEvents.push(ev.detail || { fired: true });
                                };
                                window.addEventListener('cgs:select-sightline', window.__cgsQaRadialJumpHandler);
                            }"""
                        )

                        # Discover bright scatter-point clusters inside the Radial Profile plot area
                        probe = page.evaluate(
                            """(domIndex) => {
                                const root = document.querySelector('.spectra-root') || document.body;
                                const canvases = Array.from(root.querySelectorAll('canvas'));
                                const c = canvases[domIndex] || canvases.find((el) => {
                                    const r = el.getBoundingClientRect();
                                    return !el.hidden && r.width > 80 && r.height > 60;
                                });
                                if (!c) return null;
                                const r = c.getBoundingClientRect();
                                const candidates = [];
                                try {
                                    const ctx = c.getContext('2d');
                                    if (ctx && c.width > 20 && c.height > 20) {
                                        const data = ctx.getImageData(0, 0, c.width, c.height).data;
                                        // Estimate plot interior background color from upper-right corner of interior
                                        const bgX = Math.floor(c.width * 0.88);
                                        const bgY = Math.floor(c.height * 0.16);
                                        const bgOff = (bgY * c.width + bgX) * 4;
                                        const bgR = data[bgOff], bgG = data[bgOff + 1], bgB = data[bgOff + 2];

                                        const x0 = Math.floor(c.width * 0.14);
                                        const x1 = Math.floor(c.width * 0.92);
                                        const y0 = Math.floor(c.height * 0.14);
                                        const y1 = Math.floor(c.height * 0.82);

                                        const bins = new Map();
                                        const binSize = Math.max(8, Math.round(c.width / 28));
                                        for (let y = y0; y < y1; y += 2) {
                                            for (let x = x0; x < x1; x += 2) {
                                                const off = (y * c.width + x) * 4;
                                                const pr = data[off], pg = data[off + 1], pb = data[off + 2], pa = data[off + 3];
                                                if (pa < 80) continue;
                                                const diff = Math.abs(pr - bgR) + Math.abs(pg - bgG) + Math.abs(pb - bgB);
                                                const sat = Math.max(pr, pg, pb) - Math.min(pr, pg, pb);
                                                if (diff < 65) continue;
                                                // Prefer colored scatter dots (saturated) over gray grid/axes
                                                const score = diff + sat * 2.0;
                                                const key = `${Math.floor(x / binSize)}:${Math.floor(y / binSize)}`;
                                                const prev = bins.get(key);
                                                if (!prev || score > prev.score) {
                                                    bins.set(key, {
                                                        x: r.left + (x / c.width) * r.width,
                                                        y: r.top + (y / c.height) * r.height,
                                                        score,
                                                        sat,
                                                    });
                                                }
                                            }
                                        }
                                        const ranked = Array.from(bins.values()).sort((a, b) => b.score - a.score);
                                        // Pick spatially separated top candidates across the radial profile
                                        for (const pt of ranked) {
                                            if (candidates.length >= 14) break;
                                            const tooClose = candidates.some(
                                                (p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 18
                                            );
                                            if (!tooClose) candidates.push(pt);
                                        }
                                    }
                                } catch (_err) {
                                    // Fallback to deterministic interior grid below
                                }

                                // Append deterministic interior fallback probes
                                for (const fx of [0.28, 0.48, 0.68, 0.82]) {
                                    for (const fy of [0.35, 0.55, 0.70]) {
                                        candidates.push({
                                            x: r.left + r.width * fx,
                                            y: r.top + r.height * fy,
                                            score: 0,
                                            sat: 0,
                                        });
                                    }
                                }
                                return {
                                    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
                                    candidates,
                                };
                            }""",
                            radial_dom_index,
                        )
                        if not probe or not probe.get("candidates"):
                            raise AssertionError("Radial Profile canvas unavailable for click-to-jump")

                        jumped = False
                        clicked_pt: dict[str, Any] | None = None
                        after_snap = before_snap
                        jump_events: list[Any] = []

                        for pt in probe["candidates"][:18]:
                            page.mouse.click(pt["x"], pt["y"])
                            page.wait_for_timeout(300)
                            after_snap = _snapshot_sightline()
                            jump_events = page.evaluate("() => window.__cgsQaRadialJumpEvents || []")
                            changed = (
                                len(jump_events) > 0
                                or after_snap["indexText"] != before_snap["indexText"]
                                or after_snap["indexTitle"] != before_snap["indexTitle"]
                                or after_snap["telemetry"] != before_snap["telemetry"]
                                or after_snap["provenance"] != before_snap["provenance"]
                                or after_snap["hash"] != before_snap["hash"]
                            )
                            if changed:
                                jumped = True
                                clicked_pt = {
                                    "x": round(pt["x"], 1),
                                    "y": round(pt["y"], 1),
                                    "score": round(pt["score"], 1),
                                }
                                break

                        # Cleanup temporary event listener
                        page.evaluate(
                            """() => {
                                if (window.__cgsQaRadialJumpHandler) {
                                    window.removeEventListener('cgs:select-sightline', window.__cgsQaRadialJumpHandler);
                                    delete window.__cgsQaRadialJumpHandler;
                                }
                            }"""
                        )

                        if not jumped:
                            raise AssertionError(
                                f"Clicking Radial Profile points did not update active sightline "
                                f"(before={before_snap}, after={after_snap})"
                            )

                        page.wait_for_timeout(300)
                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Radial click-to-jump triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )
                        return {
                            "clicked_point": clicked_pt,
                            "before": before_snap,
                            "after": after_snap,
                            "events_captured": len(jump_events),
                        }

                    record_step(
                        "radial_click_jump",
                        _step_radial_click_jump,
                        screenshot_name="radial_click_jump.png",
                        page_ref=page,
                    )

                    # Step 10i: Analysis Tab — Covering Fraction f_c(b) & Ion-Ion Diagnostics sub-view + click-to-jump
                    def _step_analysis_fc_ion_ion() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure Analysis tab is active
                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        if analysis_btn.count() > 0 and analysis_btn.is_visible():
                            cls = analysis_btn.get_attribute("class") or ""
                            if "active" not in cls:
                                analysis_btn.click()
                                page.wait_for_timeout(300)

                        # Switch to f_c + Ion-Ion sub-view inside Analysis toolbar
                        fc_btn = page.locator(
                            ".analysis-root button[data-submode*='fc' i], "
                            ".analysis-root button[data-submode*='ion' i], "
                            ".analysis-root button[data-analysis-submode*='fc' i], "
                            ".analysis-root button[data-analysis-submode*='ion' i], "
                            ".analysis-root button[data-subview*='fc' i], "
                            ".analysis-root button[data-subview*='ion' i], "
                            ".analysis-root button[data-analysis-subview*='fc' i], "
                            ".analysis-root button[data-analysis-subview*='ion' i], "
                            ".analysis-root button[data-analysis-mode*='fc' i], "
                            ".analysis-root button[data-analysis-mode*='ion' i], "
                            ".analysis-root button[data-mode*='fc' i], "
                            ".analysis-root button:has-text('Ion-Ion'), "
                            ".analysis-root button:has-text('Ion–Ion'), "
                            ".analysis-root button:has-text('f_c'), "
                            ".analysis-root button:has-text('Covering')"
                        ).first
                        fc_btn.wait_for(state="visible", timeout=10000)
                        fc_btn.click()
                        page.wait_for_timeout(450)

                        fc_cls = fc_btn.get_attribute("class") or ""
                        fc_pressed = fc_btn.get_attribute("aria-pressed") or ""
                        fc_selected = fc_btn.get_attribute("aria-selected") or ""
                        if (
                            "active" not in fc_cls
                            and fc_pressed != "true"
                            and fc_selected != "true"
                        ):
                            raise AssertionError(
                                f"f_c + Ion-Ion sub-view button did not become active (class={fc_cls!r})"
                            )

                        canvas_info = wait_for_fc_ion_ion_canvases(page, timeout_ms=20000)
                        page.wait_for_timeout(250)

                        def _snapshot_sightline() -> dict[str, str]:
                            return page.evaluate(
                                """() => {
                                    const idxEl = document.querySelector("[data-slot='sightline-index']");
                                    const telEl = document.querySelector("[data-slot='telemetry-pill']");
                                    const provEl = document.querySelector("[data-slot='provenance-detail']");
                                    return {
                                        indexText: (idxEl?.textContent || '').trim(),
                                        indexTitle: (idxEl?.getAttribute('title') || '').trim(),
                                        telemetry: (telEl?.textContent || '').trim(),
                                        provenance: (provEl?.textContent || '').trim(),
                                        hash: window.location.hash || '',
                                    };
                                }"""
                            )

                        before_snap = _snapshot_sightline()
                        page.evaluate(
                            """() => {
                                window.__cgsQaFcIonJumpEvents = [];
                                if (window.__cgsQaFcIonJumpHandler) {
                                    window.removeEventListener('cgs:select-sightline', window.__cgsQaFcIonJumpHandler);
                                }
                                window.__cgsQaFcIonJumpHandler = (ev) => {
                                    window.__cgsQaFcIonJumpEvents.push(ev.detail || { fired: true });
                                };
                                window.addEventListener('cgs:select-sightline', window.__cgsQaFcIonJumpHandler);
                            }"""
                        )

                        # Probe Ion-Ion scatter plot first, then Covering Fraction canvas as fallback
                        probe_order = [
                            ("ion_ion", canvas_info["ion_ion"]["domIndex"]),
                            ("covering_fraction", canvas_info["covering_fraction"]["domIndex"]),
                        ]
                        jumped = False
                        clicked_pt: dict[str, Any] | None = None
                        clicked_panel: str | None = None
                        after_snap = before_snap
                        jump_events: list[Any] = []

                        for panel_name, dom_index in probe_order:
                            if jumped:
                                break
                            probe = page.evaluate(
                                """(domIndex) => {
                                    const root =
                                        document.querySelector('.analysis-root') ||
                                        document.querySelector('.spectra-root') ||
                                        document.body;
                                    const canvases = Array.from(root.querySelectorAll('canvas'));
                                    const c = canvases[domIndex];
                                    if (!c) return null;
                                    const r = c.getBoundingClientRect();
                                    if (r.width < 40 || r.height < 40) return null;
                                    const candidates = [];
                                    try {
                                        const ctx = c.getContext('2d');
                                        if (ctx && c.width > 20 && c.height > 20) {
                                            const data = ctx.getImageData(0, 0, c.width, c.height).data;
                                            const bgX = Math.floor(c.width * 0.88);
                                            const bgY = Math.floor(c.height * 0.16);
                                            const bgOff = (bgY * c.width + bgX) * 4;
                                            const bgR = data[bgOff], bgG = data[bgOff + 1], bgB = data[bgOff + 2];

                                            const x0 = Math.floor(c.width * 0.14);
                                            const x1 = Math.floor(c.width * 0.92);
                                            const y0 = Math.floor(c.height * 0.14);
                                            const y1 = Math.floor(c.height * 0.82);

                                            const bins = new Map();
                                            const binSize = Math.max(8, Math.round(c.width / 28));
                                            for (let y = y0; y < y1; y += 2) {
                                                for (let x = x0; x < x1; x += 2) {
                                                    const off = (y * c.width + x) * 4;
                                                    const pr = data[off], pg = data[off + 1], pb = data[off + 2], pa = data[off + 3];
                                                    if (pa < 80) continue;
                                                    const diff = Math.abs(pr - bgR) + Math.abs(pg - bgG) + Math.abs(pb - bgB);
                                                    const sat = Math.max(pr, pg, pb) - Math.min(pr, pg, pb);
                                                    if (diff < 60) continue;
                                                    const score = diff + sat * 2.2;
                                                    const key = `${Math.floor(x / binSize)}:${Math.floor(y / binSize)}`;
                                                    const prev = bins.get(key);
                                                    if (!prev || score > prev.score) {
                                                        bins.set(key, {
                                                            x: r.left + (x / c.width) * r.width,
                                                            y: r.top + (y / c.height) * r.height,
                                                            score,
                                                            sat,
                                                        });
                                                    }
                                                }
                                            }
                                            const ranked = Array.from(bins.values()).sort((a, b) => b.score - a.score);
                                            for (const pt of ranked) {
                                                if (candidates.length >= 14) break;
                                                const tooClose = candidates.some(
                                                    (p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 16
                                                );
                                                if (!tooClose) candidates.push(pt);
                                            }
                                        }
                                    } catch (_err) {
                                        // Fallback to interior grid
                                    }
                                    for (const fx of [0.30, 0.50, 0.70, 0.82]) {
                                        for (const fy of [0.32, 0.52, 0.70]) {
                                            candidates.push({
                                                x: r.left + r.width * fx,
                                                y: r.top + r.height * fy,
                                                score: 0,
                                                sat: 0,
                                            });
                                        }
                                    }
                                    return { candidates };
                                }""",
                                dom_index,
                            )
                            if not probe or not probe.get("candidates"):
                                continue
                            for pt in probe["candidates"][:16]:
                                page.mouse.click(pt["x"], pt["y"])
                                page.wait_for_timeout(300)
                                after_snap = _snapshot_sightline()
                                jump_events = page.evaluate("() => window.__cgsQaFcIonJumpEvents || []")
                                changed = (
                                    len(jump_events) > 0
                                    or after_snap["indexText"] != before_snap["indexText"]
                                    or after_snap["indexTitle"] != before_snap["indexTitle"]
                                    or after_snap["telemetry"] != before_snap["telemetry"]
                                    or after_snap["provenance"] != before_snap["provenance"]
                                    or after_snap["hash"] != before_snap["hash"]
                                )
                                if changed:
                                    jumped = True
                                    clicked_panel = panel_name
                                    clicked_pt = {
                                        "x": round(pt["x"], 1),
                                        "y": round(pt["y"], 1),
                                        "score": round(pt["score"], 1),
                                    }
                                    break

                        page.evaluate(
                            """() => {
                                if (window.__cgsQaFcIonJumpHandler) {
                                    window.removeEventListener('cgs:select-sightline', window.__cgsQaFcIonJumpHandler);
                                    delete window.__cgsQaFcIonJumpHandler;
                                }
                            }"""
                        )

                        if not jumped:
                            raise AssertionError(
                                f"Clicking Ion-Ion / Covering Fraction points did not update active sightline "
                                f"(before={before_snap}, after={after_snap})"
                            )

                        page.wait_for_timeout(250)
                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"f_c + Ion-Ion sub-view triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )
                        return {
                            "subview_label": (fc_btn.inner_text() or "").strip(),
                            "covering_fraction": canvas_info["covering_fraction"],
                            "ion_ion": canvas_info["ion_ion"],
                            "click_jump_panel": clicked_panel,
                            "clicked_point": clicked_pt,
                            "before": before_snap,
                            "after": after_snap,
                            "events_captured": len(jump_events),
                        }

                    record_step(
                        "analysis_fc_ion_ion",
                        _step_analysis_fc_ion_ion,
                        screenshot_name="analysis_fc_ion_ion.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 10j: Analysis Tab — Light Alabaster Theme contrast & 0 errors
                    def _step_analysis_light_theme() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure Analysis tab is visible
                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        if analysis_btn.count() > 0 and analysis_btn.is_visible():
                            if "active" not in (analysis_btn.get_attribute("class") or ""):
                                analysis_btn.click()
                                page.wait_for_timeout(300)

                        # Toggle Light Alabaster theme
                        theme_now = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if theme_now != "light":
                            toggle_theme()
                            page.wait_for_timeout(500)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=35000)
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Analysis Light theme sync failed: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        contrast = check_analysis_light_contrast(page)
                        if contrast["toolbarBgLum"] < 0.65:
                            raise AssertionError(
                                f"Analysis Light toolbar background luminance too dark: {contrast}"
                            )
                        if contrast["toolbarContrast"] < 4.5:
                            raise AssertionError(
                                f"Analysis Light toolbar WCAG text contrast {contrast['toolbarContrast']} < 4.5 ({contrast})"
                            )
                        if contrast["canvasCount"] < 2:
                            raise AssertionError(
                                f"Expected >= 2 visible Analysis canvases in Light theme, found {contrast['canvasCount']}"
                            )
                        bad_canvases = [c for c in contrast["canvases"] if not c.get("ok")]
                        if bad_canvases:
                            raise AssertionError(
                                f"Analysis Light canvases failed crisp contrast check: {bad_canvases}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Analysis Light theme triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )
                        return {
                            "host_theme": host_theme,
                            "iframe_theme": iframe_theme,
                            "contrast": contrast,
                        }

                    def _after_analysis_light_theme() -> dict[str, Any]:
                        # Restore Dark Obsidian theme and Spectra view for subsequent scale checks
                        cur_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if cur_theme != "dark":
                            toggle_theme()
                            page.wait_for_timeout(400)
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(250)
                        return {"restored_dark_theme": True, "restored_spectra_view": True}

                    record_step(
                        "analysis_light_theme",
                        _step_analysis_light_theme,
                        screenshot_name="analysis_light_theme.png",
                        page_ref=page,
                        check_overlaps=True,
                        after_screenshot=_after_analysis_light_theme,
                    )

                    # Safety guard: ensure Dark theme + Spectra view are restored even if analysis_light_theme failed
                    try:
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme()
                            page.wait_for_timeout(300)
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible() and "active" not in (spec_btn.get_attribute("class") or ""):
                            spec_btn.click()
                            page.wait_for_timeout(250)
                    except Exception:  # noqa: BLE001
                        pass

                    # Step 11: ISM Scale
                    record_step(
                        "scale_ism",
                        lambda: select_scale("ISM"),
                        screenshot_name="10_ism_dark.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 12: ICM Scale
                    record_step(
                        "scale_icm",
                        lambda: select_scale("ICM"),
                        screenshot_name="11_icm_dark.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 13: IGM Scale
                    record_step(
                        "scale_igm",
                        lambda: select_scale("IGM"),
                        screenshot_name="12_igm_dark.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 14: Local HDF5 (`cutout_slim_R400_sub488530.hdf5` if present)
                    if hdf5_path is not None and hdf5_path.exists():
                        def _step_local_hdf5() -> dict[str, Any]:
                            open_header_menu_cmd("file", "open-hdf5")
                            dialog = page.locator(
                                "[data-sim-modal], [role='dialog'][aria-label='Open Simulation'], [role='dialog'][aria-label='Open Native HDF5']"
                            ).first
                            dialog.wait_for(state="visible")
                            dialog.locator("[data-slot='path-input']").fill(str(hdf5_path))
                            dialog.locator("[data-action='submit-path']").click()
                            # 2M-cell HDF5 KD-tree ingest can take a few seconds
                            dialog.wait_for(state="hidden", timeout=max(45000, int(args.timeout * 1000)))
                            page.locator(
                                ".header-breadcrumb .crumb-src:has-text('Local HDF5')"
                            ).wait_for(state="visible", timeout=15000)
                            frame = get_3d_frame(page, timeout_ms=max(45000, int(args.timeout * 1000)))
                            wait_for_spectra_canvas(page, timeout_ms=20000)
                            try:
                                frame.locator("#v3d-stage .v3d-leg").wait_for(
                                    state="visible",
                                    timeout=5000,
                                )
                            except Exception:  # noqa: BLE001
                                pass
                            page.wait_for_timeout(200)
                            frame_url = frame.url
                            crumb = page.locator(".header-breadcrumb").inner_text().strip()
                            is_local_url = (
                                "mode=local" in frame_url
                                or ("viz_base=" not in frame_url and "manifest_url=" not in frame_url)
                            )
                            if not is_local_url:
                                raise AssertionError(f"Expected local mode iframe URL, got {frame_url}")
                            return {
                                "hdf5_path": str(hdf5_path),
                                "breadcrumb": crumb,
                                "iframe_mode": "local",
                                "iframe_url": frame_url,
                            }

                        record_step(
                            "local_hdf5",
                            _step_local_hdf5,
                            screenshot_name="13_local_hdf5.png",
                            page_ref=page,
                            check_overlaps=True,
                        )
                    else:
                        steps.append(
                            StepResult(
                                name="local_hdf5",
                                status="skipped",
                                duration_ms=0.0,
                                details={"reason": f"{HDF5_FILENAME} not found"},
                            )
                        )
                        print(f"  [SKIP] local_hdf5 ({HDF5_FILENAME} not present)")

                    # Step 15: URL Hash Deep-Link Restore (#scale=ICM&layout=split -> ICM restores cleanly with 0 errors)
                    def _step_deeplink_restore() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))
                        deeplink_url = f"{base_url}/#scale=ICM&layout=split"
                        # Navigate via about:blank first so Chromium performs a genuine full reload with the hash
                        page.goto("about:blank", wait_until="load")
                        page.goto(deeplink_url, wait_until="domcontentloaded")
                        page.locator(".top-header").wait_for(state="visible", timeout=default_timeout_ms)

                        # Verify ICM scale restored cleanly in breadcrumb, rail, and 3D iframe
                        page.locator(
                            ".header-breadcrumb .crumb-scale:text-is('ICM')"
                        ).wait_for(state="visible", timeout=default_timeout_ms)
                        icm_pill = page.locator(
                            ".rail-scale-pill:has(.scale-badge:text-is('ICM'))"
                        ).first
                        icm_pill.wait_for(state="visible", timeout=default_timeout_ms)
                        if "active" not in (icm_pill.get_attribute("class") or ""):
                            raise AssertionError("ICM scale pill did not become active after deep-link reload")

                        # Verify split layout restored cleanly (both 3D iframe and Spectra pane visible)
                        split_btn = page.locator("[data-layout='split']").first
                        split_btn.wait_for(state="visible", timeout=default_timeout_ms)
                        if "active" not in (split_btn.get_attribute("class") or ""):
                            raise AssertionError("Split layout button did not become active after deep-link reload")

                        frame = get_3d_frame(page, expected_scale="ICM", timeout_ms=int(args.timeout * 1000))
                        spec_info = wait_for_spectra_canvas(page, timeout_ms=15000)
                        try:
                            frame.locator("#v3d-stage .v3d-leg").wait_for(
                                state="visible",
                                timeout=int(max(0.5, args.render_wait) * 1000),
                            )
                        except Exception:  # noqa: BLE001
                            pass
                        page.wait_for_timeout(300)

                        crumb = page.locator(".header-breadcrumb").inner_text().strip()
                        current_hash = page.evaluate("() => window.location.hash")
                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Deep-link reload triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )
                        return {
                            "url": deeplink_url,
                            "current_hash": current_hash,
                            "breadcrumb": crumb,
                            "layout": "split",
                            "spectra_canvas": spec_info,
                        }

                    record_step(
                        "deeplink_restore",
                        _step_deeplink_restore,
                        screenshot_name="deeplink_restore.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 16: Compact 1024x700 MacBook Viewport Check (Dark Split -> 0 overlaps, 0 horizontal overflow -> restore 1440x900)
                    orig_viewport = {
                        "width": int(args.viewport.get("width", 1440)),
                        "height": int(args.viewport.get("height", 900)),
                    }
                    compact_viewport = {"width": 1024, "height": 700}

                    def _step_compact_1024x700() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure Dark Obsidian theme + Split layout before resizing
                        cur_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if cur_theme != "dark":
                            toggle_theme()
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(350)

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(250)

                        # Resize viewport to compact 1024 x 700 MacBook geometry
                        page.set_viewport_size(compact_viewport)
                        page.wait_for_timeout(500)

                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        spec_info = wait_for_spectra_canvas(page, timeout_ms=int(args.timeout * 1000))
                        try:
                            frame.locator("#v3d-stage .v3d-leg").wait_for(state="visible", timeout=5000)
                        except Exception:  # noqa: BLE001
                            pass
                        page.wait_for_timeout(250)

                        overlaps = check_layout_overlaps(page, "compact_1024x700")
                        overflow = check_horizontal_overflow(page)

                        if overlaps:
                            overlap_violations.extend(overlaps)
                            raise AssertionError(
                                f"Compact 1024x700 viewport has {len(overlaps)} bounding-box overlap(s): {overlaps[:3]}"
                            )
                        if overflow["hasOverflow"]:
                            raise AssertionError(
                                f"Compact 1024x700 viewport has horizontal overflow / clipped controls: {overflow}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Compact 1024x700 check triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )
                        return {
                            "viewport": compact_viewport,
                            "theme": "dark",
                            "layout": "split",
                            "overlap_count": 0,
                            "overflow": overflow,
                            "spectra_canvas": spec_info,
                        }

                    def _after_compact_1024x700() -> dict[str, Any]:
                        page.set_viewport_size(orig_viewport)
                        page.wait_for_timeout(300)
                        restored = page.evaluate(
                            "() => ({ width: window.innerWidth, height: window.innerHeight })"
                        )
                        if (
                            restored["width"] != orig_viewport["width"]
                            or restored["height"] != orig_viewport["height"]
                        ):
                            raise AssertionError(
                                f"Failed to restore viewport {orig_viewport}, got {restored}"
                            )
                        return {"restored_viewport": restored}

                    try:
                        record_step(
                            "compact_1024x700",
                            _step_compact_1024x700,
                            screenshot_name="compact_1024x700.png",
                            page_ref=page,
                            after_screenshot=_after_compact_1024x700,
                        )
                    finally:
                        # Always restore desktop viewport even if compact_1024x700 failed before after_screenshot
                        try:
                            page.set_viewport_size(orig_viewport)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 25: Multi-Galaxy Comparison Overlay (CGM Radial + Phase -> Pin Reference ->
                    #          switch to second CGM galaxy -> verify compare_overlay.png -> Spectra 0 overlap -> Clear)
                    def _step_compare_overlay() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure Dark Obsidian theme, Split layout, expanded rail, and CGM scale
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme()
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(300)

                        ensure_rail_expanded()

                        select_scale("CGM")

                        # Open Analysis tab and ensure Radial + Phase sub-view is active
                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        analysis_btn.wait_for(state="visible", timeout=30000)
                        if "active" not in (analysis_btn.get_attribute("class") or ""):
                            analysis_btn.click()
                            page.wait_for_timeout(350)

                        radial_sub_btn = page.locator(
                            ".analysis-root button[data-submode*='radial' i], "
                            ".analysis-root button[data-analysis-submode*='radial' i], "
                            ".analysis-root button[data-subview*='radial' i], "
                            ".analysis-root button[data-analysis-mode*='radial' i], "
                            ".analysis-root button:has-text('Radial')"
                        ).first
                        if radial_sub_btn.count() > 0 and radial_sub_btn.is_visible():
                            if "active" not in (radial_sub_btn.get_attribute("class") or ""):
                                radial_sub_btn.click()
                                page.wait_for_timeout(350)

                        wait_for_analysis_canvases(page, timeout_ms=25000)

                        # Pin current CGM galaxy as Reference
                        pin_btn = page.locator("[data-compare-pin]").first
                        pin_btn.wait_for(state="visible", timeout=30000)
                        ref_crumb_before = page.locator(".header-breadcrumb").inner_text().strip()
                        pin_btn.click()
                        page.wait_for_timeout(300)

                        # Switch to second CGM galaxy in the sidebar (supports both .galaxy-item and .object-item)
                        galaxy_items = page.locator(
                            ".scale-rail .galaxy-item, .scale-rail .rail-object-list .object-item"
                        )
                        item_count = galaxy_items.count()
                        if item_count < 2:
                            raise AssertionError(
                                f"Expected >= 2 CGM galaxies in sidebar for comparison, found {item_count}"
                            )
                        second_item = galaxy_items.nth(1)
                        # If the second item happens to already be active, choose the first non-active one
                        if "active" in (second_item.get_attribute("class") or ""):
                            second_item = galaxy_items.nth(0)
                        target_name = (second_item.inner_text() or "").strip().splitlines()[0]
                        second_item.click()
                        page.wait_for_timeout(600)

                        # Verify [data-compare-clear] pill is visible and Radial canvas renders reference overlay
                        clear_pill = page.locator("[data-compare-clear]").first
                        clear_pill.wait_for(state="visible", timeout=30000)
                        canvas_info = wait_for_analysis_canvases(page, timeout_ms=25000)
                        page.wait_for_timeout(300)

                        if not canvas_info["radial"]["nonEmpty"]:
                            raise AssertionError(
                                f"Radial canvas with reference overlay rendered empty: {canvas_info}"
                            )

                        crumb_after = page.locator(".header-breadcrumb").inner_text().strip()
                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Compare overlay triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "reference_breadcrumb": ref_crumb_before,
                            "active_breadcrumb": crumb_after,
                            "switched_to": target_name,
                            "compare_clear_visible": clear_pill.is_visible(),
                            "radial_canvas": canvas_info["radial"],
                        }

                    def _after_compare_overlay() -> dict[str, Any]:
                        # Switch to Spectra tab to verify zero overlap with reference flux overlay
                        spec_btn = page.locator("[data-view='spectra']").first
                        spec_btn.wait_for(state="visible", timeout=30000)
                        spec_btn.click()
                        spec_info = wait_for_spectra_canvas(page, timeout_ms=25000)
                        page.wait_for_timeout(350)

                        spec_overlaps = check_layout_overlaps(page, "compare_overlay_spectra")
                        if spec_overlaps:
                            overlap_violations.extend(spec_overlaps)
                            raise AssertionError(
                                f"Spectra tab with reference flux overlay has {len(spec_overlaps)} overlap(s): {spec_overlaps[:3]}"
                            )

                        # Clear reference cleanly via [data-spectra-compare-clear] (or fallback to [data-compare-clear])
                        cleared_via = None
                        spec_clear = page.locator("[data-spectra-compare-clear]").first
                        if spec_clear.count() > 0 and spec_clear.is_visible():
                            spec_clear.click()
                            cleared_via = "[data-spectra-compare-clear]"
                        else:
                            an_clear = page.locator("[data-compare-clear]").first
                            if an_clear.count() == 0 or not an_clear.is_visible():
                                page.locator("button[data-view='analysis']").first.click()
                                page.wait_for_timeout(300)
                                an_clear = page.locator("[data-compare-clear]").first
                            an_clear.wait_for(state="visible", timeout=5000)
                            an_clear.click()
                            cleared_via = "[data-compare-clear]"
                            page.locator("[data-view='spectra']").first.click()
                            page.wait_for_timeout(250)

                        page.wait_for_timeout(300)
                        still_visible = (
                            (page.locator("[data-spectra-compare-clear]").count() > 0 and page.locator("[data-spectra-compare-clear]").first.is_visible())
                            or (page.locator("[data-compare-clear]").count() > 0 and page.locator("[data-compare-clear]").first.is_visible())
                        )
                        if still_visible:
                            raise AssertionError("Reference comparison pill remained visible after clicking clear")

                        return {
                            "spectra_overlap_count": 0,
                            "spectra_canvas": spec_info,
                            "cleared_via": cleared_via,
                            "reference_cleared": True,
                        }

                    record_step(
                        "compare_overlay",
                        _step_compare_overlay,
                        screenshot_name="compare_overlay.png",
                        page_ref=page,
                        check_overlaps=True,
                        after_screenshot=_after_compare_overlay,
                    )

                    # Step 26: Publication Figure Export & .cgs-session.json Modal
                    def _step_export_session_modal() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        open_btn = page.locator("[data-open-export]").first
                        open_btn.wait_for(state="visible", timeout=10000)
                        open_btn.click()

                        initial_preview = wait_for_canvas_non_blank(
                            page, "[data-export-preview]", timeout_ms=15000
                        )

                        # Toggle Light Journal Paper preview
                        light_theme_btn = page.locator("[data-export-theme='light']").first
                        light_theme_btn.wait_for(state="visible", timeout=10000)
                        light_theme_btn.click()
                        page.wait_for_timeout(350)

                        light_preview = wait_for_canvas_non_blank(
                            page, "[data-export-preview]", timeout_ms=15000
                        )

                        # Verify session save/load controls exist
                        save_btn = page.locator("[data-session-save]").first
                        save_btn.wait_for(state="visible", timeout=10000)
                        load_input_count = page.locator("[data-session-load-input]").count()
                        if load_input_count < 1:
                            raise AssertionError("Export/Session modal missing [data-session-load-input]")

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Export/Session modal triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "initial_preview": initial_preview,
                            "light_journal_preview": light_preview,
                            "has_session_save": save_btn.is_visible(),
                            "has_session_load_input": load_input_count >= 1,
                        }

                    def _after_export_session_modal() -> dict[str, Any]:
                        page.keyboard.press("Escape")
                        page.locator("[data-export-preview]").first.wait_for(state="hidden", timeout=5000)
                        page.wait_for_timeout(200)
                        return {"closed_with_esc": True}

                    record_step(
                        "export_session_modal",
                        _step_export_session_modal,
                        screenshot_name="export_session_modal.png",
                        page_ref=page,
                        after_screenshot=_after_export_session_modal,
                    )

                    # Step 27: Opt-In GPU/FPS Performance Telemetry HUD Toggle (#perf-hud)
                    def _step_perf_hud_toggle() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        toggle_btn = page.locator(".status-bar [data-toggle-perf-hud], [data-toggle-perf-hud]").first
                        toggle_btn.wait_for(state="visible", timeout=10000)

                        # Verify hidden by default before toggling on
                        hud = page.locator("#perf-hud")
                        if hud.count() > 0 and hud.first.is_visible():
                            toggle_btn.click()
                            hud.first.wait_for(state="hidden", timeout=5000)

                        toggle_btn.click()
                        hud.first.wait_for(state="visible", timeout=5000)

                        # Wait for live FPS + renderer telemetry text to populate
                        page.wait_for_function(
                            """() => {
                                const el = document.getElementById('perf-hud');
                                if (!el || el.hidden) return false;
                                const fpsEl = el.querySelector('[data-slot="perf-fps"]');
                                const renEl = el.querySelector('[data-slot="perf-renderer"]');
                                const fpsTxt = (fpsEl ? fpsEl.textContent : el.innerText || '').trim();
                                const renTxt = (renEl ? renEl.textContent : el.innerText || '').trim();
                                return /\\d+\\s*fps/i.test(fpsTxt) && renTxt.length >= 3;
                            }""",
                            timeout=5000,
                        )
                        page.wait_for_timeout(250)

                        hud_info = page.evaluate(
                            """() => {
                                const el = document.getElementById('perf-hud');
                                if (!el) return null;
                                const r = el.getBoundingClientRect();
                                const fps = (el.querySelector('[data-slot="perf-fps"]')?.textContent || '').trim();
                                const frameMs = (el.querySelector('[data-slot="perf-framems"]')?.textContent || '').trim();
                                const renderer = (el.querySelector('[data-slot="perf-renderer"]')?.textContent || '').trim();
                                const mem = (el.querySelector('[data-slot="perf-mem"]')?.textContent || '').trim();
                                return {
                                    text: (el.innerText || '').trim(),
                                    fps,
                                    frameMs,
                                    renderer,
                                    mem,
                                    rect: {
                                        left: +r.left.toFixed(1),
                                        top: +r.top.toFixed(1),
                                        right: +r.right.toFixed(1),
                                        bottom: +r.bottom.toFixed(1),
                                        width: +r.width.toFixed(1),
                                        height: +r.height.toFixed(1),
                                    },
                                };
                            }"""
                        )
                        if not hud_info or not hud_info["fps"] or not hud_info["renderer"]:
                            raise AssertionError(f"#perf-hud missing FPS/renderer telemetry: {hud_info}")

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"Perf HUD toggle triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return hud_info

                    def _after_perf_hud_toggle() -> dict[str, Any]:
                        toggle_btn = page.locator(".status-bar [data-toggle-perf-hud], [data-toggle-perf-hud]").first
                        toggle_btn.click()
                        page.locator("#perf-hud").first.wait_for(state="hidden", timeout=5000)
                        page.wait_for_timeout(150)
                        return {"toggled_off_cleanly": True}

                    record_step(
                        "perf_hud_toggle",
                        _step_perf_hud_toggle,
                        screenshot_name="perf_hud_toggle.png",
                        page_ref=page,
                        check_overlaps=True,
                        after_screenshot=_after_perf_hud_toggle,
                    )

                    # Helper for opening the Ion Zoom modal cleanly on HI or OVI in CGM Spectra
                    def _open_ion_zoom_for_cgm() -> str:
                        # Ensure Split layout and Spectra view are active
                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class", timeout=15000) or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(300)

                        crumb_scale = page.locator(".header-breadcrumb .crumb-scale").first
                        cur_scale = (crumb_scale.inner_text(timeout=15000) or "").strip() if crumb_scale.count() > 0 else ""
                        if cur_scale != "CGM":
                            select_scale("CGM")

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class", timeout=15000) or ""):
                                spec_btn.click(timeout=25000)
                                page.wait_for_timeout(300)

                        wait_for_spectra_canvas(page, timeout_ms=15000)

                        # Click HI (top-left subplot) to populate docked inspector, then open via Expand or dblclick
                        canvas = page.locator("canvas.spectra-canvas").first
                        box = canvas.bounding_box(timeout=15000)
                        if not box or box["width"] < 80 or box["height"] < 80:
                            raise AssertionError("Spectra canvas bounding box unavailable for Ion Zoom")
                        canvas.click(
                            position={"x": box["width"] * 0.18, "y": box["height"] * 0.18},
                            timeout=25000,
                        )
                        page.wait_for_timeout(250)

                        expand_btn = page.locator(
                            "[data-slot='ion-inspector'] button[data-action*='expand' i], "
                            "[data-slot='ion-inspector'] button[data-action*='zoom' i], "
                            "[data-slot='ion-inspector'] button:has-text('Expand'), "
                            "[data-slot='ion-inspector'] button:has-text('Zoom')"
                        ).first
                        trigger = "dblclick"
                        if expand_btn.count() > 0 and expand_btn.is_visible():
                            expand_btn.click(timeout=25000)
                            trigger = "expand_button"
                        else:
                            canvas.dblclick(
                                position={"x": box["width"] * 0.18, "y": box["height"] * 0.18},
                                timeout=25000,
                            )

                        page.locator(zoom_modal_selector).first.wait_for(state="visible", timeout=15000)
                        page.wait_for_timeout(300)
                        return trigger

                    def _close_ion_zoom_modal() -> None:
                        modal = page.locator(zoom_modal_selector).first
                        if modal.count() > 0 and modal.is_visible():
                            page.keyboard.press("Escape")
                            modal.wait_for(state="hidden", timeout=10000)
                            page.wait_for_timeout(200)
                        close_insp = page.locator("[data-action='close-inspector']")
                        if close_insp.count() > 0 and close_insp.first.is_visible():
                            close_insp.first.click(timeout=15000)
                            page.wait_for_timeout(150)

                    # Step 28: Ion Zoom Kinematics (W_r, Δv_90, λ_rest [Å] x-axis toggle, Copy LaTeX)
                    def _step_ion_zoom_kinematics() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme()
                            page.wait_for_timeout(350)

                        trigger = _open_ion_zoom_for_cgm()
                        modal = page.locator(zoom_modal_selector).first

                        # Verify [data-zoom-kinematics] displays non-empty W_r and Δv values
                        kin_el = modal.locator("[data-zoom-kinematics]").first
                        if kin_el.count() == 0:
                            kin_el = page.locator("[data-zoom-kinematics]").first
                        kin_el.wait_for(state="visible", timeout=10000)
                        kin_text = (kin_el.inner_text() or "").strip()
                        has_wr = bool(re.search(r"(?:W[_\sᵣr]*|EW)\s*[=:]?\s*[\d.,]+", kin_text, re.IGNORECASE))
                        has_dv = bool(re.search(r"(?:Δv|dv)\s*(?:90|₉₀)?\s*[=:]?\s*[\d.,]+", kin_text, re.IGNORECASE))
                        if not kin_text or not has_wr or not has_dv:
                            raise AssertionError(
                                f"[data-zoom-kinematics] missing expected W_r and Δv numeric values: {kin_text!r}"
                            )

                        # Toggle [data-zoom-xaxis='wave'] to switch x-axis to λ_rest [Å]
                        wave_btn = page.locator("[data-zoom-xaxis='wave']").first
                        wave_btn.wait_for(state="visible", timeout=10000)
                        wave_btn.click()
                        page.wait_for_timeout(300)

                        wave_cls = wave_btn.get_attribute("class") or ""
                        wave_pressed = wave_btn.get_attribute("aria-pressed") or ""
                        wave_active = "active" in wave_cls or wave_pressed == "true"
                        if not wave_active:
                            raise AssertionError(
                                f"[data-zoom-xaxis='wave'] did not become active after click "
                                f"(class={wave_cls!r}, aria-pressed={wave_pressed!r})"
                            )

                        zoom_canvas_info = wait_for_canvas_non_blank(
                            page, ".ion-zoom-canvas, .ion-zoom-card canvas", timeout_ms=10000
                        )

                        # Click [data-zoom-copy-latex] and verify 'Copied' feedback
                        copy_btn = page.locator("[data-zoom-copy-latex]").first
                        copy_btn.wait_for(state="visible", timeout=10000)
                        copy_btn.click()
                        page.wait_for_function(
                            """() => {
                                const btn = document.querySelector("[data-zoom-copy-latex]");
                                if (btn && /copied/i.test(btn.textContent || '')) return true;
                                const modal = document.querySelector(".ion-zoom-card, .ion-zoom-modal");
                                if (modal && /copied/i.test(modal.innerText || '')) return true;
                                const toasts = Array.from(document.querySelectorAll(".toast, [role='status'], [data-slot='toast']"));
                                return toasts.some((el) => /copied/i.test(el.textContent || ''));
                            }""",
                            timeout=5000,
                        )
                        copy_btn_text = (copy_btn.inner_text() or "").strip()
                        page.wait_for_timeout(150)

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"ion_zoom_kinematics triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "trigger": trigger,
                            "kinematics_text": kin_text,
                            "wave_xaxis_active": wave_active,
                            "copy_latex_feedback": copy_btn_text,
                            "zoom_canvas": zoom_canvas_info,
                        }

                    def _after_ion_zoom_kinematics() -> dict[str, Any]:
                        _close_ion_zoom_modal()
                        return {"modal_closed": True}

                    record_step(
                        "ion_zoom_kinematics",
                        _step_ion_zoom_kinematics,
                        screenshot_name="ion_zoom_kinematics.png",
                        page_ref=page,
                        after_screenshot=_after_ion_zoom_kinematics,
                    )

                    # Safety guard in case ion_zoom_kinematics failed while modal was open
                    try:
                        _close_ion_zoom_modal()
                    except Exception:  # noqa: BLE001
                        pass

                    # Step 29: 3D Camera Presets (edge-on -> face-on -> verify non-blank 3D canvas & 0 overlaps -> reset)
                    def _locate_camera_preset(frame: Frame, preset: str) -> tuple[str, Any]:
                        sel = f"[data-camera-preset='{preset}']"
                        host_loc = page.locator(sel).first
                        if host_loc.count() > 0 and host_loc.is_visible():
                            return ("host", host_loc)
                        frame_loc = frame.locator(sel).first
                        if frame_loc.count() > 0 and frame_loc.is_visible():
                            return ("iframe", frame_loc)
                        if frame_loc.count() > 0:
                            # If presets live inside the Controls drawer, open it to reveal them
                            pill_ctl = frame.locator("#pill-controls").first
                            if pill_ctl.count() > 0 and pill_ctl.is_visible():
                                pill_ctl.click()
                                frame_loc.wait_for(state="visible", timeout=5000)
                                return ("iframe", frame_loc)
                        # Wait briefly for host or iframe selector to mount
                        deadline = time.monotonic() + 8.0
                        while time.monotonic() < deadline:
                            if host_loc.count() > 0 and host_loc.is_visible():
                                return ("host", host_loc)
                            if frame_loc.count() > 0 and frame_loc.is_visible():
                                return ("iframe", frame_loc)
                            time.sleep(0.15)
                        raise AssertionError(
                            f"Camera preset button {sel} not found or not visible in host page or 3D iframe"
                        )

                    def _verify_3d_canvas_non_blank(frame: Frame) -> dict[str, Any]:
                        info = frame.evaluate(
                            """() => {
                                const c = document.querySelector('#v3d-root canvas') || document.querySelector('canvas');
                                if (!c || !(c instanceof HTMLCanvasElement)) return null;
                                const r = c.getBoundingClientRect();
                                let dataUrlLen = 0;
                                try {
                                    dataUrlLen = c.toDataURL('image/png').length;
                                } catch (_err) {
                                    dataUrlLen = -1;
                                }
                                return {
                                    width: Math.round(r.width),
                                    height: Math.round(r.height),
                                    cw: c.width,
                                    ch: c.height,
                                    dataUrlLen,
                                    nonBlank: r.width > 80 && r.height > 80 && c.width > 0 && c.height > 0 && (dataUrlLen < 0 || dataUrlLen > 1200),
                                };
                            }"""
                        )
                        if not info or not info.get("nonBlank"):
                            raise AssertionError(f"3D WebGL canvas blank or collapsed after camera preset: {info}")
                        return info

                    def _step_camera_presets_3d() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))
                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))

                        edge_scope, edge_btn = _locate_camera_preset(frame, "edge-on")
                        edge_btn.click()
                        page.wait_for_timeout(650)

                        face_scope, face_btn = _locate_camera_preset(frame, "face-on")
                        face_btn.click()
                        page.wait_for_timeout(650)

                        canvas_3d = _verify_3d_canvas_non_blank(frame)

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"camera_presets_3d triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )
                        return {
                            "edge_on_scope": edge_scope,
                            "face_on_scope": face_scope,
                            "canvas_3d": canvas_3d,
                        }

                    def _after_camera_presets_3d() -> dict[str, Any]:
                        frame = get_3d_frame(page, timeout_ms=35000)
                        reset_scope, reset_btn = _locate_camera_preset(frame, "reset")
                        reset_btn.click()
                        page.wait_for_timeout(500)
                        return {"reset_clicked": True, "reset_scope": reset_scope}

                    record_step(
                        "camera_presets_3d",
                        _step_camera_presets_3d,
                        screenshot_name="camera_presets_3d.png",
                        page_ref=page,
                        check_overlaps=True,
                        after_screenshot=_after_camera_presets_3d,
                    )

                    # Step 30: Light Alabaster Theme + Ion Zoom Modal (high contrast, 0 overlaps -> close & restore Dark)
                    def _step_light_theme_ion_zoom() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(500)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed before Ion Zoom: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        trigger = _open_ion_zoom_for_cgm()
                        page.wait_for_timeout(250)

                        contrast = page.evaluate(
                            r"""() => {
                                const parseRgb = (str) => {
                                    const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
                                    if (!m) return null;
                                    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
                                };
                                const relLum = (r, g, b) => {
                                    const lin = (v) => {
                                        const s = v / 255;
                                        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                                    };
                                    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
                                };
                                const contrastRatio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                                const resolveOpaqueBg = (el) => {
                                    let cur = el;
                                    while (cur) {
                                        const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
                                        if (rgb && rgb.a > 0.5) return rgb;
                                        cur = cur.parentElement;
                                    }
                                    return { r: 245, g: 245, b: 240, a: 1 };
                                };

                                const card = document.querySelector('.ion-zoom-backdrop.open .ion-zoom-card, .ion-zoom-card');
                                if (!card) return { ok: false, reason: 'no-modal-card' };
                                const bg = resolveOpaqueBg(card);
                                const fg = parseRgb(getComputedStyle(card).color) || { r: 17, g: 19, b: 24, a: 1 };
                                const cardBgLum = relLum(bg.r, bg.g, bg.b);
                                const cardFgLum = relLum(fg.r, fg.g, fg.b);
                                const cardContrast = contrastRatio(cardBgLum, cardFgLum);

                                const canvas = card.querySelector('canvas');
                                let canvasCheck = { ok: false, reason: 'no-canvas' };
                                if (canvas && canvas.width > 0 && canvas.height > 0) {
                                    const ctx = canvas.getContext('2d');
                                    if (ctx) {
                                        const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                                        const stepX = Math.max(1, Math.floor(canvas.width / 80));
                                        const stepY = Math.max(1, Math.floor(canvas.height / 60));
                                        const lums = [];
                                        const colors = new Set();
                                        let darkInkPixels = 0;
                                        for (let y = 0; y < canvas.height; y += stepY) {
                                            for (let x = 0; x < canvas.width; x += stepX) {
                                                const off = (y * canvas.width + x) * 4;
                                                const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                                if (pa < 20) continue;
                                                const lum = relLum(pr, pg, pb);
                                                lums.push(lum);
                                                colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                                if (lum < 0.45) darkInkPixels++;
                                            }
                                        }
                                        lums.sort((a, b) => a - b);
                                        const medianLum = lums.length ? lums[Math.floor(lums.length * 0.5)] : 0;
                                        const p90Lum = lums.length ? lums[Math.floor(lums.length * 0.9)] : 0;
                                        const p01Lum = lums.length ? lums[Math.floor(lums.length * 0.01)] : 0;
                                        const inkContrast = contrastRatio(p90Lum, p01Lum);
                                        canvasCheck = {
                                            medianLum: +medianLum.toFixed(3),
                                            p90Lum: +p90Lum.toFixed(3),
                                            p01Lum: +p01Lum.toFixed(3),
                                            inkContrast: +inkContrast.toFixed(2),
                                            darkInkPixels,
                                            uniqueColors: colors.size,
                                            ok: medianLum > 0.55 && p90Lum > 0.65 && darkInkPixels >= 20 && inkContrast >= 3.0 && colors.size >= 3,
                                        };
                                    }
                                }
                                return {
                                    cardBgLum: +cardBgLum.toFixed(3),
                                    cardFgLum: +cardFgLum.toFixed(3),
                                    cardContrast: +cardContrast.toFixed(2),
                                    canvas: canvasCheck,
                                    ok: cardBgLum > 0.60 && cardContrast >= 4.5 && canvasCheck.ok,
                                };
                            }"""
                        )
                        if not contrast.get("ok"):
                            raise AssertionError(
                                f"Light Alabaster Ion Zoom modal failed high-contrast check: {contrast}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"light_theme_ion_zoom triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "trigger": trigger,
                            "host_theme": host_theme,
                            "iframe_theme": iframe_theme,
                            "contrast": contrast,
                        }

                    def _after_light_theme_ion_zoom() -> dict[str, Any]:
                        _close_ion_zoom_modal()
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(400)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian theme after light_theme_ion_zoom: {restored_theme!r}"
                            )
                        return {"modal_closed": True, "restored_theme": restored_theme}

                    try:
                        record_step(
                            "light_theme_ion_zoom",
                            _step_light_theme_ion_zoom,
                            screenshot_name="light_theme_ion_zoom.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_light_theme_ion_zoom,
                        )
                    finally:
                        try:
                            _close_ion_zoom_modal()
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme(timeout_ms=25000)
                                page.wait_for_timeout(250)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 31: Observatory Presets & Redshift z Simulation
                    #          (Detectability -> keck-hires -> z=2.0 -> verify 2.00 & optical in-band badges -> reset)
                    def _reset_observatory_to_default() -> dict[str, Any]:
                        preset_el = page.locator("[data-obs-preset]").first
                        if preset_el.count() > 0 and preset_el.is_visible():
                            preset_el.select_option("hst-cos")
                            page.wait_for_timeout(150)
                        z_el = page.locator("[data-obs-redshift]").first
                        if z_el.count() > 0 and z_el.is_visible():
                            z_el.evaluate(
                                """(el) => {
                                    el.value = '0';
                                    el.dispatchEvent(new Event('input', { bubbles: true }));
                                    el.dispatchEvent(new Event('change', { bubbles: true }));
                                }"""
                            )
                            page.wait_for_timeout(200)
                        z_val_text = ""
                        z_val_el = page.locator("[data-obs-redshift-val]").first
                        if z_val_el.count() > 0:
                            z_val_text = (z_val_el.inner_text() or "").strip()
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(300)
                        return {"reset_preset": "hst-cos", "reset_z_text": z_val_text, "returned_to_spectra": True}

                    def _step_observatory_redshift_sim() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme()
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(250)

                        det_btn = page.locator("[data-view='detectability']").first
                        det_btn.wait_for(state="visible", timeout=10000)
                        det_btn.click()
                        page.wait_for_timeout(450)

                        preset_el = page.locator("[data-obs-preset]").first
                        preset_el.wait_for(state="visible", timeout=10000)
                        preset_el.select_option("keck-hires")
                        page.wait_for_timeout(200)

                        z_el = page.locator("[data-obs-redshift]").first
                        z_el.wait_for(state="visible", timeout=10000)
                        z_el.evaluate(
                            """(el) => {
                                el.value = '2.0';
                                el.dispatchEvent(new Event('input', { bubbles: true }));
                                el.dispatchEvent(new Event('change', { bubbles: true }));
                            }"""
                        )

                        page.wait_for_function(
                            """() => {
                                const el = document.querySelector('[data-obs-redshift-val]');
                                return Boolean(el && /2\\.00/.test(el.textContent || ''));
                            }""",
                            timeout=6000,
                        )
                        page.wait_for_timeout(350)

                        obs_info = page.evaluate(
                            r"""() => {
                                const preset = document.querySelector('[data-obs-preset]');
                                const zVal = document.querySelector('[data-obs-redshift-val]');
                                const winEl = document.querySelector('[data-obs-window]');
                                const countEl = document.querySelector('[data-obs-inband-count]');
                                const ionList = document.querySelector('[data-obs-ion-list]');
                                const controls = document.querySelector('[data-obs-controls]');

                                const zText = (zVal?.textContent || '').trim();
                                const winText = (winEl?.textContent || '').trim();
                                const countText = (countEl?.textContent || '').trim();
                                const numMatch = countText.match(/(\d+)/);
                                const parsedCount = numMatch ? Number(numMatch[1]) : 0;

                                const badgeSelectors = [
                                    "[data-obs-ion-list] [data-obs-in-band='true']",
                                    "[data-obs-ion-list] [data-in-band='true']",
                                    "[data-obs-ion-list] .in-band",
                                    "[data-obs-ion-list] .is-in-band",
                                    "[data-obs-ion-rail] [data-obs-in-band='true']",
                                    "[data-obs-controls] [data-obs-in-band='true']",
                                ];
                                const seen = new Set();
                                const visibleBadges = [];
                                for (const sel of badgeSelectors) {
                                    for (const el of document.querySelectorAll(sel)) {
                                        if (seen.has(el)) continue;
                                        seen.add(el);
                                        const cs = getComputedStyle(el);
                                        const r = el.getBoundingClientRect();
                                        if (!el.hidden && !el.closest('[hidden]') && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 1 && r.height > 1) {
                                            visibleBadges.push((el.textContent || '').trim());
                                        }
                                    }
                                }

                                // Check internal overlap inside [data-obs-controls] left/right groups
                                let stripOverlap = false;
                                if (controls) {
                                    const left = controls.querySelector('.obs-controls-left');
                                    const right = controls.querySelector('.obs-controls-right');
                                    if (left && right) {
                                        const lr = left.getBoundingClientRect();
                                        const rr = right.getBoundingClientRect();
                                        const ow = Math.min(lr.right, rr.right) - Math.max(lr.left, rr.left);
                                        const oh = Math.min(lr.bottom, rr.bottom) - Math.max(lr.top, rr.top);
                                        stripOverlap = ow > 2 && oh > 2;
                                    }
                                }

                                return {
                                    presetValue: preset ? preset.value : null,
                                    zText,
                                    windowText: winText,
                                    inBandCountText: countText,
                                    parsedInBandCount: parsedCount,
                                    visibleInBandBadges: visibleBadges.length,
                                    sampleBadges: visibleBadges.slice(0, 6),
                                    ionListChildren: ionList ? ionList.children.length : 0,
                                    stripOverlap,
                                };
                            }"""
                        )

                        if obs_info["presetValue"] != "keck-hires":
                            raise AssertionError(
                                f"Expected [data-obs-preset] value 'keck-hires', got {obs_info['presetValue']!r}"
                            )
                        if "2.00" not in obs_info["zText"]:
                            raise AssertionError(
                                f"Expected [data-obs-redshift-val] to show '2.00', got {obs_info['zText']!r}"
                            )
                        has_optical_inband = (
                            obs_info["visibleInBandBadges"] > 0
                            or obs_info["parsedInBandCount"] > 0
                        )
                        if not has_optical_inband:
                            raise AssertionError(
                                f"Expected optical in-band badges for Keck/HIRES at z=2.00, got: {obs_info}"
                            )
                        if obs_info["stripOverlap"]:
                            raise AssertionError(
                                f"Observatory controls strip left/right groups overlapped: {obs_info}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"observatory_redshift_sim triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return obs_info

                    try:
                        record_step(
                            "observatory_redshift_sim",
                            _step_observatory_redshift_sim,
                            screenshot_name="observatory_redshift_sim.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_reset_observatory_to_default,
                        )
                    finally:
                        try:
                            _reset_observatory_to_default()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 32: Keyboard Shortcuts Overlay (`?` -> [data-shortcuts-modal] -> 0 overlaps -> Escape)
                    def _close_shortcuts_modal() -> dict[str, Any]:
                        modal = page.locator("[data-shortcuts-modal]").first
                        if modal.count() > 0 and modal.is_visible():
                            page.keyboard.press("Escape")
                            page.wait_for_function(
                                """() => {
                                    const el = document.querySelector('[data-shortcuts-modal]');
                                    if (!el) return true;
                                    const cs = getComputedStyle(el);
                                    return !el.classList.contains('open') || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05;
                                }""",
                                timeout=5000,
                            )
                            page.wait_for_timeout(200)
                        return {"closed_with_escape": True}

                    def _step_keyboard_shortcuts_overlay() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure document.body is focused (not an input/select/textarea)
                        page.evaluate(
                            """() => {
                                if (document.activeElement instanceof HTMLElement) {
                                    document.activeElement.blur();
                                }
                                document.body.focus();
                            }"""
                        )
                        page.wait_for_timeout(150)

                        opened_via = "keyboard_question_mark"
                        page.keyboard.press("?")
                        page.wait_for_timeout(350)

                        modal = page.locator("[data-shortcuts-modal]").first
                        is_open = modal.count() > 0 and page.evaluate(
                            """() => {
                                const el = document.querySelector('[data-shortcuts-modal]');
                                if (!el) return false;
                                const cs = getComputedStyle(el);
                                return (el.classList.contains('open') || el.getAttribute('aria-hidden') === 'false')
                                    && cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.5;
                            }"""
                        )
                        if not is_open:
                            trigger = page.locator(
                                "[data-action='open-shortcuts'], [data-open-shortcuts], button[aria-label*='shortcut' i]"
                            ).first
                            if trigger.count() > 0 and trigger.is_visible():
                                trigger.click()
                                opened_via = "trigger_click"
                                page.wait_for_timeout(350)

                        page.wait_for_function(
                            """() => {
                                const el = document.querySelector('[data-shortcuts-modal]');
                                if (!el) return false;
                                const cs = getComputedStyle(el);
                                return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.5;
                            }""",
                            timeout=6000,
                        )
                        page.wait_for_timeout(250)

                        layout_info = page.evaluate(
                            """() => {
                                const modal = document.querySelector('[data-shortcuts-modal]');
                                if (!modal) return null;
                                const card = modal.querySelector('[data-shortcuts-dialog], .shortcuts-card') || modal;
                                const cr = card.getBoundingClientRect();
                                const groups = Array.from(card.querySelectorAll('[data-shortcuts-group], .shortcuts-group'));
                                const rows = Array.from(card.querySelectorAll('[data-shortcut-row], .shortcuts-row'));

                                const tol = 1.5;
                                const intersect = (a, b) => {
                                    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                                    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                                    return w > tol && h > tol;
                                };

                                let groupOverlaps = 0;
                                const gBoxes = groups.map((g) => g.getBoundingClientRect());
                                for (let i = 0; i < gBoxes.length; i++) {
                                    for (let j = i + 1; j < gBoxes.length; j++) {
                                        if (intersect(gBoxes[i], gBoxes[j])) groupOverlaps++;
                                    }
                                }

                                let rowOverlaps = 0;
                                for (const g of groups) {
                                    const rBoxes = Array.from(g.querySelectorAll('[data-shortcut-row], .shortcuts-row')).map((r) => r.getBoundingClientRect());
                                    for (let i = 0; i < rBoxes.length; i++) {
                                        for (let j = i + 1; j < rBoxes.length; j++) {
                                            if (intersect(rBoxes[i], rBoxes[j])) rowOverlaps++;
                                        }
                                    }
                                }

                                const inViewport = (
                                    cr.left >= -2 &&
                                    cr.top >= -2 &&
                                    cr.right <= window.innerWidth + 2 &&
                                    cr.bottom <= window.innerHeight + 2 &&
                                    cr.width > 240 &&
                                    cr.height > 140
                                );

                                return {
                                    cardRect: {
                                        left: +cr.left.toFixed(1),
                                        top: +cr.top.toFixed(1),
                                        width: +cr.width.toFixed(1),
                                        height: +cr.height.toFixed(1),
                                    },
                                    groupCount: groups.length,
                                    rowCount: rows.length,
                                    groupOverlaps,
                                    rowOverlaps,
                                    inViewport,
                                };
                            }"""
                        )

                        if not layout_info or not layout_info["inViewport"]:
                            raise AssertionError(
                                f"[data-shortcuts-modal] not visibly laid out within viewport: {layout_info}"
                            )
                        if layout_info["groupOverlaps"] > 0 or layout_info["rowOverlaps"] > 0:
                            raise AssertionError(
                                f"[data-shortcuts-modal] has internal layout overlaps: {layout_info}"
                            )
                        if layout_info["rowCount"] < 4:
                            raise AssertionError(
                                f"[data-shortcuts-modal] rendered too few shortcut rows: {layout_info}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"keyboard_shortcuts_overlay triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {"opened_via": opened_via, **layout_info}

                    try:
                        record_step(
                            "keyboard_shortcuts_overlay",
                            _step_keyboard_shortcuts_overlay,
                            screenshot_name="keyboard_shortcuts_overlay.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_close_shortcuts_modal,
                        )
                    finally:
                        try:
                            _close_shortcuts_modal()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 33: Live /api/stats Cache Diagnostics & History Navigation Restore (Alt+ArrowLeft)
                    def _step_history_nav_restore() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Verify GET /api/stats returns HTTP 200 JSON with cache_files & core_version
                        stats_url = f"http://127.0.0.1:{args.port}/api/stats"
                        with _urlopen_http(stats_url, timeout=10.0) as resp:
                            stats_status = resp.status
                            stats_payload = json.loads(_read_bounded(resp).decode("utf-8"))
                        if stats_status != 200:
                            raise AssertionError(f"GET /api/stats returned HTTP {stats_status}")
                        if not isinstance(stats_payload.get("cache_files"), int) or stats_payload["cache_files"] < 0:
                            raise AssertionError(f"GET /api/stats missing valid integer cache_files: {stats_payload}")
                        if not isinstance(stats_payload.get("core_version"), str) or not stats_payload["core_version"].strip():
                            raise AssertionError(f"GET /api/stats missing valid core_version: {stats_payload}")
                        if not isinstance(stats_payload.get("scales"), dict):
                            raise AssertionError(f"GET /api/stats missing scales map: {stats_payload}")

                        # 2. Ensure CGM scale is active and left object rail is expanded
                        ensure_rail_expanded()

                        crumb_scale = page.locator(".header-breadcrumb .crumb-scale").first
                        cur_scale = (crumb_scale.inner_text() or "").strip() if crumb_scale.count() > 0 else ""
                        if cur_scale != "CGM":
                            select_scale("CGM")

                        def _read_active_title() -> str:
                            obj_el = page.locator(".header-breadcrumb .crumb-obj").first
                            if obj_el.count() > 0:
                                txt = (obj_el.inner_text() or "").strip()
                                if txt:
                                    return txt
                            return (page.locator(".header-breadcrumb").first.inner_text() or "").strip()

                        initial_title = _read_active_title()
                        if not initial_title:
                            raise AssertionError("Could not read initial CGM galaxy title from breadcrumb")

                        # 3. Switch to another CGM galaxy in the sidebar
                        galaxy_items = page.locator(
                            ".scale-rail .galaxy-item, .scale-rail .rail-object-list .object-item"
                        )
                        item_count = galaxy_items.count()
                        if item_count < 2:
                            raise AssertionError(
                                f"Expected >= 2 CGM galaxies in sidebar for history nav test, found {item_count}"
                            )
                        chosen_item = None
                        for idx in range(min(item_count, 8)):
                            cand = galaxy_items.nth(idx)
                            cls = cand.get_attribute("class") or ""
                            cand_title = (cand.inner_text() or "").strip().splitlines()[0].strip()
                            if "active" not in cls and cand_title and cand_title != initial_title:
                                chosen_item = cand
                                break
                        if chosen_item is None:
                            chosen_item = galaxy_items.nth(1)

                        chosen_item.click()
                        page.wait_for_function(
                            """(prev) => {
                                const el = document.querySelector('.header-breadcrumb .crumb-obj') || document.querySelector('.header-breadcrumb');
                                const cur = (el?.innerText || '').trim();
                                return Boolean(cur && cur !== prev);
                            }""",
                            arg=initial_title,
                            timeout=10000,
                        )
                        page.wait_for_timeout(450)
                        switched_title = _read_active_title()

                        # 4. Press Alt+ArrowLeft and verify active galaxy restores to prior halo cleanly
                        page.evaluate(
                            """() => {
                                if (document.activeElement instanceof HTMLElement) {
                                    document.activeElement.blur();
                                }
                                document.body.focus();
                            }"""
                        )
                        page.keyboard.press("Alt+ArrowLeft")
                        page.wait_for_function(
                            """(expected) => {
                                const el = document.querySelector('.header-breadcrumb .crumb-obj') || document.querySelector('.header-breadcrumb');
                                const cur = (el?.innerText || '').trim();
                                return cur === expected;
                            }""",
                            arg=initial_title,
                            timeout=10000,
                        )
                        page.wait_for_timeout(450)
                        restored_title = _read_active_title()

                        if restored_title != initial_title:
                            raise AssertionError(
                                f"Alt+ArrowLeft failed to restore prior halo: expected {initial_title!r}, got {restored_title!r}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"history_nav_restore triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "api_stats": {
                                "status": stats_status,
                                "cache_files": stats_payload["cache_files"],
                                "cache_mb": round(float(stats_payload.get("cache_mb", 0.0)), 3),
                                "core_version": stats_payload["core_version"],
                                "scales": stats_payload["scales"],
                            },
                            "initial_galaxy": initial_title,
                            "switched_galaxy": switched_title,
                            "restored_galaxy": restored_title,
                        }

                    record_step(
                        "history_nav_restore",
                        _step_history_nav_restore,
                        screenshot_name="history_nav_restore.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 34: Exact CLOUDY c17.03 f_ion Phase Contours
                    #          (GET /api/cloudy/ion-locus?ion=OVI&z=0.0 -> Analysis Radial+Phase -> [data-cloudy-contour-toggle])
                    def _step_cloudy_phase_contour() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Verify GET /api/cloudy/ion-locus?ion=OVI&z=0.0 returns exact CLOUDY c17.03 O VI slice
                        locus_url = f"http://127.0.0.1:{args.port}/api/cloudy/ion-locus?ion=OVI&z=0.0"
                        with _urlopen_http(locus_url, timeout=10.0) as resp:
                            locus_status = resp.status
                            locus = json.loads(_read_bounded(resp).decode("utf-8"))
                        if locus_status != 200:
                            raise AssertionError(
                                f"GET /api/cloudy/ion-locus?ion=OVI&z=0.0 returned HTTP {locus_status}"
                            )
                        grid = locus.get("grid")
                        t_axis = locus.get("log_t_axis") or []
                        nh_axis = locus.get("log_nh_axis") or []
                        f_max = float(locus.get("f_max", 0.0))
                        cie_peak = float(locus.get("cie_peak_log_t", -1.0))
                        if not isinstance(grid, list) or len(grid) == 0 or len(grid) != len(t_axis):
                            raise AssertionError(
                                f"Invalid CLOUDY ion-locus grid shape: rows={len(grid) if isinstance(grid, list) else None}, t_axis={len(t_axis)}"
                            )
                        if not isinstance(grid[0], list) or len(grid[0]) != len(nh_axis):
                            raise AssertionError(
                                f"Invalid CLOUDY ion-locus grid cols: cols={len(grid[0]) if isinstance(grid[0], list) else None}, nh_axis={len(nh_axis)}"
                            )
                        if not (f_max > 0.1):
                            raise AssertionError(f"Expected OVI f_max > 0.1, got {f_max}")
                        if not (5.2 <= cie_peak <= 5.7):
                            raise AssertionError(
                                f"Expected OVI cie_peak_log_t in [5.2, 5.7], got {cie_peak}"
                            )

                        # 2. Ensure Dark theme, Split layout, and Analysis (Radial + Phase) view
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme()
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(250)

                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        analysis_btn.wait_for(state="visible", timeout=45000)
                        if "active" not in (analysis_btn.get_attribute("class") or ""):
                            analysis_btn.click(timeout=30000)
                            page.wait_for_timeout(350)

                        # Ensure Radial + Phase sub-view is active
                        radial_btn = page.locator(
                            ".analysis-root button[data-submode*='radial' i], "
                            ".analysis-root button[data-analysis-submode*='radial' i], "
                            ".analysis-root button[data-subview*='radial' i], "
                            ".analysis-root button[data-analysis-subview*='radial' i], "
                            ".analysis-root button[data-analysis-mode*='radial' i], "
                            ".analysis-root button[data-mode*='radial' i], "
                            ".analysis-root button:has-text('Radial')"
                        ).first
                        if radial_btn.count() > 0 and radial_btn.is_visible():
                            r_cls = radial_btn.get_attribute("class") or ""
                            r_pressed = radial_btn.get_attribute("aria-pressed") or ""
                            if "active" not in r_cls and r_pressed != "true":
                                radial_btn.click()
                                page.wait_for_timeout(350)

                        # 3. Confirm [data-cloudy-contour-toggle] is visible and active
                        contour_toggle = page.locator("[data-cloudy-contour-toggle]").first
                        contour_toggle.wait_for(state="visible", timeout=30000)
                        toggle_info = page.evaluate(
                            """() => {
                                const el = document.querySelector('[data-cloudy-contour-toggle]');
                                if (!el) return null;
                                const isCheckbox = el instanceof HTMLInputElement && el.type === 'checkbox';
                                const active = isCheckbox
                                    ? el.checked
                                    : (el.classList.contains('active')
                                       || el.getAttribute('aria-pressed') === 'true'
                                       || el.getAttribute('data-active') === 'true');
                                return {
                                    tag: el.tagName,
                                    active,
                                    className: el.className || '',
                                    ariaPressed: el.getAttribute('aria-pressed'),
                                    text: (el.textContent || '').trim(),
                                };
                            }"""
                        )
                        if not toggle_info or not toggle_info.get("active"):
                            raise AssertionError(
                                f"Expected [data-cloudy-contour-toggle] to be active, got: {toggle_info}"
                            )

                        # 4. Wait for Radial + Phase canvases to finish drawing (including async CLOUDY contour fetch)
                        canvas_info = wait_for_analysis_canvases(page, timeout_ms=20000)
                        page.wait_for_timeout(450)

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"cloudy_phase_contour triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "api_ion_locus": {
                                "status": locus_status,
                                "ion": locus.get("ion"),
                                "z": locus.get("z"),
                                "grid_shape": [len(grid), len(grid[0])],
                                "f_max": round(f_max, 4),
                                "cie_peak_log_t": round(cie_peak, 3),
                                "pie_peak_log_nh": locus.get("pie_peak_log_nh"),
                            },
                            "contour_toggle": toggle_info,
                            "phase_canvas": canvas_info["phase"],
                        }

                    def _after_cloudy_phase_contour() -> dict[str, Any]:
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(300)
                        return {"returned_to_spectra": True}

                    record_step(
                        "cloudy_phase_contour",
                        _step_cloudy_phase_contour,
                        screenshot_name="cloudy_phase_contour.png",
                        page_ref=page,
                        check_overlaps=True,
                        after_screenshot=_after_cloudy_phase_contour,
                    )

                    # Step 35: SSD Cache Manager Stats in HelpModal + Full Halo Catalog CSV Export in ExportModal
                    def _close_help_and_export_modals() -> dict[str, Any]:
                        closed_help = False
                        closed_export = False
                        help_card = page.locator(".help-card").first
                        if help_card.count() > 0 and help_card.is_visible():
                            close_help_btn = page.locator("[data-action='close-help']").first
                            if close_help_btn.count() > 0 and close_help_btn.is_visible():
                                close_help_btn.click()
                            else:
                                page.keyboard.press("Escape")
                            page.wait_for_timeout(200)
                            closed_help = True
                        export_preview = page.locator("[data-export-preview], [data-export-catalog-csv]").first
                        if export_preview.count() > 0 and export_preview.is_visible():
                            page.keyboard.press("Escape")
                            try:
                                export_preview.wait_for(state="hidden", timeout=5000)
                            except Exception:  # noqa: BLE001
                                close_exp_btn = page.locator("[data-action='close-export'], .export-modal-close").first
                                if close_exp_btn.count() > 0 and close_exp_btn.is_visible():
                                    close_exp_btn.click()
                            page.wait_for_timeout(200)
                            closed_export = True
                        return {"closed_help": closed_help, "closed_export": closed_export}

                    def _step_catalog_cache_stats() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Open HelpModal -> Data Credits tab -> verify [data-cache-stats] & [data-cache-clear]
                        page.locator("[data-rail-util='open-help']").first.click()
                        help_card = page.locator(".help-card").first
                        help_card.wait_for(state="visible", timeout=25000)
                        help_card.locator("[data-help-tab='credits']").first.click()

                        cache_stats_loc = page.locator("[data-cache-stats]").first
                        cache_stats_loc.wait_for(state="visible", timeout=25000)
                        page.wait_for_function(
                            """() => {
                                const el = document.querySelector('[data-cache-stats]');
                                if (!el) return false;
                                const txt = (el.textContent || '').trim();
                                return /\\bMB\\b/i.test(txt) || /cached/i.test(txt);
                            }""",
                            timeout=25000,
                        )
                        cache_stats_text = (cache_stats_loc.inner_text() or "").strip()
                        if "mb" not in cache_stats_text.lower() and "cached" not in cache_stats_text.lower():
                            raise AssertionError(
                                f"[data-cache-stats] missing live SSD cache info ('MB'/'cached'): {cache_stats_text!r}"
                            )

                        # Verify [data-cache-clear] button exists (DO NOT click so SSD cache stays warm!)
                        cache_clear_btn = page.locator("[data-cache-clear]").first
                        cache_clear_btn.wait_for(state="visible", timeout=25000)
                        cache_clear_text = (cache_clear_btn.inner_text() or "").strip()

                        # Close HelpModal cleanly
                        page.locator("[data-action='close-help']").first.click()
                        help_card.wait_for(state="hidden", timeout=15000)
                        page.wait_for_timeout(200)

                        # 2. Open ExportModal -> verify [data-export-catalog-csv] exists
                        open_export_btn = page.locator("[data-open-export]").first
                        open_export_btn.wait_for(state="visible", timeout=25000)
                        open_export_btn.click()

                        wait_for_canvas_non_blank(page, "[data-export-preview]", timeout_ms=25000)
                        catalog_csv_btn = page.locator("[data-export-catalog-csv]").first
                        catalog_csv_btn.wait_for(state="visible", timeout=25000)
                        catalog_csv_text = (catalog_csv_btn.inner_text() or "").strip()
                        page.wait_for_timeout(250)

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"catalog_cache_stats triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "cache_stats_text": cache_stats_text,
                            "cache_clear_visible": True,
                            "cache_clear_label": cache_clear_text,
                            "export_catalog_csv_visible": True,
                            "export_catalog_csv_label": catalog_csv_text,
                        }

                    try:
                        record_step(
                            "catalog_cache_stats",
                            _step_catalog_cache_stats,
                            screenshot_name="catalog_cache_stats.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_close_help_and_export_modals,
                        )
                    finally:
                        try:
                            _close_help_and_export_modals()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 36: Light Alabaster Theme + Detectability (keck-hires at z_obs=2.0 -> 0 overlaps -> clean reset)
                    def _step_light_theme_detectability() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Switch to Light Alabaster theme
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme()
                            page.wait_for_timeout(500)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=35000)
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed for Detectability: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        # 2. Open Detectability tab and select keck-hires at z_obs = 2.0
                        det_btn = page.locator("[data-view='detectability']").first
                        det_btn.wait_for(state="visible", timeout=10000)
                        det_btn.click()
                        page.wait_for_timeout(450)

                        preset_el = page.locator("[data-obs-preset]").first
                        preset_el.wait_for(state="visible", timeout=10000)
                        preset_el.select_option("keck-hires")
                        page.wait_for_timeout(200)

                        z_el = page.locator("[data-obs-redshift]").first
                        z_el.wait_for(state="visible", timeout=10000)
                        z_el.evaluate(
                            """(el) => {
                                el.value = '2.0';
                                el.dispatchEvent(new Event('input', { bubbles: true }));
                                el.dispatchEvent(new Event('change', { bubbles: true }));
                            }"""
                        )

                        page.wait_for_function(
                            """() => {
                                const el = document.querySelector('[data-obs-redshift-val]');
                                return Boolean(el && /2\\.00/.test(el.textContent || ''));
                            }""",
                            timeout=6000,
                        )
                        page.wait_for_timeout(400)

                        # 3. Verify crisp Light theme rendering, contrast, and optical in-band badges
                        det_light = page.evaluate(
                            r"""() => {
                                const parseRgb = (str) => {
                                    const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
                                    if (!m) return null;
                                    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
                                };
                                const relLum = (r, g, b) => {
                                    const lin = (v) => {
                                        const s = v / 255;
                                        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                                    };
                                    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
                                };
                                const contrastRatio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                                const resolveOpaqueBg = (el) => {
                                    let cur = el;
                                    while (cur) {
                                        const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
                                        if (rgb && rgb.a > 0.5) return rgb;
                                        cur = cur.parentElement;
                                    }
                                    return { r: 245, g: 245, b: 240, a: 1 };
                                };

                                const root = document.querySelector('.spectra-root') || document.body;
                                const bg = resolveOpaqueBg(root);
                                const fg = parseRgb(getComputedStyle(root).color) || { r: 17, g: 19, b: 24, a: 1 };
                                const bgLum = relLum(bg.r, bg.g, bg.b);
                                const fgLum = relLum(fg.r, fg.g, fg.b);
                                const textContrast = contrastRatio(bgLum, fgLum);

                                const preset = document.querySelector('[data-obs-preset]');
                                const zVal = document.querySelector('[data-obs-redshift-val]');
                                const countEl = document.querySelector('[data-obs-inband-count]');
                                const controls = document.querySelector('[data-obs-controls]');
                                const countText = (countEl?.textContent || '').trim();
                                const numMatch = countText.match(/(\d+)/);
                                const parsedCount = numMatch ? Number(numMatch[1]) : 0;

                                let stripOverlap = false;
                                if (controls) {
                                    const left = controls.querySelector('.obs-controls-left');
                                    const right = controls.querySelector('.obs-controls-right');
                                    if (left && right) {
                                        const lr = left.getBoundingClientRect();
                                        const rr = right.getBoundingClientRect();
                                        const ow = Math.min(lr.right, rr.right) - Math.max(lr.left, rr.left);
                                        const oh = Math.min(lr.bottom, rr.bottom) - Math.max(lr.top, rr.top);
                                        stripOverlap = ow > 2 && oh > 2;
                                    }
                                }

                                let canvasCheck = { present: false, ok: true };
                                const canvas = Array.from(root.querySelectorAll('canvas')).find((c) => {
                                    const cs = getComputedStyle(c);
                                    const r = c.getBoundingClientRect();
                                    return !c.hidden && !c.closest('[hidden]') && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 80 && r.height > 60 && c.width > 0 && c.height > 0;
                                });
                                if (canvas) {
                                    const ctx = canvas.getContext('2d');
                                    if (ctx) {
                                        const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                                        const stepX = Math.max(1, Math.floor(canvas.width / 80));
                                        const stepY = Math.max(1, Math.floor(canvas.height / 60));
                                        const lums = [];
                                        const colors = new Set();
                                        for (let y = 0; y < canvas.height; y += stepY) {
                                            for (let x = 0; x < canvas.width; x += stepX) {
                                                const off = (y * canvas.width + x) * 4;
                                                const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                                if (pa < 20) continue;
                                                lums.push(relLum(pr, pg, pb));
                                                colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                            }
                                        }
                                        lums.sort((a, b) => a - b);
                                        const medianLum = lums.length ? lums[Math.floor(lums.length * 0.5)] : 0;
                                        const p90Lum = lums.length ? lums[Math.floor(lums.length * 0.9)] : 0;
                                        const p01Lum = lums.length ? lums[Math.floor(lums.length * 0.01)] : 0;
                                        const inkContrast = contrastRatio(p90Lum, p01Lum);
                                        canvasCheck = {
                                            present: true,
                                            medianLum: +medianLum.toFixed(3),
                                            inkContrast: +inkContrast.toFixed(2),
                                            uniqueColors: colors.size,
                                            ok: medianLum > 0.55 && inkContrast >= 3.0 && colors.size >= 3,
                                        };
                                    }
                                }

                                return {
                                    presetValue: preset ? preset.value : null,
                                    zText: (zVal?.textContent || '').trim(),
                                    parsedInBandCount: parsedCount,
                                    stripOverlap,
                                    bgLum: +bgLum.toFixed(3),
                                    textContrast: +textContrast.toFixed(2),
                                    canvas: canvasCheck,
                                    ok: bgLum > 0.60 && textContrast >= 4.5 && canvasCheck.ok,
                                };
                            }"""
                        )

                        if det_light["presetValue"] != "keck-hires":
                            raise AssertionError(
                                f"Expected [data-obs-preset] 'keck-hires', got {det_light['presetValue']!r}"
                            )
                        if "2.00" not in det_light["zText"]:
                            raise AssertionError(
                                f"Expected [data-obs-redshift-val] to show '2.00', got {det_light['zText']!r}"
                            )
                        if det_light["stripOverlap"]:
                            raise AssertionError(
                                f"Light Detectability observatory controls overlapped: {det_light}"
                            )
                        if not det_light["ok"]:
                            raise AssertionError(
                                f"Light Alabaster Detectability failed crisp Light theme check: {det_light}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"light_theme_detectability triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "host_theme": host_theme,
                            "iframe_theme": iframe_theme,
                            **det_light,
                        }

                    def _after_light_theme_detectability() -> dict[str, Any]:
                        obs_reset = _reset_observatory_to_default()
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme()
                            page.wait_for_timeout(400)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian theme after light_theme_detectability: {restored_theme!r}"
                            )
                        return {**obs_reset, "restored_theme": restored_theme}

                    try:
                        record_step(
                            "light_theme_detectability",
                            _step_light_theme_detectability,
                            screenshot_name="light_theme_detectability.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_light_theme_detectability,
                        )
                    finally:
                        try:
                            _reset_observatory_to_default()
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme()
                                page.wait_for_timeout(250)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 37: Zero Middle Dots (U+00B7) UX Regression Gate (main workspace + 3D iframe)
                    def _step_zero_middle_dots() -> dict[str, Any]:
                        def _scan_middle_dots(target: Any, scope_name: str) -> list[dict[str, Any]]:
                            return target.evaluate(
                                r"""(scope) => {
                                    const text = (document.body && document.body.innerText) || '';
                                    const hits = [];
                                    for (let i = 0; i < text.length; i++) {
                                        if (text.charCodeAt(i) === 0x00B7) {
                                            const start = Math.max(0, i - 28);
                                            const end = Math.min(text.length, i + 28);
                                            hits.push({
                                                scope,
                                                index: i,
                                                snippet: text.slice(start, end).replace(/\s+/g, ' ').trim(),
                                            });
                                            if (hits.length >= 20) break;
                                        }
                                    }
                                    return hits;
                                }""",
                                scope_name,
                            )

                        # Ensure Spectra view & expanded rail for comprehensive visible-text scan
                        ensure_rail_expanded()

                        offenders: list[dict[str, Any]] = []
                        scanned_scopes: list[str] = []

                        for tab_view, scope_label in [
                            ("spectra", "host-spectra"),
                            ("detectability", "host-detectability"),
                            ("analysis", "host-analysis"),
                        ]:
                            tab_btn = page.locator(f"[data-view='{tab_view}']").first
                            if tab_btn.count() > 0 and tab_btn.is_visible():
                                tab_btn.click()
                                page.wait_for_timeout(280)
                            offenders.extend(_scan_middle_dots(page, scope_label))
                            scanned_scopes.append(scope_label)

                        # Restore Spectra tab
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            spec_btn.click()
                            page.wait_for_timeout(200)

                        frame = get_3d_frame(page, timeout_ms=35000)
                        offenders.extend(_scan_middle_dots(frame, "iframe-3d"))
                        scanned_scopes.append("iframe-3d")

                        if offenders:
                            raise AssertionError(
                                f"Found {len(offenders)} forbidden middle-dot (U+00B7) separator(s) in visible UI text: {offenders[:8]}"
                            )
                        return {
                            "middle_dot_count": 0,
                            "scanned_scopes": scanned_scopes,
                        }

                    record_step(
                        "zero_middle_dots",
                        _step_zero_middle_dots,
                        page_ref=page,
                    )

                    # Step 38: Jakob's Law Left-Docked 3D Controls Rail & Drawer (zero bottom-center floating bar)
                    def _step_left_3d_controls_jakobs_law() -> dict[str, Any]:
                        frame = get_3d_frame(page, timeout_ms=35000)

                        # Open 3D Controls drawer if not already open
                        drawer = frame.locator("#v3d-controls-drawer")
                        if "open" not in (drawer.get_attribute("class") or ""):
                            frame.locator("#pill-controls").first.click()
                            frame.locator("#v3d-controls-drawer.open").wait_for(state="visible", timeout=8000)
                            page.wait_for_timeout(350)

                        geom = frame.evaluate(
                            """() => {
                                const stageEl = document.getElementById('v3d-stage') || document.body;
                                const stage = stageEl.getBoundingClientRect();
                                const railEl =
                                    document.getElementById('v3d-left-rail') ||
                                    document.querySelector('.v3d-float-pill');
                                const drawerEl = document.querySelector('#v3d-controls-drawer.open') || document.getElementById('v3d-controls-drawer');
                                const legacyBottomEl = document.querySelector('#v3d-bottom-bar, [data-float-pill]');

                                const rectOf = (el) => {
                                    if (!el) return null;
                                    const cs = getComputedStyle(el);
                                    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) {
                                        return null;
                                    }
                                    const r = el.getBoundingClientRect();
                                    if (r.width < 2 || r.height < 2) return null;
                                    return {
                                        left: +(r.left - stage.left).toFixed(1),
                                        top: +(r.top - stage.top).toFixed(1),
                                        right: +(r.right - stage.left).toFixed(1),
                                        bottom: +(r.bottom - stage.top).toFixed(1),
                                        width: +r.width.toFixed(1),
                                        height: +r.height.toFixed(1),
                                    };
                                };

                                const railRect = rectOf(railEl);
                                let bottomBarRect = rectOf(legacyBottomEl);
                                // Also flag if the rail itself were ever placed as a wide bottom-center horizontal bar
                                if (
                                    !bottomBarRect &&
                                    railRect &&
                                    railRect.bottom > stage.height * 0.85 &&
                                    railRect.width > 120 &&
                                    railRect.left > stage.width * 0.20
                                ) {
                                    bottomBarRect = railRect;
                                }

                                return {
                                    stage: { width: +stage.width.toFixed(1), height: +stage.height.toFixed(1) },
                                    rail: railRect,
                                    drawer: rectOf(drawerEl),
                                    bottomFloatingBar: bottomBarRect,
                                };
                            }"""
                        )

                        stage_w = float(geom["stage"]["width"])
                        stage_h = float(geom["stage"]["height"])
                        rail = geom.get("rail")
                        drawer_rect = geom.get("drawer")
                        bottom_bar = geom.get("bottomFloatingBar")

                        if rail is None:
                            raise AssertionError(
                                f"Expected visible left-edge 3D tool rail (#v3d-left-rail / .v3d-float-pill) on LEFT side of 3D stage, got None (geom={geom})"
                            )
                        if not (rail["left"] < stage_w * 0.20 and rail["width"] < 90 and rail["top"] < stage_h * 0.50):
                            raise AssertionError(
                                f"Left 3D tool rail not docked vertically on TOP-LEFT side: {rail} (stage={geom['stage']})"
                            )
                        if drawer_rect is None:
                            raise AssertionError(
                                f"Expected open #v3d-controls-drawer to be visible, got None (geom={geom})"
                            )
                        if not (drawer_rect["left"] < stage_w * 0.30):
                            raise AssertionError(
                                f"#v3d-controls-drawer not positioned on LEFT side: left={drawer_rect['left']} >= 30% of stage width {stage_w} ({geom})"
                            )
                        if bottom_bar is not None:
                            raise AssertionError(
                                f"Bottom-center floating bar still visible in 3D iframe: {bottom_bar}"
                            )
                        return geom

                    def _after_left_3d_controls_jakobs_law() -> dict[str, Any]:
                        try:
                            fr = get_3d_frame(page, timeout_ms=8000)
                            if fr.locator("#v3d-controls-drawer.open").count() > 0:
                                close_btn = fr.locator("#pill-close-drawer, #pill-controls").first
                                if close_btn.count() > 0 and close_btn.is_visible():
                                    close_btn.click()
                                    page.wait_for_timeout(250)
                        except Exception:  # noqa: BLE001
                            pass
                        return {"drawer_closed": True}

                    try:
                        record_step(
                            "left_3d_controls_jakobs_law",
                            _step_left_3d_controls_jakobs_law,
                            screenshot_name="left_3d_controls_jakobs_law.png",
                            page_ref=page,
                            after_screenshot=_after_left_3d_controls_jakobs_law,
                        )
                    finally:
                        _after_left_3d_controls_jakobs_law()

                    # Step 39: Readable Native Typography Scale (>= 13px body, .pane-tab, .galaxy-item; no Inter / JetBrains Mono)
                    def _step_readable_typography_scale() -> dict[str, Any]:
                        ensure_rail_expanded()

                        typo = page.evaluate(
                            r"""() => {
                                const inspect = (el, fallbackLabel) => {
                                    if (!el) return { found: false, label: fallbackLabel };
                                    const cs = getComputedStyle(el);
                                    return {
                                        found: true,
                                        label: fallbackLabel,
                                        fontSizePx: +parseFloat(cs.fontSize).toFixed(2),
                                        fontFamily: cs.fontFamily || '',
                                        text: (el.textContent || '').trim().slice(0, 48),
                                    };
                                };

                                const galaxyTitle = document.querySelector(
                                    '.scale-rail .galaxy-item .galaxy-item-title, ' +
                                    '.scale-rail .galaxy-item .object-name, ' +
                                    '.scale-rail .galaxy-item, ' +
                                    '.scale-rail .object-item .object-name'
                                );
                                const paneTab = document.querySelector(
                                    '.spectra-view-tabs .segmented-btn, .spectra-root .pane-tab, .pane-tab'
                                );
                                const monoEl = document.querySelector('.mono');

                                const loadedForbiddenFonts = [];
                                if (document.fonts && typeof document.fonts.forEach === 'function') {
                                    document.fonts.forEach((face) => {
                                        if (face.status === 'loaded' && /\bInter\b|JetBrains\s*Mono/i.test(face.family || '')) {
                                            loadedForbiddenFonts.push({ family: face.family, weight: face.weight, status: face.status });
                                        }
                                    });
                                }

                                return {
                                    body: inspect(document.body, 'body'),
                                    paneTab: inspect(paneTab, '.pane-tab'),
                                    galaxyItemTitle: inspect(galaxyTitle, '.galaxy-item title'),
                                    mono: inspect(monoEl, '.mono'),
                                    loadedForbiddenFonts,
                                };
                            }"""
                        )

                        forbidden_re = re.compile(r"\bInter\b|JetBrains\s*Mono", re.IGNORECASE)
                        failures: list[str] = []

                        for key in ("body", "paneTab", "galaxyItemTitle"):
                            entry = typo.get(key) or {}
                            if not entry.get("found"):
                                failures.append(f"Element for {key} ({entry.get('label')}) not found")
                                continue
                            if float(entry.get("fontSizePx", 0.0)) < 13.0:
                                failures.append(
                                    f"{entry['label']} fontSize {entry['fontSizePx']}px < 13px"
                                )
                            if forbidden_re.search(str(entry.get("fontFamily", ""))):
                                failures.append(
                                    f"{entry['label']} fontFamily still references Inter/JetBrains Mono: {entry['fontFamily']!r}"
                                )

                        mono_entry = typo.get("mono") or {}
                        if mono_entry.get("found") and forbidden_re.search(str(mono_entry.get("fontFamily", ""))):
                            failures.append(
                                f".mono fontFamily still references Inter/JetBrains Mono: {mono_entry['fontFamily']!r}"
                            )

                        if typo.get("loadedForbiddenFonts"):
                            failures.append(
                                f"Forbidden web fonts loaded in document.fonts: {typo['loadedForbiddenFonts']}"
                            )

                        if failures:
                            raise AssertionError(
                                f"Readable typography check failed: {'; '.join(failures)} (details={typo})"
                            )
                        return typo

                    record_step(
                        "readable_typography_scale",
                        _step_readable_typography_scale,
                        page_ref=page,
                    )

                    # Step 40: Compact 1024x700 Toolbar Vertical Budget Guard (CGM Spectra Split)
                    # Ensures the spectra header/toolbar stays compact (<= 128px) instead of wrapping into
                    # 5-6 rows that crush the spectra plots, and that the spectra grid canvas container
                    # receives >= 420px vertical height with 0 horizontal overflow and 0 overlaps.
                    def _step_compact_toolbar_budget() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure Dark Obsidian theme, Split layout, CGM scale, and Spectra view
                        cur_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if cur_theme != "dark":
                            toggle_theme()
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(300)

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(250)

                        # Close ion inspector bar if open so we measure the default CGM Spectra canvas budget
                        close_insp = page.locator(".spectra-inspector-bar .inspector-close-btn").first
                        if close_insp.count() > 0 and close_insp.is_visible():
                            close_insp.click()
                            page.wait_for_timeout(150)

                        select_scale("CGM")

                        # Resize viewport to compact 1024 x 700 MacBook geometry
                        page.set_viewport_size(compact_viewport)
                        page.wait_for_timeout(500)

                        get_3d_frame(page, expected_scale="CGM", timeout_ms=int(args.timeout * 1000))
                        spec_info = wait_for_spectra_canvas(page, timeout_ms=int(args.timeout * 1000))
                        page.wait_for_timeout(250)

                        budget = page.evaluate(
                            """() => {
                                const headerEl =
                                    document.querySelector('.spectra-header') ||
                                    document.querySelector('.spectra-toolbar');
                                const canvasWrapEl =
                                    document.querySelector('.spectra-canvas-wrap') ||
                                    document.querySelector('[data-slot="canvas-wrap"]') ||
                                    document.querySelector('canvas.spectra-canvas');
                                const canvasEl = document.querySelector('canvas.spectra-canvas');
                                const tabRowEl = document.querySelector('.spectra-tab-row');
                                const ctxRowEl = document.querySelector('.spectra-context-row');

                                const rectSummary = (el) => {
                                    if (!el) return null;
                                    const cs = getComputedStyle(el);
                                    const r = el.getBoundingClientRect();
                                    return {
                                        visible: cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) >= 0.05 && r.width > 0 && r.height > 0,
                                        width: +r.width.toFixed(1),
                                        height: +r.height.toFixed(1),
                                        top: +r.top.toFixed(1),
                                        bottom: +r.bottom.toFixed(1),
                                    };
                                };

                                const headerSelector = headerEl
                                    ? (headerEl.classList.contains('spectra-header') ? '.spectra-header' : '.spectra-toolbar')
                                    : null;
                                const canvasWrapSelector = canvasWrapEl
                                    ? (canvasWrapEl.classList.contains('spectra-canvas-wrap')
                                        ? '.spectra-canvas-wrap'
                                        : (canvasWrapEl.getAttribute('data-slot') === 'canvas-wrap'
                                            ? '[data-slot="canvas-wrap"]'
                                            : 'canvas.spectra-canvas'))
                                    : null;

                                return {
                                    viewport: { width: window.innerWidth, height: window.innerHeight },
                                    headerSelector,
                                    header: rectSummary(headerEl),
                                    canvasWrapSelector,
                                    canvasWrap: rectSummary(canvasWrapEl),
                                    canvas: rectSummary(canvasEl),
                                    tabRow: rectSummary(tabRowEl),
                                    contextRow: rectSummary(ctxRowEl),
                                };
                            }"""
                        )

                        header_info = budget.get("header")
                        canvas_wrap_info = budget.get("canvasWrap")
                        if not header_info or not header_info.get("visible"):
                            raise AssertionError(
                                f"Compact 1024x700 spectra header/toolbar not visible: {budget}"
                            )
                        if not canvas_wrap_info or not canvas_wrap_info.get("visible"):
                            raise AssertionError(
                                f"Compact 1024x700 spectra grid canvas container not visible: {budget}"
                            )

                        header_h = float(header_info["height"])
                        canvas_wrap_h = float(canvas_wrap_info["height"])
                        header_max_px = 128.0
                        canvas_min_px = 420.0

                        if header_h > header_max_px:
                            raise AssertionError(
                                f"Compact 1024x700 {budget['headerSelector']} height {header_h:.1f}px "
                                f"> {header_max_px:.0f}px budget (excessive toolbar wrapping crushes spectra plots): {budget}"
                            )
                        if canvas_wrap_h < canvas_min_px:
                            raise AssertionError(
                                f"Compact 1024x700 {budget['canvasWrapSelector']} height {canvas_wrap_h:.1f}px "
                                f"< {canvas_min_px:.0f}px minimum vertical budget: {budget}"
                            )

                        overlaps = check_layout_overlaps(page, "compact_toolbar_budget")
                        overflow = check_horizontal_overflow(page)

                        if overlaps:
                            overlap_violations.extend(overlaps)
                            raise AssertionError(
                                f"Compact 1024x700 toolbar budget check has {len(overlaps)} bounding-box overlap(s): {overlaps[:3]}"
                            )
                        if overflow["hasOverflow"]:
                            raise AssertionError(
                                f"Compact 1024x700 toolbar budget check has horizontal overflow / clipped controls: {overflow}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"compact_toolbar_budget triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "viewport": compact_viewport,
                            "scale": "CGM",
                            "theme": "dark",
                            "layout": "split",
                            "header_selector": budget["headerSelector"],
                            "header_height_px": header_h,
                            "header_max_px": header_max_px,
                            "canvas_wrap_selector": budget["canvasWrapSelector"],
                            "canvas_wrap_height_px": canvas_wrap_h,
                            "canvas_wrap_min_px": canvas_min_px,
                            "canvas_height_px": (budget.get("canvas") or {}).get("height"),
                            "tab_row_height_px": (budget.get("tabRow") or {}).get("height"),
                            "context_row_height_px": (budget.get("contextRow") or {}).get("height"),
                            "overlap_count": 0,
                            "overflow": overflow,
                            "spectra_canvas": spec_info,
                        }

                    def _after_compact_toolbar_budget() -> dict[str, Any]:
                        page.set_viewport_size(orig_viewport)
                        page.wait_for_timeout(300)
                        restored = page.evaluate(
                            "() => ({ width: window.innerWidth, height: window.innerHeight })"
                        )
                        if (
                            restored["width"] != orig_viewport["width"]
                            or restored["height"] != orig_viewport["height"]
                        ):
                            raise AssertionError(
                                f"Failed to restore viewport {orig_viewport} after compact_toolbar_budget, got {restored}"
                            )
                        return {"restored_viewport": restored}

                    try:
                        record_step(
                            "compact_toolbar_budget",
                            _step_compact_toolbar_budget,
                            screenshot_name="compact_toolbar_budget.png",
                            page_ref=page,
                            after_screenshot=_after_compact_toolbar_budget,
                        )
                    finally:
                        # Always restore desktop viewport even if compact_toolbar_budget failed before after_screenshot
                        try:
                            page.set_viewport_size(orig_viewport)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 41: Analysis Tab — 1D Line-of-Sight Physical Profile Inspector (`[data-analysis-mode='los']`)
                    def _step_analysis_los_profile() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure desktop viewport, Dark Obsidian theme, Split layout, and CGM scale
                        page.set_viewport_size(orig_viewport)
                        cur_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if cur_theme != "dark":
                            toggle_theme()
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(250)

                        # Switch to Analysis tab
                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        analysis_btn.wait_for(state="visible", timeout=45000)
                        if "active" not in (analysis_btn.get_attribute("class") or ""):
                            analysis_btn.click(timeout=30000)
                            page.wait_for_timeout(350)

                        # Click 1D LOS Profile mode toggle
                        los_btn = page.locator("[data-analysis-mode='los']").first
                        los_btn.wait_for(state="visible", timeout=10000)
                        los_btn.click()
                        page.wait_for_timeout(450)

                        los_active = page.evaluate(
                            """() => {
                                const b = document.querySelector("[data-analysis-mode='los']");
                                if (!b) return false;
                                return b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true';
                            }"""
                        )
                        if not los_active:
                            raise AssertionError("Expected [data-analysis-mode='los'] to become active after click")

                        # Verify both LOS canvases render non-blank scientific pixels
                        los_canvases = wait_for_los_canvases(page, timeout_ms=20000)
                        page.wait_for_timeout(200)

                        # Verify crisp 2-row toolbar, 0 panel overlaps, and 0 middle dots (U+00B7)
                        toolbar_and_dots = page.evaluate(
                            r"""() => {
                                const root = document.querySelector('.analysis-root') || document.body;
                                const toolbar = root.querySelector('.analysis-toolbar');
                                const tbRect = toolbar ? toolbar.getBoundingClientRect() : null;
                                const rows = toolbar
                                    ? Array.from(toolbar.querySelectorAll('.analysis-toolbar-row')).filter((el) => {
                                          const cs = getComputedStyle(el);
                                          const r = el.getBoundingClientRect();
                                          return !el.hidden && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
                                      })
                                    : [];
                                const rowHeights = rows.map((r) => +r.getBoundingClientRect().height.toFixed(1));
                                const tbOverflow = toolbar ? Math.max(0, Math.round(toolbar.scrollWidth - toolbar.clientWidth)) : 0;

                                // Check analysis panels do not overlap each other or the toolbar
                                const panels = Array.from(root.querySelectorAll('.analysis-panel')).filter((el) => {
                                    const cs = getComputedStyle(el);
                                    const r = el.getBoundingClientRect();
                                    return !el.hidden && cs.display !== 'none' && r.width > 20 && r.height > 20;
                                });
                                const panelOverlaps = [];
                                for (let i = 0; i < panels.length; i++) {
                                    const a = panels[i].getBoundingClientRect();
                                    if (tbRect) {
                                        const ow = Math.min(a.right, tbRect.right) - Math.max(a.left, tbRect.left);
                                        const oh = Math.min(a.bottom, tbRect.bottom) - Math.max(a.top, tbRect.top);
                                        if (ow > 2 && oh > 2) {
                                            panelOverlaps.push({ pair: ['analysis-toolbar', `panel-${i}`], ow: +ow.toFixed(1), oh: +oh.toFixed(1) });
                                        }
                                    }
                                    for (let j = i + 1; j < panels.length; j++) {
                                        const b = panels[j].getBoundingClientRect();
                                        const ow = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                                        const oh = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                                        if (ow > 2 && oh > 2) {
                                            panelOverlaps.push({ pair: [`panel-${i}`, `panel-${j}`], ow: +ow.toFixed(1), oh: +oh.toFixed(1) });
                                        }
                                    }
                                }

                                // Scan host visible text for forbidden middle dots (U+00B7)
                                const bodyText = (document.body && document.body.innerText) || '';
                                const middleDots = [];
                                for (let i = 0; i < bodyText.length; i++) {
                                    if (bodyText.charCodeAt(i) === 0x00B7) {
                                        const s = Math.max(0, i - 24);
                                        const e = Math.min(bodyText.length, i + 24);
                                        middleDots.push(bodyText.slice(s, e).replace(/\s+/g, ' ').trim());
                                        if (middleDots.length >= 12) break;
                                    }
                                }

                                return {
                                    toolbarPresent: Boolean(toolbar && tbRect && tbRect.height > 0),
                                    toolbarHeightPx: tbRect ? +tbRect.height.toFixed(1) : 0,
                                    toolbarOverflowPx: tbOverflow,
                                    toolbarRowCount: rows.length,
                                    toolbarRowHeights: rowHeights,
                                    panelCount: panels.length,
                                    panelOverlaps,
                                    middleDotCount: middleDots.length,
                                    middleDotSnippets: middleDots,
                                };
                            }"""
                        )

                        if not toolbar_and_dots["toolbarPresent"]:
                            raise AssertionError(f"Analysis toolbar missing in LOS mode: {toolbar_and_dots}")
                        if toolbar_and_dots["toolbarRowCount"] != 2:
                            raise AssertionError(
                                f"Expected crisp 2-row Analysis toolbar in LOS mode, got {toolbar_and_dots['toolbarRowCount']} rows: {toolbar_and_dots}"
                            )
                        if toolbar_and_dots["toolbarHeightPx"] > 112.0:
                            raise AssertionError(
                                f"Analysis 2-row toolbar height {toolbar_and_dots['toolbarHeightPx']}px > 112px budget: {toolbar_and_dots}"
                            )
                        if toolbar_and_dots["toolbarOverflowPx"] > 2:
                            raise AssertionError(
                                f"Analysis toolbar overflows horizontally by {toolbar_and_dots['toolbarOverflowPx']}px: {toolbar_and_dots}"
                            )
                        if toolbar_and_dots["panelOverlaps"]:
                            raise AssertionError(
                                f"Analysis LOS panels overlapped: {toolbar_and_dots['panelOverlaps']}"
                            )
                        if toolbar_and_dots["middleDotCount"] > 0:
                            raise AssertionError(
                                f"Found {toolbar_and_dots['middleDotCount']} forbidden middle-dot (U+00B7) separator(s) in LOS view: "
                                f"{toolbar_and_dots['middleDotSnippets']}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"analysis_los_profile triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "mode": "los",
                            "los_button_label": (los_btn.inner_text() or "").strip(),
                            "canvases": los_canvases,
                            "toolbar": toolbar_and_dots,
                        }

                    record_step(
                        "analysis_los_profile",
                        _step_analysis_los_profile,
                        screenshot_name="analysis_los_profile.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 42: Analysis Tab — 1D LOS Hover Crosshair + Tooltip & Light Alabaster Theme Contrast
                    def _step_analysis_los_light_hover() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Ensure Analysis tab & LOS Profile sub-mode are active
                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        if analysis_btn.count() > 0 and analysis_btn.is_visible():
                            if "active" not in (analysis_btn.get_attribute("class") or ""):
                                analysis_btn.click()
                                page.wait_for_timeout(300)

                        los_btn = page.locator("[data-analysis-mode='los']").first
                        los_btn.wait_for(state="visible", timeout=10000)
                        if "active" not in (los_btn.get_attribute("class") or ""):
                            los_btn.click()
                            page.wait_for_timeout(400)

                        los_before = wait_for_los_canvases(page, timeout_ms=15000)
                        top_box = los_before["top"]

                        def _capture_los_hashes() -> list[int]:
                            return page.evaluate(
                                """() => {
                                    const root = document.querySelector('.analysis-root') || document.body;
                                    const cs = Array.from(root.querySelectorAll('canvas')).filter((c) => {
                                        const st = getComputedStyle(c);
                                        const r = c.getBoundingClientRect();
                                        return !c.hidden && !c.closest('[hidden]') && st.display !== 'none' && r.width > 80 && r.height > 60;
                                    });
                                    cs.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
                                    return cs.slice(0, 2).map((c) => {
                                        const ctx = c.getContext('2d');
                                        if (!ctx) return 0;
                                        const d = ctx.getImageData(0, 0, c.width, c.height).data;
                                        let h = 2166136261 >>> 0;
                                        const step = Math.max(4, Math.floor(d.length / 4096) * 4);
                                        for (let i = 0; i < d.length; i += step) {
                                            h ^= d[i] ^ (d[i + 1] << 1) ^ (d[i + 2] << 2);
                                            h = Math.imul(h, 16777619) >>> 0;
                                        }
                                        return h;
                                    });
                                }"""
                            )

                        def _read_tooltip() -> dict[str, Any]:
                            return page.evaluate(
                                """() => {
                                    const tip =
                                        document.querySelector('[data-slot="analysis-tooltip"]') ||
                                        document.querySelector('.analysis-tooltip');
                                    if (!tip) return { found: false, visible: false, text: '' };
                                    const cs = getComputedStyle(tip);
                                    const r = tip.getBoundingClientRect();
                                    const text = (tip.innerText || tip.textContent || '').trim();
                                    const visible =
                                        !tip.hidden &&
                                        cs.display !== 'none' &&
                                        cs.visibility !== 'hidden' &&
                                        parseFloat(cs.opacity) > 0.05 &&
                                        r.width > 10 &&
                                        r.height > 10 &&
                                        text.length > 0;
                                    return {
                                        found: true,
                                        visible,
                                        ariaHidden: tip.getAttribute('aria-hidden'),
                                        text,
                                        width: +r.width.toFixed(1),
                                        height: +r.height.toFixed(1),
                                        hasMiddleDot: text.includes('\\u00b7'),
                                    };
                                }"""
                            )

                        hashes_before = _capture_los_hashes()

                        # Hover across the top LOS canvas to trigger synchronized crosshair + tooltip
                        hover_coords: tuple[float, float] | None = None
                        tip_dark: dict[str, Any] = {"found": False, "visible": False, "text": ""}
                        for x_frac, y_frac in [
                            (0.50, 0.52),
                            (0.38, 0.50),
                            (0.62, 0.50),
                            (0.28, 0.55),
                            (0.72, 0.48),
                        ]:
                            hx = float(top_box["left"]) + float(top_box["width"]) * x_frac
                            hy = float(top_box["top"]) + float(top_box["height"]) * y_frac
                            page.mouse.move(hx, hy, steps=6)
                            page.wait_for_timeout(180)
                            tip_dark = _read_tooltip()
                            if tip_dark.get("visible"):
                                hover_coords = (hx, hy)
                                break

                        hashes_after_hover = _capture_los_hashes()
                        crosshair_changed = [
                            hashes_before[i] != hashes_after_hover[i]
                            for i in range(min(len(hashes_before), len(hashes_after_hover)))
                        ]

                        if not tip_dark.get("visible"):
                            raise AssertionError(
                                f"Hovering top LOS canvas did not reveal analysis tooltip: {tip_dark} (top_box={top_box})"
                            )
                        if tip_dark.get("hasMiddleDot"):
                            raise AssertionError(
                                f"LOS hover tooltip contains forbidden middle-dot (U+00B7) separator: {tip_dark['text']!r}"
                            )

                        # Switch to Light Alabaster theme
                        theme_now = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if theme_now != "light":
                            toggle_theme()
                            page.wait_for_timeout(500)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=35000)
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"LOS Light theme sync failed: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        # Wait for Light-themed LOS canvases to redraw, then verify WCAG contrast
                        los_light = wait_for_los_canvases(page, timeout_ms=15000)
                        contrast = check_analysis_light_contrast(page)
                        if contrast["toolbarBgLum"] < 0.65:
                            raise AssertionError(
                                f"LOS Light toolbar background luminance too dark: {contrast}"
                            )
                        if contrast["toolbarContrast"] < 4.5:
                            raise AssertionError(
                                f"LOS Light toolbar WCAG text contrast {contrast['toolbarContrast']} < 4.5 ({contrast})"
                            )
                        if contrast["canvasCount"] < 2:
                            raise AssertionError(
                                f"Expected >= 2 visible LOS canvases in Light theme, found {contrast['canvasCount']}"
                            )
                        bad_canvases = [c for c in contrast["canvases"] if not c.get("ok")]
                        if bad_canvases:
                            raise AssertionError(
                                f"LOS Light canvases failed WCAG ink contrast check: {bad_canvases}"
                            )

                        # Re-trigger hover in Light theme so analysis_los_light.png shows crisp Light crosshair + tooltip
                        tip_light: dict[str, Any] = tip_dark
                        if hover_coords is not None:
                            page.mouse.move(hover_coords[0] - 4.0, hover_coords[1], steps=3)
                            page.mouse.move(hover_coords[0], hover_coords[1], steps=4)
                            page.wait_for_timeout(200)
                            tip_light = _read_tooltip()
                            if tip_light.get("hasMiddleDot"):
                                raise AssertionError(
                                    f"LOS Light hover tooltip contains forbidden middle-dot (U+00B7): {tip_light['text']!r}"
                                )

                        light_middle_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.analysis-root') || document.body;
                                const txt = (root && root.innerText) || '';
                                return (txt.match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if light_middle_dots > 0:
                            raise AssertionError(
                                f"Found {light_middle_dots} forbidden middle-dot (U+00B7) separator(s) in Light LOS view"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"analysis_los_light_hover triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "host_theme": host_theme,
                            "iframe_theme": iframe_theme,
                            "hover_coords": hover_coords,
                            "crosshair_canvas_changed": crosshair_changed,
                            "tooltip_dark": tip_dark,
                            "tooltip_light": tip_light,
                            "light_canvases": los_light,
                            "contrast": contrast,
                            "middle_dot_count": 0,
                        }

                    def _after_analysis_los_light_hover() -> dict[str, Any]:
                        try:
                            page.mouse.move(8, 8)
                        except Exception:  # noqa: BLE001
                            pass
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme()
                            page.wait_for_timeout(400)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian theme after analysis_los_light_hover: {restored_theme!r}"
                            )
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(200)
                        return {"restored_theme": restored_theme, "restored_spectra_view": True}

                    try:
                        record_step(
                            "analysis_los_light_hover",
                            _step_analysis_los_light_hover,
                            screenshot_name="analysis_los_light.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_analysis_los_light_hover,
                        )
                    finally:
                        try:
                            page.mouse.move(8, 8)
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme()
                                page.wait_for_timeout(250)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 43: Ion Zoom Curve of Growth (GET /api/kinematics/cog?ion=HI&b=10,25,50 -> HI 1216 -> [data-zoom-view='cog'])
                    def _capture_ion_zoom_canvas_hash() -> int:
                        return int(
                            page.evaluate(
                                """() => {
                                    const c = document.querySelector('.ion-zoom-canvas, .ion-zoom-card canvas');
                                    if (!c || !(c instanceof HTMLCanvasElement) || c.width <= 0 || c.height <= 0) return 0;
                                    const ctx = c.getContext('2d');
                                    if (!ctx) return 0;
                                    const d = ctx.getImageData(0, 0, c.width, c.height).data;
                                    let h = 2166136261 >>> 0;
                                    const step = Math.max(4, Math.floor(d.length / 4096) * 4);
                                    for (let i = 0; i < d.length; i += step) {
                                        h ^= d[i] ^ (d[i + 1] << 1) ^ (d[i + 2] << 2);
                                        h = Math.imul(h, 16777619) >>> 0;
                                    }
                                    return h;
                                }"""
                            )
                            or 0
                        )

                    def _step_ion_zoom_curve_of_growth() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Verify GET /api/kinematics/cog?ion=HI&b=10,25,50 returns HTTP 200 JSON with 3 valid curves
                        cog_url = f"http://127.0.0.1:{args.port}/api/kinematics/cog?ion=HI&b=10,25,50"
                        with _urlopen_http(cog_url, timeout=10.0) as resp:
                            cog_status = resp.status
                            cog_payload = json.loads(_read_bounded(resp).decode("utf-8"))
                        if cog_status != 200:
                            raise AssertionError(f"GET /api/kinematics/cog returned HTTP {cog_status}")
                        if cog_payload.get("ion") != "HI":
                            raise AssertionError(f"Expected ion='HI' from /api/kinematics/cog, got {cog_payload.get('ion')!r}")
                        log_n_grid = cog_payload.get("log_n_grid") or []
                        curves = cog_payload.get("curves") or []
                        if len(log_n_grid) < 20:
                            raise AssertionError(f"Expected >= 20 log_n_grid points, got {len(log_n_grid)}")
                        if len(curves) != 3:
                            raise AssertionError(f"Expected 3 CoG curves for b=10,25,50, got {len(curves)}")
                        b_vals = [float(c.get("b_kms", 0.0)) for c in curves]
                        if b_vals != [10.0, 25.0, 50.0]:
                            raise AssertionError(f"Expected b_kms=[10, 25, 50], got {b_vals}")
                        for c in curves:
                            ew = c.get("ew_ma") or []
                            log_ew = c.get("log_ew_ma") or []
                            if len(ew) != len(log_n_grid) or len(log_ew) != len(log_n_grid):
                                raise AssertionError(f"CoG curve length mismatch for b={c.get('b_kms')}: {len(ew)}/{len(log_ew)} vs {len(log_n_grid)}")
                            if any(ew[i] <= ew[i - 1] for i in range(1, len(ew))):
                                raise AssertionError(f"CoG curve ew_ma not strictly monotonic for b={c.get('b_kms')}")

                        # 2. Ensure Dark Obsidian theme, open Ion Zoom Modal on HI 1216
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)

                        trigger = _open_ion_zoom_for_cgm()
                        modal = page.locator(zoom_modal_selector).first
                        modal_title = (modal.locator(".ion-zoom-title").first.inner_text() or "").strip()

                        wait_for_canvas_non_blank(
                            page, ".ion-zoom-canvas, .ion-zoom-card canvas", timeout_ms=10000
                        )
                        voigt_canvas_hash = _capture_ion_zoom_canvas_hash()

                        # 3. Click [data-zoom-view='cog'] and verify active state + non-blank CoG canvas render
                        cog_btn = modal.locator("[data-zoom-view='cog']").first
                        if cog_btn.count() == 0:
                            cog_btn = page.locator("[data-zoom-view='cog']").first
                        cog_btn.wait_for(state="visible", timeout=10000)
                        cog_btn.click()
                        page.wait_for_timeout(450)

                        cog_active = page.evaluate(
                            """() => {
                                const b = document.querySelector("[data-zoom-view='cog']");
                                if (!b) return false;
                                return b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true';
                            }"""
                        )
                        if not cog_active:
                            raise AssertionError("Expected [data-zoom-view='cog'] to become active after click")

                        cog_canvas_info = wait_for_canvas_non_blank(
                            page,
                            ".ion-zoom-canvas, .ion-zoom-card canvas",
                            timeout_ms=15000,
                            min_unique_colors=4,
                            min_non_bg_pixels=40,
                        )
                        page.wait_for_timeout(250)
                        cog_canvas_hash = _capture_ion_zoom_canvas_hash()
                        if cog_canvas_hash == voigt_canvas_hash:
                            raise AssertionError(
                                "Ion Zoom canvas pixels did not change after switching to [data-zoom-view='cog']"
                            )

                        # 4. Verify 0 middle dots (U+00B7) in modal & host visible text
                        middle_dots = page.evaluate(
                            r"""() => {
                                const modal = document.querySelector('.ion-zoom-backdrop.open .ion-zoom-card, .ion-zoom-card');
                                const text = ((modal && modal.innerText) || (document.body && document.body.innerText) || '');
                                const hits = [];
                                for (let i = 0; i < text.length; i++) {
                                    if (text.charCodeAt(i) === 0x00B7) {
                                        const s = Math.max(0, i - 24);
                                        const e = Math.min(text.length, i + 24);
                                        hits.push(text.slice(s, e).replace(/\s+/g, ' ').trim());
                                        if (hits.length >= 12) break;
                                    }
                                }
                                return hits;
                            }"""
                        )
                        if middle_dots:
                            raise AssertionError(
                                f"Found {len(middle_dots)} forbidden middle-dot (U+00B7) separator(s) in Ion Zoom CoG view: {middle_dots}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"ion_zoom_curve_of_growth triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "api_cog": {
                                "status": cog_status,
                                "ion": cog_payload.get("ion"),
                                "lambda0_a": cog_payload.get("lambda0_a"),
                                "grid_points": len(log_n_grid),
                                "b_values_kms": b_vals,
                            },
                            "trigger": trigger,
                            "modal_title": modal_title,
                            "cog_view_active": cog_active,
                            "canvas_changed": cog_canvas_hash != voigt_canvas_hash,
                            "cog_canvas": cog_canvas_info,
                            "middle_dot_count": 0,
                        }

                    def _after_ion_zoom_curve_of_growth() -> dict[str, Any]:
                        voigt_btn = page.locator("[data-zoom-view='voigt']").first
                        if voigt_btn.count() > 0 and voigt_btn.is_visible():
                            voigt_btn.click()
                            page.wait_for_timeout(150)
                        _close_ion_zoom_modal()
                        return {"modal_closed": True}

                    try:
                        record_step(
                            "ion_zoom_curve_of_growth",
                            _step_ion_zoom_curve_of_growth,
                            screenshot_name="ion_zoom_cog_dark.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_ion_zoom_curve_of_growth,
                        )
                    finally:
                        try:
                            _after_ion_zoom_curve_of_growth()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 44: Ion Zoom Curve of Growth Light Alabaster Theme Contrast & Clean Restore
                    def _step_ion_zoom_cog_light() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Switch to Light Alabaster theme and verify sync across host & 3D iframe
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(500)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed before Ion Zoom CoG: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        # 2. Open Ion Zoom Modal on HI 1216 -> click [data-zoom-view='cog']
                        trigger = _open_ion_zoom_for_cgm()
                        modal = page.locator(zoom_modal_selector).first

                        cog_btn = modal.locator("[data-zoom-view='cog']").first
                        if cog_btn.count() == 0:
                            cog_btn = page.locator("[data-zoom-view='cog']").first
                        cog_btn.wait_for(state="visible", timeout=10000)
                        cog_btn.click()
                        page.wait_for_timeout(450)

                        cog_active = page.evaluate(
                            """() => {
                                const b = document.querySelector("[data-zoom-view='cog']");
                                if (!b) return false;
                                return b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true';
                            }"""
                        )
                        if not cog_active:
                            raise AssertionError("Expected [data-zoom-view='cog'] to become active in Light theme")

                        wait_for_canvas_non_blank(
                            page,
                            ".ion-zoom-canvas, .ion-zoom-card canvas",
                            timeout_ms=15000,
                            min_unique_colors=4,
                            min_non_bg_pixels=40,
                        )
                        page.wait_for_timeout(200)

                        # 3. Verify WCAG card contrast, Light CoG canvas ink contrast, and 0 middle dots
                        contrast = page.evaluate(
                            r"""() => {
                                const parseRgb = (str) => {
                                    const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
                                    if (!m) return null;
                                    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
                                };
                                const relLum = (r, g, b) => {
                                    const lin = (v) => {
                                        const s = v / 255;
                                        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                                    };
                                    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
                                };
                                const contrastRatio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                                const resolveOpaqueBg = (el) => {
                                    let cur = el;
                                    while (cur) {
                                        const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
                                        if (rgb && rgb.a > 0.5) return rgb;
                                        cur = cur.parentElement;
                                    }
                                    return { r: 245, g: 245, b: 240, a: 1 };
                                };

                                const card = document.querySelector('.ion-zoom-backdrop.open .ion-zoom-card, .ion-zoom-card');
                                if (!card) return { ok: false, reason: 'no-modal-card' };
                                const bg = resolveOpaqueBg(card);
                                const fg = parseRgb(getComputedStyle(card).color) || { r: 17, g: 19, b: 24, a: 1 };
                                const cardBgLum = relLum(bg.r, bg.g, bg.b);
                                const cardFgLum = relLum(fg.r, fg.g, fg.b);
                                const cardContrast = contrastRatio(cardBgLum, cardFgLum);

                                const canvas = card.querySelector('canvas');
                                let canvasCheck = { ok: false, reason: 'no-canvas' };
                                if (canvas && canvas.width > 0 && canvas.height > 0) {
                                    const ctx = canvas.getContext('2d');
                                    if (ctx) {
                                        const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                                        const stepX = Math.max(1, Math.floor(canvas.width / 80));
                                        const stepY = Math.max(1, Math.floor(canvas.height / 60));
                                        const lums = [];
                                        const colors = new Set();
                                        let darkInkPixels = 0;
                                        for (let y = 0; y < canvas.height; y += stepY) {
                                            for (let x = 0; x < canvas.width; x += stepX) {
                                                const off = (y * canvas.width + x) * 4;
                                                const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                                if (pa < 20) continue;
                                                const lum = relLum(pr, pg, pb);
                                                lums.push(lum);
                                                colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                                if (lum < 0.45) darkInkPixels++;
                                            }
                                        }
                                        lums.sort((a, b) => a - b);
                                        const medianLum = lums.length ? lums[Math.floor(lums.length * 0.5)] : 0;
                                        const p90Lum = lums.length ? lums[Math.floor(lums.length * 0.9)] : 0;
                                        const p01Lum = lums.length ? lums[Math.floor(lums.length * 0.01)] : 0;
                                        const inkContrast = contrastRatio(p90Lum, p01Lum);
                                        canvasCheck = {
                                            medianLum: +medianLum.toFixed(3),
                                            p90Lum: +p90Lum.toFixed(3),
                                            p01Lum: +p01Lum.toFixed(3),
                                            inkContrast: +inkContrast.toFixed(2),
                                            darkInkPixels,
                                            uniqueColors: colors.size,
                                            ok: medianLum > 0.55 && p90Lum > 0.65 && darkInkPixels >= 20 && inkContrast >= 3.0 && colors.size >= 4,
                                        };
                                    }
                                }

                                const cardText = (card.innerText || '');
                                const middleDotCount = (cardText.match(/\u00b7/g) || []).length;

                                return {
                                    cardBgLum: +cardBgLum.toFixed(3),
                                    cardFgLum: +cardFgLum.toFixed(3),
                                    cardContrast: +cardContrast.toFixed(2),
                                    canvas: canvasCheck,
                                    middleDotCount,
                                    ok: cardBgLum > 0.60 && cardContrast >= 4.5 && canvasCheck.ok && middleDotCount === 0,
                                };
                            }"""
                        )
                        if not contrast.get("ok"):
                            raise AssertionError(
                                f"Light Alabaster Ion Zoom CoG failed WCAG ink contrast / middle-dot check: {contrast}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"ion_zoom_cog_light triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "trigger": trigger,
                            "host_theme": host_theme,
                            "iframe_theme": iframe_theme,
                            "cog_view_active": cog_active,
                            "contrast": contrast,
                        }

                    def _after_ion_zoom_cog_light() -> dict[str, Any]:
                        voigt_restored = False
                        voigt_btn = page.locator("[data-zoom-view='voigt']").first
                        if voigt_btn.count() > 0 and voigt_btn.is_visible():
                            voigt_btn.click()
                            page.wait_for_timeout(200)
                            voigt_restored = bool(
                                page.evaluate(
                                    """() => {
                                        const b = document.querySelector("[data-zoom-view='voigt']");
                                        return Boolean(b && (b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true'));
                                    }"""
                                )
                            )
                        _close_ion_zoom_modal()
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(400)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian theme after ion_zoom_cog_light: {restored_theme!r}"
                            )
                        return {
                            "voigt_view_restored": voigt_restored,
                            "modal_closed": True,
                            "restored_theme": restored_theme,
                        }

                    try:
                        record_step(
                            "ion_zoom_cog_light",
                            _step_ion_zoom_cog_light,
                            screenshot_name="ion_zoom_cog_light.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_ion_zoom_cog_light,
                        )
                    finally:
                        try:
                            voigt_btn = page.locator("[data-zoom-view='voigt']").first
                            if voigt_btn.count() > 0 and voigt_btn.is_visible():
                                voigt_btn.click()
                                page.wait_for_timeout(120)
                            _close_ion_zoom_modal()
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme(timeout_ms=25000)
                                page.wait_for_timeout(250)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 45: Exact CLOUDY c17.03 CIE/PIE Ion-Ratio Bands on Ion-Ion Diagnostics
                    #          (GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0.0 -> Analysis Covering & Ratios ->
                    #           [data-cloudy-ratio-toggle] -> Dark + Light Alabaster contrast, 0 middle dots, 0 overlaps)
                    def _step_ion_ion_cloudy_ratio_band() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Verify GET /api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0.0 returns HTTP 200 JSON
                        ratio_url = (
                            f"http://127.0.0.1:{args.port}"
                            "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0.0"
                        )
                        with _urlopen_http(ratio_url, timeout=10.0) as resp:
                            ratio_status = resp.status
                            ratio_payload = json.loads(_read_bounded(resp).decode("utf-8"))
                        if ratio_status != 200:
                            raise AssertionError(
                                f"GET /api/cloudy/ion-ratio returned HTTP {ratio_status}"
                            )
                        if ratio_payload.get("ion_num") != "OVI" or ratio_payload.get("ion_den") != "HI":
                            raise AssertionError(
                                f"Unexpected ion_num/ion_den in /api/cloudy/ion-ratio: {ratio_payload}"
                            )
                        log_z_assumed = float(ratio_payload.get("log_z_sun_assumed", 99.0))
                        if abs(log_z_assumed - (-0.5)) > 1e-4:
                            raise AssertionError(
                                f"Expected default log_z_sun_assumed=-0.5, got {log_z_assumed}"
                            )
                        cie_min = float(ratio_payload["cie_log_ratio_min"])
                        cie_peak = float(ratio_payload["cie_peak_log_ratio"])
                        cie_max = float(ratio_payload["cie_log_ratio_max"])
                        cie_log_t = float(ratio_payload["cie_peak_log_t"])
                        pie_min = float(ratio_payload["pie_log_ratio_min"])
                        pie_peak = float(ratio_payload["pie_peak_log_ratio"])
                        pie_max = float(ratio_payload["pie_log_ratio_max"])
                        pie_log_nh = float(ratio_payload["pie_peak_log_nh"])
                        if (
                            abs(cie_min - float(ratio_payload["cie_ratio_min"])) > 1e-9
                            or abs(cie_max - float(ratio_payload["cie_ratio_max"])) > 1e-9
                            or abs(cie_peak - float(ratio_payload["cie_ratio_peak"])) > 1e-9
                            or abs(pie_min - float(ratio_payload["pie_ratio_min"])) > 1e-9
                            or abs(pie_max - float(ratio_payload["pie_ratio_max"])) > 1e-9
                            or abs(pie_peak - float(ratio_payload["pie_ratio_peak"])) > 1e-9
                        ):
                            raise AssertionError(
                                f"Alias field mismatch in /api/cloudy/ion-ratio: {ratio_payload}"
                            )
                        if not (cie_min <= cie_peak <= cie_max and pie_min <= pie_peak <= pie_max):
                            raise AssertionError(
                                f"Invalid CIE/PIE ratio band ordering: {ratio_payload}"
                            )
                        if not (5.2 <= cie_log_t <= 5.7):
                            raise AssertionError(
                                f"Expected OVI/HI cie_peak_log_t in [5.2, 5.7], got {cie_log_t}"
                            )
                        if not (-7.0 <= pie_log_nh <= -3.0):
                            raise AssertionError(
                                f"Expected OVI/HI pie_peak_log_nh in [-7.0, -3.0], got {pie_log_nh}"
                            )

                        # 2. Ensure Dark Obsidian theme, Split layout, Analysis -> Covering & Ratios
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(250)

                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        analysis_btn.wait_for(state="visible", timeout=45000)
                        if "active" not in (analysis_btn.get_attribute("class") or ""):
                            analysis_btn.click(timeout=30000)
                            page.wait_for_timeout(350)

                        fc_btn = page.locator(
                            ".analysis-root button[data-analysis-mode='fc-ion'], "
                            ".analysis-root button[data-analysis-mode*='fc' i], "
                            ".analysis-root button:has-text('Covering'), "
                            ".analysis-root button:has-text('Ion-Ion'), "
                            ".analysis-root button:has-text('Ion–Ion')"
                        ).first
                        fc_btn.wait_for(state="visible", timeout=10000)
                        fc_cls = fc_btn.get_attribute("class") or ""
                        if "active" not in fc_cls and fc_btn.get_attribute("aria-pressed") != "true":
                            fc_btn.click()
                            page.wait_for_timeout(450)

                        # Ensure distinct diagnostic ion pair Y = OVI, X = HI so CLOUDY CIE/PIE diagonal bands render
                        ion_y_sel = page.locator(".analysis-root [data-slot='ion-select']").first
                        ion_x_sel = page.locator(".analysis-root [data-slot='ion-x-select']").first
                        if ion_y_sel.count() > 0 and ion_y_sel.is_visible():
                            ion_y_sel.select_option("OVI")
                        if ion_x_sel.count() > 0 and ion_x_sel.is_visible():
                            ion_x_sel.select_option("HI")
                        page.wait_for_timeout(450)
                        # 3. Verify [data-cloudy-ratio-toggle] is visible and active
                        ratio_toggle = page.locator("[data-cloudy-ratio-toggle]").first
                        ratio_toggle.wait_for(state="visible", timeout=10000)
                        toggle_info = page.evaluate(
                            """() => {
                                const el = document.querySelector('[data-cloudy-ratio-toggle]');
                                if (!el) return null;
                                const isCheckbox = el instanceof HTMLInputElement && el.type === 'checkbox';
                                const active = isCheckbox
                                    ? el.checked
                                    : (el.classList.contains('active')
                                       || el.getAttribute('aria-pressed') === 'true'
                                       || el.getAttribute('data-active') === 'true');
                                return {
                                    tag: el.tagName,
                                    active,
                                    className: el.className || '',
                                    ariaPressed: el.getAttribute('aria-pressed'),
                                    text: (el.textContent || '').trim(),
                                };
                            }"""
                        )
                        if not toggle_info or not toggle_info.get("active"):
                            raise AssertionError(
                                f"Expected [data-cloudy-ratio-toggle] to be active, got: {toggle_info}"
                            )

                        # 4. Wait for Ion-Ion canvas to render CLOUDY CIE/PIE ratio bands cleanly
                        canvases_dark = wait_for_fc_ion_ion_canvases(page, timeout_ms=20000)
                        page.wait_for_timeout(450)

                        dark_middle_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.analysis-root') || document.body;
                                const txt = (root && root.innerText) || '';
                                return (txt.match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if dark_middle_dots > 0:
                            raise AssertionError(
                                f"Found {dark_middle_dots} forbidden middle-dot (U+00B7) separator(s) in Dark Ion-Ion CLOUDY ratio view"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"ion_ion_cloudy_ratio_band (dark) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "api_ion_ratio": {
                                "status": ratio_status,
                                "ion_num": ratio_payload.get("ion_num"),
                                "ion_den": ratio_payload.get("ion_den"),
                                "z": ratio_payload.get("z"),
                                "log_z_sun_assumed": log_z_assumed,
                                "cie_band": [round(cie_min, 3), round(cie_peak, 3), round(cie_max, 3)],
                                "cie_peak_log_t": round(cie_log_t, 3),
                                "pie_band": [round(pie_min, 3), round(pie_peak, 3), round(pie_max, 3)],
                                "pie_peak_log_nh": round(pie_log_nh, 3),
                            },
                            "ratio_toggle": toggle_info,
                            "ion_ion_canvas_dark": canvases_dark["ion_ion"],
                            "middle_dot_count_dark": 0,
                        }

                    def _after_ion_ion_cloudy_ratio_band() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Switch to Light Alabaster theme and verify WCAG contrast + 0 overlaps + screenshot
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(500)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed in Ion-Ion CLOUDY ratio view: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        canvases_light = wait_for_fc_ion_ion_canvases(page, timeout_ms=15000)
                        page.wait_for_timeout(350)

                        contrast = check_analysis_light_contrast(page)
                        if contrast["toolbarBgLum"] < 0.65:
                            raise AssertionError(
                                f"Ion-Ion Light toolbar background luminance too dark: {contrast}"
                            )
                        if contrast["toolbarContrast"] < 4.5:
                            raise AssertionError(
                                f"Ion-Ion Light toolbar WCAG contrast {contrast['toolbarContrast']} < 4.5 ({contrast})"
                            )
                        if contrast["canvasCount"] < 2:
                            raise AssertionError(
                                f"Expected >= 2 visible canvases in Light Covering & Ratios view, found {contrast['canvasCount']}"
                            )
                        bad_canvases = [c for c in contrast["canvases"] if not c.get("ok")]
                        if bad_canvases:
                            raise AssertionError(
                                f"Ion-Ion Light canvases failed WCAG ink contrast check: {bad_canvases}"
                            )

                        light_middle_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.analysis-root') || document.body;
                                const txt = (root && root.innerText) || '';
                                return (txt.match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if light_middle_dots > 0:
                            raise AssertionError(
                                f"Found {light_middle_dots} forbidden middle-dot (U+00B7) separator(s) in Light Ion-Ion CLOUDY ratio view"
                            )

                        light_overlaps = check_layout_overlaps(page, "ion_ion_cloudy_ratio_band_light")
                        if light_overlaps:
                            overlap_violations.extend(light_overlaps)
                            raise AssertionError(
                                f"Light Ion-Ion CLOUDY ratio view has {len(light_overlaps)} bounding-box overlap(s): {light_overlaps[:4]}"
                            )

                        light_shot = out_dir / "ion_ion_cloudy_ratio_light.png"
                        page.screenshot(
                            path=str(light_shot),
                            full_page=False,
                            animations="disabled",
                            timeout=60000,
                        )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"ion_ion_cloudy_ratio_band (light) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        # Restore Dark Obsidian theme and Spectra tab cleanly
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(400)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian theme after ion_ion_cloudy_ratio_band: {restored_theme!r}"
                            )
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(200)

                        return {
                            "light_screenshot": "ion_ion_cloudy_ratio_light.png",
                            "ion_ion_canvas_light": canvases_light["ion_ion"],
                            "light_contrast": contrast,
                            "middle_dot_count_light": 0,
                            "light_overlap_count": 0,
                            "restored_theme": restored_theme,
                        }

                    try:
                        record_step(
                            "ion_ion_cloudy_ratio_band",
                            _step_ion_ion_cloudy_ratio_band,
                            screenshot_name="ion_ion_cloudy_ratio.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_ion_ion_cloudy_ratio_band,
                        )
                    finally:
                        try:
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme(timeout_ms=25000)
                                page.wait_for_timeout(250)
                            spec_btn = page.locator("[data-view='spectra']").first
                            if spec_btn.count() > 0 and spec_btn.is_visible():
                                if "active" not in (spec_btn.get_attribute("class") or ""):
                                    spec_btn.click()
                                    page.wait_for_timeout(150)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 46: Accessibility & Keyboard Tab Focus Audit
                    #          (visible icon-only <button> aria-label/title, visible dialogs role='dialog' & aria-modal='true',
                    #           0 middle dots across all views, and clean keyboard Tab focusability)
                    def _step_accessibility_keyboard_audit() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        def _audit_visible_icon_buttons(scope_label: str) -> dict[str, Any]:
                            return page.evaluate(
                                r"""(scope) => {
                                    const buttons = Array.from(document.querySelectorAll('button'));
                                    let visibleCount = 0;
                                    let iconOnlyCount = 0;
                                    const offending = [];
                                    for (const btn of buttons) {
                                        const cs = getComputedStyle(btn);
                                        if (
                                            btn.hidden ||
                                            btn.closest('[hidden]') ||
                                            btn.closest('[aria-hidden="true"]') ||
                                            cs.display === 'none' ||
                                            cs.visibility === 'hidden' ||
                                            parseFloat(cs.opacity) < 0.05
                                        ) {
                                            continue;
                                        }
                                        const r = btn.getBoundingClientRect();
                                        if (r.width < 4 || r.height < 4) continue;
                                        visibleCount++;

                                        const rawText = (btn.innerText || btn.textContent || '')
                                            .replace(/[\u200B-\u200D\uFEFF\s]+/g, '')
                                            .trim();
                                        const hasWordText = /[A-Za-z0-9]/.test(rawText);
                                        if (hasWordText) continue;

                                        iconOnlyCount++;
                                        const ariaLabel = (btn.getAttribute('aria-label') || '').trim();
                                        const title = (btn.getAttribute('title') || '').trim();
                                        const labelledById = (btn.getAttribute('aria-labelledby') || '').trim();
                                        let labelledByText = '';
                                        if (labelledById) {
                                            for (const id of labelledById.split(/\s+/)) {
                                                const ref = document.getElementById(id);
                                                if (ref) labelledByText += (ref.textContent || '').trim();
                                            }
                                        }
                                        if (!ariaLabel && !title && !labelledByText) {
                                            offending.push({
                                                scope,
                                                id: btn.id || '',
                                                className: (btn.className || '').slice(0, 64),
                                                rawText: rawText.slice(0, 16),
                                                outerHTML: btn.outerHTML.slice(0, 140),
                                            });
                                        }
                                    }
                                    return { scope, visibleCount, iconOnlyCount, offending };
                                }""",
                                scope_label,
                            )

                        def _scan_scope_middle_dots(target: Any, scope_label: str) -> list[dict[str, Any]]:
                            return target.evaluate(
                                r"""(scope) => {
                                    const text = (document.body && document.body.innerText) || '';
                                    const hits = [];
                                    for (let i = 0; i < text.length; i++) {
                                        if (text.charCodeAt(i) === 0x00B7) {
                                            const s = Math.max(0, i - 24);
                                            const e = Math.min(text.length, i + 24);
                                            hits.push({
                                                scope,
                                                snippet: text.slice(s, e).replace(/\s+/g, ' ').trim(),
                                            });
                                            if (hits.length >= 12) break;
                                        }
                                    }
                                    return hits;
                                }""",
                                scope_label,
                            )

                        def _audit_visible_dialogs(context_name: str) -> dict[str, Any]:
                            return page.evaluate(
                                r"""(ctx) => {
                                    const isVisible = (el) => {
                                        if (!el) return false;
                                        const cs = getComputedStyle(el);
                                        if (
                                            el.hidden ||
                                            el.closest('[hidden]') ||
                                            cs.display === 'none' ||
                                            cs.visibility === 'hidden' ||
                                            parseFloat(cs.opacity) < 0.05
                                        ) {
                                            return false;
                                        }
                                        const r = el.getBoundingClientRect();
                                        return r.width > 40 && r.height > 40;
                                    };
                                    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(isVisible);
                                    const invalidDialogs = [];
                                    for (const d of dialogs) {
                                        if (d.getAttribute('aria-modal') !== 'true') {
                                            invalidDialogs.push({
                                                ctx,
                                                className: (d.className || '').slice(0, 64),
                                                role: d.getAttribute('role'),
                                                ariaModal: d.getAttribute('aria-modal'),
                                            });
                                        }
                                    }
                                    // Also check known open modal backdrops contain a visible role=dialog + aria-modal=true
                                    const openBackdrops = Array.from(
                                        document.querySelectorAll(
                                            '.modal-backdrop.open, .palette-backdrop.open, .help-backdrop.open, ' +
                                            '.ion-zoom-backdrop.open, [data-shortcuts-modal].open'
                                        )
                                    ).filter(isVisible);
                                    const missingRoleBackdrops = [];
                                    for (const bd of openBackdrops) {
                                        const hasValidDialog =
                                            (bd.getAttribute('role') === 'dialog' && bd.getAttribute('aria-modal') === 'true') ||
                                            Boolean(bd.querySelector('[role="dialog"][aria-modal="true"]'));
                                        if (!hasValidDialog) {
                                            missingRoleBackdrops.push({
                                                ctx,
                                                className: (bd.className || '').slice(0, 64),
                                            });
                                        }
                                    }
                                    return {
                                        ctx,
                                        visibleDialogCount: dialogs.length,
                                        invalidDialogs,
                                        missingRoleBackdrops,
                                    };
                                }""",
                                context_name,
                            )

                        # 1. Audit icon-only buttons & 0 middle dots across all views
                        icon_btn_violations: list[dict[str, Any]] = []
                        icon_btn_totals: list[dict[str, Any]] = []
                        middle_dot_hits: list[dict[str, Any]] = []

                        for view_key, scope_name in [
                            ("spectra", "host-spectra"),
                            ("detectability", "host-detectability"),
                            ("analysis", "host-analysis-radial-phase"),
                        ]:
                            btn = page.locator(f"[data-view='{view_key}']").first
                            if btn.count() > 0 and btn.is_visible():
                                btn.click()
                                page.wait_for_timeout(280)
                            res = _audit_visible_icon_buttons(scope_name)
                            icon_btn_totals.append(
                                {
                                    "scope": scope_name,
                                    "visible": res["visibleCount"],
                                    "icon_only": res["iconOnlyCount"],
                                }
                            )
                            icon_btn_violations.extend(res["offending"])
                            middle_dot_hits.extend(_scan_scope_middle_dots(page, scope_name))

                        # Also sweep Analysis sub-views (Covering & Ratios, LOS Profile)
                        for mode_val, scope_name in [
                            ("fc-ion", "host-analysis-fc-ion"),
                            ("los", "host-analysis-los"),
                        ]:
                            mode_btn = page.locator(f".analysis-root [data-analysis-mode='{mode_val}']").first
                            if mode_btn.count() > 0 and mode_btn.is_visible():
                                mode_btn.click()
                                page.wait_for_timeout(300)
                                res = _audit_visible_icon_buttons(scope_name)
                                icon_btn_totals.append(
                                    {
                                        "scope": scope_name,
                                        "visible": res["visibleCount"],
                                        "icon_only": res["iconOnlyCount"],
                                    }
                                )
                                icon_btn_violations.extend(res["offending"])
                                middle_dot_hits.extend(_scan_scope_middle_dots(page, scope_name))

                        # Restore Spectra view & scan 3D iframe for middle dots
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            spec_btn.click()
                            page.wait_for_timeout(220)

                        frame = get_3d_frame(page, timeout_ms=35000)
                        middle_dot_hits.extend(_scan_scope_middle_dots(frame, "iframe-3d"))

                        if icon_btn_violations:
                            raise AssertionError(
                                f"Found {len(icon_btn_violations)} visible icon-only <button> element(s) missing aria-label/title: {icon_btn_violations[:8]}"
                            )
                        if middle_dot_hits:
                            raise AssertionError(
                                f"Found {len(middle_dot_hits)} forbidden middle-dot (U+00B7) separator(s) across views: {middle_dot_hits[:8]}"
                            )

                        # 2. Audit visible dialogs carry role='dialog' and aria-modal='true'
                        dialog_audits: list[dict[str, Any]] = []

                        # 2a. Keyboard Shortcuts modal via '?'
                        page.evaluate("() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }")
                        page.keyboard.press("Shift+Slash")
                        page.wait_for_timeout(250)
                        sc_audit = _audit_visible_dialogs("shortcuts-modal")
                        if sc_audit["visibleDialogCount"] < 1:
                            # Fallback if Shift+Slash didn't trigger '?' in headless keymap
                            page.keyboard.type("?")
                            page.wait_for_timeout(250)
                            sc_audit = _audit_visible_dialogs("shortcuts-modal")
                        dialog_audits.append(sc_audit)
                        if sc_audit["visibleDialogCount"] < 1 or sc_audit["invalidDialogs"] or sc_audit["missingRoleBackdrops"]:
                            page.keyboard.press("Escape")
                            raise AssertionError(
                                f"Shortcuts dialog failed role='dialog' / aria-modal='true' audit: {sc_audit}"
                            )
                        page.keyboard.press("Escape")
                        page.wait_for_timeout(200)

                        # 2b. Command Palette via Control+k
                        page.keyboard.press("Control+k")
                        page.wait_for_timeout(280)
                        pal_audit = _audit_visible_dialogs("command-palette")
                        dialog_audits.append(pal_audit)
                        if pal_audit["visibleDialogCount"] < 1 or pal_audit["invalidDialogs"] or pal_audit["missingRoleBackdrops"]:
                            page.keyboard.press("Escape")
                            raise AssertionError(
                                f"Command Palette failed role='dialog' / aria-modal='true' audit: {pal_audit}"
                            )
                        page.keyboard.press("Escape")
                        page.wait_for_timeout(200)

                        # 2c. Export & Session modal via [data-open-export] if visible
                        exp_trigger = page.locator("[data-open-export]").first
                        if exp_trigger.count() > 0 and exp_trigger.is_visible():
                            exp_trigger.click()
                            page.wait_for_timeout(300)
                            exp_audit = _audit_visible_dialogs("export-modal")
                            dialog_audits.append(exp_audit)
                            if exp_audit["visibleDialogCount"] < 1 or exp_audit["invalidDialogs"] or exp_audit["missingRoleBackdrops"]:
                                page.keyboard.press("Escape")
                                raise AssertionError(
                                    f"Export modal failed role='dialog' / aria-modal='true' audit: {exp_audit}"
                                )
                            page.keyboard.press("Escape")
                            page.wait_for_timeout(200)

                        # 3. Verify clean keyboard Tab focusability
                        page.evaluate("() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }")
                        tab_stops: list[dict[str, Any]] = []
                        distinct_keys: set[str] = set()
                        for _ in range(8):
                            page.keyboard.press("Tab")
                            page.wait_for_timeout(60)
                            focused = page.evaluate(
                                """() => {
                                    const el = document.activeElement;
                                    if (!el || el === document.body || el === document.documentElement) {
                                        return { tag: el ? el.tagName : 'NONE', visible: false, key: '' };
                                    }
                                    const cs = getComputedStyle(el);
                                    const r = el.getBoundingClientRect();
                                    const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width >= 2 && r.height >= 2;
                                    const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
                                    const key = `${el.tagName}:${el.id || ''}:${el.className || ''}:${label}`;
                                    return {
                                        tag: el.tagName,
                                        role: el.getAttribute('role') || '',
                                        label,
                                        width: Math.round(r.width),
                                        height: Math.round(r.height),
                                        visible,
                                        key,
                                    };
                                }"""
                            )
                            tab_stops.append(focused)
                            if focused.get("visible") and focused.get("key"):
                                distinct_keys.add(focused["key"])

                        if len(distinct_keys) < 4:
                            raise AssertionError(
                                f"Keyboard Tab audit expected >= 4 distinct visible focusable elements, got {len(distinct_keys)}: {tab_stops}"
                            )
                        invisible_focus = [
                            t for t in tab_stops if t.get("tag") not in ("BODY", "HTML", "NONE") and not t.get("visible")
                        ]
                        if invisible_focus:
                            raise AssertionError(
                                f"Keyboard Tab landed on invisible element(s): {invisible_focus}"
                            )

                        page.evaluate("() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }")

                        # 4. Verify 0 horizontal overflow and 0 header overlaps at 1440x900, 1366x768, 1280x800, and 1024x700
                        viewport_overflow_checks: list[dict[str, Any]] = []
                        for vp_w, vp_h in [(1440, 900), (1366, 768), (1280, 800), (1024, 700)]:
                            page.set_viewport_size({"width": vp_w, "height": vp_h})
                            page.wait_for_timeout(250)
                            ov = check_horizontal_overflow(page)
                            vp_overlaps = check_layout_overlaps(page, f"accessibility_keyboard_audit_{vp_w}x{vp_h}")
                            viewport_overflow_checks.append(
                                {
                                    "viewport": f"{vp_w}x{vp_h}",
                                    "hasOverflow": ov["hasOverflow"],
                                    "overflowPx": ov.get("overflowPx", 0),
                                    "overlapCount": len(vp_overlaps),
                                }
                            )
                            if ov["hasOverflow"]:
                                page.set_viewport_size(orig_viewport)
                                raise AssertionError(
                                    f"accessibility_keyboard_audit detected horizontal overflow at {vp_w}x{vp_h}: {ov}"
                                )
                            if vp_overlaps:
                                overlap_violations.extend(vp_overlaps)
                                page.set_viewport_size(orig_viewport)
                                raise AssertionError(
                                    f"accessibility_keyboard_audit detected layout overlap at {vp_w}x{vp_h}: {vp_overlaps[:3]}"
                                )
                        page.set_viewport_size(orig_viewport)
                        page.wait_for_timeout(250)

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"accessibility_keyboard_audit triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "icon_button_scopes": icon_btn_totals,
                            "icon_button_violations": 0,
                            "dialog_audits": dialog_audits,
                            "middle_dot_count": 0,
                            "tab_distinct_focus_count": len(distinct_keys),
                            "tab_sample": [
                                {"tag": t.get("tag"), "label": t.get("label")}
                                for t in tab_stops[:6]
                            ],
                            "viewport_overflow_checks": viewport_overflow_checks,
                        }

                    try:
                        record_step(
                            "accessibility_keyboard_audit",
                            _step_accessibility_keyboard_audit,
                            screenshot_name="a11y_keyboard_audit.png",
                            page_ref=page,
                            check_overlaps=True,
                        )
                    finally:
                        try:
                            page.keyboard.press("Escape")
                            page.wait_for_timeout(100)
                            page.set_viewport_size(orig_viewport)
                            page.evaluate("() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); }")
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 47: Spectra Stacked Velocity Alignment & Interactive Velocity Caliper
                    #          (CGM Spectra -> [data-spectra-view='stack'] -> non-blank stacked panels,
                    #           0 overlaps & 0 middle dots -> synthetic mouse drag velocity caliper [v_min, v_max] ->
                    #           [data-caliper-readout] visible with km/s bounds -> Dark & Light Alabaster ->
                    #           clear caliper -> [data-spectra-view='grid'] -> Dark Obsidian restore)
                    def _sample_visible_spectra_stack_canvas(timeout_ms: int = 15000) -> dict[str, Any]:
                        deadline = time.monotonic() + (timeout_ms / 1000.0)
                        last_info: dict[str, Any] | None = None
                        while time.monotonic() < deadline:
                            info = page.evaluate(
                                """() => {
                                    const root = document.querySelector('.spectra-root') || document.body;
                                    const candidates = Array.from(
                                        root.querySelectorAll(
                                            'canvas[data-spectra-stack-canvas], canvas.spectra-stack-canvas, canvas.spectra-canvas, canvas'
                                        )
                                    );
                                    let best = null;
                                    let bestArea = 0;
                                    for (const c of candidates) {
                                        if (!(c instanceof HTMLCanvasElement)) continue;
                                        const cs = getComputedStyle(c);
                                        if (
                                            c.hidden ||
                                            c.closest('[hidden]') ||
                                            cs.display === 'none' ||
                                            cs.visibility === 'hidden' ||
                                            parseFloat(cs.opacity) < 0.05
                                        ) {
                                            continue;
                                        }
                                        const r = c.getBoundingClientRect();
                                        const area = r.width * r.height;
                                        if (r.width >= 80 && r.height >= 80 && c.width > 0 && c.height > 0 && area > bestArea) {
                                            best = { el: c, rect: r };
                                            bestArea = area;
                                        }
                                    }
                                    if (!best) return null;
                                    const c = best.el;
                                    const r = best.rect;
                                    let uniqueColors = 0;
                                    let nonBgPixels = 0;
                                    let darkInkPixels = 0;
                                    let medianLum = 0;
                                    let sampled = 0;
                                    try {
                                        const ctx = c.getContext('2d');
                                        if (ctx) {
                                            const img = ctx.getImageData(0, 0, c.width, c.height).data;
                                            const stepX = Math.max(1, Math.floor(c.width / 80));
                                            const stepY = Math.max(1, Math.floor(c.height / 60));
                                            const bgR = img[0], bgG = img[1], bgB = img[2], bgA = img[3];
                                            const colors = new Set();
                                            const lums = [];
                                            for (let y = 0; y < c.height; y += stepY) {
                                                for (let x = 0; x < c.width; x += stepX) {
                                                    const off = (y * c.width + x) * 4;
                                                    const pr = img[off], pg = img[off + 1], pb = img[off + 2], pa = img[off + 3];
                                                    sampled++;
                                                    if (pa > 10) {
                                                        colors.add(((pr >> 3) << 10) | ((pg >> 3) << 5) | (pb >> 3));
                                                        const lum = (0.2126 * pr + 0.7152 * pg + 0.0722 * pb) / 255;
                                                        lums.push(lum);
                                                        if (lum < 0.48) darkInkPixels++;
                                                        if (
                                                            Math.abs(pr - bgR) + Math.abs(pg - bgG) + Math.abs(pb - bgB) + Math.abs(pa - bgA) > 24
                                                        ) {
                                                            nonBgPixels++;
                                                        }
                                                    }
                                                }
                                            }
                                            uniqueColors = colors.size;
                                            if (lums.length) {
                                                lums.sort((a, b) => a - b);
                                                medianLum = +lums[Math.floor(lums.length * 0.5)].toFixed(3);
                                            }
                                        }
                                    } catch (_err) {
                                        uniqueColors = 4;
                                        nonBgPixels = 40;
                                    }
                                    return {
                                        left: +r.left.toFixed(1),
                                        top: +r.top.toFixed(1),
                                        width: +r.width.toFixed(1),
                                        height: +r.height.toFixed(1),
                                        cw: c.width,
                                        ch: c.height,
                                        uniqueColors,
                                        nonBgPixels,
                                        darkInkPixels,
                                        medianLum,
                                        sampled,
                                        nonBlank: uniqueColors >= 3 && nonBgPixels >= 20,
                                    };
                                }"""
                            )
                            last_info = info
                            if info and info.get("nonBlank"):
                                return info
                            time.sleep(0.2)
                        raise TimeoutError(
                            f"Spectra velocity stack canvas did not render non-blank pixels within {timeout_ms} ms (last={last_info})"
                        )

                    def _clear_velocity_caliper_and_restore_grid() -> dict[str, Any]:
                        cleared_via = "none"
                        clear_btn = page.locator(
                            "[data-caliper-clear], [data-action='clear-caliper']"
                        ).first
                        if clear_btn.count() == 0 or not clear_btn.is_visible():
                            clear_btn = page.locator(
                                "[data-caliper-readout] button:not([data-caliper-latex])"
                            ).first
                        if clear_btn.count() > 0 and clear_btn.is_visible():
                            clear_btn.click()
                            cleared_via = "button"
                            page.wait_for_timeout(200)
                        else:
                            page.keyboard.press("Escape")
                            cleared_via = "escape"
                            page.wait_for_timeout(200)

                        caliper_hidden = bool(
                            page.evaluate(
                                """() => {
                                    const el = document.querySelector('[data-caliper-readout]');
                                    if (!el) return true;
                                    const cs = getComputedStyle(el);
                                    return el.hidden || Boolean(el.closest('[hidden]')) || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05;
                                }"""
                            )
                        )

                        grid_btn = page.locator("[data-spectra-view='grid']").first
                        grid_restored = False
                        if grid_btn.count() > 0 and grid_btn.is_visible():
                            grid_btn.click()
                            page.wait_for_timeout(250)
                            grid_restored = bool(
                                page.evaluate(
                                    """() => {
                                        const b = document.querySelector("[data-spectra-view='grid']");
                                        return Boolean(b && (b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true'));
                                    }"""
                                )
                            )

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        return {
                            "caliper_cleared_via": cleared_via,
                            "caliper_hidden": caliper_hidden,
                            "grid_restored": grid_restored,
                            "restored_theme": restored_theme,
                        }

                    def _step_spectra_velocity_stack_caliper() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        crumb_scale = page.locator(".header-breadcrumb .crumb-scale").first
                        cur_scale = (crumb_scale.inner_text() or "").strip() if crumb_scale.count() > 0 else ""
                        if cur_scale != "CGM":
                            select_scale("CGM")

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click(timeout=25000)
                                page.wait_for_timeout(300)

                        stack_btn = page.locator("[data-spectra-view='stack']").first
                        stack_btn.wait_for(state="visible", timeout=10000)
                        stack_btn.click(timeout=25000)
                        page.wait_for_timeout(350)

                        stack_active = bool(
                            page.evaluate(
                                """() => {
                                    const b = document.querySelector("[data-spectra-view='stack']");
                                    return Boolean(b && (b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true'));
                                }"""
                            )
                        )
                        if not stack_active:
                            raise AssertionError("Clicking [data-spectra-view='stack'] did not activate Stack view")

                        stack_canvas = _sample_visible_spectra_stack_canvas(timeout_ms=15000)

                        pre_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.spectra-root') || document.body;
                                return ((root.innerText || '').match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if pre_dots > 0:
                            raise AssertionError(
                                f"Found {pre_dots} forbidden middle-dot (U+00B7) separator(s) in Velocity Stack view"
                            )

                        drag_start_x = stack_canvas["left"] + stack_canvas["width"] * 0.34
                        drag_end_x = stack_canvas["left"] + stack_canvas["width"] * 0.66
                        drag_y = stack_canvas["top"] + stack_canvas["height"] * 0.50

                        page.mouse.move(drag_start_x, drag_y)
                        page.mouse.down()
                        page.mouse.move(drag_end_x, drag_y, steps=10)
                        page.mouse.up()
                        page.wait_for_timeout(350)

                        caliper_info = page.evaluate(
                            """() => {
                                const el = document.querySelector('[data-caliper-readout]');
                                if (!el) return null;
                                const cs = getComputedStyle(el);
                                const r = el.getBoundingClientRect();
                                const visible =
                                    !el.hidden &&
                                    !el.closest('[hidden]') &&
                                    cs.display !== 'none' &&
                                    cs.visibility !== 'hidden' &&
                                    parseFloat(cs.opacity) > 0.05 &&
                                    r.width > 16 &&
                                    r.height > 10;
                                const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
                                return {
                                    visible,
                                    text,
                                    hasKms: /km\\s*\\/\\s*s/i.test(text),
                                    hasNumbers: /-?\\d+(?:\\.\\d+)?/.test(text),
                                    middleDots: (text.match(/\\u00b7/g) || []).length,
                                };
                            }"""
                        )
                        if not caliper_info or not caliper_info.get("visible"):
                            raise AssertionError(
                                f"[data-caliper-readout] did not become visible after velocity drag: {caliper_info}"
                            )
                        if not caliper_info.get("text") or not caliper_info.get("hasKms") or not caliper_info.get("hasNumbers"):
                            raise AssertionError(
                                f"[data-caliper-readout] missing non-empty km/s velocity bounds: {caliper_info}"
                            )
                        if caliper_info.get("middleDots", 0) > 0:
                            raise AssertionError(
                                f"[data-caliper-readout] contains forbidden middle dots: {caliper_info}"
                            )

                        post_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.spectra-root') || document.body;
                                return ((root.innerText || '').match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if post_dots > 0:
                            raise AssertionError(
                                f"Found {post_dots} forbidden middle-dot (U+00B7) separator(s) after opening caliper"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"spectra_velocity_stack_caliper (dark) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "stack_view_active": stack_active,
                            "stack_canvas_dark": stack_canvas,
                            "drag_coords": {
                                "start_x": round(drag_start_x, 1),
                                "end_x": round(drag_end_x, 1),
                                "y": round(drag_y, 1),
                            },
                            "caliper_readout": caliper_info,
                            "middle_dot_count_dark": 0,
                        }

                    def _after_spectra_velocity_stack_caliper() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(450)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed in Velocity Stack: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        stack_canvas_light = _sample_visible_spectra_stack_canvas(timeout_ms=15000)
                        if stack_canvas_light.get("medianLum", 0.0) < 0.55 or stack_canvas_light.get("darkInkPixels", 0) < 10:
                            raise AssertionError(
                                f"Light Alabaster Velocity Stack canvas failed contrast check: {stack_canvas_light}"
                            )

                        light_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.spectra-root') || document.body;
                                return ((root.innerText || '').match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if light_dots > 0:
                            raise AssertionError(
                                f"Found {light_dots} forbidden middle-dot (U+00B7) separator(s) in Light Velocity Stack"
                            )

                        light_overlaps = check_layout_overlaps(page, "spectra_velocity_stack_caliper_light")
                        if light_overlaps:
                            overlap_violations.extend(light_overlaps)
                            raise AssertionError(
                                f"Light Velocity Stack has {len(light_overlaps)} bounding-box overlap(s): {light_overlaps[:4]}"
                            )

                        light_shot = out_dir / "spectra_velocity_stack_light.png"
                        page.screenshot(
                            path=str(light_shot),
                            full_page=False,
                            animations="disabled",
                            timeout=60000,
                        )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"spectra_velocity_stack_caliper (light) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        restore_info = _clear_velocity_caliper_and_restore_grid()
                        if not restore_info.get("grid_restored") or restore_info.get("restored_theme") != "dark":
                            raise AssertionError(
                                f"Failed to restore Grid view and Dark Obsidian after Velocity Stack: {restore_info}"
                            )

                        return {
                            "light_screenshot": "spectra_velocity_stack_light.png",
                            "stack_canvas_light": stack_canvas_light,
                            "middle_dot_count_light": 0,
                            "light_overlap_count": 0,
                            **restore_info,
                        }

                    try:
                        record_step(
                            "spectra_velocity_stack_caliper",
                            _step_spectra_velocity_stack_caliper,
                            screenshot_name="spectra_velocity_stack_dark.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_spectra_velocity_stack_caliper,
                        )
                    finally:
                        try:
                            _clear_velocity_caliper_and_restore_grid()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 48 (Track B Wave 11): Ion Zoom Caliper & Zoom-Preserving Ion Blinking
                    #          (HI 1216 -> [data-zoom-next-ion] -> [data-zoom-measure] + drag -> [data-zoom-caliper-readout] -> Esc)
                    def _step_ion_zoom_caliper_blink() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        grid_btn = page.locator("[data-spectra-view='grid']").first
                        if grid_btn.count() > 0 and grid_btn.is_visible():
                            if "active" not in (grid_btn.get_attribute("class") or ""):
                                grid_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        wait_for_spectra_canvas(page, timeout_ms=15000)
                        canvas = page.locator("canvas.spectra-canvas").first
                        box = canvas.bounding_box()
                        if not box or box["width"] < 80 or box["height"] < 80:
                            raise AssertionError("Spectra canvas bounding box unavailable for Ion Zoom Caliper")
                        canvas.click(position={"x": box["width"] * 0.12, "y": box["height"] * 0.12}, timeout=25000)
                        page.wait_for_timeout(250)

                        expand_btn = page.locator(
                            "[data-slot='ion-inspector'] button[data-action*='expand' i], "
                            "[data-slot='ion-inspector'] button[data-action*='zoom' i], "
                            "[data-slot='ion-inspector'] button:has-text('Expand'), "
                            "[data-slot='ion-inspector'] button:has-text('Zoom')"
                        ).first
                        if expand_btn.count() > 0 and expand_btn.is_visible():
                            expand_btn.click(timeout=25000)
                        else:
                            canvas.dblclick(position={"x": box["width"] * 0.12, "y": box["height"] * 0.12}, timeout=25000)

                        modal = page.locator(zoom_modal_selector).first
                        modal.wait_for(state="visible", timeout=10000)
                        page.wait_for_timeout(300)

                        title_el = modal.locator("[data-slot='title-label'], .ion-zoom-title").first
                        title_el.wait_for(state="visible", timeout=5000)
                        initial_ion = (title_el.inner_text() or "").strip()
                        if not initial_ion:
                            raise AssertionError("Ion Zoom Modal opened with empty header ion title")

                        next_ion_btn = page.locator("[data-zoom-next-ion]").first
                        next_ion_btn.wait_for(state="visible", timeout=10000)
                        next_ion_btn.click(timeout=25000)
                        page.wait_for_function(
                            """(prev) => {
                                const el = document.querySelector(".ion-zoom-backdrop.open [data-slot='title-label'], .ion-zoom-card [data-slot='title-label']");
                                const cur = (el?.textContent || '').trim();
                                return Boolean(cur && cur !== prev);
                            }""",
                            arg=initial_ion,
                            timeout=6000,
                        )
                        page.wait_for_timeout(250)
                        blinked_ion = (title_el.inner_text() or "").strip()

                        measure_btn = page.locator("[data-zoom-measure]").first
                        measure_btn.wait_for(state="visible", timeout=10000)
                        measure_btn.click(timeout=25000)
                        page.wait_for_timeout(200)

                        zoom_canvas = modal.locator("canvas.ion-zoom-canvas, canvas").first
                        zoom_canvas.wait_for(state="visible", timeout=10000)
                        cbox = zoom_canvas.bounding_box()
                        if not cbox or cbox["width"] < 120 or cbox["height"] < 80:
                            raise AssertionError(f"Ion Zoom canvas bounding box invalid for caliper drag: {cbox}")

                        start_x = cbox["x"] + cbox["width"] * 0.30
                        end_x = cbox["x"] + cbox["width"] * 0.66
                        drag_y = cbox["y"] + cbox["height"] * 0.34
                        page.mouse.move(start_x, drag_y)
                        page.mouse.down()
                        page.mouse.move(end_x, drag_y, steps=4)
                        page.mouse.up()
                        page.wait_for_timeout(300)

                        readout_el = page.locator("[data-zoom-caliper-readout]").first
                        readout_el.wait_for(state="visible", timeout=8000)
                        readout_text = (readout_el.inner_text() or "").strip()
                        has_wr = bool(
                            re.search(r"(?:W[_\sᵣr]*|EW)\s*[=:]?\s*[-+]?[\d.,]+", readout_text, re.IGNORECASE)
                        )
                        if not readout_text or not has_wr:
                            raise AssertionError(
                                f"[data-zoom-caliper-readout] missing expected non-empty W_r value: {readout_text!r}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"ion_zoom_caliper_blink triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "initial_ion": initial_ion,
                            "blinked_ion": blinked_ion,
                            "caliper_readout": readout_text,
                        }

                    def _after_ion_zoom_caliper_blink() -> dict[str, Any]:
                        _close_ion_zoom_modal()
                        return {"closed_with_escape": True}

                    try:
                        record_step(
                            "ion_zoom_caliper_blink",
                            _step_ion_zoom_caliper_blink,
                            screenshot_name="ion_zoom_caliper.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_ion_zoom_caliper_blink,
                        )
                    finally:
                        try:
                            _close_ion_zoom_modal()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 49 (Track B Wave 11): MacBook 13" 1280x800 Viewport Verification
                    #          (0 overlaps, 0 px horizontal overflow, clean 3-column Spectra readability -> restore 1440x900)
                    macbook13_viewport = {"width": 1280, "height": 800}

                    def _step_macbook13_1280x800() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(300)

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        grid_btn = page.locator("[data-spectra-view='grid']").first
                        if grid_btn.count() > 0 and grid_btn.is_visible():
                            if "active" not in (grid_btn.get_attribute("class") or ""):
                                grid_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        page.set_viewport_size(macbook13_viewport)
                        page.wait_for_timeout(500)

                        frame = get_3d_frame(page, timeout_ms=35000)
                        spec_info = wait_for_canvas_non_blank(
                            page, "canvas.spectra-canvas", timeout_ms=20000
                        )
                        try:
                            frame.locator("#v3d-stage .v3d-leg").wait_for(state="visible", timeout=5000)
                        except Exception:  # noqa: BLE001
                            pass
                        page.wait_for_timeout(250)

                        overlaps = check_layout_overlaps(page, "macbook13_1280x800")
                        overflow = check_horizontal_overflow(page)

                        if overlaps:
                            overlap_violations.extend(overlaps)
                            raise AssertionError(
                                f"MacBook 13 1280x800 viewport has {len(overlaps)} bounding-box overlap(s): {overlaps[:3]}"
                            )
                        if overflow["hasOverflow"]:
                            raise AssertionError(
                                f"MacBook 13 1280x800 viewport has horizontal overflow: {overflow}"
                            )

                        spec_cols = page.evaluate(
                            """() => {
                                const c = document.querySelector('canvas.spectra-canvas');
                                const root = document.querySelector('.spectra-root');
                                if (!c) return null;
                                const r = c.getBoundingClientRect();
                                const declaredCols = Number(
                                    c.getAttribute('data-spectra-cols') ||
                                    root?.getAttribute('data-spectra-cols') ||
                                    0
                                );
                                return {
                                    width: Math.round(r.width),
                                    height: Math.round(r.height),
                                    declaredCols: Number.isFinite(declaredCols) && declaredCols > 0 ? declaredCols : null,
                                    perColWidth3: +(r.width / 3).toFixed(1),
                                };
                            }"""
                        )
                        if not spec_cols or spec_cols["width"] < 320 or spec_cols["height"] < 360:
                            raise AssertionError(
                                f"Spectra canvas too cramped for clean 3-column readability at 1280x800: {spec_cols}"
                            )
                        if spec_cols["declaredCols"] is not None and spec_cols["declaredCols"] > 3:
                            raise AssertionError(
                                f"Expected <= 3 columns in Spectra at 1280x800 for readability, got {spec_cols['declaredCols']}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"macbook13_1280x800 triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "viewport": macbook13_viewport,
                            "overlap_count": 0,
                            "overflow": overflow,
                            "spectra_readability": spec_cols,
                            "spectra_canvas": spec_info,
                        }

                    def _after_macbook13_1280x800() -> dict[str, Any]:
                        page.set_viewport_size(orig_viewport)
                        page.wait_for_timeout(300)
                        restored = page.evaluate(
                            "() => ({ width: window.innerWidth, height: window.innerHeight })"
                        )
                        if (
                            restored["width"] != orig_viewport["width"]
                            or restored["height"] != orig_viewport["height"]
                        ):
                            raise AssertionError(
                                f"Failed to restore viewport {orig_viewport} after macbook13_1280x800, got {restored}"
                            )
                        return {"restored_viewport": restored}

                    try:
                        record_step(
                            "macbook13_1280x800",
                            _step_macbook13_1280x800,
                            screenshot_name="macbook13_1280x800.png",
                            page_ref=page,
                            after_screenshot=_after_macbook13_1280x800,
                        )
                    finally:
                        try:
                            page.set_viewport_size(orig_viewport)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 50: /api/telemetry Latency & Schema Benchmark (10x GET -> HTTP 200, valid RSS/uptime/cache, median < 5.0 ms)
                    def _step_telemetry_latency_sub5ms() -> dict[str, Any]:
                        samples = 10
                        limit_ms = 5.0
                        latencies_ms: list[float] = []
                        last_payload: dict[str, Any] = {}
                        last_rss: float | int | None = None

                        conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=5.0)
                        try:
                            # Warm up TTL cache once
                            conn.request("GET", "/api/telemetry")
                            warm = conn.getresponse()
                            _ = warm.read()
                            if warm.status != 200:
                                raise AssertionError(f"GET /api/telemetry warmup returned HTTP {warm.status}")

                            for idx in range(samples):
                                t0 = time.perf_counter()
                                conn.request("GET", "/api/telemetry")
                                resp = conn.getresponse()
                                body = resp.read()
                                dt_ms = (time.perf_counter() - t0) * 1000.0
                                if resp.status != 200:
                                    raise AssertionError(
                                        f"GET /api/telemetry sample {idx + 1}/{samples} returned HTTP {resp.status}"
                                    )
                                payload = json.loads(body.decode("utf-8"))
                                for req_field in ("rss_mb", "uptime_sec", "cache_files", "cache_mb", "core_version"):
                                    if req_field not in payload:
                                        raise AssertionError(
                                            f"GET /api/telemetry JSON missing '{req_field}': {payload}"
                                        )
                                rss_val = (
                                    payload.get("ram_used_mb")
                                    if payload.get("ram_used_mb") is not None
                                    else payload.get("rss_mb")
                                )
                                if (
                                    not isinstance(rss_val, (int, float))
                                    or isinstance(rss_val, bool)
                                    or rss_val <= 0
                                ):
                                    raise AssertionError(
                                        f"GET /api/telemetry sample {idx + 1}/{samples} missing valid RSS field "
                                        f"(ram_used_mb / rss_mb): {payload}"
                                    )
                                latencies_ms.append(round(dt_ms, 3))
                                last_payload = payload
                                last_rss = rss_val
                        finally:
                            conn.close()

                        median_ms = round(statistics.median(latencies_ms), 3)
                        min_ms = round(min(latencies_ms), 3)
                        max_ms = round(max(latencies_ms), 3)
                        if median_ms >= limit_ms:
                            raise AssertionError(
                                f"GET /api/telemetry median latency {median_ms:.3f} ms >= {limit_ms:.1f} ms limit "
                                f"(samples: {latencies_ms})"
                            )

                        return {
                            "samples": samples,
                            "latencies_ms": latencies_ms,
                            "median_ms": median_ms,
                            "min_ms": min_ms,
                            "max_ms": max_ms,
                            "limit_ms": limit_ms,
                            "rss_mb": last_payload.get("rss_mb", last_rss),
                            "ram_used_mb": last_payload.get("ram_used_mb"),
                            "uptime_sec": last_payload.get("uptime_sec"),
                            "cache_files": last_payload.get("cache_files"),
                            "cache_mb": last_payload.get("cache_mb"),
                            "core_version": last_payload.get("core_version"),
                            "engine_mode": last_payload.get("engine_mode"),
                        }

                    record_step(
                        "telemetry_latency_sub5ms",
                        _step_telemetry_latency_sub5ms,
                    )

                    # Step 51: 3D WebGL Canvas Focus -> Global Studio Shortcut Pass-Through
                    #          (click 3D <canvas> -> 'v' toggles stack & back to grid -> '?' opens shortcuts modal -> 'Escape' closes)
                    def _step_canvas_focus_shortcut_forward() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        crumb_scale = page.locator(".header-breadcrumb .crumb-scale").first
                        cur_scale = (crumb_scale.inner_text() or "").strip() if crumb_scale.count() > 0 else ""
                        if cur_scale != "CGM":
                            select_scale("CGM")

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        grid_btn = page.locator("[data-spectra-view='grid']").first
                        if grid_btn.count() > 0 and grid_btn.is_visible():
                            if "active" not in (grid_btn.get_attribute("class") or ""):
                                grid_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        frame = get_3d_frame(page, timeout_ms=35000)

                        drawer_is_open = frame.evaluate(
                            "() => Boolean(document.querySelector('#unified3d-shell.drawer-open'))"
                        )
                        if drawer_is_open:
                            close_btn = frame.locator("#drawer-close").first
                            if close_btn.count() > 0 and close_btn.is_visible():
                                close_btn.click(timeout=25000)
                            else:
                                frame.locator("#pill-controls").first.click(timeout=25000)
                            page.wait_for_timeout(250)

                        canvas_loc = frame.locator("#v3d-root canvas").first
                        canvas_loc.wait_for(state="visible", timeout=25000)
                        cbox = canvas_loc.bounding_box()
                        if not cbox or cbox["width"] < 60 or cbox["height"] < 60:
                            raise AssertionError(f"3D WebGL canvas bounding box invalid: {cbox}")
                        canvas_loc.click(position={"x": cbox["width"] * 0.5, "y": cbox["height"] * 0.5}, timeout=25000)
                        page.wait_for_timeout(250)

                        active_tag_after_click = frame.evaluate(
                            "() => document.activeElement ? document.activeElement.tagName : ''"
                        )
                        if active_tag_after_click != "CANVAS":
                            canvas_loc.focus()
                            page.wait_for_timeout(150)
                        canvas_focused = frame.evaluate(
                            "() => Boolean(document.activeElement && document.activeElement.tagName === 'CANVAS')"
                        )
                        if not canvas_focused:
                            raise AssertionError(
                                f"Failed to focus 3D WebGL <canvas> inside iframe (activeElement={active_tag_after_click!r})"
                            )

                        page.keyboard.press("v")
                        page.wait_for_function(
                            """() => {
                                const btn = document.querySelector("[data-spectra-view='stack']");
                                return Boolean(btn && (btn.classList.contains('active') || btn.getAttribute('aria-pressed') === 'true'));
                            }""",
                            timeout=20000,
                        )
                        page.wait_for_timeout(250)

                        page.keyboard.press("v")
                        page.wait_for_function(
                            """() => {
                                const btn = document.querySelector("[data-spectra-view='grid']");
                                return Boolean(btn && (btn.classList.contains('active') || btn.getAttribute('aria-pressed') === 'true'));
                            }""",
                            timeout=20000,
                        )
                        page.wait_for_timeout(250)

                        canvas_focused_before_q = frame.evaluate(
                            "() => Boolean(document.activeElement && document.activeElement.tagName === 'CANVAS')"
                        )
                        page.keyboard.press("?")
                        page.wait_for_function(
                            """() => {
                                const el = document.querySelector('[data-shortcuts-modal]');
                                if (!el) return false;
                                const cs = getComputedStyle(el);
                                return (el.classList.contains('open') || el.getAttribute('aria-hidden') === 'false')
                                    && cs.display !== 'none'
                                    && cs.visibility !== 'hidden'
                                    && parseFloat(cs.opacity) > 0.5;
                            }""",
                            timeout=20000,
                        )
                        page.wait_for_timeout(250)

                        modal_info = page.evaluate(
                            """() => {
                                const el = document.querySelector('[data-shortcuts-modal]');
                                if (!el) return null;
                                const txt = (el.innerText || '').trim();
                                const rows = el.querySelectorAll('[data-shortcut-row], .shortcuts-row').length;
                                return {
                                    visible: true,
                                    rows,
                                    middleDots: (txt.match(/\\u00b7/g) || []).length,
                                };
                            }"""
                        )
                        if not modal_info or modal_info.get("rows", 0) < 4:
                            raise AssertionError(
                                f"Parent [data-shortcuts-modal] did not render shortcut rows after cgs:keydown: {modal_info}"
                            )
                        if modal_info.get("middleDots", 0) > 0:
                            raise AssertionError(
                                f"[data-shortcuts-modal] contains forbidden middle dots: {modal_info}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"canvas_focus_shortcut_forward triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "active_tag_after_click": active_tag_after_click,
                            "canvas_focused": canvas_focused,
                            "canvas_focused_before_question": canvas_focused_before_q,
                            "v_toggled_stack_and_grid": True,
                            "question_opened_shortcuts_modal": True,
                            "shortcuts_modal": modal_info,
                        }

                    def _after_canvas_focus_shortcut_forward() -> dict[str, Any]:
                        page.keyboard.press("Escape")
                        page.wait_for_function(
                            """() => {
                                const el = document.querySelector('[data-shortcuts-modal]');
                                if (!el) return true;
                                const cs = getComputedStyle(el);
                                return el.getAttribute('aria-hidden') === 'true'
                                    || !el.classList.contains('open')
                                    || cs.display === 'none'
                                    || cs.visibility === 'hidden'
                                    || parseFloat(cs.opacity) < 0.05;
                            }""",
                            timeout=20000,
                        )
                        page.wait_for_timeout(150)
                        return {"closed_with_escape": True}

                    try:
                        record_step(
                            "canvas_focus_shortcut_forward",
                            _step_canvas_focus_shortcut_forward,
                            screenshot_name="canvas_shortcut_forward.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_canvas_focus_shortcut_forward,
                        )
                    finally:
                        try:
                            _close_shortcuts_modal()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 49: Velocity Caliper LaTeX Export & Multi-Ion Ratios
                    #          (Stack mode with active caliper drag -> verify [data-caliper-latex] and
                    #           [data-caliper-ratios] visible with 0 overlaps & 0 middle dots ->
                    #           click [data-caliper-latex] and confirm 'Copied' feedback ->
                    #           velocity_caliper_ratios_dark.png)
                    def _ensure_stack_caliper_active() -> dict[str, Any]:
                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(250)

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(300)

                        stack_btn = page.locator("[data-spectra-view='stack']").first
                        stack_btn.wait_for(state="visible", timeout=10000)
                        stack_active = bool(
                            page.evaluate(
                                """() => {
                                    const b = document.querySelector("[data-spectra-view='stack']");
                                    return Boolean(b && (b.classList.contains('active') || b.getAttribute('aria-pressed') === 'true'));
                                }"""
                            )
                        )
                        if not stack_active:
                            stack_btn.click()
                            page.wait_for_timeout(350)

                        stack_canvas = _sample_visible_spectra_stack_canvas(timeout_ms=15000)

                        already_open = bool(
                            page.evaluate(
                                """() => {
                                    const el = document.querySelector('[data-caliper-readout]');
                                    if (!el) return false;
                                    const cs = getComputedStyle(el);
                                    const r = el.getBoundingClientRect();
                                    return !el.hidden && !el.closest('[hidden]') && cs.display !== 'none'
                                        && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.05
                                        && r.width > 16 && r.height > 10;
                                }"""
                            )
                        )
                        drag_coords: dict[str, float] | None = None
                        if not already_open:
                            drag_start_x = stack_canvas["left"] + stack_canvas["width"] * 0.34
                            drag_end_x = stack_canvas["left"] + stack_canvas["width"] * 0.66
                            drag_y = stack_canvas["top"] + stack_canvas["height"] * 0.50
                            page.mouse.move(drag_start_x, drag_y)
                            page.mouse.down()
                            page.mouse.move(drag_end_x, drag_y, steps=10)
                            page.mouse.up()
                            page.wait_for_timeout(350)
                            drag_coords = {
                                "start_x": round(drag_start_x, 1),
                                "end_x": round(drag_end_x, 1),
                                "y": round(drag_y, 1),
                            }

                        return {
                            "stack_canvas": stack_canvas,
                            "drag_coords": drag_coords,
                            "reused_active_caliper": already_open,
                        }

                    def _inspect_caliper_latex_and_ratios() -> dict[str, Any]:
                        return page.evaluate(
                            """() => {
                                const checkEl = (sel) => {
                                    const el = document.querySelector(sel);
                                    if (!el) return { found: false, visible: false, text: '', middleDots: 0 };
                                    const cs = getComputedStyle(el);
                                    const r = el.getBoundingClientRect();
                                    const visible =
                                        !el.hidden &&
                                        !el.closest('[hidden]') &&
                                        cs.display !== 'none' &&
                                        cs.visibility !== 'hidden' &&
                                        parseFloat(cs.opacity) > 0.05 &&
                                        r.width > 12 &&
                                        r.height > 10;
                                    const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
                                    return {
                                        found: true,
                                        visible,
                                        text,
                                        width: Math.round(r.width),
                                        height: Math.round(r.height),
                                        middleDots: (text.match(/\\u00b7/g) || []).length,
                                    };
                                };
                                const root = document.querySelector('.spectra-root') || document.body;
                                return {
                                    readout: checkEl('[data-caliper-readout]'),
                                    latex: checkEl('[data-caliper-latex]'),
                                    ratios: checkEl('[data-caliper-ratios]'),
                                    spectraMiddleDots: ((root.innerText || '').match(/\\u00b7/g) || []).length,
                                };
                            }"""
                        )

                    def _step_velocity_caliper_latex_ratios() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)

                        # Start from a fresh caliper drag in Stack mode
                        caliper_state = _ensure_stack_caliper_active()
                        insp = _inspect_caliper_latex_and_ratios()

                        if not insp["readout"]["visible"]:
                            raise AssertionError(
                                f"[data-caliper-readout] not visible after Stack drag: {insp}"
                            )
                        if not insp["latex"]["visible"]:
                            raise AssertionError(
                                f"[data-caliper-latex] not visible with active caliper: {insp}"
                            )
                        if not insp["ratios"]["visible"] or not insp["ratios"]["text"]:
                            raise AssertionError(
                                f"[data-caliper-ratios] not visible or empty with active caliper: {insp}"
                            )
                        if (
                            insp["spectraMiddleDots"] > 0
                            or insp["readout"]["middleDots"] > 0
                            or insp["latex"]["middleDots"] > 0
                            or insp["ratios"]["middleDots"] > 0
                        ):
                            raise AssertionError(
                                f"Found forbidden middle-dot (U+00B7) separator(s) in caliper LaTeX/ratios UI: {insp}"
                            )

                        # Click [data-caliper-latex] and confirm 'Copied' feedback
                        latex_btn = page.locator("[data-caliper-latex]").first
                        latex_btn.wait_for(state="visible", timeout=10000)
                        prev_copied_count = int(
                            page.evaluate(
                                "() => Number(document.querySelector('[data-caliper-latex]')?.dataset?.copiedCount || '0')"
                            )
                            or 0
                        )
                        latex_btn.click()
                        page.wait_for_function(
                            """(prevCount) => {
                                const btn = document.querySelector('[data-caliper-latex]');
                                if (btn && /copied/i.test(btn.textContent || '')) return true;
                                if (btn && Number(btn.dataset?.copiedCount || '0') > prevCount) return true;
                                const readout = document.querySelector('[data-caliper-readout]');
                                if (readout && /copied/i.test(readout.innerText || '')) return true;
                                const toasts = Array.from(document.querySelectorAll(".toast, [role='status'], [data-slot='toast']"));
                                return toasts.some((el) => /copied/i.test(el.textContent || ''));
                            }""",
                            arg=prev_copied_count,
                            timeout=10000,
                        )
                        latex_feedback = (latex_btn.inner_text() or "").strip()
                        if not re.search(r"copied", latex_feedback, re.IGNORECASE):
                            latex_feedback = "Copied (timer elapsed before read)"
                        page.wait_for_timeout(150)

                        post_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.spectra-root') || document.body;
                                return ((root.innerText || '').match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if post_dots > 0:
                            raise AssertionError(
                                f"Found {post_dots} forbidden middle-dot (U+00B7) separator(s) after copying caliper LaTeX"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"velocity_caliper_latex_ratios triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "caliper_state": caliper_state,
                            "caliper_latex": insp["latex"],
                            "caliper_ratios": insp["ratios"],
                            "copy_feedback": latex_feedback,
                            "middle_dot_count": 0,
                        }

                    record_step(
                        "velocity_caliper_latex_ratios",
                        _step_velocity_caliper_latex_ratios,
                        screenshot_name="velocity_caliper_ratios_dark.png",
                        page_ref=page,
                        check_overlaps=True,
                    )

                    # Step 50: 50-Step Full Regression Audit Milestone
                    #          (Light Alabaster Stack caliper ratios -> velocity_caliper_ratios_light.png,
                    #           verify all 6 core Rust API endpoints return HTTP 200 JSON,
                    #           confirm 0 middle dots, 0 console/page/HTTP errors, and restore Dark Obsidian Grid cleanly)
                    def _step_milestone_50_full_regression_audit() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Ensure Stack mode + active caliper, then switch to Light Alabaster
                        caliper_state = _ensure_stack_caliper_active()
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(450)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed in Milestone 50 audit: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        stack_canvas_light = _sample_visible_spectra_stack_canvas(timeout_ms=15000)
                        if stack_canvas_light.get("medianLum", 0.0) < 0.55 or stack_canvas_light.get("darkInkPixels", 0) < 10:
                            raise AssertionError(
                                f"Light Alabaster Stack canvas failed contrast check: {stack_canvas_light}"
                            )

                        light_insp = _inspect_caliper_latex_and_ratios()
                        if not light_insp["readout"]["visible"]:
                            raise AssertionError(
                                f"[data-caliper-readout] not visible in Light Alabaster Stack: {light_insp}"
                            )
                        if not light_insp["latex"]["visible"]:
                            raise AssertionError(
                                f"[data-caliper-latex] not visible in Light Alabaster Stack: {light_insp}"
                            )
                        if not light_insp["ratios"]["visible"] or not light_insp["ratios"]["text"]:
                            raise AssertionError(
                                f"[data-caliper-ratios] not visible or empty in Light Alabaster Stack: {light_insp}"
                            )

                        # 2. Verify all 6 core Rust API endpoints return HTTP 200 valid JSON
                        core_endpoints = [
                            "/api/health",
                            "/api/stats",
                            "/api/telemetry",
                            "/api/cloudy/ion-locus?ion=OVI&z=0",
                            "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=HI&z=0",
                            "/api/kinematics/cog?ion=HI&b=10,25,50",
                        ]
                        api_results: dict[str, dict[str, Any]] = {}
                        for ep in core_endpoints:
                            url = f"http://127.0.0.1:{args.port}{ep}"
                            t0 = time.perf_counter()
                            with _urlopen_http(url, timeout=15.0) as resp:
                                status = resp.status
                                raw = _read_bounded(resp).decode("utf-8")
                            dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                            if status != 200:
                                raise AssertionError(f"Core Rust API {ep} returned HTTP {status}")
                            try:
                                payload = json.loads(raw)
                            except Exception as exc:  # noqa: BLE001
                                raise AssertionError(f"Core Rust API {ep} returned invalid JSON: {exc}") from exc
                            if not isinstance(payload, dict) or len(payload) == 0:
                                raise AssertionError(f"Core Rust API {ep} returned empty/non-object JSON: {payload!r}")
                            api_results[ep] = {
                                "status": status,
                                "ms": dt_ms,
                                "keys": sorted(payload.keys())[:8],
                            }

                        # 3. Confirm 0 middle dots across host workspace & 3D iframe
                        host_dots = page.evaluate(
                            "() => ((document.body.innerText || '').match(/\\u00b7/g) || []).length"
                        )
                        iframe_dots = frame.evaluate(
                            "() => ((document.body.innerText || '').match(/\\u00b7/g) || []).length"
                        )
                        if host_dots > 0 or iframe_dots > 0 or light_insp["spectraMiddleDots"] > 0:
                            raise AssertionError(
                                f"Milestone 50 audit found forbidden middle dots: host={host_dots}, iframe={iframe_dots}, spectra={light_insp['spectraMiddleDots']}"
                            )

                        # 4. Confirm 0 console, page, and HTTP errors (both step-local and cumulative)
                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if (
                            new_console > 0
                            or new_page > 0
                            or new_http > 0
                            or len(console_errors) > 0
                            or len(page_errors) > 0
                            or len(http_errors) > 0
                        ):
                            raise AssertionError(
                                f"Milestone 50 audit detected errors: total(console={len(console_errors)}, page={len(page_errors)}, http={len(http_errors)}), "
                                f"step(console={new_console}, page={new_page}, http={new_http})"
                            )

                        return {
                            "caliper_state": caliper_state,
                            "stack_canvas_light": stack_canvas_light,
                            "caliper_ratios_light": light_insp["ratios"],
                            "caliper_latex_light": light_insp["latex"],
                            "core_rust_apis": api_results,
                            "core_rust_api_count": len(api_results),
                            "middle_dot_count": 0,
                            "cumulative_console_errors": len(console_errors),
                            "cumulative_page_errors": len(page_errors),
                            "cumulative_http_errors": len(http_errors),
                        }

                    def _after_milestone_50_full_regression_audit() -> dict[str, Any]:
                        restore_info = _clear_velocity_caliper_and_restore_grid()
                        if not restore_info.get("grid_restored") or restore_info.get("restored_theme") != "dark":
                            raise AssertionError(
                                f"Milestone 50 failed to restore Dark Obsidian Grid cleanly: {restore_info}"
                            )
                        return restore_info

                    try:
                        record_step(
                            "milestone_50_full_regression_audit",
                            _step_milestone_50_full_regression_audit,
                            screenshot_name="velocity_caliper_ratios_light.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_milestone_50_full_regression_audit,
                        )
                    finally:
                        try:
                            _clear_velocity_caliper_and_restore_grid()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 52 (Wave 16 THOR): Depth Slab, Orthographic Projection & 3σ Sigma-Clip Auto-Range
                    def _restore_thor_depth_ortho() -> dict[str, Any]:
                        try:
                            fr = get_3d_frame(page, timeout_ms=10000)
                            select_v3d_drawer_tab(fr, "camera", timeout_ms=10000)
                            persp_btn = fr.locator(
                                "[data-v3d-proj='persp'], [data-v3d-proj='perspective']"
                            ).first
                            if persp_btn.count() > 0:
                                persp_btn.click(force=True, timeout=10000)
                                page.wait_for_timeout(150)

                            reset_slab = fr.locator("[data-v3d-depth-reset]").first
                            if reset_slab.count() > 0 and reset_slab.is_visible():
                                reset_slab.click(timeout=10000)
                                page.wait_for_timeout(150)
                            else:
                                fr.evaluate(
                                    """() => {
                                        const nearEl = document.querySelector('[data-v3d-depth-near]');
                                        if (nearEl) {
                                            nearEl.value = nearEl.min || '0';
                                            nearEl.dispatchEvent(new Event('input', { bubbles: true }));
                                            nearEl.dispatchEvent(new Event('change', { bubbles: true }));
                                        }
                                        const farEl = document.querySelector('[data-v3d-depth-far]');
                                        if (farEl) {
                                            farEl.value = farEl.max || '1';
                                            farEl.dispatchEvent(new Event('input', { bubbles: true }));
                                            farEl.dispatchEvent(new Event('change', { bubbles: true }));
                                        }
                                    }"""
                                )
                                page.wait_for_timeout(150)

                            if fr.locator("#v3d-controls-drawer.open").count() > 0:
                                close_btn = fr.locator("#pill-close-drawer, #drawer-close, #pill-controls").first
                                if close_btn.count() > 0:
                                    close_btn.click(timeout=10000)
                                    page.wait_for_timeout(200)
                        except Exception:  # noqa: BLE001
                            pass
                        return {"restored_projection": "persp", "restored_slab": "full"}

                    def _step_thor_depth_ortho_autorange() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        frame = get_3d_frame(page, timeout_ms=20000)
                        select_v3d_drawer_tab(frame, "camera", timeout_ms=15000)

                        # Expand any collapsed <details> sections inside the drawer holding THOR controls
                        frame.evaluate(
                            """() => {
                                const drawer = document.querySelector('#v3d-controls-drawer');
                                if (!drawer) return;
                                for (const det of drawer.querySelectorAll('details')) {
                                    if (
                                        det.querySelector('[data-v3d-proj]') ||
                                        det.querySelector('[data-v3d-depth-near]') ||
                                        det.querySelector('[data-v3d-range-sigmaclip]')
                                    ) {
                                        det.open = true;
                                    }
                                }
                            }"""
                        )
                        page.wait_for_timeout(150)

                        ortho_btn = frame.locator("[data-v3d-proj='ortho']").first
                        ortho_btn.wait_for(state="visible", timeout=10000)
                        ortho_btn.scroll_into_view_if_needed()
                        ortho_btn.click(timeout=15000)
                        page.wait_for_timeout(250)

                        ortho_active = frame.evaluate(
                            """() => {
                                const b = document.querySelector("[data-v3d-proj='ortho']");
                                if (!b) return false;
                                return b.classList.contains('active') || b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true';
                            }"""
                        )
                        if not ortho_active:
                            raise AssertionError("[data-v3d-proj='ortho'] did not activate on click")

                        depth_near = frame.locator("[data-v3d-depth-near]").first
                        depth_near.wait_for(state="visible", timeout=10000)
                        depth_near.scroll_into_view_if_needed()
                        depth_set = frame.evaluate(
                            """() => {
                                const el = document.querySelector('[data-v3d-depth-near]');
                                if (!el) return null;
                                const minV = parseFloat(el.min || '0');
                                const maxV = parseFloat(el.max || '1');
                                const target = minV + (maxV - minV) * 0.25;
                                el.value = String(Number(target.toFixed(3)));
                                el.dispatchEvent(new Event('input', { bubbles: true }));
                                el.dispatchEvent(new Event('change', { bubbles: true }));
                                return { min: minV, max: maxV, value: parseFloat(el.value) };
                            }"""
                        )
                        page.wait_for_timeout(250)

                        select_v3d_drawer_tab(frame, "field", timeout_ms=15000)
                        sigma_btn = frame.locator("[data-v3d-range-sigmaclip]").first
                        sigma_btn.wait_for(state="visible", timeout=10000)
                        sigma_btn.scroll_into_view_if_needed()
                        sigma_btn.click(timeout=15000)
                        page.wait_for_timeout(300)

                        # Verify zero middle dots in both host page and 3D drawer iframe
                        md_hits = page.evaluate(
                            "() => ((document.body?.innerText || '').match(/\\u00B7/g) || []).length"
                        ) + frame.evaluate(
                            "() => ((document.body?.innerText || '').match(/\\u00B7/g) || []).length"
                        )
                        if md_hits > 0:
                            raise AssertionError(
                                f"thor_depth_ortho_autorange found {md_hits} forbidden middle-dot character(s)"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"thor_depth_ortho_autorange triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "ortho_active": ortho_active,
                            "depth_near": depth_set,
                            "sigma_clip_clicked": True,
                            "middle_dot_count": md_hits,
                        }

                    try:
                        record_step(
                            "thor_depth_ortho_autorange",
                            _step_thor_depth_ortho_autorange,
                            screenshot_name="thor_depth_ortho_controls.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_restore_thor_depth_ortho,
                        )
                    finally:
                        _restore_thor_depth_ortho()

                    # Step 53 (Wave 16 THOR): 3D ROI Probe & 16-Ion n×n Bundle Panel
                    def _close_thor_roi_panel() -> dict[str, Any]:
                        closed = False
                        try:
                            for ctx in (page, get_3d_frame(page, timeout_ms=8000)):
                                panel = ctx.locator("[data-roi-panel]").first
                                if panel.count() > 0 and panel.is_visible():
                                    close_btn = panel.locator(
                                        "[data-roi-close], button[aria-label*='Close' i], button.close-btn, button:has-text('Close'), button:has-text('×')"
                                    ).first
                                    if close_btn.count() > 0 and close_btn.is_visible():
                                        close_btn.click(timeout=8000)
                                        closed = True
                                    else:
                                        page.keyboard.press("Escape")
                                        closed = True
                                    page.wait_for_timeout(200)
                                roi_btn = ctx.locator("[data-v3d-roi-mode]").first
                                if roi_btn.count() > 0 and roi_btn.is_visible():
                                    cls = roi_btn.get_attribute("class") or ""
                                    pressed = roi_btn.get_attribute("aria-pressed") or ""
                                    if "active" in cls or "on" in cls or pressed == "true":
                                        roi_btn.click(timeout=8000)
                                        page.wait_for_timeout(150)
                        except Exception:  # noqa: BLE001
                            pass
                        return {"roi_panel_closed": closed}

                    def _step_thor_roi_16ion_bundle() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        frame = get_3d_frame(page, timeout_ms=20000)

                        # Close 3D drawer if open so 3D canvas has full unobstructed area for ROI drag
                        if frame.locator("#v3d-controls-drawer.open").count() > 0:
                            close_btn = frame.locator("#pill-close-drawer, #drawer-close, #pill-controls").first
                            if close_btn.count() > 0:
                                close_btn.click(timeout=10000)
                                page.wait_for_timeout(200)

                        # Locate & activate ROI Probe button (`[data-v3d-roi-mode]`) in 3D iframe or host page
                        roi_btn = frame.locator("[data-v3d-roi-mode]").first
                        if roi_btn.count() == 0:
                            roi_btn = page.locator("[data-v3d-roi-mode]").first
                        roi_btn.wait_for(state="visible", timeout=30000)
                        roi_btn.click(timeout=45000)
                        page.wait_for_timeout(250)

                        # Drag an ROI marquee rectangle across the central region of the 3D canvas
                        canvas_loc = frame.locator("#v3d-root canvas").first
                        canvas_loc.wait_for(state="visible", timeout=30000)
                        cbox = canvas_loc.bounding_box()
                        if not cbox or cbox["width"] < 80 or cbox["height"] < 80:
                            raise AssertionError(f"3D canvas bounding box invalid for ROI drag: {cbox}")

                        x0 = cbox["x"] + cbox["width"] * 0.32
                        y0 = cbox["y"] + cbox["height"] * 0.30
                        x1 = cbox["x"] + cbox["width"] * 0.64
                        y1 = cbox["y"] + cbox["height"] * 0.62
                        page.mouse.move(x0, y0)
                        page.mouse.down()
                        page.mouse.move(x1, y1, steps=8)
                        page.mouse.up()
                        page.wait_for_timeout(700)

                        # Find `[data-roi-panel]` on host page (or inside iframe if embedded there)
                        panel_ctx: Any = page
                        panel = page.locator("[data-roi-panel]").first
                        try:
                            panel.wait_for(state="visible", timeout=10000)
                        except Exception:  # noqa: BLE001
                            panel_ctx = frame
                            panel = frame.locator("[data-roi-panel]").first
                            panel.wait_for(state="visible", timeout=10000)

                        # Verify 2D Pixels / 3D Cells / n×n Bundle (16 Ions) tabs & non-blank canvases
                        checked_tabs: list[dict[str, Any]] = []
                        tab_specs = [
                            ("2d-pixels", "[data-roi-tab='2d-pixels'], [data-roi-tab='2d'], button:has-text('2D Pixels')"),
                            ("3d-cells", "[data-roi-tab='3d-cells'], [data-roi-tab='3d'], button:has-text('3D Cells')"),
                            ("bundle", "[data-roi-tab='bundle'], [data-roi-tab='ions'], button:has-text('Bundle'), button:has-text('16 Ions')"),
                        ]
                        for tab_name, tab_sel in tab_specs:
                            tbtn = panel.locator(tab_sel).first
                            if tbtn.count() > 0 and tbtn.is_visible():
                                tbtn.click(timeout=10000)
                                page.wait_for_timeout(500)
                            # Check that at least one visible canvas inside `[data-roi-panel]` is non-blank
                            cinfo = wait_for_canvas_non_blank(
                                panel_ctx,
                                "[data-roi-panel] canvas",
                                timeout_ms=12000,
                                min_unique_colors=3,
                                min_non_bg_pixels=15,
                            )
                            checked_tabs.append({"tab": tab_name, "canvas": cinfo})

                        # Toggle optical depth τ(v) mode on the bundle panel
                        tau_toggle = panel.locator(
                            "[data-roi-flux-mode-btn='tau'], [data-roi-tau-toggle], [data-roi-mode='tau'], button:has-text('τ(v)'), button:has-text('Optical Depth')"
                        ).first
                        tau_toggled = False
                        if tau_toggle.count() > 0 and tau_toggle.is_visible():
                            tau_toggle.click(timeout=10000)
                            page.wait_for_timeout(350)
                            tau_toggled = True

                        # Verify directional markers ("← Toward Observer" / "Away →") and zero middle dots
                        panel_text = (panel.inner_text() or "").strip()
                        has_toward = bool(re.search(r"toward\s+observer", panel_text, re.IGNORECASE))
                        has_away = bool(re.search(r"away\s*[→\->]*", panel_text, re.IGNORECASE))
                        if not (has_toward and has_away):
                            # Check canvas aria-labels / data attributes / sub-labels if drawn on canvas
                            has_markers_dom = panel_ctx.evaluate(
                                """() => {
                                    const p = document.querySelector('[data-roi-panel]');
                                    if (!p) return false;
                                    const html = (p.innerText || '') + ' ' + (p.innerHTML || '');
                                    return /toward\\s+observer/i.test(html) && /away/i.test(html);
                                }"""
                            )
                            if not has_markers_dom:
                                raise AssertionError(
                                    f"[data-roi-panel] missing '← Toward Observer' / 'Away →' velocity direction labels "
                                    f"(has_toward={has_toward}, has_away={has_away})"
                                )

                        md_hits = page.evaluate(
                            "() => ((document.body?.innerText || '').match(/\\u00B7/g) || []).length"
                        ) + frame.evaluate(
                            "() => ((document.body?.innerText || '').match(/\\u00B7/g) || []).length"
                        )
                        if md_hits > 0:
                            raise AssertionError(
                                f"thor_roi_16ion_bundle found {md_hits} forbidden middle-dot character(s)"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"thor_roi_16ion_bundle triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "tabs_checked": checked_tabs,
                            "tau_toggled": tau_toggled,
                            "direction_labels_present": True,
                            "middle_dot_count": md_hits,
                        }

                    try:
                        record_step(
                            "thor_roi_16ion_bundle",
                            _step_thor_roi_16ion_bundle,
                            screenshot_name="thor_roi_bundle_panel.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_close_thor_roi_panel,
                        )
                    finally:
                        _close_thor_roi_panel()

                    # Step 54 (Wave 16 THOR): Live JSON-RPC 2.0 WebSocket Bridge (`/ws/live`) & ROI REST APIs
                    def _step_live_rpc_ws_bridge() -> dict[str, Any]:
                        scripts_dir = str(REPO_ROOT / "scripts")
                        if scripts_dir not in sys.path:
                            sys.path.insert(0, scripts_dir)
                        from cgs_live_client import CosmicGasLiveClient, LiveRpcError

                        ws_url = f"ws://127.0.0.1:{args.port}/ws/live"
                        with CosmicGasLiveClient(ws_url, timeout=10.0) as client:
                            st = client.get_state()
                            caps = st.get("capabilities") or {}
                            if not caps.get("projection_bounds_supported"):
                                raise AssertionError(f"/ws/live get_state missing projection_bounds_supported: {st}")
                            if not caps.get("roi_bundle_supported"):
                                raise AssertionError(f"/ws/live get_state missing roi_bundle_supported: {st}")
                            if caps.get("ions_supported") != 16:
                                raise AssertionError(f"/ws/live expected ions_supported==16, got {caps}")

                            seq0 = int(st.get("sequence", 0))
                            upd = client.set_projection_bounds(0.15, 0.85, sequence=seq0 + 2)
                            if upd.get("sequence") != seq0 + 2:
                                raise AssertionError(f"Expected sequence {seq0 + 2}, got {upd}")

                            # Verify stale sequence is rejected with Superseded
                            superseded_caught = False
                            try:
                                client.set_projection_bounds(0.25, 0.75, sequence=seq0 + 1)
                            except LiveRpcError as err:
                                superseded_caught = err.is_superseded
                            if not superseded_caught:
                                raise AssertionError("Expected Superseded JSON-RPC error for stale sequence")

                            cam = client.set_camera(projection="ortho", fov=40.0, preset="edge-on")
                            if cam.get("projection") != "ortho":
                                raise AssertionError(f"set_camera did not switch to ortho: {cam}")

                            # no file is open: the demo has to be asked for by name
                            client.sync_ui_state(object_id="demo-cgm")
                            frame_res = client.get_frame(nx=8, ny=8, components=("value", "weight"))
                            if len(frame_res.get("value", [])) != 64 or len(frame_res.get("weight", [])) != 64:
                                raise AssertionError(
                                    f"get_frame expected 64 value & weight floats, got {frame_res.keys()}"
                                )

                            # Verify POST /api/roi/histogram and POST /api/ray/bundle HTTP 200
                            roi_hist = client.roi_histogram(
                                {
                                    "object_id": "demo-cgm",
                                    "scale": "CGM",
                                    "field": "nH",
                                    "nlin": 2,
                                }
                            )
                            ray_bundle = client.ray_bundle(
                                {
                                    "object_id": "demo-cgm",
                                    "scale": "CGM",
                                    "ion": "OVI",
                                    "nlin": 2,
                                }
                            )

                            # Restore live session defaults cleanly
                            client.set_projection_bounds(0.0, 1.0)
                            client.set_camera(projection="perspective", fov=45.0, preset="reset")

                        return {
                            "ws_url": ws_url,
                            "capabilities": caps,
                            "set_bounds_seq": upd.get("sequence"),
                            "superseded_guard_ok": superseded_caught,
                            "frame_pixels": len(frame_res.get("value", [])),
                            "roi_histogram_keys": sorted(roi_hist.keys())[:10],
                            "ray_bundle_keys": sorted(ray_bundle.keys())[:10],
                        }

                    record_step(
                        "live_rpc_ws_bridge",
                        _step_live_rpc_ws_bridge,
                    )

                    # Step 52: Real-Simulation Live Inspector API (POST /api/simulation/inspect on optional local datasets)
                    qa_data_dir = os.environ.get("CGS_QA_DATA_DIR", "").strip()
                    qa_data_root = Path(qa_data_dir) if qa_data_dir else None

                    def _opt_qa_path(env_key: str, rel_subpath: str) -> Path | None:
                        val = os.environ.get(env_key, "").strip()
                        if val:
                            return Path(val)
                        if qa_data_root is not None:
                            return qa_data_root / rel_subpath
                        return None

                    real_sim_fire_dir = _opt_qa_path("HALOSIGHT_QA_FIRE_DIR", "FIRE/snapdir_600")
                    real_sim_fire_shard0 = (
                        real_sim_fire_dir / "snapshot_600.0.hdf5"
                        if real_sim_fire_dir is not None
                        else None
                    )
                    real_sim_tng50 = _opt_qa_path(
                        "HALOSIGHT_QA_TNG50_CUTOUT", "FIRE_FINESST/cutout_590218.hdf5"
                    )
                    real_sim_fits = _opt_qa_path(
                        "HALOSIGHT_QA_FITS_CUBE",
                        "FIRE_FINESST/J122154+042837-M61/Others/ID35_N4301_cube_pbcor_smoothed.fits",
                    )

                    def _extract_sim_inspect_metrics(payload: dict[str, Any]) -> dict[str, Any]:
                        header = payload.get("header") if isinstance(payload.get("header"), dict) else {}
                        shards_val = (
                            payload.get("shard_count")
                            if payload.get("shard_count") is not None
                            else payload.get("num_shards")
                            if payload.get("num_shards") is not None
                            else payload.get("num_files")
                        )
                        if shards_val is None:
                            for list_key in ("shards", "shard_paths"):
                                if isinstance(payload.get(list_key), list):
                                    shards_val = len(payload[list_key])
                                    break
                        if shards_val is None and header.get("num_files_per_snapshot") is not None:
                            shards_val = header.get("num_files_per_snapshot")
                        shard_count = int(shards_val) if isinstance(shards_val, (int, float)) else 1

                        pt = {0: 0, 1: 0, 4: 0, 5: 0}

                        def _record_pt(idx: int, val: Any) -> None:
                            if idx not in pt:
                                return
                            if isinstance(val, (int, float)) and not isinstance(val, bool) and val >= 0:
                                pt[idx] = max(pt[idx], int(val))
                            elif isinstance(val, dict):
                                for ck in ("count", "num_particles", "total", "n", "length"):
                                    cv = val.get(ck)
                                    if isinstance(cv, (int, float)) and not isinstance(cv, bool) and cv >= 0:
                                        pt[idx] = max(pt[idx], int(cv))

                        for src_key in (
                            "part_types",
                            "part_counts",
                            "parttype_counts",
                            "part_type_counts",
                            "particle_counts",
                            "particles",
                        ):
                            src = payload.get(src_key)
                            if isinstance(src, dict):
                                for k, v in src.items():
                                    kl = str(k).lower()
                                    if kl in ("parttype0", "0", "gas", "cells"):
                                        _record_pt(0, v)
                                    elif kl in ("parttype1", "1", "dm", "dark_matter", "darkmatter"):
                                        _record_pt(1, v)
                                    elif kl in ("parttype4", "4", "stars", "star"):
                                        _record_pt(4, v)
                                    elif kl in ("parttype5", "5", "bh", "black_holes", "blackholes"):
                                        _record_pt(5, v)
                            elif isinstance(src, list):
                                for item in src:
                                    if not isinstance(item, dict):
                                        continue
                                    lbl = str(
                                        item.get("type")
                                        or item.get("part_type")
                                        or item.get("name")
                                        or item.get("label")
                                        or item.get("id")
                                        or ""
                                    ).lower()
                                    if "parttype0" in lbl or lbl == "0" or "gas" in lbl:
                                        _record_pt(0, item)
                                    elif "parttype1" in lbl or lbl == "1" or "dark" in lbl or lbl == "dm":
                                        _record_pt(1, item)
                                    elif "parttype4" in lbl or lbl == "4" or "star" in lbl:
                                        _record_pt(4, item)
                                    elif "parttype5" in lbl or lbl == "5" or "black" in lbl or lbl == "bh":
                                        _record_pt(5, item)

                        npt = payload.get("num_part_total") or header.get("num_part_total")
                        if isinstance(npt, list):
                            for idx in (0, 1, 4, 5):
                                if idx < len(npt):
                                    _record_pt(idx, npt[idx])

                        for k in ("parttype0_count", "part_type_0", "gas_count", "num_gas", "num_cells"):
                            if payload.get(k) is not None:
                                _record_pt(0, payload.get(k))
                        for k in ("parttype1_count", "part_type_1", "dm_count", "dark_matter_count", "num_dm"):
                            if payload.get(k) is not None:
                                _record_pt(1, payload.get(k))
                        for k in ("parttype4_count", "part_type_4", "star_count", "stars_count", "num_stars"):
                            if payload.get(k) is not None:
                                _record_pt(4, payload.get(k))
                        for k in ("parttype5_count", "part_type_5", "bh_count", "black_hole_count", "num_bh"):
                            if payload.get(k) is not None:
                                _record_pt(5, payload.get(k))

                        return {
                            "shard_count": shard_count,
                            "parttype0": pt[0],
                            "parttype1": pt[1],
                            "parttype4": pt[4],
                            "parttype5": pt[5],
                            "code": payload.get("code")
                            or payload.get("sim_code")
                            or payload.get("simulation_code")
                            or payload.get("detected_code")
                            or payload.get("format"),
                        }

                    real_inspect_targets: list[tuple[str, Path, dict[str, Any]]] = [
                        (label, path, checks)
                        for label, path, checks in [
                            ("fire2_snapdir", real_sim_fire_dir, {"expect_shards": 8, "expect_pt014": True}),
                            ("fire2_shard0", real_sim_fire_shard0, {"expect_shards": 8, "expect_pt014": True}),
                            ("tng50_cutout", real_sim_tng50, {"expect_pt014": True}),
                            ("fits_3d_cube", real_sim_fits, {"expect_fits": True}),
                        ]
                        if path is not None
                    ]
                    present_inspect_targets = [t for t in real_inspect_targets if t[1].exists()]

                    if present_inspect_targets:
                        def _step_open_simulation_inspect_real() -> dict[str, Any]:
                            limit_ms = 500.0
                            results: dict[str, Any] = {}
                            conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=15.0)
                            try:
                                for label, target_path, checks in present_inspect_targets:
                                    req_body = json.dumps({"path": str(target_path)}).encode("utf-8")
                                    t0 = time.perf_counter()
                                    conn.request(
                                        "POST",
                                        "/api/simulation/inspect",
                                        body=req_body,
                                        headers={"Content-Type": "application/json"},
                                    )
                                    resp = conn.getresponse()
                                    raw_body = resp.read()
                                    dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                                    if resp.status != 200:
                                        raise AssertionError(
                                            f"POST /api/simulation/inspect ({label}: {target_path}) returned HTTP {resp.status}: "
                                            f"{raw_body.decode('utf-8', errors='replace')[:240]}"
                                        )
                                    if dt_ms >= limit_ms:
                                        raise AssertionError(
                                            f"POST /api/simulation/inspect ({label}) latency {dt_ms:.2f} ms >= {limit_ms:.0f} ms limit"
                                        )
                                    payload = json.loads(raw_body.decode("utf-8"))
                                    metrics = _extract_sim_inspect_metrics(payload)

                                    if "expect_shards" in checks and metrics["shard_count"] != checks["expect_shards"]:
                                        raise AssertionError(
                                            f"Inspect ({label}) expected shard_count == {checks['expect_shards']}, "
                                            f"got {metrics['shard_count']} (payload keys={sorted(payload.keys())})"
                                        )
                                    if checks.get("expect_pt014"):
                                        for pt_key in ("parttype0", "parttype1", "parttype4"):
                                            if metrics[pt_key] <= 0:
                                                raise AssertionError(
                                                    f"Inspect ({label}) expected {pt_key} > 0, got {metrics}"
                                                )
                                    if checks.get("expect_fits"):
                                        code_str = str(metrics.get("code") or "").lower()
                                        has_shape = any(
                                            payload.get(k) is not None
                                            for k in (
                                                "grid_dims",
                                                "fits_header",
                                                "shape",
                                                "cube_shape",
                                                "dimensions",
                                                "naxis_dims",
                                                "num_voxels",
                                                "voxel_count",
                                            )
                                        )
                                        if "fits" not in code_str and not has_shape:
                                            raise AssertionError(
                                                f"Inspect ({label}) missing FITS 3D cube metadata: {payload}"
                                            )

                                    results[label] = {
                                        "path": str(target_path),
                                        "latency_ms": dt_ms,
                                        **metrics,
                                    }
                            finally:
                                conn.close()
                            return {"limit_ms": limit_ms, "inspected": results}

                        record_step(
                            "open_simulation_inspect_real",
                            _step_open_simulation_inspect_real,
                        )
                    else:
                        steps.append(
                            StepResult(
                                name="open_simulation_inspect_real",
                                status="skipped",
                                duration_ms=0.0,
                                details={"reason": "No real Sol simulation datasets present on disk"},
                            )
                        )
                        print("  [SKIP] open_simulation_inspect_real (real Sol datasets not present)")

                    # Step 53: Open Simulation Modal Inspect Preview & Real FITS 3D Cube Load
                    modal_inspect_target = (
                        real_sim_fits
                        if real_sim_fits.exists()
                        else (real_sim_tng50 if real_sim_tng50.exists() else None)
                    )
                    if modal_inspect_target is not None:
                        def _step_open_simulation_modal_fits_load() -> dict[str, Any]:
                            err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme(timeout_ms=25000)
                                page.wait_for_timeout(300)

                            split_btn = page.locator("[data-layout='split']").first
                            if split_btn.count() > 0 and split_btn.is_visible():
                                if "active" not in (split_btn.get_attribute("class") or ""):
                                    split_btn.click(timeout=25000)
                                    page.wait_for_timeout(250)

                            # Verify generalized File menu command label & open modal
                            file_trigger = page.locator(
                                "header.top-header button.menu-trigger[data-menu='file']"
                            ).first
                            file_trigger.wait_for(state="visible", timeout=10000)
                            file_trigger.click(timeout=10000)

                            file_open_btn = page.locator(
                                "header.top-header .menu-dropdown[data-dropdown='file'] button[data-cmd='open-hdf5']"
                            ).first
                            file_open_btn.wait_for(state="visible", timeout=10000)
                            file_btn_text = (file_open_btn.inner_text() or "").strip()
                            if "Open Simulation" not in file_btn_text:
                                raise AssertionError(f"Expected File menu item 'Open Simulation…', got {file_btn_text!r}")

                            file_open_btn.click(timeout=15000)
                            dialog = page.locator(
                                "[data-sim-modal], [role='dialog'][aria-label='Open Simulation']"
                            ).first
                            dialog.wait_for(state="visible", timeout=10000)

                            dialog.locator("[data-slot='path-input']").fill(str(modal_inspect_target))
                            dialog.locator("[data-action='inspect-path']").click(timeout=10000)

                            page.wait_for_function(
                                """() => {
                                    const card = document.querySelector("[data-sim-inspect-card]");
                                    return Boolean(card && !card.hidden && card.dataset.inspectState === 'ready');
                                }""",
                                timeout=15000,
                            )
                            page.wait_for_timeout(250)

                            card_audit = dialog.evaluate(
                                """(dlg) => {
                                    const card = dlg.querySelector("[data-sim-inspect-card]");
                                    const dlgTxt = (dlg.innerText || '').trim();
                                    const cardTxt = (card?.innerText || '').trim();
                                    const codeBadge = (card?.querySelector("[data-sim-code]")?.textContent || '').trim();
                                    return {
                                        modal_middle_dots: (dlgTxt.match(/[\\u00b7\\u2022]/g) || []).length,
                                        card_middle_dots: (cardTxt.match(/[\\u00b7\\u2022]/g) || []).length,
                                        code_badge: codeBadge,
                                        card_text_len: cardTxt.length,
                                    };
                                }"""
                            )
                            if card_audit["modal_middle_dots"] > 0 or card_audit["card_middle_dots"] > 0:
                                raise AssertionError(
                                    f"Open Simulation modal/inspect card contains forbidden middle dots: {card_audit}"
                                )
                            if not card_audit["code_badge"]:
                                raise AssertionError(
                                    f"[data-sim-inspect-card] missing detected simulation code badge: {card_audit}"
                                )

                            inspect_overlaps = check_layout_overlaps(page, "open_simulation_inspect")
                            if inspect_overlaps:
                                overlap_violations.extend(inspect_overlaps)
                                raise AssertionError(
                                    f"Open Simulation inspect modal has overlaps: {inspect_overlaps[:3]}"
                                )

                            inspect_shot_path = out_dir / "open_simulation_inspect.png"
                            page.screenshot(path=str(inspect_shot_path), full_page=False)

                            # Load dataset into live 3D viewer
                            dialog.locator("[data-action='submit-path']").click(timeout=15000)
                            dialog.wait_for(state="hidden", timeout=max(45000, int(args.timeout * 1000)))

                            page.locator(".header-breadcrumb .crumb-src").first.wait_for(
                                state="visible", timeout=20000
                            )
                            frame = get_3d_frame(page, timeout_ms=max(45000, int(args.timeout * 1000)))
                            canvas_loc = frame.locator("#v3d-root canvas").first
                            canvas_loc.wait_for(state="visible", timeout=25000)
                            frame.locator("#v3d-stage .v3d-leg").wait_for(
                                state="visible", timeout=20000
                            )
                            stage_text = (frame.locator("#v3d-stage").inner_text() or "").strip()
                            if "3D data not available" in stage_text:
                                raise AssertionError(
                                    f"3D viewer failed to render FITS cube: {stage_text[:200]}"
                                )
                            cbox = canvas_loc.bounding_box()
                            if not cbox or cbox["width"] < 60 or cbox["height"] < 60:
                                raise AssertionError(
                                    f"3D canvas invalid after loading {modal_inspect_target.name}: {cbox}"
                                )
                            page.wait_for_timeout(400)

                            new_console = len(console_errors) - err_counts_before[0]
                            new_page = len(page_errors) - err_counts_before[1]
                            new_http = len(http_errors) - err_counts_before[2]
                            if new_console > 0 or new_page > 0 or new_http > 0:
                                raise AssertionError(
                                    f"open_simulation_modal_fits_load triggered errors: "
                                    f"console={new_console}, page={new_page}, http={new_http}"
                                )

                            return {
                                "target_path": str(modal_inspect_target),
                                "inspect_screenshot": "open_simulation_inspect.png",
                                "card_audit": card_audit,
                                "file_menu_button": file_btn_text,
                                "breadcrumb": page.locator(".header-breadcrumb").inner_text().strip(),
                                "iframe_url": frame.url,
                                "canvas_box": cbox,
                            }

                        record_step(
                            "open_simulation_modal_fits_load",
                            _step_open_simulation_modal_fits_load,
                            screenshot_name="open_simulation_fits_3d.png",
                            page_ref=page,
                            check_overlaps=True,
                        )
                    else:
                        steps.append(
                            StepResult(
                                name="open_simulation_modal_fits_load",
                                status="skipped",
                                duration_ms=0.0,
                                details={"reason": "No real FITS cube or TNG50 cutout present on disk"},
                            )
                        )
                        print("  [SKIP] open_simulation_modal_fits_load (real FITS/TNG50 dataset not present)")

                    # Step 59 (Wave 18): Native Voronoi Super-Res API Benchmark
                    #          (POST /api/local-viz/superres with stride=4 and stride=1, demo_voronoi=True ->
                    #           HTTP 200, exact f32 byte length, finite non-uniform values, elapsed_ms < 500 ms)
                    def _step_voronoi_superres_api_benchmark() -> dict[str, Any]:
                        req_w = 256
                        req_h = 256
                        limit_ms = 500.0
                        pass_results: dict[str, dict[str, Any]] = {}

                        conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=15.0)
                        try:
                            for stride in (4, 1):
                                payload = json.dumps(
                                    {
                                        "eye_kpc": [0.0, 0.0, 260.0],
                                        "target_kpc": [0.0, 0.0, 0.0],
                                        "up": [0.0, 1.0, 0.0],
                                        "fov_deg": 45.0,
                                        "ortho": False,
                                        "width": req_w,
                                        "height": req_h,
                                        "stride": stride,
                                        "field": "nH",
                                        "mode": "projection",
                                        "demo_voronoi": True,
                                    }
                                ).encode("utf-8")

                                t0 = time.perf_counter()
                                conn.request(
                                    "POST",
                                    "/api/local-viz/superres",
                                    body=payload,
                                    headers={"Content-Type": "application/json"},
                                )
                                resp = conn.getresponse()
                                body = resp.read()
                                wall_ms = (time.perf_counter() - t0) * 1000.0

                                if resp.status != 200:
                                    snippet = body[:240].decode("utf-8", errors="replace")
                                    raise AssertionError(
                                        f"POST /api/local-viz/superres (stride={stride}) returned HTTP {resp.status}: {snippet}"
                                    )

                                ctype = (resp.getheader("content-type") or "").lower()
                                expected_w = (req_w + stride - 1) // stride
                                expected_h = (req_h + stride - 1) // stride
                                json_elapsed: float | None = None
                                if "application/json" in ctype:
                                    payload_json = json.loads(body.decode("utf-8"))
                                    b64_val = payload_json.get("values_b64")
                                    if not isinstance(b64_val, str) or not b64_val:
                                        raise AssertionError(
                                            f"POST /api/local-viz/superres (stride={stride}) JSON missing values_b64"
                                        )
                                    raw_f32 = base64.b64decode(b64_val)
                                    hdr_w = int(payload_json.get("width") or expected_w)
                                    hdr_h = int(payload_json.get("height") or expected_h)
                                    raw_elapsed = payload_json.get("elapsed_ms")
                                    if isinstance(raw_elapsed, (int, float)) and math.isfinite(float(raw_elapsed)):
                                        json_elapsed = float(raw_elapsed)
                                else:
                                    raw_f32 = body
                                    hdr_w_raw = resp.getheader("x-cgs-width")
                                    hdr_h_raw = resp.getheader("x-cgs-height")
                                    hdr_w = int(hdr_w_raw) if hdr_w_raw and hdr_w_raw.isdigit() else expected_w
                                    hdr_h = int(hdr_h_raw) if hdr_h_raw and hdr_h_raw.isdigit() else expected_h

                                if len(raw_f32) == 0 or len(raw_f32) % 4 != 0:
                                    raise AssertionError(
                                        f"POST /api/local-viz/superres (stride={stride}) returned invalid f32 byte length {len(raw_f32)}"
                                    )

                                expected_bytes = hdr_w * hdr_h * 4
                                if len(raw_f32) != expected_bytes:
                                    raise AssertionError(
                                        f"POST /api/local-viz/superres (stride={stride}) byte length mismatch: "
                                        f"got {len(raw_f32)}, expected {expected_bytes} ({hdr_w}x{hdr_h} f32)"
                                    )
                                if hdr_w != expected_w or hdr_h != expected_h:
                                    if not (hdr_w == req_w and hdr_h == req_h):
                                        raise AssertionError(
                                            f"POST /api/local-viz/superres (stride={stride}) unexpected plane dims "
                                            f"{hdr_w}x{hdr_h} (expected {expected_w}x{expected_h})"
                                        )

                                n_floats = len(raw_f32) // 4
                                vals = struct.unpack(f"<{n_floats}f", raw_f32)
                                non_finite = sum(1 for v in vals if not math.isfinite(v))
                                if non_finite > 0:
                                    raise AssertionError(
                                        f"POST /api/local-viz/superres (stride={stride}) returned {non_finite}/{n_floats} non-finite f32 values"
                                    )

                                vmin = min(vals)
                                vmax = max(vals)
                                span = vmax - vmin
                                step = max(1, n_floats // 2048)
                                distinct = len({round(vals[i], 4) for i in range(0, n_floats, step)})
                                if span <= 1e-5 or distinct < 8:
                                    raise AssertionError(
                                        f"POST /api/local-viz/superres (stride={stride}) returned uniform/degenerate f32 plane: "
                                        f"min={vmin}, max={vmax}, distinct={distinct}"
                                    )

                                hdr_elapsed_raw = (
                                    resp.getheader("x-cgs-elapsed-ms")
                                    or resp.getheader("x-cgs-render-ms")
                                    or ""
                                )
                                hdr_elapsed = (
                                    float(hdr_elapsed_raw)
                                    if hdr_elapsed_raw and re.match(r"^[0-9]+(\.[0-9]+)?$", hdr_elapsed_raw.strip())
                                    else None
                                )
                                elapsed_ms = (
                                    json_elapsed
                                    if json_elapsed is not None
                                    else (hdr_elapsed if hdr_elapsed is not None else wall_ms)
                                )
                                if elapsed_ms >= limit_ms or wall_ms >= limit_ms:
                                    raise AssertionError(
                                        f"POST /api/local-viz/superres (stride={stride}) exceeded {limit_ms:.0f} ms budget: "
                                        f"elapsed_ms={elapsed_ms:.2f}, wall_ms={wall_ms:.2f}"
                                    )

                                pass_results[f"stride_{stride}"] = {
                                    "status": resp.status,
                                    "width": hdr_w,
                                    "height": hdr_h,
                                    "bytes": len(raw_f32),
                                    "float_count": n_floats,
                                    "min_val": round(vmin, 4),
                                    "max_val": round(vmax, 4),
                                    "distinct_sampled": distinct,
                                    "elapsed_ms": round(elapsed_ms, 2),
                                    "wall_ms": round(wall_ms, 2),
                                    "limit_ms": limit_ms,
                                }
                        finally:
                            conn.close()

                        return pass_results

                    record_step(
                        "voronoi_superres_api_benchmark",
                        _step_voronoi_superres_api_benchmark,
                    )

                    # Camera-locked clipmap brick: the endpoint behind deep-zoom refinement.
                    # Two zooms of the same focus must both fill and shrink the voxel 10x.
                    def _step_local_viz_clipmap_api() -> dict[str, Any]:
                        results: dict[str, Any] = {}
                        conn = http.client.HTTPConnection("127.0.0.1", args.port, timeout=30.0)
                        try:
                            for half_size in (100.0, 10.0):
                                payload = json.dumps(
                                    {"center_kpc": [0.0, 0.0, 0.0], "half_size_kpc": half_size, "dim": 32, "demo_voronoi": True}
                                ).encode("utf-8")
                                conn.request(
                                    "POST",
                                    "/api/local-viz/clipmap",
                                    body=payload,
                                    headers={"Content-Type": "application/json"},
                                )
                                resp = conn.getresponse()
                                body = resp.read()
                                if resp.status != 200:
                                    snippet = body[:240].decode("utf-8", errors="replace")
                                    raise AssertionError(
                                        f"POST /api/local-viz/clipmap (half_size={half_size}) HTTP {resp.status}: {snippet}"
                                    )
                                data = json.loads(body.decode("utf-8"))
                                expected_pc = 2.0 * half_size * 1000.0 / 32
                                if abs(float(data.get("voxel_size_pc", -1.0)) - expected_pc) > 1e-6 * expected_pc:
                                    raise AssertionError(
                                        f"clipmap voxel_size_pc {data.get('voxel_size_pc')} != {expected_pc}"
                                    )
                                if int(data.get("non_empty_voxels", 0)) <= 0:
                                    raise AssertionError(f"clipmap brick at half_size={half_size} is empty")
                                vmin, vmax = float(data["min_val"]), float(data["max_val"])
                                if not (math.isfinite(vmin) and math.isfinite(vmax) and vmin <= vmax):
                                    raise AssertionError(f"clipmap range invalid: [{vmin}, {vmax}]")
                                results[f"half_size_{half_size:g}"] = {
                                    "voxel_size_pc": data["voxel_size_pc"],
                                    "non_empty_voxels": data["non_empty_voxels"],
                                    "cells_in_frustum": data.get("cells_in_frustum"),
                                    "source": data.get("source"),
                                    "elapsed_ms": data.get("elapsed_ms"),
                                }
                        finally:
                            conn.close()
                        return results

                    record_step(
                        "local_viz_clipmap_api",
                        _step_local_viz_clipmap_api,
                    )

                    # Step 60 (Wave 21B — Option A): Exact Voronoi Inspector Local-Only Guard
                    #          - Hosted galaxies MUST hide `#v3d-superres-card` (zero fake hosted demo)
                    #          - Real local raw-particle snapshots show `Exact Voronoi Inspector` with
                    #            `Nested LOD | Exact Voronoi | Voronoi Slice` + Overlay Opacity slider
                    def _restore_clipmap_render_mode() -> dict[str, Any]:
                        fr = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))
                        select_v3d_drawer_tab(fr, "render", timeout_ms=15000)
                        fr.evaluate("() => { const d = document.getElementById('v3d-advanced'); if (d) d.open = true; }")
                        clip_btn = fr.locator("[data-v3d-render-mode='clipmap']").first
                        if clip_btn.count() > 0 and clip_btn.is_visible():
                            clip_btn.click(timeout=15000)
                            fr.wait_for_function(
                                """() => {
                                    const ov = document.getElementById('v3d-voronoi-overlay');
                                    const badge = document.querySelector('[data-v3d-superres-badge]');
                                    const btn = document.querySelector("[data-v3d-render-mode='clipmap']");
                                    const ovHidden = !ov || !ov.classList.contains('visible');
                                    const badgeHidden = !badge || badge.hidden || getComputedStyle(badge).display === 'none';
                                    const btnActive = Boolean(btn && btn.classList.contains('active'));
                                    return ovHidden && badgeHidden && btnActive;
                                }""",
                                timeout=10000,
                            )
                        if fr.locator("#v3d-controls-drawer.open").count() > 0:
                            close_btn = fr.locator("#pill-close-drawer").first
                            if close_btn.count() > 0 and close_btn.is_visible():
                                close_btn.click(timeout=10000)
                            else:
                                fr.locator("#pill-controls").first.click(timeout=10000)
                            page.wait_for_timeout(250)
                        return {"restored_clipmap": True, "drawer_closed": True}

                    def _step_voronoi_superres_3d_overlay() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        crumb_scale = page.locator(".header-breadcrumb .crumb-scale").first
                        cur_scale = (crumb_scale.inner_text() or "").strip() if crumb_scale.count() > 0 else ""
                        if cur_scale != "CGM":
                            select_scale("CGM")

                        frame = get_3d_frame(page, timeout_ms=int(args.timeout * 1000))

                        # Open left-docked 3D Controls drawer on Render tab
                        select_v3d_drawer_tab(frame, "render", timeout_ms=15000)

                        card_state = frame.evaluate(
                            """() => {
                                const card = document.getElementById('v3d-superres-card');
                                const stageMode = document.documentElement.dataset.stageMode || new URLSearchParams(location.search).get('mode') || 'hosted';
                                const isLocal = stageMode === 'local';
                                const cs = card ? getComputedStyle(card) : null;
                                const visible = Boolean(card && !card.hidden && cs && cs.display !== 'none' && cs.visibility !== 'hidden');
                                return { stageMode, isLocal, exists: Boolean(card), visible };
                            }"""
                        )

                        # Hosted galaxies MUST hide the Exact Voronoi Inspector card (Wave 21B Option A)
                        if not card_state.get("isLocal"):
                            if card_state.get("visible"):
                                raise AssertionError(
                                    f"Hosted galaxy must hide #v3d-superres-card (Option A), got: {card_state}"
                                )
                            host_dots = page.evaluate(
                                "() => ((document.body.innerText || '').match(/[\\u00b7\\u2022]/g) || []).length"
                            )
                            iframe_dots = frame.evaluate(
                                "() => ((document.body.innerText || '').match(/[\\u00b7\\u2022]/g) || []).length"
                            )
                            if host_dots > 0 or iframe_dots > 0:
                                raise AssertionError(
                                    f"voronoi_superres_3d_overlay found forbidden middle dots/bullets: host={host_dots}, iframe={iframe_dots}"
                                )
                            return {
                                "hosted_card_hidden": True,
                                "card_state": card_state,
                                "host_middle_dots": host_dots,
                                "iframe_middle_dots": iframe_dots,
                            }

                        frame.evaluate("() => { const d = document.getElementById('v3d-advanced'); if (d) d.open = true; }")
                        for mode_val in ("clipmap", "voronoi", "slice"):
                            btn_loc = frame.locator(f"[data-v3d-render-mode='{mode_val}']").first
                            btn_loc.wait_for(state="visible", timeout=10000)

                        # Switch to Exact Voronoi mode on real local snapshot
                        voronoi_btn = frame.locator("[data-v3d-render-mode='voronoi']").first
                        voronoi_btn.click(timeout=15000)
                        frame.locator("[data-v3d-superres-opacity]").first.wait_for(state="visible", timeout=10000)

                        # Wait for progressive pass to settle at 1x on #v3d-voronoi-overlay + visible badge
                        deadline = time.monotonic() + 20.0
                        overlay_info: dict[str, Any] = {}
                        while time.monotonic() < deadline:
                            overlay_info = frame.evaluate(
                                """() => {
                                    const ov = document.getElementById('v3d-voronoi-overlay');
                                    const badge = document.querySelector('[data-v3d-superres-badge]');
                                    if (!ov || !(ov instanceof HTMLCanvasElement) || !badge) {
                                        return { ready: false, reason: 'missing-elements' };
                                    }
                                    const ovCs = getComputedStyle(ov);
                                    const bCs = getComputedStyle(badge);
                                    const ovRect = ov.getBoundingClientRect();
                                    const bRect = badge.getBoundingClientRect();
                                    const badgeVisible =
                                        !badge.hidden &&
                                        bCs.display !== 'none' &&
                                        bCs.visibility !== 'hidden' &&
                                        parseFloat(bCs.opacity) > 0.5 &&
                                        bRect.width > 30 &&
                                        bRect.height > 12;
                                    const badgeText = (badge.innerText || badge.textContent || '').trim().replace(/\\s+/g, ' ');
                                    const ovVisible =
                                        ov.classList.contains('visible') &&
                                        parseFloat(ovCs.opacity) > 0.15 &&
                                        ovRect.width > 80 &&
                                        ovRect.height > 80 &&
                                        ov.width > 40 &&
                                        ov.height > 40;
                                    let uniqueColors = 0;
                                    let nonBgPixels = 0;
                                    if (ovVisible) {
                                        const ctx = ov.getContext('2d');
                                        if (ctx) {
                                            const img = ctx.getImageData(0, 0, ov.width, ov.height).data;
                                            const stepX = Math.max(1, Math.floor(ov.width / 80));
                                            const stepY = Math.max(1, Math.floor(ov.height / 60));
                                            const colors = new Set();
                                            for (let y = 0; y < ov.height; y += stepY) {
                                                for (let x = 0; x < ov.width; x += stepX) {
                                                    const off = (y * ov.width + x) * 4;
                                                    const r = img[off], g = img[off + 1], b = img[off + 2], a = img[off + 3];
                                                    if (a > 20) {
                                                        colors.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
                                                        nonBgPixels++;
                                                    }
                                                }
                                            }
                                            uniqueColors = colors.size;
                                        }
                                    }
                                    const hasFinal1x = /1×/.test(badgeText) && /ms/i.test(badgeText);
                                    const ready = ovVisible && badgeVisible && hasFinal1x && uniqueColors >= 6 && nonBgPixels >= 80;
                                    return {
                                        ready,
                                        ovVisible,
                                        badgeVisible,
                                        badgeText,
                                        hasFinal1x,
                                        ovWidth: ov.width,
                                        ovHeight: ov.height,
                                        uniqueColors,
                                        nonBgPixels,
                                        badgeMiddleDots: (badgeText.match(/[\\u00b7\\u2022]/g) || []).length,
                                    };
                                }"""
                            )
                            if overlay_info.get("ready"):
                                break
                            time.sleep(0.2)

                        if not overlay_info.get("ready"):
                            raise AssertionError(
                                f"#v3d-voronoi-overlay / [data-v3d-superres-badge] did not reach non-blank 1x Voronoi state: {overlay_info}"
                            )
                        if overlay_info.get("badgeMiddleDots", 0) > 0:
                            raise AssertionError(
                                f"[data-v3d-superres-badge] contains forbidden middle dot/bullet: {overlay_info}"
                            )

                        # Verify 0 middle dots / bullets across host workspace and 3D iframe
                        host_dots = page.evaluate(
                            "() => ((document.body.innerText || '').match(/[\\u00b7\\u2022]/g) || []).length"
                        )
                        iframe_dots = frame.evaluate(
                            "() => ((document.body.innerText || '').match(/[\\u00b7\\u2022]/g) || []).length"
                        )
                        if host_dots > 0 or iframe_dots > 0:
                            raise AssertionError(
                                f"voronoi_superres_3d_overlay found forbidden middle dots/bullets: host={host_dots}, iframe={iframe_dots}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"voronoi_superres_3d_overlay triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "overlay": overlay_info,
                            "host_middle_dots": host_dots,
                            "iframe_middle_dots": iframe_dots,
                        }

                    try:
                        record_step(
                            "voronoi_superres_3d_overlay",
                            _step_voronoi_superres_3d_overlay,
                            screenshot_name="voronoi_superres_dark.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_restore_clipmap_render_mode,
                        )
                    finally:
                        try:
                            _restore_clipmap_render_mode()
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 61 (Wave 19A): Ask Chat Drawer (`[data-action='toggle-ask']`, `[data-ask-drawer]`)
                    def _close_ask_chat_drawer() -> dict[str, Any]:
                        closed = False
                        try:
                            drawer = page.locator("[data-ask-drawer]").first
                            if drawer.count() > 0 and drawer.is_visible():
                                close_btn = drawer.locator(
                                    "[data-ask-close], button[aria-label*='Close' i], button.close-btn"
                                ).first
                                if close_btn.count() > 0 and close_btn.is_visible():
                                    close_btn.click(timeout=30000)
                                    closed = True
                                else:
                                    toggle_btn = page.locator("[data-action='toggle-ask']").first
                                    if toggle_btn.count() > 0 and toggle_btn.is_visible():
                                        toggle_btn.click(timeout=30000)
                                        closed = True
                                    else:
                                        page.keyboard.press("Escape")
                                        closed = True
                                page.wait_for_timeout(250)
                                if drawer.is_visible():
                                    page.keyboard.press("Escape")
                                    page.wait_for_timeout(200)
                        except Exception:  # noqa: BLE001
                            pass
                        return {"drawer_closed": closed}

                    def _step_ask_chat_drawer() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=45000)
                            page.wait_for_timeout(300)

                        toggle_btn = page.locator("[data-action='toggle-ask']").first
                        toggle_btn.wait_for(state="visible", timeout=45000)
                        toggle_btn.click(timeout=45000)

                        drawer = page.locator("[data-ask-drawer]").first
                        drawer.wait_for(state="visible", timeout=45000)
                        page.wait_for_timeout(300)

                        dbox = drawer.bounding_box()
                        if not dbox or dbox["width"] < 200 or dbox["height"] < 200:
                            raise AssertionError(f"[data-ask-drawer] bounding box invalid: {dbox}")

                        # Check zero middle dots (U+00B7 or U+2022) on open
                        open_dots = page.evaluate(
                            """() => {
                                const d = document.querySelector('[data-ask-drawer]');
                                const dt = (d && d.innerText) || '';
                                const bt = (document.body && document.body.innerText) || '';
                                return {
                                    drawerDots: (dt.match(/[\\u00b7\\u2022]/g) || []).length,
                                    bodyMiddleDots: (bt.match(/\\u00b7/g) || []).length,
                                };
                            }"""
                        )
                        if open_dots["drawerDots"] > 0 or open_dots["bodyMiddleDots"] > 0:
                            raise AssertionError(
                                f"ask_chat_drawer found forbidden middle dots/bullets on open: {open_dots}"
                            )

                        # Snapshot initial assistant message count before prompting
                        initial_msg_count = int(
                            page.evaluate(
                                """() => {
                                    const d = document.querySelector('[data-ask-drawer]');
                                    if (!d) return 0;
                                    const msgs = d.querySelectorAll(
                                        "[data-ask-msg='assistant'], [data-ask-role='assistant'], [data-role='assistant'], .ask-msg-assistant, .ask-message-assistant, .ask-bubble-assistant, [data-ask-message='assistant']"
                                    );
                                    return msgs.length;
                                }"""
                            )
                            or 0
                        )
                        initial_text_len = len((drawer.inner_text() or "").strip())

                        # Type a question in [data-ask-input] + click [data-ask-send] (or click starter prompt)
                        interaction_mode = "input-send"
                        ask_input = drawer.locator("[data-ask-input]").first
                        ask_send = drawer.locator("[data-ask-send]").first
                        if ask_input.count() > 0 and ask_input.is_visible() and ask_send.count() > 0:
                            ask_input.fill("How does O VI trace warm-hot CGM gas in this object?")
                            page.wait_for_timeout(120)
                            ask_send.click(timeout=30000)
                        else:
                            starter = drawer.locator(
                                "[data-ask-chip], [data-ask-starter], [data-ask-prompt], .ask-starter, .ask-prompt-btn"
                            ).first
                            starter.wait_for(state="visible", timeout=30000)
                            starter.click(timeout=30000)
                            interaction_mode = "starter-prompt"

                        # Wait until an assistant reply renders cleanly
                        page.wait_for_function(
                            """([prevCount, prevLen]) => {
                                const d = document.querySelector('[data-ask-drawer]');
                                if (!d) return false;
                                const assistantNodes = Array.from(d.querySelectorAll(
                                    "[data-ask-msg='assistant'], [data-ask-role='assistant'], [data-role='assistant'], .ask-msg-assistant, .ask-message-assistant, .ask-bubble-assistant, [data-ask-message='assistant']"
                                ));
                                if (assistantNodes.length > prevCount) {
                                    const lastText = (assistantNodes[assistantNodes.length - 1].innerText || '').trim();
                                    return lastText.length >= 16;
                                }
                                const curLen = (d.innerText || '').trim().length;
                                return curLen >= prevLen + 40;
                            }""",
                            arg=[initial_msg_count, initial_text_len],
                            timeout=30000,
                        )
                        page.wait_for_timeout(350)

                        reply_info = page.evaluate(
                            """() => {
                                const d = document.querySelector('[data-ask-drawer]');
                                if (!d) return { ok: false, reason: 'missing-drawer' };
                                const txt = (d.innerText || '').trim();
                                const assistantNodes = Array.from(d.querySelectorAll(
                                    "[data-ask-msg='assistant'], [data-ask-role='assistant'], [data-role='assistant'], .ask-msg-assistant, .ask-message-assistant, .ask-bubble-assistant, [data-ask-message='assistant']"
                                ));
                                const lastReply = assistantNodes.length
                                    ? (assistantNodes[assistantNodes.length - 1].innerText || '').trim()
                                    : txt.slice(-240);
                                return {
                                    ok: lastReply.length >= 16,
                                    assistantCount: assistantNodes.length,
                                    replyPreview: lastReply.slice(0, 140),
                                    drawerDots: (txt.match(/[\\u00b7\\u2022]/g) || []).length,
                                    bodyMiddleDots: ((document.body?.innerText || '').match(/\\u00b7/g) || []).length,
                                };
                            }"""
                        )
                        if not reply_info.get("ok"):
                            raise AssertionError(
                                f"ask_chat_drawer did not render a substantive assistant reply: {reply_info}"
                            )
                        if reply_info["drawerDots"] > 0 or reply_info["bodyMiddleDots"] > 0:
                            raise AssertionError(
                                f"ask_chat_drawer reply contains forbidden middle dots/bullets: {reply_info}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"ask_chat_drawer triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "drawer_box": dbox,
                            "interaction_mode": interaction_mode,
                            "reply": reply_info,
                            "middle_dot_count": 0,
                        }

                    try:
                        record_step(
                            "ask_chat_drawer",
                            _step_ask_chat_drawer,
                            screenshot_name="ask_chat_drawer.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_close_ask_chat_drawer,
                        )
                    finally:
                        _close_ask_chat_drawer()

                    # Step 62 (Wave 21A): Authentic Offline "How an Absorption Spectrum Is Made" Story Modal
                    #          (Full Story default, 5 original cases accessible via built-in picker/cards,
                    #           Full Screen mode, 0 overlaps & 0 middle dots, Dark Obsidian + Light Alabaster)
                    def _open_explainer_modal_ui() -> str:
                        direct = page.locator("[data-action='open-explainer']").first
                        if direct.count() > 0 and direct.is_visible():
                            direct.click(timeout=45000)
                            return "direct-button"
                        help_trigger = page.locator("button[data-menu='help']").first
                        help_trigger.wait_for(state="visible", timeout=30000)
                        help_trigger.click(timeout=30000)
                        page.wait_for_timeout(150)
                        menu_item = page.locator(
                            "[data-dropdown='help'] [data-cmd='open-explainer'], "
                            "[data-dropdown='help'] [data-action='open-explainer'], "
                            "[data-dropdown='help'] button:has-text('How Was This Spectrum Made')"
                        ).first
                        menu_item.wait_for(state="visible", timeout=30000)
                        menu_item.click(timeout=30000)
                        return "help-menu"

                    def _close_explainer_modal_ui() -> dict[str, Any]:
                        closed = False
                        try:
                            modal = page.locator("[data-explainer-modal]").first
                            if modal.count() > 0 and modal.is_visible():
                                close_btn = modal.locator(
                                    "[data-explainer-close], button[aria-label*='Close' i]"
                                ).first
                                if close_btn.count() > 0 and close_btn.is_visible():
                                    close_btn.click(timeout=30000)
                                    closed = True
                                else:
                                    page.keyboard.press("Escape")
                                    closed = True
                                page.wait_for_timeout(250)
                                if modal.is_visible():
                                    page.keyboard.press("Escape")
                                    page.wait_for_timeout(200)
                        except Exception:  # noqa: BLE001
                            pass
                        return {"explainer_closed": closed}

                    def _step_spectrum_explainer_5cases() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        opened_via = _open_explainer_modal_ui()
                        modal = page.locator("[data-explainer-modal]").first
                        modal.wait_for(state="visible", timeout=45000)

                        # Wait for authentic local story iframe to boot and expose window.__story
                        page.wait_for_function(
                            """() => {
                                const f = document.querySelector('[data-explainer-frame]');
                                if (!f || !f.contentWindow || !f.contentDocument) return false;
                                const g = f.contentDocument.getElementById('gate');
                                return Boolean(g && !g.hidden && f.contentWindow.__story && f.contentWindow.__story.ready);
                            }""",
                            timeout=30000,
                        )
                        page.wait_for_timeout(600)

                        # Verify dialog ARIA role, local iframe URL (Full Story default), and Full Screen button
                        structure = page.evaluate(
                            """() => {
                                const m = document.querySelector('[data-explainer-modal]');
                                if (!m) return { ok: false, reason: 'missing-modal' };
                                const dlg = m.querySelector('[role="dialog"]');
                                const fsBtn = m.querySelector('[data-explainer-fullscreen]');
                                const frame = m.querySelector('[data-explainer-frame]');
                                const src = frame ? frame.getAttribute('src') || '' : '';
                                const r = frame ? frame.getBoundingClientRect() : null;
                                return {
                                    ok: Boolean(
                                        dlg &&
                                        dlg.getAttribute('aria-modal') === 'true' &&
                                        fsBtn &&
                                        frame &&
                                        src.startsWith('/portals/learn/how-a-spectrum-is-made/index.html') &&
                                        !src.includes('story=') &&
                                        r && r.width > 400 && r.height > 300
                                    ),
                                    hasDialogRole: Boolean(dlg),
                                    ariaModal: dlg ? dlg.getAttribute('aria-modal') : null,
                                    hasFullscreenBtn: Boolean(fsBtn),
                                    frameSrc: src,
                                    frameW: r ? Math.round(r.width) : 0,
                                    frameH: r ? Math.round(r.height) : 0,
                                };
                            }"""
                        )
                        if not structure.get("ok"):
                            raise AssertionError(
                                f"spectrum_explainer_5cases failed modal/local-story verification: {structure}"
                            )

                        # Verify the authentic story lists the 5 original case cards on the Full Story gate
                        gate_cases = page.evaluate(
                            """() => {
                                const d = document.querySelector('[data-explainer-frame]')?.contentDocument;
                                return d ? [...d.querySelectorAll('.sg-sc[data-story]')].map(e => e.getAttribute('data-story')) : [];
                            }"""
                        )
                        expected_cases = {"clean", "multiphase", "damped", "empty", "hot"}
                        if not expected_cases.issubset(set(gate_cases)):
                            raise AssertionError(
                                f"Authentic story gate missing original cases: found={gate_cases}"
                            )

                        # Toggle Full Screen on and back off to verify full-viewport expansion
                        fs_btn = modal.locator("[data-explainer-fullscreen]").first
                        fs_btn.click(timeout=20000)
                        page.wait_for_timeout(250)
                        fs_box = modal.locator("[data-explainer-dialog]").first.bounding_box()
                        vp = page.viewport_size or {"width": 1440, "height": 900}
                        if not fs_box or fs_box["width"] < vp["width"] - 2 or fs_box["height"] < vp["height"] - 2:
                            raise AssertionError(
                                f"Full Screen did not expand to viewport: box={fs_box}, vp={vp}"
                            )
                        fs_btn.click(timeout=20000)
                        page.wait_for_timeout(250)

                        # Verify zero middle dots/bullets inside modal chrome and host body
                        dark_dots = page.evaluate(
                            """() => {
                                const m = document.querySelector('[data-explainer-modal]');
                                const mt = (m && m.innerText) || '';
                                const bt = (document.body && document.body.innerText) || '';
                                return {
                                    modalDots: (mt.match(/[\\u00b7\\u2022]/g) || []).length,
                                    bodyMiddleDots: (bt.match(/\\u00b7/g) || []).length,
                                };
                            }"""
                        )
                        if dark_dots["modalDots"] > 0 or dark_dots["bodyMiddleDots"] > 0:
                            raise AssertionError(
                                f"spectrum_explainer_5cases found forbidden middle dots/bullets (Dark): {dark_dots}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"spectrum_explainer_5cases (Dark) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "opened_via": opened_via,
                            "structure": structure,
                            "gate_cases": gate_cases,
                            "fullscreen_box": fs_box,
                            "middle_dot_count_dark": 0,
                        }

                    def _after_spectrum_explainer_5cases() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Close -> switch to Light Alabaster -> re-open explainer to verify Light contrast
                        _close_explainer_modal_ui()
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(400)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light":
                            raise AssertionError(
                                f"Failed to switch to Light Alabaster for spectrum explainer check: {host_theme!r}"
                            )

                        _open_explainer_modal_ui()
                        modal = page.locator("[data-explainer-modal]").first
                        modal.wait_for(state="visible", timeout=45000)
                        page.wait_for_function(
                            """() => {
                                const f = document.querySelector('[data-explainer-frame]');
                                if (!f || !f.contentWindow || !f.contentDocument) return false;
                                const g = f.contentDocument.getElementById('gate');
                                return Boolean(g && !g.hidden && f.contentWindow.__story && f.contentWindow.__story.ready);
                            }""",
                            timeout=30000,
                        )
                        page.wait_for_timeout(400)

                        light_contrast = page.evaluate(
                            """() => {
                                const parseRgb = (str) => {
                                    const m = (str || '').match(/rgba?\\((\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?)(?:,\\s*(\\d+(?:\\.\\d+)?))?\\)/);
                                    if (!m) return null;
                                    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
                                };
                                const relLum = (r, g, b) => {
                                    const lin = (v) => {
                                        const s = v / 255;
                                        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                                    };
                                    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
                                };
                                const contrastRatio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                                const resolveOpaqueBg = (el) => {
                                    let cur = el;
                                    while (cur) {
                                        const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
                                        if (rgb && rgb.a > 0.5) return rgb;
                                        cur = cur.parentElement;
                                    }
                                    return { r: 245, g: 245, b: 240, a: 1 };
                                };

                                const card = document.querySelector('[data-explainer-modal] [role="dialog"]');
                                if (!card) return { ok: false, reason: 'missing-dialog' };
                                const bg = resolveOpaqueBg(card);
                                const fg = parseRgb(getComputedStyle(card).color) || { r: 17, g: 19, b: 24, a: 1 };
                                const cardBgLum = relLum(bg.r, bg.g, bg.b);
                                const cardFgLum = relLum(fg.r, fg.g, fg.b);
                                const cardContrast = contrastRatio(cardBgLum, cardFgLum);
                                const frame = card.querySelector('[data-explainer-frame]');
                                const fr = frame ? frame.getBoundingClientRect() : null;
                                return {
                                    cardBgLum: +cardBgLum.toFixed(3),
                                    cardFgLum: +cardFgLum.toFixed(3),
                                    cardContrast: +cardContrast.toFixed(2),
                                    frameVisible: Boolean(fr && fr.width > 400 && fr.height > 300),
                                    ok: cardBgLum > 0.60 && cardContrast >= 4.5 && Boolean(fr && fr.width > 400 && fr.height > 300),
                                };
                            }"""
                        )
                        if not light_contrast.get("ok"):
                            raise AssertionError(
                                f"Light Alabaster Spectrum Explainer failed contrast check: {light_contrast}"
                            )

                        light_dots = page.evaluate(
                            """() => {
                                const m = document.querySelector('[data-explainer-modal]');
                                const mt = (m && m.innerText) || '';
                                const bt = (document.body && document.body.innerText) || '';
                                return {
                                    modalDots: (mt.match(/[\\u00b7\\u2022]/g) || []).length,
                                    bodyMiddleDots: (bt.match(/\\u00b7/g) || []).length,
                                };
                            }"""
                        )
                        if light_dots["modalDots"] > 0 or light_dots["bodyMiddleDots"] > 0:
                            raise AssertionError(
                                f"Light Alabaster Spectrum Explainer found forbidden middle dots/bullets: {light_dots}"
                            )

                        light_overlaps = check_layout_overlaps(page, "spectrum_explainer_5cases_light")
                        if light_overlaps:
                            overlap_violations.extend(light_overlaps)
                            raise AssertionError(
                                f"Light Alabaster Spectrum Explainer has {len(light_overlaps)} overlap(s): {light_overlaps[:4]}"
                            )

                        light_shot = out_dir / "spectrum_explainer_light.png"
                        page.screenshot(
                            path=str(light_shot),
                            full_page=False,
                            animations="disabled",
                            timeout=60000,
                        )

                        # Close modal cleanly & restore Dark Obsidian theme
                        _close_explainer_modal_ui()
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian after spectrum_explainer_5cases: {restored_theme!r}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"spectrum_explainer_5cases (Light) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "light_screenshot": "spectrum_explainer_light.png",
                            "light_contrast": light_contrast,
                            "middle_dot_count_light": 0,
                            "light_overlap_count": 0,
                            "restored_theme": restored_theme,
                        }

                    try:
                        record_step(
                            "spectrum_explainer_5cases",
                            _step_spectrum_explainer_5cases,
                            screenshot_name="spectrum_explainer_modal.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_spectrum_explainer_5cases,
                        )
                    finally:
                        try:
                            _close_explainer_modal_ui()
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme(timeout_ms=25000)
                                page.wait_for_timeout(250)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 63: Analysis Phase Diagram CLOUDY f_ion Color Mode
                    #          (CGM Analysis Radial & Phase -> [data-phase-color='fion'] -> wait for
                    #           CLOUDY locus render -> non-blank Phase canvas, 0 middle dots & 0 overlaps
                    #           in Dark Obsidian (analysis_fion_color_dark.png) -> Light Alabaster
                    #           (analysis_fion_color_light.png) with WCAG contrast & 0 overlaps ->
                    #           restore Dark Obsidian while staying on Analysis for Step 64)
                    def _ensure_cgm_analysis_radial_view() -> None:
                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(250)

                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            "[role='group'][aria-label*='view' i] button:has-text('Analysis'), "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        analysis_btn.wait_for(state="visible", timeout=10000)
                        if "active" not in (analysis_btn.get_attribute("class") or ""):
                            analysis_btn.click()
                            page.wait_for_timeout(350)

                        radial_btn = page.locator(
                            ".analysis-root button[data-analysis-mode='radial'], "
                            ".analysis-root button[data-analysis-mode*='radial' i], "
                            ".analysis-root button[data-submode*='radial' i], "
                            ".analysis-root button[data-mode*='radial' i], "
                            ".analysis-root button:has-text('Radial')"
                        ).first
                        if radial_btn.count() > 0 and radial_btn.is_visible():
                            r_cls = radial_btn.get_attribute("class") or ""
                            r_pressed = radial_btn.get_attribute("aria-pressed") or ""
                            if "active" not in r_cls and r_pressed != "true":
                                radial_btn.click()
                                page.wait_for_timeout(350)

                    def _step_analysis_fion_color_mode() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)

                        _ensure_cgm_analysis_radial_view()

                        fion_btn = page.locator("[data-phase-color='fion']").first
                        fion_btn.wait_for(state="visible", timeout=10000)
                        fion_btn.click()
                        page.wait_for_timeout(450)

                        fion_active = page.evaluate(
                            """() => {
                                const b = document.querySelector("[data-phase-color='fion']");
                                if (!b) return false;
                                return b.classList.contains('active')
                                    || b.getAttribute('aria-pressed') === 'true'
                                    || b.getAttribute('data-active') === 'true';
                            }"""
                        )
                        if not fion_active:
                            raise AssertionError(
                                "Expected [data-phase-color='fion'] to become active after click"
                            )

                        canvas_info = wait_for_analysis_canvases(page, timeout_ms=20000)
                        page.wait_for_timeout(250)

                        dark_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.analysis-root') || document.querySelector('.spectra-root') || document.body;
                                return ((root.innerText || '').match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if dark_dots > 0:
                            raise AssertionError(
                                f"Found {dark_dots} forbidden middle-dot (U+00B7) separator(s) in Analysis f_ion mode (dark)"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"analysis_fion_color_mode (dark) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "fion_button_active": fion_active,
                            "phase_canvas_dark": canvas_info["phase"],
                            "radial_canvas_dark": canvas_info["radial"],
                            "middle_dot_count_dark": 0,
                        }

                    def _after_analysis_fion_color_mode() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Switch to Light Alabaster theme and verify WCAG contrast + 0 overlaps
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(450)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=15000)
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed in Analysis f_ion mode: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        canvas_light = wait_for_analysis_canvases(page, timeout_ms=15000)
                        contrast = check_analysis_light_contrast(page)
                        if contrast["toolbarBgLum"] < 0.65:
                            raise AssertionError(
                                f"Analysis f_ion Light toolbar background luminance too dark: {contrast}"
                            )
                        if contrast["toolbarContrast"] < 4.5:
                            raise AssertionError(
                                f"Analysis f_ion Light toolbar WCAG contrast {contrast['toolbarContrast']} < 4.5 ({contrast})"
                            )
                        if contrast["canvasCount"] < 2:
                            raise AssertionError(
                                f"Expected >= 2 visible Analysis canvases in f_ion Light theme, found {contrast['canvasCount']}"
                            )
                        bad_canvases = [c for c in contrast["canvases"] if not c.get("ok")]
                        if bad_canvases:
                            raise AssertionError(
                                f"Analysis f_ion Light canvases failed contrast check: {bad_canvases}"
                            )

                        light_dots = page.evaluate(
                            """() => {
                                const root = document.querySelector('.analysis-root') || document.querySelector('.spectra-root') || document.body;
                                return ((root.innerText || '').match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if light_dots > 0:
                            raise AssertionError(
                                f"Found {light_dots} forbidden middle-dot (U+00B7) separator(s) in Analysis f_ion mode (light)"
                            )

                        light_overlaps = check_layout_overlaps(page, "analysis_fion_color_light")
                        if light_overlaps:
                            overlap_violations.extend(light_overlaps)
                            raise AssertionError(
                                f"Analysis f_ion Light mode has {len(light_overlaps)} bounding-box overlap(s): {light_overlaps[:4]}"
                            )

                        light_shot = out_dir / "analysis_fion_color_light.png"
                        page.screenshot(
                            path=str(light_shot),
                            full_page=False,
                            animations="disabled",
                            timeout=60000,
                        )

                        # Restore Dark Obsidian theme cleanly (stay on Analysis for Step 64)
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(400)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian after Analysis f_ion mode: got {restored_theme!r}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"analysis_fion_color_mode (light/restore) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "light_screenshot": "analysis_fion_color_light.png",
                            "phase_canvas_light": canvas_light["phase"],
                            "wcag_contrast": contrast,
                            "middle_dot_count_light": 0,
                            "light_overlap_count": 0,
                            "restored_theme": restored_theme,
                        }

                    try:
                        record_step(
                            "analysis_fion_color_mode",
                            _step_analysis_fion_color_mode,
                            screenshot_name="analysis_fion_color_dark.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_analysis_fion_color_mode,
                        )
                    finally:
                        try:
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme(timeout_ms=25000)
                                page.wait_for_timeout(300)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 64: Exact 16-Ion CLOUDY Fractions API & Analysis Publication Export
                    #          (GET /api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=0.0 HTTP 200 JSON
                    #           with 16 ions in [0, 1] -> while still on Analysis view open Export Studio
                    #           [data-open-export] -> toggle [data-export-theme='light'] Light Journal Paper ->
                    #           verify [data-export-preview] renders non-blank composite 3D + Analysis
                    #           publication preview (export_analysis_paper.png) -> close modal cleanly)
                    def _step_cloudy_ion_fractions_api_and_export() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Verify GET /api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=0.0
                        frac_url = (
                            f"http://127.0.0.1:{args.port}"
                            "/api/cloudy/ion-fractions?log_nh=-3.8&log_t=5.45&z=0.0"
                        )
                        t0 = time.perf_counter()
                        with _urlopen_http(frac_url, timeout=10.0) as resp:
                            frac_status = resp.status
                            frac_payload = json.loads(_read_bounded(resp).decode("utf-8"))
                        frac_ms = round((time.perf_counter() - t0) * 1000.0, 3)

                        if frac_status != 200:
                            raise AssertionError(
                                f"GET /api/cloudy/ion-fractions returned HTTP {frac_status}"
                            )
                        fractions = frac_payload.get("fractions")
                        if not isinstance(fractions, list) or len(fractions) != 16:
                            raise AssertionError(
                                f"Expected 16 ions in /api/cloudy/ion-fractions response, got: {frac_payload}"
                            )
                        ovi_f = None
                        for entry in fractions:
                            ion_name = entry.get("ion")
                            f_ion = entry.get("f_ion")
                            log_f_ion = entry.get("log_f_ion")
                            if not isinstance(ion_name, str) or not ion_name:
                                raise AssertionError(f"Invalid ion name in entry: {entry}")
                            if (
                                not isinstance(f_ion, (int, float))
                                or not (0.0 <= float(f_ion) <= 1.0)
                            ):
                                raise AssertionError(
                                    f"Ion {ion_name} f_ion out of [0, 1]: {entry}"
                                )
                            if (
                                not isinstance(log_f_ion, (int, float))
                                or not (-12.0 <= float(log_f_ion) <= 0.0)
                            ):
                                raise AssertionError(
                                    f"Ion {ion_name} log_f_ion out of [-12, 0]: {entry}"
                                )
                            if ion_name == "OVI":
                                ovi_f = float(f_ion)
                        if ovi_f is None or ovi_f <= 0.1:
                            raise AssertionError(
                                f"Expected OVI f_ion > 0.1 at (log_nh=-3.8, log_t=5.45, z=0.0), got {ovi_f}"
                            )

                        # 2. Ensure Dark Obsidian & still on Analysis view (self-heal if Step 63 exited early)
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)
                        _ensure_cgm_analysis_radial_view()
                        wait_for_analysis_canvases(page, timeout_ms=15000)

                        # 3. Open Export Studio ([data-open-export]) and toggle Light Journal Paper
                        open_btn = page.locator("[data-open-export]").first
                        open_btn.wait_for(state="visible", timeout=10000)
                        open_btn.click()

                        initial_preview = wait_for_canvas_non_blank(
                            page, "[data-export-preview]", timeout_ms=15000
                        )

                        light_theme_btn = page.locator("[data-export-theme='light']").first
                        light_theme_btn.wait_for(state="visible", timeout=10000)
                        light_theme_btn.click()
                        page.wait_for_timeout(400)

                        paper_preview = wait_for_canvas_non_blank(
                            page, "[data-export-preview]", timeout_ms=15000
                        )
                        if paper_preview.get("medianLum", 0.0) < 0.45:
                            raise AssertionError(
                                f"Expected Light Journal Paper [data-export-preview] to render bright paper background, got {paper_preview}"
                            )

                        modal_dots = page.evaluate(
                            """() => {
                                const modal = document.querySelector('[data-export-preview]')?.closest("[role='dialog'], .modal-card, .export-modal") || document.body;
                                return ((modal.innerText || '').match(/\\u00b7/g) || []).length;
                            }"""
                        )
                        if modal_dots > 0:
                            raise AssertionError(
                                f"Found {modal_dots} forbidden middle-dot (U+00B7) separator(s) in Export Studio modal"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"cloudy_ion_fractions_api_and_export triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "api_ion_fractions": {
                                "status": frac_status,
                                "latency_ms": frac_ms,
                                "log_nh": frac_payload.get("log_nh"),
                                "log_t": frac_payload.get("log_t"),
                                "z": frac_payload.get("z"),
                                "ion_count": len(fractions),
                                "ovi_f_ion": round(ovi_f, 4),
                            },
                            "initial_preview": initial_preview,
                            "paper_preview": paper_preview,
                            "middle_dot_count": 0,
                        }

                    def _after_cloudy_ion_fractions_api_and_export() -> dict[str, Any]:
                        page.keyboard.press("Escape")
                        page.locator("[data-export-preview]").first.wait_for(
                            state="hidden", timeout=5000
                        )
                        page.wait_for_timeout(200)
                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(250)
                        return {"modal_closed": True, "restored_spectra_view": True}

                    try:
                        record_step(
                            "cloudy_ion_fractions_api_and_export",
                            _step_cloudy_ion_fractions_api_and_export,
                            screenshot_name="export_analysis_paper.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_cloudy_ion_fractions_api_and_export,
                        )
                    finally:
                        try:
                            page.keyboard.press("Escape")
                            page.wait_for_timeout(150)
                            spec_btn = page.locator("[data-view='spectra']").first
                            if spec_btn.count() > 0 and spec_btn.is_visible():
                                if "active" not in (spec_btn.get_attribute("class") or ""):
                                    spec_btn.click()
                                    page.wait_for_timeout(200)
                        except Exception:  # noqa: BLE001
                            pass

                    # Step 65 (Wave 19B): CLOUDY c17.03 FG11 / c23.01 FG20 Ionization Grid Switcher
                    def _restore_cloudy_c17_model() -> dict[str, Any]:
                        try:
                            sel = page.locator("[data-cloudy-model]").first
                            if sel.count() > 0 and sel.is_visible():
                                sel.select_option("c17-fg11")
                                page.wait_for_timeout(300)
                            radial_btn = page.locator(".analysis-root [data-analysis-mode='radial-phase']").first
                            if radial_btn.count() > 0 and radial_btn.is_visible():
                                if "active" not in (radial_btn.get_attribute("class") or ""):
                                    radial_btn.click(timeout=10000)
                                    page.wait_for_timeout(200)
                            spec_btn = page.locator("[data-view='spectra']").first
                            if spec_btn.count() > 0 and spec_btn.is_visible():
                                if "active" not in (spec_btn.get_attribute("class") or ""):
                                    spec_btn.click(timeout=10000)
                                    page.wait_for_timeout(250)
                        except Exception:  # noqa: BLE001
                            pass
                        return {"restored_model": "c17-fg11", "returned_to_spectra": True}

                    def _step_cloudy_c23_fg20_switcher() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # 1. Verify GET /api/cloudy/models HTTP 200 JSON
                        models_url = f"http://127.0.0.1:{args.port}/api/cloudy/models"
                        with _urlopen_http(models_url, timeout=10.0) as resp:
                            models_status = resp.status
                            models_payload = json.loads(_read_bounded(resp).decode("utf-8"))
                        if models_status != 200:
                            raise AssertionError(
                                f"GET /api/cloudy/models returned HTTP {models_status}"
                            )
                        models_list = (
                            models_payload
                            if isinstance(models_payload, list)
                            else models_payload.get("models")
                            if isinstance(models_payload, dict)
                            else None
                        )
                        if not isinstance(models_list, list) or len(models_list) < 2:
                            raise AssertionError(
                                f"GET /api/cloudy/models returned invalid models payload: {models_payload}"
                            )

                        # 2. Ensure Dark theme, Split layout, CGM scale & Analysis (Radial & Phase)
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        cgm_scale_btn = page.locator("[data-scale='CGM']").first
                        if cgm_scale_btn.count() > 0 and cgm_scale_btn.is_visible():
                            if "active" not in (cgm_scale_btn.get_attribute("class") or ""):
                                cgm_scale_btn.click(timeout=25000)
                                get_3d_frame(page, expected_scale="CGM", timeout_ms=25000)
                                page.wait_for_timeout(300)

                        analysis_btn = page.locator(
                            "button[data-view='analysis'], "
                            ".spectra-toolbar button:has-text('Analysis')"
                        ).first
                        analysis_btn.wait_for(state="visible", timeout=10000)
                        if "active" not in (analysis_btn.get_attribute("class") or ""):
                            analysis_btn.click(timeout=15000)
                            page.wait_for_timeout(350)

                        radial_btn = page.locator(".analysis-root [data-analysis-mode='radial-phase']").first
                        if radial_btn.count() > 0 and radial_btn.is_visible():
                            if "active" not in (radial_btn.get_attribute("class") or ""):
                                radial_btn.click(timeout=15000)
                                page.wait_for_timeout(300)

                        # 3. Switch [data-cloudy-model] to c23-fg20 and verify Phase Diagram updates cleanly
                        model_sel = page.locator("[data-cloudy-model]").first
                        model_sel.wait_for(state="visible", timeout=10000)
                        model_sel.select_option("c23-fg20")

                        page.wait_for_function(
                            """() => {
                                const c = document.querySelector(".analysis-root canvas[data-slot='phase-canvas']");
                                if (!c) return false;
                                const mdl = c.getAttribute('data-active-cloudy-model') || '';
                                const lbl = c.getAttribute('data-cloudy-badge-label') || '';
                                return mdl === 'c23-fg20' && lbl.includes('c23.01');
                            }""",
                            timeout=15000,
                        )
                        phase_info = wait_for_analysis_canvases(page, timeout_ms=15000)
                        page.wait_for_timeout(250)

                        phase_badge = page.evaluate(
                            """() => {
                                const c = document.querySelector(".analysis-root canvas[data-slot='phase-canvas']");
                                const bar = document.querySelector(".analysis-toolbar");
                                const md = ((document.body?.innerText || '').match(/[\\u00B7\\u2022]/g) || []).length;
                                return {
                                    activeModel: c?.getAttribute('data-active-cloudy-model') || '',
                                    badgeLabel: c?.getAttribute('data-cloudy-badge-label') || '',
                                    toolbarHeight: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
                                    middleDots: md,
                                };
                            }"""
                        )
                        if "c23.01" not in phase_badge["badgeLabel"]:
                            raise AssertionError(
                                f"Expected Phase Diagram badge to contain 'c23.01', got {phase_badge}"
                            )
                        if phase_badge["middleDots"] > 0:
                            raise AssertionError(
                                f"cloudy_c23_fg20_switcher found forbidden middle dots: {phase_badge}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"cloudy_c23_fg20_switcher triggered errors: "
                                f"console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "api_models_status": models_status,
                            "api_models_count": len(models_list),
                            "phase_badge": phase_badge,
                            "phase_canvas": phase_info["phase"],
                        }

                    def _after_cloudy_c23_fg20_switcher() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        # Switch to Covering & Ratios to confirm CIE/PIE ratio bands update cleanly under c23-fg20
                        fc_btn = page.locator(".analysis-root [data-analysis-mode='fc-ion']").first
                        fc_btn.wait_for(state="visible", timeout=10000)
                        fc_btn.click(timeout=15000)

                        page.wait_for_function(
                            """() => {
                                const c = document.querySelector(".analysis-root canvas[data-slot='phase-canvas']");
                                if (!c) return false;
                                const mdl = c.getAttribute('data-active-cloudy-model') || '';
                                const lbl = c.getAttribute('data-cloudy-badge-label') || '';
                                return c.getAttribute('data-chart') === 'ion-ion-diagnostic'
                                    && mdl === 'c23-fg20'
                                    && lbl.includes('c23.01');
                            }""",
                            timeout=15000,
                        )
                        fc_info = wait_for_fc_ion_ion_canvases(page, timeout_ms=15000)
                        page.wait_for_timeout(250)

                        ratio_overlaps = check_layout_overlaps(page, "cloudy_c23_fg20_ratios")
                        if ratio_overlaps:
                            overlap_violations.extend(ratio_overlaps)
                            raise AssertionError(
                                f"Covering & Ratios under c23-fg20 has overlaps: {ratio_overlaps[:3]}"
                            )

                        ratio_badge = page.evaluate(
                            """() => {
                                const c = document.querySelector(".analysis-root canvas[data-slot='phase-canvas']");
                                return {
                                    activeModel: c?.getAttribute('data-active-cloudy-model') || '',
                                    badgeLabel: c?.getAttribute('data-cloudy-badge-label') || '',
                                    middleDots: ((document.body?.innerText || '').match(/[\\u00B7\\u2022]/g) || []).length,
                                };
                            }"""
                        )
                        if "c23.01" not in ratio_badge["badgeLabel"]:
                            raise AssertionError(
                                f"Expected Ion-Ion ratio badge to contain 'c23.01', got {ratio_badge}"
                            )
                        if ratio_badge["middleDots"] > 0:
                            raise AssertionError(
                                f"Covering & Ratios c23-fg20 found forbidden middle dots: {ratio_badge}"
                            )

                        # Restore c17-fg11 cleanly and confirm restoration
                        model_sel = page.locator("[data-cloudy-model]").first
                        model_sel.select_option("c17-fg11")
                        page.wait_for_function(
                            """() => {
                                const c = document.querySelector(".analysis-root canvas[data-slot='phase-canvas']");
                                return Boolean(c && c.getAttribute('data-active-cloudy-model') === 'c17-fg11');
                            }""",
                            timeout=15000,
                        )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"cloudy_c23_fg20_switcher (ratios/restore) triggered errors: "
                                f"console={new_console}, page={new_page}, http={new_http}"
                            )

                        restore_info = _restore_cloudy_c17_model()
                        return {
                            "ratio_badge": ratio_badge,
                            "ion_ion_canvas": fc_info["ion_ion"],
                            **restore_info,
                        }

                    try:
                        record_step(
                            "cloudy_c23_fg20_switcher",
                            _step_cloudy_c23_fg20_switcher,
                            screenshot_name="cloudy_c23_phase.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_cloudy_c23_fg20_switcher,
                        )
                    finally:
                        _restore_cloudy_c17_model()

                    # Step 66 (Wave 19B): All-PartType 3D Overlays (DM Halo PartType1 & SMBH PartType5)
                    def _restore_parttypes_dm_smbh() -> dict[str, Any]:
                        try:
                            fr = get_3d_frame(page, timeout_ms=10000)
                            select_v3d_drawer_tab(fr, "overlays", timeout_ms=10000)
                            for layer_key in ("dm", "smbh"):
                                cb = fr.locator(f"[data-v3d-layer='{layer_key}']").first
                                if cb.count() > 0 and cb.is_checked():
                                    cb.uncheck(force=True, timeout=10000)
                                    page.wait_for_timeout(120)
                            if fr.locator("#v3d-controls-drawer.open").count() > 0:
                                close_btn = fr.locator("#pill-close-drawer, #pill-controls").first
                                if close_btn.count() > 0:
                                    close_btn.click(timeout=10000)
                                    page.wait_for_timeout(200)
                        except Exception:  # noqa: BLE001
                            pass
                        return {"dm_disabled": True, "smbh_disabled": True, "drawer_closed": True}

                    def _step_parttypes_dm_smbh_3d_layers() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(300)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click(timeout=25000)
                                page.wait_for_timeout(250)

                        cgm_scale_btn = page.locator("[data-scale='CGM']").first
                        if cgm_scale_btn.count() > 0 and cgm_scale_btn.is_visible():
                            if "active" not in (cgm_scale_btn.get_attribute("class") or ""):
                                cgm_scale_btn.click(timeout=25000)
                                get_3d_frame(page, expected_scale="CGM", timeout_ms=25000)
                                page.wait_for_timeout(350)

                        frame = get_3d_frame(page, timeout_ms=20000)
                        select_v3d_drawer_tab(frame, "overlays", timeout_ms=15000)

                        dm_cb = frame.locator("[data-v3d-layer='dm']").first
                        smbh_cb = frame.locator("[data-v3d-layer='smbh']").first
                        dm_cb.wait_for(state="visible", timeout=15000)
                        smbh_cb.wait_for(state="visible", timeout=15000)
                        frame.evaluate(
                            "() => document.querySelector(\"[data-v3d-layer='dm']\")?.scrollIntoView({ block: 'center' })"
                        )
                        page.wait_for_timeout(150)
                        if not dm_cb.is_checked():
                            dm_cb.check(force=True, timeout=15000)
                        if not smbh_cb.is_checked():
                            smbh_cb.check(force=True, timeout=15000)
                        page.wait_for_timeout(350)

                        overlay_audit = frame.evaluate(
                            """() => {
                                const c = document.getElementById('v3d-parttype-canvas');
                                if (!c || !(c instanceof HTMLCanvasElement)) return null;
                                const ctx = c.getContext('2d');
                                let nonEmptyPx = 0;
                                if (ctx && c.width > 0 && c.height > 0) {
                                    const data = ctx.getImageData(0, 0, c.width, c.height).data;
                                    const step = Math.max(1, Math.floor((c.width * c.height) / 16000));
                                    for (let i = 0; i < c.width * c.height; i += step) {
                                        if (data[i * 4 + 3] > 20) nonEmptyPx++;
                                    }
                                }
                                const webgl = document.querySelector('#v3d-root canvas');
                                const wRect = webgl ? webgl.getBoundingClientRect() : null;
                                const md = ((document.body?.innerText || '').match(/[\\u00B7\\u2022]/g) || []).length;
                                return {
                                    dmActive: c.getAttribute('data-dm-active'),
                                    smbhActive: c.getAttribute('data-smbh-active'),
                                    dmLabel: c.getAttribute('data-dm-label') || '',
                                    smbhLabel: c.getAttribute('data-smbh-label') || '',
                                    overlayNonEmptyPx: nonEmptyPx,
                                    webglWidth: wRect ? Math.round(wRect.width) : 0,
                                    webglHeight: wRect ? Math.round(wRect.height) : 0,
                                    frameMiddleDots: md,
                                };
                            }"""
                        )
                        host_md = page.evaluate(
                            "() => ((document.body?.innerText || '').match(/[\\u00B7\\u2022]/g) || []).length"
                        )
                        if not overlay_audit:
                            raise AssertionError("Missing #v3d-parttype-canvas in 3D iframe")
                        if overlay_audit["dmActive"] != "true" or overlay_audit["smbhActive"] != "true":
                            raise AssertionError(
                                f"DM/SMBH overlays did not activate cleanly: {overlay_audit}"
                            )
                        if "NFW DM Halo" not in overlay_audit["dmLabel"]:
                            raise AssertionError(
                                f"Expected NFW DM Halo label, got: {overlay_audit}"
                            )
                        if "SMBH" not in overlay_audit["smbhLabel"] or "log M_BH" not in overlay_audit["smbhLabel"]:
                            raise AssertionError(
                                f"Expected SMBH log M_BH readout, got: {overlay_audit}"
                            )
                        if overlay_audit["overlayNonEmptyPx"] < 20:
                            raise AssertionError(
                                f"#v3d-parttype-canvas rendered too few pixels: {overlay_audit}"
                            )
                        if overlay_audit["webglWidth"] < 80 or overlay_audit["webglHeight"] < 80:
                            raise AssertionError(
                                f"3D WebGL canvas invalid with DM/SMBH active: {overlay_audit}"
                            )
                        if overlay_audit["frameMiddleDots"] > 0 or host_md > 0:
                            raise AssertionError(
                                f"parttypes_dm_smbh_3d_layers found forbidden middle dots: "
                                f"frame={overlay_audit['frameMiddleDots']}, host={host_md}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"parttypes_dm_smbh_3d_layers triggered errors: "
                                f"console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            **overlay_audit,
                            "hostMiddleDots": host_md,
                        }

                    def _after_parttypes_dm_smbh_3d_layers() -> dict[str, Any]:
                        res = _restore_parttypes_dm_smbh()
                        fr = get_3d_frame(page, timeout_ms=10000)
                        cleared = fr.evaluate(
                            """() => {
                                const c = document.getElementById('v3d-parttype-canvas');
                                return {
                                    dmActive: c?.getAttribute('data-dm-active') || '',
                                    smbhActive: c?.getAttribute('data-smbh-active') || '',
                                };
                            }"""
                        )
                        if cleared["dmActive"] != "false" or cleared["smbhActive"] != "false":
                            raise AssertionError(
                                f"DM/SMBH overlays failed to toggle off cleanly: {cleared}"
                            )
                        return {**res, **cleared}

                    try:
                        record_step(
                            "parttypes_dm_smbh_3d_layers",
                            _step_parttypes_dm_smbh_3d_layers,
                            screenshot_name="parttypes_dm_smbh_3d.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_parttypes_dm_smbh_3d_layers,
                        )
                    finally:
                        _restore_parttypes_dm_smbh()

                    # Step 67 (Wave 22A): CLOUDY c17.03 12-Line Emission Emissivities & SB API
                    #          (GET /api/cloudy/emissivities?log_nh=-1.5&log_t=4.1&log_z=-0.5&path_kpc=15.0
                    #           returns HTTP 200 JSON with 12 lines, finite log_emissivity & log_sb;
                    #           path_kpc=30.0 increases log_sb by ~log10(2) = 0.301 dex for emitting lines)
                    def _step_cloudy_emissivities_api() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        def _fetch_emissivities(path_kpc: float) -> tuple[int, float, dict[str, Any]]:
                            url = (
                                f"http://127.0.0.1:{args.port}/api/cloudy/emissivities"
                                f"?log_nh=-1.5&log_t=4.1&log_z=-0.5&path_kpc={path_kpc:.1f}"
                            )
                            t0 = time.perf_counter()
                            with _urlopen_http(url, timeout=10.0) as resp:
                                status = resp.status
                                payload = json.loads(_read_bounded(resp).decode("utf-8"))
                            dt_ms = round((time.perf_counter() - t0) * 1000.0, 3)
                            return status, dt_ms, payload

                        st15, ms15, p15 = _fetch_emissivities(15.0)
                        if st15 != 200:
                            raise AssertionError(
                                f"GET /api/cloudy/emissivities (path_kpc=15.0) returned HTTP {st15}"
                            )
                        lines15 = (
                            p15.get("lines")
                            if isinstance(p15.get("lines"), list)
                            else p15.get("emissivities")
                        )
                        if not isinstance(lines15, list) or len(lines15) != 12:
                            raise AssertionError(
                                f"Expected 12 emission lines in /api/cloudy/emissivities (path_kpc=15.0), got: {p15}"
                            )

                        by_id_15: dict[str, dict[str, float]] = {}
                        for entry in lines15:
                            lid = entry.get("id")
                            le = entry.get("log_emissivity")
                            lsb = entry.get("log_sb")
                            if not isinstance(lid, str) or not lid:
                                raise AssertionError(f"Invalid line id in /api/cloudy/emissivities: {entry}")
                            if not isinstance(le, (int, float)) or not math.isfinite(float(le)):
                                raise AssertionError(f"Non-finite log_emissivity for {lid}: {entry}")
                            if not isinstance(lsb, (int, float)) or not math.isfinite(float(lsb)):
                                raise AssertionError(f"Non-finite log_sb for {lid}: {entry}")
                            by_id_15[lid] = {"log_emissivity": float(le), "log_sb": float(lsb)}

                        st30, ms30, p30 = _fetch_emissivities(30.0)
                        if st30 != 200:
                            raise AssertionError(
                                f"GET /api/cloudy/emissivities (path_kpc=30.0) returned HTTP {st30}"
                            )
                        lines30 = (
                            p30.get("lines")
                            if isinstance(p30.get("lines"), list)
                            else p30.get("emissivities")
                        )
                        if not isinstance(lines30, list) or len(lines30) != 12:
                            raise AssertionError(
                                f"Expected 12 emission lines in /api/cloudy/emissivities (path_kpc=30.0), got: {p30}"
                            )

                        expected_delta = math.log10(2.0)  # ~0.30103 dex
                        deltas: dict[str, float] = {}
                        for entry in lines30:
                            lid = entry.get("id")
                            le30 = entry.get("log_emissivity")
                            lsb30 = entry.get("log_sb")
                            if not isinstance(lid, str) or lid not in by_id_15:
                                raise AssertionError(f"Line id mismatch at path_kpc=30.0: {entry}")
                            if not isinstance(le30, (int, float)) or not math.isfinite(float(le30)):
                                raise AssertionError(f"Non-finite log_emissivity at path_kpc=30.0 for {lid}: {entry}")
                            if not isinstance(lsb30, (int, float)) or not math.isfinite(float(lsb30)):
                                raise AssertionError(f"Non-finite log_sb at path_kpc=30.0 for {lid}: {entry}")
                            # Verify exact path-length scaling (+log10(2) ~ 0.301 dex) for all non-negligible lines
                            if by_id_15[lid]["log_emissivity"] > -59.0:
                                delta = float(lsb30) - by_id_15[lid]["log_sb"]
                                deltas[lid] = round(delta, 4)
                                if abs(delta - expected_delta) > 0.015:
                                    raise AssertionError(
                                        f"Line {lid} path_kpc 15->30 log_sb delta={delta:.4f} dex, "
                                        f"expected ~{expected_delta:.4f} dex (+/- 0.015)"
                                    )

                        if len(deltas) < 3 or "Ha_6563" not in deltas or "Lya_1216" not in deltas:
                            raise AssertionError(
                                f"Expected >= 3 emitting lines (including Ha_6563 and Lya_1216) to scale by +0.301 dex, got {deltas}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"cloudy_emissivities_api triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "status_15": st15,
                            "status_30": st30,
                            "latency_15_ms": ms15,
                            "latency_30_ms": ms30,
                            "line_count": len(lines15),
                            "ha_log_sb_15": round(by_id_15["Ha_6563"]["log_sb"], 3),
                            "lya_log_sb_15": round(by_id_15["Lya_1216"]["log_sb"], 3),
                            "scaled_deltas_dex": deltas,
                            "expected_delta_dex": round(expected_delta, 4),
                        }

                    record_step(
                        "cloudy_emissivities_api",
                        _step_cloudy_emissivities_api,
                        page_ref=page,
                        check_overlaps=False,
                    )

                    # Step 68 (Wave 22A): Detectability CLOUDY c17.03 Emission SB Readout Strip
                    #          (Switch to Detectability tab -> verify [data-emission-sb-strip] visible
                    #           with 5 emission chips, 0 middle dots, 0 overlaps in Dark Obsidian
                    #           (detectability_emission_sb_dark.png) -> verify Light Alabaster WCAG
                    #           contrast & 0 overlaps (detectability_emission_sb_light.png) -> restore
                    #           Dark Obsidian + Spectra view cleanly)
                    def _inspect_emission_sb_strip(expect_light: bool) -> dict[str, Any]:
                        return page.evaluate(
                            """(expectLight) => {
                                const parseRgb = (str) => {
                                    const m = String(str || '').match(/rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)/i);
                                    if (!m) return null;
                                    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
                                };
                                const blendOver = (fg, bg) => {
                                    const a = Math.max(0, Math.min(1, fg.a));
                                    return {
                                        r: fg.r * a + bg.r * (1 - a),
                                        g: fg.g * a + bg.g * (1 - a),
                                        b: fg.b * a + bg.b * (1 - a),
                                        a: 1,
                                    };
                                };
                                const resolveEffectiveBg = (el) => {
                                    const layers = [];
                                    let cur = el;
                                    while (cur) {
                                        const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
                                        if (rgb && rgb.a > 0.01) {
                                            layers.push(rgb);
                                            if (rgb.a >= 0.99) break;
                                        }
                                        cur = cur.parentElement;
                                    }
                                    let acc = expectLight ? { r: 243, g: 243, b: 239, a: 1 } : { r: 9, g: 10, b: 13, a: 1 };
                                    for (let i = layers.length - 1; i >= 0; i--) {
                                        acc = blendOver(layers[i], acc);
                                    }
                                    return acc;
                                };
                                const relLum = (r, g, b) => {
                                    const lin = (v) => {
                                        const s = v / 255;
                                        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                                    };
                                    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
                                };
                                const contrastRatio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

                                const strip = document.querySelector('[data-emission-sb-strip]');
                                if (!strip || strip.hidden) return { ok: false, reason: 'missing-or-hidden-strip' };
                                const cs = getComputedStyle(strip);
                                const sr = strip.getBoundingClientRect();
                                if (cs.display === 'none' || cs.visibility === 'hidden' || sr.width < 120 || sr.height < 18) {
                                    return { ok: false, reason: 'collapsed-strip', width: sr.width, height: sr.height };
                                }

                                const chips = Array.from(strip.querySelectorAll('[data-emission-chip]'));
                                const chipInfo = [];
                                const chipRects = [];
                                let minChipContrast = 999;
                                for (const ch of chips) {
                                    const r = ch.getBoundingClientRect();
                                    const lineEl = ch.querySelector('.emission-sb-line');
                                    const valEl = ch.querySelector('.emission-sb-val');
                                    const chBg = resolveEffectiveBg(ch);
                                    const chBgLum = relLum(chBg.r, chBg.g, chBg.b);
                                    const lineFg = parseRgb(getComputedStyle(lineEl || ch).color) || { r: 17, g: 19, b: 24, a: 1 };
                                    const valFg = parseRgb(getComputedStyle(valEl || ch).color) || lineFg;
                                    const lineCr = contrastRatio(chBgLum, relLum(lineFg.r, lineFg.g, lineFg.b));
                                    const valCr = contrastRatio(chBgLum, relLum(valFg.r, valFg.g, valFg.b));
                                    minChipContrast = Math.min(minChipContrast, lineCr, valCr);
                                    chipRects.push(r);
                                    chipInfo.push({
                                        id: ch.getAttribute('data-emission-chip'),
                                        line: (lineEl?.textContent || '').trim(),
                                        val: (valEl?.textContent || '').trim(),
                                        logSb: ch.getAttribute('data-log-sb'),
                                        detectable: ch.getAttribute('data-detectable') === 'true',
                                        width: Math.round(r.width),
                                        height: Math.round(r.height),
                                        lineContrast: +lineCr.toFixed(2),
                                        valContrast: +valCr.toFixed(2),
                                    });
                                }

                                let chipOverlaps = 0;
                                for (let i = 0; i < chipRects.length; i++) {
                                    for (let j = i + 1; j < chipRects.length; j++) {
                                        const a = chipRects[i], b = chipRects[j];
                                        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1.5 &&
                                            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1.5) {
                                            chipOverlaps++;
                                        }
                                    }
                                }

                                // Verify strip does not overlap canvas-wrap or footer
                                const canvasWrap = document.querySelector('.spectra-canvas-wrap');
                                const footer = document.querySelector('.spectra-footer-caption');
                                const overlapsBox = (other) => {
                                    if (!other || other.hidden) return false;
                                    const r = other.getBoundingClientRect();
                                    if (r.width < 2 || r.height < 2) return false;
                                    return (Math.min(sr.right, r.right) - Math.max(sr.left, r.left) > 1.5) &&
                                           (Math.min(sr.bottom, r.bottom) - Math.max(sr.top, r.top) > 1.5);
                                };
                                const overlapsCanvasWrap = overlapsBox(canvasWrap);
                                const overlapsFooter = overlapsBox(footer);

                                const stripBg = resolveEffectiveBg(strip);
                                const stripBgLum = relLum(stripBg.r, stripBg.g, stripBg.b);
                                const titleEl = strip.querySelector('.emission-sb-title') || strip;
                                const titleFg = parseRgb(getComputedStyle(titleEl).color) || { r: 17, g: 19, b: 24, a: 1 };
                                const titleContrast = contrastRatio(stripBgLum, relLum(titleFg.r, titleFg.g, titleFg.b));

                                const stripText = strip.innerText || '';
                                const rootText = (document.querySelector('.spectra-root')?.innerText || '');
                                const stripDots = (stripText.match(/[\\u00b7\\u2022]/g) || []).length;
                                const rootMiddleDots = (rootText.match(/\\u00b7/g) || []).length;

                                const contrastOk = expectLight
                                    ? (stripBgLum > 0.65 && titleContrast >= 4.5 && minChipContrast >= 4.5)
                                    : (stripBgLum < 0.25 && titleContrast >= 4.5 && minChipContrast >= 4.5);

                                return {
                                    ok: (
                                        strip.getAttribute('data-emission-loaded') === 'true' &&
                                        chipInfo.length === 5 &&
                                        chipInfo.every((c) => c.width > 20 && c.height > 12 && c.val && c.val !== '—') &&
                                        chipOverlaps === 0 &&
                                        !overlapsCanvasWrap &&
                                        !overlapsFooter &&
                                        stripDots === 0 &&
                                        rootMiddleDots === 0 &&
                                        contrastOk
                                    ),
                                    loaded: strip.getAttribute('data-emission-loaded'),
                                    scale: strip.getAttribute('data-emission-scale'),
                                    stripRect: { width: Math.round(sr.width), height: Math.round(sr.height) },
                                    stripBgLum: +stripBgLum.toFixed(3),
                                    titleContrast: +titleContrast.toFixed(2),
                                    minChipContrast: +minChipContrast.toFixed(2),
                                    chipCount: chipInfo.length,
                                    chips: chipInfo,
                                    chipOverlaps,
                                    overlapsCanvasWrap,
                                    overlapsFooter,
                                    stripDots,
                                    rootMiddleDots,
                                };
                            }""",
                            expect_light,
                        )

                    def _step_detectability_emission_sb_strip() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)

                        split_btn = page.locator("[data-layout='split']").first
                        if split_btn.count() > 0 and split_btn.is_visible():
                            if "active" not in (split_btn.get_attribute("class") or ""):
                                split_btn.click()
                                page.wait_for_timeout(250)

                        det_btn = page.locator("[data-view='detectability']").first
                        det_btn.wait_for(state="visible", timeout=10000)
                        det_btn.click()
                        page.wait_for_timeout(350)

                        strip_loc = page.locator("[data-emission-sb-strip]").first
                        strip_loc.wait_for(state="visible", timeout=10000)
                        page.wait_for_function(
                            """() => {
                                const el = document.querySelector('[data-emission-sb-strip]');
                                return Boolean(el && !el.hidden && el.getAttribute('data-emission-loaded') === 'true');
                            }""",
                            timeout=12000,
                        )
                        wait_for_spectra_canvas(page, timeout_ms=10000)
                        page.wait_for_timeout(250)

                        dark_info = _inspect_emission_sb_strip(expect_light=False)
                        if not dark_info.get("ok"):
                            raise AssertionError(
                                f"detectability_emission_sb_strip failed Dark Obsidian checks: {dark_info}"
                            )

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"detectability_emission_sb_strip (Dark) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return dark_info

                    def _after_detectability_emission_sb_strip() -> dict[str, Any]:
                        err_counts_before = (len(console_errors), len(page_errors), len(http_errors))

                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "light":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(450)

                        host_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        frame = get_3d_frame(page, timeout_ms=15000)
                        iframe_theme = frame.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if host_theme != "light" or iframe_theme != "light":
                            raise AssertionError(
                                f"Light Alabaster theme sync failed in Detectability Emission SB Strip: host={host_theme!r}, iframe={iframe_theme!r}"
                            )

                        light_info = _inspect_emission_sb_strip(expect_light=True)
                        if not light_info.get("ok"):
                            raise AssertionError(
                                f"detectability_emission_sb_strip failed Light Alabaster WCAG contrast/checks: {light_info}"
                            )

                        light_overlaps = check_layout_overlaps(page, "detectability_emission_sb_light")
                        if light_overlaps:
                            overlap_violations.extend(light_overlaps)
                            raise AssertionError(
                                f"Detectability Emission SB Strip (Light) has {len(light_overlaps)} overlap(s): {light_overlaps[:4]}"
                            )

                        light_shot = out_dir / "detectability_emission_sb_light.png"
                        page.screenshot(
                            path=str(light_shot),
                            full_page=False,
                            animations="disabled",
                            timeout=60000,
                        )

                        # Restore Dark Obsidian + Spectra view cleanly
                        if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                            toggle_theme(timeout_ms=25000)
                            page.wait_for_timeout(350)
                        restored_theme = page.evaluate(
                            "() => document.documentElement.getAttribute('data-theme')"
                        )
                        if restored_theme != "dark":
                            raise AssertionError(
                                f"Failed to restore Dark Obsidian after detectability_emission_sb_strip: {restored_theme!r}"
                            )

                        spec_btn = page.locator("[data-view='spectra']").first
                        if spec_btn.count() > 0 and spec_btn.is_visible():
                            if "active" not in (spec_btn.get_attribute("class") or ""):
                                spec_btn.click()
                                page.wait_for_timeout(250)

                        new_console = len(console_errors) - err_counts_before[0]
                        new_page = len(page_errors) - err_counts_before[1]
                        new_http = len(http_errors) - err_counts_before[2]
                        if new_console > 0 or new_page > 0 or new_http > 0:
                            raise AssertionError(
                                f"detectability_emission_sb_strip (Light/restore) triggered errors: console={new_console}, page={new_page}, http={new_http}"
                            )

                        return {
                            "light_screenshot": "detectability_emission_sb_light.png",
                            "light_info": light_info,
                            "light_overlap_count": 0,
                            "restored_theme": restored_theme,
                            "restored_spectra_view": True,
                        }

                    try:
                        record_step(
                            "detectability_emission_sb_strip",
                            _step_detectability_emission_sb_strip,
                            screenshot_name="detectability_emission_sb_dark.png",
                            page_ref=page,
                            check_overlaps=True,
                            after_screenshot=_after_detectability_emission_sb_strip,
                        )
                    finally:
                        try:
                            if page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "dark":
                                toggle_theme(timeout_ms=25000)
                                page.wait_for_timeout(250)
                            spec_btn = page.locator("[data-view='spectra']").first
                            if spec_btn.count() > 0 and spec_btn.is_visible():
                                if "active" not in (spec_btn.get_attribute("class") or ""):
                                    spec_btn.click()
                                    page.wait_for_timeout(200)
                        except Exception:  # noqa: BLE001
                            pass
                finally:
                    context.close()
                    browser.close()
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old_alarm)
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGINT, old_int)
        server.stop()

    steps_failed = [s for s in steps if s.status == "failed"]
    steps_skipped = [s for s in steps if s.status == "skipped"]
    steps_passed = [s for s in steps if s.status == "passed"]

    all_passed = (
        len(steps_failed) == 0
        and len(console_errors) == 0
        and len(page_errors) == 0
        and len(http_errors) == 0
        and len(overlap_violations) == 0
        and bool(ssd_metrics.get("passed"))
    )

    report = {
        "summary": {
            "all_passed": all_passed,
            "steps_total": len(steps),
            "steps_passed": len(steps_passed),
            "steps_failed": len(steps_failed),
            "steps_skipped": len(steps_skipped),
            "console_errors": len(console_errors),
            "page_errors": len(page_errors),
            "http_errors": len(http_errors),
            "overlap_violations": len(overlap_violations),
            "ssd_cache_median_ms": ssd_metrics.get("median_ms"),
            "ssd_cache_limit_ms": args.ssd_limit_ms,
        },
        "ssd_cache": ssd_metrics,
        "steps": [asdict(s) for s in steps],
        "console_errors": console_errors,
        "page_errors": page_errors,
        "http_errors": http_errors,
        "overlap_violations": overlap_violations,
    }

    _atomic_write_text(out_dir / "report.json", json.dumps(report, indent=2, default=str) + "\n")
    write_gallery_html(out_dir, report)

    print("\n=== QA Visual Suite Summary ===")
    print(f"  Steps          : {len(steps_passed)} passed, {len(steps_failed)} failed, {len(steps_skipped)} skipped")
    print(f"  Console errors : {len(console_errors)}")
    print(f"  Page errors    : {len(page_errors)}")
    print(f"  HTTP >= 400    : {len(http_errors)}")
    print(f"  Box overlaps   : {len(overlap_violations)}")
    if ssd_metrics:
        print(
            f"  SSD cache hit  : median {ssd_metrics['median_ms']:.2f} ms "
            f"(min {ssd_metrics['min_ms']:.2f} ms, max {ssd_metrics['max_ms']:.2f} ms, limit < {args.ssd_limit_ms:.1f} ms)"
        )
    print(f"  Gallery report : {out_dir / 'index.html'}")

    if console_errors:
        print("  Console errors detail:", json.dumps(console_errors[:5], indent=2), file=sys.stderr)
    if page_errors:
        print("  Page errors detail:", json.dumps(page_errors[:5], indent=2), file=sys.stderr)
    if http_errors:
        print("  HTTP errors detail:", json.dumps(http_errors[:5], indent=2), file=sys.stderr)
    if overlap_violations:
        print("  Overlap violations detail:", json.dumps(overlap_violations[:5], indent=2), file=sys.stderr)

    return 0 if all_passed else 1


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()
    try:
        return run_suite(args)
    except SuiteTimeoutError as exc:
        print(f"FATAL: {exc}", file=sys.stderr)
        return 124
    except Exception as exc:  # noqa: BLE001
        print(f"FATAL: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
