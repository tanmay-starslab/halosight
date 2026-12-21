/** Lets the menu, palette and header ask for a manual update check without importing the update UI. */
let handler: (() => void) | null = null;
let pending = false;

function invokeSafely(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.debug('manual update check failed', err);
  }
}

export function setManualUpdateCheck(fn: (() => void) | null): void {
  if (typeof fn !== 'function') {
    handler = null;
    pending = false;
    return;
  }
  handler = fn;
  if (pending) {
    pending = false;
    invokeSafely(fn);
  }
}

/** Runs the check now, or as soon as the update UI has loaded. */
export function requestUpdateCheck(): void {
  const active = handler;
  if (active) invokeSafely(active);
  else pending = true;
}
