import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAndValidateFluxInputs } from '../JwstNebularModal';
import { mounted } from '../../test/toolkitModalProUx';
import { JwstNebularModal } from '../JwstNebularModal';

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

  it('associates every flux input with a label, provides tablist/alert/img ARIA, and avoids HTML inside <option> (mounted)', async () => {
    const fluxKeys = [
      'oii_3726', 'oii_3729', 'oiii_4363', 'hbeta_4861', 'oiii_5007', 'oi_6300',
      'halpha_6563', 'nii_6584', 'sii_6716', 'sii_6731', 'ew_halpha_angstrom',
    ];
    await mounted(
      { name: 'JwstNebularModal', create: () => new JwstNebularModal(), runPath: '/api/__shell__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
      'pending',
      async (body) => {
        await new Promise((r) => setTimeout(r, 20));
        for (const key of fluxKeys) {
          const input = body.querySelector(`#jwst-neb-flux-${key}`);
          assert.ok(input, `Flux input ${key} missing`);
          assert.ok(body.querySelector(`label[for="jwst-neb-flux-${key}"]`), `Flux input ${key} needs a matching <label for>`);
        }
        assert.equal(body.querySelector('#jwst-neb-error')?.getAttribute('role'), 'alert', 'Error container needs role="alert"');
        const tabs = Array.from(body.querySelectorAll('[role="tab"]'));
        assert.ok(tabs.length > 0);
        assert.equal(tabs.filter((t) => t.getAttribute('aria-selected') === 'true').length, 1, 'exactly one selected tab');
        const canvas = body.querySelector('canvas.jwst-neb-canvas');
        assert.equal(canvas?.getAttribute('role'), 'img', 'Canvas needs role="img"');
        for (const opt of Array.from(body.querySelectorAll('option'))) {
          assert.equal(opt.children.length, 0, '<option> elements must not contain HTML tags');
        }
      },
    );
  });

});
