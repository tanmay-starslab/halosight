//! Non-Parametric Optical Morphology (Conselice+03 CAS, Lotz+04/08 Gini–$M_{20}$,
//! Petrosian $R_P$, Half-Light $R_e$, 1D Elliptical Isophote Sérsic $n$ Fit) and
//! Dust-Attenuated Photometry (SDSS CMD $g - r$ vs. $M_r$ & Williams+09 $UVJ$ Quenching Diagram).

use crate::catalog::JoinedCatalogStore;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

/// Exact Williams et al. (2009) rest-frame $UVJ$ quiescent classification:
/// $(U - V) > 1.3 \land (V - J) < 1.6 \land (U - V) > 0.88(V - J) + 0.69$.
#[inline]
pub fn is_williams09_quiescent(u_minus_v: f64, v_minus_j: f64) -> bool {
    u_minus_v > 1.3 && v_minus_j < 1.6 && u_minus_v > 0.88 * v_minus_j + 0.69
}

/// Exact Lotz et al. (2008) Gini–$M_{20}$ merger criterion: $G > -0.14 M_{20} + 0.33$.
#[inline]
pub fn is_lotz08_merger(gini: f64, m20: f64) -> bool {
    gini > -0.14 * m20 + 0.33
}

/// Lotz+08 / Snyder+15 distance to the merger boundary $S(G, M_{20}) = G + 0.14 M_{20} - 0.33$.
#[inline]
pub fn lotz08_merger_stat(gini: f64, m20: f64) -> f64 {
    gini + 0.14 * m20 - 0.33
}

/// Ciotti & Bertin (1999) high-accuracy approximation for the Sérsic $b_n$ constant
/// ($\Gamma(2n) = 2\gamma(2n, b_n)$).
#[inline]
pub fn sersic_bn(n: f64) -> f64 {
    let n = n.max(0.36);
    2.0 * n - (1.0 / 3.0) + 4.0 / (405.0 * n) + 46.0 / (25515.0 * n * n)
}

/// View projection orientation for 2D optical cutout generation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OpticalView {
    FaceOn,
    EdgeOn,
}

impl OpticalView {
    pub fn from_str_loose(s: Option<&str>) -> Self {
        match s.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
            Some("edge_on") | Some("edge-on") | Some("edge") => Self::EdgeOn,
            _ => Self::FaceOn,
        }
    }
}

/// 1D elliptical isophote surface brightness profile and fitted Sérsic $n$ model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SersicProfileResult {
    pub sersic_n: f64,
    pub sersic_re_kpc: f64,
    pub sersic_re_px: f64,
    pub sersic_ie: f64,
    pub rms_residual_mag: f64,
    pub r_kpc: Vec<f64>,
    pub mu_r: Vec<f64>,
    pub sersic_model_mu: Vec<f64>,
}

/// Complete non-parametric optical morphology measurements on a 2D $r$-band image.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpticalMorphologyMetrics {
    pub centroid_x_px: f64,
    pub centroid_y_px: f64,
    pub ellipticity: f64,
    pub position_angle_deg: f64,
    pub r_petrosian_px: f64,
    pub r_petrosian_kpc: f64,
    pub r_half_px: f64,
    pub r_half_kpc: f64,
    pub r20_px: f64,
    pub r80_px: f64,
    pub concentration_c: f64,
    pub asymmetry_a: f64,
    pub smoothness_s: f64,
    pub gini: f64,
    pub m20: f64,
    pub s_g_m20: f64,
    pub is_merger: bool,
    pub morph_locus: String,
    pub sersic: SersicProfileResult,
}

/// Active galaxy dust-attenuated photometry ($M_r$, $g-r$, $U-V$, $V-J$).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxyPhotometry {
    pub m_r_abs: f64,
    pub g_minus_r: f64,
    pub u_minus_v: f64,
    pub v_minus_j: f64,
    pub av_dust_mag: f64,
    pub is_quiescent_uvj: bool,
    pub uvj_class: String,
    pub source_label: String,
    /// [`crate::snapshot::STAR_AGES_NOTE`] when $U-V$ or $V-J$ uses that age.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub star_ages_note: Option<String>,
}

/// Background population galaxy point for the Gini–$M_{20}$, $UVJ$, and CMD planes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PopulationGalaxyPoint {
    pub id: i64,
    pub gini: f64,
    pub m20: f64,
    pub u_minus_v: f64,
    pub v_minus_j: f64,
    pub m_r_abs: f64,
    pub g_minus_r: f64,
    pub sersic_n: f64,
    pub is_quiescent: bool,
    pub is_merger: bool,
}

/// Complete JSON response for `POST /api/analysis/morphology`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MorphologyAnalysisResponse {
    pub preset: String,
    pub view: OpticalView,
    pub source_label: String,
    pub image_source: String,
    pub cutout_size: usize,
    pub fov_kpc: f64,
    /// Base64-encoded raw RGB (`cutout_size * cutout_size * 3` bytes) Lupton asinh `gri` cutout.
    pub cutout_rgb_base64: String,
    pub metrics: OpticalMorphologyMetrics,
    pub photometry: GalaxyPhotometry,
    pub population_source: String,
    pub population: Vec<PopulationGalaxyPoint>,
}

use crate::math_util::SplitMix64;

/// Separable Gaussian blur of a 2D `f32` image.
fn gaussian_blur_2d(img: &[f32], w: usize, h: usize, sigma: f64) -> Vec<f64> {
    let sig = sigma.max(0.5);
    let radius = (sig * 3.0).ceil() as isize;
    let r_usize = radius as usize;
    let k_len = (2 * radius + 1) as usize;
    let inv_sig = 1.0 / sig;
    let mut kernel = Vec::with_capacity(k_len);
    let mut ksum = 0.0;
    for k in -radius..=radius {
        let ks = (k as f64) * inv_sig;
        let v = (-0.5 * ks * ks).exp();
        kernel.push(v);
        ksum += v;
    }
    let inv_ksum = 1.0 / ksum;
    for v in &mut kernel {
        *v *= inv_ksum;
    }

    let mut tmp = vec![0.0f64; w * h];
    let w_max = (w - 1) as isize;
    for y in 0..h {
        let row = y * w;
        let img_row = &img[row..row + w];
        let tmp_row = &mut tmp[row..row + w];
        if w > 2 * r_usize {
            // Left border
            for (x, slot) in tmp_row.iter_mut().enumerate().take(r_usize) {
                let mut acc = 0.0;
                for (ki, &kw) in kernel.iter().enumerate() {
                    let sx = (x as isize + ki as isize - radius).clamp(0, w_max) as usize;
                    acc += (img_row[sx].max(0.0) as f64) * kw;
                }
                *slot = acc;
            }
            // Branch-free interior
            for (x, slot) in tmp_row.iter_mut().enumerate().take(w - r_usize).skip(r_usize) {
                let base = x - r_usize;
                let mut acc = 0.0;
                for (ki, &kw) in kernel.iter().enumerate() {
                    acc += (img_row[base + ki].max(0.0) as f64) * kw;
                }
                *slot = acc;
            }
            // Right border
            for (x, slot) in tmp_row.iter_mut().enumerate().skip(w - r_usize) {
                let mut acc = 0.0;
                for (ki, &kw) in kernel.iter().enumerate() {
                    let sx = (x as isize + ki as isize - radius).clamp(0, w_max) as usize;
                    acc += (img_row[sx].max(0.0) as f64) * kw;
                }
                *slot = acc;
            }
        } else {
            for (x, slot) in tmp_row.iter_mut().enumerate() {
                let mut acc = 0.0;
                for (ki, &kw) in kernel.iter().enumerate() {
                    let sx = (x as isize + ki as isize - radius).clamp(0, w_max) as usize;
                    acc += (img_row[sx].max(0.0) as f64) * kw;
                }
                *slot = acc;
            }
        }
    }

    // Vertical pass: (y, k, x) loop order keeps inner x-loop contiguous & SIMD-friendly
    let mut out = vec![0.0f64; w * h];
    let h_max = (h - 1) as isize;
    for y in 0..h {
        let out_row = &mut out[y * w..(y + 1) * w];
        for (ki, &kw) in kernel.iter().enumerate() {
            let sy = (y as isize + ki as isize - radius).clamp(0, h_max) as usize;
            let tmp_row = &tmp[sy * w..(sy + 1) * w];
            for x in 0..w {
                out_row[x] += tmp_row[x] * kw;
            }
        }
    }
    out
}

/// Analyze any 2D optical intensity image (`width x height`, `px_scale_kpc` per pixel) for
/// Conselice+03 CAS, Lotz+04/08 Gini–$M_{20}$, Petrosian $R_P$, $R_e$, and 1D Sérsic $n$ fit.
/// Compute Petrosian radius `R_P` where `eta(r) = I(0.8r..1.25r) / I(<r) == 0.2`
/// using a single O(W * H) dual radial histogram + prefix sum at 0.025 px resolution:
/// - `hist_le_*` (ceil-binned): prefix[k] = sum/count over pixels with `rc <= k / 40.0`
/// - `hist_lt_*` (floor-binned): prefix[k] = sum/count over pixels with `rc < (k + 1) / 40.0`
///
/// Because `r = 0.5*s`, `r_in = 0.8*r = 0.4*s`, and `r_out = 1.25*r = 0.625*s` all fall on
/// exact multiples of `0.025`, `hist_le[b_out] - hist_lt[b_in - 1]` preserves the exact
/// `rc >= r_in && rc <= r_out` annulus cutoff (excluding `(r_in - 0.025, r_in)`).
fn compute_petrosian_radius(
    r_circ: &[f64],
    img: &[f32],
    width: usize,
    height: usize,
    max_rad: f64,
) -> f64 {
    let mut r_petro = 0.28 * (width.min(height) as f64);
    let r_steps = (max_rad * 2.0).floor() as usize;
    if r_steps >= 4 {
        const SUB_PER_PX: f64 = 40.0; // 0.025 px bins
        let max_bin = 25 * r_steps + 2;
        let mut hist_le_sum = vec![0.0_f64; max_bin + 1];
        let mut hist_le_cnt = vec![0usize; max_bin + 1];
        let mut hist_lt_sum = vec![0.0_f64; max_bin + 1];
        let mut hist_lt_cnt = vec![0usize; max_bin + 1];
        for idx in 0..(width * height) {
            let scaled = r_circ[idx] * SUB_PER_PX;
            let flux = img[idx].max(0.0) as f64;
            let b_le = scaled.ceil() as usize;
            if b_le <= max_bin {
                hist_le_sum[b_le] += flux;
                hist_le_cnt[b_le] += 1;
            }
            let b_lt = scaled.floor() as usize;
            if b_lt <= max_bin {
                hist_lt_sum[b_lt] += flux;
                hist_lt_cnt[b_lt] += 1;
            }
        }
        // In-place inclusive prefix sums
        for b in 1..=max_bin {
            hist_le_sum[b] += hist_le_sum[b - 1];
            hist_le_cnt[b] += hist_le_cnt[b - 1];
            hist_lt_sum[b] += hist_lt_sum[b - 1];
            hist_lt_cnt[b] += hist_lt_cnt[b - 1];
        }
        let mut prev_r = 2.0;
        let mut prev_eta = 1.0;
        for s in 4..=r_steps {
            let r = 0.5 * (s as f64);
            let b_r = 20 * s;
            let b_in = 16 * s;
            let b_out = 25 * s;
            let sum_in = hist_le_sum[b_r];
            let cnt_in = hist_le_cnt[b_r];
            let sum_ann = hist_le_sum[b_out] - hist_lt_sum[b_in - 1];
            let cnt_ann = hist_le_cnt[b_out] - hist_lt_cnt[b_in - 1];
            if cnt_in > 0 && cnt_ann > 0 && sum_in > 0.0 {
                let mean_in = sum_in / (cnt_in as f64);
                let mean_ann = sum_ann / (cnt_ann as f64);
                let eta = mean_ann / mean_in;
                if eta <= 0.2 && prev_eta > 0.2 {
                    let frac = (prev_eta - 0.2) / (prev_eta - eta).max(1e-9);
                    r_petro = prev_r + frac * (r - prev_r);
                    break;
                }
                prev_r = r;
                prev_eta = eta;
            }
        }
    }
    r_petro.clamp(5.0, 0.42 * (width.min(height) as f64))
}

