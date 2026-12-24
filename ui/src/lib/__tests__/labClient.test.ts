import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  checkOption,
  defaultOptions,
  engineBadgeText,
  fetchLabsList,
  formatCell,
  getCachedLabsList,
  isOptionVisible,
  labApi,
  newSessionId,
  resetLabsListCacheForTests,
  setCachedLabsList,
  subscribeLabsList,
  type LabManifest,
  type LabOptionSpec,
  type LabsListPayload,
} from '../labClient';
import { invalidateStatusCaches } from '../../api/client';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const opt = (o: Partial<LabOptionSpec>): LabOptionSpec => ({ id: 'x', type: 'float', label: 'X', default: 0, ...o });

describe('lab framework client helpers', () => {
  it('fills defaults from the manifest', () => {
    const m = {
      options: [opt({ id: 'a', default: 1.5 }), opt({ id: 'b', type: 'bool', default: true })],
    } as unknown as LabManifest;
    assert.deepEqual(defaultOptions(m), { a: 1.5, b: true });
  });

  it('applies when conditions and the beginner/advanced split', () => {
    const law = opt({ id: 'law', type: 'enum', choices: ['CCM89'], default: 'CCM89', when: 'corrected == false' });
    assert.equal(isOptionVisible(law, { corrected: false }, false), true);
    assert.equal(isOptionVisible(law, { corrected: true }, false), false);
    const adv = opt({ id: 'seed', type: 'int', advanced: true });
    assert.equal(isOptionVisible(adv, {}, false), false);
    assert.equal(isOptionVisible(adv, {}, true), true);
  });

  it('checks values the same way the server does', () => {
    assert.equal(checkOption(opt({ min: 2, max: 4 }), 3), null);
    assert.notEqual(checkOption(opt({ min: 2, max: 4 }), 5), null);
    assert.notEqual(checkOption(opt({}), Number.NaN), null);
    assert.notEqual(checkOption(opt({ type: 'int' }), 1.5), null);
    assert.equal(checkOption(opt({ type: 'enum', choices: ['a'] }), 'a'), null);
    assert.notEqual(checkOption(opt({ type: 'enum', choices: ['a'] }), 'a; rm'), null);
    assert.notEqual(checkOption(opt({ type: 'bool' }), 'true'), null);
  });

  it('names what actually ran, and never claims upstream without an engine record or install', () => {
    assert.equal(engineBadgeText([{ step: 's', package: 'PyNeb', version: '1.1.32' }], null, 'PyNeb'), 'PyNeb 1.1.32');
    assert.equal(
      engineBadgeText(
        [
          { step: 'read', package: 'PyNeb', version: '1.1.32' },
          { step: 'fit', package: 'Built-in (HaloSight)', version: '0.8.2' },
        ],
        null,
        'PyNeb',
      ),
      'Mixed',
    );
    assert.equal(engineBadgeText([], { available: false, version: null, python: 'python3' }, 'PyNeb'), 'PyNeb not installed');
    assert.equal(engineBadgeText([], { available: true, version: '1.1.32', python: 'python3' }, 'PyNeb'), 'PyNeb 1.1.32');
  });

  it('formats table cells without inventing values', () => {
    assert.equal(formatCell(null), '');
    assert.equal(formatCell(Number.NaN), '');
    assert.equal(formatCell(9998.489541225548), '9998.5');
    assert.equal(formatCell(1.0001364106899716e-5), '1.000e-5');
    assert.equal(formatCell('DEMO_A'), 'DEMO_A');
  });

  it('makes session ids the server accepts', () => {
    const id = newSessionId();
    assert.match(id, /^[a-z0-9_-]{8,64}$/);
  });

  it('discards stale /api/labs responses from invalidated generations without overwriting newer cache state', async () => {
    resetLabsListCacheForTests();
    const seen: (LabsListPayload | null)[] = [];
    const unsub = subscribeLabsList((p) => seen.push(p));

    let resolveFirst!: (resp: Response) => void;
    let resolveSecond!: (resp: Response) => void;
    let callIdx = 0;

    const fetcher = (async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Promise<Response>((res) => {
          resolveFirst = res;
        });
      }
      return new Promise<Response>((res) => {
        resolveSecond = res;
      });
    }) as unknown as typeof fetch;

    try {
      const p1 = fetchLabsList({ fetcher, apiBase: '' });
      invalidateStatusCaches('/api/envs');
      const p2 = fetchLabsList({ fetcher, apiBase: '' });

      const freshPayload: LabsListPayload = {
        labs: [
          {
            id: 'enzo-grackle',
            name: 'Enzo + Grackle',
            summary: 'Cooling solver',
            engine: {
              available: true,
              version: '1.2',
              python: 'python3.12',
              env_group: 'cgm',
              env: 'cgm',
              preflight: {
                toolkit: 'enzo-grackle',
                package: 'gracklepy',
                pinned_version: '1.2',
                python_abi: 'cp312',
                wheel_platforms: ['linux-x86_64'],
                no_wheel_platforms: ['windows'],
                caveat: 'cp312 wheel only on linux-x86_64/macOS',
              },
            },
          },
        ],
        preflight_caveats: [
          {
            toolkit: 'enzo-grackle',
            package: 'gracklepy',
            pinned_version: '1.2',
            python_abi: 'cp312',
            wheel_platforms: ['linux-x86_64'],
            no_wheel_platforms: ['windows'],
            caveat: 'cp312 wheel only on linux-x86_64/macOS',
          },
        ],
      };

      resolveSecond({
        ok: true,
        status: 200,
        json: async () => freshPayload,
      } as unknown as Response);
      await p2;
      assert.equal(getCachedLabsList()?.labs[0].engine.available, true);

      resolveFirst({
        ok: true,
        status: 200,
        json: async () => ({
          labs: [
            {
              id: 'enzo-grackle',
              name: 'Enzo + Grackle',
              summary: 'Cooling solver',
              engine: { available: false, version: null, python: 'python3.12' },
            },
          ],
        }),
      } as unknown as Response);
      await p1;

      assert.equal(getCachedLabsList()?.labs[0].engine.available, true, 'stale response must not overwrite newer cache');
      assert.equal(seen.length, 1, 'stale response must not notify subscribers');
    } finally {
      unsub();
      resetLabsListCacheForTests();
    }
  });

  it('prevents older in-flight fetchLabsList from overwriting setCachedLabsList', async () => {
    resetLabsListCacheForTests();
    let resolveInflight!: (resp: Response) => void;
    const fetcher = (async () =>
      new Promise<Response>((res) => {
        resolveInflight = res;
      })) as unknown as typeof fetch;

    try {
      const inflight = fetchLabsList({ fetcher, apiBase: '' });
      setCachedLabsList({
        labs: [
          {
            id: 'pyneb',
            name: 'PyNeb',
            summary: 'Nebular diagnostics',
            engine: { available: true, version: '1.1.32', python: 'python3.12' },
          },
        ],
        errors: ['warn-a'],
      });
      // Mutating caller array or errors must not corrupt cached state
      const cached = getCachedLabsList()!;
      assert.equal(cached.labs[0].engine.available, true);
      assert.deepEqual(cached.errors, ['warn-a']);

      resolveInflight(
        new Response(
          JSON.stringify({
            labs: [
              {
                id: 'pyneb',
                name: 'PyNeb',
                summary: 'Stale',
                engine: { available: false, version: null, python: 'python3.12' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await inflight;
      assert.equal(getCachedLabsList()?.labs[0].engine.available, true);
      assert.equal(getCachedLabsList()?.labs[0].summary, 'Nebular diagnostics');
    } finally {
      resetLabsListCacheForTests();
    }
  });

  it('handles abort, timeout, non-2xx, corrupt JSON, and listener snapshot safety in fetchLabsList', async () => {
    resetLabsListCacheForTests();
    const initial: LabsListPayload = {
      labs: [
        {
          id: 'cloudy',
          name: 'Cloudy',
          summary: 'Photoionization',
          engine: { available: true, version: '23', python: 'python3.12' },
        },
      ],
    };
    setCachedLabsList(initial);

    try {
      // Pre-aborted signal must not invoke fetcher
      const preAborted = new AbortController();
      preAborted.abort();
      let calls = 0;
      const got = await fetchLabsList({
        force: true,
        signal: preAborted.signal,
        fetcher: (async () => {
          calls += 1;
          return new Response('{}', { status: 200 });
        }) as typeof fetch,
      });
      assert.equal(calls, 0);
      assert.equal(got?.labs[0].id, 'cloudy');

      // Timeout returns cached payload cleanly
      const timedOut = await fetchLabsList({
        force: true,
        timeoutMs: 20,
        fetcher: ((_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_res, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(init.signal?.reason ?? new Error('aborted')),
              { once: true },
            );
          })) as typeof fetch,
      });
      assert.equal(timedOut?.labs[0].id, 'cloudy');

      // Waiter on an existing inflight fetch with timeoutMs (and no signal) respects timeoutMs without aborting shared fetch
      resetLabsListCacheForTests();
      let resolveTimedShared!: (resp: Response) => void;
      let timedSharedAborted = false;
      const timedSharedFetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
        init?.signal?.addEventListener('abort', () => {
          timedSharedAborted = true;
        });
        return new Promise<Response>((res) => {
          resolveTimedShared = res;
        });
      }) as typeof fetch;

      const timedSharedPromise = fetchLabsList({ fetcher: timedSharedFetcher, apiBase: '' });
      const timedWaiterStart = Date.now();
      const timedWaiterResult = await fetchLabsList({
        fetcher: timedSharedFetcher,
        apiBase: '',
        timeoutMs: 25,
      });
      assert.equal(timedWaiterResult, null);
      assert.ok(Date.now() - timedWaiterStart < 1000);
      assert.equal(timedSharedAborted, false);
      resolveTimedShared(
        new Response(JSON.stringify({ labs: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await timedSharedPromise;

      // Aborting a waiter on a shared inflight fetch must NOT abort the shared fetch
      resetLabsListCacheForTests();
      let resolveShared!: (resp: Response) => void;
      let sharedAborted = false;
      const sharedFetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
        init?.signal?.addEventListener('abort', () => {
          sharedAborted = true;
        });
        return new Promise<Response>((res) => {
          resolveShared = res;
        });
      }) as typeof fetch;

      const sharedPromise = fetchLabsList({ fetcher: sharedFetcher, apiBase: '' });
      const waiterCtrl = new AbortController();
      const waiterPromise = fetchLabsList({ fetcher: sharedFetcher, apiBase: '', signal: waiterCtrl.signal });
      waiterCtrl.abort();
      assert.equal(await waiterPromise, null);
      assert.equal(sharedAborted, false);

      resolveShared(
        new Response(
          JSON.stringify({
            labs: [
              null,
              {
                id: 'pyneb',
                name: 'PyNeb',
                summary: 'ok',
              },
            ],
            errors: ['ok-warn', 123],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      const sharedResult = await sharedPromise;
      assert.equal(sharedResult?.labs.length, 1);
      assert.equal(sharedResult?.labs[0].engine.available, false);
      assert.deepEqual(sharedResult?.errors, ['ok-warn']);

      // Corrupt HTML 200 and non-2xx leave existing cache untouched
      const afterHtml = await fetchLabsList({
        force: true,
        fetcher: (async () =>
          new Response('<html>oops</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })) as typeof fetch,
      });
      assert.equal(afterHtml?.labs[0].id, 'pyneb');

      const after500 = await fetchLabsList({
        force: true,
        fetcher: (async () => new Response('boom', { status: 500 })) as typeof fetch,
      });
      assert.equal(after500?.labs[0].id, 'pyneb');

      // Listener self-unsubscribing or throwing does not block sibling listeners
      const callsLog: string[] = [];
      let unsubA = () => {};
      unsubA = subscribeLabsList(() => {
        callsLog.push('a');
        unsubA();
      });
      const unsubB = subscribeLabsList(() => {
        callsLog.push('b');
        throw new Error('listener boom');
      });
      const unsubC = subscribeLabsList(() => {
        callsLog.push('c');
      });
      setCachedLabsList(initial);
      assert.deepEqual(callsLog, ['a', 'b', 'c']);
      unsubB();
      unsubC();
    } finally {
      resetLabsListCacheForTests();
    }
  });

  it('guards labApi error parsing, secret redaction, 204 void responses, IDs, paths, and abort/timeout', async () => {
    const origFetch = globalThis.fetch;
    try {
      // Non-2xx JSON secret redaction
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ error: 'Rejected Bearer secret_tok_9876543210 on /run?api_key=my_api_key_999' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;
      await assert.rejects(
        () => labApi.getLab('pyneb'),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.ok(!msg.includes('secret_tok_9876543210'), `token leaked: ${msg}`);
          assert.ok(!msg.includes('my_api_key_999'), `api_key leaked: ${msg}`);
          assert.ok(msg.includes('[redacted]'), `expected redaction marker: ${msg}`);
          return true;
        },
      );

      // Non-2xx HTML falls back to HTTP status without raw markup
      globalThis.fetch = (async () =>
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          headers: { 'Content-Type': 'text/html' },
        })) as typeof fetch;
      await assert.rejects(() => labApi.job('job-1'), /^Error: HTTP 502$/);
      await assert.rejects(() => labApi.blob('job-1', 'log'), /^Error: HTTP 502$/);

      // 2xx HTML or malformed JSON throws honest error instead of returning {}
      globalThis.fetch = (async () =>
        new Response('<html>login</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })) as typeof fetch;
      await assert.rejects(() => labApi.getLab('pyneb'), /Expected JSON but received HTML/);

      globalThis.fetch = (async () =>
        new Response('{bad', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;
      await assert.rejects(() => labApi.job('job-1'), /Malformed JSON response/);

      // 204 No Content succeeds for cancel/saveSession and returns null for getSession
      globalThis.fetch = (async () => new Response(null, { status: 204 })) as typeof fetch;
      await labApi.cancel('job-1');
      await labApi.saveSession('sess-1', {
        toolkit: 'pyneb',
        inputs: {},
        options: {},
        jobs: [],
        advanced: false,
      });
      assert.equal(await labApi.getSession('sess-1'), null);

      // Missing sessions array defaults to []
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;
      assert.deepEqual(await labApi.sessions('pyneb'), []);

      // Invalid IDs and traversal artifact paths are rejected before calling fetch
      let fetchCount = 0;
      globalThis.fetch = (async () => {
        fetchCount += 1;
        return new Response(null, { status: 204 });
      }) as typeof fetch;
      await assert.rejects(() => labApi.job('   '), /Invalid job ID/);
      await assert.rejects(() => labApi.job('.'), /Invalid job ID/);
      await assert.rejects(() => labApi.job('..'), /Invalid job ID/);
      await assert.rejects(() => labApi.getLab('.'), /Invalid lab ID/);
      await assert.rejects(() => labApi.getLab('..'), /Invalid lab ID/);
      await assert.rejects(() => labApi.getLab('bad\nid'), /Invalid lab ID/);
      await assert.rejects(() => labApi.fileBlob('job-1', '../etc/passwd'), /Invalid artifact path/);
      await assert.rejects(() => labApi.fileBlob('job-1', 'a/./b.png'), /Invalid artifact path/);
      await assert.rejects(() => labApi.fileBlob('job-1', 'a\\b.png'), /Invalid artifact path/);
      await assert.rejects(() => labApi.fileBlob('job-1', '/abs.png'), /Invalid artifact path/);
      assert.equal(fetchCount, 0);

      // Caller timeout aborts cleanly
      globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_res, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new Error('aborted')),
            { once: true },
          );
        })) as typeof fetch;
      await assert.rejects(
        () => labApi.getLab('pyneb', { timeoutMs: 20 }),
        (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('hardens pure helpers against corrupt manifests, NaN bounds, prototype keys, and non-array steps', () => {
    assert.deepEqual(defaultOptions({} as LabManifest), {});
    assert.equal(
      isOptionVisible(opt({ id: 'x', when: 'constructor == function Object() { [native code] }' }), {}, false),
      false,
    );
    assert.equal(
      isOptionVisible(opt({ id: 'x', when: '__proto__ == [object Object]' }), {}, false),
      false,
    );
    assert.equal(checkOption(opt({ min: Number.NaN, max: Number.NaN }), 42), null);
    assert.notEqual(checkOption(opt({ type: 'enum', choices: 'bad' as unknown as string[] }), 'a'), null);
    assert.equal(
      engineBadgeText(null as unknown as [], { available: true, version: '2.0', python: 'py' }, 'PyNeb'),
      'PyNeb 2.0',
    );
    assert.equal(
      engineBadgeText(
        [
          { step: 'a', package: 'PyNeb', version: '1.1' },
          { step: 'b', package: 'PyNeb', version: '1.1' },
        ],
        null,
        'PyNeb',
      ),
      'PyNeb 1.1',
    );
    assert.match(newSessionId(), /^[a-z0-9_-]{8,48}$/);
  });
});

describe('LabView placement and safety', () => {
  const src = readUi('components/LabView.ts');
  const modal = readUi('components/PynebToolkitModal.ts');

  it('mounts inside the existing PyNeb window, not a new modal', () => {
    assert.match(modal, /new LabView\('pyneb'/);
    assert.match(modal, /data-pyneb-tab="lab"/);
    assert.equal(/role', 'dialog'|aria-modal/.test(src), false, 'LabView must not create its own dialog');
  });

  it('escapes user-controlled text and uses the single tooltip system', () => {
    assert.match(src, /escapeHtml\(formatCell\(v\)\)/);
    assert.equal(/\stitle="/.test(src), false, 'raw title= attributes are not allowed');
    assert.equal(src.includes('\u00b7') || src.includes('\u2022'), false);
  });

  it('keeps the built-in kernel reachable', () => {
    assert.match(src, /Built-in \(HaloSight\)/);
    assert.match(modal, /onOpenBuiltin/);
  });

  it('offers the built-in kernel when the lab cannot load (no toolkits/ folder)', () => {
    const errBranch = src.slice(src.indexOf('if (!m) {'), src.indexOf('const steps ='));
    assert.match(errBranch, /Lab unavailable: \$\{escapeHtml\(this\.loadError\)\}\$\{builtin\}/);
    assert.match(errBranch, /data-lab-builtin/);
    assert.match(errBranch, /addEventListener\('click', \(\) => this\.opts\.onOpenBuiltin/);
  });

  it('keeps the file picker keyboard reachable and error text readable in light theme', () => {
    const src = readUi('components/LabView.ts');
    assert.doesNotMatch(src, /<label class="lab-btn">Open file<input/);
    assert.match(src, /<button type="button" class="lab-btn" data-lab-pick [^>]*>Open file<\/button><input type="file"/);
    assert.match(src, /\[data-theme='light'\] \.lab-error, \[data-theme='light'\] \.lab-field \.lab-err \{ color: #b91c1c; \}/);
  });
});
