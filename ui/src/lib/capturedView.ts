/** The colour bar that was on screen in the 3D view when a frame was captured. */
export interface CapturedBar {
  lo: number;
  hi: number;
  isLog: boolean;
  signed: boolean;
  /** [position 0..1, "rgb(r,g,b)"], left to right. */
  stops: Array<[number, string]>;
}

/** What a captured 3D frame shows, as the 3D page sent it with the picture (`frameView` in studioHostBridge.js). */
export interface CapturedView {
  /** Height of the whole frame [kpc] in the plane through the view centre; null when the page did not say. */
  heightKpc: number | null;
  /** Orthographic: the scale holds at every depth, not only at the view centre. */
  flat: boolean;
  /** Title of the colour bar: quantity and unit. '' when unknown. */
  field: string;
  /** null when no one colour bar describes the picture. */
  bar: CapturedBar | null;
}

/** Read the `view` of a capture message; anything missing or malformed is unknown, never a default. */
export function readCapturedView(raw: unknown): CapturedView {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const b = (v.bar && typeof v.bar === 'object' ? v.bar : {}) as Record<string, unknown>;
  const lo = Number(b.lo ?? NaN);
  const hi = Number(b.hi ?? NaN);
  const stops = (Array.isArray(b.stops) ? b.stops : []).filter(
    (s): s is [number, string] =>
      Array.isArray(s) && s[0] >= 0 && s[0] <= 1 && /^rgb\(\d{1,3},\d{1,3},\d{1,3}\)$/.test(String(s[1])),
  );
  return {
    heightKpc: typeof v.heightKpc === 'number' && Number.isFinite(v.heightKpc) && v.heightKpc > 0 ? v.heightKpc : null,
    flat: v.flat === true,
    field: typeof v.field === 'string' ? v.field : '',
    bar:
      Number.isFinite(lo) && Number.isFinite(hi) && hi > lo && stops.length > 1
        ? { lo, hi, isLog: b.isLog === true, signed: b.signed === true, stops }
        : null,
  };
}
