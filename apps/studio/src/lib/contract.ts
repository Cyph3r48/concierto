/**
 * Wire contract between `os studio ui` (src/tools/studio/ui.ts) and the Studio SPA.
 *
 * Dependency-free on purpose: the server imports these types too, and assigns real
 * `StudioProject` and job rows to them, so any drift between project.json, the database
 * and the UI fails the server's typecheck instead of failing silently in the browser.
 */

export type Format = "ugc-ads" | "fiction-showcase";
export type AspectRatio = "9:16" | "16:9" | "1:1" | "21:9";
export type Phase =
  | "brief"
  | "refs"
  | "prep"
  | "assets_locked"
  | "generating"
  | "qa"
  | "assembled"
  | "done";
export type AssetKind = "character" | "product" | "environment" | "prop" | "keyframe";
export type TakeStatus = "queued" | "running" | "completed" | "failed" | "nsfw" | "canceled";
export type Board = "character" | "aesthetic" | "structure";
export type ReferenceKind = "video" | "image";
export type Platform = "pinterest" | "tiktok" | "ig";
export type Provider = "vidlab" | "higgsfield";
export const CAPTION_PRESETS = ["tiktok-native", "tiktok-highlight"] as const;
export type CaptionPreset = (typeof CAPTION_PRESETS)[number];

export const PHASES: readonly Phase[] = [
  "brief",
  "refs",
  "prep",
  "assets_locked",
  "generating",
  "qa",
  "assembled",
  "done",
];

export const BOARDS: readonly Board[] = ["character", "aesthetic", "structure"];

// ---------------------------------------------------------------------------
// Pipeline steps
// ---------------------------------------------------------------------------

export type StepId = "research" | "script" | "images" | "clips" | "audio" | "montage";
export type StepState = "empty" | "in_progress" | "done" | "stale";

export const STEPS: readonly StepId[] = ["research", "script", "images", "clips", "audio", "montage"];

export interface StepStatus {
  state: StepState;
  /** One short human line: what is there, or what the step waits for. */
  detail: string;
}
export type Steps = Record<StepId, StepStatus>;

// ---------------------------------------------------------------------------
// project.json (schema v2)
// ---------------------------------------------------------------------------

export interface Brief {
  goal: string;
  audience: string;
  hook: string;
  duration_target_s: number;
  product: string;
  vibe: string;
  angle: string;
  pace_wps: number;
}

export interface Reference {
  id: string;
  source: string;
  file: string;
  proxy_file: string | null;
  duration_s: number | null;
  note: string | null;
  teardown_file: string | null;
  picked: boolean;
  added_at: string;
  kind: ReferenceKind;
  board: Board;
  item_id: string | null;
  platform: Platform | null;
  source_url: string | null;
}

export interface AssetVersion {
  version: number;
  file: string;
  job_id: string | null;
  model: string | null;
  prompt: string | null;
  params?: Record<string, unknown>;
  created_at: string;
  /** `import`: the owner's own photo. */
  op: "generate" | "edit" | "import";
  parent: number | null;
  instruction: string | null;
  price_usd: number | null;
}

export interface Asset {
  id: string;
  kind: AssetKind;
  description?: string;
  prompt: string;
  model: string | null;
  versions: AssetVersion[];
  approved: boolean;
  rejected: boolean;
  note: string | null;
  hero_version: number | null;
  seed_refs: string[];
}

/** Kinds whose picture can be the owner's own photo: things, not people or places. */
export const PHOTO_KINDS: readonly AssetKind[] = ["product", "prop"];

export interface Beat {
  at_s: number;
  duration_s: number;
  camera: string;
  action: string;
  dialogue?: string;
  sound?: string;
}

export interface Take {
  take_id: string;
  model: string;
  job_id: string | null;
  prompt: string;
  params?: Record<string, unknown>;
  file: string | null;
  proxy_file: string | null;
  status: TakeStatus;
  duration_s: number | null;
  fps: number | null;
  has_audio: boolean | null;
  credits: number | null;
  qa_score: number | null;
  qa_notes: string | null;
  picked: boolean;
  in_s: number | null;
  out_s: number | null;
  note: string | null;
  created_at: string;
  provider: Provider;
  price_usd: number | null;
}

export interface Sequence {
  id: string;
  title?: string;
  duration_s: number;
  beats: Beat[];
  asset_refs: string[];
  start_image?: string | null;
  end_image?: string | null;
  locked_model?: string | null;
  takes: Take[];
  line: string;
  caption: string | null;
  visual: string;
  image_refs: string[];
  audio_ref: "voice" | null;
  /** Video models ticked for this clip's next generation; more than one is a bake-off. */
  models?: string[];
  /** How a Talking Video speaks the line, in a few words ("Slight Southern American"). */
  accent?: string;
}

export interface Final {
  raw_file: string | null;
  upscaled_file: string | null;
  upscale_job_id: string | null;
  breakdown_file: string | null;
  duration_s: number | null;
  approved: boolean;
  assembled_at: string | null;
}

