import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { renderSafeMarkdown } from '../safeMarkdown';

const TAGS = new Set(['DIV', 'P', 'UL', 'OL', 'LI', 'STRONG', 'EM', 'CODE', 'PRE', 'A']);
const ATTRS = new Set(['class', 'href', 'target', 'rel', 'role', 'aria-level', 'start', 'data-tooltip']);

/** Allow-listed elements and attributes only, and every link is https with noopener. */
function assertSafe(root: HTMLElement): void {
  for (const e of [root, ...Array.from(root.querySelectorAll('*'))]) {
    assert.ok(TAGS.has(e.tagName), `unexpected element ${e.tagName}`);
    for (const a of Array.from(e.attributes)) assert.ok(ATTRS.has(a.name), `unexpected attribute ${a.name}`);
    if (e.tagName === 'A') {
      assert.match(e.getAttribute('href') ?? '', /^https:\/\//);
      assert.equal(e.getAttribute('rel'), 'noopener noreferrer');
      assert.equal(e.getAttribute('target'), '_blank');
    }
  }
}
const md = (src: string, opts?: Parameters<typeof renderSafeMarkdown>[1]) => {
  const { el } = renderSafeMarkdown(src, opts);
  assertSafe(el);
  return el;
};

/** Opening of the published 0.9.4 release body. */
const BODY_094 = `> 0.9.4: 2D Maps from the real hosted gas cells. Installers are **not signed for the in-app updater**, so the update pill offers Download.


### Added

- 2D Maps from the real hosted gas cells (server side, #2925): up to 4096 pixels, bounded by a time budget (\`CGS_MAP_EXACT_BUDGET\`, default 30 s).
- \`cgs survey run spec.toml\`: batch sightline surveys with \`--workers\`, \`--shard I/N\`. Python SDK \`run_survey\`; see \`docs/BATCH_SURVEY.md\`.

### Fixed

- Toolkit status: every \`GET /api/toolkits/<slug>/status\` now carries an \`engine\` block.
`;

describe('safeMarkdown', () => {
  it('renders headings, lists, bold, italic, code, quotes and https links as elements', async () => {
    await withDom(() => {
      const el = md(
        '### Added\n\n- **2D maps** use *real* cells, see [guide](https://example.org/g).\n- `cgs survey run`\n  - nested\n\n1. one\n2. two\n\n> summary line\n\n```\nraw *code*\n```\n\nPlain\ntext.',
      );
      const heading = el.querySelector('[role="heading"]')!;
      assert.equal(heading.textContent, 'Added');
      assert.equal(heading.getAttribute('aria-level'), '5');
      assert.equal(el.querySelectorAll('ul > li').length, 3);
      assert.equal(el.querySelectorAll('ul ul > li').length, 1);
      assert.equal(el.querySelectorAll('ol > li').length, 2);
      assert.equal(el.querySelector('strong')?.textContent, '2D maps');
      assert.equal(el.querySelector('em')?.textContent, 'real');
      assert.equal(el.querySelector('code')?.textContent, 'cgs survey run');
      assert.equal(el.querySelector('pre')?.textContent, 'raw *code*');
      assert.equal(el.querySelector('a')?.getAttribute('href'), 'https://example.org/g');
      assert.equal(el.querySelector('a')?.getAttribute('data-tooltip'), 'example.org', 'the real destination is shown');
      assert.equal(el.querySelector('.cgs-md-quote')?.textContent, 'summary line');
      assert.equal(el.querySelector('p')?.textContent, 'Plain text.');
    });
  });

  it('leaves no literal markers from the published 0.9.4 body, and keeps the PR number', async () => {
    await withDom(() => {
      const el = md(BODY_094);
      const text = el.textContent!;
      assert.doesNotMatch(text, /[*`]|#(?!2925)/);
      assert.doesNotMatch(text, /^>/);
      assert.match(text, /#2925/);
      assert.match(text, /CGS_MAP_EXACT_BUDGET/);
      assert.match(text, /\/api\/toolkits\/<slug>\/status/);
      assert.equal(el.querySelectorAll('li').length, 3);
      assert.equal(el.querySelectorAll('[role="heading"]').length, 2);
    });
  });

  it('handles nested emphasis, escapes, a missing heading space and code in a link label', async () => {
    await withDom(() => {
      const el = md('##Added\n\n***both*** **a *b* c** \\*kept\\*\n\n[`run`](https://example.org/)\n\n#123 closed');
      assert.equal(el.querySelector('[role="heading"]')?.textContent, 'Added');
      assert.equal(el.querySelector('strong > em')?.textContent, 'both');
      assert.equal(el.querySelectorAll('strong')[1].textContent, 'a b c');
      assert.match(el.textContent!, /\*kept\*/);
      assert.equal(el.querySelector('a > code')?.textContent, 'run');
      assert.match(el.textContent!, /#123 closed$/);
    });
  });

  it('keeps identifiers, globs, paths and maths intact', async () => {
    await withDom(() => {
      for (const src of [
        'See data/dataset_registry.json and scripts/dataset_conformance.py, 2 * 3 * 4, 2*3*4 and 256^3.',
        'Reads *.json and *.toml, or *.json,*.toml',
        'Import __init__.py and _private_name',
      ]) {
        assert.equal(md(src).textContent, src);
      }
    });
  });

  it('never creates elements from HTML in the text', async () => {
    await withDom(() => {
      const el = md(
        '<img src=x onerror=alert(1)>\n\n**<script>alert(1)</script>**\n\n- <svg/onload=alert(1)>\n\n<a href="javascript:alert(1)">x</a>\n\n`<b>`\n\n<!-- hidden --> <iframe src="https://evil.example"></iframe>',
      );
      assert.equal(el.querySelectorAll('img, script, svg, iframe, a, b').length, 0);
      assert.ok(el.textContent!.includes('<img src=x onerror=alert(1)>'), 'HTML is shown as text');
      assert.ok(!el.textContent!.includes('hidden'), 'comments are dropped');
    });
  });

  it('links only to https without credentials; other targets stay text', async () => {
    await withDom(() => {
      for (const target of [
        'javascript:alert(1)',
        'JaVaScRiPt:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'http://insecure.example/',
        'https://user:pw@evil.example/',
        'vbscript:x',
        'file:///etc/passwd',
        '//evil.example/x',
        'https://',
        '',
      ]) {
        const el = md(`[label](${target})`);
        assert.equal(el.querySelectorAll('a').length, 0, `link made for ${target}`);
        assert.ok(el.textContent!.includes('label'));
      }
      const a = md('[x](https://ok.example/a"onmouseover="alert(1))').querySelector('a');
      assert.ok(a && !a.hasAttribute('onmouseover'), 'a quote cannot add an attribute');
      const img = md('![alt text](https://ok.example/p.png)');
      assert.equal(img.querySelectorAll('img, a').length, 0, 'images are never loaded');
      assert.equal(img.textContent, 'alt text');
    });
  });

  it('bounds size and time on hostile input', async () => {
    await withDom(() => {
      for (const ch of ['*', '**a ', '_', '__a ', '`', '[', '](', '#', '> ', '- ', '\\', '<!--']) {
        const t0 = Date.now();
        const el = md(ch.repeat(200_000));
        assert.ok(Date.now() - t0 < 2000, `slow on ${JSON.stringify(ch)}`);
        assert.ok(el.textContent!.length <= 8001);
      }
    });
  });

  it('cuts at a line break, so no marker is orphaned, and caps blocks', async () => {
    await withDom(() => {
      const cut = renderSafeMarkdown('- first\n- **second is long**', { maxChars: 15 });
      assert.equal(cut.truncated, true);
      assert.equal(cut.el.textContent, 'first…');
      const many = renderSafeMarkdown(Array.from({ length: 50 }, (_, i) => `- item ${i}`).join('\n'), { maxBlocks: 5 });
      assert.equal(many.el.querySelectorAll('li').length, 5);
      assert.equal(many.el.querySelector('.cgs-md-more')?.textContent, '…');
      const exact = renderSafeMarkdown('## New\n- a\n- b\n\nend', { maxBlocks: 4 });
      assert.equal(exact.truncated, false);
      assert.equal(md('a\n\nb', { maxBlocks: 0 }).textContent, '…');
      assert.equal(md(null as unknown as string).textContent, '');
    });
  });
});
