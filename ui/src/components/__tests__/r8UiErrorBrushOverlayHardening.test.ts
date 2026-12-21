import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ObsCrossmatchResult, ObsSurvey } from '../../api/client';
import { selectionStore } from '../../state/selection';
import { withDom } from '../../test/domHarness';
import { BrushOverlay, SubsetPillTray, type BrushPlotGeometry } from '../BrushOverlay';
import { ErrorBoundary, installGlobalErrorBoundary, isBenignRuntimeError, sanitizeErrorMessage } from '../ErrorBoundary';
import {
  ObsOverlayPicker,
  copyBibtexSafe,
  drawObsEnvelopeBand,
  drawObsPoints,
  formatObsPointTooltip,
  renderScorecardIntoElement,
} from '../ObsOverlayPicker';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function makeValidSurvey(overrides: Partial<ObsSurvey> = {}): ObsSurvey {
  return {
    id: 'r8_test_survey',
    name: 'R8 Test Survey',
    short_label: 'R8 Survey',
    citation: 'Test et al. 2026',
    bibcode: '2026ApJ...999....1R',
    bibtex: '@ARTICLE{r8test}',
    redshift_range: '0.1 - 0.3',
    domain: 'cgm_radial',
    x_label: 'b / R_vir',
    y_label: 'log10 N',
    x_unit: 'R_vir',
    y_unit: 'dex',
    ions: ['OVI', 'HI'],
    sub_samples: ['SF', 'Passive'],
    is_custom: false,
    points: [
      {
        x: 0.25,
        x_alt: 60,
        y: 14.4,
        y_err_lo: 0.1,
        y_err_hi: 0.12,
        limit_flag: 'detection',
        ion: 'OVI',
        sub_sample: 'SF',
        label: 'QSO-1',
      },
    ],
    bands: [],
    ...overrides,
  };
}

function trackWindowAndDocListeners(win: Window & typeof globalThis) {
  const active = new Set<string>();
  const ids = new Map<unknown, number>();
  const idOf = (fn: unknown): number => {
    if (!ids.has(fn)) ids.set(fn, ids.size + 1);
    return ids.get(fn)!;
  };
  const key = (target: string, type: string, fn: unknown, opts: unknown) => {
    const cap = typeof opts === 'boolean' ? opts : Boolean((opts as { capture?: boolean } | undefined)?.capture);
    return `${target}:${type}:${cap}:#${idOf(fn)}`;
  };
  for (const [label, target] of [
    ['window', win],
    ['document', win.document],
  ] as const) {
    const add = target.addEventListener.bind(target);
    const rem = target.removeEventListener.bind(target);
    target.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
      active.add(key(label, type, fn, opts));
      return add(type, fn, opts as AddEventListenerOptions);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
      active.delete(key(label, type, fn, opts));
      return rem(type, fn, opts as EventListenerOptions);
    }) as typeof target.removeEventListener;
  }
  return active;
}

