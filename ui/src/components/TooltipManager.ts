import { settingsStore, type StudioSettings } from '../state/settings';

const TOOLTIP_SELECTOR = '[data-tip], [data-tip-title], [data-native-title], [title]';
const VIEWPORT_MARGIN = 10;
const ANCHOR_GAP = 8;

interface ParsedTooltipPayload {
  title: string;
  body: string;
  physics: string;
  shortcut: string;
  placement: 'top' | 'bottom' | 'left' | 'right' | 'auto';
}

/** Which tooltip parts to render on hover for the current settings. */
export function tooltipSlots(
  payload: Pick<ParsedTooltipPayload, 'title' | 'body' | 'physics' | 'shortcut'>,
  settings: Pick<StudioSettings, 'tooltipShowShortcuts' | 'tooltipShowPhysics' | 'tooltipShowDetails'>,
): { showTitle: boolean; showBody: boolean; showPhysics: boolean; showShortcut: boolean } {
  const showTitle = payload.title.length > 0;
  return {
    showTitle,
    // Body text is opt-in, except when there is no title to show instead.
    showBody: payload.body.length > 0 && (settings.tooltipShowDetails || !showTitle),
    showPhysics: settings.tooltipShowPhysics && payload.physics.length > 0,
    showShortcut: settings.tooltipShowShortcuts && payload.shortcut.length > 0,
  };
}

function shouldStashTitle(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'IFRAME' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') return false;
  return el.hasAttribute('title');
}

function stashNativeTitle(el: Element): void {
  if (!shouldStashTitle(el)) return;
  const raw = el.getAttribute('title');
  if (raw !== null) {
    if (raw.trim().length > 0) {
      el.dataset.nativeTitle = raw;
    } else {
      delete el.dataset.nativeTitle;
    }
    el.removeAttribute('title');
  }
}

function stashSubtreeTitles(root: ParentNode): void {
  if (root instanceof Element) {
    stashNativeTitle(root);
  }
  const nodes = root.querySelectorAll('[title]');
  for (let i = 0; i < nodes.length; i++) {
    stashNativeTitle(nodes[i]);
  }
}

/**
 * Parse a trailing keyboard shortcut like "(⌘K)", "(T)", "(Alt+1)", "(\\ or ⌘B)"
 * from legacy native `title` text when no explicit `data-tip-shortcut` is provided.
 */
function extractLegacyShortcut(raw: string): { text: string; shortcut: string } {
  const m = raw.match(/\s*\(([⌘⌥⇧⌃]?[A-Za-z0-9?\\/+,←→-]+(?:\s*(?:or|\/)\s*[⌘⌥⇧⌃]?[A-Za-z0-9?\\/+,←→-]+)?)\)\s*$/);
  if (!m) return { text: raw, shortcut: '' };
  const candidate = m[1].trim();
  if (candidate.length > 16) return { text: raw, shortcut: '' };
  // Avoid mistaking physics units or counts like "(901 objects)" or "(kpc)" for shortcuts
  if (/^(?:kpc|pc|Mpc|AU|dex|km\/s|CSV|PNG|UV|EUV|X-ray|HF|SSD)$/i.test(candidate)) {
    return { text: raw, shortcut: '' };
  }
  if (/\d+\s+[a-z]/i.test(candidate)) {
    return { text: raw, shortcut: '' };
  }
  const stripped = raw.slice(0, m.index).trim();
  if (!stripped) return { text: raw, shortcut: '' };
  return { text: stripped, shortcut: candidate };
}

