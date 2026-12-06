import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  renderShellGlassIcon,
  SHELL_GLASS_ICONS,
  type ShellGlassIconName,
} from '../shellGlassIcons';

const REQUIRED_ICONS: readonly ShellGlassIconName[] = [
  // Workspace tabs
  'tab-3d',
  'tab-2d',
  'tab-spectra',
  'tab-studio',
  // Header & Chrome
  'sidebar-toggle',
  'object-galaxy',
  'search-palette',
  'ask-ai',
  'settings-gear',
  'theme-dark',
  'theme-light',
  'sound-on',
  'sound-off',
  'shortcuts-keys',
  'help-compass',
  'star-pin',
  'star-filled',
  // Activity Rail
  'rail-explore',
  'rail-render3d',
  'rail-layers',
  'rail-labs',
  'rail-favorites',
  'rail-activity',
  // Status Bar
  'status-gpu',
  'status-orbit',
  'status-grid',
  'status-camera-snap',
  'status-fits',
  'status-png',
  'status-sync',
  'status-macro',
  'status-voigt',
];

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('HaloSight Glossy Prismatic-Glass Icon System (Pack I1)', () => {
  it('exports 28+ icons covering all required shell, tab, rail, and status bar entries', () => {
    const names = Object.keys(SHELL_GLASS_ICONS) as ShellGlassIconName[];
    assert.ok(names.length >= 28, `expected >= 28 icons, got ${names.length}`);
    for (const req of REQUIRED_ICONS) {
      assert.ok(req in SHELL_GLASS_ICONS, `missing required glass icon "${req}"`);
    }
  });

  it('renders valid multi-layered glossy <svg> with multi-stop gradients, specular highlights, and aria-hidden="true"', () => {
    const names = Object.keys(SHELL_GLASS_ICONS) as ShellGlassIconName[];
    for (const name of names) {
      const svg = renderShellGlassIcon(name, 18, 'extra-slot');
      assert.ok(svg.startsWith('<svg '), `${name}: must start with <svg`);
      assert.ok(svg.endsWith('</svg>'), `${name}: must end with </svg>`);
      assert.ok(svg.includes('width="18"') && svg.includes('height="18"'), `${name}: must apply size`);
      assert.ok(svg.includes(`hs-glass-icon hs-glass-icon--${name} extra-slot`), `${name}: must apply classes`);
      assert.ok(svg.includes('aria-hidden="true"'), `${name}: must set aria-hidden="true"`);
      assert.ok(svg.includes('focusable="false"'), `${name}: must set focusable="false"`);
      assert.ok(svg.includes('<defs>') && svg.includes('</defs>'), `${name}: must include <defs>`);
      assert.ok(
        /<(linearGradient|radialGradient)\b/.test(svg),
        `${name}: must include gradient definitions`,
      );
      const stopCount = (svg.match(/<stop\b/g) ?? []).length;
      assert.ok(stopCount >= 6, `${name}: must use multi-stop gradients (found ${stopCount} stops)`);
      assert.ok(svg.includes('hs-glass-sheen'), `${name}: must include top specular sheen layer`);
      assert.ok(svg.includes('hs-glass-rim'), `${name}: must include specular highlight rim`);
      assert.ok(!/\btitle=/.test(svg), `${name}: must not use native title attribute`);
      assert.ok(!/[\u00b7\u2022]/.test(svg), `${name}: must contain zero middle dots`);
    }
  });

  it('guarantees ZERO duplicate SVG <defs> IDs across the entire icon pack and resolves all url(#...) references', () => {
    const seenIds = new Map<string, ShellGlassIconName>();
    const names = Object.keys(SHELL_GLASS_ICONS) as ShellGlassIconName[];

    for (const name of names) {
      const markup = SHELL_GLASS_ICONS[name];
      const localIds = new Set<string>();
      for (const match of markup.matchAll(/\bid="([^"]+)"/g)) {
        const id = match[1];
        assert.ok(
          id.startsWith('hsg-'),
          `${name}: SVG def ID "${id}" must be namespaced with "hsg-"`,
        );
        assert.ok(
          !seenIds.has(id),
          `Duplicate SVG <defs> ID "${id}" collided between "${seenIds.get(id)}" and "${name}"`,
        );
        seenIds.set(id, name);
        localIds.add(id);
      }

      assert.ok(localIds.size >= 4, `${name}: expected >= 4 unique def IDs, found ${localIds.size}`);

      const referencedIds = new Set<string>();
      for (const refMatch of markup.matchAll(/url\(#([^)]+)\)/g)) {
        const refId = refMatch[1];
        assert.ok(
          localIds.has(refId),
          `${name}: url(#${refId}) does not reference a <defs> ID defined in this icon`,
        );
        referencedIds.add(refId);
      }

      for (const id of localIds) {
        assert.ok(
          referencedIds.has(id),
          `${name}: unused SVG <defs> ID "${id}" is never referenced by url(#...)`,
        );
      }
    }
  });

  it('generates disjoint per-instance <defs> IDs across repeated renderShellGlassIcon calls', () => {
    const first = renderShellGlassIcon('status-sync', 14);
    const second = renderShellGlassIcon('status-sync', 14);
    const firstIds = new Set([...first.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const secondIds = new Set([...second.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

    assert.ok(firstIds.size >= 4, 'expected >= 4 IDs in first rendered instance');
    assert.ok(secondIds.size >= 4, 'expected >= 4 IDs in second rendered instance');
    for (const id of firstIds) {
      assert.ok(
        !secondIds.has(id),
        `Repeated renderShellGlassIcon("status-sync") collided on DOM ID "${id}"`,
      );
    }
    for (const ref of first.matchAll(/url\(#([^)]+)\)/g)) {
      assert.ok(firstIds.has(ref[1]), `first render url(#${ref[1]}) missing local def`);
    }
    for (const ref of second.matchAll(/url\(#([^)]+)\)/g)) {
      assert.ok(secondIds.has(ref[1]), `second render url(#${ref[1]}) missing local def`);
    }

    // Simulate hidden mount (e.g. display:none popout header or [hidden] modal) + visible mount
    const hiddenContainer = `<div style="display:none">${renderShellGlassIcon('tab-3d', 20)}</div>`;
    const visibleContainer = `<div class="visible">${renderShellGlassIcon('tab-3d', 20)}</div>`;
    const hiddenIds = new Set([...hiddenContainer.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    const visibleIds = new Set([...visibleContainer.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(hiddenIds.size >= 4 && visibleIds.size >= 4);
    for (const id of hiddenIds) {
      assert.ok(!visibleIds.has(id), `Hidden + visible mount collided on gradient ID "${id}"`);
    }
  });

  it('hides -aura, -halo, -glow, and -bounce layers without stroke bleed in monochrome-integrated mode', () => {
    const css = uiSrc('styles/glass-icons.css');
    const hideBlockMatch = css.match(
      /\[data-icon-style='monochrome-integrated'\][\s\S]*?opacity:\s*0;\s*fill:\s*none;\s*stroke:\s*none;\s*\}/,
    );
    assert.ok(hideBlockMatch, 'Expected monochrome-integrated hide block in glass-icons.css');
    const hideBlock = hideBlockMatch[0];
    for (const iconCls of ['.hs-glass-icon', '.hs-lab-glass-icon', '.hs-tk-glass-svg']) {
      assert.ok(hideBlock.includes(iconCls), `monochrome-integrated hide block must cover ${iconCls}`);
    }
    for (const suffix of ['-glow', '-aura', '-halo', '-bounce']) {
      assert.ok(
        hideBlock.includes(`[fill*='${suffix}']`),
        `monochrome-integrated hide block must suppress ${suffix} fill layers`,
      );
    }

    const strokeBlockMatch = css.match(
      /\[data-icon-style='monochrome-integrated'\]\s+\.hs-glass-icon\s+:is\([\s\S]*?stroke:\s*currentColor;[\s\S]*?\}/,
    );
    assert.ok(strokeBlockMatch, 'Expected monochrome-integrated stroke block in glass-icons.css');
    const strokeBlock = strokeBlockMatch[0];
    for (const suffix of ['-glow', '-aura', '-halo', '-bounce']) {
      assert.ok(
        strokeBlock.includes(`:not([fill*='${suffix}'])`),
        `monochrome-integrated stroke block must exclude ${suffix} layers from currentColor stroke`,
      );
    }
  });

  it('defines Dark & Light theme rules, tactile hover/active feedback, and prefers-reduced-motion in glass-icons.css', () => {
    const css = uiSrc('styles/glass-icons.css');
    assert.ok(css.includes("[data-theme='dark']"), 'glass-icons.css must define Dark theme rules');
    assert.ok(css.includes("[data-theme='light']"), 'glass-icons.css must define Light theme rules');
    assert.ok(css.includes('.hs-glass-icon'), 'glass-icons.css must style .hs-glass-icon');
    assert.ok(
      css.includes('transform: translateY(-1px) scale(1.06)'),
      'glass-icons.css must include tactile hover scale',
    );
    assert.ok(
      css.includes(':active'),
      'glass-icons.css must include active press feedback',
    );
    assert.ok(
      css.includes('@media (prefers-reduced-motion: reduce)'),
      'glass-icons.css must include prefers-reduced-motion override',
    );
    assert.ok(!/[\u00b7\u2022]/.test(css), 'glass-icons.css must contain zero middle dots');
  });

  it('wires renderShellGlassIcon into TopHeader, WorkspaceBar, ScaleRail, StatusBar, and imports glass-icons.css in main.ts', () => {
    assert.ok(
      uiSrc('main.ts').includes("import './styles/glass-icons.css'"),
      'main.ts must import glass-icons.css',
    );
    for (const comp of ['TopHeader.ts', 'WorkspaceBar.ts', 'ScaleRail.ts', 'StatusBar.ts']) {
      const code = uiSrc(`components/${comp}`);
      assert.ok(
        code.includes('renderShellGlassIcon('),
        `${comp} must wire renderShellGlassIcon(...)`,
      );
    }
  });
});
