/**
 * Behavioural Pro-UX checks for toolkit modals: mounts the real modal in happy-dom with a
 * URL-routed fetch stub and asserts on the rendered DOM and computed styles (skeletons,
 * error banners, cursors, target sizes, light theme, reduced motion).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { withDom } from './domHarness';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';

export interface ModalLike {
  el?: HTMLElement;
  open?: (...args: never[]) => void;
  close?: (opts?: { silent?: boolean }) => void;
}

export interface ToolkitModalProUxCase {
  name: string;
  create: () => ModalLike;
  /** Start the solver request; defaults to `modal.open()`. */
  start?: (modal: ModalLike) => void;
  /** URL suffix of the solver request driven through pending / !ok / reject. */
  runPath: string;
  /** Extra fetch responders for endpoints that need a real body (default for /api/*: 200 `{}`). */
  routes?: Record<string, () => unknown>;
  skeletonLabels: readonly string[];
  canvases: number;
  tabs: number;
  /** User interaction that reveals row-level controls before the cursor checks. */
  interact?: (body: HTMLElement) => void;
  /** Controls that must resolve to `cursor: pointer`. */
  pointerSelectors: readonly string[];
  /** Surface that must become a visible `role="alert"` when the solver fails. */
  errorSelector: string;
  /** Element whose colour must change under `[data-theme="light"]` once the error shows. */
  lightSelector?: string;
  /** Selector whose text holds the failure message when the alert itself is a container. */
  errorTextSelector?: string;
  /** Fallback copy that must be rendered after a failure (export panes and tables). */
  errorTexts?: readonly string[];
}

type RunMode = 'pending' | 'error500' | 'reject';

const CSS_FILES = ['src/styles/contextual-cursors.css', 'src/styles/nonblocking-loading.css'];

function injectSharedCss(document: Document): void {
  for (const rel of CSS_FILES) {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve(process.cwd(), rel), 'utf8');
    document.head.appendChild(style);
  }
}

