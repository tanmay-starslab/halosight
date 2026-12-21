import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AskChatDrawer,
  MAX_ASSISTANT_MESSAGE_CHARS,
  MAX_LOG_MESSAGES,
  MAX_REMOTE_RESPONSE_BYTES,
  appendMarkdownParagraph,
  parseSseChatPayload,
  readChatResponsePayload,
  safeSerializeToolResult,
  type AskStudioContext,
} from '../AskChatDrawer';
import {
  auditToolArgs,
  createAskAgentHandlers,
  type AskAgentDispatcherHost,
} from '../../lib/askAgentDispatcher';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';

const SAMPLE_CTX: AskStudioContext = {
  scale: 'CGM',
  galaxyName: 'Subhalo 488530',
  suite: 'TNG50-1',
  redshift: 0,
  bKpc: 69,
  activeTab: 'spectra',
  topIons: [{ name: 'OVI', logN: 14.3 }],
};

const flushMicrotasks = async (turns = 12): Promise<void> => {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
};

function makeChunkedResponse(
  chunks: string[],
  contentType = 'text/event-stream; charset=utf-8',
): { res: Response; cancelled: () => boolean } {
  const encoder = new TextEncoder();
  let wasCancelled = false;
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
      } else {
        controller.close();
      }
    },
    cancel() {
      wasCancelled = true;
    },
  });
  return {
    res: new Response(stream, {
      status: 200,
      headers: { 'Content-Type': contentType },
    }),
    cancelled: () => wasCancelled,
  };
}

function makeDispatcherHost() {
  const presets: string[] = [];
  const entries = [
    { id: 'face_b050_a000', orientation: 'face-on', b_kpc: 50, logN: { OVI: 14.5 }, ions: { OVI: { n_comp: 2 } } },
  ];
  const host = {
    spectra: {
      el: {},
      getActiveAnalysisCatalogEntries: () => entries,
      hasHostedSightline: (sid: string) => entries.some((e) => e.id === sid),
      selectHostedSightline: ({ sid }: { sid?: string }) => {
        if (sid && entries.some((e) => e.id === sid)) store.selectSightline(sid);
      },
    },
    viewport: {
      setCameraPreset: (preset: string) => {
        presets.push(preset);
      },
    },
    getActiveRightTab: () => 'spectra',
    setActiveRightTab: () => {},
    showToast: () => {},
  } as unknown as AskAgentDispatcherHost;
  return { host, presets };
}