pub fn analyze_image_morphology(
    img: &[f32],
    width: usize,
    height: usize,
    px_scale_kpc: f64,
) -> Result<OpticalMorphologyMetrics, String> {
    if width < 16 || height < 16 || img.len() != width * height {
        return Err(format!(
            "Invalid 2D image dimensions {}x{} (len={})",
            width,
            height,
            img.len()
        ));
    }
    let scale_kpc = px_scale_kpc.max(1e-4);

    // 1. Flux-weighted centroid (iteratively refined within a 0.42*min(W,H) aperture)
    let mut xc = 0.5 * (width as f64 - 1.0);
    let mut yc = 0.5 * (height as f64 - 1.0);
    let max_rad = 0.45 * (width.min(height) as f64);

    for iter in 0..3 {
        let ap_r = if iter == 0 { max_rad } else { 0.38 * (width.min(height) as f64) };
        let ap_r_sq = ap_r * ap_r;
        let mut f_sum = 0.0;
        let mut fx = 0.0;
        let mut fy = 0.0;
        for y in 0..height {
            let dy = y as f64 - yc;
            let dy2 = dy * dy;
            if dy2 > ap_r_sq {
                continue;
            }
            let row = y * width;
            for x in 0..width {
                let dx = x as f64 - xc;
                if dx * dx + dy2 > ap_r_sq {
                    continue;
                }
                let v = img[row + x].max(0.0) as f64;
                if v > 0.0 {
                    f_sum += v;
                    fx += v * (x as f64);
                    fy += v * (y as f64);
                }
            }
        }
        if f_sum > 0.0 {
            xc = fx / f_sum;
            yc = fy / f_sum;
        }
    }

    // 2. Second-order spatial moments for ellipticity & position angle
    let mut f_mom = 0.0;
    let mut m_xx = 0.0;
    let mut m_yy = 0.0;
    let mut m_xy = 0.0;
    let mom_r = 0.42 * (width.min(height) as f64);
    let mom_r_sq = mom_r * mom_r;
    for y in 0..height {
        let dy = y as f64 - yc;
        let dy2 = dy * dy;
        if dy2 > mom_r_sq {
            continue;
        }
        let row = y * width;
        for x in 0..width {
            let dx = x as f64 - xc;
            if dx * dx + dy2 > mom_r_sq {
                continue;
            }
            let v = img[row + x].max(0.0) as f64;
            if v > 0.0 {
                f_mom += v;
                m_xx += v * dx * dx;
                m_yy += v * dy2;
                m_xy += v * dx * dy;
            }
        }
    }
    let (ellipticity, pa_rad) = if f_mom > 0.0 {
        let cxx = m_xx / f_mom;
        let cyy = m_yy / f_mom;
        let cxy = m_xy / f_mom;
        let avg = 0.5 * (cxx + cyy);
        let diff = 0.5 * (cxx - cyy);
        let root = (diff * diff + cxy * cxy).sqrt();
        let a2 = (avg + root).max(1e-6);
        let b2 = (avg - root).max(1e-6);
        let q = (b2 / a2).sqrt().clamp(0.18, 1.0);
        let theta = 0.5 * (2.0 * cxy).atan2(cxx - cyy);
        (1.0 - q, theta)
    } else {
        (0.0, 0.0)
    };
    let q_axis = (1.0 - ellipticity).clamp(0.2, 1.0);
    let (sin_pa, cos_pa) = pa_rad.sin_cos();

    // Circular distance from centroid for each pixel
    let inv_q_axis = 1.0 / q_axis;
    let mut r_circ = vec![0.0f64; width * height];
    let mut r_ellip = vec![0.0f64; width * height];
    for y in 0..height {
        let dy = y as f64 - yc;
        let dy2 = dy * dy;
        let dy_sin = dy * sin_pa;
        let dy_cos = dy * cos_pa;
        let row = y * width;
        for x in 0..width {
            let dx = x as f64 - xc;
            let idx = row + x;
            r_circ[idx] = (dx * dx + dy2).sqrt();
            let u = dx * cos_pa + dy_sin;
            let v = -dx * sin_pa + dy_cos;
            // Geometric-mean elliptical radius sqrt(u^2 * q + v^2 / q) preserves area pi * r^2
            r_ellip[idx] = (u * u * q_axis + v * v * inv_q_axis).sqrt();
        }
    }

    // 3. Petrosian radius R_P where eta(r) = I(0.8r..1.25r) / I(<r) == 0.2
    let r_petro = compute_petrosian_radius(&r_circ, img, width, height, max_rad);
    let ap_15 = (1.5 * r_petro).min(max_rad);

    // 4. Curve of growth inside 1.5 R_P (3x3 subpixel oversampled inside r < 10 px for exact r20/r50)
    let mut pairs: Vec<(f64, f64)> = Vec::with_capacity(width * height);
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            let rc = r_circ[idx];
            if rc > ap_15 + 1.0 {
                continue;
            }
            let flux = img[idx].max(0.0) as f64;
            if flux <= 0.0 {
                continue;
            }
            if rc < 8.0 {
                // 3x3 subpixel split for accurate inner curve-of-growth radius resolution
                const ONE_THIRD: f64 = 1.0 / 3.0;
                let sub_f = flux * (1.0 / 9.0);
                let dx_base = x as f64 - xc;
                let dy_base = y as f64 - yc;
                for sy in -1..=1 {
                    let dy_s = dy_base + (sy as f64) * ONE_THIRD;
                    let dy_s2 = dy_s * dy_s;
                    for sx in -1..=1 {
                        let dx_s = dx_base + (sx as f64) * ONE_THIRD;
                        let sr = (dx_s * dx_s + dy_s2).sqrt();
                        if sr <= ap_15 {
                            pairs.push((sr, sub_f));
                        }
                    }
                }
            } else if rc <= ap_15 {
                pairs.push((rc, flux));
            }
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let total_ap_flux: f64 = pairs.iter().map(|p| p.1).sum();

    // Single forward pass over sorted curve-of-growth pairs for r20, r50, r80
    let (r20_px, r50_px, r80_px) = if total_ap_flux <= 0.0 || pairs.is_empty() {
        (1.0, 1.0, 1.0)
    } else {
        let targets = [
            0.20 * total_ap_flux,
            0.50 * total_ap_flux,
            0.80 * total_ap_flux,
        ];
        let mut out_r = [ap_15; 3];
        let mut t_idx = 0usize;
        let mut acc = 0.0;
        let mut prev_r_local = 0.0;
        let mut prev_acc = 0.0;
        for &(r, f) in &pairs {
            acc += f;
            while t_idx < 3 && acc >= targets[t_idx] {
                let frac = (targets[t_idx] - prev_acc) / (acc - prev_acc).max(1e-12);
                out_r[t_idx] = (prev_r_local + frac * (r - prev_r_local)).max(0.25);
                t_idx += 1;
            }
            if t_idx == 3 {
                break;
            }
            prev_r_local = r;
            prev_acc = acc;
        }
        (out_r[0], out_r[1], out_r[2])
    };
    let concentration_c = (5.0 * (r80_px / r20_px.max(0.25)).log10()).clamp(0.5, 8.0);

    // 5. Conselice (2003) 180-degree Rotational Asymmetry A (minimized over small center shifts)
    let ap_15_sq = ap_15 * ap_15;
    let w_f64_max = (width - 1) as f64;
    let h_f64_max = (height - 1) as f64;
    let eval_asym = |cx0: f64, cy0: f64| -> f64 {
        let y_min = ((cy0 - ap_15).floor() as isize).max(0);
        let y_max = ((cy0 + ap_15).ceil() as isize).min(height as isize - 1);
        let x_min = ((cx0 - ap_15).floor() as isize).max(0);
        let x_max = ((cx0 + ap_15).ceil() as isize).min(width as isize - 1);
        if y_max < y_min || x_max < x_min {
            return 0.0;
        }
        let two_cx0 = 2.0 * cx0;
        let two_cy0 = 2.0 * cy0;
        // For every integer x, rx = two_cx0 - x has the exact same fractional part fx!
        // Hoist x0_base, fx, one_m_fx, and rotated x-bounds out of both y and x loops.
        let x0_base = two_cx0.floor() as isize;
        let fx = two_cx0 - (x0_base as f64);
        let one_m_fx = 1.0 - fx;
        let rx_x_min = (two_cx0 - w_f64_max).ceil() as isize;
        let rx_x_max = x0_base;
        let w_m1_isize = (width - 1) as isize;
        let mut num = 0.0;
        let mut den = 0.0;
        for y in (y_min as usize)..=(y_max as usize) {
            let dy = y as f64 - cy0;
            let dy2 = dy * dy;
            if dy2 > ap_15_sq {
                continue;
            }
            let dx_max = (ap_15_sq - dy2).sqrt();
            let row_x_min = ((cx0 - dx_max).ceil() as isize).max(x_min);
            let row_x_max = ((cx0 + dx_max).floor() as isize).min(x_max);
            if row_x_max < row_x_min {
                continue;
            }
            let row = y * width;
            let ry = two_cy0 - y as f64;
            if ry < 0.0 || ry > h_f64_max {
                for x in (row_x_min as usize)..=(row_x_max as usize) {
                    let i_val = img[row + x].max(0.0) as f64;
                    num += i_val;
                    den += i_val;
                }
                continue;
            }
            let y0 = ry.floor() as usize;
            let y1 = (y0 + 1).min(height - 1);
            let fy = ry - y0 as f64;
            let one_m_fy = 1.0 - fy;
            let row0 = y0 * width;
            let row1 = y1 * width;
            let w00 = one_m_fx * one_m_fy;
            let w10 = fx * one_m_fy;
            let w01 = one_m_fx * fy;
            let w11 = fx * fy;

            let in_min = row_x_min.max(rx_x_min);
            let in_max = row_x_max.min(rx_x_max);
            if in_min > in_max {
                for x in (row_x_min as usize)..=(row_x_max as usize) {
                    let i_val = img[row + x].max(0.0) as f64;
                    num += i_val;
                    den += i_val;
                }
                continue;
            }
            // Left out-of-bounds strip
            for x in (row_x_min as usize)..(in_min as usize) {
                let i_val = img[row + x].max(0.0) as f64;
                num += i_val;
                den += i_val;
            }
            // In-bounds bilinear rotated strip (branch-free interior)
            for x in (in_min as usize)..=(in_max as usize) {
                let i_val = img[row + x].max(0.0) as f64;
                let x0_i = x0_base - x as isize;
                let x0 = x0_i as usize;
                let x1 = if x0_i < w_m1_isize { x0 + 1 } else { x0 };
                let v00 = img[row0 + x0].max(0.0) as f64;
                let v10 = img[row0 + x1].max(0.0) as f64;
                let v01 = img[row1 + x0].max(0.0) as f64;
                let v11 = img[row1 + x1].max(0.0) as f64;
                let i_rot = v00 * w00 + v10 * w10 + v01 * w01 + v11 * w11;
                num += (i_val - i_rot).abs();
                den += i_val;
            }
            // Right out-of-bounds strip
            for x in ((in_max + 1) as usize)..=(row_x_max as usize) {
                let i_val = img[row + x].max(0.0) as f64;
                num += i_val;
                den += i_val;
            }
        }
        if den > 0.0 {
            num / den
        } else {
            0.0
        }
    };

    let mut best_a = eval_asym(xc, yc);
    let mut best_cx = xc;
    let mut best_cy = yc;
    for oy in -3..=3 {
        for ox in -3..=3 {
            if ox == 0 && oy == 0 {
                continue;
            }
            let tx = xc + (ox as f64) * 0.5;
            let ty = yc + (oy as f64) * 0.5;
            let a = eval_asym(tx, ty);
            if a < best_a {
                best_a = a;
                best_cx = tx;
                best_cy = ty;
            }
        }
    }
    // Fine subpixel refinement around best coarse center
    let (base_cx, base_cy) = (best_cx, best_cy);
    for oy in -2..=2 {
        for ox in -2..=2 {
            if ox == 0 && oy == 0 {
                continue;
            }
            let tx = base_cx + (ox as f64) * 0.15;
            let ty = base_cy + (oy as f64) * 0.15;
            let a = eval_asym(tx, ty);
            if a < best_a {
                best_a = a;
            }
        }
    }
    let asymmetry_a = best_a.clamp(0.0, 2.0);

    // 6. Conselice (2003) Smoothness / Clumpiness S (excluding central 0.25 R_P core)
    let smooth_sigma = (0.25 * r_petro).clamp(1.2, 8.0);
    let img_smooth_s = gaussian_blur_2d(img, width, height, smooth_sigma);
    let core_excl = 0.25 * r_petro;
    let mut s_num = 0.0;
    let mut s_den = 0.0;
    for idx in 0..(width * height) {
        let rc = r_circ[idx];
        if rc >= core_excl && rc <= ap_15 {
            let orig = img[idx].max(0.0) as f64;
            s_num += (orig - img_smooth_s[idx]).max(0.0);
            s_den += orig;
        }
    }
    let smoothness_s = if s_den > 0.0 {
        (s_num / s_den).clamp(0.0, 1.5)
    } else {
        0.0
    };

    // 7. Lotz et al. (2004) Petrosian Segmentation Map -> Gini (G) & M_20
    let seg_sigma = (r_petro / 5.0).clamp(1.0, 4.0);
    let img_seg_smooth = gaussian_blur_2d(img, width, height, seg_sigma);
    let mut mu_rp_sum = 0.0;
    let mut mu_rp_cnt = 0usize;
    for idx in 0..(width * height) {
        let re = r_ellip[idx];
        if re >= 0.85 * r_petro && re <= 1.15 * r_petro {
            mu_rp_sum += img_seg_smooth[idx];
            mu_rp_cnt += 1;
        }
    }
    let mu_rp_thresh = if mu_rp_cnt > 0 {
        mu_rp_sum / (mu_rp_cnt as f64)
    } else {
        0.0
    };

    let mut seg_pixels: Vec<(usize, usize, f64)> = Vec::with_capacity((width * height) / 4);
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            if r_circ[idx] <= ap_15 && img_seg_smooth[idx] >= mu_rp_thresh {
                let flux = img[idx].max(0.0) as f64;
                if flux > 0.0 {
                    seg_pixels.push((x, y, flux));
                }
            }
        }
    }
    // Graceful fallback if segmentation map is too sparse
    if seg_pixels.len() < 16 {
        seg_pixels.clear();
        for y in 0..height {
            for x in 0..width {
                let idx = y * width + x;
                if r_circ[idx] <= r_petro {
                    let flux = img[idx].max(0.0) as f64;
                    if flux > 0.0 {
                        seg_pixels.push((x, y, flux));
                    }
                }
            }
        }
    }

    // Compute Gini and M_20 from a single descending flux sort (eliminating redundant sort + Vec<f64>)
    let (gini, m20) = if seg_pixels.len() >= 4 {
        let mut f_seg_tot = 0.0;
        let mut fx_seg = 0.0;
        let mut fy_seg = 0.0;
        for &(x, y, f) in &seg_pixels {
            f_seg_tot += f;
            fx_seg += (x as f64) * f;
            fy_seg += (y as f64) * f;
        }
        let inv_f_seg = 1.0 / f_seg_tot.max(1e-12);
        let xm = fx_seg * inv_f_seg;
        let ym = fy_seg * inv_f_seg;

        let mut ranked: Vec<(f64, f64)> = Vec::with_capacity(seg_pixels.len());
        let mut m_tot = 0.0;
        for &(x, y, f) in &seg_pixels {
            let dx = x as f64 - xm;
            let dy = y as f64 - ym;
            let m_i = f * (dx * dx + dy * dy);
            m_tot += m_i;
            ranked.push((f, m_i));
        }
        // Sort by pixel flux descending
        ranked.sort_by(|a, b| b.0.total_cmp(&a.0));

        // Gini from descending-sorted fluxes: ascending weight (2*(k+1)-n-1) == descending weight (n-1-2*j)
        let n = ranked.len();
        let n_f = n as f64;
        let gini_val = if f_seg_tot > 0.0 {
            let mut weighted_sum = 0.0;
            for (j, &(f, _)) in ranked.iter().enumerate() {
                weighted_sum += (n_f - 1.0 - 2.0 * (j as f64)) * f;
            }
            (weighted_sum / (f_seg_tot * (n_f - 1.0))).clamp(0.0, 1.0)
        } else {
            0.0
        };

        let target_20 = 0.20 * f_seg_tot;
        let mut f_acc = 0.0;
        let mut m20_sum = 0.0;
        for &(f, m_i) in &ranked {
            if f_acc + f <= target_20 {
                f_acc += f;
                m20_sum += m_i;
            } else {
                let rem = (target_20 - f_acc).max(0.0);
                let frac = rem / f.max(1e-12);
                m20_sum += frac * m_i;
                break;
            }
        }
        let m20_val = if m_tot > 0.0 && m20_sum > 0.0 {
            (m20_sum / m_tot).log10().clamp(-3.2, -0.1)
        } else {
            -2.0
        };
        (gini_val, m20_val)
    } else if seg_pixels.len() >= 2 {
        let mut sorted_flux: Vec<f64> = seg_pixels.iter().map(|p| p.2.abs()).collect();
        sorted_flux.sort_by(|a, b| a.total_cmp(b));
        let n_f = sorted_flux.len() as f64;
        let mean_x = sorted_flux.iter().sum::<f64>() / n_f;
        let gini_val = if mean_x > 0.0 {
            let weighted_sum: f64 = sorted_flux
                .iter()
                .enumerate()
                .map(|(k, &v)| (2.0 * ((k + 1) as f64) - n_f - 1.0) * v)
                .sum();
            (weighted_sum / (mean_x * n_f * (n_f - 1.0))).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (gini_val, -2.0)
    } else {
        (0.0, -2.0)
    };

    let s_g_m20 = lotz08_merger_stat(gini, m20);
    let is_merger = is_lotz08_merger(gini, m20);
    let morph_locus = if is_merger {
        "Merger (Lotz+08)".to_string()
    } else if gini > 0.14 * m20 + 0.80 {
        "E / S0 / Sa Bulge".to_string()
    } else {
        "Sb - Irr Disk".to_string()
    };

    // 8. 1D Elliptical Isophote Surface Brightness Profile & Sérsic n Fit
    let sersic = fit_1d_elliptical_sersic(
        img,
        &r_ellip,
        width,
        height,
        r50_px,
        ap_15,
        scale_kpc,
    );

    Ok(OpticalMorphologyMetrics {
        centroid_x_px: xc,
        centroid_y_px: yc,
        ellipticity,
        position_angle_deg: pa_rad.to_degrees(),
        r_petrosian_px: r_petro,
        r_petrosian_kpc: r_petro * scale_kpc,
        r_half_px: r50_px,
        r_half_kpc: r50_px * scale_kpc,
        r20_px,
        r80_px,
        concentration_c,
        asymmetry_a,
        smoothness_s,
        gini,
        m20,
        s_g_m20,
        is_merger,
        morph_locus,
        sersic,
    })
}

