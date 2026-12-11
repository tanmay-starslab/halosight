/**
 * Open a real modal in happy-dom and return the rules its injected stylesheets define, parsed by
 * the DOM (not matched in source text). Modals inject their CSS once per process, so the text is
 * cached per name and reused by later tests in the same file.
 */
import { withDom } from './domHarness';

export interface StyleRule {
  selector: string;
  style: CSSStyleDeclaration;
}

interface Openable {
  el?: HTMLElement;
  open?: (...a: never[]) => void;
  close?: (o?: { silent?: boolean }) => void;
}

const cssCache = new Map<string, string>();

export async function modalCss(name: string, make: () => Openable): Promise<string> {
  const hit = cssCache.get(name);
  if (hit) return hit;
  const prev = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
  try {
    await withDom(async () => {
      const m = make();
      if (m.el && !m.el.isConnected) document.body.appendChild(m.el);
      m.open?.();
      await new Promise((r) => setTimeout(r, 20));
      cssCache.set(name, Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n'));
      m.close?.({ silent: true });
    });
  } finally {
    globalThis.fetch = prev;
  }
  return cssCache.get(name) ?? '';
}

/** Parse CSS into style rules (media and nested rules flattened) inside a throwaway window. */
export async function modalRules(name: string, make: () => Openable, extraCss = ''): Promise<StyleRule[]> {
  const css = (await modalCss(name, make)) + '\n' + extraCss;
  return withDom(() => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    const out: StyleRule[] = [];
    const walk = (rules: ArrayLike<CSSRule>) => {
      for (const r of Array.from(rules) as Array<CSSRule & { selectorText?: string; style?: CSSStyleDeclaration; cssRules?: CSSRuleList }>) {
        if (r.selectorText && r.style) {
          for (const sel of r.selectorText.split(',')) out.push({ selector: sel.trim().replace(/'/g, '"'), style: r.style });
        } else if (r.cssRules) walk(r.cssRules);
      }
    };
    walk(style.sheet!.cssRules);
    return out;
  });
}
