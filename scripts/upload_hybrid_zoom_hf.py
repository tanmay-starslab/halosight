#!/usr/bin/env python3
"""Upload a hybrid-zoom native gas pack (gas.cgsn, gas.cgs-idx, pack.json) to a Hugging Face dataset.

NOT run by CI or by the agent that wrote it: the owner logs in first (`huggingface-cli login` or HF_TOKEN).
The dataset is created PRIVATE unless --public is given. These are per-cell TNG50 data, so check the
IllustrisTNG terms of use before making it public.

    python scripts/upload_hybrid_zoom_hf.py PACK_DIR --dry-run
    python scripts/upload_hybrid_zoom_hf.py PACK_DIR --repo tanmay-starslab/tng50-sub488530-native

After upload, point cgs-server at it (the reader uses HTTP Range requests on the resolve URL):

    CGS_HYBRID_ZOOM_SRC_488530=https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-native/resolve/main
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sys
import time
from pathlib import Path
from typing import Any, Callable, TypeVar

FILES = ("gas.cgsn", "gas.cgs-idx", "pack.json")
ORG = "tanmay-starslab"
DEFAULT_REPO = f"{ORG}/tng50-sub488530-native"
MAX_UPLOAD_ATTEMPTS = 8
RETRY_BASE_SEC = 30
RETRY_MAX_WAIT_SEC = 600
MAX_PACK_JSON_BYTES = 64 * 1024 * 1024
_SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_HF_TOKEN_RE = re.compile(r"\bhf_[A-Za-z0-9]{8,}\b")
_BEARER_RE = re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_HTTP_429_RE = re.compile(
    r"(?:\b(?:http(?:/\d+(?:\.\d+)?)?|status(?:[_ ]code)?|error|code)(?:[:=]\s*|\s+(?:[:=]\s*)?)429\b"
    r"|\b429\s+too\s+many\s+requests\b|\btoo\s+many\s+requests\b|^\s*429(?:\s|$))",
    re.IGNORECASE,
)

T = TypeVar("T")


def _validate_repo(repo: str) -> str:
    prefix = f"{ORG}/"
    if not isinstance(repo, str) or not repo.startswith(prefix):
        raise ValueError(f"repo must be under {prefix}")
    name = repo[len(prefix):]
    if not _SAFE_SEGMENT_RE.fullmatch(name) or name in (".", "..") or ".." in name:
        raise ValueError(_redact_secrets(f"repo must be under {prefix} with a valid dataset name: {repo!r}"))
    return name


def _redact_secrets(text: str) -> str:
    out = str(text)
    env_keys = (
        "HF_TOKEN",
        "HUGGING_FACE_HUB_TOKEN",
        "HF_API_TOKEN",
        "HUGGINGFACE_TOKEN",
        "HF_HUB_TOKEN",
    )
    secrets: set[str] = set()
    for key in env_keys:
        raw = os.environ.get(key, "")
        for candidate in (raw, raw.strip()):
            if len(candidate) >= 4:
                secrets.add(candidate)
    for secret in sorted(secrets, key=len, reverse=True):
        out = out.replace(secret, "***REDACTED***")
    out = _HF_TOKEN_RE.sub("hf_***REDACTED***", out)
    out = _BEARER_RE.sub(r"\1***REDACTED***", out)
    return out


def _status_code(exc: Exception) -> int | None:
    resp = getattr(exc, "response", None)
    status = getattr(resp, "status_code", None)
    if isinstance(status, int) and not isinstance(status, bool):
        return status
    status = getattr(exc, "status_code", None)
    if isinstance(status, int) and not isinstance(status, bool):
        return status
    return None


def _is_http_429(exc: Exception) -> bool:
    status = _status_code(exc)
    if status is not None:
        return status == 429
    return _HTTP_429_RE.search(str(exc)) is not None


def _call_with_retry(
    fn: Callable[[], T],
    *,
    max_attempts: int = MAX_UPLOAD_ATTEMPTS,
    base_sec: float = RETRY_BASE_SEC,
    max_wait_sec: float = RETRY_MAX_WAIT_SEC,
    sleep_fn: Callable[[float], None] | None = None,
) -> T:
    if isinstance(max_attempts, bool) or not isinstance(max_attempts, int) or max_attempts < 1:
        raise ValueError(f"max_attempts must be a positive integer, got {max_attempts!r}")
    if (
        isinstance(base_sec, bool)
        or not isinstance(base_sec, (int, float))
        or not math.isfinite(base_sec)
        or base_sec < 0
    ):
        raise ValueError(f"base_sec must be a finite non-negative number, got {base_sec!r}")
    if (
        isinstance(max_wait_sec, bool)
        or not isinstance(max_wait_sec, (int, float))
        or not math.isfinite(max_wait_sec)
        or max_wait_sec < 0
    ):
        raise ValueError(f"max_wait_sec must be a finite non-negative number, got {max_wait_sec!r}")
    sleeper = time.sleep if sleep_fn is None else sleep_fn
    for attempt in range(max_attempts):
        try:
            return fn()
        except Exception as exc:  # huggingface_hub raises several HTTP error types
            if not _is_http_429(exc) or attempt == max_attempts - 1:
                raise
            if base_sec == 0:
                wait = min(max_wait_sec, base_sec)
            else:
                try:
                    wait = min(max_wait_sec, base_sec * 2**attempt)
                except OverflowError:
                    wait = max_wait_sec
            print(f"HTTP 429, retry {attempt + 1}/{max_attempts - 1} in {wait}s", file=sys.stderr)
            sleeper(wait)
    raise RuntimeError("unreachable")


def _reject_non_finite_json(token: str) -> Any:
    raise ValueError(f"non-finite JSON constant in pack.json: {token!r}")


def _check_finite_json(value: Any, label: str) -> None:
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError(f"{label} contains non-finite number: {value!r}")
    if isinstance(value, dict):
        for k, v in value.items():
            _check_finite_json(v, f"{label}.{k}")
    elif isinstance(value, list):
        for idx, item in enumerate(value):
            _check_finite_json(item, f"{label}[{idx}]")


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 22), b""):
            h.update(chunk)
    return h.hexdigest()


def check_pack(pack: str) -> list[dict]:
    if not isinstance(pack, (str, os.PathLike)):
        raise SystemExit(f"invalid pack directory: {pack!r}")
    pack_str = os.fspath(pack)
    if not isinstance(pack_str, str) or not pack_str or "\x00" in pack_str:
        raise SystemExit(f"invalid pack directory: {pack_str!r}")
    pack_path = Path(pack_str)
    if not pack_path.is_dir():
        raise SystemExit(f"pack directory not found: {pack_str}")
    try:
        pack_root = pack_path.resolve()
    except (OSError, RuntimeError) as exc:
        raise SystemExit(f"invalid pack directory {pack_str}: {exc}")
    rows = []
    pack_json_resolved: Path | None = None
    for name in FILES:
        p = pack_path / name
        if p.is_symlink():
            raise SystemExit(f"pack entry must not be a symlink: {p}")
        try:
            resolved = p.resolve()
            resolved.relative_to(pack_root)
        except (ValueError, OSError, RuntimeError):
            raise SystemExit(f"pack entry escapes pack directory: {p}")
        if not resolved.is_file():
            raise SystemExit(f"missing {p}")
        try:
            file_bytes = resolved.stat().st_size
            file_sha = sha256(str(resolved))
        except OSError as exc:
            raise SystemExit(f"cannot read {p}: {exc}")
        if name == "pack.json":
            pack_json_resolved = resolved
        rows.append({"file": name, "bytes": file_bytes, "sha256": file_sha})
    pack_json = pack_json_resolved if pack_json_resolved is not None else (pack_root / "pack.json")
    try:
        if pack_json.stat().st_size > MAX_PACK_JSON_BYTES:
            raise SystemExit(f"invalid pack.json: exceeds {MAX_PACK_JSON_BYTES} byte limit")
        with open(pack_json, "rb") as fh:
            raw_bytes = fh.read(MAX_PACK_JSON_BYTES + 1)
        if len(raw_bytes) > MAX_PACK_JSON_BYTES:
            raise SystemExit(f"invalid pack.json: exceeds {MAX_PACK_JSON_BYTES} byte limit")
        meta = json.loads(raw_bytes.decode("utf-8"), parse_constant=_reject_non_finite_json)
        _check_finite_json(meta, "pack.json")
    except (OSError, UnicodeDecodeError, ValueError) as exc:
        raise SystemExit(f"invalid pack.json: {exc}")
    if not isinstance(meta, dict):
        raise SystemExit("invalid pack.json: top-level JSON value must be an object")
    if meta.get("schema") != "cgs-native-pack/1":
        raise SystemExit(f"unexpected schema {meta.get('schema')!r}")
    n_cells = meta.get("n_cells")
    if isinstance(n_cells, bool) or not isinstance(n_cells, int) or n_cells < 0:
        raise SystemExit(f"invalid n_cells in pack.json: {n_cells!r}")
    files_meta = meta.get("files")
    if files_meta is not None and not isinstance(files_meta, dict):
        raise SystemExit("invalid files manifest in pack.json: expected an object")
    if isinstance(files_meta, dict):
        for r in rows:  # the pack.json manifest must match the files being uploaded
            if r["file"] not in files_meta:
                continue
            want = files_meta[r["file"]]
            if not isinstance(want, dict):
                raise SystemExit(f"invalid files[{r['file']!r}] entry in pack.json")
            want_bytes = want.get("bytes")
            want_sha = want.get("sha256")
            if isinstance(want_bytes, bool) or not isinstance(want_bytes, int) or not isinstance(want_sha, str):
                raise SystemExit(f"invalid files[{r['file']!r}] metadata in pack.json")
            if want_bytes != r["bytes"] or want_sha != r["sha256"]:
                raise SystemExit(f"{r['file']} does not match pack.json (re-run pack_hybrid_zoom.py)")
    if n_cells > rows[0]["bytes"] or rows[0]["bytes"] != 56 * n_cells:
        raise SystemExit("gas.cgsn size != 56 * n_cells")
    return rows


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pack")
    ap.add_argument("--repo", default=DEFAULT_REPO)
    ap.add_argument("--public", action="store_true", help="create the dataset public (default private)")
    ap.add_argument("--dry-run", action="store_true", help="list files, sizes and sha256; upload nothing")
    ap.add_argument("--skip-conformance", action="store_true", help="upload to a repo that has no registry record (loud warning)")
    a = ap.parse_args(argv)
    try:
        dataset_name = _validate_repo(a.repo)
    except ValueError as exc:
        raise SystemExit(str(exc))
    if a.public and "dreams" in dataset_name.lower():
        raise SystemExit("DREAMS datasets must remain private; refusing --public")
    rows = check_pack(a.pack)
    pack_dir = str(Path(a.pack).resolve())
    for r in rows:
        print(f"{r['file']:12s} {r['bytes']:>12,d} B  {r['sha256']}")
    if a.dry_run:
        print(f"dry run: would upload to datasets/{a.repo} ({'public' if a.public else 'private'})")
        return 0
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from dataset_conformance import require_registered_repo
    require_registered_repo(a.repo, a.skip_conformance)
    try:
        from huggingface_hub import HfApi
    except ImportError:
        raise SystemExit("pip install huggingface_hub")
    token = os.environ.get("HF_TOKEN", "").strip() or None
    api = HfApi(token=token)
    try:
        who = _call_with_retry(lambda: api.whoami())
    except Exception as e:
        msg = _redact_secrets(f"not logged in to Hugging Face ({e}); run `huggingface-cli login` or set HF_TOKEN")
        raise SystemExit(msg)
    who_name = who.get("name") if isinstance(who, dict) else None
    print(_redact_secrets(f"logged in as {who_name or 'unknown'}"))
    try:
        _call_with_retry(lambda: api.create_repo(a.repo, repo_type="dataset", private=not a.public, exist_ok=True))
        _call_with_retry(
            lambda: api.upload_folder(
                folder_path=pack_dir,
                repo_id=a.repo,
                repo_type="dataset",
                allow_patterns=list(FILES),
                commit_message="Add hybrid-zoom native gas pack (cgs-native-pack/1)",
            )
        )  # one commit: the files stay consistent with pack.json
    except Exception as e:  # never leak HF tokens in unhandled tracebacks
        print(_redact_secrets(f"ERROR: {type(e).__name__}: {e}"), file=sys.stderr)
        return 1
    print(f"uploaded; set CGS_HYBRID_ZOOM_SRC_<DATASET>=https://huggingface.co/datasets/{a.repo}/resolve/main")
    return 0


if __name__ == "__main__":
    sys.exit(main())
