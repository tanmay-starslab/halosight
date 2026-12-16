/** First-run welcome state. Local storage only; a returning user (objects in Recent) never sees the card. */
import { CATALOG_OBJECTS } from '../data/catalog';
import type { CosmicObject } from '../types';
import { readRecent } from '../state/railSections';

export const WELCOME_KEY = 'cgs.welcome.v1';

/** Hosted benchmark objects, tried in this order by "Try an example". */
export const EXAMPLE_IDS = ['cgm-488530', 'icm-tngc_h14258311', 'ism-RTML_50pc'] as const;

function stored(): string | null {
  try {
    return localStorage.getItem(WELCOME_KEY);
  } catch {
    return null;
  }
}

export function dismissWelcome(): void {
  try {
    localStorage.setItem(WELCOME_KEY, 'dismissed');
  } catch {
    // blocked storage: the card stays hidden for this session only
  }
}

/** Call once at boot, before the rail records the active object. True means show the welcome card. */
export function startFirstRun(): boolean {
  if (stored() !== null) return false;
  if (readRecent().length > 0) {
    dismissWelcome();
    return false;
  }
  return true;
}

/** First hosted benchmark that is not the one already open, so the click visibly does something. */
export function pickExample(activeId: string, catalog: readonly CosmicObject[] = CATALOG_OBJECTS): CosmicObject | undefined {
  for (const id of EXAMPLE_IDS) {
    const o = catalog.find((c) => c.id === id);
    if (o && o.id !== activeId) return o;
  }
  return undefined;
}
