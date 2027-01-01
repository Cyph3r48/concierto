/** A standalone job: import a video, then edit it into one video, or search it for moments that would make clips. No project involved. */
import { useRef, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import { type ClipLength, JOB_KIND_CLIP_FIND, STYLE_PACKS, type StylePackId } from "../lib/contract.ts";
import { clipSource, LENGTH_LABEL, liveCost, useLiveBilling, youtubeUrl } from "../lib/maestro.ts";
import { navigate, maestroHref } from "../lib/router.ts";
import { jobsStore, upsertJob } from "../lib/store.ts";

const PACK_LABEL: Record<StylePackId, string> = { "ugc-vertical": "UGC vertical (9:16, captions, -14 LUFS)", "cinematic-founder": "Cinematic founder story" };

export function NewEditForm() {
  const file = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const [source] = useState(() => clipSource(window.location.search));
  const [many, setMany] = useState(source !== null);
  const [brief, setBrief] = useState("");
  const [pack, setPack] = useState<StylePackId>("ugc-vertical");
  const [length, setLength] = useState<ClipLength | "">("");
  const [simulate, setSimulate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cost = liveCost(useLiveBilling());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const video = file.current?.files?.[0];
    if (!video) return setError("Choose a video to edit.");
    if (!many && !brief.trim()) return setError("Say what the edit should be.");
    setBusy(true);
    setError(null);
    try {
      const { footage } = await api.importFootage(video);
      const { job } = await api.enqueueJob({
        kind: many ? JOB_KIND_CLIP_FIND : "edit-run",
        input: { brief: brief.trim(), ...(many && length ? { length } : {}), ...(many ? (source ? { title: source.title, youtube: source.id } : {}) : { pack }), footage, simulate, ...(simulate || cost.approved_usd === null ? {} : { approved_usd: cost.approved_usd }) },
      });
      jobsStore.update((jobs) => upsertJob(jobs, job));
      navigate(maestroHref(job.id));
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <form className="box maestro-form" onSubmit={submit} aria-label="New edit">
      <fieldset className="maestro-mode">
        <legend className="field-label">Make</legend>
        {[
          { many: false, name: "One video", hint: "The crew cuts your footage into a single edit." },
          { many: true, name: "Find clips", hint: "For long videos: get a list of the best moments, then pick which to make." },
        ].map((m) => (
          <label key={m.name} className="maestro-check">
            <input type="radio" name="m-mode" checked={many === m.many} onChange={() => setMany(m.many)} />
            <span>
              {m.name}
              <small className="muted">{m.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {many && source ? (
        <p className="cap-note">
          Clipping{" "}
          <a href={youtubeUrl(source.id)} target="_blank" rel="noopener noreferrer">
            {source.title}
          </a>
          . Concierto does not download from YouTube. Choose the video file you have the right to use.
        </p>
      ) : null}
      <div className="field">
        <label className="field-label" htmlFor="m-footage">
          Footage
        </label>
        <input id="m-footage" ref={file} className="input" type="file" accept="video/mp4,video/quicktime,video/webm" onChange={(e) => setName(e.target.files?.[0]?.name ?? null)} />
        <span className="muted maestro-hint">{name ?? "Up to 4 GB. It is copied into Concierto's own storage and goes nowhere else."}</span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="m-brief">
          {many ? "What to look for (optional)" : "Brief"}
        </label>
        <textarea id="m-brief" className="textarea" rows={3} maxLength={2000} placeholder={many ? "Money advice, funny stories, strong opinions..." : "Cut this to a 30 second founder story, hook first, captions on."} value={brief} onChange={(e) => setBrief(e.target.value)} />
      </div>
      <div className="maestro-form-row">
        {many ? <div className="field">
          <label className="field-label" htmlFor="m-length">
            Clip length
          </label>
          <select id="m-length" className="select" value={length} onChange={(e) => setLength(e.target.value as ClipLength | "")}>
            {Object.entries(LENGTH_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div> : <div className="field">
          <label className="field-label" htmlFor="m-pack">
            Style pack
          </label>
          <select id="m-pack" className="select" value={pack} onChange={(e) => setPack(e.target.value as StylePackId)}>
            {STYLE_PACKS.map((p) => (
              <option key={p} value={p}>
                {PACK_LABEL[p]}
              </option>
            ))}
          </select>
        </div>}
        <label className="maestro-check">
          <input type="checkbox" checked={simulate} onChange={(e) => setSimulate(e.target.checked)} />
          <span>
            Simulate
            <small className="muted">{simulate ? (many ? "Picks by position only. Turn it off to have the moments judged." : "Scripted model: free, offline, no key.") : cost.note}</small>
          </span>
        </label>
        <button type="submit" className="btn-plain" disabled={busy}>
          <Icon name="wand" />
          {busy ? "Sending" : (simulate ? "Start edit" : cost.start).replace("Start edit", many ? "Find clips" : "Start edit")}
        </button>
      </div>
      {error ? (
        <p className="cap-note" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
