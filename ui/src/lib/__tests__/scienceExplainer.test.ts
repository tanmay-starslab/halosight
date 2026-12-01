import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  SCIENCE_EXPLAINER_CARDS,
  SPECTRA_INTUITION_CARD_IDS,
  getScienceExplainer,
  getScienceExplainerForIon,
  listScienceExplainers,
  readShowExplanationsPreference,
  shouldDisplayPhysicalIntuition,
  subscribeShowExplanations,
  toggleShowExplanationsPreference,
  writeShowExplanationsPreference,
} from '../scienceExplainer';
import { FIRST_60_SECONDS_MISSIONS } from '../../components/LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const REQUIRED_OBSERVABLES = [
  'HI 1216',
  'MgII 2796',
  'CIV 1548',
  'OVI 1032',
  'OVII 21.6',
  'WCS / zscale',
  'Voigt b-parameter & log N',
  'Macquart DM-z',
  'BPT Diagram',
  'Bayesian Corner Plot',
] as const;

const FORBIDDEN_BUZZWORDS = [
  'seamless',
  'unlock',
  'delve',
  'empower',
  'leverage',
  'cutting-edge',
  'revolutionary',
  'game-changer',
  'tapestry',
  'elevate',
] as const;

describe('scienceExplainer physical intuition cards', () => {
  it('provides all 10 required core observable cards with unique IDs', () => {
    const observables = SCIENCE_EXPLAINER_CARDS.map((c) => c.observable);
    for (const req of REQUIRED_OBSERVABLES) {
      assert.ok(observables.includes(req), `Missing required observable card: "${req}"`);
    }

    const ids = new Set(SCIENCE_EXPLAINER_CARDS.map((c) => c.id));
    assert.equal(ids.size, SCIENCE_EXPLAINER_CARDS.length, 'Card IDs must be unique');
  });

  it('enforces concise 1-sentence intuition with zero middle dots, emoji, or buzzwords', () => {
    const forbiddenDots = ['\u00b7', '\u2022'];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

    for (const card of SCIENCE_EXPLAINER_CARDS) {
      const text = card.intuition.trim();
      assert.ok(text.length >= 40 && text.length <= 240, `Card "${card.observable}" intuition should be concise`);
      assert.ok(text.endsWith('.'), `Card "${card.observable}" intuition should end with a period`);

      // Single sentence: no sentence-ending punctuation followed by whitespace and a capital letter
      const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z])/);
      assert.equal(
        sentences.length,
        1,
        `Card "${card.observable}" must be a single sentence, found ${sentences.length}`,
      );

      for (const field of [card.observable, card.regime, card.intuition]) {
        for (const dot of forbiddenDots) {
          assert.ok(!field.includes(dot), `Forbidden middle dot in "${card.observable}"`);
        }
        assert.ok(!emojiRe.test(field), `Forbidden emoji in "${card.observable}"`);
        const lower = field.toLowerCase();
        for (const buzz of FORBIDDEN_BUZZWORDS) {
          assert.ok(!lower.includes(buzz), `Forbidden buzzword "${buzz}" in "${card.observable}"`);
        }
      }
    }
  });

  it('resolves observables by id, display title, alias, and ion fallback', () => {
    assert.equal(getScienceExplainer('hi-1216')?.observable, 'HI 1216');
    assert.equal(getScienceExplainer('HI 1216')?.id, 'hi-1216');
    assert.equal(getScienceExplainer('Lya')?.id, 'hi-1216');
    assert.equal(getScienceExplainer('HI_1215')?.id, 'hi-1216');
    assert.equal(getScienceExplainer('Mg II 2796')?.id, 'mgii-2796');
    assert.equal(getScienceExplainer('C IV')?.id, 'civ-1548');
    assert.equal(getScienceExplainer('OVI')?.id, 'ovi-1032');
    assert.equal(getScienceExplainer('O VII 21.60')?.id, 'ovii-21.6');
    assert.equal(getScienceExplainer('zscale')?.id, 'wcs-zscale');
    assert.equal(getScienceExplainer('voigt')?.id, 'voigt-b-logn');
    assert.equal(getScienceExplainer('dm-z')?.id, 'macquart-dm-z');
    assert.equal(getScienceExplainer('BPT')?.id, 'bpt-diagram');
    assert.equal(getScienceExplainer('corner plot')?.id, 'bayesian-corner-plot');
    assert.equal(getScienceExplainer('unknown-observable-xyz'), null);
    assert.equal(getScienceExplainer(''), null);
    assert.equal(getScienceExplainer(null), null);

    // Ion fallback returns Voigt b-parameter & log N for ions outside the flagship 5
    assert.equal(getScienceExplainerForIon('SiIII')?.id, 'voigt-b-logn');
    assert.equal(getScienceExplainerForIon('OVI')?.id, 'ovi-1032');

    // Spectra strip card IDs all resolve
    for (const id of SPECTRA_INTUITION_CARD_IDS) {
      assert.ok(getScienceExplainer(id), `Missing spectra intuition card "${id}"`);
    }

    // Category filtering
    const ions = listScienceExplainers('ion');
    assert.equal(ions.length, 5);
    assert.equal(listScienceExplainers().length, SCIENCE_EXPLAINER_CARDS.length);
  });

  it('shows Physical Intuition automatically in Explorer mode and hides it by default in Research mode', () => {
    assert.equal(shouldDisplayPhysicalIntuition('explorer', false), true);
    assert.equal(shouldDisplayPhysicalIntuition('explorer', true), true);
    assert.equal(shouldDisplayPhysicalIntuition('research', false), false);
    assert.equal(shouldDisplayPhysicalIntuition('research', true), true);
  });

  it('persists and broadcasts Show Explanations preference changes', () => {
    const seen: boolean[] = [];
    const unsub = subscribeShowExplanations((enabled) => seen.push(enabled));
    try {
      writeShowExplanationsPreference(false);
      assert.equal(readShowExplanationsPreference(), false);
      const toggled = toggleShowExplanationsPreference();
      assert.equal(toggled, true);
      assert.equal(readShowExplanationsPreference(), true);
      writeShowExplanationsPreference(false);
      assert.deepEqual(seen, [false, true, false]);
    } finally {
      unsub();
    }
  });
});

