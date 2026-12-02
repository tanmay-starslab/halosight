import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  SettingsStore,
  getDefaultSettings,
  isValidBackendExecutionMode,
  sanitizeBackendModeByToolkit,
  sanitizeSettingsPatch,
} from '../../state/settings';

describe('Phase A1: Scientific Backends settings state', () => {
  it('defaults backendModeByToolkit to an empty map and validates modes', () => {
    const defaults = getDefaultSettings();
    assert.deepEqual(defaults.backendModeByToolkit, {});
    assert.equal(isValidBackendExecutionMode('auto'), true);
    assert.equal(isValidBackendExecutionMode('upstream'), true);
    assert.equal(isValidBackendExecutionMode('preview'), true);
    assert.equal(isValidBackendExecutionMode('turbo'), false);
    assert.equal(isValidBackendExecutionMode(42), false);
  });

  it('sanitizes backendModeByToolkit and drops invalid keys, invalid modes, and default auto entries', () => {
    const cleaned = sanitizeBackendModeByToolkit({
      PyNeb: 'upstream',
      'trident-yt': 'preview',
      astropy: 'auto',
      '../etc/passwd': 'upstream',
      yt: 'invalid_mode',
      '': 'preview',
    });
    assert.deepEqual(cleaned, {
      pyneb: 'upstream',
      'trident-yt': 'preview',
    });

    const patch = sanitizeSettingsPatch({
      backendModeByToolkit: {
        bagpipes: 'preview',
        colossus: 'upstream',
        invalid: 'nope',
      },
    });
    assert.deepEqual(patch.backendModeByToolkit, {
      bagpipes: 'preview',
      colossus: 'upstream',
    });
  });

  it('persists, updates, exports, imports, and resets backendModeByToolkit in SettingsStore', () => {
    const store = new SettingsStore();
    assert.equal(store.getBackendMode('pyneb'), 'auto');

    store.setBackendMode('pyneb', 'upstream');
    store.setBackendMode('yt', 'preview');
    assert.equal(store.getBackendMode('pyneb'), 'upstream');
    assert.equal(store.getBackendMode('yt'), 'preview');
    assert.deepEqual(store.get().backendModeByToolkit, {
      pyneb: 'upstream',
      yt: 'preview',
    });

    // Setting back to auto removes override cleanly
    store.setBackendMode('yt', 'auto');
    assert.equal(store.getBackendMode('yt'), 'auto');
    assert.deepEqual(store.get().backendModeByToolkit, {
      pyneb: 'upstream',
    });

    const exported = store.exportJson();
    store.reset();
    assert.deepEqual(store.get().backendModeByToolkit, {});

    const imported = store.importJson(exported);
    assert.equal(imported.ok, true);
    assert.equal(store.getBackendMode('pyneb'), 'upstream');

    store.dispose();
  });
});

describe('Phase A1: SettingsModal Scientific Backends UI invariants', () => {
  const modalPath = resolve(process.cwd(), 'src/components/SettingsModal.ts');
  const modalSrc = readFileSync(modalPath, 'utf8');

  it('includes the Scientific Backends tab, API hooks, status badges, and mode toggles', () => {
    assert.match(modalSrc, /data-settings-nav="scientific_backends"/);
    assert.match(modalSrc, /id="cgs-settings-panel-scientific_backends"/);
    assert.match(modalSrc, /Scientific Backends/);
    assert.match(modalSrc, /\/api\/backends\/status/);
    assert.match(modalSrc, /\/api\/backends\/mode/);
    assert.match(modalSrc, /Native Upstream/);
    assert.match(modalSrc, /Built-in Preview/);
    assert.match(modalSrc, /Real Upstream/);
    assert.match(modalSrc, /Fast Preview/);
    assert.match(modalSrc, /data-backends-cmd-flavor="pip"/);
    assert.match(modalSrc, /data-backends-cmd-flavor="mamba"/);
    assert.match(modalSrc, /data-backends-cmd-flavor="upgrade"/);
  });

  it('enforces single unified data-tooltip (no raw title=), zero middle dots, and zero dual tooltip attributes', () => {
    const startIdx = modalSrc.indexOf('id="cgs-settings-panel-scientific_backends"');
    const endIdx = modalSrc.indexOf('<!-- 6. AI & Agent Providers -->');
    assert.ok(startIdx > 0 && endIdx > startIdx, 'Scientific Backends pane bounds not found');
    const paneHtml = modalSrc.slice(startIdx, endIdx);

    assert.equal(/\stitle=/.test(paneHtml), false, 'Must not use raw title= attributes');
    assert.equal(paneHtml.includes('\u00b7'), false, 'Must not contain middle dots');
    assert.equal(paneHtml.includes('\u2022'), false, 'Must not contain bullet characters');

    const renderStart = modalSrc.indexOf('private renderBackendsList()');
    const renderBlock = modalSrc.slice(renderStart, renderStart + 4500);
    assert.equal(/\stitle=/.test(renderBlock), false, 'renderBackendsList must not use raw title=');
    assert.equal(renderBlock.includes('\u00b7'), false, 'renderBackendsList must not contain middle dots');
    assert.equal(renderBlock.includes('\u2022'), false, 'renderBackendsList must not contain bullets');
  });

  it('resets server backend modes via POST { reset: true } and preserves catalog bulk commands', () => {
    assert.match(modalSrc, /this\.resetBackendModes\(\)/);
    assert.match(modalSrc, /JSON\.stringify\(\{ reset: true \}\)/);
    assert.match(modalSrc, /buildBulkMissingBackendsCommand/);
  });
});
