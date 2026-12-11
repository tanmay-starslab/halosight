import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { Hdf5Modal } from '../Hdf5Modal';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

/** Mount a real Hdf5Modal plus a stand-in generic lab modal, with the global scrollability sheet applied. */
async function withModals<T>(fn: (sim: HTMLElement, generic: HTMLElement, plain: HTMLElement) => T): Promise<T> {
  const prev = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
  try {
    return await withDom(async () => {
      const style = document.createElement('style');
      style.textContent = uiSrc('styles/lab-modal-scrollability.css');
      document.head.appendChild(style);
      const modal = new Hdf5Modal();
      document.body.appendChild(modal.el);
      modal.open();
      await new Promise((r) => setTimeout(r, 20));
      const sim = modal.el.querySelector<HTMLElement>('.sim-modal-card')!;
      const mk = (html: string) => {
        const bd = document.createElement('div');
        bd.className = 'modal-backdrop';
        bd.innerHTML = html;
        document.body.appendChild(bd);
        return bd.firstElementChild as HTMLElement;
      };
      const generic = mk('<div role="dialog" class="x-modal"></div>');
      const plain = mk('<div class="demo-card"></div>');
      try {
        return fn(sim, generic, plain);
      } finally {
        modal.close({ silent: true });
      }
    });
  } finally {
    globalThis.fetch = prev;
  }
}

describe('Global modal scrollability rules (mounted Hdf5Modal)', () => {
  it('Hdf5Modal renders .sim-modal-card as the dialog and the global overflow: hidden rule leaves it alone', async () => {
    await withModals((sim, generic, plain) => {
      assert.equal(sim.getAttribute('role'), 'dialog', 'Hdf5Modal renders .sim-modal-card with role="dialog"');
      assert.ok(sim.parentElement?.classList.contains('modal-backdrop'), '.sim-modal-card sits directly in .modal-backdrop');
      assert.notEqual(getComputedStyle(sim).overflow, 'hidden', '.sim-modal-card must be excluded from global overflow: hidden');
      // The exclusion is narrow: other dialogs and -card surfaces keep the clipped shell.
      assert.equal(getComputedStyle(generic).overflow, 'hidden', '[role="dialog"] still clipped');
      assert.equal(getComputedStyle(plain).overflow, 'hidden', '[class$="-card"] still clipped');
    });
  });

  it('preserves vertical scrolling and viewport max-height on .sim-modal-card', async () => {
    await withModals((sim) => {
      const cs = getComputedStyle(sim);
      assert.match(cs.maxHeight, /^calc\(.+ - 32px\)$/, 'viewport max-height minus 32px');
      assert.equal(cs.overflowY, 'auto');
      assert.notEqual(cs.overflow, 'hidden');
      // !important is not observable through computed style.
      assert.match(uiSrc('styles/lab-modal-scrollability.css'), /\.sim-modal-card\s*\{\s*max-height:[^;]*!important;/);
    });
  });
});
