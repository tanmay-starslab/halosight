/**
 * Mount the static /docs portal (docs-site/index.html + styles.css + docs.js) in a happy-dom
 * window so tests can drive the real page: computed styles, media queries, events.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Window } from 'happy-dom';

const REPO_ROOT = resolve(process.cwd(), '..');

export function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

export interface DocsSearchApi {
  search: (query: string) => Array<{ entry: { id: string; title: string; section: string }; score: number }>;
}

export interface MountedDocs {
  win: Window;
  doc: Document;
  css: (sel: string) => CSSStyleDeclaration;
  search: DocsSearchApi;
  /** Resize the window and fire `change` on media query lists whose result flipped, as browsers do. */
  resize: (width: number, height?: number) => void;
  close: () => Promise<void>;
}

export function mountDocsSite(opts?: { width?: number; height?: number }): MountedDocs {
  // External <link>/<script> are not fetched in tests; inline the same files instead.
  const html = readRepoFile('docs-site/index.html')
    .replace(/<link[^>]*href="styles\.css"[^>]*>/, '')
    .replace(/<script[^>]*src="docs\.js"[^>]*><\/script>/, '');
  const win = new Window({ url: 'http://127.0.0.1:8899/docs/', width: opts?.width ?? 1280, height: opts?.height ?? 800 });
  const doc = win.document as unknown as Document;
  doc.write(html);
  doc.close();
  const style = doc.createElement('style');
  style.textContent = readRepoFile('docs-site/styles.css');
  doc.head.appendChild(style);
  // happy-dom re-evaluates MediaQueryList.matches on resize but does not fire `change`; track lists to do so.
  const lists: Array<{ mql: MediaQueryList; last: boolean }> = [];
  const nativeMatchMedia = win.matchMedia.bind(win);
  (win as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (q: string) => {
    const mql = nativeMatchMedia(q) as unknown as MediaQueryList;
    lists.push({ mql, last: mql.matches });
    return mql;
  };
  win.eval(readRepoFile('docs-site/docs.js'));
  return {
    win,
    doc,
    css: (sel: string) => {
      const el = doc.querySelector(sel);
      if (!el) throw new Error(`docs-site: no element matches ${sel}`);
      return win.getComputedStyle(el as never) as unknown as CSSStyleDeclaration;
    },
    search: (win as unknown as { HaloSightDocsSearch: DocsSearchApi }).HaloSightDocsSearch,
    resize: (width: number, height = 800) => {
      win.happyDOM.setWindowSize({ width, height });
      for (const entry of lists) {
        if (entry.mql.matches === entry.last) continue;
        entry.last = entry.mql.matches;
        entry.mql.dispatchEvent(new win.Event('change') as unknown as Event);
      }
    },
    close: async () => {
      await win.happyDOM.close();
    },
  };
}

export async function withDocsSite<T>(fn: (d: MountedDocs) => T | Promise<T>, opts?: { width?: number }): Promise<T> {
  const d = mountDocsSite(opts);
  try {
    return await fn(d);
  } finally {
    await d.close();
  }
}

export function key(d: MountedDocs, el: Element, k: string): void {
  el.dispatchEvent(new d.win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event);
}
