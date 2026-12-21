#!/usr/bin/env python3
"""Upload one staged viz object (viz/ with manifest_v2.json, cubes, star gzip copies) to a Hugging Face dataset, safely.

    upload_viz_object.py STAGED --repo tanmay-starslab/R --object OBJ --dataset DATASET_ID [--cells-dir DIR] [--dry-run]
    upload_viz_object.py --restore --repo tanmay-starslab/R --object OBJ --originals DIR

STAGED holds viz/ (and optionally cells/). Order is enforced: conformance first (nothing is sent if it fails), then every
file except the manifest, and the manifest LAST, so a reader never sees a manifest that names missing files. The manifest
currently on the host is saved to --originals (default STAGED/../originals) before it is replaced; --restore puts it back.
Needs the owner's Hugging Face login; this repo's CI never runs it. See docs/ADDING_A_DATASET.md.
"""
from __future__ import annotations

import argparse
import math
import os
import re
import stat
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable, TypeVar

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataset_conformance import require_conformance, require_registered_repo  # noqa: E402

MAN = "manifest_v2.json"
ORG = "tanmay-starslab"
MAX_UPLOAD_ATTEMPTS = 8
RETRY_BASE_SEC = 30
RETRY_MAX_WAIT_SEC = 600
_SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_HF_TOKEN_RE = re.compile(r"\bhf_[A-Za-z0-9]{8,}\b")
_BEARER_RE = re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_HTTP_429_RE = re.compile(
    r"(?:\b(?:http(?:/\d+(?:\.\d+)?)?|status(?:[_ ]code)?|error|code)(?:[:=]\s*|\s+(?:[:=]\s*)?)429\b"
    r"|\b429\s+too\s+many\s+requests\b|\btoo\s+many\s+requests\b|^\s*429(?:\s|$))",
    re.IGNORECASE,
)
_HTTP_404_RE = re.compile(
    r"(?:\b(?:http(?:/\d+(?:\.\d+)?)?|status(?:[_ ]code)?|error|code)(?:[:=]\s*|\s+(?:[:=]\s*)?)404\b"
    r"|\b404\s+not\s+found\b|^\s*404(?:\s|$))",
    re.IGNORECASE,
)

T = TypeVar("T")


def _validate_repo(repo: str) -> str:
    prefix = f"{ORG}/"
    if not isinstance(repo, str) or not repo.startswith(prefix):
        raise ValueError(f"repo must be under {prefix}")
    name = repo[len(prefix):]
    if not _SAFE_SEGMENT_RE.fullmatch(name) or name in (".", "..") or ".." in name:
        raise ValueError(f"repo must be under {prefix} with a valid dataset name: {repo!r}")
    return name


def _validate_object(obj: str) -> tuple[str, ...]:
    if not isinstance(obj, str) or not obj or "\x00" in obj or "\\" in obj or obj.startswith("/") or obj.endswith("/"):
        raise ValueError(f"invalid object name: {obj!r}")
    parts = obj.split("/")
    for seg in parts:
        if not _SAFE_SEGMENT_RE.fullmatch(seg) or seg in (".", "..") or ".." in seg:
            raise ValueError(f"invalid object name: {obj!r}")
    return tuple(parts)


def _validate_revision(revision: str) -> str:
    if (
        not isinstance(revision, str)
        or not revision
        or any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in revision)
    ):
        raise ValueError(f"invalid revision: {revision!r}")
    return revision


def _resolve_contained_path(base: Path, parts: tuple[str, ...], label: str) -> Path:
    base_resolved = base.resolve()
    target = base_resolved.joinpath(*parts).resolve()
    if target == base_resolved:
        raise ValueError(f"invalid {label}: resolves to base directory")
    try:
        target.relative_to(base_resolved)
    except ValueError as exc:
        raise ValueError(f"{label} escapes base directory") from exc
    return target


