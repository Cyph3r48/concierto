import { describe, expect, test } from "bun:test";
import { engineEnv } from "./engine.ts";

describe("the montage engine's environment", () => {
  test("carries tool locations and locale, and none of the provider keys loaded from .env", () => {
    const env = engineEnv({
      PATH: "/usr/bin",
      HOME: "/home/x",
      LANG: "C.UTF-8",
      CHROME_PATH: "/usr/bin/chromium",
      VIDLAB_API_KEY: "DUMMY-VIDLAB",
      APIFY_TOKEN: "DUMMY-APIFY",
      ELEVENLABS_API_KEY: "DUMMY-XI",
      HF_TOKEN: "DUMMY-HF",
      http_proxy: "http://proxy.example:3128",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.CHROME_PATH).toBe("/usr/bin/chromium");
    expect(JSON.stringify(env)).not.toMatch(/DUMMY|proxy/);
    // Hugging Face stays offline: a missing whisper model fails instead of downloading.
    expect(env.HF_HUB_OFFLINE).toBe("1");
    expect(env.UV_OFFLINE).toBe("1");
  });

  test("explicit extras (a test's fake whisper) are kept", () => {
    expect(engineEnv({ PATH: "/bin" }, { STUDIO_MONTAGE_WHISPER: "/tmp/fake" }).STUDIO_MONTAGE_WHISPER).toBe("/tmp/fake");
  });
});
