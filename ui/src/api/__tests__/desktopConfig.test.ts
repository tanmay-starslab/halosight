import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  API_BASE,
  configureEmbeddedServer,
  externalHttpsUrl,
  getApiBase,
  getDesktopAuthToken,
  getDesktopBackendError,
  getDesktopOsVersion,
  initDesktopBackend,
  installDesktopLinkRouting,
  toServerAssetUrl,
} from '../client';
import { collectDiagnostics, diagnosticsText } from '../../lib/feedbackReport';
import { resolveLiveWsUrl } from '../liveRpc';

const originalWindow = (globalThis as Record<string, unknown>).window;

afterEach(() => {
  configureEmbeddedServer('', '');
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

describe('Tauri desktop dynamic port & token discovery', () => {
  it('initDesktopBackend discovers ephemeral port/token via get_embedded_server_config and updates live API_BASE + WS URL', async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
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
          invoke: async (cmd: string) => {
            assert.equal(cmd, 'get_embedded_server_config');
            return {
              port: 49152,
              base_url: 'http://127.0.0.1:49152',
              token: 'deadbeefcafebabe',
              os_version: 'macOS 26.1 Tahoe',
            };
          },
        },
      },
    };

    const cfg = await initDesktopBackend();
    assert.ok(cfg);
    assert.equal(cfg.port, 49152);
    assert.equal(API_BASE, 'http://127.0.0.1:49152');
    assert.equal(getApiBase(), 'http://127.0.0.1:49152');
    assert.equal(getDesktopAuthToken(), 'deadbeefcafebabe');
    assert.equal(getDesktopOsVersion(), 'macOS 26.1 Tahoe');
    assert.match(diagnosticsText(collectDiagnostics()), /^OS: macOS 26\.1 Tahoe$/m);

    // WebSocket URL uses discovered port and per-launch token
    assert.equal(resolveLiveWsUrl(), 'ws://127.0.0.1:49152/ws/live?token=deadbeefcafebabe');

    // Portal/asset URLs include token for embedded server auth, preserve hash fragments, and stay idempotent
    assert.equal(
      toServerAssetUrl('/portals/unified3d/index.html'),
      'http://127.0.0.1:49152/portals/unified3d/index.html?token=deadbeefcafebabe',
    );
    assert.equal(
      toServerAssetUrl('/portals/unified3d/index.html#scene=2'),
      'http://127.0.0.1:49152/portals/unified3d/index.html?token=deadbeefcafebabe#scene=2',
    );
    assert.equal(
      toServerAssetUrl(toServerAssetUrl('/portals/unified3d/index.html?mode=demo#scene=2')),
      'http://127.0.0.1:49152/portals/unified3d/index.html?mode=demo&token=deadbeefcafebabe#scene=2',
    );

    // Fetch interceptor attaches Bearer token ONLY to embedded server requests, never third-party hosts
    const winFetch = (globalThis as unknown as { window: { fetch: typeof fetch } }).window.fetch;
    await winFetch(`${API_BASE}/api/health`);
    await winFetch('https://huggingface.co/datasets/example');

    assert.equal(calls.length, 2);
    assert.equal(calls[0].auth, 'Bearer deadbeefcafebabe');
    assert.equal(calls[1].auth, null);
  });

  it('initDesktopBackend rejection does not leave API_BASE pointing at http://127.0.0.1:8790 and records startup error', async () => {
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
      __TAURI__: {
        core: {
          invoke: async (cmd: string) => {
            assert.equal(cmd, 'get_embedded_server_config');
            throw new Error('failed to bind embedded server on 127.0.0.1:0');
          },
        },
      },
    };

    const cfg = await initDesktopBackend();
    assert.equal(cfg, null);
    assert.equal(API_BASE, '');
    assert.equal(getApiBase(), '');
    assert.notEqual(getApiBase(), 'http://127.0.0.1:8790');
    assert.equal(getDesktopAuthToken(), '');
    assert.match(getDesktopBackendError() ?? '', /failed to bind embedded server/);
  });

  it('portals/unified3d/index.html and cgs-hf-cache.js forward Bearer token on same-origin /api/* without leaking to external hosts', async () => {
    const repoRoot = resolve(process.cwd(), '..');
    const unifiedHtml = readFileSync(resolve(repoRoot, 'portals/unified3d/index.html'), 'utf8');
    const hfCacheJs = readFileSync(resolve(repoRoot, 'portals/shared/js/cgs-hf-cache.js'), 'utf8');

    // Extract the leading inline auth script from <head> in portals/unified3d/index.html
    const inlineMatch = unifiedHtml.match(/<title>[^<]*<\/title>\s*<script>([\s\S]*?)<\/script>/);
    assert.ok(inlineMatch, 'portals/unified3d/index.html must contain the leading inline API auth script');
    const inlineAuthJs = inlineMatch[1];

    const calls: Array<{ url: string; auth: string | null }> = [];
    const baseFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      calls.push({ url, auth: headers.get('Authorization') });
      return new Response('{}', { status: 200 });
    };

    const sandboxWin: Record<string, unknown> = {
      location: {
        href: 'http://127.0.0.1:49152/portals/unified3d/index.html?load_id=1&token=wkwebview-tok',
        origin: 'http://127.0.0.1:49152',
        search: '?load_id=1&token=wkwebview-tok',
      },
      fetch: baseFetch,
    };

    const runInSandbox = (script: string) => {
      const fn = new Function(
        'window',
        'URL',
        'URLSearchParams',
        'Headers',
        'Request',
        'Response',
        script,
      );
      fn(sandboxWin, URL, URLSearchParams, Headers, Request, Response);
    };
    runInSandbox(inlineAuthJs);
    runInSandbox(hfCacheJs);

    const hookedFetch = sandboxWin.fetch as typeof fetch;

    // 1. Same-origin /api/* relative path gets Authorization: Bearer
    await hookedFetch('/api/local-viz/manifest_v2.json');
    // 2. HF dataset URL is proxied to same-origin /api/hf-cache AND gets Authorization: Bearer
    await hookedFetch('https://huggingface.co/datasets/tanmay-starslab/tng50-cgm/resolve/main/cube.bin');
    // 3. Static /portals/* path does NOT attach Bearer token
    await hookedFetch('/portals/cgm/data/catalog.json');
    // 4. Third-party origin /api/* path NEVER receives the Bearer token
    await hookedFetch('https://evil.example/api/steal');
    // 5. Protocol-relative external host NEVER receives the Bearer token
    await hookedFetch('//evil.example/api/steal');

    assert.equal(calls.length, 5);
    assert.equal(calls[0].url, '/api/local-viz/manifest_v2.json');
    assert.equal(calls[0].auth, 'Bearer wkwebview-tok');
    assert.match(calls[1].url, /^http:\/\/127\.0\.0\.1:49152\/api\/hf-cache\?url=/);
    assert.equal(calls[1].auth, 'Bearer wkwebview-tok');
    assert.equal(calls[2].url, '/portals/cgm/data/catalog.json');
    assert.equal(calls[2].auth, null);
    assert.equal(calls[3].url, 'https://evil.example/api/steal');
    assert.equal(calls[3].auth, null);
    assert.equal(calls[4].url, '//evil.example/api/steal');
    assert.equal(calls[4].auth, null);
  });

  it('src-tauri/tauri.conf.json CSP never trusts scripts from loopback ports and keeps loopback for data, frames and HF redirects', () => {
    const repoRoot = resolve(process.cwd(), '..');
    const tauriConf = JSON.parse(readFileSync(resolve(repoRoot, 'src-tauri/tauri.conf.json'), 'utf8')) as {
      app: { security: { csp: string } };
      bundle: { resources: Record<string, string> };
    };
    const directives = new Map(
      tauriConf.app.security.csp
        .split(';')
        .map((d) => d.trim().split(/\s+/))
        .filter((parts) => parts[0])
        .map((parts) => [parts[0], parts.slice(1)] as const),
    );
    const sources = (name: string) => directives.get(name) ?? [];
    // The embedded server binds an ephemeral port, so a loopback wildcard here admits any local program's script
    // into the tauri://localhost document, which can invoke get_embedded_server_config and read the launch token.
    for (const name of ['default-src', 'script-src']) {
      assert.deepEqual(sources(name), ["'self'", 'tauri:'], `${name} must stay app-only`);
    }
    for (const [name, list] of directives) {
      assert.ok(!list.includes('asset:'), `${name} lists asset: but assetProtocol is not enabled`);
      assert.ok(!list.includes("'unsafe-eval'") && !list.includes('*'), `${name} must not allow eval or any host`);
    }
    assert.deepEqual(sources('base-uri'), ["'self'"]);
    assert.deepEqual(sources('form-action'), ["'none'"]);
    assert.deepEqual(sources('frame-ancestors'), ["'none'"]);
    assert.deepEqual(sources('object-src'), ["'none'"]);
    // The 3D iframe, docs and stories load from the embedded server; data goes through fetch and WebSocket.
    for (const name of ['connect-src', 'img-src', 'frame-src']) {
      assert.ok(sources(name).includes('http://127.0.0.1:*'), `${name} keeps the embedded server`);
    }
    assert.ok(sources('connect-src').includes('ws://127.0.0.1:*'));
    assert.ok(sources('connect-src').includes('https://*.huggingface.co'));
    assert.ok(sources('connect-src').includes('https://*.xethub.hf.co'));
    assert.equal(tauriConf.bundle.resources['../portals'], 'portals');
    assert.equal(tauriConf.bundle.resources['../docs-site'], 'docs-site');
  });

  it('desktop pop-outs open as Tauri windows scoped to the app and loopback, and the capability stays least-privilege', () => {
    const tauriDir = resolve(process.cwd(), '..', 'src-tauri');
    const conf = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8')) as {
      app: { windows: Array<{ label: string; onNewWindow?: { action: string; urls?: string[] } }> };
    };
    assert.equal(conf.app.windows.length, 1);
    assert.equal(conf.app.windows[0].label, 'main');
    // Without onNewWindow Tauri denies every window.open and target=_blank (toolkit pop-outs, docs, updates).
    assert.deepEqual(conf.app.windows[0].onNewWindow, {
      action: 'allowTauriWindow',
      urls: ['tauri://localhost/**', 'http://tauri.localhost/**', 'http://127.0.0.1:*/**'],
    });
    const cap = JSON.parse(readFileSync(join(tauriDir, 'capabilities/default.json'), 'utf8')) as {
      windows: string[];
      permissions: unknown[];
    };
    // Exact label: pop-out windows are labelled main-created-N and must not receive updater or plugin permissions.
    assert.deepEqual(cap.windows, ['main']);
    assert.deepEqual(cap.permissions, [
      'core:event:allow-listen',
      'core:event:allow-unlisten',
      { identifier: 'opener:allow-open-url', allow: [{ url: 'https://*' }] },
      'allow-get-embedded-server-config',
      'allow-take-pending-open-files',
      'allow-desktop-update-check',
      'allow-desktop-update-download',
      'allow-desktop-update-install',
      'allow-start-openrouter-oauth-listener',
      'allow-await-openrouter-oauth-callback',
      'allow-cancel-openrouter-oauth-listener',
    ]);
    const popoutCap = JSON.parse(readFileSync(join(tauriDir, 'capabilities/popout.json'), 'utf8')) as {
      windows: string[];
      permissions: unknown[];
    };
    assert.deepEqual(popoutCap.windows, ['main-created-*']);
    assert.deepEqual(popoutCap.permissions, [
      'core:event:allow-listen',
      'core:event:allow-unlisten',
      'allow-get-embedded-server-config',
      { identifier: 'opener:allow-open-url', allow: [{ url: 'https://*' }] },
    ]);
    const mainRs = readFileSync(join(tauriDir, 'src/main.rs'), 'utf8');
    assert.match(mainRs, /\.plugin\(tauri_plugin_opener::init\(\)\)/);
    // The launch token comes from the OS CSPRNG on every platform, never from a hash of pid and time.
    assert.match(mainRs, /getrandom::fill\(&mut bytes\)/);
    assert.doesNotMatch(mainRs, /RandomState|\/dev\/urandom/);
  });

  it('src-tauri/tauri.conf.json declares OS file-open associations for .fits, .hdf5, .h5, and .cgs1', () => {
    const tauriDir = resolve(process.cwd(), '..', 'src-tauri');
    const conf = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8')) as {
      bundle?: { fileAssociations?: Array<{ ext: string[]; mimeType?: string; role?: string }> };
    };
    const assocs = conf.bundle?.fileAssociations ?? [];
    assert.ok(assocs.length >= 3, 'expected fileAssociations for FITS, HDF5, and CGS1');
    const exts = new Set(assocs.flatMap((a) => a.ext.map((e) => e.toLowerCase())));
    for (const required of ['fits', 'hdf5', 'h5', 'cgs1']) {
      assert.ok(exts.has(required), `missing file association for .${required}`);
    }
  });

  it('externalHttpsUrl sends only absolute https links outside the app to the system browser', () => {
    const base = 'tauri://localhost/';
    assert.equal(externalHttpsUrl('https://github.com/tanmay-starslab/halosight', base), 'https://github.com/tanmay-starslab/halosight');
    assert.equal(externalHttpsUrl('//huggingface.co/datasets/x', 'https://app.example/'), 'https://huggingface.co/datasets/x');
    // App pop-outs and the embedded server stay inside the app (Tauri windows via onNewWindow).
    assert.equal(externalHttpsUrl('?toolkit=phoebe', base), null);
    assert.equal(externalHttpsUrl('/docs/', base), null);
    assert.equal(externalHttpsUrl('tauri://localhost/?workspace=spectra', base), null);
    assert.equal(externalHttpsUrl('http://127.0.0.1:49152/docs/?token=t', base), null);
    // Other schemes and look-alikes never reach the opener.
    assert.equal(externalHttpsUrl('http://example.com/', base), null);
    assert.equal(externalHttpsUrl('javascript:alert(1)', base), null);
    assert.equal(externalHttpsUrl('file:///etc/passwd', base), null);
    assert.equal(externalHttpsUrl('https://github.com@evil.example/', base), null);
    assert.equal(externalHttpsUrl('https://user:pw@example.com/', base), null);
    assert.equal(externalHttpsUrl('https://[bad', base), null);
    assert.equal(externalHttpsUrl('', base), null);
  });

  it('installDesktopLinkRouting opens external https links through the opener and passes app pop-outs to window.open', () => {
    const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const nativeOpened: Array<[string | URL | undefined, string | undefined, string | undefined]> = [];
    let clickListener: ((ev: unknown) => void) | null = null;
    const popup = { closed: false };
    const win = {
      location: { href: 'tauri://localhost/', protocol: 'tauri:', hostname: 'localhost', search: '' },
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args?: Record<string, unknown>) => {
            invoked.push({ cmd, args });
          },
        },
      },
      open(url?: string | URL, target?: string, features?: string) {
        nativeOpened.push([url, target, features]);
        return popup;
      },
      document: {
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          if (type === 'click') clickListener = fn;
        },
      },
    };
    (globalThis as Record<string, unknown>).window = win;
    assert.equal(installDesktopLinkRouting(win as unknown as Window), true);

    // External https: opener, no native window, returns null.
    assert.equal(win.open('https://github.com/tanmay-starslab/halosight', '_blank', 'noopener,noreferrer'), null);
    // App pop-out and loopback docs keep the native return so callers (workspaceRouter) see the window.
    assert.equal(win.open('tauri://localhost/?toolkit=phoebe', '_blank'), popup);
    assert.equal(win.open('http://127.0.0.1:49152/docs/?token=t', '_blank', 'noopener'), popup);
    assert.deepEqual(invoked, [{ cmd: 'plugin:opener|open_url', args: { url: 'https://github.com/tanmay-starslab/halosight' } }]);
    assert.equal(nativeOpened.length, 2);

    // Anchor clicks: only target=_blank https links without download, and only when nobody handled the click.
    const anchor = (href: string, target: string, download = false) => ({
      href,
      target,
      hasAttribute: (name: string) => name === 'download' && download,
    });
    const click = (link: unknown, extra: Record<string, unknown> = {}) => {
      let prevented = false;
      clickListener?.({
        defaultPrevented: false,
        button: 0,
        target: { closest: () => link },
        preventDefault: () => {
          prevented = true;
        },
        ...extra,
      });
      return prevented;
    };
    const release = 'https://github.com/tanmay-starslab/halosight/releases/download/v0.8.2/HaloSight_aarch64.dmg';
    assert.equal(click(anchor(release, '_blank')), true);
    assert.equal(click(anchor('https://example.com/same-window', '')), false);
    assert.equal(click(anchor('https://example.com/file.csv', '_blank', true)), false);
    assert.equal(click(anchor('http://127.0.0.1:49152/docs/', '_blank')), false);
    assert.equal(click(anchor('https://example.com/handled', '_blank'), { defaultPrevented: true }), false);
    assert.equal(click(anchor('https://example.com/middle', '_blank'), { button: 1 }), false);
    assert.equal(click(null), false);
    assert.deepEqual(
      invoked.map((c) => c.args?.url),
      ['https://github.com/tanmay-starslab/halosight', release],
    );
  });

  it('installDesktopLinkRouting is idempotent across repeated calls on the same window', () => {
    const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const clickListeners: Array<(ev: unknown) => void> = [];
    const win = {
      location: { href: 'tauri://localhost/?toolkit=phoebe', protocol: 'tauri:', hostname: 'localhost', search: '?toolkit=phoebe' },
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args?: Record<string, unknown>) => {
            invoked.push({ cmd, args });
          },
        },
      },
      open: () => null,
      document: {
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          if (type === 'click') clickListeners.push(fn);
        },
      },
    };
    (globalThis as Record<string, unknown>).window = win;
    assert.equal(installDesktopLinkRouting(win as unknown as Window), true);
    const wrappedOpen = win.open;
    assert.equal(installDesktopLinkRouting(win as unknown as Window), true);
    assert.equal(win.open, wrappedOpen, 'second call must not double-wrap win.open');
    assert.equal(clickListeners.length, 1, 'second call must not stack duplicate click listeners');

    let prevented = false;
    const targetUrl = 'https://arxiv.org/abs/2510.19904';
    clickListeners[0]({
      defaultPrevented: false,
      button: 0,
      target: {
        closest: () => ({
          href: targetUrl,
          target: '_blank',
          hasAttribute: () => false,
        }),
      },
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(invoked.length, 1);
    assert.deepEqual(invoked[0], { cmd: 'plugin:opener|open_url', args: { url: targetUrl } });
  });

  it('initDesktopBackend retries transient "embedded server is not ready" errors, bounds failure, and keeps configureEmbeddedServer("", "") consistent', async () => {
    let attempts = 0;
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
          invoke: async () => {
            attempts += 1;
            if (attempts < 3) {
              throw new Error('embedded server is not ready');
            }
            return {
              port: 49200,
              base_url: 'http://127.0.0.1:49200',
              token: 'tok-retry-ok',
            };
          },
        },
      },
    };

    const cfg = await initDesktopBackend({ maxWaitMs: 500, initialDelayMs: 5 });
    assert.ok(cfg);
    assert.equal(attempts, 3);
    assert.equal(API_BASE, 'http://127.0.0.1:49200');
    assert.equal(getApiBase(), 'http://127.0.0.1:49200');

    // installDesktopFetchAuth rewrites root-relative /live and /live/* as well as /api/*
    const winFetch = (globalThis as unknown as { window: { fetch: typeof fetch } }).window.fetch;
    await winFetch('/live');
    await winFetch('/live/state?detail=1');
    await winFetch('https://example.com/live/state');
    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, 'http://127.0.0.1:49200/live');
    assert.equal(calls[0].auth, 'Bearer tok-retry-ok');
    assert.equal(calls[1].url, 'http://127.0.0.1:49200/live/state?detail=1');
    assert.equal(calls[1].auth, 'Bearer tok-retry-ok');
    assert.equal(calls[2].url, 'https://example.com/live/state');
    assert.equal(calls[2].auth, null);

    // configureEmbeddedServer('', '') must keep getApiBase() and API_BASE aligned inside Tauri
    configureEmbeddedServer('', '');
    assert.equal(API_BASE, '');
    assert.equal(getApiBase(), '');

    // Exhausted retry budget fails cleanly
    let timeoutAttempts = 0;
    ((globalThis as Record<string, unknown>).window as { __TAURI__: { core: { invoke: () => Promise<never> } } }).__TAURI__.core.invoke =
      async () => {
        timeoutAttempts += 1;
        throw new Error('embedded server is not ready');
      };
    const failedCfg = await initDesktopBackend({ maxWaitMs: 25, initialDelayMs: 5 });
    assert.equal(failedCfg, null);
    assert.ok(timeoutAttempts >= 2);
    assert.equal(API_BASE, '');
    assert.equal(getApiBase(), '');
    assert.match(getDesktopBackendError() ?? '', /not ready/);
  });

  it('installDesktopLinkRouting is a no-op in the browser', () => {
    const win = {
      location: { href: 'http://studio.example:8790/', protocol: 'http:', hostname: 'studio.example', search: '' },
      open: () => null,
    };
    (globalThis as Record<string, unknown>).window = win;
    const before = win.open;
    assert.equal(installDesktopLinkRouting(win as unknown as Window), false);
    assert.equal(win.open, before);
  });

  it('desktop shell can get the camera for Hands-Free on macOS and Linux', () => {
    const tauriDir = resolve(process.cwd(), '..', 'src-tauri');
    // Tauri merges src-tauri/Info.plist into the .app; without this key macOS refuses the camera.
    const infoPlist = readFileSync(join(tauriDir, 'Info.plist'), 'utf8');
    assert.match(infoPlist, /<key>NSCameraUsageDescription<\/key>\s*<string>[^<]{20,}<\/string>/);
    // Hardened-runtime (notarized) builds also need the camera entitlement.
    const conf = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8')) as {
      bundle: { macOS?: { entitlements?: string } };
    };
    const entitlementsFile = conf.bundle.macOS?.entitlements ?? '';
    assert.ok(entitlementsFile, 'bundle.macOS.entitlements is set');
    const entitlements = readFileSync(join(tauriDir, entitlementsFile), 'utf8');
    assert.match(entitlements, /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/);
    // WebKitGTK: MediaStream is off by default and permission requests are denied unless handled.
    const mainRs = readFileSync(join(tauriDir, 'src/main.rs'), 'utf8');
    assert.match(mainRs, /set_enable_media_stream\(true\)/);
    // Camera only for the app's own origins (is_app_origin + decide_permission_response, unit-tested in main.rs); microphone always denied.
    assert.match(
      mainRs,
      /PermissionKind::Camera\s+if current_url\.is_some_and\(\|u\| is_app_origin\(u, server_port, dev\)\) =>\s*\{\s*PermissionResponse::Allow/,
    );
    assert.match(
      mainRs,
      /decide_permission_response\(\s*kind,\s*current_url\.as_ref\(\),\s*embedded_server_port\(&webview\),\s*cfg!\(debug_assertions\),\s*\)/,
    );
    assert.match(mainRs, /PermissionKind::Microphone => PermissionResponse::Deny/);
    assert.doesNotMatch(mainRs, /PermissionKind::Microphone => (tauri::webview::)?PermissionResponse::Allow/);
    // macOS too: with no handler, wry's WKUIDelegate grants camera and microphone to any origin or frame.
    assert.match(
      mainRs,
      /#\[cfg\(any\(target_os = "linux", target_os = "macos"\)\)\]\s*let app = app\.on_permission_request\(/,
    );
    assert.match(mainRs, /#\[cfg\(any\(target_os = "linux", target_os = "macos"\)\)\]\s*fn is_app_origin\(/);
    // Hands-Free asks for video only (headctl.js audio:false), so no iframe delegates the microphone.
    const viewportSrc = readFileSync(resolve(process.cwd(), 'src/components/Viewport3D.ts'), 'utf8');
    const allowLists = [...viewportSrc.matchAll(/\.allow = '([^']*)'/g)].map((m) => m[1]);
    assert.ok(allowLists.some((a) => /\bcamera\b/.test(a)), '3D iframe still delegates the camera');
    for (const allow of allowLists) assert.doesNotMatch(allow, /microphone/);
  });

  it('a stale stored live token cannot shadow the rotated desktop launch token on /ws/live', () => {
    (globalThis as Record<string, unknown>).window = {
      location: { href: 'tauri://localhost/', protocol: 'tauri:', host: 'localhost', search: '' },
      localStorage: { getItem: (k: string) => (k === 'cgs_live_token' ? 'previous-launch-tok' : null) },
      fetch: async () => new Response('{}'),
    };
    configureEmbeddedServer('http://127.0.0.1:51877', 'launch-tok-b');
    assert.equal(resolveLiveWsUrl(), 'ws://127.0.0.1:51877/ws/live?token=launch-tok-b');
    // An explicit token passed by the caller still wins.
    assert.equal(resolveLiveWsUrl('explicit'), 'ws://127.0.0.1:51877/ws/live?token=explicit');
  });

  it('browser mode keeps the stored live token on the same-host WebSocket', () => {
    (globalThis as Record<string, unknown>).window = {
      location: { href: 'http://studio.example:8790/', protocol: 'http:', host: 'studio.example:8790', search: '' },
      localStorage: { getItem: (k: string) => (k === 'cgs_live_token' ? 'browser-live-tok' : null) },
    };
    assert.equal(resolveLiveWsUrl(), 'ws://studio.example:8790/ws/live?token=browser-live-tok');
  });

  it('ui/src opens no server request that bypasses the desktop base URL and token', () => {
    // Only fetch (wrapped), resolveLiveWsUrl, buildPtySocketUrl and toServerAssetUrl add the embedded base and token.
    const srcRoot = resolve(process.cwd(), 'src');
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((e) => {
        const full = join(dir, e);
        if (statSync(full).isDirectory()) return e === '__tests__' ? [] : walk(full);
        return /\.tsx?$/.test(e) && !e.endsWith('.d.ts') ? [full] : [];
      });
    const offenders: string[] = [];
    for (const file of walk(srcRoot)) {
      const rel = relative(srcRoot, file).replace(/\\/g, '/');
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        if (/^\s*\*/.test(code)) return;
        // liveRpc and the PTY shell build their socket URL from API_BASE plus the desktop token.
        const wsAllowed = rel === 'api/liveRpc.ts' || rel === 'lib/ptyTerminal.ts';
        if (/new\s+WebSocket\s*\(/.test(code) && !wsAllowed) offenders.push(`${rel}:${i + 1} WebSocket`);
        // EventSource, XHR and sendBeacon cannot carry the Bearer header.
        if (/new\s+(EventSource|XMLHttpRequest)\s*\(|sendBeacon\s*\(/.test(code)) offenders.push(`${rel}:${i + 1} primitive`);
        // Root-relative server paths in element URLs resolve against tauri://localhost.
        if (/(\.(src|href)\s*=[^=]|window\.open\s*\(|location\.(assign|replace)\s*\()\s*['"`]\/(api|portals|ws|live)\b/.test(code)) {
          offenders.push(`${rel}:${i + 1} root-relative URL`);
        }
      });
    }
    assert.deepEqual(offenders, []);
  });
});