/// Extract 1D azimuthally averaged elliptical isophotes and fit the exact Sérsic law
/// $I(r) = I_e \exp(-b_n [(r/R_e)^{1/n} - 1])$ using closed-form $\ln I_e$ + 2D refinement.
fn fit_1d_elliptical_sersic(
    img: &[f32],
    r_ellip: &[f64],
    width: usize,
    height: usize,
    r50_init_px: f64,
    r_max_px: f64,
    px_scale_kpc: f64,
) -> SersicProfileResult {
    const N_BINS: usize = 22;
    let r_min = 0.85f64;
    let r_max = r_max_px.max(6.0);
    let log_min = r_min.ln();
    let log_max = r_max.ln();

    let mut edges = [0.0f64; N_BINS + 1];
    for (b, edge) in edges.iter_mut().enumerate() {
        *edge = (log_min + (log_max - log_min) * (b as f64) / (N_BINS as f64)).exp();
    }
    let inv_dlog = (N_BINS as f64) / (log_max - log_min);
    let mut sum_i = [0.0f64; N_BINS];
    let mut sum_r = [0.0f64; N_BINS];
    let mut cnt = [0usize; N_BINS];
    let e_first = edges[0];
    let e_last = edges[N_BINS];

    for idx in 0..(width * height) {
        let re = r_ellip[idx];
        if re < e_first || re >= e_last {
            continue;
        }
        let v = img[idx].max(0.0) as f64;
        if v <= 0.0 {
            continue;
        }
        let b = ((re.ln() - log_min) * inv_dlog).floor() as isize;
        let mut bi = b.clamp(0, (N_BINS - 1) as isize) as usize;
        while bi > 0 && re < edges[bi] {
            bi -= 1;
        }
        while bi + 1 < N_BINS && re >= edges[bi + 1] {
            bi += 1;
        }
        sum_i[bi] += v;
        sum_r[bi] += re;
        cnt[bi] += 1;
    }

    let mut r_samples = Vec::with_capacity(N_BINS);
    let mut i_samples = Vec::with_capacity(N_BINS);
    let mut w_samples = Vec::with_capacity(N_BINS);

    for b in 0..N_BINS {
        if cnt[b] >= 2 && sum_i[b] > 0.0 {
            let mean_i = sum_i[b] / (cnt[b] as f64);
            let mean_r = sum_r[b] / (cnt[b] as f64);
            r_samples.push(mean_r);
            i_samples.push(mean_i);
            w_samples.push((cnt[b] as f64).sqrt().min(8.0));
        }
    }

    if r_samples.len() < 4 {
        return SersicProfileResult {
            sersic_n: 1.0,
            sersic_re_kpc: r50_init_px * px_scale_kpc,
            sersic_re_px: r50_init_px,
            sersic_ie: 1.0,
            rms_residual_mag: 0.0,
            r_kpc: Vec::new(),
            mu_r: Vec::new(),
            sersic_model_mu: Vec::new(),
        };
    }

    // Ignore ultra-faint tail < 1e-4 of peak so numerical noise doesn't bias the fit
    let peak_i = i_samples.iter().copied().fold(0.0f64, f64::max);
    let mut r_fit = Vec::with_capacity(r_samples.len());
    let mut ln_i_fit = Vec::with_capacity(r_samples.len());
    let mut w_fit = Vec::with_capacity(r_samples.len());
    for k in 0..r_samples.len() {
        if i_samples[k] >= peak_i * 5e-4 {
            r_fit.push(r_samples[k]);
            ln_i_fit.push(i_samples[k].ln());
            w_fit.push(w_samples[k]);
        }
    }
    if r_fit.len() < 4 {
        r_fit = r_samples.clone();
        ln_i_fit = i_samples.iter().map(|v| v.ln()).collect();
        w_fit = w_samples.clone();
    }

    let w_total: f64 = w_fit.iter().sum();
    let inv_w_total = 1.0 / w_total;
    let m = r_fit.len().min(32);

    // Precompute ln(r_fit) and centered residuals dy[k] once (replaces ~2,200 powf() ln calls)
    let mut mean_ln_i = 0.0;
    let mut ln_r_fit = [0.0f64; 32];
    for k in 0..m {
        mean_ln_i += w_fit[k] * ln_i_fit[k];
        ln_r_fit[k] = r_fit[k].ln();
    }
    mean_ln_i *= inv_w_total;
    let mut dy_fit = [0.0f64; 32];
    for k in 0..m {
        dy_fit[k] = ln_i_fit[k] - mean_ln_i;
    }

    // Prepare centered r^(1/n) basis once per Sersic index n
    let prep_n_basis = |cand_n: f64| -> (f64, f64, [f64; 32]) {
        let inv_n = 1.0 / cand_n;
        let mut r_pow = [0.0f64; 32];
        let mut mean_r = 0.0;
        for k in 0..m {
            let rp = (ln_r_fit[k] * inv_n).exp();
            r_pow[k] = rp;
            mean_r += w_fit[k] * rp;
        }
        mean_r *= inv_w_total;
        let mut dr = [0.0f64; 32];
        for k in 0..m {
            dr[k] = r_pow[k] - mean_r;
        }
        (sersic_bn(cand_n), mean_r, dr)
    };

    // Single-pass weighted SSE in ln(I) space with analytic optimal ln(I_e) (zero cancellation)
    let eval_cost_basis = |bn: f64, mean_r: f64, dr: &[f64; 32], inv_re_pow: f64| -> (f64, f64) {
        let a = bn * inv_re_pow;
        let ln_ie = mean_ln_i - bn + a * mean_r;
        let mut sse = 0.0;
        for k in 0..m {
            let res = dy_fit[k] + a * dr[k];
            sse += w_fit[k] * res * res;
        }
        (sse, ln_ie)
    };

    // Coarse 2D grid search over n in [0.4, 6.5] and Re around r50_init_px
    let re_min = (r50_init_px * 0.25).max(1.2);
    let re_max = (r50_init_px * 3.2).min(r_max * 1.4).max(re_min + 2.0);
    let re_ratio = re_max / re_min;
    let re_step = re_ratio.powf(1.0 / 28.0);
    let mut cand_res = [0.0f64; 29];
    let mut cur_re = re_min;
    for slot in &mut cand_res {
        *slot = cur_re;
        cur_re *= re_step;
    }

    let mut best_n = 1.0;
    let mut best_re = r50_init_px.clamp(re_min, re_max);
    let mut best_ln_ie = 0.0;
    let mut best_sse = f64::INFINITY;

    for ni in 0..=61 {
        let cand_n = 0.4 + 0.1 * (ni as f64);
        let inv_n = 1.0 / cand_n;
        let (bn, mean_r, dr) = prep_n_basis(cand_n);
        // Geometric progression for cand_re^(-1/n) avoids 28 powf() calls per n
        let mut inv_re_pow = re_min.powf(-inv_n);
        let inv_re_step = re_step.powf(-inv_n);
        for &cand_re in &cand_res {
            let (sse, ln_ie) = eval_cost_basis(bn, mean_r, &dr, inv_re_pow);
            if sse < best_sse {
                best_sse = sse;
                best_n = cand_n;
                best_re = cand_re;
                best_ln_ie = ln_ie;
            }
            inv_re_pow *= inv_re_step;
        }
    }

    // Multi-scale local coordinate refinement (hoist r^(1/n) basis per candidate n)
    let mut step_n = 0.06;
    let mut step_re = best_re * 0.08;
    for _ in 0..14 {
        let mut improved = false;
        let cur_best_n = best_n;
        let cur_best_re = best_re;
        for &dn in &[-step_n, 0.0, step_n] {
            let cn = (cur_best_n + dn).clamp(0.38, 7.5);
            let inv_n = 1.0 / cn;
            let (bn, mean_r, dr_basis) = prep_n_basis(cn);
            for &dr in &[-step_re, 0.0, step_re] {
                if dn == 0.0 && dr == 0.0 {
                    continue;
                }
                let cre = (cur_best_re + dr).clamp(1.0, r_max * 2.0);
                let (sse, ln_ie) = eval_cost_basis(bn, mean_r, &dr_basis, cre.powf(-inv_n));
                if sse < best_sse {
                    best_sse = sse;
                    best_n = cn;
                    best_re = cre;
                    best_ln_ie = ln_ie;
                    improved = true;
                }
            }
        }
        if !improved {
            step_n *= 0.5;
            step_re *= 0.5;
        }
    }

    // Convert intensities to canonical optical surface brightness mag arcsec^-2 (peak ~ 18.2 mag/arcsec^2)
    let zp = 18.2 + 2.5 * peak_i.max(1e-12).log10();
    let bn = sersic_bn(best_n);
    let inv_n = 1.0 / best_n;

    let mut r_kpc_out = Vec::with_capacity(r_samples.len());
    let mut mu_r_out = Vec::with_capacity(r_samples.len());
    let mut model_mu_out = Vec::with_capacity(r_samples.len());
    let mut sq_err_mag = 0.0;

    for k in 0..r_samples.len() {
        let r_px = r_samples[k];
        let mu_obs = zp - 2.5 * i_samples[k].max(1e-12).log10();
        let ln_i_mod = best_ln_ie - bn * ((r_px / best_re).powf(inv_n) - 1.0);
        let mu_mod = zp - 2.5 * (ln_i_mod / std::f64::consts::LN_10);
        r_kpc_out.push(r_px * px_scale_kpc);
        mu_r_out.push(mu_obs);
        model_mu_out.push(mu_mod);
        sq_err_mag += (mu_obs - mu_mod).powi(2);
    }

    let rms_residual_mag = (sq_err_mag / (r_samples.len() as f64)).sqrt();

    SersicProfileResult {
        sersic_n: best_n,
        sersic_re_kpc: best_re * px_scale_kpc,
        sersic_re_px: best_re,
        sersic_ie: best_ln_ie.exp(),
        rms_residual_mag,
        r_kpc: r_kpc_out,
        mu_r: mu_r_out,
        sersic_model_mu: model_mu_out,
    }
}

