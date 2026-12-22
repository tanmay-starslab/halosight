// Uses HaloSight's zero-dependency node:test runner (ui/scripts/run-tests.mjs; no vitest in ui/package.json).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../test/domHarness';
import {
  buildBreadcrumbs,
  filterBrowseEntries,
  formatEntryBadge,
  isWithinAllowedRoots,
  labelForAllowedRoot,
  LocalDataBrowserModal,
  sanitizeBrowsePath,
  type UpstreamBrowseEntry,
} from '../components/LocalDataBrowserModal';
import {
  buildSafeDeepLinkUrl,
  parseRecentProjectsPayload,
  ProjectBundleModal,
  sanitizeDownloadFilename,
} from '../components/ProjectBundleModal';
import { sanitizeProjectBundle } from '../lib/projectBundle';

const LT = String.fromCharCode(60);
const SCRIPT_OPEN = `${LT}script>`;
const SCRIPT_CLOSE = `${LT}/script>`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeMouseEvent(
  win: { MouseEvent: new (type: string, init?: { bubbles?: boolean; button?: number }) => unknown },
  type: string,
): Event {
  return new win.MouseEvent(type, { bubbles: true, button: 0 }) as Event;
}

function makeKeyEvent(
  win: {
    KeyboardEvent: new (
      type: string,
      init?: { key: string; bubbles?: boolean; cancelable?: boolean; isComposing?: boolean },
    ) => unknown;
  },
  key: string,
  extra?: { isComposing?: boolean },
): KeyboardEvent {
  return new win.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...extra,
  }) as KeyboardEvent;
}

function makeSampleEntries(): UpstreamBrowseEntry[] {
  return [
    {
      name: 'DD0010',
      path: '/scratch/researcher/sim/DD0010',
      is_dir: true,
      is_yt_loadable: true,
      kind: 'yt_directory',
      size_bytes: null,
    },
    {
      name: 'sub_dir',
      path: '/scratch/researcher/sim/sub_dir',
      is_dir: true,
      is_yt_loadable: false,
      kind: 'directory',
      size_bytes: null,
    },
    {
      name: 'halo..cutout.hdf5',
      path: '/scratch/researcher/sim/halo..cutout.hdf5',
      is_dir: false,
      is_yt_loadable: false,
      kind: 'hdf5',
      size_bytes: 2048,
    },
  ];
}

function flushAsync(): Promise<void> {
  return new Promise((r) => setTimeout(r, 20));
}

