import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  consumeEscapeEvent,
  hasOpenModalOverlay,
  isEditableKeyTarget,
  isInteractiveSpaceTarget,
} from '../../lib/modalOverlayGuard';
import type { CommandPaletteActions } from '../CommandPalette';
import { SHORTCUT_GROUPS } from '../ShortcutsModal';
import { renderHelpShortcutsHtml } from '../HelpModal';
import {
  WorkspaceRouter,
  type BroadcastChannelLike,
  type WorkspaceSyncPayload,
} from '../../state/workspaceRouter';
import type { CosmicObject } from '../../types';

const REPO_ROOT = resolve(process.cwd(), '..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

const ALL_32_TOOLKIT_ACTIONS: ReadonlyArray<keyof CommandPaletteActions> = [
  'onOpenSedFitter',
  'onOpenCamelsSuite',
  'onOpenArepoSublinkToolkit',
  'onOpenAthenaToolkit',
  'onOpenBagpipesToolkit',
  'onOpenCambClassToolkit',
  'onOpenCigaleToolkit',
  'onOpenCloudyToolkit',
  'onOpenColossusToolkit',
  'onOpenEazySextractor',
  'onOpenEmceeDynestyToolkit',
  'onOpenEnzoGrackleToolkit',
  'onOpenGalfitToolkit',
  'onOpenGalpyToolkit',
  'onOpenGalaxToolkit',
  'onOpenGizmoFireToolkit',
  'onOpenHalotoolsToolkit',
  'onOpenLenstronomyToolkit',
  'onOpenMesaToolkit',
  'onOpenMsaexpToolkit',
  'onOpenPhoebeToolkit',
  'onOpenPpxfToolkit',
  'onOpenProspectorToolkit',
  'onOpenPyigmToolkit',
  'onOpenPynbodyToolkit',
  'onOpenPynebToolkit',
  'onOpenRadexToolkit',
  'onOpenRamsesToolkit',
  'onOpenReboundToolkit',
  'onOpenRockstarToolkit',
  'onOpenSkirtToolkit',
  'onOpenSwiftToolkit',
  'onOpenTridentYtToolkit',
  'onOpenVoigtfitToolkit',
  'onOpenVpfitToolkit',
  'onOpenXspecToolkit',
];

describe('w69c: CommandPalette includes all 30 Dual-Engine Toolkits, SED Fitter & CAMELS Suite', () => {
  it('registers all 32 toolkit/suite actions in CommandPalette.ts and wires them in main.ts', () => {
    const paletteSrc = readRepoFile('ui/src/components/CommandPalette.ts');
    const mainSrc = readRepoFile('ui/src/main.ts');
    const paletteStart = mainSrc.indexOf('new CommandPalette(');
    const paletteEnd = mainSrc.indexOf("modalManager.register({\n    id: 'palette'", paletteStart);
    assert.ok(paletteStart > 0 && paletteEnd > paletteStart, 'CommandPalette instantiation must exist in main.ts');
    const mainPaletteBlock = mainSrc.slice(paletteStart, paletteEnd);

    for (const actionKey of ALL_32_TOOLKIT_ACTIONS) {
      assert.ok(
        paletteSrc.includes(`this.extraActions.${actionKey}?.()`),
        `CommandPalette.ts must invoke ${actionKey}`,
      );
      assert.ok(
        mainPaletteBlock.includes(`${actionKey}:`),
        `main.ts CommandPalette instantiation must wire ${actionKey}`,
      );
    }
  });
});

describe('w69c: modalOverlayGuard, Escape stack & Space interactive target guards', () => {
  it('isInteractiveSpaceTarget guards buttons, links, summaries, and ARIA interactive roles', () => {
    const makeEl = (tagName: string, matchedSelector?: string): EventTarget =>
      ({
        tagName,
        closest: (sel: string) => (matchedSelector && sel.includes(matchedSelector) ? {} : null),
      }) as unknown as EventTarget;

    assert.equal(isInteractiveSpaceTarget(makeEl('BUTTON')), true);
    assert.equal(isInteractiveSpaceTarget(makeEl('A')), true);
    assert.equal(isInteractiveSpaceTarget(makeEl('SUMMARY')), true);
    assert.equal(isInteractiveSpaceTarget(makeEl('SPAN', 'button')), true);
    assert.equal(isInteractiveSpaceTarget(makeEl('DIV', '[role="tab"]')), true);
    assert.equal(isInteractiveSpaceTarget(makeEl('DIV', '[role="switch"]')), true);
    assert.equal(isInteractiveSpaceTarget(makeEl('DIV')), false);
    assert.equal(isInteractiveSpaceTarget(makeEl('CANVAS')), false);
    assert.equal(isInteractiveSpaceTarget(null), false);
  });

  it('isEditableKeyTarget detects input, textarea, select, and contentEditable elements', () => {
    const makeEl = (
      tagName: string,
      opts?: { isContentEditable?: boolean; ceAttr?: string | null; closestCe?: boolean },
    ): EventTarget =>
      ({
        tagName,
        isContentEditable: opts?.isContentEditable ?? false,
        getAttribute: (name: string) => (name === 'contenteditable' ? (opts?.ceAttr ?? null) : null),
        closest: () => (opts?.closestCe ? {} : null),
      }) as unknown as EventTarget;

    assert.equal(isEditableKeyTarget(makeEl('INPUT')), true);
    assert.equal(isEditableKeyTarget(makeEl('TEXTAREA')), true);
    assert.equal(isEditableKeyTarget(makeEl('SELECT')), true);
    assert.equal(isEditableKeyTarget(makeEl('DIV', { isContentEditable: true })), true);
    assert.equal(isEditableKeyTarget(makeEl('DIV', { ceAttr: 'true' })), true);
    assert.equal(isEditableKeyTarget(makeEl('SPAN', { closestCe: true })), true);
    assert.equal(isEditableKeyTarget(makeEl('DIV')), false);
    assert.equal(isEditableKeyTarget(null), false);
  });

  it('consumeEscapeEvent calls preventDefault, stopPropagation, and stopImmediatePropagation', () => {
    let prevented = 0;
    let stopped = 0;
    let immediateStopped = 0;
    consumeEscapeEvent({
      preventDefault: () => {
        prevented += 1;
      },
      stopPropagation: () => {
        stopped += 1;
      },
      stopImmediatePropagation: () => {
        immediateStopped += 1;
      },
    });
    assert.equal(prevented, 1);
    assert.equal(stopped, 1);
    assert.equal(immediateStopped, 1);
  });

  it('hasOpenModalOverlay ignores dialogs hidden by ancestor display:none containers', () => {
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    try {
      const hiddenParent = {
        isConnected: true,
        hidden: false,
        parentElement: null,
        getAttribute: () => null,
        closest: () => null,
        classList: { contains: () => false },
        _display: 'none',
      };
      const innerDialog = {
        isConnected: true,
        hidden: false,
        parentElement: hiddenParent,
        getAttribute: () => null,
        closest: () => null,
        classList: { contains: () => false },
        _display: 'flex',
      };
      (globalThis as Record<string, unknown>).document = {
        querySelectorAll: (sel: string) => (sel.includes('aria-modal') ? [innerDialog] : []),
      };
      (globalThis as Record<string, unknown>).window = {
        getComputedStyle: (el: { _display?: string }) => ({
          display: el._display ?? 'block',
          visibility: 'visible',
        }),
      };

      assert.equal(hasOpenModalOverlay(), false);
      hiddenParent._display = 'flex';
      assert.equal(hasOpenModalOverlay(), true);
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });

  it('guards Space shortcut in main.ts and consumes Escape in main.ts & BackgroundActivityDrawer', () => {
    const mainSrc = readRepoFile('ui/src/main.ts');
    assert.ok(
      mainSrc.includes('if (!e.fromIframe && isInteractiveSpaceTarget(target))'),
      'main.ts Space shortcut must guard interactive controls',
    );
    assert.ok(
      mainSrc.includes("id: 'bgActivity'"),
      'main.ts must register BackgroundActivityDrawer with ModalManager',
    );
    assert.ok(
      mainSrc.includes('if (modalManager.dismissTopOnEscape()) {\n        consumeEscapeEvent(e);'),
      'main.ts Escape handler must consume the event when dismissing top modal',
    );

    const drawerSrc = readRepoFile('ui/src/components/BackgroundActivityDrawer.ts');
    assert.ok(drawerSrc.includes('if (hasOpenModalOverlay(this.el)) return;'));
    assert.ok(drawerSrc.includes('consumeEscapeEvent(event);'));
  });
});

describe('w69c: Keybinding documentation alignment, modal key guards & 3D iframe / BroadcastChannel sync', () => {
  it('aligns HelpModal, CommandPalette, and ShortcutsModal with main.ts bindings', () => {
    const helpSrc = readRepoFile('ui/src/components/HelpModal.ts');
    assert.ok(helpSrc.includes('SHORTCUT_GROUPS'), 'HelpModal must read SHORTCUT_GROUPS from ShortcutsModal.ts');
    const helpHtml = renderHelpShortcutsHtml();
    assert.ok(!helpHtml.includes('<td><kbd>[</kbd></td><td>Toggle Left Object Rail sidebar</td>'));
    assert.ok(helpHtml.includes('<kbd>\\</kbd> / <kbd>'));
    assert.ok(helpHtml.includes('<kbd>Alt+1</kbd> / <kbd>Alt+2</kbd> / <kbd>Alt+3</kbd>'));

    const paletteSrc = readRepoFile('ui/src/components/CommandPalette.ts');
    assert.ok(!paletteSrc.includes("'⇧⌘J / Ctrl+` — Interactive local Python REPL"));
    assert.ok(paletteSrc.includes("`${formatShortcutLabel('Mod+Shift+J')} — Interactive local Python REPL"));

    const navGroup = SHORTCUT_GROUPS.find((g) => g.id === 'navigation');
    const sightlineItem = navGroup?.items.find((i) => i.description === 'Prev / Next Sightline');
    assert.ok(sightlineItem?.keys.includes('←'));
    assert.ok(sightlineItem?.keys.includes('→'));
  });

  it('guards SpectraPane Escape, Observatory2DInspector F/Enter, and TimeSeriesStudioModal modifiers/contentEditable', () => {
    const spectraSrc = readRepoFile('ui/src/components/SpectraPane.ts');
    assert.ok(spectraSrc.includes('if (e.defaultPrevented || hasOpenModalOverlay()) return;'));

    const inspectorSrc = readRepoFile('ui/src/components/Observatory2DInspector.ts');
    assert.ok(inspectorSrc.includes('const ownOverlayScope = hostBackdrop ?? hostDialog ?? this.ds9OverlayEl;'));
    assert.ok(inspectorSrc.includes('hasOpenModalOverlay(ownOverlayScope)'));
    assert.ok(inspectorSrc.includes('Boolean(targetDialog && targetDialog !== hostDialog)'));

    const tsSrc = readRepoFile('ui/src/components/TimeSeriesStudioModal.ts');
    assert.ok(tsSrc.includes('isEditableKeyTarget(document.activeElement)'));
    assert.ok(tsSrc.includes('if (e.metaKey || e.ctrlKey || e.altKey) return;'));
  });

  it('forwards documented global shortcuts in portals/unified3d/index.html', () => {
    const html = readRepoFile('portals/unified3d/index.html');
    assert.ok(html.includes('code === "Backquote"'));
    assert.ok(html.includes('lower === "s"'));
    assert.ok(html.includes('lower === "o"'));
    assert.ok(html.includes('lower === "z"'));
    assert.ok(html.includes('lower === "a"'));
    assert.ok(html.includes('code === "Digit4"'));
    assert.ok(html.includes('isInteractiveSpaceControl'));
  });

  it('syncs local HDF5 nativeSnapshot metadata across BroadcastChannel windows', () => {
    const channels: BroadcastChannelLike[] = [];
    const factory = (): BroadcastChannelLike => {
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage(msg: unknown) {
          for (const other of channels) {
            if (other !== ch && other.onmessage) {
              other.onmessage({ data: msg });
            }
          }
        },
        close() {},
      };
      channels.push(ch);
      return ch;
    };

    const routerA = new WorkspaceRouter({ channelFactory: factory, senderId: 'win-a' });
    const routerB = new WorkspaceRouter({ channelFactory: factory, senderId: 'win-b' });

    const received: WorkspaceSyncPayload[] = [];
    routerB.onRemoteSync((payload) => {
      received.push(payload);
    });

    const nativeObj: CosmicObject = {
      id: 'native-local-1',
      name: 'snap_099.hdf5',
      scale: 'CGM',
      suite: 'Local HDF5',
      redshift: 0.0,
      massLabel: '1e12 Msun',
      boxSize: 200,
      unit: 'kpc',
      cells: 100000,
      hdf5Path: '/data/snap_099.hdf5',
    };

    routerA.broadcastState({
      objectId: nativeObj.id,
      nativeSnapshot: nativeObj,
      scale: 'CGM',
    });

    assert.equal(received.length, 1);
    assert.equal(received[0].objectId, 'native-local-1');
    assert.equal(received[0].nativeSnapshot?.hdf5Path, '/data/snap_099.hdf5');

    routerA.disconnectChannel();
    routerB.disconnectChannel();
  });
});
