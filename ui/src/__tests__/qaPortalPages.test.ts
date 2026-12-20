import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { withDom } from '../test/domHarness';

async function loadQaPortalPages() {
  const modUrl = pathToFileURL(resolve(process.cwd(), 'scripts/qa_portal_pages.mjs')).href;
  return import(modUrl) as Promise<{
    PORTALS: string[];
    collectPortalErrors: (pageErrors: unknown[], consoleErrors: string[]) => string[];
    hasRenderedPortalDom: (body: HTMLElement | null) => boolean;
  }>;
}

describe('qa_portal_pages.mjs (#2876)', () => {
  it('covers all four science portals plus unified3d', async () => {
    const { PORTALS } = await loadQaPortalPages();
    assert.deepEqual(PORTALS, ['cgm', 'icm', 'ism', 'igm', 'unified3d']);
  });

  it('filters optional /api/ and /portals/*/data/ console errors while keeping real errors', async () => {
    const { collectPortalErrors } = await loadQaPortalPages();
    const optionalApi =
      'Failed to load resource: net::ERR_CONNECTION_REFUSED (http://127.0.0.1:8787/api/health)';
    const optionalData =
      'Failed to load resource: the server responded with a status of 404 (Not Found) (http://127.0.0.1:8811/portals/cgm/data/s/x.bin)';
    const assetErr =
      'Failed to load resource: the server responded with a status of 404 (Not Found) (http://127.0.0.1:8811/portals/unified3d/js/app.js)';

    assert.deepEqual(collectPortalErrors([], [optionalApi, optionalData]), []);
    assert.deepEqual(collectPortalErrors(['ReferenceError: boom'], [optionalApi, assetErr]), [
      'pageerror: ReferenceError: boom',
      `console.error: ${assetErr}`,
    ]);
  });

  it('rejects empty or script-only bodies and accepts rendered portal DOM', async () => {
    const { hasRenderedPortalDom } = await loadQaPortalPages();
    await withDom(({ document }) => {
      assert.equal(hasRenderedPortalDom(document.body), false);

      const script = document.createElement('script');
      script.textContent = 'window.__ok = true;';
      document.body.appendChild(script);
      assert.equal(hasRenderedPortalDom(document.body), false);

      const stage = document.createElement('div');
      stage.textContent = 'CGM Portal';
      document.body.appendChild(stage);
      assert.equal(hasRenderedPortalDom(document.body), true);
    });
  });
});
