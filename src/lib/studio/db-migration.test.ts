/**
 * Migrating a copy of existing data: a database at the audited baseline schema (version 3),
 * with rows in every table, is copied and opened with the current code. The rows, the links
 * between them and the files they point at must survive; the original file must not change.
 */
import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioProject, readProject } from "../studio-project.ts";
import { openStudioDb, STUDIO_DB_VERSION } from "./db.ts";
import { BASELINE_MIGRATIONS } from "./db-baseline.fixture.ts";
import { createLibrary } from "./research/library.ts";

const root = mkdtempSync(join(tmpdir(), "db-migration-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TABLES = ["jobs", "ledger", "kv", "items", "scrapes", "scrape_items", "uploads"] as const;
const ITEM_COLUMNS_AT_BASELINE = "id, platform, media, canonical_url, author, caption, duration_s, views, remote_media, thumb_file, media_file, proxy_file, transcript, first_seen_at";

function buildBaseline(file: string, libraryDir: string): void {
  mkdirSync(join(libraryDir, "tiktok"), { recursive: true });
  for (const name of ["7700000000000000001.mp4", "7700000000000000001.proxy.mp4", "7700000000000000001.jpg"]) writeFileSync(join(libraryDir, "tiktok", name), `bytes of ${name}`);

  const db = new Database(file, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  BASELINE_MIGRATIONS.forEach((sql, i) => {
    db.exec(sql);
    db.exec(`PRAGMA user_version = ${i + 1}`);
  });
  const now = "2026-01-02T03:04:05.000Z";
  db.query("INSERT INTO items (id, platform, media, canonical_url, author, caption, duration_s, views, remote_media, thumb_file, media_file, proxy_file, transcript, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("tiktok:7700000000000000001", "tiktok", "video", "https://www.tiktok.com/@a/video/7700000000000000001", "@a", "on disk", 12.5, 1234, null, "tiktok/7700000000000000001.jpg", "tiktok/7700000000000000001.mp4", "tiktok/7700000000000000001.proxy.mp4", "hello there", now, now);
  db.query("INSERT INTO items (id, platform, media, canonical_url, caption, remote_media, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?)")
    .run("tiktok:7700000000000000002", "tiktok", "video", "https://www.tiktok.com/@b/video/7700000000000000002", "link only", "https://v16.tiktokcdn.com/x.mp4", now, now);
  db.query("INSERT INTO scrapes (id, platform, query, project_key, state, requested, created_at) VALUES (?,?,?,?,?,?,?)").run("scr_1", "tiktok", "hooks", "2026-01-01-demo", "succeeded", 2, now);
  db.query("INSERT INTO scrape_items (scrape_id, item_id, rank) VALUES (?,?,?)").run("scr_1", "tiktok:7700000000000000001", 1);
  db.query("INSERT INTO scrape_items (scrape_id, item_id, rank) VALUES (?,?,?)").run("scr_1", "tiktok:7700000000000000002", 2);
  db.query("INSERT INTO jobs (id, kind, project_key, step, state, input_json, result_json, provider, idem_key, attempts, estimate_usd, cost_usd, created_at, finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("job_1", "image.generate", "2026-01-01-demo", "images", "succeeded", '{"prompt":"a mug"}', '{"files":["assets/mug-v1.png"]}', "vidlab", "idem-1", 1, 0.2, 0.18, now, now);
  db.query("INSERT INTO ledger (ts, provider, project_key, step, job_id, kind, usd, note) VALUES (?,?,?,?,?,?,?,?)").run(now, "vidlab", "2026-01-01-demo", "images", "job_1", "actual", 0.18, "image");
  db.query("INSERT INTO kv (key, value) VALUES (?, ?)").run("caps", '{"daily_usd":5}');
  db.query("INSERT INTO uploads (sha256, provider, url, mime, kind, bytes, file_name, uploaded_at) VALUES (?,?,?,?,?,?,?,?)").run("ab".repeat(32), "vidlab", "https://example.invalid/u", "image/png", "image", 99, "mug.png", now);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

function dump(db: Database): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const t of TABLES) out[t] = db.query(t === "items" ? `SELECT ${ITEM_COLUMNS_AT_BASELINE} FROM items ORDER BY id` : `SELECT * FROM ${t} ORDER BY 1, 2`).all();
  return out;
}

describe("migrating a copy of a baseline database", () => {
  const libraryDir = join(root, "library");
  const original = join(root, "baseline.db");
  buildBaseline(original, libraryDir);
  const copy = join(root, "copy.db");
  copyFileSync(original, copy);

  const before = (() => {
    const db = new Database(original, { readonly: true });
    const d = { version: (db.query("PRAGMA user_version").get() as { user_version: number }).user_version, rows: dump(db) };
    db.close();
    return d;
  })();

  test("the fixture really is at the baseline schema, with rows in every table", () => {
    expect(before.version).toBe(3);
    expect(STUDIO_DB_VERSION).toBeGreaterThan(3);
    for (const t of TABLES) expect(before.rows[t]!.length).toBeGreaterThan(0);
  });

  test("every row survives unchanged and the schema moves forward", () => {
    const db = openStudioDb(copy);
    try {
      expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(STUDIO_DB_VERSION);
      expect(dump(db)).toEqual(before.rows);
      const added = db.query("SELECT media_status, media_note, media_checked_at FROM items ORDER BY id").all();
      expect(added).toEqual([{ media_status: null, media_note: null, media_checked_at: null }, { media_status: null, media_note: null, media_checked_at: null }]);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.query("SELECT COUNT(*) AS n FROM scrape_items si JOIN items i ON i.id = si.item_id JOIN scrapes s ON s.id = si.scrape_id").get()).toEqual({ n: 2 });
    } finally {
      db.close();
    }
  });

  test("references to files on disk still resolve through the library", () => {
    const db = openStudioDb(copy);
    try {
      const library = createLibrary(db, { mediaDir: libraryDir });
      const id = "tiktok:7700000000000000001";
      expect(library.mediaPath(id, "media")).toBe(join(libraryDir, "tiktok", "7700000000000000001.mp4"));
      expect(library.mediaPath(id, "proxy")).toBe(join(libraryDir, "tiktok", "7700000000000000001.proxy.mp4"));
      expect(library.mediaPath(id, "thumb")).toBe(join(libraryDir, "tiktok", "7700000000000000001.jpg"));
      // The link-only item is still a link-only item, not silently "available".
      expect(library.mediaPath("tiktok:7700000000000000002", "media")).toBeNull();
      expect(library.get("tiktok:7700000000000000002")?.remote_media).toBe("https://v16.tiktokcdn.com/x.mp4");
    } finally {
      db.close();
    }
  });

  test("opening the migrated copy again changes nothing", () => {
    const first = openStudioDb(copy);
    const a = dump(first);
    first.close();
    const second = openStudioDb(copy);
    expect(dump(second)).toEqual(a);
    second.close();
  });

  test("the original was never touched", () => {
    const db = new Database(original, { readonly: true });
    expect((db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(3);
    expect(dump(db)).toEqual(before.rows);
    db.close();
  });
});

describe("migrating a project.json written before script revisions", () => {
  test("its assets, takes and file references are unchanged", () => {
    const projectsDir = join(root, "projects");
    const key = createStudioProject({ slug: "old", format: "ugc-ads", projectsDir, date: "2026-01-01", title: "old", brief: { goal: "g", product: "p" } }).project.dirName;
    const file = join(projectsDir, key, "project.json");
    const old = JSON.parse(readFileSync(file, "utf8"));
    old.assets = [{ id: "mug", kind: "product", prompt: "a mug", model: null, versions: [{ version: 1, file: "assets/mug-v1.png", created_at: "2026-01-01T00:00:00.000Z" }], approved: true, rejected: false, note: null, hero_version: 1, seed_refs: [] }];
    old.sequences = [{ id: "c1", duration_s: 4, beats: [], asset_refs: ["mug"], takes: [{ take_id: "t1", model: "m", job_id: "job_1", prompt: "", file: "takes/c1/t1.mp4", proxy_file: null, status: "completed", duration_s: 4, fps: 30, has_audio: true, credits: null, qa_score: null, qa_notes: null, picked: true, in_s: null, out_s: null, note: null, created_at: "2026-01-01T00:00:00.000Z", provider: "vidlab", price_usd: 0.4 }], line: "hi", caption: null, visual: "v", image_refs: ["mug"], audio_ref: null, title: "Hook" }];
    delete old.script_revisions;
    delete old.variants;
    writeFileSync(file, JSON.stringify(old));

    const { project } = readProject(key, { projectsDir });
    expect(project.assets[0]).toMatchObject({ id: "mug", approved: true, hero_version: 1, versions: [{ version: 1, file: "assets/mug-v1.png" }] });
    expect(project.sequences[0]!.takes[0]).toMatchObject({ take_id: "t1", file: "takes/c1/t1.mp4", picked: true, job_id: "job_1" });
    expect(project.sequences[0]!.image_refs).toEqual(["mug"]);
    expect(project.script_revisions).toHaveLength(1);
  });
});
