import { isTauriRuntime } from '../api/coreClient';
import { APP_VERSION } from '../data/catalog';
import { AUTO_CHECK_KEY, LAST_CHECK_KEY, SKIPPED_KEY, readUpdateKey, writeUpdateKey } from '../lib/autoUpdate';
import { onUpdateStatus, requestUpdateCheck, type UpdateStatus } from '../lib/updateBus';

function lastCheckText(): string {
  const ms = Number(readUpdateKey(LAST_CHECK_KEY));
  if (!(ms > 0) || Number.isNaN(new Date(ms).getTime())) return 'Not checked yet';
  return `Last checked ${new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`;
}

/**
 * "Updates" block for Settings: version, check now, automatic checks, skipped version.
 * Mounts into one host element, like ManagedEnvsSection. `closeSettings` runs before the header
 * popover opens, because that popover holds the notes and the download or restart button.
 */
export class UpdateSettingsSection {
  private readonly unsubscribe: () => void;

  constructor(
    private readonly host: HTMLElement,
    private readonly closeSettings?: () => void,
  ) {
    const auto = isTauriRuntime();
    host.innerHTML = `
      <div class="settings-row" data-search-row data-search-keywords="updates version check now release last checked">
        <div class="settings-row-text">
          <div class="settings-row-title">HaloSight ${APP_VERSION}</div>
          <div class="settings-row-sub" data-slot="update-status" role="status"></div>
        </div>
        <button type="button" class="mini-pill-btn" data-update-action="check">Check now</button>
      </div>
      <div class="settings-row" data-search-row data-search-keywords="updates automatic check background">
        <div class="settings-row-text">
          <div class="settings-row-title">Check Automatically</div>
          <div class="settings-row-sub">${auto ? 'Shortly after launch, then every 6 hours.' : 'Desktop app only.'}</div>
        </div>
        <button type="button" role="switch" class="settings-switch" data-update-action="auto" aria-label="Check for updates automatically"${auto ? '' : ' disabled'}><span class="settings-switch-thumb" aria-hidden="true"></span></button>
      </div>
      <div class="settings-row" data-slot="update-skipped" data-search-row data-search-keywords="updates skipped version clear">
        <div class="settings-row-text">
          <div class="settings-row-title">Skipped Version</div>
          <div class="settings-row-sub" data-slot="update-skipped-version"></div>
        </div>
        <button type="button" class="mini-pill-btn" data-update-action="clear-skip">Clear</button>
      </div>`;
    host.addEventListener('click', this.onClick);
    this.unsubscribe = onUpdateStatus((s) => this.render(s));
  }

  destroy(): void {
    this.unsubscribe();
    this.host.removeEventListener('click', this.onClick);
  }

  private status: UpdateStatus = { label: '', version: null };

  private el<T extends HTMLElement>(sel: string): T {
    return this.host.querySelector<T>(sel)!;
  }

  private readonly onClick = (ev: Event) => {
    const btn = (ev.target as Element | null)?.closest<HTMLButtonElement>('[data-update-action]');
    if (!btn || btn.disabled) return;
    switch (btn.dataset.updateAction) {
      case 'check':
        if (this.status.version) {
          this.closeSettings?.();
          requestUpdateCheck();
        } else {
          requestUpdateCheck(true);
        }
        return;
      case 'auto':
        writeUpdateKey(AUTO_CHECK_KEY, readUpdateKey(AUTO_CHECK_KEY) === 'off' ? null : 'off');
        break;
      case 'clear-skip':
        writeUpdateKey(SKIPPED_KEY, null);
        this.el<HTMLButtonElement>('[data-update-action="check"]').focus();
        break;
    }
    this.render();
  };

  /** Also call when Settings opens: Skip in the header popover changes what is stored. */
  render(status: UpdateStatus = this.status): void {
    this.status = status;
    const { label, version } = status;
    this.el('[data-slot="update-status"]').textContent = version ? `${label}, version ${version}` : label || lastCheckText();
    this.el('[data-update-action="check"]').textContent = version ? 'View update' : 'Check now';
    const on = isTauriRuntime() && readUpdateKey(AUTO_CHECK_KEY) !== 'off';
    const sw = this.el('[data-update-action="auto"]');
    sw.classList.toggle('is-checked', on);
    sw.setAttribute('aria-checked', String(on));
    const skipped = readUpdateKey(SKIPPED_KEY);
    this.el('[data-slot="update-skipped"]').hidden = !skipped;
    this.el('[data-slot="update-skipped-version"]').textContent = skipped ? `${skipped} is not offered` : '';
  }
}
