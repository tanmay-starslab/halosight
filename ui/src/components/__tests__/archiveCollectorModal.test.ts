import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  computeCircularMeanRaDeg,
  readJsonResponse,
  wrapRaDeltaDeg,
} from '../ArchiveCollectorModal';

describe('ArchiveCollectorModal Wave-72G hardening', () => {
  it('readJsonResponse parses valid JSON 2xx payloads', async () => {
    const resp = new Response(JSON.stringify({ ok: true, row_count: 5 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await readJsonResponse<{ ok: boolean; row_count: number }>(resp);
    assert.deepEqual(data, { ok: true, row_count: 5 });
  });

  it('readJsonResponse surfaces JSON API error messages on 4xx/5xx', async () => {
    const resp = new Response(JSON.stringify({ error: 'ADQL DROP blocked' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
    await assert.rejects(() => readJsonResponse(resp), /ADQL DROP blocked/);
  });

  it('readJsonResponse surfaces plain-text / HTML error bodies instead of raw SyntaxError', async () => {
    const html502 = new Response('<html><body>502 Bad Gateway</body></html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    });
    await assert.rejects(() => readJsonResponse(html502), /502 Bad Gateway/);

    const empty504 = new Response('', { status: 504 });
    await assert.rejects(() => readJsonResponse(empty504), /HTTP 504/);

    const nonJson200 = new Response('<html>Maintenance</html>', { status: 200 });
    await assert.rejects(
      () => readJsonResponse(nonJson200),
      /Expected JSON response from archive API \(HTTP 200\)/,
    );
  });

  it('computeCircularMeanRaDeg and wrapRaDeltaDeg handle RA = 0/360 wraparound accurately', () => {
    const mean = computeCircularMeanRaDeg([359.8, 0.2]);
    const distFromZero = Math.min(mean, 360 - mean);
    assert.ok(distFromZero < 1e-6, `Expected circular mean near 0/360, got ${mean}`);

    assert.ok(Math.abs(wrapRaDeltaDeg(359.8, 0.0) - -0.2) < 1e-6);
    assert.ok(Math.abs(wrapRaDeltaDeg(0.2, 359.9) - 0.3) < 1e-6);
    assert.ok(Math.abs(wrapRaDeltaDeg(142.25, 142.15) - 0.1) < 1e-6);
  });

  it('clears lastIngest on every query/preset/cache transition and avoids raw resp.json()', () => {
    const srcPath = resolve(process.cwd(), 'src/components/ArchiveCollectorModal.ts');
    const src = readFileSync(srcPath, 'utf8');
    assert.ok(!/await\s+resp\.json\s*\(/.test(src), 'Found raw await resp.json() call');
    const clearMatches = src.match(/this\.lastIngest\s*=\s*null;/g) ?? [];
    assert.ok(
      clearMatches.length >= 5,
      `Expected at least 5 this.lastIngest = null clears, found ${clearMatches.length}`,
    );
    assert.ok(src.includes('xm.truncated'));
    assert.ok(src.includes('total_matched_pairs'));
  });
});
