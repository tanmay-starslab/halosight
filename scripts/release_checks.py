#!/usr/bin/env python3
"""Release guards used by .github/workflows/release.yml.

  release_checks.py ref --event push --ref refs/tags/v0.8.3 --tag v0.8.3 --state none
  release_checks.py glibc --max 2.35 path/to/elf [...]

`ref` fails unless a tag push matches the manifest version (or a manual run is on main) and the
release is not already published, so published assets are never replaced.
`glibc` fails when any ELF file needs a newer GLIBC symbol version than --max (read with objdump -T).
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys

GLIBC_RE = re.compile(r"\bGLIBC_(\d+(?:\.\d+)+)\b")


def check_ref(event: str, ref: str, tag: str, state: str) -> str | None:
    """Return an error message, or None when the release may proceed."""
    if event == "push" and ref != f"refs/tags/{tag}":
        return f"pushed ref {ref} does not match the manifest version tag {tag}"
    if event == "workflow_dispatch" and ref != "refs/heads/main":
        return f"manual release runs must start from main, not {ref}"
    if event not in ("push", "workflow_dispatch"):
        return f"unexpected event {event}"
    if state == "published":
        return f"release {tag} is already published; bump the version instead of replacing its assets"
    if state not in ("none", "draft"):
        return f"unknown release state {state}"
    return None


def glibc_versions(objdump_text: str) -> list[tuple[int, ...]]:
    return [tuple(int(p) for p in m.split(".")) for m in GLIBC_RE.findall(objdump_text)]


def max_glibc(objdump_text: str) -> tuple[int, ...] | None:
    return max(glibc_versions(objdump_text), default=None)


def _fmt(v: tuple[int, ...]) -> str:
    return ".".join(map(str, v))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("ref")
    r.add_argument("--event", required=True)
    r.add_argument("--ref", required=True)
    r.add_argument("--tag", required=True)
    r.add_argument("--state", required=True, help="none, draft or published")
    g = sub.add_parser("glibc")
    g.add_argument("--max", required=True)
    g.add_argument("files", nargs="+")
    args = ap.parse_args(argv)

    if args.cmd == "ref":
        err = check_ref(args.event, args.ref, args.tag, args.state)
        if err:
            print(f"::error::{err}", file=sys.stderr)
            return 1
        print(f"Release {args.tag}: {args.event} on {args.ref}, release state {args.state}")
        return 0

    limit = tuple(int(p) for p in args.max.split("."))
    worst: tuple[int, ...] = ()
    for path in args.files:
        with open(path, "rb") as fh:
            if fh.read(4) != b"\x7fELF":
                print(f"{path}: not ELF, skipped")
                continue
        out = subprocess.run(["objdump", "-T", path], capture_output=True, text=True, check=True).stdout
        need = max_glibc(out)
        print(f"{path}: needs GLIBC {_fmt(need) if need else 'none'}")
        if need and need > worst:
            worst = need
    if worst > limit:
        print(f"::error::binaries need GLIBC {_fmt(worst)}, above the documented floor {args.max}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
