#!/usr/bin/env python3
"""Upload staged hosted CGS1 bundles to their public Hugging Face datasets, resumably.

    upload_hosted_cells.py ROOT [--repo R] [--batch 32] [--dry-run]

ROOT is the build root of build_hosted_cells_batch.py (ROOT/hf/<repo>/<raw_id>/gas.cgs1 with its
gas.cgs1.json record). Only files whose record verified are sent. Files go in commits of at most
--batch objects (huggingface_hub 2.2 has no upload_large_folder), retrying HTTP 429 with backoff. ROOT/
upload_manifest.json maps "<repo>/<path>" to {sha256, bytes, commit}; a file already listed with the
same sha256 is skipped, so an interrupted run resumes and a rebuilt file is re-sent. Datasets are
created public if missing. The token is read by huggingface_hub from its login; nothing is printed.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

ORG = "tanmay-starslab"
MAX_UPLOAD_ATTEMPTS = 8
RETRY_BASE_SEC = 30
RETRY_MAX_WAIT_SEC = 600
_SAFE_REPO_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_HF_TOKEN_RE = re.compile(r"\bhf_[A-Za-z0-9]{8,}\b")
_BEARER_RE = re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_HTTP_429_RE = re.compile(
    r"(?:\b(?:http(?:/\d+(?:\.\d+)?)?|status(?:[_ ]code)?|error|code)(?:[:=]\s*|\s+(?:[:=]\s*)?)429\b"
    r"|\b429\s+too\s+many\s+requests\b|\btoo\s+many\s+requests\b|^\s*429(?:\s|$))",
    re.IGNORECASE,
)


def _validate_repo(repo: str) -> None:
    if not isinstance(repo, str) or not _SAFE_REPO_RE.fullmatch(repo) or repo in (".", "..") or ".." in repo:
        raise ValueError(f"invalid dataset repo name: {repo!r}")


def _redact_secrets(text: str) -> str:
    out = str(text)
    env_secrets = [os.environ.get(k, "") for k in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HF_API_TOKEN")]
    for secret in sorted({s for s in env_secrets if s}, key=len, reverse=True):
        out = out.replace(secret, "***REDACTED***")
    out = _HF_TOKEN_RE.sub("hf_***REDACTED***", out)
    out = _BEARER_RE.sub(r"\1***REDACTED***", out)
    return out


def _is_http_429(exc: Exception) -> bool:
    resp = getattr(exc, "response", None)
    status = getattr(resp, "status_code", None)
    if isinstance(status, int) and not isinstance(status, bool):
        return status == 429
    status = getattr(exc, "status_code", None)
    if isinstance(status, int) and not isinstance(status, bool):
        return status == 429
    return _HTTP_429_RE.search(str(exc)) is not None


def _write_json_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False
        ) as f:
            tmp_path = Path(f.name)
            json.dump(data, f, indent=1)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def pending(root: Path, manifest: dict, only_repo: str | None) -> dict[str, list[tuple[str, dict]]]:
    if not isinstance(manifest, dict):
        raise ValueError("upload_manifest.json must be a JSON object")
    hf_dir = root / "hf"
    if not hf_dir.is_dir():
        return {}
    out: dict[str, list[tuple[str, dict]]] = {}
    for rec_path in sorted(hf_dir.glob("*/**/gas.cgs1.json")):
        if not rec_path.is_file():
            continue
        rel = rec_path.parent.relative_to(hf_dir)
        if not rel.parts or any(not p or p in (".", "..") for p in rel.parts):
            print(f"skip {rec_path}: invalid staging path", file=sys.stderr)
            continue
        repo, path = rel.parts[0], "/".join((*rel.parts[1:], "gas.cgs1"))
        try:
            _validate_repo(repo)
        except ValueError:
            print(f"skip {repo}/{path}: invalid dataset repo name", file=sys.stderr)
            continue
        if only_repo and repo != only_repo:
            continue
        try:
            rec = json.loads(rec_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError, ValueError):
            print(f"skip {repo}/{path}: invalid record JSON", file=sys.stderr)
            continue
        rec_bytes = rec.get("bytes") if isinstance(rec, dict) else None
        rec_sha = rec.get("sha256") if isinstance(rec, dict) else None
        if (
            not isinstance(rec_bytes, int)
            or isinstance(rec_bytes, bool)
            or rec_bytes <= 0
            or not isinstance(rec_sha, str)
            or not rec_sha.strip()
        ):
            print(f"skip {repo}/{path}: invalid record metadata", file=sys.stderr)
            continue
        gas = rec_path.with_suffix("")
        try:
            matches = gas.is_file() and gas.stat().st_size == rec_bytes
        except OSError:
            matches = False
        if not matches:
            print(f"skip {repo}/{path}: file does not match its record", file=sys.stderr)
            continue
        prev = manifest.get(f"{repo}/{path}")
        if isinstance(prev, dict) and prev.get("sha256") == rec_sha:
            continue
        out.setdefault(repo, []).append((path, rec))
    return out


def upload(api, repo: str, files: list[str], root: Path) -> str:
    _validate_repo(repo)
    if not files:
        raise ValueError("no files to upload")
    for rel in files:
        if (
            not isinstance(rel, str)
            or not rel
            or rel.startswith("/")
            or "\\" in rel
            or "\x00" in rel
            or ".." in Path(rel).parts
        ):
            raise ValueError(f"invalid upload path: {rel!r}")
    for attempt in range(MAX_UPLOAD_ATTEMPTS):
        try:
            info = api.upload_folder(
                folder_path=str(root / "hf" / repo), repo_id=f"{ORG}/{repo}", repo_type="dataset",
                allow_patterns=files, commit_message=f"Add real-cell gas.cgs1 bundles ({len(files)} objects)",
            )
            oid = getattr(info, "oid", None)
            if oid:
                return str(oid)
            return "" if info is None else str(info)
        except Exception as e:  # noqa: BLE001  huggingface_hub raises several HTTP error types
            if not _is_http_429(e) or attempt == MAX_UPLOAD_ATTEMPTS - 1:
                raise
            wait = min(RETRY_MAX_WAIT_SEC, RETRY_BASE_SEC * 2**attempt)
            print(f"HTTP 429, retry in {wait}s", file=sys.stderr)
            time.sleep(wait)
    raise RuntimeError("unreachable")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("root")
    ap.add_argument("--repo")
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-conformance", action="store_true", help="upload to a repo that has no registry record (loud warning; do not use for a real release)")
    a = ap.parse_args()
    if a.batch <= 0:
        print("error: --batch must be a positive integer", file=sys.stderr)
        return 2
    root = Path(a.root)
    mpath = root / "upload_manifest.json"
    try:
        manifest = json.loads(mpath.read_text(encoding="utf-8")) if mpath.exists() else {}
        if not isinstance(manifest, dict):
            raise ValueError("upload_manifest.json must be a JSON object")
        todo = pending(root, manifest, a.repo)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(_redact_secrets(f"error: {exc}"), file=sys.stderr)
        return 1
    n = sum(len(v) for v in todo.values())
    print(f"{n} files pending in {len(todo)} datasets")
    if not a.dry_run:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from dataset_conformance import require_registered_repo
        for repo in todo:
            require_registered_repo(repo, a.skip_conformance)
    if a.dry_run or not n:
        for repo, fs in todo.items():
            print(f"  {ORG}/{repo}: {len(fs)} files, {sum(r['bytes'] for _, r in fs) / 1e6:.1f} MB")
        return 0
    from huggingface_hub import HfApi

    try:
        api = HfApi()
        for repo, fs in todo.items():
            _validate_repo(repo)
            api.create_repo(f"{ORG}/{repo}", repo_type="dataset", private=False, exist_ok=True)
            for i in range(0, len(fs), a.batch):
                chunk = fs[i : i + a.batch]
                commit = upload(api, repo, [p for p, _ in chunk], root)
                for p, rec in chunk:
                    manifest[f"{repo}/{p}"] = {"sha256": rec["sha256"], "bytes": rec["bytes"], "commit": commit}
                _write_json_atomic(mpath, manifest)
                print(f"uploaded {repo}: {i + len(chunk)}/{len(fs)}")
    except Exception as exc:  # noqa: BLE001  never leak HF tokens in unhandled tracebacks
        print(_redact_secrets(f"error: {type(exc).__name__}: {exc}"), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
