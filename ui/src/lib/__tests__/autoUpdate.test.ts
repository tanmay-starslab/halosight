import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withDom } from '../../test/domHarness';
import {
  AUTO_CHECK_KEY,
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  LAST_CHECK_KEY,
  LAST_SEEN_KEY,
  checkRelease,
  createUpdateScheduler,
  isSkipped,
  createUpdateController,
  pillLabel,
  progressPercent,
  type ReleaseCheck,
  type UpdateDeps,
  resolveOffer,
  setSkipped,
  startAutoUpdate,
  type UpdateOffer,
} from '../autoUpdate';
import { onUpdateStatus, requestUpdateCheck } from '../updateBus';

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

const NOTES = ['## New', '- one', '- two', '- three', '- four', '- five', '- six', '- seven'].join('\n');
const DL: UpdateOffer = { version: '9.9.9', notes: NOTES, kind: 'download', href: 'https://example.test/a', label: 'Download' };
const INST: UpdateOffer = { version: '9.9.9', notes: NOTES, kind: 'install', href: '', label: 'Restart to update' };

function fakeDeps(over: Partial<UpdateDeps> & { res?: ReleaseCheck } = {}) {
  const calls = { skipped: [] as string[], installs: 0, downloads: 0, checks: 0 };
  const skipped = new Set<string>();
  const deps: UpdateDeps = {
    check: async () => {
      calls.checks++;
      return over.res ?? { offer: null, verified: true };
    },
    download: async () => void calls.downloads++,
    install: async () => void calls.installs++,
    isSkipped: (v) => skipped.has(v),
    skip: (v) => {
      skipped.add(v);
      calls.skipped.push(v);
    },
    currentVersion: '0.9.3',
    ...over,
  };
  return { deps, calls };
}

function mkPill(document: Document): HTMLElement {
  const pill = document.createElement('button');
  pill.setAttribute('data-slot', 'update-pill');
  pill.hidden = true;
  pill.innerHTML = '<span data-slot="update-label"></span>';
  document.body.append(pill);
  return pill;
}
const label = (pill: HTMLElement) => pill.querySelector('[data-slot="update-label"]')!.textContent;
const esc = (document: Document, target: EventTarget = document.body) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

