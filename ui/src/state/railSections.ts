/** Rail sections below Quick Shortcuts: which are open, and the last objects opened. Local storage only. */
export const RAIL_SECTIONS_KEY = 'cgs.rail.sections.v1';
export const RAIL_RECENT_KEY = 'cgs.rail.recent.v1';
export const RECENT_MAX = 10;
export const SECTION_IDS = ['recent', 'activity', 'session'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export interface RecentEntry {
  id: string;
  name: string;
  suite: string;
  scale: string;
}

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const read = (key: string): unknown => {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    if (typeof raw !== 'string') return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
};
const write = (key: string, v: unknown): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // blocked storage: state holds for this session only
  }
};

function normalizeOpenState(raw: unknown): Record<SectionId, boolean> {
  const open: Record<SectionId, boolean> = { recent: true, activity: true, session: true };
  if (!isPlainObject(raw)) return open;
  for (const id of SECTION_IDS) {
    if (hasOwn(raw, id) && typeof raw[id] === 'boolean') {
      open[id] = raw[id] as boolean;
    }
  }
  return open;
}

function normalizeRecentEntry(raw: unknown): RecentEntry | null {
  if (!isPlainObject(raw)) return null;
  for (const k of ['id', 'name', 'suite', 'scale'] as const) {
    if (!hasOwn(raw, k) || typeof raw[k] !== 'string') return null;
  }
  const id = raw.id as string;
  if (id.trim().length === 0) return null;
  return {
    id,
    name: raw.name as string,
    suite: raw.suite as string,
    scale: raw.scale as string,
  };
}

function normalizeRecentList(raw: unknown): RecentEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RecentEntry[] = [];
  for (const item of raw) {
    const entry = normalizeRecentEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
    if (out.length >= RECENT_MAX) break;
  }
  return out;
}

export function readOpen(): Record<SectionId, boolean> {
  return normalizeOpenState(read(RAIL_SECTIONS_KEY));
}

export const writeOpen = (open: Record<SectionId, boolean>): void =>
  write(RAIL_SECTIONS_KEY, normalizeOpenState(open));

export function readRecent(): RecentEntry[] {
  return normalizeRecentList(read(RAIL_RECENT_KEY));
}

/** Most recent first, no duplicates, capped. */
export function pushRecent(list: RecentEntry[], e: RecentEntry): RecentEntry[] {
  const cleanEntry = normalizeRecentEntry(e);
  const cleanList = normalizeRecentList(list);
  if (!cleanEntry) return cleanList;
  return [cleanEntry, ...cleanList.filter((x) => x.id !== cleanEntry.id)].slice(0, RECENT_MAX);
}

export const writeRecent = (list: RecentEntry[]): void =>
  write(RAIL_RECENT_KEY, normalizeRecentList(list));
