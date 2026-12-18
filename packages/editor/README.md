# @concierto/editor

The agentic video editor core: code name Atelier, called Maestro in the Studio. It takes a
`ugc-bundle/1` folder from the Studio, cuts it with five agents (Archivist, Story Editor, Cutter,
Captioner, Critic) under a Director, and writes a result bundle that the bundle importer has
validated. It runs under Bun, imports no Studio code, and is not wired into the Studio's jobs,
routes or UI yet (that is the next step: the Maestro tab and an `edit-run` job).

Imported from the atelier repo at commit `217155c`, then changed in small commits (see
`git log -- packages/editor`).

## Run it

```
bun test packages/editor                  # 62 tests, offline; real ffmpeg, no model, no network
bun run typecheck                         # covers this package
bun run e2e:offline                       # whole chain in a no-network namespace (see below)

# edit a bundle with the scripted model (no key, no network); prints the result bundle path
bun packages/editor/src/cli.ts edit <bundle-dir> --brief "A short UGC ad" \
    --pack packages/editor/stylepacks/ugc-vertical.json --name my-job --simulate
```

Without `--simulate` the live model is used and `ANTHROPIC_API_KEY` must be set in the
environment. Jobs are written under `./project/<name>/`: `state.json`, `events.ndjson`,
`renders/` and `result/bundle-r<N>/`. Running the same command again resumes the job.

The offline check (`scripts/offline-e2e.ts`) runs the Studio fixture campaign, Montage and
`export-bundle`, then `edit --simulate` on that bundle, all inside `unshare -rn`. It checks that
the result bundle passes the importer; that its trims, caption timing and audio alignment match
the editor's final EDL (caption timing is recomputed in the script, not by editor code); that the
render is 1080x1920 H.264/AAC at -14 LUFS +/- 1 by an independent `ebur128` measurement; and that
`events.ndjson` is a valid SceneEvent stream from `job.start` to `job.done`.
Last run (**measured**): 1080x1920, -13.9 LUFS, true peak -9.2 dBFS, 139 events, 7 cues, 3 clips.

## The model

- **Append-only EDL.** `ProjectState.edls` only grows; the last one is the cut. An imported bundle
  is EDL v1 with `author: 'import'`; every agent pass appends.
- **Captions live in source time**, so a re-cut does not break them. The timeline times are made
  when rendering and exporting (`mapCues`).
- **Ticket state machine** (Critic raises tickets, an owner agent fixes them; at most 3 rework
  rounds and 4 passes) and the **SceneEvent contract** (`events.ndjson`, see `src/types.ts`) are
  unchanged from atelier.
- **Seconds inside, microseconds at the edge.** All times in the editor are seconds. Integer
  microseconds exist only in `src/units.ts`, `src/import.ts` and `src/export.ts`; a test fails
  if any other file names a bundle type or `Micros`.

### Multi-source shape

```
Asset      { id, path, duration, hasAudio, words? }      one footage file; ProjectState.assets, in reel order
Clip       { id, assetId, srcIn, srcOut }                asset time (seconds inside that asset)
CaptionCue { assetId, srcStart, srcEnd, text, emphasis } asset time
ReelSlot   { assetId, offset, duration }                 where an asset sits on the reel
MediaIndex { reel: ReelSlot[], words, silences, sceneCuts, ... }   reel time
AudioLayer { id, assets, items: LayerItem[] }            pass-through audio (music, others), timeline time
```

The **reel** is the assets laid end to end. The agents and their prompts still see one source
line in reel time, so they were not rewritten. `src/reel.ts` is the only code that converts reel
time to asset time, and it does so where an agent's answer is saved (Cutter clips, Captioner
cues) and where it is shown back (`describeTickets`, `cutWords`, the `edl` event). With one asset
the two times are equal.

## What a bundle becomes

| In the bundle | In the editor | In the result |
|---|---|---|
| First video track with items | EDL v1 (`author: 'import'`) and the assets, in order of first use | the `video` track, one item per clip of the final EDL |
| Audio track repeating the main items | the clips' own audio (linked) | the `voice` track, re-made from the final EDL |
| Other audio (music) | an `AudioLayer`; gain and fades kept; clamped to the new length, the closing fade moves to the new end | a track with the same id |
| Caption cues (timeline time) | mapped back to asset time through the main track, spread into words: the transcript the agents read | cues mapped from the final EDL |
| Anything else | named in `unsupported` | carried forward and reported again, plus the editor's own notes |

## Unsupported

Reported in the result's `unsupported`, never dropped silently:

