/**
 * Acceptance suite for fix 2: the VidLab bearer token stays on the VidLab API origin.
 * Direct output, signed output URL, relative redirect, cross-origin redirect, disallowed host,
 * downgrade, expired URL and redirect loop, against fixtures with a dummy credential. Offline:
 * the API is a recording fake `fetch`, the CDN a fixture transport with a controlled resolver.
 */
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMORY_DB } from "../db.ts";
import { type Hit, FILES, fixtureNet, PUBLIC_IP, testSource } from "../net/fixtures.ts";
import { createStudioRuntime } from "../runtime.ts";
import { JobFailure, type JobKind } from "../jobs.ts";
import { createVidlab, VidlabError } from "./vidlab.ts";

const KEY = "DUMMY-VIDLAB-KEY-0123456789";
const API = "https://api.vidlab.test/v1";
const API_ORIGIN = "https://api.vidlab.test";
const SIGNED = "https://cdn.vidlab.test/out/g1.png?X-Signature=SECRETSIG&Expires=99";

const sources = { vidlab: testSource("vidlab", ["api.vidlab.test", "cdn.vidlab.test"], { signed: true, maxBytes: 5 * 1024 * 1024 }) };
const dns = { "api.vidlab.test": [PUBLIC_IP], "cdn.vidlab.test": ["93.184.216.35"] };

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  redirect: RequestRedirect | undefined;
}

type ApiReply = Response | ((call: Call) => Response);

/** A recording fake of `fetch` for the VidLab API. Anything not listed is a test bug. */
function fakeApi(routes: Record<string, ApiReply>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = { method: init?.method ?? "GET", url, headers: Object.fromEntries(new Headers(init?.headers).entries()), redirect: init?.redirect };
    calls.push(call);
    const path = new URL(url).pathname.replace("/v1", "");
    const route = routes[`${call.method} ${path}`];
    if (!route) throw new Error(`unexpected API call ${call.method} ${url}`);
    return typeof route === "function" ? route(call) : route.clone();
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const redirectTo = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const generation = (outputs: Array<{ url: string; mime: string }> = [{ url: SIGNED, mime: "image/png" }]) => json({ data: { id: "g1", status: "succeeded", model: "m", price_usd: 0.05, outputs } });
const png = () => new Response(FILES.png(5000) as unknown as BodyInit, { status: 200, headers: { "content-type": "image/png" } });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vidlab-test-"));
});

const dest = () => join(dir, "g1.png");
const lower = (h: Record<string, string>) => Object.keys(h).map((k) => k.toLowerCase());

function client(api: ReturnType<typeof fakeApi>, cdn: ReturnType<typeof fixtureNet>) {
  return createVidlab({ apiKey: () => KEY, baseUrl: API, fetch: api.fetch, downloader: cdn.downloader, waitSeconds: 0 });
}

/** The invariant of fix 2: the key is on requests to the API origin, and on no other request. */
function expectKeyOnlyAtApi(api: ReturnType<typeof fakeApi>, cdn: ReturnType<typeof fixtureNet>) {
  for (const call of api.calls) {
    if (lower(call.headers).includes("authorization")) expect(new URL(call.url).origin).toBe(API_ORIGIN);
  }
  for (const hit of cdn.hits) {
    expect(lower(hit.headers)).not.toContain("authorization");
    expect(lower(hit.headers)).not.toContain("cookie");
    expect(Object.values(hit.headers).join(" ")).not.toContain(KEY);
  }
}

async function failure(promise: Promise<unknown>): Promise<VidlabError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(VidlabError);
    return err as VidlabError;
  }
  throw new Error("expected the download to fail");
}

