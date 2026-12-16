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

const read = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};
const write = (key: string, v: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // blocked storage: state holds for this session only
  }
};

export function readOpen(): Record<SectionId, boolean> {
  const raw = read(RAIL_SECTIONS_KEY) as Record<string, unknown> | null;
  const open = { recent: true, activity: true, session: true };
  for (const id of SECTION_IDS) if (raw && typeof raw[id] === 'boolean') open[id] = raw[id] as boolean;
  return open;
}

export const writeOpen = (open: Record<SectionId, boolean>): void => write(RAIL_SECTIONS_KEY, open);

export function readRecent(): RecentEntry[] {
  const raw = read(RAIL_RECENT_KEY);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is RecentEntry => !!e && ['id', 'name', 'suite', 'scale'].every((k) => typeof e[k] === 'string'))
    .slice(0, RECENT_MAX);
}

/** Most recent first, no duplicates, capped. */
export function pushRecent(list: RecentEntry[], e: RecentEntry): RecentEntry[] {
  return [e, ...list.filter((x) => x.id !== e.id)].slice(0, RECENT_MAX);
}

export const writeRecent = (list: RecentEntry[]): void => write(RAIL_RECENT_KEY, list);
