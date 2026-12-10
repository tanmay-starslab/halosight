"""User Python Tools SDK for HaloSight (Agentic Workbench Phase C).

Allows astronomers to author custom Python tools in ~10 lines of code using the
``@halosight_tool`` decorator, automatically generating JSON Schema (``inputSchema``)
from Python type annotations and docstrings, enforcing bounded execution timeouts
and strict JSON-serializable outputs, and registering tools into a ``ToolRegistry``
for opt-in discovery by ``scripts/cgs_mcp_server.py``.

Zero external dependencies: Python 3.9+ stdlib only.
"""

from __future__ import annotations

import ast
import builtins
import collections.abc
import concurrent.futures
import enum
import importlib
import inspect
import json
import math
import numbers
import re
import threading
import types
import typing
from dataclasses import dataclass, field
from typing import (
    Annotated,
    Any,
    Callable,
    Dict,
    Iterable,
    List,
    Literal,
    Mapping,
    Optional,
    Sequence,
    Tuple,
    TypeVar,
    Union,
    get_args,
    get_origin,
    get_type_hints,
    overload,
)

DEFAULT_TOOL_TIMEOUT_S = 10.0
MAX_TOOL_TIMEOUT_S = 300.0
DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024  # 1 MiB cap on serialized JSON output
MAX_CONCURRENT_TOOL_CALLS = 16
RESERVED_PARAM_NAMES = frozenset({"confirmed"})

_EXECUTION_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT_TOOL_CALLS)

_TOOL_NAME_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")
_MODULE_NAME_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*$")

# Physical constants (CGS / SI) for built-in astrophysics helper tools
_G_SI = 6.67430e-11  # m^3 kg^-1 s^-2
_MSUN_KG = 1.98847e30  # kg
_MPC_M = 3.085677581491367e22  # m
_KPC_M = 3.085677581491367e19  # m
_M_PROTON_KG = 1.67262192369e-27  # kg
_K_BOLTZMANN_SI = 1.380649e-23  # J K^-1
# Linear curve-of-growth constant: (m_e * c^2) / (pi * e^2) * 10^8 [cm^-2 * Angstrom]
_LINEAR_COG_CONST = 1.1295830e20

F = TypeVar("F", bound=Callable[..., Any])


class ToolError(RuntimeError):
    """Base error raised by the HaloSight User Python Tools SDK."""


class ToolRegistrationError(ToolError):
    """Raised when a tool definition or registration is invalid."""


class ToolValidationError(ToolError):
    """Raised when tool arguments fail schema or signature validation."""


class ToolTimeoutError(ToolError):
    """Raised when a tool exceeds its bounded execution timeout."""


class ToolSerializationError(ToolError):
    """Raised when a tool returns non-JSON-serializable or oversized output."""


def _validate_tool_name(name: str) -> str:
    if not isinstance(name, str):
        raise ToolRegistrationError(f"Invalid tool name {name!r}: expected a string.")
    cleaned = name.strip()
    if not _TOOL_NAME_RE.match(cleaned):
        raise ToolRegistrationError(
            f"Invalid tool name {name!r}: must start with a letter and contain only "
            "ASCII letters, digits, '_' or '-' (max 64 chars)."
        )
    return cleaned


def _validate_module_name(module_name: str) -> str:
    cleaned = module_name.strip()
    if not _MODULE_NAME_RE.match(cleaned):
        raise ValueError(
            f"Invalid Python module path {module_name!r}: expected dotted identifier "
            "(e.g. 'cgs_client.tools' or 'my_pkg.astro_tools')."
        )
    return cleaned


def _parse_docstring(doc: Optional[str]) -> Tuple[str, Dict[str, str]]:
    """Extract summary description and per-parameter descriptions from a docstring.

    Supports Google-style (``Args:`` / ``Parameters:``), NumPy-style
    (``Parameters\\n----------``), and Sphinx/reST-style (``:param name:``).
    """
    if not doc:
        return "", {}

    cleaned = inspect.cleandoc(doc)
    lines = cleaned.splitlines()

    # 1. Summary paragraph (up to first blank line or section header)
    summary_lines: List[str] = []
    section_headers = {
        "args:",
        "arguments:",
        "parameters:",
        "parameters",
        "returns:",
        "returns",
        "raises:",
        "raises",
        "examples:",
        "examples",
    }
    for line in lines:
        stripped = line.strip()
        if not stripped:
            if summary_lines:
                break
            continue
        if stripped.lower() in section_headers or stripped.startswith(":param "):
            break
        summary_lines.append(stripped)
    summary = " ".join(summary_lines).strip()

    param_docs: Dict[str, str] = {}

    # 2. Sphinx/reST :param name: description
    sphinx_re = re.compile(r"^:param\s+(?:[\w\[\], |.]+\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.+)$")
    for line in lines:
        m = sphinx_re.match(line.strip())
        if m:
            param_docs[m.group(1)] = m.group(2).strip()

    # 3. Google-style Args:/Parameters: block
    google_header_re = re.compile(r"^(?:Args|Arguments|Parameters)\s*:\s*$")
    google_param_re = re.compile(r"^\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*\([^)]*\))?\s*:\s*(.*)$")
    in_google = False
    current_param: Optional[str] = None
    for line in lines:
        if google_header_re.match(line.strip()):
            in_google = True
            current_param = None
            continue
        if in_google:
            if line and not line[0].isspace():
                in_google = False
                current_param = None
                continue
            m = google_param_re.match(line)
            if m:
                current_param = m.group(1)
                desc = m.group(2).strip()
                if desc:
                    param_docs[current_param] = desc
                else:
                    param_docs.setdefault(current_param, "")
            elif current_param and line.strip():
                existing = param_docs.get(current_param, "")
                param_docs[current_param] = f"{existing} {line.strip()}".strip()

    # 4. NumPy-style Parameters\n----------
    for idx in range(len(lines) - 1):
        if lines[idx].strip() == "Parameters" and re.match(r"^-{3,}$", lines[idx + 1].strip()):
            j = idx + 2
            np_param: Optional[str] = None
            while j < len(lines):
                ln = lines[j]
                if ln.strip() and not ln[0].isspace():
                    if j + 1 < len(lines) and re.match(r"^-{3,}$", lines[j + 1].strip()):
                        break
                    if ":" in ln:
                        np_param = ln.split(":", 1)[0].strip()
                    else:
                        np_param = ln.strip()
                    param_docs.setdefault(np_param, "")
                elif np_param and ln.strip():
                    existing = param_docs.get(np_param, "")
                    param_docs[np_param] = f"{existing} {ln.strip()}".strip()
                j += 1
            break

    return summary, {k: v for k, v in param_docs.items() if v}


