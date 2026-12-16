//! Deposit (x, y, h, mass) cells onto an n x n map with the Exact (integrated) cubic-spline kernel.
//! usage: exact_deposit_dump <in.bin> <out.bin> <n> <box_kpc>
//! in.bin: u64 count, then count x 4 little-endian f64 (x, y, support radius h, mass) in [0, box).
//! out.bin: n*n little-endian f64 mass per pixel (row-major, y major). Used to cross-check against temet.
use cgs_core::sph_deposit::{pixel_fractions, SphKernel};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let raw = std::fs::read(&a[1]).unwrap();
    let n: usize = a[3].parse().unwrap();
    let pix = a[4].parse::<f64>().unwrap() / n as f64;
    let cnt = u64::from_le_bytes(raw[..8].try_into().unwrap()) as usize;
    let f = |i: usize| f64::from_le_bytes(raw[8 + 8 * i..16 + 8 * i].try_into().unwrap());
    let (mut map, mut out) = (vec![0.0_f64; n * n], Vec::new());
    for c in 0..cnt {
        let (x, y, h, m) = (f(4 * c), f(4 * c + 1), f(4 * c + 2), f(4 * c + 3));
        pixel_fractions(SphKernel::CubicSpline, x / pix, y / pix, h / pix, n, &mut out);
        for &(p, w) in &out {
            map[p] += m * w;
        }
    }
    std::fs::write(&a[2], map.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
}
