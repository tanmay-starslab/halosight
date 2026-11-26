"""Zero-dependency stdlib-first Python SDK for Cosmic Gas Studio (`cgs-server`).

Communicates over HTTP/JSON (`urllib.request`) and RFC 6455 WebSocket (`/ws/live` JSON-RPC 2.0)
using only the Python standard library, with optional `numpy` acceleration for 3D volume uploads
and 2D live frame arrays.
"""

from __future__ import annotations

import array
import base64
import hashlib
import json
import os
import socket
import ssl
import struct
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Iterable, Sequence

try:
    import numpy as _np  # type: ignore[import-not-found]
except ImportError:  # pragma: no cover
    _np = None

_WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class CgsError(RuntimeError):
    """Raised when a Cosmic Gas Studio REST request fails."""

    def __init__(self, status: int, message: str, payload: Any = None) -> None:
        super().__init__(f"CGS HTTP {status}: {message}")
        self.status = status
        self.message = message
        self.payload = payload


class LiveRpcError(RuntimeError):
    """Raised when the `/ws/live` JSON-RPC 2.0 bridge returns an error."""

    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(f"CGS JSON-RPC error {code}: {message}")
        self.code = code
        self.message = message
        self.data = data


class _StdlibWebSocket:
    """Minimal zero-dependency RFC 6455 client WebSocket over stdlib `socket`/`ssl`."""

    def __init__(self, ws_url: str, token: str | None = None, timeout: float = 15.0) -> None:
        parsed = urllib.parse.urlparse(ws_url)
        if parsed.scheme not in ("ws", "wss"):
            raise ValueError(f"Expected ws:// or wss:// URL, got {ws_url!r}")
        self.scheme = parsed.scheme
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or (443 if parsed.scheme == "wss" else 80)
        path = parsed.path or "/ws/live"
        if parsed.query:
            path = f"{path}?{parsed.query}"
        self.path = path
        self.token = token
        self.timeout = timeout
        self._sock: socket.socket | None = None
        self._buf = bytearray()

    def connect(self) -> None:
        sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        if self.scheme == "wss":
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)
        sock.settimeout(self.timeout)
        self._sock = sock

        sec_key = base64.b64encode(os.urandom(16)).decode("ascii")
        expected_accept = base64.b64encode(
            hashlib.sha1((sec_key + _WS_MAGIC).encode("ascii")).digest()
        ).decode("ascii")

        headers = [
            f"GET {self.path} HTTP/1.1",
            f"Host: {self.host}:{self.port}",
            "Upgrade: websocket",
            "Connection: Upgrade",
            f"Sec-WebSocket-Key: {sec_key}",
            "Sec-WebSocket-Version: 13",
        ]
        if self.token:
            headers.append(f"Authorization: Bearer {self.token}")
        self._sock.sendall(("\r\n".join(headers) + "\r\n\r\n").encode("ascii"))

        while b"\r\n\r\n" not in self._buf:
            chunk = self._sock.recv(4096)
            if not chunk:
                raise ConnectionError("WebSocket handshake closed before response headers")
            self._buf.extend(chunk)

        sep = self._buf.index(b"\r\n\r\n")
        header_block = bytes(self._buf[:sep]).decode("latin-1")
        del self._buf[: sep + 4]
        lines = header_block.split("\r\n")
        parts = (lines[0] if lines else "").split(" ", 2)
        status_code = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
        if status_code != 101:
            self.close()
            raise PermissionError(f"WebSocket upgrade rejected with HTTP {status_code}: {lines[0]}")

        resp_headers: dict[str, str] = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                resp_headers[k.strip().lower()] = v.strip()
        if resp_headers.get("sec-websocket-accept", "") != expected_accept:
            self.close()
            raise ConnectionError("Invalid Sec-WebSocket-Accept during WebSocket handshake")

    def _read_exact(self, n: int) -> bytes:
        assert self._sock is not None
        while len(self._buf) < n:
            chunk = self._sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise ConnectionError("WebSocket connection closed unexpectedly")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        assert self._sock is not None
        hdr = bytearray([0x80 | (opcode & 0x0F)])
        length = len(payload)
        if length < 126:
            hdr.append(0x80 | length)
        elif length < 65536:
            hdr.append(0x80 | 126)
            hdr.extend(struct.pack("!H", length))
        else:
            hdr.append(0x80 | 127)
            hdr.extend(struct.pack("!Q", length))
        mask = os.urandom(4)
        hdr.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self._sock.sendall(bytes(hdr) + masked)

    def send_text(self, text: str) -> None:
        self._send_frame(0x1, text.encode("utf-8"))

    def recv_text(self) -> str:
        fragments: list[bytes] = []
        while True:
            b1, b2 = self._read_exact(2)
            fin = bool(b1 & 0x80)
            opcode = b1 & 0x0F
            masked = bool(b2 & 0x80)
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8))[0]
            mask = self._read_exact(4) if masked else b""
            payload = self._read_exact(length) if length > 0 else b""
            if masked:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))

            if opcode == 0x8:
                self.close()
                raise ConnectionError("WebSocket closed by server")
            if opcode == 0x9:
                self._send_frame(0xA, payload)
                continue
            if opcode == 0xA:
                continue
            if opcode in (0x0, 0x1, 0x2):
                fragments.append(payload)
                if fin:
                    return b"".join(fragments).decode("utf-8")

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._send_frame(0x8, b"")
            except Exception:  # noqa: BLE001
                pass
            try:
                self._sock.close()
            except Exception:  # noqa: BLE001
                pass
            self._sock = None


