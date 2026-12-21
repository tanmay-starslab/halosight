//! Raster export of field maps: PNG (RGBA with `tEXt` settings), NumPy `.npy`, and resampling.
//! Row 0 of a map is the bottom of the image (FITS and `.npy` keep that order; PNG is flipped so
//! `+up` points up).

use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::Write;

/// Maximum PNG dimension / chunk payload length permitted by ISO/IEC 15948 (`2^31 - 1`).
const MAX_PNG_LEN: u32 = i32::MAX as u32;
/// Maximum PNG `tEXt` keyword length permitted by ISO/IEC 15948.
const MAX_PNG_KEYWORD_LEN: usize = 79;

/// Clamp a finite floating-point pixel coordinate into `0..=max` without panicking.
fn clamp_pixel_index(coord: f64, max: usize) -> usize {
    if coord.is_finite() {
        (coord.clamp(0.0, max as f64) as usize).min(max)
    } else {
        0
    }
}

/// Resample a row-major `w x h` grid to `ow x oh`; pixel centres map onto pixel centres.
/// `bilinear` blends the four neighbours and gives NaN if any is NaN; otherwise nearest.
/// Returns an empty vector for zero dimensions, overflowing sizes, or a short input slice.
pub fn resample(values: &[f32], w: usize, h: usize, ow: usize, oh: usize, bilinear: bool) -> Vec<f32> {
    let Some(src_len) = w.checked_mul(h) else {
        return Vec::new();
    };
    if w == 0 || h == 0 || ow == 0 || oh == 0 || values.len() < src_len {
        return Vec::new();
    }
    if (w, h) == (ow, oh) {
        let mut out = Vec::new();
        if out.try_reserve_exact(src_len).is_err() {
            return Vec::new();
        }
        out.extend_from_slice(&values[..src_len]);
        return out;
    }
    let Some(dst_len) = ow.checked_mul(oh) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if out.try_reserve_exact(dst_len).is_err() {
        return Vec::new();
    }
    let (max_x, max_y) = (w - 1, h - 1);
    let sample = |x: usize, y: usize| -> f32 {
        y.checked_mul(w)
            .and_then(|row| row.checked_add(x))
            .and_then(|idx| values.get(idx).copied())
            .unwrap_or(f32::NAN)
    };
    for oy in 0..oh {
        let sy = (oy as f64 + 0.5) * h as f64 / oh as f64 - 0.5;
        for ox in 0..ow {
            let sx = (ox as f64 + 0.5) * w as f64 / ow as f64 - 0.5;
            out.push(if bilinear {
                let (x0, y0) = (sx.floor(), sy.floor());
                let (fx, fy) = (sx - x0, sy - y0);
                let at = |x: f64, y: f64| sample(clamp_pixel_index(x, max_x), clamp_pixel_index(y, max_y)) as f64;
                let top = at(x0, y0) * (1.0 - fx) + at(x0 + 1.0, y0) * fx;
                let bot = at(x0, y0 + 1.0) * (1.0 - fx) + at(x0 + 1.0, y0 + 1.0) * fx;
                (top * (1.0 - fy) + bot * fy) as f32
            } else {
                sample(clamp_pixel_index(sx.round(), max_x), clamp_pixel_index(sy.round(), max_y))
            });
        }
    }
    out
}

fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) -> Result<(), &'static str> {
    let len = u32::try_from(data.len())
        .ok()
        .filter(|&n| n <= MAX_PNG_LEN)
        .ok_or("PNG chunk payload exceeds 31-bit limit")?;
    let total = data.len().checked_add(12).ok_or("PNG chunk size overflows usize")?;
    out.try_reserve(total).map_err(|_| "failed to reserve PNG chunk buffer")?;
    out.extend_from_slice(&len.to_be_bytes());
    let mut crc = flate2::Crc::new();
    crc.update(kind);
    crc.update(data);
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc.sum().to_be_bytes());
    Ok(())
}

/// Sanitize a PNG `tEXt` keyword to printable Latin-1 without leading, trailing, or consecutive
/// spaces and at most 79 bytes.
fn sanitize_png_keyword(key: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(key.len().min(MAX_PNG_KEYWORD_LEN));
    let mut prev_space = true;
    for c in key.chars() {
        let cp = c as u32;
        if cp == 0x20 {
            if !prev_space {
                out.push(b' ');
                prev_space = true;
            }
        } else if (0x21..=0x7E).contains(&cp) || (0xA1..=0xFF).contains(&cp) {
            out.push(cp as u8);
            prev_space = false;
        }
        if out.len() == MAX_PNG_KEYWORD_LEN {
            break;
        }
    }
    if out.last() == Some(&b' ') {
        out.pop();
    }
    out
}

