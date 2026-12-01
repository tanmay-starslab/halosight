import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { parseAndValidateFluxInputs } from '../JwstNebularModal';

describe('JwstNebularModal flux validation & WCAG invariants', () => {
  const validRequired = {
    hbeta_4861: '100',
    oiii_5007: '670',
    halpha_6563: '286',
    nii_6584: '12.5',
  };

  it('parses valid required and optional fluxes', () => {
    const res = parseAndValidateFluxInputs({
      ...validRequired,
      oii_3726: '18',
      oii_3729: '21',
      oiii_4363: '15.2',
      oi_6300: '',
      sii_6716: '0',
      sii_6731: ' ',
      ew_halpha_angstrom: '45.5',
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.fluxes.hbeta_4861, 100);
    assert.equal(res.fluxes.oiii_5007, 670);
    assert.equal(res.fluxes.halpha_6563, 286);
    assert.equal(res.fluxes.nii_6584, 12.5);
    assert.equal(res.fluxes.oii_3726, 18);
    assert.equal(res.fluxes.oii_3729, 21);
    assert.equal(res.fluxes.oiii_4363, 15.2);
    assert.equal(res.fluxes.oi_6300, null);
    assert.equal(res.fluxes.sii_6716, null);
    assert.equal(res.fluxes.sii_6731, null);
    assert.equal(res.fluxes.ew_halpha_angstrom, 45.5);
  });

  it('rejects empty, zero, negative, or non-numeric required fluxes without fabricating defaults', () => {
    const emptyHb = parseAndValidateFluxInputs({
      ...validRequired,
      hbeta_4861: '',
    });
    assert.equal(emptyHb.ok, false);
    if (!emptyHb.ok) {
      assert.deepEqual(emptyHb.invalidKeys, ['hbeta_4861']);
      assert.match(emptyHb.error, /Hβ λ4861/);
    }

    const badMulti = parseAndValidateFluxInputs({
      ...validRequired,
      halpha_6563: '0',
      nii_6584: '-5',
      oiii_5007: 'abc',
    });
    assert.equal(badMulti.ok, false);
    if (!badMulti.ok) {
      assert.deepEqual(badMulti.invalidKeys, ['oiii_5007', 'halpha_6563', 'nii_6584']);
      assert.match(badMulti.error, /\[O III\] λ5007/);
      assert.match(badMulti.error, /Hα λ6563/);
      assert.match(badMulti.error, /\[N II\] λ6584/);
    }
  });

  it('rejects negative or non-numeric optional fluxes', () => {
    const negOpt = parseAndValidateFluxInputs({
      ...validRequired,
      oii_3726: '-12',
      ew_halpha_angstrom: 'NaN',
    });
    assert.equal(negOpt.ok, false);
    if (!negOpt.ok) {
      assert.deepEqual(negOpt.invalidKeys, ['oii_3726', 'ew_halpha_angstrom']);
      assert.match(negOpt.error, /\[O II\] λ3726/);
      assert.match(negOpt.error, /EW\(Hα\)/);
    }
  });

  it('associates every flux input with a label, provides tablist/alert/img ARIA, and avoids HTML inside <option>', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/components/JwstNebularModal.ts'),
      'utf8',
    );
    const fluxKeys = [
      'oii_3726',
      'oii_3729',
      'oiii_4363',
      'hbeta_4861',
      'oiii_5007',
      'oi_6300',
      'halpha_6563',
      'nii_6584',
      'sii_6716',
      'sii_6731',
      'ew_halpha_angstrom',
    ];
    for (const key of fluxKeys) {
      assert.ok(
        src.includes(`for="jwst-neb-flux-${key}"`) && src.includes(`id="jwst-neb-flux-${key}"`),
        `Flux input ${key} must have matching <label for> and id`,
      );
    }
    assert.ok(src.includes('id="jwst-neb-error" role="alert"'), 'Error container needs role="alert"');
    assert.ok(src.includes('role="tab" aria-selected="true"'), 'Tabs need role="tab" and aria-selected');
    assert.ok(src.includes('<canvas class="jwst-neb-canvas" role="img"'), 'Canvas needs role="img"');
    assert.equal(/<option[^>]*>[^<]*<sub>/.test(src), false, '<option> elements must not contain HTML tags');
  });
});
