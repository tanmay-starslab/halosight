import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const REPO_ROOT = resolve(process.cwd(), '..');
const CHAT_WORKER_PATH = join(REPO_ROOT, 'portals/shared/js/chat_worker.js');
const HEAD_WORKER_PATH = join(REPO_ROOT, 'portals/shared/js/headworker.js');
const TIER_WORKER_PATH = join(REPO_ROOT, 'portals/shared/js/tier_worker.js');

const flushMicrotasks = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

const waitTick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface ChatWorkerHarness {
  modUrl: string;
  postedUncaught: Error[];
  warnings: string[];
  workerScope: { onmessage: ((msg: unknown) => void) | null };
  cleanup: () => void;
}

async function runChatWorker(chatStubSource: string): Promise<ChatWorkerHarness> {
  const dir = mkdtempSync(join(tmpdir(), 'cgs-chat-worker-'));
  copyFileSync(CHAT_WORKER_PATH, join(dir, 'chat_worker.js'));
  writeFileSync(join(dir, 'chat.js'), chatStubSource, 'utf8');

  const prevSelf = (globalThis as { self?: unknown }).self;
  const prevSetTimeout = globalThis.setTimeout;
  const prevWarn = console.warn;

  const workerScope: { onmessage: ((msg: unknown) => void) | null } = { onmessage: null };
  const postedUncaught: Error[] = [];
  const warnings: string[] = [];

  (globalThis as { self?: unknown }).self = workerScope;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(' '));
  };
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    if (ms === undefined || ms === 0) {
      try {
        fn();
      } catch (err) {
        postedUncaught.push(err instanceof Error ? err : new Error(String(err)));
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }
    return prevSetTimeout(fn, ms);
  }) as typeof setTimeout;

  const modUrl = `${pathToFileURL(join(dir, 'chat_worker.js')).href}?t=${Date.now()}-${Math.random()}`;
  try {
    await import(modUrl);
  } finally {
    globalThis.setTimeout = prevSetTimeout;
    console.warn = prevWarn;
    if (prevSelf === undefined) {
      delete (globalThis as { self?: unknown }).self;
    } else {
      (globalThis as { self?: unknown }).self = prevSelf;
    }
  }

  return {
    modUrl,
    postedUncaught,
    warnings,
    workerScope,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function runChatWorkerControlled(
  chatStubSource: string,
  fn: (ctx: {
    workerScope: { onmessage: ((msg: unknown) => void) | null };
    postedUncaught: Error[];
    warnings: string[];
    ctrl: Record<string, unknown>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'cgs-chat-worker-ctrl-'));
  copyFileSync(CHAT_WORKER_PATH, join(dir, 'chat_worker.js'));
  writeFileSync(join(dir, 'chat.js'), chatStubSource, 'utf8');

  const prevSelf = (globalThis as { self?: unknown }).self;
  const prevSetTimeout = globalThis.setTimeout;
  const prevWarn = console.warn;
  const prevCtrl = (globalThis as Record<string, unknown>).__cgsChatTestCtrl;

  const workerScope: { onmessage: ((msg: unknown) => void) | null } = { onmessage: null };
  const postedUncaught: Error[] = [];
  const warnings: string[] = [];
  const ctrl: Record<string, unknown> = {};

  (globalThis as Record<string, unknown>).__cgsChatTestCtrl = ctrl;
  (globalThis as { self?: unknown }).self = workerScope;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(' '));
  };
  globalThis.setTimeout = ((cb: () => void, ms?: number) => {
    if (ms === undefined || ms === 0) {
      try {
        cb();
      } catch (err) {
        postedUncaught.push(err instanceof Error ? err : new Error(String(err)));
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }
    return prevSetTimeout(cb, ms);
  }) as typeof setTimeout;

  try {
    await import(`${pathToFileURL(join(dir, 'chat_worker.js')).href}?t=${Date.now()}-${Math.random()}`);
    await fn({ workerScope, postedUncaught, warnings, ctrl });
  } finally {
    await flushMicrotasks();
    globalThis.setTimeout = prevSetTimeout;
    console.warn = prevWarn;
    if (prevSelf === undefined) delete (globalThis as { self?: unknown }).self;
    else (globalThis as { self?: unknown }).self = prevSelf;
    if (prevCtrl === undefined) delete (globalThis as Record<string, unknown>).__cgsChatTestCtrl;
    else (globalThis as Record<string, unknown>).__cgsChatTestCtrl = prevCtrl;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('portals/shared/js/chat_worker.js hardening', () => {
  it('queues valid early messages in FIFO order, caps queue at 128, and drops malformed envelopes', async () => {
    const stub = `
      export const WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.85/lib/index.js";
      export const WEBLLM_SRI = "sha384-abcd1234";
      export function importVerified() {
        return new Promise((resolve) => {
          globalThis.__cgsChatTestCtrl.resolve = resolve;
        });
      }
    `;

    await runChatWorkerControlled(stub, async ({ workerScope, postedUncaught, ctrl }) => {
      assert.equal(typeof workerScope.onmessage, 'function');

      // Malformed messages must be ignored without throwing or occupying queue slots.
      for (const bad of [null, undefined, 'str', 42, {}, { data: null }, { data: undefined }]) {
        workerScope.onmessage!(bad);
      }
      // Valid messages beyond the 128 cap must be dropped cleanly.
      for (let i = 0; i < 140; i++) {
        workerScope.onmessage!({ data: { seq: i } });
      }

      const received: number[] = [];
      (ctrl.resolve as (v: unknown) => void)({
        WebWorkerMLCEngineHandler: class {
          onmessage(msg: { data: { seq: number } }) {
            received.push(msg.data.seq);
          }
        },
      });
      await flushMicrotasks();

      assert.equal(postedUncaught.length, 0);
      assert.equal(received.length, 128);
      assert.deepEqual(received, Array.from({ length: 128 }, (_, i) => i));

      // Post-init valid messages dispatch directly; malformed ones stay ignored.
      workerScope.onmessage!({ data: null });
      workerScope.onmessage!({ data: { seq: 999 } });
      assert.equal(received[128], 999);
      assert.equal(received.length, 129);
    });
  });

  it('survives sync throws and rejected promises from handler.onmessage and redacts warnings', async () => {
    const stub = `
      export const WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.85/lib/index.js";
      export const WEBLLM_SRI = "sha384-abcd1234";
      export function importVerified() {
        return Promise.resolve({
          WebWorkerMLCEngineHandler: class {
            onmessage(msg) {
              globalThis.__cgsChatTestCtrl.seen.push(msg.data.id);
              if (msg.data.id === "sync-boom") {
                throw new Error("boom Bearer super-secret-tok sk-1234567890abcdef");
              }
              if (msg.data.id === "async-boom") {
                return Promise.reject(new Error("fail?token=my_tok_99&api_key=k999"));
              }
            }
          }
        });
      }
    `;

    await runChatWorkerControlled(stub, async ({ workerScope, warnings, postedUncaught, ctrl }) => {
      const seen: string[] = [];
      ctrl.seen = seen;
      workerScope.onmessage!({ data: { id: 'sync-boom' } });
      workerScope.onmessage!({ data: { id: 'async-boom' } });
      workerScope.onmessage!({ data: { id: 'ok-after' } });
      await flushMicrotasks(10);

      assert.equal(postedUncaught.length, 0);
      assert.deepEqual(seen, ['sync-boom', 'async-boom', 'ok-after']);
      assert.equal(warnings.length, 2);
      const joined = warnings.join(' | ');
      assert.equal(joined.includes('super-secret-tok'), false);
      assert.equal(joined.includes('sk-1234567890abcdef'), false);
      assert.equal(joined.includes('my_tok_99'), false);
      assert.equal(joined.includes('k999'), false);
      assert.equal(joined.includes('[redacted]'), true);
    });
  });

  it('rejects invalid URL, invalid SRI, missing handler export, and redacts/bounds failure errors', async () => {
    const cases: Array<{ name: string; stub: string; expectSubstr: string; forbid?: string[] }> = [
      {
        name: 'javascript URL',
        stub: `
          export const WEBLLM_URL = "javascript:alert(1)";
          export const WEBLLM_SRI = "sha384-abcd1234";
          export function importVerified() { throw new Error("should not be called"); }
        `,
        expectSubstr: 'Invalid WebLLM bundle URL',
      },
      {
        name: 'credentialed URL',
        stub: `
          export const WEBLLM_URL = "https://user:pass@cdn.example/index.js";
          export const WEBLLM_SRI = "sha384-abcd1234";
          export function importVerified() { throw new Error("should not be called"); }
        `,
        expectSubstr: 'Invalid WebLLM bundle URL',
      },
      {
        name: 'malformed SRI',
        stub: `
          export const WEBLLM_URL = "https://cdn.example/index.js";
          export const WEBLLM_SRI = "md5-weak";
          export function importVerified() { throw new Error("should not be called"); }
        `,
        expectSubstr: 'Invalid WebLLM integrity hash',
      },
      {
        name: 'missing WebWorkerMLCEngineHandler export',
        stub: `
          export const WEBLLM_URL = "https://cdn.example/index.js";
          export const WEBLLM_SRI = "sha384-abcd1234";
          export function importVerified() { return Promise.resolve({}); }
        `,
        expectSubstr: 'WebLLM handler export is unavailable',
      },
      {
        name: 'handler missing onmessage',
        stub: `
          export const WEBLLM_URL = "https://cdn.example/index.js";
          export const WEBLLM_SRI = "sha384-abcd1234";
          export function importVerified() {
            return Promise.resolve({ WebWorkerMLCEngineHandler: class {} });
          }
        `,
        expectSubstr: 'WebLLM handler is missing onmessage',
      },
      {
        name: 'null rejection',
        stub: `
          export const WEBLLM_URL = "https://cdn.example/index.js";
          export const WEBLLM_SRI = "sha384-abcd1234";
          export function importVerified() { return Promise.reject(null); }
        `,
        expectSubstr: 'Unknown error',
      },
      {
        name: 'throwing message getter',
        stub: `
          export const WEBLLM_URL = "https://cdn.example/index.js";
          export const WEBLLM_SRI = "sha384-abcd1234";
          export function importVerified() {
            return Promise.reject({ get message() { throw new Error("getter"); } });
          }
        `,
        expectSubstr: 'Unknown error',
      },
      {
        name: 'secret-bearing long rejection with control chars',
        stub: `
          export const WEBLLM_URL = "https://cdn.example/index.js";
          export const WEBLLM_SRI = "sha384-abcd1234";
          export function importVerified() {
            return Promise.reject(new Error(
              "bad\\nBearer topsecret123 password=hunter2 https://alice:pw@host.test/x " + "z".repeat(400)
            ));
          }
        `,
        expectSubstr: 'WebLLM failed its integrity check or could not be fetched: bad Bearer [redacted]',
        forbid: ['topsecret123', 'hunter2', 'alice:pw', '\n'],
      },
    ];

    for (const tc of cases) {
      const h = await runChatWorker(tc.stub);
      try {
        h.workerScope.onmessage?.({ data: { queued: true } });
        await flushMicrotasks(8);
        await waitTick();
        assert.equal(h.workerScope.onmessage, null, `${tc.name}: must detach onmessage on failure`);
        assert.equal(h.postedUncaught.length, 1, `${tc.name}: must surface one sanitized error`);
        const msg = h.postedUncaught[0].message;
        assert.ok(
          msg.startsWith('WebLLM failed its integrity check or could not be fetched: '),
          `${tc.name}: unexpected prefix: ${msg}`,
        );
        assert.ok(msg.includes(tc.expectSubstr), `${tc.name}: expected "${tc.expectSubstr}" in "${msg}"`);
        assert.ok(msg.length <= 320, `${tc.name}: error message too long (${msg.length})`);
        for (const f of tc.forbid ?? []) {
          assert.equal(msg.includes(f), false, `${tc.name}: leaked "${f}"`);
        }
      } finally {
        h.cleanup();
      }
    }
  });
});

interface HeadWorkerSandbox {
  sandbox: Record<string, unknown>;
  posted: Array<Record<string, unknown>>;
  fetchCalls: Array<{ url: string; auth: string | null }>;
  xhrCalls: Array<{ url: string; auth: string | null }>;
  revokedBlobs: string[];
  createdBlobs: string[];
  send: (ev: unknown) => Promise<void>;
}

function createHeadWorkerSandbox(opts: {
  pageMode?: boolean;
  locationHref?: string;
  locationOrigin?: string;
  cpuFails?: boolean;
  visionMissing?: boolean;
  faceDetect?: (bmp: unknown, t: number) => unknown;
  handRecognize?: (bmp: unknown, t: number) => unknown;
  xhrStatus?: number;
  throwOnImportBlob?: boolean;
  perfNow?: (() => number) | null;
} = {}): HeadWorkerSandbox {
  const workerSrc = readFileSync(HEAD_WORKER_PATH, 'utf8');
  const posted: Array<Record<string, unknown>> = [];
  const fetchCalls: Array<{ url: string; auth: string | null }> = [];
  const xhrCalls: Array<{ url: string; auth: string | null }> = [];
  const blobs = new Map<string, string>();
  const createdBlobs: string[] = [];
  const revokedBlobs: string[] = [];
  let seq = 0;

  const locHref = opts.locationHref ?? 'http://127.0.0.1:8790/portals/cgm/js/headworker.js';
  const locOrigin = opts.locationOrigin ?? 'http://127.0.0.1:8790';

  class FakeURL extends URL {
    static override createObjectURL(blob: unknown) {
      const u = `blob:${locOrigin}/${++seq}`;
      blobs.set(u, (blob as { _text?: string })?._text ?? '');
      createdBlobs.push(u);
      return u;
    }
    static override revokeObjectURL(u: string) {
      revokedBlobs.push(u);
      blobs.delete(u);
    }
  }

  const sandbox: Record<string, unknown> = {
    location: { href: locHref, origin: locOrigin },
    URL: FakeURL,
    Blob: class FakeBlob {
      _text: string;
      constructor(parts: string[]) {
        this._text = parts.join('');
      }
    },
    Headers,
    Request,
    fetch: async (input: string | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      const headers = new Headers(init?.headers ?? (typeof input !== 'string' ? input.headers : undefined));
      fetchCalls.push({ url, auth: headers.get('Authorization') });
      if (url.endsWith('vision_bundle.js')) {
        return { ok: true, status: 200, text: async () => 'self.VisionInstalled = true;' };
      }
      return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) };
    },
    XMLHttpRequest: class FakeXHR {
      url = '';
      headers = new Map<string, string>();
      status = opts.xhrStatus ?? 200;
      responseText = 'self.WasmHelper = true;';
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader(k: string, v: string) {
        this.headers.set(k.toLowerCase(), v);
      }
      send() {
        xhrCalls.push({ url: this.url, auth: this.headers.get('authorization') ?? null });
      }
    },
    postMessage: (msg: Record<string, unknown>) => {
      posted.push(msg);
    },
  };

  if (opts.perfNow !== null) {
    sandbox.performance = { now: opts.perfNow ?? (() => 10) };
  }
  if (opts.pageMode) {
    sandbox.window = sandbox;
  } else {
    sandbox.importScripts = (...urls: string[]) => {
      for (const u of urls) {
        if (opts.throwOnImportBlob && u.startsWith('blob:')) {
          throw new Error('import blob failed');
        }
        const content = blobs.get(u) ?? u;
        if (content.includes('self.VisionInstalled = true') || u.endsWith('vision_bundle.js')) {
          if (opts.visionMissing) continue;
          sandbox.Vision = {
            FilesetResolver: {
              forVisionTasks: async (wasmBase: string) => {
                (sandbox.importScripts as (...args: string[]) => void)(`${wasmBase}/vision_wasm_internal.js`);
                await (sandbox.fetch as (u: string) => Promise<unknown>)(`${wasmBase}/vision_wasm_internal.wasm`);
                return { wasmBase };
              },
            },
            FaceLandmarker: {
              createFromOptions: async (
                _fs: unknown,
                cfg: { baseOptions: { modelAssetPath: string; delegate: string } },
              ) => {
                if (opts.cpuFails && cfg.baseOptions.delegate === 'CPU') {
                  throw new Error('CPU delegate unavailable');
                }
                await (sandbox.fetch as (u: string) => Promise<unknown>)(cfg.baseOptions.modelAssetPath);
                return {
                  detectForVideo: opts.faceDetect ?? (() => ({ facialTransformationMatrixes: [] })),
                };
              },
            },
            GestureRecognizer: {
              createFromOptions: async (
                _fs: unknown,
                cfg: { baseOptions: { modelAssetPath: string; delegate: string } },
              ) => {
                if (opts.cpuFails && cfg.baseOptions.delegate === 'CPU') {
                  throw new Error('CPU delegate unavailable');
                }
                await (sandbox.fetch as (u: string) => Promise<unknown>)(cfg.baseOptions.modelAssetPath);
                return {
                  recognizeForVideo: opts.handRecognize ?? (() => ({ landmarks: [], gestures: [] })),
                };
              },
            },
          };
        }
      }
    };
  }
  sandbox.self = sandbox;
  vm.runInNewContext(workerSrc, sandbox);

  return {
    sandbox,
    posted,
    fetchCalls,
    xhrCalls,
    createdBlobs,
    revokedBlobs,
    send: async (ev: unknown) => {
      const fn = sandbox.onmessage as (e: unknown) => Promise<void>;
      await fn(ev);
    },
  };
}

