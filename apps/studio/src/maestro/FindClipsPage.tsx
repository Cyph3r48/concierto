/** What a search for clips found: watch each moment, tick the good ones, and have the crew make them all. */
import { useRef, useState } from "react";
import { Empty, PageHead } from "../components/bits.tsx";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import { type ClipMoment, isClipLength, type Job, JOB_KIND_EDIT_RUN } from "../lib/contract.ts";
import { briefOf, clipBrief, clipOf, editResult, findResult, LENGTH_LABEL, lengthMiss, liveCost, useMaestroJobs, useLiveBilling, youtubeUrl } from "../lib/maestro.ts";
import { linkClick, maestroHref } from "../lib/router.ts";
import { isActive, jobsStore, upsertJob } from "../lib/store.ts";
import { EditActions, EditBadge, EditBar } from "./EditJobStatus.tsx";

const clock = (s: number) => {
  const t = Math.floor(s);
  const mm = String(Math.floor(t / 60) % 60).padStart(t >= 3600 ? 2 : 1, "0");
  return `${t >= 3600 ? `${Math.floor(t / 3600)}:` : ""}${mm}:${String(t % 60).padStart(2, "0")}`;
};

function Moments({ job, moments }: { job: Job; moments: ClipMoment[] }) {
  const edits = useMaestroJobs();
  const cost = liveCost(useLiveBilling());
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState<ClipMoment | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<ClipMoment>>(new Set());
  const [simulate, setSimulate] = useState(job.input.simulate !== false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const play = (m: ClipMoment) => {
    setPlaying(m);
    if (!video.current) return;
    video.current.currentTime = m.start;
    void video.current.play().catch(() => undefined);
  };
  const toggle = (m: ClipMoment) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(m)) next.add(m);
      return next;
    });
  const total = simulate || cost.approved_usd === null ? null : cost.approved_usd * picked.size;

  async function make() {
    setBusy(true);
    setError(null);
    // One by one, in the order shown. What was queued is unticked, so a second press after a failure only sends the rest.
    try {
      for (const m of moments.filter((x) => picked.has(x))) {
        const { job: queued } = await api.enqueueJob({
          kind: JOB_KIND_EDIT_RUN,
          input: { title: m.title, brief: clipBrief(m), pack: "ugc-vertical", footage: job.input.footage, range: [m.start, m.end], ...(isClipLength(job.input.length) ? { length: job.input.length } : {}), simulate, ...(simulate || cost.approved_usd === null ? {} : { approved_usd: cost.approved_usd }) },
        });
        jobsStore.update((jobs) => upsertJob(jobs, queued));
        toggle(m);
      }
    } catch (err) {
      setError(describeError(err));
    }
    setBusy(false);
  }

  return (
    <>
      <div className="find-grid">
        <ul className="find-list" aria-label="Moments found">
          {moments.map((m, i) => {
            const clip = clipOf(edits, job.input.footage, m);
            const seconds = clip ? editResult(clip)?.duration_s : undefined;
            const miss = clip && seconds !== undefined ? lengthMiss(clip.input.length, seconds) : null;
            return (
              <li key={m.start} className={`find-moment${playing === m ? " is-playing" : ""}`}>
                <input id={`find-${i}`} type="checkbox" checked={picked.has(m)} disabled={busy || (clip && isActive(clip))} onChange={() => toggle(m)} />
                <div>
                  <h3>
                    <label htmlFor={`find-${i}`}>{m.title}</label>
                  </h3>
                  <span className="muted num">
                    {clock(m.start)} to {clock(m.end)} · {Math.round(m.end - m.start)} s · score {m.score}
                  </span>
                  <p>“{m.hook}”</p>
                  <p className="muted">{m.why}</p>
                </div>
                <div className="find-side">
                  <button type="button" className="btn-ghost" onClick={() => play(m)} aria-label={`Watch ${m.title}`}>
                    <Icon name="play" />
                    Watch
                  </button>
                  {clip ? (
                    <a href={maestroHref(clip.id)} onClick={linkClick(maestroHref(clip.id))} aria-label={`Open the clip ${m.title}`}>
                      <EditBadge job={clip} />
                    </a>
                  ) : null}
                  {seconds !== undefined ? (
                    <span className="muted num">
                      {Math.round(seconds)} s{miss ? `, ${miss} than asked` : ""}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="find-player">
          <video
            ref={video}
            src={`/api/maestro/footage/${encodeURIComponent(String(job.input.footage))}`}
            controls
            playsInline
            preload="metadata"
            aria-label="The long video"
            onTimeUpdate={(e) => {
              if (playing && e.currentTarget.currentTime >= playing.end) {
                e.currentTarget.pause();
                setPlaying(null);
              }
            }}
          />
          <span className="muted">{playing ? playing.title : "Press Watch to play just that moment."}</span>
        </div>
      </div>
      <div className="find-bar">
        <button type="button" className="btn-plain is-primary" disabled={busy || !picked.size} onClick={make}>
          <Icon name="wand" />
          {busy ? "Sending" : `Make ${picked.size || ""} ${picked.size === 1 ? "clip" : "clips"}${total ? ` · up to $${total.toFixed(2)}` : ""}`.replace("  ", " ")}
        </button>
        <label className="maestro-check">
          <input type="checkbox" checked={simulate} onChange={(e) => setSimulate(e.target.checked)} />
          <span>
            Simulate
            <small className="muted">{simulate ? "Scripted model: free, offline, no key." : cost.note}</small>
          </span>
        </label>
        <span className="muted">Clips are made one after another. Each has captions and follows whoever is speaking.</span>
      </div>
      {error ? (
        <p className="cap-note" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function FindClipsPage({ job }: { job: Job }) {
  const result = findResult(job);
  return (
    <>
      <PageHead icon="baton" title={briefOf(job)} lead={`Find clips · ${job.input.simulate === false ? "live model" : "simulated"}${isClipLength(job.input.length) ? ` · ${LENGTH_LABEL[job.input.length]}` : ""}`}>
        {typeof job.input.youtube === "string" ? (
          <a className="btn-ghost" href={youtubeUrl(job.input.youtube)} target="_blank" rel="noopener noreferrer">
            <Icon name="external" />
            On YouTube
          </a>
        ) : null}
        <a className="btn-ghost" href="/maestro" onClick={linkClick("/maestro")}>
          <Icon name="left" />
          Queue
        </a>
      </PageHead>
      {result ? null : (
        <div className="maestro-status">
          <EditBadge job={job} />
          <div className="maestro-status-bar">
            <EditBar job={job} />
            <p className="job-line">{job.error ?? job.progress_label ?? (job.state === "queued" ? "Waiting for the editor" : "")}</p>
          </div>
          <EditActions job={job} />
        </div>
      )}
      {result ? (
        result.moments.length ? (
          <Moments job={job} moments={result.moments} />
        ) : (
          <Empty icon="baton" title="No moment stands on its own">
            <p>Try again and say what to look for, or make one video from the whole footage.</p>
          </Empty>
        )
      ) : null}
    </>
  );
}
