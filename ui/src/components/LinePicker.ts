/**
 * Line picker popover for the Spectra pane: search, element or band grouping, presets and
 * favorites. Checking lines shows only those; with nothing checked every available line is shown.
 *
 * Interface
 * ---------
 * - `setLines(lines, redshift)`: the host builds `PickerLine[]`. The picker never reads the
 *   catalog or the spectra itself. `setMissing` names picked lines that are not drawn yet; while
 *   they are being generated "Show all" is "Cancel".
 * - A row is selectable unless `availability === 'unavailable'`; `tag` is printed in the row
 *   (for example `library` or `on the fly`), `reason` is the tooltip of a disabled row.
 * - `onChange(ids | null)` is the only output: line ids in list order, null for "show all".
 * - Favorites are stored by `lib/lineSelection.ts` under their own storage key.
 *
 * Keyboard: Arrow Down from the search box enters the list, Arrow Up and Down move between
 * lines, Space or Enter toggles a line, Arrow Right reaches its star, Escape closes.
 */
import '../styles/line-picker.css';
import { escapeHtml } from '../utils/mathFormat';
import {
  LINE_PRESETS,
  groupLines,
  linePresetHint,
  loadLineFavorites,
  presetLineIds,
  sameLineIds,
  saveLineFavorites,
  searchLines,
  type LineGrouping,
  type LinePresetId,
  type PickerLine,
} from '../lib/lineSelection';

export interface LinePickerOptions {
  onChange: (ids: string[] | null) => void;
  onClose?: () => void;
  /** Stop generating the lines last passed to `setMissing`. */
  onCancel?: () => void;
}

function formatWavelength(a: number): string {
  return `${a >= 100 ? a.toFixed(2) : a.toFixed(3)} Å`;
}

export class LinePicker {
  readonly el: HTMLElement;
  private readonly opts: LinePickerOptions;
  private readonly searchEl: HTMLInputElement;
  private readonly listEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly clearBtn: HTMLButtonElement;
  private lines: PickerLine[] = [];
  private redshift = 0;
  private selected: string[] | null = null;
  private favorites: string[] = loadLineFavorites();
  private grouping: LineGrouping = 'element';
  private openState = false;
  private missing: ReadonlySet<string> = new Set();
  private generating = false;

  constructor(opts: LinePickerOptions) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'line-picker';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Lines shown');
    this.el.hidden = true;
    this.el.innerHTML = `
      <input type="search" class="line-picker-search" data-lp="search" placeholder="Ion, element or wavelength" aria-label="Search lines" autocomplete="off" spellcheck="false" />
      <div class="line-picker-presets" role="group" aria-label="Line presets">
        ${LINE_PRESETS.map((p) => `<button type="button" class="line-picker-chip" data-lp-preset="${p.id}" aria-pressed="false">${p.label}</button>`).join('')}
      </div>
      <div class="line-picker-bar">
        <div class="segmented" role="group" aria-label="Group lines by">
          <button type="button" class="segmented-btn active" data-lp-group="element" aria-pressed="true" data-tooltip="Group lines by element">Element</button>
          <button type="button" class="segmented-btn" data-lp-group="band" aria-pressed="false" data-tooltip="Group lines by spectral band">Band</button>
        </div>
        <span class="line-picker-status mono" data-lp="status" aria-live="polite"></span>
        <button type="button" class="line-picker-clear" data-lp="clear" data-tooltip="Show every available line">Show all</button>
      </div>
      <div class="line-picker-list" data-lp="list"></div>
    `;
    this.searchEl = this.el.querySelector('[data-lp="search"]')!;
    this.listEl = this.el.querySelector('[data-lp="list"]')!;
    this.statusEl = this.el.querySelector('[data-lp="status"]')!;
    this.clearBtn = this.el.querySelector('[data-lp="clear"]')!;

