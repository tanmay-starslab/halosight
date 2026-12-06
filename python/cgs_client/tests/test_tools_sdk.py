"""Unit tests for the HaloSight User Python Tools SDK (`cgs_client.tools`)."""

from __future__ import annotations

import collections.abc as cabc
import enum
import math
import sys
import time
from pathlib import Path
from typing import (
    Annotated,
    Dict,
    List,
    Literal,
    Mapping as TypingMapping,
    Optional,
    Sequence as TypingSequence,
    Set,
    Tuple,
    Union,
)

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

    # Comma-separated module paths load tools from all requested modules
    mod_file_b = tmp_path / "custom_astro_plugin_b.py"
    mod_file_b.write_text(
        "from cgs_client.tools import halosight_tool\n"
        "@halosight_tool(description='Triple impact parameter', read_only=True)\n"
        "def triple_impact(b_kpc: float) -> dict:\n"
        "    return {'b3_kpc': 3.0 * b_kpc}\n",
        encoding="utf-8",
    )
    multi_reg = load_user_tools_module("custom_astro_plugin, custom_astro_plugin_b")
    assert set(multi_reg.names()) == {"double_impact", "triple_impact"}
    assert multi_reg.call("triple_impact", {"b_kpc": 10.0}) == {"b3_kpc": 30.0}


def test_nested_mapping_and_fixed_tuple_validation() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def container_tool(
        metadata: Dict[str, float],
        pair: Tuple[int, str],
        opt_meta: Optional[Dict[str, float]] = None,
    ) -> Dict[str, object]:
        return {
            "metadata": metadata,
            "pair_is_tuple": isinstance(pair, tuple),
            "pair": list(pair),
            "opt_meta": opt_meta,
        }

    # Valid call succeeds and coerces fixed tuple to Python tuple
    out = reg.call(
        "container_tool",
        {"metadata": {"mass": 12.0, "z": 0.5}, "pair": [42, "OVI"], "opt_meta": {"ew": 0.1}},
    )
    assert out == {
        "metadata": {"mass": 12.0, "z": 0.5},
        "pair_is_tuple": True,
        "pair": [42, "OVI"],
        "opt_meta": {"ew": 0.1},
    }

    # Invalid mapping value type is rejected via additionalProperties validation
    with pytest.raises(ToolValidationError, match="metadata\\.mass"):
        reg.call("container_tool", {"metadata": {"mass": "not-a-number"}, "pair": [1, "a"]})

    # Invalid optional mapping value type is rejected
    with pytest.raises(ToolValidationError, match="opt_meta"):
        reg.call(
            "container_tool",
            {"metadata": {"mass": 12.0}, "pair": [1, "a"], "opt_meta": {"ew": "bad"}},
        )

    # Tuple length violations (minItems / maxItems) are rejected
    with pytest.raises(ToolValidationError, match="at least 2"):
        reg.call("container_tool", {"metadata": {"mass": 12.0}, "pair": [1]})
    with pytest.raises(ToolValidationError, match="at most 2"):
        reg.call("container_tool", {"metadata": {"mass": 12.0}, "pair": [1, "a", "extra"]})

    # Tuple prefixItems element type mismatch is rejected
    with pytest.raises(ToolValidationError, match="pair\\[0\\]"):
        reg.call("container_tool", {"metadata": {"mass": 12.0}, "pair": ["wrong", "a"]})
    with pytest.raises(ToolValidationError, match="pair\\[1\\]"):
        reg.call("container_tool", {"metadata": {"mass": 12.0}, "pair": [1, 999]})


def test_positional_only_async_and_reserved_confirmed_rejected() -> None:
    reg = ToolRegistry()

    with pytest.raises(ToolRegistrationError, match="positional-only"):
        @halosight_tool(registry=reg)
        def pos_only(x: int, /) -> dict:
            return {"x": x}

    with pytest.raises(ToolRegistrationError, match="async"):
        @halosight_tool(registry=reg)
        async def async_tool(x: int) -> dict:
            return {"x": x}

    with pytest.raises(ToolRegistrationError, match="reserved parameter 'confirmed'"):
        @halosight_tool(registry=reg)
        def bad_confirmed(confirmed: bool = False) -> dict:
            return {"confirmed": confirmed}


def test_mixed_literal_bool_vs_int_and_enum_coercion_and_annotated() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def mixed_tool(
        choice: Literal[1, "a"],
        ion: Annotated[_IonChoice, "Target ion species"],
        ions: List[_IonChoice],
        opt_ion: Optional[_IonChoice] = _IonChoice.HI,
    ) -> Dict[str, object]:
        assert isinstance(ion, _IonChoice)
        assert all(isinstance(i, _IonChoice) for i in ions)
        assert opt_ion is None or isinstance(opt_ion, _IonChoice)
        return {
            "choice": choice,
            "ion_name": ion.name,
            "ions": [i.name for i in ions],
            "opt_ion": opt_ion.name if opt_ion is not None else None,
        }

    spec = reg.get("mixed_tool")
    assert spec is not None
    assert spec.input_schema["properties"]["ion"]["description"] == "Target ion species"
    assert spec.input_schema["properties"]["ion"]["enum"] == ["OVI", "CIV", "HI"]
    assert spec.input_schema["properties"]["opt_ion"]["default"] == "HI"

    # Valid call coerces Enum values to actual Enum members
    out = reg.call("mixed_tool", {"choice": 1, "ion": "OVI", "ions": ["CIV", "HI"]})
    assert out == {"choice": 1, "ion_name": "OVI", "ions": ["CIV", "HI"], "opt_ion": "HI"}

    # bool True must NOT match Literal[1, "a"]
    with pytest.raises(ToolValidationError, match="must be one of"):
        reg.call("mixed_tool", {"choice": True, "ion": "OVI", "ions": ["HI"]})


