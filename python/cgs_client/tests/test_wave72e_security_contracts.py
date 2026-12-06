"""Wave-72E security & API contract unit tests for cgs_client.tools and cgs_client.client."""

from __future__ import annotations

import base64
import json
import struct
import time
import pytest

from cgs_client.client import (
    CgsClient,
    MAX_SKIPPED_NOTIFICATIONS,
    MAX_WS_CONTROL_FRAMES,
    MAX_WS_FRAME_BYTES,
    _StdlibWebSocket,
    _decode_f32_le_b64,
    _encode_f32_le_b64,
    _encode_query_params,
    validate_base_url,
)
from cgs_client.tools import (
    compute_rest_wavelength,
    equiv_width_to_linear_log_n,
    virial_radius_kpc,
)


# ── tools.py NaN / Inf / bool / OverflowError guards ──────────────────────────


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), True, False])
def test_compute_rest_wavelength_rejects_non_finite_and_bool(bad):
    with pytest.raises(ValueError):
        compute_rest_wavelength(bad, 0.5)
    with pytest.raises(ValueError):
        compute_rest_wavelength(1215.67, bad)


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), True, False])
def test_virial_radius_kpc_rejects_non_finite_and_bool(bad):
    with pytest.raises(ValueError):
        virial_radius_kpc(bad)
    with pytest.raises(ValueError):
        virial_radius_kpc(12.0, redshift=bad)
    with pytest.raises(ValueError):
        virial_radius_kpc(12.0, overdensity=bad)
    with pytest.raises(ValueError):
        virial_radius_kpc(12.0, h0_kms_mpc=bad)


def test_virial_radius_kpc_rejects_overflow_halo_mass_with_value_error():
    with pytest.raises(ValueError):
        virial_radius_kpc(1000.0)
    with pytest.raises(ValueError):
        virial_radius_kpc(-10.0)


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), True, False])
def test_equiv_width_to_linear_log_n_rejects_non_finite_and_bool(bad):
    with pytest.raises(ValueError):
        equiv_width_to_linear_log_n(bad, 1215.67, 0.416)
    with pytest.raises(ValueError):
        equiv_width_to_linear_log_n(0.1, bad, 0.416)
    with pytest.raises(ValueError):
        equiv_width_to_linear_log_n(0.1, 1215.67, bad)


# ── client.py validate_base_url & query/volume/method validation ────────────


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://127.0.0.1:8790\r\nX-Injected: 1",
        "http://127.0.0.1:8790\n",
        "http://127.0.0.1:8790?a=1",
        "http://127.0.0.1:8790#frag",
        "http://user:pass@127.0.0.1:8790",
        "https://token@example.org",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:0",
    ],
)
def test_validate_base_url_rejects_crlf_query_fragment_and_credentials(bad_url):
    with pytest.raises(ValueError):
        validate_base_url(bad_url)


def test_encode_f32_le_b64_rejects_nan_inf_and_voxel_overflow():
    with pytest.raises(ValueError, match="non-finite|finite"):
        _encode_f32_le_b64([[[1.0, float("nan")]]])
    with pytest.raises(ValueError, match="non-finite|finite"):
        _encode_f32_le_b64([[[float("inf")]]])

    np = pytest.importorskip("numpy")
    arr_nan = np.ones((2, 2, 2), dtype=np.float32)
    arr_nan[0, 0, 0] = np.nan
    with pytest.raises(ValueError, match="non-finite"):
        _encode_f32_le_b64(arr_nan)

    # 129 * 128 * 128 > 128^3
    too_big = np.zeros((129, 128, 128), dtype=np.float32)
    with pytest.raises(ValueError, match="exceeds maximum"):
        _encode_f32_le_b64(too_big)


def test_decode_f32_le_b64_checks_alignment_and_size():
    # 3 bytes is not a multiple of 4
    bad_aligned = base64.b64encode(b"\x00\x01\x02").decode("ascii")
    with pytest.raises(ValueError, match="multiple of 4"):
        _decode_f32_le_b64(bad_aligned)

    # Oversized payload (> MAX_WS_FRAME_BYTES)
    oversized = base64.b64encode(b"\x00" * (MAX_WS_FRAME_BYTES + 4)).decode("ascii")
    with pytest.raises(ValueError, match="exceeds"):
        _decode_f32_le_b64(oversized)


def test_encode_query_params_rejects_non_finite_floats():
    with pytest.raises(ValueError):
        _encode_query_params({"impact_b": float("nan")})
    with pytest.raises(ValueError):
        _encode_query_params({"azimuth_deg": float("inf")})
    assert _encode_query_params({"impact_b": 0.25, "none_key": None}) == {"impact_b": "0.25"}


