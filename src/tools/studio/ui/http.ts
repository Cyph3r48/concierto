/**
 * The Studio server's HTTP kernel. The generic parts (guards, responses, body parsing, the
 * route matcher) live in `src/lib/local-app/`; this file binds them to StudioApp and adds
 * the Studio-only validators. Nothing here knows about projects, jobs or media.
 */
import type { Database } from "bun:sqlite";
import type { StudioEventBus } from "../../../lib/studio/events.ts";
import type { JobRunner } from "../../../lib/studio/jobs.ts";
import type { Ledger } from "../../../lib/studio/ledger.ts";
import type { SpeechTools } from "../../../../packages/editor/src/speech.ts";
import type { MontageEngine } from "../../../lib/studio/montage/engine.ts";
import type { ElevenLabsClient } from "../../../lib/studio/providers/elevenlabs.ts";
import type { UgcFormats } from "../../../lib/studio/providers/ugc-formats.ts";
import type { YouTube } from "../../../lib/studio/providers/youtube.ts";
import type { VidlabClient } from "../../../lib/studio/providers/vidlab.ts";
import type { Library } from "../../../lib/studio/research/library.ts";
import type { EnvLookup } from "../../../lib/studio/provider-keys.ts";
import type { MediaTools } from "../../../lib/studio/media-tools.ts";
import type { SettingsStore } from "../../../lib/studio/settings.ts";
import type { Downloader } from "../../../lib/studio/net/downloader.ts";
import {
  createRouter as createLocalRouter,
  guardRequest as guardLocalRequest,
  HttpError,
  type JsonBody,
  type Route as LocalRoute,
  type RouteContext as LocalRouteContext,
  type RouteHandler as LocalRouteHandler,
  type RouteMatch as LocalRouteMatch,
} from "../../../lib/local-app/http.ts";

export {
  baseHeaders,
  decodeId,
  decodeSafeSegments,
  exactKeys,
  fail,
  HttpError,
  ID_RE,
  type JsonBody,
  json,
  MAX_BODY_BYTES,
  onlyKeys,
  optBool,
  readJsonBody,
  type RouteMethod,
} from "../../../lib/local-app/http.ts";

export const MAX_NOTE_CHARS = 4000;
export const PROJECT_KEY_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

/** Everything a route handler can reach. Built once by createStudioServer(). */
export interface StudioApp {
  projectsDir: string;
  /** Maestro edit jobs and imported footage. */
  editsDir: string;
  distDir: string;
  db: Database;
  bus: StudioEventBus;
  ledger: Ledger;
  runner: JobRunner;
  library: Library;
  /** The generation provider: catalogue, balance, uploads. */
  vidlab: VidlabClient;
  /** The voice provider: voices, samples, credits. */
  elevenlabs: ElevenLabsClient;
  /** YouTube's official search. */
  youtube: YouTube;
  /** Public example posts from ugcformats.com. */
  ugcFormats: UgcFormats;
  /** The montage engine: what is built, what is stale. */
  montage: MontageEngine;
  /** ffmpeg, for an imported photo. */
  media: MediaTools;
  /** Speech recognition: whether it is downloaded (the download is the `speech.fetch` job). */
  speech: SpeechTools;
  /** The saved AI-model settings. */
  settings: SettingsStore;
  /** Looks a provider key's variable up; undefined in a real server, which reads `.env` and the environment. */
  keyEnv?: EnvLookup;
  /** Show an absolute path in Finder. */
  reveal: (abs: string) => Promise<void>;
  /** A downloader with a fixture resolver and transport (tests). Undefined in a real server. */
  downloader?: Downloader;
  /** Milliseconds between SSE comment heartbeats. */
  heartbeatMs: number;
  /** Closers of the open SSE streams, so stop() can end them. */
  streams: Set<() => void>;
}

/** undefined = leave alone; null = clear. Empty strings clear too. */
export function optNote(body: JsonBody): string | null | undefined {
  const v = body.note;
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "string") throw new HttpError(400, "note must be a string or null");
  const trimmed = v.trim();
  if (trimmed.length > MAX_NOTE_CHARS) throw new HttpError(400, `note exceeds ${MAX_NOTE_CHARS} characters`);
  return trimmed || null;
}

export function optSeconds(body: JsonBody, key: string): number | null | undefined {
  const v = body[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
    throw new HttpError(400, `${key} must be a non-negative number or null`);
  }
  return Math.round(v * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Guards and routes, bound to StudioApp
// ---------------------------------------------------------------------------

/** Loopback Host allowlist; same-origin Origin on mutations. Null when the request may proceed. There is no tunnel or remote-host override. */
export function guardRequest(req: Request, port: number): Response | null {
  return guardLocalRequest(req, port);
}

export type RouteContext = LocalRouteContext<StudioApp>;
export type RouteHandler = LocalRouteHandler<StudioApp>;
export type Route = LocalRoute<StudioApp>;
export type RouteMatch = LocalRouteMatch<StudioApp>;

/** Compile the Studio route table. The first matching line wins; GET also answers HEAD. */
export function createRouter(routes: readonly Route[]): (method: string, pathname: string) => RouteMatch {
  return createLocalRouter(routes);
}
