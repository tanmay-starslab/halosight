/** First-run welcome state. Local storage only; a returning user (objects in Recent) never sees the card. */
import { CATALOG_OBJECTS } from '../data/catalog';
import type { CosmicObject } from '../types';
import { readRecent } from '../state/railSections';

export const WELCOME_KEY = 'cgs.welcome.v1';
const WELCOME_DISMISSED = 'dismissed';

/** Hosted benchmark objects, tried in this order by "Try an example". */
export const EXAMPLE_IDS = ['cgm-488530', 'icm-tngc_h14258311', 'ism-supernova_explosion_64_t29'] as const;

function getStorage(): Storage | null {
  try {
    const storage = localStorage;
    return storage === null ? null : storage;
  } catch {
    return null;
  }
}

function stored(): string | null {
  try {
    const storage = getStorage();
    if (!storage || typeof storage.getItem !== 'function') {
      return null;
    }
    const raw = storage.getItem(WELCOME_KEY);
    return typeof raw === 'string' && raw === WELCOME_DISMISSED ? raw : null;
  } catch {
    return null;
  }
}

export function dismissWelcome(): void {
  try {
    const storage = getStorage();
    if (!storage || typeof storage.setItem !== 'function') {
      return;
    }
    storage.setItem(WELCOME_KEY, WELCOME_DISMISSED);
  } catch {
    // blocked storage: the card stays hidden for this session only
  }
}

/** Call once at boot, before the rail records the active object. True means show the welcome card. */
export function startFirstRun(): boolean {
  if (stored() === WELCOME_DISMISSED) return false;
  if (readRecent().length > 0) {
    dismissWelcome();
    return false;
  }
  return true;
}

/** First hosted benchmark that is not the one already open, so the click visibly does something. */
export function pickExample(activeId: string, catalog: readonly CosmicObject[] = CATALOG_OBJECTS): CosmicObject | undefined {
  if (!Array.isArray(catalog) || catalog.length === 0) return undefined;
  for (const id of EXAMPLE_IDS) {
    const o = catalog.find((c) => c != null && c.id === id);
    if (o && o.id !== activeId) return o;
  }
  return undefined;
}
