import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GIZMO_FIRE_PRESETS,
  GizmoFireToolkitModal,
  fmtFinite,
  resolveGizmoFirePresetId,
} from '../GizmoFireToolkitModal';
import {
  generateCanonicalDeckPreview,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GizmoFireToolkitModal (GIZMO / FIRE-2 Feedback & Outflow Studio)', () => {
  it('exposes all 5 calibrated FIRE-2 halo presets with valid physical bounds', () => {
    const keys = Object.keys(GIZMO_FIRE_PRESETS);
    assert.deepEqual(keys, [
      'm12i_latte_mw',
      'm12f_bursty_z2',
      'm11q_dwarf_starburst',
      'm10q_isolated_dwarf',
      'm13a1_massive_group',
    ]);

    for (const [id, preset] of Object.entries(GIZMO_FIRE_PRESETS)) {
      assert.ok(preset.label.length > 0, `preset ${id} needs a label`);
      assert.ok(preset.log_mvir_msun >= 8.5 && preset.log_mvir_msun <= 13.5);
      assert.ok(preset.log_mstar_msun >= 5.0 && preset.log_mstar_msun <= 12.0);
      assert.ok(preset.redshift >= 0.0 && preset.redshift <= 6.0);
      assert.ok(preset.gas_fraction > 0.0 && preset.gas_fraction < 1.0);
      assert.ok(preset.burstiness_dex >= 0.05 && preset.burstiness_dex <= 1.2);
      assert.ok(preset.sigma_gas_msun_pc2 >= 1.0);
    }

    assert.equal(resolveGizmoFirePresetId('m12f'), 'm12f_bursty_z2');
    assert.equal(resolveGizmoFirePresetId('m10q_isolated_dwarf'), 'm10q_isolated_dwarf');
    assert.equal(resolveGizmoFirePresetId('unknown_preset'), null);
  });

  it('formats KPI numbers safely for finite and non-finite values', () => {
    assert.equal(fmtFinite(1.2345, 2), '1.23');
    assert.equal(fmtFinite(Number.NaN, 2), 'N/A');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), 'N/A');
    assert.equal(fmtFinite(null, 2, '--'), '--');
  });

  it('obeys WCAG 2.2 AA, AbortController, monotonic guard, and UI invariant rules', () => {
    const code = readSrc('components/GizmoFireToolkitModal.ts');
    assert.ok(!code.includes('\u00b7'), 'must not contain middle dot U+00B7');
    assert.ok(!code.includes('\u2022'), 'must not contain bullet U+2022');
    assert.ok(code.includes("setAttribute('role', 'dialog')"));
    assert.ok(code.includes("setAttribute('aria-modal', 'true')"));
    assert.ok(code.includes('role="tablist"'));
    assert.ok(code.includes('aria-live="polite"'));
    assert.ok(code.includes('new AbortController()'));
    assert.ok(code.includes('signal: controller.signal'));
    assert.ok(code.includes('runRequestGen'));
    assert.ok(code.includes('this.runAbortController?.abort()'));
    assert.ok(code.includes('/api/toolkits/gizmo-fire/run'));
    assert.ok(code.includes('/api/toolkits/gizmo-fire/status'));
    assert.ok(code.includes('createRealDataBridgeBar'));
    assert.ok(code.includes('resolveHonestEngineProvenance'));
    assert.ok(code.includes('augmentScriptWithUpload'));
    assert.ok(code.includes('Analytical Preview'));

    const fillTextMatches = code.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextMatches.length > 0);
    for (const call of fillTextMatches) {
      assert.ok(!/\$[^$]+\$/.test(call), `raw LaTeX found in canvas fillText: ${call}`);
    }
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts without duplicate ?toolkit= handler', () => {
    assert.equal(normalizeToolkitId('gizmo-fire'), 'gizmo-fire');
    assert.equal(normalizeToolkitId('fire2'), 'gizmo-fire');
    const spec = getToolkitById('gizmo-fire');
    assert.ok(spec);
    assert.equal(spec.deepLinkLabId, 'gizmo-fire');
    const preview = generateCanonicalDeckPreview(spec, { objectName: 'm12i', redshift: 0.0 });
    assert.ok(preview.includes('gizmo_analysis'));

    const hub = readSrc('data/labsHubCatalog.ts');
    const main = readSrc('main.ts');
    assert.ok(hub.includes("'onOpenGizmoFireToolkit'"));
    assert.ok(hub.includes("id: 'gizmo-fire-toolkit'"));
    assert.ok(main.includes("'gizmoFireToolkit'"));
    assert.ok(main.includes("case 'gizmo-fire':"));
    assert.ok(!main.includes('const dlToolkit ='), 'must not duplicate ?toolkit= handling in main.ts');
  });

  it('implements WCAG 2.2 AA dialog focus management: initial focus, Tab trap, and focus restore', () => {
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevFetch = (globalThis as Record<string, unknown>).fetch;

    const keydownListeners: Array<(e: KeyboardEvent) => void> = [];
    let activeEl: unknown = null;

    const makeMockControl = (id: string, opts?: { hidden?: boolean; display?: string }) => {
      const ctrl = {
        id,
        hidden: opts?.hidden ?? false,
        isConnected: true,
        parentElement: null as unknown,
        style: { display: opts?.display ?? '', visibility: '' },
        attrs: new Map<string, string>(),
        focusCalls: 0,
        getAttribute(name: string) {
          return this.attrs.get(name) ?? null;
        },
        setAttribute(name: string, val: string) {
          this.attrs.set(name, val);
        },
        addEventListener() {},
        focus() {
          this.focusCalls += 1;
          activeEl = ctrl;
        },
      };
      return ctrl;
    };

    const triggerBtn = makeMockControl('trigger-btn');
    const firstControl = makeMockControl('first-control');
    const hiddenControl = makeMockControl('hidden-control', { display: 'none' });
    const lastControl = makeMockControl('last-control');
    const dialogEl = makeMockControl('gf-dialog');
    const overlayControls = [firstControl, hiddenControl, lastControl];

    const overlayEl = {
      id: '',
      className: '',
      innerHTML: '',
      style: { display: '' },
      attrs: new Map<string, string>(),
      classList: { toggle() {} },
      setAttribute(name: string, val: string) {
        this.attrs.set(name, val);
      },
      getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
      },
      addEventListener() {},
      remove() {},
      contains(target: unknown) {
        return target === overlayEl || target === dialogEl || overlayControls.includes(target as typeof firstControl);
      },
      querySelector(sel: string) {
        if (sel === '.gizmo-fire-dialog') return dialogEl;
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel.includes('button:not([disabled])')) return overlayControls;
        return [];
      },
    };

    const fakeDoc = {
      get activeElement() {
        return activeEl;
      },
      head: { appendChild() {} },
      body: { appendChild() {} },
      getElementById() {
        return {};
      },
      createElement() {
        return overlayEl;
      },
    };

    const fakeWin = {
      addEventListener(type: string, fn: (e: KeyboardEvent) => void) {
        if (type === 'keydown') keydownListeners.push(fn);
      },
      removeEventListener(type: string, fn: (e: KeyboardEvent) => void) {
        if (type === 'keydown') {
          const idx = keydownListeners.indexOf(fn);
          if (idx >= 0) keydownListeners.splice(idx, 1);
        }
      },
      setTimeout,
      clearTimeout,
    };

    (globalThis as Record<string, unknown>).document = fakeDoc;
    (globalThis as Record<string, unknown>).window = fakeWin;
    (globalThis as Record<string, unknown>).fetch = () => new Promise(() => {});

    try {
      activeEl = triggerBtn;
      const modal = new GizmoFireToolkitModal();

      // 1. Opening moves focus from invoking trigger into the first visible focusable control
      modal.open();
      assert.equal(modal.isOpen(), true);
      assert.equal(activeEl, firstControl);
      assert.equal(firstControl.focusCalls, 1);
      assert.equal(hiddenControl.focusCalls, 0);

      // 2. Shift+Tab on first focusable control wraps to last visible focusable control
      let prevented = 0;
      const dispatchKey = (key: string, shiftKey = false) => {
        const ev = {
          key,
          shiftKey,
          preventDefault() {
            prevented += 1;
          },
        } as unknown as KeyboardEvent;
        for (const fn of [...keydownListeners]) fn(ev);
      };

      dispatchKey('Tab', true);
      assert.equal(prevented, 1);
      assert.equal(activeEl, lastControl);

      // 3. Tab on last focusable control wraps back to first visible focusable control
      dispatchKey('Tab', false);
      assert.equal(prevented, 2);
      assert.equal(activeEl, firstControl);

      // 4. Non-silent close restores focus to the invoking trigger
      modal.close();
      assert.equal(modal.isOpen(), false);
      assert.equal(activeEl, triggerBtn);
      assert.equal(triggerBtn.focusCalls, 1);

      // 5. Silent close (e.g. ModalManager switching modals) does NOT steal focus back
      modal.open();
      assert.equal(activeEl, firstControl);
      modal.close({ silent: true });
      assert.equal(modal.isOpen(), false);
      assert.equal(activeEl, firstControl);
      assert.equal(triggerBtn.focusCalls, 1);

      modal.destroy();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).fetch = prevFetch;
    }
  });

  it('namespaces CSS classes to .gizmo-fire-* (zero .gf-* collision with GALFIT) and supports Light theme', () => {
    const code = readSrc('components/GizmoFireToolkitModal.ts');
    assert.ok(!/\.gf-[a-z0-9-]+/i.test(code), 'must not define or query colliding .gf-* CSS classes');
    assert.ok(!/class="[^"]*\bgf-/.test(code), 'must not emit colliding gf-* class attributes');
    assert.ok(code.includes('.gizmo-fire-backdrop'));
    assert.ok(code.includes('.gizmo-fire-dialog'));
    assert.ok(code.includes('.gizmo-fire-header'));
    assert.ok(code.includes('.gizmo-fire-btn'));
    assert.ok(code.includes("[data-theme='light'] .gizmo-fire-dialog"));
    assert.ok(code.includes('var(--bg-surface-solid'));
    assert.ok(code.includes('var(--text-primary'));
  });
});