def _redact_secrets(text: str) -> str:
    out = str(text)
    env_secrets = [os.environ.get(k, "") for k in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HF_API_TOKEN")]
    for secret in sorted({s for s in env_secrets if len(s) >= 4}, key=len, reverse=True):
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


def _is_not_found(exc: Exception) -> bool:
    if isinstance(exc, FileNotFoundError):
        return True
    if type(exc).__name__ in ("EntryNotFoundError", "RemoteEntryNotFoundError", "RepositoryNotFoundError"):
        return True
    status = _status_code(exc)
    if status is not None:
        return status == 404
    return _HTTP_404_RE.search(str(exc)) is not None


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
        except Exception as exc:  # noqa: BLE001 huggingface_hub raises several HTTP error types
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


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


def _write_bytes_atomic(path: Path, data: bytes) -> None:
    target_mode = _target_file_mode(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False
        ) as f:
            tmp_path = Path(f.name)
            f.write(data)
            f.flush()
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def _collect_viz_files(viz_dir: Path) -> list[Path]:
    viz_root = viz_dir.resolve()
    files: list[Path] = []
    for p in sorted(viz_dir.rglob("*")):
        resolved = p.resolve()
        try:
            resolved.relative_to(viz_root)
        except ValueError as exc:
            raise ValueError(f"staged viz entry escapes {viz_dir}: {p.name}") from exc
        if p.is_symlink():
            raise ValueError(f"staged viz entry must not be a symlink: {p.name}")
        if p.is_file() and p.name != MAN:
            files.append(p)
    return files


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("staged", nargs="?", type=Path)
    ap.add_argument("--repo", required=True)
    ap.add_argument("--object", required=True)
    ap.add_argument("--dataset")
    ap.add_argument("--originals", type=Path)
    ap.add_argument("--revision", default="main", help="Hugging Face Hub revision (branch, tag, or commit SHA)")
    ap.add_argument("--restore", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument(
        "--skip-conformance",
        action="store_true",
        help="LOUD: send without the check (a bad manifest breaks the viewer for the whole dataset)",
    )
    a = ap.parse_args(argv)
    try:
        repo_name = _validate_repo(a.repo)
        obj_parts = _validate_object(a.object)
        revision = _validate_revision(a.revision)
    except ValueError as exc:
        raise SystemExit(str(exc))
    prefix = f"{'/'.join(obj_parts)}/viz/"
    if a.restore:
        orig_base = a.originals or Path("originals")
        try:
            saved_dir = _resolve_contained_path(orig_base, (repo_name, *obj_parts), "originals path")
        except ValueError as exc:
            raise SystemExit(str(exc))
        saved = saved_dir / MAN
        if saved.is_symlink() or not saved.is_file():
            raise SystemExit(f"no saved original at {saved}")
        try:
            from huggingface_hub import HfApi
            api = HfApi()
            _call_with_retry(
                lambda: api.upload_file(
                    path_or_fileobj=str(saved),
                    path_in_repo=prefix + MAN,
                    repo_id=a.repo,
                    repo_type="dataset",
                    commit_message=f"Restore {a.object} manifest",
                )
            )
        except Exception as exc:  # noqa: BLE001 never leak HF tokens in unhandled tracebacks
            print(_redact_secrets(f"ERROR: {type(exc).__name__}: {exc}"), file=sys.stderr)
            return 1
        print("restored", saved)
        return 0
    if not a.staged:
        raise SystemExit("STAGED/viz/manifest_v2.json not found")
    viz_dir = a.staged / "viz"
    man_path = viz_dir / MAN
    if not viz_dir.is_dir() or man_path.is_symlink() or not man_path.is_file():
        raise SystemExit("STAGED/viz/manifest_v2.json not found")
    try:
        man_path.resolve().relative_to(viz_dir.resolve())
        files = _collect_viz_files(viz_dir)
    except ValueError as exc:
        raise SystemExit(str(exc))
    if not a.dataset and not a.skip_conformance:
        raise SystemExit("--dataset ID (a record in data/dataset_registry.json) is required")
    require_registered_repo(a.repo, a.skip_conformance)
    require_conformance(a.staged, a.dataset, a.skip_conformance)
    print(f"{len(files)} files, then {MAN}, to datasets/{a.repo}/{prefix}")
    if a.dry_run:
        return 0
    try:
        from huggingface_hub import HfApi, hf_hub_download
        api = HfApi()
        orig_base = a.originals or a.staged.parent / "originals"
        saved = _resolve_contained_path(orig_base, (repo_name, *obj_parts), "originals path")
        saved.mkdir(parents=True, exist_ok=True)
        dl_bytes: bytes | None = None
        with tempfile.TemporaryDirectory(dir=saved, prefix=".dl-") as tmp_dir:
            try:
                dl_path = Path(
                    _call_with_retry(
                        lambda: hf_hub_download(
                            a.repo,
                            prefix + MAN,
                            repo_type="dataset",
                            revision=revision,
                            local_dir=tmp_dir,
                        )
                    )
                )
            except Exception as exc:  # noqa: BLE001 a new object has no manifest yet
                if not _is_not_found(exc):
                    raise
                print("no manifest on the host yet:", type(exc).__name__)
            else:
                if not dl_path.is_file():
                    raise RuntimeError("downloaded manifest is not a regular file")
                dl_bytes = dl_path.read_bytes()
        if dl_bytes is not None:
            _write_bytes_atomic(saved / MAN, dl_bytes)
            print("saved the current manifest to", saved / MAN)
        _call_with_retry(
            lambda: api.upload_folder(
                folder_path=str(viz_dir),
                path_in_repo=prefix.rstrip("/"),
                repo_id=a.repo,
                repo_type="dataset",
                ignore_patterns=[MAN],
                commit_message=f"Add {a.object} viz files",
            )
        )
        _call_with_retry(
            lambda: api.upload_file(
                path_or_fileobj=str(man_path),
                path_in_repo=prefix + MAN,
                repo_id=a.repo,
                repo_type="dataset",
                commit_message=f"Add {a.object} manifest (last)",
            )
        )
    except Exception as exc:  # noqa: BLE001 never leak HF tokens in unhandled tracebacks
        print(_redact_secrets(f"ERROR: {type(exc).__name__}: {exc}"), file=sys.stderr)
        return 1
    print("uploaded; now run: python scripts/dataset_conformance.py", a.dataset or "--all", "--live --sample 3")
    return 0


if __name__ == "__main__":
    sys.exit(main())
