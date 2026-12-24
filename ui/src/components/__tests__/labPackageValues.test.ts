/**
 * What eight lab windows print for an answer computed by the package. `labPackageAnswers.json` holds the server's
 * answers on 2026-12-23 (galpy, galax, halox, pynbody, yt with Trident, Bagpipes, VoigtFit) with every list cut to
 * six entries: an empty Run, for halox its cluster preset.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import answers from '../../test/fixtures/labPackageAnswers.json';
import { withDom } from '../../test/domHarness';
import { BagpipesToolkitModal } from '../BagpipesToolkitModal';
import { GalaxToolkitModal } from '../GalaxToolkitModal';
import { GalpyToolkitModal } from '../GalpyToolkitModal';
import { HaloxToolkitModal } from '../HaloxToolkitModal';
import { PynbodyToolkitModal } from '../PynbodyToolkitModal';
import { RockstarToolkitModal } from '../RockstarToolkitModal';
import { TridentYtToolkitModal } from '../TridentYtToolkitModal';
import { VoigtfitToolkitModal } from '../VoigtfitToolkitModal';

type Lab = keyof typeof answers;
type Modal = { el?: HTMLElement; open?: () => void; close?: (o?: { silent?: boolean }) => void };

const ORIGIN = /\((?:built-in|stars within 10 kpc, disc height 0\.34 kpc|thermal widths|smooth halo)\)$/;

/** Text the package's number is printed in, and every label that says where its number comes from. */
const CASES: [Lab, () => Modal, RegExp[], string[]][] = [
  ['bagpipes', () => new BagpipesToolkitModal({}), [/10\.81/], ['Posterior (Laplace, 16th / 50th / 84th) (built-in)']],
  ['galax', () => new GalaxToolkitModal(), [/0\.081/, /199\.996/], []],
  ['galpy-gala', () => new GalpyToolkitModal(), [/J_R \(kpc km s⁻¹\)7\.0/, /8\.04 \/ 9\.33/], []],
  [
    'halox',
    () => new HaloxToolkitModal(),
    [/0\.769 \/ 0\.761/],
    [
      '∂ln HMF / ∂σ8 (built-in)',
      '∂ln HMF / ∂Ωm (built-in)',
      'Analytic Autodiff Sensitivities: ∂ln(dn/dlnM) / ∂σ8 and ∂Ωm (built-in)',
    ],
  ],
  [
    'pynbody-tangos',
    () => new PynbodyToolkitModal(),
    [/0\.113/],
    [
      'D/Tkin (built-in)',
      'B/TAbadi (built-in)',
      'min Qeff (built-in)',
      'SFR (M☉ yr−1) (built-in)',
      'Toomre Q Stability & SFR Surface Density (built-in)',
      'Stellar Circularity Distribution P(j_z / j_circ) (built-in)',
      'Axis Ratios b/a, c/a (stars within 10 kpc, disc height 0.34 kpc)',
      'R[0] (built-in)',
      'R[1] (built-in)',
      'R[2] (built-in)',
      'Tangos Progenitor Mass Assembly (M200, Mstar, MBH) (built-in)',
      'Morphology D/T & sSFR Along Merger Tree (built-in)',
    ],
  ],
  [
    'rockstar',
    () => new RockstarToolkitModal(),
    [/Rvir ?309\.5/, /Real Upstream \(pynbody v2\.8\.0\)/],
    ['6D Halos vs 3D FOF (built-in)', 'Formation Redshift z50 (built-in)', 'Subhalo Mass Function (built-in)', 'Consistent-Trees MAH (built-in)'],
  ],
  [
    'trident-yt',
    () => new TridentYtToolkitModal(),
    [/19\.02 ?2199\.0/],
    ['Light-Ray Thermodynamic Profile (built-in)', 'yt projection (density) (smooth halo)', 'Wr (mÅ) (thermal widths)'],
  ],
  ['voigtfit', () => new VoigtfitToolkitModal(), [/Upstream 1\.034/], []],
];

async function shown(lab: Lab, create: () => Modal, answer: unknown): Promise<{ text: string; labels: string[] }> {
  const original = globalThis.fetch;
  const squash = (t: string | null | undefined): string => (t ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  try {
    let out = { text: '', labels: [] as string[] };
    await withDom(async ({ document }) => {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const run = String(input instanceof Request ? input.url : input).endsWith(`/api/toolkits/${lab}/run`);
        return new Response(JSON.stringify(run ? answer : { error: 'not found' }), {
          status: run ? 200 : 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;
      const modal = create();
      if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
      modal.open?.();
      await new Promise((r) => setTimeout(r, 300));
      out = {
        text: squash(document.body.textContent),
        labels: [...document.querySelectorAll('.hs-quantity-note')].map((n) => squash(n.parentElement?.textContent)),
      };
      modal.close?.({ silent: true });
    });
    return out;
  } finally {
    globalThis.fetch = original;
  }
}

for (const [lab, create, values, labels] of CASES) {
  it(`${lab} prints the package's numbers and says which are not its own`, async () => {
    const upstream = await shown(lab, create, answers[lab]);
    for (const value of values) assert.match(upstream.text, value);
    assert.deepEqual(upstream.labels.sort(), [...labels].sort());
    for (const label of upstream.labels) assert.match(label, ORIGIN);
    // A preview is built in throughout and says so once, not at every label.
    const { builtin_quantities: _b, conventions: _c, ...rest } = answers[lab] as Record<string, unknown>;
    const preview = await shown(lab, create, { ...rest, engine_mode: 'analytical_preview', engine_used: 'builtin_rust' });
    assert.deepEqual(preview.labels, []);
  });
}
