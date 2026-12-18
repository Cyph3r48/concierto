/**
 * Acceptance suite for fix 1: no browser-cookie access. A refused public fetch keeps the
 * reference, marks its media unavailable with an actionable status, and the operator imports a
 * local file. Runs offline: a fixture resolver and transport stand in for the platform's CDN.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStudioDb, MEMORY_DB } from "../db.ts";
import { FILES, fixtureNet, PUBLIC_IP } from "../net/fixtures.ts";
import { createLibrary, type Library } from "./library.ts";
import { ensureMedia, importLocalMedia } from "./media.ts";
import type { NormalizedItem } from "./types.ts";

const hasFfmpeg = Bun.which("ffmpeg") !== null && Bun.which("ffprobe") !== null;
const needsFfmpeg = hasFfmpeg ? test : test.skip;

const HOST = "v16.tiktokcdn.com";
const ID = "tiktok:7700000000000000001";
const dns = { [HOST]: [PUBLIC_IP] };

let root: string;
let library: Library;
let realMp4: Uint8Array;

function item(over: Partial<NormalizedItem> = {}): NormalizedItem {
  return {
    id: ID,
    platform: "tiktok",
    media: "video",
    canonical_url: "https://www.tiktok.com/@someone/video/7700000000000000001",
    author: "@someone",
    author_followers: 1000,
    title: null,
    caption: "a public reference with research notes",
    source_domain: "tiktok.com",
    published_at: null,
    width: null,
    height: null,
    duration_s: 2,
    metrics: { views: 5000, likes: 100, comments: 5, shares: 2, saves: 3 },
    thumb_url: null,
    media_url: `https://${HOST}/video/a.mp4?X-Signature=SECRETSIG`,
    raw: {},
    ...over,
  };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "media-test-"));
  if (hasFfmpeg) {
    const out = join(root, "real.mp4");
    const p = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x284:rate=15:duration=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", out]);
    if (p.exitCode !== 0) throw new Error("ffmpeg could not make the fixture clip");
    realMp4 = new Uint8Array(readFileSync(out));
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  const mediaDir = mkdtempSync(join(root, "lib-"));
  library = createLibrary(openStudioDb(MEMORY_DB), { mediaDir });
  library.upsert([item()]);
});

describe("a refused public fetch", () => {
  const cases: Array<[string, { status: number; headers?: Record<string, string>; body?: Uint8Array }, string]> = [
    ["401", { status: 401 }, "unauthorized"],
    ["403", { status: 403 }, "forbidden"],
    ["429", { status: 429, headers: { "retry-after": "60" } }, "rate_limited"],
    ["a sign-in page served as 200", { status: 200, headers: { "content-type": "text/html" }, body: FILES.html() }, "sign_in_required"],
    ["a redirect to a sign-in page", { status: 302, headers: { location: `https://${HOST}/accounts/login/?next=/a.mp4` } }, "sign_in_required"],
  ];

  test.each(cases)("%s completes with an actionable status, keeps the reference, and never retries with credentials", async (_name, reply, status) => {
    const net = fixtureNet({ dns, routes: { "*": reply } });
    const row = await ensureMedia(library, ID, { downloader: net.downloader });

    expect(row.media_status).toBe(status);
    expect(row.media_note).toContain("Import a local file");
    expect(row.media_file).toBeNull();
    // The reference survives: link, caption and the CDN address stay for a later try.
    expect(row.canonical_url).toContain("tiktok.com/@someone/video/");
    expect(row.caption).toBe("a public reference with research notes");
    expect(row.remote_media).toContain(HOST);
    // One attempt, no cookie of any kind, no second request in another guise.
    expect(net.hits).toHaveLength(1);
    expect(Object.keys(net.hits[0]!.headers).map((h) => h.toLowerCase())).not.toContain("cookie");
    // The status is not a secret-bearing string.
    expect(row.media_note).not.toContain("SECRETSIG");
  });

  test("the status reaches the browser's view of the item", async () => {
    const net = fixtureNet({ dns, routes: { "*": { status: 403 } } });
    await ensureMedia(library, ID, { downloader: net.downloader });
    const { toWireItem } = await import("./library.ts");
    const wire = toWireItem(library.get(ID)!);
    expect(wire.media_unavailable).toMatchObject({ status: "forbidden" });
    expect(JSON.stringify(wire)).not.toContain("tiktokcdn");
  });

  test("an item scraped without a media address is marked unavailable, not failed", async () => {
    library.upsert([item({ id: "tiktok:7700000000000000002", media_url: null })]);
    const net = fixtureNet({ dns, routes: {} });
    const row = await ensureMedia(library, "tiktok:7700000000000000002", { downloader: net.downloader });
    expect(row.media_status).toBe("no_source");
    expect(net.hits).toHaveLength(0);
  });

  test("a host outside the allowlist is refused before a connection", async () => {
    library.upsert([item({ id: "tiktok:7700000000000000003", media_url: "https://evil.example/a.mp4" })]);
    const net = fixtureNet({ dns, routes: {} });
    const row = await ensureMedia(library, "tiktok:7700000000000000003", { downloader: net.downloader });
    expect(row.media_status).toBe("blocked");
    expect(net.hits).toHaveLength(0);
  });
});

describe("with a synthetic browser profile on the machine", () => {
  test("the worker reads no profile or cookie file and sends no Cookie header", async () => {
    // A profile of each browser family, with canary content, under a HOME the process is pointed at.
    const home = mkdtempSync(join(root, "home-"));
    const canaries = [
      join(home, ".config/google-chrome/Default/Cookies"),
      join(home, ".config/chromium/Default/Cookies"),
      join(home, ".mozilla/firefox/abcd.default/cookies.sqlite"),
      join(home, ".config/BraveSoftware/Brave-Browser/Default/Cookies"),
      join(home, "cookies.txt"),
    ];
    for (const file of canaries) {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, "CANARY-SESSION-COOKIE");
      utimesSync(file, new Date(2001, 0, 1), new Date(2001, 0, 1));
    }

    // inotifywait is the evidence that nothing opened or read them; without it the test still
    // checks the request headers and the source scan in `no-bypass.test.ts`.
    const watcher = Bun.which("inotifywait")
      ? Bun.spawn(["inotifywait", "-m", "-r", "-q", "-e", "open,access,close_nowrite,modify", "--format", "%w%f %e", home], { stdout: "pipe", stderr: "ignore" })
      : null;
    const events: string[] = [];
    if (watcher) {
      (async () => {
        for await (const chunk of watcher.stdout as unknown as AsyncIterable<Uint8Array>) events.push(new TextDecoder().decode(chunk));
      })();
      await Bun.sleep(150);
    }

    const savedHome = process.env.HOME;
    const savedXdg = process.env.XDG_CONFIG_HOME;
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    try {
      for (const reply of [{ status: 401 }, { status: 403 }, { status: 429 }, { status: 200, headers: { "content-type": "text/html" }, body: FILES.html() }]) {
        const net = fixtureNet({ dns, routes: { "*": reply } });
        const row = await ensureMedia(library, ID, { downloader: net.downloader });
        expect(row.media_status).not.toBeNull();
        for (const hit of net.hits) expect(Object.keys(hit.headers).map((h) => h.toLowerCase())).not.toContain("cookie");
      }
    } finally {
      process.env.HOME = savedHome;
      if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = savedXdg;
    }

    if (watcher) {
      await Bun.sleep(200);
      watcher.kill();
      expect(events.join("")).toBe("");
    }
    for (const file of canaries) expect(readFileSync(file, "utf8")).toBe("CANARY-SESSION-COOKIE");
  });
});

describe("public download and local import both succeed", () => {
  needsFfmpeg("a public download lands as a playable item with its proxy and cover", async () => {
    const net = fixtureNet({ dns, routes: { "*": { status: 200, headers: { "content-type": "video/mp4" }, body: realMp4 } } });
    const row = await ensureMedia(library, ID, { downloader: net.downloader });
    expect(row.media_status).toBeNull();
    expect(row.media_file).toBe("tiktok/7700000000000000001.mp4");
    expect(existsSync(library.mediaPath(ID, "media")!)).toBe(true);
    expect(library.mediaPath(ID, "proxy")).not.toBeNull();
    expect(row.width).toBe(160);
  });

  needsFfmpeg("importing a local file after a refusal clears the status and needs no network", async () => {
    const refused = fixtureNet({ dns, routes: { "*": { status: 403 } } });
    expect((await ensureMedia(library, ID, { downloader: refused.downloader })).media_status).toBe("forbidden");

    const local = join(root, "mine.mp4");
    writeFileSync(local, realMp4);
    const row = await importLocalMedia(library, ID, local);
    expect(row.media_status).toBeNull();
    expect(row.media_note).toBeNull();
    expect(row.media_file).toBe("tiktok/7700000000000000001.mp4");
    expect(library.mediaPath(ID, "proxy")).not.toBeNull();
    expect(existsSync(local)).toBe(true); // the original stays where it was
  });

  test("a local import refuses a file that is not what it says it is", async () => {
    const fake = join(root, "fake.mp4");
    writeFileSync(fake, "plain text pretending to be a video".repeat(10));
    await expect(importLocalMedia(library, ID, fake)).rejects.toThrow(/not an image or video/);
    const png = join(root, "pic.png");
    writeFileSync(png, FILES.png());
    await expect(importLocalMedia(library, ID, png)).rejects.toThrow(/image, but this item is a video/);
    expect(library.get(ID)!.media_file).toBeNull();
  });

  test("a pin's image downloads through the same path, and an image import works offline", async () => {
    library.upsert([
      {
        ...item({ id: "pinterest:99", platform: "pinterest", media: "image", canonical_url: "https://www.pinterest.com/pin/99/", metrics: null, media_url: "https://i.pinimg.com/originals/aa/bb/x.jpg", thumb_url: null }),
      },
    ]);
    const net = fixtureNet({ dns: { "i.pinimg.com": [PUBLIC_IP] }, routes: { "*": { status: 200, headers: { "content-type": "image/jpeg" }, body: FILES.jpg() } } });
    const row = await ensureMedia(library, "pinterest:99", { downloader: net.downloader });
    expect(row.media_file).toBe("pinterest/99.full.jpg");
    expect(net.hits[0]!.address).toBe(PUBLIC_IP);
  });
});
