/** Speech recognition: Maestro transcribes footage on this computer, and edits run offline, so the model is downloaded here once. */
import { useEffect, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import { JOB_KIND_SPEECH_FETCH, type SpeechStatus } from "../lib/contract.ts";
import { speechFetchFor } from "../lib/settings.ts";
import { isActive, jobsStore, upsertJob, useStore } from "../lib/store.ts";

export function SpeechSettings() {
  const jobs = useStore(jobsStore);
  const job = speechFetchFor(jobs);
  const busy = job !== null && isActive(job);
  const [status, setStatus] = useState<SpeechStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Asked again whenever a download ends, so the card turns to "ready" by itself.
  useEffect(() => {
    if (busy) return;
    let live = true;
    api.speechStatus().then(
      (s) => live && setStatus(s),
      (err) => live && setError(describeError(err)),
    );
    return () => {
      live = false;
    };
  }, [busy, job?.state]);

  async function download() {
    setError(null);
    try {
      const { job: queued } = await api.enqueueJob({ kind: JOB_KIND_SPEECH_FETCH, input: {} });
      jobsStore.update((all) => upsertJob(all, queued));
    } catch (err) {
      setError(describeError(err));
    }
  }

  return (
    <section aria-labelledby="speech-title" className="sec-gap">
      <div className="sec-head">
        <div className="sec-title">
          <h2 id="speech-title">Speech recognition</h2>
          <span className="sec-meta">{status ? `Whisper "${status.model}"` : ""}</span>
        </div>
      </div>
      <p className="llm-note">Maestro writes a transcript of footage you import by listening to it on this computer. Edits never go online, so the speech model is downloaded here, once (a few hundred megabytes).</p>
      <div className={`llm-speech ${status?.ready ? "is-ok" : ""}`} role="status">
        {busy ? (
          <p className="llm-note-inline">Downloading. This is the one time speech recognition goes online.</p>
        ) : status?.ready ? (
          <p className="llm-note-inline is-ok">
            <Icon name="check" /> Ready. Footage can be transcribed offline.
          </p>
        ) : status ? (
          <p className="llm-note-inline">{status.detail}</p>
        ) : (
          <p className="llm-note">Checking.</p>
        )}
        {busy ? (
          <div className="llm-pull">
            <div className="job-bar" role="progressbar" aria-label="Downloading speech recognition" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
              <span style={{ width: `${Math.round(job.progress * 100)}%` }} />
            </div>
            <span className="job-line">{job.progress_label ?? "Waiting to start"}</span>
            <button type="button" className="btn-ghost" onClick={() => void api.cancelJob(job.id).then((r) => jobsStore.update((all) => upsertJob(all, r.job)))}>
              Cancel
            </button>
          </div>
        ) : status?.ready ? null : (
          <button type="button" className="btn-plain" onClick={() => void download()}>
            <Icon name="download" />
            {job?.state === "failed" ? "Try again" : "Download speech recognition"}
          </button>
        )}
        {!busy && job?.state === "failed" ? (
          <p className="cap-note" role="alert">
            {job.error}
          </p>
        ) : null}
        {error ? (
          <p className="cap-note" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
