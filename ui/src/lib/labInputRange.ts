/**
 * Marks every number field in a lab that is empty or outside its own min and max,
 * and returns a plain sentence about the first one ("Integration Steps must be 50 to 4000"), or null.
 */
export function labInputRangeError(root: ParentNode | null | undefined): string | null {
  let message: string | null = null;
  for (const input of Array.from(root?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? [])) {
    const { min, max } = input;
    const raw = input.value.trim();
    const v = Number(raw);
    const bad = !raw || !Number.isFinite(v) || (min !== '' && v < Number(min)) || (max !== '' && v > Number(max));
    if (!bad) {
      input.removeAttribute('aria-invalid');
      continue;
    }
    input.setAttribute('aria-invalid', 'true');
    const label = root?.querySelector(`label[for="${input.id}"]`)?.textContent ?? input.getAttribute('aria-label') ?? 'This value';
    message ??= `${label.replace(/\s+/g, ' ').trim()} must be ${min && max ? `${min} to ${max}` : 'a number'}`;
  }
  return message;
}
