/**
 * POST /api/library/items/:id/media: the UI's "Import a local file" button. It runs the same
 * operation as `import-media`, fed by the bytes the browser sends.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer, type StudioServerHandle } from "../../../tools/studio/ui.ts";
import type { NormalizedItem } from "./types.ts";

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const needsFfmpeg = hasFfmpeg ? test : test.skip;
const ID = "tiktok:7700000000000000009";

let root: string;
let server: StudioServerHandle;
let clip: Uint8Array;

const item = (): NormalizedItem => ({
  id: ID, platform: "tiktok", media: "video", canonical_url: "https://www.tiktok.com/@x/video/7700000000000000009", author: "@x", author_followers: 10, title: null,
  caption: "kept", source_domain: "tiktok.com", published_at: null, width: null, height: null, duration_s: 1, metrics: null, thumb_url: null, media_url: null, raw: {},
});

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "import-api-"));
  if (hasFfmpeg) {
    const out = join(root, "clip.mp4");
    Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x284:rate=15:duration=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", out]);
    clip = new Uint8Array(readFileSync(out));
  }
  server = createStudioServer({ port: 0, projectsDir: join(root, "projects"), watch: false, dbPath: ":memory:", libraryDir: join(root, "library") });
  server.app.library.upsert([item()]);
  server.app.library.markUnavailable(ID, { status: "forbidden", message: "TikTok refused the download. Import a local file you may use." });
});
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

const post = (id: string, body: BodyInit, origin = server.url) => fetch(`${server.url}/api/library/items/${encodeURIComponent(id)}/media`, { method: "POST", headers: { origin, "content-type": "application/octet-stream" }, body });
const incoming = () => (existsSync(join(root, "library", ".incoming")) ? readdirSync(join(root, "library", ".incoming")) : []);

describe("importing a local file for a library item", () => {
  test("an unavailable item is listed with its note before the import", async () => {
    const got = await (await fetch(`${server.url}/api/library/items/${encodeURIComponent(ID)}`)).json();
    expect(got.item.media_unavailable).toMatchObject({ status: "forbidden" });
    expect(got.item.media_unavailable.message).toContain("Import a local file");
    expect(got.item.proxy_url).toBeNull();
  });

  test("a file that is not media is refused and leaves nothing behind", async () => {
    const res = await post(ID, "<html>sign in</html>");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("not an image or video");
    expect(incoming()).toEqual([]);
    expect(server.app.library.get(ID)?.media_status).toBe("forbidden");
  });

  test("a picture for a video item is refused", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const res = await post(ID, png);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("this item is a video");
  });

  test("a request from another origin is refused, an unknown item is a 404", async () => {
    expect((await post(ID, "x", "https://evil.example")).status).toBe(403);
    expect((await post("tiktok:123", "x")).status).toBe(404);
  });

  needsFfmpeg("a video is imported, the item becomes playable and the unavailable note clears", async () => {
    const res = await post(ID, clip as unknown as BodyInit);
    expect(res.status).toBe(200);
    const { item: wire } = await res.json();
    expect(wire.proxy_url).toContain("/api/library/media/tiktok/");
    expect(wire.media_unavailable).toBeNull();
    expect(wire.caption).toBe("kept");
    expect(server.app.library.mediaPath(ID, "media")).not.toBeNull();
    expect(incoming()).toEqual([]);
    expect(JSON.stringify(wire)).not.toContain(root);
  });
});