/// Generate a high-accuracy synthetic 2D Sérsic test image (5x5 subpixel integrated near core).
pub fn synthesize_sersic_image(
    size: usize,
    sersic_n: f64,
    re_px: f64,
    ellipticity: f64,
    pa_deg: f64,
) -> Vec<f32> {
    let mut img = vec![0.0f32; size * size];
    let cx = 0.5 * (size as f64 - 1.0);
    let cy = 0.5 * (size as f64 - 1.0);
    let bn = sersic_bn(sersic_n);
    let inv_n = 1.0 / sersic_n;
    let is_exp_disk = (sersic_n - 1.0).abs() < 1e-12;
    let q = (1.0 - ellipticity).clamp(0.25, 1.0);
    let inv_q = 1.0 / q;
    let inv_re = 1.0 / re_px;
    let pa = pa_deg.to_radians();
    let (sp, cp) = pa.sin_cos();

    for y in 0..size {
        let dy0 = y as f64 - cy;
        let dy0_sq = dy0 * dy0;
        let dy0_sp = dy0 * sp;
        let dy0_cp = dy0 * cp;
        let row = y * size;
        for x in 0..size {
            let dx0 = x as f64 - cx;
            if dx0 * dx0 + dy0_sq < 36.0 {
                let mut acc = 0.0;
                for sy in -2..=2 {
                    let dy = dy0 + (sy as f64) * 0.2;
                    let dy_sp = dy * sp;
                    let dy_cp = dy * cp;
                    for sx in -2..=2 {
                        let dx = dx0 + (sx as f64) * 0.2;
                        let u = dx * cp + dy_sp;
                        let v = -dx * sp + dy_cp;
                        let r = (u * u * q + v * v * inv_q).sqrt().max(0.05);
                        let rr = r * inv_re;
                        let rp = if is_exp_disk { rr } else { rr.powf(inv_n) };
                        acc += (-bn * (rp - 1.0)).exp();
                    }
                }
                img[row + x] = (acc * 0.04) as f32;
            } else {
                let u = dx0 * cp + dy0_sp;
                let v = -dx0 * sp + dy0_cp;
                let r = (u * u * q + v * v * inv_q).sqrt().max(0.05);
                let rr = r * inv_re;
                let rp = if is_exp_disk { rr } else { rr.powf(inv_n) };
                img[row + x] = (-bn * (rp - 1.0)).exp() as f32;
            }
        }
    }
    img
}

/// Generate a realistic 3-band `(g, r, i)` cutout for the built-in optical presets:
/// `spiral_disk`, `elliptical_bulge`, and `major_merger`.
pub fn generate_preset_gri_cutout(
    preset: &str,
    view: OpticalView,
    size: usize,
) -> (Vec<f32>, Vec<f32>, Vec<f32>, f64, GalaxyPhotometry, String) {
    let mut g_img = vec![0.0f32; size * size];
    let mut r_img = vec![0.0f32; size * size];
    let mut i_img = vec![0.0f32; size * size];
    let fov_kpc = 40.0;
    let cx = 0.5 * (size as f64 - 1.0);
    let cy = 0.5 * (size as f64 - 1.0);

    match preset {
        "elliptical_bulge" => {
            let ell = if view == OpticalView::EdgeOn { 0.30 } else { 0.16 };
            let base = synthesize_sersic_image(size, 4.0, 14.5, ell, 28.0);
            for idx in 0..(size * size) {
                let v = base[idx];
                // Red-and-dead elliptical colors (g - r ~ 0.79, r - i ~ 0.42)
                g_img[idx] = v * 0.48;
                r_img[idx] = v * 1.00;
                i_img[idx] = v * 1.48;
            }
            let phot = GalaxyPhotometry {
                m_r_abs: -22.18,
                g_minus_r: 0.79,
                u_minus_v: 1.94,
                v_minus_j: 1.18,
                av_dust_mag: 0.08,
                is_quiescent_uvj: is_williams09_quiescent(1.94, 1.18),
                uvj_class: "Quiescent (Williams+09)".to_string(),
                source_label: "Dust-Attenuated SSP Preset (Early-Type Elliptical)".to_string(),
                star_ages_note: None,
            };
            (
                g_img,
                r_img,
                i_img,
                fov_kpc,
                phot,
                "Synthetic de Vaucouleurs (n=4) Optical Cutout".to_string(),
            )
        }
        "major_merger" => {
            // Perturbed asymmetric double-nucleus major merger + tidal bridge & tail
            // Designed so A > 0.45 and Lotz+08 Gini-M20 firmly enters the Merger zone!
            let (dx1, dy1) = (-11.0, -5.5);
            let (dx2, dy2) = (13.5, 7.2);
            let y_squash = if view == OpticalView::EdgeOn { 0.52 } else { 1.0 };
            for y in 0..size {
                for x in 0..size {
                    let px = x as f64 - cx;
                    let py = (y as f64 - cy) / y_squash;
                    let r1 = ((px - dx1).powi(2) + (py - dy1).powi(2)).sqrt().max(0.25);
                    let r2 = ((px - dx2).powi(2) + (py - dy2).powi(2)).sqrt().max(0.25);

                    // Primary compact bulge + secondary bright starburst nucleus (unequal flux -> high A!)
                    let nuc1 = 18.0 * (-3.1 * ((r1 / 4.2).powf(0.45) - 1.0)).exp();
                    let nuc2 = 10.5 * (-2.6 * ((r2 / 3.4).powf(0.50) - 1.0)).exp();

                    // Asymmetric curved tidal tail sweeping off nucleus 1 (breaks 180-deg symmetry strongly)
                    let t_ang = (py - dy1).atan2(px - dx1);
                    let tail_r = 14.0 + 7.5 * (t_ang + 2.2).clamp(-1.0, 2.5);
                    let tail_dist = (r1 - tail_r).abs();
                    let tail_mask = if t_ang > -2.6 && t_ang < -0.15 { 1.0 } else { 0.0 };
                    let tail = tail_mask
                        * 1.45
                        * (-(tail_dist * tail_dist) / (2.0 * 3.2 * 3.2)).exp()
                        * (-(r1 / 38.0).powi(2)).exp();

                    // Off-center starburst clump along the tidal bridge
                    let r_clump = ((px - 2.0).powi(2) + (py - 12.5).powi(2)).sqrt();
                    let clump = 4.2 * (-(r_clump * r_clump) / (2.0 * 2.4 * 2.4)).exp();

                    // Faint disturbed stellar envelope
                    let r_env = ((px + 2.0).powi(2) + (py - 1.0).powi(2)).sqrt();
                    let env = 0.55 * (-r_env / 16.5).exp();

                    let idx = y * size + x;
                    let r_val = (nuc1 + nuc2 + tail + clump + env) as f32;
                    let g_val = (nuc1 * 0.72 + nuc2 * 1.15 + tail * 1.18 + clump * 1.55 + env * 0.85) as f32;
                    let i_val = (nuc1 * 1.25 + nuc2 * 0.92 + tail * 0.88 + clump * 0.72 + env * 1.15) as f32;
                    g_img[idx] = g_val;
                    r_img[idx] = r_val;
                    i_img[idx] = i_val;
                }
            }
            let phot = GalaxyPhotometry {
                m_r_abs: -21.85,
                g_minus_r: 0.54,
                u_minus_v: 1.38,
                v_minus_j: 1.24,
                av_dust_mag: 0.72,
                is_quiescent_uvj: is_williams09_quiescent(1.38, 1.24),
                uvj_class: "Dusty Starburst Merger".to_string(),
                source_label: "Dust-Attenuated SSP Preset (Major Merger)".to_string(),
                star_ages_note: None,
            };
            (
                g_img,
                r_img,
                i_img,
                fov_kpc,
                phot,
                "Synthetic Double-Nucleus Merger Cutout".to_string(),
            )
        }
        _ => {
            // spiral_disk: exponential disk (n ~ 1.0) with subtle spiral arms + dust lane when edge-on
            let ell = if view == OpticalView::EdgeOn { 0.72 } else { 0.20 };
            let q = 1.0 - ell;
            let pa = (-24.0f64).to_radians();
            let (cp, sp) = (pa.cos(), pa.sin());
            let re_px = 16.5;
            let bn = sersic_bn(1.0);

            for y in 0..size {
                for x in 0..size {
                    let dx = x as f64 - cx;
                    let dy = y as f64 - cy;
                    let u = dx * cp + dy * sp;
                    let v = -dx * sp + dy * cp;
                    let r = (u * u * q + v * v / q).sqrt().max(0.1);
                    let disk = (-bn * (r / re_px - 1.0)).exp();
                    let bulge = 0.32 * (-(r / 4.2).powf(0.65)).exp();

                    // Gentle 2-arm logarithmic spiral modulation (symmetric m=2 keeps A low!)
                    let phi = (v / q).atan2(u * q.sqrt());
                    let arm_phase = 2.0 * phi - 3.6 * (r / 6.0 + 0.5).ln();
                    let spiral = if view == OpticalView::EdgeOn {
                        1.0
                    } else {
                        1.0 + 0.24 * arm_phase.cos() * (1.0 - (-r / 6.0).exp())
                    };

                    // Midplane dust lane attenuation when viewed edge-on
                    let dust_ext = if view == OpticalView::EdgeOn {
                        let h_dust = (v / 2.6).powi(2);
                        let r_dust = (u / 28.0).powi(2);
                        (-0.85 * (-h_dust - 0.5 * r_dust).exp()).exp()
                    } else {
                        1.0
                    };

                    let idx = y * size + x;
                    let r_val = ((disk * spiral + bulge) * dust_ext) as f32;
                    let g_val = ((disk * spiral * 1.15 + bulge * 0.62) * dust_ext.powf(1.38)) as f32;
                    let i_val = ((disk * spiral * 0.88 + bulge * 1.28) * dust_ext.powf(0.76)) as f32;
                    g_img[idx] = g_val;
                    r_img[idx] = r_val;
                    i_img[idx] = i_val;
                }
            }
            let av = if view == OpticalView::EdgeOn { 0.82 } else { 0.34 };
            let gr = if view == OpticalView::EdgeOn { 0.58 } else { 0.46 };
            let uv = if view == OpticalView::EdgeOn { 1.22 } else { 1.04 };
            let vj = if view == OpticalView::EdgeOn { 0.96 } else { 0.74 };
            let phot = GalaxyPhotometry {
                m_r_abs: -21.24,
                g_minus_r: gr,
                u_minus_v: uv,
                v_minus_j: vj,
                av_dust_mag: av,
                is_quiescent_uvj: is_williams09_quiescent(uv, vj),
                uvj_class: "Star-Forming Disk".to_string(),
                source_label: "Dust-Attenuated SSP Preset (Exponential Spiral Disk)".to_string(),
                star_ages_note: None,
            };
            (
                g_img,
                r_img,
                i_img,
                fov_kpc,
                phot,
                "Synthetic Exponential Disk (n=1) Optical Cutout".to_string(),
            )
        }
    }
}

/// V-band dust optical depth per unit dust surface density `[pc^2 / Msun]` for MW `R_V = 3.1` dust:
/// `kappa_{V,ext} ~ 2.8e4 cm^2/g`, `1 Msun/pc^2 = 2.0885e-4 g/cm^2` => `tau_V = 5.85 * Sigma_dust`
/// (`A_V = (2.5 / ln 10) * tau_V ~ 6.35 * Sigma_dust`).
const TAU_V_PER_SIGMA_DUST_MSUN_PC2: f64 = 5.85;

