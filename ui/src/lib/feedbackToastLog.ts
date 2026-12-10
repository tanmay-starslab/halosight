/** Remembers the latest error-like toast so a bug report can mention it. Kept tiny: imported by the toast controller. */
const ERROR_TOAST = /fail|error|could not|couldn't|unable|unavailable|denied|timed out|invalid/i;
let lastErrorToast = '';

export function noteToastForFeedback(message: string, sub?: string | readonly string[]): void {
  const text = [message, ...(sub === undefined ? [] : typeof sub === 'string' ? [sub] : sub)].join(' ');
  if (ERROR_TOAST.test(text)) lastErrorToast = text;
}

export function getLastErrorToast(): string {
  return lastErrorToast;
}
