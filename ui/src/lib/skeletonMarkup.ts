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
const MAX_SKELETON_CARDS = 24;
const MAX_SKELETON_LINES = 24;
const SAFE_CLASS_TOKEN = /^[A-Za-z0-9_-]+$/;

function clampPercent(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 50;
  return Math.max(10, Math.min(100, Math.round(value)));
}

function escapeAttr(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildStackClassName(raw: unknown): string {
  if (typeof raw !== 'string') return 'cgs-skeleton-stack';
  const safe = raw
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0 && SAFE_CLASS_TOKEN.test(token));
  return safe.length > 0 ? `cgs-skeleton-stack ${safe.join(' ')}` : 'cgs-skeleton-stack';
}

function takeBoundedArray<T>(input: unknown, max: number): T[] {
  if (!Array.isArray(input) || !Number.isFinite(max) || max <= 0) return [];
  const rawLen = input.length;
  if (!Number.isFinite(rawLen) || rawLen <= 0) return [];
  const count = Math.min(Math.floor(rawLen), Math.floor(max));
  const out: T[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(input[i] as T);
  }
  return out;
}

function normalizeCards(input: unknown): readonly SkeletonCardSpec[] {
  if (!Array.isArray(input)) return DEFAULT_CARDS;
  const bounded = takeBoundedArray<unknown>(input, MAX_SKELETON_CARDS);
  const valid: SkeletonCardSpec[] = [];
  for (const item of bounded) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as { titleWidth?: unknown; lineWidths?: unknown; compact?: unknown };
    const lineWidths = takeBoundedArray<unknown>(raw.lineWidths, MAX_SKELETON_LINES).map((w) =>
      typeof w === 'number' ? w : Number.NaN,
    );
    valid.push({
      titleWidth: typeof raw.titleWidth === 'number' ? raw.titleWidth : Number.NaN,
      lineWidths,
      compact: raw.compact === true,
    });
  }
  return valid.length > 0 ? valid : DEFAULT_CARDS;
}

function normalizeWidths(input: unknown): readonly number[] {
  const bounded = takeBoundedArray<unknown>(input, MAX_SKELETON_LINES);
  if (bounded.length === 0) return DEFAULT_LINE_WIDTHS;
  return bounded.map((w) => (typeof w === 'number' ? w : Number.NaN));
}

function readLabel(options: unknown): string {
  if (!options || typeof options !== 'object') return '';
  const raw = (options as { label?: unknown }).label;
  return typeof raw === 'string' ? raw : '';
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
  const opts = options && typeof options === 'object' ? options : undefined;
  const cards = normalizeCards(opts?.cards);
  const cls = buildStackClassName(opts?.className);
  const cardsHtml = cards.map(renderCardMarkup).join('');
  return `<div class="${cls}" role="status" aria-busy="true" aria-label="${escapeAttr(readLabel(opts))}">${cardsHtml}</div>`;
}

/**
 * Render bare shimmer skeleton lines inside an existing card container (such as
 * an inspection panel) without adding nested card borders.
 */
export function renderSkeletonLines(options: SkeletonLinesOptions): string {
  const opts = options && typeof options === 'object' ? options : undefined;
  const widths = normalizeWidths(opts?.widths);
  const includeTitle = opts?.includeTitle === true;
  const compact = opts?.compact !== false;
  const cls = buildStackClassName(opts?.className);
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
  return `<div class="${cls}" role="status" aria-busy="true" aria-label="${escapeAttr(readLabel(opts))}">${linesHtml}</div>`;
}

/**
 * Create a DOM element containing a shimmer skeleton card stack for imperative
 * modal panes that append child nodes directly.
 */
export function createSkeletonCardStackElement(options: SkeletonCardStackOptions): HTMLDivElement {
  const opts = options && typeof options === 'object' ? options : undefined;
  const stack = document.createElement('div');
  stack.className = buildStackClassName(opts?.className);
  stack.setAttribute('role', 'status');
  stack.setAttribute('aria-busy', 'true');
  stack.setAttribute('aria-label', readLabel(opts));

  const cards = normalizeCards(opts?.cards);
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
