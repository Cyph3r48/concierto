/**
 * The Maestro section of the Montage step: send this cut to the editor, watch the edits that are
 * running, and see the finished ones. A finished edit is its own render, labelled "from Maestro";
 * it never replaces the Montage render above it.
 */
import { useState } from "react";
import { Icon } from "../../components/Icon.tsx";
import { PhoneFrame } from "../../components/PhoneFrame.tsx";
import { useStudio } from "../../app/studio.tsx";
import { EditActions, EditBadge, EditBar } from "../../maestro/EditJobStatus.tsx";
import { api, describeError } from "../../lib/api.ts";
import type { ProjectDetail } from "../../lib/contract.ts";
import { ago } from "../../lib/format.ts";
import { briefOf, editRenderUrl, editResult, liveCost, useLiveBilling, useProjectEdits } from "../../lib/maestro.ts";
import { linkClick, maestroHref } from "../../lib/router.ts";
import { isActive, jobsStore, upsertJob } from "../../lib/store.ts";
import "../../styles/maestro.css";

const DEFAULT_BRIEF = "Tighten this UGC ad: keep the hook in the first second, cut dead air, caption it for sound-off viewing.";

export function FromMaestro({ d }: { d: ProjectDetail }) {
  const { notify } = useStudio();
  const key = d.summary.key;
  const edits = useProjectEdits(key);
  const [brief, setBrief] = useState(DEFAULT_BRIEF);
  const [simulate, setSimulate] = useState(true);
  const [busy, setBusy] = useState(false);
  const cost = liveCost(useLiveBilling());

  const fin = d.project.final;
  const built = Boolean(fin.raw_file);
  const stale = d.summary.steps.montage.state === "stale";
  const blocked = !built ? "Build the Montage first." : stale ? "The Montage is out of date. Build it again first." : null;
  const running = edits.filter(isActive);
  const finished = edits.filter((j) => editResult(j) !== null);

  async function send() {
    setBusy(true);
    try {
      const { job, bundle } = await api.sendToMaestro(key, { brief: brief.trim() || DEFAULT_BRIEF, simulate, ...(simulate || cost.approved_usd === null ? {} : { approved_usd: cost.approved_usd }) });
      jobsStore.update((jobs) => upsertJob(jobs, job));
      notify(`Sent to Maestro as ${bundle}. You can keep working.`, "ok");
    } catch (err) {
      notify(describeError(err));
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby="maestro-title" className="sec-gap from-maestro">
      <div className="sec-head">
        <div className="sec-title">
          <span className="tile is-accent" aria-hidden="true">
            <Icon name="baton" />
          </span>
          <h2 id="maestro-title">Maestro</h2>
          <span className="sec-meta">the deeper, agentic edit</span>
        </div>
      </div>

      <div className="box maestro-send">
        <div className="field">
          <label className="field-label" htmlFor="send-brief">
            What should Maestro do with this cut?
          </label>
          <textarea id="send-brief" className="textarea" rows={2} maxLength={2000} value={brief} onChange={(e) => setBrief(e.target.value)} disabled={Boolean(blocked)} />
        </div>
        <div className="maestro-form-row">
          <label className="maestro-check">
            <input type="checkbox" checked={simulate} onChange={(e) => setSimulate(e.target.checked)} disabled={Boolean(blocked)} />
            <span>
              Simulate
              <small className="muted">{simulate ? "Scripted model: free, offline, no key." : cost.note}</small>
            </span>
          </label>
          <button type="button" className="btn-plain" onClick={send} disabled={busy || Boolean(blocked)} title={blocked ?? "Exports the Montage as a bundle and queues an edit"}>
            <Icon name="baton" />
            {busy ? "Sending" : "Send to Maestro"}
          </button>
        </div>
        {blocked ? <p className="cap-note">{blocked}</p> : null}
      </div>

      {running.length ? (
        <ul className="jobs maestro-queue" aria-label="Edits in progress">
          {running.map((job) => (
            <li key={job.id} className="job maestro-row">
              <div className="job-head">
                <a className="maestro-brief" href={maestroHref(job.id)} onClick={linkClick(maestroHref(job.id))}>
                  {briefOf(job)}
                </a>
                <EditBadge job={job} />
              </div>
              <EditBar job={job} />
              <p className="job-line">{job.progress_label ?? "Waiting for the editor"}</p>
              <div className="job-foot">
                <a className="btn-ghost" href={maestroHref(job.id)} onClick={linkClick(maestroHref(job.id))}>
                  <Icon name="eye" />
                  Watch the crew
                </a>
                <EditActions job={job} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {finished.length ? (
        <ul className="maestro-renders" aria-label="Renders from Maestro">
          {finished.map((job) => {
            const result = editResult(job)!;
            return (
              <li key={job.id} className="maestro-render">
                <PhoneFrame label={`Render from Maestro: ${briefOf(job)}`}>
                  <video src={editRenderUrl(job)} controls playsInline preload="metadata" aria-label={`Render from Maestro: ${briefOf(job)}`} />
                </PhoneFrame>
                <div className="maestro-render-meta">
                  <span className="badge is-ok">
                    <Icon name="baton" />
                    from Maestro
                  </span>
                  <span className="num muted">
                    {result.duration_s.toFixed(1)} s{result.score != null ? ` · score ${result.score}` : ""} · {ago(job.finished_at)}
                  </span>
                  {result.escalated.length ? <span className="badge is-wait">{result.escalated.length} ticket(s) for you</span> : null}
                  <a className="btn-ghost" href={maestroHref(job.id)} onClick={linkClick(maestroHref(job.id))}>
                    Open in Maestro
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