fn encode_png_rgba_checked(rgba: &[u8], w: usize, h: usize, text: &[(&str, &str)]) -> Result<Vec<u8>, &'static str> {
    if w == 0 || h == 0 {
        return Err("PNG dimensions must be positive");
    }
    let w32 = u32::try_from(w)
        .ok()
        .filter(|&n| n <= MAX_PNG_LEN)
        .ok_or("PNG width exceeds 31-bit limit")?;
    let h32 = u32::try_from(h)
        .ok()
        .filter(|&n| n <= MAX_PNG_LEN)
        .ok_or("PNG height exceeds 31-bit limit")?;
    let row_bytes = w.checked_mul(4).ok_or("PNG row size overflows usize")?;
    let expected_len = row_bytes.checked_mul(h).ok_or("PNG buffer size overflows usize")?;
    if rgba.len() != expected_len {
        return Err("RGBA buffer length does not match width * height * 4");
    }
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w32.to_be_bytes());
    ihdr.extend_from_slice(&h32.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    png_chunk(&mut out, b"IHDR", &ihdr)?;
    for (k, v) in text {
        let key = sanitize_png_keyword(k);
        if key.is_empty() {
            continue;
        }
        let total = key
            .len()
            .checked_add(1)
            .and_then(|n| n.checked_add(v.len()))
            .ok_or("PNG tEXt chunk overflows usize")?;
        let mut d = Vec::new();
        d.try_reserve(total).map_err(|_| "failed to reserve PNG tEXt buffer")?;
        d.extend_from_slice(&key);
        d.push(0);
        d.extend(v.chars().map(|c| {
            let cp = c as u32;
            if cp > 0 && cp < 256 {
                cp as u8
            } else {
                b'?'
            }
        }));
        png_chunk(&mut out, b"tEXt", &d)?;
    }
    let mut z = ZlibEncoder::new(Vec::new(), Compression::fast());
    for row in (0..h).rev() {
        let start = row.checked_mul(row_bytes).ok_or("PNG row offset overflows usize")?;
        let end = start.checked_add(row_bytes).ok_or("PNG row end overflows usize")?;
        let slice = rgba.get(start..end).ok_or("RGBA row slice out of bounds")?;
        z.write_all(&[0]).map_err(|_| "failed to write PNG filter byte")?;
        z.write_all(slice).map_err(|_| "failed to write PNG scanline")?;
    }
    let compressed = z.finish().map_err(|_| "failed to finalize PNG zlib stream")?;
    png_chunk(&mut out, b"IDAT", &compressed)?;
    png_chunk(&mut out, b"IEND", &[])?;
    Ok(out)
}

/// 8-bit RGBA PNG of a bottom-row-first `w x h` buffer, with Latin-1 `tEXt` entries.
/// Returns an empty vector for invalid dimensions, overflowing sizes, or a mismatched RGBA slice.
pub fn encode_png_rgba(rgba: &[u8], w: usize, h: usize, text: &[(&str, &str)]) -> Vec<u8> {
    encode_png_rgba_checked(rgba, w, h, text).unwrap_or_default()
}

fn encode_npy_f32_checked(values: &[f32], w: usize, h: usize) -> Result<Vec<u8>, &'static str> {
    if w == 0 || h == 0 {
        return Err("NPY dimensions must be positive");
    }
    let expected_len = w.checked_mul(h).ok_or("NPY dimensions overflow usize")?;
    if values.len() != expected_len {
        return Err("NPY value buffer length does not match width * height");
    }
    let mut header = format!("{{'descr': '<f4', 'fortran_order': False, 'shape': ({h}, {w}), }}");
    while (10 + header.len() + 1) % 64 != 0 {
        header.push(' ');
    }
    header.push('\n');
    let header_len = u16::try_from(header.len()).map_err(|_| "NPY v1.0 header exceeds u16::MAX")?;
    let data_bytes = expected_len.checked_mul(4).ok_or("NPY payload size overflows usize")?;
    let total_bytes = 10usize
        .checked_add(header.len())
        .and_then(|n| n.checked_add(data_bytes))
        .ok_or("NPY output size overflows usize")?;
    let mut out = Vec::new();
    out.try_reserve_exact(total_bytes).map_err(|_| "failed to reserve NPY output buffer")?;
    out.extend_from_slice(b"\x93NUMPY\x01\x00");
    out.extend_from_slice(&header_len.to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    for v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    Ok(out)
}