def test_stringified_annotation_fallback_with_unresolvable_return() -> None:
    reg = ToolRegistry()

    # Unresolvable return annotation forces get_type_hints() to fail;
    # per-parameter resolution must still resolve x: int and label: Optional[str].
    @halosight_tool(registry=reg)
    def partial_hints(x: int, label: Optional[str] = None) -> "NonExistentReturnType":  # type: ignore[name-defined]  # noqa: F821
        return {"x": x, "label": label}

    spec = reg.get("partial_hints")
    assert spec is not None
    assert spec.input_schema["properties"]["x"] == {"type": "integer"}
    assert "anyOf" in spec.input_schema["properties"]["label"]
    with pytest.raises(ToolValidationError, match="integer"):
        reg.call("partial_hints", {"x": "not-an-int"})


def test_executor_cleanup_on_exception_and_timeout_bounds(monkeypatch: pytest.MonkeyPatch) -> None:
    import concurrent.futures

    reg = ToolRegistry()
    shutdown_calls: List[bool] = []
    real_executor = concurrent.futures.ThreadPoolExecutor

    class _TrackingExecutor(real_executor):
        def shutdown(self, wait: bool = True, *, cancel_futures: bool = False) -> None:
            shutdown_calls.append(cancel_futures)
            super().shutdown(wait=wait, cancel_futures=cancel_futures)

    monkeypatch.setattr(concurrent.futures, "ThreadPoolExecutor", _TrackingExecutor)

    @halosight_tool(registry=reg)
    def failing_tool() -> dict:
        raise ValueError("boom")

    with pytest.raises(ValueError, match="boom"):
        reg.call("failing_tool")

    # Executor must have been shut down even though the tool raised a normal exception
    assert len(shutdown_calls) == 1

    # Non-finite or out-of-range timeout_s rejected in invoke() and registration
    with pytest.raises(ToolValidationError, match="finite"):
        reg.call("failing_tool", timeout_s=float("nan"))
    with pytest.raises(ToolValidationError, match="finite"):
        reg.call("failing_tool", timeout_s=float("inf"))
    with pytest.raises(ToolValidationError, match="finite"):
        reg.call("failing_tool", timeout_s=9999.0)
    with pytest.raises(ToolRegistrationError, match="timeout_s"):
        @halosight_tool(timeout_s=float("nan"), registry=reg)
        def bad_nan_timeout() -> dict:
            return {}


def test_wave72c_set_frozenset_coercion_and_py_typed_marker() -> None:
    from pathlib import Path
    import cgs_client

    assert (Path(cgs_client.__file__).resolve().parent / "py.typed").is_file()

    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def collect_sets(nums: set[int], tags: frozenset[str]) -> dict:
        """Accept set and frozenset parameters and verify their runtime types."""
        assert isinstance(nums, set)
        assert isinstance(tags, frozenset)
        return {"nums": sorted(nums), "tags": sorted(tags)}

    res = reg.call("collect_sets", {"nums": [3, 1, 2, 1], "tags": ["b", "a", "b"]})
    assert res == {"nums": [1, 2, 3], "tags": ["a", "b"]}


