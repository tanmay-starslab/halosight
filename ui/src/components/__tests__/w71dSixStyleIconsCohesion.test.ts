import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { getLabGlassIcon } from '../../icons/labGlassIcons';
import { RENDER_GLASS_ICONS, renderControlGlassIcon } from '../../icons/renderGlassIcons';
import { SHELL_GLASS_ICONS, renderShellGlassIcon } from '../../icons/shellGlassIcons';
import { TOOLKIT_GLASS_ICONS, getToolkitGlassIcon } from '../../icons/toolkitGlassIcons';

const COMPONENTS_DIR = resolve(process.cwd(), 'src', 'components');
const STYLES_DIR = resolve(process.cwd(), 'src', 'styles');

function readComponent(name: string): string {
  return readFileSync(resolve(COMPONENTS_DIR, name), 'utf8');
}

function readStyle(name: string): string {
  return readFileSync(resolve(STYLES_DIR, name), 'utf8');
}

describe('w71d 6-style icon system, cohesion, responsive modals, tooltips & typography', () => {
  it('UI-48C-01: all 4 glass icon packs emit hs-glass-sheen & hs-glass-rim and StudioWorkspace/tactile CSS do not clobber --hs-icon-filter', () => {
    const glassCss = readStyle('glass-icons.css');
    assert.ok(glassCss.includes('.hs-lab-glass-icon .hs-glass-sheen'));
    assert.ok(glassCss.includes('.hs-tk-glass-svg .hs-glass-sheen'));
    assert.ok(glassCss.includes('.hs-lab-glass-icon .hs-glass-rim'));
    assert.ok(glassCss.includes('.hs-tk-glass-svg .hs-glass-rim'));

    const shellSample = renderShellGlassIcon('tab-3d', 20);
    const renderSample = renderControlGlassIcon('cam-reset', 20);
    const labSample = getLabGlassIcon('voigt-lab', 28, 'test');
    const tkSample = getToolkitGlassIcon('galapy', 30);

    for (const [label, svg] of [
      ['shell', shellSample],
      ['render', renderSample],
      ['lab', labSample ?? ''],
      ['toolkit', tkSample],
    ]) {
      assert.ok(svg.includes('hs-glass-base'), `${label} icon missing .hs-glass-base`);
      assert.ok(svg.includes('hs-glass-sheen'), `${label} icon missing .hs-glass-sheen`);
      assert.ok(svg.includes('hs-glass-rim'), `${label} icon missing .hs-glass-rim`);
    }

    const studioSrc = readComponent('StudioWorkspace.ts');
    assert.doesNotMatch(
      studioSrc,
      /\.cgs-studio-card-head\s+\.hs-lab-glass-icon\s*\{[^}]*filter:/,
      'StudioWorkspace runtime style must not override --hs-icon-filter on .hs-lab-glass-icon',
    );

    const tactileCss = `${readStyle('tactile-workspaces.css')}\n${readStyle('studio-workspace.css')}`;
    assert.doesNotMatch(
      tactileCss,
      /\.cgs-studio-card-icon\.is-glass\s+\.hs-lab-glass-icon\s*\{[^}]*filter:/,
      'tactile-workspaces.css / studio-workspace.css must not override hover --hs-icon-filter cascade on .hs-lab-glass-icon',
    );
  });

  it('UI-48C-02: flush squircle geometry, >= 3:1 boundary alpha in spatial-frosted Light / satin-vibrant Dark, and selected-state cascade', () => {
    const glassCss = readStyle('glass-icons.css');
    assert.ok(glassCss.includes("[aria-selected='true'] .hs-lab-glass-icon"));
    assert.ok(glassCss.includes("[aria-selected='true'] .hs-tk-glass-svg"));
    assert.ok(glassCss.includes('rgba(15, 23, 42, 0.48)'), 'spatial-frosted Light boundary must be >= 3:1');
    assert.ok(glassCss.includes('rgba(226, 232, 240, 0.48)'), 'satin-vibrant Dark boundary must be >= 3:1');

    // Verify flush viewBox bounds (x="0" y="0") on all 4 icon packs
    assert.ok(SHELL_GLASS_ICONS['tab-3d'].includes('<rect class="hs-glass-base" x="0" y="0" width="24" height="24"'));
    assert.ok(RENDER_GLASS_ICONS['cam-reset'].includes('<rect class="hs-glass-base" x="0" y="0" width="32" height="32"'));
    assert.ok((getLabGlassIcon('voigt-lab', 28) ?? '').includes('<rect class="hs-glass-base" x="0" y="0" width="48" height="48"'));
    assert.ok(TOOLKIT_GLASS_ICONS.galapy.includes('<rect class="hs-glass-base" x="0" y="0" width="48" height="48"'));
  });

  it('UI-48C-03: primary toolbars, HUD CTAs, WorkspaceBar, and RenderStudioPanel use 6-style glass icons', () => {
    const studioSrc = readComponent('StudioWorkspace.ts');
    assert.ok(studioSrc.includes("renderShellGlassIcon('ask-ai', 15)"));
    assert.ok(studioSrc.includes("renderControlGlassIcon('map-open-fits', 15)"));
    assert.ok(studioSrc.includes("renderShellGlassIcon('star-filled', 14)"));

    const spectraSrc = readComponent('SpectraPane.ts');
    assert.ok(spectraSrc.includes("renderShellGlassIcon('tab-spectra', 14)"));
    assert.ok(spectraSrc.includes("renderControlGlassIcon('spec-lsf', 14)"));
    assert.ok(spectraSrc.includes("renderControlGlassIcon('spec-voigt', 14)"));
    assert.ok(spectraSrc.includes("renderShellGlassIcon('rail-layers', 14)"));

    const labsHubSrc = readComponent('LabsHubModal.ts');
    assert.ok(labsHubSrc.includes("renderShellGlassIcon('search-palette', 15, 'labs-hub-search-icon')"));
    assert.ok(labsHubSrc.includes("renderShellGlassIcon('action-popout', 14)"));

    const hudSrc = readComponent('ExplorerHud.ts');
    assert.ok(hudSrc.includes("renderShellGlassIcon('action-beam', 16)"));
    assert.ok(hudSrc.includes("renderShellGlassIcon('rail-explore', 16)"));
    assert.ok(hudSrc.includes("renderShellGlassIcon('action-share', 16)"));

    const wsBarSrc = readComponent('WorkspaceBar.ts');
    assert.ok(wsBarSrc.includes("renderShellGlassIcon('action-popout', 16)"));
    assert.ok(wsBarSrc.includes("renderShellGlassIcon('action-return', 16)"));

    const rsSrc = readComponent('RenderStudioPanel.ts');
    assert.ok(rsSrc.includes("resetBtn.innerHTML = renderControlGlassIcon('cam-reset', 15);"));
  });

  it('UI-48C-04: StatusBar uses distinct glass icons per control and ScaleRail uses bespoke lab/toolkit icons', () => {
    const sbSrc = readComponent('StatusBar.ts');
    assert.ok(sbSrc.includes("renderControlGlassIcon('map-pv-slit', 18, 'sb-icon')"));
    assert.ok(sbSrc.includes("renderShellGlassIcon('status-ion-wave', 18, 'sb-icon')"));
    assert.ok(sbSrc.includes("renderControlGlassIcon('spec-frame-rest', 18, 'sb-icon')"));
    assert.ok(sbSrc.includes("renderShellGlassIcon('status-csv', 18, 'sb-icon')"));

    const railSrc = readComponent('ScaleRail.ts');
    assert.ok(railSrc.includes("getLabGlassIcon(entry.id, 16, 'rail')"));
    assert.ok(railSrc.includes('getToolkitGlassIcon(entry.id, 16)'));
  });

  it('UI-48C-05: Left Activity Rail handles short viewports and StatusBar collapses Data Credits below 1120px', () => {
    const studioCss = readStyle('studio.css');
    assert.ok(studioCss.includes('overflow-y: auto;') && studioCss.includes('scrollbar-width: none;'));
    assert.ok(studioCss.includes('@media (max-height: 680px)'));
    assert.ok(studioCss.includes('@media (max-width: 1120px)'));
    assert.ok(studioCss.includes('grid-template-columns: minmax(0, 1fr) auto auto;'));

    const sbSrc = readComponent('StatusBar.ts');
    assert.ok(sbSrc.includes('<span class="sb-btn-label">Data Credits</span>'));
  });

  it('UI-48C-06: all 40 ToolkitModal components define responsive @media breakpoints', () => {
    const toolkitFiles = readdirSync(COMPONENTS_DIR).filter((f) => f.endsWith('ToolkitModal.ts'));
    assert.ok(toolkitFiles.length >= 40, `Expected at least 40 toolkit modals, found ${toolkitFiles.length}`);
    for (const file of toolkitFiles) {
      const src = readComponent(file);
      let hasMedia = src.includes('@media');
      if (!hasMedia) {
        const cssImport = src.match(/import\s+['"]\.\.\/styles\/([^'"]+\.css)['"]/);
        if (cssImport) {
          const cssSrc = readFileSync(resolve(COMPONENTS_DIR, '..', 'styles', cssImport[1]), 'utf8');
          hasMedia = cssSrc.includes('@media');
        }
      }
      assert.ok(hasMedia, `${file} is missing a responsive @media breakpoint`);
    }
  });

  it('UI-48C-07: zero raw native title= or .title = attributes remain in any *ToolkitModal.ts', () => {
    const toolkitFiles = readdirSync(COMPONENTS_DIR).filter((f) => f.endsWith('ToolkitModal.ts'));
    for (const file of toolkitFiles) {
      const lines = readComponent(file).split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (line.includes('data-tip-title')) continue;
        assert.doesNotMatch(
          line,
          /(?:^|[\s<])title=|(?:\.title\s*=)/,
          `${file}:${i + 1} has raw native title attribute/assignment: ${line.trim()}`,
        );
      }
    }
  });

  it('UI-48C-08: zero hardcoded canvas ctx.font stacks across all ToolkitModals and bespoke header glass icons in newest 7', () => {
    const toolkitFiles = readdirSync(COMPONENTS_DIR).filter((f) => f.endsWith('ToolkitModal.ts'));
    for (const file of toolkitFiles) {
      const lines = readComponent(file).split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (line.includes('ctx.font')) {
          assert.ok(
            line.includes('UI_SANS') || line.includes('UI_MONO'),
            `${file}:${i + 1} hardcodes ctx.font instead of UI_SANS/UI_MONO: ${line.trim()}`,
          );
        }
      }
    }

    const newestSeven: Array<[string, string]> = [
      ['GalapyToolkitModal.ts', 'galapy'],
      ['ThorToolkitModal.ts', 'thor'],
      ['PyigmToolkitModal.ts', 'pyigm'],
      ['HaloxToolkitModal.ts', 'halox'],
      ['GalaxToolkitModal.ts', 'galax'],
      ['MsaexpToolkitModal.ts', 'msaexp'],
      ['VoigtfitToolkitModal.ts', 'voigtfit'],
    ];
    for (const [file, slug] of newestSeven) {
      const src = readComponent(file);
      assert.ok(
        src.includes(`getToolkitGlassIcon('${slug}', 30)`),
        `${file} should render bespoke getToolkitGlassIcon('${slug}', 30) in modal header`,
      );
    }
  });
});
