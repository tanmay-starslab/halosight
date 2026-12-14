import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  createUpdateScheduler,
  isSkipped,
  mountUpdateCard,
  renderNotes,
  resolveOffer,
  setSkipped,
  startAutoUpdate,
  type UpdateOffer,
} from '../autoUpdate';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const ASSETS = [
  { name: 'HaloSight_9.9.9_amd64.AppImage', url: 'https://example.test/app.AppImage' },
  { name: 'HaloSight_9.9.9_x64.dmg', url: 'https://example.test/app.dmg' },
];
const releaseJson = (over: Record<string, unknown> = {}) => ({
  current_version: '0.9.0',
  latest_version: '9.9.9',
  update_available: true,
  release_url: 'https://example.test/rel',
  notes: '## New\n- fast',
  assets: ASSETS,
  platform: 'linux',
  arch: 'x86_64',
  status: 'ok',
  ...over,
});

/** Desktop window with a stubbed shell and a stubbed GitHub lookup. */
async function desktop<T>(
  shell: (cmd: string) => Promise<unknown>,
  release: Record<string, unknown> | 'down',
  fn: (ctx: { document: Document; window: Window }) => Promise<T>,
): Promise<T> {
  return withDom(async ({ document, window }) => {
    (window as unknown as Record<string, unknown>).__TAURI__ = { core: { invoke: shell } };
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      if (release === 'down') throw new Error('offline');
      return new Response(JSON.stringify(release), { status: 200 });
    }) as typeof fetch;
    try {
      return await fn({ document, window: window as unknown as Window });
    } finally {
      globalThis.fetch = real;
    }
  });
}

describe('update scheduler', () => {
  it('uses 25 s first delay and 6 h interval by default', () => {
    assert.equal(FIRST_CHECK_DELAY_MS, 25_000);
    assert.equal(CHECK_INTERVAL_MS, 21_600_000);
  });

  it('waits the first delay, then repeats on the interval, and stops', async () => {
    let runs = 0;
    const s = createUpdateScheduler({ run: async () => void runs++, firstDelayMs: 100, intervalMs: 100 });
    s.start();
    try {
      await tick(30);
      assert.equal(runs, 0, 'nothing before the first delay');
      await tick(100);
      assert.equal(runs, 1);
      await tick(100);
      assert.equal(runs, 2);
    } finally {
      s.stop();
    }
    await tick(250);
    assert.equal(runs, 2, 'no runs after stop');
  });

  it('skips a tick while busy (install in flight) instead of queueing it', async () => {
    let runs = 0;
    let busy = true;
    const s = createUpdateScheduler({ run: async () => void runs++, busy: () => busy, firstDelayMs: 10, intervalMs: 30 });
    s.start();
    try {
      await tick(80);
      assert.equal(runs, 0);
      busy = false;
      await tick(50);
      assert.ok(runs >= 1);
    } finally {
      s.stop();
    }
  });

  it('never overlaps runs and survives a throwing check', async () => {
    let active = 0;
    let peak = 0;
    let runs = 0;
    const s = createUpdateScheduler({
      run: async () => {
        active++;
        peak = Math.max(peak, active);
        await tick(25);
        active--;
        runs++;
        throw new Error('boom');
      },
      firstDelayMs: 5,
      intervalMs: 5,
    });
    s.start();
    await tick(120);
    s.stop();
    assert.equal(peak, 1);
    assert.ok(runs >= 2, 'keeps scheduling after a failure');
  });
});

describe('skipped version', () => {
  it('skips exactly the stored version and a newer one is offered again', () => {
    const st = mem();
    assert.equal(isSkipped('1.0.1', st), false);
    setSkipped('1.0.1', st);
    assert.equal(isSkipped('1.0.1', st), true);
    assert.equal(isSkipped('1.0.2', st), false);
  });
  it('tolerates storage that throws', () => {
    const bad = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    assert.equal(isSkipped('1', bad), false);
    setSkipped('1', bad);
  });
});

describe('offer selection', () => {
  it('signed install when the shell updater is enabled and has an update', async () => {
    await desktop(async () => ({ enabled: true, available: true, version: '9.9.9', notes: 'n' }), releaseJson(), async () => {
      const o = await resolveOffer();
      assert.equal(o?.kind, 'install');
      assert.equal(o?.version, '9.9.9');
    });
  });
  it('enabled and current: nothing, GitHub is not consulted', async () => {
    await desktop(async () => ({ enabled: true, available: false, version: null, notes: null }), releaseJson(), async () => {
      assert.equal(await resolveOffer(), null);
    });
  });
  it('disabled updater falls back to the release installer for this OS', async () => {
    await desktop(async () => ({ enabled: false, available: false, version: null, notes: null }), releaseJson(), async () => {
      const o = await resolveOffer();
      assert.equal(o?.kind, 'download');
      assert.equal(o?.href, 'https://example.test/app.AppImage');
    });
  });
  it('shell error falls back too; no matching installer opens the release page', async () => {
    await desktop(async () => { throw new Error('manifest'); }, releaseJson({ platform: 'freebsd' }), async () => {
      const o = await resolveOffer();
      assert.equal(o?.kind, 'download');
      assert.equal(o?.href, 'https://example.test/rel');
    });
  });
  it('rejects a non-https installer url', async () => {
    await desktop(async () => ({ enabled: false, available: false, version: null, notes: null }),
      releaseJson({ assets: [{ name: 'HaloSight_9_amd64.AppImage', url: 'javascript:alert(1)' }] }), async () => {
      assert.equal((await resolveOffer())?.href, 'https://example.test/rel');
    });
  });
  it('up to date or offline gives nothing', async () => {
    const off = async () => ({ enabled: false, available: false, version: null, notes: null });
    await desktop(off, releaseJson({ update_available: false }), async () => assert.equal(await resolveOffer(), null));
    await desktop(off, 'down', async () => assert.equal(await resolveOffer(), null));
  });
});

