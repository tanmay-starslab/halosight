import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lut } from '../../engine/colormaps';
import {
  DEFAULT_MAP_STATE,
  buildMapFields,
  buildMapRequest,
  depositionApplies,
  ionSourceTag,
  lutOffset,
  mapErrorText,
  weightApplies,
} from '../mapRequest';

const fields = buildMapFields(['HI', 'MgII', 'OVI', 'OVI']);

describe('map request builder', () => {
  it('labels ion maps with their ionization source', () => {
    assert.equal(ionSourceTag({ field: 'OVI', model: 'c23-fg20' }), 'CLOUDY c23.01 FG20');
    assert.equal(ionSourceTag({ field: 'HI', model: 'c17-fg11', hi_source: 'cloudy_table' }), 'CLOUDY c17.03 FG11');
    assert.equal(ionSourceTag({ field: 'HI', model: 'c23-fg20', hi_source: 'snapshot_x_HI' }), 'snapshot x(H I)');
    assert.equal(ionSourceTag({ field: 'HI', model: 'c17-fg11', hi_source: 'eeos_sh03_br06' }), 'SH03 eEOS x(H I)');
    assert.equal(ionSourceTag({ field: 'nH', model: 'c23-fg20' }), '');
    assert.equal(ionSourceTag({ field: 'T', model: 'c17-fg11' }), '');
  });

  it('passes the object scale only when known', () => {
    assert.equal(buildMapRequest(DEFAULT_MAP_STATE, fields, 'ICM').scale, 'ICM');
    assert.equal('scale' in buildMapRequest(DEFAULT_MAP_STATE, fields), false);
  });

  it('turns network and non-JSON failures into an offline message', () => {
    assert.equal(mapErrorText(new TypeError('Failed to fetch')), 'Maps need the local server');
    assert.equal(mapErrorText(new SyntaxError('Unexpected token <')), 'Maps need the local server');
    assert.equal(mapErrorText(new Error('bad field')), 'bad field');
  });

  it('lists each ion once with spaced labels', () => {
    const ions = fields.filter((f) => f.extensive && f.value !== 'nH');
    assert.deepEqual(
      ions.map((f) => f.label),
      ['H I', 'Mg II', 'O VI'],
    );
  });

  it('defaults to a face-on gas column two virial radii wide', () => {
    const body = buildMapRequest(DEFAULT_MAP_STATE, fields);
    assert.equal(body.field, 'nH');
    assert.equal(body.method, 'column');
    assert.equal(body.view, 'face');
    assert.equal(body.width_rvir, 2);
    assert.equal(weightApplies(body), false);
  });

  it('projects intensive fields as weighted means', () => {
    const body = buildMapRequest({ ...DEFAULT_MAP_STATE, field: 'T', weight: 'volume' }, fields);
    assert.equal(body.method, 'weighted');
    assert.equal(body.weight, 'volume');
    assert.equal(weightApplies(body), true);
  });

  it('keeps slice and extreme projections and guards dispersion maxIP', () => {
    assert.equal(buildMapRequest({ ...DEFAULT_MAP_STATE, method: 'slice' }, fields).method, 'slice');
    assert.equal(buildMapRequest({ ...DEFAULT_MAP_STATE, method: 'maxip' }, fields).method, 'maxip');
    const sig = buildMapRequest({ ...DEFAULT_MAP_STATE, field: 'velsigma_los', method: 'maxip' }, fields);
    assert.equal(sig.method, 'weighted');
  });

  it('clamps width and pixel count to server caps', () => {
    const body = buildMapRequest({ ...DEFAULT_MAP_STATE, widthRvir: 99, nPix: 5000 }, fields);
    assert.equal(body.width_rvir, 20);
    assert.equal(body.n_pix, 512);
  });

  it('indexes the RGBA colormap on a 4-byte stride', () => {
    const table = lut('inferno');
    assert.equal(lutOffset(0, 0, 1), 0);
    assert.equal(lutOffset(1, 0, 1), table.length - 4);
    assert.equal(lutOffset(5, 0, 1), table.length - 4);
    assert.equal(lutOffset(0.5, 0, 1) % 4, 0);
    assert.equal(lutOffset(3, 2, 2), 0);
  });

  it('guards non-finite inputs and overflowed ranges in lutOffset', () => {
    assert.equal(lutOffset(Number.NaN, 0, 1), 0);
    assert.equal(lutOffset(Number.POSITIVE_INFINITY, 0, 1), 0);
    assert.equal(lutOffset(0.5, Number.NaN, 1), 0);
    assert.equal(lutOffset(0.5, 0, Number.POSITIVE_INFINITY), 0);
    assert.equal(lutOffset(0.5, Number.NEGATIVE_INFINITY, 1), 0);
    // Extreme finite bounds where hi - lo overflows to Infinity
    assert.equal(lutOffset(1e308, -1e308, 1e308), 0);
    assert.equal(Number.isFinite(lutOffset(1e308, -1e308, 1e308)), true);
  });

  it('omits deposition for fast default and forwards exact deposition when selected', () => {
    const fastBody = buildMapRequest(DEFAULT_MAP_STATE, fields);
    assert.equal('deposition' in fastBody, false);
    assert.equal(depositionApplies(fastBody), true);

    const exactBody = buildMapRequest({ ...DEFAULT_MAP_STATE, deposition: 'exact_cubic' }, fields);
    assert.equal(exactBody.deposition, 'exact_cubic');
    assert.equal(depositionApplies(exactBody), true);

    const maxBody = buildMapRequest({ ...DEFAULT_MAP_STATE, method: 'maxip' }, fields);
    assert.equal(depositionApplies(maxBody), false);
  });
});
