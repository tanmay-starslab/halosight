"""HaloSight lab runtime: runs one toolkit adapter action inside a job directory.

Stdlib only, so it works in any managed toolkit environment. The server writes
``<job>/request.json`` and starts ``python -I halosight_lab_run.py --job-dir <job>``.
The adapter receives the inputs (copied into ``<job>/inputs``), the validated options
and a ``ctx`` object. Everything the job reports goes to ``<job>/events.ndjson``,
one JSON object per line; stdout and stderr go to ``<job>/log.txt``.

Event types: start, progress{frac,stage}, log{msg}, engine{step,package,version},
artifact{type,path,label}, done{ok,summary|error}.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import os
import platform
import shutil
import sys
import time
import traceback
from pathlib import Path

ARTIFACT_TYPES = ("table", "figure", "series", "json", "spectrum1d", "image2d", "raw")


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _copy_dir_confined(src_dir: Path, dst_dir: Path) -> tuple[int, str]:
    """Copy a directory input into the job folder while enforcing confinement."""
    src_root = src_dir.resolve()
    dst_dir.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256()
    total_bytes = 0
    copied_files: list[tuple[str, Path]] = []
    for root, dirs, files in os.walk(src_root, followlinks=False):
        dirs.sort()
        files.sort()
        root_path = Path(root)
        for d in dirs:
            dp = root_path / d
            if dp.is_symlink():
                resolved = dp.resolve()
                if resolved != src_root and src_root not in resolved.parents:
                    raise ValueError(f"input symlink {dp} escapes {src_dir}")
                continue
            (dst_dir / dp.relative_to(src_root)).mkdir(parents=True, exist_ok=True)
        for f in files:
            fp = root_path / f
            resolved = fp.resolve()
            if resolved != src_root and src_root not in resolved.parents:
                raise ValueError(f"input entry {fp} escapes {src_dir}")
            if not resolved.is_file():
                raise ValueError(f"input entry {fp} is not a regular file")
            rel = fp.relative_to(src_root)
            out = dst_dir / rel
            out.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(resolved, out)
            total_bytes += out.stat().st_size
            copied_files.append((rel.as_posix(), out))
    for rel_posix, out in sorted(copied_files, key=lambda item: item[0]):
        h.update(rel_posix.encode("utf-8"))
        h.update(b"\0")
        h.update(_sha256(out).encode("ascii"))
        h.update(b"\n")
    return total_bytes, h.hexdigest()


class LabContext:
    """What an adapter may do: report progress, log, record engines and artifacts."""

    def __init__(self, job_dir: Path):
        self.job_dir = job_dir
        self.out_dir = job_dir / "artifacts"
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.engines: list[dict] = []
        self.artifacts: list[dict] = []
        self._events = (job_dir / "events.ndjson").open("a", encoding="utf-8")

    def emit(self, event: dict) -> None:
        event.setdefault("ts", time.time())
        self._events.write(json.dumps(event, allow_nan=False) + "\n")
        self._events.flush()

    def progress(self, frac: float | None, stage: str = "") -> None:
        """Real progress only. Pass frac=None when upstream gives no measure."""
        if frac is not None:
            frac = min(1.0, max(0.0, float(frac)))
        self.emit({"t": "progress", "frac": frac, "stage": str(stage)[:200]})

    def log(self, msg: str) -> None:
        print(msg, flush=True)
        self.emit({"t": "log", "msg": str(msg)[:2000]})

    def engine(self, step: str, package: str, version: str, **extra) -> None:
        """Record the package that actually computed a step (shown in the engine badge)."""
        rec = {"step": step, "package": package, "version": str(version), **extra}
        self.engines.append(rec)
        self.emit({"t": "engine", **rec})

    def artifact(self, kind: str, relpath: str, label: str) -> None:
        if kind not in ARTIFACT_TYPES:
            raise ValueError(f"unknown artifact type {kind!r}")
        path = (self.job_dir / relpath).resolve()
        if self.job_dir.resolve() not in path.parents or not path.is_file():
            raise ValueError(f"artifact {relpath!r} is not a file inside the job directory")
        rec = {"type": kind, "path": relpath, "label": label}
        self.artifacts.append(rec)
        self.emit({"t": "artifact", **rec})

    def write_json(self, name: str, obj) -> str:
        rel = f"artifacts/{name}"
        (self.job_dir / rel).write_text(json.dumps(obj, indent=1, allow_nan=False), encoding="utf-8")
        return rel

    def write_text(self, name: str, text: str) -> str:
        rel = f"artifacts/{name}"
        (self.job_dir / rel).write_text(text, encoding="utf-8")
        return rel

    def close(self) -> None:
        self._events.close()


def _load_adapter(toolkit_dir: Path, entry: str):
    file_name, _, func_name = entry.partition(":")
    path = (toolkit_dir / file_name).resolve()
    if toolkit_dir.resolve() not in path.parents or not path.is_file():
        raise RuntimeError(f"adapter {file_name!r} not found in {toolkit_dir}")
    spec = importlib.util.spec_from_file_location(f"halosight_adapter_{toolkit_dir.name}", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    func = getattr(module, func_name, None)
    if not callable(func):
        raise RuntimeError(f"adapter {file_name} has no action function {func_name!r}")
    return module, func, path


def _json_safe(obj):
    if isinstance(obj, float) and not math.isfinite(obj):
        return None
    if isinstance(obj, dict):
        return {k: _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_json_safe(v) for v in obj]
    return obj


def run_job(job_dir: Path) -> int:
    req = json.loads((job_dir / "request.json").read_text(encoding="utf-8"))
    toolkit_dir = Path(req["toolkit_dir"])
    ctx = LabContext(job_dir)
    started = time.time()
    ctx.emit({"t": "start", "toolkit": req["toolkit"], "action": req["action"]})
    provenance = {
        "toolkit": req["toolkit"],
        "action": req["action"],
        "options": req["options"],
        "inputs": {},
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "host": platform.node(),
        "started": started,
    }
    try:
        # Copy inputs into the job so the run (and its export) stays self-contained.
        in_dir = job_dir / "inputs"
        in_dir.mkdir(exist_ok=True)
        inputs: dict[str, str] = {}
        rel_inputs: dict[str, str] = {}
        for slot, src in req["inputs"].items():
            src_path = Path(src)
            name = src_path.name if src_path.name.startswith(f"{slot}__") else f"{slot}__{src_path.name}"
            dst = in_dir / name
            if src_path.is_dir():
                total_bytes, digest = _copy_dir_confined(src_path, dst)
                inputs[slot] = str(dst)
                rel_inputs[slot] = f"inputs/{dst.name}"
                provenance["inputs"][slot] = {
                    "name": src_path.name,
                    "path": rel_inputs[slot],
                    "kind": "directory",
                    "bytes": total_bytes,
                    "sha256": digest,
                }
            else:
                shutil.copyfile(src_path, dst)
                inputs[slot] = str(dst)
                rel_inputs[slot] = f"inputs/{dst.name}"
                provenance["inputs"][slot] = {
                    "name": src_path.name,
                    "path": rel_inputs[slot],
                    "bytes": dst.stat().st_size,
                    "sha256": _sha256(dst),
                }
        module, func, adapter_path = _load_adapter(toolkit_dir, req["entry"])
        provenance["adapter"] = {"file": adapter_path.name, "sha256": _sha256(adapter_path)}
        summary = func(ctx, inputs, req["options"]) or {}
        make_script = getattr(module, "run_script", None)
        if callable(make_script):
            script = make_script(req["action"], rel_inputs, req["options"])
            (job_dir / "run.py").write_text(script, encoding="utf-8")
            ctx.artifact("raw", "run.py", "run.py (calls the upstream package directly)")
        provenance["engines"] = ctx.engines
        provenance["artifacts"] = ctx.artifacts
        provenance["finished"] = time.time()
        (job_dir / "provenance.json").write_text(
            json.dumps(_json_safe(provenance), indent=1), encoding="utf-8"
        )
        ctx.emit({"t": "done", "ok": True, "summary": _json_safe(summary)})
        return 0
    except Exception as exc:  # reported to the UI, full traceback kept in log.txt
        traceback.print_exc()
        sys.stderr.flush()
        ctx.emit({"t": "done", "ok": False, "error": f"{type(exc).__name__}: {exc}"[:2000]})
        return 1
    finally:
        ctx.close()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--job-dir", required=True)
    args = ap.parse_args(argv)
    os.environ.setdefault("MPLBACKEND", "Agg")
    return run_job(Path(args.job_dir).resolve())


if __name__ == "__main__":
    sys.exit(main())
