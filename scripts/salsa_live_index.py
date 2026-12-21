#!/usr/bin/env python3
"""Print the live SALSA file index (one filename per line) for docs/SALSA_PARITY.md.

Union of the file links in https://www.tng-project.org/data/spectra/ and the
/api/{sim}/files/abs_spectra/ and /files/abs_integrals/ listings. The listings need
TNG_API_KEY; simulations the key cannot list (HTTP 403/404) are reported on stderr.

    TNG_API_KEY=... python3 scripts/salsa_live_index.py > crates/cgs-core/tests/fixtures/salsa_live_index_<date>.txt
"""

import json
import os
import re
import sys
import urllib.error
import urllib.request

BASE = "https://www.tng-project.org"
SIMS = ["TNG50-1", "TNG100-1", "TNG300-1", "TNG-Cluster", "Eagle100-1", "Simba100-1"]
NAME = re.compile(r"/api/[^/'\"]+/files/((?:abs_spectra|integral)_[\w\-.]+?\.hdf5)")


def get(url, key=None):
    headers = {"Accept": "application/json", "User-Agent": "halosight-salsa-index"}
    if key:
        headers["api-key"] = key
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=120) as r:
        return r.read().decode()


def main():
    key = os.environ.get("TNG_API_KEY")
    names = set(NAME.findall(get(f"{BASE}/data/spectra/")))
    for sim in SIMS:
        for listing in ("abs_spectra", "abs_integrals"):
            if not key:
                continue
            try:
                payload = json.loads(get(f"{BASE}/api/{sim}/files/{listing}/", key))
            except urllib.error.HTTPError as e:
                print(f"{sim} {listing}: HTTP {e.code}", file=sys.stderr)
                continue
            except json.JSONDecodeError as e:
                print(f"{sim} {listing}: invalid JSON ({e.msg})", file=sys.stderr)
                continue
            files = payload.get("files") if isinstance(payload, dict) else None
            if not isinstance(files, list):
                print(f"{sim} {listing}: missing 'files' list", file=sys.stderr)
                continue
            names.update(u.rsplit("/", 1)[-1] for u in files if isinstance(u, str))
    print("\n".join(sorted(names)))


if __name__ == "__main__":
    main()
