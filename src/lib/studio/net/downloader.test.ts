/**
 * Acceptance suite for fix 3: one controlled downloader for every server-side remote media
 * request. A controlled resolver and a fixture transport stand in for DNS and the network, so
 * the suite runs offline and can prove which connections were (not) made.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadError } from "./downloader.ts";
import { FILES, fixtureNet, PUBLIC_IP, testSource } from "./fixtures.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dl-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const HOST = "v16.tiktokcdn.com";
const URL1 = `https://${HOST}/video/a.mp4?X-Signature=SECRETSIG&expires=1`;
const dns = { [HOST]: [PUBLIC_IP], "v19.tiktokcdn.com": ["93.184.216.35"] };

async function failure(promise: Promise<unknown>): Promise<DownloadError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(DownloadError);
    return err as DownloadError;
  }
  throw new Error("expected the download to fail");
}

/** Files left in the destination folder, partial ones included. */
const leftovers = () => readdirSync(dir);

describe("approved public media", () => {
  test("downloads to the destination through an atomic move, connecting to the validated address", async () => {
    const net = fixtureNet({ dns, routes: { [`${HOST}/video/a.mp4`]: { status: 200, headers: { "content-type": "video/mp4" }, body: FILES.mp4(10_000) } } });
    const dest = join(dir, "media", "a.mp4");
    const result = await net.downloader.download(URL1, { source: "tiktok", dest });
    expect(result).toMatchObject({ path: dest, bytes: 10_000, hops: 0, type: { kind: "video", mime: "video/mp4" } });
    expect(readFileSync(dest).length).toBe(10_000);
    expect(readdirSync(join(dir, "media"))).toEqual(["a.mp4"]); // no .part file left behind
    expect(net.hits).toHaveLength(1);
    expect(net.hits[0]!.address).toBe(PUBLIC_IP);
    expect(net.lookups).toEqual([HOST]);
  });

  test("a downloaded image takes its extension from its bytes", async () => {
    const net = fixtureNet({ dns, routes: { "*": { status: 200, headers: { "content-type": "application/octet-stream" }, body: FILES.png() } } });
    const result = await net.downloader.download(`https://${HOST}/x`, { source: "tiktok", dest: (t) => join(dir, `cover${t.ext}`) });
    expect(result.path).toBe(join(dir, "cover.png"));
  });

  test("every request is credential-free: no Cookie, Authorization or key header", async () => {
    const net = fixtureNet({ dns, routes: { "*": { status: 200, body: FILES.mp4() } } });
    await net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") });
    const names = Object.keys(net.hits[0]!.headers).map((h) => h.toLowerCase());
    expect(names.sort()).toEqual(["referer", "user-agent"]);
  });
});

describe("addresses", () => {
  test.each([
    ["loopback", "127.0.0.1"],
    ["private 10/8", "10.0.0.5"],
    ["private 172.16/12", "172.16.4.4"],
    ["private 192.168/16", "192.168.1.9"],
    ["link-local", "169.254.1.1"],
    ["cloud metadata", "169.254.169.254"],
    ["CGNAT", "100.64.0.7"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unique local", "fc00::5"],
    ["IPv4-mapped IPv6 loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped IPv6 private", "::ffff:10.0.0.1"],
  ])("%s answer is refused before any connection and nothing is written", async (_name, address) => {
    const net = fixtureNet({ dns: { [HOST]: [address] }, routes: { "*": { status: 200, body: FILES.mp4() } } });
    const err = await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }));
    expect(err.code).toBe("non_public_address");
    expect(net.hits).toHaveLength(0);
    expect(leftovers()).toEqual([]);
  });

  test("one private address among public ones refuses the host", async () => {
    const net = fixtureNet({ dns: { [HOST]: [PUBLIC_IP, "10.0.0.5"] }, routes: { "*": { status: 200, body: FILES.mp4() } } });
    expect((await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }))).code).toBe("non_public_address");
    expect(net.hits).toHaveLength(0);
  });

  test("a host that resolves to nothing, or fails to resolve, is refused", async () => {
    const empty = fixtureNet({ dns: { [HOST]: [] }, routes: {} });
    expect((await failure(empty.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }))).code).toBe("non_public_address");
    const missing = fixtureNet({ dns: {}, routes: {} });
    expect((await failure(missing.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }))).code).toBe("dns_failed");
  });

  test("DNS changing its answer after the check cannot redirect the connection: it is made to the validated address, once resolved per hop", async () => {
    let calls = 0;
    // First answer is public. Any later answer would be the loopback address a rebinding attack wants.
    const net = fixtureNet({
      dns: { [HOST]: () => (calls++ === 0 ? [PUBLIC_IP] : ["127.0.0.1"]) },
      routes: { "*": { status: 200, body: FILES.mp4() } },
    });
    await net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") });
    expect(net.hits.map((h) => h.address)).toEqual([PUBLIC_IP]);
    expect(calls).toBe(1);
  });

  test("a redirect whose new host now resolves to a private address is refused before that connection", async () => {
    const net = fixtureNet({
      dns: { [HOST]: [PUBLIC_IP], "v19.tiktokcdn.com": ["10.9.9.9"] },
      routes: {
        [`${HOST}/video/a.mp4`]: { status: 302, headers: { location: "https://v19.tiktokcdn.com/video/a.mp4" } },
        "*": { status: 200, body: FILES.mp4() },
      },
    });
    const err = await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }));
    expect(err.code).toBe("non_public_address");
    expect(net.hits.map((h) => new URL(h.url).hostname)).toEqual([HOST]);
    expect(leftovers()).toEqual([]);
  });
});

