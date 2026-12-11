/**
 * Mounted shell checks shared by the toolkit modal tests: opens the real modal in happy-dom and
 * asserts on the rendered DOM (dialog and tab semantics, no dot separators, no native title
 * tooltips, theme and reduced-motion rules shipped with the modal). Replaces source-grep checks.
 */
import assert from 'node:assert/strict';
import { withDom } from './domHarness';
import { mounted, waitFor, type ModalLike } from './toolkitModalProUx';

export interface ModalShellCase {
  name: string;
  create: () => ModalLike;
  /** Number of `role="tab"` buttons the open modal must render. */
  tabs: number;
  /** Require a polite live region (status updates for screen readers). */
  liveRegion?: boolean;
  /** Require one `role="tabpanel"` per tab (modals that swap a single panel pass 1). */
  panels?: number;
  /** Require `data-tooltip` hints (the one tooltip system) on the opened modal. */
  tooltips?: boolean;
  /** Require light-theme and reduced-motion rules among the styles the modal injects. */
  themeRules?: boolean;
  /** Require plot canvases in the opened modal. */
  canvases?: boolean;
  /** Extra rules the shipped styles must contain (focus ring, per-surface light theme rules). */
  cssRules?: readonly RegExp[];
}

export async function assertModalShell(c: ModalShellCase): Promise<void> {
  await mounted(
    { name: c.name, create: c.create, runPath: '/api/__shell__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
    'pending',
    async (body) => {
      await new Promise((r) => setTimeout(r, 20));
      const dialog = body.querySelector('[role="dialog"]');
      assert.ok(dialog, `${c.name}: no role="dialog"`);
      assert.equal(dialog.getAttribute('aria-modal'), 'true', `${c.name}: aria-modal`);
      const labelledBy = dialog.getAttribute('aria-labelledby');
      if (labelledBy) assert.ok(body.querySelector(`[id="${labelledBy}"]`), `${c.name}: aria-labelledby target missing`);
      else assert.ok(dialog.getAttribute('aria-label'), `${c.name}: dialog has no accessible name`);

      if (c.canvases) assert.ok(body.querySelector('canvas'), `${c.name}: no plot canvas`);
      if (c.tabs > 0) {
        assert.equal(body.querySelectorAll('[role="tablist"]').length, 1, `${c.name}: one tablist`);
        const tabs = Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]'));
        assert.equal(tabs.length, c.tabs, `${c.name}: tab count`);
        assert.equal(tabs.filter((t) => t.getAttribute('aria-selected') === 'true').length, 1, `${c.name}: exactly one selected tab`);
        for (const tab of tabs) {
          tab.click();
          await new Promise((r) => setTimeout(r, 0));
          const now = Array.from(body.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => t.textContent === tab.textContent);
          assert.equal(now?.getAttribute('aria-selected'), 'true', `${c.name}: clicking "${tab.textContent?.trim()}" selects it`);
        }
      }
      if (c.panels !== undefined) {
        assert.equal(body.querySelectorAll('[role="tabpanel"]').length, c.panels, `${c.name}: tabpanel count`);
      }
      if (c.liveRegion) assert.ok(body.querySelector('[aria-live="polite"]'), `${c.name}: no polite live region`);
      if (c.tooltips) assert.ok(body.querySelector('[data-tooltip]'), `${c.name}: no data-tooltip hints`);

      // Owner UI rules, observed on what the user sees: no dot or bullet separators, one tooltip system.
      assert.doesNotMatch(body.textContent ?? '', /[\u00b7\u2022]/, `${c.name}: dot or bullet separator in rendered text`);
      assert.equal(body.querySelectorAll('[title]').length, 0, `${c.name}: native title tooltip`);

      // Theme and motion rules the modal ships (happy-dom does not evaluate media queries).
      if (!c.themeRules) return;
      const css = Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n');
      assert.match(css, /\[data-theme="light"\]/, `${c.name}: no light theme rules`);
      assert.match(css, /prefers-reduced-motion/, `${c.name}: no reduced-motion rule`);
      assert.doesNotMatch(css, /[\u00b7\u2022]/, `${c.name}: dot or bullet in shipped CSS`);
      for (const re of c.cssRules ?? []) assert.match(css, re, `${c.name}: shipped CSS lacks ${re}`);
    },
  );
}

export interface RequestLifecycleCase {
  name: string;
  create: () => ModalLike;
  /** Suffixes of the status and run requests the modal sends. */
  statusPath: string;
  runPath: string;
  /** Selector of the control that starts a run; omit when opening already schedules the run. */
  runSelector?: string;
  /** The status request is not abortable in this modal (default: it must carry an AbortSignal). */
  statusNotAbortable?: boolean;
}

/** Opening asks for status, the run button posts, and closing aborts the in-flight run. */
export async function assertRequestLifecycle(c: RequestLifecycleCase): Promise<void> {
  const seen: { path: string; signal?: AbortSignal | null; method?: string }[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    seen.push({ path, signal: init?.signal, method: init?.method });
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  }) as typeof fetch;
  try {
    await withDom(async ({ document }) => {
      const modal = c.create();
      if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
      modal.open?.();
      await waitFor(() => seen.some((r) => r.path.endsWith(c.statusPath)), `${c.name}: status request`);
      if (!c.statusNotAbortable) assert.ok(seen.find((r) => r.path.endsWith(c.statusPath))?.signal, `${c.name}: status request carries an AbortSignal`);
      if (c.runSelector) document.body.querySelector<HTMLElement>(c.runSelector)?.click();
      await waitFor(() => seen.some((r) => r.path.endsWith(c.runPath)), `${c.name}: run request`);
      // Some modals also auto-run on open, and a new run aborts the previous one: take the latest.
      await new Promise((r) => setTimeout(r, 10));
      const run = seen.filter((r) => r.path.endsWith(c.runPath)).at(-1);
      assert.equal(run?.method, 'POST', `${c.name}: run is a POST`);
      assert.ok(run?.signal && !run.signal.aborted, `${c.name}: run signal live while open`);
      modal.close?.({ silent: true });
      assert.ok(run.signal.aborted, `${c.name}: closing aborts the run request`);
      if (!c.statusNotAbortable) assert.ok(seen.find((r) => r.path.endsWith(c.statusPath))?.signal?.aborted, `${c.name}: closing aborts the status request`);
    });
  } finally {
    globalThis.fetch = orig;
  }
}
