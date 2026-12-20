import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { SettingsModal, buildBulkMissingBackendsCommand } from '../SettingsModal';
import {
  SettingsStore,
  getDefaultSettings,
  isValidBackendExecutionMode,
  sanitizeBackendModeByToolkit,
  sanitizeSettingsPatch,
} from '../../state/settings';

describe('Phase A1: Scientific Backends settings state', () => {
  it('defaults backendModeByToolkit to an empty map and validates modes', () => {
    const defaults = getDefaultSettings();
    assert.deepEqual(defaults.backendModeByToolkit, {});
    assert.equal(isValidBackendExecutionMode('auto'), true);
    assert.equal(isValidBackendExecutionMode('upstream'), true);
    assert.equal(isValidBackendExecutionMode('preview'), true);
    assert.equal(isValidBackendExecutionMode('turbo'), false);
    assert.equal(isValidBackendExecutionMode(42), false);
  });

  it('sanitizes backendModeByToolkit and drops invalid keys, invalid modes, and default auto entries', () => {
    const cleaned = sanitizeBackendModeByToolkit({
      PyNeb: 'upstream',
      'trident-yt': 'preview',
      astropy: 'auto',
      '../etc/passwd': 'upstream',
      yt: 'invalid_mode',
      '': 'preview',
    });
    assert.deepEqual(cleaned, {
      pyneb: 'upstream',
      'trident-yt': 'preview',
    });

    const patch = sanitizeSettingsPatch({
      backendModeByToolkit: {
        bagpipes: 'preview',
        colossus: 'upstream',
        invalid: 'nope',
      },
    });
    assert.deepEqual(patch.backendModeByToolkit, {
      bagpipes: 'preview',
      colossus: 'upstream',
    });
  });

  it('persists, updates, exports, imports, and resets backendModeByToolkit in SettingsStore', () => {
    const store = new SettingsStore();
    assert.equal(store.getBackendMode('pyneb'), 'auto');

    store.setBackendMode('pyneb', 'upstream');
    store.setBackendMode('yt', 'preview');
    assert.equal(store.getBackendMode('pyneb'), 'upstream');
    assert.equal(store.getBackendMode('yt'), 'preview');
    assert.deepEqual(store.get().backendModeByToolkit, {
      pyneb: 'upstream',
      yt: 'preview',
    });

    // Setting back to auto removes override cleanly
    store.setBackendMode('yt', 'auto');
    assert.equal(store.getBackendMode('yt'), 'auto');
    assert.deepEqual(store.get().backendModeByToolkit, {
      pyneb: 'upstream',
    });

    const exported = store.exportJson();
    store.reset();
    assert.deepEqual(store.get().backendModeByToolkit, {});

    const imported = store.importJson(exported);
    assert.equal(imported.ok, true);
    assert.equal(store.getBackendMode('pyneb'), 'upstream');

    store.dispose();
  });
});