describe("redirects", () => {
  const redirect = (location: string) => ({ status: 302, headers: { location } });

  test("a relative redirect is resolved, re-checked and followed; every hop is a fresh credential-free request", async () => {
    const net = fixtureNet({
      dns,
      routes: { [`${HOST}/video/a.mp4`]: redirect("/other/b.mp4"), [`${HOST}/other/b.mp4`]: { status: 200, body: FILES.mp4() } },
    });
    const result = await net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") });
    expect(result.hops).toBe(1);
    expect(net.hits.map((h) => new URL(h.url).pathname)).toEqual(["/video/a.mp4", "/other/b.mp4"]);
    expect(net.lookups).toEqual([HOST, HOST]); // the policy ran again on the relative hop
    for (const hit of net.hits) expect(Object.keys(hit.headers).map((h) => h.toLowerCase())).not.toContain("cookie");
  });

  test.each([
    ["an off-list host", "https://evil.example/a.mp4", "policy_host"],
    ["a look-alike host", "https://v16.tiktokcdn.com.evil.example/a.mp4", "policy_host"],
    ["a downgrade to http", "http://v19.tiktokcdn.com/a.mp4", "policy_scheme"],
    ["an IP literal", "https://127.0.0.1/a.mp4", "policy_ip_literal"],
    ["the metadata address", "https://169.254.169.254/latest/meta-data/", "policy_ip_literal"],
    ["a non-standard port", "https://v19.tiktokcdn.com:8443/a.mp4", "policy_port"],
    ["embedded credentials", "https://user:pw@v19.tiktokcdn.com/a.mp4", "policy_credentials"],
    ["a sign-in page", "https://v19.tiktokcdn.com/login?next=/a.mp4", "sign_in_required"],
  ])("a redirect to %s fails before any connection to it", async (_name, location, code) => {
    const net = fixtureNet({ dns, routes: { [`${HOST}/video/a.mp4`]: redirect(location), "*": { status: 200, body: FILES.mp4() } } });
    const err = await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }));
    expect(err.code as string).toBe(code);
    expect(net.hits).toHaveLength(1);
    expect(leftovers()).toEqual([]);
  });

  test("a loop between two hosts is detected", async () => {
    const net = fixtureNet({
      dns,
      routes: {
        [`${HOST}/video/a.mp4`]: redirect("https://v19.tiktokcdn.com/x"),
        "v19.tiktokcdn.com/x": redirect(`https://${HOST}/video/a.mp4?X-Signature=SECRETSIG&expires=1`),
      },
    });
    expect((await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }))).code).toBe("redirect_loop");
    expect(net.hits).toHaveLength(2);
  });

  test("the hop count is bounded", async () => {
    const net = fixtureNet({ dns, routes: { "*": (hit) => redirect(`/hop${hit.url.length}-${net.hits.length}`) }, downloader: { maxRedirects: 3 } });
    const err = await failure(net.downloader.download(`https://${HOST}/start`, { source: "tiktok", dest: join(dir, "a.mp4") }));
    expect(err.code).toBe("too_many_redirects");
    expect(net.hits).toHaveLength(4); // the first request plus three followed hops
  });

  test("a redirect without a Location is an error", async () => {
    const net = fixtureNet({ dns, routes: { "*": { status: 302 } } });
    expect((await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }))).code).toBe("bad_redirect");
  });
});

