"""Deterministic contract tests for HaloSight's 46 Dual-Engine Upstream Scientific Toolkits.

Verifies Wave 89C invariants across:
  1. Canonical 46-toolkit parity across Python probe, upstream introspector,
     Rust server routes (`lib.rs`), `backends_api.rs`, `upstream_runner.rs`,
     and the UI registry (`ui/src/lib/toolkitRegistry.ts` & `toolkitIds.ts`).
  2. Explicit upstream package name, import probe, minimum version, and
     supported input file extensions (`.fits`, `.hdf5`, `.h5`, `.dat`, `.csv`)
     for every registered dual-engine toolkit.
  3. Provenance metadata (`engine: "upstream" | "builtin_rust"`) and zero
     broken or orphaned upstream runner / route mappings.
  4. Input-file extension validation invariants in `upstream_runner.rs`.
"""

from __future__ import annotations

import re
import sys
import types
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import cgs_backends_probe as probe  # noqa: E402
import cgs_live_client as live_client  # noqa: E402
import cgs_upstream_inspect as upstream_inspect  # noqa: E402

SERVER_LIB_RS = REPO_ROOT / "crates" / "cgs-server" / "src" / "lib.rs"
BACKENDS_API_RS = REPO_ROOT / "crates" / "cgs-server" / "src" / "backends_api.rs"
UPSTREAM_RUNNER_RS = REPO_ROOT / "crates" / "cgs-server" / "src" / "upstream_runner.rs"
UI_TOOLKIT_REGISTRY_TS = REPO_ROOT / "ui" / "src" / "lib" / "toolkitRegistry.ts"
UI_TOOLKIT_IDS_TS = REPO_ROOT / "ui" / "src" / "lib" / "toolkitIds.ts"

CANONICAL_SCIENTIFIC_EXTENSIONS = {".fits", ".hdf5", ".h5", ".athdf", ".dat", ".csv", ".txt"}
VERSION_RE = re.compile(r"^\d+\.\d+(?:\.\d+)?(?:\.dev\d+)?$")


def _parse_ui_toolkit_specs() -> dict[str, dict[str, object]]:
    """Parse all static ExternalToolkitSpec entries from ui/src/lib/toolkitRegistry.ts."""
    src = UI_TOOLKIT_REGISTRY_TS.read_text(encoding="utf-8")
    specs_region = src.split("const registryMap", 1)[0]

    # Split on object boundaries that begin with `id: '<slug>',`
    block_re = re.compile(
        r"id:\s*'([a-z0-9_-]+)',\s*(.*?)\n\s*supportsPopout:\s*(true|false),",
        re.DOTALL,
    )
    specs: dict[str, dict[str, object]] = {}
    for match in block_re.finditer(specs_region):
        tid = match.group(1)
        body = match.group(2)

        def _extract_str(field: str) -> str | None:
            m = re.search(rf"{field}:\s*'([^']+)'", body)
            return m.group(1) if m else None

        ext_match = re.search(r"supportedInputExtensions:\s*\[([^\]]*)\]", body, re.DOTALL)
        exts = re.findall(r"'([^']+)'", ext_match.group(1)) if ext_match else []

        specs[tid] = {
            "upstreamPackage": _extract_str("upstreamPackage"),
            "upstreamImportProbe": _extract_str("upstreamImportProbe"),
            "minUpstreamVersion": _extract_str("minUpstreamVersion"),
            "supportedInputExtensions": exts,
            "installCmd": _extract_str("installCmd"),
            "canonicalDeckFilename": _extract_str("canonicalDeckFilename"),
        }
    return specs


def _parse_rust_str_slice(path: Path, const_name: str) -> list[str]:
    src = path.read_text(encoding="utf-8")
    m = re.search(
        rf"pub const {const_name}:\s*&\[&str\]\s*=\s*&\[(.*?)\];",
        src,
        re.DOTALL,
    )
    assert m is not None, f"Could not find `pub const {const_name}` in {path}"
    return re.findall(r'"([^"]+)"', m.group(1))


def test_all_46_canonical_toolkits_have_consistent_backend_routing_and_zero_orphans() -> None:
    canonical = set(live_client.CANONICAL_TOOLKIT_SLUGS)
    assert len(canonical) == 46

    # 1. Server routes in crates/cgs-server/src/lib.rs
    lib_src = SERVER_LIB_RS.read_text(encoding="utf-8")
    all_routes = set(re.findall(r'"(/api/[^"]+)"', lib_src))
    toolkit_routes = [r for r in all_routes if r.startswith("/api/toolkits/")]
    route_slugs = {r.split("/")[3] for r in toolkit_routes if len(r.split("/")) >= 4}

    assert route_slugs == canonical, (
        f"Server /api/toolkits/* routes drift from canonical 46 toolkits: "
        f"missing={canonical - route_slugs}, orphaned={route_slugs - canonical}"
    )

    for slug in sorted(canonical):
        status_sub = live_client.TOOLKIT_STATUS_SUBPATH.get(slug, "status")
        expected_status = f"/api/toolkits/{slug}/{status_sub}"
        assert expected_status in all_routes, f"Missing status route {expected_status} for {slug}"
        slug_routes = [r for r in toolkit_routes if r.startswith(f"/api/toolkits/{slug}/")]
        assert len(slug_routes) >= 2, f"Toolkit {slug} must expose both status and execution routes"

    # 2. Backend probe catalog
    probe_toolkits = {s.toolkit_id for s in probe.BACKEND_CATALOG if s.toolkit_id != "core"}
    assert probe_toolkits == canonical

    # 3. Upstream introspector module-to-toolkit mapping
    inspect_toolkits = set(upstream_inspect.UPSTREAM_MODULE_TO_TOOLKIT.values())
    assert inspect_toolkits == canonical

    # 4. Rust backends_api.rs KNOWN_BACKEND_IDS covers all 46 toolkits + all 51 probe IDs
    known_ids = set(_parse_rust_str_slice(BACKENDS_API_RS, "KNOWN_BACKEND_IDS"))
    probe_pkg_ids = {s.id for s in probe.BACKEND_CATALOG}
    assert canonical.issubset(known_ids), f"Missing canonical slugs in KNOWN_BACKEND_IDS: {canonical - known_ids}"
    assert probe_pkg_ids.issubset(known_ids), f"Missing probe IDs in KNOWN_BACKEND_IDS: {probe_pkg_ids - known_ids}"
    assert "yt-workbench" in known_ids

    # 5. Rust upstream_runner.rs ALLOWED_UPSTREAM_MODULES exact parity with Python introspector
    rust_allowed = set(_parse_rust_str_slice(UPSTREAM_RUNNER_RS, "ALLOWED_UPSTREAM_MODULES"))
    py_allowed = set(upstream_inspect.ALLOWED_UPSTREAM_MODULES)
    assert rust_allowed == py_allowed, (
        f"ALLOWED_UPSTREAM_MODULES mismatch: rust_only={rust_allowed - py_allowed}, "
        f"py_only={py_allowed - rust_allowed}"
    )
    # Zero orphaned module mappings
    for mod_name, tk_id in upstream_inspect.UPSTREAM_MODULE_TO_TOOLKIT.items():
        assert mod_name in rust_allowed
        assert tk_id in canonical, f"Orphaned module mapping {mod_name!r} -> {tk_id!r}"


