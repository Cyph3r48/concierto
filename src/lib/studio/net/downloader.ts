/**
 * The one downloader for server-side remote media: research covers and videos, provider
 * outputs, voice samples. It sends no credential of any kind: its requests carry a fixed
 * header set and nothing a caller can add to.
 *
 * For every hop (the first URL and each redirect) it
 *   1. applies the source's policy: https, port 443, no embedded credentials, a DNS name on
 *      the allowlist, never an IP literal;
 *   2. resolves the name once and refuses the hop unless every address is public;
 *   3. connects to one of those validated addresses, so DNS cannot change its answer between
 *      the check and the connect.
 * Redirects are never followed by the transport; the loop here follows them by hand, at
 * most `maxRedirects` times, and refuses a loop. The body is streamed to a temporary file
 * beside the destination under a size limit, its type is read from its first bytes, and only
 * then is it renamed into place. HLS and DASH playlists are rejected.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { basename, dirname, join } from "node:path";
import { assertPublicAddresses, checkDestination, type MediaKind, PolicyError, redactUrl, SOURCES, type SourceName, type SourcePolicy } from "./policy.ts";
import { pinnedTlsTransport, type Transport, type TransportResponse } from "./transport.ts";

export type Resolver = (hostname: string) => Promise<string[]>;

export const systemResolver: Resolver = async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map((r) => r.address);

export type DownloadErrorCode =
  | PolicyError["code"]
  | "dns_failed"
  | "redirect_loop"
  | "too_many_redirects"
  | "bad_redirect"
  | "sign_in_required"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "not_found"
  | "expired"
  | "http_error"
  | "timeout"
  | "network"
  | "too_large"
  | "empty"
  | "not_media"
  | "type_not_allowed"
  | "playlist_unsupported"
  | "aborted";

/** A download that did not happen. `message` is safe to log and to store: it never holds a query string. */
export class DownloadError extends Error {
  constructor(
    readonly code: DownloadErrorCode,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

export interface DetectedType {
  kind: MediaKind;
  mime: string;
  ext: string;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** The media type a file's first bytes say it is; `playlist` for HLS and DASH; null for anything else. */
export function detectType(head: Uint8Array): DetectedType | "playlist" | null {
  const text = new TextDecoder().decode(head.subarray(0, 256)).replace(/^﻿/, "").trimStart();
  if (text.startsWith("#EXTM3U") || /^<\?xml[\s\S]{0,200}<MPD[\s>]/.test(text) || text.startsWith("<MPD")) return "playlist";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: "image", mime: "image/jpeg", ext: ".jpg" };
  if (head.length >= 8 && head[0] === 0x89 && ascii(head, 1, 4) === "PNG") return { kind: "image", mime: "image/png", ext: ".png" };
  if (head.length >= 6 && ascii(head, 0, 4) === "GIF8") return { kind: "image", mime: "image/gif", ext: ".gif" };
  if (head.length >= 12 && ascii(head, 0, 4) === "RIFF") {
    const form = ascii(head, 8, 12);
    if (form === "WEBP") return { kind: "image", mime: "image/webp", ext: ".webp" };
    if (form === "WAVE") return { kind: "audio", mime: "audio/wav", ext: ".wav" };
  }
  if (head.length >= 12 && ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12);
    if (brand === "avif" || brand === "avis") return { kind: "image", mime: "image/avif", ext: ".avif" };
    if (brand === "M4A " || brand === "M4B ") return { kind: "audio", mime: "audio/mp4", ext: ".m4a" };
    if (brand === "qt  ") return { kind: "video", mime: "video/quicktime", ext: ".mov" };
    return { kind: "video", mime: "video/mp4", ext: ".mp4" };
  }
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return { kind: "video", mime: "video/webm", ext: ".webm" };
  if (head.length >= 3 && ascii(head, 0, 3) === "ID3") return { kind: "audio", mime: "audio/mpeg", ext: ".mp3" };
  if (head.length >= 2 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0) return { kind: "audio", mime: "audio/mpeg", ext: ".mp3" };
  return null;
}

export interface DownloadOptions {
  source: SourceName;
  /** The final path, or a function that picks it from the detected type (a pin's extension). */
  dest: string | ((type: DetectedType) => string);
  /** Narrow what this call accepts to fewer kinds than the source allows. */
  kinds?: readonly MediaKind[];
  signal?: AbortSignal;
}

export interface DownloadResult {
  path: string;
  bytes: number;
  type: DetectedType;
  /** How many redirects were followed. */
  hops: number;
}

export interface DownloaderOptions {
  resolve?: Resolver;
  transport?: Transport;
  /** Redirects followed before giving up. Default 4. */
  maxRedirects?: number;
  /** Connecting and receiving headers, per hop. Default 15 s. */
  headerTimeoutMs?: number;
  /** The whole download, redirects included. Default 120 s. */
  totalTimeoutMs?: number;
  /** Overrides for tests, by source name. */
  sources?: Readonly<Record<string, SourcePolicy>>;
}

export interface Downloader {
  download(url: string, options: DownloadOptions): Promise<DownloadResult>;
  /**
   * Store a response a trusted caller already fetched (a provider's own API answering with
   * the file itself) under the same status, type, size and atomic-move rules. `where` names it in errors.
   */
  saveResponse(res: TransportResponse, options: DownloadOptions & { where: string }): Promise<DownloadResult>;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SIGN_IN_PATH = /(^|[/_.-])(log-?in|sign-?in|signup|sign-?up|accounts?|auth|consent)([/_.?-]|$)/i;
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const failsStatus = (status: number, signed: boolean): DownloadErrorCode => {
  if (status === 401) return "unauthorized";
  if (status === 429) return "rate_limited";
  if (status === 410 || (signed && status === 403)) return "expired";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  return "http_error";
};

export function createDownloader(options: DownloaderOptions = {}): Downloader {
  const resolve = options.resolve ?? systemResolver;
  const transport = options.transport ?? pinnedTlsTransport;
  const maxRedirects = options.maxRedirects ?? 4;
  const headerTimeoutMs = options.headerTimeoutMs ?? 15_000;
  const totalTimeoutMs = options.totalTimeoutMs ?? 120_000;
  const sources = options.sources ?? SOURCES;

  async function download(rawUrl: string, opts: DownloadOptions): Promise<DownloadResult> {
    const policy = sources[opts.source];
    if (!policy) throw new DownloadError("policy_host", `Unknown media source ${opts.source}`);
    const kinds = opts.kinds ? policy.kinds.filter((k) => opts.kinds!.includes(k)) : policy.kinds;
    const deadline = AbortSignal.timeout(totalTimeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    const interrupted = (): DownloadError => (deadline.aborted ? new DownloadError("timeout", "The download took too long") : new DownloadError("aborted", "The download was canceled"));

    const seen = new Set<string>();
    let target = rawUrl;
    let res: TransportResponse | null = null;
    let hops = 0;
    try {
      for (;;) {
        if (signal.aborted) throw interrupted();
        let url: URL;
        try {
          url = checkDestination(target, policy);
        } catch (err) {
          if (err instanceof PolicyError) throw new DownloadError(err.code, err.message);
          throw err;
        }
        const key = `${url.origin}${url.pathname}${url.search}`;
        if (seen.has(key)) throw new DownloadError("redirect_loop", `Redirect loop at ${redactUrl(url)}`);
        seen.add(key);

        let addresses: string[];
        try {
          addresses = await resolve(url.hostname);
        } catch {
          throw new DownloadError("dns_failed", `${url.hostname} could not be resolved`);
        }
        try {
          assertPublicAddresses(url.hostname, addresses);
        } catch (err) {
          if (err instanceof PolicyError) throw new DownloadError(err.code, err.message);
          throw err;
        }

        // A fresh request every hop: fixed headers, never a cookie, never an Authorization.
        const headers: Record<string, string> = { "User-Agent": USER_AGENT, ...(hops === 0 && policy.referer ? { Referer: policy.referer } : {}) };
        try {
          res = await transport({ url, address: addresses[0]!, headers, timeoutMs: headerTimeoutMs, signal });
        } catch (err) {
          if (signal.aborted) throw interrupted();
          throw new DownloadError("network", `${redactUrl(url)} could not be fetched: ${err instanceof Error ? err.message.replace(/https?:\/\/\S+/g, "(url)") : "network error"}`);
        }

        if (REDIRECT_STATUSES.has(res.status)) {
          const location = res.headers.location;
          res.close();
          res = null;
          if (!location) throw new DownloadError("bad_redirect", `${redactUrl(url)} redirected without a Location`, null);
          if (hops >= maxRedirects) throw new DownloadError("too_many_redirects", `More than ${maxRedirects} redirects from ${redactUrl(rawUrl)}`);
          hops++;
          // Relative redirects resolve against this hop, and the result is checked like any other URL.
          let next: URL;
          try {
            next = new URL(location, url);
          } catch {
            throw new DownloadError("bad_redirect", `${redactUrl(url)} redirected to an invalid address`);
          }
          if (SIGN_IN_PATH.test(next.pathname)) throw new DownloadError("sign_in_required", `${redactUrl(url)} sent the request to a sign-in page`);
          target = next.href;
          continue;
        }
        break;
      }

      return await save(res, opts, { policy, kinds, hops, where: redactUrl(target), signal, interrupted });
    } finally {
      res?.close();
    }
  }

  async function saveResponse(res: TransportResponse, opts: DownloadOptions & { where: string }): Promise<DownloadResult> {
    const policy = sources[opts.source];
    if (!policy) throw new DownloadError("policy_host", `Unknown media source ${opts.source}`);
    const deadline = AbortSignal.timeout(totalTimeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    const kinds = opts.kinds ? policy.kinds.filter((k) => opts.kinds!.includes(k)) : policy.kinds;
    const interrupted = (): DownloadError => (deadline.aborted ? new DownloadError("timeout", "The download took too long") : new DownloadError("aborted", "The download was canceled"));
    try {
      return await save(res, opts, { policy, kinds, hops: 0, where: opts.where, signal, interrupted });
    } finally {
      res.close();
    }
  }

  return { download, saveResponse };
}


interface SaveContext {
  policy: SourcePolicy;
  kinds: readonly MediaKind[];
  hops: number;
  where: string;
  signal: AbortSignal;
  interrupted: () => DownloadError;
}

/** Judge a final response (status, declared type, length), then stream it to disk under the limits. */
async function save(res: TransportResponse, opts: DownloadOptions, c: SaveContext): Promise<DownloadResult> {
  const { policy, where } = c;
  if (res.status < 200 || res.status >= 300) {
    const status = res.status;
    res.close();
    throw new DownloadError(failsStatus(status, policy.signed), `${where} answered ${status}`, status);
  }
  const declared = (res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (/mpegurl|dash\+xml/.test(declared)) throw new DownloadError("playlist_unsupported", `${where} is a streaming playlist, which is not supported`);
  if (declared === "text/html" || declared === "application/xhtml+xml") throw new DownloadError("sign_in_required", `${where} returned a web page instead of media (usually a sign-in wall)`);
  const length = Number(res.headers["content-length"]);
  if (Number.isFinite(length) && length > policy.maxBytes) throw new DownloadError("too_large", `${where} is ${length} bytes; the limit is ${policy.maxBytes}`);
  return writeBody(res, opts, c.kinds, policy.maxBytes, where, c.hops, c.signal, c.interrupted);
}

async function writeBody(
  res: TransportResponse,
  opts: DownloadOptions,
  kinds: readonly MediaKind[],
  maxBytes: number,
  where: string,
  hops: number,
  signal: AbortSignal,
  interrupted: () => DownloadError,
): Promise<DownloadResult> {
  const iterator = res.body[Symbol.asyncIterator]();
  let head = new Uint8Array(0);
  let type = null as DetectedType | null;
  let dest = "";
  let tmp = null as string | null;
  let handle = null as FileHandle | null;
  let total = 0;

  /** The first bytes are in: judge them, and only then create the temporary file. */
  const begin = async () => {
    type = judge(head, kinds, where);
    dest = typeof opts.dest === "string" ? opts.dest : opts.dest(type);
    mkdirSync(dirname(dest), { recursive: true });
    tmp = join(dirname(dest), `.${basename(dest)}.part.${process.pid}.${randomBytes(4).toString("hex")}`);
    handle = await open(tmp, "w");
    await handle.write(head);
  };

  try {
    for (;;) {
      if (signal.aborted) throw interrupted();
      let next: IteratorResult<Uint8Array>;
      try {
        next = await iterator.next();
      } catch (err) {
        if (signal.aborted) throw interrupted();
        throw new DownloadError("network", `${where} stopped sending: ${err instanceof Error ? err.message.replace(/https?:\/\/\S+/g, "(url)") : "network error"}`);
      }
      if (next.done) break;
      total += next.value.length;
      if (total > maxBytes) throw new DownloadError("too_large", `${where} is larger than the ${maxBytes} byte limit`);
      if (handle) {
        await handle.write(next.value);
        continue;
      }
      const merged = new Uint8Array(head.length + next.value.length);
      merged.set(head, 0);
      merged.set(next.value, head.length);
      head = merged;
      if (head.length >= 32) await begin();
    }
    if (!handle) {
      if (!head.length) throw new DownloadError("empty", `${where} came back empty`);
      await begin();
    }
    await handle!.close();
    handle = null;
    renameSync(tmp!, dest);
    tmp = null;
    return { path: dest, bytes: total, type: type!, hops };
  } finally {
    await handle?.close().catch(() => {});
    if (tmp) rmSync(tmp, { force: true });
  }
}

function judge(head: Uint8Array, kinds: readonly MediaKind[], where: string): DetectedType {
  const type = detectType(head);
  if (type === "playlist") throw new DownloadError("playlist_unsupported", `${where} is a streaming playlist, which is not supported`);
  if (!type) throw new DownloadError("not_media", `${where} is not an image, video or audio file`);
  if (!kinds.includes(type.kind)) throw new DownloadError("type_not_allowed", `${where} is ${type.kind}, which this source may not deliver here`);
  return type;
}

/** The downloader Studio uses: system DNS and the pinned TLS transport. */
export const downloader: Downloader = createDownloader();
