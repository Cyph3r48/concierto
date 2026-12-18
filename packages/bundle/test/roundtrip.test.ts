import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reconstruct, validateBundle, writeBundle } from "../src/index.ts";
import { CLIP_LEN, CUES, createFixture, srtOf, validInput } from "./fixture.ts";

const { scratch, freshBundle, cleanup } = createFixture();
afterAll(cleanup);

describe("write, validate, reconstruct", () => {
  test("a written bundle validates with no warnings and carries what was put in", () => {
    const r = validateBundle(freshBundle("rt-valid"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings).toEqual([]);
    expect(r.unsupported).toEqual(["music ducking is baked into the render"]);
    expect(r.bundle.assets.map((a) => [a.id, a.path])).toEqual([["c1", "media/c1.mp4"], ["c2", "media/c2.mp4"], ["music", "media/music.mp3"]]);
    expect(r.bundle.assets.every((a) => /^[0-9a-f]{64}$/.test(a.sha256!))).toBe(true);
  });

  test("the manifest names no absolute path and no source location", () => {
    const text = readFileSync(join(freshBundle("rt-paths"), "manifest.json"), "utf8");
    expect(text).not.toContain(scratch);
    expect(text).not.toMatch(/"\/|:\/\//);
  });

  test("reconstruction keeps track order, trims, caption timing and audio alignment", () => {
    const dir = freshBundle("rt-reconstruct");
    const r = validateBundle(dir);
    if (!r.ok) throw new Error("fixture invalid");
    const edit = reconstruct(r.bundle, r.root);

    expect(edit.tracks.map((t) => [t.id, t.kind, t.layer])).toEqual([["video", "video", 0], ["voice", "audio", 1], ["music", "audio", 2]]);
    const [video, voice, music] = edit.tracks;
    expect(video!.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at, i.end])).toEqual([
      ["c1", 166_667, 3_600_000, 0, CLIP_LEN],
      ["c2", 166_667, 3_600_000, CLIP_LEN, 2 * CLIP_LEN],
    ]);
    // Audio alignment: every voice item is the same slice of the same asset at the same time as its picture.
    expect(voice!.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at])).toEqual(video!.items.map((i) => [i.assetId, i.srcIn, i.srcOut, i.at]));
    expect(voice!.items.every((i) => i.fadeIn === 12_000 && i.fadeOut === 12_000)).toBe(true);
    expect(music!.items[0]).toMatchObject({ gainDb: -8.5, fadeIn: 600_000, fadeOut: 1_600_000, at: 0 });
    expect(edit.captions.cues).toEqual(CUES);
    expect(edit.duration).toBe(2 * CLIP_LEN);
    expect(edit.frameRate).toEqual({ num: 30, den: 1 });
    expect(edit.tracks.flatMap((t) => t.items).every((i) => i.file.startsWith(`${r.root}/media/`))).toBe(true);
  });

  test("the SRT file holds the same cues, to the millisecond", () => {
    const dir = freshBundle("rt-srt");
    expect(readFileSync(join(dir, "captions", "captions.srt"), "utf8")).toBe(srtOf(CUES));
  });

  test("the writer refuses a destination that exists and cleans up after a bad input", () => {
    const input = validInput(join(scratch, "sources"));
    const again = writeBundle(freshBundle("rt-exists"), input);
    expect(again.ok).toBe(false);

    const dest = join(scratch, "bad-write");
    const bad = writeBundle(dest, { ...input, tracks: [{ id: "video", kind: "video", items: [{ id: "x", assetId: "c1", srcIn: 0, srcOut: 9_000_000, at: 0 }] }] });
    expect(bad.ok).toBe(false);
    expect(Bun.spawnSync(["ls", scratch]).stdout.toString()).not.toContain("bad-write");
  });

  test("the writer takes the type from the bytes, not from what the caller says", () => {
    const input = validInput(join(scratch, "sources"));
    input.assets[0]!.kind = "audio";
    const r = writeBundle(join(scratch, "wrong-kind"), input);
    expect(r.ok).toBe(false);
  });
});
