import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { fetchCellAttribution } from '../api/coreClient';
import { CellContribution } from '../components/spectra/CellContribution';
import { SpectraPane } from '../components/SpectraPane';
import {
  CELL_CSV_HEADERS,
  cellCsvRows,
  cellDataUnavailableReason,
  cellRampColor,
  parseCellAttribution,
  pathFraction,
  topShare,
  windowFromComponent,
  type AttributedCell,
  type CellAttribution,
} from '../lib/cellContribution';
import { store } from '../state/store';
import { velocityBrushStore } from '../state/velocityBrushStore';
import { withDom } from '../test/domHarness';
import type { IonSpectrum } from '../types';

const wire = {
  ion: 'OVI',
  v_lo_kms: -60,
  v_hi_kms: 60,
  velocity_kms: [-60, 0, 60],
  tau: [0.1, 2, 0.1],
  tau_total: 2.2,
  num_contributing: 90,
  cells: [
    { cell_index: 7, s_kpc: 40, v_los_kms: -5, log_t: 5.5, log_nh: -4, log_z: -0.5, tau_sum: 1.5, fraction: 0.68, profile: [0.05, 1.4, 0.05] },
    { cell_index: 9, s_kpc: 120, v_los_kms: 10, log_t: 4.2, log_nh: -2.5, log_z: -0.2, tau_sum: 0.7, fraction: 0.32, profile: [0.05, 0.6, 0.05] },
  ],
};

function parsed(): CellAttribution {
  const a = parseCellAttribution(wire, 200);
  assert.ok(a);
  return a;
}

