import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  ASK_LOADING_PHASES,
  ASK_STARTER_PROMPTS,
  MAX_COMPOSER_HEIGHT_PX,
  buildContextStarterPrompts,
  computeComposerHeightPx,
  resolveConfiguredApiBase,
  type AskStudioContext,
} from '../AskChatDrawer';
import {
  SPECTRA_CONTROLS_COLLAPSED_KEY,
  readSpectraControlsCollapsed,
  writeSpectraControlsCollapsed,
} from '../SpectraPane';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

class MemoryStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('Ask AI Copilot UX polish', () => {
  it('provides 3 concise context-aware starter prompts adapted to active ion, scale, and R', () => {
    assert.equal(ASK_STARTER_PROMPTS.length, 3);

    const cgmCtx: AskStudioContext = {
      scale: 'CGM',
      galaxyName: 'Subhalo 488530',
      suite: 'TNG50-1',
      redshift: 0,
      bKpc: 69,
      activeTab: 'spectra',
      rUV: 18000,
      topIons: [
        { name: 'HI', logN: 15.2 },
        { name: 'OVI', logN: 14.3 },
      ],
    };
    assert.deepEqual(buildContextStarterPrompts(cgmCtx), [
      'Explain the current O VI profile',
      'Compare cool vs hot halo gas',
      'Check detectability at R = 18000',
    ]);

    const icmCtx: AskStudioContext = {
      scale: 'ICM',
      galaxyName: 'Cluster 12',
      suite: 'TNG-Cluster',
      redshift: 0.1,
      bKpc: 250,
      activeTab: 'spectra',
      rXray: 2500,
      topIons: [{ name: 'OVII', logN: 16.1 }],
    };
    assert.deepEqual(buildContextStarterPrompts(icmCtx), [
      'Explain the current O VII profile',
      'Compare cool core vs hot ICM gas',
      'Check detectability at R = 2500',
    ]);

    const ismCtx: AskStudioContext = {
      scale: 'ISM',
      galaxyName: 'TIGRESS R8',
      suite: 'TIGRESS',
      redshift: 0,
      bKpc: 0.05,
      activeTab: 'spectra',
      rUV: 45000,
      topIons: [{ name: 'MgII', logN: 14.8 }],
    };
    assert.deepEqual(buildContextStarterPrompts(ismCtx), [
      'Explain the current Mg II profile',
      'Compare cold vs warm ISM phases',
      'Check detectability at R = 45000',
    ]);
  });

  it('auto-growing composer height clamps cleanly up to 120px', () => {
    assert.equal(MAX_COMPOSER_HEIGHT_PX, 120);
    assert.equal(computeComposerHeightPx(0), 22);
    assert.equal(computeComposerHeightPx(18), 22);
    assert.equal(computeComposerHeightPx(54), 54);
    assert.equal(computeComposerHeightPx(120), 120);
    assert.equal(computeComposerHeightPx(260), 120);
  });

  it('uses animated skeleton with phase progress, AI draft tag, Copy and Re-ask, and reduced-motion support', () => {
    assert.deepEqual(ASK_LOADING_PHASES, [
      'Thinking…',
      'Inspecting spectra…',
      'Synthesizing response…',
    ]);

    const askSrc = src('components/AskChatDrawer.ts');
    assert.ok(askSrc.includes("document.createElement('textarea')"), 'composer must use <textarea>');
    assert.ok(askSrc.includes('this.inputEl.rows = 1;'), 'composer must start at rows=1');
    assert.ok(askSrc.includes('data-ask-skeleton'), 'must render skeleton loader');
    assert.ok(askSrc.includes('data-ask-phase'), 'must render phase progress text');
    assert.ok(!askSrc.includes('@keyframes ask-spin'), 'must not use static spinner animation');
    assert.ok(askSrc.includes("reply.fromModel ? 'AI draft' : 'Built-in text'"), 'only model output is tagged as AI draft');
    assert.ok(askSrc.includes('data-ask-copy'), 'must provide Copy affordance');
    assert.ok(askSrc.includes('data-ask-reask'), 'must provide Re-ask affordance');
    assert.ok(askSrc.includes('@media (prefers-reduced-motion: reduce)'), 'must honor prefers-reduced-motion');
    assert.ok(askSrc.includes("[data-reduced-motion='true'] .ask-skeleton-line"), 'must honor app reduced-motion toggle');
    assert.ok(!/[\u00b7\u2022]/.test(askSrc), 'must contain zero dot separators');
  });
});

