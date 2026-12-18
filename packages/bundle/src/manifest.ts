/**
 * `parseManifest`: untrusted JSON in, a typed `Bundle` or a list of issues out. Pure: it reads
 * no file, so it can run in a browser or on a message from a peer. It checks the shape, the
 * integer-microsecond times, the trim and ordering rules and the references between parts.
 * The files the manifest names are checked by `validateBundle`.
 */
import { checkRelPath, foldKey } from "./paths.ts";
import {
  type Asset,
  type AssetKind,
  type Bundle,
  type CaptionCue,
  type CaptionStyle,
  type Issue,
  type IssueCode,
  type Limits,
  DEFAULT_LIMITS,
  MANIFEST_FILE,
  MAX_MICROS,
  type Micros,
  SCHEMA,
  type Track,
  type TrackItem,
} from "./types.ts";

export interface ParseResult {
  bundle: Bundle | null;
  errors: Issue[];
  warnings: Issue[];
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_TEXT = 2_000;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// Control characters are refused in every string; a cue may also hold a newline.
const hasControl = (s: string, allowNewline: boolean) => [...s].some((c) => (c.charCodeAt(0) < 0x20 && !(allowNewline && c === "\n")) || c.charCodeAt(0) === 0x7f);

class Reader {
  errors: Issue[] = [];
  warnings: Issue[] = [];

  err(code: IssueCode, at: string, message: string): undefined {
    this.errors.push({ code, at, message });
    return undefined;
  }

  /** Warn about every key of `o` that is not in `known`; the importer drops them. */
  unknown(o: Record<string, unknown>, known: readonly string[], at: string): void {
    for (const k of Object.keys(o)) if (!known.includes(k)) this.warnings.push({ code: "unknown_field", at: `${at}.${k}`, message: "not part of ugc-bundle/1; ignored" });
  }

  obj(v: unknown, at: string): Record<string, unknown> | undefined {
    if (v === undefined) return this.err("missing_field", at, "required");
    return isRecord(v) ? v : this.err("bad_type", at, "must be an object");
  }

  arr(v: unknown, at: string, max: number): unknown[] | undefined {
    if (v === undefined) return this.err("missing_field", at, "required");
    if (!Array.isArray(v)) return this.err("bad_type", at, "must be an array");
    if (v.length > max) return this.err("out_of_range", at, `has more than ${max} entries`);
    return v;
  }

  str(v: unknown, at: string, opts: { re?: RegExp; max?: number; newline?: boolean; optional?: boolean } = {}): string | undefined {
    if (v === undefined) return opts.optional ? undefined : this.err("missing_field", at, "required");
    if (typeof v !== "string") return this.err("bad_type", at, "must be a string");
    if (v.length > (opts.max ?? 256)) return this.err("out_of_range", at, `is longer than ${opts.max ?? 256} characters`);
    if (hasControl(v, opts.newline ?? false)) return this.err("bad_type", at, "contains a control character");
    if (opts.re && !opts.re.test(v)) return this.err("bad_type", at, "has an unexpected form");
    return v;
  }

  id(v: unknown, at: string): string | undefined {
    return this.str(v, at, { re: ID, max: 64 });
  }

  /** A whole number inside `[min, max]`. */
  int(v: unknown, at: string, min: number, max: number, optional = false): number | undefined {
    if (v === undefined) return optional ? undefined : this.err("missing_field", at, "required");
    if (typeof v !== "number" || !Number.isFinite(v)) return this.err("bad_type", at, "must be a number");
    if (!Number.isInteger(v)) return this.err("bad_type", at, `must be a whole number, got ${v}`);
    if (v < min || v > max) return this.err("out_of_range", at, `must be between ${min} and ${max}, got ${v}`);
    return v;
  }

  micros(v: unknown, at: string, optional = false): Micros | undefined {
    if (typeof v === "number" && Number.isFinite(v) && !Number.isInteger(v)) return this.err("non_integer_time", at, `times are whole microseconds, got ${v}`);
    return this.int(v, at, 0, MAX_MICROS, optional);
  }

  num(v: unknown, at: string, min: number, max: number, optional = false): number | undefined {
    if (v === undefined) return optional ? undefined : this.err("missing_field", at, "required");
    if (typeof v !== "number" || !Number.isFinite(v)) return this.err("bad_type", at, "must be a finite number");
    if (v < min || v > max) return this.err("out_of_range", at, `must be between ${min} and ${max}, got ${v}`);
    return v;
  }