def test_r12_sequence_mapping_schema_validation_and_coercion() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def seq_map_tool(
        t_seq: TypingSequence[int],
        abc_seq: cabc.Sequence[_IonChoice],
        t_map: TypingMapping[str, float],
        abc_map: cabc.Mapping[str, _IonChoice],
        either: Union[int, TypingSequence[int]],
        bare_seq: TypingSequence,  # type: ignore[type-arg]
        bare_map: cabc.Mapping,  # type: ignore[type-arg]
    ) -> Dict[str, object]:
        return {
            "t_seq": list(t_seq),
            "abc_seq": [i.name for i in abc_seq],
            "t_map": dict(t_map),
            "abc_map": {k: v.name for k, v in abc_map.items()},
            "either": either if isinstance(either, int) else list(either),
            "bare_seq": list(bare_seq),
            "bare_map": dict(bare_map),
        }

    spec = reg.get("seq_map_tool")
    assert spec is not None
    props = spec.input_schema["properties"]
    assert props["t_seq"] == {"type": "array", "items": {"type": "integer"}}
    assert props["abc_seq"] == {"type": "array", "items": {"enum": ["OVI", "CIV", "HI"], "type": "string"}}
    assert props["t_map"] == {"type": "object", "additionalProperties": {"type": "number"}}
    assert props["abc_map"] == {
        "type": "object",
        "additionalProperties": {"enum": ["OVI", "CIV", "HI"], "type": "string"},
    }
    assert props["either"] == {
        "anyOf": [{"type": "integer"}, {"type": "array", "items": {"type": "integer"}}]
    }
    assert props["bare_seq"] == {"type": "array"}
    assert props["bare_map"] == {"type": "object"}

    out = reg.call(
        "seq_map_tool",
        {
            "t_seq": [1, 2, 3],
            "abc_seq": ["OVI", "HI"],
            "t_map": {"z": 0.25},
            "abc_map": {"primary": "CIV"},
            "either": [4, 5],
            "bare_seq": ["a", 1],
            "bare_map": {"k": "v"},
        },
    )
    assert out["abc_seq"] == ["OVI", "HI"]
    assert out["abc_map"] == {"primary": "CIV"}
    assert out["either"] == [4, 5]

    with pytest.raises(ToolValidationError):
        reg.call(
            "seq_map_tool",
            {
                "t_seq": ["bad"],
                "abc_seq": ["OVI"],
                "t_map": {"z": 0.25},
                "abc_map": {"p": "HI"},
                "either": 1,
                "bare_seq": [],
                "bare_map": {},
            },
        )
    with pytest.raises(ToolValidationError):
        reg.call(
            "seq_map_tool",
            {
                "t_seq": [1],
                "abc_seq": ["OVI"],
                "t_map": {"z": "not-a-float"},
                "abc_map": {"p": "HI"},
                "either": 1,
                "bare_seq": [],
                "bare_map": {},
            },
        )
    with pytest.raises(ToolValidationError):
        reg.call(
            "seq_map_tool",
            {
                "t_seq": [1],
                "abc_seq": ["OVI"],
                "t_map": {"z": 1.0},
                "abc_map": {"p": "HI"},
                "either": "invalid-union-value",
                "bare_seq": [],
                "bare_map": {},
            },
        )
    with pytest.raises(ToolValidationError):
        reg.call(
            "seq_map_tool",
            {
                "t_seq": [1],
                "abc_seq": ["OVI"],
                "t_map": {"z": 1.0},
                "abc_map": {"p": "HI"},
                "either": ["bad-item"],
                "bare_seq": [],
                "bare_map": {},
            },
        )


def test_r12_annotated_union_container_coercion_and_empty_name_rejected() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def annotated_union_tool(
        pair: Optional[Annotated[Tuple[int, _IonChoice], "Optional tuple with enum"]] = None,
        ions: Optional[Annotated[List[_IonChoice], "Optional ion list"]] = None,
        ion_set: Optional[Annotated[Set[_IonChoice], "Optional ion set"]] = None,
        ion_map: Optional[Annotated[Dict[str, _IonChoice], "Optional ion mapping"]] = None,
    ) -> Dict[str, object]:
        assert pair is None or (isinstance(pair, tuple) and isinstance(pair[1], _IonChoice))
        assert ions is None or all(isinstance(i, _IonChoice) for i in ions)
        assert ion_set is None or (isinstance(ion_set, set) and all(isinstance(i, _IonChoice) for i in ion_set))
        assert ion_map is None or all(isinstance(v, _IonChoice) for v in ion_map.values())
        return {
            "pair": [pair[0], pair[1].name] if pair is not None else None,
            "ions": [i.name for i in ions] if ions is not None else None,
            "ion_set": sorted(i.name for i in ion_set) if ion_set is not None else None,
            "ion_map": {k: v.name for k, v in ion_map.items()} if ion_map is not None else None,
        }

    out = reg.call(
        "annotated_union_tool",
        {
            "pair": [7, "OVI"],
            "ions": ["CIV", "HI"],
            "ion_set": ["HI", "OVI", "HI"],
            "ion_map": {"a": "CIV"},
        },
    )
    assert out == {
        "pair": [7, "OVI"],
        "ions": ["CIV", "HI"],
        "ion_set": ["HI", "OVI"],
        "ion_map": {"a": "CIV"},
    }

    with pytest.raises(ToolRegistrationError):
        @halosight_tool(name="", registry=reg)
        def empty_name_tool() -> dict:
            return {}

    with pytest.raises(ToolRegistrationError):
        @halosight_tool(name="   ", registry=reg)
        def blank_name_tool() -> dict:
            return {}


def test_r12_pep604_union_string_annotations_work_on_all_pythons() -> None:
    reg = ToolRegistry()

    @halosight_tool(registry=reg)
    def pep604_tool(x: "int | str", ions: "list[_IonChoice] | None" = None) -> dict:
        return {
            "x": x,
            "ions": [i.name for i in ions] if ions is not None else None,
        }

    spec = reg.get("pep604_tool")
    assert spec is not None
    assert spec.input_schema["properties"]["x"] == {"anyOf": [{"type": "integer"}, {"type": "string"}]}
    assert reg.call("pep604_tool", {"x": 5, "ions": ["OVI"]}) == {"x": 5, "ions": ["OVI"]}
    with pytest.raises(ToolValidationError):
        reg.call("pep604_tool", {"x": 3.5})
