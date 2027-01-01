/**
 * `edit-run`: Maestro, the agentic editor, as a job.
 *
 * It takes a `ugc-bundle/1` folder (a Studio export, or one made here from footage the user
 * imported), a brief and a style pack, runs the editor CLI (`packages/editor`, `edit <bundle>
 * --brief --pack [--simulate]`) as a child process, relays the SceneEvents the editor appends to
 * `events.ndjson` onto the Studio's live stream, and leaves the result render for the Montage
 * step and the Maestro page. Nothing here imports the editor's agents: the seam is the bundle
 * folder in, the bundle folder and the event file out.
 *
 * `simulate` (the default) uses the editor's scripted model: no key, no network. Each agent of a live run
 * has its own provider. If any is per-call (Claude, OpenAI) the run is billed per use, so it must carry
 * `approved_usd` at or above the quoted estimate. A run on plan providers (ChatGPT subscription, Ollama
 * Cloud, Pi) and free ones (the local model) has no per-call charge and needs no dollar approval. A live
 * run does not start unless every provider its agents use is ready. The providers are the ones in force
 * when the job is made (the environment, else the saved Settings).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { CLIP_LENGTHS, type ClipLength, isClipLength, JOB_KIND_EDIT_RUN, MAESTRO_LIVE_ESTIMATE_USD, STYLE_PACKS, type EditRunResult, type EditTicket, type SceneEventWire, type StylePackId } from "../../../../apps/studio/src/lib/contract.ts";
import { type Track, validateBundle, writeBundle } from "../../../../packages/bundle/src/index.ts";
import { checkAll, notReady } from "../../../../packages/editor/src/llm.ts";
import { type Billing, billingForConfig, LLM_ENV_KEYS, type LLMConfig, parseLLMConfig } from "../../../../packages/editor/src/llm-config.ts";
import { probeConfig, probeProblem } from "../../../../packages/editor/src/probe.ts";
import { liveSpeech } from "../../../../packages/editor/setup/speech-fetch.ts";
import type { SpeechTools } from "../../../../packages/editor/src/speech.ts";
import { SCENE_KINDS, type StylePack } from "../../../../packages/editor/src/types.ts";
import { PROJECT_ROOT } from "../../env.ts";
import { assertInsideDir, probeMedia, resolveMediaBinary } from "../../studio-media.ts";
import { readProject } from "../../studio-project.ts";
import type { StudioEventBus } from "../events.ts";
import { type JobContext, JobFailure, type JobKind } from "../jobs.ts";
import { onlyFields } from "./generation.ts";

// ---------------------------------------------------------------------------
// The editor child's environment
// ---------------------------------------------------------------------------

/**
 * THE place provider settings reach the editor child: exactly the editor's own `LLM_ENV_KEYS`
 * (MAESTRO_LLM, MAESTRO_MODEL, MAESTRO_MODEL_<AGENT>, MAESTRO_LLM_TIMEOUT_MS, ANTHROPIC_API_KEY,
 * OPENAI_API_KEY, OLLAMA_HOST, OLLAMA_API_KEY, OLLAMA_CLOUD_VIA), copied from the Studio's environment with the saved Settings filled in
 * (`EditServices.env`, read each time a run starts, so a change needs no restart). A live run (`simulate: false`) gets them; a
 * simulated run gets none, so it needs no provider and no key.
 */
export const PROVIDER_ENV_KEYS: readonly string[] = LLM_ENV_KEYS;

/** Tool locations, locale and cache folders: what the editor child needs to find ffmpeg, uv and a cached Whisper model. */
const BASE_ENV_KEYS = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TZ", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "HF_HOME", "UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR", "ATELIER_WHISPER_MODEL"];

