# @concierto/editor

The agentic video editor core: code name Atelier, called Maestro in the Studio. It takes a
`ugc-bundle/1` folder from the Studio, cuts it with five agents (Archivist, Story Editor, Cutter,
Captioner, Critic) under a Director, and writes a result bundle that the bundle importer has
validated. It runs under Bun and imports no Studio code. The Studio runs it as a child process
through its `edit-run` job (`src/lib/studio/kinds/edit-run.ts`) and shows it in the Maestro tab.

Imported from the atelier repo at commit `217155c`, then changed in small commits (see
`git log -- packages/editor`).

## Run it

```
bun test packages/editor                  # 120 tests, offline; real ffmpeg, no model, no network
bun run typecheck                         # covers this package
bun run e2e:offline                       # whole chain in a no-network namespace (see below)

# edit a bundle with the scripted model (no key, no network); prints the result bundle path
bun packages/editor/src/cli.ts edit <bundle-dir> --brief "A short UGC ad" \
    --pack packages/editor/stylepacks/ugc-vertical.json --name my-job --simulate
```

Without `--simulate` the live model is used: Claude by default, so `ANTHROPIC_API_KEY` must be
set, or each agent can name another provider (see "Choosing the model" below). Jobs are written under `./project/<name>/`: `state.json`, `events.ndjson`,
`renders/` and `result/bundle-r<N>/`. Running the same command again resumes the job.

The offline check (`scripts/offline-e2e.ts`) runs the Studio fixture campaign, Montage and
`export-bundle`, then `edit --simulate` on that bundle, all inside `unshare -rn`. It checks that
the result bundle passes the importer; that its trims, caption timing and audio alignment match
the editor's final EDL (caption timing is recomputed in the script, not by editor code); that the
render is 1080x1920 H.264/AAC at -14 LUFS +/- 1 by an independent `ebur128` measurement; and that
`events.ndjson` is a valid SceneEvent stream from `job.start` to `job.done`.
Last run (**measured**): 1080x1920, -13.9 LUFS, true peak -9.2 dBFS, 139 events, 7 cues, 3 clips.

## Choosing the model

Each agent has its own provider and model, so one edit can mix companies: the Story Editor on your ChatGPT plan, the
Cutter on Ollama Cloud, the Captioner on a local model, the Critic on Claude. The settings are read once at start-up
(`loadLLMConfig` in `src/llm.ts`). A bad value stops the run before any work. Using one provider for every agent is
the same thing with all four set alike.

| Variable or flag | Meaning |
|---|---|
| `MAESTRO_LLM`, or `--llm` (the flag wins) | The provider for every agent that does not name its own: `anthropic` (default), `openai`, `chatgpt` (your ChatGPT plan through Pi), `ollama` (Ollama Cloud: direct to ollama.com with `OLLAMA_API_KEY`, or through the Ollama app), `ollama-local` (models on this computer; `OLLAMA_HOST` must be loopback) or `pi`. Anything else is an error that lists them. The flag means one provider for all four agents, so it also drops a per-agent setting that names another provider. |
| `MAESTRO_MODEL` | One bare model id for every agent that has none of its own. For `pi` it is `provider/id`; for `chatgpt` it is a bare id such as `gpt-6.2-sol` (the `openai-codex/` prefix is accepted and dropped). Without it each agent uses the default below. |
| `MAESTRO_MODEL_STORY_EDITOR`, `_CUTTER`, `_CAPTIONER`, `_CRITIC` | One agent: `<provider>/<model>` (for example `chatgpt/gpt-6.2-sol`, `ollama/gpt-oss:120b`, `anthropic/claude-opus-5-5`) or a bare model on `MAESTRO_LLM`'s provider. Beats `MAESTRO_LLM` and `MAESTRO_MODEL`. Only the text before the first `/` is read as a provider, and only when it is one of the six, so `pi/openai-codex/gpt-6.2-sol` is Pi running `openai-codex/gpt-6.2-sol` and `hf.co/user/model` is just a model name. `ollama/` alone picks the provider and leaves the model to its default. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | The key for that provider. Each goes only to its own provider, and only agents that use it. |
| `OLLAMA_API_KEY` | Ollama Cloud, direct connection only. Sent as a bearer token to `https://ollama.com` and nowhere else. Create one at ollama.com, Settings, Keys. |
| `OLLAMA_CLOUD_VIA` | `direct` (the default for `ollama`) or `local` / `local-app`. Unset: `local` when `OLLAMA_HOST` names a server other than ollama.com (what worked before), else `direct`. One setting for every agent on Ollama Cloud. |
| `OLLAMA_HOST` | The Ollama app, default `http://127.0.0.1:11434`; `host:port`, a URL, and a URL ending in `/v1` all work (no double `/v1`). Used by `ollama-local` and by `ollama` through the app. No key is ever sent to it. Direct ignores it. |
| `MAESTRO_LLM_TIMEOUT_MS` | Per answer, default 300000. |

