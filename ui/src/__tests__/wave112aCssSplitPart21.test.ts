// Source-level on purpose: asserts the lazy CSS split (sentinel rules moved out of eager sheets, import order in lazy components, balanced braces, no emoji), which is bundle wiring and stylesheet text with no DOM output; no covering test (e2e_hud_layout.py does not load these stylesheets; a missing rule would only show visually).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const UI_ROOT = existsSync(resolve(process.cwd(), 'src/main.ts'))
  ? process.cwd()
  : resolve(process.cwd(), 'ui');

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe('Wave 112A: CSS Split Part 21 — Lazy Workspace & LabsHub Modular Stylesheets', () => {
  const mainSrc = readUi('src/main.ts');
  const scaleRailSrc = readUi('src/components/ScaleRail.ts');
  const spectraPaneSrc = readUi('src/components/SpectraPane.ts');
  const studioWorkspaceSrc = readUi('src/components/StudioWorkspace.ts');
  const labsHubModalSrc = readUi('src/components/LabsHubModal.ts');
  const fitsWorkspaceSrc = readUi('src/components/FitsWorkspace.ts');

  const tactileWorkspacesCss = readUi('src/styles/tactile-workspaces.css');
  const homeCalmGraphiteCss = readUi('src/styles/home-calm-graphite.css');
  const pillsStarsCss = readUi('src/styles/workspace-card-pills-stars.css');
  const studioWorkspaceCss = readUi('src/styles/studio-workspace.css');
  const labsHubTactileCalmCss = readUi('src/styles/labs-hub-tactile-calm.css');
  const fitsWorkspaceTactileCss = readUi('src/styles/fits-workspace-tactile.css');

  const extractedSheets: Array<[string, string, string[]]> = [
    [
      'workspace-card-pills-stars.css',
      pillsStarsCss,
      ['.cgs-cat-pill {', '.cgs-star-btn {', '.cgs-starred-filter-pill {'],
    ],
    [
      'studio-workspace.css',
      studioWorkspaceCss,
      [
        '.cgs-studio-card-shell {',
        '.cgs-studio-card-icon.is-glass .hs-lab-glass-icon {',
        '.cgs-studio-workspace {',
        '.cgs-studio-workspace .cgs-studio-card-shell {',
      ],
    ],
    [
      'labs-hub-tactile-calm.css',
      labsHubTactileCalmCss,
      [
        '.labs-hub-card-shell {',
        '.labs-hub-provenance-pill {',
        '.labs-hub-mission-card {',
        '.labs-hub-window .labs-hub-header {',
        '.labs-hub-window .labs-hub-card-shell,',
      ],
    ],
    [
      'fits-workspace-tactile.css',
      fitsWorkspaceTactileCss,
      [
        '.cgs-fits-workspace .cgs-fits-header {',
        '.cgs-fits-axis-pills {',
        '.cgs-fits-axis-btn {',
        '.cgs-fits-workspace .cgs-fits-canvas {',
      ],
    ],
  ];

  it('extracts lazy workspace & modal blocks cleanly out of eager tactile-workspaces.css and home-calm-graphite.css', () => {
    for (const [name, cssText, sentinels] of extractedSheets) {
      const opens = (cssText.match(/\{/g) ?? []).length;
      const closes = (cssText.match(/\}/g) ?? []).length;
      assert.equal(opens, closes, `Expected balanced braces in ${name}`);
      assert.ok(
        cssText.includes('@media (prefers-reduced-motion: reduce)'),
        `Expected ${name} to preserve prefers-reduced-motion rules`,
      );
      assert.equal(
        /[\u00b7\u2022]/.test(cssText),
        false,
        `${name} must not contain middle dots or bullet characters`,
      );
      assert.equal(EMOJI_RE.test(cssText), false, `${name} must not contain emoji characters`);

      for (const sentinel of sentinels) {
        assert.ok(cssText.includes(sentinel), `Expected "${sentinel}" in ${name}`);
        assert.equal(
          tactileWorkspacesCss.includes(sentinel),
          false,
          `Expected "${sentinel}" to be removed from eager tactile-workspaces.css`,
        );
        assert.equal(
          homeCalmGraphiteCss.includes(sentinel),
          false,
          `Expected "${sentinel}" to be removed from eager home-calm-graphite.css`,
        );
      }

      assert.equal(
        mainSrc.includes(name),
        false,
        `src/main.ts must not eagerly import lazy stylesheet ${name}`,
      );
      assert.equal(
        scaleRailSrc.includes(name),
        false,
        `ScaleRail.ts must not eagerly import lazy stylesheet ${name}`,
      );
      assert.equal(
        spectraPaneSrc.includes(name),
        false,
        `SpectraPane.ts must not eagerly import lazy stylesheet ${name}`,
      );
    }
  });

  it('preserves exact cascade and specificity order in lazy StudioWorkspace, LabsHubModal, and FitsWorkspace imports', () => {
    // StudioWorkspace: tokens -> shared pills/stars -> tactile+calm StudioWorkspace
    const swCalmIdx = studioWorkspaceSrc.indexOf("import '../styles/home-calm-graphite.css';");
    const swPillsIdx = studioWorkspaceSrc.indexOf("import '../styles/workspace-card-pills-stars.css';");
    const swSheetIdx = studioWorkspaceSrc.indexOf("import '../styles/studio-workspace.css';");
    assert.ok(swCalmIdx >= 0 && swPillsIdx > swCalmIdx && swSheetIdx > swPillsIdx);

    const swTactileIdx = studioWorkspaceCss.indexOf('StudioWorkspace — Tactile Elevated Cards');
    const swGraphiteIdx = studioWorkspaceCss.indexOf('StudioWorkspace — Calm Graphite Home');
    assert.ok(
      swTactileIdx >= 0 && swGraphiteIdx > swTactileIdx,
      'studio-workspace.css must keep Tactile rules before Calm Graphite overrides',
    );

    // LabsHubModal: shared pills/stars -> tactile+calm LabsHub -> labs-hub-modal.css -> physical-intuition-strip.css
    const lhPillsIdx = labsHubModalSrc.indexOf("import '../styles/workspace-card-pills-stars.css';");
    const lhTactileCalmIdx = labsHubModalSrc.indexOf("import '../styles/labs-hub-tactile-calm.css';");
    const lhModalIdx = labsHubModalSrc.indexOf("import '../styles/labs-hub-modal.css';");
    const lhIntuitionIdx = labsHubModalSrc.indexOf("import '../styles/physical-intuition-strip.css';");
    assert.ok(
      lhPillsIdx >= 0 &&
        lhTactileCalmIdx > lhPillsIdx &&
        lhModalIdx > lhTactileCalmIdx &&
        lhIntuitionIdx > lhModalIdx,
      'LabsHubModal.ts must preserve exact stylesheet cascade order',
    );

    const lhTactileIdx = labsHubTactileCalmCss.indexOf('LabsHubModal — Tactile Elevated Cards');
    const lhGraphiteIdx = labsHubTactileCalmCss.indexOf('LabsHubModal — Calm Graphite Overview');
    assert.ok(
      lhTactileIdx >= 0 && lhGraphiteIdx > lhTactileIdx,
      'labs-hub-tactile-calm.css must keep Tactile rules before Calm Graphite overrides',
    );

    // FitsWorkspace: lazy-loaded in main.ts and directly imports fits-workspace-tactile.css
    assert.ok(
      fitsWorkspaceSrc.includes("import '../styles/fits-workspace-tactile.css';"),
      'FitsWorkspace.ts must import fits-workspace-tactile.css',
    );
    assert.match(mainSrc, /import\('\.\/components\/FitsWorkspace'\)/);
    assert.match(mainSrc, /import\('\.\/components\/StudioWorkspace'\)/);
    assert.match(mainSrc, /import\('\.\/components\/LabsHubModal'\)/);
  });

  it('retains eager shared tokens, swipe-pill track, ScaleRail hairlines, and SpectraPane controls in entry stylesheets', () => {
    assert.ok(tactileWorkspacesCss.includes('--tactile-ease:'));
    assert.ok(tactileWorkspacesCss.includes('.cgs-swipe-pills {'));
    assert.ok(tactileWorkspacesCss.includes('.spectra-toolbar .spectra-view-tabs.cgs-swipe-pills {'));
    assert.ok(homeCalmGraphiteCss.includes('--calm-hairline:'));
    assert.ok(homeCalmGraphiteCss.includes('.scale-rail .rail-active-card {'));
  });
});
