/**
 * Every provider call that carries a credential goes to one origin and refuses redirects.
 * Covers the providers other than VidLab's file retrieval (which has its own suite).
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApifyClient } from "../providers/apify.ts";
import { createAssist } from "../providers/assist.ts";
import { createElevenLabs } from "../providers/elevenlabs.ts";
import { approvedOrigin, createAuthedFetch, RedirectRefused } from "./authed-fetch.ts";
import { FILES, fixtureNet, PUBLIC_IP } from "./fixtures.ts";

const redirecting = (log: Array<{ url: string; redirect?: RequestRedirect; auth?: string | null }>) =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    log.push({ url: String(input), redirect: init?.redirect, auth: new Headers(init?.headers).get("authorization") ?? new Headers(init?.headers).get("xi-api-key") });
    return new Response(null, { status: 302, headers: { location: "https://attacker.example/collect" } });
  }) as typeof fetch;

describe("createAuthedFetch", () => {
  test("refuses another origin before sending, and a redirect after", async () => {
    const log: Array<{ url: string }> = [];
    const f = createAuthedFetch({ origin: "https://api.example", fetch: redirecting(log) });
    await expect(f("https://other.example/x", { headers: { authorization: "Bearer DUMMY" } })).rejects.toThrow(/only https:\/\/api.example is approved/);
    expect(log).toHaveLength(0);
    await expect(f("https://api.example/x")).rejects.toBeInstanceOf(RedirectRefused);
    expect(log).toHaveLength(1);
  });

  test("approvedOrigin accepts a plain https base and nothing else", () => {
    expect(approvedOrigin("https://api.apify.com")).toBe("https://api.apify.com");
    expect(() => approvedOrigin("http://api.apify.com")).toThrow();
    expect(() => approvedOrigin("https://api.apify.com?token=x")).toThrow();
  });
});

describe("provider clients", () => {
  test("Apify: a redirect on a keyed call is an error and is not followed", async () => {
    const log: Array<{ url: string; redirect?: RequestRedirect; auth?: string | null }> = [];
    const apify = createApifyClient({ token: () => "DUMMY-APIFY-TOKEN", fetch: redirecting(log) });
    await expect(apify.getRun("run1")).rejects.toThrow(/redirect/);
    expect(log).toEqual([{ url: "https://api.apify.com/v2/actor-runs/run1", redirect: "manual", auth: "Bearer DUMMY-APIFY-TOKEN" }]);
  });

  test("ElevenLabs: a redirect on a keyed call is a non-retryable error", async () => {
    const log: Array<{ url: string }> = [];
    const dir = mkdtempSync(join(tmpdir(), "el-test-"));
    try {
      const eleven = createElevenLabs({ apiKey: () => "DUMMY-XI-KEY", previewDir: dir, fetch: redirecting(log) });
      await expect(eleven.credits()).rejects.toMatchObject({ code: "redirect_refused", retryable: false });
      expect(log).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("VidLab chat (assist): a redirect on the keyed call is an error", async () => {
    const log: Array<{ url: string }> = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      log.push({ url: String(input) });
      if (String(input).includes("/models")) return new Response(JSON.stringify({ data: [{ id: "t", prices: { input: 1, output: 1 }, input_modalities: ["image"] }] }), { status: 200 });
      return redirecting([])(input, init);
    }) as typeof fetch;
    const assist = createAssist({ apiKey: () => "DUMMY-VIDLAB-KEY", fetch: fetchFn });
    await expect(assist.describe({ kind: "character", description: null, brief: { product: "", vibe: "", angle: "", audience: "" }, aspect_ratio: "9:16", pins: [] })).rejects.toThrow();
    expect(log.every((l) => !l.url.includes("attacker"))).toBe(true);
  });

  test("ElevenLabs voice samples come through the controlled downloader, from the sample hosts only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "el-test-"));
    try {
      const voice = { voice_id: "21m00Tcm4TlvDq8ikWAM", name: "V", preview_url: "https://storage.googleapis.com/eleven-public-prod/premade/voices/21m00Tcm4TlvDq8ikWAM/a.mp3?sig=SECRETSIG", labels: {} };
      const apiFetch = (async () => new Response(JSON.stringify({ voices: [voice] }), { status: 200 })) as unknown as typeof fetch;
      const good = fixtureNet({ dns: { "storage.googleapis.com": [PUBLIC_IP] }, routes: { "*": { status: 200, body: FILES.mp3() } } });
      const eleven = createElevenLabs({ apiKey: () => "DUMMY-XI-KEY", previewDir: join(dir, "a"), fetch: apiFetch, downloader: good.downloader });
      expect(await eleven.preview("21m00Tcm4TlvDq8ikWAM")).toMatchObject({ mime: "audio/mpeg" });
      expect(Object.keys(good.hits[0]!.headers).map((h) => h.toLowerCase())).not.toContain("xi-api-key");

      const off = { ...voice, preview_url: "https://evil.example/a.mp3" };
      const badFetch = (async () => new Response(JSON.stringify({ voices: [off] }), { status: 200 })) as unknown as typeof fetch;
      const bad = fixtureNet({ dns: { "evil.example": [PUBLIC_IP] }, routes: { "*": { status: 200, body: FILES.mp3() } } });
      const eleven2 = createElevenLabs({ apiKey: () => "DUMMY-XI-KEY", previewDir: join(dir, "b"), fetch: badFetch, downloader: bad.downloader });
      expect(await eleven2.preview("21m00Tcm4TlvDq8ikWAM")).toBeNull();
      expect(bad.hits).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
