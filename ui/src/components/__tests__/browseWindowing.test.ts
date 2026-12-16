import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ensureFullCatalogLoaded } from '../../data/catalog';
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
      assert.ok(r.some((o) => o.tabIndex === 0 && o.getAttribute('aria-posinset') === '1'), 'the tab stop row stays rendered');
    });
  });

  it('Home and End reach rows that were never rendered and keep exactly one tab stop', async () => {
    await mount(async ({ list, browse, key }) => {
      browse.click();
      rows(list)[0].focus();
      key('End');
      const focused = document.activeElement as HTMLElement;
      assert.equal(focused.getAttribute('aria-posinset'), '507');
      assert.equal(store.get().activeObject.id, focused.dataset.objectId);
      assert.equal(rows(list).filter((o) => o.tabIndex === 0).length, 1);
      key('ArrowUp');
      assert.equal((document.activeElement as HTMLElement).getAttribute('aria-posinset'), '506');
      key('Home');
      assert.equal((document.activeElement as HTMLElement).getAttribute('aria-posinset'), '1');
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
});
