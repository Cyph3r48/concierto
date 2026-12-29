# Design brief: Concierto

This is for the design agent (Astra). Read [`AGENTS.md`](../../AGENTS.md) first: it sets the rules, your lane, and the checks to run.

## The job

Concierto works. Every screen is wired to a real server, and the tests prove it. The look is still the plain first pass. Your job is to give Concierto its visual identity and polish every screen **without changing what any screen does**.

Concierto is a studio for making short vertical video ads. The person using it is a brand operator or a solo creator. They want it to feel like a professional creative tool, calm and fast, not like an admin dashboard. The Maestro bot crew is the face of the product, so the app around it should feel like a home for them.

## What you may change

- `apps/studio/src/styles/**`: all the CSS, including the tokens.
- The markup and layout of the components in `apps/studio/src/**/*.tsx`: wrappers, order, class names, icons, empty states, wording of labels and help text.
- `packages/control-room/src/**`: the bots' look (`crew/`), the room, lighting and effects (`stage.js`, `world.js`, `fx.js`), and `control-room.css`.
- New local assets: fonts, icons, images. Serve fonts from the app. Do not load them from Google Fonts or any CDN, because the app must work offline. Right now `tokens.css` names Space Grotesk, but no font file ships, so the system font shows.

## What you must not change

- What a screen does: its data, actions, routes, or the API calls it makes.
- `apps/studio/src/lib/contract.ts`, `api.ts`, `store.ts`, `router.ts`, and anything in `src/` or `packages/editor`.
- Accessibility: keep labels on every control, a visible focus style, keyboard reachability, and text contrast of at least 4.5:1. Labels must never be smaller than 13 px, and controls must be at least 44 px tall (the rule in `styles/app.css`).
- The hooks the end-to-end checks use (below). If you rename one, update the check in the same commit.

If a design needs a behaviour change, such as a new field or a different flow, add it to `docs/BACKLOG.md` under "Requests between lanes" and design around today's behaviour.

## Screens

The full route list is at the top of `apps/studio/src/lib/router.ts`.

| Screen | Route | Main files | Notes |
|---|---|---|---|
| Projects home | `/` | `steps/home/`, `styles/steps/home.css` | Campaign list and progress across the six steps. |
| Research | `/p/<key>/research` | `steps/research/`, `styles/steps/research.css` (the largest file) | TikTok, Instagram and Pinterest feeds, teardowns, moodboard, UGC Formats examples. |
| Script | `/p/<key>/script` | `steps/script/` | Brief and three script variants. |
| Images | `/p/<key>/images` | `steps/images/` | Generated presenter and product images, with locking. |
| Clips | `/p/<key>/clips` | `steps/clips/` | Generated video takes and comparison. |
| Audio | `/p/<key>/audio` | `steps/audio/` | Voice and music, waveform. |
| Montage | `/p/<key>/montage` | `steps/montage/` | Rough cut, captions, export, Send to Maestro, and the "from Maestro" result. |
| Maestro queue | `/maestro` | `maestro/MaestroPage.tsx`, `NewEditForm.tsx`, `ProviderStatus.tsx`, `styles/maestro.css` | New edit form, past edits, and which model each agent uses. |
| Maestro job | `/maestro/<job>` | `maestro/MaestroPage.tsx`, `CrewStage.tsx`, `EditJobStatus.tsx`, plus the Control Room | The crew live, then the result video, score, notes, and "Finished early" or "Stopped" states. |
| Settings | `/settings` | `settings/`, `styles/settings.css` | Connections (one card per provider), Agents (one model picker per agent), Speech recognition. |
| Shell | every page | `app/Topbar.tsx`, `Stepper.tsx`, `JobsDrawer.tsx`, `CostChip.tsx`, `ProjectSwitcher.tsx` | Top bar, the six-step stepper, jobs drawer, spend chip, theme toggle. |

Projects need generation keys to fill up with real content, so most project screens look empty on a fresh machine. The Maestro and Settings screens work fully without keys. Use simulate mode for Maestro.

## The crew

Six bots act out an edit. `packages/control-room/src/crew/crew.js` defines each one.

| Bot | Agent | What it does on stage |
|---|---|---|
| Maestro | Director | Conducts the crew and hands work along |
| Reel | Archivist | Pulls clips from the footage and tosses them on |
| Plot | Story Editor | Plants beat flags and draws the story arc |
| Snip | Cutter | Slices the strip; offcuts tumble away |
| Quill | Captioner | Types captions that float down into place |
| Lens | Critic | Scans the cut and stamps tickets |

They are plush-toy bots, about 64 px tall by default (the `botpx` prop). The scene follows the job's events, which `packages/control-room/README.md` describes. Keep the scene readable at that size, and keep it running smoothly on this machine (Intel integrated graphics).

## Hooks the checks use

The end-to-end scripts in `scripts/e2e/` and `scripts/offline-e2e.ts` find elements by these. Keep them, or change the script with them:

- `form[aria-label='New edit']` and its inputs and checkbox
- `.maestro-row`, `.maestro-agents li`, `.maestro-provider`, `.maestro-render`, `.maestro-phone video`
- `.cr-stage`, `.cr-phase`, `.cr-panel`, `.cr-clock`
- `#llm-role-critic` and the `optgroup`s in the agent pickers
- `.llm-pull [role=progressbar]`, `section[aria-labelledby=speech-title] [role=progressbar]`
- `.wordmark`, `.tab.is-current`

## Themes

Dark is the default. Light applies when the root element lacks the `dark` class, and the toggle sits in the top bar. Every colour, radius, shadow and easing comes from the tokens (`--aiops-*` in `styles/tokens.css` and `--studio-*` in `styles/studio/tokens.css`). Component CSS should only state measures. Both themes must look finished. The light theme has never been checked.

The comment at the top of `tokens.css` points to `docs/design/aiops-design-rules.md`, which does not exist in this repository. Replace that comment with a pointer to the design rules you write, below.

## How to work

1. Run the app: `bun run start` on your own port (for example `bun run src/cli.ts start --port 7790`), and `cd apps/studio && bun run dev` for live reload. Do not use port 7777, which is the owner's server.
2. For a populated Maestro screen, start a simulated edit from `/maestro` with any short video that has speech. A free test clip is at `~/Videos/concierto-test/stephen-wolff-interview.webm`.
3. Capture screens with the drivers: `bun run scripts/e2e/settings-shots.ts <dir>`, `finish-shots.ts`, `ollama-shots.ts`. They run the real built app, so run `bun run build` first.
4. Work in your own branch and worktree (`design/<task>`), in small commits, one area at a time: tokens and type first, then the shell, then Maestro and Settings, then the six steps, then the crew.

## Deliverables

- `docs/design/DESIGN.md`: your design rules. Palette, type scale, spacing, components, motion, and do's and don'ts, so later work stays consistent.
- The restyled app, merged screen by screen, with all checks green.
- Before and after screenshots of each screen, in both themes, for the owner to review. Keep them outside the repo, or under `docs/design/shots/` if they are small.
