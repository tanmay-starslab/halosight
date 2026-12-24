#!/usr/bin/env python3
"""Generate docs/TOOLKIT_ENGINE_STATUS.md from the server's own engine route.

The numbers come from two JSON files, never from prose:
  docs/toolkit_engines_snapshot.json   GET /api/toolkit-engines (what the server derives from its
                                       engine policy plus a probe of the managed env)
  docs/toolkit_engines_measured.json   what a default Run and a prefer_upstream Run returned
                                       (engine_used) on a real server, one row per toolkit

  scripts/gen_toolkit_matrix.py --write                    rewrite the Markdown from the two files
  scripts/gen_toolkit_matrix.py --check                    exit 1 when the committed Markdown differs
  scripts/gen_toolkit_matrix.py --snapshot URL --measure   refresh both JSON files from a running server (warm: two passes)
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import stat
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
SNAP = DOCS / "toolkit_engines_snapshot.json"
MEAS = DOCS / "toolkit_engines_measured.json"
OUT = DOCS / "TOOLKIT_ENGINE_STATUS.md"

_SENSITIVE_QUERY_KEYS = frozenset(
    {
        "token",
        "api_key",
        "apikey",
        "key",
        "secret",
        "password",
        "pass",
        "access_token",
        "auth",
        "authorization",
        "sig",
        "signature",
    }
)
_SECRET_TOKEN_RE = re.compile(r"(?i)(Bearer\s+)[^\s\"']+|(\bhf_[A-Za-z0-9]{8,})")
_URL_IN_TEXT_RE = re.compile(r"https?://[^\s\"'<>]+")


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-RFC-8259 JSON constant encountered: {token}")


def _redact_secrets(text: str) -> str:
    redacted = _URL_IN_TEXT_RE.sub(lambda m: _redact_url(m.group(0)), text)
    return _SECRET_TOKEN_RE.sub(lambda m: f"{m.group(1)}***" if m.group(1) else "hf_***", redacted)


def _redact_url(url: str) -> str:
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return "<invalid-url>"
    host = parts.hostname or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    try:
        port = parts.port
    except ValueError:
        port = None
    netloc = f"{host}:{port}" if port is not None else host
    if parts.username is not None or parts.password is not None:
        netloc = f"***@{netloc}"
    query = ""
    if parts.query:
        pairs = urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
        redacted = [
            (k, "***" if k.lower() in _SENSITIVE_QUERY_KEYS else v)
            for k, v in pairs
        ]
        query = urllib.parse.urlencode(redacted)
    return urllib.parse.urlunsplit((parts.scheme, netloc, parts.path, query, ""))


def _validate_http_url(url: str, *, allow_query_or_fragment: bool = True) -> str:
    if not isinstance(url, str) or not url:
        raise ValueError("URL must be a non-empty string")
    if "\\" in url:
        raise ValueError("URL must not contain backslashes")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F or ch.isspace() for ch in url):
        raise ValueError("URL must not contain whitespace or control characters")
    parts = urllib.parse.urlsplit(url)
    if parts.scheme.lower() not in ("http", "https"):
        raise ValueError(f"Unsupported URL scheme {parts.scheme!r}; only http and https are allowed")
    if not parts.hostname:
        raise ValueError(f"URL is missing a hostname: {_redact_url(url)}")
    try:
        _ = parts.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in URL: {_redact_url(url)}") from exc
    if not allow_query_or_fragment and (parts.query or parts.fragment):
        raise ValueError(f"Snapshot base URL must not include query or fragment: {_redact_url(url)}")
    return url


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Redirect handler that re-validates every redirect target with _validate_http_url."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        try:
            _validate_http_url(newurl)
        except ValueError:
            fp.close()
            raise
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


def _atomic_write_text(path: Path, text: str) -> None:
    if path.is_symlink():
        raise ValueError(f"Refusing to write through symlink: {path}")
    target_mode = _target_file_mode(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as fh:
            tmp_path = fh.name
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def is_upstream(engine_used: str | None) -> bool:
    return isinstance(engine_used, str) and engine_used.lower().startswith(("upstream", "external_", "python_"))


def measured_engine(answer: dict) -> str:
    """`engine_used`, unless the server's provenance record says the result is not the upstream package's.

    dsps, galapy and prospector name themselves in `engine_used` after running only part of the package."""
    used = str(answer.get("engine_used"))
    prov = answer.get("engine_provenance")
    if is_upstream(used) and isinstance(prov, dict) and prov.get("kind") != "upstream":
        return f"built-in result, {used} ran in part"
    return used


def measured_note(answer: dict) -> str:
    """The server's own reason or scope note for the default Run."""
    prov = answer.get("engine_provenance")
    text = (prov.get("reason") or prov.get("note") or "") if isinstance(prov, dict) else ""
    return str(text).replace("|", "/")


def merged_note(scope: str, old: str) -> str:
    """The new list of built-in quantities, then what a person wrote after the old one."""
    hand = re.sub(r"^[\d-]+: Built-in: [^.]*\.?\s*", "", old)
    if "Built-in:" in scope:
        return f"{scope}. {hand}" if hand else scope
    return hand or scope


