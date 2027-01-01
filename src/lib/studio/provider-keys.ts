/**
 * The Studio's provider keys (VidLab, Apify, ElevenLabs, YouTube): where each comes from and what may be saved.
 *
 * A variable in the repo's `.env` or the environment wins over the key saved in Settings (`settings.ts` keeps
 * those in `data/settings.json`). They are write-only like the model keys, and never part of `llmEnv`.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PROVIDER_KEY_IDS, type ProviderKeyId } from "../../../apps/studio/src/lib/contract.ts";
import { parseEnvContent, PROJECT_ROOT } from "../env.ts";
import { KEY_RE, parseKey, SettingsError } from "./settings-input.ts";

export const PROVIDER_KEYS = {
  vidlab: { label: "VidLab", env: "VIDLAB_API_KEY" },
  apify: { label: "Apify", env: "APIFY_TOKEN" },
  elevenlabs: { label: "ElevenLabs", env: "ELEVENLABS_API_KEY" },
  youtube: { label: "YouTube", env: "YOUTUBE_API_KEY" },
} as const satisfies Record<ProviderKeyId, { label: string; env: string }>;

export type { ProviderKeyId };
export type SavedProviderKeys = Partial<Record<ProviderKeyId, string>>;
/** What a PUT may change: a string saves, `null` clears. */
export type ProviderKeyPatch = Partial<Record<ProviderKeyId, string | null>>;
/** Looks a variable up where the owner sets them. */
export type EnvLookup = (name: string) => string | undefined;

const IDS = PROVIDER_KEY_IDS;

/** The repo's `.env` (read on demand), then the environment. Empty counts as unset. */
export function ownerEnv(name: string): string | undefined {
  const envPath = resolve(PROJECT_ROOT, ".env");
  if (existsSync(envPath)) {
    const parsed = parseEnvContent(readFileSync(envPath, "utf8"));
    if (parsed[name]) return parsed[name];
  }
  return process.env[name] || undefined;
}

export class ProviderKeyMissing extends Error {}

export function resolveProviderKey(id: ProviderKeyId, saved: SavedProviderKeys, env: EnvLookup = ownerEnv): string {
  const name = PROVIDER_KEYS[id].env;
  const key = env(name) || saved[id];
  if (!key) throw new ProviderKeyMissing(`${name} not set in Settings, .env or environment`);
  return key;
}

/** The key a client would send now, or "" for none: what its account caches are filed under. Never log it. */
export function currentKey(apiKey: () => string): string {
  try {
    return apiKey();
  } catch {
    return "";
  }
}

/** Whether each key is set, and by what. Carries no key. */
export function describeProviderKeys(saved: SavedProviderKeys, env: EnvLookup = ownerEnv): Record<ProviderKeyId, "env" | "saved" | null> {
  return Object.fromEntries(IDS.map((id) => [id, env(PROVIDER_KEYS[id].env) ? "env" : saved[id] ? "saved" : null])) as Record<ProviderKeyId, "env" | "saved" | null>;
}

/** The file's `studio` object. Tolerant: a value that is not a key is dropped. */
export function parseSavedProviderKeys(raw: unknown): SavedProviderKeys {
  const out: SavedProviderKeys = {};
  for (const id of IDS) {
    const v = (raw as Record<string, unknown> | null | undefined)?.[id];
    if (typeof v === "string" && KEY_RE.test(v)) out[id] = v;
  }
  return out;
}

/** A request body. Strict. */
export function parseProviderKeyPatch(body: Record<string, unknown>): ProviderKeyPatch {
  const extra = Object.keys(body).filter((k) => !IDS.includes(k as ProviderKeyId));
  if (extra.length) throw new SettingsError(`Unknown field(s): ${extra.join(", ")}`);
  const patch: ProviderKeyPatch = {};
  for (const id of IDS) if (body[id] !== undefined) patch[id] = parseKey(body[id], `The ${PROVIDER_KEYS[id].label} key`);
  if (Object.keys(patch).length === 0) throw new SettingsError(`Expected one of: ${IDS.join(", ")}`);
  return patch;
}

export function applyProviderKeyPatch(saved: SavedProviderKeys, patch: ProviderKeyPatch): SavedProviderKeys {
  const next = { ...saved };
  for (const id of IDS) {
    const value = patch[id];
    if (value === null) delete next[id];
    else if (value !== undefined) next[id] = value;
  }
  return next;
}
