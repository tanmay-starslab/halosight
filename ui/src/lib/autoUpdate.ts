/**
 * The one update UI: a header pill (states below) with a small popover.
 * Scheduled checks are silent. Signed builds download in the background and offer Restart to update;
 * unsigned builds can only link the installer, and the UI never claims otherwise.
 * Skipped version and last-check time live in localStorage.
 */
import { APP_VERSION } from '../data/catalog';
import { setManualUpdateCheck } from './updateBus';
import {
  checkForUpdates,
  desktopUpdateCheckDetailed,
  desktopUpdateDownload,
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

const VERSION_MAX_CHARS = 64;
const VERSION_RE = /^v?\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function normalizeVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > VERSION_MAX_CHARS) return null;
  return VERSION_RE.test(trimmed) ? trimmed : null;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

function sanitizeDelayMs(raw: number | undefined, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
    ? Math.min(raw, MAX_TIMEOUT_MS)
    : fallback;
}

/** Skip applies to exactly one version, so any newer release is offered again. */
export function isSkipped(version: string, store: KV | null = defaultStore()): boolean {
  if (typeof version !== 'string' || version.trim().length === 0) return false;
  try {
    return typeof store?.getItem === 'function' ? store.getItem(SKIPPED_KEY) === version : false;
  } catch {
    return false;
  }
}

export function setSkipped(version: string, store: KV | null = defaultStore()): void {
  if (typeof version !== 'string' || version.trim().length === 0) return;
  try {
    if (typeof store?.setItem === 'function') store.setItem(SKIPPED_KEY, version);
  } catch {
    // storage refused: the card simply shows again next time
  }
}

function httpsOr(href: unknown, fallback: string): string {
  if (typeof href !== 'string') return fallback;
  const trimmed = href.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      return fallback;
    }
    return parsed.href;
  } catch {
    return fallback;
  }
}

export interface ReleaseCheck {
  offer: UpdateOffer | null;
  /** False when the answer is "nothing found" because the lookup failed, not because we are current. */
  verified: boolean;
}

/** Signed install when the shell can do it, else the GitHub release lookup. */
export async function checkRelease(): Promise<ReleaseCheck> {
  let desk: { status: { enabled?: unknown; available?: unknown; version?: unknown; notes?: unknown } | null; error: string | null };
  try {
    const rawDesk = await desktopUpdateCheckDetailed();
    desk =
      rawDesk && typeof rawDesk === 'object'
        ? {
            status: rawDesk.status && typeof rawDesk.status === 'object' && !Array.isArray(rawDesk.status) ? rawDesk.status : null,
            error: typeof rawDesk.error === 'string' && rawDesk.error.length > 0 ? rawDesk.error : null,
          }
        : { status: null, error: 'Desktop updater check failed' };
  } catch {
    desk = { status: null, error: 'Desktop updater check failed' };
  }
  const st = desk.status;
  if (st?.enabled === true) {
    if (typeof st.available !== 'boolean') return { offer: null, verified: false };
    if (!st.available) return { offer: null, verified: true };
    const version = normalizeVersion(st.version);
    if (!version) return { offer: null, verified: false };
    const notes = typeof st.notes === 'string' ? st.notes : '';
    return {
      offer: { version, notes, kind: 'install', href: '', label: 'Restart to update' },
      verified: true,
    };
  }
  let res: Awaited<ReturnType<typeof checkForUpdates>> | null;
  try {
    const rawRes = await checkForUpdates();
    res = rawRes && typeof rawRes === 'object' && !Array.isArray(rawRes) ? rawRes : null;
  } catch {
    return { offer: null, verified: false };
  }
  if (!res) {
    return { offer: null, verified: false };
  }
  if (res.update_available !== true) {
    return {
      offer: null,
      verified:
        !desk.error &&
        res.status !== 'offline' &&
        res.status !== 'releases_page' &&
        res.status !== 'error',
    };
  }
  const version = normalizeVersion(res.latest_version);
  if (!version) {
    return { offer: null, verified: false };
  }
  const safeAssets = Array.isArray(res.assets)
    ? res.assets.flatMap((a) => {
        if (!a || typeof a !== 'object') return [];
        const name = (a as { name?: unknown }).name;
        const url = httpsOr((a as { url?: unknown }).url, '');
        return typeof name === 'string' && url ? [{ name, url }] : [];
      })
    : [];
  const safePlatform = typeof res.platform === 'string' ? res.platform : '';
  const safeArch = typeof res.arch === 'string' ? res.arch : '';
  const asset =
    isTauriRuntime() && safeAssets.length > 0 && safePlatform && safeArch
      ? pickInstallerAsset(safeAssets, safePlatform, safeArch)
      : undefined;
  const safeAssetHref = asset ? httpsOr(asset.url, '') : '';
  return {
    offer: {
      version,
      notes: typeof res.notes === 'string' ? res.notes : '',
      kind: 'download',
      href: safeAssetHref || httpsOr(res.release_url, RELEASES_URL),
      label: safeAssetHref ? 'Download' : 'Open Releases',
    },
    verified: true,
  };
}

