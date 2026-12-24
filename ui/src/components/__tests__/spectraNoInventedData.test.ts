/** A failed cast leaves no spectrum on screen or in a file, whatever was drawn before (UI log rows 3, 4, 36). */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { CATALOG_OBJECTS, SPECTRA_LINE_CATALOG } from '../../data/catalog';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import type { IonSpectrum } from '../../types';
import { SpectraPane } from '../SpectraPane';
import { StatusBar } from '../StatusBar';

const CGM = CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

export function spectrum(ionId: string): IonSpectrum {
  const meta = SPECTRA_LINE_CATALOG.find((t) => t.id === ionId)!;
  const flat = new Float32Array([1, 0.5, 1]);
  return {
    ionId, label: meta.label, band: meta.band, wavelengthA: meta.wavelengthA,
    velocity: new Float32Array([-100, 0, 100]), intrinsic: flat, noisy: flat, voigtFit: flat,
    logNTotal: 14, ewMilliA: 50, components: [],
  };
}

type Inner = {
  spectra: IonSpectrum[];
  activeHosted: unknown;
  lastCastParams: unknown;
  serverWatchTimer: number | null;
};

async function withPane(fn: (pane: SpectraPane, inner: Inner, doc: Document) => Promise<void>): Promise<void> {
  await withDom(async ({ document }) => {
    store.selectObject(CGM);
    const pane = new SpectraPane({ deferInitialCast: true });
    document.body.appendChild(pane.el);
    const inner = pane as unknown as Inner;
    inner.spectra = [spectrum('HI_1216'), spectrum('OVI_1032')];
    try {
      await fn(pane, inner, document as unknown as Document);
    } finally {
      pane.destroy();
    }
  });
}

describe('server not reachable', () => {
  it('shows a plain empty state with Retry, exports nothing and turns the status dot red', async () => {
    await withPane(async (pane, inner) => {
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
      store.updateTelemetry({ connected: true });
      const bar = new StatusBar();
      const dot = bar.el.querySelector<HTMLElement>('[data-slot="engine-dot"]')!;
      assert.ok(dot.classList.contains('connected'));

      await pane.castRay();
      assert.deepEqual(inner.spectra, [], 'the last ray must not stand under the new one');
      assert.equal(inner.activeHosted, null);
      const retry = pane.el.querySelector<HTMLElement>('[data-spectra-retry-bar]')!;
      assert.equal(retry.hidden, false);
      assert.match(retry.textContent ?? '', /Server not reachable/);
      assert.equal(await pane.copyLatexTable(), '');
      assert.deepEqual(pane.getActiveSpectra(), []);
      assert.equal(store.get().telemetry.connected, false);
      assert.ok(dot.classList.contains('is-down') && !dot.classList.contains('connected'));
      assert.notEqual(inner.serverWatchTimer, null, 'keeps asking for the server');
      (bar as unknown as { destroy?: () => void }).destroy?.();
    });
  });

  it('a server that answers but has no spectrum leaves the dot alone', async () => {
    await withPane(async (pane, inner) => {
      globalThis.fetch = (async () => new Response('{}', { status: 502 })) as typeof fetch;
      store.updateTelemetry({ connected: true });
      await pane.castRay();
      assert.deepEqual(inner.spectra, []);
      assert.equal(store.get().telemetry.connected, true);
      assert.equal(inner.serverWatchTimer, null);
    });
  });
});