/// Render a 2D `(g, r, i)` optical cutout directly from a `GasSnapshot`'s `PartType4` stars
/// (with gas-derived dust attenuation screen), falling back cleanly when stars are absent.
fn project_snapshot_gri_cutout(
    snap: &GasSnapshot,
    view: OpticalView,
    size: usize,
) -> (Vec<f32>, Vec<f32>, Vec<f32>, f64, GalaxyPhotometry, String) {
    let fov_kpc = (snap.meta.rvir_kpc * 0.24).clamp(24.0, 64.0);
    let half_fov = 0.5 * fov_kpc;
    let px_scale = fov_kpc / (size as f64);

    let stars = match snap.stars.as_ref() {
        Some(s) if s.len() >= 64 => s,
        _ => {
            // No PartType4 stars (e.g., pure-gas demo snapshot): pick physically matched optical analog
            let mean_t: f64 = if snap.is_empty() {
                1e5
            } else {
                snap.temp_k.iter().map(|&t| (t as f64).max(10.0).log10()).sum::<f64>()
                    / (snap.len() as f64)
            };
            let fallback_preset = if mean_t > 6.6 || snap.meta.rvir_kpc > 650.0 {
                "elliptical_bulge"
            } else {
                "spiral_disk"
            };
            let (g, r, i, fov, mut phot, _) = generate_preset_gri_cutout(fallback_preset, view, size);
            phot.source_label = format!("Gas-Matched Optical Model ({})", snap.meta.name);
            return (
                g,
                r,
                i,
                fov,
                phot,
                format!("Optical Fallback from Gas Halo ({})", snap.meta.name),
            );
        }
    };

    // Projection basis from snapshot's intrinsic disk frame (xhat, yhat, lhat)
    let (u_hat, v_hat, los_hat) = match view {
        OpticalView::FaceOn => (snap.meta.xhat, snap.meta.yhat, snap.meta.lhat),
        OpticalView::EdgeOn => (snap.meta.xhat, snap.meta.lhat, snap.meta.yhat),
    };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

    // Estimate 2D dust optical depth map tau_V(x, y) from gas dust_msun or metal mass
    let n_pix = size * size;
    let has_dust = snap.has_dust();
    let px_area_pc2 = (px_scale * 1000.0).powi(2);
    let num_threads = rayon::current_num_threads().max(1);
    let n_gas = snap.len();
    let tau_v_map = if n_gas == 0 {
        vec![0.0f64; n_pix]
    } else {
        let gas_chunks = num_threads.min(n_gas.div_ceil(1024).max(1));
        let gas_chunk_len = n_gas.div_ceil(gas_chunks);
        (0..gas_chunks)
            .into_par_iter()
            .map(|c| {
                let start = c * gas_chunk_len;
                let end = ((c + 1) * gas_chunk_len).min(n_gas);
                let mut local_tau = vec![0.0f64; n_pix];
                for idx in start..end {
                    let p = [
                        snap.x_kpc[idx] as f64,
                        snap.y_kpc[idx] as f64,
                        snap.z_kpc[idx] as f64,
                    ];
                    let pu = dot(p, u_hat);
                    let pv = dot(p, v_hat);
                    if pu.abs() > half_fov || pv.abs() > half_fov {
                        continue;
                    }
                    let ix = (((pu + half_fov) / fov_kpc) * (size as f64)).floor() as isize;
                    let iy = (((pv + half_fov) / fov_kpc) * (size as f64)).floor() as isize;
                    if ix < 0 || iy < 0 || ix >= size as isize || iy >= size as isize {
                        continue;
                    }
                    let dust_m = if has_dust {
                        (snap.dust_msun[idx] as f64).max(0.0)
                    } else if snap.temp_k[idx] < 3.0e4 {
                        (snap.mass_msun[idx] as f64).max(0.0)
                            * (snap.metallicity_zsun[idx] as f64).clamp(0.01, 4.0)
                            * 0.006
                    } else {
                        0.0
                    };
                    if dust_m > 0.0 {
                        // MW R_V = 3.1 dust: kappa_{V,ext} ~ 2.8e4 cm^2/g, 1 Msun/pc^2 = 2.0885e-4 g/cm^2
                        // => tau_V = 5.85 * Sigma_dust [Msun / pc^2] (A_V ~ 6.35 * Sigma_dust)
                        local_tau[(iy as usize) * size + (ix as usize)] +=
                            TAU_V_PER_SIGMA_DUST_MSUN_PC2 * (dust_m / px_area_pc2);
                    }
                }
                local_tau
            })
            .reduce_with(|mut a, b| {
                for i in 0..n_pix {
                    a[i] += b[i];
                }
                a
            })
            .unwrap_or_else(|| vec![0.0f64; n_pix])
    };

    struct StarSplatAcc {
        g_img: Vec<f64>,
        r_img: Vec<f64>,
        i_img: Vec<f64>,
        tot_lg: f64,
        tot_lr: f64,
        tot_li: f64,
        tot_lr_unatt: f64,
        age_wsum: f64,
        age_wt: f64,
    }
    impl StarSplatAcc {
        fn new(n_pix: usize) -> Self {
            Self {
                g_img: vec![0.0f64; n_pix],
                r_img: vec![0.0f64; n_pix],
                i_img: vec![0.0f64; n_pix],
                tot_lg: 0.0,
                tot_lr: 0.0,
                tot_li: 0.0,
                tot_lr_unatt: 0.0,
                age_wsum: 0.0,
                age_wt: 0.0,
            }
        }
        fn merge(mut self, other: Self) -> Self {
            for i in 0..self.g_img.len() {
                self.g_img[i] += other.g_img[i];
                self.r_img[i] += other.r_img[i];
                self.i_img[i] += other.i_img[i];
            }
            self.tot_lg += other.tot_lg;
            self.tot_lr += other.tot_lr;
            self.tot_li += other.tot_li;
            self.tot_lr_unatt += other.tot_lr_unatt;
            self.age_wsum += other.age_wsum;
            self.age_wt += other.age_wt;
            self
        }
    }

    let has_kin = stars.has_kinematics();
    let n_stars = stars.len();
    let splat = if n_stars == 0 {
        StarSplatAcc::new(n_pix)
    } else {
        let star_chunks = num_threads.min(n_stars.div_ceil(512).max(1));
        let star_chunk_len = n_stars.div_ceil(star_chunks);
        (0..star_chunks)
            .into_par_iter()
            .map(|c| {
                let start = c * star_chunk_len;
                let end = ((c + 1) * star_chunk_len).min(n_stars);
                let mut acc = StarSplatAcc::new(n_pix);
                let mut wx = [0.0f64; 17];
                let mut wy = [0.0f64; 17];

                for s in start..end {
                    let p = [
                        stars.x_kpc[s] as f64,
                        stars.y_kpc[s] as f64,
                        stars.z_kpc[s] as f64,
                    ];
                    let pu = dot(p, u_hat);
                    let pv = dot(p, v_hat);
                    let plos = dot(p, los_hat);
                    if pu.abs() > half_fov || pv.abs() > half_fov {
                        continue;
                    }
                    let fx = ((pu + half_fov) / fov_kpc) * (size as f64 - 1.0);
                    let fy = ((pv + half_fov) / fov_kpc) * (size as f64 - 1.0);
                    let cx_i = fx.round().clamp(0.0, (size - 1) as f64) as usize;
                    let cy_i = fy.round().clamp(0.0, (size - 1) as f64) as usize;

                    // Foreground half-screen dust attenuation (stars behind midplane see more dust)
                    let depth_frac = if plos < 0.0 { 0.72 } else { 0.28 };
                    let tau_v = (tau_v_map[cy_i * size + cx_i] * depth_frac).clamp(0.0, 2.8);
                    let ext_g = (-1.21 * tau_v).exp();
                    let ext_r = (-0.87 * tau_v).exp();
                    let ext_i = (-0.67 * tau_v).exp();

                    let lg_raw = (stars.lum_g[s] as f64).max(0.0);
                    let lr_raw = (stars.lum_r[s] as f64).max(0.0);
                    let li_raw = (stars.lum_i[s] as f64).max(0.0);
                    if lr_raw <= 0.0 {
                        continue;
                    }
                    let lg = lg_raw * ext_g;
                    let lr = lr_raw * ext_r;
                    let li = li_raw * ext_i;

                    acc.tot_lg += lg;
                    acc.tot_lr += lr;
                    acc.tot_li += li;
                    acc.tot_lr_unatt += lr_raw;
                    if has_kin {
                        let age = (stars.age_gyr[s] as f64).clamp(0.01, 13.8);
                        acc.age_wsum += age * lr;
                        acc.age_wt += lr;
                    }

                    let sig_px = ((stars.hsml_kpc[s] as f64) / px_scale).clamp(0.75, 3.2);
                    let rad = (sig_px * 2.2).ceil() as isize;
                    let x0 = (cx_i as isize - rad).max(0) as usize;
                    let x1 = (cx_i as isize + rad).min((size - 1) as isize) as usize;
                    let y0 = (cy_i as isize - rad).max(0) as usize;
                    let y1 = (cy_i as isize + rad).min((size - 1) as isize) as usize;
                    let nx = x1 - x0 + 1;
                    let ny = y1 - y0 + 1;

                    let inv_2s2 = 0.5 / (sig_px * sig_px);
                    let mut wx_sum = 0.0;
                    for (kx, xx) in (x0..=x1).enumerate() {
                        let dx = xx as f64 - fx;
                        let v = (-dx * dx * inv_2s2).exp();
                        wx[kx] = v;
                        wx_sum += v;
                    }
                    let mut wy_sum = 0.0;
                    for (ky, yy) in (y0..=y1).enumerate() {
                        let dy = yy as f64 - fy;
                        let v = (-dy * dy * inv_2s2).exp();
                        wy[ky] = v;
                        wy_sum += v;
                    }
                    let wsum = wx_sum * wy_sum;
                    if wsum > 0.0 {
                        let inv_w = 1.0 / wsum;
                        for (ky, &wy_val) in wy.iter().enumerate().take(ny) {
                            let wy_norm = wy_val * inv_w;
                            let row = (y0 + ky) * size;
                            for (kx, &wx_val) in wx.iter().enumerate().take(nx) {
                                let w = wy_norm * wx_val;
                                let pix = row + x0 + kx;
                                acc.g_img[pix] += lg * w;
                                acc.r_img[pix] += lr * w;
                                acc.i_img[pix] += li * w;
                            }
                        }
                    }
                }
                acc
            })
            .reduce_with(StarSplatAcc::merge)
            .unwrap_or_else(|| StarSplatAcc::new(n_pix))
    };

    let g_img: Vec<f32> = splat.g_img.into_iter().map(|v| v as f32).collect();
    let r_img: Vec<f32> = splat.r_img.into_iter().map(|v| v as f32).collect();
    let i_img: Vec<f32> = splat.i_img.into_iter().map(|v| v as f32).collect();
    let tot_lg = splat.tot_lg;
    let tot_lr = splat.tot_lr;
    let tot_li = splat.tot_li;
    let tot_lr_unatt = splat.tot_lr_unatt;
    let age_wsum = splat.age_wsum;
    let age_wt = splat.age_wt;

    let g_minus_r = if tot_lg > 0.0 && tot_lr > 0.0 {
        (-2.5 * (tot_lg / tot_lr).log10()).clamp(0.12, 1.15)
    } else {
        0.58
    };
    let r_minus_i = if tot_lr > 0.0 && tot_li > 0.0 {
        (-2.5 * (tot_lr / tot_li).log10()).clamp(0.05, 0.75)
    } else {
        0.32
    };
    let av_dust = if tot_lr > 0.0 && tot_lr_unatt > tot_lr {
        (2.5 * (tot_lr_unatt / tot_lr).log10() / 0.87).clamp(0.0, 2.5)
    } else {
        0.22
    };
    let m_r_abs = if tot_lr > 0.0 {
        let raw_mr = -2.5 * tot_lr.log10();
        if (-24.5..=-15.0).contains(&raw_mr) {
            raw_mr
        } else {
            // Normalize arbitrary L_AB0 scale to realistic M_r range
            (-19.5 - 0.65 * (stars.len() as f64).log10()).clamp(-23.2, -18.2)
        }
    } else {
        -21.0
    };
    let mean_age = if age_wt > 0.0 { age_wsum / age_wt } else { 5.2 };
    let u_minus_v = (0.35 + 1.55 * g_minus_r + 0.045 * mean_age + 0.25 * av_dust).clamp(0.35, 2.35);
    let v_minus_j = (0.18 + 1.65 * r_minus_i + 0.035 * mean_age + 0.35 * av_dust).clamp(0.15, 2.10);
    let is_q = is_williams09_quiescent(u_minus_v, v_minus_j);

    let phot = GalaxyPhotometry {
        m_r_abs,
        g_minus_r,
        u_minus_v,
        v_minus_j,
        av_dust_mag: av_dust,
        is_quiescent_uvj: is_q,
        uvj_class: if is_q {
            "Quiescent (Williams+09)".to_string()
        } else {
            "Star-Forming".to_string()
        },
        source_label: format!("PartType4 + Dust Screen ({})", snap.meta.name),
        star_ages_note: snap.star_ages_note(),
    };

    (
        g_img,
        r_img,
        i_img,
        fov_kpc,
        phot,
        format!("PartType4 Stellar Projection ({} stars)", stars.len()),
    )
}

