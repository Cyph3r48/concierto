# Security baseline

This file records what Concierto may connect to, what was removed from the upstream
code, how the dependencies were reviewed, and the judgment calls made along the way.
It describes branch `security-baseline`, built on upstream commit `833432c`
(tag `baseline-audited`), and branch `bundle-v1` on top of it, which adds the project bundle
(section 10) and closes the gaps step 1 left (sections 4, 8 and 9). Branch `maestro-core` adds the editor core
(`packages/editor`, sections 5, 7, 8, 9 and 12). Upstream's MIT `LICENSE`
is unchanged.

Every claim is marked **measured** (a command or test produced it), **inferred** (reasoned
from code or documents) or **unverified** (not checked; see Open items).

## 1. Allowed outbound destinations

The Studio server binds to `127.0.0.1` and accepts only loopback `Host` and `Origin`
headers. The browser UI loads nothing from another origin (CSP `default-src 'self'`).
Everything below is a call the server or a skill script makes.

| Feature | Destination | Carries a credential | Why | Enforced by |
|---|---|---|---|---|
| Research scrape | `https://api.apify.com` | Apify token | Run the TikTok, Instagram and Pinterest actors | `createAuthedFetch`: one origin, `redirect: "manual"`, a redirect is an error |
| Image, clip, music generation, Studio Assist chat, price quotes | `https://vidlab.ai` (the VidLab API origin, `/v1`) | VidLab key | Provider API | `createAuthedFetch` bound to that origin; `approvedOrigin()` rejects a non-https, credentialed or query-bearing base URL |
| Voice conversion, voice list | `https://api.elevenlabs.io` | ElevenLabs key | Speech-to-Speech and voice catalogue | `createAuthedFetch`, same rules |
| Fetch a finished VidLab file | `vidlab.ai`, `*.vidlab.ai` | **None** | Signed output link, or the link the API's `/content` redirect names | Controlled downloader, source `vidlab` |
| Research covers, images, videos | `*.tiktokcdn.com`, `*.tiktokcdn-us.com` (TikTok); `*.cdninstagram.com`, `*.fbcdn.net` (Instagram); `*.pinimg.com` (Pinterest) | **None** | Public media of an item the operator scraped, shown in the library | Controlled downloader, sources `tiktok`, `ig`, `pinterest` |
| ElevenLabs voice samples | `storage.googleapis.com` under `/eleven-public-prod/` and `/eleven-public-cdn/` only, audio only, 5 MB | **None** | Play a voice before choosing it | Controlled downloader, source `elevenlabs-sample` |
| UGC Formats search and scripts | `https://www.ugcformats.com` (`/api/formats`) | **None** (public, signed out) | Example posts in Research; the search words and pickers are sent | `createAuthedFetch`: one origin, a redirect is an error; 10 s timeout, 2 MB answer limit |
| UGC Formats covers | `ugcformatsmedia.com` under `/covers/` and `/slides/` only, images only, 5 MB | **None** | Show a post's cover; read from a temp folder that is removed, not stored. No video is fetched | Controlled downloader, source `ugcformats` |
| YouTube search | `https://www.googleapis.com` (`/youtube/v3/search`, `/youtube/v3/videos`) | YouTube Data API key, in a header | Find videos to clip in Research; the search words and pickers are sent | `createAuthedFetch`: one origin, a redirect is an error; 10 s timeout, 2 MB answer limit |
| YouTube thumbnails | `i.ytimg.com` under `/vi/` only, images only, 5 MB | **None** | Show a result's picture; not stored | Controlled downloader, source `youtube`. **No video is fetched, and no YouTube video host may be added:** its terms do not allow downloading. The user imports a file they have the right to use |
| Skill script `ref_to_prompt.py` | `https://vidlab.ai/v1/` | VidLab key | Vision call that turns a reference image into a prompt | `https://vidlab.ai/v1/`-only check, no-redirect opener, no base-URL override |
| Skill script `teardown.py` | `https://vidlab.ai/v1/` | VidLab key | Vision call that breaks a local reference video down | Same |
| Montage (engine, renderer, ffmpeg) | **none** | none | Local files only | Minimal environment (no keys, no proxies, Hugging Face offline); the renderer resolves no host names and aborts every request that is not `file:`, `data:` or `blob:` |
| Everything else | **none** | | | |

Where each host came from, and how well it is verified:

- `api.apify.com`, `vidlab.ai`, `api.elevenlabs.io` are the providers' documented API hosts
  (**inferred** from their docs and the code that already used them).
- **VidLab storage host: unknown.** VidLab's OpenAPI document (`docs.vidlab.ai/openapi.json`,
  fetched during this work) says `GET /v1/generations/{id}/content` answers `302` to a signed
  link and `outputs[].url` is a signed link valid six hours. It names no storage hostname.
  Only `vidlab.ai` and `*.vidlab.ai` are allowed. If live output lands on another host, the
  download fails with a message naming the host; add that one host to `SOURCES.vidlab` after
  checking it. **Unverified against a live account.**
- The TikTok, Instagram and Pinterest CDN suffixes are the domains those platforms are known to
  serve media from (**inferred**; two of them were confirmed only at the level of who owns the
  domain). They were not checked against real Apify output, because no provider is connected.
  `tiktokv.com` was left out on purpose. Media the actors host themselves (an Apify key-value
  store link) is not allowed; if an actor returns those, the item is marked unavailable and
  the operator imports a local file.