describe('cell contribution helpers', () => {
  it('parses the backend attribution contract and drops malformed cells', () => {
    const a = parsed();
    assert.equal(a.cells.length, 2);
    assert.equal(a.cells[0].cellIndex, 7);
    assert.deepEqual(a.cells[0].profile, [0.05, 1.4, 0.05]);
    assert.equal(a.numContributing, 90);
    assert.equal(parseCellAttribution(null, 1), null);
    const bad = parseCellAttribution({ ...wire, cells: [{ s_kpc: 'x' }, wire.cells[0]] }, 1);
    assert.equal(bad?.cells.length, 1);
  });

  it('computes shares, path fraction, component windows and CSV rows', () => {
    const a = parsed();
    assert.ok(Math.abs(topShare(a.cells, 1) - 0.68) < 1e-12);
    assert.equal(pathFraction(50, 200), 0.25);
    assert.equal(pathFraction(500, 200), 1);
    assert.deepEqual(windowFromComponent(20, 15), [-10, 50]);
    assert.deepEqual(windowFromComponent(0, 1), [-10, 10]);
    const rows = cellCsvRows(a.cells);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].length, CELL_CSV_HEADERS.length);
    assert.equal(rows[0][0], 7);
  });

  it('names why a ray has no cell data', () => {
    const base = { source: 'rust-local', serverSource: 'hosted_option_b', serverSynthetic: false, isCompound: false, isLocalSnapshot: false, hasCastParams: true };
    assert.equal(cellDataUnavailableReason(base), null);
    assert.equal(cellDataUnavailableReason({ ...base, isLocalSnapshot: true, serverSource: 'rust-loaded' }), null);
    assert.match(cellDataUnavailableReason({ ...base, serverSynthetic: true }) ?? '', /stand-in/);
    assert.match(cellDataUnavailableReason({ ...base, source: 'synthetic' }) ?? '', /preview/);
    assert.match(cellDataUnavailableReason({ ...base, source: 'hf-cloud' }) ?? '', /Precomputed/);
    assert.match(cellDataUnavailableReason({ ...base, isCompound: true }) ?? '', /Compound/);
    assert.ok(cellDataUnavailableReason({ ...base, serverSource: 'rust-object-local' }));
  });

  it('normalizes inverted ranges, clamps negative/out-of-range fields, drops length mismatches, and guards non-finite math', () => {
    const weird = parseCellAttribution(
      {
        v_lo_kms: 80,
        v_hi_kms: -40,
        velocity_kms: [-40, Number.NaN, 80],
        tau: [-1, 0.5, Number.POSITIVE_INFINITY],
        tau_total: -3,
        num_contributing: -10,
        cells: [
          null,
          'bad',
          {
            cell_index: -5,
            s_kpc: -12,
            v_los_kms: Number.NaN,
            log_t: Number.POSITIVE_INFINITY,
            log_nh: -3.5,
            log_z: -0.5,
            tau_sum: -2,
            fraction: 1.4,
            profile: [-0.2, 0.4, 0.6],
          },
          {
            cell_index: 2.5,
            s_kpc: 50,
            v_los_kms: 10,
            tau_sum: 0.3,
            fraction: -0.25,
            profile: [0.1, 0.2], // mismatched length vs velocity_kms (3)
          },
          {
            s_kpc: Number.NaN,
            fraction: 0.2,
          },
        ],
      },
      Number.NaN,
    );
    assert.ok(weird);
    assert.equal(weird.vLoKms, -40);
    assert.equal(weird.vHiKms, 80);
    assert.equal(weird.tauTotal, 0);
    assert.equal(weird.rayLengthKpc, 0);
    assert.deepEqual(weird.velocityKms, [-40, 0, 80]);
    assert.deepEqual(weird.tau, [0, 0.5, 0]);
    assert.equal(weird.cells.length, 2);
    assert.equal(weird.numContributing, 2);
    assert.equal(weird.cells[0].cellIndex, -1);
    assert.equal(weird.cells[0].sKpc, 0);
    assert.equal(weird.cells[0].vLosKms, 0);
    assert.ok(Number.isNaN(weird.cells[0].logT));
    assert.equal(weird.cells[0].tauSum, 0);
    assert.equal(weird.cells[0].fraction, 1);
    assert.deepEqual(weird.cells[0].profile, [0, 0.4, 0.6]);
    assert.equal(weird.cells[1].cellIndex, -1);
    assert.equal(weird.cells[1].fraction, 0);
    assert.deepEqual(weird.cells[1].profile, []);

    const tauMismatch = parseCellAttribution({ ...wire, tau: [0.1, 0.2] }, 200);
    assert.ok(tauMismatch);
    assert.deepEqual(tauMismatch.tau, []);

    assert.equal(parseCellAttribution({ ...wire, v_lo_kms: Number.NaN }, 200), null);
    assert.equal(parseCellAttribution({ ...wire, cells: 'not-an-array' }, 200), null);

    // topShare guards empty, non-positive/NaN n, negative/NaN/Inf fractions, and clamps <= 1
    assert.equal(topShare([], 5), 0);
    const badCells: AttributedCell[] = [
      { cellIndex: 0, sKpc: 0, vLosKms: 0, logT: 5, logNh: -3, logZ: 0, tauSum: 1, fraction: Number.NaN, profile: [] },
      { cellIndex: 1, sKpc: 1, vLosKms: 0, logT: 5, logNh: -3, logZ: 0, tauSum: 1, fraction: 0.7, profile: [] },
      { cellIndex: 2, sKpc: 2, vLosKms: 0, logT: 5, logNh: -3, logZ: 0, tauSum: 1, fraction: -0.2, profile: [] },
      { cellIndex: 3, sKpc: 3, vLosKms: 0, logT: 5, logNh: -3, logZ: 0, tauSum: 1, fraction: 0.8, profile: [] },
    ];
    assert.equal(topShare(badCells, Number.NaN), 0);
    assert.equal(topShare(badCells, 0), 0);
    assert.equal(topShare(badCells, -2), 0);
    assert.equal(topShare(badCells, 1.9), 0);
    assert.equal(topShare(badCells, 2), 0.7);
    assert.equal(topShare(badCells, 4), 1);

    // pathFraction guards negative/zero/NaN/Inf rayLengthKpc and sKpc
    assert.equal(pathFraction(50, 0), 0.5);
    assert.equal(pathFraction(50, -200), 0.5);
    assert.equal(pathFraction(50, Number.NaN), 0.5);
    assert.equal(pathFraction(50, Number.POSITIVE_INFINITY), 0.5);
    assert.equal(pathFraction(Number.NaN, 200), 0.5);
    assert.equal(pathFraction(-10, 200), 0);
    assert.equal(pathFraction(Number.POSITIVE_INFINITY, 200), 1);

    // cellRampColor guards non-finite values
    assert.equal(cellRampColor(Number.NaN, 'logT'), 'rgb(128,128,128)');
    assert.equal(cellRampColor(Number.POSITIVE_INFINITY, 'logNh'), 'rgb(128,128,128)');

    // windowFromComponent guards non-finite v, non-finite b, and finite overflow
    assert.equal(windowFromComponent(Number.NaN, 10), null);
    assert.deepEqual(windowFromComponent(5, Number.NaN), [-5, 15]);
    assert.deepEqual(windowFromComponent(5, -20), [-35, 45]);
    assert.equal(windowFromComponent(0, 1e308), null);

    // cellCsvRows never emits NaN or Infinity strings
    const badCsv = cellCsvRows([
      {
        cellIndex: Number.NaN,
        sKpc: Number.POSITIVE_INFINITY,
        vLosKms: Number.NEGATIVE_INFINITY,
        logT: Number.NaN,
        logNh: Number.POSITIVE_INFINITY,
        logZ: Number.NEGATIVE_INFINITY,
        tauSum: Number.NaN,
        fraction: Number.POSITIVE_INFINITY,
        profile: [],
      },
    ]);
    assert.deepEqual(badCsv, [[-1, '', '', '', '', '', '', '']]);
  });
});

