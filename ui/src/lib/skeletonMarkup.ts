/**
 * Shared accessible shimmer skeleton markup helpers built on the
 * `.cgs-skeleton-*` primitives in `ui/src/styles/nonblocking-loading.css`.
 *
 * All generated containers expose `role="status"`, `aria-busy="true"`, and a
 * descriptive `aria-label`, while decorative shimmer bars are marked
 * `aria-hidden="true"`. Motion is automatically disabled by CSS under
 * `@media (prefers-reduced-motion: reduce)`.
 */

export interface SkeletonCardSpec {
  /** Width percentage (10-100) for the primary title bar. */
  titleWidth: number;
  /** Width percentages (10-100) for secondary body bars. */
  lineWidths: readonly number[];
  /** Use compact 9px bars for secondary lines when true. */
  compact?: boolean;
}

export interface SkeletonCardStackOptions {
  /** Accessible status label announced to assistive technology. */
  label: string;
  /** Card row specifications; defaults to three staggered two-line cards. */
  cards?: readonly SkeletonCardSpec[];
  /** Optional extra CSS class(es) appended to `.cgs-skeleton-stack`. */
  className?: string;
}

export interface SkeletonLinesOptions {
  /** Accessible status label announced to assistive technology. */
  label: string;
  /** Width percentages (10-100) for each line; first line uses title height when `includeTitle` is true. */
  widths?: readonly number[];
  /** Render the first bar with `.cgs-skeleton-line--title` (default: false). */
  includeTitle?: boolean;
  /** Render non-title bars with `.cgs-skeleton-line--sm` (default: true). */
  compact?: boolean;
  /** Optional extra CSS class(es) appended to `.cgs-skeleton-stack`. */
  className?: string;
}

const DEFAULT_CARDS: readonly SkeletonCardSpec[] = [
  { titleWidth: 44, lineWidths: [78] },
  { titleWidth: 36, lineWidths: [70] },
  { titleWidth: 50, lineWidths: [64] },
];

const DEFAULT_LINE_WIDTHS: readonly number[] = [62, 84, 48];

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(10, Math.min(100, Math.round(value)));
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderCardMarkup(spec: SkeletonCardSpec): string {
  const titleW = clampPercent(spec.titleWidth);
  const lineCls = spec.compact
    ? 'cgs-skeleton-line cgs-skeleton-line--sm'
    : 'cgs-skeleton-line';
  const lines = spec.lineWidths
    .map((w) => `<div class="${lineCls}" style="width:${clampPercent(w)}%"></div>`)
    .join('');
  return `<div class="cgs-skeleton-card" aria-hidden="true"><div class="cgs-skeleton-line cgs-skeleton-line--title" style="width:${titleW}%"></div>${lines}</div>`;
}

/**
 * Render a vertical stack of shimmer skeleton cards wrapped in an accessible
 * `role="status"` / `aria-busy="true"` container.
 */
export function renderSkeletonCardStack(options: SkeletonCardStackOptions): string {
  const cards = options.cards && options.cards.length > 0 ? options.cards : DEFAULT_CARDS;
  const cls = options.className
    ? `cgs-skeleton-stack ${escapeAttr(options.className.trim())}`
    : 'cgs-skeleton-stack';
  const cardsHtml = cards.map(renderCardMarkup).join('');
  return `<div class="${cls}" role="status" aria-busy="true" aria-label="${escapeAttr(options.label)}">${cardsHtml}</div>`;
}

/**
 * Render bare shimmer skeleton lines inside an existing card container (such as
 * an inspection panel) without adding nested card borders.
 */
export function renderSkeletonLines(options: SkeletonLinesOptions): string {
  const widths = options.widths && options.widths.length > 0 ? options.widths : DEFAULT_LINE_WIDTHS;
  const includeTitle = options.includeTitle === true;
  const compact = options.compact !== false;
  const cls = options.className
    ? `cgs-skeleton-stack ${escapeAttr(options.className.trim())}`
    : 'cgs-skeleton-stack';
  const linesHtml = widths
    .map((w, idx) => {
      const barCls =
        includeTitle && idx === 0
          ? 'cgs-skeleton-line cgs-skeleton-line--title'
          : compact
            ? 'cgs-skeleton-line cgs-skeleton-line--sm'
            : 'cgs-skeleton-line';
      return `<div class="${barCls}" style="width:${clampPercent(w)}%" aria-hidden="true"></div>`;
    })
    .join('');
  return `<div class="${cls}" role="status" aria-busy="true" aria-label="${escapeAttr(options.label)}">${linesHtml}</div>`;
}

/**
 * Create a DOM element containing a shimmer skeleton card stack for imperative
 * modal panes that append child nodes directly.
 */
export function createSkeletonCardStackElement(options: SkeletonCardStackOptions): HTMLDivElement {
  const stack = document.createElement('div');
  stack.className = options.className
    ? `cgs-skeleton-stack ${options.className.trim()}`
    : 'cgs-skeleton-stack';
  stack.setAttribute('role', 'status');
  stack.setAttribute('aria-busy', 'true');
  stack.setAttribute('aria-label', options.label);

  const cards = options.cards && options.cards.length > 0 ? options.cards : DEFAULT_CARDS;
  for (const spec of cards) {
    const card = document.createElement('div');
    card.className = 'cgs-skeleton-card';
    card.setAttribute('aria-hidden', 'true');

    const titleLine = document.createElement('div');
    titleLine.className = 'cgs-skeleton-line cgs-skeleton-line--title';
    titleLine.style.width = `${clampPercent(spec.titleWidth)}%`;
    card.appendChild(titleLine);

    const lineCls = spec.compact
      ? 'cgs-skeleton-line cgs-skeleton-line--sm'
      : 'cgs-skeleton-line';
    for (const width of spec.lineWidths) {
      const line = document.createElement('div');
      line.className = lineCls;
      line.style.width = `${clampPercent(width)}%`;
      card.appendChild(line);
    }
    stack.appendChild(card);
  }

  return stack;
}
