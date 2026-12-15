#!/usr/bin/env python3
"""CI Required Gate for .github/workflows/ci.yml.

  NEEDS_JSON='${{ toJSON(needs) }}' python3 scripts/ci_gate.py

Fails unless every job the path filter selected finished with `success`. A job may be `skipped`
only when none of the `changes` flags in its `if:` were true, so a skipped job whose paths changed
(or whose dependency broke) is a failure, not a pass. JOB_FLAGS must match the `if:` of each job in
ci.yml; scripts/tests/test_ci_gate.py checks that.
"""

from __future__ import annotations

import json
import os
import sys

# job id -> `needs.changes.outputs.<flag> == 'true'` terms OR-ed in that job's `if:`
JOB_FLAGS: dict[str, tuple[str, ...]] = {
    "rust": ("full", "rust"),
    "build-flag-parity": ("full", "rust"),
    "python": ("full", "python", "rust", "ui", "tauri"),
    "python-sdk": ("full", "python", "rust"),
    "grizli-signatures": ("full", "python", "rust", "grizli"),
    "ui": ("full", "ui", "rust", "tauri"),
    "ui-e2e": ("full", "ui", "rust"),
    "tauri": ("full", "rust", "tauri", "ui"),
    "cross-platform": ("full", "rust", "tauri"),
    "security-audit": ("full", "rust", "tauri", "security"),
    "dataset-conformance": ("full", "datasets"),
}


def evaluate(needs: dict) -> list[str]:
    """Return gate failures for the `needs` context of ci-gate (empty list = pass)."""
    changes = needs.get("changes") or {}
    if changes.get("result") != "success":
        return [f"changes: {changes.get('result')} (path filter did not succeed)"]
    flags = changes.get("outputs") or {}
    errors = []
    for job, info in sorted(needs.items()):
        if job == "changes":
            continue
        result = info.get("result")
        # Unknown jobs are fail-safe: they must succeed.
        expected = job not in JOB_FLAGS or any(flags.get(f) == "true" for f in JOB_FLAGS[job])
        if result == "success" or (result == "skipped" and not expected):
            continue
        why = ""
        if result == "skipped":
            why = " but its paths changed, so it had to run" if job in JOB_FLAGS else " (job missing from JOB_FLAGS)"
        errors.append(f"{job}: {result}{why}")
    return errors


def main() -> int:
    needs = json.loads(os.environ["NEEDS_JSON"])
    flags = (needs.get("changes") or {}).get("outputs") or {}
    print(f"  path flags: {flags}")
    for job, info in sorted(needs.items()):
        print(f"  {job}: {info.get('result')}")
    errors = evaluate(needs)
    if errors:
        print("FAIL: CI gate failed:\n  " + "\n  ".join(errors), file=sys.stderr)
        return 1
    print("OK: every job selected by the path filter succeeded")
    return 0


if __name__ == "__main__":
    sys.exit(main())
