import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ION_CUBE_NOTE, noteLines } from '../lib/ionCubeModel';
import { withDom } from '../test/domHarness';
import {
  ArchiveCollectorModal,
  computeCircularMeanRaDeg,
  readJsonResponse,
  sanitizeArchiveSlug,
  tableToCsv,
  validateObsArchiveUrl,
  wrapRaDeltaDeg,
} from '../components/ArchiveCollectorModal';
import {
  FigureComposerModal,
  sanitizeRasterDataUrl,
  type FigureComposerContext,
} from '../components/FigureComposerModal';

const LT = String.fromCharCode(60);
const SCRIPT_TAG = `${LT}script>`;
const SCRIPT_END = `${LT}/script>`;

function makeComposerContext(
  overrides: Partial<FigureComposerContext> = {},
): FigureComposerContext {
  return {
    scale: 'CGM',
    galaxyLabel: 'TNG50-1',
    suite: 'TNG50',
    fieldLabel: 'density',
    colormap: 'viridis',
    fieldRange: [-5, 0],
    fieldUnit: 'log10 n_H',
    bKpc: 42.5,
    rVirKpc: 210,
    redshift: 0.25,
    resolvingPower: 20000,
    snr: 30,
    theme: 'dark',
    topIons: [{ label: 'O VI 1032', logN: 14.3 }],
    capture3dDataUrl: async () => null,
    captureSpectraCanvas: () => null,
    captureAnalysisCanvas: () => null,
    ...overrides,
  };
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

function makeEscapeEvent(
  win: { KeyboardEvent: new (type: string, init?: { key: string; bubbles?: boolean; cancelable?: boolean }) => unknown },
): Event {
  return new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as Event;
}

describe('ArchiveCollectorModal hardened helpers and offline lifecycle', () => {
  it('sanitizes export slugs safely', () => {
    assert.equal(sanitizeArchiveSlug('  COS-Halos / Pairs (2026)  '), 'cos-halos-pairs-2026');
    assert.equal(sanitizeArchiveSlug('---///...---'), 'tap-archive');
    assert.equal(sanitizeArchiveSlug(''), 'tap-archive');
    assert.equal(sanitizeArchiveSlug(null), 'tap-archive');
    assert.equal(sanitizeArchiveSlug('a'.repeat(120)).length, 64);
  });

  it('validates custom HTTPS archive URLs strictly against scheme, credentials, port, and allowlist', () => {
    const allowed = ['mast.stsci.edu', 'skyserver.sdss.org'];

    const ok = validateObsArchiveUrl('https://mast.stsci.edu/api/v0/spec.fits', allowed);
    assert.equal(ok.ok, true);

    const ok443 = validateObsArchiveUrl('https://skyserver.sdss.org:443/dr17/spec.csv', allowed);
    assert.equal(ok443.ok, true);

    const okTrailingDot = validateObsArchiveUrl('https://MAST.STSCI.EDU./spec.fits', allowed);
    assert.equal(okTrailingDot.ok, true);
    if (okTrailingDot.ok) {
      assert.equal(okTrailingDot.url, 'https://mast.stsci.edu/spec.fits');
    }

    // Fail closed on empty allowlist; default allowlist applies when omitted.
    assert.equal(validateObsArchiveUrl('https://evil.example.org/spec.fits', []).ok, false);
    assert.equal(validateObsArchiveUrl('https://mast.stsci.edu/spec.fits', []).ok, false);
    assert.equal(validateObsArchiveUrl('https://mast.stsci.edu/spec.fits').ok, true);
    assert.equal(validateObsArchiveUrl('https://evil.example.org/spec.fits').ok, false);

    assert.equal(validateObsArchiveUrl('', allowed).ok, false);
    assert.equal(validateObsArchiveUrl('not a url', allowed).ok, false);
    assert.equal(validateObsArchiveUrl('http://mast.stsci.edu/spec.fits', allowed).ok, false);
    assert.equal(validateObsArchiveUrl('javascript:alert(1)', allowed).ok, false);
    assert.equal(validateObsArchiveUrl('https://user:pass@mast.stsci.edu/spec.fits', allowed).ok, false);
    assert.equal(validateObsArchiveUrl('https://mast.stsci.edu:8443/spec.fits', allowed).ok, false);
    assert.equal(validateObsArchiveUrl('https://evil.example.org/spec.fits', allowed).ok, false);
    assert.equal(validateObsArchiveUrl('https://sub.mast.stsci.edu/spec.fits', allowed).ok, false);
  });

  it('guards circular mean, RA delta, readJsonResponse, and tableToCsv against invalid inputs', async () => {
    assert.equal(computeCircularMeanRaDeg([]), 0);
    assert.equal(computeCircularMeanRaDeg([Number.NaN, Number.POSITIVE_INFINITY]), 0);
    assert.equal(computeCircularMeanRaDeg([0, 180]), 0);
    const mean = computeCircularMeanRaDeg([359.5, Number.NaN, 0.5]);
    assert.ok(Math.min(mean, 360 - mean) < 1e-6);

    assert.equal(wrapRaDeltaDeg(Number.NaN, 10), 0);
    assert.equal(wrapRaDeltaDeg(10, Number.POSITIVE_INFINITY), 0);

    const longErr = 'x'.repeat(800);
    await assert.rejects(
      () => readJsonResponse(makeJsonResponse({ error: longErr }, 500)),
      (err: unknown) => err instanceof Error && err.message.length === 500,
    );

    const emptyCsv = tableToCsv({
      query_id: 'q',
      provider_id: 'simbad',
      provider_name: 'SIMBAD',
      preset_id: null,
      title: 'Empty',
      adql: 'SELECT 1',
      source_mode: 'offline_mirror',
      cache_hit: false,
      cache_key: 'abc',
      columns: [],
      rows: [],
      row_count: 0,
      citation: '',
      bibcode: '',
      bibtex: '',
      elapsed_ms: 0,
    });
    assert.equal(emptyCsv, '');
  });

  it('manages Escape, aria-hidden, tabpanel aria-labelledby, backdrop drag guard, and abort cleanup', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch;
      const abortedFlags: boolean[] = [];
      let closedCount = 0;

      globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal;
          if (sig) {
            sig.addEventListener('abort', () => {
              abortedFlags.push(true);
              const abortErr = new Error('aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          }
        })) as typeof fetch;

      const modal = new ArchiveCollectorModal({
        onClose: () => {
          closedCount += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.open('cone');
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        const panel = modal.el.querySelector('[role="tabpanel"]');
        assert.ok(panel, 'tabpanel element must exist');
        assert.equal(panel.getAttribute('aria-labelledby'), 'cgs-arch-tab-cone');

        const adqlTab = modal.el.querySelector<HTMLButtonElement>('[data-arch-tab="adql"]');
        assert.ok(adqlTab);
        assert.equal(adqlTab.getAttribute('aria-controls'), 'cgs-arch-tabpanel');
        adqlTab.click();
        assert.equal(panel.getAttribute('aria-labelledby'), 'cgs-arch-tab-adql');

        // Drag starting on card and releasing on backdrop must not close the modal.
        const card = modal.el.querySelector<HTMLElement>('.arch-card')!;
        card.dispatchEvent(makeMouseEvent(window, 'mousedown'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'mouseup'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'click'));
        assert.equal(modal.isOpen(), true, 'drag from card to backdrop must not close modal');

        // Escape closes via ModalFocusTrap and aborts in-flight fetches.
        document.dispatchEvent(makeEscapeEvent(window));
        assert.equal(modal.isOpen(), false);
        assert.equal(closedCount, 1);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.ok(abortedFlags.length >= 1, 'in-flight fetch must abort on close');

        // Direct backdrop click closes when re-opened.
        modal.open('cone');
        modal.el.dispatchEvent(makeMouseEvent(window, 'mousedown'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'mouseup'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'click'));
        assert.equal(modal.isOpen(), false);
        assert.equal(closedCount, 2);

        // Destroy removes node and blocks subsequent open().
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open('cone');
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('escapes error messages, rejects unsafe custom URLs and empty ADQL without fetching, and survives non-finite API data', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const seenUrls: string[] = [];
      const notices: Array<{ msg: string; sub?: string }> = [];
      const xssPayload = `${SCRIPT_TAG}alert(1)${SCRIPT_END}`;

      globalThis.fetch = (async (input: unknown) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes('/api/obs-archive/catalog')) {
          return makeJsonResponse({
            targets: [
              {
                id: 't1',
                name: 'Target A',
                survey: 'COS-Halos',
                archive: 'MAST',
                ra_deg: Number.NaN,
                dec_deg: 40.2,
                z_qso: 0.5,
                z_abs: 0.2,
                instrument: 'COS',
                grating: 'G130M',
                resolution_r: Number.NaN,
                snr_median: 20,
                wavelength_min_a: 1150,
                wavelength_max_a: 1450,
                featured_line: 'OVI 1032',
                rest_wavelength_a: 1031.926,
                band: 'FUV',
                fetch_url: 'https://mast.stsci.edu/spec.fits',
                citation: 'Test',
                bibcode: '2026Test',
                description: 'desc',
              },
              {
                id: 't2',
                name: 'Target B',
                survey: 'COS-Halos',
                archive: 'MAST',
                ra_deg: 140.1,
                dec_deg: -5.5,
                z_qso: 0.6,
                z_abs: 0.3,
                instrument: 'COS',
                grating: 'G160M',
                resolution_r: 18000,
                snr_median: 15,
                wavelength_min_a: 1400,
                wavelength_max_a: 1750,
                featured_line: 'CIV 1548',
                rest_wavelength_a: 1548.195,
                band: 'FUV',
                fetch_url: 'https://mast.stsci.edu/spec2.fits',
                citation: 'Test 2',
                bibcode: '2026Test2',
                description: 'desc 2',
              },
            ],
            allowlisted_hosts: ['mast.stsci.edu'],
            max_fetch_bytes: 16777216,
            cache_dir: '/tmp/cache',
          });
        }
        if (url.includes('/api/archive/providers')) {
          return makeJsonResponse({ error: xssPayload }, 500);
        }
        return makeJsonResponse({ error: 'unexpected fetch' }, 500);
      }) as typeof fetch;

      const modal = new ArchiveCollectorModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open('spectra');
        await new Promise((r) => setTimeout(r, 40));

        // XSS error payload from /api/archive/providers must render escaped, never as a script node.
        const alertEl = modal.el.querySelector('[role="alert"]');
        assert.ok(alertEl);
        assert.equal(alertEl.querySelectorAll('script').length, 0);
        assert.ok((alertEl.textContent ?? '').includes(xssPayload));

        // Duplicate survey buttons must be deduplicated cleanly.
        const surveyBtns = modal.el.querySelectorAll('[data-obs-survey="COS-Halos"]');
        assert.equal(surveyBtns.length, 1);

        // Unsafe custom URL must fail locally without calling /api/obs-archive/fetch.
        const fetchesBeforeUrl = seenUrls.filter((u) => u.includes('/api/obs-archive/fetch')).length;
        const urlInput = modal.el.querySelector<HTMLInputElement>('[data-bind="obs-custom-url"]')!;
        urlInput.value = 'http://mast.stsci.edu/insecure.fits';
        urlInput.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="fetch-obs-custom-url"]')!.click();
        await new Promise((r) => setTimeout(r, 10));
        const fetchesAfterUrl = seenUrls.filter((u) => u.includes('/api/obs-archive/fetch')).length;
        assert.equal(fetchesAfterUrl, fetchesBeforeUrl);
        assert.match(modal.el.querySelector('[role="alert"]')?.textContent ?? '', /Only HTTPS/);

        // Empty ADQL must fail locally without calling /api/archive/adql.
        modal.el.querySelector<HTMLButtonElement>('[data-arch-tab="adql"]')!.click();
        const adqlBefore = seenUrls.filter((u) => u.includes('/api/archive/adql')).length;
        const textarea = modal.el.querySelector<HTMLTextAreaElement>('[data-bind="adql"]')!;
        textarea.value = '   ';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="run-adql"]')!.click();
        await new Promise((r) => setTimeout(r, 10));
        const adqlAfter = seenUrls.filter((u) => u.includes('/api/archive/adql')).length;
        assert.equal(adqlAfter, adqlBefore);
        assert.match(modal.el.querySelector('[role="alert"]')?.textContent ?? '', /ADQL SELECT/);

        // Clipboard failure must not report success notification.
        const internal = modal as unknown as {
          activeTable: { bibtex: string } | null;
          copyBibtex: () => Promise<void>;
        };
        internal.activeTable = { bibtex: '@article{test2026}' };
        const origClipboard = Object.getOwnPropertyDescriptor(document, 'execCommand');
        Object.defineProperty(document, 'execCommand', {
          configurable: true,
          value: () => false,
        });
        try {
          await internal.copyBibtex();
        } finally {
          if (origClipboard) Object.defineProperty(document, 'execCommand', origClipboard);
          else delete (document as { execCommand?: unknown }).execCommand;
        }
        assert.ok(!notices.some((n) => n.msg === 'Copied ADS BibTeX'));

        // Non-string data.adql from cone-search and NaN pair_count / missing pairs must not crash.
        const internalState = modal as unknown as {
          adqlText: string;
          crossmatchResult: { pair_count: number; pairs: unknown[] } | null;
          renderBody: () => void;
          runAdqlQuery: () => Promise<void>;
          ingestActiveDataset: (usePairs?: boolean) => Promise<unknown>;
        };
        internalState.adqlText = undefined as unknown as string;
        await internalState.runAdqlQuery();
        assert.match(modal.el.querySelector('[role="alert"]')?.textContent ?? '', /ADQL SELECT/);

        modal.el.querySelector<HTMLButtonElement>('[data-arch-tab="crossmatch"]')!.click();
        internalState.crossmatchResult = { pair_count: Number.NaN, pairs: [] };
        internalState.renderBody();
        const ingestPairsBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="ingest-pairs"]');
        assert.equal(ingestPairsBtn?.disabled, true);
      } finally {
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });

  it('fails closed on custom URLs before catalog completes and clamps rest wavelength strictly above 10 A', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const postedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
      let releaseCatalog!: () => void;
      const catalogGate = new Promise<void>((r) => {
        releaseCatalog = r;
      });

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/obs-archive/catalog')) {
          await catalogGate;
          return makeJsonResponse({ targets: [], allowlisted_hosts: [], max_fetch_bytes: 16777216, cache_dir: '/tmp' });
        }
        if (url.includes('/api/obs-archive/fetch')) {
          postedBodies.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
          return makeJsonResponse({
            target_id: 'custom',
            name: 'Custom',
            source_mode: 'live_archive',
            citation: 'Test',
            instrument: 'COS',
            resolution_r: 20000,
            elapsed_ms: 5,
            spectrum: { n_pixels: 10, ew_milli_a: 100, snr_median: 15 },
          });
        }
        return makeJsonResponse({ providers: [], presets: [], cached_datasets: [], cache_dir: '', ingested_survey_count: 0 });
      }) as typeof fetch;

      const modal = new ArchiveCollectorModal();
      document.body.appendChild(modal.el);

      try {
        modal.open('spectra');
        // Before catalog completes, evil host must be rejected against DEFAULT_OBS_ARCHIVE_HOSTS.
        const urlInput = modal.el.querySelector<HTMLInputElement>('[data-bind="obs-custom-url"]')!;
        urlInput.value = 'https://evil.example.org/spec.fits';
        urlInput.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="fetch-obs-custom-url"]')!.click();
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(postedBodies.length, 0);
        assert.match(modal.el.querySelector('[role="alert"]')?.textContent ?? '', /allowlist/i);

        // Allowlisted URL with trailing dot normalizes host and rejects rest wavelength == 10.
        const waveInput = modal.el.querySelector<HTMLInputElement>('[data-bind="obs-custom-wave"]')!;
        waveInput.value = '10';
        waveInput.dispatchEvent(new Event('change', { bubbles: true }));
        urlInput.value = 'https://MAST.STSCI.EDU./spec.fits';
        urlInput.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="fetch-obs-custom-url"]')!.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(postedBodies.length, 1);
        assert.equal(postedBodies[0].body.url, 'https://mast.stsci.edu/spec.fits');
        assert.ok(Number(postedBodies[0].body.rest_wavelength_a) > 10);
      } finally {
        releaseCatalog();
        modal.destroy();
        globalThis.fetch = prevFetch;
      }
    });
  });
});

