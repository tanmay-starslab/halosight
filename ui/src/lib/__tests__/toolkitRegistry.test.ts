import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  buildMainWindowUrl,
  buildToolkitUrl,
  parseToolkitFromSearch,
  sanitizeSyncPayload,
  WorkspaceRouter,
  type BroadcastChannelLike,
  type WorkspaceSyncPayload,
} from '../../state/workspaceRouter';
import {
  BUILTIN_TOOLKIT_IDS,
  TOOLKIT_ID_ALIASES,
  hasControlChars,
  normalizeToolkitId as normalizeKnownToolkitId,
  registerKnownToolkitId,
  unregisterKnownToolkitId,
} from '../toolkitIds';
import {
  EXTENDED_TOOLKIT_SPECS,
  FLAGSHIP_TOOLKIT_SPECS,
  PLANNED_TOOLKIT_CAPACITY,
  filterToolkitSpecs,
  generateCanonicalDeckPreview,
  getToolkitById,
  getToolkitRegistry,
  normalizeToolkitId,
  registerToolkitSpec,
  resetToolkitRegistry,
  sanitizeDownloadBasename,
  unregisterToolkitSpec,
  type ExternalToolkitSpec,
} from '../toolkitRegistry';

class MockBroadcastHub {
  readonly channels = new Map<string, Set<MockChannel>>();

  createFactory(): (name: string) => BroadcastChannelLike {
    return (name: string) => {
      const ch = new MockChannel(name, this);
      let set = this.channels.get(name);
      if (!set) {
        set = new Set();
        this.channels.set(name, set);
      }
      set.add(ch);
      return ch;
    };
  }

  deliver(name: string, sender: MockChannel, message: unknown): void {
    const set = this.channels.get(name);
    if (!set) return;
    for (const peer of set) {
      if (peer === sender || peer.closed) continue;
      peer.onmessage?.({ data: structuredClone(message) });
    }
  }
}

class MockChannel implements BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;

  constructor(
    readonly name: string,
    private readonly hub: MockBroadcastHub,
  ) {}

  postMessage(message: unknown): void {
    if (this.closed) return;
    this.hub.deliver(this.name, this, message);
  }

  close(): void {
    this.closed = true;
    this.hub.channels.get(this.name)?.delete(this);
  }
}

afterEach(() => {
  resetToolkitRegistry();
});

