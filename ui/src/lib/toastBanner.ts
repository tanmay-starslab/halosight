import '../styles/cgs-toast.css';

/**
 * Lazily mounts and displays the ephemeral top-right frosted liquid-glass toast
 * so its DOM subtree and stylesheet (`cgs-toast.css`) stay off the critical startup path.
 */
export function createLazyToastRenderer(root: HTMLElement): (message: string, sub?: string) => void {
  const toastEl = document.createElement('div');
  toastEl.className = 'cgs-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  toastEl.setAttribute('aria-atomic', 'true');
  root.appendChild(toastEl);

  let hideTimer: number | null = null;
  return (message: string, sub?: string) => {
    toastEl.innerHTML = '';
    const dot = document.createElement('span');
    dot.className = 'cgs-toast-dot';
    dot.setAttribute('aria-hidden', 'true');
    const mainSpan = document.createElement('span');
    mainSpan.className = 'cgs-toast-text';
    mainSpan.textContent = message;
    toastEl.append(dot, mainSpan);
    if (sub) {
      const subSpan = document.createElement('span');
      subSpan.className = 'cgs-toast-sub mono';
      subSpan.textContent = sub;
      toastEl.appendChild(subSpan);
    }

    toastEl.classList.add('visible');
    if (hideTimer !== null) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      toastEl.classList.remove('visible');
      hideTimer = null;
    }, 2400);
  };
}