describe('release notes in the popover', () => {
  const open = async (document: Document, notes: string) => {
    const pill = mkPill(document);
    const ctl = createUpdateController(pill, fakeDeps({ res: { offer: { ...DL, notes }, verified: true } }).deps);
    await ctl.check(false);
    pill.click();
    return { ctl, pop: document.querySelector<HTMLElement>('.cgs-update-pop')! };
  };
  it('renders markdown as elements, prints no markers and creates nothing from HTML', async () => {
    await withDom(async ({ document }) => {
      const { ctl, pop } = await open(document, '### New\n- **fast** `a_b`\n- [x](http://e) <img src=x onerror=alert(1)>');
      const notes = pop.querySelector('.cgs-update-notes')!;
      assert.equal(notes.querySelector('strong')?.textContent, 'fast');
      assert.equal(notes.querySelector('code')?.textContent, 'a_b');
      assert.equal(notes.querySelectorAll('img, a').length, 0);
      assert.doesNotMatch(notes.textContent!, /[#*`]/);
      ctl.dispose();
    });
  });
  it('fits a heading, six highlights and the count line; longer notes end in an ellipsis', async () => {
    await withDom(async ({ document }) => {
      const six = '### Highlights\n' + Array.from({ length: 6 }, (_, i) => `- h${i}`).join('\n') + '\n\n43 added';
      const a = await open(document, six);
      assert.equal(a.pop.querySelectorAll('li').length, 6);
      assert.match(a.pop.querySelector('.cgs-update-notes')!.textContent!, /43 added$/);
      a.ctl.dispose();
      const b = await open(document, six + '\n\nmore');
      assert.match(b.pop.querySelector('.cgs-update-notes')!.textContent!, /43 added…$/);
      b.ctl.dispose();
      const c = await open(document, null as unknown as string);
      assert.equal(c.pop.querySelector('.cgs-update-notes'), null);
      c.ctl.dispose();
    });
  });
});

describe('update pill states', () => {
  it('labels per state, never the word Install', () => {
    assert.equal(pillLabel({ s: 'idle' }), '');
    assert.equal(pillLabel({ s: 'available', offer: DL }), 'Update available');
    assert.equal(pillLabel({ s: 'downloading', offer: INST, pct: 42 }), 'Downloading 42%');
    assert.equal(pillLabel({ s: 'downloading', offer: INST, pct: null }), 'Downloading');
    assert.equal(pillLabel({ s: 'ready', offer: INST }), 'Restart to update');
    assert.equal(pillLabel({ s: 'current', verified: false }), 'Could not check');
    assert.equal(pillLabel({ s: 'updated', version: '9.9.9' }), 'Updated to 9.9.9');
  });
  it('percent from progress events', () => {
    assert.equal(progressPercent({ stage: 'downloading', downloaded_bytes: 50, total_bytes: 200 }), 25);
    assert.equal(progressPercent({ stage: 'downloading', downloaded_bytes: 5, total_bytes: null }), null);
    assert.equal(progressPercent({ stage: 'downloaded', downloaded_bytes: 5, total_bytes: null }), 100);
  });
});

describe('update pill, mounted', () => {
  it('stays hidden while up to date and during a scheduled check', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      let release!: (r: ReleaseCheck) => void;
      const { deps } = fakeDeps({ check: () => new Promise((r) => (release = r)) });
      const ctl = createUpdateController(pill, deps);
      const p = ctl.check(false);
      assert.equal(pill.hidden, true, 'hidden during the check');
      release({ offer: null, verified: true });
      await p;
      assert.equal(pill.hidden, true);
      assert.equal(document.querySelector('.cgs-update-pop'), null);
      ctl.dispose();
    });
  });

  it('unsigned build: pill says Update available, popover offers Download and Skip, never install', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps, calls } = fakeDeps({ res: { offer: DL, verified: true } });
      const ctl = createUpdateController(pill, deps);
      const viewer = document.createElement('canvas');
      viewer.tabIndex = 0;
      document.body.append(viewer);
      viewer.focus();
      await ctl.check(false);
      assert.equal(pill.hidden, false);
      assert.equal(label(pill), 'Update available');
      assert.equal(pill.dataset.state, 'available');
      assert.equal(document.activeElement, viewer, 'appearing never takes focus');
      assert.equal(document.querySelector('.cgs-update-pop'), null, 'no popup until clicked');
      assert.equal(calls.downloads, 0, 'unsigned builds never download in the background');

      pill.click();
      const pop = document.querySelector('.cgs-update-pop')!;
      assert.ok(pop.hasAttribute('data-tip-clear'), 'tooltips of other controls stay off the popover');
      assert.match(pop.querySelector('.cgs-update-title')!.textContent!, /9\.9\.9/);
      assert.equal(pop.querySelectorAll('.cgs-update-notes li').length, 7);
      const a = pop.querySelector<HTMLAnchorElement>('a.primary-btn')!;
      assert.equal(a.getAttribute('href'), 'https://example.test/a');
      assert.equal(a.rel, 'noopener noreferrer');
      assert.deepEqual([...pop.querySelectorAll('button')].map((b) => b.textContent), ['Skip this version']);
      assert.deepEqual(
        [...pop.querySelectorAll('.cgs-update-actions > *')].map((b) => b.textContent),
        ['Download', 'Release notes', 'Skip this version'],
      );
      assert.equal(document.activeElement, a, 'Enter downloads, it never skips');
      assert.equal(
        pop.querySelectorAll('.cgs-update-actions a')[1].getAttribute('href'),
        'https://github.com/tanmay-starslab/halosight/releases/tag/v9.9.9',
      );
      assert.match(pop.textContent!, /This build cannot install updates itself/);
      assert.doesNotMatch(pop.textContent! + pill.textContent!, /Install|Restart/);
      assert.equal(pop.querySelectorAll('[title]').length + pill.querySelectorAll('[title]').length, 0);
      assert.ok(pop.querySelectorAll('[data-tooltip]').length >= 2);
      ctl.dispose();
    });
  });

  it('Skip hides the pill, scheduled checks stay quiet for that version, manual checks ignore Skip', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps, calls } = fakeDeps({ res: { offer: DL, verified: true } });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      pill.click();
      document.querySelector<HTMLButtonElement>('.cgs-update-pop button')!.click();
      assert.deepEqual(calls.skipped, ['9.9.9']);
      assert.equal(pill.hidden, true);
      assert.equal(document.querySelector('.cgs-update-pop'), null);
      await ctl.check(false);
      assert.equal(pill.hidden, true, 'scheduled check respects Skip');
      await ctl.check(true);
      assert.equal(pill.hidden, false, 'manual check ignores Skip');
      assert.equal(label(pill), 'Update available');
      assert.ok(document.querySelector('.cgs-update-pop'), 'manual check opens the popover');
      ctl.dispose();
    });
  });

  it('signed build: downloads in the background with progress, then Restart to update', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      let progress!: (p: { stage: 'downloading'; downloaded_bytes: number; total_bytes: number }) => void;
      let finish!: () => void;
      const { deps, calls } = fakeDeps({
        res: { offer: INST, verified: true },
        download: (_v, p) => {
          progress = p as typeof progress;
          return new Promise<void>((r) => (finish = r));
        },
      });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      assert.equal(label(pill), 'Downloading');
      progress({ stage: 'downloading', downloaded_bytes: 84, total_bytes: 200 });
      assert.equal(label(pill), 'Downloading 42%');
      assert.equal(ctl.busy(), true);
      finish();
      await tick();
      assert.equal(label(pill), 'Restart to update');
      assert.equal(pill.dataset.state, 'ready');
      assert.equal(calls.installs, 0, 'nothing installs until the user asks');

      pill.click();
      const pop = document.querySelector('.cgs-update-pop')!;
      assert.deepEqual([...pop.querySelectorAll('button')].map((b) => b.textContent), ['Restart to update', 'Later']);
      assert.equal(document.activeElement, pop.querySelector('button'));
      pop.querySelectorAll('button')[1].click();
      assert.equal(document.querySelector('.cgs-update-pop'), null, 'Later closes the popover');
      assert.equal(label(pill), 'Restart to update', 'pill stays until restart');
      assert.equal(ctl.busy(), true, 'scheduler skips while a download waits');

      pill.click();
      document.querySelectorAll<HTMLButtonElement>('.cgs-update-pop button')[0].click();
      await tick();
      assert.equal(calls.installs, 1);
      ctl.dispose();
    });
  });

  it('download failure returns to Update available with the reason; restart failure keeps Restart to update', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({
        res: { offer: INST, verified: true },
        download: async () => { throw new Error('bad signature'); },
      });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      await tick();
      assert.equal(label(pill), 'Update available');
      pill.click();
      assert.match(document.querySelector('[data-slot="update-line"]')!.textContent!, /Download failed: bad signature/);
      ctl.dispose();

      const pill2 = mkPill(document);
      const f = fakeDeps({ res: { offer: INST, verified: true }, install: async () => { throw new Error('locked'); } });
      const c2 = createUpdateController(pill2, f.deps);
      await c2.check(false);
      await tick();
      pill2.click();
      document.querySelectorAll<HTMLButtonElement>('.cgs-update-pop button')[0].click();
      await tick();
      assert.equal(label(pill2), 'Restart to update');
      assert.match(document.querySelector('[data-slot="update-line"]')!.textContent!, /Restart failed: locked/);
      c2.dispose();
    });
  });

  it('keyboard: click focuses the popover, Escape closes it and returns focus to the pill', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({ res: { offer: DL, verified: true } });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      pill.focus();
      pill.click();
      const pop = document.querySelector('.cgs-update-pop')!;
      assert.ok(pop.contains(document.activeElement), 'focus moves into the popover');
      esc(document);
      assert.equal(document.querySelector('.cgs-update-pop'), null);
      assert.equal(document.activeElement, pill);
      assert.equal(pill.hidden, false, 'closing keeps the pill');
      ctl.dispose();
    });
  });

  it('Escape consumed by the app (menu, modal) or typed in another field does not close the popover', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({ res: { offer: DL, verified: true } });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      const input = document.createElement('input');
      document.body.append(input);
      const app = (e: Event) => e.stopImmediatePropagation();
      window.addEventListener('keydown', app);
      pill.click();
      esc(document);
      assert.ok(document.querySelector('.cgs-update-pop'), 'consumed Escape');
      window.removeEventListener('keydown', app);
      esc(document, input);
      assert.ok(document.querySelector('.cgs-update-pop'), 'Escape in an input');
      ctl.dispose();
    });
  });

  it('Escape the app already handled (defaultPrevented) does not also close the popover', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({ res: { offer: DL, verified: true } });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      const prevent = (e: Event) => e.preventDefault();
      window.addEventListener('keydown', prevent); // registered first, like main.ts
      pill.click();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      window.removeEventListener('keydown', prevent);
      assert.ok(document.querySelector('.cgs-update-pop'));
      ctl.dispose();
    });
  });

  it('Escape pressed on another control (focus left behind by the palette) closes the popover; a manual result takes focus', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({ res: { offer: DL, verified: true } });
      const ctl = createUpdateController(pill, deps);
      const other = document.createElement('button');
      document.body.append(other);
      other.focus();
      await ctl.check(false);
      pill.click();
      other.focus();
      esc(document, other);
      assert.equal(document.querySelector('.cgs-update-pop'), null);
      (document.activeElement as HTMLElement | null)?.blur();
      await ctl.check(true);
      assert.equal(document.activeElement?.textContent, 'Download', 'a manual result focuses the main action when nothing has focus');
      ctl.dispose();
    });
  });

  it('Escape does not dismiss the popover mid-restart', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({ res: { offer: INST, verified: true }, install: () => new Promise(() => {}) });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      await tick();
      pill.click();
      document.querySelectorAll<HTMLButtonElement>('.cgs-update-pop button')[0].click();
      assert.equal(label(pill), 'Restarting');
      esc(document);
      assert.ok(document.querySelector('.cgs-update-pop'));
      ctl.dispose();
    });
  });

  it('clicking elsewhere closes the popover without moving focus', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({ res: { offer: DL, verified: true } });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      pill.click();
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      assert.equal(document.querySelector('.cgs-update-pop'), null);
      ctl.dispose();
    });
  });

  it('manual check: says up to date, then the pill disappears again; a failed lookup says so', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const f = fakeDeps({ res: { offer: null, verified: true } });
      const ctl = createUpdateController(pill, f.deps);
      await ctl.check(true);
      assert.match(document.querySelector('.cgs-update-title')!.textContent!, /0\.9\.3 is up to date/);
      assert.equal(pill.hidden, false);
      esc(document);
      assert.equal(pill.hidden, true);
      ctl.dispose();

      const pill2 = mkPill(document);
      const g = fakeDeps({ res: { offer: null, verified: false } });
      const c2 = createUpdateController(pill2, g.deps);
      await c2.check(true);
      assert.match(document.querySelector('.cgs-update-title')!.textContent!, /Could not check/);
      c2.dispose();
    });
  });

  it('a throwing check is silent on a schedule', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps } = fakeDeps({ check: async () => { throw new Error('net'); } });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      assert.equal(pill.hidden, true);
      ctl.dispose();
    });
  });

  it('a manual check while a download waits reopens the popover instead of re-checking', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const { deps, calls } = fakeDeps({ res: { offer: INST, verified: true } });
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      await tick();
      const before = calls.checks;
      await ctl.check(true);
      assert.equal(calls.checks, before);
      assert.ok(document.querySelector('.cgs-update-pop'));
      ctl.dispose();
    });
  });
});

