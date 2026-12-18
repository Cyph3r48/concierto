/**
 * What a file is, decided by its first bytes. A name or a declared type is never believed.
 */
import type { AssetKind } from "./types.ts";

export type Container = "mp4" | "mov" | "webm" | "wav" | "mp3" | "aac" | "m4a" | "ogg" | "flac" | "png" | "jpeg" | "webp" | "gif";

export interface Detected {
  kind: AssetKind;
  container: Container;
  ext: string;
}

/** Enough bytes for every check below. */
export const HEAD_BYTES = 64;

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

export function detectMedia(head: Uint8Array): Detected | null {
  const n = head.length;
  if (n >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: "image", container: "jpeg", ext: "jpg" };
  if (n >= 8 && head[0] === 0x89 && ascii(head, 1, 4) === "PNG" && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) {
    return { kind: "image", container: "png", ext: "png" };
  }
  if (n >= 6 && (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a")) return { kind: "image", container: "gif", ext: "gif" };
  if (n >= 12 && ascii(head, 0, 4) === "RIFF") {
    const form = ascii(head, 8, 12);
    if (form === "WEBP") return { kind: "image", container: "webp", ext: "webp" };
    if (form === "WAVE") return { kind: "audio", container: "wav", ext: "wav" };
    return null;
  }
  if (n >= 12 && ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12);
    if (brand === "M4A " || brand === "M4B ") return { kind: "audio", container: "m4a", ext: "m4a" };
    if (brand === "qt  ") return { kind: "video", container: "mov", ext: "mov" };
    // Still-image brands share the box layout: not a video.
    if (["avif", "avis", "heic", "heix", "mif1", "msf1"].includes(brand)) return null;
    return { kind: "video", container: "mp4", ext: "mp4" };
  }
  if (n >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return { kind: "video", container: "webm", ext: "webm" };
  if (n >= 4 && ascii(head, 0, 4) === "OggS") return { kind: "audio", container: "ogg", ext: "ogg" };
  if (n >= 4 && ascii(head, 0, 4) === "fLaC") return { kind: "audio", container: "flac", ext: "flac" };
  if (n >= 3 && ascii(head, 0, 3) === "ID3") return { kind: "audio", container: "mp3", ext: "mp3" };
  if (n >= 3 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0) {
    if ((head[1]! & 0xf6) === 0xf0) return { kind: "audio", container: "aac", ext: "aac" }; // ADTS
    const layerOk = (head[1]! & 0x06) !== 0;
    const versionOk = (head[1]! & 0x18) !== 0x08;
    const bitrateOk = (head[2]! >> 4) !== 0x0f;
    if (layerOk && versionOk && bitrateOk) return { kind: "audio", container: "mp3", ext: "mp3" };
  }
  return null;
}