export function editorEnv(simulate: boolean, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of simulate ? BASE_ENV_KEYS : [...BASE_ENV_KEYS, ...PROVIDER_ENV_KEYS]) if (base[key] !== undefined) env[key] = base[key]!;
  return env;
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export interface EditRunInput {
  brief: string;
  pack: StylePackId;
  simulate: boolean;
  approved_usd: number | null;
  /** A project's exported bundle, relative to the project folder (`export/bundle-r2`). Needs the job's project. */
  bundle: string | null;
  /** Footage imported through `POST /api/maestro/footage`: no project. */
  footage: string | null;
  /** Edit only these seconds of the footage: one moment that `clip-find` picked. */
  range: [number, number] | null;
  /** A name for the lists. Without one they show the brief. */
  title: string | null;
  /** How long the video should be. Null: the style pack's own range. */
  length: ClipLength | null;
}

export const BUNDLE_REL_RE = /^export\/bundle-r\d{1,6}$/;
export const FOOTAGE_ID_RE = /^f_[0-9a-f]{12}$/;
export const MAX_BRIEF = 2000;
const MAX_RANGE_S = 600;
const MAX_TITLE = 120;

export function parseLength(length: unknown = null): ClipLength | null {
  if (length !== null && !isClipLength(length)) throw new Error(`length must be one of: ${Object.keys(CLIP_LENGTHS).join(", ")}`);
  return length;
}

/** A job's name for the lists, or null. */
export function parseTitle(title: unknown = null): string | null {
  if (title !== null && (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE || title.includes("\0"))) throw new Error(`title must be text of at most ${MAX_TITLE} characters`);
  return title;
}

/** Where the editor job runs inside its folder: `<job>/project/run/{events.ndjson,result/}`. */
const EDITOR_JOB_NAME = "run";
export const EDITOR_CLI = resolve(PROJECT_ROOT, "packages/editor/src/cli.ts");
export const packFile = (pack: StylePackId) => resolve(PROJECT_ROOT, "packages/editor/stylepacks", `${pack}.json`);

export interface EditServices {
  bus: StudioEventBus;
  projectsDir: string;
  /** Managed storage for edit jobs: `<editsDir>/<jobId>/` and `<editsDir>/footage/<id>/`. */
  editsDir: string;
  /** Runs the editor. Tests pass a stand-in; the default spawns the CLI. */
  editor?: EditorRunner;
  /** Runs the editor CLI for `clip-find`. Tests pass a stand-in. */
  moments?: typeof runEditorCli;
  /** The environment a live run's provider settings are read from. Default `process.env`; the server passes it merged with the saved Settings. */
  env?: () => NodeJS.ProcessEnv;
  /** Whether speech recognition is downloaded (asked before a live edit that has to transcribe). Default: the real check, which reads the caches. */
  speech?: SpeechTools;
  /** Asks each agent's model to answer once on a tiny project before a live edit starts. Returns the problem to show, or null. Default: the real probe, which calls the models. */
  models?: (config: LLMConfig, pack: StylePack) => Promise<string | null>;
}

export interface EditorRun {
  /** The job's own folder: the editor runs with this as its working directory. */
  jobDir: string;
  bundleDir: string;
  brief: string;
  pack: StylePackId;
  length: ClipLength | null;
  simulate: boolean;
  signal: AbortSignal;
}
export type EditorRunner = (run: EditorRun) => Promise<void>;

export const jobFolder = (editsDir: string, jobId: string) => join(editsDir, jobId);
export const eventsFile = (editsDir: string, jobId: string) => join(jobFolder(editsDir, jobId), "project", EDITOR_JOB_NAME, "events.ndjson");

// ---------------------------------------------------------------------------
// Running the editor
// ---------------------------------------------------------------------------