/** Null means nothing to show (current, or the lookup failed). */
export async function resolveOffer(): Promise<UpdateOffer | null> {
  return (await checkRelease()).offer;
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
  let inFlight = 0;
  let generation = 0;
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const arm = (ms: number, gen: number) => {
    clearTimer();
    if (stopped || gen !== generation) return;
    timer = setTimeout(() => {
      void tick(gen);
    }, ms);
  };
  async function tick(gen: number): Promise<void> {
    if (stopped || gen !== generation) return;
    timer = null;
    let isBusy = false;
    try {
      isBusy = Boolean(o.busy?.());
    } catch (err) {
      console.debug('update scheduler busy check failed', err);
      isBusy = true;
    }
    if (inFlight === 0 && !isBusy) {
      inFlight++;
      try {
        await o.run();
      } catch (err) {
        console.debug('update check failed', err);
      } finally {
        inFlight--;
      }
    }
    if (!stopped && gen === generation) {
      arm(sanitizeDelayMs(o.intervalMs, CHECK_INTERVAL_MS), gen);
    }
  }
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      const gen = ++generation;
      arm(sanitizeDelayMs(o.firstDelayMs, FIRST_CHECK_DELAY_MS), gen);
    },
    stop() {
      stopped = true;
      generation++;
      clearTimer();
    },
  };
}

