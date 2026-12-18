/**
 * Path containment, the part of the importer that decides whether a file may be opened at all.
 *
 * Two layers. `checkRelPath` judges the text of a path from the manifest and accepts only a
 * narrow ASCII form, so absolute paths, `..`, backslashes, percent or Unicode look-alikes of
 * either, and names that only differ by case or normalisation cannot get through. `walkTree`
 * and `openInside` judge the folder on disk: no symlinks anywhere, no hard links, no device
 * files or FIFOs, a cap on entries and bytes, and the file is opened with `O_NOFOLLOW` and
 * checked on the open descriptor so a swap after the check cannot change what is read.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import type { IssueCode, Limits } from "./types.ts";

/** Thrown inside the importer and turned into an `Issue`. */
export class Fail extends Error {
  constructor(
    readonly code: IssueCode,
    message: string,
  ) {
    super(message);
  }
}

const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const MAX_PATH = 200;
const MAX_SEGMENT = 100;

/** Null when `p` is an acceptable bundle-relative path; else the reason it is not. */
export function checkRelPath(p: unknown): { code: "bad_path" | "escape"; reason: string } | null {
  if (typeof p !== "string" || p === "") return { code: "bad_path", reason: "must be a non-empty string" };
  if (p.includes("\0")) return { code: "escape", reason: "contains a NUL byte" };
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.startsWith("~")) return { code: "escape", reason: "is absolute" };
  if (p.includes("\\")) return { code: "escape", reason: "contains a backslash" };
  const segments = p.split("/");
  if (segments.some((s) => s === "..")) return { code: "escape", reason: "contains a '..' segment" };
  if (p.length > MAX_PATH) return { code: "bad_path", reason: `is longer than ${MAX_PATH} characters` };
  for (const s of segments) {
    if (s.length > MAX_SEGMENT) return { code: "bad_path", reason: "has a segment that is too long" };
    if (!SEGMENT.test(s)) return { code: "bad_path", reason: "may use only ASCII letters, digits, '.', '_' and '-' in '/'-separated segments, none starting with '.'" };
    if (s.endsWith(".")) return { code: "bad_path", reason: "has a segment ending in '.'" };
    if (WINDOWS_DEVICE.test(s)) return { code: "bad_path", reason: "has a reserved device name" };
  }
  return null;
}

/**
 * Two paths name the same file on a case-insensitive or normalising filesystem when their
 * keys match. The paths allowed above are ASCII, so lower-casing is the whole fold.
 */
export const foldKey = (p: string) => p.normalize("NFKC").toLowerCase();

/** Every file under `root`, and what is wrong with the tree. Does not follow symlinks. */
export interface Walk {
  /** Bundle-relative paths of regular files. */
  files: Map<string, number>;
  total: number;
  problems: Array<{ code: IssueCode; at: string; message: string }>;
}

export function walkTree(root: string, limits: Pick<Limits, "maxFiles" | "maxTotalBytes">): Walk {
  const walk: Walk = { files: new Map(), total: 0, problems: [] };
  let entries = 0;
  const folded = new Map<string, string>();
  const stack: Array<{ rel: string; depth: number }> = [{ rel: "", depth: 0 }];
  while (stack.length) {
    const { rel, depth } = stack.pop()!;
    let names;
    try {
      names = readdirSync(join(root, rel), { withFileTypes: true });
    } catch (err) {
      walk.problems.push({ code: "unreadable", at: rel || ".", message: `cannot list the folder: ${(err as NodeJS.ErrnoException).code ?? "error"}` });
      continue;
    }
    for (const entry of names) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (++entries > limits.maxFiles) {
        walk.problems.push({ code: "too_many_files", at, message: `more than ${limits.maxFiles} entries in the bundle folder` });
        return walk;
      }
      const key = foldKey(at);
      const clash = folded.get(key);
      if (clash !== undefined) walk.problems.push({ code: "duplicate", at, message: `differs from ${clash} only by case or Unicode form` });
      else folded.set(key, at);
      if (entry.isSymbolicLink()) {
        walk.problems.push({ code: "symlink", at, message: "a symbolic link is not allowed anywhere in a bundle" });
      } else if (entry.isDirectory()) {
        if (depth >= 8) walk.problems.push({ code: "too_many_files", at, message: "folders nest deeper than 8 levels" });
        else stack.push({ rel: at, depth: depth + 1 });
      } else if (entry.isFile()) {
        const st = lstatSync(join(root, at));
        if (st.nlink > 1) walk.problems.push({ code: "hardlink", at, message: `a hard link (link count ${st.nlink}) is not allowed` });
        walk.files.set(at, st.size);
        walk.total += st.size;
        if (walk.total > limits.maxTotalBytes) {
          walk.problems.push({ code: "too_large", at, message: `the bundle holds more than ${limits.maxTotalBytes} bytes` });
          return walk;
        }
      } else {
        walk.problems.push({ code: "special_file", at, message: "a device file, FIFO or socket is not allowed" });
      }
    }
  }
  return walk;
}

export interface OpenFile {
  fd: number;
  size: number;
}

/**
 * Open a bundle file for reading. Every folder on the way and the file itself must be a real
 * folder or regular file (never a link), the real path must stay under the real bundle root,
 * and the open descriptor must be a regular, un-linked file within `maxBytes`. The caller closes `fd`.
 */
export function openInside(root: string, rel: string, maxBytes: number): OpenFile {
  const bad = checkRelPath(rel);
  if (bad) throw new Fail(bad.code, `${rel}: path ${bad.reason}`);
  const realRoot = realpathSync(root);
  let current = realRoot;
  const segments = rel.split("/");
  for (const [i, segment] of segments.entries()) {
    current = join(current, segment);
    let st;
    try {
      st = lstatSync(current);
    } catch {
      throw new Fail("unreadable", `${rel}: file not found`);
    }
    if (st.isSymbolicLink()) throw new Fail("symlink", `${rel}: passes through a symbolic link`);
    const last = i === segments.length - 1;
    if (!last && !st.isDirectory()) throw new Fail("bad_path", `${rel}: a parent is not a folder`);
    if (last && !st.isFile()) throw new Fail("special_file", `${rel}: not a regular file`);
  }
  const real = realpathSync(current);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Fail("escape", `${rel}: resolves outside the bundle folder`);

  let fd: number;
  try {
    fd = openSync(current, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Fail(code === "ELOOP" ? "symlink" : "unreadable", `${rel}: cannot open (${code ?? "error"})`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Fail("special_file", `${rel}: not a regular file`);
    if (st.nlink > 1) throw new Fail("hardlink", `${rel}: a hard link is not allowed`);
    if (st.size > maxBytes) throw new Fail("too_large", `${rel}: ${st.size} bytes is over the ${maxBytes} byte file limit`);
    return { fd, size: st.size };
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}
