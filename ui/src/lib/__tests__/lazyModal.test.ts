import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ModalManager } from '../../state/modalManager';
import { createLazyModal, type ModalHandle } from '../lazyModal';

interface FakeElement {
  isConnected: boolean;
  classList: { contains: (cls: string) => boolean };
  children: FakeElement[];
  appendChild: (child: FakeElement) => FakeElement;
}

function makeFakeElement(): FakeElement {
  const el: FakeElement = {
    isConnected: false,
    children: [],
    classList: { contains: () => false },
    appendChild(child: FakeElement) {
      child.isConnected = true;
      this.children.push(child);
      return child;
    },
  };
  return el;
}

class StubModal implements ModalHandle {
  readonly el: HTMLElement;
  private openFlag = false;
  readonly openCalls: Array<unknown[]> = [];
  readonly closeCalls: Array<{ silent?: boolean } | undefined> = [];

  constructor() {
    this.el = makeFakeElement() as unknown as HTMLElement;
  }

  open(...args: unknown[]): void {
    this.openFlag = true;
    this.openCalls.push(args);
  }

  openWithCustom(tag: string, value: number): string {
    this.openFlag = true;
    this.openCalls.push(['custom', tag, value]);
    return `${tag}:${value}`;
  }

  close(opts?: { silent?: boolean }): void {
    this.openFlag = false;
    this.closeCalls.push(opts);
  }

  isOpen(): boolean {
    return this.openFlag;
  }
}

