import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyRuleTargets,
  gateControl,
  latestView3dRules,
  publishView3dRules,
  starLayerBackSync,
  starToggleReasons,
  type View3dRules,
  type View3dView,
} from '../controlGate';
import { parseTooltipPayload, tooltipSlots } from '../unifiedTooltip';

/** Minimal element: attributes, dataset (data-* mirror) and disabled. */
function fakeEl(attrs: Record<string, string>): HTMLElement {
  const a = new Map(Object.entries(attrs));
  const dataset = new Proxy({} as Record<string, string>, {
    get: (_t, k: string) => a.get(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
    set: (_t, k: string, v: string) => (a.set(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(v)), true),
    deleteProperty: (_t, k: string) => a.delete(`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
  });
  return {
    tagName: 'BUTTON',
    disabled: false,
    dataset,
    hasAttribute: (n: string) => a.has(n),
    getAttribute: (n: string) => a.get(n) ?? null,
    setAttribute: (n: string, v: string) => void a.set(n, v),
    removeAttribute: (n: string) => void a.delete(n),
  } as unknown as HTMLElement;
}

/** What a default-settings user sees (tooltip bodies are opt-in). */
function shown(el: HTMLElement): string {
  const p = parseTooltipPayload(el)!;
  const s = tooltipSlots(p, { tooltipShowDetails: false, tooltipShowPhysics: false, tooltipShowShortcuts: false });
  return [s.showTitle ? p.title : '', s.showBody ? p.body : ''].filter(Boolean).join(' | ');
}

describe('gateControl shows the reason with default tooltip settings', () => {
  const reason = 'No simulation map loaded';
  for (const [name, attrs] of [
    ['data-tooltip only', { 'data-tooltip': 'Toggle blink' }],
    ['title and body', { 'data-tip-title': 'Iso-Contours', 'data-tip': 'Toggle the contour overlay.' }],
    ['title only', { 'data-tip-title': 'Export FITS' }],
    ['data-tooltip and title', { 'data-tooltip': 'Old', 'data-tip-title': 'Export PNG' }],
    ['no tooltip', {}],
  ] as const) {
    it(`${name}: reason visible while gated, own state restored after`, () => {
      const el = fakeEl({ ...attrs });
      gateControl(el, reason);
      assert.equal((el as HTMLButtonElement).disabled, true);
      assert.ok(shown(el).includes(reason), shown(el));
      gateControl(el, null);
      assert.equal((el as HTMLButtonElement).disabled, false);
      for (const [k, v] of Object.entries(attrs)) assert.equal(el.getAttribute(k), v);
      assert.equal(el.hasAttribute('data-rule-off'), false);
    });
  }
});

describe('controlGate hardening: corrupt inputs and prototype safety', () => {
  it('gateControl ignores missing elements/dataset and non-string or blank reasons, resetting stale state', () => {
    gateControl(null, 'Reason');
    gateControl({} as HTMLElement, 'Reason');

    const el = fakeEl({ 'data-tooltip': 'Original' });
    gateControl(el, 'Blocked');
    assert.equal((el as HTMLButtonElement).disabled, true);
    assert.equal(el.getAttribute('data-tooltip'), 'Blocked');

    // Non-string and whitespace-only reasons ungate cleanly instead of displaying "[object Object]" or blank tooltips.
    gateControl(el, { bad: true } as unknown as string);
    assert.equal((el as HTMLButtonElement).disabled, false);
    assert.equal(el.getAttribute('data-tooltip'), 'Original');
    assert.equal(el.hasAttribute('data-rule-off'), false);
    assert.equal(el.hasAttribute('data-rule-tip-attr'), false);

    gateControl(el, 'Blocked again');
    gateControl(el, '   ');
    assert.equal((el as HTMLButtonElement).disabled, false);
    assert.equal(el.getAttribute('data-tooltip'), 'Original');
  });

  it('gateControl restores the exact tooltip attribute even if data-tip changes while gated', () => {
    const el = fakeEl({ 'data-tip-title': 'Contours', 'data-tip': 'Overlay details' });
    gateControl(el, 'No data');
    assert.equal(el.getAttribute('data-tip-title'), 'No data');
    el.removeAttribute('data-tip');
    el.removeAttribute('data-tip-title');

    gateControl(el, null);
    assert.equal(el.getAttribute('data-tip-title'), 'Contours');
    assert.equal(el.getAttribute('data-tooltip'), null);
    assert.equal(el.hasAttribute('data-rule-tip-attr'), false);
  });

  it('starToggleReasons rejects inherited prototype keys, corrupt containers, and non-string/blank reasons', () => {
    const inherited = Object.create({ starsToggle: 'proto-stars', starDependents: 'proto-dust' }) as View3dRules;
    assert.deepEqual(starToggleReasons(inherited), { stars: null, dust: null });
    assert.deepEqual(starToggleReasons([] as unknown as View3dRules), { stars: null, dust: null });
    assert.deepEqual(starToggleReasons('bad' as unknown as View3dRules), { stars: null, dust: null });

    // Empty/whitespace starsToggle must not mask a valid own starDependents reason.
    assert.deepEqual(starToggleReasons({ starsToggle: '  ', starDependents: 'Turn on stars first' }), {
      stars: null,
      dust: 'Turn on stars first',
    });
    assert.deepEqual(starToggleReasons({ starsToggle: 42 as unknown as string, starDependents: null }), {
      stars: null,
      dust: null,
    });

    // Null-prototype dictionaries still work via Object.hasOwn.
    const nullProto = Object.create(null) as View3dRules;
    nullProto.starsToggle = 'No stars';
    assert.deepEqual(starToggleReasons(nullProto), { stars: 'No stars', dust: 'No stars' });
  });

  it('starLayerBackSync rejects null/corrupt payloads, unknown uiMode, and inherited view properties', () => {
    const layers = { stars: true, dust: true, dustLaw: 'skirt' as const };
    const inheritedView = Object.create({
      starsAvailable: true,
      starsOn: false,
      dustOn: false,
      dustLaw: 'calzetti',
    }) as View3dView;

    assert.equal(starLayerBackSync(inheritedView, layers, 'research'), null);
    assert.equal(starLayerBackSync(null as unknown as View3dView, layers, 'research'), null);
    assert.equal(starLayerBackSync({ starsAvailable: true, starsOn: false }, null as never, 'research'), null);
    assert.equal(starLayerBackSync({ starsAvailable: true, starsOn: false }, layers, 'unknown' as never), null);
    assert.equal(starLayerBackSync({ starsAvailable: true, starsOn: false }, layers, null as never), null);
  });

  it('publishView3dRules ignores non-object messages and normalizes corrupt rules/view fields', () => {
    try {
      const sentinel = { rules: { halo: 'Unavailable' }, view: { starsAvailable: false } };
      publishView3dRules(sentinel);
      assert.equal(latestView3dRules(), sentinel);

      publishView3dRules(null as never);
      publishView3dRules([] as never);
      publishView3dRules('corrupt' as never);
      assert.equal(latestView3dRules(), sentinel);

      publishView3dRules({ rules: 'bad' as never, view: null as never });
      assert.deepEqual(latestView3dRules(), { rules: {}, view: {} });
    } finally {
      publishView3dRules({ rules: {}, view: {} });
    }
  });

  it('applyRuleTargets ignores corrupt roots/targets/selectors and prototype rule keys', () => {
    applyRuleTargets(null as never, { halo: ['button'] }, {});
    const btn = fakeEl({ 'data-tooltip': 'Face-on' });
    const protoBtn = fakeEl({ 'data-tooltip': 'Own tip' });
    const map = new Map<string, HTMLElement[]>([
      ['[data-role="halo"]', [btn]],
      ['[data-role="proto"]', [protoBtn]],
    ]);
    const root = {
      querySelectorAll(sel: string) {
        if (sel === '[invalid') throw new SyntaxError('invalid selector');
        return map.get(sel) ?? [];
      },
    } as unknown as ParentNode;

    applyRuleTargets(root, null as never, { halo: 'No halo' });
    const rules = Object.create({ toString: 'inherited-bad', halo: 'inherited-halo' }) as View3dRules;
    rules.halo = 'No halo';

    applyRuleTargets(
      root,
      {
        halo: ['[invalid', '', 123 as unknown as string, '[data-role="halo"]'],
        toString: ['[data-role="proto"]'],
        nonArray: '[data-role="proto"]' as unknown as readonly string[],
      },
      rules,
    );

    assert.equal((btn as HTMLButtonElement).disabled, true);
    assert.equal(btn.getAttribute('data-tooltip'), 'No halo');
    assert.equal((protoBtn as HTMLButtonElement).disabled, false);
    assert.equal(protoBtn.getAttribute('data-tooltip'), 'Own tip');
  });
});
