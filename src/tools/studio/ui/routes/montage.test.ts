/** The Montage settings routes: the end text is validated, saved and removed. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtProject } from "../../../../lib/studio/montage/built-project.fixture.ts";
import { readProject } from "../../../../lib/studio-project.ts";
import { createStudioServer, type StudioServerHandle } from "../../ui.ts";

let root: string;
let server: StudioServerHandle;
let key: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "montage-routes-"));
  const built = await builtProject(root, "built");
  key = built.key;
  server = createStudioServer({ port: 0, projectsDir: built.projectsDir, watch: false, dbPath: ":memory:", libraryDir: join(root, "library"), editsDir: join(root, "edits") });
});
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

const patch = (end_text: unknown) => fetch(`${server.url}/api/projects/${key}/edit`, { method: "PATCH", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify({ end_text }) });
const saved = () => readProject(key, { projectsDir: server.projectsDir }).project.edit;

test("the end text is trimmed, defaults to 5 seconds, and an empty text removes it", async () => {
  expect((await patch({ text: "  Example.shop " })).status).toBe(200);
  expect(saved().end_text).toEqual({ text: "Example.shop", detail: "", seconds: 5 });
  expect((await patch({ text: "Example.shop", detail: "handmade", seconds: 60 })).status).toBe(200);
  expect(saved().end_text).toEqual({ text: "Example.shop", detail: "handmade", seconds: 60 });
  expect((await patch({ text: "  " })).status).toBe(200);
  expect("end_text" in saved()).toBe(false);
});

test("over-long, multi-line or out-of-range end text is refused", async () => {
  for (const bad of [{ text: "x".repeat(41) }, { text: "a\nb" }, { text: "a\n" }, { text: "a", detail: "b\u0007" }, { text: "a", detail: "x".repeat(41) }, { text: "a", seconds: 0 }, { text: "a", seconds: 61 }, { text: 7 }, {}, { text: "a", colour: "red" }, "a"]) {
    expect([bad, (await patch(bad)).status]).toEqual([bad, 400]);
  }
  expect(saved().end_text).toBeUndefined();
});
