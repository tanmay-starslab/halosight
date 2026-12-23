/** Lets the menu, palette, header and Settings talk to the update UI without importing it. */
/** quiet: the caller shows the answer itself, so the header popover stays closed. */
type ManualCheck = (quiet: boolean) => void;

let handler: ManualCheck | null = null;
let pending: { quiet: boolean } | null = null;

function invokeSafely(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.debug('manual update check failed', err);
  }
}

export function setManualUpdateCheck(fn: ManualCheck | null): void {
  if (typeof fn !== 'function') {
    handler = null;
    pending = null;
    return;
  }
  handler = fn;
  if (pending) {
    const { quiet } = pending;
    pending = null;
    invokeSafely(() => fn(quiet));
  }
}

/** Runs the check now, or as soon as the update UI has loaded. */
export function requestUpdateCheck(quiet = false): void {
  const active = handler;
  if (active) invokeSafely(() => active(quiet));
  else pending = { quiet: quiet && (pending?.quiet ?? true) };
}

/** What the header pill says, for other surfaces. `version` is set while a newer version is on offer. */
export interface UpdateStatus {
  label: string;
  version: string | null;
}

let status: UpdateStatus = { label: '', version: null };
const listeners = new Set<(s: UpdateStatus) => void>();

export function publishUpdateStatus(next: UpdateStatus): void {
  if (next.label === status.label && next.version === status.version) return;
  status = next;
  for (const fn of [...listeners]) invokeSafely(() => fn(next));
}

/** Calls `fn` now and on every change. Returns the unsubscriber. */
export function onUpdateStatus(fn: (s: UpdateStatus) => void): () => void {
  listeners.add(fn);
  invokeSafely(() => fn(status));
  return () => void listeners.delete(fn);
}
