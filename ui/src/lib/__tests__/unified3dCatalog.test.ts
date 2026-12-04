import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

describe('unified3d hostedCatalogRows', () => {
  // scripts/run-tests.mjs runs the bundled tests with cwd = ui/.
  const repo = resolve(process.cwd(), '..');
  const html = readFileSync(resolve(repo, 'portals/unified3d/index.html'), 'utf8');
  const src = html.match(/function hostedCatalogRows\(raw\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(src, 'hostedCatalogRows not found in portals/unified3d/index.html');
  const hostedCatalogRows = new Function(`${src}; return hostedCatalogRows;`)() as (raw: unknown) => unknown[];

  it('reads the v2 `entries` key of a real hosted catalog', () => {
    const catalog = JSON.parse(readFileSync(resolve(repo, 'portals/cgm/data/catalog.json'), 'utf8'));
    assert.ok(catalog.entries.length > 0);
    assert.equal(hostedCatalogRows(catalog).length, catalog.entries.length);
  });

  it('every shipped catalog row has an id and finite 3D endpoints', () => {
    const catalog = JSON.parse(readFileSync(resolve(repo, 'portals/cgm/data/catalog.json'), 'utf8'));
    const vec3 = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
    for (const row of hostedCatalogRows(catalog) as Array<Record<string, unknown>>) {
      assert.ok(typeof row.id === 'string' && row.id.length > 0, 'row without id');
      assert.ok(vec3(row.p0) && vec3(row.p1), `${row.id}: p0/p1 missing or not finite`);
    }
  });

  it('loadHostedCatalog keeps every row of the catalog', () => {
    const load = html.match(/async loadHostedCatalog\(\) \{[\s\S]*?\n {2}\}/)?.[0];
    assert.ok(load, 'loadHostedCatalog not found');
    assert.match(load, /hostedCatalogRows\(raw\)/);
    assert.doesNotMatch(load, /\.slice\(/);
  });

  it('still accepts legacy `sightlines` and bare arrays', () => {
    assert.equal(hostedCatalogRows({ sightlines: [{ id: 'a' }] }).length, 1);
    assert.equal(hostedCatalogRows([{ id: 'a' }, { id: 'b' }]).length, 2);
    assert.equal(hostedCatalogRows({}).length, 0);
  });
});
