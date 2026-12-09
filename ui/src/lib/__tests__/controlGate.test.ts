import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { gateControl } from '../controlGate';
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
