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
  /** Extra fetch responders for endpoints that need a real body (unrouted /api/* calls get a 404). */
  routes?: Record<string, () => unknown>;
  skeletonLabels: readonly string[];
  canvases: number;
  tabs: number;
  /** User interaction that reveals row-level controls before the cursor checks. */
  interact?: (body: HTMLElement) => void;
  /** Controls that must resolve to `cursor: pointer`. */
  pointerSelectors: readonly string[];
  /** Surface that must become a visible `role="alert"` when the solver fails (omit when the modal has none). */
  errorSelector?: string;
  /** 200 body for the solver request, for modals that only draw plots once a result exists. */
  success?: () => unknown;
  /** Element whose colour must change under `[data-theme="light"]` (default: the error surface). */
  lightSelector?: string;
  /** Selector whose text must hold the failure message (inside the alert, or the only failure surface). */
  errorTextSelector?: string;
  /** Run outcome for the cursor/tab checks (default: `success` with a fixture, else `pending`). */
  cursorRun?: RunMode;
  /** Require a control with a 24px minimum target box (default true). */
  targets24?: boolean;
  /** Fallback copy that must be rendered after a failure (export panes and tables). */
  errorTexts?: readonly string[];
}

export type RunMode = 'pending' | 'error500' | 'reject' | 'success';

const CSS_FILES = ['src/styles/contextual-cursors.css', 'src/styles/nonblocking-loading.css'];

function injectSharedCss(document: Document): void {
  for (const rel of CSS_FILES) {
    const style = document.createElement('style');
    style.textContent = readFileSync(resolve(process.cwd(), rel), 'utf8');
    style.dataset.testShared = '1';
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
      if (mode === 'success' && c.success) {
        return new Response(JSON.stringify(c.success()), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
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
    // Never reach the real loopback server from a unit test; unrouted API calls behave like an absent endpoint.
    if (!path.startsWith('/api/')) throw new Error(`Unexpected fetch in test: ${url}`);
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = orig;
  };
}

// Modules guard style injection with a module-level flag, so only the first happy-dom document
// gets their <style>. Carry those sheets into later documents, as one long-lived app document would.
const moduleStyles = new Map<string, string>();

function restoreModuleStyles(document: Document): void {
  for (const [key, css] of moduleStyles) {
    const style = document.createElement('style');
    if (!key.startsWith('#anon')) style.id = key;
    style.textContent = css;
    document.head.appendChild(style);
  }
}

function captureModuleStyles(document: Document): void {
  for (const style of Array.from(document.querySelectorAll('style'))) {
    const css = style.textContent ?? '';
    if (style.dataset.testShared || [...moduleStyles.values()].includes(css)) continue;
    moduleStyles.set(style.id || `#anon${moduleStyles.size}`, css);
  }
}

export async function mounted(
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
      restoreModuleStyles(document);
      modal = c.create();
      if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
      (c.start ?? ((m: ModalLike) => (m.open as (() => void) | undefined)?.()))(modal);
      captureModuleStyles(document);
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

/** Every aria-busy container, including those in inactive tab panels. */
function busySkeletons(body: HTMLElement): HTMLElement[] {
  return Array.from(body.querySelectorAll<HTMLElement>('[aria-busy="true"]'));
}

export function visibleSkeletons(body: HTMLElement): HTMLElement[] {
  return busySkeletons(body).filter(isShown);
}

async function settleFailure(c: ToolkitModalProUxCase, body: HTMLElement): Promise<HTMLElement | null> {
  const sel = c.errorSelector;
  if (sel) await waitFor(() => isShown(body.querySelector(sel)), `${sel} to show`);
  await waitFor(() => visibleSkeletons(body).length === 0, `${c.name} skeletons to clear after failure`);
  return sel ? body.querySelector<HTMLElement>(sel) : null;
}

function canvasKey(cv: Element): string {
  return [cv.getAttribute('class'), cv.getAttribute('aria-label'), ...Array.from(cv.attributes).filter((x) => x.name.startsWith('data-')).map((x) => `${x.name}=${x.value}`)].join('|');
}

function tabKey(tab: HTMLElement): string {
  return tab.id || `${tab.getAttribute('aria-controls')}|${tab.textContent?.trim()}`;
}

/** Click through every tab (including tabs revealed by other tabs) and collect what each view renders. */
async function walkTabs(c: ToolkitModalProUxCase, body: HTMLElement): Promise<{ canvases: Map<string, Element>; tabs: Map<string, HTMLElement> }> {
  const canvases = new Map<string, Element>();
  // Check cursors on every collect, so modals without tabs (no loop iteration) are covered too.
  const addCanvases = (): void => {
    for (const cv of Array.from(body.querySelectorAll('canvas'))) {
      canvases.set(canvasKey(cv), cv);
      assert.equal(getComputedStyle(cv).cursor, 'crosshair', `${c.name}: canvas cursor`);
    }
  };
  addCanvases();
  const tabs = new Map<string, HTMLElement>();
  const clicked = new Set<string>();
  for (let guard = 0; guard < 40; guard++) {
    for (const t of Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]'))) {
      if (!tabs.has(tabKey(t))) tabs.set(tabKey(t), t);
    }
    const next = Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => !clicked.has(tabKey(t)));
    if (!next) break;
    clicked.add(tabKey(next));
    next.click();
    await new Promise((r) => setTimeout(r, 0));
    const now = Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => tabKey(t) === tabKey(next));
    if (now) assert.equal(now.getAttribute('aria-selected'), 'true', `${c.name}: clicking tab "${next.textContent?.trim()}" must select it`);
    addCanvases();
  }
  return { canvases, tabs };
}

