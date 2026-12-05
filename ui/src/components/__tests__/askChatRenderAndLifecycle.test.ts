import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeElement, installFakeDom } from './paletteFakeDom';
import { AskChatDrawer, appendMarkdownParagraph } from '../AskChatDrawer';
import { formatInlineLatexHtml } from '../../utils/mathFormat';

installFakeDom();
(globalThis as Record<string, unknown>).window ??= globalThis;

const tags = (el: FakeElement) => el.children.map((c) => c.tagName.toLowerCase());

function render(md: string): FakeElement {
  const div = new FakeElement('div');
  appendMarkdownParagraph(div as unknown as HTMLElement, md);
  return div;
}

/** Depth-first search over real children (FakeElement.querySelector returns stubs, so it cannot prove absence). */
function findAll(root: FakeElement, pred: (el: FakeElement) => boolean): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (n: FakeElement) => {
    for (const c of n.children) {
      if (pred(c)) out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}
const byAttr = (root: FakeElement, attr: string) => findAll(root, (el) => el.hasAttribute(attr));

describe('Ask chat Markdown rendering', () => {
  it('renders ## headings as bold lines, not raw hashes', () => {
    const div = render('## Fit results');
    assert.deepEqual(tags(div), ['p']);
    assert.ok(div.children[0].classList.contains('ask-msg-h'));
    const strong = div.children[0].children[0];
    assert.equal(strong.tagName, 'STRONG');
    assert.equal(strong.innerHTML, 'Fit results');
  });

  it('renders a pipe table with a header row and one row per line', () => {
    const div = render('## Fit\n| ion | logN |\n|---|:---:|\n| OVI | 14.2 |\n| CIV | 13.8 |\nDone.');
    assert.deepEqual(tags(div), ['p', 'div', 'p']);
    const table = div.children[1].children[0];
    assert.equal(table.tagName, 'TABLE');
    const [thead, tbody] = table.children;
    assert.deepEqual(tags(thead.children[0]), ['th', 'th']);
    assert.equal(thead.children[0].children[0].innerHTML, 'ion');
    assert.equal(tbody.children.length, 2);
    for (const tr of tbody.children) assert.deepEqual(tags(tr), ['td', 'td']);
    assert.equal(tbody.children[1].children[1].innerHTML, '13.8');
  });

  it('keeps prose with pipes (|b|, |v|) as a paragraph', () => {
    const div = render('|b| < 30 km/s and |v| > 10 km/s');
    assert.deepEqual(tags(div), ['p']);
    const single = render('| a | b |\n| c | d |');
    assert.deepEqual(tags(single), ['p'], 'no separator row, so not a table');
  });

  it('starts an ordered list at its first number', () => {
    const ol = render('3. third\n4. fourth').children[0] as FakeElement & { start?: number };
    assert.equal(ol.tagName, 'OL');
    assert.equal(ol.start, 3);
    assert.equal(ol.children.length, 2);
    const one = render('1. first').children[0] as FakeElement & { start?: number };
    assert.equal(one.start, undefined);
  });
});

describe('Ask chat inline math', () => {
  it('renders \\( \\) and \\[ \\] math instead of showing the delimiters', () => {
    const inline = formatInlineLatexHtml('Column \\(N_{\\rm OVI}\\) is high');
    assert.match(inline, /cgs-math/);
    assert.ok(!inline.includes('\\('), inline);
    const display = formatInlineLatexHtml('\\[ b = 10 \\]');
    assert.ok(!display.includes('\\['), display);
    assert.ok(!display.includes('$'), display);
  });

  it('stays XSS-safe inside the new delimiters', () => {
    const html = formatInlineLatexHtml('\\(<img src=x onerror=1>\\)');
    assert.ok(html.includes('&lt;img'), html);
    assert.ok(!html.includes('<img'), html);
  });

  it('bolds text that contains a single asterisk (M*)', () => {
    const html = formatInlineLatexHtml('**M* = 10 Msun** here');
    assert.match(html, /^<strong>/);
    assert.ok(!html.includes('**'), html);
  });
});

/** A bare drawer with only the elements appendBotMessage and bindEvents touch. */
function bareDrawer(): Record<string, unknown> & { logEl: FakeElement; el: FakeElement; inputEl: FakeElement } {
  const d = Object.create(AskChatDrawer.prototype) as Record<string, unknown>;
  const el = new FakeElement('aside');
  const logEl = new FakeElement('div');
  const inputEl = new FakeElement('textarea');
  el.append(logEl, inputEl);
  Object.assign(d, {
    el,
    logEl,
    inputEl,
    formEl: new FakeElement('form'),
    clearBtnEl: new FakeElement('button'),
    closeBtnEl: new FakeElement('button'),
    emptyEl: new FakeElement('div'),
    skeletonEl: Object.assign(new FakeElement('div'), { isConnected: false }),
    history: [],
    remoteHistory: [],
  });
  return d as Record<string, unknown> & { logEl: FakeElement; el: FakeElement; inputEl: FakeElement };
}

/** Drains pending promise callbacks without relying on timers (some tests mock setTimeout). */
const flush = async () => {
  for (let k = 0; k < 20; k++) await Promise.resolve();
};

describe('Ask chat Copy button', () => {
  const clickCopy = async (nav: unknown) => {
    const prev = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
    try {
      const d = bareDrawer();
      (d.appendBotMessage as (r: unknown) => void).call(d, { paragraphs: ['answer'] });
      const btn = byAttr(d.logEl, 'data-ask-copy')[0];
      assert.ok(btn, 'copy button rendered');
      btn.dispatch('click');
      await flush();
      const label = btn.children.find((c) => c.tagName === 'SPAN')!;
      return { label: label.textContent, copied: btn.classList.contains('is-copied') };
    } finally {
      if (prev) Object.defineProperty(globalThis, 'navigator', prev);
    }
  };

  it('says Copy failed when no clipboard is available', async () => {
    assert.deepEqual(await clickCopy({}), { label: 'Copy failed', copied: false });
  });

  it('says Copied when the clipboard write succeeds', async () => {
    let written = '';
    const nav = { clipboard: { writeText: async (t: string) => void (written = t) } };
    assert.deepEqual(await clickCopy(nav), { label: 'Copied', copied: true });
    assert.match(written, /answer/);
  });
});

describe('Ask chat Escape during IME composition', () => {
  it('does not close the drawer and does not reach the global handler', () => {
    const d = bareDrawer();
    let closed = 0;
    d.close = () => void (closed += 1);
    (d.bindEvents as () => void).call(d);
    const ime = d.inputEl.dispatch('keydown', { key: 'Escape', isComposing: true });
    assert.equal(closed, 0);
    assert.equal(ime.propagationStopped, true);
    const safari = d.inputEl.dispatch('keydown', { key: 'Escape', keyCode: 229 });
    assert.equal(closed, 0);
    assert.equal(safari.propagationStopped, true);
    d.inputEl.dispatch('keydown', { key: 'Escape' });
    assert.equal(closed, 1);
  });
});

describe('Ask chat request timeout covers the response body', () => {
  it('ends the turn with a timeout when the body stalls after the headers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    {
      const stalled = {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => new Promise(() => {}),
      } as unknown as Response;
      const d = Object.create(AskChatDrawer.prototype) as Record<string, unknown>;
      Object.assign(d, {
        apiBase: '',
        remoteAvailable: true,
        remoteHistory: [],
        fetchImpl: (async () => stalled) as typeof fetch,
        setLoadingPhase: () => {},
        refreshContextBanner: () => ({}),
        applyQuotaPayload: () => {},
        syncModeIndicator: () => {},
      });
      const pending = (d.queryRemoteEndpoint as (q: string, c: unknown, s: AbortSignal) => Promise<unknown>).call(
        d,
        'q',
        { scale: 'CGM', galaxyName: 'g', suite: 'TNG50', redshift: 0, bKpc: 50, activeTab: 'spectra', topIons: [] },
        new AbortController().signal,
      );
      await flush();
      t.mock.timers.tick(28_000);
      const out = (await pending) as { kind: string; reason?: string };
      assert.equal(out.kind, 'error');
      assert.match(String(out.reason), /timed out/);
    }
  });
});