def test_ui_toolkit_registry_declares_upstream_package_probe_version_and_extensions() -> None:
    ui_specs = _parse_ui_toolkit_specs()
    assert len(ui_specs) == 47, f"Expected 47 built-in UI toolkits (46 dual-engine + yt-workbench), got {len(ui_specs)}"

    # Canonical 46 toolkit slugs + yt-workbench (exact 1-to-1 parity with UI registry IDs)
    canonical = set(live_client.CANONICAL_TOOLKIT_SLUGS)
    expected_ui_ids = canonical | {"yt-workbench"}
    assert set(ui_specs.keys()) == expected_ui_ids

    # Build lookup from probe catalog
    probe_by_tk: dict[str, list[probe.BackendSpec]] = {}
    for spec in probe.BACKEND_CATALOG:
        if spec.toolkit_id != "core":
            probe_by_tk.setdefault(spec.toolkit_id, []).append(spec)

    rust_allowed = set(_parse_rust_str_slice(UPSTREAM_RUNNER_RS, "ALLOWED_UPSTREAM_MODULES"))

    for ui_id, meta in sorted(ui_specs.items()):
        pkg = meta["upstreamPackage"]
        import_probe = meta["upstreamImportProbe"]
        min_ver = meta["minUpstreamVersion"]
        exts = meta["supportedInputExtensions"]

        assert isinstance(pkg, str) and len(pkg.strip()) > 0, f"{ui_id} missing upstreamPackage"
        assert isinstance(import_probe, str) and len(import_probe.strip()) > 0, f"{ui_id} missing upstreamImportProbe"
        assert isinstance(min_ver, str) and VERSION_RE.match(min_ver), (
            f"{ui_id} has invalid minUpstreamVersion {min_ver!r}"
        )
        assert isinstance(exts, list) and len(exts) >= 2, (
            f"{ui_id} must declare supportedInputExtensions"
        )
        for ext in exts:
            assert ext in CANONICAL_SCIENTIFIC_EXTENSIONS, (
                f"{ui_id} declares unexpected extension {ext!r}"
            )

        # Verify parity with cgs_backends_probe.py
        probe_tk = "trident-yt" if ui_id in {"trident", "yt-workbench"} else ui_id
        matching_probe_specs = probe_by_tk[probe_tk]
        if ui_id == "yt-workbench":
            matching_probe_specs = [s for s in matching_probe_specs if s.id == "yt"]
        elif ui_id == "trident":
            matching_probe_specs = [s for s in matching_probe_specs if s.id == "trident"]

        probe_pips = {s.pip_package for s in matching_probe_specs}
        probe_imports = {s.import_name for s in matching_probe_specs}
        assert pkg in probe_pips, f"UI {ui_id} upstreamPackage={pkg!r} not in probe pip_packages {probe_pips}"
        assert import_probe in probe_imports, (
            f"UI {ui_id} upstreamImportProbe={import_probe!r} not in probe import_names {probe_imports}"
        )

        # Verify per-backend min_version & supported_extensions parity with cgs_backends_probe.py
        primary_specs = [
            s for s in matching_probe_specs if s.pip_package == pkg and s.import_name == import_probe
        ]
        assert len(primary_specs) == 1, f"Expected unique primary probe spec for {ui_id}, got {primary_specs}"
        primary = primary_specs[0]
        assert primary.min_version == min_ver, (
            f"UI {ui_id} minUpstreamVersion={min_ver!r} != probe {primary.id} min_version={primary.min_version!r}"
        )
        assert list(primary.supported_extensions) == exts, (
            f"UI {ui_id} supportedInputExtensions={exts!r} != probe {primary.id} supported_extensions={list(primary.supported_extensions)!r}"
        )

        # Every Python-kind backend's import_name must be allowlisted in upstream_runner.rs
        if any(s.kind == "python" for s in matching_probe_specs):
            assert import_probe in rust_allowed, (
                f"Python toolkit {ui_id} import_probe={import_probe!r} missing from ALLOWED_UPSTREAM_MODULES"
            )


def test_provenance_metadata_contract_in_probe_and_runner(monkeypatch: pytest.MonkeyPatch) -> None:
    # 1. Backend probe emits canonical `engine: "upstream" | "builtin_rust"` + metadata
    result = probe.probe_all()
    assert result["ok"] is True
    assert result["toolkit_count"] == 46
    for pkg in result["packages"]:
        assert pkg["engine"] in {"upstream", "builtin_rust"}
        expected_engine = "upstream" if pkg["installed"] else "builtin_rust"
        assert pkg["engine"] == expected_engine
        assert pkg["effective_mode"] == ("upstream" if pkg["installed"] else "preview")
        assert isinstance(pkg["min_version"], str) and VERSION_RE.match(pkg["min_version"])
        assert isinstance(pkg["supported_extensions"], list) and len(pkg["supported_extensions"]) >= 3

    # 2. Upstream runner emits `engine: "upstream"` on real package execution
    fake_mod = types.ModuleType("colossus")
    fake_mod.__version__ = "1.3.6"
    fake_mod.ping = lambda scale=1.0: {"scale": scale}  # type: ignore[attr-defined]
    monkeypatch.setattr(
        upstream_inspect.importlib.util,
        "find_spec",
        lambda name: object() if name == "colossus" else None,
    )
    monkeypatch.setattr(upstream_inspect.importlib, "import_module", lambda name: fake_mod)

    out = upstream_inspect.run_upstream("colossus", "ping", '{"scale": 2.5}')
    assert out["ok"] is True
    assert out["engine"] == "upstream"
    assert out["toolkit_id"] == "colossus"
    assert out["root_package"] == "colossus"
    assert out["result"] == {"scale": 2.5}


