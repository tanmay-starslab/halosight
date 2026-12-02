import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getToolkitRegistry } from '../../lib/toolkitRegistry';
import {
  TOOLKIT_GLASS_ICONS,
  getToolkitGlassIcon,
  hasToolkitGlassIcon,
  resolveToolkitGlassIconId,
} from '../toolkitGlassIcons';

describe('toolkitGlassIcons (Pack I3 — 30 Dual-Engine Toolkits)', () => {
  it('provides 100% bespoke icon coverage for all 30 registered Dual-Engine Toolkits', () => {
    const registry = getToolkitRegistry();
    assert.ok(registry.length >= 31, `Expected at least 31 registered toolkits, got ${registry.length}`);

    const missing: string[] = [];
    for (const spec of registry) {
      if (!hasToolkitGlassIcon(spec.id)) {
        missing.push(spec.id);
      }
      const svg = getToolkitGlassIcon(spec.id, 30);
      assert.ok(svg.includes('<svg'), `Missing glass SVG for toolkit "${spec.id}"`);
      assert.ok(svg.includes('width="30"'), `Expected width="30" for toolkit "${spec.id}"`);
      assert.ok(svg.includes('height="30"'), `Expected height="30" for toolkit "${spec.id}"`);
    }
    assert.deepEqual(missing, []);
    assert.equal(Object.keys(TOOLKIT_GLASS_ICONS).length, 41);
  });

  it('resolves deepLinkLabId and catalog aliases for every registered toolkit', () => {
    const registry = getToolkitRegistry();
    for (const spec of registry) {
      if (spec.deepLinkLabId) {
        assert.equal(
          resolveToolkitGlassIconId(spec.deepLinkLabId),
          spec.id,
          `Alias "${spec.deepLinkLabId}" should resolve to "${spec.id}"`,
        );
      }
    }
    assert.equal(getToolkitGlassIcon('non-existent-toolkit-xyz'), '');
    assert.equal(hasToolkitGlassIcon('non-existent-toolkit-xyz'), false);
  });

  it('ensures every icon has multi-stop gradients, specular glass highlight, and aria-hidden="true"', () => {
    for (const [slug, svg] of Object.entries(TOOLKIT_GLASS_ICONS)) {
      assert.ok(svg.includes('aria-hidden="true"'), `${slug} must be aria-hidden`);
      assert.ok(svg.includes('<defs>'), `${slug} must include <defs>`);
      assert.ok(svg.includes('<linearGradient'), `${slug} must include linearGradient`);
      assert.ok(svg.includes('<radialGradient'), `${slug} must include radialGradient`);

      const stopMatches = svg.match(/<stop\b/g) ?? [];
      assert.ok(
        stopMatches.length >= 10,
        `${slug} should have multi-stop gradients (found ${stopMatches.length})`,
      );

      assert.ok(
        svg.includes(`id="hstk-${slug}-spec"`),
        `${slug} must have specular glass highlight`,
      );
      assert.ok(
        svg.includes(`url(#hstk-${slug}-spec)`),
        `${slug} must apply specular highlight`,
      );
      assert.ok(
        svg.includes(`id="hstk-${slug}-rim"`),
        `${slug} must have prismatic glass rim`,
      );
    }
  });

  it('has ZERO duplicate SVG <defs> IDs across all 30 toolkit icons', () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];

    for (const [slug, svg] of Object.entries(TOOLKIT_GLASS_ICONS)) {
      const defsMatch = svg.match(/<defs>([\s\S]*?)<\/defs>/);
      assert.ok(defsMatch !== null, `${slug} must contain a <defs> block`);
      const defsContent = defsMatch[1];

      const idRegex = /\bid="([^"]+)"/g;
      let match: RegExpExecArray | null;
      let countForSlug = 0;

      while ((match = idRegex.exec(defsContent)) !== null) {
        const id = match[1];
        countForSlug += 1;
        assert.ok(
          id.startsWith(`hstk-${slug}-`),
          `ID "${id}" in toolkit "${slug}" must be prefixed with "hstk-${slug}-"`,
        );

        if (seen.has(id)) {
          duplicates.push(`${id} (in ${seen.get(id)} and ${slug})`);
        } else {
          seen.set(id, slug);
        }
      }

      assert.ok(
        countForSlug >= 6,
        `${slug} should define multiple scoped <defs> IDs (found ${countForSlug})`,
      );
    }

    assert.deepEqual(duplicates, []);
    assert.ok(seen.size >= 180, `Expected at least 180 unique defs IDs, got ${seen.size}`);
  });

  it('scopes <defs> IDs uniquely per getToolkitGlassIcon() render call and guards prototype keys', () => {
    const first = getToolkitGlassIcon('prospector', 30);
    const second = getToolkitGlassIcon('prospector-toolkit', 26);

    const extractIds = (svg: string) => [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const extractUrls = (svg: string) => [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);

    const firstIds = extractIds(first);
    const secondIds = extractIds(second);
    assert.ok(firstIds.length >= 6);
    assert.equal(firstIds.length, secondIds.length);
    for (const id of firstIds) {
      assert.ok(!secondIds.includes(id), `Expected distinct per-render defs ID, collided on ${id}`);
    }
    for (const ref of extractUrls(first)) {
      assert.ok(firstIds.includes(ref), `Dangling url(#${ref}) in first render`);
    }
    for (const ref of extractUrls(second)) {
      assert.ok(secondIds.includes(ref), `Dangling url(#${ref}) in second render`);
    }

    assert.equal(resolveToolkitGlassIconId('toString'), null);
    assert.equal(resolveToolkitGlassIconId('constructor'), null);
    assert.equal(hasToolkitGlassIcon('__proto__'), false);
    assert.ok(getToolkitGlassIcon('cloudy', 0.2).includes('width="1"'));
  });
});
