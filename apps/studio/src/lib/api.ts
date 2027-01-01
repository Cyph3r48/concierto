import type {
  AssetCreateBody,
  AssetPatch,
  Caps,
  CatalogResponse,
  Costs,
  EditJobBody,
  EditPatch,
  FormatQuery,
  FormatScript,
  FormatsResponse,
  Job,
  JobKindInfo,
  JobSpecBody,
  JobState,
  JobsResponse,
  LibraryItem,
  LibraryItemDetail,
  LibraryItemsResponse,
  LibraryScrapesResponse,
  LibrarySort,
  ModelKind,
  MontageState,
  MusicPatch,
  Platform,
  ProjectDetail,
  ProjectPatch,
  ProjectsResponse,
  Quote,
  ReferencePatch,
  ReferenceSaveBody,
  MaestroLLMStatus,
  LLMModelLists,
  LLMSettings,
  LLMTestReport,
  SceneHistory,
  SequencePatch,
  ProviderKeyId,
  YouTubeQuery,
  YouTubeVideo,
  ProviderKeysStatus,
  SpeechStatus,
  TakePatch,
  VoicePatch,
  VoicesResponse,
} from "./contract.ts";

/** One page of a research feed. Empty and null fields are left out of the query. */
export interface FeedQuery {
  platform: Platform;
  scrape?: string | null;
  q?: string | null;
  sort?: LibrarySort | null;
  min_lift?: number | null;
  min_views?: number | null;
  max_s?: number | null;
  cursor?: string | null;
  limit?: number | null;
}

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The parsed error body: a 409 from `POST /api/jobs` carries the `quote` to confirm. */
    readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, cache: "no-store", credentials: "same-origin" });
  } catch {
    throw new ApiFailure(0, "Studio server is offline. Is `bun run start` running?");
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON (e.g. a proxy error page)
  }
  if (!res.ok) {
    const msg =
      body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : res.statusText;
    throw new ApiFailure(
      res.status,
      msg || `Request failed (${res.status})`,
      body && typeof body === "object" ? (body as Record<string, unknown>) : null,
    );
  }
  return body as T;
}

const seg = encodeURIComponent;

function send<T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

function query(params: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  return q.size ? `?${q}` : "";
}