describe('R8 Track 8 Wave 7 PR B: ErrorBoundary hardening', () => {
  it('strips HTML/XSS payloads, ANSI escapes, BiDi controls, and redacts secrets idempotently', () => {
    const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'sig123456'].join('.');
    const fakeSk = ['sk', 'proj', 'supersecretkey987654321'].join('-');
    const fakeGhp = ['ghp', '1234567890abcdef123456'].join('_');
    const pemHeader = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
    const pemFooter = ['-----END', 'PRIVATE', 'KEY-----'].join(' ');
    const pem = [pemHeader, 'MIIEvgIBADANBgkqhkiG', pemFooter].join('\n');

    assert.equal(sanitizeErrorMessage('<img src=x onerror=alert(1)>', 'Fallback msg'), 'Fallback msg');
    assert.equal(sanitizeErrorMessage('<svg/onload=alert(1)>', 'Fallback msg'), 'Fallback msg');
    assert.equal(
      sanitizeErrorMessage('<script>fetch("https://evil.test?token=abc123")</script>Request failed'),
      'Request failed',
    );
    assert.equal(
      sanitizeErrorMessage('<!DOCTYPE html><html><head><title>502 Bad Gateway token=topsecret99</title></head></html>'),
      '502 Bad Gateway token=[redacted]',
    );

    const ansiAndBidi = '\x1b[31mDenied\x1b[0m\u202e\x00now';
    const cleanAnsi = sanitizeErrorMessage(ansiAndBidi);
    assert.ok(!cleanAnsi.includes('\x1b'));
    assert.ok(!cleanAnsi.includes('\u202e'));
    assert.ok(!cleanAnsi.includes('\x00'));
    assert.ok(cleanAnsi.includes('Denied'));

    const secretSamples = [
      { input: `Authorization: Bearer ${fakeJwt}`, leaked: fakeJwt },
      { input: `Cookie: session=supercookievalue123`, leaked: 'supercookievalue123' },
      { input: `Upstream failed with ${fakeSk}`, leaked: fakeSk },
      { input: `GitHub token rejected: ${fakeGhp}`, leaked: fakeGhp },
      { input: `{"access_token": "tok_secret_value_99", "ok": false}`, leaked: 'tok_secret_value_99' },
      { input: `https://alice:hunter2@api.example.com/v1?api_key=k_secret_42&code=cb_secret_99&state=st_secret_88`, leaked: 'hunter2' },
      { input: `https://alice:hunter2@api.example.com/v1?api_key=k_secret_42&code=cb_secret_99&state=st_secret_88`, leaked: 'k_secret_42' },
      { input: `https://alice:hunter2@api.example.com/v1?api_key=k_secret_42&code=cb_secret_99&state=st_secret_88`, leaked: 'cb_secret_99' },
      { input: `https://alice:hunter2@api.example.com/v1?api_key=k_secret_42&code=cb_secret_99&state=st_secret_88`, leaked: 'st_secret_88' },
      { input: `bearer lowercase_secret_tok`, leaked: 'lowercase_secret_tok' },
      { input: pem, leaked: 'MIIEvgIBADANBgkqhkiG' },
    ];
    for (const sample of secretSamples) {
      const once = sanitizeErrorMessage(sample.input);
      assert.ok(!once.includes(sample.leaked), `leaked "${sample.leaked}" in: ${once}`);
      assert.equal(sanitizeErrorMessage(once), once, `expected idempotent output for: ${once}`);
    }

    // Preserve non-secret diagnostic text
    assert.equal(sanitizeErrorMessage('Subprocess exited with code=1'), 'Subprocess exited with code=1');
    assert.equal(sanitizeErrorMessage('basic configuration failed'), 'basic configuration failed');
    assert.equal(sanitizeErrorMessage('Value must be < 10 and > 0'), 'Value must be < 10 and > 0');

    // Throwing getters never crash ErrorBoundary helpers
    const hostile = new Error('ignored');
    Object.defineProperty(hostile, 'message', {
      get() {
        throw new Error('boom');
      },
    });
    assert.equal(sanitizeErrorMessage(hostile, 'Safe fallback'), 'Error');
    assert.equal(isBenignRuntimeError(hostile), false);
    assert.equal(isBenignRuntimeError({ name: 'AbortError', message: 'aborted' }), true);
    assert.equal(isBenignRuntimeError({ reason: 'ResizeObserver loop completed' }), true);
  });

  it('bounds oversized error messages and cleans up redacted truncation boundaries', () => {
    const huge = `${'x'.repeat(20_000)} token=neverleakafterlimit`;
    const sanitizedHuge = sanitizeErrorMessage(huge);
    assert.ok(sanitizedHuge.length <= 180);
    assert.ok(!sanitizedHuge.includes('neverleakafterlimit'));

    const boundary = `${'a'.repeat(170)} token=supersecret123456`;
    const sanitizedBoundary = sanitizeErrorMessage(boundary);
    assert.ok(!sanitizedBoundary.includes('supersecret123456'));
    assert.ok(sanitizedBoundary.endsWith('...'));
    assert.ok(!sanitizedBoundary.endsWith('[red...'));

    const hugePy = `Traceback (most recent call last):\n${'  File "a.py", line 1, in f\n    pass\n'.repeat(700)}ValueError: bad api_key=pysecret999`;
    const pyOut = sanitizeErrorMessage(hugePy);
    assert.equal(pyOut, 'ValueError: bad api_key=[redacted]');
  });

  it('escapes DOM content, resets title/message on clear/destroy, and honors pre-aborted signals', async () => {
    await withDom(({ document }) => {
      const boundary = new ErrorBoundary({
        onRetry: () => {
          throw new Error('retry should not run after destroy');
        },
      });
      document.body.appendChild(boundary.el);
      boundary.capture('<img src=x onerror="window.__xss=1"> token=secret42', '<script>evil</script>Auth error');
      assert.equal(boundary.isVisible(), true);
      const msgEl = boundary.el.querySelector('[data-slot="error-boundary-msg"]')!;
      const titleEl = boundary.el.querySelector('[data-slot="error-boundary-title"]')!;
      assert.equal(msgEl.querySelector('img'), null);
      assert.equal(titleEl.querySelector('script'), null);
      assert.ok(!(msgEl.textContent ?? '').includes('secret42'));
      assert.equal(titleEl.textContent, 'Auth error');

      boundary.clear();
      assert.equal(boundary.isVisible(), false);
      assert.equal(msgEl.textContent, '');
      assert.equal(titleEl.textContent, 'Something went wrong');

      const retryBtn = boundary.el.querySelector<HTMLButtonElement>('[data-action="error-retry"]')!;
      boundary.destroy();
      boundary.destroy(); // idempotent
      retryBtn.click(); // detached listener must not fire
      boundary.capture('Should stay hidden after destroy');
      assert.equal(boundary.isVisible(), false);
      assert.equal(document.querySelector('[data-slot="error-boundary"]'), null);

      // Already-aborted AbortSignal must not mount boundary into host
      const host = document.createElement('div');
      const ac = new AbortController();
      ac.abort();
      const handle = installGlobalErrorBoundary({ container: host, signal: ac.signal });
      assert.equal(host.children.length, 0);
      handle.dispose();
      handle.dispose(); // idempotent
    });
  });
});

