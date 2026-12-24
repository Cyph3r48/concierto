import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioProject, mutateProject } from "../../studio-project.ts";
import { applyScript, applyTakePatch } from "../project-edits.ts";
import { createPythonMontage } from "./engine.ts";

let root: string;
let dir: string;
let bin: string;

const ffmpeg = (...args: string[]) => {
  const done = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", ...args]);
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
};
/** A stand-in for `uv`: "check" passes unless the model is missing, and a transcript hears two words. */
const fakeUv = (ready: boolean) => {
  writeFileSync(join(bin, "uv"), `#!/bin/sh\necho "$@" >> "${root}/uv.log"\ncase "$*" in *"speech.py check") ${ready ? "exit 0" : "echo no model >&2; exit 1"};; esac\necho '[{"text":"Hello","start":0.2,"end":0.5},{"text":"there","start":0.5,"end":0.9}]'\n`);
  chmodSync(join(bin, "uv"), 0o755);
};
// Only these tools: a machine without mlx_whisper, wherever the test runs.
const engine = () => createPythonMontage({ python: Bun.which("python3")!, env: { PATH: `${bin}:/bin`, STUDIO_MONTAGE_WHISPER: "" } });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "studio-montage-py-"));
  bin = join(root, "bin");
  mkdirSync(bin);
  for (const name of ["ffmpeg", "ffprobe"]) symlinkSync(Bun.which(name)!, join(bin, name));
  const { project, projectDir } = createStudioProject({ slug: "py", format: "ugc-ads", projectsDir: root, date: "2026-01-01", title: "py", brief: { goal: "g", product: "p" } });
  dir = projectDir;
  mkdirSync(join(dir, "takes"), { recursive: true });
  ffmpeg("-f", "lavfi", "-i", "color=c=blue:s=108x192:r=30:d=1", "-f", "lavfi", "-i", "sine=d=1", "-shortest", join(dir, "takes", "a.mp4"));
  await mutateProject(project.dirName, (p) => {
    applyScript(p, [{ title: "one", line: "Hello there", caption: null, visual: "v", duration_s: 4 }]);
    p.sequences[0]!.takes.push({
      take_id: "local-1", model: "local-file", job_id: null, prompt: "", file: "takes/a.mp4", proxy_file: null, status: "completed", duration_s: 1, fps: 30, has_audio: true, credits: null,
      qa_score: null, qa_notes: null, picked: false, in_s: 0, out_s: 1, note: "", created_at: "2026-01-01T00:00:00.000Z", provider: "vidlab", price_usd: 0,
    });
    applyTakePatch(p, p.sequences[0]!.id, "local-1", { picked: true });
  }, { projectsDir: root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("montage.py on a computer without mlx_whisper", () => {
  test("a missing speech model says where to download it", async () => {
    fakeUv(false);
    await expect(engine().run(dir, { stages: ["words"] })).rejects.toThrow('press "Download speech recognition"');
  });

  test("captions are timed with the editor's own speech reader, offline", async () => {
    fakeUv(true);
    await engine().run(dir, { stages: ["words"] });
    const [words] = Object.values(JSON.parse(readFileSync(join(dir, "edit", "work", "aligned.json"), "utf8"))) as Array<Array<{ text: string; start: number }>>;
    expect(words!.map((w) => [w.text, w.start])).toEqual([["Hello", 0.2], ["there", 0.5]]);
    const calls = readFileSync(join(root, "uv.log"), "utf8").trim().split("\n");
    expect(calls.every((c) => c.startsWith("run --offline "))).toBe(true);
    // The scripts it names are the editor's and must exist, though the fake never opens them.
    const scripts = calls.map((c) => /python (.*\.py)/.exec(c)![1]!);
    expect(scripts.some((s) => s.endsWith("transcribe.py")) && scripts.every((s) => existsSync(s))).toBe(true);
  });
});

test("verify refuses a master whose picture stops before its sound", async () => {
  const work = join(dir, "edit", "work");
  mkdirSync(join(dir, "final"), { recursive: true });
  writeFileSync(join(work, "timeline.json"), JSON.stringify({ duration: 2, clips: [{ id: "c1", start: 0, dur: 2 }], overlays: [] }));
  const master = (picture: number) => ffmpeg("-f", "lavfi", "-i", `color=c=blue:s=1080x1920:r=30:d=${picture}`, "-f", "lavfi", "-i", "sine=d=2", "-preset", "ultrafast", join(dir, "final", "final.mp4"));
  master(1);
  await expect(engine().run(dir, { stages: ["verify"] })).rejects.toThrow("The master runs 1.00s but the timeline is 2.00s");
  master(2);
  expect((await engine().run(dir, { stages: ["verify"] })).measured.final!.duration).toBeCloseTo(2, 1);
});
