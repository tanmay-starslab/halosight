import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { BINARY_MIME, decodeBinaryPayload, isNumericArray, readPayload } from '../binaryPayload';

// Golden pair written by the Rust encoder test (crates/cgs-server/src/binary_payload.rs).
const FIXTURE = resolve(process.cwd(), '../crates/cgs-server/tests/fixtures/binary_payload');
const json = readFileSync(resolve(FIXTURE, 'payload.json'), 'utf8');
const bin = readFileSync(resolve(FIXTURE, 'payload.bin'));
const buf = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer;

function isTypedFloatArray(v: unknown): v is Float32Array | Float64Array {
  return v instanceof Float32Array || v instanceof Float64Array;
}

/**
 * Deep equality with Object.is on numbers, so -0 and every bit of each double must match.
 * TypedArray NaN entries match JSON `null` entries.
 */
function assertBitEqual(a: unknown, b: unknown, path = '$'): void {
  if (typeof a === 'number' && Number.isNaN(a) && b === null) {
    return;
  }
  if (typeof a === 'number' || typeof b === 'number') {
    assert.ok(Object.is(a, b), `${path}: ${String(a)} vs ${String(b)}`);
  } else if (isTypedFloatArray(a) && Array.isArray(b)) {
    assert.equal(a.length, b.length, `${path}: length`);
    for (let i = 0; i < a.length; i++) {
      assertBitEqual(a[i], b[i], `${path}[${i}]`);
    }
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
  it('decodes the Rust-encoded fixture into zero-copy typed arrays matching JSON bit for bit', () => {
    const decoded = decodeBinaryPayload(buf) as Record<string, unknown>;
    assertBitEqual(decoded, JSON.parse(json));

    const values = decoded.values as Float32Array;
    assert.ok(values instanceof Float32Array);
    assert.equal(values.buffer, buf, 'f32 block should be a zero-copy view into the response buffer');
    assert.ok(Number.isNaN(values[5]), 'JSON null travels as NaN in Float32Array');

    const spectra = decoded.spectra as Record<string, Record<string, unknown>>;
    const flux = spectra['OVI 1032'].flux as Float64Array;
    assert.ok(flux instanceof Float64Array);
    assert.equal(flux.buffer, buf, 'f64 block should be a zero-copy view into the response buffer');

    const negZero = decoded.neg_zero as Float32Array;
    assert.ok(negZero instanceof Float32Array);
    assert.ok(Object.is(negZero[0], -0));

    // Short, integer, mixed, and all-null arrays remain plain JS arrays.
    assert.ok(Array.isArray(decoded.origin_kpc));
    assert.ok(Array.isArray(decoded.counts));
    assert.ok(Array.isArray(decoded.mixed));
    assert.ok(Array.isArray(decoded.all_null));
    assert.ok(isNumericArray(values));
    assert.ok(isNumericArray(flux));
    assert.ok(isNumericArray(decoded.counts));
    assert.ok(!isNumericArray(null));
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
