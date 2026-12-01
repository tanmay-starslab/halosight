import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { resolveLiveWsUrl } from '../liveRpc';
import { store } from '../../state/store';
import { buildWorkflowShareUrl } from '../../state/workflowEngine';

const originalWindow = (globalThis as Record<string, unknown>).window;
const originalDocument = (globalThis as Record<string, unknown>).document;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
  if (originalDocument === undefined) {
    delete (globalThis as Record<string, unknown>).document;
  } else {
    (globalThis as Record<string, unknown>).document = originalDocument;
  }
});

function installMockWindow(href: string): { replacedUrls: string[] } {
  const parsed = new URL(href);
  const replacedUrls: string[] = [];
  const mockWindow = {
    location: {
      href: parsed.toString(),
      protocol: parsed.protocol,
      host: parsed.host,
      origin: parsed.origin,
      pathname: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash,
    },
    history: {
      replaceState(_state: unknown, _title: string, url?: string | URL | null) {
        if (typeof url === 'string') {
          replacedUrls.push(url);
          const next = new URL(url);
          mockWindow.location.href = next.toString();
          mockWindow.location.search = next.search;
          mockWindow.location.hash = next.hash;
        }
      },
    },
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
  };
  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = { title: 'HaloSight' };
  return { replacedUrls };
}

describe('live_token and OAuth code URL scrubbing', () => {
  it('resolveLiveWsUrl reads live_token and immediately scrubs it via history.replaceState', () => {
    const { replacedUrls } = installMockWindow(
      'https://halosight.local/app?mode=research&live_token=secret-token-123&foo=bar#scale=CGM',
    );

    const wsUrl = resolveLiveWsUrl();
    assert.equal(wsUrl, 'wss://halosight.local/ws/live?token=secret-token-123');
    assert.equal(replacedUrls.length, 1);
    const cleaned = new URL(replacedUrls[0]);
    assert.equal(cleaned.searchParams.has('live_token'), false);
    assert.equal(cleaned.searchParams.get('mode'), 'research');
    assert.equal(cleaned.searchParams.get('foo'), 'bar');
    assert.equal(cleaned.hash, '#scale=CGM');

    // Subsequent reconnect calls in the same window retain the scrubbed token in memory
    const reconnectWsUrl = resolveLiveWsUrl();
    assert.equal(reconnectWsUrl, 'wss://halosight.local/ws/live?token=secret-token-123');
    assert.equal(replacedUrls.length, 1);
  });

  it('store.getShareableUrl strips live_token and code query parameters', () => {
    installMockWindow(
      'https://halosight.local/app?live_token=tok-xyz&code=oauth-999&keep=yes',
    );

    const shareUrl = store.getShareableUrl();
    const parsed = new URL(shareUrl);
    assert.equal(parsed.searchParams.has('live_token'), false);
    assert.equal(parsed.searchParams.has('code'), false);
    assert.equal(parsed.searchParams.get('keep'), 'yes');
    assert.ok(parsed.searchParams.has('mode'));
  });

  it('buildWorkflowShareUrl strips live_token and code query parameters', () => {
    installMockWindow(
      'https://halosight.local/app?live_token=tok-xyz&code=oauth-999&mode=research',
    );

    const shareUrl = buildWorkflowShareUrl('precision-cosmology-triad', 2);
    const parsed = new URL(shareUrl);
    assert.equal(parsed.searchParams.has('live_token'), false);
    assert.equal(parsed.searchParams.has('code'), false);
    assert.equal(parsed.searchParams.get('workflow'), 'precision-cosmology-triad');
    assert.equal(parsed.searchParams.get('step'), '3');
    assert.equal(parsed.searchParams.get('mode'), 'research');
  });
});
