import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { getDefaultSettings, settingsStore } from '../../state/settings';
import { withDom } from '../../test/domHarness';
import { UnifiedTooltipController } from '../unifiedTooltip';

function setRect(
  el: Element,
  rect: { left: number; top: number; width: number; height: number; right?: number; bottom?: number },
): void {
  const full = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.right ?? rect.left + rect.width,
    bottom: rect.bottom ?? rect.top + rect.height,
    toJSON() {
      return this;
    },
  };
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ ...full }),
  });
}

function setTipSize(tipEl: HTMLElement, width: number, height: number): void {
  Object.defineProperty(tipEl, 'offsetWidth', { configurable: true, get: () => width });
  Object.defineProperty(tipEl, 'offsetHeight', { configurable: true, get: () => height });
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function dispatchPointer(doc: Document, win: unknown, type: string, target: EventTarget, extra?: Record<string, unknown>): void {
  const Win = win as { PointerEvent?: typeof Event; MouseEvent?: typeof Event; Event: typeof Event };
  const EvCtor = Win.PointerEvent ?? Win.MouseEvent ?? Win.Event;
  const ev = new EvCtor(type, { bubbles: true, cancelable: true, ...extra });
  if (extra?.pointerType !== undefined) {
    Object.defineProperty(ev, 'pointerType', { configurable: true, value: extra.pointerType });
  }
  if (extra?.relatedTarget !== undefined) {
    Object.defineProperty(ev, 'relatedTarget', { configurable: true, value: extra.relatedTarget });
  }
  target.dispatchEvent(ev);
  void doc;
}

function withFreshSettings(
  patch: Omit<Partial<ReturnType<typeof getDefaultSettings>>, 'tooltipDelayMs'> & { tooltipDelayMs?: number },
): () => void {
  const prev = settingsStore.get();
  const { tooltipDelayMs, ...rest } = patch;
  if (tooltipDelayMs === 0) {
    settingsStore.update(rest);
    const origGet = settingsStore.get.bind(settingsStore);
    settingsStore.get = () => ({ ...origGet(), tooltipDelayMs: 0 as ReturnType<typeof getDefaultSettings>['tooltipDelayMs'] });
    return () => {
      settingsStore.get = origGet;
      settingsStore.update(prev);
    };
  }
  settingsStore.update({
    ...rest,
    ...(tooltipDelayMs !== undefined ? { tooltipDelayMs: tooltipDelayMs as ReturnType<typeof getDefaultSettings>['tooltipDelayMs'] } : {}),
  });
  return () => settingsStore.update(prev);
}

describe('UnifiedTooltipController hardening (happy-dom)', () => {
  describe('1. Detached / removed target element cleanup', () => {
    it('hides an orphan visible tooltip and restores aria-describedby when the hovered button is removed', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({
          tooltipsEnabled: true,
          tooltipDelayMs: 0,
          tooltipShowDetails: true,
          tooltipShowShortcuts: true,
          tooltipShowPhysics: false,
        });
        const ctrl = new UnifiedTooltipController();
        try {
          const btn = doc.createElement('button');
          btn.textContent = 'Run';
          btn.setAttribute('data-tooltip', 'Execute Simulation');
          btn.setAttribute('aria-describedby', 'pre-help');
          setRect(btn, { left: 100, top: 80, width: 90, height: 32 });
          doc.body.appendChild(btn);

          ctrl.install();
          const tip = ctrl.getTooltipElement()!;
          setTipSize(tip, 180, 36);

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.classList.contains('visible'), true);
          assert.equal(tip.getAttribute('aria-hidden'), 'false');
          assert.equal(btn.getAttribute('aria-describedby'), `pre-help ${tip.id}`);

          btn.remove();
          await flushMicrotasks();

          assert.equal(ctrl.isVisible(), false, 'removing hovered anchor must hide tooltip');
          assert.equal(tip.classList.contains('visible'), false);
          assert.equal(tip.getAttribute('aria-hidden'), 'true');
          assert.equal(btn.getAttribute('aria-describedby'), 'pre-help');
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      });
    });

    it('hides tooltip when an ancestor container unmounts or clears innerHTML', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0 });
        const ctrl = new UnifiedTooltipController();
        try {
          const container = doc.createElement('div');
          const inner = doc.createElement('div');
          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'Nested Control');
          setRect(btn, { left: 120, top: 100, width: 80, height: 30 });
          inner.appendChild(btn);
          container.appendChild(inner);
          doc.body.appendChild(container);

          ctrl.install();
          const tip = ctrl.getTooltipElement()!;
          setTipSize(tip, 160, 32);

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);

          container.remove();
          await flushMicrotasks();
          assert.equal(ctrl.isVisible(), false, 'unmounting ancestor container must hide tooltip');

          // Re-mount and clear via innerHTML = ''
          doc.body.appendChild(container);
          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);

          inner.innerHTML = '';
          await flushMicrotasks();
          assert.equal(ctrl.isVisible(), false, 'clearing ancestor innerHTML must hide tooltip');
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      });
    });

    it('cancels pending show timer when hovered anchor detaches before delay elapses', async (t) => {
      await withDom(async ({ window: win, document: doc }) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 200 });
        const ctrl = new UnifiedTooltipController();
        try {
          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'Delayed Control');
          setRect(btn, { left: 100, top: 80, width: 80, height: 30 });
          doc.body.appendChild(btn);

          ctrl.install();
          setTipSize(ctrl.getTooltipElement()!, 160, 32);

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), false);
          btn.remove();
          t.mock.timers.tick(250);
          assert.equal(ctrl.isVisible(), false, 'detached anchor must never show after delay');
          assert.equal(btn.getAttribute('aria-describedby'), null);
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      });
    });

    it('hides on scroll/resize/settings update if anchor is already detached, keeps alive on sibling removal or DOM move', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0, tooltipShowDetails: false });
        const ctrl = new UnifiedTooltipController();
        try {
          const hostA = doc.createElement('div');
          const hostB = doc.createElement('div');
          const btn = doc.createElement('button');
          btn.setAttribute('data-tip-title', 'Moveable');
          btn.setAttribute('data-tip', 'Detailed body');
          setRect(btn, { left: 100, top: 100, width: 80, height: 30 });
          const sibling = doc.createElement('button');
          sibling.setAttribute('data-tooltip', 'Sibling');
          hostA.appendChild(btn);
          hostA.appendChild(sibling);
          doc.body.appendChild(hostA);
          doc.body.appendChild(hostB);

          ctrl.install();
          setTipSize(ctrl.getTooltipElement()!, 160, 32);

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);

          // Removing unrelated sibling does not hide active tooltip
          sibling.remove();
          await flushMicrotasks();
          assert.equal(ctrl.isVisible(), true);

          // Moving active anchor while keeping it connected preserves tooltip
          hostB.appendChild(btn);
          await flushMicrotasks();
          assert.equal(btn.isConnected, true);
          assert.equal(ctrl.isVisible(), true);

          // Synchronous detach + scroll before MutationObserver microtask runs hides immediately
          btn.remove();
          win.dispatchEvent(new win.Event('scroll'));
          assert.equal(ctrl.isVisible(), false, 'scroll on detached anchor must hide synchronously');

          // Re-attach, show, detach, then trigger settings change before microtask
          hostB.appendChild(btn);
          await flushMicrotasks();
          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          btn.remove();
          settingsStore.update({ tooltipShowDetails: true });
          assert.equal(ctrl.isVisible(), false, 'settings update must not re-render detached anchor');
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      });
    });
  });

  describe('Warnings about the data', () => {
    for (const [file, marker, html] of [
      ['SpectraPane', 'data-spectra-anomaly-chip', '<span data-spectra-anomaly-chip>3 Flags</span>'],
      ['Hdf5Modal', 'hdf5-load-warn', '<span class="hdf5-load-warn">5 import warnings</span>'],
    ]) {
      it(`${file}: the text shows on hover and stays on click, whatever the tooltip settings`, async () => {
        assert.ok(readFileSync(resolve(process.cwd(), `src/components/${file}.ts`), 'utf8').includes(marker));
        await withDom(async ({ window: win, document: doc }) => {
          const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0, tooltipShowDetails: false });
          const ctrl = new UnifiedTooltipController();
          try {
            doc.body.innerHTML = `${html}<button data-tip-title="Split" data-tip="Help text">Split</button>`;
            const [warn, help] = [doc.body.children[0], doc.body.children[1]];
            warn.setAttribute('data-tip-title', 'Heading');
            warn.setAttribute('data-tip', 'The line is saturated');
            for (const el of [warn, help]) setRect(el, { left: 100, top: 100, width: 80, height: 30 });
            ctrl.install();
            const tip = ctrl.getTooltipElement()!;
            setTipSize(tip, 160, 32);
            const body = () => tip.querySelector<HTMLElement>('[data-tip-slot="body"]')!;

            dispatchPointer(doc, win, 'pointerover', warn, { pointerType: 'mouse' });
            assert.equal(body().hidden, false);
            assert.match(body().textContent ?? '', /saturated/);
            assert.ok(tip.classList.contains('has-text'), 'a warning can be reached with the pointer');

            dispatchPointer(doc, win, 'pointerdown', warn);
            dispatchPointer(doc, win, 'click', warn);
            assert.equal(ctrl.isVisible(), true);

            dispatchPointer(doc, win, 'pointerover', help, { pointerType: 'mouse' });
            assert.equal(body().hidden, true, 'help stays opt-in');
            assert.ok(!tip.classList.contains('has-text'), 'a bare label lets clicks through');
            dispatchPointer(doc, win, 'click', help);
            assert.equal(ctrl.isVisible(), false);

            settingsStore.update({ tooltipsEnabled: false });
            dispatchPointer(doc, win, 'click', warn);
            assert.equal(ctrl.isVisible(), true, 'a click reads the warning even with tooltips off');
          } finally {
            ctrl.dispose();
            restoreSettings();
          }
        });
      });
    }

    it('only a card with text takes the pointer', () => {
      const css = readFileSync(resolve(process.cwd(), 'src/styles/unified-tooltip.css'), 'utf8');
      const owners = [...css.matchAll(/([^{}]+)\{[^{}]*pointer-events: auto;/g)].map((m) => m[1].trim().split('\n').pop());
      assert.deepEqual(owners, ['.cgs-tooltip-card.visible.has-text']);
    });
  });

  describe('2. Scroll/resize repositioning & viewport clamping', () => {
    it('repositions on scroll without rewriting DOM nodes or spamming postMessage, flips at edges, and hides when offscreen', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0 });
        const ctrl = new UnifiedTooltipController();
        try {
          let postCount = 0;
          const iframe = doc.createElement('iframe');
          Object.defineProperty(iframe, 'contentWindow', {
            configurable: true,
            value: { postMessage: () => { postCount += 1; } },
          });
          doc.body.appendChild(iframe);

          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'Scrollable Anchor');
          setRect(btn, { left: 200, top: 100, width: 80, height: 30 });
          doc.body.appendChild(btn);

          ctrl.install();
          const tip = ctrl.getTooltipElement()!;
          setTipSize(tip, 180, 40);

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.getAttribute('data-placement'), 'bottom');
          assert.equal(tip.style.left, '150px');
          assert.equal(tip.style.top, '138px');
          const titleNode = tip.querySelector('[data-tip-slot="title"]')!;
          const titleTextNode = titleNode.firstChild;
          const initialPosts = postCount;

          // Move anchor downward within viewport -> repositions synchronously without DOM churn or postMessage
          setRect(btn, { left: 200, top: 260, width: 80, height: 30 });
          win.dispatchEvent(new win.Event('scroll'));
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.getAttribute('data-placement'), 'bottom');
          assert.equal(tip.style.top, '298px');
          assert.equal(titleNode.firstChild, titleTextNode, 'scroll reposition must not rewrite tooltip content nodes');
          assert.equal(postCount, initialPosts, 'scroll reposition must not re-broadcast hide postMessage');

          // Move anchor near bottom edge -> flips placement to top
          setRect(btn, { left: 200, top: 870, width: 80, height: 24 });
          win.dispatchEvent(new win.Event('scroll'));
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.getAttribute('data-placement'), 'top');
          assert.equal(tip.style.top, `${870 - 40 - 8}px`);

          // Scroll anchor completely above viewport -> hides
          setRect(btn, { left: 200, top: -60, width: 80, height: 30 });
          win.dispatchEvent(new win.Event('scroll'));
          assert.equal(ctrl.isVisible(), false, 'scrolling anchor completely offscreen must hide tooltip');
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      }, { width: 1280, height: 900 });
    });

    it('ignores unrelated container scroll and hides when scrolled outside an overflow-auto ancestor', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0 });
        const ctrl = new UnifiedTooltipController();
        try {
          const otherPane = doc.createElement('div');
          otherPane.style.overflowY = 'auto';
          setRect(otherPane, { left: 600, top: 0, width: 300, height: 400 });

          const scroller = doc.createElement('div');
          scroller.style.overflowY = 'auto';
          setRect(scroller, { left: 0, top: 50, width: 300, height: 200 });

          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'In Scroller');
          setRect(btn, { left: 60, top: 120, width: 80, height: 30 });
          scroller.appendChild(btn);
          doc.body.appendChild(scroller);
          doc.body.appendChild(otherPane);

          ctrl.install();
          const tip = ctrl.getTooltipElement()!;
          setTipSize(tip, 160, 36);

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          const origTop = tip.style.top;

          // Scroll unrelated pane even if anchor rect moved -> ignored
          setRect(btn, { left: 60, top: 140, width: 80, height: 30 });
          otherPane.dispatchEvent(new win.Event('scroll', { bubbles: false }) as unknown as Event);
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.style.top, origTop);

          // Scroll owning container while anchor stays inside -> repositions
          scroller.dispatchEvent(new win.Event('scroll', { bubbles: false }) as unknown as Event);
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.style.top, '178px');

          // Scroll anchor completely above clipping container -> hides
          setRect(btn, { left: 60, top: 10, width: 80, height: 30 });
          scroller.dispatchEvent(new win.Event('scroll', { bubbles: false }) as unknown as Event);
          assert.equal(ctrl.isVisible(), false, 'anchor clipped outside scroll container must hide tooltip');
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      }, { width: 1280, height: 720 });
    });

    it('cancels pending showTimer on relevant scroll (hover and keyboard focus) while ignoring unrelated container scroll', async (t) => {
      await withDom(async ({ window: win, document: doc }) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 200 });
        const ctrl = new UnifiedTooltipController();
        try {
          const otherPane = doc.createElement('div');
          otherPane.style.overflowY = 'auto';
          setRect(otherPane, { left: 600, top: 0, width: 300, height: 400 });

          const scroller = doc.createElement('div');
          scroller.style.overflowY = 'auto';
          setRect(scroller, { left: 0, top: 50, width: 300, height: 200 });

          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'Delayed Scroll Target');
          setRect(btn, { left: 60, top: 120, width: 80, height: 30 });
          Object.defineProperty(btn, 'matches', {
            configurable: true,
            value: (sel: string) => sel === ':focus-visible',
          });
          scroller.appendChild(btn);
          doc.body.appendChild(scroller);
          doc.body.appendChild(otherPane);

          ctrl.install();
          setTipSize(ctrl.getTooltipElement()!, 160, 36);

          // 1. Pointer hover + unrelated container scroll -> pending showTimer stays alive
          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), false);
          otherPane.dispatchEvent(new win.Event('scroll', { bubbles: false }) as unknown as Event);
          t.mock.timers.tick(250);
          assert.equal(ctrl.isVisible(), true, 'unrelated container scroll must not cancel pending hover showTimer');
          ctrl.hide();

          // 2. Pointer hover + owning container scroll -> cancels pending showTimer
          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          setRect(btn, { left: 60, top: -40, width: 80, height: 30 });
          scroller.dispatchEvent(new win.Event('scroll', { bubbles: false }) as unknown as Event);
          t.mock.timers.tick(250);
          assert.equal(ctrl.isVisible(), false, 'owning container scroll must cancel pending hover showTimer');

          // 3. Keyboard focus + window scroll -> cancels pending showTimer even without blur/pointerout
          setRect(btn, { left: 60, top: 120, width: 80, height: 30 });
          const FocusCtor = (win as unknown as { FocusEvent?: typeof win.Event }).FocusEvent ?? win.Event;
          btn.dispatchEvent(new FocusCtor('focusin', { bubbles: true }) as unknown as Event);
          setRect(btn, { left: 60, top: -80, width: 80, height: 30 });
          win.dispatchEvent(new win.Event('scroll'));
          t.mock.timers.tick(250);
          assert.equal(ctrl.isVisible(), false, 'window scroll must cancel pending focus showTimer');

          // 4. Keyboard focus + unrelated container scroll -> keeps pending showTimer alive
          setRect(btn, { left: 60, top: 120, width: 80, height: 30 });
          btn.dispatchEvent(new FocusCtor('focusin', { bubbles: true }) as unknown as Event);
          otherPane.dispatchEvent(new win.Event('scroll', { bubbles: false }) as unknown as Event);
          t.mock.timers.tick(250);
          assert.equal(ctrl.isVisible(), true, 'unrelated container scroll must not cancel pending focus showTimer');
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      }, { width: 1280, height: 720 });
    });

    it('repositions and clamps on window resize and handles ultra-tiny and non-finite viewports', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0 });
        const ctrl = new UnifiedTooltipController();
        try {
          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'Edge Control');
          setRect(btn, { left: 300, top: 120, width: 80, height: 30 });
          doc.body.appendChild(btn);

          ctrl.install();
          const tip = ctrl.getTooltipElement()!;
          setTipSize(tip, 180, 40);

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.style.left, '250px');

          // Shrink viewport -> resize clamps tooltip within [10, 320 - 180 - 10] = [10, 130]
          Object.defineProperty(win, 'innerWidth', { configurable: true, value: 320 });
          Object.defineProperty(win, 'innerHeight', { configurable: true, value: 240 });
          win.dispatchEvent(new win.Event('resize'));
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.style.left, '130px');

          // Ultra-tiny viewport (<= 2 * VIEWPORT_MARGIN) clamps to 0px without NaN or negative overflow
          Object.defineProperty(win, 'innerWidth', { configurable: true, value: 12 });
          Object.defineProperty(win, 'innerHeight', { configurable: true, value: 12 });
          win.dispatchEvent(new win.Event('resize'));
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.style.left, '0px');
          assert.equal(tip.style.top, '0px');

          // Non-finite / negative viewport dimensions fall back to safe defaults (1280x720)
          Object.defineProperty(win, 'innerWidth', { configurable: true, value: Number.NaN });
          Object.defineProperty(win, 'innerHeight', { configurable: true, value: -5 });
          win.dispatchEvent(new win.Event('resize'));
          assert.equal(ctrl.isVisible(), true);
          assert.equal(Number.isFinite(parseInt(tip.style.left, 10)), true);
          assert.equal(Number.isFinite(parseInt(tip.style.top, 10)), true);
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      }, { width: 1280, height: 720 });
    });

    it('hides cleanly on NaN/Infinity/negative/throwing rects, tolerates missing right/bottom, and guards invalid CSS zoom', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0 });
        const ctrl = new UnifiedTooltipController();
        try {
          const parent = doc.createElement('div');
          setRect(parent, { left: 20, top: 20, width: 400, height: 400 });
          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'Rect Edge Case');
          parent.appendChild(btn);
          doc.body.appendChild(parent);

          ctrl.install();
          const tip = ctrl.getTooltipElement()!;
          setTipSize(tip, 180, 40);

          const badRects = [
            { left: Number.NaN, top: 80, width: 80, height: 30, right: Number.NaN, bottom: 110 },
            { left: 80, top: Number.POSITIVE_INFINITY, width: 80, height: 30, right: 160, bottom: Number.POSITIVE_INFINITY },
            { left: 80, top: 80, width: -10, height: 30, right: 70, bottom: 110 },
            { left: 80, top: 80, width: 80, height: 0, right: 160, bottom: 80 },
          ];

          for (const bad of badRects) {
            setRect(btn, bad);
            dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
            assert.equal(ctrl.isVisible(), false, `invalid rect ${JSON.stringify(bad)} must hide tooltip instead of falling back to parent`);
            assert.equal(tip.style.left.includes('NaN'), false);
            assert.equal(tip.style.top.includes('NaN'), false);
          }

          // Throwing getBoundingClientRect()
          Object.defineProperty(btn, 'getBoundingClientRect', {
            configurable: true,
            value: () => { throw new Error('layout error'); },
          });
          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), false);

          // Valid rect with NaN right/bottom falls back to left+width / top+height
          setRect(btn, { left: 100, top: 80, width: 80, height: 30, right: Number.NaN, bottom: Number.NaN });
          const origGcs = win.getComputedStyle.bind(win);
          win.getComputedStyle = ((el: unknown) => {
            const st = origGcs(el as Parameters<typeof origGcs>[0]);
            return new Proxy(st, {
              get(target, prop) {
                if (prop === 'zoom') return 'NaN';
                return Reflect.get(target, prop);
              },
            });
          }) as unknown as typeof win.getComputedStyle;

          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.style.left, '50px');
          assert.equal(tip.style.top, '118px');

          // Zero-size hidden input inside label still uses label rect
          const label = doc.createElement('label') as HTMLLabelElement;
          setRect(label, { left: 200, top: 150, width: 100, height: 28 });
          const hiddenInput = doc.createElement('input');
          hiddenInput.setAttribute('data-tooltip', 'Labelled Hidden Input');
          setRect(hiddenInput, { left: 0, top: 0, width: 0, height: 0 });
          label.appendChild(hiddenInput);
          doc.body.appendChild(label);

          dispatchPointer(doc, win, 'pointerover', hiddenInput, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.style.left, '160px');
          assert.equal(tip.style.top, '186px');
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      }, { width: 1280, height: 720 });
    });
  });

  describe('3. Text-only XSS safety & timer/listener cleanup on destroy', () => {
    it('renders plain and mixed HTML/LaTeX XSS payloads safely with zero executable elements or attributes', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({
          tooltipsEnabled: true,
          tooltipDelayMs: 0,
          tooltipShowDetails: true,
          tooltipShowShortcuts: true,
          tooltipShowPhysics: true,
        });
        const ctrl = new UnifiedTooltipController();
        try {
          (win as unknown as Record<string, unknown>).__cgsXssFired = false;

          const plainPayloads = [
            '<img src=x onerror="window.__cgsXssFired=true">',
            '<script>window.__cgsXssFired=true</script>',
            '<svg onload="window.__cgsXssFired=true"></svg>',
            '<a href="javascript:alert(1)">link</a>',
            '<var class="cgs-var" onclick="window.__cgsXssFired=true">x</var>',
          ];

          ctrl.install();
          const tip = ctrl.getTooltipElement()!;
          setTipSize(tip, 200, 40);
          const titleSlot = tip.querySelector('[data-tip-slot="title"]')!;
          const bodySlot = tip.querySelector('[data-tip-slot="body"]')!;
          const physicsSlot = tip.querySelector('[data-tip-slot="physics"]')!;
          const shortcutSlot = tip.querySelector('[data-tip-slot="shortcut"]')!;

          for (const payload of plainPayloads) {
            const btn = doc.createElement('button');
            btn.setAttribute('data-tip-title', payload);
            btn.setAttribute('data-tip', payload);
            btn.setAttribute('data-tip-physics', payload);
            btn.setAttribute('data-tip-shortcut', payload);
            setRect(btn, { left: 100, top: 80, width: 80, height: 30 });
            doc.body.appendChild(btn);

            dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
            assert.equal(ctrl.isVisible(), true);
            assert.equal(tip.querySelectorAll('img, script, svg, a, iframe, object, embed').length, 0);
            assert.equal(titleSlot.children.length, 0, `plain title must use textContent for ${payload}`);
            assert.equal(titleSlot.textContent, payload);
            assert.equal(bodySlot.children.length, 0, `plain body must use textContent for ${payload}`);
            assert.equal(bodySlot.textContent, payload);
            assert.equal(physicsSlot.children.length, 0, `plain physics must use textContent for ${payload}`);
            assert.equal(physicsSlot.textContent, payload);
            assert.equal(shortcutSlot.children.length, 0);
            assert.equal(shortcutSlot.textContent, payload);
            assert.equal((win as unknown as Record<string, unknown>).__cgsXssFired, false);
          }

          // Mixed astrophysics math + XSS + pipe line breaks + malformed angle brackets
          const mixedBtn = doc.createElement('button');
          mixedBtn.setAttribute('data-tip-title', 'chi^2 <<script>window.__cgsXssFired=true</script>');
          mixedBtn.setAttribute('data-tip', 'x_HI <img src=x onerror=alert(1)> | $\\mathrm{<svg onload=alert(1)>}$');
          mixedBtn.setAttribute('data-tip-physics', 'log N(<img src=x>) | 10^{<script>1</script>} <');
          setRect(mixedBtn, { left: 100, top: 80, width: 80, height: 30 });
          doc.body.appendChild(mixedBtn);

          dispatchPointer(doc, win, 'pointerover', mixedBtn, { pointerType: 'mouse' });
          assert.equal(ctrl.isVisible(), true);
          assert.equal(tip.querySelectorAll('img, script, svg, a, iframe').length, 0);
          for (const el of Array.from(tip.querySelectorAll('*'))) {
            for (const attr of Array.from(el.attributes)) {
              assert.equal(/^on/i.test(attr.name), false, `unexpected event handler attribute ${attr.name}`);
            }
          }
          assert.equal(bodySlot.querySelectorAll('br').length, 1);
          assert.ok(titleSlot.innerHTML.includes('<var class="cgs-var">χ</var><sup>2</sup>'));
          assert.ok(bodySlot.innerHTML.includes('<var class="cgs-var">x</var><sub>HI</sub>'));
          assert.equal((win as unknown as Record<string, unknown>).__cgsXssFired, false);
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      });
    });

    it('clears timers, disconnects observer, unsubscribes settings, and removes every registered listener on dispose()', async (t) => {
      await withDom(async ({ window: win, document: doc }) => {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 150 });

        type ListenerEntry = { target: string; type: string; listener: EventListenerOrEventListenerObject; capture: boolean };
        const activeListeners = new Map<string, ListenerEntry>();
        const keyOf = (target: string, type: string, capture: unknown): string => {
          const cap = typeof capture === 'boolean' ? capture : Boolean((capture as AddEventListenerOptions | undefined)?.capture);
          return `${target}:${type}:${cap}`;
        };
        const spyTarget = (name: string, target: EventTarget) => {
          const origAdd = target.addEventListener.bind(target);
          const origRemove = target.removeEventListener.bind(target);
          const seen = new WeakMap<EventListenerOrEventListenerObject, number>();
          let seq = 0;
          const idOf = (fn: EventListenerOrEventListenerObject) => {
            if (!seen.has(fn)) seen.set(fn, ++seq);
            return seen.get(fn)!;
          };
          target.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) => {
            if (listener) {
              const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
              activeListeners.set(`${keyOf(name, type, opts)}#${idOf(listener)}`, {
                target: name,
                type,
                listener,
                capture: cap,
              });
            }
            return origAdd(type, listener, opts);
          }) as typeof target.addEventListener;
          target.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) => {
            if (listener) {
              activeListeners.delete(`${keyOf(name, type, opts)}#${idOf(listener)}`);
            }
            return origRemove(type, listener, opts);
          }) as typeof target.removeEventListener;
        };

        spyTarget('document', doc);
        spyTarget('docEl', doc.documentElement);
        spyTarget('window', win as unknown as EventTarget);

        const ctrl = new UnifiedTooltipController();
        try {
          const btn = doc.createElement('button');
          btn.setAttribute('data-tooltip', 'Cleanup Target');
          btn.setAttribute('aria-describedby', 'orig-desc');
          setRect(btn, { left: 100, top: 80, width: 80, height: 30 });
          doc.body.appendChild(btn);

          ctrl.install();
          assert.ok(activeListeners.size >= 10, 'expected document/docEl/window listeners to be installed');
          assert.equal(doc.documentElement.getAttribute('data-cgs-unified-tooltip'), '1');

          // Start a pending showTimer and dispose before it fires
          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          ctrl.dispose();
          assert.equal(activeListeners.size, 0, `expected zero leaked listeners after dispose(), left: ${Array.from(activeListeners.keys()).join(', ')}`);
          assert.equal(doc.getElementById('cgs-unified-tooltip'), null);
          assert.equal(doc.documentElement.hasAttribute('data-cgs-unified-tooltip'), false);

          t.mock.timers.tick(500);
          assert.equal(ctrl.isVisible(), false, 'disposed showTimer must not fire');

          // Re-install, show tooltip, start hideTimer, dispose mid-grace-window
          ctrl.install();
          setTipSize(ctrl.getTooltipElement()!, 160, 32);
          dispatchPointer(doc, win, 'pointerover', btn, { pointerType: 'mouse' });
          t.mock.timers.tick(150);
          assert.equal(ctrl.isVisible(), true);
          assert.ok(btn.getAttribute('aria-describedby')?.startsWith('orig-desc '));

          dispatchPointer(doc, win, 'pointerout', btn, { pointerType: 'mouse', relatedTarget: doc.body });
          ctrl.dispose();
          // Idempotent second dispose
          ctrl.dispose();
          assert.equal(activeListeners.size, 0);
          assert.equal(btn.getAttribute('aria-describedby'), 'orig-desc');
          assert.equal(ctrl.isVisible(), false);
          t.mock.timers.tick(500);
          assert.equal(ctrl.isVisible(), false);

          // Post-dispose events and dynamic title mutations must be ignored
          const late = doc.createElement('button');
          late.setAttribute('title', 'Post-Dispose Native');
          doc.body.appendChild(late);
          await flushMicrotasks();
          assert.equal(late.getAttribute('title'), 'Post-Dispose Native', 'disconnected observer must ignore mutations');
          dispatchPointer(doc, win, 'pointerover', late, { pointerType: 'mouse' });
          t.mock.timers.tick(300);
          assert.equal(ctrl.isVisible(), false);
          settingsStore.update({ tooltipsEnabled: false });
          settingsStore.update({ tooltipsEnabled: true });
        } finally {
          ctrl.dispose();
          restoreSettings();
        }
      });
    });

    it('removes listeners from the originally installed document/window even if globals are swapped before dispose()', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const restoreSettings = withFreshSettings({ tooltipsEnabled: true, tooltipDelayMs: 0 });
        const removed: string[] = [];
        const origDocRemove = doc.removeEventListener.bind(doc) as (...args: unknown[]) => void;
        const origWinRemove = win.removeEventListener.bind(win) as (...args: unknown[]) => void;
        doc.removeEventListener = ((type: string, ...rest: unknown[]) => {
          removed.push(`doc:${type}`);
          return origDocRemove(type, ...rest);
        }) as unknown as typeof doc.removeEventListener;
        win.removeEventListener = ((type: string, ...rest: unknown[]) => {
          removed.push(`win:${type}`);
          return origWinRemove(type, ...rest);
        }) as unknown as typeof win.removeEventListener;

        const ctrl = new UnifiedTooltipController();
        const prevDoc = globalThis.document;
        const prevWin = globalThis.window;
        try {
          ctrl.install();
          // Simulate global replacement prior to dispose()
          (globalThis as Record<string, unknown>).document = undefined;
          (globalThis as Record<string, unknown>).window = undefined;
          ctrl.dispose();

          assert.ok(removed.includes('doc:pointerover'));
          assert.ok(removed.includes('doc:fullscreenchange'));
          assert.ok(removed.includes('win:scroll'));
          assert.ok(removed.includes('win:resize'));
          assert.ok(removed.includes('win:message'));
          assert.equal(doc.documentElement.hasAttribute('data-cgs-unified-tooltip'), false);
        } finally {
          (globalThis as Record<string, unknown>).document = prevDoc;
          (globalThis as Record<string, unknown>).window = prevWin;
          ctrl.dispose();
          restoreSettings();
        }
      });
    });
  });
});
