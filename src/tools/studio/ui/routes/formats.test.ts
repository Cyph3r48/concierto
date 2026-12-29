/** The UGC Formats routes over a fake client: no outside socket. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FormatQuery } from "../../../../../apps/studio/src/lib/contract.ts";
import { type UgcFormats, UgcFormatsError } from "../../../../lib/studio/providers/ugc-formats.ts";
import { createStudioServer, type StudioServerHandle } from "../../ui.ts";

const root = mkdtempSync(join(tmpdir(), "formats-routes-"));
let server: StudioServerHandle;
const asked: FormatQuery[] = [];
const found = { posts: [], total: 0, options: { topics: [], hook_types: [], styles: [] } };

const ugcFormats: UgcFormats = {
  async search(query) {
    asked.push(query);
    if (query.q === "busy") throw new UgcFormatsError(429);
    if (query.q === "down") throw new Error("secret upstream text");
    return found;
  },
  script: async (slug) => ({ slug, lines: [{ t: null, text: "Hi" }] }),
  cover: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: "image/webp" }),
};
const get = (path: string) => fetch(`${server.url}/api/formats${path}`);

beforeAll(() => {
  server = createStudioServer({ port: 0, projectsDir: join(root, "projects"), libraryDir: join(root, "library"), editsDir: join(root, "edits"), watch: false, services: { keyEnv: () => undefined, ugcFormats } });
});
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

test("search, script and cover", async () => {
  const res = await get("?q=%20gel%20&hook_type=Unboxing");
  expect(await res.json()).toEqual(found);
  expect(asked.at(-1)).toEqual({ q: "gel", topic: "", hook_type: "Unboxing", style: "", sort: "reach" });
  expect(await (await get("/a-1/script")).json()).toEqual({ slug: "a-1", lines: [{ t: null, text: "Hi" }] });
  const cover = await get("/covers/1.webp");
  expect([cover.status, cover.headers.get("content-type"), cover.headers.get("cache-control")]).toEqual([200, "image/webp", "private, max-age=86400"]);
  expect((await cover.bytes()).length).toBe(3);
});

test.each(["?sort=random", `?q=${"x".repeat(101)}`, `?topic=${"x".repeat(61)}`, "/BAD!/script", "/covers/1.svg", "/covers/..%2Fsettings.json"])("%s is refused", async (path) => {
  expect((await get(path)).status).toBe(400);
});

test("upstream trouble is a plain sentence", async () => {
  const busy = await get("?q=busy");
  expect([busy.status, ((await busy.json()) as { error: string }).error]).toEqual([429, "UGC Formats is busy. Try again in a minute."]);
  const down = await get("?q=down");
  expect(down.status).toBe(502);
  expect(await down.text()).not.toContain("secret");
});
