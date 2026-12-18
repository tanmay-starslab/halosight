import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded } from '../../data/catalog';
import { withDom } from '../../test/domHarness';
import { store } from '../../state/store';
import { workspaceRouter } from '../../state/workspaceRouter';
import { ScaleRail } from '../ScaleRail';

async function mount(run: (ctx: { rail: ScaleRail; list: HTMLElement; browse: HTMLButtonElement; key: (k: string) => void }) => Promise<void>) {
  await ensureFullCatalogLoaded();
  await withDom(async ({ window, document }) => {
    workspaceRouter.setActive('cgm', { updateUrl: false });
    store.patch({ activeScale: 'CGM', railCollapsed: false, suiteFilter: 'ALL', searchQuery: '', sortBy: 'default' });
    localStorage.clear();
    const rail = new ScaleRail({});
    document.body.appendChild(rail.el);
    const list = rail.el.querySelector<HTMLElement>('[data-slot="object-list"]')!;
    const browse = rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-browse"]')!;
    const key = (k: string) =>
      (document.activeElement as HTMLElement).dispatchEvent(
        new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event,
      );
    try {
      await run({ rail, list, browse, key });
    } finally {
      rail.destroy();
    }
  });
}
const rows = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLElement>('[role="option"]'));

describe('Browse list windowing', () => {
  it('a far-down active object keeps its tab-stop row rendered when Browse opens at the top', async () => {
    await mount(async ({ list, browse }) => {
      const far = 300;
      store.selectObject(CATALOG_OBJECTS.filter((o) => o.scale === 'CGM')[300]);
      browse.click();
      const stop = rows(list).filter((o) => o.tabIndex === 0);
      assert.equal(stop.length, 1, `one tab stop (far=${far})`);
      assert.ok(Number(stop[0].getAttribute('aria-posinset')) > 200, 'row far below the window exists');
    });
  });

  it('renders a window of rows, not all 507, and keeps the full count and set size', async () => {
    await mount(async ({ list, browse, rail }) => {
      browse.click();
      const r = rows(list);
      assert.ok(r.length > 5 && r.length < 60, `rendered ${r.length} rows`);
      assert.equal(r[0].getAttribute('aria-setsize'), '507');
      assert.equal(r[0].getAttribute('aria-posinset'), '1');
      assert.equal(list.firstElementChild?.getAttribute('role'), 'presentation');
      assert.match(rail.el.querySelector('[data-slot="object-count"]')!.textContent ?? '', /507/);
      assert.ok(parseInt((list.firstElementChild as HTMLElement).style.height, 10) > 507 * 40, 'sizer keeps the full scroll height');
    });
  });

  it('creates later rows on scroll and drops rows that leave the window', async () => {
    await mount(async ({ list, browse }) => {
      browse.click();
      const early = rows(list).find((o) => o.getAttribute('aria-posinset') === '4')!;
      // happy-dom does no layout and clamps scrollTop to 0, so give the list a plain settable property.
      Object.defineProperty(list, 'scrollTop', { value: 15000, writable: true, configurable: true });
      list.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 40));
      const r = rows(list);
      assert.ok(r.length < 60);
      assert.ok(r.some((o) => Number(o.getAttribute('aria-posinset')) > 200), 'window moved down');
      assert.ok(!early.isConnected, 'a row that left the window is removed');
      assert.equal(r.filter((o) => o.tabIndex === 0).length, 1, 'the tab stop row stays rendered');
    });
  });

  it('Home and End reach rows that were never rendered and keep exactly one tab stop', async () => {
    await mount(async ({ list, browse, key }) => {
      Object.defineProperty(list, 'scrollTop', { value: 0, writable: true, configurable: true });
      browse.click();
      rows(list)[0].focus();
      key('End');
      assert.ok(list.scrollTop > 1000, 'End scrolls the list to the bottom');
      const focused = document.activeElement as HTMLElement;
      assert.equal(focused.getAttribute('aria-posinset'), '507');
      assert.equal(store.get().activeObject.id, focused.dataset.objectId);
      assert.equal(rows(list).filter((o) => o.tabIndex === 0).length, 1);
      key('ArrowUp');
      assert.equal((document.activeElement as HTMLElement).getAttribute('aria-posinset'), '506');
      key('Home');
      assert.equal((document.activeElement as HTMLElement).getAttribute('aria-posinset'), '1');
      assert.equal(list.scrollTop, 0, 'Home scrolls back to the top');
    });
  });

  it('search rebuilds the window with the filtered count and an empty result shows no rows', async () => {
    await mount(async ({ list, browse }) => {
      browse.click();
      store.patch({ searchQuery: 'zzznonexistentobject999' });
      assert.equal(rows(list).length, 0);
      assert.match(list.textContent ?? '', /No matching objects/);
      store.patch({ searchQuery: '' });
      assert.ok(rows(list).length > 5);
      assert.equal(rows(list)[0].getAttribute('aria-setsize'), '507');
    });
  });

  it('re-measures row height when UI density changes and rebuilds rows and spacer to match', async () => {
    // happy-dom has no layout: the fake ruler reports a height from the root density, like the real CSS does.
    const g = globalThis as unknown as { ResizeObserver?: unknown };
    const prevRO = g.ResizeObserver;
    const watchers: Array<() => void> = [];
    let restore = () => {};
    try {
      await mount(async ({ list, browse }) => {
        g.ResizeObserver = class {
          constructor(cb: () => void) {
            watchers.push(cb);
          }
          observe() {}
          disconnect() {}
        };
        const hFor = () => (document.documentElement.dataset.density === 'compact' ? 40 : 60);
        const proto = (document.defaultView as unknown as { HTMLElement: { prototype: { getBoundingClientRect: () => unknown } } }).HTMLElement.prototype;
        const prevRect = proto.getBoundingClientRect;
        restore = () => {
          proto.getBoundingClientRect = prevRect;
        };
        proto.getBoundingClientRect = () => ({ height: hFor() });
        browse.click();
        const sizer = list.firstElementChild as HTMLElement;
        const check = (h: number) => {
          const r = rows(list);
          assert.ok(r.length > 5);
          for (const el of r) {
            assert.equal(el.style.height, `${h}px`);
            assert.equal(parseInt(el.style.top, 10), (Number(el.dataset.idx)) * (h + 2));
          }
          assert.equal(parseInt(sizer.style.height, 10), 507 * (h + 2) - 2);
        };
        check(60);
        document.documentElement.dataset.density = 'compact';
        watchers.forEach((w) => w());
        check(40);
        document.documentElement.dataset.density = 'standard';
        watchers.forEach((w) => w());
        check(60);
        delete document.documentElement.dataset.density;
      });
    } finally {
      restore();
      g.ResizeObserver = prevRO;
    }
  });
});
