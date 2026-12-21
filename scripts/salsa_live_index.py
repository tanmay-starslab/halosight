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
import urllib.parse
import urllib.request

BASE = "https://www.tng-project.org"
_ALLOWED_NETLOC = "www.tng-project.org"
SIMS = ["TNG50-1", "TNG100-1", "TNG300-1", "TNG-Cluster", "Eagle100-1", "Simba100-1"]
NAME = re.compile(r"/api/[^/'\"]+/files/((?:abs_spectra|integral)_[\w\-.]+?\.hdf5)")
_SAFE_NAME_RE = re.compile(r"[\w.\-]+")


def _validate_url(url):
    if not isinstance(url, str) or not url:
        raise ValueError("URL must be a non-empty string")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in url) or "\\" in url:
        raise ValueError(f"invalid URL characters: {url!r}")
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.netloc != _ALLOWED_NETLOC:
        raise ValueError(f"disallowed URL: {url!r}")
    decoded_path = urllib.parse.unquote(parts.path)
    if (
        any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in decoded_path)
        or "\\" in decoded_path
        or ".." in parts.path.split("/")
        or ".." in decoded_path.replace("\\", "/").split("/")
    ):
        raise ValueError(f"URL path contains traversal: {url!r}")
    return url


def _safe_filename(entry):
    if not isinstance(entry, str):
        return None
    if any(ch in entry for ch in ("\r", "\n", "\x00")):
        return None
    cleaned = entry.strip().split("?", 1)[0].split("#", 1)[0].replace("\\", "/")
    if ".." in cleaned.split("/"):
        return None
    name = cleaned.rsplit("/", 1)[-1]
    if not name or name.startswith(".") or ".." in name or not _SAFE_NAME_RE.fullmatch(name):
        return None
    return name


def get(url, key=None):
    url = _validate_url(url)
    headers = {"Accept": "application/json", "User-Agent": "halosight-salsa-index"}
    if key:
        if not isinstance(key, str) or any(ch in key for ch in ("\r", "\n", "\x00")):
            raise ValueError("API key must be a single-line string")
        headers["api-key"] = key
    req = urllib.request.Request(url, headers=headers)
    # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
    with urllib.request.urlopen(req, timeout=120) as r:  # nosec B310
        return r.read().decode("utf-8", errors="strict")


def main():
    key = (os.environ.get("TNG_API_KEY") or "").strip()
    try:
        index_html = get(f"{BASE}/data/spectra/")
    except (urllib.error.URLError, TimeoutError, OSError, UnicodeDecodeError, ValueError) as e:
        print(f"index fetch failed: {e}", file=sys.stderr)
        return 1
    names = {n for n in (_safe_filename(m) for m in NAME.findall(index_html)) if n}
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
            except (urllib.error.URLError, TimeoutError, OSError, UnicodeDecodeError, ValueError) as e:
                print(f"{sim} {listing}: {e}", file=sys.stderr)
                continue
            files = payload.get("files") if isinstance(payload, dict) else None
            if not isinstance(files, list):
                print(f"{sim} {listing}: missing 'files' list", file=sys.stderr)
                continue
            names.update(n for n in (_safe_filename(u) for u in files) if n)
    print("\n".join(sorted(names)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
