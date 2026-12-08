"""Zero-dependency Python SDK for HaloSight (`cgs-server`)."""

from .client import (
    CANONICAL_TOOLKIT_SLUGS,
    REAL_UPSTREAM_TOOLKIT_SLUGS,
    TOOLKIT_STATUS_SUBPATH,
    CgsClient,
    CgsError,
    LiveRpcError,
    validate_base_url,
    validate_toolkit_id,
)
from .jupyter import (
    CgsResponse,
    HaloSightWidget,
    embed_workbench,
    render_response_html,
)
from .tools import (
    DEFAULT_REGISTRY,
    ToolError,
    ToolRegistrationError,
    ToolRegistry,
    ToolSerializationError,
    ToolTimeoutError,
    ToolValidationError,
    UserToolSpec,
    compute_rest_wavelength,
    equiv_width_to_linear_log_n,
    halosight_tool,
    load_user_tools_module,
    virial_radius_kpc,
)

__all__ = [
    "CANONICAL_TOOLKIT_SLUGS",
    "REAL_UPSTREAM_TOOLKIT_SLUGS",
    "CgsClient",
    "CgsError",
    "CgsResponse",
    "DEFAULT_REGISTRY",
    "HaloSightWidget",
    "LiveRpcError",
    "TOOLKIT_STATUS_SUBPATH",
    "ToolError",
    "ToolRegistrationError",
    "ToolRegistry",
    "ToolSerializationError",
    "ToolTimeoutError",
    "ToolValidationError",
    "UserToolSpec",
    "compute_rest_wavelength",
    "embed_workbench",
    "equiv_width_to_linear_log_n",
    "halosight_tool",
    "load_user_tools_module",
    "render_response_html",
    "validate_base_url",
    "validate_toolkit_id",
    "virial_radius_kpc",
]
__version__ = "0.8.2"
