/**
 * Fixtures for tests of anything that fetches remote media: a resolver whose answers the test
 * controls, and a transport that serves canned responses and records every connection. With
 * both injected, a test needs no network and can prove what was (not) connected to.
 */
import { createDownloader, type Downloader, type DownloaderOptions, type Resolver } from "./downloader.ts";
import type { SourcePolicy } from "./policy.ts";
import type { Transport, TransportRequest, TransportResponse } from "./transport.ts";

export interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: Uint8Array | string | AsyncIterable<Uint8Array>;
}

export interface Hit {
  url: string;
  address: string;
  headers: Record<string, string>;
}

const enc = new TextEncoder();

/** Minimal valid-looking files, enough for the type sniffer. */
export const FILES = {
  mp4: (size = 4096): Uint8Array => {
    const out = new Uint8Array(size);
    out.set([0, 0, 0, 0x18, ...enc.encode("ftypisom"), 0, 0, 2, 0, ...enc.encode("isomiso2")], 0);
    return out;
  },
  png: (size = 2048): Uint8Array => {
    const out = new Uint8Array(size);
    out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    return out;
  },
  jpg: (size = 2048): Uint8Array => {
    const out = new Uint8Array(size);
    out.set([0xff, 0xd8, 0xff, 0xe0], 0);
    return out;
  },
  mp3: (size = 2048): Uint8Array => {
    const out = new Uint8Array(size);
    out.set(enc.encode("ID3"), 0);
    return out;
  },
  html: (): Uint8Array => enc.encode("<!doctype html><html><body>Log in to continue</body></html>"),
  m3u8: (): Uint8Array => enc.encode("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:2.0,\nseg0.ts\n"),
};

export interface FixtureNet {
  downloader: Downloader;
  /** Every connection the transport was asked to make, in order. */
  hits: Hit[];
  /** Every host name the resolver was asked about, in order. */
  lookups: string[];
}

export interface FixtureNetOptions {
  /** `host/path` → reply, or a function of the request. `*` answers anything not listed. */
  routes: Record<string, Reply | ((hit: Hit) => Reply)>;
  /** Host name → addresses, or a function that can answer differently each time. */
  dns?: Record<string, string[] | (() => string[])>;
  sources?: Readonly<Record<string, SourcePolicy>>;
  downloader?: Omit<DownloaderOptions, "resolve" | "transport" | "sources">;
}

function stream(body: Reply["body"]): AsyncIterable<Uint8Array> {
  if (body && typeof body === "object" && Symbol.asyncIterator in body) return body as AsyncIterable<Uint8Array>;
  const bytes = typeof body === "string" ? enc.encode(body) : (body ?? new Uint8Array(0));
  return (async function* () {
    // Small chunks, so a size limit has to be enforced while streaming.
    for (let i = 0; i < bytes.length; i += 1024) yield bytes.subarray(i, i + 1024);
  })();
}

export function fixtureNet(options: FixtureNetOptions): FixtureNet {
  const hits: Hit[] = [];
  const lookups: string[] = [];
  const resolve: Resolver = async (host) => {
    lookups.push(host);
    const answer = options.dns?.[host];
    if (!answer) throw new Error(`no DNS fixture for ${host}`);
    return typeof answer === "function" ? answer() : answer;
  };
  const transport: Transport = async (req: TransportRequest): Promise<TransportResponse> => {
    const hit: Hit = { url: req.url.href, address: req.address, headers: { ...req.headers } };
    hits.push(hit);
    const route = options.routes[`${req.url.hostname}${req.url.pathname}`] ?? options.routes["*"];
    if (!route) throw new Error(`no route fixture for ${req.url.hostname}${req.url.pathname}`);
    const reply = typeof route === "function" ? route(hit) : route;
    if (reply.status === 0) {
      // A server that never answers: ends when the caller's signal does.
      await new Promise<never>((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    }
    const headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { status: reply.status, headers, body: stream(reply.body), close() {} };
  };
  return {
    downloader: createDownloader({ ...options.downloader, resolve, transport, sources: options.sources }),
    hits,
    lookups,
  };
}

/** A source policy for tests, on `.test` host names. */
export function testSource(name: SourcePolicy["name"], hosts: string[], extra: Partial<SourcePolicy> = {}): SourcePolicy {
  return { name, hosts, kinds: ["image", "video", "audio"], maxBytes: 10 * 1024 * 1024, signed: false, ...extra };
}

export const PUBLIC_IP = "93.184.216.34";
