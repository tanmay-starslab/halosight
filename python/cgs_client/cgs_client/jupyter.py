"""JupyterLab / IPython rich HTML ergonomics for HaloSight (`cgs_client`).

Zero-dependency (stdlib-only) HTML representations:
- `HaloSightWidget` and `embed_workbench(...)`: safe, strictly HTML-escaped iframe
  embedding with a status badge, workspace/object context chips, and external link.
- `CgsResponse`: a `dict` subclass with `_repr_html_()` summary cards for structured
  `CgsClient` responses (health, ray/spectra, catalogs, toolkits, live RPC, generic JSON).
- `render_response_html(...)`: standalone HTML summary card renderer for any mapping.

All user-supplied and server-supplied values are strictly escaped via `html.escape(..., quote=True)`
and URLs are restricted to `http://` / `https://` to eliminate XSS and scheme injection.
"""

from __future__ import annotations

import html
import math
import numbers
import re
import urllib.parse
import warnings
from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any

_SAFE_WIDTH_RE = re.compile(r"^[1-9][0-9]{0,3}(%|px)$")
_MIN_HEIGHT_PX = 120
_MAX_HEIGHT_PX = 4000
_MAX_TABLE_ROWS = 24
_MAX_KV_ROWS = 28
_MAX_CELL_CHARS = 160

_DEFAULT_IFRAME_SANDBOX = (
    "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
)
_DEFAULT_IFRAME_ALLOW = "clipboard-write; fullscreen"

_STATUS_PALETTE: dict[str, tuple[str, str, str]] = {
    # status_group -> (bg, border, fg)
    "ok": ("#ecfdf5", "#6ee7b7", "#065f46"),
    "warn": ("#fffbeb", "#fcd34d", "#92400e"),
    "error": ("#fef2f2", "#fca5a5", "#991b1b"),
    "neutral": ("#f1f5f9", "#cbd5e1", "#334155"),
}


def _esc(value: Any) -> str:
    """Strictly HTML-escape any value (including single and double quotes)."""
    return html.escape(str(value), quote=True)


