import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EditRunResult, MAESTRO_LIVE_ESTIMATE_USD, type SceneFrame } from "../../../../apps/studio/src/lib/contract.ts";
import { validateBundle } from "../../../../packages/bundle/src/index.ts";
import { JobFailure } from "../jobs.ts";
import { builtProject } from "../montage/built-project.fixture.ts";
import { exportBundle } from "../montage/export-bundle.ts";
import { createStudioRuntime, type StudioRuntime } from "../runtime.ts";
import { LLM_ENV_KEYS } from "../../../../packages/editor/src/llm-config.ts";
import { closeStream, createEditRunKind, editorEnv, eventsFile, footageBundle, parseEvent, PROVIDER_ENV_KEYS, spawnEditor, summarize, tailLines } from "./edit-run.ts";
import { fakeEditor, SCRIPT } from "./edit-run.fixture.ts";

const root = mkdtempSync(join(tmpdir(), "edit-run-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;

const kind = createEditRunKind({ bus: undefined as never, projectsDir: root, editsDir: root });
const parse = (input: Record<string, unknown>) => kind.parse(input);
const BUNDLE = "export/bundle-r1";

describe("edit-run input", () => {
  test("a bundle edit is simulated by default, with the ugc pack", () => {
    expect(parse({ brief: "  tighten it  ", bundle: BUNDLE })).toEqual({ brief: "tighten it", pack: "ugc-vertical", simulate: true, approved_usd: null, bundle: BUNDLE, footage: null, range: null, title: null, length: null });
    expect(parse({ brief: "x", bundle: BUNDLE, length: "medium" }).length).toBe("medium");
    for (const length of ["toString", "20-40", 5]) expect(() => parse({ brief: "x", bundle: BUNDLE, length })).toThrow(/length must be one of/);
  });

  test("exactly one source, and only a project's own bundle folder", () => {
    expect(() => parse({ brief: "x" })).toThrow(/exactly one source/);
    expect(() => parse({ brief: "x", bundle: BUNDLE, footage: "f_0123456789ab" })).toThrow(/exactly one source/);
    for (const bundle of ["../../etc", "/abs/export/bundle-r1", "export/bundle-r1/../../x", "export/other", "export/bundle-r"]) expect(() => parse({ brief: "x", bundle })).toThrow(/bundle must look like/);
    expect(() => parse({ brief: "x", footage: "../x" })).toThrow(/footage must be an id/);
  });

  test("a range is seconds of footage, never of a project's bundle", () => {
    const footage = "f_0123456789ab";
    expect(parse({ brief: "x", footage, range: [60, 95.5], title: "The turn" })).toMatchObject({ range: [60, 95.5], title: "The turn" });
    expect(() => parse({ brief: "x", bundle: BUNDLE, range: [0, 10] })).toThrow(/range needs footage/);
    for (const range of [[10], [10, 5], [-1, 5], [0, 601], ["0", "9"], "0-9"]) expect(() => parse({ brief: "x", footage, range })).toThrow(/range must be/);
    expect(() => parse({ brief: "x", footage, title: "t".repeat(121) })).toThrow(/title must be/);
  });

  test("a bad brief, pack or field is refused with words the user can act on", () => {
    expect(() => parse({ bundle: BUNDLE })).toThrow(/brief is required/);
    expect(() => parse({ brief: "x".repeat(2001), bundle: BUNDLE })).toThrow(/at most 2000/);
    expect(() => parse({ brief: "x", bundle: BUNDLE, pack: "../../x" })).toThrow(/pack must be one of/);
    expect(() => parse({ brief: "x", bundle: BUNDLE, argv: "--simulate" })).toThrow(/Unknown field/);
  });

  test("a live edit is paid, so it needs an approval that covers the estimate", () => {
    expect(() => parse({ brief: "x", bundle: BUNDLE, simulate: false })).toThrow(/paid model/);
    expect(() => parse({ brief: "x", bundle: BUNDLE, simulate: false, approved_usd: MAESTRO_LIVE_ESTIMATE_USD - 0.5 })).toThrow(/paid model/);
    const live = parse({ brief: "x", bundle: BUNDLE, simulate: false, approved_usd: MAESTRO_LIVE_ESTIMATE_USD });
    expect(live.simulate).toBe(false);
    expect(kind.quote!(live, { project_key: null })).toMatchObject({ estimate_usd: MAESTRO_LIVE_ESTIMATE_USD });
    expect(kind.quote!(parse({ brief: "x", bundle: BUNDLE }), { project_key: null })).toMatchObject({ estimate_usd: 0 });
  });
});

describe("a live edit is approved in dollars only where it is billed per call", () => {
  const live = { brief: "x", bundle: BUNDLE, simulate: false };
  const on = (llm: Record<string, string>) => createEditRunKind({ bus: undefined as never, projectsDir: root, editsDir: root, env: () => llm });

  test("Claude and OpenAI (and an unknown name) still need the approval, and quote the ceiling", () => {
    for (const MAESTRO_LLM of ["anthropic", "openai", "Nonsense"]) {
      const k = on({ MAESTRO_LLM });
      expect(() => k.parse(live)).toThrow(/paid model/);
      expect(k.quote!(k.parse({ ...live, approved_usd: MAESTRO_LIVE_ESTIMATE_USD }), { project_key: null })).toMatchObject({ estimate_usd: MAESTRO_LIVE_ESTIMATE_USD });
    }
    expect(() => on({}).parse(live)).toThrow(/paid model/);
  });

  test("ChatGPT subscription, Ollama Cloud, Pi and the local model need no approval and quote nothing", () => {
    for (const [MAESTRO_LLM, label] of [["chatgpt", /plan's limits/], ["ollama", /plan's limits/], ["pi", /plan's limits/], ["ollama-local", /Free, runs on this computer/]] as const) {
      const k = on({ MAESTRO_LLM });
      const input = k.parse(live);
      expect(input.simulate).toBe(false);
      expect(input.approved_usd).toBeNull();
      const q = k.quote!(input, { project_key: null }) as { estimate_usd: number; breakdown: { label: string }[] };
      expect(q.estimate_usd).toBe(0);
      expect(q.breakdown[0]!.label).toMatch(label);
      expect(k.parse({ ...live, approved_usd: 5 }).approved_usd).toBe(5);
    }
  });

  test("agents on different providers are billed by the strictest: one per-call agent means the approval, plan beats free", () => {
    const mixed = (env: Record<string, string>) => on({ MAESTRO_LLM: "chatgpt", ...env });
    expect(() => mixed({ MAESTRO_MODEL_CRITIC: "anthropic/claude-opus-5-5" }).parse(live)).toThrow(/paid model/);
    expect(mixed({ MAESTRO_MODEL_CRITIC: "ollama/kimi-k3.1-pro" }).parse(live).approved_usd).toBeNull();
    const local = on({ MAESTRO_LLM: "ollama-local", MAESTRO_MODEL_CUTTER: "chatgpt/gpt-6.1-terra" });
    expect((local.quote!(local.parse(live), { project_key: null }) as { breakdown: { label: string }[] }).breakdown[0]!.label).toMatch(/plan's limits/);
    const free = on({ MAESTRO_LLM: "ollama-local", MAESTRO_MODEL_CUTTER: "ollama-local/qwen3-vl:2b" });
    expect((free.quote!(free.parse(live), { project_key: null }) as { breakdown: { label: string }[] }).breakdown[0]!.label).toMatch(/Free/);
  });

  test("the provider is read when the job is made, so the saved Settings change the answer with no restart", () => {
    let llm: Record<string, string> = { MAESTRO_LLM: "anthropic" };
    const k = createEditRunKind({ bus: undefined as never, projectsDir: root, editsDir: root, env: () => llm });
    expect(() => k.parse(live)).toThrow(/paid model/);
    llm = { MAESTRO_LLM: "ollama" };
    expect(k.parse(live).simulate).toBe(false);
  });
});

describe("the editor child's environment", () => {
  const parent = { PATH: "/bin", HOME: "/h", LANG: "C", ANTHROPIC_API_KEY: "sk-a", OPENAI_API_KEY: "sk-o", MAESTRO_LLM: "x", APIFY_TOKEN: "t", HTTPS_PROXY: "http://p" };

  test("a simulated run gets tool locations and no provider setting at all", () => {
    expect(editorEnv(true, parent)).toEqual({ PATH: "/bin", HOME: "/h", LANG: "C" });
  });

  test("a live run also gets exactly the names in PROVIDER_ENV_KEYS, and never a proxy or another provider's token", () => {
    const env = editorEnv(false, parent);
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", ...PROVIDER_ENV_KEYS.filter((k) => k in parent)].sort());
    expect(env.APIFY_TOKEN).toBeUndefined();
    expect(env.HTTPS_PROXY).toBeUndefined();
  });

  test("the provider names are exactly the editor's LLM_ENV_KEYS, so a new provider setting reaches the child with no change here", () => {
    expect([...PROVIDER_ENV_KEYS].sort()).toEqual([...LLM_ENV_KEYS].sort());
    const all = Object.fromEntries(LLM_ENV_KEYS.map((k) => [k, `v-${k}`]));
    expect(editorEnv(false, { PATH: "/bin", ...all })).toEqual({ PATH: "/bin", ...all });
    expect(editorEnv(true, { PATH: "/bin", ...all })).toEqual({ PATH: "/bin" });
  });
});

describe("the real runner reads its provider settings when each run starts", () => {
  // `edit` loads the provider before touching the bundle, so a variable it dislikes is named in the error: proof of what reached the child.
  const attempt = (provider: string) => {
    const env = { ...process.env, MAESTRO_LLM: provider };
    return spawnEditor(() => env)({ jobDir: root, bundleDir: root, brief: "x", pack: "ugc-vertical", length: null, simulate: false, signal: new AbortController().signal });
  };
  test("a change made between two runs is seen by the second, with no restart", async () => {
    await expect(attempt("first-nonsense")).rejects.toThrow(/unknown LLM provider "first-nonsense"/);
    await expect(attempt("second-nonsense")).rejects.toThrow(/unknown LLM provider "second-nonsense"/);
  });
});

describe("following events.ndjson", () => {
  test("reports whole lines in order, waits for the rest of a half-written line, skips what an earlier attempt wrote", async () => {
    const file = join(root, "tail.ndjson");
    writeFileSync(file, "old1\nold2\n");
    const seen: Array<[string, number]> = [];
    const tail = tailLines(file, (l, i) => seen.push([l, i]), 2, 10);
    appendFileSync(file, "a\nb");
    await new Promise((r) => setTimeout(r, 60));
    expect(seen).toEqual([["a", 2]]);
    appendFileSync(file, "\nc\n");
    await tail.stop();
    expect(seen).toEqual([["a", 2], ["b", 3], ["c", 4]]);
  });

  test("a line that is not a SceneEvent is not one", () => {
    expect(parseEvent("not json")).toBeNull();
    expect(parseEvent(JSON.stringify({ t: "x", kind: "rm -rf", msg: "m" }))).toBeNull();
    expect(parseEvent(JSON.stringify({ kind: "phase", msg: "m" }))).toBeNull();
    expect(parseEvent(JSON.stringify(SCRIPT[1]))).toMatchObject({ kind: "phase" });
  });

  test("the score is the Critic's last, and a ticket is as it stands at the end", () => {
    const fixed = { ...SCRIPT[4]!, ticket: { ...(SCRIPT[4] as { ticket: object }).ticket, status: "fixed" } };
    const sum = summarize([...SCRIPT, fixed] as never);
    expect(sum.score).toBe(81);
    expect(sum.tickets).toEqual([{ id: "t1", agent: "cutter", rubricRef: "cap-len", note: "Caption too long", status: "fixed" }]);
  });
});

describe("running an edit job", () => {
  let rt: StudioRuntime;
  let projectsDir: string;
  let key: string;
  const calls: Parameters<ReturnType<typeof fakeEditor>>[0][] = [];
  const scenes: SceneFrame[] = [];

  async function boot(editor: ReturnType<typeof fakeEditor>, name: string) {
    const built = await builtProject(root, name);
    projectsDir = built.projectsDir;
    key = built.key;
    await exportBundle(key, { projectsDir });
    rt = createStudioRuntime({ projectsDir, editsDir: join(root, `${name}-edits`), editor });
    scenes.length = 0;
    rt.bus.subscribe((e) => e.type === "scene" && scenes.push(e.data));
  }
  const queue = (extra: Record<string, unknown> = {}) => rt.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "Tighten it", bundle: BUNDLE, ...extra } });

  beforeAll(async () => {
    await boot(fakeEditor({ calls }), "run");
  });
  afterAll(() => rt.close());

  test("a bundle goes in, the SceneEvents stream out in order, and the result render is recorded", async () => {
    const job = await rt.runner.wait((await queue()).id);
    expect(job.state).toBe("succeeded");
    expect(job.provider).toBe("maestro");
    expect(job.cost_usd).toBe(0);
    const result = job.result as EditRunResult;
    expect(result).toMatchObject({ score: 81, revision: 2, events: SCRIPT.length, simulated: true, duration_s: 8, unsupported: ["a note the editor carried"] });
    expect(result.escalated.map((t) => t.id)).toEqual(["t1"]);
    expect(existsSync(join(rt.editsDir, job.id, result.render))).toBe(true);

    expect(scenes.map((s) => s.seq)).toEqual(SCRIPT.map((_, i) => i));
    expect(scenes.every((s) => s.job_id === job.id)).toBe(true);
    expect(scenes.map((s) => s.event.kind)).toEqual(SCRIPT.map((e) => e.kind));
    // The runner got the editor the project's own exported bundle, the brief, the pack and the simulate flag.
    const call = calls.at(-1)!;
    expect(call).toMatchObject({ brief: "Tighten it", pack: "ugc-vertical", simulate: true });
    expect(call.bundleDir).toBe(join(projectsDir, key, "export", "bundle-r1"));
    expect(validateBundle(call.bundleDir).ok).toBe(true);
  });

  test("the progress label follows the phases", async () => {
    const labels: string[] = [];
    const off = rt.bus.subscribe((e) => e.type === "job" && e.data.state === "running" && e.data.progress_label && labels.push(e.data.progress_label));
    await rt.runner.wait((await queue()).id);
    off();
    expect(labels).toContain("Ingest.");
    expect(labels).toContain("Critique.");
  });

  test("a bundle path that points outside the project, or is gone, fails the job and says so", async () => {
    const gone = await rt.runner.wait((await queue({ bundle: "export/bundle-r99" })).id);
    expect(gone.state).toBe("failed");
    expect(gone.error).toContain("gone from the project");
    expect(gone.retryable).toBe(false);
  });

  test("a failed editor fails the job with its reason, and a retry resumes with seq numbers that carry on", async () => {
    let attempt = 0;
    const editor = fakeEditor({ events: 3, before: () => { if (++attempt === 1) throw new JobFailure("Maestro stopped: the model refused", true); } });
    const shared = [] as SceneFrame[];
    const rt2 = createStudioRuntime({ projectsDir, editsDir: join(root, "retry-edits"), editor });
    rt2.bus.subscribe((e) => e.type === "scene" && shared.push(e.data));
    const job = await rt2.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } });
    const failed = await rt2.runner.wait(job.id);
    expect(failed).toMatchObject({ state: "failed", retryable: true, error: "Maestro stopped: the model refused" });
    // The first attempt wrote nothing; the second writes 3 events. Seeded as an earlier attempt's lines:
    mkdirSync(join(rt2.editsDir, job.id, "project", "run"), { recursive: true });
    writeFileSync(eventsFile(rt2.editsDir, job.id), `${JSON.stringify(SCRIPT[0])}\n${JSON.stringify(SCRIPT[1])}\n`);
    rt2.runner.retry(job.id);
    const done = await rt2.runner.wait(job.id);
    expect(done.state).toBe("succeeded");
    // Two lines were already there, so the three new ones are seq 2, 3, 4.
    expect(shared.map((s) => s.seq)).toEqual([2, 3, 4]);
    expect(readFileSync(eventsFile(rt2.editsDir, job.id), "utf8").trim().split("\n")).toHaveLength(5);
    rt2.close();
  });

  test("a job that failed after drafts were reviewed finishes early, and the result and the page say so", async () => {
    const note = "Captioner failed: glm-5.3-flash did not call the submit tool. Finished with draft 1, score 76.";
    const script = SCRIPT.map((e) => (e.kind === "job.done" ? { ...e, score: 76, note, msg: "The job finished early." } : e)) as typeof SCRIPT;
    const rt5 = createStudioRuntime({ projectsDir, editsDir: join(root, "early-edits"), editor: fakeEditor({ script }) });
    const job = await rt5.runner.wait((await rt5.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } })).id);
    expect(job.state).toBe("succeeded");
    expect(job.result as EditRunResult).toMatchObject({ score: 76, finished_early: note });
    rt5.close();
    // An ordinary finish carries none.
    expect(((await rt.runner.wait((await queue()).id)).result as EditRunResult).finished_early).toBeNull();
  });

  test("a job that shipped an unreviewed draft reports no score and says why", async () => {
    const note = "Captioner failed: glm-5.3-flash did not call the submit tool. No draft was reviewed, so this cut has no score. Finished with the latest cut, without captions.";
    const script = SCRIPT.map((e) => (e.kind === "job.done" ? { ...e, score: null, note, msg: "The job finished early with no score." } : e)) as unknown as typeof SCRIPT;
    const rt6 = createStudioRuntime({ projectsDir, editsDir: join(root, "unreviewed-edits"), editor: fakeEditor({ script }) });
    const job = await rt6.runner.wait((await rt6.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } })).id);
    expect(job.state).toBe("succeeded");
    expect(job.result as EditRunResult).toMatchObject({ score: null, finished_early: note });
    rt6.close();
  });

  test("an editor that dies without ending its stream gets job.stopped from the server, and the live stream hears it", async () => {
    const seen: SceneFrame[] = [];
    // Writes three events, then the process is killed (it throws, the way spawnEditor does for a non-zero exit).
    const editor = fakeEditor({ events: 3 });
    const dying = createStudioRuntime({ projectsDir, editsDir: join(root, "die-edits"), editor: async (run) => { await editor(run); throw new JobFailure("Maestro stopped: the editor was killed", true); } });
    dying.bus.subscribe((e) => e.type === "scene" && seen.push(e.data));
    const job = await dying.runner.wait((await dying.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } })).id);
    expect(job.state).toBe("failed");
    const lines = readFileSync(eventsFile(dying.editsDir, job.id), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.kind)).toEqual([...SCRIPT.slice(0, 3).map((e) => e.kind), "job.stopped"]);
    expect(lines.at(-1)).toMatchObject({ outcome: "failed", reason: "the editor was killed" });
    expect(seen.at(-1)!.event).toMatchObject({ kind: "job.stopped", outcome: "failed" });
    expect(seen.at(-1)!.seq).toBe(3);
    dying.close();
  });

  test("a cancelled job ends its stream with job.stopped, cancelled", async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const editor = fakeEditor({ events: 2, before: (run) => new Promise<void>((_, reject) => { started(); run.signal.addEventListener("abort", () => reject(new Error("aborted"))); }) });
    // The editor writes events only after `before`, so seed the file the way a running editor would have.
    const rt7 = createStudioRuntime({ projectsDir, editsDir: join(root, "cancel2-edits"), editor });
    const job = await rt7.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } });
    await running;
    mkdirSync(join(rt7.editsDir, job.id, "project", "run"), { recursive: true });
    writeFileSync(eventsFile(rt7.editsDir, job.id), `${JSON.stringify(SCRIPT[0])}\n${JSON.stringify(SCRIPT[1])}\n`);
    rt7.runner.cancel(job.id);
    await rt7.runner.idle();
    const lines = readFileSync(eventsFile(rt7.editsDir, job.id), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.at(-1)).toMatchObject({ kind: "job.stopped", outcome: "cancelled", reason: "Cancelled" });
    rt7.close();
  });

  test("a stream the editor already ended is not ended twice, and a file with no events is left alone", () => {
    const file = join(root, "closed-events.ndjson");
    writeFileSync(file, `${JSON.stringify(SCRIPT[0])}\n${JSON.stringify({ t: SCRIPT[0]!.t, kind: "job.stopped", msg: "m", outcome: "failed", reason: "r" })}\n`);
    closeStream(file, "failed", "again");
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
    const none = join(root, "no-events.ndjson");
    closeStream(none, "failed", "x");
    expect(existsSync(none)).toBe(false);
    // A retry's file: an old ending, then a new start with nothing after it, is open again and gets closed.
    writeFileSync(file, `${readFileSync(file, "utf8")}${JSON.stringify(SCRIPT[0])}\n`);
    closeStream(file, "cancelled", "Cancelled");
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(4);
  });

  test("a live edit starts only when every provider its agents use is ready, and a refusal names the ones that are not", async () => {
    const calls2: unknown[] = [];
    const live = (env: Record<string, string>) => createStudioRuntime({ projectsDir, editsDir: join(root, "live-edits"), editor: fakeEditor({ calls: calls2 as never }), llmEnv: () => env, models: async () => null });
    const input = { brief: "x", bundle: BUNDLE, simulate: false, approved_usd: MAESTRO_LIVE_ESTIMATE_USD };
    // Claude has a key, OpenAI (the Critic) has none: the run is refused, naming OpenAI and not Claude, and the editor never starts.
    const half = live({ MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: "sk-ant-0123456789", MAESTRO_MODEL_CRITIC: "openai/gpt-5" });
    const refused = await half.runner.wait((await half.runner.enqueue({ kind: "edit-run", project_key: key, input })).id);
    expect(refused).toMatchObject({ state: "failed", retryable: false });
    expect(refused.error).toContain("OpenAI: OPENAI_API_KEY is not set");
    expect(refused.error).not.toContain("Claude");
    expect(calls2).toHaveLength(0);
    half.close();
    // Both keys set: it starts, and the editor is told this is a live run.
    const both = live({ MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: "sk-ant-0123456789", OPENAI_API_KEY: "sk-test-0123456789", MAESTRO_MODEL_CRITIC: "openai/gpt-5" });
    const ok = await both.runner.wait((await both.runner.enqueue({ kind: "edit-run", project_key: key, input })).id);
    expect(ok.state).toBe("succeeded");
    expect(calls2).toHaveLength(1);
    expect(calls2[0]).toMatchObject({ simulate: false });
    both.close();
    // Settings the editor cannot read stop it with the reason.
    const bad = live({ MAESTRO_MODEL_CRITIC: "ollama-local/qwen3-vl:4b", OLLAMA_HOST: "10.0.0.5:11434" });
    const stopped = await bad.runner.wait((await bad.runner.enqueue({ kind: "edit-run", project_key: key, input })).id);
    expect(stopped.error).toMatch(/cannot start.*must run on this computer/);
    bad.close();
    // A simulated edit needs no provider at all.
    const sim = live({});
    expect((await sim.runner.wait((await sim.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } })).id)).state).toBe("succeeded");
    sim.close();
  });

  test("a live edit stops, retryably and before the editor starts, when a model fails its check; a clean check lets it run", async () => {
    const ran: unknown[] = [];
    const asked: { agents: string[]; pack: string }[] = [];
    const answer = { problem: "The Captioner (Claude, claude-haiku-5-5) failed the model check: its answer did not fit." };
    const rt = createStudioRuntime({
      projectsDir, editsDir: join(root, "models-edits"), editor: fakeEditor({ calls: ran as never }),
      llmEnv: () => ({ MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: "sk-ant-0123456789" }),
      models: async (config, pack) => (asked.push({ agents: Object.keys(config.roles), pack: pack.name }), answer.problem || null),
    });
    const input = { brief: "x", bundle: BUNDLE, simulate: false, approved_usd: MAESTRO_LIVE_ESTIMATE_USD };
    const job = await rt.runner.wait((await rt.runner.enqueue({ kind: "edit-run", project_key: key, input })).id);
    expect(job).toMatchObject({ state: "failed", retryable: true, error: `A live edit cannot start. ${answer.problem}` });
    expect(ran).toHaveLength(0);
    expect(asked).toEqual([{ agents: ["storyEditor", "cutter", "captioner", "critic"], pack: "UGC Vertical" }]);
    answer.problem = "";
    rt.runner.retry(job.id);
    expect((await rt.runner.wait(job.id)).state).toBe("succeeded");
    expect(ran).toHaveLength(1);
    // A simulated edit never asks.
    asked.length = 0;
    await rt.runner.wait((await rt.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } })).id);
    expect(asked).toHaveLength(0);
    rt.close();
  });

  test("cancelling during the model check ends the job at once, without waiting for the calls", async () => {
    let asked!: () => void;
    const checking = new Promise<void>((r) => (asked = r));
    const ran: unknown[] = [];
    const rt = createStudioRuntime({
      projectsDir, editsDir: join(root, "models-cancel-edits"), editor: fakeEditor({ calls: ran as never }),
      llmEnv: () => ({ MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: "sk-ant-0123456789" }),
      models: () => (asked(), new Promise<never>(() => {})),   // a check that never answers
    });
    const job = await rt.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE, simulate: false, approved_usd: MAESTRO_LIVE_ESTIMATE_USD } });
    await checking;
    rt.runner.cancel(job.id);
    await rt.runner.idle();
    expect(rt.runner.get(job.id)?.state).toBe("canceled");
    expect(ran).toHaveLength(0);
    rt.close();
  });

  describe("speech recognition is checked before a live edit that has to transcribe", () => {
    const needsFfmpeg = hasFfmpeg ? test : test.skip;
    const NOT_READY = 'Speech recognition is not downloaded yet (it needs faster-whisper and the Whisper "tiny" model). Open Settings and press "Download speech recognition".';
    const env = { MAESTRO_LLM: "anthropic", ANTHROPIC_API_KEY: "sk-ant-0123456789", ATELIER_WHISPER_MODEL: "tiny" };
    const live = { brief: "x", simulate: false, approved_usd: MAESTRO_LIVE_ESTIMATE_USD };
    function setup(name: string) {
      const asked: NodeJS.ProcessEnv[] = [];
      const ran: unknown[] = [];
      const state = { cached: false };
      const speech = { problem: async (e: NodeJS.ProcessEnv) => (asked.push(e), state.cached ? null : NOT_READY), download: async () => undefined };
      const rt = createStudioRuntime({ projectsDir, editsDir: join(root, name), editor: fakeEditor({ calls: ran as never }), llmEnv: () => env, speech, models: async () => null });
      return { rt, asked, ran, state };
    }

    needsFfmpeg("footage with no captions is refused, plainly and retryably, before the editor starts; Retry works once it is downloaded", async () => {
      const { rt, asked, ran, state } = setup("speech-edits");
      const folder = join(rt.editsDir, "footage", "f_0123456789ab");
      mkdirSync(folder, { recursive: true });
      Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=30:duration=1", "-f", "lavfi", "-i", "sine=frequency=220:duration=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", join(folder, "footage.mp4")]);
      const job = await rt.runner.wait((await rt.runner.enqueue({ kind: "edit-run", input: { ...live, footage: "f_0123456789ab" } })).id);
      expect(job).toMatchObject({ state: "failed", retryable: true, error: `A live edit cannot start. ${NOT_READY}` });
      expect(ran).toHaveLength(0);
      expect(asked[0]!.ATELIER_WHISPER_MODEL).toBe("tiny");
      state.cached = true;
      rt.runner.retry(job.id);
      expect((await rt.runner.wait(job.id)).state).toBe("succeeded");
      expect(ran).toHaveLength(1);
      rt.close();
    });

    needsFfmpeg("a range edits only those seconds of the footage", async () => {
      const { rt, ran, state } = setup("range-edits");
      state.cached = true;
      const folder = join(rt.editsDir, "footage", "f_0123456789ab");
      mkdirSync(folder, { recursive: true });
      Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30:duration=8", "-f", "lavfi", "-i", "sine=frequency=220:duration=8", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", join(folder, "footage.mp4")]);
      const job = await rt.runner.wait((await rt.runner.enqueue({ kind: "edit-run", input: { ...live, footage: "f_0123456789ab", range: [2.5, 5.5] } })).id);
      expect(job).toMatchObject({ state: "succeeded", error: null });
      const bundle = validateBundle((ran[0] as { bundleDir: string }).bundleDir);
      expect(bundle.ok && Math.abs(bundle.bundle.render.duration / 1e6 - 3) < 0.1).toBe(true);
      expect(readdirSync(folder)).toEqual(["footage.mp4"]);
      rt.close();
    });

    test("a simulated edit and a project bundle that brings its own captions never ask", async () => {
      const { rt, asked, ran } = setup("speech-quiet-edits");
      await rt.runner.wait((await rt.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } })).id);
      expect((await rt.runner.wait((await rt.runner.enqueue({ kind: "edit-run", project_key: key, input: { ...live, bundle: BUNDLE } })).id)).state).toBe("succeeded");
      expect(ran).toHaveLength(2);
      expect(asked).toHaveLength(0);
      rt.close();
    });
  });

  test("cancel stops the editor and leaves the job canceled", async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    let aborted = false;
    const editor = fakeEditor({ before: (run) => new Promise<void>((_, reject) => { started(); run.signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }); }) });
    const rt3 = createStudioRuntime({ projectsDir, editsDir: join(root, "cancel-edits"), editor });
    const job = await rt3.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "x", bundle: BUNDLE } });
    await running;
    expect(rt3.runner.cancel(job.id).state).toBe("canceled");
    await rt3.runner.idle();
    expect(aborted).toBe(true);
    expect(rt3.runner.get(job.id)!.state).toBe("canceled");
    rt3.close();
  });

  test("one edit at a time", async () => {
    let live = 0;
    let peak = 0;
    const editor = fakeEditor({ before: async () => { peak = Math.max(peak, ++live); await new Promise((r) => setTimeout(r, 30)); live--; } });
    const rt4 = createStudioRuntime({ projectsDir, editsDir: join(root, "lane-edits"), editor });
    const a = await rt4.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "a", bundle: BUNDLE } });
    const b = await rt4.runner.enqueue({ kind: "edit-run", project_key: key, input: { brief: "b", bundle: BUNDLE } });
    await Promise.all([rt4.runner.wait(a.id), rt4.runner.wait(b.id)]);
    expect(peak).toBe(1);
    rt4.close();
  });
});

