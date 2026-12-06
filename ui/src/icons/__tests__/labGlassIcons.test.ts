import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../../components/LabsHubModal';
import {
  LAB_GLASS_ICONS,
  SCIENCE_LAB_GLASS_IDS,
  getLabGlassIcon,
} from '../labGlassIcons';

const TOOLKIT_CATALOG_IDS = new Set([
  'vpfit-toolkit',
  'cloudy-toolkit',
  'rebound-toolkit',
  'colossus-toolkit',
  'pynbody-tangos',
  'trident-yt',
  'swift',
  'galpy-gala',
  'galax',
  'bagpipes-toolkit',
  'ppxf-toolkit',
  'prospector-toolkit',
  'radex-toolkit',
  'mesa-toolkit',
  'msaexp',
  'cigale-toolkit',
  'ramses-toolkit',
  'lenstronomy-toolkit',
  'arepo-sublink-toolkit',
  'phoebe-toolkit',
  'gizmo-fire-toolkit',
  'emcee-dynesty-toolkit',
  'galfit-toolkit',
  'athena-toolkit',
  'skirt-radmc3d-toolkit',
  'eazy-sextractor',
  'pyneb-toolkit',
  'xspec-toolkit',
  'enzo-grackle-toolkit',
  'camb-class-toolkit',
  'halotools',
  'rockstar-toolkit',
  'rbcodes',
  'pyigm',
  'pianistpy',
  'linetools',
  'rascas',
  'smart',
  'galapy',
  'thor',
  'agama',
]);

const NON_TOOLKIT_SCIENCE_LABS = LABS_HUB_CATALOG.filter(
  (entry) => !entry.actionKey.endsWith('Toolkit') && !TOOLKIT_CATALOG_IDS.has(entry.id),
);

