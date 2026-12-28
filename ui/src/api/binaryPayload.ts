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

/** True for plain JS arrays and numeric TypedArray views (`Float32Array`, `Float64Array`, etc.). */
export function isNumericArray(v: unknown): v is NumericSeries {
  if (Array.isArray(v)) return true;
  if (!ArrayBuffer.isView(v) || v instanceof DataView) return false;
  if (typeof BigInt64Array === 'function' && v instanceof BigInt64Array) return false;
  if (typeof BigUint64Array === 'function' && v instanceof BigUint64Array) return false;
  return true;
}

const MAGIC_BYTES = new Uint8Array([0x43, 0x47, 0x53, 0x42, 0x49, 0x4e, 0x30, 0x31]); // 'CGSBIN01'
const HEADER_PREFIX_LEN = 12; // 8-byte magic + 4-byte little-endian u32 header length
const MAX_HEADER_BYTES = 64 * 1024 * 1024;
const MAX_NESTING_DEPTH = 128;
const MIN_COPY_BUDGET_BYTES = 64 * 1024;
const KEY = '$cgsbin';
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const HEAD_DECODER = new TextDecoder('utf-8', { fatal: true });

function isArrayBuffer(buf: unknown): buf is ArrayBuffer {
  return (
    Boolean(buf) &&
    typeof buf === 'object' &&
    Object.prototype.toString.call(buf) === '[object ArrayBuffer]'
  );
}

function hasMagicHeader(bytes: Uint8Array): boolean {
  if (bytes.length < HEADER_PREFIX_LEN) return false;
  for (let i = 0; i < MAGIC_BYTES.length; i++) {
    if (bytes[i] !== MAGIC_BYTES[i]) return false;
  }
  return true;
}

/** Rows `y0..y1` and columns `x0..x1` of a row-major map, bit for bit; a missing value becomes NaN. */
export function cutMapPixels(
  values: ArrayLike<number | null>,
  mapWidth: number,
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  flipRows = false,
): BinaryFloatArray {
  const w = x1 - x0;
  const h = y1 - y0;
  const out = values instanceof Float32Array ? new Float32Array(w * h) : new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    const src = (flipRows ? y1 - 1 - y : y0 + y) * mapWidth + x0;
    for (let x = 0; x < w; x++) {
      const v = values[src + x];
      out[y * w + x] = Number.isFinite(v) ? (v as number) : NaN;
    }
  }
  return out;
}

/**
 * Headers and body of a request that carries map pixels: `fields` as the JSON header of a
 * CGSBIN01 frame, `pixels` as its float block named `key`. JSON text needs about 19 bytes per
 * pixel, which is more than the server accepts for a large map.
 */
export function mapPixelRequest(
  fields: Record<string, unknown>,
  key: string,
  pixels: BinaryFloatArray,
): { headers: Record<string, string>; body: Uint8Array<ArrayBuffer> } {
  const dtype = pixels instanceof Float32Array ? 'f32' : 'f64';
  const text = new TextEncoder().encode(JSON.stringify({ ...fields, [key]: { [KEY]: [dtype, 0, pixels.length] } }));
  // Padded with spaces so that the pixels start on an 8-byte boundary.
  const head = new Uint8Array(Math.ceil((HEADER_PREFIX_LEN + text.length) / 8) * 8 - HEADER_PREFIX_LEN).fill(0x20);
  head.set(text);
  const dataStart = HEADER_PREFIX_LEN + head.length;
  const body = new Uint8Array(dataStart + pixels.byteLength);
  body.set(MAGIC_BYTES);
  new DataView(body.buffer).setUint32(MAGIC_BYTES.length, head.length, true);
  body.set(head, HEADER_PREFIX_LEN);
  body.set(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), dataStart);
  return { headers: { 'Content-Type': BINARY_MIME }, body };
}