const OFFER: UpdateOffer = { version: '9.9.9', notes: '## New\n- **fast** [x](http://e)', kind: 'download', href: 'https://example.test/a', label: 'Download' };

describe('update card, mounted', () => {
  it('renders notes as text only, truncated, with data-tooltip and no title attributes', async () => {
    await withDom(({ document }) => {
      const hostile = '<img src=x onerror=alert(1)>\n' + 'x'.repeat(5000);
      const notes = renderNotes(hostile);
      document.body.append(notes);
      assert.equal(document.querySelector('img'), null);
      assert.ok(notes.textContent!.length < 1300);
      const rich = renderNotes(OFFER.notes);
      assert.equal(rich.textContent, 'Newfast x');
      mountUpdateCard(document.body, OFFER, { onLater() {}, onSkip() {} });
      assert.equal(document.querySelectorAll('.cgs-update-card [title]').length, 0);
      assert.equal(document.querySelectorAll('.cgs-update-card [data-tooltip]').length, 3);
    });
  });

  it('does not take focus, Escape means Later, buttons are keyboard-activatable', async () => {
    await withDom(({ document }) => {
      const viewer = document.createElement('canvas');
      viewer.tabIndex = 0;
      document.body.append(viewer);
      viewer.focus();
      let later = 0;
      let skipped = '';
      const close = mountUpdateCard(document.body, OFFER, { onLater: () => later++, onSkip: (v) => (skipped = v) });
      assert.equal(document.activeElement, viewer, 'focus stays on the viewer');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(later, 1);
      assert.equal(document.querySelector('.cgs-update-card'), null);

      mountUpdateCard(document.body, OFFER, { onLater: () => later++, onSkip: (v) => (skipped = v) });
      const btns = [...document.querySelectorAll<HTMLButtonElement>('.cgs-update-card button')];
      assert.deepEqual(btns.map((b) => b.textContent), ['Skip this version', 'Later']);
      btns[0].click();
      assert.equal(skipped, '9.9.9');
      assert.equal(document.querySelector('.cgs-update-card'), null);
      close();
    });
  });

  it('Escape consumed by the app handler (menu, modal, hands-free) does not also dismiss the card', async () => {
    await withDom(({ document }) => {
      let later = 0;
      const app = (e: Event) => e.stopImmediatePropagation();
      window.addEventListener('keydown', app); // registered first, like main.ts
      const close = mountUpdateCard(document.body, OFFER, { onLater: () => later++, onSkip() {} });
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(later, 0);
      assert.ok(document.querySelector('.cgs-update-card'));
      window.removeEventListener('keydown', app);
      close();
    });
  });

  it('Escape typed into another field does not dismiss the card', async () => {
    await withDom(({ document }) => {
      const input = document.createElement('input');
      document.body.append(input);
      let later = 0;
      mountUpdateCard(document.body, OFFER, { onLater: () => later++, onSkip() {} });
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(later, 0);
    });
  });

  it('download variant says automatic install is off and links the installer safely', async () => {
    await withDom(({ document }) => {
      mountUpdateCard(document.body, OFFER, { onLater() {}, onSkip() {} });
      const a = document.querySelector<HTMLAnchorElement>('.cgs-update-card a')!;
      assert.equal(a.getAttribute('href'), 'https://example.test/a');
      assert.equal(a.rel, 'noopener noreferrer');
      assert.match(document.querySelector('.cgs-update-card')!.textContent!, /Automatic install is off for this build/);
    });
  });

  it('install variant shows progress, locks Later while installing, and reports failure', async () => {
    await withDom(async ({ document }) => {
      let reject!: (e: Error) => void;
      let progress!: (p: { stage: 'downloading'; downloaded_bytes: number; total_bytes: number }) => void;
      const states: boolean[] = [];
      let later = 0;
      mountUpdateCard(document.body, { ...OFFER, kind: 'install', label: 'Install and restart' }, {
        onLater: () => later++,
        onSkip() {},
        onInstallState: (r) => states.push(r),
        install: (_v, p) => {
          progress = p as typeof progress;
          return new Promise<void>((_, rej) => (reject = rej));
        },
      });
      const primary = document.querySelector<HTMLButtonElement>('.cgs-update-card .primary-btn')!;
      primary.click();
      progress({ stage: 'downloading', downloaded_bytes: 50, total_bytes: 200 });
      assert.equal(primary.textContent, 'Downloading… 25%');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.equal(later, 0, 'Escape ignored mid-install');
      reject(new Error('bad signature'));
      await tick();
      assert.equal(primary.textContent, 'Install and restart');
      assert.match(document.querySelector('.cgs-update-line')!.textContent!, /Install failed: bad signature/);
      assert.deepEqual(states, [true, false]);
    });
  });
});

describe('startAutoUpdate', () => {
  it('does nothing outside the desktop runtime', async () => {
    await withDom(({ document }) => {
      const stop = startAutoUpdate(document.body);
      stop();
      assert.equal(document.querySelector('.cgs-update-card'), null);
    });
  });
});
