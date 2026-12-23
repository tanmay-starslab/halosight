#!/usr/bin/env python3
"""Release body from CHANGELOG.md, used by .github/workflows/release.yml.

  release_notes.py --version 0.9.5           full GitHub body: highlights, installers, collapsed change list
  release_notes.py --version 0.9.5 --short   same without the change list (latest.json, shown in the app)
  release_notes.py --version Unreleased      check the highlights before a release

Prints the body, then exits 1 when a writing rule in CONTRIBUTING.md is broken. Highlights are written by
hand in the section's '### Highlights' block; nothing here picks them.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import re
import sys

REPO = "https://github.com/tanmay-starslab/halosight"
GROUPS = ("Added", "Changed", "Deprecated", "Removed", "Fixed", "Security")
# The update popover shows the first 8 blocks: the heading, six highlights and the count line.
MAX_HIGHLIGHTS = 6
MAX_HIGHLIGHT_CHARS = 140
MAX_DETAIL_CHARS = 160
MAX_BODY_CHARS = 100_000  # GitHub rejects a release body over 125,000 characters

INSTALLERS = """\
### Installers

- **macOS, Apple silicon**: `.dmg` (`aarch64`)
- **macOS, Intel**: `.dmg` (`x64`)
- **Windows, x64**: `.msi` or `.exe`
- **Linux, x64**: `.AppImage`, `.deb` or `.rpm`; needs glibc 2.35 and WebKitGTK 4.1 (use the Apptainer image on older hosts)

`SHA256SUMS` lists the checksum of every file in this release.
"""


def section(changelog: str, version: str) -> str:
    m = re.search(rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)", changelog, flags=re.M | re.S)
    if not m:
        raise ValueError(f"no '## [{version}]' section in the changelog")
    return m[1]


def bullets(sec: str, heading: str) -> list[str]:
    """Top-level bullets of one '### heading' block, wrapped lines joined."""
    m = re.search(rf"^### {heading}[ \t]*\n(.*?)(?=^### |\Z)", sec, flags=re.M | re.S)
    return [" ".join(b.split()) for b in re.split(r"^- ", m[1], flags=re.M)[1:]] if m else []


def one_line(bullet: str) -> str:
    """First sentence as plain text, at most MAX_DETAIL_CHARS, then its PR numbers."""
    prs = list(dict.fromkeys(re.findall(r"#\d+", re.sub(r"\]\([^)]*\)", "]", bullet))))
    s = re.sub(r"\s*\((?:\[#\d+\]\([^)]*\)|#\d+|[,\s])+\)", "", bullet)
    s = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", s).replace("**", "")
    s = re.split(r"(?<=[\w)`])(?<!\bvs)[.;] ", s, maxsplit=1)[0]
    cut = len(s) > MAX_DETAIL_CHARS
    if cut:
        s = s[:MAX_DETAIL_CHARS].rsplit(" ", 1)[0]
    # A cut inside a code span or a bracket; one fix can open the other, as in "(`f()` and `g".
    while (tick := s.count("`") % 2) or s.count("(") > s.count(")"):
        s = s[: s.rindex("`" if tick else "(")]
    s = s.rstrip(".:;, ") + ("…" if cut else "")
    return f"{s} ({', '.join(prs)})" if prs else s


def build(changelog: str, version: str, short: bool = False) -> tuple[str, list[str]]:
    """The release body and the rules it breaks."""
    sec = section(changelog, version)
    high = bullets(sec, "Highlights")
    problems = [] if high else ["no '### Highlights' block"]
    if len(high) > MAX_HIGHLIGHTS:
        problems.append(f"{len(high)} highlights, at most {MAX_HIGHLIGHTS}")
    for b in high:
        if len(b) > MAX_HIGHLIGHT_CHARS:
            problems.append(f"highlight is {len(b)} characters, at most {MAX_HIGHLIGHT_CHARS}: {b}")
        if re.search(r"#\d|`|\w/\w+[./]|\w\.(?:rs|ts|py|js|json|toml|md)\b|\w\(\)", b):
            problems.append(f"highlight names a PR, file or function: {b}")
    groups = [(g, items) for g in GROUPS if (items := bullets(sec, g))]
    tally = ", ".join(f"{len(items)} {g.lower()}" for g, items in groups)
    if not groups:
        problems.append("no changes listed")
    listed = len(high) + sum(len(items) for _, items in groups)
    if (total := len(re.findall(r"^- ", sec, flags=re.M))) != listed:
        problems.append(f"{total - listed} bullets would be left out: use each of Highlights, {', '.join(GROUPS)} once")
    ref = "main" if version == "Unreleased" else f"v{version}"
    parts = ["### Highlights\n\n" + "".join(f"- {b}\n" for b in high)] if high else []
    parts += [f"{tally}. [Full changelog]({REPO}/blob/{ref}/CHANGELOG.md)\n", INSTALLERS]
    # Last on purpose: the app prints HTML tags as text, and its 8 blocks end before this.
    if not short:
        parts += [
            f"<details>\n<summary>{g} ({len(items)})</summary>\n\n"
            + "".join(f"- {one_line(b)}\n" for b in items)
            + "\n</details>\n"
            for g, items in groups
        ]
    body = "\n".join(parts)
    if len(body) > MAX_BODY_CHARS:
        problems.append(f"body is {len(body)} characters, at most {MAX_BODY_CHARS}")
    return body, problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--version", required=True)
    ap.add_argument("--short", action="store_true")
    ap.add_argument("--changelog", type=Path, default=Path("CHANGELOG.md"))
    args = ap.parse_args(argv)
    try:
        body, problems = build(args.changelog.read_text(encoding="utf-8"), args.version, args.short)
    except (OSError, ValueError) as err:
        print(f"release notes: {err}", file=sys.stderr)
        return 1
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdout.write(body)
    for p in problems:
        print(f"release notes: {p}", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
