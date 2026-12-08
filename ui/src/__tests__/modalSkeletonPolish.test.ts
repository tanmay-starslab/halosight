import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  createSkeletonCardStackElement,
  renderSkeletonCardStack,
  renderSkeletonLines,
} from '../lib/skeletonMarkup';

interface MockEl {
  tagName: string;
  className: string;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: MockEl[];
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  appendChild(child: MockEl): MockEl;
}

function makeMockElement(tagName: string): MockEl {
  const el: MockEl = {
    tagName: tagName.toUpperCase(),
    className: '',
    style: {},
    attrs: {},
    children: [],
    setAttribute(name: string, value: string) {
      this.attrs[name] = value;
    },
    getAttribute(name: string) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    appendChild(child: MockEl) {
      this.children.push(child);
      return child;
    },
  };
  return el;
}

describe('skeletonMarkup shared helpers', () => {
  it('renders accessible card stacks with role=status, aria-busy, and escaped labels', () => {
    const html = renderSkeletonCardStack({
      label: 'Loading "TNG50" <catalog> & halos',
      cards: [
        { titleWidth: 46, lineWidths: [74, 52], compact: true },
        { titleWidth: 140, lineWidths: [2, Number.NaN] },
      ],
    });

    assert.match(html, /class="cgs-skeleton-stack"/);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-busy="true"/);
    assert.match(
      html,
      /aria-label="Loading &quot;TNG50&quot; &lt;catalog&gt; &amp; halos"/,
    );
    assert.match(html, /class="cgs-skeleton-card" aria-hidden="true"/);
    assert.match(html, /class="cgs-skeleton-line cgs-skeleton-line--title" style="width:46%"/);
    assert.match(html, /class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:74%"/);
    assert.match(html, /class="cgs-skeleton-line cgs-skeleton-line--title" style="width:100%"/);
    assert.match(html, /class="cgs-skeleton-line" style="width:10%"/);
    assert.match(html, /class="cgs-skeleton-line" style="width:50%"/);
  });

  it('renders inline shimmer lines without nested card wrappers', () => {
    const html = renderSkeletonLines({
      label: 'Inspecting snapshot_099.hdf5',
      widths: [56, 82, 68],
      includeTitle: true,
      compact: true,
    });

    assert.match(html, /class="cgs-skeleton-stack"/);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-busy="true"/);
    assert.match(html, /aria-label="Inspecting snapshot_099\.hdf5"/);
    assert.doesNotMatch(html, /cgs-skeleton-card/);
    assert.match(html, /class="cgs-skeleton-line cgs-skeleton-line--title" style="width:56%" aria-hidden="true"/);
    assert.match(html, /class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:82%" aria-hidden="true"/);
    assert.match(html, /class="cgs-skeleton-line cgs-skeleton-line--sm" style="width:68%" aria-hidden="true"/);
  });

  it('builds an accessible DOM stack via createSkeletonCardStackElement', () => {
    const prevDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => makeMockElement(tag),
    };
    try {
      const stack = createSkeletonCardStackElement({
        label: 'Loading agent tasks',
        cards: [
          { titleWidth: 46, lineWidths: [82, 54] },
          { titleWidth: 38, lineWidths: [74], compact: true },
        ],
      }) as unknown as MockEl;

      assert.equal(stack.className, 'cgs-skeleton-stack');
      assert.equal(stack.getAttribute('role'), 'status');
      assert.equal(stack.getAttribute('aria-busy'), 'true');
      assert.equal(stack.getAttribute('aria-label'), 'Loading agent tasks');
      assert.equal(stack.children.length, 2);

      const firstCard = stack.children[0];
      assert.equal(firstCard.className, 'cgs-skeleton-card');
      assert.equal(firstCard.getAttribute('aria-hidden'), 'true');
      assert.equal(firstCard.children.length, 3);
      assert.equal(firstCard.children[0].className, 'cgs-skeleton-line cgs-skeleton-line--title');
      assert.equal(firstCard.children[0].style.width, '46%');
      assert.equal(firstCard.children[1].className, 'cgs-skeleton-line');
      assert.equal(firstCard.children[1].style.width, '82%');
      assert.equal(firstCard.children[2].style.width, '54%');

      const secondCard = stack.children[1];
      assert.equal(secondCard.children[1].className, 'cgs-skeleton-line cgs-skeleton-line--sm');
      assert.equal(secondCard.children[1].style.width, '74%');
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDocument;
      }
    }
  });
});

describe('Wave 170A modal shimmer skeleton wiring & regression guards', () => {
  it('upgrades Hdf5Modal cold-loading and inspection states without raw Loading… flashes', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/components/Hdf5Modal.ts'),
      'utf8',
    );

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /label: 'Scanning local simulations'/);
    assert.match(src, /label: `Inspecting \$\{basenameOf\(path\)\}`/);
    assert.match(src, /label: `Inspecting catalog \$\{basenameOf\(path\)\}`/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);
    assert.doesNotMatch(src, /Scanning local filesystem…/);
  });

  it('upgrades AgentDashboardModal cold-load panes with shimmer skeletons and avoids raw status fetches', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/components/AgentDashboardModal.ts'),
      'utf8',
    );

    assert.match(
      src,
      /import \{ createSkeletonCardStackElement \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private hasLoadedOnce = false;/);
    assert.match(src, /private isColdLoading\(\): boolean/);
    assert.match(src, /label: 'Loading agent tasks'/);
    assert.match(src, /label: 'Loading versioned artifacts'/);
    assert.match(src, /label: 'Loading agent skills'/);
    assert.match(src, /label: 'Loading automations'/);
    assert.match(src, /label: 'Loading CGS tool manifest'/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);
    // Ensure AgentDashboardModal does not bypass #2209 coalesced status helpers.
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('upgrades ObsOverlayPicker cold survey loading with shimmer skeletons', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/components/ObsOverlayPicker.ts'),
      'utf8',
    );

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private loadingSurveys = false;/);
    assert.match(src, /label: 'Loading observational benchmarks'/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);
  });

  it('retains dark/light contrast and prefers-reduced-motion rules for skeleton primitives', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/styles/nonblocking-loading.css'),
      'utf8',
    );

    assert.match(css, /\.cgs-skeleton-stack\b/);
    assert.match(css, /\.cgs-skeleton-card\b/);
    assert.match(css, /\.cgs-skeleton-line\b/);
    assert.match(css, /\.cgs-skeleton-line--title\b/);
    assert.match(css, /\.cgs-skeleton-line--sm\b/);
    assert.match(css, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(css, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  });
});
