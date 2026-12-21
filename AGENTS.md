# Working on Concierto

This file is for every coding agent working in this repository (Claude Code, Pi, Astra, or any other). Read it before you change anything. [`README.md`](README.md) says what the app is and how to run it.

## Hard rules

- **The repository is private.** Push only to `origin`. Never make it public, fork it, mirror it, paste its code into a public service, or push it anywhere else.
- **No credentials anywhere.** Never read, print, log, commit or copy a key, token or password. Do not read `data/settings.json` or `.env`, and never read `~/.pi/agent/auth.json`. The owner types keys into Settings, never into a chat.
- **Installs:** use `bun install --frozen-lockfile --ignore-scripts` only. Never add `trustedDependencies`. Do not add a dependency unless the task needs one, and say why in the commit.
- **Paid calls:** never call Claude or OpenAI with an API key. For live model checks use the ChatGPT subscription (Pi) or Ollama Cloud. Simulate mode covers everything else.
- **Security boundaries stay in place.** Loopback only, foreign-origin writes refused, each key sent only to its own origin, and redirects refused on authenticated calls. Render, probe and speech workers run with no network and no keys (`packages/editor/src/proc.ts`), and `llm-openai.ts` is the only editor file that calls `fetch`. Tests guard these. If a test in this area fails, fix your change, not the test. [`SECURITY.md`](SECURITY.md) explains each rule.
- **Local state stays local.** `data/`, `projects/` and `library/` are gitignored. Never commit them.
- **Commits:** use the repo-local git identity (already set). Write messages as `type(scope): what changed`.

## Lanes

Several agents can work at once. Each one owns a lane and stays in it.

| Lane | Owns | Must not change |
|---|---|---|
| **Design** (Astra) | `apps/studio/src/styles/**`; the look and layout of `apps/studio/src/**/*.tsx`; `packages/control-room/src/**` (bots, room, fx) and `control-room.css` | `apps/studio/src/lib/contract.ts`, `api.ts`, `store.ts`, routes and server code, and what a screen does. See [`docs/design/BRIEF.md`](docs/design/BRIEF.md). |
| **Engine** | `packages/editor`, `packages/bundle`, `src/` (server, jobs, CLI) | The UI's look |
| **Integration** | `apps/studio/src/lib/**`, the API routes and the contract between UI and server | |

If your task needs a change in another lane, write it as a short note in [`docs/BACKLOG.md`](docs/BACKLOG.md) under "Requests between lanes". Do not make the change yourself.

## Branches and checkouts

- Give every task its own branch and its own worktree:
  `git worktree add ../concierto-<task> -b <lane>/<task> main`
  Two agents must never share one checkout.
- Keep `main` green. Merge into it only by fast-forward, after the checks below pass on your branch rebased on the latest `main`.
- Never force-push `main` or rewrite history someone else has pulled.
- The owner's server runs from the main checkout on port 7777. Do not stop or restart it. Start your own server on another port: `bun run src/cli.ts start --port 7790`.

## Before you say it is done

1. `bun run typecheck` is clean.
2. `bun test` passes. It takes 2-4 minutes, so run it once at the end, not after every edit.
3. `bun run e2e:offline` passes (`CHROME_PATH=/usr/bin/chromium`).
4. For a UI change, look at the real screen yourself: use the screenshot drivers in `scripts/e2e/` or a browser on your own port. Check the dark theme (the default) and the light theme.
5. New logic gets a test that fails without it.

`/tmp` is a small 7.7 GB tmpfs that has filled up before. Delete temp folders and renders you create.

## Where things are

| Need | Look in |
|---|---|
| Routes and screens | `apps/studio/src/lib/router.ts` (route list at the top), `apps/studio/src/app/App.tsx` |
| Colours, type, radii | `apps/studio/src/styles/tokens.css` and `styles/studio/tokens.css` |
| Data the UI shows | `apps/studio/src/lib/contract.ts` (types shared with the server) |
| Job kinds | `src/lib/studio/kinds/` (`edit-run.ts` is Maestro) |
| The editor's agents | `packages/editor/src/` (`director.ts` runs the loop) |
| Model providers | `packages/editor/src/llm*.ts`, `src/lib/studio/settings.ts` |
| Style packs (rubric, captions, frame) | `packages/editor/stylepacks/` |
| Known gaps and next work | `docs/BACKLOG.md` |
