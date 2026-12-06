import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';
import { buildPopOutUrl } from '../FloatingWindowManager';
import {
  clampUiBrightness,
  clampViewportExposure,
  getDefaultSettings,
  sanitizeSettingsPatch,
} from '../../state/settingsStore';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

describe('Wave 113: Desktop /docs Portal Parity & Live 3D/UI Brightness Controls (v0.8.2)', () => {
  it('wires /docs bundle resolution, embedded server .with_docs_dir, and native Help menu in src-tauri', () => {
    const tauriSrc = readRepoFile('src-tauri/src/main.rs');
    assert.ok(
      tauriSrc.includes('fn has_complete_docs_bundle('),
      'src-tauri/src/main.rs must define has_complete_docs_bundle',
    );
    assert.ok(
      tauriSrc.includes('fn resolve_docs_dir('),
      'src-tauri/src/main.rs must define resolve_docs_dir',
    );
    assert.ok(
      tauriSrc.includes('.with_docs_dir(docs_dir)'),
      'start_embedded_server must attach .with_docs_dir(docs_dir) to AppState',
    );
    assert.ok(
      tauriSrc.includes('"menu:docs", "HaloSight Documentation"'),
      'build_native_menu must include HaloSight Documentation item',
    );
  });

  it('routes /docs URLs through toServerAssetUrl without leaking bearer tokens and supports desktop pop-out + close', () => {
    const coreClientSrc = readRepoFile('ui/src/api/coreClient.ts');
    assert.ok(
      coreClientSrc.includes('const isPublicDocsRoute =') &&
        coreClientSrc.includes('!isPublicDocsRoute && desktopAuthToken'),
      'toServerAssetUrl must keep public /docs URLs clean without ?token=',
    );

    const mainSrc = readRepoFile('ui/src/main.ts');
    assert.ok(
      mainSrc.includes('toServerAssetUrl(`/docs/?theme=${theme}`)'),
      'openDocsPortal must resolve /docs/?theme=... via toServerAssetUrl',
    );
    assert.ok(
      mainSrc.includes("case 'menu:docs':"),
      'native menu handler must handle menu:docs',
    );
    assert.ok(
      mainSrc.includes("data.type === 'cgs-close-docs-portal'") &&
        mainSrc.includes("data.type === 'cgs-open-external-url'"),
      'main.ts must handle cgs-close-docs-portal and cgs-open-external-url messages',
    );
    assert.ok(
      mainSrc.includes('&desktop=1'),
      'openDocsPortal popOutUrl must pass desktop=1 in Tauri desktop runtime',
    );

    const topHeaderSrc = readRepoFile('ui/src/components/TopHeader.ts');
    assert.ok(
      topHeaderSrc.includes('data-cmd="open-docs-portal"'),
      'TopHeader Help dropdown must expose open-docs-portal command',
    );

    const docsJs = readRepoFile('docs-site/docs.js');
    assert.ok(
      docsJs.includes("type: 'cgs-close-docs-portal'"),
      'docs-site/docs.js must post cgs-close-docs-portal when embedded inside parent workbench',
    );

    // Desktop Tauri pop-out URL allows sidecar loopback origin while rejecting arbitrary third-party origins
    const desktopPopUrl = buildPopOutUrl(
      { windowId: 'docs-portal', customUrl: 'http://127.0.0.1:54123/docs/?theme=dark' },
      'tauri://localhost/',
      'http://127.0.0.1:54123',
    );
    assert.equal(desktopPopUrl, 'http://127.0.0.1:54123/docs/?theme=dark');

    const untrustedPopUrl = buildPopOutUrl(
      { windowId: 'docs-portal', customUrl: 'https://evil.example/phish' },
      'tauri://localhost/',
      'http://127.0.0.1:54123',
    );
    assert.notEqual(untrustedPopUrl, 'https://evil.example/phish');
  });

  it('prevents 404 "/" navigation in standalone desktop /docs windows and routes external https links safely', () => {
    const html = readRepoFile('docs-site/index.html');
    const js = readRepoFile('docs-site/docs.js');

    // Every external https:// link in docs-site/index.html must carry target="_blank" and rel="noopener noreferrer"
    const externalLinks = html.match(/<a\b[^>]*href="https:\/\/[^"]*"[^>]*>/g) ?? [];
    assert.ok(externalLinks.length >= 2, 'expected external https links in docs-site/index.html');
    for (const tag of externalLinks) {
      assert.match(tag, /\btarget="_blank"/, `External link missing target="_blank": ${tag}`);
      assert.match(
        tag,
        /\brel="noopener noreferrer"/,
        `External link missing rel="noopener noreferrer": ${tag}`,
      );
    }

    // 1. Standalone desktop /docs window (?desktop=1 or cgs-workbench-available=0):
    // hides Workbench link and prevents "/" navigation while routing external https clicks
    const standaloneWin = new Window({ url: 'http://127.0.0.1:54123/docs/?theme=dark&desktop=1' });
    standaloneWin.document.write(html);
    let closedCount = 0;
    let assignedUrl = '';
    standaloneWin.close = () => {
      closedCount += 1;
    };
    const origLocation = standaloneWin.location;
    Object.defineProperty(standaloneWin, 'location', {
      configurable: true,
      value: {
        search: origLocation.search,
        pathname: origLocation.pathname,
        origin: origLocation.origin,
        href: origLocation.href,
        replaceState: () => {},
        assign: (u: string) => {
          assignedUrl = u;
        },
      },
    });
    const runDocs = new Function('window', 'document', 'URLSearchParams', 'navigator', js) as (
      w: unknown,
      d: unknown,
      u: typeof URLSearchParams,
      n: unknown,
    ) => void;
    runDocs(standaloneWin, standaloneWin.document, URLSearchParams, {});

    const backLink = standaloneWin.document.querySelector(
      '.topbar-actions a[href="/"]',
    ) as HTMLAnchorElement | null;
    assert.ok(backLink, 'expected Workbench link in docs-site/index.html');
    assert.equal(backLink.hidden, true, 'Workbench link must be hidden in standalone desktop /docs');
    assert.equal(backLink.getAttribute('aria-hidden'), 'true');

    let backDefaultPrevented = false;
    const backEv = new standaloneWin.MouseEvent('click', { bubbles: true, cancelable: true });
    Object.defineProperty(backEv, 'preventDefault', {
      value: () => {
        backDefaultPrevented = true;
      },
    });
    backLink.dispatchEvent(backEv as unknown as Event);
    assert.equal(backDefaultPrevented, true, 'Workbench click must never navigate to 404 "/"');
    assert.equal(closedCount, 1, 'Standalone desktop Workbench click should close popup window');

    const arxivLink = standaloneWin.document.querySelector(
      'a[href^="https://arxiv.org/"]',
    ) as HTMLAnchorElement | null;
    assert.ok(arxivLink, 'expected arXiv external link');
    arxivLink.dispatchEvent(
      new standaloneWin.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event,
    );
    assert.equal(assignedUrl, arxivLink.href);
    standaloneWin.close = () => {};
    void standaloneWin.happyDOM.close();

    // 2. Embedded desktop iframe (window.parent !== window + cgs-workbench-available=0):
    // Workbench link stays visible and posts cgs-close-docs-portal; external links post cgs-open-external-url
    const embeddedHtml = html.replace(
      '<head>',
      '<head>\n  <meta name="cgs-workbench-available" content="0">',
    );
    const embeddedWin = new Window({ url: 'http://127.0.0.1:54123/docs/?theme=dark' });
    embeddedWin.document.write(embeddedHtml);
    const postedMessages: unknown[] = [];
    Object.defineProperty(embeddedWin, 'parent', {
      configurable: true,
      value: {
        postMessage: (msg: unknown) => postedMessages.push(msg),
      },
    });
    runDocs(embeddedWin, embeddedWin.document, URLSearchParams, {});

    const embeddedBack = embeddedWin.document.querySelector(
      '.topbar-actions a[href="/"]',
    ) as HTMLAnchorElement | null;
    assert.ok(embeddedBack);
    assert.equal(embeddedBack.hidden, false, 'Workbench link stays visible inside embedded iframe');
    embeddedBack.dispatchEvent(
      new embeddedWin.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event,
    );
    assert.deepEqual(postedMessages[0], { type: 'cgs-close-docs-portal' });

    const embeddedArxiv = embeddedWin.document.querySelector(
      'a[href^="https://arxiv.org/"]',
    ) as HTMLAnchorElement | null;
    assert.ok(embeddedArxiv);
    embeddedArxiv.dispatchEvent(
      new embeddedWin.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event,
    );
    assert.deepEqual(postedMessages[1], {
      type: 'cgs-open-external-url',
      url: embeddedArxiv.href,
    });
    void embeddedWin.happyDOM.close();
  });

  it('provides persisted viewportExposure + uiBrightness settings, 3D HUD popover, Settings sliders, and [0.3, 4.0] shader clamp', () => {
    const defaults = getDefaultSettings();
    assert.equal(defaults.viewportExposure, 1);
    assert.equal(defaults.uiBrightness, 1);

    assert.equal(clampViewportExposure(0.1), 0.4);
    assert.equal(clampViewportExposure(3.9), 3.5);
    assert.equal(clampViewportExposure(1.45), 1.45);

    assert.equal(clampUiBrightness(0.5), 0.8);
    assert.equal(clampUiBrightness(1.9), 1.4);
    assert.equal(clampUiBrightness(1.15), 1.15);

    const sanitized = sanitizeSettingsPatch({ viewportExposure: 2.25, uiBrightness: 1.2 });
    assert.equal(sanitized.viewportExposure, 2.25);
    assert.equal(sanitized.uiBrightness, 1.2);

    const vpSrc = readRepoFile('ui/src/components/Viewport3D.ts');
    assert.ok(
      vpSrc.includes('data-brightness-toggle') && vpSrc.includes('data-brightness-popover'),
      'Viewport3D must mount brightness toggle button and popover on camera preset rail',
    );

    const settingsModalSrc = readRepoFile('ui/src/components/SettingsModal.ts');
    assert.ok(
      settingsModalSrc.includes('data-setting-range="viewportExposure"') &&
        settingsModalSrc.includes('data-setting-range="uiBrightness"'),
      'SettingsModal must expose viewportExposure and uiBrightness sliders',
    );

    const viewer3dSrc = readRepoFile('portals/cgm/js/viewer3d.js');
    const compatSrc = readRepoFile('portals/cgm/js/renderStudioCompat.js');
    assert.ok(
      viewer3dSrc.includes('Math.min(4.0, +studioPostFx.exposure)'),
      'viewer3d.js setPostFx must support exposure up to 4.0x',
    );
    assert.ok(
      compatSrc.includes('Math.min(4.0, +studioPostFx.exposure)'),
      'renderStudioCompat.js setPostFx must support exposure up to 4.0x',
    );
  });
});
