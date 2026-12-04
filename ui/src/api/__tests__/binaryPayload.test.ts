import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { BINARY_MIME, decodeBinaryPayload, readPayload } from '../binaryPayload';

// Golden pair written by the Rust encoder test (crates/cgs-server/src/binary_payload.rs).
const FIXTURE = resolve(process.cwd(), '../crates/cgs-server/tests/fixtures/binary_payload');
const json = readFileSync(resolve(FIXTURE, 'payload.json'), 'utf8');
const bin = readFileSync(resolve(FIXTURE, 'payload.bin'));
const buf = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer;

/** Deep equality with Object.is on numbers, so -0 and every bit of each double must match. */
function assertBitEqual(a: unknown, b: unknown, path = '$'): void {
  if (typeof a === 'number' || typeof b === 'number') {
    assert.ok(Object.is(a, b), `${path}: ${String(a)} vs ${String(b)}`);
  } else if (Array.isArray(a) || Array.isArray(b)) {
    assert.ok(Array.isArray(a) && Array.isArray(b), path);
    assert.equal(a.length, b.length, `${path}: length`);
    a.forEach((x, i) => assertBitEqual(x, (b as unknown[])[i], `${path}[${i}]`));
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `${path}: keys`);
    for (const k of Object.keys(a)) {
      assertBitEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`);
    }
  } else {
    assert.equal(a, b, path);
  }
}

describe('CGSBIN01 binary payloads', () => {
  it('decodes the Rust-encoded fixture to exactly the JSON tree, bit for bit', () => {
    const decoded = decodeBinaryPayload(buf) as Record<string, unknown>;
    assertBitEqual(decoded, JSON.parse(json));
    assert.equal((decoded.values as unknown[])[5], null);
    assert.ok(Object.is((decoded.neg_zero as number[])[0], -0));
  });

  it('readPayload takes binary or JSON by Content-Type and both give the same spectrum', async () => {
    const fromBin = await readPayload(new Response(buf, { headers: { 'content-type': BINARY_MIME } }));
    const fromJson = await readPayload(new Response(json, { headers: { 'content-type': 'application/json' } }));
    assertBitEqual(fromBin, fromJson);
  });

  it('rejects truncated or foreign bodies', () => {
    assert.throws(() => decodeBinaryPayload(new TextEncoder().encode('{"a":1}').buffer as ArrayBuffer));
    assert.throws(() => decodeBinaryPayload(buf.slice(0, buf.byteLength - 8)), /overruns/);
  });
});
