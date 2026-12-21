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
import { Observatory2DInspector, type Map2DDescriptor } from '../components/Observatory2DInspector';
import {
  exportDs9Regions,
  parseDs9Regions,
  type WcsParams,
} from '../lib/fitsObservatoryMath';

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
  it('rejects malformed coordinates, empty args, bare unit tokens, non-finite/negative radii, and prototype keys', () => {
    const adversarial = [
      'global __proto__=polluted constructor=bad prototype=nope color=cyan',
      'image',
      'circle(10,,20,5)', // empty interior arg
      'circle(10,20,5,)', // trailing empty arg
      'circle(10,20,NaN)',
      'circle(10,20,Infinity)',
      'circle(10,20,-Infinity)',
      'circle(10,20,0)',
      'circle(0x10,20,5)',
      'circle(10,0b101,5)',
      'annulus(10,20,",5)', // bare arcsec unit must not parse as 0
      'annulus(10,20,d,5)', // bare deg unit must not parse as 0
      'annulus(10,20,p,5)', // bare px unit must not parse as 0
      'ellipse(10,20,5,3,d)', // bare angle unit must not parse as 0
      'ellipse(10,20,5,3,0x10)',
      'box(10,20,0,5,0)',
      'box(10,20,5,-2,0)',
      'fk5',
      'circle(361,10,5")', // RA out of range
      'circle(-361,10,5")',
      'circle(12:0x10:00,10,5")', // hex HMS part
      'circle(12:30:00,-+12:30:00,5")', // double sign DMS
      'circle(12:30:00,+12:+30:00,5")', // interior sign DMS
      'circle(12:30:00,+91:00:00,5")', // Dec > 90
      'image',
      'circle(42,84,12) # width=0x10 color=lime __proto__=x constructor=y text={Safe}',
      'circle(50,60,8) # width=NaN color=red',
      'circle(55,65,9) # width=-3 color=blue',
    ].join('\n');

    const parsed = parseDs9RegionFile(adversarial);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.globalAttributes, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.globalAttributes, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.globalAttributes, 'prototype'), false);
    assert.equal(parsed.globalAttributes.color, 'cyan');
    assert.equal(parsed.regions.length, 3);
    assert.equal(parsed.skippedLines, 21);
    assert.equal(parsed.warnings.length, 21);
    assert.equal(parsed.regions[0].lineWidth, undefined);
    assert.equal(parsed.regions[1].lineWidth, undefined);
    assert.equal(parsed.regions[2].lineWidth, undefined);
    assert.equal(parsed.regions[0].text, 'Safe');
  });

  it('guards non-string input, NaN parse options, invalid frames, and oversized/ReDoS input', () => {
    const fromNull = parseDs9RegionFile(null as unknown as string);
    assert.equal(fromNull.regions.length, 0);
    assert.equal(fromNull.truncated, false);

    const sample = 'image\ncircle(10,20,5)\ncircle(30,40,6)\n';
    const nanOpts = parseDs9RegionFile(sample, {
      maxLines: Number.NaN,
      maxRegions: Number.NaN,
      defaultFrame: 'invalid' as unknown as Ds9RegionFrame,
    });
    assert.equal(nanOpts.frame, 'image');
    assert.equal(nanOpts.regions.length, 2);
    assert.equal(nanOpts.truncated, false);

    const huge = `${'circle(1,2,3)\n'.repeat(80_000)}`;
    const t0 = Date.now();
    const boundedHuge = parseDs9RegionFile(huge);
    const elapsedHuge = Date.now() - t0;
    assert.equal(boundedHuge.truncated, true);
    assert.ok(boundedHuge.warnings.some((w) => w.includes('exceeded')));
    assert.ok(elapsedHuge < 1000, `huge parse took ${elapsedHuge}ms`);

    const pathological = [
      `+${' '.repeat(5000)}${'a'.repeat(5000)}(${'1,'.repeat(2000)})`,
      `${'a'.repeat(10000)}`,
      `# Region file format: DS9 version ${'1'.repeat(10000)}.${'2'.repeat(10000)}`,
      `circle(${'1'.repeat(5000)},2,3) # ${'k=v '.repeat(2000)}`,
    ].join('\n');
    const t1 = Date.now();
    const resPath = parseDs9RegionFile(pathological);
    const elapsedPath = Date.now() - t1;
    assert.ok(elapsedPath < 500, `pathological regex input took ${elapsedPath}ms`);
    assert.equal(resPath.regions.length, 0);
  });

  it('skips invalid regions and guards NaN precision/frame in serializeDs9RegionFile', () => {
    const out = serializeDs9RegionFile(
      [
        { shape: 'circle', x: 10.25, y: 20.5, radius: 5.125 },
        { shape: 'circle', x: 10, y: 20, radius: -5 },
        { shape: 'circle', x: Number.NaN, y: 20, radius: 5 },
        { shape: 'ellipse', x: 1, y: 2, rx: 0, ry: 3, angleDeg: 0 },
        { shape: 'box', x: 1, y: 2, width: 4, height: Number.POSITIVE_INFINITY, angleDeg: 0 },
        { shape: 'annulus', x: 1, y: 2, rInner: 5, rOuter: 3 },
        { shape: 'point', x: Number.POSITIVE_INFINITY, y: 2 },
        { shape: 'line', x1: 0, y1: 0, x2: Number.NaN, y2: 1 },
        { shape: 'text', x: 0, y: Number.NaN },
        { shape: 'polygon', vertices: [[0, 0], [1, 0], [Number.NaN, 1]] },
      ],
      { precision: Number.NaN, frame: 'bad' as unknown as Ds9RegionFrame },
    );
    assert.ok(out.includes('\nimage\n'));
    assert.ok(out.includes('circle(10.25,20.5,5.125)'));
    assert.ok(!out.includes('-5'));
    assert.ok(!out.includes('NaN'));
    assert.ok(!out.includes('Infinity'));
    const reparsed = parseDs9RegionFile(out);
    assert.equal(reparsed.regions.length, 1);
  });

  it('guards FrameBlinkController against NaN/Infinity/small frameCount', () => {
    const mock = createMockTimers();
    const steps: number[] = [];
    const ctrl = new FrameBlinkController({
      intervalMs: Number.NaN,
      frameCount: Number.NaN,
      onStep: (idx) => steps.push(idx),
      timers: mock.timers,
    });
    assert.equal(ctrl.getIntervalMs(), 800);
    ctrl.start();
    mock.tickAll();
    mock.tickAll();
    assert.deepEqual(steps, [1, 0]);
    ctrl.setFrameCount(Number.POSITIVE_INFINITY);
    mock.tickAll();
    assert.equal(ctrl.getFrameIndex(), 1);
    ctrl.setFrameCount(1);
    mock.tickAll();
    assert.equal(ctrl.getFrameIndex(), 0);
    ctrl.dispose();
  });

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

  it('round-trips slit color, label, and exclude metadata across image, physical, and fk5 frames in Observatory2DInspector', async () => {
    const { withDom } = await import('../test/domHarness');
    await withDom(async () => {
      const wcs: WcsParams = {
        projection: 'TAN',
        crpix1: 32.5,
        crpix2: 32.5,
        crval1: 185.47875,
        crval2: 4.47364,
        cdelt1: -0.2 / 3600,
        cdelt2: 0.2 / 3600,
      };
      const map: Map2DDescriptor = {
        values: new Float32Array(64 * 64).fill(1),
        width: 64,
        height: 64,
        yUp: true,
        unit: 'flux',
        label: 'MUSE H-alpha',
        halfExtentKpc: 6.4,
        redshift: 0.05,
        wcs,
      };

      const insp = new Observatory2DInspector({
        scopeId: 'test-ds9-slit-rt',
        enablePvSlit: false,
        isHostOpen: () => true,
        getActiveMap: () => map,
        onRedraw: () => {},
      });

      try {
        for (const frame of ['image', 'physical', 'fk5', 'icrs'] as const) {
          insp.clearRegions();
          insp.addRegion({
            kind: 'slit',
            x0: 12.5,
            y0: 20.5,
            x1: 50.5,
            y1: 42.5,
            width_px: 4.5,
            color: 'cyan',
            label: 'MajorAxis',
            exclude: true,
          });
          insp.addRegion({
            kind: 'circle',
            cx: 32.5,
            cy: 32.5,
            r: 8.0,
            color: 'yellow',
            label: 'Nucleus',
            exclude: true,
          });

          const internals = insp as unknown as {
            ds9CoordFrame: string;
            ds9Textarea: HTMLTextAreaElement;
            refreshDs9ExportText: () => void;
          };
          internals.ds9CoordFrame = frame;
          internals.refreshDs9ExportText();
          const exported = internals.ds9Textarea.value;

          assert.ok(exported.includes(`\n${frame}\n`), `${frame}: header must declare frame`);
          assert.ok(exported.includes('-line('), `${frame}: excluded slit must retain '-' prefix`);
          assert.ok(exported.includes('color=cyan'), `${frame}: slit color must survive export`);
          assert.ok(exported.includes('text={MajorAxis}'), `${frame}: slit label must survive export`);
          assert.ok(exported.includes('-circle('), `${frame}: excluded circle must retain '-' prefix`);

          const ok = insp.importDs9Text(exported, { notify: false });
          assert.equal(ok, true, `${frame}: re-import of exported DS9 text must succeed`);
          const got = insp.getRegions();
          assert.equal(got.length, 2, `${frame}: must recover both regions`);

          const gotSlit = got[0];
          assert.equal(gotSlit.kind, 'slit');
          if (gotSlit.kind === 'slit') {
            assert.ok(Math.abs(gotSlit.x0 - 12.5) < 0.05, `${frame}: slit x0 mismatch ${gotSlit.x0}`);
            assert.ok(Math.abs(gotSlit.y0 - 20.5) < 0.05, `${frame}: slit y0 mismatch ${gotSlit.y0}`);
            assert.ok(Math.abs(gotSlit.x1 - 50.5) < 0.05, `${frame}: slit x1 mismatch ${gotSlit.x1}`);
            assert.ok(Math.abs(gotSlit.y1 - 42.5) < 0.05, `${frame}: slit y1 mismatch ${gotSlit.y1}`);
            assert.ok(Math.abs(gotSlit.width_px - 4.5) < 0.05, `${frame}: slit width mismatch ${gotSlit.width_px}`);
            assert.equal(gotSlit.color, 'cyan');
            assert.equal(gotSlit.label, 'MajorAxis');
            assert.equal(gotSlit.exclude, true);
          }

          const gotCircle = got[1];
          assert.equal(gotCircle.kind, 'circle');
          assert.equal(gotCircle.color, 'yellow');
          assert.equal(gotCircle.label, 'Nucleus');
          assert.equal(gotCircle.exclude, true);
        }

        // Direct fitsObservatoryMath parseDs9Regions / exportDs9Regions exclude parity
        const directText = exportDs9Regions(
          [
            {
              kind: 'slit',
              x0: 10,
              y0: 15,
              x1: 40,
              y1: 35,
              width_px: 3,
              color: 'magenta',
              label: 'Outflow',
              exclude: true,
            },
          ],
          { frame: 'fk5', wcs },
        );
        assert.ok(directText.includes('-line('));
        const parsedDirect = parseDs9Regions(directText, wcs);
        assert.equal(parsedDirect.regions.length, 1);
        const slitDirect = parsedDirect.regions[0];
        assert.equal(slitDirect.kind, 'slit');
        assert.equal(slitDirect.exclude, true);
        assert.equal(slitDirect.color, 'magenta');
        assert.equal(slitDirect.label, 'Outflow');
      } finally {
        insp.destroy();
      }
    });
  });
});
