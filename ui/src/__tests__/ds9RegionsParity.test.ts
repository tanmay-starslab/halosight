import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  FrameBlinkController,
  parseDs9RegionFile,
  serializeDs9RegionFile,
  type BlinkTimerApi,
  type Ds9RegionFrame,
  type Ds9RegionItem,
} from '../lib/ds9Regions';
import { Observatory2DInspector } from '../components/Observatory2DInspector';

function createMockTimers() {
  let nextId = 1;
  const active = new Map<number, { cb: () => void; ms: number }>();
  let totalCreated = 0;
  let totalCleared = 0;

  const timers: BlinkTimerApi = {
    setInterval(cb, ms) {
      const id = nextId++;
      totalCreated++;
      active.set(id, { cb, ms });
      return id as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval(id) {
      const numId = id as unknown as number;
      if (active.delete(numId)) {
        totalCleared++;
      }
    },
  };

  return {
    timers,
    activeCount: () => active.size,
    totalCreated: () => totalCreated,
    totalCleared: () => totalCleared,
    lastIntervalMs: () => {
      const vals = Array.from(active.values());
      return vals.length > 0 ? vals[vals.length - 1].ms : null;
    },
    tickAll() {
      for (const entry of Array.from(active.values())) {
        entry.cb();
      }
    },
  };
}

describe('DS9 Region (.reg) Parser & Serializer Parity', () => {
  it('round-trips all supported region shapes with attributes in image frame', () => {
    const items: Ds9RegionItem[] = [
      { shape: 'circle', x: 128.5, y: 256.25, radius: 18.5, unit: 'px', color: 'cyan', text: 'NGC 1275 Core' },
      { shape: 'ellipse', x: 64, y: 96, rx: 22.5, ry: 10.25, angleDeg: 35, unit: 'px', color: 'yellow', text: 'Disk' },
      { shape: 'box', x: 200, y: 150, width: 40, height: 24, angleDeg: 15, unit: 'px', color: 'magenta', text: 'Slit Box' },
      { shape: 'annulus', x: 128.5, y: 256.25, rInner: 25, rOuter: 42, unit: 'px', color: 'white', text: 'Sky Bkg' },
      { shape: 'point', x: 312.5, y: 88.5, pointShape: 'cross', color: 'red', text: 'QSO-1' },
      { shape: 'line', x1: 20, y1: 30, x2: 180, y2: 140, lineWidth: 3, color: 'orange', text: 'PV Cut' },
      { shape: 'text', x: 50, y: 50, color: 'cyan', text: 'Outflow Cone' },
      { shape: 'polygon', vertices: [[10, 10], [40, 15], [35, 50], [12, 42]], color: 'blue', text: 'Filament' },
    ];

    const serialized = serializeDs9RegionFile(items, { frame: 'image', color: 'green' });
    assert.ok(serialized.startsWith('# Region file format: DS9 version 4.1\n'));
    assert.ok(serialized.includes('\nimage\n'));

    const parsed = parseDs9RegionFile(serialized);
    assert.equal(parsed.version, '4.1');
    assert.equal(parsed.frame, 'image');
    assert.equal(parsed.warnings.length, 0);
    assert.equal(parsed.skippedLines, 0);
    assert.equal(parsed.truncated, false);
    assert.equal(parsed.regions.length, items.length);

    assert.equal(parsed.regions[0].shape, 'circle');
    if (parsed.regions[0].shape === 'circle') {
      assert.equal(parsed.regions[0].x, 128.5);
      assert.equal(parsed.regions[0].y, 256.25);
      assert.equal(parsed.regions[0].radius, 18.5);
      assert.equal(parsed.regions[0].color, 'cyan');
      assert.equal(parsed.regions[0].text, 'NGC 1275 Core');
    }

    assert.equal(parsed.regions[1].shape, 'ellipse');
    if (parsed.regions[1].shape === 'ellipse') {
      assert.equal(parsed.regions[1].rx, 22.5);
      assert.equal(parsed.regions[1].ry, 10.25);
      assert.equal(parsed.regions[1].angleDeg, 35);
    }

    assert.equal(parsed.regions[2].shape, 'box');
    if (parsed.regions[2].shape === 'box') {
      assert.equal(parsed.regions[2].width, 40);
      assert.equal(parsed.regions[2].height, 24);
      assert.equal(parsed.regions[2].angleDeg, 15);
    }

    assert.equal(parsed.regions[3].shape, 'annulus');
    if (parsed.regions[3].shape === 'annulus') {
      assert.equal(parsed.regions[3].rInner, 25);
      assert.equal(parsed.regions[3].rOuter, 42);
    }

    assert.equal(parsed.regions[4].shape, 'point');
    if (parsed.regions[4].shape === 'point') {
      assert.equal(parsed.regions[4].pointShape, 'cross');
      assert.equal(parsed.regions[4].text, 'QSO-1');
    }

    assert.equal(parsed.regions[5].shape, 'line');
    if (parsed.regions[5].shape === 'line') {
      assert.equal(parsed.regions[5].x1, 20);
      assert.equal(parsed.regions[5].y2, 140);
      assert.equal(parsed.regions[5].lineWidth, 3);
    }

    assert.equal(parsed.regions[6].shape, 'text');
    if (parsed.regions[6].shape === 'text') {
      assert.equal(parsed.regions[6].text, 'Outflow Cone');
    }

    assert.equal(parsed.regions[7].shape, 'polygon');
    if (parsed.regions[7].shape === 'polygon') {
      assert.equal(parsed.regions[7].vertices.length, 4);
    }
  });

  it('supports image, physical, fk5, and icrs coordinate frames including sexagesimal RA/Dec', () => {
    const frames: Ds9RegionFrame[] = ['image', 'physical', 'fk5', 'icrs'];
    for (const frame of frames) {
      const regText = serializeDs9RegionFile(
        [{ shape: 'circle', x: 187.7059, y: 12.3911, radius: 15, unit: frame === 'fk5' || frame === 'icrs' ? 'arcsec' : 'px' }],
        { frame },
      );
      const parsed = parseDs9RegionFile(regText);
      assert.equal(parsed.frame, frame);
      assert.equal(parsed.regions.length, 1);
      assert.equal(parsed.regions[0].frame, frame);
    }

    const sexagesimalReg = [
      '# Region file format: DS9 version 4.1',
      'global color=green font="helvetica 10 normal roman"',
      'fk5',
      'circle(12:30:49.42,+12:23:28.0,12.5") # color=cyan text={M87 Jet}',
      'icrs;ellipse(187.70593,12.39112,0.5\',0.25\',45) # text="Halo"',
      '-circle(187.71,12.40,5") # color=red',
    ].join('\n');

    const parsed = parseDs9RegionFile(sexagesimalReg);
    assert.equal(parsed.frame, 'icrs');
    assert.equal(parsed.globalAttributes.color, 'green');
    assert.equal(parsed.regions.length, 3);

    const r0 = parsed.regions[0];
    assert.equal(r0.shape, 'circle');
    if (r0.shape === 'circle') {
      assert.equal(r0.frame, 'fk5');
      assert.ok(Math.abs(r0.x - 187.705916) < 1e-3);
      assert.ok(Math.abs(r0.y - 12.391111) < 1e-3);
      assert.equal(r0.radius, 12.5);
      assert.equal(r0.unit, 'arcsec');
      assert.equal(r0.text, 'M87 Jet');
    }

    const r1 = parsed.regions[1];
    assert.equal(r1.shape, 'ellipse');
    if (r1.shape === 'ellipse') {
      assert.equal(r1.frame, 'icrs');
      assert.equal(r1.rx, 0.5);
      assert.equal(r1.unit, 'arcmin');
      assert.equal(r1.text, 'Halo');
    }

    const r2 = parsed.regions[2];
    assert.equal(r2.exclude, true);
  });

  it('gracefully skips comments, unknown directives, and malformed inputs without throwing', () => {
    const messy = [
      '# Region file format: DS9 version 4.1',
      '# arbitrary user comment with # nested hashes',
      'unknown_directive foo=bar',
      'image',
      'circle(10, 20, -5)', // invalid negative radius
      'circle(notanumber, 20, 5)', // invalid coord
      'annulus(50, 50, 20, 10)', // rOuter <= rInner
      'frobnicate(1,2,3)', // unknown shape
      'circle(42, 84, 12) # color=lime text={Valid Target}',
      '',
    ].join('\n');

    const parsed = parseDs9RegionFile(messy);
    assert.equal(parsed.regions.length, 1);
    assert.equal(parsed.skippedLines, 5);
    assert.equal(parsed.warnings.length, 5);
    assert.equal(parsed.regions[0].shape, 'circle');
    assert.equal(parsed.regions[0].text, 'Valid Target');

    // Empty string
    const empty = parseDs9RegionFile('');
    assert.equal(empty.regions.length, 0);
    assert.equal(empty.warnings.length, 0);
  });

  it('enforces bounded line and region counts and sanitizes serialized text', () => {
    const manyLines = ['image', ...Array.from({ length: 120 }, (_, i) => `point(${i},${i})`)].join('\n');
    const bounded = parseDs9RegionFile(manyLines, { maxLines: 25 });
    assert.equal(bounded.truncated, true);
    assert.equal(bounded.regions.length, 24);

    const regionBounded = parseDs9RegionFile(manyLines, { maxRegions: 10 });
    assert.equal(regionBounded.truncated, true);
    assert.equal(regionBounded.regions.length, 10);

    const sanitized = serializeDs9RegionFile([
      { shape: 'text', x: 10, y: 20, text: 'Line1\nLine2 {injected}' },
    ]);
    assert.ok(!sanitized.includes('Line1\nLine2'));
    assert.ok(sanitized.includes('text={Line1 Line2  injected}'));
  });

  it('keeps box geometric width separate from DS9 # width stroke attribute on parse and serialize', () => {
    const reg = 'image\nbox(100,100,40,20,15) # width=3 color=cyan text={Slit}\n';
    const parsed = parseDs9RegionFile(reg);
    assert.equal(parsed.regions.length, 1);
    const box = parsed.regions[0];
    assert.equal(box.shape, 'box');
    if (box.shape === 'box') {
      assert.equal(box.width, 40);
      assert.equal(box.height, 20);
      assert.equal(box.lineWidth, 3);
    }

    const plainBoxReg = serializeDs9RegionFile([
      { shape: 'box', x: 100, y: 100, width: 40, height: 20, angleDeg: 15, unit: 'px' },
    ]);
    assert.ok(plainBoxReg.includes('box(100,100,40,20,15)'));
    assert.ok(!plainBoxReg.includes('# width=40'), 'box geometric width must not leak into DS9 stroke width metadata');
  });

  it('imports point, text, and excluded regions via Observatory2DInspector.importDs9Text', () => {
    const inspector = Object.create(Observatory2DInspector.prototype) as Observatory2DInspector;
    const internals = inspector as unknown as Record<string, unknown>;
    internals.opts = {
      scopeId: 'test-ds9-parity',
      getActiveMap: () => null,
      onRedraw: () => {},
      enablePvSlit: false,
    };
    internals.ds9Textarea = { value: '', blur: () => {}, focus: () => {} };
    internals.ds9StatusEl = { textContent: '' };
    internals.ds9FrameSelectEl = { value: 'image' };
    internals.ds9CoordFrame = 'image';
    internals.ds9OverlayEl = { classList: { contains: () => false, remove: () => {} } };
    internals.regions = [];
    internals.activeRegionIdx = -1;
    internals.lastStats = null;
    internals.lastPhotometry = null;
    internals.statsMetaEl = { textContent: '' };
    internals.statsReqSeq = 0;
    internals.statsAbort = null;
    internals.renderStatsPanel = () => {};
    internals.fetchRegionStats = async () => {};
    internals.fetchPvSlice = async () => {};
    internals.closeDs9Dialog = () => {};

    const reg = [
      '# Region file format: DS9 version 4.1',
      'physical',
      'point(12,18) # text={QSO-1}',
      'text(30,40) # text={Core}',
      '-circle(50,60,8) # color=red',
    ].join('\n');

    assert.equal(inspector.importDs9Text(reg, { notify: false }), true);
    const regions = inspector.getRegions();
    assert.equal(regions.length, 3);
    assert.equal(regions[0].label, 'QSO-1');
    assert.equal(regions[1].label, 'Core');
    assert.equal(regions[2].exclude, true);
  });
});

describe('DS9 Frame Blink Controller & Cleanup', () => {
  it('cycles frames, clears interval on stop/cadence change, and cleans up on dispose', () => {
    const mock = createMockTimers();
    const steps: number[] = [];
    const ctrl = new FrameBlinkController({
      intervalMs: 600,
      frameCount: 2,
      onStep: (idx) => steps.push(idx),
      timers: mock.timers,
    });

    assert.equal(ctrl.isActive(), false);
    assert.equal(mock.activeCount(), 0);

    ctrl.start();
    assert.equal(ctrl.isActive(), true);
    assert.equal(mock.activeCount(), 1);
    assert.equal(mock.lastIntervalMs(), 600);

    // Calling start() again must not leak a duplicate interval
    ctrl.start();
    assert.equal(mock.activeCount(), 1);

    mock.tickAll();
    mock.tickAll();
    mock.tickAll();
    assert.deepEqual(steps, [1, 0, 1]);

    // Changing cadence while active must clear the old interval and register one new interval
    ctrl.setIntervalMs(1200);
    assert.equal(mock.activeCount(), 1);
    assert.equal(mock.lastIntervalMs(), 1200);
    assert.equal(mock.totalCleared(), 1);

    // Stopping resets frame index and clears interval
    ctrl.stop();
    assert.equal(ctrl.isActive(), false);
    assert.equal(ctrl.getFrameIndex(), 0);
    assert.equal(mock.activeCount(), 0);

    // Restart and dispose: must clear interval and prevent future starts
    ctrl.toggle();
    assert.equal(ctrl.isActive(), true);
    assert.equal(mock.activeCount(), 1);

    ctrl.dispose();
    assert.equal(ctrl.isDisposed(), true);
    assert.equal(ctrl.isActive(), false);
    assert.equal(mock.activeCount(), 0);
    assert.equal(mock.totalCreated(), mock.totalCleared());

    // Subsequent start/toggle after dispose must be a no-op
    assert.equal(ctrl.start(), false);
    assert.equal(ctrl.toggle(), false);
    assert.equal(mock.activeCount(), 0);
  });

  it('cleans up blink timer when Observatory2DInspector.destroy() is invoked', () => {
    const mock = createMockTimers();
    const inspector = Object.create(Observatory2DInspector.prototype) as Observatory2DInspector;
    const internals = inspector as unknown as Record<string, unknown>;
    let redraws = 0;

    internals.opts = {
      isHostOpen: () => true,
      onRedraw: () => {
        redraws++;
      },
    };
    internals.blinkCtrl = new FrameBlinkController({
      intervalMs: 500,
      onStep: () => {
        redraws++;
      },
      timers: mock.timers,
    });
    internals.redrawScheduler = { cancel: () => {} };
    internals.keydownHandler = () => {};

    inspector.setBlink(true);
    assert.equal(inspector.isBlinking(), true);
    assert.equal(mock.activeCount(), 1);

    mock.tickAll();
    assert.equal(inspector.getBlinkFrameIndex(), 1);

    // Mock global window.removeEventListener if running under Node without DOM
    const hadWindow = typeof globalThis.window !== 'undefined';
    if (!hadWindow) {
      (globalThis as unknown as { window: { removeEventListener: () => void } }).window = {
        removeEventListener: () => {},
      };
    }
    try {
      inspector.destroy();
    } finally {
      if (!hadWindow) {
        delete (globalThis as unknown as { window?: unknown }).window;
      }
    }

    assert.equal(inspector.isBlinking(), false);
    assert.equal(mock.activeCount(), 0);
    assert.ok(redraws >= 2);
  });

  it('enforces Calm Graphite UX invariants on Observatory2DInspector and ds9Regions', () => {
    const inspectorSrc = readFileSync(
      resolve(process.cwd(), 'src/components/Observatory2DInspector.ts'),
      'utf8',
    );
    const ds9Src = readFileSync(resolve(process.cwd(), 'src/lib/ds9Regions.ts'), 'utf8');

    // No eval / Function constructor in parser
    assert.ok(!/\beval\s*\(/.test(ds9Src), 'ds9Regions.ts must never call eval()');
    assert.ok(!/\bnew\s+Function\s*\(/.test(ds9Src), 'ds9Regions.ts must never use new Function()');

    // DS9 + Blink controls wired with data-tooltip, no raw title=, no middle dots
    assert.ok(inspectorSrc.includes('data-obs2d-blink'), 'Observatory2DInspector must expose Blink toggle');
    assert.ok(inspectorSrc.includes('data-obs2d-ds9-upload'), 'Observatory2DInspector must expose Load .reg control');
    assert.ok(inspectorSrc.includes('this.blinkCtrl?.dispose()'), 'Observatory2DInspector.destroy() must dispose blinkCtrl');
    assert.ok(!/\stitle\s*=/.test(inspectorSrc), 'Observatory2DInspector must not use raw title= attributes');
    assert.ok(!inspectorSrc.includes('\u00b7') && !inspectorSrc.includes('\u2022'), 'Observatory2DInspector must not contain dot separators');

    const fitsWsSrc = readFileSync(
      resolve(process.cwd(), 'src/components/FitsWorkspace.ts'),
      'utf8',
    );
    assert.ok(fitsWsSrc.includes('onBlinkStep:'), 'FitsWorkspace must wire onBlinkStep to real frame switching');
  });
});