def _is_union_type(origin: Any) -> bool:
    if origin is Union:
        return True
    union_type = getattr(types, "UnionType", None)
    return union_type is not None and origin is union_type


_SEQUENCE_ORIGINS = (list, tuple, set, frozenset, collections.abc.Sequence, Sequence)
_LIST_SEQUENCE_ORIGINS = (list, collections.abc.Sequence, Sequence)
_MAPPING_ORIGINS = (dict, collections.abc.Mapping, Mapping)

_BASIC_STRING_ANNOTATIONS: Dict[str, Any] = {
    "None": type(None),
    "NoneType": type(None),
    "bool": bool,
    "int": int,
    "float": float,
    "str": str,
    "list": list,
    "tuple": tuple,
    "set": set,
    "frozenset": frozenset,
    "dict": dict,
    "Sequence": collections.abc.Sequence,
    "Mapping": collections.abc.Mapping,
    "Any": Any,
}


def _unwrap_annotated(annotation: Any) -> Any:
    """Strip any outer ``Annotated[T, ...]`` wrappers to reveal the underlying type."""
    while get_origin(annotation) is Annotated:
        args = get_args(annotation)
        if not args:
            break
        annotation = args[0]
    return annotation


class _Pep604UnionTransformer(ast.NodeTransformer):
    """Rewrite PEP 604 ``X | Y`` type expressions to ``__cgs_union__[X, Y]`` for Python 3.9."""

    def visit_BinOp(self, node: ast.BinOp) -> ast.AST:
        self.generic_visit(node)
        if isinstance(node.op, ast.BitOr):
            return ast.Subscript(
                value=ast.Name(id="__cgs_union__", ctx=ast.Load()),
                slice=ast.Tuple(elts=[node.left, node.right], ctx=ast.Load()),
                ctx=ast.Load(),
            )
        return node


def _python_type_to_json_schema(annotation: Any) -> Dict[str, Any]:
    """Convert a Python type annotation into a JSON Schema fragment."""
    if annotation is inspect.Parameter.empty or annotation is Any:
        return {}

    if isinstance(annotation, str):
        stripped = annotation.strip()
        if stripped in _BASIC_STRING_ANNOTATIONS:
            return _python_type_to_json_schema(_BASIC_STRING_ANNOTATIONS[stripped])
        return {}

    if annotation is type(None):
        return {"type": "null"}
    if annotation is bool:
        return {"type": "boolean"}
    if annotation is int:
        return {"type": "integer"}
    if annotation is float:
        return {"type": "number"}
    if annotation is str:
        return {"type": "string"}
    if annotation in _SEQUENCE_ORIGINS:
        return {"type": "array"}
    if annotation in _MAPPING_ORIGINS:
        return {"type": "object"}

    if isinstance(annotation, type) and issubclass(annotation, enum.Enum):
        values = [member.value for member in annotation]
        schema: Dict[str, Any] = {"enum": values}
        if values and all(isinstance(v, str) for v in values):
            schema["type"] = "string"
        elif values and all(isinstance(v, bool) for v in values):
            schema["type"] = "boolean"
        elif values and all(isinstance(v, int) and not isinstance(v, bool) for v in values):
            schema["type"] = "integer"
        elif values and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in values):
            schema["type"] = "number"
        return schema

    origin = get_origin(annotation)
    args = get_args(annotation)

    if origin is Annotated and args:
        base_schema = _python_type_to_json_schema(args[0])
        if "description" not in base_schema:
            for meta in args[1:]:
                if isinstance(meta, str) and meta.strip():
                    base_schema = dict(base_schema)
                    base_schema["description"] = meta.strip()
                    break
        return base_schema

    if origin is Literal:
        values = list(args)
        schema = {"enum": values}
        if values and all(isinstance(v, str) for v in values):
            schema["type"] = "string"
        elif values and all(isinstance(v, bool) for v in values):
            schema["type"] = "boolean"
        elif values and all(isinstance(v, int) and not isinstance(v, bool) for v in values):
            schema["type"] = "integer"
        elif values and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in values):
            schema["type"] = "number"
        return schema

    if _is_union_type(origin):
        sub_schemas = [_python_type_to_json_schema(a) for a in args]
        # Deduplicate preserving order
        unique: List[Dict[str, Any]] = []
        for s in sub_schemas:
            if s not in unique:
                unique.append(s)
        if len(unique) == 1:
            return unique[0]
        return {"anyOf": unique}

    if origin in _SEQUENCE_ORIGINS:
        if args:
            if origin is tuple and args == ((),):
                return {"type": "array", "minItems": 0, "maxItems": 0}
            if origin is tuple and len(args) == 2 and args[1] is Ellipsis:
                return {"type": "array", "items": _python_type_to_json_schema(args[0])}
            if origin is tuple and len(args) >= 1 and args[-1] is not Ellipsis:
                return {
                    "type": "array",
                    "prefixItems": [_python_type_to_json_schema(a) for a in args],
                    "minItems": len(args),
                    "maxItems": len(args),
                }
            return {"type": "array", "items": _python_type_to_json_schema(args[0])}
        return {"type": "array"}

    if origin in _MAPPING_ORIGINS:
        if len(args) == 2:
            val_schema = _python_type_to_json_schema(args[1])
            if val_schema:
                return {"type": "object", "additionalProperties": val_schema}
        return {"type": "object"}

    return {}


