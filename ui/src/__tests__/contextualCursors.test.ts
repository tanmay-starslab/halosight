import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { Window } from 'happy-dom';
import {
  ALL_CURSOR_TOKENS,
  getElementCursor,
  lockGlobalCursor,
  resolve2DMapCursor,
  resolve3DCursor,
  resolveAnalysisCursor,
  resolveModalHeaderCursor,
  resolveSpectraCursor,
  resolveSplitterCursor,
  setElementCursor,
} from '../lib/cursorState';

test('setElementCursor sets data-cursor, clears fighting inline style.cursor, and resets on default', () => {
  const win = new Window();
  const el = win.document.createElement('canvas') as unknown as HTMLElement;
  el.style.cursor = 'wait';

  setElementCursor(el, 'grab');
  assert.equal(el.dataset.cursor, 'grab');
  assert.equal(el.style.cursor, '');
  assert.equal(getElementCursor(el), 'grab');

  setElementCursor(el, 'grabbing');
  assert.equal(el.dataset.cursor, 'grabbing');
  assert.equal(getElementCursor(el), 'grabbing');

  setElementCursor(el, 'default');
  assert.equal(el.dataset.cursor, undefined);
  assert.equal(getElementCursor(el), 'default');
});

test('lockGlobalCursor sets and clears documentElement data-cursor-lock', () => {
  const win = new Window();
  const doc = win.document as unknown as Document;

  lockGlobalCursor('col-resize', doc);
  assert.equal(doc.documentElement.dataset.cursorLock, 'col-resize');

  lockGlobalCursor('grabbing', doc);
  assert.equal(doc.documentElement.dataset.cursorLock, 'grabbing');

  lockGlobalCursor(null, doc);
  assert.equal(doc.documentElement.dataset.cursorLock, undefined);
});

test('3D pane cursor state transitions (grab, grabbing, crosshair, pointer)', () => {
  assert.equal(resolve3DCursor({}), 'grab');
  assert.equal(resolve3DCursor({ dragging: true }), 'grabbing');
  assert.equal(resolve3DCursor({ hoveringMarker: true }), 'pointer');
  assert.equal(resolve3DCursor({ crosshairMode: true }), 'crosshair');
  // Crosshair mode (two-point ray / ROI / measurement) takes precedence over hover and drag
  assert.equal(resolve3DCursor({ crosshairMode: true, dragging: true, hoveringMarker: true }), 'crosshair');
  // Active orbit/pan drag takes precedence over marker hover
  assert.equal(resolve3DCursor({ dragging: true, hoveringMarker: true }), 'grabbing');
});

test('2D Maps pane cursor state transitions (grab, grabbing, crosshair, zoom, move, resize, pointer)', () => {
  assert.equal(resolve2DMapCursor({ tool: 'cursor', panning: true }), 'grabbing');
  assert.equal(resolve2DMapCursor({ tool: 'cursor', canPan: true, inMapRect: true }), 'grab');
  assert.equal(resolve2DMapCursor({ tool: 'cursor', canPan: true, inMapRect: false }), 'default');
  assert.equal(resolve2DMapCursor({ tool: 'circle', inMapRect: true }), 'crosshair');
  assert.equal(resolve2DMapCursor({ tool: 'annulus', inMapRect: true }), 'crosshair');
  assert.equal(resolve2DMapCursor({ tool: 'box', inMapRect: true }), 'crosshair');
  assert.equal(resolve2DMapCursor({ tool: 'polygon', inMapRect: true }), 'crosshair');
  assert.equal(resolve2DMapCursor({ tool: 'slit', inMapRect: true }), 'crosshair');
  assert.equal(resolve2DMapCursor({ tool: 'ruler', inMapRect: true }), 'crosshair');
  assert.equal(resolve2DMapCursor({ tool: 'sightline', inMapRect: true }), 'crosshair');
  assert.equal(resolve2DMapCursor({ tool: 'cursor', zoomTool: 'in', inMapRect: true }), 'zoom-in');
  assert.equal(resolve2DMapCursor({ tool: 'cursor', zoomTool: 'out', inMapRect: true }), 'zoom-out');
  assert.equal(resolve2DMapCursor({ tool: 'cursor', apertureHandle: 'move', inMapRect: true }), 'move');
  assert.equal(resolve2DMapCursor({ tool: 'cursor', apertureHandle: 'resize', inMapRect: true }), 'nwse-resize');
  assert.equal(resolve2DMapCursor({ tool: 'cursor', hoveringMarker: true, inMapRect: true }), 'pointer');
});

test('Spectra pane cursor state transitions (crosshair, col-resize, grab, grabbing, pointer, default)', () => {
  assert.equal(resolveSpectraCursor({ inPlot: true }), 'crosshair');
  assert.equal(resolveSpectraCursor({ handleActive: true, inPlot: true }), 'col-resize');
  assert.equal(resolveSpectraCursor({ panning: true, inPlot: true }), 'grabbing');
  assert.equal(resolveSpectraCursor({ canPan: true, inPlot: true }), 'grab');
  assert.equal(resolveSpectraCursor({ hoveringMarker: true }), 'pointer');
  assert.equal(resolveSpectraCursor({}), 'default');
});

