import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded } from '../../data/catalog';

describe('unified3d hostedCatalogRows & mapHostedCatalogRow', () => {
  // scripts/run-tests.mjs runs the bundled tests with cwd = ui/.
  const repo = resolve(process.cwd(), '..');
  const html = readFileSync(resolve(repo, 'portals/unified3d/index.html'), 'utf8');
  const rowsSrc = html.match(/function hostedCatalogRows\(raw\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(rowsSrc, 'hostedCatalogRows not found in portals/unified3d/index.html');
  const hostedCatalogRows = new Function(`${rowsSrc}; return hostedCatalogRows;`)() as (raw: unknown) => unknown[];

  const mapSrc = html.match(/function mapHostedCatalogRow\(row, idx, halfKpc\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(mapSrc, 'mapHostedCatalogRow not found in portals/unified3d/index.html');
  const mapHostedCatalogRow = new Function(
    'rayEndpoints',
    `const sentHalfBoxKpc = null; ${mapSrc}; return mapHostedCatalogRow;`,
  )((halfKpc: number, impactB: number) => ({
    p0: [0, 0, -halfKpc],
    p1: [0, 0, halfKpc],
    b_kpc: impactB * halfKpc,
  })) as (row: Record<string, unknown>, idx: number, halfKpc: number) => Record<string, unknown>;

  const PORTAL_SCALES = [
    { scale: 'ism', defaultId: 'ism-supernova_explosion_64_t29', halfKpc: 0.03 },
    { scale: 'cgm', defaultId: 'cgm-488530', halfKpc: 246.4 },
    { scale: 'icm', defaultId: 'icm-tngc_h14258311', halfKpc: 1877.1 },
    { scale: 'igm', defaultId: 'igm-simba100_cosmic_web', halfKpc: 18382.35 },
  ] as const;

  it('reads the v2 `entries` key of all 4 shipped portal catalogs (ISM, CGM, ICM, IGM)', () => {
    for (const { scale } of PORTAL_SCALES) {
      const catPath = resolve(repo, `portals/${scale}/data/catalog.json`);
      const manPath = resolve(repo, `portals/${scale}/data/viz/manifest_v2.json`);
      assert.ok(existsSync(manPath), `missing ${manPath}`);
      if (scale === 'ism') {
        // ISM: the picker objects are real cell bundles with no precomputed sightline library, so none is bundled.
        assert.equal(existsSync(catPath), false, 'portals/ism/data/catalog.json must not exist');
        continue;
      }
      assert.ok(existsSync(catPath), `missing ${catPath}`);
      const catalog = JSON.parse(readFileSync(catPath, 'utf8'));
      const rows = hostedCatalogRows(catalog);
      assert.ok(rows.length > 0, `portals/${scale}/data/catalog.json must have rows`);
      assert.equal(rows.length, catalog.entries.length);
    }
  });

  it('every shipped catalog row across all 4 scales has an id and finite 3D endpoints', () => {
    const vec3 = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
    for (const { scale } of PORTAL_SCALES) {
      if (scale === 'ism') continue; // no ISM sightline catalogue is bundled
      const catalog = JSON.parse(readFileSync(resolve(repo, `portals/${scale}/data/catalog.json`), 'utf8'));
      for (const row of hostedCatalogRows(catalog) as Array<Record<string, unknown>>) {
        assert.ok(typeof row.id === 'string' && row.id.length > 0, `${scale}: row without id`);
        assert.ok(vec3(row.p0) && vec3(row.p1), `${scale}/${row.id}: p0/p1 missing or not finite`);
      }
    }
  });

  it('mapHostedCatalogRow preserves row.inclination_deg for ICM/IGM and unclamped impactB for ISM/IGM', () => {
    // ICM: row.inclination_deg includes 0.0 and non-64 values — must not fall back to 64
    const icmCatalog = JSON.parse(readFileSync(resolve(repo, 'portals/icm/data/catalog.json'), 'utf8'));
    const icmRows = hostedCatalogRows(icmCatalog) as Array<Record<string, unknown>>;
    const icmMapped = icmRows.map((r, i) => mapHostedCatalogRow(r, i, 1877.1));
    assert.ok(
      icmMapped.some((r) => r.inclinationDeg === 0),
      'ICM must preserve inclination_deg = 0 without falling back to 64',
    );
    for (let i = 0; i < icmRows.length; i++) {
      if (typeof icmRows[i].inclination_deg === 'number') {
        assert.equal(icmMapped[i].inclinationDeg, icmRows[i].inclination_deg);
      }
    }

    // IGM: row.inclination_deg preserved and outer sightlines (b_kpc / r200 > 0.95, up to >5) not clamped to 0.95
    const igmCatalog = JSON.parse(readFileSync(resolve(repo, 'portals/igm/data/catalog.json'), 'utf8'));
    const igmRows = hostedCatalogRows(igmCatalog) as Array<Record<string, unknown>>;
    const igmMapped = igmRows.map((r, i) => mapHostedCatalogRow(r, i, 18382.35));
    assert.ok(
      igmMapped.some((r) => Number(r.impactB) > 1.0),
      'IGM outer sightlines must preserve impactB > 1.0 without clamping to 0.95',
    );
    for (let i = 0; i < igmRows.length; i++) {
      if (typeof igmRows[i].inclination_deg === 'number') {
        assert.equal(igmMapped[i].inclinationDeg, igmRows[i].inclination_deg);
      }
    }

    // ISM: zero-impact sightlines (b_kpc = 0.0) must keep impactB === 0, not clamped up to 0.02
    // (no ISM sightline catalogue is bundled, so the rows are written here: a 60 pc box, half 0.03 kpc)
    const ismRows: Array<Record<string, unknown>> = [
      { id: 'edge_i000', orientation: 'edge', b_kpc: 0.0, azimuth_deg: 0.0 },
      { id: 'edge_i001', orientation: 'edge', b_kpc: 0.012, azimuth_deg: 90.0 },
    ];
    const ismMapped = ismRows.map((r, i) => mapHostedCatalogRow(r, i, 0.03));
    assert.ok(
      ismMapped.some((r) => r.impactB === 0),
      'ISM zero-impact sightlines must preserve impactB === 0 without clamping up to 0.02',
    );

    // Explicit synthetic check for fallback precedence: inclination_deg > inc_deg > theta_deg > 64
    assert.equal(mapHostedCatalogRow({ id: 'a', inclination_deg: 12.5, inc_deg: 30, b_kpc: 0 }, 0, 100).inclinationDeg, 12.5);
    assert.equal(mapHostedCatalogRow({ id: 'b', inc_deg: 30, theta_deg: 45, b_kpc: 250 }, 1, 100).inclinationDeg, 30);
    assert.equal(mapHostedCatalogRow({ id: 'b', inc_deg: 30, b_kpc: 250 }, 1, 100).impactB, 2.5);
    assert.equal(mapHostedCatalogRow({ id: 'c', theta_deg: 45, b_kpc: 0 }, 2, 100).inclinationDeg, 45);
    assert.equal(mapHostedCatalogRow({ id: 'd', b_kpc: 0 }, 3, 100).inclinationDeg, 64);
  });

  it('loadHostedCatalog keeps every row of the catalog and delegates to mapHostedCatalogRow', () => {
    const load = html.match(/async loadHostedCatalog\(\) \{[\s\S]*?\n {2}\}/)?.[0];
    assert.ok(load, 'loadHostedCatalog not found');
    assert.match(load, /hostedCatalogRows\(raw\)/);
    assert.match(load, /mapHostedCatalogRow\(row, idx, r200\)/);
    assert.doesNotMatch(load, /\.slice\(/);
  });

  it('all 4 bundled portal defaults resolve offline /portals/<scale>/data/ paths and catalog_901.json has clean massLabels', async () => {
    await ensureFullCatalogLoaded();
    for (const { scale, defaultId } of PORTAL_SCALES) {
      const obj = CATALOG_OBJECTS.find((o) => o.id === defaultId);
      assert.ok(obj, `missing default object ${defaultId}`);
      if (scale === 'ism') {
        // real cell bundle: no bundled sightline library, the cells live in the hosted object directory
        assert.equal(
          obj.baseUrl,
          'https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/supernova_explosion_64_t29/',
        );
        assert.equal(obj.nRays, 0);
      } else {
        assert.equal(obj.baseUrl, `/portals/${scale}/data/`);
      }
      assert.equal(obj.vizManifestUrl, `/portals/${scale}/data/viz/manifest_v2.json`);
    }

    const rawCatalog = JSON.parse(readFileSync(resolve(repo, 'ui/src/data/catalog_901.json'), 'utf8')) as Array<{
      id: string;
      massLabel?: string;
    }>;
    assert.equal(rawCatalog.length, 945);
    for (const entry of rawCatalog) {
      assert.ok(
        !/10\^\d{3,}/.test(entry.massLabel ?? ''),
        `${entry.id}: raw catalog_901.json massLabel must not contain un-logged linear mass (${entry.massLabel})`,
      );
    }
  });

  it('still accepts legacy `sightlines` and bare arrays', () => {
    assert.equal(hostedCatalogRows({ sightlines: [{ id: 'a' }] }).length, 1);
    assert.equal(hostedCatalogRows([{ id: 'a' }, { id: 'b' }]).length, 2);
    assert.equal(hostedCatalogRows({}).length, 0);
  });
});
