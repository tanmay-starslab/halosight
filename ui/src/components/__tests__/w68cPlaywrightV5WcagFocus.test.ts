import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { withDom } from '../../test/domHarness';
import { mounted, type ModalLike } from '../../test/toolkitModalProUx';
import { EnzoGrackleToolkitModal } from '../EnzoGrackleToolkitModal';
import { GalfitToolkitModal } from '../GalfitToolkitModal';
import { GizmoFireToolkitModal } from '../GizmoFireToolkitModal';
import { HalotoolsToolkitModal } from '../HalotoolsToolkitModal';
import { LabsHubModal, resolveLabsHubRestoreFocusTarget, type FocusRestoreCandidate } from '../LabsHubModal';
import { PynebToolkitModal } from '../PynebToolkitModal';
import { XspecToolkitModal } from '../XspecToolkitModal';

/** Resolved colour of an element in the mounted modal, as a 6-digit hex (happy-dom reports hex or rgb()). */
function hexOf(value: string): string {
  const m = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (m) return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
  assert.match(value, /^#[0-9a-f]{6}$/i, `unparseable colour "${value}"`);
  return value.toLowerCase();
}

async function colours(
  name: string,
  create: () => ModalLike,
  selector: string,
  theme: 'dark' | 'light',
  prep?: (el: HTMLElement) => void,
): Promise<{ fg: string; bg: string }> {
  let out: { fg: string; bg: string } | undefined;
  await mounted(
    { name, create, runPath: '/api/__none__', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
    'pending',
    async (body) => {
      await new Promise((r) => setTimeout(r, 20));
      const el = body.querySelector<HTMLElement>(selector);
      assert.ok(el, `${name}: ${selector} must render in the opened modal`);
      prep?.(el);
      const cs = getComputedStyle(el);
      out = { fg: hexOf(cs.color), bg: cs.backgroundColor ? hexOf(cs.backgroundColor) : '' };
    },
    { theme },
  );
  assert.ok(out);
  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Wave 68C Playwright v5 WCAG 2.2 AA contrast fixes (resolved styles of the mounted modals)', () => {
  it('XspecToolkitModal primary CTA and active tab meet WCAG AA >= 4.5:1 in dark and light themes', async () => {
    for (const theme of ['dark', 'light'] as const) {
      for (const sel of ['.xspec-btn-primary', '.xspec-tab.active']) {
        const { fg, bg } = await colours('xspec', () => new XspecToolkitModal(), sel, theme);
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= 4.5, `Xspec ${sel} ${theme} ${fg} on ${bg} contrast ${ratio.toFixed(2)} < 4.5`);
      }
    }
  });

  it('HalotoolsToolkitModal ready badge meets WCAG AA >= 4.5:1 on the light surface #f3f3ef', async () => {
    const { fg } = await colours('halotools', () => new HalotoolsToolkitModal(), '#ht-engine-badge', 'light', (el) =>
      el.classList.add('ready'),
    );
    const ratio = contrastRatio(fg, '#f3f3ef');
    assert.ok(ratio >= 4.5, `Halotools Light .ht-badge.ready ${fg} on #f3f3ef contrast ${ratio.toFixed(2)} < 4.5`);
  });

  it('GizmoFire, PyNeb, Galfit, and EnzoGrackle primary buttons use >= 4.5:1 backgrounds (no #0284c7)', async () => {
    const cases: Array<[string, () => ModalLike, string]> = [
      ['gizmo-fire', () => new GizmoFireToolkitModal(), '.gizmo-fire-btn-primary'],
      ['pyneb', () => new PynebToolkitModal(), '.pyneb-btn-primary'],
      ['galfit', () => new GalfitToolkitModal(), '.gf-btn-primary'],
      ['enzo-grackle', () => new EnzoGrackleToolkitModal(), '.enzo-btn-primary'],
    ];
    for (const [name, create, sel] of cases) {
      // The Enzo sheet ships as a CSS file, which the test bundler stubs out: load it into the document.
      const prep = name === 'enzo-grackle'
        ? (el: HTMLElement) => {
            const style = el.ownerDocument.createElement('style');
            style.textContent = readFileSync(resolve(process.cwd(), 'src/styles/enzo-grackle-toolkit-modal.css'), 'utf8');
            el.ownerDocument.head.appendChild(style);
          }
        : undefined;
      const { fg, bg } = await colours(name, create, sel, 'dark', prep);
      assert.notEqual(bg, '#0284c7', `${name} must not use #0284c7 (4.10:1)`);
      const ratio = contrastRatio(fg, bg);
      assert.ok(ratio >= 4.5, `${name} ${fg} on ${bg} contrast ${ratio.toFixed(2)} < 4.5`);
    }
    // Hover #075985 also meets WCAG AA
    assert.ok(contrastRatio('#ffffff', '#075985') >= 4.5, '#ffffff on #075985 must be >= 4.5:1');
  });
});

