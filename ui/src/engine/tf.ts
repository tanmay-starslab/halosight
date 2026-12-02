// Transfer-Function preset constants ported from portals/cgm/js/tf.js
// (THOR-style volume rendering, Byrohl & Nelson 2025, §3.5.3; Nelson+16 Fig. 13 shells).

export type TFPresetName = 'ramp' | 'thor' | 'nelson16' | 'iso' | 'clouds';

export const PRESET_LABELS: Record<TFPresetName, string> = {
  ramp: 'Default ramp',
  thor: 'Gas phases (THOR)',
  nelson16: 'Temperature shells (Nelson+16)',
  iso: 'Iso bands',
  clouds: 'Clouds (2D)',
};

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
  ].map((b) => ({ ...b, w: Math.max(b.w0, 0.03) })),
};