describe('Spectra pane ergonomics and WCAG 2.2 AA focus rings', () => {
  it('persists secondary spectra controls bar collapse state in localStorage', () => {
    const storage = new MemoryStorage();
    const prev = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).localStorage = storage;
    try {
      assert.equal(readSpectraControlsCollapsed(), false);
      writeSpectraControlsCollapsed(true);
      assert.equal(storage.getItem(SPECTRA_CONTROLS_COLLAPSED_KEY), '1');
      assert.equal(readSpectraControlsCollapsed(), true);
      writeSpectraControlsCollapsed(false);
      assert.equal(storage.getItem(SPECTRA_CONTROLS_COLLAPSED_KEY), '0');
      assert.equal(readSpectraControlsCollapsed(), false);
    } finally {
      (globalThis as Record<string, unknown>).localStorage = prev;
    }
  });

  it('wires collapsible controls toggle, Shift+C shortcut, and WCAG 2.2 AA focus-not-obscured rules', () => {
    const spectraSrc = src('components/SpectraPane.ts');
    assert.ok(spectraSrc.includes('data-action="toggle-spectra-controls-bar"'));
    assert.ok(spectraSrc.includes('aria-controls="spectra-context-row"'));
    assert.ok(spectraSrc.includes('data-tip-shortcut="Shift+C"'));
    assert.ok(spectraSrc.includes('this.toggleControlsBar()'));

    const css = src('styles/studio.css');
    assert.ok(css.includes('.spectra-row-context .mini-pill-btn:focus-visible'));
    assert.ok(css.includes('.spectra-row-context .spectra-telemetry-pill:focus-visible'));
    assert.ok(css.includes('.spectra-compare-mode-btn:focus-visible'));
    assert.ok(css.includes('scroll-margin-top: 56px;'));
    assert.ok(css.includes('scroll-margin-bottom: 44px;'));
  });
});