export async function waitFor(pred: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > timeoutMs) assert.fail(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function isShown(el: Element | null): el is HTMLElement {
  if (!el) return false;
  for (let n: Element | null = el; n; n = n.parentElement) {
    if ((n as HTMLElement).hidden || getComputedStyle(n).display === 'none') return false;
  }
  return true;
}

function installFetch(c: ToolkitModalProUxCase, mode: RunMode): () => void {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (path.endsWith(c.runPath)) {
      if (mode === 'pending') return new Promise<Response>(() => {});
      if (mode === 'reject') throw new TypeError('network down');
      return new Response(JSON.stringify({ error: 'solver exploded', detail: 'solver exploded' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    for (const [suffix, body] of Object.entries(c.routes ?? {})) {
      if (path.endsWith(suffix)) {
        return new Response(JSON.stringify(body()), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    // Never reach the real loopback server from a unit test.
    if (!path.startsWith('/api/')) throw new Error(`Unexpected fetch in test: ${url}`);
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = orig;
  };
}

async function mounted(
  c: ToolkitModalProUxCase,
  mode: RunMode,
  fn: (body: HTMLElement) => void | Promise<void>,
  opts?: { theme?: 'dark' | 'light'; reducedMotion?: boolean },
): Promise<void> {
  await withDom(async ({ document }) => {
    injectSharedCss(document);
    const restore = installFetch(c, mode);
    let modal: ModalLike | null = null;
    try {
      modal = c.create();
      if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
      (c.start ?? ((m: ModalLike) => (m.open as (() => void) | undefined)?.()))(modal);
      await fn(document.body);
    } finally {
      try {
        modal?.close?.({ silent: true });
      } catch {
        // Closing is best-effort during teardown.
      }
      await new Promise((r) => setTimeout(r, 0));
      restore();
    }
  }, opts);
}

function busySkeletons(body: HTMLElement): HTMLElement[] {
  return Array.from(body.querySelectorAll<HTMLElement>('[aria-busy="true"]'));
}

async function showError(c: ToolkitModalProUxCase, body: HTMLElement): Promise<HTMLElement> {
  await waitFor(() => isShown(body.querySelector(c.errorSelector)), `${c.errorSelector} to show`);
  return body.querySelector<HTMLElement>(c.errorSelector)!;
}

function minPx(el: HTMLElement, prop: 'minHeight' | 'minWidth' | 'height'): number {
  const v = parseFloat(getComputedStyle(el)[prop]);
  return Number.isFinite(v) ? v : 0;
}

/** Register the behavioural Pro-UX `it` blocks for one toolkit modal. */
export function itToolkitModalProUx(c: ToolkitModalProUxCase): void {
  it(`${c.name}: cold run shows labelled shimmer skeletons, no raw Loading text, aria-busy only on skeleton leaves`, async () => {
    await mounted(c, 'pending', async (body) => {
      await waitFor(() => busySkeletons(body).length > 0, 'cold skeletons');
      const skels = busySkeletons(body);
      const labels = new Set(skels.map((s) => s.getAttribute('aria-label')));
      for (const label of c.skeletonLabels) {
        assert.ok(labels.has(label), `${c.name}: missing skeleton "${label}" (have ${[...labels].join(' | ')})`);
      }
      for (const s of skels) {
        assert.equal(s.getAttribute('role'), 'status', `${c.name}: aria-busy container must be role="status"`);
        assert.ok(s.classList.contains('cgs-skeleton-stack'), `${c.name}: aria-busy must sit only on skeletonMarkup leaves`);
        const bars = s.querySelectorAll('.cgs-skeleton-card, .cgs-skeleton-line');
        assert.ok(bars.length > 0, `${c.name}: skeleton has no shimmer bars`);
        for (const bar of Array.from(bars)) {
          assert.ok(bar.closest('[aria-hidden="true"]'), `${c.name}: shimmer bars must be aria-hidden`);
        }
      }
      const raw = Array.from(body.querySelectorAll('*')).filter((e) =>
        /^Loading(…|\.\.\.)$/.test((e.textContent ?? '').trim()),
      );
      assert.equal(raw.length, 0, `${c.name}: raw "Loading…" text rendered`);
    });
  });

  it(`${c.name}: canvases resolve to crosshair, ${c.tabs} tabs and controls to pointer with >=24px targets`, async () => {
    await mounted(c, 'pending', (body) => {
      c.interact?.(body);
      const canvases = Array.from(body.querySelectorAll<HTMLElement>('canvas'));
      assert.equal(canvases.length, c.canvases, `${c.name}: plot canvas count`);
      for (const cv of canvases) assert.equal(getComputedStyle(cv).cursor, 'crosshair', `${c.name}: canvas cursor`);

      const tabs = Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]'));
      assert.equal(tabs.length, c.tabs, `${c.name}: tab count`);
      for (const tab of tabs) {
        assert.equal(getComputedStyle(tab).cursor, 'pointer', `${c.name}: tab cursor`);
        assert.ok(
          Math.max(minPx(tab, 'minHeight'), minPx(tab, 'height')) >= 24,
          `${c.name}: tab "${tab.textContent?.trim()}" below 24px target`,
        );
      }
      for (const sel of c.pointerSelectors) {
        const els = Array.from(body.querySelectorAll<HTMLElement>(sel));
        assert.ok(els.length > 0, `${c.name}: no control matches ${sel}`);
        for (const el of els) assert.equal(getComputedStyle(el).cursor, 'pointer', `${c.name}: ${sel} cursor`);
      }
      const primary = body.querySelector<HTMLElement>(c.pointerSelectors[0])!;
      assert.ok(
        Math.max(minPx(primary, 'minHeight'), minPx(primary, 'height')) >= 24,
        `${c.name}: ${c.pointerSelectors[0]} below 24px target height`,
      );
    });
  });

  for (const mode of ['error500', 'reject'] as const) {
    it(`${c.name}: ${mode === 'error500' ? 'HTTP 500' : 'network failure'} clears skeletons and shows role="alert"`, async () => {
      await mounted(c, mode, async (body) => {
        const alert = await showError(c, body);
        assert.ok(alert.closest('[role="alert"]'), `${c.name}: error surface must be role="alert"`);
        const textEl = c.errorTextSelector ? body.querySelector(c.errorTextSelector) : alert;
        assert.ok((textEl?.textContent ?? '').trim().length > 0, `${c.name}: empty error message`);
        await waitFor(() => busySkeletons(body).length === 0, `${c.name} skeletons to clear after failure`);
        for (const text of c.errorTexts ?? []) {
          assert.ok(body.textContent?.includes(text), `${c.name}: missing failure copy "${text}"`);
        }
      });
    });
  }

  it(`${c.name}: light theme restyles the error surface and reduced motion disables transitions`, async () => {
    const colours: Record<string, string> = {};
    for (const theme of ['dark', 'light'] as const) {
      await mounted(
        c,
        'error500',
        async (body) => {
          await showError(c, body);
          const el = body.querySelector<HTMLElement>(c.lightSelector ?? c.errorSelector)!;
          assert.ok(el, `${c.name}: ${c.lightSelector} not rendered`);
          colours[theme] = `${getComputedStyle(el).color}|${getComputedStyle(el).backgroundColor}`;
        },
        { theme },
      );
    }
    assert.notEqual(colours.light, colours.dark, `${c.name}: light theme must restyle ${c.lightSelector ?? c.errorSelector}`);

    const motion: Record<string, string[]> = {};
    for (const reducedMotion of [false, true]) {
      await mounted(
        c,
        'pending',
        (body) => {
          motion[String(reducedMotion)] = Array.from(body.querySelectorAll<HTMLElement>('*')).map((e) => {
            const cs = getComputedStyle(e);
            return `${cs.transition}|${cs.animation}`;
          });
        },
        { reducedMotion },
      );
    }
    const changed = motion.false.filter((v, i) => v !== motion.true[i]).length;
    assert.ok(changed > 0, `${c.name}: prefers-reduced-motion must change computed motion on rendered elements`);
  });
}

/** Shared skeleton primitives: role/aria contract plus light-theme and reduced-motion CSS behaviour. */
export function itSharedSkeletonCss(label: string): void {
  it('renders skeleton primitives with status semantics, light-theme cards and motion-free shimmer under reduced motion', async () => {
    const observed: Record<string, { bg: string }> = {};
    for (const [key, opts] of [
      ['dark', { theme: 'dark' as const }],
      ['light', { theme: 'light' as const }],
      ['reduced', { theme: 'dark' as const, reducedMotion: true }],
    ] as const) {
      await withDom(({ document }) => {
        injectSharedCss(document);
        const host = document.createElement('div');
        host.innerHTML = renderSkeletonCardStack({ label, cards: [{ titleWidth: 44, lineWidths: [82, 64], compact: true }] });
        document.body.appendChild(host);
        const stack = host.querySelector<HTMLElement>('[role="status"]')!;
        assert.equal(stack.getAttribute('aria-busy'), 'true');
        assert.equal(stack.getAttribute('aria-label'), label);
        const card = host.querySelector<HTMLElement>('.cgs-skeleton-card')!;
        assert.equal(card.getAttribute('aria-hidden'), 'true');
        observed[key] = { bg: getComputedStyle(card).backgroundColor };
      }, opts);
    }
    assert.notEqual(observed.light.bg, observed.dark.bg, 'light theme must restyle .cgs-skeleton-card');
    // happy-dom does not compute ::after styles, so read the parsed CSSOM for the shimmer sweep.
    await withDom(({ document }) => {
      injectSharedCss(document);
      const reduced = Array.from(document.styleSheets)
        .flatMap((sheet) => Array.from(sheet.cssRules))
        .filter((r): r is CSSMediaRule => (r as CSSMediaRule).conditionText?.includes('prefers-reduced-motion: reduce'))
        .flatMap((m) => Array.from(m.cssRules) as CSSStyleRule[]);
      assert.ok(
        reduced.some((r) => r.selectorText?.includes('.cgs-skeleton-line::after') && /none/.test(r.style.animation)),
        'prefers-reduced-motion must stop the .cgs-skeleton-line shimmer sweep',
      );
    });
  });
}