def test_upstream_runner_input_file_extension_validation_invariants() -> None:
    exts = set(_parse_rust_str_slice(UPSTREAM_RUNNER_RS, "SUPPORTED_UPSTREAM_FILE_EXTENSIONS"))
    for required in ("fits", "hdf5", "h5", "athdf", "dat", "csv"):
        assert required in exts, f"Missing required scientific extension {required!r} in upstream_runner.rs"

    browse_exts = set(_parse_rust_str_slice(UPSTREAM_RUNNER_RS, "BROWSE_FILE_EXTENSIONS"))
    for required in ("fits", "hdf5", "h5", "athdf", "dat", "csv"):
        assert required in browse_exts, f"Missing required browse extension {required!r} in upstream_runner.rs"

    runner_src = UPSTREAM_RUNNER_RS.read_text(encoding="utf-8")
    assert "is_supported_upstream_dataset_file(&canon)" in runner_src
    assert '".fits.gz"' in runner_src
    assert "is_flash_dataset_name" in runner_src
    assert "is_enzo_entrypoint_name" in runner_src

    # Verify all 4 specialized upstream APIs are wired in lib.rs
    lib_src = SERVER_LIB_RS.read_text(encoding="utf-8")
    for route in (
        "/api/upstream/run",
        "/api/upstream/inspect",
        "/api/upstream/browse",
        "/api/upstream-spec/status",
        "/api/upstream-sed/status",
        "/api/upstream-dynamics/status",
        "/api/upstream-rt/status",
        "/api/backends/status",
        "/api/backends/mode",
    ):
        assert f'"{route}"' in lib_src, f"Expected route {route} wired in lib.rs"


# --- 89C: real-execution matrix (docs/TOOLKIT_UPSTREAM_MATRIX.md) -----------------------------

MATRIX_MD = REPO_ROOT / "docs" / "TOOLKIT_UPSTREAM_MATRIX.md"
CORE_SRC = REPO_ROOT / "crates" / "cgs-core" / "src"


def _matrix_rows() -> dict[str, list[str]]:
    rows = {}
    for line in MATRIX_MD.read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) == 5 and cells[0] not in ("Toolkit", "---"):
            rows[cells[0]] = cells
    return rows


def test_matrix_has_one_row_per_core_toolkit() -> None:
    import toolkit_upstream_matrix as tm

    stems = sorted(p.name[: -len("_toolkit.rs")] for p in CORE_SRC.glob("*_toolkit.rs"))
    assert stems == sorted(tm.TOOLKITS), "toolkit_upstream_matrix.TOOLKITS must list every cgs-core toolkit"
    assert len(stems) == 46
    rows = _matrix_rows()
    assert sorted(rows) == sorted(tm.TOOLKITS.values())
    ui_ids = set(re.findall(r"'([a-z0-9-]+)'", UI_TOOLKIT_IDS_TS.read_text(encoding="utf-8").split("] as const")[0]))
    assert set(rows) <= ui_ids, f"matrix ids missing from toolkitIds.ts: {set(rows) - ui_ids}"


def test_matrix_upstream_claims_have_versions_and_endpoint_markers() -> None:
    rows = _matrix_rows()
    for tid, (_, installed, endpoint, _route, modes) in rows.items():
        for mode in modes.split("<br>"):
            if mode.startswith("upstream"):
                assert re.fullmatch(r"upstream \(v?\d[\w.+-]*\)", mode), f"{tid}: upstream without version: {mode}"
                assert installed != "not installed", f"{tid}: upstream run but package not installed"
        if endpoint != "native Rust":
            assert tid in (
                "agama",
                "arepo-sublink",
                "bagpipes",
                "camb-class",
                "cigale",
                "pyneb",
                "rbcodes",
                "ppxf",
                "prospector",
                "lenstronomy",
                "radex",
                "pyigm",
                "halotools",
                "phoebe",
                "colossus",
                "galfit",
                "gizmo-fire",
                "grizli",
                "rebound",
                "rockstar",
                "swift",
                "dsps",
                "eazy-sextractor",
                "emcee-dynesty",
                "galapy",
                "galax",
                "galpy-gala",
                "halox",
                "linetools",
                "msaexp",
                "pianistpy",
                "pynbody-tangos",
                "ramses",
                "trident-yt",
                "voigtfit",
            ), (
                f"{tid}: unexpected non-native-Rust endpoint claim in TOOLKIT_UPSTREAM_MATRIX.md"
            )
    import toolkit_upstream_matrix as tm

    assert "halotools" in tm.ENDPOINT_UPSTREAM
    assert "halotools" in tm.ROUTES
    assert rows["halotools"][2] != "native Rust"
    assert rows["halotools"][3] != "none"
    # The two endpoint upstream paths exist in code, and the rbcodes bridge uses the rbcodes 3.x API.
    assert '"external_pyneb"' in (REPO_ROOT / "crates/cgs-server/src/pyneb_toolkit_api.rs").read_text(encoding="utf-8")
    rb_src = (CORE_SRC / "rbcodes_toolkit.rs").read_text(encoding="utf-8")
    assert 'Legendre=int(cfg["poly_order"])' in rb_src and "redirect_stdout(sys.stderr)" in rb_src
    # rbcodes takes f from its own line list; its log N is used only when that f equals the request's.
    assert "rbcodes_log_n_usable(py_out.fval, req.f_osc, py_out.log_n_aodm)" in rb_src
    # rbcodes measures around the closest line in its own list; a different line must not be reported as upstream
    # (behaviour pinned by the Rust test rbcodes_bridge_gates_line_match_and_log_n).
    assert '"trans_wave": opt_finite(getattr(spec, "trans_wave", None))' in rb_src
    assert "rbcodes_line_matches(o.trans_wave, req.rest_wavelength_a, &velocity_kms)" in rb_src
    assert "fn rbcodes_bridge_gates_line_match_and_log_n" in rb_src