/** A drawer that can run askQuestion end to end against a fake server. */
function turnDrawer(fetchImpl: typeof fetch, onToolCall: (n: string) => Promise<Record<string, unknown>>) {
  const d = bareDrawer();
  const restores: number[] = [];
  let changed = true;
  Object.assign(d, {
    opened: true,
    busy: false,
    apiBase: '',
    remoteAvailable: true,
    fetchImpl,
    onToolCall,
    snapshotState: () => ({ changed: () => changed, restore: () => restores.push(1) }),
    refreshContextBanner: () => ({
      scale: 'CGM', galaxyName: 'g', suite: 'TNG50', redshift: 0, bKpc: 50, activeTab: 'spectra', topIons: [],
    }),
    probeRemoteEndpoint: async () => true,
    setBusy: (b: boolean) => void (d.busy = b),
    appendUserMessage: () => {},
    setLoadingPhase: () => {},
    applyQuotaPayload: () => {},
    syncModeIndicator: () => {},
  });
  const ask = (q: string) => (d.askQuestion as (q: string) => Promise<void>).call(d, q);
  return { d, ask, restores, setChanged: (v: boolean) => void (changed = v) };
}

const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const toolUse = reply.bind(null, {
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id: 't1', name: 'set_instrument', input: { snr: 40 } }],
});
const text = (t: string) => reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });

