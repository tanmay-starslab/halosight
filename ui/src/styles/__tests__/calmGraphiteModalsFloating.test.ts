import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const studioCss = readFileSync(resolve(process.cwd(), 'src/styles/studio.css'), 'utf8');
const floatingWindowsCss = readFileSync(resolve(process.cwd(), 'src/styles/floating-windows.css'), 'utf8');
const agentDashboardCss = readFileSync(resolve(process.cwd(), 'src/styles/agent-dashboard.css'), 'utf8');
const labsHubModalCss = readFileSync(resolve(process.cwd(), 'src/styles/labs-hub-modal.css'), 'utf8');
const settingsModalCss = readFileSync(resolve(process.cwd(), 'src/styles/settings-modal.css'), 'utf8');
const topHeaderDropdownCss = readFileSync(resolve(process.cwd(), 'src/styles/top-header-menu-dropdown.css'), 'utf8');
const askChatDrawerCss = readFileSync(resolve(process.cwd(), 'src/styles/ask-chat-drawer.css'), 'utf8');
const terminalDrawerCss = readFileSync(resolve(process.cwd(), 'src/styles/terminal-drawer.css'), 'utf8');
const notebookConsoleDrawerCss = readFileSync(resolve(process.cwd(), 'src/styles/notebook-console-drawer.css'), 'utf8');

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

function extractRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(rx);
  assert.ok(match, `Expected CSS rule for selector "${selector}"`);
  return match[1];
}

function extractDecl(ruleBody: string, property: string): string {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`(?:^|;|\\n)\\s*${escaped}\\s*:\\s*([^;]+);`);
  const match = ruleBody.match(rx);
  assert.ok(match, `Expected CSS declaration "${property}" in rule:\n${ruleBody}`);
  return match[1].trim();
}

function parseCustomProps(ruleBody: string): Record<string, string> {
  const props: Record<string, string> = {};
  const rx = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(ruleBody)) !== null) {
    props[m[1]] = m[2].trim();
  }
  return props;
}

function resolveCssValue(raw: string, tokens: Record<string, string>, depth = 0): string {
  assert.ok(depth < 10, `Circular CSS var() reference while resolving "${raw}"`);
  const trimmed = raw.trim();
  const varMatch = trimmed.match(/^var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*(.+))?\)$/);
  if (!varMatch) return trimmed;
  const [, name, fallback] = varMatch;
  if (tokens[name] !== undefined) {
    return resolveCssValue(tokens[name], tokens, depth + 1);
  }
  assert.ok(fallback !== undefined, `Unresolved CSS variable "${name}" with no fallback`);
  return resolveCssValue(fallback, tokens, depth + 1);
}

function parseCssColor(value: string): Rgba {
  const v = value.trim();
  if (v.startsWith('#')) {
    const clean = v.slice(1);
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16),
        parseInt(clean[1] + clean[1], 16),
        parseInt(clean[2] + clean[2], 16),
        1,
      ];
    }
    assert.equal(clean.length, 6, `Expected 3- or 6-digit hex color, got "${value}"`);
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
      1,
    ];
  }
  const rgbaMatch = v.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/,
  );
  assert.ok(rgbaMatch, `Expected hex or rgb()/rgba() color, got "${value}"`);
  return [
    Number(rgbaMatch[1]),
    Number(rgbaMatch[2]),
    Number(rgbaMatch[3]),
    rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
  ];
}

