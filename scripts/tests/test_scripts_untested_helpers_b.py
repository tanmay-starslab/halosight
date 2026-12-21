"""Offline unit & edge-case tests for check_portal_exports, _cgs_http_common, and release_checks."""

from __future__ import annotations

import array
import base64
import importlib
import json
import ssl
import struct
import subprocess
import sys
import time
import types
from pathlib import Path
from typing import Any
from unittest import mock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
PORTAL_ASSETS_DIR = SCRIPTS_DIR / "portal_assets"
for _p in (str(SCRIPTS_DIR), str(PORTAL_ASSETS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

http_common = importlib.import_module("_cgs_http_common")
cpe = importlib.import_module("check_portal_exports")
release_checks = importlib.import_module("release_checks")


# ---------------------------------------------------------------------------
# Helpers for synthetic fixtures (no real keys or secret literals)
# ---------------------------------------------------------------------------


def _make_minisign_pubkey(prefix: bytes = b"Ed") -> str:
    raw_key = base64.b64encode(prefix + b"\x11" * 40).decode("ascii")
    body = f"untrusted comment: dummy pubkey for unit tests\n{raw_key}".encode("utf-8")
    return base64.b64encode(body).decode("ascii")


def _make_minisign_sig(prefix: bytes = b"ED", fill: bytes = b"\x22") -> str:
    sig_body = base64.b64encode(prefix + fill * 72).decode("ascii")
    glob = base64.b64encode(fill * 64).decode("ascii")
    body = "\n".join(
        [
            "untrusted comment: dummy sig for unit tests",
            sig_body,
            "trusted comment: unit-test",
            glob,
        ]
    ).encode("utf-8")
    return base64.b64encode(body).decode("ascii")


def _pack_cgsbin(head: Any, data: bytes = b"") -> bytes:
    raw_head = json.dumps(head).encode("utf-8")
    return b"CGSBIN01" + struct.pack("<I", len(raw_head)) + raw_head + data


def _write_file(path: Path, content: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path


def _scaffold_release_dir(base: Path, version: str = "1.2.3") -> tuple[Path, str, dict[str, dict[str, str]]]:
    base.mkdir(parents=True, exist_ok=True)
    installers = [
        f"HaloSight_{version}_aarch64.dmg",
        f"HaloSight_{version}_x64.dmg",
        f"HaloSight_{version}_x64_en-US.msi",
        f"HaloSight_{version}_x64-setup.exe",
        f"HaloSight_{version}_amd64.AppImage",
        f"HaloSight_{version}_amd64.deb",
        f"HaloSight-{version}-1.x86_64.rpm",
    ]
    for name in installers:
        (base / name).write_bytes(b"pkg")

    sig = _make_minisign_sig()
    targets = {
        "darwin-aarch64": f"HaloSight_{version}_aarch64.app.tar.gz",
        "darwin-x86_64": f"HaloSight_{version}_x64.app.tar.gz",
        "windows-x86_64": f"HaloSight_{version}_x64-setup.exe",
        "linux-x86_64": f"HaloSight_{version}_amd64.AppImage",
    }
    platforms: dict[str, dict[str, str]] = {}
    for target, fname in targets.items():
        (base / fname).write_bytes(b"bin")
        (base / f"{fname}.sig").write_text(sig, encoding="utf-8")
        platforms[target] = {
            "url": f"https://github.com/tanmay-starslab/halosight/releases/download/v{version}/{fname}",
            "signature": sig,
        }
    (base / "latest.json").write_text(
        json.dumps({"version": version, "platforms": platforms}),
        encoding="utf-8",
    )
    return base, sig, platforms


# ===========================================================================
# 1. scripts/portal_assets/check_portal_exports.py
# ===========================================================================


def test_cpe_comment_stripping_preserves_newlines_strings_and_regex_literals() -> None:
    src = (
        'const url = "https://example.com/*not-a-comment*/";\n'
        "// /* this must not swallow the next line\n"
        "export const realVal = 1; // , fakeVal = 2\n"
        "const re = /[\"']/g;\n"
        "const tpl = `keep // ${1} /* ok */`;\n"
        "/* multi\nline\ncomment */\n"
        "export function afterBlock() {}\n"
    )
    stripped = cpe._strip_js_comments(src)
    assert '"https://example.com/*not-a-comment*/"' in stripped
    assert "`keep // ${1} /* ok */`" in stripped
    assert "fakeVal" not in stripped
    assert stripped.count("\n") == src.count("\n")
    assert cpe._parse_direct_exports(src) == {"realVal", "afterBlock"}

    unclosed = "export const ok = 1; /* never closed\nexport const hidden = 2;\n"
    assert cpe._parse_direct_exports(unclosed) == {"ok"}

    assert cpe._strip_clause_comments("a, /* b, */ c // , d") == "a,  c "
    assert cpe._strip_spec_query("./mod.js?v=1#frag") == "./mod.js"


def test_cpe_parse_direct_exports_handles_strings_comments_and_multiline_as() -> None:
    js = (
        "export async function alpha() {}\n"
        "export function* gen() {}\n"
        "export class Widget {}\n"
        'export const label = "foo, bar, baz", count = fn(a, b), obj = { k: 1, m: 2 };\n'
        "export const re = /[\"']/g, afterRegex = 1, divVal = a / 2, afterDiv = /[/,]/i;\n"
        "export const single = 1 // , ghost = 2\n"
        "export {\n"
        "  localOne,\n"
        "  localTwo\n"
        "    as\n"
        "    exportedTwo,\n"
        "  type IgnoredType,\n"
        "  /* hidden */ localThree as exportedThree,\n"
        "};\n"
        "export default function defaultOnly() {}\n"
    )
    assert cpe._parse_direct_exports(js) == {
        "alpha",
        "gen",
        "Widget",
        "label",
        "count",
        "obj",
        "re",
        "afterRegex",
        "divVal",
        "afterDiv",
        "single",
        "localOne",
        "exportedTwo",
        "exportedThree",
        "default",
    }


def test_cpe_parse_imports_and_linear_time_guards() -> None:
    js = (
        'import defA, { x, y\n  as\n  z, type OnlyType } from "./a.js?cache=1";\n'
        'import * as ns from "./ns.js";\n'
        'import defB, * as nsB from "./combo.js";\n'
        'import type { T } from "./types.ts";\n'
        'import "./side_effect.js#h";\n'
        'export * from "./star.js";\n'
        'export { p as q, type U } from "./re.js";\n'
        'const load = () => import("./dyn.js?v=2");\n'
        'const p = () => import("/portals/shared/js/util.js");\n'
        'const pkg = () => import("three");\n'
        "import strayToken;\n"
        'export { keep } from "./after.js";\n'
    )
    imports, dynamic = cpe._parse_imports(js)
    assert ("./a.js", ["x", "y", "default"]) in imports
    assert ("./ns.js", []) in imports
    assert ("./combo.js", ["default"]) in imports
    assert ("./side_effect.js", []) in imports
    assert ("./star.js", []) in imports
    assert ("./re.js", ["p"]) in imports
    assert ("./after.js", ["keep"]) in imports
    assert not any(spec == "./types.ts" for spec, _ in imports)
    assert dynamic == ["./dyn.js", "/portals/shared/js/util.js"]

    # Many bare `import ` statements without `from` must not cross `;` or backtrack quadratically.
    adversarial = ("import x;\n" * 2000) + 'export { ok } from "./ok.js";\n'
    t0 = time.monotonic()
    adv_imports, _ = cpe._parse_imports(adversarial)
    assert time.monotonic() - t0 < 2.0
    assert adv_imports == [("./ok.js", ["ok"])]


def test_cpe_iter_module_scripts_linear_on_unclosed_and_multiple_tags() -> None:
    html = (
        '<script type="text/javascript">ignored</script>'
        '<script TYPE="module">export const a = 1;</script>'
        "<script type='module'>import './b.js';</SCRIPT>"
        '<script type="module">unclosed tail'
    )
    bodies = cpe._iter_module_scripts(html)
    assert bodies == ["export const a = 1;", "import './b.js';", "unclosed tail"]


def test_cpe_resolution_fallbacks_and_traversal_guards(tmp_path: Path) -> None:
    portals = tmp_path / "portals"
    fallback = tmp_path / "fallback_portals"
    cgm_util = _write_file(portals / "cgm" / "js" / "util.js", "export const u = 1;\n")
    shared_net = _write_file(portals / "shared" / "js" / "net.js", "export const n = 1;\n")
    learn_idx = _write_file(fallback / "learn" / "guide.js", "export const g = 1;\n")
    secret = _write_file(tmp_path / "secret.js", "export const s = 1;\n")

    # Fallbacks
    assert cpe._resolve_served(portals, fallback, "local3d", "js/util.js") == cgm_util.resolve()
    assert cpe._resolve_served(portals, fallback, "unified3d", "js/util.js") == cgm_util.resolve()
    assert cpe._resolve_served(portals, fallback, "icm", "js/net.js") == shared_net.resolve()
    assert cpe._resolve_served(portals, fallback, "cgm", "learn/guide.js") == learn_idx.resolve()

    # Traversal / bad characters rejected
    for bad_portal, bad_inside in [
        ("..", "secret.js"),
        (".", "js/util.js"),
        ("", "js/util.js"),
        ("cgm/sub", "util.js"),
        ("cgm", "../../secret.js"),
        ("cgm", "js\\util.js"),
        ("cgm", "js/util.js\x00"),
    ]:
        assert cpe._resolve_served(portals, fallback, bad_portal, bad_inside) is None

    # Symlink escaping its portal tree is rejected
    link = portals / "cgm" / "js" / "escape.js"
    link.symlink_to(secret)
    assert cpe._resolve_served(portals, fallback, "cgm", "js/escape.js") is None

    # Relative portal spec traversal above `/portals/` is rejected
    assert cpe._resolve_portal_spec(portals, fallback, "cgm", "js", "../../shared/js/net.js") == shared_net.resolve()
    assert cpe._resolve_portal_spec(portals, fallback, "cgm", "js", "../../../secret.js") is None
    assert cpe._resolve_portal_spec(portals, fallback, "cgm", "js", "./util.js\x00") is None
    assert cpe._resolve_portal_spec(portals, fallback, "cgm", "js", ".\\util.js") is None

    # UI portal spec resolution respects portals_dir override and rejects escapes
    repo_root = tmp_path / "repo"
    override_portals = tmp_path / "override_portals"
    ui_file = _write_file(repo_root / "ui" / "src" / "app.ts", "")
    _write_file(repo_root / "portals" / "cgm" / "js" / "mod.js", "export const m = 1;\n")
    override_mod = _write_file(override_portals / "cgm" / "js" / "mod.js", "export const m = 2;\n")
    assert (
        cpe._resolve_ui_portal_spec(repo_root, override_portals, ui_file, "../../portals/cgm/js/mod.js")
        == override_mod.resolve()
    )
    escape_link = override_portals / "cgm" / "js" / "out.js"
    escape_link.symlink_to(secret)
    _write_file(repo_root / "portals" / "cgm" / "js" / "out.js", "export const x = 1;\n")
    assert cpe._resolve_ui_portal_spec(repo_root, override_portals, ui_file, "../../portals/cgm/js/out.js") is None
    assert cpe._resolve_ui_portal_spec(repo_root, override_portals, ui_file, "../../portals/cgm/js/mod.js\x00") is None


def test_cpe_collect_exports_cycle_does_not_poison_cache(tmp_path: Path) -> None:
    portals = tmp_path / "portals"
    a = _write_file(portals / "cgm" / "js" / "a.js", 'export const fa = 1;\nexport * from "./b.js";\n')
    b = _write_file(portals / "cgm" / "js" / "b.js", 'export const fb = 2;\nexport * from "./c.js";\n')
    c = _write_file(portals / "cgm" / "js" / "c.js", 'export const fc = 3;\nexport * from "./b.js";\n')
    _write_file(portals / "shared" / "js" / "d.js", 'export default 99;\nexport const fd = 4;\n')
    reexp = _write_file(
        portals / "cgm" / "js" / "reexp.js",
        'export * from "./d.js";\nexport { default as defD } from "./d.js";\n',
    )

    cache: dict[Path, set[str]] = {}
    assert cpe._collect_exports(a.resolve(), portals, None, "cgm", cache) == {"fa", "fb", "fc"}
    # Because b <-> c is a cycle, c must not have been cached without fb.
    assert cpe._collect_exports(c.resolve(), portals, None, "cgm", cache) == {"fb", "fc"}
    assert cpe._collect_exports(b.resolve(), portals, None, "cgm", cache) == {"fb", "fc"}
    assert cpe._collect_exports(reexp.resolve(), portals, None, "cgm", cache) == {"fd", "defD"}


def test_cpe_fallback_reexports_preserve_virtual_portal_precedence(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    # Shared barrel re-exports ./leaf.js; cgm/js/leaf.js must shadow shared/js/leaf.js under /portals/cgm/
    _write_file(repo / "portals" / "shared" / "js" / "barrel.js", 'export * from "./leaf.js";\n')
    _write_file(repo / "portals" / "shared" / "js" / "leaf.js", "export const sharedOnly = 1;\n")
    _write_file(repo / "portals" / "cgm" / "js" / "leaf.js", "export const cgmOnly = 2;\n")
    _write_file(repo / "portals" / "cgm" / "js" / "app.js", 'import { cgmOnly } from "./barrel.js";\nexport { cgmOnly };\n')
    _write_file(repo / "portals" / "icm" / "js" / "app.js", 'import { sharedOnly } from "./barrel.js";\nexport { sharedOnly };\n')
    # Explicit /portals/shared/... resolves against shared rather than cgm
    _write_file(
        repo / "portals" / "cgm" / "js" / "explicit_shared.js",
        'import { sharedOnly } from "/portals/shared/js/barrel.js";\nexport { sharedOnly };\n',
    )
    # local3d/unified3d fall back into cgm, while portal-specific overrides still win
    _write_file(repo / "portals" / "cgm" / "js" / "v3d_barrel.js", 'export * from "./v3d_leaf.js";\n')
    _write_file(repo / "portals" / "cgm" / "js" / "v3d_leaf.js", "export const cgmLeaf = 1;\n")
    _write_file(repo / "portals" / "local3d" / "js" / "v3d_leaf.js", "export const local3dOnly = 3;\n")
    _write_file(
        repo / "portals" / "local3d" / "index.html",
        '<script type="module">import { local3dOnly } from "./js/v3d_barrel.js";</script>',
    )
    _write_file(
        repo / "portals" / "unified3d" / "index.html",
        '<script type="module">import { cgmLeaf } from "./js/v3d_barrel.js";</script>',
    )
    # Non-fallback learn/ tree resolves relative re-exports within learn/
    _write_file(repo / "portals" / "learn" / "guide" / "js" / "mod.js", 'export * from "./sub.js";\n')
    _write_file(repo / "portals" / "learn" / "guide" / "js" / "sub.js", "export const guideSub = 4;\n")
    _write_file(
        repo / "portals" / "cgm" / "js" / "use_learn.js",
        'import { guideSub } from "../learn/guide/js/mod.js";\nexport { guideSub };\n',
    )
    # ui/src entry into icm keeps icm as virtual portal across shared fallback
    _write_file(repo / "portals" / "icm" / "js" / "icm_entry.js", 'export * from "./shared_to_icm.js";\n')
    _write_file(repo / "portals" / "shared" / "js" / "shared_to_icm.js", 'export * from "./icm_leaf.js";\n')
    _write_file(repo / "portals" / "shared" / "js" / "icm_leaf.js", "export const fallbackLeaf = 0;\n")
    _write_file(repo / "portals" / "icm" / "js" / "icm_leaf.js", "export const icmLeaf = 5;\n")
    _write_file(repo / "ui" / "src" / "main.ts", 'import { icmLeaf } from "../../portals/icm/js/icm_entry.js";\n')

    checked, violations = cpe.check_portal_exports(repo)
    assert checked >= 6
    assert violations == []

    # Under igm (which has no igm/js/leaf.js override), barrel.js falls back to shared/js/leaf.js (not cgm)
    _write_file(repo / "portals" / "igm" / "js" / "bad_app.js", 'import { cgmOnly } from "./barrel.js";\n')
    _, bad_violations = cpe.check_portal_exports(repo)
    assert bad_violations == ["[igm] igm/js/bad_app.js: './barrel.js' (shared/js/barrel.js) does not export cgmOnly"]


def test_cpe_check_portal_exports_end_to_end_and_main(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    repo = tmp_path / "repo"
    _write_file(repo / "portals" / "shared" / "js" / "shared.js", "export const sh = 1;\n")
    _write_file(repo / "portals" / "icm" / "js" / "icm_mod.js", "export const icmOnly = 1;\n")
    _write_file(
        repo / "portals" / "cgm" / "js" / "ok.js",
        'import { sh } from "./shared.js";\nexport const okVal = sh;\n',
    )
    _write_file(
        repo / "portals" / "cgm" / "index.html",
        '<script type="module">import { okVal } from "./js/ok.js";</script>',
    )
    _write_file(
        repo / "ui" / "src" / "main.ts",
        'import { icmOnly } from "../../portals/icm/js/icm_mod.js";\nexport const v = icmOnly;\n',
    )

    checked, violations = cpe.check_portal_exports(repo)
    assert checked >= 4
    assert violations == []
    assert cpe.main(["--root", str(repo)]) == 0
    assert "passed" in capsys.readouterr().out

    # Inject broken static symbol, broken dynamic import, and missing module
    _write_file(
        repo / "portals" / "cgm" / "js" / "bad.js",
        'import { missingSym } from "./shared.js";\nimport("./no_such.js");\n',
    )
    checked_bad, bad_violations = cpe.check_portal_exports(repo)
    assert checked_bad > checked
    joined = "\n".join(bad_violations)
    assert "missingSym" in joined
    assert "no_such.js" in joined
    assert cpe.main(["--root", str(repo)]) == 1
    assert "broken portal ES module" in capsys.readouterr().err

    # Non-existent root or portals_dir must fail loudly instead of passing with 0 files
    assert cpe.main(["--root", str(tmp_path / "does_not_exist")]) == 1
    assert cpe.main(["--root", str(repo), "--portals-dir", str(tmp_path / "no_portals")]) == 1


# ===========================================================================
# 2. scripts/_cgs_http_common.py
# ===========================================================================


def test_http_decode_binary_payload_edge_cases() -> None:
    f32 = array.array("f", [1.5, float("nan"), float("inf"), float("-inf")])
    f64 = array.array("d", [2.25, float("-inf")])
    if sys.byteorder != "little":
        f32.byteswap()
        f64.byteswap()
    data = f32.tobytes() + f64.tobytes()
    head = {
        "a": {"$cgsbin": ["f32", 0, 4]},
        "b": [{"$cgsbin": ["f64", len(f32.tobytes()), 2]}],
        "bad_dtype_unhashable": {"$cgsbin": [["f32"], 0, 1]},
        "bool_off": {"$cgsbin": ["f32", True, 1]},
        "neg_len": {"$cgsbin": ["f32", 0, -1]},
        "extra_key": {"$cgsbin": ["f32", 0, 1], "x": 1},
    }
    raw = _pack_cgsbin(head, data)
    for variant in (raw, bytearray(raw), memoryview(raw)):
        out = http_common.decode_binary_payload(variant)
        assert out["a"] == [1.5, None, None, None]
        assert out["b"] == [[2.25, None]]
        assert out["bad_dtype_unhashable"] == head["bad_dtype_unhashable"]
        assert out["bool_off"] == head["bool_off"]
        assert out["neg_len"] == head["neg_len"]
        assert out["extra_key"] == head["extra_key"]

    # Rejected payloads
    for bad in ("not-bytes", None, b"short", b"BADMAGIC1234", b"CGSBIN01" + struct.pack("<I", 99) + b"{}"):
        with pytest.raises(ValueError):
            http_common.decode_binary_payload(bad)  # type: ignore[arg-type]

    # Non-finite JSON constant in header
    bad_json = b"CGSBIN01" + struct.pack("<I", 9) + b'{"x":NaN}'
    with pytest.raises(ValueError, match="Non-finite"):
        http_common.decode_binary_payload(bad_json)

    # Block overrunning payload
    overrun = _pack_cgsbin({"a": {"$cgsbin": ["f32", 0, 8]}}, b"\x00" * 4)
    with pytest.raises(ValueError, match="overruns"):
        http_common.decode_binary_payload(overrun)


def test_http_retryable_and_id_validators() -> None:
    assert http_common._is_retryable_request("GET") is True
    assert http_common._is_retryable_request("  put ") is True
    assert http_common._is_retryable_request("DELETE") is True
    assert http_common._is_retryable_request("POST") is False
    assert http_common._is_retryable_request("POST", {"idempotency-key": "abc-123"}) is True
    # None / blank / non-str values must NOT make POST retryable
    assert http_common._is_retryable_request("POST", {"Idempotency-Key": None}) is False  # type: ignore[dict-item]
    assert http_common._is_retryable_request("POST", {"Idempotency-Key": "   "}) is False
    assert http_common._is_retryable_request("POST", {"Idempotency-Key": 123}) is False  # type: ignore[dict-item]
    assert http_common._is_retryable_request(None) is False  # type: ignore[arg-type]
    assert http_common._is_retryable_request("   ") is False

    assert http_common.validate_toolkit_id("trident-yt_2") == "trident-yt_2"
    for bad in ("", "Trident", "../etc", "a/b", "a b", None, 42):
        with pytest.raises(ValueError):
            http_common.validate_toolkit_id(bad)

    assert http_common.validate_task_id("job_1.run-2") == "job_1.run-2"
    for bad in ("", "..", "a..b", "a/b", "a\\b", "a b", None):
        with pytest.raises(ValueError):
            http_common.validate_task_id(bad)


def test_http_crlf_timeout_ssl_and_strict_json(monkeypatch: pytest.MonkeyPatch) -> None:
    assert http_common._validate_no_crlf("clean", "hdr") == "clean"
    for bad in ("a\rb", "a\nb", "a\x00b", None, 12):
        with pytest.raises(ValueError):
            http_common._validate_no_crlf(bad, "hdr")  # type: ignore[arg-type]

    assert http_common._validate_timeout(5) == 5.0
    assert http_common._validate_timeout("2.5") == 2.5  # type: ignore[arg-type]
    for bad in (True, False, 0, -1, float("nan"), float("inf"), None, "abc", 1 + 2j):
        with pytest.raises(ValueError):
            http_common._validate_timeout(bad)  # type: ignore[arg-type]

    sentinel = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    assert http_common._resolve_ssl_context(sentinel, "/ignored") is sentinel
    monkeypatch.setenv("CGS_CA_BUNDLE", "   ")
    assert http_common._resolve_ssl_context(None, None) is None
    with pytest.raises(ValueError, match="NUL"):
        http_common._resolve_ssl_context(None, "bad\x00.pem")
    with mock.patch.object(ssl, "create_default_context", return_value=sentinel) as mock_ctx:
        assert http_common._resolve_ssl_context(None, "/path/to/ca.pem") is sentinel
        mock_ctx.assert_called_once_with(cafile="/path/to/ca.pem")

    assert http_common._json_dumps_strict({"a": 1}) == '{"a": 1}'
    with pytest.raises(ValueError):
        http_common._json_dumps_strict({"a": float("nan")})
    with pytest.raises(ValueError):
        http_common._json_dumps_strict({"a": float("inf")})


def test_http_base_url_auth_origin_and_route_scoping() -> None:
    assert http_common.validate_base_url("http://127.0.0.1:8790/") == "http://127.0.0.1:8790"
    assert http_common.validate_base_url("http://[::1]:8790/api/") == "http://[::1]:8790/api"
    assert http_common.validate_base_url("http://127.0.0.1:8790/api?a=1") == "http://127.0.0.1:8790/api?a=1"

    for bad in (
        123,
        "ftp://example.com",
        "javascript:alert(1)",
        "http://",
        "http://user:pw@example.com",
        "http://example.com\\evil.com",
        "http://example.com\nX: y",
        "http://example.com:0",
        "http://example.com:65536",
        "http://example.com:notaport",
        "http://example.com#frag",
    ):
        with pytest.raises(ValueError):
            http_common.validate_base_url(bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        http_common.validate_base_url("http://example.com?a=1", allow_query=False)

    assert http_common.validate_auth_token(None) is None
    assert http_common.validate_auth_token("") is None
    assert http_common.validate_auth_token("placeholder-tok") == "placeholder-tok"
    for bad in (123, "tok\r\nEvil: 1", "tok\x00x"):
        with pytest.raises(ValueError):
            http_common.validate_auth_token(bad)  # type: ignore[arg-type]

    assert http_common.is_same_origin("HTTP://EXAMPLE.COM:80/a", "http://example.com/b") is True
    assert http_common.is_same_origin("https://example.com:443/a", "https://example.com") is True
    assert http_common.is_same_origin("https://example.com/a", "http://example.com/a") is False
    assert http_common.is_same_origin("http://example.com:8080/a", "http://example.com/a") is False
    assert http_common.is_same_origin("http://example.com:0/a", "http://example.com:0/a") is False
    assert http_common.is_same_origin("http://example.com\\x/a", "http://example.com/a") is False
    assert http_common._origin_tuple(None) is None  # type: ignore[arg-type]
    assert http_common._origin_tuple("http://example.com\n/a") is None

    # attach_origin_scoped_auth attaches only on exact origin and respects existing Authorization
    registered: dict[str, Any] = {}

    class _FakeCtx:
        def route(self, pattern: str, handler: Any) -> None:
            registered[pattern] = handler

    class _FakeRoute:
        def __init__(self, url: str, headers: dict[str, str] | None = None) -> None:
            self.request = types.SimpleNamespace(url=url, headers=headers or {})
            self.captured: dict[str, str] | None = None

        def continue_(self, headers: dict[str, str] | None = None) -> None:
            self.captured = headers

    handler = http_common.attach_origin_scoped_auth(_FakeCtx(), "http://127.0.0.1:8790", "unit-test-bearer")
    assert registered["**/*"] is handler

    same = _FakeRoute("http://127.0.0.1:8790/api/health")
    handler(same)
    assert same.captured == {"Authorization": "Bearer unit-test-bearer"}

    preset = _FakeRoute("http://127.0.0.1:8790/api/health", {"authorization": "Bearer existing"})
    handler(preset)
    assert preset.captured == {"authorization": "Bearer existing"}

    other = _FakeRoute("http://127.0.0.1:8790.evil.example/api/health")
    handler(other)
    assert other.captured is None

    for bad_tok in ("", "   ", "a\nb", "a\x00b"):
        with pytest.raises(ValueError):
            http_common.attach_origin_scoped_auth(_FakeCtx(), "http://127.0.0.1:8790", bad_tok)


# ===========================================================================
# 3. scripts/release_checks.py
# ===========================================================================


def test_release_checks_ref_and_minisign_edge_cases() -> None:
    assert release_checks.check_ref("push", "refs/tags/", "", "none") is not None
    assert release_checks.check_ref("push", "refs/tags/v1/2", "v1/2", "none") is not None
    assert release_checks.check_ref("push", "refs/tags/v1.0 ", "v1.0 ", "none") is not None
    assert release_checks.check_ref("push", "refs/tags/v1\n0", "v1\n0", "none") is not None
    # Whitespace-only tag_commit is treated as absent on workflow_dispatch
    assert (
        release_checks.check_ref(
            "workflow_dispatch",
            "refs/heads/main",
            "v1.2.3",
            "none",
            tag_commit="   ",
            head_commit="abc123",
        )
        is None
    )

    assert release_checks._decode_base64_strict("") is None
    assert release_checks._decode_base64_strict("AA AA") is None
    assert release_checks._decode_base64_strict("é") is None
    assert release_checks._decode_base64_strict(base64.b64encode(b"ok").decode("ascii")) == b"ok"

    assert release_checks.validate_minisign_pubkey(_make_minisign_pubkey(b"Ed")) is None
    assert release_checks.validate_minisign_pubkey(_make_minisign_pubkey(b"ED")) is None
    assert release_checks.validate_minisign_pubkey(_make_minisign_pubkey(b"XX")) is not None
    assert release_checks.validate_minisign_signature(_make_minisign_sig(b"ED")) is None
    assert release_checks.validate_minisign_signature(_make_minisign_sig(b"XX")) is not None


def test_release_checks_assets_traversal_strict_json_and_linear_match(tmp_path: Path) -> None:
    assets, sig, platforms = _scaffold_release_dir(tmp_path / "assets", version="1.2.3")
    assert release_checks.check_release_assets(assets, expected_version="v1.2.3") is None

    # Unknown required target fails instead of silently passing
    assert (
        release_checks.check_release_assets(assets, expected_version="1.2.3", required_targets=("unknown-os",))
        is not None
    )
    # Invalid expected_version values fail
    for bad_ver in ("", "v", "1.2.3/evil", "1.2.3\\evil", "1.2 3"):
        assert release_checks.check_release_assets(assets, expected_version=bad_ver) is not None

    # Stale installer of a different version fails
    stale = assets / "HaloSight_0.9.9_amd64.deb"
    stale.write_bytes(b"old")
    assert "stale installer" in (release_checks.check_release_assets(assets, expected_version="1.2.3") or "")
    stale.unlink()

    # Non-finite JSON constant in latest.json is rejected
    latest = assets / "latest.json"
    latest.write_text('{"version": "1.2.3", "platforms": {}, "notes": NaN}', encoding="utf-8")
    assert "invalid latest.json" in (release_checks.check_release_assets(assets, expected_version="1.2.3") or "")

    # Encoded path traversal (`%2e%2e`, `%2f..%2fsecret`) and query/fragment URLs are rejected
    outside = tmp_path / "secret.bin"
    outside.write_bytes(b"secret")
    (tmp_path / "secret.bin.sig").write_text(sig, encoding="utf-8")
    for bad_suffix in ("%2e%2e", "%2f..%2fsecret.bin", "HaloSight_1.2.3_x64-setup.exe?x=1", "a.exe#frag", "a\nb.exe"):
        bad_platforms = {
            **platforms,
            "linux-x86_64": {
                "url": f"https://github.com/tanmay-starslab/halosight/releases/download/v1.2.3/{bad_suffix}",
                "signature": sig,
            },
        }
        latest.write_text(json.dumps({"version": "1.2.3", "platforms": bad_platforms}), encoding="utf-8")
        assert release_checks.check_release_assets(assets, expected_version="1.2.3") is not None

    # Symlink escaping release dir is rejected
    escape_link = assets / "escaped.app.tar.gz"
    escape_link.symlink_to(outside)
    (assets / "escaped.app.tar.gz.sig").write_text(sig, encoding="utf-8")
    link_platforms = {
        **platforms,
        "darwin-aarch64": {
            "url": "https://github.com/tanmay-starslab/halosight/releases/download/v1.2.3/escaped.app.tar.gz",
            "signature": sig,
        },
    }
    latest.write_text(json.dumps({"version": "1.2.3", "platforms": link_platforms}), encoding="utf-8")
    assert "escapes" in (release_checks.check_release_assets(assets, expected_version="1.2.3") or "")

    # Linear-time installer matching on long adversarial filenames
    long_files = [tmp_path / (("arm64" * 4000) + ".txt")]
    t0 = time.monotonic()
    err = release_checks._check_standalone_installers(
        long_files, required_targets=("darwin-aarch64",), clean_version="1.2.3"
    )
    assert time.monotonic() - t0 < 1.0
    assert err is not None and "missing required" in err


def test_release_checks_tauri_resources_and_cli_errors(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    src_tauri = tmp_path / "src-tauri"
    src_tauri.mkdir()
    _write_file(tmp_path / "dist" / "index.html", "<html></html>")
    _write_file(tmp_path / "res" / "data.txt", "ok")
    conf = src_tauri / "tauri.conf.json"

    # Non-dict build/bundle must return error string instead of raising AttributeError
    for bad_conf in (
        {"build": None, "bundle": {"resources": ["../res/data.txt"]}},
        {"build": [], "bundle": {"resources": ["../res/data.txt"]}},
        {"build": {"frontendDist": "bad\x00path"}, "bundle": {"resources": ["../res/data.txt"]}},
        {"build": {"frontendDist": "../dist"}, "bundle": None},
        {"build": {"frontendDist": "../dist"}, "bundle": {"resources": []}},
        {"build": {"frontendDist": "../dist"}, "bundle": {"resources": ["../res/data.txt\x00"]}},
    ):
        conf.write_text(json.dumps(bad_conf), encoding="utf-8")
        assert release_checks.check_tauri_resources(conf) is not None

    # Valid list and dict resources pass; empty file and empty dir fail
    empty_file = tmp_path / "empty.txt"
    empty_file.write_bytes(b"")
    empty_dir = tmp_path / "empty_dir"
    empty_dir.mkdir()
    conf.write_text(
        json.dumps({"build": {"frontendDist": "../dist"}, "bundle": {"resources": {"../res/data.txt": "data.txt"}}}),
        encoding="utf-8",
    )
    assert release_checks.check_tauri_resources(conf) is None
    conf.write_text(
        json.dumps({"build": {"frontendDist": "../dist"}, "bundle": {"resources": ["../empty.txt"]}}),
        encoding="utf-8",
    )
    assert "empty" in (release_checks.check_tauri_resources(conf) or "")
    conf.write_text(
        json.dumps({"build": {"frontendDist": "../dist"}, "bundle": {"resources": ["../empty_dir"]}}),
        encoding="utf-8",
    )
    assert "empty" in (release_checks.check_tauri_resources(conf) or "")

    # updater-config unwritable output path fails cleanly with rc=1
    assert (
        release_checks.main(
            [
                "updater-config",
                "--pubkey",
                _make_minisign_pubkey(),
                "--has-private-key",
                "--out",
                str(tmp_path / "missing_dir" / "updater.conf.json"),
            ]
        )
        == 1
    )
    assert "cannot write updater config" in capsys.readouterr().err

    # glibc CLI edge cases: invalid --max, missing file, non-ELF skip, objdump failure/pass/exceed
    for bad_max in ("", "2.x", "2..35", "-1.0"):
        assert release_checks.main(["glibc", "--max", bad_max, str(empty_file)]) == 1
        assert "invalid --max" in capsys.readouterr().err

    assert release_checks.main(["glibc", "--max", "2.35", str(tmp_path / "no_such_bin")]) == 1
    assert "cannot read" in capsys.readouterr().err

    fake_elf = tmp_path / "fake.elf"
    fake_elf.write_bytes(b"\x7fELF" + b"\x00" * 16)
    with mock.patch.object(subprocess, "run", side_effect=FileNotFoundError("objdump missing")):
        assert release_checks.main(["glibc", "--max", "2.35", str(fake_elf)]) == 1
    assert "objdump failed" in capsys.readouterr().err

    ok_res = types.SimpleNamespace(stdout="(GLIBC_2.34) foo\n(GLIBC_2.9) bar\n")
    with mock.patch.object(subprocess, "run", return_value=ok_res):
        assert release_checks.main(["glibc", "--max", "2.35", str(fake_elf), str(empty_file)]) == 0
        assert release_checks.main(["glibc", "--max", "2.33", str(fake_elf)]) == 1