test('Analysis pane cursor state transitions (crosshair, col-resize, grab, grabbing, pointer, help, default)', () => {
  assert.equal(resolveAnalysisCursor({ inPlot: true }), 'crosshair');
  assert.equal(resolveAnalysisCursor({ handleActive: true }), 'col-resize');
  assert.equal(resolveAnalysisCursor({ panning: true }), 'grabbing');
  assert.equal(resolveAnalysisCursor({ canPan: true, inPlot: true }), 'grab');
  assert.equal(resolveAnalysisCursor({ hoveringClickable: true, inPlot: true }), 'pointer');
  assert.equal(resolveAnalysisCursor({ hoveringInfo: true, inPlot: true }), 'help');
  assert.equal(resolveAnalysisCursor({}), 'default');
});

test('Splitter and draggable modal header cursor transitions', () => {
  assert.equal(resolveSplitterCursor('vertical'), 'col-resize');
  assert.equal(resolveSplitterCursor('horizontal'), 'row-resize');
  assert.equal(resolveModalHeaderCursor(false), 'grab');
  assert.equal(resolveModalHeaderCursor(true), 'grabbing');
});

test('contextual-cursors.css covers every CursorToken and unified3d portal defines 3D data-cursor rules', () => {
  const repoRoot = resolve(process.cwd(), '..');
  const css = readFileSync(resolve(repoRoot, 'ui/src/styles/contextual-cursors.css'), 'utf8');
  for (const token of ALL_CURSOR_TOKENS) {
    assert.ok(
      css.includes(`[data-cursor="${token}"]`),
      `contextual-cursors.css must define [data-cursor="${token}"]`,
    );
    assert.ok(
      css.includes(`.cgs-cursor-${token}`),
      `contextual-cursors.css must define .cgs-cursor-${token}`,
    );
  }
  assert.ok(css.includes('data-cursor-lock="grabbing"'));
  assert.ok(css.includes('data-cursor-lock="col-resize"'));
  assert.ok(css.includes('data-cursor-lock="row-resize"'));

  const portalHtml = readFileSync(resolve(repoRoot, 'portals/unified3d/index.html'), 'utf8');
  for (const token of ['grab', 'grabbing', 'crosshair', 'pointer'] as const) {
    assert.ok(
      portalHtml.includes(`#v3d-stage[data-cursor="${token}"]`),
      `portals/unified3d/index.html must define #v3d-stage[data-cursor="${token}"]`,
    );
  }
});

test('setElementCursor, getElementCursor, and lockGlobalCursor reject invalid/prototype tokens and reset stale state', () => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  const el = win.document.createElement('div') as unknown as HTMLElement;

  // Missing element / dataset / documentElement are safe no-ops.
  setElementCursor(null, 'grab');
  setElementCursor(undefined, 'grab');
  setElementCursor({ style: { cursor: 'wait' } } as unknown as HTMLElement, 'grab');
  assert.equal(getElementCursor(null), 'default');
  assert.equal(getElementCursor({} as unknown as HTMLElement), 'default');
  lockGlobalCursor('grabbing', null);
  lockGlobalCursor('grabbing', {} as unknown as Document);

  // Invalid or prototype-key cursor tokens clear stale state instead of poisoning data-cursor.
  el.style.cursor = 'wait';
  setElementCursor(el, 'grab');
  assert.equal(getElementCursor(el), 'grab');

  for (const bad of ['bogus', '__proto__', 'constructor', 'toString', 'url(x)', 123, Number.NaN]) {
    el.style.cursor = 'wait';
    setElementCursor(el, bad as never);
    assert.equal(el.style.cursor, '');
    assert.equal(el.dataset.cursor, undefined);
    assert.equal(getElementCursor(el), 'default');
  }

  // Corrupt data-cursor already present on an element reads back as 'default'.
  el.dataset.cursor = 'toString';
  assert.equal(getElementCursor(el), 'default');

  // Same stale-lock reset safety for lockGlobalCursor.
  lockGlobalCursor('col-resize', doc);
  assert.equal(doc.documentElement.dataset.cursorLock, 'col-resize');
  lockGlobalCursor('__proto__' as never, doc);
  assert.equal(doc.documentElement.dataset.cursorLock, undefined);
  lockGlobalCursor('col-resize', doc);
  lockGlobalCursor('default', doc);
  assert.equal(doc.documentElement.dataset.cursorLock, undefined);
});

test('cursor resolvers handle null/corrupt state, unknown/prototype tools, and non-boolean flags safely', () => {
  assert.equal(resolve3DCursor(null as never), 'grab');
  assert.equal(resolve3DCursor({ crosshairMode: 'true' as never, dragging: 'yes' as never }), 'grab');

  assert.equal(resolve2DMapCursor(null as never), 'default');
  assert.equal(resolve2DMapCursor({ tool: 'unknown' as never, inMapRect: true }), 'default');
  assert.equal(resolve2DMapCursor({ tool: '__proto__' as never, inMapRect: true }), 'default');
  assert.equal(resolve2DMapCursor({ tool: 'toString' as never, inMapRect: true }), 'default');
  assert.equal(
    resolve2DMapCursor({ tool: 'cursor', panning: 'true' as never, canPan: 'true' as never, inMapRect: true }),
    'crosshair',
  );

  assert.equal(resolveSpectraCursor(null as never), 'default');
  assert.equal(
    resolveSpectraCursor({ handleActive: 'true' as never, inPlot: 'true' as never }),
    'default',
  );

  assert.equal(resolveAnalysisCursor(null as never), 'default');
  assert.equal(
    resolveAnalysisCursor({ hoveringClickable: 'true' as never, hoveringInfo: 'yes' as never, inPlot: true }),
    'crosshair',
  );

  assert.equal(resolveSplitterCursor('unknown' as never), 'col-resize');
  assert.equal(resolveModalHeaderCursor('true' as never), 'grab');
});
