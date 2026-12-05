/**
 * Host side of the 3D View control rules. The rule table lives in portals/shared/js/view3d_rules.js; the unified3d page
 * evaluates it against the live viewer and posts `cgs:view3d-rules` ({rules, view}). Host surfaces (Render Studio, the
 * camera rail, the Explorer bar) only apply the result through gateControl, so they never disagree with the drawer.
 */

/** Control key -> reason it does not apply in the current state (its tooltip), or null when it applies. */
export type View3dRules = Record<string, string | null>;

/** The drawer state Render Studio mirrors so its full-state emits never overwrite the drawer. */
export interface View3dView {
  scale?: string;
  projection?: 'persp' | 'ortho';
  fov?: number | null;
  starsOn?: boolean;
  dustOn?: boolean;
  dustLaw?: string | null;
  cmap?: string | null;
  opacity?: number | null;
  orbitSpeed?: number;
  orbitOn?: boolean;
  mode?: string;
}

export interface View3dRulesMessage {
  rules: View3dRules;
  view: View3dView;
}

/** Window event Viewport3D dispatches for every `cgs:view3d-rules` message (detail: View3dRulesMessage). */
export const VIEW3D_RULES_EVENT = 'cgs:view3d-rules';

let latest: View3dRulesMessage | null = null;

/** Record the latest rules and broadcast them (Viewport3D calls this for each `cgs:view3d-rules` message). */
export function publishView3dRules(msg: View3dRulesMessage): void {
  latest = msg;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<View3dRulesMessage>(VIEW3D_RULES_EVENT, { detail: msg }));
}

/** The latest published rules, for surfaces built after the iframe evaluated them. */
export function latestView3dRules(): View3dRulesMessage | null {
  return latest;
}

/** Same contract as gateControl in view3d_rules.js: disable with the reason as tooltip, or restore the element's own state. */
export function gateControl(el: HTMLElement | null, reason: string | null | undefined): void {
  if (!el) return;
  const ctl = el as HTMLElement & { disabled?: boolean };
  // unifiedTooltip reads data-tip-title/data-tip ahead of data-tooltip and shows data-tip bodies only when Settings
  // asks for details, so a titled control takes the reason as its title.
  const titled = el.hasAttribute('data-tip') || el.hasAttribute('data-tip-title');
  const attr = titled ? 'data-tip-title' : 'data-tooltip';
  const gated = el.dataset.ruleOff !== undefined;
  if (reason) {
    if (!gated) {
      el.dataset.ruleOff = ctl.disabled ? '1' : '0';
      el.dataset.ruleTip = el.getAttribute(attr) ?? '';
    }
    if (!ctl.disabled) ctl.disabled = true;
    if (el.getAttribute(attr) !== reason) el.setAttribute(attr, reason);
  } else if (gated) {
    ctl.disabled = el.dataset.ruleOff === '1';
    if (el.dataset.ruleTip) el.setAttribute(attr, el.dataset.ruleTip);
    else el.removeAttribute(attr);
    delete el.dataset.ruleOff;
    delete el.dataset.ruleTip;
  }
}

/** Gate every element under `root` matched by the selectors listed for each rule key. */
export function applyRuleTargets(root: ParentNode, targets: Record<string, readonly string[]>, rules: View3dRules): void {
  for (const [key, sels] of Object.entries(targets)) {
    for (const sel of sels) root.querySelectorAll<HTMLElement>(sel).forEach((el) => gateControl(el, rules[key]));
  }
}