- The ElevenLabs sample host pattern is **partly verified**: third-party sources show
  `storage.googleapis.com/eleven-public-prod/premade/voices/...`; ElevenLabs' own docs were not
  checked. The allowlist is pinned to those two bucket paths so the shared Google host does not
  open the whole of Google Cloud Storage.
- `www.ugcformats.com` and `ugcformatsmedia.com` were checked against the live API on 2026-12-29
  (**measured**): search, one post and its cover answered signed out. The API is the site's own, not a
  documented contract, so it can change; a post that no longer parses is left out. Their terms: watch
  there and link back, do not download or reuse videos.

- `www.googleapis.com/youtube/v3` is Google's documented API (**documented**; not yet run with a real key).
  `i.ytimg.com` is where its answers say thumbnails are (**inferred**).

## 2. The controlled downloader

`src/lib/studio/net/`. Every server-side fetch of remote media goes through it; there is no
other path. It has no parameter for a credential, so a file request cannot carry one.

- **Per-source allowlists** (`policy.ts`, `SOURCES`): hosts (exact, `*.suffix`, or host plus path
  prefix), media kinds, a size limit, whether links are signed.
- **URL rules**: `https` only, port 443 only, no embedded user or password, no IP literals
  (decimal, hex and octal forms are normalized by the URL parser before the check).
- **Resolve, then reject**: the host is resolved once per hop. If any answer is loopback,
  private, link-local, CGNAT, multicast, reserved, documentation, metadata (`169.254.169.254`),
  IPv6 outside `2000::/3` or in a special block, or any IPv4-mapped IPv6 address, the host is
  refused before a socket opens.
- **Connect to the validated address**: Bun's `fetch` cannot pin an address, so the transport
  (`transport.ts`) opens `node:tls` to the checked IP with `servername` set to the host name and
  speaks HTTP/1.1 itself. The certificate is verified against the host name, not the IP. A DNS
  answer that changes after the check cannot change where the connection goes.
- **Manual redirects**: the full rule set runs on every hop (allowlist, scheme, port, resolve and
  reject). At most 4 hops, a loop is refused, a redirect to a sign-in path is reported as
  sign-in required, and a relative `Location` resolves against the current URL first.
- **Timeouts and size**: 15 s to response headers, 120 s in total; the body is counted as it
  streams and the download stops at the source's limit, before the final write.
- **Type check**: magic bytes decide the type (`detectType`); a declared content type is only a
  hint. A sign-in HTML page, a JSON error or the wrong kind of media is rejected.
- **No partial files**: the body goes to a temporary file in the destination directory and is
  renamed into place only after every check passes.
- **HLS and DASH are rejected** (playlist or manifest content, `.m3u8`, `.mpd`).
- **Signed sources**: a 403 or 410 from a signed source means the link expired, not that access
  is denied; the error says so and nothing is resubmitted.
- **Injectable**: `createDownloader({ resolve, transport, sources, ... })`. Tests pass a
  controlled resolver and a fixture transport; no test opens a socket to an outside host.
- **Preview URLs**: the library's wire format carries local asset URLs, never a remote media
  address (`media.test.ts` asserts a CDN host does not appear in it).
- **Render workers** open local assets only (section 4).

Credentialed calls (`net/authed-fetch.ts`) are the other half: the client is bound to one
exact https origin, refuses any other URL before sending, sends `redirect: "manual"`, and
throws `RedirectRefused` on any 3xx. VidLab file retrieval reads the `/content` redirect
itself, resolves a relative `Location` against the API URL, and hands the link to the
downloader as a fresh request with no `Authorization`.

## 3. What was removed

| Removed | Where | Why |
|---|---|---|
| Browser-cookie access: the `yt-dlp --cookies-from-browser chrome` retry and its fallback chain | `research/download.ts` | Reads the operator's logged-in browser session |
| `yt-dlp` as a general URL downloader (app and skills) | `research/download.ts`, `skills/ugc-teardown` | Fetches any URL with no host policy |
| `fetch(..., redirect: "follow")` image download with a spoofed browser user agent | `research/download.ts` | Followed redirects anywhere |
| Redirect-following Python fallback that could forward the VidLab key | `skills/ugc-ref-prompt/scripts/ref_to_prompt.py` | Key could reach a redirect target. Generation and download now go through `bun run src/cli.ts image` |
| `VIDLAB_BASE_URL` override in the skill scripts | both Python skill scripts | Let the key be pointed at another host |
| Gemini provider and `GEMINI_*` settings | `skills/ugc-teardown` | Not an approved provider; its key travelled in the URL |
| `curl` call to ElevenLabs, `.env` read, and the offline/convert switches | `montage.py`, `montage/engine.ts`, `montage/build.ts` | The engine now has no network path; conversion runs only as the explicit Convert job through the TypeScript adapter |
| `curl -L` in the montage skill's reference notes | `skills/ugc-montage/references/editing-guide.md` | Followed redirects with the key |
| `STUDIO_TUNNEL_HOST`, `STUDIO_ALLOW_HOST`, the trycloudflare remote-access section | `local-app/http.ts`, `ui/http.ts`, README, `.env.example` | Opened the loopback-only guard to a public host name |
| Google Fonts links and the CSP allowances for them | `apps/studio/index.html`, `ui/static.ts` | The UI made a third-party request on every load |
| Provider keys in the montage engine's environment | `montage/engine.ts` | The engine now gets only paths, locale and offline flags |