For example, the mix above, with the Critic's key and Ollama Cloud's key in the environment:

```sh
MAESTRO_LLM=ollama \
MAESTRO_MODEL_STORY_EDITOR=chatgpt/gpt-6.2-sol \
MAESTRO_MODEL_CAPTIONER=ollama-local/qwen3-vl:4b \
MAESTRO_MODEL_CRITIC=anthropic/claude-opus-5-5 \
ANTHROPIC_API_KEY=... OLLAMA_API_KEY=... bun run src/cli.ts edit ...
```

The Cutter has no setting of its own there, so it runs on `MAESTRO_LLM` (Ollama Cloud) with that provider's default for it.

| Provider | Story Editor | Cutter | Captioner | Critic |
|---|---|---|---|---|
| anthropic | `claude-opus-5-5` | `claude-sonnet-5-5` | `claude-haiku-5-5` | `claude-opus-5-5` |
| openai | `gpt-5` | `gpt-5-mini` | `gpt-5-nano` | `gpt-5` |
| chatgpt | `gpt-6.2-sol` | `gpt-6.1-terra` | `gpt-6-luna` | `gpt-6.2-sol` |
| ollama, direct | `gpt-oss:120b` | `gpt-oss:120b` | `gpt-oss:20b` | `kimi-k3.1-pro` |
| ollama, through the app | `gpt-oss:120b-cloud` | `gpt-oss:120b-cloud` | `gpt-oss:20b-cloud` | `kimi-k3.1-pro:cloud` |
| ollama-local | `qwen3-vl:4b` | `qwen3-vl:4b` | `qwen3-vl:4b` | `qwen3-vl:4b` |
| pi | Pi's own default for the user's login (no `--model`) | same | same | same |

Ollama Cloud names a model `gpt-oss:120b` on ollama.com and `gpt-oss:120b-cloud` (or `kimi-k3.1-pro:cloud`) through the
app. An id is read as the same model on either route: `-cloud` / `:cloud` is dropped for direct and added for the app.
The Critic default `kimi-k3.1-pro` was checked against ollama.com's `/api/tags` (2026-12-20): it lists `vision` and `tools`.
Each provider also says how a live edit is billed (`billing` in the table): Claude and OpenAI per call, the rest by plan
or free. `billingForConfig(config)` looks at the providers the four agents use and takes the strictest: any per-call
agent makes the edit per-call, else any plan agent makes it plan, else it is free. The Studio asks for a dollar approval
only for per-call, and names the providers in its note ("Claude (billed per use), ChatGPT subscription (plan limits)").