/** Release notes as DOM nodes built from text only: headings, bullets, plain lines. */
export function renderNotes(notes: string, maxLines = Infinity): HTMLElement {
  const box = document.createElement('div');
  box.className = 'cgs-update-notes';
  const text = typeof notes === 'string' ? notes : '';
  const limit = Number.isNaN(maxLines) ? Infinity : Math.max(0, maxLines);
  const clean = (s: string) =>
    s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim();
  let rows = 0;
  let cut = text.length > NOTES_MAX_CHARS;
  for (const raw of text.slice(0, NOTES_MAX_CHARS).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (rows >= limit) {
      cut = true;
      break;
    }
    rows++;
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
  if (cut) {
    const more = document.createElement('div');
    more.className = 'cgs-update-notes-more';
    more.textContent = '…';
    box.append(more);
  }
  return box;
}

/** Percent 0..100 while the size is known, else null. */
export function progressPercent(p: DesktopUpdateProgress): number | null {
  if (!p || typeof p !== 'object') return null;
  if (p.stage === 'downloaded') return 100;
  if (
    typeof p.total_bytes !== 'number' ||
    !Number.isFinite(p.total_bytes) ||
    p.total_bytes <= 0 ||
    typeof p.downloaded_bytes !== 'number' ||
    !Number.isFinite(p.downloaded_bytes)
  ) {
    return null;
  }
  return Math.min(100, Math.max(0, Math.round((p.downloaded_bytes / p.total_bytes) * 100)));
}

export type UpdateView =
  | { s: 'idle' }
  | { s: 'checking' }
  | { s: 'current'; verified: boolean }
  | { s: 'available'; offer: UpdateOffer; error?: string }
  | { s: 'downloading'; offer: UpdateOffer; pct: number | null }
  | { s: 'ready'; offer: UpdateOffer; restarting?: boolean; error?: string };

export interface UpdateDeps {
  check(): Promise<ReleaseCheck>;
  download(version: string, onProgress: (p: DesktopUpdateProgress) => void): Promise<void>;
  install(version: string): Promise<void>;
  isSkipped(version: string): boolean;
  skip(version: string): void;
  currentVersion: string;
}

export function pillLabel(v: UpdateView): string {
  switch (v.s) {
    case 'checking':
      return 'Checking';
    case 'current':
      return v.verified ? 'Up to date' : 'Could not check';
    case 'available':
      return 'Update available';
    case 'downloading':
      return v.pct === null ? 'Downloading' : `Downloading ${v.pct}%`;
    case 'ready':
      return v.restarting ? 'Restarting' : 'Restart to update';
    default:
      return '';
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface UpdateController {
  check(manual: boolean): Promise<void>;
  /** True while a check, download or restart is under way, or a finished download waits. */
  busy(): boolean;
  view(): UpdateView;
  dispose(): void;
}

/** Drives the header pill and its popover. The pill is hidden unless there is something to say. */
export function createUpdateController(
  pill: HTMLElement,
  deps: UpdateDeps,
  host: HTMLElement = document.body,
): UpdateController {
  const label = pill.querySelector<HTMLElement>('[data-slot="update-label"]') ?? pill;
  let view: UpdateView = { s: 'idle' };
  let pop: HTMLElement | null = null;
  let manualShown = false;
  let disposed = false;

  const set = (v: UpdateView) => {
    if (disposed) return;
    view = v;
    renderPill();
    if (pop) renderPop();
  };
  const offerOf = () => ('offer' in view ? view.offer : null);

  function renderPill() {
    // closePop() drops a manual "up to date" answer, so the pill is visible exactly when there is something to say.
    pill.hidden = view.s === 'idle';
    pill.dataset.state = view.s;
    label.textContent = pillLabel(view);
    pill.setAttribute('aria-expanded', String(Boolean(pop)));
    const o = offerOf();
    pill.setAttribute('data-tooltip', o ? `${pillLabel(view)}, HaloSight ${o.version}` : pillLabel(view) || 'Software update');
    pill.setAttribute('aria-label', pillLabel(view) || 'Software update');
  }

  function place() {
    if (!pop) return;
    const r = pill.getBoundingClientRect();
    const top = Number.isFinite(r.bottom) ? Math.round(r.bottom + 6) : 8;
    const vw =
      typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
        ? window.innerWidth
        : 0;
    const right = vw > 0 && Number.isFinite(r.right) ? Math.max(8, Math.round(vw - r.right)) : 8;
    pop.style.top = `${top}px`;
    pop.style.right = `${right}px`;
  }

  function button(text: string, cls: string, tip: string, on: () => void, disabled = false) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.disabled = disabled;
    b.setAttribute('data-tooltip', tip);
    b.addEventListener('click', on);
    return b;
  }

  function renderPop() {
    if (!pop) return;
    const hadFocus = pop.contains(document.activeElement);
    pop.replaceChildren();
    const o = offerOf();
    const title = document.createElement('div');
    title.className = 'cgs-update-title';
    title.textContent =
      view.s === 'checking'
        ? 'Checking for updates'
        : view.s === 'current'
          ? view.verified
            ? `HaloSight ${deps.currentVersion} is up to date`
            : 'Could not check for updates'
          : `HaloSight ${o?.version ?? ''}`;
    pop.append(title);
    if (typeof o?.notes === 'string' && o.notes.trim()) pop.append(renderNotes(o.notes, 5));

    const line = document.createElement('div');
    line.className = 'cgs-update-line';
    line.setAttribute('data-slot', 'update-line');
    if (view.s === 'available' && view.error) line.textContent = view.error;
    else if (view.s === 'available' && view.offer.kind === 'download') line.textContent = 'Automatic install is off for this build';
    else if (view.s === 'downloading') line.textContent = pillLabel(view);
    else if (view.s === 'ready' && view.error) line.textContent = view.error;
    else if (view.s === 'ready' && view.restarting) line.textContent = 'Restarting';
    pop.append(line);

    const row = document.createElement('div');
    row.className = 'cgs-update-actions';
    const close = () => closePop(true);
    const recheck = () => void api.check(true);
    if (view.s === 'available') {
      const { offer } = view;
      row.append(
        button('Skip this version', 'mini-pill-btn', `Do not offer ${offer.version} again`, () => {
          try {
            deps.skip(offer.version);
          } catch (err) {
            console.debug('skip update version failed', err);
          }
          set({ s: 'idle' });
          closePop(false);
        }),
      );
      if (offer.kind === 'install') {
        row.append(button('Retry', 'primary-btn', 'Download the update again', () => void startDownload(offer)));
      } else {
        const a = document.createElement('a');
        a.className = 'primary-btn';
        a.textContent = offer.label;
        a.href = httpsOr(offer.href, RELEASES_URL);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.setAttribute('data-tooltip', 'Opens the installer download in your browser');
        row.append(a);
      }
    } else if (view.s === 'ready') {
      row.append(button('Later', 'mini-pill-btn', 'Keep working, restart whenever you like', close, Boolean(view.restarting)));
      const offer = view.offer;
      row.append(button('Restart to update', 'primary-btn', 'Quit and reopen on the new version', () => void restart(offer), Boolean(view.restarting)));
    } else if (view.s === 'current') {
      row.append(button('Check again', 'mini-pill-btn', 'Look for updates again', recheck));
      row.append(button('Close', 'primary-btn', 'Close', close));
    }
    pop.append(row);
    if (hadFocus) pop.querySelector<HTMLElement>('.primary-btn')?.focus();
    place();
  }

  function onKey(e: KeyboardEvent) {
    const t = e.target as Node | null;
    const el = t instanceof HTMLElement ? t : null;
    // Typing Escape in a field belongs to that field; anywhere else it dismisses the popover.
    const free = !el || !(el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) || Boolean(pop?.contains(el));
    const locked = view.s === 'ready' && view.restarting;
    if (e.key === 'Escape' && !e.defaultPrevented && free && !locked) closePop(true);
  }
  function onPointer(e: Event) {
    const t = e.target as Node | null;
    if (t && !pop?.contains(t) && !pill.contains(t)) closePop(false);
  }

  function openPop(focus: boolean) {
    if (pop) return;
    pop = document.createElement('div');
    pop.className = 'cgs-update-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Software update');
    host.append(pop);
    // Same rule as the app's other transient surfaces: window-level, registered after the app's own Escape handler.
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('resize', place);
    renderPill();
    renderPop();
    if (focus) pop.querySelector<HTMLElement>('.primary-btn, button')?.focus();
  }

  function closePop(restoreFocus: boolean) {
    if (!pop) return;
    const inside = pop.contains(document.activeElement);
    pop.remove();
    pop = null;
    window.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('resize', place);
    if (manualShown && (view.s === 'current' || view.s === 'checking')) {
      manualShown = false;
      if (view.s === 'current') view = { s: 'idle' };
    }
    renderPill();
    if (restoreFocus && inside && !pill.hidden) pill.focus();
  }

  async function startDownload(offer: UpdateOffer) {
    set({ s: 'downloading', offer, pct: null });
    try {
      await deps.download(offer.version, (p) => {
        if (!disposed && view.s === 'downloading' && view.offer === offer) {
          set({ s: 'downloading', offer, pct: progressPercent(p) });
        }
      });
      set({ s: 'ready', offer });
    } catch (err) {
      set({ s: 'available', offer, error: `Download failed: ${errText(err)}` });
    }
  }

  async function restart(offer: UpdateOffer) {
    set({ s: 'ready', offer, restarting: true });
    try {
      await deps.install(offer.version);
    } catch (err) {
      set({ s: 'ready', offer, error: `Restart failed: ${errText(err)}` });
    }
  }

  const onPillClick = () => {
    if (disposed) return;
    if (pop) closePop(true);
    else openPop(true);
  };

  const api: UpdateController = {
    busy: () => view.s === 'checking' || view.s === 'downloading' || view.s === 'ready',
    view: () => view,
    async check(manual) {
      if (disposed) return;
      if (api.busy() && view.s !== 'checking') {
        if (manual) openPop(true);
        return;
      }
      if (view.s === 'checking') return;
      if (manual) {
        manualShown = true;
        set({ s: 'checking' });
        openPop(false);
      }
      let res: ReleaseCheck;
      try {
        const raw = await deps.check();
        if (!raw || typeof raw !== 'object') {
          res = { offer: null, verified: false };
        } else if (raw.offer) {
          const rawOffer =
            typeof raw.offer === 'object' && !Array.isArray(raw.offer) ? raw.offer : null;
          const version = rawOffer ? normalizeVersion(rawOffer.version) : null;
          const kind =
            rawOffer && (rawOffer.kind === 'install' || rawOffer.kind === 'download')
              ? rawOffer.kind
              : null;
          if (!rawOffer || !version || !kind) {
            res = { offer: null, verified: false };
          } else {
            const fallbackLabel = kind === 'install' ? 'Restart to update' : 'Download';
            const rawLabel = typeof rawOffer.label === 'string' ? rawOffer.label.trim() : '';
            res = {
              offer: {
                version,
                notes: typeof rawOffer.notes === 'string' ? rawOffer.notes : '',
                kind,
                href: kind === 'download' ? httpsOr(rawOffer.href, RELEASES_URL) : '',
                label: rawLabel.length > 0 ? rawLabel : fallbackLabel,
              },
              verified: Boolean(raw.verified),
            };
          }
        } else {
          res = { offer: null, verified: Boolean(raw.verified) };
        }
      } catch (err) {
        console.debug('update check failed', err);
        res = { offer: null, verified: false };
      }
      if (disposed) return;
      if (!res.offer) {
        if (manual) {
          set({ s: 'current', verified: res.verified });
          if (pop && (!document.activeElement || document.activeElement === document.body)) {
            pop.querySelector<HTMLElement>('.primary-btn, button')?.focus();
          }
        } else if (res.verified) {
          set({ s: 'idle' });
        }
        return;
      }
      // Manual checks ignore Skip; scheduled ones respect it.
      let skipped = false;
      if (!manual) {
        try {
          skipped = Boolean(deps.isSkipped(res.offer.version));
        } catch (err) {
          console.debug('skip lookup failed', err);
        }
      }
      if (skipped) {
        set({ s: 'idle' });
        return;
      }
      set({ s: 'available', offer: res.offer });
      if (res.offer.kind === 'install') void startDownload(res.offer);
      // A manual check opened the popover with no focus yet: hand it over unless the user is typing elsewhere.
      if (manual && pop && (!document.activeElement || document.activeElement === document.body)) {
        pop.querySelector<HTMLElement>('.primary-btn, button')?.focus();
      }
    },
    dispose() {
      if (disposed) return;
      closePop(false);
      disposed = true;
      pill.removeEventListener('click', onPillClick);
    },
  };

  pill.addEventListener('click', onPillClick);
  renderPill();
  return api;
}

export function realDeps(): UpdateDeps {
  return {
    check: checkRelease,
    download: desktopUpdateDownload,
    install: (v) => desktopUpdateInstall(v),
    isSkipped: (v) => isSkipped(v),
    skip: (v) => setSkipped(v),
    currentVersion: APP_VERSION,
  };
}

/** Mounts the pill controller. Scheduled checks run in the desktop main window only. Returns a disposer. */
export function startAutoUpdate(
  pill: HTMLElement | null =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>('[data-slot="update-pill"]')
      : null,
  deps: UpdateDeps = realDeps(),
): () => void {
  if (!pill) return () => {};
  const ctl = createUpdateController(pill, deps);
  setManualUpdateCheck(() => void ctl.check(true));
  const scheduled =
    isTauriRuntime() &&
    typeof document !== 'undefined' &&
    document.documentElement?.dataset?.popout !== 'true';
  const sched = createUpdateScheduler({
    busy: () => ctl.busy(),
    run: async () => {
      await ctl.check(false);
      try {
        localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
      } catch {
        // ignore
      }
    },
  });
  if (scheduled) sched.start();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    sched.stop();
    setManualUpdateCheck(null);
    ctl.dispose();
  };
}
