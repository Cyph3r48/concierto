# Concierto

A local studio for making vertical UGC video ads, with a built-in AI editor called **Maestro**.

You start with a product brief. Concierto helps you research ads that work, write scripts, generate an original presenter and product shots, generate talking clips, add voice and music, and assemble a rough 9:16 cut. Maestro, a crew of AI agents, then edits that cut, or any video you import, into a finished ad.

Concierto runs on your own machine. It is single-user and listens only on `127.0.0.1`.

> This repository is private. Do not publish it, fork it publicly, or push it anywhere except `origin`.

Concierto is built on Machina's open-source UGC Studio (MIT). The original copyright and license are kept in [`LICENSE`](LICENSE) and in each skill's `LICENSE`.

## What is in it

| Part | Where | What it does |
|---|---|---|
| Studio app | `apps/studio` (React 19, Vite) and `src/` (Bun, SQLite, FFmpeg) | The six steps: Research, Script, Images, Clips, Audio, Montage. Also the Maestro tab, Settings, and the job queue. |
| Maestro editor | `packages/editor` | The agents (Archivist, Story Editor, Cutter, Captioner, Critic, run by a Director), the cut list, captions, the vertical reframe, and the render. It edits a bundle offline. |
| Control Room | `packages/control-room` | The three.js bot crew that acts out an edit while it runs. It is the face of the Maestro tab. |
| Bundle format | `packages/bundle` | `ugc-bundle/1`: the hand-off between a project and the editor (media, tracks, captions, render). |
| Agent skills | `skills/` | Four `SKILL.md` workflows from upstream: teardown, ref-to-prompt, scriptwriter, montage. |

## Set up

You need:

- [Bun](https://bun.sh) 1.2 or later
- `ffmpeg` and `ffprobe`
- [`uv`](https://docs.astral.sh/uv/), which Maestro and Research use to transcribe speech
- Chromium (for the end-to-end checks only). Set `CHROME_PATH=/usr/bin/chromium`.

```bash
bun run setup            # installs with --frozen-lockfile --ignore-scripts, then builds the UI
bun run setup:speech     # once, while online: downloads speech recognition for Maestro and Research
bun run start            # http://127.0.0.1:7777
```

Generation and research need a VidLab and an Apify key: paste them in Settings, under Studio services. A key in `.env` (copy `.env.example`) wins over a saved one.

To work on the UI with live reload, keep `bun run start` running and run `cd apps/studio && bun run dev`, then open http://127.0.0.1:5174. Vite forwards API calls to port 7777.

## Check your work

```bash
bun run typecheck        # every package and the UI
bun test                 # the whole suite, about 2-4 minutes
bun run e2e:offline      # the real app in headless Chromium, with no network and no keys
```

The scripts in `scripts/e2e/` take screenshots of the real built app: `settings-shots.ts`, `ollama-shots.ts`, `finish-shots.ts` and `maestro.ts`. Run each with `bun run scripts/e2e/<name>.ts <outDir>`.

## Maestro

The Maestro tab (`/maestro`) is the editor. Each edit is an `edit-run` job in the same queue as everything else.

- **From a project:** on the Montage step, **Send to Maestro** exports the Montage as a bundle and queues an edit. The result comes back to Montage labelled **from Maestro**.
- **From your own video:** on `/maestro`, import a video, write a brief and pick a style pack. The `ugc-vertical` pack outputs 1080 × 1920 and crops wide footage to follow the speaker.
- **Find clips in a long video:** on `/maestro`, choose **Find clips** and import a video of up to 4 GB. A `clip-find` job listens to it once and lists the moments that stand on their own. You can choose how long the clips should be. Tick some and each becomes an ordinary edit of that part. Research has a **YouTube** tab to look for videos to clip (a free YouTube Data API key in Settings). Concierto never downloads from YouTube: you add a file you have the right to use.
- **Watching it:** `/maestro/<job>` shows the crew working live, then the result, the Critic's score and any notes.
- **Simulate** (the default) uses a scripted model. It is free, offline and needs no key. Use it for anything that is not about model quality.
- **Live** runs each agent on the provider and model chosen for it in **Settings** (`/settings`). One edit can mix providers.

Live providers:

| Provider | Cost | How it connects |
|---|---|---|
| ChatGPT subscription | Your plan's limits | Through the Pi coding agent. Sign in once with `pi auth login openai-codex`. |
| Ollama Cloud | Your plan's limits | `https://ollama.com/v1` with an Ollama API key, or through the signed-in Ollama app. |
| Local model | Free | An Ollama model on this machine. Settings can download one. |
| Pi | Your Pi login | The Pi coding agent's own provider. |
| Claude, OpenAI | Per call | An API key. A live edit asks you to approve up to $2 first. |

Settings saves choices and keys in `data/settings.json` (mode 0600, not in git). Keys are never sent back to the browser. A variable in the environment or `.env` wins over the saved value. `packages/editor/README.md` lists every variable.

Not every model can do every job. Each agent must answer in a fixed JSON shape, and some models ignore it. In testing, `gpt-oss:120b` and `gpt-oss:20b` failed as the Captioner, and `kimi-k3.1-pro` passed.

How an edit ends:

- The best-scoring draft ships, even if a later rework scored lower.
- If an agent fails after at least one draft was reviewed, Maestro finishes with the best draft and marks the job **Finished early**.
- A live edit refuses to start if a provider is not ready or speech recognition is not downloaded.

## Export a bundle

```bash
bun run src/cli.ts export-bundle <project> [--out DIR]
```

This writes a `ugc-bundle/1` folder with the source media, the rendered MP4, captions as SRT, and `manifest.json`. `packages/bundle/README.md` describes the format and the importer's rules.

## Security

Outbound traffic, credential handling, and the open items are in [`SECURITY.md`](SECURITY.md). In short:

- The server answers only loopback and refuses writes from foreign origins.
- Each key is sent only to its own provider.
- Render, probe and speech workers run with no network and no keys.

## Repository layout

```text
concierto/
├── AGENTS.md               # rules for every coding agent working here
├── apps/studio/            # the UI
├── packages/bundle/        # ugc-bundle/1
├── packages/editor/        # Maestro's editor
├── packages/control-room/  # the bot crew
├── src/                    # server, jobs, CLI
├── skills/                 # upstream agent skills
├── scripts/                # e2e checks, screenshot drivers, audits
├── docs/
│   ├── BACKLOG.md          # known gaps and next work
│   ├── design/BRIEF.md     # the design brief
│   ├── screenshots/        # upstream screenshots
│   └── visuals/            # upstream diagrams
└── data/                   # local state: database, settings, edits (not in git)
```

## License

MIT. See [`LICENSE`](LICENSE). Concierto is built on the open-source UGC Studio by [Machina](https://x.com/EXM7777).
