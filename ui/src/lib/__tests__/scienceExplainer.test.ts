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
  readExplainerCollapsed,
  readShowExplanationsOverride,
  readShowExplanationsPreference,
  shouldDisplayPhysicalIntuition,
  subscribeShowExplanations,
  toggleShowExplanationsPreference,
  writeExplainerCollapsed,
  writeShowExplanationsPreference,
  type ExplainerCategory,
  type ShowExplanationsOverride,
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

  it('uses clean Unicode typography with zero raw ASCII math in card display fields', () => {
    const rawAsciiMathPatterns: readonly { re: RegExp; label: string }[] = [
      { re: /\^/, label: 'raw caret exponent (^)' },
      { re: /cm\^-2/i, label: 'raw cm^-2' },
      { re: /log_10/i, label: 'raw log_10' },
      { re: /\d\s*x\s*10/i, label: 'raw ASCII x10 multiplication' },
      { re: /\d(?:\.\d+)?\s+A\b/, label: 'raw ASCII Angstrom "A"' },
    ];

    for (const card of SCIENCE_EXPLAINER_CARDS) {
      for (const field of [card.observable, card.regime, card.intuition]) {
        for (const { re, label } of rawAsciiMathPatterns) {
          assert.ok(
            !re.test(field),
            `Card "${card.observable}" contains ${label}: "${field}"`,
          );
        }
      }
    }

    const labsSrc = src('components/LabsHubModal.ts');
    assert.ok(
      !labsSrc.includes('10^4'),
      'LabsHubModal fallback regime markup must use Unicode 10⁴ K, not raw 10^4 K',
    );
  });

  it('shows Physical Intuition automatically in Explorer mode, hides by default in Research mode, and honors explicit overrides', () => {
    assert.equal(shouldDisplayPhysicalIntuition('explorer', null), true);
    assert.equal(shouldDisplayPhysicalIntuition('explorer', true), true);
    assert.equal(shouldDisplayPhysicalIntuition('explorer', false), false);
    assert.equal(shouldDisplayPhysicalIntuition('research', null), false);
    assert.equal(shouldDisplayPhysicalIntuition('research', false), false);
    assert.equal(shouldDisplayPhysicalIntuition('research', true), true);
  });

  it('persists, toggles in both Explorer and Research modes, and broadcasts Show Explanations preference changes', () => {
    const seen: ShowExplanationsOverride[] = [];
    const unsub = subscribeShowExplanations((override) => seen.push(override));
    try {
      // Reset to mode default (null): Explorer -> visible, Research -> hidden
      writeShowExplanationsPreference(null);
      assert.equal(readShowExplanationsOverride(), null);
      assert.equal(readShowExplanationsPreference('explorer'), true);
      assert.equal(readShowExplanationsPreference('research'), false);

      // Toggling in Explorer mode hides explanations via explicit false override
      assert.equal(toggleShowExplanationsPreference('explorer'), false);
      assert.equal(readShowExplanationsOverride(), false);
      assert.equal(readShowExplanationsPreference('explorer'), false);

      // Toggling again in Explorer mode re-enables explanations
      assert.equal(toggleShowExplanationsPreference('explorer'), true);
      assert.equal(readShowExplanationsOverride(), true);
      assert.equal(readShowExplanationsPreference('explorer'), true);
      assert.equal(readShowExplanationsPreference('research'), true);

      // Toggling in Research mode hides them again
      assert.equal(toggleShowExplanationsPreference('research'), false);
      assert.equal(readShowExplanationsPreference('research'), false);

      assert.deepEqual(seen, [null, false, true, false]);
    } finally {
      writeShowExplanationsPreference(null);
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
    assert.ok(
      spectraSrc.includes('${escapeHtml(card.observable)}'),
      'SpectraPane must HTML-escape card.observable in pill templates',
    );
    assert.ok(
      spectraSrc.includes('toggleShowExplanationsPreference(uiMode, store.get().experienceMode)'),
      'SpectraPane must pass uiMode to toggleShowExplanationsPreference so Explorer mode toggles cleanly',
    );
    const directSelectedIonAssignments = spectraSrc.match(/\bthis\.selectedIonId\s*=(?!=)/g) ?? [];
    assert.equal(
      directSelectedIonAssignments.length,
      1,
      'SpectraPane must route all selectedIonId updates through setSelectedIonId() so Physical Intuition stays in sync',
    );

    assert.ok(labsSrc.includes('scienceExplainer'), 'LabsHubModal must import scienceExplainer');
    assert.ok(labsSrc.includes('data-slot="physical-intuition-strip"'), 'LabsHubModal must render Physical Intuition strip');
    assert.ok(labsSrc.includes('shouldDisplayPhysicalIntuition('), 'LabsHubModal must gate strip visibility by mode/toggle');
    assert.ok(
      labsSrc.includes('toggleShowExplanationsPreference(uiMode, store.get().experienceMode)'),
      'LabsHubModal must pass uiMode to toggleShowExplanationsPreference so Explorer mode toggles cleanly',
    );
    assert.ok(labsSrc.includes('data-slot="starter-missions"'), 'LabsHubModal must render First 60 Seconds starter missions');

    assert.ok(mainSrc.includes('onStartMissionBeginnerHalo'), 'main.ts must wire Beginner Halo starter mission');
    assert.ok(mainSrc.includes('onStartMissionFitsGalaxy'), 'main.ts must wire 2D FITS Galaxy starter mission');
  });
});