def _encode_f32_le_b64(values: Sequence[float] | Any) -> tuple[str, tuple[int, int, int]]:
    """Encode a 3D nested sequence or NumPy array as little-endian float32 base64."""
    if _np is not None and isinstance(values, _np.ndarray):
        arr = _np.ascontiguousarray(values, dtype="<f4")
        if arr.ndim != 3:
            raise ValueError(f"Expected 3D array, got shape {arr.shape}")
        nx, ny, nz = (int(arr.shape[0]), int(arr.shape[1]), int(arr.shape[2]))
        return base64.b64encode(arr.tobytes()).decode("ascii"), (nx, ny, nz)

    # Pure-Python 3D nested list/tuple fallback (zero NumPy required)
    nx = len(values)
    if nx == 0:
        raise ValueError("3D volume cannot be empty")
    ny = len(values[0])
    if ny == 0:
        raise ValueError("3D volume cannot be empty")
    nz = len(values[0][0])
    if nz == 0:
        raise ValueError("3D volume cannot be empty")

    flat = array.array("f")
    for plane in values:
        if len(plane) != ny:
            raise ValueError("Ragged 3D volume along axis 1")
        for row in plane:
            if len(row) != nz:
                raise ValueError("Ragged 3D volume along axis 2")
            flat.extend(float(v) for v in row)
    if sys.byteorder != "little":
        flat.byteswap()
    return base64.b64encode(flat.tobytes()).decode("ascii"), (nx, ny, nz)


def _decode_f32_le_b64(b64_str: str, shape: tuple[int, int] | None = None, as_numpy: bool = True) -> Any:
    raw = base64.b64decode(b64_str)
    if as_numpy and _np is not None:
        arr = _np.frombuffer(raw, dtype="<f4").copy()
        if shape is not None and arr.size == shape[0] * shape[1]:
            return arr.reshape(shape)
        return arr
    vals = array.array("f")
    vals.frombytes(raw)
    if sys.byteorder != "little":
        vals.byteswap()
    return list(vals)


