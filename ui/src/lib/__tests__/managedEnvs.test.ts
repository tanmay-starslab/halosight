import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cancelEnvOp,
  envFailure,
  envsUvAvailable,
  fetchEnvs,
  followEnvOp,
  formatBytes,
  primaryEnvAction,
  startEnvAction,
  type EnvOpProgress,
} from '../managedEnvs';

const ndjson = (chunks: string[]) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch));
        c.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
  );

describe('managed environments client', () => {
  it('shows the saved failure reason after a reload, and the session one first', () => {
    const saved = { last_error: { error: 'git-lfs was not found', op: 'install', at_ms: 1 } };
    assert.equal(envFailure(saved)?.error, 'git-lfs was not found');
    assert.equal(envFailure(saved, { error: 'now', log: ['x'] })?.error, 'now');
    assert.equal(envFailure({ last_error: null }), undefined);
    assert.equal(envFailure({}), undefined);
  });

  it('allows installs when uv is present or the pinned uv will be fetched', () => {
    assert.equal(envsUvAvailable({ uv: '/usr/local/bin/uv', uv_bootstrap: null }), true);
    assert.equal(envsUvAvailable({ uv: null, uv_bootstrap: '0.12.19' }), true);
    assert.equal(envsUvAvailable({ uv: null, uv_bootstrap: null }), false);
    assert.equal(envsUvAvailable({ uv: null }), false, 'older servers omit uv_bootstrap');
  });

  it('sends only the group and action and reports server refusals', async () => {
    const calls: { url: string; method?: string; body?: unknown }[] = [];
    const ok = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body });
      return new Response(JSON.stringify({ op_id: '0123456789abcdef' }), { status: 202 });
    }) as typeof fetch;
    assert.deepEqual(await startEnvAction('cgm', 'install', { apiBase: 'http://h', fetchImpl: ok }), {
      opId: '0123456789abcdef',
      freedBytes: undefined,
    });
    assert.deepEqual(calls, [{ url: 'http://h/api/envs/cgm/install', method: 'POST', body: undefined }]);

    const offline = (async () =>
      new Response(JSON.stringify({ error: 'Offline: cannot reach https://pypi.org/simple/' }), { status: 503 })) as typeof fetch;
    const r = await startEnvAction('cgm', 'update', { apiBase: '', fetchImpl: offline });
    assert.match(r.error ?? '', /Offline/);

    const gone = (async () => new Response('nope', { status: 404 })) as typeof fetch;
    assert.equal(await cancelEnvOp('0123456789abcdef', { apiBase: '', fetchImpl: gone }), 'HTTP 404');
    await assert.rejects(fetchEnvs(true, { apiBase: '', fetchImpl: gone }), /HTTP 404/);
  });

  it('follows phases and log lines across chunk boundaries until the done frame', async () => {
    const stream = (async (url: string) => {
      assert.equal(url, '/api/envs/ops/0123456789abcdef/events');
      return ndjson([
        '{"t":"start","group":"cgm"}\n{"t":"phase","phase":"python","step":1,"of":4}\n',
        '{"t":"log","line":"Resolved 133 pack',
        'ages"}\n{"t":"phase","phase":"sync","step":2,"of":4}\nnot json\n',
        '{"t":"done","ok":false,"cancelled":true,"error":"Cancelled"}',
      ]);
    }) as typeof fetch;
    const seen: EnvOpProgress[] = [];
    const res = await followEnvOp('0123456789abcdef', (p) => seen.push(p), { apiBase: '', fetchImpl: stream });
    assert.deepEqual(res, { ok: false, cancelled: true, error: 'Cancelled' });
    assert.deepEqual(seen, [
      { phase: 'python', step: 1, of: 4, line: null },
      { phase: 'python', step: 1, of: 4, line: 'Resolved 133 packages' },
      { phase: 'sync', step: 2, of: 4, line: 'Resolved 133 packages' },
    ]);

    const cut = (async () => ndjson(['{"t":"phase","phase":"sync","step":2,"of":4}\n'])) as typeof fetch;
    const r2 = await followEnvOp('0123456789abcdef', () => {}, { apiBase: '', fetchImpl: cut });
    assert.equal(r2.ok, false);
    assert.match(r2.error ?? '', /ended early/);
  });

  it('offers one primary action per state and formats sizes', () => {
    assert.equal(primaryEnvAction({ state: 'absent' }), 'install');
    assert.equal(primaryEnvAction({ state: 'update-available' }), 'update');
    assert.equal(primaryEnvAction({ state: 'broken' }), 'repair');
    assert.equal(primaryEnvAction({ state: 'ready' }), null);
    assert.equal(primaryEnvAction({ state: 'installing' }), null);
    assert.equal(formatBytes(null), '');
    assert.equal(formatBytes(512), '1 KB');
    assert.equal(formatBytes(350 * 1024 * 1024), '350 MB');
    assert.equal(formatBytes(1.5 * 1024 ** 3), '1.5 GB');
  });
});
