import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { AgentDashboardModal } from '../components/AgentDashboardModal';
import { Hdf5Modal } from '../components/Hdf5Modal';
import { ObsOverlayPicker } from '../components/ObsOverlayPicker';
import {
  createSkeletonCardStackElement,
  renderSkeletonCardStack,
  renderSkeletonLines,
} from '../lib/skeletonMarkup';
import { withDom } from '../test/domHarness';
import { itSharedSkeletonCss, waitFor } from '../test/toolkitModalProUx';

function parse(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.appendChild(host);
  return host;
}

function skeletonLabels(): string[] {
  return Array.from(document.querySelectorAll('[aria-busy="true"]')).map((e) => e.getAttribute('aria-label') ?? '');
}

function rawLoadingLeaves(): string[] {
  return Array.from(document.body.querySelectorAll('*'))
    .filter((e) => e.children.length === 0 && /^Loading\b.*(…|\.\.\.)$/.test((e.textContent ?? '').trim()))
    .map((e) => e.textContent ?? '');
}

/** Record every request and leave it pending, so cold-load skeletons stay on screen. */
function pendingFetch(): { urls: string[]; restore: () => void } {
  const urls: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.replace(/^https?:\/\/[^/]+/, '').startsWith('/api/')) throw new Error(`Unexpected fetch in test: ${url}`);
    urls.push(url);
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  return { urls, restore: () => (globalThis.fetch = orig) };
}

