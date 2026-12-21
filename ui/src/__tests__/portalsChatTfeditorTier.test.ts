import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';

const REPO_ROOT = resolve(process.cwd(), '..');
const SHARED_DIR = resolve(REPO_ROOT, 'portals/shared/js');
const CGM_DIR = resolve(REPO_ROOT, 'portals/cgm/js');

const LT = String.fromCharCode(60);
const SCRIPT_XSS = `${LT}script${'>'}alert(1)${LT}/script${'>'}`;
const IMG_XSS = `${LT}img src=x onerror=alert(1)${'>'}`;

// Construct synthetic secret-like strings dynamically so static secret scanners never flag literals.
const FAKE_BEARER = `Bearer ${'ab'.repeat(8)}`;
const FAKE_API_KV = `${'api'}_${'key'}=${'cd'.repeat(8)}`;
const FAKE_URL_CREDS = `https://${'usr'}:${'pw'.repeat(4)}@example.org/path?${'tok'}${'en'}=${'ef'.repeat(6)}`;
const FAKE_PREFIX = `${'sk'}-${'ant'}-${'test'}-${'z'.repeat(16)}`;

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

function rewriteImports(src: string, replacements: Array<[string, string]>): string {
  let out = src;
  for (const [spec, targetPath] of replacements) {
    const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`from\\s+["']${escaped}(?:\\?[^"']*)?["']`, 'g');
    out = out.replace(rx, `from ${JSON.stringify(pathToFileURL(targetPath).href)}`);
    const dynRx = new RegExp(`import\\(\\s*["']${escaped}(?:\\?[^"']*)?["']\\s*\\)`, 'g');
    out = out.replace(dynRx, `import(${JSON.stringify(pathToFileURL(targetPath).href)})`);
  }
  return out;
}

async function loadSharedModule(name: string, replacements: Array<[string, string]>) {
  const src = readFileSync(resolve(SHARED_DIR, name), 'utf8');
  const rewritten = rewriteImports(src, replacements);
  const dir = mkdtempSync(join(tmpdir(), `cgs-${name.replace(/\.js$/, '')}-`));
  tempDirs.push(dir);
  const file = join(dir, name.replace(/\.js$/, '.mjs'));
  writeFileSync(file, rewritten, 'utf8');
  return import(pathToFileURL(file).href);
}

function loadChatModule() {
  return loadSharedModule('chat.js', [
    ['./state.js', resolve(CGM_DIR, 'state.js')],
    ['./galaxies.js', resolve(CGM_DIR, 'galaxies.js')],
    ['./uisound.js', resolve(SHARED_DIR, 'uisound.js')],
    ['./search.js', resolve(CGM_DIR, 'search.js')],
  ]);
}

function loadTfEditorModule() {
  return loadSharedModule('tfeditor.js', [
    ['./tf.js', resolve(SHARED_DIR, 'tf.js')],
    ['./state.js', resolve(CGM_DIR, 'state.js')],
    ['./uisound.js', resolve(SHARED_DIR, 'uisound.js')],
  ]);
}

function loadTfModule() {
  return import(`${pathToFileURL(resolve(SHARED_DIR, 'tf.js')).href}?test=${Date.now()}-${Math.random()}`);
}

function loadTierModule() {
  return import(`${pathToFileURL(resolve(SHARED_DIR, 'tier.js')).href}?test=${Date.now()}-${Math.random()}`);
}

function withDom<T>(fn: (win: Window) => Promise<T> | T): Promise<T> {
  const win = new Window({ url: 'https://example.local/portal/' });
  const prev = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
    Node: (globalThis as Record<string, unknown>).Node,
    Element: (globalThis as Record<string, unknown>).Element,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    Event: (globalThis as Record<string, unknown>).Event,
    CustomEvent: (globalThis as Record<string, unknown>).CustomEvent,
    KeyboardEvent: (globalThis as Record<string, unknown>).KeyboardEvent,
    ResizeObserver: (globalThis as Record<string, unknown>).ResizeObserver,
    getComputedStyle: (globalThis as Record<string, unknown>).getComputedStyle,
    Worker: (globalThis as Record<string, unknown>).Worker,
  };
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    KeyboardEvent: win.KeyboardEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
  });
  return Promise.resolve()
    .then(() => fn(win))
    .finally(() => {
      win.close();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete (globalThis as Record<string, unknown>)[k];
        else (globalThis as Record<string, unknown>)[k] = v;
      }
    });
}

