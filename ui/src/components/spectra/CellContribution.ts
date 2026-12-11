/**
 * Cell contribution strip of the Spectra pane: for the selected velocity window, which cells of the
 * sightline produce the absorption and by how much. A path strip (distance along the ray, bar height
 * = share of the window optical depth, colour = log T or log n_H), a compact top-cell table, and a CSV
 * export. Hovering or focusing a cell reports it through `onHover` so the pane can draw the cell's own
 * footprint on the spectrum and mark its position on the 3D ray.
 */
import {
  CELL_COLOR_RANGE,
  CELL_CSV_HEADERS,
  cellCsvRows,
  cellRampColor,
  topShare,
  type AttributedCell,
  type CellAttribution,
  type CellColorBy,
} from '../../lib/cellContribution';
import { downloadCsvFile } from '../../lib/exportUtils';

export type CellViewState =
  | { kind: 'hidden' }
  | { kind: 'unavailable'; reason: string; provenance: string }
  | {
      kind: 'ready';
      /** Stable id of the request (ray, ion, window); an unchanged key keeps the loaded data. */
      key: string;
      ionLabel: string;
      load: (signal: AbortSignal) => Promise<CellAttribution>;
    };

export interface CellContributionOptions {
  onHover: (cell: AttributedCell | null, data: CellAttribution | null) => void;
}

const COLOR_LABEL: Record<CellColorBy, string> = { logT: 'T', logNh: 'nH' };
const COLOR_NAME: Record<CellColorBy, string> = { logT: 'log T [K]', logNh: 'log nH [cm⁻³]' };
const TABLE_COLUMNS: readonly (readonly [string, string])[] = [
  ['Share', '%'],
  ['log T', 'K'],
  ['log nH', 'cm⁻³'],
  ['log Z', 'Zsun'],
  ['v', 'km/s'],
  ['s', 'kpc'],
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const f1 = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : 'n/a');
const f2 = (x: number): string => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');
const pct = (fr: number): string => {
  const p = fr * 100;
  return p >= 10 ? p.toFixed(0) : p >= 1 ? p.toFixed(1) : p.toFixed(2);
};

export class CellContribution {
  readonly el: HTMLElement;
  private state: CellViewState = { kind: 'hidden' };
  private key = '';
  private ionLabel = '';
  private data: CellAttribution | null = null;
  private status: 'idle' | 'loading' | 'error' = 'idle';
  private errorMsg = '';
  private ctrl: AbortController | null = null;
  private colorBy: CellColorBy = 'logT';
  private hoverIdx: number | null = null;
  private loader: ((signal: AbortSignal) => Promise<CellAttribution>) | null = null;

  constructor(private readonly opts: CellContributionOptions) {
    this.el = el('section', 'spectra-cells');
    this.el.setAttribute('data-slot', 'cell-contribution');
    this.el.setAttribute('aria-label', 'Cells contributing to the selected window');
    this.el.hidden = true;
    this.el.addEventListener('pointerleave', () => this.setHover(null));
  }

  /** Apply the pane's state; requests the attribution lazily and only when the key changes. */
  setState(next: CellViewState): void {
    this.state = next;
    if (next.kind !== 'ready') {
      this.abort();
      this.key = '';
      this.data = null;
      this.status = 'idle';
      this.setHover(null);
    } else if (next.key !== this.key) {
      this.abort();
      this.key = next.key;
      this.ionLabel = next.ionLabel;
      this.loader = next.load;
      this.data = null;
      this.setHover(null);
      this.start();
    }
    this.render();
  }

  destroy(): void {
    this.abort();
    this.el.remove();
  }

  private abort(): void {
    this.ctrl?.abort();
    this.ctrl = null;
  }

  private start(): void {
    const load = this.loader;
    if (!load) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.status = 'loading';
    load(ctrl.signal).then(
      (d) => {
        if (ctrl.signal.aborted) return;
        this.data = d;
        this.status = 'idle';
        this.render();
      },
      (err: unknown) => {
        if (ctrl.signal.aborted) return;
        this.status = 'error';
        this.errorMsg = err instanceof Error ? err.message.slice(0, 120) : 'Request failed';
        this.render();
      },
    );
  }

  private setHover(idx: number | null): void {
    if (idx === this.hoverIdx) return;
    this.hoverIdx = idx;
    this.el.querySelectorAll('[data-cell-idx]').forEach((n) => {
      n.classList.toggle('is-hover', idx !== null && n.getAttribute('data-cell-idx') === String(idx));
    });
    const cell = idx !== null && this.data ? (this.data.cells[idx] ?? null) : null;
    this.opts.onHover(cell, this.data);
  }