`src/lib/studio/no-bypass.test.ts` fails if cookie options, browser profile paths, `yt-dlp`,
curl/wget subprocesses, redirect-following fetches, tunnel overrides, a base-URL override or a
third-party host return in shipped source, skills, README or `.env.example`.

## 4. Behavior changes to know about

- A public fetch that is refused (401, 403, 429, sign-in page, expired link, host not allowed)
  does not fail the job. The item keeps its link, caption and notes; `media_status` and
  `media_note` (columns added by migration 4) say what happened and what to do:
  `bun run src/cli.ts import-media <item-id> <file>`. Statuses: `unauthorized`, `forbidden`,
  `rate_limited`, `sign_in_required`, `not_found`, `expired`, `blocked`, `unusable`,
  `unreachable`, `no_source`.
- Transcribe and teardown on an item with no media file fail with that status text.
- The UI uses system fonts instead of Google Fonts.
- Remote access through a tunnel no longer exists.
- **Library items with unavailable media show it.** The feed tile, the vertical player and the
  Pinterest lightbox say "Media unavailable", show the item's `media_note`, and offer **Import a
  local file**. The button sends the chosen file's bytes to `POST /api/library/items/:id/media`
  on this server, which runs the same `importLocalMedia` operation as `import-media`: the type is
  read from the bytes, must match the item, the size limit is 500 MB, and the file is copied in by
  an atomic rename. The upload goes to a temporary file in `library/.incoming` that is removed
  afterwards. Nothing is sent anywhere else.
- **The owner's product photos.** `POST /api/projects/:key/assets/:assetId/photo` takes one JPEG, PNG or
  WebP of at most 40 MB, for a product or a prop. The type is read from the bytes and ffmpeg is held to
  that one reader. Only a fresh encode is kept, with no metadata: phone photos carry GPS, and this file is
  later uploaded to VidLab. The original goes to a temporary file outside the project that is removed afterwards.
- **Script revisions.** Each Script save that changes the text appends a revision (`r1`, `r2`, ...)
  with a content hash to `project.json`; earlier revisions are kept. A variant (`main` today)
  points at a revision and follows the latest. A project saved before this gets its script as `r1`.
- `importManifest` refuses a `local_file` or `proxy_file` that is absolute, uses `..` or a
  backslash, is a directory, or reaches outside the manifest folder through a link. The item is
  imported without that file and the report lists it under `refused`.
- `bun run src/cli.ts export-bundle <project>` and `POST /api/projects/:key/export-bundle`
  write a project bundle (section 10).

## 5. Dependency and build-script review

Done before installing (**measured** from `package.json`, both `bun.lock` files, the
`Dockerfile`, and the installed trees after `bun install --frozen-lockfile --ignore-scripts`):

