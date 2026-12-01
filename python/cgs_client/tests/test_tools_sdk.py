"""Unit tests for the HaloSight User Python Tools SDK (`cgs_client.tools`)."""

from __future__ import annotations

import enum
import math
import sys
import time
from pathlib import Path
from typing import Dict, List, Literal, Optional

import pytest

SDK_ROOT = Path(__file__).resolve().parents[1]
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))

from cgs_client import (  # noqa: E402
    DEFAULT_REGISTRY,
    ToolRegistrationError,
    ToolRegistry,
    ToolSerializationError,
    ToolTimeoutError,
    ToolValidationError,
    compute_rest_wavelength,
    equiv_width_to_linear_log_n,
    halosight_tool,
    load_user_tools_module,
    virial_radius_kpc,
)


class _IonChoice(enum.Enum):
    OVI = "OVI"
    CIV = "CIV"
    HI = "HI"


def test_decorator_schema_introspection_and_docstring_styles() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg, read_only=True)
    def analyze_line(
        ion: _IonChoice,
        wavelengths: List[float],
        bins: int = 16,
        mode: Literal["voigt", "aod"] = "voigt",
        label: Optional[str] = None,
        metadata: Optional[Dict[str, float]] = None,
    ) -> Dict[str, object]:
        """Measure absorption line diagnostics.

        Args:
            ion: Target ionic transition.
            wavelengths: Wavelength grid in Angstroms.
            bins: Number of velocity bins.
            mode: Fitting mode selector.
            label: Optional sightline label.
            metadata: Optional numeric metadata dictionary.
        """
        return {
            "ion": ion.value if isinstance(ion, enum.Enum) else ion,
            "n_wave": len(wavelengths),
            "bins": bins,
            "mode": mode,
            "label": label,
            "metadata": metadata,
        }

    spec = reg.get("analyze_line")
    assert spec is not None
    assert spec.description == "Measure absorption line diagnostics."
    schema = spec.input_schema
    assert schema["type"] == "object"
    assert schema["additionalProperties"] is False
    assert schema["required"] == ["ion", "wavelengths"]

    props = schema["properties"]
    assert props["ion"]["enum"] == ["OVI", "CIV", "HI"]
    assert props["ion"]["type"] == "string"
    assert props["ion"]["description"] == "Target ionic transition."
    assert props["wavelengths"] == {
        "type": "array",
        "items": {"type": "number"},
        "description": "Wavelength grid in Angstroms.",
    }
    assert props["bins"] == {
        "type": "integer",
        "default": 16,
        "description": "Number of velocity bins.",
    }
    assert props["mode"]["enum"] == ["voigt", "aod"]
    assert props["mode"]["default"] == "voigt"
    assert "anyOf" in props["label"]
    assert props["label"]["default"] is None

    # Invocation through registry works with JSON-native arguments
    out = reg.call("analyze_line", {"ion": "OVI", "wavelengths": [1031.9, 1037.6]})
    assert out == {
        "ion": "OVI",
        "n_wave": 2,
        "bins": 16,
        "mode": "voigt",
        "label": None,
        "metadata": None,
    }


def test_numpy_and_sphinx_docstrings_and_kwargs() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def numpy_doc_tool(alpha: float, **extra: object) -> Dict[str, object]:
        """Compute power-law scaling.

        Parameters
        ----------
        alpha : float
            Power-law slope index.
        """
        return {"alpha": alpha, "extra": extra}

    @halosight_tool(registry=reg)
    def sphinx_doc_tool(beta: float) -> Dict[str, float]:
        """Compute beta factor.

        :param beta: Velocity ratio v/c.
        """
        return {"beta": beta}

    np_spec = reg.get("numpy_doc_tool")
    assert np_spec is not None
    assert np_spec.input_schema["additionalProperties"] is True
    assert np_spec.input_schema["properties"]["alpha"]["description"] == "Power-law slope index."
    assert reg.call("numpy_doc_tool", {"alpha": 2.0, "custom": "ok"}) == {
        "alpha": 2.0,
        "extra": {"custom": "ok"},
    }

    sp_spec = reg.get("sphinx_doc_tool")
    assert sp_spec is not None
    assert sp_spec.input_schema["properties"]["beta"]["description"] == "Velocity ratio v/c."


def test_registration_validation_errors() -> None:
    reg = ToolRegistry()

    with pytest.raises(ToolRegistrationError):
        @halosight_tool(name="123-invalid", registry=reg)
        def bad_name() -> dict:
            return {}

    with pytest.raises(ToolRegistrationError):
        @halosight_tool(registry=reg)
        def has_varargs(*args: float) -> dict:
            return {"n": len(args)}

    with pytest.raises(ToolRegistrationError):
        @halosight_tool(timeout_s=0.0, registry=reg)
        def bad_timeout() -> dict:
            return {}

    @halosight_tool(name="dup_tool", registry=reg)
    def first() -> dict:
        return {"v": 1}

    with pytest.raises(ToolRegistrationError):
        @halosight_tool(name="dup_tool", registry=reg)
        def second() -> dict:
            return {"v": 2}

    # replace=True succeeds
    @halosight_tool(name="dup_tool", registry=reg, replace=True)
    def third() -> dict:
        return {"v": 3}

    assert reg.call("dup_tool") == {"v": 3}