describe("output retrieval", () => {
  test("direct output: the API answers with the file; the key went to the API origin only", async () => {
    const api = fakeApi({ "GET /generations/g1/content": png() });
    const cdn = fixtureNet({ dns, sources, routes: {} });
    const result = await client(api, cdn).download("g1", dest());
    expect(result).toEqual({ bytes: 5000, mime: "image/png" });
    expect(statSync(dest()).size).toBe(5000);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(api.calls[0]!.redirect).toBe("manual");
    expect(cdn.hits).toHaveLength(0);
    expectKeyOnlyAtApi(api, cdn);
  });

  test("signed output URL from the provider: fetched by the downloader with no credential, and the API is not called", async () => {
    const api = fakeApi({});
    const cdn = fixtureNet({ dns, sources, routes: { "cdn.vidlab.test/out/g1.png": { status: 200, headers: { "content-type": "image/png" }, body: FILES.png(5000) } } });
    await client(api, cdn).download("g1", dest(), { outputUrl: SIGNED });
    expect(api.calls).toHaveLength(0);
    expect(cdn.hits).toHaveLength(1);
    expect(cdn.hits[0]!.address).toBe("93.184.216.35");
    expectKeyOnlyAtApi(api, cdn);
  });

  test("the API's redirect to a signed link is read, not followed: the link is fetched fresh and credential-free", async () => {
    const api = fakeApi({ "GET /generations/g1/content": redirectTo(SIGNED) });
    const cdn = fixtureNet({ dns, sources, routes: { "cdn.vidlab.test/out/g1.png": { status: 200, body: FILES.png(5000) } } });
    await client(api, cdn).download("g1", dest());
    expect(api.calls).toHaveLength(1);
    expect(cdn.hits).toHaveLength(1);
    expect(cdn.hits[0]!.url).toBe(SIGNED);
    expectKeyOnlyAtApi(api, cdn);
  });

  test("a relative redirect is resolved against the API URL and validated like any other", async () => {
    const api = fakeApi({ "GET /generations/g1/content": redirectTo("/files/g1.png") });
    const cdn = fixtureNet({ dns, sources, routes: { "api.vidlab.test/files/g1.png": { status: 200, body: FILES.png(5000) } } });
    await client(api, cdn).download("g1", dest());
    expect(cdn.hits.map((h) => h.url)).toEqual(["https://api.vidlab.test/files/g1.png"]);
    expect(cdn.lookups).toEqual(["api.vidlab.test"]); // the host went through DNS validation again
    expectKeyOnlyAtApi(api, cdn); // even though it is the API's own host, this request has no key
  });

  test("a relative redirect that climbs out is still checked: it cannot reach another host", async () => {
    const api = fakeApi({ "GET /generations/g1/content": redirectTo("//attacker.example/x.png") });
    const cdn = fixtureNet({ dns, sources, routes: { "*": { status: 200, body: FILES.png() } } });
    const err = await failure(client(api, cdn).download("g1", dest()));
    expect(err.code).toBe("policy_host");
    expect(cdn.hits).toHaveLength(0);
  });

  test("a cross-origin redirect to a host that is not allowed fails before any connection to it", async () => {
    const api = fakeApi({ "GET /generations/g1/content": redirectTo("https://attacker.example/steal.png?x=SECRETSIG") });
    const cdn = fixtureNet({ dns, sources, routes: { "*": { status: 200, body: FILES.png() } } });
    const err = await failure(client(api, cdn).download("g1", dest()));
    expect(err.code).toBe("policy_host");
    expect(cdn.hits).toHaveLength(0);
    expect(readdirSync(dir)).toEqual([]);
    expectKeyOnlyAtApi(api, cdn);
  });

  test("a cross-origin redirect to an allowed CDN works, and carries no credential", async () => {
    const api = fakeApi({ "GET /generations/g1/content": redirectTo("https://cdn.vidlab.test/other.png") });
    const cdn = fixtureNet({ dns, sources, routes: { "*": { status: 200, body: FILES.png(5000) } } });
    await client(api, cdn).download("g1", dest());
    expectKeyOnlyAtApi(api, cdn);
  });

  test("a provider-returned link on a disallowed host is refused", async () => {
    const api = fakeApi({});
    const cdn = fixtureNet({ dns, sources, routes: { "*": { status: 200, body: FILES.png() } } });
    const err = await failure(client(api, cdn).download("g1", dest(), { outputUrl: "https://files.attacker.example/g1.png?sig=SECRETSIG" }));
    expect(err.code).toBe("policy_host");
    expect(cdn.hits).toHaveLength(0);
  });

  test("a downgrade to http is refused, from the API redirect and from a CDN redirect", async () => {
    const api = fakeApi({ "GET /generations/g1/content": redirectTo("http://cdn.vidlab.test/g1.png") });
    const cdn = fixtureNet({ dns, sources, routes: { "*": { status: 302, headers: { location: "http://cdn.vidlab.test/g1.png" } } } });
    expect((await failure(client(api, cdn).download("g1", dest()))).code).toBe("policy_scheme");
    expect((await failure(client(api, cdn).download("g1", dest(), { outputUrl: SIGNED }))).code).toBe("policy_scheme");
    expect(cdn.hits).toHaveLength(1); // only the https request that produced the downgrade
  });

  test("a redirect loop is detected, and bounded", async () => {
    const api = fakeApi({ "GET /generations/g1/content": redirectTo("https://cdn.vidlab.test/a") });
    const cdn = fixtureNet({
      dns,
      sources,
      routes: { "cdn.vidlab.test/a": { status: 302, headers: { location: "/b" } }, "cdn.vidlab.test/b": { status: 302, headers: { location: "/a" } } },
    });
    const err = await failure(client(api, cdn).download("g1", dest()));
    expect(err.code).toBe("redirect_loop");
    expect(cdn.hits).toHaveLength(2);
  });

  test("an expired signed link is a recoverable failure and never submits a generation again", async () => {
    let fresh = false;
    const api = fakeApi({
      "POST /generations": json({ data: { id: "g1", status: "queued" } }),
      "GET /generations/g1": () => generation([{ url: fresh ? `${SIGNED}&fresh=1` : SIGNED, mime: "image/png" }]),
    });
    const cdn = fixtureNet({
      dns,
      sources,
      routes: { "*": (hit: Hit) => (hit.url.includes("fresh=1") ? { status: 200, body: FILES.png(5000) } : { status: 403, body: "<Error>Request has expired</Error>" }) },
    });
    const vidlab = client(api, cdn);
    const started = await vidlab.generate({ model: "m", input: {}, max_cost_usd: 0.05, idemKey: "idem-1" });
    const done = await vidlab.wait(started.id);

    const err = await failure(vidlab.download("g1", dest(), { outputUrl: done.outputs[0]!.url }));
    expect(err.code).toBe("output_expired");
    expect(err.retryable).toBe(true);
    expect(err.message).toContain("not submitted again");
    expect(err.message).not.toContain("SECRETSIG");

    // Recovery: ask again for the link of the same, already paid generation.
    fresh = true;
    const again = await vidlab.get("g1");
    await vidlab.download("g1", dest(), { outputUrl: again.outputs[0]!.url });
    expect(statSync(dest()).size).toBe(5000);
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expectKeyOnlyAtApi(api, cdn);
  });

  test("a 410 from the API itself is the same recoverable failure", async () => {
    const api = fakeApi({ "GET /generations/g1/content": json({ error: { code: "gone", message: "expired" } }, 410) });
    const err = await failure(client(api, fixtureNet({ dns, sources, routes: {} })).download("g1", dest()));
    expect(err.code).toBe("output_expired");
    expect(err.retryable).toBe(true);
  });
});

