"""Zero-dependency Python SDK for Cosmic Gas Studio (`cgs-server`)."""

from .client import CgsClient, CgsError, LiveRpcError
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
    "CgsClient",
    "CgsError",
    "DEFAULT_REGISTRY",
    "LiveRpcError",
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
__version__ = "0.1.0"