function minPx(el: HTMLElement, prop: 'minHeight' | 'minWidth' | 'height'): number {
  const v = parseFloat(getComputedStyle(el)[prop]);
  return Number.isFinite(v) ? v : 0;
}

/** Register the behavioural Pro-UX `it` blocks for one toolkit modal. */
export function itToolkitModalProUx(c: ToolkitModalProUxCase): void {
  it(`${c.name}: cold run shows labelled shimmer skeletons, no raw Loading text, aria-busy only on skeleton leaves`, async () => {
    await mounted(c, 'pending', async (body) => {
      // A visible skeleton must exist, or the failure tests' "cleared" checks would pass vacuously.
      await waitFor(() => visibleSkeletons(body).length > 0, `${c.name} visible cold skeleton`);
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
      const raw = Array.from(body.querySelectorAll('*')).filter(
        (e) => e.children.length === 0 && /^Loading\b.*(…|\.\.\.)$/.test((e.textContent ?? '').trim()),
      );
      assert.equal(raw.length, 0, `${c.name}: raw "Loading…" text rendered`);
    });
  });

  it(`${c.name}: canvases resolve to crosshair, ${c.tabs} tabs and controls to pointer${c.targets24 === false ? '' : ' with >=24px targets'}`, async () => {
    const run = c.cursorRun ?? (c.success ? 'success' : 'pending');
    await mounted(c, run, async (body) => {
      if (run !== 'pending') await waitFor(() => visibleSkeletons(body).length === 0, `${c.name} run to settle`);
      c.interact?.(body);
      for (const sel of c.pointerSelectors) {
        assert.ok(body.querySelector(sel), `${c.name}: no control matches ${sel}`);
      }
      const pointerEls = c.pointerSelectors.map((sel) => Array.from(body.querySelectorAll<HTMLElement>(sel)));
      for (const [i, els] of pointerEls.entries()) {
        for (const el of els) {
          // Disabled controls correctly resolve to not-allowed.
          if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') continue;
          assert.equal(getComputedStyle(el).cursor, 'pointer', `${c.name}: ${c.pointerSelectors[i]} cursor`);
        }
      }

      const { canvases, tabs: tabMap } = await walkTabs(c, body);
      assert.equal(canvases.size, c.canvases, `${c.name}: plot canvases rendered across tab views`);
      assert.equal(tabMap.size, c.tabs, `${c.name}: tabs rendered across views`);
      for (const tab of tabMap.values()) {
        if (tab.isConnected) assert.equal(getComputedStyle(tab).cursor, 'pointer', `${c.name}: tab cursor`);
      }
      // WCAG 2.5.8: the modal's own CSS must give its controls a 24px minimum target box.
      if (c.targets24 === false) return;
      const controls = Array.from(body.querySelectorAll<HTMLElement>('button, select, input, [role="tab"]'));
      assert.ok(controls.some((el) => minPx(el, 'minHeight') >= 24), `${c.name}: no control resolves to min-height >= 24px`);
      assert.ok(controls.some((el) => minPx(el, 'minWidth') >= 24), `${c.name}: no control resolves to min-width >= 24px`);
    });
  });

  for (const mode of ['error500', 'reject'] as const) {
    it(`${c.name}: ${mode === 'error500' ? 'HTTP 500' : 'network failure'} clears skeletons${c.errorSelector ? ' and shows role="alert"' : ''}`, async () => {
      await mounted(c, mode, async (body) => {
        const alert = await settleFailure(c, body);
        if (alert) assert.ok(alert.closest('[role="alert"]'), `${c.name}: error surface must be role="alert"`);
        const textEl = c.errorTextSelector ? body.querySelector(c.errorTextSelector) : alert;
        if (alert || c.errorTextSelector) {
          assert.ok((textEl?.textContent ?? '').trim().length > 0, `${c.name}: empty error message`);
        }
        // No tab view may still show a shimmer skeleton once the run has failed.
        let seenText = body.textContent ?? '';
        for (const tab of Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]'))) {
          if (!tab.isConnected) continue;
          tab.click();
          await new Promise((r) => setTimeout(r, 0));
          assert.equal(visibleSkeletons(body).length, 0, `${c.name}: skeleton stuck in tab "${tab.textContent?.trim()}" after failure`);
          seenText += body.textContent ?? '';
        }
        for (const text of c.errorTexts ?? []) {
          assert.ok(seenText.includes(text), `${c.name}: missing failure copy "${text}"`);
        }
      });
    });
  }

  if (!c.lightSelector && !c.errorSelector) return;
  it(`${c.name}: light theme restyles ${c.lightSelector ?? c.errorSelector} and reduced motion changes computed motion`, async () => {
    const colours: Record<string, string> = {};
    for (const theme of ['dark', 'light'] as const) {
      await mounted(
        c,
        c.success ? 'success' : 'error500',
        async (body) => {
          if (c.success) await waitFor(() => visibleSkeletons(body).length === 0, `${c.name} result to render`);
          else await settleFailure(c, body);
          const sel = c.lightSelector ?? c.errorSelector;
          assert.ok(sel, `${c.name}: needs lightSelector or errorSelector`);
          const el = body.querySelector<HTMLElement>(sel);
          assert.ok(el, `${c.name}: ${sel} not rendered`);
          const cs = getComputedStyle(el);
          colours[theme] = [cs.color, cs.background, cs.backgroundColor, cs.borderColor, cs.backgroundImage].join('|');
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
            return [cs.transition, cs.transitionDuration, cs.animation, cs.animationDuration, cs.animationIterationCount].join('|');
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
    const observed: Record<string, { bg: string; line: string; title: string }> = {};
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
        const line = host.querySelector<HTMLElement>('.cgs-skeleton-line:not(.cgs-skeleton-line--title)')!;
        const title = host.querySelector<HTMLElement>('.cgs-skeleton-line--title')!;
        observed[key] = {
          bg: getComputedStyle(card).backgroundColor,
          line: getComputedStyle(line).backgroundColor,
          title: getComputedStyle(title).backgroundColor,
        };
      }, opts);
    }
    assert.notEqual(observed.light.bg, observed.dark.bg, 'light theme must restyle .cgs-skeleton-card');
    assert.notEqual(observed.light.line, observed.dark.line, 'light theme must restyle .cgs-skeleton-line');
    assert.notEqual(observed.light.title, observed.dark.title, 'light theme must restyle .cgs-skeleton-line--title');

    await withDom(({ document }) => {
      injectSharedCss(document);
      for (const cursor of ['crosshair', 'pointer', 'ew-resize']) {
        const el = document.createElement('div');
        el.dataset.cursor = cursor;
        document.body.appendChild(el);
        assert.equal(getComputedStyle(el).cursor, cursor, `[data-cursor="${cursor}"] must resolve to cursor: ${cursor}`);
      }
    });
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
