/**
 * One Studio process's working parts, wired together: the database, the event bus, the
 * ledger, the research library, the providers and the job runner with every kind registered.
 *
 * The server, the `os studio job` door and the scout facade all build this, so a job runs
 * the same way wherever it was started.
 */
import type { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getProjectsRoot } from "../studio-project.ts";
import { MEMORY_DB, openStudioDb } from "./db.ts";
import { createEventBus, type StudioEventBus } from "./events.ts";
import { type AnyJobKind, createJobRunner, type JobLane, type JobRunner } from "./jobs.ts";
import type { EditorRunner, EditServices } from "./kinds/edit-run.ts";
import type { FinishServices } from "./kinds/finish.ts";
import type { GenerateServices } from "./kinds/generation.ts";
import { DEFAULT_OLLAMA_HOST } from "../../../packages/editor/src/llm-config.ts";
import { liveSpeech } from "../../../packages/editor/setup/speech-fetch.ts";
import type { SpeechTools } from "../../../packages/editor/src/speech.ts";
import { editJobKinds, finishJobKinds, generateJobKinds, researchJobKinds, settingsJobKinds, STUDIO_JOB_KINDS } from "./kinds/index.ts";
import type { ResearchServices } from "./kinds/services.ts";
import { createLedger, type Ledger } from "./ledger.ts";
import { localMediaTools, type MediaTools } from "./media-tools.ts";
import { createPythonMontage, type MontageEngine } from "./montage/engine.ts";
import { type ApifyClient, createApifyClient } from "./providers/apify.ts";
import { type AssistClient, createAssist } from "./providers/assist.ts";
import { createElevenLabs, type ElevenLabsClient, resolveCreditRate } from "./providers/elevenlabs.ts";
import { createUgcFormats, type UgcFormats } from "./providers/ugc-formats.ts";
import { createYouTube, type YouTube } from "./providers/youtube.ts";
import { createVidlab, type VidlabClient } from "./providers/vidlab.ts";
import { type EnvLookup, ownerEnv, type ProviderKeyId, resolveProviderKey, type SavedProviderKeys } from "./provider-keys.ts";
import { createLibrary, type Library } from "./research/library.ts";
import type { Downloader } from "./net/downloader.ts";
import { createTranscriber, type Transcriber } from "./research/transcribe.ts";

export interface StudioRuntimeOptions {
  /** Jobs, ledger and library index. Defaults to an in-memory database. */
  dbPath?: string;
  projectsDir?: string;
  /** Where library media is kept. Defaults to a scratch folder unless a real database is named. */
  libraryDir?: string;
  /** Where Maestro edit jobs and imported footage are kept. Defaults to `edits/` beside the database, or a scratch folder for a throwaway one. */
  editsDir?: string;
  /** Runs the editor for `edit-run` jobs. Tests pass a stand-in; the default spawns the editor CLI. */
  editor?: EditorRunner;
  /** Runs the editor CLI for `clip-find` jobs. Tests pass a stand-in. */
  moments?: EditServices["moments"];
  /** Checks for and downloads speech recognition. Tests pass a stand-in; the default runs uv. */
  speech?: SpeechTools;
  /** Checks each agent's model before a live edit. Tests pass a stand-in; the default calls the models. */
  models?: EditServices["models"];
  /** The environment live model settings are read from at the start of each job: `process.env` with the saved Settings filled in. Default `process.env`. */
  llmEnv?: () => NodeJS.ProcessEnv;
  /** The provider keys saved in Settings, read on every call. Default none, so a test never reads the real file. */
  providerKeys?: () => SavedProviderKeys;
  /** Where the owner's variables are looked up; they beat the saved keys. Default `.env`, then `process.env`. Tests replace it. */
  keyEnv?: EnvLookup;
  /** Replaces the whole kind list (tests). Default: every built-in kind. */
  kinds?: readonly AnyJobKind[];
  /** Added to the built-in kinds. */
  extraKinds?: readonly AnyJobKind[];
  lanes?: Partial<Record<JobLane, number>>;
  apify?: ApifyClient;
  assist?: AssistClient;
  /**
   * The generation provider. Tests pass one pointed at a fake server; the function form is
   * given this runtime's database, which holds the upload cache.
   */
  vidlab?: VidlabClient | ((db: Database) => VidlabClient);
  /** ffmpeg work (proxies, thumbnails, the voice). Tests pass a stand-in. */
  media?: MediaTools;
  /**
   * The voice provider. Tests pass one pointed at a fake server; the function form is given
   * the folder voice samples are kept in.
   */
  elevenlabs?: ElevenLabsClient | ((previewDir: string) => ElevenLabsClient);
  /** YouTube search. Tests pass a stand-in. */
  youtube?: YouTube;
  /** UGC Formats. Tests pass a stand-in. */
  ugcFormats?: UgcFormats;
  /** The montage engine. Tests pass a stand-in. */
  montage?: MontageEngine;
  transcriber?: Transcriber;
  downloader?: Downloader;
  scrapePollMs?: number;
  autoDownload?: number;
}