describe('LocalDataBrowserModal hardening', () => {
  it('sanitizes browse paths and blocks traversal and control characters', () => {
    assert.deepEqual(sanitizeBrowsePath(undefined), { ok: true, path: undefined });
    assert.deepEqual(sanitizeBrowsePath(null), { ok: true, path: undefined });
    assert.deepEqual(sanitizeBrowsePath('   '), { ok: true, path: undefined });
    assert.deepEqual(sanitizeBrowsePath('  /scratch/researcher/halo..cutout.hdf5  '), {
      ok: true,
      path: '/scratch/researcher/halo..cutout.hdf5',
    });

    assert.equal(sanitizeBrowsePath('../etc/passwd').ok, false);
    assert.equal(sanitizeBrowsePath('/scratch/researcher/../../etc/passwd').ok, false);
    assert.equal(sanitizeBrowsePath('a\\..\\b').ok, false);
    assert.equal(sanitizeBrowsePath('/scratch\0/evil').ok, false);
    assert.equal(sanitizeBrowsePath('/scratch\n/evil').ok, false);
    assert.equal(sanitizeBrowsePath(`/${'a'.repeat(4097)}`).ok, false);
    assert.equal(sanitizeBrowsePath(123 as unknown as string).ok, false);
  });

  it('prevents traversal bypass in isWithinAllowedRoots and buildBreadcrumbs', () => {
    const roots = ['/scratch/researcher'];
    assert.equal(isWithinAllowedRoots('/scratch/researcher/sim', roots), true);
    assert.equal(isWithinAllowedRoots('/scratch/researcher/../../etc/passwd', roots), false);
    assert.equal(isWithinAllowedRoots('scratch/researcher/sim', roots), false);
    assert.equal(isWithinAllowedRoots('/scratch/researcher\0/sim', roots), false);
    assert.equal(isWithinAllowedRoots('/scratch/researcher', []), false);
    assert.equal(isWithinAllowedRoots('/home/user', ['/']), true);

    assert.deepEqual(buildBreadcrumbs('relative/path', roots), []);
    assert.deepEqual(buildBreadcrumbs('/bad\0/path', roots), []);
    assert.deepEqual(
      buildBreadcrumbs('/scratch/researcher/../../etc', roots).map((s) => [s.path, s.navigable]),
      [['/etc', false]],
    );
    assert.equal(labelForAllowedRoot('\0bad'), 'Root');
    assert.deepEqual(
      filterBrowseEntries(null as unknown as UpstreamBrowseEntry[], 'all', ''),
      [],
    );
    assert.deepEqual(
      formatEntryBadge({
        name: null as unknown as string,
        path: '/x',
        is_dir: false,
        is_yt_loadable: false,
        kind: '',
        size_bytes: null,
      }),
      { label: 'File', variant: 'file' },
    );
  });

  it('handles backdrop drag guard, Escape, ARIA option roles, root / active state, and destroy', async () => {
    await withDom(async ({ window, document }) => {
      const signals: AbortSignal[] = [];
      let callIdx = 0;
      const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
        callIdx += 1;
        if (init?.signal) signals.push(init.signal);
        if (callIdx === 1) {
          return makeJsonResponse({
            dir: '/scratch/researcher/sim',
            parent: '/scratch/researcher',
            allowed_roots: ['/', '/scratch/researcher'],
            entries: makeSampleEntries(),
            truncated: true,
            total_entries: 99,
          });
        }
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            rej(err);
          });
        });
      }) as typeof fetch;

      const modal = new LocalDataBrowserModal({ fetcher });
      modal.open({ initialDir: '/scratch/researcher/sim' });
      await flushAsync();

      const dialog = modal.el.querySelector('[role="dialog"]')!;
      assert.equal(dialog.getAttribute('tabindex'), '-1');
      assert.equal(modal.el.querySelectorAll('[title]').length, 0);
      assert.ok(!/[\u00b7\u2022]/.test(modal.el.textContent ?? ''));

      const rootPills = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('.ldb-root-pill'));
      assert.equal(rootPills[0].classList.contains('active'), true, 'root / pill must match nested dirs');
      assert.equal(rootPills[0].getAttribute('aria-pressed'), 'true');

      const options = modal.el.querySelectorAll('[role="listbox"] [role="option"]');
      assert.equal(options.length, 3);
      assert.equal(
        modal.el.querySelector('.ldb-banner-warn')?.getAttribute('aria-live'),
        'polite',
      );

      // Drag from dialog onto backdrop must NOT close
      dialog.dispatchEvent(makeMouseEvent(window, 'mousedown'));
      modal.el.dispatchEvent(makeMouseEvent(window, 'mouseup'));
      modal.el.dispatchEvent(makeMouseEvent(window, 'click'));
      assert.equal(modal.isOpen(), true);

      // Default-prevented Escape must NOT close
      const preventedEsc = makeKeyEvent(window, 'Escape');
      preventedEsc.preventDefault();
      document.dispatchEvent(preventedEsc);
      assert.equal(modal.isOpen(), true);

      // Unhandled Escape closes cleanly
      document.dispatchEvent(makeKeyEvent(window, 'Escape'));
      assert.equal(modal.isOpen(), false);
      assert.equal(modal.el.getAttribute('aria-hidden'), 'true');

      // Direct backdrop click closes when reopened, aborting in-flight fetch
      modal.open({ initialDir: '/scratch/researcher/slow' });
      assert.equal(signals.length, 2);
      assert.equal(signals[1].aborted, false);
      modal.el.dispatchEvent(makeMouseEvent(window, 'mousedown'));
      modal.el.dispatchEvent(makeMouseEvent(window, 'mouseup'));
      modal.el.dispatchEvent(makeMouseEvent(window, 'click'));
      assert.equal(modal.isOpen(), false);
      assert.equal(signals[1].aborted, true);

      // Destroy removes element and blocks future open()
      modal.destroy();
      assert.equal(modal.el.isConnected, false);
      modal.open({ initialDir: '/scratch/researcher' });
      assert.equal(modal.isOpen(), false);
      assert.equal(signals.length, 2, 'destroyed modal must not issue fetches');
    });
  });

  it('rejects traversal paths without fetching, blocks unsafe entries, escapes errors, and guards stale rejections', async () => {
    await withDom(async ({ window, document }) => {
      const seenUrls: string[] = [];
      const slowReq = deferred<Response>();
      const xss = `${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}`;
      let mode: 'normal' | 'html500' | 'xss500' | 'badjson' | 'slow' = 'normal';

      const fetcher = (async (input: RequestInfo | URL) => {
        seenUrls.push(String(input));
        if (mode === 'html500') {
          return new Response(`<html>${xss}</html>`, { status: 500 });
        }
        if (mode === 'xss500') {
          return makeJsonResponse({ error: `${xss}\n${'e'.repeat(700)}` }, 403);
        }
        if (mode === 'badjson') {
          return makeJsonResponse({ dir: '/scratch', entries: 'not-an-array' }, 200);
        }
        if (mode === 'slow') {
          return slowReq.promise;
        }
        return makeJsonResponse({
          dir: '/scratch/researcher/sim',
          parent: '/scratch/researcher/../etc',
          allowed_roots: ['/scratch/researcher', '/scratch/../../etc'],
          entries: [
            ...makeSampleEntries(),
            {
              name: `bad-${xss}.fits`,
              path: '/scratch/researcher/../../etc/passwd',
              is_dir: false,
              is_yt_loadable: false,
              kind: 'fits',
              size_bytes: 10,
            },
            {
              name: `safe-${xss}.fits`,
              path: '/scratch/researcher/sim/safe.fits',
              is_dir: false,
              is_yt_loadable: false,
              kind: 'fits',
              size_bytes: 10,
            },
          ],
          truncated: false,
          total_entries: 5,
        });
      }) as typeof fetch;

      const modal = new LocalDataBrowserModal({ fetcher });
      modal.open({ initialDir: '/scratch/researcher/sim' });
      await flushAsync();

      // Traversal entry and root are filtered out; double-dot filename stays allowed; XSS entry name is rendered safely as text
      const rows = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-entry-path]'));
      assert.equal(rows.some((r) => r.dataset.entryPath?.includes('/etc/passwd')), false);
      assert.equal(rows.some((r) => r.dataset.entryPath?.endsWith('/halo..cutout.hdf5')), true);
      assert.equal(modal.el.querySelectorAll('script').length, 0);
      assert.equal(modal.el.querySelectorAll('.ldb-root-pill').length, 1);
      assert.equal(
        modal.el.querySelector<HTMLButtonElement>('[data-action="parent"]')?.disabled,
        true,
        'unsafe parent traversal path must be dropped',
      );

      // Submitting traversal path via form shows error banner without fetching
      const beforeCount = seenUrls.length;
      const dirInput = modal.el.querySelector<HTMLInputElement>('[data-input="dir-path"]')!;
      dirInput.value = '/scratch/researcher/../../etc/passwd';
      modal.el.querySelector<HTMLFormElement>('[data-form="path"]')!.dispatchEvent(
        new window.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event,
      );
      await flushAsync();
      assert.equal(seenUrls.length, beforeCount, 'traversal input must not trigger fetch');
      assert.match(modal.el.querySelector('.ldb-banner-error')?.textContent ?? '', /traversal/i);

      // HTML 500 error body produces clean HTTP fallback error
      mode = 'html500';
      await modal.browseDirectory('/scratch/researcher/html500');
      assert.match(modal.el.querySelector('.ldb-banner-error')?.textContent ?? '', /HTTP 500/);

      // Oversized XSS JSON error is stripped, escaped, and clamped to <= 500 chars
      mode = 'xss500';
      await modal.browseDirectory('/scratch/researcher/xss500');
      assert.equal(modal.el.querySelectorAll('script').length, 0);
      const errSpanText = modal.el.querySelector('.ldb-banner-error span')?.textContent ?? '';
      assert.ok(errSpanText.length <= 500, `error text length ${errSpanText.length} must be <= 500`);
      assert.ok(!errSpanText.includes('\n'));

      // Malformed listing response fails safely
      mode = 'badjson';
      await modal.browseDirectory('/scratch/researcher/badjson');
      assert.match(
        modal.el.querySelector('.ldb-banner-error')?.textContent ?? '',
        /Invalid directory listing/i,
      );

      // Non-AbortError rejection from stale request after close must NOT overwrite state
      mode = 'slow';
      const pending = modal.browseDirectory('/scratch/researcher/slow');
      modal.close({ silent: true });
      slowReq.reject(new Error('late network failure'));
      await pending;
      assert.equal(modal.isOpen(), false);
      assert.equal(
        Boolean(modal.el.querySelector('.ldb-banner-error span')?.textContent?.includes('late network')),
        false,
      );

      // Reopen for keyboard navigation check
      mode = 'normal';
      modal.open({ initialDir: '/scratch/researcher/sim' });
      await flushAsync();
      const searchInput = modal.el.querySelector<HTMLInputElement>('[data-input="search"]')!;
      searchInput.focus();
      searchInput.dispatchEvent(makeKeyEvent(window, 'ArrowDown'));
      assert.equal(modal.getSelectedEntry(), null, 'arrow keys ignored inside text input');

      (document.body as HTMLElement).focus();
      document.dispatchEvent(makeKeyEvent(window, 'ArrowDown', { isComposing: true }));
      assert.equal(modal.getSelectedEntry(), null, 'IME composing keydown ignored');

      document.dispatchEvent(makeKeyEvent(window, 'ArrowDown'));
      assert.equal(modal.getSelectedEntry()?.path, '/scratch/researcher/sim/DD0010');
      assert.equal(
        (document.activeElement as HTMLElement | null)?.getAttribute('data-entry-path'),
        '/scratch/researcher/sim/DD0010',
      );
      const optionRows = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      assert.equal(optionRows[0]?.getAttribute('tabindex'), '0');
      assert.ok(optionRows.slice(1).every((r) => r.getAttribute('tabindex') === '-1'));

      // Capture-phase Enter must not launch selected entry when focus is on another dialog button
      const closeBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="close"]')!;
      closeBtn.focus();
      const enterOnClose = makeKeyEvent(window, 'Enter');
      closeBtn.dispatchEvent(enterOnClose);
      assert.equal(enterOnClose.defaultPrevented, false);
      assert.equal(modal.isOpen(), true);
      modal.destroy();
    });
  });
});