export const api = {
  projects: () => request<ProjectsResponse>("/api/projects"),
  createProject: (body: { slug: string; title?: string; format?: "ugc-ads" | "fiction-showcase"; aspect_ratio?: "9:16" | "16:9" | "1:1" | "4:5" }) =>
    send<ProjectDetail>("POST", "/api/projects", body),
  project: (key: string) => request<ProjectDetail>(`/api/projects/${seg(key)}`),
  /** The Script step's save. Rejects with status 409 when the project changed since `if_updated_at`. */
  patchProject: (key: string, body: ProjectPatch) => send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}`, body),
  createAsset: (key: string, body: AssetCreateBody) => send<ProjectDetail>("POST", `/api/projects/${seg(key)}/assets`, body),
  patchSequence: (key: string, seqId: string, body: SequencePatch) => send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}/sequences/${seg(seqId)}`, body),
  patchAsset: (key: string, assetId: string, body: AssetPatch) =>
    send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}/assets/${seg(assetId)}`, body),
  patchTake: (key: string, seqId: string, takeId: string, body: TakePatch) =>
    send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}/sequences/${seg(seqId)}/takes/${seg(takeId)}`, body),

  jobs: (filter: { project?: string | null; kind?: string | null; state?: JobState | null } = {}) =>
    request<JobsResponse>(`/api/jobs${query({ project: filter.project, kind: filter.kind, state: filter.state })}`),
  job: (id: string) => request<{ job: Job }>(`/api/jobs/${seg(id)}`),
  jobKinds: () => request<{ kinds: JobKindInfo[] }>("/api/jobs/kinds"),
  quoteJob: (spec: JobSpecBody) => send<Quote>("POST", "/api/jobs/quote", spec),
  /** Rejects with an ApiFailure (status 409, `body.quote`) when the budget needs confirmation. */
  enqueueJob: (spec: JobSpecBody) => send<{ job: Job }>("POST", "/api/jobs", spec),
  cancelJob: (id: string) => send<{ job: Job }>("POST", `/api/jobs/${seg(id)}/cancel`),
  retryJob: (id: string) => send<{ job: Job }>("POST", `/api/jobs/${seg(id)}/retry`),

  libraryItems: (feed: FeedQuery) => request<LibraryItemsResponse>(`/api/library/items${query({ ...feed })}`),
  libraryItem: (id: string) => request<LibraryItemDetail>(`/api/library/items/${seg(id)}`),
  /** Put a local file in place of media that could not be fetched. The bytes go to this server only. */
  importMedia: (id: string, file: File) =>
    request<{ item: LibraryItem }>(`/api/library/items/${seg(id)}/media`, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file }),
  /** The owner's own photo of a product or prop, as a new version. The server keeps a copy without its metadata. */
  importPhoto: (key: string, assetId: string, file: File) =>
    request<ProjectDetail>(`/api/projects/${seg(key)}/assets/${seg(assetId)}/photo`, { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file }),
  youtube: ({ reusable, ...search }: YouTubeQuery, signal?: AbortSignal) => request<{ videos: YouTubeVideo[] }>(`/api/youtube${query({ ...search, reusable: reusable ? "1" : undefined })}`, { signal }),
  formats: (search: FormatQuery, signal?: AbortSignal) => request<FormatsResponse>(`/api/formats${query({ ...search })}`, { signal }),
  formatScript: (slug: string) => request<FormatScript>(`/api/formats/${seg(slug)}/script`),
  libraryScrapes: (project: string | null, platform: Platform) => request<LibraryScrapesResponse>(`/api/library/scrapes${query({ project, platform })}`),
  saveReference: (key: string, body: ReferenceSaveBody) => send<ProjectDetail>("POST", `/api/projects/${seg(key)}/references`, body),
  patchReference: (key: string, refId: string, body: ReferencePatch) => send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}/references/${seg(refId)}`, body),
  removeReference: (key: string, refId: string) => send<ProjectDetail>("DELETE", `/api/projects/${seg(key)}/references/${seg(refId)}`),

  /** `balance` asks the server to read the provider balance now instead of showing the last one. */
  costs: (project: string | null, balance = false) => request<Costs>(`/api/costs${query({ project, balance: balance ? 1 : null })}`),
  models: (kind: ModelKind) => request<CatalogResponse>(`/api/catalog/models${query({ kind })}`),
  /** The montage build as it stands: stages, the converted voice, the timeline, the log. */
  montage: (key: string) => request<MontageState>(`/api/projects/${seg(key)}/montage`),
  patchVoice: (key: string, body: VoicePatch) => send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}/voice`, body),
  patchMusic: (key: string, body: MusicPatch) => send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}/music`, body),
  patchEdit: (key: string, body: EditPatch) => send<ProjectDetail>("PATCH", `/api/projects/${seg(key)}/edit`, body),
  /** Show a project file in Finder. Rejects with status 501 where there is no Finder. */
  reveal: (key: string, file: string) => send<{ ok: true; file: string; abs: string }>("POST", `/api/projects/${seg(key)}/reveal`, { file }),
  /** The ElevenLabs voices. Always answers; `problem` says why the list is empty. */
  voices: () => request<VoicesResponse>("/api/catalog/voices"),
  /** Montage → Maestro: export the bundle and queue an edit-run on it. */
  sendToMaestro: (key: string, body: EditJobBody) => send<{ job: Job; revision: number; bundle: string }>("POST", `/api/projects/${seg(key)}/maestro`, body),
  /** Hand a video to Maestro for a standalone edit; the bytes go to this server only. Returns the id an edit-run names. */
  importFootage: (file: File) => request<{ footage: string; bytes: number }>("/api/maestro/footage", { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file }),
  /** Which provider and model each agent of a live edit would use, whether each is ready, and how the edit is charged. */
  maestroLLM: () => request<MaestroLLMStatus>("/api/maestro/llm"),

  /** Is speech recognition downloaded, so an edit of footage can be transcribed offline? Reads the caches only. */
  speechStatus: () => request<SpeechStatus>("/api/settings/speech"),
  providerKeys: () => request<ProviderKeysStatus>("/api/settings/providers"),
  /** Write-only, like the model keys: a string saves, `null` removes. */
  saveProviderKeys: (body: Partial<Record<ProviderKeyId, string | null>>) => send<ProviderKeysStatus>("PUT", "/api/settings/providers", body),
  llmSettings: () => request<LLMSettings>("/api/settings/llm"),
  /** Keys are write-only: pass one to save it, `null` to remove it. The answer never carries a key. */
  saveLLMSettings: (body: Record<string, unknown>) => send<LLMSettings>("PUT", "/api/settings/llm", body),
  /** Every provider's models at once, so one picker can offer them all. */
  llmModels: () => request<LLMModelLists>("/api/settings/llm/models"),
  /** Every provider the agents use, checked once; with `call` also one tiny message to each. */
  testLLM: (call: boolean) => send<LLMTestReport>("POST", "/api/settings/llm/test", { call }),
  /** Every scene event of an edit job so far, for a page opened mid-run. */
  scene: (jobId: string) => request<SceneHistory>(`/api/maestro/jobs/${seg(jobId)}/scene`),
  setCaps: (caps: Partial<Caps>) => send<{ caps: Caps }>("PUT", "/api/costs/caps", caps),
};

export function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