export interface StudioRuntime {
  db: Database;
  bus: StudioEventBus;
  ledger: Ledger;
  library: Library;
  runner: JobRunner;
  /** Catalogue, balance, uploads and generations. */
  vidlab: VidlabClient;
  /** Voices, their samples, credits and Speech-to-Speech. */
  elevenlabs: ElevenLabsClient;
  /** Public example posts from ugcformats.com. */
  youtube: YouTube;
  ugcFormats: UgcFormats;
  /** The montage engine: plans and builds. */
  montage: MontageEngine;
  /** Speech recognition: whether it is downloaded, and the download. */
  speech: SpeechTools;
  projectsDir: string;
  editsDir: string;
  /** The downloader this runtime was given (tests), if any. */
  downloader: Downloader | undefined;
  close(): void;
}

export function createStudioRuntime(options: StudioRuntimeOptions = {}): StudioRuntime {
  const dbPath = options.dbPath ?? MEMORY_DB;
  const projectsDir = getProjectsRoot(options.projectsDir);
  const db = openStudioDb(dbPath);
  const bus = createEventBus();
  const ledger = createLedger(db, { bus });
  // A throwaway database must never write media into the real library folder.
  const library = createLibrary(db, { mediaDir: options.libraryDir ?? (dbPath === MEMORY_DB ? join(tmpdir(), `machina-studio-library-${process.pid}`) : undefined) });

  let runner: JobRunner | null = null;
  const providerKeys = options.providerKeys ?? (() => ({}));
  const keyEnv = options.keyEnv ?? ownerEnv;
  const keyOf = (id: ProviderKeyId) => () => resolveProviderKey(id, providerKeys(), keyEnv);
  const assist = options.assist ?? createAssist({ apiKey: keyOf("vidlab") });
  const transcriber = options.transcriber ?? createTranscriber();
  // The upload cache lives in this database, so a hero is sent to VidLab once per content.
  const vidlab = typeof options.vidlab === "function" ? options.vidlab(db) : (options.vidlab ?? createVidlab({ apiKey: keyOf("vidlab"), db }));
  const generate: GenerateServices = { db, bus, projectsDir, vidlab, assist, transcriber, media: options.media ?? localMediaTools, runner: () => runner };
  // Voice samples are a cache like the library's media, and live beside it.
  const previewDir = join(library.mediaDir, "voices");
  const elevenlabs = typeof options.elevenlabs === "function" ? options.elevenlabs(previewDir) : (options.elevenlabs ?? createElevenLabs({ apiKey: keyOf("elevenlabs"), previewDir, usdPerThousandCredits: resolveCreditRate(keyEnv) }));
  const montage = options.montage ?? createPythonMontage();
  const finish: FinishServices = { ...generate, elevenlabs, montage };
  const editsDir = options.editsDir ?? (dbPath === MEMORY_DB ? join(tmpdir(), `concierto-edits-${process.pid}`) : join(dirname(dbPath), "edits"));
  const services: ResearchServices = {
    db,
    bus,
    ledger,
    library,
    projectsDir,
    apify: options.apify ?? createApifyClient({ token: keyOf("apify") }),
    assist,
    transcriber,
    downloader: options.downloader,
    runner: () => runner,
    pollMs: options.scrapePollMs,
    autoDownload: options.autoDownload,
  };
  const llmEnv = options.llmEnv ?? (() => process.env);
  const speech = options.speech ?? liveSpeech;
  const kinds = options.kinds ?? [...STUDIO_JOB_KINDS, ...researchJobKinds(services), ...generateJobKinds(generate), ...finishJobKinds(finish), ...editJobKinds({ bus, projectsDir, editsDir, editor: options.editor, moments: options.moments, env: llmEnv, speech, models: options.models }), ...settingsJobKinds({ host: () => llmEnv().OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST, speech, env: llmEnv }), ...(options.extraKinds ?? [])];
  runner = createJobRunner({ db, bus, ledger, kinds, lanes: options.lanes });

  return {
    db,
    bus,
    ledger,
    library,
    runner,
    vidlab,
    elevenlabs,
    youtube: options.youtube ?? createYouTube({ apiKey: keyOf("youtube"), downloader: options.downloader }),
    ugcFormats: options.ugcFormats ?? createUgcFormats({ downloader: options.downloader }),
    montage,
    speech,
    projectsDir,
    editsDir,
    downloader: options.downloader,
    close() {
      runner?.stop();
      db.close();
    },
  };
}
