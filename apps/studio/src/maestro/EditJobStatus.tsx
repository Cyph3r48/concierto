/** One edit job's state in a line: the badge, the bar, what it is doing, and cancel or retry. Shared by the queue, the job page and Montage. */
import { useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import type { Job, JobState } from "../lib/contract.ts";
import { isFindJob } from "../lib/maestro.ts";
import { isActive, jobsStore, upsertJob } from "../lib/store.ts";
import { useStudio } from "../app/studio.tsx";

export const EDIT_STATE_LABEL: Record<JobState, string> = { queued: "Queued", running: "Editing", succeeded: "Done", failed: "Failed", canceled: "Canceled" };

export function EditBadge({ job }: { job: Job }) {
  return (
    <span className={`badge${job.state === "succeeded" ? " is-ok" : job.state === "running" ? " is-wait" : ""}`}>
      {job.state === "succeeded" ? <Icon name="check" /> : job.state === "running" ? <Icon name="clock" className="spin-slow" /> : null}
      {job.state === "running" && isFindJob(job) ? "Searching" : EDIT_STATE_LABEL[job.state]}
    </span>
  );
}

export function EditBar({ job }: { job: Job }) {
  const pct = Math.round(job.progress * 100);
  return (
    <div className="job-bar" role="progressbar" aria-label="Edit progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Cancel while it runs, Retry when it stopped and a retry can help. */
export function EditActions({ job }: { job: Job }) {
  const { notify } = useStudio();
  const [busy, setBusy] = useState(false);
  const act = async (run: () => Promise<{ job: Job }>) => {
    setBusy(true);
    try {
      const { job: next } = await run();
      jobsStore.update((jobs) => upsertJob(jobs, next));
    } catch (err) {
      notify(describeError(err));
    }
    setBusy(false);
  };
  if (isActive(job))
    return (
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => act(() => api.cancelJob(job.id))}>
        <Icon name="x" />
        Cancel
      </button>
    );
  if (job.state === "canceled" || (job.state === "failed" && job.retryable))
    return (
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => act(() => api.retryJob(job.id))}>
        <Icon name="restart" />
        Retry
      </button>
    );
  return null;
}
