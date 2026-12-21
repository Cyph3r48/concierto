/**
 * Drives the real built app in headless Chromium to check that a Maestro edit always ends cleanly, and that speech recognition
 * can be downloaded from Settings:
 *   bun run scripts/e2e/finish-shots.ts <outDir>
 *
 * The Studio server runs in this process with a stand-in editor (so no model, no key, no network) and a stand-in for uv.
 * Every ending is opened in the Maestro tab, and the Control Room's clock is read twice, seconds apart: it must not move after
 * done, failed or cancelled, and it must move while the job runs. Needs `bun run build`, playwright-core and a Chromium (CHROME_PATH).
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job } from "../../apps/studio/src/lib/contract.ts";
import { JobFailure } from "../../src/lib/studio/jobs.ts";
import { fakeEditor } from "../../src/lib/studio/kinds/edit-run.fixture.ts";
import type { EditorRunner } from "../../src/lib/studio/kinds/edit-run.ts";
import { fakePi } from "../../packages/editor/test/fake-llm.ts";
import type { SpeechTools } from "../../packages/editor/src/speech.ts";
import { createStudioServer } from "../../src/tools/studio/ui.ts";

const out = process.argv[2];
if (!out) throw new Error("usage: finish-shots.ts <outDir>");
mkdirSync(out, { recursive: true });

const require = createRequire(import.meta.url);
const roots = ["/usr/lib/node_modules/@playwright/cli/node_modules", "/usr/local/lib/node_modules"];
let chromium: { launch(o: object): Promise<any> } | undefined;
for (const root of roots) for (const pkg of ["playwright-core", "playwright"]) if (!chromium) try { chromium = require(join(root, pkg)).chromium; } catch { /* next */ }
if (!chromium) throw new Error("playwright-core not found");

const failures: string[] = [];
const check = (ok: boolean, what: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures.push(what);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const work = mkdtempSync(join(tmpdir(), "finish-shots-"));
// No real key, login or Ollama is touched: a fake `pi` first on PATH, Ollama pointed at a closed port, one fake Anthropic key (only its presence is read).
const pi = fakePi();
process.env.PATH = `${pi.bin}:${process.env.PATH}`;
process.env.OLLAMA_HOST = "127.0.0.1:1";
process.env.ANTHROPIC_API_KEY = "sk-ant-finish-shots-0123456789";

// ---- the stand-in editor: it writes SceneEvents as they happen (stamped now), then ends the way its brief says ----------------
const stamp = () => new Date().toISOString();
const PHASES = ["ingest", "story", "cut", "captions", "critique"] as const;
const editor: EditorRunner = async (run) => {
  mkdirSync(join(run.jobDir, "project", "run"), { recursive: true });
  const file = join(run.jobDir, "project", "run", "events.ndjson");
  const write = (e: { kind: string; msg: string; [k: string]: unknown }) => appendFileSync(file, `${JSON.stringify({ t: stamp(), ...e })}\n`);
  write({ kind: "job.start", plan: [{ phase: "ingest", agents: ["archivist"] }], duration: 8, msg: "The job starts." });
  for (const phase of PHASES) {
    write({ kind: "phase", phase, msg: `Phase: ${phase}.` });
    await sleep(250);
  }
  const how = run.brief;
  if (how.startsWith("hang")) {
    await new Promise<void>((_, reject) => run.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  }
  if (how.startsWith("fail")) throw new JobFailure("Maestro stopped: the Captioner's model failed twice and no draft had been reviewed", true);
  // The two jobs that finish write their result bundle first, as the real finish hook does, then say job.done.
  await fakeEditor({ script: [] })(run);
  const early = how.startsWith("early");
  write({
    kind: "job.done", score: early ? 76 : 81,
    ...(early ? { note: "Captioner failed: glm-5.3-flash did not call the submit tool. Finished with draft 1, score 76." } : {}),
    msg: early ? "The job finished early with a score of 76/100." : "The job is done with a final score of 81/100.",
  });
};

// ---- the stand-in for uv: not downloaded until the download has run --------------------------------------------------------
const speech = { cached: false };
const fakeSpeech: SpeechTools = {
  problem: async () => (speech.cached ? null : 'Speech recognition is not downloaded yet (it needs faster-whisper and the Whisper "small" model). Open Settings and press "Download speech recognition", or run "bun run setup:speech" once while you are online.'),
  download: async (_env, onLine) => {
    for (const pct of [8, 22, 41, 63, 85, 100]) {
      onLine(`model.bin: ${String(pct).padStart(3)}%|${"#".repeat(Math.round(pct / 5))}`);
      await sleep(500);
    }
    speech.cached = true;
  },
};

const server = createStudioServer({ port: 0, projectsDir: join(work, "projects"), watch: false, dbPath: ":memory:", libraryDir: join(work, "library"), editsDir: join(work, "edits"), settingsFile: join(work, "settings.json"), services: { editor, speech: fakeSpeech, models: async () => null } });
const api = (path: string, init: RequestInit = {}) => fetch(`${server.url}${path}`, { ...init, headers: { "content-type": "application/json", origin: server.url, ...init.headers } });
const queue = async (brief: string, extra: Record<string, unknown> = {}) => ((await (await api("/api/jobs", { method: "POST", body: JSON.stringify({ kind: "edit-run", input: { brief, footage: "f_0123456789ab", ...extra } }) })).json()) as { job: Job }).job;

// One tiny clip to edit: the stand-in editor never reads it, but the server wraps it as a bundle first.
const folder = join(work, "edits", "footage", "f_0123456789ab");
mkdirSync(folder, { recursive: true });
const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=220:duration=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", join(folder, "footage.mp4")]);
if (made.exitCode !== 0) throw new Error("ffmpeg could not make the test clip");

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-color-profile=srgb", "--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(String(e)));
page.on("console", (m: { type(): string; text(): string }) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));