def _is_json_serializable_scalar_or_container(value: Any) -> bool:
    try:
        json.dumps(value, allow_nan=False)
        return True
    except (TypeError, ValueError):
        return False


def _eval_annotation_expr(raw_ann: str, eval_ns: Dict[str, Any], localns: Dict[str, Any], depth: int = 0) -> Any:
    if depth > 2:
        return raw_ann
    try:
        val = eval(raw_ann, eval_ns, localns)  # noqa: S307
    except TypeError:
        if "|" in raw_ann:
            try:
                tree = ast.parse(raw_ann, mode="eval")
                transformed = ast.fix_missing_locations(_Pep604UnionTransformer().visit(tree))
                code_obj = compile(transformed, "<annotation>", "eval")
                val = eval(code_obj, eval_ns, localns)  # noqa: S307
            except Exception:  # noqa: BLE001
                return raw_ann
        else:
            return raw_ann
    except Exception:  # noqa: BLE001
        return raw_ann
    if isinstance(val, str):
        return _eval_annotation_expr(val, eval_ns, localns, depth + 1)
    return val


def _resolve_type_hints(func: Callable[..., Any]) -> Dict[str, Any]:
    """Resolve parameter type hints, supporting ``Annotated``, closures, and partial fallback."""
    localns: Dict[str, Any] = {}
    closure = getattr(func, "__closure__", None)
    code = getattr(func, "__code__", None)
    if closure and code:
        for var_name, cell in zip(code.co_freevars, closure):
            try:
                localns[var_name] = cell.cell_contents
            except ValueError:
                pass

    try:
        return get_type_hints(func, localns=localns or None, include_extras=True)
    except Exception:  # noqa: BLE001
        pass

    raw_annotations = dict(getattr(func, "__annotations__", {}) or {})
    if not raw_annotations:
        return {}

    eval_ns: Dict[str, Any] = {}
    eval_ns.update(vars(builtins))
    for attr in dir(typing):
        if not attr.startswith("_"):
            eval_ns[attr] = getattr(typing, attr)
    eval_ns["__cgs_union__"] = Union
    func_globals = getattr(func, "__globals__", None)
    if isinstance(func_globals, dict):
        eval_ns.update(func_globals)

    resolved: Dict[str, Any] = {}
    for param_name, raw_ann in raw_annotations.items():
        if param_name == "return":
            continue
        if isinstance(raw_ann, str):
            resolved[param_name] = _eval_annotation_expr(raw_ann, eval_ns, localns)
        else:
            resolved[param_name] = raw_ann
    return resolved


def _build_input_schema(func: Callable[..., Any]) -> Tuple[Dict[str, Any], str, Dict[str, Any]]:
    """Introspect ``func`` signature, type annotations, and docstring into JSON Schema."""
    sig = inspect.signature(func)
    hints = _resolve_type_hints(func)

    summary, param_docs = _parse_docstring(func.__doc__)

    properties: Dict[str, Any] = {}
    required: List[str] = []
    param_types: Dict[str, Any] = {}
    allow_additional = False

    for param_name, param in sig.parameters.items():
        if param.kind == inspect.Parameter.POSITIONAL_ONLY:
            raise ToolRegistrationError(
                f"Tool '{func.__name__}' cannot use positional-only parameter '{param_name}'; "
                "MCP tool calls require named JSON object parameters."
            )
        if param.kind == inspect.Parameter.VAR_POSITIONAL:
            raise ToolRegistrationError(
                f"Tool '{func.__name__}' cannot use *args ({param_name}); "
                "MCP tool calls require named JSON object parameters."
            )
        if param.kind == inspect.Parameter.VAR_KEYWORD:
            allow_additional = True
            continue
        if param_name in RESERVED_PARAM_NAMES:
            raise ToolRegistrationError(
                f"Tool '{func.__name__}' cannot declare reserved parameter '{param_name}'; "
                "'confirmed' is reserved for MCP policy confirmation metadata."
            )

        ann = hints.get(param_name, param.annotation)
        if ann is not inspect.Parameter.empty:
            param_types[param_name] = ann
        prop_schema = _python_type_to_json_schema(ann)
        if param_name in param_docs:
            prop_schema["description"] = param_docs[param_name]
        if param.default is inspect.Parameter.empty:
            required.append(param_name)
        else:
            default_val = param.default.value if isinstance(param.default, enum.Enum) else param.default
            if _is_json_serializable_scalar_or_container(default_val):
                prop_schema["default"] = default_val

        properties[param_name] = prop_schema

    schema: Dict[str, Any] = {
        "type": "object",
        "properties": properties,
        "additionalProperties": allow_additional,
    }
    if required:
        schema["required"] = required
    return schema, summary, param_types


