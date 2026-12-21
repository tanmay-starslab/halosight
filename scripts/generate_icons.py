#!/usr/bin/env python3
"""
Generate HaloSight native OS app icons (PNG, ICO, ICNS) for Tauri v2.

By default, derives all icon targets from the existing HaloSight Solar Sapphire
master artwork (preferring `ui/public/halosight-logo-solar-sapphire.png`,
`src-tauri/icons/icon.png`, or `ui/public/brand/halosight-solar-sapphire.png`)
so running `make icons` never clobbers the HaloSight branding with legacy
procedural artwork. Pass `--legacy-procedural` to force the legacy fallback
renderer.

Targets generated under `src-tauri/icons/`:
  - src-tauri/icons/icon.png        (1024x1024 RGBA)
  - src-tauri/icons/32x32.png       (32x32 RGBA)
  - src-tauri/icons/128x128.png     (128x128 RGBA)
  - src-tauri/icons/128x128@2x.png  (256x256 RGBA)
  - src-tauri/icons/icon.ico        (multi-size Windows ICO: 16, 32, 48, 64, 128, 256)
  - src-tauri/icons/icon.icns       (Apple ICNS with ic07, ic08, ic09, ic10 PNG chunks)
"""

from __future__ import annotations

import argparse
import io
import math
import struct
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

REPO_ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = REPO_ROOT / "src-tauri" / "icons"
HALOSIGHT_SOURCE_CANDIDATES = (
    REPO_ROOT / "ui" / "public" / "halosight-logo-solar-sapphire.png",
    ICONS_DIR / "icon.png",
    REPO_ROOT / "ui" / "public" / "brand" / "halosight-solar-sapphire.png",
)

SUPERSAMPLE = 2048


def _hex_to_rgb01(hex_color: str) -> np.ndarray:
    h = hex_color.removeprefix("#")
    if len(h) != 6:
        raise ValueError(f"Expected 6-digit hex color, got {hex_color!r}")
    try:
        vals = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    except ValueError as exc:
        raise ValueError(f"Invalid hex color {hex_color!r}") from exc
    return np.array(vals, dtype=np.float32)


def _smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    if not (math.isfinite(edge0) and math.isfinite(edge1)) or edge1 == edge0:
        raise ValueError(f"Invalid smoothstep edges: edge0={edge0!r}, edge1={edge1!r}")
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _rounded_square_sdf(x: np.ndarray, y: np.ndarray, half_size: float, radius: float) -> np.ndarray:
    """Signed distance field for a rounded square centered at (0, 0)."""
    qx = np.abs(x) - (half_size - radius)
    qy = np.abs(y) - (half_size - radius)
    outside = np.hypot(np.maximum(qx, 0.0), np.maximum(qy, 0.0))
    inside = np.minimum(np.maximum(qx, qy), 0.0)
    return outside + inside - radius


