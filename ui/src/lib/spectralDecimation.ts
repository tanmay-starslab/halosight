/**
 * CARTA-style O(N) peak-preserving min/max envelope spectral decimation.
 *
 * When a high-resolution spectrum has more channels than horizontal canvas pixels,
 * naive stride subsampling aliases away narrow absorption troughs and emission spikes.
 * Partitioning the channel array into `maxBuckets` screen-pixel buckets and emitting
 * the exact finite `(min, max)` pair per bucket in x-order guarantees every local
 * extremum is preserved at O(N) cost for 60 fps canvas rendering.
 */

export interface DecimatedEnvelope {
  x: number[];
  y: number[];
  originalCount: number;
  decimated: boolean;
}

/**
 * Decimate `(x, y)` into at most `2 * maxBuckets` points while preserving the exact
 * minimum and maximum finite `y` value inside every bucket in original index order.
 */
export function decimateMinMaxEnvelope(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  maxBuckets: number,
): DecimatedEnvelope {
  const n = x && y ? Math.min(x.length, y.length) : 0;
  if (n === 0) {
    return { x: [], y: [], originalCount: 0, decimated: false };
  }

  const buckets = Math.floor(maxBuckets);
  if (!Number.isFinite(buckets) || buckets <= 0 || n <= buckets * 2) {
    const ox: number[] = [];
    const oy: number[] = [];
    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = y[i];
      if (Number.isFinite(xi) && Number.isFinite(yi)) {
        ox.push(xi);
        oy.push(yi);
      }
    }
    return { x: ox, y: oy, originalCount: n, decimated: false };
  }

  const ox: number[] = [];
  const oy: number[] = [];

  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * n) / buckets);
    const end = Math.floor(((b + 1) * n) / buckets);
    if (start >= end) continue;

    let minIdx = -1;
    let maxIdx = -1;
    let minVal = Infinity;
    let maxVal = -Infinity;

    for (let i = start; i < end; i++) {
      const xi = x[i];
      const yi = y[i];
      if (!Number.isFinite(xi) || !Number.isFinite(yi)) continue;
      if (yi < minVal) {
        minVal = yi;
        minIdx = i;
      }
      if (yi > maxVal) {
        maxVal = yi;
        maxIdx = i;
      }
    }

    if (minIdx >= 0 && maxIdx >= 0) {
      if (minIdx < maxIdx) {
        ox.push(x[minIdx], x[maxIdx]);
        oy.push(y[minIdx], y[maxIdx]);
      } else if (maxIdx < minIdx) {
        ox.push(x[maxIdx], x[minIdx]);
        oy.push(y[maxIdx], y[minIdx]);
      } else {
        ox.push(x[minIdx]);
        oy.push(y[minIdx]);
      }
    }
  }

  return { x: ox, y: oy, originalCount: n, decimated: true };
}

/**
 * Convenience wrapper for sorted `{ v, f }` spectral channel pairs (used by IFU cursor profiler).
 */
export function decimateMinMaxPairs(
  pairs: ReadonlyArray<{ v: number; f: number }>,
  maxBuckets: number,
): Array<{ v: number; f: number }> {
  if (!pairs || pairs.length === 0) return [];
  const n = pairs.length;
  const buckets = Math.floor(maxBuckets);
  if (!Number.isFinite(buckets) || buckets <= 0 || n <= buckets * 2) {
    return pairs.filter((pt) => Boolean(pt) && Number.isFinite(pt.v) && Number.isFinite(pt.f));
  }

  const out: Array<{ v: number; f: number }> = [];
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * n) / buckets);
    const end = Math.floor(((b + 1) * n) / buckets);
    if (start >= end) continue;

    let minIdx = -1;
    let maxIdx = -1;
    let minVal = Infinity;
    let maxVal = -Infinity;

    for (let i = start; i < end; i++) {
      const pt = pairs[i];
      if (!pt || !Number.isFinite(pt.v) || !Number.isFinite(pt.f)) continue;
      if (pt.f < minVal) {
        minVal = pt.f;
        minIdx = i;
      }
      if (pt.f > maxVal) {
        maxVal = pt.f;
        maxIdx = i;
      }
    }

    if (minIdx >= 0 && maxIdx >= 0) {
      if (minIdx < maxIdx) {
        out.push(pairs[minIdx], pairs[maxIdx]);
      } else if (maxIdx < minIdx) {
        out.push(pairs[maxIdx], pairs[minIdx]);
      } else {
        out.push(pairs[minIdx]);
      }
    }
  }
  return out;
}