def render(snap: dict, meas: dict) -> str:
    if not isinstance(snap, dict) or not isinstance(snap.get("toolkits"), list):
        raise ValueError("snapshot JSON must be an object with a 'toolkits' list")
    if not isinstance(meas, dict) or not isinstance(meas.get("toolkits"), dict):
        raise ValueError("measured JSON must be an object with a 'toolkits' map")
    for field in ("date", "host", "server_version", "envs_installed"):
        if field not in meas:
            raise ValueError(f"measured JSON missing required key {field!r}")
    if not isinstance(meas["envs_installed"], list) or not all(isinstance(e, str) for e in meas["envs_installed"]):
        raise ValueError("measured JSON 'envs_installed' must be a list of strings")
    toolkits: list[dict] = []
    for item in snap["toolkits"]:
        if not isinstance(item, dict):
            raise ValueError("snapshot JSON 'toolkits' entries must be objects")
        slug = item.get("slug")
        if not isinstance(slug, str) or not slug:
            raise ValueError("snapshot JSON toolkit entry missing non-empty string 'slug'")
        for req_key in ("module", "default_engine", "upstream_importable"):
            if req_key not in item:
                raise ValueError(f"snapshot JSON toolkit {slug!r} missing required key {req_key!r}")
        toolkits.append(item)
    rows = sorted(toolkits, key=lambda r: r["slug"])
    m = meas["toolkits"]
    for slug, entry in m.items():
        if not isinstance(entry, dict):
            raise ValueError(f"measured JSON entry for {slug!r} must be an object")
    d_up = [r["slug"] for r in rows if is_upstream(m.get(r["slug"], {}).get("default"))]
    r_up = [r["slug"] for r in rows if is_upstream(m.get(r["slug"], {}).get("requested"))]
    either = sorted(set(d_up) | set(r_up))
    out = [
        "# Toolkit engine status",
        "",
        "Generated by `scripts/gen_toolkit_matrix.py` from `docs/toolkit_engines_snapshot.json` "
        "(`GET /api/toolkit-engines`) and `docs/toolkit_engines_measured.json`. "
        "`scripts/tests/test_toolkit_matrix.py` fails when this file differs from the generated text.",
        "",
        f"Measured {meas['date']} on {meas['host']}, server {meas['server_version']}, "
        f"managed envs installed: {', '.join(meas['envs_installed'])}.",
        "",
        "| Count | Toolkits |",
        "|---|---|",
        f"| Canonical toolkits | {len(rows)} |",
        f"| Default Run used upstream | {len(d_up)} |",
        f"| Upstream ran only when requested (prefer_upstream) | {len(set(r_up) - set(d_up))} |",
        f"| Ran upstream in either mode | {len(either)} |",
        f"| Stayed on the built-in engine in both modes | {len(rows) - len(either)} |",
        "",
        "Default is what Run does with an empty body. Requested is a body with `prefer_upstream` true. "
        "Engine columns come from the response `engine_used`; an answer whose `engine_provenance` is a preview "
        "is a built-in result even when part of the package ran. "
        "`Importable` is the server probe of the toolkit's Python module in the env its Run uses; "
        "`Default engine` is what the server derives from that probe and the backend mode, "
        "and it is the same function the status route reports.",
        "",
        "| Toolkit | Module | Env | Importable | Default engine | Measured default | Measured requested | Note |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        x = m.get(r["slug"], {})
        imp = r.get("upstream_version") or ("yes" if r["upstream_importable"] else "no")
        out.append(
            f"| {r['slug']} | {r['module']} | {r.get('env_group') or 'host python'} | {imp} | {r['default_engine']} "
            f"| {x.get('default', 'not run')} | {x.get('requested', 'not run')} | {x.get('note', '')} |"
        )
    return "\n".join(out) + "\n"


def fetch(url: str, body: dict | None = None, timeout: int = 300):
    safe_url = _validate_http_url(url)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0:
        raise ValueError(f"timeout must be a positive finite number, got {timeout!r}")
    data = json.dumps(body, allow_nan=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(safe_url, data=data, method="POST" if body is not None else "GET",
                                 headers={"content-type": "application/json"})
    opener = urllib.request.build_opener(_SafeRedirectHandler())
    try:
        with opener.open(req, timeout=timeout) as f:
            raw = f.read()
            try:
                return f.status, json.loads(raw, parse_constant=_reject_json_constant)
            except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as exc:
                raise ValueError(f"Malformed JSON from {_redact_url(safe_url)}: {exc}") from exc
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read(), parse_constant=_reject_json_constant)
        except Exception:
            return e.code, {}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--snapshot", default="", help="server base URL to read /api/toolkit-engines from")
    ap.add_argument("--measure", action="store_true", help="with --snapshot: run every toolkit twice")
    ap.add_argument("--date", default="")
    ap.add_argument("--host", default="")
    ap.add_argument("--envs", default="")
    args = ap.parse_args(argv)
    if args.snapshot:
        try:
            base = _validate_http_url(args.snapshot, allow_query_or_fragment=False).rstrip("/")
            code, snap = fetch(base + "/api/toolkit-engines")
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            print(f"ERROR: failed to fetch /api/toolkit-engines: {_redact_secrets(str(exc))}", file=sys.stderr)
            return 1
        if code != 200 or not isinstance(snap, dict) or not isinstance(snap.get("toolkits"), list):
            print(f"ERROR: invalid /api/toolkit-engines response (HTTP {code})", file=sys.stderr)
            return 1
        meas_out: dict | None = None
        if args.measure:
            try:
                health_code, health = fetch(base + "/api/health")
            except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
                print(f"ERROR: failed to fetch /api/health: {_redact_secrets(str(exc))}", file=sys.stderr)
                return 1
            if health_code != 200 or not isinstance(health, dict):
                print(f"ERROR: invalid /api/health response (HTTP {health_code})", file=sys.stderr)
                return 1
            tk = {}
            # Two passes, the second kept: a cold first import can exceed the worker timeout and fall
            # back to the built-in engine, which would read as "no upstream".
            try:
                for _pass in range(2):
                    tk = {}
                    for r in snap["toolkits"]:
                        if not isinstance(r, dict) or not isinstance(r.get("slug"), str) or not r["slug"]:
                            raise ValueError("invalid toolkit entry in /api/toolkit-engines response")
                        s = r["slug"]
                        if "/" in s or "\\" in s or ".." in s:
                            raise ValueError(f"invalid toolkit slug {s!r}")
                        s_quoted = urllib.parse.quote(s, safe="")
                        row = {}
                        modes = (
                            ("default", {}),
                            ("requested", {"prefer_upstream": True}),
                        )
                        for k, body in modes:
                            code, j = fetch(f"{base}/api/toolkits/{s_quoted}/run", body)
                            if code == 200 and not isinstance(j, dict):
                                raise ValueError(f"invalid response payload for toolkit {s!r}")
                            row[k] = measured_engine(j) if code == 200 else f"HTTP {code}"
                            if k == "default" and code == 200 and measured_note(j):
                                row["note"] = f"{args.date}: {measured_note(j)}"
                        tk[s] = row
                # Re-read the snapshot warm: the first read can precede the env probe and say "not importable".
                warm_code, warm_snap = fetch(base + "/api/toolkit-engines")
            except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
                print(f"ERROR: failed to measure toolkits: {_redact_secrets(str(exc))}", file=sys.stderr)
                return 1
            if warm_code != 200 or not isinstance(warm_snap, dict) or not isinstance(warm_snap.get("toolkits"), list):
                print(f"ERROR: invalid warm /api/toolkit-engines response (HTTP {warm_code})", file=sys.stderr)
                return 1
            snap = warm_snap
            # A hand-written note stays while the measurement it describes is unchanged, after the server's
            # own list of what the package did not compute.
            try:
                before = json.loads(MEAS.read_text(encoding="utf-8")).get("toolkits", {})
            except (OSError, ValueError):
                before = {}
            for slug, row in tk.items():
                old = before.get(slug) or {}
                if old.get("note") and all(old.get(k) == row.get(k) for k in ("default", "requested")):
                    row["note"] = merged_note(row.get("note") or "", old["note"])
            meas_out = {
                "date": args.date,
                "host": args.host,
                "server_version": health.get("version", "?"),
                "envs_installed": args.envs.split(",") if args.envs else [],
                "toolkits": tk,
            }
        try:
            snap_text = json.dumps(snap, indent=1, sort_keys=True, allow_nan=False) + "\n"
            meas_text = (
                json.dumps(meas_out, indent=1, sort_keys=True, allow_nan=False) + "\n"
                if meas_out is not None
                else None
            )
            if SNAP.is_symlink():
                raise ValueError(f"Refusing to write through symlink: {SNAP}")
            if meas_text is not None and MEAS.is_symlink():
                raise ValueError(f"Refusing to write through symlink: {MEAS}")
            _atomic_write_text(SNAP, snap_text)
            if meas_text is not None:
                _atomic_write_text(MEAS, meas_text)
        except (OSError, TypeError, ValueError) as exc:
            print(f"ERROR: failed to write snapshot/measured JSON: {_redact_secrets(str(exc))}", file=sys.stderr)
            return 1
    try:
        snap_data = json.loads(SNAP.read_text(encoding="utf-8"), parse_constant=_reject_json_constant)
        meas_data = json.loads(MEAS.read_text(encoding="utf-8"), parse_constant=_reject_json_constant)
        text = render(snap_data, meas_data)
    except (OSError, json.JSONDecodeError, UnicodeDecodeError, KeyError, TypeError, ValueError) as exc:
        print(f"ERROR: {_redact_secrets(str(exc))}", file=sys.stderr)
        return 1
    if args.write:
        try:
            _atomic_write_text(OUT, text)
        except (OSError, ValueError) as exc:
            print(f"ERROR: {_redact_secrets(str(exc))}", file=sys.stderr)
            return 1
    if args.check and (not OUT.exists() or OUT.read_text(encoding="utf-8") != text):
        print("docs/TOOLKIT_ENGINE_STATUS.md is out of date: run scripts/gen_toolkit_matrix.py --write", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