def render_master_icon(size: int = SUPERSAMPLE) -> Image.Image:
    """Render the 2048x2048 supersampled RGBA master artwork."""
    if size <= 0:
        raise ValueError(f"Icon size must be positive, got {size}")
    # Normalized coordinate grid in [-1, 1]
    coords = np.linspace(-1.0, 1.0, size, dtype=np.float32)
    xx, yy = np.meshgrid(coords, coords)
    px = 2.0 / size  # 1 pixel in normalized units

    # Palette (museum-grade obsidian, graphite, warm alabaster, pale gold, hairline white)
    col_obsidian = _hex_to_rgb01("#0e0e11")
    col_obsidian_center = _hex_to_rgb01("#15151a")
    col_border = _hex_to_rgb01("#2a2a30")
    col_alabaster = _hex_to_rgb01("#f5efe6")
    col_gold = _hex_to_rgb01("#d9a441")
    col_deep_gold = _hex_to_rgb01("#9c6d24")
    col_beam = _hex_to_rgb01("#f4f4f5")

    # 1. Deep matte obsidian rounded-square tile with crisp 1px graphite border
    # Slight inset (~3.5%) so the tile breathes cleanly in macOS/Windows/Linux docks
    half_tile = 0.925
    corner_r = 0.22 * (half_tile * 2.0)
    sdf_tile = _rounded_square_sdf(xx, yy, half_tile, corner_r)

    # Anti-aliased tile alpha mask
    tile_alpha = 1.0 - _smoothstep(-px * 0.75, px * 0.75, sdf_tile)

    # Subtle radial vignette inside obsidian tile for tactile matte depth
    r_tile = np.hypot(xx, yy)
    radial_lift = np.exp(-(r_tile**2) / (2.0 * 0.52**2))
    canvas = (
        col_obsidian[None, None, :] * (1.0 - 0.55 * radial_lift[:, :, None])
        + col_obsidian_center[None, None, :] * (0.55 * radial_lift[:, :, None])
    )

    # Crisp 1px graphite border (2px at 2048 -> razor-sharp 1px at 1024)
    border_width = 2.4 * px
    border_outer = 1.0 - _smoothstep(-px * 0.7, px * 0.7, sdf_tile)
    border_inner = 1.0 - _smoothstep(-px * 0.7, px * 0.7, sdf_tile + border_width)
    border_mask = np.clip(border_outer - border_inner, 0.0, 1.0)

    # Subtle top-edge specular whisper on border for architectural glass/metal precision
    top_whisper = np.clip((-yy + 0.35) / 1.35, 0.0, 1.0) * 0.14
    border_col = col_border[None, None, :] * (1.0 + top_whisper[:, :, None])
    canvas = canvas * (1.0 - border_mask[:, :, None]) + border_col * border_mask[:, :, None]

    # 2. Elliptical galaxy / circumgalactic halo ring (tilted -26 deg)
    tilt = math.radians(-26.0)
    ct, st = math.cos(tilt), math.sin(tilt)
    gx = xx * ct - yy * st
    gy = xx * st + yy * ct

    # Elliptical coordinates (major axis a = 0.56, minor axis b = 0.255)
    a_ring = 0.565
    b_ring = 0.255
    ell_r = np.hypot(gx / a_ring, gy / b_ring)
    theta = np.arctan2(gy / b_ring, gx / a_ring)

    # Soft broad astronomical circumgalactic halo glow (warm pale gold)
    halo_glow = np.exp(-((ell_r - 0.85) ** 2) / (2.0 * 0.42**2)) * 0.20
    core_halo = np.exp(-(r_tile**2) / (2.0 * 0.28**2)) * 0.26

    # Primary luminous elliptical ring with delicate azimuthal brightness modulation
    # (subtle relativistic/perspective brightening on the approaching/near limb)
    azimuth_mod = 0.78 + 0.22 * np.cos(theta - 0.55) + 0.09 * np.cos(2.0 * theta + 0.4)
    # Distance to ellipse perimeter approximated accurately via gradient normalization
    grad_norm = np.hypot(gx / (a_ring * a_ring), gy / (b_ring * b_ring)) + 1e-6
    ring_dist = np.abs(ell_r - 1.0) / (grad_norm * 1.0)

    # Layered ring profile: razor-crisp alabaster filament + warm gold corona + outer whisper
    ring_core = np.exp(-(ring_dist**2) / (2.0 * 0.0115**2)) * azimuth_mod
    ring_mid = np.exp(-(ring_dist**2) / (2.0 * 0.036**2)) * (0.72 + 0.28 * azimuth_mod)
    ring_outer = np.exp(-(ring_dist**2) / (2.0 * 0.088**2)) * 0.40

    # Faint secondary inner halo arc (gives genuine observatory-plate depth)
    inner_r = np.hypot(gx / (a_ring * 0.64), gy / (b_ring * 0.64))
    inner_grad = np.hypot(gx / ((a_ring * 0.64) ** 2), gy / ((b_ring * 0.64) ** 2)) + 1e-6
    inner_dist = np.abs(inner_r - 1.0) / inner_grad
    inner_arc = np.exp(-(inner_dist**2) / (2.0 * 0.018**2)) * (0.30 + 0.16 * np.sin(theta + 0.8))

    # Accumulate luminous warm-alabaster & pale-gold glow (additive screen-like)
    glow_layer = np.zeros_like(canvas)
    glow_layer += col_deep_gold[None, None, :] * (halo_glow[:, :, None] + ring_outer[:, :, None] * 0.45)
    glow_layer += col_gold[None, None, :] * (
        core_halo[:, :, None] * 0.72
        + ring_mid[:, :, None] * 0.68
        + inner_arc[:, :, None] * 0.42
    )
    glow_layer += col_alabaster[None, None, :] * (ring_core[:, :, None] * 0.92 + inner_arc[:, :, None] * 0.18)

    # 3. Crisp central galactic core with soft Gaussian astronomical PSF
    # Slightly elliptical bulge aligned with the ring
    r_bulge = np.hypot(gx / 1.18, gy / 0.88)
    core_outer_glow = np.exp(-(r_bulge**2) / (2.0 * 0.135**2)) * 0.52
    core_inner = np.exp(-(r_bulge**2) / (2.0 * 0.048**2)) * 0.95
    core_nucleus = np.exp(-(r_tile**2) / (2.0 * 0.022**2)) * 1.15

    glow_layer += col_gold[None, None, :] * core_outer_glow[:, :, None]
    glow_layer += col_alabaster[None, None, :] * (core_inner[:, :, None] * 0.78 + core_nucleus[:, :, None] * 0.95)

    # Apply soft Gaussian bloom to a copy of the astronomical glow layer for optical realism
    glow_u8 = np.clip(glow_layer * 255.0, 0, 255).astype(np.uint8)
    bloom_img = Image.fromarray(glow_u8, mode="RGB").filter(ImageFilter.GaussianBlur(radius=size * 0.016))
    bloom_arr = np.asarray(bloom_img, dtype=np.float32) / 255.0

    # Composite glow + bloom softly onto obsidian tile
    canvas = canvas + glow_layer * 0.92 + bloom_arr * 0.34

    # 4. Precision diagonal hairline sightline beam (#f4f4f5) piercing the halo
    # Angle: +38 degrees from horizontal (distinctly crossing the -26 deg elliptical halo)
    beam_angle = math.radians(38.0)
    ux, uy = math.cos(beam_angle), math.sin(beam_angle)
    # Offset slightly off-center (impact parameter b = 0.115) so it pierces the halo & inner ring
    # without obscuring the crisp central nucleus — just like a real quasar sightline!
    b_offset = -0.115
    # Signed perpendicular distance & along-beam coordinate s
    d_perp = -xx * uy + yy * ux - b_offset
    s_along = xx * ux + yy * uy

    # Taper beam cleanly inside the rounded tile so it stops gracefully before the graphite rim
    beam_extent = 0.78
    beam_taper = (1.0 - _smoothstep(beam_extent - 0.16, beam_extent, np.abs(s_along)))

    # 3 subtle spectral absorption notches/ticks along the sightline beam
    # Placed at three physically evocative positions: foreground halo, inner disk limb, background halo
    notch_positions = [-0.37, 0.06, 0.41]
    notch_gap = np.ones_like(s_along)
    tick_layer = np.zeros_like(s_along)

    for idx, s0 in enumerate(notch_positions):
        ds = s_along - s0
        # Subtle narrow absorption notch interrupting the beam core slightly
        notch_w = 0.011 if idx == 1 else 0.0085
        gap = 1.0 - 0.68 * np.exp(-(ds**2) / (2.0 * notch_w**2))
        notch_gap *= gap

        # Precision orthogonal spectral tick mark (instrument reticle aesthetic)
        tick_len = 0.044 if idx == 1 else 0.032
        tick_thick = 0.0042
        tick_along = np.exp(-(ds**2) / (2.0 * tick_thick**2))
        tick_perp = 1.0 - _smoothstep(tick_len * 0.65, tick_len, np.abs(d_perp))
        # Leave tiny micro-separation or crisp cross at the notch
        tick_layer = np.maximum(tick_layer, tick_along * tick_perp * 0.88)

    # Hairline beam core + ultra-subtle optical sheen
    beam_core = np.exp(-(d_perp**2) / (2.0 * 0.0042**2)) * beam_taper * notch_gap
    beam_sheen = np.exp(-(d_perp**2) / (2.0 * 0.016**2)) * beam_taper * 0.22
    # Small crisp diamond/point endpoint glints at both ends of the sightline (quasar -> observer)
    end_a = np.exp(-((s_along + 0.66) ** 2 + d_perp**2) / (2.0 * 0.010**2)) * 0.75
    end_b = np.exp(-((s_along - 0.66) ** 2 + d_perp**2) / (2.0 * 0.010**2)) * 0.75

    beam_intensity = np.clip(beam_core * 0.94 + beam_sheen + tick_layer * beam_taper + end_a + end_b, 0.0, 1.0)
    canvas = canvas * (1.0 - beam_intensity[:, :, None] * 0.82) + col_beam[None, None, :] * beam_intensity[:, :, None]

    # Re-apply crisp 1px graphite rim on top so glow never bleeds over the architectural border
    canvas = canvas * (1.0 - border_mask[:, :, None]) + border_col * border_mask[:, :, None]

    # Soft filmic highlight roll-off to prevent harsh clipping while keeping alabaster luminous
    canvas = np.clip(canvas, 0.0, 1.0)
    rgb_u8 = np.round(canvas * 255.0).astype(np.uint8)
    alpha_u8 = np.round(np.clip(tile_alpha, 0.0, 1.0) * 255.0).astype(np.uint8)

    rgba = np.dstack([rgb_u8, alpha_u8])
    return Image.fromarray(rgba, mode="RGBA")