describe('HaloSight Glossy Prismatic-Glass Science Lab Icons (Pack I4)', () => {
  it('covers 100% of all non-toolkit Science Labs in LABS_HUB_CATALOG with zero missing or orphan IDs', () => {
    assert.equal(NON_TOOLKIT_SCIENCE_LABS.length, 73, 'Expected 73 non-toolkit Science Labs');

    const missing = NON_TOOLKIT_SCIENCE_LABS.filter((entry) => !LAB_GLASS_ICONS[entry.id]).map(
      (entry) => entry.id,
    );
    assert.deepEqual(missing, [], `Missing glossy glass icons for Science Labs: ${missing.join(', ')}`);

    const catalogIds = new Set(NON_TOOLKIT_SCIENCE_LABS.map((entry) => entry.id));
    const orphans = SCIENCE_LAB_GLASS_IDS.filter((id) => !catalogIds.has(id));
    assert.deepEqual(orphans, [], `Unexpected orphan Science Lab icon IDs: ${orphans.join(', ')}`);
  });

  it('gives every Science Lab icon multi-stop gradients, specular glass rim, and aria-hidden="true"', () => {
    for (const [id, svg] of Object.entries(LAB_GLASS_ICONS)) {
      assert.match(svg, /^<svg\b[^>]*>[\s\S]*<\/svg>$/, `${id}: must be a complete <svg> document`);
      assert.ok(svg.includes('aria-hidden="true"'), `${id}: must include aria-hidden="true"`);
      assert.ok(svg.includes('focusable="false"'), `${id}: must include focusable="false"`);
      assert.ok(svg.includes('<linearGradient'), `${id}: must contain linearGradient`);
      assert.ok(svg.includes('<radialGradient'), `${id}: must contain radialGradient`);

      const stopCount = (svg.match(/<stop\b/g) ?? []).length;
      assert.ok(stopCount >= 12, `${id}: expected rich multi-stop gradients (>= 12 stops), got ${stopCount}`);

      assert.ok(svg.includes(`id="hslab-${id}-rim"`), `${id}: must define prismatic glass rim gradient`);
      assert.ok(svg.includes(`id="hslab-${id}-spec"`), `${id}: must define top specular glass sheen gradient`);
      assert.ok(
        svg.includes(`stroke="url(#hslab-${id}-rim)"`),
        `${id}: must stroke the squircle with the prismatic glass rim`,
      );
      assert.ok(
        svg.includes(`fill="url(#hslab-${id}-spec)"`),
        `${id}: must render the curved top specular glass highlight`,
      );
    }
  });

  it('enforces globally unique SVG <defs> IDs prefixed hslab-<id>- across all 69 icons (zero collisions)', () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];

    for (const [labId, svg] of Object.entries(LAB_GLASS_ICONS)) {
      const defsMatch = svg.match(/<defs>([\s\S]*?)<\/defs>/);
      assert.ok(defsMatch, `${labId}: must contain a <defs> block`);
      const idMatches = [...defsMatch[1].matchAll(/\bid="([^"]+)"/g)];
      assert.ok(idMatches.length >= 6, `${labId}: expected >= 6 scoped <defs> IDs`);

      for (const match of idMatches) {
        const defId = match[1];
        assert.ok(
          defId.startsWith(`hslab-${labId}-`),
          `${labId}: <defs> ID "${defId}" must start with "hslab-${labId}-"`,
        );
        const owner = seen.get(defId);
        if (owner) {
          duplicates.push(`${defId} (in ${owner} and ${labId})`);
        } else {
          seen.set(defId, labId);
        }
      }
    }

    assert.deepEqual(duplicates, [], `Duplicate SVG <defs> IDs detected: ${duplicates.join('; ')}`);
  });

  it('supports custom sizes in getLabGlassIcon and returns null for toolkit/unknown IDs for clean composition', () => {
    const sized = getLabGlassIcon('agn-smbh', 24);
    assert.ok(sized, 'Expected SVG for agn-smbh');
    assert.ok(sized.includes('width="24" height="24"'), 'Expected width="24" height="24"');

    const defaultSized = getLabGlassIcon('voigt-lab');
    assert.ok(defaultSized && defaultSized.includes('width="28" height="28"'), 'Expected 28x28 SVG');

    // Repeated calls (both unscoped and within the same scope) must emit disjoint <defs> IDs
    const secondDefault = getLabGlassIcon('voigt-lab');
    assert.ok(defaultSized && secondDefault);
    const defaultIdsA = new Set([...defaultSized.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const defaultIdsB = new Set([...secondDefault.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(defaultIdsA.size >= 6);
    for (const defId of defaultIdsA) {
      assert.ok(!defaultIdsB.has(defId), `Repeated getLabGlassIcon('voigt-lab') collided on ID ${defId}`);
    }

    assert.equal(getLabGlassIcon('vpfit-toolkit', 28), null, 'Toolkit IDs must return null to compose cleanly');
    assert.equal(getLabGlassIcon('nonexistent-lab', 28), null, 'Unknown IDs must return null');

    const hubSvg = getLabGlassIcon('voigt-lab', 28, 'hub');
    const hubSvgSecond = getLabGlassIcon('voigt-lab', 28, 'hub');
    const studioSvg = getLabGlassIcon('voigt-lab', 24, 'studio');
    assert.ok(hubSvg && hubSvgSecond && studioSvg, 'Expected scoped SVGs for hub and studio');
    const hubIds = new Set([...hubSvg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const hubSecondIds = new Set([...hubSvgSecond.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const studioIds = new Set([...studioSvg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(hubIds.size >= 6 && studioIds.size >= 6, 'Expected scoped <defs> IDs in both surfaces');
    for (const defId of hubIds) {
      assert.ok(!studioIds.has(defId), `Scoped <defs> ID collision across hub/studio: ${defId}`);
      assert.ok(!hubSecondIds.has(defId), `Scoped <defs> ID collision across duplicate hub mount: ${defId}`);
    }
  });

  it('wires getLabGlassIcon cleanly into LabsHubModal.ts and StudioWorkspace.ts', () => {
    const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
    const labsHubSrc = uiSrc('components/LabsHubModal.ts');
    const studioSrc = uiSrc('components/StudioWorkspace.ts');

    assert.ok(labsHubSrc.includes("from '../icons/labGlassIcons'"), 'LabsHubModal must import labGlassIcons');
    assert.ok(labsHubSrc.includes('getLabGlassIcon(entry.id'), 'LabsHubModal must call getLabGlassIcon');
    assert.ok(studioSrc.includes("from '../icons/labGlassIcons'"), 'StudioWorkspace must import labGlassIcons');
    assert.ok(studioSrc.includes('getLabGlassIcon(entry.id'), 'StudioWorkspace must call getLabGlassIcon');
  });
});
