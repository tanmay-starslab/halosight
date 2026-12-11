import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { FitsWorkspace } from '../../components/FitsWorkspace';
import { SpectraPane } from '../../components/SpectraPane';
import {
  RENDER_GLASS_ICONS,
  RENDER_GLASS_ICON_NAMES,
  renderControlGlassIcon,
  type RenderGlassIconName,
} from '../renderGlassIcons';

const EXPECTED_ICONS: readonly RenderGlassIconName[] = [
  // 3D Render Studio 6 tabs
  'ctrl-volume',
  'ctrl-stars-dust',
  'ctrl-camera',
  'ctrl-postfx',
  'ctrl-slice-overlays',
  'ctrl-presets',
  // Camera Bookmarks (9)
  'cam-face-on',
  'cam-edge-on',
  'cam-isometric',
  'cam-core-zoom',
  'cam-virial',
  'cam-cgm-wide',
  'cam-reset',
  'cam-orbit',
  'cam-turntable',
  // 2D Maps & Spectra Controls (12)
  'map-axis-xy',
  'map-axis-xz',
  'map-axis-yz',
  'map-pv-slit',
  'map-sightline',
  'map-colormap',
  'map-live-sync',
  'map-ifu-cube',
  'map-open-fits',
  'spec-lsf',
  'spec-voigt',
  'spec-frame-rest',
  'export-fits',
  'export-png',
  'export-html',
];

function extractIds(svg: string): string[] {
  const ids: string[] = [];
  const re = /\bid="([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg)) !== null) {
    ids.push(match[1]);
  }
  return ids;
}

function extractUrlRefs(svg: string): string[] {
  const refs: string[] = [];
  const re = /url\(#([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg)) !== null) {
    refs.push(match[1]);
  }
  return refs;
}

