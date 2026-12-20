import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  GALPY_PRESET_IDS,
  GalpyToolkitModal,
  defaultGalpyRequest,
  fmtFinite,
  fmtSci,
  localGalpyPresetRequest,
  type GalpyToolkitResponse,
} from '../GalpyToolkitModal';
import { withDom } from '../../test/domHarness';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GalpyToolkitModal configuration, registration, and UI invariants', () => {
  it('exposes all 5 galactic dynamics presets and a valid default request', () => {
    assert.deepEqual(GALPY_PRESET_IDS, [
      'solar_circle',
      'gd1_stream',
      'pal5_bar',
      'thick_disk',
      'sgr_triaxial',
    ]);
    const req = defaultGalpyRequest();
    assert.equal(req.preset_id, 'gd1_stream');
    assert.equal(req.integrator, 'leapfrog');
    assert.ok(req.t_total_gyr >= 0.05 && req.t_total_gyr <= 10.0);
    assert.ok(req.n_steps >= 50 && req.n_steps <= 4000);
    assert.ok(req.potential.disk_mass_1e10 > 0);
    assert.ok(req.potential.halo_mass_1e10 > 0);
    assert.ok(req.stream.n_particles >= 2 && req.stream.n_particles <= 240);
    assert.equal(req.stream.n_particles % 2, 0);
  });

  it('formats finite and non-finite KPI values safely', () => {
    assert.equal(fmtFinite(12.345, 2), '12.35');
    assert.equal(fmtFinite(-3.5, 1), '\u22123.5');
    assert.equal(fmtFinite(Number.NaN, 2), '--');
    assert.equal(fmtFinite(Number.POSITIVE_INFINITY, 2), '--');
    assert.equal(fmtSci(1.23e-6, 1), '1.2e-6');
    assert.equal(fmtSci(Number.NaN, 1), '--');
  });

  it('satisfies WCAG 2.2 AA modal semantics, AbortController lifecycle, and clean typography', () => {
    const modalSrc = src('components/GalpyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!modalSrc.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(modalSrc, /role="dialog"/);
    assert.match(modalSrc, /aria-modal="true"/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected=/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /\/api\/toolkits\/galpy-gala\/status/);
    assert.match(modalSrc, /\/api\/toolkits\/galpy-gala\/run/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /runRequestGen/);
    assert.match(modalSrc, /statusRequestGen/);
    assert.match(modalSrc, /abortPendingRequests\(\)/);
    assert.ok(!modalSrc.includes('python_executable'), 'Must not reference raw python_executable path');
    assert.match(modalSrc, /python_version:/);
  });

  it('is registered in toolkitRegistry, LabsHubModal, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galpy-gala');
    assert.ok(entry, 'galpy-gala entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalpyToolkit');

    const toolkitSpec = getToolkitById('galpy-gala');
    assert.ok(toolkitSpec, 'galpy-gala entry missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galpy-gala');
    assert.equal(normalizeToolkitId('galpy'), 'galpy-gala');
    assert.equal(normalizeToolkitId('gala'), 'galpy-gala');
    assert.equal(parseToolkitFromSearch('?toolkit=galpy'), 'galpy-gala');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galpyToolkit'/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('galpy-gala'\)/);
    assert.match(mainSrc, /onOpenGalpyToolkit:/);
  });

  it('provides Light-theme WCAG 2.2 AA overrides and semantic tokens for all modal surfaces', () => {
    const modalSrc = src('components/GalpyToolkitModal.ts');

    // Semantic CSS variables for KPI values and canvas titles (no hardcoded dark-only foregrounds)
    assert.match(
      modalSrc,
      /\.galpy-tk-kpi-val\s*\{(?:\$\{[^}]+\}|[^}])*color:\s*var\(--text-primary\b/,
      '.galpy-tk-kpi-val must use var(--text-primary) instead of hardcoded #f8fafc',
    );
    assert.match(
      modalSrc,
      /\.galpy-tk-canvas-title\s*\{(?:\$\{[^}]+\}|[^}])*color:\s*var\(--text-secondary\b/,
      '.galpy-tk-canvas-title must use var(--text-secondary) instead of hardcoded #cbd5e1',
    );

    // Required [data-theme="light"] overrides
    const requiredLightSelectors = [
      /\[data-theme="light"\]\s+\.galpy-tk-badge\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-badge\.bridge-ready\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-kpi\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-tab\[aria-selected="true"\]\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-canvas-card\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-code\s*\{/,
      /\[data-theme="light"\]\s+\.galpy-tk-error\s*\{/,
    ];
    for (const pattern of requiredLightSelectors) {
      assert.match(modalSrc, pattern, `Missing Light-theme override matching ${pattern}`);
    }

    // Mathematical WCAG 2.2 AA contrast verification (>= 4.5:1) for parsed Light-theme rules
    const parseHex = (hex: string): [number, number, number] => {
      const clean = hex.replace('#', '');
      return [
        Number.parseInt(clean.slice(0, 2), 16),
        Number.parseInt(clean.slice(2, 4), 16),
        Number.parseInt(clean.slice(4, 6), 16),
      ];
    };
    const compositeRgba = (
      rgba: [number, number, number, number],
      bg: [number, number, number],
    ): [number, number, number] => {
      const [r, g, b, a] = rgba;
      return [
        r * a + bg[0] * (1 - a),
        g * a + bg[1] * (1 - a),
        b * a + bg[2] * (1 - a),
      ];
    };
    const relLum = ([r, g, b]: [number, number, number]): number => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    const contrastRatio = (
      fg: [number, number, number],
      bg: [number, number, number],
    ): number => {
      const l1 = Math.max(relLum(fg), relLum(bg));
      const l2 = Math.min(relLum(fg), relLum(bg));
      return (l1 + 0.05) / (l2 + 0.05);
    };

    const extractBlock = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = modalSrc.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
      assert.ok(m, `Expected CSS block for ${selector}`);
      return m[1];
    };
    const extractColor = (block: string): [number, number, number] => {
      const m = block.match(/(?:^|[\s;])color:\s*(#[0-9a-fA-F]{6})/);
      assert.ok(m, `Expected hex color in block: ${block}`);
      return parseHex(m[1]);
    };
    const extractBgComposite = (
      block: string,
      underlay: [number, number, number],
    ): [number, number, number] => {
      const rgbaMatch = block.match(
        /background:\s*rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/,
      );
      if (rgbaMatch) {
        return compositeRgba(
          [
            Number(rgbaMatch[1]),
            Number(rgbaMatch[2]),
            Number(rgbaMatch[3]),
            Number(rgbaMatch[4]),
          ],
          underlay,
        );
      }
      const hexMatch = block.match(/background:\s*(#[0-9a-fA-F]{6})/);
      assert.ok(hexMatch, `Expected hex or rgba background in block: ${block}`);
      return parseHex(hexMatch[1]);
    };

    const lightPanel = parseHex('#fcfcf9');
    const lightHeader = compositeRgba([233, 233, 226, 0.94], lightPanel);

    const activeTabBlock = extractBlock('[data-theme="light"] .galpy-tk-tab[aria-selected="true"]');
    assert.ok(
      contrastRatio(extractColor(activeTabBlock), extractBgComposite(activeTabBlock, lightPanel)) >= 4.5,
      'Light-theme active tab must meet WCAG AA >= 4.5:1 contrast',
    );

    const badgeBlock = extractBlock('[data-theme="light"] .galpy-tk-badge');
    assert.ok(
      contrastRatio(extractColor(badgeBlock), extractBgComposite(badgeBlock, lightHeader)) >= 4.5,
      'Light-theme engine status badge must meet WCAG AA >= 4.5:1 contrast',
    );

    const readyBadgeBlock = extractBlock('[data-theme="light"] .galpy-tk-badge.bridge-ready');
    assert.ok(
      contrastRatio(extractColor(readyBadgeBlock), extractBgComposite(readyBadgeBlock, lightHeader)) >= 4.5,
      'Light-theme bridge-ready badge must meet WCAG AA >= 4.5:1 contrast',
    );

    const errorBlock = extractBlock('[data-theme="light"] .galpy-tk-error');
    assert.ok(
      contrastRatio(extractColor(errorBlock), extractBgComposite(errorBlock, lightPanel)) >= 4.5,
      'Light-theme error banner must meet WCAG AA >= 4.5:1 contrast',
    );

    const codeBlock = extractBlock('[data-theme="light"] .galpy-tk-code');
    assert.ok(
      contrastRatio(extractColor(codeBlock), extractBgComposite(codeBlock, lightPanel)) >= 4.5,
      'Light-theme code block must meet WCAG AA >= 4.5:1 contrast',
    );

    const kpiBlock = extractBlock('[data-theme="light"] .galpy-tk-kpi');
    const lightKpiBg = extractBgComposite(kpiBlock, lightPanel);
    assert.ok(
      contrastRatio(parseHex('#111318'), lightKpiBg) >= 4.5,
      'Light-theme KPI value (--text-primary) must meet WCAG AA >= 4.5:1 contrast',
    );
  });

  it('mounts in happy-dom: enforces ARIA/roving-tabindex/focus-trap, preset fallback, canvas ticks, and Wave3dRealToolsBar callbacks', async () => {
    const mockResponse: GalpyToolkitResponse = {
      preset_id: 'gd1_stream',
      integrator: 'leapfrog',
      t_total_gyr: 2.5,
      n_steps: 100,
      v_circ_solar_kms: 221.4,
      escape_vel_solar_kms: 538.2,
      actions: {
        j_r_kpc_kms: 215.3,
        l_z_kpc_kms: -2590.1,
        j_z_kpc_kms: 820.4,
        staeckel_delta_kpc: 3.85,
        omega_r_gyr_inv: 14.2,
        omega_phi_gyr_inv: 10.1,
        omega_z_gyr_inv: 11.4,
        r_peri_kpc: 11.2,
        r_apo_kpc: 24.8,
        eccentricity: 0.378,
        z_max_kpc: 9.4,
        r_guiding_kpc: 14.1,
        energy_initial_kms2: -84200,
        jacobi_initial_kms2: -84200,
        max_rel_energy_drift: 1.2e-6,
        max_rel_jacobi_drift: 1.2e-6,
        is_bound: true,
        axisymmetric_exact: true,
      },
      orbit: [
        { t_gyr: 0, x_kpc: -12.4, y_kpc: 0.8, z_kpc: 6.5, r_cyl_kpc: 12.43, vx_kms: -65, vy_kms: -205, vz_kms: -95, energy_kms2: -84200, jacobi_kms2: -84200, lz_kpc_kms: 2594 },
        { t_gyr: 1.25, x_kpc: 6.2, y_kpc: -14.1, z_kpc: -4.2, r_cyl_kpc: 15.4, vx_kms: 120, vy_kms: 110, vz_kms: 70, energy_kms2: -84200, jacobi_kms2: -84200, lz_kpc_kms: 2594 },
        { t_gyr: 2.5, x_kpc: 14.0, y_kpc: 5.5, z_kpc: 3.1, r_cyl_kpc: 15.04, vx_kms: -30, vy_kms: 165, vz_kms: -40, energy_kms2: -84200, jacobi_kms2: -84200, lz_kpc_kms: 2594 },
      ],
      rotation_curve: [
        { r_kpc: 1.0, v_total_kms: 170, v_bulge_kms: 110, v_disk_kms: 90, v_halo_kms: 95, v_bar_kms: 0 },
        { r_kpc: 8.0, v_total_kms: 221.4, v_bulge_kms: 50, v_disk_kms: 150, v_halo_kms: 155, v_bar_kms: 0 },
      ],
      stream_particles: [
        { x_kpc: -11.9, y_kpc: 1.4, z_kpc: 6.1, r_cyl_kpc: 12.0, vx_kms: -60, vy_kms: -200, vz_kms: -90, energy_kms2: -84500, lz_kpc_kms: 2540, release_t_gyr: 0.5, arm: 'leading' },
        { x_kpc: -12.9, y_kpc: 0.2, z_kpc: 6.9, r_cyl_kpc: 12.9, vx_kms: -70, vy_kms: -210, vz_kms: -100, energy_kms2: -83900, lz_kpc_kms: 2640, release_t_gyr: 0.5, arm: 'trailing' },
      ],
      run_galpy_gala_py: 'STAECKEL_DELTA_KPC = 3.85\nprint("ok")',
      bibtex: '@article{Bovy2015galpy}',
      presets: GALPY_PRESET_IDS.map((id) => ({
        id,
        name: id,
        summary: id,
        request: localGalpyPresetRequest(id)!,
      })),
      elapsed_ms: 4.2,
    };

    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      const origGetRect = HTMLCanvasElement.prototype.getBoundingClientRect;
      const drawnTexts: string[] = [];

      HTMLCanvasElement.prototype.getBoundingClientRect = function () {
        return {
          width: 480,
          height: 300,
          top: 0,
          left: 0,
          right: 480,
          bottom: 300,
          x: 0,
          y: 0,
          toJSON() {},
        } as DOMRect;
      };

      HTMLCanvasElement.prototype.getContext = function () {
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          ellipse() {},
          closePath() {},
          stroke() {},
          fill() {},
          setLineDash() {},
          fillText(txt: string) {
            drawnTexts.push(txt);
          },
          save() {},
          restore() {},
          translate() {},
          rotate() {},
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext;

      const capturedUpstreamPayloads: Array<Record<string, unknown>> = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/toolkits/galpy-gala/status')) {
          return new Response(
            JSON.stringify({
              native_engine: 'cgs-core::galpy_toolkit (Rust)',
              native_available: true,
              python_version: '3.12.7',
              galpy_available: true,
              galpy_version: '1.10.2',
              gala_available: false,
              gala_version: null,
              astropy_available: true,
              astropy_version: '6.1.4',
              external_bridge_ready: true,
              install_command: 'pip install galpy gala astropy',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/toolkits/galpy-gala/run')) {
          return new Response(JSON.stringify(mockResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/wave3d/upstream-run')) {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          capturedUpstreamPayloads.push(parsed);
          return new Response(
            JSON.stringify({
              toolkit: 'galpy',
              env_group: 'dyn',
              engine_mode: 'upstream',
              upstream_available: true,
              packages: [{ name: 'galpy', installed: true, version: '1.10.2' }],
              warnings: [],
              result: {
                engine: 'galpy',
                potential: 'CustomMW+SoftenedNeedleBar(40.0 km/s/kpc)',
                input_source: 'parameters',
                uploaded_rows: 0,
                r_peri_kpc: 7.4,
                r_apo_kpc: 18.9,
                z_max_kpc: 16.5,
                eccentricity: 0.437,
                energy_kms2: -79100.0,
                lz_kpc_kms: -922.0,
                vcirc_at_r0_kms: 222.5,
                orbit_samples: [
                  { t_gyr: 0, x_kpc: 8.1, y_kpc: 0.2, r_kpc: 8.102, z_kpc: 16.5 },
                  { t_gyr: 1.0, x_kpc: -7.5, y_kpc: 4.0, r_kpc: 8.5, z_kpc: -12.0 },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ groups: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const opener = document.createElement('button');
        opener.textContent = 'Open galpy';
        document.body.appendChild(opener);
        opener.focus();

        const modal = new GalpyToolkitModal();
        // Verify initial ARIA wiring before open
        const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, 5);
        assert.equal(tabs[0].id, 'galpy-tab-orbit');
        assert.equal(tabs[4].id, 'galpy-tab-lab');
        assert.equal(tabs[0].getAttribute('aria-controls'), 'galpy-stage');
        const stage = modal.el.querySelector<HTMLElement>('#galpy-stage');
        assert.ok(stage);
        assert.equal(stage.getAttribute('aria-labelledby'), 'galpy-tab-orbit');
        assert.equal(stage.getAttribute('tabindex'), '0');

        modal.open();
        assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
        assert.equal(tabs[0].getAttribute('tabindex'), '0');
        assert.equal(tabs[1].getAttribute('tabindex'), '-1');

        // Switch preset BEFORE initial run resolves (this.result is still null)
        const presetSelect = modal.el.querySelector<HTMLSelectElement>('#galpy-preset')!;
        presetSelect.value = 'pal5_bar';
        presetSelect.dispatchEvent(new Event('change'));
        assert.equal(modal.el.querySelector<HTMLInputElement>('#galpy-include-bar')!.checked, true);
        assert.equal(modal.el.querySelector<HTMLInputElement>('#galpy-x0')!.value, '8.1');

        await new Promise((r) => setTimeout(r, 30));

        // Verify canvas axis labels were drawn on Orbit XY and RZ
        assert.ok(drawnTexts.includes('X (kpc)'), 'drawOrbitXY must render X (kpc) axis label');
        assert.ok(drawnTexts.includes('Y (kpc)'), 'drawOrbitXY must render Y (kpc) axis label');
        assert.ok(drawnTexts.includes('R (kpc)'), 'drawOrbitRZ must render R (kpc) axis label');
        assert.ok(drawnTexts.includes('z (kpc)'), 'drawOrbitRZ must render z (kpc) axis label');

        // Tab click updates roving tabindex, aria-labelledby, and export pre tabindex="0"
        tabs[3].click();
        assert.equal(tabs[0].getAttribute('tabindex'), '-1');
        assert.equal(tabs[3].getAttribute('tabindex'), '0');
        assert.equal(stage.getAttribute('aria-labelledby'), 'galpy-tab-export');
        const codeBlock = stage.querySelector<HTMLElement>('.galpy-tk-code');
        assert.ok(codeBlock);
        assert.equal(codeBlock.getAttribute('tabindex'), '0');

        // Edit sidebar input and trigger upstream run via Wave3dRealToolsBar
        const x0Input = modal.el.querySelector<HTMLInputElement>('#galpy-x0')!;
        x0Input.value = '9.5';
        const runUpstreamBtn = modal.el.querySelector<HTMLButtonElement>('[data-rt-run-upstream]');
        assert.ok(runUpstreamBtn, 'Wave3dRealToolsBar Run Upstream button must exist');
        runUpstreamBtn.click();
        await new Promise((r) => setTimeout(r, 30));

        assert.equal(capturedUpstreamPayloads.length, 1);
        const sentParams = capturedUpstreamPayloads[0].params as Record<string, unknown>;
        const sentIc = sentParams.ic as Record<string, unknown>;
        assert.equal(sentIc.x_kpc, 9.5, 'getParams() must call readInputsIntoRequest()');
        assert.equal(sentIc.r_kpc, undefined, 'getParams() must omit r_kpc when sending Cartesian x_kpc/y_kpc');
        assert.equal(sentIc.vr_kms, undefined, 'getParams() must omit vr_kms');
        assert.equal(sentIc.vt_kms, undefined, 'getParams() must omit vt_kms');
        assert.ok(sentParams.potential, 'getParams() must forward potential config');
        assert.ok(sentParams.stream, 'getParams() must forward stream config');
        assert.equal(sentParams.integrator, 'rk4');

        // Upstream result updates KPIs and status line
        const statusText = modal.el.querySelector('#galpy-status-text')?.textContent ?? '';
        assert.match(statusText, /Upstream galpy/);
        const kpiText = modal.el.querySelector('#galpy-kpis')?.textContent ?? '';
        assert.match(kpiText, /7\.40 \/ 18\.90/);

        // Close restores focus to opener via ModalFocusTrap (rAF)
        modal.close();
        await new Promise((r) => setTimeout(r, 25));
        assert.ok(document.activeElement === opener, 'close() must restore focus to opener');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetCtx;
        HTMLCanvasElement.prototype.getBoundingClientRect = origGetRect;
      }
    });
  });
});
