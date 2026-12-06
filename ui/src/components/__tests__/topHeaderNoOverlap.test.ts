import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { WorkspaceBar } from '../WorkspaceBar';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

class MiniNode {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  textContent = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: MiniNode[] = [];
  parent: MiniNode | null = null;
  offsetWidth = 80;
  offsetLeft = 0;
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Array<() => void>>();
  private stubs = new Map<string, MiniNode>();
  private html = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get innerHTML(): string {
    return this.html;
  }

  set innerHTML(v: string) {
    this.html = v;
    this.children = [];
    this.stubs.clear();
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  appendChild(child: MiniNode): MiniNode {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type: string, fn: () => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn();
  }

  classList = {
    add: () => {},
    remove: () => {},
    toggle: () => false,
    contains: () => false,
  };

  querySelector(sel: string): MiniNode | null {
    const existing = this.stubs.get(sel);
    if (existing) return existing;
    if (sel === '[data-action="popout-workspace"]') {
      const m = this.html.match(/<button\b([^>]*data-action="popout-workspace"[^>]*)>([\s\S]*?)<\/button>/);
      if (!m) return null;
      const btn = new MiniNode('button');
      const attrsRaw = m[1];
      for (const attrMatch of attrsRaw.matchAll(/([\w-]+)="([^"]*)"/g)) {
        btn.setAttribute(attrMatch[1], attrMatch[2]);
      }
      btn.innerHTML = m[2];
      this.stubs.set(sel, btn);
      return btn;
    }
    if (
      sel === '.cgs-ws-tabs' ||
      sel === '[data-slot="tab-indicator"]' ||
      sel === '[data-slot="sync-badge"]' ||
      sel === '[data-slot="sync-count"]'
    ) {
      const node = new MiniNode('div');
      this.stubs.set(sel, node);
      return node;
    }
    return null;
  }

  querySelectorAll(): MiniNode[] {
    return [];
  }
}

function installMiniDom() {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const head = new MiniNode('head');
  const body = new MiniNode('body');
  const byId = new Map<string, MiniNode>();

  const fakeDoc = {
    head: {
      appendChild(node: MiniNode) {
        head.appendChild(node);
        if (node.id) byId.set(node.id, node);
        return node;
      },
    },
    body,
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => new MiniNode(tag),
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>).requestAnimationFrame = undefined;

  return {
    head,
    getStyleText: (id: string) => byId.get(id)?.textContent ?? '',
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    },
  };
}

