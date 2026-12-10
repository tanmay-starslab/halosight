import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AskChatDrawer,
  REMOTE_REQUEST_BYTES,
  fitRemoteMessages,
  isRemoteSizeError,
  safeSerializeToolResult,
  type RemoteMessage,
} from '../AskChatDrawer';

const SERVER_MAX_BYTES = 49_152; // crates/cgs-server/src/chat.rs max_bytes
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

/** A tool-heavy past turn: question, tool_use, ~7 kB result with quotes and non-ASCII, answer. */
function pastTurn(i: number): RemoteMessage[] {
  const result = safeSerializeToolResult({ ok: true, rows: Array.from({ length: 400 }, (_, k) => ({ name: `M☉ Å row ${i}.${k}` })) });
  return [
    { role: 'user', content: `question ${i}` },
    { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'list_galaxies', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: result }] },
    { role: 'assistant', content: `answer ${i}` },
  ];
}

describe('safeSerializeToolResult', () => {
  it('truncates structurally to valid JSON marked truncated', () => {
    const json = safeSerializeToolResult({ ok: true, rows: Array(500).fill({ a: 'x'.repeat(40) }) });
    assert.ok(json.length <= 7800);
    const parsed = JSON.parse(json) as { ok: boolean; truncated: boolean; rows: unknown[] };
    assert.equal(parsed.truncated, true);
    assert.equal(parsed.ok, true);
    assert.ok(parsed.rows.length > 0 && parsed.rows.length < 500);
  });

  it('handles one huge string and a top-level array', () => {
    const one = JSON.parse(safeSerializeToolResult({ ok: true, text: 'é"'.repeat(20000) }));
    assert.equal(one.truncated, true);
    const arr = JSON.parse(safeSerializeToolResult(Array(2000).fill('row')));
    assert.equal(arr.truncated, true);
    assert.ok(Array.isArray(arr.value));
  });

  it('leaves small results unchanged', () => {
    assert.equal(safeSerializeToolResult({ ok: true, n: 1 }), '{"ok":true,"n":1}');
  });
});

describe('fitRemoteMessages', () => {
  it('drops the oldest whole turns until the request fits', () => {
    const history = Array.from({ length: 8 }, (_, i) => pastTurn(i)).flat();
    const msgs: RemoteMessage[] = [...history, { role: 'user', content: 'now' }];
    assert.ok(bytes(msgs) > SERVER_MAX_BYTES);
    const fitted = fitRemoteMessages(msgs);
    assert.ok(bytes(fitted) <= REMOTE_REQUEST_BYTES);
    assert.equal(fitted[0].role, 'user');
    assert.equal(typeof fitted[0].content, 'string');
    assert.deepEqual(fitted[fitted.length - 1], { role: 'user', content: 'now' });
  });

  it('stubs tool results of the current turn when no history is left to drop', () => {
    const big = safeSerializeToolResult({ ok: true, rows: Array(400).fill({ name: 'M☉ "quoted" Å' }) });
    const msgs: RemoteMessage[] = [{ role: 'user', content: 'q' }];
    for (let r = 0; r < 3; r++) {
      const ids = [0, 1, 2].map((k) => `r${r}k${k}`);
      msgs.push({ role: 'assistant', content: ids.map((id) => ({ type: 'tool_use' as const, id, name: 'list_galaxies', input: {} })) });
      msgs.push({ role: 'user', content: ids.map((id) => ({ type: 'tool_result' as const, tool_use_id: id, content: big })) });
    }
    assert.ok(bytes(msgs) > SERVER_MAX_BYTES);
    const fitted = fitRemoteMessages(msgs);
    assert.ok(bytes(fitted) <= REMOTE_REQUEST_BYTES);
    assert.equal(fitted.length, msgs.length, 'tool pairs must stay');
    const last = fitted[fitted.length - 1].content as Array<{ content: string }>;
    assert.equal(last[2].content, big, 'the newest result is kept when it fits');
    assert.equal(JSON.parse((fitted[2].content as Array<{ content: string }>)[0].content).truncated, true);
    assert.equal((msgs[2].content as Array<{ content: string }>)[0].content, big, 'input is not mutated');
  });

  it('recognises only the server size errors', () => {
    assert.ok(isRemoteSizeError(422, 'messages exceed 49152 bytes'));
    assert.ok(isRemoteSizeError(422, 'at most 40 messages'));
    assert.ok(!isRemoteSizeError(422, 'messages[0]: content must be a string'));
    assert.ok(!isRemoteSizeError(400, 'messages exceed 49152 bytes'));
  });
});

