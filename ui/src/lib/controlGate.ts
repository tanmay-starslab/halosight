/**
 * Host side of the 3D View control rules. The rule table lives in portals/shared/js/view3d_rules.js; the unified3d page
 * evaluates it against the live viewer and posts `cgs:view3d-rules` ({rules, view}). Host surfaces (Render Studio, the
 * camera rail, the Explorer bar) only apply the result through gateControl, so they never disagree with the drawer.
 */
import type { LayerState, UiMode } from '../types';
import { VALID_DUST_LAWS } from './mainLifecycleGuards';

/** Control key -> reason it does not apply in the current state (its tooltip), or null when it applies. */
export type View3dRules = Record<string, string | null>;

/** Legend metadata for a 3D viewer field or explorer layer, reported by the unified3d iframe. */
export interface ExplorerLayerLegend {
  species: string;
  mode?: string;
  cmap: string;
  lo: number;
  hi: number;
  isLog: boolean;
  units: string;
  signed?: boolean;
  words?: [string, string] | null;
}

/** The drawer state Render Studio mirrors so its full-state emits never overwrite the drawer. */
export interface View3dView {
  scale?: string;
  projection?: 'persp' | 'ortho';
  fov?: number | null;
  /** The object's manifest has star particles; null while it loads. */
  starsAvailable?: boolean | null;
  starsOn?: boolean;
  dustOn?: boolean;
  dustLaw?: string | null;
  cmap?: string | null;
  opacity?: number | null;
  orbitSpeed?: number;
  orbitOn?: boolean;
  mode?: string;
  legend?: ExplorerLayerLegend | null;
  explorerLegends?: Record<string, ExplorerLayerLegend | null>;
}

export interface View3dRulesMessage {
  rules: View3dRules;
  view: View3dView;
}

/** Window event Viewport3D dispatches for every `cgs:view3d-rules` message (detail: View3dRulesMessage). */
export const VIEW3D_RULES_EVENT = 'cgs:view3d-rules';

let latest: View3dRulesMessage | null = null;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOwnReason(rules: View3dRules | null | undefined, key: string): string | null {
  if (!isPlainRecord(rules) || !Object.hasOwn(rules, key)) return null;
  const raw = rules[key];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null;
}

/** Record the latest rules and broadcast them (Viewport3D calls this for each `cgs:view3d-rules` message). */
export function publishView3dRules(msg: View3dRulesMessage): void {
  if (!isPlainRecord(msg)) return;
  const safeMsg: View3dRulesMessage =
    isPlainRecord(msg.rules) && isPlainRecord(msg.view)
      ? msg
      : {
          rules: isPlainRecord(msg.rules) ? (msg.rules as View3dRules) : {},
          view: isPlainRecord(msg.view) ? (msg.view as View3dView) : {},
        };
  latest = safeMsg;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent<View3dRulesMessage>(VIEW3D_RULES_EVENT, { detail: safeMsg }));
  }
}

/** The latest published rules, for surfaces built after the iframe evaluated them. */
export function latestView3dRules(): View3dRulesMessage | null {
  return latest;
}

/** Why the header Stars and Dust menu toggles do not apply (null = they do), from the latest rules. */
export function starToggleReasons(rules: View3dRules | null | undefined): { stars: string | null; dust: string | null } {
  const stars = readOwnReason(rules, 'starsToggle');
  return { stars, dust: stars ?? readOwnReason(rules, 'starDependents') };
}

/**
 * Store patch that makes store.layers match the star layer the viewer reports (the drawer or Render Studio may have
 * changed it), or null. Only when the object has stars: on a star-less or still-loading object the viewer forces stars
 * off, and copying that would erase the user's choice for the next object. Explorer layers force stars on, so not there.
 */