  private tip(c: AttributedCell, d: CellAttribution): [string, string] {
    return [
      `${pct(c.fraction)}% of the window optical depth`,
      `log T ${f2(c.logT)} K\nlog nH ${f2(c.logNh)} cm⁻³\nlog Z ${f2(c.logZ)} Zsun\nv ${f1(c.vLosKms)} km/s\ns ${f1(c.sKpc)} kpc\nTop 5 cells hold ${pct(topShare(d.cells, 5))}%`,
    ];
  }

  private render(): void {
    const s = this.state;
    this.el.hidden = s.kind === 'hidden';
    this.el.classList.toggle('is-note', s.kind === 'unavailable');
    this.el.replaceChildren();
    if (s.kind === 'hidden') return;
    if (s.kind === 'unavailable') {
      this.el.append(el('span', 'spectra-cells-title', 'Cell data unavailable'));
      this.el.append(el('span', 'spectra-cells-note', s.reason));
      this.el.append(el('span', 'spectra-cells-note', s.provenance));
      return;
    }
    const d = this.data;
    const head = el('div', 'spectra-cells-head');
    const win = d ? `${f1(d.vLoKms)} to ${f1(d.vHiKms)} km/s` : '';
    head.append(el('span', 'spectra-cells-title', `${this.ionLabel} ${win}`.trim()));
    if (d) {
      const n = d.cells.length;
      head.append(
        el(
          'span',
          'spectra-cells-note',
          d.numContributing > n ? `${n} of ${d.numContributing} cells` : `${n} cells`,
        ),
      );
    } else if (this.status === 'loading') {
      head.append(el('span', 'spectra-cells-note', 'Tracing cells'));
    }
    head.append(el('span', 'spectra-cells-spacer'));
    head.append(this.renderColorToggle());
    const csv = el('button', 'icon-btn-flat spectra-cells-csv', 'CSV');
    csv.type = 'button';
    csv.setAttribute('data-action', 'cells-csv');
    csv.setAttribute('data-tip-title', 'Export cells');
    csv.setAttribute('data-tip', 'CSV of the listed cells: share, tau, path, T, nH, Z, line-of-sight velocity.');
    csv.disabled = !d || d.cells.length === 0;
    csv.addEventListener('click', () => this.exportCsv());
    head.append(csv);
    this.el.append(head);

    const body = el('div', 'spectra-cells-body');
    if (this.status === 'error') {
      const msg = el('div', 'spectra-cells-state');
      msg.append(el('span', undefined, `Could not trace cells: ${this.errorMsg}`));
      const retry = el('button', 'icon-btn-flat', 'Retry');
      retry.type = 'button';
      retry.setAttribute('data-action', 'cells-retry');
      retry.addEventListener('click', () => {
        this.abort();
        this.start();
        this.render();
      });
      msg.append(retry);
      body.append(msg);
    } else if (!d) {
      body.append(el('div', 'spectra-cells-state', 'Tracing cells'));
    } else if (d.cells.length === 0) {
      body.append(el('div', 'spectra-cells-state', 'No cell absorbs in this window'));
    } else {
      body.append(this.renderStrip(d), this.renderTable(d));
    }
    this.el.append(body);
  }

  private renderColorToggle(): HTMLElement {
    const g = el('div', 'spectra-cells-color');
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', 'Bar colour');
    (['logT', 'logNh'] as const).forEach((k) => {
      const b = el('button', 'icon-btn-flat', COLOR_LABEL[k]);
      b.type = 'button';
      b.setAttribute('data-color-by', k);
      b.setAttribute('aria-pressed', String(this.colorBy === k));
      b.setAttribute('data-tip-title', `Colour by ${COLOR_NAME[k]}`);
      b.addEventListener('click', () => {
        if (this.colorBy === k) return;
        this.colorBy = k;
        this.render();
      });
      g.append(b);
    });
    const [lo, hi] = CELL_COLOR_RANGE[this.colorBy];
    const legend = el('span', 'spectra-cells-legend mono');
    legend.setAttribute('aria-hidden', 'true');
    const ramp = el('span', 'spectra-cells-ramp');
    ramp.style.background = `linear-gradient(90deg, ${[0, 0.25, 0.5, 0.75, 1]
      .map((f) => cellRampColor(lo + f * (hi - lo), this.colorBy))
      .join(',')})`;
    legend.append(el('span', undefined, String(lo)), ramp, el('span', undefined, String(hi)));
    g.append(legend);
    return g;
  }

