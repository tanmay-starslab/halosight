"""sync_portals.sh must not delete HaloSight-owned files inside the synced portal trees.

Runs a copy of the script in a temporary repo with four stub portal sources and checks that every
HALOSIGHT_KEEP path survives a full re-sync, even when the upstream source ships its own version.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "sync_portals.sh"


def keep_list():
    body = re.search(r"HALOSIGHT_KEEP=\((.*?)^\)", SCRIPT.read_text(), re.S | re.M).group(1)
    return re.findall(r'"([^"]+)"', body)


def test_keep_list_names_the_progressive_lod_files_and_they_exist():
    keep = keep_list()
    assert "shared/js/progressive_lod.js" in keep
    assert "cgm/js/viewer3d.js" in keep
    # HaloSight-born modules with no upstream copy: the 3D rule table and the fork Render Studio shim
    for rel in ("shared/js/view3d_rules.js", "shared/js/displayprefs.js", "cgm/js/renderStudioCompat.js", "cgm/js/webgpu_engine.js"):
        assert rel in keep, rel
    # HaloSight-diverged modules whose exports/URLs are imported by kept viewers, unified3d, or ui tests (#1567)
    for rel in (
        "cgm/js/vizdata.js",
        "cgm/js/cloudy_emissivity.js",
        "cgm/js/headctl.js",
        "shared/js/headctl.js",
        "shared/js/fast_viz_wasm.js",
        "shared/js/picker.js",
    ):
        assert rel in keep, rel
    for rel in keep:
        assert (REPO / "portals" / rel).is_file(), rel


def test_full_resync_keeps_halosight_owned_files(tmp_path):
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    shutil.copy2(SCRIPT, root / "scripts" / "sync_portals.sh")
    shutil.copytree(REPO / "scripts" / "portal_assets", root / "scripts" / "portal_assets")
    keep = keep_list()
    for rel in keep:
        dst = root / "portals" / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(f"// halosight copy of {rel}\n")
    src_root = tmp_path / "src"
    for portal in ("cgm", "icm", "igm", "ism"):
        js = src_root / portal / "js"
        js.mkdir(parents=True)
        (src_root / portal / "index.html").write_text("<html><head></head><body></body></html>\n")
        (js / f"{portal}_only.js").write_text(f"// {portal}\n")
    # upstream ships an older viewer3d.js: the HaloSight copy must win, with a warning
    (src_root / "cgm" / "js" / "viewer3d.js").write_text("// upstream viewer3d without progressive LOD\n")

    run = subprocess.run(
        ["bash", str(root / "scripts" / "sync_portals.sh")],
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "CGS_PORTALS_SRC": str(src_root)},
        capture_output=True,
        text=True,
        check=False,
    )
    assert run.returncode == 0, run.stderr
    for rel in keep:
        assert (root / "portals" / rel).read_text() == f"// halosight copy of {rel}\n", rel
    assert "upstream changed cgm/js/viewer3d.js" in run.stderr
    assert (root / "portals" / "icm" / "js" / "icm_only.js").is_file()


# ---- safety, provenance and injection checks (platform.portals_sync audit r3) ----

PORTALS = ("cgm", "icm", "igm", "ism")
HF_HOOK = REPO / "portals" / "shared" / "js" / "cgs-hf-cache.js"
SNIPPET = REPO / "scripts" / "portal_assets" / "head_snippet.html"
AUTH_MARK = "/* HaloSight: Cookie-free Bearer token forwarding"


def make_repo(tmp_path, html="<!doctype html>\n<html><head>\n<meta charset=\"utf-8\">\n</head><body></body></html>\n"):
    """Stub repo (script + assets + the real hf-cache hook) and four stub upstream sources."""
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    shutil.copy2(SCRIPT, root / "scripts" / "sync_portals.sh")
    shutil.copytree(REPO / "scripts" / "portal_assets", root / "scripts" / "portal_assets")
    hook = root / "portals" / "shared" / "js" / "cgs-hf-cache.js"
    hook.parent.mkdir(parents=True)
    shutil.copy2(HF_HOOK, hook)
    src = tmp_path / "src"
    for p in PORTALS:
        (src / p / "js").mkdir(parents=True)
        (src / p / "index.html").write_text(html)
        (src / p / "js" / "app.js").write_text(f"// {p} app\n")
    return root, src


def sync(root, src, *args):
    return subprocess.run(
        ["bash", str(root / "scripts" / "sync_portals.sh"), *args],
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "CGS_PORTALS_SRC": str(src)},
        capture_output=True,
        text=True,
        check=False,
    )


def snapshot(root):
    base = root / "portals"
    return {f.relative_to(base).as_posix(): f.read_bytes() for f in sorted(base.rglob("*")) if f.is_file()}


def git(cwd, *cmd):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *cmd], cwd=cwd, check=True, capture_output=True)


def test_resync_refuses_to_drop_halosight_modified_files(tmp_path):
    root, src = make_repo(tmp_path)
    assert sync(root, src).returncode == 0
    # HaloSight-only module (no upstream copy) and a HaloSight patch to an upstream file
    (root / "portals" / "shared" / "js" / "halosight_only_module.js").write_text("// halosight 3DGS\n")
    (root / "portals" / "ism" / "js" / "app.js").write_text("// ism app + halosight raymarch fix\n")
    before = snapshot(root)

    run = sync(root, src)
    assert run.returncode != 0
    assert "shared/js/halosight_only_module.js" in run.stderr and "ism/js/app.js" in run.stderr
    assert snapshot(root) == before
    assert not list((root / "portals").glob(".sync-stage.*"))

    run = sync(root, src, "--force")
    assert run.returncode == 0, run.stderr
    assert "shared/js/halosight_only_module.js" in run.stderr
    assert not (root / "portals" / "shared" / "js" / "halosight_only_module.js").exists()
    assert (root / "portals" / "ism" / "js" / "app.js").read_text() == "// ism app\n"


def test_portal_file_replaced_by_another_portals_synced_copy_is_flagged(tmp_path):
    # porting a file across portals by copying it: its hash is in the manifest, but under a different path
    root, src = make_repo(tmp_path)
    assert sync(root, src).returncode == 0
    (root / "portals" / "ism" / "js" / "app.js").write_bytes((root / "portals" / "cgm" / "js" / "app.js").read_bytes())
    before = snapshot(root)
    run = sync(root, src)
    assert run.returncode != 0 and "ism/js/app.js" in run.stderr
    assert snapshot(root) == before


def test_manifest_records_provenance_and_lets_pristine_files_update(tmp_path):
    root, src = make_repo(tmp_path)
    for p in PORTALS:
        git(src / p, "init", "-q")
        git(src / p, "add", "-A")
        git(src / p, "commit", "-qm", "init")
    git(src / "ism", "remote", "add", "origin", "https://user:ghp_secret@example.com/ism.git")
    run = sync(root, src)
    assert run.returncode == 0, run.stderr
    manifest = json.loads((root / "portals" / "SYNC_MANIFEST.json").read_text())
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=src / "ism", capture_output=True, text=True).stdout.strip()
    assert manifest["sources"]["ism"]["repo"] == "https://example.com/ism.git"  # credentials never reach the manifest
    assert manifest["sources"]["cgm"]["repo"] is None  # no origin remote
    assert manifest["sources"]["ism"]["commit"] == head and manifest["sources"]["ism"]["dirty"] is False
    files = {rel: f for rel, f in ((r, root / "portals" / r) for r in manifest["files"])}
    assert set(files) == set(snapshot(root)) - {"SYNC_MANIFEST.json"}
    for rel, f in files.items():
        assert manifest["files"][rel] == hashlib.sha256(f.read_bytes()).hexdigest(), rel

    # an upstream-only change to a file HaloSight never touched syncs without --force
    (src / "ism" / "js" / "app.js").write_text("// ism app v2\n")
    run = sync(root, src)
    assert run.returncode == 0, run.stderr
    assert (root / "portals" / "ism" / "js" / "app.js").read_text() == "// ism app v2\n"
    assert json.loads((root / "portals" / "SYNC_MANIFEST.json").read_text())["sources"]["ism"]["dirty"] is True


def test_hf_cache_hook_and_auth_snippet_survive_resync(tmp_path):
    root, src = make_repo(tmp_path, html="<!doctype html><html><HEAD data-x=1><meta charset=\"utf-8\"></HEAD><body></body></html>\n")
    for _ in range(2):  # second run must not duplicate the injection
        run = sync(root, src)
        assert run.returncode == 0, run.stderr
    hook = root / "portals" / "shared" / "js" / "cgs-hf-cache.js"
    assert hook.read_bytes() == HF_HOOK.read_bytes()
    assert "Authorization" in hook.read_text() and "XMLHttpRequest" in hook.read_text()
    for p in PORTALS:
        assert not (root / "portals" / p / "js" / "cgs-hf-cache.js").exists()
        html = (root / "portals" / p / "index.html").read_text()
        assert html.startswith("<!doctype html>")
        assert html.count(AUTH_MARK) == 1 and html.count('src="js/cgs-hf-cache.js"') == 1
        # inside <head>, after <meta charset>
        assert html.index('<meta charset="utf-8">') < html.index(AUTH_MARK) < html.index("</HEAD>")


def test_head_injection_without_head_keeps_doctype_first(tmp_path):
    root, src = make_repo(tmp_path, html="<!DOCTYPE html>\n<body>hi</body>\n")
    assert sync(root, src).returncode == 0
    html = (root / "portals" / "cgm" / "index.html").read_text()
    assert html.startswith("<!DOCTYPE html>\n") and html.count(AUTH_MARK) == 1


def test_committed_portal_heads_match_the_snippet():
    """The snippet is the single source of the HaloSight head block; each committed index.html must carry it verbatim."""
    snippet = SNIPPET.read_text()
    for p in PORTALS:
        html = (REPO / "portals" / p / "index.html").read_text()
        assert snippet in html, p
        assert html.count(AUTH_MARK) == 1, p


def test_missing_index_html_leaves_portals_untouched(tmp_path):
    root, src = make_repo(tmp_path)
    assert sync(root, src).returncode == 0
    (root / "portals" / "shared" / "js" / "progressive_lod.js").write_text("// keep\n")
    (src / "icm" / "index.html").unlink()
    before = snapshot(root)
    run = sync(root, src)
    assert run.returncode != 0 and "icm" in run.stderr
    assert snapshot(root) == before


def test_budget_is_enforced(tmp_path):
    root, src = make_repo(tmp_path)
    assert sync(root, src).returncode == 0
    before = snapshot(root)
    luts = src / "cgm" / "data" / "luts"
    luts.mkdir(parents=True)
    (luts / "big.bin").write_bytes(b"\0" * (16 * 1024 * 1024))
    run = sync(root, src)
    assert run.returncode != 0 and "budget" in run.stderr
    assert snapshot(root) == before


def test_dedup_never_overwrites_a_kept_shared_module(tmp_path):
    root, src = make_repo(tmp_path)
    lod = root / "portals" / "shared" / "js" / "progressive_lod.js"
    lod.write_text("// keep\n")
    for p in ("icm", "igm"):
        (src / p / "js" / "progressive_lod.js").write_text("// upstream lod\n")
    run = sync(root, src)
    assert run.returncode == 0, run.stderr
    assert lod.read_text() == "// keep\n"
    assert not (root / "portals" / "icm" / "js" / "progressive_lod.js").exists()


def test_dedup_only_keeps_divergent_portal_copies(tmp_path):
    root, src = make_repo(tmp_path)
    shared = root / "portals" / "shared" / "js" / "a.js"
    shared.write_text("A\n")
    for p in ("cgm", "icm"):
        (root / "portals" / p / "js").mkdir(parents=True)
        (root / "portals" / p / "js" / "a.js").write_text("B\n")
    run = sync(root, src, "--dedup-only")
    assert run.returncode == 0, run.stderr
    assert shared.read_text() == "A\n"
    for p in ("cgm", "icm"):
        assert (root / "portals" / p / "js" / "a.js").read_text() == "B\n"


def test_plain_source_dirs_inside_the_repo_record_no_commit(tmp_path):
    root, src = make_repo(tmp_path)
    git(root, "init", "-q")
    git(root, "commit", "-q", "--allow-empty", "-m", "halosight")
    shutil.move(str(src), str(root / "portals-src"))  # the default CGS_PORTALS_SRC, copied rather than symlinked
    run = subprocess.run(
        ["bash", str(root / "scripts" / "sync_portals.sh")],
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert run.returncode == 0, run.stderr
    sources = json.loads((root / "portals" / "SYNC_MANIFEST.json").read_text())["sources"]
    assert all(s["commit"] is None and s["repo"] is None for s in sources.values()), sources


def test_injection_is_idempotent_when_upstream_already_has_the_block(tmp_path):
    html = "<!doctype html>\n<html><head>\n<meta charset=\"utf-8\">\n" + SNIPPET.read_text() + "</head></html>\n"
    root, src = make_repo(tmp_path, html=html)
    assert sync(root, src).returncode == 0
    for p in PORTALS:
        assert (root / "portals" / p / "index.html").read_text() == html, p


def test_committed_synced_trees_fit_the_budget():
    budget = int(re.search(r"BUDGET_BYTES=\$\(\((\d+) \* 1024 \* 1024\)\)", SCRIPT.read_text()).group(1)) * 2**20
    total = sum(f.stat().st_size for d in ("cgm", "icm", "igm", "ism", "shared") for f in (REPO / "portals" / d).rglob("*") if f.is_file())
    assert total <= budget, f"portals/ synced trees are {total / 2**20:.1f} MiB, budget {budget / 2**20:.0f} MiB"


def test_committed_portals_and_ui_exports_resolve():
    checker = REPO / "scripts" / "portal_assets" / "check_portal_exports.py"
    run = subprocess.run(
        ["python3", str(checker), "--root", str(REPO)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert run.returncode == 0, run.stderr + run.stdout


def test_resync_keeps_cgm_exports_when_upstream_lacks_them(tmp_path):
    """Issue #1567: re-syncing against cgm-atlas without HaloSight exports keeps vizdata/raymarch exports intact."""
    root, src = make_repo(tmp_path)
    cgm_local = root / "portals" / "cgm" / "js"
    shared_local = root / "portals" / "shared" / "js"
    cgm_local.mkdir(parents=True)
    shared_local.mkdir(parents=True, exist_ok=True)
    (cgm_local / "viewer3d.js").write_text(
        'import { multiMessengerList, ismFieldList } from "./vizdata.js";\n'
        'import { macroMax, packMacro } from "./raymarch.js";\n'
        "export { multiMessengerList, ismFieldList, macroMax, packMacro };\n"
    )
    (cgm_local / "vizdata.js").write_text(
        "export function multiMessengerList() { return []; }\n"
        "export function ismFieldList() { return []; }\n"
    )
    (shared_local / "raymarch.js").write_text(
        "export function macroMax() { return 0; }\n"
        "export function packMacro() { return null; }\n"
    )

    # Upstream cgm-atlas has older vizdata.js, raymarch.js, and viewer3d.js lacking those exports
    (src / "cgm" / "js" / "vizdata.js").write_text("export const SCHEMA = 'tng50-viz/2';\n")
    (src / "cgm" / "js" / "raymarch.js").write_text("export function makeMaterial() {}\n")
    (src / "cgm" / "js" / "viewer3d.js").write_text("import { makeMaterial } from './raymarch.js';\nexport { makeMaterial };\n")

    run = sync(root, src, "--force")
    assert run.returncode == 0, run.stderr
    assert "multiMessengerList" in (cgm_local / "vizdata.js").read_text()
    assert "macroMax" in (shared_local / "raymarch.js").read_text()
    assert not (cgm_local / "raymarch.js").exists()
    assert "multiMessengerList" in (cgm_local / "viewer3d.js").read_text()


