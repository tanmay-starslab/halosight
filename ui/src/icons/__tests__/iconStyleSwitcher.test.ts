import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  getDefaultSettings,
  getIconStyleOption,
  ICON_STYLE_OPTIONS,
  isValidIconStyle,
  sanitizeSettingsPatch,
  SETTINGS_STORAGE_KEY,
  settingsStore,
  type IconStyleId,
} from '../../state/settingsStore';
import { RENDER_GLASS_ICONS } from '../renderGlassIcons';
import { SHELL_GLASS_ICONS } from '../shellGlassIcons';

const ALL_SEVEN_ICON_STYLES: readonly IconStyleId[] = [
  'monochrome-integrated',
  'liquid-crystal',
  'obsidian-titanium',
  'tactile-3d',
  'enamel-jewel',
  'spatial-frosted',
  'satin-vibrant',
];

const uiSrc = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function withMockDomAndStorage(run: (env: {
  storage: Map<string, string>;
  fakeEl: { dataset: Record<string, string>; style: { setProperty: () => void; removeProperty: () => void } };
}) => void): void {
  const storage = new Map<string, string>();
  const fakeEl = {
    dataset: {} as Record<string, string>,
    style: {
      setProperty: () => {},
      removeProperty: () => {},
    },
  };
  const g = globalThis as unknown as Record<string, unknown>;
  const prevDoc = g.document;
  const prevStorage = g.localStorage;
  g.document = {
    documentElement: fakeEl,
    body: fakeEl,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  g.localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
  };
  try {
    settingsStore.reset();
    run({ storage, fakeEl });
  } finally {
    settingsStore.reset();
    if (prevDoc === undefined) delete g.document;
    else g.document = prevDoc;
    if (prevStorage === undefined) delete g.localStorage;
    else g.localStorage = prevStorage;
  }
}

