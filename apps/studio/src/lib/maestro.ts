/**
 * Maestro on the client: edit jobs, and the scene events of the job a page is watching.
 *
 * The live stream carries every scene event of every edit, but only a page that watches a job
 * keeps them. A page that opens mid-run first reads the history (`GET /api/maestro/jobs/:id/scene`)
 * and then takes live events from the `seq` it ended at; live events that arrive while the
 * history is still loading are held and folded in after it. A gap (a missed event) is
 * repaired by reading the history again.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./api.ts";
import { CLIP_LENGTHS, type ClipLength, isClipLength, type ClipFindResult, type ClipMoment, JOB_KIND_CLIP_FIND, JOB_KIND_EDIT_RUN, type EditRunResult, type Job, type LLMBilling, MAESTRO_LIVE_ESTIMATE_USD, type SceneEventWire, type SceneFrame, type SceneHistory, YOUTUBE_ID_RE } from "./contract.ts";
import { usd } from "./format.ts";
import { createStore, jobsStore, useStore, type Store } from "./store.ts";

/** How a live edit is charged, by its strictest provider, and the providers in use. */
export interface LiveBilling {
  billing: LLMBilling;
  label: string;
}

/**
 * What a live edit costs the user. Each agent has its own provider, and one that bills per use (Claude, OpenAI) is enough for the user to
 * approve a dollar ceiling; plans and a local model have no per-call charge. `label` names the providers in use. The server makes the same decision when the job is made.
 */
export function liveCost({ billing, label }: LiveBilling): { note: string; start: string; approved_usd: number | null } {
  const named = label ? ` ${label}.` : "";
  if (billing === "plan") return { note: `No per-call charge (uses your plan's limits).${named}`, start: "Start edit", approved_usd: null };
  if (billing === "free") return { note: `Free, runs on this computer.${named}`, start: "Start edit", approved_usd: null };
  return { note: `Live models: you approve up to ${usd(MAESTRO_LIVE_ESTIMATE_USD)}.${named}`, start: `Start edit · up to ${usd(MAESTRO_LIVE_ESTIMATE_USD)}`, approved_usd: MAESTRO_LIVE_ESTIMATE_USD };
}

/** How the live edit would be charged, asked once. Until it is known (or if it cannot be asked) it is `per-call`, the strict answer. */
export function useLiveBilling(): LiveBilling {
  const [billing, setBilling] = useState<LiveBilling>({ billing: "per-call", label: "" });
  useEffect(() => {
    let live = true;
    api.maestroLLM().then((s) => live && setBilling({ billing: s.billing, label: s.billing_label }), () => undefined);
    return () => {
      live = false;
    };
  }, []);
  return billing;
}

export interface SceneFeed {
  events: readonly SceneEventWire[];
  /** The seq the next live event must have. */
  next: number;
  loaded: boolean;
}

export const EMPTY_FEED: SceneFeed = { events: [], next: 0, loaded: false };

/** Add one live frame: already seen, the next one, or a gap. */
export function withFrame(feed: SceneFeed, frame: SceneFrame): SceneFeed | "gap" {
  if (frame.seq < feed.next) return feed;
  if (frame.seq > feed.next) return "gap";
  return { events: [...feed.events, frame.event], next: feed.next + 1, loaded: feed.loaded };
}

/** The history, then every held frame that follows it. `"gap"` when a held frame skips ahead of it. */
export function fromHistory(history: SceneHistory, held: Iterable<SceneFrame>): SceneFeed | "gap" {
  let feed: SceneFeed = { events: history.events, next: history.next, loaded: true };
  for (const frame of [...held].sort((a, b) => a.seq - b.seq)) {
    const next = withFrame(feed, frame);
    if (next === "gap") return "gap";
    feed = next;
  }
  return feed;
}

interface Watched {
  store: Store<SceneFeed>;
  held: Map<number, SceneFrame>;
  users: number;
  loading: boolean;
}

const watched = new Map<string, Watched>();

async function load(jobId: string, w: Watched): Promise<void> {
  if (w.loading) return;
  w.loading = true;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const history = await api.scene(jobId);
      const feed = fromHistory(history, w.held.values());
      if (feed !== "gap") {
        w.held.clear();
        w.store.set(feed);
        return;
      }
    }
  } catch {
    // offline or the job is gone: the page shows what it has, and the next stream open reloads
  } finally {
    w.loading = false;
  }
}

/** A `scene` event from the live stream. Dropped unless a page is watching that job. */
export function onSceneFrame(frame: SceneFrame): void {
  const w = watched.get(frame.job_id);
  if (!w) return;
  const feed = w.store.get();
  if (!feed.loaded) {
    w.held.set(frame.seq, frame);
    return;
  }
  const next = withFrame(feed, frame);
  if (next === "gap") {
    w.held.set(frame.seq, frame);
    void load(frame.job_id, w);
  } else w.store.set(next);
}

/** The stream opened again: whatever was missed while it was down is read back. */
export function reloadWatchedScenes(): void {
  for (const [id, w] of watched) void load(id, w);
}

/** The events of one edit job, kept current while the page that calls this is mounted. */
export function useScene(jobId: string): SceneFeed {
  let w = watched.get(jobId);
  if (!w) watched.set(jobId, (w = { store: createStore(EMPTY_FEED), held: new Map(), users: 0, loading: false }));
  const entry = w;
  useEffect(() => {
    entry.users++;
    void load(jobId, entry);
    return () => {
      if (--entry.users === 0) watched.delete(jobId);
    };
  }, [jobId, entry]);
  return useSyncExternalStore(entry.store.subscribe, entry.store.get, entry.store.get);
}

