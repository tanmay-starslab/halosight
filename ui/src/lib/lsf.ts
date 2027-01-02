/**
 * Client-side ports of the server's R- and S/N-dependent spectrum steps
 * (`cgs_core::voigt::convolve_lsf` and `apply_photon_noise`), so an R or S/N change
 * re-uses the last `flux_true` instead of re-running the whole raycast. The server convolves
 * the pixel-binned `flux_true` on the output grid, so this reproduces its `flux_lsf` exactly.
 * Keep in sync with crates/cgs-core/src/voigt.rs; `server_lsf_noise.json` pins both sides.
 */
import type { IonSpectrum, SpectraControls } from '../types';
import { C_KMS, snrPerPixel } from './kinematics';

const M64 = (1n << 64n) - 1n;
const GOLDEN = 0x9e3779b97f4a7c15n;
const ION_SEED_MUL = 0x517cc1b727220a95n;

/** `cgs_core::ionization::ALL_IONS` order; `IonId::index()` is the position here. */
const SERVER_ION_ORDER = [
  'HI', 'OI', 'MgII', 'FeII', 'SiII', 'CII', 'SiIII', 'CIII',
  'SiIV', 'CIV', 'NV', 'OVI', 'NeVIII', 'OVII', 'OVIII', 'FeXVII',
];

/** Rust `IonId::index()` for a server ion name or catalog id (e.g. 'OVI' or 'OVI_1032'), or -1 if unknown. */
export function serverIonIndex(ionId: string): number {
  if (typeof ionId !== 'string' || !ionId) return -1;
  const direct = SERVER_ION_ORDER.indexOf(ionId);
  if (direct >= 0) return direct;
  return SERVER_ION_ORDER.indexOf(ionId.split('_')[0]);
}

/** Seed `synthesize_ion_spectrum` uses for ion `ionIndex` (position in `ALL_IONS`). */
export function serverIonNoiseSeed(baseSeed: bigint, ionIndex: number): bigint {
  const safeIdx = Number.isFinite(ionIndex) ? Math.trunc(ionIndex) : 0;
  return (baseSeed + ((BigInt(safeIdx + 1) * ION_SEED_MUL) & M64)) & M64;
}

/** Resolving power applied to a spectrum in `band` ('UV', 'EUV', or 'X-ray'). */
export function bandResolvingPower(band: IonSpectrum['band'], controls: SpectraControls): number {
  if (band === 'EUV') return controls.rEUV;
  if (band === 'X-ray') return controls.rXray;
  return controls.rUV;
}

/** `MAX_LSF_PIXELS_PER_SIGMA` in voigt.rs. */
const MAX_LSF_PIXELS_PER_SIGMA = 32;

/**
 * Exact port of `convolve_lsf`: Gaussian kernel, radius ceil(4 sigma), edge clamping; LSFs wider
 * than MAX_LSF_PIXELS_PER_SIGMA px/sigma run on a box-averaged coarse grid, interpolated back.
 */
