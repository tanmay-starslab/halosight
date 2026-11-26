import type { FieldId, LayoutMode, ScaleId, SpectraViewMode, ThemeMode } from '../types';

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

export const BUILTIN_WORKSPACE_PRESETS: readonly WorkspacePreset[] = [
  {
    id: 'spectroscopy-lab',
    name: 'Spectroscopy Lab',
    description: 'Split 3D + 16-Ion Voigt Spectra in Dark Obsidian with isometric camera',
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
    description: 'Light Alabaster analysis layout with object rail and radial/phase plots',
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

function isValidTheme(v: unknown): v is ThemeMode {
  return v === 'dark' || v === 'light';
}

function isValidCameraPreset(v: unknown): v is WorkspaceCameraPreset {
  return v === 'face-on' || v === 'edge-on' || v === 'iso' || v === 'reset';
}

export function loadCustomWorkspacePresets(): WorkspacePreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: WorkspacePreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : '';
      if (!id || !name) continue;
      out.push({
        id,
        name,
        description:
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim()
            : 'Saved custom workstation layout',
        builtIn: false,
        layoutMode: isValidLayoutMode(rec.layoutMode) ? rec.layoutMode : 'split',
        splitRatio:
          typeof rec.splitRatio === 'number' && Number.isFinite(rec.splitRatio)
            ? Math.max(0.25, Math.min(0.75, rec.splitRatio))
            : 0.48,
        rightTab: isValidRightTab(rec.rightTab) ? rec.rightTab : 'spectra',
        theme: isValidTheme(rec.theme) ? rec.theme : 'dark',
        cameraPreset: isValidCameraPreset(rec.cameraPreset) ? rec.cameraPreset : 'iso',
        railCollapsed: Boolean(rec.railCollapsed),
        autoOrbit: typeof rec.autoOrbit === 'boolean' ? rec.autoOrbit : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function listWorkspacePresets(): WorkspacePreset[] {
  return [...BUILTIN_WORKSPACE_PRESETS, ...loadCustomWorkspacePresets()];
}

export function getWorkspacePresetById(id: string): WorkspacePreset | null {
  return listWorkspacePresets().find((p) => p.id === id) ?? null;
}

export function saveCustomWorkspacePreset(
  input: Omit<WorkspacePreset, 'id' | 'builtIn'>,
): WorkspacePreset {
  const cleanName = input.name.trim() || 'Custom Workspace';
  const slug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const id = `custom-${slug || 'layout'}-${Date.now().toString(36).slice(-4)}`;
  const preset: WorkspacePreset = {
    ...input,
    id,
    name: cleanName,
    builtIn: false,
    splitRatio: Math.max(0.25, Math.min(0.75, Number.isFinite(input.splitRatio) ? input.splitRatio : 0.48)),
  };

  const existing = loadCustomWorkspacePresets().filter(
    (p) => p.name.toLowerCase() !== cleanName.toLowerCase(),
  );
  const next = [...existing.slice(-7), preset];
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
    return localStorage.getItem(ACTIVE_PRESET_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setActiveWorkspacePresetId(id: string | null): void {
  try {
    if (id) {
      localStorage.setItem(ACTIVE_PRESET_STORAGE_KEY, id);
    } else {
      localStorage.removeItem(ACTIVE_PRESET_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
