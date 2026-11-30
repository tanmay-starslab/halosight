/** Scheduler states (Slurm, PBS, LSF) where the job already has a node and cgs-server is starting. */
const STARTING_STATES = new Set(['RUNNING', 'CONFIGURING', 'COMPLETING', 'R', 'RUN', 'B']);

/** Button label for a batch job that is submitted but not yet running, or null. */
export function queuedJobLabel(
  st: { state: string; job_id?: string | null; job_state?: string | null } | null,
): string | null {
  if (st?.state !== 'connecting' || !st.job_id) return null;
  const js = st.job_state?.toUpperCase();
  return `Job ${st.job_id} ${!js ? 'submitted' : STARTING_STATES.has(js) ? 'starting' : 'queued'}`;
}