describe('R8 Track 8 Wave 7 PR B: BrushOverlay hardening', () => {
  it('cleans up window/document drag listeners on pointercancel, blur, visibilitychange, and unmount', async () => {
    await withDom(({ window, document }) => {
      const live = trackWindowAndDocListeners(window as unknown as Window & typeof globalThis);
      const host = document.createElement('div');
      document.body.appendChild(host);
      let dragging = false;
      let commits = 0;
      const geom: BrushPlotGeometry = {
        rect: { x: 0, y: 0, w: 200, h: 150 },
        xMin: 0,
        xMax: 10,
        yMin: 0,
        yMax: 100,
      };
      const brush = new BrushOverlay({
        hostEl: host,
        xField: 'log10_nh',
        yField: 'log10_t',
        getGeometry: () => geom,
        getTool: () => 'box',
        onCommitBox: () => {
          commits += 1;
        },
        onCommitLasso: () => {
          commits += 1;
        },
        onLiveDrag: (active) => {
          dragging = active;
        },
      });
      const svg = host.querySelector('svg.cgs-brush-svg')!;
      const startDrag = () =>
        svg.dispatchEvent(
          new window.MouseEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: 10,
            clientY: 10,
          }) as unknown as Event,
        );

      // 1. pointercancel cleanup
      startDrag();
      assert.equal(dragging, true);
      assert.ok([...live].some((k) => k.startsWith('window:pointermove')));
      assert.ok([...live].some((k) => k.startsWith('window:blur')));
      assert.ok([...live].some((k) => k.startsWith('document:visibilitychange')));
      window.dispatchEvent(new window.Event('pointercancel'));
      assert.equal(dragging, false);
      assert.equal(live.size, 0);

      // 2. window blur cleanup
      startDrag();
      assert.equal(dragging, true);
      window.dispatchEvent(new window.Event('blur'));
      assert.equal(dragging, false);
      assert.equal(live.size, 0);

      // 3. document visibilitychange (hidden) cleanup
      startDrag();
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new window.Event('visibilitychange') as unknown as Event);
      assert.equal(dragging, false);
      assert.equal(live.size, 0);
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });

      // 4. unmount mid-drag prevents commit and detaches listeners
      startDrag();
      host.remove();
      window.dispatchEvent(
        new window.MouseEvent('pointermove', { clientX: 120, clientY: 100 }),
      );
      assert.equal(dragging, false);
      assert.equal(live.size, 0);
      assert.equal(commits, 0);

      brush.dispose();
      brush.dispose(); // idempotent
    });
  });

  it('guards zero-width containers, NaN/Inf geometry, degenerate/inverted bounds, and malformed subsets', async () => {
    await withDom(({ window, document }) => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      let geom: BrushPlotGeometry | null = {
        rect: { x: 0, y: 0, w: 0, h: 120 },
        xMin: 0,
        xMax: 10,
        yMin: 0,
        yMax: 10,
      };
      const boxes: Array<[number, number, number, number]> = [];
      const brush = new BrushOverlay({
        hostEl: host,
        xField: 'log10_nh',
        yField: 'log10_t',
        getGeometry: () => geom,
        getTool: () => 'box',
        getPersistedSubsets: () =>
          [
            null,
            {
              id: 'bad-box',
              name: 'Bad',
              color: 'url(javascript:alert(1))',
              combine_op: 'union',
              enabled: true,
              predicates: [
                {
                  kind: 'box2d',
                  x_field: 'log10_nh',
                  y_field: 'log10_t',
                  x_min: Number.NaN,
                  x_max: 5,
                  y_min: 1,
                  y_max: 4,
                },
                {
                  kind: 'box2d',
                  x_field: 'log10_nh',
                  y_field: 'log10_t',
                  x_min: 2,
                  x_max: 8,
                  y_min: 1,
                  y_max: 6,
                },
                {
                  kind: 'polygon2d',
                  x_field: 'log10_nh',
                  y_field: 'log10_t',
                  vertices: [
                    [1, 1],
                    [Number.POSITIVE_INFINITY, 2],
                    [3, 4],
                  ],
                },
              ],
            },
          ] as never,
        onCommitBox: (x0, x1, y0, y1) => boxes.push([x0, x1, y0, y1]),
        onCommitLasso: () => {},
      });
      const svg = host.querySelector('svg.cgs-brush-svg')!;
      const dragBox = (x0: number, y0: number, x1: number, y1: number) => {
        svg.dispatchEvent(
          new window.MouseEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: x0,
            clientY: y0,
          }) as unknown as Event,
        );
        window.dispatchEvent(
          new window.MouseEvent('pointermove', { clientX: x1, clientY: y1 }),
        );
        window.dispatchEvent(
          new window.MouseEvent('pointerup', { clientX: x1, clientY: y1 }),
        );
      };

      // Zero-width container ignores drag and draws nothing
      dragBox(0, 10, 40, 50);
      brush.redrawPersisted();
      assert.equal(boxes.length, 0);
      assert.equal(svg.querySelector('[data-brush-persisted]')!.children.length, 0);

      // NaN / Inf / degenerate equal bounds do not commit
      geom = { rect: { x: 0, y: 0, w: 200, h: 100 }, xMin: Number.NaN, xMax: 10, yMin: 0, yMax: 10 };
      dragBox(10, 10, 100, 80);
      geom = { rect: { x: 0, y: 0, w: 200, h: 100 }, xMin: 5, xMax: 5, yMin: 0, yMax: 10 };
      dragBox(10, 10, 100, 80);
      assert.equal(boxes.length, 0);
      assert.equal(host.querySelector('.cgs-brush-live-badge')?.textContent ?? '', '');

      // Inverted axis bounds (xMin > xMax, yMin > yMax) render persisted box safely and commit ordered bounds
      geom = { rect: { x: 0, y: 0, w: 200, h: 100 }, xMin: 10, xMax: 0, yMin: 10, yMax: 0 };
      brush.redrawPersisted();
      const persisted = svg.querySelector('[data-brush-persisted]')!;
      assert.equal(persisted.children.length, 1);
      assert.equal(persisted.children[0].getAttribute('stroke'), '#38bdf8');
      dragBox(160, 80, 40, 20);
      assert.equal(boxes.length, 1);
      const [xMin, xMax, yMin, yMax] = boxes[0];
      assert.ok(xMax > xMin && yMax > yMin, `expected ordered bounds, got ${JSON.stringify(boxes[0])}`);
      assert.ok(Number.isFinite(xMin) && Number.isFinite(xMax) && Number.isFinite(yMin) && Number.isFinite(yMax));

      const tray = new SubsetPillTray();
      document.body.appendChild(tray.el);
      // Malformed SubsetPillTray state: null subset entry & non-array evaluation.per_subset must not throw
      (tray as unknown as { sync: (st: unknown) => void }).sync({
        activeTool: 'pointer',
        combineMode: 'new',
        highlight3dMode: 'dim',
        evaluating: false,
        subsets: [
          null,
          { id: 's1', name: 'Valid', color: '#38bdf8', enabled: true, combine_op: 'new' },
        ],
        evaluation: {
          per_subset: 'not-an-array',
          combined: { cell_count: Number.NaN, total_cells: 100, mass_fraction: 0.1, volume_fraction: 0.2 },
        },
      });
      assert.equal(tray.el.querySelectorAll('[data-subset-chip]').length, 1);
      assert.equal(tray.el.querySelector<HTMLButtonElement>('[data-subset-export]')?.disabled, false);
      (tray as unknown as { sync: (st: unknown) => void }).sync({
        activeTool: 'pointer',
        combineMode: 'new',
        highlight3dMode: 'dim',
        evaluating: false,
        subsets: [null],
        evaluation: null,
      });
      assert.equal(tray.el.querySelector<HTMLButtonElement>('[data-subset-export]')?.disabled, true);
      selectionStore.clearAll();
      tray.dispose();
      tray.dispose();
      brush.dispose();
    });
  });
});