describe('skeletonMarkup shared helpers (rendered DOM)', () => {
  it('renders accessible card stacks with role=status, aria-busy, escaped labels and clamped widths', async () => {
    await withDom(() => {
      const host = parse(
        renderSkeletonCardStack({
          label: 'Loading "TNG50" <catalog> & halos',
          cards: [
            { titleWidth: 46, lineWidths: [74, 52], compact: true },
            { titleWidth: 140, lineWidths: [2, Number.NaN] },
          ],
        }),
      );
      const stack = host.querySelector<HTMLElement>('.cgs-skeleton-stack')!;
      assert.equal(stack.getAttribute('role'), 'status');
      assert.equal(stack.getAttribute('aria-busy'), 'true');
      assert.equal(stack.getAttribute('aria-label'), 'Loading "TNG50" <catalog> & halos');
      assert.equal(host.querySelector('catalog'), null, 'label markup must be escaped, not parsed');

      const cards = Array.from(stack.querySelectorAll<HTMLElement>('.cgs-skeleton-card'));
      assert.equal(cards.length, 2);
      for (const card of cards) assert.equal(card.getAttribute('aria-hidden'), 'true');
      const widths = (card: HTMLElement) =>
        Array.from(card.children).map((l) => [(l as HTMLElement).className, (l as HTMLElement).style.width]);
      assert.deepEqual(widths(cards[0]), [
        ['cgs-skeleton-line cgs-skeleton-line--title', '46%'],
        ['cgs-skeleton-line cgs-skeleton-line--sm', '74%'],
        ['cgs-skeleton-line cgs-skeleton-line--sm', '52%'],
      ]);
      assert.deepEqual(widths(cards[1]), [
        ['cgs-skeleton-line cgs-skeleton-line--title', '100%'],
        ['cgs-skeleton-line', '10%'],
        ['cgs-skeleton-line', '50%'],
      ]);
    });
  });

  it('renders inline shimmer lines without nested card wrappers', async () => {
    await withDom(() => {
      const host = parse(
        renderSkeletonLines({ label: 'Inspecting snapshot_099.hdf5', widths: [56, 82, 68], includeTitle: true, compact: true }),
      );
      const stack = host.querySelector<HTMLElement>('.cgs-skeleton-stack')!;
      assert.equal(stack.getAttribute('role'), 'status');
      assert.equal(stack.getAttribute('aria-busy'), 'true');
      assert.equal(stack.getAttribute('aria-label'), 'Inspecting snapshot_099.hdf5');
      assert.equal(host.querySelector('.cgs-skeleton-card'), null);
      const lines = Array.from(stack.children) as HTMLElement[];
      assert.deepEqual(
        lines.map((l) => [l.className, l.style.width, l.getAttribute('aria-hidden')]),
        [
          ['cgs-skeleton-line cgs-skeleton-line--title', '56%', 'true'],
          ['cgs-skeleton-line cgs-skeleton-line--sm', '82%', 'true'],
          ['cgs-skeleton-line cgs-skeleton-line--sm', '68%', 'true'],
        ],
      );
    });
  });

  it('builds an accessible DOM stack via createSkeletonCardStackElement', async () => {
    await withDom(() => {
      const stack = createSkeletonCardStackElement({
        label: 'Loading agent tasks',
        cards: [
          { titleWidth: 46, lineWidths: [82, 54] },
          { titleWidth: 38, lineWidths: [74], compact: true },
        ],
      });
      document.body.appendChild(stack);
      assert.equal(stack.className, 'cgs-skeleton-stack');
      assert.equal(stack.getAttribute('role'), 'status');
      assert.equal(stack.getAttribute('aria-busy'), 'true');
      assert.equal(stack.getAttribute('aria-label'), 'Loading agent tasks');
      assert.equal(stack.children.length, 2);
      const [first, second] = Array.from(stack.children) as HTMLElement[];
      assert.equal(first.className, 'cgs-skeleton-card');
      assert.equal(first.getAttribute('aria-hidden'), 'true');
      assert.deepEqual(
        Array.from(first.children).map((l) => [(l as HTMLElement).className, (l as HTMLElement).style.width]),
        [
          ['cgs-skeleton-line cgs-skeleton-line--title', '46%'],
          ['cgs-skeleton-line', '82%'],
          ['cgs-skeleton-line', '54%'],
        ],
      );
      const secondLine = second.children[1] as HTMLElement;
      assert.equal(secondLine.className, 'cgs-skeleton-line cgs-skeleton-line--sm');
      assert.equal(secondLine.style.width, '74%');
    });
  });

  itSharedSkeletonCss('Loading agent tasks');

  it('bounds card/line counts, rejects invalid/sparse arrays, and sanitizes XSS in label and className', async () => {
    await withDom(() => {
      const makeScriptProbe = (inner: string): string =>
        `${String.fromCharCode(60)}script>${inner}${String.fromCharCode(60)}/script>`;
      const hugeCards = Array.from({ length: 200 }, () => ({
        titleWidth: -50,
        lineWidths: Array.from({ length: 200 }, () => 999),
      }));
      const host = parse(
        renderSkeletonCardStack({
          label: '"><img src=x onerror=alert(1)>',
          className: `valid-cls foo" onclick="alert(1) ${makeScriptProbe('bad')}`,
          cards: hugeCards,
        }),
      );
      const stack = host.querySelector<HTMLElement>('.cgs-skeleton-stack')!;
      assert.equal(stack.className, 'cgs-skeleton-stack valid-cls');
      assert.equal(stack.getAttribute('aria-label'), '"><img src=x onerror=alert(1)>');
      assert.equal(host.querySelector('img, script'), null);
      assert.equal(stack.getAttribute('onclick'), null);
      const cards = Array.from(stack.querySelectorAll<HTMLElement>('.cgs-skeleton-card'));
      assert.equal(cards.length, 24, 'cards must be capped at MAX_SKELETON_CARDS (24)');
      assert.equal((cards[0].children[0] as HTMLElement).style.width, '10%');
      assert.equal(cards[0].children.length, 25, '1 title + 24 capped body lines');
      assert.equal((cards[0].children[1] as HTMLElement).style.width, '100%');

      const sparseWidths: number[] = [];
      sparseWidths.length = 1_000_000;
      const linesHost = parse(
        renderSkeletonLines({
          label: makeScriptProbe('x'),
          className: '   ',
          widths: sparseWidths,
        }),
      );
      const linesStack = linesHost.querySelector<HTMLElement>('.cgs-skeleton-stack')!;
      assert.equal(linesStack.className, 'cgs-skeleton-stack');
      assert.equal(linesHost.querySelector('script'), null);
      assert.equal(linesStack.children.length, 24, 'sparse huge widths must be capped at 24');
      assert.equal((linesStack.children[0] as HTMLElement).style.width, '50%');

      const domStack = createSkeletonCardStackElement({
        label: 'Bounded DOM',
        className: 'dom-cls bad"attr',
        cards: [
          null as unknown as { titleWidth: number; lineWidths: number[] },
          { titleWidth: Number.NaN, lineWidths: [] },
          { titleWidth: Number.POSITIVE_INFINITY, lineWidths: 'bad' as unknown as number[] },
        ],
      });
      assert.equal(domStack.className, 'cgs-skeleton-stack dom-cls');
      assert.equal(domStack.children.length, 2, 'null card entries must be skipped');
      assert.equal(domStack.children[0].children.length, 1, 'explicit empty lineWidths keeps title bar only');
      assert.equal((domStack.children[0].children[0] as HTMLElement).style.width, '50%');
      assert.equal(domStack.children[1].children.length, 1, 'non-array lineWidths degrades safely');

      const fallbackHost = parse(
        renderSkeletonCardStack({
          label: 123 as unknown as string,
          cards: [null, undefined] as unknown as [],
        }),
      );
      const fallbackStack = fallbackHost.querySelector<HTMLElement>('.cgs-skeleton-stack')!;
      assert.equal(fallbackStack.getAttribute('aria-label'), '');
      assert.equal(fallbackStack.children.length, 3, 'all-invalid cards fall back to 3 default cards');
    });
  });

  it('handles null/non-object options without throwing', () => {
    const html1 = renderSkeletonCardStack(null as unknown as { label: string });
    const html2 = renderSkeletonLines(undefined as unknown as { label: string });
    assert.ok(html1.includes('role="status"') && html1.includes('aria-label=""'));
    assert.ok(html2.includes('role="status"') && html2.includes('aria-label=""'));
  });
});

