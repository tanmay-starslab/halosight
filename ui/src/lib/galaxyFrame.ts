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

/** One-line toast detail: solved centre and disk inclination to the simulation z axis. */
export function formatGalaxyFrame(f: GalaxyFrame): string {
  const c = f.center_kpc.map((v) => v.toFixed(1).replace(/^-0\.0$/, '0.0')).join(', ');
  return `(${c}) kpc, i = ${f.inclination_deg.toFixed(0)}°`;
}

/** Solve and apply the galaxy frame of the loaded local snapshot. */
export async function recenterLocalGalaxy(
  apiBase: string,
  body: { center?: [number, number, number]; radius_kpc?: number; use?: GalaxyFrame['tracer'] } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<GalaxyFrame> {
  const res = await fetchImpl(`${apiBase}/api/simulation/recenter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { frame?: GalaxyFrame; error?: string };
  if (!res.ok || !json.frame) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json.frame;
}