describe('R8 Track 8 Wave 7 PR B: ObsOverlayPicker hardening', () => {
  it('filters malformed catalog entries, shows empty state, and supports keyboard navigation', async () => {
    await withDom(async ({ window, document }) => {
      const realFetch = globalThis.fetch;
      const valid = makeValidSurvey({ id: 'cos_ok', short_label: 'COS OK', redshift_range: '' });
      const second = makeValidSurvey({
        id: 'cos_two',
        short_label: 'COS Two',
        ions: [],
        bibcode: '',
        sub_samples: ['SF', 'Passive'],
      });
      globalThis.fetch = (async () =>
        json({
          surveys: [
            null,
            'bad-entry',
            { id: '', short_label: 'Empty ID' },
            { id: 'bad_domain', domain: 'unknown_domain', short_label: 'Bad Domain' },
            valid,
            valid, // duplicate ID must be deduped
            second,
          ],
        })) as typeof fetch;
      try {
        const selected: Array<string | null> = [];
        const picker = new ObsOverlayPicker({
          label: 'Obs',
          domains: ['cgm_radial'],
          onChange: (sel) => selected.push(sel.survey?.id ?? null),
        });
        document.body.appendChild(picker.btnEl);
        await new Promise((r) => setTimeout(r, 25));

        const live = trackWindowAndDocListeners(window as unknown as Window & typeof globalThis);
        picker.btnEl.focus();
        picker.btnEl.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const pop = document.querySelector<HTMLElement>('.obs-popover')!;
        assert.equal(pop.hidden, false);
        const items = Array.from(pop.querySelectorAll<HTMLButtonElement>('[data-obs-select]'));
        assert.equal(items.length, 3, 'Off + 2 valid unique surveys only');
        assert.equal(document.activeElement, items[0]);
        assert.equal(items[0].getAttribute('aria-current'), 'true');
        assert.ok(items[1].textContent?.includes('Survey'));
        assert.ok(!items[1].textContent?.includes('z ,'));

        pop.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, items[1]);
        pop.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const uploadBtn = pop.querySelector<HTMLButtonElement>('[data-obs-open-upload]')!;
        assert.equal(document.activeElement, uploadBtn);
        pop.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, items[0]);
        pop.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, uploadBtn);

        items[2].click();
        assert.deepEqual(selected, ['cos_two']);
        assert.equal(document.activeElement, picker.btnEl);
        assert.equal(live.size, 0, 'close() must remove document/window listeners');

        // Empty domain shows clean status notice
        const emptyPicker = new ObsOverlayPicker({
          label: 'Empty Obs',
          domains: ['sz_scaling'],
          onChange: () => {},
        });
        document.body.appendChild(emptyPicker.btnEl);
        emptyPicker.open();
        const emptyPop = document.querySelectorAll<HTMLElement>('.obs-popover')[1] ?? document.querySelector<HTMLElement>('.obs-popover')!;
        assert.ok(emptyPop.querySelector('[data-obs-empty]'), 'empty catalog should show status notice');

        picker.dispose();
        picker.dispose();
        emptyPicker.dispose();
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  it('guards draw/tooltip/scorecard/clipboard helpers against malformed inputs and escapes HTML', async () => {
    await withDom(async ({ document }) => {
      const calls: string[] = [];
      const ctx = {
        save: () => calls.push('save'),
        restore: () => calls.push('restore'),
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        rect: () => {},
        fill: () => {},
        stroke: () => {},
        setLineDash: () => {},
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
      } as unknown as CanvasRenderingContext2D;

      const pal = {
        isLight: false,
        primaryStroke: '#fb7185',
        primaryFill: '#f43f5e',
        secondaryStroke: '#2dd4bf',
        secondaryFill: '#14b8a6',
        bandFill: 'rgba(244,63,94,0.15)',
        bandStroke: 'rgba(251,113,133,0.58)',
        bandAltFill: 'rgba(45,212,191,0.14)',
        bandAltStroke: 'rgba(45,212,191,0.55)',
        cardBg: '#101218',
      };
      drawObsEnvelopeBand(ctx, null as never, (v) => v, (v) => v, pal);
      drawObsEnvelopeBand(
        ctx,
        {
          sub_sample: 'All',
          quantity: 'K',
          x_unit: 'R_500c',
          y_unit: 'keV cm^2',
          band_x: [0, 1],
          band_lo: [1, 1],
          band_med: [2, 2],
          band_hi: [3, Number.NaN],
        },
        (v) => v,
        (v) => v,
        pal,
      );
      const survey = makeValidSurvey();
      const hits = drawObsPoints(
        ctx,
        [
          null as never,
          { x: Number.NaN, y: 14, y_err_lo: 0.1, y_err_hi: 0.1, limit_flag: 'detection' } as never,
          { x: 0.5, y: 14.2, y_err_lo: Number.NaN, y_err_hi: Number.POSITIVE_INFINITY, limit_flag: 'detection' } as never,
        ],
        survey,
        (v) => v,
        (v) => v,
        pal,
      );
      assert.equal(hits.length, 1);

      const tip = formatObsPointTooltip(hits[0]);
      assert.ok(!tip.includes('NaN') && !tip.includes('Infinity'), `unexpected tooltip: ${tip}`);
      assert.ok(!tip.includes('+0.00/-0.00'), `missing errors must not render zero uncertainty: ${tip}`);

      const el = document.createElement('div');
      document.body.appendChild(el);
      const result: ObsCrossmatchResult = {
        survey_id: 's1',
        survey_name: 'S1',
        survey_citation: 'C1',
        bibcode: '2026',
        bibtex: '@article{s1}',
        ks_d: Number.NaN,
        ks_p: 0.0001,
        chi2_red: 1.25,
        chi2_total: 5,
        dof: 4,
        median_offset: 0.1,
        mad_scatter: 0.2,
        n_sim: 10,
        n_det: 4,
        n_limits: 1,
        limit_satisfaction_frac: 1,
        latex_row: 'row',
      };
      const xssSuffix = ['<', 'script>x</', 'script>'].join('');
      renderScorecardIntoElement(el, result, xssSuffix);
      assert.equal(el.querySelector('script'), null);
      assert.ok(!(el.textContent ?? '').includes('NaN'));
      assert.ok((el.textContent ?? '').includes('D=N/A'), `expected D=N/A in: ${el.textContent}`);
      assert.ok(el.innerHTML.includes('&lt;0.001'));

      // Non-finite/null crossmatch metrics must render as N/A rather than fabricated perfect-fit defaults
      renderScorecardIntoElement(el, {
        ...result,
        ks_d: null as unknown as number,
        ks_p: Number.NaN,
        chi2_red: null as unknown as number,
        median_offset: Number.NaN,
        mad_scatter: Number.NaN,
        dof: null as unknown as number,
        limit_satisfaction_frac: null as unknown as number,
      });
      const textAllNa = el.textContent ?? '';
      assert.ok(textAllNa.includes('D=N/A') && textAllNa.includes('p=N/A'));
      assert.ok(!textAllNa.includes('D=0.00') && !textAllNa.includes('p=1.00'));
      assert.ok(!textAllNa.includes('0.00'), `must not fabricate 0.00 stats: ${textAllNa}`);
      const tipAllNa = el.getAttribute('data-tooltip') ?? '';
      assert.ok(tipAllNa.includes('limits satisfied N/A') && !tipAllNa.includes('limits satisfied 0%'));

      assert.equal(await copyBibtexSafe(''), false);
    });
  });

  it('aborts pending upload modal reads/requests on close or dispose', async () => {
    await withDom(async ({ document }) => {
      let resolveUpload!: (res: Response) => void;
      const realFetch = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/obs/upload')) {
          return new Promise<Response>((resolve) => {
            resolveUpload = resolve;
          });
        }
        return Promise.resolve(json({ surveys: [] }));
      }) as typeof fetch;
      try {
        let changed = 0;
        const picker = new ObsOverlayPicker({
          label: 'Obs',
          domains: ['cgm_radial'],
          onChange: () => {
            changed += 1;
          },
        });
        document.body.appendChild(picker.btnEl);
        picker.openUploadModal();
        const modal = document.querySelector<HTMLElement>('[data-obs-upload-modal]')!;
        modal.querySelector<HTMLButtonElement>('[data-obs-up-submit]')!.click();
        picker.dispose();
        resolveUpload(json({ survey: makeValidSurvey({ id: 'late_upload', is_custom: true }) }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(changed, 0, 'late upload resolution after dispose() must not invoke onChange');
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });
});
