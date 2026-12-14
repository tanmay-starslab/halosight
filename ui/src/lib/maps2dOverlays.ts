/** Pure helpers for the 2D map overlays: iso-contours and velocity arrows, both computed in the browser. */

const MAX_LEVELS = 24;

/** Contour levels: the typed list when it has numbers, else `count` levels spread evenly inside `[lo, hi]`. */
export function contourLevels(count: number, listText: string, lo: number, hi: number): number[] {
  const typed = listText
    .split(/[\s,;]+/)
    .filter((t) => t !== '')
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (typed.length > 0) return Array.from(new Set(typed)).sort((a, b) => a - b).slice(0, MAX_LEVELS);
  if (!(hi > lo) || !Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  const n = Math.min(12, Math.max(1, Math.round(Number.isFinite(count) ? count : 5)));
  return Array.from({ length: n }, (_, k) => lo + ((k + 1) / (n + 1)) * (hi - lo));
}

// Segment endpoints per marching-squares case, as edge pairs. Edges: 0 bottom, 1 right, 2 top, 3 left.
const CASES: ReadonlyArray<ReadonlyArray<number>> = [
  [], [3, 0], [0, 1], [3, 1], [1, 2], [], [0, 2], [3, 2], [2, 3], [0, 2], [], [1, 2], [1, 3], [0, 1], [3, 0], [],
];

/**
 * Iso-line of `values` (row-major, `w` by `h`, pixel centres at integers) at `level`.
 * Returns flat `[x0, y0, x1, y1, ...]` in pixel units; cells with a missing corner are skipped.
 */
export function contourSegments(values: ArrayLike<number | null>, w: number, h: number, level: number): number[] {
  const out: number[] = [];
  if (!(w > 1 && h > 1) || values.length < w * h || !Number.isFinite(level)) return out;
  const at = (i: number, j: number): number => {
    const v = values[j * w + i];
    return v === null || v === undefined ? NaN : v;
  };
  for (let j = 0; j < h - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const a = at(i, j);
      const b = at(i + 1, j);
      const c = at(i + 1, j + 1);
      const d = at(i, j + 1);
      if (!(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d))) continue;
      const code = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) | (c >= level ? 4 : 0) | (d >= level ? 8 : 0);
      if (code === 0 || code === 15) continue;
      let pairs: ReadonlyArray<number> = CASES[code];
      if (code === 5 || code === 10) {
        const centreAbove = (a + b + c + d) / 4 >= level;
        pairs = (code === 5) === centreAbove ? [0, 1, 2, 3] : [3, 0, 1, 2];
      }
      const edge = (e: number): [number, number] => {
        if (e === 0) return [i + (level - a) / (b - a), j];
        if (e === 1) return [i + 1, j + (level - b) / (c - b)];
        if (e === 2) return [i + (level - d) / (c - d), j + 1];
        return [i, j + (level - a) / (d - a)];
      };
      for (let k = 0; k < pairs.length; k += 2) {
        const p = edge(pairs[k]);
        const q = edge(pairs[k + 1]);
        out.push(p[0], p[1], q[0], q[1]);
      }
    }
  }
  return out;
}

export interface Arrow {
  /** Tail in pixel units. */
  x: number;
  y: number;
  /** Head offset as a fraction of one grid step, longest arrow 0.9. */
  dx: number;
  dy: number;
}

/** Arrows from two maps of in-plane components on one grid; returns the arrows and the longest magnitude. */
export function arrowField(
  vx: ArrayLike<number | null>,
  vy: ArrayLike<number | null>,
  w: number,
  h: number,
): { arrows: Arrow[]; maxMag: number } {
  const n = Math.min(vx.length, vy.length, w * h);
  let maxMag = 0;
  for (let k = 0; k < n; k++) {
    const x = vx[k];
    const y = vy[k];
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    maxMag = Math.max(maxMag, Math.hypot(x, y));
  }
  if (!(maxMag > 0)) return { arrows: [], maxMag: 0 };
  const arrows: Arrow[] = [];
  for (let k = 0; k < n; k++) {
    const x = vx[k];
    const y = vy[k];
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    arrows.push({ x: (k % w) + 0.5, y: Math.floor(k / w) + 0.5, dx: (x / maxMag) * 0.9, dy: (y / maxMag) * 0.9 });
  }
  return { arrows, maxMag };
}

/** Which two components lie in the picture plane of each base view: `[right, up]`. */
export const VIEW_PLANE_FIELDS: Record<string, readonly [string, string]> = {
  xy: ['vx', 'vy'],
  xz: ['vx', 'vz'],
  yz: ['vy', 'vz'],
};
