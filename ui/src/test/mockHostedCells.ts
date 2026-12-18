/**
 * Mock of the hosted-cell map contract (limits, preflight, render, jobs, export) and of a tiny viz pack,
 * one handler with no server behind it. Tests wrap it in a fetch stub; the browser matrix serves it over HTTP.
 * Payloads follow the contract's JSON examples; scenarios switch the answers.
 */

export interface MockCellsOptions {
  /** Absent capability means an older server. */
  capability?: boolean;
  /** Largest n_pix the snapshot /api/maps/estimate accepts; 413 above it, as the real server does. */
  estimateCap?: number;
  objectId?: string;
  bytes?: number;
  cached?: boolean;
  /** `bricked` makes preflight answer route bricked. */
  route?: 'cells' | 'bricked';
  /** 404 for preflight and render. */
  noBundle?: boolean;
  /** Error answered by the job when it fails, as `[status, code, detail]`. */
  jobFail?: [number, string, Record<string, unknown>] | null;
  /** Error answered by /render, same shape. */
  renderFail?: [number, string, Record<string, unknown>] | null;
  /** Provenance overrides. */
  prov?: Record<string, unknown>;
  /** Poll counts per stage before the job is done, e.g. 3 means three polls in each stage. */
  pollsPerStage?: number;
  maxPix?: number;
}

export interface MockCall {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

export const MOCK_OBJECT_ID = 'cgm-mock-hosted';
const json = (b: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export const contractProvenance = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  source: 'hosted_cells',
  requested_source: 'hosted_cells',
  object_id: MOCK_OBJECT_ID,
  bundle_sha256: 'a'.repeat(64),
  bundle_bytes: 170327552,
  n_cells_total: 2028706,
  n_cells_in_view: 1840211,
  cell_support_kpc: { p10: 0.2, p50: 0.33, p90: 0.71 },
  pixel_kpc: 0.0195,
  finer_than_cells: true,
  region: { kind: 'cutout_400kpc', outside_bundle: false },
  particle_types: ['gas'],
  deposition: 'fast',
  elapsed_ms: { total: 3120, download: 0, parse: 410, render: 2650, encode: 60 },
  cache: { hit: true, bundle_download_ms: 0, parse_ms: 0 },
  ...over,
});

