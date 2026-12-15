/**
 * Behavioural replacement for the add/remove-listener greps in memoryListenerTimerCleanup and
 * minuteBugAudit: mount each component in happy-dom, open it, exercise the paths that attach
 * window/document listeners, timers or ResizeObservers, then destroy()/dispose() and assert that
 * every registration made after the baseline was released.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { macroStore } from '../../state/macroStore';
import { settingsStore } from '../../state/settings';
import { settingsStore as ionSettingsStore } from '../../state/settingsStore';
import { store } from '../../state/store';
import { uisfx } from '../../utils/uisfx';
import { AgentDashboardModal } from '../AgentDashboardModal';
import { BrushOverlay } from '../BrushOverlay';
import { CloudyToolkitModal } from '../CloudyToolkitModal';
import { ExplorerHud } from '../ExplorerHud';
import { MultiMessengerModal } from '../MultiMessengerModal';
import { ObsOverlayPicker } from '../ObsOverlayPicker';
import { RadioObservatoryModal } from '../RadioObservatoryModal';
import { ReboundToolkitModal } from '../ReboundToolkitModal';
import { RemoteComputeModal } from '../RemoteComputeModal';
import { ScaleRail } from '../ScaleRail';
import { ShocksCavitiesModal } from '../ShocksCavitiesModal';
import { SplitPane } from '../SplitPane';
import { TimeSeriesStudioModal } from '../TimeSeriesStudioModal';
import { TopHeader } from '../TopHeader';
import { VoigtLabModal } from '../VoigtLabModal';
import { LensingPhaseSpaceModal } from '../LensingPhaseSpaceModal';

interface Live {
  listeners: Set<string>;
  intervals: Set<unknown>;
  timeouts: Set<unknown>;
  observers: { observed: number; disconnected: number };
}

/** Track live window/document listeners, long timers and ResizeObserver observe/disconnect pairs. */
function instrument(win: Window & typeof globalThis): Live {
  const live: Live = { listeners: new Set(), intervals: new Set(), timeouts: new Set(), observers: { observed: 0, disconnected: 0 } };
  const ids = new Map<unknown, number>();
  const idOf = (fn: unknown): number => {
    if (!ids.has(fn)) ids.set(fn, ids.size + 1);
    return ids.get(fn)!;
  };
  const keyOf = (tag: string, type: string, fn: unknown, opt: unknown): string => {
    const capture = typeof opt === 'boolean' ? opt : Boolean((opt as { capture?: boolean } | undefined)?.capture);
    return `${tag}:${type}:${capture}:#${idOf(fn)}`;
  };
  for (const target of [win, win.document] as unknown as EventTarget[]) {
    const tag = target === (win as unknown as EventTarget) ? 'window' : 'document';
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      live.listeners.add(keyOf(tag, type, fn, opt));
      return add(type, fn, opt as boolean);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, fn: EventListener, opt?: unknown) => {
      live.listeners.delete(keyOf(tag, type, fn, opt));
      return remove(type, fn, opt as boolean);
    }) as typeof target.removeEventListener;
  }
  const w = win as unknown as Record<string, (...a: unknown[]) => unknown>;
  const setI = w.setInterval.bind(win);
  const clrI = w.clearInterval.bind(win);
  w.setInterval = (...a: unknown[]) => {
    const id = setI(...a);
    live.intervals.add(id);
    return id;
  };
  w.clearInterval = (id: unknown) => {
    live.intervals.delete(id);
    return clrI(id);
  };
  const setT = w.setTimeout.bind(win);
  const clrT = w.clearTimeout.bind(win);
  w.setTimeout = (fn: unknown, ms?: unknown, ...rest: unknown[]) => {
    const id = setT(() => { live.timeouts.delete(id); (fn as () => void)(); }, ms, ...rest);
    if (typeof ms === 'number' && ms >= 50) live.timeouts.add(id);
    return id;
  };
  w.clearTimeout = (id: unknown) => {
    live.timeouts.delete(id);
    return clrT(id);
  };
  const g = globalThis as unknown as { ResizeObserver: new (cb: unknown) => { observe(): void; disconnect(): void } };
  const Base = g.ResizeObserver;
  g.ResizeObserver = class extends Base {
    observe(...a: unknown[]): void {
      live.observers.observed += 1;
      (super.observe as (...x: unknown[]) => void)(...a);
    }
    disconnect(): void {
      live.observers.disconnected += 1;
      super.disconnect();
    }
  } as unknown as typeof g.ResizeObserver;
  return live;
}