describe('fetchCellAttribution', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function params(over: Record<string, unknown> = {}) {
    const st = store.get();
    return {
      engineMode: 'rust-local' as const,
      object: st.activeObject,
      ray: st.ray,
      controls: st.spectraControls,
      ion: 'OVI',
      vLoKms: -60,
      vHiKms: 60,
      ...over,
    };
  }

  it('asks /api/ray/cast for profiles, caches per window and aborts on signal', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ synthetic: false, attribution: wire }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const a = await fetchCellAttribution(params({ vLoKms: -41, vHiKms: 37 }));
    assert.equal(a.cells.length, 2);
    assert.ok(a.rayLengthKpc > 0);
    assert.ok(calls[0].url.endsWith('/api/ray/cast'));
    assert.deepEqual(calls[0].body.attribution, { ion: 'OVI', v_lo_kms: -41, v_hi_kms: 37, cell_profiles: true });
    assert.equal(calls[0].body.include_flux_lsf, false);
    await fetchCellAttribution(params({ vLoKms: -41, vHiKms: 37 }));
    assert.equal(calls.length, 1, 'same ray, ion and window is served from the cache');
    await fetchCellAttribution(params({ vLoKms: -42, vHiKms: 37 }));
    assert.equal(calls.length, 2);

    globalThis.fetch = ((_u: string, init: RequestInit) =>
      new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
      })) as typeof fetch;
    const ctrl = new AbortController();
    const pending = fetchCellAttribution(params({ vLoKms: -11, vHiKms: 12, signal: ctrl.signal }));
    ctrl.abort();
    await assert.rejects(pending);
  });

  it('refuses a stand-in response as cell data', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ synthetic: true, attribution: wire }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    await assert.rejects(fetchCellAttribution(params({ vLoKms: -5, vHiKms: 5 })), /Not simulation cells/);
  });

  it('uses the hosted endpoint for hosted objects', async () => {
    let url = '';
    globalThis.fetch = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ synthetic: false, source: 'hosted_option_b', attribution: wire }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const obj = { ...store.get().activeObject, id: 'cgm-hosted-test', hdf5Path: undefined };
    await fetchCellAttribution(params({ engineMode: 'hosted', object: obj, vLoKms: -7, vHiKms: 7 }));
    assert.ok(url.endsWith('/api/hosted/raycast'));
  });
});