describe('portals/shared/js/headworker.js hardening', () => {
  it('exposes self.HeadTrack in page mode and ignores malformed envelopes in worker mode', async () => {
    const page = createHeadWorkerSandbox({ pageMode: true });
    assert.equal(typeof page.sandbox.HeadTrack, 'function');
    assert.equal(page.sandbox.onmessage, undefined);
    const headTrack = page.sandbox.HeadTrack as (d: unknown) => Promise<unknown>;
    assert.equal(await headTrack(null), null);
    assert.equal(await headTrack(['bad']), null);
    assert.equal(await headTrack({ type: 'unknown' }), null);

    const w = createHeadWorkerSandbox();
    assert.equal(typeof w.sandbox.onmessage, 'function');
    for (const bad of [null, undefined, 'x', { data: null }, { data: [] }, { data: { type: 'noop' } }]) {
      await w.send(bad);
    }
    assert.equal(w.posted.length, 0);
  });

  it('validates base URL, falls back CPU -> GPU, normalizes trailing slash, and scopes Bearer tokens safely', async () => {
    const w = createHeadWorkerSandbox({ cpuFails: true });
    for (const badBase of ['', 'javascript:alert(1)', 'https://u:p@127.0.0.1:8790/mp/', 'http://127.0.0.1:8790/mp/?q=1', 'http://127.0.0.1:8790/mp/\r\nx']) {
      await w.send({ data: { type: 'init', base: badBase, face: true, hands: false, token: 'tok-abc' } });
      assert.deepEqual({ ...w.posted.pop() }, { type: 'error', message: 'Invalid model base URL' });
    }

    // Missing trailing slash is normalized cleanly.
    await w.send({
      data: {
        type: 'init',
        base: 'http://127.0.0.1:8790/vendor/mp',
        face: true,
        hands: false,
        token: 'tok-good-123',
      },
    });
    assert.deepEqual({ ...w.posted.pop() }, { type: 'ready', delegate: 'GPU' });
    assert.ok(w.fetchCalls.some((c) => c.url === 'http://127.0.0.1:8790/vendor/mp/vision_bundle.js' && c.auth === 'Bearer tok-good-123'));

    // Prefix confusion (/vendor/mp-evil) and cross-origin URLs must NEVER receive the Bearer token.
    w.fetchCalls.length = 0;
    const f = w.sandbox.fetch as (u: string) => Promise<unknown>;
    await f('http://127.0.0.1:8790/vendor/mp-evil/model.task');
    await f('https://evil.example/portals/cgm/vendor/mediapipe/model.task');
    await f('http://127.0.0.1:8790/api/status');
    assert.equal(w.fetchCalls[0].auth, null);
    assert.equal(w.fetchCalls[1].auth, null);
    assert.equal(w.fetchCalls[2].auth, 'Bearer tok-good-123');
  });

  it('rejects CRLF/oversized tokens and never attaches Bearer tokens to cross-origin vision_bundle.js', async () => {
    const w = createHeadWorkerSandbox();
    await w.send({
      data: {
        type: 'init',
        base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/',
        face: false,
        hands: false,
        token: 'bad\r\nX-Injected: 1',
      },
    });
    assert.deepEqual({ ...w.posted.pop() }, { type: 'ready', delegate: 'CPU' });
    assert.ok(w.fetchCalls.every((c) => c.auth === null));
    assert.equal(w.fetchCalls.some((c) => c.url.endsWith('vision_bundle.js')), false);

    // Oversized tokens (>4096 chars) must also be rejected.
    const wBig = createHeadWorkerSandbox();
    await wBig.send({
      data: {
        type: 'init',
        base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/',
        face: false,
        hands: false,
        token: 'a'.repeat(4097),
      },
    });
    assert.deepEqual({ ...wBig.posted.pop() }, { type: 'ready', delegate: 'CPU' });
    assert.ok(wBig.fetchCalls.every((c) => c.auth === null));
    assert.equal(wBig.fetchCalls.some((c) => c.url.endsWith('vision_bundle.js')), false);

    // Cross-origin base with valid token must not send Authorization header to foreign host.
    const wCross = createHeadWorkerSandbox();
    await wCross.send({
      data: {
        type: 'init',
        base: 'https://cdn.example.org/mediapipe/',
        face: false,
        hands: false,
        token: 'secret-portal-tok',
      },
    });
    assert.deepEqual({ ...wCross.posted.pop() }, { type: 'ready', delegate: 'CPU' });
    assert.ok(wCross.fetchCalls.every((c) => c.auth === null));
  });

  it('revokes Blob URL on importScripts throw, sanitizes XHR errors without URL query leak, and handles missing Vision', async () => {
    const wBlob = createHeadWorkerSandbox({ throwOnImportBlob: true });
    await wBlob.send({
      data: {
        type: 'init',
        base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/',
        face: true,
        hands: false,
        token: 'tok-blob-999',
      },
    });
    const blobErr = wBlob.posted.pop()!;
    assert.equal(blobErr.type, 'error');
    assert.equal(wBlob.createdBlobs.length, wBlob.revokedBlobs.length);
    assert.ok(wBlob.createdBlobs.length >= 1);

    const wXhr = createHeadWorkerSandbox({ xhrStatus: 403 });
    await wXhr.send({
      data: {
        type: 'init',
        base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/',
        face: true,
        hands: false,
        token: 'tok-xhr-secret',
      },
    });
    const xhrErr = wXhr.posted.pop()!;
    assert.equal(xhrErr.type, 'error');
    assert.equal(xhrErr.message, 'HTTP 403 loading script');

    const wNoVision = createHeadWorkerSandbox({ visionMissing: true });
    await wNoVision.send({
      data: {
        type: 'init',
        base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/',
        face: true,
        hands: false,
      },
    });
    assert.deepEqual({ ...wNoVision.posted.pop() }, { type: 'error', message: 'MediaPipe Vision runtime is unavailable' });
  });

  it('handles hands lazy init, missing/invalid base errors, and deduplicates concurrent loads', async () => {
    const w = createHeadWorkerSandbox();
    await w.send({ data: { type: 'hands' } });
    assert.deepEqual({ ...w.posted.pop() }, { type: 'hands-error', message: 'Missing model base URL' });

    await w.send({ data: { type: 'hands', base: 'ftp://bad/host/' } });
    assert.deepEqual({ ...w.posted.pop() }, { type: 'hands-error', message: 'Invalid model base URL' });

    await Promise.all([
      w.send({ data: { type: 'hands', base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/' } }),
      w.send({ data: { type: 'hands', base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/' } }),
    ]);
    assert.equal(w.posted.length, 2);
    assert.deepEqual({ ...w.posted[0] }, { type: 'hands-ready' });
    assert.deepEqual({ ...w.posted[1] }, { type: 'hands-ready' });
    const gestureFetches = w.fetchCalls.filter((c) => c.url.endsWith('gesture_recognizer.task'));
    assert.equal(gestureFetches.length, 1);

    // Once initialized, subsequent hands message returns hands-ready immediately.
    await w.send({ data: { type: 'hands' } });
    assert.deepEqual({ ...w.posted.pop() }, { type: 'hands-ready' });
  });

  it('validates frame bitmap/timestamp, always closes bmp, sanitizes matrix/hand outputs, and normalizes -0', async () => {
    let ticks = [10, 5]; // simulated clock skew (elapsed < 0 -> clamped to 0)
    let tickIdx = 0;
    const validLm = Array.from({ length: 21 }, (_, i) => ({ x: i === 0 ? -0 : i * 0.01, y: 0.2, z: -0.1 }));
    const validMat = new Float32Array(16);
    validMat[0] = 1;
    validMat[5] = -0;
    validMat[10] = 1;
    validMat[15] = 1;

    let mode: 'valid' | 'bad-mat' | 'bad-lm' | 'bad-score' | 'throw-secret' = 'valid';
    const w = createHeadWorkerSandbox({
      perfNow: () => ticks[tickIdx++ % ticks.length],
      faceDetect: () => {
        if (mode === 'throw-secret') throw Object.assign(new Error('secret tok-frame-xyz Bearer raw-tok-88'), {});
        if (mode === 'bad-mat') return { facialTransformationMatrixes: [{ data: [1, 2, Number.NaN, ...Array(13).fill(0)] }] };
        return { facialTransformationMatrixes: [{ data: validMat }] };
      },
      handRecognize: () => {
        if (mode === 'bad-lm') return { landmarks: [validLm.slice(0, 20)], gestures: [[{ categoryName: 'Wave', score: 0.9 }]] };
        if (mode === 'bad-score') {
          return {
            landmarks: [validLm],
            gestures: [[{ categoryName: `Open_Palm\n${'x'.repeat(80)}`, score: 2.5 }]],
          };
        }
        return { landmarks: [validLm], gestures: [[{ categoryName: 'Thumb_Up', score: Number.NaN }]] };
      },
    });

    await w.send({
      data: {
        type: 'init',
        base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/',
        face: true,
        hands: true,
        token: 'tok-frame-xyz',
      },
    });
    assert.deepEqual({ ...w.posted.pop() }, { type: 'ready', delegate: 'CPU' });

    // Missing bitmap
    await w.send({ data: { type: 'frame', bmp: null, t: 1, face: true, hands: true } });
    assert.deepEqual({ ...w.posted.pop() }, { type: 'error', message: 'Invalid frame bitmap' });

    // Bad timestamps must still close bitmap even if close() throws.
    for (const badT of [-1, Number.NaN, Number.POSITIVE_INFINITY, '12']) {
      let closed = 0;
      await w.send({ data: { type: 'frame', bmp: { close: () => { closed++; throw new Error('close err'); } }, t: badT, face: true } });
      assert.equal(closed, 1);
      assert.deepEqual({ ...w.posted.pop() }, { type: 'error', message: 'Invalid frame timestamp' });
    }

    // Valid face + hand frame: normalizes -0 to 0, clamps non-finite score to 0, clamps clock skew ms to 0.
    let closedValid = 0;
    await w.send({ data: { type: 'frame', bmp: { close: () => { closedValid++; } }, t: -0, face: true, hands: true } });
    assert.equal(closedValid, 1);
    const res = w.posted.pop()!;
    assert.equal(res.type, 'res');
    assert.equal(Object.is(res.t, 0), true);
    assert.equal(Object.is(res.ms, 0), true);
    assert.equal((res.m as number[]).length, 16);
    assert.equal(Object.is((res.m as number[])[5], 0), true);
    const hand = res.hand as { g: string; score: number; lm: number[] };
    assert.equal(hand.g, 'Thumb_Up');
    assert.equal(hand.score, 0);
    assert.equal(hand.lm.length, 63);
    assert.equal(Object.is(hand.lm[0], 0), true);

    // Face-only omits `hand`; NaN matrix becomes null.
    mode = 'bad-mat';
    ticks = [20, 23];
    tickIdx = 0;
    await w.send({ data: { type: 'frame', bmp: { close() {} }, t: 100, face: true, hands: false } });
    const resFaceOnly = w.posted.pop()!;
    assert.equal(resFaceOnly.m, null);
    assert.equal('hand' in resFaceOnly, false);
    assert.equal(resFaceOnly.ms, 3);

    // Wrong landmark count becomes hand: null; face omitted on hands-only frame.
    mode = 'bad-lm';
    await w.send({ data: { type: 'frame', bmp: { close() {} }, t: 110, face: false, hands: true } });
    const resBadLm = w.posted.pop()!;
    assert.equal(resBadLm.hand, null);
    assert.equal('m' in resBadLm, false);

    // Score clamped to [0, 1] and label sanitized/truncated at 64 chars.
    mode = 'bad-score';
    await w.send({ data: { type: 'frame', bmp: { close() {} }, t: 120, face: false, hands: true } });
    const resScore = w.posted.pop()!;
    const handScore = resScore.hand as { g: string; score: number; lm: number[] };
    assert.equal(handScore.score, 1);
    assert.equal(handScore.g.length, 64);
    assert.equal(handScore.g.includes('\n'), false);

    // Secret redaction on frame exception.
    mode = 'throw-secret';
    await w.send({ data: { type: 'frame', bmp: { close() {} }, t: 130, face: true, hands: false } });
    const resErr = w.posted.pop()!;
    assert.equal(resErr.type, 'error');
    const errMsg = String(resErr.message);
    assert.equal(errMsg.includes('tok-frame-xyz'), false);
    assert.equal(errMsg.includes('raw-tok-88'), false);
    assert.equal(errMsg.includes('[redacted]'), true);

    // Null-prototype rejection without crashing worker.
    const wNull = createHeadWorkerSandbox({
      perfNow: null,
      faceDetect: () => {
        throw Object.create(null);
      },
    });
    await wNull.send({ data: { type: 'init', base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/', face: true } });
    wNull.posted.pop();
    await wNull.send({ data: { type: 'frame', bmp: { close() {} }, t: 1, face: true } });
    assert.deepEqual({ ...wNull.posted.pop() }, { type: 'error', message: 'Unknown error' });
  });
});

async function runTierWorker(opts: {
  tierStub: string;
  glcheckStub?: string;
  offscreenCanvas?: unknown;
  useSelfPostMessage?: boolean;
  throwFirstPost?: boolean;
}): Promise<{ posted: unknown[]; canvasSizes: Array<[number, number]> }> {
  const dir = mkdtempSync(join(tmpdir(), 'cgs-tier-worker-'));
  const jsDir = join(dir, 'js');
  const glDir = join(dir, 'learn/how-a-spectrum-is-made/js/stage');
  mkdirSync(jsDir, { recursive: true });
  mkdirSync(glDir, { recursive: true });

  copyFileSync(TIER_WORKER_PATH, join(jsDir, 'tier_worker.js'));
  writeFileSync(join(jsDir, 'tier.js'), opts.tierStub, 'utf8');
  writeFileSync(
    join(glDir, 'glcheck.js'),
    opts.glcheckStub ??
      `
      export const SOFTWARE_RE = /swiftshader|llvmpipe/i;
      export function classify(x) { return { tier: x.caveat ? "stills" : "3d", reason: x.caveat ? "caveat" : "" }; }
      export function microBench() { return 1; }
    `,
    'utf8',
  );

  const g = globalThis as Record<string, unknown>;
  const prevOC = g.OffscreenCanvas;
  const prevPM = g.postMessage;
  const prevSelf = g.self;

  const posted: unknown[] = [];
  const canvasSizes: Array<[number, number]> = [];
  let postCount = 0;
  const recordPost = (msg: unknown) => {
    postCount++;
    if (opts.throwFirstPost && postCount === 1) throw new Error('clone error');
    posted.push(msg);
  };

  if (opts.offscreenCanvas === 'default') {
    g.OffscreenCanvas = class FakeOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        canvasSizes.push([w, h]);
      }
    };
  } else if (opts.offscreenCanvas === undefined) {
    delete g.OffscreenCanvas;
  } else {
    g.OffscreenCanvas = opts.offscreenCanvas;
  }

  if (opts.useSelfPostMessage) {
    delete g.postMessage;
    g.self = { postMessage: recordPost };
  } else {
    g.postMessage = recordPost;
    delete g.self;
  }

  try {
    await import(`${pathToFileURL(join(jsDir, 'tier_worker.js')).href}?t=${Date.now()}-${Math.random()}`);
  } finally {
    if (prevOC === undefined) delete g.OffscreenCanvas;
    else g.OffscreenCanvas = prevOC;
    if (prevPM === undefined) delete g.postMessage;
    else g.postMessage = prevPM;
    if (prevSelf === undefined) delete g.self;
    else g.self = prevSelf;
    rmSync(dir, { recursive: true, force: true });
  }

  return { posted, canvasSizes };
}

describe('portals/shared/js/tier_worker.js hardening', () => {
  it('posts exact 3-key probe result on 256x256 OffscreenCanvas and strips control chars / extras', async () => {
    const res = await runTierWorker({
      offscreenCanvas: 'default',
      tierStub: `
        export function probe(G, doc) {
          doc.createElement("canvas");
          return {
            stills: false,
            renderer: "ANGLE\\nApple M3 " + "x".repeat(300),
            why: "",
            extra: "drop-me"
          };
        }
      `,
    });
    assert.deepEqual(res.canvasSizes, [[256, 256]]);
    assert.equal(res.posted.length, 1);
    const out = res.posted[0] as Record<string, unknown>;
    assert.deepEqual(Object.keys(out).sort(), ['renderer', 'stills', 'why']);
    assert.equal(out.stills, false);
    assert.equal(out.why, '');
    assert.equal((out.renderer as string).length, 256);
    assert.equal((out.renderer as string).includes('\n'), false);
  });

  it('posts {fallback: true} when OffscreenCanvas is absent, probe returns no WebGL2/invalid, or probe throws', async () => {
    const cases = [
      {
        name: 'missing OffscreenCanvas',
        offscreenCanvas: undefined,
        tierStub: `export function probe() { return { stills: false, renderer: "GPU", why: "" }; }`,
      },
      {
        name: 'non-constructor OffscreenCanvas',
        offscreenCanvas: {},
        tierStub: `export function probe() { return { stills: false, renderer: "GPU", why: "" }; }`,
      },
      {
        name: 'no WebGL2',
        offscreenCanvas: 'default',
        tierStub: `export function probe() { return { stills: true, renderer: "", why: "no WebGL2" }; }`,
      },
      {
        name: 'null probe result',
        offscreenCanvas: 'default',
        tierStub: `export function probe() { return null; }`,
      },
      {
        name: 'non-boolean stills',
        offscreenCanvas: 'default',
        tierStub: `export function probe() { return { stills: "yes", renderer: "GPU", why: "" }; }`,
      },
      {
        name: 'probe throws',
        offscreenCanvas: 'default',
        tierStub: `export function probe() { throw new Error("SecurityError"); }`,
      },
      {
        name: 'invalid glcheck dependency',
        offscreenCanvas: 'default',
        glcheckStub: `export const SOFTWARE_RE = null;`,
        tierStub: `export function probe() { return { stills: false, renderer: "GPU", why: "" }; }`,
      },
    ];

    for (const tc of cases) {
      const res = await runTierWorker({
        offscreenCanvas: tc.offscreenCanvas,
        glcheckStub: tc.glcheckStub,
        tierStub: tc.tierStub,
      });
      assert.deepEqual(res.posted, [{ fallback: true }], tc.name);
    }
  });

  it('uses self.postMessage when global postMessage is absent and recovers if first postMessage throws', async () => {
    const res = await runTierWorker({
      offscreenCanvas: 'default',
      useSelfPostMessage: true,
      throwFirstPost: true,
      tierStub: `
        export function probe() {
          return { stills: true, renderer: "SwiftShader", why: "software renderer (SwiftShader)" };
        }
      `,
    });
    assert.deepEqual(res.posted, [{ fallback: true }]);
  });
});
