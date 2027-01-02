#!/usr/bin/env python3
"""Validate a self-hosted HaloSight local simulation directory (catalog + CGSPACK1 packs).

Pure-stdlib + NumPy CLI and library enabling astronomers with private
FIRE, IllustrisTNG, EAGLE, SIMBA, Enzo, RAMSES, Athena++, or custom
hydrodynamic simulations to validate their local ``catalog.json`` and
``CGSPACK1`` ``.cgs-pack`` offline volume packs before launching ``cgs-server``.

Checks performed:
1. ``catalog.json`` schema & structure (compatible with ``cgs-server`` ``HostedCatalog``):
   - Strict JSON parsing (rejects ``NaN`` / ``Infinity`` non-standard JSON tokens).
   - Required top-level ``galaxy``, ``ions``, and non-empty ``entries`` sections.
   - Unique, non-empty sightline IDs and valid optional ray geometry (``p0``, ``p1``).
2. Physical unit consistency & finite-bounds checks:
   - Cosmological redshift ``0 <= z <= 1100`` (finite).
   - Positive finite linear halo virial mass ``M200c_Msun`` and radius ``R200c_kpc``
     (detects accidental ``log10(M/Msun)`` values stored in linear mass fields).
   - Stellar mass ``Mstar_Msun`` finite, non-negative, linear, and ``<= M200c_Msun``.
   - Non-negative finite ``SFR_Msun_yr``, valid dimensionless Hubble parameter
     ``0.1 <= h <= 2.0``, finite 3D velocity/center/bounds vectors, and finite
     sightline impact parameters, azimuths, systemic velocities, and column densities.
3. ``CGSPACK1`` ``.cgs-pack`` binary archive integrity via
   ``scripts/build_offline_preview_pack.py``:
   - Symlink escape rejection relative to ``pack_dir`` (matching ``cgs-server``).
   - 40-byte ``CGSPACK1`` header, strictly sorted TOC, non-overlapping payload
     ranges, bounded decompression, IEEE 802.3 CRC32 verification on TOC and
     every entry payload, and finite-value verification for float entries.
4. Ready-to-run ``CGS_PACK_DIR=... cgs-server`` launch command emission.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import math
import os
import shlex
import sys
import zlib
from pathlib import Path
from typing import Any, Sequence

import numpy as np

_SCRIPTS_DIR = Path(__file__).resolve().parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

try:
    import build_offline_preview_pack as packlib
except ImportError:  # pragma: no cover
    from scripts import build_offline_preview_pack as packlib  # type: ignore[no-redef]


# ---------------------------------------------------------------------------
# Physical & format constants
# ---------------------------------------------------------------------------

PACKFILE_EXTENSION = ".cgs-pack"
# The pack builder and DREAMS bundles write volume.cgspack; cgs-server accepts both.
PACKFILE_EXTENSIONS = (PACKFILE_EXTENSION, ".cgspack")
MAX_PACK_FILENAME_BYTES = 255

MIN_REDSHIFT = 0.0
MAX_REDSHIFT = 1100.0  # Up to CMB recombination
MIN_LINEAR_MASS_MSUN = 100.0  # Rejects accidental log10(M/Msun) ~ 5..16
MAX_LINEAR_MASS_MSUN = 1.0e18  # Supercluster / cosmic web upper bound
MIN_HUBBLE_H = 0.1
MAX_HUBBLE_H = 2.0
SPEED_OF_LIGHT_KMS = 299_792.458
MIN_LOG_N = -50.0
MAX_LOG_N = 40.0


# ---------------------------------------------------------------------------
# Data models
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class ValidationIssue:
    severity: str  # "error" or "warning"
    code: str
    message: str
    location: str | None = None

    def to_dict(self) -> dict[str, object]:
        out: dict[str, object] = {
            "severity": self.severity,
            "code": self.code,
            "message": self.message,
        }
        if self.location is not None:
            out["location"] = self.location
        return out


@dataclasses.dataclass(frozen=True)
class CatalogValidationSummary:
    path: str
    valid: bool
    sim: str | None
    redshift: float | None
    r200c_kpc: float | None
    m200c_msun: float | None
    mstar_msun: float | None
    ion_count: int
    entry_count: int

    def to_dict(self) -> dict[str, object]:
        return {
            "path": self.path,
            "valid": self.valid,
            "sim": self.sim,
            "redshift": self.redshift,
            "R200c_kpc": self.r200c_kpc,
            "M200c_Msun": self.m200c_msun,
            "Mstar_Msun": self.mstar_msun,
            "ion_count": self.ion_count,
            "entry_count": self.entry_count,
        }


@dataclasses.dataclass(frozen=True)
class PackValidationSummary:
    filename: str
    path: str
    valid: bool
    entry_count: int
    total_bytes: int
    total_raw_bytes: int
    total_compressed_bytes: int
    toc_crc32: str | None
    mean_lookup_us: float | None
    p95_lookup_us: float | None
    keys: tuple[str, ...]
    error: str | None = None

    def to_dict(self) -> dict[str, object]:
        return {
            "filename": self.filename,
            "path": self.path,
            "valid": self.valid,
            "entry_count": self.entry_count,
            "total_bytes": self.total_bytes,
            "total_raw_bytes": self.total_raw_bytes,
            "total_compressed_bytes": self.total_compressed_bytes,
            "toc_crc32": self.toc_crc32,
            "mean_lookup_us": self.mean_lookup_us,
            "p95_lookup_us": self.p95_lookup_us,
            "keys": list(self.keys),
            "error": self.error,
        }


@dataclasses.dataclass(frozen=True)
class LocalSimPackValidationReport:
    sim_dir: str
    pack_dir: str
    catalog_path: str | None
    valid: bool
    launch_command: str | None
    catalog: CatalogValidationSummary | None
    packs: tuple[PackValidationSummary, ...]
    issues: tuple[ValidationIssue, ...]

    @property
    def errors(self) -> tuple[ValidationIssue, ...]:
        return tuple(i for i in self.issues if i.severity == "error")

    @property
    def warnings(self) -> tuple[ValidationIssue, ...]:
        return tuple(i for i in self.issues if i.severity == "warning")

    def to_dict(self) -> dict[str, object]:
        return {
            "sim_dir": self.sim_dir,
            "pack_dir": self.pack_dir,
            "catalog_path": self.catalog_path,
            "valid": self.valid,
            "launch_command": self.launch_command,
            "error_count": len(self.errors),
            "warning_count": len(self.warnings),
            "catalog": self.catalog.to_dict() if self.catalog is not None else None,
            "packs": [p.to_dict() for p in self.packs],
            "issues": [i.to_dict() for i in self.issues],
        }

    def format_text(self) -> str:
        status = "PASS" if self.valid else "FAIL"
        lines = [
            f"HaloSight Local Simulation Pack Validation: {status}",
            f"  sim_dir  : {self.sim_dir}",
            f"  pack_dir : {self.pack_dir}",
            f"  catalog  : {self.catalog_path or '<not found>'}",
        ]
        if self.catalog is not None:
            lines.append(
                f"  metadata : sim={self.catalog.sim!r}, z={self.catalog.redshift}, "
                f"R200c_kpc={self.catalog.r200c_kpc}, M200c_Msun={self.catalog.m200c_msun}, "
                f"ions={self.catalog.ion_count}, entries={self.catalog.entry_count}"
            )
        lines.append(f"  packs    : {len(self.packs)} discovered")
        for p in self.packs:
            if p.valid:
                lines.append(
                    f"    [OK] {p.filename}: {p.entry_count} entries, "
                    f"{p.total_bytes} B, toc_crc32={p.toc_crc32}, "
                    f"p95={p.p95_lookup_us} us"
                )
            else:
                lines.append(f"    [FAIL] {p.filename}: {p.error}")

        if self.errors:
            lines.append(f"  errors ({len(self.errors)}):")
            for err in self.errors:
                loc = f" [{err.location}]" if err.location else ""
                lines.append(f"    - ({err.code}){loc} {err.message}")
        if self.warnings:
            lines.append(f"  warnings ({len(self.warnings)}):")
            for warn in self.warnings:
                loc = f" [{warn.location}]" if warn.location else ""
                lines.append(f"    - ({warn.code}){loc} {warn.message}")
        if self.launch_command:
            lines.append("  launch   :")
            lines.append(f"    {self.launch_command}")
        return "\n".join(lines)


# ---------------------------------------------------------------------------
# Numeric & JSON helpers
# ---------------------------------------------------------------------------


def _is_finite_number(val: object) -> bool:
    """Return True iff val is an int/float (not bool) and finite."""
    if isinstance(val, (bool, np.bool_)):
        return False
    if isinstance(val, (int, float, np.integer, np.floating)):
        try:
            return math.isfinite(float(val))
        except (OverflowError, ValueError):
            return False
    return False


def _has_nul(val: str | os.PathLike[str]) -> bool:
    return "\x00" in os.fspath(val)


def _safe_file_size(path: Path) -> int:
    try:
        return path.stat().st_size if not path.is_symlink() and path.is_file() else 0
    except OSError:
        return 0


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-standard non-finite JSON token {token!r} is not allowed")


def _validate_vec3(
    val: object,
    *,
    field_name: str,
    location: str,
    issues: list[ValidationIssue],
) -> np.ndarray | None:
    if not isinstance(val, list) or len(val) != 3 or not all(_is_finite_number(x) for x in val):
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_VEC3",
                location=location,
                message=f"{field_name} must be a 3-element list of finite numbers, got {val!r}",
            )
        )
        return None
    return np.asarray([float(x) for x in val], dtype=np.float64)


def _validate_bounds_kpc(
    val: object,
    *,
    location: str,
    issues: list[ValidationIssue],
) -> tuple[np.ndarray, np.ndarray] | None:
    """Validate optional 3D spatial bounds in kpc.

    Accepts either:
    - ``[[xmin, ymin, zmin], [xmax, ymax, zmax]]``
    - ``[xmin, xmax, ymin, ymax, zmin, zmax]``
    """
    lo: np.ndarray
    hi: np.ndarray
    if (
        isinstance(val, list)
        and len(val) == 2
        and isinstance(val[0], list)
        and isinstance(val[1], list)
        and len(val[0]) == 3
        and len(val[1]) == 3
        and all(_is_finite_number(x) for x in val[0])
        and all(_is_finite_number(x) for x in val[1])
    ):
        lo = np.asarray([float(x) for x in val[0]], dtype=np.float64)
        hi = np.asarray([float(x) for x in val[1]], dtype=np.float64)
    elif isinstance(val, list) and len(val) == 6 and all(_is_finite_number(x) for x in val):
        lo = np.asarray([float(val[0]), float(val[2]), float(val[4])], dtype=np.float64)
        hi = np.asarray([float(val[1]), float(val[3]), float(val[5])], dtype=np.float64)
    else:
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_BOUNDS",
                location=location,
                message=(
                    "bounds_kpc must be [[xmin,ymin,zmin],[xmax,ymax,zmax]] or "
                    "[xmin,xmax,ymin,ymax,zmin,zmax] of finite numbers"
                ),
            )
        )
        return None

    if not np.all(hi > lo):
        issues.append(
            ValidationIssue(
                severity="error",
                code="DEGENERATE_BOUNDS",
                location=location,
                message=f"bounds_kpc upper bounds {hi.tolist()} must strictly exceed lower bounds {lo.tolist()}",
            )
        )
        return None
    return lo, hi


# ---------------------------------------------------------------------------
# Catalog validation
# ---------------------------------------------------------------------------


def validate_catalog_data(
    data: object,
    catalog_path: str | os.PathLike[str] = "catalog.json",
) -> tuple[CatalogValidationSummary, list[ValidationIssue]]:
    """Validate a parsed ``catalog.json`` dictionary against HaloSight schema & physics rules."""
    path_str = str(catalog_path)
    issues: list[ValidationIssue] = []

    if not isinstance(data, dict):
        issues.append(
            ValidationIssue(
                severity="error",
                code="CATALOG_NOT_OBJECT",
                location=path_str,
                message=f"catalog.json root must be a JSON object, got {type(data).__name__}",
            )
        )
        summary = CatalogValidationSummary(
            path=path_str,
            valid=False,
            sim=None,
            redshift=None,
            r200c_kpc=None,
            m200c_msun=None,
            mstar_msun=None,
            ion_count=0,
            entry_count=0,
        )
        return summary, issues

    # Version check
    version = data.get("version")
    if version is None:
        issues.append(
            ValidationIssue(
                severity="warning",
                code="MISSING_VERSION",
                location=f"{path_str}:version",
                message="catalog.json omits 'version'; recommended version is 2",
            )
        )
    elif isinstance(version, bool) or not isinstance(version, int) or version < 1:
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_VERSION",
                location=f"{path_str}:version",
                message=f"catalog.json 'version' must be a positive integer, got {version!r}",
            )
        )

    # Ions check
    ions_raw = data.get("ions")
    ion_names: list[str] = []
    if not isinstance(ions_raw, list) or len(ions_raw) == 0:
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_IONS",
                location=f"{path_str}:ions",
                message="catalog.json 'ions' must be a non-empty list of ion names",
            )
        )
    else:
        seen_ions: set[str] = set()
        for idx, ion in enumerate(ions_raw):
            if not isinstance(ion, str) or not ion.strip():
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="INVALID_ION_NAME",
                        location=f"{path_str}:ions[{idx}]",
                        message=f"ion entry must be a non-empty string, got {ion!r}",
                    )
                )
            elif ion in seen_ions:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="DUPLICATE_ION",
                        location=f"{path_str}:ions[{idx}]",
                        message=f"duplicate ion name {ion!r} in catalog.json 'ions'",
                    )
                )
            else:
                seen_ions.add(ion)
                ion_names.append(ion)

    # Galaxy metadata check
    sim_name: str | None = None
    redshift_val: float | None = None
    r200c_val: float | None = None
    m200c_val: float | None = None
    mstar_val: float | None = None
    bounds_pair: tuple[np.ndarray, np.ndarray] | None = None

    galaxy = data.get("galaxy")
    if not isinstance(galaxy, dict):
        issues.append(
            ValidationIssue(
                severity="error",
                code="MISSING_GALAXY",
                location=f"{path_str}:galaxy",
                message="catalog.json must include a 'galaxy' metadata object",
            )
        )
    else:
        # sim name
        raw_sim = galaxy.get("sim")
        if not isinstance(raw_sim, str) or not raw_sim.strip():
            issues.append(
                ValidationIssue(
                    severity="error",
                    code="INVALID_SIM_NAME",
                    location=f"{path_str}:galaxy.sim",
                    message="galaxy.sim must be a non-empty simulation identifier (e.g. FIRE-2, TNG50-1, EAGLE, SIMBA, Enzo, RAMSES)",
                )
            )
        else:
            sim_name = raw_sim.strip()

        # redshift (accepts 'redshift' or alias 'z')
        z_key = "redshift" if "redshift" in galaxy else ("z" if "z" in galaxy else "redshift")
        raw_z = galaxy.get(z_key)
        if not _is_finite_number(raw_z):
            issues.append(
                ValidationIssue(
                    severity="error",
                    code="INVALID_REDSHIFT",
                    location=f"{path_str}:galaxy.{z_key}",
                    message=f"galaxy.{z_key} must be a finite number in [{MIN_REDSHIFT}, {MAX_REDSHIFT}], got {raw_z!r}",
                )
            )
        else:
            z_f = float(raw_z)
            if z_f < MIN_REDSHIFT or z_f > MAX_REDSHIFT:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="REDSHIFT_OUT_OF_RANGE",
                        location=f"{path_str}:galaxy.{z_key}",
                        message=(
                            f"galaxy.{z_key}={z_f} is outside physical cosmological bounds "
                            f"[{MIN_REDSHIFT}, {MAX_REDSHIFT}]"
                        ),
                    )
                )
            else:
                redshift_val = z_f

        # If both 'redshift' and alias 'z' are present, validate the alias as well.
        if z_key == "redshift" and "z" in galaxy and galaxy["z"] is not None:
            raw_alias_z = galaxy["z"]
            if not _is_finite_number(raw_alias_z):
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="INVALID_REDSHIFT",
                            location=f"{path_str}:galaxy.z",
                            message=(
                                f"galaxy.z must be a finite number in "
                                f"[{MIN_REDSHIFT}, {MAX_REDSHIFT}], got {raw_alias_z!r}"
                            ),
                        )
                    )
            elif not (MIN_REDSHIFT <= float(raw_alias_z) <= MAX_REDSHIFT):
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="REDSHIFT_OUT_OF_RANGE",
                        location=f"{path_str}:galaxy.z",
                        message=(
                            f"galaxy.z={float(raw_alias_z)} is outside physical cosmological bounds "
                            f"[{MIN_REDSHIFT}, {MAX_REDSHIFT}]"
                        ),
                    )
                )

        # R200c_kpc
        raw_r200 = galaxy.get("R200c_kpc")
        if not _is_finite_number(raw_r200) or float(raw_r200) <= 0.0:
            issues.append(
                ValidationIssue(
                    severity="error",
                    code="INVALID_R200C",
                    location=f"{path_str}:galaxy.R200c_kpc",
                    message=f"galaxy.R200c_kpc must be a finite positive number (kpc), got {raw_r200!r}",
                )
            )
        else:
            r200c_val = float(raw_r200)

        # M200c_Msun
        raw_m200 = galaxy.get("M200c_Msun")
        if not _is_finite_number(raw_m200) or float(raw_m200) <= 0.0:
            issues.append(
                ValidationIssue(
                    severity="error",
                    code="INVALID_M200C",
                    location=f"{path_str}:galaxy.M200c_Msun",
                    message=f"galaxy.M200c_Msun must be a finite positive linear mass in Msun, got {raw_m200!r}",
                )
            )
        else:
            m200_f = float(raw_m200)
            if m200_f < MIN_LINEAR_MASS_MSUN:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="UNIT_MISMATCH_M200C",
                        location=f"{path_str}:galaxy.M200c_Msun",
                        message=(
                            f"galaxy.M200c_Msun={m200_f} is below {MIN_LINEAR_MASS_MSUN} Msun; "
                            "expected linear Msun (did you store log10(M/Msun) or 1e10 Msun/h?)"
                        ),
                    )
                )
            elif m200_f > MAX_LINEAR_MASS_MSUN:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="M200C_OUT_OF_RANGE",
                        location=f"{path_str}:galaxy.M200c_Msun",
                        message=f"galaxy.M200c_Msun={m200_f:.3e} exceeds upper physical bound {MAX_LINEAR_MASS_MSUN:.1e} Msun",
                    )
                )
            else:
                m200c_val = m200_f

        # Mstar_Msun (optional, but validated strictly when present and non-null)
        if "Mstar_Msun" in galaxy and galaxy["Mstar_Msun"] is not None:
            raw_mstar = galaxy["Mstar_Msun"]
            if not _is_finite_number(raw_mstar) or float(raw_mstar) < 0.0:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="INVALID_MSTAR",
                        location=f"{path_str}:galaxy.Mstar_Msun",
                        message=f"galaxy.Mstar_Msun must be a finite non-negative linear mass in Msun, got {raw_mstar!r}",
                    )
                )
            else:
                mstar_f = float(raw_mstar)
                if 0.0 < mstar_f < MIN_LINEAR_MASS_MSUN:
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="UNIT_MISMATCH_MSTAR",
                            location=f"{path_str}:galaxy.Mstar_Msun",
                            message=(
                                f"galaxy.Mstar_Msun={mstar_f} looks like log10(Mstar/Msun) "
                                f"instead of linear Msun (>= {MIN_LINEAR_MASS_MSUN} or 0)"
                            ),
                        )
                    )
                elif m200c_val is not None and mstar_f > m200c_val:
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="UNIT_INCONSISTENT_MASS_RATIO",
                            location=f"{path_str}:galaxy.Mstar_Msun",
                            message=(
                                f"galaxy.Mstar_Msun ({mstar_f:.3e}) exceeds galaxy.M200c_Msun "
                                f"({m200c_val:.3e}); check mass units"
                            ),
                        )
                    )
                else:
                    mstar_val = mstar_f

        # SFR_Msun_yr (optional)
        if "SFR_Msun_yr" in galaxy and galaxy["SFR_Msun_yr"] is not None:
            raw_sfr = galaxy["SFR_Msun_yr"]
            if not _is_finite_number(raw_sfr) or float(raw_sfr) < 0.0:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="INVALID_SFR",
                        location=f"{path_str}:galaxy.SFR_Msun_yr",
                        message=f"galaxy.SFR_Msun_yr must be finite and >= 0, got {raw_sfr!r}",
                    )
                )

        # Hubble parameter TNG_H or h (optional)
        for h_key in ("TNG_H", "h"):
            if h_key in galaxy and galaxy[h_key] is not None:
                raw_h = galaxy[h_key]
                if not _is_finite_number(raw_h) or not (MIN_HUBBLE_H <= float(raw_h) <= MAX_HUBBLE_H):
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="INVALID_HUBBLE_H",
                            location=f"{path_str}:galaxy.{h_key}",
                            message=(
                                f"galaxy.{h_key} must be a finite dimensionless Hubble parameter "
                                f"in [{MIN_HUBBLE_H}, {MAX_HUBBLE_H}], got {raw_h!r}"
                            ),
                        )
                    )

        # snapshot (optional)
        if "snapshot" in galaxy and galaxy["snapshot"] is not None:
            snap = galaxy["snapshot"]
            if isinstance(snap, bool) or not isinstance(snap, int) or snap < 0:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="INVALID_SNAPSHOT",
                        location=f"{path_str}:galaxy.snapshot",
                        message=f"galaxy.snapshot must be a non-negative integer, got {snap!r}",
                    )
                )

        # Optional 3D vectors & bounds
        if "SubhaloVel_kms" in galaxy and galaxy["SubhaloVel_kms"] is not None:
            _validate_vec3(
                galaxy["SubhaloVel_kms"],
                field_name="galaxy.SubhaloVel_kms",
                location=f"{path_str}:galaxy.SubhaloVel_kms",
                issues=issues,
            )
        if "center_kpc" in galaxy and galaxy["center_kpc"] is not None:
            _validate_vec3(
                galaxy["center_kpc"],
                field_name="galaxy.center_kpc",
                location=f"{path_str}:galaxy.center_kpc",
                issues=issues,
            )
        for box_key in ("box_size_kpc", "box_kpc"):
            if box_key in galaxy and galaxy[box_key] is not None:
                raw_box = galaxy[box_key]
                if not _is_finite_number(raw_box) or float(raw_box) <= 0.0:
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="INVALID_BOX_SIZE",
                            location=f"{path_str}:galaxy.{box_key}",
                            message=f"galaxy.{box_key} must be a finite positive number (kpc), got {raw_box!r}",
                        )
                    )
        if "bounds_kpc" in galaxy and galaxy["bounds_kpc"] is not None:
            bounds_pair = _validate_bounds_kpc(
                galaxy["bounds_kpc"],
                location=f"{path_str}:galaxy.bounds_kpc",
                issues=issues,
            )

    # Sightline entries validation
    entries = data.get("entries")
    entry_count = 0
    if not isinstance(entries, list) or len(entries) == 0:
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_ENTRIES",
                location=f"{path_str}:entries",
                message="catalog.json 'entries' must be a non-empty list of sightline objects",
            )
        )
    else:
        entry_count = len(entries)
        seen_ids: set[str] = set()
        for idx, entry in enumerate(entries):
            loc = f"{path_str}:entries[{idx}]"
            if not isinstance(entry, dict):
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="INVALID_ENTRY_TYPE",
                        location=loc,
                        message=f"sightline entry must be a JSON object, got {type(entry).__name__}",
                    )
                )
                continue

            sid = entry.get("id")
            if not isinstance(sid, str) or not sid.strip():
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="INVALID_ENTRY_ID",
                        location=f"{loc}.id",
                        message=f"sightline id must be a non-empty string, got {sid!r}",
                    )
                )
            elif sid in seen_ids:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="DUPLICATE_ENTRY_ID",
                        location=f"{loc}.id",
                        message=f"duplicate sightline id {sid!r}",
                    )
                )
            else:
                seen_ids.add(sid)

            # b_kpc
            raw_b = entry.get("b_kpc")
            if not _is_finite_number(raw_b) or float(raw_b) < 0.0:
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="INVALID_IMPACT_PARAMETER",
                        location=f"{loc}.b_kpc",
                        message=f"sightline b_kpc must be a finite number >= 0, got {raw_b!r}",
                    )
                )

            # azimuth_deg (optional)
            if "azimuth_deg" in entry and entry["azimuth_deg"] is not None:
                raw_az = entry["azimuth_deg"]
                if not _is_finite_number(raw_az) or not (-360.0 <= float(raw_az) <= 360.0):
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="INVALID_AZIMUTH",
                            location=f"{loc}.azimuth_deg",
                            message=f"sightline azimuth_deg must be finite in [-360, 360], got {raw_az!r}",
                        )
                    )

            # inclination_deg (optional)
            if "inclination_deg" in entry and entry["inclination_deg"] is not None:
                raw_inc = entry["inclination_deg"]
                if not _is_finite_number(raw_inc) or not (0.0 <= float(raw_inc) <= 180.0):
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="INVALID_INCLINATION",
                            location=f"{loc}.inclination_deg",
                            message=f"sightline inclination_deg must be finite in [0, 180], got {raw_inc!r}",
                        )
                    )

            # v_sys (optional)
            if "v_sys" in entry and entry["v_sys"] is not None:
                raw_v = entry["v_sys"]
                if not _is_finite_number(raw_v) or abs(float(raw_v)) >= SPEED_OF_LIGHT_KMS:
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="INVALID_V_SYS",
                            location=f"{loc}.v_sys",
                            message=f"sightline v_sys must be finite with |v_sys| < c, got {raw_v!r}",
                        )
                    )

            # p0, p1 ray endpoints (optional)
            p0_vec: np.ndarray | None = None
            p1_vec: np.ndarray | None = None
            if "p0" in entry and entry["p0"] is not None:
                p0_vec = _validate_vec3(entry["p0"], field_name="p0", location=f"{loc}.p0", issues=issues)
            if "p1" in entry and entry["p1"] is not None:
                p1_vec = _validate_vec3(entry["p1"], field_name="p1", location=f"{loc}.p1", issues=issues)
            if p0_vec is not None and p1_vec is not None:
                with np.errstate(over="ignore"):
                    ray_len = float(np.linalg.norm(p1_vec - p0_vec))
                if not math.isfinite(ray_len):
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="DEGENERATE_RAY",
                            location=loc,
                            message="sightline ray endpoints p0 and p1 yield a non-finite path length",
                        )
                    )
                elif ray_len <= 0.0:
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="DEGENERATE_RAY",
                            location=loc,
                            message="sightline ray endpoints p0 and p1 are identical (zero path length)",
                        )
                    )
                if bounds_pair is not None:
                    lo, hi = bounds_pair
                    if np.any(p0_vec < lo) or np.any(p0_vec > hi) or np.any(p1_vec < lo) or np.any(p1_vec > hi):
                        issues.append(
                            ValidationIssue(
                                severity="error",
                                code="RAY_OUT_OF_BOUNDS",
                                location=loc,
                                message=(
                                    f"sightline endpoints p0={p0_vec.tolist()}, p1={p1_vec.tolist()} "
                                    f"fall outside galaxy.bounds_kpc [{lo.tolist()}, {hi.tolist()}]"
                                ),
                            )
                        )

            # logN / logN_aod finite bounds
            for col_field in ("logN", "logN_aod"):
                if col_field in entry and entry[col_field] is not None:
                    col_map = entry[col_field]
                    if not isinstance(col_map, dict):
                        issues.append(
                            ValidationIssue(
                                severity="error",
                                code="INVALID_LOGN_MAP",
                                location=f"{loc}.{col_field}",
                                message=f"{col_field} must be a JSON object mapping ion -> float|null",
                            )
                        )
                    else:
                        for ion_k, ion_v in col_map.items():
                            if ion_v is None:
                                continue
                            if not _is_finite_number(ion_v) or not (MIN_LOG_N <= float(ion_v) <= MAX_LOG_N):
                                issues.append(
                                    ValidationIssue(
                                        severity="error",
                                        code="INVALID_LOGN_VALUE",
                                        location=f"{loc}.{col_field}.{ion_k}",
                                        message=(
                                            f"{col_field}[{ion_k!r}]={ion_v!r} must be finite in "
                                            f"[{MIN_LOG_N}, {MAX_LOG_N}]"
                                        ),
                                    )
                                )

            # W_kms (half of the stored velocity range in km/s, non-negative)
            if "W_kms" in entry and entry["W_kms"] is not None:
                w_map = entry["W_kms"]
                if not isinstance(w_map, dict):
                    issues.append(
                        ValidationIssue(
                            severity="error",
                            code="INVALID_W_KMS_MAP",
                            location=f"{loc}.W_kms",
                            message="W_kms must be a JSON object mapping ion -> float|null",
                        )
                    )
                else:
                    for ion_k, w_v in w_map.items():
                        if w_v is None:
                            continue
                        if not _is_finite_number(w_v) or float(w_v) < 0.0:
                            issues.append(
                                ValidationIssue(
                                    severity="error",
                                    code="INVALID_W_KMS_VALUE",
                                    location=f"{loc}.W_kms.{ion_k}",
                                    message=f"W_kms[{ion_k!r}]={w_v!r} must be finite and >= 0",
                                )
                            )

    catalog_valid = not any(i.severity == "error" for i in issues)
    summary = CatalogValidationSummary(
        path=path_str,
        valid=catalog_valid,
        sim=sim_name,
        redshift=redshift_val,
        r200c_kpc=r200c_val,
        m200c_msun=m200c_val,
        mstar_msun=mstar_val,
        ion_count=len(ion_names),
        entry_count=entry_count,
    )
    return summary, issues


def validate_catalog_file(
    catalog_path: str | os.PathLike[str],
) -> tuple[CatalogValidationSummary | None, list[ValidationIssue]]:
    """Read, parse strictly, and validate a ``catalog.json`` file on disk."""
    raw_cat = os.fspath(catalog_path)
    issues: list[ValidationIssue] = []
    if not raw_cat or "\x00" in raw_cat:
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_CATALOG_JSON",
                location=repr(raw_cat),
                message=f"invalid catalog path: {raw_cat!r}",
            )
        )
        return None, issues
    path = Path(raw_cat)
    try:
        exists = path.exists()
        is_file = path.is_file() if exists else False
    except (OSError, ValueError) as exc:
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_CATALOG_JSON",
                location=str(path),
                message=f"failed to stat catalog.json: {exc}",
            )
        )
        return None, issues
    if not exists:
        issues.append(
            ValidationIssue(
                severity="error",
                code="MISSING_CATALOG",
                location=str(path),
                message=f"catalog.json not found at {path}",
            )
        )
        return None, issues
    if not is_file:
        issues.append(
            ValidationIssue(
                severity="error",
                code="CATALOG_NOT_FILE",
                location=str(path),
                message=f"catalog path is not a regular file: {path}",
            )
        )
        return None, issues

    try:
        raw_text = path.read_text(encoding="utf-8")
        parsed = json.loads(raw_text, parse_constant=_reject_json_constant)
    except (OSError, UnicodeDecodeError, ValueError, RecursionError) as exc:
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_CATALOG_JSON",
                location=str(path),
                message=f"failed to parse catalog.json: {exc}",
            )
        )
        return None, issues

    return validate_catalog_data(parsed, catalog_path=path)


# ---------------------------------------------------------------------------
# CGSPACK1 packfile validation
# ---------------------------------------------------------------------------


def validate_pack_filename(filename: str) -> str | None:
    """Validate a ``.cgs-pack`` filename against ``cgs-server`` restrictions.

    Mirrors ``crates/cgs-server/src/packfile_api.rs::validate_pack_filename``:
    - Valid UTF-8 with encoded length in ``1..=255`` bytes.
    - Must not contain ``\\0``, ``/``, ``\\``, or ``..``.
    - Must end with ``.cgs-pack`` or ``.cgspack`` and have a non-empty stem before the suffix.

    Returns ``None`` if valid, or a human-readable error message if invalid.
    """
    try:
        encoded = filename.encode("utf-8")
    except UnicodeEncodeError:
        return "pack filename must be valid UTF-8"
    if not encoded or len(encoded) > MAX_PACK_FILENAME_BYTES:
        return f"pack filename must be 1..={MAX_PACK_FILENAME_BYTES} UTF-8 bytes"
    if "\0" in filename or "/" in filename or "\\" in filename or ".." in filename:
        return "pack filename must not contain path separators, null bytes, or '..'"
    if not any(filename.endswith(ext) and len(filename) > len(ext) for ext in PACKFILE_EXTENSIONS):
        return "pack filename must end with .cgs-pack or .cgspack and have a non-empty stem"
    if filename in (".", ".."):
        return "pack filename must be a single plain filename"
    return None


def _invalid_pack_summary(path: Path, msg: str, size: int = 0) -> PackValidationSummary:
    return PackValidationSummary(
        filename=path.name,
        path=str(path),
        valid=False,
        entry_count=0,
        total_bytes=size,
        total_raw_bytes=0,
        total_compressed_bytes=0,
        toc_crc32=None,
        mean_lookup_us=None,
        p95_lookup_us=None,
        keys=(),
        error=msg,
    )


def validate_pack_file(
    pack_path: str | os.PathLike[str],
    *,
    pack_dir: Path | None = None,
    lookup_iterations: int = 50,
) -> tuple[PackValidationSummary, list[ValidationIssue]]:
    """Validate a single ``CGSPACK1`` ``.cgs-pack`` file using ``build_offline_preview_pack``."""
    if isinstance(lookup_iterations, bool) or not isinstance(lookup_iterations, int) or lookup_iterations < 0:
        raise ValueError(f"lookup_iterations must be a non-negative integer, got {lookup_iterations!r}")
    raw_pack = os.fspath(pack_path)
    issues: list[ValidationIssue] = []
    if not raw_pack or "\x00" in raw_pack:
        msg = f"invalid pack path: {raw_pack!r}"
        issues.append(
            ValidationIssue(
                severity="error",
                code="INVALID_PACK_FILENAME",
                location=repr(raw_pack),
                message=msg,
            )
        )
        return _invalid_pack_summary(Path("invalid"), msg, size=0), issues
    path = Path(raw_pack)

    def fail(code: str, msg: str, size: int = 0) -> tuple[PackValidationSummary, list[ValidationIssue]]:
        issues.append(
            ValidationIssue(
                severity="error",
                code=code,
                location=str(path),
                message=msg,
            )
        )
        return _invalid_pack_summary(path, msg, size=size), issues

    filename_err = validate_pack_filename(path.name)
    if filename_err is not None:
        return fail(
            "INVALID_PACK_FILENAME",
            f"packfile {path.name!r} will be rejected by cgs-server: {filename_err}",
            size=_safe_file_size(path),
        )

    if path.is_symlink():
        if pack_dir is not None:
            try:
                canon_dir = pack_dir.resolve(strict=True)
                canon_file = path.resolve(strict=True)
                canon_file.relative_to(canon_dir)
            except (OSError, ValueError):
                return fail(
                    "PACK_SYMLINK_ESCAPE",
                    f"packfile {path.name!r} resolves outside pack_dir {pack_dir} (symlink escape)",
                )
        return fail(
            "PACK_SYMLINK_REJECTED",
            f"packfile {path.name!r} is a symlink (cgs-server rejects all symlinks in CGS_PACK_DIR)",
        )

    if not path.is_file():
        return fail(
            "INVALID_PACK_FILE_TYPE",
            f"packfile {path.name!r} is not a regular file",
        )

    if pack_dir is not None:
        try:
            canon_dir = pack_dir.resolve(strict=True)
            canon_file = path.resolve(strict=True)
            canon_file.relative_to(canon_dir)
        except (OSError, ValueError):
            return fail(
                "PACK_SYMLINK_ESCAPE",
                f"packfile {path.name!r} resolves outside pack_dir {pack_dir} (symlink escape)",
            )

    try:
        rep = packlib.verify_pack(path, lookup_iterations=lookup_iterations)
        keys: list[str] = []
        with packlib.PackReader(path) as reader:
            for entry in reader.iter_entries():
                keys.append(entry.key)
                # For floating-point volume fields, verify all values are finite.
                if entry.dtype == packlib.DTYPE_F32_LE:
                    arr = np.frombuffer(reader.read_entry_bytes(entry), dtype="<f4")
                    if not np.all(np.isfinite(arr)):
                        raise packlib.PackFormatError(
                            f"entry {entry.key!r} contains non-finite float32 values"
                        )
                elif entry.dtype == packlib.DTYPE_F64_LE:
                    arr = np.frombuffer(reader.read_entry_bytes(entry), dtype="<f8")
                    if not np.all(np.isfinite(arr)):
                        raise packlib.PackFormatError(
                            f"entry {entry.key!r} contains non-finite float64 values"
                        )
            toc_crc = f"0x{reader.header.toc_crc32:08x}"
            if reader.header.entry_count == 0:
                issues.append(
                    ValidationIssue(
                        severity="warning",
                        code="EMPTY_PACKFILE",
                        location=str(path),
                        message=f"packfile {path.name!r} has 0 entries",
                    )
                )
    except (packlib.PackFormatError, OSError, ValueError, zlib.error) as exc:
        msg = str(exc)
        issues.append(
            ValidationIssue(
                severity="error",
                code="CORRUPT_PACKFILE",
                location=str(path),
                message=f"CGSPACK1 verification failed for {path.name!r}: {msg}",
            )
        )
        size = _safe_file_size(path)
        return (
            PackValidationSummary(
                filename=path.name,
                path=str(path),
                valid=False,
                entry_count=0,
                total_bytes=size,
                total_raw_bytes=0,
                total_compressed_bytes=0,
                toc_crc32=None,
                mean_lookup_us=None,
                p95_lookup_us=None,
                keys=(),
                error=msg,
            ),
            issues,
        )

    summary = PackValidationSummary(
        filename=path.name,
        path=str(path),
        valid=True,
        entry_count=rep.entry_count,
        total_bytes=rep.pack_total_bytes,
        total_raw_bytes=rep.total_preview_raw_bytes,
        total_compressed_bytes=rep.total_compressed_bytes,
        toc_crc32=toc_crc,
        mean_lookup_us=round(rep.mean_lookup_us, 3),
        p95_lookup_us=round(rep.p95_lookup_us, 3),
        keys=tuple(keys),
        error=None,
    )
    return summary, issues


# ---------------------------------------------------------------------------
# Directory-level validation & launch command builder
# ---------------------------------------------------------------------------


def format_launch_command(
    pack_dir: str | os.PathLike[str],
    *,
    server_bin: str = "cgs-server",
) -> str:
    """Return a shell-safe ``CGS_PACK_DIR=... cgs-server`` launch command."""
    if _has_nul(pack_dir):
        raise ValueError(f"pack_dir must not contain null bytes: {pack_dir!r}")
    if not isinstance(server_bin, str) or not server_bin.strip() or "\x00" in server_bin:
        raise ValueError(f"server_bin must be a non-empty string without null bytes: {server_bin!r}")
    resolved = Path(pack_dir).resolve()
    return f"CGS_PACK_DIR={shlex.quote(str(resolved))} {shlex.quote(server_bin)}"


def _resolve_catalog_path(sim_dir: Path, explicit: str | os.PathLike[str] | None) -> Path:
    if explicit is not None:
        return Path(explicit)
    direct = sim_dir / "catalog.json"
    if direct.exists():
        return direct
    nested = sim_dir / "data" / "catalog.json"
    if nested.exists():
        return nested
    return direct


def _resolve_pack_dir(sim_dir: Path, explicit: str | os.PathLike[str] | None) -> Path:
    if explicit is not None:
        return Path(explicit)
    if any(any(sim_dir.glob(f"*{ext}")) for ext in PACKFILE_EXTENSIONS):
        return sim_dir
    packs_subdir = sim_dir / "packs"
    if packs_subdir.is_dir() and any(any(packs_subdir.glob(f"*{ext}")) for ext in PACKFILE_EXTENSIONS):
        return packs_subdir
    return sim_dir


def validate_local_sim_dir(
    sim_dir: str | os.PathLike[str],
    *,
    catalog_path: str | os.PathLike[str] | None = None,
    pack_dir: str | os.PathLike[str] | None = None,
    lookup_iterations: int = 50,
    require_packs: bool = True,
    strict: bool = False,
    server_bin: str = "cgs-server",
) -> LocalSimPackValidationReport:
    """Validate a complete local simulation directory (``catalog.json`` + ``.cgs-pack`` files)."""
    if isinstance(lookup_iterations, bool) or not isinstance(lookup_iterations, int) or lookup_iterations < 0:
        raise ValueError(f"lookup_iterations must be a non-negative integer, got {lookup_iterations!r}")
    raw_sim = os.fspath(sim_dir)
    issues: list[ValidationIssue] = []

    if not raw_sim or "\x00" in raw_sim:
        issues.append(
            ValidationIssue(
                severity="error",
                code="MISSING_SIM_DIR",
                location=repr(raw_sim),
                message=f"simulation directory path is invalid: {raw_sim!r}",
            )
        )
        return LocalSimPackValidationReport(
            sim_dir=str(raw_sim),
            pack_dir=str(pack_dir or raw_sim),
            catalog_path=str(catalog_path) if catalog_path else None,
            valid=False,
            launch_command=None,
            catalog=None,
            packs=(),
            issues=tuple(issues),
        )

    root = Path(raw_sim)
    try:
        root_ok = root.exists() and root.is_dir()
    except (OSError, ValueError):
        root_ok = False
    if not root_ok:
        issues.append(
            ValidationIssue(
                severity="error",
                code="MISSING_SIM_DIR",
                location=str(root),
                message=f"simulation directory does not exist or is not a directory: {root}",
            )
        )
        return LocalSimPackValidationReport(
            sim_dir=str(root),
            pack_dir=str(pack_dir or root),
            catalog_path=str(catalog_path) if catalog_path else None,
            valid=False,
            launch_command=None,
            catalog=None,
            packs=(),
            issues=tuple(issues),
        )

    cat_path = _resolve_catalog_path(root, catalog_path)
    cat_summary, cat_issues = validate_catalog_file(cat_path)
    issues.extend(cat_issues)

    resolved_pack_dir = _resolve_pack_dir(root, pack_dir)
    pack_summaries: list[PackValidationSummary] = []

    if _has_nul(resolved_pack_dir):
        issues.append(
            ValidationIssue(
                severity="error",
                code="MISSING_PACK_DIR",
                location=repr(os.fspath(resolved_pack_dir)),
                message=f"pack directory path is invalid: {resolved_pack_dir!r}",
            )
        )
    elif not resolved_pack_dir.exists() or not resolved_pack_dir.is_dir():
        issues.append(
            ValidationIssue(
                severity="error",
                code="MISSING_PACK_DIR",
                location=str(resolved_pack_dir),
                message=f"pack directory does not exist or is not a directory: {resolved_pack_dir}",
            )
        )
    else:
        escaped_auto_pack_dir = False
        if pack_dir is None and resolved_pack_dir != root:
            try:
                resolved_pack_dir.resolve(strict=True).relative_to(root.resolve(strict=True))
            except (OSError, ValueError):
                escaped_auto_pack_dir = True
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="PACK_SYMLINK_ESCAPE",
                        location=str(resolved_pack_dir),
                        message=f"auto-discovered pack directory {resolved_pack_dir} resolves outside sim_dir {root}",
                    )
                )
        if not escaped_auto_pack_dir:
            try:
                pack_files = sorted(
                    p for p in resolved_pack_dir.iterdir() if p.name.endswith(PACKFILE_EXTENSIONS)
                )
            except OSError as exc:
                pack_files = []
                issues.append(
                    ValidationIssue(
                        severity="error",
                        code="PACK_DIR_UNREADABLE",
                        location=str(resolved_pack_dir),
                        message=f"failed to list pack directory {resolved_pack_dir}: {exc}",
                    )
                )
            else:
                if not pack_files:
                    issues.append(
                        ValidationIssue(
                            severity="error" if require_packs else "warning",
                            code="MISSING_PACKFILES",
                            location=str(resolved_pack_dir),
                            message=(
                                f"no *{PACKFILE_EXTENSION} (CGSPACK1) files found in {resolved_pack_dir}; "
                                "build one with scripts/build_offline_preview_pack.py"
                            ),
                        )
                    )
            for pf in pack_files:
                ps, p_issues = validate_pack_file(
                    pf,
                    pack_dir=resolved_pack_dir,
                    lookup_iterations=lookup_iterations,
                )
                pack_summaries.append(ps)
                issues.extend(p_issues)

    has_errors = any(i.severity == "error" for i in issues)
    has_warnings = any(i.severity == "warning" for i in issues)
    valid = (not has_errors) and (not (strict and has_warnings))
    launch_cmd = (
        format_launch_command(resolved_pack_dir, server_bin=server_bin) if valid else None
    )

    return LocalSimPackValidationReport(
        sim_dir=str(root.resolve()),
        pack_dir=(
            str(resolved_pack_dir.resolve())
            if not _has_nul(resolved_pack_dir) and resolved_pack_dir.exists()
            else str(resolved_pack_dir)
        ),
        catalog_path=(
            str(cat_path.resolve()) if not _has_nul(cat_path) and cat_path.exists() else str(cat_path)
        ),
        valid=valid,
        launch_command=launch_cmd,
        catalog=cat_summary,
        packs=tuple(pack_summaries),
        issues=tuple(issues),
    )


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="validate_local_sim_pack.py",
        description=(
            "Validate a self-hosted HaloSight simulation directory "
            "(catalog.json + CGSPACK1 .cgs-pack preview packs) and emit a "
            "ready-to-run CGS_PACK_DIR=... cgs-server launch command."
        ),
    )
    parser.add_argument(
        "sim_dir",
        help="Path to the local simulation directory containing catalog.json and .cgs-pack files.",
    )
    parser.add_argument(
        "--catalog",
        default=None,
        help="Explicit path to catalog.json (defaults to <sim_dir>/catalog.json or <sim_dir>/data/catalog.json).",
    )
    parser.add_argument(
        "--pack-dir",
        default=None,
        help="Explicit path to directory containing .cgs-pack files (defaults to <sim_dir> or <sim_dir>/packs).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="emit_json",
        help="Emit the validation report as machine-readable JSON.",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Treat validation warnings as errors.",
    )
    parser.add_argument(
        "--allow-no-packs",
        action="store_true",
        help="Allow a simulation directory with zero .cgs-pack files (emits a warning instead of an error).",
    )
    parser.add_argument(
        "--lookup-iterations",
        type=int,
        default=50,
        help="Number of TOC lookup benchmark iterations per .cgs-pack file (default: 50).",
    )
    parser.add_argument(
        "--server-bin",
        default="cgs-server",
        help="Server executable name for the emitted launch command (default: cgs-server).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.lookup_iterations < 0:
        parser.error("--lookup-iterations must be >= 0")
    if not args.server_bin.strip() or "\x00" in args.server_bin:
        parser.error("--server-bin must be a non-empty string without null bytes")
    if "\x00" in args.sim_dir:
        parser.error("sim_dir must not contain null bytes")
    if args.catalog is not None and "\x00" in args.catalog:
        parser.error("--catalog must not contain null bytes")
    if args.pack_dir is not None and "\x00" in args.pack_dir:
        parser.error("--pack-dir must not contain null bytes")

    sim_path = Path(args.sim_dir)
    if not sim_path.exists() or not sim_path.is_dir():
        report = validate_local_sim_dir(
            sim_path,
            catalog_path=args.catalog,
            pack_dir=args.pack_dir,
            lookup_iterations=max(1, args.lookup_iterations),
            require_packs=not args.allow_no_packs,
            strict=args.strict,
            server_bin=args.server_bin,
        )
        if args.emit_json:
            print(json.dumps(report.to_dict(), indent=2))
        else:
            print(report.format_text(), file=sys.stderr)
        return 2

    report = validate_local_sim_dir(
        sim_path,
        catalog_path=args.catalog,
        pack_dir=args.pack_dir,
        lookup_iterations=max(1, args.lookup_iterations),
        require_packs=not args.allow_no_packs,
        strict=args.strict,
        server_bin=args.server_bin,
    )

    if args.emit_json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(report.format_text())
    return 0 if report.valid else 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