describe('CellContribution view', () => {
  it('renders bars and rows, links hover, exports CSV and handles keys', async () => {
    await withDom(async ({ document }) => {
      const hovered: Array<number | null> = [];
      const view = new CellContribution({ onHover: (c) => hovered.push(c ? c.cellIndex : null) });
      document.body.appendChild(view.el);
      assert.equal(view.el.hidden, true);
      view.setState({ kind: 'ready', key: 'k1', ionLabel: 'O VI 1032', load: async () => parsed() });
      assert.ok(view.el.textContent?.includes('Tracing cells'));
      await new Promise((r) => setTimeout(r, 0));
      const bars = view.el.querySelectorAll<HTMLElement>('.spectra-cells-bar');
      const rows = view.el.querySelectorAll<HTMLElement>('tbody tr');
      assert.equal(bars.length, 2);
      assert.equal(rows.length, 2);
      assert.ok(view.el.textContent?.includes('2 of 90 cells'));
      assert.ok(bars[0].getAttribute('data-tip-title')?.includes('68%'));
      assert.ok(bars[0].getAttribute('data-tip')?.includes('log T 5.50'));
      assert.ok(!view.el.textContent?.match(/[|\u00b7\u2022]/), 'no pipe or dot separators');
      assert.ok(!view.el.querySelector('[title]'), 'tooltips go through data-tip only');
      // exactly one tab stop per group
      assert.equal(view.el.querySelectorAll('.spectra-cells-bar[tabindex="0"]').length, 1);

      rows[1].dispatchEvent(new Event('pointerenter'));
      assert.deepEqual(hovered, [9]);
      assert.ok(view.el.querySelector('.spectra-cells-bar.is-hover'));
      bars[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      assert.equal(bars[1].tabIndex, 0);
      bars[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(hovered[hovered.length - 1], null);

      // colour switch re-renders with the same data
      view.el.querySelector<HTMLElement>('[data-color-by="logNh"]')!.click();
      assert.equal(view.el.querySelector('[data-color-by="logNh"]')!.getAttribute('aria-pressed'), 'true');
      assert.equal(view.el.querySelectorAll('.spectra-cells-bar').length, 2);

      // an unchanged key keeps the data and does not request again
      let loads = 0;
      view.setState({ kind: 'ready', key: 'k1', ionLabel: 'O VI 1032', load: async () => (loads++, parsed()) });
      assert.equal(loads, 0);

      view.setState({ kind: 'unavailable', reason: 'Procedural stand-in, not simulation cells', provenance: 'Procedural object model (not simulation data)' });
      assert.ok(view.el.textContent?.includes('Cell data unavailable'));
      assert.ok(view.el.textContent?.includes('Procedural object model'));
      assert.equal(view.el.querySelector('.spectra-cells-bar'), null);
      view.setState({ kind: 'hidden' });
      assert.equal(view.el.hidden, true);
      view.destroy();
    });
  });

  it('shows an error with retry and ignores a superseded request', async () => {
    await withDom(async ({ document }) => {
      const view = new CellContribution({ onHover: () => {} });
      document.body.appendChild(view.el);
      let n = 0;
      view.setState({ kind: 'ready', key: 'a', ionLabel: 'H I', load: async () => { if (n++ === 0) throw new Error('HTTP 500'); return parsed(); } });
      await new Promise((r) => setTimeout(r, 0));
      assert.ok(view.el.textContent?.includes('Could not trace cells: HTTP 500'));
      view.el.querySelector<HTMLElement>('[data-action="cells-retry"]')!.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(view.el.querySelectorAll('.spectra-cells-bar').length, 2);

      let signalA: AbortSignal | null = null;
      view.setState({ kind: 'ready', key: 'b', ionLabel: 'H I', load: (s) => { signalA = s; return new Promise(() => {}); } });
      view.setState({ kind: 'ready', key: 'c', ionLabel: 'H I', load: async () => parsed() });
      assert.equal((signalA as AbortSignal | null)?.aborted, true);
      view.destroy();
    });
  });
});

function spec(): IonSpectrum {
  const n = 41;
  const velocity = new Float32Array(n).map((_, i) => -200 + i * 10);
  const flux = new Float32Array(n).fill(1);
  return {
    ionId: 'OVI_1032', label: 'O VI 1032', wavelengthA: 1031.926, band: 'UV', velocity,
    intrinsic: flux, voigtFit: new Float32Array(flux), noisy: new Float32Array(flux),
    logNTotal: 14.2, ewMilliA: 120, components: [],
  };
}

describe('Spectra pane cell contribution', () => {
  it('says why cells are unavailable for an imported spectrum, then clears with the brush', async () => {
    await withDom(async ({ document }) => {
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      try {
        pane.loadImportedSpectrumTable({ filename: 'x.csv', rowCount: 41 } as never, spec());
        const view = pane.el.querySelector<HTMLElement>('[data-slot="cell-contribution"]')!;
        assert.ok(view, 'view is mounted under the canvas');
        assert.equal(view.hidden, true);
        velocityBrushStore.setVelocityWindow(-50, 50, { ionLabel: 'O VI 1032' });
        assert.equal(view.hidden, false);
        assert.ok(view.textContent?.includes('Cell data unavailable'));
        velocityBrushStore.clear();
        assert.equal(view.hidden, true);
        await new Promise((r) => setTimeout(r, 30));
      } finally {
        velocityBrushStore.clear();
        pane.destroy();
      }
    });
  });

  it('traces a brushed window on real cells and marks the hovered cell on the 3D ray', async () => {
    await withDom(async ({ document, window }) => {
      const realFetch = globalThis.fetch;
      const bodies: any[] = [];
      globalThis.fetch = (async (u: string, init: RequestInit) => {
        // The selection store also posts its own evaluation requests; answer only the ray cast.
        if (!/ray\/cast|hosted\/raycast/.test(String(u))) return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
        bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ synthetic: false, source: 'hosted_option_b', attribution: wire }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const events: any[] = [];
      const onHi = ((e: CustomEvent) => events.push(e.detail)) as unknown as EventListener;
      const target = window as unknown as EventTarget;
      target.addEventListener('cgs:highlight-velocity', onHi);
      try {
        const st = store.get();
        pane.loadImportedSpectrumTable({ filename: 'x.csv', rowCount: 41 } as never, spec());
        const p = pane as any;
        // State a successful hosted Option B cast leaves behind.
        p.lastSource = 'rust-local';
        p.lastServerSource = 'hosted_option_b';
        p.lastServerSynthetic = false;
        p.lastCastParams = { engineMode: 'hosted', object: { ...st.activeObject, hdf5Path: undefined }, ray: st.ray, controls: st.spectraControls, model: 'c17-fg11', bypassLsf: false, zObs: 0 };
        velocityBrushStore.setVelocityWindow(-60, 60, { ionLabel: 'O VI 1032' });
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(bodies.length, 1);
        assert.equal(bodies[0].attribution.ion, 'OVI');
        const view = pane.el.querySelector<HTMLElement>('[data-slot="cell-contribution"]')!;
        const rows = view.querySelectorAll<HTMLElement>('tbody tr');
        assert.equal(rows.length, 2);
        rows[1].dispatchEvent(new Event('pointerenter'));
        const hi = events.filter((d) => d.active === true).pop();
        assert.ok(hi, 'hover dispatches a 3D highlight');
        assert.ok(Math.abs(hi.t - 120 / bodies[0].ray.length_kpc) < 1e-9);
        assert.equal(hi.v_kms, 10);
        assert.equal(p.cellFootprint.profile.length, 3);
        rows[1].dispatchEvent(new Event('pointerleave', { bubbles: true }));
        view.dispatchEvent(new Event('pointerleave'));
        assert.equal(p.cellFootprint, null);
      } finally {
        target.removeEventListener('cgs:highlight-velocity', onHi);
        velocityBrushStore.clear();
        pane.destroy();
        globalThis.fetch = realFetch;
      }
    });
  });
});