- Root: 5 packages, none declares an install-time script.
- Root, after the editor package (`packages/editor`) was added: `workspaces: ["packages/*"]` and
  one new runtime dependency, `@anthropic-ai/sdk@1.23.0` (the editor's live model client), with
  7 transitive packages: `@opentelemetry/api`, `json-schema-to-ts`, `@babel/runtime`,
  `ts-algebra`, `standardwebhooks`, `@stablelib/base64` and `fast-sha256`. **Measured** by
  reading each installed `package.json`: none declares `preinstall`, `install` or `postinstall`,
  none ships a `binding.gyp`. `standardwebhooks@1.3.0` declares `prepare: npm run build`, which
  a registry install never runs, and Bun runs no dependency script here anyway. The SDK ships a
  `bin` (`anthropic-ai-sdk`) that nothing calls. The `bun.lock` change is that one dependency
  tree plus the two workspace entries. `bun install --frozen-lockfile --ignore-scripts` still
  reports 0 untrusted dependencies, and **no `trustedDependencies` was added**. Bun links
  workspace dependencies under `node_modules/.bun`, which `scripts/lifecycle-scripts.mjs` did
  not look into before; it does now. The SDK is loaded only by the live model call
  (`packages/editor/src/llm.ts`), never by an offline run.
- `apps/studio`: 41 top-level packages (lockfile). Two declare install-time scripts:
  - `esbuild@0.25.12`, `postinstall: node install.js`. It checks the platform binary and can
    download one from the npm registry. The platform package `@esbuild/linux-x64` is already
    installed from the lockfile, so the build does not need it.
  - `rollup@4.68.8`, `prepare: husky && ...`. Runs only when building the package from a git
    checkout, not for a registry install.
- `bun pm untrusted` reports 0 untrusted dependencies with scripts after install. Bun 1.4.5 does
  not run lifecycle scripts of dependencies unless they are listed in `trustedDependencies`;
  **none were added**, and `bun run setup` and the Dockerfile also pass `--ignore-scripts`.
- `vite build` succeeds without either script (**measured**).
- `bun run audit:scripts` (`scripts/lifecycle-scripts.mjs`) lists installed packages that declare
  `preinstall`, `install`, `postinstall`, `prepare` or ship a `binding.gyp`, for the next reviewer.
- Install commands use `--frozen-lockfile`: the lockfile decides the versions.
- `@types/bun` is `latest` in `package.json`; the lockfile pins what is installed. Pin it when
  convenient.
- Docker: `.dockerignore` keeps `.env`, `data`, `projects`, `library`, `.git` and `node_modules`
  out of the build context. The base image is still the floating tag `oven/bun:1-debian`
  and the container runs as root (open items).

## 6. How to run the suites

```
bun install --frozen-lockfile --ignore-scripts     # root
cd apps/studio && bun install --frozen-lockfile --ignore-scripts && bun run build && cd ..
bun run typecheck
bun test                                           # all suites, offline
bun run e2e:offline                                # fixture campaign inside a no-network namespace
bun run audit:scripts                              # install-time scripts, for review
```

| Suite | Covers |
|---|---|
| `net/policy.test.ts` | URL rules, address classes (fix 3) |
| `net/downloader.test.ts` | Approved media, non-public addresses, address change between check and connect, off-list redirect, invalid content, oversize, HLS/DASH, atomic write (fix 3) |
| `net/transport.test.ts` | Real local TLS server: pinned address, SNI, certificate name check |
| `research/media.test.ts` | 401, 403, 429, sign-in page, sign-in redirect give a status with no cookie fallback; synthetic browser profile never opened (inotify) and no `Cookie` header; public download and local import succeed (fix 1) |
| `providers/vidlab.test.ts` | Direct output, signed link, relative redirect, cross-origin redirect, disallowed host, downgrade, expired link, redirect loop; key only on the API origin; no secret in logs, job rows or files (fix 2) |
| `net/authed-fetch.test.ts` | Apify, ElevenLabs, Assist redirects refused; voice sample through the downloader |
| `skills-redirect.test.ts` | Both Python scripts refuse a redirect and a foreign URL (loopback server) |
| `no-bypass.test.ts` | The removed paths stay removed |
| `montage/*.test.ts` | Engine environment; caption cue export; bundle export (round trip, no secrets in the manifest, revisions, refusals, the API route) |
| `packages/bundle/test/*.test.ts` | The importer against hostile bundles, and write, validate, reconstruct |
| `packages/editor/test/*.test.ts` | The editor core: worker environment, import and export of bundles, caption mapping, the job runner (planted key reaches no file, malformed model answer saves nothing, a refused result means no `job.done`), the SceneEvent stream check, no network code in the sources |
| `research/import-manifest.test.ts` | `local_file` containment (`..`, absolute, backslash, symlink, directory) |
| `research/import-api.test.ts` | The UI's import route: refused files leave nothing behind, a real clip becomes playable, origin check |
| `project-edits.test.ts` | Script revisions, variants, a project from before revisions, the Script step's save over HTTP |
| `db-migration.test.ts` | A copy of a baseline-schema database and a baseline `project.json` migrate with rows, links and file references intact |

Fixtures use a controlled resolver, fixture transports and dummy credentials. The only socket
tests open is `127.0.0.1` on an ephemeral port (TLS test, redirect test), closed afterwards.

**Fail-without-fix check (measured).** Each fix was undone in place, the suite run in a
no-network namespace, and the file restored:

- Fix 3: removing `assertPublicAddresses` from the downloader fails 14 tests in `downloader.test.ts`.
- Fix 1: adding a `Cookie` header to downloader requests fails 6 tests in `media.test.ts`
  (including the synthetic-profile test). Restoring the unfixed `research/download.ts` fails
  3 tests in `no-bypass.test.ts` (cookie option, yt-dlp, redirect-following fetch). The unfixed
  download code itself was not executed, since it reads the browser profile of whoever runs it.
- Fix 2: setting the authed client to `redirect: "follow"` fails 2 tests; restoring the unfixed
  `ref_to_prompt.py` fails 3 tests in `skills-redirect.test.ts`.

**Mutation check of the bundle importer (measured).** `bun run scripts/mutation-check.ts` breaks
the importer one rule at a time (31 mutants: absolute paths, `..`, backslashes, the ASCII
allowlist, case and Unicode folding, symlinks, hard links, FIFOs, the real-path check, the entry,
total and per-file caps, trim bounds, inverted trims, fades, cue bounds, item and cue ordering,
fractional times, the range check, schema version, missing and wrong timebase, duplicate ids,
unknown assets, path collisions, the magic-byte kind, the checksum, the SRT comparison) and runs
the bundle tests against each. All 31 are killed. Mutants that disable a defence which exists in
two layers (symlinks, hard links, FIFOs) remove both layers. The check also found one equivalent
mutant (a missing timebase is also caught by the "wrong timebase" branch), so that mutant
removes both branches.

**`importManifest` fix (measured).** Replacing `fileInside` with the old `join(root, rel)` makes
`import-manifest.test.ts` fail: the suite's setup throws when it tries to link a directory into
the library. The test that no outside bytes land in the library was not seen failing by itself.

## 7. Offline end-to-end

`bun run e2e:offline` (`scripts/offline-e2e.sh`) starts `scripts/offline-e2e.ts` under
`unshare -rn`: a new user and network namespace, so the process sees only a loopback device
and has no route out. It needs no sudo.

After the Montage the run executes the `export-bundle` command, validates the bundle with the
importer, reconstructs the tracks and compares them with the engine's `timeline.json` (track
order, clip start and length, audio alignment, caption timing and text, canvas, frame rate). It
also refuses a copy whose asset path is `../../../etc/passwd`, and checks the saved script is
revision `r1`. All of that runs inside the same no-network namespace.

After that the run executes the editor (`bun packages/editor/src/cli.ts edit <bundle> --simulate`),
which imports that bundle, cuts it with the scripted model (no key) and writes a result bundle.
The script then validates the result with the importer, compares its trims and audio alignment
with the editor's final EDL in `state.json`, recomputes the caption timing itself from source time
and the EDL, measures the render independently (1080x1920 H.264/AAC, -14 LUFS +/- 1), checks that
the manifest holds no host path, URL or key, and checks `events.ndjson` (starts `job.start`, ends
`job.done`, known kinds, handoffs before work, spans inside the cut, render progress). All of it
runs in the same no-network namespace.

