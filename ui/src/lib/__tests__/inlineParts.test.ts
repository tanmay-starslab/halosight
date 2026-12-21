import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { joinInlineParts, setInlineParts } from '../inlineParts';

describe('inlineParts', () => {
  it('renders valid parts as anonymous text-only spans separated by spaces and adds cgs-parts', async () => {
    await withDom(({ document }) => {
      const el = document.createElement('div');
      setInlineParts(el, ['OVI', null, undefined, false, '', '   ', 'OVI', '10 kpc']);
      assert.equal(el.classList.contains('cgs-parts'), true);
      const spans = [...el.querySelectorAll('span')];
      assert.deepEqual(
        spans.map((s) => s.textContent),
        ['OVI', 'OVI', '10 kpc'],
      );
      for (const span of spans) {
        assert.equal(span.hasAttribute('id'), false);
      }
      assert.equal(el.textContent, 'OVI OVI 10 kpc');
    });
  });

  it('prevents HTML and XSS injection when parts contain markup or event attributes', async () => {
    await withDom(({ document }) => {
      const el = document.createElement('div');
      const payloads = [
        '<script>alert(1)</script>',
        '<img src=x onerror=alert(1)>',
        '"><svg onload=alert(1)>',
      ];
      setInlineParts(el, payloads);
      assert.equal(el.querySelector('script, img, svg'), null);
      assert.deepEqual(
        [...el.querySelectorAll('span')].map((s) => s.textContent),
        payloads,
      );
      assert.equal(joinInlineParts(payloads, ' / '), payloads.join(' / '));
    });
  });

  it('handles empty, malformed, sparse, frozen, and non-array part lists safely', async () => {
    await withDom(({ document }) => {
      const el = document.createElement('div');
      el.innerHTML = '<span id="dup">old1</span><span id="dup">old2</span>';

      setInlineParts(el, []);
      assert.equal(el.classList.contains('cgs-parts'), true);
      assert.equal(el.childNodes.length, 0);
      assert.equal(el.querySelectorAll('#dup').length, 0);

      setInlineParts(
        el,
        [null, undefined, false, '', '   ', 42, {}, Symbol('x')] as unknown as (string | null)[],
      );
      assert.equal(el.childNodes.length, 0);

      setInlineParts(el, null as unknown as string[]);
      assert.equal(el.childNodes.length, 0);
      setInlineParts(el, undefined as unknown as string[]);
      assert.equal(el.childNodes.length, 0);
      setInlineParts(el, 'not-an-array' as unknown as string[]);
      assert.equal(el.childNodes.length, 0);

      const sparse: (string | undefined)[] = [];
      sparse[0] = 'alpha';
      sparse[3] = 'beta';
      setInlineParts(el, Object.freeze(sparse));
      assert.deepEqual(
        [...el.querySelectorAll('span')].map((s) => s.textContent),
        ['alpha', 'beta'],
      );
    });
  });

  it('replaces prior duplicate-ID children cleanly on repeated calls without introducing IDs', async () => {
    await withDom(({ document }) => {
      const el = document.createElement('div');
      el.innerHTML = '<span id="same">a</span><span id="same">b</span>';
      setInlineParts(el, ['first', 'second']);
      assert.equal(el.querySelectorAll('[id]').length, 0);
      assert.equal(el.querySelectorAll('span').length, 2);

      setInlineParts(el, ['only']);
      assert.equal(el.querySelectorAll('[id]').length, 0);
      assert.equal(el.querySelectorAll('span').length, 1);
      assert.equal(el.textContent, 'only');
    });
  });

  it('handles missing element, stub elements without replaceChildren, and large lists', async () => {
    assert.doesNotThrow(() => setInlineParts(null as unknown as HTMLElement, ['a']));
    assert.doesNotThrow(() => setInlineParts(undefined as unknown as HTMLElement, ['a']));

    const added: string[] = [];
    const stub = {
      classList: { add: (c: string) => added.push(c) },
      textContent: 'stale',
    } as unknown as HTMLElement;
    setInlineParts(stub, ['x', null, 'y']);
    assert.deepEqual(added, ['cgs-parts']);
    assert.equal(stub.textContent, 'x   y');

    setInlineParts(stub, []);
    assert.equal(stub.textContent, '');

    const minimalStub = { classList: {}, textContent: 'old' } as unknown as HTMLElement;
    assert.doesNotThrow(() => setInlineParts(minimalStub, ['ok']));
    assert.equal(minimalStub.textContent, 'ok');

    await withDom(({ document }) => {
      const el = document.createElement('div');
      const many = Array.from({ length: 1200 }, (_, i) => `p${i}`);
      setInlineParts(el, many);
      assert.equal(el.querySelectorAll('span').length, 1200);
      assert.equal(el.querySelector('span')?.textContent, 'p0');
      assert.equal(el.lastElementChild?.textContent, 'p1199');
    });
  });

  it('joinInlineParts guards malformed inputs and non-string gaps', () => {
    assert.equal(joinInlineParts(null as unknown as string[]), '');
    assert.equal(joinInlineParts(undefined as unknown as string[]), '');
    assert.equal(joinInlineParts('oops' as unknown as string[]), '');
    assert.equal(joinInlineParts(['a', null, '   ', false, 7 as unknown as string, 'b']), 'a   b');
    assert.equal(joinInlineParts(['a', 'b'], null as unknown as string), 'a   b');
    assert.equal(joinInlineParts(['a', 'b'], ', '), 'a, b');
  });
});
