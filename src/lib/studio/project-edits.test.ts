import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer } from "../../tools/studio/ui.ts";
import { createStudioProject, mutateProject, readProject, upgradeProject } from "../studio-project.ts";
import { applyScript } from "./project-edits.ts";

const root = mkdtempSync(join(tmpdir(), "script-revisions-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const clip = (line: string, id?: string) => ({ ...(id ? { id } : {}), title: "Hook", line, caption: null, visual: "talking head", duration_s: 4 });

function fresh(name: string) {
  const projectsDir = join(root, name);
  const key = createStudioProject({ slug: name, format: "ugc-ads", projectsDir, date: "2026-01-01", title: name, brief: { goal: "g", product: "p" } }).project.dirName;
  return { projectsDir, key };
}

describe("script revisions", () => {
  test("a new project has no revision and one variant that points at nothing", () => {
    const { projectsDir, key } = fresh("empty");
    const { project } = readProject(key, { projectsDir });
    expect(project.script_revisions).toEqual([]);
    expect(project.variants).toEqual([{ id: "main", label: "Main", revision: null }]);
  });

  test("each changed save makes a new identifiable revision and keeps the earlier ones", async () => {
    const { projectsDir, key } = fresh("saves");
    await mutateProject(key, (p) => applyScript(p, [clip("First draft")]), { projectsDir });
    const id = readProject(key, { projectsDir }).project.sequences[0]!.id;
    await mutateProject(key, (p) => applyScript(p, [clip("Second draft", id)]), { projectsDir });
    await mutateProject(key, (p) => applyScript(p, [clip("Third draft", id), clip("Another clip")]), { projectsDir });

    const { project } = readProject(key, { projectsDir });
    expect(project.script_revisions.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
    expect(project.script_revisions.map((r) => r.clips.map((c) => c.line))).toEqual([["First draft"], ["Second draft"], ["Third draft", "Another clip"]]);
    expect(new Set(project.script_revisions.map((r) => r.hash)).size).toBe(3);
    expect(project.variants).toEqual([{ id: "main", label: "Main", revision: "r3" }]);
  });

  test("saving the same text again does not add a revision", async () => {
    const { projectsDir, key } = fresh("same");
    await mutateProject(key, (p) => applyScript(p, [clip("Only draft")]), { projectsDir });
    const id = readProject(key, { projectsDir }).project.sequences[0]!.id;
    await mutateProject(key, (p) => applyScript(p, [clip("Only draft", id)]), { projectsDir });
    expect(readProject(key, { projectsDir }).project.script_revisions.map((r) => r.id)).toEqual(["r1"]);
  });

  test("a variant pinned to an older revision stays there while the latest one moves on", async () => {
    const { projectsDir, key } = fresh("pinned");
    await mutateProject(key, (p) => applyScript(p, [clip("v one")]), { projectsDir });
    const id = readProject(key, { projectsDir }).project.sequences[0]!.id;
    await mutateProject(key, (p) => applyScript(p, [clip("v two", id)]), { projectsDir });
    await mutateProject(key, (p) => void p.variants.push({ id: "alt", label: "Alt", revision: "r1" }), { projectsDir });
    await mutateProject(key, (p) => applyScript(p, [clip("v three", id)]), { projectsDir });
    expect(readProject(key, { projectsDir }).project.variants.map((v) => [v.id, v.revision])).toEqual([["main", "r3"], ["alt", "r1"]]);
  });

  test("a project saved before revisions existed gets its current script as r1, the same on every read", () => {
    const { projectsDir, key } = fresh("legacy");
    const file = join(projectsDir, key, "project.json");
    const old = JSON.parse(readFileSync(file, "utf8"));
    old.sequences = [{ id: "c1", duration_s: 4, beats: [], asset_refs: [], takes: [], line: "Written before revisions", caption: null, visual: "v", image_refs: [], audio_ref: null, title: "Hook" }];
    old.updated_at = "2025-12-01T10:00:00.000Z";
    delete old.script_revisions;
    delete old.variants;
    writeFileSync(file, JSON.stringify(old));

    const a = readProject(key, { projectsDir }).project;
    const b = readProject(key, { projectsDir }).project;
    expect(a.script_revisions).toEqual(b.script_revisions);
    expect(a.script_revisions).toHaveLength(1);
    expect(a.script_revisions[0]).toMatchObject({ id: "r1", created_at: "2025-12-01T10:00:00.000Z" });
    expect(a.variants).toEqual([{ id: "main", label: "Main", revision: "r1" }]);
    expect(upgradeProject(structuredClone(a)).script_revisions).toEqual(a.script_revisions);
  });

  test("the Script step's save (PATCH /api/projects/:key) records the revision", async () => {
    const { projectsDir, key } = fresh("api");
    const server = createStudioServer({ port: 0, projectsDir, watch: false, dbPath: ":memory:", libraryDir: join(root, "lib") });
    try {
      const patch = (clips: unknown[]) => fetch(`${server.url}/api/projects/${key}`, { method: "PATCH", headers: { origin: server.url, "content-type": "application/json" }, body: JSON.stringify({ clips }) }).then((r) => r.json());
      const first = await patch([clip("From the UI")]);
      expect(first.project.script_revisions.map((r: { id: string }) => r.id)).toEqual(["r1"]);
      const second = await patch([clip("Edited in the UI", first.project.sequences[0].id)]);
      expect(second.project.script_revisions.map((r: { id: string }) => r.id)).toEqual(["r1", "r2"]);
      expect(second.project.variants[0].revision).toBe("r2");
    } finally {
      await server.stop();
    }
  });
});