def _validate_no_control_chars(value: str, name: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{name} must be a string, got {value!r}")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise ValueError(f"Invalid {name}: control characters are not permitted")
    return value


def _validate_widget_base_url(raw_url: str) -> str:
    """Validate an http(s) base URL for embedding without credentials, query, or fragment."""
    if not isinstance(raw_url, str):
        raise ValueError(f"Invalid HaloSight URL {raw_url!r}: expected a string")
    _validate_no_control_chars(raw_url, "url")
    cleaned = raw_url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(
            f"Invalid HaloSight URL '{raw_url}': only http:// and https:// URLs with a host are allowed"
        )
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Invalid HaloSight URL: embedded credentials are not permitted")
    if parsed.query or parsed.fragment:
        raise ValueError(
            "Invalid HaloSight URL: pass workspace/object_id/extra_params instead of query strings or fragments"
        )
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid HaloSight URL '{raw_url}': invalid port ({exc})") from exc
    if port is not None and port < 1:
        raise ValueError(f"Invalid HaloSight URL '{raw_url}': port must be between 1 and 65535")
    return cleaned.rstrip("/")


def _validate_height(height: Any) -> int:
    if isinstance(height, bool) or not isinstance(height, numbers.Integral):
        raise ValueError(f"height must be an integer in [{_MIN_HEIGHT_PX}, {_MAX_HEIGHT_PX}], got {height!r}")
    ival = int(height)
    if ival < _MIN_HEIGHT_PX or ival > _MAX_HEIGHT_PX:
        raise ValueError(
            f"height must be between {_MIN_HEIGHT_PX} and {_MAX_HEIGHT_PX} pixels, got {ival}"
        )
    return ival


def _validate_width(width: Any) -> str:
    if isinstance(width, bool):
        raise ValueError(f"width must be a positive int or CSS px/% string, got {width!r}")
    if isinstance(width, numbers.Integral):
        ival = int(width)
        if ival < 200 or ival > 4000:
            raise ValueError(f"numeric width must be between 200 and 4000 pixels, got {ival}")
        return f"{ival}px"
    if isinstance(width, str):
        cleaned = width.strip()
        if not _SAFE_WIDTH_RE.fullmatch(cleaned):
            raise ValueError(
                f"Invalid width {width!r}: must match e.g. '100%' or '960px'"
            )
        if cleaned.endswith("%"):
            pct = int(cleaned[:-1])
            if pct < 10 or pct > 100:
                raise ValueError(f"percentage width must be between 10% and 100%, got {cleaned}")
        return cleaned
    raise ValueError(f"width must be a positive int or CSS px/% string, got {width!r}")


def _status_colors(status: str) -> tuple[str, str, str]:
    norm = status.strip().lower()
    if norm in {"ok", "ready", "connected", "online", "healthy", "active", "available", "succeeded", "done"}:
        return _STATUS_PALETTE["ok"]
    if norm in {"degraded", "warning", "warn", "pending", "loading", "running", "fallback"}:
        return _STATUS_PALETTE["warn"]
    if norm in {"error", "offline", "failed", "disconnected", "unavailable", "unhealthy"}:
        return _STATUS_PALETTE["error"]
    return _STATUS_PALETTE["neutral"]


def _truncate(text: str, limit: int = _MAX_CELL_CHARS) -> str:
    if len(text) <= limit:
        return text
    return text[: max(1, limit - 1)] + "…"


def _format_scalar(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, numbers.Integral):
        return str(int(value))
    if isinstance(value, numbers.Real):
        fval = float(value)
        if not math.isfinite(fval):
            return str(fval)
        if fval == 0.0:
            return "0"
        if abs(fval) >= 1e5 or abs(fval) < 1e-3:
            return f"{fval:.3e}"
        return f"{fval:.4g}"
    if isinstance(value, str):
        return _truncate(value)
    if isinstance(value, Mapping):
        return f"object ({len(value)} keys)"
    if isinstance(value, Sequence):
        return f"list ({len(value)} items)"
    return _truncate(repr(value))


def _render_badge(label: str, *, status: str | None = None) -> str:
    bg, border, fg = _status_colors(status if status is not None else label)
    return (
        f'<span style="display:inline-flex;align-items:center;gap:5px;'
        f"padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;"
        f"line-height:1.4;background:{bg};color:{fg};border:1px solid {border};"
        f'white-space:nowrap;">'
        f'<span style="width:6px;height:6px;border-radius:50%;background:{fg};display:inline-block;"></span>'
        f"{_esc(label)}</span>"
    )


def _render_chip(key: str, value: str) -> str:
    return (
        '<span style="display:inline-flex;align-items:center;gap:4px;'
        "padding:2px 7px;border-radius:6px;font-size:11px;line-height:1.4;"
        "background:rgba(148,163,184,0.14);border:1px solid rgba(148,163,184,0.32);"
        'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;">'
        f'<span style="opacity:0.72;">{_esc(key)}:</span>'
        f"<strong>{_esc(value)}</strong></span>"
    )


class HaloSightWidget:
    """JupyterLab / IPython HTML widget embedding the HaloSight Workbench iframe.

    Implements `_repr_html_()` with strict HTML escaping, URL scheme validation,
    sandboxed iframe attributes, and a status badge header.
    """

    def __init__(
        self,
        url: str,
        workspace: str | None = None,
        object_id: str | None = None,
        height: int = 680,
        *,
        width: int | str = "100%",
        title: str = "HaloSight Workbench",
        status: str = "ready",
        theme: str | None = None,
        toolkit: str | None = None,
        extra_params: Mapping[str, Any] | None = None,
        auth_ticket: str | None = None,
        auth_redeem_path: str = "/auth/embed",
        _ticket_refresher: Callable[[], str | None] | None = None,
    ) -> None:
        self.base_url = _validate_widget_base_url(url)
        self.workspace = self._clean_optional_str(workspace, "workspace")
        self.object_id = self._clean_optional_str(object_id, "object_id")
        self.height = _validate_height(height)
        self.width = _validate_width(width)
        self.title = _validate_no_control_chars(title, "title").strip() or "HaloSight Workbench"
        self.status = _validate_no_control_chars(status, "status").strip() or "ready"
        self.theme = self._clean_optional_str(theme, "theme")
        self.toolkit = self._clean_optional_str(toolkit, "toolkit")
        self._auth_ticket = self._clean_optional_str(auth_ticket, "auth_ticket")
        self._ticket_refresher = _ticket_refresher
        self._ticket_rendered = False
        cleaned_redeem = _validate_no_control_chars(auth_redeem_path, "auth_redeem_path").strip()
        if (
            not cleaned_redeem.startswith("/")
            or cleaned_redeem.startswith("//")
            or "\\" in cleaned_redeem
            or "?" in cleaned_redeem
            or "#" in cleaned_redeem
        ):
            raise ValueError(
                f"Invalid auth_redeem_path {auth_redeem_path!r}: must be a relative path starting with '/'"
            )
        self._auth_redeem_path = cleaned_redeem
        self.extra_params: dict[str, str] = {}
        if extra_params is not None:
            if not isinstance(extra_params, Mapping):
                raise ValueError("extra_params must be a mapping")
            for k, v in extra_params.items():
                if v is None:
                    continue
                key_s = _validate_no_control_chars(str(k), "extra_params key").strip()
                if not key_s:
                    raise ValueError("extra_params keys must be non-empty strings")
                if isinstance(v, numbers.Real) and not isinstance(v, bool) and not math.isfinite(float(v)):
                    raise ValueError(f"extra_params[{key_s!r}] must be finite, got {v!r}")
                val_s = _validate_no_control_chars(str(v), f"extra_params[{key_s!r}]")
                self.extra_params[key_s] = val_s

    @staticmethod
    def _clean_optional_str(value: str | None, name: str) -> str | None:
        if value is None:
            return None
        cleaned = _validate_no_control_chars(value, name).strip()
        return cleaned if cleaned else None

    @property
    def iframe_url(self) -> str:
        """Return the fully encoded `http(s)` iframe target URL."""
        params: list[tuple[str, str]] = []
        if self.workspace is not None:
            params.append(("workspace", self.workspace))
        if self.object_id is not None:
            params.append(("object", self.object_id))
        if self.toolkit is not None:
            params.append(("toolkit", self.toolkit))
        if self.theme is not None:
            params.append(("theme", self.theme))
        for k, v in self.extra_params.items():
            params.append((k, v))
        if not params:
            return f"{self.base_url}/"
        return f"{self.base_url}/?{urllib.parse.urlencode(params)}"

    @property
    def embed_src_url(self) -> str:
        """Return the iframe `src` URL (using the single-use `/auth/embed` handoff when present)."""
        target_url = self.iframe_url
        if self._auth_ticket is None:
            return target_url
        parsed_target = urllib.parse.urlsplit(target_url)
        next_path = parsed_target.path or "/"
        if parsed_target.query:
            next_path = f"{next_path}?{parsed_target.query}"
        query = urllib.parse.urlencode([("ticket", self._auth_ticket), ("next", next_path)])
        return f"{self.base_url}{self._auth_redeem_path}?{query}"

    def build_url(self) -> str:
        """Alias for `self.iframe_url`."""
        return self.iframe_url

    def _repr_html_(self) -> str:
        """Render a safe, self-contained HTML widget card + sandboxed iframe."""
        target_url = self.iframe_url
        if self._auth_ticket is None:
            src_url = target_url
        elif not self._ticket_rendered:
            src_url = self.embed_src_url
            self._ticket_rendered = True
        else:
            refreshed: str | None = None
            if self._ticket_refresher is not None:
                try:
                    raw_refreshed = self._ticket_refresher()
                    refreshed = self._clean_optional_str(raw_refreshed, "auth_ticket")
                except Exception as exc:  # noqa: BLE001
                    warnings.warn(
                        f"Failed to refresh single-use embed auth_ticket ({exc}); "
                        "falling back to unauthenticated iframe URL.",
                        RuntimeWarning,
                        stacklevel=2,
                    )
                    refreshed = None
            if refreshed is not None:
                self._auth_ticket = refreshed
                src_url = self.embed_src_url
            else:
                if self._ticket_refresher is None:
                    warnings.warn(
                        "Single-use auth_ticket was already rendered; falling back to "
                        "unauthenticated iframe URL on repeated _repr_html_() render.",
                        RuntimeWarning,
                        stacklevel=2,
                    )
                src_url = target_url
        esc_url = _esc(target_url)
        esc_src = _esc(src_url)
        esc_title = _esc(self.title)
        esc_width = _esc(self.width)

        chips: list[str] = []
        if self.workspace is not None:
            chips.append(_render_chip("workspace", self.workspace))
        if self.object_id is not None:
            chips.append(_render_chip("object", self.object_id))
        if self.toolkit is not None:
            chips.append(_render_chip("toolkit", self.toolkit))
        if self.theme is not None:
            chips.append(_render_chip("theme", self.theme))
        chips_html = "".join(chips)

        badge_html = _render_badge(self.status)

        return (
            f'<div class="halosight-widget" style="width:{esc_width};max-width:100%;'
            "border:1px solid rgba(148,163,184,0.38);border-radius:10px;overflow:hidden;"
            "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;"
            'box-shadow:0 1px 3px rgba(15,23,42,0.08);">'
            '<div class="halosight-widget-header" style="display:flex;flex-wrap:wrap;'
            "align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;"
            "background:rgba(148,163,184,0.10);border-bottom:1px solid rgba(148,163,184,0.28);\">"
            '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">'
            f'<span style="font-weight:700;font-size:13px;letter-spacing:-0.01em;">{esc_title}</span>'
            f"{badge_html}"
            f"{chips_html}"
            "</div>"
            f'<a href="{esc_url}" target="_blank" rel="noopener noreferrer" '
            'style="font-size:12px;font-weight:600;text-decoration:none;color:#2563eb;'
            'white-space:nowrap;">Open in tab &#8599;</a>'
            "</div>"
            f'<iframe src="{esc_src}" title="{esc_title}" '
            f'width="100%" height="{self.height}" '
            f'sandbox="{_DEFAULT_IFRAME_SANDBOX}" '
            f'allow="{_DEFAULT_IFRAME_ALLOW}" allowfullscreen '
            'referrerpolicy="no-referrer" loading="lazy" '
            f'style="display:block;width:100%;height:{self.height}px;border:0;background:#0f172a;">'
            "</iframe>"
            "</div>"
        )

    def display(self) -> str | None:
        """Display in IPython/Jupyter if available; otherwise return the HTML string."""
        try:
            from IPython.display import display as _ipy_display  # type: ignore[import-not-found]
        except ImportError:
            return self._repr_html_()
        _ipy_display(self)
        return None

    def __repr__(self) -> str:
        parts = [f"url={self.base_url!r}"]
        if self.workspace is not None:
            parts.append(f"workspace={self.workspace!r}")
        if self.object_id is not None:
            parts.append(f"object_id={self.object_id!r}")
        if self.toolkit is not None:
            parts.append(f"toolkit={self.toolkit!r}")
        parts.append(f"height={self.height}")
        return f"HaloSightWidget({', '.join(parts)})"


def embed_workbench(
    url: str,
    workspace: str | None = None,
    object_id: str | None = None,
    height: int = 680,
    *,
    width: int | str = "100%",
    title: str = "HaloSight Workbench",
    status: str = "ready",
    theme: str | None = None,
    toolkit: str | None = None,
    extra_params: Mapping[str, Any] | None = None,
    auth_ticket: str | None = None,
    auth_redeem_path: str = "/auth/embed",
    _ticket_refresher: Callable[[], str | None] | None = None,
) -> HaloSightWidget:
    """Create a JupyterLab / IPython `HaloSightWidget` embedding the HaloSight Workbench."""
    return HaloSightWidget(
        url,
        workspace=workspace,
        object_id=object_id,
        height=height,
        width=width,
        title=title,
        status=status,
        theme=theme,
        toolkit=toolkit,
        extra_params=extra_params,
        auth_ticket=auth_ticket,
        auth_redeem_path=auth_redeem_path,
        _ticket_refresher=_ticket_refresher,
    )


def _infer_response_title(data: Mapping[str, Any], endpoint: str | None = None) -> str:
    if endpoint:
        ep = endpoint.strip()
        if ep == "/api/health":
            return "HaloSight Health"
        if ep == "/api/telemetry":
            return "HaloSight Telemetry"
        if ep == "/api/ions":
            return "HaloSight Ion Catalog"
        if ep == "/api/catalogs":
            return "HaloSight Object Catalog"
        if ep.startswith("/api/ray"):
            return "HaloSight Sightline & Spectra"
        if ep.startswith("/api/profiles") or ep.startswith("/api/analysis/radial-profiles"):
            return "HaloSight Radial Profiles"
        if ep.startswith("/api/envs"):
            return "HaloSight Managed Environments"
        if ep.startswith("/api/labs"):
            return "HaloSight Real-Tool Labs"
        if ep.startswith("/api/voigt"):
            return "HaloSight Voigt Fit"
        if ep.startswith("/api/toolkits/"):
            parts = [p for p in ep.split("/") if p]
            if len(parts) >= 3:
                return f"HaloSight Toolkit: {parts[2]}"
        if ep.startswith("rpc:"):
            return f"HaloSight Live RPC ({ep[4:]})"
        return f"HaloSight Response ({ep})"
    if "spectra" in data and isinstance(data.get("spectra"), list):
        return "HaloSight Sightline & Spectra"
    if "toolkit" in data or "slug" in data:
        slug = data.get("toolkit") or data.get("slug")
        return f"HaloSight Toolkit: {slug}"
    if "status" in data and len(data) <= 8:
        return "HaloSight Status"
    return "HaloSight Response"


def _render_table(headers: Sequence[str], rows: Sequence[Sequence[str]], *, total_count: int | None = None) -> str:
    th_cells = "".join(
        '<th style="text-align:left;padding:5px 8px;font-size:11px;font-weight:600;'
        'border-bottom:1px solid rgba(148,163,184,0.35);white-space:nowrap;">'
        f"{_esc(h)}</th>"
        for h in headers
    )
    body_rows: list[str] = []
    for row in rows:
        tds = "".join(
            '<td style="padding:4px 8px;font-size:12px;'
            "border-bottom:1px solid rgba(148,163,184,0.16);"
            'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;">'
            f"{_esc(cell)}</td>"
            for cell in row
        )
        body_rows.append(f"<tr>{tds}</tr>")
    footer = ""
    if total_count is not None and total_count > len(rows):
        remaining = total_count - len(rows)
        footer = (
            f'<div style="padding:4px 8px;font-size:11px;opacity:0.75;">'
            f"Showing {len(rows)} of {total_count} rows (+{remaining} more)</div>"
        )
    return (
        '<div style="overflow-x:auto;margin-top:8px;">'
        '<table style="width:100%;border-collapse:collapse;">'
        f"<thead><tr>{th_cells}</tr></thead>"
        f"<tbody>{''.join(body_rows)}</tbody>"
        "</table>"
        f"{footer}"
        "</div>"
    )


def _extract_spectra_table(spectra: Sequence[Any]) -> str | None:
    dict_rows = [item for item in spectra if isinstance(item, Mapping)]
    if not dict_rows:
        return None
    headers = ["Ion", "log10 N (cm^-2)", "EW (A)", "tau_max"]
    rows: list[list[str]] = []
    for item in dict_rows[:_MAX_TABLE_ROWS]:
        name = item.get("name") or item.get("ion") or item.get("species") or "—"
        log_n = item.get("log10_n_cm2", item.get("log_n", "—"))
        ew = item.get("ew_angstrom", item.get("ew", "—"))
        tau = item.get("tau_max", item.get("max_tau", "—"))
        if tau == "—":
            raw_tau = item.get("tau")
            if isinstance(raw_tau, Sequence) and not isinstance(raw_tau, (str, bytes)):
                finite_taus = [
                    float(t)
                    for t in raw_tau
                    if isinstance(t, numbers.Real) and not isinstance(t, bool) and math.isfinite(float(t))
                ]
                if finite_taus:
                    tau = max(finite_taus)
        rows.append([
            _format_scalar(name),
            _format_scalar(log_n) if log_n != "—" else "—",
            _format_scalar(ew) if ew != "—" else "—",
            _format_scalar(tau) if tau != "—" else "—",
        ])
    return _render_table(headers, rows, total_count=len(dict_rows))


def _extract_dict_list_table(items: Sequence[Any]) -> str | None:
    dict_rows = [item for item in items if isinstance(item, Mapping)]
    if not dict_rows:
        return None
    preferred = ("id", "object_id", "name", "slug", "scale", "status", "redshift", "z", "engine")
    seen: list[str] = []
    for col in preferred:
        if any(col in row for row in dict_rows[:_MAX_TABLE_ROWS]):
            seen.append(col)
    if not seen:
        for key in dict_rows[0].keys():
            if len(seen) >= 5:
                break
            seen.append(str(key))
    cols = seen[:5]
    rows = [
        [_format_scalar(row.get(col)) if col in row else "—" for col in cols]
        for row in dict_rows[:_MAX_TABLE_ROWS]
    ]
    return _render_table(cols, rows, total_count=len(dict_rows))


def render_response_html(
    data: Mapping[str, Any],
    *,
    title: str | None = None,
    endpoint: str | None = None,
) -> str:
    """Render any structured mapping response into a strictly escaped HTML summary card."""
    resolved_title = title or _infer_response_title(data, endpoint=endpoint)

    status_val = data.get("status")
    if status_val is None and isinstance(data.get("ok"), bool):
        status_val = "ok" if data["ok"] else "error"
    badge_html = _render_badge(str(status_val)) if status_val is not None else ""

    endpoint_chip = _render_chip("endpoint", endpoint) if endpoint else ""
    count_chip = _render_chip("fields", str(len(data)))

    # Key-value summary rows for top-level entries
    kv_rows: list[list[str]] = []
    keys = list(data.keys())
    for key in keys[:_MAX_KV_ROWS]:
        kv_rows.append([str(key), _format_scalar(data[key])])

    kv_html = (
        _render_table(["Field", "Value"], kv_rows, total_count=len(keys))
        if kv_rows
        else '<div style="padding:8px;font-size:12px;opacity:0.75;">Empty response object</div>'
    )

    # Specialized secondary summary table for spectra or catalog/list payloads
    extra_html = ""
    if isinstance(data.get("spectra"), list) and data["spectra"]:
        tbl = _extract_spectra_table(data["spectra"])
        if tbl:
            extra_html = (
                '<div style="margin-top:10px;font-size:11px;font-weight:700;'
                'text-transform:uppercase;letter-spacing:0.04em;opacity:0.75;">Spectra Summary</div>'
                f"{tbl}"
            )
    else:
        for list_key in ("entries", "objects", "ions", "atlases", "items", "tasks", "tools"):
            candidate = data.get(list_key)
            if isinstance(candidate, list) and candidate:
                tbl = _extract_dict_list_table(candidate)
                if tbl:
                    extra_html = (
                        '<div style="margin-top:10px;font-size:11px;font-weight:700;'
                        'text-transform:uppercase;letter-spacing:0.04em;opacity:0.75;">'
                        f"{_esc(list_key)} ({len(candidate)})</div>"
                        f"{tbl}"
                    )
                    break

    return (
        '<div class="halosight-response-card" style="max-width:860px;'
        "border:1px solid rgba(148,163,184,0.38);border-radius:10px;overflow:hidden;"
        "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;"
        'box-shadow:0 1px 2px rgba(15,23,42,0.06);">'
        '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;'
        "gap:8px;padding:8px 12px;background:rgba(148,163,184,0.10);"
        'border-bottom:1px solid rgba(148,163,184,0.28);">'
        '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">'
        f'<span style="font-weight:700;font-size:13px;">{_esc(resolved_title)}</span>'
        f"{badge_html}"
        "</div>"
        f'<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">'
        f"{endpoint_chip}{count_chip}"
        "</div>"
        "</div>"
        f'<div style="padding:6px 12px 10px 12px;">{kv_html}{extra_html}</div>'
        "</div>"
    )


class CgsResponse(dict[str, Any]):
    """Structured `dict` response with rich JupyterLab / IPython `_repr_html_()` summary cards.

    Fully backwards-compatible with plain `dict` (`isinstance(r, dict)` is `True`,
    `r == {...}` compares by dict contents, and `json.dumps(r)` serializes natively).
    """

    def __init__(
        self,
        data: Mapping[str, Any] | Iterable[tuple[str, Any]] = (),
        *,
        title: str | None = None,
        endpoint: str | None = None,
    ) -> None:
        super().__init__(data)
        self._title = title
        self._endpoint = endpoint

    def copy(self) -> CgsResponse:
        return CgsResponse(self, title=self._title, endpoint=self._endpoint)

    def _repr_html_(self) -> str:
        return render_response_html(self, title=self._title, endpoint=self._endpoint)


def wrap_response(
    value: Any,
    *,
    title: str | None = None,
    endpoint: str | None = None,
) -> Any:
    """Wrap a `dict` payload in `CgsResponse`; pass non-dict values through unchanged."""
    if isinstance(value, CgsResponse):
        return value
    if isinstance(value, dict):
        return CgsResponse(value, title=title, endpoint=endpoint)
    return value


def render_client_html(
    *,
    base_url: str,
    timeout: float,
    has_token: bool,
    ws_connected: bool,
    notification_count: int = 0,
) -> str:
    """Render a strictly escaped JupyterLab / IPython summary card for `CgsClient`."""
    ws_status = "connected" if ws_connected else "ready"
    badge = _render_badge(ws_status)
    chips = "".join([
        _render_chip("timeout", f"{timeout:g}s"),
        _render_chip("auth", "bearer" if has_token else "none"),
        _render_chip("ws_events", str(notification_count)),
    ])
    esc_url = _esc(base_url)
    return (
        '<div class="halosight-client-card" style="max-width:720px;'
        "border:1px solid rgba(148,163,184,0.38);border-radius:10px;overflow:hidden;"
        "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;\">"
        '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;'
        "gap:8px;padding:8px 12px;background:rgba(148,163,184,0.10);"
        'border-bottom:1px solid rgba(148,163,184,0.28);">'
        '<div style="display:flex;align-items:center;gap:8px;">'
        '<span style="font-weight:700;font-size:13px;">HaloSight CgsClient</span>'
        f"{badge}"
        "</div>"
        f'<div style="display:flex;flex-wrap:wrap;gap:6px;">{chips}</div>'
        "</div>"
        '<div style="padding:8px 12px;font-size:12px;display:flex;flex-wrap:wrap;'
        'align-items:center;justify-content:space-between;gap:8px;">'
        f'<code style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;">{esc_url}</code>'
        '<span style="opacity:0.75;">Tip: call <code>client.embed()</code> to open the workbench iframe</span>'
        "</div>"
        "</div>"
    )
