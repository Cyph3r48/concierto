# @concierto/bundle

The `ugc-bundle/1` project bundle: the one thing the Studio hands to the editor. No runtime
dependencies; it uses only `node:` built-ins and runs under Bun.

A bundle is a **folder**:

```
manifest.json          the schema below
media/<assetId>.<ext>  approved source media (extension from the file's bytes)
captions/captions.srt  the cues as SRT
render/render.mp4      the flattened render, as a reference
```

## API

| Function | What it does |
|---|---|
| `writeBundle(dir, input)` | Copies the named files in, hashes them, writes the manifest and the SRT, then runs the importer on the result. An invalid bundle is deleted and its issues returned. Never overwrites. |
| `validateBundle(dir, limits?)` (also `readBundle`) | The editor's importer. Returns `{ ok: true, bundle, root, warnings, unsupported }` or `{ ok: false, errors, warnings }`. Never throws on bad input. |
| `parseManifest(json, limits?)` | The same schema checks on a JSON value, with no file access. |
| `reconstruct(bundle, root)` | A valid bundle as editable tracks: items with source in/out, timeline start and end, gain, fades, in stacking order, plus cues and the unsupported list. |
| `detectMedia(bytes)` | Kind and container from magic bytes. |

## Shape

```ts
interface Bundle {
  schema: "ugc-bundle/1";
  projectId: string; revision: number; producedBy: "studio" | "editor";
  canvas: { width: number; height: number };
  frameRate: { num: number; den: number };       // rational, e.g. 30/1 or 30000/1001
  timebase: "us";                                 // required; every time is integer microseconds
  assets: { id; path; kind: "video"|"audio"|"image"; duration; hasAudio?; sha256? }[];
  tracks: { id; kind: "video"|"audio"; items: TrackItem[] }[];   // order = stacking order, 0 at the bottom
  captions: { cues: { start; end; text; style? }[]; styles: Record<string, Record<string, string|number|boolean>>; srt: string };
  render: { path; duration; loudnessLufs?; sha256? };
  unsupported: string[];                          // effects the writer could not express
}
interface TrackItem { id; assetId; srcIn; srcOut; at; gainDb?; fadeIn?; fadeOut? }
```

### Changes from `EDITOR_INTEGRATION_SPEC.md`

1. **Folder, not zip.** Reading a folder needs no decompressor, so there is no zip-slip or zip-bomb
   surface. The editor runs on the same machine. A zip can be added later behind the same checks.
2. **`TrackItem.id`** added. The editor needs a stable name for an item; ids are unique in the bundle.
3. **Track kinds are `video` and `audio` only.** The spec lists `caption`, but a caption track has
   no asset to point at. Captions live in `captions` only. A track of any other kind in a
   manifest is reported in `unsupported` and not loaded, so the bundle can grow.
4. **`captions.srt` is a path**, not the SRT text, so the SRT is a real file an editor or a
   platform can take. The importer parses it and requires it to agree with `cues` (to a millisecond).
5. **`render`** gained `duration` (required) and `sha256`. A render length more than 100 ms (or
   two frames) away from the timeline end is a warning.
6. **`Asset.hasAudio`** added: an audio track item may point at a video asset only if that asset
   has audio (`hasAudio` not `false`).
7. **`unsupported`** is required (empty when nothing is lost); the importer also returns it.
8. **Word timings are not carried.** Cues have start, end, text and style.

## What the importer checks

- **Schema.** `schema` is exactly `ugc-bundle/1`. Required fields, types, string lengths and
  control characters. Unknown fields are ignored with a warning (`__proto__` included).
- **Time.** `timebase` must be present and `"us"`. Every time is a whole number from 0 to 24 h
  (`non_integer_time`, `out_of_range`). `frameRate` is a rational of positive integers.
- **Trims.** `0 <= srcIn < srcOut <= asset.duration`; fades together no longer than the item.
- **Order.** Items on a track are sorted by `at` and do not overlap; cues are sorted, do not
  overlap, end after they start and end inside the timeline (plus one frame).
- **References.** Unique ids for assets, tracks and items; every `assetId` and cue `style`
  exists; a video track holds video assets, an audio track audio assets or video assets with audio.
- **Media.** Each file's kind comes from its magic bytes and must match the manifest (video,
  audio, image); the render must be an MP4; the SRT must be UTF-8 text. `sha256`, when present,
  is recomputed and compared.
- **Duration is declared, not measured.** The package does not decode media, so `asset.duration`
  is the manifest's word. The Studio writer takes it from the engine's own measurement.

### Containment

1. **Path text.** A path is `/`-separated segments of ASCII letters, digits, `.`, `_` and `-`,
   no segment starting with `.` or ending with `.`, no Windows device names, at most 200
   characters. Everything else is refused: absolute paths, drive letters, `~`, backslashes, NUL,
   `..`, `%2e` forms, full-width or other Unicode look-alikes of `.` and `/`, and non-NFC text.
2. **Fold collisions.** Two paths that are equal after NFKC and lower-casing name the same file on
   some filesystems and are refused, among manifest paths (`manifest.json` included) and among
   files on disk.
3. **The tree.** The whole folder is walked without following links before anything is opened.
   Any symlink (even one pointing inside), any hard link (link count above 1), and any device
   file, FIFO or socket is an error. Caps: 500 entries, 8 GiB in total, 4 GiB per file, 4 MiB for
   the manifest, 8 folder levels. The walk stops at the first cap, so a flood of files costs little.
4. **Opening.** Each named file is reached one segment at a time with `lstat`, its real path must
   stay under the real bundle root, and it is opened with `O_NOFOLLOW | O_NONBLOCK`. The open
   descriptor is checked to be a regular, single-link file within the size cap, and the bytes are
   read from that descriptor.

Residual risk (unverified): a local attacker who can rename folders inside the bundle during the
instant between the `lstat` walk and the `open` could still swap a parent folder for a link.
`O_NOFOLLOW` covers only the last segment. The importer is meant for a folder the operator
exported or received, not for a folder another process is rewriting.

## Decisions

- A bundle copied with hard links (`cp -al`) is refused; copy it.
- A symlink is refused even when it points inside the bundle. Safe is better than convenient here.
- Checksums are optional in the schema and always written by the Studio.
- `image` assets are valid but a video track cannot point at one in v1.

## Tests

`bun test packages/bundle` runs the hostile fixtures and the round trip.
`bun run scripts/mutation-check.ts` breaks the validator one rule at a time (31 mutants) and
fails if any mutant survives, which would mean a rule has no test.
