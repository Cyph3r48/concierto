# Security baseline

This file records what Concierto may connect to, what was removed from the upstream
code, how the dependencies were reviewed, and the judgment calls made along the way.
It describes branch `security-baseline`, built on upstream commit `833432c`
(tag `baseline-audited`). Upstream's MIT `LICENSE` is unchanged.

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

## 5. Dependency and build-script review

Done before installing (**measured** from `package.json`, both `bun.lock` files, the
`Dockerfile`, and the installed trees after `bun install --frozen-lockfile --ignore-scripts`):

- Root: 5 packages, none declares an install-time script.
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
| `montage/*.test.ts` | Engine environment; caption cue export |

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

## 7. Offline end-to-end

`bun run e2e:offline` (`scripts/offline-e2e.sh`) starts `scripts/offline-e2e.ts` under
`unshare -rn`: a new user and network namespace, so the process sees only a loopback device
and has no route out. It needs no sudo.

What that proves: if any step had tried to reach a host, it would have failed with no route
or no DNS and the run would have failed. The script prints the interface list from
`/proc/net/dev` (only `lo` inside) and, as a negative control, makes one outbound request that
must fail. It also counts `fetch()` calls (0). What it does not prove: that the same code
never reaches out when a network exists; for that, section 1 and the tests apply.

The run (**measured**, this machine): 1080x1920 H.264/AAC MP4, 6.87 s, integrated loudness
-14.0 LUFS by an independent `ebur128` measurement (target -14 +/- 1), true peak -9.2 dBFS,
6 caption cues exported to `final/captions.srt` and `final/captions.json`.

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
6. **Script revisions are not modeled at this revision.** The code has no revision history for a
   script; the e2e saves the script through the existing project persistence (`applyScript`,
   `script.md`, a `script_saved` event). Versioned revisions the spec describes are not built.
7. **The e2e uses a Whisper stand-in** (`scripts/e2e/fake-whisper.py`): the real transcriber is
   `mlx_whisper` (Apple silicon, downloads a model), unavailable here. Word timings come from a
   fixture, so real transcription is not exercised. The audio, loudness, render and mux are real.
8. **Local takes carry `provider: "vidlab"`.** The schema only allows `vidlab` or `higgsfield`;
   the take's model is `local-file` and its price is 0, which is what tells them apart.
9. **Proxies are not honored** by the downloader (it connects to validated addresses itself).
   A machine that can reach the internet only through a proxy needs local import.
10. **No library UI for import.** `import-media` (CLI) and `importLocalMedia` exist; the
    frontend shows the `media_unavailable` field in the wire format but no import button was built.
11. **CDN allowlists use suffix patterns** because the platforms rotate host names.
    That is wider than a list of exact hosts; narrow it after observing real output.
12. **`image` CLI spends only under an explicit cap**: it quotes first and generates only when
    `--max-total-usd` covers the quoted total.

## 9. Open items

- **Unverified:** real Apify output hosts, the VidLab storage host, and the ElevenLabs sample
  host against ElevenLabs' own documentation. No provider was connected.
- **Unverified:** the Python skill scripts against the live VidLab API (tested against a
  loopback fake only).
- `importManifest` in `research/library.ts` accepts a `local_file` path without checking that it
  stays inside the library folder. Not changed here.
- `docs/visuals/ugc-architecture.html` still draws the removed Cloudflare Tunnel.
- Docker base image is a floating tag, the container runs as root, and `EXPOSE` is moot because
  the app listens on `127.0.0.1` only. Not changed.
- The `.env` file is read by provider code on demand; a real key file is outside this review.
- The frontend does not yet render `media_unavailable`.
