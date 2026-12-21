/** Projects home: one card per project, its cut as the poster and its six steps as pills. */
import { useState, type FormEvent } from "react";
import { useStudio } from "../../app/studio.tsx";
import { PageHead } from "../../components/bits.tsx";
import { CrewArt } from "../../components/CrewArt.tsx";
import { Icon } from "../../components/Icon.tsx";
import { api, describeError } from "../../lib/api.ts";
import { navigate, linkClick } from "../../lib/router.ts";
import "../../styles/steps/home.css";
import { ProjectCard } from "./ProjectCard.tsx";

export default function ProjectsHome() {
  const { projects, projectsDir } = useStudio();
  const list = projects ?? [];
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const title = name.trim();
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (!slug) {
      setErr("Enter a short project name (e.g. matcha-launch).");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const created = await api.createProject({ slug, title, format: "ugc-ads", aspect_ratio: "9:16" });
      setName("");
      setCreating(false);
      navigate(`/p/${encodeURIComponent(created.summary.key)}/research`);
    } catch (error) {
      setErr(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead icon="home" title="Projects" lead={projectsDir ?? "projects"} leadClass="mono">
        {list.length ? (
          <span className="chip num">
            <Icon name="film" />
            {list.length} {list.length === 1 ? "project" : "projects"}
          </span>
        ) : null}
        <button type="button" className="btn-plain is-primary" onClick={() => setCreating((v) => !v)}>
          {creating ? "Cancel" : "+ New project"}
        </button>
      </PageHead>

      {creating ? (
        <form
          onSubmit={onCreate}
          className="box create-project"
        >
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Project name (e.g. matcha-launch)"
            autoFocus
            disabled={busy}
            aria-label="Project name"
            className="input"
          />
          <button type="submit" className="btn-plain is-primary" disabled={busy}>
            {busy ? "Creating…" : "Create 9:16 UGC project"}
          </button>
          {err ? <span style={{ color: "var(--aiops-accent-ink)", fontSize: 13, width: "100%" }}>{err}</span> : null}
        </form>
      ) : null}

      {list.length === 0 ? (
        <section className="ensemble" aria-labelledby="welcome">
          <div>
            <span className="eyebrow">Maestro · Editing crew</span>
            <h2 id="welcome">Meet your editing crew</h2>
            <p>Start a project to build a video from scratch, or bring your own footage straight to Maestro.</p>
            <a className="btn-plain" href="/maestro" onClick={linkClick("/maestro")}>
              <Icon name="baton" /> Open Maestro
            </a>
          </div>
          <CrewArt />
        </section>
      ) : (
        <div className="pcards">
          {list.map((p) => (
            <ProjectCard key={p.key} p={p} />
          ))}
        </div>
      )}
    </>
  );
}
