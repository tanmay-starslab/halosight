/**
 * What a link, a reload and a session need to show the same spectrum again: the sightline and the instrument.
 *
 * Address fields (after `#scale=&obj=&layout=&theme=`), also stored as one string in the saved workspace:
 *   sl    catalogue sightline id. A catalogue ray is this id; its angles alone do not reproduce it
 *   ray   impactB,azimuthDeg,inclinationDeg (impactB as a fraction of the half box). Without `sl` it is a cast ray
 *   from  catalogue sightline a cast ray was moved from: three angles alone name another line
 *   r     resolving power in the UV. Present in every new link: without it the instrument is unknown (old link)
 *   snr   signal to noise
 *   reuv, rx, vw, bt, lsf, obs, z   written only when they differ from the defaults below
 */
import { DEFAULT_B_TURB_KMS } from '../data/catalog';
import { sanitizeSpectraControlsImport } from '../lib/mainLifecycleGuards';
import { DEFAULT_OBSERVATORY_ID } from '../lib/observatories';
import type { RayGeometry, SpectraControls } from '../types';

export interface LinkedInstrument {
  controls: Partial<SpectraControls>;
  observatoryId: string;
  zObs: number;
}

export interface LinkedView {
  sightlineId: string | null;
  customRay: boolean;
  /** Catalogue sightline the cast ray was moved from. */
  movedFrom?: string | null;
  ray?: RayGeometry;
  instrument?: LinkedInstrument;
}

export const DEFAULT_R_EUV = 6000;
export const DEFAULT_R_XRAY = 2500;

const MAX_SIGHTLINE_ID_LEN = 128;
const fixed = (x: number, digits: number) => String(Number(x.toFixed(digits)));

export function writeViewParams(view: LinkedView, defaultVelWindow: number): string {
  const sp = new URLSearchParams();
  if (view.sightlineId) sp.set('sl', view.sightlineId);
  if (view.ray && (view.sightlineId || view.customRay)) {
    const { impactB, azimuthDeg, inclinationDeg } = view.ray;
    sp.set('ray', [fixed(impactB, 6), fixed(azimuthDeg, 4), fixed(inclinationDeg, 4)].join(','));
  }
  if (view.customRay && !view.sightlineId && view.movedFrom) sp.set('from', view.movedFrom);
  if (view.instrument) {
    const { controls: c, observatoryId, zObs } = view.instrument;
    sp.set('r', String(Math.round(c.rUV ?? 0)));
    sp.set('snr', String(c.snr));
    if (c.rEUV !== DEFAULT_R_EUV) sp.set('reuv', String(Math.round(c.rEUV ?? 0)));
    if (c.rXray !== DEFAULT_R_XRAY) sp.set('rx', String(Math.round(c.rXray ?? 0)));
    if (c.velWindow !== defaultVelWindow) sp.set('vw', String(c.velWindow));
    if ((c.bTurbKms ?? DEFAULT_B_TURB_KMS) !== DEFAULT_B_TURB_KMS) sp.set('bt', String(c.bTurbKms));
    if (c.uvLsf) sp.set('lsf', c.uvLsf);
    if (observatoryId !== DEFAULT_OBSERVATORY_ID) sp.set('obs', observatoryId);
    if (zObs > 0) sp.set('z', String(zObs));
  }
  return sp.toString().replace(/%2C/g, ',');
}

/** Null when the parameters carry neither a sightline nor an instrument (links made before these fields). */
export function readViewParams(params: URLSearchParams): LinkedView | null {
  const num = (key: string): number | undefined => {
    const raw = (params.get(key) ?? '').trim();
    const n = raw === '' ? Number.NaN : Number(raw);
    return Number.isFinite(n) ? n : undefined;
  };
  const id = (key: string): string | null => {
    const raw = (params.get(key) ?? '').trim();
    return raw.length <= MAX_SIGHTLINE_ID_LEN && /^[^\s\p{Cc}<>"'\\]+$/u.test(raw) ? raw : null;
  };
  const sightlineId = id('sl');
  const parts = (params.get('ray') ?? '').split(',').map((x) => (x.trim() === '' ? Number.NaN : Number(x)));
  const ray =
    parts.length === 3 && parts.every(Number.isFinite)
      ? { impactB: parts[0], azimuthDeg: parts[1], inclinationDeg: parts[2] }
      : undefined;
  const rUV = num('r');
  const movedFrom = !sightlineId && ray ? id('from') : null;
  const view: LinkedView = {
    sightlineId,
    customRay: !sightlineId && Boolean(ray),
    ...(movedFrom ? { movedFrom } : {}),
    ...(ray ? { ray } : {}),
  };
  if (rUV !== undefined) {
    view.instrument = {
      controls: sanitizeSpectraControlsImport({
        rUV,
        rEUV: num('reuv') ?? DEFAULT_R_EUV,
        rXray: num('rx') ?? DEFAULT_R_XRAY,
        bTurbKms: num('bt') ?? DEFAULT_B_TURB_KMS,
        uvLsf: params.get('lsf') ?? undefined,
        ...(num('snr') !== undefined ? { snr: num('snr') } : {}),
        ...(num('vw') !== undefined ? { velWindow: num('vw') } : {}),
      }),
      observatoryId: (params.get('obs') ?? '').trim() || DEFAULT_OBSERVATORY_ID,
      zObs: num('z') ?? 0,
    };
  }
  return sightlineId || ray || view.instrument ? view : null;
}