def test_backends_upstream_exec_list_matches_matrix() -> None:
    """Every backend that the UI may label as upstream must have an execution path in the matrix or live worker."""
    src = BACKENDS_API_RS.read_text(encoding="utf-8")
    block = src.split("pub const UPSTREAM_EXEC_BACKENDS: &[&str] = &[", 1)[1].split("];", 1)[0]
    exec_ids = set(re.findall(r'"([a-z0-9-]+)"', block))
    rows = _matrix_rows()
    upstream_tids = {
        tid for tid, (_, _, endpoint, _, modes) in rows.items() if endpoint != "native Rust" or "upstream" in modes
    }
    # Live dedicated upstream workers implemented in crates/cgs-server + scripts/upstream_*_worker.py
    live_worker_tids = {
        "rebound",
        "grizli",
        "halotools",
        "pyigm",
        "camb-class",
        "cigale",
        "galfit",
        "eazy-sextractor",
        "swift",
        "enzo-grackle",
        "gizmo-fire",
        "arepo-sublink",
        "ramses",
        "rockstar",
        "pynbody-tangos",
    }
    assert (REPO_ROOT / "scripts/upstream_rebound_worker.py").is_file()
    assert (REPO_ROOT / "scripts/upstream_grizli_worker.py").is_file()
    assert (REPO_ROOT / "scripts/upstream_rockstar_worker.py").is_file()
    wave3d_src = (REPO_ROOT / "scripts/upstream_wave3d_worker.py").read_text(encoding="utf-8")
    assert '"pynbody"' in wave3d_src, "pynbody missing from upstream_wave3d_worker.py"
    cosmo_src = (REPO_ROOT / "scripts/upstream_cosmo_igm_worker.py").read_text(encoding="utf-8")
    for tid in ("colossus", "halotools", "pyigm", "camb-class", "cigale"):
        assert f'"{tid}"' in cosmo_src, f"{tid} missing from upstream_cosmo_igm_worker.py"
    mcmc_src = (REPO_ROOT / "scripts/upstream_mcmc_sim_worker.py").read_text(encoding="utf-8")
    for tid in ("galfit", "eazy-sextractor", "swift", "enzo-grackle", "gizmo-fire", "arepo-sublink", "ramses"):
        assert f'"{tid}"' in mcmc_src, f"{tid} missing from upstream_mcmc_sim_worker.py"

    backend_to_tid = {"yt": "trident-yt", "trident": "trident-yt", "gala": "galpy-gala", "galpy": "galpy-gala", "emcee": "emcee-dynesty",
                      "dynesty": "emcee-dynesty", "sep": "eazy-sextractor", "halomod": "halotools"}
    core_deps = {"astropy", "scipy"}  # used by every workbench worker for I/O and fitting
    unverified = {"cloudy", "agama", "powderday", "radmc3d", "smart"}  # code path exists; not installable on the CI/sc112 hosts
    assert "def _run_upstream_smart(" in (REPO_ROOT / "scripts/upstream_rt_worker.py").read_text(encoding="utf-8")
    allowed_tids = upstream_tids | live_worker_tids
    for bid in sorted(exec_ids - core_deps - unverified):
        assert backend_to_tid.get(bid, bid) in allowed_tids, f"{bid} is labelled upstream without an observed run or live worker"
    for tid in upstream_tids | live_worker_tids:
        assert tid in set(backend_to_tid.get(b, b) for b in exec_ids), f"{tid} runs upstream but is not in UPSTREAM_EXEC_BACKENDS"


def test_cgm_uv_lock_pyigm_version_matches_backend_catalog_min_version() -> None:
    """toolkits/envs/cgm/uv.lock pinned pyigm version must match BACKEND_CATALOG min_version."""
    lock_text = (REPO_ROOT / "toolkits/envs/cgm/uv.lock").read_text(encoding="utf-8")
    m = re.search(r'name\s*=\s*"pyigm"\s*\nversion\s*=\s*"([^"]+)"', lock_text)
    assert m is not None, "pyigm package entry missing from toolkits/envs/cgm/uv.lock"
    locked_ver = m.group(1)

    spec = next(s for s in probe.BACKEND_CATALOG if s.id == "pyigm")
    assert spec.min_version == locked_ver, (
        f"cgs_backends_probe pyigm min_version ({spec.min_version}) mismatches "
        f"toolkits/envs/cgm/uv.lock ({locked_ver})"
    )
    reg_text = (REPO_ROOT / "ui/src/lib/toolkitRegistry.ts").read_text(encoding="utf-8")
    pyigm_block = reg_text.split("id: 'pyigm'", 1)[1].split("id: 'pianistpy'", 1)[0]
    assert f"minUpstreamVersion: '{locked_ver}'" in pyigm_block, (
        f"toolkitRegistry.ts pyigm minUpstreamVersion must match uv.lock ({locked_ver})"
    )


def test_swift_matrix_route_and_exported_script_syntax() -> None:
    """Verify swift is wired in toolkit_upstream_matrix.ROUTES and run_swiftsimio.py template parses cleanly."""
    import ast
    import toolkit_upstream_matrix as tm

    assert "swift" in tm.ROUTES
    assert tm.ROUTES["swift"][0][0] == "upstream_mcmc_sim_worker.py"
    swift_src = (CORE_SRC / "swift_toolkit.rs").read_text(encoding="utf-8")
    tpl = swift_src.split('r#"#!/usr/bin/env python3', 1)[1].split('"#,\n', 1)[0]
    rendered = ("#!/usr/bin/env python3" + tpl).format(
        preset_label="FLAMINGO L1_m8",
        preset_tag="flamingo_l1_m8",
        agn_tag="thermal",
        snap_id="flamingo_L1_m8_0077",
        cat_id="soap_L1_m8_0077",
        log_m500c=14.5,
        box_cmpc=1000.0,
        log_mgas=8.13,
        z=0.0,
    )
    ast.parse(rendered)


def test_w154_real_upstream_toolkit_endpoint_wiring_and_workers() -> None:
    """Verify Wave 154 real uv-managed upstream endpoint wiring across Rust handlers, matrix, and Python workers."""
    import ast
    import toolkit_upstream_matrix as tm

    w154_toolkits = {
        "dsps",
        "eazy-sextractor",
        "emcee-dynesty",
        "galpy-gala",
        "halox",
        "linetools",
        "voigtfit",
    }
    rows = _matrix_rows()
    for tid in sorted(w154_toolkits):
        assert tid in tm.ENDPOINT_UPSTREAM, f"{tid} missing from toolkit_upstream_matrix.ENDPOINT_UPSTREAM"
        assert rows[tid][2] != "native Rust", f"{tid} endpoint must reflect upstream support in TOOLKIT_UPSTREAM_MATRIX.md"

    # Dedicated new Python workers exist and parse cleanly
    for worker_name in (
        "upstream_dsps_worker.py",
        "upstream_eazy_sextractor_worker.py",
        "upstream_emcee_dynesty_worker.py",
    ):
        worker_path = SCRIPTS_DIR / worker_name
        assert worker_path.is_file(), f"Missing worker script {worker_name}"
        ast.parse(worker_path.read_text(encoding="utf-8"))

    # Rust server handlers wire prefer_upstream_from_request + run_managed_python_worker_value / VoigtFit upstream bridge
    server_src = REPO_ROOT / "crates" / "cgs-server" / "src"
    expected_wiring = {
        "dsps_toolkit_api.rs": "upstream_dsps_worker.py",
        "emcee_dynesty_api.rs": "upstream_emcee_dynesty_worker.py",
        "galpy_toolkit_api.rs": "upstream_dynamics_worker.py",
        "halox_toolkit_api.rs": "upstream_dynamics_worker.py",
        "linetools_toolkit_api.rs": "upstream_spec_worker.py",
        "voigtfit_toolkit_api.rs": "run_upstream_voigtfit_comparison_with_python",
        "lib.rs": "upstream_eazy_sextractor_worker.py",
    }
    for filename, marker in expected_wiring.items():
        text = (server_src / filename).read_text(encoding="utf-8")
        assert (
            "prefer_upstream_from_request" in text or "choose_engine_for" in text
        ), f"{filename} missing prefer_upstream_from_request/choose_engine_for"
        assert marker in text, f"{filename} missing upstream marker {marker!r}"

    # Honest fallback when upstream packages are absent
    import upstream_dsps_worker
    import upstream_eazy_sextractor_worker
    import upstream_emcee_dynesty_worker

    assert upstream_emcee_dynesty_worker.run_upstream_sampler({"data": [], "parameters": []})["ok"] is False
    assert callable(upstream_dsps_worker.run_upstream_dsps)
    assert callable(upstream_eazy_sextractor_worker.run_upstream_sep)


