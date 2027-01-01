/** The Studio's provider keys: which wins, what a request may say, and that a description never carries one. Every test injects `env`. */
import { describe, expect, test } from "bun:test";
import { describeProviderKeys, parseProviderKeyPatch, parseSavedProviderKeys, ProviderKeyMissing, resolveProviderKey } from "./provider-keys.ts";
import { SettingsError } from "./settings.ts";

const SAVED = "DUMMY-SAVED-0123456789";
const ENV = "DUMMY-ENV-0123456789";
const unset = () => undefined;

describe("which key is used", () => {
  test("the environment wins, then the saved key, else a missing key is its own error", () => {
    expect(resolveProviderKey("apify", { apify: SAVED }, (n) => (n === "APIFY_TOKEN" ? ENV : undefined))).toBe(ENV);
    expect(resolveProviderKey("apify", { apify: SAVED }, unset)).toBe(SAVED);
    expect(resolveProviderKey("apify", { apify: SAVED }, () => "")).toBe(SAVED);
    expect(() => resolveProviderKey("elevenlabs", { apify: SAVED }, unset)).toThrow(ProviderKeyMissing);
    expect(() => resolveProviderKey("elevenlabs", {}, unset)).toThrow("ELEVENLABS_API_KEY not set in Settings, .env or environment");
  });

  test("the page is told only where each key comes from", () => {
    const view = describeProviderKeys({ vidlab: SAVED, apify: SAVED }, (n) => (n === "APIFY_TOKEN" ? ENV : undefined));
    expect(view).toEqual({ vidlab: "saved", apify: "env", elevenlabs: null, youtube: null });
  });
});

describe("what a request and the file may say", () => {
  test("a string saves, null or empty clears", () => {
    expect(parseProviderKeyPatch({ vidlab: ` ${SAVED} `, apify: null, elevenlabs: "" })).toEqual({ vidlab: SAVED, apify: null, elevenlabs: null });
  });

  test("unknown fields, an empty body and unusable keys are refused", () => {
    for (const body of [{}, { openai: SAVED }, { vidlab: SAVED, toString: SAVED }, { vidlab: "short" }, { vidlab: "has a space in it" }, { vidlab: 12345678 }]) {
      expect(() => parseProviderKeyPatch(body)).toThrow(SettingsError);
    }
  });

  test("the file is read leniently", () => {
    expect(parseSavedProviderKeys({ vidlab: SAVED, apify: "x", elevenlabs: 7, other: SAVED })).toEqual({ vidlab: SAVED });
    expect(parseSavedProviderKeys(null)).toEqual({});
  });
});