export function convolveLsf(flux: ArrayLike<number>, dvKms: number, resolvingPower: number): Float64Array {
  if (!flux || flux.length === 0) return new Float64Array(0);
  const n = flux.length;
  if (
    n < 3 ||
    !Number.isFinite(dvKms) ||
    !(dvKms > 0) ||
    !Number.isFinite(resolvingPower) ||
    !(resolvingPower > 0)
  ) {
    return Float64Array.from(flux);
  }
  const sigmaPix = C_KMS / resolvingPower / 2.354820045 / dvKms;
  if (sigmaPix < 0.15) return Float64Array.from(flux);
  if (sigmaPix > MAX_LSF_PIXELS_PER_SIGMA) {
    const stride = Math.ceil(sigmaPix / MAX_LSF_PIXELS_PER_SIGMA);
    const m = Math.ceil((n - 1) / stride) + 1;
    if (m >= 3 && m < n) {
      const step = (n - 1) / (m - 1);
      const coarse = new Float64Array(m);
      for (let j = 0; j < m; j++) {
        const lo = Math.max(Math.ceil((j - 0.5) * step), 0);
        const hi = Math.min(Math.floor((j + 0.5) * step), n - 1);
        if (lo <= hi) {
          let acc = 0;
          let count = 0;
          for (let i = lo; i <= hi; i++) {
            const v = flux[i];
            if (Number.isFinite(v)) {
              acc += v;
              count++;
            }
          }
          coarse[j] = count > 0 ? acc / count : Number.NaN;
        } else {
          const v = flux[Math.min(Math.max(Math.round(j * step), 0), n - 1)];
          coarse[j] = Number.isFinite(v) ? v : Number.NaN;
        }
      }
      const coarseLsf = convolveLsfDirect(coarse, sigmaPix / step);
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / step;
        const j0 = Math.min(Math.floor(t), m - 2);
        const frac = Math.min(Math.max(t - j0, 0), 1);
        out[i] = coarseLsf[j0] * (1 - frac) + coarseLsf[j0 + 1] * frac;
      }
      return out;
    }
  }
  return convolveLsfDirect(flux, sigmaPix);
}

function convolveLsfDirect(flux: ArrayLike<number>, sigmaPix: number): Float64Array {
  const n = flux.length;
  const out = new Float64Array(n);
  const radius = Math.min(Math.max(Math.ceil(4 * sigmaPix), 1), Math.floor(n / 2));
  const kernel = new Float64Array(2 * radius + 1);
  let ksum = 0;
  for (let k = -radius; k <= radius; k++) {
    const x = k / sigmaPix;
    kernel[k + radius] = Math.exp(-0.5 * x * x);
    ksum += kernel[k + radius];
  }
  for (let j = 0; j < kernel.length; j++) kernel[j] /= ksum;
  for (let i = 0; i < n; i++) {
    let acc = 0;
    let wSum = 0;
    let sawNonFinite = false;
    for (let j = 0; j < kernel.length; j++) {
      const idx = Math.min(Math.max(i + j - radius, 0), n - 1);
      const v = flux[idx];
      if (!Number.isFinite(v)) {
        sawNonFinite = true;
        continue;
      }
      const w = kernel[j];
      acc += v * w;
      wSum += w;
    }
    out[i] = sawNonFinite ? (wSum > 0 ? acc / wSum : 0) : acc;
  }
  return out;
}

/** Per-pixel sigma of `apply_photon_noise`: 1/snr on the continuum, a 0.15 floor inside absorption. */
export function photonSigma(f: number, snr: number): number {
  const s = Number.isFinite(snr)
    ? Math.min(Math.max(snr, 1e-3), 1e4)
    : snr === Infinity
      ? 1e4
      : 1e-3;
  const fSafe = Number.isFinite(f) ? f : 0;
  return Math.sqrt((Math.max(fSafe, 0) + 0.15 * 0.15) / (1 + 0.15 * 0.15)) / s;
}

/** Exact port of `apply_photon_noise` (SplitMix64 + Box-Muller, sigma_bg = 0.15). */
export function applyPhotonNoise(flux: ArrayLike<number>, snr: number, seed: bigint): Float64Array {
  if (!flux || flux.length === 0) return new Float64Array(0);
  let state = (seed + GOLDEN) & M64;
  const nextF64 = (): number => {
    let z = state;
    state = (state + GOLDEN) & M64;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
    return Number((z ^ (z >> 31n)) >> 11n) / 2 ** 53;
  };
  const out = new Float64Array(flux.length);
  for (let i = 0; i < flux.length; i++) {
    const f = Number.isFinite(flux[i]) ? flux[i] : 0;
    const sigma = photonSigma(f, snr);
    const u1 = Math.max(nextF64(), 1e-12);
    const u2 = nextF64();
    out[i] = f + Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * sigma;
  }
  return out;
}

