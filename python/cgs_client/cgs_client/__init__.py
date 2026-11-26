"""Zero-dependency Python SDK for Cosmic Gas Studio (`cgs-server`)."""

from .client import CgsClient, CgsError, LiveRpcError

__all__ = ["CgsClient", "CgsError", "LiveRpcError"]
__version__ = "0.1.0"
