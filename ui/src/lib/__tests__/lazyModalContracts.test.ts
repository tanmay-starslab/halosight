import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ColossusToolkitModal } from '../../components/ColossusToolkitModal';
import { DspsToolkitModal } from '../../components/DspsToolkitModal';
import { GalapyToolkitModal } from '../../components/GalapyToolkitModal';
import { GalpyToolkitModal } from '../../components/GalpyToolkitModal';
import { GrizliToolkitModal } from '../../components/GrizliToolkitModal';
import { LinetoolsToolkitModal } from '../../components/LinetoolsToolkitModal';
import { MsaexpToolkitModal } from '../../components/MsaexpToolkitModal';
import { PhoebeToolkitModal } from '../../components/PhoebeToolkitModal';
import { PianistpyToolkitModal } from '../../components/PianistpyToolkitModal';
import { PowderdayToolkitModal } from '../../components/PowderdayToolkitModal';
import { PyigmToolkitModal } from '../../components/PyigmToolkitModal';
import { ThorToolkitModal } from '../../components/ThorToolkitModal';
import { UpstreamSedWorkbenchModal } from '../../components/UpstreamSedWorkbenchModal';
import { VoigtfitToolkitModal } from '../../components/VoigtfitToolkitModal';
import { ModalManager } from '../../state/modalManager';
import { withDom } from '../../test/domHarness';
import { createLazyModal, type ModalHandle } from '../lazyModal';

const UI_SRC = resolve(process.cwd(), 'src');

