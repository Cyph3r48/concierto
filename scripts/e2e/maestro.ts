/**
 * The Maestro half of the offline end to end: Send to Maestro through the app's own server, the
 * live event stream, the result in Montage, and the Control Room in a real browser.
 *
 * It starts `createStudioServer` in this process (loopback only), queues the real `edit-run` job
 * in simulate mode (the editor CLI as a child, scripted model, no key), and watches it the way the
 * browser does: `GET /api/events`. It then opens the SPA in headless Chromium whose resolver
 * refuses every host but 127.0.0.1, and records every request the page makes.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { EditRunResult, Job, SceneFrame, SceneHistory } from "../../apps/studio/src/lib/contract.ts";
import { validateBundle } from "../../packages/bundle/src/index.ts";
import { streamProblems } from "../../packages/editor/src/stream-check.ts";
import type { SceneEvent } from "../../packages/editor/src/types.ts";
import { choreograph } from "../../packages/control-room/src/choreo.js";
import { createState, reduce, tick } from "../../packages/control-room/src/model.js";
import { fakePi } from "../../packages/editor/test/fake-llm.ts";
import { createStudioServer } from "../../src/tools/studio/ui.ts";

export interface MaestroContext {
  check(ok: boolean, what: string, detail?: string): void;
  work: string;
  projectsDir: string;
  key: string;
  projectDir: string;
  /** The unwrapped fetch: loopback calls to the server under test are not "outbound" and must not count as such. */
  localFetch: typeof fetch;
  /** Integrated loudness and true peak of a media file, measured with ffmpeg. */
  loudness(file: string): { lufs: number; peak: number };
  /** Where screenshots go, or null for none. */
  shots: string | null;
}

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Remote addresses of every TCP socket this network namespace knows, as dotted quads. */
function remotePeers(): string[] {
  const peers: string[] = [];
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n").slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 4 || cols[3] === "0A") continue; // 0A: listening
      const [addr] = (cols[2] ?? "").split(":");
      if (addr && !/^0+$/.test(addr)) peers.push(addr);
    }
  }
  return peers;
}
const LOOPBACK = /^(0100007F|0000000000000000FFFF00000100007F|00000000000000000000000001000000)$/;

/** `GET /api/events` the way EventSource reads it. */
async function listen(url: string, f: typeof fetch, onEvent: (type: string, data: unknown) => void): Promise<{ stop(): void; opened: Promise<void> }> {
  const controller = new AbortController();
  const res = await f(`${url}/api/events`, { signal: controller.signal });
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  void (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        open();
        let at: number;
        while ((at = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, at);
          buf = buf.slice(at + 2);
          const type = /^event: (.+)$/m.exec(frame)?.[1];
          const data = /^data: (.+)$/m.exec(frame)?.[1];
          if (type && data) onEvent(type, JSON.parse(data));
        }
      }
    } catch {
      // stopped
    }
  })();
  return { stop: () => controller.abort(), opened };
}

