# Backlog

Known gaps and next work, by lane (see [`AGENTS.md`](../AGENTS.md)). When you finish an item, delete it in the same commit. When you find a new gap, add it here.

## Engine

### Maestro quality

- **Burned-in lower-thirds.** In 9:16, a source's name banner gets cropped to a strip with partial text, and captions overlap it. Detect it (the Archivist's bottom-band motion is a start) and either move the captions or keep it out of the crop.
- **The Critic is strict about tight crops.** On a close-up, `speaker-in-frame` tickets ears at the edge and adds rework rounds. Tune the rubric line in `stylepacks/ugc-vertical.json`, then re-run the Critic with the final wording (not yet done).
- **The reframe is render-only.** `ugc-bundle/1` items have no crop or transform field, so a result bundle cannot carry the crop. Add an optional transform if the Studio ever re-renders from tracks.
- **No panning inside a clip.** The crop has one horizontal position per clip and no vertical position. Two people in one shot, or a shaking camera, pull it toward the middle.
- **A simulated edit of caption-less footage still runs real speech recognition.** Simulate is meant to need nothing. Either skip it in simulate or accept that it needs `setup:speech`.

### Providers

- **Unchecked model names.** The OpenAI model IDs in `PROVIDER_TABLE` (`llm-config.ts`) are guesses. Check them against the live model list when someone has a key.
- **Never run live:** Claude and OpenAI with an API key. Only stand-ins have tested them.
- **Ollama Cloud free-tier limits** are unknown. A long edit makes about 15-25 calls.

### Studio and security


- **VidLab generation has never run live.** It needs paid credit. Before going live, add the VidLab storage host and the media CDN hosts to the downloader allowlist, and finish the open items in `SECURITY.md`.

## Integration

- **The job page log shows server file paths.** Strip or shorten them before display.
- **"Remove saved key" in Settings discards unsaved edits** elsewhere on the page.
- **Control Room strip after a restore.** When an older draft ships, caption and cut marks from the dropped drafts stay on the strip. Only the EDL is re-announced.

## Design

The design brief is [`design/BRIEF.md`](design/BRIEF.md). Unchecked so far:

- The light theme, on every screen.
- Narrow and mobile layouts.
- Fonts: `tokens.css` names Space Grotesk, but no font file ships.

## Tests

- Some tests leave small folders in `/tmp` (`vidlab-test-*`, cue dirs). The editor tests clean up after themselves (`packages/editor/test/helpers.ts`), and the others should too.

## Requests between lanes

Add a line here when your task needs a change in another lane: what you need, why, and which screen or file it is for.

- **For Integration: show each agent's model check in Settings.** Settings' Test should call `probeConfig` (`packages/editor/src/probe.ts`) and show each agent's result. `LLMTestResult` in the contract gains per-agent results, `testLLMRoute` fills them, and `ModelSettings.tsx` renders them.
- **For Integration: Studio provider keys in Settings.** The engine half is done: VidLab, Apify and ElevenLabs keys can be saved in the settings file (`src/lib/studio/provider-keys.ts`), but no route or screen saves one. Add a `GET|PUT` route (`describeProviderKeys(app.settings.providerKeys())`, `app.settings.updateProviderKeys(parseProviderKeyPatch(body))`; `SettingsError` carries the status; inject the env lookup in tests), its contract type, and a write-only key field per provider on the Settings page, as the model keys have. Then update `README.md` and `.env.example`, which still say `.env`.
- **For Design: the Control Room stays black after a lost WebGL context.** It went black once during a live edit (2026-12-21) and came back on reload. `scene.js` has no `webglcontextlost` / `webglcontextrestored` handler; rebuild the scene on restore. Cause unconfirmed.
- **For Integration and Design: show an unreviewed finish.** A job that shipped a draft no Critic reviewed has `score: null` and `finished_early` set (and its `job.done` event has `score: null`). The job page should say "not reviewed" instead of a score, and the Control Room's end line (`room.js`) reads `score null` today.