/**
 * Effective per-pixel continuum S/N for a spectrum.
 *
 * When `spec.fluxErr` is present (populated by the Rust backend using the active LSF — including
 * tabulated COS LP4 FWHM — or by hosted/reconvolved synthesis), derive S/N_pix directly from
 * `fluxErr` so caliper EW and log N error bars match the synthesized noise regardless of `rUV`.
 */
export function continuumPixelSnr(
  spec: Pick<IonSpectrum, 'velocity' | 'fluxErr' | 'voigtFit' | 'intrinsic'>,
  snrRes: number,
  resolvingPower: number,
): number {
  if (!spec || !spec.velocity) return snrPerPixel(snrRes, 0, resolvingPower);
  const n = spec.velocity.length;
  if (spec.fluxErr && spec.fluxErr.length === n && n > 0) {
    const fluxRef =
      spec.voigtFit && spec.voigtFit.length === n
        ? spec.voigtFit
        : spec.intrinsic && spec.intrinsic.length === n
          ? spec.intrinsic
          : null;
    let bestIdx = -1;
    let bestFlux = -Infinity;
    for (let i = 0; i < n; i++) {
      const err = spec.fluxErr[i];
      if (!(Number.isFinite(err) && err > 0)) continue;
      const f = fluxRef && Number.isFinite(fluxRef[i]) ? fluxRef[i] : 1;
      if (f > bestFlux) {
        bestFlux = f;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const err = spec.fluxErr[bestIdx];
      let flat = true;
      for (let i = 0; i < n; i++) {
        const e = spec.fluxErr[i];
        if (Number.isFinite(e) && e > 0 && Math.abs(e - err) > 1e-5 * err) {
          flat = false;
          break;
        }
      }
      const scale =
        !flat && bestFlux < 0.99
          ? Math.sqrt((Math.max(bestFlux, 0) + 0.15 * 0.15) / (1 + 0.15 * 0.15))
          : 1;
      const snr = scale / err;
      if (Number.isFinite(snr) && snr > 0) return snr;
    }
  }
  let dv = 0;
  for (let i = 1; i < n; i++) {
    const step = Math.abs(spec.velocity[i] - spec.velocity[i - 1]);
    if (Number.isFinite(step) && step > 0) {
      dv = step;
      break;
    }
  }
  return snrPerPixel(snrRes, dv, resolvingPower);
}

/**
 * Rebuild the LSF-convolved (`voigtFit`) and noisy arrays of a server spectrum from its
 * `flux_true` (`intrinsic`), as the server would for this R and S/N.
 */
export function reconvolveServerSpectrum(
  sp: IonSpectrum,
  ionIndex: number,
  resolvingPower: number,
  snr: number,
  baseSeed: bigint,
): IonSpectrum {
  if (!sp || !sp.velocity || !sp.intrinsic) return sp;
  const n = Math.min(sp.velocity.length, sp.intrinsic.length);
  if (n < 2) return sp;
  const flux = sp.intrinsic.subarray(0, n);
  const dvRaw = Math.abs((sp.velocity[n - 1] - sp.velocity[0]) / (n - 1));
  const dv = Number.isFinite(dvRaw) ? dvRaw : 0;
  const r = Number.isFinite(resolvingPower) && resolvingPower > 10 ? resolvingPower : 0;
  const lsf = r > 0 ? convolveLsf(flux, dv, r) : Float64Array.from(flux);
  const snrPix = snr > 0 ? snrPerPixel(Math.min(Math.max(snr, 1), 1e4), dv, r) : 0;
  const noisy = snrPix > 0 ? applyPhotonNoise(lsf, snrPix, serverIonNoiseSeed(baseSeed, ionIndex)) : lsf;
  const fluxErr = snrPix > 0 ? Float32Array.from(lsf, (f) => photonSigma(f, snrPix)) : undefined;
  return { ...sp, lsf: { r }, voigtFit: Float32Array.from(lsf), noisy: Float32Array.from(noisy), fluxErr };
}
