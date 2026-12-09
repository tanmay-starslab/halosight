/**
 * Lossless binary transport for spectrum and map responses (`Accept: application/x-cgs-bin`).
 * The layout is documented in `crates/cgs-server/src/binary_payload.rs`. Decoding returns
 * zero-copy `Float32Array` / `Float64Array` views directly over the response `ArrayBuffer`
 * on little-endian hosts (with a typed-array copy fallback if unaligned or big-endian).
 * Non-finite JSON `null` entries travel as `NaN` in the typed array (`Number.isFinite(v)` is
 * `false`). f64 fields are bit-identical to the JSON text. f32 fields (map pixels) arrive as
 * the exact f32, where JSON gives the shortest f32 decimal; `Math.fround` of the two is equal.
 */

export const BINARY_MIME = 'application/x-cgs-bin';
/** `Accept` value for the negotiated endpoints; servers that do not know the type send JSON. */
export const BINARY_ACCEPT = `${BINARY_MIME}, application/json;q=0.9`;

export type BinaryFloatArray = Float32Array | Float64Array;
export type NumericSeries = number[] | Float32Array | Float64Array;

/** True for plain JS arrays and TypedArray views (`Float32Array`, `Float64Array`, etc.). */
export function isNumericArray(v: unknown): v is NumericSeries {
  return Array.isArray(v) || ArrayBuffer.isView(v);
}

const MAGIC = 'CGSBIN01';
const KEY = '$cgsbin';
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function decodeBinaryPayload(buf: ArrayBuffer): unknown {
  const bytes = new Uint8Array(buf);
  if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(0, 8)) !== MAGIC) {
    throw new Error('Not a CGSBIN01 payload');
  }
  const view = new DataView(buf);
  const headLen = view.getUint32(8, true);
  const dataStart = 12 + headLen;
  if (dataStart > bytes.length) throw new Error('CGSBIN01 header overruns the payload');
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(12, dataStart)));

  const block = (ref: unknown): BinaryFloatArray | null => {
    if (!Array.isArray(ref) || ref.length !== 3) return null;
    const [dtype, off, len] = ref as [unknown, unknown, unknown];
    const width = dtype === 'f32' ? 4 : dtype === 'f64' ? 8 : 0;
    if (!width || !Number.isInteger(off) || !Number.isInteger(len)) return null;
    const start = dataStart + (off as number);
    const count = len as number;
    if ((off as number) < 0 || count < 0 || start + count * width > bytes.length) {
      throw new Error('CGSBIN01 block overruns the payload');
    }
    if (IS_LITTLE_ENDIAN && start % width === 0) {
      return width === 4 ? new Float32Array(buf, start, count) : new Float64Array(buf, start, count);
    }
    const out = width === 4 ? new Float32Array(count) : new Float64Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = width === 4 ? view.getFloat32(start + 4 * i, true) : view.getFloat64(start + 8 * i, true);
    }
    return out;
  };

  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o);
      if (keys.length === 1 && keys[0] === KEY) {
        const arr = block(o[KEY]);
        if (arr) return arr;
      }
      for (const k of keys) o[k] = walk(o[k]);
      return o;
    }
    return v;
  };
  return walk(head);
}

/** Body of a response to a request sent with {@link BINARY_ACCEPT}: binary when the server sent it, JSON otherwise. */
export async function readPayload<T = unknown>(res: Response): Promise<T> {
  const ct = res.headers?.get?.('content-type') ?? '';
  if (ct.split(';')[0].trim().toLowerCase() === BINARY_MIME) {
    return decodeBinaryPayload(await res.arrayBuffer()) as T;
  }
  return (await res.json()) as T;
}