describe('startAutoUpdate', () => {
  it('does nothing without a pill or outside the desktop runtime', async () => {
    await withDom(({ document }) => {
      startAutoUpdate(null)();
      const pill = mkPill(document);
      const stop = startAutoUpdate(pill, fakeDeps().deps);
      stop();
      assert.equal(pill.hidden, true);
    });
  });
});

describe('after an update', () => {
  const run = (seen: string | null, fn: (c: { document: Document; pill: HTMLElement; notesCalls: () => number; stop: () => void }) => Promise<void>, over: Parameters<typeof fakeDeps>[0] = {}) =>
    desktop(async () => null, 'down', async ({ document }) => {
      localStorage.clear();
      if (seen !== null) localStorage.setItem(LAST_SEEN_KEY, seen);
      const pill = mkPill(document);
      let n = 0;
      const { deps } = fakeDeps({ currentVersion: '0.9.10', notesFor: async () => (n++, '- **new** thing'), ...over });
      const stop = startAutoUpdate(pill, deps, 10);
      try {
        await fn({ document, pill, notesCalls: () => n, stop });
      } finally {
        stop();
        localStorage.clear();
      }
    });

  it('says Updated to X once, survives the scheduled check, and loads notes only when opened', async () => {
    await run('0.9.9', async ({ document, pill, notesCalls }) => {
      assert.equal(label(pill), 'Updated to 0.9.10');
      assert.equal(pill.hidden, false);
      assert.equal(localStorage.getItem(LAST_SEEN_KEY), '0.9.10', 'the next launch stays quiet');
      await tick(60);
      assert.ok(localStorage.getItem(LAST_CHECK_KEY), 'the scheduled check ran');
      assert.equal(label(pill), 'Updated to 0.9.10');
      assert.equal(notesCalls(), 0);
      pill.click();
      await tick();
      const pop = document.querySelector('.cgs-update-pop')!;
      assert.equal(pop.querySelector('.cgs-update-title')!.textContent, 'Updated to HaloSight 0.9.10');
      assert.equal(pop.querySelector('.cgs-update-notes strong')?.textContent, 'new');
      assert.equal(notesCalls(), 1);
      esc(document);
      assert.equal(pill.hidden, true, 'reading it dismisses it');
    });
  });
  it('gives way to a newer offer', async () => {
    await run('0.9.9', async ({ pill }) => {
      await tick(60);
      assert.equal(label(pill), 'Update available');
    }, { res: { offer: DL, verified: true } });
  });
  it('is silent on a first install, the same version, a downgrade and a damaged value', async () => {
    for (const seen of [null, '0.9.10', '0.10.0', '<b>']) {
      await run(seen, async ({ pill }) => {
        assert.equal(pill.hidden, true, String(seen));
        assert.equal(localStorage.getItem(LAST_SEEN_KEY), '0.9.10');
      });
    }
  });
});

