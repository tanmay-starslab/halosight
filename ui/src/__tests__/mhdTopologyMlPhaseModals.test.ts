import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Window } from 'happy-dom';

const SCRIPT_OPEN = String.fromCharCode(60) + 'script>';
const SCRIPT_CLOSE = String.fromCharCode(60) + '/script>';
const XSS_SAMPLE = `${SCRIPT_OPEN}window.__xss=1${SCRIPT_CLOSE}`;

interface DomEnv {
  win: Window;
  restore: () => void;
  recordedDraws: Array<{ op: string; args: unknown[] }>;
  invalidCoords: string[];
  origFetch: typeof globalThis.fetch;
}

function installDomEnv(opts?: {
  nullCanvasCtx?: boolean;
  omitRoundRect?: boolean;
  omitResizeObserver?: boolean;
}): DomEnv {
  const win = new Window({ url: 'http://localhost/' });
  const prevKeys = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (key: string, value: unknown) => {
    prevKeys.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  const recordedDraws: Array<{ op: string; args: unknown[] }> = [];
  const invalidCoords: string[] = [];
  const checkFinite = (op: string, nums: unknown[]) => {
    for (const n of nums) {
      if (typeof n === 'number' && !Number.isFinite(n)) {
        invalidCoords.push(`${op}:${String(n)}`);
      }
    }
  };

  const makeCtx = () => {
    if (opts?.nullCanvasCtx) return null;
    const ctx: Record<string, unknown> = {
      fillStyle: '',
      strokeStyle: '',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      lineWidth: 1,
      globalAlpha: 1,
      imageSmoothingEnabled: true,
      setTransform: (...args: unknown[]) => checkFinite('setTransform', args),
      clearRect: (...args: unknown[]) => checkFinite('clearRect', args),
      fillRect: (...args: unknown[]) => {
        checkFinite('fillRect', args);
        recordedDraws.push({ op: 'fillRect', args });
      },
      strokeRect: (...args: unknown[]) => checkFinite('strokeRect', args),
      beginPath: () => {},
      closePath: () => {},
      moveTo: (...args: unknown[]) => checkFinite('moveTo', args),
      lineTo: (...args: unknown[]) => checkFinite('lineTo', args),
      arc: (...args: unknown[]) => checkFinite('arc', args),
      rect: (...args: unknown[]) => checkFinite('rect', args),
      clip: () => {},
      fill: () => {},
      stroke: () => {},
      save: () => {},
      restore: () => {},
      translate: (...args: unknown[]) => checkFinite('translate', args),
      rotate: (...args: unknown[]) => checkFinite('rotate', args),
      setLineDash: () => {},
      measureText: (txt: string) => ({ width: String(txt ?? '').length * 6 }),
      fillText: (text: string, x: number, y: number) => {
        checkFinite('fillText', [x, y]);
        recordedDraws.push({ op: 'fillText', args: [text, x, y] });
      },
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
      }),
      putImageData: () => {},
      drawImage: (...args: unknown[]) => checkFinite('drawImage', args.slice(1)),
    };
    if (!opts?.omitRoundRect) {
      ctx.roundRect = (...args: unknown[]) => checkFinite('roundRect', args.slice(0, 4));
    }
    return ctx;
  };

  setGlobal('window', win);
  setGlobal('document', win.document);
  setGlobal('HTMLElement', win.HTMLElement);
  setGlobal('Element', win.Element);
  setGlobal('Node', win.Node);
  setGlobal('Event', win.Event);
  setGlobal('MouseEvent', win.MouseEvent);
  setGlobal('KeyboardEvent', win.KeyboardEvent);
  setGlobal('MutationObserver', win.MutationObserver);
  setGlobal('getComputedStyle', win.getComputedStyle.bind(win));
  setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  setGlobal('cancelAnimationFrame', () => {});
  setGlobal('navigator', {
    clipboard: {
      writeText: async () => {
        throw new Error('clipboard denied');
      },
    },
  });

  if (opts?.omitResizeObserver) {
    setGlobal('ResizeObserver', undefined);
  } else {
    class FakeResizeObserver {
      observed: Element[] = [];
      disconnected = 0;
      observe(el: Element) {
        this.observed.push(el);
      }
      disconnect() {
        this.disconnected += 1;
      }
    }
    setGlobal('ResizeObserver', FakeResizeObserver);
  }

  Object.defineProperty(win.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => makeCtx(),
  });
  Object.defineProperty(win.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 480, bottom: 320, width: 480, height: 320 }),
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error('Unexpected offline network call');
  }) as typeof fetch;

  const restore = () => {
    globalThis.fetch = origFetch;
    win.happyDOM.close();
    for (const [key, desc] of prevKeys) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  };

  return { win, restore, recordedDraws, invalidCoords, origFetch };
}