describe('Ask chat records and undoes assistant actions', () => {
  it('a turn stopped after a tool ran leaves a notice with Undo', async () => {
    let calls = 0;
    const fetchImpl = (async () => (++calls === 1 ? toolUse() : text('never'))) as unknown as typeof fetch;
    const ref: { d?: Record<string, unknown> } = {};
    const { d, ask, restores } = turnDrawer(fetchImpl, async () => {
      (ref.d!.activeTurnController as AbortController).abort(); // the user closes the drawer mid-turn
      return { ok: true };
    });
    ref.d = d;
    await ask('raise the S/N');
    const notices = byAttr(d.logEl, 'data-ask-notice');
    assert.equal(notices.length, 1);
    assert.match(notices[0].textContent, /^Stopped\. Already ran: Updated spectrograph\.$/);
    const plain = (d.formatReplyPlainText as (r: unknown) => string).call(d, { notice: notices[0].textContent, paragraphs: [] });
    assert.equal(plain, notices[0].textContent, 'Copy on the stopped bubble copies the notice');
    const undo = byAttr(d.logEl, 'data-ask-undo');
    assert.equal(undo.length, 1);
    undo[0].dispatch('click');
    assert.equal(restores.length, 1);
    undo[0].dispatch('click');
    assert.equal(restores.length, 1, 'Undo is single use');
    assert.equal((undo[0] as unknown as { disabled: boolean }).disabled, true);
  });

  it('a completed turn offers Undo only while it is the latest, and only if something changed', async () => {
    let calls = 0;
    const fetchImpl = (async () => (++calls % 2 === 1 ? toolUse() : text('Done.'))) as unknown as typeof fetch;
    const { d, ask, restores, setChanged } = turnDrawer(fetchImpl, async () => ({ ok: true }));
    await ask('first');
    assert.equal(byAttr(d.logEl, 'data-ask-undo').length, 1);
    setChanged(false);
    await ask('second');
    assert.equal(byAttr(d.logEl, 'data-ask-undo').length, 0, 'older Undo removed; nothing changed this turn');
    assert.equal(restores.length, 0);
  });

  it('tools that ran before an error are still listed', async () => {
    let calls = 0;
    const fetchImpl = (async () =>
      ++calls === 1 ? toolUse() : new Response('{"detail":"boom"}', { status: 500 })) as unknown as typeof fetch;
    const { d, ask } = turnDrawer(fetchImpl, async () => ({ ok: true }));
    await ask('q');
    const pills = findAll(d.logEl, (el) => el.classList.contains('ask-tool-pill')).map((p) => p.textContent);
    assert.deepEqual(pills, ['Updated spectrograph']);
    assert.equal(byAttr(d.logEl, 'data-ask-undo').length, 1);
  });
});