export function createMockCells(opt: MockCellsOptions = {}) {
  const o = { capability: true, objectId: MOCK_OBJECT_ID, bytes: 54e6, cached: false, route: 'cells', noBundle: false, pollsPerStage: 1, maxPix: 4096, ...opt };
  const calls: MockCall[] = [];
  const jobs = new Map<string, { polls: number; body: Record<string, unknown>; cancelled: boolean }>();
  let cached = o.cached;
  let n = 0;
  const STAGES = ['download', 'parse', 'render', 'encode'];

  const mapOf = (body: Record<string, unknown>) => {
    const w = Number(body.n_pix_x ?? body.n_pix);
    const h = Number(body.n_pix_y ?? body.n_pix);
    const half = 100;
    return {
      width: w,
      height: h,
      values: Array.from({ length: w * h }, (_, i) => 20 + ((i % w) / w) * 3 + (Math.floor(i / w) / h) * 2),
      half_extent_kpc: half,
      unit: 'cm\u207B\u00B2',
      projection: 'ortho',
      provenance: contractProvenance({ object_id: o.objectId, pixel_kpc: (2 * half) / w, ...o.prov }),
    };
  };
  const limits = () => ({
    min_pix: 16,
    max_pix: 2048,
    methods: ['column', 'weighted', 'slice', 'maxip', 'minip', 'histo', 'voronoi_slice'],
    depositions: ['fast', 'exact_cubic', 'exact_wendland'],
    projections: ['ortho', 'equirectangular', 'mollweide', 'azimuthal'],
    fov_units: ['rvir', 'kpc', 'pc', 'arcsec', 'arcmin'],
    export_formats: ['png', 'fits', 'npy'],
    ranges: { inclination_deg: [-360, 360] },
    capabilities: {
      rectangular_pixels: true, hsml_fac: true, smooth_fwhm: true, weight_field: true, inclination_azimuth: true,
      center_shift: true, fov_units: true, depth: true, voronoi_slice: true, sky_projections: true, export: true,
      async_jobs: true, size_estimate: true,
      ...(o.capability ? { hosted_cells: true, hosted_preflight: true } : {}),
    },
    async_jobs: { threshold_mpix: 4, ...(o.capability ? { hosted_always_async: true } : {}) },
    ...(o.capability
      ? {
          hosted_cells: {
            max_bundle_bytes_inmem: 536870912, lru_bytes: 2147483648, exact_budget_pixel_cells: 40000000,
            max_pix: o.maxPix, max_pix_default: 4096, sync_max_download_bytes: 16777216, download_timeout_s: 120,
            sources: ['cube', 'hosted_cells', 'auto'], particle_types: ['gas'], region: 'cutout_400kpc',
          },
        }
      : {}),
  });
  const err = (status: number, code: string, detail: Record<string, unknown>) =>
    json({ error: code.replace(/_/g, ' '), code, detail }, status);

  const jobState = (id: string) => {
    const j = jobs.get(id)!;
    j.polls += 1;
    const per = o.pollsPerStage;
    const idx = Math.min(STAGES.length, Math.floor((j.polls - 1) / per));
    if (j.cancelled) return { id, state: 'cancelled', progress: 0 };
    if (o.jobFail && idx >= 1) return { id, state: 'failed', progress: 0.5, error: o.jobFail[1].replace(/_/g, ' '), error_status: o.jobFail[0], error_code: o.jobFail[1], error_detail: o.jobFail[2] };
    if (idx >= STAGES.length) { cached = true; return { id, state: 'done', progress: 1 }; }
    const within = ((j.polls - 1) % per) / per;
    return {
      id, state: 'running', progress: (idx + within) / STAGES.length, progress_kind: 'mixed', stage: STAGES[idx],
      stages: STAGES.map((name, k) => ({
        name,
        state: k < idx ? 'done' : k === idx ? 'running' : 'pending',
        ...(k === idx ? { progress: within, kind: name === 'download' ? 'measured' : 'estimated' } : {}),
      })),
      elapsed_s: j.polls,
    };
  };

  /** Answers an API request; null when the URL is not one of ours. */
  async function handle(input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> {
    const url = String(input);
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: Record<string, unknown> | null = null;
    if (typeof init?.body === 'string') body = JSON.parse(init.body) as Record<string, unknown>;
    if (!path.startsWith('/api/maps/')) return null;
    calls.push({ method, url: path, body });
    if (path === '/api/maps/limits') return json(limits());
    if (path.startsWith('/api/maps/estimate') && o.estimateCap && Number(new URL(url, 'http://x').searchParams.get('n_pix_x')) > o.estimateCap) return json({ error: 'too large', max: o.estimateCap, requested: Number(new URL(url, 'http://x').searchParams.get('n_pix_x')) }, 413);
    if (path.startsWith('/api/maps/estimate')) return json({ n_pix_x: 256, n_pix_y: 256, megapixels: 0.07, memory_mb: 4, budget_mb: 4096, time_s: 0.1, time_basis: 'mock', async_recommended: false, async_threshold_mpix: 4 });
    if (path.startsWith('/api/maps/hosted/preflight')) {
      const id = new URL(url, 'http://x').searchParams.get('object_id');
      if (o.noBundle || id !== o.objectId) return err(404, 'bundle_not_found', { object_id: id });
      return json({
        object_id: id, available: true, bytes: o.bytes, cached, n_cells: Math.round(o.bytes / 84), n_cells_exact: cached,
        fits_in_memory: o.route !== 'bricked', route: o.route, est_download_s: cached ? 0 : o.bytes / 20e6, est_render_s: 3,
        estimate_basis: 'mock',
      });
    }
    if (path === '/api/maps/render' && method === 'POST') {
      if (body?.source === 'hosted_cells') {
        if (o.noBundle) return err(404, 'bundle_not_found', { object_id: body.object_id });
        if (o.renderFail) return err(o.renderFail[0], o.renderFail[1], o.renderFail[2]);
        if (!cached && o.bytes > 16777216) return err(409, 'use_jobs', { preflight_url: '/api/maps/hosted/preflight', bytes: o.bytes });
        return json(mapOf(body));
      }
      return json({ ...mapOf(body ?? {}), provenance: undefined, snapshot_name: 'demo' });
    }
    if (path === '/api/maps/jobs' && method === 'POST') {
      const id = `j_${++n}`;
      jobs.set(id, { polls: 0, body: body ?? {}, cancelled: false });
      return json({ id, state: 'queued', source: body?.source, estimate: { download_bytes: cached ? 0 : o.bytes } }, 202);
    }
    const m = /^\/api\/maps\/jobs\/([^/?]+)/.exec(path);
    if (m && jobs.has(m[1])) {
      if (method === 'DELETE') { jobs.get(m[1])!.cancelled = true; return json({ id: m[1], state: 'cancelled' }); }
      const st = jobState(m[1]);
      if (st.state === 'done' && !path.includes('result=false')) return json({ ...st, result: mapOf(jobs.get(m[1])!.body) });
      return json(st);
    }
    if (path === '/api/maps/export' && method === 'POST') {
      return new Response('data', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="map.png"', 'X-CGS-Map-Settings': JSON.stringify({ provenance: contractProvenance() }) } });
    }
    return json({ error: 'not found' }, 404);
  }

  return { handle, calls, jobs, setCached: (v: boolean) => { cached = v; } };
}