Last, the run starts the Studio's own server in that process and does what the Maestro tab
does: `POST /api/projects/<key>/maestro` (Send to Maestro, simulate) queues an `edit-run` job that
runs the editor as a child, and the script follows it on `GET /api/events` (every SceneEvent must
arrive once, in order, and form a valid stream), checks the render the app serves and that the
Montage render is byte-identical afterwards. It then opens the built app in headless Chromium
that can resolve no host but `127.0.0.1`, and checks `/maestro`, the Montage step ("from
Maestro"), the job page with the three.js crew and the Jobs drawer, that the page made no request
to any other origin, and that the browser logged no error. `--shots DIR` saves screenshots.
Needs `bun run build` in `apps/studio`, `chromium` and `playwright-core`.

What that proves: if any step had tried to reach a host, it would have failed with no route
or no DNS and the run would have failed. The script prints the interface list from
`/proc/net/dev` (only `lo` inside) and, as a negative control, makes one outbound request that
must fail. It also counts `fetch()` calls (0). What it does not prove: that the same code
never reaches out when a network exists; for that, section 1 and the tests apply.

The run (**measured**, this machine): 1080x1920 H.264/AAC MP4, 6.87 s, integrated loudness
-14.0 LUFS by an independent `ebur128` measurement (target -14 +/- 1), true peak -9.2 dBFS,
6 caption cues exported to `final/captions.srt` and `final/captions.json`.

The editor's result in the same run (**measured**): revision 2, `producedBy: "editor"`, 1080x1920,
-13.9 LUFS, true peak -9.2 dBFS, 3 clips with their audio, 7 caption cues, 139 scene events, and
the importer reports no errors on it. This used the scripted model, not a live one.

## 8. Decisions

Where the specification was ambiguous or could not be met, the safer reading was taken.

1. **HLS and DASH are rejected**, not checked per segment. A manifest turns one validated URL
   into many unvalidated ones. Unsupported media falls back to local import.
2. **Signed-link expiry** (403 or 410 on a signed source) is a recoverable `output_expired`
   error. The same paid generation is asked for a fresh link; nothing is submitted twice.
3. **Gemini removed** from the teardown skill rather than routed through an adapter: it is not an
   approved provider and put its key in the URL.
4. **VidLab storage host not allowlisted** until observed (section 1). The safest failure is a
   named, refused host.
5. **Fonts removed, not self-hosted.** Self-hosting needs a font file whose licence has been
   checked; follow-up.
6. **Script revisions** (was: not modeled). `applyScript` appends a revision when the text of the
   script differs from the latest revision, so saving the same text twice, or a brief-only save,
   makes none. This reads "each save makes a new revision" as "each save that changes the script",
   to keep a retry from burying real history. Ids are never reused. There is one variant, `main`;
   the three-hook by two-CTA matrix is not built, only the pointer from a variant to a revision.
   The revision seeded for an old project is stamped with that project's own `updated_at`.
7. **The e2e uses a Whisper stand-in** (`scripts/e2e/fake-whisper.py`): the real transcriber is
   `mlx_whisper` on Apple silicon and the editor's faster-whisper elsewhere, and both need a downloaded model. Word timings come from a
   fixture, so real transcription is not exercised. The audio, loudness, render and mux are real.
8. **Local takes carry `provider: "vidlab"`.** The schema only allows `vidlab` or `higgsfield`;
   the take's model is `local-file` and its price is 0, which is what tells them apart.
9. **Proxies are not honored** by the downloader (it connects to validated addresses itself).
   A machine that can reach the internet only through a proxy needs local import.
10. **Library UI import** (was: none). A browser cannot give a server a file path, so the button
    uploads the file's bytes to this loopback server and the server runs the existing
    `importLocalMedia`. Reading a typed path was rejected because it would let a page ask the
    server to read any file the Studio can.
11. **CDN allowlists use suffix patterns** because the platforms rotate host names.
    That is wider than a list of exact hosts; narrow it after observing real output.
12. **`image` CLI spends only under an explicit cap**: it quotes first and generates only when
    `--max-total-usd` covers the quoted total.
13. **The bundle is a folder, not a zip.** No decompressor means no zip-slip or zip-bomb surface,
    and the editor runs on the same machine. A zip can be added later behind the same checks.
14. **Bundle paths are ASCII-only and links are refused outright**, even a symlink pointing inside
    the bundle and a hard link anywhere. This is stricter than "escaping links", chosen because
    the writer generates the names and a stricter importer costs nothing.
15. **Bundle durations are declared, not measured.** The importer has no decoder. The Studio writes
    durations the engine measured (`cuts.json`, `build.json`) or `ffprobe` measured (music).
16. **Export needs a current Montage, not an approved one.** It refuses a missing or stale Montage
    (`edit.built_from` differs from the project) but does not require `final.approved`, since
    sending a cut to the editor is how an operator would improve it.
17. **Workspace wiring** (was: none). The editor is the second package, so the root now has
    `workspaces: ["packages/*"]`. `packages/bundle` is still imported by relative path and has no
    dependencies. The `bun.lock` change is the two workspace entries plus the SDK tree (section 5).
18. **The architecture PNG was re-rendered offline.** Its source loads Google Fonts; with the
    network blocked Chromium used its fallback fonts, so the picture differs in type from the
    original. The tunnel card is gone from both the HTML and the PNG.

19. **The editor runs under Bun without the Node fallback.** Its tests run as they are under
    `bun test`. The SDK is loaded only when a live model call is made.
20. **The editor's render and probe workers get a minimal environment** (allowlist: `PATH`, `HOME`,
    `LANG`, `TMPDIR`, caches) with offline flags forced, rather than the parent's environment.
    Whisper needs its model cached beforehand. No ffmpeg `-protocol_whitelist` was added (inferred
    safe, section 12).
