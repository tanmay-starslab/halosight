"""Zero-dependency Python SDK for HaloSight (`cgs-server`)."""

from .client import (
    CANONICAL_TOOLKIT_SLUGS,
    TOOLKIT_STATUS_SUBPATH,
    CgsClient,
    CgsError,
    LiveRpcError,
    validate_base_url,
    validate_toolkit_id,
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
    "CgsClient",
    "CgsError",
    "DEFAULT_REGISTRY",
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
    "equiv_width_to_linear_log_n",
    "halosight_tool",
    "load_user_tools_module",
    "validate_base_url",
    "validate_toolkit_id",
    "virial_radius_kpc",
]
__version__ = "0.1.0"