describe('ExternalToolkitSpec registry', () => {
  it('pre-populates all flagship toolkits and extended built-in toolkits with complete metadata and citations', () => {
    const expectedFlagshipIds = ['prospector', 'cloudy', 'trident-yt', 'yt-workbench', 'galfit', 'voigtfit', 'vpfit', 'ppxf', 'radex', 'eazy-sextractor', 'pyneb', 'cigale', 'enzo-grackle', 'ramses', 'camb-class', 'lenstronomy', 'xspec', 'skirt', 'emcee-dynesty', 'arepo-sublink'];
    const expectedIds = [...expectedFlagshipIds, ...EXTENDED_TOOLKIT_SPECS.map((s) => s.id)];
    assert.equal(FLAGSHIP_TOOLKIT_SPECS.length, expectedFlagshipIds.length);
    assert.equal(PLANNED_TOOLKIT_CAPACITY, 48);

    const registry = getToolkitRegistry();
    const registryIds = registry.map((s) => s.id);
    for (const id of expectedIds) {
      assert.ok(registryIds.includes(id), `Registry missing toolkit "${id}"`);
    }
    assert.ok(registryIds.includes('swift'), 'Missing extended SWIFT toolkit in registry');
    assert.ok(registryIds.includes('mesa'), 'Registry missing extended MESA toolkit');
    assert.ok(registryIds.includes('colossus'), 'Missing colossus toolkit in registry');
    assert.ok(registryIds.includes('halotools'), 'Missing halotools toolkit in registry');
    assert.ok(registryIds.includes('rebound'), 'Missing rebound toolkit in registry');
    assert.ok(registryIds.includes('athena'), 'Missing athena toolkit in registry');
    assert.ok(registryIds.includes('phoebe'), 'Missing phoebe toolkit in registry');
    assert.ok(registryIds.includes('gizmo-fire'), 'Missing gizmo-fire toolkit in registry');

    for (const id of expectedIds) {
      const spec = getToolkitById(id);
      assert.ok(spec, `Missing built-in toolkit "${id}"`);
      assert.ok(spec.name.trim().length > 0);
      assert.ok(spec.domain.trim().length > 0);
      assert.ok(spec.domainLabel.trim().length > 0);
      assert.ok(spec.citation.trim().length > 0);
      assert.ok(spec.bibtex.includes('@'), `BibTeX missing @ entry for "${id}"`);
      assert.ok(spec.nativeEngineLabel.trim().length > 0);
      assert.ok(spec.externalCodeName.trim().length > 0);
      assert.ok(spec.upstreamPackage.trim().length > 0, `Missing upstreamPackage for "${id}"`);
      assert.ok(spec.upstreamImportProbe.trim().length > 0, `Missing upstreamImportProbe for "${id}"`);
      assert.ok(spec.minUpstreamVersion.trim().length > 0, `Missing minUpstreamVersion for "${id}"`);
      assert.ok(
        Array.isArray(spec.supportedInputExtensions) && spec.supportedInputExtensions.length > 0,
        `Missing supportedInputExtensions for "${id}"`,
      );
      for (const ext of spec.supportedInputExtensions) {
        assert.ok(ext.startsWith('.') && ext.length >= 3, `Invalid extension "${ext}" for "${id}"`);
      }
      assert.ok(spec.installCmd.trim().length > 0);
      assert.ok(spec.canonicalDeckFilename.trim().length > 0);
      assert.equal(spec.supportsPopout, true);
    }

    const bagpipes = getToolkitById('bagpipes');
    assert.ok(bagpipes, 'Missing bagpipes toolkit in registry');
    assert.equal(bagpipes.deepLinkLabId, 'bagpipes-toolkit');
    assert.equal(bagpipes.canonicalDeckFilename, 'run_bagpipes.py');
    assert.equal(normalizeToolkitId('bagpipes-toolkit'), 'bagpipes');
  });

  it('has zero duplicate IDs across all 47 toolkits and round-trips every deepLinkLabId and *-toolkit alias', () => {
    const combined = [...FLAGSHIP_TOOLKIT_SPECS, ...EXTENDED_TOOLKIT_SPECS];
    assert.equal(combined.length, 47, 'Expected all 47 Dual-Engine toolkits across flagship + extended');

    const seenIds = new Set<string>();
    for (const spec of combined) {
      assert.ok(!seenIds.has(spec.id), `Duplicate toolkit id "${spec.id}" in registry`);
      seenIds.add(spec.id);
      assert.ok(spec.deepLinkLabId, `Toolkit "${spec.id}" must declare deepLinkLabId`);
      assert.equal(
        normalizeToolkitId(spec.deepLinkLabId),
        spec.id,
        `deepLinkLabId "${spec.deepLinkLabId}" must round-trip to "${spec.id}"`,
      );
      assert.equal(
        normalizeToolkitId(`${spec.id}-toolkit`),
        spec.id,
        `Alias "${spec.id}-toolkit" must normalize to "${spec.id}"`,
      );
    }
    assert.equal(getToolkitRegistry().length, 47);

    const explicitAliases: ReadonlyArray<readonly [string, string]> = [
      ['cloudy-toolkit', 'cloudy'],
      ['cloudy-studio', 'cloudy'],
      ['prospector-toolkit', 'prospector'],
      ['galfit-toolkit', 'galfit'],
      ['statmorph', 'galfit'],
      ['ppxf-toolkit', 'ppxf'],
      ['skirt-toolkit', 'skirt'],
      ['phoebe-toolkit', 'phoebe'],
      ['emcee-dynesty', 'emcee-dynesty'],
      ['emcee-dynesty-toolkit', 'emcee-dynesty'],
      ['arepo-sublink', 'arepo-sublink'],
      ['arepo-sublink-toolkit', 'arepo-sublink'],
      ['lenstronomy', 'lenstronomy'],
      ['lenstronomy-toolkit', 'lenstronomy'],
      ['camb-class', 'camb-class'],
      ['camb-class-toolkit', 'camb-class'],
      ['ramses-pymses', 'ramses'],
      ['ramses-toolkit', 'ramses'],
      ['enzo-grackle', 'enzo-grackle'],
      ['enzo-grackle-toolkit', 'enzo-grackle'],
    ];
    for (const [alias, canonical] of explicitAliases) {
      assert.equal(
        normalizeToolkitId(alias),
        canonical,
        `Expected alias "${alias}" to normalize to "${canonical}"`,
      );
    }
  });

  it('enforces UI typography invariants (zero middle dots, zero raw ASCII math)', () => {
    const forbiddenDots = ['\u00b7', '\u2022'];
    const rawMathTokens = ['log_10', 'M_sun', 'cm^-2'];
    for (const spec of getToolkitRegistry()) {
      const fields = [
        spec.name,
        spec.domainLabel,
        spec.summary,
        spec.citation,
        spec.nativeEngineLabel,
        spec.externalCodeName,
      ];
      for (const value of fields) {
        for (const dot of forbiddenDots) {
          assert.ok(!value.includes(dot), `Forbidden dot in ${spec.id}: "${value}"`);
        }
        for (const raw of rawMathTokens) {
          assert.ok(!value.includes(raw), `Raw math token "${raw}" in ${spec.id}: "${value}"`);
        }
      }
    }
  });

  it('supports clean extensibility up to 48 planned toolkits and rejects invalid IDs', () => {
    const initialCount = getToolkitRegistry().length;
    for (let i = initialCount + 1; i <= PLANNED_TOOLKIT_CAPACITY; i++) {
      const extra: ExternalToolkitSpec = {
        id: `planned-toolkit-${i}`,
        name: `Planned Toolkit ${i}`,
        domain: 'general',
        domainLabel: 'General Astrophysics',
        summary: `Extensible dual-engine toolkit slot ${i}.`,
        citation: `Author et al. (2025), ApJ, ${100 + i}, 1`,
        bibtex: `@article{Author2025Tk${i}, title={Toolkit ${i}}}`,
        nativeEngineLabel: `Rust Engine ${i}`,
        externalCodeName: `ExternalCode ${i}`,
        upstreamPackage: `astro-toolkit-${i}`,
        upstreamImportProbe: `astro_toolkit_${i}`,
        minUpstreamVersion: '1.0.0',
        supportedInputExtensions: ['.fits', '.hdf5', '.h5', '.dat', '.csv'],
        installCmd: `pip install astro-toolkit-${i}`,
        canonicalDeckFilename: `toolkit_${i}.in`,
        supportsPopout: true,
      };
      registerToolkitSpec(extra);
    }

    assert.equal(getToolkitRegistry().length, PLANNED_TOOLKIT_CAPACITY);
    const lastSlotId = `planned-toolkit-${PLANNED_TOOLKIT_CAPACITY}`;
    assert.equal(normalizeToolkitId(lastSlotId.toUpperCase()), lastSlotId);
    assert.equal(getToolkitById(lastSlotId)?.externalCodeName, `ExternalCode ${PLANNED_TOOLKIT_CAPACITY}`);

    assert.equal(unregisterToolkitSpec(lastSlotId), true);
    assert.equal(getToolkitById(lastSlotId), null);

    // resetToolkitRegistry() must also clear dynamically registered IDs from toolkitIds.ts
    registerToolkitSpec({
      ...FLAGSHIP_TOOLKIT_SPECS[0],
      id: 'custom-temp-toolkit',
      name: 'Custom Temp Toolkit',
    });
    assert.equal(normalizeToolkitId('custom-temp-toolkit'), 'custom-temp-toolkit');
    assert.equal(normalizeKnownToolkitId('custom-temp-toolkit'), 'custom-temp-toolkit');
    resetToolkitRegistry();
    assert.equal(getToolkitById('custom-temp-toolkit'), null);
    assert.equal(normalizeToolkitId('custom-temp-toolkit'), null);
    assert.equal(normalizeKnownToolkitId('custom-temp-toolkit'), null);
    assert.equal(normalizeKnownToolkitId('cloudy'), 'cloudy');

    assert.throws(() => {
      registerToolkitSpec({
        ...FLAGSHIP_TOOLKIT_SPECS[0],
        id: 'bad id!',
      });
    });
  });

  it('filters toolkits cleanly by multi-token search query and domain', () => {
    assert.equal(filterToolkitSpecs('').length, getToolkitRegistry().length);
    assert.equal(filterToolkitSpecs('voigt absorber').map((s) => s.id).join(','), 'vpfit');
    assert.equal(filterToolkitSpecs('sersic').map((s) => s.id).join(','), 'galfit');
    assert.equal(filterToolkitSpecs('fsps sed').map((s) => s.id).join(','), 'prospector,powderday');
    assert.equal(filterToolkitSpecs('kippenhahn mesa').map((s) => s.id).join(','), 'mesa');
    assert.equal(filterToolkitSpecs('kron photo-z').map((s) => s.id).join(','), 'eazy-sextractor');
    assert.equal(normalizeToolkitId('eazy'), 'eazy-sextractor');
    assert.equal(normalizeToolkitId('sextractor'), 'eazy-sextractor');
    assert.equal(normalizeToolkitId('sep'), 'eazy-sextractor');
    assert.equal(filterToolkitSpecs('bagpipes carnall').map((s) => s.id).join(','), 'bagpipes');
    assert.equal(filterToolkitSpecs('xspec sherpa').map((s) => s.id).join(','), 'xspec');
    assert.equal(filterToolkitSpecs('pcigale radio').map((s) => s.id).join(','), 'cigale');
    assert.equal(filterToolkitSpecs('einstein ring caustics').map((s) => s.id).join(','), 'lenstronomy');
    assert.equal(filterToolkitSpecs('', 'photoionization').map((s) => s.id).join(','), 'cloudy,pyneb');
    assert.equal(filterToolkitSpecs('', 'high-energy').map((s) => s.id).join(','), 'xspec');
    assert.equal(filterToolkitSpecs('ppxf', 'morphology').length, 0);
  });

  it('generates target-synced canonical decks for every built-in toolkit', () => {
    for (const spec of getToolkitRegistry()) {
      const preview = generateCanonicalDeckPreview(spec, {
        objectName: 'NGC-4258',
        scale: 'CGM',
        redshift: 0.0015,
        impactB: 0.42,
        azimuthDeg: 135,
        inclinationDeg: 70,
        fitsPath: 'ngc4258_f200w.fits',
      });
      assert.ok(preview.includes(spec.canonicalDeckFilename), `Deck header missing filename for ${spec.id}`);
      if (spec.id === 'galfit') {
        assert.ok(preview.includes('ngc4258_f200w.fits'));
      } else {
        assert.ok(preview.includes('NGC-4258'));
      }
    }
  });
});