    this.searchEl.addEventListener('input', () => this.renderList());
    this.clearBtn.addEventListener('click', () => (this.generating ? this.opts.onCancel?.() : this.commit(null)));
    this.el.addEventListener('click', (e) => this.handleClick(e));
    this.el.addEventListener('change', (e) => {
      const id = (e.target as HTMLElement | null)?.dataset?.lpLine;
      if (id) this.toggle(id);
    });
    this.el.addEventListener('keydown', (e) => this.handleKeyDown(e));
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.openState) return;
    this.openState = true;
    // A reopened picker starts from the full list: typing would otherwise append to the last search.
    if (this.searchEl.value) {
      this.searchEl.value = '';
      this.renderList();
    }
    this.el.hidden = false;
    this.searchEl.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.el.hidden = true;
    this.opts.onClose?.();
  }

  setLines(lines: readonly PickerLine[], redshift: number): void {
    const z = Number.isFinite(redshift) && redshift > 0 ? redshift : 0;
    const same =
      z === this.redshift &&
      lines.length === this.lines.length &&
      lines.every((l, i) => l.id === this.lines[i].id && l.availability === this.lines[i].availability && l.tag === this.lines[i].tag && l.reason === this.lines[i].reason);
    if (same) return;
    this.lines = [...lines];
    this.redshift = z;
    this.renderList();
  }

  setSelection(ids: readonly string[] | null | undefined): void {
    const next = ids && ids.length > 0 ? [...ids] : null;
    if (sameLineIds(next, this.selected)) return;
    this.selected = next;
    this.syncState();
  }

  /** Picked lines that are not drawn: being generated, or failed when `generating` is false. */
  setMissing(ids: readonly string[], generating: boolean): void {
    if (generating === this.generating && ids.length === this.missing.size && ids.every((id) => this.missing.has(id))) return;
    this.missing = new Set(ids);
    this.generating = generating;
    this.syncState();
  }

  destroy(): void {
    this.el.remove();
  }

  private commit(ids: string[] | null): void {
    // Stored in list order so the same picks always give the same value.
    const order = new Map(this.lines.map((l, i) => [l.id, i]));
    const next =
      ids && ids.length > 0
        ? [...new Set(ids)].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity))
        : null;
    this.selected = next;
    this.syncState();
    this.opts.onChange(next);
  }

  private toggle(id: string): void {
    const cur = this.selected ?? [];
    this.commit(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  }

  private toggleFavorite(id: string): void {
    this.favorites = this.favorites.includes(id)
      ? this.favorites.filter((x) => x !== id)
      : [...this.favorites, id];
    saveLineFavorites(this.favorites);
    this.syncState();
  }

  private handleClick(e: MouseEvent): void {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-lp-preset], [data-lp-group], [data-lp-star]');
    if (!target || (target as HTMLButtonElement).disabled) return;
    if (target.dataset.lpPreset) {
      this.commit(presetLineIds(target.dataset.lpPreset as LinePresetId, this.lines, this.redshift, this.favorites));
    } else if (target.dataset.lpGroup) {
      this.grouping = target.dataset.lpGroup === 'band' ? 'band' : 'element';
      this.renderList();
    } else if (target.dataset.lpStar) {
      this.toggleFavorite(target.dataset.lpStar);
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    const boxes = Array.from(this.listEl.querySelectorAll<HTMLInputElement>('input[data-lp-line]:not(:disabled)'));
    const row = target.closest<HTMLElement>('.line-picker-row');
    const box = row?.querySelector<HTMLInputElement>('input[data-lp-line]') ?? null;
    let next: HTMLElement | null | undefined;
    if (target === this.searchEl) {
      if (e.key === 'ArrowDown') next = boxes[0];
    } else if (row && box) {
      const i = boxes.indexOf(box);
      if (e.key === 'Enter' && target === box) {
        e.preventDefault();
        box.click();
        return;
      }
      if (e.key === 'ArrowDown') next = boxes[i + 1] ?? box;
      else if (e.key === 'ArrowUp') next = i > 0 ? boxes[i - 1] : this.searchEl;
      else if (e.key === 'Home') next = boxes[0];
      else if (e.key === 'End') next = boxes[boxes.length - 1];
      else if (e.key === 'ArrowRight') next = row.querySelector<HTMLElement>('[data-lp-star]');
      else if (e.key === 'ArrowLeft') next = box.disabled ? null : box;
    }
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    next.focus();
  }

  private renderList(): void {
    for (const btn of Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-lp-group]'))) {
      const on = btn.dataset.lpGroup === this.grouping;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    const groups = groupLines(searchLines(this.lines, this.searchEl.value), this.grouping);
    this.listEl.innerHTML =
      groups.length === 0
        ? '<p class="line-picker-empty">No line matches</p>'
        : groups
            .map(
              (g) => `
        <div class="line-picker-group" role="group" aria-label="${escapeHtml(g.label)}">
          <div class="line-picker-group-head">${escapeHtml(g.label)}</div>
          ${g.lines.map((l) => this.rowHtml(l)).join('')}
        </div>`,
            )
            .join('');
    this.syncState();
  }

  private rowHtml(l: PickerLine): string {
    const id = escapeHtml(l.id);
    const label = escapeHtml(l.label);
    const tip = l.reason || l.note;
    return `
      <div class="line-picker-row" data-lp-row="${id}">
        <label class="line-picker-pick"${tip ? ` data-tooltip="${escapeHtml(tip)}"` : ''}>
          <input type="checkbox" data-lp-line="${id}" />
          <span class="line-picker-name">${label}</span>
          <span class="line-picker-num mono">${formatWavelength(l.wavelengthA)}</span>
          ${l.fOsc !== undefined ? `<span class="line-picker-num mono"><i>f</i>${l.fOsc.toPrecision(3)}</span>` : ''}
          ${l.tag ? `<span class="line-picker-tag">${escapeHtml(l.tag)}</span>` : ''}
        </label>
        <button type="button" class="line-picker-star" data-lp-star="${id}" aria-pressed="false" aria-label="Favorite ${label}" data-tooltip="Favorite" tabindex="-1">★</button>
      </div>`;
  }

  /** Updates checks, stars, presets and the status line in place, so focus is never lost. */
  private syncState(): void {
    const picked = new Set(this.selected ?? []);
    const favs = new Set(this.favorites);
    const byId = new Map(this.lines.map((l) => [l.id, l]));
    for (const row of Array.from(this.listEl.querySelectorAll<HTMLElement>('[data-lp-row]'))) {
      const id = row.dataset.lpRow ?? '';
      const off = byId.get(id)?.availability === 'unavailable';
      const box = row.querySelector<HTMLInputElement>('input[data-lp-line]');
      if (box) {
        box.checked = picked.has(id);
        // A picked line that this data lacks stays uncheckable.
        box.disabled = off && !picked.has(id);
      }
      row.classList.toggle('is-off', off);
      row.querySelector('[data-lp-star]')?.setAttribute('aria-pressed', String(favs.has(id)));
    }

    const inData = this.lines.filter((l) => l.availability === 'available').length;
    const shown = this.lines.filter((l) => l.availability !== 'unavailable' && picked.has(l.id) && !this.missing.has(l.id));
    this.statusEl.textContent = this.generating
      ? `Generating ${this.missing.size}`
      : picked.size === 0
        ? `All ${inData} shown`
        : shown.length === 0
          ? // Kept short: the status has about 145 px beside the group toggle and "Show all".
            `None here, all ${inData} shown`
          : shown.some((l) => l.availability === 'on-the-fly')
            ? `${shown.length} shown`
            : `${shown.length} of ${inData} shown`;
    this.clearBtn.disabled = picked.size === 0;
    this.clearBtn.textContent = this.generating ? 'Cancel' : 'Show all';
    this.clearBtn.dataset.tooltip = this.generating ? 'Stop generating and unpick these lines' : 'Show every available line';

    for (const chip of Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-lp-preset]'))) {
      const presetId = chip.dataset.lpPreset as LinePresetId;
      const ids = presetLineIds(presetId, this.lines, this.redshift, this.favorites);
      chip.disabled = ids.length === 0;
      chip.dataset.tooltip = ids.length === 0 ? 'No such line in this data' : linePresetHint(presetId, this.redshift);
      chip.setAttribute('aria-pressed', String(ids.length > 0 && ids.length === picked.size && ids.every((id) => picked.has(id))));
    }
  }
}
