/**
 * One source of truth for which controls apply in which state.
 *
 * Pure functions only (type imports, no store or DOM), so the rule table is unit-tested
 * directly and every surface (Settings, header, palette, shortcuts, terminal) reads the
 * same answer instead of keeping its own copy of the condition.
 */
import type { ScaleId } from '../types';
import type { WorkspaceId } from '../state/workspaceRouter';
import { scaleHasMass } from './objectFilter';
import {
  isTypedCharChord,
  shortcutKey,
  type PrimaryShortcutAction,
  type PrimaryShortcutContext,
  type ShortcutKeyLike,
} from './shortcutKeys';

export interface ControlState {
  disabled: boolean;
  /** Short reason shown in the control's data-tooltip while disabled. */
  reason: string;
}

const ENABLED: ControlState = { disabled: false, reason: '' };
const disabledBecause = (reason: string): ControlState => ({ disabled: true, reason });

// ---------------------------------------------------------------------------
// Settings > 3D & GPU Rendering
// ---------------------------------------------------------------------------

/**
 * Renderer options that the governor can honour. 'cpu' was dropped: classifyDeviceTier
 * treats it exactly like 'webgl2' (adaptiveFpsGovernor.ts, `pref === 'webgl2' || pref === 'cpu'`).
 */
export const RENDERER_OPTIONS = [
  { value: 'auto', label: 'Auto WebGPU' },
  { value: 'webgpu', label: 'WebGPU' },
  { value: 'webgl2', label: 'WebGL2' },
] as const;

/**
 * Frame caps that map to distinct governor tiers. 120 and Uncapped were dropped:
 * clampFpsCapToTier returns the device max tier (60 at most) for both, same as 60.
 */
export const FPS_CAP_OPTIONS = [
  { value: 30, label: '30 FPS' },
  { value: 60, label: '60 FPS' },
] as const;

export const POWER_SAVE_REASON = 'Power-Save Mode limits rendering to WebGL2 at 30 fps';
export const NO_WEBGPU_REASON = 'WebGPU is not available in this browser';
export const REQUIRES_TOOLTIPS_REASON = 'Requires Tooltips';

/** Settings switches and segmented groups that only matter while tooltips are on. */
export const TOOLTIP_DEPENDENT_SETTINGS = [
  'tooltipDelayMs',
  'tooltipShowShortcuts',
  'tooltipShowDetails',
  'tooltipShowPhysics',
] as const;

export interface SettingsRuleInput {
  tooltipsEnabled: boolean;
  powerSaveMode: boolean;
  hasWebGpu: boolean;
}

/**
 * Availability of each Settings control. Keys are `setting` (the whole switch or group)
 * or `setting:value` (one segmented option). Missing keys are enabled.
 */
export function settingsControlRules(s: SettingsRuleInput): Record<string, ControlState> {
  const rules: Record<string, ControlState> = {};
  const tip = s.tooltipsEnabled ? ENABLED : disabledBecause(REQUIRES_TOOLTIPS_REASON);
  for (const key of TOOLTIP_DEPENDENT_SETTINGS) rules[key] = tip;

  // classifyDeviceTier: power-save forces WebGL2 and the low-power tier (max 30 fps).
  const powerSave = s.powerSaveMode ? disabledBecause(POWER_SAVE_REASON) : null;
  rules['rendererPreference:auto'] = powerSave ?? ENABLED;
  rules['rendererPreference:webgpu'] =
    powerSave ?? (s.hasWebGpu ? ENABLED : disabledBecause(NO_WEBGPU_REASON));
  rules['fpsCap:60'] = powerSave ?? ENABLED;
  return rules;
}

/** Look up one control; `value` selects a segmented option. */
export function controlState(
  rules: Record<string, ControlState>,
  setting: string,
  value?: string,
): ControlState {
  return (value !== undefined ? rules[`${setting}:${value}`] : undefined) ?? rules[setting] ?? ENABLED;
}

/** The renderer the governor will actually use, so the highlighted button is never a disabled one. */
export function effectiveRendererPreference(pref: string, powerSaveMode: boolean): string {
  if (powerSaveMode) return 'webgl2';
  return pref === 'cpu' ? 'webgl2' : pref;
}

/** The frame cap the governor will actually apply (see clampFpsCapToTier). */
export function effectiveFpsCap(fpsCap: number, powerSaveMode: boolean): number {
  if (powerSaveMode) return 30;
  return fpsCap === 30 ? 30 : 60;
}

// ---------------------------------------------------------------------------
// Settings > Spectra & Physics: ionization table
// ---------------------------------------------------------------------------

/**
 * The one setting drives two consumers: SpectraPane picks the embedded table
 * (hm12 -> c17-fg11, fg20 -> c23-fg20, cie -> unchanged) and CloudyToolkitModal picks the
 * SED (hm12 / fg20 / cie). Model names are the registry strings in cgs-core ionization.rs.
 */
export const IONIZATION_TABLE_OPTIONS = [
  { value: 'hm12', label: 'HM12', tip: 'Spectra: CLOUDY c17.03 FG11 table. CLOUDY toolkit: HM12 background' },
  { value: 'fg20', label: 'FG20', tip: 'Spectra: CLOUDY c23.01 FG20 table. CLOUDY toolkit: FG20 background' },
  { value: 'cie', label: 'CIE', tip: 'CLOUDY toolkit only. Spectra keep the current table' },
] as const;

// ---------------------------------------------------------------------------
// Settings > Appearance: layout preset
// ---------------------------------------------------------------------------