describe('check settings', () => {
  const start = async (auto: string | null, res: ReleaseCheck, fn: (calls: { checks: number }, pill: HTMLElement) => Promise<void>) =>
    desktop(async () => null, 'down', async ({ document }) => {
      localStorage.clear();
      if (auto) localStorage.setItem(AUTO_CHECK_KEY, auto);
      const pill = mkPill(document);
      const { deps, calls } = fakeDeps({ res });
      const stop = startAutoUpdate(pill, deps, 10);
      try {
        await fn(calls, pill);
      } finally {
        stop();
        localStorage.clear();
      }
    });
  it('automatic checks can be turned off; a manual check still works', async () => {
    await start('off', { offer: null, verified: true }, async (calls) => {
      await tick(60);
      assert.equal(calls.checks, 0);
      requestUpdateCheck();
      await tick();
      assert.equal(calls.checks, 1);
      assert.ok(Number(localStorage.getItem(LAST_CHECK_KEY)) > 0, 'manual checks count as checks');
    });
  });
  it('a failed lookup is not recorded as a check', async () => {
    await start(null, { offer: null, verified: false }, async (calls) => {
      await tick(60);
      assert.equal(calls.checks, 1);
      assert.equal(localStorage.getItem(LAST_CHECK_KEY), null);
    });
  });
  it('a quiet check reports through the bus and opens nothing', async () => {
    await start('off', { offer: null, verified: true }, async (_calls, pill) => {
      const seen: string[] = [];
      const off = onUpdateStatus((s) => void seen.push(s.label));
      requestUpdateCheck(true);
      await tick();
      off();
      assert.deepEqual(seen, ['', 'Checking', 'Up to date']);
      assert.equal(pill.hidden, true);
      assert.equal(document.querySelector('.cgs-update-pop'), null);
    });
  });
});

