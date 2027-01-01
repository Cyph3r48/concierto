import { expect, test } from "bun:test";
import { createYouTube, isoSeconds, YouTubeError } from "./youtube.ts";

const ID = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"] as const;
const video = (id: string, views: string | undefined, over: Record<string, unknown> = {}) => ({
  id, snippet: { title: `Video ${id[0]}`, channelTitle: "Chan", publishedAt: "2026-01-01T00:00:00Z" }, statistics: { viewCount: views }, contentDetails: { duration: "PT1H2M3S" }, status: { license: "youtube" }, ...over,
});
const KEY = "AIza-dummy";

function fake(answers: Record<string, () => Response>) {
  const seen: { url: URL; init: RequestInit }[] = [];
  const client = createYouTube({ apiKey: () => KEY, fetch: (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    seen.push({ url: u, init });
    return answers[u.pathname.split("/").at(-1)!]!();
  }) as unknown as typeof fetch });
  return { client, seen };
}

test("search asks for ids, then their details, and puts the most watched first; the key travels in a header only", async () => {
  const { client, seen } = fake({
    search: () => Response.json({ items: [...ID.map((videoId) => ({ id: { videoId } })), { id: { videoId: "../../etc" } }] }),
    videos: () => Response.json({ items: [video(ID[0], "5"), video(ID[1], "9000", { status: { license: "creativeCommon" } }), video(ID[2], undefined, { snippet: {} })] }),
  });
  const got = await client.search({ q: "mr beast & co", length: "long", reusable: true });
  expect(got.map((v) => v.id)).toEqual([ID[1], ID[0]]);
  expect(got[0]).toEqual({ id: ID[1], title: "Video b", channel: "Chan", views: 9000, duration_s: 3723, published_at: "2026-01-01T00:00:00Z", reusable: true });
  expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ part: "id", type: "video", maxResults: "24", q: "mr beast & co", order: "viewCount", videoDuration: "long", videoLicense: "creativeCommon" });
  expect(seen[1]!.url.searchParams.get("id")).toBe(ID.join(","));
  for (const { url, init } of seen) {
    expect(url.href).not.toContain(KEY);
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe(KEY);
  }
});

test("nothing found costs no second call", async () => {
  const { client, seen } = fake({ search: () => Response.json({ items: [] }) });
  expect(await client.search({ q: "zzz" })).toEqual([]);
  expect(seen).toHaveLength(1);
});

test("a used-up day, a refused key and an outage are told apart", async () => {
  const error = (status: number, reason: string) => () => Response.json({ error: { message: "secret", errors: [{ reason }] } }, { status });
  for (const [answer, reason] of [[error(403, "quotaExceeded"), "limit"], [error(400, "badRequest"), "key"], [error(403, "accessNotConfigured"), "key"], [error(500, "backendError"), "down"], [() => new Response("<html>"), "down"], [() => Response.redirect("https://evil.example", 302), "down"]] as const) {
    const err = await fake({ search: answer as () => Response }).client.search({ q: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(YouTubeError);
    expect(err.reason).toBe(reason);
  }
});

test("lengths", () => {
  expect(["PT45S", "PT20M", "P1DT1H", "P0D", "nonsense"].map(isoSeconds)).toEqual([45, 1200, 90000, null, null]);
});