  path(v: unknown, at: string): string | undefined {
    const bad = checkRelPath(v);
    if (bad) return this.err(bad.code, at, `path ${bad.reason}`);
    return v as string;
  }
}

export function parseManifest(raw: unknown, limits: Limits = DEFAULT_LIMITS): ParseResult {
  const r = new Reader();
  const fail = (): ParseResult => ({ bundle: null, errors: r.errors, warnings: r.warnings });
  if (!isRecord(raw)) {
    r.err("bad_type", "$", "the manifest must be a JSON object");
    return fail();
  }
  if (raw.schema !== SCHEMA) {
    r.err("schema_version", "schema", `expected ${JSON.stringify(SCHEMA)}, got ${JSON.stringify(typeof raw.schema === "string" ? raw.schema.slice(0, 40) : raw.schema ?? null)}`);
    return fail();
  }
  r.unknown(raw, ["schema", "projectId", "revision", "producedBy", "canvas", "frameRate", "timebase", "assets", "tracks", "captions", "render", "unsupported"], "$");

  const projectId = r.str(raw.projectId, "projectId", { re: /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, max: 128 });
  const revision = r.int(raw.revision, "revision", 1, 1_000_000);
  const producedBy = raw.producedBy === "studio" || raw.producedBy === "editor" ? raw.producedBy : r.err(raw.producedBy === undefined ? "missing_field" : "bad_type", "producedBy", 'must be "studio" or "editor"');

  // The timebase is explicit: a manifest that does not say `us` is not guessed at.
  if (raw.timebase === undefined) r.err("timebase", "timebase", 'required: this format counts in microseconds, so it must say "us"');
  else if (raw.timebase !== "us") r.err("timebase", "timebase", 'must be "us"');

  let canvas: Bundle["canvas"] | undefined;
  const c = r.obj(raw.canvas, "canvas");
  if (c) {
    const width = r.int(c.width, "canvas.width", 1, 16_384);
    const height = r.int(c.height, "canvas.height", 1, 16_384);
    if (width !== undefined && height !== undefined) canvas = { width, height };
  }

  let frameRate: Bundle["frameRate"] | undefined;
  const f = r.obj(raw.frameRate, "frameRate");
  if (f) {
    const num = r.int(f.num, "frameRate.num", 1, 1_000_000);
    const den = r.int(f.den, "frameRate.den", 1, 1_000_000);
    if (num !== undefined && den !== undefined) {
      if (num / den > 1000) r.err("out_of_range", "frameRate", "is above 1000 frames per second");
      else frameRate = { num, den };
    }
  }

  // Assets
  const assets: Asset[] = [];
  const byId = new Map<string, Asset>();
  const seenPaths = new Map<string, string>([[foldKey(MANIFEST_FILE), "manifest"]]);
  const claimPath = (p: string, at: string) => {
    const key = foldKey(p);
    const other = seenPaths.get(key);
    if (other) r.err("duplicate", at, `names the same file as ${other} (paths are compared ignoring case and Unicode form)`);
    else seenPaths.set(key, at);
  };
  const assetList = r.arr(raw.assets, "assets", limits.maxAssets);
  for (const [i, a] of (assetList ?? []).entries()) {
    const at = `assets[${i}]`;
    const o = r.obj(a, at);
    if (!o) continue;
    r.unknown(o, ["id", "path", "kind", "duration", "hasAudio", "sha256"], at);
    const id = r.id(o.id, `${at}.id`);
    const path = r.path(o.path, `${at}.path`);
    const kind: AssetKind | undefined = o.kind === "video" || o.kind === "audio" || o.kind === "image" ? o.kind : r.err(o.kind === undefined ? "missing_field" : "bad_type", `${at}.kind`, 'must be "video", "audio" or "image"');
    const duration = r.micros(o.duration, `${at}.duration`);
    if (duration === 0) r.err("out_of_range", `${at}.duration`, "must be positive");
    let hasAudio: boolean | undefined;
    if (o.hasAudio !== undefined) {
      if (typeof o.hasAudio === "boolean") hasAudio = o.hasAudio;
      else r.err("bad_type", `${at}.hasAudio`, "must be true or false");
    }
    const sha256 = r.str(o.sha256, `${at}.sha256`, { re: SHA256, max: 64, optional: true });
    if (path) claimPath(path, `${at}.path`);
    if (id !== undefined && byId.has(id)) r.err("duplicate", `${at}.id`, `asset id ${id} is used twice`);
    if (id && path && kind && duration) {
      const asset: Asset = { id, path, kind, duration, ...(hasAudio === undefined ? {} : { hasAudio }), ...(sha256 ? { sha256 } : {}) };
      if (!byId.has(id)) byId.set(id, asset);
      assets.push(asset);
    }
  }

  // Tracks
  const tracks: Track[] = [];
  const unsupported: string[] = [];
  const usedIds = new Set<string>();
  let timelineEnd = 0;
  const trackList = r.arr(raw.tracks, "tracks", limits.maxTracks);
  for (const [ti, t] of (trackList ?? []).entries()) {
    const tat = `tracks[${ti}]`;
    const to = r.obj(t, tat);
    if (!to) continue;
    r.unknown(to, ["id", "kind", "items"], tat);
    const id = r.id(to.id, `${tat}.id`);
    if (id !== undefined) {
      if (usedIds.has(`t:${id}`)) r.err("duplicate", `${tat}.id`, `track id ${id} is used twice`);
      usedIds.add(`t:${id}`);
    }
    const items = r.arr(to.items, `${tat}.items`, limits.maxItemsPerTrack);
    if (to.kind !== "video" && to.kind !== "audio") {
      // A track kind this version does not know is reported, not guessed at and not an error.
      if (typeof to.kind === "string" && id) unsupported.push(`track ${id}: kind ${JSON.stringify(to.kind.slice(0, 40))} is not supported and was not loaded`);
      else r.err(to.kind === undefined ? "missing_field" : "bad_type", `${tat}.kind`, "must be a string");
      continue;
    }
    const parsed: TrackItem[] = [];
    let prevEnd = 0;
    for (const [ii, it] of (items ?? []).entries()) {
      const at = `${tat}.items[${ii}]`;
      const o = r.obj(it, at);
      if (!o) continue;
      r.unknown(o, ["id", "assetId", "srcIn", "srcOut", "at", "gainDb", "fadeIn", "fadeOut"], at);
      const iid = r.id(o.id, `${at}.id`);
      const assetId = r.id(o.assetId, `${at}.assetId`);
      const srcIn = r.micros(o.srcIn, `${at}.srcIn`);
      const srcOut = r.micros(o.srcOut, `${at}.srcOut`);
      const place = r.micros(o.at, `${at}.at`);
      const gainDb = r.num(o.gainDb, `${at}.gainDb`, -100, 24, true);
      const fadeIn = r.micros(o.fadeIn, `${at}.fadeIn`, true);
      const fadeOut = r.micros(o.fadeOut, `${at}.fadeOut`, true);
      if (iid !== undefined) {
        if (usedIds.has(`i:${iid}`)) r.err("duplicate", `${at}.id`, `item id ${iid} is used twice`);
        usedIds.add(`i:${iid}`);
      }
      if (iid === undefined || assetId === undefined || srcIn === undefined || srcOut === undefined || place === undefined) continue;

      const asset = byId.get(assetId);
      if (!asset) {
        r.err("unknown_ref", `${at}.assetId`, `no asset has the id ${assetId}`);
        continue;
      }
      if (srcOut <= srcIn) r.err("bounds", at, `srcOut (${srcOut}) must be after srcIn (${srcIn})`);
      else if (srcOut > asset.duration) r.err("bounds", at, `srcOut (${srcOut}) is past the end of asset ${assetId} (${asset.duration})`);
      const length = srcOut - srcIn;
      if (to.kind === "video" && asset.kind !== "video") r.err("kind_mismatch", at, `a video track needs a video asset; ${assetId} is ${asset.kind}`);
      if (to.kind === "audio" && !(asset.kind === "audio" || (asset.kind === "video" && asset.hasAudio !== false))) {
        r.err("kind_mismatch", at, `an audio track needs an audio asset or a video asset with audio; ${assetId} is ${asset.kind}${asset.hasAudio === false ? " with no audio" : ""}`);
      }
      if ((fadeIn ?? 0) + (fadeOut ?? 0) > length && length > 0) r.err("bounds", at, "fadeIn and fadeOut together are longer than the item");
      if (place < prevEnd) r.err("order", at, `starts at ${place}, before the previous item ends (${prevEnd}); items must be sorted and must not overlap`);
      prevEnd = Math.max(prevEnd, place + length);
      parsed.push({ id: iid, assetId, srcIn, srcOut, at: place, ...(gainDb === undefined ? {} : { gainDb }), ...(fadeIn === undefined ? {} : { fadeIn }), ...(fadeOut === undefined ? {} : { fadeOut }) });
    }
    timelineEnd = Math.max(timelineEnd, prevEnd);
    if (id) tracks.push({ id, kind: to.kind, items: parsed });
  }
  if (!tracks.some((t) => t.kind === "video" && t.items.length)) r.err("missing_field", "tracks", "a bundle needs a video track with at least one item");

  // Captions
  let captions: Bundle["captions"] | undefined;
  const co = r.obj(raw.captions, "captions");
  if (co) {
    r.unknown(co, ["cues", "styles", "srt"], "captions");
    const srt = r.path(co.srt, "captions.srt");
    if (srt) claimPath(srt, "captions.srt");
    const styles: Record<string, CaptionStyle> = {};
    const so = r.obj(co.styles, "captions.styles");
    if (so) {
      const names = Object.keys(so);
      if (names.length > 32) r.err("out_of_range", "captions.styles", "has more than 32 styles");
      for (const name of names.slice(0, 32)) {
        const sat = `captions.styles.${name}`;
        if (!ID.test(name)) {
          r.err("bad_type", sat, "style names must be ids");
          continue;
        }
        const entry = r.obj(so[name], sat);
        if (!entry) continue;
        const style: CaptionStyle = {};
        for (const [k, v] of Object.entries(entry)) {
          if (!ID.test(k)) r.err("bad_type", `${sat}.${k}`, "style keys must be ids");
          else if (typeof v === "number" ? !Number.isFinite(v) : typeof v === "string" ? v.length > 128 || hasControl(v, false) : typeof v !== "boolean") r.err("bad_type", `${sat}.${k}`, "must be a finite number, a short string or a boolean");
          else style[k] = v as string | number | boolean;
        }
        styles[name] = style;
      }
    }
    const cues: CaptionCue[] = [];
    const cueList = r.arr(co.cues, "captions.cues", limits.maxCues);
    const grace = frameRate ? Math.ceil((1_000_000 * frameRate.den) / frameRate.num) : 0;
    let prevCueEnd = 0;
    for (const [ci, cue] of (cueList ?? []).entries()) {
      const at = `captions.cues[${ci}]`;
      const o = r.obj(cue, at);
      if (!o) continue;
      r.unknown(o, ["start", "end", "text", "style"], at);
      const start = r.micros(o.start, `${at}.start`);
      const end = r.micros(o.end, `${at}.end`);
      const text = r.str(o.text, `${at}.text`, { max: MAX_TEXT, newline: true });
      const style = r.str(o.style, `${at}.style`, { re: ID, max: 64, optional: true });
      if (style !== undefined && !(style in styles)) r.err("unknown_ref", `${at}.style`, `no style named ${style} in captions.styles`);
      if (start === undefined || end === undefined || text === undefined) continue;
      if (end <= start) r.err("bounds", at, `end (${end}) must be after start (${start})`);
      if (start < prevCueEnd) r.err("order", at, `starts at ${start}, before the previous cue ends (${prevCueEnd})`);
      if (end > timelineEnd + grace) r.err("bounds", at, `ends at ${end}, past the end of the timeline (${timelineEnd})`);
      prevCueEnd = Math.max(prevCueEnd, end);
      cues.push({ start, end, text, ...(style === undefined ? {} : { style }) });
    }
    if (srt) captions = { cues, styles, srt };
  }

  // The flattened render
  let render: Bundle["render"] | undefined;
  const ro = r.obj(raw.render, "render");
  if (ro) {
    r.unknown(ro, ["path", "duration", "loudnessLufs", "sha256"], "render");
    const path = r.path(ro.path, "render.path");
    if (path) claimPath(path, "render.path");
    const duration = r.micros(ro.duration, "render.duration");
    const loudnessLufs = r.num(ro.loudnessLufs, "render.loudnessLufs", -120, 20, true);
    const sha256 = r.str(ro.sha256, "render.sha256", { re: SHA256, max: 64, optional: true });
    if (path && duration) {
      render = { path, duration, ...(loudnessLufs === undefined ? {} : { loudnessLufs }), ...(sha256 ? { sha256 } : {}) };
      const slack = Math.max(100_000, 2 * (frameRate ? Math.ceil((1_000_000 * frameRate.den) / frameRate.num) : 0));
      if (Math.abs(duration - timelineEnd) > slack) r.warnings.push({ code: "render_duration", at: "render.duration", message: `the render is ${duration} us long and the timeline ${timelineEnd} us` });
    }
  }

  // Effects the writer could not express
  if (raw.unsupported !== undefined) {
    const list = r.arr(raw.unsupported, "unsupported", 100);
    for (const [i, u] of (list ?? []).entries()) {
      const s = r.str(u, `unsupported[${i}]`, { max: 500 });
      if (s) unsupported.push(s);
    }
  }

  if (r.errors.length || !projectId || revision === undefined || !producedBy || !canvas || !frameRate || !captions || !render) return fail();
  return {
    bundle: { schema: SCHEMA, projectId, revision, producedBy, canvas, frameRate, timebase: "us", assets, tracks, captions, render, unsupported },
    errors: [],
    warnings: r.warnings,
  };
}
