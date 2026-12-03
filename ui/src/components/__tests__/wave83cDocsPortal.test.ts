import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { CommandPaletteActions } from '../CommandPalette';
import type { ScaleRailActions } from '../ScaleRail';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

describe('Wave 83C: Searchable Documentation Portal UI & Static Site Integration', () => {
  it('exposes onOpenDocs in ScaleRailActions and CommandPaletteActions and wires both in main.ts', () => {
    const railKey: keyof ScaleRailActions = 'onOpenDocs';
    const paletteKey: keyof CommandPaletteActions = 'onOpenDocs';
    assert.equal(railKey, 'onOpenDocs');
    assert.equal(paletteKey, 'onOpenDocs');

    const railSrc = readRepoFile('ui/src/components/ScaleRail.ts');
    assert.ok(railSrc.includes('data-rail-util="open-docs"'), 'ScaleRail must render open-docs button');
    assert.ok(
      railSrc.includes('data-tooltip="Open Searchable Documentation (/docs)"'),
      'ScaleRail Docs button must use single unified data-tooltip',
    );
    const docsBtnMatch = railSrc.match(/<button[^>]*data-rail-util="open-docs"[^>]*>/);
    assert.ok(docsBtnMatch, 'open-docs button markup must exist');
    assert.ok(!docsBtnMatch[0].includes('title='), 'open-docs button must not have native title');
    assert.ok(!docsBtnMatch[0].includes('data-tip='), 'open-docs button must not have legacy data-tip');

    const paletteSrc = readRepoFile('ui/src/components/CommandPalette.ts');
    assert.ok(
      paletteSrc.includes("'Open Documentation Portal (/docs)'"),
      'CommandPalette must register Open Documentation Portal (/docs)',
    );
    assert.ok(
      paletteSrc.includes('this.extraActions.onOpenDocs'),
      'CommandPalette must invoke extraActions.onOpenDocs',
    );

    const mainSrc = readRepoFile('ui/src/main.ts');
    assert.ok(mainSrc.includes('const openDocsPortal ='), 'main.ts must define openDocsPortal');
    assert.ok(mainSrc.includes("id: 'docs-portal'"), 'openDocsPortal must open docs-portal floating window');
    assert.ok(
      (mainSrc.match(/onOpenDocs:\s*\(\)\s*=>\s*openDocsPortal\(\)/g) ?? []).length >= 2,
      'main.ts must wire onOpenDocs in both ScaleRail and CommandPalette',
    );
  });

  it('ships zero-CDN docs-site/ assets with full-text search and copy-code controls', () => {
    const html = readRepoFile('docs-site/index.html');
    const css = readRepoFile('docs-site/styles.css');
    const js = readRepoFile('docs-site/docs.js');

    assert.ok(html.includes('id="docs-search"'), 'docs-site/index.html must include search input');
    assert.ok(html.includes('id="docs-sidebar"'), 'docs-site/index.html must include sidebar TOC');
    assert.ok(css.includes('--bg-sidebar: #171717'), 'docs-site/styles.css must use calm graphite dark surface');
    assert.ok(css.includes('--bg-main: #ffffff'), 'docs-site/styles.css must include warm-neutral light surface');
    assert.ok(js.includes('buildSearchIndex'), 'docs-site/docs.js must include full-text search index');
    assert.ok(js.includes('copy-btn'), 'docs-site/docs.js must attach copy-code buttons');
  });
});
