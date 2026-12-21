import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FPS_CAP_OPTIONS,
  IONIZATION_TABLE_OPTIONS,
  NO_WEBGPU_REASON,
  POWER_SAVE_REASON,
  RENDERER_OPTIONS,
  REQUIRES_TOOLTIPS_REASON,
  TOOLTIP_DEPENDENT_SETTINGS,
  activeLayoutPresetId,
  backendUpstreamState,
  cameraPresetsApply,
  controlState,
  effectiveBackendMode,
  effectiveFpsCap,
  effectiveRendererPreference,
  headerViewTooltips,
  isResearchOnlyNativeMenuAction,
  isResearchOnlyShortcut,
  isShortcutLabelResearchOnly,
  scaleHasHostHalo,
  settingsControlRules,
  shortcutLabelToKeyLike,
  terminalPresetState,
} from '../controlRules';
import {
  CGM_SHORTCUT_SCOPE,
  IN_3D_VIEW_SCOPE,
  RESEARCH_ONLY_SHORTCUT_NOTE,
  SHORTCUT_GROUPS,
  shortcutExplorerNote,
  shortcutScope,
} from '../../components/ShortcutsModal';
import { renderHelpShortcutsHtml } from '../../components/HelpModal';
import { primaryShortcutAction, type PrimaryShortcutContext, type ShortcutKeyLike } from '../shortcutKeys';
import { classifyDeviceTier, clampFpsCapToTier } from '../adaptiveFpsGovernor';

const readUi = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