function appendEl(parent: unknown, child: unknown): void {
  (parent as { appendChild: (c: unknown) => void }).appendChild(child);
}

function dispatchEv(target: unknown, ev: unknown): void {
  (target as { dispatchEvent: (e: unknown) => boolean }).dispatchEvent(ev);
}

function makeMhdPayload(overrides?: Record<string, unknown>) {
  return {
    source: 'demo_turbulent_dynamo',
    snapshot_name: 'Turbulent Dynamo',
    num_cells: 32768,
    has_bfield: true,
    lic: {
      size: 4,
      axis: 'z',
      axis_label: 'XY',
      half_extent_kpc: 25,
      kernel_length: 8,
      lic_texture: Array.from({ length: 16 }, () => 0.5),
      b_mag_ug: Array.from({ length: 16 }, () => 4.2),
      plasma_beta: Array.from({ length: 16 }, () => 2.5),
      alfven_mach: Array.from({ length: 16 }, () => 0.9),
      current_density: Array.from({ length: 16 }, () => 1.1),
      rm_map_rad_m2: Array.from({ length: 16 }, () => 12.3),
      bu_ug: Array.from({ length: 16 }, () => 1.0),
      bv_ug: Array.from({ length: 16 }, () => 0.5),
      b_max_ug: 9.8,
      b_rms_ug: 4.2,
      beta_median: 2.5,
      ma_median: 0.9,
      rm_max_abs_rad_m2: 20,
    },
    streamlines: {
      streamlines: [
        {
          id: 1,
          vertices: [
            { x_kpc: -5, y_kpc: -5, z_kpc: 0, b_mag_ug: 2, plasma_beta: 2, alfven_mach: 1, curvature_kpc_inv: 0.1 },
            { x_kpc: 0, y_kpc: 1, z_kpc: 2, b_mag_ug: 4, plasma_beta: 1.5, alfven_mach: 0.8, curvature_kpc_inv: 0.2 },
            { x_kpc: 5, y_kpc: 4, z_kpc: 3, b_mag_ug: 5, plasma_beta: 1.2, alfven_mach: 0.7, curvature_kpc_inv: 0.15 },
          ],
          mean_b_ug: 3.7,
          mean_curvature_kpc_inv: 0.15,
          length_kpc: 12,
        },
      ],
      mean_curvature_kpc_inv: 0.15,
      mean_helicity: 0.02,
      rms_current_density: 1.0,
      half_extent_kpc: 25,
    },
    turbulence: {
      grid_n: 32,
      box_size_kpc: 50,
      bins: [
        { k_kpc_inv: 0.1, k_index: 1, e_k: 1.0, e_k_sol: 0.7, e_k_comp: 0.3, e_b: 0.5, kolmogorov_ref: 1.0, burgers_ref: 1.0, mode_count: 8 },
        { k_kpc_inv: 0.2, k_index: 2, e_k: 0.3, e_k_sol: 0.2, e_k_comp: 0.1, e_b: 0.18, kolmogorov_ref: 0.32, burgers_ref: 0.25, mode_count: 16 },
      ],
      radial_profile: [
        { r_kpc: 2, b_rms_ug: 6, u_b_erg_cm3: 1e-12, u_th_erg_cm3: 2e-12, u_k_erg_cm3: 3e-12, plasma_beta: 2.0, alfven_mach: 0.9, eb_ek_ratio: 0.33 },
        { r_kpc: 10, b_rms_ug: 3, u_b_erg_cm3: 3e-13, u_th_erg_cm3: 1e-12, u_k_erg_cm3: 1e-12, plasma_beta: 3.3, alfven_mach: 1.1, eb_ek_ratio: 0.3 },
      ],
      solenoidal_fraction: 0.68,
      compressive_fraction: 0.32,
      total_eb_real: 1.0,
      total_eb_spectral: 1.0,
      eb_ek_ratio: 0.45,
      slope_ek: -1.67,
      slope_eb: -1.52,
      b_rms_ug: 4.2,
      mean_beta: 2.5,
      mean_alfven_mach: 0.9,
      mean_sonic_mach: 0.6,
    },
    rm_synthesis: {
      band: 'vla_ls',
      band_label: 'VLA L+S',
      n_channels: 16,
      sightline_nx: 0.56,
      sightline_ny: 0.54,
      sightline_x_kpc: 3,
      sightline_y_kpc: 2,
      lambda0_sq_m2: 0.02,
      delta_lambda_sq_m2: 0.08,
      delta_phi_theory_rad_m2: 40,
      rmsf_fwhm_rad_m2: 42,
      max_scale_rad_m2: 120,
      max_faraday_depth_rad_m2: 500,
      phi_rad_m2: [-100, 0, 100],
      dirty_amp: [0.2, 1.0, 0.2],
      clean_amp: [0.05, 0.95, 0.05],
      rmsf_amp: [0.1, 1.0, 0.1],
      clean_components: [{ phi_rad_m2: 0, amp: 0.95, real: 0.95, imag: 0, chi0_deg: 10 }],
      phi_peak_rad_m2: 0,
      peak_amp: 0.95,
      chi0_deg: 10,
      faraday_width_rad_m2: 5,
      complexity: 'faraday_thin',
      complexity_label: 'Faraday-Thin',
      los_scalar_rm_rad_m2: 12.3,
    },
    elapsed_ms: 14.2,
    csv: 'k,ek\n0.1,1.0\n',
    apj_latex: '\\begin{deluxetable}{ll}\\end{deluxetable}',
    ...overrides,
  };
}