describe('FigureComposerModal hardened helpers and offline lifecycle', () => {
  it('sanitizes raster data URLs strictly and rejects SVG/script payloads', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    assert.equal(sanitizeRasterDataUrl(`  ${png}\n`), png);
    assert.equal(sanitizeRasterDataUrl('data:image/jpeg;base64,/9j/4AAQ'), 'data:image/jpeg;base64,/9j/4AAQ');
    assert.equal(sanitizeRasterDataUrl('data:image/svg+xml;base64,PHN2Zz4='), null);
    assert.equal(sanitizeRasterDataUrl(`data:image/png;base64,abc"${SCRIPT_TAG}`), null);
    assert.equal(sanitizeRasterDataUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeRasterDataUrl(null), null);
  });

  it('handles Escape, backdrop drag guard, retry timer cancellation, focus preservation on swap, and destroy cleanup', async () => {
    await withDom(async ({ window, document }) => {
      let closeCount = 0;
      let captureCalls = 0;
      const modal = new FigureComposerModal({
        getContext: () =>
          makeComposerContext({
            capture3dDataUrl: async () => {
              captureCalls += 1;
              return null;
            },
          }),
        onClose: () => {
          closeCount += 1;
        },
      });
      document.body.appendChild(modal.el);

      try {
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        modal.open();
        assert.equal(modal.isOpen(), true);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');

        // Drag from dialog card onto backdrop must not close.
        const card = modal.el.querySelector<HTMLElement>('.composer-card')!;
        card.dispatchEvent(makeMouseEvent(window, 'mousedown'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'mouseup'));
        modal.el.dispatchEvent(makeMouseEvent(window, 'click'));
        assert.equal(modal.isOpen(), true);

        // Swap panel 0 right and confirm tags stay canonical and focus remains in slot list.
        const swapRight0 = modal.el.querySelector<HTMLButtonElement>('[data-swap-right="0"]')!;
        swapRight0.click();
        const tagInputs = Array.from(
          modal.el.querySelectorAll<HTMLInputElement>('[data-slot-tag]'),
        );
        assert.equal(tagInputs[0].value, '(a)');
        assert.equal(tagInputs[1].value, '(b)');
        assert.ok(modal.el.querySelector('[data-composer-slots]')?.contains(document.activeElement));

        // Prototype keys must not change journal preset.
        const sel = modal.el.querySelector<HTMLSelectElement>('[data-composer-journal]')!;
        const opt = document.createElement('option');
        opt.value = 'constructor';
        sel.appendChild(opt);
        sel.value = 'constructor';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        assert.ok(modal.buildLatexSnippet().includes('figure*'));

        // Escape closes and cancels retry loop (>700 ms exceeds the 650 ms retry timer delay).
        const callsAtClose = captureCalls;
        document.dispatchEvent(makeEscapeEvent(window));
        assert.equal(modal.isOpen(), false);
        assert.equal(closeCount, 1);
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        await new Promise((r) => setTimeout(r, 800));
        assert.equal(captureCalls, callsAtClose);

        // Destroy prevents re-open and removes element.
        modal.destroy();
        assert.equal(modal.el.isConnected, false);
        modal.open();
        assert.equal(modal.isOpen(), false);
      } finally {
        modal.destroy();
      }
    });
  });

  it('says under the 3D view that its ions use an older model, only when they do', async () => {
    await withDom(async ({ document }) => {
      for (const note3d of [ION_CUBE_NOTE, '', undefined]) {
        const modal = new FigureComposerModal({ getContext: () => makeComposerContext({ note3d: note3d === undefined ? undefined : () => note3d }) });
        document.body.appendChild(modal.el);
        try {
          modal.open();
          assert.equal(modal.buildLatexSnippet().includes(ION_CUBE_NOTE), Boolean(note3d), 'caption');
          const svg = modal.buildVectorSvg();
          for (const line of noteLines(ION_CUBE_NOTE)) assert.equal(svg.includes(`>${line}</text>`), Boolean(note3d), line);
        } finally {
          modal.destroy();
        }
      }
    });
  });

  it('escapes SVG XML and LaTeX payloads, strips traversal/reserved slugs, and blocks SVG data URLs', async () => {
    await withDom(async ({ document }) => {
      const xssLabel = `../../CON & ${SCRIPT_TAG}x${SCRIPT_END} _#$%{}^~\\`;
      const modal = new FigureComposerModal({
        getContext: () =>
          makeComposerContext({
            galaxyLabel: xssLabel,
            fieldLabel: `temp ${SCRIPT_TAG}`,
            rVirKpc: Number.NaN,
            resolvingPower: Number.POSITIVE_INFINITY,
            snr: Number.NaN,
            capture3dDataUrl: async () => 'data:image/svg+xml;base64,PHN2Zz4=',
          }),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open();
        const svg = modal.buildVectorSvg();
        assert.ok(!svg.includes(SCRIPT_TAG), 'SVG output must escape script tag');
        assert.ok(!svg.includes('image/svg+xml'), 'SVG output must reject non-raster data URL');
        assert.ok(svg.includes('id="cgsActiveCmapGrad"'));
        assert.ok(svg.includes('&lt;script&gt;'));

        const tex = modal.buildLatexSnippet();
        assert.ok(tex.includes('\\&'));
        assert.ok(tex.includes('\\#'));
        assert.ok(tex.includes('\\$'));
        assert.ok(tex.includes('\\%'));
        assert.ok(tex.includes('\\_'));
        assert.ok(tex.includes('\\textbackslash{}'));
        const includeLine = tex.split('\n').find((l) => l.includes('\\includegraphics')) ?? '';
        const labelLine = tex.split('\n').find((l) => l.includes('\\label{')) ?? '';
        assert.ok(!includeLine.includes('..'), 'LaTeX includegraphics slug must not contain path traversal');
        assert.ok(!labelLine.includes('..'), 'LaTeX label slug must not contain path traversal');
        assert.ok(tex.includes('\\begin{figure*}'));
      } finally {
        modal.destroy();
      }
    });
  });

  it('handles throwing getContext(), failed clipboard copy, and null toBlob() gracefully', async () => {
    await withDom(async ({ document }) => {
      const notices: Array<{ msg: string; sub?: string }> = [];
      let shouldThrow = true;

      const modal = new FigureComposerModal({
        getContext: () => {
          if (shouldThrow) throw new Error('context unavailable');
          return makeComposerContext();
        },
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);

      try {
        modal.open();
        assert.match(
          modal.el.querySelector('[data-composer-status]')?.textContent ?? '',
          /context unavailable/,
        );

        modal.el.querySelector<HTMLButtonElement>('[data-composer-export-svg]')!.click();
        assert.match(
          modal.el.querySelector('[data-composer-status]')?.textContent ?? '',
          /SVG export failed/,
        );

        // Subsequent UI controls must not throw uncaught errors when lastCtx is null and getContext() throws.
        modal.el.querySelector<HTMLButtonElement>('[data-composer-layout="hero-1x2"]')!.click();
        modal.el.querySelector<HTMLButtonElement>('[data-composer-theme="light"]')!.click();
        const titleInput = modal.el.querySelector<HTMLInputElement>('[data-composer-title-input]')!;
        titleInput.value = 'Updated Title';
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
        const captionInput = modal.el.querySelector<HTMLTextAreaElement>('[data-composer-caption-input]')!;
        captionInput.value = 'Updated Caption';
        captionInput.dispatchEvent(new Event('input', { bubbles: true }));
        assert.match(
          modal.el.querySelector('[data-composer-status]')?.textContent ?? '',
          /context unavailable/,
        );

        shouldThrow = false;
        modal.close({ silent: true });
        modal.open();

        // Clipboard failure must not falsely announce copy success.
        const origExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
        Object.defineProperty(document, 'execCommand', {
          configurable: true,
          value: () => false,
        });
        try {
          modal.el.querySelector<HTMLButtonElement>('[data-composer-copy-latex]')!.click();
          await new Promise((r) => setTimeout(r, 20));
        } finally {
          if (origExec) Object.defineProperty(document, 'execCommand', origExec);
          else delete (document as { execCommand?: unknown }).execCommand;
        }
        assert.ok(!notices.some((n) => n.msg === 'Copied LaTeX figure snippet'));
        assert.match(
          modal.el.querySelector('[data-composer-status]')?.textContent ?? '',
          /unavailable/i,
        );

        // Null canvas toBlob() must show clean error status without throwing.
        const origToBlob = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback): void {
          cb(null);
        };
        try {
          modal.el.querySelector<HTMLButtonElement>('[data-composer-export-png]')!.click();
          await new Promise((r) => setTimeout(r, 20));
        } finally {
          HTMLCanvasElement.prototype.toBlob = origToBlob;
        }
        assert.match(
          modal.el.querySelector('[data-composer-status]')?.textContent ?? '',
          /PNG export failed/,
        );
      } finally {
        modal.destroy();
      }
    });
  });
});
