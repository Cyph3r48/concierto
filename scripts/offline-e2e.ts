/**
 * Offline end to end: a fixture campaign, from project creation to a Montage export, with no
 * provider key and no network.
 *
 *   bun run scripts/offline-e2e.ts [--out DIR] [--probe-network]
 *
 * Normally run as `scripts/offline-e2e.sh`, which starts it in a fresh network namespace
 * (`unshare -rn`) so the kernel itself has no route out. Needs ffmpeg, python3, node,
 * playwright-core and a Chromium (CHROME_PATH). Whisper is a stand-in (scripts/e2e/fake-whisper.py).
 *
 * What it does: makes two tiny clips with ffmpeg (never downloads), imports one into the
 * research library as a local reference, creates a 9:16 project, saves a script, adds the clips as
 * approved local takes, builds the Montage, exports caption cues, and measures the result with
 * tools of its own: size, codec, integrated loudness against -14 LUFS +/- 1. Then it runs the
 * `export-bundle` command, validates the bundle with the importer, and checks the
 * reconstructed tracks against the timeline the engine built.
 *
 * Then the editor (packages/editor): `edit --simulate` imports that bundle, cuts it with the
 * simulator's scripted model (no API key), and writes a result bundle. The result must pass the
 * same importer; its trims, caption timing and audio alignment must agree with the editor's final
 * EDL; its render must be 1080x1920 at -14 LUFS +/- 1; and events.ndjson must be a valid scene
 * event stream from job.start to job.done.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cpSync } from "node:fs";
import { reconstruct, validateBundle } from "../packages/bundle/src/index.ts";
import { streamProblems } from "../packages/editor/src/stream-check.ts";
import type { EDL, ProjectState, SceneEvent } from "../packages/editor/src/types.ts";
import { maestroSection } from "./e2e/maestro.ts";
import { MEMORY_DB, openStudioDb } from "../src/lib/studio/db.ts";
import { applyScript, applyTakePatch } from "../src/lib/studio/project-edits.ts";
import { buildMontage } from "../src/lib/studio/montage/build.ts";
import { createPythonMontage } from "../src/lib/studio/montage/engine.ts";
import { createLibrary } from "../src/lib/studio/research/library.ts";
import { importLocalMedia } from "../src/lib/studio/research/media.ts";
import { createStudioProject, mutateProject, readProject, type StudioTake } from "../src/lib/studio-project.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET_LUFS = -14;
const TOLERANCE_LU = 1;

const failures: string[] = [];
const check = (ok: boolean, what: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures.push(what);
};

// --- 0. no provider keys, and a guard that counts any fetch the run makes -------------------
for (const name of Object.keys(process.env)) if (/^(VIDLAB|APIFY|ELEVENLABS|OPENAI|ANTHROPIC|GEMINI|HF_|HUGGING)/.test(name)) delete process.env[name];
// Settings and /maestro ask the Ollama app on this computer whether it is up, so a fetch to loopback is expected. One to any other host is not.
const fetchedHosts: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
  const input = args[0];
  fetchedHosts.push(new URL(typeof input === "string" || input instanceof URL ? input : input.url).hostname);
  return realFetch(...args);
}) as typeof fetch;
const LOOPBACK_HOST = /^(127\.\d+\.\d+\.\d+|localhost|\[?::1\]?)$/;

const argv = process.argv.slice(2);
const outFlag = argv.indexOf("--out");
const work = resolve(outFlag >= 0 ? argv[outFlag + 1]! : mkdtempSync(join(tmpdir(), "concierto-e2e-")));
mkdirSync(work, { recursive: true });
console.log(`work dir: ${work}`);

const interfaces = readFileSync("/proc/net/dev", "utf8").split("\n").slice(2).map((l) => l.split(":")[0]!.trim()).filter(Boolean);
console.log(`network interfaces visible to this process: ${interfaces.join(", ") || "(none)"}`);
check(!Object.keys(process.env).some((k) => /^(VIDLAB|APIFY|ELEVENLABS)/.test(k)), "no provider key in the environment");

function run(cmd: string[], what: string): string {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${what} failed: ${(r.stderr || r.stdout).slice(-400)}`);
  return `${r.stdout}${r.stderr}`;
}

// --- 1. fixture clips: colour video, a syllabic tone as the voice, speech window 0.3s..D-0.4s ---
const SCRIPT = [
  { title: "Hook", line: "Meet Concierto the studio that runs on your own machine", color: "0x2a6df4" },
  { title: "Proof", line: "Every clip stays local and every export is checked", color: "0xf49d2a" },
];
const DURATION = 4;
const clipsDir = join(work, "fixtures");
mkdirSync(clipsDir, { recursive: true });
const clipFiles = SCRIPT.map((c, i) => {
  const file = join(clipsDir, `clip${i + 1}.mp4`);
  const voice = `aevalsrc='0.12*sin(2*PI*(170+25*${i})*t)*(0.6+0.4*sin(2*PI*4*t))*between(t,0.3,${DURATION - 0.4})':s=48000:d=${DURATION}`;
  run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${c.color}:s=720x1280:r=30:d=${DURATION}`, "-f", "lavfi", "-i", voice,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file], "making a fixture clip");
  return file;
});
check(clipFiles.every(existsSync), "fixture clips made with ffmpeg", `${clipFiles.length} clips, ${DURATION}s each`);

// --- 2. a local reference imported into the research library (no download path involved) ----
const library = createLibrary(openStudioDb(MEMORY_DB), { mediaDir: join(work, "library") });
const refId = "tiktok:900000000000001";
library.upsert([{
  id: refId, platform: "tiktok", media: "video", canonical_url: "https://www.tiktok.com/@fixture/video/900000000000001", author: "@fixture",
  author_followers: 1, title: null, caption: "fixture reference", source_domain: "tiktok.com", published_at: null, width: null, height: null,
  duration_s: DURATION, metrics: null, thumb_url: null, media_url: null, raw: {},
}]);
const imported = await importLocalMedia(library, refId, clipFiles[0]!);
check(imported.media_file !== null && imported.media_status === null, "local media imported into the library", String(imported.media_file));

// --- 3. project, saved script, approved local takes ---------------------------------------------
const projectsDir = join(work, "projects");
const created = createStudioProject({ slug: "offline-fixture", format: "ugc-ads", projectsDir, date: "2026-01-01", title: "Offline fixture campaign", brief: { goal: "Show the studio runs offline", product: "Concierto" } });
const key = created.project.dirName;
check(created.project.aspect_ratio === "9:16", "project created", key);

await mutateProject(key, (p) => applyScript(p, SCRIPT.map((c) => ({ title: c.title, line: c.line, caption: null, visual: "talking head", duration_s: DURATION }))), { projectsDir, event: { type: "script_saved", actor: "offline-e2e" } });
let { project, projectDir } = readProject(key, { projectsDir });
writeFileSync(join(projectDir, "script.md"), `# ${project.title}\n\n${project.sequences.map((s, i) => `${i + 1}. ${s.line}`).join("\n")}\n`);
check(project.sequences.length === SCRIPT.length && project.sequences.every((s, i) => s.line === SCRIPT[i]!.line), "script saved in project.json", `${project.sequences.length} clips`);
check(project.script_revisions.length === 1 && project.script_revisions[0]!.id === "r1" && project.variants[0]!.revision === "r1", "the saved script is revision r1 and the main variant points at it", project.script_revisions[0]?.hash);

for (const [i, seq] of project.sequences.entries()) {
  const rel = `takes/${seq.id}/local-1.mp4`;
  mkdirSync(join(projectDir, "takes", seq.id), { recursive: true });
  copyFileSync(clipFiles[i]!, join(projectDir, rel));
  const take: StudioTake = {
    take_id: "local-1", model: "local-file", job_id: null, prompt: "", file: rel, proxy_file: null, status: "completed", duration_s: DURATION, fps: 30,
    has_audio: true, credits: null, qa_score: null, qa_notes: null, picked: false, in_s: null, out_s: null, note: "imported from a local file",
    created_at: new Date().toISOString(), provider: "vidlab", price_usd: 0,
  };
  await mutateProject(key, (p) => {
    p.sequences[i]!.takes.push(take);
    applyTakePatch(p, seq.id, take.take_id, { picked: true });
  }, { projectsDir, event: { type: "take_imported", actor: "offline-e2e", detail: { clip: seq.id } } });
}
({ project, projectDir } = readProject(key, { projectsDir }));
check(project.sequences.every((s) => s.takes.some((t) => t.picked && t.status === "completed")), "every clip has an approved local take");

// --- 4. Montage ------------------------------------------------------------------------------------
const transcripts = join(work, "transcripts.json");
writeFileSync(transcripts, JSON.stringify(Object.fromEntries(project.sequences.map((s) => [s.id, s.line]))));
const playwrightRoots = ["/usr/lib/node_modules/@playwright/cli/node_modules", "/usr/local/lib/node_modules", process.env.NODE_PATH ?? ""].filter((p) => p && existsSync(p));
const engine = createPythonMontage({
  env: {
    STUDIO_MONTAGE_WHISPER: join(HERE, "e2e", "fake-whisper.py"),
    FAKE_WHISPER_TRANSCRIPTS: transcripts,
    CHROME_PATH: process.env.CHROME_PATH ?? "/usr/bin/chromium",
    NODE_PATH: playwrightRoots.join(":"),
  },
});
const stages: string[] = [];
const outcome = await buildMontage(engine, key, { projectsDir, actor: "offline-e2e", onEvent: (e) => e.state === "done" && stages.push(e.stage) });
console.log(`stages built: ${stages.join(", ")}`);
check(outcome.master !== null, "Montage built a master", String(outcome.master));

// An overlay that covers the whole picture for a while (a photo cutaway) must not change the frames' pixel
// format: ffmpeg then ends the picture there while the sound plays on.
const cutaway = join(work, "cutaway.html");
writeFileSync(cutaway, `<body style="margin:0"><div id="d" style="position:fixed;inset:0;background:#369"></div><script>
window.setup = () => {};
window.render = (t) => { const on = t >= 0.1; document.getElementById("d").hidden = !on; return String(on); };
</script>`);
writeFileSync(join(work, "cutaway.json"), JSON.stringify({ width: 64, height: 64, fps: 30, duration: 0.2 }));
run(["node", join(HERE, "..", "src/lib/studio/montage/render.mjs"), cutaway, join(work, "cutaway.json"), join(work, "cutaway")], "render.mjs");
const colorTypes = [0, 5].map((i) => readFileSync(join(work, "cutaway", `0000${i}.png`))[25]);
check(colorTypes.every((c) => c === 6), "clear and fully covered overlay frames share one pixel format", colorTypes.join(", "));

// --- 5. measure the export with tools of our own --------------------------------------------------
const master = join(projectDir, "final", "final.mp4");
const probe = JSON.parse(run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", master], "ffprobe"));
const v = probe.streams.find((s: { codec_type: string }) => s.codec_type === "video");
const a = probe.streams.find((s: { codec_type: string }) => s.codec_type === "audio");
check(v.width === 1080 && v.height === 1920, "master is 1080x1920", `${v.width}x${v.height}`);
check(v.codec_name === "h264" && a?.codec_name === "aac", "master is H.264 + AAC", `${v.codec_name} + ${a?.codec_name}`);
check(probe.format.format_name.includes("mp4"), "master is an MP4 container", probe.format.format_name);
const duration = Number(probe.format.duration);
check(duration > 3 && duration < 2 * DURATION, "master has the cut's length", `${duration.toFixed(2)}s`);

const loud = run(["ffmpeg", "-nostats", "-hide_banner", "-i", master, "-af", "ebur128=peak=true", "-f", "null", "-"], "ebur128");
const lufs = Number(/Integrated loudness:\s*\n\s*I:\s+(-?[\d.]+) LUFS/.exec(loud)?.[1]);
const peak = Number(/True peak:\s*\n\s*Peak:\s+(-?[\d.]+) dBFS/.exec(loud)?.[1]);
check(Number.isFinite(lufs) && Math.abs(lufs - TARGET_LUFS) <= TOLERANCE_LU, `integrated loudness within ${TARGET_LUFS} LUFS +/- ${TOLERANCE_LU}`, `${lufs} LUFS, true peak ${peak} dBFS`);

const srt = join(projectDir, "final", "captions.srt");
const cues = JSON.parse(readFileSync(join(projectDir, "final", "captions.json"), "utf8")) as Array<{ start_s: number; end_s: number; text: string }>;
check(existsSync(srt) && statSync(srt).size > 0 && cues.length > 0, "caption cues exported separately", `${cues.length} cues in final/captions.srt and captions.json`);
check(cues.every((c, i) => c.end_s > c.start_s && (i === 0 || c.start_s >= cues[i - 1]!.start_s)) && cues.at(-1)!.end_s <= duration + 0.1, "cues are ordered and inside the master");
const spoken = cues.map((c) => c.text).join(" ").toLowerCase().replace(/[^a-z ]/g, "");
check(SCRIPT.every((c) => c.line.toLowerCase().split(" ").every((w) => spoken.includes(w))), "every scripted word appears in the cues");

// --- 5b. bundle export: the real CLI, then the importer, then the tracks against the timeline ----------
const exported = spawnSync("bun", ["run", join(HERE, "..", "src", "cli.ts"), "export-bundle", projectDir], { encoding: "utf8", env: { ...process.env, AI_VIDEOS_PROJECTS_DIR: projectsDir } });
console.log(exported.stdout.trim());
check(exported.status === 0, "export-bundle command succeeded", exported.status === 0 ? "" : (exported.stderr || exported.stdout).slice(-300));
const bundleDir = join(projectDir, "export", "bundle-r1");
const bundleCheck = validateBundle(bundleDir);
check(bundleCheck.ok, "the bundle passes the importer", bundleCheck.ok ? `${bundleCheck.bundle.assets.length} assets, ${bundleCheck.bundle.tracks.length} tracks, ${bundleCheck.warnings.length} warnings` : JSON.stringify(bundleCheck.errors));
if (bundleCheck.ok) {
  const edit = reconstruct(bundleCheck.bundle, bundleCheck.root);
  const timeline = JSON.parse(readFileSync(join(projectDir, "edit", "work", "timeline.json"), "utf8")) as { clips: Array<{ id: string; start: number; dur: number }>; captions: Array<{ start: number; end: number; words: Array<{ text: string }> }> };
  const near = (a: number, b: number) => Math.abs(a - b) <= 1500; // microseconds; the timeline file rounds to the millisecond
  const video = edit.tracks.find((t) => t.kind === "video")!;
  const voice = edit.tracks.find((t) => t.id === "voice")!;
  check(video.items.length === timeline.clips.length && video.items.every((it, i) => it.assetId.startsWith(`${timeline.clips[i]!.id}-`) && near(it.at, timeline.clips[i]!.start * 1e6) && near(it.end - it.at, timeline.clips[i]!.dur * 1e6)), "reconstructed video track matches the timeline's clips (order, start, length)");
  check(voice.items.length === video.items.length && voice.items.every((it, i) => it.assetId === video.items[i]!.assetId && it.srcIn === video.items[i]!.srcIn && it.srcOut === video.items[i]!.srcOut && it.at === video.items[i]!.at), "audio items are aligned with their pictures (same slice, same time)");
  check(edit.captions.cues.length === timeline.captions.length && edit.captions.cues.every((c, i) => near(c.start, timeline.captions[i]!.start * 1e6) && near(c.end, timeline.captions[i]!.end * 1e6) && c.text === timeline.captions[i]!.words.map((w) => w.text).join(" ")), "reconstructed caption cues match the timeline (timing and text)");
  check(Math.abs(edit.duration / 1e6 - duration) < 0.05, "the timeline length matches the master", `${(edit.duration / 1e6).toFixed(3)}s vs ${duration.toFixed(3)}s`);
  check(edit.canvas.width === 1080 && edit.canvas.height === 1920 && edit.frameRate.num === 30 && edit.frameRate.den === 1, "canvas and frame rate are carried", `${edit.canvas.width}x${edit.canvas.height} @ ${edit.frameRate.num}/${edit.frameRate.den}`);
  const manifestText = readFileSync(join(bundleDir, "manifest.json"), "utf8");
  check(!manifestText.includes(work) && !/https?:\/\//.test(manifestText), "the manifest names no host path and no URL");
  // A hostile copy of the same bundle is refused by the same importer.
  const hostile = join(work, "hostile-bundle");
  cpSync(bundleDir, hostile, { recursive: true });
  const hm = JSON.parse(manifestText);
  hm.assets[0].path = "../../../etc/passwd";
  writeFileSync(join(hostile, "manifest.json"), JSON.stringify(hm));
  const refused = validateBundle(hostile);
  check(!refused.ok && refused.errors.some((e) => e.code === "escape"), "negative control: a bundle whose asset path escapes the folder is refused");
}

// --- 5c. the editor: import that bundle, cut it with the scripted model, write a result bundle ----------
const loudnessOf = (file: string) => {
  const out = run(["ffmpeg", "-nostats", "-hide_banner", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], "ebur128");
  return { lufs: Number(/Integrated loudness:\s*\n\s*I:\s+(-?[\d.]+) LUFS/.exec(out)?.[1]), peak: Number(/True peak:\s*\n\s*Peak:\s+(-?[\d.]+) dBFS/.exec(out)?.[1]) };
};
let editor: Record<string, unknown> = {};
if (bundleCheck.ok) {
  const editorDir = join(work, "editor");
  mkdirSync(editorDir, { recursive: true });
  const editorRoot = join(HERE, "..", "packages", "editor");
  const edited = spawnSync("bun", ["run", join(editorRoot, "src", "cli.ts"), "edit", bundleDir, "--brief", "A short UGC ad for the offline fixture", "--pack", join(editorRoot, "stylepacks", "ugc-vertical.json"), "--name", "maestro-fixture", "--simulate"], { cwd: editorDir, encoding: "utf8", env: process.env });
  const resultDir = /^Result bundle: (.+)$/m.exec(edited.stdout)?.[1];
  check(edited.status === 0 && !!resultDir, "editor: edit --simulate imported the bundle and wrote a result bundle", edited.status === 0 ? "" : (edited.stderr || edited.stdout).slice(-400));
  if (edited.status === 0 && resultDir) {
    const jobDir = join(editorDir, "project", "maestro-fixture");
    const state = JSON.parse(readFileSync(join(jobDir, "state.json"), "utf8")) as ProjectState;
    const edl: EDL = state.edls.at(-1)!;
    check(state.edls[0]!.author === "import" && edl.author === "cutter" && edl.version >= 2, "editor: the imported cut is EDL v1 and the cutter's cut came after it", `${state.edls.length} versions, final v${edl.version}`);

    const result = validateBundle(resultDir);
    check(result.ok, "editor: the result bundle passes the bundle importer", result.ok ? `${result.bundle.assets.length} assets, ${result.bundle.tracks.length} tracks, ${result.warnings.length} warnings` : JSON.stringify(result.errors));
    if (result.ok) {
      const out = reconstruct(result.bundle, result.root);
      check(result.bundle.producedBy === "editor" && result.bundle.revision === bundleCheck.bundle.revision + 1 && result.bundle.projectId === bundleCheck.bundle.projectId, "editor: producedBy is editor, the revision is the next one, the project is the same", `r${result.bundle.revision}`);

      // Trims and placement, from the editor's own final EDL, in whole microseconds.
      const us = (sec: number) => Math.round(sec * 1e6);
      let at = 0;
      const wanted = edl.clips.map((c) => { const row = { assetId: c.assetId, srcIn: us(c.srcIn), srcOut: us(c.srcOut), at }; at += row.srcOut - row.srcIn; return row; });
      const video = out.tracks.find((t) => t.id === "video")!;
      const voice = out.tracks.find((t) => t.id === "voice")!;
      const same = (a: Array<{ assetId: string; srcIn: number; srcOut: number; at: number }>, b: typeof a) => a.length === b.length && a.every((x, i) => x.assetId === b[i]!.assetId && x.srcIn === b[i]!.srcIn && x.srcOut === b[i]!.srcOut && x.at === b[i]!.at);
      check(same(video.items, wanted), "editor: the trims and placement in the result equal the final EDL", `${wanted.length} clips`);
      check(same(voice.items, wanted), "editor: each clip's audio sits with its picture (same slice, same time)");
      check(out.duration >= at && out.duration - at < 1500, "editor: the timeline length is the sum of the EDL clips", `${(out.duration / 1e6).toFixed(3)}s`);

      // Caption timing, worked out here from source time and the EDL without the editor's own mapping code.
      const expected: Array<{ text: string; start: number; end: number }> = [];
      for (const q of state.captions ?? []) {
        let best: { start: number; end: number } | undefined;
        let pos = 0;
        for (const c of edl.clips) {
          const a = Math.max(q.srcStart, c.srcIn), b = Math.min(q.srcEnd, c.srcOut);
          if (c.assetId === q.assetId && b - a >= 0.05 && (!best || b - a > best.end - best.start)) best = { start: pos + a - c.srcIn, end: pos + b - c.srcIn };
          pos += c.srcOut - c.srcIn;
        }
        if (best) expected.push({ text: q.text, ...best });
      }
      expected.sort((x, y) => x.start - y.start);
      const cues = out.captions.cues;
      check(cues.length > 0 && cues.length === expected.length && cues.every((c, i) => c.text === expected[i]!.text && Math.abs(c.start - us(expected[i]!.start)) <= 1500 && Math.abs(c.end - us(expected[i]!.end)) <= 1500), "editor: caption cues in the result land where source time and the final EDL put them", `${cues.length} cues`);
      check(cues.every((c, i) => c.end > c.start && (i === 0 || c.start >= cues[i - 1]!.end)) && cues.at(-1)!.end <= out.duration + 33_334, "editor: cues are ordered, do not overlap and end inside the timeline");
      check(result.bundle.unsupported.length > 0 && result.unsupported.some((u) => /emphasis colours/.test(u)), "editor: what it could not carry is reported", result.bundle.unsupported.length + " note(s)");

      // The render: independent measurement.
      const rprobe = JSON.parse(run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", out.reference.file], "ffprobe result"));
      const rv = rprobe.streams.find((x: { codec_type: string }) => x.codec_type === "video");
      const ra = rprobe.streams.find((x: { codec_type: string }) => x.codec_type === "audio");
      check(rv.width === 1080 && rv.height === 1920, "editor: the result render is 1080x1920", `${rv.width}x${rv.height}`);
      check(rv.codec_name === "h264" && ra?.codec_name === "aac" && rprobe.format.format_name.includes("mp4"), "editor: the result render is H.264 + AAC in MP4");
      check(Math.abs(Number(rprobe.format.duration) - out.duration / 1e6) < 0.1, "editor: the render's length matches the timeline", `${Number(rprobe.format.duration).toFixed(3)}s`);
      const rl = loudnessOf(out.reference.file);
      check(Number.isFinite(rl.lufs) && Math.abs(rl.lufs - TARGET_LUFS) <= TOLERANCE_LU, `editor: the result render is within ${TARGET_LUFS} LUFS +/- ${TOLERANCE_LU}`, `${rl.lufs} LUFS, true peak ${rl.peak} dBFS`);
      check(result.bundle.render.loudnessLufs !== undefined && Math.abs(result.bundle.render.loudnessLufs - rl.lufs) < 0.3, "editor: the loudness the bundle states is the loudness measured here", `${result.bundle.render.loudnessLufs} vs ${rl.lufs}`);

      const manifest = readFileSync(join(resultDir, "manifest.json"), "utf8");
      check(!manifest.includes(work) && !/https?:\/\//.test(manifest) && !/sk-|api[_-]?key/i.test(manifest), "editor: the result manifest names no host path, no URL and no key");

      // The event stream.
      const events = readFileSync(join(jobDir, "events.ndjson"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as SceneEvent);
      const problems = streamProblems(events);
      check(problems.length === 0 && events[0]!.kind === "job.start" && events.at(-1)!.kind === "job.done", "editor: events.ndjson is a valid scene event stream, job.start to job.done", problems.length ? problems.slice(0, 3).join("; ") : `${events.length} events`);
      const kinds = new Set(events.map((e) => e.kind));
      editor = { events: events.length, event_kinds: [...kinds].sort(), result_width: rv.width, result_height: rv.height, result_lufs: rl.lufs, result_true_peak_dbfs: rl.peak, result_tracks: result.bundle.tracks.map((t) => `${t.id}:${t.items.length}`), final_edl_version: edl.version, cues: cues.length };
    }
  }
}

// --- 5d. Send to Maestro through the app: the job, the live stream, the result in Montage, the crew in a browser -----------
const shotsFlag = argv.indexOf("--shots");
const maestro = await maestroSection({
  check, work, projectsDir, key, projectDir, localFetch: realFetch, loudness: loudnessOf, shots: shotsFlag >= 0 ? resolve(argv[shotsFlag + 1]!) : null,
});

// --- 6. no network ----------------------------------------------------------------------------------
const leaving = fetchedHosts.filter((h) => !LOOPBACK_HOST.test(h));
check(leaving.length === 0, "no fetch() call left this computer during the run", `${leaving.length} to another host${leaving.length ? `: ${[...new Set(leaving)].join(", ")}` : ""}; ${fetchedHosts.length - leaving.length} to loopback (the Ollama app, asked by Settings)`);
if (argv.includes("--probe-network")) {
  const outside = interfaces.filter((i) => i !== "lo");
  if (outside.length) {
    console.log(`SKIP  network probe: interfaces other than lo exist (${outside.join(", ")}); not probing a live network`);
  } else {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 3000);
    const reached = await realFetch("https://example.com/", { signal: controller.signal }).then(() => true, () => false);
    check(!reached, "negative control: an outbound request from this namespace fails");
  }
}

const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
const logText = readFileSync(join(projectDir, "edit", "work", "build.log"), "utf8");
check(!/https?:\/\/(?!www\.tiktok\.com)/.test(logText), "the build log names no remote address");
console.log(JSON.stringify({ work, editor, ...maestro.summary, master, width: v.width, height: v.height, duration_s: duration, lufs, true_peak_dbfs: peak, cues: cues.length, project_files: files(projectDir).length }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures.length ? 1 : 0);
