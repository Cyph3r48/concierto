/**
 * A key saved after the server was built is the one each default client sends. The real clients, with `fetch`
 * replaced before they are made (they keep the one they are built with): nothing leaves the machine.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer, type StudioServerHandle } from "../../tools/studio/ui.ts";
import { MEMORY_DB } from "./db.ts";
import { failJob } from "./kinds/generation.ts";
import { failFinish } from "./kinds/finish.ts";
import { ProviderKeyMissing } from "./provider-keys.ts";
import { createElevenLabs } from "./providers/elevenlabs.ts";
import { createVidlab } from "./providers/vidlab.ts";

const root = mkdtempSync(join(tmpdir(), "provider-keys-"));
const sent: Array<{ url: string; headers: Record<string, string> }> = [];
const fake = (async (input: string | URL | Request, init?: RequestInit) => {
  sent.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
  return Response.json({ data: { available_usd: 3 } });
}) as typeof fetch;

let spy: ReturnType<typeof spyOn>;
let server: StudioServerHandle;
beforeAll(() => {
  spy = spyOn(globalThis, "fetch").mockImplementation(fake);
  server = createStudioServer({ port: 0, dbPath: MEMORY_DB, projectsDir: join(root, "projects"), libraryDir: join(root, "lib"), watch: false, services: { keyEnv: () => undefined } });
});
afterAll(async () => {
  spy.mockRestore();
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("a saved key reaches the client with no restart", () => {
  test("VidLab: refused as missing, then sent once saved", async () => {
    const { vidlab, settings } = server.app;
    expect((await vidlab.balance({ maxAgeMs: 0 })).error).toBe("VIDLAB_API_KEY not set in Settings, .env or environment");
    expect(sent).toHaveLength(0);
    settings.updateProviderKeys({ vidlab: "DUMMY-VIDLAB-0123456789" });
    await vidlab.balance({ maxAgeMs: 0 });
    expect(sent.at(-1)!.headers.authorization).toBe("Bearer DUMMY-VIDLAB-0123456789");
  });

  test("ElevenLabs and Apify", async () => {
    const { elevenlabs, settings, runner } = server.app;
    settings.updateProviderKeys({ elevenlabs: "DUMMY-XI-0123456789", apify: "DUMMY-APIFY-0123456789" });
    await elevenlabs.credits();
    expect(sent.at(-1)!.headers["xi-api-key"]).toBe("DUMMY-XI-0123456789");
    await runner.quote({ kind: "scrape", input: { platform: "tiktok", query: "lamps", limit: 5 } });
    const apify = sent.find((s) => new URL(s.url).origin === "https://api.apify.com")!;
    expect(apify.headers.authorization).toBe("Bearer DUMMY-APIFY-0123456789");
  });
});

describe("a missing key is not a provider that could not be reached", () => {
  const missing = () => {
    throw new ProviderKeyMissing("VIDLAB_API_KEY not set in Settings, .env or environment");
  };
  const vidlab = createVidlab({ apiKey: missing, fetch: fake, waitSeconds: 0 });

  test("VidLab keyed calls and downloads throw it as it is", async () => {
    await expect(vidlab.quote({ model: "m", input: {} })).rejects.toBeInstanceOf(ProviderKeyMissing);
    await expect(vidlab.download("g1", join(root, "out.png"))).rejects.toBeInstanceOf(ProviderKeyMissing);
    await expect(createElevenLabs({ apiKey: missing, previewDir: root, fetch: fake }).voices()).rejects.toBeInstanceOf(ProviderKeyMissing);
  });

  test("a paid generation is still collected when the key goes away and comes back during the wait", async () => {
    let asked = 0;
    const apiKey = () => (++asked < 3 ? missing() : "DUMMY-VIDLAB-0123456789");
    const done = (async () => Response.json({ data: { id: "g1", status: "succeeded", outputs: [] } })) as unknown as typeof fetch;
    expect((await createVidlab({ apiKey, fetch: done, waitSeconds: 0 }).wait("g1")).status).toBe("succeeded");
    expect(asked).toBe(3);
  });

  test("a job that hits it ends as not retryable", () => {
    for (const fail of [failJob, failFinish]) {
      expect(() => fail(new ProviderKeyMissing("no key"))).toThrow(expect.objectContaining({ message: "no key", retryable: false }));
    }
  });
});

describe("what was cached for one key is not served for another", () => {
  let key: string | null = null;
  const apiKey = () => {
    if (!key) throw new ProviderKeyMissing("no key");
    return key;
  };
  /** Answers with the balance and the voice of whichever key asks. */
  const accounts = (async (_input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const who = (headers.get("authorization") ?? headers.get("xi-api-key"))!.endsWith("B") ? "B" : "A";
    return Response.json({ data: { available_usd: who === "A" ? 1 : 2 }, voices: [{ voice_id: `voice000${who}`, name: who }] });
  }) as typeof fetch;

  test("VidLab's balance, a cached error included", async () => {
    const vidlab = createVidlab({ apiKey, fetch: accounts });
    key = null;
    expect((await vidlab.balance()).error).toBe("no key");
    key = "DUMMY-KEY-A";
    expect(vidlab.cachedBalance()).toBeNull();
    expect((await vidlab.balance()).usd).toBe(1);
    expect(vidlab.cachedBalance()?.usd).toBe(1);
    key = "DUMMY-KEY-B";
    expect(vidlab.cachedBalance()).toBeNull();
    expect((await vidlab.balance()).usd).toBe(2);
    key = null;
    expect(vidlab.cachedBalance()).toBeNull();
    expect((await vidlab.balance()).usd).toBeNull();
  });

  test("ElevenLabs' voices", async () => {
    const elevenlabs = createElevenLabs({ apiKey, previewDir: root, fetch: accounts });
    const names = async () => (await elevenlabs.voices()).map((v) => v.name);
    key = "DUMMY-KEY-A";
    expect(await names()).toContain("A");
    key = "DUMMY-KEY-B";
    expect(elevenlabs.voicesFetchedAt()).toBeNull();
    expect(await names()).not.toContain("A");
    key = null;
    await expect(elevenlabs.voices()).rejects.toBeInstanceOf(ProviderKeyMissing);
  });
});
