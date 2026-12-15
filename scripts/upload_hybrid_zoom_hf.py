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
import os
import sys

FILES = ("gas.cgsn", "gas.cgs-idx", "pack.json")
DEFAULT_REPO = "tanmay-starslab/tng50-sub488530-native"


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 22), b""):
            h.update(chunk)
    return h.hexdigest()


def check_pack(pack: str) -> list[dict]:
    rows = []
    for name in FILES:
        p = os.path.join(pack, name)
        if not os.path.isfile(p):
            raise SystemExit(f"missing {p}")
        rows.append({"file": name, "bytes": os.path.getsize(p), "sha256": sha256(p)})
    meta = json.load(open(os.path.join(pack, "pack.json")))
    if meta.get("schema") != "cgs-native-pack/1":
        raise SystemExit(f"unexpected schema {meta.get('schema')!r}")
    for r in rows:  # the pack.json manifest must match the files being uploaded
        want = meta.get("files", {}).get(r["file"])
        if want and (want["bytes"] != r["bytes"] or want["sha256"] != r["sha256"]):
            raise SystemExit(f"{r['file']} does not match pack.json (re-run pack_hybrid_zoom.py)")
    if rows[0]["bytes"] != 56 * meta["n_cells"]:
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
    if not a.repo.startswith("tanmay-starslab/"):
        raise SystemExit("repo must be under tanmay-starslab/")
    rows = check_pack(a.pack)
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
    api = HfApi(token=os.environ.get("HF_TOKEN"))
    try:
        who = api.whoami()
    except Exception as e:  # noqa: BLE001 - any auth failure means: log in first
        raise SystemExit(f"not logged in to Hugging Face ({e}); run `huggingface-cli login` or set HF_TOKEN")
    print(f"logged in as {who.get('name')}")
    api.create_repo(a.repo, repo_type="dataset", private=not a.public, exist_ok=True)
    for name in FILES:   # data files first, pack.json (the manifest) last: a reader never sees a manifest whose files are missing
        api.upload_file(path_or_fileobj=os.path.join(a.pack, name), path_in_repo=name, repo_id=a.repo, repo_type="dataset",
                        commit_message=f"Add hybrid-zoom native gas pack: {name}")
    print(f"uploaded; set CGS_HYBRID_ZOOM_SRC_<DATASET>=https://huggingface.co/datasets/{a.repo}/resolve/main")
    return 0


if __name__ == "__main__":
    sys.exit(main())
