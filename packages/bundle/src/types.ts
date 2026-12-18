/**
 * `ugc-bundle/1`: the one thing the Studio hands to the editor. A folder holding
 * `manifest.json` and the files it names. Every time is an integer count of microseconds.
 */
export const SCHEMA = "ugc-bundle/1" as const;
export const MANIFEST_FILE = "manifest.json";

/** Integer microseconds, from 0 to `MAX_MICROS`. */
export type Micros = number;

export interface Rational {
  num: number;
  den: number;
}

export type AssetKind = "video" | "audio" | "image";
export type TrackKind = "video" | "audio";

export interface Asset {
  /** Unique in the bundle: `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`. */
  id: string;
  /** Relative, ASCII, forward slashes, inside the bundle folder. */
  path: string;
  kind: AssetKind;
  /** Full length of the file. Trim points are checked against it. */
  duration: Micros;
  /** Video assets only: false when the file has no audio stream. Omitted means unknown. */
  hasAudio?: boolean;
  /** Lowercase hex. When present the importer recomputes and compares it. */
  sha256?: string;
}

/** A piece of an asset placed on a track: source `srcIn..srcOut` plays at timeline `at`. */
export interface TrackItem {
  id: string;
  assetId: string;
  srcIn: Micros;
  srcOut: Micros;
  at: Micros;
  gainDb?: number;
  fadeIn?: Micros;
  fadeOut?: Micros;
}

export interface Track {
  id: string;
  kind: TrackKind;
  /** Sorted by `at`, not overlapping. A track earlier in `Bundle.tracks` stacks below a later one. */
  items: TrackItem[];
}

export interface CaptionCue {
  /** Timeline time. */
  start: Micros;
  end: Micros;
  text: string;
  /** A key of `captions.styles`. */
  style?: string;
}

export type CaptionStyle = Record<string, string | number | boolean>;

export interface Captions {
  cues: CaptionCue[];
  styles: Record<string, CaptionStyle>;
  /** Bundle-relative path of the SRT file. It must agree with `cues`. */
  srt: string;
}

/** The flattened render, kept as a reference to compare an edit against. */
export interface Render {
  path: string;
  duration: Micros;
  loudnessLufs?: number;
  sha256?: string;
}

export interface Bundle {
  schema: typeof SCHEMA;
  projectId: string;
  /** 1, 2, ... A new export of the same project is a new revision. */
  revision: number;
  producedBy: "studio" | "editor";
  canvas: { width: number; height: number };
  frameRate: Rational;
  timebase: "us";
  assets: Asset[];
  tracks: Track[];
  captions: Captions;
  render: Render;
  /** Effects the writer could not express as tracks. Reported to the user, never dropped. */
  unsupported: string[];
}

export type IssueCode =
  | "unreadable"
  | "bad_json"
  | "schema_version"
  | "missing_field"
  | "bad_type"
  | "timebase"
  | "non_integer_time"
  | "out_of_range"
  | "bad_path"
  | "escape"
  | "symlink"
  | "hardlink"
  | "special_file"
  | "too_many_files"
  | "too_large"
  | "media_type"
  | "checksum"
  | "duplicate"
  | "unknown_ref"
  | "kind_mismatch"
  | "bounds"
  | "order"
  | "captions_mismatch"
  | "unknown_field"
  | "unreferenced_file"
  | "render_duration"
  | "exists"
  | "io";

export interface Issue {
  code: IssueCode;
  /** Where: a JSON path in the manifest (`assets[1].path`) or a bundle-relative file. */
  at: string;
  message: string;
}

export interface Limits {
  /** Entries (files and folders) in the bundle folder. */
  maxFiles: number;
  /** Sum of every file's size. */
  maxTotalBytes: number;
  maxFileBytes: number;
  maxManifestBytes: number;
  maxAssets: number;
  maxTracks: number;
  maxItemsPerTrack: number;
  maxCues: number;
}

export const DEFAULT_LIMITS: Readonly<Limits> = {
  maxFiles: 500,
  maxTotalBytes: 8 * 1024 ** 3,
  maxFileBytes: 4 * 1024 ** 3,
  maxManifestBytes: 4 * 1024 ** 2,
  maxAssets: 200,
  maxTracks: 32,
  maxItemsPerTrack: 5_000,
  maxCues: 20_000,
};

/** Largest time the format accepts: 24 hours. */
export const MAX_MICROS = 86_400_000_000;

export type ImportResult =
  | { ok: true; bundle: Bundle; root: string; warnings: Issue[]; unsupported: string[] }
  | { ok: false; errors: Issue[]; warnings: Issue[] };