export interface Voice {
  ref_file: string | null;
  from_take: string | null;
  sts: {
    enabled: boolean;
    voice_id: string | null;
    voice_name: string | null;
    model: string;
    stability: number;
    similarity: number;
    style: number;
  };
}

export interface MusicTrack {
  id: string;
  file: string;
  model: string | null;
  prompt: string | null;
  price_usd: number | null;
  picked: boolean;
}

export interface Music {
  tracks: MusicTrack[];
  bgm_lufs: number;
  duck: boolean;
}

export interface OverlayAnchor {
  at: "abs" | "clip_start" | "clip_end" | "word_start" | "word_end";
  clip: string | null;
  word: string | null;
  nth: number;
  offset_s: number;
}

export interface OverlayEvent {
  kind: string;
  start: OverlayAnchor;
  end: OverlayAnchor;
  marks?: Record<string, OverlayAnchor>;
  /** Copy for the card's named text slots (the shared cards template). */
  slots?: Record<string, string>;
  /** Where the card sits, in pixels from the top of the 1920 px frame. */
  top?: number;
}

/**
 * Caption chunks set by hand for one clip: each line is one caption, shown as written.
 * They hold only while the clip's caption text is still `from`; a reworded line drops them.
 */
export interface CaptionChunks {
  from: string;
  lines: string[];
}

/** A closing line (a website or shop name) drawn near the top until the end of the video. */
export interface EndText {
  text: string;
  /** A smaller second line; may be empty. */
  detail: string;
  /** How long before the end it appears; longer than the video means all of it. */
  seconds: number;
}

export const END_TEXT_MAX_CHARS = 40;
export const END_TEXT_DEFAULT_SECONDS = 5;
export const END_TEXT_MAX_SECONDS = 60;

export interface Edit {
  /** Absent when off. */
  end_text?: EndText;
  engine: "1";
  voice_lufs: number;
  final_lufs: number;
  final_tp: number;
  captions: {
    preset: CaptionPreset;
    max_words: number;
    max_chars: number;
    font_px: number;
    y_px: number;
    emphasis: string[];
    /** Hand-set chunks by clip id. Absent for a clip the engine chunks itself. */
    chunks?: Record<string, CaptionChunks>;
  };
  overlay: { enabled: boolean; file: string; events: OverlayEvent[] };
  built_from: string | null;
}

/** One saved state of the script. Revisions are only appended. */
export interface ScriptRevision {
  id: string;
  created_at: string;
  hash: string;
  clips: Array<{ id: string; title: string; line: string; caption: string | null; visual: string; duration_s: number }>;
}

/** A version of the ad; it points at the script revision it was written from. */
export interface Variant {
  id: string;
  label: string;
  revision: string | null;
}

export interface Project {
  schemaVersion: 2;
  slug: string;
  dirName: string;
  title: string;
  format: Format;
  aspect_ratio: AspectRatio;
  created_at: string;
  updated_at: string;
  locked_video_model?: string | null;
  brief: Brief;
  references: Reference[];
  assets: Asset[];
  sequences: Sequence[];
  script_revisions: ScriptRevision[];
  variants: Variant[];
  final: Final;
  voice: Voice;
  music: Music;
  edit: Edit;
}

// ---------------------------------------------------------------------------
// Project API
// ---------------------------------------------------------------------------

/** How the server sees one file a project names: where to stream it, where it lives. */
export interface FileInfo {
  /** `/api/media/<dirName>/<path>`, or null when the file is missing or not servable. */
  url: string | null;
  /** Absolute path on disk, for "Copy path". */
  abs: string;
  exists: boolean;
  size: number | null;
}

export interface ProjectCounts {
  references: number;
  assets: number;
  assets_approved: number;
  assets_rejected: number;
  sequences: number;
  sequences_picked: number;
  takes: number;
  takes_completed: number;
  takes_in_flight: number;
}

export interface ProjectSummary {
  /** URL key: the project's dirName (`YYYY-MM-DD-slug`), unique on disk. */
  key: string;
  slug: string;
  dirName: string;
  title: string;
  format: Format;
  aspect_ratio: AspectRatio;
  phase: Phase;
  steps: Steps;
  locked_video_model: string | null;
  created_at: string;
  updated_at: string;
  counts: ProjectCounts;
  preview: { url: string; kind: "video" | "image" } | null;
  has_final: boolean;
}

export interface ProjectsResponse {
  projects: ProjectSummary[];
  projects_dir: string;
}

/**
 * Montage working files the build writes at fixed paths inside the project. They are not
 * named in project.json, so the server reports them here (each is also a key of `files`).
 */
