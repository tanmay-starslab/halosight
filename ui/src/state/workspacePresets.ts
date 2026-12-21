import type { FieldId, LayoutMode, ScaleId, SpectraViewMode, ThemeMode } from '../types';
import { isValidScale, isValidTheme } from './store';

export type WorkspaceCameraPreset = 'face-on' | 'edge-on' | 'iso' | 'reset';

export interface WorkspacePreset {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  layoutMode: LayoutMode;
  splitRatio: number;
  rightTab: SpectraViewMode;
  theme: ThemeMode;
  cameraPreset: WorkspaceCameraPreset;
  railCollapsed: boolean;
  autoOrbit?: boolean;
  preferredScale?: ScaleId;
  activeField?: FieldId;
}

const CUSTOM_PRESETS_STORAGE_KEY = 'cgs_workspace_presets_v1';
const ACTIVE_PRESET_STORAGE_KEY = 'cgs_active_workspace_preset_v1';
const MAX_CUSTOM_PRESETS = 8;
const MAX_PRESETS_STORAGE_CHARS = 256 * 1024;
const MAX_PRESET_ID_LEN = 128;
const MAX_PRESET_NAME_LEN = 128;
const MAX_PRESET_DESC_LEN = 512;
const DEFAULT_PRESET_DESCRIPTION = 'Saved custom workstation layout';
const DEFAULT_SPLIT_RATIO = 0.48;

const FORBIDDEN_PRESET_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
]);

const VALID_FIELD_ID_MAP: Readonly<Record<FieldId, true>> = {
  nH: true,
  T: true,
  Z: true,
  Pth: true,
  K: true,
  EM: true,
  tcool: true,
  Mach: true,
  HI: true,
  MgII: true,
  CIV: true,
  OVI: true,
  NeVIII: true,
  OVII: true,
  OVIII: true,
};
const VALID_FIELD_IDS: ReadonlySet<string> = new Set(Object.keys(VALID_FIELD_ID_MAP));

export const BUILTIN_WORKSPACE_PRESETS: readonly WorkspacePreset[] = [
  {
    id: 'spectroscopy-lab',
    name: 'Spectroscopy Lab',
    description: 'Split 3D + 16-Ion Voigt Spectra in the dark theme with isometric camera',
    builtIn: true,
    layoutMode: 'split',
    splitRatio: 0.44,
    rightTab: 'spectra',
    theme: 'dark',
    cameraPreset: 'iso',
    railCollapsed: false,
    autoOrbit: false,
    preferredScale: 'CGM',
  },
  {
    id: 'cluster-icm-xray',
    name: 'Cluster ICM / X-Ray',
    description: 'ICM galaxy cluster temperature & thermodynamic radial profiles',
    builtIn: true,
    layoutMode: 'split',
    splitRatio: 0.5,
    rightTab: 'analysis',
    theme: 'dark',
    cameraPreset: 'face-on',
    railCollapsed: false,
    autoOrbit: false,
    preferredScale: 'ICM',
    activeField: 'T',
  },
  {
    id: 'catalog-explorer',
    name: 'Catalog Explorer',
    description: 'Light-theme analysis layout with object rail and radial/phase plots',
    builtIn: true,
    layoutMode: 'split',
    splitRatio: 0.38,
    rightTab: 'analysis',
    theme: 'light',
    cameraPreset: 'iso',
    railCollapsed: false,
    autoOrbit: false,
  },
  {
    id: '3d-presentation',
    name: '3D Presentation',
    description: 'Full-bleed 3D volume stage with collapsed rail and edge-on orbit view',
    builtIn: true,
    layoutMode: '3d',
    splitRatio: 0.6,
    rightTab: 'spectra',
    theme: 'dark',
    cameraPreset: 'edge-on',
    railCollapsed: true,
    autoOrbit: true,
  },
];

function isValidLayoutMode(v: unknown): v is LayoutMode {
  return v === 'split' || v === '3d' || v === 'spectra';
}

function isValidRightTab(v: unknown): v is SpectraViewMode {
  return v === 'spectra' || v === 'analysis' || v === 'detectability';
}

function isValidCameraPreset(v: unknown): v is WorkspaceCameraPreset {
  return v === 'face-on' || v === 'edge-on' || v === 'iso' || v === 'reset';
}

function isValidFieldId(v: unknown): v is FieldId {
  return typeof v === 'string' && VALID_FIELD_IDS.has(v);
}

const BUILTIN_PRESET_IDS: ReadonlySet<string> = new Set(
  BUILTIN_WORKSPACE_PRESETS.map((p) => p.id),
);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isForbiddenPresetKey(key: string): boolean {
  return FORBIDDEN_PRESET_KEYS.has(key.toLowerCase());
}

function hasForbiddenOwnKey(obj: object): boolean {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (isForbiddenPresetKey(key)) return true;
  }
  return false;
}

function isControlCharCode(code: number): boolean {
  return (code >= 0 && code <= 0x1f) || code === 0x7f;
}

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    if (isControlCharCode(raw.charCodeAt(i))) return true;
  }
  return false;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (!isControlCharCode(raw.charCodeAt(i))) {
      out += raw[i];
    }
  }
  return out;
}

function sanitizePresetText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return stripControlChars(raw).trim().slice(0, maxLen);
}