describe('ProjectBundleModal hardening', () => {
  it('sanitizes download filenames and deep-link URLs safely', () => {
    assert.equal(
      sanitizeDownloadFilename('../../etc/passwd', 'fallback.bib'),
      'passwd',
    );
    assert.equal(
      sanitizeDownloadFilename('..\\dir\\my report:v1?.bib\r\n', 'fallback.bib'),
      'my-report-v1-.bib',
    );
    assert.equal(sanitizeDownloadFilename('..', 'fallback.bib'), 'fallback.bib');
    assert.equal(sanitizeDownloadFilename('   ', 'fallback.bib'), 'fallback.bib');
    assert.equal(sanitizeDownloadFilename(null, 'fallback.bib'), 'fallback.bib');
    assert.ok(sanitizeDownloadFilename(`${'a'.repeat(200)}.bib`, 'fallback.bib').length <= 120);

    const jsLink = buildSafeDeepLinkUrl('javascript:alert(1)');
    assert.equal(jsLink.includes('javascript:'), false);
    const dataLink = buildSafeDeepLinkUrl('data:text/html,hi');
    assert.equal(dataLink.includes('data:'), false);
    assert.equal(buildSafeDeepLinkUrl('mode=research\r\n&theme=dark'), '?mode=research&theme=dark');

    const recent = parseRecentProjectsPayload(
      JSON.stringify([
        {
          savedAtUtc: '2026-01-01T00:00:00Z\r\n',
          shortFnv1a: 'abcd\u00001234',
          deepLinkQuery: 'javascript:alert(1)',
          bundle: { title: 'Test Bundle' },
        },
      ]),
    );
    assert.equal(recent.length, 1);
    assert.equal(recent[0].savedAtUtc.includes('\r'), false);
    assert.equal(recent[0].shortFnv1a.includes('\0'), false);
    assert.equal(recent[0].deepLinkQuery.startsWith('?'), true);
    assert.equal(recent[0].deepLinkQuery.includes('javascript:'), false);
  });

  it('guards backdrop drag, Escape, ARIA tabpanels, abortable template/citation fetches, and revoke timers', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      const prevUrl = globalThis.URL;
      const tplDeferred = deferred<Response>();
      const tplSignals: AbortSignal[] = [];
      const citeSignals: AbortSignal[] = [];
      const revokedUrls: string[] = [];
      const downloadedNames: string[] = [];
      let blobCounter = 0;

      const origCreateEl = document.createElement.bind(document);
      document.createElement = ((tag: string) => {
        const el = origCreateEl(tag);
        if (tag.toLowerCase() === 'a') {
          const anchor = el as HTMLAnchorElement;
          anchor.click = () => {
            downloadedNames.push(anchor.download);
          };
        }
        return el;
      }) as typeof document.createElement;

      const mockUrl = Object.assign(
        class MockURL extends prevUrl {},
        {
          createObjectURL: () => `blob:mock-${++blobCounter}`,
          revokeObjectURL: (u: string) => {
            revokedUrls.push(u);
          },
        },
      );
      globalThis.URL = mockUrl as unknown as typeof URL;

      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/project/templates')) {
          if (init?.signal) tplSignals.push(init.signal);
          return tplDeferred.promise;
        }
        if (url.includes('/api/project/export-citation')) {
          if (init?.signal) citeSignals.push(init.signal);
          return Promise.resolve(
            makeJsonResponse({
              filename: '../../evil/path/citations.bib',
              content: '@article{test,title={HaloSight}}',
            }),
          );
        }
        return Promise.resolve(makeJsonResponse({ error: 'offline' }, 503));
      }) as typeof fetch;

      const modal = new ProjectBundleModal({
        captureCurrentBundle: () => sanitizeProjectBundle({ title: 'Audit Bundle' }).bundle,
        applyProjectBundle: async () => {
          throw new Error('apply boom');
        },
        onCopyText: async () => {
          throw new Error('clipboard denied');
        },
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('save-restore');
        await flushAsync();

        // ARIA tabpanel linkage
        const tab1 = modal.el.querySelector('#pb-tab-save-restore')!;
        const pane1 = modal.el.querySelector('#pb-pane-save-restore')!;
        assert.equal(tab1.getAttribute('aria-controls'), 'pb-pane-save-restore');
        assert.equal(pane1.getAttribute('role'), 'tabpanel');
        assert.equal(pane1.getAttribute('aria-labelledby'), 'pb-tab-save-restore');

        // Rejected onCopyText does not throw unhandled rejection
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-deeplink"]')?.click();
        await flushAsync();

        // Drag from card to backdrop must NOT close
        const card = modal.el.querySelector('.pb-card')!;
        card.dispatchEvent(makeMouseEvent(window, 'mousedown'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'mouseup'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'click'));
        assert.equal(modal.isOpen(), true);

        // Citation export sanitizes traversal filename and tracks revoke timer
        modal.el.querySelector<HTMLButtonElement>('[data-action="download-bibtex"]')?.click();
        await flushAsync();
        assert.deepEqual(downloadedNames, ['citations.bib']);
        assert.equal(citeSignals.length, 1);

        // Default-prevented Escape is ignored; unhandled Escape closes and aborts template fetch
        const preventedEsc = makeKeyEvent(window, 'Escape');
        preventedEsc.preventDefault();
        document.dispatchEvent(preventedEsc);
        assert.equal(modal.isOpen(), true);

        document.dispatchEvent(makeKeyEvent(window, 'Escape'));
        assert.equal(modal.isOpen(), false);
        assert.equal(tplSignals.length, 1);
        assert.equal(tplSignals[0].aborted, true);

        // Late template response must not populate grid after close
        tplDeferred.resolve(
          makeJsonResponse({
            templates: [
              {
                template_id: 't1',
                name: `${SCRIPT_OPEN}x${SCRIPT_CLOSE}`,
                category: 'CGM',
                scale_badge: 'CGM',
                summary: 'sum',
                deep_link_query: '?mode=research',
                bundle: sanitizeProjectBundle({ title: 'Tpl' }).bundle,
              },
            ],
          }),
        );
        await flushAsync();
        assert.equal(modal.el.querySelectorAll('[data-template-card]').length, 0);

        // Destroy revokes pending tracked blob URL immediately and blocks reopen
        modal.destroy();
        assert.ok(revokedUrls.includes('blob:mock-1'), 'destroy must revoke pending blob URLs');
        assert.equal(modal.el.isConnected, false);
        modal.open('save-restore');
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
        globalThis.URL = prevUrl;
      }
    });
  });

  it('rejects prototype-polluting JSON, non-object roots, and malformed validation responses on import', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      let fetchCount = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/project/validate')) {
          fetchCount += 1;
          return makeJsonResponse({ valid: true, errors: [], warnings: [] }, 200);
        }
        return makeJsonResponse({ templates: [] }, 200);
      }) as typeof fetch;

      const modal = new ProjectBundleModal({
        captureCurrentBundle: () => sanitizeProjectBundle({ title: 'Import Audit' }).bundle,
        applyProjectBundle: () => {},
        onCopyText: async () => true,
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('save-restore');
        await flushAsync();
        const beforeFetch = fetchCount;

        const fileInput = modal.el.querySelector<HTMLInputElement>('[data-slot="file-input"]')!;
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status-banner"]')!;

        const runImport = async (name: string, body: string) => {
          const fakeFile = {
            name,
            size: new TextEncoder().encode(body).byteLength,
            text: async () => body,
          };
          Object.defineProperty(fileInput, 'files', {
            value: [fakeFile],
            configurable: true,
          });
          fileInput.dispatchEvent(new Event('change'));
          await flushAsync();
        };

        await runImport('evil.cgsproj.json', '{"__proto__":{"polluted":true},"title":"X"}');
        assert.equal(fetchCount, beforeFetch, 'forbidden prototype key must be rejected before fetch');
        assert.match(statusEl.textContent ?? '', /Forbidden key/i);
        assert.equal(({} as Record<string, unknown>).polluted, undefined);

        await runImport('array.cgsproj.json', '[1,2,3]');
        assert.equal(fetchCount, beforeFetch, 'non-object root must be rejected before fetch');
        assert.match(statusEl.textContent ?? '', /JSON object/i);

        await runImport('valid.cgsproj.json', JSON.stringify(sanitizeProjectBundle({ title: 'OK' }).bundle));
        assert.equal(fetchCount, beforeFetch + 1);
        assert.match(statusEl.textContent ?? '', /failed schema validation/i);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('rejects oversized UTF-8 workspace session imports and filters malformed templates safely', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const xss = `${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}`;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/project/templates')) {
          return makeJsonResponse({
            templates: [
              null,
              { template_id: 'broken' },
              { template_id: 'bad-shape', bundle: { dataset: true, viewport: { layer: 123 } } },
              {
                template_id: 'bad-name',
                name: 123,
                category: 'CGM',
                scale_badge: 'CGM',
                summary: 'sum',
                deep_link_query: '?x=1',
                bundle: sanitizeProjectBundle({ title: 'Bad Name' }).bundle,
              },
              {
                template_id: 'good',
                name: `Safe ${xss}`,
                category: 'CGM',
                scale_badge: 'CGM',
                summary: `Summary ${xss}`,
                deep_link_query: 'javascript:alert(1)',
                bundle: sanitizeProjectBundle({ title: 'Good Template' }).bundle,
              },
            ],
          });
        }
        return makeJsonResponse({ error: 'offline' }, 503);
      }) as typeof fetch;

      const copied: string[] = [];
      const modal = new ProjectBundleModal({
        captureCurrentBundle: () => sanitizeProjectBundle({ title: 'Session Audit' }).bundle,
        applyProjectBundle: () => {},
        onCopyText: async (text) => {
          copied.push(text);
          return true;
        },
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('templates');
        await flushAsync();
        assert.equal(modal.el.querySelectorAll('[data-template-card]').length, 1);
        assert.equal(modal.el.querySelectorAll('script').length, 0);

        modal.el.querySelector<HTMLButtonElement>('[data-copy-template-link="good"]')?.click();
        await flushAsync();
        assert.equal(copied.length, 1);
        assert.equal(copied[0].includes('javascript:'), false);

        // Switch to Save tab and pass a deceptive file whose size property lies about UTF-8 byte count
        modal.el.querySelector<HTMLButtonElement>('[data-pb-tab="save-restore"]')?.click();
        const sessionInput = modal.el.querySelector<HTMLInputElement>('[data-slot="session-file-input"]')!;
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status-banner"]')!;
        Object.defineProperty(sessionInput, 'files', {
          value: [
            {
              name: 'huge.halosight.json',
              size: 10,
              text: async () => 'x'.repeat(130 * 1024),
            },
          ],
          configurable: true,
        });
        sessionInput.dispatchEvent(new Event('change'));
        await flushAsync();
        assert.match(statusEl.textContent ?? '', /exceeds maximum allowed size/i);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('dispose() sets destroyed and unbinds backdrop, and copyCurrentDeepLink skips notify after destroy', async () => {
    await withDom(async ({ document }) => {
      const copyDeferred = deferred<boolean>();
      let notifyCount = 0;
      const modal = new ProjectBundleModal({
        captureCurrentBundle: () => sanitizeProjectBundle({ title: 'Dispose Audit' }).bundle,
        applyProjectBundle: () => {},
        onCopyText: () => copyDeferred.promise,
        onNotify: () => {
          notifyCount += 1;
        },
      });
      document.body.appendChild(modal.el);

      modal.open('save-restore');
      modal.el.querySelector<HTMLButtonElement>('[data-action="copy-deeplink"]')?.click();
      modal.dispose();
      assert.equal(modal.isOpen(), false);
      assert.equal(modal.el.isConnected, false);

      copyDeferred.resolve(true);
      await flushAsync();
      assert.equal(notifyCount, 0, 'destroyed modal must not notify after late copy resolution');

      modal.open('save-restore');
      assert.equal(modal.isOpen(), false, 'disposed modal must remain destroyed');
    });
  });
});