export interface MontageFiles {
  /** The clean, pre-music concatenation of the winners (`edit/work/voice_clean.wav`). */
  voice_clean: string | null;
  /** The Speech-to-Speech result (`edit/work/voice_elevenlabs.mp3`). */
  voice_converted: string | null;
  /** Voice and music at the final level, as the last audio stage left it (`edit/work/mix.wav`). */
  mix: string | null;
  /** Playback proxy of the final (`final/final.proxy.mp4`). */
  final_proxy: string | null;
  /** Playback proxy of the final with the default model voice (`final/final-raw.proxy.mp4`). */
  final_raw_proxy: string | null;
  /** One keyframe per beat from the verify stage, in order. */
  verify_frames: string[];
}

// ---------------------------------------------------------------------------
// Voice, music and the montage build
// ---------------------------------------------------------------------------

/** The eight stages of the montage engine, in the order they run. */
export const MONTAGE_STAGES = ["words", "cuts", "timeline", "overlay", "audio", "video", "proxy", "verify"] as const;
export type MontageStageId = (typeof MONTAGE_STAGES)[number];

export interface MontageStage {
  id: MontageStageId;
  /** `cached`: its inputs have not changed since it was built. `stale`: the next build runs it. */
  state: "cached" | "stale";
  built_at: string | null;
  /** How long it took the last time it ran. */
  seconds: number | null;
}

/** Is the Speech-to-Speech file on disk the one this cut needs? */
export interface VoiceStatus {
  state: "off" | "missing" | "stale" | "fresh";
  reason: string | null;
}

export interface Loudness {
  lufs: number;
  /** True peak, dBTP. */
  tp: number;
}

/** What the last build measured. Every part is absent until its stage has run. */
export interface MontageMeasured {
  /** The voice track before it is levelled. */
  voice_lufs?: number | null;
  /** The music track before it is levelled; null without music. */
  bgm_lufs?: number | null;
  mix?: (Loudness & { duration: number }) | null;
  final?: (Loudness & { width: number; height: number; fps: number; duration: number; audio: string | null; size: number }) | null;
}

export interface TimelineWord {
  text: string;
  start: number;
  end: number;
  emph?: boolean;
}

export interface TimelineCaption {
  start: number;
  end: number;
  /** The clip it is spoken in. */
  clip: string;
  words: TimelineWord[];
}

/** `edit/work/timeline.json`: what the overlay template is set up with. Times are seconds on the final cut. */
export interface MontageTimeline {
  width: number;
  height: number;
  fps: number;
  duration: number;
  style: { font_px: number; y_px: number; preset: CaptionPreset };
  clips: Array<{ id: string; start: number; dur: number }>;
  captions: TimelineCaption[];
  end_text?: { start: number; text: string; detail: string };
  overlays: Array<{ kind: string; start: number; end: number; marks?: Record<string, number>; slots?: Record<string, string>; top?: number }>;
}

/** One clip of the cut: where it is taken from its winner and where it lands. */
export interface MontageCut {
  id: string;
  file: string;
  t_in: number;
  t_out: number;
  dur: number;
  start: number;
}

/** `GET /api/projects/:key/montage` */
export interface MontageState {
  /** Why nothing can be built yet (a clip without a winner…); null when a build can start. */
  problem: string | null;
  stages: MontageStage[];
  voice: VoiceStatus;
  measured: MontageMeasured;
  /** Null until the timeline stage has run once. */
  timeline: MontageTimeline | null;
  cuts: MontageCut[];
  overlay: {
    /** The page the sandboxed preview frame loads. */
    url: string;
    /** Whose template draws the overlay: the project's own file, or a shared one. */
    template: "project" | "captions-native" | "captions-cards";
  };
  /** The end of the build log, newest last. */
  log: string;
}

/** One ElevenLabs voice. */
export interface VoiceInfo {
  voice_id: string;
  name: string;
  category: string | null;
  /** A few words: accent, age, use. */
  description: string | null;
  labels: Record<string, string>;
  /** `/api/catalog/voices/:id/preview`; null when ElevenLabs has no sample of it. */
  preview_url: string | null;
  /** One of Studio's two quick picks. */
  preset: boolean;
}

/** `GET /api/catalog/voices` */
export interface VoicesResponse {
  voices: VoiceInfo[];
  /** Characters left this billing period; null when the plan could not be read. */
  credits: { used: number; limit: number; left: number; resets_at: string | null } | null;
  /** Why the list is empty or short (no key, ElevenLabs down); null when it is whole. */
  problem: string | null;
  fetched_at: string | null;
}

/** `PATCH /api/projects/:key/voice` */
export interface VoicePatch {
  sts?: Partial<Voice["sts"]>;
}

/** `PATCH /api/projects/:key/music` */
export interface MusicPatch {
  bgm_lufs?: number;
  duck?: boolean;
  /** The track id that plays under the voice; null for no music. */
  picked?: string | null;
}