def _enum_contains(allowed: Sequence[Any], value: Any) -> bool:
    """Membership test for JSON Schema ``enum`` that prevents ``bool``/``int`` confusion."""
    for item in allowed:
        if isinstance(item, bool) != isinstance(value, bool):
            continue
        if value == item:
            return True
    return False


def _coerce_value_for_annotation(value: Any, annotation: Any) -> Any:
    """Coerce a validated JSON argument into Python runtime types (e.g., ``Enum`` members, ``tuple``)."""
    if annotation is inspect.Parameter.empty or annotation is Any or isinstance(annotation, str):
        return value

    origin = get_origin(annotation)
    args = get_args(annotation)

    if origin is Annotated and args:
        return _coerce_value_for_annotation(value, args[0])

    if isinstance(annotation, type) and issubclass(annotation, enum.Enum):
        if isinstance(value, annotation):
            return value
        for member in annotation:
            if isinstance(member.value, bool) == isinstance(value, bool) and member.value == value:
                return member
        return value

    if _is_union_type(origin):
        if value is None and type(None) in args:
            return None
        for branch in args:
            if branch is type(None):
                continue
            unwrapped = _unwrap_annotated(branch)
            if isinstance(unwrapped, type) and issubclass(unwrapped, enum.Enum):
                for member in unwrapped:
                    if isinstance(member.value, bool) == isinstance(value, bool) and member.value == value:
                        return member
        for branch in args:
            if branch is type(None):
                continue
            unwrapped = _unwrap_annotated(branch)
            branch_origin = get_origin(unwrapped)
            if branch_origin in _MAPPING_ORIGINS and isinstance(value, dict):
                return _coerce_value_for_annotation(value, unwrapped)
            if branch_origin in (list, collections.abc.Sequence, Sequence, tuple) and isinstance(value, (list, tuple)):
                return _coerce_value_for_annotation(value, unwrapped)
            if branch_origin in (set, frozenset) and isinstance(value, (list, tuple, set, frozenset)):
                return _coerce_value_for_annotation(value, unwrapped)
            if _is_union_type(branch_origin):
                coerced = _coerce_value_for_annotation(value, unwrapped)
                if coerced is not value:
                    return coerced
        return value

    if origin in _LIST_SEQUENCE_ORIGINS and args and isinstance(value, (list, tuple)):
        return [_coerce_value_for_annotation(item, args[0]) for item in value]

    if origin is set and args and isinstance(value, (list, tuple, set, frozenset)):
        return {_coerce_value_for_annotation(item, args[0]) for item in value}

    if origin is frozenset and args and isinstance(value, (list, tuple, set, frozenset)):
        return frozenset(_coerce_value_for_annotation(item, args[0]) for item in value)

    if origin is tuple and args and isinstance(value, (list, tuple)):
        if args == ((),):
            return ()
        if len(args) == 2 and args[1] is Ellipsis:
            return tuple(_coerce_value_for_annotation(item, args[0]) for item in value)
        return tuple(_coerce_value_for_annotation(item, item_ann) for item, item_ann in zip(value, args))

    if origin in _MAPPING_ORIGINS and len(args) == 2 and isinstance(value, dict):
        return {k: _coerce_value_for_annotation(v, args[1]) for k, v in value.items()}

    return value


def _validate_value_against_schema(name: str, value: Any, schema: Dict[str, Any]) -> None:
    """Validate a single argument value against the generated JSON Schema fragment."""
    if not schema:
        return

    if "anyOf" in schema:
        for branch in schema["anyOf"]:
            try:
                _validate_value_against_schema(name, value, branch)
                return
            except ToolValidationError:
                continue
        raise ToolValidationError(f"Argument '{name}' does not match any allowed type.")

    if "enum" in schema and not _enum_contains(schema["enum"], value):
        raise ToolValidationError(f"Argument '{name}' must be one of {schema['enum']!r}, got {value!r}.")

    expected_type = schema.get("type")
    if expected_type is None:
        return

    if expected_type == "null":
        if value is not None:
            raise ToolValidationError(f"Argument '{name}' must be null.")
    elif expected_type == "boolean":
        if not isinstance(value, bool):
            raise ToolValidationError(f"Argument '{name}' must be a boolean, got {type(value).__name__}.")
    elif expected_type == "integer":
        if not isinstance(value, int) or isinstance(value, bool):
            raise ToolValidationError(f"Argument '{name}' must be an integer, got {type(value).__name__}.")
    elif expected_type == "number":
        if not isinstance(value, (int, float)) or isinstance(value, bool):
            raise ToolValidationError(f"Argument '{name}' must be a number, got {type(value).__name__}.")
        if not math.isfinite(float(value)):
            raise ToolValidationError(f"Argument '{name}' must be finite, got {value!r}.")
    elif expected_type == "string":
        if not isinstance(value, str):
            raise ToolValidationError(f"Argument '{name}' must be a string, got {type(value).__name__}.")
    elif expected_type == "array":
        if not isinstance(value, (list, tuple)):
            raise ToolValidationError(f"Argument '{name}' must be an array, got {type(value).__name__}.")
        min_items = schema.get("minItems")
        if isinstance(min_items, int) and len(value) < min_items:
            raise ToolValidationError(
                f"Argument '{name}' must have at least {min_items} item(s), got {len(value)}."
            )
        max_items = schema.get("maxItems")
        if isinstance(max_items, int) and len(value) > max_items:
            raise ToolValidationError(
                f"Argument '{name}' must have at most {max_items} item(s), got {len(value)}."
            )
        prefix_items = schema.get("prefixItems")
        start_idx = 0
        if isinstance(prefix_items, list):
            for idx, item_schema in enumerate(prefix_items):
                if idx < len(value) and isinstance(item_schema, dict):
                    _validate_value_against_schema(f"{name}[{idx}]", value[idx], item_schema)
            start_idx = len(prefix_items)
        item_schema = schema.get("items")
        if isinstance(item_schema, dict):
            for idx in range(start_idx, len(value)):
                _validate_value_against_schema(f"{name}[{idx}]", value[idx], item_schema)
    elif expected_type == "object":
        if not isinstance(value, dict):
            raise ToolValidationError(f"Argument '{name}' must be an object, got {type(value).__name__}.")
        addl = schema.get("additionalProperties")
        if isinstance(addl, dict):
            for k, v in value.items():
                if not isinstance(k, str):
                    raise ToolValidationError(
                        f"Argument '{name}' keys must be strings, got {type(k).__name__}."
                    )
                _validate_value_against_schema(f"{name}.{k}", v, addl)


