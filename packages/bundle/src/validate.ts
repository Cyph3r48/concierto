/**
 * `validateBundle(dir)`: the editor's importer. Checks a bundle folder end to end and returns a
 * typed result. Bad input never throws; every problem comes back as an `Issue`.
 *
 * Order: the folder tree (links, device files, counts, sizes), then the manifest (schema,
 * times, bounds, ordering), then each named file (containment, magic bytes, checksum), then
 * the SRT against the cues.
 */
import { createHash } from "node:crypto";
import { closeSync, readSync, realpathSync, statSync } from "node:fs";
import { parseManifest } from "./manifest.ts";
import { detectMedia, HEAD_BYTES } from "./media.ts";
import { Fail, openInside, walkTree } from "./paths.ts";
import { type AssetKind, type Bundle, DEFAULT_LIMITS, type ImportResult, type Issue, type Limits, MANIFEST_FILE } from "./types.ts";

const MAX_SRT_BYTES = 8 * 1024 * 1024;

function readAll(fd: number, size: number): Buffer {
  const buf = Buffer.alloc(size);
  let off = 0;
  while (off < size) {
    const n = readSync(fd, buf, off, size - off, off);
    if (n === 0) break;
    off += n;
  }
  return buf.subarray(0, off);
}

function sha256Of(fd: number): string {
  const hash = createHash("sha256");
  const chunk = Buffer.alloc(1 << 20);
  for (let pos = 0; ; ) {
    const n = readSync(fd, chunk, 0, chunk.length, pos);
    if (n === 0) break;
    hash.update(chunk.subarray(0, n));
    pos += n;
  }
  return hash.digest("hex");
}

/** Open, sniff and (when a checksum is given) hash one file the manifest names. */
function inspect(root: string, rel: string, at: string, want: { kind: AssetKind; container?: string }, sha: string | undefined, limits: Limits): Issue[] {
  let file;
  try {
    file = openInside(root, rel, limits.maxFileBytes);
  } catch (err) {
    if (err instanceof Fail) return [{ code: err.code, at, message: err.message }];
    throw err;
  }
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    const n = readSync(file.fd, head, 0, HEAD_BYTES, 0);
    const found = detectMedia(head.subarray(0, n));
    if (!found || found.kind !== want.kind || (want.container && found.container !== want.container)) {
      return [{ code: "media_type", at, message: `${rel}: the bytes are ${found ? `${found.kind} (${found.container})` : "not a known media file"}, the manifest says ${want.container ?? want.kind}` }];
    }
    if (sha !== undefined && sha256Of(file.fd) !== sha) return [{ code: "checksum", at, message: `${rel}: sha256 does not match the manifest` }];
    return [];
  } finally {
    closeSync(file.fd);
  }
}

const SRT_TIME = /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3}) --> (\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/;
const toMicros = (h: string, m: string, s: string, ms: string) => ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1_000_000 + Number(ms) * 1000;

/** The cues of an SRT file as `[start, end, text]`, or null when it is not well formed. */
function parseSrt(text: string): Array<[number, number, string]> | null {
  const out: Array<[number, number, string]> = [];
  const blocks = text.replace(/\r\n/g, "\n").split(/\n{2,}/).filter((b) => b.trim() !== "");
  for (const block of blocks) {
    const lines = block.replace(/\n+$/, "").split("\n");
    const m = SRT_TIME.exec(lines[1] ?? "");
    if (!m || !/^\d+$/.test(lines[0] ?? "")) return null;
    out.push([toMicros(m[1]!, m[2]!, m[3]!, m[4]!), toMicros(m[5]!, m[6]!, m[7]!, m[8]!), lines.slice(2).join("\n")]);
  }
  return out;
}

function checkSrt(root: string, bundle: Bundle, limits: Limits): Issue[] {
  const at = "captions.srt";
  let file;
  try {
    file = openInside(root, bundle.captions.srt, Math.min(limits.maxFileBytes, MAX_SRT_BYTES));
  } catch (err) {
    if (err instanceof Fail) return [{ code: err.code, at, message: err.message }];
    throw err;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(readAll(file.fd, file.size));
  } catch {
    return [{ code: "media_type", at, message: `${bundle.captions.srt}: not UTF-8 text` }];
  } finally {
    closeSync(file.fd);
  }
  if (text.includes("\0")) return [{ code: "media_type", at, message: `${bundle.captions.srt}: not a text file` }];
  const parsed = parseSrt(text);
  if (!parsed) return [{ code: "captions_mismatch", at, message: "the SRT file is not well formed" }];
  const cues = bundle.captions.cues;
  if (parsed.length !== cues.length) return [{ code: "captions_mismatch", at, message: `the SRT has ${parsed.length} cues, the manifest ${cues.length}` }];
  for (const [i, cue] of cues.entries()) {
    const [start, end, body] = parsed[i]!;
    // SRT counts milliseconds, the manifest microseconds: agree to within a millisecond.
    if (Math.abs(start - cue.start) > 1000 || Math.abs(end - cue.end) > 1000 || body !== cue.text) {
      return [{ code: "captions_mismatch", at, message: `cue ${i + 1} differs between the SRT and the manifest` }];
    }
  }
  return [];
}

export function validateBundle(dir: string, limits: Limits = DEFAULT_LIMITS): ImportResult {
  const warnings: Issue[] = [];
  const failWith = (errors: Issue[]): ImportResult => ({ ok: false, errors, warnings });
  try {
    let root: string;
    try {
      root = realpathSync(dir);
      if (!statSync(root).isDirectory()) throw new Error("not a folder");
    } catch {
      return failWith([{ code: "unreadable", at: ".", message: "the bundle is not a readable folder" }]);
    }

    const walk = walkTree(root, limits);
    if (walk.problems.length) return failWith(walk.problems);

    let manifestText: string;
    try {
      const file = openInside(root, MANIFEST_FILE, limits.maxManifestBytes);
      try {
        manifestText = readAll(file.fd, file.size).toString("utf8");
      } finally {
        closeSync(file.fd);
      }
    } catch (err) {
      if (err instanceof Fail) return failWith([{ code: err.code, at: MANIFEST_FILE, message: err.message }]);
      throw err;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(manifestText);
    } catch {
      return failWith([{ code: "bad_json", at: MANIFEST_FILE, message: "manifest.json is not valid JSON" }]);
    }

    const parsed = parseManifest(raw, limits);
    warnings.push(...parsed.warnings);
    if (!parsed.bundle) return failWith(parsed.errors);
    const bundle = parsed.bundle;

    const errors: Issue[] = [];
    for (const [i, a] of bundle.assets.entries()) errors.push(...inspect(root, a.path, `assets[${i}].path`, { kind: a.kind }, a.sha256, limits));
    errors.push(...inspect(root, bundle.render.path, "render.path", { kind: "video", container: "mp4" }, bundle.render.sha256, limits));
    errors.push(...checkSrt(root, bundle, limits));
    if (errors.length) return failWith(errors);

    const named = new Set([MANIFEST_FILE, bundle.captions.srt, bundle.render.path, ...bundle.assets.map((a) => a.path)]);
    for (const file of walk.files.keys()) if (!named.has(file)) warnings.push({ code: "unreferenced_file", at: file, message: "not named by the manifest; ignored" });

    return { ok: true, bundle, root, warnings, unsupported: bundle.unsupported };
  } catch (err) {
    // Whatever slipped past: still a result, never a throw.
    return failWith([{ code: "io", at: ".", message: `could not read the bundle (${err instanceof Error ? err.name : "error"})` }]);
  }
}

/** Same function, the name the product spec uses for the importer. */
export const readBundle = validateBundle;
