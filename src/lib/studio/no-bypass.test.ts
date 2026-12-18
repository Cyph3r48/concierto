/**
 * Regression guard for delivery step 1: the packaged bypass paths stay removed. This reads
 * the shipped source, skills and docs (not tests, not SECURITY.md, which names what was removed)
 * and fails if any of them brings back a browser-cookie input, a general URL downloader, a
 * redirect-following authenticated call, a remote-host override or a third-party asset.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");
const SHIPPED = ["src", "skills", "apps/studio/src", "apps/studio/index.html", "README.md", ".env.example", "Dockerfile"];
const TEXT = /\.(ts|tsx|mjs|js|py|md|html|css|json|toml|example)$|Dockerfile$/;

function* files(path: string): Generator<string> {
  const abs = join(ROOT, path);
  const info = statSync(abs);
  if (info.isFile()) {
    yield abs;
    return;
  }
  for (const name of readdirSync(abs)) {
    if (name === "node_modules" || name === "dist" || name === "__pycache__") continue;
    yield* files(join(path, name));
  }
}

const shipped = SHIPPED.flatMap((p) => [...files(p)])
  .filter((f) => TEXT.test(f) && !f.endsWith(".test.ts"))
  .map((f) => ({ rel: relative(ROOT, f), text: readFileSync(f, "utf8") }));

const BANNED: Array<[string, RegExp]> = [
  ["a browser cookie option", /cookies-from-browser|--cookies\b|cookiefile|browser_cookie|cookiejar/i],
  ["a browser profile path", /\/Default\/Cookies|cookies\.sqlite|Login Data|--user-data-dir|\.mozilla\/firefox|Library\/Application Support\/(Google|Firefox)/],
  ["yt-dlp or another general URL downloader", /yt-dlp|yt_dlp|youtube-dl|gallery-dl/i],
  ["a curl or wget subprocess", /Bun\.spawn\(\[\s*["'](curl|wget)|\[\s*["'](curl|wget)["']\s*,/],
  ["a redirect-following fetch", /redirect:\s*["']follow["']/],
  ["urllib's default (redirect-following) opener", /urllib\.request\.urlopen\(/],
  ["a curl -L download", /curl\s+-[a-zA-Z]*L/],
  ["a tunnel or remote-host override", /STUDIO_TUNNEL_HOST|STUDIO_ALLOW_HOST|trycloudflare|cloudflared/],
  ["a VidLab base-URL override from the environment", /environ[^\n]*VIDLAB_BASE_URL|process\.env\.VIDLAB_BASE_URL|env\.VIDLAB_BASE_URL/],
  ["a Cookie request header", /["']cookie["']\s*:|set-cookie|\.setHeader\(\s*["']cookie/i],
  ["a third-party font or script host", /fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr|unpkg\.com|cdnjs/],
];

describe("packaged bypass paths stay removed", () => {
  test("the scan found the shipped files", () => {
    expect(shipped.length).toBeGreaterThan(100);
  });

  for (const [what, pattern] of BANNED) {
    test(`no ${what}`, () => {
      const found = shipped.filter((f) => pattern.test(f.text)).map((f) => f.rel);
      expect(found).toEqual([]);
    });
  }

  test("every Python skill script that calls VidLab refuses redirects and has no URL override", () => {
    const callers = shipped.filter((f) => f.rel.endsWith(".py") && f.text.includes("VIDLAB_BASE_URL"));
    expect(callers.map((f) => f.rel).sort()).toEqual(["skills/ugc-ref-prompt/scripts/ref_to_prompt.py", "skills/ugc-teardown/scripts/teardown.py"]);
    for (const file of callers) {
      expect(file.text).toContain("_NoRedirect");
      expect(file.text).not.toMatch(/environ[^\n]*BASE_URL/);
    }
  });
});
