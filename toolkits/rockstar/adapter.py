"""ROCKSTAR / ytree lab adapter: Consistent-Trees / ROCKSTAR reader via ytree + binary preflight.

`preflight_rockstar` and `compute` are self-contained (stdlib, numpy, ytree) so the exported
run.py embeds their source verbatim.
"""

from __future__ import annotations

import inspect


def preflight_rockstar(require_binary=False):
    """Locate the external ROCKSTAR binary (ROCKSTAR_EXE or rockstar on PATH)."""
    import os
    import shutil
    from pathlib import Path

    install_msg = (
        "needs rockstar, not installed. Official install: build ROCKSTAR from source "
        "(https://bitbucket.org/gfcstanford/rockstar via `make`), set ROCKSTAR_EXE or add "
        "`rockstar` to PATH. Note: `mode='ytree_reader'` reads existing ROCKSTAR / "
        "Consistent-Trees outputs via `ytree` without the compiled binary."
    )

    def _resolve_exe(env_vars, candidates):
        for var in env_vars:
            raw = os.environ.get(var)
            if raw is None:
                continue
            val = raw.strip()
            if not val or "\x00" in val or any(ord(c) < 32 for c in val):
                continue
            if os.sep not in val and "/" not in val:
                found = shutil.which(val)
                if found:
                    fp = Path(found)
                    if fp.is_file() and os.access(fp, os.X_OK):
                        return fp.resolve()
                continue
            p = Path(val)
            if p.is_file() and os.access(p, os.X_OK):
                return p.resolve()
        for name in candidates:
            found = shutil.which(name)
            if found:
                fp = Path(found)
                if fp.is_file() and os.access(fp, os.X_OK):
                    return fp.resolve()
        return None

    exe = _resolve_exe(["ROCKSTAR_EXE"], ["rockstar", "rockstar-galaxies"])
    if exe is None:
        if require_binary:
            raise RuntimeError(install_msg)
        return {
            "ok": False,
            "executable": None,
            "name": None,
            "note": install_msg,
        }
    return {
        "ok": True,
        "executable": str(exe),
        "name": exe.name,
        "note": f"Detected external ROCKSTAR binary: {exe.name}",
    }