21. **The editor writes a new bundle and never edits the input.** The result is a new revision in
    its own folder; an existing result folder is reused only if it is a valid editor bundle.

## 9. Open items

- **Unverified:** real Apify output hosts, the VidLab storage host, and the ElevenLabs sample
  host against ElevenLabs' own documentation. No provider was connected.
- **Unverified:** the Python skill scripts against the live VidLab API (tested against a
  loopback fake only).
- `docs/visuals/ugc-architecture.html` and `ugc-pipeline.html` still link Google Fonts (the app
  does not). They are documents, not shipped UI, and were left alone.
- Docker base image is a floating tag, the container runs as root, and `EXPOSE` is moot because
  the app listens on `127.0.0.1` only. Not changed.
- The `.env` file is read on demand, for the provider keys (`ownerEnv` in `src/lib/studio/provider-keys.ts`); a real key file is outside this review.
- **Unverified:** the Pinterest lightbox's unavailable state was type-checked and built but not
  driven in a browser; the tile and the vertical player were.
- **Unverified:** the 500 MB streaming cap of the import route, and the 4 GB one of Maestro's footage (a test would need a 500 MB body).
- **Bundle:** a local attacker who swaps a folder for a link inside the bundle between the walk and
  the open is not stopped (`O_NOFOLLOW` covers only the last path segment); durations are not
  checked against the media; the importer's durations are declared, not measured, and the editor trusts the clip trims it
  is given only as far as the importer checked them (inside the declared asset length).
- **Editor, unverified:** the live model path (needs a key and a network; only the scripted model
  ran), real ASR through a bundle (the real-ASR test runs only when `uv` and a cached model exist),
  loudness on audio longer or more dynamic than the fixtures (single-pass `loudnorm`), and a
  hostile playlist or protocol file given to ffmpeg as an asset.
- **Editor, not carried:** ducking, converted voice, extra video tracks, the 12 ms edge fades,
  emphasis in cues (listed in `unsupported` on every result).
- **Bundle:** word-level caption timing and loudness/ducking gains are not carried (listed in
  `unsupported` on every export); the editor re-derives them.

## 10. Project bundle (`ugc-bundle/1`)

The only thing the editor reads from the Studio. Code in `packages/bundle` (types, writer,
importer, reconstruct), the exporter in `src/lib/studio/montage/export-bundle.ts`. Shape, spec
changes and the importer's checks are in `packages/bundle/README.md`.

**What the manifest holds.** Built from an allow-list: ids, bundle-relative paths, integer
microsecond times with `timebase: "us"`, a rational frame rate, gains and fades, caption cues and
style, the render's length and loudness, and the list of effects not expressed. It never copies
`project.json`, so a prompt, a provider or job id, a quote, a signed link, a key or an absolute
path cannot get in. `export-bundle.test.ts` plants a dummy key, a signed URL and a job id in the
project and the environment and asserts none reaches any file of the bundle (measured).

**Containment rules the importer enforces** (each has hostile fixtures; 31 mutants killed):

1. A manifest path is ASCII `[A-Za-z0-9._-]` segments separated by `/`. Absolute paths, drive
   letters, `~`, backslashes, NUL, `..`, `%2e`, full-width and other Unicode look-alikes,
   leading-dot segments, trailing dots and Windows device names are refused.
