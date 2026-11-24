// Exact Transfer-Function model ported from portals/cgm/js/tf.js
// (THOR-style volume rendering, Byrohl & Nelson 2025, §3.5.3; Nelson+16 Fig. 13 shells; 2D gradient Clouds).
// Builds a 256 (value) × 64 (gradient magnitude) RGBA8 texture (uTF) sampled by the WebGL2 raymarch shader.

export const TF_W = 256;
export const TF_H = 64;
export const MAX_BANDS = 8;
export const GMAX_DEFAULT = 0.5; // dex per voxel: |∇ log v| at which the gradient axis saturates

export type TFPresetName = 'ramp' | 'thor' | 'nelson16' | 'iso' | 'clouds';

export const PRESETS: TFPresetName[] = ['ramp', 'thor', 'nelson16', 'iso', 'clouds'];

export const PRESET_LABELS: Record<TFPresetName, string> = {
  ramp: 'Default ramp',
  thor: 'Gas phases (THOR)',
  nelson16: 'Temperature shells (Nelson+16)',
  iso: 'Iso bands',
  clouds: 'Clouds (2D)',
};

export interface TFRamp {
  lo: number;
  hi: number;
  a: number;
  g?: [number, number];
}

export interface TFBand {
  c: number;
  w: number;
  w0?: number;
  a: number;
  rgb: [number, number, number] | null;
  g?: [number, number];
}

export interface TFState {
  preset?: TFPresetName | null;
  field?: string;
  ramp: TFRamp | null;
  bands: TFBand[];
  twoD: boolean;
  shade: number;
  emis: string;
  gamma: number;
  win: [number, number];
  gmax: number;
}

export interface TFContext {
  field?: string;
  vmin: number;
  vmax: number;
  volWin?: [number, number];
  wRef?: number;
}

export const THOR_NOTE =
  'THOR gas phases (Byrohl & Nelson 2025, arXiv:2507.11603): peaks at 2e4 K (blue), 1e5 K (orange) and 3e5 K (red), brightness weighted by n_H.';

export const THOR = {
  field: 'T',
  emis: 'nH',
  gamma: 1,
  win: [3.9, 6.3] as [number, number],
  bands: [
    { c: Math.log10(2e4), w: 0.2, a: 0.8, rgb: [70, 140, 255] as [number, number, number] },
    { c: 5.0, w: 0.1, a: 0.3, rgb: [255, 160, 40] as [number, number, number] },
    { c: Math.log10(3e5), w: 0.1, a: 0.15, rgb: [235, 45, 35] as [number, number, number] },
  ],
};

export const NELSON16_WMIN = 0.03;
export const NELSON16_NOTE =
  'Temperature shells after Nelson et al. 2016 (MNRAS 460, 2881, Fig. 13): 4 Gaussians at 10^4.5, 10^5, 10^5.5 and 10^6 K, blue to red.';

export const NELSON16 = {
  field: 'T',
  emis: 'nH',
  gamma: 1,
  win: [4.4, 6.3] as [number, number],
  bands: [
    { c: 4.5, w0: 0.006, a: 0.25, rgb: [35, 65, 175] as [number, number, number] },
    { c: 5.0, w0: 0.006, a: 0.35, rgb: [100, 185, 255] as [number, number, number] },
    { c: 5.5, w0: 0.003, a: 0.5, rgb: [255, 215, 50] as [number, number, number] },
    { c: 6.0, w0: 0.003, a: 0.7, rgb: [225, 45, 35] as [number, number, number] },
  ].map((b) => ({ ...b, w: Math.max(b.w0, NELSON16_WMIN) })),
};

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

const sstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const G_SOFT = 0.04;

export function gradMask(band: { g?: [number, number] }, g: number): number {
  if (!band.g) return 1;
  const [g0, g1] = band.g;
  const lo = g0 <= 0 ? 1 : sstep(g0 - G_SOFT, g0 + G_SOFT, g);
  const hi = g1 >= 1 ? 1 : 1 - sstep(g1 - G_SOFT, g1 + G_SOFT, g);
  return lo * hi;
}

function cmapAt(lut: Uint8Array | null, x: number): [number, number, number] {
  const cx = clamp01(x);
  const i = Math.round(cx * 255) * 4;
  return lut ? [lut[i], lut[i + 1], lut[i + 2]] : [255 * cx, 255 * cx, 255 * cx];
}