function makeMlPayload(overrides?: Record<string, unknown>) {
  return {
    source_label: `CGM ${XSS_SAMPLE}`,
    algorithm: 'k_means',
    scaling: 'z_score',
    n_samples: 2,
    n_features: 9,
    feature_keys: ['log10_nh', 'log10_t'],
    feature_labels: ['log nH', 'log T'],
    chosen_k: 2,
    optimal_k_silhouette: 2,
    optimal_k_bic: 2,
    silhouette_score: 0.62,
    calinski_harabasz: 185,
    inertia: 42,
    gmm_bic: 110,
    gmm_aic: 98,
    dbscan_eps: 0.8,
    dbscan_min_pts: 5,
    dbscan_noise_count: 0,
    dbscan_k_distances: [0.2, 0.4, 0.8, 1.5],
    dbscan_elbow_index: 2,
    k_sweep: [
      { k: 2, inertia: 42, silhouette: 0.62, calinski_harabasz: 185, bic: 110, aic: 98 },
      { k: 3, inertia: 31, silhouette: 0.54, calinski_harabasz: 160, bic: 115, aic: 100 },
    ],
    pca: {
      eigenvalues: [2.1, 1.1],
      explained_variance_ratio: [0.58, 0.27],
      cumulative_variance_ratio: [0.58, 0.85],
      loadings: [
        { key: 'log10_nh', label: 'log nH', latex: '\\log n_H', unit: 'cm^-3', pc1: 0.8, pc2: 0.2, pc3: 0.1 },
        { key: 'log10_t', label: 'log T', latex: '\\log T', unit: 'K', pc1: -0.7, pc2: 0.5, pc3: 0.1 },
      ],
      scores_pc1: [-1.1, 1.4],
      scores_pc2: [0.3, -0.4],
      scores_pc3: [0.0, 0.1],
    },
    clusters: [
      {
        cluster_id: 0,
        phase_label: 'Warm & Hot',
        is_noise: false,
        count: 1,
        cell_fraction: 0.5,
        mass_fraction: 0.65,
        median_log10_nh: -3.2,
        median_log10_t: 5.8,
        median_z_zsun: 0.3,
        median_r_frac: 0.4,
        median_vr_kms: -45,
        median_vrot_kms: 120,
        median_log10_pth: 2.6,
        median_log10_tcool_tff: 0.9,
        median_log10_b: 0.2,
        mean_responsibility: 0.95,
        centroid_pca: [-1.0, 0.2] as [number, number],
        centroid_manifold: [-0.8, 0.1] as [number, number],
        centroid_nh_t: [-3.2, 5.8] as [number, number],
        phase_box_nh_t: [-3.5, -2.9, 5.5, 6.1] as [number, number, number, number],
        hull_pca: [[-1.5, -0.2], [-0.5, -0.2], [-1.0, 0.8]] as Array<[number, number]>,
        hull_manifold: [[-1.2, -0.3], [-0.4, -0.3], [-0.8, 0.6]] as Array<[number, number]>,
        hull_nh_t: [[-3.5, 5.5], [-2.9, 5.5], [-3.2, 6.1]] as Array<[number, number]>,
      },
      {
        cluster_id: 1,
        phase_label: `Cool ${XSS_SAMPLE}`,
        is_noise: false,
        count: 1,
        cell_fraction: 0.5,
        mass_fraction: 0.35,
        median_log10_nh: -1.8,
        median_log10_t: 4.3,
        median_z_zsun: 0.6,
        median_r_frac: 0.2,
        median_vr_kms: 20,
        median_vrot_kms: 160,
        median_log10_pth: 2.5,
        median_log10_tcool_tff: 0.3,
        median_log10_b: 0.6,
        mean_responsibility: 0.91,
        centroid_pca: [1.2, -0.3] as [number, number],
        centroid_manifold: [0.9, -0.2] as [number, number],
        centroid_nh_t: [-1.8, 4.3] as [number, number],
        phase_box_nh_t: [-2.1, -1.5, 4.0, 4.6] as [number, number, number, number],
        hull_pca: [] as Array<[number, number]>,
        hull_manifold: [] as Array<[number, number]>,
        hull_nh_t: [] as Array<[number, number]>,
      },
    ],
    points: [
      {
        idx: 0,
        cell_index: 10,
        cluster_id: 0,
        responsibility: 0.95,
        pc1: -1.1,
        pc2: 0.3,
        pc3: 0.0,
        manifold_x: -0.8,
        manifold_y: 0.1,
        log10_nh: -3.2,
        log10_t: 5.8,
        z_zsun: 0.3,
        r_frac: 0.4,
        vr_kms: -45,
        log10_pth: 2.6,
        x_kpc: 12,
        y_kpc: -8,
        z_kpc: 4,
        isolation_score: 0.4,
        bayesian_outlier_prob: 0.12,
        sigma_deviation: 1.2,
        is_flagged_anomaly: false,
        reason_tag: 'Inlier',
      },
      {
        idx: 1,
        cell_index: 20,
        cluster_id: 1,
        responsibility: 0.91,
        pc1: 1.4,
        pc2: -0.4,
        pc3: 0.1,
        manifold_x: 0.9,
        manifold_y: -0.2,
        log10_nh: -1.8,
        log10_t: 4.3,
        z_zsun: 0.6,
        r_frac: 0.2,
        vr_kms: 20,
        log10_pth: 2.5,
        x_kpc: 40,
        y_kpc: 30,
        z_kpc: -10,
        isolation_score: 0.78,
        bayesian_outlier_prob: 0.87,
        sigma_deviation: 4.2,
        is_flagged_anomaly: true,
        reason_tag: `High-Z ${XSS_SAMPLE}`,
      },
    ],
    top_anomalies: [
      {
        rank: 1,
        sample_idx: 1,
        cell_index: 20,
        cluster_id: 1,
        bayesian_outlier_prob: 0.87,
        isolation_score: 0.78,
        combined_score: 0.83,
        sigma_deviation: 4.2,
        x_kpc: 40,
        y_kpc: 30,
        z_kpc: -10,
        r_kpc: 51,
        log10_nh: -1.8,
        log10_t: 4.3,
        z_zsun: 0.6,
        vr_kms: 20,
        log10_pth: 2.5,
        pc1: 1.4,
        pc2: -0.4,
        manifold_x: 0.9,
        manifold_y: -0.2,
        reason_tag: `High-Z ${XSS_SAMPLE}`,
        injected_outlier: false,
      },
    ],
    flagged_anomaly_count: 1,
    outlier_prior: 0.05,
    outlier_sigma: 4.0,
    rvir_kpc: 200,
    elapsed_ms: 9.4,
    ...overrides,
  };
}