`checkLLM(config, provider)` (exported from `src/llm.ts`) says whether one provider is ready without calling a
model: key set, Ollama reachable (with the models it does not list yet), `pi` on PATH and logged in. It checks the
models that provider's agents use. `checkAll(config)` asks every provider once and returns `{ byProvider, roles }`: each
agent is ready when its own provider is, so a missing Claude key blocks only the agents that run on Claude. A live
edit that uses a provider that is not ready is refused at the start and the message names it.
**ChatGPT subscription** (`chatgpt`) runs on your ChatGPT plan, not an API key: it goes through the
Pi adapter with `--model openai-codex/<id>`, so no key passes through the editor and there is no
per-call charge. Calls count against the plan's usage limits. Sign in to Pi once with
`pi auth login openai-codex` (or start `pi`, type `/login` and pick ChatGPT); `checkLLM` runs
`pi auth check --provider openai-codex --no-refresh`, asks once more with a token refresh before it says "not signed in",
and never reads Pi's `auth.json`. The Settings picker lists only the `openai-codex` rows of
`pi --list-models`, and all of them accept images. Defaults follow Pi's price tiers: Sol for the
Story Editor and Critic, Terra for the Cutter, Luna (smallest, cheapest) for the Captioner. Astra is the
costliest tier and would use the plan's allowance fastest, so it is a pick, not a default.

`liveLLM` builds one adapter per provider the first time an agent on it asks, so a provider no agent uses is never loaded and its key never read. Keys never cross providers.

The Critic reads frames, so on Ollama and Pi it needs a model that accepts images. The table behind this is `PROVIDER_TABLE` in `src/llm-config.ts`; the Studio's Settings page is rendered from it.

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

## The frame, and the vertical crop

A style pack may name the shape of its video: `"frame": { "width": 1080, "height": 1920 }` (`ugc-vertical` does,
`cinematic-founder` does not). `frameOf` in `src/frame.ts` picks the output frame:

1. the pack's frame, when it names one, for the final render, the proxy, the captions and the result bundle's canvas;
2. else the bundle's canvas, else the first asset's picture, as before.

So the pack wins over a bundle canvas (choosing a style chooses its shape), and a Montage bundle that is already
1080x1920 is unchanged. A proxy is the frame with its short side at 540: 960x540 for landscape (as before), 540x960 for
vertical, so the Critic can read the captions on it.

With a pack frame, every clip is cropped to the frame's shape and then scaled ("cover"), never padded. A pack without a
frame still shrinks the picture to fit and pads it. A clip's crop is centred at `Clip.focusX`, the fraction of the
picture's width (0 left, 1 right; absent means the middle), kept inside the picture.

**Where the speaker is.** When the pack has a frame, the Archivist also looks at each asset wider than it (`src/focus.ts`):
one ffmpeg decode to 64x36 grey pictures, four a second, and the weighted median column of the change between pictures
is that second's point. A talking head is what moves against a still background. The bottom 22% is ignored (burned-in
lower-thirds), and a second with almost no change gets no point. No model, no download, no network. The Cutter gives each
clip the median of the seconds it touches, or the nearest point of the same scene when the speaker held still.
Limits: two people in one shot, or a camera that shakes, pull the point toward the middle.

**Fixing a bad crop.** `ugc-vertical` has a `speaker-in-frame` rubric line owned by the Cutter. The Critic sees the 9:16
proxy, so it can raise it; the Cutter gets the ticket with the previous cut's `focusX` values and may set `focusX` on the
clips in the ticket's span. A position the Cutter set is kept by later cuts. After three rounds it escalates like any other.

The result bundle cannot carry a crop (a bundle item has no transform), so it names the uncropped footage and says in
`unsupported` that the reframe lives in the render only.

## Unsupported

Reported in the result's `unsupported`, never dropped silently:

- extra video tracks and gaps on the main track (only the first picture track is edited)
- a non-linked track named `voice` (converted voice cannot be cut with the picture)
- ducking (music keeps its gain and fades; it is not ducked under speech)
- the 12 ms fades the Montage puts on cut edges (the editor cuts audio hard)
- emphasis colours and the font (burned into the render, not in the cues)
- word-level caption timing (cues carry text and timing only)
- the vertical crop (`Clip.focusX`): only the render is cropped; the bundle's clips are the uncropped footage

## Decisions

Where the task was ambiguous the safer or smaller reading was taken.

1. **Bun runs the original node:test files directly** (`bun test`), so the Node child-process
   fallback was not needed. Under Bun the default 5 s per-test timeout is too short for three
   ffmpeg-heavy tests, and neither `bunfig.toml` nor a preload applies to node:test tests, so
   those three carry `{ timeout: 120_000 }`. That edit is inside the import commit so `bun test`
   passes at every commit; the rest of the import commit is a verbatim copy.