describe('Phase A1: SettingsModal Scientific Backends UI (mounted)', () => {
  const pkg = (id: string, installed: boolean, upstream_exec = true) => ({
    id,
    toolkit_id: id,
    name: id,
    category: 'sed',
    kind: 'python',
    import_name: id,
    pip_package: id,
    installed,
    version: installed ? '1.2.3' : null,
    mode: 'auto',
    upstream_exec,
    install_cmd: `pip install ${id}`,
    mamba_cmd: `mamba install -c conda-forge ${id}`,
    upgrade_cmd: `pip install -U ${id}`,
  });
  const payload = {
    ok: true,
    python_version: '3.12.0',
    python_executable: '/usr/bin/python3',
    env_type: 'venv',
    total_packages: 3,
    installed_packages: 2,
    modes: {},
    packages: [pkg('bagpipes', true), pkg('pyneb', true, false), pkg('galapy', false)],
  };

  async function withBackends<T>(fn: (el: HTMLElement, calls: Array<{ url: string; body: string }>, modal: SettingsModal) => Promise<T>): Promise<T> {
    const prev = globalThis.fetch;
    try {
      return await withDom(async () => {
        const calls: Array<{ url: string; body: string }> = [];
        globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
          calls.push({ url: String(u), body: String(init?.body ?? '') });
          return new Response(JSON.stringify(String(u).includes('/api/backends/status') ? payload : { ok: true, groups: [], ops: [] }), { status: 200 });
        }) as typeof fetch;
        const modal = new SettingsModal();
        document.body.appendChild(modal.el);
        modal.open('scientific_backends');
        await new Promise((r) => setTimeout(r, 60));
        try {
          return await fn(modal.el, calls, modal);
        } finally {
          modal.close({ silent: true });
        }
      });
    } finally {
      globalThis.fetch = prev;
    }
  }

  it('renders the Scientific Backends tab, panel, status badges and mode toggles from /api/backends/status', async () => {
    await withBackends(async (el, calls) => {
      const nav = el.querySelector<HTMLElement>('[data-settings-nav="scientific_backends"]');
      assert.ok(nav, 'Scientific Backends nav entry');
      assert.match(nav.textContent ?? '', /Scientific Backends/);
      const panel = el.querySelector<HTMLElement>('#cgs-settings-panel-scientific_backends');
      assert.ok(panel, 'Scientific Backends panel');
      assert.equal(panel.hidden, false, 'panel visible when its tab is open');
      assert.ok(calls.some((c) => c.url.includes('/api/backends/status')), 'status probe requested');

      const text = panel.textContent ?? '';
      assert.match(text, /Native Upstream/, 'installed package badge');
      assert.match(text, /Built-in Preview/, 'missing package badge');
      assert.match(text, /Real Upstream/);
      assert.match(text, /Fast Preview/);
      const rows = panel.querySelectorAll('[data-backend-row]');
      assert.equal(rows.length, 3);
      for (const flavor of ['pip', 'mamba', 'upgrade']) {
        assert.ok(panel.querySelector(`[data-backends-cmd-flavor="${flavor}"]`), `${flavor} command flavour`);
      }
      assert.equal(panel.querySelectorAll('[data-backend-mode-btn]').length, 9, 'three mode toggles per package');
    });
  });

  it('enforces single data-tooltip (no title=), no dots or bullets, no dual tooltip attributes in the pane and list', async () => {
    await withBackends(async (el) => {
      const panel = el.querySelector<HTMLElement>('#cgs-settings-panel-scientific_backends')!;
      assert.equal(panel.querySelectorAll('[title]').length, 0, 'no raw title attributes');
      assert.equal(/[\u00b7\u2022]/.test(panel.textContent ?? ''), false, 'no middle dots or bullets');
      assert.equal(panel.querySelectorAll('[data-tip]').length, 0, 'no legacy data-tip');
      for (const b of panel.querySelectorAll<HTMLElement>('[data-backend-mode-btn], [data-backends-cmd-flavor]')) {
        assert.ok(b.dataset.tooltip, `${b.textContent?.trim()} has a data-tooltip`);
      }
    });
  });

  it('mode toggle posts the mode; the command flavour switch changes the shown commands; reset posts { reset: true }', async () => {
    await withBackends(async (el, calls) => {
      const panel = el.querySelector<HTMLElement>('#cgs-settings-panel-scientific_backends')!;
      panel.querySelector<HTMLElement>('[data-backend-id="bagpipes"][data-backend-mode="preview"]')!.click();
      await new Promise((r) => setTimeout(r, 60));
      const post = calls.find((c) => c.url.includes('/api/backends/mode'));
      assert.ok(post, 'mode change sent to /api/backends/mode');
      assert.ok(post.body.includes('"mode":"preview"') && post.body.includes('bagpipes'));
      assert.equal(
        panel.querySelector('[data-backend-id="bagpipes"][data-backend-mode="preview"]')!.getAttribute('aria-pressed'),
        'true',
      );

      panel.querySelector<HTMLElement>('[data-backends-cmd-flavor="mamba"]')!.click();
      assert.equal(panel.querySelector('[data-backends-cmd-flavor="mamba"]')!.getAttribute('aria-pressed'), 'true');
      assert.equal(panel.querySelector('[data-backends-cmd-flavor="pip"]')!.getAttribute('aria-pressed'), 'false');

      // Two clicks on the settings Reset button (arm, confirm) restore defaults and reset server modes.
      const resetBtn = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) => /reset/i.test(b.textContent ?? '') && b.closest('.settings-card'));
      assert.ok(resetBtn, 'a Reset control exists');
      calls.length = 0;
      resetBtn.click();
      resetBtn.click();
      await new Promise((r) => setTimeout(r, 60));
      assert.ok(
        calls.some((c) => c.url.includes('/api/backends/mode') && c.body.includes('"reset":true')),
        'reset posts { reset: true }',
      );
      assert.equal(
        panel.querySelector('[data-backend-id="bagpipes"][data-backend-mode="auto"]')!.getAttribute('aria-pressed'),
        'true',
        'modes back to auto after reset',
      );
    });
    // Bulk missing-backend command is built by a pure helper.
    assert.equal(typeof buildBulkMissingBackendsCommand, 'function');
  });

  it('Copy missing backends puts the bulk command for only the missing package on the clipboard', async () => {
    await withBackends(async (el) => {
      const copied: string[] = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { copied.push(t); } }, configurable: true });
      el.querySelector<HTMLElement>('[data-action="copy-missing-backends"]')!.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(copied.length, 1, 'one command copied');
      assert.ok(copied[0].includes('galapy'), 'missing package is in the bulk command');
      assert.ok(!copied[0].includes('bagpipes'), 'installed package is not');
    });
  });

  it('suppresses host probe_warning error banner when managed envs are active', async () => {
    const prev = globalThis.fetch;
    try {
      await withDom(async () => {
        const managedPayload = {
          ...payload,
          python_version: '3.9.6',
          env_type: 'system',
          probe_error: null,
          probe_warning: 'Host Python fallback (python3) is 3.9.6.',
          packages: [{ ...pkg('bagpipes', true), env_group: 'sed' }],
        };
        globalThis.fetch = (async (u: RequestInfo | URL) =>
          new Response(
            JSON.stringify(
              String(u).includes('/api/backends/status')
                ? managedPayload
                : { ok: true, groups: [], ops: [] },
            ),
            { status: 200 },
          )) as typeof fetch;
        const modal = new SettingsModal();
        document.body.appendChild(modal.el);
        modal.open('scientific_backends');
        await new Promise((r) => setTimeout(r, 60));
        try {
          const errEl = modal.el.querySelector<HTMLElement>('[data-slot="backends-error"]')!;
          assert.equal(errEl.hidden, true, 'probe_warning should not show error banner when managed env is active');
        } finally {
          modal.close({ silent: true });
        }
      });
    } finally {
      globalThis.fetch = prev;
    }
  });
});