/** WCAG contrast from the real stylesheets. */
function hex(css: string, name: string, block: string): [number, number, number] {
  const b = css.slice(css.indexOf(block));
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6}|rgba?\\([^)]*\\))`).exec(b)!;
  const v = m[1];
  if (v.startsWith('#')) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) as [number, number, number];
  return v.replace(/rgba?\(|\)/g, '').split(',').slice(0, 3).map((x) => parseFloat(x)) as [number, number, number];
}
const lum = (c: number[]) => {
  const [r, g, b] = c.map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('update pill colours', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/cgs-update.css'), 'utf8');
  const studio = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');
  it('Restart to update text is readable (4.5:1) and stands out from the header, dark and light', () => {
    for (const theme of ["[data-theme='dark']", "[data-theme='light']"]) {
      const fg = hex(css, '--cgs-update-ready-fg', theme);
      const rb = hex(css, '--cgs-update-ready-bg', theme);
      assert.ok(ratio(fg, rb) >= 4.5, `${theme} ready text ${ratio(fg, rb).toFixed(2)}`);
      const bg = hex(studio, '--bg-glass-strong', theme);
      const txt = hex(studio, '--text-primary', theme);
      assert.ok(ratio(txt, bg) >= 4.5, `${theme} neutral pill text ${ratio(txt, bg).toFixed(2)}`);
      assert.ok(ratio(rb, bg) >= 3, `${theme} ready pill vs header ${ratio(rb, bg).toFixed(2)}`);
    }
  });
});

describe('autoUpdate hardening — timers, malformed payloads, and cleanup', () => {
  it('prevents duplicate timer loops on stop/start while run is in flight and survives throwing busy()', async () => {
    let active = 0;
    let peak = 0;
    let runs = 0;
    let releaseFirst!: () => void;
    let busyThrows = true;
    const s = createUpdateScheduler({
      busy: () => {
        if (busyThrows) {
          busyThrows = false;
          throw new Error('busy boom');
        }
        return false;
      },
      run: async () => {
        active += 1;
        peak = Math.max(peak, active);
        runs += 1;
        if (runs === 1) {
          await new Promise<void>((r) => (releaseFirst = r));
        }
        active -= 1;
      },
      firstDelayMs: 5,
      intervalMs: 15,
    });
    s.start();
    s.start(); // idempotent
    await tick(35); // first tick had busyThrows=true; second tick enters run() #1
    assert.equal(runs, 1);
    s.stop();
    s.start();
    releaseFirst();
    await tick(55);
    s.stop();
    assert.equal(peak, 1);
    assert.ok(runs >= 2);
  });

  it('sanitizes non-finite and negative scheduler delays instead of hot-spinning', async () => {
    let runs = 0;
    const s = createUpdateScheduler({
      run: async () => void runs++,
      firstDelayMs: Number.NaN,
      intervalMs: -10,
    });
    s.start();
    await tick(40);
    s.stop();
    assert.equal(runs, 0, 'NaN delay falls back to 25 s default instead of spinning at 0 ms');
  });

  it('checkRelease handles malformed shell and HTTP manifests without throwing', async () => {
    // Shell returns available:true with malformed version -> unverified, no offer
    await desktop(
      async () => ({ enabled: true, available: true, version: '<img src=x>', notes: 123 }),
      releaseJson(),
      async () => {
        const res = await checkRelease();
        assert.deepEqual(res, { offer: null, verified: false });
      },
    );

    // Shell returns enabled:true with non-boolean available -> unverified, no offer
    await desktop(
      async () => ({ enabled: true, available: 'true', version: '9.9.9', notes: null }),
      releaseJson(),
      async () => {
        assert.deepEqual(await checkRelease(), { offer: null, verified: false });
      },
    );

    // Shell returns valid version with non-string notes -> coerced to empty string
    await desktop(
      async () => ({ enabled: true, available: true, version: '9.9.9', notes: { bad: true } }),
      releaseJson(),
      async () => {
        const res = await checkRelease();
        assert.equal(res.verified, true);
        assert.equal(res.offer?.version, '9.9.9');
        assert.equal(res.offer?.notes, '');
      },
    );

    // HTTP returns update_available:false with status:'error' -> unverified, no offer
    // (Note: coreClient.ts coerces update_available via Boolean(), outside this PR's scope.)
    await desktop(
      async () => ({ enabled: false, available: false, version: null, notes: null }),
      releaseJson({ update_available: false, status: 'error' }),
      async () => {
        assert.deepEqual(await checkRelease(), { offer: null, verified: false });
      },
    );

    // HTTP returns malformed latest_version -> unverified, no offer
    await desktop(
      async () => ({ enabled: false, available: false, version: null, notes: null }),
      releaseJson({ latest_version: 'not-a-semver!!!' }),
      async () => {
        assert.deepEqual(await checkRelease(), { offer: null, verified: false });
      },
    );

    // HTTP returns null/incomplete asset items, invalid earlier asset URL before valid later match, and non-https/credentialed URLs
    await desktop(
      async () => ({ enabled: false, available: false, version: null, notes: null }),
      releaseJson({
        notes: 42,
        assets: [
          null,
          { name: 123 },
          { name: 'HaloSight_9.9.9_amd64.AppImage', url: 'https://user:pw@evil.test/app.AppImage' },
          { name: 'HaloSight_9.9.9_amd64.AppImage', url: 'https://good.test/app\t.AppImage' },
        ],
        release_url: 'https://',
      }),
      async () => {
        const res = await checkRelease();
        assert.equal(res.verified, true);
        assert.equal(res.offer?.notes, '');
        assert.equal(res.offer?.href, 'https://good.test/app.AppImage');
        assert.equal(res.offer?.label, 'Download');
      },
    );

    await desktop(
      async () => ({ enabled: false, available: false, version: null, notes: null }),
      releaseJson({
        notes: 42,
        assets: [{ name: 'HaloSight_9.9.9_amd64.AppImage', url: 'https://user:pw@evil.test/app.AppImage' }],
        release_url: 'https://',
      }),
      async () => {
        const res = await checkRelease();
        assert.equal(res.verified, true);
        assert.equal(res.offer?.notes, '');
        assert.equal(res.offer?.href, 'https://github.com/tanmay-starslab/halosight/releases');
        assert.equal(res.offer?.label, 'Open Releases');
      },
    );
  });

  it('checkRelease handles non-object or rejecting fetch responses non-blockingly', async () => {
    await withDom(async () => {
      const real = globalThis.fetch;
      globalThis.fetch = (async () => new Response('[]', { status: 200 })) as typeof fetch;
      try {
        assert.deepEqual(await checkRelease(), { offer: null, verified: false });
      } finally {
        globalThis.fetch = real;
      }
      globalThis.fetch = (async () => {
        throw new Error('network down');
      }) as typeof fetch;
      try {
        assert.deepEqual(await checkRelease(), { offer: null, verified: false });
      } finally {
        globalThis.fetch = real;
      }
    });
  });

  it('progressPercent and skipped storage guard malformed inputs', async () => {
    assert.equal(progressPercent(null as unknown as Parameters<typeof progressPercent>[0]), null);
    assert.equal(progressPercent({ stage: 'downloading', downloaded_bytes: Number.NaN, total_bytes: 100 }), null);
    assert.equal(progressPercent({ stage: 'downloading', downloaded_bytes: 10, total_bytes: Number.POSITIVE_INFINITY }), null);
    assert.equal(progressPercent({ stage: 'downloading', downloaded_bytes: 10, total_bytes: 0 }), null);
    assert.equal(progressPercent({ stage: 'downloading', downloaded_bytes: -50, total_bytes: 100 }), 0);

    assert.equal(isSkipped('', mem()), false);
    assert.equal(isSkipped('   ', mem()), false);
    const badStore = mem();
    setSkipped('', badStore);
    assert.equal(badStore.getItem('cgs.update.skipped'), null);
    assert.equal(isSkipped('1.0.0', {} as unknown as Storage), false);
  });

  it('createUpdateController cleans up pill click listener on dispose and sanitizes malformed deps output', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      const badDeps = fakeDeps({
        res: {
          offer: {
            version: '9.9.9',
            notes: 123 as unknown as string,
            kind: 'download',
            href: 'javascript:alert(1)',
            label: 'Download',
          },
          verified: true,
        },
        isSkipped: () => {
          throw new Error('storage down');
        },
        skip: () => {
          throw new Error('storage down');
        },
      });
      const ctl1 = createUpdateController(pill, badDeps.deps);
      await ctl1.check(false);
      pill.click();
      const link = document.querySelector<HTMLAnchorElement>('.cgs-update-pop a.primary-btn')!;
      assert.equal(link.getAttribute('href'), 'https://github.com/tanmay-starslab/halosight/releases');
      // Skip throwing is isolated cleanly
      document.querySelector<HTMLButtonElement>('.cgs-update-pop button')!.click();
      assert.equal(pill.hidden, true);
      ctl1.dispose();
      ctl1.dispose(); // idempotent

      // Re-mounting on the same pill must not have stacked click listeners
      const ctl2 = createUpdateController(pill, fakeDeps({ res: { offer: DL, verified: true } }).deps);
      await ctl2.check(false);
      pill.click();
      assert.ok(document.querySelector('.cgs-update-pop'), 'single click opens popover once');
      ctl2.dispose();

      // Malformed deps.check() payloads (null or invalid version) never crash or render bogus offers
      const pill3 = mkPill(document);
      const ctl3 = createUpdateController(
        pill3,
        fakeDeps({ check: async () => null as unknown as ReleaseCheck }).deps,
      );
      await ctl3.check(true);
      assert.match(document.querySelector('.cgs-update-title')!.textContent!, /Could not check/);
      ctl3.dispose();

      const pill4 = mkPill(document);
      const ctl4 = createUpdateController(
        pill4,
        fakeDeps({
          res: {
            offer: { ...DL, version: 'bad version' },
            verified: true,
          },
        }).deps,
      );
      await ctl4.check(true);
      assert.match(document.querySelector('.cgs-update-title')!.textContent!, /Could not check/);
      ctl4.dispose();

      // Invalid offer.kind fails closed; blank offer.label falls back cleanly
      const pill5 = mkPill(document);
      const ctl5 = createUpdateController(
        pill5,
        fakeDeps({
          res: {
            offer: { ...DL, kind: 'bogus' as unknown as 'download' },
            verified: true,
          },
        }).deps,
      );
      await ctl5.check(true);
      assert.match(document.querySelector('.cgs-update-title')!.textContent!, /Could not check/);
      ctl5.dispose();

      const pill6 = mkPill(document);
      const ctl6 = createUpdateController(
        pill6,
        fakeDeps({
          res: {
            offer: { ...DL, label: '   ' },
            verified: true,
          },
        }).deps,
      );
      await ctl6.check(false);
      pill6.click();
      assert.equal(document.querySelector<HTMLAnchorElement>('.cgs-update-pop a.primary-btn')!.textContent, 'Download');
      ctl6.dispose();
    });
  });

  it('startAutoUpdate ignores late progress after dispose and disposer is idempotent', async () => {
    await withDom(async ({ document }) => {
      const pill = mkPill(document);
      let emitProgress!: (p: { stage: 'downloading'; downloaded_bytes: number; total_bytes: number }) => void;
      let finishDownload!: () => void;
      const deps = fakeDeps({
        res: { offer: INST, verified: true },
        download: (_v, onProgress) => {
          emitProgress = onProgress as typeof emitProgress;
          return new Promise<void>((r) => (finishDownload = r));
        },
      }).deps;
      const ctl = createUpdateController(pill, deps);
      await ctl.check(false);
      ctl.dispose();
      emitProgress({ stage: 'downloading', downloaded_bytes: 99, total_bytes: 100 });
      finishDownload();
      await tick();
      assert.equal(ctl.view().s, 'downloading', 'state does not advance after dispose');
      assert.equal((ctl.view() as { pct: number | null }).pct, null);

      const pill2 = mkPill(document);
      let emitStartProgress!: (p: { stage: 'downloading'; downloaded_bytes: number; total_bytes: number }) => void;
      let finishStartDownload!: () => void;
      const stop = startAutoUpdate(
        pill2,
        fakeDeps({
          res: { offer: INST, verified: true },
          download: (_v, onProgress) => {
            emitStartProgress = onProgress as typeof emitStartProgress;
            return new Promise<void>((r) => (finishStartDownload = r));
          },
        }).deps,
      );
      requestUpdateCheck();
      await tick();
      assert.equal(label(pill2), 'Downloading');
      stop();
      stop();
      emitStartProgress({ stage: 'downloading', downloaded_bytes: 99, total_bytes: 100 });
      finishStartDownload();
      await tick();
      assert.equal(label(pill2), 'Downloading', 'disposer suppresses late progress and completion');
    });
  });

  it('clamps huge scheduler delays to 32-bit setTimeout limit without spinning', async () => {
    let runs = 0;
    const s = createUpdateScheduler({
      run: async () => void runs++,
      firstDelayMs: 1e12,
      intervalMs: 1e12,
    });
    s.start();
    await tick(30);
    s.stop();
    assert.equal(runs, 0);
  });
});
