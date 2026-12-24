/** Refit Voigt keeps the catalogue value, states limits and warnings, and can be undone (UI log rows 2, 20). */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { CATALOG_OBJECTS, SPECTRA_LINE_CATALOG } from '../../data/catalog';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import type { IonSpectrum } from '../../types';
import type { IonZoomContext, IonZoomModal } from '../IonZoomModal';
import { SpectraPane } from '../SpectraPane';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const V = Array.from({ length: 41 }, (_, i) => -200 + 10 * i);
/** A black Mg II core: the data give a floor on N, not N. */
const FLUX = V.map((v) => (Math.abs(v) < 40 ? 0.01 : 1));

function mgII(): IonSpectrum {
  const meta = SPECTRA_LINE_CATALOG.find((t) => t.id === 'MgII_2796')!;
  return {
    ionId: meta.id, label: meta.label, band: meta.band, wavelengthA: meta.wavelengthA,
    velocity: Float32Array.from(V), intrinsic: Float32Array.from(FLUX), noisy: Float32Array.from(FLUX),
    voigtFit: Float32Array.from(FLUX), logNTotal: 15.54, gasLogN: 15.54, ewMilliA: 700,
    components: [{ vCenter: 0, logN: 15.54, bDoppler: 12 }],
  };
}

const WARNING = 'The line is saturated, so the column is a lower limit.';
const FIT = {
  optimal_n_comp: 1, chi2_red: 0.97, n_pix: 41, bic: 40, bic_null: 900,
  components: [{ v_center_kms: 1.2, v_err_kms: 0.8, log10_n_cm2: 14.09, log_n_err_dex: 0.05, b_kms: 25, b_err_kms: 2 }],
  warnings: [WARNING, 'Component 3 (v = 1.2 km/s): these data do not constrain b.'],
  column: { status: 'lower_limit', log10_n_fit: 14.09, log10_n_limit: 14.02, reasons: ['saturated'] },
  transitions: [{ vel_kms: V, model_flux: FLUX, component_fluxes: [FLUX] }],
};

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

