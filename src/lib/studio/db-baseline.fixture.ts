/**
 * The Studio database as it was at the audited baseline (`baseline-audited`, 833432c): the
 * first three migrations, copied verbatim from that revision's `db.ts`. The migration test
 * builds a database from these, fills it, and opens it with the current code.
 */
export const BASELINE_MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE jobs (
    id             TEXT PRIMARY KEY,
    kind           TEXT NOT NULL,
    project_key    TEXT,
    step           TEXT,
    state          TEXT NOT NULL CHECK (state IN ('queued','running','succeeded','failed','canceled')),
    input_json     TEXT NOT NULL,
    result_json    TEXT,
    error          TEXT,
    retryable      INTEGER NOT NULL DEFAULT 0,
    progress       REAL NOT NULL DEFAULT 0,
    progress_label TEXT,
    provider       TEXT NOT NULL,
    remote_id      TEXT,
    idem_key       TEXT NOT NULL,
    attempts       INTEGER NOT NULL DEFAULT 0,
    estimate_usd   REAL NOT NULL DEFAULT 0,
    cost_usd       REAL,
    parent_id      TEXT,
    created_at     TEXT NOT NULL,
    started_at     TEXT,
    finished_at    TEXT
  );
  CREATE INDEX jobs_by_state ON jobs (state, created_at);
  CREATE INDEX jobs_by_project ON jobs (project_key, created_at);

  CREATE TABLE ledger (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          TEXT NOT NULL,
    provider    TEXT NOT NULL,
    project_key TEXT,
    step        TEXT,
    job_id      TEXT,
    kind        TEXT NOT NULL CHECK (kind IN ('estimate','actual')),
    usd         REAL NOT NULL,
    units       REAL,
    unit        TEXT,
    note        TEXT
  );
  CREATE INDEX ledger_by_project ON ledger (project_key, ts);
  CREATE INDEX ledger_by_job ON ledger (job_id);

  CREATE TABLE kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2 — the research library: every scraped pin and video, the queries that found them.
  `
  CREATE TABLE items (
    id               TEXT PRIMARY KEY,
    platform         TEXT NOT NULL CHECK (platform IN ('pinterest','tiktok','ig')),
    media            TEXT NOT NULL CHECK (media IN ('image','video')),
    canonical_url    TEXT NOT NULL,
    author           TEXT,
    author_followers INTEGER,
    title            TEXT,
    caption          TEXT,
    source_domain    TEXT,
    published_at     TEXT,
    width            INTEGER,
    height           INTEGER,
    duration_s       REAL,
    views            INTEGER,
    likes            INTEGER,
    comments         INTEGER,
    shares           INTEGER,
    saves            INTEGER,
    outlier_score    REAL,
    creator_lift     REAL,
    engagement_rate  REAL,
    lift_estimated   INTEGER NOT NULL DEFAULT 0,
    remote_thumb     TEXT,
    remote_media     TEXT,
    thumb_file       TEXT,
    media_file       TEXT,
    proxy_file       TEXT,
    transcript       TEXT,
    analysis         TEXT,
    raw_json         TEXT,
    first_seen_at    TEXT NOT NULL,
    last_seen_at     TEXT NOT NULL
  );
  CREATE INDEX items_by_platform ON items (platform, outlier_score);

  CREATE TABLE scrapes (
    id           TEXT PRIMARY KEY,
    platform     TEXT NOT NULL,
    query        TEXT NOT NULL,
    project_key  TEXT,
    job_id       TEXT,
    state        TEXT NOT NULL CHECK (state IN ('running','succeeded','failed','canceled','imported')),
    requested    INTEGER NOT NULL DEFAULT 0,
    estimate_usd REAL NOT NULL DEFAULT 0,
    cost_usd     REAL,
    run_id       TEXT,
    dataset_id   TEXT,
    read_offset  INTEGER NOT NULL DEFAULT 0,
    error        TEXT,
    created_at   TEXT NOT NULL,
    finished_at  TEXT
  );
  CREATE INDEX scrapes_by_project ON scrapes (project_key, created_at);

  CREATE TABLE scrape_items (
    scrape_id TEXT NOT NULL REFERENCES scrapes(id) ON DELETE CASCADE,
    item_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    rank      INTEGER NOT NULL,
    PRIMARY KEY (scrape_id, item_id)
  );
  CREATE INDEX scrape_items_by_item ON scrape_items (item_id);
  `,
  // 3 — the upload cache: a local file's sha256 → the link the provider gave for it.
  `
  CREATE TABLE uploads (
    sha256      TEXT PRIMARY KEY,
    provider    TEXT NOT NULL,
    url         TEXT NOT NULL,
    mime        TEXT,
    kind        TEXT,
    bytes       INTEGER NOT NULL DEFAULT 0,
    file_name   TEXT,
    uploaded_at TEXT NOT NULL
  );
  `,
];
