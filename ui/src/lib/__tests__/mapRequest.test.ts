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

  it('guards NaN, Infinity, zero, negative, and fractional box sizes and resolutions', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const b = buildMapRequest({ ...DEFAULT_MAP_STATE, widthRvir: bad, nPix: bad }, fields);
      assert.equal(b.width_rvir, DEFAULT_MAP_STATE.widthRvir);
      assert.equal(b.n_pix, DEFAULT_MAP_STATE.nPix);
      assert.equal(Number.isFinite(b.width_rvir), true);
      assert.equal(Number.isFinite(b.n_pix), true);
    }
    const zeroBody = buildMapRequest({ ...DEFAULT_MAP_STATE, widthRvir: 0, nPix: 0 }, fields);
    assert.equal(zeroBody.width_rvir, 0.05);
    assert.equal(zeroBody.n_pix, 16);

    const negBody = buildMapRequest({ ...DEFAULT_MAP_STATE, widthRvir: -5, nPix: -64 }, fields);
    assert.equal(negBody.width_rvir, 0.05);
    assert.equal(negBody.n_pix, 16);

    const negZero = buildMapRequest({ ...DEFAULT_MAP_STATE, widthRvir: -0, nPix: -0 }, fields);
    assert.equal(Object.is(negZero.width_rvir, 0.05), true);
    assert.equal(Object.is(negZero.n_pix, 16), true);

    const frac = buildMapRequest({ ...DEFAULT_MAP_STATE, nPix: 127.6 }, fields);
    assert.equal(frac.n_pix, 128);
  });

  it('falls back on invalid fields, methods, weights, views, depositions, and scale strings', () => {
    const dirty = {
      field: '../etc/passwd',
      method: 'diagonal' as unknown as typeof DEFAULT_MAP_STATE.method,
      weight: 'invalid' as unknown as typeof DEFAULT_MAP_STATE.weight,
      view: 'iso' as unknown as typeof DEFAULT_MAP_STATE.view,
      deposition: 'gauss' as unknown as typeof DEFAULT_MAP_STATE.deposition,
      widthRvir: 2,
      nPix: 256,
    };
    const body = buildMapRequest(dirty, fields, '  CGM  ');
    assert.equal(body.field, 'nH');
    assert.equal(body.method, 'column');
    assert.equal(body.weight, 'mass');
    assert.equal(body.view, 'face');
    assert.equal('deposition' in body, false);
    assert.equal(body.scale, 'CGM');

    assert.equal('scale' in buildMapRequest(DEFAULT_MAP_STATE, fields, '   '), false);
    assert.equal('scale' in buildMapRequest(DEFAULT_MAP_STATE, fields, 'CGM\nX-Inject: 1'), false);
    assert.equal('scale' in buildMapRequest(DEFAULT_MAP_STATE, fields, 'CGM\x00'), false);
    assert.equal('scale' in buildMapRequest(DEFAULT_MAP_STATE, fields, 'CGM\x7f'), false);
    assert.equal(buildMapRequest({ ...DEFAULT_MAP_STATE, field: '  T  ' }, fields).field, 'T');
    assert.equal(buildMapRequest({ ...DEFAULT_MAP_STATE, field: '__proto__' }, fields).field, 'nH');
    assert.equal(buildMapRequest(undefined as unknown as typeof DEFAULT_MAP_STATE, fields).field, 'nH');

    // JSON round-trip never produces null numeric fields or unexpected keys
    const roundTripped = JSON.parse(JSON.stringify(buildMapRequest({ ...DEFAULT_MAP_STATE, widthRvir: Number.NaN, nPix: Number.POSITIVE_INFINITY }, fields))) as Record<string, unknown>;
    assert.equal(roundTripped.width_rvir, DEFAULT_MAP_STATE.widthRvir);
    assert.equal(roundTripped.n_pix, DEFAULT_MAP_STATE.nPix);
  });

  it('omits deposition for maxip/minip while preserving it on dispersion fallback to weighted', () => {
    const maxBody = buildMapRequest({ ...DEFAULT_MAP_STATE, method: 'maxip', deposition: 'exact_cubic' }, fields);
    assert.equal('deposition' in maxBody, false);
    const minBody = buildMapRequest({ ...DEFAULT_MAP_STATE, method: 'minip', deposition: 'exact_wendland' }, fields);
    assert.equal('deposition' in minBody, false);
    const dispBody = buildMapRequest({ ...DEFAULT_MAP_STATE, field: 'velsigma_los', method: 'minip', deposition: 'exact_cubic' }, fields);
    assert.equal(dispBody.method, 'weighted');
    assert.equal(dispBody.deposition, 'exact_cubic');
  });

  it('sanitizes buildMapFields, ionSourceTag, depositionApplies, weightApplies, and mapErrorText', () => {
    const sanitized = buildMapFields(['HI', ' HI ', '', '   ', 'nH', 'T', '../bad', '__proto__', 'a<b>', 'NeVIII']);
    assert.deepEqual(
      sanitized.map((f) => f.value),
      ['nH', 'HI', 'NeVIII', 'T', 'Z', 'K', 'Pth', 'vrad', 'vel_los', 'velsigma_los'],
    );
    const bareStr = buildMapFields('HI' as unknown as string[]);
    assert.deepEqual(
      bareStr.map((f) => f.value),
      ['nH', 'T', 'Z', 'K', 'Pth', 'vrad', 'vel_los', 'velsigma_los'],
    );
    const setFields = buildMapFields(new Set(['OVI']) as unknown as string[]);
    assert.equal(setFields.some((f) => f.value === 'OVI'), true);
    assert.equal(ionSourceTag(null as unknown as { field: string }), '');
    assert.equal(ionSourceTag({ field: '' }), '');
    assert.equal(depositionApplies({ ...DEFAULT_MAP_STATE, method: 'bogus' as 'column', width_rvir: 2, n_pix: 256, weight: 'mass', view: 'face' }), false);
    assert.equal(depositionApplies(null as unknown as ReturnType<typeof buildMapRequest>), false);
    assert.equal(weightApplies(null as unknown as ReturnType<typeof buildMapRequest>), false);
    assert.equal(mapErrorText(Object.create(null)), 'Map request failed');
  });
});