/** Runs `bun packages/editor/src/cli.ts <args>` in its own process group, killed on abort. `onLine` gets each line it prints. */
export const runEditorCli = (args: string[], { cwd, env, signal, onLine }: { cwd: string; env: Record<string, string>; signal: AbortSignal; onLine?: (line: string) => void }): Promise<void> =>
  new Promise<void>((done, fail) => {
    const child: ChildProcess = spawn(process.execPath, [EDITOR_CLI, ...args], { cwd, env, detached: true, stdio: ["ignore", onLine ? "pipe" : "ignore", "pipe"] });
    if (onLine) createInterface({ input: child.stdout! }).on("line", onLine);
    let stderr = "";
    child.stderr!.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-2000);
    });
    const kill = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        // already gone
      }
    };
    const onAbort = () => {
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 3000).unref();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => fail(err));
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) return fail(new Error("aborted"));
      if (code === 0) return done();
      const reason = /^error: (.+)$/m.exec(stderr)?.[1] ?? (stderr.trim().split("\n").at(-1) || `the editor exited with code ${code}`);
      fail(new JobFailure(`Maestro stopped: ${reason}`, true));
    });
  });

export const lengthArgs = (length: ClipLength | null): string[] => (length ? ["--length", CLIP_LENGTHS[length].join("-")] : []);

/** The real runner of an edit. `--brief=<text>` so a brief that starts with "-" is a value, not a flag. */
export const spawnEditor = (env: () => NodeJS.ProcessEnv = () => process.env): EditorRunner => ({ jobDir, bundleDir, brief, pack, length, simulate, signal }) =>
  runEditorCli(["edit", bundleDir, `--brief=${brief}`, "--pack", packFile(pack), "--name", EDITOR_JOB_NAME, ...lengthArgs(length), ...(simulate ? ["--simulate"] : [])], { cwd: jobDir, env: editorEnv(simulate, env()), signal });

// ---------------------------------------------------------------------------
// Streaming events.ndjson onto the live stream
// ---------------------------------------------------------------------------

/** What each phase adds to the job's progress bar. */
const PHASE_PROGRESS: Record<string, number> = { ingest: 0.08, story: 0.25, cut: 0.45, captions: 0.6, critique: 0.75, rework: 0.85, final: 0.95, done: 1 };

/**
 * Follow a file that another process appends to, one line at a time. `skip` lines already there
 * are not reported (a retry resumes a file that holds an earlier run's events). `stop()` reads
 * what is left, then resolves.
 */
export function tailLines(file: string, onLine: (line: string, index: number) => void, skip = 0, everyMs = 80): { stop(): Promise<void> } {
  let offset = 0;
  let rest = "";
  let index = 0;
  const drain = () => {
    if (!existsSync(file)) return;
    const size = statSync(file).size;
    if (size <= offset) return;
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(size - offset);
      const n = readSync(fd, buf, 0, buf.length, offset);
      offset += n;
      rest += buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line.trim() && index++ >= skip) onLine(line, index - 1);
  };
  const timer = setInterval(() => {
    try {
      drain();
    } catch {
      // the next tick tries again
    }
  }, everyMs);
  return {
    async stop() {
      clearInterval(timer);
      drain();
    },
  };
}

/** Every event in the file, and how many lines it has: `lines` is the seq the next live event gets. */
export function readEvents(file: string): { events: SceneEventWire[]; lines: number } {
  const events: SceneEventWire[] = [];
  let lines = 0;
  if (!existsSync(file)) return { events, lines };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    lines++;
    const event = parseEvent(line);
    if (event) events.push(event);
  }
  return { events, lines };
}

/** One line of events.ndjson, or null when it is not a SceneEvent. The file is the editor's, but it is still parsed, never trusted blind. */
export function parseEvent(line: string): SceneEventWire | null {
  if (!line.trim()) return null;
  try {
    const e = JSON.parse(line) as unknown;
    if (!e || typeof e !== "object") return null;
    const { t, kind, msg } = e as Record<string, unknown>;
    if (typeof t !== "string" || typeof kind !== "string" || !(kind in SCENE_KINDS) || typeof msg !== "string") return null;
    return e as SceneEventWire;
  } catch {
    return null;
  }
}

/**
 * Ends the event file of a job the editor could not end itself (it was killed, cancelled or crashed): its last event is `job.stopped`.
 * A file with no events, or one whose last job event already ends the job, is left alone. The editor has exited by now, so this
 * is the one writer; the tail picks the line up and relays it like any other.
 */