let activeCleanup: (() => void) | null = null;
afterEach(() => {
  activeCleanup?.();
  activeCleanup = null;
});

describe('MhdTopologyModal hardening (offline happy-dom)', () => {
  it('wires accessible ARIA attributes, Escape dismissal, focus restoration, and drag-safe backdrop close', async () => {
    const env = installDomEnv();
    activeCleanup = env.restore;

    const opener = env.win.document.createElement('button');
    opener.textContent = 'Open MHD';
    appendEl(env.win.document.body, opener);
    opener.focus();

    let closeCount = 0;
    const { MhdTopologyModal } = await import('../components/MhdTopologyModal');
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(makeMhdPayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const modal = new MhdTopologyModal({ onClose: () => { closeCount += 1; } });
    appendEl(env.win.document.body, modal.el);

    const dialog = modal.el.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(dialog.getAttribute('aria-labelledby'), 'mhd-modal-title');
    assert.ok(modal.el.querySelector('#mhd-modal-title'));

    const canvasLabels = Array.from(modal.el.querySelectorAll('canvas')).map((c) => c.getAttribute('aria-label'));
    assert.equal(canvasLabels.length, 4);
    assert.equal(new Set(canvasLabels).size, 4, 'All 4 MHD canvases must have distinct aria-labels');

    modal.open();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(modal.isOpen(), true);
    assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
    assert.ok(modal.el.classList.contains('open'));

    // Drag starting inside dialog and released on backdrop must NOT close modal
    dispatchEv(dialog, new env.win.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    dispatchEv(modal.el, new env.win.MouseEvent('mouseup', { bubbles: true, button: 0 }));
    dispatchEv(modal.el, new env.win.MouseEvent('click', { bubbles: true, button: 0 }));
    assert.equal(modal.isOpen(), true, 'Drag-from-inside backdrop click must not dismiss modal');

    // Escape closes modal and restores opener focus
    dispatchEv(modal.el, new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(modal.isOpen(), false);
    assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
    assert.equal(closeCount, 1);
    assert.equal(env.win.document.activeElement, opener);

    // Genuine backdrop click closes modal
    modal.open();
    dispatchEv(modal.el, new env.win.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    dispatchEv(modal.el, new env.win.MouseEvent('mouseup', { bubbles: true, button: 0 }));
    dispatchEv(modal.el, new env.win.MouseEvent('click', { bubbles: true, button: 0 }));
    assert.equal(modal.isOpen(), false);
    assert.equal(closeCount, 2);

    modal.destroy();
    modal.destroy();
  });

  it('updates aria-pressed, cursor state, and applyMacroParams safely with bounds checks', async () => {
    const env = installDomEnv();
    activeCleanup = env.restore;

    const { MhdTopologyModal } = await import('../components/MhdTopologyModal');
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify(makeMhdPayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const modal = new MhdTopologyModal();
    appendEl(env.win.document.body, modal.el);
    modal.open();
    await new Promise((r) => setTimeout(r, 10));

    const betaBtn = modal.el.querySelector<HTMLButtonElement>('[data-mhd-overlay="plasma_beta"]')!;
    betaBtn.click();
    assert.equal(betaBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(
      modal.el.querySelector('[data-mhd-overlay="b_mag"]')?.getAttribute('aria-pressed'),
      'false',
    );

    const linesBtn = modal.el.querySelector<HTMLButtonElement>('[data-mhd-lines-toggle]')!;
    linesBtn.click();
    assert.equal(linesBtn.getAttribute('aria-pressed'), 'false');

    const p43d = modal.el.querySelector<HTMLButtonElement>('[data-mhd-p4="streamlines3d"]')!;
    p43d.click();
    assert.equal(p43d.getAttribute('aria-pressed'), 'true');
    const radialCanvas = modal.el.querySelector<HTMLElement>('[data-mhd-radial-canvas]')!;
    assert.equal(radialCanvas.getAttribute('data-cursor'), 'grab');
    assert.match(radialCanvas.getAttribute('aria-label') ?? '', /3D RK4/);

    // Non-finite macro params must not crash or trigger invalid grid size
    const beforeCount = fetchCount;
    modal.applyMacroParams({ field: 'mach', gridSize: Number.NaN, computeRm: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(fetchCount > beforeCount);
    assert.equal(
      modal.el.querySelector('[data-mhd-overlay="alfven_mach"]')?.getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(
      modal.el.querySelector('[data-mhd-p4="radial"]')?.getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(radialCanvas.getAttribute('data-cursor'), 'crosshair');

    // Release drag lock on close/dispose
    p43d.click();
    dispatchEv(radialCanvas, new env.win.Event('pointerdown', { bubbles: true }));
    modal.dispose();
    assert.equal(env.win.document.documentElement.dataset.cursorLock, undefined);
    modal.destroy();
  });

  it('guards NaN/Inf/empty data, null canvas contexts, stale races, and safe error text', async () => {
    const envNull = installDomEnv({ nullCanvasCtx: true });
    activeCleanup = envNull.restore;

    const { MhdTopologyModal } = await import('../components/MhdTopologyModal');
    const nullModal = new MhdTopologyModal();
    appendEl(envNull.win.document.body, nullModal.el);
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(makeMhdPayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    nullModal.open();
    await new Promise((r) => setTimeout(r, 10));
    nullModal.destroy();
    activeCleanup = null;
    envNull.restore();

    const env = installDomEnv();
    activeCleanup = env.restore;
    const { MhdTopologyModal: MhdModal } = await import('../components/MhdTopologyModal');

    let notifyMsg = '';
    const modal = new MhdModal({ onNotify: (m) => { notifyMsg = m; } });
    appendEl(env.win.document.body, modal.el);

    // Malformed / NaN / Infinity payload must never throw or emit non-finite canvas coordinates
    const badPayload = makeMhdPayload({
      elapsed_ms: Number.NaN,
      snapshot_name: XSS_SAMPLE,
      lic: {
        size: 2,
        axis: 'z',
        axis_label: 'XY',
        half_extent_kpc: 0,
        kernel_length: 4,
        lic_texture: [Number.NaN, Number.POSITIVE_INFINITY, -5, 2],
        b_mag_ug: [Number.NaN, Number.NEGATIVE_INFINITY, 0, 5],
        plasma_beta: [Number.NaN, 0, 0, 0],
        alfven_mach: [Number.NaN, 0, 0, 0],
        current_density: [Number.NaN, 0, 0, 0],
        rm_map_rad_m2: [Number.NaN, 0, 0, 0],
        bu_ug: [0, 0, 0, 0],
        bv_ug: [0, 0, 0, 0],
        b_max_ug: Number.NaN,
        b_rms_ug: Number.NaN,
        beta_median: Number.NaN,
        ma_median: Number.NaN,
        rm_max_abs_rad_m2: Number.NaN,
      },
      turbulence: {
        grid_n: Number.NaN,
        box_size_kpc: 0,
        bins: [
          { k_kpc_inv: Number.NaN, k_index: 1, e_k: Number.NaN, e_k_sol: 0, e_k_comp: 0, e_b: 0, kolmogorov_ref: 0, burgers_ref: 0, mode_count: 1 },
          { k_kpc_inv: 0.2, k_index: 2, e_k: 1.0, e_k_sol: 0.5, e_k_comp: 0.5, e_b: 0.5, kolmogorov_ref: 0.3, burgers_ref: 0.2, mode_count: 1 },
        ],
        radial_profile: [
          { r_kpc: Number.NaN, b_rms_ug: Number.NaN, u_b_erg_cm3: Number.NaN, u_th_erg_cm3: Number.NaN, u_k_erg_cm3: Number.NaN, plasma_beta: Number.NaN, alfven_mach: Number.NaN, eb_ek_ratio: Number.NaN },
          { r_kpc: 5, b_rms_ug: 2, u_b_erg_cm3: 1e-12, u_th_erg_cm3: 2e-12, u_k_erg_cm3: 1e-12, plasma_beta: 2, alfven_mach: 1, eb_ek_ratio: 0.5 },
        ],
        solenoidal_fraction: Number.NaN,
        compressive_fraction: Number.NaN,
        total_eb_real: 0,
        total_eb_spectral: 0,
        eb_ek_ratio: Number.NaN,
        slope_ek: Number.NaN,
        slope_eb: Number.NaN,
        b_rms_ug: Number.NaN,
        mean_beta: Number.NaN,
        mean_alfven_mach: Number.NaN,
        mean_sonic_mach: Number.NaN,
      },
      rm_synthesis: {
        ...makeMhdPayload().rm_synthesis,
        phi_rad_m2: [10, 10],
        phi_peak_rad_m2: Number.NaN,
        chi0_deg: Number.NaN,
        rmsf_fwhm_rad_m2: Number.NaN,
      },
    });
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(badPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    modal.open();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(env.invalidCoords, [], `Non-finite canvas coords emitted: ${env.invalidCoords.join(', ')}`);
    assert.equal(modal.el.querySelectorAll('script').length, 0, 'Must never inject script tags');
    assert.match(modal.el.querySelector('[data-mhd-kpis]')?.textContent ?? '', /N\/A/);

    // Clipboard fallback triggers safe download notification instead of throwing
    const latexBtn = modal.el.querySelector<HTMLButtonElement>('[data-mhd-latex]')!;
    latexBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.match(notifyMsg, /Downloaded ApJ LaTeX table/);

    // Server error renders safely as textContent
    globalThis.fetch = (async () => {
      throw new Error(`Boom ${XSS_SAMPLE}`);
    }) as typeof fetch;
    modal.applyMacroParams({ field: 'b_mag' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(modal.el.querySelectorAll('script').length, 0);
    assert.match(modal.el.querySelector('[data-mhd-status]')?.textContent ?? '', /Analysis failed/);

    modal.destroy();
  });

  it('aborts in-flight fetch on close and marks dirty so reopen refetches', async () => {
    const env = installDomEnv();
    activeCleanup = env.restore;
    const { MhdTopologyModal } = await import('../components/MhdTopologyModal');

    let calls = 0;
    const signals: AbortSignal[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {
        // intentionally pending until aborted
      });
    }) as typeof fetch;

    const modal = new MhdTopologyModal();
    appendEl(env.win.document.body, modal.el);
    modal.open();
    assert.equal(calls, 1);
    assert.equal(signals[0].aborted, false);

    modal.close({ silent: true });
    assert.equal(signals[0].aborted, true);

    modal.open();
    assert.equal(calls, 2, 'Reopening after aborted cold load must refetch');
    modal.destroy();
    assert.equal(signals[1].aborted, true);
  });
});

describe('MlPhaseSpaceModal hardening (offline happy-dom)', () => {
  it('wires ARIA dialog/labelledby/pressed, Escape dismissal, focus restoration, and drag-safe backdrop close', async () => {
    const env = installDomEnv();
    activeCleanup = env.restore;
    const { MlPhaseSpaceModal } = await import('../components/MlPhaseSpaceModal');

    const opener = env.win.document.createElement('button');
    opener.textContent = 'Open ML';
    appendEl(env.win.document.body, opener);
    opener.focus();

    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/ml/cluster')) {
        return new Response(JSON.stringify(makeMlPayload()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          source_label: 'CGM',
          n_samples: 2,
          outlier_prior: 0.05,
          outlier_sigma: 4,
          n_trees: 64,
          flagged_count: 1,
          flagged_fraction: 0.5,
          mean_isolation_score: 0.59,
          max_outlier_prob: 0.87,
          score_hist_edges: [0, 0.5, 1],
          score_hist_counts: [1, 1],
          prob_hist_counts: [1, 1],
          top_anomalies: makeMlPayload().top_anomalies,
          per_point_outlier_prob: [0.12, 0.87],
          per_point_isolation_score: [0.4, 0.78],
          per_point_sigma: [1.2, 4.2],
          elapsed_ms: 2.1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const modal = new MlPhaseSpaceModal();
    appendEl(env.win.document.body, modal.el);

    const dialog = modal.el.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(dialog.getAttribute('aria-labelledby'), 'mlps-modal-title');
    assert.equal(dialog.getAttribute('tabindex'), '-1');
    assert.ok(modal.el.querySelector('#mlps-modal-title'));

    modal.open();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(modal.isOpen(), true);
    assert.equal(modal.el.getAttribute('aria-hidden'), 'false');
    assert.ok(modal.el.classList.contains('open'));

    // XSS payloads in source_label / phase_label / reason_tag must never create script elements
    assert.equal(modal.el.querySelectorAll('script').length, 0);

    // Grid semantics & keyboard row navigation (Enter/Space toggles row selection and preserves focus)
    const grids = modal.el.querySelectorAll('table[role="grid"]');
    assert.equal(grids.length, 2, 'Cluster and anomaly tables must expose role="grid" for selectable rows');
    const firstClusterRow = modal.el.querySelector<HTMLTableRowElement>('[data-cluster-row="0"]')!;
    assert.equal(firstClusterRow.getAttribute('tabindex'), '0');
    assert.equal(firstClusterRow.getAttribute('aria-selected'), 'false');
    firstClusterRow.focus();
    assert.equal(env.win.document.activeElement, firstClusterRow);
    dispatchEv(firstClusterRow, new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const updatedRow = modal.el.querySelector<HTMLTableRowElement>('[data-cluster-row="0"]')!;
    assert.equal(updatedRow.getAttribute('aria-selected'), 'true');
    assert.equal(env.win.document.activeElement, updatedRow, 'Enter re-render must preserve focus on cluster row');
    dispatchEv(updatedRow, new env.win.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    const toggledBackRow = modal.el.querySelector<HTMLTableRowElement>('[data-cluster-row="0"]')!;
    assert.equal(toggledBackRow.getAttribute('aria-selected'), 'false');
    assert.equal(env.win.document.activeElement, toggledBackRow, 'Space re-render must preserve focus on cluster row');

    const firstAnomRow = modal.el.querySelector<HTMLTableRowElement>('[data-anom-row="1"]')!;
    assert.equal(firstAnomRow.getAttribute('tabindex'), '0');
    assert.equal(firstAnomRow.getAttribute('aria-selected'), 'false');
    firstAnomRow.focus();
    dispatchEv(firstAnomRow, new env.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const updatedAnomRow = modal.el.querySelector<HTMLTableRowElement>('[data-anom-row="1"]')!;
    assert.equal(updatedAnomRow.getAttribute('aria-selected'), 'true');
    assert.equal(env.win.document.activeElement, updatedAnomRow, 'Enter re-render must preserve focus on anomaly row');

    // Drag-inside-to-backdrop must NOT close modal
    dispatchEv(dialog, new env.win.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    dispatchEv(modal.el, new env.win.MouseEvent('mouseup', { bubbles: true, button: 0 }));
    dispatchEv(modal.el, new env.win.MouseEvent('click', { bubbles: true, button: 0 }));
    assert.equal(modal.isOpen(), true);

    // Escape closes modal and restores opener focus
    dispatchEv(modal.el, new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(modal.isOpen(), false);
    assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
    assert.equal(env.win.document.activeElement, opener);

    modal.destroy();
    modal.destroy();
  });

  it('clamps slider bounds, updates aria-pressed & canvas labels, and avoids double-escaping hover readout', async () => {
    const env = installDomEnv({ omitResizeObserver: true, omitRoundRect: true });
    activeCleanup = env.restore;
    const { MlPhaseSpaceModal } = await import('../components/MlPhaseSpaceModal');

    globalThis.fetch = (async () =>
      new Response(JSON.stringify(makeMlPayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const modal = new MlPhaseSpaceModal();
    appendEl(env.win.document.body, modal.el);
    modal.open('invalid_preset' as never);
    await new Promise((r) => setTimeout(r, 15));

    // Switch embedding and diag views -> verify aria-pressed & canvas aria-label updates
    const manifoldBtn = modal.el.querySelector<HTMLButtonElement>('[data-embed="manifold"]')!;
    manifoldBtn.click();
    assert.equal(manifoldBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(modal.el.querySelector('[data-embed="pca"]')?.getAttribute('aria-pressed'), 'false');
    assert.match(modal.el.querySelector('[data-slot="scatter-canvas"]')?.getAttribute('aria-label') ?? '', /manifold/i);

    const pdfBtn = modal.el.querySelector<HTMLButtonElement>('[data-diag="anomaly_pdf"]')!;
    pdfBtn.click();
    assert.equal(pdfBtn.getAttribute('aria-pressed'), 'true');
    assert.match(modal.el.querySelector('[data-slot="diag-canvas"]')?.getAttribute('aria-label') ?? '', /outlier/i);

    // Out-of-bounds slider value clamps cleanly to 0.25
    const slider = modal.el.querySelector<HTMLInputElement>('[data-slot="prior-slider"]')!;
    slider.value = '9.99';
    dispatchEv(slider, new env.win.Event('input', { bubbles: true }));
    assert.equal(modal.el.querySelector('[data-slot="prior-val"]')?.textContent, '0.25');

    // Hover readout must not double-escape "&" in "Warm & Hot"
    const internal = modal as unknown as {
      hoveredPointIdx: number | null;
      updateHoverReadout: () => void;
    };
    internal.hoveredPointIdx = 0;
    internal.updateHoverReadout();
    const hoverText = modal.el.querySelector('[data-slot="hover-bar"]')?.textContent ?? '';
    assert.ok(hoverText.includes('Warm & Hot'), `Expected single-escaped 'Warm & Hot', got: ${hoverText}`);
    assert.ok(!hoverText.includes('&amp;'), 'Hover readout must not double-escape ampersands');

    // Also verify missing roundRect didn't cause errors and no NaN coordinates emitted
    assert.deepEqual(env.invalidCoords, [], `Non-finite canvas coords: ${env.invalidCoords.join(', ')}`);
    modal.destroy();
  });

  it('handles NaN/Inf/empty payloads, server errors, and non-finite 3D focus safely', async () => {
    const env = installDomEnv();
    activeCleanup = env.restore;
    const { MlPhaseSpaceModal } = await import('../components/MlPhaseSpaceModal');

    let notifyMsg = '';
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'down' }), { status: 500 })) as typeof fetch;

    const modal = new MlPhaseSpaceModal({ onNotify: (m) => { notifyMsg = m; } });
    appendEl(env.win.document.body, modal.el);
    modal.open();
    await new Promise((r) => setTimeout(r, 15));

    assert.match(modal.el.querySelector('[data-slot="status-text"]')?.textContent ?? '', /Error: Cluster API returned HTTP 500/);
    assert.match(modal.el.querySelector('[data-slot="cluster-tbody"]')?.textContent ?? '', /Analysis unavailable/);
    assert.match(modal.el.querySelector('[data-slot="anomaly-tbody"]')?.textContent ?? '', /Analysis unavailable/);

    // Non-finite anomaly/cluster payload must render N/A and emit zero NaN canvas coordinates
    const nanPayload = makeMlPayload({
      algorithm: 'dbscan',
      dbscan_eps: Number.NaN,
      dbscan_k_distances: [Number.NaN, Number.POSITIVE_INFINITY],
      silhouette_score: Number.NaN,
      k_sweep: [{ k: Number.NaN, inertia: Number.NaN, silhouette: Number.NaN, calinski_harabasz: Number.NaN, bic: Number.NaN, aic: Number.NaN }],
      pca: {
        eigenvalues: [],
        explained_variance_ratio: [],
        cumulative_variance_ratio: [],
        loadings: [],
        scores_pc1: [],
        scores_pc2: [],
        scores_pc3: [],
      },
      clusters: [
        {
          ...makeMlPayload().clusters[0],
          mass_fraction: Number.NaN,
          median_log10_nh: Number.NaN,
          median_log10_t: Number.NaN,
          median_z_zsun: Number.NaN,
          median_vr_kms: Number.NaN,
          hull_nh_t: [],
          phase_box_nh_t: [Number.NaN, Number.NaN, Number.NaN, Number.NaN],
        },
      ],
      points: [
        {
          ...makeMlPayload().points[0],
          pc1: Number.NaN,
          pc2: Number.POSITIVE_INFINITY,
          log10_nh: Number.NaN,
          log10_t: Number.NaN,
        },
      ],
      top_anomalies: [
        {
          ...makeMlPayload().top_anomalies[0],
          x_kpc: Number.NaN,
          y_kpc: 0,
          z_kpc: 0,
          bayesian_outlier_prob: Number.NaN,
        },
      ],
    });
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(nanPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    modal.el.querySelector<HTMLButtonElement>('[data-action="run-analysis"]')!.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(env.invalidCoords, [], `Non-finite canvas coords: ${env.invalidCoords.join(', ')}`);
    assert.match(modal.el.querySelector('[data-slot="kpi-strip"]')?.textContent ?? '', /N\/A/);

    // Highlight 3D & Focus 3D guard non-finite bounds/coords safely
    modal.el.querySelector<HTMLButtonElement>('[data-hi3d="0"]')?.click();
    assert.match(notifyMsg, /Cannot highlight cluster in 3D/);
    modal.el.querySelector<HTMLButtonElement>('[data-focus-anom="1"]')?.click();
    assert.match(notifyMsg, /Cannot focus anomaly in 3D/);

    modal.destroy();
  });
});