@dataclass(frozen=True)
class UserToolSpec:
    """Metadata, JSON Schema, and bounded execution wrapper for a user Python tool."""

    name: str
    description: str
    func: Callable[..., Any]
    input_schema: Dict[str, Any]
    read_only: bool = True
    requires_confirmation: bool = False
    timeout_s: float = DEFAULT_TOOL_TIMEOUT_S
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES
    module: str = field(default="")
    param_types: Dict[str, Any] = field(default_factory=dict)

    def to_manifest_spec(self) -> Dict[str, Any]:
        """Return a CGS ``/api/ai/tools``-compatible tool descriptor."""
        return {
            "name": self.name,
            "description": self.description,
            "read_only": self.read_only,
            "requires_confirmation": self.requires_confirmation,
            "executable": True,
            "source": "user_python_sdk",
            "input_schema": json.loads(json.dumps(self.input_schema)),
        }

    def to_mcp_tool(self, policy: str = "auto_readonly") -> Dict[str, Any]:
        """Return an MCP ``tools/list`` descriptor with policy-gated ``confirmed`` parameter."""
        schema = json.loads(json.dumps(self.input_schema))
        needs_confirm = (
            policy == "ask"
            or (policy == "auto_readonly" and (not self.read_only or self.requires_confirmation))
        )
        if needs_confirm:
            props = schema.setdefault("properties", {})
            props.setdefault(
                "confirmed",
                {
                    "type": "boolean",
                    "description": "Set to true to explicitly confirm execution when required by server policy.",
                },
            )
        return {
            "name": self.name,
            "description": self.description,
            "inputSchema": schema,
        }

    def validate_arguments(self, arguments: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        """Validate ``arguments`` against the tool's JSON Schema and coerce annotated types."""
        args = {} if arguments is None else arguments
        if not isinstance(args, dict):
            raise ToolValidationError("Tool arguments must be a JSON object (dict).")

        props: Dict[str, Any] = self.input_schema.get("properties", {})
        required: List[str] = self.input_schema.get("required", [])
        allow_additional = bool(self.input_schema.get("additionalProperties", False))

        missing = [req for req in required if req not in args]
        if missing:
            raise ToolValidationError(
                f"Tool '{self.name}' missing required argument(s): {', '.join(missing)}."
            )

        if not allow_additional:
            unexpected = [key for key in args if key not in props]
            if unexpected:
                raise ToolValidationError(
                    f"Tool '{self.name}' received unexpected argument(s): {', '.join(unexpected)}."
                )

        coerced: Dict[str, Any] = {}
        for key, val in args.items():
            if key in props:
                _validate_value_against_schema(key, val, props[key])
            ann = self.param_types.get(key, inspect.Parameter.empty)
            coerced[key] = _coerce_value_for_annotation(val, ann)

        return coerced

    def invoke(
        self,
        arguments: Optional[Dict[str, Any]] = None,
        *,
        timeout_s: Optional[float] = None,
    ) -> Any:
        """Validate arguments, execute with bounded timeout, and enforce JSON-serializable output."""
        validated = self.validate_arguments(arguments)
        if timeout_s is None:
            effective_timeout = float(self.timeout_s)
        else:
            if isinstance(timeout_s, bool) or not isinstance(timeout_s, (int, float)):
                raise ToolValidationError("timeout_s must be a finite positive number.")
            effective_timeout = float(timeout_s)
        if not math.isfinite(effective_timeout) or effective_timeout <= 0 or effective_timeout > MAX_TOOL_TIMEOUT_S:
            raise ToolValidationError(
                f"timeout_s must be finite and in (0, {MAX_TOOL_TIMEOUT_S}], got {effective_timeout!r}."
            )

        if not _EXECUTION_SEMAPHORE.acquire(blocking=False):
            raise ToolTimeoutError(
                f"Tool '{self.name}' rejected: maximum concurrent/in-flight tool executions "
                f"({MAX_CONCURRENT_TOOL_CALLS}) reached."
            )

        def _run_with_release() -> Any:
            try:
                return self.func(**validated)
            finally:
                _EXECUTION_SEMAPHORE.release()

        executor = concurrent.futures.ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix="halosight-tool",
        )
        submitted = False
        try:
            future = executor.submit(_run_with_release)
            submitted = True
            try:
                result = future.result(timeout=effective_timeout)
            except concurrent.futures.TimeoutError as exc:
                future.cancel()
                raise ToolTimeoutError(
                    f"Tool '{self.name}' timed out after {effective_timeout:.2f}s."
                ) from exc
        finally:
            if not submitted:
                _EXECUTION_SEMAPHORE.release()
            executor.shutdown(wait=False, cancel_futures=True)

        try:
            encoded = json.dumps(result, allow_nan=False).encode("utf-8")
        except (TypeError, ValueError) as exc:
            raise ToolSerializationError(
                f"Tool '{self.name}' returned non-JSON-serializable output: {exc}"
            ) from exc

        if len(encoded) > self.max_output_bytes:
            raise ToolSerializationError(
                f"Tool '{self.name}' output ({len(encoded)} bytes) exceeded "
                f"max_output_bytes ({self.max_output_bytes})."
            )

        return json.loads(encoded.decode("utf-8"))


