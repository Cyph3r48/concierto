import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DownloadError, type Downloader } from "../net/downloader.ts";
import { createUgcFormats, UgcFormatsError } from "./ugc-formats.ts";

const item = (over: Record<string, unknown> = {}) => ({
  slug: "opi-jelly-123",
  category: "OPI",
  topic: "Nails",
  platform: "TikTok",
  hookType: "Unboxing",
  style: "Photo carousel",
  creator: "Nano (<10K)",
  durationSec: 0,
  kind: "carousel",
  slideCount: 4,
  views: null,
  publishedAt: "2025-07-09",
  openingLine: "At-home gel kit",
  url: "https://evil.example/x",
  media: { cover: "https://ugcformatsmedia.com/slides/123/1.webp" },
  source: { creatorHandle: "jelly", followers: 41, rates: { views_per_follower: 120 } },
  ...over,
});

const fake = (answer: () => Response, seen: string[] = []) => createUgcFormats({ fetch: (async (url: string) => (seen.push(url), answer())) as unknown as typeof fetch });

test("search maps a post and builds its links itself", async () => {
  const seen: string[] = [];
  const client = fake(() => Response.json({ count: 30, formats: [item()], facets: { topic: [{ value: "Nails", count: 3 }], hookType: [], style: [] } }), seen);
  const got = await client.search({ q: "gel", hook_type: "Unboxing" });
  expect(seen).toEqual(["https://www.ugcformats.com/api/formats?sort=reach&limit=24&q=gel&hookType=Unboxing"]);
  expect(got.total).toBe(30);
  expect(got.options).toEqual({ topics: ["Nails"], hook_types: [], styles: [] });
  expect(got.posts[0]).toMatchObject({
    brand: "OPI",
    kind: "carousel",
    slides: 4,
    duration_s: null,
    views: null,
    reach: 120,
    cover_url: "/api/formats/covers/123.webp",
    page_url: "https://www.ugcformats.com/formats/opi-jelly-123",
  });
});

test("every filter goes out under its own name, with a time limit", async () => {
  let sent: [string, RequestInit | undefined] | undefined;
  const client = createUgcFormats({ fetch: (async (url: string, init?: RequestInit) => ((sent = [url, init]), Response.json({ formats: [] }))) as unknown as typeof fetch });
  await client.search({ q: "a&b", topic: "Nails", hook_type: "POV", style: "Skit", sort: "saves" });
  expect(Object.fromEntries(new URL(sent![0]).searchParams)).toEqual({ q: "a&b", topic: "Nails", hookType: "POV", style: "Skit", sort: "saves", limit: "24" });
  expect(sent![1]?.signal).toBeInstanceOf(AbortSignal);
});

test("a malformed post is dropped, and a hostile slug or cover gives no post or no cover", async () => {
  const formats = [
    null,
    "nonsense",
    item({ slug: "../../etc" }),
    item({ slug: "a/b" }),
    item({ category: 7 }),
    item({ slug: "bad-host", media: { cover: "https://ugcformatsmedia.com.evil.example/covers/1.jpg" } }),
    item({ slug: "bad-path", media: { cover: "https://ugcformatsmedia.com/covers/../secret.jpg" } }),
    item({ slug: "good", media: { cover: "https://ugcformatsmedia.com/covers/9.jpg" }, source: null }),
  ];
  const got = await fake(() => Response.json({ count: 8, formats })).search({});
  expect(got.posts.map((p) => [p.slug, p.cover_url])).toEqual([
    ["bad-host", null],
    ["bad-path", null],
    ["good", "/api/formats/covers/9.jpg"],
  ]);
});

test("script gives the transcript, else the slide text", async () => {
  const spoken = fake(() => Response.json({ source: { transcript: [{ t: 1.5, text: "Hi" }], slideText: ["no"] } }));
  expect((await spoken.script("a")).lines).toEqual([{ t: 1.5, text: "Hi" }]);
  const slides = fake(() => Response.json({ source: { transcript: [], slideText: ["One", "", 4] } }));
  expect((await slides.script("a")).lines).toEqual([{ t: null, text: "One" }]);
});

test.each([
  [new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), 0],
  [new Response("slow down", { status: 429 }), 429],
  [new Response("boom", { status: 500 }), 500],
  [new Response("<html>"), 0],
  [new Response(`{"formats":[],"pad":"${"x".repeat(3 * 1024 * 1024)}"}`), 0],
])("an upstream refusal carries its status and no upstream text (%#)", async (response, status) => {
  const err = await fake(() => response).search({}).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UgcFormatsError);
  expect((err as UgcFormatsError).status).toBe(status);
  expect((err as Error).message).not.toContain("evil");
});

test("a cover is fetched from its own path and leaves nothing on disk", async () => {
  const calls: [string, string][] = [];
  const limits: unknown[] = [];
  const downloader = {
    async download(url: string, opts: { source: string; dest: string; kinds: string[]; signal?: AbortSignal }) {
      limits.push([opts.source, opts.kinds, opts.signal instanceof AbortSignal]);
      calls.push([url, opts.dest]);
      writeFileSync(opts.dest, "img");
      return { path: opts.dest, bytes: 3, hops: 0, type: { kind: "image", mime: "image/webp", ext: ".webp" } };
    },
  } as unknown as Downloader;
  const got = await createUgcFormats({ downloader }).cover("123.webp");
  expect(got.mime).toBe("image/webp");
  expect(new TextDecoder().decode(got.bytes)).toBe("img");
  expect(calls[0]![0]).toBe("https://ugcformatsmedia.com/slides/123/1.webp");
  expect(existsSync(dirname(calls[0]![1]))).toBe(false);
  expect(limits[0]).toEqual(["ugcformats", ["image"], true]);
  await createUgcFormats({ downloader }).cover("9.jpg");
  expect(calls[1]![0]).toBe("https://ugcformatsmedia.com/covers/9.jpg");

  const limited = { download: async () => Promise.reject(new DownloadError("rate_limited", "x", 429)) } as unknown as Downloader;
  expect((await createUgcFormats({ downloader: limited }).cover("1.jpg").catch((e: unknown) => e) as UgcFormatsError).status).toBe(429);
});