describe('First 60 Seconds starter missions and Physical Intuition strip wiring', () => {
  it('defines all 4 curated First 60 Seconds starter missions cleanly in LabsHubModal', () => {
    const expectedTitles = [
      "Beginner: See a Galaxy's Invisible Halo",
      'Observational: Measure a 2D FITS Galaxy',
      'Spectroscopy: Fit a Quasar Absorption Line',
      'Simulation: Compare TNG50 vs EAGLE vs SIMBA',
    ];
    assert.equal(FIRST_60_SECONDS_MISSIONS.length, 4);
    assert.deepEqual(
      FIRST_60_SECONDS_MISSIONS.map((m) => m.title),
      expectedTitles,
    );

    const forbiddenDots = ['\u00b7', '\u2022'];
    for (const mission of FIRST_60_SECONDS_MISSIONS) {
      assert.ok(mission.summary.trim().length > 10, `Mission "${mission.title}" needs a concise summary`);
      for (const dot of forbiddenDots) {
        assert.ok(!mission.title.includes(dot));
        assert.ok(!mission.summary.includes(dot));
        assert.ok(!mission.badge.includes(dot));
      }
    }
  });

  it('wires Physical Intuition collapsible strip in SpectraPane.ts and LabsHubModal.ts', () => {
    const spectraSrc = src('components/SpectraPane.ts');
    const labsSrc = src('components/LabsHubModal.ts');
    const mainSrc = src('main.ts');

    assert.ok(spectraSrc.includes('scienceExplainer'), 'SpectraPane must import scienceExplainer');
    assert.ok(spectraSrc.includes('data-slot="physical-intuition-strip"'), 'SpectraPane must render Physical Intuition strip');
    assert.ok(spectraSrc.includes('shouldDisplayPhysicalIntuition('), 'SpectraPane must gate strip visibility by mode/toggle');

    assert.ok(labsSrc.includes('scienceExplainer'), 'LabsHubModal must import scienceExplainer');
    assert.ok(labsSrc.includes('data-slot="physical-intuition-strip"'), 'LabsHubModal must render Physical Intuition strip');
    assert.ok(labsSrc.includes('shouldDisplayPhysicalIntuition('), 'LabsHubModal must gate strip visibility by mode/toggle');
    assert.ok(labsSrc.includes('data-slot="starter-missions"'), 'LabsHubModal must render First 60 Seconds starter missions');

    assert.ok(mainSrc.includes('onStartMissionBeginnerHalo'), 'main.ts must wire Beginner Halo starter mission');
    assert.ok(mainSrc.includes('onStartMissionFitsGalaxy'), 'main.ts must wire 2D FITS Galaxy starter mission');
  });
});
