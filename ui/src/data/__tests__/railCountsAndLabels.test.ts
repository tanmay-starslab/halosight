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
  assert.ok(rail.includes("obj.massLabel.startsWith('L =') ? 'Box' : 'Mass'"));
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
