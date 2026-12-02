import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crc32, downloadBlob } from '../binaryExport';

describe('binaryExport helpers', () => {
  it('computes standard IEEE 802.3 CRC32 check vectors', () => {
    const encoder = new TextEncoder();
    // Standard test vector: CRC32("123456789") === 0xcbf43926
    assert.equal(crc32(encoder.encode('123456789')), 0xcbf43926);
    // Empty buffer === 0x00000000
    assert.equal(crc32(new Uint8Array(0)), 0x00000000);
    // Single zero byte === 0xd202ef8d
    assert.equal(crc32(new Uint8Array([0])), 0xd202ef8d);
  });

  it('computes CRC32 over subranges [start, end) and clamps out-of-bounds indices', () => {
    const encoder = new TextEncoder();
    const padded = encoder.encode('xxx123456789yyy');
    assert.equal(crc32(padded, 3, 12), 0xcbf43926);
    // Inverted or empty range returns 0
    assert.equal(crc32(padded, 10, 5), 0x00000000);
    assert.equal(crc32(padded, 3, 3), 0x00000000);
    // Negative start / past-end clamped safely
    assert.equal(crc32(encoder.encode('123456789'), -5, 999), 0xcbf43926);
  });

  it('downloadBlob creates an object URL, clicks a temporary anchor, removes it, and revokes the URL', () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const origDocument = globalThis.document;
    const origSetTimeout = globalThis.setTimeout;

    let createdBlob: Blob | null = null;
    let revokedUrl: string | null = null;
    let appended = false;
    let clicked = false;
    let removed = false;
    let scheduledDelay = -1;
    let scheduledFn: (() => void) | null = null;

    const fakeAnchor = {
      href: '',
      download: '',
      click() {
        clicked = true;
      },
      remove() {
        removed = true;
      },
    };

    try {
      URL.createObjectURL = (b: Blob | MediaSource) => {
        createdBlob = b as Blob;
        return 'blob:mock-binary-export-1';
      };
      URL.revokeObjectURL = (u: string) => {
        revokedUrl = u;
      };
      (globalThis as unknown as { document: unknown }).document = {
        createElement(tag: string) {
          assert.equal(tag, 'a');
          return fakeAnchor;
        },
        body: {
          appendChild(node: unknown) {
            assert.equal(node, fakeAnchor);
            appended = true;
          },
        },
      };
      (globalThis as unknown as { setTimeout: unknown }).setTimeout = (
        fn: () => void,
        ms: number,
      ) => {
        scheduledFn = fn;
        scheduledDelay = ms;
        return 1;
      };

      const blob = new Blob(['hello'], { type: 'text/plain' });
      downloadBlob('test.txt', blob);

      assert.equal(createdBlob, blob);
      assert.equal(fakeAnchor.href, 'blob:mock-binary-export-1');
      assert.equal(fakeAnchor.download, 'test.txt');
      assert.equal(appended, true);
      assert.equal(clicked, true);
      assert.equal(removed, true);
      assert.equal(scheduledDelay, 1500);
      assert.equal(revokedUrl, null);
      assert.ok(scheduledFn);
      (scheduledFn as () => void)();
      assert.equal(revokedUrl, 'blob:mock-binary-export-1');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { setTimeout: unknown }).setTimeout = origSetTimeout;
    }
  });
});
