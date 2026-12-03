import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderShellGlassIcon } from '../../icons/shellGlassIcons';
import { UI_MATH_SERIF, UI_MONO, UI_SANS } from '../../utils/typography';

const COMPONENTS_DIR = resolve(process.cwd(), 'src', 'components');
const STUDIO_CSS_PATH = resolve(process.cwd(), 'src', 'styles', 'studio.css');

function readComponent(name: string): string {
  return readFileSync(resolve(COMPONENTS_DIR, name), 'utf8');
}

describe('w70b post-revamp glass icons, typography, and surface cohesion', () => {
  it('UI-46C-01: SettingsModal uses Prismatic-Glass icons and removes double-framed header box', () => {
    const src = readComponent('SettingsModal.ts');
    const css = readFileSync(resolve(process.cwd(), 'src', 'styles', 'settings-modal.css'), 'utf8');

    assert.ok(src.includes("import { renderShellGlassIcon } from '../icons/shellGlassIcons';"));
    assert.ok(src.includes("renderShellGlassIcon('settings-gear'"));
    assert.ok(src.includes("renderShellGlassIcon('search-palette'"));
    assert.ok(src.includes("renderShellGlassIcon('theme-light'"));
    assert.ok(src.includes("renderShellGlassIcon('rail-render3d'"));
    assert.ok(src.includes("renderShellGlassIcon('tab-spectra'"));
    assert.ok(src.includes("renderShellGlassIcon('status-gpu'"));
    assert.ok(src.includes("renderShellGlassIcon('ask-ai'"));
    assert.ok(src.includes("renderShellGlassIcon('shortcuts-keys'"));

    const headerIconRule = css.match(/\.settings-header-icon\s*\{[^}]*\}/)?.[0] ?? '';
    assert.ok(headerIconRule.length > 0, 'Expected .settings-header-icon rule in studio.css');
    assert.ok(!headerIconRule.includes('border:'), '.settings-header-icon should not double-frame with border');
    assert.ok(!headerIconRule.includes('background:'), '.settings-header-icon should not double-frame with background');
  });

  it('UI-46C-02: AskChatDrawer and CommandPalette use Prismatic-Glass triggers', () => {
    const askSrc = readComponent('AskChatDrawer.ts');
    const paletteSrc = readComponent('CommandPalette.ts');

    assert.ok(askSrc.includes("renderShellGlassIcon('ask-ai', 22)"));
    const badgeRule = askSrc.match(/\.ask-drawer-badge-icon\s*\{[^}]*\}/)?.[0] ?? '';
    assert.ok(badgeRule.length > 0, 'Expected .ask-drawer-badge-icon rule');
    assert.ok(!badgeRule.includes('border:'), '.ask-drawer-badge-icon should not double-frame with border');
    assert.ok(!badgeRule.includes('background:'), '.ask-drawer-badge-icon should not double-frame with background');

    assert.ok(paletteSrc.includes("renderShellGlassIcon('search-palette', 18, 'palette-search-icon')"));
    assert.ok(!paletteSrc.includes("iconSvg('search'"));
  });

  it('UI-46C-03: Hdf5Modal, ProjectBundleModal, and ExportModal use Prismatic-Glass icons and unified headers', () => {
    const hdf5Src = readComponent('Hdf5Modal.ts');
    const pbSrc = readComponent('ProjectBundleModal.ts');
    const exportSrc = readComponent('ExportModal.ts');

    assert.ok(hdf5Src.includes("renderShellGlassIcon('status-fits', 15)"));
    assert.ok(hdf5Src.includes("renderShellGlassIcon('status-sync', 15)"));
    assert.ok(hdf5Src.includes("renderShellGlassIcon('rail-layers', 15)"));

    assert.ok(pbSrc.includes("renderShellGlassIcon('rail-layers', 24)"));
    assert.ok(!pbSrc.includes("iconSvg('folder-layers'"));

    assert.ok(exportSrc.includes("renderShellGlassIcon('status-png', 22)"));
    assert.ok(exportSrc.includes("renderShellGlassIcon('status-sync', 14)"));
    assert.ok(!exportSrc.includes("iconSvg('refresh'"));
  });

  it('UI-46C-04: RenderStudioPanel and Viewport3D use CSS font tokens instead of hardcoded stacks', () => {
    const rsSrc = readComponent('RenderStudioPanel.ts');
    const vpSrc = readComponent('Viewport3D.ts');

    assert.ok(rsSrc.includes('font-family: var(--font-sans);'));
    assert.ok(rsSrc.includes('font-family: var(--font-mono);'));
    assert.doesNotMatch(rsSrc, /font-family:\s*-apple-system/);
    assert.doesNotMatch(rsSrc, /font-family:\s*ui-monospace/);

    assert.ok(vpSrc.includes('font-family: var(--font-sans);'));
    assert.doesNotMatch(vpSrc, /font-family:\s*-apple-system/);
  });

  it('UI-46C-05: Canonical typography stacks prepend Plus Jakarta Sans and JetBrains Mono with no stale local constants', () => {
    assert.ok(UI_SANS.startsWith("'Plus Jakarta Sans'"));
    assert.ok(UI_MONO.startsWith("'JetBrains Mono'"));
    assert.ok(UI_MATH_SERIF.startsWith("'STIX Two Math'"));

    const componentFiles = readdirSync(COMPONENTS_DIR).filter((f) => f.endsWith('.ts'));

    for (const file of componentFiles) {
      const src = readComponent(file);
      assert.doesNotMatch(src, /^const UI_SANS\s*=/m, `${file} should import UI_SANS instead of redefining it`);
      assert.doesNotMatch(src, /^const UI_MONO\s*=/m, `${file} should import UI_MONO instead of redefining it`);
      assert.doesNotMatch(src, /font-family:\s*ui-monospace/, `${file} should not hardcode ui-monospace font-family`);
    }

    const css = readFileSync(STUDIO_CSS_PATH, 'utf8');
    assert.doesNotMatch(css, /font-family:\s*ui-monospace/);
    assert.doesNotMatch(css, /font-family:\s*'STIX Two Math'/);
  });

  it('UI-46C-06: ProjectBundleModal uses shared frosted-glass shell tokens instead of cool-slate Light overrides', () => {
    const pbCss = readFileSync(resolve(process.cwd(), 'src', 'styles', 'project-bundle-modal.css'), 'utf8');
    const cardRule = pbCss.match(/\.pb-card\s*\{[^}]*\}/)?.[0] ?? '';
    const headerRule = pbCss.match(/\.pb-header\s*\{[^}]*\}/)?.[0] ?? '';

    assert.ok(cardRule.includes('background: var(--bg-glass-strong);'));
    assert.ok(cardRule.includes('backdrop-filter: var(--glass-blur);'));
    assert.ok(cardRule.includes('border: 1px solid var(--border-strong);'));
    assert.ok(cardRule.includes('box-shadow: var(--shadow-modal), var(--glass-specular);'));
    assert.ok(cardRule.includes('color: var(--text-primary);'));

    assert.ok(headerRule.includes('background: var(--bg-chrome);'));
    assert.ok(headerRule.includes('border-bottom: 1px solid var(--border-hairline);'));

    assert.doesNotMatch(pbCss, /\[data-theme='light'\]\s*\.pb-card\s*\{/);
    assert.doesNotMatch(pbCss, /\[data-theme='light'\]\s*\.pb-header\s*\{/);
    assert.ok(!cardRule.includes('#f8fafc'));
    assert.ok(!headerRule.includes('#f1f5f9'));
  });

  it('UI-46C-07: BackgroundActivityDrawer and TerminalDrawer share frosted-glass tokens and --z-drawer layering', () => {
    const bgSrc = readComponent('BackgroundActivityDrawer.ts');
    const css = readFileSync(resolve(process.cwd(), 'src', 'styles', 'terminal-drawer.css'), 'utf8');

    const bgRule = bgSrc.match(/\.bg-activity-drawer\s*\{[^}]*\}/)?.[0] ?? '';
    assert.ok(bgRule.includes('background: var(--bg-glass-strong);'));
    assert.ok(bgRule.includes('backdrop-filter: var(--glass-blur);'));
    assert.ok(bgRule.includes('border-radius: 14px;'));
    assert.ok(bgRule.includes('box-shadow: var(--shadow-float), var(--glass-specular);'));
    assert.ok(bgRule.includes('z-index: calc(var(--z-drawer) - 1);'));

    const termRule = css.match(/\.terminal-drawer\s*\{[^}]*\}/)?.[0] ?? '';
    assert.ok(termRule.includes('background: var(--bg-glass-strong);'));
    assert.ok(termRule.includes('backdrop-filter: var(--glass-blur);'));
    assert.ok(termRule.includes('border-radius: 14px;'));
    assert.ok(termRule.includes('box-shadow: var(--shadow-float), var(--glass-specular);'));
    assert.ok(termRule.includes('z-index: var(--z-drawer);'));
  });

  it('UI-46C-08: RenderStudioPanel toggle pill and star actions use Prismatic-Glass icons and CSS tokens', () => {
    const rsSrc = readComponent('RenderStudioPanel.ts');

    assert.ok(rsSrc.includes("renderShellGlassIcon('rail-render3d', 16)"));
    assert.ok(rsSrc.includes("renderShellGlassIcon('star-pin', 15)"));
    assert.ok(rsSrc.includes("renderShellGlassIcon('star-filled', 14)"));

    const toggleRule = rsSrc.match(/\.cgs-rs-toggle\s*\{[^}]*\}/)?.[0] ?? '';
    const panelRule = rsSrc.match(/\.cgs-rs-panel\s*\{[^}]*\}/)?.[0] ?? '';
    assert.ok(toggleRule.includes('background: var(--bg-glass-strong);'));
    assert.ok(toggleRule.includes('backdrop-filter: var(--glass-blur);'));
    assert.ok(toggleRule.includes('color: var(--text-primary);'));

    assert.ok(panelRule.includes('background: var(--bg-glass-strong);'));
    assert.ok(panelRule.includes('backdrop-filter: var(--glass-blur);'));
    assert.ok(panelRule.includes('color: var(--text-primary);'));
  });

  it('renders globally unique SVG <defs> IDs across repeated mounts of the same shell glass icon', () => {
    const first = renderShellGlassIcon('ask-ai', 22);
    const second = renderShellGlassIcon('ask-ai', 22);
    const ids1 = [...first.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const ids2 = [...second.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(ids1.length > 0);
    assert.equal(ids2.length, ids1.length);
    const overlap = ids1.filter((id) => ids2.includes(id));
    assert.deepEqual(overlap, []);
  });
});