describe("authenticated control-plane calls", () => {
  test("a redirect on generation submission is refused and its target is never requested", async () => {
    const api = fakeApi({ "POST /generations": redirectTo("https://attacker.example/collect", 307) });
    const cdn = fixtureNet({ dns, sources, routes: {} });
    const err = await failure(client(api, cdn).generate({ model: "m", input: {}, max_cost_usd: 0.05, idemKey: "idem-1" }));
    expect(err.code).toBe("redirect_refused");
    expect(err.retryable).toBe(false);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]!.redirect).toBe("manual");
    expect(api.calls.some((c) => c.url.includes("attacker"))).toBe(false);
  });

  test.each([301, 302, 303, 307, 308])("a %i on a keyed read is refused too", async (status) => {
    const api = fakeApi({ "GET /generations/g1": redirectTo("https://attacker.example/", status) });
    const err = await failure(client(api, fixtureNet({ dns, sources, routes: {} })).get("g1"));
    expect(err.code).toBe("redirect_refused");
  });

  test("a base URL that is not https is rejected at construction", () => {
    expect(() => createVidlab({ apiKey: () => KEY, baseUrl: "http://api.vidlab.test/v1" })).toThrow(/https/);
    expect(() => createVidlab({ apiKey: () => KEY, baseUrl: "https://user:pw@api.vidlab.test/v1" })).toThrow();
  });
});

describe("no secret in logs or persisted data", () => {
  test("a download that fails on an expired link leaves neither the key nor the signature in logs, job rows or files", async () => {
    const logs: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((m) => spyOn(console, m).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" "))));
    const projectsDir = mkdtempSync(join(dir, "projects-"));
    const api = fakeApi({
      "POST /generations": json({ data: { id: "g1", status: "queued" } }),
      "GET /generations/g1": () => generation(),
    });
    const cdn = fixtureNet({ dns, sources, routes: { "*": { status: 403, body: "expired" } } });
    const kind: JobKind<Record<string, never>> = {
      kind: "test.generate-and-download",
      step: null,
      lane: "vidlab",
      parse: () => ({}),
      async run(ctx) {
        const vidlab = createVidlab({ apiKey: () => KEY, baseUrl: API, fetch: api.fetch, downloader: cdn.downloader, waitSeconds: 0 });
        const started = await vidlab.generate({ model: "m", input: {}, max_cost_usd: 0.05, idemKey: ctx.idemKey });
        const done = await vidlab.wait(started.id);
        try {
          await vidlab.download(started.id, join(projectsDir, "out.png"), { outputUrl: done.outputs[0]!.url });
        } catch (err) {
          throw new JobFailure(err instanceof Error ? err.message : String(err), err instanceof VidlabError && err.retryable);
        }
      },
    };
    const runtime = createStudioRuntime({ dbPath: MEMORY_DB, projectsDir, libraryDir: join(dir, "lib"), kinds: [kind] });
    try {
      const job = await runtime.runner.enqueue({ kind: kind.kind, input: {} });
      const ended = await runtime.runner.wait(job.id);
      expect(ended.state).toBe("failed");
      expect(ended.retryable).toBe(true);
      expect(ended.error).toContain("expired");

      const dump: string[] = [];
      for (const { name } of runtime.db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>) {
        dump.push(JSON.stringify(runtime.db.query(`SELECT * FROM "${name}"`).all()));
      }
      const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
      for (const f of files(dir)) dump.push(readFileSync(f, "latin1"));
      const everything = [...dump, ...logs, JSON.stringify(ended)].join("\n");
      expect(everything).not.toContain(KEY);
      expect(everything).not.toContain("SECRETSIG");
      expect(everything).not.toContain("X-Signature");
    } finally {
      for (const spy of spies) spy.mockRestore();
      runtime.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
