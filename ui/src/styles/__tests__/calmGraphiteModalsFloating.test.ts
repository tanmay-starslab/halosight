import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const floatingWindowsCss = readFileSync(resolve(process.cwd(), 'src/styles/floating-windows.css'), 'utf8');
const agentDashboardCss = readFileSync(resolve(process.cwd(), 'src/styles/agent-dashboard.css'), 'utf8');
const labsHubModalCss = readFileSync(resolve(process.cwd(), 'src/styles/labs-hub-modal.css'), 'utf8');
const settingsModalCss = readFileSync(resolve(process.cwd(), 'src/styles/settings-modal.css'), 'utf8');

function extractRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(rx);
  assert.ok(match, `Expected CSS rule for selector "${selector}"`);
  return match[1];
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got "${hex}"`);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1: [number, number, number], c2: [number, number, number]): number {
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

  it('maintains WCAG 2.2 AA (>= 4.5:1) contrast for dark and light semantic chips and actions', () => {
    const pairs: Array<[string, string, string]> = [
      ['floating accent button', '#ffffff', '#0f4c81'],
      ['floating native badge (light)', '#065f46', '#e6f6ef'],
      ['labs rust badge (light)', '#065f46', '#e6f6ef'],
      ['labs bridge badge (light)', '#0c4a6e', '#e7f2fc'],
      ['orca completed chip (dark)', '#f0fdf4', '#14532d'],
      ['orca completed chip (light)', '#14532d', '#dcfce7'],
      ['orca running chip (dark)', '#eff6ff', '#1e3a8a'],
      ['orca running chip (light)', '#1e3a8a', '#dbeafe'],
      ['orca pending chip (dark)', '#fffbeb', '#78350f'],
      ['orca pending chip (light)', '#78350f', '#fef3c7'],
      ['orca failed chip (dark)', '#fef2f2', '#7f1d1d'],
      ['orca failed chip (light)', '#7f1d1d', '#fee2e2'],
      ['slurm chip (dark)', '#eef2ff', '#312e81'],
      ['slurm chip (light)', '#312e81', '#e0e7ff'],
      ['calm graphite dark text on surface-1', '#ececec', '#212121'],
      ['calm graphite dark muted text on surface-2', '#b4b4b4', '#2a2a2a'],
      ['calm graphite light text on surface-1', '#111318', '#ffffff'],
      ['calm graphite light muted text on surface-2', '#475569', '#f4f4f4'],
    ];

    for (const [label, fg, bg] of pairs) {
      const ratio = contrastRatio(parseHexRgb(fg), parseHexRgb(bg));
      assert.ok(
        ratio >= 4.5,
        `Expected WCAG 2.2 AA (>= 4.5:1) for ${label} (${fg} on ${bg}), got ${ratio.toFixed(2)}:1`,
      );
    }
  });
});
