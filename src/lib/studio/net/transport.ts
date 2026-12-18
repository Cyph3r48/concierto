/**
 * The only code in Studio that opens a socket for remote media.
 *
 * `Bun.fetch` resolves names itself and cannot be told which address to use, so a hostile DNS
 * answer could change between the policy check and the connect. This transport takes the
 * address the downloader already validated, connects to exactly that address, and does the
 * TLS handshake with the original host name as SNI and as the name the certificate must
 * match. It speaks plain HTTP/1.1 (`Connection: close`, no compression) and never follows a
 * redirect: it reports the status and headers and leaves the policy to the caller.
 */
import { connect as tlsConnect, type ConnectionOptions } from "node:tls";

export interface TransportRequest {
  /** The URL being fetched. Its host name is used for SNI, certificate checks and `Host`. */
  url: URL;
  /** The validated IP address to connect to. */
  address: string;
  headers: Record<string, string>;
  /** Limit for connecting and receiving the response headers. */
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface TransportResponse {
  status: number;
  /** Lower-case names; repeated headers are joined with ", ". */
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
  /** Drop the connection without reading the rest. */
  close(): void;
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export interface PinnedTransportOptions {
  /** Extra trusted CA certificates. Production leaves this out; tests pass their own. */
  ca?: ConnectionOptions["ca"];
  /** Default 443. Tests use a loopback server. */
  port?: number;
}

const MAX_HEAD_BYTES = 64 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder("latin1");

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function indexOfSeq(hay: Uint8Array, needle: number[], from = 0): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** Pulls bytes from a socket in the sizes the HTTP framing needs. */
class ByteReader {
  private buf: Uint8Array = new Uint8Array(0);
  private done = false;
  constructor(private readonly it: AsyncIterator<Uint8Array>) {}

  private async fill(): Promise<boolean> {
    if (this.done) return false;
    const next = await this.it.next();
    if (next.done) {
      this.done = true;
      return false;
    }
    this.buf = concat(this.buf, next.value);
    return true;
  }

  /** Bytes up to and including the first `needle`, or null at end of stream. */
  async until(needle: number[], max: number): Promise<Uint8Array | null> {
    let from = 0;
    for (;;) {
      const at = indexOfSeq(this.buf, needle, from);
      if (at >= 0) {
        const out = this.buf.slice(0, at + needle.length);
        this.buf = this.buf.slice(at + needle.length);
        return out;
      }
      if (this.buf.length > max) throw new Error("HTTP header section too large");
      from = Math.max(0, this.buf.length - needle.length + 1);
      if (!(await this.fill())) return null;
    }
  }

  /** Up to `n` bytes (at least 1) or null at end of stream. */
  async take(n: number): Promise<Uint8Array | null> {
    if (!this.buf.length && !(await this.fill())) return null;
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(out.length);
    return out;
  }
}

async function* chunked(r: ByteReader): AsyncGenerator<Uint8Array> {
  for (;;) {
    const line = await r.until([13, 10], 1024);
    if (!line) throw new Error("Connection closed inside a chunked body");
    const size = parseInt(dec.decode(line).split(";")[0]!.trim(), 16);
    if (!Number.isInteger(size) || size < 0) throw new Error("Malformed chunk size");
    if (size === 0) return;
    let left = size;
    while (left > 0) {
      const part = await r.take(left);
      if (!part) throw new Error("Connection closed inside a chunk");
      left -= part.length;
      yield part;
    }
    await r.until([13, 10], 8);
  }
}

async function* fixed(r: ByteReader, length: number): AsyncGenerator<Uint8Array> {
  let left = length;
  while (left > 0) {
    const part = await r.take(left);
    if (!part) throw new Error("Connection closed before the body was complete");
    left -= part.length;
    yield part;
  }
}

async function* untilClose(r: ByteReader): AsyncGenerator<Uint8Array> {
  for (;;) {
    const part = await r.take(64 * 1024);
    if (!part) return;
    yield part;
  }
}

export function createPinnedTlsTransport(options: PinnedTransportOptions = {}): Transport {
  return async ({ url, address, headers, timeoutMs, signal }) => {
    const socket = tlsConnect({
      host: address,
      port: options.port ?? 443,
      // The certificate is checked against this name, not against the IP we dialled.
      servername: url.hostname,
      ALPNProtocols: ["http/1.1"],
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      ...(options.ca ? { ca: options.ca } : {}),
    });
    const close = () => socket.destroy();
    const onAbort = () => socket.destroy(new Error("aborted"));
    if (signal?.aborted) {
      close();
      throw new Error("aborted");
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => socket.destroy(new Error("timed out")), timeoutMs);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("secureConnect", () => resolve());
        socket.once("error", reject);
        socket.once("close", () => reject(new Error("connection closed")));
      });
      const lines = [
        `GET ${url.pathname}${url.search} HTTP/1.1`,
        `Host: ${url.hostname}`,
        "Accept: */*",
        "Accept-Encoding: identity",
        "Connection: close",
        ...Object.entries(headers).map(([k, v]) => `${k.replace(/[\r\n:]/g, "")}: ${v.replace(/[\r\n]/g, "")}`),
        "",
        "",
      ];
      socket.write(enc.encode(lines.join("\r\n")));
      const reader = new ByteReader((socket as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]());
      const head = await reader.until([13, 10, 13, 10], MAX_HEAD_BYTES);
      if (!head) throw new Error("Connection closed before a response");
      const [statusLine, ...headerLines] = dec.decode(head).split("\r\n").filter(Boolean);
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine ?? "")?.[1]);
      if (!Number.isInteger(status)) throw new Error("Malformed HTTP status line");
      const out: Record<string, string> = {};
      for (const line of headerLines) {
        const at = line.indexOf(":");
        if (at <= 0) continue;
        const name = line.slice(0, at).trim().toLowerCase();
        const value = line.slice(at + 1).trim();
        out[name] = name in out ? `${out[name]}, ${value}` : value;
      }
      clearTimeout(timer);
      const noBody = status === 204 || status === 304 || (status >= 100 && status < 200);
      const length = out["content-length"] !== undefined ? Number(out["content-length"]) : NaN;
      const body = noBody
        ? (async function* () {})()
        : /chunked/i.test(out["transfer-encoding"] ?? "")
          ? chunked(reader)
          : Number.isInteger(length) && length >= 0
            ? fixed(reader, length)
            : untilClose(reader);
      return {
        status,
        headers: out,
        body: (async function* () {
          try {
            yield* body;
          } finally {
            signal?.removeEventListener("abort", onAbort);
            close();
          }
        })(),
        close() {
          signal?.removeEventListener("abort", onAbort);
          close();
        },
      };
    } catch (err) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      close();
      throw err;
    }
  };
}

/** The transport Studio uses. */
export const pinnedTlsTransport: Transport = createPinnedTlsTransport();