export function closeStream(file: string, outcome: "failed" | "cancelled", reason: string, now = new Date()): void {
  const { events, lines } = readEvents(file);
  if (!lines) return;
  const last = events.findLast((e) => e.kind === "job.start" || e.kind === "job.done" || e.kind === "job.stopped");
  if (last && last.kind !== "job.start") return;
  appendFileSync(file, `${JSON.stringify({ t: now.toISOString(), kind: "job.stopped", outcome, reason, msg: `The job stopped: ${reason}` })}\n`);
}

/** The Critic's last score and the tickets as they stand, from the whole event file; `finishedEarly` is the note a job that ended early carries. */
export function summarize(events: readonly SceneEventWire[]): { score: number | null; tickets: EditTicket[]; finishedEarly: string | null } {
  let score: number | null = null;
  let finishedEarly: string | null = null;
  const tickets = new Map<string, EditTicket>();
  for (const e of events) {
    if (e.kind === "job.done" && typeof e.score === "number") score = e.score;
    if (e.kind === "job.done") finishedEarly = typeof e.note === "string" && e.note ? e.note : null;
    if (e.kind === "ticket" && e.ticket && typeof e.ticket === "object") {
      const t = e.ticket as Record<string, unknown>;
      if (typeof t.id === "string") tickets.set(t.id, { id: t.id, agent: String(t.agent), rubricRef: String(t.rubricRef), note: String(t.note), status: t.status as EditTicket["status"] });
    }
  }
  return { score, tickets: [...tickets.values()], finishedEarly };
}

// ---------------------------------------------------------------------------
// Footage: a one-video bundle
// ---------------------------------------------------------------------------

/** Wrap one imported video in a `ugc-bundle/1` folder: the video on one track, its own audio, no captions (the editor transcribes). */
export async function footageBundle(file: string, outDir: string, projectId: string): Promise<void> {
  const probe = await probeMedia(file);
  if (!probe.video_codec || !(probe.duration_s > 0)) throw new JobFailure("That file has no video to edit.", false);
  const us = Math.round(probe.duration_s * 1_000_000);
  const fps = Math.round(probe.fps * 1000) / 1000;
  const item = { id: "v-1", assetId: "footage", srcIn: 0, srcOut: us, at: 0 };
  const tracks: Track[] = [{ id: "video", kind: "video", items: [item] }];
  if (probe.has_audio) tracks.push({ id: "voice", kind: "audio", items: [{ ...item, id: "a-1" }] });
  const written = writeBundle(outDir, {
    projectId,
    revision: 1,
    producedBy: "studio",
    canvas: { width: probe.width, height: probe.height },
    frameRate: fps === Math.round(fps) ? { num: fps, den: 1 } : { num: Math.round(fps * 1000), den: 1000 },
    assets: [{ id: "footage", source: file, kind: "video", duration: us, hasAudio: probe.has_audio }],
    tracks,
    captions: { cues: [], styles: {}, srtText: "" },
    render: { source: await mp4Render(file, outDir), duration: us },
    unsupported: ["imported footage: no cuts, captions or music yet"],
  });
  rmSync(`${outDir}.render.mp4`, { force: true });
  if (!written.ok) throw new JobFailure(`The footage could not be wrapped as a bundle: ${written.errors.map((e) => e.message).join("; ")}`, false);
}

/** The one file an import left, by its id. */
export function footageFile(editsDir: string, id: string): string {
  const folder = join(editsDir, "footage", id);
  const source = existsSync(folder) ? readdirSync(folder).map((n) => join(folder, n))[0] : undefined;
  if (!source) throw new JobFailure("The imported footage is gone. Import it again.", false);
  return source;
}

