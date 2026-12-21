"""Shared HDF5 attribute-decoding and strict JSON sanitization helpers for HaloSight bridges."""

from __future__ import annotations

import math
from typing import Any


def _decode_scalar_str(val: Any, *, errors: str = "ignore") -> str:
    """Decode a bytes/NumPy-scalar/string HDF5 attribute value to a Python str."""
    if isinstance(val, (bytes, bytearray)):
        return val.decode("utf-8", errors=errors)
    if hasattr(val, "item") and not isinstance(val, (str, bytes, bytearray)):
        try:
            item = val.item()
            if isinstance(item, (bytes, bytearray)):
                return item.decode("utf-8", errors=errors)
            return str(item)
        except Exception:
            pass
    return str(val)


def _attr_str(val_or_attrs: Any, key: str | None = None, default: str = "") -> str:
    """Decode an HDF5 attribute to str.

    Supports both:
      - `_attr_str(val)` -> decoded string value
      - `_attr_str(attrs, key, default="")` -> lookup `attrs[key]`, decode, and strip
    """
    if key is None:
        return _decode_scalar_str(val_or_attrs, errors="ignore")
    if (
        val_or_attrs is None
        or not hasattr(val_or_attrs, "__contains__")
        or key not in val_or_attrs
    ):
        return default
    try:
        return _decode_scalar_str(val_or_attrs[key], errors="replace").strip()
    except Exception:
        return default


def _parse_finite_float(val: Any, default: float | None) -> float | None:
    try:
        if hasattr(val, "ravel") and callable(val.ravel):
            flat = val.ravel()
            if len(flat) == 0:
                return default
            val = flat[0]
        elif hasattr(val, "__len__") and not isinstance(val, (str, bytes, bytearray)):
            if len(val) == 0:
                return default
            val = val[0]
        f = float(val)
        return f if math.isfinite(f) else default
    except Exception:
        return default


def _attr_float(
    val_or_attrs: Any,
    key_or_default: Any = None,
    default: float | None = None,
) -> float | None:
    """Parse an HDF5 attribute as a finite float.

    Supports both:
      - `_attr_float(val, default)` -> parse `val` directly with fallback `default`
      - `_attr_float(attrs, key, default=None)` -> lookup `attrs[key]` with fallback `default`
    """
    if isinstance(key_or_default, str):
        key = key_or_default
        if (
            val_or_attrs is None
            or not hasattr(val_or_attrs, "__contains__")
            or key not in val_or_attrs
        ):
            return default
        return _parse_finite_float(val_or_attrs[key], default)
    return _parse_finite_float(val_or_attrs, key_or_default)


def _sanitize_json(obj: Any) -> Any:
    """Recursively sanitize floats and NumPy values so strict JSON (`allow_nan=False`) always succeeds.

    Non-finite float scalars (`NaN`, `+Inf`, `-Inf`) are converted to `None` (`null` in JSON);
    NumPy scalars/arrays are converted to native Python types without requiring a top-level numpy import.
    """
    if obj is None or isinstance(obj, (bool, int, str)):
        return obj
    if isinstance(obj, (bytes, bytearray)):
        return obj.decode("utf-8", errors="replace")
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {str(k): _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_json(item) for item in obj]
    if hasattr(obj, "tolist") and not isinstance(obj, (bytes, bytearray)):
        return _sanitize_json(obj.tolist())
    if hasattr(obj, "item") and callable(obj.item):
        return _sanitize_json(obj.item())
    return obj
