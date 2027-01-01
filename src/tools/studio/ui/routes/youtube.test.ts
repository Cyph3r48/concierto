/** The YouTube routes over a fake client: no outside socket. */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { YouTubeQuery } from "../../../../../apps/studio/src/lib/contract.ts";
import { YouTubeError, type YouTube } from "../../../../lib/studio/providers/youtube.ts";
import { createStudioServer } from "../../ui.ts";

const root = mkdtempSync(join(tmpdir(), "youtube-routes-"));
const asked: YouTubeQuery[] = [];
const youtube: YouTube = {
  async search(query) {
    asked.push(query);
    if (query.q === "busy") throw new YouTubeError("limit");
    if (query.q === "down") throw new Error("secret upstream text");
    return [];
  },
  cover: async () => ({ bytes: new Uint8Array([1, 2]), mime: "image/jpeg" }),
};
const start = (name: string, client?: YouTube) => createStudioServer({ port: 0, projectsDir: join(root, name, "p"), libraryDir: join(root, name, "l"), editsDir: join(root, name, "e"), watch: false, services: { keyEnv: () => undefined, youtube: client } });
const server = start("fake", youtube);
const keyless = start("keyless");
afterAll(async () => {
  await Promise.all([server.stop(), keyless.stop()]);
  rmSync(root, { recursive: true, force: true });
});
const get = (path: string, s = server) => fetch(`${s.url}/api/youtube${path}`);

test("search and thumbnail", async () => {
  expect(await (await get("?q=%20mr%20beast%20&length=long&reusable=1")).json()).toEqual({ videos: [] });
  expect(asked.at(-1)).toEqual({ q: "mr beast", sort: "views", length: "long", reusable: true });
  const cover = await get("/covers/dQw4w9WgXcQ");
  expect([cover.status, cover.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
});

test.each(["", "?q=", `?q=${"x".repeat(101)}`, "?q=a&sort=random", "?q=a&length=short", "/covers/nope", "/covers/..%2F..%2Fx"])("%p is refused", async (path) => {
  expect((await get(path)).status).toBe(400);
});

test("no key, no searches left and an outage are plain sentences", async () => {
  const none = await get("?q=x", keyless);
  expect([none.status, ((await none.json()) as { error: string }).error]).toEqual([409, "Add your free YouTube key in Settings to search."]);
  expect((await get("?q=busy")).status).toBe(429);
  const down = await get("?q=down");
  expect(down.status).toBe(502);
  expect(await down.text()).not.toContain("secret");
});
