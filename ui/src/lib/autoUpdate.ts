/**
 * Launch-time and periodic update check for the desktop app.
 * Signed in-app install when the shell has an updater key; otherwise a card that links the installer.
 * Every failure is silent (debug log only). Skipped version and last-check time live in localStorage.
 */
import {
  checkForUpdates,
  desktopUpdateCheckDetailed,
  desktopUpdateInstall,
  isTauriRuntime,
  pickInstallerAsset,
  type DesktopUpdateProgress,
} from '../api/coreClient';

export const FIRST_CHECK_DELAY_MS = 25_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const SKIPPED_KEY = 'cgs.update.skipped';
export const LAST_CHECK_KEY = 'cgs.update.lastCheck';
const NOTES_MAX_CHARS = 1200;
const RELEASES_URL = 'https://github.com/tanmay-starslab/halosight/releases';

export interface UpdateOffer {
  version: string;
  notes: string;
  /** install: signed in-app update. download: link to the installer, no automatic install. */
  kind: 'install' | 'download';
  href: string;
  label: string;
}

type KV = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStore(): KV | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Skip applies to exactly one version, so any newer release is offered again. */
export function isSkipped(version: string, store: KV | null = defaultStore()): boolean {
  try {
    return store?.getItem(SKIPPED_KEY) === version;
  } catch {
    return false;
  }
}

export function setSkipped(version: string, store: KV | null = defaultStore()): void {
  try {
    store?.setItem(SKIPPED_KEY, version);
  } catch {
    // storage refused: the card simply shows again next time
  }
}

function httpsOr(href: string | undefined, fallback: string): string {
  return href && /^https:\/\//i.test(href) ? href : fallback;
}

/** Signed install when the shell can do it, else the GitHub release lookup. Null means nothing to show. */
export async function resolveOffer(): Promise<UpdateOffer | null> {
  const desk = await desktopUpdateCheckDetailed();
  const st = desk.status;
  if (st?.enabled) {
    if (!st.available || !st.version) return null;
    return { version: st.version, notes: st.notes ?? '', kind: 'install', href: '', label: 'Install and restart' };
  }
  const res = await checkForUpdates();
  if (!res.update_available) return null;
  const asset = pickInstallerAsset(res.assets, res.platform, res.arch);
  return {
    version: res.latest_version,
    notes: res.notes,
    kind: 'download',
    href: httpsOr(asset?.url, httpsOr(res.release_url, RELEASES_URL)),
    label: asset ? 'Download' : 'Open Releases',
  };
}

export interface SchedulerOptions {
  run: () => Promise<void>;
  /** True while a card is open or an install is running: the check is skipped, not queued. */
  busy?: () => boolean;
  firstDelayMs?: number;
  intervalMs?: number;
}

