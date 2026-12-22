import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  API_BASE,
  configureEmbeddedServer,
  initDesktopBackend,
  toServerAssetUrl,
} from '../api/client';
import { buildPopOutUrl } from '../components/FloatingWindowManager';
// @ts-expect-error -- untyped ESM portal module tested directly
import { caseHref } from '../../../portals/learn/how-a-spectrum-is-made/js/ui/picker.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const originalWindow = (globalThis as Record<string, unknown>).window;
const originalLocation = (globalThis as Record<string, unknown>).location;

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

afterEach(() => {
  configureEmbeddedServer('', '');
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
  if (originalLocation === undefined) {
    delete (globalThis as Record<string, unknown>).location;
  } else {
    (globalThis as Record<string, unknown>).location = originalLocation;
  }
});

const ALL_PORTAL_HTML_FILES = [
  'portals/cgm/index.html',
  'portals/icm/index.html',
  'portals/igm/index.html',
  'portals/ism/index.html',
  'portals/local3d/index.html',
  'portals/unified3d/index.html',
  'portals/learn/how-a-spectrum-is-made/index.html',
  'portals/learn/how-a-spectrum-is-made/clean/index.html',
  'portals/learn/how-a-spectrum-is-made/damped/index.html',
  'portals/learn/how-a-spectrum-is-made/empty/index.html',
  'portals/learn/how-a-spectrum-is-made/hot/index.html',
  'portals/learn/how-a-spectrum-is-made/multiphase/index.html',
  'portals/learn/how-a-spectrum-is-made/render.html',
] as const;

