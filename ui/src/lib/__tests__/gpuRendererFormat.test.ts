import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatCompactGpuRenderer } from '../gpuRendererFormat';

describe('gpuRendererFormat', () => {
  it('preserves standard ANGLE, Mesa, and Vulkan formatting', () => {
    const cases: Array<[string, string]> = [
      ['ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)', 'Apple M3 Pro'],
      [
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'GeForce RTX 4090',
      ],
      [
        'ANGLE (AMD, AMD Radeon RX 7900 XTX (0x0000744C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'Radeon RX 7900 XTX',
      ],
      [
        'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
        'Intel Iris Xe',
      ],
      ['Mesa Intel(R) UHD Graphics 620 (KBL GT2)', 'Intel UHD Graphics 620'],
      [
        'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
        'SwiftShader Device',
      ],
      ['ANGLE (Mesa/X.org, llvmpipe (LLVM 15.0.7, 256 bits), OpenGL 4.5)', 'llvmpipe'],
      ['Vulkan 1.3.0 (Apple M2 Max (0x00001234))', 'Apple M2 Max'],
    ];
    for (const [raw, expected] of cases) {
      assert.equal(formatCompactGpuRenderer(raw), expected, `Input: ${raw}`);
    }
  });

  it('handles empty, whitespace, control-char-only, null, undefined, and non-string inputs', () => {
    const badInputs: unknown[] = [
      '',
      '   \t\r\n  ',
      '\u0000\u0007\u001b\u007f',
      null,
      undefined,
      0,
      42,
      true,
      {},
      [],
      Object.create(null),
      Symbol('gpu'),
    ];
    for (const input of badInputs) {
      assert.equal(formatCompactGpuRenderer(input as string), 'WebGL2');
    }
  });

  it('sanitizes embedded control characters and multiline ANGLE strings', () => {
    assert.equal(
      formatCompactGpuRenderer('ANGLE (Apple,\n\tApple M3\r\nPro, Unspecified Version)'),
      'Apple M3 Pro',
    );
    assert.equal(
      formatCompactGpuRenderer('Apple\u0000M2\x1bUltra'),
      'Apple M2 Ultra',
    );
  });

  it('handles malformed, unclosed, empty, and sibling-parenthesized ANGLE/Vulkan strings safely', () => {
    const cases = [
      'ANGLE ()',
      'ANGLE (   )',
      'ANGLE (,,,)',
      'ANGLE (Apple, Apple M3',
      'ANGLE (Apple, Apple M3) (extra)',
      'ANGLE (NVIDIA, GeForce RTX (4090, D3D11)',
      'Vulkan 1.3.0 ()',
      'Vulkan 1.3.0 (Foo) (Bar)',
      'Direct3D11 vs_5_0 ps_5_0',
      '   ,:/-   ',
      'Foo (a (b))',
    ];
    for (const raw of cases) {
      const out = formatCompactGpuRenderer(raw);
      assert.equal(typeof out, 'string');
      assert.ok(out.length > 0 && out.length <= 22, `Unexpected output for ${raw}: ${out}`);
    }
    assert.equal(formatCompactGpuRenderer('Foo (a (b))'), 'Foo (a (b))');
  });

  it('handles very-long strings and adversarial ReDoS inputs quickly', () => {
    const adversarial = [
      'ANGLE (' + 'Apple, '.repeat(20_000) + 'Apple M3, Unspecified Version)',
      '(a)'.repeat(25_000) + 'X',
      '\t'.repeat(25_000) + '(a)X',
      'a' + ' '.repeat(50_000) + 'b',
      'intel' + ' graphics'.repeat(10_000) + '!',
      'ANGLE (' + '('.repeat(5_000) + ')'.repeat(4_999),
      'X'.repeat(100_000),
      ' '.repeat(100_000) + 'Apple M3',
    ];
    const t0 = performance.now();
    for (const raw of adversarial) {
      const out = formatCompactGpuRenderer(raw, 22);
      assert.ok(out.length > 0 && out.length <= 22, `Length out of bounds: ${out.length}`);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 500, `Expected fast linear execution, took ${elapsedMs.toFixed(1)}ms`);
    assert.equal(formatCompactGpuRenderer(' '.repeat(100_000) + 'Apple M3'), 'Apple M3');
  });

  it('handles maxChars bounds and avoids splitting Unicode surrogate pairs', () => {
    const longName = 'VeryLongGraphicsAdapterName';
    assert.equal(formatCompactGpuRenderer(longName, NaN).length, 22);
    assert.equal(formatCompactGpuRenderer(longName, Infinity).length, 22);
    assert.equal(formatCompactGpuRenderer(longName, -Infinity).length, 22);
    assert.equal(formatCompactGpuRenderer(longName, 0), 'V…');
    assert.equal(formatCompactGpuRenderer(longName, -10), 'V…');
    assert.equal(formatCompactGpuRenderer(longName, 1), 'V…');
    assert.equal(formatCompactGpuRenderer(longName, 2.9), 'V…');
    assert.equal(formatCompactGpuRenderer(longName, null as unknown as number).length, 22);

    const emojiAtBoundary = '😀abcd';
    const trunc2 = formatCompactGpuRenderer(emojiAtBoundary, 2);
    assert.equal(trunc2, '…');
    const trunc3 = formatCompactGpuRenderer(emojiAtBoundary, 3);
    assert.equal(trunc3, '😀…');
    for (let i = 0; i < trunc3.length; i += 1) {
      const c = trunc3.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = trunc3.charCodeAt(i + 1);
        assert.ok(next >= 0xdc00 && next <= 0xdfff, 'Must not emit lone high surrogate');
        i += 1;
      }
    }
  });
});
