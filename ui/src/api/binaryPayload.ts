/**
 * Lossless binary transport for spectrum and map responses (`Accept: application/x-cgs-bin`).
 * The layout is documented in `crates/cgs-server/src/binary_payload.rs`. Decoding returns the
 * same plain tree as the JSON path: float blocks become `number[]`, and NaN becomes `null`,
 * because JSON writes non-finite numbers as `null`. f64 fields are bit-identical to the JSON
 * text. f32 fields (map pixels) arrive as the exact f32 widened to a double, where JSON gives the
 * shortest f32 decimal; `Math.fround` of the two is equal.
 */

export const BINARY_MIME = 'application/x-cgs-bin';
/** `Accept` value for the negotiated endpoints; servers that do not know the type send JSON. */
export const BINARY_ACCEPT = `${BINARY_MIME}, application/json;q=0.9`;

const MAGIC = 'CGSBIN01';
const KEY = '$cgsbin';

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

  const block = (ref: unknown): number[] | null => {
    if (!Array.isArray(ref) || ref.length !== 3) return null;
    const [dtype, off, len] = ref as [unknown, unknown, unknown];
    const width = dtype === 'f32' ? 4 : dtype === 'f64' ? 8 : 0;
    if (!width || !Number.isInteger(off) || !Number.isInteger(len)) return null;
    const start = dataStart + (off as number);
    if ((off as number) < 0 || (len as number) < 0 || start + (len as number) * width > bytes.length) {
      throw new Error('CGSBIN01 block overruns the payload');
    }
    const out = new Array<number>(len as number);
    for (let i = 0; i < out.length; i++) {
      const x = width === 4 ? view.getFloat32(start + 4 * i, true) : view.getFloat64(start + 8 * i, true);
      out[i] = Number.isNaN(x) ? (null as unknown as number) : x;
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
