import { CrewArt } from "../components/CrewArt.tsx";
/** The Maestro tab: `/maestro` is the edit queue and the new-edit form, `/maestro/<jobId>` is one edit. */
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Empty, PageHead } from "../components/bits.tsx";
import { Icon } from "../components/Icon.tsx";
import { api } from "../lib/api.ts";
import { type Job } from "../lib/contract.ts";
import { ago } from "../lib/format.ts";
import { briefOf, editResult, findResult, isFindJob, editRenderUrl, endingOf, sourceOf, useMaestroJobs, useScene } from "../lib/maestro.ts";
import { hrefFor, linkClick, maestroHref } from "../lib/router.ts";
import { isActive, jobsStore, upsertJob, useStore } from "../lib/store.ts";
import { Fold } from "../components/bits.tsx";
import { PhoneFrame } from "../components/PhoneFrame.tsx";
import { EditActions, EditBadge, EditBar } from "./EditJobStatus.tsx";
import { FindClipsPage } from "./FindClipsPage.tsx";
import { NewEditForm } from "./NewEditForm.tsx";
import { ProviderStatus } from "./ProviderStatus.tsx";
import "../styles/maestro.css";

const CrewStage = lazy(() => import("./CrewStage.tsx"));

function QueueRow({ job }: { job: Job }) {
  const result = editResult(job);
  const found = findResult(job)?.moments.length;
  const href = maestroHref(job.id);
  return (
    <li className={`job maestro-row is-${job.state}`}>
      <div className="job-head">
        <a className="maestro-brief" href={href} onClick={linkClick(href)}>
          {briefOf(job)}
        </a>
        <EditBadge job={job} />
        {result?.score != null ? <span className="job-price num">Score {result.score}</span> : null}
        {found !== undefined ? <span className="job-price num">{found} moments</span> : null}
      </div>
      {isActive(job) ? <EditBar job={job} /> : null}
      <p className="job-line">{job.error ?? result?.finished_early ?? job.progress_label ?? (job.state === "queued" ? "Waiting for the editor" : "")}</p>
      <div className="job-foot">
        <span className="job-meta num">
          {sourceOf(job)} · {job.input.simulate !== false ? "simulated" : "live"} · {ago(job.finished_at ?? job.started_at ?? job.created_at)}
        </span>
        <EditActions job={job} />
      </div>
    </li>
  );
}

function Queue() {
  const edits = useMaestroJobs();
  const live = edits.filter(isActive);
  const settled = edits.filter((j) => !isActive(j));
  return (
    <>
      <header className="ensemble maestro-intro">
        <div>
          <span className="eyebrow">Editing room</span>
          <h1>Maestro</h1>
          <p>Bring your own footage or send a cut from Montage. Follow the crew from the first trim to the final review.</p>
        </div>
        <CrewArt />
      </header>
      <div className="edit-workspace">
      <section aria-labelledby="new-edit-title">
        <div className="sec-head">
          <div className="sec-title">
            <h2 id="new-edit-title">New edit</h2>
            <span className="sec-meta">from your own video</span>
          </div>
        </div>
        <NewEditForm />
      </section>
      <aside aria-label="Live models"><ProviderStatus /></aside>
      </div>
      <section aria-labelledby="queue-title" className="sec-gap">
        <div className="sec-head">
          <div className="sec-title">
            <h2 id="queue-title">Edit queue</h2>
            <span className="sec-meta num">{live.length ? `${live.length} in progress` : `${edits.length} total`}</span>
          </div>
        </div>
        {edits.length ? (
          <ul className="jobs maestro-queue" aria-label="Edit jobs">
            {[...live, ...settled].map((job) => (
              <QueueRow key={job.id} job={job} />
            ))}
          </ul>
        ) : (
          <Empty icon="baton" title="No edits yet">
            <p>Open a project's Montage and press Send to Maestro, or start one with your own footage.</p>
          </Empty>
        )}
      </section>
    </>
  );
}

/** The job from the store, or fetched once when the page was opened by link before the list loaded. */
function useJob(id: string): { job: Job | null; missing: boolean } {
  const jobs = useStore(jobsStore);
  const found = jobs.find((j) => j.id === id) ?? null;
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (found) return;
    let live = true;
    api.job(id).then(
      ({ job }) => live && jobsStore.update((list) => upsertJob(list, job)),
      () => live && setMissing(true),
    );
    return () => {
      live = false;
    };
  }, [id, found]);
  return { job: found, missing };
}