def test_w155_pynbody_and_trident_upstream_endpoint_wiring() -> None:
    """Verify Wave 155 real uv-managed upstream wiring for pynbody-tangos and trident-yt."""
    import ast
    import toolkit_upstream_matrix as tm

    w155_toolkits = ("pynbody-tangos", "trident-yt")
    rows = _matrix_rows()
    for tid in w155_toolkits:
        assert tid in tm.ENDPOINT_UPSTREAM, f"{tid} missing from toolkit_upstream_matrix.ENDPOINT_UPSTREAM"
        assert rows[tid][2] != "native Rust", f"{tid} endpoint must reflect upstream support in TOOLKIT_UPSTREAM_MATRIX.md"

    # Server routes expose dedicated /upstream endpoints
    lib_src = SERVER_LIB_RS.read_text(encoding="utf-8")
    for tid in w155_toolkits:
        assert f'"/api/toolkits/{tid}/upstream"' in lib_src, f"Missing /api/toolkits/{tid}/upstream route in lib.rs"

    # Rust handlers use shared hardened helpers from PR #2109
    server_src = REPO_ROOT / "crates" / "cgs-server" / "src"
    for filename, toolkit_flag in (
        ("pynbody_toolkit_api.rs", '"pynbody"'),
        ("trident_yt_api.rs", '"trident-yt"'),
    ):
        text = (server_src / filename).read_text(encoding="utf-8")
        assert "prefer_upstream_from_request" in text, f"{filename} missing prefer_upstream_from_request"
        assert "run_managed_python_worker_value" in text, f"{filename} missing run_managed_python_worker_value"
        assert '"upstream_wave3d_worker.py"' in text, f"{filename} missing upstream_wave3d_worker.py"
        assert toolkit_flag in text, f"{filename} missing toolkit flag {toolkit_flag}"
        assert "Analytical Preview" in text, f"{filename} missing explicit Analytical Preview provenance"

    # CLI parity for --upstream and payload keys
    cli_src = (REPO_ROOT / "crates" / "cgs-cli" / "src" / "main.rs").read_text(encoding="utf-8")
    up_block = cli_src.split("const UPSTREAM_TOOLKIT_SLUGS: &[&str] = &[", 1)[1].split("];", 1)[0]
    for tid in w155_toolkits:
        assert f'"{tid}"' in up_block, f"{tid} missing from CLI UPSTREAM_TOOLKIT_SLUGS"

    # Worker script parses cleanly and reports pynbody_version + yt_version + trident_version
    worker_path = SCRIPTS_DIR / "upstream_wave3d_worker.py"
    worker_src = worker_path.read_text(encoding="utf-8")
    ast.parse(worker_src)
    assert '"pynbody_version"' in worker_src
    assert '"yt_version"' in worker_src
    assert '"trident_version"' in worker_src