/** Drive the real tool loop with a fake server; queryRemoteEndpoint needs no DOM. */
function makeDrawer(
  fetchImpl: typeof fetch,
  onToolCall: (n: string, i: Record<string, unknown>) => Promise<Record<string, unknown>>,
) {
  (globalThis as Record<string, unknown>).window ??= globalThis;
  const d = Object.create(AskChatDrawer.prototype) as Record<string, unknown>;
  Object.assign(d, {
    apiBase: '',
    remoteAvailable: true,
    remoteHistory: [] as RemoteMessage[],
    fetchImpl,
    onToolCall,
    setLoadingPhase: () => {},
    refreshContextBanner: () => ({}),
    applyQuotaPayload: () => {},
    syncModeIndicator: () => {},
  });
  const ask = (q: string) =>
    (d.queryRemoteEndpoint as (q: string, c: unknown, s: AbortSignal) => Promise<Record<string, unknown>>).call(
      d,
      q,
      { scale: 'CGM', galaxyName: 'g', suite: 'TNG50', redshift: 0, bKpc: 50, activeTab: 'spectra', topIons: [] },
      new AbortController().signal,
    );
  return { d, ask };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('AskChatDrawer remote tool loop', () => {
  it('keeps every request under the server byte cap across tool-heavy rounds', async () => {
    const sizes: number[] = [];
    let calls = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const { messages } = JSON.parse(String(init.body)) as { messages: RemoteMessage[] };
      sizes.push(bytes(messages));
      calls += 1;
      if (calls % 3 !== 0) {
        const ids = [0, 1, 2].map((k) => `c${calls}k${k}`);
        return json(200, {
          stop_reason: 'tool_use',
          content: ids.map((id) => ({ type: 'tool_use', id, name: 'list_galaxies', input: {} })),
        });
      }
      return json(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] });
    }) as typeof fetch;
    const payload = { ok: true, rows: Array(300).fill({ name: 'M☉ "row" Å' }) };
    const { d, ask } = makeDrawer(fetchImpl, async () => payload);
    for (let turn = 0; turn < 4; turn++) {
      const out = await ask(`question ${turn}`);
      assert.equal(out.kind, 'ok', JSON.stringify(out));
      d.remoteHistory = out.nextHistory;
    }
    assert.equal(sizes.length, 12);
    assert.ok(Math.max(...sizes) > 30_000, 'the scenario must actually be tool-heavy');
    for (const s of sizes) assert.ok(s <= SERVER_MAX_BYTES, `request of ${s} bytes`);
  });

  it('after a size error resends only the current turn, once', async () => {
    const bodies: RemoteMessage[][] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push((JSON.parse(String(init.body)) as { messages: RemoteMessage[] }).messages);
      return bodies.length === 1
        ? json(422, { detail: 'messages exceed 49152 bytes' })
        : json(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] });
    }) as typeof fetch;
    const { d, ask } = makeDrawer(fetchImpl, async () => ({ ok: true }));
    d.remoteHistory = pastTurn(1);
    const out = await ask('fresh question');
    assert.equal(out.kind, 'ok');
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].length, 1);
    assert.match(String(bodies[1][0].content), /fresh question$/);
    assert.deepEqual(d.remoteHistory, []);
  });

  it('does not retry a size error it cannot fix', async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      return json(422, { detail: 'messages exceed 49152 bytes' });
    }) as unknown as typeof fetch;
    const { ask } = makeDrawer(fetchImpl, async () => ({ ok: true }));
    const out = await ask('q');
    assert.equal(out.kind, 'error');
    assert.equal(n, 1);
  });
});

describe('safeSerializeToolResult references', () => {
  it('serialises a shared object twice instead of calling it circular', () => {
    const shared = { a: 1 };
    assert.equal(safeSerializeToolResult({ x: shared, y: [shared] }), '{"x":{"a":1},"y":[{"a":1}]}');
  });
});