describe('createLazyModal defaultCheckOpen contracts across main.ts and fixed modals', () => {
  it('ensures every createLazyModal() registration in main.ts satisfies defaultCheckOpen() or supplies opts.isOpen', () => {
    const mainSrc = readFileSync(resolve(UI_SRC, 'main.ts'), 'utf8');
    const calls = mainSrc.match(/createLazyModal\([\s\S]*?\n\s*\);/g) ?? [];
    assert.ok(calls.length > 100, `Expected >100 createLazyModal calls in main.ts, found ${calls.length}`);

    const failures: string[] = [];
    for (const call of calls) {
      const idMatch = call.match(/createLazyModal\(\s*'([^']+)'/);
      const impMatch = call.match(/import\('\.\/components\/([^']+)'\)/);
      const hasCustomIsOpen = /\bisOpen\s*:/.test(call);
      if (!idMatch || !impMatch || hasCustomIsOpen) continue;

      const compPath = resolve(UI_SRC, 'components', `${impMatch[1]}.ts`);
      const compSrc = readFileSync(compPath, 'utf8');
      const hasIsOpenMethod = /\b(?:public\s+)?(?:isOpen|isModalOpen)\s*\(\s*\)/.test(compSrc);
      const hasThisElClassOpen = /this\.el\.classList\.(?:add|toggle)\([^)]*['"]open['"]/.test(compSrc);
      const aliasMatch = compSrc.match(/this\.el\s*=\s*this\.(backdrop|overlay)\s*;/);
      const hasAliasedClassOpen =
        aliasMatch !== null &&
        new RegExp(`this\\.${aliasMatch[1]}\\.classList\\.(?:add|toggle)\\([^)]*['"]open['"]`).test(compSrc);
      if (!hasIsOpenMethod && !hasThisElClassOpen && !hasAliasedClassOpen) {
        failures.push(`${idMatch[1]} (${impMatch[1]})`);
      }
    }

    assert.deepEqual(
      failures,
      [],
      `createLazyModal targets missing isOpen()/isModalOpen() or this.el .open class: ${failures.join(', ')}`,
    );
  });

  it('proves all 11 fixed toolkit/workbench modals pass ModalManager mutual exclusion, Escape dismissal, shortcut suppression, and silent close in happy-dom', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        ({
          ok: false,
          status: 503,
          json: async () => ({ error: 'offline test stub' }),
          text: async () => 'offline test stub',
        }) as unknown as Response) as typeof fetch;

      const specs: Array<{ id: string; create: () => ModalHandle & { destroy?: () => void } }> = [
        { id: 'grizliToolkit', create: () => new GrizliToolkitModal() },
        { id: 'linetoolsToolkit', create: () => new LinetoolsToolkitModal() },
        { id: 'msaexpToolkit', create: () => new MsaexpToolkitModal() },
        { id: 'pianistpyToolkit', create: () => new PianistpyToolkitModal() },
        { id: 'powderdayToolkit', create: () => new PowderdayToolkitModal() },
        { id: 'thorToolkit', create: () => new ThorToolkitModal() },
        { id: 'upstreamSedWorkbench', create: () => new UpstreamSedWorkbenchModal() },
        { id: 'voigtfitToolkit', create: () => new VoigtfitToolkitModal() },
        { id: 'dspsToolkit', create: () => new DspsToolkitModal() },
        { id: 'phoebeToolkit', create: () => new PhoebeToolkitModal() },
        { id: 'colossusToolkit', create: () => new ColossusToolkitModal() },
        { id: 'galpyToolkit', create: () => new GalpyToolkitModal() },
        { id: 'galapyToolkit', create: () => new GalapyToolkitModal() },
        { id: 'pyigmToolkit', create: () => new PyigmToolkitModal() },
      ];

      const manager = new ModalManager();
      const trigger = document.createElement('button');
      trigger.textContent = 'Trigger';
      document.body.appendChild(trigger);

      class PeerModal implements ModalHandle {
        readonly el = document.createElement('div');
        private openFlag = false;
        open(): void {
          this.openFlag = true;
          this.el.classList.add('open');
        }
        close(): void {
          this.openFlag = false;
          this.el.classList.remove('open');
        }
        isOpen(): boolean {
          return this.openFlag;
        }
      }

      const peer = createLazyModal(
        'peerExclusiveModal',
        async () => ({ PeerModal }),
        (m) => new m.PeerModal(),
        { modalManager: manager, mountRoot: document.body },
      );

      try {
        for (const spec of specs) {
          const lazy = createLazyModal(
            spec.id,
            async () => ({ create: spec.create }),
            (m) => m.create(),
            { modalManager: manager, mountRoot: document.body },
          );

          try {
            assert.equal(lazy.isOpen(), false, `${spec.id}: must start closed`);
            trigger.focus();

            await lazy.open();
            assert.equal(lazy.isOpen(), true, `${spec.id}: defaultCheckOpen() must return true after open()`);
            assert.ok(
              manager.getOpenIds().includes(spec.id),
              `${spec.id}: ModalManager.getOpenIds() must include modal when open`,
            );
            assert.equal(
              manager.shouldSuppressGlobalShortcuts(),
              true,
              `${spec.id}: ModalManager must suppress global shortcuts while open`,
            );

            // Opening another exclusive modal must close this modal silently without stealing focus back to trigger
            const peerFocusTrapTarget = document.createElement('button');
            document.body.appendChild(peerFocusTrapTarget);
            await peer.open();
            peerFocusTrapTarget.focus();
            assert.equal(
              lazy.isOpen(),
              false,
              `${spec.id}: opening another exclusive modal must close this modal`,
            );
            assert.equal(
              document.activeElement,
              peerFocusTrapTarget,
              `${spec.id}: silent mutual-exclusion close must not steal focus back to trigger`,
            );
            peer.close({ silent: true });
            peerFocusTrapTarget.remove();

            // Reopen and verify ModalManager.dismissTopOnEscape() closes it cleanly
            await lazy.open();
            assert.equal(lazy.isOpen(), true);
            assert.equal(
              manager.dismissTopOnEscape(),
              true,
              `${spec.id}: ModalManager.dismissTopOnEscape() must close the open modal`,
            );
            assert.equal(lazy.isOpen(), false, `${spec.id}: must report closed after Escape dismissal`);
            assert.deepEqual(manager.getOpenIds(), [], `${spec.id}: openStack must be empty after Escape`);
            assert.equal(manager.shouldSuppressGlobalShortcuts(), false);
          } finally {
            lazy.getInstance()?.destroy?.();
            lazy.dispose();
          }
        }
      } finally {
        peer.dispose();
        globalThis.fetch = prevFetch;
      }
    });
  });
});