describe('Wave 68C LabsHubModal Escape focus restoration', () => {
  async function hubScenario(act: (hub: LabsHubModal, doc: Document, calls: string[]) => void, expectOpener: boolean): Promise<void> {
    await withDom(async ({ document }) => {
      const calls: string[] = [];
      const actions: Record<string, unknown> = {};
      for (const e of LABS_HUB_CATALOG) actions[e.actionKey] = () => calls.push(e.actionKey);
      const opener = document.createElement('button');
      opener.textContent = 'Open Labs';
      document.body.appendChild(opener);
      opener.focus();
      const hub = new LabsHubModal({ ...(actions as object), onFloatToolkit: (id: string) => calls.push(`float:${id}`) });
      document.body.appendChild(hub.el);
      try {
        hub.open();
        await new Promise((r) => setTimeout(r, 20));
        assert.notEqual(document.activeElement, opener, 'focus moves into the hub on open');
        act(hub, document, calls);
        assert.equal(hub.isOpen(), false, 'hub closes');
        assert.equal(document.activeElement === opener, expectOpener, expectOpener ? 'normal close restores opener focus' : 'handoff must not restore opener focus');
      } finally {
        hub.destroy();
      }
    });
  }

  it('hands off without restoring opener focus: lab card, mission card, float button', async () => {
    await hubScenario((hub, _d, calls) => {
      hub.el.querySelector<HTMLElement>('[data-slot="grid"] .labs-hub-card')!.click();
      assert.equal(calls.length, 1, 'lab card runs its action');
    }, false);
    await hubScenario((hub, _d, calls) => {
      hub.el.querySelector<HTMLElement>('.labs-hub-mission-card')!.click();
      assert.ok(calls.length <= 1);
    }, false);
    await hubScenario((hub, _d, calls) => {
      hub.el.querySelector<HTMLElement>('[data-action="open-window-mode-menu"]')!.click();
      hub.el.querySelector<HTMLElement>('[data-action="float-toolkit"]')!.click();
      assert.ok(calls.some((c) => c.startsWith('float:')), 'float button hands the toolkit off');
    }, false);
  });

  it('hands off without restoring opener focus: open-toolkit button and backend settings', async () => {
    await hubScenario((hub) => {
      hub.el.querySelector<HTMLElement>('[data-action="open-toolkit"]')!.click();
    }, false);
    await hubScenario((hub) => {
      const btn = hub.el.querySelector<HTMLElement>('[data-action="open-backend-settings"]');
      assert.ok(btn, 'a backend-settings button must render');
      btn.click();
    }, false);
  });

  it('restores opener focus on a normal Escape/close dismissal', async () => {
    await hubScenario((hub) => hub.close(), true);
  });

  it('resolveLabsHubRestoreFocusTarget returns a visible non-body trigger and never falls back to <body>', () => {
    const makeEl = (overrides: Partial<FocusRestoreCandidate> = {}): FocusRestoreCandidate => ({
      isConnected: true,
      hidden: false,
      tagName: 'BUTTON',
      focus: () => {},
      ...overrides,
    });

    const openerBtn = makeEl({ tagName: 'BUTTON' });
    const allLabsBtn = makeEl({ tagName: 'BUTTON' });
    const bodyEl = makeEl({ tagName: 'BODY' });
    const hiddenCard = makeEl({ hidden: true });
    const detachedBtn = makeEl({ isConnected: false });

    // Valid opener is preferred
    assert.equal(resolveLabsHubRestoreFocusTarget(openerBtn, allLabsBtn), openerBtn);

    // Body opener falls back to visible All Labs trigger
    assert.equal(resolveLabsHubRestoreFocusTarget(bodyEl, allLabsBtn), allLabsBtn);

    // Hidden or detached opener falls back to visible All Labs trigger
    assert.equal(resolveLabsHubRestoreFocusTarget(hiddenCard, allLabsBtn), allLabsBtn);
    assert.equal(resolveLabsHubRestoreFocusTarget(detachedBtn, allLabsBtn), allLabsBtn);

    // Opener inside the closing modal falls back to external trigger
    assert.equal(
      resolveLabsHubRestoreFocusTarget(openerBtn, allLabsBtn, (el) => el === openerBtn),
      allLabsBtn,
    );

    // Invisible opener falls back to visible trigger
    assert.equal(
      resolveLabsHubRestoreFocusTarget(openerBtn, allLabsBtn, undefined, (el) => el === allLabsBtn),
      allLabsBtn,
    );

    // Never returns <body> even when fallback is missing
    assert.equal(resolveLabsHubRestoreFocusTarget(bodyEl, null), null);
  });
});