type KeyChord = ShortcutKeyLike;
const chord = (key: string, over: Partial<KeyChord> = {}): KeyChord => ({
  key,
  code: over.code ?? '',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe('controlRules: Settings rule table', () => {
  it('tooltip sub-options follow tooltipsEnabled and keep a reason', () => {
    const on = settingsControlRules({ tooltipsEnabled: true, powerSaveMode: false, hasWebGpu: true });
    const off = settingsControlRules({ tooltipsEnabled: false, powerSaveMode: false, hasWebGpu: true });
    for (const key of TOOLTIP_DEPENDENT_SETTINGS) {
      assert.equal(controlState(on, key).disabled, false, key);
      assert.equal(controlState(off, key).disabled, true, key);
      assert.equal(controlState(off, key).reason, REQUIRES_TOOLTIPS_REASON);
      // a segmented option inherits its group's rule
      assert.equal(controlState(off, key, '350').disabled, true);
    }
  });

  it('Power-Save disables WebGPU, Auto and 60 FPS; WebGL2 and 30 FPS stay', () => {
    const r = settingsControlRules({ tooltipsEnabled: true, powerSaveMode: true, hasWebGpu: true });
    assert.deepEqual(controlState(r, 'rendererPreference', 'webgpu'), { disabled: true, reason: POWER_SAVE_REASON });
    assert.equal(controlState(r, 'rendererPreference', 'auto').disabled, true);
    assert.equal(controlState(r, 'rendererPreference', 'webgl2').disabled, false);
    assert.equal(controlState(r, 'fpsCap', '60').disabled, true);
    assert.equal(controlState(r, 'fpsCap', '30').disabled, false);
  });

  it('WebGPU is disabled with a reason when navigator.gpu is missing', () => {
    const r = settingsControlRules({ tooltipsEnabled: true, powerSaveMode: false, hasWebGpu: false });
    assert.deepEqual(controlState(r, 'rendererPreference', 'webgpu'), { disabled: true, reason: NO_WEBGPU_REASON });
    assert.equal(controlState(r, 'rendererPreference', 'auto').disabled, false);
  });

  it('the rule table agrees with the governor: power-save means WebGL2 at 30 fps', () => {
    for (const pref of ['auto', 'webgpu', 'webgl2'] as const) {
      const c = classifyDeviceTier({ hasWebGpu: true, rendererPreference: pref, powerSaveMode: true, fpsCap: 60 });
      assert.equal(c.backend, effectiveRendererPreference(pref, true));
    }
    assert.equal(effectiveFpsCap(60, true), 30);
    assert.equal(effectiveFpsCap(120, false), 60);
    assert.equal(effectiveFpsCap(0, false), 60);
    assert.equal(effectiveRendererPreference('cpu', false), 'webgl2');
    assert.equal(effectiveRendererPreference('webgpu', false), 'webgpu');
  });

  it('every offered FPS cap maps to a distinct governor tier and no CPU option is offered', () => {
    const tiers = FPS_CAP_OPTIONS.map((o) => clampFpsCapToTier(60, o.value));
    assert.equal(new Set(tiers).size, FPS_CAP_OPTIONS.length);
    assert.ok(!RENDERER_OPTIONS.some((o) => (o.value as string) === 'cpu'));
    const modal = readUi('components/SettingsModal.ts');
    assert.ok(!modal.includes('>Uncapped<') && !modal.includes('>120 FPS<') && !modal.includes('data-value="cpu"'));
  });

  it('ionization options name the table each one loads (registry strings from ionization.rs)', () => {
    const byValue = Object.fromEntries(IONIZATION_TABLE_OPTIONS.map((o) => [o.value, o.tip]));
    const labelByValue = Object.fromEntries(IONIZATION_TABLE_OPTIONS.map((o) => [o.value, o.label]));
    assert.equal(labelByValue.fg11, 'FG11');
    assert.equal(labelByValue.fg20, 'FG20');
    assert.equal(labelByValue.cie, 'CIE');
    assert.match(byValue.fg11, /CLOUDY c17\.03 FG11/);
    assert.match(byValue.fg20, /CLOUDY c23\.01 FG20/);
    assert.match(byValue.cie, /CLOUDY toolkit only/);
    // the SpectraPane mapping these tips describe
    const spectra = readUi('components/SpectraPane.ts');
    assert.match(spectra, /'fg20'\s*\?\s*'c23-fg20'[\s\S]{0,80}'fg11'\s*\?\s*'c17-fg11'\s*:\s*null/);
  });

  it('a layout preset is active only while its density and split still hold', () => {
    const presets = [
      { id: 'balanced', spectraSplitPct: 58, uiDensity: 'standard' },
      { id: 'compact', spectraSplitPct: 54, uiDensity: 'compact' },
    ];
    assert.equal(activeLayoutPresetId(presets, { uiDensity: 'compact', defaultSpectraSplitPct: 54 }), 'compact');
    assert.equal(activeLayoutPresetId(presets, { uiDensity: 'standard', defaultSpectraSplitPct: 54 }), '');
    assert.equal(activeLayoutPresetId(presets, { uiDensity: 'compact', defaultSpectraSplitPct: 60 }), '');
  });

  it('Real Upstream needs an installed, runnable package; highlight falls back to preview', () => {
    const missing = { installed: false, pip_package: 'voigtfit' };
    assert.deepEqual(backendUpstreamState(missing), { disabled: true, reason: 'Install voigtfit first' });
    assert.equal(backendUpstreamState({ installed: true, upstream_exec: false, pip_package: 'x' }).disabled, true);
    assert.equal(backendUpstreamState({ installed: true, pip_package: 'x' }).disabled, false);
    assert.equal(effectiveBackendMode('upstream', missing), 'preview');
    assert.equal(effectiveBackendMode('auto', missing), 'auto');
    assert.equal(effectiveBackendMode('upstream', { installed: true, pip_package: 'x' }), 'upstream');
  });

  it('terminal presets need an enabled, idle terminal', () => {
    assert.equal(terminalPresetState(false, false).disabled, true);
    assert.equal(terminalPresetState(true, true).disabled, true);
    assert.equal(terminalPresetState(true, false).disabled, false);
  });
});

describe('controlRules: scale and workspace context', () => {
  it('only CGM and ICM have a host halo', () => {
    assert.deepEqual(
      (['CGM', 'ICM', 'IGM', 'ISM'] as const).map(scaleHasHostHalo),
      [true, true, false, false],
    );
  });

  it('both Virial entry points (View menu, status bar) read the host-halo rule and ignore clicks when off', () => {
    for (const file of ['components/TopHeader.ts', 'components/StatusBar.ts']) {
      const src = readUi(file);
      assert.match(src, /scaleHasHostHalo\(/, file);
      assert.match(src, /getAttribute\('aria-disabled'\) === 'true'\) return;/, file);
    }
  });

  it('camera presets apply only while the 3D pane is on screen', () => {
    assert.equal(cameraPresetsApply('cgm', '3d'), true);
    assert.equal(cameraPresetsApply('cgm', 'split'), true);
    assert.equal(cameraPresetsApply('spectra', 'spectra'), false);
    assert.equal(cameraPresetsApply('studio', '3d'), false);
    assert.equal(cameraPresetsApply('fits', 'split'), false);
  });

  it('header Split View and Explorer say they open 3D View from 2D Maps and Studio', () => {
    assert.match(headerViewTooltips('studio').split, /Opens 3D View/);
    assert.match(headerViewTooltips('fits').explorer, /Opens 3D View/);
    assert.doesNotMatch(headerViewTooltips('cgm').split, /Opens/);
  });
});

describe('controlRules: Explorer blocks Research shortcuts', () => {
  const blocked: Array<[string, KeyChord]> = [
    ['Ctrl+J (sightline finder, layout=split leak)', chord('j', { ctrlKey: true })],
    ['Ctrl+Shift+L (Labs Hub)', chord('L', { ctrlKey: true, shiftKey: true })],
    ['Ctrl+Shift+J (notebook)', chord('J', { ctrlKey: true, shiftKey: true })],
    ['Ctrl+Shift+E (export)', chord('E', { ctrlKey: true, shiftKey: true })],
    ['Ctrl+S', chord('s', { ctrlKey: true })],
    ['Ctrl+O', chord('o', { ctrlKey: true })],
    ['Ctrl+`', chord('`', { ctrlKey: true, code: 'Backquote' })],
    ['Alt+Shift+2 (workspace)', chord('@', { altKey: true, shiftKey: true, code: 'Digit2' })],
    ['Alt+1 (layout)', chord('1', { altKey: true, code: 'Digit1' })],
    ['Alt+S (swap, mac key)', chord('ß', { altKey: true, code: 'KeyS' })],
    ['Alt+ArrowLeft', chord('ArrowLeft', { altKey: true })],
    ['Alt+2 by key only', chord('2', { altKey: true })],
    ['Alt+S by key only', chord('s', { altKey: true })],
    ['A (Ask)', chord('a')],
    ['E (export)', chord('e')],
    ['B', chord('b')],
    ['Shift+B', chord('B', { shiftKey: true })],
    ['P', chord('p')],
    ['F', chord('f')],
    ['V', chord('v')],
    ['L', chord('l')],
    ['[', chord('[')],
    [']', chord(']')],
    ['\\', chord('\\')],
    ['ArrowRight', chord('ArrowRight')],
  ];
  const allowed: Array<[string, KeyChord]> = [
    ['Shift+E', chord('E', { shiftKey: true })],
    ['?', chord('?', { shiftKey: true, code: 'Slash' })],
    ['T', chord('t')],
    ['Ctrl+K', chord('k', { ctrlKey: true })],
    ['Ctrl+,', chord(',', { ctrlKey: true, code: 'Comma' })],
    ['1', chord('1', { code: 'Digit1' })],
    ['0', chord('0', { code: 'Digit0' })],
    ['O', chord('o')],
    ['H', chord('h')],
    ['R', chord('r')],
    ['Space', chord(' ', { code: 'Space' })],
    ['Shift+2 (scale)', chord('@', { shiftKey: true, code: 'Digit2' })],
    ['Alt+B (status bar, mac key)', chord('∫', { altKey: true, code: 'KeyB' })],
    ['Escape', chord('Escape')],
    ['Ctrl+C (copy)', chord('c', { ctrlKey: true })],
    ['Ctrl+V (paste)', chord('v', { ctrlKey: true })],
    ['Ctrl+Z', chord('z', { ctrlKey: true })],
    ['x (unbound typing)', chord('x')],
  ];
  const pc: PrimaryShortcutContext = { mac: false, editable: false, cgm: true };
  // Same call sequence as handleGlobalShortcut.
  const isResearchOnly = (c: KeyChord, ctx: PrimaryShortcutContext) =>
    isResearchOnlyShortcut(c, primaryShortcutAction(c, ctx), ctx);
  for (const [name, c] of blocked) {
    it(`blocks ${name}`, () => assert.equal(isResearchOnly(c, pc), true));
  }
  for (const [name, c] of allowed) {
    it(`allows ${name}`, () => assert.equal(isResearchOnly(c, pc), false));
  }

  it('matches non-Latin layouts by physical key, as handleGlobalShortcut does', () => {
    assert.equal(isResearchOnly(chord('о', { ctrlKey: true, code: 'KeyJ' }), pc), true);
    assert.equal(isResearchOnly(chord('ф', { code: 'KeyA' }), pc), true);
    assert.equal(isResearchOnly(chord('л', { ctrlKey: true, code: 'KeyK' }), pc), false);
  });

  it('blocks [ ] \\ typed with AltGr or Option (DE / FR layouts)', () => {
    assert.equal(isResearchOnly(chord('[', { ctrlKey: true, altKey: true, code: 'Digit8' }), pc), true);
    const mac = { ...pc, mac: true };
    assert.equal(isResearchOnly(chord('[', { altKey: true, code: 'Digit5' }), mac), true);
  });

  it('macOS: Ctrl chords stay with Cocoa text editing; Cmd chords are the shortcuts', () => {
    const mac = { ...pc, mac: true };
    assert.equal(isResearchOnly(chord('b', { ctrlKey: true }), mac), false);
    assert.equal(isResearchOnly(chord('o', { ctrlKey: true }), mac), false);
    assert.equal(isResearchOnly(chord('o', { metaKey: true }), mac), true);
    assert.equal(isResearchOnly(chord('j', { metaKey: true }), mac), true);
  });

  it('text fields keep typing, AltGr characters and Option+Arrow word moves', () => {
    const ed = { ...pc, editable: true };
    assert.equal(isResearchOnly(chord('a'), ed), false);
    assert.equal(isResearchOnly(chord('[', { ctrlKey: true, altKey: true, code: 'Digit8' }), ed), false);
    assert.equal(isResearchOnly(chord('ArrowLeft', { altKey: true }), ed), false);
    // primary chords that fire in text fields are still blocked
    assert.equal(isResearchOnly(chord('o', { ctrlKey: true }), ed), true);
  });

  it('blocked Alt chords are prevented so Alt+Left does not navigate the browser back', () => {
    assert.match(readUi('main.ts'), /isResearchOnlyShortcut\(e, primaryAction, [\s\S]{0,200}if \(primaryAction \|\| e\.altKey\) e\.preventDefault\(\);/);
  });

  it('HelpModal reads SHORTCUT_GROUPS and marks tab scopes and Explorer-blocked shortcuts from isResearchOnlyShortcut', () => {
    const helpSrc = readUi('components/HelpModal.ts');
    assert.match(helpSrc, /from '\.\/ShortcutsModal'/);
    assert.ok(!helpSrc.includes('<td><kbd>Space</kbd></td>'), 'HelpModal must not duplicate the shortcut table');

    const html = renderHelpShortcutsHtml();
    assert.ok(html.includes(CGM_SHORTCUT_SCOPE));
    assert.ok(html.includes(IN_3D_VIEW_SCOPE));
    assert.ok(html.includes(RESEARCH_ONLY_SHORTCUT_NOTE));

    // Every SHORTCUT_GROUPS row appears in HelpModal with accurate scope and Explorer-blocked status.
    const rowRe = /<tr><td>[\s\S]*?<\/td><td>([\s\S]*?)<\/td><td>([\s\S]*?)<\/td><\/tr>/g;
    const rows = [...html.matchAll(rowRe)];
    const expectedItems = SHORTCUT_GROUPS.flatMap((group) => group.items.map((item) => ({ group, item })));
    assert.equal(rows.length, expectedItems.length);

    for (let i = 0; i < expectedItems.length; i++) {
      const { group, item } = expectedItems[i];
      const cells = rows[i][2];
      const scope = shortcutScope(group, item);
      const blocked = shortcutExplorerNote(group, item);
      if (scope) assert.ok(cells.includes(scope), `${item.description} missing scope ${scope}`);
      if (blocked) assert.ok(cells.includes(RESEARCH_ONLY_SHORTCUT_NOTE), `${item.description} must be marked Research-only`);
      else assert.ok(!cells.includes(RESEARCH_ONLY_SHORTCUT_NOTE), `${item.description} must not be marked Research-only`);
    }

    // Spot-check key Explorer-blocked vs Explorer-safe labels against shortcutLabelToKeyLike.
    assert.equal(isShortcutLabelResearchOnly('Mod+J'), true);
    assert.equal(isShortcutLabelResearchOnly('A'), true);
    assert.equal(isShortcutLabelResearchOnly('Alt+1'), true);
    assert.equal(isShortcutLabelResearchOnly('Mod+K'), false);
    assert.equal(isShortcutLabelResearchOnly('Shift+E'), false);
    assert.equal(isShortcutLabelResearchOnly('Alt+B'), false);
    assert.equal(shortcutLabelToKeyLike('Click Ion'), null);
  });

  it('the guard runs before every shortcut branch in handleGlobalShortcut', () => {
    const main = readUi('main.ts');
    const guard = main.indexOf('isResearchOnlyShortcut(e, primaryAction,');
    assert.ok(guard > 0, 'main.ts must call isResearchOnlyShortcut');
    const first = main.indexOf('switch (primaryAction) {');
    assert.ok(first > 0 && guard < first, 'guard must precede the primary shortcut switch');
  });
});

describe('controlRules: toolkit pop-out window', () => {
  it('popOutToolkit refuses to duplicate the window it runs in', () => {
    const main = readUi('main.ts');
    assert.match(main, /popOutToolkit = \(toolkitId: string\) => \{[\s\S]{0,200}dataset\.toolkit === canonicalId[\s\S]{0,60}return;/);
  });

  it('every toolkit Pop Out button carries a hook hidden by the pop-out CSS rule', async () => {
    const { readdirSync } = await import('node:fs');
    const css = readUi('styles/studio.css');
    const rule = css.slice(css.indexOf(':root[data-toolkit] :is('));
    const block = rule.slice(0, rule.indexOf('{'));
    const attrHooks = [
      ["data-action=\"popout\"", "[data-action='popout']"],
      ["data-act=\"popout\"", "[data-act='popout']"],
      ["data-swt-action=\"popout\"", "[data-swt-action='popout']"],
    ];
    const dir = resolve(process.cwd(), 'src/components');
    const files = readdirSync(dir).filter((f) => f.endsWith('ToolkitModal.ts'));
    assert.ok(files.length > 30);
    const missing: string[] = [];
    for (const f of files) {
      const src = readFileSync(resolve(dir, f), 'utf8');
      for (const m of src.matchAll(/<button\b[^>]*>/g)) {
        const tag = m[0];
        const after = src.slice((m.index ?? 0) + tag.length, (m.index ?? 0) + tag.length + 120);
        const isPopout = /popout/i.test(tag) || /^\s*(\$\{[^}]*\}\s*)?Pop[ -]?[Oo]ut/.test(after);
        if (!isPopout || tag.includes('popout-toggle-theme')) continue;
        const covered =
          attrHooks.some(([attr, sel]) => tag.includes(attr) && block.includes(sel)) ||
          (/id="[^"]*-tk-popout"/.test(tag) && block.includes("[id$='-tk-popout']")) ||
          (/id="[^"]*-popout-btn"/.test(tag) && block.includes("[id$='-popout-btn']")) ||
          (/class="[^"]*popout-btn/.test(tag) && block.includes("[class*='popout-btn']")) ||
          (/class="[^"]*btn-popout/.test(tag) && block.includes("[class*='btn-popout']")) ||
          [...tag.matchAll(/\b(data-[a-z]+-popout)\b/g)].some((d) => block.includes(`[${d[1]}]`));
        if (!covered) missing.push(`${f}: ${tag.slice(0, 120)}`);
      }
    }
    assert.deepEqual(missing, []);
  });
});

describe('controlRules: command palette context table', () => {
  it('every PALETTE_ITEM_CONTEXT title names a real palette item, and Explorer is not called Guided', () => {
    const src = readUi('components/CommandPalette.ts');
    const table = src.slice(src.indexOf('const PALETTE_ITEM_CONTEXT'), src.indexOf('};', src.indexOf('const PALETTE_ITEM_CONTEXT')));
    const titles = [...table.matchAll(/^\s{2}'([^']+)':/gm)].map((m) => m[1]);
    assert.ok(titles.length >= 10);
    for (const t of titles) {
      const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(src, new RegExp(`'Actions',\\s*'${escaped}',`), `missing palette item: ${t}`);
    }
    assert.ok(!src.includes('Guided 3D Discovery'));
    // both run sites go through runItem (switch to Research for non-Explorer items)
    assert.equal((src.match(/item\.run\(\)/g) ?? []).length, 1, 'only runItem may call item.run()');
  });
});

describe('controlRules: native OS menu Explorer-mode guard', () => {
  it('blocks Research-only native menu actions in Explorer mode and allows Explorer-safe ones', () => {
    for (const id of [
      'menu:open-hdf5',
      'menu:export-figure',
      'menu:session',
      'menu:layout-split',
      'menu:layout-3d',
      'menu:layout-spectra',
      'menu:tab-analysis',
    ]) {
      assert.equal(isResearchOnlyNativeMenuAction(id), true, `${id} must be blocked in Explorer`);
    }
    for (const id of [
      'menu:toggle-theme',
      'menu:toggle-perf-hud',
      'menu:scale-ism',
      'menu:scale-cgm',
      'menu:scale-icm',
      'menu:scale-igm',
      'menu:docs',
      'menu:help',
      'menu:updater',
    ]) {
      assert.equal(isResearchOnlyNativeMenuAction(id), false, `${id} must stay allowed in Explorer`);
    }
  });

  it('handleNativeMenuAction enforces isResearchOnlyNativeMenuAction before dispatching', () => {
    const main = readUi('main.ts');
    const handlerStart = main.indexOf('const handleNativeMenuAction = (actionId: string) => {');
    assert.ok(handlerStart > 0, 'handleNativeMenuAction must exist in ui/src/main.ts');
    const snippet = main.slice(handlerStart, handlerStart + 450);
    const guardIdx = snippet.indexOf('isResearchOnlyNativeMenuAction(actionId)');
    const switchIdx = snippet.indexOf('switch (actionId)');
    assert.ok(guardIdx > 0 && switchIdx > 0 && guardIdx < switchIdx);
  });
});

describe('controlRules hardening: null/unknown keys, prototype safety, and corrupt inputs', () => {
  it('controlState ignores prototype-chain keys, inherited rules, and corrupt entries', () => {
    const inherited = Object.create({
      myToggle: { disabled: true, reason: 'inherited' },
    }) as Record<string, { disabled: boolean; reason: string }>;

    assert.deepEqual(controlState(inherited, 'myToggle'), { disabled: false, reason: '' });
    assert.deepEqual(controlState({}, 'constructor'), { disabled: false, reason: '' });
    assert.deepEqual(controlState({}, 'toString'), { disabled: false, reason: '' });
    assert.deepEqual(controlState({}, '__proto__'), { disabled: false, reason: '' });
    assert.deepEqual(controlState({}, 'hasOwnProperty', 'foo'), { disabled: false, reason: '' });
    assert.deepEqual(controlState(null as never, 'tooltipDelayMs'), { disabled: false, reason: '' });
    assert.deepEqual(controlState([] as never, '0'), { disabled: false, reason: '' });
    assert.deepEqual(controlState({ bad: { disabled: 'yes', reason: 123 } } as never, 'bad'), {
      disabled: false,
      reason: '',
    });
    assert.deepEqual(controlState({ onlyBool: { disabled: true, reason: 42 } } as never, 'onlyBool'), {
      disabled: true,
      reason: '',
    });
    assert.deepEqual(controlState({ s: { disabled: true, reason: 'base' }, 's:null': { disabled: false, reason: '' } }, 's', null as never), {
      disabled: true,
      reason: 'base',
    });

    // Returned fallback ENABLED singleton is frozen against accidental mutation.
    const fallback = controlState({}, 'missing');
    assert.equal(Object.isFrozen(fallback), true);
  });

  it('settingsControlRules, effectiveRendererPreference, and effectiveFpsCap default safely on corrupt inputs', () => {
    const corrupt = settingsControlRules(null as never);
    assert.equal(controlState(corrupt, 'tooltipDelayMs').disabled, true);
    assert.equal(controlState(corrupt, 'rendererPreference', 'webgpu').reason, NO_WEBGPU_REASON);
    assert.equal(controlState(corrupt, 'fpsCap', '60').disabled, false);

    // Truthy non-boolean strings must not act as true.
    const stringFlags = settingsControlRules({
      tooltipsEnabled: 'false' as never,
      powerSaveMode: 'false' as never,
      hasWebGpu: 'yes' as never,
    });
    assert.equal(controlState(stringFlags, 'tooltipDelayMs').disabled, true);
    assert.equal(controlState(stringFlags, 'rendererPreference', 'webgpu').reason, NO_WEBGPU_REASON);
    assert.equal(controlState(stringFlags, 'fpsCap', '60').disabled, false);

    assert.equal(effectiveRendererPreference('unknown', false), 'auto');
    assert.equal(effectiveRendererPreference('__proto__', false), 'auto');
    assert.equal(effectiveRendererPreference(null as never, false), 'auto');
    assert.equal(effectiveRendererPreference('webgpu', 'true' as never), 'webgpu');
    assert.equal(effectiveFpsCap(Number.NaN, false), 60);
    assert.equal(effectiveFpsCap(Number.POSITIVE_INFINITY, false), 60);
    assert.equal(effectiveFpsCap(30, 'true' as never), 30);
  });

  it('activeLayoutPresetId, backendUpstreamState, effectiveBackendMode, and terminalPresetState handle corrupt inputs', () => {
    assert.equal(activeLayoutPresetId(null as never, { uiDensity: 'compact', defaultSpectraSplitPct: 54 }), '');
    assert.equal(activeLayoutPresetId([{ id: 'p', uiDensity: 'compact', spectraSplitPct: 54 }], null as never), '');
    assert.equal(
      activeLayoutPresetId(
        [null as never, { id: 123 as never, uiDensity: 'compact', spectraSplitPct: 54 }],
        { uiDensity: 'compact', defaultSpectraSplitPct: 54 },
      ),
      '',
    );
    assert.equal(
      activeLayoutPresetId(
        [{ id: 'p', uiDensity: 'compact', spectraSplitPct: 54 }],
        { uiDensity: 'compact', defaultSpectraSplitPct: Number.NaN },
      ),
      '',
    );

    assert.equal(backendUpstreamState(null as never).disabled, true);
    assert.deepEqual(backendUpstreamState({ installed: 'true' as never, pip_package: '' }), {
      disabled: true,
      reason: 'Install the required package first',
    });
    assert.equal(effectiveBackendMode('upstream', null as never), 'preview');
    assert.equal(effectiveBackendMode('' as never, { installed: true, pip_package: 'x' }), 'preview');
    assert.equal(effectiveBackendMode(null as never, { installed: true, pip_package: 'x' }), 'preview');

    assert.equal(terminalPresetState('true' as never, false).disabled, true);
    assert.equal(terminalPresetState(true, true).disabled, true);
    assert.equal(terminalPresetState(true, false).disabled, false);
  });

  it('scale/workspace/shortcut/native-menu helpers stay safe for null, unknown, and prototype keys', () => {
    assert.equal(scaleHasHostHalo('__proto__' as never), false);
    assert.equal(scaleHasHostHalo(null as never), false);
    assert.equal(cameraPresetsApply('cgm', null as never), false);
    assert.equal(cameraPresetsApply(null as never, '3d'), false);

    assert.equal(shortcutLabelToKeyLike(''), null);
    assert.equal(shortcutLabelToKeyLike('   '), null);
    assert.equal(shortcutLabelToKeyLike(null as never), null);
    assert.deepEqual(shortcutLabelToKeyLike('toString'), {
      key: 'toString',
      code: '',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    });
    assert.deepEqual(shortcutLabelToKeyLike('__proto__'), {
      key: '__proto__',
      code: '',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    });
    assert.equal(isShortcutLabelResearchOnly('constructor'), false);
    assert.equal(isResearchOnlyShortcut(null as never, null, { mac: false, editable: false }), false);
    assert.equal(
      isResearchOnlyShortcut(chord('a'), null, null as never),
      true,
    );
    assert.equal(
      isResearchOnlyShortcut(chord('k'), '__proto__' as never, { mac: false, editable: false }),
      true,
    );
    assert.equal(isResearchOnlyNativeMenuAction('__proto__'), false);
    assert.equal(isResearchOnlyNativeMenuAction('toString'), false);
    assert.equal(isResearchOnlyNativeMenuAction(null as never), false);
  });
});
