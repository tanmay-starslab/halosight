import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import { AgamaToolkitModal } from '../AgamaToolkitModal';
import { ArepoSublinkToolkitModal } from '../ArepoSublinkToolkitModal';
import { AthenaToolkitModal } from '../AthenaToolkitModal';
import { BagpipesToolkitModal } from '../BagpipesToolkitModal';
import { CambClassToolkitModal } from '../CambClassToolkitModal';
import { CigaleToolkitModal } from '../CigaleToolkitModal';
import { CloudyToolkitModal } from '../CloudyToolkitModal';
import { ColossusToolkitModal } from '../ColossusToolkitModal';
import { DspsToolkitModal } from '../DspsToolkitModal';
import { EazySextractorToolkitModal } from '../EazySextractorToolkitModal';
import { EmceeDynestyToolkitModal } from '../EmceeDynestyToolkitModal';
import { EnzoGrackleToolkitModal } from '../EnzoGrackleToolkitModal';
import { GalapyToolkitModal } from '../GalapyToolkitModal';
import { GalaxToolkitModal } from '../GalaxToolkitModal';
import { GalfitToolkitModal } from '../GalfitToolkitModal';
import { GalpyToolkitModal } from '../GalpyToolkitModal';
import { GizmoFireToolkitModal } from '../GizmoFireToolkitModal';
import { GrizliToolkitModal } from '../GrizliToolkitModal';
import { HalotoolsToolkitModal } from '../HalotoolsToolkitModal';
import { HaloxToolkitModal } from '../HaloxToolkitModal';
import { LenstronomyToolkitModal } from '../LenstronomyToolkitModal';
import { LinetoolsToolkitModal } from '../LinetoolsToolkitModal';
import { MesaToolkitModal } from '../MesaToolkitModal';
import { MsaexpToolkitModal } from '../MsaexpToolkitModal';
import { PhoebeToolkitModal } from '../PhoebeToolkitModal';
import { PianistpyToolkitModal } from '../PianistpyToolkitModal';
import { PowderdayToolkitModal } from '../PowderdayToolkitModal';
import { PpxfToolkitModal } from '../PpxfToolkitModal';
import { ProspectorToolkitModal } from '../ProspectorToolkitModal';
import { PyigmToolkitModal } from '../PyigmToolkitModal';
import { PynbodyToolkitModal } from '../PynbodyToolkitModal';
import { PynebToolkitModal } from '../PynebToolkitModal';
import { RadexToolkitModal } from '../RadexToolkitModal';
import { RamsesToolkitModal } from '../RamsesToolkitModal';
import { RascasToolkitModal } from '../RascasToolkitModal';
import { RbcodesToolkitModal } from '../RbcodesToolkitModal';
import { ReboundToolkitModal } from '../ReboundToolkitModal';
import { RockstarToolkitModal } from '../RockstarToolkitModal';
import { SkirtToolkitModal } from '../SkirtToolkitModal';
import { SmartToolkitModal } from '../SmartToolkitModal';
import { SwiftToolkitModal } from '../SwiftToolkitModal';
import { ThorToolkitModal } from '../ThorToolkitModal';
import { TridentYtToolkitModal } from '../TridentYtToolkitModal';
import { VoigtfitToolkitModal } from '../VoigtfitToolkitModal';
import { VpfitToolkitModal } from '../VpfitToolkitModal';
import { XspecToolkitModal } from '../XspecToolkitModal';
import { TimeSeriesStudioModal } from '../TimeSeriesStudioModal';