  private renderStrip(d: CellAttribution): HTMLElement {
    const wrap = el('div', 'spectra-cells-strip');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Cells along the ray, height is share of optical depth');
    const track = el('div', 'spectra-cells-track');
    const len = d.rayLengthKpc > 0 ? d.rayLengthKpc : Math.max(1, ...d.cells.map((c) => c.sKpc));
    const maxFr = Math.max(...d.cells.map((c) => c.fraction), 1e-12);
    const order = d.cells.map((_, i) => i).sort((a, b) => d.cells[a].sKpc - d.cells[b].sKpc);
    const bars: HTMLButtonElement[] = [];
    order.forEach((i, rank) => {
      const c = d.cells[i];
      const b = el('button', 'spectra-cells-bar');
      b.type = 'button';
      b.tabIndex = rank === 0 ? 0 : -1;
      b.setAttribute('data-cell-idx', String(i));
      b.setAttribute('aria-label', `Cell ${c.cellIndex}, ${pct(c.fraction)} percent of optical depth, path ${f1(c.sKpc)} kpc`);
      const [t, body] = this.tip(c, d);
      b.setAttribute('data-tip-title', t);
      b.setAttribute('data-tip', body);
      b.style.left = `${Math.max(0, Math.min(100, (c.sKpc / len) * 100))}%`;
      b.style.height = `${Math.max(6, Math.round((c.fraction / maxFr) * 100))}%`;
      b.style.background = cellRampColor(this.colorBy === 'logT' ? c.logT : c.logNh, this.colorBy);
      b.addEventListener('pointerenter', () => this.setHover(i));
      b.addEventListener('focus', () => this.setHover(i));
      b.addEventListener('blur', () => this.setHover(null));
      b.addEventListener('keydown', (e) => this.roving(e, bars, rank));
      bars.push(b);
      track.append(b);
    });
    wrap.append(track);
    const axis = el('div', 'spectra-cells-axis mono');
    axis.append(el('span', undefined, '0'), el('span', undefined, `${f1(len)} kpc`));
    wrap.append(axis);
    return wrap;
  }

  private renderTable(d: CellAttribution): HTMLElement {
    const box = el('div', 'spectra-cells-list');
    const table = el('table', 'spectra-cells-table mono');
    const thead = el('thead');
    const hr = el('tr');
    TABLE_COLUMNS.forEach(([name, unit]) => {
      const th = el('th', undefined, name);
      th.scope = 'col';
      th.setAttribute('data-tip-title', unit);
      hr.append(th);
    });
    thead.append(hr);
    const tbody = el('tbody');
    const rows: HTMLTableRowElement[] = [];
    d.cells.forEach((c, i) => {
      const tr = el('tr');
      tr.tabIndex = i === 0 ? 0 : -1;
      tr.setAttribute('data-cell-idx', String(i));
      const sw = el('span', 'spectra-cells-swatch');
      sw.style.background = cellRampColor(this.colorBy === 'logT' ? c.logT : c.logNh, this.colorBy);
      const first = el('td');
      first.append(sw, document.createTextNode(pct(c.fraction)));
      tr.append(first);
      [f2(c.logT), f2(c.logNh), f2(c.logZ), f1(c.vLosKms), f1(c.sKpc)].forEach((t) => tr.append(el('td', undefined, t)));
      tr.addEventListener('pointerenter', () => this.setHover(i));
      tr.addEventListener('focus', () => this.setHover(i));
      tr.addEventListener('blur', () => this.setHover(null));
      tr.addEventListener('keydown', (e) => this.roving(e, rows, i));
      rows.push(tr);
      tbody.append(tr);
    });
    table.append(thead, tbody);
    box.append(table);
    return box;
  }

  /** Arrow keys move between items (one tab stop per group); Escape clears the hover. */
  private roving(e: KeyboardEvent, items: HTMLElement[], at: number): void {
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown';
    let to = at;
    if (back) to = Math.max(0, at - 1);
    else if (fwd) to = Math.min(items.length - 1, at + 1);
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = items.length - 1;
    else {
      if (e.key === 'Escape') this.setHover(null);
      return;
    }
    e.preventDefault();
    items[at].tabIndex = -1;
    items[to].tabIndex = 0;
    items[to].focus();
  }

  private exportCsv(): void {
    const d = this.data;
    if (!d || d.cells.length === 0) return;
    const slug = this.ionLabel.replace(/[^A-Za-z0-9]+/g, '');
    downloadCsvFile(
      CELL_CSV_HEADERS,
      cellCsvRows(d.cells),
      `cells_${slug}_${Math.round(d.vLoKms)}_${Math.round(d.vHiKms)}.csv`,
    );
  }
}
