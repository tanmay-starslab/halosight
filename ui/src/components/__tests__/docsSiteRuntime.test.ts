import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

interface SearchEntry {
  id: string;
  title: string;
  section: string;
  keywords: string;
  text: string;
}

interface DocsSearchApi {
  search: (query: string) => Array<{ entry: SearchEntry; score: number }>;
  getIndex: () => SearchEntry[];
}

describe('docs-site runtime DOM integration (happy-dom against real docs-site/index.html)', () => {
  it('indexes #overview as HaloSight (not raw "overview"), avoids subsection duplication, injects copy buttons, and preserves active TOC on skip-link', async () => {
    const html = readRepoFile('docs-site/index.html');
    const js = readRepoFile('docs-site/docs.js');

    const win = new Window({ url: 'http://127.0.0.1:8790/docs/?q=CGSPACK1' });
    win.document.write(html);

    // Ensure scrollIntoView exists on HTMLElement prototype in happy-dom
    const elProto = win.HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
    if (typeof elProto.scrollIntoView !== 'function') {
      elProto.scrollIntoView = () => {};
    }

    const runner = new Function('window', 'document', 'URLSearchParams', 'navigator', js) as (
      w: unknown,
      d: unknown,
      u: typeof URLSearchParams,
      n: unknown,
    ) => void;
    runner(win, win.document, URLSearchParams, win.navigator);

    const api = (win as unknown as { HaloSightDocsSearch?: DocsSearchApi }).HaloSightDocsSearch;
    assert.ok(api, 'HaloSightDocsSearch must attach to window');

    // 1. Deep-link ?q=CGSPACK1 populates search input and renders search results
    const searchInput = win.document.getElementById('docs-search') as HTMLInputElement | null;
    const resultsEl = win.document.getElementById('search-results') as HTMLElement | null;
    assert.ok(searchInput && resultsEl);
    assert.equal(searchInput.value, 'CGSPACK1');
    assert.equal(resultsEl.hidden, false);
    assert.ok(
      resultsEl.querySelectorAll('.search-result-item').length >= 1,
      '?q=CGSPACK1 must render matching result buttons',
    );

    // 2. #overview must be indexed with title/section "HaloSight", never raw lowercase "overview"
    const overviewEntry = api.getIndex().find((e) => e.id === 'overview');
    assert.ok(overviewEntry, 'expected #overview in search index');
    assert.equal(overviewEntry.title, 'HaloSight');
    assert.equal(overviewEntry.section, 'HaloSight');

    const haloHits = api.search('halosight');
    assert.ok(haloHits.length > 0, 'expected search("halosight") to return hits');
    assert.equal(haloHits[0].entry.id, 'overview');
    assert.notEqual(haloHits[0].entry.title, 'overview');

    // A beginner's words lead to the word list and the first steps, not to developer pages.
    for (const [query, id] of [
      ['what is a sightline?', 'word-sightline'],
      ['column density', 'word-column-density'],
      ['cgm', 'word-cgm'],
      ['glossary', 'words'],
      ['tutorial', 'first-steps'],
      ['save picture', 'first-steps'],
    ]) {
      assert.equal(api.search(query)[0]?.entry.id, id, query);
    }
    assert.ok(!/MCP|Subcommands|Speedup/.test(win.document.getElementById('overview')!.textContent!));

    // 3. Subsection text must not be duplicated into parent <section> entries
    const parentSdk = api.getIndex().find((e) => e.id === 'sdk-cli-mcp-api');
    assert.ok(parentSdk, 'expected #sdk-cli-mcp-api section entry');
    assert.equal(
      parentSdk.text.includes('halosight_voigtfit_run'),
      false,
      'parent #sdk-cli-mcp-api directText must not duplicate #mcp-server body',
    );
    const mcpHits = api.search('halosight_voigtfit_run');
    assert.deepEqual(
      mcpHits.map((h) => h.entry.id),
      ['mcp-server'],
      'subsection-specific tool token should match #mcp-server without duplicating parent section',
    );

    // 4. Copy-code buttons injected once per .code-block
    const codeBlocks = win.document.querySelectorAll('.code-block');
    const copyBtns = win.document.querySelectorAll('.code-block .copy-btn');
    assert.ok(codeBlocks.length >= 10, `expected >= 10 code blocks, found ${codeBlocks.length}`);
    assert.equal(copyBtns.length, codeBlocks.length, 'every .code-block must receive one .copy-btn');

    // 5. Clicking .skip-link focuses #main-content without flashing <main> or clearing active TOC
    const overviewToc = win.document.querySelector('.toc-link[href="#overview"]');
    const skipLink = win.document.querySelector('a.skip-link') as HTMLAnchorElement | null;
    const mainEl = win.document.getElementById('main-content');
    assert.ok(overviewToc && skipLink && mainEl);
    assert.equal(overviewToc.classList.contains('is-active'), true);

    skipLink.dispatchEvent(
      new win.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event,
    );
    assert.equal(win.document.activeElement, mainEl, 'skip link must transfer focus to #main-content');
    assert.equal(
      mainEl.classList.contains('section-flash'),
      false,
      'skip link must not add .section-flash to <main>',
    );
    assert.equal(
      overviewToc.classList.contains('is-active'),
      true,
      'skip link must preserve the active TOC link instead of clearing it',
    );

    await win.happyDOM.close();
  });
});