/// NumPy `.npy` v1.0, little-endian `float32`, shape `(height, width)`, C order, NaN kept.
/// Returns an empty vector for zero dimensions, overflowing sizes, or a mismatched value slice.
pub fn encode_npy_f32(values: &[f32], w: usize, h: usize) -> Vec<u8> {
    encode_npy_f32_checked(values, w, h).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn npy_header_is_aligned_and_data_round_trips() {
        let v = [1.0f32, f32::NAN, 3.5, -2.0, 0.0, 9.0];
        let b = encode_npy_f32(&v, 3, 2);
        assert_eq!(&b[..8], b"\x93NUMPY\x01\x00");
        let hl = u16::from_le_bytes([b[8], b[9]]) as usize;
        assert_eq!((10 + hl) % 64, 0);
        assert!(std::str::from_utf8(&b[10..10 + hl]).unwrap().contains("'shape': (2, 3)"));
        assert_eq!(b[10 + hl - 1], b'\n');
        let d = &b[10 + hl..];
        assert_eq!(d.len(), 24);
        assert_eq!(f32::from_le_bytes(d[8..12].try_into().unwrap()), 3.5);
        assert!(f32::from_le_bytes(d[4..8].try_into().unwrap()).is_nan());
    }

    #[test]
    fn png_has_signature_dimensions_text_and_flipped_rows() {
        // 2 x 2, row 0 (bottom) red, row 1 (top) green
        let rgba = [255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255];
        let b = encode_png_rgba(&rgba, 2, 2, &[("cgs-settings", "{\"field\":\"nH\"}")]);
        assert_eq!(&b[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(u32::from_be_bytes(b[16..20].try_into().unwrap()), 2);
        assert!(b.windows(12).any(|w| w == b"cgs-settings"));
        // IDAT decodes to filter byte + top row first
        let at = b.windows(4).position(|w| w == b"IDAT").unwrap();
        let len = u32::from_be_bytes(b[at - 4..at].try_into().unwrap()) as usize;
        let mut raw = Vec::new();
        flate2::read::ZlibDecoder::new(&b[at + 4..at + 4 + len]).read_to_end(&mut raw).unwrap();
        assert_eq!(raw.len(), 2 * (1 + 8));
        assert_eq!(&raw[1..5], &[0, 255, 0, 255]);
        assert_eq!(&raw[10..14], &[255, 0, 0, 255]);
    }

    #[test]
    fn resample_keeps_constants_and_hits_pixel_centres() {
        let v: Vec<f32> = (0..16).map(|i| i as f32).collect();
        assert_eq!(resample(&v, 4, 4, 4, 4, true), v);
        let up = resample(&v, 4, 4, 8, 8, false);
        assert_eq!(up[0], 0.0);
        assert_eq!(up[7], 3.0);
        assert_eq!(up[63], 15.0);
        let bl = resample(&[2.0; 9], 3, 3, 7, 5, true);
        assert!(bl.iter().all(|x| (x - 2.0).abs() < 1e-6));
        let nan = resample(&[1.0, f32::NAN, 1.0, 1.0], 2, 2, 4, 4, true);
        assert!(nan.iter().any(|x| x.is_nan()));
    }

    #[test]
    fn resample_handles_zero_overflow_short_and_single_pixel_inputs() {
        assert!(resample(&[], 0, 0, 4, 4, true).is_empty());
        assert!(resample(&[1.0; 4], 0, 4, 2, 2, false).is_empty());
        assert!(resample(&[1.0; 4], 4, 0, 2, 2, true).is_empty());
        assert!(resample(&[1.0; 4], 2, 2, 0, 2, false).is_empty());
        assert!(resample(&[1.0; 4], 2, 2, 2, 0, true).is_empty());
        assert!(resample(&[1.0; 3], 2, 2, 2, 2, true).is_empty());
        assert!(resample(&[1.0; 4], usize::MAX, 2, 2, 2, true).is_empty());
        assert!(resample(&[1.0; 4], 2, 2, usize::MAX, 2, false).is_empty());
        assert_eq!(resample(&[1.0, 2.0, 3.0, 4.0, 99.0], 2, 2, 2, 2, true), vec![1.0, 2.0, 3.0, 4.0]);
        assert_eq!(resample(&[7.0], 1, 1, 3, 2, true), vec![7.0; 6]);
        assert_eq!(resample(&[7.0], 1, 1, 3, 2, false), vec![7.0; 6]);
    }

    #[test]
    fn png_rejects_zero_oversized_overflow_and_mismatched_buffers() {
        assert!(encode_png_rgba(&[], 0, 0, &[]).is_empty());
        assert!(encode_png_rgba(&[], 0, 2, &[]).is_empty());
        assert!(encode_png_rgba(&[], 2, 0, &[]).is_empty());
        assert!(encode_png_rgba(&[0; 4], (i32::MAX as usize) + 1, 1, &[]).is_empty());
        assert!(encode_png_rgba(&[0; 4], 1, (i32::MAX as usize) + 1, &[]).is_empty());
        assert!(encode_png_rgba(&[0; 4], usize::MAX / 2, 2, &[]).is_empty());
        assert!(encode_png_rgba(&[0; 12], 2, 2, &[]).is_empty());
        assert!(encode_png_rgba(&[0; 20], 2, 2, &[]).is_empty());
        assert!(encode_png_rgba_checked(&[0; 12], 2, 2, &[]).is_err());
    }

    #[test]
    fn png_sanitizes_text_keywords_and_embedded_nuls() {
        let rgba = [10, 20, 30, 255];
        let long_key = "k".repeat(100);
        let bytes = encode_png_rgba(
            &rgba,
            1,
            1,
            &[
                ("", "ignored"),
                ("   \0  ", "also-ignored"),
                ("  foo   bar\0baz ", "a\0b\u{00e9}\u{1f680}"),
                (long_key.as_str(), "ok"),
            ],
        );
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        let mut pos = 8;
        let mut texts = Vec::new();
        while pos + 8 <= bytes.len() {
            let len = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
            let kind = &bytes[pos + 4..pos + 8];
            let data = &bytes[pos + 8..pos + 8 + len];
            if kind == b"tEXt" {
                let nul = data.iter().position(|&b| b == 0).unwrap();
                texts.push((data[..nul].to_vec(), data[nul + 1..].to_vec()));
            }
            pos += 12 + len;
        }
        assert_eq!(texts.len(), 2);
        assert_eq!(texts[0].0, b"foo barbaz");
        assert_eq!(texts[0].1, vec![b'a', b'?', b'b', 0xE9, b'?']);
        assert_eq!(texts[1].0.len(), MAX_PNG_KEYWORD_LEN);
        assert_eq!(texts[1].1, b"ok");
    }

    #[test]
    fn npy_rejects_zero_overflow_and_mismatched_lengths() {
        assert!(encode_npy_f32(&[], 0, 0).is_empty());
        assert!(encode_npy_f32(&[], 0, 3).is_empty());
        assert!(encode_npy_f32(&[], 3, 0).is_empty());
        assert!(encode_npy_f32(&[1.0; 4], usize::MAX, 2).is_empty());
        assert!(encode_npy_f32(&[1.0; 5], 3, 2).is_empty());
        assert!(encode_npy_f32(&[1.0; 7], 3, 2).is_empty());
        assert!(encode_npy_f32_checked(&[1.0; 5], 3, 2).is_err());
    }

    #[test]
    fn npy_preserves_special_floats_and_alignment() {
        let vals = [f32::INFINITY, f32::NEG_INFINITY, f32::NAN, -0.0f32];
        let b = encode_npy_f32(&vals, 4, 1);
        let hl = u16::from_le_bytes([b[8], b[9]]) as usize;
        assert_eq!((10 + hl) % 64, 0);
        let payload = &b[10 + hl..];
        assert_eq!(f32::from_le_bytes(payload[0..4].try_into().unwrap()), f32::INFINITY);
        assert_eq!(f32::from_le_bytes(payload[4..8].try_into().unwrap()), f32::NEG_INFINITY);
        assert!(f32::from_le_bytes(payload[8..12].try_into().unwrap()).is_nan());
        assert!(f32::from_le_bytes(payload[12..16].try_into().unwrap()).is_sign_negative());
    }
}
