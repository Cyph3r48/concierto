/**
 * `importManifest` takes `local_file` and `proxy_file` from a manifest someone else made. A
 * path that leaves the folder, however it is spelled or linked, must not be copied into the library.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMORY_DB, openStudioDb } from "../db.ts";
import { createLibrary, type Library } from "./library.ts";

const mp4 = (tag: number) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(4), Buffer.from("isomiso2"), Buffer.alloc(300, tag)]);
const SECRET = Buffer.concat([mp4(66), Buffer.from("OUTSIDE-SECRET")]);

let root: string;
let library: Library;
let report: Awaited<ReturnType<Library["importManifest"]>>;

const ids = { good: "7700000000000000001", dotdot: "7700000000000000002", abs: "7700000000000000003", link: "7700000000000000004", proxy: "7700000000000000005", dir: "7700000000000000006", backslash: "7700000000000000007" };
const entry = (id: string, extra: Record<string, unknown>) => ({ platform: "tiktok", canonical_url: `https://www.tiktok.com/@someone/video/${id}`, author: "@someone", caption: id, ...extra });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "import-manifest-"));
  const folder = join(root, "scout");
  mkdirSync(join(folder, "videos"), { recursive: true });
  mkdirSync(join(folder, "subdir"));
  writeFileSync(join(folder, "videos", "good.mp4"), mp4(1));
  writeFileSync(join(root, "outside.mp4"), SECRET);
  symlinkSync(join(root, "outside.mp4"), join(folder, "videos", "link.mp4"));
  writeFileSync(
    join(folder, "manifest.json"),
    JSON.stringify({
      query: "fixture",
      items: [
        entry(ids.good, { local_file: "videos/good.mp4" }),
        entry(ids.dotdot, { local_file: "../outside.mp4" }),
        entry(ids.abs, { local_file: join(root, "outside.mp4") }),
        entry(ids.link, { local_file: "videos/link.mp4" }),
        entry(ids.proxy, { proxy_file: "../outside.mp4" }),
        entry(ids.dir, { local_file: "subdir" }),
        entry(ids.backslash, { local_file: "..\\outside.mp4" }),
      ],
    }),
  );
  library = createLibrary(openStudioDb(MEMORY_DB), { mediaDir: join(root, "library") });
  report = await library.importManifest(folder);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("importManifest local_file containment", () => {
  test("a file inside the folder is imported", () => {
    expect(library.get(`tiktok:${ids.good}`)?.media_file).not.toBeNull();
    expect(report.refused).not.toContain(`tiktok:${ids.good}`);
  });

  test.each(["dotdot", "abs", "link", "proxy", "dir", "backslash"] as const)("%s: nothing is imported and the item is reported", (name) => {
    const row = library.get(`tiktok:${ids[name]}`);
    expect(row?.media_file ?? null).toBeNull();
    expect(row?.proxy_file ?? null).toBeNull();
    expect(report.refused.some((r) => r.startsWith(`tiktok:${ids[name]}`))).toBe(true);
  });

  test("the library holds no copy or link of the outside file", () => {
    const all = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : [join(d, e.name)])) : []);
    for (const f of all(join(root, "library"))) expect(readFileSync(f).includes("OUTSIDE-SECRET")).toBe(false);
  });

  test("the items themselves are still in the library, with their link and caption", () => {
    expect(report.items).toBe(7);
    expect(library.get(`tiktok:${ids.dotdot}`)?.caption).toBe(ids.dotdot);
  });
});
