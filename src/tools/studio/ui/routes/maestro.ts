/**
 * Maestro routes: send a project's Montage to the editor, import footage for a standalone
 * edit, replay a job's scene events, and stream its result render.
 *
 * The edit itself is a job (`edit-run` through `POST /api/jobs`, or `POST /api/projects/:key/maestro`
 * for a project, which exports the bundle first). Nothing here runs the editor.
 */
import { closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { extname, join } from "node:path";
import { type EditJobBody, type EditRunResult, JOB_KIND_EDIT_RUN, type MaestroLLMStatus, type SceneHistory, STYLE_PACKS, type StylePackId } from "../../../../../apps/studio/src/lib/contract.ts";
import { detectMedia, HEAD_BYTES } from "../../../../../packages/bundle/src/media.ts";
import { checkAll, notReady } from "../../../../../packages/editor/src/llm.ts";
import { billingForConfig, LLM_ROLES, parseLLMConfig, PROVIDER_TABLE } from "../../../../../packages/editor/src/llm-config.ts";
import { eventsFile, FOOTAGE_ID_RE, footageFile, jobFolder, readEvents } from "../../../../lib/studio/kinds/edit-run.ts";
import { JobError, JobFailure } from "../../../../lib/studio/jobs.ts";
import { ExportRefusal, exportBundle } from "../../../../lib/studio/montage/export-bundle.ts";
import { MAX_FOOTAGE_BYTES } from "../../../../lib/studio/research/media.ts";
import { assertInsideDir, probeMedia } from "../../../../lib/studio-media.ts";
import { decodeId, fail, HttpError, json, readJsonBody, type RouteContext } from "../http.ts";
import { MEDIA_TYPES, resolveProject, streamFile } from "../media.ts";

const JOB_ID_RE = /^j_[0-9a-f]{12}$/;
const DEFAULT_BRIEF = "Tighten this UGC ad: keep the hook in the first second, cut dead air, caption it for sound-off viewing.";

/** `POST /api/projects/:key/maestro`: export the Montage as a bundle and queue an edit-run on it. */
export async function sendToMaestroRoute({ req, app, params }: RouteContext): Promise<Response> {
  const key = decodeId(params.key!, "project key");
  resolveProject(app.projectsDir, key);
  const body = await readJsonBody(req);
  // An empty body is fine: every field has a default.
  const extra = Object.keys(body).filter((k) => !["brief", "pack", "simulate", "approved_usd"].includes(k));
  if (extra.length) throw new HttpError(400, `Unknown field(s): ${extra.join(", ")}`);
  const spec = body as Partial<EditJobBody>;
  if (spec.brief !== undefined && typeof spec.brief !== "string") throw new HttpError(400, "brief must be text");
  if (spec.pack !== undefined && !(STYLE_PACKS as readonly unknown[]).includes(spec.pack)) throw new HttpError(400, `pack must be one of: ${STYLE_PACKS.join(", ")}`);
  const brief = spec.brief?.trim() || DEFAULT_BRIEF;
  const pack: StylePackId = spec.pack ?? "ugc-vertical";

  // Check the input before it costs an export: a bad brief or a missing approval must not leave a bundle behind.
  const input: Record<string, unknown> = { brief, pack, ...(spec.simulate === undefined ? {} : { simulate: spec.simulate }), ...(spec.approved_usd === undefined ? {} : { approved_usd: spec.approved_usd }), bundle: "export/bundle-r1" };
  try {
    await app.runner.quote({ kind: JOB_KIND_EDIT_RUN, project_key: key, input });
  } catch (err) {
    if (err instanceof JobError) throw new HttpError(err.status, err.message, { code: err.code });
    throw err;
  }

  let exported: Awaited<ReturnType<typeof exportBundle>>;
  try {
    exported = await exportBundle(key, { projectsDir: app.projectsDir });
  } catch (err) {
    if (err instanceof ExportRefusal) throw new HttpError(409, err.message);
    throw err;
  }
  try {
    const job = await app.runner.enqueue({ kind: JOB_KIND_EDIT_RUN, project_key: key, input: { ...input, bundle: exported.relativeDir } });
    return json({ job, revision: exported.bundle.revision, bundle: exported.relativeDir }, 202);
  } catch (err) {
    if (err instanceof JobError) throw new HttpError(err.status, err.message, { code: err.code });
    throw err;
  }
}

/** `POST /api/maestro/footage`: the body is one video file. Returns the id a standalone edit-run names. */
export async function importFootageRoute({ req, app }: RouteContext): Promise<Response> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_FOOTAGE_BYTES) throw new HttpError(413, "That file is larger than the 4 GB footage limit");
  if (!req.body) throw new HttpError(400, "Send the video as the request body");

  const root = join(app.editsDir, "footage");
  const incoming = join(root, ".incoming");
  mkdirSync(incoming, { recursive: true });
  const tmp = join(incoming, `${crypto.randomUUID()}.upload`);
  const fd = openSync(tmp, "wx", 0o600);
  let size = 0;
  try {
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_FOOTAGE_BYTES) throw new HttpError(413, "That file is larger than the 4 GB footage limit");
      writeSync(fd, chunk);
    }
    closeSync(fd);
    if (size === 0) throw new HttpError(400, "That file is empty");
    const head = Buffer.alloc(Math.min(HEAD_BYTES, size));
    const rfd = openSync(tmp, "r");
    try {
      readSync(rfd, head, 0, head.length, 0);
    } finally {
      closeSync(rfd);
    }
    const found = detectMedia(head);
    if (!found || found.kind !== "video") throw new HttpError(400, "That file is not a video Maestro can edit (mp4, mov or webm)");
    try {
      const probe = await probeMedia(tmp);
      if (!probe.video_codec || !(probe.duration_s > 0)) throw new Error("no video stream");
    } catch {
      throw new HttpError(400, "That file could not be read as a video");
    }
    const id = `f_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    mkdirSync(join(root, id), { recursive: true });
    renameSync(tmp, join(root, id, `footage.${found.ext}`));
    return json({ footage: id, bytes: size }, 201);
  } finally {
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
    rmSync(tmp, { force: true });
  }
}

/** `GET|HEAD /api/maestro/footage/:id`: an imported video, range-streamed, so the moments found in it can be watched. */
export function footageRoute({ req, app, params }: RouteContext): Response {
  const id = decodeId(params.id!, "footage id");
  if (!FOOTAGE_ID_RE.test(id)) throw new HttpError(400, "Invalid footage id");
  try {
    const file = footageFile(app.editsDir, id);
    return streamFile(req, file, MEDIA_TYPES[extname(file)] ?? "application/octet-stream", "private, max-age=3600");
  } catch (err) {
    if (err instanceof JobFailure) return fail(404, err.message);
    throw err;
  }
}

function editJob(app: RouteContext["app"], rawId: string) {
  const id = decodeId(rawId, "job id");
  if (!JOB_ID_RE.test(id)) throw new HttpError(400, "Invalid job id");
  const job = app.runner.get(id);
  if (!job || job.kind !== JOB_KIND_EDIT_RUN) throw new HttpError(404, `Edit job not found: ${id}`);
  return job;
}

/** `GET /api/maestro/llm`: the provider and model each agent of a live edit would use (the environment, else the saved Settings), whether each is ready, and how the edit is charged. Never calls a model; never returns a key. */
export async function llmStatusRoute({ app }: RouteContext): Promise<Response> {
  let config: ReturnType<typeof parseLLMConfig>;
  try {
    config = parseLLMConfig(app.settings.llmEnv());
  } catch (err) {
    return json({ ok: false, detail: err instanceof Error ? err.message : String(err), billing: "per-call", billing_label: "", agents: [], providers: [] } satisfies MaestroLLMStatus);
  }
  const { billing, label } = billingForConfig(config);
  const { byProvider, roles } = await checkAll(config);
  const providers = Object.values(byProvider).map(({ provider, ok, detail }) => ({ provider, label: PROVIDER_TABLE[provider].label, ok, detail }));
  const problem = notReady(providers);
  return json({
    ok: problem === null,
    detail: problem ?? "Every agent's model is ready",
    billing,
    billing_label: label,
    agents: LLM_ROLES.map((r) => ({ role: r, provider: roles[r].provider, label: PROVIDER_TABLE[roles[r].provider].label, model: roles[r].model, ok: roles[r].ok, detail: roles[r].detail })),
    providers,
  } satisfies MaestroLLMStatus);
}

/** `GET /api/maestro/jobs/:id/scene`: the events so far, so a page opened mid-run can catch up before the live ones. */
export function sceneHistoryRoute({ app, params }: RouteContext): Response {
  const job = editJob(app, params.id!);
  const { events, lines } = readEvents(eventsFile(app.editsDir, job.id));
  const body: SceneHistory = { events, next: lines };
  return json(body);
}

/** `GET|HEAD /api/maestro/jobs/:id/render`: the finished edit, range-streamed. */
export function editRenderRoute({ req, app, params }: RouteContext): Response {
  const job = editJob(app, params.id!);
  const render = (job.result as Partial<EditRunResult> | null)?.render;
  if (job.state !== "succeeded" || typeof render !== "string") return fail(404, "This edit has no render yet");
  let abs: string;
  try {
    abs = assertInsideDir(jobFolder(app.editsDir, job.id), render);
  } catch {
    return fail(403, "Path escapes the edit");
  }
  if (extname(abs).toLowerCase() !== ".mp4" || !existsSync(abs) || !statSync(abs).isFile()) return fail(404, "Render not found");
  return streamFile(req, abs, "video/mp4", "no-cache");
}