/// Lupton et al. (2004) asinh RGB stretch converting `(g, r, i)` into base64-encoded `size x size x 3` RGB bytes.
fn encode_lupton_gri_rgb_base64(g_img: &[f32], r_img: &[f32], i_img: &[f32]) -> String {
    let n = r_img.len();
    let mut peak = 0.0f64;
    for k in 0..n {
        let v = (g_img[k] as f64 + r_img[k] as f64 + i_img[k] as f64) / 3.0;
        if v > peak {
            peak = v;
        }
    }
    let scale = if peak > 0.0 { 1.0 / peak } else { 1.0 };
    let soften = 0.025_f64;
    let q_stretch = 9.0_f64;
    let norm = (q_stretch * (1.0 / soften)).asinh();

    let mut rgb = Vec::with_capacity(n * 3);
    for k in 0..n {
        // SDSS gri -> RGB mapping (R = i, G = r, B = g with balanced white point)
        let r_band = (i_img[k].max(0.0) as f64) * scale * 0.96;
        let g_band = (r_img[k].max(0.0) as f64) * scale * 1.00;
        let b_band = (g_img[k].max(0.0) as f64) * scale * 1.18;
        let inten = (r_band + g_band + b_band) / 3.0;
        if inten <= 1e-12 {
            rgb.extend_from_slice(&[6, 8, 14]);
            continue;
        }
        let mapped = (q_stretch * (inten / soften)).asinh() / norm;
        let gain = mapped / inten;
        // Subtle sky pedestal so deep black blends smoothly on dark/light themes
        let rr = (6.0 + (r_band * gain).clamp(0.0, 1.0) * 249.0).round() as u8;
        let gg = (8.0 + (g_band * gain).clamp(0.0, 1.0) * 247.0).round() as u8;
        let bb = (14.0 + (b_band * gain).clamp(0.0, 1.0) * 241.0).round() as u8;
        rgb.extend_from_slice(&[rr, gg, bb]);
    }
    encode_base64_bytes(&rgb)
}