describe('?toolkit=<id> pop-out routing and BroadcastChannel sync', () => {
  it('parses and builds ?toolkit=<id> URLs while preserving theme and hash', () => {
    assert.equal(parseToolkitFromSearch('?toolkit=prospector'), 'prospector');
    assert.equal(parseToolkitFromSearch('?theme=light&toolkit=CLOUDY'), 'cloudy');
    assert.equal(parseToolkitFromSearch('?tk=vpfit'), 'vpfit');
    assert.equal(parseToolkitFromSearch('?toolkit=nonexistent'), null);
    assert.equal(parseToolkitFromSearch(''), null);

    const url = buildToolkitUrl('trident', 'http://127.0.0.1:19160/?workspace=cgm&theme=light#obj=tng50_0');
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('toolkit'), 'trident-yt');
    assert.equal(parsed.searchParams.get('workspace'), null);
    assert.equal(parsed.searchParams.get('theme'), 'light');
    assert.equal(parsed.hash, '#obj=tng50_0');
  });

  it('opens companion pop-out via WorkspaceRouter.popOutToolkit and nulls opener', () => {
    const router = new WorkspaceRouter({ initialWorkspace: 'cgm', autoConnect: false });
    const prevWindow = (globalThis as { window?: unknown }).window;

    const fakeWin: { opener: unknown } = { opener: { sentinel: true } };
    (globalThis as { window?: unknown }).window = {
      location: { href: 'http://127.0.0.1:19160/?theme=dark' },
      open: () => fakeWin,
    };
    try {
      const res = router.popOutToolkit('ppxf');
      assert.equal(res.opened, true);
      assert.equal(fakeWin.opener, null);
      assert.equal(new URL(res.url).searchParams.get('toolkit'), 'ppxf');
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('syncs galaxy, sightline, and FITS path across BroadcastChannel to popped-out toolkit tab', () => {
    const hub = new MockBroadcastHub();
    const factory = hub.createFactory();

    const mainTab = new WorkspaceRouter({
      initialWorkspace: 'cgm',
      senderId: 'studio-main',
      channelFactory: factory,
    });
    const toolkitTab = new WorkspaceRouter({
      initialWorkspace: 'cgm',
      initialToolkit: 'cloudy',
      senderId: 'toolkit-cloudy',
      channelFactory: factory,
    });

    assert.equal(toolkitTab.getActiveToolkit(), 'cloudy');
    assert.equal(toolkitTab.getPeerCount(), 1);

    const received: WorkspaceSyncPayload[] = [];
    toolkitTab.onRemoteSync((payload) => received.push(payload));

    const sent = mainTab.broadcastState({
      objectId: 'tng50_subhalo_42',
      scale: 'CGM',
      theme: 'light',
      ray: { impactB: 0.28, azimuthDeg: 90, inclinationDeg: 55 },
      fitsPath: 'jwst_f200w.fits',
      toolkit: 'cloudy',
    });
    assert.equal(sent, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].objectId, 'tng50_subhalo_42');
    assert.equal(received[0].fitsPath, 'jwst_f200w.fits');
    assert.equal(received[0].toolkit, 'cloudy');
    assert.deepEqual(received[0].ray, { impactB: 0.28, azimuthDeg: 90, inclinationDeg: 55 });

    assert.equal(sanitizeSyncPayload({ toolkit: 'unknown_code' }), null);

    mainTab.disconnectChannel();
    toolkitTab.disconnectChannel();
  });

  it('wires Dual-Engine Toolkits section in LabsHubModal and ?toolkit routing in main.ts', () => {
    const hubSrc = readFileSync(resolve(process.cwd(), 'src/components/LabsHubModal.ts'), 'utf8');
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const popoutSrc = readFileSync(resolve(process.cwd(), 'src/components/ToolkitPopoutView.ts'), 'utf8');

    assert.ok(hubSrc.includes('data-slot="dual-engine-toolkits"'), 'LabsHubModal must render Dual-Engine Toolkits section');
    assert.ok(hubSrc.includes('data-action="toggle-toolkits-filter"'), 'LabsHubModal must include Toolkits filter toggle');
    assert.ok(hubSrc.includes('data-action="popout-toolkit"'), 'LabsHubModal must include 1-click Pop Out button');
    assert.ok(hubSrc.includes('!this.toolkitsOnly && btn.dataset.category === this.activeCategory'), 'LabsHubModal must deselect category tabs when toolkitsOnly is active');
    assert.ok(mainSrc.includes('workspaceRouter.getActiveToolkit()'), 'main.ts must hydrate ?toolkit=<id> on boot');
    assert.ok(mainSrc.includes('onPopOutToolkit'), 'main.ts must wire onPopOutToolkit into LabsHubModal');
    assert.ok(mainSrc.includes('onFitsChange:'), 'main.ts must wire FitsWorkspace onFitsChange for fitsPath sync');
    assert.ok(mainSrc.includes('fitsPath: activeFitsPath'), 'main.ts must include activeFitsPath in broadcastState and setStateProvider');

    // Every built-in toolkit deepLinkLabId (all 30) must have a matching case in openLabByDeepLinkId
    const openLabStart = mainSrc.indexOf('const openLabByDeepLinkId');
    const openLabEnd = mainSrc.indexOf('const projectBundleModal = createLazyModal', openLabStart);
    assert.ok(openLabStart >= 0 && openLabEnd > openLabStart, 'openLabByDeepLinkId block must exist in main.ts');
    const openLabSwitch = mainSrc.slice(openLabStart, openLabEnd);
    for (const spec of [...FLAGSHIP_TOOLKIT_SPECS, ...EXTENDED_TOOLKIT_SPECS]) {
      if (!spec.deepLinkLabId) continue;
      assert.ok(
        openLabSwitch.includes(`case '${spec.deepLinkLabId}':`),
        `openLabByDeepLinkId must route toolkit ${spec.id} (${spec.deepLinkLabId})`,
      );
    }
    assert.ok(
      openLabSwitch.includes("case 'trident':"),
      "openLabByDeepLinkId must handle ?lab=trident via case 'trident':",
    );
    assert.ok(
      openLabSwitch.includes('openHalotoolsToolkit(\n          presetId ? { presetId: presetId as HodSurveyPresetId } : undefined,'),
      'openLabByDeepLinkId must forward presetId to openHalotoolsToolkit',
    );

    // ToolkitPopoutView stacking, landmark, focus-preserving slot updates, and finite-safe KPI formatting
    const zMatch = popoutSrc.match(/\.cgs-toolkit-popout\s*\{[\s\S]*?z-index:\s*(\d+)/);
    assert.ok(zMatch, 'ToolkitPopoutView must declare .cgs-toolkit-popout z-index');
    assert.ok(Number(zMatch[1]) < 95, `.cgs-toolkit-popout z-index (${zMatch[1]}) must stay below modals (95) and toasts (160)`);
    assert.ok(popoutSrc.includes('<main class="cgs-tk-main">'), 'ToolkitPopoutView must use <main> landmark');
    assert.ok(popoutSrc.includes('private updateDynamicSlots()'), 'ToolkitPopoutView must patch dynamic slots in-place');
    assert.ok(popoutSrc.includes('safeFixed(ray.impactB'), 'ToolkitPopoutView must use safeFixed for ray.impactB');
    assert.ok(popoutSrc.includes('safeFixed(obj.redshift'), 'ToolkitPopoutView must use safeFixed for obj.redshift');
  });

  it('strips popout/tk in buildToolkitUrl and toolkit/tk in buildMainWindowUrl', () => {
    const tkUrl = buildToolkitUrl(
      'galfit',
      'http://127.0.0.1:19160/?workspace=fits&popout=1&tk=cloudy&theme=light#sec=1',
    );
    const tkParsed = new URL(tkUrl);
    assert.equal(tkParsed.searchParams.get('toolkit'), 'galfit');
    assert.equal(tkParsed.searchParams.get('workspace'), null);
    assert.equal(tkParsed.searchParams.get('popout'), null);
    assert.equal(tkParsed.searchParams.get('tk'), null);
    assert.equal(tkParsed.searchParams.get('theme'), 'light');

    const mainUrl = buildMainWindowUrl(
      'http://127.0.0.1:19160/?toolkit=prospector&tk=vpfit&workspace=cgm&popout=1&theme=dark#s=2',
    );
    const mainParsed = new URL(mainUrl);
    assert.equal(mainParsed.searchParams.get('toolkit'), null);
    assert.equal(mainParsed.searchParams.get('tk'), null);
    assert.equal(mainParsed.searchParams.get('workspace'), null);
    assert.equal(mainParsed.searchParams.get('popout'), null);
    assert.equal(mainParsed.searchParams.get('theme'), 'dark');
    assert.equal(mainParsed.hash, '#s=2');
  });

  it('sanitizes fitsPath, objectId, deck preview injections, and download basenames', () => {
    const sanitized = sanitizeSyncPayload({
      objectId: '  NGC\r\n4258\x00  ',
      fitsPath: '  /data/img\n\r\t.fits  ',
    });
    assert.ok(sanitized);
    assert.equal(sanitized.objectId, 'NGC4258');
    assert.equal(sanitized.fitsPath, '/data/img.fits');

    const overlong = sanitizeSyncPayload({
      objectId: 'a'.repeat(400),
      fitsPath: 'b'.repeat(400),
    });
    assert.ok(overlong);
    assert.equal(overlong.objectId?.length, 128);
    assert.equal(overlong.fitsPath?.length, 256);

    const hostileCtx = {
      objectName: 'NGC"4258\nimport os; os.system("id")\r',
      scale: 'CGM\n#bad',
      redshift: Number.NaN,
      impactB: Number.POSITIVE_INFINITY,
      fitsPath: 'bad"file\nB) pwn.fits',
    };
    for (const spec of FLAGSHIP_TOOLKIT_SPECS) {
      const deck = generateCanonicalDeckPreview(spec, hostileCtx);
      assert.ok(!deck.includes('\r'), `${spec.id} deck must not contain CR`);
      assert.ok(!deck.includes('NaN') && !deck.includes('Infinity'), `${spec.id} deck must guard non-finite numbers`);
      if (spec.id === 'prospector') {
        assert.ok(
          deck.includes('"object_name": "NGC\\"4258import os; os.system(\\"id\\")"'),
          'Prospector deck must JSON-escape Python string literals',
        );
      }
      if (spec.id === 'cloudy') {
        assert.ok(!deck.includes('title "NGC"'), 'CLOUDY title must not allow unescaped quote breakout');
      }
      if (spec.id === 'galfit') {
        assert.ok(deck.includes('A) badfileB) pwn.fits'), 'GALFIT fitsPath must strip quotes and newlines');
      }
    }

    assert.equal(sanitizeDownloadBasename('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeDownloadBasename('..\\..\\evil\nname.py'), 'evilname.py');
    assert.equal(sanitizeDownloadBasename('   '), 'toolkit_deck.txt');

    // Extended toolkit grizli must also JSON-escape hostile objectName values
    const grizliSpec = getToolkitById('grizli');
    assert.ok(grizliSpec);
    const grizliDeck = generateCanonicalDeckPreview(grizliSpec, hostileCtx);
    assert.ok(!grizliDeck.includes('\r'));
    assert.ok(!grizliDeck.includes('MultiBeam("NGC"'));
    assert.ok(grizliDeck.includes('multifit.MultiBeam("'));

    // Malformed spec/ctx inputs must never throw
    assert.equal(generateCanonicalDeckPreview(null as unknown as ExternalToolkitSpec), '');
    assert.equal(
      generateCanonicalDeckPreview(grizliSpec, null as unknown as Record<string, never>).includes(
        grizliSpec.canonicalDeckFilename,
      ),
      true,
    );
  });

  it('guards toolkitIds and toolkitRegistry against prototype pollution, malformed IDs, and non-strings', () => {
    // All alias targets must point to known built-in toolkit IDs
    const builtinSet = new Set(BUILTIN_TOOLKIT_IDS);
    for (const [alias, target] of Object.entries(TOOLKIT_ID_ALIASES)) {
      assert.ok(builtinSet.has(target), `Alias "${alias}" points to unknown target "${target}"`);
    }

    const pollutedKey = 'r8_proto_alias_probe';
    (Object.prototype as Record<string, unknown>)[pollutedKey] = 'cloudy';
    try {
      assert.equal(normalizeKnownToolkitId(pollutedKey), null);
      assert.equal(normalizeToolkitId(pollutedKey), null);
      assert.equal(getToolkitById(pollutedKey), null);
    } finally {
      delete (Object.prototype as Record<string, unknown>)[pollutedKey];
    }

    const badIds: unknown[] = [
      null,
      undefined,
      '',
      '   ',
      123,
      {},
      [],
      true,
      '__proto__',
      'constructor',
      'CONSTRUCTOR',
      'prototype',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'isPrototypeOf',
      'toLocaleString',
      'propertyIsEnumerable',
      '../cloudy',
      'cloudy!',
      'cl!oudy',
      'cloudy\n',
      'cloudy\r\n',
      'cloudy\x00',
      'cloudy/extra',
      'a'.repeat(129),
    ];
    for (const bad of badIds) {
      assert.equal(normalizeKnownToolkitId(bad as string), null, `normalizeKnownToolkitId(${String(bad)})`);
      assert.equal(normalizeToolkitId(bad as string), null, `normalizeToolkitId(${String(bad)})`);
      assert.equal(getToolkitById(bad as string), null, `getToolkitById(${String(bad)})`);
      registerKnownToolkitId(bad as string);
      assert.equal(normalizeKnownToolkitId(bad as string), null);
    }

    // registerToolkitSpec rejects prototype keys, control chars, arrays, inherited id, and overlong IDs
    for (const badId of ['__proto__', 'constructor', 'prototype', 'toString', 'bad\nid', 'a'.repeat(129)]) {
      assert.throws(() =>
        registerToolkitSpec({
          ...FLAGSHIP_TOOLKIT_SPECS[0],
          id: badId,
        }),
      );
    }
    const inherited = Object.create(FLAGSHIP_TOOLKIT_SPECS[0]) as ExternalToolkitSpec;
    assert.throws(() => registerToolkitSpec(inherited), /Invalid toolkit spec/);
    const arrSpec = Object.assign([], { id: 'arr-toolkit' }) as unknown as ExternalToolkitSpec;
    assert.throws(() => registerToolkitSpec(arrSpec), /Invalid toolkit spec/);

    // Non-string/control/prototype unregister calls are safe no-ops
    assert.equal(hasControlChars('cloudy'), false);
    assert.equal(hasControlChars('cloudy\n'), true);
    assert.equal(hasControlChars('cloudy\x7f'), true);
    unregisterKnownToolkitId(null as unknown as string);
    unregisterKnownToolkitId('bad\nid');
    unregisterKnownToolkitId('constructor');
    assert.equal(unregisterToolkitSpec('constructor'), false);
    assert.equal(unregisterToolkitSpec('cloudy\n'), false);

    // Valid whitespace/case normalization still works for register/unregister
    registerKnownToolkitId('  Custom-Alpha  ');
    assert.equal(normalizeKnownToolkitId('  CUSTOM-ALPHA  '), 'custom-alpha');
    unregisterKnownToolkitId('  custom-alpha  ');
    assert.equal(normalizeKnownToolkitId('custom-alpha'), null);

    // filterToolkitSpecs ignores array entries
    assert.equal(
      filterToolkitSpecs('', 'all', [
        [] as unknown as ExternalToolkitSpec,
        FLAGSHIP_TOOLKIT_SPECS[0],
      ]).length,
      1,
    );
  });
});