class ToolRegistry:
    """Registry of user-authored HaloSight Python tools."""

    def __init__(self) -> None:
        self._tools: Dict[str, UserToolSpec] = {}
        self._lock = threading.RLock()

    def register(self, spec: UserToolSpec, *, replace: bool = False) -> UserToolSpec:
        with self._lock:
            if not replace and spec.name in self._tools:
                raise ToolRegistrationError(f"Tool '{spec.name}' is already registered.")
            self._tools[spec.name] = spec
            return spec

    def unregister(self, name: str) -> bool:
        with self._lock:
            return self._tools.pop(name, None) is not None

    def get(self, name: str) -> Optional[UserToolSpec]:
        with self._lock:
            return self._tools.get(name)

    def has(self, name: str) -> bool:
        with self._lock:
            return name in self._tools

    def list_tools(self) -> List[UserToolSpec]:
        with self._lock:
            return list(self._tools.values())

    def names(self) -> List[str]:
        with self._lock:
            return list(self._tools.keys())

    def to_manifest(self) -> List[Dict[str, Any]]:
        return [spec.to_manifest_spec() for spec in self.list_tools()]

    def to_mcp_tools(self, policy: str = "auto_readonly") -> List[Dict[str, Any]]:
        return [spec.to_mcp_tool(policy=policy) for spec in self.list_tools()]

    def call(
        self,
        name: str,
        arguments: Optional[Dict[str, Any]] = None,
        *,
        timeout_s: Optional[float] = None,
    ) -> Any:
        with self._lock:
            spec = self._tools.get(name)
        if spec is None:
            raise KeyError(f"Unknown user tool: '{name}'")
        return spec.invoke(arguments, timeout_s=timeout_s)

    def clear(self) -> None:
        with self._lock:
            self._tools.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._tools)

    def __contains__(self, name: object) -> bool:
        with self._lock:
            return isinstance(name, str) and name in self._tools


DEFAULT_REGISTRY = ToolRegistry()


@overload
def halosight_tool(
    func: F,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    read_only: bool = True,
    requires_confirmation: bool = False,
    timeout_s: float = DEFAULT_TOOL_TIMEOUT_S,
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES,
    registry: Optional[ToolRegistry] = None,
    replace: bool = False,
) -> F: ...


@overload
def halosight_tool(
    func: None = None,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    read_only: bool = True,
    requires_confirmation: bool = False,
    timeout_s: float = DEFAULT_TOOL_TIMEOUT_S,
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES,
    registry: Optional[ToolRegistry] = None,
    replace: bool = False,
) -> Callable[[F], F]: ...


def halosight_tool(
    func: Optional[F] = None,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    read_only: bool = True,
    requires_confirmation: bool = False,
    timeout_s: float = DEFAULT_TOOL_TIMEOUT_S,
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES,
    registry: Optional[ToolRegistry] = None,
    replace: bool = False,
) -> Union[F, Callable[[F], F]]:
    """Register a Python function as a HaloSight / MCP user tool.

    Introspects the function's type annotations and docstring to generate a JSON
    Schema (``inputSchema``), enforces bounded execution and JSON-serializable
    output, and registers the tool into ``registry`` (defaults to ``DEFAULT_REGISTRY``).
    """
    if isinstance(timeout_s, bool) or not isinstance(timeout_s, (int, float)):
        raise ToolRegistrationError(
            f"timeout_s must be finite and in (0, {MAX_TOOL_TIMEOUT_S}], got {timeout_s!r}."
        )
    timeout_f = float(timeout_s)
    if not math.isfinite(timeout_f) or timeout_f <= 0 or timeout_f > MAX_TOOL_TIMEOUT_S:
        raise ToolRegistrationError(
            f"timeout_s must be finite and in (0, {MAX_TOOL_TIMEOUT_S}], got {timeout_s!r}."
        )
    if isinstance(max_output_bytes, bool) or not isinstance(max_output_bytes, int) or max_output_bytes <= 0:
        raise ToolRegistrationError(f"max_output_bytes must be positive, got {max_output_bytes!r}.")

    def _decorator(target: F) -> F:
        if not callable(target):
            raise ToolRegistrationError("@halosight_tool must decorate a callable.")

        call_attr = (
            None
            if inspect.isfunction(target) or inspect.ismethod(target)
            else getattr(target, "__call__", None)
        )
        if (
            inspect.iscoroutinefunction(target)
            or inspect.isasyncgenfunction(target)
            or inspect.iscoroutinefunction(call_attr)
            or inspect.isasyncgenfunction(call_attr)
        ):
            raise ToolRegistrationError(
                f"Tool '{getattr(target, '__name__', type(target).__name__)}' cannot be an async function; "
                "define a synchronous function instead."
            )

        raw_name = getattr(target, "__name__", "") if name is None else name
        tool_name = _validate_tool_name(raw_name)
        input_schema, doc_summary, param_types = _build_input_schema(target)
        tool_desc = (description if description is not None else doc_summary).strip()

        spec = UserToolSpec(
            name=tool_name,
            description=tool_desc,
            func=target,
            input_schema=input_schema,
            read_only=bool(read_only),
            requires_confirmation=bool(requires_confirmation),
            timeout_s=timeout_f,
            max_output_bytes=int(max_output_bytes),
            module=str(getattr(target, "__module__", "")),
            param_types=param_types,
        )
        target_registry = DEFAULT_REGISTRY if registry is None else registry
        target_registry.register(spec, replace=replace)
        setattr(target, "__halosight_tool__", spec)
        return target

    if func is not None:
        return _decorator(func)
    return _decorator


