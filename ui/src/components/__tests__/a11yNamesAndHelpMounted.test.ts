/**
 * Mounted replacements for source greps in wave72bA11yKeyboardLayout and shortcutKeys:
 * accessible names of form controls in three modals and the Help rail-toggle documentation.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { BayesianAbsorberModal } from '../BayesianAbsorberModal';
import { HelpModal } from '../HelpModal';
import { PyigmToolkitModal } from '../PyigmToolkitModal';
import { RemoteComputeModal } from '../RemoteComputeModal';

interface Mountable {
  el?: HTMLElement;
  open?: () => void;
  close?: (o?: { silent?: boolean }) => void;
  destroy?: () => void;
}

function accessibleName(root: HTMLElement, id: string): string {
  const input = root.querySelector<HTMLElement>(`#${id}`);
  assert.ok(input, `#${id} must render`);
  const aria = input.getAttribute('aria-label')?.trim();
  if (aria) return aria;
  const label = root.querySelector(`label[for="${id}"]`);
  return label?.textContent?.trim() ?? '';
}

async function mount(create: () => Mountable, fn: (root: HTMLElement) => void, open = false): Promise<void> {
  await withDom(async ({ document }) => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
    const m = create();
    try {
      if (m.el && !m.el.isConnected) document.body.appendChild(m.el);
      if (open) m.open?.();
      fn(document.body);
    } finally {
      m.close?.({ silent: true });
      m.destroy?.();
      globalThis.fetch = origFetch;
    }
  });
}

describe('accessible names of form controls (mounted)', () => {
  const cases: ReadonlyArray<[string, () => Mountable, readonly string[]]> = [
    ['BayesianAbsorberModal', () => new BayesianAbsorberModal() as unknown as Mountable, ['ba-cloudy-model', 'ba-prior-nh-lo']],
    ['PyigmToolkitModal', () => new PyigmToolkitModal() as unknown as Mountable, ['pyigm-redshift', 'pyigm-dpl-beta2']],
    ['RemoteComputeModal', () => new RemoteComputeModal() as unknown as Mountable, ['rcm-cpus-num', 'rcm-ram-num', 'rcm-gpus-num']],
  ];
  for (const [name, create, ids] of cases) {
    it(`${name} gives ${ids.join(', ')} a non-empty accessible name`, async () => {
      await mount(create, (root) => {
        for (const id of ids) {
          assert.ok(accessibleName(root, id).length > 0, `#${id} needs an accessible name`);
          if (id !== 'ba-cloudy-model') assert.ok(root.querySelector(`#${id}`)?.getAttribute('aria-label'), `#${id} needs its own aria-label`);
        }
      });
    });
  }

  it('BayesianAbsorberModal label for the CLOUDY grid points at its select', async () => {
    await mount(() => new BayesianAbsorberModal() as unknown as Mountable, (root) => {
      assert.equal(root.querySelector('label[for="ba-cloudy-model"]')?.getAttribute('for'), root.querySelector('select#ba-cloudy-model')?.id);
    });
  });
});

describe('HelpModal rail toggle documentation (mounted)', () => {
  it('documents backslash, not the bracket, as the rail toggle and renders a visible backslash', async () => {
    await mount(() => new HelpModal() as unknown as Mountable, (root) => {
      const kbds = Array.from(root.querySelectorAll('kbd')).map((k) => k.textContent);
      const text = root.textContent ?? '';
      const idx = text.indexOf('Object Rail (toggleable with');
      assert.ok(idx >= 0, 'Help must document the Object Rail toggle');
      assert.match(text.slice(idx, idx + 60), /toggleable with \\\)/, 'toggle key must render a visible backslash');
      assert.equal(text.includes('toggleable with ['), false);
      assert.ok(kbds.includes('\\'), 'a kbd must show the backslash');
    }, true);
  });
});