def write_icns(master: Image.Image, out_path: Path) -> None:
    """Write a valid Apple ICNS binary containing ic07 (128), ic08 (256), ic09 (512), ic10 (1024) PNG chunks."""
    chunk_specs = [
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
        (b"ic10", 1024),
    ]
    chunks: list[bytes] = []
    for ostype, dim in chunk_specs:
        resized = master.resize((dim, dim), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        resized.save(buf, format="PNG", optimize=True)
        png_bytes = buf.getvalue()
        chunk_len = 8 + len(png_bytes)
        chunks.append(struct.pack(">4sI", ostype, chunk_len) + png_bytes)

    body = b"".join(chunks)
    total_len = 8 + len(body)
    icns_data = struct.pack(">4sI", b"icns", total_len) + body
    out_path.write_bytes(icns_data)


def verify_icns(path: Path) -> list[tuple[str, int]]:
    """Parse and validate Apple ICNS header and chunk table."""
    data = path.read_bytes()
    if len(data) < 8:
        raise ValueError(f"ICNS file too short ({len(data)} bytes); expected at least 8-byte header")
    magic, total_len = struct.unpack(">4sI", data[:8])
    if magic != b"icns":
        raise ValueError(f"Invalid ICNS magic: {magic!r}")
    if total_len != len(data):
        raise ValueError(f"ICNS length mismatch: header={total_len}, actual={len(data)}")

    found: list[tuple[str, int]] = []
    offset = 8
    while offset < len(data):
        if offset + 8 > len(data):
            raise ValueError(f"Truncated ICNS chunk header at offset {offset}")
        ostype, chunk_len = struct.unpack(">4sI", data[offset : offset + 8])
        if chunk_len < 8:
            raise ValueError(f"Invalid ICNS chunk length {chunk_len} for {ostype!r} at offset {offset}")
        if offset + chunk_len > len(data):
            raise ValueError(
                f"Truncated ICNS chunk {ostype!r}: ends at {offset + chunk_len}, actual={len(data)}"
            )
        payload = data[offset + 8 : offset + chunk_len]
        if payload[:8] != b"\x89PNG\r\n\x1a\n":
            raise ValueError(f"ICNS chunk {ostype!r} is not a valid PNG")
        found.append((ostype.decode("ascii"), chunk_len))
        offset += chunk_len
    return found


def resolve_master_icon(source: Path | None, legacy_procedural: bool) -> Image.Image:
    """Load the existing HaloSight Solar Sapphire master artwork unless legacy rendering is requested."""
    if legacy_procedural:
        print(f"Rendering {SUPERSAMPLE}x{SUPERSAMPLE} legacy procedural master icon...")
        return render_master_icon(SUPERSAMPLE)

    candidates = [source] if source is not None else list(HALOSIGHT_SOURCE_CANDIDATES)
    for candidate in candidates:
        if candidate is not None and candidate.is_file():
            with Image.open(candidate) as img:
                master = img.convert("RGBA").copy()
            rel = candidate.relative_to(REPO_ROOT) if candidate.is_relative_to(REPO_ROOT) else candidate
            print(f"Deriving HaloSight icons from existing artwork: {rel} ({master.size[0]}x{master.size[1]} RGBA)")
            return master

    if source is not None:
        raise FileNotFoundError(f"Requested icon source not found: {source}")

    print(
        "Warning: No HaloSight Solar Sapphire source artwork found; "
        f"falling back to {SUPERSAMPLE}x{SUPERSAMPLE} procedural renderer..."
    )
    return render_master_icon(SUPERSAMPLE)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Generate HaloSight Tauri v2 native OS icons from existing HaloSight artwork."
    )
    parser.add_argument(
        "--source",
        type=Path,
        default=None,
        help="Explicit RGBA/PNG source image path to derive icons from.",
    )
    parser.add_argument(
        "--legacy-procedural",
        action="store_true",
        help="Force legacy procedural artwork renderer instead of existing HaloSight artwork.",
    )
    args = parser.parse_args(argv)

    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    master = resolve_master_icon(args.source, args.legacy_procedural)

    # 1. PNG targets
    png_targets = [
        ("icon.png", 1024),
        ("32x32.png", 32),
        ("128x128.png", 128),
        ("128x128@2x.png", 256),
    ]
    for filename, dim in png_targets:
        out_path = ICONS_DIR / filename
        img = master.resize((dim, dim), Image.Resampling.LANCZOS)
        img.save(out_path, format="PNG", optimize=True)
        with Image.open(out_path) as check:
            assert check.size == (dim, dim) and check.mode == "RGBA", f"Verification failed for {filename}"
        print(f"  [OK] {out_path.relative_to(REPO_ROOT)} ({dim}x{dim} RGBA, {out_path.stat().st_size:,} bytes)")

    # 2. Multi-size Windows ICO (16, 32, 48, 64, 128, 256)
    ico_path = ICONS_DIR / "icon.ico"
    ico_sizes = [(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    master.resize((256, 256), Image.Resampling.LANCZOS).save(
        ico_path,
        format="ICO",
        sizes=ico_sizes,
    )
    with Image.open(ico_path) as check_ico:
        ico_info_sizes = sorted(check_ico.info.get("sizes", set()))
        assert len(ico_info_sizes) == len(ico_sizes), f"Expected {ico_sizes}, got {ico_info_sizes}"
    print(f"  [OK] {ico_path.relative_to(REPO_ROOT)} (sizes={ico_info_sizes}, {ico_path.stat().st_size:,} bytes)")

    # 3. Apple ICNS (ic07 128, ic08 256, ic09 512, ic10 1024)
    icns_path = ICONS_DIR / "icon.icns"
    write_icns(master, icns_path)
    chunks = verify_icns(icns_path)
    expected_chunks = ["ic07", "ic08", "ic09", "ic10"]
    assert [c[0] for c in chunks] == expected_chunks, f"Unexpected ICNS chunks: {chunks}"
    print(f"  [OK] {icns_path.relative_to(REPO_ROOT)} (chunks={expected_chunks}, {icns_path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
