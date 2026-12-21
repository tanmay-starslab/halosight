import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS } from '../../data/catalog';
import { dismissWelcome, EXAMPLE_IDS, pickExample, startFirstRun, WELCOME_KEY } from '../../lib/firstRun';
import { MAPS2D_PREFS_KEY } from '../../lib/maps2dControls';
import { withDom } from '../../test/domHarness';
import { RAIL_RECENT_KEY } from '../../state/railSections';
import { store } from '../../state/store';
import { FitsWorkspace } from '../FitsWorkspace';
import { WelcomeCard } from '../WelcomeCard';

const noop = () => {};

describe('first-run welcome', () => {
  it('shows on a fresh profile, once, and a returning user with Recent never sees it', async () => {
    await withDom(async () => {
      localStorage.clear();
      assert.equal(startFirstRun(), true);
      dismissWelcome();
      assert.equal(startFirstRun(), false, 'dismissal is remembered');
      localStorage.clear();
      localStorage.setItem(RAIL_RECENT_KEY, JSON.stringify([{ id: 'cgm-488530', name: 'n', suite: 's', scale: 'CGM' }]));
      assert.equal(startFirstRun(), false);
      assert.equal(localStorage.getItem(WELCOME_KEY), 'dismissed', 'returning users are recorded as dismissed');
    });
  });

  it('has three plain actions with the right callbacks and dismisses on use', async () => {
    await withDom(async ({ document }) => {
      localStorage.clear();
      const hits: string[] = [];
      for (const id of ['open-galaxy', 'load-file', 'try-example']) {
        localStorage.clear();
        const card = new WelcomeCard({
          onOpenGalaxy: () => hits.push('open-galaxy'),
          onLoadFile: () => hits.push('load-file'),
          onTryExample: () => hits.push('try-example'),
        });
        document.body.appendChild(card.el);
        assert.equal(card.el.querySelectorAll('.welcome-action').length, 3);
        card.el.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!.click();
        assert.ok(!card.el.isConnected, 'card goes away');
        assert.equal(localStorage.getItem(WELCOME_KEY), 'dismissed');
      }
      assert.deepEqual(hits, ['open-galaxy', 'load-file', 'try-example']);
    });
  });

  it('Dismiss, Escape, and opening another object all remove the card and remember it', async () => {
    await withDom(async ({ document, window }) => {
      const make = () => {
        localStorage.clear();
        const c = new WelcomeCard({ onOpenGalaxy: noop, onLoadFile: noop, onTryExample: noop });
        document.body.appendChild(c.el);
        return c;
      };
      let c = make();
      c.el.querySelector<HTMLButtonElement>('[data-action="dismiss"]')!.click();
      assert.ok(!c.el.isConnected && localStorage.getItem(WELCOME_KEY) === 'dismissed');
      c = make();
      c.el.querySelector<HTMLElement>('.welcome-action')!.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event,
      );
      assert.ok(!c.el.isConnected);
      c = make();
      const other = CATALOG_OBJECTS.find((o) => o.id !== store.get().activeObject.id)!;
      store.selectObject(other);
      assert.ok(!c.el.isConnected, 'opening an object dismisses');
      assert.equal(localStorage.getItem(WELCOME_KEY), 'dismissed');
    });
  });

  it('pickExample returns a hosted benchmark that is not the open one, and nothing when none is left', () => {
    const open = pickExample('cgm-488530');
    assert.ok(open && open.id !== 'cgm-488530' && (EXAMPLE_IDS as readonly string[]).includes(open.id));
    assert.equal(pickExample('x', []), undefined);
    assert.equal(pickExample('cgm-488530')?.id, 'icm-tngc_h14258311');
    assert.equal(pickExample('other')?.id, 'cgm-488530');
    assert.equal(pickExample('other', null as unknown as typeof CATALOG_OBJECTS), undefined);
    assert.equal(
      pickExample('cgm-488530', [
        null as unknown as (typeof CATALOG_OBJECTS)[number],
        CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!,
        undefined as unknown as (typeof CATALOG_OBJECTS)[number],
        CATALOG_OBJECTS.find((o) => o.id === 'icm-tngc_h14258311')!,
      ])?.id,
      'icm-tngc_h14258311',
    );
  });

  it('firstRun handles missing, null, throwing, and malformed localStorage safely', () => {
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const restore = (): void => {
      if (origDesc) {
        Object.defineProperty(globalThis, 'localStorage', origDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    };
    try {
      // Missing localStorage
      delete (globalThis as { localStorage?: unknown }).localStorage;
      assert.equal(startFirstRun(), true);
      assert.doesNotThrow(() => dismissWelcome());

      // Null localStorage
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: null });
      assert.equal(startFirstRun(), true);
      assert.doesNotThrow(() => dismissWelcome());

      // Storage object without getItem/setItem functions
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {} });
      assert.equal(startFirstRun(), true);
      assert.doesNotThrow(() => dismissWelcome());

      // Throwing localStorage getter
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError');
        },
      });
      assert.equal(startFirstRun(), true);
      assert.doesNotThrow(() => dismissWelcome());

      // Throwing getItem / setItem methods
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem() {
            throw new Error('SecurityError');
          },
          setItem() {
            throw new Error('QuotaExceededError');
          },
        },
      });
      assert.equal(startFirstRun(), true);
      assert.doesNotThrow(() => dismissWelcome());

      // Non-string return from buggy getItem shim
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem: (key: string) => (key === WELCOME_KEY ? undefined : null),
          setItem: () => {},
        },
      });
      assert.equal(startFirstRun(), true);
    } finally {
      restore();
    }
  });

  it('firstRun ignores corrupt WELCOME_KEY flags and heals them for returning users', async () => {
    await withDom(async () => {
      for (const bad of ['', '   ', 'false', '0', 'null', 'true', '1', '{bad-json']) {
        localStorage.clear();
        localStorage.setItem(WELCOME_KEY, bad);
        assert.equal(startFirstRun(), true, `fresh profile ignores corrupt flag ${JSON.stringify(bad)}`);
      }
      localStorage.clear();
      localStorage.setItem(WELCOME_KEY, 'corrupt');
      localStorage.setItem(RAIL_RECENT_KEY, JSON.stringify([{ id: 'cgm-488530', name: 'n', suite: 's', scale: 'CGM' }]));
      assert.equal(startFirstRun(), false);
      assert.equal(localStorage.getItem(WELCOME_KEY), 'dismissed', 'returning user heals corrupt flag');
    });
  });

  it('copy has no dot or pipe separators and no emoji', async () => {
    await withDom(async () => {
      const text = new WelcomeCard({ onOpenGalaxy: noop, onLoadFile: noop, onTryExample: noop }).el.textContent ?? '';
      assert.ok(!new RegExp(`[|${String.fromCharCode(0xb7, 0x2022)}]`).test(text));
    });
  });

  it('the 2D Maps empty state offers a hosted example, and hides the button when nothing can handle it', async () => {
    await withDom(async ({ document }) => {
      let hits = 0;
      const withCb = new FitsWorkspace({ onTryExample: () => (hits += 1) });
      document.body.appendChild(withCb.el);
      const btn = withCb.el.querySelector<HTMLButtonElement>('[data-action="empty-example"]')!;
      assert.equal(btn.hidden, false);
      btn.click();
      assert.equal(hits, 1);
      const without = new FitsWorkspace({});
      assert.equal(without.el.querySelector<HTMLButtonElement>('[data-action="empty-example"]')!.hidden, true);
      withCb.destroy?.();
      without.destroy?.();
    });
  });

  it('the 2D Maps empty state for hosted 488530 offers and triggers a hosted real-cell map instead of asking for local HDF5/FITS (#2939)', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const prevObject = store.get().activeObject;
      const seenBodies: Array<Record<string, unknown>> = [];
      const until = async (cond: () => boolean, ms = 4000): Promise<void> => {
        const t0 = Date.now();
        while (!cond() && Date.now() - t0 < ms) {
          await new Promise((r) => setTimeout(r, 10));
        }
        assert.ok(cond(), 'timed out waiting for hosted 2D map state');
      };
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/maps/limits')) {
          return new Response(
            JSON.stringify({
              max_pix: 2048,
              min_pix: 64,
              capabilities: { hosted_cells: true },
              hosted_cells: { max_pix: 4096, sync_max_download_bytes: 16e6, exact_budget_pixel_cells: 4e7 },
              particle_types: [
                { id: 'gas', label: 'Gas', available: true, count: 100, fields: [] },
                { id: 'star', label: 'Stars', available: true, count: 100, fields: ['mass'] },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/maps/hosted/preflight')) {
          return new Response(
            JSON.stringify({
              available: true,
              object_id: 'cgm-488530',
              bytes: 1024,
              cached: true,
              n_cells: 1000,
              fits_in_memory: true,
              route: 'cells',
              est_download_s: 0.1,
              est_render_s: 0.1,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/maps/render')) {
          const body = typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
          seenBodies.push(body);
          if (body.source !== 'hosted_cells') {
            return new Response(
              JSON.stringify({
                width: 4,
                height: 4,
                values: Array.from({ length: 16 }, () => 1),
                unit: 'M_sun/kpc^2',
                half_extent_kpc: 246.4,
                projection: 'ortho',
                snapshot_name: 'demo-cgm',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              width: 4,
              height: 4,
              values: Array.from({ length: 16 }, () => 1),
              unit: 'log10(cm^-2)',
              half_extent_kpc: 246.4,
              projection: 'ortho',
              provenance: {
                source: 'hosted_cells',
                object_id: 'cgm-488530',
                n_cells_in_view: 1000,
                pixel_kpc: 1.0,
                finer_than_cells: false,
                support_capped_cells: 0,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      localStorage.setItem(MAPS2D_PREFS_KEY, JSON.stringify({ particle: 'star', serverDemo: false }));
      const obj488530 = CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!;
      store.selectObject(obj488530);
      const fw = new FitsWorkspace({ onTryExample: noop });
      document.body.appendChild(fw.el);
      try {
        fw.setActive(true);
        const emptyState = fw.el.querySelector<HTMLElement>('[data-slot="fits-empty-state"]')!;
        const desc = fw.el.querySelector<HTMLElement>('[data-slot="fits-empty-desc"]')!;
        const hostedBtn = fw.el.querySelector<HTMLButtonElement>('[data-action="empty-hosted-cells"]')!;
        await until(() => !emptyState.hidden && !hostedBtn.hidden);
        assert.equal(hostedBtn.classList.contains('is-primary'), true);
        assert.doesNotMatch(desc.textContent ?? '', /needs a local HDF5 snapshot/i);
        assert.match(desc.textContent ?? '', /hosted real-cell/i);

        hostedBtn.click();
        await until(
          () =>
            seenBodies.some((b) => b.source === 'hosted_cells' && b.object_id === 'cgm-488530') &&
            Boolean(emptyState.hidden),
        );
        assert.equal(emptyState.hidden, true, 'loaded hosted real-cell map must clear the empty state');
      } finally {
        fw.destroy();
        store.selectObject(prevObject);
        globalThis.fetch = origFetch;
      }
    });
  });
});
