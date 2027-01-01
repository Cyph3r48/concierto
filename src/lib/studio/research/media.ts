/**
 * Bringing one library item's media onto disk: the cover at scrape time, the video (and its
 * playback proxy) or the full-size image on demand, or a local file the operator imports.
 * Every function is safe to call twice.
 *
 * A remote fetch that is refused or fails does not throw: the item keeps its link and notes,
 * its media is marked unavailable with an actionable status (`availability.ts`), and the
 * caller sees a row with no media file. `importLocalMedia` is the way forward from there.
 */
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, extname } from "node:path";
import { buildProxy, probeMedia } from "../../studio-media.ts";
import { detectType } from "../net/downloader.ts";
import { availabilityOf, NO_SOURCE } from "./availability.ts";
import { defaultDownloader, type Downloader, downloadImage, downloadVideo, grabFrame } from "./download.ts";
import type { ItemRow, Library } from "./library.ts";

/** Cache one item's cover. Returns true when the item has a cover on disk afterwards. */
export async function cacheThumb(library: Library, id: string, signal?: AbortSignal, dl: Downloader = defaultDownloader): Promise<boolean> {
  const row = library.get(id);
  if (!row) return false;
  if (library.mediaPath(id, "thumb")) return true;
  if (!row.remote_thumb) return false;
  const target = library.fileFor(id, "thumb");
  try {
    const written = await downloadImage(dl, row.platform, row.remote_thumb, target.abs.slice(0, -".jpg".length), signal);
    // Covers are served by name, so whatever the CDN sent is stored under the one `.jpg` name.
    if (written !== target.abs) renameSync(written, target.abs);
    library.setFiles(id, { thumb_file: target.rel });
    return true;
  } catch {
    return false;
  }
}

/** Cache covers for many items, a few at a time. Failures leave a placeholder tile, nothing more. */
export async function cacheThumbs(
  library: Library,
  ids: readonly string[],
  options: { signal?: AbortSignal; concurrency?: number; downloader?: Downloader } = {},
): Promise<number> {
  let next = 0;
  let cached = 0;
  const worker = async () => {
    while (next < ids.length && !options.signal?.aborted) {
      const id = ids[next++]!;
      if (await cacheThumb(library, id, options.signal, options.downloader)) cached++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 8, ids.length) }, worker));
  return cached;
}

/** Probe a video that is now on disk, build its proxy and cover, and record the files. */
async function finishVideo(library: Library, id: string, progress: (fraction: number, label: string) => void): Promise<ItemRow> {
  const media = library.fileFor(id, "media");
  const proxy = library.fileFor(id, "proxy");
  const probe = await probeMedia(media.abs);
  if (!existsSync(proxy.abs)) {
    progress(0.6, "Building the playback proxy");
    await buildProxy(media.abs, proxy.abs);
  }
  const thumb = library.fileFor(id, "thumb");
  if (!existsSync(thumb.abs)) {
    try {
      await grabFrame(proxy.abs, thumb.abs);
    } catch {
      // a video without a cover still plays
    }
  }
  library.setFiles(id, {
    media_file: media.rel,
    proxy_file: proxy.rel,
    ...(existsSync(thumb.abs) ? { thumb_file: thumb.rel } : {}),
    ...(probe.width && probe.height ? { width: probe.width, height: probe.height } : {}),
    ...(probe.duration_s ? { duration_s: Math.round(probe.duration_s * 10) / 10 } : {}),
  });
  progress(1, "Ready");
  return library.get(id)!;
}

/**
 * Make sure the item's own media is local: a video is downloaded, probed and given a proxy
 * and a cover; a pin gets its full-size image. Returns the refreshed row. When the platform
 * refuses or the fetch fails, the row comes back with `media_status` set and no media file.
 */
export async function ensureMedia(
  library: Library,
  id: string,
  options: { progress?: (fraction: number, label: string) => void; downloader?: Downloader; signal?: AbortSignal } = {},
): Promise<ItemRow> {
  const row = library.get(id);
  if (!row) throw new Error(`Item not found: ${id}`);
  const dl = options.downloader ?? defaultDownloader;
  const progress = options.progress ?? (() => {});

  if (row.media === "image") {
    if (library.mediaPath(id, "media")) return row;
    const remote = row.remote_media ?? row.remote_thumb;
    if (!remote) {
      library.markUnavailable(id, NO_SOURCE);
      return library.get(id)!;
    }
    progress(0.2, "Fetching the full-size image");
    const base = library.fileFor(id, "media", ".x").abs.slice(0, -".x".length);
    try {
      const written = await downloadImage(dl, row.platform, remote, base, options.signal);
      library.setFiles(id, { media_file: library.fileFor(id, "media", extname(written)).rel });
    } catch (err) {
      const why = availabilityOf(err);
      if (!why) throw err;
      library.markUnavailable(id, why);
    }
    return library.get(id)!;
  }

  const media = library.fileFor(id, "media");
  if (!library.mediaPath(id, "media") && !existsSync(media.abs)) {
    if (!row.remote_media) {
      library.markUnavailable(id, NO_SOURCE);
      return library.get(id)!;
    }
    progress(0.1, "Downloading the video");
    try {
      await downloadVideo(dl, row.platform, row.remote_media, media.abs, options.signal);
    } catch (err) {
      const why = availabilityOf(err);
      if (!why) throw err;
      library.markUnavailable(id, why);
      return library.get(id)!;
    }
  }
  return finishVideo(library, id, progress);
}

/** The most a local import will take in. */
export const MAX_IMPORT_BYTES = 500 * 1024 * 1024;
/** Footage for Maestro: room for a podcast of a few hours. */
export const MAX_FOOTAGE_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * Put a local file the operator is authorized to use in place of media that could not be
 * fetched. The file is checked by its bytes (not its name), must match the item's kind, and
 * is copied in by an atomic rename; the original is left where it was. Needs no network and no keys.
 */
export async function importLocalMedia(
  library: Library,
  id: string,
  file: string,
  options: { progress?: (fraction: number, label: string) => void } = {},
): Promise<ItemRow> {
  const row = library.get(id);
  if (!row) throw new Error(`Item not found: ${id}`);
  const info = statSync(file, { throwIfNoEntry: false });
  if (!info?.isFile()) throw new Error(`Not a file: ${file}`);
  if (info.size === 0 || info.size > MAX_IMPORT_BYTES) throw new Error(`${file} is empty or larger than ${MAX_IMPORT_BYTES} bytes`);
  const head = new Uint8Array(512);
  const fd = openSync(file, "r");
  let read = 0;
  try {
    read = readSync(fd, head, 0, head.length, 0);
  } finally {
    closeSync(fd);
  }
  const type = detectType(head.subarray(0, read));
  if (!type || type === "playlist") throw new Error(`${file} is not an image or video file`);
  if (type.kind !== row.media) throw new Error(`${file} is ${type.kind}, but this item is a ${row.media}`);

  const target = row.media === "image" ? library.fileFor(id, "media", type.ext) : library.fileFor(id, "media");
  const dir = dirname(target.abs);
  const tmp = `${dir}/.${id.replace(/[^A-Za-z0-9]/g, "_")}.import.${process.pid}`;
  try {
    mkdirSync(dir, { recursive: true });
    copyFileSync(file, tmp);
    renameSync(tmp, target.abs);
  } finally {
    rmSync(tmp, { force: true });
  }
  if (row.media === "image") {
    library.setFiles(id, { media_file: target.rel });
    return library.get(id)!;
  }
  return finishVideo(library, id, options.progress ?? (() => {}));
}