describe('AskChatDrawer SSE & JSON frame resilience and size capping', () => {
  it('parses chat.rs SSE frames split across UTF-8 chunks and ignores malformed frames', () => {
    const encoder = new TextEncoder();
    const full = [
      ': keep-alive heartbeat',
      'event: message_start',
      'data: {"model":"claude-sonnet","mode":"direct"}',
      '',
      'event: content_block',
      'data: {not-valid-json',
      '',
      'event: content_block',
      'data: {"index":0,"block":{"type":"text","text":"O VI log N = 14.3 cm⁻² (M☉)"}}',
      '',
      'event: message_stop',
      'data: {"stop_reason":"end_turn","quota":{"client_daily_used":2,"client_daily_limit":10}}',
      '',
      'data: [DONE]',
      '',
    ].join('\r\n');
    const bytes = encoder.encode(full);
    // Split intentionally inside multi-byte UTF-8 sequences and CRLF boundaries.
    const parts: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 7) {
      parts.push(bytes.slice(i, i + 7));
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const p of parts) controller.enqueue(p);
        controller.close();
      },
    });
    const res = new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });

    return readChatResponsePayload(res).then((parsed) => {
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;
      const payload = parsed.payload as {
        content: Array<{ type: string; text: string }>;
        stop_reason: string;
        quota: { client_daily_used: number; client_daily_limit: number };
      };
      assert.equal(payload.stop_reason, 'end_turn');
      assert.equal(payload.content.length, 1);
      assert.equal(payload.content[0].text, 'O VI log N = 14.3 cm⁻² (M☉)');
      assert.deepEqual(payload.quota, { client_daily_used: 2, client_daily_limit: 10 });
    });
  });

  it('handles content_block_delta, error events, and garbage SSE payloads without throwing', () => {
    const deltaRes = parseSseChatPayload(
      [
        'event: content_block_start',
        'data: {"index":0,"content_block":{"type":"text","text":""}}',
        '',
        'event: content_block_delta',
        'data: {"index":0,"delta":{"type":"text_delta","text":"Cool "}}',
        '',
        'event: content_block_delta',
        'data: {"index":0,"delta":{"type":"text_delta","text":"gas"}}',
        '',
        'event: message_stop',
        'data: {"stop_reason":"end_turn"}',
      ].join('\n'),
    );
    assert.equal(deltaRes.ok, true);
    if (deltaRes.ok) {
      const p = deltaRes.payload as { content: Array<{ text: string }>; stop_reason: string };
      assert.equal(p.content[0].text, 'Cool gas');
      assert.equal(p.stop_reason, 'end_turn');
    }

    const errRes = parseSseChatPayload(
      'event: error\ndata: {"detail":"upstream overloaded"}\n\n',
    );
    assert.deepEqual(errRes, { ok: false, error: 'stream_error', detail: 'upstream overloaded' });

    const garbageRes = parseSseChatPayload('event: content_block\ndata: {{{bad\n\n: comment');
    assert.deepEqual(garbageRes, { ok: false, error: 'invalid_json' });

    const chunk1 = 'A'.repeat(20_000);
    const chunk2 = 'B'.repeat(20_000);
    const clampedDeltaRes = parseSseChatPayload(
      [
        'event: content_block_start',
        'data: {"index":0,"content_block":{"type":"text","text":""}}',
        '',
        'event: content_block_delta',
        `data: {"index":0,"delta":{"type":"text_delta","text":"${chunk1}"}}`,
        '',
        'event: content_block_delta',
        `data: {"index":0,"delta":{"type":"text_delta","text":"${chunk2}"}}`,
        '',
        'event: message_stop',
        'data: {"stop_reason":"end_turn"}',
      ].join('\n'),
    );
    assert.equal(clampedDeltaRes.ok, true);
    if (clampedDeltaRes.ok) {
      const p = clampedDeltaRes.payload as { content: Array<{ text: string }>; stop_reason: string };
      assert.equal(p.stop_reason, 'end_turn');
      assert.equal(p.content[0].text.length, MAX_ASSISTANT_MESSAGE_CHARS + 1024);
      assert.ok(p.content[0].text.length > MAX_ASSISTANT_MESSAGE_CHARS);
    }
  });

  it('cancels reader and rejects oversized JSON and SSE responses cleanly', async () => {
    const oversizeSse = makeChunkedResponse([
      `event: content_block\ndata: {"index":0,"block":{"type":"text","text":"${'a'.repeat(1024)}"}}\n\n`,
      'event: message_stop\ndata: {"stop_reason":"end_turn"}\n\n',
    ]);
    const sseResult = await readChatResponsePayload(oversizeSse.res, undefined, 256);
    assert.deepEqual(sseResult, { ok: false, error: 'too_large' });
    assert.equal(oversizeSse.cancelled(), true);

    const oversizeJson = makeChunkedResponse(['{"text":"', 'x'.repeat(2048), '"}'], 'application/json');
    const jsonResult = await readChatResponsePayload(oversizeJson.res, undefined, 512);
    assert.deepEqual(jsonResult, { ok: false, error: 'too_large' });
    assert.equal(oversizeJson.cancelled(), true);

    let headerCancelled = false;
    const headerOnly = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          headerCancelled = true;
        },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(MAX_REMOTE_RESPONSE_BYTES + 1),
        },
      },
    );
    const headerResult = await readChatResponsePayload(headerOnly);
    assert.deepEqual(headerResult, { ok: false, error: 'too_large' });
    assert.equal(headerCancelled, true);
  });

  it('cancels a stalled SSE reader immediately when AbortSignal fires', async () => {
    let streamCancelled = false;
    const stalledStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => {});
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const res = new Response(stalledStream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    const controller = new AbortController();
    const pending = readChatResponsePayload(res, controller.signal);
    await flushMicrotasks();
    controller.abort();
    const result = await pending;
    assert.deepEqual(result, { ok: false, error: 'aborted' });
    assert.equal(streamCancelled, true);
  });

  it('safeSerializeToolResult caps wide objects with thousands of keys into valid truncated JSON', () => {
    const wide: Record<string, number> = { ok: 1 };
    for (let i = 0; i < 4000; i += 1) {
      wide[`column_key_${i}`] = i;
    }
    const serialized = safeSerializeToolResult(wide, 2000);
    assert.ok(serialized.length <= 2000);
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    assert.equal(parsed.truncated, true);
    assert.ok(Object.keys(parsed).length > 2, 'should retain a subset of keys rather than dropping all');
  });

  it('appendMarkdownParagraph caps excessive lines, table rows, and columns in real DOM', async () => {
    await withDom(({ document }) => {
      const container = document.createElement('div');
      const header = `| ${Array.from({ length: 40 }, (_, i) => `c${i}`).join(' | ')} |`;
      const sep = `| ${Array.from({ length: 40 }, () => '---').join(' | ')} |`;
      const rows = Array.from({ length: 260 }, (_, r) =>
        `| ${Array.from({ length: 40 }, (_, c) => `r${r}c${c}`).join(' | ')} |`,
      );
      appendMarkdownParagraph(container, [header, sep, ...rows].join('\n'));
      const table = container.querySelector('table');
      assert.ok(table);
      assert.equal(table.querySelectorAll('thead th').length, 24);
      assert.equal(table.querySelectorAll('tbody tr').length, 200);

      const lineWrap = document.createElement('div');
      const manyLines = Array.from({ length: 600 }, (_, i) => `line ${i}`).join('\n');
      appendMarkdownParagraph(lineWrap, manyLines);
      assert.match(lineWrap.textContent ?? '', /\[Output truncated at display limit\]/);
    });
  });
});