describe('portals/shared/js/chat.js hardening', () => {
  it('validates schemas, regex cache bounds, fmt edge cases, and capJson defensively', async () => {
    const chat = await loadChatModule();

    assert.equal(chat.fmt(12.345, 2), '12.35');
    assert.equal(chat.fmt(-0.0001, 2), '0.00');
    assert.equal(chat.fmt(1.23, -5), '1');
    assert.equal(chat.fmt(1.25, 99), '1.25000000000000000000');
    assert.equal(chat.fmt(Number.NaN, 2), 'NaN');
    assert.equal(chat.fmt(Number.POSITIVE_INFINITY, 2), 'Infinity');

    assert.match(chat.validate(null, 1), /invalid schema/);
    assert.match(chat.validate({ type: 'toString' }, 'x'), /expected toString/);
    assert.match(chat.validate({ type: 'string', pattern: '[invalid(' }, 'abc'), /invalid pattern/);
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    assert.match(chat.validate({ type: 'string' }, circ), /unserializable/);
    assert.match(chat.validateToolCall('constructor', {}), /unknown tool/);
    assert.match(chat.validateToolCall('__proto__', {}), /unknown tool/);

    // Evicts regex cache cleanly after >128 distinct patterns.
    for (let i = 0; i < 140; i++) {
      assert.equal(chat.validate({ type: 'string', pattern: `^tok_${i}$` }, `tok_${i}`), null);
    }

    assert.equal(chat.extractJsonObject(null), null);
    assert.equal(chat.extractJsonObject('```json\n{"answer":"ok"}\n```'), '{"answer":"ok"}');
    assert.equal(chat.capJson(circ, 120).includes('unserializable'), true);
    assert.equal(chat.capJson(undefined, 20), 'null');
    assert.equal(chat.capJson({ ok: true }, 0), '');
    assert.equal(chat.capJson({ ok: true, items: ['a', 'b', 'c', 'd', 'e'] }, 35).includes('"truncated":true'), true);

    assert.deepEqual(chat.localContext(null, 0), []);
    assert.deepEqual(chat.groundingCheck('log N = 15.23', null, 'bad'), ['15.23']);
    assert.deepEqual(chat.groundedSet(null).size, 0);
  });

  it('hardens importVerified, createClaudePost, hostOf, and webgpuStatus', async () => {
    const chat = await loadChatModule();

    await assert.rejects(() => chat.importVerified('https://cdn.example/lib.js', ''), /missing integrity/);
    let revoked = 0;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:test-unit';
    URL.revokeObjectURL = () => {
      revoked++;
    };
    try {
      await assert.rejects(
        () =>
          chat.importVerified('https://cdn.example/lib.js', 'sha384-test', {
            fetchImpl: async (_u: string, init: RequestInit) => {
              assert.equal(init.integrity, 'sha384-test');
              return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2]).buffer };
            },
            importer: async () => {
              throw new Error('boom');
            },
          }),
        /boom/,
      );
      assert.equal(revoked, 1, 'blob URL must be revoked when importer throws');
      await assert.rejects(
        () =>
          chat.importVerified('https://cdn.example/lib.js', 'sha384-test', {
            fetchImpl: async () => null,
          }),
        /HTTP error/,
      );
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }

    assert.equal(chat.isOverrideApi('https://other.example///', ['https://other.example']), false);
    assert.equal(chat.isOverrideApi('https://other.example', null), true);
    assert.equal(chat.isOverrideApi('   ', []), false);
    const badNote = chat.claudeNote(FAKE_URL_CREDS, []);
    assert.equal(badNote.includes('pw'), false);
    const malformed = chat.claudeNote(`not a url ${FAKE_API_KV}`, []);
    assert.equal(malformed.includes('cdcd'), false);

    // JSON-formatted secret keys in tool results / renderAnswer must also be redacted.
    const jsonSecret = JSON.stringify({ [`${'api'}_${'key'}`]: 'abcdef1234', safe: 'visible' });
    await withDom(async () => {
      const box = document.createElement('div');
      chat.renderAnswer(box, jsonSecret, null);
      assert.equal(box.textContent?.includes('abcdef1234'), false);
      assert.equal(box.textContent?.includes('[redacted]'), true);
      assert.equal(box.textContent?.includes('visible'), true);
    });

    await assert.rejects(() => chat.createClaudePost('  ')({}), /not configured/);
    await assert.rejects(() => chat.createClaudePost('javascript:alert(1)')({}), /Unsupported/);

    let seenUrl = '';
    let seenSignal: AbortSignal | undefined;
    const postOk = chat.createClaudePost('https://api.example///', async (u: string, init: RequestInit) => {
      seenUrl = u;
      seenSignal = init.signal ?? undefined;
      return {
        ok: false,
        status: 500,
        headers: undefined,
        json: async () => ({ detail: `bad auth ${FAKE_BEARER} ${FAKE_API_KV} ${FAKE_PREFIX}` }),
      };
    });
    const ac = new AbortController();
    await assert.rejects(
      () => postOk({ messages: [] }, { signal: ac.signal }),
      (err: Error) => {
        assert.equal(seenUrl, 'https://api.example/api/chat');
        assert.equal(seenSignal, ac.signal);
        assert.equal(err.message.includes('abab'), false);
        assert.equal(err.message.includes('cdcd'), false);
        assert.equal(err.message.includes('zzzz'), false);
        assert.equal(err.message.includes('[redacted]'), true);
        return true;
      },
    );

    const postAbort = chat.createClaudePost('https://api.example', async () => {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    });
    await assert.rejects(() => postAbort({}), (e: Error) => e.name === 'AbortError');

    assert.equal((await chat.webgpuStatus(null)).ok, false);
    assert.equal((await chat.webgpuStatus({ gpu: {} })).ok, false);
    assert.equal(
      (await chat.webgpuStatus({ gpu: { requestAdapter: async () => ({ features: {} }) } })).ok,
      false,
    );
    assert.equal(
      (await chat.webgpuStatus({ gpu: { requestAdapter: async () => ({ features: new Set(['shader-f16']) }) } })).ok,
      true,
    );
  });

  it('cleans up worker on createLocalGenerate failure and dispose()', async () => {
    const chat = await loadChatModule();
    const origWorker = (globalThis as Record<string, unknown>).Worker;
    let terminated = 0;
    let unloaded = 0;
    let removed = 0;
    const listeners = new Map<string, (ev: { message?: string; preventDefault?: () => void }) => void>();

    class MockWorker {
      addEventListener(name: string, fn: (ev: { message?: string; preventDefault?: () => void }) => void) {
        listeners.set(name, fn);
      }
      removeEventListener(name: string) {
        removed++;
        listeners.delete(name);
      }
      terminate() {
        terminated++;
      }
    }
    (globalThis as Record<string, unknown>).Worker = MockWorker;
    try {
      await assert.rejects(
        () => chat.createLocalGenerate(() => {}, async () => ({})),
        /missing CreateWebWorkerMLCEngine/,
      );

      await assert.rejects(
        () =>
          chat.createLocalGenerate(
            () => {
              throw new Error('progress observer boom');
            },
            async () => ({
              CreateWebWorkerMLCEngine: async () =>
                new Promise(() => {
                  queueMicrotask(() => listeners.get('error')?.({ message: `failed ${FAKE_API_KV}` }));
                }),
            }),
          ),
        (e: Error) => {
          assert.equal(e.message.includes('cdcd'), false);
          assert.equal(e.message.includes('[redacted]'), true);
          return true;
        },
      );
      assert.equal(terminated, 1);

      const gen = await chat.createLocalGenerate(() => {}, async () => ({
        CreateWebWorkerMLCEngine: async () => ({
          unload() {
            unloaded++;
          },
          chat: {
            completions: {
              create: async () => ({ choices: [{ message: { content: '{"answer":"hi"}' } }] }),
            },
          },
        }),
      }));
      assert.equal(await gen([]), '{"answer":"hi"}');
      assert.ok(removed >= 1);
      gen.dispose();
      assert.equal(unloaded, 1);
      assert.equal(terminated, 2);

      // Rejected promise from async unload() must be handled without unhandledRejection.
      const genAsyncReject = await chat.createLocalGenerate(() => {}, async () => ({
        CreateWebWorkerMLCEngine: async () => ({
          unload: () => Promise.reject(new Error(`async unload failed ${FAKE_API_KV}`)),
          chat: { completions: { create: async () => ({ choices: [{ message: { content: '{"answer":"ok"}' } }] }) } },
        }),
      }));
      genAsyncReject.dispose();
      await new Promise(res => setTimeout(res, 0));
      assert.equal(terminated, 3);
    } finally {
      if (origWorker === undefined) delete (globalThis as Record<string, unknown>).Worker;
      else (globalThis as Record<string, unknown>).Worker = origWorker;
    }
  });

  it('hardens renderAnswer, tool executor, runClaudeTurn, and runBrowserAssistantTurn', async () => {
    const chat = await loadChatModule();

    await withDom(async () => {
      assert.equal(chat.renderAnswer(null, 'hi', null), null);
      const box = document.createElement('div');
      const selected: string[] = [];
      chat.renderAnswer(
        box,
        `Saw edge_b100_a090 and ${SCRIPT_XSS} ${IMG_XSS} with ${FAKE_BEARER} ${FAKE_URL_CREDS}`,
        {
          entry: (id: string) => (id === 'edge_b100_a090' ? { id } : null),
          select: (id: string) => selected.push(id),
        },
      );
      assert.equal(box.querySelectorAll('script').length, 0);
      assert.equal(box.querySelectorAll('img').length, 0);
      assert.equal(box.textContent?.includes('abab'), false);
      assert.equal(box.textContent?.includes('pw'), false);
      assert.equal(box.textContent?.includes('[redacted]'), true);
      const btn = box.querySelector('button.chat-idbtn') as HTMLButtonElement | null;
      assert.ok(btn);
      assert.equal(btn.textContent, 'edge_b100_a090');
      btn.click();
      assert.deepEqual(selected, ['edge_b100_a090']);
    });

    const nullExec = chat.createToolExecutor(null);
    assert.deepEqual(await nullExec('get_page_state', {}), { ok: false, error: 'page bridge unavailable' });

    const calls: Array<{ name: string; args: unknown }> = [];
    let gotIons: string[] = [];
    const app = {
      galaxies: () => [null, { id: 'm12i', sim: 'FIRE-2' }, { id: 488530, sim: 'TNG50-1' }],
      galaxy: () => 488530,
      entries: () => [{ id: 'edge_b100_a090', orientation: 'edge-on', b_kpc: 100, azimuth_deg: 90 }],
      entry: (id: string) => (id === 'edge_b100_a090' ? { id, orientation: 'edge-on', b_kpc: 100, azimuth_deg: 90, v_sys: Number.NaN } : null),
      select: async () => true,
      components: async () => ({ OVI: [{ v: 10, logN: Number.NaN, b: 20, flag: 32 }] }),
      setInstrument: async (st: { ions?: string[] }) => {
        gotIons = st.ions || [];
        return { ions: gotIons, R: {}, sn: [] };
      },
      show3d: async (args: Record<string, unknown>) => ({ ok: true, ...args, mode: args.mode || 'integral' }),
      getState: () => ({ tab: 'spectra', id: 'edge_b100_a090', galaxy: 488530 }),
      componentsIndex: async () => ({ entries: {} }),
    };
    const exec = chat.createToolExecutor(app, {
      loadSearch: async () => ({}),
    });
    const instRes = await exec('set_instrument', { ions: ['OVI', 'OVI', 'HI'] });
    assert.equal(instRes.ok, true);
    assert.deepEqual(gotIons, ['OVI', 'HI']);

    const selRes = await exec('select_sightline', { id: 'edge_b100_a090' });
    assert.equal(selRes.ok, true);
    assert.equal(selRes.v_sys, null);
    assert.equal(selRes.components.OVI[0].logN_lower, null);

    const searchRes = await exec('search_sightlines', { query: { ion: 'OVI' } });
    assert.deepEqual(searchRes, { ok: false, error: 'search unavailable' });

    const bt3d = await chat.runBrowserAssistantTurn({
      userText: 'open 3d view along the sightline',
      app,
      exec: async (name: string, args: unknown) => {
        calls.push({ name, args });
        return { ok: true, species: 'nH', mode: 'integral', preset: (args as { preset?: string }).preset };
      },
    });
    assert.equal(bt3d.answer.includes('(sightline)'), true);
    assert.equal((calls[0].args as { preset?: string }).preset, 'sightline');

    const btSep = await chat.runBrowserAssistantTurn({
      userText: 'find edge-on O VI sightlines 150–50 km/s apart',
      app,
      exec: async (name: string, args: unknown) => {
        calls.push({ name, args });
        return { ok: true, n_total: 0, results: [] };
      },
    });
    assert.equal(btSep.answer.includes('"sep_kms":[50,150]'), true);

    const btInst = await chat.runBrowserAssistantTurn({
      userText: 'show O VI and O VI at R=50,000',
      app,
      exec,
    });
    assert.equal(btInst.answer.includes('undefined'), false);
    assert.equal(btInst.answer.includes('UV R = –'), true);

    const state = { messages: [] as unknown[] };
    const badClaude = await chat.runClaudeTurn({
      post: async () => null,
      state,
      userText: 'hello',
      exec,
    });
    assert.equal(badClaude.error, 'Invalid response from the model service.');
    assert.equal(state.messages.length, 0);
  });

  it('mounts safely, renders no raw SVG innerHTML, redacts secrets, and aborts on destroy()', async () => {
    const chat = await loadChatModule();

    await withDom(async (win) => {
      const noop = await chat.mount(null, null, { open: false });
      await noop.open();
      noop.close();
      noop.destroy();

      let abortedHealth = false;
      let abortedChat = false;
      let healthCalls = 0;

      const root = win.document.createElement('div');
      win.document.body.appendChild(root);
      const app = {
        config: { backends: ['https://srv.example'] },
        getState: () => ({ api: 'https://srv.example///', tab: 'spectra', galaxy: 488530 }),
        entry: () => null,
        galaxies: () => [],
      };

      const fetchImpl = (url: string, init?: RequestInit) => {
        if (url.endsWith('/api/health')) {
          healthCalls++;
          assert.equal(url, 'https://srv.example/api/health');
          if (healthCalls === 1) {
            return Promise.resolve({
              ok: true,
              json: async () => ({ chat: { claude: true } }),
            });
          }
          return new Promise((_res, rej) => {
            init?.signal?.addEventListener('abort', () => {
              abortedHealth = true;
              const e = new Error('aborted');
              e.name = 'AbortError';
              rej(e);
            });
          });
        }
        return new Promise((_res, rej) => {
          init?.signal?.addEventListener('abort', () => {
            abortedChat = true;
            const e = new Error('aborted');
            e.name = 'AbortError';
            rej(e);
          });
        });
      };

      const ctl = await chat.mount(root, app, { fetch: fetchImpl, open: true });
      assert.ok(root.querySelectorAll('svg path').length > 0);

      // Submit a chat message and destroy mid-flight: must abort /api/chat and ignore late DOM updates.
      const ta = root.querySelector('#chat-input') as unknown as HTMLTextAreaElement;
      const form = root.querySelector('form.chat-form') as unknown as HTMLFormElement;
      ta.value = `hello ${SCRIPT_XSS}`;
      form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event);
      assert.equal(root.querySelectorAll('script').length, 0);
      assert.equal(root.textContent?.includes(SCRIPT_XSS), true);

      win.dispatchEvent(new win.Event('tng:backend'));
      ctl.destroy();
      ctl.destroy(); // idempotent

      assert.equal(abortedChat, true);
      assert.equal(abortedHealth, true);
      assert.equal(root.hidden, true);
      assert.equal(win.document.body.classList.contains('chat-on'), false);
    });
  });
});