// Every toolkit modal plus the Time-Series Studio; the first test keeps this list in sync with the folder.
const MODALS: Record<string, new () => ModalUnderTest> = {
  AgamaToolkitModal: AgamaToolkitModal as unknown as new () => ModalUnderTest,
  ArepoSublinkToolkitModal: ArepoSublinkToolkitModal as unknown as new () => ModalUnderTest,
  AthenaToolkitModal: AthenaToolkitModal as unknown as new () => ModalUnderTest,
  BagpipesToolkitModal: BagpipesToolkitModal as unknown as new () => ModalUnderTest,
  CambClassToolkitModal: CambClassToolkitModal as unknown as new () => ModalUnderTest,
  CigaleToolkitModal: CigaleToolkitModal as unknown as new () => ModalUnderTest,
  CloudyToolkitModal: CloudyToolkitModal as unknown as new () => ModalUnderTest,
  ColossusToolkitModal: ColossusToolkitModal as unknown as new () => ModalUnderTest,
  DspsToolkitModal: DspsToolkitModal as unknown as new () => ModalUnderTest,
  EazySextractorToolkitModal: EazySextractorToolkitModal as unknown as new () => ModalUnderTest,
  EmceeDynestyToolkitModal: EmceeDynestyToolkitModal as unknown as new () => ModalUnderTest,
  EnzoGrackleToolkitModal: EnzoGrackleToolkitModal as unknown as new () => ModalUnderTest,
  GalapyToolkitModal: GalapyToolkitModal as unknown as new () => ModalUnderTest,
  GalaxToolkitModal: GalaxToolkitModal as unknown as new () => ModalUnderTest,
  GalfitToolkitModal: GalfitToolkitModal as unknown as new () => ModalUnderTest,
  GalpyToolkitModal: GalpyToolkitModal as unknown as new () => ModalUnderTest,
  GizmoFireToolkitModal: GizmoFireToolkitModal as unknown as new () => ModalUnderTest,
  GrizliToolkitModal: GrizliToolkitModal as unknown as new () => ModalUnderTest,
  HalotoolsToolkitModal: HalotoolsToolkitModal as unknown as new () => ModalUnderTest,
  HaloxToolkitModal: HaloxToolkitModal as unknown as new () => ModalUnderTest,
  LenstronomyToolkitModal: LenstronomyToolkitModal as unknown as new () => ModalUnderTest,
  LinetoolsToolkitModal: LinetoolsToolkitModal as unknown as new () => ModalUnderTest,
  MesaToolkitModal: MesaToolkitModal as unknown as new () => ModalUnderTest,
  MsaexpToolkitModal: MsaexpToolkitModal as unknown as new () => ModalUnderTest,
  PhoebeToolkitModal: PhoebeToolkitModal as unknown as new () => ModalUnderTest,
  PianistpyToolkitModal: PianistpyToolkitModal as unknown as new () => ModalUnderTest,
  PowderdayToolkitModal: PowderdayToolkitModal as unknown as new () => ModalUnderTest,
  PpxfToolkitModal: PpxfToolkitModal as unknown as new () => ModalUnderTest,
  ProspectorToolkitModal: ProspectorToolkitModal as unknown as new () => ModalUnderTest,
  PyigmToolkitModal: PyigmToolkitModal as unknown as new () => ModalUnderTest,
  PynbodyToolkitModal: PynbodyToolkitModal as unknown as new () => ModalUnderTest,
  PynebToolkitModal: PynebToolkitModal as unknown as new () => ModalUnderTest,
  RadexToolkitModal: RadexToolkitModal as unknown as new () => ModalUnderTest,
  RamsesToolkitModal: RamsesToolkitModal as unknown as new () => ModalUnderTest,
  RascasToolkitModal: RascasToolkitModal as unknown as new () => ModalUnderTest,
  RbcodesToolkitModal: RbcodesToolkitModal as unknown as new () => ModalUnderTest,
  ReboundToolkitModal: ReboundToolkitModal as unknown as new () => ModalUnderTest,
  RockstarToolkitModal: RockstarToolkitModal as unknown as new () => ModalUnderTest,
  SkirtToolkitModal: SkirtToolkitModal as unknown as new () => ModalUnderTest,
  SmartToolkitModal: SmartToolkitModal as unknown as new () => ModalUnderTest,
  SwiftToolkitModal: SwiftToolkitModal as unknown as new () => ModalUnderTest,
  ThorToolkitModal: ThorToolkitModal as unknown as new () => ModalUnderTest,
  TridentYtToolkitModal: TridentYtToolkitModal as unknown as new () => ModalUnderTest,
  VoigtfitToolkitModal: VoigtfitToolkitModal as unknown as new () => ModalUnderTest,
  VpfitToolkitModal: VpfitToolkitModal as unknown as new () => ModalUnderTest,
  XspecToolkitModal: XspecToolkitModal as unknown as new () => ModalUnderTest,
  TimeSeriesStudioModal: TimeSeriesStudioModal as unknown as new () => ModalUnderTest,
};

interface ModalUnderTest {
  el?: HTMLElement;
  open: () => void;
  close?: (opts?: { silent?: boolean }) => void;
  destroy?: () => void;
}

