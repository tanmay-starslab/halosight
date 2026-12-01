import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  buildToolkitUrl,
  parseToolkitFromSearch,
  sanitizeSyncPayload,
  WorkspaceRouter,
  type BroadcastChannelLike,
  type WorkspaceSyncPayload,
} from '../../state/workspaceRouter';
import {
  FLAGSHIP_TOOLKIT_SPECS,
  PLANNED_TOOLKIT_CAPACITY,
  filterToolkitSpecs,
  generateCanonicalDeckPreview,
  getToolkitById,
  getToolkitRegistry,
  normalizeToolkitId,
  registerToolkitSpec,
  resetToolkitRegistry,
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
  it('pre-populates all 6 flagship toolkits with complete metadata and citations', () => {
    const expectedIds = ['prospector', 'cloudy', 'trident', 'galfit', 'vpfit', 'ppxf'];
    assert.equal(FLAGSHIP_TOOLKIT_SPECS.length, 6);
    assert.equal(PLANNED_TOOLKIT_CAPACITY, 38);

    const registry = getToolkitRegistry();
    assert.deepEqual(
      registry.map((s) => s.id),
      expectedIds,
    );

    for (const id of expectedIds) {
      const spec = getToolkitById(id);
      assert.ok(spec, `Missing flagship toolkit "${id}"`);
      assert.ok(spec.name.trim().length > 0);
      assert.ok(spec.domain.trim().length > 0);
      assert.ok(spec.domainLabel.trim().length > 0);
      assert.ok(spec.citation.trim().length > 0);
      assert.ok(spec.bibtex.includes('@'), `BibTeX missing @ entry for "${id}"`);
      assert.ok(spec.nativeEngineLabel.trim().length > 0);
      assert.ok(spec.externalCodeName.trim().length > 0);
      assert.ok(spec.installCmd.trim().length > 0);
      assert.ok(spec.canonicalDeckFilename.trim().length > 0);
      assert.equal(spec.supportsPopout, true);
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

  it('supports clean extensibility up to 38 planned toolkits and rejects invalid IDs', () => {
    for (let i = 7; i <= PLANNED_TOOLKIT_CAPACITY; i++) {
      const extra: ExternalToolkitSpec = {
        id: `planned-toolkit-${i}`,
        name: `Planned Toolkit ${i}`,
        domain: 'general',
        domainLabel: 'General Astrophysics',
        summary: `Extensible dual-engine toolkit slot ${i}.`,
        citation: `Author et al. (2025), ApJ, ${100 + i}, 1`,
        bibtex: `@article{Author2025Tk${i}, title={Toolkit ${i}}}`,
        nativeEngineLabel: `Instant Rust Engine ${i}`,
        externalCodeName: `ExternalCode ${i}`,
        installCmd: `pip install astro-toolkit-${i}`,
        canonicalDeckFilename: `toolkit_${i}.in`,
        supportsPopout: true,
      };
      registerToolkitSpec(extra);
    }

    assert.equal(getToolkitRegistry().length, PLANNED_TOOLKIT_CAPACITY);
    assert.equal(normalizeToolkitId('PLANNED-TOOLKIT-38'), 'planned-toolkit-38');
    assert.equal(getToolkitById('planned-toolkit-38')?.externalCodeName, 'ExternalCode 38');

    assert.equal(unregisterToolkitSpec('planned-toolkit-38'), true);
    assert.equal(getToolkitById('planned-toolkit-38'), null);

    assert.throws(() => {
      registerToolkitSpec({
        ...FLAGSHIP_TOOLKIT_SPECS[0],
        id: 'bad id!',
      });
    });
  });

  it('filters toolkits cleanly by multi-token search query and domain', () => {
    assert.equal(filterToolkitSpecs('').length, 6);
    assert.equal(filterToolkitSpecs('voigt absorber').map((s) => s.id).join(','), 'vpfit');
    assert.equal(filterToolkitSpecs('sersic').map((s) => s.id).join(','), 'galfit');
    assert.equal(filterToolkitSpecs('fsps sed').map((s) => s.id).join(','), 'prospector');
    assert.equal(filterToolkitSpecs('', 'photoionization').map((s) => s.id).join(','), 'cloudy');
    assert.equal(filterToolkitSpecs('ppxf', 'morphology').length, 0);
  });

  it('generates target-synced canonical decks for every flagship toolkit', () => {
    for (const spec of FLAGSHIP_TOOLKIT_SPECS) {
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
    assert.equal(parsed.searchParams.get('toolkit'), 'trident');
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

    assert.ok(hubSrc.includes('data-slot="dual-engine-toolkits"'), 'LabsHubModal must render Dual-Engine Toolkits section');
    assert.ok(hubSrc.includes('data-action="toggle-toolkits-filter"'), 'LabsHubModal must include Toolkits filter toggle');
    assert.ok(hubSrc.includes('data-action="popout-toolkit"'), 'LabsHubModal must include 1-click Pop Out button');
    assert.ok(mainSrc.includes('workspaceRouter.getActiveToolkit()'), 'main.ts must hydrate ?toolkit=<id> on boot');
    assert.ok(mainSrc.includes('onPopOutToolkit'), 'main.ts must wire onPopOutToolkit into LabsHubModal');
  });
});
