/**
 * UGC Formats (ugcformats.com): a public library of real brand posts, read for ideas. No key.
 *
 *   search(query)   the first 24 matches (all a signed-out caller gets)
 *   script(slug)    one post's transcript, or its slide text
 *   cover(name)     a cover image, passed through the controlled downloader and not kept
 *
 * Their terms: watch there and link back. No video is fetched.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FormatPost, FormatQuery, FormatScript, FormatsResponse } from "../../../../apps/studio/src/lib/contract.ts";
import { createAuthedFetch } from "../net/authed-fetch.ts";
import { DownloadError, type Downloader, downloader as defaultDownloader } from "../net/downloader.ts";

export const UGC_FORMATS_ORIGIN = "https://www.ugcformats.com";
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const PAGE = 24;

const SLUG = /^[a-z0-9-]{1,120}$/;
const COVER_NAME = /^(\d{1,32})\.(jpg|webp)$/;
export const isFormatSlug = (value: string): boolean => SLUG.test(value);
export const isCoverName = (value: string): boolean => COVER_NAME.test(value);

/** `status` is upstream's, or 0 when there was no usable answer. */
export class UgcFormatsError extends Error {
  constructor(readonly status: number) {
    super(`UGC Formats answered ${status || "nothing usable"}`);
  }
}

export interface UgcFormats {
  search(query: FormatQuery, signal?: AbortSignal): Promise<FormatsResponse>;
  script(slug: string): Promise<FormatScript>;
  cover(name: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string }>;
}

type Loose = Record<string, unknown>;
const record = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** The two cover shapes upstream uses, as the name Studio serves them under. */
function coverUrl(raw: unknown): string | null {
  const m = /^https:\/\/ugcformatsmedia\.com\/(?:covers\/(\d{1,32})\.jpg|slides\/(\d{1,32})\/1\.webp)$/.exec(str(raw));
  return m ? `/api/formats/covers/${m[1] ? `${m[1]}.jpg` : `${m[2]}.webp`}` : null;
}

function parsePost(raw: unknown): FormatPost | null {
  const item = record(raw);
  const source = record(item.source);
  const slug = str(item.slug);
  const brand = str(item.category);
  if (!isFormatSlug(slug) || !brand) return null;
  return {
    slug,
    brand,
    topic: str(item.topic),
    platform: str(item.platform),
    hook_type: str(item.hookType),
    style: str(item.style),
    creator_handle: str(source.creatorHandle),
    creator_size: str(item.creator),
    followers: count(source.followers),
    kind: item.kind === "carousel" ? "carousel" : "video",
    duration_s: count(item.durationSec) || null,
    slides: count(item.slideCount) || null,
    views: count(item.views),
    reach: count(record(source.rates).views_per_follower),
    published_at: str(item.publishedAt) || null,
    opening_line: str(item.openingLine),
    cover_url: coverUrl(record(item.media).cover),
    page_url: `${UGC_FORMATS_ORIGIN}/formats/${slug}`,
  };
}

const facet = (v: unknown): string[] => list(v).map((o) => str(record(o).value)).filter(Boolean);

export function createUgcFormats(options: { fetch?: typeof fetch; downloader?: Downloader } = {}): UgcFormats {
  const doFetch = createAuthedFetch({ origin: UGC_FORMATS_ORIGIN, fetch: options.fetch });
  const downloads = options.downloader ?? defaultDownloader;

  const within = (signal?: AbortSignal): AbortSignal => (signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS));
  const get = async (path: string, signal?: AbortSignal): Promise<Loose> => {
    try {
      const res = await doFetch(`${UGC_FORMATS_ORIGIN}${path}`, { signal: within(signal) });
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        throw new UgcFormatsError(res.status);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > MAX_JSON_BYTES) throw new UgcFormatsError(0);
        chunks.push(chunk);
      }
      return record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch (err) {
      throw err instanceof UgcFormatsError ? err : new UgcFormatsError(0);
    }
  };

  return {
    async search(query, signal) {
      const params = new URLSearchParams({ sort: query.sort ?? "reach", limit: String(PAGE) });
      for (const [name, value] of [["q", query.q], ["topic", query.topic], ["hookType", query.hook_type], ["style", query.style]] as const) if (value) params.set(name, value);
      const body = await get(`/api/formats?${params}`, signal);
      if (!Array.isArray(body.formats)) throw new UgcFormatsError(0);
      const posts = body.formats.slice(0, PAGE).map(parsePost).filter((p): p is FormatPost => p !== null);
      const facets = record(body.facets);
      return { posts, total: count(body.count) ?? posts.length, options: { topics: facet(facets.topic), hook_types: facet(facets.hookType), styles: facet(facets.style) } };
    },

    async script(slug) {
      if (!isFormatSlug(slug)) throw new UgcFormatsError(0);
      const source = record((await get(`/api/formats/${slug}`)).source);
      const spoken = list(source.transcript)
        .map((line) => ({ t: count(record(line).t), text: str(record(line).text) }))
        .filter((line) => line.text);
      const lines = spoken.length ? spoken : list(source.slideText).map((text) => ({ t: null, text: str(text) })).filter((line) => line.text);
      return { slug, lines };
    },

    async cover(name, signal) {
      const match = COVER_NAME.exec(name);
      if (!match) throw new UgcFormatsError(0);
      const [, id, ext] = match;
      const url = ext === "jpg" ? `https://ugcformatsmedia.com/covers/${id}.jpg` : `https://ugcformatsmedia.com/slides/${id}/1.webp`;
      const dir = mkdtempSync(join(tmpdir(), "concierto-cover-"));
      try {
        const got = await downloads.download(url, { source: "ugcformats", dest: join(dir, "cover"), kinds: ["image"], signal: within(signal) });
        return { bytes: new Uint8Array(readFileSync(got.path)), mime: got.type.mime };
      } catch (err) {
        throw new UgcFormatsError(err instanceof DownloadError ? (err.status ?? 0) : 0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
