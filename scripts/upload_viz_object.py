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
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dataset_conformance import require_conformance, require_registered_repo  # noqa: E402

MAN = "manifest_v2.json"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("staged", nargs="?", type=Path)
    ap.add_argument("--repo", required=True)
    ap.add_argument("--object", required=True)
    ap.add_argument("--dataset")
    ap.add_argument("--originals", type=Path)
    ap.add_argument("--restore", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-conformance", action="store_true", help="LOUD: send without the check (a bad manifest breaks the viewer for the whole dataset)")
    a = ap.parse_args(argv)
    if not a.repo.startswith("tanmay-starslab/"):
        raise SystemExit("repo must be under tanmay-starslab/")
    prefix = f"{a.object}/viz/"
    if a.restore:
        saved = (a.originals or Path("originals")) / a.repo.split("/")[1] / a.object / MAN
        if not saved.is_file():
            raise SystemExit(f"no saved original at {saved}")
        from huggingface_hub import HfApi
        HfApi().upload_file(path_or_fileobj=str(saved), path_in_repo=prefix + MAN, repo_id=a.repo, repo_type="dataset", commit_message=f"Restore {a.object} manifest")
        print("restored", saved)
        return 0
    if not a.staged or not (a.staged / "viz" / MAN).is_file():
        raise SystemExit("STAGED/viz/manifest_v2.json not found")
    if not a.dataset and not a.skip_conformance:
        raise SystemExit("--dataset ID (a record in data/dataset_registry.json) is required")
    require_registered_repo(a.repo, a.skip_conformance)
    require_conformance(a.staged, a.dataset, a.skip_conformance)
    files = sorted(p for p in (a.staged / "viz").rglob("*") if p.is_file() and p.name != MAN)
    print(f"{len(files)} files, then {MAN}, to datasets/{a.repo}/{prefix}")
    if a.dry_run:
        return 0
    from huggingface_hub import HfApi, hf_hub_download
    api = HfApi()
    saved = (a.originals or a.staged.parent / "originals") / a.repo.split("/")[1] / a.object
    saved.mkdir(parents=True, exist_ok=True)
    try:
        Path(hf_hub_download(a.repo, prefix + MAN, repo_type="dataset", local_dir=str(saved / "_dl"))).replace(saved / MAN)
        print("saved the current manifest to", saved / MAN)
    except Exception as e:  # noqa: BLE001 a new object has no manifest yet
        print("no manifest on the host yet:", type(e).__name__)
    api.upload_folder(folder_path=str(a.staged / "viz"), path_in_repo=prefix.rstrip("/"), repo_id=a.repo, repo_type="dataset",
                      ignore_patterns=[MAN], commit_message=f"Add {a.object} viz files")
    api.upload_file(path_or_fileobj=str(a.staged / "viz" / MAN), path_in_repo=prefix + MAN, repo_id=a.repo, repo_type="dataset",
                    commit_message=f"Add {a.object} manifest (last)")
    print("uploaded; now run: python scripts/dataset_conformance.py", a.dataset or "--all", "--live --sample 3")
    return 0


if __name__ == "__main__":
    sys.exit(main())
