/** A standalone edit: import a video, say what the edit should be, queue it. No project involved. */
import { useRef, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import { MAESTRO_LIVE_ESTIMATE_USD, STYLE_PACKS, type StylePackId } from "../lib/contract.ts";
import { usd } from "../lib/format.ts";
import { navigate, maestroHref } from "../lib/router.ts";
import { jobsStore, upsertJob } from "../lib/store.ts";

const PACK_LABEL: Record<StylePackId, string> = { "ugc-vertical": "UGC vertical (9:16, captions, -14 LUFS)", "cinematic-founder": "Cinematic founder story" };

export function NewEditForm() {
  const file = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const [brief, setBrief] = useState("");
  const [pack, setPack] = useState<StylePackId>("ugc-vertical");
  const [simulate, setSimulate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const video = file.current?.files?.[0];
    if (!video) return setError("Choose a video to edit.");
    if (!brief.trim()) return setError("Say what the edit should be.");
    setBusy(true);
    setError(null);
    try {
      const { footage } = await api.importFootage(video);
      const { job } = await api.enqueueJob({
        kind: "edit-run",
        input: { brief: brief.trim(), pack, footage, simulate, ...(simulate ? {} : { approved_usd: MAESTRO_LIVE_ESTIMATE_USD }) },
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
      <div className="field">
        <label className="field-label" htmlFor="m-footage">
          Footage
        </label>
        <input id="m-footage" ref={file} className="input" type="file" accept="video/mp4,video/quicktime,video/webm" onChange={(e) => setName(e.target.files?.[0]?.name ?? null)} />
        <span className="muted maestro-hint">{name ?? "A talking head or founder video. It is copied into Concierto's own storage and goes nowhere else."}</span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="m-brief">
          Brief
        </label>
        <textarea id="m-brief" className="textarea" rows={3} maxLength={2000} placeholder="Cut this to a 30 second founder story, hook first, captions on." value={brief} onChange={(e) => setBrief(e.target.value)} />
      </div>
      <div className="maestro-form-row">
        <div className="field">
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
        </div>
        <label className="maestro-check">
          <input type="checkbox" checked={simulate} onChange={(e) => setSimulate(e.target.checked)} />
          <span>
            Simulate
            <small className="muted">{simulate ? "Scripted model: free, offline, no key." : `Live model: you approve up to ${usd(MAESTRO_LIVE_ESTIMATE_USD)}.`}</small>
          </span>
        </label>
        <button type="submit" className="btn-plain" disabled={busy}>
          <Icon name="wand" />
          {busy ? "Sending" : simulate ? "Start edit" : `Start edit · up to ${usd(MAESTRO_LIVE_ESTIMATE_USD)}`}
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