describe('createLazyModal + ModalManager', () => {
  it('registers synchronously with ModalManager before chunk loading', () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;
    let loadCount = 0;

    const modal = createLazyModal(
      'neutronStar',
      async () => {
        loadCount += 1;
        return { StubModal };
      },
      (mod) => new mod.StubModal(),
      { modalManager: manager, mountRoot },
    );

    assert.ok(manager.getRegisteredIds().includes('neutronStar'));
    assert.equal(loadCount, 0);
    assert.equal(modal.isLoaded(), false);
    assert.equal(modal.isOpen(), false);
    assert.equal(modal.getInstance(), null);

    modal.dispose();
    assert.equal(manager.getRegisteredIds().includes('neutronStar'), false);
  });

  it('caches dynamic loader across repeated and concurrent open() calls and forwards arguments', async () => {
    const manager = new ModalManager();
    const rootFake = makeFakeElement();
    const mountRoot = rootFake as unknown as HTMLElement;
    let loadCount = 0;
    let resolveChunk!: () => void;

    const modal = createLazyModal(
      'bayesianLab',
      async () => {
        loadCount += 1;
        await new Promise<void>((r) => {
          resolveChunk = r;
        });
        return { StubModal };
      },
      (mod) => new mod.StubModal(),
      { modalManager: manager, mountRoot },
    );

    // Fire two concurrent opens while chunk is still loading
    const p1 = modal.open('preset-alpha', 42);
    const p2 = modal.open('preset-beta', 99);
    assert.equal(modal.isOpen(), true);
    assert.equal(modal.isLoaded(), false);
    assert.equal(loadCount, 1);

    resolveChunk();
    const [inst1, inst2] = await Promise.all([p1, p2]);
    assert.ok(inst1 !== null);
    assert.equal(inst1, inst2);
    assert.equal(loadCount, 1);
    assert.equal(modal.isLoaded(), true);
    assert.equal(rootFake.children.length, 1);
    // First open was superseded by the second open token before resolution
    assert.deepEqual(inst1.openCalls, [['preset-beta', 99]]);

    // Subsequent open and openWith reuse the same cached instance without reloading
    await modal.open('preset-gamma', 7);
    await modal.openWith((inst) => inst.openWithCustom('ion', 1032));
    assert.equal(loadCount, 1);
    assert.equal(rootFake.children.length, 1);
    assert.deepEqual(inst1.openCalls, [
      ['preset-beta', 99],
      ['preset-gamma', 7],
      ['custom', 'ion', 1032],
    ]);
  });

  it('maintains close() / isOpen() parity and cancels pending first-load opens', async () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;
    let resolveChunk!: () => void;

    const modal = createLazyModal(
      'stellarEvo',
      async () => {
        await new Promise<void>((r) => {
          resolveChunk = r;
        });
        return { StubModal };
      },
      (mod) => new mod.StubModal(),
      { modalManager: manager, mountRoot },
    );

    const pending = modal.open('m67');
    assert.equal(modal.isOpen(), true);
    // Close before chunk finishes loading -> must suppress invocation once loaded
    modal.close({ silent: true });
    assert.equal(modal.isOpen(), false);

    resolveChunk();
    const inst = await pending;
    assert.ok(inst !== null);
    assert.equal(inst.openCalls.length, 0);
    assert.equal(modal.isOpen(), false);

    // Now open synchronously (already loaded) and close cleanly
    await modal.open('pleiades');
    assert.equal(modal.isOpen(), true);
    modal.close();
    assert.equal(modal.isOpen(), false);
    assert.equal(inst.closeCalls.length, 1);
  });

  it('enforces ModalManager mutual exclusion and preserves non-exclusive panels', async () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;

    const labA = createLazyModal(
      'labA',
      async () => ({ StubModal }),
      (m) => new m.StubModal(),
      { modalManager: manager, mountRoot },
    );
    const labB = createLazyModal(
      'labB',
      async () => ({ StubModal }),
      (m) => new m.StubModal(),
      { modalManager: manager, mountRoot },
    );
    const nonExcl = createLazyModal(
      'helperDrawer',
      async () => ({ StubModal }),
      (m) => new m.StubModal(),
      { modalManager: manager, mountRoot, nonExclusive: true },
    );

    await nonExcl.open();
    await labA.open('a');
    assert.equal(nonExcl.isOpen(), true);
    assert.equal(labA.isOpen(), true);

    // Opening exclusive labB must silently close labA while keeping helperDrawer open
    await labB.open('b');
    assert.equal(labA.isOpen(), false);
    assert.equal(labB.isOpen(), true);
    assert.equal(nonExcl.isOpen(), true);
    assert.deepEqual(labA.getInstance()?.closeCalls, [{ silent: true }]);
  });

  it('supports LIFO Escape dismissal and shortcut suppression through ModalManager', async () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;

    const first = createLazyModal(
      'firstModal',
      async () => ({ StubModal }),
      (m) => new m.StubModal(),
      { modalManager: manager, mountRoot, nonExclusive: true },
    );
    const second = createLazyModal(
      'secondModal',
      async () => ({ StubModal }),
      (m) => new m.StubModal(),
      { modalManager: manager, mountRoot, nonExclusive: true },
    );
    const pinned = createLazyModal(
      'pinnedHud',
      async () => ({ StubModal }),
      (m) => new m.StubModal(),
      {
        modalManager: manager,
        mountRoot,
        nonExclusive: true,
        dismissOnEscape: false,
        suppressShortcuts: false,
      },
    );

    await pinned.open();
    assert.equal(manager.shouldSuppressGlobalShortcuts(), false);

    await first.open();
    await second.open();
    assert.equal(manager.shouldSuppressGlobalShortcuts(), true);
    assert.deepEqual(manager.getOpenIds(), ['pinnedHud', 'firstModal', 'secondModal']);

    // First Escape closes topmost (secondModal)
    assert.equal(manager.dismissTopOnEscape(), true);
    assert.equal(second.isOpen(), false);
    assert.equal(first.isOpen(), true);

    // Second Escape closes firstModal
    assert.equal(manager.dismissTopOnEscape(), true);
    assert.equal(first.isOpen(), false);
    assert.equal(manager.shouldSuppressGlobalShortcuts(), false);

    // Third Escape does NOT close pinnedHud (dismissOnEscape: false)
    assert.equal(manager.dismissTopOnEscape(), false);
    assert.equal(pinned.isOpen(), true);
  });

  it('reports chunk load errors via onError and recovers on subsequent retry', async () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;
    const errors: Array<{ err: unknown; id: string }> = [];
    let attempt = 0;

    const flaky = createLazyModal(
      'flakyLab',
      async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new Error('simulated chunk network failure');
        }
        return { StubModal };
      },
      (m) => new m.StubModal(),
      {
        modalManager: manager,
        mountRoot,
        onError: (err, id) => errors.push({ err, id }),
      },
    );

    const firstTry = await flaky.open('retry-test');
    assert.equal(firstTry, null);
    assert.equal(flaky.isOpen(), false);
    assert.equal(flaky.isLoaded(), false);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].id, 'flakyLab');

    const secondTry = await flaky.open('retry-test');
    assert.ok(secondTry !== null);
    assert.equal(flaky.isLoaded(), true);
    assert.equal(flaky.isOpen(), true);
  });

  it('catches async open() rejections in both lazy-loaded and cached branches and forwards to onError', async () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;
    const errors: Array<{ err: unknown; id: string }> = [];
    let shouldReject = true;

    class AsyncRejectingModal extends StubModal {
      async open(...args: unknown[]): Promise<void> {
        super.open(...args);
        if (shouldReject) {
          throw new Error(`async open boom: ${String(args[0] ?? '')}`);
        }
      }
    }

    const modal = createLazyModal(
      'asyncFailLab',
      async () => ({ AsyncRejectingModal }),
      (m) => new m.AsyncRejectingModal(),
      {
        modalManager: manager,
        mountRoot,
        onError: (err, id) => errors.push({ err, id }),
      },
    );

    // First call: lazy-loaded branch rejects asynchronously
    const lazyResult = await modal.open('first-load');
    assert.equal(lazyResult, null);
    assert.equal(modal.isLoaded(), true);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].id, 'asyncFailLab');
    assert.match(String(errors[0].err), /async open boom: first-load/);

    // Second call: cached instance branch rejects asynchronously
    const cachedResult = await modal.open('cached-call');
    assert.equal(cachedResult, null);
    assert.equal(errors.length, 2);
    assert.equal(errors[1].id, 'asyncFailLab');
    assert.match(String(errors[1].err), /async open boom: cached-call/);

    // Third call: succeeds once open() resolves and marks cached modal open synchronously
    shouldReject = false;
    const okPromise = modal.open('recovered');
    assert.equal(modal.isOpen(), true);
    const okResult = await okPromise;
    assert.ok(okResult !== null);
    assert.equal(errors.length, 2);
  });
});