export interface LayoutPresetLike {
  id: string;
  spectraSplitPct: number;
  uiDensity: string;
}

/** A preset is active only while both of its values still hold; otherwise none is. */
export function activeLayoutPresetId(
  presets: readonly LayoutPresetLike[],
  s: { uiDensity: string; defaultSpectraSplitPct: number },
): string {
  return (
    presets.find((p) => p.uiDensity === s.uiDensity && p.spectraSplitPct === s.defaultSpectraSplitPct)
      ?.id ?? ''
  );
}

// ---------------------------------------------------------------------------
// Settings > Scientific Backends
// ---------------------------------------------------------------------------

export interface BackendPackageLike {
  installed: boolean;
  upstream_exec?: boolean;
  pip_package: string;
}

/** 'Real Upstream' only applies when the package is installed and the toolkit can run it. */
export function backendUpstreamState(pkg: BackendPackageLike): ControlState {
  if (!pkg.installed) return disabledBecause(`Install ${pkg.pip_package} first`);
  if (pkg.upstream_exec === false) return disabledBecause('This toolkit still runs the built-in engine');
  return ENABLED;
}

/** The highlighted mode never points at a disabled button. */
export function effectiveBackendMode<M extends string>(mode: M, pkg: BackendPackageLike): M | 'preview' {
  return mode === 'upstream' && backendUpstreamState(pkg).disabled ? 'preview' : mode;
}

// ---------------------------------------------------------------------------
// Terminal drawer
// ---------------------------------------------------------------------------

export const TERMINAL_DISABLED_REASON = 'Enable the local terminal first';

export function terminalPresetState(enabled: boolean, running: boolean): ControlState {
  if (!enabled) return disabledBecause(TERMINAL_DISABLED_REASON);
  if (running) return disabledBecause('A command is running');
  return ENABLED;
}

// ---------------------------------------------------------------------------
// Scale and workspace context
// ---------------------------------------------------------------------------

/**
 * Only CGM and ICM objects have a host halo (and so an R200c); IGM and ISM boxes do not.
 * Same rule as the picker's mass filter, so it is one function.
 */
export const scaleHasHostHalo: (scale: ScaleId) => boolean = scaleHasMass;

export function noHostHaloReason(scale: ScaleId): string {
  return `No host halo in ${scale} boxes`;
}

/** Camera presets act on the 3D pane, so they apply only while it is on screen. */
export function cameraPresetsApply(workspace: WorkspaceId, effectiveLayout: string): boolean {
  return workspace === 'cgm' && effectiveLayout !== 'spectra';
}

/** Header Split View and Explorer leave 2D Maps and Studio for 3D View; their tooltip says so. */
export function headerViewTooltips(workspace: WorkspaceId): { split: string; explorer: string } {
  const leavesTab = workspace === 'fits' || workspace === 'studio';
  return {
    split: leavesTab ? 'Opens 3D View in split layout' : 'Toggle Split View (3D + Spectra)',
    explorer: leavesTab
      ? 'Opens 3D View in Explorer: full-screen 3D with short guided stories.'
      : 'Full-screen 3D view with short guided stories.',
  };
}

// ---------------------------------------------------------------------------
// Explorer mode: research shortcuts
// ---------------------------------------------------------------------------

/** Primary-modifier actions (shortcutKeys.primaryShortcutAction) that Explorer keeps. */
const EXPLORER_PRIMARY_ACTIONS: ReadonlySet<PrimaryShortcutAction> = new Set([
  'settings',
  'palette',
  'undo',
  'redo',
]);

/**
 * True for a bound Research shortcut that must not act while Explorer mode is on (labs,
 * exports, layout and workspace changes, the Ask drawer, comparison tools). Explorer-safe
 * keys (Shift+E, ?, T, Ctrl+K, Ctrl+,, undo/redo, camera 0-3, O, H, R, Space, Shift+1..4,
 * Alt+B, Esc) and unbound keys (typing, Ctrl+C/V) return false. Keys are matched with the
 * same helpers as handleGlobalShortcut; `primary` is its primaryShortcutAction result.
 */
export function isResearchOnlyShortcut(
  e: ShortcutKeyLike,
  primary: PrimaryShortcutAction | null,
  ctx: Pick<PrimaryShortcutContext, 'mac' | 'editable'>,
): boolean {
  if (primary) return !EXPLORER_PRIMARY_ACTIONS.has(primary);
  // Text fields keep every other key, as handleGlobalShortcut's isInput guard does.
  if (ctx.editable) return false;
  const k = shortcutKey(e);
  // [ ] \ typed with Option or AltGr: main.ts handles these before the Alt block.
  if ((k === '[' || k === ']' || k === '\\') && isTypedCharChord(e, ctx.mac)) return true;
  if (e.metaKey || e.ctrlKey) return false;
  if (e.altKey) {
    if (e.shiftKey) return /^Digit[1-4]$/.test(e.code);
    if (k === 'b' || e.code === 'KeyB') return false;
    // match by key or code, as handleGlobalShortcut does
    return (
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      /^Digit[0-3]$/.test(e.code) ||
      /^[0-3]$/.test(e.key) ||
      e.code === 'KeyS' ||
      k === 's'
    );
  }
  if (e.shiftKey) return k === 'b';
  return (
    ['a', 'e', 'b', 'p', 'f', 'v', 'l'].includes(k) || e.key === 'ArrowLeft' || e.key === 'ArrowRight'
  );
}
