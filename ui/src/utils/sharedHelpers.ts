/**
 * Shared lightweight utilities deduplicated across UI chunks.
 */

/** Deterministic 32-bit FNV-1a hash for seeding procedural previews and caches. */
export function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