export function createUpdateScheduler(o: SchedulerOptions): { start(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = true;
  let running = false;
  const arm = (ms: number) => {
    timer = setTimeout(tick, ms);
  };
  async function tick(): Promise<void> {
    if (stopped) return;
    if (!running && !o.busy?.()) {
      running = true;
      try {
        await o.run();
      } catch (err) {
        console.debug('update check failed', err);
      } finally {
        running = false;
      }
    }
    if (!stopped) arm(o.intervalMs ?? CHECK_INTERVAL_MS);
  }
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      arm(o.firstDelayMs ?? FIRST_CHECK_DELAY_MS);
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

/** Release notes as DOM nodes built from text only: headings, bullets, plain lines. */
export function renderNotes(notes: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'cgs-update-notes';
  const clean = (s: string) =>
    s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim();
  for (const raw of notes.slice(0, NOTES_MAX_CHARS).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const row = document.createElement('div');
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^[-*+]\s+(.*)$/.exec(line);
    if (head) {
      row.className = 'cgs-update-notes-head';
      row.textContent = clean(head[1]);
    } else if (item) {
      row.className = 'cgs-update-notes-item';
      row.textContent = clean(item[1]);
    } else {
      row.textContent = clean(line);
    }
    box.append(row);
  }
  if (notes.length > NOTES_MAX_CHARS) {
    const more = document.createElement('div');
    more.className = 'cgs-update-notes-more';
    more.textContent = '…';
    box.append(more);
  }
  return box;
}

export function progressLabel(p: DesktopUpdateProgress): string {
  if (p.stage === 'restarting') return 'Restarting…';
  if (p.stage === 'installing') return 'Installing…';
  if (p.total_bytes && p.total_bytes > 0) {
    return `Downloading… ${Math.min(100, Math.round((p.downloaded_bytes / p.total_bytes) * 100))}%`;
  }
  return p.downloaded_bytes > 0 ? `Downloading… ${(p.downloaded_bytes / 1048576).toFixed(1)} MB` : 'Downloading…';
}

export interface CardHandlers {
  onLater(): void;
  onSkip(version: string): void;
  install?: (version: string, onProgress: (p: DesktopUpdateProgress) => void) => Promise<void>;
  onInstallState?: (running: boolean) => void;
}

/** Corner card, not a modal: nothing is focused on mount, Escape means Later. */
export function mountUpdateCard(host: HTMLElement, offer: UpdateOffer, h: CardHandlers): () => void {
  const card = document.createElement('section');
  card.className = 'cgs-update-card';
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', 'Update available');
  card.setAttribute('aria-live', 'polite');

  const title = document.createElement('div');
  title.className = 'cgs-update-title';
  title.textContent = `HaloSight ${offer.version} is available`;
  card.append(title);
  if (offer.notes.trim()) card.append(renderNotes(offer.notes));

  const note = document.createElement('div');
  note.className = 'cgs-update-line';
  if (offer.kind === 'download') note.textContent = 'Automatic install is off for this build.';
  card.append(note);

  const row = document.createElement('div');
  row.className = 'cgs-update-actions';
  const mkBtn = (text: string, tip: string, cls: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.setAttribute('data-tooltip', tip);
    return b;
  };
  const skip = mkBtn('Skip this version', `Stay quiet until a version after ${offer.version}`, 'mini-pill-btn');
  const later = mkBtn('Later', 'Ask again in a few hours', 'mini-pill-btn');
  let primary: HTMLElement;
  if (offer.kind === 'install') {
    primary = mkBtn(offer.label, 'Download, verify and restart', 'primary-btn');
  } else {
    const a = document.createElement('a');
    a.className = 'primary-btn';
    a.textContent = offer.label;
    a.href = offer.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('data-tooltip', 'Opens the installer download in your browser');
    primary = a;
  }
  row.append(skip, later, primary);
  card.append(row);

  let installing = false;
  const close = () => {
    window.removeEventListener('keydown', onKey);
    card.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as Node | null;
    const free = !t || t === document.body || t === document.documentElement || card.contains(t);
    if (e.key === 'Escape' && !e.defaultPrevented && !installing && free) {
      h.onLater();
      close();
    }
  };
  // window, registered after the app's own Escape handler: whatever it consumes (menu, modal, hands-free) never reaches the card.
  window.addEventListener('keydown', onKey);
  skip.addEventListener('click', () => {
    if (installing) return;
    h.onSkip(offer.version);
    close();
  });
  later.addEventListener('click', () => {
    if (installing) return;
    h.onLater();
    close();
  });
  if (offer.kind === 'install' && h.install) {
    const btn = primary as HTMLButtonElement;
    btn.addEventListener('click', () => {
      if (installing) return;
      installing = true;
      h.onInstallState?.(true);
      for (const b of [skip, later, btn]) b.disabled = true;
      btn.textContent = 'Downloading…';
      note.textContent = '';
      h.install!(offer.version, (p) => {
        if (btn.isConnected) btn.textContent = progressLabel(p);
      }).catch((err: unknown) => {
        installing = false;
        h.onInstallState?.(false);
        for (const b of [skip, later, btn]) b.disabled = false;
        btn.textContent = offer.label;
        note.textContent = `Install failed: ${err instanceof Error ? err.message : String(err)}`;
      });
    });
  }
  host.append(card);
  return close;
}

/** Desktop only. Returns a disposer. */
export function startAutoUpdate(host: HTMLElement = document.body): () => void {
  if (!isTauriRuntime()) return () => {};
  let open: (() => void) | null = null;
  let installing = false;
  const sched = createUpdateScheduler({
    busy: () => open !== null || installing,
    run: async () => {
      const offer = await resolveOffer();
      try {
        localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
      } catch {
        // ignore
      }
      if (!offer || isSkipped(offer.version) || open) return;
      const done = () => {
        open = null;
      };
      const close = mountUpdateCard(host, offer, {
        onLater: done,
        onSkip: (v) => {
          setSkipped(v);
          done();
        },
        install: (v, onProgress) => desktopUpdateInstall(v, onProgress),
        onInstallState: (r) => {
          installing = r;
        },
      });
      open = () => {
        close();
        done();
      };
    },
  });
  sched.start();
  return () => {
    sched.stop();
    open?.();
  };
}