2. **The ASR test** runs the real Whisper when `uv` and a cached model exist and skips (`t.skip`)
   otherwise, as before. ASR needs a model cached beforehand: workers run with `HF_HUB_OFFLINE`,
   `TRANSFORMERS_OFFLINE` and `UV_OFFLINE` set. Cache it once with `bun run setup:speech` (`-- --check` only
   reports), or from Studio's Settings. `src/speech.ts` holds the check (offline, under a second). The
   download is `setup/speech-fetch.ts`, outside `src/` on purpose: the editor's source downloads nothing.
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
11a. **A job always ends, and the best draft ships.** The Director keeps the highest-scoring reviewed draft
    (`state.best`: its EDL version, captions, paper edit and tickets) and a rework that scores lower never
    replaces it. The final render and the result bundle are built from it; when it is not the latest cut,
    that cut comes back as a new EDL version (history stays append-only) and the feed says which draft ships.
    If an agent (or a render) fails after at least one draft was reviewed, the Director finishes with the
    best draft and `job.done` carries a `note` naming the failure. With no reviewed draft the job fails as
    before and its stream ends with `job.stopped` (the Studio server writes the same event when it kills or
    cancels the editor). A stream ends with exactly one of `job.done` and `job.stopped`.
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
- The environment is read in two places: `proc.ts` (the allowlist) and `llm.ts` (the provider
  choice and key, once; the Anthropic SDK is loaded lazily on the first live call). A test scans
  the source for this and for any socket or downloader, and allows `fetch` in one file,
  `llm-openai.ts`. The editor downloads nothing. `serve.ts` is a read-only loopback
  event-stream server using `node:http`.
- A provider key goes only to its own origin and a redirect is an error. Pi runs with no tools, in
  an empty directory, with the worker allowlist. See `SECURITY.md` section 12a.
- Transcripts and captions are model input and are untrusted: the model has only forced tools,
  and every answer is schema-checked before use.
- A provider key is never read from a bundle or written to one. A test plants a key in the
  environment, runs a whole job, and greps every byte of the job folder and the result bundle.
- A result bundle is written by `writeBundle` and re-validated by the bundle importer; an
  invalid bundle is deleted. See `SECURITY.md` section 12.

### Model providers

18. **The agents ask for a role, not a model id.** `LLMRequest.model` (a Claude id) became
    `role`; `DEFAULT_MODELS` in `src/llm-config.ts` maps provider and role to a model, with
    today's Claude ids unchanged for anthropic. One `MAESTRO_MODEL` overrides every role; there is
    no per-role override.
19. **OpenAI and Ollama share one adapter** (`src/llm-openai.ts`, plain `fetch`, no new
    dependency): a forced `submit` function call, images as `data:image/jpeg` URLs, `max_tokens`
    for Ollama and `max_completion_tokens` for OpenAI. If the model answers in text, the JSON in
    it is used only if `checkShape` passes. Ollama Cloud direct also uses it, with the key and the
    fixed base `https://ollama.com/v1`; its `/v1/chat/completions` was not called for real here (no key).
20. **Redirects are refused, not followed**, even within one origin. An Ollama host behind a
    redirect must be named by its final URL.
21. **Pi gets the prompt on stdin** (a transcript can exceed the argument-length limit), the system
    prompt as `--system-prompt`, frames as `@file` arguments and a short closing message as the one
    argument. The answer is the text of the last assistant `message_end` in its JSONL stream.
    Without `MAESTRO_MODEL` there is no `--model` flag, so Pi uses its own default.
22. **The provider variables are not in `workerEnv()`.** The workers (ffmpeg, ffprobe, ASR) must
    never see a key, and a test says so. `LLM_ENV_KEYS` lists what a process that starts the
    editor as a job child has to pass on; the model call runs in that process, not in a worker.
23. **Default ids for openai and ollama are unverified guesses** (no key, no network here); set
    `MAESTRO_MODEL` if one is not served. Anthropic's are the ones already in use.
