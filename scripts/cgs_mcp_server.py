#!/usr/bin/env python3
"""Zero-dependency Python 3 stdio JSON-RPC 2.0 MCP bridge for HaloSight.

Thin CLI launcher and compatibility re-export for ``cgs_client.mcp``.
Install ``python/cgs_client`` (``pip install ./python/cgs_client``) to expose
the packaged ``halosight-mcp`` console entrypoint directly on ``PATH``.
"""

from __future__ import annotations

import sys
from pathlib import Path

_SDK_DIR = Path(__file__).resolve().parents[1] / "python" / "cgs_client"
if _SDK_DIR.is_dir() and str(_SDK_DIR) not in sys.path:
    sys.path.insert(0, str(_SDK_DIR))

from cgs_client.mcp import (  # noqa: E402, F401
    BINARY_ACCEPT,
    BINARY_MIME,
    BRIDGE_TOOL_NAMES,
    BRIDGE_TOOL_SPECS,
    CANONICAL_TOOLKIT_SLUGS,
    EXECUTABLE_TOOL_NAMES,
    JSONRPC_INTERNAL_ERROR,
    JSONRPC_INVALID_PARAMS,
    JSONRPC_INVALID_REQUEST,
    JSONRPC_METHOD_NOT_FOUND,
    JSONRPC_PARSE_ERROR,
    MAX_RESPONSE_BYTES,
    MCP_PROTOCOL_VERSION,
    SERVER_NAME,
    SERVER_VERSION,
    SUPPORTED_PROTOCOL_VERSIONS,
    TOOLKIT_STATUS_SUBPATH,
    CgsMcpServer,
    _SameOriginRedirectHandler,
    _ensure_sdk_importable,
    _is_executable_tool,
    _read_bounded,
    _validate_request_url,
    default_http_request,
    main,
    urllib,
    validate_base_url,
    validate_task_id,
    validate_toolkit_id,
)

if __name__ == "__main__":
    raise SystemExit(main())
