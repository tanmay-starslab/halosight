//! Raster export of field maps: PNG (RGBA with `tEXt` settings), NumPy `.npy`, and resampling.
//! Row 0 of a map is the bottom of the image (FITS and `.npy` keep that order; PNG is flipped so
//! `+up` points up).

use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::Write;

/// Resample a row-major `w x h` grid to `ow x oh`; pixel centres map onto pixel centres.
/// `bilinear` blends the four neighbours and gives NaN if any is NaN; otherwise nearest.
pub fn resample(values: &[f32], w: usize, h: usize, ow: usize, oh: usize, bilinear: bool) -> Vec<f32> {
    if (w, h) == (ow, oh) {
        return values.to_vec();
    }
    let mut out = Vec::with_capacity(ow * oh);
    for oy in 0..oh {
        let sy = (oy as f64 + 0.5) * h as f64 / oh as f64 - 0.5;
        for ox in 0..ow {
            let sx = (ox as f64 + 0.5) * w as f64 / ow as f64 - 0.5;
            out.push(if bilinear {
                let (x0, y0) = (sx.floor(), sy.floor());
                let (fx, fy) = (sx - x0, sy - y0);
                let at = |x: f64, y: f64| values[(y.clamp(0.0, h as f64 - 1.0) as usize) * w + x.clamp(0.0, w as f64 - 1.0) as usize] as f64;
                let top = at(x0, y0) * (1.0 - fx) + at(x0 + 1.0, y0) * fx;
                let bot = at(x0, y0 + 1.0) * (1.0 - fx) + at(x0 + 1.0, y0 + 1.0) * fx;
                (top * (1.0 - fy) + bot * fy) as f32
            } else {
                values[(sy.round().clamp(0.0, h as f64 - 1.0) as usize) * w + sx.round().clamp(0.0, w as f64 - 1.0) as usize]
            });
        }
    }
    out
}

fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let mut crc = flate2::Crc::new();
    crc.update(kind);
    crc.update(data);
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc.sum().to_be_bytes());
}

/// 8-bit RGBA PNG of a bottom-row-first `w x h` buffer, with Latin-1 `tEXt` entries.
pub fn encode_png_rgba(rgba: &[u8], w: usize, h: usize, text: &[(&str, &str)]) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&(w as u32).to_be_bytes());
    ihdr.extend_from_slice(&(h as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    png_chunk(&mut out, b"IHDR", &ihdr);
    for (k, v) in text {
        let mut d = k.as_bytes().to_vec();
        d.push(0);
        d.extend(v.chars().map(|c| if (c as u32) < 256 { c as u8 } else { b'?' }));
        png_chunk(&mut out, b"tEXt", &d);
    }
    let mut z = ZlibEncoder::new(Vec::new(), Compression::fast());
    for row in (0..h).rev() {
        z.write_all(&[0]).unwrap();
        z.write_all(&rgba[row * w * 4..(row + 1) * w * 4]).unwrap();
    }
    png_chunk(&mut out, b"IDAT", &z.finish().unwrap());
    png_chunk(&mut out, b"IEND", &[]);
    out
}

/// NumPy `.npy` v1.0, little-endian `float32`, shape `(height, width)`, C order, NaN kept.
pub fn encode_npy_f32(values: &[f32], w: usize, h: usize) -> Vec<u8> {
    let mut header = format!("{{'descr': '<f4', 'fortran_order': False, 'shape': ({h}, {w}), }}");
    while (10 + header.len() + 1) % 64 != 0 {
        header.push(' ');
    }
    header.push('\n');
    let mut out = b"\x93NUMPY\x01\x00".to_vec();
    out.extend_from_slice(&(header.len() as u16).to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    for v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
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
}