2. Paths that are equal after NFKC and lower-casing are refused, in the manifest (the
   manifest's own name included) and among files on disk.
3. The folder is walked without following links before anything is opened. A symlink, a hard link,
   a device file, FIFO or socket anywhere is an error. Caps: 500 entries, 8 GiB total, 4 GiB per
   file, 4 MiB manifest, 8 levels deep. The walk stops at the first cap.
4. Each named file is reached segment by segment with `lstat`, its real path must stay under the
   real bundle root, and it is opened with `O_NOFOLLOW | O_NONBLOCK` and checked on the open
   descriptor (regular, link count 1, within the size cap).
5. Media type is decided by magic bytes, never by name: video, audio, image, an MP4 render, a
   UTF-8 SRT. `sha256` is recomputed when present.
6. The importer returns `{ ok, errors, warnings, unsupported }` and does not throw on bad input.
   The writer runs the importer on what it wrote and deletes a bundle that fails.

Render workers still get only local files and no network; the export step is not a render worker
and uses `ffprobe` only for music and converted-voice length.

## 11. Gaps from step 1, and where they went

| Gap | Status |
|---|---|
| Versioned script revisions | Closed (decision 6) |
| UI button to import a local file | Closed (decision 10) |
| UI shows media unavailable with the note | Closed |
| `importManifest` path containment | Closed, tested |
| Tunnel in the architecture diagram | Closed (decision 18) |
| Migration verified against a copy of existing data | Done: `db-migration.test.ts` |

## 12. Editor (`packages/editor`)

The editor core runs on the same machine as the Studio and reads one thing from it, a bundle
folder. It is not wired into the Studio's jobs or UI yet. Rules and where each is tested:

1. **No network from workers.** ffmpeg, ffprobe and the ASR script run through `run()` with the
   `workerEnv()` allowlist: no keys, no proxy variables, `HF_HUB_OFFLINE`, `TRANSFORMERS_OFFLINE`
   and `UV_OFFLINE` set. They read local files only. (`proc.test.ts`; the offline e2e runs the
   whole job with no route out.)
2. **The editor downloads nothing.** No socket, downloader or `node:https` in its sources, and
   `fetch` only in `llm-openai.ts` (the model adapter, section 12a); the one server (`serve.ts`)
   is a read-only event stream bound to loopback. The SDK is imported lazily, only by the live
   model call. (`network.test.ts`.)
3. **Model input is untrusted.** Transcripts and captions are text the model reads. The model has
   forced tools only, with no file, shell or network tool, so text in a transcript cannot make it
   act. Every answer is checked against its tool's schema in the Director before an agent sees it;
   a malformed answer fails the job and saves nothing. (`edit.test.ts`, `agents.test.ts`.)
4. **Provider keys stay out of bundles.** The environment is read by `proc.ts` and `llm.ts` only;
   the import and export code never names a key. A test plants a key, runs a full job and checks
   every byte of the job folder and the result bundle. (`edit.test.ts`, `network.test.ts`; the
   offline check also checks the result manifest.)
5. **Output is validated before it counts.** `exportResult` writes through `writeBundle`, runs the
   importer again on the files, and the job emits `job.done` only afterwards. (`edit.test.ts`,
   `export.test.ts`.)
6. **A bundle's own paths are the importer's job.** The editor imports with `validateBundle` and
   reads media only through the paths it returned; a bundle that fails (hostile paths, links,
   caps) starts no job and writes nothing. (`edit.test.ts`, section 10.)

The scripted model is deterministic and offline.

### 12a. Model providers

Each agent has its own provider: anthropic, openai, chatgpt, ollama, ollama-local or pi (`chatgpt` is the Pi adapter limited to the `openai-codex` login; no key leaves the machine and Pi's credentials file is never read here). `MAESTRO_LLM` (or `--llm`) is the provider for every agent that does not name its own, and `MAESTRO_MODEL_<AGENT>=<provider>/<model>` names one. Rules, all tested with a fake
server on 127.0.0.1 and a fake `pi` on PATH (`llm-*.test.ts`, including `llm-mix.test.ts`, which runs one edit's four agents on four providers), no key and no network:

0. **Mixing providers adds no new route for a key.** `resolveRole` builds each agent's call from its own
   provider only: a Claude key is read only for an agent on Claude, an OpenAI key only for OpenAI, the
   Ollama key only for an Ollama Cloud agent on the direct connection. A provider no agent uses is never
   loaded and its key is never read. Direct Ollama Cloud is pinned to `https://ollama.com/v1`; the
   local app and `ollama-local` never receive a key and are loopback or the configured app host as
   before. A test runs one edit across all of them against fakes and checks each fake saw only its own
   key (or none), and that a missing key for one provider fails only the agents that use it, by name.

1. **A key goes only to its own origin.** `OPENAI_API_KEY` is sent to `https://api.openai.com/v1`
   and nowhere else; the base URL is not configurable. `OLLAMA_API_KEY` is sent only to the exact
   origin `https://ollama.com`, and only by Ollama Cloud's direct connection: that connection's base
   is the fixed `https://ollama.com/v1` (it ignores `OLLAMA_HOST`), the adapter refuses a config whose
   origin is anything else before it builds the request, and the local-app connection and
   `ollama-local` have no key field at all, so a key in the environment cannot reach a local or custom
   host. The readiness check and the model list read ollama.com's public `/api/tags` with no
   `Authorization` header. Tests send ollama.com traffic to a fake and check the header per route.
   The adapter uses
   `redirect: "manual"` and treats any 3xx as an error, as in fix 2, so a redirect cannot carry
   `Authorization` to another host. A test redirects to a second server and checks it saw nothing.
2. **The provider variables stay out of workers.** `MAESTRO_LLM`, `MAESTRO_MODEL`,
   `MAESTRO_MODEL_<AGENT>`, `MAESTRO_LLM_TIMEOUT_MS`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OLLAMA_HOST`, `OLLAMA_API_KEY` and `OLLAMA_CLOUD_VIA` (`LLM_ENV_KEYS`)
   are read once by `llm.ts`. `workerEnv()` is unchanged and a test checks none of them reaches
   ffmpeg, ffprobe or ASR. A process that starts the editor as a job child must pass exactly
   these on.
3. **Pi gets no key and no project.** It runs with `--no-tools`, in an empty temp directory, with
   the `workerEnv()` allowlist plus `PI_CODING_AGENT_DIR` and `PI_OFFLINE=1`. It authenticates with
   the logins already in Pi; the editor never reads Pi's credential file. Arguments are an argv
   array, never a shell string; the prompt goes on stdin; a timeout kills it.
4. **One answer check for every provider.** A model that ignores the forced call and writes JSON
   text is accepted only if `checkShape` passes, the same as a forced call.
5. **Ollama is trusted as far as its host.** `OLLAMA_HOST` is the user's own setting, so prompts,
   transcripts and frames go to whatever it names. The default is loopback. Through the local app,
   Ollama Cloud models run via that server, so it decides where they go. The direct connection
   sends them, with the key, to `https://ollama.com`. `OLLAMA_HOST` set and `OLLAMA_CLOUD_VIA`
   unset means the app on that host, as before; an address is accepted with or without `/v1`.

### 12b. Settings page (`/settings`, `src/lib/studio/settings.ts`)

The page lets the owner connect providers (the three API keys, how Ollama Cloud is reached, the Ollama address) and pick a provider and a model per agent from every provider that is ready. All of it is tested with a fake Ollama and a fake server (`settings.test.ts`,
`routes/settings.test.ts`, `ollama.test.ts`); no real model, key or download.

1. **Where it lives.** `data/settings.json` (`STUDIO_SETTINGS` moves it), created with mode 0600 and
   written to a private temp file, fsynced and renamed, so a reader sees the old file or the new
   one. `data/` is in `.gitignore`. The keys are stored in clear text, as `.env` stores them; the
   file is as private as the user's account. A file that is not valid JSON is never overwritten.
2. **Keys are write-only.** No route returns a key. `GET|PUT /api/settings/llm` say only
   `keys.anthropic`, `keys.openai` and `keys.ollama`: `"saved" | "env" | null`. A test saves a key and searches every settings and
   status response for it; the offline end to end does the same in the page and the API in Chromium.
   The one-call test redacts the key from any error text.
3. **The environment wins, per field.** A variable that is set (shell or `.env`) beats the saved
   value, and the page says so and disables that field. `MAESTRO_LLM` or `MAESTRO_MODEL` also switches
   the saved per-agent choices off, so one variable can still pin every agent; `MAESTRO_MODEL_<AGENT>`
   pins only that agent. Saved settings are version 2 (`{agents, connections}`). A version 1 file
   (one provider, a model list per provider) is read as is and migrated: each agent that had a model or a provider
   becomes `{provider, model}` on the one provider that was chosen. Nothing is written back until the
   next save, which writes version 2.
4. **Read when the job starts.** The `edit-run` job builds its child's environment from
   `process.env` plus the saved file each time it runs (`EditServices.env`). The child still gets
   only `LLM_ENV_KEYS`; render, probe and ASR children get none of them.
5. **A web page cannot change any of it.** The server already refused a foreign `Host` on every
   request and, on POST, PUT, PATCH and DELETE, any `Origin` that is not its own loopback origin and
   any `Sec-Fetch-Site` other than same-origin or none (`guardRequest`). This change adds no new
   check, because the Settings routes sit behind that one. What is new is a test over the whole route table: for every
   state-changing route it checks a hostile origin, `Origin: null`, no `Origin` and a same-site
   fetch are all 403 and the app's own origin passes, plus a route-level test that a refused
   `PUT /api/settings/llm` leaves the file byte for byte as it was.
6. **A hostile Ollama address cannot be set quietly.** The address is parsed as http or https
   with no password, query or fragment. Anything that is not 127.0.0.0/8, `localhost` or `::1`
   is refused unless the same request says `allow_remote_host: true` (the page shows a checkbox
   that says prompts and frames will be sent there). The local-model provider refuses a non-loopback
   host outright, in `parseLLMConfig`, so it also holds for `OLLAMA_HOST`. An address set in the
   environment is the owner's own and is not second-guessed, as before.
7. **Model downloads.** `ollama.pull` is a job that posts to the configured Ollama server only,
   with redirects refused, a model name restricted to `[A-Za-z0-9._:/@+-]`, and a stall limit.
   It is free and writes only to Ollama's own store.
8. **Readiness asks only what the owner connected.** Opening Settings checks every provider (key set,
   Ollama reachable, `pi` signed in) without calling a model, each capped at 8 seconds. ollama.com is not
   contacted until an Ollama key is saved, so merely opening the page never reaches a company the owner
   did not choose. A live `edit-run` refuses to start when an agent's provider is not ready and names
   which, so a mixed edit does not fail half way for a missing key.
9. **Speech recognition is the one download that is allowed online, and only on request.** Edits (`packages/editor/src/proc.ts`) run
   every worker with `UV_OFFLINE`, `HF_HUB_OFFLINE` and `TRANSFORMERS_OFFLINE` set, and that does not change. The
   `speech.fetch` job (Settings, or `bun run setup:speech`; the code is `packages/editor/setup/`, outside the editor's `src/`) is the only place a child runs without them: it takes no input,
   runs `uv run --with faster-whisper` once to fill the uv and Hugging Face caches, and gets the worker environment (tool paths, cache
   folders, the model name) with no key. A live edit that has to transcribe footage checks the caches first, offline, and refuses to start,
   saying so, instead of failing in the Archivist. A Montage build or a Research transcript without `mlx_whisper` uses the same tool under the same rule.
10. **Not done.** The keys are not encrypted at rest and there is no OS keychain integration. The
   `Test connections` call with a real model was exercised only against a fake server, except for the one
   live check noted below.
11. **The Studio's provider keys** (VidLab, Apify, ElevenLabs; `src/lib/studio/provider-keys.ts`) are saved
    in the same file, under `studio`, with the same mode, atomic write and refusal to overwrite bad JSON.
    They are write-only too: `GET|PUT /api/settings/providers` says only `"saved" | "env" | null` for each. They are not part of
    `llmEnv`, so no child process is given them from the file. A variable in `.env` or the environment
    wins over the saved key, and each key still goes only to its own provider's origin, with redirects
    refused. A saved key is used by the next call, with no restart.

The live provider paths were not exercised here (no keys, no network), with one exception: on 2026-12-20 one mixed run asked the ChatGPT subscription (through Pi) and Ollama Cloud (through the local Ollama app) for one tiny answer each and both answered. Claude, OpenAI and Ollama Cloud direct were not called.
