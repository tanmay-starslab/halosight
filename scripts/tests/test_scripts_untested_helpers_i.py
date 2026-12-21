"""Offline unit and edge-case tests for hires_sample, make_star_gz, and upload_viz_object."""

from __future__ import annotations

import gzip
import hashlib
import importlib.util
import json
import os
import socket
import stat
import subprocess
import sys
import types
from pathlib import Path
from typing import Any

import pytest

np = pytest.importorskip("numpy")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str, suffix: str = "r8_t9w9_i") -> Any:
    mod_name = f"{name}_{suffix}"
    spec = importlib.util.spec_from_file_location(mod_name, SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def _no_leftover_tmp(directory: Path) -> list[str]:
    if not directory.exists():
        return []
    return sorted(p.name for p in directory.iterdir() if p.name.endswith(".tmp") or p.name.startswith(".dl-"))


def _block_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def _deny(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("unexpected network access in offline test")

    monkeypatch.setattr(socket, "create_connection", _deny)


class _FakeHttpError(Exception):
    def __init__(self, message: str, *, status_code: int | None = None, response_status: int | None = None) -> None:
        super().__init__(message)
        if status_code is not None:
            self.status_code = status_code
        if response_status is not None:
            self.response = types.SimpleNamespace(status_code=response_status)


class EntryNotFoundError(Exception):
    pass


class RemoteEntryNotFoundError(Exception):
    pass


class RepositoryNotFoundError(Exception):
    pass


# ---------------------------------------------------------------------------
# 1. hires_sample.py
# ---------------------------------------------------------------------------


def test_hires_sample_suite_and_schema_validation() -> None:
    hs = _load("hires_sample")
    assert hs.suite({"repo": "tng50-a", "oid": "1"}) == "TNG50-1"
    assert hs.suite({"repo": "auriga-a", "oid": "au1"}) == "Auriga"
    assert hs.suite({"repo": "fire2-a", "oid": "m12f"}) == "FIRE-2"
    assert hs.suite({"repo": "simba-a", "oid": "s1"}) == "SIMBA"
    assert hs.suite({"repo": "tng-ill", "oid": "tng100_1"}) == "TNG100-1"
    assert hs.suite({"repo": "tng-ill", "oid": "tng300_1"}) == "TNG300-1"
    assert hs.suite({"repo": "tng-ill", "oid": "ill_1"}) == "Illustris-1"
    assert hs.suite({"repo": "other", "oid": "camels_1"}) == "CAMELS"
    assert hs.suite({"repo": "other", "oid": "agora_1"}) == "AGORA"
    assert hs.suite({"repo": "", "oid": ""}) == "AGORA"

    for bad in (None, "x", [], {}, {"repo": "tng50-a"}, {"oid": "1"}, {"repo": 123, "oid": "1"}):
        with pytest.raises(ValueError):
            hs.suite(bad)


def test_hires_sample_pick_edge_cases_and_determinism() -> None:
    hs = _load("hires_sample")

    # Non-finite, negative, over-cap, and huge integer bytes are skipped cleanly.
    skipped_cat = [
        {"repo": "tng50-a", "oid": "nan", "bytes": float("nan")},
        {"repo": "tng50-a", "oid": "pinf", "bytes": float("inf")},
        {"repo": "tng50-a", "oid": "ninf", "bytes": float("-inf")},
        {"repo": "tng50-a", "oid": "neg", "bytes": -1},
        {"repo": "tng50-a", "oid": "over", "bytes": hs.CAP + 1},
        {"repo": "tng50-a", "oid": "huge", "bytes": 10**400},
        {"repo": "tng50-a", "oid": "nhuge", "bytes": -(10**400)},
    ]
    assert hs.pick(skipped_cat) == []

    # Boundary values 0 and CAP are retained.
    boundary = [
        {"repo": "tng50-a", "oid": "z", "bytes": 0},
        {"repo": "tng50-a", "oid": "cap", "bytes": hs.CAP},
    ]
    assert [r["oid"] for r in hs.pick(boundary, total=0)] == ["z", "cap"]

    # Invalid catalog / total / bytes types raise ValueError.
    for bad_cat in (None, {}, "[]", b"[]", ["not-a-dict"], [{"repo": "tng50-a", "oid": "1", "bytes": True}]):
        with pytest.raises(ValueError):
            hs.pick(bad_cat)
    for bad_bytes in (False, "100", None):
        with pytest.raises(ValueError):
            hs.pick([{"repo": "tng50-a", "oid": "1", "bytes": bad_bytes}])
    for bad_total in (-1, True, False, 1.5, "5"):
        with pytest.raises(ValueError):
            hs.pick([], total=bad_total)

    # Generator input works and duplicate TNG50-1 oids are never duplicated during padding.
    gen_cat = (
        r
        for r in [
            {"repo": "tng50-a", "oid": "dup", "bytes": 150},
            {"repo": "tng50-a", "oid": "dup", "bytes": 150},
            {"repo": "tng50-a", "oid": "488530", "bytes": 200},
            {"repo": "tng50-a", "oid": "a", "bytes": 10},
            {"repo": "tng50-a", "oid": "b", "bytes": 20},
            {"repo": "tng50-a", "oid": "c", "bytes": 30},
            {"repo": "tng50-a", "oid": "d", "bytes": 40},
            {"repo": "tng50-a", "oid": "e", "bytes": 50},
            {"repo": "tng50-a", "oid": "f", "bytes": 60},
            {"repo": "tng50-a", "oid": "g", "bytes": 70},
            {"repo": "tng50-a", "oid": "h", "bytes": 80},
            {"repo": "tng50-a", "oid": "i", "bytes": 90},
            {"repo": "tng50-a", "oid": "j", "bytes": 100},
            {"repo": "tng50-a", "oid": "k", "bytes": 110},
            {"repo": "auriga-a", "oid": "dup", "bytes": 500},
            {"repo": "fire2-a", "oid": "m12i", "bytes": 400},
        ]
    )
    picked = hs.pick(gen_cat, total=20)
    oids = [r["oid"] for r in picked]
    assert len(oids) == len(set(oids)), f"duplicate oids emitted: {oids}"
    assert "488530" in oids
    assert {"a", "b", "c"}.issubset(oids)
    assert {"m12i", "dup"}.issubset(oids)

    # Equal-bytes tie-breaking is deterministic by oid.
    ties = [{"repo": "tng50-a", "oid": f"id{i}", "bytes": 100} for i in (3, 1, 2, 0)]
    assert [r["oid"] for r in hs.pick(ties, total=0)] == ["id0", "id1", "id2", "id3"]


def test_hires_sample_cli_and_atomic_write(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any) -> None:
    hs = _load("hires_sample")

    # Missing args or invalid total exit 2.
    with pytest.raises(SystemExit) as exc1:
        hs.main([])
    assert exc1.value.code == 2
    with pytest.raises(SystemExit) as exc2:
        hs.main([str(tmp_path / "in.json"), str(tmp_path / "out.json"), "-3"])
    assert exc2.value.code == 2

    # Valid catalog containing non-finite bytes emits strict RFC 8259 JSON.
    inp = tmp_path / "cat.json"
    out = tmp_path / "nested" / "sample.json"
    inp.write_text(
        '[{"repo":"tng50-a","oid":"bad1","bytes":NaN},'
        '{"repo":"tng50-a","oid":"bad2","bytes":-Infinity},'
        '{"repo":"tng50-a","oid":"488530","bytes":123}]',
        encoding="utf-8",
    )
    assert hs.main([str(inp), str(out), "10"]) == 0
    written = json.loads(out.read_text(encoding="utf-8"))
    assert [r["oid"] for r in written] == ["488530"]
    assert "1 {'TNG50-1': 1} bytes 123 .. 123" in capsys.readouterr().out
    assert _no_leftover_tmp(out.parent) == []

    # Empty catalog prints 0 {} bytes None.
    empty = tmp_path / "empty.json"
    empty.write_text("[]", encoding="utf-8")
    assert hs.main([str(empty), str(out)]) == 0
    assert json.loads(out.read_text(encoding="utf-8")) == []
    assert "0 {} bytes None" in capsys.readouterr().out

    # Non-finite float in extra metadata fails allow_nan=False and cleans up temp file.
    nan_meta = tmp_path / "nan_meta.json"
    nan_meta.write_text('[{"repo":"tng50-a","oid":"1","bytes":10,"x":NaN}]', encoding="utf-8")
    assert hs.main([str(nan_meta), str(out)]) == 1
    assert "ERROR:" in capsys.readouterr().err
    assert json.loads(out.read_text(encoding="utf-8")) == []
    assert _no_leftover_tmp(out.parent) == []

    # os.replace failure cleans up temp file.
    def _boom(_src: Any, _dst: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(hs.os, "replace", _boom)
    assert hs.main([str(inp), str(out)]) == 1
    assert "disk full" in capsys.readouterr().err
    assert _no_leftover_tmp(out.parent) == []
    monkeypatch.undo()

    # Atomic JSON writer applies umask-respecting mode for new files and preserves existing permissions.
    old_umask = os.umask(0o022)
    try:
        perm_json = tmp_path / "perm_sample.json"
        hs._write_json_atomic(perm_json, [{"oid": "1"}])
        assert stat.S_IMODE(perm_json.stat().st_mode) == 0o644
        perm_json.chmod(0o640)
        hs._write_json_atomic(perm_json, [{"oid": "2"}])
        assert stat.S_IMODE(perm_json.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)

    # Malformed JSON / missing file via subprocess produce ERROR: without Traceback.
    bad_json = tmp_path / "bad.json"
    bad_json.write_text("{not json", encoding="utf-8")
    for path in (bad_json, tmp_path / "missing.json"):
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "hires_sample.py"), str(path), str(tmp_path / "x.json")],
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 1
        assert "ERROR:" in proc.stderr
        assert "Traceback" not in proc.stderr


# ---------------------------------------------------------------------------
# 2. make_star_gz.py
# ---------------------------------------------------------------------------


def test_make_star_gz_atlas_prealloc_and_multipart(monkeypatch: pytest.MonkeyPatch) -> None:
    msg = _load("make_star_gz")

    for bad_parts in (None, np.zeros((4, 4, 4), dtype=np.uint8), [], [np.zeros((4, 4, 4), dtype=np.uint8).tolist()]):
        with pytest.raises(ValueError):
            msg.atlas_to_raw(bad_parts, 2)

    for bad_n in (0, -2, True, False, 2.0, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="positive integer"):
            msg.atlas_to_raw([np.zeros((8, 32, 4), dtype=np.uint8)], bad_n)

    # Pre-allocation validation prevents allocating huge output cubes when parts are insufficient or too small.
    orig_zeros = msg.np.zeros
    alloc_calls: list[Any] = []

    def _spy_zeros(shape: Any, *args: Any, **kwargs: Any) -> Any:
        alloc_calls.append(shape)
        return orig_zeros(shape, *args, **kwargs)

    monkeypatch.setattr(msg.np, "zeros", _spy_zeros)
    tiny = orig_zeros((8, 8, 4), dtype=np.uint8)
    with pytest.raises(ValueError, match="missing atlas part"):
        msg.atlas_to_raw([tiny], 10_000_000)
    with pytest.raises(ValueError, match="too small"):
        msg.atlas_to_raw([tiny], 64)
    assert alloc_calls == []

    # Multi-part (n=65, 2 parts) extracts slice 64 from part 1 and preserves straight alpha with dust.
    n = 65
    p0 = orig_zeros((4 * n, 16 * n, 4), dtype=np.uint8)
    p1 = orig_zeros((4 * n, 16 * n, 4), dtype=np.uint8)
    p0[0, 0] = (10, 20, 30, 0)
    p1[0, 0] = (40, 50, 60, 128)
    raw = msg.atlas_to_raw([p0, p1], n)
    assert tuple(raw[0, 0, 0]) == (10, 20, 30, 0)
    assert tuple(raw[64, 0, 0]) == (40, 50, 60, 128)


def test_make_star_gz_path_traversal_sha_and_atomic_cleanup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any
) -> None:
    PIL = pytest.importorskip("PIL.Image")
    msg = _load("make_star_gz")

    root = tmp_path / "root"
    outside = tmp_path / "outside"
    out = tmp_path / "out"
    root.mkdir()
    outside.mkdir()
    out.mkdir()

    # Create a valid WebP outside root and symlink it into root.
    n = 4
    img = np.zeros((4 * n, 16 * n, 4), dtype=np.uint8)
    img[0, 0] = (7, 8, 9, 0)
    ext_webp = outside / "secret.webp"
    PIL.fromarray(img, "RGBA").save(ext_webp, lossless=True, exact=True)
    link_webp = root / "link.webp"
    link_webp.symlink_to(ext_webp)

    expected = msg.atlas_to_raw([img], n).tobytes()
    sha = hashlib.sha256(expected).hexdigest()

    # Invalid n fails before opening files.
    with pytest.raises(ValueError, match="positive integer"):
        msg.rebuild({"webp": {"paths": ["nonexistent.webp"]}, "raw_sha256": sha}, 0, root)

    # Path traversal in webp.paths is rejected.
    bad_rels = (
        "/etc/passwd",
        "../outside/secret.webp",
        "sub/../../outside/secret.webp",
        "a\\b.webp",
        "a\x00.webp",
        ".",
        "link.webp",
    )
    for bad_rel in bad_rels:
        with pytest.raises(ValueError):
            msg.rebuild({"webp": {"paths": [bad_rel]}, "raw_sha256": sha}, n, root)

    # Place valid WebP inside root.
    good_webp = root / "p0.webp"
    PIL.fromarray(img, "RGBA").save(good_webp, lossless=True, exact=True)

    # Non-ASCII raw_sha256 exits via SystemExit mismatch without TypeError.
    with pytest.raises(SystemExit, match="sha256 mismatch"):
        msg.rebuild({"webp": {"paths": ["p0.webp"]}, "raw_sha256": "é" * 64}, n, root)

    # DecompressionBombError is mapped to ValueError.
    def _bomb(_path: Any) -> Any:
        raise PIL.DecompressionBombError("too many pixels")

    monkeypatch.setattr(msg.Image, "open", _bomb)
    with pytest.raises(ValueError, match="image size limit"):
        msg.rebuild({"webp": {"paths": ["p0.webp"]}, "raw_sha256": sha}, n, root)
    monkeypatch.undo()

    # Path traversal in gz.path (including symlinked output dir) is rejected without writing outside out/.
    ext_sub = outside / "out_escape"
    ext_sub.mkdir()
    (out / "sym").symlink_to(ext_sub)
    for bad_gz in (str(outside / "abs.gz"), "../outside/rel.gz", "a\\b.gz", "a\x00b.gz", ".", "sym/evil.gz"):
        mp = tmp_path / "man_bad_gz.json"
        mp.write_text(
            json.dumps(
                {
                    "levels": {"S1": {"n": n}},
                    "stars": {
                        "cubes": {
                            "S1": {"webp": {"paths": ["p0.webp"]}, "raw_sha256": sha, "gz": {"path": bad_gz}}
                        }
                    },
                }
            ),
            encoding="utf-8",
        )
        assert msg.main([str(mp), str(root), str(out)]) == 1
        assert "ERROR:" in capsys.readouterr().err
    assert not (outside / "abs.gz").exists()
    assert not (outside / "rel.gz").exists()
    assert list(ext_sub.iterdir()) == []

    # sha256 mismatch creates no output subdirectories or temp files.
    clean_out = tmp_path / "clean_out"
    bad_sha_man = tmp_path / "bad_sha.json"
    bad_sha_man.write_text(
        json.dumps(
            {
                "levels": {"S1": {"n": n}},
                "stars": {
                    "cubes": {
                        "S1": {
                            "webp": {"paths": ["p0.webp"]},
                            "raw_sha256": "0" * 64,
                            "gz": {"path": "stars/s1.rgba.gz"},
                        }
                    }
                },
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(SystemExit, match="sha256 mismatch"):
        msg.main([str(bad_sha_man), str(root), str(clean_out)])
    assert not clean_out.exists()

    # Atomic write failure cleans up .tmp file cleanly.
    good_man = tmp_path / "good.json"
    good_man.write_text(
        json.dumps(
            {
                "levels": {"S1": {"n": n}},
                "stars": {
                    "cubes": {
                        "S1": {
                            "webp": {"paths": ["p0.webp"]},
                            "raw_sha256": sha,
                            "gz": {"path": "stars/s1.rgba.gz"},
                        }
                    }
                },
            }
        ),
        encoding="utf-8",
    )

    def _boom(_src: Any, _dst: Any) -> None:
        raise OSError("write failed")

    monkeypatch.setattr(msg.os, "replace", _boom)
    assert msg.main([str(good_man), str(root), str(out)]) == 1
    assert "write failed" in capsys.readouterr().err
    assert _no_leftover_tmp(out / "stars") == []
    assert not (out / "stars" / "s1.rgba.gz").exists()

    monkeypatch.undo()
    assert msg.main([str(good_man), str(root), str(out), "--level", "S1"]) == 0
    assert gzip.decompress((out / "stars" / "s1.rgba.gz").read_bytes()) == expected
    assert _no_leftover_tmp(out / "stars") == []

    # Atomic bytes writer applies umask-respecting mode for new files and preserves existing permissions.
    old_umask = os.umask(0o022)
    try:
        perm_bin = tmp_path / "perm_star.bin"
        msg._write_bytes_atomic(perm_bin, b"abc")
        assert stat.S_IMODE(perm_bin.stat().st_mode) == 0o644
        perm_bin.chmod(0o640)
        msg._write_bytes_atomic(perm_bin, b"def")
        assert stat.S_IMODE(perm_bin.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)

    # Invalid manifest shapes (non-object, bad stars/levels, NaN n) fail cleanly with return code 1.
    bad_manifests = (
        "[]",
        '{"stars": [], "levels": {}}',
        '{"stars": {"cubes": {}}, "levels": []}',
        (
            '{"stars": {"cubes": {"S1": {"gz": {"path": "x.gz"}, '
            '"webp": {"paths": ["p0.webp"]}, "raw_sha256": "aa"}}}, '
            '"levels": {"S1": {"n": NaN}}}'
        ),
    )
    for payload in bad_manifests:
        mp = tmp_path / "bad_man.json"
        mp.write_text(payload, encoding="utf-8")
        assert msg.main([str(mp), str(root), str(out)]) == 1
        assert "ERROR:" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# 3. upload_viz_object.py
# ---------------------------------------------------------------------------


def _make_staged(base: Path) -> Path:
    staged = base / "staged"
    viz = staged / "viz"
    (viz / "cubes").mkdir(parents=True)
    (viz / "manifest_v2.json").write_text('{"schema": "viz/2"}', encoding="utf-8")
    (viz / "cubes" / "a.webp").write_bytes(b"WEBP-A")
    (viz / "b.rgba.gz").write_bytes(b"GZ-B")
    return staged


def test_upload_viz_object_validators_redaction_and_status_helpers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    uvo = _load("upload_viz_object")

    assert uvo._validate_repo("tanmay-starslab/tng50-mwm31-web-0") == "tng50-mwm31-web-0"
    for bad_repo in (
        "",
        "other/repo",
        "tanmay-starslab/",
        "tanmay-starslab/.",
        "tanmay-starslab/..",
        "tanmay-starslab/a..b",
        "tanmay-starslab/a/b",
        "tanmay-starslab/bad name",
        "tanmay-starslab/../evil",
    ):
        with pytest.raises(ValueError):
            uvo._validate_repo(bad_repo)

    assert uvo._validate_object("488530") == ("488530",)
    assert uvo._validate_object("suite/obj_1-a.2") == ("suite", "obj_1-a.2")
    for bad_obj in ("", "/", "a/", "/a", "a//b", ".", "..", "../x", "a/../b", "a\\b", "a\x00b", "a..b", "bad name"):
        with pytest.raises(ValueError):
            uvo._validate_object(bad_obj)

    assert uvo._validate_revision("main") == "main"
    assert uvo._validate_revision("a" * 40) == "a" * 40
    for bad_rev in ("", " ", "main\n", "bad rev", "rev\x00"):
        with pytest.raises(ValueError):
            uvo._validate_revision(bad_rev)

    # Symlink escaping originals base is rejected.
    orig_base = tmp_path / "originals"
    outside = tmp_path / "outside"
    orig_base.mkdir()
    outside.mkdir()
    (orig_base / "repo-a").symlink_to(outside)
    with pytest.raises(ValueError, match="escapes"):
        uvo._resolve_contained_path(orig_base, ("repo-a", "obj"), "originals path")
    with pytest.raises(ValueError, match="base directory"):
        uvo._resolve_contained_path(orig_base, (), "originals path")

    # Secret redaction covers env tokens, hf_ tokens, and Bearer headers.
    monkeypatch.setenv("HF_TOKEN", "my_super_secret_env_token_xyz")
    monkeypatch.setenv("HUGGING_FACE_HUB_TOKEN", "another_hub_secret_987")
    monkeypatch.setenv("HF_API_TOKEN", "api_tok_value_555")
    raw = (
        "auth failed: my_super_secret_env_token_xyz "
        "another_hub_secret_987 api_tok_value_555 "
        "hf_AbCdEfGhIjKlMnOp Bearer tok.123+/="
    )
    redacted = uvo._redact_secrets(raw)
    for leaked in (
        "my_super_secret_env_token_xyz",
        "another_hub_secret_987",
        "api_tok_value_555",
        "hf_AbCdEfGhIjKlMnOp",
        "tok.123+/=",
    ):
        assert leaked not in redacted
    assert "***REDACTED***" in redacted

    # Short dummy env values (< 4 chars) do not mangle unrelated error text.
    monkeypatch.setenv("HF_TOKEN", "a")
    assert uvo._redact_secrets("bad status") == "bad status"

    # Status classification does not conflate 403/500/bool with 429 or 404.
    assert uvo._is_http_429(_FakeHttpError("boom", response_status=429)) is True
    assert uvo._is_http_429(_FakeHttpError("boom", status_code=429)) is True
    assert uvo._is_http_429(_FakeHttpError("HTTP 429 Too Many Requests")) is True
    assert uvo._is_http_429(_FakeHttpError("boom", status_code=500)) is False
    assert uvo._is_http_429(_FakeHttpError("boom", status_code=True)) is False
    assert uvo._is_not_found(FileNotFoundError("gone")) is True
    assert uvo._is_not_found(EntryNotFoundError("missing")) is True
    assert uvo._is_not_found(RemoteEntryNotFoundError("missing")) is True
    assert uvo._is_not_found(RepositoryNotFoundError("missing")) is True
    assert uvo._is_not_found(_FakeHttpError("nope", response_status=404)) is True
    assert uvo._is_not_found(_FakeHttpError("HTTP 404 Not Found")) is True
    assert uvo._is_not_found(_FakeHttpError("forbidden", response_status=403)) is False
    assert uvo._is_not_found(_FakeHttpError("server error", status_code=500)) is False
    assert uvo._is_not_found(_FakeHttpError("object 4040 failed")) is False


def test_upload_viz_object_retry_bounds(capsys: Any) -> None:
    uvo = _load("upload_viz_object")

    for bad in (0, -1, True, False):
        with pytest.raises(ValueError, match="max_attempts"):
            uvo._call_with_retry(lambda: 1, max_attempts=bad)
    for bad_sec in (-1, True, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="base_sec"):
            uvo._call_with_retry(lambda: 1, base_sec=bad_sec)
        with pytest.raises(ValueError, match="max_wait_sec"):
            uvo._call_with_retry(lambda: 1, max_wait_sec=bad_sec)

    # Exponential backoff capped at max_wait_sec; retry notice never leaks token.
    sleeps: list[float] = []
    calls = 0

    def _flaky() -> str:
        nonlocal calls
        calls += 1
        if calls < 4:
            raise _FakeHttpError("HTTP 429 hf_SecretTokenValue1234", response_status=429)
        return "ok"

    assert uvo._call_with_retry(_flaky, max_attempts=5, base_sec=10, max_wait_sec=25, sleep_fn=sleeps.append) == "ok"
    assert calls == 4
    assert sleeps == [10, 20, 25]
    err = capsys.readouterr().err
    assert "hf_SecretTokenValue1234" not in err
    assert "HTTP 429, retry 1/4" in err

    # Stops after max_attempts on persistent 429.
    sleeps.clear()
    calls = 0

    def _always_429() -> None:
        nonlocal calls
        calls += 1
        raise _FakeHttpError("429 Too Many Requests", status_code=429)

    with pytest.raises(_FakeHttpError):
        uvo._call_with_retry(_always_429, max_attempts=3, base_sec=5, max_wait_sec=60, sleep_fn=sleeps.append)
    assert calls == 3
    assert sleeps == [5, 10]

    # Non-429 errors fail immediately with no sleep.
    sleeps.clear()
    calls = 0

    def _fatal() -> None:
        nonlocal calls
        calls += 1
        raise _FakeHttpError("HTTP 500 Internal Server Error", status_code=500)

    with pytest.raises(_FakeHttpError):
        uvo._call_with_retry(_fatal, max_attempts=5, sleep_fn=sleeps.append)
    assert calls == 1
    assert sleeps == []

    # Float base_sec with high attempt count does not overflow int->float conversion.
    sleeps.clear()
    calls = 0

    def _eventual_ok() -> str:
        nonlocal calls
        calls += 1
        if calls <= 1026:
            raise _FakeHttpError("HTTP 429", status_code=429)
        return "done"

    assert (
        uvo._call_with_retry(
            _eventual_ok,
            max_attempts=1030,
            base_sec=30.0,
            max_wait_sec=600.0,
            sleep_fn=sleeps.append,
        )
        == "done"
    )
    assert len(sleeps) == 1026
    assert sleeps[-1] == 600.0
    capsys.readouterr()


def test_upload_viz_object_main_order_backup_404_restore_and_failures(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: Any
) -> None:
    _block_network(monkeypatch)
    uvo = _load("upload_viz_object")
    staged = _make_staged(tmp_path)
    originals = tmp_path / "originals"

    events: list[tuple[str, Any]] = []
    monkeypatch.setattr(uvo, "require_registered_repo", lambda repo, skip: events.append(("repo_check", repo, skip)))
    monkeypatch.setattr(uvo, "require_conformance", lambda s, d, skip: events.append(("conformance", s, d, skip)))

    sleeps: list[float] = []
    monkeypatch.setattr(uvo.time, "sleep", sleeps.append)

    state: dict[str, Any] = {
        "dl_exc": None,
        "dl_429_once": True,
        "dl_missing_local": False,
        "folder_429_once": True,
        "file_exc": None,
        "remote_manifest": b'{"schema": "viz/2", "old": true}',
    }

    def _fake_hf_hub_download(
        repo_id: str,
        filename: str,
        repo_type: str,
        local_dir: str,
        revision: str | None = None,
    ) -> str:
        events.append(("download", repo_id, filename, repo_type, revision))
        if state["dl_429_once"]:
            state["dl_429_once"] = False
            raise _FakeHttpError("HTTP 429 Too Many Requests", response_status=429)
        if state["dl_exc"] is not None:
            raise state["dl_exc"]
        out_file = Path(local_dir) / filename
        if state["dl_missing_local"]:
            return str(out_file)
        out_file.parent.mkdir(parents=True, exist_ok=True)
        out_file.write_bytes(state["remote_manifest"])
        return str(out_file)

    class _FakeHfApi:
        def upload_folder(self, **kwargs: Any) -> None:
            events.append(("upload_folder", kwargs["path_in_repo"], kwargs["repo_id"], list(kwargs["ignore_patterns"])))
            if state["folder_429_once"]:
                state["folder_429_once"] = False
                raise _FakeHttpError("HTTP 429", status_code=429)

        def upload_file(self, **kwargs: Any) -> None:
            events.append(("upload_file", kwargs["path_in_repo"], kwargs["repo_id"], kwargs["path_or_fileobj"]))
            if state["file_exc"] is not None:
                raise state["file_exc"]

    fake_hub = types.ModuleType("huggingface_hub")
    fake_hub.HfApi = _FakeHfApi
    fake_hub.hf_hub_download = _fake_hf_hub_download
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake_hub)

    # 1. Invalid repo / object fail before conformance or hub calls.
    with pytest.raises(SystemExit, match="repo must be under"):
        uvo.main([str(staged), "--repo", "evil/repo", "--object", "488530", "--dataset", "tng50"])
    with pytest.raises(SystemExit, match="invalid object name"):
        uvo.main([
            str(staged),
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "../escape",
            "--dataset",
            "tng50",
        ])
    assert events == []

    # 2. Missing --dataset without --skip-conformance fails.
    with pytest.raises(SystemExit, match="--dataset"):
        uvo.main([str(staged), "--repo", "tanmay-starslab/tng50-mwm31-web-0", "--object", "488530"])

    # 3. Symlinked file inside viz/ is rejected before upload.
    outside = tmp_path / "secret.txt"
    outside.write_text("nope", encoding="utf-8")
    sym_asset = staged / "viz" / "leak.webp"
    sym_asset.symlink_to(outside)
    with pytest.raises(SystemExit, match="symlink|escapes"):
        uvo.main([
            str(staged),
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "488530",
            "--dataset",
            "tng50",
        ])
    sym_asset.unlink()

    # 4. Dry run runs conformance, prints summary, and never calls Hub or creates originals.
    rc = uvo.main([
        str(staged),
        "--repo",
        "tanmay-starslab/tng50-mwm31-web-0",
        "--object",
        "488530",
        "--dataset",
        "tng50",
        "--dry-run",
    ])
    assert rc == 0
    assert [e[0] for e in events] == ["repo_check", "conformance"]
    assert "2 files, then manifest_v2.json" in capsys.readouterr().out
    assert not originals.exists()

    # 5. Full upload enforces conformance -> backup -> folder (ignore manifest) -> manifest last, with 429 retries.
    events.clear()
    sleeps.clear()
    rc = uvo.main(
        [
            str(staged),
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "488530",
            "--dataset",
            "tng50",
            "--originals",
            str(originals),
        ]
    )
    assert rc == 0
    assert [e[0] for e in events] == [
        "repo_check",
        "conformance",
        "download",
        "download",
        "upload_folder",
        "upload_folder",
        "upload_file",
    ]
    assert events[2][4] == "main"
    assert events[4][3] == ["manifest_v2.json"]
    assert events[6][1] == "488530/viz/manifest_v2.json"
    assert sleeps == [30, 30]
    saved_man = originals / "tng50-mwm31-web-0" / "488530" / "manifest_v2.json"
    assert saved_man.read_bytes() == state["remote_manifest"]
    assert _no_leftover_tmp(saved_man.parent) == []

    # 6. Restore uploads saved manifest and rejects symlinked saved manifest.
    events.clear()
    assert (
        uvo.main(
            [
                "--restore",
                "--repo",
                "tanmay-starslab/tng50-mwm31-web-0",
                "--object",
                "488530",
                "--originals",
                str(originals),
            ]
        )
        == 0
    )
    assert events == [
        ("upload_file", "488530/viz/manifest_v2.json", "tanmay-starslab/tng50-mwm31-web-0", str(saved_man))
    ]
    assert "restored" in capsys.readouterr().out

    # 7. New object (404/EntryNotFoundError) logs notice, cleans temp dir, and still uploads folder then manifest.
    events.clear()
    state["dl_exc"] = EntryNotFoundError("no such file")
    rc = uvo.main(
        [
            str(staged),
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "newobj",
            "--dataset",
            "tng50",
            "--originals",
            str(originals),
        ]
    )
    assert rc == 0
    assert "no manifest on the host yet: EntryNotFoundError" in capsys.readouterr().out
    assert [e[0] for e in events] == ["repo_check", "conformance", "download", "upload_folder", "upload_file"]
    assert _no_leftover_tmp(originals / "tng50-mwm31-web-0" / "newobj") == []

    # 8. Non-404 error on backup download aborts BEFORE upload and redacts secrets.
    events.clear()
    monkeypatch.setenv("HF_TOKEN", "topsecret_env_tok_abc")
    state["dl_exc"] = _FakeHttpError(
        "HTTP 403 forbidden topsecret_env_tok_abc hf_SecretInline1234",
        response_status=403,
    )
    rc = uvo.main(
        [
            str(staged),
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "obj403",
            "--dataset",
            "tng50",
            "--originals",
            str(originals),
        ]
    )
    assert rc == 1
    assert [e[0] for e in events] == ["repo_check", "conformance", "download"]
    err = capsys.readouterr().err
    assert "topsecret_env_tok_abc" not in err
    assert "hf_SecretInline1234" not in err
    assert "***REDACTED***" in err
    assert _no_leftover_tmp(originals / "tng50-mwm31-web-0" / "obj403") == []

    # 9. Secret-bearing upload failure on restore is redacted and returns 1.
    state["file_exc"] = _FakeHttpError("Bearer verysecret_jwt_tok_999 failed", status_code=500)
    rc = uvo.main(
        [
            "--restore",
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "488530",
            "--originals",
            str(originals),
        ]
    )
    assert rc == 1
    err = capsys.readouterr().err
    assert "verysecret_jwt_tok_999" not in err
    assert "Bearer ***REDACTED***" in err

    # 10. Symlinked saved manifest is rejected in --restore mode.
    saved_man.unlink()
    saved_man.symlink_to(outside)
    with pytest.raises(SystemExit, match="no saved original"):
        uvo.main(
            [
                "--restore",
                "--repo",
                "tanmay-starslab/tng50-mwm31-web-0",
                "--object",
                "488530",
                "--originals",
                str(originals),
            ]
        )

    # 11. os.replace failure during manifest backup cleans up .tmp and .dl-* without uploading.
    events.clear()
    state["dl_exc"] = None

    def _boom(_src: Any, _dst: Any) -> None:
        raise OSError("backup write failed")

    with monkeypatch.context() as mp:
        mp.setattr(uvo.os, "replace", _boom)
        rc = uvo.main(
            [
                str(staged),
                "--repo",
                "tanmay-starslab/tng50-mwm31-web-0",
                "--object",
                "obj_tmp",
                "--dataset",
                "tng50",
                "--originals",
                str(originals),
            ]
        )
    assert rc == 1
    assert "backup write failed" in capsys.readouterr().err
    assert [e[0] for e in events] == ["repo_check", "conformance", "download"]
    assert _no_leftover_tmp(originals / "tng50-mwm31-web-0" / "obj_tmp") == []

    # 11b. Local missing file after download is NOT swallowed as remote 404.
    events.clear()
    state["dl_missing_local"] = True
    rc = uvo.main(
        [
            str(staged),
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "obj_missing_local",
            "--dataset",
            "tng50",
            "--originals",
            str(originals),
        ]
    )
    assert rc == 1
    assert "downloaded manifest is not a regular file" in capsys.readouterr().err
    assert [e[0] for e in events] == ["repo_check", "conformance", "download"]
    state["dl_missing_local"] = False

    # 11c. Explicit --revision pins hf_hub_download revision and invalid --revision is rejected.
    events.clear()
    state["file_exc"] = None
    pinned_rev = "0123456789abcdef0123456789abcdef01234567"
    rc = uvo.main(
        [
            str(staged),
            "--repo",
            "tanmay-starslab/tng50-mwm31-web-0",
            "--object",
            "obj_pinned",
            "--dataset",
            "tng50",
            "--originals",
            str(originals),
            "--revision",
            pinned_rev,
        ]
    )
    assert rc == 0
    assert events[2][4] == pinned_rev
    with pytest.raises(SystemExit, match="invalid revision"):
        uvo.main(
            [
                str(staged),
                "--repo",
                "tanmay-starslab/tng50-mwm31-web-0",
                "--object",
                "obj_pinned",
                "--dataset",
                "tng50",
                "--revision",
                "bad rev",
            ]
        )

    # 11d. Atomic bytes writer applies umask-respecting mode and preserves existing permissions.
    old_umask = os.umask(0o022)
    try:
        perm_uvo = tmp_path / "perm_uvo.bin"
        uvo._write_bytes_atomic(perm_uvo, b"v1")
        assert stat.S_IMODE(perm_uvo.stat().st_mode) == 0o644
        perm_uvo.chmod(0o640)
        uvo._write_bytes_atomic(perm_uvo, b"v2")
        assert stat.S_IMODE(perm_uvo.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)

    # 12. Conformance failure prevents any hub call.
    events.clear()

    def _fail_conf(_s: Any, _d: Any, _skip: bool) -> None:
        events.append(("conformance_fail",))
        raise SystemExit("conformance failed")

    monkeypatch.setattr(uvo, "require_conformance", _fail_conf)
    with pytest.raises(SystemExit, match="conformance failed"):
        uvo.main(
            [str(staged), "--repo", "tanmay-starslab/tng50-mwm31-web-0", "--object", "488530", "--dataset", "tng50"]
        )
    assert events == [("repo_check", "tanmay-starslab/tng50-mwm31-web-0", False), ("conformance_fail",)]


def test_upload_viz_object_cli_subprocess_rejects_traversal(tmp_path: Path) -> None:
    staged = _make_staged(tmp_path)
    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "upload_viz_object.py"),
            str(staged),
            "--repo",
            "tanmay-starslab/../../evil",
            "--object",
            "488530",
            "--dataset",
            "tng50",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode != 0
    assert "repo must be under" in proc.stderr
    assert "Traceback" not in proc.stderr
