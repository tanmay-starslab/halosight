import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import { CommandPalette } from '../CommandPalette';
import { LabsHubModal } from '../LabsHubModal';
import { StudioWorkspace } from '../StudioWorkspace';
import { TopHeader } from '../TopHeader';
import { Viewport3D } from '../Viewport3D';
import { WORKSPACES, workspaceRouter } from '../../state/workspaceRouter';
import { withDom } from '../../test/domHarness';

const repoFile = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

function attachTrustedIframeWin(iframe: HTMLIFrameElement): unknown {
  const existing = iframe.contentWindow;
  if (existing) return existing;
  const trustedWin = { postMessage: () => {} };
  Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });
  return trustedWin;
}

function dispatchIframeMsg(
  win: Window,
  iframe: HTMLIFrameElement,
  data: Record<string, unknown>,
): void {
  const source = attachTrustedIframeWin(iframe);
  const origin = win.location.origin;
  const ev = new win.MessageEvent('message', {
    data,
    origin,
    source: source as never,
  });
  win.dispatchEvent(ev as never);
}

describe('#2939 & #2940: 3D empty states, simpler File menu labels, and Studio vs Labs Hub copy', () => {
  it('Viewport3D hides inert toolbars and shows actionable WebGL-missing and no-data empty states', async () => {
    await withDom(({ window, document }) => {
      const prevWs = workspaceRouter.getActive();
      let openedSnapshot = 0;
      const vp = new Viewport3D({
        onOpenLocalSnapshot: () => {
          openedSnapshot += 1;
        },
      });
      document.body.appendChild(vp.el);

      try {
        const iframe = vp.el.querySelector<HTMLIFrameElement>('iframe')!;
        const pill = vp.el.querySelector<HTMLElement>('.cgs-cam-preset-pill')!;
        const rsRoot = vp.el.querySelector<HTMLElement>('[data-render-studio]')!;
        assert.ok(iframe, 'iframe must mount');
        assert.ok(pill, 'camera preset pill must mount');
        assert.ok(rsRoot, 'Render Studio toggle root must mount');
        assert.equal(vp.getEmptyState(), null);
        assert.equal(pill.hidden, false);
        assert.equal(rsRoot.hidden, false);

        // 1. WebGL2 missing -> hide inert toolbars, show WebGL2 empty state with Spectra & 2D Maps actions
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          loadId: 1,
          webgl2: false,
          hasVolumeData: false,
        });

        assert.equal(vp.getEmptyState(), 'no-webgl');
        assert.equal(pill.hidden, true, 'camera preset pill must hide when WebGL2 is missing');
        assert.equal(window.getComputedStyle(pill as never).display, 'none');
        assert.equal(rsRoot.hidden, true, 'Render Studio toggle must hide when WebGL2 is missing');

        const emptyEl = vp.el.querySelector<HTMLElement>('[data-slot="v3d-empty-state"]')!;
        assert.ok(emptyEl && !emptyEl.hidden, 'empty state must be visible');
        assert.equal(emptyEl.getAttribute('role'), 'status');
        assert.equal(emptyEl.dataset.emptyReason, 'no-webgl');
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-title"]')?.textContent,
          '3D View needs WebGL2',
        );
        assert.equal(
          emptyEl.querySelector('[data-action="empty-open-snapshot"]'),
          null,
          'WebGL-missing state must not offer Open Snapshot button when WebGL itself is absent',
        );

        emptyEl.querySelector<HTMLButtonElement>('[data-action="empty-open-spectra"]')?.click();
        assert.equal(workspaceRouter.getActive(), 'spectra');
        emptyEl.querySelector<HTMLButtonElement>('[data-action="empty-open-2d-maps"]')?.click();
        assert.equal(workspaceRouter.getActive(), 'fits');

        // 2. WebGL2 present but no volume data -> show no-data state with Open Snapshot action
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          loadId: 1,
          webgl2: true,
          hasVolumeData: false,
        });
        assert.equal(vp.getEmptyState(), 'no-data');
        assert.equal(pill.hidden, true, 'camera preset pill must hide when no volume data is loaded');
        assert.equal(rsRoot.hidden, true, 'Render Studio toggle must hide when no volume data is loaded');
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-title"]')?.textContent,
          'No 3D volume data',
        );
        const snapBtn = emptyEl.querySelector<HTMLButtonElement>('[data-action="empty-open-snapshot"]');
        assert.ok(snapBtn, 'no-data state must offer Open Snapshot button');
        snapBtn.click();
        assert.equal(openedSnapshot, 1);

        // 3. Valid ready state restores toolbars and hides empty state
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          loadId: 1,
          webgl2: true,
          hasVolumeData: true,
        });
        assert.equal(vp.getEmptyState(), null);
        assert.equal(emptyEl.hidden, true);
        assert.equal(pill.hidden, false);
        assert.equal(rsRoot.hidden, false);

        // 4. Explicit cgs:viewport-empty message also triggers empty state
        dispatchIframeMsg(window, iframe, {
          type: 'cgs:viewport-empty',
          loadId: 1,
          reason: 'no-data',
          message: 'Custom no-data detail',
        });
        assert.equal(vp.getEmptyState(), 'no-data');
        assert.equal(emptyEl.hidden, false);
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-body"]')?.textContent,
          'Custom no-data detail',
        );
      } finally {
        workspaceRouter.setActive(prevWs);
        vp.dispose();
      }
    });
  });

  it('portals/unified3d/index.html hides #v3d-left-rail and drawer when WebGL2 is missing or stage is empty', () => {
    const html = repoFile('portals/unified3d/index.html');
    const win = new Window({ url: 'http://localhost:5173/portals/unified3d/index.html' });
    try {
      win.document.write(html.replace(/<script\b[\s\S]*?<\/script>/gi, ''));
      win.document.close();

      const rail = win.document.getElementById('v3d-left-rail');
      assert.ok(rail, '#v3d-left-rail must exist');

      win.document.documentElement.dataset.webglMissing = '1';
      assert.equal(
        win.getComputedStyle(rail as never).display,
        'none',
        '#v3d-left-rail must hide when data-webgl-missing="1"',
      );

      delete win.document.documentElement.dataset.webglMissing;
      win.document.documentElement.dataset.viewportEmpty = '1';
      assert.equal(
        win.getComputedStyle(rail as never).display,
        'none',
        '#v3d-left-rail must hide when data-viewport-empty="1"',
      );
    } finally {
      void win.close();
    }

    assert.match(html, /document\.documentElement\.dataset\.webglMissing\s*=\s*"1"/);
    assert.match(html, /webgl2:\s*false,\s*hasVolumeData:\s*false/);
  });

  it('TopHeader uses simpler File menu labels while keeping every command intact', async () => {
    await withDom(({ document }) => {
      const fired: string[] = [];
      const header = new TopHeader({
        onRecenter: () => fired.push('recenter'),
        onExportCsv: () => fired.push('export-csv'),
        onSavePng: () => fired.push('save-png'),
        onToggleHandsFree: () => fired.push('hands-free'),
        onOpenUniversalImporter: () => fired.push('importer'),
        onOpenRemoteCompute: () => fired.push('remote'),
        onOpenFigureComposer: () => fired.push('composer'),
        onOpenVoInterop: () => fired.push('vo'),
        onOpenMacroRecorder: () => fired.push('macro'),
        onOpenProjectBundler: () => fired.push('bundler'),
        onExportFigure: () => fired.push('export-figure'),
        onExportSession: () => fired.push('export-session'),
        onCopyLink: () => fired.push('copy-link'),
        onOpenSettings: () => fired.push('settings'),
        onOpenLabsHub: () => fired.push('labs-hub'),
      });
      document.body.appendChild(header.el);

      try {
        const expectedFileLabels: Record<string, string> = {
          'open-hdf5': 'Open Snapshot…',
          'open-dreams': 'DREAMS Project',
          'open-universal-importer': 'Import Simulation…',
          'open-remote-compute': 'Remote Cluster…',
          'export-csv': 'Export Spectrum (CSV)',
          'save-png': 'Save 3D Snapshot (PNG)',
          'open-figure-composer': 'Figure Composer…',
          'open-vo-interop': 'Send to Astronomy Tools…',
          'open-macro-recorder': 'Python & Jupyter Macro…',
          'toggle-notebook-console': 'Python Console',
          'open-project-bundler': 'Save Project Bundle…',
          'export-figure': 'Export Figure…',
          'export-session': 'Save / Load Session…',
          'copy-link': 'Copy Link',
          'open-settings': 'Settings…',
          'check-updates': 'Check for Updates…',
        };

        const fileMenu = header.el.querySelector('[data-dropdown="file"]')!;
        for (const [cmd, label] of Object.entries(expectedFileLabels)) {
          const item = fileMenu.querySelector<HTMLButtonElement>(`[data-cmd="${cmd}"]`);
          assert.ok(item, `File menu must retain [data-cmd="${cmd}"]`);
          assert.equal(item.querySelector('span')?.textContent, label, `File menu ${cmd} label`);
        }

        const viewSettings = header.el.querySelector('[data-dropdown="view"] [data-cmd="open-settings"] span');
        assert.equal(viewSettings?.textContent, 'Settings…');

        // Verify actions still fire without removing any feature
        for (const cmd of [
          'open-universal-importer',
          'open-remote-compute',
          'open-figure-composer',
          'open-vo-interop',
          'open-macro-recorder',
          'open-project-bundler',
          'export-figure',
          'export-session',
          'copy-link',
          'open-labs-hub',
        ]) {
          header.el.querySelector<HTMLButtonElement>(`[data-cmd="${cmd}"]`)?.click();
        }
        assert.deepEqual(fired, [
          'importer',
          'remote',
          'composer',
          'vo',
          'macro',
          'bundler',
          'export-figure',
          'export-session',
          'copy-link',
          'labs-hub',
        ]);
      } finally {
        header.destroy();
      }
    });
  });

  it('distinguishes Studio Workspace from Labs Hub clearly with zero forbidden separators or buzzwords', async () => {
    await withDom(({ document }) => {
      const studioMeta = WORKSPACES.find((w) => w.id === 'studio')!;
      assert.ok(studioMeta, 'studio workspace metadata must exist');
      assert.equal(studioMeta.label, 'Studio');
      assert.doesNotMatch(studioMeta.description, /Labs Hub|Dual-Engine/);

      const studio = new StudioWorkspace({ actions: {} });
      const hub = new LabsHubModal({});
      const palette = new CommandPalette(() => {});
      document.body.append(studio.el, hub.el, palette.el);

      try {
        const studioSub = studio.el.querySelector('.cgs-studio-subtitle')?.textContent ?? '';
        assert.ok(studioSub.includes('Open Labs in the top bar for standalone toolkits'));
        assert.doesNotMatch(studioSub, /simulation toolkits|dual-engine/i);

        const hubTitle = hub.el.querySelector('#labs-hub-title')?.textContent ?? '';
        assert.equal(hubTitle, 'Labs Hub');

        const paletteInput = palette.el.querySelector<HTMLInputElement>('input')!;
        paletteInput.value = 'labs hub';
        paletteInput.dispatchEvent(new Event('input', { bubbles: true }));
        const titles = Array.from(palette.el.querySelectorAll('.palette-row-title')).map((el) => el.textContent);
        assert.ok(titles.includes('Labs Hub'));
      } finally {
        studio.destroy();
        hub.destroy();
        palette.el.remove();
      }
    });
  });
});