function isSafePresetId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PRESET_ID_LEN) return false;
  if (trimmed !== raw || hasControlChars(trimmed)) return false;
  return !isForbiddenPresetKey(trimmed);
}

function clampSplitRatio(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SPLIT_RATIO;
  return Math.max(0.25, Math.min(0.75, raw));
}

function normalizeCustomPreset(
  rec: Record<string, unknown>,
  id: string,
  name: string,
): WorkspacePreset {
  const description = sanitizePresetText(
    hasOwn(rec, 'description') ? rec.description : undefined,
    MAX_PRESET_DESC_LEN,
  );
  const preset: WorkspacePreset = {
    id,
    name,
    description: description || DEFAULT_PRESET_DESCRIPTION,
    builtIn: false,
    layoutMode:
      hasOwn(rec, 'layoutMode') && isValidLayoutMode(rec.layoutMode) ? rec.layoutMode : 'split',
    splitRatio: clampSplitRatio(hasOwn(rec, 'splitRatio') ? rec.splitRatio : undefined),
    rightTab: hasOwn(rec, 'rightTab') && isValidRightTab(rec.rightTab) ? rec.rightTab : 'spectra',
    theme: hasOwn(rec, 'theme') && isValidTheme(rec.theme) ? rec.theme : 'dark',
    cameraPreset:
      hasOwn(rec, 'cameraPreset') && isValidCameraPreset(rec.cameraPreset)
        ? rec.cameraPreset
        : 'iso',
    railCollapsed: hasOwn(rec, 'railCollapsed') ? Boolean(rec.railCollapsed) : false,
  };
  if (hasOwn(rec, 'autoOrbit') && typeof rec.autoOrbit === 'boolean') {
    preset.autoOrbit = rec.autoOrbit;
  }
  if (hasOwn(rec, 'preferredScale') && isValidScale(rec.preferredScale)) {
    preset.preferredScale = rec.preferredScale;
  }
  if (hasOwn(rec, 'activeField') && isValidFieldId(rec.activeField)) {
    preset.activeField = rec.activeField;
  }
  return preset;
}

export function loadCustomWorkspacePresets(): WorkspacePreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw || raw.length > MAX_PRESETS_STORAGE_CHARS) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const byId = new Map<string, WorkspacePreset>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (hasForbiddenOwnKey(item)) continue;
      const rec = item as Record<string, unknown>;
      const rawId = hasOwn(rec, 'id') && typeof rec.id === 'string' ? rec.id.trim() : '';
      if (!isSafePresetId(rawId) || BUILTIN_PRESET_IDS.has(rawId)) continue;
      const name = sanitizePresetText(hasOwn(rec, 'name') ? rec.name : undefined, MAX_PRESET_NAME_LEN);
      if (!name) continue;
      const preset = normalizeCustomPreset(rec, rawId, name);
      if (byId.has(rawId)) byId.delete(rawId);
      byId.set(rawId, preset);
    }
    return Array.from(byId.values()).slice(-MAX_CUSTOM_PRESETS);
  } catch {
    return [];
  }
}

export function listWorkspacePresets(): WorkspacePreset[] {
  return [...BUILTIN_WORKSPACE_PRESETS, ...loadCustomWorkspacePresets()];
}

export function getWorkspacePresetById(id: string): WorkspacePreset | null {
  if (!isSafePresetId(id)) return null;
  return listWorkspacePresets().find((p) => p.id === id) ?? null;
}

export function saveCustomWorkspacePreset(
  input: Omit<WorkspacePreset, 'id' | 'builtIn'>,
): WorkspacePreset {
  const rec =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const cleanName =
    sanitizePresetText(hasOwn(rec, 'name') ? rec.name : undefined, MAX_PRESET_NAME_LEN) ||
    'Custom Workspace';
  const slug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const baseId = `custom-${slug || 'layout'}-${Date.now().toString(36).slice(-4)}`;

  const existing = loadCustomWorkspacePresets().filter(
    (p) => p.name.toLowerCase() !== cleanName.toLowerCase(),
  );
  const usedIds = new Set(existing.map((p) => p.id));
  let id = baseId;
  let suffix = 2;
  while (usedIds.has(id) || BUILTIN_PRESET_IDS.has(id) || isForbiddenPresetKey(id)) {
    id = `${baseId}-${suffix++}`;
  }
  const preset = normalizeCustomPreset(rec, id, cleanName);

  const next = [...existing.slice(-(MAX_CUSTOM_PRESETS - 1)), preset];
  try {
    localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(next));
    localStorage.setItem(ACTIVE_PRESET_STORAGE_KEY, preset.id);
  } catch {
    // ignore storage quota errors
  }
  return preset;
}

export function getActiveWorkspacePresetId(): string | null {
  try {
    const raw = localStorage.getItem(ACTIVE_PRESET_STORAGE_KEY);
    if (!isSafePresetId(raw)) return null;
    return getWorkspacePresetById(raw)?.id ?? null;
  } catch {
    return null;
  }
}

export function setActiveWorkspacePresetId(id: string | null): void {
  try {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (isSafePresetId(trimmed) && getWorkspacePresetById(trimmed) !== null) {
      localStorage.setItem(ACTIVE_PRESET_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(ACTIVE_PRESET_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
