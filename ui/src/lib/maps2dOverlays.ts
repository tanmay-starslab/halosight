/** Pure helpers for the 2D map overlays: iso-contours and velocity arrows, both computed in the browser. */

const MAX_LEVELS = 24;

/** Contour levels: the typed list when it has numbers, else `count` levels spread evenly inside `[lo, hi]`. */
export function contourLevels(count: number, listText: string, lo: number, hi: number): number[] {
  const safeText = typeof listText === 'string' ? listText : '';
  const typed = safeText
    .split(/[\s,;]+/)
    .filter((t) => t !== '')
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (typed.length > 0) return Array.from(new Set(typed)).sort((a, b) => a - b).slice(0, MAX_LEVELS);
  if (!(hi > lo) || !Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  const n = Math.min(12, Math.max(1, Math.round(Number.isFinite(count) ? count : 5)));
  const span = hi - lo;
  return Array.from({ length: n }, (_, k) => {
    const f = (k + 1) / (n + 1);
    return Number.isFinite(span) ? lo + f * span : lo * (1 - f) + hi * f;
  });
}

// Segment endpoints per marching-squares case, as edge pairs. Edges: 0 bottom, 1 right, 2 top, 3 left.
const CASES: ReadonlyArray<ReadonlyArray<number>> = [
  [], [3, 0], [0, 1], [3, 1], [1, 2], [], [0, 2], [3, 2], [2, 3], [0, 2], [], [1, 2], [1, 3], [0, 1], [3, 0], [],
];

function edgeFrac(v0: number, v1: number, level: number): number {
  const den = v1 - v0;
  const num = level - v0;
  if (Number.isFinite(den) && Number.isFinite(num) && den !== 0) {
    const t = num / den;
    return t < 0 ? 0 : t > 1 ? 1 : t;
  }
  const sDen = v1 * 0.5 - v0 * 0.5;
  const sNum = level * 0.5 - v0 * 0.5;
  if (sDen === 0 || !Number.isFinite(sDen) || !Number.isFinite(sNum)) return 0.5;
  const t = sNum / sDen;
  return Number.isFinite(t) ? (t < 0 ? 0 : t > 1 ? 1 : t) : 0.5;
}

/**
 * Iso-line of `values` (row-major, `w` by `h`, pixel centres at integers) at `level`.
 * Returns flat `[x0, y0, x1, y1, ...]` in pixel units; cells with a missing corner are skipped.
 */
export function contourSegments(values: ArrayLike<number | null>, w: number, h: number, level: number): number[] {
  const out: number[] = [];
  if (
    !values ||
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    !(w > 1 && h > 1) ||
    !Number.isFinite(values.length) ||
    values.length < w * h ||
    !Number.isFinite(level)
  ) {
    return out;
  }
  const at = (i: number, j: number): number => {
    const v = values[j * w + i];
    return typeof v === 'number' ? v : NaN;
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
        const sum = a + b + c + d;
        const mean = Number.isFinite(sum) ? sum / 4 : a * 0.25 + b * 0.25 + c * 0.25 + d * 0.25;
        const centreAbove = mean >= level;
        pairs = (code === 5) === centreAbove ? [0, 1, 2, 3] : [3, 0, 1, 2];
      }
      const edge = (e: number): [number, number] => {
        if (e === 0) return [i + edgeFrac(a, b, level), j];
        if (e === 1) return [i + 1, j + edgeFrac(b, c, level)];
        if (e === 2) return [i + edgeFrac(d, c, level), j + 1];
        return [i, j + edgeFrac(a, d, level)];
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
  if (
    !vx ||
    !vy ||
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    !(w > 0 && h > 0) ||
    !Number.isFinite(vx.length) ||
    !Number.isFinite(vy.length)
  ) {
    return { arrows: [], maxMag: 0 };
  }
  const n = w * h;
  if (vx.length < n || vy.length < n) {
    return { arrows: [], maxMag: 0 };
  }
  let maxMag = 0;
  for (let k = 0; k < n; k++) {
    const x = vx[k];
    const y = vy[k];
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const mag = Math.hypot(x, y);
    if (Number.isFinite(mag) && mag > maxMag) maxMag = mag;
  }
  if (!(maxMag > 0) || !Number.isFinite(maxMag)) return { arrows: [], maxMag: 0 };
  const arrows: Arrow[] = [];
  for (let k = 0; k < n; k++) {
    const x = vx[k];
    const y = vy[k];
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const mag = Math.hypot(x, y);
    if (!Number.isFinite(mag)) continue;
    arrows.push({ x: (k % w) + 0.5, y: Math.floor(k / w) + 0.5, dx: (x / maxMag) * 0.9, dy: (y / maxMag) * 0.9 });
  }
  return { arrows, maxMag };
}

/** Which two components lie in the picture plane of each base view: `[right, up]`. */
export const VIEW_PLANE_FIELDS: Record<string, readonly [string, string]> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, readonly [string, string]>, {
    xy: Object.freeze(['vx', 'vy'] as const),
    xz: Object.freeze(['vx', 'vz'] as const),
    yz: Object.freeze(['vy', 'vz'] as const),
  }),
);