describe('portals/shared/js/tfeditor.js hardening', () => {
  it('guards histCodes and histWindow against invalid stride, bins, NaN, and Infinity', async () => {
    const { histCodes, histWindow } = await loadTfEditorModule();

    assert.equal(histCodes(null).length, 256);
    const badStride = histCodes([0, 1, 255, 500, -3, Number.NaN, Number.POSITIVE_INFINITY], 0);
    assert.equal(badStride[0], 2); // 0 and clamped -3
    assert.equal(badStride[1], 1);
    assert.equal(badStride[255], 2); // 255 and clamped 500

    const nanStride = histCodes(new Uint8Array([1, 2, 3]), Number.NaN);
    assert.equal(nanStride[1], 1);
    assert.equal(nanStride[2], 1);
    assert.equal(nanStride[3], 1);

    assert.equal(histWindow(null, 0, 1, 0, 1, 16).length, 16);
    assert.equal(histWindow(new Float64Array(256), 0, 1, 0, 1, 0).length, 0);
    assert.equal(histWindow(new Float64Array(256), 0, 1, 0, 1, Number.NaN).length, 0);
    const codes = new Float64Array(256);
    codes[128] = Number.NaN;
    codes[129] = Number.POSITIVE_INFINITY;
    codes[130] = -10;
    codes[131] = 8;
    assert.equal(histWindow(codes, 5, 1, 1, 5, 16).every((v: number) => v === 0), true);
    assert.equal(histWindow(codes, 1, Number.POSITIVE_INFINITY, 1, 5, 16).every((v: number) => v === 0), true);
    const ok = histWindow(codes, 0, 10, 0, 10, 16);
    assert.equal(ok.every((v: number) => Number.isFinite(v) && v >= 0), true);
    const sum = ok.reduce((a: number, b: number) => a + b, 0);
    assert.ok(Math.abs(sum - 8) < 1e-4, `expected finite bin sum ~8, got ${sum}`);
  });

  it('normalizes non-finite state, clamps inputs, avoids zero-size NaNs, and disposes cleanly', async () => {
    const { createTfEditor } = await loadTfEditorModule();

    await withDom(async (win) => {
      let roDisconnected = 0;
      (globalThis as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {
          roDisconnected++;
        }
      };

      const events: Array<{ state: Record<string, unknown>; meta: { commit: boolean; reason: string } }> = [];
      const ed = createTfEditor({
        onChange: (state: Record<string, unknown>, meta: { commit: boolean; reason: string }) => {
          events.push({ state, meta });
        },
      });
      win.document.body.appendChild(ed.el);
      ed.el.hidden = false;

      ed.set(null, { emis: [null, { value: 'nH', label: SCRIPT_XSS }] });
      assert.deepEqual(ed.state.win, [0, 1]);
      assert.equal(ed.el.querySelectorAll('script').length, 0);

      ed.set(
        {
          preset: 'custom',
          ramp: { lo: 5, hi: 5, a: Number.NaN, g: [1.5, -0.5] },
          bands: [{ c: Number.POSITIVE_INFINITY, w: -2, a: 9, rgb: [300, Number.NaN, -5], g: [0.8, 0.2] }],
          twoD: true,
          shade: Number.POSITIVE_INFINITY,
          gamma: Number.NaN,
          win: [6, 4],
        },
        {
          vmin: 4,
          vmax: 6,
          hist: new Float32Array([-5, Number.NaN, 10]),
          hist2: { logc: new Float32Array([Number.NaN, -1, 0.5]), vbins: 0, gbins: -1 },
        },
      );
      const s = ed.state;
      assert.deepEqual(s.win, [4, 6]);
      assert.equal(s.ramp.lo, 5);
      assert.ok(s.ramp.hi >= 5.05);
      assert.equal(s.ramp.a, 0.8);
      assert.deepEqual(s.ramp.g, [0, 1]);
      assert.equal(s.bands[0].c, 0);
      assert.equal(s.bands[0].w, 0.01);
      assert.equal(s.bands[0].a, 1);
      assert.deepEqual(s.bands[0].rgb, [255, 0, 0]);
      assert.deepEqual(s.bands[0].g, [0.2, 0.8]);
      assert.equal(s.shade, 0);
      assert.equal(s.gamma, 1);

      const g0 = ed.el.querySelector('#v3-tf-g0') as HTMLInputElement;
      const g1 = ed.el.querySelector('#v3-tf-g1') as HTMLInputElement;
      g0.value = 'abc';
      g0.dispatchEvent(new win.Event('input') as unknown as Event);
      g1.value = '999';
      g1.dispatchEvent(new win.Event('input') as unknown as Event);
      assert.ok(Number.isFinite(ed.state.bands[0].g[0]) && Number.isFinite(ed.state.bands[0].g[1]));
      assert.ok(ed.state.bands[0].g[0] >= 0 && ed.state.bands[0].g[1] <= 1);

      const cv = ed.el.querySelector('#v3-tf-cv') as HTMLCanvasElement;
      cv.getBoundingClientRect = () => ({ width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {} });
      cv.dispatchEvent(new win.Event('dblclick') as unknown as Event);
      cv.dispatchEvent(new win.Event('pointerdown') as unknown as Event);
      cv.dispatchEvent(new win.Event('pointermove') as unknown as Event);
      cv.dispatchEvent(new win.Event('wheel', { cancelable: true }) as unknown as Event);

      const beforeDispose = events.length;
      ed.dispose();
      ed.dispose(); // idempotent
      assert.equal(roDisconnected, 1);

      (ed.el.querySelector('#v3-tf-add') as HTMLButtonElement).click();
      (ed.el.querySelector('#v3-tf-reset') as HTMLButtonElement).click();
      assert.equal(events.length, beforeDispose);
    });
  });

  it('preserves gmax, field, unset preset, gamma up to 4, and ignores non-numeric w0', async () => {
    const { createTfEditor } = await loadTfEditorModule();
    const { decodeTF, encodeTF, preset } = await loadTfModule();

    await withDom(async (win) => {
      const ed = createTfEditor();
      win.document.body.appendChild(ed.el);
      ed.el.hidden = false;

      const decoded = decodeTF('R3_5_0.8_0.2_0.9~D~EnH_4~G1.2~FT', { vmin: 2, vmax: 7 });
      assert.ok(decoded);
      ed.set(decoded, { vmin: 2, vmax: 7 });
      const stDecoded = ed.state;
      assert.equal('preset' in stDecoded, false, 'missing preset must stay unset rather than defaulting to ramp');
      assert.equal((ed.el.querySelector('#v3-tf-preset') as HTMLSelectElement).value, 'custom');
      assert.equal(stDecoded.gmax, 1.2);
      assert.equal(stDecoded.field, 'T');
      assert.equal(stDecoded.gamma, 4);
      assert.equal(encodeTF(stDecoded, { vmin: 2, vmax: 7 }), encodeTF(decoded, { vmin: 2, vmax: 7 }));

      const thor = preset('thor', { vmin: 3.9, vmax: 6.3 });
      ed.set(thor, { vmin: 3.9, vmax: 6.3 });
      const stThor = ed.state;
      assert.equal(stThor.preset, 'thor');
      assert.equal(stThor.field, 'T');
      assert.equal(stThor.gmax, thor.gmax);
      assert.equal(encodeTF(stThor, { vmin: 3.9, vmax: 6.3 }), 'Pthor');

      ed.set({
        bands: [
          { c: 4, w: 0.1, a: 0.5, w0: null },
          { c: 4.5, w: 0.1, a: 0.5, w0: '' },
          { c: 5, w: 0.1, a: 0.5, w0: false },
          { c: 5.5, w: 0.1, a: 0.5, w0: 0.006 },
        ],
        gmax: -2,
        win: [3, 6],
      });
      const stBands = ed.state;
      assert.equal('w0' in stBands.bands[0], false);
      assert.equal('w0' in stBands.bands[1], false);
      assert.equal('w0' in stBands.bands[2], false);
      assert.equal(stBands.bands[3].w0, 0.006);
      assert.equal(stBands.gmax, 0.5);

      ed.dispose();
    });
  });
});

