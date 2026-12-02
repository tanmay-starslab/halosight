/**
 * Shared binary export primitives: IEEE 802.3 CRC32 (for PNG chunk CRCs and ZIP archives)
 * and safe browser Blob file download helper.
 */

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * Compute unsigned 32-bit IEEE 802.3 CRC32 over `buf[start..end)`.
 * Defaults to the full buffer when `start`/`end` are omitted.
 */
export function crc32(buf: Uint8Array, start = 0, end = buf.length): number {
  const lo = Math.max(0, Math.min(buf.length, start));
  const hi = Math.max(lo, Math.min(buf.length, end));
  let c = 0xffffffff;
  for (let i = lo; i < hi; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Trigger a browser download of `blob` with the suggested `filename`, revoking the
 * object URL after a short delay to avoid leaking memory.
 */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