def test_w155_bagpipes_prospector_upstream_wiring_and_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify Wave 155 real uv-managed upstream wiring & honest provenance for bagpipes and prospector."""
    import ast
    import builtins
    import toolkit_upstream_matrix as tm

    rows = _matrix_rows()
    for tid in ("bagpipes", "prospector"):
        assert tid in tm.ENDPOINT_UPSTREAM, f"{tid} missing from toolkit_upstream_matrix.ENDPOINT_UPSTREAM"
        assert rows[tid][2] != "native Rust", f"{tid} endpoint must reflect upstream support in TOOLKIT_UPSTREAM_MATRIX.md"

    # Server routes, UPSTREAM_EXEC_BACKENDS, and CLI UPSTREAM_TOOLKIT_SLUGS parity
    lib_src = SERVER_LIB_RS.read_text(encoding="utf-8")
    assert '"/api/toolkits/bagpipes/upstream"' in lib_src
    assert '"/api/toolkits/prospector/upstream"' in lib_src
    assert "upstream_bagpipes_prospector_worker.py" in lib_src

    exec_backends = set(_parse_rust_str_slice(BACKENDS_API_RS, "UPSTREAM_EXEC_BACKENDS"))
    assert "bagpipes" in exec_backends
    assert "prospector" in exec_backends

    cli_src = (REPO_ROOT / "crates" / "cgs-cli" / "src" / "main.rs").read_text(encoding="utf-8")
    cli_up_block = cli_src.split("const UPSTREAM_TOOLKIT_SLUGS: &[&str] = &[", 1)[1].split("];", 1)[0]
    cli_up_slugs = set(re.findall(r'"([a-z0-9-]+)"', cli_up_block))
    assert "bagpipes" in cli_up_slugs
    assert "prospector" in cli_up_slugs

    worker_path = SCRIPTS_DIR / "upstream_bagpipes_prospector_worker.py"
    assert worker_path.is_file()
    ast.parse(worker_path.read_text(encoding="utf-8"))

    import upstream_bagpipes_prospector_worker as bp_worker

    # 1. Honest analytical_preview fallback when bagpipes / prospect are absent
    real_import = builtins.__import__

    def _block_sed_imports(name: str, *args: object, **kwargs: object) -> object:
        if name == "bagpipes" or name == "prospect" or name.startswith("prospect."):
            raise ImportError(f"simulated missing package {name}")
        return real_import(name, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(builtins, "__import__", _block_sed_imports)
    bp_missing = bp_worker.run_upstream_bagpipes({"redshift": 1.0})
    assert bp_missing["ok"] is False
    assert bp_missing["toolkit"] == "bagpipes"
    assert bp_missing["engine_mode"] == "analytical_preview"

    pr_missing = bp_worker.run_upstream_prospector({"redshift": 0.7})
    assert pr_missing["ok"] is False
    assert pr_missing["toolkit"] == "prospector"
    assert pr_missing["engine_mode"] == "analytical_preview"

    # 2. Upstream execution provenance contract with mocked bagpipes 1.4.1
    monkeypatch.setattr(builtins, "__import__", real_import)
    import numpy as np

    fake_pipes = types.ModuleType("bagpipes")
    fake_pipes.__version__ = "1.4.1"

    class _FakeSfh:
        stellar_mass = 10.62
        formed_mass = 10.80
        sfr = 12.4
        mass_weighted_age = 2.85

    class _FakeModelGalaxy:
        def __init__(self, components: dict, filt_list: list, spec_wavs: object, phot_units: str = "mujy") -> None:
            self.sfh = _FakeSfh()
            self.photometry = np.full(len(filt_list), 15.2, dtype=float)
            wavs = np.asarray(spec_wavs, dtype=float)
            self.spectrum = np.column_stack([wavs, np.full_like(wavs, 1e-18)])

    fake_pipes.model_galaxy = _FakeModelGalaxy  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "bagpipes", fake_pipes)
    monkeypatch.setattr(bp_worker, "_dist_version", lambda dist, mod: "1.4.1")

    bp_ok = bp_worker.run_upstream_bagpipes({"redshift": 1.0, "sfh_kind": "dblplaw", "dust_law": "Salim"})
    assert bp_ok["ok"] is True
    assert bp_ok["engine_mode"] == "upstream"
    assert bp_ok["engine_used"] == "upstream_bagpipes (1.4.1)"
    assert bp_ok["version"] == "1.4.1"
    assert bp_ok["summary"]["log10_mstar_msun"] == pytest.approx(10.62, rel=1e-4)
    assert len(bp_ok["photometry"]) == len(bp_worker._STANDARD_FILTERS)
    assert len(bp_ok["spectrum"]) > 10
    assert "bagpipes 1.4.1" in bp_ok["provenance_note"]

    # 3. Upstream execution provenance contract with mocked astro-prospector 1.4.1
    fake_prospect = types.ModuleType("prospect")
    fake_prospect.__version__ = "1.4.1"
    fake_models = types.ModuleType("prospect.models")
    fake_templates = types.ModuleType("prospect.models.templates")
    fake_transforms = types.ModuleType("prospect.models.transforms")

    class _FakeSpecModel:
        def __init__(self, params: dict) -> None:
            self.params = {
                k: (v["init"] if isinstance(v, dict) and "init" in v else v)
                for k, v in params.items()
            }
            self.free_params = ["zred", "logmass", "logzsol", "dust2"]
            self.theta = np.array([0.7, 10.5, -0.2, 0.4], dtype=float)

        def prior_product(self, theta: object) -> float:
            return -2.35

    fake_models.SpecModel = _FakeSpecModel  # type: ignore[attr-defined]
    fake_models.transforms = fake_transforms  # type: ignore[attr-defined]
    fake_templates.TemplateLibrary = {  # type: ignore[attr-defined]
        "continuity_sfh": {
            "zred": {"init": 0.5},
            "logmass": {"init": 10.0},
            "logzsol": {"init": 0.0},
            "dust2": {"init": 0.2},
            "logsfr_ratios": {"init": np.zeros(5), "N": 5},
            "agebins": np.array([[0.0, 7.5], [7.5, 8.0], [8.0, 8.5], [8.5, 9.0], [9.0, 9.5], [9.5, 9.8]]),
        },
        "nebular": {"gas_logu": {"init": -2.0}, "gas_logz": {"init": 0.0}},
    }
    fake_transforms.logsfr_ratios_to_masses = lambda logmass, logsfr_ratios, agebins: np.full(6, 1e9)  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "prospect", fake_prospect)
    monkeypatch.setitem(sys.modules, "prospect.models", fake_models)
    monkeypatch.setitem(sys.modules, "prospect.models.templates", fake_templates)
    monkeypatch.setitem(sys.modules, "prospect.models.transforms", fake_transforms)

    pr_ok = bp_worker.run_upstream_prospector({"redshift": 0.7, "sfh_model": "continuity_nonparametric"})
    assert pr_ok["ok"] is True
    assert pr_ok["engine_mode"] == "upstream"
    assert pr_ok["engine_used"] == "upstream_prospector (1.4.1)"
    assert pr_ok["version"] == "1.4.1"
    assert pr_ok["free_params"] == ["zred", "logmass", "logzsol", "dust2"]
    assert len(pr_ok["bin_masses_msun"]) == 6
    assert "astro-prospector 1.4.1" in pr_ok["provenance_note"]


def test_w155_msaexp_pianistpy_upstream_endpoint_wiring_and_workers() -> None:
    """Verify Wave 155 real uv-managed upstream endpoint wiring for msaexp and pianistpy."""
    import ast
    import toolkit_upstream_matrix as tm

    rows = _matrix_rows()
    for tid in ("msaexp", "pianistpy"):
        assert tid in tm.ENDPOINT_UPSTREAM, f"{tid} missing from toolkit_upstream_matrix.ENDPOINT_UPSTREAM"
        assert rows[tid][2] != "native Rust", f"{tid} endpoint must reflect upstream support in TOOLKIT_UPSTREAM_MATRIX.md"

    exec_ids = set(_parse_rust_str_slice(BACKENDS_API_RS, "UPSTREAM_EXEC_BACKENDS"))
    assert "msaexp" in exec_ids
    assert "pianistpy" in exec_ids

    worker_path = SCRIPTS_DIR / "upstream_pianistpy_worker.py"
    assert worker_path.is_file(), "Missing worker script upstream_pianistpy_worker.py"
    ast.parse(worker_path.read_text(encoding="utf-8"))

    server_src = REPO_ROOT / "crates" / "cgs-server" / "src"
    for filename, marker in (
        ("msaexp_toolkit_api.rs", "upstream_sed_worker.py"),
        ("pianistpy_toolkit_api.rs", "upstream_pianistpy_worker.py"),
    ):
        text = (server_src / filename).read_text(encoding="utf-8")
        assert "prefer_upstream_from_request" in text, f"{filename} missing prefer_upstream_from_request"
        assert "run_managed_python_worker_value" in text, f"{filename} missing run_managed_python_worker_value"
        assert marker in text, f"{filename} missing upstream marker {marker!r}"

    import upstream_pianistpy_worker

    assert callable(upstream_pianistpy_worker.run_upstream_pianistpy)
    assert upstream_pianistpy_worker.run_upstream_pianistpy({"mass_msun": -1.0})["ok"] is False


def test_w155_galapy_galax_real_upstream_wiring_and_worker() -> None:
    """Verify Wave 155 real uv-managed upstream endpoint wiring for galapy and galax."""
    import ast
    import toolkit_upstream_matrix as tm

    rows = _matrix_rows()
    for tid in ("galapy", "galax"):
        assert tid in tm.ENDPOINT_UPSTREAM, f"{tid} missing from toolkit_upstream_matrix.ENDPOINT_UPSTREAM"
        assert rows[tid][2] != "native Rust", f"{tid} endpoint must reflect upstream support in TOOLKIT_UPSTREAM_MATRIX.md"

    exec_ids = set(_parse_rust_str_slice(BACKENDS_API_RS, "UPSTREAM_EXEC_BACKENDS"))
    assert "galapy" in exec_ids
    assert "galax" in exec_ids

    worker_path = SCRIPTS_DIR / "upstream_galapy_worker.py"
    assert worker_path.is_file(), "Missing worker script upstream_galapy_worker.py"
    ast.parse(worker_path.read_text(encoding="utf-8"))

    server_src = REPO_ROOT / "crates" / "cgs-server" / "src"
    galapy_rs = (server_src / "galapy_toolkit_api.rs").read_text(encoding="utf-8")
    assert "prefer_upstream_from_request" in galapy_rs or "choose_engine_for" in galapy_rs
    assert "run_managed_python_worker_value" in galapy_rs
    assert "upstream_galapy_worker.py" in galapy_rs

    galax_rs = (server_src / "galax_toolkit_api.rs").read_text(encoding="utf-8")
    assert "prefer_upstream_from_request" in galax_rs
    assert "run_managed_python_worker_value" in galax_rs
    assert "upstream_dynamics_worker.py" in galax_rs

    import upstream_galapy_worker

    assert callable(upstream_galapy_worker.run_upstream_galapy)


def test_w157_cigale_galfit_swift_real_upstream_wiring() -> None:
    """Verify Wave 157 Tier-1 real uv-managed upstream wiring for cigale, galfit (statmorph), and swift (swiftsimio)."""
    import ast
    import toolkit_upstream_matrix as tm

    w157_toolkits = ("cigale", "galfit", "swift")
    rows = _matrix_rows()
    for tid in w157_toolkits:
        assert tid in tm.ENDPOINT_UPSTREAM, f"{tid} missing from toolkit_upstream_matrix.ENDPOINT_UPSTREAM"
        assert rows[tid][2] != "native Rust", f"{tid} endpoint must reflect upstream support in TOOLKIT_UPSTREAM_MATRIX.md"

    # Server routes expose dedicated /upstream endpoints
    lib_src = SERVER_LIB_RS.read_text(encoding="utf-8")
    for tid in w157_toolkits:
        assert f'"/api/toolkits/{tid}/upstream"' in lib_src, f"Missing /api/toolkits/{tid}/upstream route in lib.rs"

    # UPSTREAM_EXEC_BACKENDS and CLI UPSTREAM_TOOLKIT_SLUGS parity
    exec_ids = set(_parse_rust_str_slice(BACKENDS_API_RS, "UPSTREAM_EXEC_BACKENDS"))
    for tid in w157_toolkits:
        assert tid in exec_ids, f"{tid} missing from UPSTREAM_EXEC_BACKENDS"

    cli_src = (REPO_ROOT / "crates" / "cgs-cli" / "src" / "main.rs").read_text(encoding="utf-8")
    cli_up_block = cli_src.split("const UPSTREAM_TOOLKIT_SLUGS: &[&str] = &[", 1)[1].split("];", 1)[0]
    for tid in w157_toolkits:
        assert f'"{tid}"' in cli_up_block, f"{tid} missing from CLI UPSTREAM_TOOLKIT_SLUGS"

    # Rust handlers wire prefer_upstream_from_request + run_managed_python_worker_value + honest provenance
    server_src = REPO_ROOT / "crates" / "cgs-server" / "src"
    assert "upstream_pcigale" in lib_src
    assert "Analytical Preview (cgs-core::cigale_toolkit)" in lib_src

    galfit_rs = (server_src / "galfit_toolkit_api.rs").read_text(encoding="utf-8")
    assert "prefer_upstream_from_request" in galfit_rs
    assert "run_managed_python_worker_value" in galfit_rs
    assert "upstream_statmorph" in galfit_rs
    assert "compiled_galfit_binary_used" in galfit_rs
    assert "Analytical Preview (cgs-core::galfit_toolkit)" in galfit_rs

    swift_rs = (server_src / "swift_toolkit_api.rs").read_text(encoding="utf-8")
    assert "prefer_upstream_from_request" in swift_rs
    assert "run_managed_python_worker_value" in swift_rs
    assert "upstream_swiftsimio" in swift_rs
    assert "compiled_swift_binary_used" in swift_rs
    assert "Analytical Preview (cgs-core::swift_toolkit)" in swift_rs

    # Worker scripts parse cleanly and carry honest statmorph/swiftsimio/pcigale markers
    for worker_name in ("upstream_cosmo_igm_worker.py", "upstream_mcmc_sim_worker.py"):
        worker_path = SCRIPTS_DIR / worker_name
        assert worker_path.is_file(), f"Missing worker script {worker_name}"
        ast.parse(worker_path.read_text(encoding="utf-8"))
    mcmc_src = (SCRIPTS_DIR / "upstream_mcmc_sim_worker.py").read_text(encoding="utf-8")
    assert '"compiled_galfit_binary_used": False' in mcmc_src
    assert '"engine": "statmorph"' in mcmc_src
    assert '"engine": "swiftsimio"' in mcmc_src


def test_w157_simreaders_and_agama_upstream_wiring_and_workers(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Verify Wave 157 real uv-managed upstream wiring for arepo-sublink, gizmo-fire, ramses, and conditional agama."""
    import ast
    import toolkit_upstream_matrix as tm

    w157_toolkits = ("arepo-sublink", "gizmo-fire", "ramses", "agama")
    rows = _matrix_rows()
    for tid in w157_toolkits:
        assert tid in tm.ENDPOINT_UPSTREAM, f"{tid} missing from toolkit_upstream_matrix.ENDPOINT_UPSTREAM"
        assert tid in tm.ROUTES, f"{tid} missing from toolkit_upstream_matrix.ROUTES"
        assert rows[tid][2] != "native Rust", f"{tid} endpoint must reflect upstream support in TOOLKIT_UPSTREAM_MATRIX.md"

    exec_ids = set(_parse_rust_str_slice(BACKENDS_API_RS, "UPSTREAM_EXEC_BACKENDS"))
    for tid in w157_toolkits:
        assert tid in exec_ids, f"{tid} missing from UPSTREAM_EXEC_BACKENDS"

    # Rust server handler wiring checks
    server_src = REPO_ROOT / "crates" / "cgs-server" / "src"
    for filename, marker in (
        ("arepo_sublink_toolkit_api.rs", "upstream_mcmc_sim_worker.py"),
        ("gizmo_fire_toolkit_api.rs", "upstream_mcmc_sim_worker.py"),
        ("ramses_toolkit_api.rs", "upstream_mcmc_sim_worker.py"),
        ("agama_toolkit_api.rs", "upstream_dynamics_worker.py"),
    ):
        text = (server_src / filename).read_text(encoding="utf-8")
        assert marker in text, f"{filename} missing upstream marker {marker!r}"
        if filename != "gizmo_fire_toolkit_api.rs":
            assert "prefer_upstream_from_request" in text, f"{filename} missing prefer_upstream_from_request"
            assert "run_managed_python_worker_value" in text, f"{filename} missing run_managed_python_worker_value"
        else:
            assert "engine_mode" in text, "gizmo_fire_toolkit_api.rs must support engine_mode"
        if filename == "agama_toolkit_api.rs":
            assert '"potential_components"' in text, "agama_toolkit_api.rs must send potential_components to dynamics worker"

    # CLI allowed payload keys parity
    cli_src = (REPO_ROOT / "crates" / "cgs-cli" / "src" / "main.rs").read_text(encoding="utf-8")
    for tid in w157_toolkits:
        block = cli_src.split(f'"{tid}" => Some(&[', 1)[1].split("]),", 1)[0]
        assert '"prefer_upstream"' in block, f"CLI {tid} missing prefer_upstream key"
        assert '"engine_mode"' in block, f"CLI {tid} missing engine_mode key"
        if tid != "agama":
            assert '"upload_ref"' in block, f"CLI {tid} missing upload_ref key"

    # Worker script parses cleanly and handles honest analytical_preview fallback without files
    worker_path = SCRIPTS_DIR / "upstream_mcmc_sim_worker.py"
    ast.parse(worker_path.read_text(encoding="utf-8"))

    import upstream_mcmc_sim_worker as sim_worker

    for tid, fn in (
        ("arepo-sublink", sim_worker.run_arepo_sublink),
        ("gizmo-fire", sim_worker.run_gizmo_fire),
        ("ramses", sim_worker.run_ramses),
    ):
        no_file = fn(None, None, {})
        assert no_file["engine_mode"] == "analytical_preview", f"{tid} must stay analytical_preview without dataset"
        assert no_file["env_group"] == "cgm"

    # Mocked real upstream execution contract for ramses (osyris)
    info_file = tmp_path / "output_00001" / "info_00001.txt"
    info_file.parent.mkdir(parents=True, exist_ok=True)
    info_file.write_text("ncpu = 1\nlevelmin = 6\nlevelmax = 12\n", encoding="utf-8")

    fake_osyris = types.ModuleType("osyris")

    class _FakeOsyrisDs:
        meta = {"levelmin": 6, "levelmax": 12, "aexp": 0.5, "boxlen": 10.0}

        def __contains__(self, key: str) -> bool:
            return key == "hydro"

        def __getitem__(self, key: str) -> dict[str, list[float]]:
            return {"density": [1.0, 2.0, 3.0]}

    class _FakeRamsesDataset:
        def __init__(self, nout: int, path: str) -> None:
            self.nout = nout
            self.path = path

        def load(self) -> _FakeOsyrisDs:
            return _FakeOsyrisDs()

    fake_osyris.RamsesDataset = _FakeRamsesDataset  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "osyris", fake_osyris)
    monkeypatch.setattr(
        sim_worker,
        "probe_toolkit",
        lambda tk: {
            "toolkit": tk,
            "env_group": "cgm",
            "upstream_available": True,
            "packages": [{"name": "osyris", "installed": True, "version": "3.2.1"}],
        },
    )
    ramses_ok = sim_worker.run_ramses(info_file, info_file.name, {})
    assert ramses_ok["engine_mode"] == "upstream"
    assert ramses_ok["upstream_version"] == "3.2.1"
    assert ramses_ok["result"]["engine_package"] == "osyris"
    assert ramses_ok["result"]["levelmin"] == 6
    assert ramses_ok["result"]["levelmax"] == 12
    assert ramses_ok["result"]["redshift"] == pytest.approx(1.0, rel=1e-6)

    # Mocked real upstream execution contract for arepo-sublink snapshot (reads HDF5 Header + illustris_python.snapshot.loadSubset)
    h5py = pytest.importorskip("h5py")
    import numpy as np

    arepo_snap = tmp_path / "snap_099.0.hdf5"
    with h5py.File(arepo_snap, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.5
        hdr.attrs["BoxSize"] = 35000.0
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int64)
        p0 = f.create_group("PartType0")
        p0.create_dataset("Masses", data=np.array([0.01, 0.02, 0.03, 0.04], dtype=np.float64))

    fake_il = types.ModuleType("illustris_python")
    fake_il_snap = types.ModuleType("illustris_python.snapshot")
    fake_il_snap.loadSubset = lambda base, snap, ptype, fields=None: np.array([0.01, 0.02, 0.03, 0.04])  # type: ignore[attr-defined]
    fake_il.snapshot = fake_il_snap  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "illustris_python", fake_il)
    monkeypatch.setitem(sys.modules, "illustris_python.snapshot", fake_il_snap)
    monkeypatch.setattr(
        sim_worker,
        "probe_toolkit",
        lambda tk: {
            "toolkit": tk,
            "env_group": "cgm",
            "upstream_available": True,
            "packages": [{"name": "illustris_python", "installed": True, "version": "1.1.1"}],
        },
    )
    arepo_ok = sim_worker.run_arepo_sublink(arepo_snap, arepo_snap.name, {"snap_num": 99})
    assert arepo_ok["engine_mode"] == "upstream"
    assert arepo_ok["upstream_version"] == "1.1.1"
    assert arepo_ok["result"]["dataset_kind"] == "snapshot"
    assert arepo_ok["result"]["redshift"] == pytest.approx(0.5, rel=1e-6)
    assert arepo_ok["result"]["n_gas_cells"] == 4
    assert arepo_ok["result"]["total_gas_mass_msun"] > 0.0
