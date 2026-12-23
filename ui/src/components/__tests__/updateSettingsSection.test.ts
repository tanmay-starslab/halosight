import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { AUTO_CHECK_KEY, LAST_CHECK_KEY, SKIPPED_KEY } from '../../lib/autoUpdate';
import { publishUpdateStatus, setManualUpdateCheck } from '../../lib/updateBus';
import { UpdateSettingsSection } from '../UpdateSettingsSection';

const mount = (desktop: boolean, fn: (c: { host: HTMLElement; section: UpdateSettingsSection; closed: () => number }) => void) =>
  withDom(({ document, window }) => {
    localStorage.clear();
    if (desktop) (window as unknown as Record<string, unknown>).__TAURI__ = { core: { invoke: async () => null } };
    const host = document.createElement('div');
    document.body.append(host);
    let closed = 0;
    const section = new UpdateSettingsSection(host, () => void closed++);
    fn({ host, section, closed: () => closed });
    section.destroy();
    localStorage.clear();
  });
const act = (host: HTMLElement, name: string) => host.querySelector<HTMLButtonElement>(`[data-update-action="${name}"]`)!;
const status = (host: HTMLElement) => host.querySelector('[data-slot="update-status"]')!.textContent!;

describe('UpdateSettingsSection', () => {
  afterEach(() => {
    setManualUpdateCheck(null);
    publishUpdateStatus({ label: '', version: null });
  });

  it('Check now asks quietly and shows the answer inline', async () => {
    await mount(true, ({ host, closed }) => {
      const quiet: boolean[] = [];
      setManualUpdateCheck((q) => void quiet.push(q));
      assert.equal(status(host), 'Not checked yet');
      act(host, 'check').click();
      assert.deepEqual(quiet, [true]);
      publishUpdateStatus({ label: 'Up to date', version: null });
      assert.equal(status(host), 'Up to date');
      assert.equal(closed(), 0);
    });
  });

  it('an offer turns the button into View update, which closes Settings and opens the popover', async () => {
    await mount(true, ({ host, closed }) => {
      const quiet: boolean[] = [];
      setManualUpdateCheck((q) => void quiet.push(q));
      publishUpdateStatus({ label: 'Update available', version: '9.9.9' });
      assert.equal(status(host), 'Update available, version 9.9.9');
      assert.equal(act(host, 'check').textContent, 'View update');
      assert.doesNotMatch(host.textContent!, /install/i, 'never promises an install');
      act(host, 'check').click();
      assert.equal(closed(), 1);
      assert.deepEqual(quiet, [false]);
    });
  });

  it('shows the last check, and a damaged value as not checked', async () => {
    await mount(true, ({ host, section }) => {
      localStorage.setItem(LAST_CHECK_KEY, String(Date.UTC(2026, 11, 22, 12)));
      section.render();
      assert.match(status(host), /^Last checked Dec 2\d, 2026/);
      for (const bad of ['x', '-1', '1e99']) {
        localStorage.setItem(LAST_CHECK_KEY, bad);
        section.render();
        assert.equal(status(host), 'Not checked yet');
      }
    });
  });

  it('the switch is on by default and stores off; in a browser it is off and disabled', async () => {
    await mount(true, ({ host }) => {
      const sw = act(host, 'auto');
      assert.equal(sw.getAttribute('aria-checked'), 'true');
      sw.click();
      assert.equal(sw.getAttribute('aria-checked'), 'false');
      assert.equal(localStorage.getItem(AUTO_CHECK_KEY), 'off');
      sw.click();
      assert.equal(sw.getAttribute('aria-checked'), 'true');
      assert.equal(localStorage.getItem(AUTO_CHECK_KEY), null);
    });
    await mount(false, ({ host }) => {
      assert.equal(act(host, 'auto').disabled, true);
      assert.equal(act(host, 'auto').getAttribute('aria-checked'), 'false');
      assert.match(host.textContent!, /Desktop app only/);
    });
  });

  it('a skipped version is listed and can be offered again', async () => {
    await mount(true, ({ host, section }) => {
      const row = host.querySelector<HTMLElement>('[data-slot="update-skipped"]')!;
      assert.equal(row.hidden, true);
      localStorage.setItem(SKIPPED_KEY, '<b>9.9.9</b>');
      section.render();
      assert.equal(row.hidden, false);
      assert.equal(row.querySelector('b'), null);
      act(host, 'clear-skip').click();
      assert.equal(localStorage.getItem(SKIPPED_KEY), null);
      assert.equal(row.hidden, true);
      assert.equal(document.activeElement, act(host, 'check'), 'focus is not lost with the hidden row');
    });
  });

  it('stops listening after destroy', async () => {
    await mount(true, ({ host, section }) => {
      section.destroy();
      publishUpdateStatus({ label: 'Up to date', version: null });
      assert.equal(status(host), 'Not checked yet');
    });
  });
});