interface Harness {
  modal: ModalUnderTest;
  opener: HTMLButtonElement;
  urls: string[];
  signals: AbortSignal[];
  keydownBalance: () => number;
  storeListeners: () => number;
  observers: Array<{ observing: number; disconnected: boolean }>;
  press: (key: string, target?: Element | null) => void;
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** Mount a modal with pending fetches, tracked document keydown listeners, ResizeObservers and store subscriptions. */
async function withModal(name: string, fn: (h: Harness) => Promise<void>): Promise<void> {
  await withDom(async ({ window, document }) => {
    const urls: string[] = [];
    const signals: AbortSignal[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.replace(/^https?:\/\/[^/]+/, '').startsWith('/api/')) throw new Error(`Unexpected fetch in test: ${url}`);
      urls.push(url);
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }) as typeof fetch;

    const keydown = new Set<unknown>();
    const doc = document as unknown as { addEventListener: Document['addEventListener']; removeEventListener: Document['removeEventListener'] };
    const origAdd = doc.addEventListener.bind(document);
    const origRemove = doc.removeEventListener.bind(document);
    doc.addEventListener = ((type: string, cb: unknown, opts?: unknown) => {
      if (type === 'keydown') keydown.add(cb);
      return origAdd(type, cb as EventListener, opts as AddEventListenerOptions);
    }) as Document['addEventListener'];
    doc.removeEventListener = ((type: string, cb: unknown, opts?: unknown) => {
      if (type === 'keydown') keydown.delete(cb);
      return origRemove(type, cb as EventListener, opts as EventListenerOptions);
    }) as Document['removeEventListener'];

    const observers: Array<{ observing: number; disconnected: boolean }> = [];
    const g = globalThis as Record<string, unknown>;
    const origRO = g.ResizeObserver;
    g.ResizeObserver = class {
      private rec = { observing: 0, disconnected: false };
      constructor() {
        observers.push(this.rec);
      }
      observe(): void {
        this.rec.observing++;
        this.rec.disconnected = false;
      }
      unobserve(): void {}
      disconnect(): void {
        this.rec.disconnected = true;
      }
    };

    const listeners = (store as unknown as { listeners: Set<unknown> }).listeners;
    const opener = document.createElement('button');
    opener.textContent = 'Open';
    document.body.appendChild(opener);
    opener.focus();
    try {
      const modal = new MODALS[name]();
      if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
      await fn({
        modal,
        opener,
        urls,
        signals,
        keydownBalance: () => keydown.size,
        storeListeners: () => listeners.size,
        observers,
        press: (key, target) =>
          (target ?? document.activeElement ?? document.body).dispatchEvent(
            new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event,
          ),
      });
      try {
        modal.close?.({ silent: true });
      } catch {
        // already closed
      }
      await tick(0);
    } finally {
      globalThis.fetch = origFetch;
      g.ResizeObserver = origRO;
      doc.addEventListener = origAdd as Document['addEventListener'];
      doc.removeEventListener = origRemove as Document['removeEventListener'];
    }
  });
}

function openRoots(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[aria-hidden="false"]'));
}