def test_resync_refuses_to_break_vendored_exports_even_with_force(tmp_path):
    """Even with --force, sync_portals.sh must abort before swapping if any vendored import/export breaks."""
    root, src = make_repo(tmp_path)
    # Kept viewer imports temetList from non-kept ./temet.js, and ui/src imports helperExport from shared/js/helper.js
    cgm_local = root / "portals" / "cgm" / "js"
    cgm_local.mkdir(parents=True)
    (cgm_local / "viewer3d.js").write_text('import { temetList } from "./temet.js";\nexport { temetList };\n')
    (src / "cgm" / "js" / "temet.js").write_text("export function temetList() { return []; }\n")
    for p in ("icm", "igm"):
        (src / p / "js" / "helper.js").write_text("export const helperExport = 1;\n")
    ui_test = root / "ui" / "src" / "check.ts"
    ui_test.parent.mkdir(parents=True)
    ui_test.write_text('import { helperExport } from "../../portals/shared/js/helper.js";\nexport { helperExport };\n')

    assert sync(root, src, "--force").returncode == 0

    # Case 1: upstream drops temetList export from non-kept temet.js
    (src / "cgm" / "js" / "temet.js").write_text("export const OTHER = 1;\n")
    before = snapshot(root)
    run = sync(root, src, "--force")
    assert run.returncode != 0
    assert "temetList" in run.stderr
    assert snapshot(root) == before
    assert not list((root / "portals").glob(".sync-stage.*"))

    # Restore temet.js; Case 2: upstream drops helperExport imported by ui/src
    (src / "cgm" / "js" / "temet.js").write_text("export function temetList() { return []; }\n")
    for p in ("icm", "igm"):
        (src / p / "js" / "helper.js").write_text("export const renamedExport = 1;\n")
    before = snapshot(root)
    run = sync(root, src, "--force")
    assert run.returncode != 0
    assert "helperExport" in run.stderr
    assert snapshot(root) == before
    assert not list((root / "portals").glob(".sync-stage.*"))
