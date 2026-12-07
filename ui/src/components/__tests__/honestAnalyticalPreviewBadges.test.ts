import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import { ArepoSublinkToolkitModal } from '../ArepoSublinkToolkitModal';
import { CigaleToolkitModal } from '../CigaleToolkitModal';
import { EnzoGrackleToolkitModal } from '../EnzoGrackleToolkitModal';
import { GizmoFireToolkitModal } from '../GizmoFireToolkitModal';
import { SkirtToolkitModal } from '../SkirtToolkitModal';
import { SwiftToolkitModal } from '../SwiftToolkitModal';
import { VpfitToolkitModal } from '../VpfitToolkitModal';

const componentsDir = resolve(process.cwd(), 'src', 'components');
const readComponent = (name: string): string => readFileSync(resolve(componentsDir, name), 'utf8');

function withDomEnv(fn: () => Promise<void> | void): Promise<void> {
  const win = new Window({ url: 'http://localhost:5173/' });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevNode = globalThis.Node;
  const prevEvent = globalThis.Event;
  const prevFetch = globalThis.fetch;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Event: win.Event,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
    cancelAnimationFrame: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    fetch: async () =>
      ({
        ok: false,
        status: 503,
        json: async () => ({}),
        text: async () => '',
      }) as unknown as Response,
  });

  const cleanup = async () => {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      HTMLElement: prevHTMLElement,
      Node: prevNode,
      Event: prevEvent,
      fetch: prevFetch,
      requestAnimationFrame: prevRaf,
      cancelAnimationFrame: prevCaf,
    });
    await win.happyDOM.close();
  };

  return Promise.resolve()
    .then(fn)
    .finally(cleanup);
}

function cleanupModal(m: { close: () => void; dispose?: () => void; destroy?: () => void }): void {
  m.close();
  m.dispose?.();
  m.destroy?.();
}

describe('Wave 157 Honest Analytical Preview Header Provenance Pills (7 remaining modals)', () => {
  it('renders an honest "Analytical Preview" top-header provenance pill in all 7 modals', async () => {
    await withDomEnv(() => {
      const cases: Array<{
        name: string;
        createAndGetRoot: () => { root: HTMLElement; cleanup: () => void };
      }> = [
        {
          name: 'SkirtToolkitModal',
          createAndGetRoot: () => {
            const m = new SkirtToolkitModal();
            m.open();
            return {
              root: m.el,
              cleanup: () => cleanupModal(m),
            };
          },
        },
        {
          name: 'EnzoGrackleToolkitModal',
          createAndGetRoot: () => {
            const m = new EnzoGrackleToolkitModal();
            m.open();
            return {
              root: m.el,
              cleanup: () => cleanupModal(m),
            };
          },
        },
        {
          name: 'VpfitToolkitModal',
          createAndGetRoot: () => {
            const m = new VpfitToolkitModal();
            m.open();
            return {
              root: m.el,
              cleanup: () => cleanupModal(m),
            };
          },
        },
        {
          name: 'ArepoSublinkToolkitModal',
          createAndGetRoot: () => {
            const m = new ArepoSublinkToolkitModal();
            m.open();
            return {
              root: m.el,
              cleanup: () => cleanupModal(m),
            };
          },
        },
        {
          name: 'CigaleToolkitModal',
          createAndGetRoot: () => {
            const m = new CigaleToolkitModal();
            m.open();
            return {
              root: m.el,
              cleanup: () => cleanupModal(m),
            };
          },
        },
        {
          name: 'GizmoFireToolkitModal',
          createAndGetRoot: () => {
            const m = new GizmoFireToolkitModal();
            m.open();
            const root = document.querySelector<HTMLElement>('.gizmo-fire-overlay') ?? document.body;
            return {
              root,
              cleanup: () => cleanupModal(m),
            };
          },
        },
        {
          name: 'SwiftToolkitModal',
          createAndGetRoot: () => {
            const m = new SwiftToolkitModal();
            m.open();
            return {
              root: m.el,
              cleanup: () => cleanupModal(m),
            };
          },
        },
      ];

      for (const tc of cases) {
        const { root, cleanup } = tc.createAndGetRoot();
        try {
          const header = root.querySelector('header');
          assert.ok(header, `${tc.name} must render a <header> element`);
          const pill = header.querySelector<HTMLElement>('[data-role="provenance-pill"]');
          assert.ok(pill, `${tc.name} <header> must contain a [data-role="provenance-pill"] badge`);
          assert.equal(
            pill.textContent?.trim(),
            'Analytical Preview',
            `${tc.name} header provenance pill must initially display "Analytical Preview"`,
          );
        } finally {
          cleanup();
        }
      }
    });
  });

  it('removes misleading SKIRT and Enzo-Grackle native/upstream claims', () => {
    const skirtSrc = readComponent('SkirtToolkitModal.ts');
    assert.ok(
      !skirtSrc.includes('<span class="skirt-badge">SKIRT 9 / RADMC-3D</span>'),
      'SkirtToolkitModal header badge must not claim SKIRT 9 / RADMC-3D by default',
    );
    assert.ok(
      !skirtSrc.includes('Native Rust 3D RT preview active'),
      'SkirtToolkitModal export tab must not say "Native Rust 3D RT preview active"',
    );
    assert.ok(
      skirtSrc.includes('Real Upstream'),
      'SkirtToolkitModal must distinguish Real Upstream when RADMC-3D executes',
    );

    const enzoSrc = readComponent('EnzoGrackleToolkitModal.ts');
    assert.ok(
      !enzoSrc.includes('Native Rust Engine: Ready'),
      'EnzoGrackleToolkitModal must not say "Native Rust Engine: Ready"',
    );
    assert.ok(
      enzoSrc.includes('Real Upstream'),
      'EnzoGrackleToolkitModal must distinguish Real Upstream when PyGrackle/yt executes',
    );
  });

  it('resets ArepoSublinkToolkitModal header pill back to Analytical Preview when recomputing analytical model', () => {
    const arepoSrc = readComponent('ArepoSublinkToolkitModal.ts');
    assert.match(
      arepoSrc,
      /private async runModel\(\): Promise<void>[\s\S]*?\[data-role="provenance-pill"\][\s\S]*?pillEl\.textContent = 'Analytical Preview';/,
      'ArepoSublinkToolkitModal.runModel() must reset provenance-pill back to Analytical Preview',
    );
  });
});
