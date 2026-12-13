import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

/* The hosted star WebPs keep RGB under alpha = 0 (hosted gzip copies are absent for some suites). A 2D canvas
   premultiplies that RGB to 0, which showed 388544 as a hard ring with a black centre. The WebGL readback is lossless, so
   getDecodeGL must stay usable in workers (no `document`) and on software GL, exactly like the Atlas viewer. */
describe('vizload lossless WebP decode', () => {
  const src = readFileSync(resolve(process.cwd(), '..', 'portals/shared/js/vizload.js'), 'utf8');
  const body = src.slice(src.indexOf('function getDecodeGL'), src.indexOf('export async function imageData'));
  it('getDecodeGL does not bail out without a document', () => {
    assert.ok(body.length > 100);
    assert.doesNotMatch(body, /typeof document === "undefined"\) return null/);
  });
  it('getDecodeGL does not reject software GL', () => {
    assert.doesNotMatch(body, /SwiftShader|llvmpipe/);
  });
});
