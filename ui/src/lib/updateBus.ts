/** Lets the menu, palette and header ask for a manual update check without importing the update UI. */
let handler: (() => void) | null = null;
let pending = false;

export function setManualUpdateCheck(fn: (() => void) | null): void {
  handler = fn;
  if (fn && pending) {
    pending = false;
    fn();
  }
}

/** Runs the check now, or as soon as the update UI has loaded. */
export function requestUpdateCheck(): void {
  if (handler) handler();
  else pending = true;
}
