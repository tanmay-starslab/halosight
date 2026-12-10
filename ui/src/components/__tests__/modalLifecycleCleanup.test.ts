/**
 * Behavioural replacement for the timer/listener source greps in memoryListenerTimerCleanup:
 * mount each science modal in happy-dom, start its debounced work with real input events,
 * then close() and destroy() and assert no timer is left pending and no window/document
 * listener leaks.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { DustPolarizationModal } from '../DustPolarizationModal';
import { FrbTomographyModal } from '../FrbTomographyModal';
import { GalacticDynamicsModal } from '../GalacticDynamicsModal';
import { IgmEorModal } from '../IgmEorModal';
import { LyaMcrtModal } from '../LyaMcrtModal';
import { MockSpsModal } from '../MockSpsModal';
import { DmHaloLabModal } from '../DmHaloLabModal';
import { JwstAlmaModal } from '../JwstAlmaModal';
import { LensingPhaseSpaceModal } from '../LensingPhaseSpaceModal';
import { ShocksCavitiesModal } from '../ShocksCavitiesModal';

interface Lifecycle {
  el: HTMLElement;
  open(): void;
  close(opts?: { silent?: boolean }): void;
  destroy(): void;
}

const MODALS: ReadonlyArray<[string, () => Lifecycle]> = [
  ['DustPolarizationModal', () => new DustPolarizationModal() as unknown as Lifecycle],
  ['FrbTomographyModal', () => new FrbTomographyModal() as unknown as Lifecycle],
  ['GalacticDynamicsModal', () => new GalacticDynamicsModal() as unknown as Lifecycle],
  ['IgmEorModal', () => new IgmEorModal() as unknown as Lifecycle],
  ['LyaMcrtModal', () => new LyaMcrtModal() as unknown as Lifecycle],
  ['MockSpsModal', () => new MockSpsModal() as unknown as Lifecycle],
  ['DmHaloLabModal', () => new DmHaloLabModal() as unknown as Lifecycle],
  ['JwstAlmaModal', () => new JwstAlmaModal() as unknown as Lifecycle],
  ['LensingPhaseSpaceModal', () => new LensingPhaseSpaceModal() as unknown as Lifecycle],
  ['ShocksCavitiesModal', () => new ShocksCavitiesModal() as unknown as Lifecycle],
];

/** Track timers and window/document listeners created through the happy-dom window. */
function instrument(win: Window & typeof globalThis) {
  const timers = new Set<number>();
  const listeners = new Map<string, number>();
  const w = win as unknown as Record<string, (...a: unknown[]) => unknown>;
  const origSet = w.setTimeout.bind(win);
  const origClear = w.clearTimeout.bind(win);
  w.setTimeout = (fn: unknown, ms?: unknown, ...rest: unknown[]) => {
    const id = origSet(
      () => {
        timers.delete(id as number);
        (fn as () => void)();
      },
      ms,
      ...rest,
    ) as number;
    if (typeof ms === 'number' && ms >= 100) timers.add(id);
    return id;
  };
  w.clearTimeout = (id: unknown) => {
    timers.delete(id as number);
    return origClear(id);
  };
  for (const target of [win, win.document] as unknown as EventTarget[]) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    const tag = target === (win as unknown as EventTarget) ? 'window' : 'document';
    target.addEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      const key = `${tag}:${type}:${(fn as { name?: string }).name ?? ''}`;
      listeners.set(key, (listeners.get(key) ?? 0) + 1);
      return add(type, fn, opt as boolean);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      const key = `${tag}:${type}:${(fn as { name?: string }).name ?? ''}`;
      listeners.set(key, (listeners.get(key) ?? 0) - 1);
      return remove(type, fn, opt as boolean);
    }) as typeof target.removeEventListener;
  }
  return { timers, listeners };
}

describe('Science modal lifecycle: debounce timers and global listeners are released', () => {
  for (const [name, create] of MODALS) {
    it(`${name} leaves no pending debounce timer after close() and no leaked listener after destroy()`, async () => {
      await withDom(async ({ window, document }) => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
        try {
          const probe = instrument(window as unknown as Window & typeof globalThis);
          const baseline = new Map(probe.listeners);
          const modal = create();
          document.body.appendChild(modal.el);
          modal.open();
          for (const inp of modal.el.querySelectorAll<HTMLInputElement>('input[type="range"], input[type="number"], select')) {
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            inp.dispatchEvent(new Event('change', { bubbles: true }));
          }
          modal.close({ silent: true });
          assert.equal(probe.timers.size, 0, `${name}: debounce timers still pending after close()`);
          modal.destroy();
          assert.equal(probe.timers.size, 0, `${name}: timers pending after destroy()`);
          for (const [key, n] of probe.listeners) {
            assert.ok(n <= (baseline.get(key) ?? 0), `${name}: listener ${key} leaked (net ${n})`);
          }
        } finally {
          globalThis.fetch = realFetch;
        }
      });
    });
  }
});
