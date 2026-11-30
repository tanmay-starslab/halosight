/** Button label for a batch job that is submitted but not yet running, or null. */
export function queuedJobLabel(
  st: { state: string; job_id?: string | null; job_state?: string | null } | null,
): string | null {
  if (st?.state !== 'connecting' || !st.job_id) return null;
  return `Job ${st.job_id} ${st.job_state ? st.job_state.toLowerCase() : 'submitted'}`;
}
