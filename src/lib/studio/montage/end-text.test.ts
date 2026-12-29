/** The end text in the engine and the shared templates: where it starts, what turns stale, what is drawn. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mutateProject } from "../../studio-project.ts";
import { applyEditPatch } from "../project-edits.ts";
import { builtProject } from "./built-project.fixture.ts";
import { createPythonMontage, engineEnv, MONTAGE_DIR, SHARED_TEMPLATES } from "./engine.ts";

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "studio-end-text-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("the timeline places the end text, and only a project with one gets new hashes", async () => {
  const { projectsDir, key, dir } = await builtProject(root, "hash");
  writeFileSync(join(dir, "edit", "work", "aligned.json"), "{}");
  const run = async (patch: { text: string; seconds?: number }) => {
    await mutateProject(key, (p) => applyEditPatch(p, { end_text: patch }), { projectsDir });
    await createPythonMontage().run(dir, { stages: ["timeline"] });
    const read = (file: string) => JSON.parse(readFileSync(join(dir, "edit", "work", file), "utf8"));
    return { hash: read("build.json").stages.timeline.hash as string, end: read("timeline.json").end_text };
  };

  const off = await run({ text: "" });
  // Recorded with the engine as it was before end text existed: finished projects must not turn stale.
  expect(off).toEqual({ hash: "80f49cccedd35c65", end: undefined });
  const on = await run({ text: "Example.shop", seconds: 5 });
  expect(on.hash).not.toBe(off.hash);
  expect(on.end).toEqual({ start: 1.867, text: "Example.shop", detail: "" });
  expect((await run({ text: "Example.shop", seconds: 60 })).end.start).toBe(0);
  expect(await run({ text: "" })).toEqual(off);
});

test("the end-text block counts towards a template's hash only for a project that has end text", async () => {
  const { dir } = await builtProject(root, "template");
  const script = `
import json, shutil, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import montage
engine, project = Path(sys.argv[3]), Path(sys.argv[2])
shutil.copy(Path(sys.argv[1]) / "render.mjs", engine / "render.mjs")
shipped = (Path(sys.argv[1]) / "captions-native.html").read_bytes()
montage.ENGINE_DIR = engine
def overlay(template, end):
    (engine / "captions-native.html").write_bytes(template)
    b = montage.Build(project)
    b.end_text = end
    return b.hashes()["overlay"]
plain = montage.END_TEXT_BLOCK.sub(b"", shipped)
end = dict(text="x", detail="", seconds=5.0)
print(json.dumps([plain != shipped, overlay(plain, None) == overlay(shipped, None), overlay(plain, end) != overlay(shipped, end)]))
`;
  const engine = mkdtempSync(join(root, "engine-"));
  const done = Bun.spawnSync(["python3", "-c", script, MONTAGE_DIR, dir, engine], { env: engineEnv(process.env, { PYTHONDONTWRITEBYTECODE: "1" }) });
  expect(done.stderr.toString()).toBe("");
  expect(JSON.parse(done.stdout.toString())).toEqual([true, true, true]);
});

const canRender =
  Boolean(Bun.which("node") && Bun.which("ffmpeg")) &&
  [process.env.CHROME_PATH, "/usr/bin/chromium", "/usr/bin/google-chrome"].some((p) => p && existsSync(p)) &&
  existsSync("/usr/lib/node_modules/@playwright");

describe.skipIf(!canRender)("the shared templates", () => {
  for (const [kind, template] of Object.entries(SHARED_TEMPLATES)) {
    test(`${kind} draws the end text from its start, inside the 880px safe area`, () => {
      const out = mkdtempSync(join(root, `${kind}-`));
      const wide = "W".repeat(40);
      const timeline = { width: 1080, height: 1920, fps: 10, duration: 0.3, captions: [], overlays: [], end_text: { start: 0.1, text: wide, detail: wide } };
      writeFileSync(join(out, "timeline.json"), JSON.stringify(timeline));
      const done = Bun.spawnSync(["node", join(MONTAGE_DIR, "render.mjs"), template, join(out, "timeline.json"), out], { env: engineEnv() });
      expect(done.exitCode).toBe(0);
      /** The box of every visible pixel of a frame. */
      const drawn = (frame: number) => {
        const alpha = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", join(out, `0000${frame}.png`), "-vf", "alphaextract", "-f", "rawvideo", "-pix_fmt", "gray", "-"]).stdout;
        const xs: number[] = [];
        const ys: number[] = [];
        for (let i = 0; i < alpha.length; i++) if (alpha[i]! > 0) (xs.push(i % 1080), ys.push(Math.floor(i / 1080)));
        return xs.length ? { left: Math.min(...new Set(xs)), right: Math.max(...new Set(xs)), top: Math.min(...new Set(ys)), bottom: Math.max(...new Set(ys)) } : null;
      };
      expect(drawn(0)).toBeNull();
      // Frame 1 is a new drawing, not a link to frame 0: the signature changed.
      const box = drawn(1)!;
      expect(box.left).toBeGreaterThanOrEqual(90);
      expect(box.right).toBeLessThanOrEqual(990);
      expect(box.right - box.left).toBeGreaterThan(700);
      expect(box.top).toBeGreaterThanOrEqual(190);
      expect(box.bottom).toBeLessThan(400);
    }, 60_000);
  }
});
