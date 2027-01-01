/** Top bar: wordmark, the open project (opens the switcher), jobs, spend, freshness, theme. */
import { useMemo } from "react";
import { Icon } from "../components/Icon.tsx";
import { isMaestroJob } from "../lib/maestro.ts";
import { linkClick, maestroHref, type Route, SETTINGS_HREF } from "../lib/router.ts";
import { isActive, jobsStore, useStore } from "../lib/store.ts";
import { toggleTheme } from "../lib/theme.ts";
import { CostChip } from "./CostChip.tsx";
import { LiveChip } from "./live.tsx";
import { useStudio } from "./studio.tsx";

function JobsPill({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const jobs = useStore(jobsStore);
  const running = useMemo(() => jobs.filter(isActive).length, [jobs]);
  const failed = useMemo(() => jobs.filter((j) => j.state === "failed").length, [jobs]);
  return (
    <button
      type="button"
      className={`chip-btn jobs-pill${running ? " is-busy" : ""}`}
      aria-expanded={open}
      aria-keyshortcuts="Meta+J"
      onClick={onToggle}
      title={`${running} running · ${failed} failed · ⌘J`}
    >
      <Icon name="layers" className={running ? "spin-slow" : undefined} />
      <span className="num">{running ? `${running} ${running === 1 ? "job" : "jobs"}` : "Jobs"}</span>
    </button>
  );
}

/** Projects and Maestro: the two sections of the app. Maestro is a tab here, not a step of the stepper. */
function Tabs({ route }: { route: Route }) {
  const jobs = useStore(jobsStore);
  const editing = useMemo(() => jobs.filter((j) => isMaestroJob(j) && isActive(j)).length, [jobs]);
  const onMaestro = route.maestro !== null;
  const onProjects = !onMaestro && !route.settings;
  return (
    <nav className="tabs" aria-label="Sections">
      <a className={`tab${onProjects ? " is-current" : ""}`} href="/" aria-current={onProjects ? "page" : undefined} onClick={linkClick("/")}>
        <Icon name="film" />
        Projects
      </a>
      <a className={`tab${onMaestro ? " is-current" : ""}`} href={maestroHref()} aria-current={onMaestro ? "page" : undefined} onClick={linkClick(maestroHref())}>
        <Icon name="baton" />
        Maestro
        {editing ? <span className="tab-count num">{editing}</span> : null}
      </a>
    </nav>
  );
}

export function Topbar({ route, onOpenSwitcher, onToggleJobs, jobsOpen }: { route: Route; onOpenSwitcher: () => void; onToggleJobs: () => void; jobsOpen: boolean }) {
  const { projects, activeKey, detail, live, lastSync } = useStudio();
  const title = detail?.project.title ?? projects?.find((p) => p.key === activeKey)?.title ?? (activeKey ? activeKey : "All projects");

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="wordmark" href="/" onClick={linkClick("/")} aria-label="Concierto, all projects">
          <span className="tile is-brand" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round">
              <path d="M22 8a10 10 0 1 0 0 12M10 13v2m4-6v10m4-7v4m4-3v2"/>
            </svg>
          </span>
          <span>Concierto</span>
        </a>
        <Tabs route={route} />
        <button type="button" className="switch-btn" onClick={onOpenSwitcher} aria-haspopup="dialog" aria-keyshortcuts="Meta+K" title="Switch project · ⌘K">
          <Icon name={activeKey ? "film" : "grid"} />
          <span className="switch-title">{title}</span>
          <kbd>⌘K</kbd>
        </button>
        <div className="bar-actions">
          <JobsPill open={jobsOpen} onToggle={onToggleJobs} />
          <CostChip />
          <LiveChip state={live} lastSync={lastSync} />
          <a className="theme-btn" href={SETTINGS_HREF} onClick={linkClick(SETTINGS_HREF)} aria-label="Settings" aria-current={route.settings ? "page" : undefined} title="Settings">
            <Icon name="gear" />
          </a>
          <button type="button" className="theme-btn" onClick={toggleTheme} aria-label="Switch light or dark">
            <Icon name="sun" className="sun" />
            <Icon name="moon" className="moon" />
          </button>
        </div>
      </div>
    </header>
  );
}