describe('Refit Voigt', () => {
  it('shows the fit as a limit beside the true gas column, leaves the spectrum alone, and undoes', async () => {
    await withDom(async ({ document }) => {
      const bodies: Array<Record<string, any>> = [];
      globalThis.fetch = (async (u: string, init?: RequestInit) => {
        if (!String(u).endsWith('/api/spectra/auto-deblend')) return new Response('', { status: 404 });
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json(FIT);
      }) as typeof fetch;
      store.selectObject(CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!);
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const inner = pane as unknown as { spectra: IonSpectrum[]; zoomModal: IonZoomModal | null; openIonZoom(s: IonSpectrum): void };
      const spec = mgII();
      inner.spectra = [spec];
      try {
        inner.openIonZoom(spec);
        await tick(200);
        const modal = inner.zoomModal!;
        const el = (modal as unknown as { el: HTMLElement }).el;
        const text = (slot: string) => el.querySelector(`[data-slot="${slot}"]`)?.textContent ?? null;
        const btn = el.querySelector<HTMLButtonElement>('[data-action="refit-voigt"]')!;
        assert.match(text('gas-logn')!, /True gas.*15\.54/);
        assert.equal(text('fit-logn'), null, 'nothing is called a fit before there is one');

        btn.click();
        await tick();
        assert.equal(bodies.length, 1, 'fitted by the server, with its limit checks');
        assert.match(text('gas-logn')!, /15\.54/, 'the catalogue value stays on screen');
        assert.match(text('fit-logn')!, /Fit.*> 14\.02/);
        assert.equal(text('table-meta'), WARNING, 'in view beside the table title');
        assert.equal(text('refit-warnings'), 'At v = 1.2 km/s: these data do not constrain b.');
        assert.match(el.querySelector('tr[data-comp-idx="0"]')!.textContent!, />14\.02SAT/);
        assert.equal(inner.spectra[0], spec);
        assert.equal(spec.logNTotal, 15.54);
        assert.equal(spec.components[0].logN, 15.54);

        let copied = '';
        Object.defineProperty(globalThis.navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async (t: string) => void (copied = t) },
        });
        el.querySelector<HTMLButtonElement>('[data-zoom-copy-latex]')!.click();
        await tick();
        assert.match(copied, /\$>14\.02\$/);

        const ctx = (modal as unknown as { context: IonZoomContext }).context;
        modal.update({ ...ctx });
        assert.match(btn.textContent!, /Undo Refit/, 'a redraw of the same spectrum keeps the fit');
        modal.update({ ...ctx, spec: { ...spec, noisy: Float32Array.from(FLUX) } });
        assert.equal(text('fit-logn'), null, 'new noise: the old fit does not describe it');
        modal.update(ctx);
        btn.click();
        await tick();

        assert.match(btn.textContent!, /Undo Refit/);
        btn.click();
        assert.equal(text('fit-logn'), null);
        assert.equal(text('refit-warnings'), null);
        assert.match(btn.textContent!, /Refit Voigt/);
        assert.doesNotMatch(el.querySelector('tr[data-comp-idx="0"]')!.textContent!, /14\.02/);
      } finally {
        pane.destroy();
      }
    });
  });

  it('stepping to the next ion leaves the fit and the continuum behind', async () => {
    await withDom(async ({ document }) => {
      globalThis.fetch = (async () => Response.json(FIT)) as typeof fetch;
      store.selectObject(CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!);
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const inner = pane as unknown as { spectra: IonSpectrum[]; zoomModal: IonZoomModal | null; openIonZoom(s: IonSpectrum): void };
      const other = SPECTRA_LINE_CATALOG.find((t) => t.id === 'CIV_1548')!;
      inner.spectra = [mgII(), { ...mgII(), ionId: other.id, label: other.label, wavelengthA: other.wavelengthA, logNTotal: 13.78, gasLogN: 13.78 }];
      try {
        inner.openIonZoom(inner.spectra[0]);
        await tick(200);
        const modal = inner.zoomModal!;
        const el = (modal as unknown as { el: HTMLElement }).el;
        el.querySelector<HTMLButtonElement>('[data-action="refit-voigt"]')!.click();
        await tick();
        assert.ok(el.querySelector('[data-slot="fit-logn"]'));
        const state = modal as unknown as { continuumApplied: boolean };
        state.continuumApplied = true;
        assert.equal(modal.stepIon(1), true);
        assert.match(el.querySelector('[data-slot="gas-logn"]')!.textContent!, /13\.78/);
        assert.equal(el.querySelector('[data-slot="fit-logn"]'), null, "the last ion's fit is not this ion's");
        assert.match(el.querySelector('[data-action="refit-voigt"]')!.textContent!, /Refit Voigt/);
        assert.equal(state.continuumApplied, false);
      } finally {
        pane.destroy();
      }
    });
  });

  it('a refit that finds no absorption lists none, not the catalogue components', async () => {
    await withDom(async ({ document }) => {
      const none = { ...FIT, optimal_n_comp: 0, components: [], warnings: [], column: { status: 'not_detected', log10_n_fit: 0 }, transitions: [{ vel_kms: V, model_flux: V.map(() => 1), component_fluxes: [] }] };
      globalThis.fetch = (async () => Response.json(none)) as typeof fetch;
      store.selectObject(CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!);
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const inner = pane as unknown as { spectra: IonSpectrum[]; zoomModal: IonZoomModal | null; openIonZoom(s: IonSpectrum): void };
      inner.spectra = [mgII()];
      try {
        inner.openIonZoom(inner.spectra[0]);
        await tick(200);
        const el = (inner.zoomModal as unknown as { el: HTMLElement }).el;
        el.querySelector<HTMLButtonElement>('[data-action="refit-voigt"]')!.click();
        await tick();
        assert.equal(el.querySelector('tr[data-comp-idx]'), null);
        assert.match(el.textContent!, /The fit found no significant absorption/);
        assert.match(el.querySelector('[data-slot="fit-logn"]')!.textContent!, /not detected/);
      } finally {
        pane.destroy();
      }
    });
  });

  it('an absent ion reads "< 10" in the expanded view, as on its panel', async () => {
    await withDom(async ({ document }) => {
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
      store.selectObject(CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!);
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const inner = pane as unknown as { spectra: IonSpectrum[]; zoomModal: IonZoomModal | null; openIonZoom(s: IonSpectrum): void };
      inner.spectra = [{ ...mgII(), logNTotal: -1.9, gasLogN: -1.9, components: [] }];
      try {
        inner.openIonZoom(inner.spectra[0]);
        await tick(200);
        const el = (inner.zoomModal as unknown as { el: HTMLElement }).el;
        assert.match(el.querySelector('[data-slot="gas-logn"]')!.textContent!, /< 10$/);
        assert.doesNotMatch(el.textContent!, /-1\.90|0\.00Total/);
        el.querySelector<HTMLButtonElement>('[data-action="refit-voigt"]')!.click();
        await tick();
        assert.match(el.textContent!, /Refit failed: server not reachable/);
      } finally {
        pane.destroy();
      }
    });
  });

  it('a failed refit says so and keeps the catalogue fit', async () => {
    await withDom(async ({ document }) => {
      globalThis.fetch = (async () => Response.json({ error: 'fit diverged' }, { status: 400 })) as typeof fetch;
      store.selectObject(CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!);
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const inner = pane as unknown as { spectra: IonSpectrum[]; zoomModal: IonZoomModal | null; openIonZoom(s: IonSpectrum): void };
      inner.spectra = [mgII()];
      try {
        inner.openIonZoom(inner.spectra[0]);
        await tick(200);
        const el = (inner.zoomModal as unknown as { el: HTMLElement }).el;
        el.querySelector<HTMLButtonElement>('[data-action="refit-voigt"]')!.click();
        await tick();
        assert.match(el.textContent!, /Refit failed: fit diverged/);
        assert.match(el.querySelector('tr[data-comp-idx="0"]')!.textContent!, /15\.54/);
      } finally {
        pane.destroy();
      }
    });
  });
});