describe('AskChatDrawer resolveConfiguredApiBase security hardening', () => {
  function withMockWindow(
    opts: {
      origin?: string;
      protocol?: string;
      search?: string;
      storedChatApi?: string | null;
      globalChatApi?: string;
    },
    fn: () => void,
  ): void {
    const storage = new MemoryStorage();
    if (opts.storedChatApi) {
      storage.setItem('cgs.chatApi', opts.storedChatApi);
    }
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const mockWin: Record<string, unknown> = {
      location: {
        origin: opts.origin ?? 'https://halosight.app',
        protocol: opts.protocol ?? 'https:',
        search: opts.search ?? '',
      },
      localStorage: storage,
    };
    if (opts.globalChatApi !== undefined) {
      mockWin.__CGS_CHAT_API__ = opts.globalChatApi;
    }
    (globalThis as Record<string, unknown>).window = mockWin;
    try {
      fn();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  }

  it('rejects cross-origin, non-HTTP(S), spoofed-host, and credentialed query overrides', () => {
    const blockedQueries = [
      '?chatApi=https://attacker.example',
      '?api=https://evil.example/api',
      '?chatApi=http://localhost.attacker.example:8790',
      '?chatApi=http://127.0.0.1.attacker.example',
      '?chatApi=javascript:alert(1)',
      '?chatApi=file:///etc/passwd',
      '?chatApi=http://user:pass@localhost:8790',
    ];
    for (const search of blockedQueries) {
      withMockWindow({ search }, () => {
        assert.equal(resolveConfiguredApiBase(), '', `expected ${search} to be rejected`);
      });
    }
  });

  it('rejects cross-origin localStorage cgs.chatApi overrides', () => {
    withMockWindow({ storedChatApi: 'https://attacker.example/exfil' }, () => {
      assert.equal(resolveConfiguredApiBase(), '');
    });
    withMockWindow({ storedChatApi: 'http://localhost.attacker.example:8790' }, () => {
      assert.equal(resolveConfiguredApiBase(), '');
    });
  });

  it('allows same-origin and loopback query and localStorage overrides', () => {
    withMockWindow({ search: '?chatApi=http://127.0.0.1:8790/' }, () => {
      assert.equal(resolveConfiguredApiBase(), 'http://127.0.0.1:8790');
    });
    withMockWindow({ search: '?api=http://localhost:8790/' }, () => {
      assert.equal(resolveConfiguredApiBase(), 'http://localhost:8790');
    });
    withMockWindow({ search: '?chatApi=https://halosight.app/backend/' }, () => {
      assert.equal(resolveConfiguredApiBase(), 'https://halosight.app/backend');
    });
    withMockWindow({ storedChatApi: 'http://127.0.0.1:8790/' }, () => {
      assert.equal(resolveConfiguredApiBase(), 'http://127.0.0.1:8790');
    });
    withMockWindow({ storedChatApi: 'https://halosight.app/api/' }, () => {
      assert.equal(resolveConfiguredApiBase(), 'https://halosight.app/api');
    });
  });
});

describe('Wave 14 Core UI XSS, accessibility, and lifecycle invariants', () => {
  it('SpectraPane avoids DOM XSS in subset badge and sightline finder and cleans up listeners/RAF', () => {
    const spectraSrc = src('components/SpectraPane.ts');
    assert.ok(
      spectraSrc.includes('this.subsetContribBadgeEl.replaceChildren(swatchEl, labelEl, clearBtn);'),
      'syncSubsetContribBadge must build DOM nodes safely without innerHTML',
    );
    const finderSrc = src('components/spectra/sightlineFinderTools.ts');
    assert.ok(
      finderSrc.includes('${escapeHtml(formatCompactRayId(row.id))}'),
      'renderSightlineFinderRowsDom must escape formatCompactRayId(row.id)',
    );
    assert.ok(
      !spectraSrc.includes("document.addEventListener('click'"),
      'SpectraPane must not leak anonymous document click listeners',
    );
    assert.ok(spectraSrc.includes('this.unsubStore = store.subscribe('));
    assert.ok(spectraSrc.includes('this.unsubStore?.();'));
    assert.ok(spectraSrc.includes('cancelAnimationFrame(this.pendingFrame);'));
  });

  it('CamelsSuiteModal, CommandPalette, SettingsModal, and JwstNebularModal enforce a11y and lifecycle cleanup', () => {
    const camelsSrc = src('components/CamelsSuiteModal.ts');
    assert.ok(camelsSrc.includes('dispose(): void'));
    assert.ok(camelsSrc.includes('this.resizeObserver?.disconnect();'));
    assert.ok(camelsSrc.includes('this.unsubStore?.();'));
    assert.ok(camelsSrc.includes('this.previousFocus'));

    const paletteSrc = src('components/CommandPalette.ts');
    assert.ok(paletteSrc.includes('role="combobox"'));
    assert.ok(paletteSrc.includes('role="listbox"'));
    assert.ok(paletteSrc.includes("row.setAttribute('role', 'option')"));
    assert.ok(paletteSrc.includes('aria-activedescendant'));
    assert.ok(paletteSrc.includes('e.stopPropagation();'));
    assert.ok(paletteSrc.includes('dispose(): void'));

    const settingsSrc = src('components/SettingsModal.ts');
    assert.ok(settingsSrc.includes("this.el.setAttribute('aria-hidden', 'true')"));
    assert.ok(settingsSrc.includes("this.el.setAttribute('aria-hidden', 'false')"));
    assert.ok(settingsSrc.includes('this.unsubStore = store.subscribe('));
    assert.ok(settingsSrc.includes('this.unsubStore?.();'));
    assert.ok(settingsSrc.includes('this._focusTrap?.deactivate({ restoreFocus: !opts?.silent })'));

    const jwstSrc = src('components/JwstNebularModal.ts');
    assert.ok(jwstSrc.includes('private analyzeAbort: AbortController | null = null;'));
    assert.ok(jwstSrc.includes('private runGeneration = 0;'));
    assert.ok(jwstSrc.includes('signal: controller.signal'));
    assert.ok(jwstSrc.includes("this.el.setAttribute('aria-hidden', 'true')"));
    assert.ok(jwstSrc.includes("this.el.setAttribute('aria-hidden', 'false')"));
    assert.ok(jwstSrc.includes('this.previousFocus'));
  });
});
