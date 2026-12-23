/**
 * Markdown to DOM for untrusted text (release notes). Builds elements and text nodes only: no innerHTML,
 * no HTML parsing, https links only. Headings, lists (one nested level), quotes, fenced code, paragraphs,
 * bold, italic, inline code and links are rendered; anything else stays plain text.
 */
export interface SafeMarkdownOptions {
  /** Longer input is cut at the last line break before this; also bounds the worst-case scan cost. */
  maxChars?: number;
  /** Top-level blocks; every list item counts as one. */
  maxBlocks?: number;
  classPrefix?: string;
}

const DEFAULT_MAX_CHARS = 8000;
const INLINE_DEPTH = 2;
// Emphasis markers inside identifiers and globs (snake_case, __init__.py, *.json, 2*3*4) are left alone.
const INLINE = new RegExp(
  [
    /\\(?<esc>[!-/:-@[-`{-~])/,
    /(?<tick>`+)(?<code>[^`]+)\k<tick>/,
    /\*\*(?<bold>\S(?:.*?\S)?)\*\*(?!\*)/,
    /(?<!\w)__(?<bold2>[^\s_](?:[^_]*?[^\s_])?)__(?!\w|\.\w)/,
    /(?<![\w*])\*(?<em>[^*\s](?:[^*]*?[^*\s])?)\*(?!\w|\.\w)/,
    /(?<!\w)_(?<em2>[^_\s](?:[^_]*?[^_\s])?)_(?!\w|\.\w)/,
    /(?<img>!?)\[(?<label>[^\]]*)\]\((?<href>[^)\s]*)\)/,
  ]
    .map((r) => r.source)
    .join('|'),
  'g',
);

/** https only and no credentials; anything else is not a link. */
function safeHttpsUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

function appendInline(parent: HTMLElement, text: string, depth = 0): void {
  let last = 0;
  const into = (el: HTMLElement, inner: string) => {
    if (depth < INLINE_DEPTH) appendInline(el, inner, depth + 1);
    else el.append(inner);
  };
  const wrap = (tag: 'strong' | 'em' | 'a', inner: string) => {
    const el = document.createElement(tag);
    into(el, inner);
    parent.append(el);
    return el;
  };
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    last = m.index + m[0].length;
    const g = m.groups!;
    const bold = g.bold ?? g.bold2;
    const em = g.em ?? g.em2;
    if (g.esc !== undefined) parent.append(g.esc);
    else if (g.code !== undefined) {
      const code = document.createElement('code');
      code.textContent = g.code;
      parent.append(code);
    } else if (bold !== undefined) wrap('strong', bold);
    else if (em !== undefined) wrap('em', em);
    else {
      // Images are never loaded; an image or an unsafe target leaves its label as text.
      const url = g.img ? null : safeHttpsUrl(g.href);
      if (!url) into(parent, g.label);
      else {
        const a = wrap('a', g.label || url.href) as HTMLAnchorElement;
        a.href = url.href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        // The label is untrusted, so the real destination is always one hover away.
        a.setAttribute('data-tooltip', url.hostname);
      }
    }
  }
  if (last < text.length) parent.append(text.slice(last));
}

/** Renders `source` into a new element. `truncated` is true when a limit cut the text. */
export function renderSafeMarkdown(
  source: string,
  opts: SafeMarkdownOptions = {},
): { el: HTMLElement; truncated: boolean } {
  const prefix = opts.classPrefix ?? 'cgs-md';
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const maxBlocks = opts.maxBlocks ?? Infinity;
  let text = typeof source === 'string' ? source : '';
  let truncated = text.length > maxChars;
  if (truncated) {
    // Cutting inside a line could orphan a marker and print it.
    const nl = text.lastIndexOf('\n', maxChars);
    text = text.slice(0, nl > 0 ? nl : maxChars);
  }

  const make = (tag: string, cls: string) => {
    const e = document.createElement(tag);
    e.className = `${prefix}-${cls}`;
    return e;
  };
  const box = document.createElement('div');
  box.className = prefix;
  let blocks = 0;
  let list: HTMLElement | null = null;
  let sub: HTMLElement | null = null;
  let para: string[] = [];
  let fence: string[] | null = null;

  const room = () => {
    if (blocks < maxBlocks) {
      blocks++;
      return true;
    }
    truncated = true;
    return false;
  };
  /** Ends the open paragraph and list, if any. */
  const flush = () => {
    if (para.length && room()) {
      const e = make('p', 'p');
      appendInline(e, para.join(' '));
      box.append(e);
    }
    para = [];
    list = null;
    sub = null;
  };
  const flushFence = () => {
    if (!fence) return;
    const pre = make('pre', 'pre');
    const code = document.createElement('code');
    code.textContent = fence.join('\n');
    pre.append(code);
    box.append(pre);
    fence = null;
  };

  for (const rawLine of text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (fence) {
      if (line.startsWith('```')) flushFence();
      else fence.push(rawLine);
      continue;
    }
    if (!line || /^([-*_])(?:\s*\1){2,}$/.test(line)) {
      flush();
      continue;
    }
    const indented = /^(?:\s{2,}|\t)/.test(rawLine);
    // "##Added" without the space is a common slip; a single "#123" is a reference, not a heading.
    const head = /^(#{1,6}(?=\s)|#{2,6}(?=[^#\s]))\s*(.*?)(?:\s+#+)?$/.exec(line);
    const item = /^(?:[-*+]|(\d{1,4})[.)])\s+(.*)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    if (line.startsWith('```')) {
      flush();
      if (!room()) break;
      fence = [];
    } else if (head) {
      flush();
      if (!room()) break;
      const e = make('div', 'h');
      e.setAttribute('role', 'heading');
      e.setAttribute('aria-level', String(Math.min(6, head[1].length + 2)));
      appendInline(e, head[2]);
      box.append(e);
    } else if (item) {
      if (para.length) flush();
      if (!room()) break;
      const tag = item[1] ? 'ol' : 'ul';
      const newList = () => {
        const l = make(tag, 'list');
        if (item[1] && item[1] !== '1') l.setAttribute('start', item[1]);
        return l;
      };
      const parentItem: Element | null = indented && list ? (list as HTMLElement).lastElementChild : null;
      let into: HTMLElement;
      if (parentItem) {
        if (!sub) parentItem.append((sub = newList()));
        into = sub;
      } else {
        sub = null;
        if (list?.tagName.toLowerCase() !== tag) box.append((list = newList()));
        into = list!;
      }
      const li = document.createElement('li');
      appendInline(li, item[2]);
      into.append(li);
    } else if (quote) {
      flush();
      if (!room()) break;
      const e = make('div', 'quote');
      appendInline(e, quote[1]);
      box.append(e);
    } else if (list && indented) {
      const li = ((sub ?? list) as HTMLElement).lastElementChild as HTMLElement;
      appendInline(li, ` ${line}`);
    } else {
      if (list) flush();
      para.push(line);
    }
  }
  flushFence();
  flush();
  if (truncated) {
    const more = make('div', 'more');
    more.textContent = '…';
    box.append(more);
  }
  return { el: box, truncated };
}
