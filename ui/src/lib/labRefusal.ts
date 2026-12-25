/**
 * A lab whose request was refused shows the reason in place of its results: the figures of the source before it must
 * not stay on screen under the name of the refused one. `null` shows the results again.
 */
export function setLabRefusal(root: ParentNode | null | undefined, panes: string, reason: string | null): void {
  const els = [...(root?.querySelectorAll<HTMLElement>(panes) ?? [])];
  for (const el of els) {
    el.classList.toggle('lab-refused', reason !== null);
    delete el.dataset.refused;
  }
  const last = els.at(-1);
  if (last && reason !== null) last.dataset.refused = reason;
}