function JobPage({ id }: { id: string }) {
  const { job, missing } = useJob(id);
  if (!job) {
    return missing ? (
      <Empty title={`No edit called “${id}”`}>
        <p>
          It may belong to another Concierto's database. <a href="/maestro" onClick={linkClick("/maestro")}>Back to the queue</a>.
        </p>
      </Empty>
    ) : (
      <div className="page-skel" aria-hidden="true">
        <span className="skeleton" />
      </div>
    );
  }
  return isFindJob(job) ? <FindClipsPage job={job} /> : <EditPage job={job} />;
}

function EditPage({ job }: { job: Job }) {
  const feed = useScene(job.id);
  // The scene's own stream ends the job when it can. This covers the rest (a killed editor, a job that never ran), and what the job page shows on reopening.
  const ending = useMemo(() => endingOf(job, feed.events), [job, feed.events]);
  const result = editResult(job);
  return (
    <>
      <PageHead icon="baton" title={briefOf(job)} lead={`${sourceOf(job)} · ${job.input.simulate === false ? "live model" : "simulated"}`}>
        <a className="btn-ghost" href="/maestro" onClick={linkClick("/maestro")}>
          <Icon name="left" />
          Queue
        </a>
      </PageHead>

      <div className="maestro-status">
        <EditBadge job={job} />
        <div className="maestro-status-bar">
          <EditBar job={job} />
          <p className="job-line">{job.error ?? job.progress_label ?? (job.state === "queued" ? "Waiting for the editor" : "")}</p>
        </div>
        <EditActions job={job} />
      </div>

      {result?.finished_early ? (
        <p className="cap-note maestro-early" role="status">
          <b>Finished early.</b> {result.finished_early}
        </p>
      ) : null}

      <div className="sec-head room-help">
        <h2>Editing room</h2>
        <span className="sec-meta">Hover for a task · Click to follow · Esc to reset</span>
      </div>
      <div className="maestro-stage">
        <Suspense fallback={<div className="crew-stage crew-loading skeleton" aria-hidden="true" />}>
          <CrewStage events={feed.events} ending={ending} />
        </Suspense>
      </div>

      {result ? (
        <section aria-labelledby="result-title" className="sec-gap maestro-result">
          <div className="sec-head">
            <div className="sec-title">
              <h2 id="result-title">The edit</h2>
              <span className="sec-meta num">
                {result.duration_s.toFixed(1)} s · revision {result.revision}
              </span>
            </div>
          </div>
          <div className="maestro-result-grid">
            <div className="maestro-phone">
              <PhoneFrame label="Maestro's edit">
                <video src={editRenderUrl(job)} controls playsInline preload="metadata" aria-label="Maestro's edit" />
              </PhoneFrame>
            </div>
            <div className="box maestro-notes">
              <dl className="kv">
                <div>
                  <dt>Critic's score</dt>
                  <dd className="num">{result.score ?? "Not reviewed"}</dd>
                </div>
                <div>
                  <dt>Tickets</dt>
                  <dd className="num">{result.tickets.length ? `${result.tickets.filter((t) => t.status === "fixed").length} fixed of ${result.tickets.length}` : "none raised"}</dd>
                </div>
                {result.finished_early ? (
                  <div>
                    <dt>Finished early</dt>
                    <dd>{result.finished_early}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Events</dt>
                  <dd className="num">{result.events}</dd>
                </div>
              </dl>
              {result.escalated.length ? (
                <div className="maestro-escalated">
                  <p className="empty-title">{result.escalated.length === 1 ? "A ticket is waiting for you" : `${result.escalated.length} tickets are waiting for you`}</p>
                  <ul>
                    {result.escalated.map((t) => (
                      <li key={t.id}>
                        <b>{t.rubricRef}</b> for the {t.agent}: {t.note}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {job.project_key ? (
                <a className="btn-plain" href={hrefFor({ key: job.project_key, step: "montage" })} onClick={linkClick(hrefFor({ key: job.project_key, step: "montage" }))}>
                  <Icon name="film" />
                  Back to the project's Montage
                </a>
              ) : null}
              {result.unsupported.length ? (
                <Fold summary="Not carried" aside={<span className="muted">{result.unsupported.length}</span>}>
                  <ul className="maestro-unsupported">
                    {result.unsupported.map((u) => (
                      <li key={u}>{u}</li>
                    ))}
                  </ul>
                </Fold>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}

export default function MaestroPage({ job }: { job: string | null }) {
  return job ? <JobPage key={job} id={job} /> : <Queue />;
}