export async function maestroSection(c: MaestroContext): Promise<{ summary: Record<string, unknown> }> {
  const { check } = c;
  const masterBefore = sha(join(c.projectDir, "final", "final.mp4"));

  // The Settings page asks every provider whether it is ready, which runs `pi`. A fake `pi` goes first on PATH, so the real one (and
  // whatever it is signed in to) is never touched.
  const realPath = process.env.PATH;
  process.env.PATH = `${fakePi().bin}:${realPath}`;
  const server = createStudioServer({ port: 0, projectsDir: c.projectsDir, watch: false, dbPath: ":memory:", libraryDir: join(c.work, "maestro-library"), editsDir: join(c.work, "edits") });
  const api = (path: string, init: RequestInit = {}) => c.localFetch(`${server.url}${path}`, { ...init, headers: { origin: server.url, "content-type": "application/json", ...(init.headers ?? {}) } });
  const jobOf = async (id: string) => ((await (await api(`/api/jobs/${id}`)).json()) as { job: Job }).job;
  const summary: Record<string, unknown> = {};
  let browser: { close(): Promise<void> } | null = null;

  try {
    // --- 1. Send to Maestro: the route exports the bundle and queues the job; the stream carries its events ---------------
    const frames: SceneFrame[] = [];
    const jobStates: Job[] = [];
    const sse = await listen(server.url, c.localFetch, (type, data) => {
      if (type === "scene") frames.push(data as SceneFrame);
      if (type === "job") jobStates.push(data as Job);
    });
    await sse.opened;

    const sent = await api(`/api/projects/${c.key}/maestro`, { method: "POST", body: JSON.stringify({ brief: "A short UGC ad for the offline fixture", simulate: true }) });
    const body = (await sent.json()) as { job: Job; bundle: string; revision: number };
    check(sent.status === 202 && body.job.kind === "edit-run" && body.job.project_key === c.key, "maestro: Send to Maestro queued an edit-run for the project", `${sent.status} ${body.bundle}`);
    check(body.job.input.simulate === true && body.job.estimate_usd === 0, "maestro: the job is a simulate job and costs nothing");

    const peers = new Set<string>();
    const deadline = Date.now() + 180_000;
    let job = body.job;
    while (Date.now() < deadline && !["succeeded", "failed", "canceled"].includes(job.state)) {
      for (const p of remotePeers()) peers.add(p);
      await sleep(150);
      job = await jobOf(job.id);
    }
    await sleep(300); // the last frames are still in flight
    sse.stop();
    check(job.state === "succeeded", "maestro: the edit-run job succeeded", job.state === "succeeded" ? `${jobStates.length} job updates` : `${job.state}: ${job.error}`);
    const result = job.result as EditRunResult | null;
    if (job.state !== "succeeded" || !result) return { summary };

    check(job.progress === 1 && jobStates.some((j) => j.state === "running" && j.progress_label), "maestro: progress and phase labels streamed while it ran");
    check([...peers].every((p) => LOOPBACK.test(p)), "maestro: no TCP peer other than loopback while the job ran", peers.size ? `${peers.size} loopback socket(s)` : "no sockets");

    // --- 2. The events: what the stream carried is what the editor wrote, in order, and a valid scene stream ------------------
    const fileEvents = readFileSync(join(c.work, "edits", job.id, "project", "run", "events.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as SceneEvent);
    check(frames.length === fileEvents.length && frames.every((f, i) => f.seq === i && f.job_id === job.id && f.event.t === fileEvents[i]!.t && f.event.kind === fileEvents[i]!.kind), "maestro: every SceneEvent reached the live stream, once, in order", `${frames.length} of ${fileEvents.length}`);
    const problems = streamProblems(frames.map((f) => f.event as unknown as SceneEvent));
    check(problems.length === 0 && frames[0]!.event.kind === "job.start" && frames.at(-1)!.event.kind === "job.done", "maestro: the streamed events are a valid scene stream, job.start to job.done", problems.slice(0, 2).join("; "));
    const history = (await (await api(`/api/maestro/jobs/${job.id}/scene`)).json()) as SceneHistory;
    check(history.next === frames.length && history.events.length === frames.length, "maestro: a page opened later reads the same events back from the history route");

    // --- 3. The result: a render the app serves, validated and measured here, and the Montage untouched --------------------------
    const rendered = await c.localFetch(`${server.url}/api/maestro/jobs/${job.id}/render`);
    const renderFile = join(c.work, "maestro-result.mp4");
    await Bun.write(renderFile, rendered);
    const probe = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", renderFile], { encoding: "utf8" }).stdout);
    const v = probe.streams.find((s: { codec_type: string }) => s.codec_type === "video");
    check(rendered.status === 200 && v?.width === 1080 && v?.height === 1920 && v?.codec_name === "h264", "maestro: the render the app serves is a 1080x1920 H.264 file", `${v?.width}x${v?.height}`);
    const loud = c.loudness(renderFile);
    check(Number.isFinite(loud.lufs) && Math.abs(loud.lufs - -14) <= 1, "maestro: the served render is within -14 LUFS +/- 1", `${loud.lufs} LUFS`);
    check(statSync(renderFile).size === statSync(join(c.work, "edits", job.id, result.render)).size, "maestro: the served bytes are the result bundle's render");
    const resultBundle = validateBundle(join(c.work, "edits", job.id, result.render, "..", ".."));
    check(resultBundle.ok && resultBundle.bundle.producedBy === "editor", "maestro: the job's result bundle passes the importer", resultBundle.ok ? `r${resultBundle.bundle.revision}` : JSON.stringify(resultBundle.errors));
    check(typeof result.score === "number" && result.duration_s > 3, "maestro: the result records the Critic's score and the length", `score ${result.score}, ${result.duration_s.toFixed(2)} s`);
    check(sha(join(c.projectDir, "final", "final.mp4")) === masterBefore, "maestro: the Montage render is untouched by the edit (a result is its own render, not a replacement)");
    const listed = ((await (await api(`/api/jobs?project=${c.key}&kind=edit-run`)).json()) as { jobs: Job[] }).jobs;
    check(listed.some((j) => j.id === job.id && j.state === "succeeded"), "maestro: the project's job list returns the edit, so Montage can show it");

    // --- 4. The crew: the Control Room's model and choreography follow this very job -------------------------------------------
    const s = createState();
    const t0 = Date.parse(fileEvents[0]!.t);
    let i = 0;
    let finite = true;
    for (let at = 0; at <= (Date.parse(fileEvents.at(-1)!.t) - t0) / 1000 + 12; at += 1 / 30) {
      while (i < fileEvents.length && (Date.parse(fileEvents[i]!.t) - t0) / 1000 <= at) reduce(s, fileEvents[i++]);
      tick(s, 1 / 30);
      const C = choreograph(s, s.now);
      for (const b of Object.values(C.bots)) if (!b.pos.every(Number.isFinite)) finite = false;
    }
    check(s.doneAt != null && s.score === result.score && finite, "maestro: the crew's model plays this job to job.done with the job's score and finite positions", `score ${s.score}`);

    // --- 5. The app, in a browser that can reach nothing but this server -------------------------------------------------------
    const require = createRequire(import.meta.url);
    const roots = ["/usr/lib/node_modules/@playwright/cli/node_modules", "/usr/local/lib/node_modules", ...(process.env.NODE_PATH ?? "").split(":")].filter((p) => p && existsSync(p));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let chromium: { launch(o: object): Promise<any> } | null = null;
    for (const root of roots) for (const pkg of ["playwright-core", "playwright"]) if (!chromium) try { chromium = require(join(root, pkg)).chromium; } catch { /* next */ }
    const chrome = process.env.CHROME_PATH ?? "/usr/bin/chromium";
    if (!chromium || !existsSync(chrome) || !existsSync(join(server.app.distDir, "index.html"))) {
      check(false, "maestro: a headless Chromium and the built app (bun run build) are needed to check the UI", `${chromium ? "" : "no playwright-core; "}${existsSync(chrome) ? "" : "no chromium; "}${existsSync(join(server.app.distDir, "index.html")) ? "" : "no apps/studio/dist"}`);
      return { summary };
    }
    const b = await chromium.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-color-profile=srgb", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--no-proxy-server", "--autoplay-policy=no-user-gesture-required"] });
    browser = b;
    const page = await b.newPage({ viewport: { width: 1440, height: 1000 } });
    const requested: string[] = [];
    const consoleErrors: string[] = [];
    page.on("request", (r: { url(): string }) => requested.push(r.url()));
    page.on("console", (m: { type(): string; text(): string }) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && consoleErrors.push(m.text()));
    page.on("response", (r: { status(): number; url(): string }) => r.status() >= 400 && consoleErrors.push(`${r.status()} ${r.url()}`));
    page.on("pageerror", (e: Error) => consoleErrors.push(String(e)));
    const shoot = async (name: string) => {
      if (!c.shots) return;
      mkdirSync(c.shots, { recursive: true });
      await page.screenshot({ path: join(c.shots, name) });
    };

    // /maestro: the queue lists the edit, with its state
    await page.goto(`${server.url}/maestro`, { waitUntil: "load" });
    await page.waitForSelector(".maestro-row", { timeout: 20_000 });
    const queue = await page.evaluate(() => ({ tab: document.querySelector(".tab.is-current")?.textContent?.trim(), rows: [...document.querySelectorAll(".maestro-row")].map((r) => r.textContent ?? ""), form: Boolean(document.querySelector("form[aria-label='New edit']")), provider: document.querySelector(".maestro-provider")?.textContent ?? "", agents: document.querySelectorAll(".maestro-agents li").length, brand: document.querySelector(".wordmark")?.textContent?.trim() }));
    check(/Live models: (every agent is ready|not ready yet)/.test(queue.provider) && queue.agents === 4, "maestro: /maestro says which live model each agent would run and whether it is ready", queue.provider.slice(0, 90));
    check(queue.tab === "Maestro" && queue.form && queue.rows.some((r: string) => r.includes("A short UGC ad") && r.includes("Done")) && queue.brand === "Concierto", "maestro: /maestro shows the Maestro tab, the new-edit form and the finished edit in the queue", `${queue.rows.length} row(s)`);
    await shoot("maestro-queue.png");

    // Montage: the result is there, labelled "from Maestro"
    await page.goto(`${server.url}/p/${c.key}/montage`, { waitUntil: "load" });
    await page.waitForSelector(".maestro-render", { timeout: 30_000 });
    const montage = await page.evaluate(async () => {
      const card = document.querySelector(".maestro-render")!;
      const video = card.querySelector("video")!;
      await new Promise<void>((done) => (video.readyState >= 1 ? done() : video.addEventListener("loadedmetadata", () => done(), { once: true })));
      return { label: card.textContent ?? "", w: video.videoWidth, h: video.videoHeight, src: video.currentSrc, button: [...document.querySelectorAll("button")].some((x) => x.textContent?.includes("Send to Maestro")) };
    });
    check(/from Maestro/.test(montage.label) && montage.w === 1080 && montage.h === 1920 && montage.button, "maestro: Montage shows the result labelled from Maestro, plays it, and offers Send to Maestro", `${montage.w}x${montage.h}`);
    await page.locator(".from-maestro").scrollIntoViewIfNeeded();
    await shoot("montage-from-maestro.png");

    // the job page of the finished edit: the crew is there and has seen the whole job
    await page.goto(`${server.url}/maestro/${job.id}`, { waitUntil: "load" });
    await page.waitForFunction(() => (window as any).__crew?.snapshot().done === true, null, { timeout: 120_000 });
    const crew = await page.evaluate(() => ({ snap: (window as any).__crew.snapshot(), info: (window as any).__crew.info(), canvas: Boolean(document.querySelector(".cr-stage")), video: Boolean(document.querySelector(".maestro-phone video")) }));
    check(crew.canvas && crew.snap.done && crew.snap.score === result.score && crew.info.calls > 0 && crew.video, "maestro: the job page draws the crew from the job's events and shows the result", `${crew.info.calls} draw calls, score ${crew.snap.score}`);
    await sleep(600);
    await shoot("maestro-job-done.png");

    // a second edit, opened right after it is queued: the page catches up from the history and follows the live events to the end
    const second = ((await (await api(`/api/projects/${c.key}/maestro`, { method: "POST", body: JSON.stringify({ brief: "Second pass, tighter hook", simulate: true }) })).json()) as { job: Job }).job;
    await page.goto(`${server.url}/maestro/${second.id}`, { waitUntil: "load" });
    await page.waitForFunction(() => (window as any).__crew?.snapshot().done === true, null, { timeout: 120_000 });
    check((await jobOf(second.id)).state === "succeeded", "maestro: the second edit also succeeded, and its job page followed it to job.done");

    // the drawer lists edit jobs and links to them
    await page.keyboard.press("Control+j");
    await page.waitForSelector("dialog.drawer[open] .job", { timeout: 10_000 });
    const drawer = await page.evaluate(() => [...document.querySelectorAll("dialog.drawer .job")].filter((j) => j.textContent?.includes("Maestro")).map((j) => j.querySelector("a")?.getAttribute("href") ?? null));
    check(drawer.some((h: string | null) => h === `/maestro/${job.id}`), "maestro: the Jobs drawer lists edit jobs with a link to their page", `${drawer.length} edit job(s)`);

    // Settings: the gear opens it; a key typed there is saved, and neither the page nor the API shows it again
    const E2E_KEY = "sk-ant-e2e-0123456789abcdef";
    await page.goto(`${server.url}/maestro`, { waitUntil: "load" });
    await page.click("a[aria-label=Settings]");
    await page.waitForSelector(".llm-card", { timeout: 20_000 });
    const choices = await page.evaluate(() => ({ path: location.pathname, cards: document.querySelectorAll(".llm-card").length, roles: document.querySelectorAll(".llm-role select").length }));
    await page.fill("#llm-key-anthropic", E2E_KEY);
    await page.click("text=Save changes");
    await page.waitForSelector("text=A key is saved on this computer", { timeout: 10_000 });
    const shown = await page.evaluate((k: string) => document.documentElement.outerHTML.includes(k) || [...document.querySelectorAll("input")].some((i) => i.value.includes(k)), E2E_KEY);
    const apiText = await (await api("/api/settings/llm")).text();
    check(choices.path === "/settings" && choices.cards === 6 && choices.roles === 4 && !shown && !apiText.includes(E2E_KEY) && apiText.includes('"anthropic":"saved"'), "settings: the gear opens /settings with six providers to connect and a provider and model per agent; a saved key is never shown again, in the page or the API", `${choices.cards} providers, ${choices.roles} agents`);
    await shoot("settings.png");

    const outside = requested.filter((u) => !u.startsWith(server.url) && !u.startsWith("data:") && !u.startsWith("blob:"));
    check(outside.length === 0, "maestro: the browser asked for nothing but this server (no CDN, no font host)", `${requested.length} requests, ${outside.length} elsewhere${outside.length ? `: ${outside.slice(0, 3).join(", ")}` : ""}`);
    check(consoleErrors.length === 0, "maestro: no console error or CSP violation in the browser", consoleErrors.slice(0, 2).join(" | "));
    summary.maestro = { job: job.id, events: frames.length, score: result.score, render_lufs: loud.lufs, requests: requested.length, shots: c.shots };
  } finally {
    process.env.PATH = realPath;
    await browser?.close();
    await server.stop();
  }
  return { summary };
}

