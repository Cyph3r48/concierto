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

  test("VidLab keyed calls, waits and downloads throw it as it is", async () => {
    await expect(vidlab.quote({ model: "m", input: {} })).rejects.toBeInstanceOf(ProviderKeyMissing);
    await expect(vidlab.wait("g1")).rejects.toBeInstanceOf(ProviderKeyMissing);
    await expect(vidlab.download("g1", join(root, "out.png"))).rejects.toBeInstanceOf(ProviderKeyMissing);
    await expect(createElevenLabs({ apiKey: missing, previewDir: root, fetch: fake }).voices()).rejects.toBeInstanceOf(ProviderKeyMissing);
  });

  test("a job that hits it ends as not retryable", () => {
    for (const fail of [failJob, failFinish]) {
      expect(() => fail(new ProviderKeyMissing("no key"))).toThrow(expect.objectContaining({ message: "no key", retryable: false }));
    }
  });
});