/** `PATCH /api/projects/:key/edit` */
export interface EditPatch {
  voice_lufs?: number;
  final_lufs?: number;
  final_tp?: number;
  captions?: Partial<Omit<Edit["captions"], "chunks">> & {
    /** By clip id: lines to set, or null to hand the clip back to the engine. */
    chunks?: Record<string, string[] | null>;
  };
  overlay?: { enabled?: boolean };
  /** Replaces the whole end text; an empty `text` removes it. */
  end_text?: { text: string; detail?: string; seconds?: number };
}

/** `POST /api/projects/:key/reveal` */
export interface RevealBody {
  /** Project-relative file to show in Finder. */
  file: string;
}

export interface ProjectDetail {
  summary: ProjectSummary;
  project: Project;
  project_dir: string;
  /** Keyed by the exact file string found in project.json. */
  files: Record<string, FileInfo>;
  montage: MontageFiles;
  /** `hashEditInputs()` of the project now; compare with `project.edit.built_from`. */
  edit_hash: string;
  breakdown: string | null;
  script: string | null;
  /** Teardown markdown per reference id, when its teardown_file exists. */
  teardowns: Record<string, string>;
}

export interface AssetPatch {
  approved?: boolean;
  rejected?: boolean;
  note?: string | null;
  /** The text sent to the image model. */
  prompt?: string;
  /** The image model for this asset's next generation; null follows the catalogue default. */
  model?: string | null;
  /** Reference ids (Moodboard pins) the prompt was drafted from. */
  seed_refs?: string[];
  /** Lock Hero: a version number locks it (and approves the asset); null unlocks. */
  hero_version?: number | null;
}

/** `POST /api/projects/:key/assets` */
export interface AssetCreateBody {
  id: string;
  kind: AssetKind;
  description?: string;
}

/** One clip of the script as the Script step edits it. A row without an `id` is a new clip. */
export interface ScriptClip {
  id?: string;
  title: string;
  line: string;
  caption: string | null;
  visual: string;
  duration_s: number;
}

/**
 * `PATCH /api/projects/:key`. `clips` is the whole script in order: rows are matched by id,
 * new rows are added, and a clip left out is removed (refused while it has takes).
 * `if_updated_at` makes the write conditional: 409 when the project changed since it was read.
 */
export interface ProjectPatch {
  brief?: Partial<Brief>;
  clips?: ScriptClip[];
  if_updated_at?: string;
}

/** `PATCH /api/projects/:key/sequences/:seqId` */
export interface SequencePatch {
  visual?: string;
  image_refs?: string[];
  audio_ref?: "voice" | null;
  models?: string[];
  /** Empty clears it. */
  accent?: string;
}

export interface TakePatch {
  picked?: boolean;
  in_s?: number | null;
  out_s?: number | null;
  note?: string | null;
}

// ---------------------------------------------------------------------------
// Jobs, costs, live events
// ---------------------------------------------------------------------------

export type JobState = "queued" | "running" | "succeeded" | "failed" | "canceled";

export const JOB_STATES: readonly JobState[] = ["queued", "running", "succeeded", "failed", "canceled"];

