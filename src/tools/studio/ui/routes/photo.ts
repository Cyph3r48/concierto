/**
 * `POST /api/projects/:key/assets/:assetId/photo`: the owner's own photo of a product or prop, as a new version of it.
 *
 * The body is one image. Its type is read from its bytes. What is kept is a fresh encode without the original's
 * metadata, because phone photos carry GPS and this file is later uploaded to VidLab. The original is not kept.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PHOTO_KINDS } from "../../../../../apps/studio/src/lib/contract.ts";
import { thumbOf } from "../../../../../apps/studio/src/lib/wiring.ts";
import { placeVersion } from "../../../../lib/studio/kinds/image-common.ts";
import { PHOTO_READERS, type PhotoExt } from "../../../../lib/studio/media-tools.ts";
import { detectType } from "../../../../lib/studio/net/downloader.ts";
import type { StudioProject } from "../../../../lib/studio-project.ts";
import { decodeId, HttpError, json, type RouteContext } from "../http.ts";
import { resolveProject } from "../media.ts";
import { detail, editProject } from "./projects.ts";

export const MAX_PHOTO_BYTES = 40 * 1024 * 1024;
const TOO_LARGE = "That photo is larger than 40 MB";

async function readPhoto(req: Request): Promise<Uint8Array> {
  if (Number(req.headers.get("content-length") ?? "0") > MAX_PHOTO_BYTES) throw new HttpError(413, TOO_LARGE);
  if (!req.body) throw new HttpError(400, "Send the photo as the request body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_PHOTO_BYTES) throw new HttpError(413, TOO_LARGE);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function photoAsset(project: StudioProject, assetId: string) {
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) throw new HttpError(404, `Asset not found: ${assetId}`);
  if (!PHOTO_KINDS.includes(asset.kind)) throw new HttpError(400, "Only a product or a prop can use your own photo");
  return asset;
}

export async function importPhotoRoute({ req, app, params }: RouteContext): Promise<Response> {
  const key = decodeId(params.key!, "project key");
  const assetId = decodeId(params.assetId!, "asset id");
  const { projectDir, project: current } = resolveProject(app.projectsDir, key);
  photoAsset(current, assetId);
  const bytes = await readPhoto(req);
  const type = detectType(bytes.subarray(0, 512));
  const ext = type && type !== "playlist" && type.ext in PHOTO_READERS ? (type.ext as PhotoExt) : null;
  if (!ext) throw new HttpError(400, "That file is not a JPEG, PNG or WebP photo. An iPhone HEIC photo has to be saved as JPEG first.");

  mkdirSync(join(projectDir, "assets"), { recursive: true });
  // The original, GPS and all, never enters the project, even if the server dies here.
  const rawDir = mkdtempSync(join(tmpdir(), "concierto-photo-"));
  const tmp = join(rawDir, "original");
  // A PNG or WebP cut-out keeps its transparency.
  const outExt = ext === ".jpg" ? ".jpg" : ".png";
  const clean = join(projectDir, "assets", `.${crypto.randomUUID()}${outExt}`);
  try {
    writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 });
    await app.media.photo(tmp, clean, ext).catch(() => {
      throw new HttpError(400, "That photo could not be read");
    });
    const updated = await editProject(
      app.projectsDir,
      key,
      (project) => {
        const asset = photoAsset(project, assetId);
        const { n, rel } = placeVersion(projectDir, asset, clean, outExt);
        asset.versions.push({ version: n, file: rel, job_id: null, model: null, prompt: null, created_at: new Date().toISOString(), op: "import", parent: null, instruction: null, price_usd: null });
        return rel;
      },
      { type: "asset_photo_imported", detail: { asset_id: assetId } },
    );
    // A failed thumbnail leaves the grid loading the full image.
    await app.media.thumb(join(projectDir, updated.result), join(projectDir, thumbOf(updated.result)!)).catch(() => {});
    return json(detail(updated.projectDir, updated.project), 201);
  } finally {
    rmSync(rawDir, { recursive: true, force: true });
    rmSync(clean, { force: true });
  }
}
