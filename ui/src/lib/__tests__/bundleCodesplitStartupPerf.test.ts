import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CATALOG_OBJECTS,
  CATALOG_TOTAL_COUNT,
  NATIVE_BENCHMARK_CLUSTER,
  NATIVE_BENCHMARK_GALAXY,
  ensureFullCatalogLoaded,
  findCatalogObjectAsync,
  isFullCatalogLoaded,
  subscribeCatalogLoaded,
} from '../../data/catalog';
import { BUILTIN_TOOLKIT_IDS, TOOLKIT_REGISTRY_COUNT, normalizeToolkitId } from '../toolkitIds';
import { getToolkitRegistry } from '../toolkitRegistry';
import { DEFAULT_SHORTCUT_ENTRIES, LABS_HUB_COUNT, LABS_HUB_IDS } from '../../data/defaultShortcuts';
import { LABS_HUB_CATALOG } from '../../data/labsHubCatalog';
import { hashSeed } from '../../utils/sharedHelpers';
import { CORE_CONTROL_GLASS_ICONS } from '../../icons/coreControlIcons';
import { RENDER_GLASS_ICONS } from '../../icons/renderGlassIcons';

const UI_ROOT = process.cwd();

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

describe('w69a UI bundle code-splitting & startup performance', () => {
  it('seeds catalog.ts with benchmark objects at boot and lazily hydrates all 901 objects on demand', async () => {
    const catalogSrc = readUi('src/data/catalog.ts');
    assert.ok(
      !/^\s*import\s+[^;]*catalog_901\.json/m.test(catalogSrc),
      'catalog.ts must not statically import catalog_901.json',
    );
    assert.match(
      catalogSrc,
      /import\(\s*['"]\.\/catalog_901\.json['"]\s*\)/,
      'catalog.ts must dynamically import catalog_901.json',
    );

    assert.equal(NATIVE_BENCHMARK_GALAXY.id, 'cgm-488530');
    assert.equal(NATIVE_BENCHMARK_CLUSTER.id, 'icm-tngc_h14258311');

    if (!isFullCatalogLoaded()) {
      assert.ok(
        CATALOG_OBJECTS.length < 32,
        `expected compact initial seed (<32 objects), got ${CATALOG_OBJECTS.length}`,
      );
      const scales = new Set(CATALOG_OBJECTS.map((o) => o.scale));
      assert.deepEqual(
        [...scales].sort(),
        ['CGM', 'ICM', 'IGM', 'ISM'],
        'seed catalog must cover all 4 physical scales',
      );
    }

    let notifiedCount = 0;
    const unsub = subscribeCatalogLoaded((objs) => {
      notifiedCount = objs.length;
    });

    const full = await ensureFullCatalogLoaded();
    unsub();

    assert.equal(isFullCatalogLoaded(), true);
    assert.equal(full, CATALOG_OBJECTS, 'hydration must preserve CATALOG_OBJECTS array reference');
    assert.equal(CATALOG_OBJECTS.length, CATALOG_TOTAL_COUNT);
    assert.equal(notifiedCount, CATALOG_TOTAL_COUNT);

    const found = await findCatalogObjectAsync((o) => o.id === 'cgm-488530');
    assert.ok(found && found.id === 'cgm-488530');
  });

  it('lazy-loads AnalysisView and tngSpectraClient in SpectraPane and gates initial castRay()', () => {
    const spectraSrc = readUi('src/components/SpectraPane.ts');
    assert.ok(
      !/^\s*import\s+\{[^}]*\bAnalysisView\b[^}]*\}\s+from\s+['"]\.\/AnalysisView['"]/m.test(
        spectraSrc,
      ),
      'SpectraPane.ts must not statically value-import AnalysisView',
    );
    assert.match(
      spectraSrc,
      /import\(\s*['"]\.\/AnalysisView['"]\s*\)/,
      'SpectraPane.ts must dynamically import AnalysisView on demand',
    );
    assert.ok(
      !/^\s*import\s+\{[^}]*salsaPayloadToIonSpectra[^}]*\}\s+from\s+['"]\.\.\/lib\/tngSpectraClient['"]/m.test(
        spectraSrc,
      ),
      'SpectraPane.ts must not statically value-import tngSpectraClient',
    );
    assert.match(
      spectraSrc,
      /import\(\s*['"]\.\.\/lib\/tngSpectraClient['"]\s*\)/,
      'SpectraPane.ts must dynamically import tngSpectraClient',
    );
    assert.match(
      spectraSrc,
      /deferInitialCast\?:\s*boolean/,
      'SpectraPaneOptions must support deferInitialCast',
    );
    assert.match(
      spectraSrc,
      /setPaneVisible\(visible:\s*boolean\):\s*void/,
      'SpectraPane must expose setPaneVisible() to trigger deferred cast when shown',
    );
  });

  it('keeps hidden workspaces, overlays, and registries dynamically code-split out of main.ts', () => {
    const mainSrc = readUi('src/main.ts');
    const forbiddenStaticValueImports = [
      './components/FitsWorkspace',
      './components/StudioWorkspace',
      './components/LabsHubModal',
      './components/ToolkitPopoutView',
      './lib/toolkitRegistry',
      './components/CommandPalette',
      './components/RoiBundlePanel',
      './components/ShortcutsModal',
      './components/BackgroundActivityDrawer',
      './data/literatureRegistry',
      './components/WorkflowStepper',
      './state/workflowEngine',
    ];
    for (const modPath of forbiddenStaticValueImports) {
      const escaped = modPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const staticValueRe = new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*['"]${escaped}['"]`, 'm');
      assert.ok(
        !staticValueRe.test(mainSrc),
        `main.ts must not statically value-import ${modPath}`,
      );
      const dynamicRe = new RegExp(`import\\(\\s*['"]${escaped}['"]\\s*\\)`);
      assert.ok(
        dynamicRe.test(mainSrc),
        `main.ts must dynamically import ${modPath}`,
      );
    }
  });

  it('normalizes all built-in toolkit IDs and aliases via lightweight toolkitIds.ts', () => {
    assert.equal(BUILTIN_TOOLKIT_IDS.length, 47);
    for (const id of BUILTIN_TOOLKIT_IDS) {
      assert.equal(normalizeToolkitId(id), id);
    }
    assert.equal(normalizeToolkitId('cloudy-studio'), 'cloudy');
    assert.equal(normalizeToolkitId('trident-yt'), 'trident-yt');
    assert.equal(normalizeToolkitId('trident'), 'trident-yt');
    assert.equal(normalizeToolkitId('radmc3d'), 'skirt');
    assert.equal(normalizeToolkitId('nonexistent-toolkit-xyz'), null);

    const routerSrc = readUi('src/state/workspaceRouter.ts');
    assert.ok(
      !routerSrc.includes("from '../lib/toolkitRegistry'"),
      'workspaceRouter.ts must import normalizeToolkitId from toolkitIds, not toolkitRegistry',
    );
  });

  it('provides deterministic FNV-1a hashSeed and removes dead three manualChunk / runtime dep', () => {
    assert.equal(hashSeed('cgm-488530'), hashSeed('cgm-488530'));
    assert.notEqual(hashSeed('cgm-488530'), hashSeed('cgm-488531'));
    assert.equal(hashSeed('') >>> 0, 2166136261);

    const viteCfg = readUi('vite.config.ts');
    assert.ok(
      !viteCfg.includes("three: ['three']"),
      'vite.config.ts must not keep dead three manualChunk',
    );
    assert.match(viteCfg, /catalog_901\.json/);

    const pkg = JSON.parse(readUi('package.json')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    assert.equal(
      pkg.dependencies?.three,
      undefined,
      'three must not be listed in runtime dependencies',
    );
  });

  it('reconciles persisted/hash non-seed objects after catalog hydration, opens toolkit popouts synchronously, and triggers deferred cast on layout/mode change', () => {
    const storeSrc = readUi('src/state/store.ts');
    assert.match(
      storeSrc,
      /schedulePendingCatalogReconcile/,
      'store.ts must reconcile non-seed persisted/hash object IDs after catalog hydration',
    );
    assert.match(
      storeSrc,
      /ensureFullCatalogLoaded\(\)/,
      'store.ts must hydrate the full catalog when a persisted/hash object ID misses the seed',
    );

    const mainSrc = readUi('src/main.ts');
    const popoutBlock = mainSrc.match(/popOutToolkit\s*=\s*\(toolkitId:\s*string\)\s*=>\s*\{[\s\S]*?\n\s*\};/);
    assert.ok(popoutBlock, 'main.ts must define popOutToolkit handler');
    assert.ok(
      !popoutBlock[0].includes("import('./lib/toolkitRegistry')"),
      'popOutToolkit must open the popup synchronously without awaiting toolkitRegistry chunk',
    );
    assert.match(
      popoutBlock[0],
      /workspaceRouter\.popOutToolkit\(/,
      'popOutToolkit must call workspaceRouter.popOutToolkit synchronously',
    );

    const spectraSrc = readUi('src/components/SpectraPane.ts');
    assert.match(
      spectraSrc,
      /const workspaceVisible = !opts\?\.deferInitialCast;[\s\S]*?this\.paneVisible = workspaceVisible;/,
      'SpectraPane must initialize paneVisible from workspace visibility alone so leaving 3D/Explorer triggers deferred cast',
    );
  });

  it('w74f keeps toolkitRegistry, labsHubCatalog, FloatingWindowManager, RenderStudioPanel, fileDropRouter, and lazy glass icons out of entry', () => {
    // Parity between lightweight metadata modules and full lazy registries
    assert.equal(
      TOOLKIT_REGISTRY_COUNT,
      getToolkitRegistry().length,
      'TOOLKIT_REGISTRY_COUNT must stay in sync with getToolkitRegistry().length',
    );
    assert.equal(
      LABS_HUB_COUNT,
      LABS_HUB_CATALOG.length,
      'LABS_HUB_COUNT must stay in sync with LABS_HUB_CATALOG.length',
    );
    assert.deepEqual(
      [...LABS_HUB_IDS],
      LABS_HUB_CATALOG.map((e) => e.id),
      'LABS_HUB_IDS must match LABS_HUB_CATALOG IDs in order',
    );
    for (const defEntry of DEFAULT_SHORTCUT_ENTRIES) {
      const full = LABS_HUB_CATALOG.find((e) => e.id === defEntry.id);
      assert.deepEqual(defEntry, full, `DEFAULT_SHORTCUT_ENTRIES[${defEntry.id}] must match LABS_HUB_CATALOG`);
    }

    // StatusBar must not statically import toolkitRegistry or labsHubCatalog
    const statusBarSrc = readUi('src/components/StatusBar.ts');
    assert.ok(
      !/^\s*import\s+(?!type\b)[^;]*['"]\.\.\/lib\/toolkitRegistry['"]/m.test(statusBarSrc),
      'StatusBar.ts must not statically import toolkitRegistry',
    );
    assert.ok(
      !/^\s*import\s+(?!type\b)[^;]*['"]\.\.\/data\/labsHubCatalog['"]/m.test(statusBarSrc),
      'StatusBar.ts must not statically import labsHubCatalog',
    );

    // ScaleRail must not statically value-import labsHubCatalog or full lab/toolkit glass icon packs
    const railSrc = readUi('src/components/ScaleRail.ts');
    for (const mod of [
      '../data/labsHubCatalog',
      '../icons/labGlassIcons',
      '../icons/toolkitGlassIcons',
    ]) {
      const esc = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(
        !new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*['"]${esc}['"]`, 'm').test(railSrc),
        `ScaleRail.ts must not statically value-import ${mod}`,
      );
    }

    // Viewport3D must lazy-load RenderStudioPanel instead of static value-importing it
    const vpSrc = readUi('src/components/Viewport3D.ts');
    assert.ok(
      !/^\s*import\s+(?!type\b)[^;]*['"]\.\/RenderStudioPanel['"]/m.test(vpSrc),
      'Viewport3D.ts must not statically value-import RenderStudioPanel',
    );
    assert.match(
      vpSrc,
      /import\(\s*['"]\.\/RenderStudioPanel['"]\s*\)/,
      'Viewport3D.ts must dynamically import RenderStudioPanel on demand',
    );

    // main.ts must lazy-load FloatingWindowManager and fileDropRouter
    const mainSrc = readUi('src/main.ts');
    for (const mod of ['./components/FloatingWindowManager', './lib/fileDropRouter']) {
      const esc = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(
        !new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*['"]${esc}['"]`, 'm').test(mainSrc),
        `main.ts must not statically value-import ${mod}`,
      );
      assert.ok(
        new RegExp(`import\\(\\s*['"]${esc}['"]\\s*\\)`).test(mainSrc),
        `main.ts must dynamically import ${mod}`,
      );
    }

    // ScaleRail must hydrate lazy labsHubCatalog when cross-tab updates introduce unresolved shortcut IDs
    assert.match(
      railSrc,
      /shortcutsStore\.subscribe\(\(\)\s*=>\s*\{[\s\S]*?hasUnresolvedShortcutIds\(shortcutsStore\.getIds\(\)\)[\s\S]*?this\.ensureLabsCatalogLoaded\(\)/,
      'ScaleRail.ts must trigger ensureLabsCatalogLoaded() on shortcutsStore updates with unresolved IDs',
    );

    // main.ts onDrop must pick the primary supported file before extracting its native File.path
    assert.match(
      mainSrc,
      /pickPrimaryDroppedFile\(files\.map\(\(f\)\s*=>\s*f\.name\)\)[\s\S]*?extractNativePathFromDrop\(targetFile,\s*null\)/,
      'main.ts onDrop must choose primary targetFile before extracting its native path',
    );
  });

  it('w80e keeps entry JS below 750 kB by lazy-loading secondary SpectraPane renderers, dispatchers, HUDs, and full renderGlassIcons', () => {
    // Core control icons subset stays strictly identical to RENDER_GLASS_ICONS
    for (const [iconName, svg] of Object.entries(CORE_CONTROL_GLASS_ICONS)) {
      assert.equal(
        RENDER_GLASS_ICONS[iconName as keyof typeof RENDER_GLASS_ICONS],
        svg,
        `CORE_CONTROL_GLASS_ICONS[${iconName}] must stay identical to RENDER_GLASS_ICONS`,
      );
    }

    const spectraSrc = readUi('src/components/SpectraPane.ts');
    assert.ok(
      !/from\s+['"]\.\.\/icons\/renderGlassIcons['"]/.test(spectraSrc),
      'SpectraPane.ts must not import ../icons/renderGlassIcons directly (keeps glass-icons-lazy out of entry graph)',
    );
    assert.ok(
      /from\s+['"]\.\.\/icons\/coreControlIcons['"]/.test(spectraSrc),
      'SpectraPane.ts must import renderCoreControlGlassIcon directly from ../icons/coreControlIcons',
    );
    for (const mod of [
      './spectra/velocityStackRenderer',
      './spectra/detectabilityRenderer',
      './spectra/caliperExportTools',
    ]) {
      const esc = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(
        !new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*['"]${esc}['"]`, 'm').test(spectraSrc),
        `SpectraPane.ts must not statically value-import ${mod}`,
      );
      assert.ok(
        new RegExp(`import\\(\\s*['"]${esc}['"]\\s*\\)`).test(spectraSrc),
        `SpectraPane.ts must dynamically import ${mod}`,
      );
    }

    const mainSrc = readUi('src/main.ts');
    assert.ok(
      !/^\s*import\s+(?!type\b)[^;]*['"]\.\/lib\/workspaceSession['"]/m.test(mainSrc),
      'main.ts must not statically value-import ./lib/workspaceSession',
    );
    for (const mod of [
      './lib/askAgentDispatcher',
      './lib/sessionBundleDispatcher',
      './components/ExplorerHud',
      './components/PerfHud',
      './lib/aiAuth',
      './lib/fitsWorkspaceSync',
    ]) {
      const esc = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.ok(
        !new RegExp(`^\\s*import\\s+(?!type\\b)[^;]*['"]${esc}['"]`, 'm').test(mainSrc),
        `main.ts must not statically value-import ${mod}`,
      );
      assert.ok(
        new RegExp(`import\\(\\s*['"]${esc}['"]\\s*\\)`).test(mainSrc),
        `main.ts must dynamically import ${mod}`,
      );
    }
  });

  it('w92c keeps entry JS below 700 kB with zero Vite chunk warnings by lazy-loading handsFreeBridge, sightlineFinderTools, fitsFieldMeta, and manualChunks', async () => {
    // 1. Viewport3D lazy-loads handsFreeBridge and clears the in-flight promise on settlement/rejection
    const vpSrc = readUi('src/components/Viewport3D.ts');
    assert.ok(
      !/^\s*import\s+(?!type\b)[^;]*['"]\.\.\/lib\/handsFreeBridge['"]/m.test(vpSrc),
      'Viewport3D.ts must not statically value-import ../lib/handsFreeBridge',
    );
    assert.match(
      vpSrc,
      /import\(\s*['"]\.\.\/lib\/handsFreeBridge['"]\s*\)/,
      'Viewport3D.ts must dynamically import ../lib/handsFreeBridge on demand',
    );
    assert.match(
      vpSrc,
      /this\.handsFreeBridgeLoading\s*=\s*null;/,
      'Viewport3D.ts must clear handsFreeBridgeLoading on rejection/settlement so retries work',
    );
    assert.match(
      vpSrc,
      /Boolean\(incoming\.active\)\s*\|\|\s*Boolean\(incoming\.starting\)\s*\|\|\s*hasError/,
      'Viewport3D.ts must defer handsFreeBridge import for initial inactive cgs-handsfree-state messages',
    );

    // 2. StatusBar imports lightweight fitsFieldMeta instead of pulling fitsWorkspaceSync into entry
    const statusBarSrc = readUi('src/components/StatusBar.ts');
    assert.ok(
      !/^\s*import\s+(?!type\b)[^;]*['"]\.\.\/lib\/fitsWorkspaceSync['"]/m.test(statusBarSrc),
      'StatusBar.ts must not statically value-import ../lib/fitsWorkspaceSync',
    );
    assert.match(
      statusBarSrc,
      /from\s+['"]\.\.\/lib\/fitsFieldMeta['"]/,
      'StatusBar.ts must import lightweight 2D field metadata from ../lib/fitsFieldMeta',
    );

    // 3. SpectraPane lazy-loads sightlineFinderTools and clears cached promise on rejection
    const spectraSrc = readUi('src/components/SpectraPane.ts');
    assert.ok(
      !/^\s*import\s+(?!type\b)[^;]*['"]\.\/spectra\/sightlineFinderTools['"]/m.test(spectraSrc),
      'SpectraPane.ts must not statically value-import ./spectra/sightlineFinderTools',
    );
    assert.match(
      spectraSrc,
      /import\(\s*['"]\.\/spectra\/sightlineFinderTools['"]\s*\)/,
      'SpectraPane.ts must dynamically import ./spectra/sightlineFinderTools on demand',
    );
    assert.match(
      spectraSrc,
      /this\.sightlineFinderToolsPromise\s*=\s*null;/,
      'SpectraPane.ts must clear sightlineFinderToolsPromise on rejection',
    );

    // 4. Functional verification of extracted sightlineFinderTools helpers
    const finderMod = await import('../../components/spectra/sightlineFinderTools');
    assert.equal(finderMod.formatFinderImpactB(1250), '1.25M');
    assert.equal(finderMod.formatFinderImpactB(42.34), '42.3');
    assert.equal(finderMod.formatFinderLogN(null), '—');
    assert.equal(finderMod.formatFinderLogN(14.52), '14.52');
    assert.equal(
      finderMod.buildFinderSummaryTag(
        {
          ion: 'OVI',
          minLogN: 14.5,
          maxBKpc: 100,
          phiMin: 60,
          phiMax: null,
          requireMgII: null,
          sort: 'logN-desc',
        },
        'O VI',
      ),
      'O VI ≥ 14.5 & Φ ≥ 60° & b ≤ 100 kpc',
    );

    // 5. vite.config.ts enforces <700 kB chunkSizeWarningLimit and splits shared static modules
    const viteCfg = readUi('vite.config.ts');
    assert.match(
      viteCfg,
      /chunkSizeWarningLimit:\s*700\b/,
      'vite.config.ts must enforce chunkSizeWarningLimit: 700',
    );
    assert.match(viteCfg, /shell-glass-icons/);
    assert.match(viteCfg, /math-format/);
    assert.match(viteCfg, /settings-store/);
  });
});