def test_client_methods_validate_domains_and_reject_bool_for_int():
    client = CgsClient("http://127.0.0.1:8790")

    # push_numpy_volume
    vol = [[[1.0]]]
    with pytest.raises(ValueError):
        client.push_numpy_volume(vol, half_extent_kpc=-10.0)
    with pytest.raises(ValueError):
        client.push_numpy_volume(vol, redshift=-0.1)
    with pytest.raises(ValueError):
        client.push_numpy_volume(vol, temp_k=0.0)

    # cast_ray
    with pytest.raises(ValueError):
        client.cast_ray(origin_kpc=(0.0, 0.0))
    with pytest.raises(ValueError):
        client.cast_ray(direction=(0.0, 0.0, 0.0))
    with pytest.raises(ValueError):
        client.cast_ray(length_kpc=-5.0)
    with pytest.raises(ValueError):
        client.cast_ray(origin_kpc=(float("nan"), 0.0, 0.0))

    # radial_profiles
    with pytest.raises(ValueError):
        client.radial_profiles(n_bins=0)
    with pytest.raises(ValueError):
        client.radial_profiles(n_bins=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        client.radial_profiles(r_min_kpc=50.0, r_max_kpc=10.0)

    # get_frame
    with pytest.raises(ValueError):
        client.get_frame(nx=0, ny=16)
    with pytest.raises(ValueError):
        client.get_frame(nx=True, ny=16)  # type: ignore[arg-type]


# ── WebSocket & RPC deadline / control-frame / notification caps ────────────


def _make_server_ws_frame(opcode: int, payload: bytes = b"", fin: bool = True) -> bytes:
    b1 = (0x80 if fin else 0x00) | (opcode & 0x0F)
    length = len(payload)
    if length < 126:
        return bytes([b1, length]) + payload
    return bytes([b1, 126]) + struct.pack("!H", length) + payload


class _FakeSocket:
    def __init__(self, stream: bytes):
        self._stream = bytearray(stream)
        self.sent = bytearray()
        self.timeout_calls: list[float] = []
        self.closed = False

    def settimeout(self, t: float) -> None:
        self.timeout_calls.append(t)

    def recv(self, n: int) -> bytes:
        if not self._stream:
            return b""
        chunk = bytes(self._stream[:n])
        del self._stream[:n]
        return chunk

    def sendall(self, data: bytes) -> None:
        self.sent.extend(data)

    def close(self) -> None:
        self.closed = True


def test_ws_recv_text_rejects_unknown_opcode_and_caps_control_frames():
    # Unknown opcode 0x3 must raise ConnectionError instead of looping forever
    ws = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
    ws._sock = _FakeSocket(_make_server_ws_frame(0x3, b"bad"))  # type: ignore[assignment]
    with pytest.raises(ConnectionError, match="Unsupported WebSocket opcode"):
        ws.recv_text()

    # Too many consecutive Ping/Pong frames must raise ConnectionError
    pongs = b"".join(_make_server_ws_frame(0xA, b"") for _ in range(MAX_WS_CONTROL_FRAMES + 2))
    ws2 = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
    ws2._sock = _FakeSocket(pongs)  # type: ignore[assignment]
    with pytest.raises(ConnectionError, match="consecutive control frames"):
        ws2.recv_text()

    # Expired monotonic deadline must raise TimeoutError immediately
    ws3 = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
    ws3._sock = _FakeSocket(_make_server_ws_frame(0x1, b"hello"))  # type: ignore[assignment]
    with pytest.raises(TimeoutError):
        ws3.recv_text(deadline=time.monotonic() - 1.0)


def test_rpc_caps_skipped_notifications():
    class _FloodWs:
        def __init__(self) -> None:
            self.closed = False

        def send_text(self, text: str) -> None:
            pass

        def recv_text(self, *, deadline: float | None = None) -> str:
            return json.dumps({"jsonrpc": "2.0", "method": "notify", "params": {}})

        def close(self) -> None:
            self.closed = True

    client = CgsClient("http://127.0.0.1:8790", timeout=5.0)
    client._ws = _FloodWs()  # type: ignore[assignment]
    with pytest.raises(ConnectionError, match="skipped notifications"):
        client._rpc("get_state")
    assert len(client.notifications) == MAX_SKIPPED_NOTIFICATIONS


def test_numpy_numeric_scalars_accepted_and_nonfinite_or_bool_rejected():
    np = pytest.importorskip("numpy")
    from cgs_client.client import (
        _encode_query_params,
        _validate_finite_float,
        _validate_positive_int,
        _validate_vec3,
    )

    assert _validate_finite_float(np.float32(1.5), "x") == pytest.approx(1.5)
    assert _validate_finite_float(np.int64(7), "x") == 7.0
    assert _validate_vec3(np.array([1.0, -2.5, 3.25], dtype=np.float32), "start_kpc") == [
        pytest.approx(1.0),
        pytest.approx(-2.5),
        pytest.approx(3.25),
    ]
    ival = _validate_positive_int(np.int64(64), "nx")
    assert ival == 64 and type(ival) is int

    # Tools SDK also accepts finite NumPy scalars
    rest = compute_rest_wavelength(np.float32(2431.34), np.float64(1.0))
    assert rest["rest_wavelength_angstrom"] == pytest.approx(1215.67, rel=1e-4)

    # Reject NumPy NaN, Inf, and bool_
    with pytest.raises(ValueError):
        _validate_finite_float(np.float32("nan"), "x")
    with pytest.raises(ValueError):
        _validate_finite_float(np.float64("inf"), "x")
    with pytest.raises(ValueError):
        _validate_finite_float(np.bool_(True), "x")
    with pytest.raises(ValueError):
        _validate_positive_int(np.bool_(True), "nx")
    with pytest.raises(ValueError):
        _encode_query_params({"z": np.float32("nan")})
    with pytest.raises(ValueError):
        compute_rest_wavelength(np.float32("nan"), 0.5)
    with pytest.raises(ValueError):
        compute_rest_wavelength(np.bool_(True), 0.5)  # type: ignore[arg-type]