describe("footage", () => {
  const needsFfmpeg = hasFfmpeg ? test : test.skip;

  needsFfmpeg("an imported video becomes a bundle the importer accepts, with its audio on its own track", async () => {
    const clip = join(root, "talk.mp4");
    Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=220:duration=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", clip]);
    const out = join(root, "footage-bundle");
    await footageBundle(clip, out, "maestro-test");
    const checked = validateBundle(out);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.bundle).toMatchObject({ producedBy: "studio", canvas: { width: 320, height: 568 }, frameRate: { num: 30, den: 1 } });
    expect(checked.bundle.tracks.map((t) => `${t.id}:${t.items.length}`)).toEqual(["video:1", "voice:1"]);
    expect(checked.bundle.tracks[0]!.items[0]!.srcOut).toBeGreaterThan(1_900_000);
    expect(checked.bundle.captions.cues).toEqual([]);
  });

  needsFfmpeg("a WebM import still gets an MP4 render", async () => {
    const clip = join(root, "talk.webm");
    Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=30:duration=1", "-f", "lavfi", "-i", "sine=frequency=220:duration=1", "-c:v", "libvpx-vp9", "-c:a", "libopus", "-shortest", clip]);
    const out = join(root, "webm-bundle");
    await footageBundle(clip, out, "maestro-webm");
    const checked = validateBundle(out);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.bundle.render.path).toBe("render/render.mp4");
  });
});