export function decodeBinaryPayload(buf: ArrayBuffer): unknown {
  if (!isArrayBuffer(buf)) {
    throw new Error('Not a CGSBIN01 payload');
  }
  if ((buf as { detached?: boolean }).detached === true) {
    throw new Error('CGSBIN01 payload buffer is detached');
  }
  const bytes = new Uint8Array(buf);
  if (!hasMagicHeader(bytes)) {
    throw new Error('Not a CGSBIN01 payload');
  }
  const view = new DataView(buf);
  const headLen = view.getUint32(8, true);
  if (headLen === 0) {
    throw new Error('CGSBIN01 header is empty');
  }
  const dataStart = HEADER_PREFIX_LEN + headLen;
  if (dataStart > bytes.length) {
    throw new Error('CGSBIN01 header overruns the payload');
  }
  if (headLen > MAX_HEADER_BYTES) {
    throw new Error('CGSBIN01 header exceeds maximum size');
  }
  const head = JSON.parse(HEAD_DECODER.decode(bytes.subarray(HEADER_PREFIX_LEN, dataStart))) as unknown;
  const dataLen = bytes.length - dataStart;
  const maxCopiedBytes = Math.max(dataLen * 2, MIN_COPY_BUDGET_BYTES);
  let copiedBytes = 0;

  const block = (ref: unknown): BinaryFloatArray | null => {
    if (!Array.isArray(ref) || ref.length !== 3) return null;
    const [dtype, rawOff, rawLen] = ref as [unknown, unknown, unknown];
    const width = dtype === 'f32' ? 4 : dtype === 'f64' ? 8 : 0;
    if (!width || !Number.isInteger(rawOff) || !Number.isInteger(rawLen)) return null;
    if (!Number.isSafeInteger(rawOff) || !Number.isSafeInteger(rawLen)) {
      throw new Error('CGSBIN01 block overruns the payload');
    }
    const offset = rawOff === 0 ? 0 : (rawOff as number);
    const count = rawLen === 0 ? 0 : (rawLen as number);
    if (offset < 0 || count < 0 || offset > dataLen) {
      throw new Error('CGSBIN01 block overruns the payload');
    }
    const remaining = dataLen - offset;
    if (count > Math.floor(remaining / width)) {
      throw new Error('CGSBIN01 block overruns the payload');
    }
    const start = dataStart + offset;
    if (IS_LITTLE_ENDIAN && start % width === 0) {
      return width === 4 ? new Float32Array(buf, start, count) : new Float64Array(buf, start, count);
    }
    const byteSize = count * width;
    if (byteSize > maxCopiedBytes - copiedBytes) {
      throw new Error('CGSBIN01 payload exceeds decoded copy limit');
    }
    copiedBytes += byteSize;
    const out = width === 4 ? new Float32Array(count) : new Float64Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = width === 4 ? view.getFloat32(start + 4 * i, true) : view.getFloat64(start + 8 * i, true);
    }
    return out;
  };

  const resolveNode = (v: unknown): { value: unknown; isContainer: boolean } => {
    if (Array.isArray(v)) {
      return { value: v, isContainer: true };
    }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o);
      if (keys.length === 1 && keys[0] === KEY) {
        const arr = block(o[KEY]);
        if (arr) return { value: arr, isContainer: false };
      }
      return { value: o, isContainer: true };
    }
    return { value: v, isContainer: false };
  };

  const rootResolved = resolveNode(head);
  if (!rootResolved.isContainer) {
    return rootResolved.value;
  }

  type WalkFrame =
    | { kind: 'array'; target: unknown[]; index: number; depth: number }
    | { kind: 'object'; target: Record<string, unknown>; keys: string[]; index: number; depth: number };

  const makeFrame = (container: unknown, depth: number): WalkFrame => {
    if (depth > MAX_NESTING_DEPTH) {
      throw new Error('CGSBIN01 header nesting exceeds maximum depth');
    }
    if (Array.isArray(container)) {
      return { kind: 'array', target: container, index: 0, depth };
    }
    const obj = container as Record<string, unknown>;
    return { kind: 'object', target: obj, keys: Object.keys(obj), index: 0, depth };
  };

  const stack: WalkFrame[] = [makeFrame(rootResolved.value, 0)];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.kind === 'array') {
      if (frame.index >= frame.target.length) {
        stack.pop();
        continue;
      }
      const idx = frame.index++;
      const resolved = resolveNode(frame.target[idx]);
      frame.target[idx] = resolved.value;
      if (resolved.isContainer) {
        stack.push(makeFrame(resolved.value, frame.depth + 1));
      }
    } else {
      if (frame.index >= frame.keys.length) {
        stack.pop();
        continue;
      }
      const key = frame.keys[frame.index++];
      const resolved = resolveNode(frame.target[key]);
      if (key === '__proto__') {
        Object.defineProperty(frame.target, key, {
          value: resolved.value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      } else {
        frame.target[key] = resolved.value;
      }
      if (resolved.isContainer) {
        stack.push(makeFrame(resolved.value, frame.depth + 1));
      }
    }
  }
  return rootResolved.value;
}

/** Body of a response to a request sent with {@link BINARY_ACCEPT}: binary when the server sent it, JSON otherwise. */
export async function readPayload<T = unknown>(res: Response): Promise<T> {
  const rawCt = res.headers?.get?.('content-type');
  const ct = typeof rawCt === 'string' ? rawCt : '';
  if (ct.split(';')[0].trim().toLowerCase() === BINARY_MIME) {
    return decodeBinaryPayload(await res.arrayBuffer()) as T;
  }
  return (await res.json()) as T;
}