describe('HaloSight Switchable Icon System (Monochrome Integrated Default + 6 Expressive Styles)', () => {
  it('defaults iconStyle to monochrome-integrated, validates all 7 styles, persists, and syncs documentElement.dataset.iconStyle', () => {
    assert.equal(getDefaultSettings().iconStyle, 'monochrome-integrated');
    assert.equal(ICON_STYLE_OPTIONS.length, 7);

    for (const style of ALL_SEVEN_ICON_STYLES) {
      assert.equal(isValidIconStyle(style), true, `Expected ${style} to be valid`);
      assert.equal(sanitizeSettingsPatch({ iconStyle: style }).iconStyle, style);
      assert.equal(getIconStyleOption(style).id, style);
    }

    assert.equal(isValidIconStyle('invalid-style'), false);
    assert.equal(isValidIconStyle(42), false);
    assert.equal(sanitizeSettingsPatch({ iconStyle: 'not-a-real-style' }).iconStyle, undefined);

    withMockDomAndStorage(({ storage, fakeEl }) => {
      assert.equal(settingsStore.get().iconStyle, 'monochrome-integrated');

      // Cycle through non-default styles first so every transition triggers DOM sync + persistence
      const cycleOrder: readonly IconStyleId[] = [
        'liquid-crystal',
        'obsidian-titanium',
        'tactile-3d',
        'enamel-jewel',
        'spatial-frosted',
        'satin-vibrant',
        'monochrome-integrated',
      ];
      for (const style of cycleOrder) {
        settingsStore.update({ iconStyle: style });
        assert.equal(settingsStore.get().iconStyle, style);
        assert.equal(fakeEl.dataset.iconStyle, style);
        const persisted = JSON.parse(storage.get(SETTINGS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
        assert.equal(persisted.iconStyle, style);
      }

      settingsStore.update({ iconStyle: 'enamel-jewel' });
      assert.equal(fakeEl.dataset.iconStyle, 'enamel-jewel');

      settingsStore.reset();
      assert.equal(settingsStore.get().iconStyle, 'monochrome-integrated');
      assert.equal(fakeEl.dataset.iconStyle, 'monochrome-integrated');
    });
  });

  it('places BOTH Logo Style and Icon Style at the BOTTOM of Settings -> Appearance with live 3-icon preview strips', () => {
    const modalSrc = uiSrc('components/SettingsModal.ts');

    const appearanceStart = modalSrc.indexOf('id="cgs-settings-panel-appearance"');
    const renderingStart = modalSrc.indexOf('id="cgs-settings-panel-rendering"');
    assert.ok(appearanceStart > 0 && renderingStart > appearanceStart, 'Appearance pane must precede Rendering pane');

    const appearanceSlice = modalSrc.slice(appearanceStart, renderingStart);
    const layoutIdx = appearanceSlice.indexOf('data-setting-seg="workspaceLayoutPreset"');
    const cosmeticGroupIdx = appearanceSlice.indexOf('data-slot="cosmetic-identity-group"');
    const brandLogoIdx = appearanceSlice.indexOf('data-setting-seg="brandLogo"');
    const iconStyleIdx = appearanceSlice.indexOf('data-setting-seg="iconStyle"');

    assert.equal(appearanceSlice.includes('terminal-developer-group'), false, 'Terminal has its own category');
    assert.ok(layoutIdx > 0, 'Appearance pane must contain the layout preset');
    assert.ok(cosmeticGroupIdx > layoutIdx, 'Brand & Icon Style group must appear at the bottom of Appearance');
    assert.ok(brandLogoIdx > cosmeticGroupIdx, 'Logo Style must be inside the bottom cosmetic group');
    assert.ok(iconStyleIdx > brandLogoIdx, 'Icon Style must appear alongside Logo Style at the bottom of Appearance');

    // Verify no stale top-placed brandLogo block remains before the layout group
    assert.equal(
      appearanceSlice.slice(0, layoutIdx).includes('data-setting-seg="brandLogo"'),
      false,
      'Logo Style must not appear near the top of Appearance',
    );

    // Verify live 3-icon preview strip in Icon Style picker
    assert.ok(
      appearanceSlice.includes('class="settings-icon-style-preview" data-icon-style="${opt.id}"'),
      'Icon Style tiles must render a scoped data-icon-style preview container',
    );
    assert.ok(
      appearanceSlice.includes("renderShellGlassIcon('tab-3d'") &&
        appearanceSlice.includes("renderShellGlassIcon('rail-labs'") &&
        appearanceSlice.includes("renderShellGlassIcon('status-voigt'"),
      'Icon Style picker must render a live 3-icon preview strip using real glossy SVG icons',
    );
  });

  it('enforces 100% unique icon names across distinct buttons in ScaleRail, StatusBar, RenderStudioPanel, and FitsWorkspace', () => {
    // Verify newly created bespoke icons exist in their respective packs
    assert.ok('rail-shortcuts' in SHELL_GLASS_ICONS);
    assert.ok('object-local-hdf5' in SHELL_GLASS_ICONS);
    assert.ok('status-credits' in SHELL_GLASS_ICONS);
    assert.ok('status-github' in SHELL_GLASS_ICONS);
    assert.ok('map-ifu-cube' in RENDER_GLASS_ICONS);
    assert.ok('map-open-fits' in RENDER_GLASS_ICONS);

    // ScaleRail: all 9 static activity rail icon constants must use distinct icon names
    const railSrc = uiSrc('components/ScaleRail.ts');
    const activityMatches = Array.from(
      railSrc.matchAll(/const ACTIVITY_[A-Z0-9_]+_SVG\s*=\s*renderShellGlassIcon\('([^']+)'/g),
    );
    assert.equal(activityMatches.length, 9, `Expected 9 ACTIVITY_*_SVG constants, got ${activityMatches.length}`);
    const railNames = activityMatches.map((m) => m[1]);
    assert.equal(
      new Set(railNames).size,
      railNames.length,
      `Duplicate activity rail icon names found: ${railNames.join(', ')}`,
    );
    assert.ok(railNames.includes('rail-shortcuts'), 'Activity rail Shortcuts must use bespoke rail-shortcuts icon');
    assert.ok(railSrc.includes("renderShellGlassIcon('object-local-hdf5'"), 'Local HDF5 badge must use bespoke object-local-hdf5 icon');

    // StatusBar: all static/factory SB icon helpers must use distinct icon names
    const statusSrc = uiSrc('components/StatusBar.ts');
    const sbMatches = Array.from(
      statusSrc.matchAll(/const (?:SB_[A-Z0-9_]+_ICON|renderSb[A-Za-z0-9_]+Icon)\s*=\s*(?:\(\)\s*=>\s*)?renderShellGlassIcon\('([^']+)'/g),
    );
    assert.ok(sbMatches.length >= 11, `Expected >= 11 StatusBar icon helpers, got ${sbMatches.length}`);
    const sbNames = sbMatches.map((m) => m[1]);
    assert.equal(
      new Set(sbNames).size,
      sbNames.length,
      `Duplicate StatusBar icon names found: ${sbNames.join(', ')}`,
    );
    assert.ok(sbNames.includes('status-credits'), 'StatusBar Data Credits must use bespoke status-credits icon');
    assert.ok(sbNames.includes('status-github'), 'StatusBar GitHub link must use bespoke status-github icon');

    // FitsWorkspace: must not reuse RenderStudioPanel's ctrl-volume icon
    const fitsSrc = uiSrc('components/FitsWorkspace.ts');
    assert.equal(
      fitsSrc.includes("'ctrl-volume'"),
      false,
      'FitsWorkspace IFU button must not reuse RenderStudioPanel ctrl-volume icon',
    );
    assert.ok(fitsSrc.includes("renderControlGlassIcon('map-ifu-cube'"), 'FitsWorkspace IFU must use bespoke map-ifu-cube icon');
    assert.ok(fitsSrc.includes("renderControlGlassIcon('map-open-fits'"), 'FitsWorkspace Open must use bespoke map-open-fits icon');
  });

  it('upgrades icon sizing cleanly across WorkspaceBar, ScaleRail, StatusBar, RenderStudioPanel, StudioWorkspace, and LabsHubModal', () => {
    const wsBarSrc = uiSrc('components/WorkspaceBar.ts');
    assert.ok(wsBarSrc.includes("renderShellGlassIcon(WORKSPACE_TAB_ICON[ws.id], 20"), 'Workspace tabs must be 20-22px');

    const railSrc = uiSrc('components/ScaleRail.ts');
    assert.ok(railSrc.includes("renderShellGlassIcon('rail-explore', 24)"), 'ScaleRail primary icons must be 22-24px');
    assert.ok(railSrc.includes("renderShellGlassIcon('settings-gear', 22)"), 'ScaleRail utility icons must be 22-24px');

    const statusSrc = uiSrc('components/StatusBar.ts');
    assert.ok(statusSrc.includes("renderShellGlassIcon('status-gpu', 18"), 'StatusBar icons must be 18-20px');

    const rsSrc = uiSrc('components/RenderStudioPanel.ts');
    assert.ok(rsSrc.includes('renderControlGlassIcon(def.iconName, 20)'), 'RenderStudioPanel tabs must be 20-22px');
    assert.ok(rsSrc.includes('renderControlGlassIcon(bm.icon, 20)'), 'RenderStudioPanel camera bookmarks must be 20-22px');

    const studioSrc = uiSrc('components/StudioWorkspace.ts');
    assert.ok(studioSrc.includes("getLabGlassIcon(entry.id, 40, 'studio')"), 'StudioWorkspace lab icons must be 40-44px');
    assert.ok(studioSrc.includes('getToolkitGlassIcon(entry.id, 40)'), 'StudioWorkspace toolkit icons must be 40-44px');

    const labsHubSrc = uiSrc('components/LabsHubModal.ts');
    assert.ok(labsHubSrc.includes('getToolkitGlassIcon(spec.id, 42)'), 'LabsHubModal toolkit icons must be 40-44px');
    assert.ok(labsHubSrc.includes("getLabGlassIcon(entry.id, 40, 'hub')"), 'LabsHubModal lab icons must be 40-44px');
  });

  it('defines all 7 [data-icon-style="..."] CSS themes in BOTH Dark and Light modes with isolated previews and prefers-reduced-motion compliance', () => {
    const css = uiSrc('styles/glass-icons.css');
    for (const style of ALL_SEVEN_ICON_STYLES) {
      assert.ok(
        css.includes(`[data-icon-style='${style}'] .hs-glass-icon`),
        `glass-icons.css missing dark/base rule for [data-icon-style='${style}'] .hs-glass-icon`,
      );
      assert.ok(
        css.includes(`.settings-icon-style-preview[data-icon-style='${style}'] .hs-glass-icon`),
        `glass-icons.css missing higher-specificity preview isolation rule for ${style} (dark mode)`,
      );
      assert.ok(
        css.includes(`[data-theme='light'] [data-icon-style='${style}'] .hs-glass-icon`),
        `glass-icons.css missing light-mode rule for [data-icon-style='${style}'] .hs-glass-icon`,
      );
      assert.ok(
        css.includes(`[data-theme='light'] .settings-icon-style-preview[data-icon-style='${style}'] .hs-glass-icon`),
        `glass-icons.css missing higher-specificity preview isolation rule for ${style} (light mode)`,
      );
    }
    const backdropDecls = css.match(/--hs-icon-backdrop:/g) ?? [];
    assert.ok(
      backdropDecls.length >= 16,
      `Expected --hs-icon-backdrop to be explicitly declared in base + all 7 dark/light blocks (>=16), got ${backdropDecls.length}`,
    );
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), 'glass-icons.css must honor prefers-reduced-motion');
    assert.ok(!/[\u00b7\u2022]/.test(css), 'glass-icons.css must contain zero middle dots or bullets');
  });
});