describe('Wave 48E Toolkit Modals: race guards, leak cleanup and WCAG 2.2 keyboard/focus behaviour (mounted)', () => {
  it('covers every *ToolkitModal.ts in src/components plus TimeSeriesStudioModal', () => {
    const files = readdirSync(resolve(process.cwd(), 'src', 'components'))
      .filter((f) => f.endsWith('ToolkitModal.ts'))
      .map((f) => f.replace(/\.ts$/, ''));
    assert.ok(files.length >= 27);
    assert.deepEqual(Object.keys(MODALS).sort(), [...files, 'TimeSeriesStudioModal'].sort(), 'add new toolkit modals to MODALS');
  });

  for (const name of Object.keys(MODALS)) {
    it(`${name}: open sets aria-hidden="false" and focuses the dialog; Escape closes, sets aria-hidden="true" and restores focus`, async () => {
      await withModal(name, async (h) => {
        h.modal.open();
        await tick();
        const roots = openRoots();
        assert.equal(roots.length, 1, `${name}: exactly one open dialog root`);
        const root = roots[0];
        assert.notEqual(document.activeElement, h.opener, `${name}: focus must move into the dialog`);
        assert.ok(root.contains(document.activeElement), `${name}: focus must land inside the dialog`);

        h.press('Escape');
        await tick();
        assert.equal(root.getAttribute('aria-hidden'), 'true', `${name}: Escape must close (WCAG 2.1.1)`);
        assert.equal(document.activeElement, h.opener, `${name}: focus must return to the opener (WCAG 2.4.3)`);
        assert.equal(h.keydownBalance(), 0, `${name}: document keydown listeners must be detached on close`);
      });
    });
  }

  it('TimeSeriesStudioModal: Escape closes even while focus is in an input or select', async () => {
    await withModal('TimeSeriesStudioModal', async (h) => {
      h.modal.open();
      await tick();
      const root = openRoots()[0];
      const field = root.querySelector<HTMLElement>('select, input')!;
      assert.ok(field, 'studio has a form field');
      field.focus();
      h.press('Escape', field);
      await tick();
      assert.equal(root.getAttribute('aria-hidden'), 'true');
    });
  });

  for (const name of ['TimeSeriesStudioModal', 'GalfitToolkitModal', 'ColossusToolkitModal', 'PpxfToolkitModal', 'ProspectorToolkitModal', 'EazySextractorToolkitModal']) {
    it(`${name}: closing aborts every in-flight request`, async () => {
      await withModal(name, async (h) => {
        h.modal.open();
        await tick();
        assert.ok(h.signals.length > 0, `${name}: requests must carry an AbortSignal`);
        assert.equal(h.signals.length, h.urls.length, `${name}: every request must carry an AbortSignal`);
        h.press('Escape');
        await tick();
        assert.deepEqual(
          h.urls.filter((_, i) => !h.signals[i].aborted),
          [],
          `${name}: requests left running after close`,
        );
      });
    });
  }

  for (const [name, probe] of [
    ['GalfitToolkitModal', '/api/toolkits/galfit/status'],
    ['ProspectorToolkitModal', '/api/toolkits/prospector/bridge'],
  ] as const) {
    it(`${name}: a bridge probe cancelled by close is retried on the next open`, async () => {
      await withModal(name, async (h) => {
        h.modal.open();
        await tick();
        h.press('Escape');
        await tick();
        const before = h.urls.filter((u) => u.endsWith(probe)).length;
        assert.equal(before, 1, `${name}: one probe on first open`);
        h.modal.open();
        await tick();
        assert.equal(h.urls.filter((u) => u.endsWith(probe)).length, 2, `${name}: probe must be retried after a cancelled check`);
      });
    });
  }

  for (const name of ['TimeSeriesStudioModal', 'BagpipesToolkitModal', 'CigaleToolkitModal', 'PynbodyToolkitModal', 'RockstarToolkitModal']) {
    it(`${name}: destroy() removes the dialog and releases store, ResizeObserver and keydown listeners`, async () => {
      const baseline = (store as unknown as { listeners: Set<unknown> }).listeners.size;
      await withModal(name, async (h) => {
        h.modal.open();
        await tick();
        assert.equal(typeof h.modal.destroy, 'function', `${name}: must provide destroy()`);
        const root = openRoots()[0];
        h.modal.destroy!();
        await tick();
        assert.equal(root.isConnected, false, `${name}: destroy() must remove the dialog`);
        assert.equal(h.storeListeners(), baseline, `${name}: destroy() must unsubscribe from the store`);
        assert.ok(h.observers.every((o) => o.observing === 0 || o.disconnected), `${name}: destroy() must disconnect ResizeObservers`);
        assert.equal(h.keydownBalance(), 0, `${name}: destroy() must detach document keydown listeners`);
      });
    });
  }

  for (const name of ['BagpipesToolkitModal', 'CigaleToolkitModal']) {
    it(`${name}: open observes resizes and close disconnects the ResizeObserver`, async () => {
      await withModal(name, async (h) => {
        h.modal.open();
        await tick();
        assert.ok(h.observers.some((o) => o.observing > 0), `${name}: open() must observe resizes`);
        h.press('Escape');
        await tick();
        assert.ok(h.observers.every((o) => o.observing === 0 || o.disconnected), `${name}: close() must disconnect`);
      });
    });
  }

  it('GalfitToolkitModal builds endpoints from API_BASE (residual source check)', () => {
    // API_BASE is '' in tests, so a hardcoded relative URL is indistinguishable at runtime.
    const galfit = readFileSync(resolve(process.cwd(), 'src/components/GalfitToolkitModal.ts'), 'utf8');
    assert.match(galfit, /import\s*\{\s*API_BASE\s*\}\s*from\s*'\.\.\/api\/client'/);
    assert.ok(!galfit.includes("fetch('/api/toolkits/galfit/"));
  });
});
