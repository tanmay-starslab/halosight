"""Shared HDF5 attribute-decoding and strict JSON sanitization helpers for HaloSight bridges."""

from __future__ import annotations

import math
from typing import Any


def _decode_scalar_str(val: Any, *, errors: str = "ignore") -> str:
    """Decode a bytes/NumPy-scalar/string HDF5 attribute value to a Python str."""
    if isinstance(val, (bytes, bytearray)):
        return val.decode("utf-8", errors=errors)
    if not isinstance(val, (str, bytes, bytearray)):
        try:
            item_fn = getattr(val, "item", None)
        except Exception:
            item_fn = None
        if callable(item_fn):
            try:
                item = item_fn()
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
        or isinstance(val_or_attrs, (str, bytes, bytearray))
        or not hasattr(val_or_attrs, "__contains__")
    ):
        return default
    try:
        if key not in val_or_attrs:
            return default
        return _decode_scalar_str(val_or_attrs[key], errors="replace").strip()
    except Exception:
        return default


def _parse_finite_float(val: Any, default: float | None) -> float | None:
    try:
        if isinstance(val, (dict, set, frozenset)):
            return default
        ravel_fn = getattr(val, "ravel", None)
        if callable(ravel_fn):
            flat = ravel_fn()
            if len(flat) == 0:
                return default
            val = flat[0]
        elif hasattr(val, "__len__") and not (
            isinstance(val, (str, bytes, bytearray))
            or (isinstance(val, memoryview) and val.format in ("B", "b", "c"))
        ):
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
            or isinstance(val_or_attrs, (str, bytes, bytearray))
            or not hasattr(val_or_attrs, "__contains__")
        ):
            return default
        try:
            if key not in val_or_attrs:
                return default
            val = val_or_attrs[key]
        except Exception:
            return default
        return _parse_finite_float(val, default)
    return _parse_finite_float(val_or_attrs, key_or_default)


_MAX_JSON_DEPTH = 64


def _sanitize_json_inner(obj: Any, seen: set[int], depth: int) -> Any:
    if depth > _MAX_JSON_DEPTH:
        return None
    if obj is None or isinstance(obj, (bool, int, str)):
        return obj
    if isinstance(obj, (bytes, bytearray)):
        return obj.decode("utf-8", errors="replace")
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        obj_id = id(obj)
        if obj_id in seen:
            return None
        seen.add(obj_id)
        try:
            return {str(k): _sanitize_json_inner(v, seen, depth + 1) for k, v in obj.items()}
        finally:
            seen.discard(obj_id)
    if isinstance(obj, (list, tuple)):
        obj_id = id(obj)
        if obj_id in seen:
            return None
        seen.add(obj_id)
        try:
            return [_sanitize_json_inner(item, seen, depth + 1) for item in obj]
        finally:
            seen.discard(obj_id)
    try:
        tolist_fn = getattr(obj, "tolist", None)
    except AttributeError:
        tolist_fn = None
    except Exception:
        return None
    if callable(tolist_fn) and not isinstance(obj, (bytes, bytearray)):
        try:
            converted = tolist_fn()
        except Exception:
            return None
        if converted is obj:
            return None
        return _sanitize_json_inner(converted, seen, depth + 1)
    try:
        item_fn = getattr(obj, "item", None)
    except AttributeError:
        item_fn = None
    except Exception:
        return None
    if callable(item_fn):
        try:
            converted = item_fn()
        except Exception:
            return None
        if converted is obj:
            return None
        return _sanitize_json_inner(converted, seen, depth + 1)
    return obj


def _sanitize_json(obj: Any) -> Any:
    """Recursively sanitize floats and NumPy values so strict JSON (`allow_nan=False`) always succeeds.

    Non-finite float scalars (`NaN`, `+Inf`, `-Inf`) are converted to `None` (`null` in JSON);
    NumPy scalars/arrays are converted to native Python types without requiring a top-level numpy import.
    Cyclic or excessively nested containers are collapsed to `None`.
    """
    return _sanitize_json_inner(obj, set(), 0)