export interface Job {
  id: string;
  kind: string;
  project_key: string | null;
  step: StepId | null;
  state: JobState;
  input: Record<string, unknown>;
  result: unknown;
  error: string | null;
  retryable: boolean;
  /** 0..1 */
  progress: number;
  progress_label: string | null;
  /** The concurrency lane the job runs in (`vidlab`, `apify`, `local-media`, …). */
  provider: string;
  remote_id: string | null;
  idem_key: string;
  attempts: number;
  estimate_usd: number;
  cost_usd: number | null;
  parent_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export type BudgetVerdict = "ok" | "warn" | "confirm";

export interface Quote {
  kind: string;
  estimate_usd: number;
  /** The hard ceiling passed to the provider; the job can never cost more. */
  up_to_usd: number;
  breakdown: Array<{ label: string; usd: number }>;
  budget: BudgetVerdict;
  budget_reason: string | null;
}

export interface JobSpecBody {
  kind: string;
  project?: string | null;
  input?: Record<string, unknown>;
  /** Required when the quote's budget verdict is `confirm`. */
  confirm?: boolean;
}

export interface JobsResponse {
  jobs: Job[];
}

export interface JobKindInfo {
  kind: string;
  step: StepId | null;
  provider: string;
}

export interface Caps {
  /** Soft cap on one project's total spend. */
  project_usd: number;
  /** Soft cap on Apify spend per calendar day. */
  apify_daily_usd: number;
}

export interface CostBucket {
  /** Money actually charged. */
  usd_actual: number;
  /** Estimates of jobs still queued or running. */
  usd_pending: number;
}

export interface Costs extends CostBucket {
  project: string | null;
  since: string | null;
  today: CostBucket;
  /** Apify spend today across every project: what the daily cap is measured against. */
  apify_today: CostBucket;
  by_provider: Record<string, CostBucket>;
  by_step: Record<string, CostBucket>;
  caps: Caps;
  /** Prepaid balances, as last read from each provider. Added by `GET /api/costs`. */
  balances?: { vidlab: Balance | null };
}

/** What is left on a provider's prepaid balance. `usd` is null when it could not be read. */
export interface Balance {
  usd: number | null;
  /** The provider is not taking top-ups right now; the balance still works. */
  deposits_paused: boolean;
  error: string | null;
  fetched_at: string;
}

// ---------------------------------------------------------------------------
// Model catalogue (read live from VidLab, never assumed)
// ---------------------------------------------------------------------------

export type ModelKind = "image" | "video" | "audio";
export const MODEL_KINDS: readonly ModelKind[] = ["image", "video", "audio"];

/** One field a model's `input` may carry. A field that is not listed is refused by the provider. */
export interface CatalogParam {
  required: boolean;
  /** The allowed values, when the field is a choice. */
  values: Array<string | number | boolean> | null;
  /** Smallest and largest number, longest text, or most files. */
  min: number | null;
  max: number | null;
  /** Whole numbers only. */
  integer: boolean;
  /** The field takes files (links to uploads). */
  file: boolean;
  /** For an object field such as `extra`: the keys it may carry. */
  keys: string[] | null;
}

export interface CatalogModel {
  id: string;
  name: string;
  kind: ModelKind;
  maker: string | null;
  /** What a price is per: `per_second`, `per_image`, `per_job` … */
  unit: string | null;
  description: string;
  /** USD per `unit`, keyed by setting (`*` is one price for every setting). */
  prices: Record<string, number>;
  params: Record<string, CatalogParam>;
  featured: boolean;
  status: string;
}

/** `GET /api/catalog/models?kind=` */
export interface CatalogResponse {
  kind: ModelKind;
  models: CatalogModel[];
  /** The model Studio ticks first for this kind, when the catalogue still lists it. */
  default_model: string | null;
  fetched_at: string;
}

/** The models Studio reaches for first. Used only when the live catalogue still lists them. */
export const DEFAULT_MODELS: Readonly<Record<ModelKind, string>> = { image: "ugc-image-1", video: "vidra-3.0", audio: "suno-v6" };

/** `GET /api/events` (SSE). The event name is `type`; `data` is the JSON payload. */
export type LiveEvent =
  | { type: "job"; data: Job }
  /** One SceneEvent of an `edit-run` job, as the editor wrote it to events.ndjson. `seq` is its line number there. */
  | { type: "scene"; data: SceneFrame }
  | { type: "project"; data: { key: string; updated_at: string | null } }
  /** `added` rows joined `scrape_id`, or (with `item_id`) one item's media, transcript or analysis changed. */
  | { type: "library"; data: { scrape_id: string | null; added: number; item_id?: string | null } }
  | { type: "cost"; data: { project: string | null; usd_actual: number; usd_pending: number } };

export type LiveEventType = LiveEvent["type"];
export const LIVE_EVENT_TYPES: readonly LiveEventType[] = ["job", "scene", "project", "library", "cost"];

// ---------------------------------------------------------------------------
// Maestro: edit jobs and the scene events they stream
// ---------------------------------------------------------------------------

/** A SceneEvent as written to events.ndjson (the editor's contract: `packages/editor/src/types.ts`). */
export interface SceneEventWire {
  t: string;
  kind: string;
  msg: string;
  [field: string]: unknown;
}

export interface SceneFrame {
  job_id: string;
  seq: number;
  event: SceneEventWire;
}

/** `GET /api/maestro/jobs/:id/scene`: every event so far; `next` is the seq of the next one to arrive live. */
export interface SceneHistory {
  events: SceneEventWire[];
  next: number;
}

export const JOB_KIND_EDIT_RUN = "edit-run";
export const JOB_KIND_CLIP_FIND = "clip-find";

/** How long a finished clip should be, in seconds. Without a choice the style pack's own range holds. */
export const CLIP_LENGTHS = { short: [8, 20], medium: [20, 40], long: [40, 75], minute: [60, 90] } as const satisfies Record<string, readonly [number, number]>;
export type ClipLength = keyof typeof CLIP_LENGTHS;
export const isClipLength = (v: unknown): v is ClipLength => typeof v === "string" && Object.hasOwn(CLIP_LENGTHS, v);

/** One stretch of a long video worth a clip of its own. `start` and `end` are seconds into the video. */
export interface ClipMoment {
  title: string;
  /** Its first spoken line. */
  hook: string;
  why: string;
  /** The model's guess at how well it would hold a stranger, 0-100. */
  score: number;
  start: number;
  end: number;
}

/** What a finished `clip-find` job leaves in `Job.result`. Each moment becomes a clip through an `edit-run` with the same `footage` and its `range`. */
export interface ClipFindResult {
  /** Best first; none of them overlap. Empty when nothing stands on its own. */
  moments: ClipMoment[];
  simulated: boolean;
}

export const STYLE_PACKS = ["ugc-vertical", "cinematic-founder"] as const;
export type StylePackId = (typeof STYLE_PACKS)[number];
/** A live (paid) edit is quoted at this flat rough ceiling: 4 review passes x 5 agents x about $0.10. It is an estimate, not a price list. */
export const MAESTRO_LIVE_ESTIMATE_USD = 2;

export interface EditTicket {
  id: string;
  agent: string;
  rubricRef: string;
  note: string;
  status: "open" | "fixed" | "escalated";
}

/** What a finished `edit-run` job leaves in `Job.result`. */
export interface EditRunResult {
  /** The result render, served at `/api/maestro/jobs/:id/render`. */
  render: string;
  duration_s: number;
  /** The Critic's last score, 0-100. */
  score: number | null;
  tickets: EditTicket[];
  /** The tickets still waiting for the user. */
  escalated: EditTicket[];
  /** Set when an agent failed and the edit was finished with the best draft so far: what failed, and which draft the video is. */
  finished_early: string | null;
  revision: number;
  warnings: number;
  unsupported: string[];
  events: number;
  simulated: boolean;
}

/**
 * `GET /api/maestro/llm`: which provider and model each agent of a live edit would use, whether each is ready (the editor's
 * `checkAll`), and how the edit is charged. Simulated edits need none. Never calls a model; never carries a key.
 */
export interface MaestroLLMStatus {
  /** Every provider the agents use is ready. */
  ok: boolean;
  /** One line for the page: that every agent is ready, or which provider is not and why. */
  detail: string;
  /** How a live edit is charged, by its strictest provider; decides whether the user approves a dollar ceiling. */
  billing: LLMBilling;
  /** The providers in use and how each is charged, for the page to name. Empty when the settings cannot run. */
  billing_label: string;
  agents: Array<{ role: LLMRoleId; provider: string; label: string; model: string | null; ok: boolean; detail: string }>;
  providers: Array<{ provider: string; label: string; ok: boolean; detail: string }>;
}

// ---------------------------------------------------------------------------
// Settings: the AI model
// ---------------------------------------------------------------------------

export const LLM_ROLE_IDS = ["storyEditor", "cutter", "captioner", "critic"] as const;
export type LLMRoleId = (typeof LLM_ROLE_IDS)[number];
/** Where a setting's value comes from: an environment variable beats the saved file, which beats the built-in default. */
export type LLMSource = "env" | "saved" | "default";

/** `per-call`: billed per use, so a live edit needs an approved ceiling. `plan`: counts against a subscription's limits. `free`: runs on this computer. */
export type LLMBilling = "per-call" | "plan" | "free";
export type LLMConnectionId = "direct" | "local-app";

/** One way to reach a provider (Ollama Cloud): direct to its server with a key, or through the app on this computer. */
export interface LLMConnectionInfo {
  id: LLMConnectionId;
  label: string;
  /** The fixed address the key goes to, shown read-only; null when the user's own address is used. */
  address: string | null;
  /** Which key field this connection uses. */
  key: "ollama" | null;
  defaults: Record<LLMRoleId, string | null>;
}

export interface LLMProviderInfo {
  id: string;
  label: string;
  blurb: string;
  billing: LLMBilling;
  /** Which key field the provider uses. Ollama Cloud's key belongs to its direct connection (`connections`). */
  key: "anthropic" | "openai" | null;
  /** Ollama Cloud: the ways to reach it, the first being the default. Null for every other provider. */
  connections: LLMConnectionInfo[] | null;
  /** Runs through Ollama: its hosted (`cloud`) models, or the ones on this machine (`local`). */
  ollama: "cloud" | "local" | null;
  /** Runs through Pi, limited to this one Pi provider (its login is the readiness check and its models the picker's list). Null: not that kind of provider. */
  pi: string | null;
  /** Null means "no --model flag": Pi uses the model its own login picks. */
  defaults: Record<LLMRoleId, string | null>;
  known: string[];
  recommend: Array<{ model: string; size: string; note: string }>;
}

/** Which provider and model one agent runs, and what decides it. */
export interface LLMAgent {
  provider: string;
  /** The model in force, spelled the way the provider's route spells it; null for Pi's own pick. */
  model: string | null;
  source: LLMSource;
  /** The environment variable that decides this agent when `source` is `env`, so the page can name it. */
  env_var: string | null;
}

/** Whether a provider can run now (the editor's `checkLLM`): a key set, Ollama up, a login. `missing` lists models it does not have. */
export interface LLMReadiness {
  ok: boolean;
  detail: string;
  missing?: string[];
}

/**
 * `GET|PUT /api/settings/llm`. Carries no key: `connections.keys` says only whether one is set and where it came from.
 * Every agent has its own provider and model; the connections are what reaching the providers takes, shared by whoever uses them.
 */
export interface LLMSettings {
  providers: LLMProviderInfo[];
  agents: Record<LLMRoleId, LLMAgent>;
  connections: {
    ollama_host: { value: string; source: LLMSource; loopback: boolean };
    /** How Ollama Cloud is reached. `default` is direct unless OLLAMA_HOST names an Ollama on this computer. */
    ollama_connection: { value: LLMConnectionId; source: LLMSource };
    keys: { anthropic: "env" | "saved" | null; openai: "env" | "saved" | null; ollama: "env" | "saved" | null };
  };
  /** Each provider, as the connections stand now. Providers no agent uses are checked for their connection alone. */
  readiness: Record<string, LLMReadiness>;
  /** Why the settings in force cannot run, in words; null when they can. */
  config_error: string | null;
  /** Where the settings are saved, relative to the project; null in memory. */
  file: string | null;
  /** This computer, so the page can say plainly how a local model will run. */
  machine: { memory_gb: number; free_gb: number; cpus: number };
}

export interface LLMModelOption {
  id: string;
  /** Can read images: the Critic needs it. Null when it is not known. */
  vision: boolean | null;
  tools: boolean | null;
  /** On disk, in bytes (Ollama). */
  size: number | null;
}

/** `GET /api/settings/llm/models?provider=`: the models a picker can offer, live where the provider has a list. */
export interface LLMModelList {
  provider: string;
  source: "live" | "static";
  /** A live list could not be read: the reason, for the page to show. */
  error: string | null;
  models: LLMModelOption[];
  /** Ollama only: the models of the other kind (hosted ones when asking for local, and the reverse). */
  other_count: number;
}

/** `GET /api/settings/llm/models` with no provider: every provider's list, by provider id. */
export interface LLMModelLists {
  lists: Record<string, LLMModelList>;
}

/** One provider's readiness, and with `call` the one tiny request sent to it. */
export interface LLMTestResult {
  provider: string;
  ok: boolean;
  detail: string;
  missing?: string[];
  /** Present when a real call was asked for: the model of the agent it was sent as. */
  call?: { ok: boolean; model: string; ms: number; detail: string };
}

/** `POST /api/settings/llm/test`: every provider the agents use (or the one asked for), each checked once. */
export interface LLMTestReport {
  ok: boolean;
  detail: string;
  results: LLMTestResult[];
}

/** What the `ollama.pull` job returns. */
export interface OllamaPullResult {
  model: string;
}
export const JOB_KIND_OLLAMA_PULL = "ollama.pull";

/** `speech.fetch`: download faster-whisper and the Whisper model, once, so edits can transcribe speech offline. */
export const JOB_KIND_SPEECH_FETCH = "speech.fetch";
export interface SpeechFetchResult {
  model: string;
}

/** `GET /api/settings/speech`: whether speech recognition can run offline now. Reads the caches only; never reaches the network. */
export interface SpeechStatus {
  ready: boolean;
  /** The Whisper model in use (`ATELIER_WHISPER_MODEL`, default "small"). */
  model: string;
  /** Why it is not ready, in words for the user; null when it is. */
  detail: string | null;
}

/** The Studio's providers whose key can be saved in Settings. */
export const PROVIDER_KEY_IDS = ["vidlab", "apify", "elevenlabs", "youtube"] as const;
export type ProviderKeyId = (typeof PROVIDER_KEY_IDS)[number];

/** `GET|PUT /api/settings/providers`. Carries no key: only whether each is set, and where it came from. */
export interface ProviderKeysStatus {
  keys: Record<ProviderKeyId, "env" | "saved" | null>;
  /** Why the settings file cannot be read or saved to, in words; null when it can. */
  problem: string | null;
}

export interface EditJobBody {
  brief: string;
  pack?: StylePackId;
  /** Default true: the scripted model, no key, no network. */
  simulate?: boolean;
  /** A live run must say how much it may cost; at least `MAESTRO_LIVE_ESTIMATE_USD`. */
  approved_usd?: number;
}

// ---------------------------------------------------------------------------
// Research library
// ---------------------------------------------------------------------------

export type ItemMedia = "image" | "video";

export const PLATFORMS: readonly Platform[] = ["pinterest", "tiktok", "ig"];

/** `seen` is scrape order: the order the platform itself returned. */
export type LibrarySort = "outlier" | "lift" | "views" | "engagement" | "newest" | "seen";
export const LIBRARY_SORTS: readonly LibrarySort[] = ["outlier", "lift", "views", "engagement", "newest", "seen"];

/** Where an item is saved: one entry per project reference that points at it. */
export interface SavedIn {
  project: string;
  ref_id: string;
  board: Board;
}

/** One scraped pin, TikTok or Reel. `id` is `platform:nativeId`. Every URL here is local. */
export interface LibraryItem {
  id: string;
  platform: Platform;
  media: ItemMedia;
  canonical_url: string;
  author: string | null;
  author_followers: number | null;
  title: string | null;
  caption: string | null;
  /** The site a pin links out to. */
  source_domain: string | null;
  published_at: string | null;
  width: number | null;
  height: number | null;
  duration_s: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  outlier_score: number | null;
  /** Views ÷ the creator's followers. */
  creator_lift: number | null;
  engagement_rate: number | null;
  /** Followers were unknown, so the lift is measured against a typical account. */
  lift_estimated: boolean;
  /** `/api/library/media/...`: the cached cover or pin; null until it is on disk. */
  thumb_url: string | null;
  /** The full-size image or the downloaded video. */
  media_url: string | null;
  /** The light H.264 copy the feeds play. */
  proxy_url: string | null;
  /** Set when a public fetch of the media was refused or failed: why, and what the operator can do. */
  media_unavailable: { status: string; message: string; checked_at: string | null } | null;
  has_transcript: boolean;
  has_analysis: boolean;
  first_seen_at: string;
  last_seen_at: string;
  saved_in: SavedIn[];
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface Transcript {
  text: string;
  language: string | null;
  segments: TranscriptSegment[];
  created_at: string;
}

/** One beat of "what's happening": what is said, what is shown, and why it is there. */
export interface AnalysisBeat {
  start_s: number;
  end_s: number;
  /** Hook, Problem, Demo, Proof, CTA … */
  label: string;
  spoken: string;
  visual: string;
  purpose: string;
}

/** The teardown of one video: Script & Visual Analysis, and Strengths. */
export interface ItemAnalysis {
  model: string;
  created_at: string;
  summary: string;
  hook: string;
  beats: AnalysisBeat[];
  pacing: string;
  product_integration: string;
  strengths: string[];
}

export type ScrapeState = "running" | "succeeded" | "failed" | "canceled" | "imported";

/** One query run on one platform. A re-scrape of the same query reuses the row. */
export interface LibraryScrape {
  id: string;
  platform: Platform;
  query: string;
  project_key: string | null;
  job_id: string | null;
  state: ScrapeState;
  requested: number;
  /** Items this scrape found (new or already known). */
  found: number;
  estimate_usd: number;
  cost_usd: number | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface LibraryItemsResponse {
  items: LibraryItem[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  next_cursor: string | null;
  total: number;
}

export interface LibraryItemDetail {
  item: LibraryItem;
  transcript: Transcript | null;
  analysis: ItemAnalysis | null;
  scrapes: LibraryScrape[];
}

export interface LibraryScrapesResponse {
  scrapes: LibraryScrape[];
}

/** `POST /api/projects/:key/references` */
export interface ReferenceSaveBody {
  item_id: string;
  board: Board;
}

/** `PATCH /api/projects/:key/references/:refId` */
export interface ReferencePatch {
  board?: Board;
  note?: string | null;
  picked?: boolean;
}

export interface ApiError {
  error: string;
}

// ---------------------------------------------------------------------------
// YouTube: videos to clip, from its official search. Nothing is stored, and no video is fetched.
// ---------------------------------------------------------------------------

export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const YOUTUBE_SORTS = ["views", "relevance", "newest"] as const;
export type YouTubeSort = (typeof YOUTUBE_SORTS)[number];
/** YouTube's own two bands: 4 to 20 minutes, and longer. */
export const YOUTUBE_LENGTHS = ["medium", "long"] as const;
export type YouTubeLength = (typeof YOUTUBE_LENGTHS)[number];

export interface YouTubeQuery {
  q: string;
  sort?: YouTubeSort;
  length?: YouTubeLength | "";
  /** Only videos their owner published under Creative Commons. */
  reusable?: boolean;
}

export interface YouTubeVideo {
  id: string;
  title: string;
  channel: string;
  /** Null when the owner hides them. */
  views: number | null;
  duration_s: number | null;
  published_at: string | null;
  reusable: boolean;
}

// ---------------------------------------------------------------------------
// UGC Formats: real brand posts from ugcformats.com, for ideas. Nothing is stored.
// ---------------------------------------------------------------------------

export type FormatSort = "reach" | "views" | "saves" | "newest";
export const FORMAT_SORTS: readonly FormatSort[] = ["reach", "views", "saves", "newest"];

/** Empty fields are not filtered on. */
export interface FormatQuery {
  q?: string;
  topic?: string;
  hook_type?: string;
  style?: string;
  sort?: FormatSort;
}

export interface FormatPost {
  slug: string;
  brand: string;
  topic: string;
  platform: string;
  hook_type: string;
  style: string;
  creator_handle: string;
  creator_size: string;
  followers: number | null;
  kind: "video" | "carousel";
  duration_s: number | null;
  slides: number | null;
  views: number | null;
  /** Views per follower. */
  reach: number | null;
  published_at: string | null;
  opening_line: string;
  /** Served by Studio, or null when there is none. */
  cover_url: string | null;
  /** The post's page on ugcformats.com. */
  page_url: string;
}

export interface FormatsResponse {
  posts: FormatPost[];
  /** How many posts match; only the first 24 are returned. */
  total: number;
  options: { topics: string[]; hook_types: string[]; styles: string[] };
}

export interface FormatScript {
  slug: string;
  /** The transcript, or a carousel's slide text with `t` null. */
  lines: { t: number | null; text: string }[];
}