export function starLayerBackSync(
  view: View3dView,
  layers: Pick<LayerState, 'stars' | 'dust' | 'dustLaw'>,
  uiMode: UiMode,
): Partial<Pick<LayerState, 'stars' | 'dust' | 'dustLaw'>> | null {
  if (uiMode !== 'research' || !isPlainRecord(view) || !isPlainRecord(layers)) return null;
  if (!Object.hasOwn(view, 'starsAvailable') || view.starsAvailable !== true) return null;
  const patch: Partial<Pick<LayerState, 'stars' | 'dust' | 'dustLaw'>> = {};
  if (Object.hasOwn(view, 'starsOn') && typeof view.starsOn === 'boolean' && view.starsOn !== layers.stars) {
    patch.stars = view.starsOn;
  }
  if (Object.hasOwn(view, 'dustOn') && typeof view.dustOn === 'boolean' && view.dustOn !== layers.dust) {
    patch.dust = view.dustOn;
  }
  if (
    Object.hasOwn(view, 'dustLaw') &&
    typeof view.dustLaw === 'string' &&
    VALID_DUST_LAWS.has(view.dustLaw) &&
    view.dustLaw !== layers.dustLaw
  ) {
    patch.dustLaw = view.dustLaw as LayerState['dustLaw'];
  }
  return Object.keys(patch).length ? patch : null;
}

/** Same contract as gateControl in view3d_rules.js: disable with the reason as tooltip, or restore the element's own state. */
export function gateControl(el: HTMLElement | null, reason: string | null | undefined): void {
  if (
    !el ||
    !el.dataset ||
    typeof el.hasAttribute !== 'function' ||
    typeof el.getAttribute !== 'function' ||
    typeof el.setAttribute !== 'function' ||
    typeof el.removeAttribute !== 'function'
  ) {
    return;
  }
  const ctl = el as HTMLElement & { disabled?: boolean };
  // unifiedTooltip reads data-tip-title/data-tip ahead of data-tooltip and shows data-tip bodies only when Settings
  // asks for details, so a titled control takes the reason as its title.
  const titled = el.hasAttribute('data-tip') || el.hasAttribute('data-tip-title');
  const attr = titled ? 'data-tip-title' : 'data-tooltip';
  const gated = el.dataset.ruleOff !== undefined;
  const safeReason = typeof reason === 'string' && reason.trim().length > 0 ? reason : null;
  if (safeReason) {
    if (!gated) {
      el.dataset.ruleOff = ctl.disabled ? '1' : '0';
      el.dataset.ruleTip = el.getAttribute(attr) ?? '';
      el.dataset.ruleTipAttr = attr;
    }
    const targetAttr = el.dataset.ruleTipAttr || attr;
    if (!ctl.disabled) ctl.disabled = true;
    if (el.getAttribute(targetAttr) !== safeReason) el.setAttribute(targetAttr, safeReason);
  } else if (gated) {
    const restoreAttr = el.dataset.ruleTipAttr || attr;
    ctl.disabled = el.dataset.ruleOff === '1';
    if (el.dataset.ruleTip) el.setAttribute(restoreAttr, el.dataset.ruleTip);
    else el.removeAttribute(restoreAttr);
    delete el.dataset.ruleOff;
    delete el.dataset.ruleTip;
    delete el.dataset.ruleTipAttr;
  }
}

/** Gate every element under `root` matched by the selectors listed for each rule key. */
export function applyRuleTargets(root: ParentNode, targets: Record<string, readonly string[]>, rules: View3dRules): void {
  if (!root || typeof root.querySelectorAll !== 'function' || !isPlainRecord(targets)) return;
  for (const [key, sels] of Object.entries(targets)) {
    if (!Array.isArray(sels)) continue;
    const reason = readOwnReason(rules, key);
    for (const sel of sels) {
      if (typeof sel !== 'string' || !sel.trim()) continue;
      let matched: NodeListOf<HTMLElement>;
      try {
        matched = root.querySelectorAll<HTMLElement>(sel);
      } catch {
        continue;
      }
      matched.forEach((el) => gateControl(el, reason));
    }
  }
}
