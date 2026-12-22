import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CATALOG_OBJECTS,
  CATALOG_TOTAL_COUNT,
  ISM_DEFAULT_ID,
  RETIRED_ISM_PRESET_IDS,
  ensureFullCatalogLoaded,
  isRetiredPresetId,
  resolveRetiredPreset,
  takeRetiredPresetNote,
} from '../catalog';
import { shortSuiteLabel } from '../../lib/objectFilter';

const HF = 'https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/';

test('the ISM picker lists the ten real bundles only, each with its provenance', async () => {
  // Before hydration the seed already opens the real default object for the ISM scale.
  assert.equal(CATALOG_OBJECTS.find((o) => o.scale === 'ISM')?.id, ISM_DEFAULT_ID);
  await ensureFullCatalogLoaded();
  assert.equal(CATALOG_OBJECTS.length, CATALOG_TOTAL_COUNT);
  const ism = CATALOG_OBJECTS.filter((o) => o.scale === 'ISM');
  assert.equal(ism.length, 10);
  assert.equal(ism[0].id, ISM_DEFAULT_ID);
  for (const o of ism) {
    assert.ok(o.provenance, `${o.id}: provenance`);
    for (const k of ['family', 'code', 'physics', 'time', 'paper', 'licence'] as const) {
      assert.ok(o.provenance[k].trim(), `${o.id}: provenance.${k}`);
    }
    assert.equal(o.provenance.licence, 'CC-BY-4.0');
    // No precomputed sightline library, and nothing invented for a gas box.
    assert.equal(o.nRays, 0);
    assert.equal(o.mstar, undefined);
    assert.equal(o.m200c, undefined);
    assert.equal(o.sfr, undefined);
    assert.ok(Number.isInteger(o.cells) && o.cells > 0 && o.cells !== 8_388_608, `${o.id}: real cell count`);
    // Cells, upload manifest and cubes live in the object's own hosted directory.
    assert.equal(o.baseUrl, `${HF}${o.rawId}/`);
    assert.equal(o.vizBaseUrl, `${HF}${o.rawId}/viz/`);
    const short = shortSuiteLabel(o.suite);
    assert.ok(short.length <= 18 && !short.endsWith('…'), `${o.id}: suite label "${short}"`);
  }
  // The default object's manifest is bundled (a byte-identical copy of the hosted one); the others are fetched.
  assert.equal(ism[0].vizManifestUrl, '/portals/ism/data/viz/manifest_v2.json');
  assert.equal(ism[1].vizManifestUrl, `${HF}${ism[1].rawId}/viz/manifest_v2.json`);
});

test('ISM box sizes are true lengths, from a 2 pc cloud to a 40 kpc patch', async () => {
  await ensureFullCatalogLoaded();
  const by = (raw: string) => {
    const o = CATALOG_OBJECTS.find((x) => x.rawId === raw);
    assert.ok(o, raw);
    return o;
  };
  // 2 pc: the retired preset heuristic (values under 5 were kpc half-boxes) would have shown 4000 pc.
  const cloud = by('bundle_dhandha_m57_s1000');
  assert.equal(cloud.boxSize, 2);
  assert.equal(cloud.unit, 'pc');
  assert.equal(cloud.massLabel, 'L = 2 pc');
  const patch = by('cosmicgrain_cg10_z0');
  assert.equal(patch.boxSize, 40000);
  assert.equal(patch.massLabel, 'L = 40.0 kpc');
  assert.equal(by('wibking_mhd570_solar_circle').massLabel, 'L = 4.0 kpc');
  const blast = by('supernova_explosion_64_t29');
  assert.equal(blast.massLabel, 'L = 60 pc');
  assert.equal(blast.cells, 262144);
  assert.equal(blast.provenance?.time, 't = 0.10 Myr');
});

test('a retired preset id opens the default real object and queues one plain note', async () => {
  await ensureFullCatalogLoaded();
  assert.equal(takeRetiredPresetNote(), null);
  // All six, by name: the loop below reads the list itself, so a dropped id would go unseen.
  assert.deepEqual(
    [...RETIRED_ISM_PRESET_IDS],
    ['RTML_50pc', 'CloudCrush_200pc', 'GMC_STARFORGE_20pc', 'Superbubble_500pc', 'ShatteringMist_10pc', 'ISM_1kpc'],
  );
  for (const id of [...RETIRED_ISM_PRESET_IDS,'ism-RTML_50pc', 'ISM-superbubble_500PC', ' ism-ISM_1kpc ']) {
    assert.ok(isRetiredPresetId(id), id);
    assert.equal(
      CATALOG_OBJECTS.find((o) => o.id === id.trim() || o.rawId === id.trim()),
      undefined,
      `${id} must not be a catalog object`,
    );
    const obj = resolveRetiredPreset(id);
    assert.equal(obj?.id, ISM_DEFAULT_ID);
    assert.equal(takeRetiredPresetNote(), `This preset was retired; showing ${obj?.name}`);
    assert.equal(takeRetiredPresetNote(), null, 'the note is shown once');
  }
  for (const id of [ISM_DEFAULT_ID, 'cgm-488530', 'RTML', '', null, undefined]) {
    assert.equal(isRetiredPresetId(id), false);
    assert.equal(resolveRetiredPreset(id), null);
  }
  assert.equal(takeRetiredPresetNote(), null);
});

test('no sightline library is fetched for an object that has none', async () => {
  const { resolveHostedBaseUrl, resolveHostedLibraryBaseUrl } = await import('../../api/coreClient');
  await ensureFullCatalogLoaded();
  const ism = CATALOG_OBJECTS.find((o) => o.id === ISM_DEFAULT_ID);
  const cgm = CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530');
  assert.ok(ism && cgm);
  // still a hosted object (cells, cubes), but with no catalog.json, s/*.bin or components.json to ask for
  assert.equal(resolveHostedBaseUrl(ism), `${HF}supernova_explosion_64_t29/`);
  assert.equal(resolveHostedLibraryBaseUrl(ism), null);
  assert.equal(resolveHostedLibraryBaseUrl(cgm), resolveHostedBaseUrl(cgm));
  assert.equal(resolveHostedLibraryBaseUrl(cgm), '/portals/cgm/data/');
});