class CgsClient:
    """Zero-dependency Python client for Cosmic Gas Studio (`cgs-server`)."""

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8795",
        *,
        token: str | None = None,
        timeout: float = 30.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token if token is not None else os.environ.get("CGS_LIVE_TOKEN") or None
        self.timeout = timeout
        self._ws: _StdlibWebSocket | None = None
        self._rpc_id = 1
        self.notifications: list[dict[str, Any]] = []

    def close(self) -> None:
        if self._ws is not None:
            self._ws.close()
            self._ws = None

    def __enter__(self) -> CgsClient:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def _ws_url(self) -> str:
        parsed = urllib.parse.urlparse(self.base_url)
        scheme = "wss" if parsed.scheme == "https" else "ws"
        host = parsed.hostname or "127.0.0.1"
        port = f":{parsed.port}" if parsed.port else ""
        return f"{scheme}://{host}{port}/ws/live"

    def _request_json(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        query: dict[str, Any] | None = None,
    ) -> Any:
        url = f"{self.base_url}{path}"
        if query:
            clean_q = {k: str(v) for k, v in query.items() if v is not None}
            if clean_q:
                url = f"{url}?{urllib.parse.urlencode(clean_q)}"

        headers = {"Accept": "application/json"}
        data: bytes | None = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read()
                return json.loads(raw.decode("utf-8")) if raw else {}
        except urllib.error.HTTPError as exc:
            raw_err = exc.read().decode("utf-8", errors="replace")
            try:
                err_payload = json.loads(raw_err)
                msg = str(err_payload.get("error", raw_err))
            except Exception:  # noqa: BLE001
                err_payload = raw_err
                msg = raw_err or exc.reason
            raise CgsError(exc.code, msg, err_payload) from exc

    def _rpc(self, method: str, params: dict[str, Any] | None = None) -> Any:
        if self._ws is None:
            ws = _StdlibWebSocket(self._ws_url(), token=self.token, timeout=self.timeout)
            ws.connect()
            self._ws = ws

        req_id = self._rpc_id
        self._rpc_id += 1
        self._ws.send_text(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": method,
                    "params": params or {},
                }
            )
        )
        while True:
            msg = json.loads(self._ws.recv_text())
            if msg.get("id") == req_id:
                if "error" in msg and msg["error"] is not None:
                    err = msg["error"]
                    raise LiveRpcError(
                        int(err.get("code", -32000)),
                        str(err.get("message", "Unknown JSON-RPC error")),
                        err.get("data"),
                    )
                return msg.get("result")
            self.notifications.append(msg)

    # ── Core REST Methods ──────────────────────────────────────────────────

    def health(self) -> dict[str, Any]:
        """Return server health, engine version, and active status (`GET /api/health`)."""
        return self._request_json("GET", "/api/health")

    def list_objects(self, scale: str | None = None) -> dict[str, Any]:
        """List available catalog objects from `/api/catalogs` (optionally filtered by scale)."""
        data = self._request_json("GET", "/api/catalogs")
        if scale is None:
            return data
        target = scale.strip().upper()
        if isinstance(data, dict) and isinstance(data.get("entries"), list):
            filtered = [
                e for e in data["entries"] if str(e.get("scale", "")).upper() == target
            ]
            return {**data, "entries": filtered, "count": len(filtered)}
        return data

    def load_snapshot(
        self,
        path: str,
        *,
        max_cells: int | None = None,
        demo: str | None = None,
    ) -> dict[str, Any]:
        """Load a local simulation snapshot (`.hdf5`, `.fits`, `.npz`, `.cgs-snap`) or demo."""
        if demo is not None:
            return self._request_json("POST", "/api/snapshot/open", {"demo": demo})
        payload: dict[str, Any] = {"path": path}
        if max_cells is not None:
            payload["max_cells"] = int(max_cells)
        return self._request_json("POST", "/api/simulation/open", payload)

    def cast_ray(
        self,
        *,
        origin_kpc: Sequence[float] = (-200.0, 45.0, 0.0),
        direction: Sequence[float] = (1.0, 0.0, 0.0),
        length_kpc: float = 400.0,
        object_id: str | None = None,
        scale: str | None = None,
        suite: str | None = None,
        box_size: float | None = None,
        redshift: float | None = None,
        resolving_power: float | None = 20_000.0,
        snr: float | None = 30.0,
        b_turb_kms: float = 5.0,
        model: str | None = None,
        include_samples: bool = False,
    ) -> dict[str, Any]:
        """Trace a 3D sightline and synthesize all 16 ions via `POST /api/ray/cast`."""
        ray: dict[str, Any] = {
            "origin_kpc": [float(v) for v in origin_kpc],
            "direction": [float(v) for v in direction],
            "length_kpc": float(length_kpc),
        }
        if redshift is not None:
            ray["redshift"] = float(redshift)

        synthesis: dict[str, Any] = {
            "v_min_kms": -600.0,
            "v_max_kms": 600.0,
            "num_pixels": 601,
            "b_turb_kms": float(b_turb_kms),
            "resolving_power": resolving_power,
            "snr": snr,
            "noise_seed": 2026,
            "run_voigt_fit": False,
        }
        body: dict[str, Any] = {
            "ray": ray,
            "synthesis": synthesis,
            "include_samples": bool(include_samples),
        }
        if object_id is not None:
            body["object_id"] = object_id
        if scale is not None:
            body["scale"] = scale
        if suite is not None:
            body["suite"] = suite
        if box_size is not None:
            body["box_size"] = float(box_size)
        if model is not None:
            body["model"] = model
        return self._request_json("POST", "/api/ray/cast", body)

    def radial_profiles(
        self,
        *,
        object_id: str | None = None,
        scale: str | None = None,
        suite: str | None = None,
        n_bins: int = 24,
        r_min_kpc: float | None = None,
        r_max_kpc: float | None = None,
    ) -> dict[str, Any]:
        """Compute thermodynamic & metallic radial shell profiles (`POST /api/analysis/radial-profiles`)."""
        body: dict[str, Any] = {"n_bins": int(n_bins)}
        if object_id is not None:
            body["object_id"] = object_id
        if scale is not None:
            body["scale"] = scale
        if suite is not None:
            body["suite"] = suite
        if r_min_kpc is not None:
            body["r_min_kpc"] = float(r_min_kpc)
        if r_max_kpc is not None:
            body["r_max_kpc"] = float(r_max_kpc)
        return self._request_json("POST", "/api/analysis/radial-profiles", body)

    def load_catalog(
        self,
        path: str,
        *,
        snapshot: int | None = None,
        group: str | None = None,
        max_rows: int = 100_000,
    ) -> dict[str, Any]:
        """Load a supplementary TNG / CAESAR / SIMBA HDF5 catalog (`POST /api/catalog/load`)."""
        body: dict[str, Any] = {"path": path, "max_rows": int(max_rows)}
        if snapshot is not None:
            body["snapshot"] = int(snapshot)
        if group is not None:
            body["group"] = group
        return self._request_json("POST", "/api/catalog/load", body)

    # ── Wave 33 Interop: Trident LightRay, 3D FITS IFU, NumPy Volume Push ──

    def load_trident_lightray(
        self,
        path: str | None = None,
        *,
        payload: dict[str, Any] | None = None,
        model: str | None = None,
        resolving_power: float | None = 20_000.0,
        snr: float | None = 30.0,
        include_samples: bool = False,
    ) -> dict[str, Any]:
        """Import a `yt`/`Trident` `.h5` or JSON LightRay into CGS's 16-ion exact Voigt synthesizer."""
        body: dict[str, Any] = {
            "include_samples": bool(include_samples),
            "synthesis": {
                "v_min_kms": -600.0,
                "v_max_kms": 600.0,
                "num_pixels": 601,
                "b_turb_kms": 5.0,
                "resolving_power": resolving_power,
                "snr": snr,
                "noise_seed": 2026,
                "run_voigt_fit": False,
            },
        }
        if path is not None:
            body["path"] = path
        if payload is not None:
            body["payload"] = payload
        if model is not None:
            body["model"] = model
        return self._request_json("POST", "/api/trident/load-lightray", body)

    def load_ifu(
        self,
        path: str | None = None,
        *,
        demo: str | None = None,
        sigma_clip: float = 2.5,
    ) -> dict[str, Any]:
        """Load a 3D FITS IFU/radio datacube (MUSE, KCWI, MaNGA, ALMA, VLA) or `demo='muse_halpha'`."""
        body: dict[str, Any] = {"sigma_clip": float(sigma_clip)}
        if path is not None:
            body["path"] = path
        elif demo is not None:
            body["demo"] = demo
        else:
            body["demo"] = "muse_halpha"
        return self._request_json("POST", "/api/ifu/load", body)

    def ifu_moments(
        self,
        *,
        ch_min: int | None = None,
        ch_max: int | None = None,
        channel: int | None = None,
        sigma_clip: float = 2.5,
    ) -> dict[str, Any]:
        """Recompute Moment-0/1/2 maps and channel slice on the active IFU datacube."""
        body: dict[str, Any] = {"sigma_clip": float(sigma_clip)}
        if ch_min is not None:
            body["ch_min"] = int(ch_min)
        if ch_max is not None:
            body["ch_max"] = int(ch_max)
        if channel is not None:
            body["channel"] = int(channel)
        return self._request_json("POST", "/api/ifu/moments", body)

    def ifu_spaxel(
        self,
        x: int,
        y: int,
        *,
        box_radius: int = 0,
        ch_min: int | None = None,
        ch_max: int | None = None,
    ) -> dict[str, Any]:
        """Extract 1D spaxel spectrum at `(x, y)` averaged over `(2*box_radius + 1)^2` pixels."""
        body: dict[str, Any] = {"x": int(x), "y": int(y), "box_radius": int(box_radius)}
        if ch_min is not None:
            body["ch_min"] = int(ch_min)
        if ch_max is not None:
            body["ch_max"] = int(ch_max)
        return self._request_json("POST", "/api/ifu/spaxel", body)

    def push_numpy_volume(
        self,
        arr: Any,
        *,
        name: str = "numpy-volume",
        field_name: str = "nh",
        half_extent_kpc: float = 100.0,
        redshift: float = 0.0,
        temp_k: float | None = None,
        metallicity_zsun: float | None = None,
    ) -> dict[str, Any]:
        """Push an arbitrary 3D NumPy array (or nested 3D list) into the active CGS server session."""
        data_b64, (nx, ny, nz) = _encode_f32_le_b64(arr)
        body: dict[str, Any] = {
            "name": name,
            "nx": nx,
            "ny": ny,
            "nz": nz,
            "field_name": field_name,
            "half_extent_kpc": float(half_extent_kpc),
            "data_b64": data_b64,
            "redshift": float(redshift),
        }
        if temp_k is not None:
            body["temp_k"] = float(temp_k)
        if metallicity_zsun is not None:
            body["metallicity_zsun"] = float(metallicity_zsun)
        return self._request_json("POST", "/api/volume/push-raw", body)

    # ── Live `/ws/live` JSON-RPC 2.0 Control Plane ─────────────────────────

    def get_live_state(self) -> dict[str, Any]:
        """Fetch live session state via `/ws/live` JSON-RPC 2.0."""
        return self._rpc("get_state")

    def set_camera(
        self,
        *,
        preset: str | None = None,
        projection: str | None = None,
        fov: float | None = None,
        azimuth: float | None = None,
        elevation: float | None = None,
        distance: float | None = None,
        start_dist: float | None = None,
        dist_max: float | None = None,
        sequence: int | None = None,
    ) -> dict[str, Any]:
        """Update the live 3D camera over `/ws/live` JSON-RPC 2.0."""
        params: dict[str, Any] = {}
        if preset is not None:
            params["preset"] = preset
        if projection is not None:
            params["projection"] = projection
        if fov is not None:
            params["fov"] = float(fov)
        if azimuth is not None:
            params["azimuth"] = float(azimuth)
        if elevation is not None:
            params["elevation"] = float(elevation)
        if distance is not None:
            params["distance"] = float(distance)
        if start_dist is not None:
            params["start_dist"] = float(start_dist)
        if dist_max is not None:
            params["dist_max"] = float(dist_max)
        if sequence is not None:
            params["sequence"] = int(sequence)
        return self._rpc("set_camera", params)

    def get_frame(
        self,
        *,
        nx: int = 48,
        ny: int = 48,
        field: str | None = None,
        components: Iterable[str] = ("value", "weight"),
        as_numpy: bool = True,
    ) -> dict[str, Any]:
        """Retrieve a live 2D projection frame from `/ws/live` (`numpy.ndarray` when numpy is installed)."""
        params: dict[str, Any] = {
            "nx": int(nx),
            "ny": int(ny),
            "components": list(components),
        }
        if field is not None:
            params["field"] = field
        res = self._rpc("get_frame", params)
        shape = (int(res.get("ny", ny)), int(res.get("nx", nx)))
        out = dict(res)
        if "value_f32_b64" in res:
            out["value"] = _decode_f32_le_b64(res["value_f32_b64"], shape=shape, as_numpy=as_numpy)
        if "weight_f32_b64" in res:
            out["weight"] = _decode_f32_le_b64(res["weight_f32_b64"], shape=shape, as_numpy=as_numpy)
        return out