describe('AskChatDrawer HappyDOM lifecycle, abort cleanup & capping', () => {
  it('aborts in-flight status probe on close() and ignores stale probe resolution after destroy()', async () => {
    await withDom(async ({ document }) => {
      let probeAborted = false;
      let callCount = 0;
      const staleProbe: { resolve?: (res: Response) => void } = {};
      const drawer = new AskChatDrawer({
        getContext: () => SAMPLE_CTX,
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: ((_url: string, init?: RequestInit) => {
          callCount += 1;
          if (callCount === 1) {
            return new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                probeAborted = true;
                reject(new DOMException('Aborted', 'AbortError'));
              });
            });
          }
          // Second probe deliberately ignores AbortSignal so it resolves after destroy().
          return new Promise((resolve) => {
            staleProbe.resolve = resolve;
          });
        }) as typeof fetch,
      });
      document.body.appendChild(drawer.el);
      drawer.open();
      await flushMicrotasks();
      drawer.close();
      assert.equal(probeAborted, true, 'close() must abort an active /api/chat/status probe');

      drawer.open();
      await flushMicrotasks();
      drawer.destroy();
      assert.ok(staleProbe.resolve, 'second probe should be pending before destroy()');
      staleProbe.resolve(
        new Response(JSON.stringify({ enabled: true, client_daily_used: 1, client_daily_limit: 20 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await flushMicrotasks();

      assert.equal(drawer.isOpen(), false);
      assert.equal(drawer.el.isConnected, false);
      const modePill = drawer.el.querySelector('[data-ask-mode]');
      assert.equal(modePill?.getAttribute('data-ask-mode'), 'local');
      assert.equal(modePill?.textContent, 'Local Physics');
      assert.equal(drawer.el.querySelector<HTMLElement>('[data-ask-quota]')?.hidden, true);
    });
  });

  it('clears phase timers and feedback timers on destroy() without throwing or mutating DOM', async () => {
    await withDom(async ({ document, window }) => {
      const scheduled = new Map<unknown, string>();
      const cleared = new Set<unknown>();
      const origSetTimeout = window.setTimeout.bind(window);
      const origClearTimeout = window.clearTimeout.bind(window);
      window.setTimeout = ((fn: Parameters<typeof origSetTimeout>[0], ms?: number, ...args: unknown[]) => {
        const id = origSetTimeout(fn, ms, ...args);
        scheduled.set(id, `${ms}ms ${new Error().stack?.split('\n')[2] ?? ''}`);
        return id;
      }) as typeof window.setTimeout;
      window.clearTimeout = ((id: Parameters<typeof origClearTimeout>[0]) => {
        cleared.add(id);
        return origClearTimeout(id);
      }) as typeof window.clearTimeout;

      const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      Object.defineProperty(globalThis, 'navigator', {
        value: { clipboard: { writeText: async () => {} } },
        configurable: true,
      });

      const drawer = new AskChatDrawer({
        getContext: () => SAMPLE_CTX,
        apiBase: 'http://127.0.0.1:8790',
        fetchImpl: (async (url: string, init?: RequestInit) => {
          if (String(url).includes('/api/chat/status')) {
            return new Response(JSON.stringify({ enabled: true }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }) as typeof fetch,
      });
      document.body.appendChild(drawer.el);
      try {
        drawer.open();
        await flushMicrotasks();
        // Trigger a copy feedback timer via a local message first.
        drawer.close();
        const localDrawer = new AskChatDrawer({ getContext: () => SAMPLE_CTX, apiBase: '' });
        document.body.appendChild(localDrawer.el);
        localDrawer.open();
        await localDrawer.askQuestion('Explain O VI');
        const copyBtn = localDrawer.el.querySelector<HTMLButtonElement>('[data-ask-copy]');
        assert.ok(copyBtn);
        copyBtn.click();
        await flushMicrotasks();

        // Start a hung remote request on drawer so phase timers are armed.
        drawer.open();
        await flushMicrotasks();
        const input = drawer.el.querySelector<HTMLTextAreaElement>('[data-ask-input]');
        const form = drawer.el.querySelector<HTMLFormElement>('form');
        assert.ok(input && form);
        input.value = 'Check O VI';
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await flushMicrotasks();

        drawer.destroy();
        localDrawer.destroy();
        for (const [id, info] of scheduled.entries()) {
          assert.ok(cleared.has(id), `timer ${String(id)} (${info}) should be cleared on destroy()`);
        }
      } finally {
        if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
        window.setTimeout = origSetTimeout;
        window.clearTimeout = origClearTimeout;
      }
    });
  });

  it('releases resize window listeners on window blur and drawer close()', async () => {
    await withDom(({ document, window }) => {
      const removed = new Set<string>();
      const origRemove = window.removeEventListener.bind(window);
      window.removeEventListener = ((type: string, listener: Parameters<typeof origRemove>[1]) => {
        removed.add(type);
        return origRemove(type, listener);
      }) as typeof window.removeEventListener;

      const drawer = new AskChatDrawer({ getContext: () => SAMPLE_CTX, apiBase: '' });
      document.body.appendChild(drawer.el);
      try {
        drawer.open();
        const handle = drawer.el.querySelector<HTMLElement>('[data-resize-handle="ask-width"]');
        assert.ok(handle);
        handle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 900, bubbles: true }));
        assert.ok(handle.classList.contains('is-resizing'));
        window.dispatchEvent(new window.Event('blur'));
        assert.equal(handle.classList.contains('is-resizing'), false);
        assert.ok(removed.has('pointermove'));
        assert.ok(removed.has('pointerup'));
        assert.ok(removed.has('pointercancel'));
        assert.ok(removed.has('blur'));

        removed.clear();
        handle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 900, bubbles: true }));
        assert.ok(handle.classList.contains('is-resizing'));
        drawer.close();
        assert.equal(handle.classList.contains('is-resizing'), false);
        assert.ok(removed.has('pointermove'));
        assert.ok(removed.has('pointerup'));
        assert.ok(removed.has('pointercancel'));
        assert.ok(removed.has('blur'));
      } finally {
        drawer.destroy();
        window.removeEventListener = origRemove;
      }
    });
  });

  it('renders SSE answers, truncates oversized assistant text, falls back on malformed JSON, and caps DOM log size', async () => {
    await withDom(async ({ document }) => {
      let mode: 'sse' | 'huge' | 'huge_sse_delta' | 'badjson' | 'proto_tool' | 'end_proto' | 'array' = 'sse';
      const drawer = new AskChatDrawer({
        getContext: () => SAMPLE_CTX,
        apiBase: 'http://127.0.0.1:8790',
        onToolCall: async () => ({ ok: true }),
        fetchImpl: (async (url: string) => {
          if (String(url).includes('/api/chat/status')) {
            return new Response(
              JSON.stringify({ enabled: true, client_daily_used: null, client_daily_limit: 20 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (mode === 'sse') {
            return makeChunkedResponse([
              'event: message_start\ndata: {}\n\n',
              'event: content_block\ndata: {"index":0,"block":{"type":"text","text":"SSE answer ok"}}\n\n',
              'event: message_stop\ndata: {"stop_reason":"end_turn","quota":{"client_daily_used":1,"client_daily_limit":20}}\n\n',
            ]).res;
          }
          if (mode === 'huge') {
            return new Response(
              JSON.stringify({
                stop_reason: 'end_turn',
                content: [{ type: 'text', text: 'Z'.repeat(MAX_ASSISTANT_MESSAGE_CHARS + 5000) }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (mode === 'huge_sse_delta') {
            const half = Math.ceil((MAX_ASSISTANT_MESSAGE_CHARS + 5000) / 2);
            return makeChunkedResponse([
              'event: content_block_start\ndata: {"index":0,"content_block":{"type":"text","text":""}}\n\n',
              `event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"${'Y'.repeat(half)}"}}\n\n`,
              `event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"${'Y'.repeat(half)}"}}\n\n`,
              'event: message_stop\ndata: {"stop_reason":"end_turn","quota":{"client_daily_used":2,"client_daily_limit":20}}\n\n',
            ]).res;
          }
          if (mode === 'badjson') {
            return new Response('{corrupt', { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (mode === 'array') {
            return new Response('[1,2,3]', { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          if (mode === 'proto_tool') {
            mode = 'end_proto';
            return new Response(
              JSON.stringify({
                stop_reason: 'tool_use',
                content: [{ type: 'tool_use', id: 'tu1', name: 'open_lab', input: { lab: 'toString' } }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'tool done' }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }) as typeof fetch,
      });
      document.body.appendChild(drawer.el);
      try {
        drawer.open();
        await flushMicrotasks();

        await drawer.askQuestion('From SSE');
        assert.match(drawer.el.textContent ?? '', /SSE answer ok/);
        assert.equal(drawer.el.querySelector('[data-ask-quota]')?.textContent, '19/20 today');

        mode = 'huge';
        await drawer.askQuestion('Huge reply');
        assert.match(drawer.el.textContent ?? '', /\[Response truncated at size limit\]/);

        mode = 'huge_sse_delta';
        await drawer.askQuestion('Huge SSE delta reply');
        const assistantMsgs = drawer.el.querySelectorAll('.ask-msg-bot');
        assert.match(assistantMsgs[assistantMsgs.length - 1]?.textContent ?? '', /\[Response truncated at size limit\]/);
        assert.equal(drawer.el.querySelector('[data-ask-quota]')?.textContent, '18/20 today');

        mode = 'badjson';
        await drawer.askQuestion('Bad JSON');
        assert.match(drawer.el.textContent ?? '', /invalid JSON response/);

        mode = 'array';
        await drawer.askQuestion('Array JSON');
        assert.match(drawer.el.textContent ?? '', /invalid JSON response/);

        mode = 'proto_tool';
        await drawer.askQuestion('Prototype lab');
        const toolText = drawer.el.querySelector('.ask-tool-pill')?.textContent ?? '';
        assert.equal(toolText, 'Opened toString');
        assert.ok(!toolText.includes('native code'));

        // Verify DOM bubble cap across many turns.
        for (let i = 0; i < MAX_LOG_MESSAGES; i += 1) {
          mode = 'sse';
          await drawer.askQuestion(`q${i}`);
        }
        assert.equal(drawer.el.querySelectorAll('.ask-msg').length, MAX_LOG_MESSAGES);
      } finally {
        drawer.destroy();
      }
    });
  });

  it('rejects null/non-object tool payloads, prototype keys, and non-finite filters in askAgentDispatcher', async () => {
    assert.deepEqual(auditToolArgs(null as unknown as Record<string, unknown>, { applied: ['id'] }), {
      ignored: [],
      unsupported: [],
    });

    const { host, presets } = makeDispatcherHost();
    const { handleAskToolCall } = createAskAgentHandlers(host);

    const badInput = await handleAskToolCall('set_instrument', 'oops' as unknown as Record<string, unknown>);
    assert.equal(badInput.ok, false);

    const protoShow = await handleAskToolCall('show_3d', { emission_line: 'toString', preset: 'constructor' });
    assert.equal(protoShow.ok, true);
    assert.equal(presets.length, 0);
    assert.match(String(protoShow.emission_line_note ?? ''), /Unknown emission line/);

    const badQueryType = await handleAskToolCall('search_sightlines', { query: 'OVI' });
    assert.equal(badQueryType.ok, false);

    const badRange = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', b_kpc: [150, 50] } });
    assert.equal(badRange.ok, false);

    for (const badBounds of [
      [null, 100],
      ['', 100],
      [false, true],
      ['10', '100'],
      [Number.NaN, 100],
    ]) {
      const coercedRange = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', b_kpc: badBounds } });
      assert.equal(coercedRange.ok, false);
    }

    const validRange = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', b_kpc: [0, 100] } });
    assert.equal(validRange.ok, true);

    const nanFilter = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', logN_min: Number.NaN } });
    assert.equal(nanFilter.ok, false);

    const protoIon = await handleAskToolCall('search_sightlines', { query: { ion: 'constructor', n_min: 1 } });
    assert.equal(protoIon.ok, false);

    const nanGalaxy = await handleAskToolCall('list_galaxies', { logMstar_min: Number.POSITIVE_INFINITY });
    assert.equal(nanGalaxy.ok, false);

    const longQuery = await handleAskToolCall('list_galaxies', { query: `${'tng '.repeat(500)}`, limit: 2 });
    assert.equal(longQuery.ok, true);
  });
});
