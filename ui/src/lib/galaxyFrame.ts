/** Galaxy frame returned by POST /api/simulation/recenter. */
export interface GalaxyFrame {
  center_kpc: [number, number, number];
  vsys_kms: [number, number, number];
  xhat: [number, number, number];
  yhat: [number, number, number];
  lhat: [number, number, number];
  inclination_deg: number;
  tracer: 'stars' | 'cold_gas' | 'all';
  n_tracer: number;
}

const VALID_TRACERS = new Set<string>(['stars', 'cold_gas', 'all']);
const BASIS_ZERO_NORM_EPS = 1e-12;
const BASIS_ORTHO_TOL = 1e-3;
const MAX_RECENTER_RADIUS_KPC = 1e5;

function isFiniteVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    Number.isFinite(v[0]) &&
    typeof v[1] === 'number' &&
    Number.isFinite(v[1]) &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[2])
  );
}

function dot3(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function det3(
  x: [number, number, number],
  y: [number, number, number],
  z: [number, number, number],
): number {
  return (
    x[0] * (y[1] * z[2] - y[2] * z[1]) -
    x[1] * (y[0] * z[2] - y[2] * z[0]) +
    x[2] * (y[0] * z[1] - y[1] * z[0])
  );
}

function validateAxis(raw: unknown, name: string): [number, number, number] {
  if (!isFiniteVec3(raw)) {
    throw new Error(`Invalid galaxy frame: ${name} must be 3 finite numbers`);
  }
  const norm = Math.hypot(raw[0], raw[1], raw[2]);
  if (!Number.isFinite(norm) || norm <= BASIS_ZERO_NORM_EPS) {
    throw new Error(`Invalid galaxy frame: zero-norm basis vector ${name}`);
  }
  if (Math.abs(norm - 1) > BASIS_ORTHO_TOL) {
    throw new Error(`Invalid galaxy frame: basis vector ${name} is not unit length`);
  }
  return raw;
}

function validateGalaxyFrame(raw: unknown): GalaxyFrame {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid galaxy frame response');
  }
  const f = raw as Record<string, unknown>;
  if (!isFiniteVec3(f.center_kpc)) {
    throw new Error('Invalid galaxy frame: center_kpc must be 3 finite numbers');
  }
  if (!isFiniteVec3(f.vsys_kms)) {
    throw new Error('Invalid galaxy frame: vsys_kms must be 3 finite numbers');
  }
  const xhat = validateAxis(f.xhat, 'xhat');
  const yhat = validateAxis(f.yhat, 'yhat');
  const lhat = validateAxis(f.lhat, 'lhat');
  if (
    Math.abs(dot3(xhat, yhat)) > BASIS_ORTHO_TOL ||
    Math.abs(dot3(yhat, lhat)) > BASIS_ORTHO_TOL ||
    Math.abs(dot3(lhat, xhat)) > BASIS_ORTHO_TOL
  ) {
    throw new Error('Invalid galaxy frame: basis vectors are not orthogonal');
  }
  const det = det3(xhat, yhat, lhat);
  if (!Number.isFinite(det) || Math.abs(det - 1) > BASIS_ORTHO_TOL) {
    throw new Error('Invalid galaxy frame: basis is degenerate or not right-handed');
  }
  if (
    typeof f.inclination_deg !== 'number' ||
    !Number.isFinite(f.inclination_deg) ||
    f.inclination_deg < 0 ||
    f.inclination_deg > 180
  ) {
    throw new Error('Invalid galaxy frame: inclination_deg must be finite in [0, 180]');
  }
  if (typeof f.tracer !== 'string' || !VALID_TRACERS.has(f.tracer)) {
    throw new Error('Invalid galaxy frame: unknown tracer');
  }
  if (
    typeof f.n_tracer !== 'number' ||
    !Number.isFinite(f.n_tracer) ||
    !Number.isInteger(f.n_tracer) ||
    f.n_tracer < 0
  ) {
    throw new Error('Invalid galaxy frame: n_tracer must be a non-negative integer');
  }
  return raw as GalaxyFrame;
}

/** One-line toast detail: solved centre and disk inclination to the simulation z axis. */
export function formatGalaxyFrame(f: GalaxyFrame): string {
  const rawCenter = f?.center_kpc;
  const c =
    Array.isArray(rawCenter) && rawCenter.length === 3
      ? [rawCenter[0], rawCenter[1], rawCenter[2]]
          .map((v) =>
            typeof v === 'number' && Number.isFinite(v)
              ? v.toFixed(1).replace(/^-0\.0$/, '0.0')
              : '—',
          )
          .join(', ')
      : '—, —, —';
  const inc =
    typeof f?.inclination_deg === 'number' && Number.isFinite(f.inclination_deg)
      ? `${f.inclination_deg.toFixed(0).replace(/^-0$/, '0')}°`
      : '—';
  return `(${c}) kpc, i = ${inc}`;
}

/** Solve and apply the galaxy frame of the loaded local snapshot. */
export async function recenterLocalGalaxy(
  apiBase: string,
  body: { center?: [number, number, number]; radius_kpc?: number; use?: GalaxyFrame['tracer'] } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<GalaxyFrame> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Invalid recenter request body');
  }
  if (body.center !== undefined && !isFiniteVec3(body.center)) {
    throw new Error('Invalid recenter center: must be 3 finite numbers');
  }
  if (
    body.radius_kpc !== undefined &&
    (typeof body.radius_kpc !== 'number' ||
      !Number.isFinite(body.radius_kpc) ||
      body.radius_kpc <= 0 ||
      body.radius_kpc > MAX_RECENTER_RADIUS_KPC)
  ) {
    throw new Error('Invalid recenter radius_kpc: must be in (0, 1e5]');
  }
  if (body.use !== undefined && (typeof body.use !== 'string' || !VALID_TRACERS.has(body.use))) {
    throw new Error('Invalid recenter tracer');
  }
  const base = typeof apiBase === 'string' ? apiBase.replace(/\/+$/, '') : '';
  const res = await fetchImpl(`${base}/api/simulation/recenter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const raw = await res.json().catch(() => null);
  const json =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as { frame?: unknown; error?: unknown })
      : {};
  const errMsg =
    typeof json.error === 'string' && json.error.trim().length > 0
      ? json.error
      : `HTTP ${res.status}`;
  if (!res.ok || !json.frame) throw new Error(errMsg);
  return validateGalaxyFrame(json.frame);
}
