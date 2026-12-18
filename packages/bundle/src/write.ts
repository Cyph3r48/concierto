/**
 * `writeBundle`: copy the named source files into a new bundle folder, hash them, write the
 * manifest and the SRT, then run the importer over the result. A bundle that does not pass is
 * deleted and its issues returned, so the writer cannot leave an invalid bundle behind.
 */
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { detectMedia, HEAD_BYTES } from "./media.ts";
import { validateBundle } from "./validate.ts";
import { type Asset, type AssetKind, type Bundle, type CaptionCue, type CaptionStyle, DEFAULT_LIMITS, type Issue, type Limits, MANIFEST_FILE, type Micros, SCHEMA, type Track } from "./types.ts";

export interface WriteAsset {
  id: string;
  /** Where to read it from on this machine. Never written to the manifest. */
  source: string;
  /** What the file must be; checked against its bytes. */
  kind: AssetKind;
  duration: Micros;
  hasAudio?: boolean;
}

export interface WriteInput {
  projectId: string;
  revision: number;
  producedBy: Bundle["producedBy"];
  canvas: Bundle["canvas"];
  frameRate: Bundle["frameRate"];
  assets: WriteAsset[];
  tracks: Track[];
  /** `srtText` is written as is; the importer checks it against `cues`. */
  captions: { cues: CaptionCue[]; styles: Record<string, CaptionStyle>; srtText: string };
  render: { source: string; duration: Micros; loudnessLufs?: number };
  unsupported?: string[];
}

export type WriteResult = { ok: true; bundle: Bundle; dir: string } | { ok: false; errors: Issue[] };

export const SRT_PATH = "captions/captions.srt";

const failure = (code: Issue["code"], at: string, message: string): WriteResult => ({ ok: false, errors: [{ code, at, message }] });

/** Copy `source` to `<dest>.<ext>`, refusing a link; the extension comes from the bytes. */
function copyIn(source: string, dest: string): { ext: string; kind: AssetKind; container: string; sha256: string } | string {
  const st = lstatSync(source, { throwIfNoEntry: false });
  if (!st) return "source file not found";
  if (!st.isFile()) return "source is not a regular file (links are not followed)";
  const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  const hash = createHash("sha256");
  const head = Buffer.alloc(HEAD_BYTES);
  let headLen = 0;
  try {
    const chunk = Buffer.alloc(1 << 20);
    for (let pos = 0; ; ) {
      const n = readSync(fd, chunk, 0, chunk.length, pos);
      if (n === 0) break;
      if (pos < HEAD_BYTES) headLen += chunk.copy(head, pos, 0, Math.min(n, HEAD_BYTES - pos));
      hash.update(chunk.subarray(0, n));
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
  const found = detectMedia(head.subarray(0, headLen));
  if (!found) return "not a known media file";
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(source, `${dest}.${found.ext}`, constants.COPYFILE_EXCL);
  return { ext: found.ext, kind: found.kind, container: found.container, sha256: hash.digest("hex") };
}

export function writeBundle(destDir: string, input: WriteInput, limits: Limits = DEFAULT_LIMITS): WriteResult {
  if (existsSync(destDir)) return failure("exists", ".", "the destination already exists; a bundle is never overwritten");
  mkdirSync(dirname(destDir), { recursive: true });
  const tmp = `${destDir}.partial-${process.pid}`;
  const done = (result: WriteResult): WriteResult => {
    if (!result.ok) rmSync(tmp, { recursive: true, force: true });
    return result;
  };
  try {
    mkdirSync(tmp);
    const assets: Asset[] = [];
    for (const a of input.assets) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(a.id)) return done(failure("bad_type", `asset ${a.id.slice(0, 40)}`, "asset ids must match [A-Za-z0-9][A-Za-z0-9_-]{0,63}"));
      const copied = copyIn(a.source, join(tmp, "media", a.id));
      if (typeof copied === "string") return done(failure("media_type", `asset ${a.id}`, copied));
      if (copied.kind !== a.kind) return done(failure("media_type", `asset ${a.id}`, `the bytes are ${copied.kind}, not ${a.kind}`));
      assets.push({ id: a.id, path: `media/${a.id}.${copied.ext}`, kind: a.kind, duration: a.duration, ...(a.hasAudio === undefined ? {} : { hasAudio: a.hasAudio }), sha256: copied.sha256 });
    }
    const render = copyIn(input.render.source, join(tmp, "render", "render"));
    if (typeof render === "string") return done(failure("media_type", "render", render));

    mkdirSync(join(tmp, "captions"));
    writeFileSync(join(tmp, SRT_PATH), input.captions.srtText);

    const bundle: Bundle = {
      schema: SCHEMA,
      projectId: input.projectId,
      revision: input.revision,
      producedBy: input.producedBy,
      canvas: input.canvas,
      frameRate: input.frameRate,
      timebase: "us",
      assets,
      tracks: input.tracks,
      captions: { cues: input.captions.cues, styles: input.captions.styles, srt: SRT_PATH },
      render: { path: `render/render.${render.ext}`, duration: input.render.duration, ...(input.render.loudnessLufs === undefined ? {} : { loudnessLufs: input.render.loudnessLufs }), sha256: render.sha256 },
      unsupported: input.unsupported ?? [],
    };
    writeFileSync(join(tmp, MANIFEST_FILE), `${JSON.stringify(bundle, null, 2)}\n`);

    const checked = validateBundle(tmp, limits);
    if (!checked.ok) return done({ ok: false, errors: checked.errors });
    renameSync(tmp, destDir);
    return { ok: true, bundle: checked.bundle, dir: destDir };
  } catch (err) {
    return done(failure("io", ".", `could not write the bundle (${err instanceof Error ? err.name : "error"})`));
  }
}