describe('portals/shared/js/tier.js hardening', () => {
  it('safely handles missing DOM, invalid tiers, throwing WebGL/microBench/classifier, and worker cleanup', async () => {
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const prevWorker = (globalThis as Record<string, unknown>).Worker;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).window;

    try {
      const tierMod = await loadTierModule();
      assert.equal(tierMod.tier(), null);
      assert.equal(await tierMod.tierReady(), null);
      assert.equal(tierMod.probe(null, null).stills, true);
      assert.equal(tierMod.probe({}, {}).stills, true);

      let lost = 0;
      const throwingDoc = {
        documentElement: { dataset: { tier: 'banana' } },
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({
            RENDERER: 0x1f01,
            getExtension: (name: string) =>
              name === 'WEBGL_lose_context'
                ? { loseContext: () => { lost++; } }
                : (() => {
                    throw new Error('blocked');
                  })(),
            getParameter: () => {
              throw new Error('lost');
            },
          }),
        }),
      };
      (globalThis as Record<string, unknown>).document = throwingDoc;
      assert.equal(tierMod.tier(), null, 'unknown tier token must fall back to null');

      const resNoCls = tierMod.probe(
        {
          SOFTWARE_RE: /swiftshader/i,
          microBench: () => {
            throw new Error('shader compile failed');
          },
        },
        throwingDoc,
      );
      assert.equal(resNoCls.stills, true);
      assert.equal(resNoCls.why, 'no classifier');
      assert.equal(lost, 1, 'WEBGL_lose_context must run in finally even when microBench throws');

      const resThrowCls = tierMod.probe(
        {
          SOFTWARE_RE: /swiftshader/i,
          microBench: () => Number.NaN,
          classify: () => {
            throw new Error('cls failed');
          },
        },
        throwingDoc,
      );
      assert.equal(resThrowCls.stills, true);
      assert.equal(resThrowCls.why, 'classifier error');
      assert.equal(lost, 2);

      // Worker lifecycle: double message + error must only terminate once and invoke probed safely.
      let terminated = 0;
      let probedArg: unknown = null;
      (globalThis as Record<string, unknown>).document = { documentElement: { dataset: { tier: 'mid' } } };
      (globalThis as Record<string, unknown>).window = {
        tngTier: {
          probed: (r: unknown) => {
            probedArg = r;
            return 'high';
          },
        },
      };
      (globalThis as Record<string, unknown>).Worker = class {
        onmessage: ((e: { data: unknown }) => void) | null = null;
        onerror: (() => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          queueMicrotask(() => {
            const onm = this.onmessage;
            onm?.({ data: { stills: false, renderer: 'MockGPU', why: 'fast' } });
            onm?.({ data: { stills: true, renderer: 'late', why: 'dup' } });
          });
        }
        terminate() {
          terminated++;
        }
      };

      const freshTier = await loadTierModule();
      const got = await freshTier.tierReady();
      assert.equal(got, 'high');
      assert.equal(terminated, 1);
      assert.deepEqual(probedArg, { stills: false, renderer: 'MockGPU', why: 'fast' });
    } finally {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevWorker === undefined) delete (globalThis as Record<string, unknown>).Worker;
      else (globalThis as Record<string, unknown>).Worker = prevWorker;
    }
  });
});
