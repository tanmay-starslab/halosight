import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  CORE_CONTROL_GLASS_ICONS,
  renderCoreControlGlassIcon,
  type CoreControlGlassIconName,
} from '../coreControlIcons';
import {
  LAB_GLASS_ICONS,
  SCIENCE_LAB_GLASS_IDS,
  getLabGlassIcon,
} from '../labGlassIcons';
import {
  RENDER_GLASS_ICON_NAMES,
  RENDER_GLASS_ICONS,
  renderControlGlassIcon,
  type RenderGlassIconName,
} from '../renderGlassIcons';
import {
  SHELL_GLASS_ICONS,
  renderShellGlassIcon,
  type ShellGlassIconName,
} from '../shellGlassIcons';
import {
  TOOLKIT_GLASS_ICONS,
  getToolkitGlassIcon,
  hasToolkitGlassIcon,
  resolveToolkitGlassIconId,
  type ToolkitGlassIconId,
} from '../toolkitGlassIcons';

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'defs',
  'clipPath',
  'linearGradient',
  'radialGradient',
  'stop',
  'g',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
]);

const ALLOWED_SVG_ATTRS = new Set([
  'xmlns',
  'viewBox',
  'width',
  'height',
  'class',
  'id',
  'aria-hidden',
  'aria-label',
  'role',
  'focusable',
  'data-icon',
  'data-lab-icon',
  'data-glass-layer',
  'clip-path',
  'cx',
  'cy',
  'd',
  'fill',
  'fill-opacity',
  'gradientUnits',
  'offset',
  'opacity',
  'points',
  'r',
  'rx',
  'ry',
  'stop-color',
  'stop-opacity',
  'stroke',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'stroke-width',
  'transform',
  'x',
  'x1',
  'x2',
  'y',
  'y1',
  'y2',
]);

