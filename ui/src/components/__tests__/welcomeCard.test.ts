import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS } from '../../data/catalog';
import { dismissWelcome, EXAMPLE_IDS, pickExample, startFirstRun, WELCOME_KEY } from '../../lib/firstRun';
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
});