describe('Wave 112C: All embedded portals cookie-free desktop auth parity & security hardening', () => {
  it('all 13 portal HTML entrypoints declare same-origin referrer policy and forward Bearer token on fetch + XHR without cross-origin leakage', async () => {
    const hfCacheJs = readRepoFile('portals/shared/js/cgs-hf-cache.js');

    for (const relPath of ALL_PORTAL_HTML_FILES) {
      const html = readRepoFile(relPath);
      assert.match(
        html,
        /<meta\s+name=["']referrer["']\s+content=["']same-origin["']\s*\/?>/i,
        `${relPath} must declare <meta name="referrer" content="same-origin">`,
      );

      // Extract inline auth script if present (render.html delegates directly to cgs-hf-cache.js)
      const inlineMatch = html.match(
        /<script>\s*\/\*\s*HaloSight:\s*Cookie-free Bearer token forwarding[\s\S]*?<\/script>/,
      );
      if (relPath !== 'portals/learn/how-a-spectrum-is-made/render.html') {
        assert.ok(inlineMatch, `${relPath} must include leading inline cookie-free Bearer auth hook`);
      } else {
        assert.match(
          html,
          /<script\s+src=["']\.\.\/\.\.\/shared\/js\/cgs-hf-cache\.js["']><\/script>/,
          'render.html must load shared cgs-hf-cache.js before module scripts',
        );
      }
      const inlineJs = inlineMatch
        ? inlineMatch[0].replace(/^<script>/, '').replace(/<\/script>$/, '')
        : '';

      const fetchCalls: Array<{ url: string; auth: string | null }> = [];
      const xhrCalls: Array<{ method: string; url: string; headers: Record<string, string> }> = [];

      class MockXHR {
        __method = 'GET';
        __url = '';
        __headers: Record<string, string> = {};
        open(method: string, url: string): void {
          this.__method = method;
          this.__url = url;
          this.__headers = {};
        }
        setRequestHeader(name: string, value: string): void {
          this.__headers[name] = value;
        }
        send(): void {
          xhrCalls.push({
            method: this.__method,
            url: this.__url,
            headers: { ...this.__headers },
          });
        }
      }

      const baseFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        fetchCalls.push({ url, auth: headers.get('Authorization') });
        return new Response('{}', { status: 200 });
      };

      const portalUrlPath = `/${relPath}`;
      const sandboxWin: Record<string, unknown> = {
        location: {
          href: `http://127.0.0.1:51234${portalUrlPath}?embed=1&token=desktop-tok-112c`,
          origin: 'http://127.0.0.1:51234',
          protocol: 'http:',
          hostname: '127.0.0.1',
          pathname: portalUrlPath,
          search: '?embed=1&token=desktop-tok-112c',
        },
        fetch: baseFetch,
        XMLHttpRequest: MockXHR,
      };

      const execInSandbox = (script: string) => {
        if (!script) return;
        const fn = new Function(
          'window',
          'XMLHttpRequest',
          'URL',
          'URLSearchParams',
          'Headers',
          'Request',
          'Response',
          script,
        );
        fn(sandboxWin, MockXHR, URL, URLSearchParams, Headers, Request, Response);
      };

      execInSandbox(inlineJs);
      execInSandbox(hfCacheJs);

      const hookedFetch = sandboxWin.fetch as typeof fetch;

      // 1. Same-origin /api/* relative path gets Authorization: Bearer
      await hookedFetch('/api/health');
      // 2. Hugging Face dataset URL rewrites to /api/hf-cache AND carries Authorization: Bearer
      await hookedFetch(
        'https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/gas/L0/nH.webp',
      );
      // 3. Static /portals/* asset does NOT receive Authorization
      await hookedFetch('/portals/cgm/data/catalog.json');
      // 4. Different loopback port (e.g. legacy 127.0.0.1:8787 probe) NEVER receives token
      await hookedFetch('http://127.0.0.1:8787/api/health');
      // 5. External HTTPS host NEVER receives token
      await hookedFetch('https://evil.example/api/steal');
      // 6. Protocol-relative external host NEVER receives token
      await hookedFetch('//evil.example/api/steal');

      assert.equal(fetchCalls.length, 6, `${relPath}: expected 6 fetch calls`);
      assert.equal(fetchCalls[0].auth, 'Bearer desktop-tok-112c', `${relPath}: /api/health fetch`);
      assert.match(fetchCalls[1].url, /^http:\/\/127\.0\.0\.1:51234\/api\/hf-cache\?url=/);
      assert.equal(fetchCalls[1].auth, 'Bearer desktop-tok-112c', `${relPath}: HF cache fetch`);
      assert.equal(fetchCalls[2].auth, null, `${relPath}: static portal fetch must not carry token`);
      assert.equal(fetchCalls[3].auth, null, `${relPath}: cross-port fetch must not leak token`);
      assert.equal(fetchCalls[4].auth, null, `${relPath}: cross-origin fetch must not leak token`);
      assert.equal(fetchCalls[5].auth, null, `${relPath}: protocol-relative fetch must not leak token`);

      // XHR parity: same-origin /api/*, HF dataset rewrite, caller override, and cross-origin rejection
      const xhrApi = new MockXHR();
      xhrApi.open('GET', '/api/local-viz/manifest_v2.json');
      xhrApi.send();

      const xhrHf = new MockXHR();
      xhrHf.open(
        'GET',
        'https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/supernova_explosion_64_t29/manifest.json',
      );
      xhrHf.send();

      const xhrCustomAuth = new MockXHR();
      xhrCustomAuth.open('POST', '/api/chat');
      xhrCustomAuth.setRequestHeader('Authorization', 'Bearer custom-caller-tok');
      xhrCustomAuth.send();

      const xhrEvil = new MockXHR();
      xhrEvil.open('GET', 'https://evil.example/api/steal');
      xhrEvil.send();

      assert.equal(xhrCalls.length, 4, `${relPath}: expected 4 XHR calls`);
      assert.equal(xhrCalls[0].headers.Authorization, 'Bearer desktop-tok-112c');
      assert.match(xhrCalls[1].url, /^http:\/\/127\.0\.0\.1:51234\/api\/hf-cache\?url=/);
      assert.equal(xhrCalls[1].headers.Authorization, 'Bearer desktop-tok-112c');
      assert.equal(xhrCalls[2].headers.Authorization, 'Bearer custom-caller-tok');
      assert.equal(xhrCalls[3].headers.Authorization, undefined);
    }
  });

  it('Learn Guided Stories preserve token/theme/embed across case navigation, support Tauri parent postMessage, and redact token from clipboard/CSV exports', () => {
    (globalThis as Record<string, unknown>).location = {
      search: '?embed=1&theme=light&token=learn-secret-tok',
    };
    const index = { default_story: 'full' };
    assert.equal(
      caseHref('clean', index),
      'index.html?story=clean&embed=1&theme=light&token=learn-secret-tok',
    );
    assert.equal(
      caseHref('full', index),
      'index.html?embed=1&theme=light&token=learn-secret-tok',
    );

    const learnMainSrc = readRepoFile('portals/learn/how-a-spectrum-is-made/js/main.js');
    assert.match(learnMainSrc, /cu\.searchParams\.delete\("token"\)/, 'main.js share must strip token');
    assert.match(learnMainSrc, /resolveEmbedParentOrigin\(\)/, 'main.js must resolve Tauri embed parent origin');
    assert.match(learnMainSrc, /__CGS_PORTAL_TOKEN__/, 'main.js explorerHref/pick must fall back to __CGS_PORTAL_TOKEN__');

    // Execute cgs-hf-cache.js so ?token= is scrubbed from location.search before caseHref runs
    const hfCacheJs = readRepoFile('portals/shared/js/cgs-hf-cache.js');
    const locObj = {
      href: 'http://127.0.0.1:49152/portals/learn/how-a-spectrum-is-made/index.html?embed=1&theme=light&token=scrubbed-tok',
      origin: 'http://127.0.0.1:49152',
      pathname: '/portals/learn/how-a-spectrum-is-made/index.html',
      search: '?embed=1&theme=light&token=scrubbed-tok',
      hash: '',
    };
    const simWin: Record<string, unknown> = {
      location: locObj,
      history: {
        state: null,
        replaceState: (_state: unknown, _title: string, nextUrl: string) => {
          const parsed = new URL(nextUrl, locObj.origin);
          locObj.href = parsed.href;
          locObj.pathname = parsed.pathname;
          locObj.search = parsed.search;
          locObj.hash = parsed.hash;
        },
      },
      fetch: async () => new Response('{}', { status: 200 }),
    };
    (globalThis as Record<string, unknown>).window = simWin;
    (globalThis as Record<string, unknown>).location = locObj;
    new Function('window', 'URL', 'URLSearchParams', 'Headers', 'Request', 'Response', hfCacheJs)(
      simWin,
      URL,
      URLSearchParams,
      Headers,
      Request,
      Response,
    );
    assert.equal(locObj.search, '?embed=1&theme=light', 'cgs-hf-cache.js must scrub token from location.search');
    assert.equal(simWin.__CGS_PORTAL_TOKEN__, 'scrubbed-tok');
    assert.equal(
      caseHref('clean', index),
      'index.html?story=clean&embed=1&theme=light&token=scrubbed-tok',
      'caseHref must preserve scrubbed token via window.__CGS_PORTAL_TOKEN__',
    );

    for (const scale of ['cgm', 'icm', 'igm', 'ism']) {
      const appSrc = readRepoFile(`portals/${scale}/js/app.js`);
      assert.match(appSrc, /window\.__CGS_PORTAL_TOKEN__/, `portals/${scale}/js/app.js storyEntry must fall back to __CGS_PORTAL_TOKEN__`);
      const htmlSrc = readRepoFile(`portals/${scale}/index.html`);
      assert.match(htmlSrc, /window\.__CGS_PORTAL_TOKEN__/, `portals/${scale}/index.html storyQuery must fall back to __CGS_PORTAL_TOKEN__`);
    }

    for (const learnHtmlRel of [
      'portals/learn/how-a-spectrum-is-made/index.html',
      'portals/learn/how-a-spectrum-is-made/clean/index.html',
      'portals/learn/how-a-spectrum-is-made/damped/index.html',
      'portals/learn/how-a-spectrum-is-made/empty/index.html',
      'portals/learn/how-a-spectrum-is-made/hot/index.html',
      'portals/learn/how-a-spectrum-is-made/multiphase/index.html',
    ]) {
      const html = readRepoFile(learnHtmlRel);
      assert.ok(
        html.includes('ev.origin==="tauri://localhost"||ev.origin==="http://tauri.localhost"||ev.origin==="https://tauri.localhost"'),
        `${learnHtmlRel} must accept cgs:set-theme from macOS WKWebView, Windows WebView2, and Linux WebKitGTK Tauri parent origins`,
      );
    }

    for (const featRel of ['portals/cgm/js/features.js', 'portals/shared/js/features.js']) {
      const featSrc = readRepoFile(featRel);
      assert.match(featSrc, /u\.searchParams\.delete\("token"\)/, `${featRel} must strip token from copied/exported URLs`);
    }
  });

  it('Tauri desktop UI routes /docs without leaking ?token=, supports Docs pop-out, rewrites root-relative /api/* fetches, and prefixes API_BASE in RascasToolkitModal', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      calls.push({ url, auth: headers.get('Authorization') });
      return new Response('{}', { status: 200 });
    };

    (globalThis as Record<string, unknown>).window = {
      location: {
        href: 'tauri://localhost/',
        protocol: 'tauri:',
        hostname: 'localhost',
        host: 'localhost',
        origin: 'tauri://localhost',
        search: '',
      },
      localStorage: { getItem: () => null },
      fetch: mockFetch,
      __TAURI__: {
        core: {
          invoke: async () => ({
            port: 54321,
            base_url: 'http://127.0.0.1:54321',
            token: 'tauri-launch-secret',
          }),
        },
      },
    };

    await initDesktopBackend();
    assert.equal(API_BASE, 'http://127.0.0.1:54321');

    // Public /docs routes resolve to embedded server WITHOUT attaching ?token=
    const docsUrl = toServerAssetUrl('/docs/?theme=dark');
    assert.equal(docsUrl, 'http://127.0.0.1:54321/docs/?theme=dark');
    assert.equal(
      buildPopOutUrl({ windowId: 'docs-portal', customUrl: docsUrl }, 'tauri://localhost/'),
      'http://127.0.0.1:54321/docs/?theme=dark',
    );
    // Disallowed third-party customUrl is still rejected by buildPopOutUrl
    assert.notEqual(
      buildPopOutUrl({ windowId: 'docs-portal', customUrl: 'https://evil.example/phish' }, 'tauri://localhost/'),
      'https://evil.example/phish',
    );

    // Portal routes DO receive ?token=
    assert.equal(
      toServerAssetUrl('/portals/learn/how-a-spectrum-is-made/index.html?embed=1&theme=dark'),
      'http://127.0.0.1:54321/portals/learn/how-a-spectrum-is-made/index.html?embed=1&theme=dark&token=tauri-launch-secret',
    );

    // Desktop fetch wrapper rewrites root-relative /api/* to API_BASE with Bearer, and rejects cross-port/cross-origin leaks
    const winFetch = (globalThis as unknown as { window: { fetch: typeof fetch } }).window.fetch;
    await winFetch('/api/toolkits/rascas/status');
    await winFetch(`${API_BASE}/api/health`);
    await winFetch('http://127.0.0.1:8787/api/health');
    await winFetch('http://127.0.0.1:54321@evil.example/api/steal');

    assert.equal(calls.length, 4);
    assert.equal(calls[0].url, 'http://127.0.0.1:54321/api/toolkits/rascas/status');
    assert.equal(calls[0].auth, 'Bearer tauri-launch-secret');
    assert.equal(calls[1].url, 'http://127.0.0.1:54321/api/health');
    assert.equal(calls[1].auth, 'Bearer tauri-launch-secret');
    assert.equal(calls[2].auth, null);
    assert.equal(calls[3].auth, null);

    const rascasSrc = readRepoFile('ui/src/components/RascasToolkitModal.ts');
    assert.match(rascasSrc, /\$\{API_BASE\}\/api\/toolkits\/rascas\/status/);
    assert.match(rascasSrc, /\$\{API_BASE\}\/api\/toolkits\/rascas\/run/);
  });

  it('GitHub Actions workflows eliminate deprecated Node 20 action pins', () => {
    for (const wf of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const yml = readRepoFile(wf);
      assert.doesNotMatch(yml, /actions\/checkout@v[1-4]\b/, `${wf} must not use Node 20 checkout@v4`);
      assert.doesNotMatch(yml, /actions\/setup-node@v[1-4]\b/, `${wf} must not use Node 20 setup-node@v4`);
      assert.doesNotMatch(yml, /actions\/setup-python@v[1-5]\b/, `${wf} must not use Node 20 setup-python@v5`);
    }
  });
});