def load_user_tools_module(
    module_spec: str,
    *,
    reserved_names: Optional[Iterable[str]] = None,
) -> ToolRegistry:
    """Safely import one or more opt-in Python modules and collect their ``@halosight_tool`` specs.

    ``module_spec`` may be a single dotted Python module path (e.g. ``cgs_client.tools``)
    or a comma-separated list of dotted module paths. Only tools defined in the
    explicitly requested module(s) (or exposed via a module-level ``TOOL_REGISTRY`` /
    ``REGISTRY``) are collected. Built-in server tool names in ``reserved_names`` cannot
    be shadowed.
    """
    registry = ToolRegistry()
    reserved = set(reserved_names or ())

    raw_modules = [part.strip() for part in module_spec.split(",") if part.strip()]
    if not raw_modules:
        return registry

    importlib.invalidate_caches()
    for raw_mod in raw_modules:
        mod_name = _validate_module_name(raw_mod)
        mod = importlib.import_module(mod_name)

        discovered: List[UserToolSpec] = []
        seen_names: set[str] = set()

        # 1. Explicit module-level ToolRegistry (TOOL_REGISTRY or REGISTRY)
        for attr_name in ("TOOL_REGISTRY", "REGISTRY"):
            candidate = getattr(mod, attr_name, None)
            if isinstance(candidate, ToolRegistry):
                for spec in candidate.list_tools():
                    if spec.name not in seen_names:
                        discovered.append(spec)
                        seen_names.add(spec.name)

        # 2. Functions decorated with @halosight_tool defined in this module
        for obj in vars(mod).values():
            tool_spec = getattr(obj, "__halosight_tool__", None)
            if isinstance(tool_spec, UserToolSpec) and tool_spec.module == mod.__name__:
                if tool_spec.name not in seen_names:
                    discovered.append(tool_spec)
                    seen_names.add(tool_spec.name)

        for spec in discovered:
            if spec.name in reserved:
                raise ToolRegistrationError(
                    f"User tool '{spec.name}' from module '{mod_name}' cannot shadow "
                    "a built-in HaloSight server tool."
                )
            registry.register(spec, replace=True)

    return registry


# ---------------------------------------------------------------------------
# Built-in example astrophysics user-tool wrappers (10-line astronomer demos)
# ---------------------------------------------------------------------------


_MIN_LOG10_MHALO_MSUN = -5.0
_MAX_LOG10_MHALO_MSUN = 25.0


def _require_finite(val: Any, name: str) -> float:
    if isinstance(val, bool) or not isinstance(val, numbers.Real):
        raise ValueError(f"{name} must be a finite number, got {val!r}")
    fval = float(val)
    if not math.isfinite(fval):
        raise ValueError(f"{name} must be finite, got {val!r}")
    return fval


@halosight_tool(
    name="compute_rest_wavelength",
    description="Convert an observed-frame wavelength (Angstroms) to rest-frame wavelength at redshift z.",
    read_only=True,
)
def compute_rest_wavelength(
    observed_wavelength_angstrom: float,
    redshift: float,
) -> Dict[str, float]:
    """Convert observed-frame wavelength to rest-frame wavelength.

    Args:
        observed_wavelength_angstrom: Observed wavelength in Angstroms (must be > 0).
        redshift: Cosmological or absorber redshift z (must be > -1).
    """
    observed_wavelength_angstrom = _require_finite(
        observed_wavelength_angstrom, "observed_wavelength_angstrom"
    )
    redshift = _require_finite(redshift, "redshift")
    if observed_wavelength_angstrom <= 0.0:
        raise ValueError("observed_wavelength_angstrom must be > 0")
    if redshift <= -1.0:
        raise ValueError("redshift must be > -1")
    one_plus_z = 1.0 + redshift
    rest_angstrom = observed_wavelength_angstrom / one_plus_z
    return {
        "observed_wavelength_angstrom": float(observed_wavelength_angstrom),
        "redshift": float(redshift),
        "one_plus_z": float(one_plus_z),
        "rest_wavelength_angstrom": float(rest_angstrom),
    }