/**
 * The ending the page itself can vouch for, or null. The editor ends its own stream (`job.done`, or `job.stopped` when it fails), and
 * the server ends it when the editor was killed or cancelled. When neither did (a job that never started, an old job, a server that
 * went down mid-run) and the job itself is over, the page says so, and the scene stops at the moment the job did.
 */
export function endingOf(job: Job, events: readonly SceneEventWire[]): SceneEventWire | null {
  if (job.state !== "failed" && job.state !== "canceled") return null;
  const last = [...events].reverse().find((e) => e.kind === "job.start" || e.kind === "job.done" || e.kind === "job.stopped");
  if (last && last.kind !== "job.start") return null;
  const cancelled = job.state === "canceled";
  const reason = cancelled ? "Cancelled" : (job.error ?? "The job failed");
  return { t: job.finished_at ?? new Date().toISOString(), kind: "job.stopped", outcome: cancelled ? "cancelled" : "failed", reason, msg: `The job stopped: ${reason}` };
}

// ---------------------------------------------------------------------------
// Edit jobs
// ---------------------------------------------------------------------------

export const isEditJob = (job: Job): boolean => job.kind === JOB_KIND_EDIT_RUN;

/** What an edit job leaves behind, once it has succeeded. */
export const editResult = (job: Job): EditRunResult | null => (isEditJob(job) && job.state === "succeeded" && job.result && typeof job.result === "object" ? (job.result as EditRunResult) : null);

export const editRenderUrl = (job: Job): string => `/api/maestro/jobs/${encodeURIComponent(job.id)}/render`;

export function useMaestroJobs(): Job[] {
  const jobs = useStore(jobsStore);
  return jobs.filter(isMaestroJob);
}

export const isFindJob = (job: Job): boolean => job.kind === JOB_KIND_CLIP_FIND;

/** Anything the Maestro tab lists: an edit, or a search for clips. */
export const isMaestroJob = (job: Job): boolean => isEditJob(job) || isFindJob(job);

/** What a search for clips found, once it has succeeded. */
export const findResult = (job: Job): ClipFindResult | null => (isFindJob(job) && job.state === "succeeded" ? (job.result as ClipFindResult) : null);

/** The clip made from one moment of a search, the newest first: an edit of the same footage and the same seconds. */
export const clipOf = (jobs: readonly Job[], footage: unknown, moment: ClipMoment): Job | undefined =>
  jobs.filter((j) => isEditJob(j) && j.input.footage === footage && Array.isArray(j.input.range) && j.input.range[0] === moment.start && j.input.range[1] === moment.end).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

/** The choices, in the words the forms use. `""` leaves the length to the crew. */
export const LENGTH_LABEL: Record<ClipLength | "", string> = { "": "Auto (10 to 45 seconds)", short: "Short (under 20 seconds)", medium: "Medium (20 to 40 seconds)", long: "Long (40 to 75 seconds)", minute: "Over a minute (60 to 90 seconds)" };

/** Whether a finished clip came out shorter or longer than was asked for, or null. */
export function lengthMiss(length: unknown, seconds: number): "shorter" | "longer" | null {
  if (!isClipLength(length)) return null;
  const [min, max] = CLIP_LENGTHS[length];
  return seconds < min ? "shorter" : seconds > max ? "longer" : null;
}

/** What the crew is told about a moment: it is already chosen, so they keep it whole and only tighten it. */
export const clipBrief = (m: ClipMoment): string =>
  `Make one short vertical clip that stands on its own. This footage is a single moment picked from a longer video: "${m.title}". Open on its strongest line: "${m.hook}". Keep the whole thought and end on its payoff. Cut only pauses, filler and repeats, and do not reorder what is said.`;

/** The edit jobs that came from one project's Montage, newest first. */
export function useProjectEdits(project: string): Job[] {
  const jobs = useStore(jobsStore);
  return jobs.filter((j) => isEditJob(j) && j.project_key === project);
}

/** The brief the user wrote, for a list row. */
export const briefOf = (job: Job): string => {
  const name = job.input.title || job.input.brief;
  return typeof name === "string" && name ? name : isFindJob(job) ? "Find clips" : "Edit";
};

export const youtubeUrl = (id: string): string => `https://www.youtube.com/watch?v=${id}`;

/** Maestro, ready to look for clips in a video found in Research. The user still adds the file. */
export const clipHref = (video: { id: string; title: string; channel: string }): string => `/maestro?${new URLSearchParams({ clip: video.id, title: `${video.title} (${video.channel})`.slice(0, 120) })}`;

/** What `clipHref` put in the address, or null. */
export function clipSource(search: string): { id: string; title: string } | null {
  const params = new URLSearchParams(search);
  const id = params.get("clip") ?? "";
  return YOUTUBE_ID_RE.test(id) ? { id, title: (params.get("title") ?? "").trim().slice(0, 120) || "YouTube video" } : null;
}

/** Where the edit came from: the project, or footage imported on the Maestro tab. */
export const sourceOf = (job: Job): string => (job.project_key ? job.project_key : "imported footage");
