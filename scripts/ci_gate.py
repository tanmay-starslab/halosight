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


def _reject_nonfinite_json_constant(token: str) -> None:
    raise ValueError(f"non-finite JSON constant {token!r}")


def evaluate(needs: dict) -> list[str]:
    """Return gate failures for the `needs` context of ci-gate (empty list = pass)."""
    if not isinstance(needs, dict):
        return ["needs: expected a JSON object"]
    if any(not isinstance(k, str) for k in needs):
        return ["needs: all job keys must be strings"]
    changes = needs.get("changes")
    if not isinstance(changes, dict):
        return ["changes: missing or invalid job entry"]
    if changes.get("result") != "success":
        return [f"changes: {changes.get('result')} (path filter did not succeed)"]
    flags = changes.get("outputs")
    if flags is None:
        flags = {}
    elif not isinstance(flags, dict):
        return ["changes.outputs: expected a JSON object"]
    errors = []
    for job, info in sorted(needs.items()):
        if job == "changes":
            continue
        if not isinstance(info, dict):
            errors.append(f"{job}: invalid job entry (expected object)")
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
    raw = os.environ.get("NEEDS_JSON", "")
    if not raw.strip():
        print("FAIL: CI gate failed:\n  NEEDS_JSON is missing or empty", file=sys.stderr)
        return 1
    try:
        needs = json.loads(raw, parse_constant=_reject_nonfinite_json_constant)
    except (json.JSONDecodeError, ValueError, RecursionError) as exc:
        print(f"FAIL: CI gate failed:\n  invalid NEEDS_JSON: {exc}", file=sys.stderr)
        return 1
    if not isinstance(needs, dict):
        print("FAIL: CI gate failed:\n  NEEDS_JSON must be a JSON object", file=sys.stderr)
        return 1
    changes = needs.get("changes")
    flags = changes.get("outputs") if isinstance(changes, dict) else {}
    print(f"  path flags: {flags if isinstance(flags, dict) else {}}")
    for job, info in sorted(needs.items()):
        result = info.get("result") if isinstance(info, dict) else "<invalid>"
        print(f"  {job}: {result}")
    errors = evaluate(needs)
    if errors:
        print("FAIL: CI gate failed:\n  " + "\n  ".join(errors), file=sys.stderr)
        return 1
    print("OK: every job selected by the path filter succeeded")
    return 0


if __name__ == "__main__":
    sys.exit(main())