@halosight_tool(
    name="virial_radius_kpc",
    description="Compute spherical-overdensity halo virial radius (kpc), circular velocity (km/s), and virial temperature (K).",
    read_only=True,
)
def virial_radius_kpc(
    log10_mhalo_msun: float,
    redshift: float = 0.0,
    overdensity: float = 200.0,
    h0_kms_mpc: float = 67.74,
    omega_m: float = 0.3089,
    omega_lambda: float = 0.6911,
) -> Dict[str, float]:
    """Compute halo virial radius R_Delta, circular velocity V_vir, and virial temperature T_vir.

    Args:
        log10_mhalo_msun: Base-10 logarithm of halo mass in solar masses (e.g. 12.0 for 10^12 Msun).
        redshift: Halo redshift z (must be >= 0).
        overdensity: Spherical overdensity contrast Delta relative to rho_crit(z) (default 200).
        h0_kms_mpc: Hubble constant H0 in km/s/Mpc (default Planck15/TNG 67.74).
        omega_m: Present-day matter density parameter Omega_m (default 0.3089).
        omega_lambda: Dark energy density parameter Omega_Lambda (default 0.6911).
    """
    log10_mhalo_msun = _require_finite(log10_mhalo_msun, "log10_mhalo_msun")
    redshift = _require_finite(redshift, "redshift")
    overdensity = _require_finite(overdensity, "overdensity")
    h0_kms_mpc = _require_finite(h0_kms_mpc, "h0_kms_mpc")
    omega_m = _require_finite(omega_m, "omega_m")
    omega_lambda = _require_finite(omega_lambda, "omega_lambda")

    if log10_mhalo_msun < _MIN_LOG10_MHALO_MSUN or log10_mhalo_msun > _MAX_LOG10_MHALO_MSUN:
        raise ValueError(
            f"log10_mhalo_msun must be in [{_MIN_LOG10_MHALO_MSUN}, {_MAX_LOG10_MHALO_MSUN}]"
        )
    if redshift < 0.0:
        raise ValueError("redshift must be >= 0")
    if overdensity <= 0.0 or h0_kms_mpc <= 0.0:
        raise ValueError("overdensity and h0_kms_mpc must be > 0")
    if omega_m < 0.0 or omega_lambda < 0.0 or (omega_m == 0.0 and omega_lambda == 0.0):
        raise ValueError("omega_m and omega_lambda must be non-negative and not both zero")

    ez2 = omega_m * ((1.0 + redshift) ** 3) + omega_lambda
    hz_s = (h0_kms_mpc * 1.0e3 / _MPC_M) * math.sqrt(ez2)
    rho_crit_kg_m3 = (3.0 * hz_s * hz_s) / (8.0 * math.pi * _G_SI)

    m_halo_kg = (10.0 ** log10_mhalo_msun) * _MSUN_KG
    r_vir_m = ((3.0 * m_halo_kg) / (4.0 * math.pi * overdensity * rho_crit_kg_m3)) ** (1.0 / 3.0)
    r_vir_kpc = r_vir_m / _KPC_M
    v_vir_ms = math.sqrt(_G_SI * m_halo_kg / r_vir_m)
    v_vir_kms = v_vir_ms / 1.0e3
    mu_ionized = 0.59
    t_vir_k = (mu_ionized * _M_PROTON_KG * v_vir_ms * v_vir_ms) / (2.0 * _K_BOLTZMANN_SI)

    return {
        "log10_mhalo_msun": float(log10_mhalo_msun),
        "redshift": float(redshift),
        "overdensity": float(overdensity),
        "r_vir_kpc": float(r_vir_kpc),
        "v_vir_kms": float(v_vir_kms),
        "t_vir_k": float(t_vir_k),
        "log10_t_vir_k": float(math.log10(t_vir_k)),
    }


@halosight_tool(
    name="equiv_width_to_linear_log_n",
    description="Convert rest-frame equivalent width (Angstroms) to optically-thin linear curve-of-growth column density log10(N / cm^-2).",
    read_only=True,
)
def equiv_width_to_linear_log_n(
    rest_ew_angstrom: float,
    rest_wavelength_angstrom: float,
    oscillator_strength: float,
) -> Dict[str, Any]:
    """Convert rest-frame equivalent width to linear curve-of-growth column density.

    Args:
        rest_ew_angstrom: Rest-frame equivalent width in Angstroms (must be > 0).
        rest_wavelength_angstrom: Rest-frame transition wavelength in Angstroms (must be > 0).
        oscillator_strength: Atomic oscillator strength f_lu (dimensionless, must be > 0).
    """
    rest_ew_angstrom = _require_finite(rest_ew_angstrom, "rest_ew_angstrom")
    rest_wavelength_angstrom = _require_finite(
        rest_wavelength_angstrom, "rest_wavelength_angstrom"
    )
    oscillator_strength = _require_finite(oscillator_strength, "oscillator_strength")
    if rest_ew_angstrom <= 0.0:
        raise ValueError("rest_ew_angstrom must be > 0")
    if rest_wavelength_angstrom <= 0.0:
        raise ValueError("rest_wavelength_angstrom must be > 0")
    if oscillator_strength <= 0.0:
        raise ValueError("oscillator_strength must be > 0")

    n_cm2 = (_LINEAR_COG_CONST * rest_ew_angstrom) / (
        oscillator_strength * rest_wavelength_angstrom * rest_wavelength_angstrom
    )
    return {
        "rest_ew_angstrom": float(rest_ew_angstrom),
        "rest_wavelength_angstrom": float(rest_wavelength_angstrom),
        "oscillator_strength": float(oscillator_strength),
        "column_density_cm2": float(n_cm2),
        "log10_n_cm2": float(math.log10(n_cm2)),
        "regime": "linear_optically_thin",
    }


__all__ = [
    "DEFAULT_MAX_OUTPUT_BYTES",
    "DEFAULT_REGISTRY",
    "DEFAULT_TOOL_TIMEOUT_S",
    "MAX_CONCURRENT_TOOL_CALLS",
    "MAX_TOOL_TIMEOUT_S",
    "RESERVED_PARAM_NAMES",
    "ToolError",
    "ToolRegistrationError",
    "ToolRegistry",
    "ToolSerializationError",
    "ToolTimeoutError",
    "ToolValidationError",
    "UserToolSpec",
    "compute_rest_wavelength",
    "equiv_width_to_linear_log_n",
    "halosight_tool",
    "load_user_tools_module",
    "virial_radius_kpc",
]