- extra video tracks and gaps on the main track (only the first picture track is edited)
- a non-linked track named `voice` (converted voice cannot be cut with the picture)
- ducking (music keeps its gain and fades; it is not ducked under speech)
- the 12 ms fades the Montage puts on cut edges (the editor cuts audio hard)
- emphasis colours and the font (burned into the render, not in the cues)
- word-level caption timing (cues carry text and timing only)

## Decisions

Where the task was ambiguous the safer or smaller reading was taken.

1. **Bun runs the original node:test files directly** (`bun test`), so the Node child-process
   fallback was not needed. Under Bun the default 5 s per-test timeout is too short for three
   ffmpeg-heavy tests, and neither `bunfig.toml` nor a preload applies to node:test tests, so
   those three carry `{ timeout: 120_000 }`. That edit is inside the import commit so `bun test`
   passes at every commit; the rest of the import commit is a verbatim copy.
2. **The ASR test** runs the real Whisper when `uv` and a cached model exist and skips (`t.skip`)
   otherwise, as before. ASR needs a model cached beforehand: workers run with `HF_HUB_OFFLINE`,
   `TRANSFORMERS_OFFLINE` and `UV_OFFLINE` set.
3. **The reel design** (above) rather than changing every agent's prompt to name assets.
4. **Cues become the transcript, not seeded captions.** An imported bundle's cues feed the
   Archivist as words (so no ASR runs); the Captioner still writes the captions for the new cut.
   Seeding would keep captions for footage the Cutter may drop.
5. **The Cutter runs even though an imported EDL exists.** The import is history; the job is to
   edit. `hasOutput.cutter` is true only for a cut an agent made.
6. **The `voice` track id is a convention** of the Studio's exporter. An audio track is "the
   clips' own audio" only if it repeats the main items; a track named `voice` that does not is
   reported as unsupported, not guessed at.
7. **`hasAudio` unknown is assumed true.** An asset known to have no audio gets silence
   (`anullsrc`) in the render and no voice item, and is not sent to silence detection or ASR.
8. **Layers keep their timeline positions** and are clamped to the new length. There is no
   ducking, so the music bed is not lowered under speech (reported).
9. **No migration of old `state.json`.** The state shape changed (`assets` replaced `source`);
   projects from before this change are not read.
10. **Every model answer is checked against its tool schema in the Director** (`checkShape`),
    for the live model and the scripted one alike, before an agent sees it. A malformed answer
    fails the job and nothing from it is saved. Forced tool output is kept.
11. **`job.done` is gated on the result bundle.** The `finish` hook measures the final render,
    writes the bundle and has the importer validate it. If any step fails the job throws and no
    `job.done` is emitted. A retry reuses a valid editor bundle already on disk and refuses an
    invalid one.
12. **The render is cut to the timeline's length.** Single-pass `loudnorm` left the audio about
    100 ms past the picture; the offline check caught it.
13. **Loudness is single-pass `loudnorm`** (I=-14, TP=-1.5). It landed within +/- 0.1 LU on the
    fixtures; a two-pass measure was not needed and was not built. Longer or more dynamic audio
    is **unverified**.
14. **`erasableSyntaxOnly` is off** for this package's tsconfig, because the bundle package
    (imported by relative path, not edited here) uses a parameter property.
15. **No ffmpeg `-protocol_whitelist`.** Inputs are paths from a validated local bundle or a
    file the user named, and the render and probe workers have no network, so this was judged
    unnecessary. **Inferred, not tested** with a hostile playlist file.
16. **`RenderTools.duration` was removed**; the final duration is probed once, in the `finish`
    hook.
17. **The simulator's scripted model** was pulled out as `scriptedLLM` so the job runner and the
    offline check can use it; `simulate` behaves as before. For a real project it makes a
    "sentence" of every three words and starts a new beat at each asset.

## Security rules

- Render, probe and ASR children get a minimal allowlisted environment (`workerEnv` in
  `src/proc.ts`), no keys, no proxies, offline flags set, and local files only.
- The environment is read in two places: `proc.ts` (the allowlist) and `llm.ts` (the SDK, on the
  first live call, loaded lazily). A test scans the source for this and for any `fetch`,
  socket or downloader; the editor downloads nothing. `serve.ts` is a read-only loopback
  event-stream server using `node:http`.
- Transcripts and captions are model input and are untrusted: the model has only forced tools,
  and every answer is schema-checked before use.
- A provider key is never read from a bundle or written to one. A test plants a key in the
  environment, runs a whole job, and greps every byte of the job folder and the result bundle.
- A result bundle is written by `writeBundle` and re-validated by the bundle importer; an
  invalid bundle is deleted. See `SECURITY.md` section 12.