describe("content", () => {
  const run = async (reply: Parameters<typeof fixtureNet>[0]["routes"][string], extra: { kinds?: ("image" | "video" | "audio")[] } = {}) => {
    const net = fixtureNet({ dns, routes: { "*": reply } });
    const dest = join(dir, "out.mp4");
    const err = await failure(net.downloader.download(URL1, { source: "tiktok", dest, ...extra }));
    expect(existsSync(dest)).toBe(false);
    expect(leftovers()).toEqual([]);
    return err;
  };

  test("an HTML page (a sign-in wall) is not media", async () => {
    expect((await run({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: FILES.html() })).code).toBe("sign_in_required");
  });

  test("bytes that are not a media file are refused even under a media content type", async () => {
    expect((await run({ status: 200, headers: { "content-type": "video/mp4" }, body: new TextEncoder().encode("this is not a video at all, just text".repeat(20)) })).code).toBe("not_media");
  });

  test("HLS playlists are rejected by content type and by content", async () => {
    expect((await run({ status: 200, headers: { "content-type": "application/vnd.apple.mpegurl" }, body: FILES.m3u8() })).code).toBe("playlist_unsupported");
    expect((await run({ status: 200, headers: { "content-type": "application/octet-stream" }, body: FILES.m3u8() })).code).toBe("playlist_unsupported");
    expect((await run({ status: 200, headers: { "content-type": "application/dash+xml" }, body: "<MPD></MPD>" })).code).toBe("playlist_unsupported");
  });

  test("a file kind the caller did not ask for is refused", async () => {
    expect((await run({ status: 200, body: FILES.png() }, { kinds: ["video"] })).code).toBe("type_not_allowed");
  });

  test("an empty body is refused", async () => {
    expect((await run({ status: 200, body: new Uint8Array(0) })).code).toBe("empty");
  });
});

describe("size and time limits", () => {
  const small = { tiktok: testSource("tiktok", ["*.tiktokcdn.com"], { maxBytes: 5000 }) };

  test("an oversize Content-Length fails before the body is read or any file exists", async () => {
    const net = fixtureNet({ dns, sources: small, routes: { "*": { status: 200, headers: { "content-length": "999999" }, body: FILES.mp4(100) } } });
    const err = await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }));
    expect(err.code).toBe("too_large");
    expect(leftovers()).toEqual([]);
  });

  test("a body that lies about its length is cut off while streaming, and its temporary file removed", async () => {
    const net = fixtureNet({ dns, sources: small, routes: { "*": { status: 200, body: FILES.mp4(50_000) } } });
    const dest = join(dir, "a.mp4");
    writeFileSync(dest, "previous good file");
    const err = await failure(net.downloader.download(URL1, { source: "tiktok", dest }));
    expect(err.code).toBe("too_large");
    expect(readFileSync(dest, "utf8")).toBe("previous good file"); // the failed download never touched it
    expect(leftovers()).toEqual(["a.mp4"]);
  });

  test("a server that never answers times out", async () => {
    const net = fixtureNet({ dns, routes: { "*": { status: 0 } }, downloader: { totalTimeoutMs: 50 } });
    expect((await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }))).code).toBe("timeout");
  });

  test("a canceled download stops", async () => {
    const net = fixtureNet({ dns, routes: { "*": { status: 0 } } });
    const controller = new AbortController();
    const pending = net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4"), signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    expect((await failure(pending)).code).toBe("aborted");
  });
});

describe("status codes", () => {
  test.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not_found"],
    [410, "expired"],
    [429, "rate_limited"],
    [503, "http_error"],
  ])("HTTP %i is %s", async (status, code) => {
    const net = fixtureNet({ dns, routes: { "*": { status } } });
    expect((await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }))).code as string).toBe(code);
  });

  test("on a signed source a 403 means the link expired", async () => {
    const net = fixtureNet({ dns: { "cdn.vidlab.test": [PUBLIC_IP] }, sources: { vidlab: testSource("vidlab", ["cdn.vidlab.test"], { signed: true }) }, routes: { "*": { status: 403 } } });
    expect((await failure(net.downloader.download("https://cdn.vidlab.test/o.png?sig=SECRETSIG", { source: "vidlab", dest: join(dir, "o.png") }))).code).toBe("expired");
  });
});

describe("no secret in what is reported", () => {
  test("error messages never carry the query string of a signed URL", async () => {
    const cases = [
      fixtureNet({ dns, routes: { "*": { status: 403 } } }),
      fixtureNet({ dns, routes: { "*": { status: 200, body: FILES.html(), headers: { "content-type": "text/html" } } } }),
      fixtureNet({ dns, routes: { "*": { status: 302, headers: { location: "https://evil.example/a?token=SECRETSIG" } } } }),
      fixtureNet({ dns: { [HOST]: ["10.0.0.1"] }, routes: {} }),
    ];
    for (const net of cases) {
      const err = await failure(net.downloader.download(URL1, { source: "tiktok", dest: join(dir, "a.mp4") }));
      expect(err.message).not.toContain("SECRETSIG");
      expect(err.message).not.toContain("X-Signature");
    }
  });
});