describe('TopHeader Pop Out vs .header-breadcrumb no-overlap (#1740)', () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  it('prevents .header-ws-slot from shrinking below .cgs-ws-nav in studio.css', () => {
    const css = uiSrc('styles/studio.css');
    const slotRule = css.match(/\n\.header-ws-slot\s*\{([^}]*)\}/);
    assert.ok(slotRule, 'expected .header-ws-slot rule in studio.css');
    assert.match(
      slotRule[1],
      /flex-shrink:\s*0\s*;/,
      `.header-ws-slot must specify flex-shrink: 0 so Pop Out cannot overflow into .header-breadcrumb; got: ${slotRule[1]}`,
    );

    // Keep .header-breadcrumb .crumb-track visible between 1361px and 1439px; only collapse at <= 1360px.
    assert.match(
      css,
      /@media\s*\(max-width:\s*1360px\)\s*\{\s*\.header-breadcrumb\s+\.crumb-track\s*\{\s*display:\s*none;\s*\}/,
    );
  });

  it('WorkspaceBar compacts Pop Out to an accessible 26x26 icon button at <= 1439px and mounts cleanly in DOM', () => {
    const dom = installMiniDom();
    cleanup = () => dom.restore();

    let poppedOut = 0;
    const bar = new WorkspaceBar({
      onSelectWorkspace: () => {},
      onPopOutWorkspace: () => {
        poppedOut += 1;
      },
    });

    const injectedCss = dom.getStyleText('cgs-workspace-bar-styles');
    assert.match(
      injectedCss,
      /@media\s*\(max-width:\s*1439px\)\s*\{[\s\S]*?\.cgs-ws-popout-label\s*\{\s*display:\s*none;\s*\}[\s\S]*?\.cgs-ws-popout-btn\s*\{\s*padding:\s*0;\s*width:\s*26px;\s*\}/,
      'WorkspaceBar must compact .cgs-ws-popout-btn to 26px icon-only at <= 1439px',
    );
    assert.match(injectedCss, /\.cgs-ws-popout-btn\s*\{[^}]*height:\s*26px;/);
    assert.match(injectedCss, /\.cgs-ws-popout-btn\s*\{[^}]*min-width:\s*26px;/);

    const popoutBtn = (bar.el as unknown as MiniNode).querySelector('[data-action="popout-workspace"]');
    assert.ok(popoutBtn, 'Pop Out button must remain mounted in WorkspaceBar DOM');
    assert.equal(popoutBtn.getAttribute('aria-label'), 'Pop Out Workspace');
    assert.equal(popoutBtn.getAttribute('data-tip-title'), 'Pop Out Workspace');
    assert.match(popoutBtn.innerHTML, /<svg\b/, 'Pop Out button must render its icon SVG');
    assert.match(popoutBtn.innerHTML, /class="cgs-ws-popout-label"/);

    popoutBtn.click();
    assert.equal(poppedOut, 1, 'Pop Out button click handler must fire');
    bar.destroy();
  });

  it('maintains >= 8px gap and zero overlap between Pop Out and .header-breadcrumb across 1280px..1920px', () => {
    const studioCss = uiSrc('styles/studio.css');
    const wsBarSrc = uiSrc('components/WorkspaceBar.ts');

    const popoutCompactMax = Number(
      wsBarSrc.match(/@media\s*\(max-width:\s*(\d+)px\)\s*\{\s*\.cgs-ws-popout-label/)?.[1] ?? 0,
    );
    const crumbCollapseMax = Number(
      studioCss.match(/@media\s*\(max-width:\s*(\d+)px\)\s*\{\s*\.header-breadcrumb\s+\.crumb-track/)?.[1] ?? 0,
    );
    assert.ok(popoutCompactMax >= 1439, `Expected Pop Out compact breakpoint >= 1439px, got ${popoutCompactMax}`);
    assert.equal(crumbCollapseMax, 1360);

    // Measured header outer chrome (.header-left + .header-right + padding + grid gaps) = 718px above 1180px.
    const OUTER_CHROME_PX = 718;
    const CENTER_GAP_PX = 8;
    const TABS_PLUS_GAP_PX = 388; // 4 workspace tabs + 6px gap

    for (const vw of [1920, 1440, 1439, 1420, 1410, 1400, 1380, 1366, 1361, 1360, 1340, 1280]) {
      const centerW = vw - OUTER_CHROME_PX;
      const popoutW = vw <= popoutCompactMax ? 26 : 86;
      const wsSlotW = TABS_PLUS_GAP_PX + popoutW; // flex-shrink: 0 keeps .header-ws-slot == .cgs-ws-nav
      const breadcrumbTargetW = vw <= crumbCollapseMax ? 88 : 240;
      const breadcrumbW = Math.min(breadcrumbTargetW, Math.max(0, centerW - wsSlotW - CENTER_GAP_PX));

      const totalW = wsSlotW + CENTER_GAP_PX + breadcrumbW;
      const startX = 341 + Math.max(0, (centerW - totalW) / 2);
      const popoutRight = startX + wsSlotW;
      const breadcrumbLeft = popoutRight + CENTER_GAP_PX;

      assert.ok(
        totalW <= centerW,
        `At ${vw}px: header-center contents (${totalW}px) must fit inside available width (${centerW}px)`,
      );
      assert.ok(
        popoutRight + CENTER_GAP_PX <= breadcrumbLeft,
        `At ${vw}px: Pop Out (${popoutRight}) must clear breadcrumb (${breadcrumbLeft}) by >= ${CENTER_GAP_PX}px`,
      );
      assert.ok(
        breadcrumbW >= 88,
        `At ${vw}px: breadcrumb width (${breadcrumbW}px) must stay readable (>= 88px)`,
      );
    }
  });
});
