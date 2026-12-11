import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { waitFor } from '../../test/toolkitModalProUx';
import { IfuViewerModal, PPV_LINES, REST_LINE_MARKERS, syntheticIfuFovSpaxels } from '../IfuViewerModal';

const INSTRUMENTS = [
  { id: 'nirspec', display_name: 'JWST NIRSpec IFU', resolving_power: 2700, spaxel_arcsec: 0.1, psf_fwhm_arcsec: 0.15, fov_arcsec: 3.0, default_line_name: 'Halpha', reference: 'JDox' },
];

/** Opens the real viewer with the instrument list stubbed and records every /api/ifu/load body. */
async function withIfu(fn: (modal: IfuViewerModal, loads: Record<string, unknown>[], root: HTMLElement) => Promise<void>): Promise<void> {
  const loads: Record<string, unknown>[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/api/science/synthetic-ifu/instruments')) {
      return new Response(JSON.stringify({ instruments: INSTRUMENTS }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.endsWith('/api/ifu/load')) loads.push(JSON.parse(String(init?.body)));
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  try {
    await withDom(async ({ document }) => {
      const modal = new IfuViewerModal();
      document.body.appendChild(modal.el);
      await modal.open();
      try {
        await waitFor(() => modal.el.querySelectorAll<HTMLSelectElement>('[data-ifu-instrument] option').length > 0, 'instrument list');
        loads.length = 0; // drop the demo cube load made on open
        await fn(modal, loads, modal.el);
      } finally {
        modal.close();
      }
    });
  } finally {
    globalThis.fetch = orig;
  }
}

describe('IFU viewer synthetic instrument mode (87C)', () => {
  it('derives the field from the instrument field and spaxel scale, clamped to 4..64', () => {
    assert.equal(syntheticIfuFovSpaxels(3.0, 0.1), 30); // NIRSpec 3" / 0.1"
    assert.equal(syntheticIfuFovSpaxels(180, 30), 6); // XRISM 6x6 array
    assert.equal(syntheticIfuFovSpaxels(60, 0.2), 64); // MUSE 300 spaxels -> 64 cut-out
    assert.equal(syntheticIfuFovSpaxels(0.5, 0.2), 4);
  });

  it('lives inside the existing viewer: the instrument select fills from the API and Observe posts a synthetic cube to /api/ifu/load', async () => {
    await withIfu(async (_modal, loads, root) => {
      const inst = root.querySelector<HTMLSelectElement>('[data-ifu-instrument]')!;
      assert.equal(inst.disabled, false);
      assert.equal(inst.value, 'nirspec');
      const fov = root.querySelector<HTMLSelectElement>('[data-ifu-fov]')!;
      assert.equal(fov.value, '30', 'NIRSpec 3 arcsec field at 0.1 arcsec spaxels');
      const observe = root.querySelector<HTMLElement>('[data-ifu-observe]')!;
      assert.equal(observe.hasAttribute('title'), false, 'one tooltip system: no native title');
      assert.ok(observe.getAttribute('data-tooltip'));
      observe.click();
      await waitFor(() => loads.length === 1, 'synthetic load');
      assert.equal((loads[0].synthetic as { instrument: string }).instrument, 'nirspec');
      assert.equal((loads[0].synthetic as { nx: number }).nx, 30);
      assert.equal(loads[0].ppv, undefined);
    });
  });

  it('simulation PPV cubes share the viewer: one source select, single-transition lines only', async () => {
    const ids = PPV_LINES.map(([id]) => id);
    for (const doublet of ['OVI_1032', 'CIV_1548', 'MgII_2798', 'OII_3727', 'OVIII_18.97']) {
      assert.ok(!ids.includes(doublet), doublet);
    }
    assert.ok(ids.includes('Ha_6563'));
    await withIfu(async (_modal, loads, root) => {
      const source = root.querySelector<HTMLSelectElement>('[data-ifu-source]')!;
      assert.deepEqual(Array.from(source.options).map((o) => o.value), ['disk', ...ids], 'one source select lists the analytic disk and every PPV line');
      source.value = 'Ha_6563';
      source.dispatchEvent(new Event('change', { bubbles: true }));
      assert.equal(root.querySelector<HTMLElement>('[data-ifu-fov]')!.style.display, 'none', 'field does not apply to a simulation cube');
      root.querySelector<HTMLElement>('[data-ifu-observe]')!.click();
      await waitFor(() => loads.length === 1, 'ppv load');
      assert.deepEqual(loads[0].ppv, { line: 'Ha_6563', instrument: 'nirspec' });
      assert.equal(loads[0].synthetic, undefined);
    });
  });

  it('rest-line markers are vacuum wavelengths (NIST ASD), matching the vacuum viewer axis', () => {
    const want: Record<string, number> = { ha: 6564.6, oiii: 5008.24, nii: 6585.27, lya: 1215.67 };
    for (const m of REST_LINE_MARKERS) assert.ok(Math.abs(m.wavelengthA - want[m.id]) < 0.02, m.id);
  });
});