type Subscribable = { subscribe: (...a: never[]) => () => void };

/** Count live subscriptions on the shared stores; returns the live count getter and a restore(). */
function trackSubscriptions(stores: Subscribable[]): { live: () => number; restore: () => void } {
  let live = 0;
  const restores: Array<() => void> = [];
  for (const st of stores) {
    const own = Object.getOwnPropertyDescriptor(st, 'subscribe');
    const orig = st.subscribe.bind(st) as (...a: unknown[]) => () => void;
    (st as unknown as { subscribe: unknown }).subscribe = (...a: unknown[]) => {
      const off = orig(...a);
      live += 1;
      let done = false;
      return () => {
        if (!done) { done = true; live -= 1; }
        off();
      };
    };
    restores.push(() => {
      if (own) Object.defineProperty(st, 'subscribe', own);
      else delete (st as unknown as Record<string, unknown>).subscribe;
    });
  }
  return { live: () => live, restore: () => restores.forEach((r) => r()) };
}

interface Subject {
  el: HTMLElement;
  open?: () => void;
  exercise?: (doc: Document) => void;
  end: () => void;
}

const noop = () => {};
const MODAL_CLASSES: ReadonlyArray<[string, () => Subject]> = [
  ['VoigtLabModal', () => wrapModal(new VoigtLabModal())],
  ['MultiMessengerModal', () => wrapModal(new MultiMessengerModal())],
  ['RadioObservatoryModal', () => wrapModal(new RadioObservatoryModal())],
  ['AgentDashboardModal', () => wrapModal(new AgentDashboardModal())],
  ['LensingPhaseSpaceModal', () => wrapModal(new LensingPhaseSpaceModal())],
  ['ShocksCavitiesModal', () => wrapModal(new ShocksCavitiesModal())],
  ['TimeSeriesStudioModal', () => wrapModal(new TimeSeriesStudioModal())],
  ['ReboundToolkitModal', () => wrapModal(new ReboundToolkitModal())],
  ['CloudyToolkitModal', () => wrapModal(new CloudyToolkitModal())],
];

function wrapModal(m: unknown): Subject {
  const x = m as { el: HTMLElement; open?: () => void; destroy: () => void };
  return { el: x.el, open: () => x.open?.(), end: () => x.destroy() };
}

const COMPONENTS: ReadonlyArray<[string, () => Subject]> = [
  ...MODAL_CLASSES,
  [
    'TopHeader',
    () => {
      const h = new TopHeader({ onRecenter: noop, onExportCsv: noop, onSavePng: noop, onToggleHandsFree: noop });
      return { el: h.el, end: () => h.destroy() };
    },
  ],
  [
    'SplitPane',
    () => {
      const s = new SplitPane(document.createElement('div'), document.createElement('div'));
      return { el: s.el, end: () => s.destroy() };
    },
  ],
  [
    'ExplorerHud',
    () => {
      const h = new ExplorerHud({
        onCameraPreset: noop, onExplorerLayer: noop, onShootBeam: noop, onInspectInResearch: noop, onSwitchToResearch: noop,
      });
      return { el: h.el, end: () => h.destroy() };
    },
  ],
  [
    'ScaleRail',
    () => {
      const r = new ScaleRail();
      return { el: r.el, end: () => r.destroy() };
    },
  ],
];

