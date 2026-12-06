import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ModalManager } from '../../state/modalManager';
import { withDom } from '../../test/domHarness';
import { createLazyModal, type ModalHandle } from '../lazyModal';

interface FakeElement {
  isConnected: boolean;
  classList: { contains: (cls: string) => boolean };
  children: FakeElement[];
  contains: (other: unknown) => boolean;
  appendChild: (child: FakeElement) => FakeElement;
}

function makeFakeElement(): FakeElement {
  const el: FakeElement = {
    isConnected: false,
    children: [],
    classList: { contains: () => false },
    contains: () => false,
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

  it('cleans ModalManager openStack and restores trigger focus on chunk-404 failure', async () => {
    await withDom(async ({ document }) => {
      const trigger = document.createElement('button');
      trigger.textContent = 'Launch Lab';
      document.body.appendChild(trigger);
      trigger.focus();
      assert.equal(document.activeElement, trigger);

      const otherFocusTarget = document.createElement('button');
      document.body.appendChild(otherFocusTarget);

      const manager = new ModalManager();
      const errors: Array<{ err: unknown; id: string }> = [];

      const failedLab = createLazyModal(
        'offlineLab',
        async () => {
          throw new Error('404 Not Found');
        },
        (m: { StubModal: typeof StubModal }) => new m.StubModal(),
        {
          modalManager: manager,
          mountRoot: document.body,
          onError: (err, id) => errors.push({ err, id }),
        },
      );

      // Simulate focus moving away (e.g. body) right after opening while chunk is pending
      const pending = failedLab.open('preset');
      otherFocusTarget.focus();
      otherFocusTarget.blur();

      const res = await pending;
      assert.equal(res, null);
      assert.equal(errors.length, 1);
      assert.equal(failedLab.isOpen(), false);
      assert.deepEqual(manager.getOpenIds(), [], 'failed chunk load must remove id from ModalManager.openStack');
      assert.equal(manager.shouldSuppressGlobalShortcuts(), false);

      await new Promise((r) => setTimeout(r, 15));
      assert.equal(document.activeElement, trigger, 'trigger focus must be restored after chunk 404');
    });
  });

  it('suppresses onError when a failing chunk load was already cancelled by close()', async () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;
    const errors: Array<{ err: unknown; id: string }> = [];
    let rejectChunk!: (err: unknown) => void;

    const modal = createLazyModal(
      'cancelled404',
      async () =>
        new Promise<{ StubModal: typeof StubModal }>((_res, rej) => {
          rejectChunk = rej;
        }),
      (m) => new m.StubModal(),
      {
        modalManager: manager,
        mountRoot,
        onError: (err, id) => errors.push({ err, id }),
      },
    );

    const pending = modal.open('init');
    assert.equal(modal.isOpen(), true);
    assert.deepEqual(manager.getOpenIds(), ['cancelled404']);

    modal.close({ silent: true });
    assert.equal(modal.isOpen(), false);
    assert.deepEqual(manager.getOpenIds(), []);

    rejectChunk(new Error('network abort after cancel'));
    const res = await pending;
    assert.equal(res, null);
    assert.equal(errors.length, 0, 'cancelled open must not invoke opts.onError');
  });

  it('closes half-open modals and pops ModalManager stack when invoke() throws or rejects', async () => {
    await withDom(async ({ document }) => {
      const trigger = document.createElement('button');
      document.body.appendChild(trigger);
      trigger.focus();

      const manager = new ModalManager();
      const errors: Array<{ err: unknown; id: string }> = [];
      let failAsync = true;
      let failSync = false;

      class HalfOpenModal extends StubModal {
        async open(...args: unknown[]): Promise<void> {
          super.open(...args);
          if (failSync) {
            throw new Error('sync boom');
          }
          if (failAsync) {
            throw new Error('async boom');
          }
        }
      }

      const modal = createLazyModal(
        'halfOpenLab',
        async () => ({ HalfOpenModal }),
        (m) => new m.HalfOpenModal(),
        {
          modalManager: manager,
          mountRoot: document.body,
          onError: (err, id) => errors.push({ err, id }),
        },
      );

      // Lazy load + async rejection after super.open() set openFlag = true
      const res1 = await modal.open('first');
      assert.equal(res1, null);
      assert.equal(modal.isOpen(), false, 'half-open modal must be closed after invoke rejects');
      assert.deepEqual(manager.getOpenIds(), [], 'openStack must be empty after invoke rejection');
      assert.equal(errors.length, 1);

      // Cached instance + synchronous throw via openWith
      failAsync = false;
      failSync = true;
      const res2 = await modal.openWith(() => {
        throw new Error('sync throw inside cached invoke');
      });
      assert.equal(res2, null);
      assert.equal(modal.isOpen(), false);
      assert.deepEqual(manager.getOpenIds(), [], 'openStack must stay clean after synchronous throw in cached invoke');
      assert.equal(errors.length, 2);

      await new Promise((r) => setTimeout(r, 15));
      assert.equal(document.activeElement, trigger);
    });
  });

  it('does not close a superseding open() when an earlier async invoke() resolves later, while closing if cancelled by close()', async () => {
    const manager = new ModalManager();
    const mountRoot = makeFakeElement() as unknown as HTMLElement;
    const resolvers: Array<() => void> = [];

    class AsyncOpenModal extends StubModal {
      async open(...args: unknown[]): Promise<void> {
        await new Promise<void>((res) => {
          resolvers.push(res);
        });
        super.open(...args);
      }
    }

    const modal = createLazyModal(
      'asyncRaceLab',
      async () => ({ AsyncOpenModal }),
      (m) => new m.AsyncOpenModal(),
      { modalManager: manager, mountRoot },
    );

    // 1. Unloaded branch: open() starts async invoke(), user calls close() mid-await, then invoke finishes -> must close
    const pCancelled = modal.open('cancel-mid-invoke');
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(resolvers.length, 1);
    modal.close({ silent: true });
    resolvers[0]();
    await pCancelled;
    assert.equal(modal.isOpen(), false, 'cancelled async open must not remain open after invoke resolves');

    // 2. Cached branch: open('first') superseded by open('second') -> resolving 'first' must NOT close 'second'
    const p1 = modal.open('first');
    const p2 = modal.open('second');
    assert.equal(resolvers.length, 3);
    resolvers[2]();
    await p2;
    assert.equal(modal.isOpen(), true);
    resolvers[1]();
    await p1;
    assert.equal(modal.isOpen(), true, 'stale superseded open resolving later must not close active modal');
  });
});