function compositeOver(fg: Rgba, bg: Rgb): Rgb {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

function resolveColorOver(raw: string, tokens: Record<string, string>, backdrop: Rgb): Rgb {
  const resolved = resolveCssValue(raw, tokens);
  return compositeOver(parseCssColor(resolved), backdrop);
}

function relativeLuminance([r, g, b]: Rgb): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1: Rgb, c2: Rgb): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('Wave-83D calm graphite cohesion for modals and floating windows', () => {
  it('uses semantic calm graphite surface CSS variables across all four stylesheets', () => {
    // floating-windows.css dark & light tokens
    const fwDark = extractRuleBody(floatingWindowsCss, ":root,\n[data-theme='dark']");
    const fwLight = extractRuleBody(floatingWindowsCss, "[data-theme='light']");
    for (const block of [fwDark, fwLight]) {
      assert.match(block, /--fw-surface:\s*var\(--bg-surface-1,/);
      assert.match(block, /--fw-surface-elevated:\s*var\(--bg-surface-2,/);
      assert.match(block, /--fw-border:\s*var\(--border-subtle,/);
      assert.match(block, /--fw-btn-bg:\s*transparent;/);
      assert.match(block, /--fw-btn-border:\s*transparent;/);
      assert.match(block, /--fw-btn-hover:\s*var\(--bg-hover,/);
    }

    // agent-dashboard.css
    const wsDialog = extractRuleBody(agentDashboardCss, '.agent-ws-dialog');
    const wsRail = extractRuleBody(agentDashboardCss, '.agent-ws-rail');
    const wsCard = extractRuleBody(agentDashboardCss, '.agent-ws-form-card,\n.agent-ws-card');
    assert.match(wsDialog, /background:\s*var\(--bg-surface-1\);/);
    assert.match(wsDialog, /border:\s*1px solid var\(--border-subtle\);/);
    assert.match(wsRail, /background:\s*var\(--bg-surface-2\);/);
    assert.match(wsRail, /border-right:\s*1px solid var\(--border-subtle\);/);
    assert.match(wsCard, /background:\s*var\(--bg-surface-2\);/);
    assert.match(wsCard, /border:\s*1px solid var\(--border-subtle\);/);

    // labs-hub-modal.css
    const labsWindow = extractRuleBody(labsHubModalCss, '.labs-hub-window');
    const labsHeader = extractRuleBody(labsHubModalCss, '.labs-hub-header');
    const labsCard = extractRuleBody(labsHubModalCss, '.labs-hub-card');
    assert.match(labsWindow, /background:\s*var\(--bg-surface-1\);/);
    assert.match(labsWindow, /border:\s*1px solid var\(--border-subtle\);/);
    assert.match(labsHeader, /background:\s*var\(--bg-surface-1\);/);
    assert.match(labsHeader, /border-bottom:\s*1px solid var\(--border-subtle\);/);
    assert.match(labsCard, /background:\s*var\(--bg-surface-2\);/);
    assert.match(labsCard, /border:\s*1px solid var\(--border-subtle\);/);

    // settings-modal.css
    const settingsCard = extractRuleBody(settingsModalCss, '.settings-card');
    const settingsSidebar = extractRuleBody(settingsModalCss, '.settings-sidebar');
    const settingsGroup = extractRuleBody(settingsModalCss, '.settings-group');
    assert.match(settingsCard, /background:\s*var\(--bg-surface-1\);/);
    assert.match(settingsCard, /border:\s*1px solid var\(--border-subtle\);/);
    assert.match(settingsSidebar, /background:\s*var\(--bg-surface-2\);/);
    assert.match(settingsSidebar, /border-right:\s*1px solid var\(--border-subtle\);/);
    assert.match(settingsGroup, /background:\s*var\(--bg-surface-2\);/);
    assert.match(settingsGroup, /border:\s*1px solid var\(--border-subtle\);/);
  });

  it('styles secondary buttons as borderless ghost controls (6-8px radius, hover-reveal surface)', () => {
    const ghostButtons: Array<[string, string, string]> = [
      ['floating-windows.css', floatingWindowsCss, '.cgs-fw-ctrl-btn'],
      ['floating-windows.css', floatingWindowsCss, '.cgs-fw-dock-pill'],
      ['floating-windows.css', floatingWindowsCss, '.labs-hub-toolkit-float'],
      ['agent-dashboard.css', agentDashboardCss, '.agent-ws-btn'],
      ['agent-dashboard.css', agentDashboardCss, '.tw-btn'],
      ['agent-dashboard.css', agentDashboardCss, '.tw-snippet-btn'],
      ['labs-hub-modal.css', labsHubModalCss, '.labs-hub-close-btn'],
      ['labs-hub-modal.css', labsHubModalCss, '.labs-hub-clear-btn'],
      ['labs-hub-modal.css', labsHubModalCss, '.labs-hub-explainer-toggle'],
      ['settings-modal.css', settingsModalCss, '.settings-sidebar-reset'],
      ['settings-modal.css', settingsModalCss, '.settings-danger-btn'],
    ];

    for (const [file, css, selector] of ghostButtons) {
      const rule = extractRuleBody(css, selector);
      const radiusMatch = rule.match(/border-radius:\s*(\d+)px;/);
      assert.ok(radiusMatch, `Expected numeric px border-radius on ${selector} in ${file}`);
      const radius = Number(radiusMatch[1]);
      assert.ok(
        radius >= 6 && radius <= 8,
        `Expected 6-8px border-radius on ${selector} in ${file}, got ${radius}px`,
      );
      assert.match(
        rule,
        /border:\s*1px solid transparent;/,
        `Expected borderless ghost border on ${selector} in ${file}`,
      );
      assert.match(
        rule,
        /background:\s*(?:transparent|var\(--fw-(?:btn|dock-pill)-bg\));/,
        `Expected transparent resting background on ${selector} in ${file}`,
      );
    }
  });

  it('eliminates bordered 999px pill badges across all four stylesheets', () => {
    const badgeSelectors: Array<[string, string, string]> = [
      ['floating-windows.css', floatingWindowsCss, '.cgs-fw-badge'],
      ['floating-windows.css', floatingWindowsCss, '.cgs-fw-provenance-pill'],
      ['agent-dashboard.css', agentDashboardCss, '.agent-ws-badge,\n.agent-ws-pill'],
      ['agent-dashboard.css', agentDashboardCss, '.astro-orca-pill'],
      ['agent-dashboard.css', agentDashboardCss, '.cluster-wb-pill'],
      ['agent-dashboard.css', agentDashboardCss, '.tw-status-pill'],
      ['agent-dashboard.css', agentDashboardCss, '.worker-sup-pill'],
      ['agent-dashboard.css', agentDashboardCss, '.tw-attached-worker-badge'],
      ['labs-hub-modal.css', labsHubModalCss, '.labs-hub-toolkit-badge'],
      ['settings-modal.css', settingsModalCss, '.settings-status-pill'],
      ['settings-modal.css', settingsModalCss, '.settings-backends-env-pill'],
      ['settings-modal.css', settingsModalCss, '.settings-backends-summary-pill'],
      ['settings-modal.css', settingsModalCss, '.settings-backend-badge'],
    ];

    for (const [file, css, selector] of badgeSelectors) {
      const rule = extractRuleBody(css, selector);
      assert.doesNotMatch(
        rule,
        /border-radius:\s*999px;/,
        `${selector} in ${file} must not use 999px pill radius`,
      );
      assert.match(
        rule,
        /border:\s*none;/,
        `${selector} in ${file} must be borderless (no heavy bordered pill chrome)`,
      );
    }

    // floating-windows.css and labs-hub-modal.css should have zero 999px anywhere
    assert.doesNotMatch(floatingWindowsCss, /999px/);
    assert.doesNotMatch(labsHubModalCss, /999px/);
  });

  it('maintains WCAG 2.2 AA (>= 4.5:1) contrast derived from actual CSS declarations', () => {
    const darkTokens: Record<string, string> = {
      ...parseCustomProps(extractRuleBody(studioCss, ":root,\n[data-theme='dark']")),
      ...parseCustomProps(extractRuleBody(floatingWindowsCss, ":root,\n[data-theme='dark']")),
    };
    const lightTokens: Record<string, string> = {
      ...darkTokens,
      ...parseCustomProps(extractRuleBody(studioCss, "[data-theme='light']")),
      ...parseCustomProps(extractRuleBody(floatingWindowsCss, "[data-theme='light']")),
    };

    const darkCanvas = resolveColorOver('var(--bg-canvas)', darkTokens, [0, 0, 0]);
    const lightCanvas = resolveColorOver('var(--bg-canvas)', lightTokens, [255, 255, 255]);
    const darkSurface1 = resolveColorOver('var(--bg-surface-1)', darkTokens, darkCanvas);
    const darkSurface2 = resolveColorOver('var(--bg-surface-2)', darkTokens, darkCanvas);
    const lightSurface1 = resolveColorOver('var(--bg-surface-1)', lightTokens, lightCanvas);
    const lightSurface2 = resolveColorOver('var(--bg-surface-2)', lightTokens, lightCanvas);

    const checkRuleContrast = (
      label: string,
      css: string,
      selector: string,
      tokens: Record<string, string>,
      backdrop: Rgb,
    ) => {
      const body = extractRuleBody(css, selector);
      const bg = resolveColorOver(extractDecl(body, 'background'), tokens, backdrop);
      const fg = resolveColorOver(extractDecl(body, 'color'), tokens, bg);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `Expected WCAG 2.2 AA (>= 4.5:1) for ${label} (${selector}), got ${ratio.toFixed(2)}:1`,
      );
    };

    // Theme surface & text tokens from studio.css
    const tokenPairs: Array<[string, string, Rgb, Record<string, string>]> = [
      ['dark --text-primary on --bg-surface-1', 'var(--text-primary)', darkSurface1, darkTokens],
      ['dark --text-secondary on --bg-surface-2', 'var(--text-secondary)', darkSurface2, darkTokens],
      ['light --text-primary on --bg-surface-1', 'var(--text-primary)', lightSurface1, lightTokens],
      ['light --text-secondary on --bg-surface-2', 'var(--text-secondary)', lightSurface2, lightTokens],
    ];
    for (const [label, fgToken, surfaceBg, tokens] of tokenPairs) {
      const fg = resolveColorOver(fgToken, tokens, surfaceBg);
      const ratio = contrastRatio(fg, surfaceBg);
      assert.ok(ratio >= 4.5, `Expected WCAG 2.2 AA (>= 4.5:1) for ${label}, got ${ratio.toFixed(2)}:1`);
    }

    // Floating windows accent button & provenance chips
    for (const [theme, tokens, backdrop] of [
      ['dark', darkTokens, darkSurface1],
      ['light', lightTokens, lightSurface1],
    ] as const) {
      const accentBg = resolveColorOver('var(--fw-accent-bg)', tokens, backdrop);
      const accentFg = resolveColorOver('var(--fw-accent-fg)', tokens, accentBg);
      const ratio = contrastRatio(accentFg, accentBg);
      assert.ok(ratio >= 4.5, `Expected >= 4.5:1 for floating accent (${theme}), got ${ratio.toFixed(2)}:1`);
    }
    checkRuleContrast('floating native badge (dark)', floatingWindowsCss, '.cgs-fw-provenance-pill.is-native', darkTokens, darkSurface1);
    checkRuleContrast('floating native badge (light)', floatingWindowsCss, "[data-theme='light'] .cgs-fw-provenance-pill.is-native", lightTokens, lightSurface1);
    checkRuleContrast('floating preview badge (dark)', floatingWindowsCss, '.cgs-fw-provenance-pill.is-preview', darkTokens, darkSurface1);
    checkRuleContrast('floating preview badge (light)', floatingWindowsCss, "[data-theme='light'] .cgs-fw-provenance-pill.is-preview", lightTokens, lightSurface1);

    // Labs Hub badges
    checkRuleContrast('labs rust badge (dark)', labsHubModalCss, '.labs-hub-toolkit-badge.is-rust', darkTokens, darkSurface2);
    checkRuleContrast('labs rust badge (light)', labsHubModalCss, "[data-theme='light'] .labs-hub-toolkit-badge.is-rust", lightTokens, lightSurface1);
    checkRuleContrast('labs bridge badge (dark)', labsHubModalCss, '.labs-hub-toolkit-badge.is-bridge', darkTokens, darkSurface2);
    checkRuleContrast('labs bridge badge (light)', labsHubModalCss, "[data-theme='light'] .labs-hub-toolkit-badge.is-bridge", lightTokens, lightSurface1);

    // Agent Dashboard chips (Orca, Cluster, Terminal Workbench, Worker Supervisor)
    checkRuleContrast('orca completed chip (dark)', agentDashboardCss, '.astro-orca-pill.is-completed', darkTokens, darkSurface2);
    checkRuleContrast('orca completed chip (light)', agentDashboardCss, "[data-theme='light'] .astro-orca-pill.is-completed", lightTokens, lightSurface2);
    checkRuleContrast('orca running chip (dark)', agentDashboardCss, '.astro-orca-pill.is-running,\n.astro-orca-pill.is-ready', darkTokens, darkSurface2);
    checkRuleContrast('orca running chip (light)', agentDashboardCss, "[data-theme='light'] .astro-orca-pill.is-running,\n[data-theme='light'] .astro-orca-pill.is-ready", lightTokens, lightSurface2);
    checkRuleContrast('orca pending chip (dark)', agentDashboardCss, '.astro-orca-pill.is-pending_approval,\n.astro-orca-pill.is-waiting_approval', darkTokens, darkSurface2);
    checkRuleContrast('orca pending chip (light)', agentDashboardCss, "[data-theme='light'] .astro-orca-pill.is-pending_approval,\n[data-theme='light'] .astro-orca-pill.is-waiting_approval", lightTokens, lightSurface2);
    checkRuleContrast('orca failed chip (dark)', agentDashboardCss, '.astro-orca-pill.is-failed,\n.astro-orca-pill.is-rejected', darkTokens, darkSurface2);
    checkRuleContrast('orca failed chip (light)', agentDashboardCss, "[data-theme='light'] .astro-orca-pill.is-failed,\n[data-theme='light'] .astro-orca-pill.is-rejected", lightTokens, lightSurface2);
    checkRuleContrast('slurm chip (dark)', agentDashboardCss, '.astro-orca-target-badge.is-slurm,\n.cluster-wb-pill.is-slurm', darkTokens, darkSurface2);
    checkRuleContrast('slurm chip (light)', agentDashboardCss, "[data-theme='light'] .astro-orca-target-badge.is-slurm,\n[data-theme='light'] .cluster-wb-pill.is-slurm", lightTokens, lightSurface2);
    checkRuleContrast('cluster online chip (dark)', agentDashboardCss, '.cluster-wb-pill.is-online', darkTokens, darkSurface2);
    checkRuleContrast('cluster online chip (light)', agentDashboardCss, "[data-theme='light'] .cluster-wb-pill.is-online", lightTokens, lightSurface2);
    checkRuleContrast('cluster offline chip (dark)', agentDashboardCss, '.cluster-wb-pill.is-offline', darkTokens, darkSurface2);
    checkRuleContrast('cluster offline chip (light)', agentDashboardCss, "[data-theme='light'] .cluster-wb-pill.is-offline", lightTokens, lightSurface2);
    checkRuleContrast('tw enabled chip (dark)', agentDashboardCss, '.tw-status-pill.is-enabled', darkTokens, darkSurface1);
    checkRuleContrast('tw enabled chip (light)', agentDashboardCss, "[data-theme='light'] .tw-status-pill.is-enabled", lightTokens, lightSurface1);
    checkRuleContrast('tw disabled chip (dark)', agentDashboardCss, '.tw-status-pill.is-disabled', darkTokens, darkSurface1);
    checkRuleContrast('tw disabled chip (light)', agentDashboardCss, "[data-theme='light'] .tw-status-pill.is-disabled", lightTokens, lightSurface1);

    // Settings Modal chips
    checkRuleContrast('settings status on chip (dark)', settingsModalCss, '.settings-status-pill.is-on', darkTokens, darkSurface2);
    checkRuleContrast('settings status on chip (light)', settingsModalCss, "[data-theme='light'] .settings-status-pill.is-on", lightTokens, lightSurface1);
    checkRuleContrast('settings backend native chip (dark)', settingsModalCss, '.settings-backend-badge.is-native', darkTokens, darkSurface2);
    checkRuleContrast('settings backend native chip (light)', settingsModalCss, "[data-theme='light'] .settings-backend-badge.is-native", lightTokens, lightSurface2);
  });

  it('enforces >=24px WCAG 2.2 target size on provenance pill and stacks open menus/drawers above floating windows', () => {
    const pillRule = extractRuleBody(floatingWindowsCss, '.cgs-fw-provenance-pill');
    assert.match(pillRule, /min-height:\s*24px;/, '.cgs-fw-provenance-pill must enforce >=24px min-height');

    const openMenuRule = extractRuleBody(topHeaderDropdownCss, '.top-header.has-open-menu');
    assert.match(openMenuRule, /z-index:\s*calc\(var\(--z-modal\)\s*-\s*10\);/);

    assert.match(
      extractRuleBody(askChatDrawerCss, '#ask-chat-drawer.open'),
      /z-index:\s*calc\(var\(--z-floating-dock\)\s*\+\s*5\);/,
    );
    assert.match(
      extractRuleBody(terminalDrawerCss, '.terminal-drawer.is-open'),
      /z-index:\s*calc\(var\(--z-floating-dock\)\s*\+\s*5\);/,
    );
    assert.match(
      extractRuleBody(notebookConsoleDrawerCss, '.nb-drawer.open'),
      /z-index:\s*calc\(var\(--z-floating-dock\)\s*\+\s*5\);/,
    );
  });
});
