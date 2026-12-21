#!/usr/bin/env python3
"""Real-data star / dust parity with the CGM Atlas (live network, software GL).

scripts/e2e_atlas_parity.py checks the final shader on three synthetic cubes. This one opens real hosted galaxies
(scripts/tests/fixtures/atlas_parity_live/galaxies.json: TNG50 default and mwm31 sets 0 to 3, Auriga, FIRE-2, SIMBA, Illustris,
TNG100, TNG300, CAMELS) in BOTH viewers, the CGM Atlas (cgm-atlas HEAD, cloned at run time) and HaloSight (this checkout), with the
same camera presets, the same forced canvas size and deterministic software GL (SwiftShader), and compares the frames.

Fails (exit 1) when, for any galaxy: a view differs from the Atlas by more than --mean-tol (mean abs difference, 0-255), a star cube
has no hosted gzip copy (404), HaloSight drew an INEXACT decode, a viewer did not settle or threw, or a galaxy could not be rendered.
Hugging Face is read through a local cache that retries 429 and 5xx; both viewers are served the same bytes.

  python scripts/e2e_atlas_parity_live.py --out DIR [--n 12] [--only LABEL,LABEL] [--jobs 3] [--atlas-dir PATH]
Env:    CGS_CHROME (browser binary, default Playwright's), CGS_ATLAS_REPO (clone URL override)
Exit:   0 pass, 1 a check failed, 2 Playwright, NumPy or Pillow missing.
Limit: in software GL only the coarse star level (S1) binds even when zoomed, so the LOD cross-fade between star levels is NOT exercised
(mutation-checked: removing it is not detected). The check proves the decode, the data and the coarse-level look, not the fine levels.
Not a required check: it needs the network, and takes about 10 minutes per galaxy on 2 cores.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import multiprocessing as mp
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ProcessPoolExecutor
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GAL = ROOT / "scripts" / "tests" / "fixtures" / "atlas_parity_live" / "galaxies.json"
ATLAS_REPO = os.environ.get("CGS_ATLAS_REPO", "https://github.com/tanmay-starslab/cgm-atlas.git")
HF_PREFIX = "https://huggingface.co/datasets/tanmay-starslab/"
FLAGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-gpu-vsync"]
VIEWS = {"stars": dict(on=True, dust=False, gasMix=0), "all": dict(on=True, dust=True, gasMix=0.85),
         "gas": dict(on=False, dust=True, gasMix=0.85), "stars_dust": dict(on=True, dust=True, gasMix=0)}
MEAN_TOL = 2.0  # mean abs difference on 0-255; the audit measured 0.27 to 1.05 per galaxy


def galaxies():
    return json.loads(GAL.read_text())["galaxies"]


def _validate_http_url(url: str) -> str:
    """Validate that a URL uses http:// or https:// with a clean host and valid port."""
    if not isinstance(url, str):
        raise ValueError(f"Invalid URL {url!r}: expected a string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        raise ValueError("Invalid URL: control characters are not allowed")
    cleaned = url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Invalid URL {url!r}: only http:// and https:// URLs with a host are allowed")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError("Invalid URL: embedded credentials (userinfo) are not allowed")
    if "\\" in parsed.netloc:
        raise ValueError("Invalid URL: backslash is not allowed in host authority")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in URL {url!r}: {exc}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Invalid port {port} in URL {url!r}: must be in 1..=65535")
    return cleaned


def _validate_hf_url(url: str) -> str:
    """Validate that a URL is a safe https:// URL confined to HF_PREFIX without '..' segments."""
    cleaned = _validate_http_url(url)
    if not cleaned.startswith(HF_PREFIX):
        raise ValueError(f"URL {url!r} is outside {HF_PREFIX}")
    decoded_path = urllib.parse.unquote(urllib.parse.urlsplit(cleaned).path)
    if ".." in decoded_path.split("/"):
        raise ValueError(f"URL {url!r} contains path traversal segment")
    return cleaned


def _parse_retry_after(headers, fallback: float, max_seconds: float = 60.0) -> float:
    """Parse numeric Retry-After seconds safely, falling back on missing/non-numeric/non-finite values."""
    if not headers:
        return min(max_seconds, fallback)
    raw = str(headers.get("Retry-After") or "").strip()
    if not raw:
        return min(max_seconds, fallback)
    try:
        val = float(raw)
    except ValueError:
        return min(max_seconds, fallback)
    if not math.isfinite(val) or val < 0.0:
        return min(max_seconds, fallback)
    return min(max_seconds, val)


def _parse_size(spec: str) -> list[int]:
    """Parse a positive integer canvas size formatted as 'WxH'."""
    parts = spec.lower().split("x")
    if len(parts) != 2 or not all(p.strip().isascii() and p.strip().isdigit() for p in parts):
        raise ValueError(f"Invalid --size {spec!r}: expected WxH with positive integers")
    w, h = int(parts[0]), int(parts[1])
    if w <= 0 or h <= 0:
        raise ValueError(f"Invalid --size {spec!r}: width and height must be positive")
    return [w, h]


# ---------------------------------------------------------------- static servers with a retrying Hugging Face cache
def hf_fetch(url: str, cache: Path) -> tuple[Path, str]:
    """Download url once into cache (shared by every process); retry 429 and 5xx with backoff. Returns (file, content type)."""
    clean_url = _validate_http_url(url)
    cache.mkdir(parents=True, exist_ok=True)
    # nosemgrep: python.lang.security.insecure-hash-algorithms.insecure-hash-algorithm-sha1
    f = cache / hashlib.sha1(clean_url.encode(), usedforsecurity=False).hexdigest()
    ct_path = f.with_suffix(".ct")
    if f.exists() and ct_path.exists():
        return f, ct_path.read_text(encoding="utf-8")
    last: Exception | None = None
    for k in range(7):
        tmp = f.with_name(f"{f.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        ct_tmp = f.with_name(f"{f.name}.{os.getpid()}.{threading.get_ident()}.ct.tmp")
        try:
            req = urllib.request.Request(clean_url, headers={"User-Agent": "halosight-atlas-parity"})
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
            with urllib.request.urlopen(req, timeout=180) as r:  # nosec B310
                with open(tmp, "wb") as o:
                    shutil.copyfileobj(r, o, 1 << 20)
                ct = (r.headers.get("Content-Type") if r.headers else None) or "application/octet-stream"
            ct_tmp.write_text(ct, encoding="utf-8")
            os.replace(tmp, f)
            os.replace(ct_tmp, ct_path)
            return f, ct
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 404 or (e.code < 500 and e.code != 429):
                raise
            delay = _parse_retry_after(e.headers, float(2 ** (k + 1)))
            e.close()
            time.sleep(delay)
        except Exception as e:  # network blips
            last = e
            time.sleep(2 ** (k + 1))
        finally:
            for leftover in (tmp, ct_tmp):
                if leftover.exists():
                    try:
                        leftover.unlink()
                    except OSError:
                        pass
    if last is not None:
        raise last
    raise RuntimeError(f"Failed to fetch {clean_url}")


def serve(directory: Path, cache: Path) -> ThreadingHTTPServer:
    class H(SimpleHTTPRequestHandler):
        def __init__(s, *a, **k):
            super().__init__(*a, directory=str(directory), **k)

        def log_message(s, *a):
            pass

        def end_headers(s):
            s.send_header("Access-Control-Allow-Origin", "*")
            super().end_headers()

        def do_GET(s):
            u = urllib.parse.urlparse(s.path)
            if u.path != "/api/hf-cache":
                return super().do_GET()
            url = urllib.parse.parse_qs(u.query).get("url", [""])[0]
            try:
                url = _validate_hf_url(url)
            except ValueError:
                return s.send_error(403)
            try:
                f, ct = hf_fetch(url, cache)
            except urllib.error.HTTPError as e:
                return s.send_error(e.code)
            except Exception:
                return s.send_error(502)
            s.send_response(200)
            s.send_header("Content-Type", ct)
            s.send_header("Content-Length", str(f.stat().st_size))
            s.send_header("Cache-Control", "no-store")
            s.end_headers()
            with open(f, "rb") as i:
                shutil.copyfileobj(i, s.wfile, 1 << 20)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)  # an OS-chosen port: never the owner's 8790 or 8890
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def halosight_dir(tmp: Path) -> Path:
    """portals/cgm at /, its js/ overlaid on portals/shared/js (the app server's fallback), shared/ and learn/ beside it (symlinks only)."""
    d = tmp / "halosight"
    d.mkdir()
    for p in (ROOT / "portals" / "cgm").iterdir():
        if p.name != "js":
            (d / p.name).symlink_to(p)
    (d / "js").mkdir()
    for src in (ROOT / "portals" / "shared" / "js", ROOT / "portals" / "cgm" / "js"):  # cgm wins
        for p in src.iterdir():
            if (d / "js" / p.name).is_symlink():
                (d / "js" / p.name).unlink()
            (d / "js" / p.name).symlink_to(p)
    for n in ("shared", "learn"):
        if (ROOT / "portals" / n).exists():
            (d / n).symlink_to(ROOT / "portals" / n)
    return d


def atlas_dir(given: str | None, tmp: Path) -> tuple[Path, str]:
    if given:
        root = Path(given)
    else:
        root = tmp / "cgm-atlas"
        subprocess.run(["git", "clone", "-q", "--depth", "1", ATLAS_REPO, str(root)], check=True)
    sha = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip() or "unknown"
    page = root / "docs" / "tng50" if (root / "docs" / "tng50" / "index.html").exists() else root
    return page, sha


# ---------------------------------------------------------------- one browser run: one build, one galaxy, every view
def set_stage_js(w, h):
    return f"""(()=>{{let st=document.getElementById("pl-stage"); if(!st){{st=document.createElement("style"); st.id="pl-stage"; document.head.appendChild(st);}}
      const el=document.getElementById("v3d-stage"); let kx=1, ky=1;
      for(let i=0;i<3;i++){{ st.textContent="#v3d-stage{{position:fixed!important;left:0!important;top:0!important;width:"+({w}*kx)+"px!important;height:"+({h}*ky)+"px!important;aspect-ratio:auto!important;max-width:none!important;max-height:none!important;z-index:2147483000!important;margin:0!important;transform:none!important}}";
        const r=el.getBoundingClientRect(); if(Math.abs(r.width-{w})<1&&Math.abs(r.height-{h})<1) break; kx*=({w}/r.width)||1; ky*=({h}/r.height)||1; }}
      window.dispatchEvent(new Event("resize")); const r=el.getBoundingClientRect(); return [r.width,r.height]}})()"""


def render_job(job: dict) -> dict:
    """Runs in a child process. Returns {build, label, ok, error, frames: {key: png path}, notes: [...]}."""
    from playwright.sync_api import sync_playwright
    out = Path(job["out"]) / job["build"]
    out.mkdir(parents=True, exist_ok=True)
    res = dict(build=job["build"], label=job["label"], frames={}, errors=[], inexact=[], console=[], gl="", settle={}, levels={}, manifests=[])
    hash_, want = job["hash"], (urllib.parse.parse_qs(job["hash"]).get("g") or [None])[0]
    w, h = job["size"]
    origin = f"http://127.0.0.1:{job['port']}"
    t0 = time.time()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path=os.environ.get("CGS_CHROME") or None, args=FLAGS)
            ctx = b.new_context(viewport={"width": w, "height": h}, reduced_motion="reduce")
            pg = ctx.new_page()
            pg.set_default_timeout(job["timeout"] * 1000)
            pg.on("console", lambda m: (res["console"].append(m.text[:300]) if m.type == "error" else None) or ("INEXACT" in m.text and res["inexact"].append(m.text[:300])))
            pg.on("pageerror", lambda e: res["errors"].append(str(e)[:300]))
            pg.on("request", lambda r: re.search(r"manifest[^/]*\.json", r.url) and res["manifests"].append(r.url))
            # the Atlas fetches Hugging Face directly; the same cache serves it the same bytes (HaloSight already goes through /api/hf-cache)
            if job.get("no_gz") and job["build"] == "halosight":  # test hook: HaloSight sees a 404 for every star gzip copy
                ctx.route(re.compile(r"\.rgba\.gz"), lambda r: r.fulfill(status=404))
            ctx.route(re.compile(r"^https?://(127\.0\.0\.1|localhost):8787/"), lambda r: r.abort())  # the owner's laptop server, never probed
            ctx.route(re.compile(r"^https://huggingface\.co/datasets/tanmay-starslab/"),
                      lambda r: r.fulfill(response=r.fetch(url=f"{origin}/api/hf-cache?url={urllib.parse.quote(r.request.url, safe='')}"),
                                          headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"}))
            for att in range(3):  # a cold load can hand show3d a stale manifest; reload and retry
                pg.goto(f"{origin}/index.html#{hash_}")
                pg.wait_for_function("() => !!(window.tngApp && tngApp.show3d)", timeout=240000)
                res["gl"] = pg.evaluate("()=>{const c=document.createElement('canvas').getContext('webgl2');const e=c.getExtension('WEBGL_debug_renderer_info');return e?c.getParameter(e.UNMASKED_RENDERER_WEBGL):'?'}")
                if want:
                    pg.wait_for_function(f'() => location.hash.includes("g={want}")', timeout=240000)
                shown = pg.evaluate("location.hash")
                if want and not (urllib.parse.parse_qs(shown.lstrip("#")).get("g") or [""])[0].startswith(want):
                    if att < 2:
                        continue
                    raise RuntimeError(f"galaxy mismatch: wanted {want}, page shows {shown}")
                pg.evaluate(set_stage_js(w, h))
                r = json.loads(pg.evaluate("tngApp.show3d({species:'nH', preset:'face-on'}).then(x=>JSON.stringify(x))"))
                if r.get("ok"):
                    break
                if att == 2:
                    raise RuntimeError(f"show3d failed: {r}")
            pg.evaluate('tngViewer3d.setLines("none"); tngViewer3d.setGuides && tngViewer3d.setGuides({ring:false, scale:false})')
            for o in job["orient"]:
                for v in job["views"]:
                    pg.evaluate(f"(()=>{{const v=tngViewer3d; v.setPreset({json.dumps(o)}); v.setStars({json.dumps(VIEWS[v])});}})()")
                    ts, calm, state = time.time(), 0, "timeout"
                    while time.time() - ts < job["settle"]:
                        time.sleep(3)
                        lv = pg.evaluate("JSON.stringify(tngViewer3d.levels())")
                        calm = calm + 1 if "loading" not in lv else 0
                        if calm >= 2:
                            state = "settled"
                            break
                    url = pg.evaluate("(()=>{const v=tngViewer3d; v.drawNow(); return document.querySelector('.v3d-stage canvas').toDataURL('image/png')})()")
                    f = out / f"{job['label']}_{v}_{o}.png"
                    f.write_bytes(__import__("base64").b64decode(url.split(",", 1)[1]))
                    res["frames"][f"{v}_{o}"] = str(f)
                    res["settle"][f"{v}_{o}"] = state
                    res["levels"][f"{v}_{o}"] = lv
                    hud = pg.evaluate("document.body.innerText.includes('INEXACT decode')")
                    if hud:
                        res["inexact"].append(f"HUD shows INEXACT decode in {v} {o}")
            b.close()
    except Exception as e:
        res["error"] = f"{type(e).__name__}: {str(e)[:300]}"
    res["secs"] = round(time.time() - t0)
    return res


def star_gz_gaps(manifest_urls: list[str], cache: Path) -> list[str]:
    """Star cubes of the object whose hosted gzip copy is missing (404). Reads the manifest through the cache, HEADs each gz."""
    gaps = []
    for mu in dict.fromkeys(manifest_urls):
        u = urllib.parse.urlparse(mu)
        murl = urllib.parse.parse_qs(u.query).get("url", [mu])[0] if u.path == "/api/hf-cache" else mu
        try:
            murl = _validate_hf_url(murl)
        except ValueError:
            continue
        try:
            m = json.loads(hf_fetch(murl, cache)[0].read_bytes())
        except Exception:
            continue
        if not isinstance(m, dict):
            continue
        base = murl.rsplit("/", 1)[0] + "/"
        for c in walk_cubes(m.get("stars") or {}, "/stars"):  # tng50-viz/2 keeps star cubes under stars.cubes
            if c["gz"]:
                try:
                    gz_url = _validate_hf_url(urllib.parse.urljoin(base, c["gz"]))
                except ValueError:
                    gaps.append(c["gz"])
                    continue
                try:
                    hf_head(gz_url)
                except urllib.error.HTTPError as e:
                    if e.code == 404:
                        gaps.append(c["gz"])
    return gaps


def walk_cubes(o, name=""):
    """Every dict in a manifest that has a gz.path, with the key path it sits under."""
    if isinstance(o, dict):
        gz = o.get("gz")
        if isinstance(gz, dict) and isinstance(gz.get("path"), str) and gz["path"].strip():
            yield dict(name=name, gz=gz["path"])
        for k, v in o.items():
            yield from walk_cubes(v, f"{name}/{k}")
    elif isinstance(o, list):
        for i, v in enumerate(o):
            yield from walk_cubes(v, f"{name}/{i}")


def hf_head(url: str):
    clean_url = _validate_http_url(url)
    for k in range(6):
        try:
            req = urllib.request.Request(clean_url, method="HEAD", headers={"User-Agent": "halosight-atlas-parity"})
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
            with urllib.request.urlopen(req, timeout=60):  # nosec B310
                return
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500:
                raise
            delay = _parse_retry_after(e.headers, float(2 ** (k + 1)))
            e.close()
            time.sleep(delay)
    raise urllib.error.HTTPError(clean_url, 429, "rate limited", None, None)


# ---------------------------------------------------------------- comparison and montages
def compare(a_png: str, h_png: str):
    import numpy as np
    from PIL import Image
    with Image.open(a_png) as img_a:
        a = img_a.convert("RGB")
    with Image.open(h_png) as img_h:
        h = img_h.convert("RGB")
    if h.size != a.size:  # the portal's software-GL branch draws at half the pixel ratio; upscale it to the Atlas frame
        h = h.resize(a.size, Image.BILINEAR)
    A, H = np.asarray(a, np.int16), np.asarray(h, np.int16)
    d = np.abs(A - H)
    return float(d.mean()), a, h, np.clip(d * 4, 0, 255).astype(np.uint8)


def montage(label: str, rows: list, path: Path):
    from PIL import Image, ImageDraw
    if not rows:
        return
    w, h = rows[0][1].size
    im = Image.new("RGB", (3 * w + 8, len(rows) * (h + 14) + 14), (20, 20, 24))
    dr = ImageDraw.Draw(im)
    dr.text((4, 1), f"{label}   Atlas | HaloSight | abs diff x4", fill=(220, 220, 220))
    for i, (key, a, hs, d, mad) in enumerate(rows):
        y = 14 + i * (h + 14)
        dr.text((4, y), f"{key}  mean abs diff {mad:.2f}", fill=(220, 220, 220))
        for j, x in enumerate((a, hs, Image.fromarray(d))):
            im.paste(x, (j * (w + 4), y + 12))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--n", type=int, default=12, help="how many galaxies of galaxies.json (in order)")
    ap.add_argument("--only", default="", help="comma list of labels (overrides --n)")
    ap.add_argument("--views", default="stars,all")
    ap.add_argument("--orient", default="face-on,edge-on")
    ap.add_argument("--size", default="240x150", help="forced canvas size, identical in both viewers (software GL is slow)")
    ap.add_argument("--jobs", type=int, default=3, help="parallel browsers")
    ap.add_argument("--settle", type=int, default=900, help="seconds a view may take to finish loading")
    ap.add_argument("--timeout", type=int, default=600, help="seconds for one page step")
    ap.add_argument("--mean-tol", type=float, default=MEAN_TOL)
    ap.add_argument("--simulate-no-gz", action="store_true", help="test hook: HaloSight sees 404 for every star gzip copy (proves the lossless decode)")
    ap.add_argument("--atlas-dir", help="a cgm-atlas checkout (default: clone HEAD)")
    ap.add_argument("--cache", type=Path, help="Hugging Face cache dir (default: a temp dir)")
    a = ap.parse_args()
    try:
        import numpy  # noqa: F401
        import PIL  # noqa: F401
        import playwright  # noqa: F401
    except ImportError as e:
        print(f"ERROR: Playwright, NumPy and Pillow are required ({e})", file=sys.stderr)
        return 2
    try:
        size = _parse_size(a.size)
    except ValueError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 2
    views = [v.strip() for v in a.views.split(",") if v.strip()]
    orients = [o.strip() for o in a.orient.split(",") if o.strip()]
    if not views or any(v not in VIEWS for v in views):
        print(f"ERROR: invalid --views {a.views!r} (known: {sorted(VIEWS)})", file=sys.stderr)
        return 2
    if not orients or a.jobs < 1 or a.n < 0 or a.settle <= 0 or a.timeout <= 0 or not math.isfinite(a.mean_tol) or a.mean_tol < 0:
        print("ERROR: invalid numeric or orientation arguments", file=sys.stderr)
        return 2
    want = [s for s in a.only.split(",") if s]
    gal = [g for g in galaxies() if g["label"] in want] if want else galaxies()[: a.n]
    if want and len(gal) != len(want):
        print(f"ERROR: unknown label in --only (known: {[g['label'] for g in galaxies()]})", file=sys.stderr)
        return 2
    a.out.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="atlas-parity-live-"))
    cache = a.cache or tmp / "hf"
    cache.mkdir(parents=True, exist_ok=True)
    try:
        adir, sha = atlas_dir(a.atlas_dir, tmp)
        hs_sha = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
        servers = {"atlas": serve(adir, cache), "halosight": serve(halosight_dir(tmp), cache)}
        print(f"Atlas {sha}, HaloSight {hs_sha}, {len(gal)} galaxies, views {','.join(views)} x {','.join(orients)}, canvas {a.size}, software GL")
        jobs = [dict(build=b, label=g["label"], hash=g["hash"], port=servers[b].server_address[1], out=str(a.out / "raw"), size=size,
                     views=views, orient=orients, settle=a.settle, timeout=a.timeout, no_gz=a.simulate_no_gz) for g in gal for b in ("atlas", "halosight")]
        with ProcessPoolExecutor(a.jobs, mp_context=mp.get_context("spawn")) as ex:
            results = list(ex.map(render_job, jobs))
        by = {(r["build"], r["label"]): r for r in results}
        report, bad = [], 0
        for g in gal:
            L = g["label"]
            ra, rh = by[("atlas", L)], by[("halosight", L)]
            fails, mads, rows = [], {}, []
            for r, nm in ((ra, "Atlas"), (rh, "HaloSight")):
                if r.get("error"):
                    fails.append(f"{nm} did not render: {r['error']}")
                fails += [f"{nm} page error: {e}" for e in r["errors"][:2]]
                fails += [f"{nm} view {k} did not settle" for k, s in r["settle"].items() if s != "settled"]
            fails += [f"HaloSight {m}" for m in dict.fromkeys(rh["inexact"])]
            if not (rh["manifests"] or ra["manifests"]):
                fails.append("no manifest request seen, so no star cube was checked for a gzip copy")
            gaps = star_gz_gaps(rh["manifests"] + ra["manifests"], cache)
            fails += [f"no gzip copy hosted for star cube {g_}" for g_ in gaps[:3]] + ([f"{len(gaps)} star cubes without gzip in all"] if len(gaps) > 3 else [])
            for k, fa in ra["frames"].items():
                if k in rh["frames"]:
                    mad, ia, ih, d = compare(fa, rh["frames"][k])
                    mads[k] = round(mad, 3)
                    rows.append((k, ia, ih, d, mad))
                    if mad > a.mean_tol:
                        fails.append(f"view {k} mean abs diff {mad:.2f} > {a.mean_tol}")
            if not mads:
                fails.append("no frame pair to compare")
            montage(L, rows, a.out / "montages" / f"{L}.png")
            bad += bool(fails)
            report.append(dict(label=L, dataset=g["dataset"], mad=mads, mad_max=max(mads.values(), default=None),
                               secs=dict(atlas=ra["secs"], halosight=rh["secs"]), levels=dict(atlas=ra["levels"], halosight=rh["levels"]), gl=rh["gl"], gz_gaps=len(gaps), fails=fails))
            print(f"{'FAIL' if fails else 'ok  '} {L:20s} max mean abs diff {max(mads.values(), default=float('nan')):6.2f} (<= {a.mean_tol})  "
                  + "  ".join(f"{k} {v:.2f}" for k, v in mads.items()))
            for f_ in fails:
                print(f"       {f_}")
        (a.out / "report.json").write_text(json.dumps(dict(atlas=sha, halosight=hs_sha, mean_tol=a.mean_tol, size=a.size, galaxies=report), indent=1))
        print(f"{len(gal) - bad} of {len(gal)} galaxies pass")
        return 1 if bad else 0
    finally:
        for s in locals().get("servers", {}).values():
            s.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
