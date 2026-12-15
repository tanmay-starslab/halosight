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
import sys
import time
from pathlib import Path

ORG = "tanmay-starslab"


def pending(root: Path, manifest: dict, only_repo: str | None) -> dict[str, list[tuple[str, dict]]]:
    out: dict[str, list[tuple[str, dict]]] = {}
    for rec_path in sorted((root / "hf").glob("*/**/gas.cgs1.json")):
        rec = json.loads(rec_path.read_text())
        rel = rec_path.parent.relative_to(root / "hf")
        repo, path = rel.parts[0], "/".join((*rel.parts[1:], "gas.cgs1"))
        if only_repo and repo != only_repo:
            continue
        gas = rec_path.with_suffix("")
        if not gas.is_file() or gas.stat().st_size != rec["bytes"]:
            print(f"skip {repo}/{path}: file does not match its record", file=sys.stderr)
            continue
        if manifest.get(f"{repo}/{path}", {}).get("sha256") == rec["sha256"]:
            continue
        out.setdefault(repo, []).append((path, rec))
    return out


def upload(api, repo: str, files: list[str], root: Path) -> str:
    for attempt in range(8):
        try:
            info = api.upload_folder(
                folder_path=str(root / "hf" / repo), repo_id=f"{ORG}/{repo}", repo_type="dataset",
                allow_patterns=files, commit_message=f"Add real-cell gas.cgs1 bundles ({len(files)} objects)",
            )
            return str(getattr(info, "oid", "") or info)
        except Exception as e:  # noqa: BLE001  huggingface_hub raises several HTTP error types
            if "429" not in str(e) or attempt == 7:
                raise
            wait = min(600, 30 * 2**attempt)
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
    root = Path(a.root)
    mpath = root / "upload_manifest.json"
    manifest = json.loads(mpath.read_text()) if mpath.exists() else {}
    todo = pending(root, manifest, a.repo)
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

    api = HfApi()
    for repo, fs in todo.items():
        api.create_repo(f"{ORG}/{repo}", repo_type="dataset", private=False, exist_ok=True)
        for i in range(0, len(fs), a.batch):
            chunk = fs[i : i + a.batch]
            commit = upload(api, repo, [p for p, _ in chunk], root)
            for p, rec in chunk:
                manifest[f"{repo}/{p}"] = {"sha256": rec["sha256"], "bytes": rec["bytes"], "commit": commit}
            mpath.write_text(json.dumps(manifest, indent=1))
            print(f"uploaded {repo}: {i + len(chunk)}/{len(fs)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