export function evalTF(
  state: TFState,
  v: number,
  g = 0,
  lut: Uint8Array | null = null,
): [number, number, number, number] {
  let sa = 0;
  let r = 0;
  let gg = 0;
  let b = 0;
  let wr = 0;
  let nr = 0;
  let ng = 0;
  let nb = 0;

  const add = (al: number, wt: number, c: [number, number, number]) => {
    sa += al;
    r += al * c[0];
    gg += al * c[1];
    b += al * c[2];
    wr += wt;
    nr += wt * c[0];
    ng += wt * c[1];
    nb += wt * c[2];
  };

  const rp = state.ramp;
  if (rp && rp.a > 0) {
    const x = clamp01((v - rp.lo) / Math.max(rp.hi - rp.lo, 1e-9));
    const gm = state.twoD && rp.g ? gradMask(rp, g) : 1;
    add(rp.a * x * x * gm, 1e-9 + x * 1e-6, cmapAt(lut, x));
  }

  for (const bd of state.bands || []) {
    const minW = state.win ? (0.6 * (state.win[1] - state.win[0])) / (TF_W - 1) : 0;
    const z = (v - bd.c) / Math.max(bd.w, 1e-6, minW);
    const e = Math.exp(-0.5 * z * z);
    const gm = state.twoD ? gradMask(bd, g) : 1;
    const c =
      bd.rgb ||
      cmapAt(
        lut,
        state.win ? (v - state.win[0]) / Math.max(state.win[1] - state.win[0], 1e-9) : 0.5,
      );
    add(
      bd.a * e * gm,
      Math.max(e, 1e-300) * 1e-6 + Math.exp(-Math.min(Math.abs(z), 700)) * 1e-12,
      c,
    );
  }

  if (sa > 1e-7) return [r / sa, gg / sa, b / sa, Math.min(1, sa)];
  if (wr > 0) return [nr / wr, ng / wr, nb / wr, 0];
  return [0, 0, 0, 0];
}

export function buildTF(
  state: TFState,
  lut: Uint8Array | null = null,
  win: [number, number] = state.win,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(TF_W * TF_H * 4);
  const st: TFState = { ...state, win };
  const rows = state.twoD ? TF_H : 1;
  for (let j = 0; j < rows; j++) {
    const g = j / (TF_H - 1);
    for (let i = 0; i < TF_W; i++) {
      const v = win[0] + (i / (TF_W - 1)) * (win[1] - win[0]);
      const c = evalTF(st, v, g, lut);
      const o = (j * TF_W + i) * 4;
      out[o] = Math.round(c[0]);
      out[o + 1] = Math.round(c[1]);
      out[o + 2] = Math.round(c[2]);
      out[o + 3] = Math.round(255 * c[3]);
    }
  }
  if (rows === 1) {
    for (let j = 1; j < TF_H; j++) {
      out.copyWithin(j * TF_W * 4, 0, TF_W * 4);
    }
  }
  return out;
}

export function preset(name: TFPresetName, ctx: TFContext): TFState {
  const vw: [number, number] = ctx.volWin || [ctx.vmin, ctx.vmax];
  const win: [number, number] = [ctx.vmin, ctx.vmax];
  const base: TFState = {
    twoD: false,
    shade: 0,
    emis: '',
    gamma: 1,
    win,
    gmax: GMAX_DEFAULT,
    bands: [],
    ramp: null,
  };

  if (name === 'thor') {
    return {
      ...base,
      preset: 'thor',
      field: THOR.field,
      win: [...THOR.win] as [number, number],
      emis: THOR.emis,
      gamma: THOR.gamma,
      shade: 0.25,
      bands: THOR.bands.map((b) => ({ ...b, rgb: [...b.rgb] as [number, number, number] })),
    };
  }
  if (name === 'nelson16') {
    return {
      ...base,
      preset: 'nelson16',
      field: NELSON16.field,
      win: [...NELSON16.win] as [number, number],
      emis: NELSON16.emis,
      gamma: NELSON16.gamma,
      shade: 0.35,
      bands: NELSON16.bands.map(({ c, w, a, rgb }) => ({
        c,
        w,
        a,
        rgb: [...rgb] as [number, number, number],
      })),
    };
  }
  if (name === 'iso') {
    const s = vw[1] - vw[0];
    return {
      ...base,
      preset: 'iso',
      shade: 0.6,
      bands: [0.25, 0.5, 0.75].map((f, i) => ({
        c: vw[0] + f * s,
        w: 0.025 * s,
        a: [0.5, 0.7, 0.9][i],
        rgb: null,
      })),
    };
  }
  if (name === 'clouds') {
    return {
      ...base,
      preset: 'clouds',
      twoD: true,
      shade: 0.6,
      ramp: { lo: vw[0], hi: vw[1], a: 1, g: [0.25, 1] },
    };
  }
  return {
    ...base,
    preset: 'ramp',
    ramp: { lo: vw[0], hi: vw[1], a: 1 },
  };
}

export function tfPresetNote(name: TFPresetName): string | null {
  if (name === 'thor') return THOR_NOTE;
  if (name === 'nelson16') return NELSON16_NOTE;
  if (name === 'clouds') return '2D gradient-magnitude TF (value × |∇v|) with Blinn-Phong headlight shading.';
  if (name === 'iso') return '3 shaded iso-surfaces at 25%, 50%, and 75% of the field window.';
  return null;
}