describe('Components release window/document listeners, timers and observers on destroy()', () => {
  for (const [name, create] of COMPONENTS) {
    it(`${name} leaves nothing registered after destroy()`, async () => {
      await withDom(async ({ window, document }) => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
        try {
          const live = instrument(window as unknown as Window & typeof globalThis);
          const baseline = new Set(live.listeners);
          const subs = trackSubscriptions([store, macroStore, settingsStore, ionSettingsStore, uisfx] as unknown as Subscribable[]);
          const s = create();
          document.body.appendChild(s.el);
          s.open?.();
          s.end();
          const liveSubs = subs.live();
          subs.restore();
          assert.equal(liveSubs, 0, `${name}: store subscription still live after destroy()`);
          // Fire-and-forget idle callbacks (ScaleRail catalog preload) are guarded by `destroyed`; let them run out.
          if (live.timeouts.size > 0) await new Promise((r) => window.setTimeout(r, 350));
          const leaked = [...live.listeners].filter((k) => !baseline.has(k));
          assert.deepEqual(leaked, [], `${name}: listeners still registered after destroy()`);
          assert.equal(live.intervals.size, 0, `${name}: interval still running after destroy()`);
          assert.equal(live.timeouts.size, 0, `${name}: timeout still pending after destroy()`);
          assert.ok(
            live.observers.disconnected >= (live.observers.observed > 0 ? 1 : 0),
            `${name}: ResizeObserver observed but never disconnected`,
          );
        } finally {
          globalThis.fetch = realFetch;
        }
      });
    });
  }

  it('BrushOverlay.dispose() detaches the window pointer listeners of an active drag', async () => {
    await withDom(async ({ window, document }) => {
      const live = instrument(window as unknown as Window & typeof globalThis);
      const host = document.createElement('div');
      document.body.appendChild(host);
      let dragging = false;
      const brush = new BrushOverlay({
        hostEl: host, xField: 'x', yField: 'y',
        getGeometry: () => ({ rect: { x: 0, y: 0, w: 200, h: 200 } }) as never,
        getTool: () => 'box',
        onCommitBox: noop, onCommitLasso: noop,
        onLiveDrag: (a) => { dragging = a; },
      });
      const svg = host.querySelector('svg.cgs-brush-svg') as Element;
      svg.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20 }) as unknown as Event);
      assert.equal(dragging, true, 'pointerdown must start a drag');
      const during = [...live.listeners].filter((k) => k.startsWith('window:pointer'));
      assert.equal(during.length, 3, 'drag should register pointermove/up/cancel on window');
      brush.dispose();
      assert.deepEqual([...live.listeners].filter((k) => k.startsWith('window:pointer')), []);
      assert.equal(dragging, false, 'dispose must reset the live-drag state');
    });
  });

  it('ObsOverlayPicker.dispose() closes an open upload modal and removes its capture keydown listener', async () => {
    await withDom(async ({ window, document }) => {
      const live = instrument(window as unknown as Window & typeof globalThis);
      const picker = new ObsOverlayPicker({ label: 'Obs', domains: ['cgm_radial'], onChange: noop });
      const host = document.createElement('div');
      document.body.appendChild(host);
      host.appendChild((picker as unknown as { el?: HTMLElement }).el ?? (picker as unknown as { btnEl: HTMLElement }).btnEl);
      picker.openUploadModal();
      assert.ok(document.querySelector('[data-obs-upload-modal]'), 'upload modal must be mounted');
      assert.ok([...live.listeners].some((k) => k.startsWith('window:keydown:true')), 'capture keydown must be registered');
      picker.dispose();
      assert.equal(document.querySelector('[data-obs-upload-modal]'), null, 'dispose must remove the upload modal');
      assert.deepEqual([...live.listeners].filter((k) => k.startsWith('window:keydown:true')), []);
    });
  });

  it('RemoteComputeModal.close() and destroy() stop the connect poll and the preview debounce', async () => {
    await withDom(async ({ window, document }) => {
      const live = instrument(window as unknown as Window & typeof globalThis);
      const m = new RemoteComputeModal();
      document.body.appendChild(m.el);
      m.open();
      m.close();
      assert.equal(live.intervals.size, 0, 'poll interval alive after close()');
      assert.equal(live.timeouts.size, 0, 'debounce alive after close()');
      m.destroy();
      assert.equal(live.intervals.size, 0);
    });
  });

  it('RemoteComputeModal.close() and destroy() abort the in-flight connect fetch through its signal', async () => {
    for (const end of ['close', 'destroy'] as const) {
      await withDom(async ({ document }) => {
        const signals: AbortSignal[] = [];
        const realFetch = globalThis.fetch;
        globalThis.fetch = ((url: RequestInfo | URL, init?: RequestInit) => {
          if (String(url).endsWith('/api/remote/connect') && init?.signal) {
            signals.push(init.signal);
            return new Promise(() => {}); // never settles: the connect is still in flight
          }
          return Promise.resolve(new Response('{}', { status: 200 }));
        }) as typeof fetch;
        try {
          const m = new RemoteComputeModal();
          document.body.appendChild(m.el);
          m.open();
          const priv = m as unknown as { draft: { ssh_host: string }; runConnect(): Promise<void> };
          priv.draft.ssh_host = 'login.example.org';
          void priv.runConnect();
          assert.equal(signals.length, 1, 'connect must call fetch with an AbortSignal');
          assert.equal(signals[0].aborted, false);
          m[end]();
          assert.equal(signals[0].aborted, true, `${end}() must abort the connect fetch`);
        } finally {
          globalThis.fetch = realFetch;
        }
      });
    }
  });
});