describe('Show Explanations follows Guided / Advanced when no override is set', () => {
  it('Guided shows explanations in Research; Advanced hides them; an override still wins', () => {
    assert.equal(shouldDisplayPhysicalIntuition('research', null, 'guided'), true);
    assert.equal(shouldDisplayPhysicalIntuition('research', null, 'advanced'), false);
    assert.equal(shouldDisplayPhysicalIntuition('explorer', null, 'advanced'), true);
    assert.equal(shouldDisplayPhysicalIntuition('research', false, 'guided'), false);
    assert.equal(shouldDisplayPhysicalIntuition('research', true, 'advanced'), true);
  });
});

describe('scienceExplainer hardening: prototype keys, missing/non-string inputs, XSS safety, and storage guards', () => {
  it('handles prototype keys, punctuation-only strings, and non-string runtime queries safely', () => {
    const protoKeys = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'];
    for (const key of protoKeys) {
      assert.equal(getScienceExplainer(key), null);
      assert.equal(getScienceExplainer(`${key}_1234`), null);
      assert.equal(getScienceExplainerForIon(key).id, 'voigt-b-logn');
      assert.deepEqual(listScienceExplainers(key as ExplainerCategory), []);
    }

    assert.deepEqual(listScienceExplainers('' as ExplainerCategory), []);
    assert.deepEqual(listScienceExplainers('unknown-category' as ExplainerCategory), []);
    assert.equal(listScienceExplainers(null as unknown as ExplainerCategory).length, SCIENCE_EXPLAINER_CARDS.length);

    for (const emptyOrPunct of ['', '   ', '!!!', '---', '...', '___', '/ /']) {
      assert.equal(getScienceExplainer(emptyOrPunct), null);
    }

    const nonStrings: unknown[] = [
      undefined,
      null,
      0,
      1216,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      true,
      false,
      {},
      [],
      ['HI'],
      Symbol('hi'),
      { toString: () => 'HI 1216' },
    ];
    for (const val of nonStrings) {
      assert.equal(getScienceExplainer(val as string), null);
      assert.equal(getScienceExplainerForIon(val as string).id, 'voigt-b-logn');
    }
  });

  it('keeps card content free of HTML/script markup and never reflects untrusted XSS payloads', () => {
    const htmlTagRe = /[<>]/;
    const xssUrlRe = /javascript:|data:text\/html|onerror=|onload=/i;
    for (const card of SCIENCE_EXPLAINER_CARDS) {
      assert.equal(Object.isFrozen(card), true);
      assert.equal(Object.isFrozen(card.aliases), true);
      for (const field of [card.id, card.observable, card.category, card.regime, card.intuition, ...card.aliases]) {
        assert.ok(!htmlTagRe.test(field), `Unexpected HTML angle bracket in "${field}"`);
        assert.ok(!xssUrlRe.test(field), `Unexpected XSS pattern in "${field}"`);
      }
    }
    assert.equal(Object.isFrozen(SCIENCE_EXPLAINER_CARDS), true);

    const payloads = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      'javascript:alert(1)',
      '"><svg onload=alert(1)>',
      '<script>hi</script>',
    ];
    for (const payload of payloads) {
      assert.equal(getScienceExplainer(payload), null);
      assert.equal(getScienceExplainerForIon(payload).id, 'voigt-b-logn');
    }

    // Even when a leading ion token matches, only the static trusted card is returned.
    const mixed = getScienceExplainer('HI <img src=x onerror=alert(1)>');
    assert.equal(mixed?.id, 'hi-1216');
    assert.ok(!mixed?.observable.includes('<') && !mixed?.intuition.includes('<'));
  });

  it('has unique normalized and compact keys across all cards and aliases', () => {
    const normKeys = new Map<string, string>();
    const compactKeys = new Map<string, string>();
    for (const card of SCIENCE_EXPLAINER_CARDS) {
      for (const raw of [card.observable, ...card.aliases]) {
        const norm = raw.trim().toLowerCase().replace(/\s+/g, ' ');
        const compact = norm.replace(/[^a-z0-9.]+/g, '');
        if (normKeys.has(norm)) {
          assert.equal(normKeys.get(norm), card.id, `Duplicate normalized key "${norm}"`);
        }
        normKeys.set(norm, card.id);
        if (compact) {
          if (compactKeys.has(compact)) {
            assert.equal(compactKeys.get(compact), card.id, `Duplicate compact key "${compact}"`);
          }
          compactKeys.set(compact, card.id);
        }
      }
    }
  });

  it('guards collapsed scopes, non-boolean overrides, undefined writes, and throwing listeners', () => {
    // Unknown / prototype scopes never read or write storage state
    writeExplainerCollapsed('__proto__' as 'spectra', true);
    assert.equal(readExplainerCollapsed('__proto__' as 'spectra'), false);
    writeExplainerCollapsed('../evil' as 'spectra', true);
    assert.equal(readExplainerCollapsed('../evil' as 'spectra'), false);

    // Valid scopes round-trip via memory fallback when localStorage is unavailable
    writeExplainerCollapsed('spectra', true);
    writeExplainerCollapsed('labs-hub', false);
    assert.equal(readExplainerCollapsed('spectra'), true);
    assert.equal(readExplainerCollapsed('labs-hub'), false);
    writeExplainerCollapsed('spectra', false);
    assert.equal(readExplainerCollapsed('spectra'), false);

    // Non-boolean runtime overrides fall back to mode map instead of coercing truthy strings
    assert.equal(shouldDisplayPhysicalIntuition('research', 'false' as unknown as ShowExplanationsOverride, 'advanced'), false);
    assert.equal(shouldDisplayPhysicalIntuition('research', 'true' as unknown as ShowExplanationsOverride, 'guided'), true);
    assert.equal(shouldDisplayPhysicalIntuition('research', Number.NaN as unknown as ShowExplanationsOverride, 'advanced'), false);
    assert.equal(shouldDisplayPhysicalIntuition('explorer', {} as unknown as ShowExplanationsOverride, 'advanced'), true);

    // Throwing listeners are isolated and non-function subscribers are ignored
    const seen: ShowExplanationsOverride[] = [];
    const badUnsub = subscribeShowExplanations(null as unknown as (o: ShowExplanationsOverride) => void);
    const throwingUnsub = subscribeShowExplanations(() => {
      throw new Error('listener boom');
    });
    const okUnsub = subscribeShowExplanations((override) => seen.push(override));
    try {
      writeShowExplanationsPreference(true);
      assert.equal(readShowExplanationsOverride(), true);
      writeShowExplanationsPreference(undefined as unknown as ShowExplanationsOverride);
      assert.equal(readShowExplanationsOverride(), null);
      assert.deepEqual(seen, [true, null]);
    } finally {
      badUnsub();
      throwingUnsub();
      okUnsub();
      writeShowExplanationsPreference(null);
    }
  });
});
