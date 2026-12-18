/**
 * Hostile bundles: each case starts from a valid bundle, breaks one thing, and expects the
 * importer to refuse it with a typed error, never to throw and never to read outside the folder.
 * `scripts/mutation-check.ts` breaks the validator on purpose and checks these tests notice.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LIMITS, type ImportResult, type IssueCode, validateBundle } from "../src/index.ts";
import { createFixture, mp4, png, tamper } from "./fixture.ts";

const { scratch, freshBundle, cleanup } = createFixture();
afterAll(cleanup);

function codes(r: ImportResult): IssueCode[] {
  return r.ok ? [] : r.errors.map((e) => e.code);
}
function expectRejected(dir: string, want: IssueCode, limits = DEFAULT_LIMITS): void {
  const r = validateBundle(dir, limits);
  expect(r.ok).toBe(false);
  expect(codes(r)).toContain(want);
}

describe("path containment: the text of a manifest path", () => {
  const escapes: Array<[string, string]> = [
    ["absolute path", "/etc/passwd"],
    ["parent segment", "../outside.mp4"],
    ["parent segment in the middle", "media/../../outside.mp4"],
    ["backslash traversal", "media\\..\\..\\outside.mp4"],
    ["drive letter", "C:/Windows/x.mp4"],
    ["home shortcut", "~/x.mp4"],
    ["NUL byte", "media/c1.mp4\u0000.png"],
  ];
  test.each(escapes)("%s is refused as an escape", (_name, path) => {
    const dir = freshBundle(`esc-${_name.replace(/\W/g, "")}`);
    tamper(dir, (m) => (m.assets[0].path = path));
    expectRejected(dir, "escape");
  });

  const lookalikes: Array<[string, string]> = [
    ["percent-encoded parent", "media/%2e%2e/outside.mp4"],
    ["fullwidth dots and slash", "media/\uff0e\uff0e\uff0foutside.mp4"],
    ["two-dot leader", "media/\u2025/outside.mp4"],
    ["ligature that folds to ASCII", "media/\ufb01le.mp4"],
    ["decomposed accent", "media/e\u0301.mp4"],
    ["leading dot segment", "media/./c1.mp4"],
    ["empty segment", "media//c1.mp4"],
    ["trailing slash", "media/"],
    ["trailing dot (Windows strips it)", "media/c1.mp4."],
    ["reserved device name", "media/aux.mp4"],
    ["space", "media/c 1.mp4"],
    ["hidden file", "media/.c1.mp4"],
  ];
  test.each(lookalikes)("%s is refused", (_name, path) => {
    const dir = freshBundle(`look-${_name.replace(/\W/g, "")}`);
    tamper(dir, (m) => (m.assets[0].path = path));
    expectRejected(dir, "bad_path");
  });

  test("two paths that differ only by case name the same file", () => {
    const dir = freshBundle("case");
    tamper(dir, (m) => {
      m.assets.push({ ...m.assets[0], id: "c1b", path: m.assets[0].path.toUpperCase() });
    });
    expectRejected(dir, "duplicate");
  });

  test("an asset cannot take the manifest's own name, in any case", () => {
    const dir = freshBundle("self");
    tamper(dir, (m) => (m.assets[0].path = "Manifest.JSON"));
    expectRejected(dir, "duplicate");
  });

  test("the render and the SRT paths are held to the same rules", () => {
    const a = freshBundle("render-esc");
    tamper(a, (m) => (m.render.path = "../outside.mp4"));
    expectRejected(a, "escape");
    const b = freshBundle("srt-esc");
    tamper(b, (m) => (m.captions.srt = "/etc/hosts"));
    expectRejected(b, "escape");
  });

  test("a file outside the folder is never reached, even when the path text looks fine", () => {
    const dir = freshBundle("outside");
    writeFileSync(join(scratch, "outside.mp4"), mp4(9));
    tamper(dir, (m) => (m.assets[0].path = "../outside.mp4"));
    const r = validateBundle(dir);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(scratch);
  });
});

describe("path containment: the folder on disk", () => {
  test("a symlink to a file outside is refused", () => {
    const dir = freshBundle("symlink-file");
    const outside = join(scratch, "secret.mp4");
    writeFileSync(outside, mp4(8));
    const media = join(dir, "media", "c1.mp4");
    rmSync(media);
    symlinkSync(outside, media);
    expectRejected(dir, "symlink");
  });

  test("a symlinked folder is refused", () => {
    const dir = freshBundle("symlink-dir");
    const outside = join(scratch, "elsewhere");
    mkdirSync(outside);
    writeFileSync(join(outside, "c1.mp4"), mp4(8));
    rmSync(join(dir, "media"), { recursive: true });
    symlinkSync(outside, join(dir, "media"));
    expectRejected(dir, "symlink");
  });

  test("a symlink pointing inside the bundle is refused too (only real files)", () => {
    const dir = freshBundle("symlink-inside");
    rmSync(join(dir, "media", "c2.mp4"));
    symlinkSync(join(dir, "media", "c1.mp4"), join(dir, "media", "c2.mp4"));
    expectRejected(dir, "symlink");
  });

  test("a symlink the manifest does not name is still refused", () => {
    const dir = freshBundle("symlink-unnamed");
    symlinkSync("/etc/hostname", join(dir, "notes.txt"));
    expectRejected(dir, "symlink");
  });

  test("a hard link to a file outside is refused", () => {
    const dir = freshBundle("hardlink");
    const outside = join(scratch, "hard-source.mp4");
    writeFileSync(outside, mp4(1));
    rmSync(join(dir, "media", "c1.mp4"));
    linkSync(outside, join(dir, "media", "c1.mp4"));
    expectRejected(dir, "hardlink");
  });

  test("a FIFO is refused and does not hang the importer", () => {
    const dir = freshBundle("fifo");
    rmSync(join(dir, "media", "c1.mp4"));
    expect(Bun.spawnSync(["mkfifo", join(dir, "media", "c1.mp4")]).exitCode).toBe(0);
    expectRejected(dir, "special_file");
  });

  test("two files that differ only by case are refused", () => {
    const dir = freshBundle("case-files");
    writeFileSync(join(dir, "media", "C1.MP4"), mp4(1));
    expectRejected(dir, "duplicate");
  });

  test("more entries than the cap is refused before anything is opened", () => {
    const dir = freshBundle("many");
    for (let i = 0; i < 20; i++) writeFileSync(join(dir, `junk-${i}.txt`), "x");
    expectRejected(dir, "too_many_files", { ...DEFAULT_LIMITS, maxFiles: 10 });
  });

  test("the default cap stops a flood of files", () => {
    const dir = freshBundle("flood");
    const flood = join(dir, "flood");
    mkdirSync(flood);
    for (let i = 0; i < DEFAULT_LIMITS.maxFiles + 5; i++) writeFileSync(join(flood, `f${i}`), "");
    expectRejected(dir, "too_many_files");
  });

  test("a bundle over the total size cap is refused", () => {
    const dir = freshBundle("total");
    expectRejected(dir, "too_large", { ...DEFAULT_LIMITS, maxTotalBytes: 500 });
  });

  test("a sparse file larger than the default cap is refused without being read", () => {
    const dir = freshBundle("sparse");
    truncateSync(join(dir, "media", "c1.mp4"), DEFAULT_LIMITS.maxTotalBytes + 1);
    expectRejected(dir, "too_large");
  });

  test("a file over the per-file cap is refused", () => {
    const dir = freshBundle("perfile");
    expectRejected(dir, "too_large", { ...DEFAULT_LIMITS, maxFileBytes: 300 });
  });

  test("an oversized manifest is refused", () => {
    const dir = freshBundle("bigmanifest");
    writeFileSync(join(dir, "manifest.json"), `{"schema":"ugc-bundle/1","pad":"${"x".repeat(5000)}"}`);
    expectRejected(dir, "too_large", { ...DEFAULT_LIMITS, maxManifestBytes: 1000 });
  });
});

describe("media types are decided by the bytes", () => {
  test("a PNG named like a video is refused", () => {
    const dir = freshBundle("png-as-video");
    writeFileSync(join(dir, "media", "c1.mp4"), png());
    tamper(dir, (m) => delete m.assets[0].sha256);
    expectRejected(dir, "media_type");
  });

  test("text named like a video is refused", () => {
    const dir = freshBundle("text-as-video");
    writeFileSync(join(dir, "media", "c2.mp4"), "<html>sign in to continue</html>");
    tamper(dir, (m) => delete m.assets[1].sha256);
    expectRejected(dir, "media_type");
  });

  test("an audio asset whose bytes are a video is refused", () => {
    const dir = freshBundle("video-as-audio");
    writeFileSync(join(dir, "media", "music.mp3"), mp4(5));
    tamper(dir, (m) => delete m.assets[2].sha256);
    expectRejected(dir, "media_type");
  });

  test("a render that is not an MP4 is refused", () => {
    const dir = freshBundle("render-png");
    writeFileSync(join(dir, "render", "render.mp4"), png());
    tamper(dir, (m) => delete m.render.sha256);
    expectRejected(dir, "media_type");
  });

  test("a binary file posing as the SRT is refused", () => {
    const dir = freshBundle("srt-binary");
    writeFileSync(join(dir, "captions", "captions.srt"), Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x80]));
    expectRejected(dir, "media_type");
  });
});

describe("checksums", () => {
  test("a changed byte fails the recorded sha256", () => {
    const dir = freshBundle("checksum");
    const media = join(dir, "media", "c1.mp4");
    const bytes = mp4(1);
    bytes[bytes.length - 1] ^= 0xff;
    writeFileSync(media, bytes);
    expectRejected(dir, "checksum");
  });

  test("a changed render fails its sha256", () => {
    const dir = freshBundle("checksum-render");
    const bytes = mp4(4);
    bytes[100] ^= 0xff;
    writeFileSync(join(dir, "render", "render.mp4"), bytes);
    expectRejected(dir, "checksum");
  });

  test("a missing checksum is allowed (it is optional)", () => {
    const dir = freshBundle("nochecksum");
    tamper(dir, (m) => m.assets.forEach((a: any) => delete a.sha256));
    expect(validateBundle(dir).ok).toBe(true);
  });
});

describe("schema, timebase and times", () => {
  test("a different schema version is refused", () => {
    const dir = freshBundle("schema");
    tamper(dir, (m) => (m.schema = "ugc-bundle/2"));
    expectRejected(dir, "schema_version");
  });

  test("a missing schema is refused", () => {
    const dir = freshBundle("noschema");
    tamper(dir, (m) => delete m.schema);
    expectRejected(dir, "schema_version");
  });

  test("a missing timebase is refused, not guessed", () => {
    const dir = freshBundle("notimebase");
    tamper(dir, (m) => delete m.timebase);
    expectRejected(dir, "timebase");
  });

  test("another timebase is refused", () => {
    const dir = freshBundle("badtimebase");
    tamper(dir, (m) => (m.timebase = "ms"));
    expectRejected(dir, "timebase");
  });

  test.each([
    ["srcIn", (m: any) => (m.tracks[0].items[0].srcIn = 166_667.5)],
    ["at", (m: any) => (m.tracks[0].items[1].at = 3_433_333.25)],
    ["a cue start", (m: any) => (m.captions.cues[0].start = 83_000.5)],
    ["asset duration", (m: any) => (m.assets[0].duration = 4_000_000.1)],
    ["render duration", (m: any) => (m.render.duration = 6_866_666.5)],
    ["fadeIn", (m: any) => (m.tracks[1].items[0].fadeIn = 12_000.5)],
  ])("a fractional %s is refused", (_name, edit) => {
    const dir = freshBundle(`frac-${_name.replace(/\W/g, "")}`);
    tamper(dir, edit);
    expectRejected(dir, "non_integer_time");
  });

  test.each([
    ["a string", "166667", "bad_type"],
    ["a negative", -1, "out_of_range"],
    ["beyond 24 hours", 90_000_000_000, "out_of_range"],
    ["beyond 2^53", 2 ** 53, "out_of_range"],
    ["null", null, "bad_type"],
  ])("a time that is %s is refused", (_name, value, code) => {
    const dir = freshBundle(`time-${_name.replace(/\W/g, "")}`);
    tamper(dir, (m) => (m.tracks[0].items[0].srcIn = value));
    expectRejected(dir, code as IssueCode);
  });

  test("a frame rate must be a rational with positive integer parts", () => {
    for (const [i, rate] of [29.97, { num: 30000, den: 0 }, { num: 30, den: 1.001 }, { num: 1e9, den: 1 }].entries()) {
      const dir = freshBundle(`rate-${i}`);
      tamper(dir, (m) => (m.frameRate = rate));
      expect(validateBundle(dir).ok).toBe(false);
    }
    const ok = freshBundle("rate-ntsc");
    tamper(ok, (m) => (m.frameRate = { num: 30000, den: 1001 }));
    expect(validateBundle(ok).ok).toBe(true);
  });
});

describe("trims, ordering and references", () => {
  test("a trim past the end of its asset is refused", () => {
    const dir = freshBundle("bounds-out");
    tamper(dir, (m) => (m.tracks[0].items[0].srcOut = 4_000_001));
    expectRejected(dir, "bounds");
  });

  test("a trim with srcOut before srcIn is refused", () => {
    const dir = freshBundle("bounds-inverted");
    tamper(dir, (m) => ([m.tracks[0].items[0].srcIn, m.tracks[0].items[0].srcOut] = [3_000_000, 1_000_000]));
    expectRejected(dir, "bounds");
  });

  test("an empty trim is refused", () => {
    const dir = freshBundle("bounds-empty");
    tamper(dir, (m) => (m.tracks[0].items[0].srcOut = m.tracks[0].items[0].srcIn));
    expectRejected(dir, "bounds");
  });

  test("a music trim past its asset is refused", () => {
    const dir = freshBundle("bounds-music");
    tamper(dir, (m) => (m.tracks[2].items[0].srcOut = 20_000_001));
    expectRejected(dir, "bounds");
  });

  test("fades longer than the item are refused", () => {
    const dir = freshBundle("bounds-fade");
    tamper(dir, (m) => (m.tracks[1].items[0].fadeIn = 3_430_000));
    expectRejected(dir, "bounds");
  });

  test("items that overlap on one track are refused", () => {
    const dir = freshBundle("order-overlap");
    tamper(dir, (m) => (m.tracks[0].items[1].at = 1_000_000));
    expectRejected(dir, "order");
  });

  test("items out of order on one track are refused", () => {
    const dir = freshBundle("order-swap");
    tamper(dir, (m) => m.tracks[0].items.reverse());
    expectRejected(dir, "order");
  });

  test("caption cues that overlap are refused", () => {
    const dir = freshBundle("cue-overlap");
    tamper(dir, (m) => (m.captions.cues[1].start = 500_000));
    expectRejected(dir, "order");
  });

  test("a cue that ends after the timeline is refused", () => {
    const dir = freshBundle("cue-late");
    tamper(dir, (m) => (m.captions.cues[2].end = 9_000_000));
    expectRejected(dir, "bounds");
  });

  test("a cue that ends before it starts is refused", () => {
    const dir = freshBundle("cue-inverted");
    tamper(dir, (m) => (m.captions.cues[0].end = 1));
    expectRejected(dir, "bounds");
  });

  test("a duplicate asset id is refused", () => {
    const dir = freshBundle("dup-asset");
    tamper(dir, (m) => (m.assets[1].id = "c1"));
    expectRejected(dir, "duplicate");
  });

  test("a duplicate item id is refused", () => {
    const dir = freshBundle("dup-item");
    tamper(dir, (m) => (m.tracks[0].items[1].id = m.tracks[0].items[0].id));
    expectRejected(dir, "duplicate");
  });

  test("a duplicate track id is refused", () => {
    const dir = freshBundle("dup-track");
    tamper(dir, (m) => (m.tracks[1].id = "video"));
    expectRejected(dir, "duplicate");
  });

  test("an item naming a missing asset is refused", () => {
    const dir = freshBundle("missing-asset");
    tamper(dir, (m) => (m.tracks[0].items[0].assetId = "nope"));
    expectRejected(dir, "unknown_ref");
  });

  test("an audio asset on a video track is refused", () => {
    const dir = freshBundle("kind");
    tamper(dir, (m) => (m.tracks[0].items[0].assetId = "music"));
    expectRejected(dir, "kind_mismatch");
  });

  test("a cue naming a missing style is refused", () => {
    const dir = freshBundle("style");
    tamper(dir, (m) => (m.captions.cues[0].style = "ghost"));
    expectRejected(dir, "unknown_ref");
  });
});

describe("captions agree with their SRT", () => {
  test("a changed cue time in the SRT is refused", () => {
    const dir = freshBundle("srt-time");
    const file = join(dir, "captions", "captions.srt");
    writeFileSync(file, readFileSync(file, "utf8").replace("00:00:00,083", "00:00:00,500"));
    expectRejected(dir, "captions_mismatch");
  });

  test("a missing cue in the SRT is refused", () => {
    const dir = freshBundle("srt-count");
    writeFileSync(join(dir, "captions", "captions.srt"), "1\n00:00:00,083 --> 00:00:00,743\nMeet Concierto\n");
    expectRejected(dir, "captions_mismatch");
  });
});

describe("the importer never throws", () => {
  test.each([
    ["missing folder", () => join(scratch, "does-not-exist")],
    ["a file instead of a folder", () => join(scratch, "sources", "c1.mp4")],
    ["no manifest", () => {
      const d = freshBundle("nomanifest");
      rmSync(join(d, "manifest.json"));
      return d;
    }],
    ["manifest that is not JSON", () => {
      const d = freshBundle("notjson");
      writeFileSync(join(d, "manifest.json"), "{nope");
      return d;
    }],
    ["manifest that is null", () => {
      const d = freshBundle("null");
      writeFileSync(join(d, "manifest.json"), "null");
      return d;
    }],
    ["manifest that is an array", () => {
      const d = freshBundle("array");
      writeFileSync(join(d, "manifest.json"), "[]");
      return d;
    }],
    ["manifest that is a symlink", () => {
      const d = freshBundle("manifest-link");
      rmSync(join(d, "manifest.json"));
      symlinkSync("/etc/hostname", join(d, "manifest.json"));
      return d;
    }],
  ])("%s gives a result", (_name, make) => {
    const r = validateBundle(make());
    expect(r.ok).toBe(false);
    expect(codes(r).length).toBeGreaterThan(0);
  });

  test("a __proto__ key is ignored and pollutes nothing", () => {
    const dir = freshBundle("proto");
    const file = join(dir, "manifest.json");
    const text = readFileSync(file, "utf8").replace("{", '{"__proto__":{"polluted":true},');
    writeFileSync(file, text);
    const r = validateBundle(dir);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.warnings.some((w) => w.code === "unknown_field")).toBe(true);
  });

  test("a track kind this version does not know is reported as unsupported, not fatal", () => {
    const dir = freshBundle("unknown-track");
    tamper(dir, (m) => m.tracks.push({ id: "fx", kind: "effects", items: [] }));
    const r = validateBundle(dir);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.unsupported.some((u) => u.includes("fx"))).toBe(true);
  });
});
