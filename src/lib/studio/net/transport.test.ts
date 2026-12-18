/**
 * The real transport, against a local TLS server with a throwaway certificate for `media.test`.
 * `media.test` is not in DNS: the connection can only succeed because the transport dials the
 * address it was given, and it must still check the certificate against the host name.
 * Needs the `openssl` binary to make the certificate; the tests are skipped without it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:tls";
import { createPinnedTlsTransport } from "./transport.ts";

const hasOpenssl = Bun.which("openssl") !== null;
const maybe = hasOpenssl ? describe : describe.skip;

maybe("pinned TLS transport", () => {
  let dir: string;
  let server: Server;
  let cert: Buffer;
  let port: number;
  const sni: string[] = [];
  const requests: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "tls-test-"));
    const gen = Bun.spawnSync(
      ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "2", "-subj", "/CN=media.test", "-addext", "subjectAltName=DNS:media.test"],
      { stdout: "ignore", stderr: "ignore" },
    );
    if (gen.exitCode !== 0) throw new Error("openssl could not make a test certificate");
    cert = readFileSync(join(dir, "c.pem"));
    server = createServer({ key: readFileSync(join(dir, "k.pem")), cert, SNICallback: (name, cb) => (sni.push(name), cb(null, undefined as never)) }, (socket) => {
      socket.once("data", (data) => {
        const head = data.toString();
        requests.push(head);
        if (head.includes("GET /chunked ")) {
          socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: video/mp4\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n");
        } else if (head.includes("GET /redirect ")) {
          socket.write("HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 0\r\n\r\n");
        } else {
          const body = "x".repeat(70_000);
          socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nContent-Type: image/png\r\n\r\n${body}`);
        }
        socket.end();
      });
    }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const read = async (body: AsyncIterable<Uint8Array>) => {
    let text = "";
    for await (const chunk of body) text += new TextDecoder().decode(chunk);
    return text;
  };
  const fetchVia = (host: string, path: string) => createPinnedTlsTransport({ ca: cert, port })({ url: new URL(`https://${host}${path}`), address: "127.0.0.1", headers: { "User-Agent": "test" }, timeoutMs: 3000 });

  test("connects to the given address, sends the host name as SNI and Host, and reads a Content-Length body", async () => {
    const res = await fetchVia("media.test", "/a?sig=1");
    expect(res.status).toBe(200);
    expect((await read(res.body)).length).toBe(70_000);
    expect(sni).toContain("media.test");
    const head = requests.at(-1)!;
    expect(head).toContain("GET /a?sig=1 HTTP/1.1");
    expect(head).toContain("Host: media.test");
    expect(head.toLowerCase()).not.toContain("cookie");
    expect(head.toLowerCase()).not.toContain("authorization");
  });

  test("decodes a chunked body", async () => {
    const res = await fetchVia("media.test", "/chunked");
    expect(await read(res.body)).toBe("hello world");
  });

  test("reports a redirect and its Location without following it", async () => {
    const res = await fetchVia("media.test", "/redirect");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/elsewhere");
  });

  test("refuses a certificate that does not match the host name, even though the address answers", async () => {
    await expect(fetchVia("other.test", "/a")).rejects.toThrow(/altnames|does not match|certificate/i);
  });

  test("refuses a certificate it does not trust", async () => {
    await expect(createPinnedTlsTransport({ port })({ url: new URL("https://media.test/a"), address: "127.0.0.1", headers: {}, timeoutMs: 3000 })).rejects.toThrow();
  });
});