const hud = () => page.evaluate(() => ({ phase: document.querySelector(".cr-phase")?.textContent ?? "", clock: document.querySelector(".cr-clock")?.textContent ?? "", panel: document.querySelector(".cr-panel")?.textContent ?? "", snap: (window as any).__crew?.snapshot() }));
const shot = (name: string) => page.screenshot({ path: join(out, `${name}.png`), fullPage: false, timeout: 120_000 });
async function openJob(job: Job) {
  await page.goto(`${server.url}/maestro/${job.id}?shells=3`, { waitUntil: "load" });
  await page.waitForFunction(() => (window as any).__crew != null, null, { timeout: 30_000 });
  await sleep(1200);
}
// Reads the HUD clock, waits, reads again. A stopped clock reads the same twice; a running one does not.
async function clockMoves(seconds = 3) {
  const a = await hud();
  await sleep(seconds * 1000);
  const b = await hud();
  return { a, b, moved: a.clock !== b.clock };
}

try {
  // ---- 1. A running job: the control. Its clock runs; cancelling it stops the clock and says why. ---------------------------
  const running = await queue("hang until cancelled");
  await openJob(running);
  const live = await clockMoves(2);
  check(live.moved && !live.b.snap.done && live.b.snap.stopped === null, "running: the clock runs while the job runs", `${live.a.clock} then ${live.b.clock}, phase "${live.b.phase}"`);
  await shot("1-running");
  await api(`/api/jobs/${running.id}/cancel`, { method: "POST", body: "{}" });
  await page.waitForFunction(() => (window as any).__crew?.snapshot().stopped != null, null, { timeout: 90_000 });
  await sleep(1500);
  const cancelled = await clockMoves();
  check(!cancelled.moved && cancelled.b.snap.stopped === "cancelled" && /^stopped/i.test(cancelled.b.phase) && /cancel/i.test(cancelled.b.phase), "cancelled: the live page stops its clock and the HUD says stopped, cancelled", `${cancelled.a.clock} then ${cancelled.b.clock}; "${cancelled.b.phase}"`);
  await shot("2-cancelled-live");
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => (window as any).__crew?.snapshot().stopped != null, null, { timeout: 90_000 });
  const reCancelled = await clockMoves();
  check(!reCancelled.moved && reCancelled.b.snap.stopped === "cancelled", "cancelled: reopening the page shows the same stopped HUD and a frozen clock", `${reCancelled.a.clock} then ${reCancelled.b.clock}`);

  // ---- 2. A failed job: the editor died, the server ended its stream, the page stops ---------------------------------------
  const failed = await queue("fail with the editor dying");
  await server.app.runner.wait(failed.id);
  await openJob(failed);
  await page.waitForFunction(() => (window as any).__crew?.snapshot().stopped != null, null, { timeout: 90_000 });
  const f = await clockMoves();
  check(!f.moved && f.b.snap.stopped === "failed" && /stopped · .*Captioner/.test(f.b.phase), "failed: the HUD says stopped with the reason, and the clock is frozen", `${f.a.clock} then ${f.b.clock}; "${f.b.phase}"`);
  check((await hud()).panel === "Stopped" && f.b.snap.bots && Object.values(f.b.snap.bots).every((s) => s === "idle"), "failed: the crew has stood down", JSON.stringify(f.b.snap.bots));
  await shot("3-failed");

  // ---- 3. A job that never started: no events at all, so the page itself ends the scene -------------------------------------
  // (a live edit of footage, refused before the editor starts because speech recognition is not downloaded yet)
  const never = await queue("a live edit that cannot start", { simulate: false, approved_usd: 2 });
  await server.app.runner.wait(never.id);
  await openJob(never);
  await page.waitForFunction(() => (window as any).__crew?.snapshot().stopped != null, null, { timeout: 90_000 });
  const n = await clockMoves(2);
  const neverJob = (await (await api(`/api/jobs/${never.id}`)).json()) as { job: Job };
  check(!n.moved && n.b.snap.stopped === "failed" && neverJob.job.state === "failed", "never started: a job with no event file still shows stopped and a stopped clock", `"${n.b.phase}"; job error: ${neverJob.job.error?.slice(0, 80)}`);
  await shot("4-never-started");

  // ---- 4. A job that finishes: the clock stops at job.done ---------------------------------------------------------------------
  const done = await queue("finish normally");
  const doneJob = await server.app.runner.wait(done.id);
  check(doneJob.state === "succeeded", "done: the stand-in edit succeeded", doneJob.error ?? "");
  await openJob(done);
  await page.waitForFunction(() => (window as any).__crew?.snapshot().done === true, null, { timeout: 90_000 });
  const d = await clockMoves(4);
  check(!d.moved && /^done · score 81$/.test(d.b.phase), "done: the clock is frozen after job.done too, and the HUD says done with the score", `${d.a.clock} then ${d.b.clock}; "${d.b.phase}"`);
  check((await page.locator(".maestro-early").count()) === 0, "done: an ordinary finish shows no early-finish notice");
  await shot("5-done");

  // ---- 5. A job that finished early: done, with the failure named on the page and in the result --------------------------------
  const early = await queue("early finish after a failure");
  await server.app.runner.wait(early.id);
  await openJob(early);
  await page.waitForFunction(() => (window as any).__crew?.snapshot().done === true, null, { timeout: 90_000 });
  await page.waitForSelector(".maestro-early", { timeout: 90_000 });
  const e = await clockMoves(3);
  const banner = await page.locator(".maestro-early").innerText();
  const earlyJob = ((await (await api(`/api/jobs/${early.id}`)).json()) as { job: Job }).job;
  check(!e.moved && /finished early/.test(e.b.phase), "early finish: the HUD says finished early and the clock is frozen", `"${e.b.phase}"`);
  check(/Finished early/.test(banner) && /Captioner failed.*draft 1, score 76/.test(banner) && (earlyJob.result as { finished_early: string }).finished_early.includes("draft 1, score 76"), "early finish: the job page shows what failed and which draft shipped, and the job result carries it", banner.replace(/\s+/g, " "));
  await shot("6-finished-early");
  await page.goto(`${server.url}/maestro`, { waitUntil: "load" });
  await page.waitForSelector(".maestro-row", { timeout: 90_000 });
  check((await page.locator(".maestro-row", { hasText: "Captioner failed" }).count()) === 1, "early finish: the Maestro queue row says it too");
  await shot("7-queue");

  // ---- 6. Speech recognition in Settings ----------------------------------------------------------------------------------------
  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  const card = page.locator("section[aria-labelledby=speech-title]");
  await card.waitFor({ timeout: 90_000 });
  await page.waitForSelector(".llm-speech .llm-note-inline", { timeout: 90_000 });
  check(/not downloaded yet/.test(await card.innerText()) && (await card.locator("button", { hasText: "Download speech recognition" }).count()) === 1, "settings: speech recognition says it is not downloaded and offers the button", (await card.innerText()).replace(/\s+/g, " ").slice(0, 120));
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: join(out, "8-settings-speech-missing.png") });

  // a live edit of footage is refused with the plain message, before it starts
  const refused = await queue("a live edit of footage", { simulate: false, approved_usd: 2 });
  const refusedJob = await server.app.runner.wait(refused.id);
  check(refusedJob.state === "failed" && /A live edit cannot start\. Speech recognition is not downloaded yet.*Download speech recognition.*setup:speech/.test(refusedJob.error ?? "") && refusedJob.retryable, "a live edit of footage is refused with a plain message and the fix, and can be retried", refusedJob.error?.slice(0, 110));
  await page.goto(`${server.url}/maestro/${refused.id}?shells=3`, { waitUntil: "load" });
  await page.waitForSelector(".maestro-status .job-line", { timeout: 90_000 });
  await sleep(800);
  await shot("9-live-edit-refused");

  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  await card.waitFor({ timeout: 90_000 });
  await card.locator("button", { hasText: "Download speech recognition" }).click();
  await page.waitForFunction(() => Number(document.querySelector("section[aria-labelledby=speech-title] [role=progressbar]")?.getAttribute("aria-valuenow")) >= 40, null, { timeout: 90_000 });
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: join(out, "10-settings-speech-downloading.png") });
  await card.locator("text=Ready. Footage can be transcribed offline.").waitFor({ timeout: 30_000 });
  check(speech.cached, "settings: the download ran, and the card turned to ready by itself");
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: join(out, "11-settings-speech-ready.png") });
  // retry the refused edit: now it starts
  server.app.runner.retry(refused.id);
  const retried = await server.app.runner.wait(refused.id);
  check(retried.state === "succeeded", "the refused edit runs when it is retried after the download", retried.state);

  check(errors.length === 0, "no console error or page error in the browser", errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
  await server.stop();
  rmSync(work, { recursive: true, force: true });
}
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nAll checks passed. Screenshots in", out, existsSync(out) ? "" : "(missing)");