const DANGEROUS_SVG_PATTERNS: readonly { name: string; re: RegExp }[] = [
  { name: '<script>', re: /<\s*script\b/i },
  { name: 'inline event handler', re: /\bon[a-z]+\s*=/i },
  { name: 'javascript: URI', re: /javascript\s*:/i },
  { name: 'data:text/html URI', re: /data\s*:\s*text\/html/i },
  { name: '<foreignObject>', re: /<\s*foreignObject\b/i },
  { name: '<iframe>', re: /<\s*iframe\b/i },
  { name: '<object>', re: /<\s*object\b/i },
  { name: '<embed>', re: /<\s*embed\b/i },
  { name: 'SVG tooltip element', re: /<\s*title\b/i },
  { name: 'external/data href', re: /(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/|data:)/i },
  { name: 'external url()', re: /url\(\s*["']?\s*(?:https?:|\/\/)/i },
  { name: 'CSS expression()', re: /expression\s*\(/i },
];

const PROTOTYPE_KEYS = [
  'toString',
  'constructor',
  '__proto__',
  'valueOf',
  'hasOwnProperty',
] as const;

interface RegistryEntry {
  registry: string;
  key: string;
  svg: string;
}

function collectAllRegistrySvgs(): RegistryEntry[] {
  const entries: RegistryEntry[] = [];
  for (const [key, svg] of Object.entries(CORE_CONTROL_GLASS_ICONS)) {
    entries.push({ registry: 'core', key, svg });
  }
  for (const [key, svg] of Object.entries(RENDER_GLASS_ICONS)) {
    if (!Object.prototype.hasOwnProperty.call(CORE_CONTROL_GLASS_ICONS, key)) {
      entries.push({ registry: 'render', key, svg });
    }
  }
  for (const [key, body] of Object.entries(SHELL_GLASS_ICONS)) {
    entries.push({
      registry: 'shell',
      key,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">${body}</svg>`,
    });
  }
  for (const [key, svg] of Object.entries(LAB_GLASS_ICONS)) {
    entries.push({ registry: 'lab', key, svg });
  }
  for (const [key, svg] of Object.entries(TOOLKIT_GLASS_ICONS)) {
    entries.push({ registry: 'toolkit', key, svg });
  }
  return entries;
}

function extractIds(svg: string): string[] {
  return [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
}

function extractUrlRefs(svg: string): string[] {
  return [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
}

function assertSafeSvgMarkup(label: string, svg: string): void {
  assert.match(svg, /^<svg\b[^>]*>[\s\S]*<\/svg>$/, `${label}: must be a complete <svg> root`);
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'), `${label}: missing SVG namespace`);
  assert.match(svg, /\bviewBox="[0-9.\s-]+"/, `${label}: missing numeric viewBox`);
  for (const pat of DANGEROUS_SVG_PATTERNS) {
    assert.ok(!pat.re.test(svg), `${label}: forbidden ${pat.name} detected`);
  }

  for (const match of svg.matchAll(/<\/?([A-Za-z][A-Za-z0-9:_-]*)\b([^>]*)>/g)) {
    const tag = match[1];
    assert.ok(ALLOWED_SVG_TAGS.has(tag), `${label}: unexpected SVG element <${tag}>`);
    if (match[0].startsWith('</')) continue;
    const rawAttrs = match[2];
    for (const attrMatch of rawAttrs.matchAll(/\s([A-Za-z_:][A-Za-z0-9_:.-]*)\s*=/g)) {
      const attr = attrMatch[1];
      assert.ok(ALLOWED_SVG_ATTRS.has(attr), `${label}: unexpected SVG attribute "${attr}" on <${tag}>`);
    }
  }
}

const uiPath = (rel: string): string => resolve(process.cwd(), rel);

describe('Icon registry completeness, SVG ID uniqueness, and XSS safety', () => {
  it('maintains consistent, non-empty exports across all 5 icon registries', () => {
    const coreKeys = Object.keys(CORE_CONTROL_GLASS_ICONS);
    const renderKeys = Object.keys(RENDER_GLASS_ICONS);
    const shellKeys = Object.keys(SHELL_GLASS_ICONS);
    const labKeys = Object.keys(LAB_GLASS_ICONS);
    const toolkitKeys = Object.keys(TOOLKIT_GLASS_ICONS);

    assert.ok(coreKeys.length >= 5, 'CORE_CONTROL_GLASS_ICONS must export >= 5 icons');
    assert.ok(renderKeys.length >= coreKeys.length, 'RENDER_GLASS_ICONS must include core icons');
    for (const key of coreKeys) {
      assert.equal(
        RENDER_GLASS_ICONS[key as RenderGlassIconName],
        CORE_CONTROL_GLASS_ICONS[key as CoreControlGlassIconName],
        `Core icon "${key}" must stay identical in RENDER_GLASS_ICONS`,
      );
    }
    assert.deepEqual([...RENDER_GLASS_ICON_NAMES].sort(), [...renderKeys].sort());
    assert.deepEqual([...SCIENCE_LAB_GLASS_IDS].sort(), [...labKeys].sort());
    assert.ok(shellKeys.length >= 28, 'SHELL_GLASS_ICONS must export >= 28 icons');
    assert.ok(labKeys.length >= 60, 'LAB_GLASS_ICONS must export >= 60 icons');
    assert.ok(toolkitKeys.length >= 40, 'TOOLKIT_GLASS_ICONS must export >= 40 icons');
  });

  it('ships only allowlisted, XSS-clean, aria-hidden SVGs across all registries and brand mark', () => {
    const allEntries = collectAllRegistrySvgs();
    assert.ok(allEntries.length >= 180, `Expected >= 180 total registry icons, got ${allEntries.length}`);

    for (const entry of allEntries) {
      assertSafeSvgMarkup(`${entry.registry}:${entry.key}`, entry.svg);
      assert.ok(entry.svg.includes('aria-hidden="true"'), `${entry.registry}:${entry.key}: missing aria-hidden`);
      assert.ok(entry.svg.includes('focusable="false"'), `${entry.registry}:${entry.key}: missing focusable="false"`);
    }

    const brandMark = readFileSync(uiPath('public/brand/halosight-mark.svg'), 'utf8').trim();
    assertSafeSvgMarkup('brand:halosight-mark', brandMark);
  });

  it('has ZERO duplicate SVG IDs or dangling url(#...) refs across ALL registries, IconSprite, and brand mark combined', () => {
    const seenIds = new Map<string, string>();
    const allEntries = collectAllRegistrySvgs();

    for (const entry of allEntries) {
      const label = `${entry.registry}:${entry.key}`;
      const ids = extractIds(entry.svg);
      assert.ok(ids.length >= 4, `${label}: expected >= 4 <defs> IDs`);
      const localIds = new Set<string>();
      for (const id of ids) {
        assert.ok(!localIds.has(id), `${label}: duplicate local ID "${id}"`);
        localIds.add(id);
        const owner = seenIds.get(id);
        assert.equal(owner, undefined, `Global SVG ID collision on "${id}" between "${owner}" and "${label}"`);
        seenIds.set(id, label);
      }
      for (const ref of extractUrlRefs(entry.svg)) {
        assert.ok(localIds.has(ref), `${label}: dangling url(#${ref})`);
      }
    }

    const brandMark = readFileSync(uiPath('public/brand/halosight-mark.svg'), 'utf8');
    const brandIds = extractIds(brandMark);
    const brandLocal = new Set<string>();
    for (const id of brandIds) {
      assert.ok(!brandLocal.has(id), `brand:halosight-mark duplicate local ID "${id}"`);
      brandLocal.add(id);
      const owner = seenIds.get(id);
      assert.equal(owner, undefined, `Global SVG ID collision on "${id}" between "${owner}" and brand:halosight-mark`);
      seenIds.set(id, 'brand:halosight-mark');
    }
    for (const ref of extractUrlRefs(brandMark)) {
      assert.ok(brandLocal.has(ref), `brand:halosight-mark dangling url(#${ref})`);
    }

    const spriteSrc = readFileSync(uiPath('src/components/IconSprite.ts'), 'utf8');
    for (const pat of DANGEROUS_SVG_PATTERNS) {
      assert.ok(!pat.re.test(spriteSrc), `IconSprite.ts: forbidden ${pat.name} detected`);
    }
    const unionMatch = spriteSrc.match(/export type IconName =([\s\S]*?);/);
    assert.ok(unionMatch, 'IconSprite.ts must export IconName union');
    const unionNames = [...unionMatch[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
    const symbolIds = [...spriteSrc.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]);

    assert.equal(new Set(unionNames).size, unionNames.length, 'IconName union must have unique entries');
    assert.equal(new Set(symbolIds).size, symbolIds.length, 'IconSprite symbols must have unique IDs');
    for (const symId of symbolIds) {
      assert.ok(symId.startsWith('cgs-'), `IconSprite symbol "${symId}" must start with "cgs-"`);
      const owner = seenIds.get(symId);
      assert.equal(owner, undefined, `Global SVG ID collision on "${symId}" between "${owner}" and IconSprite`);
      seenIds.set(symId, 'IconSprite');
    }
    assert.deepEqual(
      symbolIds.map((id) => id.replace(/^cgs-/, '')).sort(),
      [...unionNames].sort(),
      'IconSprite <symbol> IDs must match IconName union 1-to-1',
    );
  });

  it('guards prototype-chain and unknown keys safely across every icon lookup helper', () => {
    for (const key of [...PROTOTYPE_KEYS, '__missing_icon__']) {
      assert.equal(getLabGlassIcon(key), null, `getLabGlassIcon("${key}") must return null`);
      assert.equal(resolveToolkitGlassIconId(key), null, `resolveToolkitGlassIconId("${key}") must return null`);
      assert.equal(hasToolkitGlassIcon(key), false, `hasToolkitGlassIcon("${key}") must return false`);
      assert.equal(getToolkitGlassIcon(key), '', `getToolkitGlassIcon("${key}") must return ""`);
      assert.equal(
        renderShellGlassIcon(key as ShellGlassIconName),
        '',
        `renderShellGlassIcon("${key}") must return ""`,
      );
      assert.equal(
        renderCoreControlGlassIcon(key as CoreControlGlassIconName),
        '',
        `renderCoreControlGlassIcon("${key}") must return ""`,
      );
      assert.equal(
        renderControlGlassIcon(key as RenderGlassIconName),
        '',
        `renderControlGlassIcon("${key}") must return ""`,
      );
    }
  });

  it('sanitizes extra class and scope arguments against attribute injection and isolates per-render IDs', () => {
    const payload = 'ok" onload="alert(1)" data-x="<script>';

    const shellA = renderShellGlassIcon('tab-3d', 20, payload);
    const shellB = renderShellGlassIcon('tab-3d', 20, 'clean-cls');
    assert.ok(!shellA.includes('onload="'), 'renderShellGlassIcon must not break out of class attr');
    assert.ok(!shellA.includes('<script'), 'renderShellGlassIcon must strip <script from extraClass');
    assert.ok(shellA.includes('class="hs-glass-icon hs-glass-icon--tab-3d ok onloadalert1 data-xscript"'));
    assert.notDeepEqual(extractIds(shellA), extractIds(shellB), 'renderShellGlassIcon must scope IDs per call');

    const ctrlA = renderControlGlassIcon('ctrl-volume', 18, payload);
    const ctrlB = renderCoreControlGlassIcon('map-pv-slit', 18, payload);
    assert.ok(!ctrlA.includes('onload="') && !ctrlA.includes('<script'));
    assert.ok(!ctrlB.includes('onload="') && !ctrlB.includes('<script'));

    const labKey = SCIENCE_LAB_GLASS_IDS[0];
    const labA = getLabGlassIcon(labKey, 28, payload);
    const labB = getLabGlassIcon(labKey, 28, 'hub');
    assert.ok(labA && labB);
    assertSafeSvgMarkup(`lab-render:${labKey}`, labA);
    assert.notDeepEqual(extractIds(labA), extractIds(labB), 'getLabGlassIcon must scope IDs per call');

    const toolkitKey = Object.keys(TOOLKIT_GLASS_ICONS)[0] as ToolkitGlassIconId;
    const tkA = getToolkitGlassIcon(toolkitKey, 28);
    const tkB = getToolkitGlassIcon(toolkitKey, 28);
    assertSafeSvgMarkup(`toolkit-render:${toolkitKey}`, tkA);
    assert.notDeepEqual(extractIds(tkA), extractIds(tkB), 'getToolkitGlassIcon must scope IDs per call');
  });
});
