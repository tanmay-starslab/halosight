import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { CATALOG_OBJECTS, SCALE_ORDER, SCALES, ensureFullCatalogLoaded, scaleObjectLabel } from '../catalog';

const UI_SRC = resolve(process.cwd(), 'src');
const read = (rel: string) => readFileSync(resolve(UI_SRC, rel), 'utf8');

test('scaleObjectLabel uses the singular for exactly one object', () => {
  assert.equal(scaleObjectLabel('ICM', 1), '1 cluster');
  assert.equal(scaleObjectLabel('ICM', 382), '382 clusters');
  assert.equal(scaleObjectLabel('CGM', 1), '1 galaxy');
  assert.equal(scaleObjectLabel('CGM', 3), '3 galaxies');
  assert.equal(scaleObjectLabel('IGM', 1), '1 volume');
  assert.equal(scaleObjectLabel('ISM', 0), '0 regimes');
});

test('scale metadata carries no hard-coded object counts', () => {
  for (const id of SCALE_ORDER) {
    assert.ok(!('objectCount' in SCALES[id]), `${id} must not hard-code an object count`);
  }
});

test('box-length labels exist only for ISM/IGM volumes, which the rail card labels Box, not Mass', async () => {
  await ensureFullCatalogLoaded();
  for (const obj of CATALOG_OBJECTS) {
    const isLength = obj.massLabel.startsWith('L =');
    assert.equal(isLength, obj.scale === 'ISM' || obj.scale === 'IGM', `${obj.id}: ${obj.massLabel}`);
  }
  const rail = read('components/ScaleRail.ts');
  assert.ok(
    rail.includes("obj.massLabel.startsWith('L =') ? 'Box' : Number.isFinite(objectLogMass(obj)) ? 'Mass' : 'Type'"),
  );
});

test('scale rail has no count badges, static counts or stale toolkit numbers', () => {
  const rail = read('components/ScaleRail.ts');
  assert.ok(!rail.includes('rail-scale-count'), 'per-scale count badge must stay removed');
  assert.ok(!/\bobjectCount\b/.test(rail), 'counts must come from the loaded catalog');
  assert.ok(!/data-slot="object-count">\s*\d/.test(rail), 'object count placeholder must not be a static number');
  for (const rel of ['components/ScaleRail.ts', 'state/workspaceRouter.ts']) {
    assert.ok(!/\b\d+ (Dual-Engine )?Toolkits\b/.test(read(rel)), `${rel} must not hard-code a toolkit count`);
  }
});

test('toolkit card actions wrap below the title instead of squeezing it', () => {
  const css = read('styles/labs-hub-modal.css');
  const top = css.match(/\.labs-hub-toolkit-top\s*\{([^}]*)\}/);
  assert.ok(top && /flex-wrap:\s*wrap/.test(top[1]));
  const open = css.match(/\.labs-hub-toolkit-open\s*\{([^}]*)\}/);
  assert.ok(open && /flex:\s*1 1 200px/.test(open[1]));
});

test('header object chip has a fixed width so the centred view tabs never move', () => {
  const css = read('styles/studio.css');
  const chip = css.match(/\n\.header-breadcrumb\s*\{([^}]*)\}/);
  assert.ok(chip && /\n\s*width:\s*240px;/.test(chip[1]) && /max-width:\s*240px/.test(chip[1]));
});

test('phone header wraps to two rows instead of a hidden sideways scroller', () => {
  const header = read('components/TopHeader.ts');
  const block = header.slice(header.indexOf('@media (max-width: 900px)'));
  assert.ok(block.length > 0 && /flex-wrap:\s*wrap/.test(block), 'header must wrap below 900px');
  assert.ok(/overflow:\s*visible/.test(block) && /flex-basis:\s*100%/.test(block));
  assert.ok(/grid-template-rows:\s*auto minmax\(0, 1fr\) auto !important/.test(block), 'shell row must grow with the header');
  const bar = read('components/WorkspaceBar.ts');
  const phone = bar.slice(bar.indexOf('@media (max-width: 720px)'));
  // Labels are visually hidden, never display:none, so each tab keeps its accessible name.
  assert.ok(/\.cgs-ws-tab > span \{[^}]*clip: rect\(0 0 0 0\)/.test(phone));
});

test('SCALES.CGM.statsLabel matches distinct suite and galaxy counts in catalog_901.json', async () => {
  await ensureFullCatalogLoaded();
  const cgmObjects = CATALOG_OBJECTS.filter((o) => o.scale === 'CGM');
  const distinctSuites = new Set(cgmObjects.map((o) => o.suite)).size;
  assert.equal(SCALES.CGM.statsLabel, `${cgmObjects.length} galaxies, ${distinctSuites} suites`);
});

test('2D profiler and region-stats cards stack on phones', () => {
  const css = read('styles/observatory-2d-inspector.css');
  const block = css.slice(css.lastIndexOf('@media (max-width: 600px)'));
  assert.ok(/\.obs2d-drawer \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/.test(block));
});
