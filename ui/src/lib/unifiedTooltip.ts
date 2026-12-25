import { settingsStore, type StudioSettings } from '../state/settings';
import { formatMathHtml } from '../utils/mathFormat';
import { formatShortcutLabel } from './shortcutKeys';

/**
 * Single Unified Tooltip Engine & Vocabulary:
 * - `data-tooltip`: canonical single-string tooltip (supports multiline "Title\nBody",
 *   and trailing shortcut hints like "(K)").
 * - `data-tip-title` / `data-tip` / `data-tip-physics` / `data-tip-shortcut` / `data-tip-placement` /
 *   `data-tip-ignore`: structured rich-tooltip slots used in `ui/src/`, `portals/unified3d`, and
 *   synced upstream portal `data-tip` control help lines.
 * - `data-cgs-title`: runtime promotion fallback for dynamic native `title` attributes (disallowed
 *   in static sources by `scripts/audit_ui_invariants.py`).
 */
export const TOOLTIP_ANCHOR_SELECTOR =
  '[data-tooltip], [data-tip], [data-tip-title], [data-cgs-title], [data-native-title], [title]';

const SKIP_TITLE_TAGS = new Set(['IFRAME', 'SCRIPT', 'STYLE', 'LINK', 'HTML', 'HEAD', 'BODY']);
const VIEWPORT_MARGIN = 10;
const ANCHOR_GAP = 8;
const TOOLTIP_ELEMENT_ID = 'cgs-unified-tooltip';
const AUTO_ARIA_LABEL_ATTR = 'data-cgs-auto-aria-label';
const AUTO_TOOLTIP_ATTR = 'data-cgs-auto-tooltip';
const CROSS_FRAME_HIDE_MSG_TYPE = 'cgs-hide-tooltip';
const MAX_SHOW_DELAY_MS = 10_000;

function safeContains(container: Element | null | undefined, node: unknown): boolean {
  if (!container || !node || typeof node !== 'object' || typeof container.contains !== 'function') {
    return false;
  }
  try {
    return container.contains(node as Node);
  } catch {
    return false;
  }
}

const TAURI_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '[::1]'
  );
}

function isAllowedTooltipOrigin(origin: string): boolean {
  if (typeof origin !== 'string' || origin.length === 0) return false;
  try {
    if (typeof window === 'undefined' || !window.location) return false;
    const expected = window.location.origin;
    if (expected === 'null') return origin === 'null';
    if (origin === expected) return true;
    if (isLoopbackHost(window.location.hostname) && TAURI_ORIGINS.has(origin)) {
      return true;
    }
    if (TAURI_ORIGINS.has(expected)) {
      const parsed = new URL(origin);
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        isLoopbackHost(parsed.hostname)
      );
    }
  } catch {
    return false;
  }
  return false;
}

function isAllowedTooltipMessageOrigin(origin: string | undefined, ev: Event): boolean {
  if (typeof window === 'undefined' || !window.location) {
    if (typeof origin === 'string' && origin.length > 0) return false;
    return true;
  }
  if (typeof origin !== 'string' || origin.length === 0) {
    // Allow minimal non-browser test shims where origin was omitted, but reject real empty-origin MessageEvents
    if (typeof window.MessageEvent === 'function' && ev instanceof window.MessageEvent) {
      return false;
    }
    return origin === undefined;
  }
  return isAllowedTooltipOrigin(origin);
}

function resolveSafePostTargetOrigin(targetUrl?: string | null): string {
  if (typeof window === 'undefined' || !window.location) return '/';
  if (targetUrl) {
    try {
      const base =
        window.location.href && window.location.href !== 'about:blank'
          ? window.location.href
          : undefined;
      const parsed = base ? new URL(targetUrl, base) : new URL(targetUrl);
      if (parsed.protocol === 'tauri:' && parsed.host === 'localhost') {
        return 'tauri://localhost';
      }
      if (parsed.origin && parsed.origin !== 'null') {
        return parsed.origin;
      }
    } catch {
      // fall through
    }
  }
  if (window.location.origin && window.location.origin !== 'null') {
    return window.location.origin;
  }
  return '/';
}

// Strict per-document singleton registry so two tooltip controllers can NEVER coexist on document.
// Kept on globalThis: the standalone bundle loaded under two URLs (unified3d imports
// /portals/shared/js/unifiedTooltip.js, viewer3d.js imports ./unifiedTooltip.js) is two module instances.
const REGISTRY_KEY = Symbol.for('cgs.unifiedTooltip.activeControllerByDoc');
const activeControllerByDoc: WeakMap<object, UnifiedTooltipController> = ((
  globalThis as Record<symbol, unknown>
)[REGISTRY_KEY] ??= new WeakMap()) as WeakMap<object, UnifiedTooltipController>;

export interface ParsedTooltipPayload {
  title: string;
  body: string;
  physics: string;
  shortcut: string;
  placement: 'top' | 'bottom' | 'left' | 'right' | 'auto';
  /** The body is a warning about the data, not help: shown whatever the tooltip settings say. */
  warning?: boolean;
}

/** Anchors whose text exists nowhere else: the sightline flags and the import warnings. */
const WARNING_ANCHORS = '[data-spectra-anomaly-chip], .hdf5-load-warn';

/** Which tooltip parts to render on hover for the current settings. */
export function tooltipSlots(
  payload: Pick<ParsedTooltipPayload, 'title' | 'body' | 'physics' | 'shortcut' | 'warning'>,
  settings: Pick<StudioSettings, 'tooltipShowShortcuts' | 'tooltipShowPhysics' | 'tooltipShowDetails'>,
): { showTitle: boolean; showBody: boolean; showPhysics: boolean; showShortcut: boolean } {
  const showTitle = payload.title.length > 0;
  return {
    showTitle,
    // Body text is opt-in, except for warnings and when there is no title to show instead.
    showBody: payload.body.length > 0 && (settings.tooltipShowDetails || !showTitle || Boolean(payload.warning)),
    showPhysics: settings.tooltipShowPhysics && payload.physics.length > 0,
    showShortcut: settings.tooltipShowShortcuts && payload.shortcut.length > 0,
  };
}

function isElementLike(node: unknown): node is Element {
  if (!node || typeof node !== 'object') return false;
  if (typeof Element !== 'undefined' && node instanceof Element) return true;
  const candidate = node as Partial<Element>;
  return (
    typeof candidate.tagName === 'string' &&
    typeof candidate.hasAttribute === 'function' &&
    typeof candidate.getAttribute === 'function' &&
    typeof candidate.setAttribute === 'function' &&
    typeof candidate.removeAttribute === 'function'
  );
}

function shouldPromoteTitle(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (SKIP_TITLE_TAGS.has(tag)) return false;
  return el.hasAttribute('title');
}

/**
 * Promote a native `title` attribute to `data-cgs-title` and strip `title` from the DOM node
 * so the browser NEVER spawns a second native OS tooltip behind our styled tooltip.
 * Preserves screen-reader accessibility by synthesizing `aria-label` only when the control
 * has no visible text (preserving WCAG 2.5.3 Label in Name) and no explicit ARIA label,
 * tagging synthesized labels with `data-cgs-auto-aria-label="1"` so dynamic `.title`
 * updates or clears stay synchronized.
 */
