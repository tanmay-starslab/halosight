import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  TERMINAL_MAX_HEIGHT_PX,
  TERMINAL_MIN_HEIGHT_PX,
  clampTerminalHeightPx,
  shouldTerminalEscapeClose,
} from '../components/TerminalDrawer';
import {
  ASK_DRAWER_MAX_WIDTH_PX,
  ASK_DRAWER_MIN_WIDTH_PX,
  clampAskDrawerWidthPx,
} from '../components/AskChatDrawer';
import { StatusBar, formatInFlightStatus } from '../components/StatusBar';
import { createInFlightTracker, inFlightTracker } from '../api/requestScheduler';
import { withDom } from '../test/domHarness';

const UI_SRC_ROOT = path.resolve(process.cwd(), 'src');

function readUiSource(relPath: string): string {
  return fs.readFileSync(path.join(UI_SRC_ROOT, relPath), 'utf8');
}

describe('Wave 171C: TerminalDrawer ergonomics, resize cursor lock & xterm-safe Escape', () => {
  it('clamps terminal drawer height within WCAG/viewport bounds', () => {
    assert.equal(clampTerminalHeightPx(80, 1000), TERMINAL_MIN_HEIGHT_PX);
    assert.equal(clampTerminalHeightPx(420, 1000), 420);
    assert.equal(clampTerminalHeightPx(1200, 1200), TERMINAL_MAX_HEIGHT_PX);
    assert.equal(TERMINAL_MAX_HEIGHT_PX, 520, 'Must match settingsStore.clampTerminalHeightPx cap');
    // Respects 78% viewport cap on smaller screens
    assert.equal(clampTerminalHeightPx(600, 500), Math.round(500 * 0.78));
    // Non-finite values fall back safely
    assert.equal(clampTerminalHeightPx(Number.NaN, 1000), 360);
  });

  it('allows Escape to close TerminalDrawer for normal controls while yielding to xterm/PTY and IME', () => {
    const plainTarget = {
      closest: () => null,
    } as unknown as EventTarget;
    const xtermTarget = {
      closest: (sel: string) => (sel.includes('.xterm') ? {} : null),
    } as unknown as EventTarget;
    const ptyTarget = {
      closest: (sel: string) => (sel.includes('.tw-pty') ? {} : null),
    } as unknown as EventTarget;

    assert.equal(shouldTerminalEscapeClose({ key: 'Escape', target: plainTarget }), true);
    assert.equal(shouldTerminalEscapeClose({ key: 'Enter', target: plainTarget }), false);
    assert.equal(
      shouldTerminalEscapeClose(
        { key: 'Escape', defaultPrevented: true, target: plainTarget },
        { ignoreDefaultPrevented: true },
      ),
      true,
      'ModalFocusTrap calls consumeEscapeEvent before onEscape, so ignoreDefaultPrevented must still allow closing',
    );
    assert.equal(
      shouldTerminalEscapeClose(
        { key: 'Escape', defaultPrevented: true, target: xtermTarget },
        { ignoreDefaultPrevented: true },
      ),
      false,
      'Even with ignoreDefaultPrevented, xterm targets must still block drawer Escape close',
    );
    assert.equal(
      shouldTerminalEscapeClose({ key: 'Escape', isComposing: true, target: plainTarget }),
      false,
    );
    assert.equal(
      shouldTerminalEscapeClose({ key: 'Escape', keyCode: 229, target: plainTarget }),
      false,
    );
    assert.equal(
      shouldTerminalEscapeClose({ key: 'Escape', target: xtermTarget }),
      false,
      'Escape inside .xterm must reach the interactive shell instead of closing the drawer',
    );
    assert.equal(
      shouldTerminalEscapeClose({ key: 'Escape', target: ptyTarget }),
      false,
      'Escape inside .tw-pty must reach the interactive shell instead of closing the drawer',
    );
  });

  it('wires row-resize handle with data-cursor-lock, pointer cursors, focus restoration, and >=24px targets', () => {
    const src = readUiSource('components/TerminalDrawer.ts');

    // Resize handle semantics and cursor lock lifecycle
    assert.match(src, /data-resize-handle|dataset\.resizeHandle\s*=\s*'terminal-height'/);
    assert.match(src, /setAttribute\('role',\s*'separator'\)/);
    assert.match(src, /setAttribute\('aria-orientation',\s*'horizontal'\)/);
    assert.match(src, /setElementCursor\(this\.resizeHandleEl,\s*'row-resize'\)/);
    assert.match(src, /lockGlobalCursor\('row-resize'\)/);
    assert.match(src, /lockGlobalCursor\(null\)/);
    assert.match(src, /this\.activeResizeCleanup\?\.\(\)/);

    // Semantic pointer / not-allowed cursors on buttons
    assert.match(src, /setElementCursor\(refreshBtn,\s*'pointer'\)/);
    assert.match(src, /setElementCursor\(closeBtn,\s*'pointer'\)/);
    assert.match(src, /data-terminal-copy-optin data-cursor="pointer"/);
    assert.match(src, /setElementCursor\(this\.runBtnEl,\s*this\.runBtnEl\.disabled \? 'not-allowed' : 'pointer'\)/);

    // Smart Escape guard & focus restoration
    assert.match(src, /shouldTerminalEscapeClose\(ev/);
    assert.match(src, /resolveModalOpenerElement/);
    assert.match(src, /focusTarget\.focus\(\{\s*preventScroll:\s*true\s*\}\)/);

    // WCAG 2.2 AA >= 24x24px touch targets
    assert.match(src, /\.terminal-drawer \.terminal-btn,[\s\S]*?min-height:\s*24px;[\s\S]*?min-width:\s*24px;/);
  });
});

describe('Wave 171C: AskChatDrawer ergonomics, col-resize cursor lock & focus restoration', () => {
  it('clamps AskChatDrawer width within WCAG/viewport bounds', () => {
    assert.equal(clampAskDrawerWidthPx(200, 1440), ASK_DRAWER_MIN_WIDTH_PX);
    assert.equal(clampAskDrawerWidthPx(480, 1440), 480);
    assert.equal(clampAskDrawerWidthPx(950, 1440), ASK_DRAWER_MAX_WIDTH_PX);
    // Respects 72% viewport cap on narrow viewports
    assert.equal(clampAskDrawerWidthPx(700, 700), Math.round(700 * 0.72));
    assert.equal(clampAskDrawerWidthPx(Number.NaN, 1440), 416);
  });

  it('wires col-resize handle with data-cursor-lock, pointer cursors, IME-safe Escape, and >=24px targets', () => {
    const src = readUiSource('components/AskChatDrawer.ts');

    // Resize handle semantics and cursor lock lifecycle
    assert.match(src, /dataset\.resizeHandle\s*=\s*'ask-width'/);
    assert.match(src, /setAttribute\('role',\s*'separator'\)/);
    assert.match(src, /setAttribute\('aria-orientation',\s*'vertical'\)/);
    assert.match(src, /setElementCursor\(this\.resizeHandleEl,\s*'col-resize'\)/);
    assert.match(src, /lockGlobalCursor\('col-resize'\)/);
    assert.match(src, /lockGlobalCursor\(null\)/);
    assert.match(src, /this\.activeResizeCleanup\?\.\(\)/);

    // Semantic pointer / not-allowed cursors on interactive controls
    assert.match(src, /setElementCursor\(this\.clearBtnEl,\s*'pointer'\)/);
    assert.match(src, /setElementCursor\(this\.closeBtnEl,\s*'pointer'\)/);
    assert.match(src, /setElementCursor\(this\.sendBtnEl,\s*'pointer'\)/);
    assert.match(src, /setElementCursor\(this\.sendBtnEl,\s*next \? 'not-allowed' : 'pointer'\)/);

    // Focus restoration & IME-safe Escape (checks isComposing BEFORE consumeEscapeEvent)
    assert.match(src, /this\.openerEl = resolveModalOpenerElement\(/);
    assert.match(src, /private readonly onDocumentKeyDown = \(e: KeyboardEvent\): void =>/);
    assert.match(src, /if \(e\.isComposing \|\| e\.keyCode === 229\) return;[\s\S]*?consumeEscapeEvent\(e\);/);
    assert.match(src, /this\.openerEl\.focus\(\{\s*preventScroll:\s*true\s*\}\)/);

    // WCAG 2.2 AA >= 24x24px touch targets on drawer action controls
    assert.match(src, /\.ask-hdr-btn\s*\{[\s\S]*?height:\s*28px;[\s\S]*?min-width:\s*28px;/);
    assert.match(src, /\.ask-send-btn\s*\{[\s\S]*?width:\s*32px;[\s\S]*?height:\s*32px;/);
    assert.match(src, /\.ask-meta-btn\s*\{[\s\S]*?min-height:\s*24px;[\s\S]*?min-width:\s*24px;/);
    assert.match(src, /\.ask-action-btn\s*\{[\s\S]*?min-height:\s*24px;[\s\S]*?min-width:\s*24px;/);
    assert.match(src, /\.ask-cite-bib-btn\s*\{[\s\S]*?min-height:\s*24px;[\s\S]*?min-width:\s*24px;/);
  });
});

describe('Wave 171C: StatusBar non-jittering in-flight indicator, cursors & WCAG targets', () => {
  it('formatInFlightStatus cleanly formats idle, single-job, and multi-job snapshots', () => {
    const tracker = createInFlightTracker(() => 1000);

    const idle = formatInFlightStatus(tracker.getSnapshot());
    assert.deepEqual(idle, {
      busy: false,
      count: 0,
      label: 'Computing…',
      countText: '',
      ariaLabel: 'Idle',
    });

    const done1 = tracker.begin({
      key: 'fits-map',
      label: 'Computing 2D map…',
      workspace: 'fits',
    });
    const one = formatInFlightStatus(tracker.getSnapshot());
    assert.deepEqual(one, {
      busy: true,
      count: 1,
      label: 'Computing 2D map…',
      countText: '',
      ariaLabel: 'Computing 2D map…',
    });

    const done2 = tracker.begin({
      key: 'spectra-ray',
      label: 'Updating spectrum…',
      workspace: 'spectra',
    });
    const two = formatInFlightStatus(tracker.getSnapshot());
    assert.deepEqual(two, {
      busy: true,
      count: 2,
      label: 'Updating spectrum…',
      countText: '2',
      ariaLabel: 'Updating spectrum… (2 active requests)',
    });

    done1();
    done2();
    const after = formatInFlightStatus(tracker.getSnapshot());
    assert.equal(after.busy, false);
    assert.equal(after.count, 0);
    assert.equal(after.countText, '');
  });

  it('mounts a polite, atomic status pill that follows the tracker, with pointer controls and 24px targets', async () => {
    await withDom(async ({ document }) => {
      const bar = new StatusBar({});
      document.body.appendChild(bar.el);
      try {
        const pill = bar.el.querySelector<HTMLElement>('[data-slot="sb-computing-pill"]');
        assert.ok(pill, 'computing pill missing');
        assert.equal(pill.getAttribute('role'), 'status');
        assert.equal(pill.getAttribute('aria-live'), 'polite');
        assert.equal(pill.getAttribute('aria-atomic'), 'true');
        assert.equal(pill.getAttribute('data-inflight-count'), '0');
        assert.equal(pill.getAttribute('data-inflight-state'), 'idle');
        const count = bar.el.querySelector<HTMLElement>('[data-slot="sb-computing-count"]');
        assert.ok(count, 'count slot missing');
        assert.equal(count.hidden, true, 'count hidden while idle');

        const done1 = inFlightTracker.begin({ key: 'sb-test-a', label: 'Computing 2D map…', workspace: 'fits' });
        const done2 = inFlightTracker.begin({ key: 'sb-test-b', label: 'Updating spectrum…', workspace: 'spectra' });
        try {
          assert.equal(pill.getAttribute('data-inflight-count'), '2');
          assert.notEqual(pill.getAttribute('data-inflight-state'), 'idle');
          assert.equal(count.hidden, false);
          assert.equal(count.textContent, '2');
          assert.match(pill.getAttribute('aria-label') ?? pill.textContent ?? '', /Updating spectrum/);
        } finally {
          done1();
          done2();
        }
        assert.equal(pill.getAttribute('data-inflight-count'), '0');
        assert.equal(pill.getAttribute('data-inflight-state'), 'idle');
        assert.equal(count.hidden, true);
        // Same mounted bar: module styles are only injected into the first document.
        const buttons = [
          '[data-action="toggle-bg-activity"]',
          '[data-action="open-credits"]',
          '[data-toggle-perf-hud]',
        ].map((sel) => bar.el.querySelector<HTMLElement>(sel));
        for (const btn of buttons) {
          assert.ok(btn, 'status bar button missing');
          assert.equal(btn.getAttribute('data-cursor'), 'pointer');
          assert.ok(parseFloat(getComputedStyle(btn).minHeight) >= 24, 'min-height >= 24px');
          assert.ok(parseFloat(getComputedStyle(btn).minWidth) >= 24, 'min-width >= 24px');
        }
        const pillStyle = getComputedStyle(pill);
        assert.ok(parseFloat(pillStyle.minWidth) >= 136, 'pill keeps a fixed minimum width');
        assert.equal(pillStyle.fontVariantNumeric, 'tabular-nums');
        // Calm Graphite: no pill chips and no fully-rounded 999px shapes.
        assert.equal(bar.el.querySelector('.sb-pill'), null);
        for (const el of Array.from(bar.el.querySelectorAll<HTMLElement>('*'))) {
          assert.notEqual(getComputedStyle(el).borderRadius, '999px');
        }
      } finally {
        bar.destroy();
      }
    });
  });
});
