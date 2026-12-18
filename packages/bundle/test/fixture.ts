/**
 * A small valid bundle, built with the real writer from fake media (right magic bytes, no
 * decodable frames: the package never decodes). Hostile variants are made by tampering with a copy.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type WriteInput, writeBundle } from "../src/index.ts";

export const mp4 = (tag: number) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from("isomiso2"), Buffer.alloc(400, tag)]);
export const mp3 = (tag: number) => Buffer.concat([Buffer.from("ID3"), Buffer.alloc(400, tag)]);
export const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);

function stamp(us: number): string {
  const ms = Math.round(us / 1000);
  const p = (n: number, w: number) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3_600_000), 2)}:${p(Math.floor(ms / 60_000) % 60, 2)}:${p(Math.floor(ms / 1000) % 60, 2)},${p(ms % 1000, 3)}`;
}
export const srtOf = (cues: Array<{ start: number; end: number; text: string }>) => cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join("\n");

export const CLIP_LEN = 3_433_333;
export const CUES = [
  { start: 83_000, end: 743_000, text: "Meet Concierto", style: "main" },
  { start: 743_000, end: 2_063_000, text: "the studio that runs", style: "main" },
  { start: 3_516_333, end: 5_000_000, text: "Every clip stays local", style: "main" },
];

export function validInput(sources: string): WriteInput {
  mkdirSync(sources, { recursive: true });
  const files = { c1: join(sources, "c1.mp4"), c2: join(sources, "c2.mp4"), music: join(sources, "music.mp3"), render: join(sources, "final.mp4") };
  writeFileSync(files.c1, mp4(1));
  writeFileSync(files.c2, mp4(2));
  writeFileSync(files.music, mp3(3));
  writeFileSync(files.render, mp4(4));
  const clip = (id: string, assetId: string, at: number) => ({ id, assetId, srcIn: 166_667, srcOut: 3_600_000, at });
  return {
    projectId: "2026-01-01-offline-fixture",
    revision: 1,
    producedBy: "studio",
    canvas: { width: 1080, height: 1920 },
    frameRate: { num: 30, den: 1 },
    assets: [
      { id: "c1", source: files.c1, kind: "video", duration: 4_000_000, hasAudio: true },
      { id: "c2", source: files.c2, kind: "video", duration: 4_000_000, hasAudio: true },
      { id: "music", source: files.music, kind: "audio", duration: 20_000_000 },
    ],
    tracks: [
      { id: "video", kind: "video", items: [clip("v-c1", "c1", 0), clip("v-c2", "c2", CLIP_LEN)] },
      { id: "voice", kind: "audio", items: [{ ...clip("a-c1", "c1", 0), fadeIn: 12_000, fadeOut: 12_000 }, { ...clip("a-c2", "c2", CLIP_LEN), fadeIn: 12_000, fadeOut: 12_000 }] },
      { id: "music", kind: "audio", items: [{ id: "m-1", assetId: "music", srcIn: 0, srcOut: 2 * CLIP_LEN, at: 0, gainDb: -8.5, fadeIn: 600_000, fadeOut: 1_600_000 }] },
    ],
    captions: { cues: CUES, styles: { main: { preset: "tiktok-native", fontPx: 62, yPx: 1410 } }, srtText: srtOf(CUES) },
    render: { source: files.render, duration: 2 * CLIP_LEN, loudnessLufs: -14 },
    unsupported: ["music ducking is baked into the render"],
  };
}

/** One scratch folder and one valid base bundle per test file; each test copies the base to tamper with. */
export function createFixture() {
  const scratch = mkdtempSync(join(tmpdir(), "bundle-test-"));
  let base: string | null = null;
  return {
    scratch,
    cleanup: () => rmSync(scratch, { recursive: true, force: true }),
    freshBundle(name: string): string {
      if (!base) {
        const written = writeBundle(join(scratch, "base"), validInput(join(scratch, "sources")));
        if (!written.ok) throw new Error(`fixture bundle is invalid: ${JSON.stringify(written.errors)}`);
        base = written.dir;
      }
      const copy = join(scratch, `case-${name}`);
      cpSync(base, copy, { recursive: true });
      return copy;
    },
  };
}

export function tamper(dir: string, edit: (manifest: any) => void): void {
  const file = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  edit(manifest);
  writeFileSync(file, JSON.stringify(manifest, null, 2));
}