def test_argument_validation_and_type_checks() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def strict_tool(count: int, scale: float, flag: bool = False) -> Dict[str, object]:
        return {"count": count, "scale": scale, "flag": flag}

    with pytest.raises(ToolValidationError, match="missing required"):
        reg.call("strict_tool", {"count": 1})

    with pytest.raises(ToolValidationError, match="unexpected"):
        reg.call("strict_tool", {"count": 1, "scale": 2.0, "unknown": 3})

    # bool must NOT pass as integer
    with pytest.raises(ToolValidationError, match="integer"):
        reg.call("strict_tool", {"count": True, "scale": 2.0})

    with pytest.raises(ToolValidationError, match="number"):
        reg.call("strict_tool", {"count": 1, "scale": "two"})

    with pytest.raises(ToolValidationError, match="finite"):
        reg.call("strict_tool", {"count": 1, "scale": float("nan")})

    with pytest.raises(ToolValidationError, match="boolean"):
        reg.call("strict_tool", {"count": 1, "scale": 2.0, "flag": "yes"})


def test_bounded_execution_timeout_and_serialization_guards() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg, timeout_s=0.05)
    def slow_tool() -> dict:
        time.sleep(0.5)
        return {"done": True}

    @halosight_tool(registry=reg)
    def bad_json_tool() -> object:
        return {"raw_set": {1, 2, 3}}

    @halosight_tool(registry=reg)
    def nan_output_tool() -> Dict[str, float]:
        return {"val": float("nan")}

    @halosight_tool(registry=reg, max_output_bytes=64)
    def huge_output_tool() -> Dict[str, str]:
        return {"payload": "x" * 200}

    with pytest.raises(ToolTimeoutError, match="timed out"):
        reg.call("slow_tool")

    with pytest.raises(ToolSerializationError, match="non-JSON-serializable"):
        reg.call("bad_json_tool")

    with pytest.raises(ToolSerializationError, match="non-JSON-serializable"):
        reg.call("nan_output_tool")

    with pytest.raises(ToolSerializationError, match="max_output_bytes"):
        reg.call("huge_output_tool")


def test_builtin_astrophysics_example_tools() -> None:
    # All three example tools are registered in DEFAULT_REGISTRY
    for tool_name in (
        "compute_rest_wavelength",
        "virial_radius_kpc",
        "equiv_width_to_linear_log_n",
    ):
        assert DEFAULT_REGISTRY.has(tool_name)

    # 1. compute_rest_wavelength: Ly-alpha at z = 0.5
    rest = compute_rest_wavelength(1215.67 * 1.5, 0.5)
    assert math.isclose(rest["rest_wavelength_angstrom"], 1215.67, rel_tol=1e-9)
    assert math.isclose(rest["one_plus_z"], 1.5, rel_tol=1e-9)
    with pytest.raises(ValueError):
        compute_rest_wavelength(-100.0, 0.2)
    with pytest.raises(ValueError):
        compute_rest_wavelength(1215.67, -1.0)

    # 2. virial_radius_kpc: 10^12 Msun Milky-Way-like halo at z = 0
    mw = virial_radius_kpc(12.0, redshift=0.0)
    assert 200.0 < mw["r_vir_kpc"] < 225.0
    assert 135.0 < mw["v_vir_kms"] < 150.0
    assert 5.0e5 < mw["t_vir_k"] < 1.0e6
    # Higher redshift at fixed halo mass yields smaller physical R_200
    mw_z2 = virial_radius_kpc(12.0, redshift=2.0)
    assert mw_z2["r_vir_kpc"] < mw["r_vir_kpc"]
    with pytest.raises(ValueError):
        virial_radius_kpc(12.0, redshift=-0.5)

    # 3. equiv_width_to_linear_log_n: O VI 1031.926 A (f = 0.1325), EW = 0.1 A
    ovi = equiv_width_to_linear_log_n(0.1, 1031.926, 0.1325)
    assert 13.85 < ovi["log10_n_cm2"] < 13.95
    assert ovi["regime"] == "linear_optically_thin"
    with pytest.raises(ValueError):
        equiv_width_to_linear_log_n(0.0, 1031.926, 0.1325)


def test_load_user_tools_module_and_security_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Loads built-in example module cleanly
    loaded = load_user_tools_module("cgs_client.tools")
    assert set(loaded.names()) == {
        "compute_rest_wavelength",
        "virial_radius_kpc",
        "equiv_width_to_linear_log_n",
    }

    # Rejects invalid / injection-like module paths
    for bad_mod in ["os; rm -rf /", "../evil", "pkg..mod", "123mod", "foo/bar.py"]:
        with pytest.raises(ValueError):
            load_user_tools_module(bad_mod)

    # Loads a custom astronomer module without leaking built-in tools
    mod_file = tmp_path / "custom_astro_plugin.py"
    mod_file.write_text(
        "from cgs_client.tools import halosight_tool\n"
        "@halosight_tool(description='Double impact parameter', read_only=True)\n"
        "def double_impact(b_kpc: float) -> dict:\n"
        "    return {'b2_kpc': 2.0 * b_kpc}\n",
        encoding="utf-8",
    )
    monkeypatch.syspath_prepend(str(tmp_path))
    custom_reg = load_user_tools_module("custom_astro_plugin")
    assert custom_reg.names() == ["double_impact"]
    assert custom_reg.call("double_impact", {"b_kpc": 25.0}) == {"b2_kpc": 50.0}

    # Reserved built-in server tool name cannot be shadowed
    with pytest.raises(ToolRegistrationError, match="cannot shadow"):
        load_user_tools_module("custom_astro_plugin", reserved_names=["double_impact"])
