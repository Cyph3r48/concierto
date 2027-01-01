/**
 * YouTube, through its official Data API: find videos to clip. It reads facts about videos and their thumbnails. It never fetches a
 * video: YouTube's terms do not allow that, so the user brings the file (SECURITY.md).
 *
 *   search(query)   the first 24 matches, with views, length and licence: one search call (100 free a day) and one cheap call
 *   cover(id)       a thumbnail, passed through the controlled downloader and not kept
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YOUTUBE_ID_RE, type YouTubeQuery, type YouTubeVideo } from "../../../../apps/studio/src/lib/contract.ts";
import { createAuthedFetch } from "../net/authed-fetch.ts";
import { type Downloader, downloader as defaultDownloader } from "../net/downloader.ts";

export const YOUTUBE_ORIGIN = "https://www.googleapis.com";
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const PAGE = 24;

/** `limit`: today's free searches are used up. `key`: Google refused the key. `down`: no usable answer. */
export class YouTubeError extends Error {
  constructor(readonly reason: "limit" | "key" | "down") {
    super(`YouTube search failed: ${reason}`);
  }
}

export interface YouTube {
  search(query: YouTubeQuery, signal?: AbortSignal): Promise<YouTubeVideo[]>;
  cover(id: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string }>;
}

type Loose = Record<string, unknown>;
const record = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** "PT1H2M3S" as seconds; null for a live stream ("P0D") or anything else. */
export function isoSeconds(raw: string): number | null {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(raw);
  return m ? m.slice(1).reduce((n, part, i) => n + Number(part ?? 0) * [86400, 3600, 60, 1][i]!, 0) || null : null;
}

function parseVideo(raw: unknown): YouTubeVideo | null {
  const item = record(raw);
  const snippet = record(item.snippet);
  const id = str(item.id);
  const title = str(snippet.title);
  if (!YOUTUBE_ID_RE.test(id) || !title) return null;
  const views = str(record(item.statistics).viewCount);
  return {
    id,
    title,
    channel: str(snippet.channelTitle),
    views: /^\d+$/.test(views) ? Number(views) : null,
    duration_s: isoSeconds(str(record(item.contentDetails).duration)),
    published_at: str(snippet.publishedAt) || null,
    reusable: record(item.status).license === "creativeCommon",
  };
}

const ORDER = { views: "viewCount", relevance: "relevance", newest: "date" } as const;

export function createYouTube(options: { apiKey: () => string; fetch?: typeof fetch; downloader?: Downloader }): YouTube {
  const doFetch = createAuthedFetch({ origin: YOUTUBE_ORIGIN, fetch: options.fetch });
  const downloads = options.downloader ?? defaultDownloader;
  const within = (signal?: AbortSignal): AbortSignal => (signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS));

  async function get(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<Loose> {
    const headers = { "X-goog-api-key": options.apiKey() }; // a header, so the key is never part of an address
    try {
      const res = await doFetch(`${YOUTUBE_ORIGIN}/youtube/v3/${path}?${new URLSearchParams(params)}`, { headers, signal: within(signal) });
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > MAX_JSON_BYTES) throw new YouTubeError("down");
        chunks.push(chunk);
      }
      const body = record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      if (res.ok) return body;
      const why = str(record(list(record(body.error).errors)[0]).reason);
      if (res.status === 429 || /quota|rateLimit/i.test(why)) throw new YouTubeError("limit");
      throw new YouTubeError([400, 401, 403].includes(res.status) ? "key" : "down");
    } catch (err) {
      throw err instanceof YouTubeError ? err : new YouTubeError("down");
    }
  }

  return {
    async search(query, signal) {
      const found = await get("search", {
        part: "id",
        type: "video",
        maxResults: String(PAGE),
        q: query.q,
        order: ORDER[query.sort ?? "views"],
        ...(query.length ? { videoDuration: query.length } : {}),
        ...(query.reusable ? { videoLicense: "creativeCommon" } : {}),
      }, signal);
      const ids = list(found.items).map((i) => str(record(record(i).id).videoId)).filter((id) => YOUTUBE_ID_RE.test(id));
      if (!ids.length) return [];
      const details = await get("videos", { part: "snippet,statistics,contentDetails,status", id: ids.join(",") }, signal);
      const byId = new Map(list(details.items).map(parseVideo).flatMap((v) => (v ? [[v.id, v] as const] : [])));
      const videos = ids.flatMap((id) => byId.get(id) ?? []);
      // YouTube's own order by views is only roughly that.
      return (query.sort ?? "views") === "views" ? videos.sort((a, b) => (b.views ?? 0) - (a.views ?? 0)) : videos;
    },

    async cover(id, signal) {
      if (!YOUTUBE_ID_RE.test(id)) throw new YouTubeError("down");
      const dir = mkdtempSync(join(tmpdir(), "concierto-cover-"));
      try {
        const got = await downloads.download(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { source: "youtube", dest: join(dir, "cover"), kinds: ["image"], signal: within(signal) });
        return { bytes: new Uint8Array(readFileSync(got.path)), mime: got.type.mime };
      } catch {
        throw new YouTubeError("down");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