/** Copy one stretch of a long video into a file of its own, re-encoded so that it starts on the exact frame. */
async function cutRange(file: string, [start, end]: [number, number], out: string, signal: AbortSignal): Promise<void> {
  const ffmpeg = resolveMediaBinary("ffmpeg");
  if (!ffmpeg) throw new JobFailure("ffmpeg is not installed, so this footage cannot be prepared.", false);
  const part = `${out}.part.mp4`;
  const args = ["-y", "-v", "error", "-ss", String(start), "-i", file, "-t", String(end - start), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", part];
  if ((await Bun.spawn([ffmpeg, ...args], { stdout: "ignore", stderr: "ignore", signal }).exited) !== 0) throw new JobFailure("That part of the video could not be read.", false);
  renameSync(part, out);
}

/** The bundle's reference render must be an MP4. A WebM or MOV import is rewrapped as-is, or re-encoded when its codecs cannot live in MP4. */
async function mp4Render(file: string, outDir: string): Promise<string> {
  if (file.endsWith(".mp4")) return file;
  const out = `${outDir}.render.mp4`;
  const ffmpeg = resolveMediaBinary("ffmpeg");
  if (!ffmpeg) throw new JobFailure("ffmpeg is not installed, so this footage cannot be prepared.", false);
  const run = (codec: string[]) => Bun.spawn([ffmpeg, "-y", "-v", "error", "-i", file, ...codec, "-movflags", "+faststart", out], { stdout: "ignore", stderr: "ignore" }).exited;
  if ((await run(["-c", "copy"])) === 0) return out;
  if ((await run(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-c:a", "aac"])) === 0) return out;
  throw new JobFailure("That video could not be converted to MP4.", false);
}

// ---------------------------------------------------------------------------
// The kind
// ---------------------------------------------------------------------------

const latestResult = (dir: string): { dir: string; revision: number } | null => {
  const base = join(dir, "project", EDITOR_JOB_NAME, "result");
  if (!existsSync(base)) return null;
  const found = readdirSync(base).flatMap((n) => {
    const m = /^bundle-r(\d+)$/.exec(n);
    return m ? [{ dir: join(base, n), revision: Number(m[1]) }] : [];
  });
  return found.sort((a, b) => b.revision - a.revision)[0] ?? null;
};

/** How a live run is charged. A setting the editor cannot read is charged as the strictest kind; the run then stops on the same error. */
export function billingOf(env: NodeJS.ProcessEnv): Billing {
  try {
    return billingForConfig(parseLLMConfig(env)).billing;
  } catch {
    return "per-call";
  }
}

/** Why a live run cannot start (the settings cannot run, or a provider its agents use is not ready), or null. */
export async function liveProblem(env: NodeJS.ProcessEnv): Promise<string | null> {
  let config: LLMConfig;
  try {
    config = parseLLMConfig(env);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return notReady(Object.values((await checkAll(config)).byProvider));
}

export function createEditRunKind(services: EditServices): JobKind<EditRunInput> {
  const editor = services.editor ?? spawnEditor(services.env);
  const env = () => services.env?.() ?? process.env;
  const speech = services.speech ?? liveSpeech;
  const models = services.models ?? (async (config: LLMConfig, pack: StylePack) => probeProblem(await probeConfig(config, pack)));
  const billing = () => billingOf(env());

  /** Which bundle folder the job edits, built first when it comes from footage. */
  async function resolveBundle(ctx: JobContext<EditRunInput>, jobDir: string): Promise<string> {
    const { input, job } = ctx;
    if (input.bundle !== null) {
      if (!job.project_key) throw new JobFailure("An edit from a bundle needs its project.", false);
      let projectDir: string;
      try {
        projectDir = readProject(job.project_key, { projectsDir: services.projectsDir }).projectDir;
      } catch {
        throw new JobFailure(`Project ${job.project_key} no longer exists.`, false);
      }
      const dir = assertInsideDir(projectDir, input.bundle);
      if (!existsSync(dir)) throw new JobFailure(`The bundle ${input.bundle} is gone from the project. Send it to Maestro again.`, false);
      return dir;
    }
    let source = footageFile(services.editsDir, input.footage!);
    const dir = join(jobDir, "bundle");
    if (existsSync(dir)) return dir;
    if (input.range) {
      const part = join(jobDir, "moment.mp4");
      if (!existsSync(part)) await cutRange(source, input.range, part, ctx.signal);
      source = part;
    }
    await footageBundle(source, dir, `maestro-${input.footage}`);
    return dir;
  }

  return {
    kind: JOB_KIND_EDIT_RUN,
    step: null,
    lane: "maestro",

    parse(input) {
      onlyFields(input, ["brief", "pack", "simulate", "approved_usd", "bundle", "footage", "range", "title", "length"]);
      const brief = typeof input.brief === "string" ? input.brief.trim() : "";
      if (!brief) throw new Error("brief is required: say what the edit should be");
      if (brief.length > MAX_BRIEF || brief.includes("\0")) throw new Error(`brief must be plain text of at most ${MAX_BRIEF} characters`);
      const pack = input.pack ?? "ugc-vertical";
      if (typeof pack !== "string" || !(STYLE_PACKS as readonly string[]).includes(pack)) throw new Error(`pack must be one of: ${STYLE_PACKS.join(", ")}`);
      if (input.simulate !== undefined && typeof input.simulate !== "boolean") throw new Error("simulate must be true or false");
      const simulate = input.simulate !== false;
      const approved = input.approved_usd;
      if (approved !== undefined && approved !== null && (typeof approved !== "number" || !Number.isFinite(approved) || approved < 0)) throw new Error("approved_usd must be a non-negative number");
      if (!simulate && billing() === "per-call" && !(typeof approved === "number" && approved >= MAESTRO_LIVE_ESTIMATE_USD)) {
        throw new Error(`A live edit calls a paid model and is estimated at up to $${MAESTRO_LIVE_ESTIMATE_USD.toFixed(2)}. Send approved_usd of at least that to approve it, or run it with simulate.`);
      }
      const bundle = input.bundle ?? null;
      const footage = input.footage ?? null;
      if ((bundle === null) === (footage === null)) throw new Error("name exactly one source: bundle (a project's export) or footage (an imported video)");
      if (bundle !== null && (typeof bundle !== "string" || !BUNDLE_REL_RE.test(bundle))) throw new Error("bundle must look like export/bundle-r1");
      if (footage !== null && (typeof footage !== "string" || !FOOTAGE_ID_RE.test(footage))) throw new Error("footage must be an id from POST /api/maestro/footage");
      const range = input.range ?? null;
      if (range !== null) {
        if (footage === null) throw new Error("range needs footage");
        if (!Array.isArray(range) || range.length !== 2 || !range.every((t) => typeof t === "number" && Number.isFinite(t)) || range[0] < 0 || range[1] - range[0] < 1 || range[1] - range[0] > MAX_RANGE_S) throw new Error(`range must be [start, end] in seconds, 1 to ${MAX_RANGE_S} s long`);
      }
      const title = parseTitle(input.title);
      return { brief, pack: pack as StylePackId, simulate, approved_usd: typeof approved === "number" ? approved : null, bundle: bundle as string | null, footage: footage as string | null, range: range as [number, number] | null, title, length: parseLength(input.length) };
    },

    quote(input) {
      if (input.simulate) return { estimate_usd: 0, breakdown: [{ label: "Scripted model (simulate): no provider call", usd: 0 }] };
      const how = billing();
      if (how === "per-call") return { estimate_usd: MAESTRO_LIVE_ESTIMATE_USD, breakdown: [{ label: "Up to 4 review passes x 5 agents, rough ceiling", usd: MAESTRO_LIVE_ESTIMATE_USD }] };
      return { estimate_usd: 0, breakdown: [{ label: how === "free" ? "Free, runs on this computer" : "No per-call charge (uses your plan's limits)", usd: 0 }] };
    },

    async run(ctx) {
      const { input, job, signal, progress } = ctx;
      const jobDir = jobFolder(services.editsDir, job.id);
      mkdirSync(jobDir, { recursive: true });
      try {
        if (!input.simulate) {
          const problem = await liveProblem(env());
          if (problem) throw new JobFailure(`A live edit cannot start. ${problem}`, false);
        }
        progress(0.02, "Preparing the bundle");
        const bundleDir = await resolveBundle(ctx, jobDir);
        const checked = validateBundle(bundleDir);
        if (!checked.ok) throw new JobFailure(`The bundle is not valid: ${checked.errors.slice(0, 3).map((e) => `${e.at}: ${e.message}`).join("; ")}`, false);
        // The editor runs offline, so speech recognition must already be downloaded. Only footage with no captions of its own is transcribed (the importer's rule).
        // Retryable: once it is downloaded in Settings, Retry works.
        if (!input.simulate && checked.bundle.captions.cues.length === 0 && checked.bundle.assets.some((a) => a.hasAudio)) {
          const problem = await speech.problem(editorEnv(false, env()));
          if (problem) throw new JobFailure(`A live edit cannot start. ${problem}`, true);
        }

        // The models are checked last of the start-up checks: it calls them. Retryable: Settings are read again on each run.
        if (!input.simulate) {
          progress(0.02, "Checking the models");
          // Cancel must not wait for the calls: the job ends now and their answers are dropped.
          const cancelled = new Promise<never>((_, fail) => (signal.aborted ? fail(new Error("aborted")) : signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true })));
          const problem = await Promise.race([models(parseLLMConfig(env()), JSON.parse(readFileSync(packFile(input.pack), "utf8")) as StylePack), cancelled]);
          if (problem) throw new JobFailure(`A live edit cannot start. ${problem}`, true);
        }

        // Lines already in the file belong to an earlier attempt that this one resumes.
        const file = eventsFile(services.editsDir, job.id);
        const earlier = readEvents(file).lines;
        let fraction = 0.02;
        const tail = tailLines(
          file,
          (line, seq) => {
            const event = parseEvent(line);
            if (!event) return;
            services.bus.publish("scene", { job_id: job.id, seq, event });
            const label = event.msg;
            if (event.kind === "phase" && typeof event.phase === "string") fraction = Math.max(fraction, PHASE_PROGRESS[event.phase] ?? fraction);
            if (event.kind === "phase" || event.kind === "handoff" || event.kind === "ticket") progress(fraction, label);
          },
          earlier,
        );
        try {
          await editor({ jobDir, bundleDir, brief: input.brief, pack: input.pack, length: input.length ?? null, simulate: input.simulate, signal });
        } catch (err) {
          // Whatever stopped the editor, the scene hears that the job is over: the clock must not run on for a dead job.
          closeStream(file, signal.aborted ? "cancelled" : "failed", signal.aborted ? "Cancelled" : (err instanceof Error ? err.message : String(err)).replace(/^Maestro stopped: /, ""));
          throw err;
        } finally {
          await tail.stop();
        }

        const result = latestResult(jobDir);
        if (!result) throw new JobFailure("Maestro finished but wrote no result bundle.", true);
        const out = validateBundle(result.dir);
        if (!out.ok) throw new JobFailure(`The result bundle is not valid: ${out.errors.slice(0, 3).map((e) => `${e.at}: ${e.message}`).join("; ")}`, false);
        const { events } = readEvents(file);
        const { score, tickets, finishedEarly } = summarize(events);
        const render = join(result.dir.slice(jobDir.length + 1), out.bundle.render.path);
        const body: EditRunResult = {
          render,
          duration_s: out.bundle.render.duration / 1_000_000,
          score,
          tickets,
          escalated: tickets.filter((t) => t.status === "escalated"),
          finished_early: finishedEarly,
          revision: out.bundle.revision,
          warnings: out.warnings.length,
          unsupported: out.bundle.unsupported,
          events: events.length,
          simulated: input.simulate,
        };
        return { result: body, cost_usd: 0 };
      } catch (err) {
        if (signal.aborted || err instanceof JobFailure) throw err;
        throw new JobFailure(err instanceof Error ? err.message : String(err), true);
      }
    },
  };
}