describe('Wave 170A modal shimmer skeletons (mounted)', () => {
  it('Hdf5Modal shows shimmer skeletons while scanning, inspecting a snapshot and inspecting a catalog', async () => {
    await withDom(async () => {
      const net = pendingFetch();
      try {
        const modal = new Hdf5Modal();
        if (!modal.el.isConnected) document.body.appendChild(modal.el);
        modal.open('local');
        await waitFor(() => skeletonLabels().includes('Scanning local simulations'), 'local scan skeleton');

        const path = document.querySelector<HTMLInputElement>('[data-slot="path-input"]')!;
        path.value = '/data/sims/snapshot_099.hdf5';
        document.querySelector<HTMLButtonElement>('[data-action="inspect-path"]')!.click();
        await waitFor(() => skeletonLabels().includes('Inspecting snapshot_099.hdf5'), 'snapshot inspect skeleton');

        modal.open('catalogs');
        const cat = document.querySelector<HTMLInputElement>('[data-slot="cat-path-input"]')!;
        cat.value = '/data/sims/groups_099.hdf5';
        document.querySelector<HTMLButtonElement>('[data-action="cat-inspect"]')!.click();
        await waitFor(() => skeletonLabels().includes('Inspecting catalog groups_099.hdf5'), 'catalog inspect skeleton');

        assert.deepEqual(rawLoadingLeaves(), [], 'no raw "Loading…" text while cold');
        assert.ok(!(document.body.textContent ?? '').includes('Scanning local filesystem…'));
        modal.close?.();
      } finally {
        net.restore();
      }
    });
  });

  it('AgentDashboardModal shows a labelled skeleton in each cold pane and never polls raw backend status', async () => {
    await withDom(async () => {
      const net = pendingFetch();
      try {
        const modal = new AgentDashboardModal();
        if (!modal.el.isConnected) document.body.appendChild(modal.el);
        modal.open('tasks');
        const expected: Record<string, string> = {
          tasks: 'Loading agent tasks',
          artifacts: 'Loading versioned artifacts',
          skills: 'Loading agent skills',
          automations: 'Loading automations',
          tools: 'Loading CGS tool manifest',
        };
        for (const [tab, label] of Object.entries(expected)) {
          document.querySelector<HTMLButtonElement>(`[data-agent-tab="${tab}"]`)!.click();
          await waitFor(() => skeletonLabels().includes(label), `${tab} skeleton "${label}"`);
          assert.deepEqual(rawLoadingLeaves(), [], `no raw "Loading…" text in ${tab}`);
        }
        // #2209: status must go through the coalesced helpers, not raw endpoints.
        for (const url of net.urls) {
          assert.doesNotMatch(url, /\/api\/backends\/status|\/api\/envs\b/, `raw status fetch: ${url}`);
        }
        // Residual source check: later (non-cold) refreshes are not exercised here.
        const src = readFileSync(resolve(process.cwd(), 'src/components/AgentDashboardModal.ts'), 'utf8');
        assert.doesNotMatch(src, /\/api\/backends\/status/);
        assert.doesNotMatch(src, /\/api\/envs\b/);
        modal.close?.();
      } finally {
        net.restore();
      }
    });
  });

  it('ObsOverlayPicker shows a shimmer skeleton while surveys load', async () => {
    await withDom(async () => {
      const net = pendingFetch();
      try {
        const picker = new ObsOverlayPicker({ label: 'Obs', domains: ['cgm_radial'], onChange: () => {} });
        document.body.appendChild(picker.btnEl);
        picker.btnEl.click();
        await waitFor(() => skeletonLabels().includes('Loading observational benchmarks'), 'survey skeleton');
        assert.deepEqual(rawLoadingLeaves(), []);
      } finally {
        net.restore();
      }
    });
  });
});