export function promoteNativeTitle(el: Element): string | null {
  if (!isElementLike(el) || !shouldPromoteTitle(el)) return null;
  const raw = el.getAttribute('title');
  el.removeAttribute('title');

  if (raw === null) return null;
  const trimmed = raw.trim();
  const isAutoAria = el.getAttribute(AUTO_ARIA_LABEL_ATTR) === '1';
  const isAutoTooltip = el.getAttribute(AUTO_TOOLTIP_ATTR) === '1';
  const hasVisibleText = (el.textContent ?? '').trim().length > 0;

  if (trimmed.length > 0) {
    el.setAttribute('data-cgs-title', trimmed);
    if (
      isAutoTooltip ||
      (!el.hasAttribute('data-tooltip') &&
        !el.hasAttribute('data-tip') &&
        !el.hasAttribute('data-tip-title'))
    ) {
      el.setAttribute('data-tooltip', trimmed);
      el.setAttribute(AUTO_TOOLTIP_ATTR, '1');
    }
    if (hasVisibleText) {
      if (isAutoAria) {
        el.removeAttribute('aria-label');
        el.removeAttribute(AUTO_ARIA_LABEL_ATTR);
      }
    } else if (
      isAutoAria ||
      (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby'))
    ) {
      el.setAttribute('aria-label', trimmed);
      el.setAttribute(AUTO_ARIA_LABEL_ATTR, '1');
    }
    return trimmed;
  }

  el.removeAttribute('data-cgs-title');
  el.removeAttribute('data-native-title');
  if (isAutoTooltip) {
    el.removeAttribute('data-tooltip');
    el.removeAttribute(AUTO_TOOLTIP_ATTR);
  }
  if (isAutoAria) {
    el.removeAttribute('aria-label');
    el.removeAttribute(AUTO_ARIA_LABEL_ATTR);
  }
  return null;
}

/**
 * Give a control with a `data-tooltip` and no visible text or author ARIA name the tooltip text
 * as its `aria-label`, the accessible name a native `title` used to provide (WCAG 4.1.2).
 */
export function syncTooltipAriaLabel(el: Element): void {
  if (!isElementLike(el)) return;
  // a promoted native title owns the accessible name (promoteNativeTitle)
  if (el.hasAttribute('data-cgs-title')) return;
  const text = (el.getAttribute('data-tooltip') ?? '').trim();
  const isAutoAria = el.getAttribute(AUTO_ARIA_LABEL_ATTR) === '1';
  // nothing to set or take back: skip the label and text lookups, the main cost on long lists
  if (!text && !isAutoAria) return;
  if (!isAutoAria && (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby'))) return;
  // a form control named by a <label> keeps that name; aria-label would override it
  const labelled =
    ((el as HTMLInputElement).labels?.length ?? 0) > 0 ||
    (typeof el.closest === 'function' && el.closest('label') !== null);
  if (!text || labelled || (el.textContent ?? '').trim().length > 0) {
    if (isAutoAria) {
      el.removeAttribute('aria-label');
      el.removeAttribute(AUTO_ARIA_LABEL_ATTR);
    }
    return;
  }
  el.setAttribute('aria-label', text);
  el.setAttribute(AUTO_ARIA_LABEL_ATTR, '1');
}

export function promoteSubtreeTitles(root: ParentNode): void {
  if (!root || typeof root !== 'object') return;
  if (isElementLike(root)) {
    promoteNativeTitle(root);
    syncTooltipAriaLabel(root);
  }
  if (typeof root.querySelectorAll !== 'function') return;
  const nodes = root.querySelectorAll('[title]');
  for (let i = 0; i < nodes.length; i++) {
    promoteNativeTitle(nodes[i]);
  }
  const tipped = root.querySelectorAll('[data-tooltip]');
  for (let i = 0; i < tipped.length; i++) {
    syncTooltipAriaLabel(tipped[i]);
  }
}

/**
 * Walk up the ancestor chain from `el` and promote any stray native `title` attributes.
 * Prevents ancestor native browser tooltips from popping up when hovering a child control
 * that has its own custom tooltip.
 */
export function promoteAncestorTitles(el: Element | null): void {
  let cur: Element | null = el;
  while (cur) {
    promoteNativeTitle(cur);
    cur = cur.parentElement;
  }
}

const SINGLE_KEY_RE = /^[A-Za-z0-9?\\/\[\],.;'=`~+\-←→↑↓]$/;
const NAMED_KEY_RE =
  /^(?:Esc|Escape|Space|Enter|Return|Tab|Backspace|Delete|Del|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|F(?:[1-9]|1[0-2]))$/i;
const MODIFIER_PREFIX_RE =
  /^(?:(?:[⌘⌥⇧⌃]+|(?:Cmd|Ctrl|Control|Alt|Opt|Option|Shift|Meta|Mod|Super)\+)+)(.+)$/i;

function isShortcutToken(token: string): boolean {
  const t = token.trim();
  if (!t || t.length > 16) return false;
  if (SINGLE_KEY_RE.test(t) || NAMED_KEY_RE.test(t)) return true;
  const modMatch = t.match(MODIFIER_PREFIX_RE);
  if (!modMatch) return false;
  const baseKey = modMatch[1].trim();
  return SINGLE_KEY_RE.test(baseKey) || NAMED_KEY_RE.test(baseKey);
}

/**
 * Parse a trailing keyboard shortcut like "(⌘K)", "(T)", "(Alt+1)", "(\\ or ⌘B)"
 * from legacy native `title` text when no explicit `data-tip-shortcut` is provided.
 * Requires leading whitespace before "(" (preserving "P(k)") and validates each token
 * against real keys/chords so units/formats/paths like "(ms)", "(JSON)", "(/docs)", "(0-99)" stay intact.
 */
function extractLegacyShortcut(raw: string): { text: string; shortcut: string } {
  const m = raw.match(/\s+\(([^()]{1,32})\)\s*$/);
  if (!m) return { text: raw, shortcut: '' };
  const candidate = m[1].trim();
  if (candidate.length > 16) return { text: raw, shortcut: '' };
  const parts = candidate.split(/\s+(?:or|\/)\s+/i);
  if (parts.length > 2 || !parts.every(isShortcutToken)) {
    return { text: raw, shortcut: '' };
  }
  const stripped = raw.slice(0, m.index).trim();
  if (!stripped) return { text: raw, shortcut: '' };
  return { text: stripped, shortcut: candidate };
}

/**
 * Source strings may list items as `a | b`; render each item on its own line, never a visible
 * pipe. A pipe inside open brackets (math such as `P(k | z)`) is content and is kept.
 */
export function tipLinesHtml(text: string): string {
  const raw = String(text ?? '');
  const open = (s: string) => (s.match(/[([{]/g) ?? []).length - (s.match(/[)\]}]/g) ?? []).length;
  const pieces = raw.split(/(\s+\|\s+)/); // [item, sep, item, sep, item, ...]
  const lines = [pieces[0]];
  for (let i = 1; i < pieces.length; i += 2) {
    const last = lines.length - 1;
    if (open(lines[last]) > 0) lines[last] += pieces[i] + pieces[i + 1];
    else lines.push(pieces[i + 1]);
  }
  return lines.map((line) => formatMathHtml(line)).join('<br>');
}

function parseSingleLineOrMultiline(
  raw: string,
  explicitPhysics: string,
  explicitShortcut: string,
  placement: ParsedTooltipPayload['placement'],
): ParsedTooltipPayload | null {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return null;

  if (lines.length === 1) {
    const first = lines[0];
    const parsed = explicitShortcut ? { text: first, shortcut: explicitShortcut } : extractLegacyShortcut(first);
    const shortcut = parsed.shortcut;

    if (parsed.text.length <= 54) {
      return {
        title: parsed.text,
        body: '',
        physics: explicitPhysics,
        shortcut,
        placement,
      };
    }

    return {
      title: '',
      body: parsed.text,
      physics: explicitPhysics,
      shortcut,
      placement,
    };
  }

  const headParsed = explicitShortcut
    ? { text: lines[0], shortcut: explicitShortcut }
    : extractLegacyShortcut(lines[0]);
  return {
    title: headParsed.text,
    body: lines.slice(1).join('\n'),
    physics: explicitPhysics,
    shortcut: headParsed.shortcut,
    placement,
  };
}

const isWarningAnchor = (el: Element): boolean => typeof el.matches === 'function' && el.matches(WARNING_ANCHORS);

export function parseTooltipPayload(el: Element): ParsedTooltipPayload | null {
  if (!isElementLike(el)) return null;
  if (el.hasAttribute('data-tip-ignore')) return null;

  // Defensively ensure any native title on this element is promoted & removed
  promoteNativeTitle(el);

  const explicitTitle = (el.getAttribute('data-tip-title') ?? '').trim();
  const explicitBody = (el.getAttribute('data-tip') ?? '').trim();
  const explicitDataTooltip = (el.getAttribute('data-tooltip') ?? '').trim();
  const explicitPhysics = (el.getAttribute('data-tip-physics') ?? '').trim();
  const shortcut = (el.getAttribute('data-tip-shortcut') ?? '').trim();

  const rawPlacement = (el.getAttribute('data-tip-placement') ?? 'auto').toLowerCase();
  const placement: ParsedTooltipPayload['placement'] =
    rawPlacement === 'top' ||
    rawPlacement === 'bottom' ||
    rawPlacement === 'left' ||
    rawPlacement === 'right'
      ? rawPlacement
      : 'auto';

  if (explicitTitle || explicitBody) {
    return {
      title: explicitTitle,
      body: explicitBody,
      physics: explicitPhysics,
      shortcut,
      placement,
      ...(isWarningAnchor(el) ? { warning: true } : {}),
    };
  }

  if (explicitDataTooltip) {
    return parseSingleLineOrMultiline(explicitDataTooltip, explicitPhysics, shortcut, placement);
  }

  const promotedRaw = (
    el.getAttribute('data-cgs-title') ??
    el.getAttribute('data-native-title') ??
    ''
  ).trim();
  if (!promotedRaw) return null;

  return parseSingleLineOrMultiline(promotedRaw, explicitPhysics, shortcut, placement);
}

const POPUP_ROLES = new Set(['menu', 'dialog', 'listbox', 'tree', 'grid']);

function hasRenderedOpenMenu(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  const openers = doc.querySelectorAll('[aria-haspopup]');
  for (let i = 0; i < openers.length; i++) {
    const o = openers[i];
    // an opener left expanded inside a hidden pane (display:none) must not silence every tooltip
    let isRendered = true;
    if (typeof o.getClientRects === 'function') {
      try {
        const rects = o.getClientRects();
        isRendered = rects ? rects.length > 0 : true;
      } catch {
        isRendered = true;
      }
    }
    if (
      o.getAttribute('aria-haspopup') === 'menu' &&
      o.getAttribute('aria-expanded') === 'true' &&
      isRendered
    ) {
      return true;
    }
  }
  return false;
}

/**
 * True while `anchor`'s own popover/menu/dialog is open (`aria-expanded="true"` pointing to a
 * visible `.pop` or popup role), so a tooltip never renders on top of the popup it explains.
 * Disclosures controlling side drawers (`#side-toggle`, `#pill-controls`) are not popups and keep
 * their tooltips.
 */
export function anchorPopupOpen(anchor: Element): boolean {
  if (!isElementLike(anchor)) return false;
  if (anchor.getAttribute('aria-expanded') !== 'true') return false;
  const ctrlId = anchor.getAttribute('aria-controls');
  const doc =
    (anchor as { ownerDocument?: Document | null }).ownerDocument ??
    (typeof document !== 'undefined' ? document : null);
  const target =
    ctrlId && doc && typeof doc.getElementById === 'function' ? doc.getElementById(ctrlId) : null;
  if (!target) {
    const hp = anchor.getAttribute('aria-haspopup');
    return Boolean(hp && hp !== 'false');
  }
  if ((target as HTMLElement).hidden) return false;
  const role = target.getAttribute('role') ?? '';
  return (
    (typeof target.classList?.contains === 'function' && target.classList.contains('pop')) ||
    POPUP_ROLES.has(role)
  );
}

/**
 * True while a menu is open (an `aria-haspopup="menu"` opener with `aria-expanded="true"`) in this
 * document (and `anchor` is not inside it) or in a same-origin parent host frame. A tooltip never
 * covers an open menu: hovering another menu trigger switches the menu, and a tooltip on top of
 * that would be a second popup.
 */
export function menuOpenElsewhere(anchor: Element): boolean {
  if (typeof document !== 'undefined' && hasRenderedOpenMenu(document)) {
    let inMenu = false;
    for (let c: Element | null = anchor; c; c = c.parentElement) {
      if (c.getAttribute('role') === 'menu') {
        inMenu = true;
        break;
      }
    }
    if (!inMenu) return true;
  }
  if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
    try {
      if (hasRenderedOpenMenu(window.parent.document)) {
        return true;
      }
    } catch {
      // Ignore cross-origin parent frame access errors
    }
  }
  return false;
}

/**
 * True when the placed tooltip `tip` would lie over an open popover that asks to stay readable
 * (`data-tip-clear`, the software update popover) and `anchor` is not inside that popover. The
 * command palette returns focus to its opener, whose tooltip would otherwise cover the answer.
 */
export function coversClearPopover(tip: Element, anchor: Element, doc: ParentNode | null): boolean {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  for (const pop of Array.from(doc.querySelectorAll('[data-tip-clear]'))) {
    if (pop.contains(anchor)) continue;
    const a = tip.getBoundingClientRect();
    const b = pop.getBoundingClientRect();
    if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) return true;
  }
  return false;
}

function findTooltipAnchor(target: EventTarget | null): Element | null {
  if (!isElementLike(target)) return null;
  if (typeof target.closest !== 'function') return null;
  const candidate = target.closest(TOOLTIP_ANCHOR_SELECTOR);
  if (candidate) {
    if (candidate.hasAttribute('data-tip-ignore')) return null;
    if (SKIP_TITLE_TAGS.has(candidate.tagName.toUpperCase())) return null;
    return candidate;
  }
  const label = target.closest('label');
  const control = label && 'control' in label ? (label as HTMLLabelElement).control : null;
  if (
    isElementLike(control) &&
    typeof control.matches === 'function' &&
    control.matches(TOOLTIP_ANCHOR_SELECTOR)
  ) {
    if (control.hasAttribute('data-tip-ignore')) return null;
    if (SKIP_TITLE_TAGS.has(control.tagName.toUpperCase())) return null;
    return control;
  }
  return null;
}

const ALLOWED_TIP_TAG_RE =
  /^<(?:br|span class="cgs-(?:math|supsub)"|\/span|var class="cgs-var"|\/var|sub|\/sub|sup|\/sup)>$/;

function sanitizeTooltipHtml(html: string): string {
  return html.replace(/<[^>]*>|</g, (tok) =>
    ALLOWED_TIP_TAG_RE.test(tok) ? tok : tok.replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  );
}

function setSafeTooltipSlot(slot: HTMLElement, text: string): void {
  const safeText = String(text ?? '');
  const rendered = tipLinesHtml(safeText);
  if (!rendered.includes('<')) {
    // Plain text: write via textContent with zero innerHTML parsing
    slot.textContent = safeText;
  } else {
    slot.innerHTML = sanitizeTooltipHtml(rendered);
  }
}

interface ValidRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

type RectReadResult =
  | { kind: 'valid'; rect: ValidRect }
  | { kind: 'zero' }
  | { kind: 'invalid' };

function readElementRect(el: Element): RectReadResult {
  if (typeof el.getBoundingClientRect !== 'function') return { kind: 'invalid' };
  let r: DOMRect;
  try {
    r = el.getBoundingClientRect();
  } catch {
    return { kind: 'invalid' };
  }
  if (!r || typeof r !== 'object') return { kind: 'invalid' };
  if (
    !Number.isFinite(r.left) ||
    !Number.isFinite(r.top) ||
    !Number.isFinite(r.width) ||
    !Number.isFinite(r.height) ||
    r.width < 0 ||
    r.height < 0
  ) {
    return { kind: 'invalid' };
  }
  if (r.width === 0 && r.height === 0) return { kind: 'zero' };
  if (r.width === 0 || r.height === 0) return { kind: 'invalid' };
  const right = Number.isFinite(r.right) ? r.right : r.left + r.width;
  const bottom = Number.isFinite(r.bottom) ? r.bottom : r.top + r.height;
  if (!Number.isFinite(right) || !Number.isFinite(bottom)) {
    return { kind: 'invalid' };
  }
  return {
    kind: 'valid',
    rect: { left: r.left, top: r.top, right, bottom, width: r.width, height: r.height },
  };
}

function readComputedStyleSafe(win: Window | null, el: Element): CSSStyleDeclaration | null {
  if (!win || typeof win.getComputedStyle !== 'function') return null;
  try {
    return win.getComputedStyle(el);
  } catch {
    return null;
  }
}

function isClippingOverflow(value: string | undefined | null): boolean {
  return value === 'auto' || value === 'scroll' || value === 'hidden' || value === 'clip';
}

export class UnifiedTooltipController {
  private el: HTMLDivElement | null = null;
  private headEl: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private shortcutEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private physicsEl: HTMLElement | null = null;

  private static readonly HIDE_GRACE_MS = 150;

  private activeAnchor: Element | null = null;
  private activePlacement: ParsedTooltipPayload['placement'] = 'auto';
  private describedAnchor: Element | null = null;
  private prevDescribedBy: string | null = null;
  private visible = false;
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private tooltipCssLoaded = false;
  private tooltipCssPromise: Promise<void> | null = null;

  private ensureTooltipCss(): void {
    if (this.tooltipCssLoaded || this.tooltipCssPromise) return;
    const loadPromise = import('../styles/unified-tooltip.css')
      .then(() => {
        this.tooltipCssLoaded = true;
        this.tooltipCssPromise = null;
        if (this.installed && this.visible && this.activeAnchor && this.activeAnchor.isConnected) {
          this.renderForAnchor(this.activeAnchor);
        }
      })
      .catch(() => {
        this.tooltipCssLoaded = false;
        this.tooltipCssPromise = null;
      });
    this.tooltipCssPromise = loadPromise;
  }
  private installed = false;
  private lastPointerDownAt = 0;
  private observer: MutationObserver | null = null;
  private unsubSettings: (() => void) | null = null;

  private onPointerEnterBound: (e: Event) => void;
  private onPointerOverBound: (e: Event) => void;
  private onPointerOutBound: (e: Event) => void;
  private onDocPointerLeaveBound: () => void;
  private onPointerDownBound: () => void;
  private onClickBound: (e: Event) => void;
  private onFocusInBound: (e: Event) => void;
  private onFocusOutBound: (e: Event) => void;
  private onKeyDownBound: (e: Event) => void;
  private onScrollBound: (e: Event) => void;
  private onResizeBound: () => void;
  private onFullscreenChangeBound: () => void;
  private onBlurBound: () => void;
  private onMessageBound: (e: Event) => void;
  private installedDoc: Document | null = null;
  private installedDocEl: Element | null = null;
  private installedWin: Window | null = null;
  private verifiedParentOrigin: string | null = null;

  constructor() {
    this.onPointerEnterBound = (e) => {
      if (isElementLike(e.target)) {
        promoteAncestorTitles(e.target);
      }
    };
    this.onPointerOverBound = (e) => this.handlePointerOver(e as PointerEvent);
    this.onPointerOutBound = (e) => this.handlePointerOut(e as PointerEvent);
    this.onDocPointerLeaveBound = () => this.hide();
    this.onPointerDownBound = () => {
      this.lastPointerDownAt = Date.now();
      this.hide();
    };
    this.onClickBound = (e) => {
      const anchor = findTooltipAnchor(e.target);
      if (anchor && isWarningAnchor(anchor)) {
        this.activeAnchor = anchor;
        this.renderForAnchor(anchor);
      } else {
        this.hide();
      }
    };
    this.onFocusInBound = (e) => this.handleFocusIn(e as FocusEvent);
    this.onFocusOutBound = (e) => this.handleFocusOut(e as FocusEvent);
    this.onKeyDownBound = (e) => {
      if ((e as KeyboardEvent).key === 'Escape') this.hide();
    };
    this.onScrollBound = (e) => this.handleScroll(e);
    this.onResizeBound = () => this.handleResize();
    this.onFullscreenChangeBound = () => this.hide();
    this.onBlurBound = () => this.hide();
    this.onMessageBound = (e) => {
      const msgEv = e as MessageEvent;
      const data = msgEv?.data;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      if (!Object.prototype.hasOwnProperty.call(data, 'type')) return;
      const msgType = (data as { type?: unknown }).type;
      if (msgType !== CROSS_FRAME_HIDE_MSG_TYPE && msgType !== 'cgs-settings-sync') {
        return;
      }
      if (typeof window !== 'undefined') {
        const origin = typeof msgEv.origin === 'string' ? msgEv.origin : undefined;
        if (!isAllowedTooltipMessageOrigin(origin, e)) {
          return;
        }
        const src = msgEv.source;
        if (src) {
          const isParentOrSelf = src === window.parent || src === window;
          let isChildFrame = false;
          if (
            !isParentOrSelf &&
            msgType === CROSS_FRAME_HIDE_MSG_TYPE &&
            typeof document !== 'undefined' &&
            typeof document.querySelectorAll === 'function'
          ) {
            const frames = document.querySelectorAll('iframe');
            for (let i = 0; i < frames.length; i++) {
              if ((frames[i] as HTMLIFrameElement).contentWindow === src) {
                isChildFrame = true;
                break;
              }
            }
          }
          if (!isParentOrSelf && !isChildFrame) {
            return;
          }
          if (
            src === window.parent &&
            window.parent !== window &&
            typeof origin === 'string' &&
            origin.length > 0
          ) {
            this.verifiedParentOrigin = origin;
          }
        }
      }
      if (msgType !== CROSS_FRAME_HIDE_MSG_TYPE) return;
      this.hide();
    };
  }

  private resolveParentPostTargetOrigin(): string {
    if (typeof window !== 'undefined' && window.location) {
      try {
        const loc = window.location as Location & { ancestorOrigins?: ArrayLike<string> };
        const ancestorOrigin = loc.ancestorOrigins?.[0];
        if (ancestorOrigin) {
          const resolved = resolveSafePostTargetOrigin(ancestorOrigin);
          if (isAllowedTooltipOrigin(resolved)) {
            return resolved;
          }
        }
      } catch {
        // Ignore unavailable ancestorOrigins
      }
    }
    const referrer = typeof document !== 'undefined' ? document.referrer : '';
    if (referrer) {
      const resolved = resolveSafePostTargetOrigin(referrer);
      if (isAllowedTooltipOrigin(resolved)) {
        return resolved;
      }
    }
    if (this.verifiedParentOrigin && isAllowedTooltipOrigin(this.verifiedParentOrigin)) {
      return this.verifiedParentOrigin;
    }
    return resolveSafePostTargetOrigin(null);
  }

  private broadcastHideToChildFrames(): void {
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      try {
        const parentOrigin = this.resolveParentPostTargetOrigin();
        window.parent.postMessage({ type: CROSS_FRAME_HIDE_MSG_TYPE }, parentOrigin);
      } catch {
        // Ignore cross-origin parent postMessage errors
      }
    }
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
    const frames = document.querySelectorAll('iframe');
    for (let i = 0; i < frames.length; i++) {
      try {
        const frame = frames[i] as HTMLIFrameElement;
        const frameSrc = frame.getAttribute?.('src') ?? frame.src;
        const targetOrigin = resolveSafePostTargetOrigin(frameSrc);
        frame.contentWindow?.postMessage(
          { type: CROSS_FRAME_HIDE_MSG_TYPE },
          targetOrigin,
        );
      } catch {
        // Ignore cross-origin or detached iframe postMessage errors
      }
    }
  }

  isVisible(): boolean {
    return this.visible;
  }

  getTooltipElement(): HTMLDivElement | null {
    return this.el;
  }

  install(): void {
    if (this.installed || typeof document === 'undefined' || !document.body) return;

    // Enforce strictly ONE active tooltip controller per document
    const existingController = activeControllerByDoc.get(document);
    if (existingController && existingController !== this) {
      existingController.dispose();
    }

    const doc = document;
    const docEl = doc.documentElement ?? null;
    const win = typeof window !== 'undefined' ? window : null;

    this.installed = true;
    this.installedDoc = doc;
    this.installedDocEl = docEl;
    this.installedWin = win;
    activeControllerByDoc.set(doc, this);
    if (docEl && typeof docEl.setAttribute === 'function') {
      docEl.setAttribute('data-cgs-unified-tooltip', '1');
    }

    // Deduplicate any stale tooltip surfaces so strictly ONE unified tooltip exists in DOM
    if (typeof document.querySelectorAll === 'function') {
      const existing = document.querySelectorAll(
        '[data-cgs-tooltip], #cgs-unified-tooltip, #cgs-tooltip, #tip.tip, .tip[role="tooltip"]',
      );
      for (let i = 0; i < existing.length; i++) {
        existing[i].remove();
      }
    }

    const card = document.createElement('div');
    card.id = TOOLTIP_ELEMENT_ID;
    card.className = 'cgs-tooltip-card';
    card.setAttribute('data-cgs-tooltip', '');
    card.setAttribute('role', 'tooltip');
    card.setAttribute('aria-hidden', 'true');

    const head = document.createElement('div');
    head.className = 'cgs-tip-head';
    head.setAttribute('data-tip-slot', 'head');

    const title = document.createElement('span');
    title.className = 'cgs-tip-title cgs-math';
    title.classList.add('cgs-tip-title', 'cgs-math');
    title.setAttribute('data-tip-slot', 'title');

    const shortcut = document.createElement('kbd');
    shortcut.className = 'cgs-tip-kbd';
    shortcut.setAttribute('data-tip-slot', 'shortcut');
    shortcut.hidden = true;

    head.appendChild(title);
    head.appendChild(shortcut);

    const body = document.createElement('div');
    body.className = 'cgs-tip-body cgs-math';
    body.classList.add('cgs-tip-body', 'cgs-math');
    body.setAttribute('data-tip-slot', 'body');
    body.hidden = true;

    const physics = document.createElement('div');
    physics.className = 'cgs-tip-physics cgs-math';
    physics.classList.add('cgs-tip-physics', 'cgs-math');
    physics.setAttribute('data-tip-slot', 'physics');
    physics.hidden = true;

    card.appendChild(head);
    card.appendChild(body);
    card.appendChild(physics);
    document.body.appendChild(card);

    this.el = card;
    this.headEl = head;
    this.titleEl = title;
    this.shortcutEl = shortcut;
    this.bodyEl = body;
    this.physicsEl = physics;

    // Immediately promote all existing native title attributes so OS tooltips never double-fire
    const observeRoot = document.documentElement ?? document.body;
    promoteSubtreeTitles(observeRoot);

    // Watch for dynamically created elements or programmatic `.title = ...` mutations
    if (typeof MutationObserver !== 'undefined') {
      this.observer = new MutationObserver((records) => {
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          if (
            rec.type === 'attributes' &&
            rec.attributeName === 'title' &&
            isElementLike(rec.target) &&
            rec.target.hasAttribute('title')
          ) {
            promoteNativeTitle(rec.target);
            if (this.visible && this.activeAnchor === rec.target) {
              this.renderForAnchor(this.activeAnchor);
            }
          } else if (
            rec.type === 'attributes' &&
            (rec.attributeName === 'disabled' ||
              rec.attributeName === 'hidden' ||
              rec.attributeName === 'data-tip-ignore') &&
            isElementLike(rec.target)
          ) {
            const affectsActive =
              this.activeAnchor !== null &&
              (this.activeAnchor === rec.target ||
                safeContains(rec.target, this.activeAnchor));
            if (affectsActive && this.activeAnchor) {
              const target = rec.target as Element & { disabled?: boolean; hidden?: boolean };
              const anchor = this.activeAnchor as Element & { disabled?: boolean; hidden?: boolean };
              if (
                rec.attributeName === 'data-tip-ignore' &&
                (target.hasAttribute('data-tip-ignore') || anchor.hasAttribute('data-tip-ignore'))
              ) {
                this.hide();
              } else if (
                rec.attributeName === 'hidden' &&
                (target.hasAttribute('hidden') ||
                  target.hidden === true ||
                  anchor.hasAttribute('hidden') ||
                  anchor.hidden === true)
              ) {
                this.hide();
              } else if (
                rec.attributeName === 'disabled' &&
                (rec.target === this.activeAnchor || rec.target.tagName.toUpperCase() === 'FIELDSET') &&
                (target.hasAttribute('disabled') ||
                  target.disabled === true ||
                  anchor.hasAttribute('disabled') ||
                  anchor.disabled === true)
              ) {
                this.hide();
              }
            }
          } else if (
            rec.type === 'attributes' &&
            rec.attributeName === 'aria-expanded' &&
            isElementLike(rec.target)
          ) {
            if (this.visible && this.activeAnchor === rec.target && anchorPopupOpen(this.activeAnchor)) {
              this.hide();
            }
          } else if (
            rec.type === 'attributes' &&
            (rec.attributeName === 'data-tooltip' ||
              rec.attributeName === 'data-tip' ||
              rec.attributeName === 'data-tip-title' ||
              rec.attributeName === 'data-tip-physics' ||
              rec.attributeName === 'data-tip-shortcut' ||
              rec.attributeName === 'data-tip-placement') &&
            isElementLike(rec.target)
          ) {
            if (rec.attributeName === 'data-tooltip') {
              syncTooltipAriaLabel(rec.target);
            }
            if (this.visible && this.activeAnchor === rec.target) {
              this.renderForAnchor(this.activeAnchor);
            }
          } else if (rec.type === 'childList' && rec.addedNodes.length > 0) {
            for (let j = 0; j < rec.addedNodes.length; j++) {
              const node = rec.addedNodes[j];
              if (isElementLike(node)) {
                promoteSubtreeTitles(node);
              }
            }
          }
        }
        if (this.activeAnchor && !this.activeAnchor.isConnected) {
          this.hide();
        }
      });
      try {
        this.observer.observe(observeRoot, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: [
            'title',
            'data-tooltip',
            'data-tip',
            'data-tip-title',
            'data-tip-physics',
            'data-tip-shortcut',
            'data-tip-placement',
            'data-tip-ignore',
            'aria-expanded',
            'disabled',
            'hidden',
          ],
        });
      } catch {
        this.observer.disconnect();
        this.observer = null;
      }
    }

    doc.addEventListener('pointerenter', this.onPointerEnterBound, true);
    doc.addEventListener('pointerover', this.onPointerOverBound, true);
    doc.addEventListener('pointerout', this.onPointerOutBound, true);
    doc.addEventListener('pointerdown', this.onPointerDownBound, true);
    doc.addEventListener('click', this.onClickBound, true);
    doc.addEventListener('focusin', this.onFocusInBound, true);
    doc.addEventListener('focusout', this.onFocusOutBound, true);
    doc.addEventListener('keydown', this.onKeyDownBound, true);
    doc.addEventListener('fullscreenchange', this.onFullscreenChangeBound);
    if (docEl && typeof docEl.addEventListener === 'function') {
      docEl.addEventListener('pointerleave', this.onDocPointerLeaveBound);
    }
    if (win) {
      win.addEventListener('scroll', this.onScrollBound, true);
      win.addEventListener('resize', this.onResizeBound);
      win.addEventListener('blur', this.onBlurBound);
      win.addEventListener('message', this.onMessageBound);
    }

    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (!settings.tooltipsEnabled) {
        this.hide();
        return;
      }
      if (
        this.visible &&
        this.activeAnchor &&
        (changed.has('tooltipShowShortcuts') ||
          changed.has('tooltipShowPhysics') ||
          changed.has('tooltipShowDetails'))
      ) {
        this.renderForAnchor(this.activeAnchor);
      }
    });
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private clearTimer(): void {
    if (this.showTimer !== null) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    this.clearHideTimer();
  }

  private scheduleHide(delayMs = UnifiedTooltipController.HIDE_GRACE_MS): void {
    this.clearHideTimer();
    if (!this.visible) {
      this.hide();
      return;
    }
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.hide();
    }, delayMs);
  }

  private linkDescribedBy(anchor: Element): void {
    this.unlinkDescribedBy();
    this.describedAnchor = anchor;
    this.prevDescribedBy = anchor.getAttribute('aria-describedby');
    const tokens = (this.prevDescribedBy ?? '')
      .split(/\s+/)
      .filter((t) => t.length > 0 && t !== TOOLTIP_ELEMENT_ID);
    tokens.push(TOOLTIP_ELEMENT_ID);
    anchor.setAttribute('aria-describedby', tokens.join(' '));
  }

  private unlinkDescribedBy(): void {
    if (!this.describedAnchor) return;
    if (this.prevDescribedBy === null) {
      this.describedAnchor.removeAttribute('aria-describedby');
    } else {
      this.describedAnchor.setAttribute('aria-describedby', this.prevDescribedBy);
    }
    this.describedAnchor = null;
    this.prevDescribedBy = null;
  }

  private handlePointerOver(e: PointerEvent): void {
    if (e.pointerType === 'touch') return;
    // WCAG 1.4.13 (Hoverable): keep tooltip open when pointer moves onto the tooltip card itself
    if (safeContains(this.el, e.target)) {
      this.clearHideTimer();
      return;
    }
    if (isElementLike(e.target)) {
      // Immediately hide parent tooltip when pointer enters an embedded iframe portal
      if (e.target.tagName.toUpperCase() === 'IFRAME') {
        this.hide();
        return;
      }
      promoteAncestorTitles(e.target);
    }
    const anchor = findTooltipAnchor(e.target);
    if (!anchor) return;
    promoteAncestorTitles(anchor);

    const settings = settingsStore.get();
    if (!settings.tooltipsEnabled) {
      this.hide();
      return;
    }

    if (anchor === this.activeAnchor && (this.visible || this.showTimer !== null)) {
      this.clearHideTimer();
      return;
    }

    this.scheduleShow(anchor, settings.tooltipDelayMs);
  }

  private handlePointerOut(e: PointerEvent): void {
    if (!this.activeAnchor) return;
    const related = e.relatedTarget;
    if (related) {
      if (
        safeContains(this.activeAnchor, related) ||
        findTooltipAnchor(related) === this.activeAnchor
      ) {
        this.clearHideTimer();
        return;
      }
      if (safeContains(this.el, related)) {
        this.clearHideTimer();
        return;
      }
    }
    const target = e.target;
    const fromAnchor =
      !target ||
      safeContains(this.activeAnchor, target) ||
      findTooltipAnchor(target) === this.activeAnchor;
    const fromTooltip = safeContains(this.el, target);
    if (!fromAnchor && !fromTooltip) return;
    this.scheduleHide();
  }

  private handleFocusIn(e: FocusEvent): void {
    if (isElementLike(e.target)) {
      // Immediately hide parent tooltip when pointer enters an embedded iframe portal
      if (e.target.tagName.toUpperCase() === 'IFRAME') {
        this.hide();
        return;
      }
      promoteAncestorTitles(e.target);
    }
    const anchor = findTooltipAnchor(e.target);
    if (!anchor) return;
    promoteAncestorTitles(anchor);

    const settings = settingsStore.get();
    if (!settings.tooltipsEnabled) {
      this.hide();
      return;
    }

    // Avoid distracting focus tooltips immediately after a pointer click
    if (Date.now() - this.lastPointerDownAt < 150) return;

    let isFocusVisible = true;
    if (typeof anchor.matches === 'function') {
      try {
        isFocusVisible = anchor.matches(':focus-visible');
      } catch {
        isFocusVisible = true;
      }
    }
    if (!isFocusVisible) return;

    this.scheduleShow(anchor, Math.min(settings.tooltipDelayMs, 220));
  }

  private handleFocusOut(e: FocusEvent): void {
    if (!this.activeAnchor) return;
    const target = e.target;
    const fromAnchor =
      !target ||
      target === this.activeAnchor ||
      safeContains(this.activeAnchor, target) ||
      findTooltipAnchor(target) === this.activeAnchor;
    const fromTooltip = Boolean(
      this.el &&
        target &&
        (target === this.el || safeContains(this.el, target)),
    );
    if (!fromAnchor && !fromTooltip) return;
    const related = e.relatedTarget;
    if (
      related &&
      (safeContains(this.activeAnchor, related) ||
        findTooltipAnchor(related) === this.activeAnchor ||
        safeContains(this.el, related))
    ) {
      return;
    }
    this.hide();
  }

  private handleScroll(e?: Event): void {
    if (!this.activeAnchor) return;
    if (!this.activeAnchor.isConnected) {
      this.hide();
      return;
    }
    const target = e?.target;
    const doc = this.installedDoc ?? (typeof document !== 'undefined' ? document : null);
    const isScrollContainer =
      isElementLike(target) &&
      target !== doc?.documentElement &&
      target !== doc?.body;
    if (isScrollContainer) {
      if (typeof target.contains === 'function' && !safeContains(target, this.activeAnchor)) {
        return;
      }
      if (!this.visible) {
        this.hide();
        return;
      }
      const cRes = readElementRect(target);
      if (cRes.kind === 'valid') {
        const aRect = this.resolveAnchorRect(this.activeAnchor);
        if (!aRect) {
          this.hide();
          return;
        }
        const win = this.installedWin ?? (typeof window !== 'undefined' ? window : null);
        const style = readComputedStyleSafe(win, target);
        const clipsX = isClippingOverflow(style?.overflowX);
        const clipsY = isClippingOverflow(style?.overflowY);
        if (
          (clipsY && (aRect.bottom <= cRes.rect.top || aRect.top >= cRes.rect.bottom)) ||
          (clipsX && (aRect.right <= cRes.rect.left || aRect.left >= cRes.rect.right))
        ) {
          this.hide();
          return;
        }
      }
    } else if (!this.visible) {
      this.hide();
      return;
    }
    this.positionTooltip(this.activeAnchor, this.activePlacement, { hideIfOffscreen: true });
  }

  private handleResize(): void {
    if (!this.visible || !this.activeAnchor) {
      if (this.activeAnchor && !this.activeAnchor.isConnected) {
        this.hide();
      }
      return;
    }
    if (!this.activeAnchor.isConnected) {
      this.hide();
      return;
    }
    this.positionTooltip(this.activeAnchor, this.activePlacement, { hideIfOffscreen: false });
  }

  private resolveAnchorRect(anchor: Element): ValidRect | null {
    const primary = readElementRect(anchor);
    if (primary.kind === 'valid') return primary.rect;
    if (primary.kind === 'invalid') return null;
    const fallback =
      (typeof anchor.closest === 'function' ? anchor.closest('label') : null) ??
      anchor.parentElement;
    if (!fallback) return null;
    const fbRes = readElementRect(fallback);
    return fbRes.kind === 'valid' ? fbRes.rect : null;
  }

  private positionTooltip(
    anchor: Element,
    placement: ParsedTooltipPayload['placement'],
    options?: { hideIfOffscreen?: boolean },
  ): boolean {
    if (!this.el || !anchor.isConnected) {
      this.hide();
      return false;
    }

    const rect = this.resolveAnchorRect(anchor);
    if (!rect) {
      this.hide();
      return false;
    }

    const win = this.installedWin ?? (typeof window !== 'undefined' ? window : null);
    const doc = this.installedDoc ?? (typeof document !== 'undefined' ? document : null);

    // Account for CSS zoom on <html> (standalone portal pages scale by 1.12 at >= 1400 px)
    const docStyle = doc?.documentElement ? readComputedStyleSafe(win, doc.documentElement) : null;
    const rawZoom = docStyle
      ? parseFloat((docStyle as { zoom?: string }).zoom || '1')
      : 1;
    const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;

    const vw =
      win && Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 1280;
    const vh =
      win && Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 720;

    if (
      options?.hideIfOffscreen &&
      (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw)
    ) {
      this.hide();
      return false;
    }

    // Measure off-frame before showing/repositioning
    this.el.style.left = '-9999px';
    this.el.style.top = '-9999px';
    this.el.classList.add('is-measuring');

    const rawW = Number(this.el.offsetWidth);
    const rawH = Number(this.el.offsetHeight);
    const tipW = (Number.isFinite(rawW) && rawW > 0 ? rawW : 220) * zoom;
    const tipH = (Number.isFinite(rawH) && rawH > 0 ? rawH : 48) * zoom;
    this.el.classList.remove('is-measuring');

    const marginX = vw > VIEWPORT_MARGIN * 2 ? VIEWPORT_MARGIN : 0;
    const marginY = vh > VIEWPORT_MARGIN * 2 ? VIEWPORT_MARGIN : 0;

    const place = (side: 'top' | 'bottom' | 'left' | 'right') => {
      if (side === 'bottom') {
        return {
          left: rect.left + rect.width / 2 - tipW / 2,
          top: rect.bottom + ANCHOR_GAP,
        };
      }
      if (side === 'top') {
        return {
          left: rect.left + rect.width / 2 - tipW / 2,
          top: rect.top - tipH - ANCHOR_GAP,
        };
      }
      if (side === 'right') {
        return {
          left: rect.right + ANCHOR_GAP,
          top: rect.top + rect.height / 2 - tipH / 2,
        };
      }
      return {
        left: rect.left - tipW - ANCHOR_GAP,
        top: rect.top + rect.height / 2 - tipH / 2,
      };
    };

    const fitsVert = (top: number) => top >= marginY && top + tipH <= vh - marginY;
    const fitsHoriz = (left: number) => left >= marginX && left + tipW <= vw - marginX;

    const order: Array<'top' | 'bottom' | 'left' | 'right'> =
      placement === 'top'
        ? ['top', 'bottom', 'right', 'left']
        : placement === 'right'
          ? ['right', 'bottom', 'top', 'left']
          : placement === 'left'
            ? ['left', 'bottom', 'top', 'right']
            : ['bottom', 'top', 'right', 'left'];

    let chosenSide: 'top' | 'bottom' | 'left' | 'right' = order[0];
    let pos = place(chosenSide);

    for (const side of order) {
      const candidate = place(side);
      const ok =
        side === 'top' || side === 'bottom'
          ? fitsVert(candidate.top)
          : fitsHoriz(candidate.left) && fitsVert(candidate.top);
      if (ok) {
        chosenSide = side;
        pos = candidate;
        break;
      }
    }

    const maxLeft = Math.max(marginX, vw - tipW - marginX);
    const maxTop = Math.max(marginY, vh - tipH - marginY);
    let clampedLeft = Math.max(marginX, Math.min(maxLeft, Math.round(pos.left)));
    if (chosenSide === 'right') {
      clampedLeft = Math.max(rect.right + 6, Math.min(maxLeft, Math.round(pos.left)));
      clampedLeft = Math.min(maxLeft, clampedLeft);
    }
    const clampedTop = Math.max(marginY, Math.min(maxTop, Math.round(pos.top)));

    const finalLeft = Math.round(clampedLeft / zoom);
    const finalTop = Math.round(clampedTop / zoom);
    if (!Number.isFinite(finalLeft) || !Number.isFinite(finalTop)) {
      this.hide();
      return false;
    }

    this.el.setAttribute('data-placement', chosenSide);
    this.el.style.left = `${finalLeft}px`;
    this.el.style.top = `${finalTop}px`;
    return true;
  }

  private scheduleShow(anchor: Element, delayMs: number): void {
    if (!this.installed || !anchor.isConnected) {
      this.hide();
      return;
    }
    this.ensureTooltipCss();
    this.clearTimer();
    this.unlinkDescribedBy();
    this.activeAnchor = anchor;

    const safeDelay = Number.isFinite(delayMs) ? Math.min(MAX_SHOW_DELAY_MS, Math.max(0, delayMs)) : 0;
    if (this.visible || safeDelay <= 0) {
      this.renderForAnchor(anchor);
      return;
    }

    this.showTimer = setTimeout(() => {
      this.showTimer = null;
      if (!this.installed || this.activeAnchor !== anchor || !anchor.isConnected) {
        if (this.activeAnchor === anchor) this.hide();
        return;
      }
      if (!settingsStore.get().tooltipsEnabled) {
        this.hide();
        return;
      }
      this.renderForAnchor(anchor);
    }, safeDelay);
  }

  private renderForAnchor(anchor: Element): void {
    if (!this.installed || !anchor.isConnected) {
      this.hide();
      return;
    }
    this.ensureTooltipCss();
    if (!this.el || !this.headEl || !this.titleEl || !this.shortcutEl || !this.bodyEl || !this.physicsEl) {
      return;
    }
    const settings = settingsStore.get();
    const payload = parseTooltipPayload(anchor);
    if (!settings.tooltipsEnabled && !payload?.warning) {
      this.hide();
      return;
    }

    if (!payload || menuOpenElsewhere(anchor) || anchorPopupOpen(anchor)) {
      this.hide();
      return;
    }

    const doc = this.installedDoc ?? (typeof document !== 'undefined' ? document : null);
    const fsHost = doc
      ? ((doc as { fullscreenElement?: Element | null }).fullscreenElement ?? doc.body)
      : null;
    if (fsHost && this.el.parentElement !== fsHost && typeof fsHost.appendChild === 'function') {
      fsHost.appendChild(this.el);
    }

    const { showShortcut, showPhysics, showTitle, showBody } = tooltipSlots(payload, settings);

    if (!showTitle && !showBody && !showPhysics) {
      this.hide();
      return;
    }

    if (showTitle) {
      setSafeTooltipSlot(this.titleEl, payload.title);
    } else {
      this.titleEl.textContent = '';
    }
    this.titleEl.hidden = !showTitle;

    this.shortcutEl.textContent = formatShortcutLabel(payload.shortcut);
    this.shortcutEl.hidden = !showShortcut;

    this.headEl.hidden = !showTitle && !showShortcut;

    if (showBody) {
      setSafeTooltipSlot(this.bodyEl, payload.body);
    } else {
      this.bodyEl.textContent = '';
    }
    this.bodyEl.hidden = !showBody;

    if (showPhysics) {
      setSafeTooltipSlot(this.physicsEl, payload.physics);
    } else {
      this.physicsEl.textContent = '';
    }
    this.physicsEl.hidden = !showPhysics;
    // a bare label lets clicks through to the control it covers
    this.el.classList[showBody || showPhysics ? 'add' : 'remove']('has-text');

    this.activePlacement = payload.placement;
    if (!this.positionTooltip(anchor, payload.placement, { hideIfOffscreen: false })) {
      return;
    }

    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.add('visible');
    this.visible = true;
    // The card has no box until it is visible. Hidden again in the same task, so nothing is painted.
    if (coversClearPopover(this.el, anchor, doc)) {
      this.hide();
      return;
    }
    this.linkDescribedBy(anchor);
    this.broadcastHideToChildFrames();
  }

  hide(): void {
    this.clearTimer();
    this.unlinkDescribedBy();
    this.activeAnchor = null;
    this.activePlacement = 'auto';
    if (!this.el) {
      this.visible = false;
      return;
    }
    this.el.classList.remove('visible');
    this.el.setAttribute('aria-hidden', 'true');
    this.visible = false;
  }

  dispose(): void {
    this.hide();
    this.observer?.disconnect();
    this.observer = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    const doc = this.installedDoc;
    const docEl = this.installedDocEl;
    const win = this.installedWin;
    if (doc) {
      doc.removeEventListener('pointerenter', this.onPointerEnterBound, true);
      doc.removeEventListener('pointerover', this.onPointerOverBound, true);
      doc.removeEventListener('pointerout', this.onPointerOutBound, true);
      doc.removeEventListener('pointerdown', this.onPointerDownBound, true);
      doc.removeEventListener('click', this.onClickBound, true);
      doc.removeEventListener('focusin', this.onFocusInBound, true);
      doc.removeEventListener('focusout', this.onFocusOutBound, true);
      doc.removeEventListener('keydown', this.onKeyDownBound, true);
      doc.removeEventListener('fullscreenchange', this.onFullscreenChangeBound);
    }
    if (docEl && typeof docEl.removeEventListener === 'function') {
      docEl.removeEventListener('pointerleave', this.onDocPointerLeaveBound);
    }
    if (win) {
      win.removeEventListener('scroll', this.onScrollBound, true);
      win.removeEventListener('resize', this.onResizeBound);
      win.removeEventListener('blur', this.onBlurBound);
      win.removeEventListener('message', this.onMessageBound);
    }
    this.el?.remove();
    this.el = null;
    this.headEl = null;
    this.titleEl = null;
    this.shortcutEl = null;
    this.bodyEl = null;
    this.physicsEl = null;
    if (doc && activeControllerByDoc.get(doc) === this) {
      activeControllerByDoc.delete(doc);
      if (docEl && typeof docEl.removeAttribute === 'function') {
        docEl.removeAttribute('data-cgs-unified-tooltip');
      }
    }
    this.installedDoc = null;
    this.installedDocEl = null;
    this.installedWin = null;
    this.verifiedParentOrigin = null;
    this.lastPointerDownAt = 0;
    this.installed = false;
  }
}

export const unifiedTooltip = new UnifiedTooltipController();

export function installUnifiedTooltip(): void {
  unifiedTooltip.install();
}

// Backwards-compatible aliases
export const TooltipManager = UnifiedTooltipController;
export const tooltipManager = unifiedTooltip;
export const installTooltipManager = installUnifiedTooltip;