function parseTooltipPayload(el: HTMLElement): ParsedTooltipPayload | null {
  if (el.hasAttribute('data-tip-ignore')) return null;

  // Defensively ensure native title is stashed
  stashNativeTitle(el);

  const explicitTitle = (el.dataset.tipTitle ?? '').trim();
  const explicitBody = (el.dataset.tip ?? '').trim();
  const explicitPhysics = (el.dataset.tipPhysics ?? '').trim();
  let shortcut = (el.dataset.tipShortcut ?? '').trim();

  const rawPlacement = (el.dataset.tipPlacement ?? 'auto').toLowerCase();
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
    };
  }

  const nativeRaw = (el.dataset.nativeTitle ?? '').trim();
  if (!nativeRaw) return null;

  const lines = nativeRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return null;

  if (lines.length === 1) {
    const first = lines[0];
    const parsed = shortcut ? { text: first, shortcut } : extractLegacyShortcut(first);
    shortcut = parsed.shortcut;

    // Split "Title: description" or "Title — description" cleanly
    const colonMatch = parsed.text.match(/^([^:—]{2,44})(?::|\s+—\s+)\s*(.{4,})$/);
    if (colonMatch) {
      return {
        title: colonMatch[1].trim(),
        body: colonMatch[2].trim(),
        physics: explicitPhysics,
        shortcut,
        placement,
      };
    }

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

  const headParsed = shortcut ? { text: lines[0], shortcut } : extractLegacyShortcut(lines[0]);
  return {
    title: headParsed.text,
    body: lines.slice(1).join('\n'),
    physics: explicitPhysics,
    shortcut: headParsed.shortcut,
    placement,
  };
}

function findTooltipAnchor(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const candidate = target.closest<HTMLElement>(TOOLTIP_SELECTOR);
  if (!candidate) return null;
  if (candidate.hasAttribute('data-tip-ignore')) return null;
  if (candidate.tagName === 'IFRAME') return null;
  return candidate;
}

export class TooltipManager {
  private el: HTMLDivElement | null = null;
  private headEl: HTMLDivElement | null = null;
  private titleEl: HTMLSpanElement | null = null;
  private shortcutEl: HTMLElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private physicsEl: HTMLDivElement | null = null;

  private activeAnchor: HTMLElement | null = null;
  private visible = false;
  private showTimer: number | null = null;
  private installed = false;
  private observer: MutationObserver | null = null;
  private unsubSettings: (() => void) | null = null;

  private onPointerOverBound: (e: PointerEvent) => void;
  private onPointerOutBound: (e: PointerEvent) => void;
  private onPointerDownBound: () => void;
  private onFocusInBound: (e: FocusEvent) => void;
  private onFocusOutBound: (e: FocusEvent) => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onScrollBound: () => void;
  private onBlurBound: () => void;

  constructor() {
    this.onPointerOverBound = (e) => this.handlePointerOver(e);
    this.onPointerOutBound = (e) => this.handlePointerOut(e);
    this.onPointerDownBound = () => this.hide();
    this.onFocusInBound = (e) => this.handleFocusIn(e);
    this.onFocusOutBound = (e) => this.handleFocusOut(e);
    this.onKeyDownBound = (e) => {
      if (e.key === 'Escape') this.hide();
    };
    this.onScrollBound = () => this.hide();
    this.onBlurBound = () => this.hide();
  }