describe('HaloSight Glossy Prismatic-Glass Icon System - Pack I2', () => {
  it('exports all 27 required Render Studio, Camera, 2D Map, and Spectra icons', () => {
    assert.ok(
      RENDER_GLASS_ICON_NAMES.length >= 26,
      `Expected at least 26 icons, got ${RENDER_GLASS_ICON_NAMES.length}`,
    );
    for (const name of EXPECTED_ICONS) {
      assert.ok(
        name in RENDER_GLASS_ICONS,
        `Missing required glossy glass icon: ${name}`,
      );
    }
    assert.equal(
      RENDER_GLASS_ICON_NAMES.length,
      EXPECTED_ICONS.length,
      'RENDER_GLASS_ICON_NAMES should match all expected icons',
    );
  });

  it('renders valid multi-layer glossy SVGs with aria-hidden and specular glass layers', () => {
    for (const name of RENDER_GLASS_ICON_NAMES) {
      const svg = renderControlGlassIcon(name, 18);
      assert.ok(
        svg.startsWith('<svg ') && svg.endsWith('</svg>'),
        `${name}: must be a complete <svg> element`,
      );
      assert.ok(
        svg.includes('xmlns="http://www.w3.org/2000/svg"'),
        `${name}: missing SVG namespace`,
      );
      assert.ok(
        svg.includes('viewBox="0 0 32 32"'),
        `${name}: must use canonical 32x32 viewBox`,
      );
      assert.ok(
        svg.includes('aria-hidden="true"'),
        `${name}: must include aria-hidden="true"`,
      );
      assert.ok(
        svg.includes('focusable="false"'),
        `${name}: must include focusable="false"`,
      );
      assert.ok(
        svg.includes('<defs>') && svg.includes('</defs>'),
        `${name}: must define multi-stop gradients inside <defs>`,
      );
      assert.ok(
        svg.includes('data-glass-layer="specular"'),
        `${name}: must include a specular liquid-glass reflection layer`,
      );
      assert.ok(
        svg.includes('data-glass-layer="glyph"'),
        `${name}: must include a storytelling glyph layer`,
      );
      assert.ok(
        svg.includes('<linearGradient') && svg.includes('<radialGradient'),
        `${name}: must layer linear and radial gradients for prismatic glass depth`,
      );
      assert.ok(
        svg.includes('width="18" height="18"'),
        `${name}: renderControlGlassIcon should apply requested pixel size`,
      );
    }
  });

  it('guarantees globally unique hsr-* <defs> IDs with zero url(#...) collisions across all icons', () => {
    const globalIds = new Map<string, RenderGlassIconName>();

    for (const name of RENDER_GLASS_ICON_NAMES) {
      const svg = RENDER_GLASS_ICONS[name];
      const ids = extractIds(svg);
      assert.ok(
        ids.length >= 5,
        `${name}: expected at least 5 <defs> IDs (bg, glow, spec, rim, clip), got ${ids.length}`,
      );

      const localIdSet = new Set<string>();
      for (const id of ids) {
        assert.ok(
          id.startsWith(`hsr-${name}-`),
          `${name}: ID "${id}" must be prefixed with "hsr-${name}-"`,
        );
        assert.ok(
          !localIdSet.has(id),
          `${name}: duplicate local ID "${id}"`,
        );
        localIdSet.add(id);

        const prevOwner = globalIds.get(id);
        assert.equal(
          prevOwner,
          undefined,
          `Global SVG ID collision on "${id}" between "${prevOwner}" and "${name}"`,
        );
        globalIds.set(id, name);
      }

      const refs = extractUrlRefs(svg);
      assert.ok(
        refs.length >= 5,
        `${name}: expected at least 5 url(#...) gradient/clip references`,
      );
      for (const ref of refs) {
        assert.ok(
          localIdSet.has(ref),
          `${name}: url(#${ref}) does not match any local <defs> ID`,
        );
      }
    }
  });

  it('clamps invalid sizes and sanitizes optional CSS class names safely', () => {
    const clampedSmall = renderControlGlassIcon('ctrl-volume', 4);
    assert.ok(clampedSmall.includes('width="10" height="10"'));

    const fallbackNaN = renderControlGlassIcon('ctrl-camera', Number.NaN);
    assert.ok(fallbackNaN.includes('width="16" height="16"'));

    const withClass = renderControlGlassIcon('ctrl-presets', 20, 'tab-icon "bad"');
    assert.ok(withClass.includes('width="20" height="20"'));
    assert.ok(withClass.includes('class="hs-glass-icon hs-render-glass-icon tab-icon bad"'));
  });

  it('scopes <defs> IDs per renderControlGlassIcon invocation to prevent duplicate DOM ID collisions', () => {
    const first = renderControlGlassIcon('ctrl-volume', 16);
    const second = renderControlGlassIcon('ctrl-volume', 16);
    const firstIds = extractIds(first);
    const secondIds = extractIds(second);
    const firstRefs = extractUrlRefs(first);
    const secondRefs = extractUrlRefs(second);

    assert.ok(firstIds.length >= 5);
    assert.equal(firstIds.length, secondIds.length);
    for (const id of firstIds) {
      assert.ok(id.startsWith('hsr-ctrl-volume-'));
      assert.ok(!secondIds.includes(id), `Expected distinct instance ID, got duplicate "${id}"`);
    }
    for (const ref of firstRefs) {
      assert.ok(firstIds.includes(ref), `First render url(#${ref}) must match its own defs`);
    }
    for (const ref of secondRefs) {
      assert.ok(secondIds.includes(ref), `Second render url(#${ref}) must match its own defs`);
    }
  });

  it('is wired into the mounted FitsWorkspace and SpectraPane controls', async () => {
    await withDom(async () => {
      const fits = new FitsWorkspace();
      document.body.appendChild(fits.el);
      const iconsIn = (root: Element) => Array.from(root.querySelectorAll('svg.hs-render-glass-icon')).map((e) => e.getAttribute('data-icon'));
      const fitsIcons = iconsIn(fits.el);
      for (const name of ['map-live-sync', 'export-fits', 'export-png', 'map-open-fits', 'map-ifu-cube']) {
        assert.ok(fitsIcons.includes(name), `FitsWorkspace renders the ${name} glossy icon`);
      }
      const buttonWith = (name: string) => fits.el.querySelector(`button svg[data-icon="${name}"]`)?.closest('button');
      assert.equal(buttonWith('export-fits')?.textContent?.trim(), 'FITS');
      assert.equal(buttonWith('export-png')?.textContent?.trim(), 'PNG');

      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const specIcons = iconsIn(pane.el);
      for (const name of ['spec-lsf', 'spec-voigt', 'spec-frame-rest', 'map-sightline']) {
        assert.ok(specIcons.includes(name), `SpectraPane renders the ${name} glossy icon`);
      }
      assert.equal(pane.el.querySelector('svg[data-icon="map-sightline"]')?.closest('button')?.textContent?.trim(), 'Cast');
    });

    // RenderStudioPanel needs a WebGL viewport to mount, so its wiring stays a source check.
    const fitsSrc = readFileSync(resolve(process.cwd(), 'src', 'components', 'FitsWorkspace.ts'), 'utf8');
    const spectraSrc = readFileSync(resolve(process.cwd(), 'src', 'components', 'SpectraPane.ts'), 'utf8');
    const renderStudioSrc = readFileSync(resolve(process.cwd(), 'src', 'components', 'RenderStudioPanel.ts'), 'utf8');
    assert.ok(fitsSrc.includes("from '../icons/renderGlassIcons'"), 'FitsWorkspace.ts should import renderGlassIcons');
    assert.ok(
      spectraSrc.includes("from '../icons/coreControlIcons'"),
      'SpectraPane.ts should import coreControlIcons directly so renderGlassIcons stays lazy',
    );
    assert.ok(renderStudioSrc.includes("from '../icons/renderGlassIcons'"), 'RenderStudioPanel.ts should import renderGlassIcons');
    assert.ok(
      ['ctrl-volume', 'ctrl-stars-dust', 'ctrl-camera', 'ctrl-postfx', 'ctrl-slice-overlays', 'ctrl-presets', 'cam-reset'].every((n) =>
        renderStudioSrc.includes(`'${n}'`),
      ),
      'RenderStudioPanel.ts should wire all 6 studio tab icons and camera bookmark/reset icons',
    );
  });
});