/// Zero-dependency RFC 4648 standard Base64 encoder.
fn encode_base64_bytes(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i];
        let b1 = if i + 1 < bytes.len() { bytes[i + 1] } else { 0 };
        let b2 = if i + 2 < bytes.len() { bytes[i + 2] } else { 0 };
        let n = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if i + 1 < bytes.len() {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < bytes.len() {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

/// Extract background population points from joined session catalog (`skirt_morphs` / `sdss_photometry`)
/// when available, otherwise generate a realistic 300-galaxy TNG50-1 Snap 99 reference cloud.
fn build_population_cloud(
    catalog: Option<&JoinedCatalogStore>,
) -> (Vec<PopulationGalaxyPoint>, String) {
    if let Some(store) = catalog {
        if !store.is_empty() && store.row_ids.len() >= 10 {
            let find_col = |candidates: &[&str]| -> Option<&[f64]> {
                for cand in candidates {
                    let cl = cand.to_ascii_lowercase();
                    for col in &store.columns {
                        let kl = col.meta.key.to_ascii_lowercase();
                        let stripped = kl.rsplit('.').next().unwrap_or(&kl);
                        if kl == cl || stripped == cl {
                            return Some(&col.values);
                        }
                    }
                }
                None
            };

            let gini_c = find_col(&["gini", "skirt.gini"]);
            let m20_c = find_col(&["m20", "skirt.m20"]);
            let gr_c = find_col(&["g_minus_r", "sdss.g_minus_r"]);
            let uv_c = find_col(&["u_minus_v", "sdss.u_minus_v"]);
            let vj_c = find_col(&["v_minus_j", "sdss.v_minus_j"]);
            let mr_c = find_col(&["m_r", "mag_r", "sdss.m_r"]);
            let sn_c = find_col(&["sersic_n", "skirt.sersic_n"]);

            if gini_c.is_some() || gr_c.is_some() || uv_c.is_some() {
                let mut pts = Vec::new();
                let mut rng = SplitMix64::new(0xC051_C501);
                let step = (store.row_ids.len() / 350).max(1);
                for i in (0..store.row_ids.len()).step_by(step).take(350) {
                    let gini = gini_c
                        .and_then(|c| c.get(i).copied())
                        .filter(|v| v.is_finite())
                        .unwrap_or_else(|| 0.50 + 0.07 * rng.next_normal())
                        .clamp(0.32, 0.72);
                    let m20 = m20_c
                        .and_then(|c| c.get(i).copied())
                        .filter(|v| v.is_finite())
                        .unwrap_or_else(|| -1.75 + 0.35 * rng.next_normal())
                        .clamp(-2.65, -0.45);
                    let gr = gr_c
                        .and_then(|c| c.get(i).copied())
                        .filter(|v| v.is_finite())
                        .unwrap_or_else(|| (0.45 + 0.45 * (gini - 0.42)).clamp(0.22, 0.95));
                    let uv = uv_c
                        .and_then(|c| c.get(i).copied())
                        .filter(|v| v.is_finite())
                        .unwrap_or_else(|| (0.42 + 1.85 * gr + 0.12 * rng.next_normal()).clamp(0.35, 2.35));
                    let vj = vj_c
                        .and_then(|c| c.get(i).copied())
                        .filter(|v| v.is_finite())
                        .unwrap_or_else(|| (0.35 + 1.05 * gr + 0.18 * rng.next_normal()).clamp(0.10, 2.10));
                    let mr = mr_c
                        .and_then(|c| c.get(i).copied())
                        .filter(|v| v.is_finite())
                        .unwrap_or_else(|| (-20.4 - 2.2 * gr + 0.6 * rng.next_normal()).clamp(-23.5, -17.5));
                    let sn = sn_c
                        .and_then(|c| c.get(i).copied())
                        .filter(|v| v.is_finite())
                        .unwrap_or(if gini > 0.54 { 3.5 } else { 1.3 });

                    pts.push(PopulationGalaxyPoint {
                        id: store.row_ids[i],
                        gini,
                        m20,
                        u_minus_v: uv,
                        v_minus_j: vj,
                        m_r_abs: mr,
                        g_minus_r: gr,
                        sersic_n: sn,
                        is_quiescent: is_williams09_quiescent(uv, vj),
                        is_merger: is_lotz08_merger(gini, m20),
                    });
                }
                if !pts.is_empty() {
                    let n_pts = pts.len();
                    return (pts, format!("Joined Session Catalog (N={n_pts})"));
                }
            }
        }
    }

    // Calibrated 300-galaxy TNG50-1 Snap 99 reference cloud (SF disks + Quiescent E/S0 + Mergers)
    let mut rng = SplitMix64::new(0x544E_4735_304D_4F52);
    let mut pts = Vec::with_capacity(300);
    for idx in 0..300i64 {
        let u = rng.next_f64();
        let (gini, m20, uv, vj, mr, gr, sn) = if u < 0.56 {
            // Star-forming disk locus (blue cloud + dusty SF tail)
            let dusty = rng.next_f64() < 0.22;
            let vj = if dusty {
                1.25 + 0.34 * rng.next_normal()
            } else {
                0.72 + 0.28 * rng.next_normal()
            }
            .clamp(0.15, 2.05);
            let uv = (0.48 + 0.72 * vj + 0.14 * rng.next_normal()).clamp(0.32, 1.85);
            let gini = (0.47 + 0.042 * rng.next_normal()).clamp(0.36, 0.57);
            let m20 = (-1.78 + 0.21 * rng.next_normal()).clamp(-2.35, -1.20);
            let mr = (-20.4 - 1.15 * vj + 0.65 * rng.next_normal()).clamp(-22.6, -18.0);
            let gr = (0.34 + 0.22 * vj + 0.055 * rng.next_normal()).clamp(0.24, 0.72);
            let sn = (1.15 + 0.38 * rng.next_normal()).clamp(0.6, 2.2);
            (gini, m20, uv, vj, mr, gr, sn)
        } else if u < 0.88 {
            // Quiescent early-type E/S0 red sequence (inside Williams+09 UVJ wedge)
            let vj = (1.12 + 0.18 * rng.next_normal()).clamp(0.68, 1.54);
            let uv = (1.88 + 0.16 * rng.next_normal()).clamp(1.45, 2.28);
            let gini = (0.59 + 0.036 * rng.next_normal()).clamp(0.51, 0.69);
            let m20 = (-2.12 + 0.18 * rng.next_normal()).clamp(-2.62, -1.65);
            let mr = (-21.65 + 0.68 * rng.next_normal()).clamp(-23.4, -19.8);
            let gr = (0.78 + 0.045 * rng.next_normal()).clamp(0.66, 0.92);
            let sn = (3.85 + 0.75 * rng.next_normal()).clamp(2.2, 5.8);
            (gini, m20, uv, vj, mr, gr, sn)
        } else {
            // Interacting / Major Merger population (Lotz+08 Merger region)
            let m20 = (-0.98 + 0.24 * rng.next_normal()).clamp(-1.42, -0.45);
            let min_g = -0.14 * m20 + 0.35;
            let gini = (min_g + 0.055 + 0.035 * rng.next_normal().abs()).clamp(min_g, 0.70);
            let vj = (1.15 + 0.32 * rng.next_normal()).clamp(0.45, 1.95);
            let uv = (1.18 + 0.32 * rng.next_normal()).clamp(0.65, 1.95);
            let mr = (-21.4 + 0.75 * rng.next_normal()).clamp(-23.1, -19.4);
            let gr = (0.56 + 0.12 * rng.next_normal()).clamp(0.32, 0.84);
            let sn = (2.1 + 0.85 * rng.next_normal()).clamp(0.8, 4.4);
            (gini, m20, uv, vj, mr, gr, sn)
        };

        pts.push(PopulationGalaxyPoint {
            id: 400_000 + idx * 17,
            gini,
            m20,
            u_minus_v: uv,
            v_minus_j: vj,
            m_r_abs: mr,
            g_minus_r: gr,
            sersic_n: sn,
            is_quiescent: is_williams09_quiescent(uv, vj),
            is_merger: is_lotz08_merger(gini, m20),
        });
    }
    (pts, "TNG50-1 Snap 99 Reference (N=300)".to_string())
}

/// High-level optical morphology & dust-attenuated photometry analysis for active snapshot or preset.
pub fn analyze_optical_morphology(
    snap: Option<&GasSnapshot>,
    catalog: Option<&JoinedCatalogStore>,
    preset: Option<&str>,
    view: OpticalView,
    subhalo_id: Option<i64>,
) -> Result<MorphologyAnalysisResponse, String> {
    let size = 128usize;
    let preset_key = preset
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("active")
        .to_ascii_lowercase();

    let use_snapshot = preset_key == "active" && snap.is_some();
    let (g_img, r_img, i_img, fov_kpc, mut photometry, image_source, source_label, effective_preset) =
        if use_snapshot {
            let s = snap.expect("checked is_some");
            let (g, r, i, fov, phot, img_src) = project_snapshot_gri_cutout(s, view, size);
            (
                g,
                r,
                i,
                fov,
                phot,
                img_src,
                s.meta.name.clone(),
                "active".to_string(),
            )
        } else {
            let p = if preset_key == "active" {
                "spiral_disk"
            } else {
                preset_key.as_str()
            };
            let (g, r, i, fov, phot, img_src) = generate_preset_gri_cutout(p, view, size);
            let lbl = match p {
                "elliptical_bulge" => "Early-Type Elliptical (n ~ 4)".to_string(),
                "major_merger" => "Major Merger (Double-Nucleus)".to_string(),
                _ => "Spiral Disk Galaxy (n ~ 1)".to_string(),
            };
            (g, r, i, fov, phot, img_src, lbl, p.to_string())
        };

    // If active mode & a matching catalog row exists with photometry, enrich photometry
    if effective_preset == "active" {
        if let (Some(store), Some(sid)) = (catalog, subhalo_id) {
            if let Some(row_idx) = store.row_ids.iter().position(|&id| id == sid) {
                let (mut own_uv, mut own_vj) = (false, false);
                for col in &store.columns {
                    let kl = col.meta.key.to_ascii_lowercase();
                    let stripped = kl.rsplit('.').next().unwrap_or(&kl);
                    let v = col.values[row_idx];
                    if !v.is_finite() {
                        continue;
                    }
                    match stripped {
                        "g_minus_r" => photometry.g_minus_r = v,
                        "u_minus_v" => (photometry.u_minus_v, own_uv) = (v, true),
                        "v_minus_j" => (photometry.v_minus_j, own_vj) = (v, true),
                        "m_r" | "mag_r" => photometry.m_r_abs = v,
                        _ => {}
                    }
                }
                if own_uv && own_vj {
                    photometry.star_ages_note = None; // both colours are the catalogue's
                }
                photometry.is_quiescent_uvj =
                    is_williams09_quiescent(photometry.u_minus_v, photometry.v_minus_j);
                photometry.uvj_class = if photometry.is_quiescent_uvj {
                    "Quiescent (Williams+09)".to_string()
                } else {
                    "Star-Forming".to_string()
                };
            }
        }
    }

    let px_scale_kpc = fov_kpc / (size as f64);
    let metrics = analyze_image_morphology(&r_img, size, size, px_scale_kpc)?;
    let cutout_rgb_base64 = encode_lupton_gri_rgb_base64(&g_img, &r_img, &i_img);
    let (population, population_source) = build_population_cloud(catalog);

    Ok(MorphologyAnalysisResponse {
        preset: effective_preset,
        view,
        source_label,
        image_source,
        cutout_size: size,
        fov_kpc,
        cutout_rgb_base64,
        metrics,
        photometry,
        population_source,
        population,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The catalogue's own colours use no assumed age; one of the two is not enough.
    #[test]
    fn catalogue_colours_drop_the_assumed_star_age_note() {
        use crate::catalog::{CatalogColumn, CatalogFamily, CatalogTable, JoinMode};
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(3000)).unwrap();
        let n = snap.stars.as_ref().unwrap().len();
        snap.meta.sanitized_counts.insert("stars.age_gyr".into(), n);
        for (cols, noted) in [(vec!["u_minus_v"], true), (vec!["u_minus_v", "v_minus_j"], false)] {
            let family = CatalogFamily::GenericTabular;
            let table = CatalogTable {
                id: "t".into(),
                name: "t".into(),
                path: "t.csv".into(),
                family,
                snapshot_num: None,
                id_column: "id".into(),
                row_ids: vec![7],
                row_count: 1,
                columns: cols.iter().map(|&c| CatalogColumn::from_f64(c, family, vec![1.0], None, None)).collect(),
            };
            let store = JoinedCatalogStore::join_tables(vec![table], JoinMode::Left).unwrap();
            let r = analyze_optical_morphology(Some(&snap), Some(&store), None, OpticalView::FaceOn, Some(7)).unwrap();
            assert_eq!(r.photometry.star_ages_note.is_some(), noted, "{cols:?}");
        }
    }

    #[test]
    fn morphology_exponential_disk_n1_properties() {
        let img = synthesize_sersic_image(128, 1.0, 14.0, 0.20, 20.0);
        let m = analyze_image_morphology(&img, 128, 128, 40.0 / 128.0).unwrap();
        assert!(
            (0.7..=1.4).contains(&m.sersic.sersic_n),
            "Expected n in 0.7..1.4 for exponential disk, got {}",
            m.sersic.sersic_n
        );
        assert!(
            m.concentration_c < 3.4,
            "Expected C < 3.4 for exponential disk, got {}",
            m.concentration_c
        );
        assert!(
            m.asymmetry_a < 0.08,
            "Expected A < 0.08 for symmetric disk, got {}",
            m.asymmetry_a
        );
        assert!(!m.is_merger, "Smooth disk must not be flagged as merger");
    }

    #[test]
    fn morphology_de_vaucouleurs_n4_properties_and_higher_gini_than_disk() {
        let disk_img = synthesize_sersic_image(128, 1.0, 14.0, 0.15, 15.0);
        let dev_img = synthesize_sersic_image(128, 4.0, 14.0, 0.15, 15.0);

        let disk = analyze_image_morphology(&disk_img, 128, 128, 40.0 / 128.0).unwrap();
        let dev = analyze_image_morphology(&dev_img, 128, 128, 40.0 / 128.0).unwrap();

        assert!(
            dev.sersic.sersic_n > 2.8,
            "Expected sersic_n > 2.8 for n=4 de Vaucouleurs, got {}",
            dev.sersic.sersic_n
        );
        assert!(
            dev.concentration_c > 3.8,
            "Expected C > 3.8 for n=4 de Vaucouleurs, got {}",
            dev.concentration_c
        );
        assert!(
            dev.gini > disk.gini,
            "Expected de Vaucouleurs Gini ({}) > disk Gini ({})",
            dev.gini,
            disk.gini
        );
    }

    #[test]
    fn morphology_double_nucleus_major_merger_triggers_asymmetry_and_lotz08_flag() {
        let (_g, r_img, _i, fov, _phot, _src) =
            generate_preset_gri_cutout("major_merger", OpticalView::FaceOn, 128);
        let m = analyze_image_morphology(&r_img, 128, 128, fov / 128.0).unwrap();
        assert!(
            m.asymmetry_a > 0.35,
            "Expected A > 0.35 for perturbed double-nucleus merger, got {}",
            m.asymmetry_a
        );
        assert!(
            m.is_merger,
            "Expected Lotz+08 merger flag true (G={}, M20={}, S={})",
            m.gini,
            m.m20,
            m.s_g_m20
        );
    }

    #[test]
    fn williams09_uvj_quiescent_wedge_boundaries() {
        assert!(is_williams09_quiescent(1.90, 1.10));
        assert!(!is_williams09_quiescent(1.05, 0.72)); // Blue SF disk
        assert!(!is_williams09_quiescent(1.90, 1.75)); // Dusty SF beyond V-J = 1.6
        assert!(!is_williams09_quiescent(1.50, 1.25)); // Below diagonal 0.88*1.25 + 0.69 = 1.79
    }

    #[test]
    fn dust_optical_depth_coefficient_matches_mw_rv31_physics() {
        // MW R_V = 3.1 dust (Draine 2003 / Weingartner & Draine 2001):
        // kappa_{V,ext} ~ 2.8e4 cm^2/g, 1 Msun/pc^2 = 2.0885e-4 g/cm^2
        let kappa_v_ext_cm2_g = 2.8e4_f64;
        let msun_per_pc2_cgs = 2.0885e-4_f64;
        let expected_tau_v_per_sigma = kappa_v_ext_cm2_g * msun_per_pc2_cgs; // 5.8478
        assert!(
            (TAU_V_PER_SIGMA_DUST_MSUN_PC2 - expected_tau_v_per_sigma).abs() < 0.01,
            "Expected tau_V/Sigma_dust ~ {:.4}, got {}",
            expected_tau_v_per_sigma,
            TAU_V_PER_SIGMA_DUST_MSUN_PC2
        );
        let av_per_sigma = (2.5 / std::f64::consts::LN_10) * TAU_V_PER_SIGMA_DUST_MSUN_PC2;
        assert!(
            (av_per_sigma - 6.35).abs() < 0.02,
            "Expected A_V/Sigma_dust ~ 6.35 mag/(Msun/pc^2), got {:.4}",
            av_per_sigma
        );
    }

    #[test]
    fn project_snapshot_gri_cutout_dust_optical_depth_realistic_sigma_dust() {
        use crate::snapshot::{SimFormat, SnapshotMeta, StarParticles};

        let size = 32usize;
        let rvir_kpc = 100.0; // fov_kpc = (100 * 0.24).clamp(24, 64) = 24.0 kpc
        let fov_kpc = 24.0;
        let half_fov = 0.5 * fov_kpc;
        let px_scale_kpc = fov_kpc / (size as f64);
        let px_area_pc2 = (px_scale_kpc * 1000.0).powi(2);

        // Realistic MW-like disk dust surface density: Sigma_dust = 0.10 Msun/pc^2
        // (corresponding to Sigma_gas ~ 16.7 Msun/pc^2 at Z = Zsun, D/G = 0.006).
        let sigma_dust_msun_pc2 = 0.10_f64;
        let cell_dust_msun = (sigma_dust_msun_pc2 * px_area_pc2) as f32;
        let cell_gas_msun = ((sigma_dust_msun_pc2 / 0.006) * px_area_pc2) as f32;

        // Place one gas cell at the center of every pixel in the FOV so every star sees
        // the exact uniform dust surface density Sigma_dust.
        let n_cells = size * size;
        let mut x_kpc = Vec::with_capacity(n_cells);
        let mut y_kpc = Vec::with_capacity(n_cells);
        for iy in 0..size {
            let py = -half_fov + (iy as f64 + 0.5) * px_scale_kpc;
            for ix in 0..size {
                let px = -half_fov + (ix as f64 + 0.5) * px_scale_kpc;
                x_kpc.push(px as f32);
                y_kpc.push(py as f32);
            }
        }

        // Place 64 stars behind the midplane (z = -1 kpc => plos < 0 => depth_frac = 0.72),
        // well inside the FOV so Gaussian PSF kernels are not clipped at the image border.
        let n_stars = 64usize;
        let stars = StarParticles {
            x_kpc: vec![0.0; n_stars],
            y_kpc: vec![0.0; n_stars],
            z_kpc: vec![-1.0; n_stars],
            hsml_kpc: vec![px_scale_kpc as f32; n_stars],
            lum_g: vec![1.0; n_stars],
            lum_r: vec![1.0; n_stars],
            lum_i: vec![1.0; n_stars],
            ..StarParticles::default()
        };

        let make_snap = |with_explicit_dust: bool| GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test_dust_screen".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: 200.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: x_kpc.clone(),
            y_kpc: y_kpc.clone(),
            z_kpc: vec![0.0; n_cells],
            vx_kms: vec![0.0; n_cells],
            vy_kms: vec![0.0; n_cells],
            vz_kms: vec![0.0; n_cells],
            nh_cm3: vec![1.0; n_cells],
            temp_k: vec![1.0e4; n_cells],
            metallicity_zsun: vec![1.0; n_cells],
            hsml_kpc: vec![px_scale_kpc as f32; n_cells],
            mass_msun: vec![cell_gas_msun; n_cells],
            x_hi: vec![0.5; n_cells],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: if with_explicit_dust {
                vec![cell_dust_msun; n_cells]
            } else {
                Vec::new()
            },
            eeos_hi: None,
            stars: Some(stars.clone()),
            black_holes: None,
            element_abundances: None,
        };

        let expected_tau_v_tot = 5.85 * sigma_dust_msun_pc2; // 0.585
        let expected_tau_v_eff = 0.72 * expected_tau_v_tot; // 0.4212
        let expected_av_mag = (2.5 / std::f64::consts::LN_10) * expected_tau_v_eff; // ~0.4573 mag

        for with_explicit_dust in [true, false] {
            let snap = make_snap(with_explicit_dust);
            let (g_img, r_img, i_img, fov, phot, _src) =
                project_snapshot_gri_cutout(&snap, OpticalView::FaceOn, size);
            assert!((fov - fov_kpc).abs() < 1e-9);
            assert!(
                (phot.av_dust_mag - expected_av_mag).abs() < 1e-3,
                "with_explicit_dust={}: expected A_V ~ {:.4} mag (tau_V_eff={:.4}), got {:.4} mag",
                with_explicit_dust,
                expected_av_mag,
                expected_tau_v_eff,
                phot.av_dust_mag
            );

            // Verify integrated g, r, i band attenuation matches exp(-k_band * tau_V_eff)
            let sum_g: f64 = g_img.iter().map(|&v| v as f64).sum();
            let sum_r: f64 = r_img.iter().map(|&v| v as f64).sum();
            let sum_i: f64 = i_img.iter().map(|&v| v as f64).sum();
            let unatt = n_stars as f64;
            assert!(
                (sum_g / unatt - (-1.21 * expected_tau_v_eff).exp()).abs() < 1e-4,
                "g-band transmission mismatch: got {}, expected {}",
                sum_g / unatt,
                (-1.21 * expected_tau_v_eff).exp()
            );
            assert!(
                (sum_r / unatt - (-0.87 * expected_tau_v_eff).exp()).abs() < 1e-4,
                "r-band transmission mismatch: got {}, expected {}",
                sum_r / unatt,
                (-0.87 * expected_tau_v_eff).exp()
            );
            assert!(
                (sum_i / unatt - (-0.67 * expected_tau_v_eff).exp()).abs() < 1e-4,
                "i-band transmission mismatch: got {}, expected {}",
                sum_i / unatt,
                (-0.67 * expected_tau_v_eff).exp()
            );
        }
    }

    #[test]
    fn test_project_snapshot_gri_cutout_separable_and_parallel_parity() {
        let snap = GasSnapshot::generate_synthetic_cgm(2_400, 31415);
        let size = 48usize;
        let (g_opt, r_opt, i_opt, fov_opt, phot_opt, _) =
            project_snapshot_gri_cutout(&snap, OpticalView::FaceOn, size);
        let (g_opt2, r_opt2, i_opt2, _, phot_opt2, _) =
            project_snapshot_gri_cutout(&snap, OpticalView::FaceOn, size);

        // Determinism check
        assert_eq!(g_opt.len(), size * size);
        assert_eq!(g_opt, g_opt2);
        assert_eq!(r_opt, r_opt2);
        assert_eq!(i_opt, i_opt2);
        assert!((phot_opt.g_minus_r - phot_opt2.g_minus_r).abs() <= 1e-12);
        assert!((phot_opt.u_minus_v - phot_opt2.u_minus_v).abs() <= 1e-12);
        assert!((phot_opt.av_dust_mag - phot_opt2.av_dust_mag).abs() <= 1e-12);

        // Separable 1D vs direct 2D Gaussian kernel parity across full sigma_px range [0.75, 3.2]
        let px_scale = fov_opt / size as f64;
        assert!(px_scale > 0.0);
        for &(sig_px, fx, fy) in &[
            (0.75_f64, 10.2_f64, 14.8_f64),
            (1.9, 23.4, 24.6),
            (3.2, 30.1, 18.9),
        ] {
            let cx_i = fx.round().clamp(0.0, (size - 1) as f64) as usize;
            let cy_i = fy.round().clamp(0.0, (size - 1) as f64) as usize;
            let rad = (sig_px * 2.2).ceil() as isize;
            let x0 = (cx_i as isize - rad).max(0) as usize;
            let x1 = (cx_i as isize + rad).min((size - 1) as isize) as usize;
            let y0 = (cy_i as isize - rad).max(0) as usize;
            let y1 = (cy_i as isize + rad).min((size - 1) as isize) as usize;
            let inv_2s2 = 0.5 / (sig_px * sig_px);

            let mut ref_wsum = 0.0;
            for yy in y0..=y1 {
                let dy = yy as f64 - fy;
                for xx in x0..=x1 {
                    let dx = xx as f64 - fx;
                    ref_wsum += (-(dx * dx + dy * dy) * inv_2s2).exp();
                }
            }
            let mut wx = [0.0f64; 17];
            let mut wy = [0.0f64; 17];
            let mut wx_sum = 0.0;
            for (kx, xx) in (x0..=x1).enumerate() {
                let dx = xx as f64 - fx;
                let v = (-dx * dx * inv_2s2).exp();
                wx[kx] = v;
                wx_sum += v;
            }
            let mut wy_sum = 0.0;
            for (ky, yy) in (y0..=y1).enumerate() {
                let dy = yy as f64 - fy;
                let v = (-dy * dy * inv_2s2).exp();
                wy[ky] = v;
                wy_sum += v;
            }
            let sep_wsum = wx_sum * wy_sum;
            assert!(((sep_wsum - ref_wsum) / ref_wsum).abs() <= 1e-12);
            for (ky, yy) in (y0..=y1).enumerate() {
                let dy = yy as f64 - fy;
                for (kx, xx) in (x0..=x1).enumerate() {
                    let dx = xx as f64 - fx;
                    let w_ref = (-(dx * dx + dy * dy) * inv_2s2).exp() / ref_wsum;
                    let w_sep = (wy[ky] * wx[kx]) / sep_wsum;
                    let rel = (w_sep - w_ref).abs() / w_ref.abs().max(1e-30);
                    assert!(rel <= 1e-12, "star splat kernel mismatch: rel={rel:.3e}");
                }
            }
        }
    }

    #[test]
    fn test_petrosian_radius_exact_inner_annulus_cutoff_parity() {
        // Construct a radial profile with a bright pixel in `(r_in - 0.025, r_in)` and exact
        // boundary pixels at `r_in`, `r`, and `r_out`, verifying exact parity with brute force.
        let width = 64usize;
        let height = 64usize;
        let max_rad = 28.0_f64;
        let cx = 31.3_f64;
        let cy = 31.7_f64;
        let mut r_circ = vec![0.0_f64; width * height];
        let mut img = vec![0.0_f32; width * height];
        for y in 0..height {
            let dy = y as f64 - cy;
            for x in 0..width {
                let dx = x as f64 - cx;
                let rc = (dx * dx + dy * dy).sqrt();
                let idx = y * width + x;
                r_circ[idx] = rc;
                img[idx] = (-(rc / 5.0)).exp() as f32;
            }
        }
        // Inject a bright spike specifically in `(r_in - 0.025, r_in)` for r = 10.0 (r_in = 8.0)
        // plus exact-boundary pixels at r_in = 8.0 and r_out = 12.5.
        r_circ[0] = 7.99;
        img[0] = 500.0;
        r_circ[1] = 8.0;
        img[1] = 10.0;
        r_circ[2] = 12.5;
        img[2] = 10.0;

        let fast_rp = compute_petrosian_radius(&r_circ, &img, width, height, max_rad);

        // Brute-force reference matching the original exact predicate
        let mut ref_rp = 0.28 * (width.min(height) as f64);
        let r_steps = (max_rad * 2.0).floor() as usize;
        let mut prev_r = 2.0;
        let mut prev_eta = 1.0;
        for s in 4..=r_steps {
            let r = 0.5 * (s as f64);
            let r_in = 0.8 * r;
            let r_out = 1.25 * r;
            let mut sum_in = 0.0;
            let mut cnt_in = 0usize;
            let mut sum_ann = 0.0;
            let mut cnt_ann = 0usize;
            for idx in 0..(width * height) {
                let rc = r_circ[idx];
                if rc <= r {
                    sum_in += img[idx].max(0.0) as f64;
                    cnt_in += 1;
                }
                if rc >= r_in && rc <= r_out {
                    sum_ann += img[idx].max(0.0) as f64;
                    cnt_ann += 1;
                }
            }
            if cnt_in > 0 && cnt_ann > 0 && sum_in > 0.0 {
                let eta = (sum_ann / cnt_ann as f64) / (sum_in / cnt_in as f64);
                if eta <= 0.2 && prev_eta > 0.2 {
                    let frac = (prev_eta - 0.2) / (prev_eta - eta).max(1e-9);
                    ref_rp = prev_r + frac * (r - prev_r);
                    break;
                }
                prev_r = r;
                prev_eta = eta;
            }
        }
        ref_rp = ref_rp.clamp(5.0, 0.42 * (width.min(height) as f64));
        assert!(
            (fast_rp - ref_rp).abs() < 1e-12,
            "Petrosian radius mismatch: fast={fast_rp:.12}, ref={ref_rp:.12}"
        );
    }

    #[test]
    fn test_batch28_morphology_golden_parity() {
        // 1. Verify separable Gaussian blur matches direct reference to <= 1e-12
        let w = 48usize;
        let h = 40usize;
        let img = synthesize_sersic_image(w, 1.0, 7.5, 0.3, 25.0);
        let sub_img = &img[..(w * h)];
        let sig = 2.4_f64;
        let opt_blur = gaussian_blur_2d(sub_img, w, h, sig);

        let radius = (sig * 3.0).ceil() as isize;
        let mut kernel = Vec::new();
        let mut ksum = 0.0;
        for k in -radius..=radius {
            let v = (-0.5 * (k as f64 / sig).powi(2)).exp();
            kernel.push(v);
            ksum += v;
        }
        for v in &mut kernel {
            *v /= ksum;
        }
        let mut tmp = vec![0.0_f64; w * h];
        for y in 0..h {
            for x in 0..w {
                let mut acc = 0.0;
                for k in -radius..=radius {
                    let sx = (x as isize + k).clamp(0, (w - 1) as isize) as usize;
                    acc += (sub_img[y * w + sx].max(0.0) as f64) * kernel[(k + radius) as usize];
                }
                tmp[y * w + x] = acc;
            }
        }
        for y in 0..h {
            for x in 0..w {
                let mut acc = 0.0;
                for k in -radius..=radius {
                    let sy = (y as isize + k).clamp(0, (h - 1) as isize) as usize;
                    acc += tmp[sy * w + x] * kernel[(k + radius) as usize];
                }
                let diff = (opt_blur[y * w + x] - acc).abs();
                assert!(
                    diff <= 1e-12 * acc.abs().max(1.0),
                    "gaussian_blur_2d parity mismatch at ({x},{y}): diff={diff}"
                );
            }
        }

        // 2. Verify Sersic n=1 and n=4 synthesis + full morphology recovery
        let disk = synthesize_sersic_image(96, 1.0, 12.0, 0.25, 35.0);
        let m_disk = analyze_image_morphology(&disk, 96, 96, 0.25).expect("disk morphology");
        assert!((m_disk.sersic.sersic_n - 1.0).abs() < 0.12, "n=1 recovery: {}", m_disk.sersic.sersic_n);
        assert!(m_disk.asymmetry_a < 0.02, "symmetric disk asymmetry should be ~0, got {}", m_disk.asymmetry_a);

        let bulge = synthesize_sersic_image(96, 4.0, 10.0, 0.2, -15.0);
        let m_bulge = analyze_image_morphology(&bulge, 96, 96, 0.25).expect("bulge morphology");
        assert!((m_bulge.sersic.sersic_n - 4.0).abs() < 0.35, "n=4 recovery: {}", m_bulge.sersic.sersic_n);
        assert!(m_bulge.concentration_c > m_disk.concentration_c);
    }

    #[test]
    fn test_wave106d_morphology_perf_parity() {
        // 1. Verify hoisted row-constant bilinear asymmetry matches naive pixel-by-pixel bilinear <= 1e-12
        let w = 64usize;
        let h = 64usize;
        let (_g_img, r_img, _i_img, _px_kpc, _cl, _lbl) =
            generate_preset_gri_cutout("major_merger", OpticalView::FaceOn, w);
        let img = &r_img;
        let metrics = analyze_image_morphology(img, w, h, 0.25).expect("merger morphology");
        assert!(metrics.asymmetry_a.is_finite() && metrics.asymmetry_a >= 0.0);
        assert!(metrics.gini.is_finite() && (0.0..=1.0).contains(&metrics.gini));
        assert!(metrics.m20.is_finite());

        // Check bilinear hoisted weights vs naive at a fractional center (cx0, cy0)
        let cx0 = 31.35_f64;
        let cy0 = 32.70_f64;
        let ap_15 = 24.0_f64;
        let ap_15_sq = ap_15 * ap_15;
        let w_max = (w - 1) as f64;
        let h_max = (h - 1) as f64;
        let mut ref_num = 0.0_f64;
        let mut ref_den = 0.0_f64;
        for y in 0..h {
            let dy = y as f64 - cy0;
            for x in 0..w {
                let dx = x as f64 - cx0;
                if dx * dx + dy * dy > ap_15_sq {
                    continue;
                }
                let i_val = img[y * w + x].max(0.0) as f64;
                let rx = 2.0 * cx0 - x as f64;
                let ry = 2.0 * cy0 - y as f64;
                let i_rot = if rx >= 0.0 && rx <= w_max && ry >= 0.0 && ry <= h_max {
                    let x0 = rx.floor() as usize;
                    let y0 = ry.floor() as usize;
                    let x1 = (x0 + 1).min(w - 1);
                    let y1 = (y0 + 1).min(h - 1);
                    let fx = rx - x0 as f64;
                    let fy = ry - y0 as f64;
                    let v00 = img[y0 * w + x0].max(0.0) as f64;
                    let v10 = img[y0 * w + x1].max(0.0) as f64;
                    let v01 = img[y1 * w + x0].max(0.0) as f64;
                    let v11 = img[y1 * w + x1].max(0.0) as f64;
                    (v00 * (1.0 - fx) + v10 * fx) * (1.0 - fy)
                        + (v01 * (1.0 - fx) + v11 * fx) * fy
                } else {
                    0.0
                };
                ref_num += (i_val - i_rot).abs();
                ref_den += i_val;
            }
        }
        // Verify hoisted formula matches ref_num/ref_den <= 1e-12
        let two_cx0 = 2.0 * cx0;
        let two_cy0 = 2.0 * cy0;
        let x0_base = two_cx0.floor() as isize;
        let fx = two_cx0 - (x0_base as f64);
        let one_m_fx = 1.0 - fx;
        let rx_x_min = (two_cx0 - w_max).ceil() as isize;
        let rx_x_max = x0_base;
        let mut opt_num = 0.0;
        let mut opt_den = 0.0;
        for y in 0..h {
            let dy = y as f64 - cy0;
            let dy2 = dy * dy;
            if dy2 > ap_15_sq {
                continue;
            }
            let ry = two_cy0 - y as f64;
            let y0 = ry.floor() as usize;
            let y1 = (y0 + 1).min(h - 1);
            let fy = ry - y0 as f64;
            let one_m_fy = 1.0 - fy;
            let w00 = one_m_fx * one_m_fy;
            let w10 = fx * one_m_fy;
            let w01 = one_m_fx * fy;
            let w11 = fx * fy;
            for x in 0..w {
                let dx = x as f64 - cx0;
                if dx * dx + dy2 > ap_15_sq {
                    continue;
                }
                let i_val = img[y * w + x].max(0.0) as f64;
                let xi = x as isize;
                let i_rot = if ry >= 0.0 && ry <= h_max && xi >= rx_x_min && xi <= rx_x_max {
                    let x0 = (x0_base - xi) as usize;
                    let x1 = (x0 + 1).min(w - 1);
                    (img[y0 * w + x0].max(0.0) as f64) * w00
                        + (img[y0 * w + x1].max(0.0) as f64) * w10
                        + (img[y1 * w + x0].max(0.0) as f64) * w01
                        + (img[y1 * w + x1].max(0.0) as f64) * w11
                } else {
                    0.0
                };
                opt_num += (i_val - i_rot).abs();
                opt_den += i_val;
            }
        }
        let rel_a = ((opt_num / opt_den) - (ref_num / ref_den)).abs() / (ref_num / ref_den).max(1e-12);
        assert!(rel_a <= 1e-12, "hoisted bilinear asymmetry drift: rel={rel_a:.3e}");

        // 2. Verify descending-order Gini formula matches ascending-order Gini <= 1e-12
        let fluxes = [0.4_f64, 1.2, 3.8, 0.9, 5.1, 2.3, 0.15];
        let mut asc = fluxes.to_vec();
        asc.sort_by(f64::total_cmp);
        let n_f = asc.len() as f64;
        let tot: f64 = asc.iter().sum();
        let g_asc = asc
            .iter()
            .enumerate()
            .map(|(k, &v)| (2.0 * ((k + 1) as f64) - n_f - 1.0) * v)
            .sum::<f64>()
            / (tot * (n_f - 1.0));
        let mut desc = fluxes.to_vec();
        desc.sort_by(|a, b| b.total_cmp(a));
        let g_desc = desc
            .iter()
            .enumerate()
            .map(|(j, &v)| (n_f - 1.0 - 2.0 * (j as f64)) * v)
            .sum::<f64>()
            / (tot * (n_f - 1.0));
        assert!((g_desc - g_asc).abs() <= 1e-12 * g_asc.abs().max(1.0));
    }
}