  install(): void {
    if (this.installed || typeof document === 'undefined') return;
    this.installed = true;

    const card = document.createElement('div');
    card.className = 'cgs-tooltip-card';
    card.setAttribute('data-cgs-tooltip', '');
    card.setAttribute('role', 'tooltip');
    card.setAttribute('aria-hidden', 'true');
    card.innerHTML = `
      <div class="cgs-tip-head" data-tip-slot="head">
        <span class="cgs-tip-title" data-tip-slot="title"></span>
        <kbd class="cgs-tip-kbd" data-tip-slot="shortcut" hidden></kbd>
      </div>
      <div class="cgs-tip-body" data-tip-slot="body" hidden></div>
      <div class="cgs-tip-physics" data-tip-slot="physics" hidden></div>
    `;
    document.body.appendChild(card);

    this.el = card;
    this.headEl = card.querySelector('[data-tip-slot="head"]');
    this.titleEl = card.querySelector('[data-tip-slot="title"]');
    this.shortcutEl = card.querySelector('[data-tip-slot="shortcut"]');
    this.bodyEl = card.querySelector('[data-tip-slot="body"]');
    this.physicsEl = card.querySelector('[data-tip-slot="physics"]');

    // Stash all existing native title attributes immediately so OS tooltips never double-fire
    stashSubtreeTitles(document.body);

    // Watch for dynamically created elements or programmatic `.title = ...` mutations
    this.observer = new MutationObserver((records) => {
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec.type === 'attributes' && rec.attributeName === 'title' && rec.target instanceof Element) {
          stashNativeTitle(rec.target);
          if (this.visible && this.activeAnchor === rec.target) {
            this.renderForAnchor(this.activeAnchor);
          }
        } else if (rec.type === 'childList' && rec.addedNodes.length > 0) {
          for (let j = 0; j < rec.addedNodes.length; j++) {
            const node = rec.addedNodes[j];
            if (node instanceof Element) {
              stashSubtreeTitles(node);
            }
          }
        }
      }
    });
    this.observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['title'],
    });

    document.addEventListener('pointerover', this.onPointerOverBound, true);
    document.addEventListener('pointerout', this.onPointerOutBound, true);
    document.addEventListener('pointerdown', this.onPointerDownBound, true);
    document.addEventListener('focusin', this.onFocusInBound, true);
    document.addEventListener('focusout', this.onFocusOutBound, true);
    document.addEventListener('keydown', this.onKeyDownBound, true);
    window.addEventListener('scroll', this.onScrollBound, true);
    window.addEventListener('resize', this.onScrollBound);
    window.addEventListener('blur', this.onBlurBound);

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

  private clearTimer(): void {
    if (this.showTimer !== null) {
      window.clearTimeout(this.showTimer);
      this.showTimer = null;
    }
  }

  private handlePointerOver(e: PointerEvent): void {
    if (e.pointerType === 'touch') return;
    const anchor = findTooltipAnchor(e.target);
    if (!anchor) return;
    stashNativeTitle(anchor);

    const settings = settingsStore.get();
    if (!settings.tooltipsEnabled) {
      this.hide();
      return;
    }

    if (anchor === this.activeAnchor && (this.visible || this.showTimer !== null)) {
      return;
    }

    this.scheduleShow(anchor, settings.tooltipDelayMs);
  }

  private handlePointerOut(e: PointerEvent): void {
    if (!this.activeAnchor) return;
    const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (related && this.activeAnchor.contains(related)) return;
    this.hide();
  }

  private handleFocusIn(e: FocusEvent): void {
    const anchor = findTooltipAnchor(e.target);
    if (!anchor) return;
    stashNativeTitle(anchor);

    const settings = settingsStore.get();
    if (!settings.tooltipsEnabled) {
      this.hide();
      return;
    }

    // Show on keyboard focus-visible to avoid distracting mouse-click focus tooltips
    let isFocusVisible = false;
    try {
      isFocusVisible = anchor.matches(':focus-visible');
    } catch {
      isFocusVisible = false;
    }
    if (!isFocusVisible) return;

    this.scheduleShow(anchor, Math.min(settings.tooltipDelayMs, 220));
  }

  private handleFocusOut(e: FocusEvent): void {
    if (!this.activeAnchor) return;
    const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (related && this.activeAnchor.contains(related)) return;
    this.hide();
  }

  private scheduleShow(anchor: HTMLElement, delayMs: number): void {
    this.clearTimer();
    this.activeAnchor = anchor;

    if (this.visible) {
      // Smoothly reposition immediately when hopping between adjacent toolbar controls
      this.renderForAnchor(anchor);
      return;
    }

    this.showTimer = window.setTimeout(() => {
      this.showTimer = null;
      if (this.activeAnchor !== anchor || !anchor.isConnected) return;
      if (!settingsStore.get().tooltipsEnabled) {
        this.hide();
        return;
      }
      this.renderForAnchor(anchor);
    }, Math.max(0, delayMs));
  }

  private renderForAnchor(anchor: HTMLElement): void {
    if (!this.el || !this.headEl || !this.titleEl || !this.shortcutEl || !this.bodyEl || !this.physicsEl) {
      return;
    }
    const settings = settingsStore.get();
    if (!settings.tooltipsEnabled) {
      this.hide();
      return;
    }

    const payload = parseTooltipPayload(anchor);
    if (!payload) {
      this.hide();
      return;
    }

    const { showShortcut, showPhysics, showTitle, showBody } = tooltipSlots(payload, settings);

    if (!showTitle && !showBody && !showPhysics) {
      this.hide();
      return;
    }

    this.titleEl.textContent = payload.title;
    this.titleEl.hidden = !showTitle;

    this.shortcutEl.textContent = payload.shortcut;
    this.shortcutEl.hidden = !showShortcut;

    this.headEl.hidden = !showTitle && !showShortcut;

    this.bodyEl.textContent = payload.body;
    this.bodyEl.hidden = !showBody;

    this.physicsEl.textContent = payload.physics;
    this.physicsEl.hidden = !showPhysics;

    // Measure off-frame before showing
    this.el.style.left = '-9999px';
    this.el.style.top = '-9999px';
    this.el.classList.add('is-measuring');

    const tipW = this.el.offsetWidth || 220;
    const tipH = this.el.offsetHeight || 48;
    this.el.classList.remove('is-measuring');

    const rect = anchor.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      this.hide();
      return;
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;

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

    const fitsVert = (top: number) =>
      top >= VIEWPORT_MARGIN && top + tipH <= vh - VIEWPORT_MARGIN;
    const fitsHoriz = (left: number) =>
      left >= VIEWPORT_MARGIN && left + tipW <= vw - VIEWPORT_MARGIN;

    const order: Array<'top' | 'bottom' | 'left' | 'right'> =
      payload.placement === 'top'
        ? ['top', 'bottom', 'right', 'left']
        : payload.placement === 'right'
          ? ['right', 'bottom', 'top', 'left']
          : payload.placement === 'left'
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

    const clampedLeft = Math.max(
      VIEWPORT_MARGIN,
      Math.min(vw - tipW - VIEWPORT_MARGIN, Math.round(pos.left)),
    );
    const clampedTop = Math.max(
      VIEWPORT_MARGIN,
      Math.min(vh - tipH - VIEWPORT_MARGIN, Math.round(pos.top)),
    );

    this.el.dataset.placement = chosenSide;
    this.el.style.left = `${clampedLeft}px`;
    this.el.style.top = `${clampedTop}px`;
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.add('visible');
    this.visible = true;
  }

  hide(): void {
    this.clearTimer();
    this.activeAnchor = null;
    if (!this.el) return;
    if (this.visible) {
      this.el.classList.remove('visible');
      this.el.setAttribute('aria-hidden', 'true');
      this.visible = false;
    }
  }

  dispose(): void {
    this.hide();
    this.observer?.disconnect();
    this.observer = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    document.removeEventListener('pointerover', this.onPointerOverBound, true);
    document.removeEventListener('pointerout', this.onPointerOutBound, true);
    document.removeEventListener('pointerdown', this.onPointerDownBound, true);
    document.removeEventListener('focusin', this.onFocusInBound, true);
    document.removeEventListener('focusout', this.onFocusOutBound, true);
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    window.removeEventListener('scroll', this.onScrollBound, true);
    window.removeEventListener('resize', this.onScrollBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.el?.remove();
    this.el = null;
    this.installed = false;
  }
}

export const tooltipManager = new TooltipManager();

export function installTooltipManager(): void {
  tooltipManager.install();
}