def compute(inputs, opt, log=print, _plot_data=None):
    """Read ROCKSTAR / Consistent-Trees outputs via ytree or execute the external rockstar binary."""
    import contextlib
    import importlib.metadata as meta
    import io
    import math
    import os
    from pathlib import Path
    import re
    import stat
    import subprocess
    import tempfile

    if isinstance(inputs, (str, Path)):
        inputs_map = {"catalog": str(inputs)}
    elif inputs is None:
        inputs_map = {}
    else:
        inputs_map = dict(inputs)

    def fin(val):
        try:
            fv = float(val)
            return fv if math.isfinite(fv) else None
        except Exception:
            return None

    def _confine_and_stat(raw_path, allowed_exts, max_bytes, label, read_bytes=False):
        raw_str = str(raw_path).strip()
        if not raw_str or "\x00" in raw_str:
            raise ValueError(f"{label} path must be a non-empty valid file path")
        p = Path(raw_str)
        if p.name in ("", ".", ".."):
            raise ValueError(f"{label} path {raw_str!r} must name a regular file")
        env_root = os.environ.get("CGS_LAB_INPUT_ROOT", "").strip()
        roots = []
        if env_root:
            for part in env_root.split(os.pathsep):
                if part.strip():
                    roots.append(Path(part.strip()).resolve())
        else:
            allowed_roots_opt = opt.get("allowed_roots")
            if isinstance(allowed_roots_opt, (list, tuple)):
                roots.extend(Path(str(r)).resolve() for r in allowed_roots_opt if str(r).strip())
            elif isinstance(allowed_roots_opt, str) and allowed_roots_opt.strip():
                roots.append(Path(allowed_roots_opt.strip()).resolve())

        cwd_res = Path.cwd().resolve()
        candidate = p if p.is_absolute() else (cwd_res / p)
        try:
            parent_res = candidate.parent.resolve(strict=True)
        except OSError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc

        open_target = parent_res / candidate.name
        effective_roots = roots if roots else [cwd_res]
        if not any(open_target.is_relative_to(r) for r in effective_roots):
            msg = (
                f"{label} path {p.name!r} is outside allowed input roots"
                if roots
                else f"{label} path {raw_str!r} escapes working directory"
            )
            raise ValueError(msg)

        if open_target.suffix.lower() not in allowed_exts:
            raise ValueError(
                f"{label} {p.name!r} must have extension in {sorted(allowed_exts)} (got {open_target.suffix!r})"
            )

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(open_target, flags)
        except FileNotFoundError as exc:
            raise FileNotFoundError(f"{label} not found: {p}") from exc
        except OSError as exc:
            raise ValueError(f"{label} {p.name!r} could not be opened: {exc}") from exc
        raw_data = None
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError(f"{label} {p.name!r} must be a regular file")
            if st.st_size <= 0:
                raise ValueError(f"{label} {p.name!r} is empty")
            if st.st_size > max_bytes:
                raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
            if read_bytes:
                with os.fdopen(fd, "rb") as fh:
                    fd = -1
                    raw_data = fh.read(max_bytes + 1)
                if not raw_data:
                    raise ValueError(f"{label} {p.name!r} is empty")
                if len(raw_data) > max_bytes:
                    raise ValueError(f"{label} {p.name!r} exceeds maximum allowed size ({max_bytes} bytes)")
        finally:
            if fd >= 0:
                os.close(fd)

        return open_target, raw_data

    mode = str(opt.get("mode", "auto")).strip().lower()
    if mode not in ("auto", "ytree_reader", "rockstar_binary"):
        raise ValueError(f"Unsupported mode {mode!r}; expected auto, ytree_reader, or rockstar_binary")
    delim_opt = str(opt.get("delimiter", "auto")).strip().lower()
    if delim_opt not in ("auto", "whitespace", "comma", "tab"):
        raise ValueError(f"Unsupported delimiter {delim_opt!r}")

    log_host_mass = float(opt.get("log_host_mass", 12.08))
    redshift = float(opt.get("redshift", 0.0))
    h0 = float(opt.get("h0", 0.6774))
    omega_m = float(opt.get("omega_m", 0.3089))
    omega_l = float(opt.get("omega_l", 0.6911))
    fof_l = float(opt.get("fof_linking_length", 0.28))
    fof_f = float(opt.get("fof_fraction", 0.70))
    min_p = int(opt.get("min_halo_particles", 16))

    for pname, val in (
        ("log_host_mass", log_host_mass),
        ("redshift", redshift),
        ("h0", h0),
        ("omega_m", omega_m),
        ("omega_l", omega_l),
        ("fof_linking_length", fof_l),
        ("fof_fraction", fof_f),
    ):
        if not math.isfinite(val):
            raise ValueError(f"ROCKSTAR parameter {pname!r} must be finite")

    if not (8.0 <= log_host_mass <= 15.5):
        raise ValueError("log_host_mass must be in [8.0, 15.5]")
    if not (0.0 <= redshift <= 15.0):
        raise ValueError("redshift must be in [0.0, 15.0]")
    if not (0.5 <= h0 <= 0.9):
        raise ValueError("h0 must be in [0.5, 0.9]")
    if not (0.05 <= omega_m <= 0.95):
        raise ValueError("omega_m must be in [0.05, 0.95]")
    if not (0.0 <= omega_l <= 0.95):
        raise ValueError("omega_l must be in [0.0, 0.95]")
    if not (0.12 <= fof_l <= 0.50):
        raise ValueError("fof_linking_length must be in [0.12, 0.50]")
    if not (0.25 <= fof_f <= 0.92):
        raise ValueError("fof_fraction must be in [0.25, 0.92]")
    if not (8 <= min_p <= 200):
        raise ValueError("min_halo_particles must be in [8, 200]")

    warnings = []
    cat_raw = inputs_map.get("catalog")
    has_catalog = cat_raw is not None and str(cat_raw).strip() != ""

    if mode == "rockstar_binary" and has_catalog:
        raise ValueError(
            "mode='rockstar_binary' runs the ROCKSTAR halo finder on a synthetic particle ring and cannot "
            "consume an uploaded 'catalog'; use mode='ytree_reader' or 'auto' to read an uploaded catalog."
        )

    bin_preflight = preflight_rockstar(require_binary=(mode == "rockstar_binary"))

    if mode == "rockstar_binary":
        exe_path = bin_preflight["executable"]
        m_part_msun_h = (10.0 ** log_host_mass / 200.0) * h0
        log(f"Running external ROCKSTAR executable: {bin_preflight['name']}")
        with tempfile.TemporaryDirectory(prefix="cgs-rockstar-bin-") as tmpdir:
            tmp = Path(tmpdir)
            outbase = tmp / "out"
            outbase.mkdir(parents=True, exist_ok=True)
            part_file = tmp / "particles.ascii"
            cfg_file = tmp / "rockstar.cfg"

            lines = []
            for i in range(200):
                ang = 2.0 * math.pi * (i / 200.0)
                r = 0.05 + 0.15 * ((i % 20) / 20.0)
                x = 5.0 + r * math.cos(ang)
                y = 5.0 + r * math.sin(ang)
                z = 5.0 + 0.02 * math.sin(3.0 * ang)
                vx = -80.0 * math.sin(ang)
                vy = 80.0 * math.cos(ang)
                vz = 15.0 * math.cos(2.0 * ang)
                lines.append(f"{x:.6f} {y:.6f} {z:.6f} {vx:.3f} {vy:.3f} {vz:.3f} {i}\n")
            part_file.write_text("".join(lines), encoding="utf-8")

            cfg_file.write_text(
                "\n".join(
                    [
                        'FILE_FORMAT = "ASCII"',
                        f"PARTICLE_MASS = {m_part_msun_h:.6e}",
                        f"h0 = {h0:.4f}",
                        f"Ol = {omega_l:.4f}",
                        f"Om = {omega_m:.4f}",
                        "BOX_SIZE = 10.0",
                        f"FOF_LINKING_LENGTH = {fof_l:.3f}",
                        f"FOF_FRACTION = {fof_f:.3f}",
                        f"MIN_HALO_OUTPUT_SIZE = {min_p}",
                        "PARALLEL_IO = 0",
                        f'OUTBASE = "{outbase}"',
                        'OUTPUT_FORMAT = "ASCII"',
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            proc = subprocess.run(
                [exe_path, "-c", str(cfg_file), str(part_file)],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
            if proc.returncode != 0:
                detail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
                raise RuntimeError(
                    f"ROCKSTAR exited with code {proc.returncode}: {' | '.join(detail)}"
                )
            ascii_files = sorted(outbase.glob("halos_*.ascii"))
            if not ascii_files:
                raise RuntimeError("ROCKSTAR completed without writing halos_*.ascii output")
            halos = []
            for ln in ascii_files[0].read_text(encoding="utf-8", errors="replace").splitlines():
                s = ln.strip()
                if not s or s.startswith("#"):
                    continue
                cols = s.split()
                hid = int(cols[0]) if cols else len(halos)
                mvir_msun_h = fin(cols[2]) if len(cols) > 2 else None
                mvir = round(mvir_msun_h / h0, 3) if mvir_msun_h is not None else None
                halos.append({"id": hid, "scale_factor": round(1.0 / (1.0 + redshift), 5), "m_vir_msun": mvir})
            if _plot_data is not None:
                _plot_data["halos"] = halos
            return {
                "toolkit": "rockstar",
                "engine": "rockstar_binary",
                "executable": bin_preflight["name"],
                "ytree_version": None,
                "rockstar_binary_installed": True,
                "rockstar_binary_executed": True,
                "rockstar_binary_note": bin_preflight["note"],
                "input_source": "rockstar_ascii_particles",
                "arbor_type": None,
                "n_halos": len(halos),
                "halos": halos,
                "shmf_alpha": None,
                "warnings": warnings,
            }

    quiet = io.StringIO()
    try:
        with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            import ytree
    except ImportError as exc:
        raise ImportError(
            "Missing upstream package 'ytree'. Install the 'cgm' managed environment "
            "(or run: pip install ytree). Note: running ROCKSTAR halo finding itself also "
            "requires the external compiled 'rockstar' binary (ROCKSTAR_EXE)."
        ) from exc

    try:
        ytree_version = meta.version("ytree")
    except Exception:
        ytree_version = str(getattr(ytree, "__version__", "installed"))

    def _parse_halo_table(raw_text):
        lines = raw_text.splitlines()
        sep_map = {"auto": None, "whitespace": None, "comma": ",", "tab": "\t"}
        sep = sep_map[delim_opt]
        header = None
        rows_out = []

        def _norm_col(name):
            return re.sub(r"[^a-z0-9_]+", "", name.strip().lower())

        for line_no, raw_ln in enumerate(lines, start=1):
            s = raw_ln.strip()
            if not s or s.startswith("#"):
                continue
            if delim_opt == "auto":
                if "\t" in s:
                    parts = [p.strip() for p in s.split("\t")]
                elif "," in s:
                    parts = [p.strip() for p in s.split(",")]
                else:
                    parts = s.split()
            else:
                parts = [p.strip() for p in s.split(sep)] if sep is not None else s.split()
            parts = [p for p in parts if p != ""]
            if not parts:
                continue

            if header is None:
                try:
                    float(parts[0])
                    raise ValueError("Halo CSV/TXT table must begin with a header row")
                except ValueError as exc:
                    if "Halo CSV/TXT table" in str(exc):
                        raise
                header = [_norm_col(c) for c in parts]
                continue

            row = {}
            for idx, col_name in enumerate(header):
                if idx < len(parts):
                    row[col_name] = parts[idx]
            m_val = None
            for mcol in ("m_vir_msun", "mvir", "m_sub", "mass_msun", "mass"):
                if mcol in row:
                    m_val = fin(row[mcol])
                    break
            if m_val is None and "log_m_vir" in row:
                lm = fin(row["log_m_vir"])
                if lm is not None:
                    m_val = 10.0 ** lm
            if m_val is None or m_val <= 0.0:
                raise ValueError(f"Halo table row {line_no} lacks valid positive halo mass")
            spin_val = None
            for scol in ("spin_bullock", "spin", "lambda_b"):
                if scol in row:
                    spin_val = fin(row[scol])
                    break
            rvir_val = None
            for rcol in ("r_vir_kpc", "rvir", "r_vir"):
                if rcol in row:
                    rvir_val = fin(row[rcol])
                    break
            hid_val = row.get("id", str(len(rows_out)))
            rows_out.append({
                "id": str(hid_val),
                "scale_factor": round(1.0 / (1.0 + redshift), 5),
                "m_vir_msun": m_val,
                "r_vir_kpc": rvir_val,
                "spin_bullock": spin_val,
            })

        if not rows_out:
            raise ValueError("Halo table contains zero valid rows")
        return rows_out

    def _compute_shmf_alpha(halo_rows, m_host):
        log_mus = [
            math.log10(r["m_vir_msun"] / m_host)
            for r in halo_rows
            if r.get("m_vir_msun") is not None and r["m_vir_msun"] > 0 and m_host > 0
        ]
        if len(log_mus) < 2:
            return None
        s_lmu = sorted(log_mus)
        n = len(s_lmu)
        xs = s_lmu[:-1]
        ys = [math.log10(max(1, n - i)) for i in range(n - 1)]
        if len(set(xs)) < 2:
            return None
        mx = sum(xs) / len(xs)
        my = sum(ys) / len(ys)
        num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
        den = sum((x - mx) ** 2 for x in xs)
        if den <= 1e-9:
            return None
        return round(max(0.2, min(2.0, -num / den)), 4)

    def _extract_ytree_arbor(arbor):
        n_trees = int(len(arbor))
        if n_trees <= 0:
            raise ValueError("ytree arbor contains zero trees")
        root = arbor[0]
        halo_rows = []
        try:
            prog_iter = list(root["prog"])
        except Exception as exc:
            warnings.append(f"ytree root['prog'] query failed ({exc}); using root node only")
            prog_iter = [root]
        if not prog_iter:
            prog_iter = [root]
        for idx, node in enumerate(prog_iter[:64]):
            try:
                m_val = fin(node["mass"].to("Msun").value)
            except Exception:
                m_val = fin(node["mass"])
            try:
                sf_val = fin(node["scale_factor"])
            except Exception:
                sf_val = None
            try:
                sp_val = fin(node["spin_parameter"])
            except Exception:
                try:
                    sp_val = fin(node["spin"])
                except Exception:
                    sp_val = None
            try:
                rv_val = fin(node["virial_radius"].to("kpc").value)
            except Exception:
                rv_val = None
            try:
                uid = str(int(node["uid"]))
            except Exception:
                uid = str(idx)
            halo_rows.append({
                "id": uid,
                "scale_factor": round(sf_val, 5) if sf_val is not None else None,
                "m_vir_msun": m_val,
                "r_vir_kpc": round(rv_val, 3) if rv_val is not None else None,
                "spin_bullock": round(sp_val, 5) if sp_val is not None else None,
            })
        return type(arbor).__name__, n_trees, halo_rows

    log(f"Running ytree {ytree_version} (mode={mode})")
    host_mass_msun = 10.0 ** log_host_mass
    arbor_type = None
    n_root_halos = 0
    halo_rows = []
    input_source = "synthetic_consistent_trees_demo"

    is_subhalo_catalog = False
    if has_catalog:
        cat_ext = Path(str(cat_raw).strip()).suffix.lower()
        is_csv = cat_ext in {".csv", ".tsv", ".txt"}
        cat_path, cat_bytes = _confine_and_stat(
            cat_raw,
            {".dat", ".list", ".h5", ".hdf5", ".csv", ".tsv", ".txt"},
            256_000_000,
            "ROCKSTAR / Consistent-Trees catalog",
            read_bytes=is_csv,
        )
        input_source = f"uploaded:{cat_path.name}"
        if is_csv:
            halo_rows = _parse_halo_table(cat_bytes.decode("utf-8"))
            n_root_halos = len(halo_rows)
            arbor_type = "HaloTable"
            is_subhalo_catalog = True
        else:
            if cat_path.suffix.lower() in (".h5", ".hdf5"):
                with cat_path.open("rb") as fh:
                    if fh.read(8) != b"\x89HDF\r\n\x1a\n":
                        raise ValueError(f"{cat_path.name} is not a valid HDF5 file")
            arbor = ytree.load(str(cat_path))
            arbor_type, n_root_halos, halo_rows = _extract_ytree_arbor(arbor)
    else:
        a_obs = 1.0 / (1.0 + redshift)
        m_msun_h = host_mass_msun * h0
        r_vir_kpc_h = 200.0 * ((m_msun_h / 1e12) ** (1.0 / 3.0))
        tree_lines = [
            "#scale(0) id(1) desc_scale(2) desc_id(3) num_prog(4) pid(5) upid(6) desc_pid(7) phantom(8) "
            "sam_Mvir(9) Mvir(10) Rvir(11) rs(12) vrms(13) mmp?(14) scale_of_last_MM(15) vmax(16) "
            "x(17) y(18) z(19) vx(20) vy(21) vz(22) Jx(23) Jy(24) Jz(25) Spin(26)",
            f"#Omega_M = {omega_m:.4f}; Omega_L = {omega_l:.4f}; h0 = {h0:.4f}",
            "#Full box size = 100.0 Mpc/h",
            "#Consistent Trees",
            "#Mvir: Virial mass (Msun/h)",
            "#Rvir: Virial radius (kpc/h)",
            "#Spin: Dimensionless spin parameter",
            "1",
            "#tree 0",
        ]
        scales = [a_obs * (1.0 - 0.15 * i) for i in range(4)]
        for i, sc in enumerate(scales):
            hid = 100 - 10 * i
            desc_sc = 0.0 if i == 0 else scales[i - 1]
            desc_id = -1 if i == 0 else (100 - 10 * (i - 1))
            num_prog = 1 if i < 3 else 0
            frac = max(0.2, 1.0 - 0.22 * i)
            m_i = m_msun_h * frac
            r_i = r_vir_kpc_h * (frac ** (1.0 / 3.0))
            vmax_i = 160.0 * (frac ** 0.35)
            tree_lines.append(
                f"{sc:.5f} {hid} {desc_sc:.5f} {desc_id} {num_prog} -1 -1 -1 0 "
                f"{m_i:.4e} {m_i:.4e} {r_i:.2f} {r_i / 10.0:.2f} {vmax_i * 1.05:.1f} 1 0.35000 {vmax_i:.1f} "
                f"50.10 50.20 50.30 12.0 -8.0 4.0 1.2e12 2.4e12 4.8e12 {0.036 - 0.001 * i:.4f}"
            )
        with tempfile.TemporaryDirectory(prefix="cgs-ytree-demo-") as tmpdir:
            demo_tree = Path(tmpdir) / "tree_0_0_0.dat"
            demo_tree.write_text("\n".join(tree_lines) + "\n", encoding="utf-8")
            arbor = ytree.load(str(demo_tree))
            arbor_type, n_root_halos, halo_rows = _extract_ytree_arbor(arbor)

    shmf_alpha = _compute_shmf_alpha(halo_rows, host_mass_msun) if is_subhalo_catalog else None
    root_mass = halo_rows[0]["m_vir_msun"] if halo_rows else None
    if _plot_data is not None:
        _plot_data["halos"] = halo_rows

    return {
        "toolkit": "rockstar",
        "engine": "ytree",
        "executable": bin_preflight["name"],
        "ytree_version": ytree_version,
        "rockstar_binary_installed": bool(bin_preflight["ok"]),
        "rockstar_binary_executed": False,
        "rockstar_binary_note": bin_preflight["note"],
        "input_source": input_source,
        "arbor_type": arbor_type,
        "n_root_halos": n_root_halos,
        "n_halos": len(halo_rows),
        "root_mass_msun": round(root_mass, 3) if root_mass is not None else None,
        "shmf_alpha": shmf_alpha,
        "halos": halo_rows,
        "warnings": warnings,
    }


def _figure(res, png_path, plot_data=None):
    import math
    import numpy as np

    halos = res.get("halos") or []
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        fig, ax = plt.subplots(figsize=(5.6, 3.7), dpi=160)
        valid = [(h.get("scale_factor"), h.get("m_vir_msun")) for h in halos if h.get("m_vir_msun")]
        if valid and all(a is not None for a, _ in valid):
            xs = [a for a, _ in valid]
            ys = [math.log10(max(m, 1.0)) for _, m in valid]
            ax.plot(xs, ys, "-o", color="#1f4e78", lw=1.7, ms=4, label=r"$\log_{10} M_{\rm vir}(a)$")
            ax.set_xlabel("Scale factor a")
            ax.set_ylabel(r"$\log_{10}(M_{\rm vir} / M_\odot)$")
        elif valid:
            ys = sorted([math.log10(max(m, 1.0)) for _, m in valid])
            ns = [len(ys) - i for i in range(len(ys))]
            ax.plot(ys, ns, "-o", color="#1b9e77", lw=1.7, ms=4, label="Cumulative N(>M)")
            ax.set_yscale("log")
            ax.set_xlabel(r"$\log_{10}(M_{\rm vir} / M_\odot)$")
            ax.set_ylabel("N(>M)")
        ax.set_title(f"ROCKSTAR / ytree ({res['engine']})")
        ax.legend(frameon=False, fontsize=8)
        fig.tight_layout()
        fig.savefig(png_path)
        plt.close(fig)
        return
    except ImportError:
        pass

    import struct
    import zlib
    from pathlib import Path

    w_px, h_px = 640, 360
    img = np.full((h_px, w_px, 3), 255, dtype=np.uint8)
    pad_l, pad_r, pad_t, pad_b = 56, 28, 28, 42
    img[pad_t, pad_l : w_px - pad_r] = (80, 90, 105)
    img[h_px - pad_b, pad_l : w_px - pad_r] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, pad_l] = (80, 90, 105)
    img[pad_t : h_px - pad_b + 1, w_px - pad_r] = (80, 90, 105)
    raw = b"".join(b"\x00" + img[row].tobytes() for row in range(h_px))

    def _chunk(tag, payload):
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w_px, h_px, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b"")
    Path(png_path).write_bytes(png_bytes)


def _table(columns, rows):
    return {"columns": columns, "rows": rows}


def analyze(ctx, inputs, options):
    ctx.progress(None, f"running ROCKSTAR / ytree ({options['mode']})")
    plot_data = {} if options.get("figure", True) else None
    res = compute(inputs, options, log=ctx.log, _plot_data=plot_data)
    if res["rockstar_binary_executed"]:
        ctx.engine("phase-space halo finder", "rockstar", res["executable"])
    else:
        ctx.engine("merger-tree reader", "ytree", res["ytree_version"], module="ytree")
    ctx.progress(0.7, "writing results")

    sum_cols = [
        {"id": "metric", "label": "Metric"},
        {"id": "value", "label": "Value"},
        {"id": "unit", "label": "Unit"},
    ]
    sum_rows = [
        ["Engine", res["engine"], ""],
        ["Input source", res["input_source"], ""],
        ["Arbor type", res.get("arbor_type") or "", ""],
        ["Root halos", res["n_root_halos"] if "n_root_halos" in res else res["n_halos"], ""],
        ["Halos / steps", res["n_halos"], ""],
        ["Root M_vir", res.get("root_mass_msun"), "M_sun"],
        ["SHMF slope alpha", res.get("shmf_alpha"), ""],
        ["ROCKSTAR binary installed", res["rockstar_binary_installed"], ""],
    ]
    rel = ctx.write_json("summary.json", _table(sum_cols, sum_rows))
    ctx.artifact("table", rel, "ROCKSTAR / ytree summary")

    halo_cols = [
        {"id": "id", "label": "Halo ID"},
        {"id": "scale_factor", "label": "Scale factor a"},
        {"id": "m_vir_msun", "label": "M_vir", "unit": "M_sun"},
        {"id": "r_vir_kpc", "label": "R_vir", "unit": "kpc"},
        {"id": "spin_bullock", "label": "Spin"},
    ]
    rel = ctx.write_json(
        "halos.json",
        _table(halo_cols, [[r.get(c["id"]) for c in halo_cols] for r in res["halos"]]),
    )
    ctx.artifact("table", rel, "Merger-tree / halo rows")

    rel = ctx.write_json("results.json", res)
    ctx.artifact("json", rel, "results.json")

    if options.get("figure", True):
        ctx.progress(0.85, "plotting merger-tree growth")
        try:
            _figure(res, ctx.out_dir / "shmf.png", plot_data=plot_data)
            ctx.artifact("figure", "artifacts/shmf.png", "ROCKSTAR / ytree diagnostics")
        except Exception as exc:
            ctx.log(f"figure skipped: {exc}")

    ctx.progress(1.0, "done")
    return {
        "engine": res["engine"],
        "ytree_version": res["ytree_version"],
        "rockstar_binary_installed": res["rockstar_binary_installed"],
        "n_halos": res["n_halos"],
        "root_mass_msun": res.get("root_mass_msun"),
    }


def run_script(action, inputs, options):
    """Standalone script that repeats this run with ytree / ROCKSTAR directly."""
    src = inspect.getsource(preflight_rockstar) + "\n\n\n" + inspect.getsource(compute)
    return (
        '"""Repeat a HaloSight ROCKSTAR / ytree lab run directly.\n\n'
        "Run from the exported job folder: python run.py\n"
        'It writes run_py_results.json, which must equal artifacts/results.json.\n"""\n'
        "import json\n\n"
        f"INPUTS = {dict(sorted(inputs.items()))!r}\n"
        f"OPTIONS = {dict(sorted(options.items()))!r}\n\n\n"
        f"{src}\n\n"
        'if __name__ == "__main__":\n'
        "    res = compute(INPUTS, OPTIONS)\n"
        '    with open("run_py_results.json", "w") as fh:\n'
        "        json.dump(res, fh, indent=1, allow_nan=False)\n"
        "    print('engine =', res['engine'], 'n_halos =', res['n_halos'])\n"
    )
